/**
 * The prompt envelope for one turn, assembled the way the chat renderer
 * assembles it.
 *
 * The renderer's `useStreamJson.sendMessage` builds a prompt out of four
 * per-conversation decisions before handing it to `cli:sendMessage`:
 *
 *   1. the working directory the conversation runs in;
 *   2. the persona bound to that conversation, and the model it implies;
 *   3. the per-conversation model/effort overrides (else the global prefs);
 *   4. the memory tiers, injected as a `<memory_context>` block.
 *
 * The pet's chat panel used to skip all four and send the raw prompt with
 * global preferences, so the same conversation could behave differently
 * depending on which surface sent the turn. This module is the one main-side
 * implementation of that envelope. The pet path calls it; the renderer path
 * keeps its own renderer-side assembly (it cannot be imported across the
 * process/tsconfig boundary), and `.scratch/wave55/parity/` proves the two
 * produce byte-identical output for the same inputs.
 *
 * Deliberately Electron-free: prefs, cwd, memory and the locale are passed in,
 * so a plain Node harness can exercise the exact code production runs.
 */

export type UiLocale = 'en' | 'zh-CN'
export type EffortLevel = 'auto' | 'low' | 'medium' | 'high' | 'max'
export type TurnOutputStyle = 'default' | 'explanatory' | 'learning'

export interface PersonaLike {
  id?: unknown
  name?: unknown
  model?: unknown
  systemPrompt?: unknown
  presetKey?: unknown
  outputStyle?: unknown
}

/**
 * The parts of the renderer's preference object this assembly reads. Every
 * field is `unknown` because prefs cross a process boundary and can be older,
 * hand-edited or absent; the resolvers below apply the same defaults the
 * renderer's `DEFAULT_PREFS` merge applies.
 */
export interface TurnPrefsLike {
  model?: unknown
  workingDir?: unknown
  systemPrompt?: unknown
  appendSystemPrompt?: unknown
  outputStyle?: unknown
  systemPresence?: unknown
  displayName?: unknown
  personas?: unknown
  effortLevel?: unknown
  memories?: unknown
}

/** Per-conversation choices the renderer owns and persists in localStorage. */
export interface TurnOverrides {
  /** Persona bound to this conversation (`aipa:session-persona:<id>`). */
  personaId?: string
  /** Explicit model pick (`aipa:session-model:<id>`), outranks the persona. */
  modelOverride?: string
  /** Explicit effort pick (`aipa:session-effort:<id>`), outranks the global. */
  effortOverride?: string
  /** The renderer's transient "temporary system prompt", when set. */
  tempSystemPrompt?: string | null
}

export interface MemoryUnreadableLike {
  path: string
  scope?: 'global' | 'project'
  reason?: string
  [key: string]: unknown
}

export interface MemorySourceLike {
  path?: string
  label?: string
  tier: string
  chars: number
  truncated: boolean
  omitted: boolean
  deletable: boolean
  console: boolean
}

/** The canonical assembler's result, structurally (main and renderer agree). */
export interface MemoryContextLike {
  text?: unknown
  applied?: unknown
  omitted?: unknown
  used?: unknown
  unreadable?: unknown
  sources?: unknown
}

/** What one turn was handed as context. Mirrors the renderer's receipt shape. */
export interface MemoryReceipt {
  applied: string[]
  omitted: string[]
  used: Record<string, number>
  chars: number
  text: string
  unreadable: MemoryUnreadableLike[]
  sources?: MemorySourceLike[]
  failed?: string
}

export interface PersonaTurnSettings {
  personaId?: string
  missing: boolean
  model: string
  systemPrompt: string
  outputStyle: TurnOutputStyle | string
}

