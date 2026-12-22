/**
 * Per-key quota lookup for entries in the API-key pool (`apiKeyPool`).
 *
 * The Skills surface only ever holds an entry id. This module resolves the
 * stored entry in main and calls the provider's official quota endpoint with
 * **that entry's own key** — it does not touch the account-level Kimi/DeepSeek
 * runtimes (which keep their own credentials and settings gates). Nothing here
 * logs a key, and no answer contains one.
 *
 * Provider recognition is by base-URL host only, because key prefixes do not
 * discriminate between providers:
 *
 *   api.deepseek.com                     -> DeepSeek  GET /user/balance
 *   api.kimi.com / kimi.com / www.kimi.com -> Kimi   GET /coding/v1/usages
 *   anything else (relay, empty, unparsable) -> unsupported, honestly
 *
 * Results are cached in memory per entry id for `DEFAULT_CACHE_TTL_MS`. The
 * cache key includes a hash of the stored key and the base URL, so editing
 * either one invalidates the cached answer without the plain key ever being
 * stored or logged.
 */
import { createHash } from 'crypto'

export type KeyQuotaProvider = 'deepseek' | 'kimi' | 'unknown'

export type KeyQuotaFailureReason =
  | 'credential-rejected'
  | 'invalid-key'
  | 'payment-required'
  | 'rate-limited'
  | 'forbidden'
  | 'not-found'
  | 'server-error'
  | 'timeout'
  | 'network-error'
  | 'malformed-response'
  | 'response-too-large'
  | 'http-error'
  | 'unknown-error'

export interface KeyQuotaBalance {
  amount: number
  currency: 'CNY' | 'USD'
}

export interface KeyQuotaBucket {
  usedPercent: number
  /** Absolute epoch-ms reset instant, or null when the provider omitted it. */
  resetAt: number | null
  windowMinutes: number | null
}

export interface KeyQuotaPoolEntry {
  id: string
  apiKey: string
  baseUrl: string
}

export type KeyQuotaAnswer =
  | { ok: true; id: string; supported: true; provider: 'deepseek'; capturedAt: number; balance: KeyQuotaBalance }
  | {
      ok: true
      id: string
      supported: true
      provider: 'kimi'
      capturedAt: number
      buckets: { fiveHour: KeyQuotaBucket | null; weekly: KeyQuotaBucket | null }
    }
  | { ok: true; id: string; supported: false; provider: 'unknown' }
  | {
      ok: false
      id?: string
      code: 'invalid_key' | 'unknown_key' | 'no_key' | 'provider_error'
      provider?: 'deepseek' | 'kimi'
      reason?: KeyQuotaFailureReason
    }

interface QuotaClientResult {
  kind: string
  value?: unknown
  statusCode?: number
}

interface DeepseekBalanceClientLike {
  fetchBalance(apiKey: string, options?: { signal?: AbortSignal }): Promise<QuotaClientResult>
}

interface KimiQuotaClientLike {
  fetchUsage(apiKey: string, options?: { signal?: AbortSignal }): Promise<QuotaClientResult>
}

export interface KeyQuotaServiceDeps {
  createDeepseekClient?: () => DeepseekBalanceClientLike
  createKimiClient?: () => KimiQuotaClientLike
  now?: () => number
  cacheTtlMs?: number
}

export interface KeyQuotaService {
  check(entry: KeyQuotaPoolEntry): Promise<KeyQuotaAnswer>
  clearCache(): void
}

export const DEFAULT_CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 200
const MAX_BASE_URL_LENGTH = 300
const MAX_KEY_LENGTH = 2048
/**
 * The pool id shape the surface and settings preloads mint and accept
 * (`SKILL_POOL_ID_RE` / `SETTINGS_POOL_ID_RE`). A request id is refused unless
 * it has this shape, so `skills:keyQuota` cannot be used to probe arbitrary
 * stored strings.
 */
const POOL_ID_RE = /^[A-Za-z0-9_-]{1,80}$/

/** Pool id shape check shared by the request validator and cache keys. */
export function cleanQuotaKeyId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const id = value.trim()
  if (!POOL_ID_RE.test(id)) return ''
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return ''
  return id
}

/**
 * Provider from the endpoint host. Empty, malformed or non-official URLs stay
 * `unknown` so a relay never gets an official endpoint called with its key.
 */
export function detectQuotaProvider(baseUrl: unknown): KeyQuotaProvider {
  const text = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  if (!text || text.length > MAX_BASE_URL_LENGTH) return 'unknown'
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return 'unknown'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'unknown'
  let host = url.hostname.toLowerCase()
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (host === 'api.deepseek.com') return 'deepseek'
  if (host === 'api.kimi.com' || host === 'kimi.com' || host === 'www.kimi.com') return 'kimi'
  return 'unknown'
}

