/**
 * Production wiring for `turn-assembly.ts`.
 *
 * The pure module decides the envelope; this file supplies the four things it
 * cannot read by itself in the main process:
 *
 *   - preferences (the same electron-store document the renderer hydrates);
 *   - the conversation's folder (from its rollout, so a turn resumed from the
 *     pet lands where the chat surface would have put it);
 *   - the canonical memory assembler's result;
 *   - the interface locale (for preset persona prompts).
 *
 * Keeping the Electron/fs reads here leaves `turn-assembly.ts` bundleable by a
 * plain Node harness, which is how the renderer-parity proof runs the exact
 * production code rather than a copy.
 */
import { app } from 'electron'
import os from 'os'
import { getAllPrefs, getRawPref } from '../config/config-manager'
import { assembleMemoryContext, type PersonalMemoryLike } from '../sessions/memory-context'
import { codexSessionCwd } from '../codex/codex-session-reader'
import { claudeSessionCwd } from '../sessions/session-reader'
import { loadLocale } from '../automation/workflow-plan'
import { readSkillPrompt } from '../automation/skill-action'
import { parseSkillId, readSkillLoadout } from '../skills/skill-loadout'
import {
  composeTurnAssembly,
  resolveUiLocale,
  type ComposeTurnInput,
  type TurnAssembly,
  type TurnOverrides,
  type TurnPrefsLike,
  type UiLocale,
} from './turn-assembly'

export interface AssembleTurnRequest {
  prompt: string
  /** The conversation this turn continues; null/undefined for a new one. */
  sessionId?: string | null
  /**
   * The conversation whose folder a *new* conversation should inherit. The
   * renderer's Ctrl+N keeps the tab's folder, so a panel "new session" asks for
   * the same thing; omit to fall back to the global preference.
   */
  cwdSessionId?: string | null
  overrides?: TurnOverrides
  now?: Date
}

/**
 * The prefs document, read through the same store the renderer hydrates from.
 *
 * The renderer merges this over `DEFAULT_PREFS`, so a value it has never stored
 * still has a default there. `model` is the one default the assembly reads as a
 * string (`o4-mini`); every other field's fallback is applied by the resolvers.
 */
export function readTurnPrefs(): TurnPrefsLike {
  try {
    const prefs = getAllPrefs() as unknown as TurnPrefsLike
    return typeof prefs.model === 'string' ? prefs : { ...prefs, model: 'o4-mini' }
  } catch {
    return { model: 'o4-mini' }
  }
}

/** Resolve the interface locale the renderer's i18n provider is showing. */
export function currentUiLocale(): UiLocale {
  let systemLocale = ''
  try { systemLocale = app.getLocale() } catch { /* app not ready */ }
  return resolveUiLocale(getRawPref('language'), systemLocale)
}

/**
 * The renderer calls `getT()(persona.presetKey)`; this reproduces that flattened
 * lookup, including its `?? key` fallback. The key is passed through verbatim
 * (not prefixed with `persona.presetPrompt.`) because that is what the chat
 * path does today — the parity harness pins the two together.
 */
export function makePresetPromptResolver(locale: UiLocale): (presetKey: string) => string {
  const localized = loadLocale(locale)
  const english = loadLocale('en')
  return (presetKey: string): string => {
    const value = localized[presetKey] ?? english[presetKey]
    return typeof value === 'string' ? value : presetKey
  }
}

/** The recorded folder for a conversation, Codex first then Claude. */
export function resolveSessionCwd(sessionId: string | null | undefined): string {
  if (typeof sessionId !== 'string' || !sessionId) return ''
  try {
    const codex = codexSessionCwd(sessionId)
    if (codex && codex.trim()) return codex.trim()
  } catch { /* unreadable rollout: try the legacy store */ }
  try {
    const claude = claudeSessionCwd(sessionId)
    if (claude && claude.trim()) return claude.trim()
  } catch { /* unreadable transcript */ }
  return ''
}

function homeDir(): string {
  try { return os.homedir() } catch { return '' }
}

function personalMemories(prefs: TurnPrefsLike): PersonalMemoryLike[] {
  return Array.isArray(prefs.memories) ? prefs.memories as PersonalMemoryLike[] : []
}

/**
 * The instructions of the skills equipped on the Skills equipment screen.
 *
 * The loadout is durable state, not a renderer preference, so it is read here
 * on every turn. Each id is resolved against the same roots `skills:list`
 * paints; a skill that has been removed since the surface drew its card is
 * skipped (the load handler prunes it on the next open). A read failure must
 * never block the user's turn: `readSkillPrompt` answers a refusal, and this
 * function returns no block.
 */
function equippedSkillInstructions(): string {
  try {
    const loadout = readSkillLoadout()
    const blocks: string[] = []
    for (const id of loadout.skills) {
      if (typeof id !== 'string') continue
      const parts = parseSkillId(id)
      if (!parts) continue
      const read = readSkillPrompt(parts, undefined)
      if (read.ok && read.prompt.trim()) blocks.push(read.prompt.trim())
    }
    if (blocks.length === 0) return ''
    return `<equipped_skills>\n${blocks.join('\n\n')}\n</equipped_skills>`
  } catch {
    return ''
  }
}

/**
 * Assemble one user-facing turn: the same system prefix, memory block,
 * folder, model and effort a renderer send for that conversation would use.
 */
export async function assembleTurnForSend(request: AssembleTurnRequest): Promise<TurnAssembly> {
  const prefs = readTurnPrefs()
  const locale = currentUiLocale()
  const sessionId = typeof request.sessionId === 'string' && request.sessionId
    ? request.sessionId
    : ''

  // The renderer resolves the cwd from its tab first, then the global pref, and
  // only then asks for home. A recorded conversation's tab folder is the
  // folder the engine recorded, so the rollout is the honest main-side source.
  const recordedCwd = resolveSessionCwd(sessionId || request.cwdSessionId)
  const globalCwd = typeof prefs.workingDir === 'string' ? prefs.workingDir.trim() : ''
  const earlyCwd = recordedCwd || globalCwd

  // Memory is a bonus, never a precondition: a failed read sends the prompt
  // unchanged, exactly like the renderer's `memory:buildContext` handler.
  let memory: ComposeTurnInput['memory'] = null
  try {
    memory = await assembleMemoryContext({
      cwd: earlyCwd,
      personalMemories: personalMemories(prefs),
    })
  } catch {
    memory = { text: '', applied: [], omitted: [], used: {}, unreadable: [], sources: [] }
  }

  return composeTurnAssembly({
    prompt: request.prompt,
    prefs,
    cwd: earlyCwd,
    homeDir: homeDir(),
    overrides: request.overrides,
    locale,
    memory,
    skillInstructions: equippedSkillInstructions(),
    now: request.now,
    resolvePresetPrompt: makePresetPromptResolver(locale),
  })
}
