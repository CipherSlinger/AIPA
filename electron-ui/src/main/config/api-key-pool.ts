import { getRawPref } from './config-manager'
import { anthropicBaseUrl, openAiBaseUrl } from '../engines/credential-protocol'

/**
 * One resolved credential for a turn: the key the renderer would use, and the
 * relay endpoint that key belongs to (empty for the official host).
 *
 * The pool is the source of truth when it has a usable entry: the named active
 * key when it is enabled and not exhausted, otherwise the first usable one.
 * With no pool entry the single Settings key is the fallback. This is shared by
 * every turn path — renderer sends, the pet chat, quick command, automations
 * and internal turns — because a pool key with a custom base URL only works
 * when both halves reach the child process together.
 */
export interface ActiveApiKeyEntry {
  key: string
  baseUrl: string
}

export function activeApiKeyEntry(): ActiveApiKeyEntry {
  try {
    const pool = getRawPref('apiKeyPool')
    const activeId = getRawPref('activeApiKeyId')
    if (Array.isArray(pool)) {
      const usable = pool.filter((entry): entry is Record<string, unknown> => {
        if (!entry || typeof entry !== 'object') return false
        const record = entry as Record<string, unknown>
        return record.enabled === true && record.exhausted !== true &&
          typeof record.apiKey === 'string' && record.apiKey.length > 0
      })
      const active = typeof activeId === 'string'
        ? usable.find(entry => entry.id === activeId)
        : undefined
      const chosen = active || usable[0]
      if (chosen) {
        return {
          key: chosen.apiKey as string,
          baseUrl: typeof chosen.baseUrl === 'string' ? chosen.baseUrl.trim() : '',
        }
      }
    }
    const single = getRawPref('apiKey')
    return { key: typeof single === 'string' ? single : '', baseUrl: '' }
  } catch {
    return { key: '', baseUrl: '' }
  }
}

/**
 * Merge the resolved credential into a turn environment without overwriting a
 * value the caller supplied. Both engine names are filled because chat turns
 * run on Codex and the legacy CLI fallback reads the Anthropic name; the base
 * URLs follow the same rule. An explicit env from a provider route always wins.
 */
export function withActiveApiKey(env: Record<string, string>): Record<string, string> {
  const resolved = { ...env }
  const entry = activeApiKeyEntry()
  if (entry.key) {
    if (!resolved.OPENAI_API_KEY) resolved.OPENAI_API_KEY = entry.key
    if (!resolved.ANTHROPIC_API_KEY) resolved.ANTHROPIC_API_KEY = entry.key
  }
  if (entry.baseUrl) {
    // The entry holds one URL, but a relay serves each protocol on its own
    // route (`/openai` for OpenAI, `/claude` for Anthropic). Giving the raw
    // URL to both families sent the Claude CLI to `/openai/v1/messages`,
    // whose 404 it reports as a rejected model. Derive per protocol.
    if (!resolved.OPENAI_BASE_URL) resolved.OPENAI_BASE_URL = openAiBaseUrl(entry.baseUrl)
    if (!resolved.ANTHROPIC_BASE_URL) resolved.ANTHROPIC_BASE_URL = anthropicBaseUrl(entry.baseUrl)
  }
  return resolved
}
