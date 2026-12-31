/**
 * Engine-routed MCP configuration.
 *
 * The Settings → MCP tab and the Channels MCP panel both edit one store, and
 * which file that is depends on the active engine:
 *
 *   codex  → ~/.codex/config.toml      [mcp_servers.<name>] tables
 *   claude → ~/.claude/settings.json   settings.mcpServers
 *
 * Codex has no project-scoped MCP file (its app-server ignores
 * `<cwd>/.codex/config.toml`), so under Codex both panels read and write the
 * same global config.toml. Everything above this module speaks one shape, so the
 * renderer never has to know which file it is talking to.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getActiveEngine, type AiEngine } from './engine'
import {
  getCodexConfigPath,
  readCodexMcpServers,
  removeCodexMcpServer,
  upsertCodexMcpServer,
  type CodexMcpServer,
} from './codex-config-manager'
import { createLogger } from '../utils/logger'

const log = createLogger('mcp-config')

/** Engine-neutral server shape used by the IPC layer and the renderer. */
export interface McpServerRecord {
  name: string
  type: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  disabled: boolean
}

export interface McpConfigInfo {
  engine: AiEngine
  /** Absolute path of the file MCP edits land in. */
  path: string
  format: 'json' | 'toml'
  /** Codex stores MCP servers globally even though the tab is titled "project". */
  scope: 'global'
}

export function getClaudeSettingsPath(): string {
  return path.join(os.homedir(), '.claude', 'settings.json')
}

export function getMcpConfigInfo(): McpConfigInfo {
  const engine = getActiveEngine()
  return engine === 'codex'
    ? { engine, path: getCodexConfigPath(), format: 'toml', scope: 'global' }
    : { engine, path: getClaudeSettingsPath(), format: 'json', scope: 'global' }
}

// ── Read ─────────────────────────────────────────────

export function readMcpServers(): McpServerRecord[] {
  return getActiveEngine() === 'codex' ? readCodexMcpServers().map(fromCodex) : readClaudeMcpServers()
}

function readClaudeMcpServers(): McpServerRecord[] {
  const mcpServers = readClaudeSettings().mcpServers as Record<string, Record<string, unknown>> | undefined
  if (!mcpServers || typeof mcpServers !== 'object') return []

  return Object.entries(mcpServers).map(([name, cfg]) => ({
    name,
    type: normalizeType(cfg?.type, cfg?.url),
    command: typeof cfg?.command === 'string' ? cfg.command : undefined,
    args: Array.isArray(cfg?.args) ? (cfg.args as unknown[]).map(String) : undefined,
    env: isStringMap(cfg?.env) ? (cfg.env as Record<string, string>) : undefined,
    url: typeof cfg?.url === 'string' ? cfg.url : undefined,
    headers: isStringMap(cfg?.headers) ? (cfg.headers as Record<string, string>) : undefined,
    disabled: cfg?.disabled === true,
  }))
}

// ── Write ────────────────────────────────────────────

/** Names written by the app share the renderer/preload contract. */
const MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const HTTP_URL_RE = /^https?:\/\/[^\s]+$/i

/** Existing names are only length/control-checked so a legacy server can still be edited or removed. */
function validStoredName(name: unknown): string {
  if (typeof name !== 'string') return ''
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 200 || /[\u0000-\u001F\u007F]/.test(trimmed)) return ''
  return trimmed
}

/** Validate the engine-neutral shape and drop transport fields that do not apply. */
function normalizeMcpConfig(
  config: Record<string, unknown>,
): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { ok: false, error: 'Invalid MCP server config' }
  }
  const rawType = config.type === undefined ? 'stdio' : config.type
  if (rawType !== 'stdio' && rawType !== 'http' && rawType !== 'sse') {
    return { ok: false, error: 'Invalid MCP server type' }
  }
  const out: Record<string, unknown> = { type: rawType }
  if (rawType === 'stdio') {
    if (typeof config.command !== 'string' || !config.command.trim()) {
      return { ok: false, error: 'stdio servers need a command' }
    }
    if (config.command.length > 500) return { ok: false, error: 'Command is too long' }
    out.command = config.command.trim()
    if (config.args !== undefined) {
      if (!Array.isArray(config.args) || !config.args.every(arg => typeof arg === 'string')) {
        return { ok: false, error: 'args must be a list of strings' }
      }
      out.args = (config.args as string[]).map(arg => arg.slice(0, 500))
    }
  } else {
    const url = typeof config.url === 'string' ? config.url.trim() : ''
    if (!url || url.length > 2000 || !HTTP_URL_RE.test(url)) {
      return { ok: false, error: 'http/sse servers need an http(s) URL' }
    }
    out.url = url
  }
  if (config.env !== undefined) {
    if (!isStringMap(config.env)) return { ok: false, error: 'env must be a map of strings' }
    out.env = config.env
  }
  if (config.headers !== undefined) {
    if (!isStringMap(config.headers)) return { ok: false, error: 'headers must be a map of strings' }
    out.headers = config.headers
  }
  if (config.disabled !== undefined) {
    if (typeof config.disabled !== 'boolean') return { ok: false, error: 'disabled must be a boolean' }
    out.disabled = config.disabled
  }
  return { ok: true, config: out }
}

