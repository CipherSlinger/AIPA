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
 *   * an organiser-created sibling desk is collapsed again only when it is
 *     clearly underused (at most one non-archived task) or its expertise is
 *     now covered elsewhere and at most two tasks remain; user-owned desks,
 *     the active/pinned desks, and any desk the user edited are never touched;
 *   * at most two changes per pass, one of each kind;
 *   * a name the user deleted (or the organiser collapsed) is tombstoned and
 *     never recreated unless Undo restores the desk;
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
/**
 * Collapse thresholds for an organiser-created sibling desk. Deliberately much
 * lower than the creation thresholds (4 tasks across 2 departments): a desk
 * that has fallen to at most one task is no longer worth a separate node, and
 * overlapping expertise justifies collapsing while up to two tasks remain.
 */
export const ORG_COLLAPSE_MAX_TASKS = 1
export const ORG_COLLAPSE_OVERLAP_MAX_TASKS = 2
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

/** Provenance the organiser stamps on a node it created (see org-store). */
export interface OrganiserDepartmentMeta {
  kind?: string
  token?: string
  name?: string
  rationale?: string
  createdAt?: number
  sources?: string[]
  origins?: Record<string, string>
  /** Expertise the organiser wrote at creation; a later user edit pins the desk. */
  expertise?: string[]
  /** Per-source expertise before and after creation stripped moved-only tags. */
  sourceExpertiseBefore?: Record<string, string[]>
  sourceExpertiseAfter?: Record<string, string[]>
  pinned?: boolean
}

