/**
 * Protocol-aware relay endpoints.
 *
 * A relay commonly serves both wire protocols on sibling route prefixes:
 * `/openai` speaks the OpenAI API and `/claude` (or `/anthropic`) speaks the
 * Anthropic Messages API. A pool entry stores *one* base URL, and both engine
 * families read that one value under their own variable name, so the Claude
 * CLI used to POST to `/openai/v1/messages`, get a 404, and report it as
 * "There's an issue with the selected model (…)" — a working key that looked
 * broken, while the same key answered quick ask through an inherited route.
 *
 * Each family derives its own endpoint here. Only the exact trailing route
 * segments are swapped; a host without them (api.openai.com, api.deepseek.com,
 * api.anthropic.com, openrouter's /api/v1) is left untouched, so ordinary
 * keys keep the URL the user typed.
 */

const ANTHROPIC_ROUTE = /(^|\/)(claude|anthropic)$/i
const OPENAI_ROUTE = /(^|\/)openai$/i

function clean(baseUrl: string): string {
  return String(baseUrl || '').trim().replace(/\/+$/, '')
}

function swap(baseUrl: string, from: RegExp, to: 'claude' | 'openai'): string {
  const base = clean(baseUrl)
  if (!base) return ''
  if (!from.test(base)) return base
  return base.replace(from, (_match, prefix: string) => `${prefix}${to}`)
}

/** The endpoint a Claude CLI (Anthropic Messages) should talk to. */
export function anthropicBaseUrl(baseUrl: string): string {
  return swap(baseUrl, OPENAI_ROUTE, 'claude')
}

/** The endpoint a Codex / OpenAI-protocol turn should talk to. */
export function openAiBaseUrl(baseUrl: string): string {
  return swap(baseUrl, ANTHROPIC_ROUTE, 'openai')
}
