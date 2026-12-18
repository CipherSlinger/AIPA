/**
 * Main-owned durable state for tasks.
 *
 * A task is the unit of work that owns a directory: its materials are copies
 * inside that directory, not references to wherever the user happened to keep
 * them. The renderer caches this record but never owns it. Like automation
 * jobs, the file lives under userData and is written atomically (tmp + rename)
 * so a renderer preference save can never overwrite a task edit.
 *
 * Increment 2 records two things here that the renderer observes rather than
 * invents: the conversations that ran for a task (`sessions`, linked after a
 * completed turn) and the department a task is filed under (`departmentId`,
 * attribution only). Neither is a working directory — `directory` is the only
 * folder a task's turns run in, and this module never reads or writes
 * `prefs.workingDir`.
 *
 * Failure discipline: a missing store file, a corrupt store file and a missing
 * task directory are all normal states. Reading never throws. A malformed row
 * is dropped on its own; a task whose folder has disappeared is kept and
 * surfaced with `missing: true`, because the record is still the only
 * description of work the user did.
 */
import { app } from 'electron'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getPref } from '../config/config-manager'
import { preserveCorruptFile } from '../utils/corrupt-file'
import { createLogger } from '../utils/logger'
import { getAllowedFsRoots, isPathInside, safePath } from '../utils/validate'
import { readOrgStore } from '../org/org-store'
import { matchTaskToDepartment } from '../org/task-filing'
import { captureTaskExperience, moveTaskExperience, notifyTaskCompleted } from '../org/experience'
import { localTodayDay, nextOccurrenceDay, normalizeRepeat, normalizeRepeatEvery } from './task-repeat'
import type { TaskRepeat } from './task-repeat'

export { nextOccurrenceDay } from './task-repeat'
export type { TaskRepeat } from './task-repeat'

const log = createLogger('task-store')

/**
 * A main-process notification hook for writers outside the task IPC.
 *
 * Plan snapshots are written by the bridge wiring while a turn streams, not by
 * a `tasks:*` handler, so the panel and the renderer have no other way to hear
 * that the desk changed. `registerTaskHandlers` installs its own
 * `tasks:changed` broadcaster here; a harness that loads the store alone leaves
 * it null and nothing is pushed.
 */
let taskStoreChangeListener: (() => void) | null = null

export function setTaskStoreChangeListener(listener: (() => void) | null): void {
  taskStoreChangeListener = typeof listener === 'function' ? listener : null
}

function notifyTaskStoreChanged(): void {
  if (!taskStoreChangeListener) return
  try {
    taskStoreChangeListener()
  } catch (err) {
    log.warn('Task change listener failed:', err)
  }
}

export const TASK_STORE_VERSION = 1
export const TASK_SCHEMA_VERSION = 1

export const TASK_STATUSES = [
  'inbox',
  'ready',
  'assigned',
  'in_progress',
  'needs_you',
  'done',
  'archived',
] as const

export type TaskStatus = typeof TASK_STATUSES[number]

export type TaskMaterialSource =
  | 'picker'
  | 'drop'
  | 'paste'
  | 'import'
  | 'automation'
  | 'plugin'
  | 'unknown'

export interface TaskMaterial {
  id: string
  /** Original display name; may differ from the stored file name on collision. */
  name: string
  /** Task-relative path, always `materials/<file name>` with forward slashes. */
  relPath: string
  size: number
  mimeType?: string
  addedAt: number
  source: TaskMaterialSource
  /** Absolute path the copy came from. Kept for provenance, never used to read. */
  originPath?: string
}

/**
 * A conversation that ran for this task. `startedAt` is the main-process clock
 * at the moment the successful turn was reported, never a renderer timestamp:
 * the record is what survives a restart, so it must not depend on a clock the
 * window can lose.
 */
export interface TaskSessionRef {
  sessionId: string
  startedAt: number
  purpose: 'dispatch' | 'followup'
  personaId?: string
}

/**
 * A durable snapshot of the engine's plan for a task's latest turn.
 *
 * This is advisory progress, never completion: the task's status is still
 * whatever the user or the store's own rules last set. The snapshot exists so
 * the desk can say "2/5 · write the parser" after the pet chat window is gone,
 * without asking the conversation for it again.
 *
 * Bounds are enforced at this one gate: 20 steps, a 500-character explanation,
 * and a 300-character step label. Statuses are the three the engine can mean;
 * anything else (a new engine word, a hand edit) is a pending step rather than
 * a fourth state.
 */
export type TaskPlanStepStatus = 'pending' | 'in_progress' | 'completed'

export interface TaskPlanStep {
  step: string
  status: TaskPlanStepStatus
}

export interface TaskPlanProgress {
  /** The engine turn this plan belongs to, when it named one. */
  turnId?: string
  /** One bounded line explaining the plan, when the engine sent one. */
  explanation?: string
  /** At most 20 ordered rows. Never empty (an empty plan persists nothing). */
  steps: TaskPlanStep[]
  /** Main-process clock at the moment this snapshot was written. */
  updatedAt: number
}

export type TaskEventKind =
  | 'created'
  | 'material_added'
  | 'material_removed'
  | 'renamed'
  | 'status_changed'
  | 'due_changed'
  | 'repeat_changed'
  | 'completed'
  | 'moved'
  | 'folder_missing'
  | 'restored'
  | 'routed'
  | 'reassigned'
  | 'session_started'
  | 'from_automation'
  | 'imported_folder'
  | 'from_notice'

export interface TaskEvent {
  at: number
  kind: TaskEventKind
  detail?: string
}

export interface TaskRecord {
  schemaVersion: number
  id: string
  title: string
  /** Folder-safe prefix fixed at creation. Renaming the task never changes it. */
  slug: string
  /** Absolute task directory. The only absolute path stored on the record. */
  directory: string
  status: TaskStatus
  /**
   * Attribution, not a working directory: the task folder is where its turns
   * run, and this only records who the task is filed under. Null is a valid
   * state — a task never has to belong to a department.
   */
  departmentId: string | null
  /** How `departmentId` was chosen. Null until the task is filed. */
  routedBy: TaskRoutedBy | null
  /**
   * Why the department was chosen, in one bounded line. Manual filing says so;
   * automatic filing names the expertise or task-history evidence. Absent on
   * legacy records and on unassigned tasks.
   */
  routingReason?: string
  /**
   * A short description of the task, used by filing and by the experience
   * summary. Not required; a captured title-only task stays valid.
   */
  brief?: string
  /** Explicit labels ("kinds") for a task, used by filing and experience. */
  labels?: string[]
  /**
   * The local calendar day work is owed, `YYYY-MM-DD`, never a timestamp. A
   * deadline is a day, not an instant: the string compares correctly
   * lexicographically and needs no timezone or DST arithmetic. Old records
   * without the field are valid and mean "no due date".
   */
  dueOn?: string
  /** How often the task repeats. Absent means a one-off. */
  repeat?: TaskRepeat
  /**
   * The cadence's interval: "every N days / weeks / months", N in 2..99.
   * Absent means N = 1. It is only ever stored beside a `repeat`, never as 1
   * and never as null, so one representation of "every week" exists.
   */
  repeatEvery?: number
  materials: TaskMaterial[]
  /** Conversations that ran in this task, in the order they started. */
  sessions: TaskSessionRef[]
  /**
   * The engine's last plan for this task's latest turn, bounded and advisory.
   * Absent means no plan was reported (or it was dropped because the turn
   * failed or was stopped). Never drives `status`.
   */
  progress?: TaskPlanProgress
  history: TaskEvent[]
  createdAt: number
  updatedAt: number
}

/**
 * Who chose a task's department: the user, a suggestion the user accepted, or
 * the auto-organiser. This is a closed set — an unknown value from a caller is
 * never persisted, because a wrong attribution is worse than a missing one.
 */
export type TaskRoutedBy = 'user' | 'suggestion' | 'auto'

/** A record plus the filesystem fact the renderer needs to draw honestly. */
export interface TaskView extends TaskRecord {
  missing: boolean
}

export interface TaskStore {
  tasks: TaskRecord[]
}

export type TaskFailure = { ok: false; code: string; error: string }
export type TaskMutation =
  | {
      ok: true
      task: TaskView
      /**
       * Present only when finishing a repeating task rolled it forward instead
       * of marking it done. `previousDueOn` is what the occurrence was owed on
       * (absent when the task had no due day), so Undo can put the day back.
       */
      repeated?: { previousDueOn?: string; nextDueOn: string }
      /**
       * A create request named a directory that an open task already owns, so
       * the open task is returned instead of a second task. `task` is that
       * existing record.
       */
      reused?: true
    }
  | TaskFailure
export type TaskDeleteResult =
  | { ok: true; task?: TaskView; mode: 'archived' | 'deleted'; trashedTo?: string }
  | TaskFailure
/** What the renderer reports once a turn in a task tab completed successfully. */
export interface TaskSessionLinkInput {
  sessionId?: unknown
  purpose?: unknown
  personaId?: unknown
}

export type TaskMaterialImportResult =
  | {
      ok: true
      task: TaskView
      added: TaskMaterial[]
      errors: Array<{ path: string; error: string }>
    }
  | (TaskFailure & { errors?: Array<{ path: string; error: string }> })

/** A text material is a note, not a transcript backup; this keeps one bounded. */
export const MAX_TEXT_MATERIAL_BYTES = 2 * 1024 * 1024

/**
 * How much of a status reason one row may carry.
 *
 * The reason travels the history event to the pet's brief, which draws it as
 * one line; 200 characters is already more than that line can show and leaves
 * the event's `<from> -> <to>` prefix intact. The IPC boundary may carry any
 * string, so this cap is enforced here, not by the caller.
 */
export const MAX_STATUS_NOTE_CHARS = 200

/** A task brief is a sentence or two, not a document. */
export const MAX_TASK_BRIEF_CHARS = 2000
/**
 * Plan snapshots are a progress line, not a transcript. The engine can stream
 * a plan in deltas and can send a long explanation; the record keeps only what
 * a row or a detail checklist can honestly show.
 */
export const MAX_TASK_PLAN_STEPS = 20
export const MAX_TASK_PLAN_EXPLANATION_CHARS = 500
export const MAX_TASK_PLAN_STEP_CHARS = 300
/**
 * Plan events can arrive every 150 ms while a delta streams. Persistence is
 * coalesced on this trailing delay so one plan does not rewrite tasks.json on
 * every chunk; the chat surface still renders every event live. A cancel or a
 * new turn flushes/drops the pending snapshot immediately.
 */
export const TASK_PLAN_FLUSH_DELAY_MS = 250
/** Labels are short kind names, like a department's expertise chips. */
export const MAX_TASK_LABELS = 12
export const MAX_TASK_LABEL_CHARS = 40
/** One line explaining a filing choice. */
export const MAX_ROUTING_REASON_CHARS = 300

/**
 * How much of a legacy folder one import may copy.
 *
 * A legacy folder is user-owned and can be arbitrarily large (a project with
 * node_modules, a media dump). The import is a convenience, not a backup: it
 * copies a bounded snapshot and records how much it left behind, so the source
 * stays the complete original. The caps are generous for documents and small
 * projects, and small enough that the copy finishes while the click is still on
 * screen.
 */
