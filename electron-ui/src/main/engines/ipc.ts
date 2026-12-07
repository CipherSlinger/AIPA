/**
 * Engine selection and per-engine credential IPC.
 *
 * Every mutating call re-validates its payload in main, even though the pet
 * surface preload sanitizes first. Responses carry presence booleans only;
 * a key is never echoed back.
 */
import { safeHandle } from '../ipc/register/safe-handle'
import { engineInstallPackage, runEngineInstall, type EngineInstallOutcome } from './install'
import {
  KEYED_ENGINE_IDS,
  setEngineBaseUrl,
  setEngineKey,
  setEngineModel,
  type KeyedEngineId,
} from './keys'
import {
  clearEngineDetectionCache,
  engineAvailability,
  getSelectedEngineId,
  isEngineId,
  listEngineStatuses,
  setSelectedEngineId,
} from './registry'

const KEY_RE = /^[^\s\u0000-\u001F\u007F]{1,512}$/
const MODEL_RE = /^[A-Za-z0-9._:/+-]{1,120}$/

function isKeyedEngine(value: unknown): value is KeyedEngineId {
  return typeof value === 'string' && (KEYED_ENGINE_IDS as readonly string[]).includes(value)
}

function validBaseUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 300 || /[\s\u0000-\u001F\u007F]/.test(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : null
  } catch {
    return null
  }
}

/** Exported body of `engine:set` so harnesses can prove selection persistence. */
export function applyEngineSelection(raw: unknown): { ok: boolean; selected?: string; code?: string } {
  if (!isEngineId(raw)) return { ok: false, code: 'invalid' }
  setSelectedEngineId(raw)
  return { ok: true, selected: raw }
}

/**
 * Exported body of `engine:setKey`. The answer carries presence only; the key
 * never appears in the returned object.
 */
export function applyEngineKey(payload: unknown): {
  ok: boolean
  hasKey?: boolean
  keyCount?: number
  code?: string
} {
  const record = payload && typeof payload === 'object'
    ? payload as Record<string, unknown>
    : {}
  const engine = record.engine
  if (!isKeyedEngine(engine)) return { ok: false, code: 'invalid_engine' }
  const key = typeof record.key === 'string' ? record.key.trim() : ''
  // An empty key is an explicit clear; a malformed one is a refusal.
  if (key && !KEY_RE.test(key)) return { ok: false, code: 'invalid_key' }
  const hasKey = setEngineKey(engine, key)
  clearEngineDetectionCache()
  return { ok: true, hasKey, keyCount: hasKey ? 1 : 0 }
}

/** Exported body of `engine:setConfig`. Never receives or returns a key. */
export function applyEngineConfig(payload: unknown): {
  ok: boolean
  baseUrl?: string
  model?: string
  code?: string
} {
  const record = payload && typeof payload === 'object'
    ? payload as Record<string, unknown>
    : {}
  const engine = record.engine
  if (!isKeyedEngine(engine)) return { ok: false, code: 'invalid_engine' }
  const baseUrl = record.baseUrl === undefined ? undefined : validBaseUrl(record.baseUrl)
  if (baseUrl === null) return { ok: false, code: 'invalid_base_url' }
  const model = record.model === undefined
    ? undefined
    : (typeof record.model === 'string' ? record.model.trim() : '')
  if (model !== undefined && model && !MODEL_RE.test(model)) {
    return { ok: false, code: 'invalid_model' }
  }
  if (baseUrl !== undefined) setEngineBaseUrl(engine, baseUrl)
  if (model !== undefined) setEngineModel(engine, model)
  clearEngineDetectionCache()
  return {
    ok: true,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(model !== undefined ? { model } : {}),
  }
}

/** One install at a time per engine; the renderer cannot fan out npm runs. */
const installsInFlight = new Set<string>()

/**
 * Exported body of `engine:install`.
 *
 * The payload is only an engine id. The package is looked up in the registry's
 * install table, so a compromised renderer cannot install an arbitrary spec.
 * On success the PATH cache is cleared and availability is re-detected, which
 * is what turns the ghost card into a real one.
 */
export async function applyEngineInstall(
  raw: unknown,
  report?: (event: { engine: string; phase: 'installing' | 'success' | 'failed'; error?: string; tail?: string }) => void,
): Promise<{
  ok: boolean
  code?: string
  engine?: string
  package?: string
  installed?: boolean
  error?: string
  tail?: string
  availability?: ReturnType<typeof engineAvailability>
  engines?: ReturnType<typeof listEngineStatuses>
}> {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  const id = record.engine
  if (!isEngineId(id)) return { ok: false, code: 'invalid_engine' }
  const pkg = engineInstallPackage(id)
  if (!pkg) return { ok: false, code: 'no_package', engine: id }
  if (installsInFlight.has(id)) return { ok: false, code: 'already_installing', engine: id, package: pkg }

  installsInFlight.add(id)
  report?.({ engine: id, phase: 'installing' })
  let outcome: EngineInstallOutcome
  try {
    outcome = await runEngineInstall(id, event => {
      if (event.phase === 'output') report?.({ engine: id, phase: 'installing', tail: event.line })
    })
  } finally {
    installsInFlight.delete(id)
  }

  clearEngineDetectionCache()
  const availability = engineAvailability(id)
  const engines = listEngineStatuses()
  const installed = outcome.ok && availability.available
  if (installed) {
    report?.({ engine: id, phase: 'success' })
  } else if (outcome.ok) {
    report?.({
      engine: id,
      phase: 'failed',
      error: `${availability.label} was installed but was not found on PATH. Restart AIPA or check your PATH.`,
      tail: outcome.tail,
    })
  } else {
    report?.({ engine: id, phase: 'failed', error: outcome.error, tail: outcome.tail })
  }

  return {
    ok: installed,
    code: installed ? 'installed' : (outcome.code || (outcome.ok ? 'not_detected' : 'install_failed')),
    engine: id,
    package: pkg,
    installed,
    error: installed
      ? undefined
      : outcome.error || `${availability.label} was installed but was not found on PATH.`,
    tail: outcome.tail,
    availability,
    engines,
  }
}

export function registerEngineHandlers(): void {
  safeHandle('engine:list', () => ({
    selected: getSelectedEngineId(),
    engines: listEngineStatuses(),
  }))
  safeHandle('engine:set', (_e, raw: unknown) => applyEngineSelection(raw))
  safeHandle('engine:setKey', (_e, payload: unknown) => applyEngineKey(payload))
  safeHandle('engine:setConfig', (_e, payload: unknown) => applyEngineConfig(payload))
  safeHandle('engine:install', async (event, payload: unknown) => {
    const send = (progress: { engine: string; phase: 'installing' | 'success' | 'failed'; error?: string; tail?: string }): void => {
      try {
        if (!event.sender.isDestroyed()) event.sender.send('engine:installProgress', progress)
      } catch { /* the surface closed mid-install */ }
    }
    return applyEngineInstall(payload, send)
  })
}
