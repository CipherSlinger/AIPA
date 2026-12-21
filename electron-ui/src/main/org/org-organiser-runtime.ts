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
  normalizeExpertise,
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
  historyEntryFromChange,
  ORG_ORGANISER_HISTORY_MAX,
  readOrgOrganiserState,
  writeOrgOrganiserState,
  type OrganiserChangeRecord,
  type OrganiserHistoryEntry,
  type OrganiserTaskBefore,
  type OrgOrganiserState,
} from './org-organiser-store'
import { moveTaskExperienceInDocument, onTaskCompleted } from './experience'
import { filingTokens } from './task-filing'
import { inheritedDepartmentPersonaId } from './task-agent'
import { pickDeskPersona } from './desk-persona'
import { readStoredPersonas } from './persona-catalogue'
import type { TaskCompletionListener } from './experience'

const log = createLogger('org-organiser-runtime')

/** A wake-up long enough that the daily gate is the only thing that matters. */
const RECHECK_MS = 6 * 60 * 60 * 1000
/** Past the first paint and the task load, before the user can be mid-edit. */
const FIRST_CHECK_MS = 3000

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
    charter: typeof node.charter === 'string' ? node.charter : undefined,
    handbook: typeof node.handbook === 'string' ? node.handbook : undefined,
    defaultPersonaId: typeof node.defaultPersonaId === 'string' ? node.defaultPersonaId : undefined,
    positions: Array.isArray(node.positions)
      ? node.positions.map(position => ({
          title: position.title,
          ...(typeof position.personaId === 'string' ? { personaId: position.personaId } : {}),
        }))
      : undefined,
    organiser: node.organiser && typeof node.organiser === 'object'
      ? {
          kind: node.organiser.kind,
          token: node.organiser.token,
          name: node.organiser.name,
          rationale: node.organiser.rationale,
          createdAt: node.organiser.createdAt,
          sources: Array.isArray(node.organiser.sources) ? node.organiser.sources.slice() : [],
          ...(node.organiser.origins && typeof node.organiser.origins === 'object'
            ? { origins: { ...node.organiser.origins } }
            : {}),
          ...(Array.isArray(node.organiser.expertise)
            ? { expertise: node.organiser.expertise.slice() }
            : {}),
          ...(node.organiser.sourceExpertiseBefore && typeof node.organiser.sourceExpertiseBefore === 'object'
            ? { sourceExpertiseBefore: cloneExpertiseMap(node.organiser.sourceExpertiseBefore) }
            : {}),
          ...(node.organiser.sourceExpertiseAfter && typeof node.organiser.sourceExpertiseAfter === 'object'
            ? { sourceExpertiseAfter: cloneExpertiseMap(node.organiser.sourceExpertiseAfter) }
            : {}),
          ...(node.organiser.pinned === true ? { pinned: true } : {}),
        }
      : undefined,
  }))
}

function cloneExpertiseMap(value: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [deptId, labels] of Object.entries(value)) {
    if (typeof deptId !== 'string' || !deptId || !Array.isArray(labels)) continue
    out[deptId] = labels.filter((label): label is string => typeof label === 'string').slice()
  }
  return out
}

/**
 * Every task, including archived ones: creation rules skip archived tasks
 * themselves, while the collapse rule needs to see an archived user-routed
 * task so it never removes a desk that still owns one.
 */
