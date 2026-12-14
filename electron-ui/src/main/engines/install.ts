/**
 * On-demand CLI installation for the engine inventory.
 *
 * The Skills equipment screen can offer to install a missing CLI, but only
 * through an explicit confirm. This module is the only place that knows which
 * npm package belongs to an engine, and the IPC handler only ever passes an
 * `EngineId` — never a package string from the renderer.
 *
 * Security rules:
 *  - the package comes from {@link ENGINE_INSTALL_PACKAGES}; an unknown engine
 *    or an engine without a package is a refusal, not a fallback;
 *  - npm is invoked as `node <npm-cli.js> install -g <package>` with an argv
 *    array, `shell: false` and an allowlisted environment (the same helpers the
 *    plugin installer uses);
 *  - the child is killed at {@link ENGINE_INSTALL_TIMEOUT_MS}; output is kept
 *    as a bounded tail for the UI and never logged wholesale;
 *  - nothing is installed implicitly. `runEngineInstall` is only called after
 *    the user confirms in the shared dialog.
 */
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'
import {
  classifyNpmFailure,
  npmArgs,
  npmCliJsCandidates,
  npmEnv,
  npmRunnerFor,
  type NpmRunner,
} from '../plugins/npm-install'
import { findOnPath } from './registry'
import type { EngineId } from './types'

const log = createLogger('engines:install')

/**
 * The one table of installable engine packages. Codex ships with the app as
 * `@openai/codex` and Claude Code is the bundled `package/cli.js`, so neither
 * has an npm-install action here.
 *
 * Only packages that were verified are listed. Every other engine gets an
 * install hint text (from its spec / registry), not a guessed package name: a
 * wrong package is worse than a hint, because the install would succeed and
 * put a different tool on PATH.
 */
export const ENGINE_INSTALL_PACKAGES: Partial<Record<EngineId, string>> = {
  gemini: '@google/gemini-cli',
  qwen: '@qwen-code/qwen-code',
  copilot: '@github/copilot',
  opencode: 'opencode-ai',
  qoder: '@qoder-ai/qodercli',
  minimax: '@minimax-ai/code',
}

export const ENGINE_INSTALL_TIMEOUT_MS = 240_000
const MAX_TAIL = 4000
const MAX_LINE = 240

export type EngineInstallCode =
  | 'invalid_engine'
  | 'no_package'
  | 'npm_missing'
  | 'install_failed'
  | 'timeout'
  | 'already_installing'

export interface EngineInstallProgress {
  engine: EngineId
  package: string
  phase: 'started' | 'output' | 'success' | 'failed'
  line?: string
  error?: string
}

export interface EngineInstallOutcome {
  ok: boolean
  code?: EngineInstallCode
  engine: EngineId
  package: string
  exitCode?: number | null
  /** Last ~4 KB of npm output; shown as a readable failure detail. */
  tail: string
  error?: string
}

/** The package this engine may install, or null. The single source of truth. */
export function engineInstallPackage(id: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(ENGINE_INSTALL_PACKAGES, id)) return null
  return ENGINE_INSTALL_PACKAGES[id as EngineId] || null
}

function pathDirs(): string[] {
  return String(process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .map(dir => dir.trim())
    .filter(Boolean)
}

/**
 * Locate npm as a file `spawn` can run without a shell.
 *
 * `spawn('npm')` is ENOENT on Windows and `spawn('npm.cmd')` is EINVAL without
 * a shell, so npm's own `npm-cli.js` is preferred, run by the node that runs
 * this process (Electron sets `ELECTRON_RUN_AS_NODE=1`). A plain npm binary is
 * the last resort on machines that ship one.
 */
export function locateNpmRunner(): NpmRunner | null {
  const env = process.env
  const candidates = npmCliJsCandidates({
    execPath: process.execPath,
    env,
    pathDirs: pathDirs(),
  })
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return npmRunnerFor({ nodePath: process.execPath, npmCliJs: candidate })
      }
    } catch { /* an unreadable candidate is not a hit */ }
  }
  if (process.platform !== 'win32') {
    // A Unix npm is a script execFile/spawn can run directly (no shell).
    const npm = findOnPath('npm')
    if (npm) return { command: npm, prefixArgs: [], env: {}, via: 'npm-binary' }
  }
  return null
}