function normalizeDeepseekBalance(value: unknown): KeyQuotaBalance | null {
  const { normalizeDeepseekBalanceResponse } = require('../clawd/src/deepseek-balance-normalizer') as {
    normalizeDeepseekBalanceResponse: (raw: unknown) => { amount: number; currency: 'CNY' | 'USD' }
  }
  try {
    const balance = normalizeDeepseekBalanceResponse(value)
    if (!balance || typeof balance.amount !== 'number' || !Number.isFinite(balance.amount)) return null
    if (balance.currency !== 'CNY' && balance.currency !== 'USD') return null
    return { amount: Number(balance.amount.toFixed(2)), currency: balance.currency }
  } catch {
    return null
  }
}

function toBucket(raw: unknown): KeyQuotaBucket | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { usedPercent?: unknown; resetAt?: unknown; windowMinutes?: unknown }
  const usedPercent = Number(value.usedPercent)
  if (!Number.isFinite(usedPercent)) return null
  const resetAt = Number(value.resetAt)
  const windowMinutes = Number(value.windowMinutes)
  return {
    usedPercent: Math.max(0, Math.min(100, Math.round(usedPercent))),
    resetAt: Number.isFinite(resetAt) ? Math.round(resetAt) : null,
    windowMinutes: Number.isFinite(windowMinutes) && windowMinutes > 0 ? Math.round(windowMinutes) : null,
  }
}

function normalizeKimiBuckets(
  value: unknown,
  capturedAt: number,
): { fiveHour: KeyQuotaBucket | null; weekly: KeyQuotaBucket | null } | null {
  const { normalizeKimiQuotaResponse } = require('../clawd/src/kimi-quota-normalizer') as {
    normalizeKimiQuotaResponse: (
      raw: unknown,
      options: { capturedAt: number },
    ) => { kimiFiveHour?: unknown; kimiWeekly?: unknown }
  }
  try {
    const quota = normalizeKimiQuotaResponse(value, { capturedAt })
    const buckets = {
      fiveHour: toBucket(quota.kimiFiveHour),
      weekly: toBucket(quota.kimiWeekly),
    }
    if (!buckets.fiveHour && !buckets.weekly) return null
    return buckets
  } catch {
    return null
  }
}

function mapFailure(result: QuotaClientResult, provider: 'deepseek' | 'kimi'): KeyQuotaFailureReason {
  const kind = typeof result.kind === 'string' ? result.kind : ''
  const statusCode = Number(result.statusCode) || 0
  if (kind === 'credential-rejected' || kind === 'usage-credential-rejected') return 'credential-rejected'
  if (kind === 'invalid-credential-input') return 'invalid-key'
  if (kind === 'payment-required' || kind === 'membership-unavailable') return 'payment-required'
  if (kind === 'rate-limited') return 'rate-limited'
  if (kind === 'forbidden' || kind === 'access-terminated') return 'forbidden'
  if (kind === 'unsupported-or-moved') return 'not-found'
  if (kind === 'incompatible-response') return 'malformed-response'
  if (kind === 'server-error') return 'server-error'
  if (kind === 'timeout') return 'timeout'
  if (kind === 'network-error' || kind === 'aborted') return 'network-error'
  if (kind === 'malformed-response') return 'malformed-response'
  if (kind === 'response-too-large') return 'response-too-large'
  if (kind === 'http-error') {
    if (statusCode === 403) return 'forbidden'
    if (statusCode === 404) return 'not-found'
    return 'http-error'
  }
  return provider === 'kimi' && kind === 'not-found' ? 'not-found' : 'unknown-error'
}

