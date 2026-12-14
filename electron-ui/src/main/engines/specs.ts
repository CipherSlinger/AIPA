/**
 * The one per-engine table for every CLI adapter.
 *
 * Adding an engine means adding one entry here plus its id in `types.ts`; the
 * registry, adapter, parsers and install table all read from this table or are
 * keyed by `EngineId`, so no second list has to be kept in sync.
 *
 * Each entry says:
 *   - `binaryCandidates` — every name the CLI may be installed under, in the
 *     order detection should try them. Detection only stats PATH; it never
 *     executes the binary.
 *   - `args` — the exact argv after the binary, built from the prompt, the
 *     optional model and AIPA's permission mode.
 *   - `env` — the credential/endpoint overlay for the child. Only set when the
 *     user configured a value; an engine that signs in through its own OAuth
 *     login gets none and keeps its own credentials file.
 *   - `parser` — which JSONL envelope the stdout speaks (see `cli-adapter.ts`).
 *   - `tier` — `b` marks a single-source/provisional engine; the registry
 *     reports those as `experimental` and only claims "binary + key present".
 *
 * Gemini CLI (headless):
 *   gemini -p <prompt> --output-format stream-json [--model <id>]
 *          [--approval-mode default|auto_edit|yolo|plan]
 *   → JSONL: init / message (role=assistant) / tool_use / tool_result /
 *           result / error. Qwen Code is a fork and keeps this exact shape.
 */

export type GenericCliEngineId =
  | 'gemini'
  | 'qwen'
  | 'cursor'
  | 'copilot'
  | 'opencode'
  | 'mimo'
  | 'codebuddy'
  | 'qoder'
  | 'minimax'
  | 'codewhale'
  | 'kimi'
  | 'grok'
  | 'kiro'
  | 'antigravity'
  | 'traecode'
  | 'zcode'

/** The JSONL envelope family a CLI prints. See `cli-adapter.ts`. */
export type ParserId =
  | 'gemini'
  | 'claude-compatible'
  | 'opencode'
  | 'cursor'
  | 'copilot'
  | 'kimi'
  | 'grok'
  | 'codewhale'
  | 'minimax'
  | 'generic'

export type EngineTier = 'a' | 'b'

/**
 * Grok's flag is spelled `--output-format` but the value is disputed by the
 * sources we have: some say `streaming-json`, others `stream-json`. One
 * constant so the choice is visible; the `grok` parser accepts both envelopes
 * (the event names differ only by the wrapper, so it detects per line).
 */
export const GROK_OUTPUT_FORMAT = 'streaming-json'

export interface CliArgInput {
  prompt: string
  model?: string
  permissionMode?: string
}

