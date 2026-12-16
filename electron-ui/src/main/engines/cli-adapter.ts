/**
 * Generic non-interactive CLI adapter for Gemini CLI and Qwen Code CLI.
 *
 * Both engines are spawned per turn with a prompt and `--output-format
 * stream-json`, and their JSONL events are normalized onto the same event
 * names the existing wiring already understands (`textDelta`, `toolUse`,
 * `toolResult`, `result`, `processExit`). The sink channels are therefore the
 * same ones the renderer, pet panel and internal turns already consume.
 *
 * Known gaps (also stated in the capability matrix):
 *   - no per-request approval channel: the CLI's own `--approval-mode` is the
 *     only enforcement, so the app cannot answer an individual request;
 *   - no native resume: follow-ups reuse an in-memory transcript rather than
 *     the engine's session store.
 */
import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { createInterface } from 'readline'
import { sanitizeEnv } from '../utils/cli-env'
import { createLogger } from '../utils/logger'
import { getEngineBaseUrl, getEngineKey, resolveEngineModel } from './keys'
import { canRecoverModel, modelFallbackPayload } from './model-recovery'
import { findOnPath } from './registry'
import { GENERIC_CLI_SPECS, genericCliArgs, type GenericCliEngineId, type GenericCliSpec } from './specs'

const log = createLogger('engine:cli')

export interface GenericCliSendArgs {
  prompt: string
  cwd: string
  model?: string
  permissionMode?: string
  systemPrefix?: string
  timeoutMs?: number
}

interface UsageLike {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
}

interface HistoryTurn {
  role: 'user' | 'assistant'
  text: string
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readUsage(value: unknown): UsageLike | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const usage: UsageLike = {
    input_tokens: number(raw.input_tokens) ?? number(raw.prompt_tokens),
    output_tokens: number(raw.output_tokens) ?? number(raw.completion_tokens),
    cache_read_input_tokens: number(raw.cache_read_input_tokens)
      ?? number(raw.cached_input_tokens)
      ?? number(raw.prompt_cache_hit_tokens),
  }
  const hasAny = usage.input_tokens !== undefined
    || usage.output_tokens !== undefined
    || usage.cache_read_input_tokens !== undefined
  return hasAny ? usage : undefined
}

/**
 * A prompt that carries the previous turns as text. The CLI has no resume flag
 * we can rely on, so a follow-up is still one honest prompt with its context.
 */
function withHistory(history: HistoryTurn[], prompt: string): string {
  if (history.length === 0) return prompt
  const transcript = history
    .map(turn => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`)
    .join('\n\n')
  return `Previous conversation:\n${transcript}\n\nUser: ${prompt}`
}

function clip(value: unknown, max = 400): string {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function shellQuote(value: string): string {
  // Only used on Windows for `.cmd`/`.bat` shims. Double quotes keep cmd from
  // splitting on spaces/operators; backslash-escaped quotes survive
  // CommandLineToArgvW in the Node process the shim launches.
  return `"${value.replace(/"/g, '\\"')}"`
}

export class GenericCliBridge extends EventEmitter {
  readonly engineId: GenericCliEngineId
  private readonly spec: GenericCliSpec
  private proc: ChildProcess | null = null
  private active = false
  private resultSeen = false
  private aborted = false
  private timedOut = false
  private lastError = ''
  private stderrText = ''
  private accText = ''
  private rawText = ''
  private startedAt = 0
  private timer: NodeJS.Timeout | null = null
  private history: HistoryTurn[] = []
  private lastArgs: GenericCliSendArgs | null = null
  private readonly textByItem = new Map<string, string>()
  /**
   * One-shot model fallback for the current turn. `fallbackUsed` survives the
   * retry (so a second rejection cannot loop); `turnSawText`/`turnSawToolUse`
   * are the "clean rejection" evidence — a turn that produced anything is
   * never replayed. Both reset with the turn in `sendMessage`; the private
   * retry path does not call it, so the guard survives the retry.
   */
  private fallbackUsed = false
  private turnSawText = false
  private turnSawToolUse = false
  /** The model the current turn actually sent, for the fallback decision. */
  private turnModel: string | undefined

  constructor(private readonly bridgeId: string, engineId: GenericCliEngineId) {
    super()
    this.engineId = engineId
    this.spec = GENERIC_CLI_SPECS[engineId]
  }

