/**
 * The one router every turn goes through.
 *
 * The persisted `engine` preference decides the adapter. Codex and Claude keep
 * their existing send implementations byte-for-byte; Gemini/Qwen use the
 * generic CLI adapter and DeepSeek uses the HTTP adapter. An unavailable
 * selected engine is a hard `engine_unavailable` refusal — never a silent
 * fallback to Codex.
 */
import { resolveEngineModel } from './keys'
import { GenericCliBridge, genericCliBridgeManager } from './cli-adapter'
import { DeepSeekBridge, deepSeekBridgeManager } from './deepseek-adapter'
import { wireEngineBridge } from './wiring'
import {
  engineAvailability,
  engineDegradedNotice,
  engineUnavailableError,
  getSelectedEngineId,
} from './registry'
import type { EngineId, EngineTurnResult } from './types'
import type { BridgeSink } from '../ipc/register/types'
import {
  INTERNAL_BRIDGE_PREFIX,
  noteTurnConversation,
  pickModelForEngine,
  registerCodexSendMessage,
  registerLegacySendMessage,
} from '../ipc/register/cli/send-message'
import { noteBridgeSession, trackBridge } from '../ipc/register/cli/bridge-state'

export interface EngineTurnOptions {
  internal?: boolean
  requireAuth?: boolean
  /** The assembled system prefix, when the caller has it separately. */
  systemPrefix?: string
}