function writeRoutedServer(name: string, config: Record<string, unknown>): { success: boolean; error?: string } {
  if (getActiveEngine() === 'codex') {
    upsertCodexMcpServer({
      name,
      command: typeof config.command === 'string' ? config.command : undefined,
      args: Array.isArray(config.args) ? (config.args as string[]) : undefined,
      env: isStringMap(config.env) ? config.env : undefined,
      url: typeof config.url === 'string' ? config.url : undefined,
      headers: isStringMap(config.headers) ? config.headers : undefined,
      enabled: config.disabled !== true,
    })
    return { success: true }
  }
  return writeClaudeMcpServer(name, config)
}

/** Add or replace a server in whichever store the active engine reads. */
export function addMcpServer(name: string, config: Record<string, unknown>): { success: boolean; error?: string } {
  const serverName = typeof name === 'string' ? name.trim() : ''
  if (!MCP_NAME_RE.test(serverName)) {
    return { success: false, error: 'Invalid server name (letters, digits, dot, dash, underscore; max 64)' }
  }
  const checked = normalizeMcpConfig(config)
  if (!checked.ok) return { success: false, error: checked.error }

  try {
    return writeRoutedServer(serverName, checked.config)
  } catch (err) {
    log.warn('addMcpServer error:', String(err))
    return { success: false, error: String(err) }
  }
}

/**
 * Update an existing server in place, preserving credentials the dialog did
 * not re-enter. `patch.env`/`patch.headers`, when omitted, keep the stored
 * maps; when provided they replace them (an explicit empty object clears).
 */
export function updateMcpServer(name: string, patch: Record<string, unknown>): { success: boolean; error?: string } {
  const serverName = validStoredName(name)
  if (!serverName) return { success: false, error: 'Invalid server name' }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { success: false, error: 'Invalid MCP server patch' }
  }
  // A corrupt settings.json reads as empty through the lenient list path; say
  // why the edit was refused instead of claiming the server does not exist.
  if (getActiveEngine() !== 'codex') {
    const read = readClaudeSettingsStrict()
    if (!read.ok) return { success: false, error: read.error }
  }
  const current = readMcpServers().find(server => server.name === serverName)
  if (!current) return { success: false, error: `No MCP server named "${serverName}"` }
  const hasPatch = (key: string) => Object.prototype.hasOwnProperty.call(patch, key)
  const merged: Record<string, unknown> = {}
  const type = patch.type === 'sse' || patch.type === 'http' || patch.type === 'stdio'
    ? patch.type
    : patch.type === undefined ? current.type : null
  if (type === null) return { success: false, error: 'Invalid MCP server type' }
  if (type === 'stdio') {
    merged.type = 'stdio'
    merged.command = typeof patch.command === 'string' ? patch.command : (current.command || '')
    if (Array.isArray(patch.args)) merged.args = (patch.args as unknown[]).map(String)
    else if (current.args) merged.args = current.args
  } else {
    merged.type = type
    merged.url = typeof patch.url === 'string' ? patch.url : (current.url || '')
  }
  if (hasPatch('env')) merged.env = patch.env
  else if (current.env) merged.env = current.env
  if (hasPatch('headers')) merged.headers = patch.headers
  else if (current.headers) merged.headers = current.headers
  merged.disabled = current.disabled
  const checked = normalizeMcpConfig(merged)
  if (!checked.ok) return { success: false, error: checked.error }
  try {
    return writeRoutedServer(serverName, checked.config)
  } catch (err) {
    log.warn('updateMcpServer error:', String(err))
    return { success: false, error: String(err) }
  }
}