export const MAX_LEGACY_IMPORT_FILES = 500
export const MAX_LEGACY_IMPORT_BYTES = 200 * 1024 * 1024

export type LegacyFolderStatus = 'ok' | 'missing' | 'empty' | 'unreadable' | 'too_large'

/** What the department note needs to know before it offers the import button. */
export interface LegacyFolderInspection {
  status: LegacyFolderStatus
  /** Importable files found within the caps, and their total size. */
  files: number
  bytes: number
  /** Hidden entries, symlinks, non-files and unreadable children skipped. */
  skipped: number
  /** Files found but not importable because a cap was reached. */
  truncated: number
}

export interface LegacyFolderImportInput {
  directory?: unknown
  departmentId?: unknown
}

export type LegacyFolderImportResult =
  | {
      ok: true
      task: TaskView
      /** The source path was already recorded by a live task; nothing was copied. */
      reused: boolean
      filesCopied: number
      filesSkipped: number
      filesTruncated: number
    }
  | TaskFailure

export interface LegacyImportCounts {
  files: number
  skipped: number
  truncated: number
}

/**
 * The history row's stable detail.
 *
 * The prefix is the exact source path, which is what idempotence looks for; the
 * suffixes are counts a person can read. The greedy parse below keeps a path
 * that happens to contain the separator intact, and `|` cannot appear in a
 * Windows file name in any case.
 */
export function legacyImportDetail(source: string, counts: LegacyImportCounts): string {
  return `${source} | files=${counts.files} skipped=${counts.skipped} truncated=${counts.truncated}`
}

export function parseLegacyImportDetail(
  detail: string | undefined,
): (LegacyImportCounts & { source: string }) | null {
  if (typeof detail !== 'string') return null
  const match = /^(.*) \| files=(\d+) skipped=(\d+) truncated=(\d+)$/.exec(detail)
  if (!match) return null
  const files = Number(match[2])
  const skipped = Number(match[3])
  const truncated = Number(match[4])
  if (![files, skipped, truncated].every(Number.isFinite)) return null
  return { source: match[1], files, skipped, truncated }
}

export interface TaskTextMaterialInput {
  /** Display name; sanitized to one path segment before it becomes a file. */
  name?: unknown
  text?: unknown
  source?: unknown
  /**
   * Main-process only: the automation run this material came from. It is
   * appended to history in the same store write as the material, so a saved
   * run can never leave a task whose provenance row is missing. The generic
   * IPC handler deliberately does not accept this field.
   */
  automationRun?: { jobId?: unknown; startedAt?: unknown }
}

/**
 * The stable provenance key for "this task holds the output of that run".
 * Job ids are opaque ids, not paths, so a `:` separator is unambiguous; the
 * start time is the record's identity within a job's history.
 */
export function automationRunDetail(jobId: string, startedAt: number): string {
  return `automation:${jobId}:${startedAt}`
}

export interface AutomationRunRef {
  jobId: string
  startedAt: number
}

function parseAutomationRun(input: TaskTextMaterialInput['automationRun']): AutomationRunRef | null {
  if (!input || typeof input !== 'object') return null
  const jobId = nonEmptyString(input.jobId)
  const startedAt = finiteNumber(input.startedAt)
  if (!jobId || jobId.length > 200 || startedAt === null || startedAt < 0) return null
  return { jobId, startedAt }
}

/** Every task whose history names this run, newest first (normally 0 or 1). */
export function findTasksByAutomationRun(jobId: string, startedAt: number): TaskRecord[] {
  const detail = automationRunDetail(jobId, startedAt)
  return readTaskStore().tasks
    .filter(task => task.history.some(event => event.kind === 'from_automation' && event.detail === detail))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * One filename segment, safe on Windows and readable. The IPC boundary may
 * carry a path, a drive letter or a control character; none may reach disk.
 */
function sanitizeMaterialName(raw: unknown, fallback: string): string {
  const base = typeof raw === 'string' ? path.basename(raw.replace(/\\/g, '/')) : ''
  const cleaned = base
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .slice(0, 80)
  const name = cleaned || fallback
  return path.extname(name) ? name : `${name}.md`
}

function writeTextAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, text, 'utf-8')
  fs.renameSync(tmp, file)
}

/**
 * Write caller-supplied text into `<task>/materials/`.
 *
 * This is the text counterpart of `addMaterials`: the same ownership check
 * (the folder must carry this task's own mirror), the same single-segment
 * filename rule, an atomic write, and the same rollback when the store write
 * fails. It does not read any caller path, so the allowed-roots gate has
 * nothing to check — but the size cap is enforced here because the IPC
 * boundary accepts arbitrary text.
 */
export function addTextMaterial(id: unknown, input: TaskTextMaterialInput): TaskMaterialImportResult {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const text = typeof input?.text === 'string' ? input.text : ''
  if (!text.trim()) return failure('empty_text', 'There is no text to save')
  if (Buffer.byteLength(text, 'utf-8') > MAX_TEXT_MATERIAL_BYTES) {
    return failure('too_large', 'The text is too large to save as a material')
  }

  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (folderMissing(current.directory)) return failure('folder_missing', "The task's folder is missing")
  if (!isOwnedDirectory(current)) {
    return failure('invalid_directory', "The task's folder does not belong to this task")
  }

  const materialsDir = path.join(current.directory, 'materials')
  const usedNames = new Set(current.materials.map(material => path.basename(material.relPath)))
  const fallback = `note-${new Date().toISOString().replace(/[:.]/g, '-')}.md`
  const name = sanitizeMaterialName(input?.name, fallback)
  const storedName = uniqueFileName(name, usedNames)
  const dest = path.join(materialsDir, storedName)

  const materialSource: TaskMaterialSource = typeof input?.source === 'string' && MATERIAL_SOURCES.has(input.source as TaskMaterialSource)
    ? input.source as TaskMaterialSource
    : 'unknown'

  try {
    writeTextAtomic(dest, text)
  } catch (err) {
    log.warn(`Could not write text material to ${dest}:`, err)
    return failure('write_failed', 'The material could not be written to disk')
  }

  const stat = fs.statSync(dest)
  const material: TaskMaterial = {
    id: `mat-${randomUUID()}`,
    name,
    relPath: `materials/${storedName}`,
    size: stat.size,
    mimeType: storedName.toLowerCase().endsWith('.md') ? 'text/markdown' : 'text/plain',
    addedAt: Date.now(),
    source: materialSource,
  }
  let next = appendEvent({
    ...current,
    materials: [...current.materials, material],
  }, 'material_added', name)
  const run = parseAutomationRun(input?.automationRun)
  if (run) next = appendEvent(next, 'from_automation', automationRunDetail(run.jobId, run.startedAt))
  // A text material (an automation note, a notice, a dispatch result) is
  // filing evidence too: re-score an unassigned or auto-routed task in the
  // same write, so no caller can forget the step or split it into two writes.
  next = refileRecordByExpertise(next, store.tasks)

  replaceTask(store, next)
  if (!writeTaskStore(store)) {
    try { fs.rmSync(dest, { force: true }) } catch { /* best effort */ }
    return failure('write_failed', 'The task could not be saved')
  }
  writeTaskMirror(next)
  syncTaskExperience(current.departmentId, next)
  return { ok: true, task: taskView(next), added: [material], errors: [] }
}

const EVENT_KINDS = new Set<TaskEventKind>([
  'created', 'material_added', 'material_removed', 'renamed',
  'status_changed', 'due_changed', 'repeat_changed', 'completed',
  'moved', 'folder_missing', 'restored',
  'routed', 'reassigned', 'session_started', 'from_automation',
  'imported_folder', 'from_notice',
])

/**
 * A due date is a calendar day, not an instant. The shape, the real-date check
 * and the 2000–2100 window are all enforced here — the store is the only gate,
 * so a caller cannot widen what the file may contain by skipping the UI.
 */
const DUE_ON_RE = /^\d{4}-\d{2}-\d{2}$/
const DUE_ON_MIN = '2000-01-01'
const DUE_ON_MAX = '2100-12-31'

function normalizeDueOn(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === null) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false }
  if (!DUE_ON_RE.test(value) || value < DUE_ON_MIN || value > DUE_ON_MAX) return { ok: false }
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  // `Date.UTC` normalizes 2026-02-30 to March, so a round-trip is the real
  // calendar check. UTC is only the arithmetic here; the stored value stays a
  // bare day and never becomes an instant.
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) return { ok: false }
  return { ok: true, value }
}

/** A persisted due date that no longer validates is dropped, not the task. */
function readDueOn(value: unknown): string | undefined {
  const result = normalizeDueOn(value)
  return result.ok && result.value ? result.value : undefined
}

/**
 * A hand-edited or old-app repeat value is dropped like any other unknown
 * field: the task keeps existing as a one-off rather than the whole store
 * failing to load over one word.
 */
function readRepeat(value: unknown): TaskRepeat | undefined {
  const result = normalizeRepeat(value)
  return result.ok && result.value ? result.value : undefined
}

/**
 * The read-side twin of `readRepeat`: an interval only exists beside a
 * cadence, and only as an integer 2..99. A stored 1, 0, "2", 3.5 or 100 is
 * dropped to the plain cadence rather than making the row unreadable.
 */
export function readRepeatEvery(value: unknown, repeat: TaskRepeat | null | undefined): number | undefined {
  if (!repeat) return undefined
  return normalizeRepeatEvery(value) ?? undefined
}

const MATERIAL_SOURCES = new Set<TaskMaterialSource>([
  'picker', 'drop', 'paste', 'import', 'automation', 'plugin', 'unknown',
])

const TASK_ID_RE = /^[A-Za-z0-9_-]+$/

export function tasksRoot(): string {
  return path.join(os.homedir(), 'AIPA', 'Tasks')
}

function getStorePath(): string {
  return path.join(app.getPath('userData'), 'tasks.json')
}

function isStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value)
}

