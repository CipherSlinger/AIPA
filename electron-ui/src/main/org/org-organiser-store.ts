/**
 * Durable memory for the main-side self-organising pass.
 *
 * The pass must remember four things across launches: when it last ran, how
 * many completions have accumulated, which names the user deleted (never grow
 * them back) and the one structural change whose Undo is still offered. Each
 * change record and history row also keeps the bounded collapse audit map of
 * expertise returned to surviving desks (when a collapse restored any).
 *
 * This is a separate file from `org-chart.json` on purpose. The tree changes
 * when the user edits it; the organiser's memory changes when work finishes.
 * Keeping them apart means a burst of completions never rewrites the tree, and
 * a hand-edited tree cannot corrupt the pass's own state.
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'
import type { OrgStoreDepartment } from './org-store'

const log = createLogger('org-organiser-store')

export const ORG_ORGANISER_VERSION = 1
const STORE_FILE = 'org-organiser.json'
const MAX_TOMBSTONES = 80
const MAX_KNOWN_DEPARTMENTS = 2000
/** How many recent structural changes the panel history keeps, newest first. */
export const ORG_ORGANISER_HISTORY_MAX = 5
const MAX_HISTORY_NAMES = 20
const MAX_HISTORY_RATIONALE = 1200
/** Bounds for the collapse's restored-expertise audit map. */
const MAX_RESTORE_DEPARTMENTS = 50
const MAX_RESTORE_LABELS = 12
const MAX_RESTORE_LABEL_CHARS = 40
const MAX_DEPARTMENT_ID_CHARS = 200

export interface OrganiserDepartmentBefore {
  id: string
  name?: string
  parentId?: string
  expertise?: string[]
}

export interface OrganiserTaskBefore {
  taskId: string
  departmentId: string | null
  routedBy: 'user' | 'suggestion' | 'auto' | null
  routingReason?: string
}

export interface OrganiserChangeRecord {
  id: string
  createdAt: number
  kind: 'sub' | 'sibling' | 'collapse'
  /** One line the org panel can show, and the reason recorded on moved tasks. */
  rationale: string
  createdIds: string[]
  /** Display names of the desks created (or removed) by this change. */
  names?: string[]
  /**
   * Nodes the organiser removed (a collapse). Stored whole so Undo can restore
   * the desk with its charter, persona, experience log and organiser marker.
   */
  removed?: OrgStoreDepartment[]
  /**
   * Collapse: per destination desk id, the expertise list returned to it
   * (exactly the map applied to the tree), kept for audit and diagnostics.
   * Bounded and normalized on read and write; absent on creation records and
   * legacy records.
   */
  expertiseRestore?: Record<string, string[]>
  before: {
    departments: OrganiserDepartmentBefore[]
    tasks: OrganiserTaskBefore[]
  }
}

/**
 * One row of the panel's bounded recent-change list. It is a flat summary on
 * purpose: the panel must be able to show past changes after the created desk
 * has already been collapsed, so display names are stored rather than ids.
 */
export interface OrganiserHistoryEntry {
  id: string
  createdAt: number
  kind: 'sub' | 'sibling' | 'collapse'
  rationale: string
  /** Desk names created (sub/sibling) or removed (collapse). */
  names: string[]
  /** Moved/returned task count at the time of the change. */
  taskCount: number
  /**
   * Collapse: per destination desk id, the expertise list returned to it.
   * Absent on creation changes and legacy rows.
   */
  expertiseRestore?: Record<string, string[]>
  /** True once Undo has reverted this change. */
  undone: boolean
}

export interface KnownDepartment {
  id: string
  name: string
}

export interface OrgOrganiserState {
  version: 1
  lastRunAt: number
  completionsSinceRun: number
  knownDepartments: KnownDepartment[]
  tombstones: string[]
  lastChange: OrganiserChangeRecord | null
  /** Bounded recent changes, newest first; Undo marks the matching row. */
  history: OrganiserHistoryEntry[]
}

export function emptyOrganiserState(): OrgOrganiserState {
  return {
    version: ORG_ORGANISER_VERSION,
    lastRunAt: 0,
    completionsSinceRun: 0,
    knownDepartments: [],
    tombstones: [],
    lastChange: null,
    history: [],
  }
}

export function getOrgOrganiserPath(): string | null {
  try {
    return path.join(app.getPath('userData'), STORE_FILE)
  } catch {
    return null
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function routedBy(value: unknown): OrganiserTaskBefore['routedBy'] {
  return value === 'user' || value === 'suggestion' || value === 'auto' ? value : null
}

function strings(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && !!item.trim()))]
    .slice(-cap)
}

