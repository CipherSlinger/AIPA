/**
 * The last answer request the engine sent for a bridge, kept so a pet menu that
 * is closed and reopened mid-turn can show the same card instead of losing it.
 *
 * This is a cache, not a second engine path: every payload here arrived on
 * `cli:permissionRequest`, `cli:elicitation` or `cli:planApprovalRequest`, and
 * the panel answers it through the renderer's own `cli:respond*` handlers. The
 * entry is dropped the moment the engine says the request is gone, the user
 * answers it, or the turn ends — the map never becomes a queue of decisions.
 *
 * One request per bridge is kept on purpose. A turn that needs two answers
 * re-asks after the first; replaying an older card next to a newer one would
 * invent an ordering the engine never promised.
 */

export type PetPendingKind = 'permission' | 'elicitation' | 'plan'

export interface PetPendingView {
  kind: PetPendingKind
  /** True when the card must be shown collapsed and must not answer. */
  stale: boolean
  /** When the engine sent the request (ms since epoch). */
  receivedAt: number
  /** The engine's own payload, verbatim, as the panel drew it the first time. */
  payload: Record<string, unknown>
}

interface PetPendingEntry {
  kind: PetPendingKind
  requestId: string
  /** The openable conversation id, when the bridge had already named one. */
  threadId: string | null
  receivedAt: number
  payload: Record<string, unknown>
}

/**
 * How long a saved request may still be answered.
 *
 * The engine holds a server request for ten minutes, and every settled request
 * that reaches this process (`serverRequest/resolved` / `.../timedOut`) clears
 * the entry immediately. The window therefore guards only the silent paths: an
 * approval answered outside the three renderer handlers (automation, another
 * client) and an answer lost across a process restart. Those settle within
 * seconds of the request. Two minutes is far longer than an ordinary
 * close-and-reopen gesture, and far shorter than the engine's own hold — past
 * it, writing a fresh decision into an id the server may already have closed
 * would be a confident lie, so the card goes inert instead.
 */
export const PET_PENDING_STALE_MS = 2 * 60_000

const pendingByBridge = new Map<string, PetPendingEntry>()
const runningBridges = new Set<string>()

function requestIdOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** Remember the engine's latest answer request for this bridge. */
export function rememberPetPendingRequest(
  kind: PetPendingKind,
  payload: Record<string, unknown>,
  threadId: string | null,
  now = Date.now(),
): void {
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
  const requestId = requestIdOf(payload.requestId)
  if (!sessionId || !requestId) return
  pendingByBridge.set(sessionId, {
    kind,
    requestId,
    threadId: threadId || null,
    receivedAt: now,
    payload,
  })
  // A request is proof the turn is still alive, even when the panel missed the
  // turn's earlier events.
  runningBridges.add(sessionId)
}

/** Drop one request. A mismatched id is left alone; other requests may remain. */
export function clearPetPendingRequest(sessionId: string, requestId?: string): void {
  const entry = pendingByBridge.get(sessionId)
  if (!entry) return
  if (requestId !== undefined && entry.requestId !== requestId) return
  pendingByBridge.delete(sessionId)
}

/** Drop whatever the bridge was waiting on (answer sent, abort, turn end). */
export function clearPetPendingForBridge(sessionId: string): void {
  pendingByBridge.delete(sessionId)
}

/**
 * Track whether a bridge still has a turn in flight. A waiting approval emits
 * nothing else, so this flag is what tells a reopened panel that the request
 * it is replaying still belongs to a live turn.
 */
export function notePetBridgeTurn(sessionId: string, running: boolean): void {
  if (running) runningBridges.add(sessionId)
  else runningBridges.delete(sessionId)
}

/** True while the bridge still has a turn in flight (set on start, cleared on end). */
export function petBridgeRunning(sessionId: string | null | undefined): boolean {
  return typeof sessionId === 'string' && !!sessionId && runningBridges.has(sessionId)
}

/** The bridges currently tracked as having a turn in flight, oldest first. */
export function petRunningBridges(): string[] {
  return [...runningBridges]
}

/** The bridge is gone; nothing about it is replayable. */
export function forgetPetPendingBridge(sessionId: string): void {
  pendingByBridge.delete(sessionId)
  runningBridges.delete(sessionId)
}

/** The cached request for one bridge, judged for honesty at `now`. */
export function petPendingView(sessionId: string | null | undefined, now = Date.now()): PetPendingView | null {
  if (!sessionId) return null
  const entry = pendingByBridge.get(sessionId)
  if (!entry) return null
  const running = runningBridges.has(sessionId)
  const fresh = now - entry.receivedAt <= PET_PENDING_STALE_MS
  return {
    kind: entry.kind,
    stale: !running || !fresh,
    receivedAt: entry.receivedAt,
    payload: entry.payload,
  }
}

/**
 * The pending request a chat history should replay for `threadId`.
 *
 * `bridgeId` is the live bridge the panel adopted (the normal path). The thread
 * fallback exists for the legacy bridge, whose events carry a bridge id while
 * the history is keyed by the engine's session id.
 */
export function petPendingForSession(
  threadId: string | null | undefined,
  bridgeId: string | null | undefined,
  now = Date.now(),
): PetPendingView | null {
  const direct = petPendingView(bridgeId, now)
  if (direct) return direct
  if (!threadId) return null
  for (const [sessionId, entry] of pendingByBridge) {
    if (entry.threadId === threadId) return petPendingView(sessionId, now)
  }
  return null
}