function isRoutedBy(value: unknown): value is TaskRoutedBy {
  return value === 'user' || value === 'suggestion' || value === 'auto'
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeMaterial(raw: unknown): TaskMaterial | null {
  if (!raw || typeof raw !== 'object') return null
  const material = raw as Record<string, unknown>
  const id = nonEmptyString(material.id)
  const name = nonEmptyString(material.name)
  const relPath = nonEmptyString(material.relPath)
  const size = finiteNumber(material.size)
  const addedAt = finiteNumber(material.addedAt)
  if (!id || !name || !relPath || size === null || size < 0 || addedAt === null) return null

  // Only a file directly inside `materials/` is a material. This is what keeps
  // a hand-edited store from naming `../../id_rsa` as something removeMaterial
  // may delete.
  const posix = relPath.replace(/\\/g, '/')
  if (!posix.startsWith('materials/') || posix.includes('\0')) return null
  const rest = posix.slice('materials/'.length)
  if (!rest || rest.includes('/') || rest === '.' || rest === '..') return null
  // `name` is the original display name and is deliberately allowed to differ
  // from the stored file: a same-name copy is stored as `stem (1).ext`. It must
  // still be a single segment, because a path here would make the label lie
  // about what the material is.
  if (name.includes('\0') || /[\\/]/.test(name)) return null

  const source = typeof material.source === 'string' && MATERIAL_SOURCES.has(material.source as TaskMaterialSource)
    ? material.source as TaskMaterialSource
    : 'unknown'

  return {
    id,
    name,
    relPath: `materials/${rest}`,
    size,
    ...(typeof material.mimeType === 'string' && material.mimeType ? { mimeType: material.mimeType } : {}),
    addedAt,
    source,
    ...(typeof material.originPath === 'string' && material.originPath ? { originPath: material.originPath } : {}),
  }
}

function normalizeHistory(raw: unknown): TaskEvent[] {
  if (!Array.isArray(raw)) return []
  const events: TaskEvent[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const event = item as Record<string, unknown>
    const at = finiteNumber(event.at)
    const kind = event.kind
    if (at === null || typeof kind !== 'string' || !EVENT_KINDS.has(kind as TaskEventKind)) continue
    events.push({
      at,
      kind: kind as TaskEventKind,
      ...(typeof event.detail === 'string' && event.detail ? { detail: event.detail } : {}),
    })
  }
  return events
}

function normalizeSessions(raw: unknown): TaskSessionRef[] {
  if (!Array.isArray(raw)) return []
  const sessions: TaskSessionRef[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const session = item as Record<string, unknown>
    const sessionId = nonEmptyString(session.sessionId)
    const startedAt = finiteNumber(session.startedAt)
    const purpose = session.purpose === 'dispatch' || session.purpose === 'followup' ? session.purpose : null
    if (!sessionId || startedAt === null || !purpose) continue
    sessions.push({
      sessionId,
      startedAt,
      purpose,
      ...(nonEmptyString(session.personaId) ? { personaId: nonEmptyString(session.personaId)! } : {}),
    })
  }
  return sessions
}

/** Trim, de-duplicate and bound a task's labels. */
export function normalizeLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const label = item.trim().slice(0, MAX_TASK_LABEL_CHARS).trim()
    if (!label) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(label)
    if (out.length >= MAX_TASK_LABELS) break
  }
  return out
}

/**
 * The one gate for a plan snapshot, used for both the live event and a
 * persisted record.
 *
 * It accepts both shapes that reach main — the bridge's
 * `{ plan: [{ content, status }] }` and the stored `{ steps: [{ step, status }] }`
 * — so callers never have to translate and a hand-edited record is held to the
 * same bounds as the wire. An empty plan is not a snapshot: planless chats must
 * persist nothing, so this returns null rather than an empty object.
 *
 * `updatedAt` is the main-process clock on a new snapshot. A persisted value
 * keeps its own day so a read never makes an old plan look freshly written.
 */
export function normalizeTaskPlanProgress(raw: unknown, now: number = Date.now()): TaskPlanProgress | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const rows = Array.isArray(source.steps)
    ? source.steps
    : Array.isArray(source.plan)
      ? source.plan
      : []
  const steps: TaskPlanStep[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const text = typeof item.step === 'string'
      ? item.step
      : typeof item.content === 'string' ? item.content : ''
    // One line: a plan row is a label, not a paragraph. Whitespace is
    // collapsed so a multi-line engine string still reads on one row.
    const step = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_PLAN_STEP_CHARS).trim()
    if (!step) continue
    const rawStatus = item.status
    const status: TaskPlanStepStatus = rawStatus === 'completed'
      ? 'completed'
      : rawStatus === 'in_progress' || rawStatus === 'inProgress'
        ? 'in_progress'
        : 'pending'
    steps.push({ step, status })
    if (steps.length >= MAX_TASK_PLAN_STEPS) break
  }
  if (steps.length === 0) return null

  const explanation = typeof source.explanation === 'string' && source.explanation.trim()
    ? source.explanation.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_PLAN_EXPLANATION_CHARS).trim()
    : undefined
  const turnId = nonEmptyString(source.turnId)
  const updatedAt = finiteNumber(source.updatedAt) ?? now
  return {
    ...(turnId ? { turnId: turnId.slice(0, 200) } : {}),
    ...(explanation ? { explanation } : {}),
    steps,
    updatedAt,
  }
}

/** True when the value can be read back as a plan snapshot. */
function readPlanProgress(value: unknown): TaskPlanProgress | undefined {
  return normalizeTaskPlanProgress(value) ?? undefined
}

/**
 * The single validator for a persisted task. Exported so a future importer or
 * trash reader uses exactly the same whitelist as the live store.
 */
export function normalizeTask(raw: unknown): TaskRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const task = raw as Record<string, unknown>
  const id = nonEmptyString(task.id)
  const title = nonEmptyString(task.title)
  const directory = nonEmptyString(task.directory)
  if (!id || !TASK_ID_RE.test(id)) return null
  if (!title || title.length > 200) return null
  if (!directory || !path.isAbsolute(directory)) return null

  const slug = nonEmptyString(task.slug)
  if (!slug) return null

  const createdAt = finiteNumber(task.createdAt) ?? Date.now()
  const updatedAt = finiteNumber(task.updatedAt) ?? createdAt
  const dueOn = readDueOn(task.dueOn)
  const repeat = readRepeat(task.repeat)
  const repeatEvery = readRepeatEvery(task.repeatEvery, repeat)
  // A persisted plan is advisory and is dropped on its own when malformed;
  // the task itself stays valid.
  const progress = readPlanProgress(task.progress)

  const brief = typeof task.brief === 'string' && task.brief.trim()
    ? task.brief.trim().slice(0, MAX_TASK_BRIEF_CHARS)
    : undefined
  const labels = Array.isArray(task.labels)
    ? normalizeLabels(task.labels)
    : []
  const routingReason = typeof task.routingReason === 'string' && task.routingReason.trim()
    ? task.routingReason.trim().slice(0, MAX_ROUTING_REASON_CHARS)
    : undefined

  return {
    schemaVersion: TASK_SCHEMA_VERSION,
    id,
    title,
    slug,
    directory: path.normalize(directory),
    status: isStatus(task.status) ? task.status : 'inbox',
    departmentId: nonEmptyString(task.departmentId),
    routedBy: isRoutedBy(task.routedBy) ? task.routedBy : null,
    ...(routingReason ? { routingReason } : {}),
    ...(brief ? { brief } : {}),
    ...(labels.length ? { labels } : {}),
    ...(dueOn ? { dueOn } : {}),
    ...(repeat ? { repeat } : {}),
    ...(repeatEvery ? { repeatEvery } : {}),
    materials: Array.isArray(task.materials)
      ? task.materials.map(normalizeMaterial).filter((m): m is TaskMaterial => m !== null)
      : [],
    sessions: normalizeSessions(task.sessions),
    ...(progress ? { progress } : {}),
    history: normalizeHistory(task.history),
    createdAt,
    updatedAt,
  }
}

/**
 * Read the store. A missing file is an empty store; a corrupt file is logged
 * and treated as empty (kept on disk for inspection, rewritten by the next
 * save). Never throws — a task page must open even when its backing file was
 * damaged by a disk or a hand edit.
 */
export function readTaskStore(file: string = getStorePath()): TaskStore {
  if (!fs.existsSync(file)) return { tasks: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>
    const list = Array.isArray(parsed.tasks) ? parsed.tasks : []
    const seen = new Set<string>()
    const tasks: TaskRecord[] = []
    for (const row of list) {
      const task = normalizeTask(row)
      if (!task || seen.has(task.id)) continue
      seen.add(task.id)
      tasks.push(task)
    }
    if (tasks.length !== list.length) {
      log.warn(`tasks.json: dropped ${list.length - tasks.length} malformed or duplicate row(s)`)
    }
    return { tasks }
  } catch (err) {
    log.warn('Could not read tasks.json:', err)
    // Keep the damaged file before the next mutation replaces it: a task list
    // that quietly resets is worse than one that resets loudly, and the copy is
    // the only way to recover titles and folder paths by hand. The helper
    // copies once per process — the badge re-reads this file every 30 s.
    preserveCorruptFile(file)
    return { tasks: [] }
  }
}

/**
 * A directory belongs to the record only if its own mirror says so. `moveTask`
 * lets a task live outside `tasksRoot()`, so containment is not a usable test;
 * an id match is. Checked before anything renames or deletes, so a hand-edited
 * or corrupted `tasks.json` cannot aim the store at an unrelated folder.
 */
function isOwnedDirectory(record: TaskRecord): boolean {
  try {
    const raw = fs.readFileSync(path.join(record.directory, 'task.json'), 'utf-8')
    const mirror = JSON.parse(raw) as Record<string, unknown>
    return mirror?.id === record.id
  } catch {
    return false
  }
}

/** Atomic write; false on failure so a create can clean up its half-made folder. */
export function writeTaskStore(store: TaskStore, file: string = getStorePath()): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({
      version: TASK_STORE_VERSION,
      tasks: store.tasks,
    }, null, 2), 'utf-8')
    fs.renameSync(tmp, file)
    return true
  } catch (err) {
    log.warn('Could not write tasks.json:', err)
    return false
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8')
  fs.renameSync(tmp, file)
}

/** The portable per-task mirror. Best-effort after create; the store stays authority. */
function writeTaskMirror(task: TaskRecord): void {
  try {
    writeJsonAtomic(path.join(task.directory, 'task.json'), task)
  } catch (err) {
    log.warn(`Could not write task.json mirror for ${task.id}:`, err)
  }
}

function folderMissing(directory: string): boolean {
  try {
    return !fs.statSync(directory).isDirectory()
  } catch {
    return true
  }
}

export function taskView(record: TaskRecord): TaskView {
  return { ...record, missing: folderMissing(record.directory) }
}

function storeWith(records: TaskRecord[]): TaskStore {
  return { tasks: records }
}

function replaceTask(store: TaskStore, next: TaskRecord): void {
  const index = store.tasks.findIndex(task => task.id === next.id)
  if (index === -1) store.tasks.push(next)
  else store.tasks[index] = next
}

function appendEvent(record: TaskRecord, kind: TaskEventKind, detail?: string): TaskRecord {
  return {
    ...record,
    updatedAt: Date.now(),
    history: [...record.history, { at: Date.now(), kind, ...(detail ? { detail } : {}) }],
  }
}

function failure(code: string, error: string): TaskFailure {
  return { ok: false, code, error }
}

function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug || 'task'
}

/** `<slug>-<idtail>`; the name is fixed at creation and survives renames. */
function uniqueDirectory(root: string, slug: string, id: string): { directory: string; idtail: string } {
  const clean = id.replace(/[^A-Za-z0-9]/g, '')
  let idtail = clean.slice(-8) || '00000000'
  let attempt = 0
  for (;;) {
    const candidate = path.join(root, `${slug}-${idtail}`)
    if (!fs.existsSync(candidate)) return { directory: candidate, idtail }
    attempt += 1
    idtail = `${clean.slice(-6)}${attempt}`
  }
}

