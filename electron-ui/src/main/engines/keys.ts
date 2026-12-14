/**
 * Per-engine credentials and configuration.
 *
 * Codex keeps its existing Settings key + `apiKeyPool` untouched. Every other
 * engine that takes a credential gets its own pref slot, encrypted with the
 * same safeStorage helper the app key uses. Nothing in this module is ever
 * logged.
 *
 * `KEYED_ENGINE_IDS` is the single list every writer shares (`engine:setKey`,
+ * `engine:setConfig`, `skills:engineConfig:save`), so adding an engine here is
+ * all those call sites need.
 */
import { decryptSecret, encryptSecret, getPref, setPref } from '../config/config-manager'

export type KeyedEngineId =
  | 'gemini'
  | 'qwen'
  | 'deepseek'
  | 'cursor'
  | 'copilot'
  | 'opencode'
  | 'mimo'
  | 'codebuddy'
  | 'qoder'
  | 'minimax'
  | 'codewhale'
  | 'kimi'
  | 'grok'
  | 'kiro'
  | 'antigravity'
  | 'traecode'
  | 'zcode'

export const KEYED_ENGINE_IDS: readonly KeyedEngineId[] = [
  'gemini',
  'qwen',
  'deepseek',
  'cursor',
  'copilot',
  'opencode',
  'mimo',
  'codebuddy',
  'qoder',
  'minimax',
  'codewhale',
  'kimi',
  'grok',
  'kiro',
  'antigravity',
  'traecode',
  'zcode',
]

/**
 * The pref field holding each engine's encrypted key. The type is a single
 * literal per engine; `StoreSchema` declares the same fields, so a missing one
 * is a compile error.
 */
const KEY_FIELD: Record<KeyedEngineId, keyof EnginePrefFields> = {
  gemini: 'engineGeminiKeyEncrypted',
  qwen: 'engineQwenKeyEncrypted',
  deepseek: 'engineDeepseekKeyEncrypted',
  cursor: 'engineCursorKeyEncrypted',
  copilot: 'engineCopilotKeyEncrypted',
  opencode: 'engineOpencodeKeyEncrypted',
  mimo: 'engineMimoKeyEncrypted',
  codebuddy: 'engineCodebuddyKeyEncrypted',
  qoder: 'engineQoderKeyEncrypted',
  minimax: 'engineMinimaxKeyEncrypted',
  codewhale: 'engineCodewhaleKeyEncrypted',
  kimi: 'engineKimiKeyEncrypted',
  grok: 'engineGrokKeyEncrypted',
  kiro: 'engineKiroKeyEncrypted',
  antigravity: 'engineAntigravityKeyEncrypted',
  traecode: 'engineTraecodeKeyEncrypted',
  zcode: 'engineZcodeKeyEncrypted',
}

/** The pref field names this module reads/writes, mirrored in StoreSchema. */
export interface EnginePrefFields {
  engineGeminiKeyEncrypted: string
  engineGeminiModel: string
  engineQwenKeyEncrypted: string
  engineQwenBaseUrl: string
  engineQwenModel: string
  engineDeepseekKeyEncrypted: string
  engineDeepseekBaseUrl: string
  engineDeepseekModel: string
  engineCursorKeyEncrypted: string
  engineCursorModel: string
  engineCopilotKeyEncrypted: string
  engineCopilotModel: string
  engineOpencodeKeyEncrypted: string
  engineOpencodeBaseUrl: string
  engineOpencodeModel: string
  engineMimoKeyEncrypted: string
  engineMimoBaseUrl: string
  engineMimoModel: string
  engineCodebuddyKeyEncrypted: string
  engineCodebuddyBaseUrl: string
  engineCodebuddyModel: string
  engineQoderKeyEncrypted: string
  engineQoderModel: string
  engineMinimaxKeyEncrypted: string
  engineMinimaxModel: string
  engineCodewhaleKeyEncrypted: string
  engineCodewhaleBaseUrl: string
  engineCodewhaleModel: string
  engineKimiKeyEncrypted: string
  engineKimiModel: string
  engineGrokKeyEncrypted: string
  engineGrokModel: string
  engineKiroKeyEncrypted: string
  engineKiroModel: string
  engineAntigravityKeyEncrypted: string
  engineAntigravityModel: string
  engineTraecodeKeyEncrypted: string
  engineTraecodeModel: string
  engineZcodeKeyEncrypted: string
  engineZcodeModel: string
}

const BASE_URL_FIELD: Partial<Record<KeyedEngineId, keyof EnginePrefFields>> = {
  qwen: 'engineQwenBaseUrl',
  deepseek: 'engineDeepseekBaseUrl',
  opencode: 'engineOpencodeBaseUrl',
  mimo: 'engineMimoBaseUrl',
  codewhale: 'engineCodewhaleBaseUrl',
}

const MODEL_FIELD: Record<KeyedEngineId, keyof EnginePrefFields> = {
  gemini: 'engineGeminiModel',
  qwen: 'engineQwenModel',
  deepseek: 'engineDeepseekModel',
  cursor: 'engineCursorModel',
  copilot: 'engineCopilotModel',
  opencode: 'engineOpencodeModel',
  mimo: 'engineMimoModel',
  codebuddy: 'engineCodebuddyModel',
  qoder: 'engineQoderModel',
  minimax: 'engineMinimaxModel',
  codewhale: 'engineCodewhaleModel',
  kimi: 'engineKimiModel',
  grok: 'engineGrokModel',
  kiro: 'engineKiroModel',
  antigravity: 'engineAntigravityModel',
  traecode: 'engineTraecodeModel',
  zcode: 'engineZcodeModel',
}

