/**
 * DeepSeek API adapter — OpenAI-compatible `POST /chat/completions` with SSE.
 *
 * Text-first by design: the request asks for streamed content deltas and the
 * adapter maps them onto the same sink channels as the CLI engines. Tool
 * calling is deliberately not implemented (DeepSeek's tool protocol would need
 * a local execution loop of its own); the capability matrix says so instead of
 * pretending tools ran.
 *
 * The API key comes from its own pref/env slot and is only placed in the
 * Authorization header. It is never logged, echoed in an error, or returned
 * across IPC.
 */
import { EventEmitter } from 'events'
import { createLogger } from '../utils/logger'
import { getEngineBaseUrl, getEngineKey, getEngineModel } from './keys'
import { modelFallbackPayload } from './model-recovery'

const log = createLogger('engine:deepseek')

export interface DeepSeekSendArgs {
  prompt: string
  cwd?: string
  model?: string
  systemPrefix?: string
  timeoutMs?: number
}

interface DeepSeekMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface DeepSeekUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function chatCompletionsUrl(baseUrl: string): string {
  const base = (baseUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(base)) return base
  return `${base}/chat/completions`
}

/** Strip the assembled system prefix when it is present verbatim. */
function splitPrompt(prompt: string, systemPrefix?: string): { system: string; user: string } {
  const prefix = typeof systemPrefix === 'string' ? systemPrefix : ''
  if (prefix && prompt.startsWith(prefix)) {
    return { system: prefix.trim(), user: prompt.slice(prefix.length).trimStart() }
  }
  return { system: '', user: prompt }
}

/** Map an HTTP status/body onto the wizard's error categories. */
export function classifyDeepSeekError(status: number, message: string): 'auth' | 'model' | 'relay' | 'unknown' {
  const text = `${status} ${message}`.toLowerCase()
  if (status === 401 || status === 403 || /unauthori|forbidden|invalid.{0,16}(api.?key|token)|no.{0,8}api.?key/.test(text)) {
    return 'auth'
  }
  if (status === 404 || /unknown model|invalid model|model[_ -]?not|does not exist|no such model/.test(text)) {
    return 'model'
  }
  if (status >= 500 || /econn|enotfound|fetch failed|socket|network|gateway|upstream|timed? out/.test(text)) {
    return 'relay'
  }
  return 'unknown'
}

function readUsage(value: unknown): DeepSeekUsage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const usage: DeepSeekUsage = {
    input_tokens: number(raw.prompt_tokens) ?? number(raw.input_tokens),
    output_tokens: number(raw.completion_tokens) ?? number(raw.output_tokens),
    cache_read_input_tokens: number(raw.prompt_cache_hit_tokens)
      ?? number(raw.cache_read_input_tokens),
  }
  return usage.input_tokens !== undefined
    || usage.output_tokens !== undefined
    || usage.cache_read_input_tokens !== undefined
    ? usage
    : undefined
}

export class DeepSeekBridge extends EventEmitter {
  private messages: DeepSeekMessage[] = []
  private controller: AbortController | null = null
  private timer: NodeJS.Timeout | null = null
  private active = false
  private resultSeen = false
  private aborted = false
  private timedOut = false
  private accText = ''
  private lastArgs: DeepSeekSendArgs | null = null
  private startedAt = 0
  /**
   * One-shot model fallback. `fallbackUsed` makes the recovery exactly once
   * per turn; `turnModel` is the id the current request actually carried, so
   * the notice names the rejected id rather than a resolved default. The
   * adapter holds no turn-visible evidence of its own: a non-2xx response
   * happens before any delta is emitted, which is the clean rejection.
   */
  private fallbackUsed = false
  private turnModel = ''

  constructor(private readonly bridgeId: string) {
    super()
  }

  async sendMessage(args: DeepSeekSendArgs): Promise<void> {
    if (this.active) this.abort()
    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    if (!prompt.trim()) throw new Error('Missing prompt')
    this.lastArgs = { ...args }
    this.resetTurn()
    this.fallbackUsed = false
    // Filled from the request body in `run`; a fresh turn must not inherit the
    // previous turn's id (the notice names what *this* request carried).
    this.turnModel = ''

    const key = getEngineKey('deepseek')
    if (!key) {
      this.emit('apiError', {
        sessionId: this.bridgeId,
        errorType: 'authentication',
        message: 'DeepSeek API key missing',
      })
      this.finish('error', this.accText, undefined, 'DeepSeek API key missing')
      return
    }

    const { system, user } = splitPrompt(prompt, args.systemPrefix)
    if (system && !this.messages.some(message => message.role === 'system')) {
      this.messages.unshift({ role: 'system', content: system })
    }
    this.messages.push({ role: 'user', content: user || prompt })
    this.active = true
    this.startedAt = Date.now()
    void this.run(key).catch(err => {
      if (this.resultSeen) return
      const message = err instanceof Error ? err.message : String(err)
      log.warn('adapter failed before a result:', message)
      this.emit('apiError', { sessionId: this.bridgeId, errorType: 'request', message })
      this.finish('error', this.accText, undefined, message)
    })
  }