export interface GenericCliSpec {
  id: GenericCliEngineId
  label: string
  tier: EngineTier
  /** Candidate binary names, tried in order; first PATH hit wins. */
  binaryCandidates: readonly string[]
  /** npm package this engine may be installed with, when one is known. */
  installPackage?: string
  /** Concrete, one-uncertainty install hint shown when the binary is missing. */
  installHint: string
  parser: ParserId
  /** The CLI's own argv after its binary. */
  args: (input: CliArgInput) => string[]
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

/** Gemini/Qwen approval-mode mapping. Kept exactly as before this table grew. */
export function approvalMode(permissionMode: string | undefined): string {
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

/**
 * AIPA's three postures, which every other CLI maps to its own flags:
 *   read-only  — `plan`
 *   write      — `acceptEdits`, `dontAsk`, `bypassPermissions`
 *   normal     — everything else (the CLI's own ask mode)
 */
type Posture = 'read-only' | 'write' | 'normal'

function postureOf(permissionMode: string | undefined): Posture {
  switch (permissionMode) {
    case 'plan':
      return 'read-only'
    case 'acceptEdits':
    case 'dontAsk':
    case 'bypassPermissions':
      return 'write'
    default:
      return 'normal'
  }
}

/** Common env preamble every headless CLI benefits from. */
const HEADLESS_ENV = { NO_COLOR: '1', TERM: 'dumb' }

function withModel(model: string, name: string): Record<string, string> {
  return model ? { [name]: model } : {}
}

export const GENERIC_CLI_SPECS: Record<GenericCliEngineId, GenericCliSpec> = {
  gemini: {
    id: 'gemini',
    label: 'Gemini CLI',
    tier: 'a',
    binaryCandidates: ['gemini'],
    installPackage: '@google/gemini-cli',
    installHint: 'Install with: npm install -g @google/gemini-cli',
    parser: 'gemini',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      if (input.model) args.push('--model', input.model)
      args.push('--approval-mode', approvalMode(input.permissionMode))
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^gemini/i.test(model),
    env: ({ key, model }) => ({
      ...HEADLESS_ENV,
      ...(key ? { GEMINI_API_KEY: key } : {}),
      ...withModel(model, 'GEMINI_MODEL'),
    }),
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen Code CLI',
    tier: 'a',
    binaryCandidates: ['qwen'],
    installPackage: '@qwen-code/qwen-code',
    installHint: 'Install with: npm install -g @qwen-code/qwen-code',
    parser: 'gemini',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      if (input.model) args.push('--model', input.model)
      args.push('--approval-mode', approvalMode(input.permissionMode))
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^qwen/i.test(model),
    env: ({ key, baseUrl, model }) => ({
      ...HEADLESS_ENV,
      // Qwen Code's OpenAI-compatible provider reads these names.
      ...(key ? { OPENAI_API_KEY: key, QWEN_API_KEY: key } : {}),
      ...(baseUrl ? { OPENAI_BASE_URL: baseUrl, QWEN_BASE_URL: baseUrl } : {}),
      ...(model ? { OPENAI_MODEL: model, QWEN_MODEL: model } : {}),
    }),
  },

  // ── Tier A ────────────────────────────────────────────────────────────
  cursor: {
    id: 'cursor',
    label: 'Cursor Agent',
    tier: 'a',
    // The CLI is installed as `cursor-agent`; some builds drop a bare `agent`.
    binaryCandidates: ['cursor-agent', 'agent'],
    installHint:
      'Install Cursor Agent from https://cursor.com/docs/cli and sign in with `cursor-agent login` (no npm package is published).',
    parser: 'cursor',
    args: (input) => {
      // `--trust` skips the workspace-trust prompt a headless run cannot answer.
      // `--force` is the write-allowed switch; its absence is the read-only
      // posture for `plan` and the normal ask mode otherwise.
      const args = ['-p', input.prompt, '--output-format', 'stream-json', '--trust']
      if (postureOf(input.permissionMode) === 'write') args.push('--force')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(cursor|gpt|claude|composer)/i.test(model),
    env: ({ key }) => ({ ...HEADLESS_ENV, ...(key ? { CURSOR_API_KEY: key } : {}) }),
  },
  copilot: {
    id: 'copilot',
    label: 'Copilot CLI',
    tier: 'a',
    binaryCandidates: ['copilot'],
    installPackage: '@github/copilot',
    installHint: 'Install with: npm install -g @github/copilot, then run `copilot login`.',
    parser: 'copilot',
    args: (input) => {
      // `--output-format json` (not stream-json) is what this CLI documents.
      const args = ['-p', input.prompt, '--output-format', 'json']
      if (postureOf(input.permissionMode) === 'write') args.push('--allow-all-tools')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(copilot|claude|gpt|o[134])/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      // The CLI reads COPILOT_GITHUB_TOKEN first; keys.GitHub's env fallbacks
      // (GH_TOKEN, GITHUB_TOKEN) are resolved into the value before this runs.
      ...(key ? { COPILOT_GITHUB_TOKEN: key } : {}),
    }),
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    tier: 'a',
    binaryCandidates: ['opencode'],
    installPackage: 'opencode-ai',
    installHint:
      'Install with: npm install -g opencode-ai, or sign in with `opencode auth login`. Provider models are `provider/model`.',
    parser: 'opencode',
    args: (input) => {
      // The prompt is positional after the `run` subcommand.
      const args = ['run', input.prompt, '--format', 'json']
      if (postureOf(input.permissionMode) === 'write') args.push('--auto')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^[^/]+\/[^/]+$/.test(model),
    env: ({ key, baseUrl }) => ({
      ...HEADLESS_ENV,
      ...(key ? { OPENAI_API_KEY: key } : {}),
      ...(baseUrl ? { OPENAI_BASE_URL: baseUrl } : {}),
    }),
  },
  mimo: {
    id: 'mimo',
    label: 'MiMo Code',
    tier: 'a',
    binaryCandidates: ['mimo'],
    installHint:
      'Install MiMo Code from its official distribution and sign in with `mimo auth login` (no verified npm package).',
    parser: 'opencode',
    args: (input) => {
      const args = ['run', input.prompt, '--format', 'json']
      if (postureOf(input.permissionMode) === 'write') args.push('--dangerously-skip-permissions')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^mimo/i.test(model),
    env: ({ key, baseUrl }) => ({
      ...HEADLESS_ENV,
      ...(key ? { MIMO_API_KEY: key } : {}),
      ...(baseUrl ? { MIMO_BASE_URL: baseUrl } : {}),
    }),
  },
  codebuddy: {
    id: 'codebuddy',
    label: 'CodeBuddy',
    tier: 'a',
    binaryCandidates: ['codebuddy'],
    installHint:
      'Install CodeBuddy from its official distribution; `-p` requires CODEBUDDY_API_KEY or a completed CodeBuddy sign-in (no verified npm package).',
    parser: 'claude-compatible',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      // `-y` is the CLI's "yes to tool prompts" switch, i.e. write-allowed.
      if (postureOf(input.permissionMode) === 'write') args.push('-y')
      if (input.model) args.push('--model', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(hunyuan|codebuddy|claude|gpt)/i.test(model),
    env: ({ key, baseUrl }) => ({
      ...HEADLESS_ENV,
      ...(key ? { CODEBUDDY_API_KEY: key } : {}),
      ...(baseUrl ? { CODEBUDDY_BASE_URL: baseUrl } : {}),
    }),
  },
  qoder: {
    id: 'qoder',
    label: 'Qoder CLI',
    tier: 'a',
    // `qodercli` is the documented binary; some builds expose `qoder`.
    binaryCandidates: ['qodercli', 'qoder'],
    installPackage: '@qoder-ai/qodercli',
    installHint: 'Install with: npm install -g @qoder-ai/qodercli, then run `qoder login`.',
    parser: 'claude-compatible',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      const posture = postureOf(input.permissionMode)
      // Qoder mirrors Claude Code's permission-mode vocabulary.
      args.push('--permission-mode', posture === 'read-only' ? 'plan' : posture === 'write' ? 'bypassPermissions' : 'default')
      if (input.model) args.push('--model', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(qwen|qoder|claude|gpt)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { QODER_PERSONAL_ACCESS_TOKEN: key } : {}),
    }),
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax Code',
    tier: 'a',
    // The MiniMax Code CLI binary is `mcode`.
    binaryCandidates: ['mcode'],
    installPackage: '@minimax-ai/code',
    installHint: 'Install with: npm install -g @minimax-ai/code.',
    parser: 'minimax',
    args: (input) => {
      const args = ['exec', input.prompt, '--output-format', 'stream-json']
      const posture = postureOf(input.permissionMode)
      // smart = ask on risky decisions; full = pre-approved writes. `plan` has
      // no dedicated read-only value, so it uses the most conservative one.
      args.push('--permission', posture === 'write' ? 'full' : 'smart')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(minimax|abab|m1|m2)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { MINIMAX_API_KEY: key } : {}),
    }),
  },
  codewhale: {
    id: 'codewhale',
    label: 'CodeWhale',
    tier: 'a',
    binaryCandidates: ['codewhale'],
    installHint:
      'Install CodeWhale from its official distribution; it authenticates with DEEPSEEK_API_KEY (no verified npm package).',
    parser: 'codewhale',
    args: (input) => {
      // `--auto` is part of the documented headless invocation.
      const args = ['exec', input.prompt, '--auto', '--output-format', 'stream-json']
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(deepseek|codewhale)/i.test(model),
    env: ({ key, baseUrl }) => ({
      ...HEADLESS_ENV,
      ...(key ? { DEEPSEEK_API_KEY: key } : {}),
      ...(baseUrl ? { DEEPSEEK_BASE_URL: baseUrl } : {}),
    }),
  },

  // ── Tier B (experimental) ─────────────────────────────────────────────
  kimi: {
    id: 'kimi',
    label: 'Kimi Code',
    tier: 'b',
    binaryCandidates: ['kimi'],
    installHint:
      'Install Kimi Code from its official distribution. The Kimi CLI may honour KIMI_API_KEY only through its own config file, not the environment; sign in with the CLI if the key is not picked up.',
    parser: 'kimi',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(kimi|k2|moonshot)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { KIMI_API_KEY: key } : {}),
    }),
  },
  grok: {
    id: 'grok',
    label: 'Grok Build',
    tier: 'b',
    binaryCandidates: ['grok'],
    installHint:
      'Install Grok Build from its official distribution, then sign in with `grok login` (XAI_API_KEY also works).',
    parser: 'grok',
    args: (input) => {
      // `--always-approve` is documented as part of the headless invocation.
      const args = ['-p', input.prompt, '--output-format', GROK_OUTPUT_FORMAT, '--always-approve']
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^grok/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { XAI_API_KEY: key } : {}),
    }),
  },
  kiro: {
    id: 'kiro',
    label: 'Kiro CLI',
    tier: 'b',
    binaryCandidates: ['kiro-cli'],
    installHint:
      'Install the Kiro CLI from its official distribution and sign in with `kiro-cli login` (KIRO_API_KEY also works).',
    parser: 'generic',
    args: (input) => {
      // `chat` subcommand, prompt last. `--trust-all-tools` is the documented
      // headless posture; no separate read-only flag is known.
      const args = ['chat', '--v3', '--no-interactive', '--trust-all-tools', '--output-format', 'stream-json']
      if (input.model) args.push('--model', input.model)
      args.push(input.prompt)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(kiro|claude)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { KIRO_API_KEY: key } : {}),
    }),
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity CLI',
    tier: 'b',
    binaryCandidates: ['agy'],
    installHint:
      'Install the Antigravity CLI (`agy`). It also needs `"modelProvider": "gemini"` in ~/.gemini/antigravity-cli/settings.json before GEMINI_API_KEY is used.',
    parser: 'generic',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      const posture = postureOf(input.permissionMode)
      if (posture === 'write') args.push('--dangerously-skip-permissions', '--mode', 'accept-edits')
      else if (posture === 'read-only') args.push('--mode', 'plan')
      else args.push('--mode', 'auto')
      if (input.model) args.push('--model', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(gemini|claude|gpt)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { GEMINI_API_KEY: key } : {}),
    }),
  },
  traecode: {
    id: 'traecode',
    label: 'TraeCode',
    tier: 'b',
    // `traecli` is the documented binary; `trae-cli` is a common alternative.
    binaryCandidates: ['traecli', 'trae-cli'],
    installHint:
      'Install the Trae CLI from its official distribution; TRAECLI_PERSONAL_ACCESS_TOKEN is required (no verified npm package).',
    parser: 'generic',
    args: (input) => {
      // `exec` subcommand, prompt positional and last.
      const args = ['exec', '--json']
      const posture = postureOf(input.permissionMode)
      if (posture === 'write') args.push('--sandbox', 'workspace-write')
      else if (posture === 'read-only') args.push('--sandbox', 'read-only')
      args.push(input.prompt)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(trae|claude|gpt|deepseek)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { TRAECLI_PERSONAL_ACCESS_TOKEN: key } : {}),
    }),
  },
  zcode: {
    id: 'zcode',
    label: 'ZCode',
    tier: 'b',
    // `zcode` is documented; `zcode-cli` is an alternative name.
    binaryCandidates: ['zcode', 'zcode-cli'],
    installHint:
      'ZCode is not shipped by the desktop installer; build it from its repository/community distribution. ZAI_API_KEY authenticates it.',
    parser: 'generic',
    args: (input) => {
      const args = ['-p', input.prompt, '--output-format', 'stream-json']
      if (postureOf(input.permissionMode) === 'write') args.push('--mode', 'yolo')
      if (input.model) args.push('-m', input.model)
      return args
    },
    defaultModel: '',
    acceptsModel: (model) => /^(glm|zai|zcode)/i.test(model),
    env: ({ key }) => ({
      ...HEADLESS_ENV,
      ...(key ? { ZAI_API_KEY: key } : {}),
    }),
  },
}

export const GENERIC_CLI_ENGINE_IDS = Object.keys(GENERIC_CLI_SPECS) as GenericCliEngineId[]

export function isGenericCliEngineId(value: unknown): value is GenericCliEngineId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GENERIC_CLI_SPECS, value)
}

/** The first binary name detection should try for `id`. */
export function primaryBinary(id: GenericCliEngineId): string {
  return GENERIC_CLI_SPECS[id].binaryCandidates[0]
}