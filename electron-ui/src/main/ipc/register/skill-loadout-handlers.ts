/**
 * IPC for the Skills equipment screen.
 *
 * Three channels, all narrow:
 *
 *   skills:loadout:load  read the loadout plus the catalogues the surface needs
 *                        (models, API-key pool summary, MCP servers, runtime
 *                        status, engine flags).
 *   skills:loadout:save  validate a whole loadout and write it atomically.
 *   skills:keyQuota      look up one pool entry's provider quota by id. Main
 *                        reads the stored key and calls the provider's official
 *                        endpoint; the answer never carries key material and a
 *                        relay/unknown host answers `supported: false`.
 *
 * The surface never sends a path or a preference key. A skill id must name a
 * row the live catalogue still has; a model id is accepted on shape alone
 * (bounded, non-empty, no whitespace) and is independent of the engine; an
 * engine id must be known to the multi-engine registry. The load answer carries
 * the live registry statuses and the install-package table so the surface can
 * paint real cards, ghost cards and the exact npm package a ghost would install.
 *
 * Equipping a model is not a visual-only change: a successful save applies the
 * id through `setPref('model')`, the same value the next pet turn's assembly
 * reads. Equipping an engine is the same: a non-null engine is applied through
 * `setSelectedEngineId`, the pref the turn dispatcher reads. A `null` engine
 * only empties the equipment slot; it never clears that pref (the last engine
 * stays selected). Equipped skills, workflows and experts are read by
 * `turns/turn-context.ts` and injected into the system prefix. The skill list is
 * checked against `skills:list`, workflows against `prefs.workflows` and
 * experts against `prefs.personas`; an id the store no longer has is pruned on
 * load and refused on save.
 *
 * The key and MCP slots are equipment too, and the same rule holds: a save
 * applies what the slot says, and the load answer reconciles ids that no longer
 * exist.
 *
 *   - Key. `keyId` names one entry in the `apiKeyPool` preference. Equipping it
 *     writes `activeApiKeyId` (the id `activeApiKeyEntry()` reads on the next
 *     turn). Only id, label, base URL, enabled/exhausted, `hasKey` and a masked
 *     preview ever leave this module — never `apiKey`.
 *   - MCP. `mcpServerIds` names configured servers. Equipping enables a server
 *     for the active engine through `setMcpServerEnabledRouted` (the same
 *     writer `mcp:setEnabled` uses); unequipping disables it. A save only
 *     changes the servers whose equipped state actually changed, so it never
 *     disables a server the user enabled in Settings. Server env/header values
 *     never cross the bridge, only their key names.
 */
import { getPref, setPref, getRawPref, setRawPref } from '../../config/config-manager'
import { ENGINE_INSTALL_PACKAGES } from '../../engines/install'
import { modelFamilyOf, type ModelFamily } from '../../engines/model-family'
import {
  clearEngineDetectionCache,
  engineAvailability,
  getSelectedEngineId,
  isEngineId,
  listEngineStatuses,
  setSelectedEngineId,
} from '../../engines/registry'
import { getMcpConfigInfo, readMcpServers, setMcpServerEnabledRouted } from '../../config/mcp-config'
import { listSkills } from '../skills-handlers'
import { readMcpRuntimeReports } from './mcp-runtime'
import {
  MAX_EQUIPPED_ITEMS,
  makeSkillId,
  normalizeSkillLoadout,
  parseSkillId,
  readSkillLoadout,
  writeSkillLoadout,
  type SkillLoadout,
  type SkillLoadoutItems,
} from '../../skills/skill-loadout'
import {
  expertRecords,
  toExpertCatalogue,
  toWorkflowCatalogue,
  workflowRecords,
  type ExpertCatalogueEntry,
  type WorkflowCatalogueEntry,
} from '../../skills/loadout-catalogues'
import { safeHandle } from './safe-handle'
import { checkKeyQuotaRequest, type KeyQuotaAnswer } from '../../skills/key-quota'
import {
  engineUsesBaseUrl,
  getEngineBaseUrl,
  getEngineKey,
  getEngineModel,
  KEYED_ENGINE_IDS,
  setEngineBaseUrl,
  setEngineKey,
  setEngineModel,
  type KeyedEngineId,
} from '../../engines/keys'

export interface SkillLoadoutModel {
  id: string
  name: string
  /**
   * The engine whose family this id belongs to, as a display hint. It is
   * never a lock: a model is equipable under any engine, and the engine
   * decides whether it serves the id on the turn.
   */
  family: ModelFamily
}

