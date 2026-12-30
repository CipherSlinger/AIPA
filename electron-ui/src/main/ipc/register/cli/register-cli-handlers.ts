import { ipcMain } from 'electron'
import type { WebContents } from 'electron'
import { createLogger } from '../../../utils/logger'
import { assembleTurnForSend } from '../../../turns/turn-context'
import { readRendererTurnOverrides, sanitizeTurnOverrides } from '../../../turns/renderer-overrides'
import type { TurnOverrides } from '../../../turns/turn-assembly'
import {
  codexBridgeManager,
  forkCodexThread,
  fetchCodexModels,
  fetchCodexAccountUsage,
  fetchCodexRateLimits,
  fetchCodexSkills,
  fetchCodexHooks,
} from '../../../codex/codex-bridge'
import { loadSession as loadCodexSession } from '../../../codex/codex-session-reader'
import { loadSession as loadClaudeSession } from '../../../sessions/session-reader'
import { streamBridgeManager } from '../../../pty/stream-bridge'
import { dispatchEngineTurn, genericCliBridgeManager, deepSeekBridgeManager } from '../../../engines/dispatch'
import {
  engineAvailability,
  engineCapabilities,
  getSelectedEngineId,
} from '../../../engines/registry'
import { getPref, getRawPref } from '../../../config/config-manager'
import { activeApiKeyEntry } from '../../../config/api-key-pool'
import { getActiveSessionId, noteActiveSession } from '../../../active-session'
import {
  safePath,
  getAllowedFsRoots,
  validateFlags,
  validateModelName,
  isValidSessionId,
} from '../../../utils/validate'
import { clearAttentionForBridge, resolveAttention } from '../../../clawd-attention'
import { dreamNoteTurnCancelled } from '../../../memory/dream-runtime'
import { clearTaskPlan, findTaskBySessionId, getTask, linkTaskSession } from '../../../tasks/task-store'
import { resolveTaskAgentForTask } from '../../../org/task-agent-runtime'
import {
  resolveTaskChatTask,
  taskChatAgentPrefix,
  taskChatLinkForSession,
  taskChatLinkTarget,
  taskChatResultCompleted,
  taskChatResultSessionId,
  taskChatTurnOverrides,
  type TaskChatLinkTarget,
} from '../../../turns/task-chat'
import { markBridgeAborted, sessionForBridge } from './bridge-state'
import { codexProbeEnv, resolveCodexProbeCwd } from './bridge-wiring'
import { runInternalTurn } from './internal-turns'
import {
  clearPetPendingForBridge,
  clearPetPendingRequest,
  notePetBridgeTurn,
  petBridgeRunning,
  petPendingForSession,
  petRunningBridges,
  rememberPetPendingRequest,
  type PetPendingKind,
} from './pet-pending'
import { safeHandle } from '../safe-handle'
import type { SendFn } from '../types'
import { addClaudePermissionRule } from '../../../permissions/allow-rule'
import { readCLISettings, writeCLISettings } from '../../../config/cli-settings-manager'

const log = createLogger('ipc:cli')

// ----------------------------------------
// CLI handlers — CodexBridge (primary) + legacy StreamBridge (fallback)
// ----------------------------------------

/**
 * Stop the turn running on `sessionId`, with the same cleanup the renderer's
 * stop button gets. Exported because the stop gesture also lives outside the
 * renderer now (the pet's radial STOP petal); aborting a bridge directly would
 * skip the attention bookkeeping and let a stopped turn surface as a failure.
 * Returns false when nothing is live, so callers can report "nothing to stop".
 */
export function abortCliTurn(sessionId: string): boolean {
  if (typeof sessionId !== 'string' || !sessionId) return false
  // A stopped turn is not a failed one, and its pending approvals are moot.
  markBridgeAborted(sessionId)
  // A stopped turn leaves no "in progress" plan behind. The bridge may never
  // report a result (a dead app-server), so the drop happens here as well as
  // in the result/exit listeners.
  try { clearTaskPlan(sessionForBridge(sessionId) ?? sessionId) } catch { /* store best-effort */ }
  clearAttentionForBridge(sessionId)
  // Nothing may replay a request from a turn the user just stopped.
  clearPetPendingForBridge(sessionId)
  notePetBridgeTurn(sessionId, false)
  // Release the dream pass's "turn in flight" gate even if the bridge never
  // reports an exit; a stopped turn is not consolidated.
  dreamNoteTurnCancelled(sessionId)
  // Try CodexBridge first, then legacy
  const codexBridge = codexBridgeManager.get(sessionId)
  if (codexBridge) {
    codexBridgeManager.abort(sessionId)
    return true
  }
  const streamBridge = streamBridgeManager.get(sessionId)
  if (streamBridge) {
    streamBridgeManager.abort(sessionId)
    return true
  }
  if (genericCliBridgeManager.get(sessionId)) {
    genericCliBridgeManager.abort(sessionId)
    return true
  }
  if (deepSeekBridgeManager.get(sessionId)) {
    deepSeekBridgeManager.abort(sessionId)
    return true
  }
  return false
}