function cloneAnswer(answer: KeyQuotaAnswer): KeyQuotaAnswer {
  return JSON.parse(JSON.stringify(answer)) as KeyQuotaAnswer
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function defaultDeepseekClient(): DeepseekBalanceClientLike {
  const mod = require('../clawd/src/deepseek-balance-client') as {
    createDeepseekBalanceClient: () => DeepseekBalanceClientLike
  }
  return mod.createDeepseekBalanceClient()
}

function defaultKimiClient(): KimiQuotaClientLike {
  const mod = require('../clawd/src/kimi-quota-client') as {
    createKimiQuotaClient: (options?: { appVersion?: string }) => KimiQuotaClientLike
  }
  return mod.createKimiQuotaClient({})
}

export function createKeyQuotaService(deps: KeyQuotaServiceDeps = {}): KeyQuotaService {
  const now = typeof deps.now === 'function' ? deps.now : Date.now
  const cacheTtlMs = Number.isFinite(deps.cacheTtlMs) && Number(deps.cacheTtlMs) >= 0
    ? Number(deps.cacheTtlMs)
    : DEFAULT_CACHE_TTL_MS

  let deepseekClient: DeepseekBalanceClientLike | null = null
  let kimiClient: KimiQuotaClientLike | null = null
  function deepseek(): DeepseekBalanceClientLike {
    if (!deepseekClient) deepseekClient = deps.createDeepseekClient ? deps.createDeepseekClient() : defaultDeepseekClient()
    return deepseekClient
  }
  function kimi(): KimiQuotaClientLike {
    if (!kimiClient) kimiClient = deps.createKimiClient ? deps.createKimiClient() : defaultKimiClient()
    return kimiClient
  }

  interface CacheEntry {
    fingerprint: string
    expiresAt: number
    answer: KeyQuotaAnswer
  }
  const cache = new Map<string, CacheEntry>()
  const inflight = new Map<string, { fingerprint: string; promise: Promise<KeyQuotaAnswer> }>()

  function pruneCache(): void {
    const at = now()
    for (const [id, entry] of cache) {
      if (entry.expiresAt <= at) cache.delete(id)
    }
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next()
      if (oldest.done) break
      cache.delete(oldest.value)
    }
  }

  function store(id: string, fingerprint: string, answer: KeyQuotaAnswer): void {
    if (cacheTtlMs <= 0) return
    cache.delete(id)
    cache.set(id, { fingerprint, expiresAt: now() + cacheTtlMs, answer: cloneAnswer(answer) })
    pruneCache()
  }

  async function query(entry: KeyQuotaPoolEntry, provider: 'deepseek' | 'kimi', apiKey: string): Promise<KeyQuotaAnswer> {
    const capturedAt = now()
    let result: QuotaClientResult
    try {
      result = provider === 'deepseek'
        ? await deepseek().fetchBalance(apiKey)
        : await kimi().fetchUsage(apiKey)
    } catch {
      result = { kind: 'network-error' }
    }
    if (!result || result.kind !== 'success') {
      const reason = mapFailure(result || { kind: 'unknown-error' }, provider)
      return { ok: false, id: entry.id, code: 'provider_error', provider, reason }
    }
    if (provider === 'deepseek') {
      const balance = normalizeDeepseekBalance(result.value)
      if (!balance) {
        return { ok: false, id: entry.id, code: 'provider_error', provider, reason: 'malformed-response' }
      }
      return { ok: true, id: entry.id, supported: true, provider: 'deepseek', capturedAt, balance }
    }
    const buckets = normalizeKimiBuckets(result.value, capturedAt)
    if (!buckets) {
      return { ok: false, id: entry.id, code: 'provider_error', provider, reason: 'malformed-response' }
    }
    return { ok: true, id: entry.id, supported: true, provider: 'kimi', capturedAt, buckets }
  }

  async function check(entry: KeyQuotaPoolEntry): Promise<KeyQuotaAnswer> {
    const id = cleanQuotaKeyId(entry && entry.id)
    if (!id) return { ok: false, code: 'invalid_key' }
    const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey : ''
    const baseUrl = typeof entry.baseUrl === 'string' ? entry.baseUrl.trim().slice(0, MAX_BASE_URL_LENGTH) : ''
    const provider = detectQuotaProvider(baseUrl)
    if (provider === 'unknown') {
      return { ok: true, id, supported: false, provider: 'unknown' }
    }
    if (!apiKey || apiKey.length > MAX_KEY_LENGTH) {
      return { ok: false, id, code: 'no_key', provider }
    }

    const fingerprint = `${sha256(apiKey)}|${baseUrl}`
    const cached = cache.get(id)
    if (cached && cached.fingerprint === fingerprint && cached.expiresAt > now()) {
      return cloneAnswer(cached.answer)
    }
    const pending = inflight.get(id)
    if (pending && pending.fingerprint === fingerprint) return pending.promise

    const promise = query(entry, provider, apiKey).then(
      answer => {
        inflight.delete(id)
        store(id, fingerprint, answer)
        return cloneAnswer(answer)
      },
      () => {
        inflight.delete(id)
        const answer: KeyQuotaAnswer = {
          ok: false,
          id,
          code: 'provider_error',
          provider,
          reason: 'unknown-error',
        }
        store(id, fingerprint, answer)
        return cloneAnswer(answer)
      },
    )
    inflight.set(id, { fingerprint, promise })
    return promise
  }

  return {
    check,
    clearCache() {
      cache.clear()
      inflight.clear()
    },
  }
}

/** Default singleton used by the IPC handler. */
export const keyQuotaService: KeyQuotaService = createKeyQuotaService()

/**
 * Validate a raw `skills:keyQuota` payload and resolve the pool entry in main.
 * The payload carries only `{ id }`; the stored key never travels to the
 * surface and the answer never includes it.
 */
export function checkKeyQuotaRequest(
  raw: unknown,
  readPool: () => KeyQuotaPoolEntry[],
  service: KeyQuotaService = keyQuotaService,
): Promise<KeyQuotaAnswer> {
  const payload = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null
  if (!payload) return Promise.resolve({ ok: false, code: 'invalid_key' })
  const id = cleanQuotaKeyId(payload.id)
  if (!id) return Promise.resolve({ ok: false, code: 'invalid_key' })
  let pool: KeyQuotaPoolEntry[]
  try {
    pool = readPool()
  } catch {
    pool = []
  }
  if (!Array.isArray(pool)) pool = []
  const entry = pool.find(row => row && cleanQuotaKeyId(row.id) === id)
  if (!entry) return Promise.resolve({ ok: false, code: 'unknown_key', id })
  return service.check({ id, apiKey: entry.apiKey, baseUrl: entry.baseUrl })
}