export function removeMcpServer(name: string): { success: boolean; error?: string } {
  const serverName = validStoredName(name)
  if (!serverName) return { success: false, error: 'Invalid server name' }
  try {
    if (getActiveEngine() === 'codex') {
      return removeCodexMcpServer(serverName)
        ? { success: true }
        : { success: false, error: `No MCP server named "${serverName}" in config.toml` }
    }

    const settingsPath = getClaudeSettingsPath()
    const read = readClaudeSettingsStrict()
    if (!read.ok) return { success: false, error: read.error }
    const settings = read.settings
    const existing = settings.mcpServers
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      return { success: false, error: `No MCP server named "${serverName}"` }
    }
    const mcpServers = { ...(existing as Record<string, unknown>) }
    if (!Object.prototype.hasOwnProperty.call(mcpServers, serverName)) {
      return { success: false, error: `No MCP server named "${serverName}"` }
    }
    delete mcpServers[serverName]
    writeJsonAtomic(settingsPath, { ...settings, mcpServers })
    return { success: true }
  } catch (err) {
    log.warn('removeMcpServer error:', String(err))
    return { success: false, error: String(err) }
  }
}

export function setMcpServerEnabledRouted(name: string, enabled: boolean): { success: boolean; error?: string } {
  const serverName = validStoredName(name)
  if (!serverName) return { success: false, error: 'Invalid server name' }
  if (typeof enabled !== 'boolean') return { success: false, error: 'enabled must be a boolean' }
  try {
    if (getActiveEngine() === 'codex') {
      const current = readCodexMcpServers().find(server => server.name === serverName)
      if (!current) {
        return { success: false, error: `No MCP server named "${serverName}" in config.toml` }
      }
      // Re-upsert the whole record: flipping `enabled` through
      // setCodexMcpServerEnabled rebuilds the table without its managed
      // sub-tables, which would drop stored env and http_headers credentials.
      upsertCodexMcpServer({ ...current, enabled })
      return { success: true }
    }

    const settingsPath = getClaudeSettingsPath()
    const read = readClaudeSettingsStrict()
    if (!read.ok) return { success: false, error: read.error }
    const settings = read.settings
    const existing = settings.mcpServers
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      return { success: false, error: `No MCP server named "${serverName}"` }
    }
    const mcpServers = { ...(existing as Record<string, Record<string, unknown>>) }
    if (!Object.prototype.hasOwnProperty.call(mcpServers, serverName)) {
      return { success: false, error: `No MCP server named "${serverName}"` }
    }
    mcpServers[serverName] = { ...mcpServers[serverName], disabled: !enabled }
    writeJsonAtomic(settingsPath, { ...settings, mcpServers })
    return { success: true }
  } catch (err) {
    log.warn('setMcpServerEnabled error:', String(err))
    return { success: false, error: String(err) }
  }
}

// ── Helpers ──────────────────────────────────────────

function fromCodex(server: CodexMcpServer): McpServerRecord {
  return {
    name: server.name,
    type: server.url ? 'http' : 'stdio',
    command: server.command,
    args: server.args,
    env: server.env,
    url: server.url,
    headers: server.headers,
    disabled: !server.enabled,
  }
}

function readClaudeSettings(): Record<string, unknown> {
  const read = readClaudeSettingsStrict()
  return read.ok ? read.settings : {}
}

/**
 * A write must not treat an unreadable settings.json as empty: replacing it
 * would erase every other setting the file holds. Reads stay lenient.
 */
function readClaudeSettingsStrict():
  | { ok: true; settings: Record<string, unknown> }
  | { ok: false; error: string } {
  const settingsPath = getClaudeSettingsPath()
  if (!fs.existsSync(settingsPath)) return { ok: true, settings: {} }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'settings.json is not a JSON object; it was not modified' }
    }
    return { ok: true, settings: parsed as Record<string, unknown> }
  } catch {
    return { ok: false, error: 'settings.json is not valid JSON; it was not modified' }
  }
}

function writeClaudeMcpServer(name: string, config: Record<string, unknown>): { success: boolean; error?: string } {
  const settingsPath = getClaudeSettingsPath()
  const read = readClaudeSettingsStrict()
  if (!read.ok) return { success: false, error: read.error }
  const settings = read.settings
  const existing = settings.mcpServers
  if (existing !== undefined && (!existing || typeof existing !== 'object' || Array.isArray(existing))) {
    return { success: false, error: 'settings.json mcpServers is not an object; it was not modified' }
  }
  const mcpServers = { ...((existing as Record<string, unknown> | undefined) ?? {}) }
  mcpServers[name] = config
  writeJsonAtomic(settingsPath, { ...settings, mcpServers })
  return { success: true }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8')
  fs.renameSync(tmpPath, filePath)
}

function normalizeType(type: unknown, url: unknown): McpServerRecord['type'] {
  if (type === 'sse' || type === 'http' || type === 'stdio') return type
  return typeof url === 'string' && url ? 'http' : 'stdio'
}

function isStringMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value as Record<string, unknown>)
  return entries.every(([key, item]) =>
    typeof item === 'string' &&
    !/[\u0000-\u001F\u007F]/.test(key) &&
    key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
}
