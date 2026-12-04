/**
 * The department handbook block for one turn, plus the receipt that says what
 * was given.
 *
 * A department's handbook ("部门手册") is the standing rules of a desk. It used
 * to ride only in front of the *first* message of a conversation started from
 * that department's roster, which meant turn two — and every turn after a
 * resume — ran without the rules the user wrote. The block is now built at the
 * turn boundary and prepended to the prompt envelope, so it never enters the
 * user's own message and never appears in the transcript as something they
 * typed.
 *
 * Two constraints shape the resolution:
 *
 * 1. Membership is a lookup, never a guess. A conversation belongs to a node
 *    only when the user's own org tree says so: an explicit filing, the task
 *    that recorded it, the session row's recorded directory, or the desk the
 *    draft was started from. The working directory of the moment and the
 *    conversation title are not evidence — either can differ from where the
 *    conversation actually lives.
 * 2. Nothing is disclosed when nothing is known. No department, two
 *    departments (two nodes sharing one directory), or an unreadable tree all
 *    produce no block and no receipt. Silence is the honest answer to "we
 *    can't tell".
 */
import type { Department, ExperienceEntry, FilingMap } from '../store/departmentStore'

/**
 * How much handbook text one turn may carry.
 *
 * A handbook is a document, not a sentence, and the model also pays for the
 * conversation itself. Past this ceiling the block is cut and the cut is
 * stated *inside* the block — the model is never handed a silently halved
 * handbook. The receipt reports the real size too.
 */
export const DEPT_HANDBOOK_MAX_CHARS = 8000

/** What the conversation's department handbook contributed to one turn. */
export interface DeptHandbookReceipt {
  /** The org node the conversation belonged to when this turn was sent. */
  deptId: string
  /** The node's display name at send time. */
  deptName: string
  /** Characters of handbook content placed in the block (after the ceiling). */
  chars: number
  /** The handbook's real length, before the ceiling cut it. */
  sourceChars: number
  /** The block was cut at `DEPT_HANDBOOK_MAX_CHARS`. */
  truncated: boolean
  /**
   * The department defines a handbook, but it holds no non-whitespace text.
   * Recorded so the fact is not lost; the row deliberately renders nothing for
   * it — nothing was given.
   */
  empty?: boolean
  /**
   * The handbook value existed but could not be used. That is a fact about the
   * user's data, so the row may say so instead of letting it read as "this
   * department has no handbook".
   */
  unreadable?: string
  /** The exact block prepended, so the row can show it verbatim. */
  text?: string
}

export interface DeptHandbookTurn {
  /** The `<department_handbook>` block, `''` when this turn carries none. */
  text: string
  /** Null when there is nothing to disclose. */
  receipt: DeptHandbookReceipt | null
}

/** The three session fields the directory join may look at. */
export interface HandbookSessionRow {
  sessionId: string
  cwd?: string
  projectSlug?: string
}

export interface DeptMembershipQuery {
  /** The conversation being sent, as the store knows it right now. */
  sessionId?: string | null
  /**
   * The desk a brand-new conversation was started from. Consulted only while
   * the conversation has no real session id — see `resolveDepartmentMembership`.
   */
  draftDepartmentId?: string | null
  departments: ReadonlyArray<Department> | null | undefined
  /** Manual filings by session id: the user's explicit ownership assertion. */
  filings?: Readonly<FilingMap> | null
  /**
   * The active task's routed department. `undefined` = no task, so the old join
   * answers; `null` = a task that is routed nowhere, which must *not* fall back
   * to the folder the conversation happened to run in.
   */
  taskDepartmentId?: string | null
  sessions?: ReadonlyArray<HandbookSessionRow> | null
  homeDir?: string
}

export type DeptMembership =
  | { kind: 'found'; dept: Department }
  | { kind: 'none' }
  /** Two nodes own the same directory, so the join cannot name one. */
  | { kind: 'ambiguous' }
  /** The stored tree was not a readable list. */
  | { kind: 'unreadable' }

/** A session id that is only a row placeholder waiting for the first result. */
function isPlaceholderSessionId(id: string): boolean {
  return id.startsWith('pending-')
}

/**
 * Read the handbook field without trusting it.
 *
 * The store is the only writer, but localStorage payloads can be hand-edited
 * or half-written. A non-string value is reported as unreadable rather than
 * treated as an empty handbook: "we couldn't read it" and "there is nothing in
 * it" are different statements, and only the first invites the user to fix
 * something.
 */
