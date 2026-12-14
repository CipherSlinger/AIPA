/**
 * Engine registry and availability.
 *
 * Selection is a persisted preference and is authoritative: the dispatcher
 * runs exactly the selected engine or refuses with `engine_unavailable`. There
 * is deliberately no "fall back to Codex" branch.
 *
 * CLI detection never executes the binary. It scans PATH (the equivalent of
 * `where`/`which`) and checks the documented absolute overrides, so a missing
 * install is a cheap boolean instead of a failed spawn per turn.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { getApiKey, getPref, setPref } from '../config/config-manager'
import { activeApiKeyEntry } from '../config/api-key-pool'
import { getCodexPath } from '../codex/codex-resolver'
import { tryGetCliPath } from '../utils/cli-path'
import { getEngineKey, hasEngineKey } from './keys'
import {
  ENGINE_IDS,
  type EngineAvailability,
  type EngineCapabilities,
  type EngineId,
  type EngineReason,
  type EngineTransport,
} from './types'
import {
  GENERIC_CLI_SPECS,
  isGenericCliEngineId,
  type GenericCliEngineId,
} from './specs'

const LABELS: Record<EngineId, string> = {
  codex: 'Codex',
  claude: 'Claude Code CLI',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code CLI',
  deepseek: 'DeepSeek (API)',
  cursor: 'Cursor Agent',
  copilot: 'Copilot CLI',
  opencode: 'OpenCode',
  mimo: 'MiMo Code',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder CLI',
  minimax: 'MiniMax Code',
  codewhale: 'CodeWhale',
  kimi: 'Kimi Code',
  grok: 'Grok Build',
  kiro: 'Kiro CLI',
  antigravity: 'Antigravity CLI',
  traecode: 'TraeCode',
  zcode: 'ZCode',
}

const TRANSPORTS: Record<EngineId, EngineTransport> = {
  codex: 'app-server',
  claude: 'cli-bridge',
  gemini: 'cli',
  qwen: 'cli',
  deepseek: 'http',
  cursor: 'cli',
  copilot: 'cli',
  opencode: 'cli',
  mimo: 'cli',
  codebuddy: 'cli',
  qoder: 'cli',
  minimax: 'cli',
  codewhale: 'cli',
  kimi: 'cli',
  grok: 'cli',
  kiro: 'cli',
  antigravity: 'cli',
  traecode: 'cli',
  zcode: 'cli',
}

const CODEX_CAPS: EngineCapabilities = {
  guardianAutoReview: true,
  planProgress: true,
  nativeSkillRoots: true,
  toolUse: true,
  approvals: true,
  resume: true,
  streaming: true,
  imageInput: true,
  steer: true,
}

const CLAUDE_CAPS: EngineCapabilities = {
  guardianAutoReview: false,
  planProgress: false,
  nativeSkillRoots: false,
  toolUse: true,
  approvals: true,
  resume: true,
  streaming: true,
  imageInput: false,
  steer: false,
}

const GENERIC_CLI_CAPS: EngineCapabilities = {
  guardianAutoReview: false,
  planProgress: false,
  nativeSkillRoots: false,
  toolUse: true,
  // A non-interactive CLI turn has no request/response approval channel the
  // app can answer; the CLI's own approval mode is what is enforced.
  approvals: false,
  resume: false,
  streaming: true,
  imageInput: false,
  steer: false,
}

const DEEPSEEK_CAPS: EngineCapabilities = {
  guardianAutoReview: false,
  planProgress: false,
  nativeSkillRoots: false,
  toolUse: false,
  approvals: false,
  resume: false,
  streaming: true,
  imageInput: false,
  steer: false,
}

const CAPABILITIES: Record<EngineId, EngineCapabilities> = {
  codex: CODEX_CAPS,
  claude: CLAUDE_CAPS,
  gemini: GENERIC_CLI_CAPS,
  qwen: GENERIC_CLI_CAPS,
  deepseek: DEEPSEEK_CAPS,
  cursor: GENERIC_CLI_CAPS,
  copilot: GENERIC_CLI_CAPS,
  opencode: GENERIC_CLI_CAPS,
  mimo: GENERIC_CLI_CAPS,
  codebuddy: GENERIC_CLI_CAPS,
  qoder: GENERIC_CLI_CAPS,
  minimax: GENERIC_CLI_CAPS,
  codewhale: GENERIC_CLI_CAPS,
  kimi: GENERIC_CLI_CAPS,
  grok: GENERIC_CLI_CAPS,
  kiro: GENERIC_CLI_CAPS,
  antigravity: GENERIC_CLI_CAPS,
  traecode: GENERIC_CLI_CAPS,
  zcode: GENERIC_CLI_CAPS,
}

/**
 * One honest sentence per engine naming what degrades. Phrased per engine
 * rather than copied, because the specific gaps differ (which output the CLI
 * can carry, whether it has a login of its own, whether a terminal result
 * event exists at all).
 */
