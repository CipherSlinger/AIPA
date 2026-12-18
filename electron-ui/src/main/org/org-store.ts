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
import { pickDeskPersona } from './desk-persona'
import { readStoredPersonas } from './persona-catalogue'

const log = createLogger('org-store')

export const ORG_STORE_VERSION = 2
const STORE_FILE = 'org-chart.json'

/** Bounds a hand-edited or runaway document. Real trees are tiny. */
const MAX_DEPARTMENTS = 5000
const MAX_POSITIONS_PER_NODE = 500

/**
 * A project-kind label a department specialises in. Bounded because the panel
 * edits it and a hand-edited file must not grow the document without limit.
 */
export const MAX_EXPERTISE_PER_NODE = 12
export const MAX_EXPERTISE_CHARS = 40
/** One completion summary, and how many the newest-first log keeps. */
export const MAX_EXPERIENCE_ENTRIES = 20
export const MAX_EXPERIENCE_SUMMARY_CHARS = 600
export const MAX_EXPERIENCE_LESSONS_CHARS = 300
export const MAX_EXPERIENCE_TITLE_CHARS = 200
export const MAX_EXPERIENCE_TASK_ID_CHARS = 200
/** The optional desk charter: a short statement of what this desk is for. */
export const MAX_CHARTER_CHARS = 600
/** The persona (agent) this desk is played by; a reference into prefs.personas. */
export const MAX_DEFAULT_PERSONA_ID_CHARS = 200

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

/**
 * One experience entry: what a completed task taught the desk. It is written
 * when a task becomes done, not when one is created, and it is bounded so the
 * handbook/context snapshot can carry it without unbounded growth.
 */
export interface OrgStoreExperienceEntry {
  id: string
  taskId?: string
  taskTitle: string
  summary: string
  lessons?: string
  createdAt: number
}

/**
 * Provenance for a node the self-organising pass created. Absent on every
 * user-owned node; the collapse rule only ever considers an organiser-created
 * sibling desk, and any user edit to its name/charter/expertise/positions pins
 * it out of that rule. Stored on the node so it survives restarts and the
 * renderer's whole-document round-trips (the store preserves unknown fields).
 */
export interface OrgStoreOrganiserMeta {
  kind: 'sub' | 'sibling'
  /** The comparison key the organiser chose (also tombstoned on collapse). */
  token: string
  /** Name at creation; a rename means the user pinned the node. */
  name: string
  /** Charter/rationale at creation; an edited charter pins the node. */
  rationale: string
  createdAt: number
  /** Departments the desk was split or gathered from. */
  sources: string[]
  /** Original department per moved task, for returning work on collapse. */
  origins?: Record<string, string>
  /** Expertise the organiser wrote at creation; a user edit pins the desk. */
  expertise?: string[]
  /**
   * Per source desk id: the expertise list before and after this desk was
   * created and moved-only tags were stripped from the source. Collapse uses
   * the pair to return exactly those tags, and skips a source whose current
   * expertise no longer matches the post-split snapshot (a later user edit).
   */
  sourceExpertiseBefore?: Record<string, string[]>
  sourceExpertiseAfter?: Record<string, string[]>
  /** Set when the user Undid a collapse: never collapse this desk again. */
  pinned?: boolean
}

export interface OrgStoreDepartment {
  id: string
  name?: string
  parentId?: string
  kind?: string
  /** Legacy folder ownership. Kept readable, never used as identity or filing. */
  directory?: string
  /** Project-type labels this desk specialises in. */
  expertise?: string[]
  /** Newest-first completion log. */
  experience?: OrgStoreExperienceEntry[]
  /** Optional short statement of what the desk is for. */
  charter?: string
  /** The agent persona (id in prefs.personas) that plays this desk. */
  defaultPersonaId?: string
  positions?: OrgStorePosition[]
  /** Set only when the organiser created this node. */
  organiser?: OrgStoreOrganiserMeta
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
 * Project-kind labels. A string is trimmed and cut to the per-label ceiling;
 * the list is deduplicated case-insensitively, first spelling wins, and capped.
 */
export function normalizeExpertise(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const label = item.trim().slice(0, MAX_EXPERTISE_CHARS).trim()
    if (!label) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(label)
    if (out.length >= MAX_EXPERTISE_PER_NODE) break
  }
  return out
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

/**
 * One experience entry, or null when it cannot say what happened. The entry id
 * is repaired rather than trusted, exactly like a position id: an id-less row
 * could not be addressed by a future edit or dedupe pass.
 */
export function normalizeExperienceEntry(
  value: unknown,
  deptId: string,
  index: number,
): OrgStoreExperienceEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const summary = boundedText(raw.summary, MAX_EXPERIENCE_SUMMARY_CHARS)
  if (!summary) return null
  const taskTitle = boundedText(raw.taskTitle, MAX_EXPERIENCE_TITLE_CHARS) ?? ''
  return {
    id: text(raw.id) ?? `exp-legacy-${deptId}-${index}`,
    ...(boundedText(raw.taskId, MAX_EXPERIENCE_TASK_ID_CHARS)
      ? { taskId: boundedText(raw.taskId, MAX_EXPERIENCE_TASK_ID_CHARS) }
      : {}),
    taskTitle,
    summary,
    ...(boundedText(raw.lessons, MAX_EXPERIENCE_LESSONS_CHARS)
      ? { lessons: boundedText(raw.lessons, MAX_EXPERIENCE_LESSONS_CHARS) }
      : {}),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? raw.createdAt
      : 0,
  }
}

