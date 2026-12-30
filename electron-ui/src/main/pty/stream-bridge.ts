import { spawn, ChildProcess } from 'child_process'
import { createInterface } from 'readline'
import { EventEmitter } from 'events'
import { getCliPath, getNodePath } from '../utils/cli-path'
import { sanitizeEnv } from '../utils/cli-env'
import { createLogger } from '../utils/logger'
import { isModelRejection, modelFallbackPayload } from '../engines/model-recovery'

const log = createLogger('stream-bridge')

export type PermissionMode = 'default' | 'acceptEdits' | 'autoReview' | 'dontAsk' | 'plan' | 'bypassPermissions'

/**
 * What the CLI is waiting on for a pending control request. `input` is the
 * original tool input from `can_use_tool` (or the legacy `permission_request`);
 * the CLI's zod schema requires it echoed back as `updatedInput` on allow.
 */
interface PendingRequest {
  input?: Record<string, unknown>
  toolUseId?: string
}

export interface CliSendMessageArgs {
  prompt: string
  cwd: string
  sessionId?: string        // bridge session ID (internal)
  resumeSessionId?: string  // real Claude session ID to resume
  model?: string
  env: Record<string, string>
  flags?: string[]
  skipPermissions?: boolean  // legacy — derived from permissionMode
  permissionMode?: PermissionMode
  /** Background turn: do not write a JSONL transcript into ~/.claude/projects. */
  ephemeral?: boolean
}

export class StreamBridge extends EventEmitter {
  private proc: ChildProcess | null = null
  private bridgeSessionId: string
  private keepAliveTimer: NodeJS.Timeout | null = null
  /** The arguments of the current turn, so a retry can re-run it verbatim. */
  private lastArgs: CliSendMessageArgs | null = null
  /** Per-turn model-fallback evidence. Reset by `sendMessage`/`sendFollowUp`. */
  private fallbackUsed = false
  private turnSawText = false
  private turnSawToolUse = false
  /** The id the current attempt sent, so the notice names the rejected one. */
  private turnModel: string | undefined
  /**
   * Request ids the CLI is still waiting on for an answer. Answers for an
   * unknown id (stale, already answered, different process) are dropped and
   * reported as not delivered so the caller can keep its card retryable.
   */
  private pendingRequests = new Map<string, PendingRequest>()

  constructor(bridgeSessionId: string) {
    super()
    this.bridgeSessionId = bridgeSessionId
  }

