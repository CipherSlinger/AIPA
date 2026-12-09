/**
 * The Skills equipment loadout — engine, model, one API key, and three
 * equipped-inventory lists: skills, workflows and experts, plus the MCP
 * servers. The lists have no fixed slot count; a sane per-list ceiling (200)
 * keeps a corrupt or hand-edited file from growing without bound.
 *
 * This is durable main-process state, not a renderer preference: the Skills
 * surface is the only editor, and a dedicated file under `userData` with an
 * atomic rename keeps a half-written loadout out of the next launch. The file
 * is intentionally small and separate from `electron-store`, so a renderer
 * settings save cannot overwrite a loadout that changed while it was open.
 *
 * Identity:
 *   - a skill id is `<source>:<skillDir>` (`personal:harness-skill`,
 *     `project:my-skill`; the dir is `''` for a root-level SKILL.md). The id is
 *     shape-checked here; existence is checked against the live catalogue by
 *     the IPC handler before a write.
 *   - a workflow id is the stored `prefs.workflows` record id (`wf-…`), and an
 *     expert id is the stored `prefs.personas` record id (`persona-…`). Both are
 *     shape-checked here and existence-checked against those live arrays before
 *     a write.
 *   - the engine is any `EngineId` from the multi-engine registry (Codex,
 *     Claude Code, Gemini CLI, Qwen Code, DeepSeek). It is stored here so the
 *     file describes the whole loadout; the handler also applies it as the
 *     persisted `engine` preference, which is what the turn dispatcher reads.
 *     `null` means the engine slot was explicitly emptied: equipment state,
 *     not a preference change. Removing the engine keeps the last `engine`
 *     preference selected.
 *   - the model is the id the equipment slot holds. It is NOT tied to the
 *     engine: any non-empty, whitespace-free id is stored (bounded length),
 *     so a DeepSeek-series model can be equipped under Codex. The turn
 *     dispatcher passes the id to the selected engine unchanged; if that
 *     engine does not serve it, the engine's own error is surfaced.
 *   - `keyId` names one entry in the `apiKeyPool` preference. Equipping a key
 *     is how `activeApiKeyId` is set; the slot never carries key material, only
 *     the entry id. The handler prunes an id the pool no longer has.
 *   - `mcpServerIds` names configured MCP servers. Equipping a server enables
 *     it for the active engine; unequipping disables it. The handler validates
 *     each id against the live `mcp:list` and prunes unknown ones, so a deleted
 *     server cannot stay equipped.
 *
 * Format history:
 *   - v2 stored four fixed skill slots (`skills: [id|null × 4]`) and at most
 *     two MCP servers. A v2 file is accepted on read: the null holes are
 *     dropped into `equippedSkills`, the other fields are kept, and the next
 *     save writes v3. An old file is never rejected.
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'
import { ENGINE_IDS, type EngineId } from '../engines/types'

const log = createLogger('skills:loadout')

export const SKILL_LOADOUT_VERSION = 3
/** Safety ceiling per equipped list. Capacity is otherwise unlimited. */
export const MAX_EQUIPPED_ITEMS = 200
/** Kept as an alias for callers that still name the skill list. */
export const MAX_EQUIPPED_SKILLS = MAX_EQUIPPED_ITEMS
export const MAX_EQUIPPED_MCP = MAX_EQUIPPED_ITEMS
/** The default engine when a loadout has never been written. */
export const SKILL_ENGINE_CODEX: EngineId = 'codex'

/** A pool entry id / workflow id / expert id / MCP server name shares one bound. */
const MAX_TOOL_ID = 200

export type SkillLoadoutEngine = EngineId
export type SkillLoadoutItems = string[]
export type SkillLoadoutMcp = string[]

export interface SkillLoadout {
  version: typeof SKILL_LOADOUT_VERSION
  /**
   * `null` is a deliberately emptied slot. It never clears the persisted
   * `engine` preference, so the next turn keeps using the last engine.
   */
  engine: EngineId | null
  model: string | null
  /** Equipped skills, in equip order (`<source>:<dir>`). */
  equippedSkills: SkillLoadoutItems
  /** Equipped workflow ids from `prefs.workflows`, in equip order. */
  equippedWorkflows: SkillLoadoutItems
  /** Equipped expert ids from `prefs.personas`, in equip order. */
  equippedExperts: SkillLoadoutItems
  /** The `apiKeyPool` entry id the key slot holds, or null. Never key material. */
  keyId: string | null
  /** The configured MCP servers this loadout keeps enabled, in equip order. */
  mcpServerIds: SkillLoadoutMcp
  updatedAt: number
}

export function isKnownEngine(value: unknown): value is EngineId {
  return typeof value === 'string' && (ENGINE_IDS as readonly string[]).includes(value)
}

export interface SkillIdParts {
  source: 'personal' | 'project'
  dir: string
}

const MAX_SKILL_ID = 256
const MAX_MODEL_ID = 200

export function emptySkillLoadout(): SkillLoadout {
  return {
    version: SKILL_LOADOUT_VERSION,
    engine: SKILL_ENGINE_CODEX,
    model: null,
    equippedSkills: [],
    equippedWorkflows: [],
    equippedExperts: [],
    keyId: null,
    mcpServerIds: [],
    updatedAt: 0,
  }
}

