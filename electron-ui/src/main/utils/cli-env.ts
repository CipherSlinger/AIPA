/**
 * Sanitize environment variables passed to CLI child processes.
 * Only passes through an explicit allowlist to prevent leaking secrets
 * (AWS keys, GitHub tokens, etc.) from the parent process environment.
 */

import { resolveGitBashPath } from './git-bash'

const ALWAYS_PASS = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'COMSPEC',
  'LANG',
  'LC_ALL',
  // Windows-specific system vars
  'SystemDrive',
  'windir',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  // Node.js / npm context
  'NODE_ENV',
])

const CONDITIONAL_PASS = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CLI_PATH',
  'CLAUDE_NODE_PATH',
  // The CLI refuses to start on Windows without a git-bash it can find; the
  // documented override must survive the allowlist or every spawn fails.
  'CLAUDE_CODE_GIT_BASH_PATH',
  'NODE_PATH',
  'NO_COLOR',
  'TERM',
  'TERM_PROGRAM',
  // Allow explicit overrides
  'CLAUDECODE',
])

/**
 * Variables that only an explicit override may set.
 *
 * `ANTHROPIC_MODEL` inherited from the shell silently wins over the equipped
 * model — worst of all on the one-shot fallback, whose whole point is to spawn
 * *without* a model: the rejected id came back from the parent environment and
 * the retry failed the same way. AIPA's model comes from its own settings.
 */
const EXPLICIT_ONLY = new Set(['ANTHROPIC_MODEL'])

/**
 * Returns a filtered environment object containing only allowlisted variables
 * from process.env, merged with the provided overrides (which are always passed through).
 */
export function sanitizeEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const result: Record<string, string> = {}
  // An explicit key from the caller is the credential of record: an inherited
  // `ANTHROPIC_AUTH_TOKEN` (e.g. from the shell the app was launched in) would
  // otherwise take precedence in the CLI and send the wrong account's token.
  const explicitKey = Object.entries(overrides).some(
    ([key, value]) => key.toUpperCase() === 'ANTHROPIC_API_KEY' && Boolean(value),
  )

  // Copy allowlisted vars from parent environment
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    // Case-insensitive match on Windows
    const upperKey = key.toUpperCase()
    if (EXPLICIT_ONLY.has(upperKey)) continue
    if (explicitKey && upperKey === 'ANTHROPIC_AUTH_TOKEN') continue
    const matchesAlways = ALWAYS_PASS.has(key) || ALWAYS_PASS.has(upperKey)
    const matchesConditional = CONDITIONAL_PASS.has(key) || CONDITIONAL_PASS.has(upperKey)
    if (matchesAlways || matchesConditional) {
      result[key] = value
    }
  }

  // Merge caller-provided overrides — only allowlisted keys pass through
  // to prevent the renderer from injecting arbitrary env vars (e.g. LD_PRELOAD).
  for (const [key, value] of Object.entries(overrides)) {
    const upperKey = key.toUpperCase()
    const allowed = ALWAYS_PASS.has(key) || ALWAYS_PASS.has(upperKey)
      || CONDITIONAL_PASS.has(key) || CONDITIONAL_PASS.has(upperKey)
    if (allowed) {
      result[key] = value
    }
  }

  // On Windows the CLI aborts with exit code 1 before doing any work unless it
  // can find git-bash, which would make a perfectly valid API key look broken.
  // Fill in a path we located ourselves, but never override an explicit value.
  if (process.platform === 'win32') {
    // Windows env keys are case-insensitive; find any casing before deciding.
    const existingKey = Object.keys(result).find(
      (k) => k.toUpperCase() === 'CLAUDE_CODE_GIT_BASH_PATH',
    )
    const explicit = existingKey !== undefined ? result[existingKey] : undefined
    if (!explicit) {
      const gitBash = resolveGitBashPath()
      if (gitBash) result[existingKey ?? 'CLAUDE_CODE_GIT_BASH_PATH'] = gitBash
    }
  }

  return result
}