export interface ComposeTurnInput {
  /** The user's raw prompt. */
  prompt: string
  prefs: TurnPrefsLike
  /**
   * The conversation's folder, as the renderer's `resolveWorkingDir` decides it
   * (tab override, then global pref), or the task directory for a task turn. No
   * home fallback: the presence block and the memory read must not describe a
   * folder the turn will not use.
   */
  cwd: string
  /** Last-resort spawn folder when `cwd` is empty (renderer's `fsGetHome`). */
  homeDir?: string
  overrides?: TurnOverrides
  locale?: UiLocale
  /** Canonical memory assembler output; null/undefined means "none". */
  memory?: MemoryContextLike | null
  /**
   * Set when assembly failed. The renderer reports this on the user's row and
   * sends the prompt without memory; the turn still runs.
   */
  memoryFailure?: string
  /**
   * The bounded `<standing_intents>` block for this turn, already wrapped by
   * the caller ('' when nothing matched). Event-conditioned reminders sit
   * after memory and before capability instructions: they are context about
   * what the user asked to hear, not a skill and not a permission.
   */
  standingIntentsText?: string
  /**
   * The equipped skills' instructions, already wrapped by the caller. Absent
   * for the renderer path and for a loadout with no skills, which keeps the
   * renderer/main parity proof byte-identical for that case.
   */
  skillInstructions?: string
  /**
   * The equipped workflow blocks, already wrapped by the caller (`Workflow:
   * <name>` + ordered steps). Empty for the renderer path and a loadout with
   * no workflows.
   */
  workflowInstructions?: string
  /**
   * The equipped expert blocks, already wrapped by the caller (`Expert: <name>`
   * + system prompt). Empty for the renderer path and a loadout with no
   * experts.
   */
  expertInstructions?: string
  /**
   * The resolved department agent prefix for a task conversation, already
   * built by `resolveTaskAgent` (persona prompt, output style, department
   * context, handbook and experience). When set it replaces the persona prompt
   * section so the same agent text is not sent twice; the persona setting still
   * decides the model. Empty/absent for every non-task turn, which keeps the
   * renderer parity bytes untouched.
   */
  departmentAgentPrefix?: string
  /** Injected for deterministic harness output. */
  now?: Date
  /**
   * The renderer resolves a preset persona's prompt with `getT()(presetKey)`.
   * Production supplies the same flattened-locale lookup; the default (key
   * itself) matches a missing translation.
   */
  resolvePresetPrompt?: (presetKey: string) => string
}

export interface TurnAssembly {
  /** The exact string to send: system prefix + raw prompt (raw for `/compact`). */
  prompt: string
  /** `parts.join('\n\n') + '\n\n'`, or '' when nothing is prefixed. */
  systemPrefix: string
  systemPromptParts: string[]
  memoryText: string
  /** The bounded reminder block, '' when nothing matched. */
  standingIntentsText: string
  receipt: MemoryReceipt | null
  /** The folder the engine will be spawned in (home fallback applied). */
  cwd: string
  /** The pre-fallback folder the envelope describes. */
  earlyCwd: string
  model: string
  /** Omitted for `auto`, exactly like `effortSendField`. */
  effort?: EffortLevel
  personaId?: string
  personaMissing: boolean
  compact: boolean
}

const OUTPUT_STYLE_PROMPTS: Record<string, string> = {
  explanatory:
    'You are in Explanatory mode. After providing your main response, add an "Insight" callout block that explains the reasoning behind key decisions or provides deeper context.',
  learning:
    'You are in Step-by-Step Learning mode. Break down complex topics into clear, numbered steps. After explaining a concept, add a "Practice" block that challenges the user to try something.',
}

const EFFORT_SET = new Set<string>(['auto', 'low', 'medium', 'high', 'max'])
const MAX_RECEIPT_SOURCES = 200

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : []
}

function numberRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(value)) return out
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number' && Number.isFinite(item)) out[key] = item
  }
  return out
}

function unreadableArray(value: unknown): MemoryUnreadableLike[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is MemoryUnreadableLike =>
    Boolean(entry) && typeof entry === 'object' && typeof (entry as { path?: unknown }).path === 'string',
  )
}

// ── Persona and model/effort selection ──────────────────────────────────────

/**
 * The persona bound to this conversation, mirrored from the renderer's
 * `resolvePersonaTurnSettings`.
 *
 * Model precedence: explicit session override > persona model > global pref.
 * The persona's output style wins over the global when the persona names one,
 * including the explicit `'default'` (which suppresses the global style).
 *
 * Preset prompts are resolved through `resolvePresetPrompt`, which the renderer
 * calls as `getT()(presetKey)`. The default resolver returns the key itself,
 * matching the renderer's `?? key` fallback for a missing translation.
 */
