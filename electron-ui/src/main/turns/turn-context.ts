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
import path from 'path'
import { getAllPrefs, getRawPref } from '../config/config-manager'
import { assembleMemoryContext, type PersonalMemoryLike } from '../sessions/memory-context'
import { buildStandingIntentsBlock, matchStandingIntents } from '../memory/standing-intents'
import { codexSessionCwd } from '../codex/codex-session-reader'
import { claudeSessionCwd } from '../sessions/session-reader'
import { loadLocale } from '../automation/workflow-plan'
import { readSkillPrompt } from '../automation/skill-action'
import { listSkills } from '../ipc/skills-handlers'
import {
  MAX_EQUIPPED_ITEMS,
  makeSkillId,
  parseSkillId,
  readSkillLoadout,
} from '../skills/skill-loadout'
import {
  expertRecords,
  equippedExperts,
  equippedWorkflows,
  workflowRecords,
} from '../skills/loadout-catalogues'
import {
  buildEquippedExpertsBlock,
  buildEquippedWorkflowsBlock,
  composeCapabilityInstructions,
  type SkillCatalogEntry,
} from '../skills/skill-prompt'
import { createLogger } from '../utils/logger'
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
  /**
   * The conversation's folder when the caller has already decided it (a task
   * conversation runs in its task directory, for the first turn and every
   * continuation). Wins over the recorded session folder and the global
   * preference so `<system_context>` and the memory read describe the folder
   * the engine will actually run in. Callers validate it with `safePath` first;
   * absent for ordinary chats, which keep the recorded/global resolution.
   */
  cwd?: string
  overrides?: TurnOverrides
  /**
   * The resolved department agent prefix for a task conversation (built by
   * `resolveTaskAgent`). Absent for ordinary chats, which stay byte-identical
   * to the renderer assembly.
   */
  departmentAgentPrefix?: string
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

const log = createLogger('turns:skills')

function homeDir(): string {
  try { return os.homedir() } catch { return '' }
}

function personalMemories(prefs: TurnPrefsLike): PersonalMemoryLike[] {
  return Array.isArray(prefs.memories) ? prefs.memories as PersonalMemoryLike[] : []
}

/**
 * The capability sections of a turn: skills, workflows and experts.
 *
 * The loadout is durable state, not a renderer preference, so it is read here
 * on every turn. Skill rows come from `listSkills`, the same scan the equipment
 * screen paints, which is what lets `available` and `missing` agree between the
 * UI and the prompt. An equipped skill that is unavailable is excluded from
 * the prompt and explained in the log only: the user already sees the locked
 * card and its reason, and a model neither needs nor can act on it.
 *
 * Workflows and experts are read from the same `prefs.workflows` /
 * `prefs.personas` arrays their editors write, and resolved by the equipped
 * ids in equip order. An id removed from the store is skipped (the load
 * handler prunes it on the next open). Each section fails closed: a read error
 * in one section never blocks the turn or the other sections.
 */
function capabilityPromptSections(): { skills: string; workflows: string; experts: string } {
  let skills = ''
  try {
    const rows = listSkills()
    const loadout = readSkillLoadout()
    const byId = new Map(rows.map(row => [makeSkillId(row.source, row.skillDir), row]))

    // Personal before project, then name and folder: the same deterministic
    // order the equipment inventory uses, so two turns with the same files send
    // identical bytes.
    const catalog: SkillCatalogEntry[] = rows
      .filter(row => row.available)
      .sort((a, b) => {
        if (a.source !== b.source) return a.source === 'personal' ? -1 : 1
        const byName = a.name.localeCompare(b.name)
        return byName !== 0 ? byName : a.dirPath.localeCompare(b.dirPath)
      })
      .map(row => ({
        name: row.name,
        description: row.description,
        path: path.join(row.dirPath, 'SKILL.md'),
      }))

    const bodies: string[] = []
    for (const id of loadout.equippedSkills) {
      if (typeof id !== 'string') continue
      const parts = parseSkillId(id)
      if (!parts) continue
      const row = byId.get(makeSkillId(parts.source, parts.dir))
      if (!row) {
        log.info(`equipped skill ${id} is no longer installed; skipped for this turn`)
        continue
      }
      if (!row.available) {
        log.info(`equipped skill ${id} is unavailable (${row.missing.join(', ')}); skipped for this turn`)
        continue
      }
      if (bodies.length >= MAX_EQUIPPED_ITEMS) break
      const read = readSkillPrompt(parts, undefined)
      if (read.ok && read.prompt.trim()) bodies.push(read.prompt.trim())
      else log.info(`equipped skill ${id} could not be read; skipped for this turn`)
    }

    skills = composeCapabilityInstructions({ catalog, bodies })
  } catch (err) {
    log.info('could not assemble skill section; sent without it:', String(err))
  }

  let workflows = ''
  try {
    const loadout = readSkillLoadout()
    const equipped = equippedWorkflows(workflowRecords(getRawPref('workflows')), loadout.equippedWorkflows)
    workflows = buildEquippedWorkflowsBlock(equipped)
  } catch (err) {
    log.info('could not assemble workflow section; sent without it:', String(err))
  }

  let experts = ''
  try {
    const loadout = readSkillLoadout()
    const equipped = equippedExperts(expertRecords(getRawPref('personas')), loadout.equippedExperts)
    experts = buildEquippedExpertsBlock(equipped)
  } catch (err) {
    log.info('could not assemble expert section; sent without it:', String(err))
  }

  return { skills, workflows, experts }
}

/**
 * The standing-intent reminders this prompt triggers, already wrapped.
 *
 * `/compact` is housekeeping, not a conversational turn: it must not consume
 * a reminder's fire. Any read/write failure answers '' — a reminder is never
 * a precondition for sending the user's message.
 */
function standingIntentBlockForPrompt(prompt: string, now?: Date): string {
  if (/^\/compact\b/.test(prompt.trim())) return ''
  try {
    return buildStandingIntentsBlock(matchStandingIntents(prompt, now))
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
  // An explicit folder (a task's directory) outranks both: task turns describe
  // the task folder even when no rollout exists yet or the active chat tab
  // points elsewhere.
  const explicitCwd = typeof request.cwd === 'string' ? request.cwd.trim() : ''
  const recordedCwd = explicitCwd || resolveSessionCwd(sessionId || request.cwdSessionId)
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

  const capabilities = capabilityPromptSections()
  return composeTurnAssembly({
    prompt: request.prompt,
    prefs,
    cwd: earlyCwd,
    homeDir: homeDir(),
    overrides: request.overrides,
    locale,
    memory,
    standingIntentsText: standingIntentBlockForPrompt(request.prompt, request.now),
    skillInstructions: capabilities.skills,
    workflowInstructions: capabilities.workflows,
    expertInstructions: capabilities.experts,
    ...(request.departmentAgentPrefix ? { departmentAgentPrefix: request.departmentAgentPrefix } : {}),
    now: request.now,
    resolvePresetPrompt: makePresetPromptResolver(locale),
  })
}