/** One pool entry as the equipment screen paints it. No key material. */
export interface SkillLoadoutKey {
  id: string
  label: string
  /** The entry's endpoint, or '' for the official host. Never a secret. */
  baseUrl: string
  /** Host portion of `baseUrl`, for a compact card line. */
  host: string
  enabled: boolean
  exhausted: boolean
  hasKey: boolean
  /** `••••abcd` — the last four characters only, or `••••`. */
  masked: string
  /** Enabled, not exhausted, and has a key: the entry a turn can actually use. */
  usable: boolean
}

/** One configured MCP server, with only key *names* for its secrets. */
export interface SkillLoadoutMcp {
  name: string
  type: 'stdio' | 'http' | 'sse'
  /** The command (stdio) or URL (http/sse), for the card's transport line. */
  endpoint: string
  /** Transport fields for the edit dialog (never env/headers values). */
  command: string
  args: string[]
  url: string
  disabled: boolean
  envKeys: string[]
  headerKeys: string[]
  /** Live startup status from the running app-server, when one reported. */
  runtime: 'starting' | 'ready' | 'failed' | 'cancelled' | ''
  failureReason: string
}

interface SavePayload {
  engine?: unknown
  model?: unknown
  /** Flat array of equipped skill ids (v3). The old 4-hole array is accepted. */
  skills?: unknown
  workflows?: unknown
  experts?: unknown
  keyId?: unknown
  mcpServerIds?: unknown
}

/** Stable refusal codes the panel can turn into a localized status line. */
export type SkillLoadoutSaveCode =
  | 'unknown_engine'
  | 'unknown_model'
  | 'invalid_skills'
  | 'invalid_skill'
  | 'unknown_skill'
  | 'invalid_workflows'
  | 'invalid_workflow'
  | 'unknown_workflow'
  | 'invalid_experts'
  | 'invalid_expert'
  | 'unknown_expert'
  | 'engine_unavailable'
  | 'invalid_key'
  | 'unknown_key'
  | 'key_locked'
  | 'invalid_mcp'
  | 'unknown_mcp'
  | 'mcp_apply_failed'
  | 'pref_write_failed'
  | 'write_failed'

/**
 * The wire shape the surface sees. It is the same equipment as the durable v3
 * file, with the shorter names the save payload uses: `skills`, `workflows`,
 * `experts`. The file keeps the explicit `equipped*` names.
 */
export interface SkillLoadoutWire {
  version: 3
  engine: SkillLoadout['engine']
  model: string | null
  skills: string[]
  workflows: string[]
  experts: string[]
  keyId: string | null
  mcpServerIds: string[]
  updatedAt: number
}

function toWireLoadout(loadout: SkillLoadout): SkillLoadoutWire {
  return {
    version: 3,
    engine: loadout.engine,
    model: loadout.model,
    skills: loadout.equippedSkills.slice(),
    workflows: loadout.equippedWorkflows.slice(),
    experts: loadout.equippedExperts.slice(),
    keyId: loadout.keyId,
    mcpServerIds: loadout.mcpServerIds.slice(),
    updatedAt: loadout.updatedAt,
  }
}

interface SaveResult {
  ok: boolean
  code?: SkillLoadoutSaveCode
  loadout?: SkillLoadoutWire
  models?: SkillLoadoutModel[]
  engine?: string
}

/** One engine's config row as the Skills surface paints it. No key material. */
export interface EngineConfigWireRow {
  keyConfigured: boolean
  baseUrl: string
  model: string
  /** True when this engine's CLI consumes a base URL (Qwen and DeepSeek only). */
  baseUrlSupported: boolean
}

/** The load answer the Skills surface paints from. */
export interface SkillLoadoutView {
  ok: boolean
  loadout: SkillLoadoutWire
  models: SkillLoadoutModel[]
  engines: ReturnType<typeof listEngineStatuses>
  installPackages: typeof ENGINE_INSTALL_PACKAGES
  /** The persisted engine pref (independent of the equipment slot). */
  engine: string
  engineWritable: boolean
  keys: SkillLoadoutKey[]
  /** The `activeApiKeyId` preference as it stands ('' when unset). */
  keyActiveId: string
  /**
   * Per-engine credentials and endpoint, presence only for the key. These are
   * the fields Settings used to own; the Skills screen edits them beside the
   * engine card now. `keyConfigured` is a boolean — the key itself never
   * leaves main. `baseUrlSupported` says whether the dialog should paint the
   * Base URL row at all: only the engines whose CLI reads an endpoint (Qwen,
   * DeepSeek) have one.
   */
  engineConfig: Record<KeyedEngineId, EngineConfigWireRow>
  mcpServers: SkillLoadoutMcp[]
  /** Equipped-able workflows from `prefs.workflows` (no step prompt text). */
  workflows: WorkflowCatalogueEntry[]
  /** Equipped-able experts from `prefs.personas` (no system prompt text). */
  experts: ExpertCatalogueEntry[]
  /** The engine whose MCP store these servers come from (`codex` | `claude`). */
  mcpEngine: string
  mcpConfigPath: string
  mcpFormat: string
  /**
   * Whether the *selected* engine reads MCP configuration. Codex and Claude
   * do; the Gemini/Qwen/DeepSeek adapters do not, and the slot says so rather
   * than pretending the equipment has an effect.
   */
  engineReadsMcp: boolean
}