export function resolvePersonaTurnSettings(
  prefs: TurnPrefsLike,
  sessionPersonaId: string | undefined,
  resolvePresetPrompt: (presetKey: string) => string = (key) => key,
  sessionModelOverride?: string,
): PersonaTurnSettings {
  const personas: PersonaLike[] = Array.isArray(prefs.personas) ? prefs.personas as PersonaLike[] : []
  const persona = sessionPersonaId
    ? personas.find((candidate) => candidate && candidate.id === sessionPersonaId)
    : undefined
  const missing = Boolean(sessionPersonaId && !persona)

  const presetKey = persona ? nonEmpty(persona.presetKey) : undefined
  const systemPrompt = persona
    ? (presetKey ? resolvePresetPrompt(presetKey) : text(persona.systemPrompt))
    : text(prefs.systemPrompt)

  const personaStyle = persona && typeof persona.outputStyle === 'string' ? persona.outputStyle : undefined
  const globalStyle = typeof prefs.outputStyle === 'string' ? prefs.outputStyle : undefined

  return {
    personaId: persona && typeof persona.id === 'string' ? persona.id : undefined,
    missing,
    model: resolveEffectiveModel(text(prefs.model), persona ? text(persona.model) || undefined : undefined, sessionModelOverride),
    systemPrompt,
    outputStyle: personaStyle || globalStyle || 'default',
  }
}

/** `override || persona || global`, with an empty string meaning "not set". */
export function resolveEffectiveModel(
  globalModel: string,
  personaModel: string | undefined,
  override: string | undefined,
): string {
  return override || personaModel || globalModel || ''
}

/** Anything unrecognised means "let the engine decide". */
export function normalizeEffort(value: unknown): EffortLevel {
  return typeof value === 'string' && EFFORT_SET.has(value) ? value as EffortLevel : 'auto'
}

/** Session override first; `'auto'` is the absence of an override. */
export function resolveEffectiveEffort(globalEffort: unknown, override: unknown): EffortLevel {
  const normalized = normalizeEffort(override)
  if (override && normalized !== 'auto') return normalized
  return normalizeEffort(globalEffort)
}

/** `'auto'` is not sent: the engine chooses. */
export function effortSendField(effort: EffortLevel): { effort?: EffortLevel } {
  return effort === 'auto' ? {} : { effort }
}

// ── System prefix ───────────────────────────────────────────────────────────

export interface ComposeSystemPromptInput {
  prefs: TurnPrefsLike
  persona: PersonaTurnSettings
  memoryContext: string
  /** Bounded `<standing_intents>` reminders, placed after memory. */
  standingIntents?: string
  skillInstructions?: string
  workflowInstructions?: string
  expertInstructions?: string
  departmentHandbook?: string
  cwd: string
  appendSystemPrompt?: string | null
  now?: Date
}

/**
 * The system-prompt parts prepended to the user message. Order matters:
 * presence, persona/custom prompt, output style, memory, standing-intent
 * reminders, equipped skills, equipped workflows, equipped experts, department
 * handbook, appended prompt. Byte-identical to the renderer's
 * `composeSystemPromptParts` when both are given the same inputs (the renderer
 * has no equipped-capability inputs).
 */
export function composeSystemPromptParts(input: ComposeSystemPromptInput): string[] {
  const {
    prefs, persona, memoryContext, standingIntents, skillInstructions,
    workflowInstructions, expertInstructions, departmentHandbook, cwd, appendSystemPrompt,
  } = input
  const parts: string[] = []

  if (prefs.systemPresence !== false) {
    const now = input.now ?? new Date()
    const dateStr = now.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
    const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unknown'
    const presenceParts = [`Current date: ${dateStr}`, `Current time: ${timeStr} (${tz})`]
    if (cwd) {
      presenceParts.push(`Working directory: ${cwd}`)
    } else if (typeof prefs.workingDir === 'string' && prefs.workingDir) {
      presenceParts.push(`Working directory: ${prefs.workingDir}`)
    }
    if (typeof prefs.displayName === 'string' && prefs.displayName) {
      presenceParts.push(`User name: ${prefs.displayName}`)
    }
    parts.push(`<system_context>\n${presenceParts.join('\n')}\n</system_context>`)
  }

  if (persona.systemPrompt?.trim()) {
    parts.push(persona.systemPrompt.trim())
  }

  if (persona.outputStyle !== 'default') {
    const stylePrompt = OUTPUT_STYLE_PROMPTS[persona.outputStyle]
    if (stylePrompt) {
      parts.push(`<output_style>\n${stylePrompt}\n</output_style>`)
    }
  }

  if (memoryContext.trim()) {
    parts.push(memoryContext.trim())
  }

  // Event-conditioned reminders belong with context, not capability: after
  // the memory block and before the equipped skills. The matcher only returns
  // intents whose trigger appeared in this prompt, so a turn with no match
  // adds nothing at all.
  if (standingIntents?.trim()) {
    parts.push(standingIntents.trim())
  }

  // Equipped skills are capability instructions, not memory: they sit after
  // the memory block and before the department handbook, and only the main
  // turn assembly supplies them (see turn-context.ts).
  if (skillInstructions?.trim()) {
    parts.push(skillInstructions.trim())
  }

  // Workflows and experts are the same kind of capability: they describe how
  // the turn should act, so they follow the skills and precede any handbook.
  // Every engine receives this identical prefix; none of them is special-cased.
  if (workflowInstructions?.trim()) {
    parts.push(workflowInstructions.trim())
  }

  if (expertInstructions?.trim()) {
    parts.push(expertInstructions.trim())
  }

  if (departmentHandbook?.trim()) {
    parts.push(departmentHandbook.trim())
  }

  if (appendSystemPrompt?.trim()) {
    parts.push(appendSystemPrompt.trim())
  }

  return parts
}

