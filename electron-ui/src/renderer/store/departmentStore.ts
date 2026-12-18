// Department store — manages the company org tree: company → department → team.
//
// A department is a *processor*, not a folder: a named node that carries a
// handbook, a default persona and open seats, and that tasks are routed to.
// Work lives in a task's directory; a department only attributes it.
//
// `directory` survives as a read-only legacy field. Records created before the
// task migration still own a folder, and archive/search/brief keep resolving
// legacy conversations through it. Nothing new writes one, and no department
// flow creates or moves a folder.
//
// Storage (wave 53): the document — tree, active node and manual filings —
// lives in the main process (`userData/org-chart.json`, see
// src/main/org/org-store.ts) and is reached through `org:*` IPC. This module
// keeps the same synchronous surface every component already uses: the store
// state is plain memory, hydrated once at startup by `hydrateDepartmentStore()`
// (awaited in src/renderer/index.tsx before the first render) and every
// mutation writes the whole document through asynchronously. Writes are
// fire-and-forget; a save failure is logged and never blocks a user action.
//
// The localStorage keys remain readable for two reasons only: migration (a
// fresh main store imports a legacy tree once and leaves the copy in place, so
// a failed migration is recoverable) and environments with no preload bridge
// (the Node harnesses that bundle this store directly), where writes fall back
// to the old localStorage behaviour.
import { create } from 'zustand'
import { pickDeskPersona } from '../../main/org/desk-persona'
import { usePrefsStore } from './prefsStore'

export type OrgNodeKind = 'company' | 'department' | 'team'

/** The same text in both interface languages. */
export interface LocalizedText {
  en: string
  zh: string
}

/**
 * A pre-seeded but unstaffed post ("ghost position"). Applying a company
 * template writes these in; hiring one turns its `brief` into the new
 * employee's first message. Until then it costs nothing — no session, no model
 * call, no folder of its own.
 */
export interface Position {
  id: string
  title: string
  brief: string
  /**
   * The template's bilingual title/brief, kept only until the user edits that
   * field. `title`/`brief` stay the resolved copy for every consumer that does
   * not care about language.
   */
  presetTitle?: LocalizedText
  presetBrief?: LocalizedText
  color?: string
  /**
   * The persona this seat is hired as. Absent means "inherit": the hire flow
   * falls back to the department's default persona, then the active persona.
   * The id points into `prefs.personas` — personas stay one store, not copied
   * into every position (editing a persona should update every seat using it).
   */
  personaId?: string
}

export interface Department {
  id: string
  name: string
  /**
   * A template's bilingual name, kept only until the user renames the node.
   * `name` remains the resolved copy so exports and every consumer that never
   * looks at language keep working unchanged.
   */
  presetName?: LocalizedText
  /**
   * Legacy folder ownership. New departments have no folder; a persisted value
   * is kept exactly as written and read only by the old session join. It is
   * never created, changed or used as a working directory by this migration.
   */
  directory?: string
  color?: string     // Optional accent color for visual distinction
  createdAt: number
  /** Parent node. Absent = top level (which is where every legacy record sits). */
  parentId?: string
  /** Node role. Absent is read as 'department', so legacy payloads stay valid. */
  kind?: OrgNodeKind
  /** Ghost positions waiting to be filled. Absent/empty = none. */
  positions?: Position[]
  /**
   * Standing brief for the desk ("部门手册"): carried by every turn of a
   * conversation that belongs to this node, not just the first one. Absent or
   * blank = no handbook. See `lib/deptHandbook.ts` for the ceiling and for how
   * membership is resolved.
   */
  handbook?: string
  /** Persona new seats in this node inherit when the position names none. */
  defaultPersonaId?: string
  /** Project-type labels this desk specialises in. */
  expertise?: string[]
  /** Newest-first completion log written by the main process. */
  experience?: ExperienceEntry[]
  /** A short statement of what the desk is for. */
  charter?: string
}

/** One completion's reusable summary. Mirrors `OrgStoreExperienceEntry`. */
export interface ExperienceEntry {
  id: string
  taskId?: string
  taskTitle: string
  summary: string
  lessons?: string
  createdAt: number
}

