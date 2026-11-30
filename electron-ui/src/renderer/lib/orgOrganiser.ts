// The org grows from the work.
//
// A fresh install no longer asks the user to pick a company template. This
// module watches the tasks that are actually assigned, and once a week at
// most it may add one department for a subject the user keeps asking for. It
// is deterministic and offline: no model call, no network, no folder on disk.
//
// The rules are deliberately conservative:
//
//   * only tasks touched in the last 30 days, in any status;
//   * a task is "unplaced" only when `taskRouting` scores it below its
//     threshold *and* it is not filed under a department that still exists —
//     a user's filing is never overwritten by a guess;
//   * three unplaced tasks must share a distinctive token from the routing
//     tokeniser, and that token must not already name a department, team or
//     position;
//   * one new node per pass, two per rolling week;
//   * every creation carries an exact undo record, and a name the user deleted
//     is tombstoned so the organiser cannot grow it back.
//
// The pass is renderer-only because the org tree is renderer localStorage. The
// task records still live in the main process; routing goes through the
// existing task store.

import type { TaskRecordData } from '../../preload'
import type { Department } from '../store/departmentStore'
import { DEPT_COLORS } from '../components/departments/deptUtils'
import { routingTokens, suggestDepartment, type RoutingToken } from './taskRouting'
import { UNDO_TOAST_MS } from './workflowTrash'

/** Tasks older than this are history, not a statement about the current work. */
export const ORG_WINDOW_DAYS = 30
export const ORG_DAY_MS = 24 * 60 * 60 * 1000
/** A rolling week, measured in the same milliseconds as `createdAt`. */
export const ORG_WEEK_MS = 7 * ORG_DAY_MS
/** A cluster below this is a coincidence, not an organisation. */
export const ORG_MIN_CLUSTER_TASKS = 3
/** Fewer unplaced tasks than a cluster could hold means there is nothing to grow. */
export const ORG_MIN_UNPLACED_TASKS = ORG_MIN_CLUSTER_TASKS
/** The ceiling that keeps a burst of captures from rebuilding the chart overnight. */
export const ORG_MAX_PER_WEEK = 2
/** Where the organiser remembers what it created, what it must not recreate, and when it last ran. */
export const ORG_STORAGE_KEY = 'aipa:org-organiser'
/** Tombstones are bounded; an old name is not worth unbounded local storage. */
const MAX_TOMBSTONES = 80
/** Long enough for the weekly digest and the org page, short enough to forget. */
const MAX_CREATION_RECORDS = 40
/** How long the org page keeps offering Undo for the newest automatic node. */
export const ORG_UNDO_WINDOW_MS = ORG_WEEK_MS

export type OrgRoutedBy = TaskRecordData['routedBy']
export type OrgToastType = 'success' | 'info' | 'warning' | 'error'
export type OrgTranslate = (key: string, params?: Record<string, string | number>) => string

/** What a task looked like before the organiser filed it. Restored verbatim by undo. */
export interface OrgUndoTask {
  taskId: string
  departmentId: string | null
  routedBy: OrgRoutedBy
}

/** Everything Undo needs. Kept in the organiser's own state, not in a second store. */
export interface OrgUndoRecord {
  deptId: string
  name: string
  /** The token key, so a deleted or undone name can be tombstoned exactly. */
  nameKey: string
  createdAt: number
  tasks: OrgUndoTask[]
}

/** One automatic node, kept for the weekly digest and the rolling-week cap. */
export interface OrgCreationRecord {
  deptId: string
  name: string
  createdAt: number
}

export interface OrgOrganiserState {
  version: 1
  /** Last time a pass ran, successful or not. The daily gate reads this. */
  lastRunAt: number
  /** Last time a weekly digest was consumed (or found nothing left to name). */
  lastDigestAt: number
  /** The automatic nodes still counted against the rolling week. */
  creations: OrgCreationRecord[]
  /** Token keys this organiser created that are still present in the tree. */
  createdNameKeys: string[]
  /** Token keys this organiser created that later disappeared; never recreate them. */
  tombstones: string[]
  /** The newest creation whose Undo is still offered by the org page. */
  lastCreation: OrgUndoRecord | null
}

