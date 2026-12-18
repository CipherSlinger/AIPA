/**
 * The main-process driver for the self-organising pass.
 *
 * `org-organiser.ts` owns the rules; this module is the only place that reads
 * the tree and the task store, writes a structural change and records its Undo
 * snapshot. Keeping the two apart means the rules can be tested without a
 * filesystem or Electron.
 *
 * The pass is triggered twice:
 *   - once a day (at startup, then on a slow timer), gated by `lastRunAt`;
 *   - after a configurable number of completions, which bypasses the daily gate
 *     but never the per-pass bounds.
 */
import { getPref } from '../config/config-manager'
import { createLogger } from '../utils/logger'
import {
  readTaskStore,
  routeTask,
  type TaskRecord,
} from '../tasks/task-store'
import {
  readOrgStore,
  writeOrgStore,
  type OrgStoreDepartment,
  type OrgStoreDocument,
} from './org-store'
import {
  changeRecord,
  planOrgChanges,
  taskBefore,
  ORG_DAY_MS,
  ORG_DEFAULT_COMPLETION_EVERY,
  type OrganiserChange,
  type OrganiserDepartment,
  type OrganiserTask,
} from './org-organiser'
import {
  readOrgOrganiserState,
  writeOrgOrganiserState,
  type OrganiserChangeRecord,
  type OrganiserTaskBefore,
  type OrgOrganiserState,
} from './org-organiser-store'
import { onTaskCompleted } from './experience'
import { filingTokens } from './task-filing'
import { inheritedDepartmentPersonaId } from './task-agent'
import type { TaskCompletionListener } from './experience'

const log = createLogger('org-organiser-runtime')

/** A wake-up long enough that the daily gate is the only thing that matters. */
const RECHECK_MS = 6 * 60 * 60 * 1000
/** Past the first paint and the task load, before the user can be mid-edit. */
const FIRST_CHECK_MS = 3000

const TASK_STATUS_OPEN = new Set(['inbox', 'ready', 'assigned', 'in_progress', 'needs_you', 'done'])

function completionEvery(): number {
  const value = Number(getPref('orgOrganiserCompletionEvery'))
  if (!Number.isFinite(value)) return ORG_DEFAULT_COMPLETION_EVERY
  return Math.max(1, Math.min(100, Math.floor(value)))
}

function newDepartmentId(document: OrgStoreDocument, now: number): string {
  const base = `dept-${now}-${Math.random().toString(36).slice(2, 7)}`
  const ids = new Set(document.departments.map(node => node.id))
  let candidate = base
  let attempt = 0
  while (ids.has(candidate)) {
    attempt += 1
    candidate = `${base}${attempt}`
  }
  return candidate
}

function asOrganiserDepartments(document: OrgStoreDocument): OrganiserDepartment[] {
  return document.departments.map(node => ({
    id: node.id,
    name: typeof node.name === 'string' ? node.name : undefined,
    parentId: typeof node.parentId === 'string' ? node.parentId : undefined,
    kind: typeof node.kind === 'string' ? node.kind : undefined,
    expertise: Array.isArray(node.expertise) ? node.expertise : undefined,
    defaultPersonaId: typeof node.defaultPersonaId === 'string' ? node.defaultPersonaId : undefined,
    positions: Array.isArray(node.positions)
      ? node.positions.map(position => ({
          title: position.title,
          ...(typeof position.personaId === 'string' ? { personaId: position.personaId } : {}),
        }))
      : undefined,
  }))
}

function asOrganiserTasks(tasks: readonly TaskRecord[]): OrganiserTask[] {
  return tasks
    .filter(task => TASK_STATUS_OPEN.has(task.status))
    .map(task => ({
      id: task.id,
      title: task.title,
      brief: task.brief,
      labels: task.labels,
      status: task.status,
      departmentId: task.departmentId,
      routedBy: task.routedBy,
      routingReason: task.routingReason,
    }))
}