/**
 * A conversation the user filed under an org node by hand.
 *
 * This is an assertion, not a directory join: it overrides the folder a session
 * ran in, moves nothing on disk, and changes nothing about where the
 * conversation runs. `deptName` is the node's name at filing time, kept so a
 * deleted node can still be named honestly instead of the filing silently
 * falling back to the folder.
 */
export interface SessionFiling {
  deptId: string
  deptName: string
  filedAt: number
}

/** Manual filings by session id. Absent = ownership comes from the folder. */
export type FilingMap = Record<string, SessionFiling>

interface DepartmentState {
  departments: Department[]
  activeDepartmentId: string | null
  addDepartment: (data: Omit<Department, 'id' | 'createdAt'>) => Department
  /** Removes the node and every descendant. Folders on disk are left alone. */
  removeDepartment: (id: string) => void
  updateDepartment: (id: string, updates: Partial<Pick<Department, 'name' | 'color' | 'positions' | 'handbook' | 'defaultPersonaId' | 'expertise' | 'experience' | 'charter'>>) => void
  /** Add a ghost position, generating its stable id. */
  addPosition: (deptId: string, position: Omit<Position, 'id'>) => Position | null
  /** Edit a ghost position in place; the id never changes. */
  updatePosition: (deptId: string, positionId: string, updates: Partial<Omit<Position, 'id'>>) => void
  /** Consume one ghost position — a single write, so hiring is atomic. */
  removePosition: (deptId: string, positionId: string) => void
  setActiveDepartmentId: (id: string | null) => void
  reorderDepartments: (depts: Department[]) => void
  /** Manual overrides of the folder join, by session id. */
  filings: FilingMap
  /**
   * File a conversation under a node by hand, overriding its folder. An empty
   * id is ignored rather than written: a filing with no target would be
   * indistinguishable from corruption.
   */
  setSessionFiling: (sessionId: string, deptId: string, deptName: string) => void
  /** Remove the manual override; ownership returns to the folder join. */
  clearSessionFiling: (sessionId: string) => void
}

const STORAGE_KEY = 'aipa:departments'
const ACTIVE_KEY = 'aipa:active-department'
const FILINGS_KEY = 'aipa:session-filings'
const ORG_DOCUMENT_VERSION = 2

/**
 * Normalize the stored filing map. Nothing here is trusted: a hand-edited or
 * half-written payload must not be able to invent a target node or make a
 * session look filed when it is not.
 */
export function parseFilings(raw: unknown): FilingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: FilingMap = {}
  for (const [sessionId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!sessionId) continue
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    if (typeof record.deptId !== 'string' || !record.deptId) continue
    if (typeof record.deptName !== 'string') continue
    out[sessionId] = {
      deptId: record.deptId,
      deptName: record.deptName,
      filedAt: typeof record.filedAt === 'number' && Number.isFinite(record.filedAt)
        ? record.filedAt
        : 0,
    }
  }
  return out
}

/**
 * Normalize a tree payload (from the main store, from a legacy localStorage
 * copy, or from a migration). This is the same validation the old synchronous
 * `loadDepartments()` applied at module load: every in-memory node gets a
 * `kind` and a parent that actually exists, so no view has to defend against a
 * half-old payload. A dangling `parentId` would otherwise hide a node's card
 * entirely.
 */