export interface OrgCluster {
  /** The comparison key: plural-stripped Latin word or CJK bigram. */
  key: string
  /** What the new department is called. */
  name: string
  taskIds: string[]
  /** The tasks, in the order the caller supplied them. */
  tasks: TaskRecordData[]
}

export type OrgPlanReason = 'ok' | 'too-few' | 'no-cluster' | 'tombstoned' | 'rate-limited'

export interface OrgPlan {
  state: OrgOrganiserState
  cluster: OrgCluster | null
  reason: OrgPlanReason
}

/**
 * Function words and file/work nouns that are shared by almost every task.
 * "Distinctive" is only meaningful with a small list like this: without it a
 * folder of "weekly report.pdf" tasks would grow a department called Pdf.
 */
const CLUSTER_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'your', 'you',
  'our', 'its', 'was', 'were', 'have', 'has', 'had', 'not', 'but', 'all',
  'any', 'can', 'will', 'about', 'over', 'under', 'than', 'then', 'them',
  'they', 'there', 'their', 'what', 'when', 'where', 'which', 'who', 'how',
  'are', 'is', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'at', 'by',
  'as', 'or', 'an', 'it', 'we', 'my', 'me', 'do', 'does', 'did',
  'task', 'tasks', 'file', 'files', 'work', 'update', 'updates', 'new',
  'note', 'notes', 'draft', 'final', 'doc', 'docs', 'copy', 'version',
  // CJK bigrams that carry no subject on their own.
  '任务', '文件', '文档', '一个', '这个', '那个', '我们', '你们', '他们',
  '可以', '需要', '进行', '以及', '或者', '如果', '因为', '所以', '但是',
  '然后', '已经', '还是', '就是', '可能', '相关', '一些', '所有', '工作',
])

const LATIN_TOKEN = /^[a-z0-9]+$/

function orgRoutedBy(value: unknown): OrgRoutedBy {
  return value === 'user' || value === 'suggestion' || value === 'auto' ? value : null
}

function normalizeState(raw: unknown, now = 0): OrgOrganiserState {
  const empty = createEmptyOrgState(now)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty
  const value = raw as Record<string, unknown>
  const number = (input: unknown): number => (
    typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : 0
  )
  const strings = (input: unknown, cap: number): string[] => (
    Array.isArray(input)
      ? [...new Set(input.filter((item): item is string => typeof item === 'string' && item.length > 0))].slice(-cap)
      : []
  )
  const creations: OrgCreationRecord[] = Array.isArray(value.creations)
    ? value.creations
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .map(item => ({
          deptId: typeof item.deptId === 'string' ? item.deptId : '',
          name: typeof item.name === 'string' ? item.name : '',
          createdAt: number(item.createdAt),
        }))
        .filter(item => item.deptId && item.name)
        .slice(-MAX_CREATION_RECORDS)
    : []

  let lastCreation: OrgUndoRecord | null = null
  if (value.lastCreation && typeof value.lastCreation === 'object' && !Array.isArray(value.lastCreation)) {
    const record = value.lastCreation as Record<string, unknown>
    if (typeof record.deptId === 'string' && record.deptId && typeof record.nameKey === 'string' && record.nameKey) {
      const tasks: OrgUndoTask[] = Array.isArray(record.tasks)
        ? record.tasks
            .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
            .map(item => ({
              taskId: typeof item.taskId === 'string' ? item.taskId : '',
              departmentId: typeof item.departmentId === 'string' && item.departmentId ? item.departmentId : null,
              routedBy: orgRoutedBy(item.routedBy),
            }))
            .filter(item => !!item.taskId)
        : []
      lastCreation = {
        deptId: record.deptId,
        name: typeof record.name === 'string' ? record.name : record.nameKey,
        nameKey: record.nameKey,
        createdAt: number(record.createdAt),
        tasks,
      }
    }
  }

  return {
    version: 1,
    lastRunAt: number(value.lastRunAt),
    lastDigestAt: number(value.lastDigestAt),
    creations,
    createdNameKeys: strings(value.createdNameKeys, MAX_CREATION_RECORDS),
    tombstones: strings(value.tombstones, MAX_TOMBSTONES),
    lastCreation,
  }
}