/** Apply one planned change, or return null when nothing could be filed. */
function applyChange(
  document: OrgStoreDocument,
  change: OrganiserChange,
  now: number,
): { node: OrgStoreDepartment; routed: OrganiserTaskBefore[] } | null {
  const recordById = new Map(readTaskStore().tasks.map(task => [task.id, task]))
  const nodeId = newDepartmentId(document, now)
  const routed: OrganiserTaskBefore[] = []

  // Route only tasks that are still movable. The check is repeated here because
  // the task may have been reassigned by a person since the plan was made.
  for (const taskId of change.taskIds) {
    const task = recordById.get(taskId)
    if (!task) continue
    const movable = task.routedBy === null || task.routedBy === undefined || task.routedBy === 'auto'
    if (!movable) continue
    const before = taskBefore({
      id: task.id,
      departmentId: task.departmentId,
      routedBy: task.routedBy,
      routingReason: task.routingReason,
    })
    const result = routeTask(task.id, nodeId, { routedBy: 'auto', reason: change.rationale })
    if (result.ok) routed.push(before)
  }

  if (routed.length === 0) return null

  // A desk created by the organiser is staffed from its first task when the
  // desks it came from name an agent: a sub-department takes its parent's
  // persona, and a sibling takes the one persona every source shares.
  const departments = asOrganiserDepartments(document)
  const inheritedPersonaId = inheritedDepartmentPersonaId({
    kind: change.kind,
    parentId: change.parentId,
    involvedIds: change.beforeDepartments.map(item => item.id),
    departments,
  })
  const node: OrgStoreDepartment = {
    id: nodeId,
    name: change.name,
    kind: 'department',
    createdAt: now,
    positions: [],
    expertise: change.expertise.slice(),
    charter: change.rationale,
    ...(change.parentId ? { parentId: change.parentId } : {}),
    ...(inheritedPersonaId ? { defaultPersonaId: inheritedPersonaId } : {}),
  }
  document.departments = [...document.departments, node]
  return { node, routed }
}

function rollbackRoutes(entries: readonly OrganiserTaskBefore[]): void {
  for (const entry of entries) {
    try {
      routeTask(entry.taskId, entry.departmentId, {
        routedBy: entry.routedBy,
        reason: entry.routingReason,
      })
    } catch {
      // Best effort: an undo that cannot reach one task leaves it filed under
      // a node the next pass may restore. The next user action can refile it.
    }
  }
}

export interface OrganiserRunResult {
  status: 'changed' | 'nothing' | 'daily-skip' | 'write-failed'
  changes: number
  rationale?: string
  state: OrgOrganiserState
}

/**
 * Run one pass. `force` bypasses the once-a-day gate (the completion trigger
 * uses it) but not the per-pass change ceiling. Never throws.
 */
export function runOrgOrganiser(options: { force?: boolean; now?: number } = {}): OrganiserRunResult {
  const now = options.now ?? Date.now()
  const state = readOrgOrganiserState()
  if (!options.force && state.lastRunAt > 0 && now - state.lastRunAt < ORG_DAY_MS) {
    return { status: 'daily-skip', changes: 0, state }
  }

  try {
    const store = readOrgStore()
    const document: OrgStoreDocument = {
      ...store.document,
      departments: store.document.departments.map(node => ({ ...node })),
      sessionFilings: { ...store.document.sessionFilings },
    }
    const plan = planOrgChanges({
      departments: asOrganiserDepartments(document),
      tasks: asOrganiserTasks(readTaskStore().tasks),
      state,
      now,
    })

    const beforeTasks: OrganiserTaskBefore[] = []
    const createdIds: string[] = []
    const applied: OrganiserChange[] = []
    for (const change of plan.changes) {
      const result = applyChange(document, change, now)
      if (!result) continue
      beforeTasks.push(...result.routed)
      createdIds.push(result.node.id)
      applied.push(change)
    }

    const rationale = applied.map(change => change.rationale).join(' ')
    const nextState: OrgOrganiserState = {
      ...plan.state,
      lastRunAt: now,
      completionsSinceRun: 0,
      knownDepartments: document.departments.map(node => ({
        id: node.id,
        name: typeof node.name === 'string' ? node.name : node.id,
      })),
    }

    if (createdIds.length > 0) {
      const record: OrganiserChangeRecord = {
        ...changeRecord(applied[0], beforeTasks, now, () => `org-change-${now}`),
        rationale,
        createdIds,
        before: {
          departments: [...new Map(applied.flatMap(change => change.beforeDepartments).map(item => [item.id, item])).values()],
          tasks: beforeTasks,
        },
      }
      nextState.lastChange = record
    }

    if (createdIds.length > 0) {
      const written = writeOrgStore(document)
      if (!written.ok) {
        rollbackRoutes(beforeTasks)
        const failed = { ...nextState, lastChange: null }
        writeOrgOrganiserState(failed)
        log.warn('Could not store the organiser structural change:', written.error)
        return { status: 'write-failed', changes: 0, state: failed }
      }
    }
    writeOrgOrganiserState(nextState)
    if (createdIds.length > 0) {
      log.info(`Org organiser changed the tree (${applied.length} change(s)): ${rationale}`)
      return { status: 'changed', changes: createdIds.length, rationale, state: nextState }
    }
    return { status: 'nothing', changes: 0, state: nextState }
  } catch (err) {
    log.warn('Org organiser pass failed (non-fatal):', err)
    const safe: OrgOrganiserState = { ...state, lastRunAt: now, completionsSinceRun: 0 }
    writeOrgOrganiserState(safe)
    return { status: 'nothing', changes: 0, state: safe }
  }
}

