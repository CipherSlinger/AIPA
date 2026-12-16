/**
 * Per-engine credentials and configuration.
 *
 * Codex keeps its existing Settings key + `apiKeyPool` untouched. The engines
 * added here get their own pref slots, encrypted with the same safeStorage
 * helper the app key uses. Nothing in this module is ever logged.
 *
 * `KEYED_ENGINE_IDS` is the single list every writer shares (`engine:setKey`,
 * `engine:setConfig`, `skills:engineConfig:save`), so adding an engine here is
 * all those call sites need.
 */
import { decryptSecret, encryptSecret, getPref, setPref } from '../config/config-manager'

export type KeyedEngineId = 'deepseek' | 'gemini' | 'qwen'

export const KEYED_ENGINE_IDS: readonly KeyedEngineId[] = ['deepseek', 'gemini', 'qwen']

/**
 * The pref field holding each engine's encrypted key. The type is a single
 * literal per engine; `StoreSchema` declares the same fields, so a missing one
 * is a compile error.
 */
const KEY_FIELD: Record<KeyedEngineId, keyof EnginePrefFields> = {
  deepseek: 'engineDeepseekKeyEncrypted',
  gemini: 'engineGeminiKeyEncrypted',
  qwen: 'engineQwenKeyEncrypted',
}

/** The pref field names this module reads/writes, mirrored in StoreSchema. */
export interface EnginePrefFields {
  engineDeepseekKeyEncrypted: string
  engineDeepseekBaseUrl: string
  engineDeepseekModel: string
  engineGeminiKeyEncrypted: string
  engineGeminiModel: string
  engineQwenKeyEncrypted: string
  engineQwenBaseUrl: string
  engineQwenModel: string
}

const BASE_URL_FIELD: Partial<Record<KeyedEngineId, keyof EnginePrefFields>> = {
  deepseek: 'engineDeepseekBaseUrl',
  qwen: 'engineQwenBaseUrl',
}

const MODEL_FIELD: Record<KeyedEngineId, keyof EnginePrefFields> = {
  deepseek: 'engineDeepseekModel',
  gemini: 'engineGeminiModel',
  qwen: 'engineQwenModel',
}

/** Environment fallbacks, checked before the stored key. */
function envKey(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_API_KEY || ''
    case 'gemini': return process.env.GEMINI_API_KEY || ''
    case 'qwen': return process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY || ''
  }
}

/** Env fallback for an engine's base URL (only engines that use one). */
function envBaseUrl(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
    case 'qwen': return process.env.QWEN_BASE_URL || ''
    default: return ''
  }
}

function envModel(id: KeyedEngineId): string {
  switch (id) {
    case 'deepseek': return process.env.DEEPSEEK_MODEL || 'deepseek-chat'
    case 'gemini': return process.env.GEMINI_MODEL || ''
    case 'qwen': return process.env.QWEN_MODEL || ''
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