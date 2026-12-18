/**
 * The self-organising company: when the work itself proves the tree is wrong.
 *
 * The renderer used to grow a department from unplaced task titles. That was a
 * second authority and it could fight the person editing the tree. This pass is
 * the only structural writer now, and it is deliberately conservative:
 *
 *   * it reads a department's task history, not its folder;
 *   * a sub-department is created only when one department's work clearly
 *     splits into at least two kinds of at least three tasks each;
 *   * a sibling is created only when one kind recurs across at least two
 *     departments and no department already names that kind;
 *   * at most two changes per pass, one of each kind;
 *   * a name the user deleted is tombstoned and never recreated;
 *   * a task filed by the user (or a suggestion they accepted) is never moved;
 *   * every change carries a rationale and an exact Undo record.
 *
 * Pure and Electron-free so the rules can be exercised headlessly.
 */
import type {
  OrganiserChangeRecord,
  OrganiserDepartmentBefore,
  OrganiserTaskBefore,
  OrgOrganiserState,
} from './org-organiser-store'
import { filingTokens } from './task-filing'

export const ORG_PLAN_MAX_CHANGES = 2
export const ORG_SUB_MIN_CLUSTER = 3
export const ORG_SUB_MIN_KINDS = 2
export const ORG_SUB_MIN_TASKS = 6
export const ORG_SIBLING_MIN_DEPARTMENTS = 2
export const ORG_SIBLING_MIN_TASKS = 4
export const ORG_DAY_MS = 24 * 60 * 60 * 1000
/** How many completions may accumulate before a pass is worth running. */
export const ORG_DEFAULT_COMPLETION_EVERY = 5

const CLUSTER_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'your', 'you',
  'our', 'its', 'was', 'were', 'have', 'has', 'had', 'not', 'but', 'all',
  'any', 'can', 'will', 'about', 'over', 'under', 'than', 'then', 'them',
  'they', 'there', 'their', 'what', 'when', 'where', 'which', 'who', 'how',
  'are', 'is', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'at', 'by',
  'as', 'or', 'an', 'it', 'we', 'my', 'me', 'do', 'does', 'did',
  'task', 'tasks', 'file', 'files', 'work', 'update', 'updates', 'new',
  'note', 'notes', 'draft', 'final', 'doc', 'docs', 'copy', 'version',
  '任务', '文件', '文档', '一个', '这个', '那个', '我们', '你们', '他们',
  '可以', '需要', '进行', '以及', '或者', '如果', '因为', '所以', '但是',
  '然后', '已经', '还是', '就是', '可能', '相关', '一些', '所有', '工作',
])

const LATIN_TOKEN = /^[a-z0-9]+$/

export interface OrganiserDepartment {
  id: string
  name?: string
  parentId?: string
  kind?: string
  expertise?: string[]
  defaultPersonaId?: string
  positions?: Array<{ title?: string; personaId?: string }>
}

export interface OrganiserTask {
  id: string
  title?: string
  brief?: string
  labels?: string[]
  status?: string
  departmentId?: string | null
  routedBy?: 'user' | 'suggestion' | 'auto' | null
  routingReason?: string
}

export interface OrganiserChange {
  kind: 'sub' | 'sibling'
  /** Null means top level. */
  parentId: string | null
  /** New node name. */
  name: string
  /** The comparison key, used for tombstones. */
  token: string
  expertise: string[]
  taskIds: string[]
  rationale: string
  beforeDepartments: OrganiserDepartmentBefore[]
}

export interface OrganiserPlan {
  changes: OrganiserChange[]
  state: OrgOrganiserState
  reason: 'ok' | 'daily-skip' | 'nothing' | 'rate-limited'
}

function nameOf(department: OrganiserDepartment): string {
  return typeof department.name === 'string' && department.name.trim()
    ? department.name.trim()
    : department.id
}

function departmentKind(department: OrganiserDepartment): 'company' | 'department' | 'team' {
  return department.kind === 'company' || department.kind === 'team' ? department.kind : 'department'
}

function distinctive(token: { key: string; text: string }): boolean {
  if (LATIN_TOKEN.test(token.key)) {
    if (token.key.length < 3) return false
    if (/^\d+$/.test(token.key)) return false
  } else if (token.key.length < 2) {
    return false
  }
  return !CLUSTER_STOPWORDS.has(token.key)
}