/** Trimmed, deduped, bounded expertise labels (same shape as org-store). */
function normalizeLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const label = item.trim().slice(0, MAX_RESTORE_LABEL_CHARS).trim()
    if (!label) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(label)
    if (out.length >= MAX_RESTORE_LABELS) break
  }
  return out
}

/**
 * Validate the collapse's restored-expertise audit map. Malformed keys or
 * non-array values are dropped; keys and lists are bounded like every other
 * persisted field. Empty arrays are kept (the store can express clearing).
 */
function normalizeExpertiseRestore(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  let count = 0
  for (const [deptId, labels] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_RESTORE_DEPARTMENTS) break
    if (typeof deptId !== 'string' || !Array.isArray(labels)) continue
    const id = deptId.trim()
    if (!id || id.length > MAX_DEPARTMENT_ID_CHARS) continue
    out[id] = normalizeLabels(labels)
    count += 1
  }
  return Object.keys(out).length ? out : undefined
}

function normalizeChange(raw: unknown): OrganiserChangeRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const id = text(record.id)
  const kind = record.kind === 'sub' || record.kind === 'sibling' || record.kind === 'collapse'
    ? record.kind
    : null
  const rationale = text(record.rationale)
  if (!id || !kind || !rationale) return null
  const createdIds = strings(record.createdIds, 20)
  const names = Array.isArray(record.names)
    ? [...new Set(
        record.names
          .filter((item): item is string => typeof item === 'string' && !!item.trim())
          .map(item => item.trim().slice(0, 200)),
      )].slice(0, MAX_HISTORY_NAMES)
    : []
  const removed: OrgStoreDepartment[] = Array.isArray(record.removed)
    ? record.removed
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .filter(item => typeof item.id === 'string' && !!item.id)
        .slice(0, 20)
        .map(item => ({ ...item, id: item.id as string } as OrgStoreDepartment))
    : []
  const expertiseRestore = normalizeExpertiseRestore(record.expertiseRestore)
  if (createdIds.length === 0 && removed.length === 0) return null
  const beforeRaw = record.before && typeof record.before === 'object' && !Array.isArray(record.before)
    ? record.before as Record<string, unknown>
    : {}
  const departments: OrganiserDepartmentBefore[] = Array.isArray(beforeRaw.departments)
    ? beforeRaw.departments
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .map(item => ({
          id: typeof item.id === 'string' ? item.id : '',
          ...(typeof item.name === 'string' ? { name: item.name } : {}),
          ...(typeof item.parentId === 'string' ? { parentId: item.parentId } : {}),
          ...(Array.isArray(item.expertise)
            ? { expertise: item.expertise.filter((label): label is string => typeof label === 'string') }
            : {}),
        }))
        .filter(item => !!item.id)
    : []
  const tasks: OrganiserTaskBefore[] = Array.isArray(beforeRaw.tasks)
    ? beforeRaw.tasks
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .map(item => ({
          taskId: typeof item.taskId === 'string' ? item.taskId : '',
          departmentId: typeof item.departmentId === 'string' && item.departmentId ? item.departmentId : null,
          routedBy: routedBy(item.routedBy),
          ...(typeof item.routingReason === 'string' && item.routingReason
            ? { routingReason: item.routingReason }
            : {}),
        }))
        .filter(item => !!item.taskId)
    : []
  return {
    id,
    createdAt: number(record.createdAt),
    kind,
    rationale,
    createdIds,
    ...(names.length ? { names } : {}),
    ...(removed.length ? { removed } : {}),
    ...(expertiseRestore ? { expertiseRestore } : {}),
    before: { departments, tasks },
  }
}

function normalizeHistoryEntry(raw: unknown): OrganiserHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const id = text(record.id)
  const kind = record.kind === 'sub' || record.kind === 'sibling' || record.kind === 'collapse'
    ? record.kind
    : null
  const rationale = text(record.rationale)
  if (!id || !kind || !rationale) return null
  const names = Array.isArray(record.names)
    ? [...new Set(
        record.names
          .filter((item): item is string => typeof item === 'string' && !!item.trim())
          .map(item => item.trim().slice(0, 200)),
      )].slice(0, MAX_HISTORY_NAMES)
    : []
  const taskCount = typeof record.taskCount === 'number' && Number.isFinite(record.taskCount)
    ? Math.max(0, Math.min(200, Math.floor(record.taskCount)))
    : 0
  const expertiseRestore = normalizeExpertiseRestore(record.expertiseRestore)
  return {
    id: id.slice(0, 200),
    createdAt: number(record.createdAt),
    kind,
    rationale: rationale.slice(0, MAX_HISTORY_RATIONALE),
    names,
    taskCount,
    ...(expertiseRestore ? { expertiseRestore } : {}),
    undone: record.undone === true,
  }
}