const DEGRADED_NOTICE: Record<EngineId, string> = {
  codex: '',
  claude:
    'Guardian auto-review, the plan progress card, native skill roots and turn steering are Codex-only; Claude keeps the legacy CLI approval mode.',
  gemini:
    'Gemini streams text and tools only: Guardian auto-review, the plan progress card, native skill roots, per-request approvals, turn steering and native resume are unavailable.',
  qwen:
    'Qwen streams text and tools only: Guardian auto-review, the plan progress card, native skill roots, per-request approvals, turn steering and native resume are unavailable.',
  deepseek:
    'DeepSeek is API text-only: tools, approvals, the plan progress card, native skill roots, turn steering, native resume and image input are unavailable.',
  cursor:
    'Cursor Agent runs one headless turn at a time: AIPA cannot answer its per-request approvals, steer a running turn, resume the CLI session natively or attach images.',
  copilot:
    'Copilot CLI streams text and tools but exposes no approval channel to AIPA, so its own `--allow-all-tools` flag decides tool use; steering, native resume and image input are unavailable.',
  opencode:
    'OpenCode emits steps but no final result event, so a turn ends when the process does; per-request approvals, steering, native resume and image input are unavailable.',
  mimo:
    'MiMo Code shares OpenCode\'s step output, so a turn ends on process exit; approvals are the CLI\'s own flags, and steering, native resume and image input are unavailable.',
  codebuddy:
    'CodeBuddy speaks the Claude-style stream but AIPA has no approval channel into it: approvals, turn steering, the plan card, native resume and image input are unavailable.',
  qoder:
    'Qoder CLI is driven through its own permission mode, not a request channel: per-request approvals, steering, native skill roots, native resume and image input are unavailable.',
  minimax:
    'MiniMax Code reports turn/completed while streaming items, so tool cards are best-effort; AIPA cannot answer its approvals, steer the turn, resume natively or send images.',
  codewhale:
    'CodeWhale streams content and tool events but AIPA cannot answer its approvals or steer the turn; native resume, the plan card and image input are unavailable.',
  kimi:
    'Kimi Code is provisional: it streams text and tools, but its key may only be read from the CLI\'s own config, and approvals, steering, native resume and image input are unavailable.',
  grok:
    'Grok Build is provisional: it always runs with `--always-approve`, and AIPA cannot answer approvals, steer the turn, resume natively or attach images.',
  kiro:
    'Kiro CLI is provisional and runs with `--trust-all-tools`: approvals, steering, native resume, the plan card and image input are unavailable.',
  antigravity:
    'Antigravity CLI is provisional and needs its own gemini provider setting: AIPA cannot answer approvals, steer the turn, resume natively or attach images.',
  traecode:
    'TraeCode is provisional: its JSON output is parsed defensively and a turn ends on process exit; approvals, steering, native resume and image input are unavailable.',
  zcode:
    'ZCode is provisional and community-built: its stream is parsed defensively, a turn ends on process exit, and approvals, steering, native resume and image input are unavailable.',
}

/** Tier B engines: a binary + credential present is all the registry knows. */
const EXPERIMENTAL: ReadonlySet<EngineId> = new Set<EngineId>([
  'kimi',
  'grok',
  'kiro',
  'antigravity',
  'traecode',
  'zcode',
])

const PATH_CACHE_MS = 10_000
const detectionCache = new Map<EngineId, { at: number; value: EngineAvailability }>()

export function isEngineId(value: unknown): value is EngineId {
  return typeof value === 'string' && (ENGINE_IDS as readonly string[]).includes(value)
}

export function engineCapabilities(id: EngineId): EngineCapabilities {
  return CAPABILITIES[id]
}

export function engineDegradedNotice(id: EngineId): string {
  return DEGRADED_NOTICE[id]
}