function lastMeaningfulLine(tail: string): string {
  const lines = tail.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!/^npm (warn|notice)\b/i.test(lines[i])) return lines[i].slice(0, MAX_LINE)
  }
  return lines.length ? lines[lines.length - 1].slice(0, MAX_LINE) : ''
}

function clampLine(line: string): string {
  const trimmed = line.replace(/[\u0000-\u001F\u007F]/g, '').trim()
  return trimmed.length > MAX_LINE ? `${trimmed.slice(0, MAX_LINE - 1)}…` : trimmed
}

/**
 * Run `npm install -g <package>` for one engine.
 *
 * Never throws: every refusal/failure is returned as data so the renderer can
 * show it. Progress is reported through `onProgress`, including the streamed
 * output lines that form the tail.
 */
export function runEngineInstall(
  id: EngineId,
  onProgress?: (event: EngineInstallProgress) => void,
  options: { timeoutMs?: number; runner?: NpmRunner | null } = {},
): Promise<EngineInstallOutcome> {
  const pkg = engineInstallPackage(id)
  if (!pkg) {
    return Promise.resolve({
      ok: false,
      code: 'no_package',
      engine: id,
      package: '',
      tail: '',
      error: 'This engine has no installable npm package.',
    })
  }

  const runner = options.runner === undefined ? locateNpmRunner() : options.runner
  if (!runner) {
    return Promise.resolve({
      ok: false,
      code: 'npm_missing',
      engine: id,
      package: pkg,
      tail: '',
      error: 'npm was not found. Install Node.js (which includes npm), then try again.',
    })
  }

  const timeoutMs = options.timeoutMs ?? ENGINE_INSTALL_TIMEOUT_MS
  const report = (event: Omit<EngineInstallProgress, 'engine' | 'package'>): void => {
    try { onProgress?.({ engine: id, package: pkg, ...event }) } catch { /* a dead sender is not a failure */ }
  }

  return new Promise(resolve => {
    let tail = ''
    let settled = false
    let timedOut = false
    let child: ChildProcess

    const finish = (outcome: Omit<EngineInstallOutcome, 'engine' | 'package' | 'tail'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ engine: id, package: pkg, ...outcome, tail })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try { child?.kill() } catch { /* already gone */ }
    }, timeoutMs)

    report({ phase: 'started' })

    try {
      child = spawn(runner.command, [...runner.prefixArgs, ...npmArgs('install', pkg)], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: npmEnv(process.env, runner.env),
      })
    } catch (err) {
      const failure = classifyNpmFailure(err)
      const code: EngineInstallCode = failure.reason === 'npm_not_found' ? 'npm_missing' : 'install_failed'
      report({ phase: 'failed', error: failure.detail })
      finish({ ok: false, code, error: failure.detail, exitCode: null })
      return
    }

    const consume = (data: Buffer): void => {
      const text = data.toString('utf8')
      tail = (tail + text).slice(-MAX_TAIL)
      const lines = text.split(/\r?\n/).filter(line => line.trim())
      for (const line of lines.slice(-6)) report({ phase: 'output', line: clampLine(line) })
    }

    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)

    child.on('error', err => {
      const failure = classifyNpmFailure(err)
      const code: EngineInstallCode = failure.reason === 'npm_not_found' ? 'npm_missing' : 'install_failed'
      log.warn('npm could not be started:', failure.reason)
      report({ phase: 'failed', error: failure.detail })
      finish({ ok: false, code, error: failure.detail, exitCode: null })
    })

    child.on('close', code => {
      if (timedOut) {
        const error = `npm did not finish within ${Math.round(timeoutMs / 1000)}s.`
        report({ phase: 'failed', error })
        finish({ ok: false, code: 'timeout', error, exitCode: code })
        return
      }
      if (code === 0) {
        log.info(`npm install finished for ${id}`)
        finish({ ok: true, exitCode: 0 })
        return
      }
      const error = lastMeaningfulLine(tail) || `npm exited with code ${code ?? 'unknown'}.`
      log.warn(`npm install failed for ${id}: exit ${code}`)
      report({ phase: 'failed', error })
      finish({ ok: false, code: 'install_failed', error, exitCode: code })
    })
  })
}
