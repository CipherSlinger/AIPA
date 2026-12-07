/**
 * Per-engine command/format table for the two generic CLI adapters.
 *
 * Detection never executes the binary; this table only decides how a turn is
 * spawned once the registry has proven the binary is on PATH.
 *
 * Gemini CLI (headless):
 *   gemini -p <prompt> --output-format stream-json [--model <id>]
 *          [--approval-mode default|auto_edit|yolo|plan]
 *   → JSONL: init / message (role=assistant) / tool_use / tool_result /
 *           result / error.
 *
 * Qwen Code CLI is a Gemini-CLI fork and speaks the same stream-json shape:
 *   qwen -p <prompt> --output-format stream-json [--model <id>]
 *        [--approval-mode default|auto_edit|yolo|plan]
 *   → JSONL with the same event names (plus occasional `assistant` aliases).
 *
 * The parser is deliberately tolerant of both dialects: a `message` event with
 * a string content, an `assistant` event carrying Anthropic-style content
 * blocks, or incremental `delta` events all reduce to the same sink calls.
 */

export type GenericCliEngineId = 'gemini' | 'qwen'

export interface GenericCliSpec {
  id: GenericCliEngineId
  label: string
  binary: string
  installHint: string
  /** Model flag; omitted when the caller did not resolve a model. */
  modelFlag: string
  promptFlag: string
  /**
   * Environment overlay for the child. Keys are only set when configured; an
   * engine that authenticates through its own OAuth login gets none.
   */
  env: (input: { key: string; baseUrl: string; model: string }) => Record<string, string>
  /** Default model used when no model is equipped (empty = CLI default). */
  defaultModel: string
  /**
   * Whether the app's requested model id looks like this engine's own family.
   * Used only to shape the no-selection fallback, never to lock or drop a
   * model: a selected id is forwarded as-is and the engine decides.
   */
  acceptsModel: (model: string) => boolean
}

function approvalMode(permissionMode: string | undefined): string {
  switch (permissionMode) {
    case 'plan':
      return 'plan'
    case 'acceptEdits':
      return 'auto_edit'
    case 'dontAsk':
    case 'bypassPermissions':
      return 'yolo'
    // `autoReview` is Codex's guardian mode; the CLI has no reviewer, so the
    // closest honest mapping is its normal ask-on-write default.
    case 'autoReview':
    case 'default':
    default:
      return 'default'
  }
}

export function genericCliArgs(
  spec: GenericCliSpec,
  input: { prompt: string; model?: string; permissionMode?: string },
): string[] {
  const args = [spec.promptFlag, input.prompt, '--output-format', 'stream-json']
  if (input.model) args.push(spec.modelFlag, input.model)
  args.push('--approval-mode', approvalMode(input.permissionMode))
  return args
}

export const GENERIC_CLI_SPECS: Record<GenericCliEngineId, GenericCliSpec> = {
  gemini: {
    id: 'gemini',
    label: 'Gemini CLI',
    binary: 'gemini',
    installHint: 'Install with: npm install -g @google/gemini-cli',
    modelFlag: '--model',
    promptFlag: '-p',
    defaultModel: '',
    acceptsModel: (model) => /^gemini/i.test(model),
    env: ({ key, model }) => ({
      NO_COLOR: '1',
      TERM: 'dumb',
      ...(key ? { GEMINI_API_KEY: key } : {}),
      ...(model ? { GEMINI_MODEL: model } : {}),
    }),
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen Code CLI',
    binary: 'qwen',
    installHint: 'Install with: npm install -g @qwen-code/qwen-code',
    modelFlag: '--model',
    promptFlag: '-p',
    defaultModel: '',
    acceptsModel: (model) => /^qwen/i.test(model),
    env: ({ key, baseUrl, model }) => ({
      NO_COLOR: '1',
      TERM: 'dumb',
      // Qwen Code's OpenAI-compatible provider reads these names.
      ...(key ? { OPENAI_API_KEY: key, QWEN_API_KEY: key } : {}),
      ...(baseUrl ? { OPENAI_BASE_URL: baseUrl, QWEN_BASE_URL: baseUrl } : {}),
      ...(model ? { OPENAI_MODEL: model, QWEN_MODEL: model } : {}),
    }),
  },
}

export { approvalMode }
