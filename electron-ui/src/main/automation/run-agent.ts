/**
 * Which agent played an unattended run — the receipt beside the handbook digest.
 *
 * A scheduled run resolves its agent in the runner (an explicit job/workflow
 * persona, or the default persona of the desk it is filed under). Until now
 * that choice existed only for the duration of the turn: after the run ended,
 * the history could say which handbook travelled but not which persona actually
 * answered. This module turns the same resolved inputs into a small bounded
 * digest stored on the run record, so a 03:00 run stays explainable afterwards.
 *
 * The precedence matches the runner and task dispatch exactly:
 *   1. an explicit binding (job override → workflow persona); a deleted or
 *      plain-assistant override suppresses the department persona rather than
 *      silently substituting one;
 *   2. otherwise the department's default persona, when the job is filed and
 *      the org store resolves one;
 *   3. otherwise no persona — and the reason says which absence it was.
 *
 * Only the persona id, its display name, the source and the reason are kept.
 * The persona prompt and the desk context are deliberately never copied into
 * the record: they can be long and are rebuilt from the stores on the next run.
 *
 * Pure and Electron-free so a plain Node harness can exercise every branch.
 */
import { ASSISTANT_PERSONA_ID, buildPersonaPromptPrefix } from './persona-plan'
import type { TaskAgent } from '../org/task-agent'
import type {
  AutomationAgentDigest,
  AutomationAgentReason,
  AutomationAgentSource,
  AutomationRunRequest,
} from './types'

/** A person id is an identity, not a document. */
export const MAX_RUN_AGENT_ID_CHARS = 200
/** A display name is a label; clip it like the handbook department name. */
export const MAX_RUN_AGENT_NAME_CHARS = 200

/** The only fields a digest may carry; everything else is rejected/ignored on restore. */
export const RUN_AGENT_SOURCES: AutomationAgentSource[] = ['workflow', 'department', 'none']
export const RUN_AGENT_REASONS: AutomationAgentReason[] = [
  'job-override',
  'workflow-binding',
  'department-default',
  'explicit-assistant',
  'no-department',
  'department-unknown',
  'department-no-persona',
  'persona-missing',
  'department-unavailable',
]

/** Which reasons a given source may name. Mirrors what resolve writes. */
const REASONS_BY_SOURCE: Record<AutomationAgentSource, AutomationAgentReason[]> = {
  workflow: ['job-override', 'workflow-binding'],
  department: ['department-default'],
  none: [
    'explicit-assistant',
    'no-department',
    'department-unknown',
    'department-no-persona',
    'persona-missing',
    'department-unavailable',
  ],
}

