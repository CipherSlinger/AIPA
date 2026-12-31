/**
 * clawd-integration.ts — AIPA adapter for the embedded Clawd desktop pet.
 *
 * Instead of spawning a separate Electron process and communicating via HTTP,
 * clawd runs inside AIPA's main process.  This module bridges the gap between
 * AIPA's preference system and the clawd factory's public API.
 */

import { BrowserWindow, app, MenuItemConstructorOptions } from 'electron'
import * as path from 'path'
import { getPref, setPref } from './config/config-manager'
import {
  clearClawdNotices,
  listClawdNotices,
  markClawdNoticesSpoken,
  onClawdNoticesChanged,
  recordClawdNotice,
  type ClawdNoticeRecord,
} from './clawd-notifications'
import {
  refreshClawdNoticeLamp,
  startClawdNoticeLamp,
  stopClawdNoticeLamp,
} from './clawd-notice-lamp'
import {
  refreshClawdTaskBadge,
  startClawdTaskBadge,
  stopClawdTaskBadge,
} from './clawd-task-badge'
import {
  refreshClawdMorningBrief,
  startClawdMorningBrief,
  stopClawdMorningBrief,
} from './clawd-morning-brief'
import { createLogger } from './utils/logger'
import { isValidSessionId } from './utils/validate'
import { noteActiveSession } from './active-session'
import { getTask, type TaskView } from './tasks/task-store'
import { resolveTaskAgentForTask } from './org/task-agent-runtime'
import { loadLocale } from './automation/workflow-plan'
import { currentUiLocale } from './turns/turn-context'
import type { PetActivity } from './pet-activity'

// One switch for where the four panels live. See the module for the rollback.
const { PANELS_IN_MENU } = require('./clawd/src/panels-in-menu') as {
  PANELS_IN_MENU: boolean
}

/**
 * The panels the pet can host. The first seven were the menu's original slots;
 * the rest are the standalone surface windows the same manager opens (the same
 * ids as `pet-surface.js`'s SURFACE_IDS plus the terminal, which has its own
 * window manager). Keeping one union means every route below names a surface
 * the factory can actually open instead of inventing a second registry.
 */
export type ClawdPetMenuPanel =
  | 'brief'
  | 'notices'
  | 'review'
  | 'capture'
  | 'tasks'
  | 'history'
  | 'chat'
  | 'settings'
  | 'runs'
  | 'memory'
  | 'notes'
  | 'library'
  | 'plugins'
  | 'archive'
  | 'skills'
  | 'org'
  | 'terminal'

/**
 * A per-open instruction for the hosting panel. It travels only in the payload
 * of the menu open that carries it, so it is one-shot by construction: a later
 * right-click, chord or panel reopen builds a payload without it.
 *
 * `fresh` means "start a new conversation in the chat panel" — the same local
 * state its own 新会话 control sets, not a second new-session mechanism.
 */
export interface ClawdPetMenuDirective {
  fresh?: boolean
  /**
   * Open the Library surface on this tab. Notes lives there now (the Plugin
   * Center dropped its Built-in group), so a route that means "show the
   * notes" says `{ tab: 'notes' }` instead of naming a second surface.
   * Bounded in `sanitizePetMenuDirective`.
   */
  tab?: string
  /**
   * Reveal this task's row in the Tasks surface, or — with `fresh` on the chat
   * surface — name the task the conversation is starting for: the send runs
   * through the department agent and links the resulting session to it. A
   * missing id opens the list with a quiet inline note instead. The id is an
   * opaque store key, never a path (`sanitizePetMenuDirective`).
   */
  taskId?: string
  /**
   * The working directory a fresh conversation must run in. `openClawdStartTaskRoute`
   * fills it from the task record; the pet-chat send handler still runs the
   * allowed-roots gate before the engine sees it.
   */
  cwd?: string
  /**
   * The text placed in the composer for a fresh conversation. It is never sent:
   * the user presses Enter. Bounded by `sanitizePetMenuDirective`.
   */
  prefill?: string
  /**
   * Reveal this conversation on an already-open chat surface: the panel loads
   * that session's history in place instead of keeping a stale draft or the
   * previous conversation on screen. `openClawdSessionRoute` fills it after
   * validating the id shape (`sanitizePetMenuDirective` re-checks it).
   */
  openSessionId?: string
}

// Type declarations for global properties shared with clawd-factory.js
declare global {
  var __aipaIsQuitting: boolean | undefined
  var __clawdOnQuitHooks: Array<() => void> | undefined
}

/**
 * The bubble's vocabulary. `approval`/`clarification` are actionable and come
 * from the attention queue; `system`/`info`/`success`/`warning`/`error`/`quest`
 * are the transient notices and the newer attention kinds. The bubble only
 * uses this to choose an accent, an icon and an eyebrow label — it never
 * decides whether an action is required.
 */
export type ClawdBubbleKind =
  | 'system'
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'quest'
  | 'approval'
  | 'clarification'
  /** A calm due-day reminder: not a failure, not an approval. */
  | 'due'
  /** The once-a-week summary of the week that just ended. */
  | 'review'

export type ClawdBubbleTheme = 'sao' | 'clawd'

export interface ClawdBubbleMetaRow {
  label: string
  value: string
  /**
   * Full text for a row that may be ellipsised (a task title, never a field
   * name). Exposed as the row's native tooltip.
   */
  title?: string
  /**
   * The task this row names, when clicking it should open that task. Only a
   * task row carries one, and only a `due` row is drawn as a control; the
   * count line and the diagnostics rows stay inert.
   */
  id?: string
  /**
   * How the row is drawn. The default is the HUD's field/value line. `due`
   * puts a task title on the left and its short due state on the right, still
   * in the meta's quiet type; `more` is a full-width quiet count ("+2 more").
   */
  variant?: 'row' | 'due' | 'more'
}

export interface ClawdBubbleProgress {
  value: number
  max?: number
  label?: string
  /**
   * The bar means "still working", not "this fraction done". Percentage text is
   * suppressed, because a live activity strip mid-tool would otherwise read
   * "100%" and look finished.
   */
  indeterminate?: boolean
}

export interface ClawdBubbleAction {
  id: string
  label: string
  variant?: string
  /** Optional tooltip, e.g. the keyboard shortcut the action mirrors. */
  hint?: string
}

/**
 * Payload for a background attention bubble. `lang` is the pet UI language,
 * `clickAction` is the action id resolved when the user clicks the card, and
 * `pill` is a short label for the coloured badge.
 *
 * The fields after `actions` are the HUD additions from the SAO-inspired wave.
 * They are all optional: a payload that omits them renders exactly the card
 * it always did, which is what the updater bubble and older callers do.
 */
export interface ClawdAttentionBubblePayload {
  title: string
  message: string
  pill: string
  mode: 'attention' | 'done' | 'error' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date'
  lang: string
  /** Action id resolved when the card (or the pet) is clicked. */
  clickAction: string
  /** Optional explicit buttons; the whole card is clickable regardless. */
  actions?: ClawdBubbleAction[]
  /** Accent/icon/eyebrow vocabulary. Absent = the original plain card. */
  kind?: ClawdBubbleKind
  /** Overrides the kind-derived eyebrow ("SYSTEM", "ALERT", …). */
  eyebrow?: string
  /** Small label/value rows under the body (session id, job, elapsed time). */
  meta?: ClawdBubbleMetaRow[]
  progress?: ClawdBubbleProgress
  /** Display-only countdown; the main process owns the actual dismissal. */
  countdownMs?: number
  /** Position in the attention queue, shown as "1/3" when there are more. */
  queue?: { index: number; total: number }
  /** `sao` opts into the HUD skin; anything else keeps the plain card. */
  theme?: ClawdBubbleTheme
  /** Synthesized cue; silence when audio is unavailable or muted. */
  sound?: 'system' | 'notify' | 'success' | 'warning' | 'error' | 'none'
  /** Set false to render the message at once (actionable cards do this). */
  typed?: boolean
  /**
   * Stable identity for a card that is updated in place (the live activity
   * strip). A second card with the same key replaces the first's content in
   * the same window instead of opening another one.
   */
  key?: string
  /**
   * The conversation this notice belongs to. Recorded with the notice so the
   * log's "Open" row can focus that session later — the quick command reply is
   * the first notice whose only useful target is a brand-new conversation.
   */
  sessionId?: string
}

// Clawd factory return type (CommonJS module, no TS declarations)
interface ClawdInstance {
  notifyState: (state: string, sessionId: string) => void
  isRunning: () => boolean
  getState: () => unknown
  getSessions: () => Map<string, unknown>
  getWindows: () => { win: BrowserWindow | null; hitWin: BrowserWindow | null }
  toggleVisibility: () => void
  isPetHidden: () => boolean
  isDoNotDisturb: () => boolean
  toggleDoNotDisturb: () => void
  getSize: () => string
  setSize: (s: string) => void
  getBubbleFollow: () => boolean
  setBubbleFollow: (v: boolean) => void
  getSoundMuted: () => boolean
  setSoundMuted: (v: boolean) => void
  /** Open the merged Settings window, optionally on one page. */
  openSettings: (tab?: string) => boolean
  resetPosition: () => void
  showAttentionBubble: (payload: ClawdAttentionBubblePayload) => Promise<string | null>
  hideAttentionBubble: () => void
  isAttentionBubbleVisible: () => boolean
  /** Whether the card on screen still needs an answer (never replace it). */
  isAttentionActionable: () => boolean
  getLanguage: () => string
  getBubblesHidden: () => boolean
  setBubblesHidden: (v: boolean) => void
  setLanguage: (lang: string) => void
  setBubbleTheme: (theme: string) => void
  /** AIPA's theme id (`light` | `vscode` | `system`), resolved per ring open. */
  setAppTheme: (theme: string) => void
  /** Count of tasks waiting on the user; 0 hides the badge. */
  setNeedsYouBadge: (count: number) => void
  /** Unread notices in the pet's log; the lamp is hidden at 0. */
  setNoticeLamp: (count: number) => void
  /** Local day the morning brief was last shown, stored in the pet's prefs. */
  getMorningBriefDate: () => string
  setMorningBriefDate: (day: string) => void
  /** Open the ring, optionally with one hosted panel already selected. */
  openPetMenu: (panel?: ClawdPetMenuPanel, directive?: ClawdPetMenuDirective) => boolean
  /** Build the plugin window manager without opening a page (widget host). */
  ensurePluginSurface?: () => boolean
  closePetMenu: () => void
  isPetMenuOpen: () => boolean
  /** Open the one-line task capture bar; false when the pet is not up. */
  openTaskCapture: () => boolean
  /** Rollback primitive: the standalone bar, ignoring the hosting flag. */
  openTaskCaptureStandalone: () => boolean
  /** Open the ASK bar with an in-memory screenshot attached. */
  openQuickAskWithAttachment: (attachment: ClawdQuickAskAttachment) => boolean
}

/** The in-memory screenshot shape `screen-ask.ts` hands to the quick-ask bar. */
export interface ClawdQuickAskAttachment {
  dataUrl: string
  mime?: string
  width?: number
  height?: number
  bytes?: number
}

const log = createLogger('clawd-integration')

// The pet's own string table, so a preview says the same thing the live
// bubbles do in the pet's language.
const { createTranslator } = require('./clawd/src/i18n') as {
  createTranslator: (getLang: () => string) => (key: string) => string
}
const petT = createTranslator(() => getClawdLanguage())