export function createEmptyOrgState(now = 0): OrgOrganiserState {
  return {
    version: 1,
    lastRunAt: 0,
    lastDigestAt: now,
    creations: [],
    createdNameKeys: [],
    tombstones: [],
    lastCreation: null,
  }
}

/** Read what the organiser remembers. Anything unreadable is treated as a first run. */
export function readOrgOrganiserState(): OrgOrganiserState {
  try {
    const raw = localStorage.getItem(ORG_STORAGE_KEY)
    if (!raw) return createEmptyOrgState()
    return normalizeState(JSON.parse(raw))
  } catch {
    return createEmptyOrgState()
  }
}

/** Persist the organiser's memory. A failed write must not take the app down. */
export function writeOrgOrganiserState(state: OrgOrganiserState): void {
  try { localStorage.setItem(ORG_STORAGE_KEY, JSON.stringify(state)) } catch { /* private mode */ }
}

// ── A stable snapshot for the org page ────────────────────────────────────────
// React needs one object identity per state, not a fresh parse on every render.
let cachedState: OrgOrganiserState | null = null
const listeners = new Set<() => void>()

export function getOrgOrganiserSnapshot(): OrgOrganiserState {
  if (!cachedState) cachedState = readOrgOrganiserState()
  return cachedState
}

export function subscribeOrgOrganiser(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publishOrgOrganiser(state: OrgOrganiserState): void {
  cachedState = state
  for (const listener of [...listeners]) {
    try { listener() } catch { /* a broken subscriber must not break the pass */ }
  }
}

/** Reset the module-level snapshot after external state changes (tests, hot reload). */
export function refreshOrgOrganiserSnapshot(): OrgOrganiserState {
  const state = readOrgOrganiserState()
  publishOrgOrganiser(state)
  return state
}

// ── Tokens and names ──────────────────────────────────────────────────────────

/** Material names are file names; the extension is not part of the subject. */
function stripExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function isDistinctive(token: RoutingToken): boolean {
  if (LATIN_TOKEN.test(token.key)) {
    if (token.key.length < 3) return false
    if (/^\d+$/.test(token.key)) return false
  } else if (token.key.length < 2) {
    return false
  }
  return !CLUSTER_STOPWORDS.has(token.key)
}

/**
 * Every token that already names something in the tree. The organiser may not
 * grow a department whose name is already used by a department, team or seat.
 */
function existingNameKeys(departments: readonly Department[]): Set<string> {
  const keys = new Set<string>()
  const add = (text: string | undefined) => {
    if (!text) return
    for (const token of routingTokens(text)) keys.add(token.key)
  }
  for (const dept of departments) {
    add(dept.name)
    add(dept.presetName?.en)
    add(dept.presetName?.zh)
    for (const position of dept.positions ?? []) {
      add(position.title)
      add(position.presetTitle?.en)
      add(position.presetTitle?.zh)
    }
  }
  return keys
}

/** Reconcile "names we created" against the tree; a name that disappeared is a tombstone. */
function reconcileTombstones(state: OrgOrganiserState, departments: readonly Department[]): OrgOrganiserState {
  const live = existingNameKeys(departments)
  const liveIds = new Set(departments.map(dept => dept.id))
  const gone = state.createdNameKeys.filter(key => !live.has(key))
  // A node the user deleted also ends the org page's Undo offer: the next pass
  // already refuses to grow the name back, and a banner for a missing card
  // would only confuse the click.
  const staleCreation = !!state.lastCreation && !liveIds.has(state.lastCreation.deptId)
  if (gone.length === 0 && !staleCreation) return state
  const tombstones = [...new Set([...state.tombstones, ...gone])].slice(-MAX_TOMBSTONES)
  return {
    ...state,
    tombstones,
    createdNameKeys: state.createdNameKeys.filter(key => live.has(key)),
    lastCreation: staleCreation ? null : state.lastCreation,
  }
}

function displayNameFor(key: string): string {
  if (!LATIN_TOKEN.test(key) || key.length === 0) return key
  return key.charAt(0).toUpperCase() + key.slice(1)
}

function colourFor(key: string): string {
  // FNV-1a: stable across sessions, no dependency on array position (which
  // changes when a node is deleted), and small enough to read as a rotation.
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return DEPT_COLORS[(hash >>> 0) % DEPT_COLORS.length]
}

// ── The pass is deterministic ────────────────────────────────────────────────

/**
 * Tasks that no department explains and that are not filed somewhere the user
 * still has. A dangling `departmentId` (the node was deleted) is not a filing.
 */
export function collectUnplacedTasks(
  tasks: readonly TaskRecordData[],
  departments: readonly Department[],
  now: number,
): TaskRecordData[] {
  const since = now - ORG_WINDOW_DAYS * ORG_DAY_MS
  const existingIds = new Set(departments.map(dept => dept.id))
  return tasks.filter(task => {
    if (typeof task.updatedAt !== 'number' || !Number.isFinite(task.updatedAt) || task.updatedAt < since) return false
    // A live manual filing wins over any text score. The organiser only fills
    // gaps; it never moves a task the user placed.
    if (task.departmentId && existingIds.has(task.departmentId)) return false
    const suggestion = suggestDepartment({
      title: task.title ?? '',
      materialNames: (task.materials ?? []).map(material => material.name),
      departments,
    })
    return suggestion === null
  })
}

/**
 * Plan one pass. Pure with respect to stores: it reads its input and returns
 * the new organiser state plus at most one cluster. It applies the rolling
 * week cap, so a caller cannot create a third node by calling twice.
 */
export function planOrgPass(input: {
  tasks: readonly TaskRecordData[]
  departments: readonly Department[]
  state: OrgOrganiserState
  now: number
}): OrgPlan {
  const state = reconcileTombstones(input.state, input.departments)
  const unplaced = collectUnplacedTasks(input.tasks, input.departments, input.now)
  if (unplaced.length < ORG_MIN_UNPLACED_TASKS) {
    return { state, cluster: null, reason: 'too-few' }
  }

  const taken = existingNameKeys(input.departments)
  const tombstones = new Set(state.tombstones)
  const buckets = new Map<string, { key: string; display: string; tasks: Set<string> }>()
  let blockedByTombstone = false

  for (const task of unplaced) {
    const seen = new Set<string>()
    const sources = [task.title ?? '', ...(task.materials ?? []).map(material => stripExtension(material.name))]
    for (const source of sources) {
      for (const token of routingTokens(source)) {
        if (seen.has(token.key)) continue
        seen.add(token.key)
        if (!isDistinctive(token)) continue
        if (taken.has(token.key)) continue
        if (tombstones.has(token.key)) {
          blockedByTombstone = true
          continue
        }
        const bucket = buckets.get(token.key)
        if (bucket) bucket.tasks.add(task.id)
        else buckets.set(token.key, { key: token.key, display: displayNameFor(token.key), tasks: new Set([task.id]) })
      }
    }
  }

  const qualifying = [...buckets.values()].filter(bucket => bucket.tasks.size >= ORG_MIN_CLUSTER_TASKS)
  if (qualifying.length === 0) {
    return { state, cluster: null, reason: blockedByTombstone ? 'tombstoned' : 'no-cluster' }
  }

  // More tasks wins; a longer token is the more specific subject; the key
  // breaks the remaining ties so the same input always grows the same node.
  qualifying.sort((a, b) => (
    b.tasks.size - a.tasks.size
    || b.key.length - a.key.length
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  ))
  const chosen = qualifying[0]

  const weekStart = input.now - ORG_WEEK_MS
  const inWeek = state.creations.filter(creation => creation.createdAt > weekStart)
  if (inWeek.length >= ORG_MAX_PER_WEEK) {
    return { state, cluster: null, reason: 'rate-limited' }
  }

  const clusterTasks = unplaced.filter(task => chosen.tasks.has(task.id))
  return {
    state,
    reason: 'ok',
    cluster: {
      key: chosen.key,
      name: chosen.display,
      taskIds: clusterTasks.map(task => task.id),
      tasks: clusterTasks,
    },
  }
}

// ── Running the pass ──────────────────────────────────────────────────────────

export interface OrgRouteResult {
  ok: boolean
  error?: string
}

/**
 * Route one task. The optional `routedBy` is what the renderer mirror should
 * show after the write; undo passes the task's previous value so a restore is
 * exact even when the previous value was `auto` or `suggestion`.
 */
export type OrgRouteTask = (
  taskId: string,
  departmentId: string | null,
  routedBy?: OrgRoutedBy,
) => Promise<OrgRouteResult>

export interface OrgToastAction {
  label: string
  ariaLabel?: string
  onClick: () => void
}

export interface OrgRunDeps {
  /** Test seam; omitted means `Date.now()`. */
  now?: number
  /** On-demand runs skip the once-a-day gate. */
  force?: boolean
  t: OrgTranslate
  tasks: readonly TaskRecordData[]
  departments: readonly Department[]
  addDepartment: (data: Omit<Department, 'id' | 'createdAt'>) => Department | null
  removeDepartment: (id: string) => void
  routeTask: OrgRouteTask
  toast?: (type: OrgToastType, message: string, duration?: number, action?: OrgToastAction) => void
  notifyPet?: (payload: { kind?: string; title: string; message?: string; ttlMs?: number }) => void
  readState?: () => OrgOrganiserState
  writeState?: (state: OrgOrganiserState) => void
}

export type OrgRunStatus = 'created' | 'no-work' | 'rate-limited' | 'daily-skip' | 'disabled'

export interface OrgDigest {
  names: string[]
  taskCount: number
  message: string
}

export interface OrgRunResult {
  status: OrgRunStatus
  reason?: OrgPlanReason | 'add-failed'
  creation?: OrgUndoRecord
  department?: Department
  digest?: OrgDigest
  state: OrgOrganiserState
}

// "For the session": a module variable survives re-renders but not a reload.
// A pass that throws is a code defect; retrying it every hour would only turn
// one quiet warning into a stream of them.
let disabledForSession = false
let disableNoticeShown = false

export function isOrgOrganiserDisabled(): boolean {
  return disabledForSession
}

/** Session-only reset. Used by the harness; not a user-facing switch. */
export function resetOrgOrganiserSession(): void {
  disabledForSession = false
  disableNoticeShown = false
}

function disableOnce(deps: Pick<OrgRunDeps, 't' | 'toast'>, error: unknown): void {
  disabledForSession = true
  console.warn('[AIPA] The org organiser stopped for this session:', error)
  if (disableNoticeShown) return
  disableNoticeShown = true
  try {
    deps.toast?.('warning', deps.t('dept.organiser.disabled'))
  } catch { /* a toast failure is not worth another failure */ }
}

/** Mark the weekly digest as consumed and, when there is a live node to name, raise one notice. */
function maybeDigest(
  state: OrgOrganiserState,
  departments: readonly Department[],
  tasks: readonly TaskRecordData[],
  now: number,
  t: OrgTranslate,
  notifyPet: OrgRunDeps['notifyPet'],
): { state: OrgOrganiserState; digest?: OrgDigest } {
  if (now - state.lastDigestAt < ORG_WEEK_MS) return { state }
  const since = state.creations.filter(creation => creation.createdAt > state.lastDigestAt)
  if (since.length === 0) return { state }

  // The week has turned and something was created in it. Consume the digest
  // even if every node has since been deleted: "once a week" is the promise.
  const next = { ...state, lastDigestAt: now }
  const liveIds = new Set(departments.map(dept => dept.id))
  const live = since.filter(creation => liveIds.has(creation.deptId))
  if (live.length === 0) return { state: next }

  const ids = new Set(live.map(creation => creation.deptId))
  const taskCount = tasks.filter(task => !!task.departmentId && ids.has(task.departmentId)).length
  const names = live.map(creation => creation.name)
  const message = t('dept.organiser.digestBody', {
    names: names.join(t('dept.organiser.nameSeparator')),
    count: String(taskCount),
  })
  try {
    notifyPet?.({ kind: 'info', title: t('dept.organiser.digestTitle'), message, ttlMs: 9000 })
  } catch { /* the pet is optional */ }
  return { state: next, digest: { names, taskCount, message } }
}

/** The live tasks a just-created node holds, so a same-run digest can count them. */
function withCreatedTasks(
  tasks: readonly TaskRecordData[],
  creation: OrgUndoRecord | null,
  deptId: string | undefined,
): readonly TaskRecordData[] {
  if (!creation || !deptId) return tasks
  const moved = new Set(creation.tasks.map(entry => entry.taskId))
  return tasks.map(task => (moved.has(task.id) ? { ...task, departmentId: deptId } : task))
}

/**
 * Run at most one pass. `force` bypasses the daily gate for an on-demand run;
 * the rolling-week cap still applies. Never throws: a failure disables the
 * organiser for the session and reports it once, quietly.
 */
export async function runOrgPass(deps: OrgRunDeps): Promise<OrgRunResult> {
  const now = deps.now ?? Date.now()
  const read = deps.readState ?? readOrgOrganiserState
  const write = deps.writeState ?? writeOrgOrganiserState
  let state = normalizeState(read(), now)

  if (disabledForSession) return { status: 'disabled', state }

  try {
    // A brand-new state starts its digest clock now, so the first creation is
    // not immediately followed by a weekly notice for the same node. The -1 is
    // deliberate: the digest window is `createdAt > lastDigestAt`, and a node
    // created by this very first pass must still be in next week's digest.
    if (state.lastRunAt === 0) state = { ...state, lastDigestAt: now - 1 }
    state = reconcileTombstones(state, deps.departments)

    if (!deps.force && state.lastRunAt > 0 && now - state.lastRunAt < ORG_DAY_MS) {
      write(state)
      publishOrgOrganiser(state)
      return { status: 'daily-skip', state }
    }

    state = { ...state, lastRunAt: now }
    const plan = planOrgPass({ tasks: deps.tasks, departments: deps.departments, state, now })
    state = plan.state

    let creation: OrgUndoRecord | null = null
    let department: Department | null = null

    if (plan.cluster) {
      const companies = deps.departments.filter(node => (node.kind ?? 'department') === 'company')
      const parentId = companies.length === 1 ? companies[0].id : undefined
      const node = deps.addDepartment({
        name: plan.cluster.name,
        color: colourFor(plan.cluster.key),
        kind: 'department',
        ...(parentId ? { parentId } : {}),
      })
      if (!node) {
        write(state)
        publishOrgOrganiser(state)
        return { status: 'no-work', reason: 'add-failed', state }
      }

      // Snapshot the previous attribution *before* any route runs. The route
      // callback may mutate the task object it was handed (the renderer store
      // replaces it, but a caller is not required to), and undo must not then
      // read the value the organiser itself just wrote.
      const pending = plan.cluster.tasks.map(task => ({
        taskId: task.id,
        departmentId: task.departmentId ?? null,
        routedBy: task.routedBy ?? null,
      }))
      const restores: OrgUndoTask[] = []
      for (const previous of pending) {
        try {
          const routed = await deps.routeTask(previous.taskId, node.id, 'auto')
          if (routed.ok) restores.push(previous)
        } catch {
          // One failed route is a task left where it was, not a reason to
          // abandon the other two. The creation stands only if anything landed.
        }
      }

      if (restores.length === 0) {
        // An empty automatic node is noise. Roll the creation back and leave no
        // tombstone: nothing was ever offered to the user.
        try { deps.removeDepartment(node.id) } catch { /* best effort */ }
      } else {
        creation = {
          deptId: node.id,
          name: node.name,
          nameKey: plan.cluster.key,
          createdAt: now,
          tasks: restores,
        }
        department = node
        state = {
          ...state,
          creations: [...state.creations, { deptId: node.id, name: node.name, createdAt: now }]
            .slice(-MAX_CREATION_RECORDS),
          createdNameKeys: [...new Set([...state.createdNameKeys, plan.cluster.key])],
          lastCreation: creation,
        }
      }
    }

    const digestAt = maybeDigest(
      state,
      department ? [...deps.departments, department] : deps.departments,
      withCreatedTasks(deps.tasks, creation, department?.id),
      now,
      deps.t,
      deps.notifyPet,
    )
    state = digestAt.state
    write(state)
    publishOrgOrganiser(state)

    if (creation && deps.toast) {
      deps.toast(
        'success',
        deps.t('dept.organiser.created', { name: creation.name, count: String(creation.tasks.length) }),
        UNDO_TOAST_MS,
        {
          label: deps.t('dept.organiser.undo'),
          ariaLabel: deps.t('dept.organiser.undoAria', { name: creation.name }),
          onClick: () => { void undoOrgCreation(deps, creation!) },
        },
      )
    }

    if (creation) {
      return { status: 'created', creation, department: department ?? undefined, digest: digestAt.digest, state }
    }
    if (plan.reason === 'rate-limited') {
      return { status: 'rate-limited', reason: plan.reason, digest: digestAt.digest, state }
    }
    return { status: 'no-work', reason: plan.reason, digest: digestAt.digest, state }
  } catch (error) {
    disableOnce(deps, error)
    return { status: 'disabled', state }
  }
}

// ── Undo ──────────────────────────────────────────────────────────────────────

export interface OrgUndoDeps {
  t: OrgTranslate
  removeDepartment: (id: string) => void
  routeTask: OrgRouteTask
  toast?: OrgRunDeps['toast']
  readState?: () => OrgOrganiserState
  writeState?: (state: OrgOrganiserState) => void
}

export interface OrgUndoResult {
  ok: boolean
  restored: number
  failed: number
  already?: boolean
}

/**
 * Remove the created node and return every task it took to exactly the
 * department and `routedBy` it had before. The record is cleared and the name
 * tombstoned, so a later pass cannot grow the same node again.
 */
export async function undoOrgCreation(deps: OrgUndoDeps, record: OrgUndoRecord): Promise<OrgUndoResult> {
  const read = deps.readState ?? readOrgOrganiserState
  const write = deps.writeState ?? writeOrgOrganiserState
  let state = normalizeState(read())

  if (!state.lastCreation || state.lastCreation.deptId !== record.deptId) {
    return { ok: true, restored: 0, failed: 0, already: true }
  }

  try {
    deps.removeDepartment(record.deptId)
    let restored = 0
    let failed = 0
    for (const entry of record.tasks) {
      try {
        const result = await deps.routeTask(entry.taskId, entry.departmentId, entry.routedBy)
        if (result.ok) restored += 1
        else failed += 1
      } catch {
        failed += 1
      }
    }

    state = {
      ...state,
      tombstones: [...new Set([...state.tombstones, record.nameKey])].slice(-MAX_TOMBSTONES),
      createdNameKeys: state.createdNameKeys.filter(key => key !== record.nameKey),
      lastCreation: null,
    }
    write(state)
    publishOrgOrganiser(state)

    if (deps.toast) {
      if (failed > 0) {
        deps.toast('warning', deps.t('dept.organiser.undoFailed', { count: String(failed) }), UNDO_TOAST_MS)
      } else {
        deps.toast('success', deps.t('dept.organiser.undone', { name: record.name }))
      }
    }
    return { ok: failed === 0, restored, failed }
  } catch (error) {
    disableOnce(deps, error)
    return { ok: false, restored: 0, failed: record.tasks.length }
  }
}

/** The newest automatic node while its Undo window is open. */
export function activeUndoRecord(state: OrgOrganiserState, now: number): OrgUndoRecord | null {
  const record = state.lastCreation
  if (!record) return null
  return now - record.createdAt <= ORG_UNDO_WINDOW_MS ? record : null
}