  async sendMessage(args: CliSendMessageArgs): Promise<void> {
    this.lastArgs = { ...args }
    this.resetTurnEvidence()
    // Resolve effective permission mode (permissionMode takes precedence over legacy skipPermissions)
    // The Codex guardian mode has no Claude CLI equivalent. The legacy fallback
    // must not pass an unknown `--permission-mode` value, so it degrades to the
    // human-approval default rather than guessing.
    const requestedMode = args.permissionMode === 'autoReview' ? 'default' : args.permissionMode
    const effectiveMode: PermissionMode = requestedMode
      ?? (args.skipPermissions ? 'bypassPermissions' : 'default')

    // session mode: keep stdin open so we can send follow-ups
    // non-session mode (bypassPermissions legacy path): close stdin and wait
    const isSessionMode = effectiveMode !== 'bypassPermissions'

    // Build --permission-mode flag; bypassPermissions also passes legacy flag for older CLI compat
    const permissionFlags: string[] = effectiveMode === 'bypassPermissions'
      ? ['--permission-mode', 'bypassPermissions']
      : ['--permission-mode', effectiveMode]

    // A model is independent of the CLI: the equipped id reaches `--model`
    // unchanged and the CLI decides whether it knows the id. Its own rejection
    // is reported on the turn; AIPA never drops or substitutes it. Only an
    // absent id leaves `--model` off, so the CLI runs its default.
    const cliModel = typeof args.model === 'string' && args.model ? args.model : undefined
    this.turnModel = cliModel

    const cliArgs = [
      getCliPath(),
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--permission-prompt-tool', 'stdio',
      ...permissionFlags,
      // `--verbose` is required for stream-json output whenever the CLI decides
      // it is running non-interactively (stdin is always a pipe here). It used
      // to be passed only on the print path, so session-mode turns died with
      // "stream-json requires --verbose" before reading the prompt.
      '--verbose',
      ...(isSessionMode ? [] : ['--print']),
      // A private turn must not leave a transcript that shows up in the
      // archive/sidebar — the same guarantee Codex's `ephemeral` gives.
      //
      // The flag's help text says "only works with --print", but cli.js 2.1.81
      // guards it with `if (sessionPersistence === false && !isNonInteractive)`
      // where non-interactive means "--print, --init-only, --sdk-url, or stdout
      // is not a TTY". We always spawn with piped stdio, so session-mode turns
      // pass that guard and `shouldSkipPersistence()` honours the flag. It does
      // fail under a real PTY: "Error: --no-session-persistence can only be
      // used with --print mode." Do not move it behind `--print` on the
      // strength of the help text alone — this spawn shape already satisfies
      // the real guard.
      ...(args.ephemeral ? ['--no-session-persistence'] : []),
      ...(args.resumeSessionId ? ['--resume', args.resumeSessionId] : []),
      ...(cliModel ? ['--model', cliModel] : []),
      ...(args.flags || []),
    ]

    const env: Record<string, string> = sanitizeEnv({
      ...args.env,
      TERM: 'dumb',
      NO_COLOR: '1',
    })

    this._spawnTurn(cliArgs, args.cwd, env)
    const spawned = this.proc
    if (!spawned) throw new Error('Failed to start the Claude CLI')
    this._writeUserMessage(args.prompt, args.resumeSessionId)

    if (!isSessionMode) {
      // skip mode: close stdin now, wait for process to exit
      spawned.stdin!.end()
      return new Promise<void>((resolve, reject) => {
        spawned.on('close', (code) => {
          if (code === 0 || code === null) resolve()
          else reject(new Error(`CLI exited with code ${code}`))
        })
      })
    }
    // session mode: return immediately, CLI stays alive
    // Start keep-alive ping every 25s to prevent stdin from being GC'd
    this.keepAliveTimer = setInterval(() => {
      if (this.proc?.stdin) {
        try { this.proc.stdin.write('{"type":"keep_alive"}\n') } catch { /* ignore */ }
      }
    }, 25000)
  }

  private _spawnTurn(cliArgs: string[], cwd: string, env: Record<string, string>): void {
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null }
    // A new process has no pending requests; ids from the previous one are dead.
    this.pendingRequests.clear()
    this.proc = spawn(getNodePath(), cliArgs, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this._attachOutputHandlers()
  }

  /**
   * Every per-turn fallback fact returns to its initial value. Called only
   * when a caller starts a fresh turn; the retry below deliberately does not
   * call it, so `fallbackUsed` stays true.
   */
  private resetTurnEvidence(): void {
    this.fallbackUsed = false
    this.turnSawText = false
    this.turnSawToolUse = false
    this.turnModel = undefined
  }

  /**
   * Retry the current turn without a model after the CLI rejected the equipped
   * id, and say so first.
   *
   * The legacy CLI reports a rejection as a terminal `result` envelope with
   * `is_error: true`; the send call itself already resolved. A fresh process is
   * spawned because the rejected one has ended (or is ending), and no session
   * id exists to resume (the rejection preceded any turn). Only a clean
   * rejection reaches here — `_handleStreamEvent` checks for text/tool output
   * before calling it — so nothing the first attempt produced is replayed.
   */
  private _recoverWithoutModel(): void {
    const args = this.lastArgs
    const rejected = this.turnModel
    if (!args || !rejected) return
    log.warn(`model "${rejected}" rejected by the Claude CLI; retrying without a model`)
    this.emit('modelFallback', modelFallbackPayload('claude', rejected, this.bridgeSessionId))
    try { this.proc?.stdin?.end() } catch { /* already gone */ }
    this.turnSawText = false
    this.turnSawToolUse = false
    // `sendMessage` resets the per-turn evidence synchronously at its top, so
    // the guard must be set after the call — otherwise it would be cleared and
    // a rejected retry could loop forever.
    const retry = this.sendMessage({ ...args, model: undefined })
    this.fallbackUsed = true
    retry.catch(err => {
      this.emit('stderr', String(err))
    })
  }

