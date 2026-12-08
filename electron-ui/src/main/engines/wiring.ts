/**
 * Wire a generic engine bridge (CLI or HTTP) to the renderer sink and the
 * user-facing surfaces the existing bridges feed.
 *
 * The event names are the ones the CLI/HTTP adapters emit; the sink channels
 * are the ones the renderer, pet panel and internal turns already subscribe to.
 * Codex-only surfaces (plan card, guardian, native skills) are simply absent —
 * the capability matrix tells the user that in advance.
 */
import type { EventEmitter } from 'events'
import { noteCompletedTurn } from '../usage/usage-store'
import { notifyClawdState } from '../clawd-bridge'
import { raiseAttention } from '../clawd-attention'
import { wirePetActivity } from '../ipc/register/cli/bridge-wiring'
import {
  clipDetail,
  forgetBridge,
  markBridgeResult,
  shouldRaiseExitFailure,
} from '../ipc/register/cli/bridge-state'
import type { BridgeSink } from '../ipc/register/types'
import type { EngineId } from './types'

function usageFromResult(data: Record<string, unknown>): {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
} {
  const usage = data.usage && typeof data.usage === 'object'
    ? data.usage as Record<string, unknown>
    : {}
  const pick = (key: string): number | undefined =>
    typeof usage[key] === 'number' && Number.isFinite(usage[key]) ? usage[key] as number : undefined
  return {
    inputTokens: pick('input_tokens'),
    outputTokens: pick('output_tokens'),
    cacheReadTokens: pick('cache_read_input_tokens'),
  }
}

export function wireEngineBridge(
  bridge: EventEmitter,
  bridgeId: string,
  sink: BridgeSink,
  internal: boolean,
  engineId: EngineId,
): void {
  bridge.on('textDelta', (d: Record<string, unknown>) => sink('cli:assistantText', d))
  bridge.on('thinkingDelta', (d: Record<string, unknown>) => sink('cli:thinkingDelta', d))
  bridge.on('toolUse', (d: Record<string, unknown>) => sink('cli:toolUse', d))
  bridge.on('toolResult', (d: Record<string, unknown>) => sink('cli:toolResult', d))
  bridge.on('messageStart', (d: Record<string, unknown>) => sink('cli:messageStart', d))
  bridge.on('messageStop', (d: Record<string, unknown>) => sink('cli:messageEnd', d))
  bridge.on('systemInit', (d: Record<string, unknown>) => sink('cli:systemInit', d))

  bridge.on('result', (d: Record<string, unknown>) => {
    markBridgeResult(bridgeId)
    sink('cli:result', d)
    if (internal) return
    const reading = usageFromResult(d)
    noteCompletedTurn(bridgeId, reading)
    if (d.subtype === 'success') notifyClawdState('happy', bridgeId)
    else if (d.subtype && d.subtype !== 'interrupted') {
      raiseAttention({
        kind: 'failed',
        bridgeId,
        detail: clipDetail(d.error ?? d.subtype),
      })
    }
    raiseAttention({ kind: 'approval', bridgeId })
    raiseAttention({ kind: 'clarification', bridgeId })
  })

  bridge.on('apiError', (d: Record<string, unknown>) => {
    const message = typeof d.message === 'string' ? d.message : 'Engine error'
    sink('cli:error', { sessionId: bridgeId, error: message })
    if (!internal) {
      notifyClawdState('error', bridgeId)
      raiseAttention({ kind: 'failed', bridgeId, detail: clipDetail(message) })
    }
  })

  // The equipped model was rejected and the turn was retried on the engine
  // default. One sentence, already built from the engine id and the rejected
  // id; every surface renders it as-is. Forwarded for internal turns too: the
  // quick ask and the tutorial probe run as internal turns and must state
  // which model answered. A private sink that does not care simply ignores it.
  bridge.on('modelFallback', (d: Record<string, unknown>) => {
    sink('cli:modelFallback', d)
  })

  bridge.on('error', (d: Record<string, unknown>) => {
    const message = typeof d.message === 'string'
      ? d.message
      : (typeof d.error === 'string' ? d.error : 'Engine error')
    sink('cli:error', { sessionId: bridgeId, error: message })
  })

  bridge.on('processExit', (d: Record<string, unknown>) => {
    sink('cli:processExit', { ...d, sessionId: bridgeId })
    if (!internal) {
      notifyClawdState('idle', bridgeId)
      const code = typeof d.code === 'number' ? d.code : null
      if (code !== null && code !== 0 && shouldRaiseExitFailure(bridgeId)) {
        raiseAttention({ kind: 'failed', bridgeId })
      }
      raiseAttention({ kind: 'approval', bridgeId })
      raiseAttention({ kind: 'clarification', bridgeId })
    }
    forgetBridge(bridgeId)
  })

  if (internal) return
  // The pet's live activity strip understands these exact events.
  wirePetActivity(bridge, bridgeId)
  bridge.on('textDelta', () => notifyClawdState('thinking', bridgeId))
  bridge.on('thinkingDelta', () => notifyClawdState('thinking', bridgeId))
  bridge.on('toolUse', () => notifyClawdState('working', bridgeId))
  // Engine id is recorded nowhere Codex-specific; the sink payload still says
  // which engine produced the turn for the renderer's own labels.
  bridge.on('messageStart', () => {
    sink('cli:engineActive', { sessionId: bridgeId, engine: engineId })
  })
}
