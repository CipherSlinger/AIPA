/**
 * The experience a department keeps after a task is finished.
 *
 * A task's completion is the moment the desk learned something. The summary is
 * deterministic and offline by default: it is built from the task's title,
 * brief, labels, the materials that travelled with it and the reason the engine
 * gave for finishing. No model call is needed, so a completion never waits on a
 * network round trip and the durable entry is reproducible from the record.
 *
 * One entry per task. A task that is reopened and finished again does not append
 * a duplicate: the first honest summary is kept. Repeating-task occurrences are
 * not "done" status transitions and are deliberately not logged as experience.
 */
import {
  readOrgStore,
  updateOrgStore,
  MAX_EXPERIENCE_ENTRIES,
  MAX_EXPERIENCE_LESSONS_CHARS,
  MAX_EXPERIENCE_SUMMARY_CHARS,
  MAX_EXPERIENCE_TITLE_CHARS,
  type OrgStoreExperienceEntry,
} from './org-store'

/** The task fields the summary may read; a structural subset of TaskRecord. */
export interface ExperienceTaskLike {
  id: string
  title: string
  brief?: string
  labels?: readonly string[]
  departmentId?: string | null
  materials?: ReadonlyArray<{ name?: string }>
  history?: ReadonlyArray<{ kind?: string; detail?: string }>
}

export const MAX_EXPERIENCE_CONTEXT_CHARS = 2000
export const MAX_EXPERIENCE_CONTEXT_ENTRIES = 8

/** The engine's reason for the latest `needs_you`/`done` transition, if any. */
export function completionNote(task: ExperienceTaskLike): string | undefined {
  const events = Array.isArray(task.history) ? task.history : []
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (!event || event.kind !== 'status_changed' || typeof event.detail !== 'string') continue
    const separator = event.detail.indexOf(' | ')
    if (separator === -1) continue
    const transition = event.detail.slice(0, separator)
    if (!transition.endsWith('-> done')) continue
    const note = event.detail.slice(separator + 3).trim()
    return note || undefined
  }
  return undefined
}

function clamp(text: string, max: number): string {
  return text.length > max ? text.slice(0, max).trimEnd() : text
}

/**
 * Build one durable entry. The summary answers "what was done" and the lessons
 * answer "what is worth reusing"; both are bounded at the store ceiling.
 */
export function buildExperienceEntry(
  task: ExperienceTaskLike,
  now: number,
): OrgStoreExperienceEntry {
  const title = clamp((task.title ?? '').trim() || task.id, MAX_EXPERIENCE_TITLE_CHARS)
  const parts: string[] = [`Completed “${title}”.`]
  const brief = typeof task.brief === 'string' ? task.brief.replace(/\s+/g, ' ').trim() : ''
  if (brief) parts.push(clamp(brief, 180))

  const names = (task.materials ?? [])
    .map(material => (typeof material?.name === 'string' ? material.name : ''))
    .filter(Boolean)
  if (names.length) {
    const shown = names.slice(0, 5).join(', ')
    parts.push(`Materials: ${shown}${names.length > 5 ? ` (+${names.length - 5} more)` : ''}.`)
  }

  const note = completionNote(task)
  if (note) parts.push(`Note: ${clamp(note, 160)}`)

  const labels = (task.labels ?? []).filter(label => typeof label === 'string' && label.trim())
  if (labels.length) parts.push(`Kinds: ${labels.slice(0, 4).join(', ')}.`)

  const summary = clamp(parts.join(' '), MAX_EXPERIENCE_SUMMARY_CHARS)

  let lessons = ''
  if (labels.length) {
    lessons = `Similar work tends to involve ${labels.slice(0, 4).join(', ')}; start from this task folder and its materials.`
  } else if (names.length) {
    lessons = 'Start from this task folder and its materials; they are the reusable part of this job.'
  } else if (note) {
    lessons = 'The completion note records the constraint that decided this job; reuse it when similar work appears.'
  }
  const boundedLessons = lessons ? clamp(lessons, MAX_EXPERIENCE_LESSONS_CHARS) : undefined

  return {
    id: `exp-${task.id}`,
    taskId: task.id,
    taskTitle: title,
    summary,
    ...(boundedLessons ? { lessons: boundedLessons } : {}),
    createdAt: now,
  }
}

/** True when the department already logged this task. */
function alreadyLogged(entries: ReadonlyArray<OrgStoreExperienceEntry> | undefined, taskId: string): boolean {
  return Array.isArray(entries) && entries.some(entry => entry.taskId === taskId)
}