export function listTasks(): TaskView[] {
  return readTaskStore().tasks
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(taskView)
}

/**
 * Count tasks in one status without building views.
 *
 * `taskView` stats each task's folder to report whether it is missing. That is
 * the right answer for a row the user is looking at, but the pet's badge only
 * needs a number and re-reads it on a timer; a few hundred stat calls on the
 * main thread every 30 s would be a stall for nothing.
 */
export function countTasksByStatus(status: TaskStatus): number {
  let count = 0
  for (const task of readTaskStore().tasks) {
    if (task.status === status) count += 1
  }
  return count
}

/**
 * The live task a conversation belongs to, if any.
 *
 * A session id is recorded on the task when its turn completes, so this is the
 * lookup that lets a surface outside the Tasks page (the pet's finished-turn
 * notice) say *which task* just finished instead of naming a conversation. A
 * cheap record scan, no folder stats: the caller only needs the title and id.
 */
export function findTaskBySessionId(sessionId: unknown): { id: string; title: string } | null {
  if (typeof sessionId !== 'string' || !sessionId) return null
  for (const task of readTaskStore().tasks) {
    if (task.status === 'archived') continue
    if (task.sessions.some(session => session.sessionId === sessionId)) {
      return { id: task.id, title: task.title }
    }
  }
  return null
}

// ── Durable plan progress ───────────────────────────────────────────────────
//
// The engine's plan is advisory: it is shown, never used to change a task's
// status. The rules below are the whole lifecycle:
//
//   persist  a plan update replaces the task's snapshot (bounded, coalesced);
//   replace  a new turn's `messageStart` drops the previous turn's snapshot;
//   clear    a failed, stopped or exited turn drops it (no stale "in progress");
//   link     a plan that arrived before the task knew its session is attached
//            in the same store write that records the session.
//
// A planless chat writes nothing. A session that belongs to no task writes
// nothing and stays untouched.

/** A coalesced snapshot waiting for its task write. `timer` is null once the
 *  flush found no linked task; a later plan event retries the flush. */
interface PendingPlanWrite {
  progress: TaskPlanProgress
  timer: NodeJS.Timeout | null
}

const pendingPlanWrites = new Map<string, PendingPlanWrite>()
/** Bound the unlinked buffer: a plan whose task never links must not grow main's heap. */
const MAX_PENDING_PLAN_WRITES = 64

/** The fields a snapshot's identity depends on; `updatedAt` is deliberately not one. */
function planSignature(progress: TaskPlanProgress | undefined): string {
  if (!progress) return ''
  return JSON.stringify({
    turnId: progress.turnId ?? '',
    explanation: progress.explanation ?? '',
    steps: progress.steps.map(step => [step.step, step.status]),
  })
}

/**
 * Write one snapshot (or remove it) without touching `updatedAt`.
 *
 * A plan change is not activity on the task: it must not reorder the desk or
 * move the row's "updated 2m ago" line every time a step flips. The snapshot's
 * own `updatedAt` is where its age lives.
 */
function saveTaskPlan(
  store: TaskStore,
  current: TaskRecord,
  progress: TaskPlanProgress | undefined,
): boolean {
  const next: TaskRecord = { ...current }
  if (progress) next.progress = progress
  else delete next.progress
  replaceTask(store, next)
  if (!writeTaskStore(store)) return false
  writeTaskMirror(next)
  return true
}

function dropPendingPlan(sessionId: string): TaskPlanProgress | null {
  const pending = pendingPlanWrites.get(sessionId)
  if (!pending) return null
  if (pending.timer) clearTimeout(pending.timer)
  pendingPlanWrites.delete(sessionId)
  return pending.progress
}

function capPendingPlanWrites(): void {
  while (pendingPlanWrites.size > MAX_PENDING_PLAN_WRITES) {
    const oldest = pendingPlanWrites.keys().next().value
    if (oldest === undefined) break
    dropPendingPlan(oldest)
  }
}

function flushPendingPlan(sessionId: string): boolean {
  const pending = pendingPlanWrites.get(sessionId)
  if (!pending) return false
  const store = readTaskStore()
  const current = store.tasks.find(task =>
    task.status !== 'archived' && task.sessions.some(session => session.sessionId === sessionId))
  if (!current) {
    // The task does not know this conversation yet (a first dispatch links only
    // after the turn). Keep the snapshot so `linkTaskSession` can attach it.
    pending.timer = null
    capPendingPlanWrites()
    return false
  }
  if (planSignature(current.progress) === planSignature(pending.progress)) {
    pendingPlanWrites.delete(sessionId)
    return true
  }
  const ok = saveTaskPlan(store, current, pending.progress)
  if (ok) {
    pendingPlanWrites.delete(sessionId)
    notifyTaskStoreChanged()
  } else {
    // Leave it buffered; the next plan event retries rather than losing the
    // only copy of a plan the user is watching.
    pending.timer = null
    capPendingPlanWrites()
  }
  return ok
}

/**
 * Record the engine's plan for a conversation. `sessionId` is the openable
 * thread id (the value a task's `sessions[]` row carries), not a bridge id.
 *
 * Returns true when the snapshot was accepted (which includes "buffered until
 * the conversation is linked"); a malformed or empty plan is refused and
 * writes nothing.
 */
export function persistTaskPlan(sessionId: unknown, raw: unknown): boolean {
  const id = nonEmptyString(sessionId)
  if (!id) return false
  const progress = normalizeTaskPlanProgress(raw)
  if (!progress) return false
  const existing = pendingPlanWrites.get(id)
  if (existing && existing.timer) {
    // Coalesce: the latest snapshot within the window wins.
    existing.progress = progress
    return true
  }
  const timer = setTimeout(() => { flushPendingPlan(id) }, TASK_PLAN_FLUSH_DELAY_MS)
  timer.unref?.()
  pendingPlanWrites.set(id, { progress, timer })
  return true
}

/** Flush every coalesced snapshot now. Used by a stop/shutdown and harnesses. */
export function flushTaskPlanWrites(): void {
  for (const sessionId of Array.from(pendingPlanWrites.keys())) {
    const pending = pendingPlanWrites.get(sessionId)
    if (!pending || !pending.timer) continue
    clearTimeout(pending.timer)
    flushPendingPlan(sessionId)
  }
}

/**
 * Drop a conversation's snapshot because its turn is over or was stopped.
 *
 * A failed or cancelled turn leaves no plan: an in-progress row would be a
 * claim that the work is still moving when nothing is. A plan that merely
 * finished is kept (successful turns call nothing here).
 */
export function clearTaskPlan(sessionId: unknown): boolean {
  const id = nonEmptyString(sessionId)
  if (!id) return false
  dropPendingPlan(id)
  const store = readTaskStore()
  const current = store.tasks.find(task =>
    task.status !== 'archived' && task.sessions.some(session => session.sessionId === id))
  if (!current || !current.progress) return false
  if (!saveTaskPlan(store, current, undefined)) return false
  notifyTaskStoreChanged()
  return true
}

/**
 * A new turn started on a conversation. The previous turn's plan belongs to a
 * turn that is over, so it is dropped before the new plan arrives. A turn id
 * that matches the stored snapshot (a retry/reconnect of the same turn) keeps
 * it. An absent turn id cannot prove the turn is new, so nothing is dropped.
 */
export function startTaskPlanTurn(sessionId: unknown, turnId: unknown): boolean {
  const id = nonEmptyString(sessionId)
  if (!id) return false
  dropPendingPlan(id)
  const turn = nonEmptyString(turnId)
  if (!turn) return false
  const store = readTaskStore()
  const current = store.tasks.find(task =>
    task.status !== 'archived' && task.sessions.some(session => session.sessionId === id))
  if (!current || !current.progress) return false
  if (current.progress.turnId === turn) return false
  if (!saveTaskPlan(store, current, undefined)) return false
  notifyTaskStoreChanged()
  return true
}

export function getTask(id: unknown): TaskView | null {
  if (typeof id !== 'string' || !id) return null
  const record = readTaskStore().tasks.find(task => task.id === id)
  return record ? taskView(record) : null
}

/**
 * Spell a cadence for a history row: `none`, `weekly`, or `weekly x2`.
 * The interval is part of the cadence a user chose, so a history row that
 * omitted it would say "weekly" for both "every week" and "every other week".
 */
function repeatDetail(repeat: TaskRepeat | null | undefined, every: number | undefined): string {
  if (!repeat) return 'none'
  return every && every > 1 ? `${repeat} x${every}` : repeat
}