  /**
   * Retry the current turn without the equipped model after the endpoint
   * rejected it. The user's message is already in `messages` (it is pushed once
   * per turn), so this only re-runs the request with the configured default.
   * Emits the fallback notice first so a surface names what the turn is running
   * on before it sees the answer. Exactly-once is enforced by `fallbackUsed`;
   * a rejection of the retry is reported normally, never retried again.
   */
  private recoverWithoutModel(): void {
    const rejected = this.turnModel
    const key = getEngineKey('deepseek')
    if (!rejected || !key) return
    log.warn(`model "${rejected}" rejected by DeepSeek; retrying with the configured default`)
    this.emit('modelFallback', modelFallbackPayload('deepseek', rejected, this.bridgeId))
    this.resultSeen = false
    this.active = true
    this.accText = ''
    this.startedAt = Date.now()
    // An absent model now means "DeepSeek's own configured default", exactly
    // like a first turn the caller sent without one. `sendFollowUp` rebuilds
    // its model from `lastArgs`, so clear it there too; otherwise a follow-up
    // would re-send the id that was just rejected.
    const { model: _rejected, ...retryArgs } = this.lastArgs as DeepSeekSendArgs
    this.lastArgs = retryArgs
    void this.run(key).catch(err => {
      if (this.resultSeen) return
      const message = err instanceof Error ? err.message : String(err)
      this.emit('apiError', { sessionId: this.bridgeId, errorType: 'request', message })
      this.finish('error', this.accText, undefined, message)
    })
  }

  async sendFollowUp(prompt: string): Promise<void> {
    const previous = this.lastArgs
    return this.sendMessage({
      prompt,
      ...(previous?.cwd ? { cwd: previous.cwd } : {}),
      ...(previous?.model ? { model: previous.model } : {}),
      ...(previous?.systemPrefix ? { systemPrefix: previous.systemPrefix } : {}),
      ...(previous?.timeoutMs ? { timeoutMs: previous.timeoutMs } : {}),
    })
  }

  abort(): void {
    if (!this.active) return
    this.aborted = true
    try { this.controller?.abort() } catch { /* already aborted */ }
    this.finish('interrupted', this.accText)
  }

  endSession(): void {
    this.abort()
  }

  /** No approval channel exists for this transport. */
  respondPermission(): void {}
  respondElicitation(): void {}
  respondPlanApproval(): void {}
  cancelRequest(): void {}

  private resetTurn(): void {
    this.resultSeen = false
    this.aborted = false
    this.timedOut = false
    this.accText = ''
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
  }

  private finish(
    subtype: 'success' | 'error' | 'interrupted',
    text: string,
    usage?: DeepSeekUsage,
    error?: string,
  ): void {
    if (this.resultSeen) return
    this.resultSeen = true
    this.active = false
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (subtype === 'success' && text.trim()) {
      this.messages.push({ role: 'assistant', content: text })
    }
    this.emit('messageStop', { sessionId: this.bridgeId })
    this.emit('result', {
      sessionId: this.bridgeId,
      subtype,
      durationMs: this.startedAt ? Date.now() - this.startedAt : undefined,
      ...(usage ? { usage } : {}),
      ...(error ? { error } : {}),
      event: { result: text, ...(error ? { error } : {}) },
    })
  }

  private async run(key: string): Promise<void> {
    const controller = new AbortController()
    this.controller = controller
    const timeoutMs = Number(this.lastArgs?.timeoutMs)
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      this.timer = setTimeout(() => {
        this.timedOut = true
        try { controller.abort() } catch { /* already aborted */ }
      }, timeoutMs)
      this.timer.unref?.()
    }

