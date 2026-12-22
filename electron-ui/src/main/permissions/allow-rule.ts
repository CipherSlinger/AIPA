/**
 * Permission rules written by the backend when the user picks "Always allow"
 * on a permission card (the pet chat panel, the pet attention surface, or the
 * renderer's own PermissionCard).
 *
 * There is no rule editor in Settings any more: the card is the one place a
 * standing rule is created, and main is the one writer. Keeping the writer in
 * main means every surface (renderer window, pet menu, pet surface) creates the
 * same rule in the same file, and no renderer needs the CLI settings bridge for
 * this.
 *
 * Claude Code rules go into `~/.claude/settings.json` `permissions.allow`
 * (or `permissions.deny` for an always-deny answer), deduped, while every other
 * key in that document is preserved by the existing atomic writer.
 *
 * Codex has two standing-allow mechanisms:
 *   - `rules/default.rules` execpolicy `prefix_rule(..., decision="allow")`
 *     entries, one per model-proposed command prefix. Codex reads the `.rules`
 *     files in `$CODEX_HOME/rules/` on load.
 *   - `[projects.'<cwd>'] trust_level = "trusted"` in `$CODEX_HOME/config.toml`,
 *     used when a file-change approval asked for a trusted root.
 * Both edits are surgical and only run on the pieces they own.
 */
import * as fs from 'fs'
import * as path from 'path'
import { readCLISettings, writeCLISettings } from '../config/cli-settings-manager'
import { getCodexHome } from '../config/codex-config-manager'
import { createLogger } from '../utils/logger'

const log = createLogger('allow-rule')

/** Max rule length the CLI settings bridge accepts (see preload-pet-settings). */
const RULE_MAX_LENGTH = 400
/** Max entries kept in one permission list. */
const RULE_LIST_MAX = 200

/**
 * Build a Claude Code permission rule from a tool name + input.
 *
 * Mirrors the renderer's `buildPermissionRule`: for Bash/computer commands the
 * rule is the first word with a wildcard (`Bash(git *)`, `Bash(npm *)`); other
 * tools use the tool name itself (`Edit`, `WebFetch`, …). The transformation is
 * the conservative one — it never widens a read-only tool past what the engine
 * already asked for.
 */
export function buildPermissionRule(toolName: string, toolInput: Record<string, unknown>): string {
  const name = typeof toolName === 'string' ? toolName.trim() : ''
  if ((name === 'Bash' || name === 'computer') && toolInput && toolInput.command) {
    const cmd = String(toolInput.command).trim()
    const firstWord = cmd.split(/\s+/)[0]
    if (firstWord) return `Bash(${firstWord} *)`
  }
  return name
}

function isValidRule(rule: string): boolean {
  return !!rule && rule.length <= RULE_MAX_LENGTH && !/[\u0000-\u001F\u007F]/.test(rule)
}

/**
 * Add one rule to `~/.claude/settings.json` `permissions.<type>`, deduped.
 * Other keys in `permissions` and in the settings document survive untouched.
 * Returns the rule that was written (or null when the tool name was unusable).
 */
export function addClaudePermissionRule(
  type: 'allow' | 'deny',
  toolName: string,
  toolInput: Record<string, unknown>,
): string | null {
  const rule = buildPermissionRule(toolName, toolInput)
  if (!isValidRule(rule)) return null
  try {
    const settings = readCLISettings()
    const perms = (settings.permissions && typeof settings.permissions === 'object' && !Array.isArray(settings.permissions)
      ? settings.permissions
      : {}) as Record<string, unknown>
    const existing = Array.isArray(perms[type])
      ? (perms[type] as unknown[]).filter((r): r is string => typeof r === 'string')
      : []
    if (existing.includes(rule)) return rule
    const list = [...existing, rule].slice(-RULE_LIST_MAX)
    writeCLISettings({ permissions: { ...perms, [type]: list } })
    log.info(`claude ${type} rule added: ${rule}`)
    return rule
  } catch (err) {
    log.warn(`could not write Claude ${type} rule for ${toolName}:`, String(err))
    return null
  }
}

/**
 * Convert an execpolicy token into a Starlark string literal. JSON string
 * escaping is a valid subset of Starlark's basic-string syntax.
 */
function starlarkString(value: string): string {
  return JSON.stringify(value)
}

/** Render one `prefix_rule(...)` entry, stable and readable. */
function prefixRuleBlock(tokens: string[]): string {
  const pattern = `[${tokens.map(starlarkString).join(', ')}]`
  return [
    'prefix_rule(',
    `    pattern = ${pattern},`,
    '    decision = "allow",',
    '    justification = "Allowed from AIPA",',
    ')',
  ].join('\n')
}

function getCodexRulesPath(): string {
  return path.join(getCodexHome(), 'rules', 'default.rules')
}

