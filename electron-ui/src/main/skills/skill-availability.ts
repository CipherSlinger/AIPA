/**
 * Deterministic availability of an installed skill.
 *
 * A SKILL.md may declare that it needs an executable, an environment variable,
 * a preference key or a platform. The Skills surface and the turn assembly must
 * agree about whether that skill can honestly run, so both read this module.
 * It answers from facts that already exist on the machine — `PATH`, the
 * environment, the preferences document and `process.platform` — and never
 * launches the required binary to ask it. Probing by execution would be slow,
 * could prompt, and would make the same catalogue answer differently on two
 * consecutive reads.
 *
 * The missing list is deliberately machine-readable rather than prose:
 *   bin:gh            an executable that must be on PATH is not
 *   bin:python3|python at least one of these executables must be; none is
 *   env:OPENAI_API_KEY  the environment variable is absent or empty
 *   config:browser.enabled  the preference path is absent or falsy
 *   os:linux,darwin   the current platform is not in the declared set
 *
 * Options exist so a harness can pin a platform, PATH, environment and config
 * without mutating the process. Production passes only `config`.
 */
import fs from 'fs'
import path from 'path'
import type { ParsedSkillMd, SkillRequires } from './skillMd'

export interface SkillAvailabilityOptions {
  /** Defaults to `process.platform`; accepts the OpenClaw spelling `macos`. */
  platform?: string
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>
  /** Defaults to `env.PATH` (or `Path`). */
  pathEnv?: string
  /** Defaults to `env.PATHEXT` on Windows. */
  pathExt?: string
  /** The preferences/config document dotted `config` paths are read from. */
  config?: unknown
}

export interface SkillAvailability {
  available: boolean
  /** Empty when available; each entry names exactly what is unsatisfied. */
  missing: string[]
}

/** Normalize the platform spellings OpenClaw and hand-written skills use. */
function normalizePlatform(value: string): string {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'macos' || normalized === 'mac') return 'darwin'
  if (normalized === 'windows' || normalized === 'win') return 'win32'
  return normalized
}

function windowsExtensions(raw: string | undefined): string[] {
  const listed = raw !== undefined
    ? raw.split(';').map(entry => entry.trim()).filter(Boolean)
    : ['.EXE', '.CMD', '.BAT', '.COM']
  return ['', ...listed]
}

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Whether `bin` resolves to an executable file on the search path.
 *
 * Only stat/access are used: a directory named like the binary is not a
 * binary, and a symlink is followed to whatever it points at. On Windows the
 * PATHEXT suffixes are tried, matching what the shell would actually launch.
 */
export function hasBinary(bin: string, options: SkillAvailabilityOptions = {}): boolean {
  if (typeof bin !== 'string' || !bin.trim()) return false
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const searchPath = options.pathEnv ?? env.PATH ?? env.Path ?? ''
  const extensions = normalizePlatform(platform) === 'win32'
    ? windowsExtensions(options.pathExt ?? env.PATHEXT)
    : ['']
  const directories = String(searchPath)
    .split(path.delimiter)
    .map(stripSurroundingQuotes)
    .filter(Boolean)
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, bin + extension)
      try {
        if (!fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) continue
        fs.accessSync(candidate, fs.constants.X_OK)
        return true
      } catch {
        // Not this candidate; keep scanning the rest of PATH.
      }
    }
  }
  return false
}

const BLOCKED_CONFIG_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

/**
 * Read a dotted config path with the same truthiness rule the preference UI
 * uses: a non-empty string, or a value that is neither absent, null, false nor
 * zero. Path segments that could reach the prototype chain are refused.
 */
export function isConfigPathTruthy(config: unknown, configPath: string): boolean {
  if (typeof configPath !== 'string' || !configPath.trim()) return false
  const parts = configPath.split('.').filter(Boolean)
  if (parts.length === 0) return false
  let value: unknown = config
  for (const part of parts) {
    if (BLOCKED_CONFIG_KEYS.has(part)) return false
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    value = (value as Record<string, unknown>)[part]
  }
  if (typeof value === 'string') return value.trim().length > 0
  return value !== undefined && value !== null && value !== false && value !== 0
}

/** Normalize an `os` declaration into the platform names `process.platform` uses. */
export function normalizeSkillOs(os: readonly string[] | undefined): string[] {
  if (!os || os.length === 0) return []
  const out: string[] = []
  for (const entry of os) {
    const normalized = normalizePlatform(entry)
    if (normalized && !out.includes(normalized)) out.push(normalized)
  }
  return out
}

/**
 * Decide whether a parsed SKILL.md can run here.
 *
 * An empty/absent requirement block is always available. The checks run in a
 * fixed order (os, env, config, bins, anyBins) so `missing` is stable and a
 * harness can assert the exact entries.
 */
export function resolveSkillAvailability(
  parsed: Pick<ParsedSkillMd, 'requires' | 'os'>,
  options: SkillAvailabilityOptions = {},
): SkillAvailability {
  const platform = normalizePlatform(options.platform ?? process.platform)
  const env = options.env ?? process.env
  const missing: string[] = []

  const requiredOs = normalizeSkillOs(parsed.os)
  if (requiredOs.length > 0 && !requiredOs.includes(platform)) {
    missing.push(`os:${requiredOs.join(',')}`)
  }

  const requires: SkillRequires | undefined = parsed.requires
  if (!requires) return { available: missing.length === 0, missing }

  for (const envName of requires.env ?? []) {
    const value = env[envName]
    if (typeof value !== 'string' || !value.trim()) missing.push(`env:${envName}`)
  }

  for (const configPath of requires.config ?? []) {
    if (!isConfigPathTruthy(options.config, configPath)) missing.push(`config:${configPath}`)
  }

  for (const bin of requires.bins ?? []) {
    if (!hasBinary(bin, options)) missing.push(`bin:${bin}`)
  }

  const anyBins = requires.anyBins ?? []
  if (anyBins.length > 0 && !anyBins.some(bin => hasBinary(bin, options))) {
    // The union is the missing requirement: any one of them would satisfy it.
    missing.push(`bin:${anyBins.join('|')}`)
  }

  return { available: missing.length === 0, missing }
}