    // An API body must carry a model. Send the equipped id as-is; the endpoint
    // decides whether it serves that model, and a rejection is classified and
    // reported below (`kind === 'model'` names the id). Only when nothing is
    // equipped does this fall back to the configured DeepSeek model, so an
    // engine with no selection still has a working default.
    const requestedForDeepSeek = this.lastArgs?.model?.trim()
    // The retry runs with no `lastArgs.model` (cleared by `recoverWithoutModel`)
    // and therefore sends the configured default. `turnModel` stays the id the
    // first attempt carried, so a second failure can never name an id that was
    // not rejected.
    const model = requestedForDeepSeek || getEngineModel('deepseek')
    this.turnModel = requestedForDeepSeek || ''
    const url = chatCompletionsUrl(getEngineBaseUrl('deepseek'))
    let usage: DeepSeekUsage | undefined

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${key}`,
        },
        // The key only ever exists in this header. Nothing logs the request.
        body: JSON.stringify({
          model,
          messages: this.messages,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        const kind = classifyDeepSeekError(response.status, body)
        // A model rejection is a clean rejection: the endpoint refused the
        // request before any token streamed. Retry once without the equipped id
        // so the turn runs on the engine default instead of dying. This is the
        // only recoverable status here (`kind === 'model'` names the id).
        if (kind === 'model' && !this.fallbackUsed && this.turnModel) {
          this.fallbackUsed = true
          this.recoverWithoutModel()
          return
        }
        const safe = kind === 'auth'
          ? 'Authentication failed. Check the DeepSeek API key.'
          : kind === 'model'
            ? `The model "${model}" was rejected by DeepSeek.`
            : `DeepSeek request failed (HTTP ${response.status}).`
        log.warn('request failed:', kind, response.status)
        this.emit('apiError', {
          sessionId: this.bridgeId,
          errorType: kind === 'auth' ? 'authentication' : 'request',
          message: safe,
        })
        this.finish('error', this.accText, undefined, safe)
        return
      }

      const reader = response.body?.getReader()
      if (!reader) {
        this.finish('error', this.accText, undefined, 'DeepSeek returned no response body')
        return
      }

      const decoder = new TextDecoder()
      let buffer = ''
      this.emit('messageStart', { sessionId: this.bridgeId })

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || trimmed.startsWith(':')) continue
          if (!trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).trim()
          if (!data) continue
          if (data === '[DONE]') {
            this.finishSuccess(usage)
            return
          }
          let chunk: Record<string, unknown>
          try {
            chunk = JSON.parse(data) as Record<string, unknown>
          } catch {
            // A split line will be completed by the next read; anything else
            // is an ignored non-JSON SSE payload.
            continue
          }
          usage = readUsage(chunk.usage) ?? usage
          const choices = Array.isArray(chunk.choices) ? chunk.choices : []
          const choice = choices[0] as Record<string, unknown> | undefined
          const delta = choice?.delta as Record<string, unknown> | undefined
          if (delta && typeof delta.content === 'string' && delta.content) {
            this.accText += delta.content
            // Same event name as the CLI adapters, so one wiring serves both.
            this.emit('textDelta', {
              sessionId: this.bridgeId,
              text: delta.content,
              itemId: 'assistant',
            })
          }
          if (delta && typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
            this.emit('thinkingDelta', {
              sessionId: this.bridgeId,
              thinking: delta.reasoning_content,
            })
          }
          // Tool calls are intentionally ignored; see the module header.
        }
      }

      // A clean EOF without [DONE] is still a completed stream.
      this.finishSuccess(usage)
    } catch (err) {
      if (this.resultSeen) return
      if (this.timedOut) {
        this.finish('error', this.accText, undefined,
          `DeepSeek timed out after ${Math.round((Number(this.lastArgs?.timeoutMs) || 0) / 1000)}s`)
        return
      }
      if (this.aborted || (err instanceof Error && err.name === 'AbortError')) {
        this.finish('interrupted', this.accText)
        return
      }
      const raw = err instanceof Error ? err.message : String(err)
      const kind = classifyDeepSeekError(0, raw)
      const safe = kind === 'relay'
        ? 'Could not reach the DeepSeek endpoint. Check the base URL and network.'
        : 'DeepSeek request failed.'
      log.warn('stream failed:', kind)
      this.emit('apiError', {
        sessionId: this.bridgeId,
        errorType: kind,
        message: safe,
      })
      this.finish('error', this.accText, undefined, safe)
    } finally {
      if (this.timer) { clearTimeout(this.timer); this.timer = null }
      this.controller = null
    }
  }

  private finishSuccess(usage?: DeepSeekUsage): void {
    this.finish('success', this.accText, usage)
  }
}

class DeepSeekBridgeManager {
  private bridges = new Map<string, DeepSeekBridge>()

  create(bridgeId: string): DeepSeekBridge {
    const bridge = new DeepSeekBridge(bridgeId)
    this.bridges.set(bridgeId, bridge)
    return bridge
  }

  get(bridgeId: string): DeepSeekBridge | undefined {
    return this.bridges.get(bridgeId)
  }

  abort(bridgeId: string): void {
    const bridge = this.bridges.get(bridgeId)
    if (bridge) {
      try { bridge.abort() } catch (err) { log.debug('abort failed:', String(err)) }
    }
    this.bridges.delete(bridgeId)
  }

  abortAll(): void {
    for (const bridge of this.bridges.values()) bridge.abort()
    this.bridges.clear()
  }
}

export const deepSeekBridgeManager = new DeepSeekBridgeManager()
