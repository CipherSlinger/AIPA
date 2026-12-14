/**
 * One-shot recovery from an engine's model rejection.
 *
 * A model id is independent of the engine that runs it (see `dispatch.ts` and
 * `pickModelForEngine`): the selected id is forwarded unchanged and the engine
 * decides whether it serves it. Most of the time it does. Intermittently a
 * relay serves one endpoint differently from another and answers with "the
 * selected model may not exist" before the turn produces anything. That is not
 * a failure the user can act on and it must not become a dead turn.
 *
 * The rule implemented by the adapters that use this module:
 *
 *   - only a *clean* rejection is recoverable: the engine failed before any
 *     assistant text or tool call. A turn that already ran tools is never
 *     replayed (a tool may have had side effects);
 *   - only when the caller actually supplied a model. Without one the turn
 *     already ran on the engine default, so there is nothing to fall back to
 *     and retrying would repeat the same request;
 *   - exactly once per turn;
 *   - the retry omits the model, so the engine uses its own default;
 *   - nothing is persisted: the equipped model preference is untouched.
 *
 * The detection here is text-based because every transport reports this
 * condition as prose (the Claude CLI's result envelope, Codex's turn error,
 * the Gemini/Qwen CLI's error line, DeepSeek's HTTP body). Each engine's own
 * vocabulary is listed explicitly; an unrecognised sentence is not treated as
 * a model rejection, so a genuine failure is never masked by a retry.
 */
import type { EngineId } from './types'

/**
 * Engine labels, duplicated from `registry.ts` on purpose: the pty bridge and
 * the Codex bridge must not grow a runtime dependency on the registry (and its
 * config/codex-resolver imports) just to write one notice. The ids are fixed
 * by `EngineId`, so a drift is a compile-time error.
 */
const ENGINE_LABELS: Record<EngineId, string> = {
  codex: 'Codex',
  claude: 'Claude Code CLI',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code CLI',
  deepseek: 'DeepSeek',
  cursor: 'Cursor Agent',
  copilot: 'Copilot CLI',
  opencode: 'OpenCode',
  mimo: 'MiMo Code',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder CLI',
  minimax: 'MiniMax Code',
  codewhale: 'CodeWhale',
  kimi: 'Kimi Code',
  grok: 'Grok Build',
  kiro: 'Kiro CLI',
  antigravity: 'Antigravity CLI',
  traecode: 'TraeCode',
  zcode: 'ZCode',
}

/**
 * Sentences every engine uses for "I do not serve this model id". Kept tight:
 * each pattern names a model explicitly, so an unrelated failure (auth, quota,
 * sandbox, context window) cannot match.
 */