let clawdInstance: ClawdInstance | null = null
let clawdInitError: string | null = null
let mainWindowRef: BrowserWindow | null = null
/** Removes the notice-store listener that keeps the lamp in step. */
let unsubscribeNoticeLamp: (() => void) | null = null

/**
 * Called when the user clicks the pet or its attention bubble. The attention
 * module sets this; kept here (rather than as a factory argument per call) so
 * the factory can be created before the attention module exists.
 */
let attentionActivateHandler: (() => void) | null = null

/** Register the handler that runs when the pet is clicked while attention is up. */
export function setClawdAttentionActivateHandler(fn: (() => void) | null): void {
  attentionActivateHandler = fn
}

// ── Radial pet menu callbacks ──────────────────────────

/**
 * Read the activity reducer without a static import. `pet-activity` imports
 * this module for its draw step, so a top-level import here would close a
 * cycle at load time. By the moment a petal is clicked both modules exist.
 */
function petActivitySnapshot(): { phase: string; owner: string | null } | null {
  try {
    const mod = require('./pet-activity') as {
      getPetActivity: () => PetActivity
      getPetActivityOwner: () => string | null
    }
    return { phase: mod.getPetActivity().phase, owner: mod.getPetActivityOwner() }
  } catch {
    return null
  }
}

/**
 * Abort the turn the pet is currently showing. Shared by the radial menu's
 * Stop petal and the activity strip's Stop button, so the two can never
 * disagree about what "stop this turn" means.
 */
function stopActivityTurn(): boolean {
  const activity = petActivitySnapshot()
  if (!activity || activity.phase === 'idle' || !activity.owner) return false
  try {
    const { abortCliTurn } = require('./ipc/register/cli/register-cli-handlers') as {
      abortCliTurn: (sessionId: string) => boolean
    }
    return abortCliTurn(activity.owner) === true
  } catch (err) {
    log.warn('stopActivityTurn failed:', String(err))
    return false
  }
}

/**
 * Where the pet is on screen, in screen coordinates. The notice log opens
 * beside it, so the window a click summons never covers the thing that was
 * clicked. Undefined while the pet is hidden or gone — the caller then falls
 * back to its own default position.
 */
function petRect(): { x: number; y: number; width: number; height: number } | undefined {
  try {
    const { win, hitWin } = clawdInstance?.getWindows() ?? { win: null, hitWin: null }
    // The hit window is the sprite, not the transparent stage around it: a
    // panel anchored to the stage would float a sprite-width away from the pet.
    const target = hitWin && !hitWin.isDestroyed() ? hitWin : win
    if (!target || target.isDestroyed()) return undefined
    return target.getBounds()
  } catch {
    return undefined
  }
}

/**
 * The pet's screen rectangle, for surfaces opened from a tray click that have
 * no anchor of their own (the week review). Undefined while the pet is hidden
 * or gone; the caller then falls back to its own default position.
 */
export function getClawdPetRect():
  | { x: number; y: number; width: number; height: number }
  | undefined {
  return petRect()
}

/**
 * The pet's stage window, for a page-level window that has to hand focus back
 * to the thing that owns the desktop when its own opener is gone. The hit
 * window is deliberately not used: it is the sprite's input surface, not the
 * window a user would think of as the pet.
 */
export function getClawdWindow(): BrowserWindow | null {
  try {
    const { win } = clawdInstance?.getWindows() ?? { win: null, hitWin: null }
    return win && !win.isDestroyed() ? win : null
  } catch {
    return null
  }
}

/**
 * Open the pet menu with one panel hosted. This is the single door every
 * non-menu entry point (a chord, a tray row, an attention card, a Settings
 * button, and the four routes that used to summon AIPA itself) uses while
 * `PANELS_IN_MENU` is on, so the routing table lives in one place instead of
 * each caller reaching for a standalone opener.
 *
 * An already open menu switches its slot rather than opening a second window;
 * the factory's `openPetMenu(panel, directive)` owns that behaviour. Returns
 * false when hosting is off, the pet is hidden, or the pet is not up. Callers
 * of the pet's own routes treat false as "do nothing", never as "open the main
 * window" — that fallback is exactly what AG removes.
 */
export function openClawdPetMenuPanel(
  panel: ClawdPetMenuPanel,
  directive?: ClawdPetMenuDirective,
): boolean {
  if (!PANELS_IN_MENU) return false
  if (!clawdInstance) return false
  // The ring is anchored to the sprite. With the pet hidden there is no anchor
  // and no surface to open beside; a route must not summon the main window to
  // compensate.
  if (isClawdPetHidden()) {
    log.warn(`openClawdPetMenuPanel(${panel}) ignored: the pet is hidden`)
    return false
  }
  try {
    return clawdInstance.openPetMenu(panel, directive) === true
  } catch (err) {
    log.warn(`openClawdPetMenuPanel(${panel}) failed:`, String(err))
    return false
  }
}

/**
 * The pet's own routing table for panels that used to hand off to the main
 * window. A failed open is a visible no-op with a log, never a fallback to the
 * window these routes exist to avoid.
 */
function openPetSurfaceRoute(
  panel: ClawdPetMenuPanel,
  directive?: ClawdPetMenuDirective,
): boolean {
  const opened = openClawdPetMenuPanel(panel, directive)
  if (!opened) log.warn(`petMenu: the ${panel} panel route could not open the menu`)
  return opened
}

/**
 * Open the pet's chat surface on one conversation. Every session-shaped click
 * (a notice row, a tray announcement, a quick-command reply, a saved task's
 * session) ends here instead of summoning the AIPA window.
 *
 * Order matters: open first, then move the active pointer. The panel reads the
 * pointer on mount, so setting it right after the open is still ahead of its
 * history request; and a hidden pet or absent surface stays a no-op instead of
 * silently switching what the next open will show.
 */
export function openClawdSessionRoute(sessionId: unknown): boolean {
  // The id arrives from a renderer, a notice store or a task record, so it is
  // held to the same shape the session store accepts before it travels on.
  if (!isValidSessionId(sessionId) || sessionId.length > 300) {
    log.warn('openClawdSessionRoute ignored: not a session id')
    return false
  }
  // Carry the id as a one-shot directive so a surface that is already open
  // loads this conversation in place. A first open still uses `noteActiveSession`
  // below (and the panel also honours the directive on mount).
  const directive: ClawdPetMenuDirective = { openSessionId: sessionId }
  if (!openPetSurfaceRoute('chat', directive)) return false
  noteActiveSession(sessionId)
  return true
}

/** The task store's own id alphabet (`task-<uuid>`), never a path. */
const TASK_ROUTE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Open the pet's Tasks surface, optionally revealing one task's row.
 *
 * `taskId` travels as the surface's one-shot directive; the panel selects,
 * scrolls to and focuses that row after its first read. A task that is not in
 * the store is not an error the caller must pre-check: the panel shows the list
 * with a quiet inline note, so the click still lands somewhere honest. An id
 * with the wrong shape is refused before it reaches the sandboxed page.
 */
export function openClawdTasksRoute(taskId?: unknown): boolean {
  let directive: ClawdPetMenuDirective | undefined
  if (typeof taskId === 'string' && taskId) {
    if (!TASK_ROUTE_ID_RE.test(taskId)) {
      log.warn('petMenu: tasks reveal ignored: not a task id')
    } else {
      directive = { taskId }
    }
  }
  return openPetSurfaceRoute('tasks', directive)
}

// ── Task dispatch from the pet ──────────────────────────────────────────────
// The renderer's `buildTaskBrief` (`src/renderer/lib/taskDispatch.ts`) is the
// one brief the user sees in a dispatched task tab. The pet runs on main, so it
// reproduces that text from the same locale keys rather than inventing a second
// wording. Nothing here sends: the composer is filled and the user presses
// Enter in the chat surface.

/** English fallback for a build whose locale files are unavailable. */
const TASK_BRIEF_FALLBACK_EN: Record<string, string> = {
  'tasks.briefHeading': 'Task: {{title}}',
  'tasks.briefDepartment': 'Department: {{name}}',
  'tasks.briefAgent': 'Agent: {{name}}',
  'tasks.briefFiledBecause': 'Filed because: {{reason}}',
  'tasks.briefFolder': "Work inside this task's folder — this conversation's working directory:\n{{directory}}",
  'tasks.briefMaterialsHeading': 'Materials in this task (copies inside materials/):',
  'tasks.briefMaterialsNone': 'This task has no materials yet. Do not assume any file exists in materials/.',
  'tasks.briefMaterialRow': '- {{path}} (imported as {{name}})',
  'tasks.briefDue': 'Due: {{date}}',
  'tasks.briefInstruction': 'Keep every file you create inside the task folder. Put deliverables in output/ and notes in notes/. Ask me before changing anything outside it.',
  'tasks.briefFollowup': "This is a follow-up conversation on the same task. The earlier conversations remain in the task's history.",
}

function briefString(locale: 'en' | 'zh-CN', key: string, params?: Record<string, string>): string {
  let raw = ''
  try {
    const translated = loadLocale(locale)[key]
    if (typeof translated === 'string' && translated) raw = translated
  } catch { /* locale files unavailable */ }
  if (!raw && locale !== 'en') {
    try {
      const english = loadLocale('en')[key]
      if (typeof english === 'string' && english) raw = english
    } catch { /* keep the built-in fallback */ }
  }
  if (!raw) raw = TASK_BRIEF_FALLBACK_EN[key] || ''
  return raw.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    params && params[name] !== undefined ? params[name] : match)
}

/** `formatDueDate` in `taskUi.ts`: a local day, not a UTC instant. */
function briefDueDate(dueOn: string, locale: 'en' | 'zh-CN'): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueOn)
  if (!match) return dueOn
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return dueOn
  }
  try {
    return new Date(year, month - 1, day).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  } catch {
    return dueOn
  }
}

/** The desk and acting agent a task carries into its visible brief. */
function taskBriefAgent(task: TaskView, locale: 'en' | 'zh-CN'): { departmentName?: string; agentName?: string } {
  if (!task.departmentId) return {}
  const agent = resolveTaskAgentForTask(task, { locale })
  return {
    ...(agent.department?.name ? { departmentName: agent.department.name } : {}),
    ...(agent.persona?.name ? { agentName: agent.persona.name } : {}),
  }
}

/** The exact brief `dispatchTask` would put in the composer for this task. */
export function buildClawdTaskBrief(task: TaskView): string {
  let locale: 'en' | 'zh-CN' = 'en'
  try {
    locale = currentUiLocale()
  } catch { /* app not ready: English fallback */ }
  const purpose = task.sessions.length > 0 ? 'followup' : 'dispatch'
  const line = (key: string, params?: Record<string, string>) => briefString(locale, key, params)
  const lines: string[] = [
    line('tasks.briefHeading', { title: task.title }),
  ]
  const assignment: string[] = []
  const context = taskBriefAgent(task, locale)
  if (context.departmentName) assignment.push(line('tasks.briefDepartment', { name: context.departmentName }))
  if (context.agentName) assignment.push(line('tasks.briefAgent', { name: context.agentName }))
  const reason = typeof task.routingReason === 'string' ? task.routingReason.trim() : ''
  if (reason) assignment.push(line('tasks.briefFiledBecause', { reason }))
  if (assignment.length) lines.push('', ...assignment)
  lines.push('', line('tasks.briefFolder', { directory: task.directory }), '')
  if (task.materials.length === 0) {
    lines.push(line('tasks.briefMaterialsNone'))
  } else {
    lines.push(line('tasks.briefMaterialsHeading'))
    for (const material of task.materials) {
      const storedName = material.relPath.split('/').pop() || material.name
      lines.push(storedName === material.name
        ? `- ${material.relPath}`
        : line('tasks.briefMaterialRow', { path: material.relPath, name: material.name }))
    }
  }
  if (task.dueOn) {
    lines.push('', line('tasks.briefDue', { date: briefDueDate(task.dueOn, locale) }))
  }
  lines.push('', line('tasks.briefInstruction'))
  if (purpose === 'followup') lines.push('', line('tasks.briefFollowup'))
  return lines.join('\n')
}