/** A stable comparison key for one task directory. Windows is case-insensitive. */
function directoryKey(directory: string): string {
  const normalized = path.normalize(path.resolve(directory))
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** "Open" means the directory may still be the task's active workspace. */
export function isOpenTask(task: Pick<TaskRecord, 'status'>): boolean {
  return task.status !== 'done' && task.status !== 'archived'
}

/** The open task that already owns `directory`, if any. */
export function findOpenTaskByDirectory(tasks: readonly TaskRecord[], directory: string): TaskRecord | null {
  const key = directoryKey(directory)
  return tasks.find(task => isOpenTask(task) && directoryKey(task.directory) === key) ?? null
}

/**
 * Keep a previous task's mirror when its closed folder is reused.
 *
 * A closed task's `task.json` names the old id; the new task must own the
 * folder, so the old mirror is renamed to a sidecar instead of overwritten. It
 * stays on disk for recovery and the old record remains readable.
 */
function preservePreviousMirror(directory: string, nextId: string): void {
  const mirror = path.join(directory, 'task.json')
  try {
    if (!fs.existsSync(mirror)) return
    const parsed = JSON.parse(fs.readFileSync(mirror, 'utf-8')) as Record<string, unknown>
    const previousId = typeof parsed.id === 'string' ? parsed.id : ''
    if (previousId === nextId) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    fs.renameSync(mirror, path.join(directory, `task.json.released-${previousId || 'unknown'}-${stamp}`))
  } catch (err) {
    log.warn('Could not preserve the previous task mirror before reusing its folder:', err)
  }
}

/**
 * Auto-file a task by what it is about. Manual/explicit filing never reaches
 * this function. Departments come from the main org store; an empty tree simply
 * leaves the task in the inbox.
 */
function fileTaskByExpertise(record: TaskRecord, tasks: readonly TaskRecord[]): TaskRecord {
  let departments: ReadonlyArray<Record<string, unknown>> = []
  try {
    departments = readOrgStore().document.departments
  } catch {
    return record
  }
  if (departments.length === 0) return record
  const match = matchTaskToDepartment(
    {
      title: record.title,
      brief: record.brief,
      labels: record.labels,
      materialNames: record.materials.map(material => material.name),
    },
    departments as never,
    tasks
      .filter(task => task.id !== record.id)
      .map(task => ({
        id: task.id,
        departmentId: task.departmentId,
        title: task.title,
        brief: task.brief,
        labels: task.labels,
      })),
  )
  if (!match) return record
  if (record.departmentId === match.departmentId && record.routedBy === 'auto' && record.routingReason === match.reason) {
    return record
  }
  return {
    ...record,
    departmentId: match.departmentId,
    routedBy: 'auto',
    routingReason: match.reason,
    history: [...record.history, {
      at: Date.now(),
      kind: record.departmentId ? 'reassigned' : 'routed',
      detail: `${match.departmentId} | ${match.reason}`,
    }],
    updatedAt: Date.now(),
  }
}

/**
 * Create a task.
 *
 * A working directory now belongs to one task. When a caller names a
 * `directory` (a user-chosen workspace), an open task already owning it is
 * returned with `reused: true` instead of creating a second record. A closed
 * task (`done` or `archived`) frees the directory: its `task.json` mirror is
 * kept as a `task.json.released-…` sidecar and the new task takes ownership.
 * Without a `directory`, a unique folder under `~/AIPA/Tasks` is generated as
 * before, so the same invariant holds for captured tasks.
 */
export function createTask(input: {
  title?: unknown
  status?: unknown
  dueOn?: unknown
  repeat?: unknown
  repeatEvery?: unknown
  directory?: unknown
  /**
   * Where a generated task folder should live when `directory` is absent.
   * `task-capture` and every other title-only path leave this unset and keep
   * the default `~/AIPA/Tasks` root; the dispatch window names the user's
   * working folder so the task folder is created *inside* it. The folder is
   * still generated uniquely — a parent is a root, not a task directory.
   */
  parentDirectory?: unknown
  departmentId?: unknown
  brief?: unknown
  labels?: unknown
}): TaskMutation {
  const title = nonEmptyString(input?.title)
  if (!title) return failure('invalid_title', 'A task needs a title')
  if (title.length > 200) return failure('invalid_title', 'The title must be 200 characters or fewer')

  const status = isStatus(input?.status) ? input.status : 'inbox'
  if (status === 'archived') return failure('invalid_status', 'A new task cannot start archived')

  // Validate before touching the disk: an invalid due date must leave no
  // half-made folder behind.
  const due = normalizeDueOn(input?.dueOn === undefined ? null : input.dueOn)
  if (!due.ok) return failure('invalid_due', 'The due date must be a real calendar day (YYYY-MM-DD)')
  // Absent and null both mean "one-off" at creation; only an unknown word is a
  // refusal, because a caller that meant weekly must not silently get a
  // one-off task.
  const repeat = normalizeRepeat(input?.repeat === undefined ? null : input.repeat)
  if (!repeat.ok) return failure('invalid_repeat', 'The repeat must be daily, weekly or monthly')
  // An interval is a modifier, never a reason to refuse the capture: a bad
  // value is dropped to N = 1, and a value with no cadence is dropped entirely.
  const repeatEvery = readRepeatEvery(input?.repeatEvery, repeat.value)

  const brief = typeof input?.brief === 'string' && input.brief.trim()
    ? input.brief.trim().slice(0, MAX_TASK_BRIEF_CHARS)
    : undefined
  const labels = normalizeLabels(input?.labels)

  const root = tasksRoot()
  const now = Date.now()
  const id = `task-${randomUUID()}`
  const slug = slugify(title)

  const store = readTaskStore()
  let directory: string
  let generatedDirectory = false
  if (typeof input?.directory === 'string' && input.directory.trim()) {
    const requested = input.directory.trim()
    if (!path.isAbsolute(requested)) return failure('invalid_directory', 'The task folder must be an absolute path')
    directory = path.normalize(path.resolve(requested))
    const existing = findOpenTaskByDirectory(store.tasks, directory)
    if (existing) return { ok: true, reused: true, task: taskView(existing) }
    if (fs.existsSync(directory) && !fs.statSync(directory).isDirectory()) {
      return failure('invalid_directory', 'That path is not a folder')
    }
    preservePreviousMirror(directory, id)
  } else {
    let parent: string | null = null
    if (input?.parentDirectory !== undefined && input?.parentDirectory !== null) {
      if (typeof input.parentDirectory !== 'string' || !input.parentDirectory.trim()) {
        return failure('invalid_directory', 'The task folder must be an absolute path')
      }
      if (!path.isAbsolute(input.parentDirectory.trim())) {
        return failure('invalid_directory', 'The task folder must be an absolute path')
      }
      parent = path.normalize(path.resolve(input.parentDirectory.trim()))
    }
    directory = uniqueDirectory(parent ?? root, slug, id).directory
    generatedDirectory = true
  }

  try {
    fs.mkdirSync(path.join(directory, 'materials'), { recursive: true })
    fs.mkdirSync(path.join(directory, 'output'), { recursive: true })
    fs.mkdirSync(path.join(directory, 'notes'), { recursive: true })
  } catch (err) {
    log.warn(`Could not create task directory ${directory}:`, err)
    return failure('directory_failed', 'The task folder could not be created')
  }

  const explicitDepartment = nonEmptyString(input?.departmentId)
  if (explicitDepartment && explicitDepartment.length > 200) {
    return failure('invalid_department', 'Unknown department')
  }

  const record: TaskRecord = {
    schemaVersion: TASK_SCHEMA_VERSION,
    id,
    title,
    slug,
    directory,
    status,
    departmentId: explicitDepartment,
    routedBy: explicitDepartment ? 'user' : null,
    ...(explicitDepartment ? { routingReason: 'Assigned by user' } : {}),
    ...(brief ? { brief } : {}),
    ...(labels.length ? { labels } : {}),
    ...(due.value ? { dueOn: due.value } : {}),
    ...(repeat.value ? { repeat: repeat.value } : {}),
    ...(repeatEvery ? { repeatEvery } : {}),
    materials: [],
    sessions: [],
    // Creation keeps its single `created` row; a repeat is recorded on that
    // row's detail rather than as a second event, so old readers still see
    // exactly one creation event.
    history: [{ at: now, kind: 'created', ...(repeat.value ? { detail: `repeat: ${repeatDetail(repeat.value, repeatEvery)}` } : {}) }],
    createdAt: now,
    updatedAt: now,
  }

  const filed = explicitDepartment ? record : fileTaskByExpertise(record, store.tasks)

  try {
    // The mirror is written before the record: a store row whose folder is
    // missing is a state the UI must tolerate, but a folder with no row would
    // be invisible work. If either write fails, neither is kept.
    writeJsonAtomic(path.join(directory, 'task.json'), filed)
  } catch (err) {
    log.warn('Could not write the task mirror:', err)
    if (generatedDirectory) {
      try { fs.rmSync(directory, { recursive: true, force: true }) } catch { /* best effort */ }
    }
    return failure('write_failed', 'The task could not be written to disk')
  }

  store.tasks.unshift(filed)
  if (!writeTaskStore(store)) {
    if (generatedDirectory) {
      try { fs.rmSync(directory, { recursive: true, force: true }) } catch { /* best effort */ }
    }
    return failure('write_failed', 'The task could not be saved')
  }

  return { ok: true, task: taskView(filed) }
}

/**
 * The reason a status changed, reduced to one bounded line.
 *
 * A non-string is not a note: the IPC boundary may hand over anything, and the
 * store must never coerce it. Whitespace is collapsed so a stack trace or a
 * multi-line engine message still reads on the brief's single line.
 */
function normalizeStatusNote(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const note = value.replace(/\s+/g, ' ').trim().slice(0, MAX_STATUS_NOTE_CHARS).trim()
  return note || null
}

export function updateTask(
  id: unknown,
  patch: {
    title?: unknown
    status?: unknown
    note?: unknown
    dueOn?: unknown
    repeat?: unknown
    repeatEvery?: unknown
    brief?: unknown
    labels?: unknown
  },
): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')

  let next = current
  let repeated: { previousDueOn?: string; nextDueOn: string } | undefined
  let textChanged = false
  if (patch?.title !== undefined) {
    const title = nonEmptyString(patch.title)
    if (!title) return failure('invalid_title', 'A task needs a title')
    if (title.length > 200) return failure('invalid_title', 'The title must be 200 characters or fewer')
    if (title !== current.title) {
      next = appendEvent({ ...next, title }, 'renamed', `${current.title} -> ${title}`)
      textChanged = true
    }
  }
  if (patch?.brief !== undefined) {
    const brief = typeof patch.brief === 'string' ? patch.brief.trim() : ''
    const bounded = brief ? brief.slice(0, MAX_TASK_BRIEF_CHARS) : ''
    if (bounded !== (next.brief ?? '')) {
      const updated: TaskRecord = { ...next }
      if (bounded) updated.brief = bounded
      else delete updated.brief
      next = { ...updated, updatedAt: Date.now() }
      textChanged = true
    }
  }
  if (patch?.labels !== undefined) {
    const labels = normalizeLabels(patch.labels)
    if (labels.join('\u0000') !== (next.labels ?? []).join('\u0000')) {
      const updated: TaskRecord = { ...next }
      if (labels.length) updated.labels = labels
      else delete updated.labels
      next = { ...updated, updatedAt: Date.now() }
      textChanged = true
    }
  }
  if (patch?.repeat !== undefined) {
    const repeat = normalizeRepeat(patch.repeat)
    if (!repeat.ok) return failure('invalid_repeat', 'The repeat must be daily, weekly or monthly')
    // A stated cadence re-states the whole thing: the interval becomes the
    // normalized `repeatEvery` beside it (usually absent = N = 1). This is
    // what lets the detail UI pick "every other week" and then "every week"
    // and get N = 1 back, rather than keeping the stale interval.
    const repeatEvery = readRepeatEvery(patch.repeatEvery, repeat.value ?? undefined)
    const previousRepeat = next.repeat ?? null
    const previousEvery = next.repeatEvery
    if (repeat.value !== previousRepeat || repeatEvery !== previousEvery) {
      // Same shape as `dueOn`: null deletes the field rather than storing it,
      // so "absent" and "one-off" stay the single state the rest of the store
      // checks. Re-sending the current value is silent.
      const updated: TaskRecord = { ...next }
      if (repeat.value === null) delete updated.repeat
      else updated.repeat = repeat.value
      if (repeatEvery) updated.repeatEvery = repeatEvery
      else delete updated.repeatEvery
      next = appendEvent(updated, 'repeat_changed',
        `${repeatDetail(previousRepeat, previousEvery)} -> ${repeatDetail(repeat.value, repeatEvery)}`)
    }
  } else if (patch?.repeatEvery !== undefined) {
    // Interval alone. Without a cadence it has no meaning, so a one-off ignores
    // it; a repeating task changes only the N, and the change is still a
    // `repeat_changed` row because the cadence the user sees changed.
    if (next.repeat) {
      const repeatEvery = readRepeatEvery(patch.repeatEvery, next.repeat)
      if (repeatEvery !== next.repeatEvery) {
        const previousEvery = next.repeatEvery
        const updated: TaskRecord = { ...next }
        if (repeatEvery) updated.repeatEvery = repeatEvery
        else delete updated.repeatEvery
        next = appendEvent(updated, 'repeat_changed',
          `${repeatDetail(next.repeat, previousEvery)} -> ${repeatDetail(next.repeat, repeatEvery)}`)
      }
    }
  }
  let becameDone = false
  if (patch?.status !== undefined) {
    if (!isStatus(patch.status)) return failure('invalid_status', 'Unknown task status')
    if (patch.status !== next.status) {
      if (patch.status === 'done' && next.repeat) {
        // Finishing a repeating task finishes the occurrence, not the task:
        // the status stays where it was and only the due day moves. Every
        // caller (the brief's Done, the renderer's Done, anything future)
        // inherits this by asking the store, so no surface has to remember it.
        const previousDueOn = next.dueOn
        const nextDueOn = nextOccurrenceDay(previousDueOn, next.repeat, localTodayDay(), next.repeatEvery ?? 1)
        // The occurrence is recorded before the day changes, so history still
        // says the work happened even though no status row was written.
        next = appendEvent({ ...next, dueOn: nextDueOn }, 'completed', previousDueOn)
        next = appendEvent(next, 'due_changed', `${previousDueOn ?? 'none'} -> ${nextDueOn}`)
        repeated = { ...(previousDueOn ? { previousDueOn } : {}), nextDueOn }
      } else {
        // The note is the *reason for this status change*, so it has nowhere to
        // live without one. A note with no status change is ignored rather than
        // rejected: a renderer that also sent a title would otherwise lose the
        // title edit, and there is no other history row that could honestly
        // carry it.
        const note = normalizeStatusNote(patch?.note)
        const detail = `${next.status} -> ${patch.status}${note ? ` | ${note}` : ''}`
        next = appendEvent({ ...next, status: patch.status }, 'status_changed', detail)
        if (patch.status === 'done') becameDone = true
      }
    }
  }
  if (patch?.dueOn !== undefined) {
    const due = normalizeDueOn(patch.dueOn)
    if (!due.ok) return failure('invalid_due', 'The due date must be a real calendar day (YYYY-MM-DD)')
    const previous = next.dueOn ?? null
    if (due.value !== previous) {
      // `null` clears the field entirely; an absent `dueOn` and a due date of
      // "none" are the same state, so the record never carries a null value.
      const updated: TaskRecord = { ...next }
      if (due.value === null) delete updated.dueOn
      else updated.dueOn = due.value
      next = appendEvent(updated, 'due_changed', `${previous ?? 'none'} -> ${due.value ?? 'none'}`)
    }
  }

  // A task's meaning can change while it is still unassigned or was filed by
  // the organiser. Re-score those; a user/suggestion filing is never touched.
  if (textChanged) {
    next = refileRecordByExpertise(next, store.tasks)
  }

  if (next === current) return { ok: true, task: taskView(current) }

  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  writeTaskMirror(next)
  syncTaskExperience(current.departmentId, next)

  // Experience capture is deliberately after the record write: a department's
  // log must never be the reason a completion looks failed. Exactly one entry
  // is appended per task; a repeated completion is a no-op.
  if (becameDone) {
    try {
      captureTaskExperience(next)
      notifyTaskCompleted(next)
    } catch (err) {
      log.warn('Could not record completion experience:', err)
    }
  }

  return { ok: true, task: taskView(next), ...(repeated ? { repeated } : {}) }
}