const MAX_MODEL_ID = 200
const MAX_TOOL_ID = 200
const MAX_POOL = 50

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * A model id's shape only: non-empty after trimming, at most `MAX_MODEL_ID`
 * long and without whitespace (an id is one token on a CLI flag and a JSON
 * body). The catalogue is deliberately not consulted — a model need not be
 * pre-listed to be equipped.
 */
function cleanModelId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const model = value.trim()
  if (!model || model.length > MAX_MODEL_ID) return ''
  if (/\s/.test(model)) return ''
  return model
}

/** Shape-only id check for a pool entry id / MCP server name. */
function cleanToolId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const id = value.trim()
  if (!id || id.length > MAX_TOOL_ID) return ''
  if (/[\u0000-\u001F\u007F]/.test(id)) return ''
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return ''
  return id
}

/**
 * The model cards the Skills surface paints.
 *
 * `availableModels` is the catalogue the Settings key flow persists; the
 * current `model` pref is always included so a store that predates the list
 * still has one usable card, and so the equipped id itself can always be
 * shown. This is a display list, not a save-time gate: any model card can be
 * equipped under any engine (the engine decides at turn time). `family` travels
 * as a hint for the card's tag and the mismatch line; it is never a lock.
 */
function modelCatalogue(): SkillLoadoutModel[] {
  const out: SkillLoadoutModel[] = []
  const seen = new Set<string>()
  const add = (id: unknown, name: unknown): void => {
    const modelId = cleanText(id, MAX_MODEL_ID)
    if (!modelId || seen.has(modelId) || out.length >= 100) return
    seen.add(modelId)
    out.push({ id: modelId, name: cleanText(name, 120) || modelId, family: modelFamilyOf(modelId) })
  }

  const stored = getPref('availableModels')
  if (Array.isArray(stored)) {
    for (const row of stored) {
      if (!row || typeof row !== 'object') continue
      const entry = row as Record<string, unknown>
      add(entry.id, entry.name)
    }
  }
  add(getPref('model'), getPref('model'))
  return out
}

function liveSkillIds(): Set<string> {
  const ids = new Set<string>()
  for (const row of listSkills()) {
    ids.add(makeSkillId(row.source, row.skillDir))
  }
  return ids
}

function liveWorkflowCatalogue(): WorkflowCatalogueEntry[] {
  try {
    return toWorkflowCatalogue(workflowRecords(getRawPref('workflows')))
  } catch {
    return []
  }
}

function liveExpertCatalogue(): ExpertCatalogueEntry[] {
  try {
    return toExpertCatalogue(expertRecords(getRawPref('personas')))
  } catch {
    return []
  }
}

// ── API key pool (summary only) ────────────────────────────────────────────

export interface RawPoolEntry {
  id: string
  label: string
  apiKey: string
  baseUrl: string
  enabled: boolean
  exhausted: boolean
}

/**
 * Read and shape the pool. The stored entry's `apiKey` stays in this function
 * and never travels: the caller gets an entry without it. A malformed store
 * answers an empty pool rather than throwing, so the screen still opens.
 * `skills:keyQuota` reads the pool through this same function so the two
 * channels can never disagree about which entries exist.
 */
export function readPoolEntries(): RawPoolEntry[] {
  let raw: unknown
  try {
    raw = getRawPref('apiKeyPool')
  } catch {
    return []
  }
  if (!Array.isArray(raw) || raw.length > MAX_POOL) return []
  const out: RawPoolEntry[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const record = row as Record<string, unknown>
    const id = cleanToolId(record.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label: cleanText(record.label, 80) || id,
      apiKey: typeof record.apiKey === 'string' ? record.apiKey : '',
      baseUrl: cleanText(record.baseUrl, 300),
      enabled: record.enabled === true,
      exhausted: record.exhausted === true,
    })
  }
  return out
}

