/**
 * Which engine may run a small, hidden LLM turn?
 *
 * The persisted `engine` selection is authoritative for every turn, including
 * suggestions, recaps, speculation, automations and the tutorial probe. This
 * module is the thin compatibility surface older callers use: it reports the
 * selected engine when it can run, and `none` with an honest reason when it
 * cannot. It never falls back to a different engine.
 *
 * Codex remains the default. Claude keeps its legacy env assembly because the
 * StreamBridge needs credentials in the child environment.
 */
import { getApiKey } from '../config/config-manager'
import { engineAvailability, getSelectedEngineId } from '../engines/registry'
import type { EngineId } from '../engines/types'
import type { GenericCliEngineId } from '../engines/specs'
import { createLogger } from '../utils/logger'

const log = createLogger('aux-engine')

export type AuxiliaryEngine =
  | { kind: 'codex' }
  /** The legacy Claude CLI, authenticated by an Anthropic key or a Claude login. */
  | { kind: 'claude'; source: 'legacy'; env: Record<string, string> }
  /** Every headless CLI engine runs through the generic CLI adapter. */
  | { kind: GenericCliEngineId }
  | { kind: 'deepseek' }
  | { kind: 'none'; reason: string }

let loggedUnavailableFor: string | null = null

/** The credentials the legacy Claude bridge must place in its child env. */
function claudeEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  if (process.env.ANTHROPIC_API_KEY) {
    env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
  } else if (process.env.ANTHROPIC_AUTH_TOKEN) {
    env.ANTHROPIC_AUTH_TOKEN = process.env.ANTHROPIC_AUTH_TOKEN
  } else {
    const key = (() => { try { return getApiKey() } catch { return '' } })()
    if (key.startsWith('sk-ant-')) env.ANTHROPIC_API_KEY = key
    // OAuth login: the CLI reads its own credentials file. The empty key is a
    // marker, not a credential.
    else env.ANTHROPIC_API_KEY = ''
  }
  return env
}

export function resolveAuxiliaryEngine(): AuxiliaryEngine {
  const id: EngineId = getSelectedEngineId()
  const status = engineAvailability(id)
  if (!status.available) {
    return { kind: 'none', reason: status.reason || 'engine_unavailable' }
  }
  if (id === 'codex') return { kind: 'codex' }
  if (id === 'claude') return { kind: 'claude', source: 'legacy', env: claudeEnv() }
  return { kind: id }
}

/**
 * Log the disabled state once, not once per suggestion. These features fire
 * after every assistant turn; a warning per turn would bury the log.
 */
export function noteAuxiliaryEngineUnavailable(reason: string): void {
  if (loggedUnavailableFor === reason) return
  loggedUnavailableFor = reason
  log.info(`Hidden LLM features are off: ${reason}`)
}

/**
 * Session titles are derived locally.
 *
 * The previous implementation spawned `cli generate-session-title`, but the
 * shipped legacy CLI has no such subcommand — every call paid for a process
 * start only to fall back to `description.slice(0, 40)`. Deriving the title
 * here keeps the result identical, removes the spawn, and works on every
 * engine.
 */
export function deriveSessionTitle(description: string): string {
  const firstLine = description
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .find(Boolean) ?? ''

  const cleaned = firstLine
    // Markdown headings / quotes / list markers at the start of the prompt.
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[>*\-+\s]+/, '')
    // [label](url) → label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Inline code/emphasis markers read as noise in a sidebar row.
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return ''
  const chars = Array.from(cleaned)
  return chars.length > 40 ? `${chars.slice(0, 40).join('').trimEnd()}…` : cleaned
}
