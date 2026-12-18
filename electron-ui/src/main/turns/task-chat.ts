/**
 * Pure helpers for a task conversation started or continued from the pet chat.
 *
 * The chat surface sends one prompt at a time through `pet-chat:send`; a task
 * start also carries the task id in its directive, and a continuation finds
 * the task through its linked session. These helpers turn those facts into the
 * three decisions the send path makes — which task, which overrides and which
 * link record — without touching Electron, so the rules can be exercised by a
 * plain Node harness.
 */
import { modelFamilyOf } from '../engines/model-family'
import type { TaskAgent } from '../org/task-agent'
import type { TurnOverrides } from './turn-assembly'

/** The task-store id alphabet (`task-<uuid>`), never a path. */
export const TASK_CHAT_TASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

export interface TaskChatTaskLike {
  id: string
  directory?: string
  departmentId?: string | null
  routingReason?: string
  sessions?: readonly unknown[]
}

/**
 * The task a pet chat turn belongs to, if any: an explicit task id from the
 * start directive wins, otherwise the task linked to the followed session. A
 * malformed or missing id resolves to null, leaving an ordinary conversation.
 */
export function resolveTaskChatTask<T extends TaskChatTaskLike>(input: {
  requestedTaskId?: unknown
  sessionId?: string | null
  getTaskById: (id: string) => T | null
  findTaskBySessionId?: (sessionId: string) => { id: string } | null
}): T | null {
  try {
    const explicitId = typeof input.requestedTaskId === 'string' ? input.requestedTaskId.trim() : ''
    if (explicitId && TASK_CHAT_TASK_ID_RE.test(explicitId)) {
      const task = input.getTaskById(explicitId)
      if (task) return task
    }
    if (input.sessionId && input.findTaskBySessionId) {
      const linked = input.findTaskBySessionId(input.sessionId)
      if (linked) return input.getTaskById(linked.id)
    }
  } catch {
    // An unreadable task store must not stop the user's turn.
  }
  return null
}

/**
 * The per-conversation overrides for a task chat turn.
 *
 * A task's department persona plays the conversation and outranks the active
 * default persona and any older binding. Its preferred model only replaces the
 * equipped model when it belongs to the selected engine's family — a preset
 * Claude id must not be sent to Codex just because a desk chose it. An explicit
 * per-conversation model override still wins.
 */
export function taskChatTurnOverrides(input: {
  agent: TaskAgent | null
  overrides: TurnOverrides
  selectedEngineId: string
  equippedModel: string
}): TurnOverrides {
  const overrides: TurnOverrides = { ...input.overrides }
  const persona = input.agent?.persona
  if (!persona) return overrides
  overrides.personaId = persona.id
  if (!overrides.modelOverride && persona.model) {
    let sameFamily = false
    try {
      sameFamily = modelFamilyOf(persona.model) === input.selectedEngineId
    } catch {
      sameFamily = false
    }
    if (!sameFamily) {
      const fallback = input.equippedModel.trim()
      if (fallback) overrides.modelOverride = fallback
    }
  }
  return overrides
}

/** The system prefix for a task chat turn: the resolved department agent. */
export function taskChatAgentPrefix(agent: TaskAgent | null): string | undefined {
  const prefix = typeof agent?.promptPrefix === 'string' ? agent.promptPrefix.trim() : ''
  return prefix ? prefix : undefined
}

export interface TaskChatLinkTarget {
  taskId: string
  purpose: 'dispatch' | 'followup'
  personaId?: string
}

/**
 * What a successful turn on this task records: the first conversation is the
 * dispatch, later ones (a fresh Start on a task that already has conversations)
 * are follow-ups, with the acting department persona alongside.
 */
export function taskChatLinkTarget(task: TaskChatTaskLike, agent: TaskAgent | null): TaskChatLinkTarget {
  const personaId = agent?.persona?.id
  return {
    taskId: task.id,
    purpose: (task.sessions?.length ?? 0) > 0 ? 'followup' : 'dispatch',
    ...(personaId ? { personaId } : {}),
  }
}

/**
 * The exact `linkTaskSession` call for one completed conversation. The session
 * id is the engine's thread id reported by the result event, never the bridge
 * id that only lives for the turn.
 */
export function taskChatLinkForSession(
  target: TaskChatLinkTarget,
  sessionId: string,
): { taskId: string; input: { sessionId: string; purpose: 'dispatch' | 'followup'; personaId?: string } } | null {
  if (typeof sessionId !== 'string' || !sessionId) return null
  return {
    taskId: target.taskId,
    input: {
      sessionId,
      purpose: target.purpose,
      ...(target.personaId ? { personaId: target.personaId } : {}),
    },
  }
}

/** Convenience wrapper: the link call for a task + agent + session id. */
export function taskChatSessionLink(
  task: TaskChatTaskLike,
  agent: TaskAgent | null,
  sessionId: string,
): { taskId: string; input: { sessionId: string; purpose: 'dispatch' | 'followup'; personaId?: string } } | null {
  return taskChatLinkForSession(taskChatLinkTarget(task, agent), sessionId)
}

/**
 * A completed turn, across the engines' result vocabularies: Codex emits
 * `outcome: 'completed'`, Claude-style engines `subtype: 'success'`. Stopped,
 * failed and unreported turns never become a task's conversation.
 */
export function taskChatResultCompleted(record: Record<string, unknown>): boolean {
  const outcome = typeof record.outcome === 'string' ? record.outcome : ''
  if (outcome) return outcome === 'completed' || outcome === 'success'
  const status = typeof record.status === 'string' ? record.status : ''
  if (status) return status === 'completed' || status === 'success'
  const subtype = typeof record.subtype === 'string' ? record.subtype : ''
  return subtype === 'success' || subtype === 'completed'
}

/**
 * The conversation id a result reports: the engine's thread id (Codex maps
 * `codexThreadId` to `claudeSessionId` on the wire, Claude reports
 * `claudeSessionId`), falling back to the bridge id only for engines that
 * expose no thread id at all.
 */
export function taskChatResultSessionId(record: Record<string, unknown>, bridgeSessionId: string): string {
  const thread = record.codexThreadId ?? record.threadId ?? record.claudeSessionId
  if (typeof thread === 'string' && thread.trim()) return thread.trim()
  return typeof bridgeSessionId === 'string' ? bridgeSessionId.trim() : ''
}