/** Environment fallbacks, checked before the stored key. */
function envKey(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_API_KEY || ''
    case 'gemini': return process.env.GEMINI_API_KEY || ''
    case 'qwen': return process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY || ''
    case 'cursor': return process.env.CURSOR_API_KEY || ''
    // Copilot documents a precedence: COPILOT_GITHUB_TOKEN, then GH_TOKEN,
    // then GITHUB_TOKEN.
    case 'copilot':
      return process.env.COPILOT_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
    // OpenCode uses provider keys; OPENAI_API_KEY is the one AIPA maps its own
    // key onto (with OPENAI_BASE_URL when a relay is configured).
    case 'opencode': return process.env.OPENCODE_API_KEY || process.env.OPENAI_API_KEY || ''
    case 'mimo': return process.env.MIMO_API_KEY || ''
    case 'codebuddy': return process.env.CODEBUDDY_API_KEY || process.env.CODEBUDDY_AUTH_TOKEN || ''
    case 'qoder': return process.env.QODER_PERSONAL_ACCESS_TOKEN || ''
    case 'minimax': return process.env.MINIMAX_API_KEY || ''
    case 'codewhale': return process.env.DEEPSEEK_API_KEY || ''
    case 'kimi': return process.env.KIMI_API_KEY || ''
    case 'grok': return process.env.XAI_API_KEY || ''
    case 'kiro': return process.env.KIRO_API_KEY || ''
    case 'antigravity': return process.env.GEMINI_API_KEY || ''
    case 'traecode': return process.env.TRAECLI_PERSONAL_ACCESS_TOKEN || ''
    case 'zcode': return process.env.ZAI_API_KEY || ''
  }
}

/** Env fallback for an engine's base URL (only engines that use one). */
function envBaseUrl(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
    case 'qwen': return process.env.QWEN_BASE_URL || ''
    case 'opencode': return process.env.OPENAI_BASE_URL || ''
    case 'mimo': return process.env.MIMO_BASE_URL || ''
    case 'codewhale': return process.env.DEEPSEEK_BASE_URL || ''
    default: return ''
  }
}

function envModel(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_MODEL || 'deepseek-chat'
    case 'gemini': return process.env.GEMINI_MODEL || ''
    case 'qwen': return process.env.QWEN_MODEL || ''
    case 'opencode': return process.env.OPENCODE_MODEL || ''
    case 'mimo': return process.env.MIMO_MODEL || ''
    case 'kimi': return process.env.KIMI_MODEL || ''
    case 'grok': return process.env.XAI_MODEL || ''
    case 'minimax': return process.env.MINIMAX_MODEL || ''
    case 'zcode': return process.env.ZAI_MODEL || ''
    default: return ''
  }
}

export function getEngineKey(id: KeyedEngineId): string {
  const fromEnv = envKey(id).trim()
  if (fromEnv) return fromEnv
  try {
    return decryptSecret(getPref(KEY_FIELD[id])).trim()
  } catch {
    return ''
  }
}

export function hasEngineKey(id: KeyedEngineId): boolean {
  return Boolean(getEngineKey(id))
}

/** Store (or clear, with '') an engine key. Answers presence, never the key. */
export function setEngineKey(id: KeyedEngineId, key: string): boolean {
  const value = typeof key === 'string' ? key.trim() : ''
  setPref(KEY_FIELD[id], encryptSecret(value))
  return Boolean(value)
}

export function getEngineBaseUrl(id: KeyedEngineId): string {
  const field = BASE_URL_FIELD[id]
  if (!field) return ''
  return ((getPref(field) as string) || envBaseUrl(id)).trim()
}

export function getEngineModel(id: KeyedEngineId): string {
  return ((getPref(MODEL_FIELD[id]) as string) || envModel(id)).trim()
}

/** True when this engine's env table consumes a base URL. */
export function engineUsesBaseUrl(id: KeyedEngineId): boolean {
  return Boolean(BASE_URL_FIELD[id])
}

export function setEngineBaseUrl(id: KeyedEngineId, baseUrl: string): void {
  const field = BASE_URL_FIELD[id]
  if (field) setPref(field, String(baseUrl || '').trim())
}

export function setEngineModel(id: KeyedEngineId, model: string): void {
  setPref(MODEL_FIELD[id], String(model || '').trim())
}

/**
 * Resolve the model that should be sent to an engine.
 *
 * Used for a caller that has no model id of its own, or whose id fails an
 * engine-specific shape check: the engine's configured model (or its default)
 * runs. A selected model is passed through by the adapters themselves; this is
 * only the fallback path. `specAccepts` lets an engine reject an id it knows it
 * cannot parse (a CLI's own model list), not a family lock.
 */
export function resolveEngineModel(
  id: KeyedEngineId,
  requestedModel: string | undefined,
  specAccepts?: (model: string) => boolean,
): string {
  const requested = typeof requestedModel === 'string' ? requestedModel.trim() : ''
  if (requested && (!specAccepts || specAccepts(requested))) return requested
  return getEngineModel(id)
}

export { KEY_FIELD, MODEL_FIELD, BASE_URL_FIELD }