  private _writeUserMessage(prompt: string, sessionId?: string): void {
    // If prompt is a JSON array string (image attachments), parse it back to array
    let content: unknown = prompt
    if (prompt.startsWith('[')) {
      try { content = JSON.parse(prompt) } catch { content = prompt }
    }
    const userMessage = JSON.stringify({
      type: 'user',
      message: { role: 'user', content },
      session_id: sessionId || '',
      parent_tool_use_id: null,
    }) + '\n'
    this.proc!.stdin!.write(userMessage)
  }

  private _attachOutputHandlers(): void {
    // Capture the process this handler belongs to. A retry replaces `this.proc`
    // before the rejected attempt's stdout/exit can be drained, and its output
    // must not be attributed to the turn the retry is now running.
    const proc = this.proc!
    const current = () => proc === this.proc
    const rl = createInterface({ input: proc.stdout! })
    rl.on('line', (line) => {
      if (!current()) return
      const trimmed = line.trim()
      if (!trimmed) return
      log.debug('stdout:', trimmed.slice(0, 200))
      try {
        const event = JSON.parse(trimmed)
        this.handleStreamEvent(event)
      } catch {
        log.debug('Non-JSON stdout line:', trimmed.slice(0, 200))
        this.emit('rawOutput', trimmed)
      }
    })

    proc.stderr!.on('data', (data: Buffer) => {
      if (!current()) return
      log.debug('stderr:', data.toString().slice(0, 200))
      this.emit('stderr', data.toString())
    })

    proc.on('close', (code) => {
      // A replaced attempt exits after the retry already owns the turn. Its
      // exit is not published: the surfaces must not see the turn end early.
      if (!current()) return
      this.pendingRequests.clear()
      this.emit('processExit', { sessionId: this.bridgeSessionId, code })
      this.proc = null
    })
  }

  sendFollowUp(prompt: string, sessionId?: string): void {
    if (!this.proc || !this.proc.stdin) {
      throw new Error('No active CLI process to send follow-up to')
    }
    this._writeUserMessage(prompt, sessionId)
  }

