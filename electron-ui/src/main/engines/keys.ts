/**
 * Per-engine credentials and configuration.
 *
 * Codex keeps its existing Settings key + `apiKeyPool` untouched. The engines
 * added here get their own pref slots, encrypted with the same safeStorage
 * helper the app key uses. Nothing in this module is ever logged.
 */
import { decryptSecret, encryptSecret, getPref, setPref } from '../config/config-manager'

export type KeyedEngineId = 'deepseek' | 'gemini' | 'qwen'

export const KEYED_ENGINE_IDS: readonly KeyedEngineId[] = ['deepseek', 'gemini', 'qwen']

const KEY_FIELD: Record<KeyedEngineId, 'engineDeepseekKeyEncrypted' | 'engineGeminiKeyEncrypted' | 'engineQwenKeyEncrypted'> = {
  deepseek: 'engineDeepseekKeyEncrypted',
  gemini: 'engineGeminiKeyEncrypted',
  qwen: 'engineQwenKeyEncrypted',
}

/** Environment fallbacks, checked before the stored key. */
function envKey(id: KeyedEngineId): string {
  if (id === 'deepseek') return process.env.DEEPSEEK_API_KEY || ''
  if (id === 'gemini') return process.env.GEMINI_API_KEY || ''
  return process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY || ''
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
  if (id === 'deepseek') {
    return (getPref('engineDeepseekBaseUrl') || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').trim()
  }
  if (id === 'qwen') {
    return (getPref('engineQwenBaseUrl') || process.env.QWEN_BASE_URL || '').trim()
  }
  return ''
}

export function getEngineModel(id: KeyedEngineId): string {
  if (id === 'deepseek') {
    return (getPref('engineDeepseekModel') || process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim()
  }
  if (id === 'gemini') {
    return (getPref('engineGeminiModel') || process.env.GEMINI_MODEL || '').trim()
  }
  return (getPref('engineQwenModel') || process.env.QWEN_MODEL || '').trim()
}

export function setEngineBaseUrl(id: KeyedEngineId, baseUrl: string): void {
  if (id === 'deepseek') setPref('engineDeepseekBaseUrl', String(baseUrl || '').trim())
  else if (id === 'qwen') setPref('engineQwenBaseUrl', String(baseUrl || '').trim())
}

export function setEngineModel(id: KeyedEngineId, model: string): void {
  if (id === 'deepseek') setPref('engineDeepseekModel', String(model || '').trim())
  else if (id === 'gemini') setPref('engineGeminiModel', String(model || '').trim())
  else setPref('engineQwenModel', String(model || '').trim())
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