// ── Pet chat panel bridge (Contract AD) ─────────────────────────────────────
//
// The pet menu's chat panel is not a second chat engine. It invokes the same
// `registerCodexSendMessage` / `registerLegacySendMessage` pair the renderer's
// `cli:sendMessage` handler uses, with the same `send` sink, so a turn started
// in the panel is a normal user-facing turn: it reuses a live bridge for the
// active thread, persists to the same Codex rollout, and the renderer receives
// every event it already subscribes to. This layer only decides *which*
// bridge the panel follows and forwards a narrow event set to its window.
//
// The forwarded set is deliberately smaller than the renderer's ~35 channels:
// text, turn boundaries, one-line tools with their results, read-only file
// patches, errors, results, the three answer requests (permission, question,
// plan) the panel draws itself, the two server-side resolution notices that
// retire those cards, and process exit (so a dead app-server cannot leave the
// panel's composer stuck in "running"). Everything else — tool cards beyond the
// result preview, the terminal — stays in AIPA. The panel answers through the
// renderer's own three `cli:respond*` handlers; this set carries events only,
// never an answer path.
const PET_CHAT_CHANNELS = new Set([
  'cli:assistantText',
  'cli:messageStart',
  'cli:messageEnd',
  'cli:toolUse',
  'cli:toolResult',
  'cli:patchUpdated',
  'cli:turnDiffUpdated',
  // The live plan checklist above the composer. It is rendered from this event
  // only; the persisted task snapshot is a separate surface, not a second
  // source this panel reads.
  'cli:planUpdated',
  'cli:turnError',
  // The equipped model was rejected and the turn continued on the engine
  // default. The panel says so once instead of showing a dead turn.
  'cli:modelFallback',
  'cli:result',
  'cli:permissionRequest',
  'cli:elicitation',
  'cli:planApprovalRequest',
  'cli:serverRequestResolved',
  'cli:serverRequestTimedOut',
  'cli:processExit',
])

/** The three event channels that ask the user for an answer. */
function petPendingKindForChannel(channel: string): PetPendingKind | null {
  if (channel === 'cli:permissionRequest') return 'permission'
  if (channel === 'cli:elicitation') return 'elicitation'
  if (channel === 'cli:planApprovalRequest') return 'plan'
  return null
}

interface PetChatState {
  /** Codex thread id (or legacy Claude session id) the panel is showing. */
  threadId: string | null
  /** Bridge whose events the panel is currently following, when one is live. */
  bridgeId: string | null
  /** A prompt is in flight; one turn at a time from this panel. */
  sending: boolean
  /** Stop was pressed before the send resolved; abort once the id is known. */
  cancelRequested: boolean
  /** A result arrived for the current turn (processExit must not double-report). */
  sawResult: boolean
  /**
   * The task link waiting for this turn's successful result. Set at send time
   * and consumed by `forwardPetChatEvent` when `cli:result` reports the engine
   * thread id, so a task never records a bridge id that dies with the turn.
   */
  pendingTaskLink: TaskChatLinkTarget | null
}

interface PetChatEntry {
  wc: WebContents
  state: PetChatState
}

const petChatPanels = new Map<number, PetChatEntry>()

/**
 * Consume the panel's pending task link on a terminal result. Only a completed
 * turn becomes the task's conversation; the id recorded is the engine's thread
 * id, falling back to the bridge id only for engines that expose no thread id.
 */
function completePetChatTaskLink(
  state: PetChatState,
  record: Record<string, unknown>,
  bridgeSessionId: string,
): void {
  const pending = state.pendingTaskLink
  if (!pending) return
  state.pendingTaskLink = null
  if (!taskChatResultCompleted(record)) return
  const sessionId = taskChatResultSessionId(record, bridgeSessionId)
  if (!sessionId || !isValidSessionId(sessionId)) return
  const link = taskChatLinkForSession(pending, sessionId)
  if (!link) return
  try {
    const result = linkTaskSession(link.taskId, link.input)
    if (!result.ok) {
      log.warn(`pet-chat:send could not link session ${sessionId} to task ${link.taskId}:`, result.error)
    }
  } catch (err) {
    log.warn('pet-chat:send task session link failed:', String(err))
  }
}

/** Only the sandboxed pet menu may use the narrow chat bridge. */
function isPetMenuSender(sender: WebContents | undefined): sender is WebContents {
  try {
    // The chat panel runs in its own surface window now, not only inside the
    // ring, so the gate admits both pages by name instead of the surface page
    // carrying a fake menu fragment to sneak past it.
    if (!sender || sender.isDestroyed()) return false
    const url = sender.getURL()
    return url.includes('/pet-menu.html') || url.includes('/pet-surface.html')
  } catch {
    return false
  }
}

function petChatEntryFor(event: { sender: WebContents }): PetChatEntry | null {
  if (!isPetMenuSender(event.sender)) return null
  const existing = petChatPanels.get(event.sender.id)
  if (existing) return existing
  const entry: PetChatEntry = {
    wc: event.sender,
    state: {
      threadId: null,
      bridgeId: null,
      sending: false,
      cancelRequested: false,
      sawResult: false,
      pendingTaskLink: null,
    },
  }
  petChatPanels.set(event.sender.id, entry)
  event.sender.once('destroyed', () => petChatPanels.delete(event.sender.id))
  return entry
}

interface PetChatKey {
  key: string
  /** The key's own endpoint (relay/proxy), empty for the official host. */
  baseUrl: string
}

/**
 * The key the renderer's next turn would use, read from the same preference
 * pool (`getActiveKeyEntry`): the named active entry when it is enabled and not
 * exhausted, otherwise the first usable one, then the single-key fallback.
 *
 * This is the one piece of renderer state the panel must share to be on the
 * *same* engine path: a pool key with a relay base URL is what makes a turn
 * work at all for those users, and the main process is where the env has to be
 * assembled. The key never leaves main; only the turn's child process sees it.
 */
function petChatKey(): PetChatKey {
  // Shared with every other turn path, so the panel cannot resolve a different
  // pool entry (or a different relay URL) than the renderer and quick command.
  return activeApiKeyEntry()
}

/** The renderer's send `env`: both key names, and both base-URL names. */
function petChatEnv(key: PetChatKey): Record<string, string> {
  const env: Record<string, string> = {}
  if (!key.key) return env
  env.OPENAI_API_KEY = key.key
  env.ANTHROPIC_API_KEY = key.key
  if (key.baseUrl) {
    env.ANTHROPIC_BASE_URL = key.baseUrl
    env.OPENAI_BASE_URL = key.baseUrl
  }
  return env
}

