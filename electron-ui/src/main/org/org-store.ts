// The org chart's durable home.
//
// The tree (company → department → team), the active department and the manual
// session filings used to live in the renderer's localStorage
// (`aipa:departments`, `aipa:active-department`, `aipa:session-filings`).
// localStorage is per-profile browser storage: it has no atomic write, no
// validation boundary, and nothing outside the renderer can read it. This
// store moves the same document beside the other main-process JSON stores so
// main — and later a pet-side org panel — can read one authority.
//
// The rules are deliberately boring:
//   - one small document, `{ version, departments, activeDepartmentId,
//     sessionFilings }`, written whole (the tree is small);
//   - writes go through a tmp file and a rename, so a crash mid-write cannot
//     leave half a tree on disk;
//   - reads validate the document the same way the renderer's old
//     `loadDepartments()` did: every node needs a non-empty string id, a
//     dangling parentId is dropped, positions get a usable id, and a filing
//     must name its target. A hand-edited file cannot put a dangling parent
//     into the app;
//   - a missing file is a fresh install (`exists: false`), which is what lets
//     the renderer import a legacy localStorage tree exactly once;
//   - a corrupt file fails open to empty defaults and is left on disk. Losing
//     a parse must never take the app down, and deleting the user's tree to
//     recover from a parse error would not be recovery.
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'

const log = createLogger('org-store')

export const ORG_STORE_VERSION = 1
const STORE_FILE = 'org-chart.json'

/** Bounds a hand-edited or runaway document. Real trees are tiny. */
const MAX_DEPARTMENTS = 5000
const MAX_POSITIONS_PER_NODE = 500

/**
 * A node as it survives validation. The renderer owns the real Department
 * type; main only needs the fields its validation touches and passes every
 * other field through untouched (handbook, colors, localised presets, …).
 */
export interface OrgStorePosition {
  id: string
  title: string
  brief: string
  [key: string]: unknown
}

export interface OrgStoreDepartment {
  id: string
  parentId?: string
  kind?: string
  directory?: string
  positions?: OrgStorePosition[]
  [key: string]: unknown
}

export interface OrgStoreFiling {
  deptId: string
  deptName: string
  filedAt: number
}

export type OrgStoreFilings = Record<string, OrgStoreFiling>

export interface OrgStoreDocument {
  version: number
  departments: OrgStoreDepartment[]
  activeDepartmentId: string | null
  sessionFilings: OrgStoreFilings
}

export interface OrgStoreReadResult {
  /** False only when no store file exists yet (a fresh install). */
  exists: boolean
  document: OrgStoreDocument
}

export interface OrgStoreWriteResult {
  ok: boolean
  error?: string
  /** The validated document as it was written, when the write succeeded. */
  document?: OrgStoreDocument
}

/**
 * Where the org document lives, or null when Electron cannot answer yet (a
 * harness that loads this module with a stub `app`, or a path failure).
 */
export function getOrgStorePath(): string | null {
  try {
    return path.join(app.getPath('userData'), STORE_FILE)
  } catch {
    return null
  }
}

export function emptyOrgDocument(): OrgStoreDocument {
  return {
    version: ORG_STORE_VERSION,
    departments: [],
    activeDepartmentId: null,
    sessionFilings: {},
  }
}

/** A non-empty string, or undefined. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Normalize one position. The id is repaired rather than trusted: an id-less
 * position could not be edited or removed in the renderer, and the old loader
 * repaired it the same way (`pos-legacy-<dept>-<index>`).
 */
function normalizePosition(value: unknown, deptId: string, index: number): OrgStorePosition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.title !== 'string') return null
  return {
    ...raw,
    id: text(raw.id) ?? `pos-legacy-${deptId}-${index}`,
    title: raw.title,
    brief: typeof raw.brief === 'string' ? raw.brief : '',
  }
}

/**
 * Normalize one node. The old renderer loader kept every unknown field (the
 * department record gained fields without migrations), so this spreads the
 * raw object and only overwrites the fields validation owns.
 */
function normalizeDepartment(value: unknown): OrgStoreDepartment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = text(raw.id)
  if (!id) return null

  const node: Record<string, unknown> = { ...raw }
  // A folder is optional and legacy; keep a non-empty string exactly as
  // written, drop anything else so it cannot reach the old directory join.
  if (!text(node.directory)) delete node.directory
  // Absent is read as 'department' everywhere in the renderer.
  node.kind = typeof node.kind === 'string' && node.kind ? node.kind : 'department'
  const positions = Array.isArray(node.positions) ? node.positions : []
  node.positions = positions
    .slice(0, MAX_POSITIONS_PER_NODE)
    .map((position, index) => normalizePosition(position, id, index))
    .filter((position): position is OrgStorePosition => position !== null)
  return node as OrgStoreDepartment
}