/** The persisted selection, normalized to a known id. */
export function getSelectedEngineId(): EngineId {
  try {
    const value = getPref('engine')
    return isEngineId(value) ? value : 'codex'
  } catch {
    return 'codex'
  }
}

export function setSelectedEngineId(id: EngineId): void {
  if (!isEngineId(id)) throw new Error('Unknown engine')
  setPref('engine', id)
  clearEngineDetectionCache()
}

export function clearEngineDetectionCache(): void {
  detectionCache.clear()
}

/** PATH/PATHEXT scan. Never runs the candidate. */
export function findOnPath(binary: string, envPath: string = process.env.PATH || ''): string | null {
  if (!binary) return null
  const dirs = envPath.split(path.delimiter).filter(Boolean)
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const names: string[] = []
  if (process.platform === 'win32') {
    for (const ext of extensions) names.push(`${binary}${ext.toLowerCase()}`)
    // `where` also matches the bare name on Windows; check it last.
    names.push(binary)
  } else {
    names.push(binary)
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
      } catch {
        // An unreadable PATH entry is simply not a hit.
      }
    }
  }
  return null
}

function fileExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath)
  } catch {
    return false
  }
}

function codexAuthFile(): string {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
  return path.join(home, 'auth.json')
}

function claudeCredentialsFile(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  return path.join(dir, '.credentials.json')
}

function oauthFile(dir: string): string {
  return path.join(os.homedir(), dir, 'oauth_creds.json')
}

/**
 * The key every turn path actually uses: the active pool entry, then the
 * single Settings key. Reading `getApiKey()` alone would mark a pool-only
 * profile unavailable even though its turns work.
 */
function activeEntry(): { key: string; baseUrl: string } {
  try {
    const pooled = activeApiKeyEntry()
    if (pooled.key) return pooled
  } catch { /* fall through to the single Settings key */ }
  // `activeApiKeyEntry` reads the legacy plaintext slot for its fallback; the
  // single key actually lives encrypted and is exposed by `getApiKey()`.
  try { return { key: getApiKey(), baseUrl: '' } } catch { return { key: '', baseUrl: '' } }
}

function activeKey(): string {
  return activeEntry().key
}

/**
 * A relay/gateway entry carries a non-standard key that may not advertise its
 * protocol in its prefix. Its explicit base URL is the evidence that the user
 * configured the endpoint for an engine, so it counts for either transport.
 */
function hasRelayCredential(): boolean {
  const entry = activeEntry()
  return Boolean(entry.key && entry.baseUrl)
}

/** Whether the stored/pooled/env app key looks like an OpenAI key. */
function hasOpenAiCredential(): boolean {
  if (process.env.OPENAI_API_KEY) return true
  if (fileExists(codexAuthFile())) return true
  if (hasRelayCredential()) return true
  const key = activeKey()
  const anthropic = key.startsWith('sk-ant-')
  return key.startsWith('sk-') && !anthropic
}

function hasAnthropicCredential(): boolean {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return true
  if (fileExists(claudeCredentialsFile())) return true
  if (hasRelayCredential()) return true
  return activeKey().startsWith('sk-ant-')
}

function codexBinary(): string | null {
  try {
    const resolved = getCodexPath()
    if (path.isAbsolute(resolved)) return fileExists(resolved) ? resolved : null
    // `getCodexPath` falls back to the bare name for a PATH install.
    return findOnPath(resolved) || findOnPath('codex')
  } catch {
    return null
  }
}

function claudeBinary(): string | null {
  const bundled = tryGetCliPath()
  if (bundled) return bundled
  return findOnPath('claude')
}