/**
 * The engine the panel's next turn would run on. Mirrors the dispatcher: the
 * persisted selection is authoritative and an unavailable one is reported,
 * never swapped for Codex.
 */
function petChatEngineStatus(): {
  available: boolean
  kind: 'codex' | 'claude' | 'gemini' | 'qwen' | 'deepseek' | 'none'
  reason?: string
  capabilities?: ReturnType<typeof engineCapabilities>
  notice?: string
} {
  try {
    const id = getSelectedEngineId()
    const status = engineAvailability(id)
    if (!status.available) {
      return { available: false, kind: 'none', reason: status.reason }
    }
    return {
      available: true,
      kind: id,
      capabilities: status.capabilities,
      ...(status.degradedNotice ? { notice: status.degradedNotice } : {}),
    }
  } catch {
    return { available: false, kind: 'none', reason: 'probe_failed' }
  }
}

/**
 * Fan one cli event out to any open chat panel that follows its bridge.
 *
 * Called from the main process's `send` wrapper after the renderer has been
 * served, so the renderer's stream is never delayed or suppressed by a panel.
 * Errors are contained: a closing panel must not break the renderer's chat.
 */
export function forwardPetChatEvent(channel: string, args: unknown[]): void {
  if (!PET_CHAT_CHANNELS.has(channel)) return
  const data = args[0]
  if (!data || typeof data !== 'object') return
  const record = data as Record<string, unknown>
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId : ''
  if (!sessionId) return

  // Keep the request so a menu that closes here can replay its card; retire it
  // the moment the engine, an answer or the turn's end says it is gone. This
  // runs even with no panel open: the user may have closed the menu before the
  // engine asked, and the turn is still blocked.
  const pendingKind = petPendingKindForChannel(channel)
  if (pendingKind) {
    rememberPetPendingRequest(pendingKind, record, sessionForBridge(sessionId))
  } else if (channel === 'cli:serverRequestResolved' || channel === 'cli:serverRequestTimedOut') {
    if (record.requestId != null) clearPetPendingRequest(sessionId, String(record.requestId))
  } else if (channel === 'cli:result' || channel === 'cli:processExit') {
    clearPetPendingForBridge(sessionId)
    notePetBridgeTurn(sessionId, false)
  } else if (channel === 'cli:turnError') {
    // A retrying error is Codex reconnecting; the turn is still in flight.
    if (record.willRetry !== true) {
      clearPetPendingForBridge(sessionId)
      notePetBridgeTurn(sessionId, false)
    }
  } else if (
    channel === 'cli:messageStart' ||
    channel === 'cli:assistantText' ||
    channel === 'cli:toolUse' ||
    channel === 'cli:toolResult'
  ) {
    notePetBridgeTurn(sessionId, true)
  }

  for (const entry of petChatPanels.values()) {
    const { wc, state } = entry
    if (wc.isDestroyed()) {
      petChatPanels.delete(wc.id)
      continue
    }
    // Only the bridge the panel is following. A renderer turn on the same
    // thread has a different bridge id and is intentionally not mirrored:
    // the panel would show an answer without its prompt. It is still on disk,
    // so reopening the panel loads it from the same session history.
    if (!state.bridgeId || state.bridgeId !== sessionId) continue
    try {
      wc.send('pet-chat:event', { event: channel.slice(4), data })
    } catch {
      // The window went away between the guard and the send.
    }
    if (channel === 'cli:result') {
      state.sawResult = true
      const thread = record.codexThreadId ?? record.threadId ?? record.claudeSessionId
      if (typeof thread === 'string' && thread) state.threadId = thread
      completePetChatTaskLink(state, record, sessionId)
    }
    if (channel === 'cli:processExit') {
      // No process remains to abort or resume on this bridge; keep the thread
      // id so a later reopen can still load the conversation. A turn that
      // exited without a result never becomes a task conversation.
      state.pendingTaskLink = null
      state.bridgeId = null
    }
  }
}