function readHandbookField(dept: Department):
  | { kind: 'absent' }
  | { kind: 'empty' }
  | { kind: 'text'; value: string }
  | { kind: 'unreadable'; reason: string } {
  const value = (dept as { handbook?: unknown }).handbook
  if (value === undefined || value === null) return { kind: 'absent' }
  if (typeof value !== 'string') {
    return { kind: 'unreadable', reason: 'the stored handbook is not text' }
  }
  if (!value.trim()) return { kind: 'empty' }
  return { kind: 'text', value }
}

/**
 * The node's name in the interface language.
 *
 * Mirrors `deptDisplayName` in `deptUtils`; kept local because a `lib/` module
 * should not import a view helper. A hand-edited node without a string name
 * falls back to its id, so the receipt can always name the department.
 */
function handbookDeptName(dept: Department, locale: 'en' | 'zh-CN' | undefined): string {
  const fallback = typeof dept.name === 'string' ? dept.name : dept.id
  const preset = dept.presetName
  if (!preset) return fallback
  return (locale === 'zh-CN' ? preset.zh : preset.en) || fallback
}

interface DeptIndex {
  byId: Map<string, Department>
}

function indexDepartments(departments: ReadonlyArray<Department>): DeptIndex {
  const byId = new Map<string, Department>()
  for (const dept of departments) {
    if (!dept || typeof dept.id !== 'string' || !dept.id) continue
    byId.set(dept.id, dept)
  }
  return { byId }
}

/**
 * Which org node the conversation being sent belongs to.
 *
 * Precedence, each step deliberately refusing to fall through to a weaker
 * signal once it has an answer:
 *
 *   filing → live node     the user said so; wins over the task
 *   filing → dead node     filed nowhere live — never re-filed by a folder
 *   task → routed dept     the task is the work; its department owns the rules
 *   task → unassigned      routed nowhere live — never re-filed by a folder
 *   draft desk id          a brand-new conversation with no session row yet
 *   nothing                silence
 *
 * A folder path is never evidence. A conversation that ran in a directory once
 * thought to belong to a department is not that department's work; a task or a
 * filing is the only claim the tree accepts.
 */
export function resolveDepartmentMembership(input: DeptMembershipQuery): DeptMembership {
  const departments = input.departments
  // A missing array is a tree that was not read; an empty one is a user with no
  // departments. The first is unknown, the second is "no department".
  if (!Array.isArray(departments)) return { kind: 'unreadable' }

  const index = indexDepartments(departments)
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
  const realSessionId = sessionId && !isPlaceholderSessionId(sessionId) ? sessionId : ''

  if (realSessionId) {
    const filing = input.filings?.[realSessionId]
    if (filing && typeof filing.deptId === 'string' && filing.deptId) {
      const dept = index.byId.get(filing.deptId)
      // A filing that outlived its node stays "filed nowhere live". Falling
      // back to a task or folder here would re-file the conversation under a
      // node the user never chose.
      return dept ? { kind: 'found', dept } : { kind: 'none' }
    }

    // A task owns its conversations. `undefined` means this send has no task;
    // `null` means a task exists but is routed nowhere, and no fallback may
    // become its department.
    if (input.taskDepartmentId !== undefined) {
      if (input.taskDepartmentId === null) return { kind: 'none' }
      const dept = index.byId.get(input.taskDepartmentId)
      return dept ? { kind: 'found', dept } : { kind: 'none' }
    }
  }

  // The draft's desk id is an assertion made by the department view at the
  // moment the conversation was started there, not a directory guess. It only
  // answers while the conversation has no real session id, and it must still
  // name a live node.
  const draftId = typeof input.draftDepartmentId === 'string' ? input.draftDepartmentId : ''
  if (draftId) {
    const dept = index.byId.get(draftId)
    if (dept) return { kind: 'found', dept }
  }

  return { kind: 'none' }
}

/**
 * Wrap handbook text in the block the model reads.
 *
 * The wrapper matches the one the old first-message path used, so a turn now
 * carries exactly what it used to carry — just on every turn. Truncation is
 * stated inside the block: the model must be able to tell that the rules it
 * was handed are incomplete.
 */