function normalizeDepartments(parsed: unknown): Department[] {
  if (!Array.isArray(parsed)) return []
  const nodes = parsed
    .filter((d): d is Department => !!d && typeof d === 'object' && typeof (d as { id?: unknown }).id === 'string' && !!(d as { id?: unknown }).id)
    .map(d => ({
      ...d,
      // A folder is optional now. Preserve a persisted string untouched (the
      // legacy join reads it); drop anything else rather than let a hand-edited
      // number reach `normalizePath` and throw during a render.
      ...(typeof d.directory === 'string' && d.directory ? {} : { directory: undefined }),
      kind: d.kind ?? 'department',
      // Positions gained `personaId` without changing the payload shape, so
      // there is nothing to migrate: an old position simply has no binding and
      // hires as the department default. The id is repaired here rather than
      // trusted, because an id-less position could not be edited or removed.
      positions: (Array.isArray(d.positions) ? d.positions : [])
        .filter(p => !!p && typeof p === 'object' && typeof p.title === 'string')
        .map((p, i) => ({
          ...p,
          id: typeof p.id === 'string' && p.id ? p.id : `pos-legacy-${d.id}-${i}`,
          brief: typeof p.brief === 'string' ? p.brief : '',
        })),
    }))
  const ids = new Set(nodes.map(d => d.id))
  return nodes.map(d => (d.parentId && ids.has(d.parentId) ? d : { ...d, parentId: undefined }))
}

/** The preload bridge, or undefined in a Node harness / a failed preload. */
function bridge(): Window['electronAPI'] | undefined {
  try {
    return typeof window !== 'undefined' ? window.electronAPI : undefined
  } catch {
    return undefined
  }
}

/** True when this environment can persist through the main-process store. */
function hasOrgBridge(): boolean {
  const api = bridge()
  return !!api?.orgLoad && !!api?.orgSave
}

/** Read the legacy localStorage document, or null when no key exists. */
function readLegacySnapshot(): { departments: Department[]; activeDepartmentId: string | null; filings: FilingMap } | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === null) return null
    let parsed: unknown = null
    try { parsed = JSON.parse(saved) } catch { /* corrupt legacy copy reads as empty */ }
    const filingsRaw = localStorage.getItem(FILINGS_KEY)
    let filings: unknown = {}
    try { filings = filingsRaw ? JSON.parse(filingsRaw) : {} } catch { /* corrupt filings read as none */ }
    return {
      departments: normalizeDepartments(parsed),
      activeDepartmentId: localStorage.getItem(ACTIVE_KEY),
      filings: parseFilings(filings),
    }
  } catch {
    return null
  }
}

/** The old localStorage write, used only when no IPC bridge exists. */
function saveLegacySnapshot(): void {
  const state = useDepartmentStore.getState()
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.departments)) } catch {}
  try {
    if (state.activeDepartmentId) localStorage.setItem(ACTIVE_KEY, state.activeDepartmentId)
    else localStorage.removeItem(ACTIVE_KEY)
  } catch {}
  try { localStorage.setItem(FILINGS_KEY, JSON.stringify(state.filings)) } catch {}
}

/**
 * The module's initial state. With a bridge it is empty and hydration fills it
 * before React's first render (`hydrateDepartmentStore`). Without one — the
 * Node harnesses — it keeps the old synchronous localStorage read so those
 * runs behave exactly as before.
 */
const initialSnapshot = (() => {
  if (hasOrgBridge()) return { departments: [] as Department[], activeDepartmentId: null as string | null, filings: {} as FilingMap }
  const legacy = readLegacySnapshot()
  return legacy ?? { departments: [], activeDepartmentId: null, filings: {} }
})()