  endSession(): void {
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null }
    if (this.proc?.stdin) {
      try { this.proc.stdin.end() } catch (err) {
        log.warn('Failed to end stdin (process may already be dead):', String(err))
      }
    }
  }

  private _requestKey(rawId: unknown): string {
    if (typeof rawId === 'string') return rawId
    if (typeof rawId === 'number' && Number.isFinite(rawId)) return String(rawId)
    return ''
  }

  private _trackPendingRequest(rawId: unknown, meta?: PendingRequest): void {
    const key = this._requestKey(rawId)
    if (key) this.pendingRequests.set(key, meta ?? {})
  }

  respondPermission(requestId: string, allowed: boolean, updatedInput?: Record<string, unknown>): boolean {
    const stdin = this.proc?.stdin
    if (!stdin) return false
    const key = this._requestKey(requestId)
    if (!key || !this.pendingRequests.has(key)) return false
    const stored = this.pendingRequests.get(key)
    this.pendingRequests.delete(key)
    const passed = updatedInput && typeof updatedInput === 'object' && !Array.isArray(updatedInput) && Object.keys(updatedInput).length > 0
      ? updatedInput
      : undefined
    const input = passed ?? (stored?.input && typeof stored.input === 'object' ? stored.input : {})
    const toolUseId = stored?.toolUseId
    // The CLI's zod schema (It6 = wTY | OTY) requires `updatedInput` on allow
    // and a `message` string on deny; the CLI executes the tool with the
    // echoed `updatedInput`, so it must be the original request input.
    const inner = allowed
      ? {
          behavior: 'allow' as const,
          updatedInput: input,
          ...(toolUseId ? { toolUseID: toolUseId } : {}),
        }
      : {
          behavior: 'deny' as const,
          message: 'Denied by user',
          ...(toolUseId ? { toolUseID: toolUseId } : {}),
        }
    const response = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: inner,
      },
    }) + '\n'
    try {
      stdin.write(response)
      return true
    } catch (err) {
      log.debug('respondPermission write failed:', String(err))
      return false
    }
  }

  private handleStreamEvent(event: Record<string, unknown>): void {
    const sid = this.bridgeSessionId
    switch (event.type) {
      case 'assistant': {
        // Claude Code CLI emits {"type":"assistant","message":{...}} with full response
        const message = event.message as Record<string, unknown>
        const content = message?.content as Array<Record<string, unknown>> | undefined
        // A synthetic assistant message carries the CLI's own diagnostic text,
        // not model output. For a model rejection it arrives *before* the
        // `result` envelope, so counting it as real text made the recovery
        // think the turn had produced output and refuse to retry — the user
        // saw the rejection painted as an assistant reply and a dead turn.
        const synthetic = message?.model === '<synthetic>'
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'text' && block.text) {
              if (!synthetic) {
                this.turnSawText = true
                this.emit('textDelta', { sessionId: sid, text: block.text as string })
              }
            } else if (block.type === 'tool_use' && block.id) {
              this.turnSawToolUse = true
              const toolId = block.id as string
              const toolName = block.name as string
              const toolInput = (block.input ?? {}) as Record<string, unknown>
              this.emit('toolUse', { sessionId: sid, event: { id: toolId, name: toolName, input: toolInput } })
            } else if (block.type === 'server_tool_use' && block.name === 'advisor') {
              // Advisor tool — secondary reviewer model (Iteration 684)
              const toolId = (block.id as string) || `advisor-${Date.now()}`
              const toolInput = (block.input ?? {}) as Record<string, unknown>
              this.emit('toolUse', { sessionId: sid, event: { id: toolId, name: 'advisor', input: toolInput } })
            }
          }
        }
        this.emit('messageStop', { sessionId: sid })
        break
      }
      case 'user': {
        // Tool results come back wrapped in a user message
        const message = event.message as Record<string, unknown>
        const content = message?.content as Array<Record<string, unknown>> | undefined
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'tool_result') {
              const toolUseId = block.tool_use_id as string
              const isError = Boolean(block.is_error)
              const blockContent = block.content
              this.emit('toolResult', { sessionId: sid, event: { tool_use_id: toolUseId, content: blockContent, is_error: isError } })
            } else if (block.type === 'advisor_tool_result') {
              // Advisor tool result (Iteration 684)
              const toolUseId = block.tool_use_id as string
              const advisorContent = block.content as Record<string, unknown> | undefined
              this.emit('toolResult', { sessionId: sid, event: { tool_use_id: toolUseId, content: block.content, is_error: advisorContent?.type === 'advisor_tool_result_error' } })
            }
          }
        }
        break
      }
      case 'message_start':
        this.emit('messageStart', { sessionId: sid, event })
        break
      case 'content_block_start':
        // Intentionally ignored: tool_use name/id/input arrive complete in the
        // 'assistant' message block, not incrementally via content_block_start.
        // No data is lost by skipping this raw streaming event.
        break
      case 'content_block_delta': {
        const delta = event.delta as Record<string, unknown>
        if (delta?.type === 'text_delta') {
          this.turnSawText = true
          this.emit('textDelta', { sessionId: sid, text: delta.text as string })
        } else if (delta?.type === 'thinking_delta') {
          this.emit('thinkingDelta', { sessionId: sid, thinking: delta.thinking as string })
        }
        break
      }
      case 'content_block_stop':
        this.emit('contentBlockStop', { sessionId: sid })
        break
      case 'message_stop':
        this.emit('messageStop', { sessionId: sid })
        break
      case 'message_delta':
        this.emit('messageDelta', { sessionId: sid, event })
        break
      case 'tool_use':
        this.emit('toolUse', { sessionId: sid, event })
        break
      case 'tool_result':
        this.emit('toolResult', { sessionId: sid, event })
        break
      case 'system': {
        const parsed = event as Record<string, unknown>
        if (parsed.subtype === 'init') {
          const allTools = (parsed.tools as string[] | undefined) ?? []
          const rawMcpServers = (parsed.mcp_servers as Array<{ name: string; status: string }> | undefined) ?? []
          // Infer per-server tool lists from tool names: mcp__serverName__toolName
          const serverToolMap: Record<string, string[]> = {}
          for (const toolName of allTools) {
            if (toolName.startsWith('mcp__')) {
              const withoutPrefix = toolName.slice('mcp__'.length)
              const sepIdx = withoutPrefix.indexOf('__')
              if (sepIdx !== -1) {
                const serverName = withoutPrefix.slice(0, sepIdx)
                if (!serverToolMap[serverName]) serverToolMap[serverName] = []
                serverToolMap[serverName].push(toolName)
              }
            }
          }
          const mcpServers = rawMcpServers.map(srv => ({
            ...srv,
            tools: serverToolMap[srv.name] ?? [],
          }))
          // Extract skills[] and plugins[] from system.init payload
          const skills = (parsed.skills as string[] | undefined) ?? []
          const plugins = (parsed.plugins as string[] | undefined) ?? []
          this.emit('systemInit', {
            sessionId: sid,
            tools: allTools,
            mcpServers,
            model: (parsed.model as string | undefined) ?? '',
            permissionMode: (parsed.permissionMode as string | undefined) ?? 'default',
            cwd: (parsed.cwd as string | undefined) ?? '',
            skills,
            plugins,
          })
        } else {
          this.emit('system', { sessionId: sid, event })
        }
        break
      }
      case 'result': {
        // result event contains session_id and rich stats for the completed turn
        const re = event as Record<string, unknown>
        const resultSubtype = (re.subtype as string | undefined) ?? 'success'
        // Error subtypes are forwarded as-is via the 'result' emit below.
        // The renderer handles each subtype in its cli:result handler:
        //   - 'error_max_turns'                    → stop streaming
        //   - 'error_max_budget_usd'               → stop streaming
        //   - 'error_max_structured_output_retries'→ toast + stop streaming
        if (resultSubtype !== 'success') {
          log.warn('[result] Non-success result subtype:', resultSubtype, 'session:', sid)
        }
        // A model rejection is a terminal result with `is_error: true` whose
        // text names the model. Retry once without a model only when nothing
        // ran yet; a turn that produced text or a tool call is reported as the
        // failure it is. The rejected result itself is never published, so a
        // surface does not show a dead turn beside the retry.
        const rejectionText = re.is_error === true
          ? (typeof re.result === 'string' && re.result ? re.result : resultSubtype)
          : ''
        if (
          !this.fallbackUsed
          && this.turnModel
          && !this.turnSawText
          && !this.turnSawToolUse
          && isModelRejection('claude', rejectionText)
        ) {
          this._recoverWithoutModel()
          break
        }
        this.emit('result', {
          sessionId: sid,
          subtype: resultSubtype,
          claudeSessionId: re.session_id,
          uuid: re.uuid,
          fastModeState: re.fast_mode_state,
          totalCostUsd: re.total_cost_usd,
          usage: re.usage,
          modelUsage: re.model_usage ?? re.modelUsage,
          permissionDenials: (re.permission_denials as Array<{ tool_name: string; reason?: string }> | undefined) ?? [],
          numTurns: re.num_turns,
          durationMs: re.duration_ms,
          event,
        })
        break
      }
      case 'control_request': {
        const req = (event.request ?? event) as Record<string, unknown>
        const subtype = req.subtype as string | undefined
        if (subtype === 'can_use_tool') {
          this._trackPendingRequest(event.request_id, {
            input: req.input && typeof req.input === 'object' && !Array.isArray(req.input)
              ? req.input as Record<string, unknown>
              : {},
            toolUseId: typeof req.tool_use_id === 'string' ? req.tool_use_id : undefined,
          })
          this.emit('permissionRequest', {
            sessionId: this.bridgeSessionId,
            requestId: (event.request_id as string) || '',
            toolName: (req.tool_name ?? 'unknown') as string,
            toolInput: (req.input ?? {}) as Record<string, unknown>,
            title: (req.title as string) || undefined,
            description: (req.description as string) || undefined,
            permissionSuggestions: (req.permission_suggestions ?? []) as unknown[],
          })
        } else if (subtype === 'hook_callback') {
          this._trackPendingRequest(event.request_id, {
            toolUseId: typeof req.tool_use_id === 'string' ? req.tool_use_id : undefined,
          })
          this.emit('hookCallback', {
            sessionId: this.bridgeSessionId,
            requestId: (event.request_id as string) || '',
            callbackId: (req.callback_id as string) || '',
            hookInput: (req.input ?? {}) as Record<string, unknown>,
            toolUseId: (req.tool_use_id as string) || undefined,
          })
        } else if (subtype === 'elicitation') {
          this._trackPendingRequest(event.request_id)
          this.emit('mcpElicitation', {
            sessionId: this.bridgeSessionId,
            requestId: (event.request_id as string) || '',
            serverName: (req.mcp_server_name as string) || '',
            message: (req.message as string) || '',
            mode: (req.mode as 'form' | 'url') || 'form',
            url: req.url as string | undefined,
            requestedSchema: req.requested_schema as Record<string, unknown> | undefined,
          })
        }
        break
      }
      case 'permission_request': {
        const legacyInput = (event.action_data ?? event.input ?? {}) as Record<string, unknown>
        this._trackPendingRequest(event.request_id, {
          input: legacyInput && typeof legacyInput === 'object' && !Array.isArray(legacyInput) ? legacyInput : {},
          toolUseId: typeof event.tool_use_id === 'string' ? event.tool_use_id : undefined,
        })
        this.emit('permissionRequest', {
          sessionId: this.bridgeSessionId,
          requestId: (event.request_id as string) || '',
          toolName: (event.tool_name ?? event.tool_type ?? 'unknown') as string,
          toolInput: legacyInput,
        })
        break
      }
      case 'hook_event': {
        this.emit('hookEvent', { sessionId: sid, data: event })
        break
      }
      case 'notification': {
        this.emit('notification', {
          sessionId: sid,
          message: (event.message as string) ?? '',
          title: (event.title as string) ?? '',
        })
        break
      }
      case 'overloaded_error': {
        // API overload — surface as a user-visible error
        this.emit('apiError', {
          sessionId: sid,
          errorType: 'overloaded',
          message: (event.message as string) || 'The API is currently overloaded. Please try again.',
        })
        break
      }
      case 'authentication_error': {
        // Auth failure (expired token, invalid API key, etc.)
        this.emit('apiError', {
          sessionId: sid,
          errorType: 'authentication',
          message: (event.message as string) || 'Authentication failed. Please check your API key.',
        })
        break
      }
      case 'worktree-state': {
        // Worktree state change notification from CLI
        this.emit('worktreeState', {
          sessionId: sid,
          worktreePath: (event.worktreePath as string) || '',
          branch: (event.branch as string) || '',
          state: (event.state as string) || '',
        })
        break
      }
      case 'task_completed': {
        // Background task completed
        this.emit('taskCompleted', {
          sessionId: sid,
          taskId: (event.taskId as string) || '',
          result: event.result,
        })
        break
      }
      case 'plan_approval_request': {
        this._trackPendingRequest(event.requestId)
        this.emit('planApprovalRequest', {
          sessionId: sid,
          requestId: (event.requestId as string) || '',
          from: (event.from as string) || '',
          planContent: (event.planContent as string) || '',
          planFilePath: (event.planFilePath as string) || '',
          timestamp: (event.timestamp as string) || '',
        })
        break
      }
      default:
        this.emit('unknown', { sessionId: sid, event })
    }
  }

  respondPlanApproval(requestId: string, approved: boolean, feedback?: string): boolean {
    const stdin = this.proc?.stdin
    if (!stdin) return false
    const key = this._requestKey(requestId)
    if (!key || !this.pendingRequests.has(key)) return false
    this.pendingRequests.delete(key)
    const response = JSON.stringify({
      type: 'plan_approval_response',
      requestId,
      approved,
      feedback: feedback || undefined,
      timestamp: new Date().toISOString(),
    }) + '\n'
    try {
      stdin.write(response)
      return true
    } catch (err) {
      log.debug('respondPlanApproval write failed:', String(err))
      return false
    }
  }

  respondHookCallback(requestId: string, response: Record<string, unknown>): boolean {
    const stdin = this.proc?.stdin
    if (!stdin) return false
    const key = this._requestKey(requestId)
    if (!key) return false
    this.pendingRequests.delete(key)
    const msg = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response,
      },
    }) + '\n'
    try {
      stdin.write(msg)
      return true
    } catch (err) {
      log.debug('respondHookCallback write failed:', String(err))
      return false
    }
  }

  respondElicitation(requestId: string, result: Record<string, unknown>): boolean {
    const stdin = this.proc?.stdin
    if (!stdin) return false
    const key = this._requestKey(requestId)
    if (!key || !this.pendingRequests.has(key)) return false
    this.pendingRequests.delete(key)
    const msg = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: result,
      },
    }) + '\n'
    try {
      stdin.write(msg)
      return true
    } catch (err) {
      log.debug('respondElicitation write failed:', String(err))
      return false
    }
  }

  cancelRequest(requestId: string): void {
    const key = this._requestKey(requestId)
    if (key) this.pendingRequests.delete(key)
    if (!this.proc?.stdin) return
    try {
      this.proc.stdin.write(JSON.stringify({ type: 'control_cancel_request', request_id: requestId }) + '\n')
    } catch { /* ignore if already closed */ }
  }

  updateEnv(vars: Record<string, string>): void {
    if (!this.proc?.stdin) return
    try {
      this.proc.stdin.write(JSON.stringify({ type: 'update_environment_variables', variables: vars }) + '\n')
    } catch { /* ignore if already closed */ }
  }

  abort(): void {
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null }
    this.pendingRequests.clear()
    if (this.proc) {
      try { this.proc.kill('SIGTERM') } catch (err) {
        log.debug('Kill failed (process may have already exited):', String(err))
      }
      this.proc = null
    }
  }
}

// Manager for multiple concurrent stream bridges
class StreamBridgeManager {
  private bridges = new Map<string, StreamBridge>()

  create(sessionId: string): StreamBridge {
    const bridge = new StreamBridge(sessionId)
    this.bridges.set(sessionId, bridge)
    bridge.on('processExit', () => this.bridges.delete(sessionId))
    return bridge
  }

  get(sessionId: string): StreamBridge | undefined {
    return this.bridges.get(sessionId)
  }

  abort(sessionId: string): void {
    const bridge = this.bridges.get(sessionId)
    if (bridge) {
      bridge.endSession()
      try { bridge.abort() } catch (err) { log.debug('abort failed:', String(err)) }
    }
    this.bridges.delete(sessionId)
  }

  abortAll(): void {
    for (const b of this.bridges.values()) b.abort()
    this.bridges.clear()
  }
}

export const streamBridgeManager = new StreamBridgeManager()