/**
 * Append one entry to the task's department. Returns whether a write happened:
 * an unassigned task, a deleted department, a duplicate or a failed store write
 * are all honest "nothing new" answers and must never block the completion.
 */
export function captureTaskExperience(
  task: ExperienceTaskLike,
  now: number = Date.now(),
  file?: string | null,
): { ok: boolean; appended: boolean; departmentId?: string; entry?: OrgStoreExperienceEntry } {
  const departmentId = typeof task.departmentId === 'string' ? task.departmentId : ''
  if (!task || typeof task.id !== 'string' || !task.id || !departmentId) {
    return { ok: true, appended: false }
  }

  const entry = buildExperienceEntry(task, now)
  let appended = false
  let duplicate = false
  const result = updateOrgStore((document) => {
    const node = document.departments.find(item => item.id === departmentId)
    if (!node) return document
    // One entry per task across the whole tree, not only the current desk: a
    // task that was auto-refiled (material evidence) or re-routed manually
    // between two completions keeps its first honest summary instead of being
    // counted again under its new department.
    if (document.departments.some(item => alreadyLogged(item.experience, task.id))) {
      duplicate = true
      return document
    }
    const experience = [entry, ...(Array.isArray(node.experience) ? node.experience : [])]
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(0, MAX_EXPERIENCE_ENTRIES)
    document.departments = document.departments.map(item => (
      item.id === departmentId ? { ...item, experience } : item
    ))
    appended = true
    return document
  }, file)

  if (!result.ok) return { ok: false, appended: false, departmentId, entry }
  if (duplicate) return { ok: true, appended: false, departmentId, entry }
  return { ok: true, appended, departmentId, entry: appended ? entry : undefined }
}

/**
 * The newest-first experience text a handbook/context block carries.
 *
 * Bounded twice: at most `MAX_EXPERIENCE_CONTEXT_ENTRIES` entries and at most
 * `MAX_EXPERIENCE_CONTEXT_CHARS` characters. The cut is stated inside the block
 * so a model is never handed a silently halved log.
 */
export function buildExperienceContext(
  entries: ReadonlyArray<OrgStoreExperienceEntry> | undefined,
): { text: string; chars: number; sourceChars: number; truncated: boolean } {
  const usable = (Array.isArray(entries) ? entries : [])
    .filter(entry => entry && typeof entry.summary === 'string' && entry.summary.trim())
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .slice(0, MAX_EXPERIENCE_CONTEXT_ENTRIES)
  if (usable.length === 0) return { text: '', chars: 0, sourceChars: 0, truncated: false }

  const lines = usable.map(entry => {
    const title = entry.taskTitle.trim() || entry.taskId || 'task'
    const lessons = entry.lessons ? ` Lesson: ${entry.lessons}` : ''
    return `- ${title}: ${entry.summary}${lessons}`
  })
  const content = lines.join('\n')
  const sourceChars = content.length
  const truncated = sourceChars > MAX_EXPERIENCE_CONTEXT_CHARS
  const body = truncated ? content.slice(0, MAX_EXPERIENCE_CONTEXT_CHARS) : content
  const marker = truncated
    ? `\n[department experience cut here: showing the first ${body.length} of ${sourceChars} characters]`
    : ''
  return {
    text: `<department_experience>\n${body}${marker}\n</department_experience>`,
    chars: body.length,
    sourceChars,
    truncated,
  }
}

/** Read one department's log from the live store (used by tests and the panel). */
export function readDepartmentExperience(departmentId: string, file?: string | null): OrgStoreExperienceEntry[] {
  const node = readOrgStore(file).document.departments.find(item => item.id === departmentId)
  return Array.isArray(node?.experience) ? node!.experience! : []
}

/**
 * The completion signal the self-organising pass listens to.
 *
 * The task store must not import the organiser (the organiser reads and routes
 * tasks), so it publishes on this tiny registry instead. Registration happens
 * at startup; with no listener a completion only writes experience, which is
 * the correct headless behaviour.
 */
export type TaskCompletionListener = (task: ExperienceTaskLike) => void
const completionListeners = new Set<TaskCompletionListener>()

export function onTaskCompleted(listener: TaskCompletionListener): () => void {
  completionListeners.add(listener)
  return () => { completionListeners.delete(listener) }
}

export function notifyTaskCompleted(task: ExperienceTaskLike): void {
  for (const listener of [...completionListeners]) {
    try { listener(task) } catch { /* the organiser must not fail a completion */ }
  }
}