/**
 * The experience log, newest-first and bounded. Stored order is already
 * newest-first, but a hand-edited file is sorted here so every consumer can
 * treat the array as a log rather than re-sorting on each read.
 */
export function normalizeExperience(value: unknown, deptId: string): OrgStoreExperienceEntry[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const entries = value
    .map((item, index) => normalizeExperienceEntry(item, deptId, index))
    .filter((entry): entry is OrgStoreExperienceEntry => entry !== null)
    .filter(entry => {
      // One completion is one entry: a hand-edited or re-imported log cannot
      // make the same task look like two lessons.
      const key = entry.taskId || entry.id
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.createdAt - a.entry.createdAt || a.index - b.index)
    .map(item => item.entry)
  return entries.slice(0, MAX_EXPERIENCE_ENTRIES)
}

/**
 * Normalize the organiser's provenance marker. Anything malformed is dropped
 * (the node stays user-owned), and the fields are bounded like every other
 * hand-editable store field.
 */
function normalizeOrganiserMeta(value: unknown): OrgStoreOrganiserMeta | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (raw.kind !== 'sub' && raw.kind !== 'sibling') return undefined
  const token = boundedText(raw.token, 200)
  const name = boundedText(raw.name, 200)
  const rationale = boundedText(raw.rationale, MAX_CHARTER_CHARS)
  if (!token || !name || !rationale) return undefined
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
    ? raw.createdAt
    : 0
  const sources = Array.isArray(raw.sources)
    ? [...new Set(
        raw.sources
          .filter((item): item is string => typeof item === 'string' && !!item.trim())
          .map(item => item.trim().slice(0, 200)),
      )].slice(0, 50)
    : []
  const origins: Record<string, string> = {}
  if (raw.origins && typeof raw.origins === 'object' && !Array.isArray(raw.origins)) {
    let count = 0
    for (const [taskId, deptId] of Object.entries(raw.origins as Record<string, unknown>)) {
      if (count >= MAX_EXPERIENCE_ENTRIES * 10) break
      if (typeof taskId !== 'string' || !taskId.trim() || taskId.length > MAX_EXPERIENCE_TASK_ID_CHARS) continue
      if (typeof deptId !== 'string' || !deptId.trim() || deptId.length > 200) continue
      origins[taskId] = deptId
      count += 1
    }
  }
  const expertise = normalizeExpertise(raw.expertise)
  const sourceExpertiseBefore = normalizeExpertiseMap(raw.sourceExpertiseBefore)
  const sourceExpertiseAfter = normalizeExpertiseMap(raw.sourceExpertiseAfter)
  return {
    kind: raw.kind,
    token,
    name,
    rationale,
    createdAt,
    sources,
    ...(Object.keys(origins).length ? { origins } : {}),
    ...(expertise.length ? { expertise } : {}),
    ...(sourceExpertiseBefore ? { sourceExpertiseBefore } : {}),
    ...(sourceExpertiseAfter ? { sourceExpertiseAfter } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
  }
}

/**
 * Per-source expertise snapshots for an organiser-created desk. Empty arrays
 * are kept: a source whose expertise was fully stripped has `after: []`, and
 * that empty snapshot is exactly what collapse checks before returning tags.
 */
function normalizeExpertiseMap(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  let count = 0
  for (const [deptId, labels] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 50) break
    if (!deptId.trim() || deptId.length > 200 || !Array.isArray(labels)) continue
    out[deptId] = normalizeExpertise(labels)
    count += 1
  }
  return Object.keys(out).length ? out : undefined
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
  // Schema v2 fields. Absent stays absent (rather than an empty array) so an
  // untouched legacy node writes back byte-for-byte the fields it had.
  if (raw.expertise !== undefined) {
    const expertise = normalizeExpertise(raw.expertise)
    if (expertise.length) node.expertise = expertise
    else delete node.expertise
  }
  if (raw.experience !== undefined) {
    const experience = normalizeExperience(raw.experience, id)
    if (experience.length) node.experience = experience
    else delete node.experience
  }
  if (raw.charter !== undefined) {
    const charter = boundedText(raw.charter, MAX_CHARTER_CHARS)
    if (charter) node.charter = charter
    else delete node.charter
  }
  if (raw.defaultPersonaId !== undefined) {
    const personaId = boundedText(raw.defaultPersonaId, MAX_DEFAULT_PERSONA_ID_CHARS)
    if (personaId) node.defaultPersonaId = personaId
    else delete node.defaultPersonaId
  }
  if (raw.organiser !== undefined) {
    const organiser = normalizeOrganiserMeta(raw.organiser)
    if (organiser) node.organiser = organiser
    else delete node.organiser
  }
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
 * Pin every organiser-created desk whose agent choice changed in a user save:
 * assigning, switching or clearing `defaultPersonaId` means the user has
 * shaped the desk, so the adaptive collapse rule must leave it alone later.
 * Renames, charter/expertise edits and Undo are already protected by the
 * organiser's own equality checks and restored marker; this closes the
 * remaining path. A node absent from `previous` is newly created, not edited.
 */
export function pinOrganiserDefaultPersonaEdits(
  previous: OrgStoreDocument,
  next: OrgStoreDocument,
): boolean {
  const previousById = new Map(previous.departments.map(node => [node.id, node]))
  let pinned = false
  for (const node of next.departments) {
    const before = previousById.get(node.id)
    if (!before) continue
    const organiser = node.organiser
    if (!organiser || typeof organiser !== 'object' || Array.isArray(organiser)) continue
    if (organiser.kind !== 'sub' && organiser.kind !== 'sibling') continue
    if (organiser.pinned === true) continue
    const beforePersona = typeof before.defaultPersonaId === 'string'
      ? before.defaultPersonaId.trim()
      : ''
    const afterPersona = typeof node.defaultPersonaId === 'string'
      ? node.defaultPersonaId.trim()
      : ''
    if (beforePersona === afterPersona) continue
    node.organiser = { ...organiser, pinned: true }
    pinned = true
  }
  return pinned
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

/**
 * Give each brand-new desk without an explicit agent a sensible one from
 * `prefs.personas`. Only ids absent from the previous document are considered:
 * an existing desk the user cleared, an explicit choice, and a pinned desk are
 * all left exactly as written. No match leaves the node untouched.
 */
function autoStaffNewDepartments(previous: OrgStoreDocument, next: OrgStoreDocument): number {
  const personas = readStoredPersonas()
  if (personas.length === 0) return 0
  const previousIds = new Set(previous.departments.map(node => node.id))
  let staffed = 0
  for (const node of next.departments) {
    if (previousIds.has(node.id)) continue
    const personaId = pickDeskPersona(node, personas)
    if (!personaId) continue
    node.defaultPersonaId = personaId
    staffed += 1
  }
  return staffed
}

/**
 * The user-facing whole-document save (`org:save`). Validates like
 * `writeOrgStore`, auto-staffs brand-new desks from the persona catalogue when
 * they name no agent yet, and pins an organiser-created desk whose
 * `defaultPersonaId` the user changed in this save. Internal structural writers
 * (the organiser runtime, preset backfill) keep using `writeOrgStore` so their
 * own creations are not mistaken for user edits.
 */
export function saveOrgStore(value: unknown, file?: string | null): OrgStoreWriteResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'invalid_document' }
  }
  const target = file === undefined ? getOrgStorePath() : file
  if (!target) return { ok: false, error: 'no_store_path' }
  const next = normalizeOrgDocument(value)
  const previous = readOrgStore(target).document
  const staffed = autoStaffNewDepartments(previous, next)
  pinOrganiserDefaultPersonaEdits(previous, next)
  if (staffed > 0) log.info(`Auto-staffed ${staffed} new department(s) from the persona catalogue`)
  return writeOrgStore(next, target)
}

/**
 * Read-modify-write the whole document.
 *
 * Main-side writers (completion experience, the self-organising pass) need to
 * change one node without the renderer holding the tree. The same validation
 * and atomic write are used, and a mutator that throws leaves the file alone.
 */
export function updateOrgStore(
  mutate: (document: OrgStoreDocument) => OrgStoreDocument | void,
  file?: string | null,
): OrgStoreWriteResult {
  const target = file === undefined ? getOrgStorePath() : file
  if (!target) return { ok: false, error: 'no_store_path' }
  const current = readOrgStore(target).document
  let next: OrgStoreDocument
  try {
    next = mutate({
      ...current,
      departments: current.departments.map(node => ({ ...node })),
      sessionFilings: { ...current.sessionFilings },
    }) ?? current
  } catch (err) {
    log.warn('Org document mutator failed; leaving the file unchanged:', err)
    return { ok: false, error: 'mutation_failed' }
  }
  return writeOrgStore(next, target)
}

/** One live node by id, or null. */
export function findOrgDepartment(
  document: OrgStoreDocument,
  id: unknown,
): OrgStoreDepartment | null {
  if (typeof id !== 'string' || !id) return null
  return document.departments.find(node => node.id === id) ?? null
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