/**
 * Start a task from the pet: the chat surface opens on a fresh conversation
 * rooted in the task folder with the dispatch brief already in the composer.
 *
 * This is the pet equivalent of the renderer's `startTaskById` → `dispatchTask`
 * path. It deliberately does not send and does not create a session; the first
 * turn happens only when the user presses Enter in the composer. A task whose
 * folder is gone is refused rather than opening a conversation that cannot run.
 */
export function openClawdStartTaskRoute(taskId: unknown): boolean {
  if (typeof taskId !== 'string' || !TASK_ROUTE_ID_RE.test(taskId)) {
    log.warn('openClawdStartTaskRoute ignored: not a task id')
    return false
  }
  let task: TaskView | null = null
  try {
    task = getTask(taskId)
  } catch (err) {
    log.warn(`openClawdStartTaskRoute could not read task ${taskId}:`, String(err))
    return false
  }
  if (!task) {
    log.warn(`openClawdStartTaskRoute ignored: task ${taskId} is gone`)
    return false
  }
  if (task.status === 'archived') {
    log.warn(`openClawdStartTaskRoute ignored: task ${taskId} is archived`)
    return false
  }
  if (task.missing) {
    log.warn(`openClawdStartTaskRoute ignored: the folder for task ${taskId} is missing`)
    return false
  }
  const directive: ClawdPetMenuDirective = {
    fresh: true,
    cwd: task.directory,
    prefill: buildClawdTaskBrief(task),
    // Name the task so the send handler can run the turn through the
    // department agent and link the resulting conversation to the task.
    taskId: task.id,
  }
  return openPetSurfaceRoute('chat', directive)
}

/**
 * The pet's Settings window (not AIPA's modal, and never the main window).
 *
 * One window now: AIPA's four pages (AI & permissions / Appearance & behavior
 * / Extensions / About) are the first four tabs, and the pet's own thirteen
 * follow under "Pet (advanced)". The ring's Settings petal, the pet menu footer
 * and the tray all land here; the separate 550px surface is retired from the
 * ring, though the panel module itself is the source of those four tabs.
 */
export function openClawdSettingsRoute(tab?: string): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.openSettings(typeof tab === 'string' ? tab : undefined) === true
  } catch (err) {
    log.warn('openClawdSettingsRoute failed:', String(err))
    return false
  }
}

/**
 * The pet's Notes page. Notes used to be a row in the Plugin Center's
 * Built-in group; it lives in the Library surface's Notes tab now, so this
 * route opens Library and asks it for that tab. A Library already on screen
 * switches in place (`applyDirective`), and a fresh window mounts on it.
 */
export function openClawdNotesRoute(): boolean {
  return openPetSurfaceRoute('library', { tab: 'notes' })
}

/**
 * A hosted nav plugin (`plugin:<id>`) in the plugin-surface window manager.
 * That manager is the same door the pet's own surfaces use, so a plugin click
 * never creates the AIPA window.
 *
 * `fallback` is the pet panel to open when the plugin surface refuses — the
 * Work Calendar owns the Tasks page that used to be AIPA's own, so its
 * reminder falls back to `tasks`. Without a fallback a refused plugin is a
 * warning and nothing more: the caller still gets false and must not substitute
 * the main window.
 */
/**
 * The desktop-widget host is the plugin window manager. Pinning a plugin
 * before any plugin page has been opened must still work, so this builds the
 * manager on demand instead of waiting for a user to open a plugin first.
 */
export function ensureClawdPluginSurfaceHost(): boolean {
  try {
    return clawdInstance?.ensurePluginSurface?.() === true
  } catch (err) {
    log.warn('ensureClawdPluginSurfaceHost failed:', String(err))
    return false
  }
}

export function openClawdPluginRoute(
  pluginId: unknown,
  fallback?: ClawdPetMenuPanel,
): boolean {
  // Mirrors `plugin-surface.js`'s PLUGIN_ID_RE: a bad id is refused before it
  // reaches the window manager rather than opened as an empty page.
  if (typeof pluginId !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(pluginId)) {
    log.warn('openClawdPluginRoute ignored: invalid plugin id')
    return false
  }
  if (!clawdInstance) return false
  if (isClawdPetHidden()) {
    log.warn(`openClawdPluginRoute(${pluginId}) ignored: the pet is hidden`)
    return false
  }
  let opened = false
  try {
    opened = clawdInstance.openPetMenu(`plugin:${pluginId}` as ClawdPetMenuPanel) === true
  } catch (err) {
    log.warn(`openClawdPluginRoute(${pluginId}) failed:`, String(err))
  }
  if (opened) return true
  if (!fallback) return false
  log.warn(`plugin surface refused ${pluginId}; falling back to the ${fallback} panel`)
  return openPetSurfaceRoute(fallback)
}

/**
 * Rollback primitive: open the standalone capture bar even while the panels
 * are hosted. No UI entry calls it — the tray row and the chord go through
 * `openTaskCapture`, which routes to the menu. It exists so the window path
 * stays reachable and exercised by the harness that guards the flag.
 */
export function openClawdTaskCaptureStandalone(): boolean {
  try {
    return clawdInstance?.openTaskCaptureStandalone?.() === true
  } catch {
    return false
  }
}

/** The RECENT ring holds at most this many sessions: one per number key. */
const RECENT_SESSION_LIMIT = 5
/**
 * A sanity cap, not a display width: the chip ellipsizes at its real width and
 * keeps the whole string as its tooltip, so cutting to what fits would leave
 * the tooltip with nothing to add. This only stops a pasted essay from riding
 * along in every menu payload.
 */
const RECENT_LABEL_MAX = 90

interface RecentSessionChip {
  id: string
  label: string
  when: string
}

/**
 * The radial menu is built on the main thread every time the pet is
 * right-clicked, and listing sessions walks and stats every rollout file. The
 * list only matters to the minute, so a short cache turns a repeat open into a
 * no-op while still noticing a session started a moment ago.
 */
const RECENT_SESSIONS_TTL_MS = 15_000
let recentSessionsCache: { at: number; items: RecentSessionChip[] } | null = null

/**
 * One line, no control whitespace. A prompt can be a paragraph, and this string
 * is both the chip's text and its tooltip, so it is only capped at the point
 * where it stops being a title at all.
 */