/**
 * Re-score one record after new filing evidence arrives, in the same write as
 * the evidence. Shared by title/brief edits, copied files and text materials
 * so every path applies the same rule: only an unassigned task or one the
 * organiser filed is re-evaluated; a user's assignment and an accepted
 * suggestion are never overwritten; an unchanged match returns the same
 * record, so no history row or `updatedAt` bump is written.
 */
function refileRecordByExpertise(record: TaskRecord, tasks: readonly TaskRecord[]): TaskRecord {
  if (record.departmentId !== null && record.routedBy !== 'auto') return record
  return fileTaskByExpertise(record, tasks)
}

/**
 * Re-score an auto-routed task after new filing evidence arrives.
 *
 * `createTask` files from the title/brief before the dispatch form's
 * attachments are copied, so a task whose title does not name its desk can
 * still be filed once its material filenames arrive. The matcher already reads
 * `materialNames`; `addMaterials` and `addTextMaterial` now perform this same
 * re-score inside their own store write, so this explicit entry point remains
 * for callers that want a standalone re-check after the fact.
 *
 * Only an unassigned task or one the organiser itself filed is re-evaluated.
 * A user's assignment and an accepted suggestion are attribution the matcher
 * must never overwrite. A missing match — or a match that names the same
 * department for the same reason — writes nothing, so a task cannot churn its
 * history just because materials were copied. A real change is recorded with
 * the matcher's own reason and the same `routed`/`reassigned` history row
 * `fileTaskByExpertise` writes everywhere else.
 */
export function refileTaskByExpertise(id: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  // No new evidence, no re-score. This also keeps a direct caller from
  // re-running the matcher over a record whose material names are unchanged.
  if (current.materials.length === 0) return { ok: true, task: taskView(current) }
  const filed = refileRecordByExpertise(current, store.tasks)
  if (filed === current) return { ok: true, task: taskView(current) }

  replaceTask(store, filed)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  writeTaskMirror(filed)
  syncTaskExperience(current.departmentId, filed)
  return { ok: true, task: taskView(filed) }
}

/**
 * File a task under a department, or clear that filing. Attribution only:
 * the task's `directory` is untouched, and no status changes because a task
 * was routed. `departmentId` is whatever the renderer's org tree calls an id;
 * the store does not import the renderer-owned tree, so an id that no longer
 * exists is kept rather than silently rewritten.
 *
 * `routed` is the first filing, `reassigned` every later change (including
 * clearing). Re-choosing the current department is a no-op, so the history
 * cannot fill with rows that did not change anything.
 *
 * `opts.routedBy` records who made the choice. It defaults to `'user'` and is
 * checked against the closed set on every call: the auto-organiser is the only
 * caller that passes `'auto'`, and a malformed value must never reach disk.
 * Clearing a filing always clears the attribution, whatever the caller sent.
 */
export interface RouteTaskOptions {
  routedBy?: unknown
  /** Why this department was chosen; bounded here, stored on the record. */
  reason?: unknown
  /**
   * Whether a changed filing migrates the task's existing department
   * experience to the new desk (default true). The organiser runtime disables
   * this per-call because it applies the same move inside its own org-store
   * write, so the structural change and the experience move commit together.
   */
  migrateExperience?: unknown
}

/**
 * Keep a task's experience log with its owning desk after an auto-refile or a
 * manual/organiser route. Best-effort and only when the owning department
 * actually changed; a failed org-store write never fails the task write.
 */
function syncTaskExperience(previousDepartmentId: string | null | undefined, next: TaskRecord): void {
  if (!next.departmentId || next.departmentId === previousDepartmentId) return
  try {
    const result = moveTaskExperience(next.id, next.departmentId)
    if (!result.ok) log.warn(`Could not move department experience for task ${next.id}`)
  } catch (err) {
    log.warn(`Could not move department experience for task ${next.id}:`, err)
  }
}

export function routeTask(id: unknown, departmentId: unknown, opts?: RouteTaskOptions | null): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  let nextDepartmentId: string | null
  if (departmentId === null || departmentId === undefined) {
    nextDepartmentId = null
  } else {
    nextDepartmentId = nonEmptyString(departmentId)
    if (!nextDepartmentId) return failure('invalid_department', 'Unknown department')
    if (nextDepartmentId.length > 200) return failure('invalid_department', 'Unknown department')
  }

  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  const reason = typeof opts?.reason === 'string' && opts.reason.trim()
    ? opts.reason.trim().slice(0, MAX_ROUTING_REASON_CHARS)
    : (nextDepartmentId ? 'Assigned by user' : undefined)
  if (current.departmentId === nextDepartmentId && current.routingReason === reason) {
    return { ok: true, task: taskView(current) }
  }

  // `null` is an explicit "no attribution" used by Undo; an omitted value keeps
  // the historical default of a user filing.
  const routedBy: TaskRoutedBy | null = opts?.routedBy === null
    ? null
    : isRoutedBy(opts?.routedBy) ? opts.routedBy : 'user'
  const kind: TaskEventKind = nextDepartmentId && !current.departmentId ? 'routed' : 'reassigned'
  const next = appendEvent({
    ...current,
    departmentId: nextDepartmentId,
    routedBy: nextDepartmentId ? routedBy : null,
    ...(nextDepartmentId && reason ? { routingReason: reason } : { routingReason: undefined }),
  }, kind, nextDepartmentId ? `${nextDepartmentId}${reason ? ` | ${reason}` : ''}` : undefined)

  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  writeTaskMirror(next)
  // Experience follows ownership: a task moved between desks takes its logged
  // lessons with it. Undo routes tasks back through this same path, so the
  // entries return to the original desk with them. The organiser runtime opts
  // out because it applies the move inside its own document write.
  if (opts?.migrateExperience !== false && nextDepartmentId) {
    syncTaskExperience(current.departmentId, next)
  }
  return { ok: true, task: taskView(next) }
}

/**
 * Append one provenance event to a task's history.
 *
 * The pet's notice log creates tasks outside the task IPC and needs a durable
 * record of *which notice* a task came from: an in-memory map forgets it on
 * restart, and saving the same notice again would then create a second task.
 * The kind is checked against the same whitelist as every other write, so a
 * caller cannot invent a history claim from an arbitrary string.
 */
export function appendTaskEvent(id: unknown, kind: TaskEventKind, detail?: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  if (!EVENT_KINDS.has(kind)) return failure('invalid_event', 'Unknown task event')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  const text = typeof detail === 'string' && detail.trim() ? detail.trim().slice(0, 500) : undefined
  const next = appendEvent(current, kind, text)
  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  writeTaskMirror(next)
  return { ok: true, task: taskView(next) }
}

/**
 * Record the conversation a completed turn in a task tab actually produced.
 *
 * Called by the renderer only after a *successful* turn, so a failed or stopped
 * attempt never becomes the task's conversation. The renderer may report the
 * same thread twice (a result echo, a reload); the record keeps one row per
 * session id and says success rather than appending a duplicate. The purpose
 * is the renderer's statement of what the turn was for — `dispatch` for the
 * task's first conversation, `followup` for a new one started later on the
 * same task.
 */