const COMMON_MODEL_REJECTION: RegExp[] = [
  // Claude Code CLI, verbatim (the failure this recovery was built for):
  // "There's an issue with the selected model (X). It may not exist or you
  // may not have access to it."
  /issue with the selected model/i,
  /selected model/i,
  /may not exist or you may not have access/i,
  // Wire vocabulary used by OpenAI-compatible APIs and several CLIs.
  /model[_ -]?not[_ -]?found/i,
  /model\s*not\s*found/i,
  /unknown model/i,
  /invalid model/i,
  /unsupported model/i,
  /no such model/i,
  /not a valid model/i,
  // "The model `x` does not exist or you do not have access to it." The id is
  // often quoted, and may contain dots/dashes, so `[^.\n]` is too strict.
  /model\b[^\n]{0,120}(?:does not exist|doesn't exist|not found|not available|is not supported|not supported|not recognized|not recognised|not have access|no access)/i,
  /(?:does not exist|doesn't exist|not have access|no access)[^\n]{0,100}\bmodel\b/i,
  // A relay that rejects the id before the model ever runs.
  /model\b[^\n]{0,60}\brejected\b/i,
  /invalid_request_error[^\n]{0,160}model/i,
]

/** Engine-specific extras, on top of the common vocabulary. */
const ENGINE_MODEL_REJECTION: Record<EngineId, RegExp[]> = {
  codex: [
    // app-server `TurnError` prose for an id the provider refuses.
    /bad request[^\n]{0,80}model/i,
    /model\b[^\n]{0,80}\b(?:unknown|invalid|unsupported)\b/i,
    /(?:unknown|invalid|unsupported)\b[^\n]{0,40}\bmodel\b/i,
  ],
  claude: [
    /model\b[^\n]{0,80}\b(?:unknown|invalid|unsupported)\b/i,
  ],
  gemini: [
    /model\b[^\n]{0,140}(?:not found|does not exist|is not available|unavailable|not supported|doesn't support)/i,
    /(?:unknown|invalid|unsupported|unavailable)\b[^\n]{0,40}\bmodel\b/i,
    /failed to (?:find|resolve|load)\s+model/i,
  ],
  qwen: [
    /model\b[^\n]{0,140}(?:not found|does not exist|is not available|unavailable|not supported|doesn't support)/i,
    /(?:unknown|invalid|unsupported|unavailable)\b[^\n]{0,40}\bmodel\b/i,
    /failed to (?:find|resolve|load)\s+model/i,
  ],
  deepseek: [
    // DeepSeek reports this as HTTP 404 plus `model_not_found`; the adapter
    // classifies it structurally, and this covers a relay that only echoes
    // prose in the body.
    /model\b[^.\n]{0,120}\b(?:does not exist|not found|not available)\b/i,
  ],
  // The common vocabulary above covers these CLIs' rejection prose; no
  // engine-specific pattern is known yet, and an empty list is honest.
  cursor: [],
  copilot: [],
  opencode: [],
  mimo: [],
  codebuddy: [],
  qoder: [],
  minimax: [],
  codewhale: [],
  kimi: [],
  grok: [],
  kiro: [],
  antigravity: [],
  traecode: [],
  zcode: [],
}

/**
 * True when the engine's own error sentence says it does not serve the model
 * it was given. Pure: no I/O, no state.
 */
export function isModelRejection(engine: EngineId, text: unknown): boolean {
  if (typeof text !== 'string' || !text.trim()) return false
  const value = text.trim()
  if (COMMON_MODEL_REJECTION.some(pattern => pattern.test(value))) return true
  return ENGINE_MODEL_REJECTION[engine].some(pattern => pattern.test(value))
}

export interface ModelFallbackPayload {
  /** Bridge id the turn belongs to, so one surface can attribute the notice. */
  sessionId: string
  engine: EngineId
  /** The rejected id, verbatim. Never a credential or a request body. */
  model: string
  /** One honest line for any surface to render as-is. */
  message: string
}

/**
 * The one-line notice every surface shows. It names the engine and the exact
 * rejected id and states what actually happened (the turn continued on the
 * engine default). It never contains key material: the caller passes only the
 * model id.
 */
export function modelFallbackPayload(
  engine: EngineId,
  model: string,
  sessionId: string,
): ModelFallbackPayload {
  const id = String(model || '').trim()
  const label = ENGINE_LABELS[engine]
  return {
    sessionId,
    engine,
    model: id,
    message: `The selected model "${id}" was rejected by ${label}; this turn used the engine's default model instead.`,
  }
}

/**
 * Whether a transport may attempt the fallback at all. Shared so every adapter
 * enforces the same preconditions instead of each re-deriving them.
 */
export function canRecoverModel(input: {
  model: string | undefined
  alreadyRecovered: boolean
  sawText: boolean
  sawToolUse: boolean
  rejectionText: unknown
  engine: EngineId
}): boolean {
  if (input.alreadyRecovered) return false
  if (typeof input.model !== 'string' || !input.model.trim()) return false
  if (input.sawText || input.sawToolUse) return false
  return isModelRejection(input.engine, input.rejectionText)
}