function recentSessionLabel(session: {
  title?: string
  lastPrompt?: string
  project?: string
  sessionId: string
}): string {
  const raw = (session.title || session.lastPrompt || session.project || session.sessionId || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return ''
  return raw.length > RECENT_LABEL_MAX ? raw.slice(0, RECENT_LABEL_MAX) : raw
}

/**
 * `5m` / `2h` / `3d`: compact and locale-independent. It is a HUD suffix, not a
 * sentence, so it needs no per-language entry in the pet's string table.
 */
function recentSessionAge(timestamp: number, now: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const age = now - timestamp
  if (age < 60_000) return '<1m'
  const minutes = Math.floor(age / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/**
 * The callbacks the pet's radial menu calls. Each one is independent, so the
 * factory can hide a petal whose callback is absent; `initClawdIntegration`
 * supplies the routable set, but the pet is also loaded by harnesses.
 *
 * There is deliberately no `openMain`: the React window is retired, the ring's
 * fixed digit map keeps key 2 reserved and simply omits the row, and no pet
 * surface hands off to a window that will never open.
 */
const petMenuCallbacks = {
  /**
   * 新任务: the dedicated dispatch window, not a blank conversation. The
   * window creates the task, runs one turn in the task folder and reports the
   * answer back through the pet. It is required at call time because
   * `task-dispatch.ts` imports this module for the pet's rectangle, language
   * and notices; a top-level import would close that cycle. A failed open
   * falls back to the fresh chat the row used to route to, so the choice is
   * never a dead end.
   */
  newChat: (): boolean => {
    try {
      const dispatch = require('./task-dispatch') as typeof import('./task-dispatch')
      if (dispatch.openTaskDispatch()) return true
    } catch (err) {
      log.warn('petMenu.newChat: the dispatch window could not open:', String(err))
    }
    return openPetSurfaceRoute('chat', { fresh: true })
  },
  /**
   * The ring's third petal. The task list is a panel the pet menu already
   * hosts, so the petal opens it in place instead of summoning AIPA's window.
   */
  openTaskList: (): boolean => openPetSurfaceRoute('tasks'),
  isBusy: (): boolean => {
    const activity = petActivitySnapshot()
    return !!activity && activity.phase !== 'idle'
  },
  stopTurn: (): boolean => stopActivityTurn(),
  /** Thirty minutes each way. The value is a stored deadline, so it survives a restart. */
  toggleSilence: (): 'quiet' | 'loud' => {
    const quiet = !isClawdQuietActive()
    setClawdQuietMinutes(quiet ? 30 : 0)
    return quiet ? 'quiet' : 'loud'
  },
  isQuiet: (): boolean => isClawdQuietActive(),
  /** When the current silence ends (epoch ms), or 0. Drives the petal's countdown. */
  quietUntil: (): number => {
    if (!isClawdQuietActive()) return 0
    const until = getPref('petQuietUntil' as any)
    return typeof until === 'number' && Number.isFinite(until) ? until : 0
  },
  /**
   * The notice log, anchored to the pet so the window the user opens is beside
   * the thing that told them about it. `require` at call time keeps the pet
   * menu loadable in a build that has no notice centre.
   */
  openNotices: (): boolean => {
    // Hosted by default: the same menu window opens the notice panel.
    if (PANELS_IN_MENU) return openClawdPetMenuPanel('notices')
    // Rollback path: the standalone notice-centre window.
    try {
      const { openClawdNoticeCenter } = require('./clawd-notice-center') as {
        openClawdNoticeCenter: (anchor?: { x: number; y: number; width: number; height: number }) => boolean
      }
      return openClawdNoticeCenter(petRect()) === true
    } catch (err) {
      log.warn('petMenu.openNotices failed:', String(err))
      return false
    }
  },
  /**
   * The task brief, anchored to the pet. The summon chord the pet factory
   * actually claimed arrives with the call so the card's footer names the
   * shortcut that works, and names none when every candidate was taken.
   */
  openTaskBrief: (shortcut?: unknown): boolean => {
    try {
      const { setClawdTaskBriefShortcut } = require('./clawd-task-brief') as {
        setClawdTaskBriefShortcut: (chord: string) => void
      }
      // Keep the footer hint current on both paths. The hosted panel reads the
      // chord from the menu payload; the standalone card reads this module.
      setClawdTaskBriefShortcut(typeof shortcut === 'string' ? shortcut : '')
    } catch { /* the brief is not part of this build */ }
    // Hosted by default: the same menu window opens the brief panel.
    if (PANELS_IN_MENU) return openClawdPetMenuPanel('brief')
    try {
      const { openClawdTaskBrief } = require('./clawd-task-brief') as {
        openClawdTaskBrief: (anchor?: { x: number; y: number; width: number; height: number }) => boolean
      }
      return openClawdTaskBrief(petRect()) === true
    } catch (err) {
      log.warn('petMenu.openTaskBrief failed:', String(err))
      return false
    }
  },
  /**
   * The pet's own Settings surface. The app menu's modal still exists for the
   * AIPA window; a click from the pet belongs beside the pet, and opening the
   * window to reach it would defeat the surface it already hosts.
   */
  openSettings: (): boolean => openClawdSettingsRoute('aipa-general'),
  /** Hide/show the pet, the same call the tray submenu makes. */
  toggleHidden: (): void => {
    try { clawdInstance?.toggleVisibility() } catch { /* pet already gone */ }
  },
  /**
   * The five Codex sessions the user touched most recently, for the RECENT
   * ring. Loaded at call time: the reader walks the Codex store, which is real
   * disk work and has no business running during app startup.
   *
   * Fail-open in every direction — no Codex store, a corrupt rollout, a reader
   * that is absent from this build — because a menu must never fail to open
   * over a listing it only offers as a convenience.
   */
  recentSessions: (): RecentSessionChip[] => {
    const now = Date.now()
    if (recentSessionsCache && now - recentSessionsCache.at < RECENT_SESSIONS_TTL_MS) {
      return recentSessionsCache.items
    }
    try {
      const { listSessions } = require('./codex/codex-session-reader') as {
        listSessions: () => Array<{
          sessionId: string
          lastPrompt: string
          timestamp: number
          project: string
          title?: string
          archived?: boolean
        }>
      }
      const items = listSessions()
        .filter(session => session.archived !== true)
        .sort((a, b) => b.timestamp - a.timestamp)
        .map(session => ({
          id: session.sessionId,
          label: recentSessionLabel(session),
          when: recentSessionAge(session.timestamp, now),
        }))
        // A row that cannot be labelled is not worth a chip; the next session
        // takes its place instead of leaving a blank slot on the ring.
        .filter(session => !!session.id && !!session.label)
        .slice(0, RECENT_SESSION_LIMIT)
      recentSessionsCache = { at: now, items }
      return items
    } catch (err) {
      log.warn('petMenu.recentSessions failed:', String(err))
      return []
    }
  },
  /**
   * A session chip from the RECENT ring (or the RUNNING line): the pet menu's
   * chat panel, showing that conversation.
   *
   * The chat panel follows main's active-session pointer — the same pointer
   * the quick command's Continue reads — so switching it is how the panel
   * lands on the chip's conversation. The history reader then loads exactly
   * that thread's messages; the panel never keeps showing the previous one.
   */
  openRecentSession: (sessionId: string): boolean => openClawdSessionRoute(sessionId),
  /**
   * The RECENT ring's "+N": the full conversation list is the history panel
   * the menu already hosts, not a reason to open AIPA.
   */
  openHistory: (): boolean => openPetSurfaceRoute('history'),
}

/**
 * Initialize the embedded clawd desktop pet.
 *
 * Called once at boot by the main process. `mainWindow` may be null: the app
 * starts pet-only, and the pet's own surfaces do not need the main window. The
 * factory only uses it as the pet windows' parent (taskbar merge); a null
 * parent is the normal state now that no route creates the React window.
 *
 * Only initializes if the user has clawd enabled in preferences.
 */
export function initClawdIntegration(mainWindow: BrowserWindow | null = mainWindowRef): void {
  // A second call while a live instance exists would build a second pet. One
  // instance owns the surfaces. A dead instance (its window was destroyed) is
  // torn down first, which is the same path "Launch Desktop Pet" always used.
  if (clawdInstance) {
    let running = false
    try { running = clawdInstance.isRunning() } catch { /* treat as dead */ }
    if (running) return
    shutdownClawdIntegration()
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindowRef = mainWindow
  const clawdEnabled = getPref('clawdEnabled' as any) as boolean | undefined
  log.info('initClawdIntegration called, clawdEnabled =', clawdEnabled)
  if (!clawdEnabled) {
    log.debug('clawd is disabled in preferences, skipping initialization')
    return
  }

  try {
    log.info('Attempting to load clawd factory...')

    // Patch module resolution so clawd can find htmlparser2/koffi from
    // the root node_modules/ (dist/main/ has no node_modules of its own).
    const rootModules = app.isPackaged
      ? path.join(app.getAppPath(), 'node_modules')
      : path.resolve(__dirname, '..', '..', 'node_modules')
    if (!module.paths.includes(rootModules)) {
      module.paths.unshift(rootModules)
    }

    const factoryPath = require.resolve('./clawd/src/clawd-factory')
    log.info('Factory resolved to:', factoryPath)

    const createClawd = require('./clawd/src/clawd-factory')
    log.info('Factory loaded, calling createClawd...')

    clawdInstance = createClawd({
      // Parent for the pet windows (taskbar merge). Null until a window exists;
      // the pet still renders and answers, only the taskbar grouping is absent.
      mainWindow: mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
      isQuitting: () => globalThis.__aipaIsQuitting ?? false,
      onQuit: (fn: () => void) => {
        if (!globalThis.__clawdOnQuitHooks) globalThis.__clawdOnQuitHooks = []
        globalThis.__clawdOnQuitHooks.push(fn)
      },
      // The factory sends `attention-open` from the pet's hit window; forward
      // it to whoever owns the current attention item.
      onAttentionActivate: () => {
        try {
          attentionActivateHandler?.()
        } catch (err) {
          log.warn('attention activate handler threw:', String(err))
        }
      },
      // Right-click on the pet opens the radial quick menu. The factory
      // wraps each call in try/catch and hides the petal when one is missing.
      petMenu: petMenuCallbacks,
    })

    // AIPA owns the language: the pet's own `lang` pref is only a cache of it,
    // seeded once at first launch and never kept in step since. Push the app's
    // language before the ring, the bubble strings and the menus are built, so
    // the first paint is already in the app's language.
    syncClawdPetLanguage()

    // The permission bubble is built by the pet, not by us, and reads its skin
    // from the URL at window creation — so the stored choice has to be handed
    // over before the first tool asks for permission.
    applyBubbleThemePref()

    // The ring follows AIPA's theme. This is the startup seed; a later switch
    // arrives through `prefs:set` (see config-handlers) so the next open sees
    // it without restarting the pet.
    applyAppThemePref()

    // Both task-driven surfaces start only after the pet exists: there is no
    // window to draw a count on, or to anchor a brief to, without one. The
    // badge gets a push callback the module cannot reach on its own; the
    // morning brief gets the same open path the BRIEF petal uses, so a click
    // through it behaves exactly like a manual brief.
    startClawdTaskBadge({
      push: count => clawdInstance?.setNeedsYouBadge(count),
      canShow: () => getPref('petNeedsYouBadge' as any) !== false && !isClawdQuietActive(),
    })

    // The notice lamp has the same shape, but its count comes from the notice
    // history rather than tasks. The store listener turns every mutation
    // (record, mark-read, remove, clear, restore) into one push; the module's
    // slow poll catches a timed silence expiring with no other change. DND and
    // mini mode remain page-local gates, exactly as they are for the badge;
    // hiding the pet hides the hit window itself, so no count gate is needed.
    unsubscribeNoticeLamp?.()
    unsubscribeNoticeLamp = onClawdNoticesChanged(refreshClawdNoticeLamp)
    startClawdNoticeLamp({
      push: count => clawdInstance?.setNoticeLamp(count),
      canShow: () => !isClawdQuietActive(),
    })

    startClawdMorningBrief({
      enabled: () => getPref('petMorningBrief' as any) === true,
      suppressed: () => isClawdQuietActive() || isClawdDoNotDisturb() || isClawdPetHidden(),
      isBriefOpen: () => {
        const { isClawdTaskBriefOpen } = require('./clawd-task-brief') as {
          isClawdTaskBriefOpen: () => boolean
        }
        return isClawdTaskBriefOpen()
      },
      getShownDate: () => {
        try { return clawdInstance?.getMorningBriefDate() ?? '' } catch { return '' }
      },
      setShownDate: day => {
        try { clawdInstance?.setMorningBriefDate(day) } catch { /* prefs locked */ }
      },
      open: () => petMenuCallbacks.openTaskBrief('') === true,
    })

    log.info('clawd desktop pet initialized (embedded mode)')
    clawdInitError = null
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.stack || err.message : String(err)
    clawdInitError = errMsg
    log.error('Failed to initialize clawd integration:', errMsg)
  }
}

/**
 * Notify the embedded clawd instance of AIPA session state changes.
 * Replaces the old HTTP POST to 127.0.0.1:23333/state.
 *
 * If clawd is not running or not initialized, this is a silent no-op.
 */
export function notifyClawdState(state: string, sessionId: string): void {
  if (!clawdInstance) return
  try {
    clawdInstance.notifyState(state, sessionId)
  } catch {
    // Silent no-op — clawd may have crashed or been destroyed
  }
}

/**
 * Check whether the embedded clawd instance is running.
 * Replaces the old GET /health HTTP check.
 */
export function isClawdRunning(): Promise<boolean> {
  if (!clawdInstance) {
    log.debug('isClawdRunning: no instance, initError =', clawdInitError ? 'YES' : 'none')
    return Promise.resolve(false)
  }
  try {
    return Promise.resolve(clawdInstance.isRunning())
  } catch {
    return Promise.resolve(false)
  }
}

/**
 * Request the embedded clawd instance to show/launch.
 * In embedded mode this focuses the existing clawd windows rather than
 * spawning a new process.
 */
export function launchClawd(): void {
  if (!clawdInstance) {
    log.warn('launchClawd called but clawd is not initialized, initError =', clawdInitError ? 'YES' : 'none')
    if (clawdInitError) {
      log.warn('  Init error was:', clawdInitError.slice(0, 500))
    }
    return
  }
  try {
    const wins = clawdInstance.getWindows()
    if (wins?.win && !wins.win.isDestroyed()) {
      wins.win.showInactive()
    }
  } catch (err) {
    log.warn('launchClawd failed:', String(err))
  }
}

/**
 * Whether the pet can display an attention bubble at all. The attention module
 * uses this to decide whether it should fall back to a native notification.
 */
export function isClawdAttentionAvailable(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.isRunning()
  } catch {
    return false
  }
}

/**
 * Open the pet's quick-ask bar with a screenshot captured by `screen-ask.ts`.
 * The data URL stays in memory: this is the only cross-module handoff, and the
 * bar sends the same string back on submit. Returns false when the pet is
 * disabled, hidden or gone, which is a normal no-op for a global chord.
 */
export function openClawdQuickAskWithAttachment(attachment: ClawdQuickAskAttachment): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.openQuickAskWithAttachment(attachment) === true
  } catch (err) {
    log.warn('openClawdQuickAskWithAttachment failed:', String(err))
    return false
  }
}

/**
 * The pet's own "Hide Bubbles" setting. Honouring it keeps the background
 * alert from becoming a second, unwanted notification surface.
 */
export function isClawdBubblesHidden(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.getBubblesHidden()
  } catch {
    return false
  }
}

/**
 * Whether the user armed a timed silence from the tray ("Quiet for 30 min").
 * Unlike the pet's sleep toggle this needs no timer: it is a stored deadline,
 * so it survives a restart and expires on its own.
 */
