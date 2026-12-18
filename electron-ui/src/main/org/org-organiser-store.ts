/**
 * Durable memory for the main-side self-organising pass.
 *
 * The pass must remember four things across launches: when it last ran, how
 * many completions have accumulated, which names the user deleted (never grow
 * them back) and the one structural change whose Undo is still offered.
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
  /**
   * Nodes the organiser removed (a collapse). Stored whole so Undo can restore
   * the desk with its charter, persona, experience log and organiser marker.
   */
  removed?: OrgStoreDepartment[]
  before: {
    departments: OrganiserDepartmentBefore[]
    tasks: OrganiserTaskBefore[]
  }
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
}

export function emptyOrganiserState(): OrgOrganiserState {
  return {
    version: ORG_ORGANISER_VERSION,
    lastRunAt: 0,
    completionsSinceRun: 0,
    knownDepartments: [],
    tombstones: [],
    lastChange: null,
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
  const removed: OrgStoreDepartment[] = Array.isArray(record.removed)
    ? record.removed
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
        .filter(item => typeof item.id === 'string' && !!item.id)
        .slice(0, 20)
        .map(item => ({ ...item, id: item.id as string } as OrgStoreDepartment))
    : []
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
    ...(removed.length ? { removed } : {}),
    before: { departments, tasks },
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
  return {
    version: ORG_ORGANISER_VERSION,
    lastRunAt: number(value.lastRunAt),
    completionsSinceRun: Math.floor(number(value.completionsSinceRun)),
    knownDepartments,
    tombstones: strings(value.tombstones, MAX_TOMBSTONES),
    lastChange: normalizeChange(value.lastChange),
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