export function linkTaskSession(id: unknown, input: TaskSessionLinkInput): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const sessionId = nonEmptyString(input?.sessionId)
  if (!sessionId) return failure('invalid_session', 'A conversation id is required')
  if (sessionId.length > 200) return failure('invalid_session', 'A conversation id is required')
  const purpose = input?.purpose === 'dispatch' || input?.purpose === 'followup'
    ? input.purpose
    : null
  if (!purpose) return failure('invalid_purpose', 'A conversation purpose is required')
  const personaId = nonEmptyString(input?.personaId)

  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (current.sessions.some(session => session.sessionId === sessionId)) {
    // A result echo for an already-recorded conversation. There is no new
    // turn, so the existing plan is left alone; a buffered plan for this id
    // (the event raced the link) is attached here rather than lost.
    const pending = dropPendingPlan(sessionId)
    if (!pending || planSignature(current.progress) === planSignature(pending)) {
      return { ok: true, task: taskView(current) }
    }
    const withPlan: TaskRecord = { ...current, progress: pending }
    replaceTask(store, withPlan)
    if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
    writeTaskMirror(withPlan)
    notifyTaskStoreChanged()
    return { ok: true, task: taskView(withPlan) }
  }

  const session: TaskSessionRef = {
    sessionId,
    startedAt: Date.now(),
    purpose,
    ...(personaId ? { personaId } : {}),
  }
  // A newly linked conversation is a new turn on this task. Its plan (arrived
  // while the session was still unknown) becomes the snapshot; without one the
  // previous turn's snapshot is dropped, so a planless follow-up never leaves
  // the old progress line behind.
  const pendingPlan = dropPendingPlan(sessionId)
  const base: TaskRecord = { ...current, sessions: [...current.sessions, session] }
  if (pendingPlan) base.progress = pendingPlan
  else delete base.progress
  const next = appendEvent(base, 'session_started', purpose)

  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  writeTaskMirror(next)
  if (pendingPlan) notifyTaskStoreChanged()
  return { ok: true, task: taskView(next) }
}

export function archiveTask(id: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (current.status === 'archived') return { ok: true, task: taskView(current) }

  const next = appendEvent({ ...current, status: 'archived' }, 'status_changed', `${current.status} -> archived`)
  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be archived')
  writeTaskMirror(next)
  return { ok: true, task: taskView(next) }
}

/** Bring an archived task back to the status it had before archiving. */
export function restoreTask(id: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (current.status !== 'archived') return { ok: true, task: taskView(current) }

  let previous: TaskStatus = 'inbox'
  for (let i = current.history.length - 1; i >= 0; i--) {
    const event = current.history[i]
    if (event.kind !== 'status_changed' || !event.detail) continue
    // `updateTask` can archive too, and may attach a ` | <note>` reason to any
    // transition. The suffix is tolerated here rather than forbidden at the
    // writer, because an archived-with-a-reason row is still the record of the
    // status the user came from.
    const match = /^([a-z_]+) -> archived(?: \| .*)?$/.exec(event.detail)
    if (match && isStatus(match[1]) && match[1] !== 'archived') {
      previous = match[1]
      break
    }
  }

  const restored = appendEvent({ ...current, status: previous }, 'restored', previous)
  replaceTask(store, restored)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be restored')
  writeTaskMirror(restored)
  return { ok: true, task: taskView(restored) }
}

/**
 * Delete a task. The default is an archive: the record stays and the folder
 * never moves. `deleteFiles: true` additionally moves the whole directory into
 * the app's trash (`userData/trash/tasks`), the same "nothing is destroyed at
 * once" discipline as jobs, sessions and skills.
 */
export function deleteTask(id: unknown, options?: { deleteFiles?: unknown }): TaskDeleteResult {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  if (options?.deleteFiles !== true) {
    const archived = archiveTask(id)
    return archived.ok ? { ok: true, mode: 'archived', task: archived.task } : archived
  }

  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')

  let trashedTo: string | undefined
  const missing = folderMissing(current.directory)
  if (!missing && !isOwnedDirectory(current)) {
    // The record points at a folder that is not this task's own copy. Refuse
    // rather than rename whatever happens to live there.
    return failure('invalid_directory', "The task's folder does not belong to this task")
  }
  if (!missing) {
    const trashRoot = path.join(app.getPath('userData'), 'trash', 'tasks')
    try {
      fs.mkdirSync(trashRoot, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const dest = path.join(trashRoot, `${path.basename(current.directory)}-${stamp}`)
      fs.renameSync(current.directory, dest)
      trashedTo = dest
    } catch (err) {
      log.warn(`Could not move task folder ${current.directory} to the trash:`, err)
      return failure('move_failed', 'The task folder could not be moved to the trash; the task was kept')
    }
  }

  const next = storeWith(store.tasks.filter(task => task.id !== id))
  if (!writeTaskStore(next)) {
    // Put the folder back so the store and the disk agree.
    if (trashedTo) {
      try { fs.renameSync(trashedTo, current.directory) } catch { /* best effort */ }
    }
    return failure('write_failed', 'The task could not be deleted')
  }
  return { ok: true, mode: 'deleted', ...(trashedTo ? { trashedTo } : {}) }
}

export interface AddMaterialsOptions {
  /**
   * Re-score the task from the new material names in this write (default
   * true). A caller that appends several batches in one operation — the
   * dispatch form copies picker files and dropped files separately — passes
   * `false` for the intermediate batches and calls `refileTaskByExpertise`
   * once at the end, so the task's history never records a transient filing.
   */
  refile?: boolean
}

/**
 * Copy files into `<task>/materials/`. Every source is validated through the
 * app's allowed-roots gate before it is read. Copies only — never a link and
 * never a move, so the user's original is untouched and the task stays
 * self-contained.
 */
export function addMaterials(
  id: unknown,
  paths: unknown,
  source: unknown,
  options?: AddMaterialsOptions,
): TaskMaterialImportResult {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  if (!Array.isArray(paths) || paths.length === 0) return failure('invalid_paths', 'No files were given')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (folderMissing(current.directory)) return failure('folder_missing', "The task's folder is missing")
  // Same ownership gate as every other write: a record whose directory points
  // at a folder that is not this task's own copy (a hand-edited store, a
  // corrupted row) must not receive new files.
  if (!isOwnedDirectory(current)) {
    return failure('invalid_directory', "The task's folder does not belong to this task")
  }

  const materialsDir = path.join(current.directory, 'materials')
  try {
    fs.mkdirSync(materialsDir, { recursive: true })
  } catch (err) {
    log.warn(`Could not create materials folder for ${id}:`, err)
    return failure('directory_failed', 'The materials folder could not be created')
  }

  const workingDir = getPref('workingDir')
  const allowedRoots = getAllowedFsRoots(typeof workingDir === 'string' ? workingDir : undefined)
  const materialSource: TaskMaterialSource = typeof source === 'string' && MATERIAL_SOURCES.has(source as TaskMaterialSource)
    ? source as TaskMaterialSource
    : 'unknown'

  const added: TaskMaterial[] = []
  const errors: Array<{ path: string; error: string }> = []
  let next = current
  const usedNames = new Set(current.materials.map(material => path.basename(material.relPath)))

  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw.trim()) {
      errors.push({ path: String(raw), error: 'Empty path' })
      continue
    }
    let sourcePath: string
    try {
      sourcePath = safePath(raw, allowedRoots)
      const stat = fs.statSync(sourcePath)
      if (!stat.isFile()) throw new Error('Not a file')
    } catch (err) {
      errors.push({ path: raw, error: err instanceof Error ? err.message : String(err) })
      continue
    }

    const originalName = path.basename(sourcePath)
    if (!originalName || originalName.includes('\0')) {
      errors.push({ path: raw, error: 'Unusable file name' })
      continue
    }
    const storedName = uniqueFileName(originalName, usedNames)
    usedNames.add(storedName)
    const dest = path.join(materialsDir, storedName)
    try {
      fs.copyFileSync(sourcePath, dest)
      const stat = fs.statSync(dest)
      const material: TaskMaterial = {
        id: `mat-${randomUUID()}`,
        name: originalName,
        relPath: `materials/${storedName}`,
        size: stat.size,
        addedAt: Date.now(),
        source: materialSource,
        originPath: sourcePath,
      }
      added.push(material)
      next = appendEvent({
        ...next,
        materials: [...next.materials, material],
      }, 'material_added', originalName)
    } catch (err) {
      errors.push({ path: raw, error: err instanceof Error ? err.message : String(err) })
      try { fs.rmSync(dest, { force: true }) } catch { /* best effort */ }
    }
  }

  if (added.length === 0) {
    return { ok: false, code: 'import_failed', error: 'No files could be added', errors }
  }

  // Material filenames are filing evidence no matter how the file arrived
  // (dispatch, picker, drop, paste). Re-score an unassigned/auto-routed task
  // before the single store write; `refileRecordByExpertise` leaves user or
  // suggestion filings and unchanged matches untouched. Multi-batch callers
  // can opt out and refile once after their last batch.
  if (options?.refile !== false) {
    next = refileRecordByExpertise(next, store.tasks)
  }

  replaceTask(store, next)
  if (!writeTaskStore(store)) {
    // The copies already exist; nothing in the store names them, so they would
    // sit in materials/ forever. Undo them with the failed record.
    for (const material of added) {
      try { fs.rmSync(path.join(current.directory, material.relPath), { force: true }) } catch { /* best effort */ }
    }
    return failure('write_failed', 'The task could not be saved')
  }
  writeTaskMirror(next)
  syncTaskExperience(current.departmentId, next)
  return { ok: true, task: taskView(next), added, errors }
}

/** Pick a destination name that does not overwrite an existing copy. */
function uniqueFileName(name: string, used: Set<string>): string {
  if (!used.has(name)) return name
  const ext = path.extname(name)
  const stem = path.basename(name, ext)
  let n = 1
  let candidate = `${stem} (${n})${ext}`
  while (used.has(candidate)) {
    n += 1
    candidate = `${stem} (${n})${ext}`
  }
  return candidate
}

/** Delete the task's copy. The original path recorded at import is never touched. */
export function removeMaterial(id: unknown, materialId: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  if (typeof materialId !== 'string' || !materialId) return failure('invalid_material', 'Unknown material')
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  const material = current.materials.find(item => item.id === materialId)
  if (!material) return failure('not_found', 'Unknown material')
  if (folderMissing(current.directory)) return failure('folder_missing', "The task's folder is missing")

  const materialsDir = path.join(current.directory, 'materials')
  const absolute = path.resolve(current.directory, material.relPath)
  // The normalizer already guarantees a single segment, but the delete path
  // re-checks containment so a future caller cannot widen this into a general
  // file remover.
  if (!isPathInside(materialsDir, absolute) || path.dirname(absolute) !== path.normalize(materialsDir)) {
    return failure('invalid_material', 'The material path is outside the task folder')
  }
  if (!isOwnedDirectory(current)) {
    return failure('invalid_directory', "The task's folder does not belong to this task")
  }

  const next = appendEvent({
    ...current,
    materials: current.materials.filter(item => item.id !== materialId),
  }, 'material_removed', material.name)

  replaceTask(store, next)
  if (!writeTaskStore(store)) return failure('write_failed', 'The task could not be saved')
  // The record stopped naming this file before the file went away, so a failed
  // unlink leaves an orphan the user can still find, not a row pointing at
  // something that no longer exists.
  try {
    fs.rmSync(absolute, { force: true })
  } catch (err) {
    log.warn(`Could not remove material ${absolute}:`, err)
  }
  writeTaskMirror(next)
  return { ok: true, task: taskView(next) }
}

/**
 * Move the task directory to a new parent, before any conversation exists.
 * Once a conversation has run, its cwd is recorded in the engine's rollout and
 * the task record points at this folder; moving it would make both wrong, so
 * the store refuses instead of moving the ground under a session. The UI never
 * offered this after increment 2 either.
 */