  async sendMessage(args: GenericCliSendArgs): Promise<void> {
    if (this.active) this.abort()
    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    if (!prompt.trim()) throw new Error('Missing prompt')
    const cwd = typeof args.cwd === 'string' && args.cwd ? args.cwd : process.cwd()
    this.lastArgs = { ...args, cwd }
    this.resetTurn()
    this.fallbackUsed = false
    await this.startTurn(args, cwd)
  }

  /**
   * Compose and spawn one turn. Factored out of `sendMessage` so the one-shot
   * model fallback below can start a second turn without re-entering the
   * public API (which would reset the per-turn failure counters).
   *
   * `model` may be undefined: an explicit undefined means "no model" and lets
   * the engine run its own default (this is what the fallback sends). It is
   * kept distinct from an absent field, which resolves this engine's
   * configured model as before.
   */
  private async startTurn(
    args: GenericCliSendArgs,
    cwd: string,
    options: { model?: string } = {},
  ): Promise<void> {
    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    const composed = withHistory(this.history, prompt)
    const explicitModel = Object.prototype.hasOwnProperty.call(options, 'model')
    // A model is independent of the engine: the equipped id is passed to
    // `--model` unchanged. The CLI decides whether it knows the id; if it does
    // not, its own error is reported on the turn. Only an absent id resolves to
    // this engine's configured model, so an engine with no selection still runs
    // its default. `spec.acceptsModel` is used for that fallback only. An
    // explicit undefined (`explicitModel`) is the fallback's "use your own
    // default" and also sends no `--model`.
    const requested = typeof args.model === 'string' ? args.model.trim() : ''
    const model = explicitModel && !options.model
      ? (this.spec.defaultModel || undefined)
      : (requested || resolveEngineModel(this.engineId, undefined, this.spec.acceptsModel))
    this.turnModel = explicitModel && !options.model ? undefined : (requested || undefined)
    const key = getEngineKey(this.engineId)
    const baseUrl = getEngineBaseUrl(this.engineId)
    const childEnv = {
      ...sanitizeEnv({}),
      ...this.spec.env({ key, baseUrl, model: model || '' }),
    }
    const cliArgs = genericCliArgs(this.spec, {
      prompt: composed,
      model,
      permissionMode: args.permissionMode,
    })

    // Resolve through the same PATH scan the registry used. On Windows an npm
    // install is a `.cmd` shim, which needs the shell path below.
    let spawnCommand = findOnPath(this.spec.binary) || this.spec.binary
    let spawnArgs = cliArgs
    let shell = false
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(spawnCommand)) {
      // npm installs these engines as .cmd shims, which CreateProcess cannot
      // launch directly. Quote the shim and every argument before handing the
      // line to cmd.
      shell = true
      spawnCommand = shellQuote(spawnCommand)
      spawnArgs = cliArgs.map(shellQuote)
    }

    const proc = spawn(spawnCommand, spawnArgs, {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell,
    })
    this.proc = proc
    this.startedAt = Date.now()

    proc.stderr?.on('data', (data: Buffer) => {
      const text = data.toString()
      log.debug('stderr:', clip(text, 200))
      this.stderrText = clip(`${this.stderrText}${text}`, 1200)
    })

    const rl = createInterface({ input: proc.stdout! })
    rl.on('line', line => {
      const trimmed = line.trim()
      if (!trimmed) return
      this.handleLine(trimmed)
    })

    proc.on('error', err => {
      this.lastError = err.message || 'Failed to start engine'
    })

    proc.on('close', code => {
      this.handleClose(code, proc)
    })

    await new Promise<void>((resolve, reject) => {
      proc.once('spawn', () => resolve())
      proc.once('error', reject)
    })