function asOrganiserTasks(tasks: readonly TaskRecord[]): OrganiserTask[] {
  return tasks.map(task => ({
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

/** Departments the user has pinned in effect: active + manually filed-to. */
function protectedDepartmentIds(document: OrgStoreDocument): string[] {
  const ids = new Set<string>()
  if (typeof document.activeDepartmentId === 'string' && document.activeDepartmentId) {
    ids.add(document.activeDepartmentId)
  }
  for (const filing of Object.values(document.sessionFilings)) {
    if (filing && typeof filing.deptId === 'string' && filing.deptId) ids.add(filing.deptId)
  }
  return [...ids]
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
    const result = routeTask(task.id, nodeId, {
      routedBy: 'auto',
      reason: change.rationale,
      migrateExperience: false,
    })
    if (result.ok) routed.push(before)
  }

  if (routed.length === 0) return null

  // Expertise split: the planner already decided which tags moved with the
  // tasks and which still describe the remaining work. Unknown ids or
  // malformed lists are ignored rather than guessed at. Remember each changed
  // source's before/after lists on the new desk so a later collapse can return
  // exactly the stripped tags and detect a user edit made in between.
  const sourceExpertiseBefore: Record<string, string[]> = {}
  const sourceExpertiseAfter: Record<string, string[]> = {}
  if (change.departmentExpertise) {
    for (const [deptId, expertise] of Object.entries(change.departmentExpertise)) {
      if (!deptId || !Array.isArray(expertise)) continue
      const target = document.departments.find(node => node.id === deptId)
      if (!target) continue
      const beforeLabels = Array.isArray(target.expertise) ? target.expertise.slice() : []
      if (expertise.length) target.expertise = expertise.slice()
      else delete target.expertise
      const afterLabels = Array.isArray(target.expertise) ? target.expertise.slice() : []
      sourceExpertiseBefore[deptId] = beforeLabels
      sourceExpertiseAfter[deptId] = afterLabels
    }
  }

  // A desk created by the organiser is staffed from its first task when the
  // desks it came from name an agent: a sub-department takes its parent's
  // persona, and a sibling takes the one persona every source shares.
  const departments = asOrganiserDepartments(document)
  const creationKind = change.kind === 'sibling' ? 'sibling' : 'sub'
  const inheritedPersonaId = inheritedDepartmentPersonaId({
    kind: creationKind,
    parentId: change.parentId,
    involvedIds: change.beforeDepartments.map(item => item.id),
    departments,
  })
  // When no source desk named an agent, fall back to a clear match from the
  // persona catalogue (for example a "Design" cluster and the Creative Partner
  // preset). No match leaves the desk unstaffed rather than guessing.
  const personaId = inheritedPersonaId ?? pickDeskPersona(
    { name: change.name, kind: 'department' },
    readStoredPersonas(),
  )
  const sources = change.sources?.length
    ? change.sources.slice()
    : change.beforeDepartments.map(item => item.id)
  const origins: Record<string, string> = {}
  if (change.taskOrigins) {
    for (const [taskId, deptId] of Object.entries(change.taskOrigins)) {
      if (typeof taskId === 'string' && taskId && typeof deptId === 'string' && deptId) {
        origins[taskId] = deptId
      }
    }
  }
  const node: OrgStoreDepartment = {
    id: nodeId,
    name: change.name,
    kind: 'department',
    createdAt: now,
    positions: [],
    expertise: change.expertise.slice(),
    charter: change.rationale,
    ...(change.parentId ? { parentId: change.parentId } : {}),
    ...(personaId ? { defaultPersonaId: personaId } : {}),
    organiser: {
      kind: creationKind,
      token: change.token,
      name: change.name,
      rationale: change.rationale,
      createdAt: now,
      sources,
      ...(Object.keys(origins).length ? { origins } : {}),
      ...(change.expertise.length ? { expertise: change.expertise.slice() } : {}),
      ...(Object.keys(sourceExpertiseBefore).length
        ? { sourceExpertiseBefore, sourceExpertiseAfter }
        : {}),
    },
  }
  document.departments = [...document.departments, node]
  // The new desk now owns these tasks, so their existing experience entries
  // move with them inside the same org-store write (never leaving a lesson
  // behind on the parent/source desk for the next context block to repeat).
  for (const entry of routed) {
    moveTaskExperienceInDocument(document, entry.taskId, nodeId)
  }
  return { node, routed }
}

/**
 * Apply one collapse: return the desk's movable tasks to their recorded source
 * departments, then remove the node. Unlike a creation, a collapse with zero
 * tasks is still a real change (an empty organiser-created desk).
 */
function applyCollapse(
  document: OrgStoreDocument,
  change: OrganiserChange,
): { removed: OrgStoreDepartment; routed: OrganiserTaskBefore[] } | null {
  const removedId = typeof change.removedId === 'string' ? change.removedId : ''
  if (!removedId) return null
  const node = document.departments.find(item => item.id === removedId)
  if (!node) return null
  // The plan protected these already; repeat the check at the write boundary.
  if (document.activeDepartmentId === removedId) return null
  if (Object.values(document.sessionFilings).some(filing => filing && filing.deptId === removedId)) return null
  const alive = new Set(document.departments.map(item => item.id))
  const recordById = new Map(readTaskStore().tasks.map(task => [task.id, task]))
  const routed: OrganiserTaskBefore[] = []
  const moves: Array<{ taskId: string; target: string }> = []
  for (const taskId of change.taskIds) {
    const task = recordById.get(taskId)
    if (!task || task.status === 'archived') continue
    const movable = task.routedBy === null || task.routedBy === undefined || task.routedBy === 'auto'
    if (!movable) continue
    const target = change.taskTargets?.[taskId]
    if (!target || target === removedId || !alive.has(target)) continue
    const before = taskBefore({
      id: task.id,
      departmentId: task.departmentId,
      routedBy: task.routedBy,
      routingReason: task.routingReason,
    })
    const result = routeTask(task.id, target, {
      routedBy: 'auto',
      reason: change.rationale,
      migrateExperience: false,
    })
    if (result.ok) {
      routed.push(before)
      moves.push({ taskId: task.id, target })
    }
  }
  // Move experience before dropping the retired desk. `node` is the original
  // snapshot with its full log, kept on the Undo record; the document's copy
  // of the desk is replaced immutably, so Undo can restore and dedupe.
  for (const move of moves) {
    moveTaskExperienceInDocument(document, move.taskId, move.target)
  }
  // Archived tasks are history and keep their archived filing, but their
  // lessons are not history: move each entry to its recorded origin desk (or
  // the same surviving fallback the active work uses) before the desk goes.
  for (const [taskId, target] of Object.entries(change.archivedExperienceTargets ?? {})) {
    if (!target || target === removedId || !alive.has(target)) continue
    moveTaskExperienceInDocument(document, taskId, target)
  }
  // Return the moved-only expertise tags the planner matched to each surviving
  // origin desk (the list is already conservative: untouched snapshots only).
  if (change.expertiseRestore) {
    for (const [deptId, expertise] of Object.entries(change.expertiseRestore)) {
      if (!deptId || deptId === removedId || !alive.has(deptId) || !Array.isArray(expertise)) continue
      const target = document.departments.find(node => node.id === deptId)
      if (!target) continue
      const normalized = normalizeExpertise(expertise)
      if (normalized.length) target.expertise = normalized
      else delete target.expertise
    }
  }
  document.departments = document.departments.filter(item => item.id !== removedId)
  return { removed: node, routed }
}

/** Tombstone keys for a removed desk: its organiser token, marker name and current name. */
function removedTombstoneKeys(node: OrgStoreDepartment): string[] {
  const name = typeof node.name === 'string' && node.name.trim() ? node.name : node.id
  const token = node.organiser && typeof node.organiser.token === 'string' ? node.organiser.token : ''
  const markedName = node.organiser && typeof node.organiser.name === 'string' ? node.organiser.name : ''
  return [...new Set([
    ...(token ? [token] : []),
    ...filingTokens(name).map(item => item.key),
    ...(markedName ? filingTokens(markedName).map(item => item.key) : []),
  ])]
}

function rollbackRoutes(entries: readonly OrganiserTaskBefore[]): void {
  for (const entry of entries) {
    try {
      routeTask(entry.taskId, entry.departmentId, {
        routedBy: entry.routedBy,
        reason: entry.routingReason,
        migrateExperience: false,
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
      protectedDepartmentIds: protectedDepartmentIds(document),
    })

    const beforeTasks: OrganiserTaskBefore[] = []
    const createdIds: string[] = []
    const removedNodes: OrgStoreDepartment[] = []
    const applied: OrganiserChange[] = []
    for (const change of plan.changes) {
      if (change.kind === 'collapse') {
        const result = applyCollapse(document, change)
        if (!result) continue
        beforeTasks.push(...result.routed)
        removedNodes.push(result.removed)
        applied.push(change)
        continue
      }
      const result = applyChange(document, change, now)
      if (!result) continue
      beforeTasks.push(...result.routed)
      createdIds.push(result.node.id)
      applied.push(change)
    }

    const removedKeys = removedNodes.flatMap(removedTombstoneKeys)
    const rationale = applied.map(change => change.rationale).join(' ')
    const nextState: OrgOrganiserState = {
      ...plan.state,
      // A collapsed desk's name stays dead until Undo restores the desk, so
      // the next pass does not immediately recreate what just stopped earning
      // its own node.
      tombstones: [...new Set([...plan.state.tombstones, ...removedKeys])].slice(-80),
      lastRunAt: now,
      completionsSinceRun: 0,
      knownDepartments: document.departments.map(node => ({
        id: node.id,
        name: typeof node.name === 'string' ? node.name : node.id,
      })),
    }

    const changed = createdIds.length > 0 || removedNodes.length > 0
    if (changed) {
      const changeNames = [...new Set(
        applied
          .map(change => change.name)
          .filter((name): name is string => typeof name === 'string' && !!name.trim()),
      )].slice(0, 20)
      const record: OrganiserChangeRecord = {
        ...changeRecord(applied[0], beforeTasks, now, () => `org-change-${now}`),
        rationale,
        createdIds,
        ...(changeNames.length ? { names: changeNames } : {}),
        ...(removedNodes.length ? { removed: removedNodes } : {}),
        before: {
          departments: [...new Map(applied.flatMap(change => change.beforeDepartments).map(item => [item.id, item])).values()],
          tasks: beforeTasks,
        },
      }
      nextState.lastChange = record
      // The panel shows a bounded recent-change list; the full Undo snapshot
      // stays on `lastChange`, while each row carries only its display summary.
      const historyEntry: OrganiserHistoryEntry = historyEntryFromChange(record)
      nextState.history = [
        historyEntry,
        ...(state.history ?? []).filter(entry => entry.id !== historyEntry.id),
      ].slice(0, ORG_ORGANISER_HISTORY_MAX)
    }

    if (changed) {
      const written = writeOrgStore(document)
      if (!written.ok) {
        rollbackRoutes(beforeTasks)
        const failed = { ...nextState, lastChange: null, history: state.history }
        writeOrgOrganiserState(failed)
        log.warn('Could not store the organiser structural change:', written.error)
        return { status: 'write-failed', changes: 0, state: failed }
      }
    }
    writeOrgOrganiserState(nextState)
    if (changed) {
      log.info(`Org organiser changed the tree (${applied.length} change(s)): ${rationale}`)
      return { status: 'changed', changes: createdIds.length + removedNodes.length, rationale, state: nextState }
    }
    return { status: 'nothing', changes: 0, state: nextState }
  } catch (err) {
    log.warn('Org organiser pass failed (non-fatal):', err)
    const safe: OrgOrganiserState = { ...state, lastRunAt: now, completionsSinceRun: 0 }
    writeOrgOrganiserState(safe)
    return { status: 'nothing', changes: 0, state: safe }
  }
}

/** The one structural change whose Undo is still offered, plus recent history. */
export function getOrganiserStatus(): {
  state: OrgOrganiserState
  lastChange: OrganiserChangeRecord | null
  history: OrganiserHistoryEntry[]
} {
  const state = readOrgOrganiserState()
  return { state, lastChange: state.lastChange, history: state.history }
}

/**
 * Undo the newest structural change: remove the nodes it created, restore the
 * task filings it moved and tombstone the names so the next pass does not
 * immediately recreate them. Other tree edits — including later user edits to
 * names, expertise or task filings — are left alone.
 */
export function undoLastOrganiserChange(): { ok: boolean; restored: number; failed: number; removed: number } {
  const state = readOrgOrganiserState()
  const change = state.lastChange
  if (!change) return { ok: true, restored: 0, failed: 0, removed: 0 }

  const store = readOrgStore()
  const doomed = new Set(change.createdIds)
  const doomedNodes = store.document.departments.filter(node => doomed.has(node.id))
  const byId = new Map(change.before.departments.map(item => [item.id, item]))
  // The expertise the organiser left on each surviving desk, keyed by id. A
  // user edit made after the organiser's pass pins that desk: Undo restores the
  // pre-change list only when the desk still holds exactly the organiser's
  // list, so a later rename or expertise change is never clobbered.
  const organiserExpertiseAfter = new Map<string, string[]>()
  for (const node of doomedNodes) {
    const after = node.organiser?.sourceExpertiseAfter
    if (!after || typeof after !== 'object' || Array.isArray(after)) continue
    for (const [deptId, labels] of Object.entries(after)) {
      if (!deptId || !Array.isArray(labels)) continue
      organiserExpertiseAfter.set(
        deptId,
        labels.filter((label): label is string => typeof label === 'string'),
      )
    }
  }
  if (change.kind === 'collapse' && change.expertiseRestore && typeof change.expertiseRestore === 'object') {
    for (const [deptId, labels] of Object.entries(change.expertiseRestore)) {
      if (!deptId || !Array.isArray(labels)) continue
      organiserExpertiseAfter.set(
        deptId,
        labels.filter((label): label is string => typeof label === 'string'),
      )
    }
  }
  const sameExpertise = (current: unknown, expected: readonly string[]): boolean => {
    const left = (Array.isArray(current) ? current : [])
      .filter((label): label is string => typeof label === 'string')
      .map(label => label.trim().toLowerCase())
      .filter(Boolean)
      .sort()
    const right = expected
      .map(label => label.trim().toLowerCase())
      .filter(Boolean)
      .sort()
    return left.length === right.length && left.every((label, index) => label === right[index])
  }
  const remaining = store.document.departments
    .filter(node => !doomed.has(node.id))
    .map(node => {
      const before = byId.get(node.id)
      if (!before || before.expertise === undefined) return node
      const after = organiserExpertiseAfter.get(node.id)
      if (after === undefined || !sameExpertise(node.expertise, after)) return node
      const next: OrgStoreDepartment = { ...node }
      next.expertise = before.expertise.slice()
      return next
    })
  // A collapse's Undo restores the removed desk (charter, persona, experience
  // log and organiser marker all come back) and pins it so the next pass does
  // not immediately collapse it again.
  const restoredNodes = Array.isArray(change.removed) ? change.removed : []
  const presentIds = new Set(remaining.map(node => node.id))
  const restoredDesks = restoredNodes.filter(node => !presentIds.has(node.id)).map((node): OrgStoreDepartment => ({
    ...node,
    ...(node.organiser ? { organiser: { ...node.organiser, pinned: true } } : {}),
  }))
  // Experience follows the task back to the desk it is being restored to. The
  // doomed desks are kept in the working document only for this lookup: their
  // entries must be read out before the desks are dropped, otherwise Undo
  // would remove the tasks from a new desk and leave their lessons nowhere.
  const working: OrgStoreDocument = {
    ...store.document,
    departments: [
      ...remaining,
      ...restoredDesks,
      ...store.document.departments.filter(node => doomed.has(node.id)),
    ],
  }
  for (const entry of change.before.tasks) {
    if (!entry.departmentId) continue
    moveTaskExperienceInDocument(working, entry.taskId, entry.departmentId)
  }
  // A collapse also moved archived tasks' experience entries to their origin
  // desks. Those tasks are not in `before.tasks`, but the restored snapshot
  // still carries their entries, so pull each snapshot task back to the
  // restored desk (deduping and clearing the origin copy).
  for (const node of restoredDesks) {
    for (const entry of node.experience ?? []) {
      if (!entry || typeof entry.taskId !== 'string' || !entry.taskId) continue
      moveTaskExperienceInDocument(working, entry.taskId, node.id)
    }
  }
  const departments = working.departments.filter(node => !doomed.has(node.id))

  const written = writeOrgStore({ ...store.document, departments })
  if (!written.ok) return { ok: false, restored: 0, failed: change.before.tasks.length, removed: 0 }

  let restored = 0
  let failed = 0
  let skipped = 0
  const currentTasks = new Map(readTaskStore().tasks.map(task => [task.id, task]))
  for (const entry of change.before.tasks) {
    const current = currentTasks.get(entry.taskId)
    if (current) {
      // A task the user (or an accepted suggestion) filed differently after the
      // organiser's pass is theirs: Undo must not move it back.
      if (current.routedBy === 'user' || current.routedBy === 'suggestion') {
        skipped += 1
        continue
      }
      if (change.kind === 'collapse') {
        const removedId = Array.isArray(change.removed) && change.removed[0] ? change.removed[0].id : ''
        if (!current.departmentId || (removedId && current.departmentId === removedId)) {
          skipped += 1
          continue
        }
      } else if (change.createdIds.length > 0) {
        if (typeof current.departmentId !== 'string' || !change.createdIds.includes(current.departmentId)) {
          skipped += 1
          continue
        }
      }
    }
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

  // Tombstone the original creation name/token as well as the current name, so
  // a desk the user renamed before Undo cannot be grown back under its old name.
  const tombstoneKeys = [...new Set(doomedNodes.flatMap(removedTombstoneKeys))]
  // A restored desk is live again, so its name must not stay tombstoned (the
  // next pass would otherwise treat a live name as dead until reconcile).
  const liveNameKeys = new Set(departments.flatMap(node => {
    const keys = filingTokens(
      typeof node.name === 'string' && node.name.trim() ? node.name : node.id,
    ).map(token => token.key)
    const organiserToken = node.organiser && typeof node.organiser.token === 'string'
      ? node.organiser.token
      : ''
    return organiserToken ? [...keys, organiserToken] : keys
  }))
  const nextState: OrgOrganiserState = {
    ...state,
    lastRunAt: Date.now(),
    completionsSinceRun: 0,
    tombstones: [...new Set([...state.tombstones, ...tombstoneKeys])]
      .filter(key => !liveNameKeys.has(key))
      .slice(-80),
    knownDepartments: departments.map(node => ({
      id: node.id,
      name: typeof node.name === 'string' ? node.name : node.id,
    })),
    lastChange: null,
    // Keep the row in the history list, marked undone, so the panel can show
    // that the change happened and was reverted.
    history: (state.history ?? []).map(entry => (
      entry.id === change.id ? { ...entry, undone: true } : entry
    )),
  }
  writeOrgOrganiserState(nextState)
  log.info(`Undid the org organiser change; restored ${restored} task(s), ${failed} failed, ${skipped} left as edited by the user`)
  return { ok: failed === 0, restored, failed, removed: doomed.size }
}

/**
 * A completion counts toward the next pass. The pass itself is scheduled on the
 * next tick so it cannot write the task store from inside the completion write
 * that triggered it.
 *
 * Material-driven auto-refiles and manual re-routes do not need their own
 * trigger: every pass reads `tasks.json` and the org store fresh, so the next
 * completion- or daily-triggered pass sees each task's current department with
 * no cached membership to invalidate. Running a structural pass on every
 * material add would also let unfinished desk work reshape the tree, which is
 * the opposite of the conservative completion trigger below.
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