export function isClawdQuietActive(): boolean {
  const until = getPref('petQuietUntil' as any)
  return typeof until === 'number' && until > Date.now()
}

/** Arm (or with 0, cancel) the timed silence. */
export function setClawdQuietMinutes(minutes: number): void {
  setPref('petQuietUntil' as any, minutes > 0 ? Date.now() + minutes * 60_000 : 0)
  // Silence hides both marks; ending it brings them back without waiting for
  // the safety-net polls. Their expiry is picked up by those polls.
  refreshClawdTaskBadge()
  refreshClawdNoticeLamp()
}

/** Whether the user put the pet to sleep (its own "Do Not Disturb"). */
export function isClawdDoNotDisturb(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.isDoNotDisturb()
  } catch {
    return false
  }
}

/** Whether the user hid the pet ("Show Clawd" toggle in its tray menu). */
export function isClawdPetHidden(): boolean {
  if (!clawdInstance) return true
  try {
    return clawdInstance.isPetHidden()
  } catch {
    return true
  }
}

/** The pet's UI language ("en" | "zh" | "zh-TW" | "ko"), or "en" when the pet is off. */
export function getClawdLanguage(): string {
  if (!clawdInstance) return 'en'
  try {
    return clawdInstance.getLanguage() || 'en'
  } catch {
    return 'en'
  }
}

/**
 * Keep the integration's window reference in step when the main process
 * creates a window (only a rollback launch window now). Broadcasts that must
 * not create a window rely on this being current.
 */
export function noteClawdMainWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  mainWindowRef = win
}

/**
 * Run `fn` only when a main window already exists. Kept for background
 * broadcasts: "the store changed" must never open a window just to tell a
 * renderer that is not there. With the React window retired there normally is
 * none, so this is a no-op in the product.
 */
export function withExistingClawdMainWindow(fn: (win: BrowserWindow) => void): void {
  const win = mainWindowRef
  if (!win || win.isDestroyed()) return
  try {
    fn(win)
  } catch (err) {
    log.warn('withExistingClawdMainWindow callback threw:', String(err))
  }
}

/**
 * Hand the stored bubble skin to the pet. Kept apart from the pref switch
 * because it also runs once at startup, where there is no "changed key".
 */
function applyBubbleThemePref(): void {
  if (!clawdInstance) return
  const theme = getPref('petBubbleTheme' as any) === 'clawd' ? 'clawd' : 'sao'
  clawdInstance.setBubbleTheme(theme)
}

/**
 * Hand AIPA's theme to the pet at startup. The pet stores the raw id and
 * resolves it per right-click, so this only has to run once here; later
 * changes are pushed from `prefs:set`.
 */
function applyAppThemePref(): void {
  if (!clawdInstance) return
  const theme = (getPref as any)('theme')
  clawdInstance.setAppTheme(typeof theme === 'string' && theme ? theme : 'system')
}

/** The pet's UI language vocabulary (`zh` is Simplified, `zh-TW` Traditional). */
export type PetLanguage = 'en' | 'zh' | 'zh-TW' | 'ko'

/**
 * Canonicalise a locale tag into the pet's language vocabulary. Traditional
 * Chinese tags (`zh-TW`, `zh-Hant`, `zh_HK`, `zh-MO`, `zh-Hant-TW`, …) become
 * `zh-TW` so the pet's shared string table can serve the Traditional copy;
 * every other Chinese tag (`zh`, `zh-CN`, `zh-Hans`, …) stays `zh`.
 */
export function normalizePetLanguageTag(value: unknown): PetLanguage {
  const raw = typeof value === 'string' ? value.trim().toLowerCase().replace(/_/g, '-') : ''
  if (!raw) return 'en'
  if (raw === 'zh' || raw.startsWith('zh-')) {
    if (raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-mo' || raw.startsWith('zh-hant')) return 'zh-TW'
    return 'zh'
  }
  if (raw === 'ko' || raw.startsWith('ko-')) return 'ko'
  return 'en'
}

/**
 * Map AIPA's UI language to the pet's language vocabulary (`en`, `zh`,
 * `zh-TW`, `ko`).
 *
 * AIPA stores the choice as a locale (`zh-CN`, `zh-TW`, …) while the pet's
 * shared tables key Simplified Chinese as `zh` and Traditional as `zh-TW`.
 * This is the only place the two are translated: the pet never has an
 * independent language of its own, and an unknown, empty or absent value falls
 * back to English rather than to whatever it had before.
 */
export function resolvePetLanguage(appLanguage: unknown): PetLanguage {
  const stored = typeof appLanguage === 'string' ? appLanguage.trim().toLowerCase() : ''
  // 'system' is the app's "follow the OS" sentinel, not a language code, and a
  // missing pref means the same thing. The renderer and the tray menu both
  // resolve it through Electron's locale; a pet that read the sentinel as `en`
  // would be the one surface that ignores it.
  const lang = !stored || stored === 'system'
    ? String(app.getLocale() || '').toLowerCase()
    : stored
  return normalizePetLanguageTag(lang)
}

/**
 * Push AIPA's language into the running pet.
 *
 * `setLanguage` both relabels the live surfaces and persists the value to
 * `clawd-prefs.json`, which from here on is a cache of the app language rather
 * than a preference of its own. A pet that is not up is a no-op: the startup
 * call picks the value up the next time it starts.
 */
export function syncClawdPetLanguage(): void {
  if (!clawdInstance) return
  try {
    clawdInstance.setLanguage(resolvePetLanguage((getPref as any)('language')))
  } catch (err) {
    log.warn('syncClawdPetLanguage failed:', String(err))
  }
}

/**
 * Apply a pet preference written from AIPA Settings to the running pet.
 * `clawd:setPrefs` writes the file, but the live instance kept reading its
 * in-memory copy — a size or DND change only took effect after a restart.
 * Position has no setter and still needs a restart; the bubble skin takes
 * effect on the next bubble that opens.
 */
export function applyClawdPetPref(key: string, value: unknown): void {
  if (!clawdInstance) return
  try {
    switch (key) {
      case 'size':
        if (typeof value === 'string' && value) clawdInstance.setSize(value)
        break
      case 'lang': {
        if (value === 'en' || value === 'zh' || value === 'zh-TW' || value === 'ko') {
          clawdInstance.setLanguage(value)
        } else if (typeof value === 'string' && value) {
          const next = normalizePetLanguageTag(value)
          if (next !== 'en') clawdInstance.setLanguage(next)
        }
        break
      }
      case 'soundMuted':
        clawdInstance.setSoundMuted(value === true)
        break
      case 'bubbleFollowPet':
        clawdInstance.setBubbleFollow(value === true)
        break
      case 'hideBubbles':
        clawdInstance.setBubblesHidden(value === true)
        break
      case 'bubbleTheme':
        clawdInstance.setBubbleTheme(value === 'clawd' ? 'clawd' : 'sao')
        break
      // AIPA's theme id, raw: the ring resolves it (including `system` against
      // the OS) on its next open, so no mapping is needed here.
      case 'appTheme':
        clawdInstance.setAppTheme(typeof value === 'string' ? value : 'system')
        break
      case 'doNotDisturb': {
        const wanted = value === true
        if (clawdInstance.isDoNotDisturb() !== wanted) clawdInstance.toggleDoNotDisturb()
        break
      }
      // The pref is already stored; recomputing applies it to the live pet.
      // DND gating for the badge itself happens in the hit renderer, so this
      // only has to resolve "pref off" and a timed silence.
      case 'needsYouBadge':
        refreshClawdTaskBadge()
        refreshClawdNoticeLamp()
        break
      case 'morningBrief':
        refreshClawdMorningBrief()
        break
      default:
        break
    }
  } catch (err) {
    log.warn('applyClawdPetPref failed:', String(err))
  }
}

/** The pet's own sound switch ("Sound Effects" in its menu). */
export function isClawdSoundMuted(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.getSoundMuted()
  } catch {
    return false
  }
}

const KIND_SOUND: Record<ClawdBubbleKind, 'system' | 'notify' | 'success' | 'warning' | 'error'> = {
  approval: 'system',
  clarification: 'system',
  success: 'success',
  warning: 'warning',
  error: 'error',
  quest: 'notify',
  info: 'notify',
  system: 'notify',
  due: 'notify',
  review: 'notify',
}

/**
 * Fill in the HUD vocabulary a caller did not specify: the skin from the app
 * preference and a cue from the bubble kind, silenced when the pet is muted.
 * Callers may still override either field; nothing here invents a kind, so a
 * plain payload stays a plain card if the caller never set one.
 */
function applyHudDefaults(payload: ClawdAttentionBubblePayload): ClawdAttentionBubblePayload {
  const theme: ClawdBubbleTheme =
    payload.theme ?? ((getPref('petBubbleTheme' as any) as string) === 'clawd' ? 'clawd' : 'sao')
  const kind = payload.kind
  const sound = payload.sound ?? (isClawdSoundMuted() ? 'none' : kind ? KIND_SOUND[kind] : 'notify')
  return { ...payload, theme, sound }
}

// ── Live activity strip ─────────────────────────────

const ACTIVITY_KEY = 'activity'
/** How often the strip repaints while a turn is still running. */
const ACTIVITY_TTL_MS = 4000
/**
 * Ceiling on heartbeat refreshes. A turn that never reports completion — a
 * crashed bridge, a missed `result` — would otherwise keep a card on screen
 * forever; after this the strip fades like any other transient notice.
 */
const ACTIVITY_MAX_MS = 30 * 60 * 1000
/** Re-attempt cadence when another card is occupying the bubble window. */
const ACTIVITY_RETRY_MS = 2000

let activityTimer: NodeJS.Timeout | null = null
/** The last state we drew, so the heartbeat can refresh it without new events. */
let lastActivity: PetActivity | null = null
/** When this turn's strip first appeared, for the ACTIVITY_MAX_MS ceiling. */
let activityStartedAt = 0
/**
 * True while the card on the shared bubble window is ours. It is the only way
 * to tell "my card is up, update it" from "an attention/notice card is up, get
 * out of the way", because the pet exposes one visibility flag for both.
 */
let activityCardVisible = false
/**
 * Bumped every time a fresh activity card is shown. A card that is replaced
 * settles its promise later — often while the *next* card is already on
 * screen — so a continuation may only act if its own generation still owns the
 * strip. Without this the first turn's closing callback disowned the second
 * turn's card, and the strip blinked out every few seconds from then on.
 */
let activityCardGen = 0

function clearActivityTimer(): void {
  if (!activityTimer) return
  clearTimeout(activityTimer)
  activityTimer = null
}

/**
 * Forget that the strip owns the window, without hiding it. Used right before
 * an attention card or a notice replaces the strip: the replacement must not
 * be dismissed later by the strip's timer.
 *
 * The state is dropped too, so the strip cannot resurrect itself over an
 * approval the user has not answered yet — the next real event brings it back.
 */
function releaseActivityCard(): void {
  clearActivityTimer()
  activityCardVisible = false
  lastActivity = null
  activityStartedAt = 0
}

/**
 * Keep the strip alive while the turn is still running.
 *
 * A plain TTL was wrong for the case the strip exists to serve: a long build
 * emits no events, so the card would vanish mid-tool and leave nothing on
 * screen for minutes. The heartbeat also re-renders the elapsed-time row, which
 * would otherwise freeze at the last event.
 */