export function registerCliHandlers(send: SendFn): void {
  ipcMain.handle('cli:sendMessage', async (_e, args) => {
    // Validate and sanitize renderer-supplied flags, model, cwd and resume id
    // (defence-in-depth). `cwd` becomes the CLI's working directory and
    // `sessionId` becomes its `--resume` argument, so neither may pass through
    // raw. Validation used to throw out of the handler, which reaches the
    // renderer as a raw "Error invoking remote method" rejection.
    try {
      if (args.flags) args.flags = validateFlags(args.flags)
      if (args.model) validateModelName(args.model)
      if (args.cwd) {
        args.cwd = safePath(
          args.cwd,
          getAllowedFsRoots(getPref('workingDir') as string | undefined),
        )
      }
      if (args.sessionId && !isValidSessionId(args.sessionId)) {
        return { success: false, error: 'Invalid session id' }
      }
    } catch (err) {
      log.warn('cli:sendMessage rejected:', String(err))
      return { success: false, error: String(err) }
    }

    // Engine selection is the persisted preference, never inferred from the
    // key env the renderer happens to send. `dispatchEngineTurn` refuses an
    // unavailable selection instead of falling back to Codex.
    const sink = (channel: string, data: Record<string, unknown>) => send(channel, data)
    // The renderer's assembled system prefix travels separately so the
    // DeepSeek adapter can send it as a system message rather than as prose.
    const systemPrefix = typeof args.systemPrefix === 'string' ? args.systemPrefix : ''
    return dispatchEngineTurn(args, sink, { systemPrefix })
  })

  // Background work (memory extraction, away summary) runs a real CLI turn but
  // owns no conversation. The caller gets the final text from this invoke, so
  // it never has to scrape the chat store for output that was never its own —
  // and the turn's events never reach the renderer at all.
  ipcMain.handle('cli:runInternal', async (_e, args: Record<string, unknown> | undefined) => {
    try {
      if (!args || typeof args.prompt !== 'string' || !args.prompt.trim()) {
        return { success: false, error: 'Missing prompt' }
      }
      const safeArgs = { ...args }
      // This channel is reachable from the renderer. Only the plugin handler
      // may name a conversation to resume, and only after the origin ledger
      // proved the plugin owns it; a renderer caller gets a new private turn.
      delete safeArgs.resumeSessionId
      delete safeArgs.sessionId
      if (typeof safeArgs.cwd === 'string' && safeArgs.cwd) {
        safeArgs.cwd = safePath(
          safeArgs.cwd,
          getAllowedFsRoots(getPref('workingDir') as string | undefined),
        )
      }
      if (typeof safeArgs.model === 'string' && safeArgs.model) {
        validateModelName(safeArgs.model)
      }
      return await runInternalTurn(safeArgs)
    } catch (err) {
      log.warn('cli:runInternal rejected:', String(err))
      return { success: false, error: String(err) }
    }
  })

  ipcMain.handle('cli:abort', (_e, sessionId) => {
    abortCliTurn(sessionId)
  })

  ipcMain.handle('cli:respondPermission', (_e, payload) => {
    const args = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
    const rawRequestId = args.requestId
    const requestId = typeof rawRequestId === 'string'
      ? rawRequestId
      : typeof rawRequestId === 'number' && Number.isFinite(rawRequestId)
        ? String(rawRequestId)
        : ''
    const allowed = args.allowed === true
    const always = args.always === true
    const toolName = typeof args.toolName === 'string' ? args.toolName : ''
    const toolInput = args.toolInput && typeof args.toolInput === 'object' && !Array.isArray(args.toolInput)
      ? args.toolInput as Record<string, unknown>
      : {}
    if (!sessionId || !requestId) {
      return { ok: false, reason: 'invalid', error: 'Missing sessionId or requestId' }
    }
    // One answered request clears one queued approval (others may remain).
    resolveAttention({ kind: 'approval', bridgeId: sessionId, requestId })
    // An answer from the renderer or the panel means the menu has nothing left
    // to replay.
    clearPetPendingRequest(sessionId, requestId)
    const codexBridge = codexBridgeManager.get(sessionId)
    if (codexBridge) {
      const delivered = codexBridge.respondApproval(requestId, allowed, { always })
      return delivered ? { ok: true } : { ok: false, reason: 'not_found' }
    }
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) {
      const delivered = bridge.respondPermission(requestId, allowed, toolInput)
      if (!delivered) return { ok: false, reason: 'not_found' }
      // Claude Code gets a standing rule in ~/.claude/settings.json
      // permissions.allow/deny on "Always allow/deny"; the current request is
      // answered as usual.
      let rule: string | null = null
      if (always && toolName) {
        rule = addClaudePermissionRule(allowed ? 'allow' : 'deny', toolName, toolInput)
      }
      return { ok: true, ...(rule ? { rule } : {}) }
    }
    return { ok: false, reason: 'no_bridge' }
  })

  // Write one Claude Code permission rule without answering a live request.
  // Used by the renderer's standalone rule writer (and as the single rule
  // writer for any surface that has no approval request to answer).
  ipcMain.handle('cli:writePermissionRule', (_e, payload) => {
    const args = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const type = args.type === 'deny' ? 'deny' : args.type === 'allow' ? 'allow' : null
    const toolName = typeof args.toolName === 'string' ? args.toolName : ''
    const toolInput = args.toolInput && typeof args.toolInput === 'object' && !Array.isArray(args.toolInput)
      ? args.toolInput as Record<string, unknown>
      : {}
    if (!type) return { ok: false, error: 'Invalid rule type' }
    const explicitRule = typeof args.rule === 'string' ? args.rule.trim() : ''
    if (explicitRule) {
      if (explicitRule.length > 400 || /[\u0000-\u001F\u007F]/.test(explicitRule)) {
        return { ok: false, error: 'Invalid rule' }
      }
      try {
        const settings = readCLISettings()
        const perms = (settings.permissions && typeof settings.permissions === 'object' && !Array.isArray(settings.permissions)
          ? settings.permissions
          : {}) as Record<string, unknown>
        const list = Array.isArray(perms[type])
          ? (perms[type] as unknown[]).filter((r): r is string => typeof r === 'string')
          : []
        if (!list.includes(explicitRule)) {
          writeCLISettings({ permissions: { ...perms, [type]: [...list, explicitRule].slice(-200) } })
        }
        return { ok: true, rule: explicitRule }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    }
    if (!toolName.trim()) return { ok: false, error: 'Missing toolName' }
    const rule = addClaudePermissionRule(type, toolName, toolInput)
    return rule ? { ok: true, rule } : { ok: false, error: 'Invalid rule' }
  })

  ipcMain.handle('cli:endSession', (_e, sessionId) => {
    markBridgeAborted(sessionId)
    // Closing the conversation ends whatever turn it was running; its plan
    // must not outlive the turn as an "in progress" claim.
    try { clearTaskPlan(sessionForBridge(sessionId) ?? sessionId) } catch { /* store best-effort */ }
    clearAttentionForBridge(sessionId)
    clearPetPendingForBridge(sessionId)
    const codexBridge = codexBridgeManager.get(sessionId)
    if (codexBridge) {
      codexBridge.endSession()
      return
    }
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) bridge.endSession()
    genericCliBridgeManager.get(sessionId)?.endSession()
    deepSeekBridgeManager.get(sessionId)?.endSession()
  })

  // Codex-specific: steer an in-progress turn.
  //
  // The rejection has to reach the renderer: the guidance row it just wrote is
  // the only place the user learns the steer did not land, and a swallowed
  // error would leave that row claiming delivery. The handler therefore
  // resolves with a result instead of fire-and-forget.
  ipcMain.handle('cli:steerTurn', async (_e, args: { sessionId?: unknown; prompt?: unknown; expectedTurnId?: unknown } | undefined) => {
    const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : ''
    const prompt = typeof args?.prompt === 'string' ? args.prompt : ''
    if (!sessionId || !prompt.trim()) {
      return { success: false, error: 'Missing sessionId or prompt' }
    }
    const codexBridge = codexBridgeManager.get(sessionId)
    if (!codexBridge) {
      return { success: false, error: 'No active codex bridge' }
    }
    try {
      const turnId = await codexBridge.steerTurn(
        prompt,
        typeof args?.expectedTurnId === 'string' && args.expectedTurnId ? args.expectedTurnId : undefined,
      )
      return { success: true, turnId }
    } catch (err) {
      log.warn('steerTurn error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  // Codex-specific: branch a conversation from an earlier user message.
  //
  // Validates like `cli:steerTurn` and resolves with a result instead of
  // throwing: the engine's own refusal text (`-32600`, verbatim) is what the
  // renderer shows, and a rejected IPC call would reach it as an opaque
  // "Error invoking remote method" instead.
  //
  // `sessionId` is the Codex thread id (the id `session:list`/`session:load`
  // use), not a bridge id. `forkCodexThread` always uses a throwaway
  // app-server: `thread/fork` emits `thread/started`, which would retarget a
  // live bridge at the new branch. Detaching also means this can never resume
  // or join another conversation's bridge.
  ipcMain.handle('cli:forkThread', async (_e, args: { sessionId?: unknown; beforeTurnId?: unknown } | undefined) => {
    const threadId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
    if (!threadId) {
      return { success: false, error: 'Missing sessionId' }
    }
    const beforeTurnId = typeof args?.beforeTurnId === 'string' && args.beforeTurnId.trim()
      ? args.beforeTurnId.trim()
      : undefined
    try {
      const fork = await forkCodexThread(threadId, beforeTurnId)
      // `turnCount` is how much history the branch kept. The renderer opens an
      // empty branch (0 turns — branching before the first message) directly,
      // because there is no transcript for `session:load` to read.
      return { success: true, threadId: fork.threadId, turnCount: fork.turnCount }
    } catch (err) {
      log.warn('forkThread error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  // ── Engine routing ──────────────────────────────────
  // The persisted selection is authoritative. The renderer gets the selected
  // id, whether it can run, the capability matrix and a one-line degradation
  // notice — never a credential. An unavailable selection reports `none` so a
  // Codex-only picker does not probe an engine that cannot run.
  safeHandle('engine:getActive', () => {
    try {
      const id = getSelectedEngineId()
      const status = engineAvailability(id)
      return {
        kind: status.available ? id : 'none' as const,
        selected: id,
        available: status.available,
        source: id === 'claude' ? 'legacy' as const : undefined,
        ...(status.available ? {} : { reason: status.reason }),
        installHint: status.installHint,
        hasKey: status.hasKey,
        capabilities: status.capabilities,
        degradedNotice: status.degradedNotice,
      }
    } catch (err) {
      log.warn('engine:getActive error:', String(err))
      return { kind: 'none' as const, selected: 'codex', available: false, reason: 'probe_failed' }
    }
  })

  // ── Codex read-only protocol probes ─────────────────
  // These back Settings/model pickers with Codex's real data instead of
  // app-side synthetic numbers. Each uses a live user-facing bridge when one
  // exists, otherwise a short-lived probe; failures are returned, never thrown.
  safeHandle('codex:modelList', async (_e, args?: { sessionId?: string; cwd?: string; force?: boolean }) => {
    try {
      const bridge = typeof args?.sessionId === 'string'
        ? codexBridgeManager.get(args.sessionId)
        : codexBridgeManager.firstLive()
      const models = bridge
        ? await bridge.listModels({ force: args?.force === true })
        : await fetchCodexModels({
            cwd: resolveCodexProbeCwd(args?.cwd),
            env: codexProbeEnv(),
            force: args?.force === true,
          })
      return { success: true, models }
    } catch (err) {
      log.warn('codex:modelList error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  safeHandle('codex:accountUsage', async (_e, args?: { sessionId?: string; force?: boolean }) => {
    try {
      const bridge = typeof args?.sessionId === 'string'
        ? codexBridgeManager.get(args.sessionId)
        : codexBridgeManager.firstLive()
      const usage = bridge
        ? await bridge.readAccountUsage({ force: args?.force === true })
        : await fetchCodexAccountUsage({ env: codexProbeEnv(), force: args?.force === true })
      return { success: true, usage }
    } catch (err) {
      log.warn('codex:accountUsage error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  safeHandle('codex:rateLimits', async (_e, args?: { sessionId?: string; force?: boolean }) => {
    try {
      const bridge = typeof args?.sessionId === 'string'
        ? codexBridgeManager.get(args.sessionId)
        : codexBridgeManager.firstLive()
      const rateLimits = bridge
        ? await bridge.readRateLimits({ force: args?.force === true })
        : await fetchCodexRateLimits({ env: codexProbeEnv(), force: args?.force === true })
      return { success: true, rateLimits }
    } catch (err) {
      log.warn('codex:rateLimits error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  safeHandle('codex:skillsList', async (_e, args?: { sessionId?: string; cwd?: string; force?: boolean }) => {
    try {
      const cwd = resolveCodexProbeCwd(args?.cwd)
      const bridge = typeof args?.sessionId === 'string'
        ? codexBridgeManager.get(args.sessionId)
        : codexBridgeManager.firstLive()
      const skills = bridge
        ? await bridge.listSkills({ cwd, force: args?.force === true })
        : await fetchCodexSkills({ cwd, env: codexProbeEnv(), force: args?.force === true })
      return { success: true, skills }
    } catch (err) {
      log.warn('codex:skillsList error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  // Configured Codex hooks (read-only). `cwds` is validated against the same
  // roots as every `fs:*` path and capped; nothing here can trust or enable a
  // hook — the protocol has no trust request. Failures resolve as a result,
  // never throw across IPC.
  safeHandle('hooks:list', async (_e, args?: { cwds?: unknown } | undefined) => {
    try {
      const workingDir = getPref('workingDir') as string | undefined
      let cwds: string[] | undefined
      if (args?.cwds !== undefined) {
        if (!Array.isArray(args.cwds) || args.cwds.some(cwd => typeof cwd !== 'string')) {
          return { success: false, error: 'Invalid cwds' }
        }
        cwds = (args.cwds as string[]).slice(0, 8)
          .map(cwd => safePath(cwd, getAllowedFsRoots(workingDir)))
      }
      // Settings must answer before the first turn; a detached app-server is
      // the only way to list hooks when no conversation is open.
      const fallbackCwd = resolveCodexProbeCwd(undefined)
      const data = await fetchCodexHooks({
        cwds: cwds && cwds.length > 0 ? cwds : [fallbackCwd],
        cwd: fallbackCwd,
        env: codexProbeEnv(),
      })
      return { success: true, data }
    } catch (err) {
      log.warn('hooks:list error:', String(err))
      return { success: false, error: String(err) }
    }
  })

  // Legacy handlers (kept for backward compat during migration)
  ipcMain.handle('cli:respondHookCallback', (_e, { sessionId, requestId, response }: { sessionId: string; requestId: string; response: Record<string, unknown> }) => {
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) bridge.respondHookCallback(requestId, response)
  })

  ipcMain.handle('cli:respondElicitation', (_e, payload) => {
    const args = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
    const rawRequestId = args.requestId
    const requestId = typeof rawRequestId === 'string'
      ? rawRequestId
      : typeof rawRequestId === 'number' && Number.isFinite(rawRequestId)
        ? String(rawRequestId)
        : ''
    const result = args.result && typeof args.result === 'object' && !Array.isArray(args.result)
      ? args.result as Record<string, unknown>
      : {}
    if (!sessionId || !requestId) {
      return { ok: false, reason: 'invalid', error: 'Missing sessionId or requestId' }
    }
    resolveAttention({ kind: 'clarification', bridgeId: sessionId, requestId })
    clearPetPendingRequest(sessionId, String(requestId))
    // Codex routes both `item/tool/requestUserInput` and
    // `mcpServer/elicitation/request` through the same card/answer channel.
    const codexBridge = codexBridgeManager.get(sessionId)
    if (codexBridge) {
      const delivered = codexBridge.respondElicitation(requestId, result)
      return delivered ? { ok: true } : { ok: false, reason: 'not_found' }
    }
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) {
      const delivered = bridge.respondElicitation(requestId, result)
      return delivered ? { ok: true } : { ok: false, reason: 'not_found' }
    }
    return { ok: false, reason: 'no_bridge' }
  })

  // Plan approval is a legacy Claude `plan_approval_request` frame. Codex
  // app-server has no plan-approval server request (its plan is a notification,
  // `turn/plan/updated` / `item/plan/delta`), so there is no Codex path to call.
  ipcMain.handle('cli:respondPlanApproval', (_e, payload) => {
    const args = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
    const rawRequestId = args.requestId
    const requestId = typeof rawRequestId === 'string'
      ? rawRequestId
      : typeof rawRequestId === 'number' && Number.isFinite(rawRequestId)
        ? String(rawRequestId)
        : ''
    const approved = args.approved === true
    const feedback = typeof args.feedback === 'string' ? args.feedback : undefined
    if (!sessionId || !requestId) {
      return { ok: false, reason: 'invalid', error: 'Missing sessionId or requestId' }
    }
    resolveAttention({ kind: 'approval', bridgeId: sessionId, requestId })
    clearPetPendingRequest(sessionId, String(requestId))
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) {
      const delivered = bridge.respondPlanApproval(requestId, approved, feedback)
      return delivered ? { ok: true } : { ok: false, reason: 'not_found' }
    }
    const codexBridge = codexBridgeManager.get(sessionId)
    if (codexBridge) return { ok: false, reason: 'unsupported' }
    return { ok: false, reason: 'no_bridge' }
  })

  ipcMain.handle('cli:cancelRequest', (_e, { sessionId, requestId }: { sessionId: string; requestId: string }) => {
    // The request is being abandoned, so it must not come back on reopen.
    clearPetPendingRequest(sessionId, String(requestId))
    const codexBridge = codexBridgeManager.get(sessionId)
    if (codexBridge) {
      codexBridge.interruptTurn().catch(() => {})
      return
    }
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) bridge.cancelRequest(requestId)
  })

  ipcMain.handle('cli:updateEnv', (_e, { sessionId, vars }: { sessionId: string; vars: Record<string, string> }) => {
    const bridge = streamBridgeManager.get(sessionId)
    if (bridge) bridge.updateEnv(vars)
  })

  // ── Pet chat panel (Contract AD) ──────────────────────────────────────────
  // Three narrow calls and one push. `history` is a read of the same session
  // files `session:load` reads; `send` and `abort` are the only mutating paths
  // and both go through the renderer's own send/abort code.

  ipcMain.handle('pet-chat:history', (event, payload: unknown) => {
    const entry = petChatEntryFor(event)
    if (!entry) {
      return { ok: false, reason: 'forbidden', sessionId: null, messages: [], engine: petChatEngineStatus(), pending: null, running: false }
    }
    const state = entry.state
    // A reveal directive may name exactly one conversation to load in place.
    // Only the same safe session-id shape the session store accepts is honoured;
    // anything else falls back to the active pointer as before.
    const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const requested = typeof record.sessionId === 'string' ? record.sessionId.trim() : ''
    const wanted = requested && requested.length <= 300 && isValidSessionId(requested) ? requested : null
    if (wanted) noteActiveSession(wanted)
    let sessionId = wanted ?? getActiveSessionId()
    if (!sessionId || !isValidSessionId(sessionId)) sessionId = null
    state.threadId = sessionId
    state.bridgeId = null
    // A live bridge for the followed thread is adopted so the panel can stream
    // the rest of an in-flight turn and can stop it. If the turn is the
    // renderer's, the panel still reads the same conversation; the prompt is in
    // the persisted history.
    if (sessionId) {
      const live = codexBridgeManager.findByThreadId(sessionId)
      if (live) state.bridgeId = live.bridgeId
      // Non-Codex bridges map thread → bridge in bridge-state once a resumed
      // turn starts; adopt a running one so a reopened panel can still stream
      // and stop the turn it was opened on.
      if (!state.bridgeId) {
        for (const bridgeId of petRunningBridges()) {
          if (bridgeId.startsWith('internal-')) continue
          if (sessionForBridge(bridgeId) === sessionId) {
            state.bridgeId = bridgeId
            break
          }
        }
      }
    }
    let messages: unknown[] = []
    if (sessionId) {
      try {
        messages = loadCodexSession(sessionId)
        if (!messages.length) messages = loadClaudeSession(sessionId)
      } catch (err) {
        log.warn('pet-chat:history error:', String(err))
        messages = []
      }
    }
    // The menu may have closed while the engine was waiting. Replay the last
    // request for this conversation so the card is answerable again; `stale`
    // says, honestly, when it must not be.
    const pending = petPendingForSession(sessionId, state.bridgeId)
    // A cached request whose bridge is no longer registered cannot be answered:
    // the engine process that was waiting for it is gone. Say so rather than
    // drawing live controls that would write into nothing.
    if (pending && !pending.stale) {
      const pendingBridge = typeof pending.payload.sessionId === 'string' ? pending.payload.sessionId : ''
      if (pendingBridge && !codexBridgeManager.get(pendingBridge) && !streamBridgeManager.get(pendingBridge)) {
        pending.stale = true
      }
    }
    // A turn in flight without a pending request still has to reopen as
    // running: otherwise the reopened panel hides Stop and allows a second
    // send on the same thread.
    const running = petBridgeRunning(state.bridgeId)
    return { ok: true, sessionId, messages, engine: petChatEngineStatus(), pending, running }
  })

  ipcMain.handle('pet-chat:send', async (event, payload: unknown) => {
    const entry = petChatEntryFor(event)
    if (!entry) return { success: false, error: 'forbidden' }
    const state = entry.state
    const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
    if (!prompt) return { success: false, error: 'empty' }
    if (state.sending) return { success: false, error: 'busy' }
    // A new send owns the task link slot; a stale one from an abandoned turn
    // must never attach an unrelated session.
    state.pendingTaskLink = null
    // A task dispatch names the folder its fresh conversation runs in. It is
    // only honoured on the turn that starts the thread; later turns read the
    // recorded folder. `safePath` below is still the gate.
    const requestedCwd = typeof record.cwd === 'string' ? record.cwd.trim() : ''

    // "新会话": the panel clears locally; the fresh thread is created by this
    // send, exactly like the renderer's new-conversation path.
    if (record.newConversation === true) {
      state.threadId = null
      state.bridgeId = null
    }

    // The panel runs exactly the engine selected in Settings, like every other
    // surface. The env below still carries the pool credential for Codex and
    // Claude; the other adapters use their own pref keys.
    const engineId = getSelectedEngineId()
    const availability = engineAvailability(engineId)
    if (!availability.available) {
      return { success: false, error: `engine_unavailable: ${engineId} (${availability.reason})` }
    }
    const env = petChatEnv(petChatKey())

    // A task conversation from the pet: the start directive names the task,
    // and later turns find the same task through the conversation's linked
    // session. Ordinary chats resolve nothing and keep the pre-existing
    // envelope below unchanged.
    const task = resolveTaskChatTask({
      requestedTaskId: record.taskId,
      sessionId: state.threadId,
      getTaskById: id => getTask(id),
      findTaskBySessionId,
    })
    const taskAgent = task ? resolveTaskAgentForTask(task) : null

    // A task conversation runs in its task folder, not whichever folder the
    // active chat tab or the global preference names. Validate the folder once
    // here so the turn envelope (`<system_context>` + memory) and the engine
    // spawn describe the same directory. A folder the gate refuses stays a
    // fallback to the recorded/global resolution below; a fresh task send still
    // fails on `safePath(task.directory)` exactly as before.
    const allowedRoots = getAllowedFsRoots(getPref('workingDir') as string | undefined)
    let taskCwd = ''
    if (task && typeof task.directory === 'string' && task.directory.trim()) {
      try {
        taskCwd = safePath(task.directory, allowedRoots)
      } catch {
        taskCwd = ''
      }
    }

    // The per-conversation persona/model/effort the chat renderer would use:
    // its localStorage records, plus any explicit payload (kept for harness
    // callers that cannot share the renderer's storage). A new conversation
    // inherits the renderer's "default for new conversations" persona, exactly
    // like `newConversation` in the renderer — except a task conversation,
    // which the department agent plays instead.
    const storedOverrides = await readRendererTurnOverrides(event.sender, state.threadId)
    const payloadOverrides = sanitizeTurnOverrides(record)
    const overrides: TurnOverrides = taskChatTurnOverrides({
      agent: taskAgent,
      overrides: { ...storedOverrides, ...payloadOverrides },
      selectedEngineId: engineId,
      equippedModel: String(getPref('model') ?? ''),
    })
    if (!state.threadId && !overrides.personaId && !taskAgent) {
      const activePersonaId = getRawPref('activePersonaId')
      if (typeof activePersonaId === 'string' && activePersonaId.trim()) {
        overrides.personaId = activePersonaId.trim()
      }
    }

    // Same envelope as a renderer send for this conversation: persona prefix,
    // memory block, recorded folder, and the resolved model/effort. A task
    // conversation adds the resolved department agent prefix + desk context.
    let assembly: Awaited<ReturnType<typeof assembleTurnForSend>>
    try {
      const agentPrefix = taskChatAgentPrefix(taskAgent)
      assembly = await assembleTurnForSend({
        prompt,
        sessionId: state.threadId,
        // A task turn (new or continued) describes its task folder; ordinary
        // chats keep the recorded/active-tab resolution unchanged.
        ...(taskCwd ? { cwd: taskCwd } : {}),
        // Ctrl+N keeps the tab's folder; the panel's "new session" does too.
        cwdSessionId: getActiveSessionId(),
        overrides,
        ...(agentPrefix ? { departmentAgentPrefix: agentPrefix } : {}),
      })
    } catch (err) {
      return { success: false, error: String(err) }
    }

    let cwd: string
    try {
      // The renderer's own `cli:sendMessage` validates the model and cwd before
      // accepting a turn; a panel turn must not be a way around that gate.
      if (assembly.model) validateModelName(assembly.model)
      // The turn that starts a task thread always runs in the task folder; a
      // later send continues the recorded conversation wherever it runs.
      const freshCwd = !state.threadId
        ? (taskCwd || (task ? task.directory : requestedCwd))
        : ''
      cwd = safePath(freshCwd || assembly.cwd, allowedRoots)
    } catch (err) {
      return { success: false, error: String(err) }
    }

    // Follow the bridge for this thread from before the first event: a reused
    // bridge already has a sink that may not know about this panel window.
    if (state.bridgeId && state.threadId) {
      const mapped = sessionForBridge(state.bridgeId)
      if (mapped && mapped !== state.threadId) state.bridgeId = null
    }
    if (!state.bridgeId && state.threadId) {
      const live = codexBridgeManager.findByThreadId(state.threadId)
      if (live) state.bridgeId = live.bridgeId
    }

    state.sending = true
    state.cancelRequested = false
    state.sawResult = false
    // The task link is recorded when the completed turn reports its engine
    // thread id (see completePetChatTaskLink), not with the turn's bridge id.
    state.pendingTaskLink = task ? taskChatLinkTarget(task, taskAgent) : null

    // The sink is the same event path as the renderer's. It learns a brand-new
    // bridge id before asking the main send wrapper to fan the event out.
    const sink = (channel: string, data: Record<string, unknown>) => {
      if (!state.bridgeId && typeof data?.sessionId === 'string' && data.sessionId) {
        state.bridgeId = data.sessionId
      }
      send(channel, data)
    }

    const permissionMode = getPref('permissionMode')
    const args: Record<string, unknown> = {
      // The assembled prompt: system prefix + the user's text (raw for
      // `/compact`, which the send path detects verbatim).
      prompt: assembly.prompt,
      cwd,
      ...(state.threadId ? { sessionId: state.threadId } : {}),
      ...(state.bridgeId ? { activeBridgeId: state.bridgeId } : {}),
      // The renderer always sends the resolved model (persona/override/global).
      model: assembly.model,
      ...(assembly.effort ? { effort: assembly.effort } : {}),
      ...(typeof permissionMode === 'string' ? { permissionMode } : {}),
      // Kept separately so DeepSeek can put it in the system role; the CLI
      // engines already receive it prepended to `prompt`.
      systemPrefix: assembly.systemPrefix,
    }

    try {
      const result = await dispatchEngineTurn({ ...args, env }, sink, {
        systemPrefix: assembly.systemPrefix,
        requireAuth: true,
      })
      if (!result.success) state.pendingTaskLink = null
      if (result.success && typeof result.sessionId === 'string' && result.sessionId) {
        state.bridgeId = result.sessionId
        // A turn that has not reported its result yet is running on this
        // bridge; remember it so a panel reopened on this thread shows Stop
        // and refuses a second send until the result/exit clears it. A fast
        // turn whose result already arrived must not be re-marked running.
        if (!state.sawResult) notePetBridgeTurn(result.sessionId, true)
        // Stop was pressed while the app-server was starting; nothing the user
        // cancelled may keep running.
        if (state.cancelRequested) {
          try { abortCliTurn(result.sessionId) } catch { /* already gone */ }
        }
      }
      return result
    } catch (err) {
      state.pendingTaskLink = null
      return { success: false, error: String(err) }
    } finally {
      state.sending = false
    }
  })

  ipcMain.handle('pet-chat:abort', (event) => {
    const entry = petChatEntryFor(event)
    if (!entry) return false
    const state = entry.state
    state.cancelRequested = true
    let bridgeId = state.bridgeId
    if (!bridgeId && state.threadId) {
      const live = codexBridgeManager.findByThreadId(state.threadId)
      if (live) bridgeId = live.bridgeId
    }
    if (!bridgeId) return false
    return abortCliTurn(bridgeId)
  })
}