/** Every token a department already answers to: names, expertise, seat titles. */
export function existingNameKeys(departments: readonly OrganiserDepartment[]): Set<string> {
  const keys = new Set<string>()
  const add = (text: string | undefined) => {
    if (!text) return
    for (const token of filingTokens(text)) keys.add(token.key)
  }
  for (const department of departments) {
    add(nameOf(department))
    for (const label of department.expertise ?? []) add(label)
    for (const position of department.positions ?? []) add(position?.title)
  }
  return keys
}

/**
 * Fold the current tree into what the organiser remembers. A known node that
 * disappeared is a deletion by the user and its name keys become tombstones; a
 * tombstoned key that is now live (the user recreated it) stops being a
 * tombstone, because the tree itself now owns that name.
 */
export function reconcileTombstones(
  state: OrgOrganiserState,
  departments: readonly OrganiserDepartment[],
): OrgOrganiserState {
  const current = departments.map(department => ({ id: department.id, name: nameOf(department) }))
  const currentIds = new Set(current.map(item => item.id))
  const liveKeys = existingNameKeys(departments)
  const goneKeys: string[] = []
  for (const known of state.knownDepartments) {
    if (currentIds.has(known.id)) continue
    for (const token of filingTokens(known.name)) goneKeys.push(token.key)
  }
  const tombstones = [...new Set([...state.tombstones, ...goneKeys])]
    .filter(key => !liveKeys.has(key))
    .slice(-80)
  return {
    ...state,
    knownDepartments: current,
    tombstones,
  }
}

/** True when a task was placed by the organiser or never placed by a person. */
export function movableTask(task: OrganiserTask): boolean {
  return task.routedBy === null || task.routedBy === undefined || task.routedBy === 'auto'
}

interface Cluster {
  key: string
  display: string
  taskIds: Set<string>
}

function taskKeys(task: OrganiserTask): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const sources = [task.title ?? '', task.brief ?? '', ...(task.labels ?? [])]
  for (const source of sources) {
    for (const token of filingTokens(source)) {
      if (!distinctive(token) || seen.has(token.key)) continue
      seen.add(token.key)
      out.push(token.key)
    }
  }
  return out
}

function clustersFor(departmentId: string, tasks: readonly OrganiserTask[]): Cluster[] {
  const buckets = new Map<string, Cluster>()
  for (const task of tasks) {
    if (task.departmentId !== departmentId || task.status === 'archived' || !movableTask(task)) continue
    for (const key of taskKeys(task)) {
      const bucket = buckets.get(key)
      if (bucket) bucket.taskIds.add(task.id)
      else buckets.set(key, { key, display: displayNameFor(key), taskIds: new Set([task.id]) })
    }
  }
  return [...buckets.values()]
    .filter(cluster => cluster.taskIds.size >= ORG_SUB_MIN_CLUSTER)
    .sort((a, b) => (
      b.taskIds.size - a.taskIds.size
      || b.key.length - a.key.length
      || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    ))
}

function displayNameFor(key: string): string {
  if (!LATIN_TOKEN.test(key) || key.length === 0) return key
  return key.charAt(0).toUpperCase() + key.slice(1)
}

function beforeFor(department: OrganiserDepartment): OrganiserDepartmentBefore {
  return {
    id: department.id,
    name: nameOf(department),
    ...(department.parentId ? { parentId: department.parentId } : {}),
    ...(Array.isArray(department.expertise) ? { expertise: department.expertise.slice() } : {}),
  }
}

function subChange(
  department: OrganiserDepartment,
  cluster: Cluster,
  blocked: Set<string>,
): OrganiserChange | null {
  if (blocked.has(cluster.key)) return null
  // A child may not reuse the parent's own name; a sibling name must not exist
  // anywhere. The blocked set carries both the existing tree and tombstones.
  return {
    kind: 'sub',
    parentId: department.id,
    name: cluster.display,
    token: cluster.key,
    expertise: [cluster.display],
    taskIds: [...cluster.taskIds],
    rationale: `${nameOf(department)} split into ${cluster.display}: ${cluster.taskIds.size} tasks share the kind “${cluster.display}”.`,
    beforeDepartments: [beforeFor(department)],
  }
}

/**
 * Plan one pass. The caller has already applied the daily/completion gate and
 * passes the current tree and tasks. The function is deterministic: ties are
 * broken by size, key length and key so the same history grows the same node.
 */