function armActivityHeartbeat(): void {
  clearActivityTimer()
  activityTimer = setTimeout(() => {
    activityTimer = null
    const current = lastActivity
    const expired = !current || current.phase === 'idle' ||
      Date.now() - activityStartedAt > ACTIVITY_MAX_MS
    if (expired) {
      activityCardVisible = false
      lastActivity = null
      activityStartedAt = 0
      try { clawdInstance?.hideAttentionBubble() } catch { /* pet gone */ }
      return
    }
    // Redrawing re-arms this timer on success. When another card owns the
    // window the redraw is refused, so try again shortly instead of giving up.
    if (showClawdActivity(current)) return
    activityTimer = setTimeout(armActivityHeartbeat, ACTIVITY_RETRY_MS)
    activityTimer.unref?.()
  }, ACTIVITY_TTL_MS)
  activityTimer.unref?.()
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * Compact token count for the strip: `950`, `12.4k`, `1.2M`. One decimal is
 * enough to tell turns apart without making the row jitter in width.
 */
function formatTokenCount(count: number): string {
  const value = Math.max(0, count)
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.round(value))
}

/** `$0.012`, `$0.0042`, `$1.25`: enough precision to read, not a ledger. */
function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return ''
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  if (usd < 1) return `$${usd.toFixed(3)}`
  return `$${usd.toFixed(2)}`
}

/** Reduce the live state into the quest/system HUD card the pet renders. */
function buildActivityPayload(activity: PetActivity): ClawdAttentionBubblePayload {
  const lang = getClawdLanguage()
  const kind: ClawdBubbleKind =
    activity.phase === 'error' ? 'error'
      : activity.phase === 'awaiting' ? 'warning'
        : activity.phase === 'tool' ? 'quest'
          : 'info'

  const toolName = activity.toolName || ''
  let title = petT('activityThinkingTitle')
  let message = petT('activityThinkingBody')
  if (activity.phase === 'tool') {
    title = toolName
      ? petT('activityToolTitle').replace('{name}', toolName)
      : petT('activityThinkingTitle')
    message = activity.preview || petT('activityThinkingBody')
  } else if (activity.phase === 'awaiting') {
    title = petT('activityAwaitingTitle')
    message = petT('activityAwaitingBody')
  } else if (activity.phase === 'error') {
    title = petT('activityErrorTitle')
    message = activity.preview || petT('activityErrorBody')
  }

  const meta: ClawdBubbleMetaRow[] = []
  if (toolName) meta.push({ label: 'TOOL', value: toolName })
  if (activity.turnStartedAt) {
    meta.push({ label: 'TURN', value: formatElapsed(Date.now() - activity.turnStartedAt) })
  }
  // One compact spend row, only once the engine has actually counted tokens.
  // An error card reports the failure, not what the failed attempt cost.
  const usage = activity.phase === 'error' ? undefined : activity.usage
  if (usage && (usage.inputTokens > 0 || usage.outputTokens > 0)) {
    const cost = typeof activity.costUsd === 'number' ? formatUsd(activity.costUsd) : ''
    meta.push({
      // Literal like TOOL and TURN: the meta strip is the card's instrument
      // face and keeps its English micro-labels in every language. The card's
      // title and body are the parts that speak the user's language.
      label: 'TOKENS',
      value: `${formatTokenCount(usage.inputTokens)} → ${formatTokenCount(usage.outputTokens)}${cost ? ` · ${cost}` : ''}`,
    })
  }

  // Stop needs an owner bridge to abort; a button that resolves to nothing is
  // worse than no button. An error card is terminal, so the turn is over.
  const canStop = activity.phase !== 'error' && !!petActivitySnapshot()?.owner

  return {
    // Stable key: every refresh replaces this one card instead of opening a
    // second bubble window.
    key: ACTIVITY_KEY,
    title,
    message,
    pill: petT('activityPill'),
    mode: activity.phase === 'error' ? 'error' : 'attention',
    lang,
    clickAction: 'open',
    actions: canStop
      ? [{ id: 'stop', label: petT('petMenuStop'), variant: 'danger' }]
      : undefined,
    kind,
    eyebrow: 'AGENT',
    meta,
    // One bar, always full, marked indeterminate: the HUD's shimmer is what
    // reads as live. A real fraction here would show 100% for most of a turn
    // and look finished.
    progress: {
      value: activity.toolCount,
      max: Math.max(activity.toolCount, 1),
      label: activity.toolCount > 0 ? `TOOLS ${activity.toolCount}` : 'TOOLS',
      indeterminate: true,
    },
    // The strip updates constantly; a typewriter would fight every refresh.
    typed: false,
    // A cue on every refresh would turn the pet into a metronome.
    sound: 'none',
  }
}

/**
 * Show or refresh the live activity strip. One card, updated in place under a
 * stable key, so a fast tool loop never stacks windows.
 *
 * This is not an announcement: nothing is recorded in the notice history and
 * every refresh is silent. Returns false when the pet cannot speak right now
 * or another card owns the window — an activity strip must never displace an
 * attention item the user still has to answer, nor a notice that just arrived.
 */
export function showClawdActivity(activity: PetActivity): boolean {
  if (!clawdInstance) return false
  if (activity.phase === 'idle') {
    hideClawdActivity()
    return false
  }
  if (getPref('petActivityStrip') === false) return false
  if (isClawdBubblesHidden() || isClawdPetHidden()) return false
  if (isClawdDoNotDisturb() || isClawdQuietActive()) return false
  // A visible card that is not ours is an attention item or a notice; both
  // outrank the strip, so wait for it to clear rather than overwrite it.
  if (isClawdAttentionBubbleVisible() && !activityCardVisible) return false

  // An in-place refresh reuses the first call's promise; only that first call
  // owns the click, or one click would focus the window once per refresh.
  const alreadyVisible = activityCardVisible
  try {
    const payload = buildActivityPayload(activity)
    const handle = clawdInstance.showAttentionBubble({
      ...applyHudDefaults(payload),
      requireAction: false,
      defaultAction: null,
    } as ClawdAttentionBubblePayload & { requireAction: false; defaultAction: null })
    const gen = alreadyVisible ? activityCardGen : ++activityCardGen
    if (!alreadyVisible) {
      void Promise.resolve(handle)
        .then((action) => {
          // A replacement settles this promise while its own card is already
          // on screen; that newer card owns the strip and must not be disowned.
          if (gen !== activityCardGen) return
          // The card left the screen — clicked away, or replaced. Whatever is
          // left of this turn's strip is forgotten: a card the user dismissed
          // must not be resurrected by the next heartbeat, and the next draw
          // has to reattach its own click handler.
          activityCardVisible = false
          lastActivity = null
          activityStartedAt = 0
          // A click on the card body is a shortcut to the app; the Stop button
          // aborts through the same path as the radial menu. The bubble owner
          // hides the card before the action arrives, which is the feedback —
          // cleanup stays with the turn's own result/exit.
          if (action === 'stop') {
            stopActivityTurn()
          } else if (action === 'open') {
            // The strip names a running turn, so its click belongs on that
            // turn's conversation in the pet's chat surface — the panel follows
            // main's active-session pointer, which the bridge already moved.
            // Never summon AIPA to show a card the pet just painted.
            if (!openPetSurfaceRoute('chat')) {
              log.warn('activity card click: no pet chat surface could open')
            }
          }
        })
        .catch(() => { /* pet gone */ })
    }

    activityCardVisible = true
    lastActivity = activity
    if (!activityStartedAt) activityStartedAt = Date.now()
    armActivityHeartbeat()
    return true
  } catch (err) {
    log.warn('showClawdActivity failed:', String(err))
    return false
  }
}

/** Remove the strip now (turn finished, failed, bridge gone). Idempotent. */
export function hideClawdActivity(): void {
  clearActivityTimer()
  // Cleared before the visibility check: a turn that ends while another card
  // holds the window leaves nothing to hide, but the heartbeat state must not
  // survive into the next turn.
  lastActivity = null
  activityStartedAt = 0
  if (!activityCardVisible) return
  activityCardVisible = false
  try {
    clawdInstance?.hideAttentionBubble()
  } catch {
    // Silent — the pet may already be gone.
  }
}

/**
 * Show an attention bubble and resolve with the chosen action id ("open" or
 * "dismiss"), or null when the item was superseded or the bubble was hidden.
 * Resolves null immediately when the pet is not available.
 */
export function showClawdAttentionBubble(payload: ClawdAttentionBubblePayload): Promise<string | null> {
  // A real attention item outranks any transient notice on the same window.
  // Clear the notice's dismissal timer first, or it would hide the attention
  // card a few seconds later as if the user had dismissed it.
  cancelClawdNotice()
  // The activity strip shares the same window; its timer and ownership must be
  // released before the attention card replaces it, or it would hide that card
  // when the strip's TTL elapsed.
  releaseActivityCard()
  if (!clawdInstance) return Promise.resolve(null)
  try {
    return clawdInstance.showAttentionBubble(applyHudDefaults(payload)).catch((err: unknown) => {
      log.warn('showAttentionBubble failed:', String(err))
      return null
    })
  } catch (err) {
    log.warn('showAttentionBubble threw:', String(err))
    return Promise.resolve(null)
  }
}

/** Remove the attention bubble. Safe to call when nothing is shown. */
export function hideClawdAttentionBubble(): void {
  cancelClawdNotice()
  releaseActivityCard()
  if (!clawdInstance) return
  try {
    clawdInstance.hideAttentionBubble()
  } catch {
    // Silent — the pet may already be gone.
  }
}

/**
 * The auto-dismiss timer for the transient notice on screen. Kept here rather
 * than in the attention queue because a notice is not an attention item: it
 * has no request to answer and nothing to retract.
 */
let noticeTimer: NodeJS.Timeout | null = null
/**
 * When the notice currently on the shared bubble was painted (0 = no notice).
 * The deferred-replay path compares this with a blocked record's `at`: a
 * notice that is newer than the blocked one must never be overwritten.
 */
let noticeShownAt = 0

/** Stop the pending dismissal, if any. Idempotent. */
export function cancelClawdNotice(): void {
  // A cancelled timer means the notice's card is leaving or being replaced.
  // Forget its timestamp with it, or a later replay would still believe an
  // older notice owns the window.
  noticeShownAt = 0
  if (!noticeTimer) return
  clearTimeout(noticeTimer)
  noticeTimer = null
}

/** Same 2–20 s window the hide timer uses, so the bar and the card agree. */
function clampNoticeTtl(ttlMs: number): number {
  return Math.max(2000, Math.min(20_000, Math.round(ttlMs)))
}

/**
 * The bubble card is a summary, not a transcript: it paints one short line.
 * Clipping belongs here, on the way to the card, because the notice history
 * must keep what the engine actually said — the log's Copy is the full text.
 */
const BUBBLE_MESSAGE_LIMIT = 700

function clipForBubble(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= BUBBLE_MESSAGE_LIMIT) return trimmed
  return `${trimmed.slice(0, BUBBLE_MESSAGE_LIMIT).trimEnd()}…`
}

/**
 * Write a notice to the history and let an open log repaint. `spoken` is false
 * when an actionable card kept the notice off the screen: the bubble is
 * untouched, but the record still exists and stays unread. Returns the stored
 * record so the replay path can remember a blocked notice by id. Never throws —
 * the record is worth less than the card that is already on its way.
 */