/** Host of a base URL, or '' when it is empty/invalid. Never throws. */
function hostOf(baseUrl: string): string {
  if (!baseUrl) return ''
  try {
    return new URL(baseUrl).host.slice(0, 120)
  } catch {
    return baseUrl.replace(/^https?:\/\//i, '').split(/[/?#]/)[0].slice(0, 120)
  }
}

/**
 * Last four characters only, and only when the key is long enough for that to
 * be a preview rather than most of the secret.
 */
function maskedKey(key: string): string {
  if (!key) return ''
  return key.length >= 8 ? `••••${key.slice(-4)}` : '••••'
}

function keyCard(entry: RawPoolEntry): SkillLoadoutKey {
  const hasKey = entry.apiKey.length > 0
  return {
    id: entry.id,
    label: entry.label,
    baseUrl: entry.baseUrl,
    host: hostOf(entry.baseUrl),
    enabled: entry.enabled,
    exhausted: entry.exhausted,
    hasKey,
    masked: maskedKey(entry.apiKey),
    usable: entry.enabled && !entry.exhausted && hasKey,
  }
}

/**
 * Per-engine credentials and endpoint as the equipment screen paints them.
 * Presence only for the key; the base URL and model are the values a turn
 * would send. An engine with no base-URL field (its CLI owns the endpoint)
 * reports '' — `engineUsesBaseUrl` is the one source of that rule.
 */
function engineConfigView(): Record<KeyedEngineId, EngineConfigWireRow> {
  const out = {} as Record<KeyedEngineId, EngineConfigWireRow>
  for (const id of KEYED_ENGINE_IDS) {
    let keyConfigured = false
    let baseUrl = ''
    let model = ''
    try { keyConfigured = Boolean(getEngineKey(id)) } catch { keyConfigured = false }
    try { baseUrl = engineUsesBaseUrl(id) ? getEngineBaseUrl(id) : '' } catch { baseUrl = '' }
    try { model = getEngineModel(id) } catch { model = '' }
    out[id] = { keyConfigured, baseUrl, model, baseUrlSupported: engineUsesBaseUrl(id) }
  }
  return out
}

/** Shape checks shared by the key and config writers (same rules as engine:setConfig). */
const ENGINE_KEY_RE = /^[^\s\u0000-\u001F\u007F]{1,512}$/
const ENGINE_MODEL_RE = /^[A-Za-z0-9._:/+-]{1,120}$/

export interface SkillEngineConfigArgs {
  engine?: unknown
  key?: unknown
  baseUrl?: unknown
  model?: unknown
}

export interface SkillEngineConfigResult {
  ok: boolean
  code?: string
  engineConfig?: ReturnType<typeof engineConfigView>
}

function isKeyedEngine(value: unknown): value is KeyedEngineId {
  return typeof value === 'string' && (KEYED_ENGINE_IDS as readonly string[]).includes(value)
}

function validBaseUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 300 || /[\s\u0000-\u001F\u007F]/.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : null
  } catch {
    return null
  }
}

/**
 * Exported body of `skills:engineConfig:save`. Writes the per-engine key
 * (write-only; an empty string clears), base URL and default model, then
 * answers the whole config view so the panel repaints from stored state.
 * Every field is optional: a caller that only sets the key does not rewrite
 * the base URL.
 */
export function applySkillEngineConfig(raw: SkillEngineConfigArgs): SkillEngineConfigResult {
  const payload = raw && typeof raw === 'object' ? raw : {}
  if (!isKeyedEngine(payload.engine)) return { ok: false, code: 'invalid_engine' }
  const engine = payload.engine

  if (payload.key !== undefined) {
    const key = typeof payload.key === 'string' ? payload.key.trim() : ''
    if (key && !ENGINE_KEY_RE.test(key)) return { ok: false, code: 'invalid_key' }
    try { setEngineKey(engine, key) } catch { return { ok: false, code: 'write_failed' } }
  }

  if (payload.baseUrl !== undefined) {
    const baseUrl = validBaseUrl(payload.baseUrl)
    if (baseUrl === null) return { ok: false, code: 'invalid_base_url' }
    // An engine whose CLI owns its endpoint has no base-URL field; a URL here
    // would be silently ignored, so it is refused rather than stored.
    if (!engineUsesBaseUrl(engine) && baseUrl) return { ok: false, code: 'invalid_base_url' }
    try { setEngineBaseUrl(engine, baseUrl) } catch { return { ok: false, code: 'write_failed' } }
  }

  if (payload.model !== undefined) {
    const model = typeof payload.model === 'string' ? payload.model.trim() : ''
    if (model && !ENGINE_MODEL_RE.test(model)) return { ok: false, code: 'invalid_model' }
    try { setEngineModel(engine, model) } catch { return { ok: false, code: 'write_failed' } }
  }

  // A new key or endpoint changes availability, which the registry caches.
  clearEngineDetectionCache()
  return { ok: true, engineConfig: engineConfigView() }
}