/**
 * Normalize the tree and drop dangling parent ids. A node whose parent was
 * removed (or a hand-edited id that never existed) becomes top-level rather
 * than disappearing from the chart.
 */
export function normalizeOrgDepartments(value: unknown): OrgStoreDepartment[] {
  if (!Array.isArray(value)) return []
  const nodes = value
    .slice(0, MAX_DEPARTMENTS)
    .map(normalizeDepartment)
    .filter((node): node is OrgStoreDepartment => node !== null)
  const ids = new Set(nodes.map(node => node.id))
  return nodes.map(node => {
    if (node.parentId && typeof node.parentId === 'string' && ids.has(node.parentId)) return node
    const { parentId: _dropped, ...rest } = node
    return rest as OrgStoreDepartment
  })
}

/**
 * Normalize the manual filing map. Nothing here is trusted: a filing must
 * name a target node, and a missing/edited timestamp degrades to 0 rather
 * than rejecting an otherwise usable assertion.
 */
export function normalizeOrgFilings(value: unknown): OrgStoreFilings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: OrgStoreFilings = {}
  for (const [sessionId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!sessionId) continue
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    if (!text(record.deptId)) continue
    if (typeof record.deptName !== 'string') continue
    out[sessionId] = {
      deptId: record.deptId as string,
      deptName: record.deptName,
      filedAt: typeof record.filedAt === 'number' && Number.isFinite(record.filedAt)
        ? record.filedAt
        : 0,
    }
  }
  return out
}

/** Validate a whole document, including the two scalar fields. */
export function normalizeOrgDocument(value: unknown): OrgStoreDocument {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  return {
    version: ORG_STORE_VERSION,
    departments: normalizeOrgDepartments(raw.departments),
    activeDepartmentId: text(raw.activeDepartmentId) ?? null,
    sessionFilings: normalizeOrgFilings(raw.sessionFilings),
  }
}

/**
 * Read the document. `exists` distinguishes a fresh install from a store that
 * was deliberately emptied: the renderer may import a legacy localStorage tree
 * only when no file has ever been written, so deleting every department does
 * not resurrect an old copy.
 *
 * A corrupt file answers with empty defaults and `exists: true`; it is never
 * deleted or rewritten here.
 */
export function readOrgStore(file?: string | null): OrgStoreReadResult {
  const target = file === undefined ? getOrgStorePath() : file
  if (!target) return { exists: false, document: emptyOrgDocument() }
  if (!fs.existsSync(target)) return { exists: false, document: emptyOrgDocument() }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(target, 'utf-8'))
    return { exists: true, document: normalizeOrgDocument(parsed) }
  } catch (err) {
    log.warn(`Could not read ${STORE_FILE}; falling back to an empty document and leaving the file in place:`, err)
    return { exists: true, document: emptyOrgDocument() }
  }
}

/**
 * Replace the whole document. The payload is validated before it is written,
 * so a renderer bug (or a hand-crafted invoke) cannot persist a dangling
 * parentId either.
 */
export function writeOrgStore(value: unknown, file?: string | null): OrgStoreWriteResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'invalid_document' }
  }
  const target = file === undefined ? getOrgStorePath() : file
  if (!target) return { ok: false, error: 'no_store_path' }

  const document = normalizeOrgDocument(value)
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(document, null, 2), 'utf-8')
    fs.renameSync(tmp, target)
    return { ok: true, document }
  } catch (err) {
    log.warn(`Could not write ${STORE_FILE}:`, err)
    return { ok: false, error: 'write_failed' }
  }
}

/** The active department id, or null. A valid store with no active node answers null. */
export function getActiveDepartment(file?: string | null): string | null {
  return readOrgStore(file).document.activeDepartmentId
}

/**
 * Set (or clear) the active department without rewriting the tree on the
 * caller's side. This is the narrow pair a non-renderer surface can use; the
 * renderer's own writes include the active id in the whole document anyway.
 */
export function setActiveDepartment(
  id: unknown,
  file?: string | null,
): { ok: boolean; activeDepartmentId: string | null; error?: string } {
  const activeDepartmentId = text(id) ?? null
  const target = file === undefined ? getOrgStorePath() : file
  const current = readOrgStore(target)
  const result = writeOrgStore({ ...current.document, activeDepartmentId }, target)
  return result.ok
    ? { ok: true, activeDepartmentId }
    : { ok: false, error: result.error, activeDepartmentId: current.document.activeDepartmentId }
}
