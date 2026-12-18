/**
 * Answer the interactive control requests an internal bridge can raise.
 *
 * An internal turn's events go to a private sink, never to a renderer that
 * could show a card. The legacy Claude bridge still raises `control_request`
 * frames (permission, plan approval, MCP elicitation, hook callback) and waits
 * for a `control_response`; an internal sink that ignores them leaves the CLI
 * blocked forever. Codex approvals are pinned to `never` for internal turns,
 * but its `respondApproval` is answered here too when an approval surface is
 * ever reached.
 *
 * One helper serves every internal caller so the channels, the bridge lookup
 * and the response shapes cannot drift apart:
 *   - dispatched tasks and quick asks allow tool use unless the profile is in
 *     `plan` mode (read-only stays read-only and denies writes);
 *   - background internal turns pass `false` (deny everything, as before).
 *
 * Elicitations are always declined: they ask the user a question no internal
 * turn can surface, and `{ action: 'decline' }` is the shape both bridges take.
 */
import { codexBridgeManager } from '../../../codex/codex-bridge'
import { streamBridgeManager } from '../../../pty/stream-bridge'
import { createLogger } from '../../../utils/logger'

const log = createLogger('internal-request-answer')

const REQUEST_CHANNELS = new Set<string>([
  'cli:permissionRequest',
  'cli:planApprovalRequest',
  'cli:elicitation',
  'cli:mcpElicitation',
  'cli:hookCallback',
])

/** True when `channel` is an interactive request the sink must answer. */
export function isInternalRequestChannel(channel: string): boolean {
  return REQUEST_CHANNELS.has(channel)
}

/** The permission policy an internal turn should apply for a profile mode. */
export function internalRequestsAllowed(permissionMode: unknown): boolean {
  return permissionMode !== 'plan'
}

/**
 * Answer one interactive request from an internal turn, if the channel is one.
 *
 * Returns true when the channel was a request channel (handled or not — the
 * caller must not fall through to its own switch for it). `fallbackBridgeId`
 * is the caller's known bridge id when the event itself carries no sessionId.
 * Every bridge call is guarded: a request for a bridge that already exited must
 * never throw into the sink.
 */
export function answerInternalRequest(
  channel: string,
  data: Record<string, unknown>,
  allowed: boolean,
  fallbackBridgeId?: string | null,
): boolean {
  if (!REQUEST_CHANNELS.has(channel)) return false
  const rawSession = data.sessionId
  const sid = typeof rawSession === 'string' && rawSession
    ? rawSession
    : (typeof fallbackBridgeId === 'string' ? fallbackBridgeId : '')
  if (!sid) return true
  const requestId = data.requestId == null ? '' : String(data.requestId)
  try {
    const codex = codexBridgeManager.get(sid)
    const stream = codex ? null : streamBridgeManager.get(sid)
    switch (channel) {
      case 'cli:permissionRequest':
        if (codex) codex.respondApproval(requestId, allowed)
        else stream?.respondPermission(requestId, allowed)
        break
      case 'cli:planApprovalRequest':
        // Only the legacy Claude bridge has a plan-approval frame.
        if (stream) stream.respondPlanApproval(requestId, allowed)
        break
      case 'cli:elicitation':
      case 'cli:mcpElicitation':
        if (codex) codex.respondElicitation(requestId, { action: 'decline' })
        else stream?.respondElicitation(requestId, { action: 'decline' })
        break
      case 'cli:hookCallback':
        if (stream) stream.respondHookCallback(requestId, { decision: allowed ? 'approve' : 'block' })
        break
    }
  } catch (err) {
    log.warn(`could not answer ${channel} for bridge ${sid}:`, err)
  }
  return true
}