/** `userData/skill-loadout.json`. Exported so a harness can inspect the same file. */
export function skillLoadoutPath(): string {
  return path.join(app.getPath('userData'), 'skill-loadout.json')
}

/** Build the stable id the Skills surface uses for a catalogue row. */
export function makeSkillId(source: 'personal' | 'project', dir: string): string {
  return `${source}:${dir}`
}

/**
 * Split a stored id back into the identity `resolveSkillFile` accepts.
 * Shape only: no path traversal, no separators, no control characters. The
 * resolver still contains the resolved path under its root.
 */
export function parseSkillId(value: unknown): SkillIdParts | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (!id || id.length > MAX_SKILL_ID) return null
  const colon = id.indexOf(':')
  if (colon <= 0) return null
  const source = id.slice(0, colon)
  if (source !== 'personal' && source !== 'project') return null
  const dir = id.slice(colon + 1)
  if (dir.length > MAX_SKILL_ID) return null
  if (/[\u0000\r\n]/.test(dir)) return null
  if (dir.includes('/') || dir.includes('\\')) return null
  if (dir.split('.').some(part => part === '..')) return null
  return { source, dir }
}

function cleanModel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const model = value.trim()
  if (!model || model.length > MAX_MODEL_ID) return null
  if (/\s/.test(model)) return null
  return model
}

/**
 * Shape-only clean for a pool entry id, workflow id, expert id or MCP server
 * name. Existence in the live pool/config/prefs is checked by the IPC handler;
 * this module only keeps a malformed value out of the file. No control
 * characters or prototype keys.
 */
function cleanToolId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (!id || id.length > MAX_TOOL_ID) return null
  if (/[\u0000-\u001F\u007F]/.test(id)) return null
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return null
  return id
}

/** Deduplicate and bound an id list, keeping the first equip positions. */
function cleanIdList(value: unknown): SkillLoadoutItems {
  const out: SkillLoadoutItems = []
  if (!Array.isArray(value)) return out
  const seen = new Set<string>()
  for (const raw of value) {
    const id = cleanToolId(raw)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_EQUIPPED_ITEMS) break
  }
  return out
}

/** Deduplicate and bound skill ids, preserving their `<source>:<dir>` shape. */
function cleanSkillIds(value: unknown): SkillLoadoutItems {
  const out: SkillLoadoutItems = []
  if (!Array.isArray(value)) return out
  const seen = new Set<string>()
  for (const raw of value) {
    const parts = parseSkillId(raw)
    if (!parts) continue
    const id = makeSkillId(parts.source, parts.dir)
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_EQUIPPED_ITEMS) break
  }
  return out
}

/**
 * Coerce any on-disk/hand-edited shape into a v3 loadout this build can use.
 * A v2 `skills` array (with `null` holes) migrates into `equippedSkills`; an
 * explicit `equippedSkills` list wins when both are present. Unknown engines
 * fall back to the default and malformed ids are dropped rather than poisoning
 * the file. Existence is the handler's job.
 */
export function normalizeSkillLoadout(raw: unknown): SkillLoadout {
  const out = emptySkillLoadout()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const record = raw as Record<string, unknown>

  // A stored `null` is an explicit unequip and must survive a reload; an
  // unknown id falls back to the default rather than poisoning the file.
  if (record.engine === null) out.engine = null
  else if (isKnownEngine(record.engine)) out.engine = record.engine

  out.model = cleanModel(record.model)
  out.keyId = cleanToolId(record.keyId)

  // v3 first. A v2 file has `skills` instead, with null holes for empty slots.
  out.equippedSkills = Array.isArray(record.equippedSkills)
    ? cleanSkillIds(record.equippedSkills)
    : cleanSkillIds(record.skills)
  out.equippedWorkflows = cleanIdList(record.equippedWorkflows)
  out.equippedExperts = cleanIdList(record.equippedExperts)
  out.mcpServerIds = cleanIdList(record.mcpServerIds)

  const updatedAt = record.updatedAt
  out.updatedAt = typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt >= 0
    ? updatedAt
    : 0
  return out
}

/** Read the loadout, or a fresh empty one when the file is missing/corrupt. */
export function readSkillLoadout(): SkillLoadout {
  try {
    const raw = JSON.parse(fs.readFileSync(skillLoadoutPath(), 'utf8'))
    return normalizeSkillLoadout(raw)
  } catch {
    return emptySkillLoadout()
  }
}

/**
 * Write the loadout atomically. A false answer is a real failure the caller
 * reports; the in-memory loadout the surface already painted is left alone
 * until the user tries again.
 */
export function writeSkillLoadout(loadout: SkillLoadout): boolean {
  const file = skillLoadoutPath()
  const tmp = `${file}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(normalizeSkillLoadout(loadout), null, 2), 'utf-8')
    fs.renameSync(tmp, file)
    return true
  } catch (err) {
    log.warn('Could not write skill-loadout.json:', err)
    try { fs.unlinkSync(tmp) } catch { /* nothing to clean up */ }
    return false
  }
}