export function planOrgChanges(input: {
  departments: readonly OrganiserDepartment[]
  tasks: readonly OrganiserTask[]
  state: OrgOrganiserState
  now: number
  maxChanges?: number
}): OrganiserPlan {
  const maxChanges = Math.max(1, Math.min(2, input.maxChanges ?? ORG_PLAN_MAX_CHANGES))
  const state = reconcileTombstones(input.state, input.departments)
  const existing = existingNameKeys(input.departments)
  const tombstones = new Set(state.tombstones)
  const blocked = new Set([...existing, ...tombstones])
  const changes: OrganiserChange[] = []

  // ── Sub-department: one desk's work splits into distinct kinds ─────────────
  let bestSub: { department: OrganiserDepartment; cluster: Cluster; score: number } | null = null
  for (const department of input.departments) {
    if (departmentKind(department) !== 'department') continue
    const clusters = clustersFor(department.id, input.tasks)
    if (clusters.length < ORG_SUB_MIN_KINDS) continue
    const clustered = clusters.reduce((sum, cluster) => sum + cluster.taskIds.size, 0)
    if (clustered < ORG_SUB_MIN_TASKS) continue
    const cluster = clusters.find(item => !blocked.has(item.key))
    if (!cluster) continue
    if (!bestSub || clustered > bestSub.score) {
      bestSub = { department, cluster, score: clustered }
    }
  }
  if (bestSub) {
    const change = subChange(bestSub.department, bestSub.cluster, blocked)
    if (change) {
      changes.push(change)
      blocked.add(change.token)
    }
  }

  // ── Sibling: one kind recurs across departments and has no home ────────────
  if (changes.length < maxChanges) {
    const recurring = new Map<string, { key: string; display: string; departments: Set<string>; tasks: Set<string> }>()
    for (const task of input.tasks) {
      const departmentId = typeof task.departmentId === 'string' ? task.departmentId : ''
      if (!departmentId || task.status === 'archived' || !movableTask(task)) continue
      for (const key of taskKeys(task)) {
        const bucket = recurring.get(key)
        if (bucket) {
          bucket.departments.add(departmentId)
          bucket.tasks.add(task.id)
        } else {
          recurring.set(key, {
            key,
            display: displayNameFor(key),
            departments: new Set([departmentId]),
            tasks: new Set([task.id]),
          })
        }
      }
    }
    const candidates = [...recurring.values()]
      .filter(bucket => bucket.departments.size >= ORG_SIBLING_MIN_DEPARTMENTS)
      .filter(bucket => bucket.tasks.size >= ORG_SIBLING_MIN_TASKS)
      .filter(bucket => !blocked.has(bucket.key))
      .sort((a, b) => (
        b.departments.size - a.departments.size
        || b.tasks.size - a.tasks.size
        || b.key.length - a.key.length
        || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      ))
    const chosen = candidates[0]
    if (chosen) {
      const involved = input.departments.filter(department => chosen.departments.has(department.id))
      const parentIds = new Set(involved.map(department => department.parentId ?? ''))
      const parentId = parentIds.size === 1 ? ([...parentIds][0] || null) : null
      changes.push({
        kind: 'sibling',
        parentId,
        name: chosen.display,
        token: chosen.key,
        expertise: [chosen.display],
        taskIds: [...chosen.tasks],
        rationale: `Recurring ${chosen.display} work across ${involved.map(nameOf).join(', ')}: ${chosen.tasks.size} tasks had no dedicated desk.`,
        beforeDepartments: involved.map(beforeFor),
      })
      blocked.add(chosen.key)
    }
  }

  return {
    changes: changes.slice(0, maxChanges),
    state,
    reason: changes.length ? 'ok' : 'nothing',
  }
}

/**
 * The task snapshot Undo must restore. Captured before the filing write, so a
 * route callback that mutates its argument cannot rewrite history.
 */
export function taskBefore(task: OrganiserTask): OrganiserTaskBefore {
  return {
    taskId: task.id,
    departmentId: typeof task.departmentId === 'string' ? task.departmentId : null,
    routedBy: task.routedBy ?? null,
    ...(typeof task.routingReason === 'string' && task.routingReason
      ? { routingReason: task.routingReason }
      : {}),
  }
}

export function changeRecord(
  change: OrganiserChange,
  beforeTasks: OrganiserTaskBefore[],
  now: number,
  makeId: () => string,
): OrganiserChangeRecord {
  return {
    id: makeId(),
    createdAt: now,
    kind: change.kind,
    rationale: change.rationale,
    createdIds: [], // filled by the runtime once the node id exists
    before: {
      departments: change.beforeDepartments,
      tasks: beforeTasks,
    },
  }
}