export function moveTask(id: unknown, targetRoot: unknown): TaskMutation {
  if (typeof id !== 'string' || !id) return failure('invalid_id', 'Unknown task')
  if (typeof targetRoot !== 'string' || !targetRoot.trim()) {
    return failure('invalid_target', 'A destination folder is required')
  }
  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === id)
  if (!current) return failure('not_found', 'Unknown task')
  if (current.sessions.length > 0) {
    return failure('has_sessions', 'The task folder cannot move after its first conversation')
  }
  if (folderMissing(current.directory)) return failure('folder_missing', "The task's folder is missing")
  if (!isOwnedDirectory(current)) {
    return failure('invalid_directory', "The task's folder does not belong to this task")
  }

  const workingDir = getPref('workingDir')
  let target: string
  try {
    target = safePath(targetRoot, getAllowedFsRoots(typeof workingDir === 'string' ? workingDir : undefined))
  } catch (err) {
    return failure('invalid_target', err instanceof Error ? err.message : String(err))
  }

  const destination = path.join(target, path.basename(current.directory))
  if (path.resolve(destination) === path.resolve(current.directory)) {
    return { ok: true, task: taskView(current) }
  }
  // One directory belongs to one open task. Moving into a folder another open
  // task owns would silently create a second owner, so it is refused.
  const owner = findOpenTaskByDirectory(store.tasks.filter(task => task.id !== id), destination)
  if (owner) return failure('directory_in_use', 'Another open task already owns that folder')
  try {
    fs.mkdirSync(target, { recursive: true })
    if (fs.existsSync(destination)) return failure('target_exists', 'A folder with that name already exists')
    fs.renameSync(current.directory, destination)
  } catch (err) {
    log.warn(`Could not move task ${id}:`, err)
    return failure('move_failed', 'The task folder could not be moved')
  }

  const next = appendEvent({
    ...current,
    directory: destination,
  }, 'moved', `${current.directory} -> ${destination}`)

  replaceTask(store, next)
  if (!writeTaskStore(store)) {
    try { fs.renameSync(destination, current.directory) } catch { /* best effort */ }
    return failure('write_failed', 'The task could not be saved after moving')
  }
  writeTaskMirror(next)
  return { ok: true, task: taskView(next) }
}

interface LegacyScanFile {
  absolute: string
  name: string
  size: number
}

interface LegacyScan {
  files: LegacyScanFile[]
  skipped: number
  truncated: number
  bytes: number
}

/** ENOENT / ENOTDIR mean "gone"; anything else means "we were not allowed to look". */
function legacySourceState(directory: string): 'ok' | 'missing' | 'unreadable' {
  try {
    return fs.statSync(directory).isDirectory() ? 'ok' : 'missing'
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable'
  }
}

/**
 * Walk a folder without ever leaving it: hidden entries are skipped, symlinks
 * are never followed (they are counted as skipped, not recursed into), and both
 * caps are applied before a file is opened. Entries are sorted by name so a
 * retried import produces the same material order and the same stored names.
 */
function scanLegacyFolder(directory: string): LegacyScan {
  const files: LegacyScanFile[] = []
  let skipped = 0
  let truncated = 0
  let bytes = 0

  const walk = (dir: string, isRoot: boolean): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      // A nested folder we cannot read costs its contents, not the import; the
      // root failing means there is nothing to import at all.
      if (isRoot) throw err
      skipped += 1
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        skipped += 1
        continue
      }
      const absolute = path.join(dir, entry.name)
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(absolute)
      } catch {
        skipped += 1
        continue
      }
      if (stat.isSymbolicLink()) {
        skipped += 1
        continue
      }
      if (stat.isDirectory()) {
        walk(absolute, false)
        continue
      }
      if (!stat.isFile()) {
        skipped += 1
        continue
      }
      if (files.length >= MAX_LEGACY_IMPORT_FILES || bytes + stat.size > MAX_LEGACY_IMPORT_BYTES) {
        truncated += 1
        continue
      }
      files.push({ absolute, name: entry.name, size: stat.size })
      bytes += stat.size
    }
  }

  walk(directory, true)
  return { files, skipped, truncated, bytes }
}

function emptyInspection(status: LegacyFolderStatus): LegacyFolderInspection {
  return { status, files: 0, bytes: 0, skipped: 0, truncated: 0 }
}

export function inspectLegacyFolder(directory: unknown): LegacyFolderInspection {
  const raw = typeof directory === 'string' ? directory.trim() : ''
  if (!raw || !path.isAbsolute(raw)) return emptyInspection('missing')
  const source = path.resolve(raw)
  const state = legacySourceState(source)
  if (state !== 'ok') return emptyInspection(state)

  let scan: LegacyScan
  try {
    scan = scanLegacyFolder(source)
  } catch (err) {
    log.warn(`Could not read legacy folder ${source}:`, err)
    return emptyInspection('unreadable')
  }
  if (scan.files.length === 0) {
    return {
      status: scan.truncated > 0 ? 'too_large' : 'empty',
      files: 0,
      bytes: 0,
      skipped: scan.skipped,
      truncated: scan.truncated,
    }
  }
  return {
    status: 'ok',
    files: scan.files.length,
    bytes: scan.bytes,
    skipped: scan.skipped,
    truncated: scan.truncated,
  }
}

function normalizeSourcePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** A live task that already imported this exact folder, if there is one. */
function findImportedTask(source: string): {
  task: TaskRecord
  counts: LegacyImportCounts & { source: string }
} | null {
  const key = normalizeSourcePath(source)
  const tasks = readTaskStore().tasks.slice().sort((a, b) => b.updatedAt - a.updatedAt)
  for (const task of tasks) {
    // Archived work does not block a fresh import: the user may want the folder
    // back in the active task list.
    if (task.status === 'archived') continue
    for (const event of task.history) {
      if (event.kind !== 'imported_folder') continue
      const parsed = parseLegacyImportDetail(event.detail)
      if (parsed && normalizeSourcePath(parsed.source) === key) return { task, counts: parsed }
    }
  }
  return null
}

/**
 * Undo a half-made import: the copies this call wrote, the folder it created,
 * and the record `createTask` wrote. Best effort on a store that already
 * refused to write, but never leaves copied files behind a failed task.
 */
function discardImportedTask(record: TaskRecord, copiedRelPaths: readonly string[]): void {
  for (const relPath of copiedRelPaths) {
    try { fs.rmSync(path.join(record.directory, relPath), { force: true }) } catch { /* best effort */ }
  }
  try { fs.rmSync(record.directory, { recursive: true, force: true }) } catch { /* best effort */ }
  try {
    const store = readTaskStore()
    const tasks = store.tasks.filter(task => task.id !== record.id)
    if (tasks.length !== store.tasks.length) writeTaskStore({ tasks })
  } catch (err) {
    log.warn(`Could not remove the failed import ${record.id} from tasks.json:`, err)
  }
}

/**
 * Import a legacy department folder as a task.
 *
 * Copy, never move: the source is only ever read, so the user's folder keeps
 * every file, timestamp and attribute. The task is created first by the same
 * `createTask` every other path uses; the materials, department and history
 * rows are then committed in one store write. If that write fails, the copies
 * and the task are removed together — a task that silently asserts "these
 * files are here" when they are not is worse than a failed import.
 *
 * Idempotence: a live task whose history already names this exact source is
 * reopened, so repeated clicks cannot produce duplicate task folders.
 */
export function importLegacyFolder(input: LegacyFolderImportInput): LegacyFolderImportResult {
  const raw = nonEmptyString(input?.directory)
  if (!raw || !path.isAbsolute(raw)) return failure('invalid_directory', 'A legacy folder path is required')
  const source = path.resolve(raw)

  const departmentId = nonEmptyString(input?.departmentId)
  if (!departmentId) return failure('invalid_department', 'A department is required')
  if (departmentId.length > 200) return failure('invalid_department', 'Unknown department')

  const existing = findImportedTask(source)
  if (existing) {
    return {
      ok: true,
      task: taskView(existing.task),
      reused: true,
      filesCopied: existing.counts.files,
      filesSkipped: existing.counts.skipped,
      filesTruncated: existing.counts.truncated,
    }
  }

  const state = legacySourceState(source)
  if (state !== 'ok') {
    return failure(state, state === 'missing' ? 'That folder no longer exists' : 'That folder cannot be read')
  }

  let scan: LegacyScan
  try {
    scan = scanLegacyFolder(source)
  } catch (err) {
    log.warn(`Could not read legacy folder ${source}:`, err)
    return failure('unreadable', 'That folder cannot be read')
  }
  if (scan.files.length === 0) {
    return scan.truncated > 0
      ? failure('too_large', 'The folder is larger than an import can copy')
      : failure('empty', 'That folder has no files to import')
  }

  const title = (path.basename(source).trim() || 'Imported folder').slice(0, 200)
  const created = createTask({ title })
  if (!created.ok) return created

  const materialsDir = path.join(created.task.directory, 'materials')
  const usedNames = new Set<string>()
  const added: TaskMaterial[] = []
  const copiedRelPaths: string[] = []
  let skipped = scan.skipped

  for (const file of scan.files) {
    const storedName = uniqueFileName(file.name, usedNames)
    usedNames.add(storedName)
    const dest = path.join(materialsDir, storedName)
    try {
      fs.copyFileSync(file.absolute, dest)
      const stat = fs.statSync(dest)
      const material: TaskMaterial = {
        id: `mat-${randomUUID()}`,
        name: file.name,
        relPath: `materials/${storedName}`,
        size: stat.size,
        addedAt: Date.now(),
        source: 'import',
        originPath: file.absolute,
      }
      added.push(material)
      copiedRelPaths.push(material.relPath)
    } catch (err) {
      log.warn(`Could not copy ${file.absolute} into ${created.task.directory}:`, err)
      skipped += 1
      try { fs.rmSync(dest, { force: true }) } catch { /* best effort */ }
    }
  }

  if (added.length === 0) {
    discardImportedTask(created.task, copiedRelPaths)
    return failure('unreadable', 'No file in that folder could be copied')
  }

  const store = readTaskStore()
  const current = store.tasks.find(task => task.id === created.task.id)
  if (!current) {
    discardImportedTask(created.task, copiedRelPaths)
    return failure('write_failed', 'The task could not be saved')
  }

  let next: TaskRecord = {
    ...current,
    materials: added,
    departmentId,
    routedBy: 'user',
    routingReason: 'Imported from a legacy department folder',
  }
  next = appendEvent(next, 'routed', `${departmentId} | Imported from a legacy department folder`)
  next = appendEvent(next, 'imported_folder', legacyImportDetail(source, {
    files: added.length,
    skipped,
    truncated: scan.truncated,
  }))

  replaceTask(store, next)
  if (!writeTaskStore(store)) {
    discardImportedTask(current, copiedRelPaths)
    return failure('write_failed', 'The task could not be saved')
  }
  writeTaskMirror(next)

  log.info(`Imported ${added.length} file(s) from ${source} as task ${next.id}`)
  return {
    ok: true,
    task: taskView(next),
    reused: false,
    filesCopied: added.length,
    filesSkipped: skipped,
    filesTruncated: scan.truncated,
  }
}