export interface OrganiserDepartment {
  id: string
  name?: string
  parentId?: string
  kind?: string
  expertise?: string[]
  charter?: string
  handbook?: string
  defaultPersonaId?: string
  positions?: Array<{ title?: string; personaId?: string }>
  organiser?: OrganiserDepartmentMeta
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
  kind: 'sub' | 'sibling' | 'collapse'
  /** Null means top level. */
  parentId: string | null
  /** New node name (creation) or the removed node's name (collapse). */
  name: string
  /** The comparison key, used for tombstones. */
  token: string
  expertise: string[]
  taskIds: string[]
  rationale: string
  beforeDepartments: OrganiserDepartmentBefore[]
  /** Creation: source department ids, stamped on the new node's marker. */
  sources?: string[]
  /**
   * Creation: expertise left on parent/source desks after the split. Only
   * desks whose tags actually changed are listed; an empty list means the
   * desk has no remaining tag and the store drops the property.
   */
  departmentExpertise?: Record<string, string[]>
  /** Creation: original department per moved task, for a later collapse. */
  taskOrigins?: Record<string, string>
  /** Collapse: the organiser-created node to remove. */
  removedId?: string
  /** Collapse: destination department per returned task. */
  taskTargets?: Record<string, string>
  /**
   * Collapse: destination department per archived task whose experience entry
   * must move with the retired desk's lessons. Archived tasks stay archived
   * and un-filed; only their lesson log follows the same owner rule.
   */
  archivedExperienceTargets?: Record<string, string>
  /**
   * Collapse: per surviving destination desk, the full expertise list it
   * should have after moved-only tags stripped at creation are returned. Only
   * desks whose list actually changes are listed (and captured in
   * `beforeDepartments` for Undo).
   */
  expertiseRestore?: Record<string, string[]>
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

// Mirrors org-store's per-node bounds without importing it (this module stays
// Electron-free). The store re-validates on write either way.
const MAX_EXPERTISE_LABELS = 12
const MAX_EXPERTISE_LABEL_CHARS = 40

function normalizeLabels(values: readonly string[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const label = value.trim().slice(0, MAX_EXPERTISE_LABEL_CHARS).trim()
    if (!label) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(label)
    if (out.length >= MAX_EXPERTISE_LABELS) break
  }
  return out
}

function taskKeySet(tasks: readonly OrganiserTask[]): Set<string> {
  const keys = new Set<string>()
  for (const task of tasks) {
    for (const key of taskKeys(task)) keys.add(key)
  }
  return keys
}

function labelHitsTaskKeys(label: string, keys: ReadonlySet<string>): boolean {
  if (keys.size === 0) return false
  return filingTokens(label).some(token => keys.has(token.key))
}

/**
 * Split a desk's expertise tags against the tasks moving out and the tasks
 * staying. A tag that covers a moved task goes to the child; a tag that still
 * covers a remaining task (or covers nothing we can see) stays on the parent.
 * Shared tags stay on both; only a tag that describes moved work exclusively
 * is removed from the parent.
 */
function classifyExpertiseTags(
  tags: readonly string[],
  movedKeys: ReadonlySet<string>,
  remainingKeys: ReadonlySet<string>,
): { child: string[]; kept: string[]; dropped: boolean } {
  const child: string[] = []
  const kept: string[] = []
  let dropped = false
  for (const tag of tags) {
    const hitsMoved = labelHitsTaskKeys(tag, movedKeys)
    const hitsRemaining = labelHitsTaskKeys(tag, remainingKeys)
    if (hitsMoved) child.push(tag)
    if (hitsRemaining || !hitsMoved) kept.push(tag)
    else dropped = true
  }
  return { child, kept, dropped }
}

function subExpertise(
  department: OrganiserDepartment,
  movedTasks: readonly OrganiserTask[],
  remainingTasks: readonly OrganiserTask[],
  fallbackDisplay: string,
): { expertise: string[]; departmentExpertise?: Record<string, string[]> } {
  const sourceTags = normalizeLabels(department.expertise)
  if (sourceTags.length === 0) return { expertise: [fallbackDisplay] }
  const split = classifyExpertiseTags(
    sourceTags,
    taskKeySet(movedTasks),
    taskKeySet(remainingTasks),
  )
  // No parent tag describes the moved tasks: inheritance is more useful than
  // inventing a tag, so the child keeps the parent's vocabulary.
  const expertise = split.child.length ? split.child : sourceTags
  return {
    expertise,
    ...(split.dropped ? { departmentExpertise: { [department.id]: split.kept } } : {}),
  }
}

function siblingExpertise(
  involved: readonly OrganiserDepartment[],
  tasks: readonly OrganiserTask[],
  movedTaskIds: ReadonlySet<string>,
  fallbackDisplay: string,
): { expertise: string[]; departmentExpertise?: Record<string, string[]> } {
  const tagCounts = new Map<string, number>()
  const tagSpelling = new Map<string, string>()
  const tagOrder: string[] = []
  const matchingTags: string[] = []
  const matchingSeen = new Set<string>()
  const departmentExpertise: Record<string, string[]> = {}
  let anyChanged = false

  for (const department of involved) {
    const sourceTags = normalizeLabels(department.expertise)
    if (sourceTags.length === 0) continue
    const movedTasks = tasks.filter(task =>
      movedTaskIds.has(task.id) && task.departmentId === department.id)
    const remainingTasks = tasks.filter(task =>
      task.departmentId === department.id
      && task.status !== 'archived'
      && !movedTaskIds.has(task.id))
    const split = classifyExpertiseTags(
      sourceTags,
      taskKeySet(movedTasks),
      taskKeySet(remainingTasks),
    )
    if (split.dropped) {
      departmentExpertise[department.id] = split.kept
      anyChanged = true
    }
    for (const tag of sourceTags) {
      const key = tag.toLowerCase()
      if (!tagCounts.has(key)) {
        tagCounts.set(key, 0)
        tagSpelling.set(key, tag)
        tagOrder.push(key)
      }
      tagCounts.set(key, (tagCounts.get(key) ?? 0) + 1)
    }
    for (const tag of split.child) {
      const key = tag.toLowerCase()
      if (matchingSeen.has(key)) continue
      matchingSeen.add(key)
      matchingTags.push(tag)
    }
  }

  const movedKeys = taskKeySet(tasks.filter(task => movedTaskIds.has(task.id)))
  // Shared tags (present on at least two source desks) are the clearest
  // signal the sibling really owns that kind; otherwise fall back to source
  // tags that describe the moved tasks, then to the new desk's name.
  const shared = tagOrder
    .filter(key => (tagCounts.get(key) ?? 0) >= 2)
    .map(key => tagSpelling.get(key) as string)
    .filter(label => labelHitsTaskKeys(label, movedKeys))
  const expertise = normalizeLabels(
    shared.length ? shared : matchingTags.length ? matchingTags : [fallbackDisplay],
  )
  return {
    expertise,
    ...(anyChanged ? { departmentExpertise } : {}),
  }
}

function subChange(
  department: OrganiserDepartment,
  cluster: Cluster,
  blocked: Set<string>,
  tasks: readonly OrganiserTask[],
): OrganiserChange | null {
  if (blocked.has(cluster.key)) return null
  const movedTasks = tasks.filter(task =>
    cluster.taskIds.has(task.id) && task.departmentId === department.id)
  const remainingTasks = tasks.filter(task =>
    task.departmentId === department.id
    && task.status !== 'archived'
    && !cluster.taskIds.has(task.id))
  const planned = subExpertise(department, movedTasks, remainingTasks, cluster.display)
  // A child may not reuse the parent's own name; a sibling name must not exist
  // anywhere. The blocked set carries both the existing tree and tombstones.
  return {
    kind: 'sub',
    parentId: department.id,
    name: cluster.display,
    token: cluster.key,
    expertise: planned.expertise,
    taskIds: [...cluster.taskIds],
    rationale: `${nameOf(department)} split into ${cluster.display}: ${cluster.taskIds.size} tasks share the kind “${cluster.display}”.`,
    beforeDepartments: [beforeFor(department)],
    sources: [department.id],
    ...(planned.departmentExpertise ? { departmentExpertise: planned.departmentExpertise } : {}),
    taskOrigins: Object.fromEntries([...cluster.taskIds].map(taskId => [taskId, department.id])),
  }
}

// ── Collapse: retire an organiser-created sibling desk ──────────────────────

interface ValidatedOrganiserMeta {
  kind: 'sub' | 'sibling'
  token: string
  name: string
  rationale: string
  sources: string[]
  origins?: Record<string, string>
  expertise?: string[]
  sourceExpertiseBefore?: Record<string, string[]>
  sourceExpertiseAfter?: Record<string, string[]>
  pinned?: boolean
}

function labelMap(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  for (const [deptId, labels] of Object.entries(value as Record<string, unknown>)) {
    if (typeof deptId !== 'string' || !deptId.trim() || !Array.isArray(labels)) continue
    if (Object.keys(out).length >= 50) break
    out[deptId] = normalizeLabels(labels.filter((label): label is string => typeof label === 'string'))
  }
  return Object.keys(out).length ? out : undefined
}

/** Read the organiser marker defensively; absent/malformed means user-owned. */
function organiserMeta(department: OrganiserDepartment): ValidatedOrganiserMeta | null {
  const raw = department.organiser
  if (!raw || typeof raw !== 'object') return null
  if (raw.kind !== 'sub' && raw.kind !== 'sibling') return null
  const token = typeof raw.token === 'string' && raw.token.trim() ? raw.token.trim() : ''
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : ''
  const rationale = typeof raw.rationale === 'string' && raw.rationale.trim() ? raw.rationale.trim() : ''
  const sources = Array.isArray(raw.sources)
    ? raw.sources.filter((id): id is string => typeof id === 'string' && !!id)
    : []
  if (!token || !name || !rationale || sources.length === 0) return null
  const origins: Record<string, string> = {}
  if (raw.origins && typeof raw.origins === 'object' && !Array.isArray(raw.origins)) {
    for (const [taskId, deptId] of Object.entries(raw.origins as Record<string, unknown>)) {
      if (typeof taskId === 'string' && taskId && typeof deptId === 'string' && deptId) {
        origins[taskId] = deptId
      }
    }
  }
  const expertise = normalizeLabels(Array.isArray(raw.expertise)
    ? raw.expertise.filter((label): label is string => typeof label === 'string')
    : undefined)
  const sourceExpertiseBefore = labelMap(raw.sourceExpertiseBefore)
  const sourceExpertiseAfter = labelMap(raw.sourceExpertiseAfter)
  return {
    kind: raw.kind,
    token,
    name,
    rationale,
    sources,
    ...(Object.keys(origins).length ? { origins } : {}),
    ...(expertise.length ? { expertise } : {}),
    ...(sourceExpertiseBefore ? { sourceExpertiseBefore } : {}),
    ...(sourceExpertiseAfter ? { sourceExpertiseAfter } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
  }
}

function sameLabels(left: readonly string[] | undefined, right: readonly string[]): boolean {
  const a = (left ?? []).map(label => label.trim().toLowerCase()).filter(Boolean).sort()
  const b = right.map(label => label.trim().toLowerCase()).filter(Boolean).sort()
  return a.length === b.length && a.every((label, index) => label === b[index])
}

/** The kind keys a sibling desk answers to: its expertise and creation token. */
function expertiseKeysOf(department: OrganiserDepartment, meta: ValidatedOrganiserMeta): Set<string> {
  const keys = new Set<string>([meta.token])
  for (const label of department.expertise ?? []) {
    for (const token of filingTokens(label)) keys.add(token.key)
  }
  return keys
}

/** Another live department that already covers this sibling desk's kind. */
function overlappingDepartment(
  node: OrganiserDepartment,
  meta: ValidatedOrganiserMeta,
  departments: readonly OrganiserDepartment[],
): OrganiserDepartment | null {
  const keys = expertiseKeysOf(node, meta)
  for (const other of departments) {
    if (other.id === node.id) continue
    for (const token of existingNameKeys([other])) {
      if (keys.has(token)) return other
    }
  }
  return null
}

interface CollapsePlan {
  change: OrganiserChange
  tokenKeys: string[]
}

function removedExpertiseLabels(before: readonly string[], after: readonly string[]): string[] {
  const kept = new Set(after.map(label => label.toLowerCase()))
  const seen = new Set<string>()
  const out: string[] = []
  for (const label of normalizeLabels(before)) {
    const key = label.toLowerCase()
    if (kept.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(label)
  }
  return out
}

function appendExpertiseLabels(base: readonly string[], extra: readonly string[]): string[] {
  return normalizeLabels([...base, ...extra])
}

function targetPinned(department: OrganiserDepartment): boolean {
  return organiserMeta(department)?.pinned === true
}

/** True when a desk's own marker says a user edited its expertise or pinned it. */
function ownExpertiseEdited(department: OrganiserDepartment): boolean {
  const own = organiserMeta(department)
  if (!own) return false
  if (own.pinned) return true
  const expected = own.expertise?.length ? own.expertise : [own.name]
  return !sameLabels(department.expertise, expected)
}

interface ExpertiseReturnPlan {
  restore: Record<string, string[]>
  before: OrganiserDepartmentBefore[]
}

/**
 * Return moved-only expertise tags to the origin desks when a sibling desk is
 * collapsed. Two cases, both conservative:
 *
 *   * A new sibling carries per-source snapshots (`sourceExpertiseBefore` /
 *     `sourceExpertiseAfter`) written when the tags were stripped. A source
 *     whose current expertise still equals the post-split snapshot gets its
 *     exact pre-split list back; a source edited since is left untouched. A
 *     vanished source's tags are matched against the tasks returning to the
 *     fallback desk instead. A pinned desk is never rewritten.
 *   * A legacy sibling marker has only the propagated `organiser.expertise`
 *     (no snapshots). Its tags are only added to surviving origins whose
 *     returning tasks mention them, never to a pinned or marker-edited desk.
 */
function planExpertiseReturn(
  node: OrganiserDepartment,
  meta: ValidatedOrganiserMeta,
  byId: Map<string, OrganiserDepartment>,
  survivingSources: readonly string[],
  fallbackTarget: string,
  here: readonly OrganiserTask[],
  targetMap: Record<string, string>,
): ExpertiseReturnPlan {
  const restore: Record<string, string[]> = {}
  const before: OrganiserDepartmentBefore[] = []
  const returnedByTarget = new Map<string, OrganiserTask[]>()
  for (const task of here) {
    const targetId = targetMap[task.id] ?? fallbackTarget
    if (!targetId || targetId === node.id || !byId.has(targetId)) continue
    const list = returnedByTarget.get(targetId)
    if (list) list.push(task)
    else returnedByTarget.set(targetId, [task])
  }
  const currentOf = (id: string): string[] => normalizeLabels(byId.get(id)?.expertise)
  const desired = new Map<string, string[]>()
  const beforeSnapshots = meta.sourceExpertiseBefore
  const afterSnapshots = meta.sourceExpertiseAfter
  const hasSnapshots = !!beforeSnapshots && !!afterSnapshots

  if (hasSnapshots) {
    for (const sourceId of meta.sources) {
      if (sourceId === node.id) continue
      const beforeLabels = beforeSnapshots[sourceId]
      const afterLabels = afterSnapshots[sourceId]
      if (!beforeLabels || !afterLabels) continue
      const removed = removedExpertiseLabels(beforeLabels, afterLabels)
      if (removed.length === 0) continue
      const target = byId.get(sourceId)
      if (!target || !survivingSources.includes(sourceId)) {
        // The origin desk is gone: return removed tags the tasks carrying them
        // are actually coming back to, never to a pinned/re-edited desk.
        const fallback = byId.get(fallbackTarget)
        if (!fallback || fallbackTarget === node.id) continue
        if (targetPinned(fallback)) continue
        const fallbackAfter = afterSnapshots[fallbackTarget]
        if (fallbackAfter !== undefined && !sameLabels(fallback.expertise, fallbackAfter)) continue
        if (fallbackAfter === undefined && ownExpertiseEdited(fallback)) continue
        const tasks = returnedByTarget.get(fallbackTarget) ?? []
        if (!tasks.length) continue
        const keys = taskKeySet(tasks)
        const matching = removed.filter(label => labelHitsTaskKeys(label, keys))
        if (!matching.length) continue
        const base = desired.get(fallbackTarget) ?? currentOf(fallbackTarget)
        desired.set(fallbackTarget, appendExpertiseLabels(base, matching))
        continue
      }
      // Pinned or user-edited since the split: leave the user's list alone.
      if (targetPinned(target)) continue
      if (!sameLabels(currentOf(sourceId), afterLabels)) continue
      const existing = desired.get(sourceId)
      desired.set(
        sourceId,
        existing ? appendExpertiseLabels(beforeLabels, existing) : normalizeLabels(beforeLabels),
      )
    }
  } else {
    const candidates = normalizeLabels(meta.expertise)
    if (candidates.length) {
      for (const targetId of survivingSources) {
        if (targetId === node.id) continue
        const target = byId.get(targetId)
        if (!target || ownExpertiseEdited(target)) continue
        const tasks = returnedByTarget.get(targetId) ?? []
        if (!tasks.length) continue
        const keys = taskKeySet(tasks)
        const matching = candidates.filter(label => labelHitsTaskKeys(label, keys))
        if (!matching.length) continue
        desired.set(targetId, appendExpertiseLabels(currentOf(targetId), matching))
      }
    }
  }

  for (const [targetId, labels] of desired) {
    if (targetId === node.id) continue
    const target = byId.get(targetId)
    if (!target) continue
    if (sameLabels(currentOf(targetId), labels)) continue
    restore[targetId] = normalizeLabels(labels)
    before.push({
      id: target.id,
      name: nameOf(target),
      ...(target.parentId ? { parentId: target.parentId } : {}),
      expertise: Array.isArray(target.expertise) ? target.expertise.slice() : [],
    })
  }
  return { restore, before }
}

/**
 * Plan at most one collapse. Only a node the organiser itself created as a
 * sibling is eligible, and only while its name, charter and expertise still
 * match what the organiser wrote (a user edit pins it). The active department,
 * any department with a manual session filing, any desk with positions or a
 * handbook, and any desk with a non-organiser-routed task are never touched.
 */
function planCollapse(
  departments: readonly OrganiserDepartment[],
  tasks: readonly OrganiserTask[],
  protectedIds: ReadonlySet<string>,
): CollapsePlan | null {
  const byId = new Map(departments.map(department => [department.id, department]))
  interface Candidate {
    node: OrganiserDepartment
    linked: OrganiserTask[]
    overlap: OrganiserDepartment | null
    targets: Record<string, string>
    change: OrganiserChange
    tokenKeys: string[]
  }
  const candidates: Candidate[] = []

  for (const node of departments) {
    if (departmentKind(node) !== 'department') continue
    if (protectedIds.has(node.id)) continue
    const meta = organiserMeta(node)
    if (!meta || meta.kind !== 'sibling') continue
    // Undoing a collapse pins the restored desk so the next pass does not
    // immediately collapse it again.
    if (meta.pinned) continue
    // A user edit pins the desk: never collapse a node the user has shaped.
    if (nameOf(node) !== meta.name) continue
    if ((node.charter ?? '').trim() !== meta.rationale) continue
    // Creation now records the propagated expertise; older markers fall back
    // to the name they were created with.
    const expectedExpertise = meta.expertise?.length ? meta.expertise : [meta.name]
    if (!sameLabels(node.expertise, expectedExpertise)) continue
    if ((node.positions?.length ?? 0) > 0) continue
    if (typeof node.handbook === 'string' && node.handbook.trim()) continue
    if (departments.some(other => other.parentId === node.id)) continue

    const survivingSources = meta.sources.filter(id =>
      id !== node.id && byId.has(id))
    if (survivingSources.length === 0) continue

    const here = tasks.filter(task => task.departmentId === node.id)
    // Any task a person (or an accepted suggestion) filed, archived included,
    // pins the desk: the organiser must never move or orphan it.
    if (here.some(task => !movableTask(task))) continue
    const linked = here.filter(task => task.status !== 'archived')

    const overlap = overlappingDepartment(node, meta, departments)
    const underused = linked.length <= ORG_COLLAPSE_MAX_TASKS
    const overlapCollapse = !!overlap && linked.length <= ORG_COLLAPSE_OVERLAP_MAX_TASKS
    if (!underused && !overlapCollapse) continue

    const overlapSource = overlap && survivingSources.includes(overlap.id) ? overlap : null
    const fallbackTarget = overlapSource?.id ?? survivingSources[0]
    const targetFor = (taskId: string): string => {
      const origin = meta.origins?.[taskId]
      return typeof origin === 'string' && survivingSources.includes(origin)
        ? origin
        : fallbackTarget
    }
    const targets: Record<string, string> = {}
    for (const task of linked) targets[task.id] = targetFor(task.id)
    // Archived tasks stay archived and un-re-filed, but their experience
    // entries must not disappear with the retired desk: return each lesson log
    // to the same origin desk (or surviving fallback) the active work uses.
    const archivedExperienceTargets: Record<string, string> = {}
    for (const task of here) {
      if (task.status === 'archived') archivedExperienceTargets[task.id] = targetFor(task.id)
    }
    const expertiseReturn = planExpertiseReturn(
      node,
      meta,
      byId,
      survivingSources,
      fallbackTarget,
      here,
      { ...archivedExperienceTargets, ...targets },
    )

    const targetNames = [...new Set(
      (linked.length ? Object.values(targets) : [fallbackTarget]).map(id => byId.get(id)).filter(Boolean).map(item => nameOf(item as OrganiserDepartment)),
    )].join(', ')
    const kindLabel = node.expertise?.length ? node.expertise.join(', ') : meta.name
    let rationale: string
    if (overlapCollapse && !underused && overlap) {
      rationale = `Retired sibling desk ${meta.name}: its expertise “${kindLabel}” is already covered by ${nameOf(overlap)}; ${linked.length} task(s) returned to ${targetNames}.`
    } else if (linked.length === 0) {
      rationale = `Retired sibling desk ${meta.name}: no active tasks remain; ${targetNames} can absorb the kind again.`
    } else {
      rationale = `Retired sibling desk ${meta.name}: only ${linked.length} task(s) remain (a separate sibling desk needs more than ${ORG_COLLAPSE_MAX_TASKS}); returned to ${targetNames}.`
    }

    const tokenKeys = [...new Set([
      meta.token,
      ...filingTokens(meta.name).map(token => token.key),
    ])]
    candidates.push({
      node,
      linked,
      overlap,
      targets,
      tokenKeys,
      change: {
        kind: 'collapse',
        parentId: node.parentId ?? null,
        name: nameOf(node),
        token: meta.token,
        expertise: Array.isArray(node.expertise) ? node.expertise.slice() : [],
        taskIds: linked.map(task => task.id),
        rationale,
        beforeDepartments: expertiseReturn.before,
        removedId: node.id,
        taskTargets: targets,
        ...(Object.keys(archivedExperienceTargets).length
          ? { archivedExperienceTargets }
          : {}),
        ...(Object.keys(expertiseReturn.restore).length
          ? { expertiseRestore: expertiseReturn.restore }
          : {}),
      },
    })
  }

  candidates.sort((a, b) => (
    a.linked.length - b.linked.length
    || Number(Boolean(b.overlap)) - Number(Boolean(a.overlap))
    || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0)
  ))
  const chosen = candidates[0]
  return chosen ? { change: chosen.change, tokenKeys: chosen.tokenKeys } : null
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
  /**
   * Departments the user pinned in effect: the active desk and any desk with a
   * manual session filing. Collapse never removes one of them.
   */
  protectedDepartmentIds?: readonly string[]
}): OrganiserPlan {
  const maxChanges = Math.max(1, Math.min(2, input.maxChanges ?? ORG_PLAN_MAX_CHANGES))
  const state = reconcileTombstones(input.state, input.departments)
  const existing = existingNameKeys(input.departments)
  const tombstones = new Set(state.tombstones)
  const blocked = new Set([...existing, ...tombstones])
  const changes: OrganiserChange[] = []
  const protectedIds = new Set(input.protectedDepartmentIds ?? [])
  const collapsingIds = new Set<string>()

  // ── Collapse: an organiser-created sibling desk no longer earns a node ─────
  // Runs before growth so a retired desk's name is already blocked for this
  // pass and the next pass does not immediately recreate what was collapsed.
  if (changes.length < maxChanges) {
    const collapse = planCollapse(input.departments, input.tasks, protectedIds)
    if (collapse) {
      changes.push(collapse.change)
      if (collapse.change.removedId) collapsingIds.add(collapse.change.removedId)
      for (const key of collapse.tokenKeys) blocked.add(key)
    }
  }

  // ── Sub-department: one desk's work splits into distinct kinds ─────────────
  let bestSub: { department: OrganiserDepartment; cluster: Cluster; score: number } | null = null
  if (changes.length < maxChanges) {
    for (const department of input.departments) {
      if (collapsingIds.has(department.id)) continue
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
  }
  if (bestSub) {
    const change = subChange(bestSub.department, bestSub.cluster, blocked, input.tasks)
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
      if (!departmentId || collapsingIds.has(departmentId) || task.status === 'archived' || !movableTask(task)) continue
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
      const taskOrigins: Record<string, string> = {}
      let originCount = 0
      for (const task of input.tasks) {
        if (!chosen.tasks.has(task.id)) continue
        if (originCount >= 200) break
        const sourceId = typeof task.departmentId === 'string' ? task.departmentId : ''
        if (!sourceId) continue
        taskOrigins[task.id] = sourceId
        originCount += 1
      }
      const planned = siblingExpertise(involved, input.tasks, chosen.tasks, chosen.display)
      changes.push({
        kind: 'sibling',
        parentId,
        name: chosen.display,
        token: chosen.key,
        expertise: planned.expertise,
        taskIds: [...chosen.tasks],
        rationale: `Recurring ${chosen.display} work across ${involved.map(nameOf).join(', ')}: ${chosen.tasks.size} tasks had no dedicated desk.`,
        beforeDepartments: involved.map(beforeFor),
        sources: involved.map(department => department.id),
        ...(planned.departmentExpertise ? { departmentExpertise: planned.departmentExpertise } : {}),
        taskOrigins,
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

// Bounds the collapse's restored-expertise audit map the same way org-store
// bounds persisted maps; the store re-validates on read/write either way.
const MAX_RESTORE_DEPARTMENTS = 50
const MAX_DEPARTMENT_ID_CHARS = 200

function restoreMapForRecord(
  value: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  let count = 0
  for (const [deptId, labels] of Object.entries(value)) {
    if (count >= MAX_RESTORE_DEPARTMENTS) break
    if (typeof deptId !== 'string' || !Array.isArray(labels)) continue
    const id = deptId.trim()
    if (!id || id.length > MAX_DEPARTMENT_ID_CHARS) continue
    out[id] = normalizeLabels(labels)
    count += 1
  }
  return Object.keys(out).length ? out : undefined
}

export function changeRecord(
  change: OrganiserChange,
  beforeTasks: OrganiserTaskBefore[],
  now: number,
  makeId: () => string,
): OrganiserChangeRecord {
  const expertiseRestore = restoreMapForRecord(change.expertiseRestore)
  return {
    id: makeId(),
    createdAt: now,
    kind: change.kind,
    rationale: change.rationale,
    createdIds: [], // filled by the runtime once the node id exists
    ...(expertiseRestore ? { expertiseRestore } : {}),
    before: {
      departments: change.beforeDepartments,
      tasks: beforeTasks,
    },
  }
}