function normalizeHistory(value: unknown): OrganiserHistoryEntry[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const entries: Array<{ entry: OrganiserHistoryEntry; index: number }> = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = normalizeHistoryEntry(value[index])
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push({ entry, index })
  }
  return entries
    .sort((a, b) => b.entry.createdAt - a.entry.createdAt || a.index - b.index)
    .slice(0, ORG_ORGANISER_HISTORY_MAX)
    .map(item => item.entry)
}

/** Flat history row for a full change record (also migrating legacy state). */
export function historyEntryFromChange(record: OrganiserChangeRecord): OrganiserHistoryEntry {
  const names = record.names?.length
    ? record.names.slice()
    : (record.removed ?? []).map(node =>
        typeof node.name === 'string' && node.name.trim() ? node.name.trim() : node.id)
  const unique = [...new Set(names.filter(name => typeof name === 'string' && !!name.trim()))]
  const expertiseRestore = normalizeExpertiseRestore(record.expertiseRestore)
  return {
    id: record.id,
    createdAt: record.createdAt,
    kind: record.kind,
    rationale: record.rationale,
    names: unique.slice(0, MAX_HISTORY_NAMES),
    taskCount: Math.max(0, Math.min(200, record.before.tasks.length)),
    ...(expertiseRestore ? { expertiseRestore } : {}),
    undone: false,
  }
}

export function normalizeOrganiserState(raw: unknown): OrgOrganiserState {
  const empty = emptyOrganiserState()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty
  const value = raw as Record<string, unknown>
  const knownDepartments: KnownDepartment[] = Array.isArray(value.knownDepartments)
    ? value.knownDepartments
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .map(item => ({ id: text(item.id) ?? '', name: text(item.name) ?? '' }))
        .filter(item => !!item.id)
        .slice(-MAX_KNOWN_DEPARTMENTS)
    : []
  const lastChange = normalizeChange(value.lastChange)
  let history = normalizeHistory(value.history)
  // State written before the history list existed keeps its last change
  // visible; a state where lastChange is still undoable always has a row.
  if (lastChange && !history.some(entry => entry.id === lastChange.id)) {
    history = [historyEntryFromChange(lastChange), ...history]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, ORG_ORGANISER_HISTORY_MAX)
  }
  return {
    version: ORG_ORGANISER_VERSION,
    lastRunAt: number(value.lastRunAt),
    completionsSinceRun: Math.floor(number(value.completionsSinceRun)),
    knownDepartments,
    tombstones: strings(value.tombstones, MAX_TOMBSTONES),
    lastChange,
    history,
  }
}

export function readOrgOrganiserState(file?: string | null): OrgOrganiserState {
  const target = file === undefined ? getOrgOrganiserPath() : file
  if (!target || !fs.existsSync(target)) return emptyOrganiserState()
  try {
    return normalizeOrganiserState(JSON.parse(fs.readFileSync(target, 'utf-8')))
  } catch (err) {
    log.warn(`Could not read ${STORE_FILE}; treating it as a first run:`, err)
    return emptyOrganiserState()
  }
}

export function writeOrgOrganiserState(
  state: unknown,
  file?: string | null,
): { ok: boolean; error?: string; state?: OrgOrganiserState } {
  const target = file === undefined ? getOrgOrganiserPath() : file
  if (!target) return { ok: false, error: 'no_store_path' }
  const normalized = normalizeOrganiserState(state)
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf-8')
    fs.renameSync(tmp, target)
    return { ok: true, state: normalized }
  } catch (err) {
    log.warn(`Could not write ${STORE_FILE}:`, err)
    return { ok: false, error: 'write_failed' }
  }
}

/** The snapshot of one node Undo would need to restore. */
export function departmentBefore(node: OrgStoreDepartment): OrganiserDepartmentBefore {
  return {
    id: node.id,
    ...(typeof node.name === 'string' ? { name: node.name } : {}),
    ...(typeof node.parentId === 'string' ? { parentId: node.parentId } : {}),
    ...(Array.isArray(node.expertise) ? { expertise: node.expertise.slice() } : {}),
  }
}