    this.active = true
    this.emit('messageStart', { sessionId: this.bridgeId })
    this.armTimeout(args.timeoutMs)
    // Keep the user turn only after the process exists: a spawn failure must
    // not leave a phantom turn in the transcript.
    this.history.push({ role: 'user', text: prompt })
  }

  /**
   * Run one turn without a model after the engine rejected the equipped id.
   *
   * Only called from a terminal result/close that happened before any text or
   * tool call, so there is nothing to duplicate. The notice is emitted before
   * the retry so a surface knows what the turn it is now watching is running
   * on. A rejection of the retry itself is the second half of the
   * `fallbackUsed` guard: it is reported normally, never retried again.
   */
  private recoverWithoutModel(): void {
    const rejected = this.turnModel || ''
    const args = this.lastArgs
    if (!args || !rejected) return
    log.warn(`model "${rejected}" rejected by ${this.engineId}; retrying without a model`)
    this.emit('modelFallback', modelFallbackPayload(this.engineId, rejected, this.bridgeId))
    // Nothing from the rejected attempt may leak into the retry's transcript.
    this.accText = ''
    this.rawText = ''
    this.textByItem.clear()
    this.stderrText = ''
    this.lastError = ''
    this.resultSeen = false
    this.timedOut = false
    const start = this.startTurn(args, args.cwd, { model: undefined })
    start.catch(err => {
      // A spawn failure of the retry is a real failure of the turn.
      if (this.resultSeen) return
      this.finish('error', this.accText, undefined, this.lastError || String(err))
    })
  }

  async sendFollowUp(prompt: string): Promise<void> {
    const previous = this.lastArgs
    return this.sendMessage({
      prompt,
      cwd: previous?.cwd || process.cwd(),
      ...(previous?.model ? { model: previous.model } : {}),
      ...(previous?.permissionMode ? { permissionMode: previous.permissionMode } : {}),
      ...(previous?.systemPrefix ? { systemPrefix: previous.systemPrefix } : {}),
      ...(previous?.timeoutMs ? { timeoutMs: previous.timeoutMs } : {}),
    })
  }

  abort(): void {
    if (!this.active && !this.proc) return
    this.aborted = true
    this.finish('interrupted', this.accText)
    this.killTree()
  }

  endSession(): void {
    this.abort()
  }

  /** There is no approval channel in this adapter; answering is a no-op. */
  respondPermission(): void {}
  respondElicitation(): void {}
  respondPlanApproval(): void {}
  cancelRequest(): void {}

  private resetTurn(): void {
    this.resultSeen = false
    this.aborted = false
    this.timedOut = false
    this.lastError = ''
    this.stderrText = ''
    this.accText = ''
    this.rawText = ''
    this.textByItem.clear()
    this.turnSawText = false
    this.turnSawToolUse = false
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
  }

  private armTimeout(timeoutMs: number | undefined): void {
    if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return
    this.timer = setTimeout(() => {
      this.timedOut = true
      this.finish('error', this.accText, undefined, `Engine timed out after ${Math.round(timeoutMs / 1000)}s`)
      this.killTree()
    }, timeoutMs)
    this.timer.unref?.()
  }

  private killTree(): void {
    const proc = this.proc
    if (!proc) return
    try {
      if (process.platform === 'win32' && proc.pid) {
        spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        }).on('error', () => {
          try { proc.kill() } catch { /* already gone */ }
        })
      } else {
        proc.kill('SIGTERM')
      }
    } catch {
      try { proc.kill() } catch { /* already gone */ }
    }
  }

  private handleLine(line: string): void {
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      // A CLI that ignored --output-format may print plain text. Keep it as a
      // fallback only; JSON events remain authoritative.
      this.rawText = clip(`${this.rawText}\n${line}`, 200_000)
      return
    }
    if (!event || typeof event !== 'object') return
    this.handleEvent(event as Record<string, unknown>)
  }

  private handleEvent(event: Record<string, unknown>): void {
    const type = typeof event.type === 'string'
      ? event.type
      : (typeof event.event === 'string' ? event.event : '')

    switch (type) {
      case 'init':
        this.emit('systemInit', {
          sessionId: this.bridgeId,
          model: typeof event.model === 'string' ? event.model : '',
          cwd: typeof event.cwd === 'string' ? event.cwd : '',
          tools: Array.isArray(event.tools) ? event.tools : [],
          mcpServers: [],
        })
        return
      case 'message':
      case 'assistant':
        this.handleMessage(event)
        return
      case 'content_block_delta': {
        const delta = event.delta as Record<string, unknown> | undefined
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          this.emitText('assistant', delta.text, true)
        } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          this.emit('thinkingDelta', { sessionId: this.bridgeId, thinking: delta.thinking })
        }
        return
      }
      case 'tool_use':
      case 'tool_call': {
        const name = typeof event.tool_name === 'string'
          ? event.tool_name
          : (typeof event.name === 'string' ? event.name : 'tool')
        const id = typeof event.tool_id === 'string'
          ? event.tool_id
          : (typeof event.id === 'string' ? event.id : `tool-${Date.now()}`)
        const input = (event.parameters ?? event.input ?? event.args ?? {}) as Record<string, unknown>
        // The turn is no longer a clean rejection; a model fallback must not
        // replay it.
        this.turnSawToolUse = true
        this.emit('toolUse', { sessionId: this.bridgeId, event: { id, name, input } })
        return
      }
      case 'tool_result': {
        const id = typeof event.tool_id === 'string'
          ? event.tool_id
          : (typeof event.tool_use_id === 'string' ? event.tool_use_id : '')
        const content = event.output ?? event.content ?? event.result ?? ''
        const isError = event.status === 'error' || event.is_error === true
        this.emit('toolResult', {
          sessionId: this.bridgeId,
          event: { tool_use_id: id, content, is_error: isError },
        })
        return
      }
      case 'thought':
      case 'thinking':
      case 'thought_summary': {
        const text = typeof event.content === 'string'
          ? event.content
          : (typeof event.text === 'string' ? event.text : '')
        if (text) this.emit('thinkingDelta', { sessionId: this.bridgeId, thinking: text })
        return
      }
      case 'error':
        this.lastError = clip(
          typeof event.message === 'string'
            ? event.message
            : (event.error && typeof event.error === 'object'
              ? (event.error as Record<string, unknown>).message
              : event.error),
          800,
        ) || 'Engine error'
        return
      case 'result': {
        const status = typeof event.status === 'string'
          ? event.status
          : (typeof event.subtype === 'string' ? event.subtype : 'success')
        const subtype = status === 'success' ? 'success' : 'error'
        const finalText = typeof event.result === 'string'
          ? event.result
          : (typeof event.response === 'string' ? event.response : this.accText)
        const durationMs = number(event.duration_ms)
          ?? number((event.stats as Record<string, unknown> | undefined)?.duration_ms)
        this.finish(
          subtype,
          finalText,
          event.stats ?? event.usage,
          subtype === 'error' ? this.lastError || clip(event.error, 800) : undefined,
          durationMs,
        )
        return
      }
      default:
        // Unknown event types are ignored on purpose: both CLIs add fields over
        // time and the sink only promises the normalized channels.
        return
    }
  }

  private handleMessage(event: Record<string, unknown>): void {
    const message = event.message && typeof event.message === 'object'
      ? event.message as Record<string, unknown>
      : undefined
    const role = typeof event.role === 'string'
      ? event.role
      : (typeof message?.role === 'string' ? message.role : '')
    if (role === 'user' || role === 'tool') return
    const key = typeof event.id === 'string'
      ? event.id
      : (typeof event.message_id === 'string' ? event.message_id : 'assistant')
    const delta = event.delta === true
    const content = event.content ?? message?.content ?? event.text
    if (typeof content === 'string') {
      if (content) this.emitText(key, content, delta)
      return
    }
    if (!Array.isArray(content)) return
    for (const block of content as Array<Record<string, unknown>>) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        this.emitText(key, block.text, delta)
      } else if (block.type === 'tool_use' && typeof block.id === 'string') {
        this.turnSawToolUse = true
        this.emit('toolUse', {
          sessionId: this.bridgeId,
          event: {
            id: block.id,
            name: typeof block.name === 'string' ? block.name : 'tool',
            input: (block.input ?? {}) as Record<string, unknown>,
          },
        })
      } else if (block.type === 'tool_result') {
        this.emit('toolResult', {
          sessionId: this.bridgeId,
          event: {
            tool_use_id: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
            content: block.content,
            is_error: block.is_error === true,
          },
        })
      }
    }
  }

  /**
   * Emit only the new part of a message. Gemini/Qwen builds differ in whether
   * an assistant message is a delta or the full-so-far text; this handles both
   * without double-printing the same sentence.
   */
  private emitText(key: string, content: string, isDelta: boolean): void {
    const prior = this.textByItem.get(key) || ''
    let chunk = ''
    if (isDelta) {
      chunk = content
      this.textByItem.set(key, prior + content)
    } else if (!prior) {
      chunk = content
      this.textByItem.set(key, content)
    } else if (content === prior) {
      return
    } else if (content.startsWith(prior)) {
      chunk = content.slice(prior.length)
      this.textByItem.set(key, content)
    } else {
      // A non-prefix full message is a new message body; emit it rather than
      // silently dropping content the model produced.
      chunk = content
      this.textByItem.set(key, content)
    }
    if (!chunk) return
    this.accText += chunk
    // Any assistant text disqualifies the clean-rejection model fallback.
    this.turnSawText = true
    this.emit('textDelta', { sessionId: this.bridgeId, text: chunk, itemId: key })
  }

  private finish(
    subtype: string,
    text: string,
    usage?: unknown,
    error?: string,
    durationMs?: number,
  ): void {
    if (this.resultSeen) return
    // A clean model rejection is recovered before anything terminal is
    // published: no `cli:result`/`cli:error`/`apiError` for an attempt that is
    // about to be retried, so no surface shows a dead turn. `fallbackUsed`
    // makes the recovery exactly once; the retry's own failure lands here and
    // is reported normally.
    if (subtype === 'error' && !this.fallbackUsed) {
      const rejection = error || this.lastError
      if (canRecoverModel({
        engine: this.engineId,
        model: this.turnModel,
        alreadyRecovered: false,
        sawText: this.turnSawText,
        sawToolUse: this.turnSawToolUse,
        rejectionText: rejection,
      })) {
        this.fallbackUsed = true
        this.resultSeen = true
        this.active = false
        if (this.timer) { clearTimeout(this.timer); this.timer = null }
        this.recoverWithoutModel()
        return
      }
    }
    this.resultSeen = true
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    const finalText = typeof text === 'string' && text.trim()
      ? text
      : (this.accText || this.rawText)
    if (subtype === 'success' && finalText.trim()) {
      this.history.push({ role: 'assistant', text: finalText })
    }
    if (subtype === 'error' && error) {
      // The wiring maps this to `cli:error`, the channel every surface already
      // uses for engine failures.
      this.emit('apiError', { sessionId: this.bridgeId, message: error })
    }
    this.emit('messageStop', { sessionId: this.bridgeId })
    this.emit('result', {
      sessionId: this.bridgeId,
      subtype,
      // The engine's own session id is not openable by AIPA's archive, so it
      // is intentionally not reported as `claudeSessionId`.
      durationMs: typeof durationMs === 'number'
        ? durationMs
        : (this.startedAt ? Date.now() - this.startedAt : undefined),
      ...(readUsage(usage) ? { usage: readUsage(usage) } : {}),
      ...(error ? { error } : {}),
      event: { result: finalText, ...(error ? { error } : {}) },
    })
  }

  private handleClose(code: number | null, proc?: ChildProcess): void {
    // A process superseded by the model fallback (or a concurrent turn) may
    // still close; its exit must not finish the new turn, clear its handle, or
    // publish anything (the rejected attempt is intentionally invisible). The
    // retry publishes its own exit.
    if (this.proc && proc && proc !== this.proc) return
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.resultSeen) {
      if (this.aborted) {
        this.finish('interrupted', this.accText)
      } else if (this.timedOut) {
        this.finish('error', this.accText, undefined, 'Engine timed out')
      } else if (code === 0) {
        this.finish('success', this.accText || this.rawText)
      } else {
        this.finish(
          'error',
          this.accText || this.rawText,
          undefined,
          this.lastError || this.stderrText || `Engine exited with code ${code ?? '?'}`,
        )
      }
    }
    this.active = false
    this.proc = null
    this.emit('processExit', { sessionId: this.bridgeId, code })
  }
}

class GenericCliBridgeManager {
  private bridges = new Map<string, GenericCliBridge>()

  create(bridgeId: string, engineId: GenericCliEngineId): GenericCliBridge {
    const bridge = new GenericCliBridge(bridgeId, engineId)
    this.bridges.set(bridgeId, bridge)
    return bridge
  }

  get(bridgeId: string): GenericCliBridge | undefined {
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

export const genericCliBridgeManager = new GenericCliBridgeManager()