/** Stable, local-only id — positions never sync with anything on disk. */
export function newPositionId(): string {
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

/** `id` plus every node reachable from it through `parentId`. */
export function descendantIds(depts: Department[], id: string): Set<string> {
  const doomed = new Set([id])
  // Repeat until a pass adds nothing — a child may appear before its parent in
  // the array, so one pass is not enough.
  let grew = true
  while (grew) {
    grew = false
    for (const d of depts) {
      if (!doomed.has(d.id) && d.parentId && doomed.has(d.parentId)) {
        doomed.add(d.id)
        grew = true
      }
    }
  }
  return doomed
}

export const useDepartmentStore = create<DepartmentState>((set, get) => ({
  departments: initialSnapshot.departments,
  activeDepartmentId: initialSnapshot.activeDepartmentId,
  filings: initialSnapshot.filings,

  addDepartment: (data) => {
    // A brand-new desk with no explicit agent gets a clear match from the
    // persona catalogue (the main store repeats this for non-renderer saves).
    // An explicit choice, a no-match name or a company container is unchanged.
    const personas = usePrefsStore.getState().prefs.personas ?? []
    const autoPersonaId = pickDeskPersona(data, personas)
    const dept: Department = {
      ...data,
      ...(autoPersonaId ? { defaultPersonaId: autoPersonaId } : {}),
      id: `dept-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
    }
    set((s) => ({ departments: [...s.departments, dept] }))
    persistDocument()
    return dept
  },

  removeDepartment: (id) => {
    set((s) => {
      // Filings pointing at the removed nodes are deliberately kept: they
      // resolve to "filed under a department that no longer exists", not back
      // to the folder. Deleting a department must not re-file its conversations
      // somewhere the user never chose.
      const doomed = descendantIds(s.departments, id)
      const updated = s.departments.filter((d) => !doomed.has(d.id))
      const newActive = s.activeDepartmentId && doomed.has(s.activeDepartmentId) ? null : s.activeDepartmentId
      return { departments: updated, activeDepartmentId: newActive }
    })
    persistDocument()
  },

  updateDepartment: (id, updates) => {
    set((s) => ({
      departments: s.departments.map((d) => {
        if (d.id !== id) return d
        const next = { ...d, ...updates }
        // The user's wording wins for good: once they rename a template node,
        // a later language switch must not overwrite it.
        if (updates.name !== undefined) delete next.presetName
        return next
      }),
    }))
    persistDocument()
  },

  addPosition: (deptId, position) => {
    if (!position.title.trim()) return null
    const created: Position = { ...position, title: position.title.trim(), id: newPositionId() }
    set((s) => ({
      departments: s.departments.map((d) => (
        d.id === deptId ? { ...d, positions: [...(d.positions ?? []), created] } : d
      )),
    }))
    persistDocument()
    return created
  },

  updatePosition: (deptId, positionId, updates) => {
    set((s) => ({
      departments: s.departments.map((d) => (
        d.id === deptId && d.positions?.length
          ? {
            ...d,
            positions: d.positions.map(p => {
              if (p.id !== positionId) return p
              const next = { ...p, ...updates }
              // Editing a field detaches just that field from the template, so
              // a language switch keeps the user's wording for it alone.
              if (updates.title !== undefined && updates.presetTitle === undefined) delete next.presetTitle
              if (updates.brief !== undefined && updates.presetBrief === undefined) delete next.presetBrief
              return next
            }),
          }
          : d
      )),
    }))
    persistDocument()
  },

  removePosition: (deptId, positionId) => {
    set((s) => ({
      departments: s.departments.map((d) => (
        d.id === deptId && d.positions?.length
          ? { ...d, positions: d.positions.filter(p => p.id !== positionId) }
          : d
      )),
    }))
    persistDocument()
  },

  setActiveDepartmentId: (id) => {
    set({ activeDepartmentId: id })
    const api = bridge()
    if (api?.orgSetActive) {
      // The narrow channel writes only this field; the tree stays untouched.
      // It shares the write chain so it cannot overtake an earlier tree save.
      enqueueWrite(() => api.orgSetActive(id).then((result) => {
        if (result && !result.ok) console.warn('[AIPA] org: the main process could not store the active department:', result.error)
        return result
      }))
      return
    }
    try {
      if (id) localStorage.setItem(ACTIVE_KEY, id)
      else localStorage.removeItem(ACTIVE_KEY)
    } catch {}
  },

  reorderDepartments: (depts) => {
    set({ departments: depts })
    persistDocument()
  },

  setSessionFiling: (sessionId, deptId, deptName) => {
    const id = sessionId.trim()
    if (!id || !deptId) return
    set((s) => ({
      filings: {
        ...s.filings,
        [id]: { deptId, deptName: deptName.trim(), filedAt: Date.now() },
      },
    }))
    persistDocument()
  },

  clearSessionFiling: (sessionId) => {
    if (!(sessionId in get().filings)) return
    const next = { ...get().filings }
    delete next[sessionId]
    set({ filings: next })
    persistDocument()
  },
}))

/** The whole document currently held in memory. */
function currentDocument(): { version: number; departments: unknown[]; activeDepartmentId: string | null; sessionFilings: unknown } {
  const state = useDepartmentStore.getState()
  return {
    version: ORG_DOCUMENT_VERSION,
    departments: state.departments,
    activeDepartmentId: state.activeDepartmentId,
    sessionFilings: state.filings,
  }
}

/**
 * Writes are chained rather than fired independently, so the order the user
 * acted is the order the whole documents reach main even if an invoke is slow.
 * There is deliberately no debounce: the tree is small, every mutation is a
 * deliberate user action, and main writes atomically (tmp + rename).
 */
let writeChain: Promise<unknown> = Promise.resolve()

function enqueueWrite(task: () => Promise<unknown>): void {
  writeChain = writeChain.then(task).catch((err) => {
    console.warn('[AIPA] org: could not save the org chart to the main process:', err)
  })
}

/**
 * Write the current document through. In a Node harness with no bridge this
 * keeps the old synchronous localStorage behaviour.
 */
function persistDocument(): void {
  const api = bridge()
  if (!api?.orgSave) {
    saveLegacySnapshot()
    return
  }
  const document = currentDocument()
  enqueueWrite(() => api.orgSave(document).then((result) => {
    if (result && !result.ok) console.warn('[AIPA] org: the main process refused to save the org chart:', result.error)
    return result
  }))
}

/** Apply a validated/candidate document to the synchronous in-memory state. */
function applyDocument(input: { departments?: unknown; activeDepartmentId?: unknown; sessionFilings?: unknown } | null | undefined): void {
  const departments = normalizeDepartments(input?.departments)
  const active = typeof input?.activeDepartmentId === 'string' && input.activeDepartmentId
    ? input.activeDepartmentId
    : null
  useDepartmentStore.setState({
    departments,
    activeDepartmentId: active,
    filings: parseFilings(input?.sessionFilings),
  })
}

let hydration: Promise<void> | null = null

/**
 * Load the org document once at startup (and import a legacy localStorage tree
 * exactly once on a fresh install).
 *
 * The store's public surface is synchronous; this is the one async step. Call
 * it before the first React render (src/renderer/index.tsx) so every render and
 * event handler sees the real tree, exactly as the old module-load localStorage
 * read did. It never rejects: an unavailable or failing bridge leaves the
 * store empty, which is the same shape as a fresh install.
 *
 * Migration rules: only when main has no store file at all (a fresh install),
 * only when localStorage actually holds org data, and the localStorage copy is
 * left in place so a failed migration is recoverable on the next launch. The
 * import is logged once through this one-shot call.
 */
export function hydrateDepartmentStore(): Promise<void> {
  if (hydration) return hydration
  hydration = (async () => {
    const api = bridge()
    if (!api?.orgLoad || !api?.orgSave) return // no bridge: initialSync already read localStorage

    try {
      const loaded = await api.orgLoad()
      if (loaded?.exists) {
        applyDocument(loaded.document)
        return
      }

      const legacy = readLegacySnapshot()
      const hasLegacyData = !!legacy && (
        legacy.departments.length > 0
        || !!legacy.activeDepartmentId
        || Object.keys(legacy.filings).length > 0
      )
      if (legacy && hasLegacyData) {
        applyDocument({
          departments: legacy.departments,
          activeDepartmentId: legacy.activeDepartmentId,
          sessionFilings: legacy.filings,
        })
        const result = await api.orgSave(currentDocument())
        if (result?.ok) {
          console.info(
            `[AIPA] org: imported the legacy localStorage tree (${legacy.departments.length} departments, ${Object.keys(legacy.filings).length} filings) into the main-process store; the localStorage copy is kept`,
          )
        } else {
          console.warn('[AIPA] org: legacy import did not reach the main store; the localStorage copy is kept for the next launch:', result?.error)
        }
        return
      }

      // Fresh install with no legacy copy: start empty.
      if (legacy) applyDocument(null)
    } catch (err) {
      console.warn('[AIPA] org: could not load the org chart from the main process:', err)
    }
  })()
  return hydration
}
