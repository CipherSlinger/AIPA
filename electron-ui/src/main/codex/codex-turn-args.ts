/**
 * The one place that turns a caller's intent into `CodexSendMessageArgs`.
 *
 * Chat turns, background internal turns and automation runs all spawn the same
 * app-server, so they must agree on the two things that decide whether a run
 * can talk to a model at all:
 *
 *  - credentials: the key the user pasted into Settings lives in electron-store
 *    (encrypted), not in `process.env`. A caller that builds `env` itself starts
 *    Codex without it and fails with "not signed in".
 *  - the sandbox/approval defaults: omitting them lets Codex fall back to
 *    ~/.codex/config.toml, which may be `danger-full-access`.
 *
 * Keeping this in one function is what stops an automation from behaving
 * differently from the identical manual chat turn.
 */
import { getApiKey } from '../config/config-manager'
import { withActiveApiKey } from '../config/api-key-pool'
import { openAiBaseUrl } from '../engines/credential-protocol'
import { CODEX_SANDBOX } from './codex-bridge'
import type {
  ApprovalPolicy,
  CodexApprovalsReviewer,
  CodexSandbox,
  CodexSendMessageArgs,
  CodexUserInput,
} from './codex-bridge'

export interface CodexTurnInput {
  prompt: string
  input?: CodexUserInput[]
  cwd: string
  /** Existing Codex thread to resume. */
  threadId?: string
  model?: string
  /** Reasoning effort preference; the bridge drops it unless the model advertises it. */
  effort?: string
  /** Overrides from the caller (e.g. the renderer's provider routing). */
  env?: Record<string, string>
  /** Renderer permission mode, mapped to an approval policy below. */
  permissionMode?: string
}

export interface CodexTurnOverrides {
  approvalPolicy?: ApprovalPolicy
  sandbox?: string
  personality?: 'friendly' | 'pragmatic' | 'none'
  /** Fail fast through `account/read` when Codex has no credentials. */
  requireAuth?: boolean
  /** Do not persist the thread to Codex session history. */
  ephemeral?: boolean
}

/**
 * Map a renderer permission mode onto an explicit Codex sandbox.
 *
 * Codex defaults `sandbox` from ~/.codex/config.toml when the field is omitted,
 * which can be danger-full-access even for approvalPolicy 'never'. Passing it
 * explicitly keeps "approve nothing" from also meaning "write anywhere".
 * `acceptEdits` keeps workspace writes (that is its whole point); bypass/dontAsk
 * are also workspace-scoped — full disk access stays a config.toml decision the
 * user makes deliberately, not something the UI silently opts them into.
 */
export function resolveCodexSandbox(permissionMode: string | undefined): CodexSandbox {
  switch (permissionMode) {
    case 'bypassPermissions':
    case 'dontAsk':
    case 'acceptEdits':
    case 'autoReview':
    case 'default':
      return CODEX_SANDBOX.workspaceWrite
    case 'plan':
      return CODEX_SANDBOX.readOnly
    default:
      return CODEX_SANDBOX.workspaceWrite
  }
}

/** Renderer permission mode → Codex approval policy (undefined = Codex default). */
export function resolveCodexApprovalPolicy(permissionMode: string | undefined): ApprovalPolicy | undefined {
  switch (permissionMode) {
    case 'bypassPermissions':
    case 'dontAsk':
      return 'never'
    case 'acceptEdits':
      return 'unless-allow-listed'
    // The guardian mode is still an "ask the engine on risk" policy. The
    // reviewer, not the approval policy, is what makes it automatic.
    case 'autoReview':
    case 'default':
      return 'on-request'
    default:
      return undefined
  }
}

/**
 * Renderer permission mode → Codex approval reviewer.
 *
 * Only the guardian preset routes approvals to the engine's own reviewer. Every
 * other mode keeps Codex's default (`user`), so a turn that used to show the
 * human card still does. `undefined` lets the bridge omit the field entirely,
 * which is what keeps existing callers byte-compatible with older engines.
 */
export function resolveCodexApprovalsReviewer(
  permissionMode: string | undefined,
): CodexApprovalsReviewer | undefined {
  return permissionMode === 'autoReview' ? 'auto_review' : undefined
}

/**
 * Inject the stored credential unless the caller supplied one.
 *
 * `getApiKey()` prefers `ANTHROPIC_API_KEY` from the environment and otherwise
 * decrypts the Settings key; chat turns use the same value for both engine
 * variables, so a Settings-only user is authenticated either way. An explicit
 * key in `env` always wins, which keeps provider routing intact.
 */
function withInjectedKey(env: Record<string, string>): Record<string, string> {
  // The pool entry carries both halves of a relay credential: the key and its
  // base URL. Injecting only the key sends a custom token to the official
  // OpenAI host, which rejects it as "not signed in" — the failure quick
  // command and automations used to show. `withActiveApiKey` fills both names
  // for both engines and never overwrites an explicit provider route.
  const resolved = withActiveApiKey(env)
  // Codex speaks the OpenAI protocol. A relay URL the renderer copied verbatim
  // may name the Anthropic route (`/claude`); derive the OpenAI sibling so the
  // turn does not POST to a route that answers 404.
  if (resolved.OPENAI_BASE_URL) resolved.OPENAI_BASE_URL = openAiBaseUrl(resolved.OPENAI_BASE_URL)
  if (resolved.OPENAI_API_KEY || resolved.ANTHROPIC_API_KEY) return resolved
  // Fall back to the single Settings key (and the env var the app was launched
  // with) exactly as before.
  const stored = getApiKey()
  // Only *supply* a key; never overwrite one that is already in the inherited
  // environment with an empty string. `sanitizeCodexEnv` copies
  // process.env.OPENAI_API_KEY first and applies these overrides second, so
  // writing '' here used to erase a key the app was launched with.
  if (!resolved.OPENAI_API_KEY && !resolved.ANTHROPIC_API_KEY && stored) {
    resolved.OPENAI_API_KEY = stored
  }
  return resolved
}

export function buildCodexTurnArgs(
  input: CodexTurnInput,
  overrides: CodexTurnOverrides = {},
): CodexSendMessageArgs {
  return {
    prompt: input.prompt,
    ...(input.input ? { input: input.input } : {}),
    cwd: input.cwd,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    env: withInjectedKey(input.env ?? {}),
    // An explicit override (a background run that can never ask) wins; the
    // renderer mode is only the fallback.
    approvalPolicy: overrides.approvalPolicy ?? resolveCodexApprovalPolicy(input.permissionMode),
    sandbox: overrides.sandbox ?? resolveCodexSandbox(input.permissionMode),
    // Omitted for every mode except autoReview, so callers that never opt into
    // the guardian send exactly the same thread params as before.
    ...(resolveCodexApprovalsReviewer(input.permissionMode)
      ? { approvalsReviewer: resolveCodexApprovalsReviewer(input.permissionMode) }
      : {}),
    personality: overrides.personality ?? 'pragmatic',
    ...(overrides.requireAuth ? { requireAuth: true } : {}),
    ...(overrides.ephemeral ? { ephemeral: true } : {}),
  }
}