function bridgeIdFor(engine: EngineId, args: Record<string, unknown>, internal: boolean): string {
  const tag = internal && typeof args.internalTag === 'string' ? `${args.internalTag}-` : ''
  const prefix = internal ? INTERNAL_BRIDGE_PREFIX : ''
  return `${prefix}${tag}${engine}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

async function registerGenericCliTurn(
  engineId: 'gemini' | 'qwen',
  args: Record<string, unknown>,
  sink: BridgeSink,
  internal: boolean,
  systemPrefix: string,
): Promise<EngineTurnResult> {
  const prompt = stringArg(args, 'prompt')
  if (!prompt.trim()) return { success: false, error: 'Missing prompt' }
  const existingId = stringArg(args, 'activeBridgeId')
  if (!internal) noteTurnConversation(args, existingId || null)

  const cwd = stringArg(args, 'cwd') || process.cwd()
  const model = typeof args.model === 'string' ? args.model : undefined
  const permissionMode = typeof args.permissionMode === 'string' ? args.permissionMode : undefined
  const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined

  if (existingId && !internal) {
    const existing = genericCliBridgeManager.get(existingId)
    if (existing) {
      try {
        await existing.sendFollowUp(prompt)
        return { success: true, sessionId: existingId }
      } catch (err) {
        sink('cli:error', { sessionId: existingId, error: String(err) })
        return { success: false, error: String(err) }
      }
    }
  }

  const bridgeId = bridgeIdFor(engineId, args, internal)
  const bridge: GenericCliBridge = genericCliBridgeManager.create(bridgeId, engineId)
  trackBridge(bridgeId)
  if (!internal && typeof args.sessionId === 'string' && args.sessionId) {
    // Keep the conversation pointer so the renderer's next send can find this
    // bridge even if it lost the bridge id.
    noteBridgeSession(bridgeId, args.sessionId)
  }
  wireEngineBridge(bridge, bridgeId, sink, internal, engineId)

  try {
    await bridge.sendMessage({ prompt, cwd, model, permissionMode, systemPrefix, timeoutMs })
    return { success: true, sessionId: bridgeId }
  } catch (err) {
    genericCliBridgeManager.abort(bridgeId)
    sink('cli:error', { sessionId: bridgeId, error: String(err) })
    return { success: false, error: String(err) }
  }
}

async function registerDeepSeekTurn(
  args: Record<string, unknown>,
  sink: BridgeSink,
  internal: boolean,
  systemPrefix: string,
): Promise<EngineTurnResult> {
  const prompt = stringArg(args, 'prompt')
  if (!prompt.trim()) return { success: false, error: 'Missing prompt' }
  const existingId = stringArg(args, 'activeBridgeId')
  if (!internal) noteTurnConversation(args, existingId || null)

  const model = resolveEngineModel('deepseek', typeof args.model === 'string' ? args.model : undefined,
    (id) => /^deepseek/i.test(id))
  const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined

  if (existingId && !internal) {
    const existing = deepSeekBridgeManager.get(existingId)
    if (existing) {
      try {
        await existing.sendFollowUp(prompt)
        return { success: true, sessionId: existingId }
      } catch (err) {
        sink('cli:error', { sessionId: existingId, error: String(err) })
        return { success: false, error: String(err) }
      }
    }
  }

  const bridgeId = bridgeIdFor('deepseek', args, internal)
  const bridge: DeepSeekBridge = deepSeekBridgeManager.create(bridgeId)
  trackBridge(bridgeId)
  if (!internal && typeof args.sessionId === 'string' && args.sessionId) {
    noteBridgeSession(bridgeId, args.sessionId)
  }
  wireEngineBridge(bridge, bridgeId, sink, internal, 'deepseek')

  try {
    await bridge.sendMessage({ prompt, model, systemPrefix, timeoutMs })
    return { success: true, sessionId: bridgeId }
  } catch (err) {
    deepSeekBridgeManager.abort(bridgeId)
    sink('cli:error', { sessionId: bridgeId, error: String(err) })
    return { success: false, error: String(err) }
  }
}

/**
 * Run one turn on the selected engine.
 *
 * `options.internal` must be true for turns whose events have a private sink;
 * it suppresses the pet and attention surfaces exactly as the Codex/Claude
 * paths do.
 */
export async function dispatchEngineTurn(
  args: Record<string, unknown>,
  sink: BridgeSink,
  options: EngineTurnOptions = {},
): Promise<EngineTurnResult> {
  const engineId = getSelectedEngineId()
  const refusal = engineUnavailableError(engineId)
  if (refusal) {
    return { success: false, error: refusal, code: 'engine_unavailable' }
  }

  const internal = options.internal === true
  const systemPrefix = typeof options.systemPrefix === 'string'
    ? options.systemPrefix
    : (typeof args.systemPrefix === 'string' ? args.systemPrefix : '')

  // The assembled turn carries the stored `model` pref, which can still name
  // the previously selected engine (an engine switch clears the equipment
  // slot, not the pref). Drop a foreign id here, once, before any adapter:
  // Codex already did this, but the legacy Claude bridge would otherwise pass
  // `--model deepseek-chat` and produce a dead turn. A caller's own id is kept
  // byte-for-byte, and an absent model stays absent (the engine default runs).
  const requestedModel = typeof args.model === 'string' ? args.model : undefined
  const acceptedModel = pickModelForEngine(requestedModel, engineId)
  const routedArgs: Record<string, unknown> = requestedModel && acceptedModel !== requestedModel
    ? { ...args }
    : args
  if (routedArgs !== args) delete routedArgs.model

  // A non-Codex engine gets one honest sentence about what it does not have.
  // It is pushed as its own channel so a surface can show it; Settings also
  // renders the same text from `engine:getActive`/the summary.
  if (engineId !== 'codex') {
    const notice = engineDegradedNotice(engineId)
    if (notice) sink('cli:engineNotice', { engine: engineId, notice })
  }

  if (engineId === 'codex') {
    return registerCodexSendMessage(routedArgs, sink, internal, {
      ...(options.requireAuth === true ? { requireAuth: true } : {}),
    })
  }
  if (engineId === 'claude') {
    return registerLegacySendMessage(routedArgs, sink, internal)
  }
  if (engineId === 'gemini' || engineId === 'qwen') {
    return registerGenericCliTurn(engineId, routedArgs, sink, internal, systemPrefix)
  }
  return registerDeepSeekTurn(routedArgs, sink, internal, systemPrefix)
}

/** Availability for the UI; no key material is included. */
export function selectedEngineStatus() {
  const id = getSelectedEngineId()
  return engineAvailability(id)
}

export { genericCliBridgeManager, deepSeekBridgeManager }