/**
 * Append a `prefix_rule` for a Codex execpolicy amendment to
 * `$CODEX_HOME/rules/default.rules`, skipping duplicates. Best-effort: a
 * failure is logged and never blocks the approval response.
 */
export function appendCodexPrefixRule(tokens: string[]): boolean {
  const pattern = tokens.filter((t): t is string => typeof t === 'string' && t.length > 0 && t.length <= 200)
  if (pattern.length === 0) return false
  try {
    const rulesPath = getCodexRulesPath()
    const rulesDir = path.dirname(rulesPath)
    if (!fs.existsSync(rulesDir)) fs.mkdirSync(rulesDir, { recursive: true })
    let existing = ''
    try { existing = fs.readFileSync(rulesPath, 'utf-8') } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const block = prefixRuleBlock(pattern)
    // Normalize line endings so a CRLF file does not grow `\r\r\n` on append.
    const normalized = existing.replace(/\r\n/g, '\n')
    const fingerprint = `pattern = [${pattern.map(starlarkString).join(', ')}]`
    if (normalized.includes(fingerprint)) return true
    const separator = normalized.length === 0 ? '' : normalized.endsWith('\n') ? '\n' : '\n\n'
    const next = `${normalized}${separator}${block}\n`
    const tmpPath = `${rulesPath}.tmp.${Date.now()}`
    fs.writeFileSync(tmpPath, next, 'utf-8')
    fs.renameSync(tmpPath, rulesPath)
    log.info(`codex prefix_rule added: ${pattern.join(' ')}`)
    return true
  } catch (err) {
    log.warn('could not append codex prefix rule:', String(err))
    return false
  }
}

/** Quote a TOML table key the way `~/.codex/config.toml` writes project paths. */
function tomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key
  // Codex itself writes paths as single-quoted literal strings so Windows
  // backslashes need no escaping.
  if (!key.includes("'")) return `'${key}'`
  return JSON.stringify(key)
}

/**
 * Canonical project-key spelling Codex uses in `config.toml`: on Windows the
 * path is lowercased with backslashes (`c:\users\x\proj`); elsewhere it is
 * kept as given with trailing separators stripped.
 */
function projectKey(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, '')
  return process.platform === 'win32'
    ? trimmed.replace(/\//g, '\\').toLowerCase()
    : trimmed
}

/**
 * Mark a project directory as trusted in `$CODEX_HOME/config.toml`
 * (`[projects.'<cwd>'] trust_level = "trusted"`), preserving every other table
 * and key byte-for-byte. Best-effort; returns false on failure.
 */
export function ensureCodexProjectTrusted(cwd: string): boolean {
  const raw = typeof cwd === 'string' ? cwd.trim() : ''
  if (!raw) return false
  try {
    const configPath = path.join(getCodexHome(), 'config.toml')
    const existed = fs.existsSync(configPath)
    const content = existed ? fs.readFileSync(configPath, 'utf-8') : ''
    const normalized = content.replace(/\r\n/g, '\n')
    const targetPath = projectKey(raw)

    // Find an existing `[projects.'…']` table for this path.
    const lines = normalized.split('\n')
    const headerRe = /^\s*\[projects\.('([^']*)'|"([^"]*)"|([^\]]+))\]\s*(?:#.*)?$/
    let headerIndex = -1
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(headerRe)
      if (!m) continue
      const key = m[2] ?? m[3] ?? m[4] ?? ''
      if (projectKey(key) === targetPath) { headerIndex = i; break }
    }

    if (headerIndex >= 0) {
      // Walk this table until the next table header; set or append trust_level.
      let end = lines.length
      let trustIndex = -1
      for (let i = headerIndex + 1; i < lines.length; i++) {
        if (/^\s*\[/.test(lines[i])) { end = i; break }
        if (/^\s*trust_level\s*=/.test(lines[i])) trustIndex = i
      }
      if (trustIndex >= 0) {
        if (/^\s*trust_level\s*=\s*"trusted"\s*(?:#.*)?$/.test(lines[trustIndex])) return true
        lines[trustIndex] = 'trust_level = "trusted"'
      } else {
        lines.splice(end, 0, 'trust_level = "trusted"')
      }
      writeAtomic(configPath, lines.join('\n'))
      return true
    }

    const header = `[projects.${tomlKey(targetPath)}]`
    // Match Codex's own canonical spelling so a future read finds the entry.
    const body = `${header}\ntrust_level = "trusted"\n`
    const trimmed = normalized.replace(/\n+$/, '')
    const next = (trimmed ? `${trimmed}\n\n` : '') + body
    writeAtomic(configPath, next)
    return true
  } catch (err) {
    log.warn('could not trust codex project:', String(err))
    return false
  }
}

function writeAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${Date.now()}`
  fs.writeFileSync(tmpPath, content, 'utf-8')
  fs.renameSync(tmpPath, filePath)
}