function recordNoticeForHistory(
  payload: ClawdAttentionBubblePayload,
  spoken = true,
): ClawdNoticeRecord | null {
  try {
    const record = recordClawdNotice({
      kind: payload.kind || 'system',
      title: payload.title,
      message: payload.message,
      detail: payload.meta?.map(row => `${row.label}: ${row.value}`).join('\n'),
      // Optional: a notice that points at a conversation (the quick command
      // reply) stays openable from the log after its card has faded.
      ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
      ...(spoken ? {} : { spoken: false }),
    })
    refreshOpenNoticeCenter()
    return record
  } catch (err) {
    log.warn('Could not record clawd notice:', err)
    return null
  }
}

/** An open log should grow as the pet speaks, not only when reopened. */
function refreshOpenNoticeCenter(): void {
  try {
    const { refreshClawdNoticeCenter } = require('./clawd-notice-center') as {
      refreshClawdNoticeCenter: () => void
    }
    refreshClawdNoticeCenter()
  } catch {
    // The log is not part of this build; the record is still written.
  }
}

/**
 * Put one notice on the shared bubble window. This is the display half of
 * `showClawdNotice`, split out so a deferred replay can paint the original
 * card again without writing a second history row (H4: same row, now spoken).
 * The caller has already applied every gate; never throws upward.
 */
function displayNotice(
  payload: ClawdAttentionBubblePayload,
  ttlMs: number,
  onClick?: (action: string | null) => void,
): boolean {
  if (!clawdInstance) return false
  try {
    cancelClawdNotice()
    releaseActivityCard()
    const ttl = clampNoticeTtl(ttlMs)
    // This notice's own timer. The handle is what makes the continuation below
    // safe: showing the *next* notice settles this card's promise synchronously,
    // and by the time the continuation runs the next notice already owns
    // `noticeTimer`. Clearing blindly would disarm that newer card instead.
    let myTimer: NodeJS.Timeout | null = null
    void Promise.resolve(clawdInstance.showAttentionBubble({
      ...applyHudDefaults(payload),
      // The record below keeps the full message; only the card is shortened.
      message: clipForBubble(payload.message),
      // Clamped to the same window as the hide timer: an unclamped countdown
      // would keep draining after the card is gone, or finish long before it.
      countdownMs: payload.countdownMs != null ? Math.min(payload.countdownMs, ttl) : payload.countdownMs,
      requireAction: false,
    } as ClawdAttentionBubblePayload & { requireAction: false }))
      .then(action => {
        // The card left the screen (clicked, replaced, or timed out). Its own
        // dismissal timer must die with it, or it would fire later and pull
        // down whatever card is up by then — typically the activity strip.
        if (myTimer && noticeTimer === myTimer) cancelClawdNotice()
        // A notice needs no answer, but a click on it is still a shortcut: the
        // caller decides what "open" means (focus the window, open a session).
        if (action) onClick?.(action)
      })
      .catch(() => { /* the pet is gone; nothing left to clear */ })
    myTimer = setTimeout(() => {
      if (noticeTimer === myTimer) {
        noticeTimer = null
        noticeShownAt = 0
      }
      try { clawdInstance?.hideAttentionBubble() } catch { /* pet gone */ }
    }, ttl)
    noticeTimer = myTimer
    noticeShownAt = Date.now()
    return true
  } catch (err) {
    log.warn('showClawdNotice failed:', String(err))
    return false
  }
}

/**
 * Show a passive notice (boot greeting, finished turn, context warning).
 * Returns false when the pet cannot speak or an actionable bubble is already
 * on screen — a notice must never replace something the user still has to
 * answer. A notice blocked by that card is still written to the history
 * (`spoken: false`), just not shown: vanishing from both places is the one
 * outcome that leaves the user with no trace of what the pet wanted to say.
 * `replayClawdDeferredNotice` gives it its one chance on the bubble later.
 * The card disappears on its own after `ttlMs`; clicking it still resolves
 * `clickAction`, so "Open" remains available while it is visible.
 */
export function showClawdNotice(
  payload: ClawdAttentionBubblePayload,
  ttlMs = 7000,
  onClick?: (action: string | null) => void,
  options?: {
    userInitiated?: boolean
    /**
     * The caller shows an OS notification when this returns false (the
     * renderer's completion path does). If this notice was blocked, that
     * native notification already carries it, so it must never be replayed
     * later: the record is marked spoken, which is the store's "do not say it
     * again" signal. No new field or row is added.
     */
    nativeFallback?: boolean
  },
): boolean {
  if (!clawdInstance) return false
  if (isClawdBubblesHidden() || isClawdPetHidden()) return false
  // The live activity strip is not actionable, so a real notice may replace it.
  // So may another notice: two turns finishing 3 s apart should not produce one
  // pet card and one system toast. A real attention item must not be replaced.
  // It does not swallow the notice either: a blocked notice is still recorded,
  // with `spoken: false`, so the log can answer "what did the pet want to say?"
  if (isClawdAttentionActionable()) {
    const record = recordNoticeForHistory(payload, false)
    if (record) {
      // Keep the original card so the replay paints the same notice, not a
      // reconstruction of it. In memory: the log row is the durable record.
      blockedNoticePayloads.set(record.id, payload)
      if (options?.nativeFallback) {
        nativeCarriedNoticeIds.add(record.id)
        markClawdNoticesSpoken([record.id])
      }
    }
    return false
  }
  // A notice arriving while the pet is asleep would wake it for something the
  // user does not have to act on. Sleep and a timed silence are both explicit
  // "leave me alone". The exception is an answer the user just asked for by
  // acting on the pet itself: silence mutes background noise, not a reply.
  if (!options?.userInitiated && (isClawdDoNotDisturb() || isClawdQuietActive())) return false
  if (!displayNotice(payload, ttlMs, onClick)) return false
  recordNoticeForHistory(payload)
  return true
}

// ── Deferred notice replay ──────────────────────────
//
// A notice that arrived while an actionable card owned the bubble was stored
// with `spoken: false`. The attention queue calls `replayClawdDeferredNotice`
// at the one place it knows the bubble has become free — never from
// `hideClawdAttentionBubble()`, which also runs on retraction and shutdown.
// The rules are deliberately narrow: younger than five minutes, queue empty,
// no strip or newer notice on screen, once only.

/** An older blocked notice is history, not a courtesy. */
const NOTICE_REPLAY_FRESH_MS = 5 * 60 * 1000
/** A surface failure may be retried once at the next free moment, then stops. */
const NOTICE_REPLAY_MAX_ATTEMPTS = 2
/** A replayed notice keeps the ordinary notice lifetime. */
const NOTICE_REPLAY_TTL_MS = 7000
/** Bubble kinds a stored record can name; anything newer/unknown falls back. */
const REPLAY_BUBBLE_KINDS: ReadonlySet<string> = new Set<ClawdBubbleKind>([
  'system',
  'info',
  'success',
  'warning',
  'error',
  'quest',
  'approval',
  'clarification',
  'due',
  'review',
])

/** The original payload of a notice blocked in this run, keyed by record id. */
const blockedNoticePayloads = new Map<string, ClawdAttentionBubblePayload>()
/** Blocked notices an OS notification already carried: never replay those. */
const nativeCarriedNoticeIds = new Set<string>()
/**
 * Free-bubble moments that could not paint a replay (window gone, pet hidden,
 * asleep, silenced). In memory only, as H2 requires — never a store field.
 */
const replayAttempts = new Map<string, number>()
/** Notices a free moment deliberately passed over: never retried this run. */
const replaySettled = new Set<string>()

/**
 * Give one deferred notice its single turn on the bubble. Safe to call often:
 * it no-ops unless a blocked, still-fresh, never-replayed record is waiting and
 * the shared window is free. Called by the attention queue at the moment it
 * finds nothing left to show.
 */
export function replayClawdDeferredNotice(): void {
  try {
    replayDeferredNoticeOnce()
  } catch (err) {
    log.warn('Could not replay a deferred clawd notice:', String(err))
  }
}

function replayDeferredNoticeOnce(): void {
  if (!clawdInstance) return
  const now = Date.now()
  const fresh = listClawdNotices().filter(record =>
    record.spoken === false &&
    now - record.at < NOTICE_REPLAY_FRESH_MS &&
    !nativeCarriedNoticeIds.has(record.id),
  )
  if (fresh.length === 0) return

  // The activity strip is not a notice and must not be displaced. The moment
  // has passed; per H1 the record stays unspoken in the log, not queued.
  if (activityCardVisible) {
    settleDeferredNotices(fresh)
    return
  }

  // A notice already on the bubble and newer than this one wins. Never
  // overwrite it; the blocked record stays in the log.
  if (noticeTimer && noticeShownAt >= fresh[0].at) {
    settleDeferredNotices(fresh)
    return
  }

  const candidate = fresh.find(record =>
    !replaySettled.has(record.id) &&
    (replayAttempts.get(record.id) ?? 0) < NOTICE_REPLAY_MAX_ATTEMPTS,
  )
  if (!candidate) return

  // The quiet switches and a pet that cannot paint are a failed attempt, not a
  // silent skip: H2 allows exactly one more try at the next free moment.
  if (
    !isClawdAttentionAvailable() ||
    isClawdPetHidden() ||
    isClawdBubblesHidden() ||
    isClawdDoNotDisturb() ||
    isClawdQuietActive() ||
    isClawdAttentionActionable()
  ) {
    noteDeferredNoticeAttempt(candidate.id)
    return
  }

  const payload = blockedNoticePayloads.get(candidate.id) ?? replayPayloadFromRecord(candidate)
  if (!displayNotice(payload, NOTICE_REPLAY_TTL_MS, () => openReplayedNotice(candidate))) {
    noteDeferredNoticeAttempt(candidate.id)
    return
  }

  // It speaks exactly once. The newest blocked notice speaks; the others are
  // marked spoken without being shown, because the log already carries them
  // and a run of catch-up bubbles is not help.
  markClawdNoticesSpoken(fresh.map(record => record.id))
  for (const record of fresh) {
    blockedNoticePayloads.delete(record.id)
    replayAttempts.delete(record.id)
  }
  refreshOpenNoticeCenter()
}

function settleDeferredNotices(records: ClawdNoticeRecord[]): void {
  for (const record of records) replaySettled.add(record.id)
}

function noteDeferredNoticeAttempt(id: string): void {
  const attempts = Math.min(
    NOTICE_REPLAY_MAX_ATTEMPTS,
    (replayAttempts.get(id) ?? 0) + 1,
  )
  replayAttempts.set(id, attempts)
}

/**
 * The same card a notice would have painted, rebuilt from its log row. Used
 * when the process restarted between the block and the replay, when no
 * in-memory payload remains. The history row itself is unchanged; this only
 * decides how the one replay looks.
 */
function replayPayloadFromRecord(record: ClawdNoticeRecord): ClawdAttentionBubblePayload {
  const kind = (REPLAY_BUBBLE_KINDS.has(record.kind) ? record.kind : 'info') as ClawdBubbleKind
  const mode: ClawdAttentionBubblePayload['mode'] =
    kind === 'error' ? 'error'
      : kind === 'success' || kind === 'quest' ? 'done'
        : 'attention'
  const meta = noticeDetailRows(record.detail)
  return {
    kind,
    title: record.title,
    message: record.message,
    pill: kind.toUpperCase(),
    mode,
    lang: getClawdLanguage(),
    clickAction: 'open',
    typed: true,
    ...(meta ? { meta } : {}),
  }
}