/** The one structural change whose Undo is still offered. */
export function getOrganiserStatus(): { state: OrgOrganiserState; lastChange: OrganiserChangeRecord | null } {
  const state = readOrgOrganiserState()
  return { state, lastChange: state.lastChange }
}

/**
 * Undo the newest structural change: remove the nodes it created, restore the
 * task filings it moved and tombstone the names so the next pass does not
 * immediately recreate them. Other tree edits are left alone.
 */
export function undoLastOrganiserChange(): { ok: boolean; restored: number; failed: number; removed: number } {
  const state = readOrgOrganiserState()
  const change = state.lastChange
  if (!change) return { ok: true, restored: 0, failed: 0, removed: 0 }

  const store = readOrgStore()
  const doomed = new Set(change.createdIds)
  const removedNames = store.document.departments
    .filter(node => doomed.has(node.id))
    .map(node => (typeof node.name === 'string' ? node.name : node.id))
  const byId = new Map(change.before.departments.map(item => [item.id, item]))
  const departments = store.document.departments
    .filter(node => !doomed.has(node.id))
    .map(node => {
      const before = byId.get(node.id)
      if (!before) return node
      const next: OrgStoreDepartment = { ...node }
      if (before.name !== undefined) next.name = before.name
      if (before.parentId !== undefined) next.parentId = before.parentId
      else delete next.parentId
      if (before.expertise !== undefined) next.expertise = before.expertise.slice()
      return next
    })

  const written = writeOrgStore({ ...store.document, departments })
  if (!written.ok) return { ok: false, restored: 0, failed: change.before.tasks.length, removed: 0 }

  let restored = 0
  let failed = 0
  for (const entry of change.before.tasks) {
    try {
      const result = routeTask(entry.taskId, entry.departmentId, {
        routedBy: entry.routedBy,
        reason: entry.routingReason,
      })
      if (result.ok) restored += 1
      else failed += 1
    } catch {
      failed += 1
    }
  }

  const tombstoneKeys = removedNames.flatMap(name => filingTokens(name).map(token => token.key))
  const nextState: OrgOrganiserState = {
    ...state,
    lastRunAt: Date.now(),
    completionsSinceRun: 0,
    tombstones: [...new Set([...state.tombstones, ...tombstoneKeys])].slice(-80),
    knownDepartments: departments.map(node => ({
      id: node.id,
      name: typeof node.name === 'string' ? node.name : node.id,
    })),
    lastChange: null,
  }
  writeOrgOrganiserState(nextState)
  log.info(`Undid the org organiser change; restored ${restored} task(s), ${failed} failed`)
  return { ok: failed === 0, restored, failed, removed: doomed.size }
}

/**
 * A completion counts toward the next pass. The pass itself is scheduled on the
 * next tick so it cannot write the task store from inside the completion write
 * that triggered it.
 */
export function noteTaskCompleted(): void {
  const state = readOrgOrganiserState()
  const completionsSinceRun = state.completionsSinceRun + 1
  writeOrgOrganiserState({ ...state, completionsSinceRun })
  if (completionsSinceRun >= completionEvery()) {
    scheduleRun(true)
  }
}

let scheduled: ReturnType<typeof setTimeout> | null = null
function scheduleRun(force: boolean): void {
  if (scheduled) return
  scheduled = setTimeout(() => {
    scheduled = null
    try {
      runOrgOrganiser({ force })
    } catch (err) {
      log.warn('Scheduled org organiser pass failed (non-fatal):', err)
    }
  }, 0)
  // A timer must not keep the process alive.
  scheduled.unref?.()
}

let registered = false
let unsubscribeCompletion: (() => void) | null = null

/**
 * Register the completion listener and the daily tick. Call once from startup.
 * Idempotent: a second call is a no-op.
 */
export function registerOrgOrganiserRuntime(): void {
  if (registered) return
  registered = true
  const listener: TaskCompletionListener = () => { noteTaskCompleted() }
  unsubscribeCompletion = onTaskCompleted(listener)
  const first = setTimeout(() => {
    try { runOrgOrganiser() } catch { /* non-fatal */ }
  }, FIRST_CHECK_MS)
  first.unref?.()
  const interval = setInterval(() => {
    try { runOrgOrganiser() } catch { /* non-fatal */ }
  }, RECHECK_MS)
  interval.unref?.()
  log.info('Org organiser runtime registered (daily pass + completion counter)')
}

/** Test/teardown seam. */
export function unregisterOrgOrganiserRuntime(): void {
  unsubscribeCompletion?.()
  unsubscribeCompletion = null
  registered = false
  if (scheduled) {
    clearTimeout(scheduled)
    scheduled = null
  }
}

