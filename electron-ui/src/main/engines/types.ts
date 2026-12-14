/**
 * The engine vocabulary shared by the registry, the adapters and the UI.
 *
 * Codex remains the primary/default engine. Every other id names a real
 * transport the dispatcher can start; none of them is a fallback spelling for
 * Codex.
 */

export type EngineId =
  | 'codex'
  | 'claude'
  | 'gemini'
  | 'qwen'
  | 'deepseek'
  // Tier A: documented by multiple sources. Appended in roster order.
  | 'cursor'
  | 'copilot'
  | 'opencode'
  | 'mimo'
  | 'codebuddy'
  | 'qoder'
  | 'minimax'
  | 'codewhale'
  // Tier B: single-source or flag uncertainty. These are flagged `experimental`
  // in EngineAvailability because only "binary + credential present" is known.
  | 'kimi'
  | 'grok'
  | 'kiro'
  | 'antigravity'
  | 'traecode'
  | 'zcode'

export const ENGINE_IDS: readonly EngineId[] = [
  'codex',
  'claude',
  'gemini',
  'qwen',
  'deepseek',
  'cursor',
  'copilot',
  'opencode',
  'mimo',
  'codebuddy',
  'qoder',
  'minimax',
  'codewhale',
  'kimi',
  'grok',
  'kiro',
  'antigravity',
  'traecode',
  'zcode',
]

/** How a turn physically runs. */
export type EngineTransport = 'app-server' | 'cli-bridge' | 'cli' | 'http'

/** Why an engine cannot run a turn right now. `ok` is the only success value. */
export type EngineReason =
  | 'ok'
  | 'not_installed'
  | 'key_missing'
  | 'not_authenticated'
  | 'unsupported'

/**
 * What an engine supports in this app. This is surfaced verbatim (plus a
 * one-line notice) rather than letting Codex-only controls silently no-op.
 */
export interface EngineCapabilities {
  /** Guardian automatic approval review. */
  guardianAutoReview: boolean
  /** Live plan progress card / persisted task plan. */
  planProgress: boolean
  /** Native Codex skill roots (installed skills are still injected as text). */
  nativeSkillRoots: boolean
  /** Structured tool-use cards. */
  toolUse: boolean
  /** A per-request approval channel the app can answer. */
  approvals: boolean
  /** Native conversation resume after a restart. */
  resume: boolean
  /** Token-by-token streaming into the existing sink channels. */
  streaming: boolean
  /** Image attachments in a turn. */
  imageInput: boolean
  /** `turn/steer` guidance for an in-flight turn. */
  steer: boolean
}

/** One engine's availability as the Settings UI and dispatcher see it. */
export interface EngineAvailability {
  id: EngineId
  /** Human label; the panel may localize by id instead. */
  label: string
  transport: EngineTransport
  available: boolean
  reason: EngineReason
  /** A one-line, actionable install hint ('' when nothing is missing). */
  installHint: string
  /** Whether a credential is configured. Never the credential itself. */
  hasKey: boolean
  /**
   * True when the engine cannot run without a key. CLIs that support their own
   * OAuth login report false even while `hasKey` is false.
   */
  requiresKey: boolean
  /** Absolute path of the detected binary, when there is one. */
  binaryPath?: string
  capabilities: EngineCapabilities
  /** One sentence naming the Codex-only features that degrade here. */
  degradedNotice: string
  /**
   * True for a Tier B engine whose flags/package are single-source. `available`
   * then means only "a binary and a credential were found", never that a live
   * turn was proven; the UI labels these so the claim stays honest.
   */
  experimental: boolean
}

export interface EngineTurnResult {
  success: boolean
  sessionId?: string
  error?: string
  /** Stable refusal code for renderers that want to branch on it. */
  code?: 'engine_unavailable'
}