/** `detail` is the painted meta rows, one `label: value` per line. */
function noticeDetailRows(detail?: string): ClawdBubbleMetaRow[] | undefined {
  if (!detail) return undefined
  const rows: ClawdBubbleMetaRow[] = []
  for (const line of detail.split('\n')) {
    if (!line.trim()) continue
    const at = line.indexOf(': ')
    if (at > 0) rows.push({ label: line.slice(0, at), value: line.slice(at + 2) })
    else rows.push({ label: '', value: line })
  }
  return rows.length > 0 ? rows : undefined
}

/**
 * A click on a replayed notice opens its conversation in the pet's chat
 * surface. A notice with no session (a system line, a card that was only
 * informational) lands in the notice log instead; both are pet surfaces, and a
 * surface that cannot open is a warning, never the AIPA window.
 */
function openReplayedNotice(record: ClawdNoticeRecord): void {
  if (record.sessionId && openClawdSessionRoute(record.sessionId)) return
  if (!openPetSurfaceRoute('notices')) {
    log.warn('replayed notice click: no pet surface could open')
  }
}

/**
 * Preview the HUD card: a quest-complete notice with meta rows, a finished
 * progress bar and the countdown strip. Used by the pet's tray menu and by
 * Settings so the skin can be seen without waiting for a background event.
 * Returns false when the pet cannot speak right now.
 */
export function showClawdTestNotice(): boolean {
  const ttl = 9000
  return showClawdNotice(
    {
      kind: 'quest',
      title: petT('noticeTestTitle'),
      message: petT('noticeTestBody'),
      pill: petT('noticeTestPill'),
      mode: 'done',
      lang: getClawdLanguage(),
      clickAction: 'open',
      typed: true,
      meta: [
        { label: 'SYSTEM', value: 'AIPA' },
        { label: 'HUD', value: 'v1' },
      ],
      progress: { value: 3, max: 3, label: 'LINK' },
      countdownMs: ttl,
    },
    ttl,
  )
}

/** Whether an attention bubble is currently on screen. */
export function isClawdAttentionBubbleVisible(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.isAttentionBubbleVisible()
  } catch {
    return false
  }
}

/**
 * Whether the card on screen is still waiting for an answer. A permission
 * prompt, a plan review or an elicitation is; a notice and the activity strip
 * are not, and either of those may be replaced by something newer.
 */
export function isClawdAttentionActionable(): boolean {
  if (!clawdInstance) return false
  try {
    return clawdInstance.isAttentionActionable()
  } catch {
    return false
  }
}

/**
 * Shut down the embedded clawd instance and clean up.
 * Called when the user disables clawd in settings or on app quit.
 */
export function shutdownClawdIntegration(): void {
  // Both task watchers outlive the windows they serve unless stopped here; a
  // relaunch would otherwise inherit a poll and a pending morning brief.
  stopClawdTaskBadge()
  stopClawdNoticeLamp()
  unsubscribeNoticeLamp?.()
  unsubscribeNoticeLamp = null
  stopClawdMorningBrief()
  releaseActivityCard()
  // Notice and boot timers outlive the instance. Left armed, they fire into
  // whatever pet is created next — a fast relaunch would have its first card
  // dismissed by a timer from the previous session.
  cancelClawdNotice()
  try {
    const { cancelClawdBootGreeting } = require('./clawd-notice-sources')
    cancelClawdBootGreeting()
  } catch { /* module not loaded in this build path */ }
  try {
    const { closeClawdNoticeCenter } = require('./clawd-notice-center') as {
      closeClawdNoticeCenter: () => void
    }
    closeClawdNoticeCenter()
  } catch { /* the log is not part of this build */ }
  try {
    const { closeClawdTaskBrief } = require('./clawd-task-brief') as {
      closeClawdTaskBrief: () => void
    }
    closeClawdTaskBrief()
  } catch { /* the brief is not part of this build */ }
  if (!clawdInstance) return
  try {
    if (globalThis.__clawdOnQuitHooks) {
      for (const hook of globalThis.__clawdOnQuitHooks) {
        try { hook() } catch { /* ignore */ }
      }
      globalThis.__clawdOnQuitHooks = []
    }
    const wins = clawdInstance.getWindows()
    if (wins?.hitWin && !wins.hitWin.isDestroyed()) wins.hitWin.destroy()
    if (wins?.win && !wins.win.isDestroyed()) wins.win.destroy()
    clawdInstance = null
    log.info('clawd integration shut down')
  } catch (err) {
    log.warn('shutdownClawdIntegration failed:', String(err))
  }
}

/**
 * Get the last initialization error (for debugging).
 */
export function getClawdInitError(): string | null {
  return clawdInitError
}

/**
 * Generate desktop pet submenu items for AIPA's main system tray menu.
 */
export function getClawdSubmenu(
  isZh: boolean,
  onMenuAction?: () => void
): MenuItemConstructorOptions {
  if (!clawdInstance || !clawdInstance.isRunning()) {
    return {
      label: isZh ? '桌面宠物 (Clawd)' : 'Desktop Pet (Clawd)',
      submenu: [
        {
          label: isZh ? '启动桌面宠物' : 'Launch Desktop Pet',
          click: () => {
            setPref('clawdEnabled' as any, true)
            // No window is fine: the pet boots without one and hand-offs
            // create it on demand.
            initClawdIntegration(
              mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : null,
            )
            onMenuAction?.()
          },
        },
      ],
    }
  }

  const isHidden = clawdInstance.isPetHidden()
  const isDnd = clawdInstance.isDoNotDisturb()
  const quietUntil = isClawdQuietActive() ? (getPref('petQuietUntil' as any) as number) : 0
  const currentSize = clawdInstance.getSize()
  const bubbleFollow = clawdInstance.getBubbleFollow()
  const soundMuted = clawdInstance.getSoundMuted()

  // The last few things the pet said, so a notice the user missed is still
  // reachable without a separate window. Clicking one reopens its session.
  // Five rows keep the menu usable beside the Clear item; the full history
  // lives in the notice log, which is always the first entry.
  const notices = listClawdNotices().slice(0, 5)
  const recentItems: MenuItemConstructorOptions[] = [
    {
      label: isZh ? '打开通知记录…' : 'Open Notice Log…',
      click: () => {
        // Hosted by default: the tray row opens the pet menu's notice panel.
        if (PANELS_IN_MENU && openClawdPetMenuPanel('notices')) return
        try {
          // Call-time require keeps this menu loadable in builds without a
          // notice centre, matching the pet menu's own openNotices().
          const { openClawdNoticeCenter } = require('./clawd-notice-center') as {
            openClawdNoticeCenter: () => boolean
          }
          openClawdNoticeCenter()
        } catch (err) {
          log.warn('Could not open notice log from the tray menu:', String(err))
        }
      },
    },
    ...notices.map(notice => ({
      label: `${new Date(notice.at).toLocaleTimeString()} · ${notice.title}`,
      click: () => {
        // A row names a notice, so its conversation (when it has one) opens in
        // the pet's chat surface; otherwise the notice log is its home.
        if (notice.sessionId && openClawdSessionRoute(notice.sessionId)) return
        if (!openPetSurfaceRoute('notices')) {
          log.warn('tray notice click: no pet surface could open')
        }
      },
    })),
  ]
  if (!notices.length) {
    recentItems.push({
      label: isZh ? '（暂无通知）' : '(no announcements yet)',
      enabled: false,
    })
  }

  const sizeOptions = [
    { label: isZh ? '微型 (5%)' : 'Tiny (5%)', size: 'P:5' },
    { label: isZh ? '小型 (8%)' : 'Small (8%)', size: 'P:8' },
    { label: isZh ? '中型 (10%)' : 'Medium (10%)', size: 'P:10' },
    { label: isZh ? '大型 (15%)' : 'Large (15%)', size: 'P:15' },
  ]

  return {
    label: isZh ? '桌面宠物 (Clawd)' : 'Desktop Pet (Clawd)',
    submenu: [
      {
        label: isHidden ? (isZh ? '显示桌宠' : 'Show Pet') : (isZh ? '隐藏桌宠' : 'Hide Pet'),
        click: () => {
          clawdInstance?.toggleVisibility()
          onMenuAction?.()
        },
      },
      {
        label: isDnd ? (isZh ? '唤醒桌宠' : 'Wake Up Pet') : (isZh ? '让桌宠休眠 (免打扰)' : 'Sleep (Do Not Disturb)'),
        click: () => {
          clawdInstance?.toggleDoNotDisturb()
          onMenuAction?.()
        },
      },
      {
        label: quietUntil > 0
          ? (isZh
              ? `静默中 · 至 ${new Date(quietUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : `Silenced · until ${new Date(quietUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
          : (isZh ? '临时静默…' : 'Silence For…'),
        submenu: [
          {
            label: isZh ? '30 分钟' : '30 minutes',
            click: () => { setClawdQuietMinutes(30); onMenuAction?.() },
          },
          {
            label: isZh ? '1 小时' : '1 hour',
            click: () => { setClawdQuietMinutes(60); onMenuAction?.() },
          },
          {
            label: isZh ? '3 小时' : '3 hours',
            click: () => { setClawdQuietMinutes(180); onMenuAction?.() },
          },
          {
            label: isZh ? '恢复提醒' : 'Resume alerts',
            enabled: quietUntil > 0,
            click: () => { setClawdQuietMinutes(0); onMenuAction?.() },
          },
        ],
      },
      { type: 'separator' },
      {
        label: isZh ? '宠物大小' : 'Pet Size',
        submenu: sizeOptions.map(opt => ({
          label: opt.label,
          type: 'radio' as const,
          checked: currentSize === opt.size,
          click: () => {
            clawdInstance?.setSize(opt.size)
            onMenuAction?.()
          },
        })),
      },
      {
        label: isZh ? '气泡提示跟随' : 'Bubble Follows Pet',
        type: 'checkbox' as const,
        checked: bubbleFollow,
        click: (item) => {
          clawdInstance?.setBubbleFollow(item.checked)
          onMenuAction?.()
        },
      },
      {
        label: isZh ? '静音音效' : 'Mute Sound Effects',
        type: 'checkbox' as const,
        checked: soundMuted,
        click: (item) => {
          clawdInstance?.setSoundMuted(item.checked)
          onMenuAction?.()
        },
      },
      {
        label: isZh ? '测试提示气泡' : 'Test Announcement',
        click: () => {
          showClawdTestNotice()
        },
      },
      {
        label: isZh ? '最近的通知' : 'Recent Announcements',
        submenu: [
          ...recentItems,
          { type: 'separator' as const },
          {
            label: isZh ? '清空通知记录' : 'Clear Announcement History',
            enabled: notices.length > 0,
            click: () => {
              clearClawdNotices()
              onMenuAction?.()
            },
          },
        ],
      },
      { type: 'separator' },
      {
        label: isZh ? '重置位置 (回到右下角)' : 'Reset Position to Bottom Right',
        click: () => {
          clawdInstance?.resetPosition()
        },
      },
      {
        label: isZh ? '桌宠详细设置...' : 'Pet Settings...',
        click: () => {
          clawdInstance?.openSettings()
        },
      },
      { type: 'separator' },
      {
        label: isZh ? '关闭桌宠' : 'Close Desktop Pet',
        click: () => {
          setPref('clawdEnabled' as any, false)
          shutdownClawdIntegration()
          onMenuAction?.()
        },
      },
    ],
  }
}