function make(
  id: EngineId,
  binaryPath: string | null,
  credential: boolean,
  requiresKey: boolean,
): EngineAvailability {
  let reason: EngineReason = 'ok'
  if (!binaryPath && id !== 'deepseek') reason = 'not_installed'
  else if (requiresKey && !credential) reason = 'key_missing'
  const available = reason === 'ok'

  let installHint = ''
  if (id === 'codex') {
    if (!binaryPath) installHint = 'Install Codex with: npm install -g @openai/codex'
    else if (!credential) installHint = 'Add an OpenAI/Codex key in Settings, or sign in with the Codex CLI.'
  } else if (id === 'claude') {
    if (!binaryPath) installHint = 'The bundled Claude Code CLI is missing; set CLAUDE_CLI_PATH or install `claude`.'
    else if (!credential) installHint = 'Add an Anthropic API key in Settings, or sign in with the Claude CLI.'
  } else if (id === 'deepseek') {
    if (!credential) installHint = 'Add a DeepSeek API key in Settings.'
  } else if (isGenericCliEngineId(id)) {
    // The spec table owns the concrete hint (package or docs URL and the one
    // uncertainty where one exists).
    const spec = GENERIC_CLI_SPECS[id]
    if (!binaryPath) installHint = spec.installHint
    else if (requiresKey && !credential) {
      installHint = `Configure a credential for ${spec.label} in Settings, or sign in with the CLI.`
    }
  }

  return {
    id,
    label: LABELS[id],
    transport: TRANSPORTS[id],
    available,
    reason,
    installHint,
    hasKey: credential,
    requiresKey,
    ...(binaryPath ? { binaryPath } : {}),
    capabilities: CAPABILITIES[id],
    degradedNotice: DEGRADED_NOTICE[id],
    experimental: EXPERIMENTAL.has(id),
  }
}

/** First candidate binary name that exists on PATH, or null. Never executes. */
function genericCliBinary(id: GenericCliEngineId): string | null {
  for (const name of GENERIC_CLI_SPECS[id].binaryCandidates) {
    const hit = findOnPath(name)
    if (hit) return hit
  }
  return null
}

/**
 * Which engines cannot run without an AIPA-stored credential. A CLI with its
 * own login (and the experimental ones whose login the app cannot observe) is
 * `false`; `hasKey` still reports whether a stored key exists.
 */
function genericRequiresKey(id: GenericCliEngineId): boolean {
  switch (id) {
    case 'gemini':
    case 'qwen':
      return false
    case 'cursor':
    case 'copilot':
    case 'opencode':
    case 'mimo':
    case 'qoder':
    case 'kimi':
    case 'grok':
    case 'kiro':
      return false
    case 'codebuddy':
    case 'minimax':
    case 'codewhale':
    case 'antigravity':
    case 'traecode':
    case 'zcode':
      return true
  }
}

function detect(id: EngineId): EngineAvailability {
  if (id === 'codex') {
    return make(id, codexBinary(), hasOpenAiCredential(), true)
  }
  if (id === 'claude') {
    return make(id, claudeBinary(), hasAnthropicCredential(), true)
  }
  if (id === 'deepseek') {
    return make(id, null, hasEngineKey('deepseek'), true)
  }
  if (!isGenericCliEngineId(id)) {
    return make(id, null, false, true)
  }
  const binary = genericCliBinary(id)
  const keyed = hasEngineKey(id)
  // Gemini/Qwen (and every other CLI with its own login) can complete an
  // interactive sign-in on first run, so presence of the binary is what makes
  // the engine runnable; `hasKey` drives the optional-key hint. `--trust-all-
  // tools`/`--always-approve` CLIs are not "authenticated" by a flag, so their
  // credential check is the stored/env key (or their own login, which AIPA
  // cannot observe — the honest answer is the key it can see).
  const loginFile = id === 'gemini' ? oauthFile('.gemini') : id === 'qwen' ? oauthFile('.qwen') : null
  const credential = keyed || (loginFile ? fileExists(loginFile) : false)
  return make(id, binary, credential, genericRequiresKey(id))
}

export function engineAvailability(id: EngineId): EngineAvailability {
  const cached = detectionCache.get(id)
  if (cached && Date.now() - cached.at < PATH_CACHE_MS) return cached.value
  const value = detect(id)
  detectionCache.set(id, { at: Date.now(), value })
  return value
}

export function listEngineStatuses(): EngineAvailability[] {
  return ENGINE_IDS.map(id => engineAvailability(id))
}

/**
 * The refusal the dispatcher uses. An unavailable selected engine is a hard
 * stop: `engine_unavailable`, never a different engine.
 */
export function engineUnavailableError(id: EngineId): string | null {
  const status = engineAvailability(id)
  if (status.available) return null
  return `engine_unavailable: ${id} (${status.reason})`
}

/** For diagnostics: the key value is never returned, only presence. */
export function engineKeyPresent(id: EngineId): boolean {
  if (id === 'codex') return hasOpenAiCredential()
  if (id === 'claude') return hasAnthropicCredential()
  if (isGenericCliEngineId(id)) return hasEngineKey(id)
  return false
}

// Re-exported for tests that want to prove key presence without a store read.
export { getEngineKey }