export function buildDeptHandbookBlock(raw: string): {
  text: string
  chars: number
  sourceChars: number
  truncated: boolean
} {
  const content = raw.trim()
  const sourceChars = content.length
  const truncated = sourceChars > DEPT_HANDBOOK_MAX_CHARS
  const body = truncated ? content.slice(0, DEPT_HANDBOOK_MAX_CHARS) : content
  const marker = truncated
    ? `\n\n[department handbook cut here: showing the first ${body.length} of ${sourceChars} characters]`
    : ''
  return {
    text: `<department_handbook>\n${body}${marker}\n</department_handbook>`,
    chars: body.length,
    sourceChars,
    truncated,
  }
}

/** How much of a desk's completion log one turn may carry. */
export const DEPT_EXPERIENCE_MAX_CHARS = 2000
export const DEPT_EXPERIENCE_MAX_ENTRIES = 8

/**
 * Wrap the newest-first experience rows in their own block. Matches the
 * main-side `buildDeptExperienceBlock` so a chat turn and an unattended run
 * carry the same lessons at the same ceiling.
 */
export function buildDeptExperienceBlock(
  entries: readonly ExperienceEntry[] | undefined,
  maxChars: number = DEPT_EXPERIENCE_MAX_CHARS,
): { text: string; chars: number; sourceChars: number; truncated: boolean } {
  const usable = (Array.isArray(entries) ? entries : [])
    .filter(entry => entry && typeof entry.summary === 'string' && entry.summary.trim())
    .slice()
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, DEPT_EXPERIENCE_MAX_ENTRIES)
  if (usable.length === 0 || maxChars <= 0) {
    return { text: '', chars: 0, sourceChars: 0, truncated: false }
  }
  const lines = usable.map(entry => {
    const title = entry.taskTitle?.trim() || entry.taskId || 'task'
    const lesson = entry.lessons ? ` Lesson: ${entry.lessons}` : ''
    return `- ${title}: ${entry.summary}${lesson}`
  })
  const content = lines.join('\n')
  const sourceChars = content.length
  const cut = Math.min(maxChars, DEPT_EXPERIENCE_MAX_CHARS)
  const truncated = sourceChars > cut
  const body = truncated ? content.slice(0, cut) : content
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

/**
 * Resolve the conversation's department and build this turn's block.
 *
 * Never throws: a broken store entry degrades to a receipt the row can explain,
 * and a missing membership degrades to silence. The caller sends the turn
 * either way — the handbook is context, never a precondition.
 *
 * Handbook and experience share the 8000-character envelope; experience may
 * fill the remainder when the handbook is empty.
 */
export function buildDeptHandbookTurn(
  input: DeptMembershipQuery & { locale?: 'en' | 'zh-CN' },
): DeptHandbookTurn {
  const membership = resolveDepartmentMembership(input)
  if (membership.kind !== 'found') return { text: '', receipt: null }

  const dept = membership.dept
  const field = readHandbookField(dept)
  const experience = Array.isArray(dept.experience) ? dept.experience : []
  if (field.kind === 'absent' && experience.length === 0) return { text: '', receipt: null }

  const base = {
    deptId: dept.id,
    deptName: handbookDeptName(dept, input.locale),
    chars: 0,
    sourceChars: 0,
    truncated: false,
  }

  if (field.kind === 'unreadable' && experience.length === 0) {
    return { text: '', receipt: { ...base, unreadable: field.reason } }
  }

  const handbookBlock = field.kind === 'text'
    ? buildDeptHandbookBlock(field.value)
    : { text: '', chars: 0, sourceChars: 0, truncated: false }
  const remaining = DEPT_HANDBOOK_MAX_CHARS - handbookBlock.chars
  const experienceBlock = buildDeptExperienceBlock(experience, remaining)
  const text = [handbookBlock.text, experienceBlock.text].filter(Boolean).join('\n\n')
  const chars = handbookBlock.chars + experienceBlock.chars
  const sourceChars = handbookBlock.sourceChars + experienceBlock.sourceChars

  if (chars === 0) {
    // Recorded, not rendered: the record says why this turn carried nothing,
    // while the row stays silent because nothing was given.
    return { text: '', receipt: { ...base, empty: true } }
  }

  return {
    text,
    receipt: {
      ...base,
      chars,
      sourceChars,
      truncated: handbookBlock.truncated || experienceBlock.truncated,
      text,
    },
  }
}
