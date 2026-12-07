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

const LABELS: Record<EngineId, string> = {
  codex: 'Codex',
  claude: 'Claude Code CLI',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code CLI',
  deepseek: 'DeepSeek (API)',
}

const TRANSPORTS: Record<EngineId, EngineTransport> = {
  codex: 'app-server',
  claude: 'cli-bridge',
  gemini: 'cli',
  qwen: 'cli',
  deepseek: 'http',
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
}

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
}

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
  } else if (id === 'gemini') {
    if (!binaryPath) installHint = 'Install with: npm install -g @google/gemini-cli'
  } else if (id === 'qwen') {
    if (!binaryPath) installHint = 'Install with: npm install -g @qwen-code/qwen-code'
  } else if (id === 'deepseek') {
    if (!credential) installHint = 'Add a DeepSeek API key in Settings.'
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
  }
}

function detect(id: EngineId): EngineAvailability {
  if (id === 'codex') {
    return make(id, codexBinary(), hasOpenAiCredential(), true)
  }
  if (id === 'claude') {
    return make(id, claudeBinary(), hasAnthropicCredential(), true)
  }
  if (id === 'gemini') {
    const binary = findOnPath('gemini')
    const credential = hasEngineKey('gemini') || fileExists(oauthFile('.gemini'))
    // The CLI can complete an interactive OAuth login on first run, so binary
    // presence is availability; `hasKey` drives the optional-key hint.
    return make(id, binary, credential, false)
  }
  if (id === 'qwen') {
    const binary = findOnPath('qwen')
    const credential = hasEngineKey('qwen') || fileExists(oauthFile('.qwen'))
    return make(id, binary, credential, false)
  }
  return make(id, null, hasEngineKey('deepseek'), true)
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
  if (id === 'deepseek' || id === 'gemini' || id === 'qwen') return hasEngineKey(id)
  return false
}

// Re-exported for tests that want to prove key presence without a store read.
export { getEngineKey }
