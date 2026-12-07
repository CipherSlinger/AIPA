/**
 * The Skills equipment loadout — engine, model, four skill slots, one API key
 * slot and a two-server MCP "toolset" slot.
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
 *   - `mcpServerIds` names configured MCP servers (bounded to two). Equipping a
 *     server enables it for the active engine; unequipping disables it. The
 *     handler validates each id against the live `mcp:list` and prunes unknown
 *     ones, so a deleted server cannot stay equipped.
 *
 * The four skill slots are a fixed-length array with `null` holes. That keeps
 * slot positions stable across unequip/swap and makes the paper-doll mapping
 * direct: index 0..3 is the slot the user dropped the card into.
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'
import { ENGINE_IDS, type EngineId } from '../engines/types'

const log = createLogger('skills:loadout')

export const SKILL_LOADOUT_VERSION = 2
export const MAX_EQUIPPED_SKILLS = 4
/** The MCP slot holds up to two servers. */
export const MAX_EQUIPPED_MCP = 2
/** The default engine when a loadout has never been written. */
export const SKILL_ENGINE_CODEX: EngineId = 'codex'

/** A pool entry id and a configured MCP server name share one shape bound. */
const MAX_TOOL_ID = 200

export type SkillLoadoutEngine = EngineId
export type SkillLoadoutSkills = Array<string | null>
export type SkillLoadoutMcp = string[]

export interface SkillLoadout {
  version: typeof SKILL_LOADOUT_VERSION
  /**
   * `null` is a deliberately emptied slot. It never clears the persisted
   * `engine` preference, so the next turn keeps using the last engine.
   */
  engine: EngineId | null
  model: string | null
  skills: SkillLoadoutSkills
  /** The `apiKeyPool` entry id the key slot holds, or null. Never key material. */
  keyId: string | null
  /** The configured MCP servers this loadout keeps enabled, in slot order. */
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
    skills: [null, null, null, null],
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
 * Shape-only clean for a pool entry id or an MCP server name. Existence in the
 * live pool/config is checked by the IPC handler; this module only keeps a
 * malformed value out of the file. No separators, control characters or
 * prototype keys.
 */
function cleanToolId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (!id || id.length > MAX_TOOL_ID) return null
  if (/[\u0000-\u001F\u007F]/.test(id)) return null
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return null
  return id
}

/** Deduplicate and bound the MCP list, keeping the first slot positions. */
function cleanMcpIds(value: unknown): SkillLoadoutMcp {
  const out: SkillLoadoutMcp = []
  if (!Array.isArray(value)) return out
  const seen = new Set<string>()
  for (const raw of value) {
    const id = cleanToolId(raw)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_EQUIPPED_MCP) break
  }
  return out
}

/**
 * Coerce any on-disk/hand-edited shape into a loadout this build can use.
 * Invalid entries become empty slots; duplicates keep their first position.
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
  out.mcpServerIds = cleanMcpIds(record.mcpServerIds)

  const seen = new Set<string>()
  if (Array.isArray(record.skills)) {
    for (let i = 0; i < MAX_EQUIPPED_SKILLS; i += 1) {
      const parts = parseSkillId(record.skills[i])
      if (!parts) continue
      const id = makeSkillId(parts.source, parts.dir)
      if (seen.has(id)) continue
      seen.add(id)
      out.skills[i] = id
    }
  }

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