function oneLine(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

function boundedId(value: unknown): string | undefined {
  const text = oneLine(value)
  return text ? clip(text, MAX_RUN_AGENT_ID_CHARS) : undefined
}

function boundedName(value: unknown): string | undefined {
  const text = oneLine(value)
  return text ? clip(text, MAX_RUN_AGENT_NAME_CHARS) : undefined
}

/**
 * Whether the request already carries an explicit persona choice.
 *
 * The scheduler resolves a job override (including the reserved plain-assistant
 * override) or a workflow binding into `req.personaId` / `req.systemPrompt` /
 * `req.outputStyle`. A job-level `personaId` is also checked directly so a
 * deleted override or the plain-assistant override — which the scheduler
 * intentionally resolves to no persona — still counts as the user's explicit
 * choice rather than as "no binding, let the department agent play".
 */
export function hasExplicitRunPersona(req: AutomationRunRequest): boolean {
  const jobPersonaId = typeof req.job?.personaId === 'string' ? req.job.personaId.trim() : ''
  if (jobPersonaId) return true
  if (typeof req.personaId === 'string' && req.personaId.trim()) return true
  return Boolean(buildPersonaPromptPrefix(req.systemPrompt, req.outputStyle).trim())
}

/**
 * Build the receipt for one run from what the runner resolved.
 *
 * `agent` is the department agent resolved by `resolveTaskAgentForTask` (null
 * for an unfiled job or a failed read). Every branch returns a digest: silence
 * would make "no agent played" indistinguishable from "this build forgot to
 * record it".
 */
export function resolveRunAgentDigest(input: {
  req: Pick<AutomationRunRequest, 'job' | 'personaId' | 'personaName' | 'systemPrompt' | 'outputStyle'>
  agent: TaskAgent | null
}): AutomationAgentDigest {
  const { req, agent } = input
  const jobPersonaId = oneLine(req.job?.personaId)
  const reqPersonaId = boundedId(req.personaId)
  const reqPersonaName = boundedName(req.personaName)
  const hasPrompt = Boolean(buildPersonaPromptPrefix(req.systemPrompt, req.outputStyle).trim())

  // An explicit binding outranks the department default, exactly as the prompt
  // builder does. When the scheduler resolved the persona we have its id/name;
  // when it pointed at one that no longer exists we still know the id that was
  // requested, which is the honest answer to "why is there no agent?".
  if (jobPersonaId || reqPersonaId || hasPrompt) {
    if (reqPersonaId || hasPrompt) {
      const reason: AutomationAgentReason =
        jobPersonaId && jobPersonaId !== ASSISTANT_PERSONA_ID ? 'job-override' : 'workflow-binding'
      return {
        source: 'workflow',
        ...(reqPersonaId ? { personaId: reqPersonaId } : {}),
        ...(reqPersonaName ? { personaName: reqPersonaName } : {}),
        reason,
      }
    }
    if (jobPersonaId === ASSISTANT_PERSONA_ID) {
      return { source: 'none', reason: 'explicit-assistant' }
    }
    const missingId = boundedId(jobPersonaId)
    return {
      source: 'none',
      ...(missingId ? { personaId: missingId } : {}),
      reason: 'persona-missing',
    }
  }

  // No explicit binding: a resolved department default persona plays the run.
  if (agent?.persona) {
    const personaId = boundedId(agent.persona.id)
    if (personaId) {
      const personaName = boundedName(agent.persona.name) ?? personaId
      return {
        source: 'department',
        personaId,
        personaName,
        reason: 'department-default',
      }
    }
  }

  const departmentId = oneLine(req.job?.departmentId)
  if (!departmentId) return { source: 'none', reason: 'no-department' }
  if (!agent) return { source: 'none', reason: 'department-unavailable' }
  if (agent.reason === 'department-unknown') return { source: 'none', reason: 'department-unknown' }
  if (agent.reason === 'persona-missing') {
    const missingId = boundedId(agent.missingPersonaId)
    return {
      source: 'none',
      ...(missingId ? { personaId: missingId } : {}),
      reason: 'persona-missing',
    }
  }
  // `no-default-persona` (or any other non-persona outcome) means the desk
  // resolved without an agent. The desk context can still apply; no persona did.
  return { source: 'none', reason: 'department-no-persona' }
}

/**
 * Restore one persisted digest, or drop it.
 *
 * Same discipline as the handbook/memory digests: a malformed or contradictory
 * digest degrades to "not recorded" (the row stays silent) rather than letting
 * a hand-edited file claim an agent/source combination this build can never
 * produce. Unknown fields — including any prompt text someone might add — are
 * never copied back.
 */
export function normalizeAutomationAgentDigest(raw: unknown): AutomationAgentDigest | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const digest = raw as Record<string, unknown>
  if (typeof digest.source !== 'string' || !RUN_AGENT_SOURCES.includes(digest.source as AutomationAgentSource)) {
    return undefined
  }
  if (typeof digest.reason !== 'string' || !RUN_AGENT_REASONS.includes(digest.reason as AutomationAgentReason)) {
    return undefined
  }
  const source = digest.source as AutomationAgentSource
  const reason = digest.reason as AutomationAgentReason
  if (!REASONS_BY_SOURCE[source].includes(reason)) return undefined

  const personaId = boundedId(digest.personaId)
  const personaName = boundedName(digest.personaName)

  if (source === 'workflow') {
    // An explicit binding may be a prompt-only persona with no catalogue id;
    // when it does name one or the other, both are ordinary bounded strings.
    return {
      source,
      ...(personaId ? { personaId } : {}),
      ...(personaName ? { personaName } : {}),
      reason,
    }
  }

  if (source === 'department') {
    // A department agent always has both an id and a display name.
    if (!personaId || !personaName) return undefined
    return { source, personaId, personaName, reason }
  }

  // `none`: no persona name; an id is only meaningful for a missing persona.
  if (personaName) return undefined
  if (reason === 'persona-missing') {
    return {
      source,
      ...(personaId ? { personaId } : {}),
      reason,
    }
  }
  if (personaId) return undefined
  return { source, reason }
}