function readActiveKeyId(): string {
  try {
    const value = getRawPref('activeApiKeyId')
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

// ── MCP servers (summary only) ────────────────────────────���────────────────

function secretKeyNames(map: Record<string, string> | undefined): string[] {
  if (!map) return []
  return Object.keys(map).filter(name => name.length > 0 && name.length <= 100).slice(0, 50)
}

function runtimeByServer(): Map<string, { status: SkillLoadoutMcp['runtime']; failureReason: string }> {
  const out = new Map<string, { status: SkillLoadoutMcp['runtime']; failureReason: string }>()
  try {
    const reports = readMcpRuntimeReports()
    for (const report of reports.startup) {
      const status = report.status
      if (status !== 'starting' && status !== 'ready' && status !== 'failed' && status !== 'cancelled') continue
      out.set(report.serverName, {
        status,
        failureReason: cleanText((report as { failureReason?: unknown }).failureReason, 120),
      })
    }
  } catch {
    // A runtime read is a hint, never a reason to fail the load.
  }
  return out
}

/**
 * The configured servers, stripped to what a card needs. `env`/`headers`
 * values are dropped here; only their names survive, so the surface can say
 * "3 env keys" without ever holding a credential.
 */
function mcpCards(): SkillLoadoutMcp[] {
  const runtime = runtimeByServer()
  const out: SkillLoadoutMcp[] = []
  for (const server of readMcpServers()) {
    const name = cleanToolId(server.name)
    if (!name) continue
    const live = runtime.get(name)
    const endpoint = server.url
      ? cleanText(server.url, 500)
      : [server.command || '', ...(server.args || []).slice(0, 3)].join(' ').trim().slice(0, 200)
    out.push({
      name,
      type: server.type,
      endpoint,
      command: typeof server.command === 'string' ? server.command : '',
      args: Array.isArray(server.args) ? server.args.map(String).slice(0, 32) : [],
      url: typeof server.url === 'string' ? server.url : '',
      disabled: server.disabled === true,
      envKeys: secretKeyNames(server.env),
      headerKeys: secretKeyNames(server.headers),
      runtime: live ? live.status : '',
      failureReason: live ? live.failureReason : '',
    })
    if (out.length >= 200) break
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

function mcpInfo(): { engine: string; path: string; format: string } {
  try {
    const info = getMcpConfigInfo()
    return { engine: info.engine, path: info.path, format: info.format }
  } catch {
    return { engine: '', path: '', format: '' }
  }
}

/** Engines whose turn adapter reads MCP config at all. */
function engineReadsMcp(engine: string): boolean {
  return engine === 'codex' || engine === 'claude'
}

// ── Validation ─────────────────────────────────────────────────────────────

/**
 * Validate and shape one save request. A refusal happens before any write, so a
 * malformed payload cannot become a durable loadout or a pref change.
 *
 * `engine === undefined` keeps the current equipment; `null` empties it while
 * leaving the persisted preference alone; any other value must be a registry
 * id. An engine that is already equipped is not re-checked for availability:
 * it can lose its binary/key later, and a skill-only save must not fail
 * because the equipment is stale (the slot is painted as locked). A save that
 * *changes* the engine is checked for availability; the model is independent
 * of the engine and is stored on shape alone.
 *
 * Key and MCP slots follow the same "applies what it says" rule:
 *   - `keyId === undefined` keeps the current key; `null` clears it; any other
 *     value must name a live pool entry. A *newly* equipped entry must be
 *     usable (enabled, not exhausted, has a key); an already-equipped stale
 *     entry is left alone so a skill-only save can still succeed.
 *   - `skills`, `workflows` and `experts` are flat id lists. `undefined` keeps
 *     the current list; otherwise every non-empty id must exist in its live
 *     catalogue (skills scan, `prefs.workflows`, `prefs.personas`). Each list
 *     is deduplicated and bounded by `MAX_EQUIPPED_ITEMS`.
 *   - `mcpServerIds === undefined` keeps the current list; otherwise every id
 *     must name a configured server (deduplicated, same bound).
 */
function validateSave(
  raw: SavePayload,
  current: SkillLoadout,
  knownSkillIds: Set<string>,
  knownWorkflowIds: Set<string>,
  knownExpertIds: Set<string>,
  pool: RawPoolEntry[],
  mcpNames: Set<string>,
): { ok: true; loadout: SkillLoadout } | { ok: false; code: SkillLoadoutSaveCode } {
  const currentEngine = current.engine
  let engine: SkillLoadout['engine']
  if (raw.engine === undefined) engine = currentEngine
  else if (raw.engine === null) engine = null
  else if (isEngineId(raw.engine)) engine = raw.engine
  else return { ok: false, code: 'unknown_engine' }

  // A model id is accepted on shape alone (non-empty, bounded, no spaces).
  // Whether the *selected engine* serves it is the engine's call at turn time,
  // not a save-time gate, so an uncatalogued id is stored rather than refused.
  // `undefined` keeps the current equipment, `null`/'' empties the slot.
  let model: string | null = current.model
  if (raw.model !== undefined) {
    if (raw.model === null || raw.model === '') {
      model = null
    } else {
      const candidate = cleanModelId(raw.model)
      if (!candidate) return { ok: false, code: 'unknown_model' }
      model = candidate
    }
  }

  // The engine slot must name an engine this build can run. A model is
  // independent of the engine: any non-empty id is stored, even one whose
  // family differs from the engine. The engine decides whether it serves the
  // id on the turn; AIPA never refuses the pair or rewrites the model.
  if (engine !== null && engine !== currentEngine && !engineAvailability(engine).available) {
    return { ok: false, code: 'engine_unavailable' }
  }

  let equippedSkills: SkillLoadoutItems = current.equippedSkills.slice()
  if (raw.skills !== undefined) {
    if (!Array.isArray(raw.skills) || raw.skills.length > MAX_EQUIPPED_ITEMS) {
      return { ok: false, code: 'invalid_skills' }
    }
    const next: SkillLoadoutItems = []
    const seen = new Set<string>()
    for (const value of raw.skills) {
      if (value === null || value === undefined || value === '') continue
      const parts = parseSkillId(value)
      if (!parts) return { ok: false, code: 'invalid_skill' }
      const id = makeSkillId(parts.source, parts.dir)
      if (!knownSkillIds.has(id)) return { ok: false, code: 'unknown_skill' }
      if (seen.has(id)) continue
      seen.add(id)
      next.push(id)
    }
    equippedSkills = next
  }

  // ── Workflow and expert lists ─────────────────────────────────────────
  // Same "applies what it says" rule as the skill list. A save naming an id
  // the store no longer has is refused, so the file cannot claim equipment the
  // next turn cannot resolve.
  let equippedWorkflows: SkillLoadoutItems = current.equippedWorkflows.slice()
  if (raw.workflows !== undefined) {
    if (!Array.isArray(raw.workflows) || raw.workflows.length > MAX_EQUIPPED_ITEMS) {
      return { ok: false, code: 'invalid_workflows' }
    }
    const next: SkillLoadoutItems = []
    const seen = new Set<string>()
    for (const value of raw.workflows) {
      if (value === null || value === undefined || value === '') continue
      const id = cleanToolId(value)
      if (!id) return { ok: false, code: 'invalid_workflow' }
      if (!knownWorkflowIds.has(id)) return { ok: false, code: 'unknown_workflow' }
      if (seen.has(id)) continue
      seen.add(id)
      next.push(id)
    }
    equippedWorkflows = next
  }

  let equippedExperts: SkillLoadoutItems = current.equippedExperts.slice()
  if (raw.experts !== undefined) {
    if (!Array.isArray(raw.experts) || raw.experts.length > MAX_EQUIPPED_ITEMS) {
      return { ok: false, code: 'invalid_experts' }
    }
    const next: SkillLoadoutItems = []
    const seen = new Set<string>()
    for (const value of raw.experts) {
      if (value === null || value === undefined || value === '') continue
      const id = cleanToolId(value)
      if (!id) return { ok: false, code: 'invalid_expert' }
      if (!knownExpertIds.has(id)) return { ok: false, code: 'unknown_expert' }
      if (seen.has(id)) continue
      seen.add(id)
      next.push(id)
    }
    equippedExperts = next
  }

  // ── Key slot ──────────────────────────────────────────────────────────
  let keyId: string | null = current.keyId
  if (raw.keyId !== undefined) {
    if (raw.keyId === null || raw.keyId === '') {
      keyId = null
    } else {
      const candidate = cleanToolId(raw.keyId)
      if (!candidate) return { ok: false, code: 'invalid_key' }
      const entry = pool.find(row => row.id === candidate)
      if (!entry) return { ok: false, code: 'unknown_key' }
      // Only a *new* equip is gated; an entry that lost its key/quota while
      // already equipped stays in the slot (painted locked) like a stale skill.
      if (candidate !== current.keyId && !(entry.enabled && !entry.exhausted && entry.apiKey)) {
        return { ok: false, code: 'key_locked' }
      }
      keyId = candidate
    }
  }

  // ── MCP slot ──────────────────────────────────────────────────────────
  let mcpServerIds: string[] = current.mcpServerIds.slice()
  if (raw.mcpServerIds !== undefined) {
    if (!Array.isArray(raw.mcpServerIds) || raw.mcpServerIds.length > MAX_EQUIPPED_ITEMS) {
      return { ok: false, code: 'invalid_mcp' }
    }
    const next: string[] = []
    const mcpSeen = new Set<string>()
    for (const value of raw.mcpServerIds) {
      if (value === null || value === undefined || value === '') continue
      const name = cleanToolId(value)
      if (!name) return { ok: false, code: 'invalid_mcp' }
      if (!mcpNames.has(name)) return { ok: false, code: 'unknown_mcp' }
      if (mcpSeen.has(name)) continue
      mcpSeen.add(name)
      next.push(name)
    }
    mcpServerIds = next
  }

  return {
    ok: true,
    loadout: normalizeSkillLoadout({
      version: 3,
      engine,
      model,
      equippedSkills,
      equippedWorkflows,
      equippedExperts,
      keyId,
      mcpServerIds,
      updatedAt: Date.now(),
    }),
  }
}

/**
 * Exported body of `skills:loadout:load` so the engine harness can prove the
 * registry statuses, the install table and the engine slot agree without
 * standing up an ipcRenderer.
 */
export function buildSkillLoadoutView(): SkillLoadoutView {
  const loadout = readSkillLoadout()
  const known = liveSkillIds()
  const workflowCatalogue = liveWorkflowCatalogue()
  const expertCatalogue = liveExpertCatalogue()
  const knownWorkflows = new Set(workflowCatalogue.map(entry => entry.id))
  const knownExperts = new Set(expertCatalogue.map(entry => entry.id))

  // A skill/workflow/expert deleted since the last launch is dropped from its
  // list rather than painted as a ghost or handed to a turn that cannot
  // resolve it. The pruned list is written back so the next read agrees.
  let needsWrite = false
  const keptSkills = loadout.equippedSkills.filter(id => known.has(id))
  if (keptSkills.length !== loadout.equippedSkills.length) {
    loadout.equippedSkills = keptSkills
    needsWrite = true
  }
  const keptWorkflows = loadout.equippedWorkflows.filter(id => knownWorkflows.has(id))
  if (keptWorkflows.length !== loadout.equippedWorkflows.length) {
    loadout.equippedWorkflows = keptWorkflows
    needsWrite = true
  }
  const keptExperts = loadout.equippedExperts.filter(id => knownExperts.has(id))
  if (keptExperts.length !== loadout.equippedExperts.length) {
    loadout.equippedExperts = keptExperts
    needsWrite = true
  }

  // The equipped model is kept even when it is not in the catalogue: it is a
// stored preference, and the engine runs (or rejects) it on the next turn. The
// surface paints a synthetic card for an off-catalogue id rather than showing
// an empty slot.
  const models = modelCatalogue()
  if (loadout.model && !models.some(model => model.id === loadout.model)) {
    models.push({ id: loadout.model, name: loadout.model, family: modelFamilyOf(loadout.model) })
  }

  // ── Key slot reconciliation ───────────────────────────────────────────
  // A deleted pool entry is dropped. The `activeApiKeyId` preference is the
  // key that actually runs a turn, so when the slot is empty (or was pruned)
  // and the active id still names a usable entry, the slot adopts it: the
  // equipment screen shows the key in effect rather than a misleading empty
  // slot. An entry that was merely disabled/exhausted stays visible (locked)
  // if the file names it; adopting never picks an unusable entry.
  const pool = readPoolEntries()
  const poolById = new Map(pool.map(entry => [entry.id, entry]))
  const activeId = readActiveKeyId()
  if (loadout.keyId && !poolById.has(loadout.keyId)) {
    loadout.keyId = null
    needsWrite = true
  }
  if (!loadout.keyId && activeId) {
    const active = poolById.get(activeId)
    if (active && active.enabled && !active.exhausted && active.apiKey) {
      loadout.keyId = active.id
      needsWrite = true
    }
  }

  // ── MCP slot reconciliation ───────────────────────────────────────────
  // A server removed from the config is pruned from the slot: it cannot be
  // equipped if it does not exist, and a stale id would make the next save
  // refuse. The MCP *config* is not touched on load; enabling is a save.
  const servers = mcpCards()
  const serverNames = new Set(servers.map(server => server.name))
  const keptMcp = loadout.mcpServerIds.filter(name => serverNames.has(name)).slice(0, MAX_EQUIPPED_ITEMS)
  if (keptMcp.length !== loadout.mcpServerIds.length) {
    loadout.mcpServerIds = keptMcp
    needsWrite = true
  }

  const selected = getSelectedEngineId()
  // The pref is what the dispatcher actually runs, so the slot follows it when
  // the file and the pref disagree (an old fixed-Codex loadout, or Settings
  // changed the engine). An explicit unequip (`engine: null`) is equipment-only
  // and is left untouched: the last pref still runs turns.
  if (loadout.engine !== null && isEngineId(selected)) loadout.engine = selected

  // A model is independent of the engine, so a loadout that pairs, say, a
  // DeepSeek id with the Codex engine is valid equipment, not a mistake to
  // reconcile away: it is left exactly as written. The engine decides on the
  // turn whether it serves the id and reports its own error if it does not.
  if (needsWrite) writeSkillLoadout(loadout)

  const info = mcpInfo()
  return {
    ok: true,
    loadout: toWireLoadout(loadout),
    models,
    engines: listEngineStatuses(),
    installPackages: ENGINE_INSTALL_PACKAGES,
    engine: selected,
    engineWritable: true,
    keys: pool.map(keyCard),
    keyActiveId: activeId,
    engineConfig: engineConfigView(),
    mcpServers: servers,
    workflows: workflowCatalogue,
    experts: expertCatalogue,
    mcpEngine: info.engine,
    mcpConfigPath: info.path,
    mcpFormat: info.format,
    engineReadsMcp: engineReadsMcp(selected),
  }
}

/**
 * Apply the MCP slot as a diff: a server added to the slot is enabled, one
 * removed is disabled, and servers the slot never named are left exactly as
 * the user set them. Returns false when a writer refused, so the loadout file
 * is not written over a config change that did not happen.
 */
function applyMcpEquipment(previous: string[], next: string[]): boolean {
  const before = new Set(previous)
  const after = new Set(next)
  let ok = true
  for (const name of next) {
    if (before.has(name)) continue
    const result = setMcpServerEnabledRouted(name, true)
    if (!result.success) ok = false
  }
  for (const name of previous) {
    if (after.has(name)) continue
    const result = setMcpServerEnabledRouted(name, false)
    if (!result.success) ok = false
  }
  return ok
}

/**
 * Exported body of `skills:loadout:save`. Applies the model, engine, key and
 * MCP equipment before the durable loadout write, so the file never claims a
 * state the next turn will not use.
 */
export function applySkillLoadoutSave(raw: SavePayload): SaveResult {
  const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const models = modelCatalogue()
  const current = readSkillLoadout()
  const pool = readPoolEntries()
  const mcpNames = new Set(readMcpServers().map(server => server.name))
  const checked = validateSave(
    payload,
    current,
    liveSkillIds(),
    new Set(liveWorkflowCatalogue().map(entry => entry.id)),
    new Set(liveExpertCatalogue().map(entry => entry.id)),
    pool,
    mcpNames,
  )
  if (!checked.ok) return { ok: false, code: checked.code }

  // Apply the preferences first: if a store write fails, the loadout file must
  // not claim an engine/model/key the next turn will not use. A null engine is
  // an equipment-only change and never clears the last selected engine.
  try {
    if (checked.loadout.model) setPref('model', checked.loadout.model)
    if (checked.loadout.engine) setSelectedEngineId(checked.loadout.engine)
    // The key slot only writes `activeApiKeyId` when the equipment changed, so
    // a skill-only save cannot clear a key the Settings pool chose. The guard
    // compares the *active* id too: an empty slot means "follow whatever the
    // pool has active", so it must not overwrite a newer Settings choice.
    if (checked.loadout.keyId !== current.keyId) {
      if (checked.loadout.keyId) setRawPref('activeApiKeyId', checked.loadout.keyId)
      else if (readActiveKeyId() === current.keyId) setRawPref('activeApiKeyId', null)
    }
  } catch {
    return { ok: false, code: 'pref_write_failed' }
  }

  // MCP is a config write, not a pref: apply the diff and stop before the
  // loadout file if the config writer refused, so the two never disagree.
  if (!applyMcpEquipment(current.mcpServerIds, checked.loadout.mcpServerIds)) {
    return { ok: false, code: 'mcp_apply_failed' }
  }

  if (!writeSkillLoadout(checked.loadout)) {
    return { ok: false, code: 'write_failed' }
  }
  return {
    ok: true,
    loadout: toWireLoadout(checked.loadout),
    models,
    engine: getSelectedEngineId(),
  }
}

export function registerSkillLoadoutHandlers(): void {
  safeHandle('skills:loadout:load', () => buildSkillLoadoutView())
  safeHandle('skills:loadout:save', (_event, raw: SavePayload): SaveResult => {
    return applySkillLoadoutSave(raw)
  })
  // Per-engine credentials and endpoint, moved here from Settings. The engine
  // card is where the user equips an engine, so its key and base URL belong
  // beside it rather than in a second screen.
  safeHandle('skills:engineConfig:save', (_event, raw: SkillEngineConfigArgs) => {
    const result = applySkillEngineConfig(raw)
    // A key/URL/model change can flip availability (key_missing), so the
    // panel gets the fresh registry statuses in the same answer.
    return { ...result, engines: listEngineStatuses() }
  })
  // Per-key quota lookup. The payload is `{ id }` only; the stored key is read
  // in main and sent to the provider's official endpoint, and never returned.
  // Relays / unknown hosts answer `{ ok: true, supported: false }` instead of
  // calling an endpoint they do not own.
  safeHandle('skills:keyQuota', (_event, raw: unknown): Promise<KeyQuotaAnswer> => {
    return checkKeyQuotaRequest(raw, () => readPoolEntries().map(entry => ({
      id: entry.id,
      apiKey: entry.apiKey,
      baseUrl: entry.baseUrl,
    })))
  })
}