// ── Memory receipt ──────────────────────────────────────────────────────────

/**
 * Validate one provenance entry exactly as the renderer's `memoryReceipt.ts`
 * does. Deletion is re-derived from the path rather than trusted.
 */
function normalizeMemorySource(value: unknown): MemorySourceLike | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.tier !== 'string' || raw.tier.trim() === '') return null
  if (typeof raw.chars !== 'number' || !Number.isFinite(raw.chars) || raw.chars < 0) return null
  if (typeof raw.truncated !== 'boolean' || typeof raw.omitted !== 'boolean') return null
  if (typeof raw.deletable !== 'boolean' || typeof raw.console !== 'boolean') return null

  const filePath = typeof raw.path === 'string' && raw.path.trim() !== '' ? raw.path : undefined
  const label = typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label : undefined
  if (Boolean(filePath) === Boolean(label)) return null

  const deletable = raw.deletable === true
    && filePath !== undefined
    && (raw.tier === 'globalStructured' || raw.tier === 'projectStructured')
    && /(^|[/\\])memory[/\\][^/\\]+\.md$/.test(filePath)

  return {
    ...(filePath ? { path: filePath } : {}),
    ...(label ? { label } : {}),
    tier: raw.tier,
    chars: raw.chars,
    truncated: raw.truncated,
    omitted: raw.omitted,
    deletable,
    console: raw.console,
  }
}

function summarizeSources(value: unknown, tiers: Set<string>, blockChars: number): MemorySourceLike[] {
  if (!Array.isArray(value)) return []
  const sources: MemorySourceLike[] = []
  for (const item of value.slice(0, MAX_RECEIPT_SOURCES)) {
    const source = normalizeMemorySource(item)
    if (!source) continue
    if (tiers.size > 0 && !tiers.has(source.tier)) continue
    // An omitted source reached no prompt; it cannot claim characters.
    if (source.omitted && source.chars !== 0) continue
    sources.push(source)
  }
  const contributed = sources.reduce((sum, source) => sum + (source.omitted ? 0 : source.chars), 0)
  if (contributed > blockChars) return []
  return sources
}

/**
 * Turn one canonical assembler result into the block and the receipt the row
 * may show. Byte-identical to the renderer's `assembleTurnMemoryForSend`.
 */
export function buildMemoryReceipt(
  result: MemoryContextLike | null | undefined,
): { text: string; receipt: MemoryReceipt | null } {
  const memoryText = typeof result?.text === 'string' ? result.text : ''
  const applied = stringArray(result?.applied)
  const omitted = stringArray(result?.omitted)
  const used = numberRecord(result?.used)
  const unreadable = unreadableArray(result?.unreadable)
  const sources = summarizeSources(
    (result as { sources?: unknown } | null | undefined)?.sources,
    new Set([...applied, ...omitted]),
    memoryText.length,
  )

  const receipt: MemoryReceipt = {
    applied,
    omitted,
    used,
    chars: memoryText.length,
    text: memoryText,
    unreadable,
    ...(sources.length > 0 ? { sources } : {}),
  }

  const empty = applied.length === 0
    && omitted.length === 0
    && memoryText.trim() === ''
    && unreadable.length === 0
  return { text: memoryText, receipt: empty ? null : receipt }
}

