import path from 'path'
import fs from 'fs'
import { getRestrictedRoots, isRestrictedPath } from './restricted-areas'

/**
 * Custom error thrown when a path is outside the allowed sandbox roots.
 */
export class PathAccessDeniedError extends Error {
  constructor(requestedPath: string, restrictedRoots: string[] = []) {
    const detail = restrictedRoots.length ? `:\n  ${restrictedRoots.join('\n  ')}` : ''
    super(`Path access denied: "${requestedPath}" is inside a restricted area${detail}`)
    this.name = 'PathAccessDeniedError'
  }
}

/**
 * Known CLI flags that are safe to pass through from the renderer.
 */
const KNOWN_FLAGS = new Set([
  '--thinking',
  '--append-system-prompt',
  '--max-turns',
  '--max-budget-usd',
  '--dangerously-skip-permissions',
  '--verbose',
  '--no-color',
  '--output-format',
  '--input-format',
  '--effort',
  '--print',
  '--permission-mode',
  '--resume',
])

/**
 * Validates that a string value does not exceed the specified length.
 */
export function validateStringLength(s: string, max: number, name: string): string {
  if (typeof s !== 'string') throw new Error(`${name} must be a string`)
  if (s.length > max) throw new Error(`${name} exceeds maximum length of ${max} characters`)
  return s
}

/**
 * Validates an absolute path: must be a string, must resolve to an absolute path,
 * and must not contain traversal after resolution.
 */
export function validateAbsolutePath(p: string): string {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Path must be a non-empty string')
  const resolved = path.resolve(p)
  if (!path.isAbsolute(resolved)) throw new Error(`Path "${p}" does not resolve to an absolute path`)
  return resolved
}

/**
 * Kept for callers written against the old allow-list check. The gate is now a
 * deny-list: every path is allowed unless it lies inside a restricted area.
 */
export function validateWithinAllowedDirs(p: string, _allowed?: string[]): string {
  return safePath(p)
}

/**
 * Separator-aware containment check: is `target` strictly inside `root`?
 *
 * Uses path.relative rather than a string prefix so `~/.claude-evil` is not
 * mistaken for a child of `~/.claude`, and rejects the root itself, `..`
 * escapes, and results that land on another drive (absolute).
 */
export function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target))
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/**
 * Session IDs become file names (`<id>.jsonl`) and directory names. Restrict
 * them to a single safe path segment so `../..` can never escape the sessions
 * directory before a read or a recursive delete.
 */
const SESSION_ID_RE = /^[A-Za-z0-9_-]+$/

export function isValidSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId)
}

/**
 * Combined path safety check: resolves, normalizes, and refuses paths inside a
 * restricted area. The second parameter is the legacy allow-list argument; it
 * is ignored now, and every path outside the restricted areas is permitted.
 * Throws PathAccessDeniedError when the path is restricted.
 */
export function safePath(requestedPath: string, _allowedRoots?: string[]): string {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
    throw new Error('Path must be a non-empty string')
  }
  const resolved = path.normalize(path.resolve(requestedPath))
  if (isRestrictedPath(resolved)) {
    throw new PathAccessDeniedError(requestedPath, getRestrictedRoots())
  }
  return resolved
}

/**
 * Model IDs come from several providers (Claude, OpenAI/Codex, custom providers) and
 * change often, so check the shape rather than a fixed list. The value is passed as a
 * JSON param to Codex or as the argument after `--model` to the Claude CLI, so reject
 * anything that could be read as a flag or smuggle in odd characters.
 */
const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/

export function validateModelName(model: string): string {
  if (!model) return model
  if (typeof model !== 'string' || !MODEL_NAME_RE.test(model)) {
    throw new Error(`Invalid model name: "${String(model).slice(0, 80)}"`)
  }
  return model
}

/**
 * Validates that an API key matches the expected format or is empty.
 */
export function validateApiKey(key: string): string {
  if (!key) return ''
  if (!/^(sk-ant-|sk-)[a-zA-Z0-9_-]+$/.test(key)) {
    throw new Error('Invalid API key format. Key must start with sk-ant- or sk- followed by alphanumeric characters.')
  }
  return key
}

/**
 * Validates a flags array for CLI invocation — only known flags allowed.
 */
export function validateFlags(flags: string[]): string[] {
  if (!Array.isArray(flags)) throw new Error('flags must be an array')
  for (const flag of flags) {
    // Flag values (following a flag name) are allowed through
    const isKnown = KNOWN_FLAGS.has(flag) || !flag.startsWith('--')
    if (!isKnown) {
      throw new Error(`Unknown CLI flag: "${flag}"`)
    }
  }
  return flags
}

/**
 * Validates that a directory path exists and is a directory.
 */
export function validateDirectoryExists(dirPath: string): string {
  const resolved = path.resolve(dirPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Directory does not exist: "${resolved}"`)
  }
  const stat = fs.statSync(resolved)
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: "${resolved}"`)
  }
  return resolved
}

/**
 * Legacy allow-list helper kept so existing call sites keep compiling. The gate
 * is a deny-list now: `safePath` allows every path that is not inside a
 * restricted area, so there is no set of allowed roots to return here.
 */
export function getAllowedFsRoots(_workingDir?: string): string[] {
  return []
}