/** The receipt a failed assembly produces: no text, an honest reason. */
export function failedMemoryReceipt(message: string): { text: string; receipt: MemoryReceipt } {
  return {
    text: '',
    receipt: {
      applied: [],
      omitted: [],
      used: {},
      chars: 0,
      text: '',
      unreadable: [],
      failed: message || 'memory assembly failed',
    },
  }
}

// ── Assembly ────────────────────────────────────────────────────────────────

/**
 * Build the exact prompt envelope one turn sends.
 *
 * `/compact` reaches the main process verbatim (it maps to
 * `thread/compact/start`), so it skips the envelope — a prepended prefix would
 * hide the slash command. Model, effort and folder are still resolved.
 */
export function composeTurnAssembly(input: ComposeTurnInput): TurnAssembly {
  const overrides = input.overrides ?? {}
  const compact = /^\/compact\b/.test(input.prompt.trim())
  const earlyCwd = text(input.cwd)
  const cwd = earlyCwd || text(input.homeDir)
  const persona = resolvePersonaTurnSettings(
    input.prefs,
    overrides.personaId,
    input.resolvePresetPrompt,
    overrides.modelOverride,
  )
  const effortLevel = resolveEffectiveEffort(input.prefs.effortLevel, overrides.effortOverride)

  if (compact) {
    return {
      prompt: input.prompt,
      systemPrefix: '',
      systemPromptParts: [],
      memoryText: '',
      standingIntentsText: '',
      receipt: null,
      cwd,
      earlyCwd,
      model: persona.model,
      ...effortSendField(effortLevel),
      ...(persona.personaId ? { personaId: persona.personaId } : {}),
      personaMissing: persona.missing,
      compact: true,
    }
  }

  const memory = input.memoryFailure
    ? failedMemoryReceipt(input.memoryFailure)
    : buildMemoryReceipt(input.memory)

  const standingIntentsText = input.standingIntentsText?.trim() ?? ''
  const departmentAgentPrefix = text(input.departmentAgentPrefix).trim()
  // A task conversation sends the department agent's resolved prefix in the
  // persona slot: it already carries the persona prompt and output style plus
  // the department context/handbook/experience blocks. `default` suppresses
  // the global output style so the prefix is the only style instruction.
  const promptPersona: PersonaTurnSettings = departmentAgentPrefix
    ? { ...persona, systemPrompt: departmentAgentPrefix, outputStyle: 'default' }
    : persona
  const systemPromptParts = composeSystemPromptParts({
    prefs: input.prefs,
    persona: promptPersona,
    memoryContext: memory.text,
    standingIntents: standingIntentsText,
    skillInstructions: input.skillInstructions,
    workflowInstructions: input.workflowInstructions,
    expertInstructions: input.expertInstructions,
    cwd: earlyCwd,
    appendSystemPrompt: overrides.tempSystemPrompt || text(input.prefs.appendSystemPrompt),
    now: input.now,
  })
  const systemPrefix = systemPromptParts.length > 0
    ? systemPromptParts.join('\n\n') + '\n\n'
    : ''

  return {
    prompt: systemPrefix + input.prompt,
    systemPrefix,
    systemPromptParts,
    memoryText: memory.text,
    standingIntentsText,
    receipt: memory.receipt,
    cwd,
    earlyCwd,
    model: persona.model,
    ...effortSendField(effortLevel),
    ...(persona.personaId ? { personaId: persona.personaId } : {}),
    personaMissing: persona.missing,
    compact: false,
  }
}

/** Resolve the interface locale the same way the renderer's i18n provider does. */
export function resolveUiLocale(language: unknown, systemLocale: unknown): UiLocale {
  if (language === 'en') return 'en'
  if (language === 'zh-CN') return 'zh-CN'
  const stored = typeof language === 'string' ? language.trim().toLowerCase().replace(/_/g, '-') : ''
  // The renderer's locale catalogs ship en and zh-CN only; Traditional Chinese
  // reuses the zh-CN copy rather than falling back to English.
  if (stored === 'zh' || stored.startsWith('zh-')) return 'zh-CN'
  return String(systemLocale ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}
