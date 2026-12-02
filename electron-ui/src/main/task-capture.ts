/**
 * task-capture — the pet's one-line "get this out of my head" bar.
 *
 * It is deliberately a separate window and page from the ASK bar: asking runs
 * a turn, capturing files a task, and the two jobs must not grow into each
 * other. Shape follows `quick-command.ts` for the same reasons: the window is
 * created on demand and destroyed on close (a hidden window would keep a GPU
 * surface and keep answering IPC), it anchors beside the pet and is clamped to
 * that display's work area, and blur is click-away after a short arm.
 *
 * Saving goes straight to the main-side task store. The renderer never sees a
 * task id or a path; it sends one line, and this module decides what a task is.
 * The store's own validation is the only gate, so the bar can report the real
 * failure instead of a generic "something went wrong".
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { createTask, type TaskRepeat, type TaskView } from './tasks/task-store'
import { normalizeRepeatEvery } from './tasks/task-repeat'
import { refreshClawdTaskBadge } from './clawd-task-badge'
import { getClawdLanguage, showClawdNotice, withClawdMainWindow, withExistingClawdMainWindow } from './clawd-integration'
import type { IpcMainEvent, IpcMainInvokeEvent, Rectangle } from 'electron'

const WIDTH = 368
/**
 * Head, one field, the always-visible due/repeat row, the footer and shadow
 * padding. The row used to appear only after the line parsed a day or a
 * cadence, so the empty bar opened without it; now both rows rest under the
 * field and the base height holds them. This is the parsed-sentence height the
 * bar already opened at (146 + a 29 px row), and the taller clawd skin fits
 * inside the same slack.
 */
const HEIGHT = 175
/**
 * Ceiling on how much taller the remembered-titles strip may make the bar.
 * Five rows plus the gap above them come to ~147 px; the slack covers the
 * rounded skin. The page measures the real block, this is only the backstop.
 */
const MAX_EXTRA_HEIGHT = 200
const EDGE_MARGIN = 8
const PET_GAP = 10
// A local page either loads or it does not; this only guards the ready
// handshake so a renderer that never reports back cannot leave an invisible,
// focused window over the desktop.
const REVEAL_TIMEOUT_MS = 900
// The bar is revealed after it painted. A blur in the first moment is the owner
// window losing activation, not the user clicking away.
const BLUR_ARM_MS = 250
// The same ceiling the store enforces. A longer line is kept up to here rather
// than refused: the point of the bar is not to make the user edit a title.
const TASK_TITLE_MAX = 200
// Recall is a convenience, not a log: twenty lines is enough to bring back the
// thought you filed yesterday without turning the bar into a task list.
const HISTORY_LIMIT = 20
/** Private to the pet; never leaves the machine. */
const HISTORY_FILE = 'task-capture-history.json'
/** The notice is a confirmation, not the task list; it clips a long title. */
const NOTICE_TITLE_MAX = 120
const NOTICE_TTL_MS = 6000
// Let the bar's focus hand-back settle before the notice window is first shown.
const NOTICE_REVEAL_DELAY_MS = 120
const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'
const isLinux = process.platform === 'linux'
const WIN_TOPMOST_LEVEL = 'pop-up-menu'
const LINUX_WINDOW_TYPE = 'toolbar'

/**
 * The capture strings in the pet's own language. The standalone bar gets them
 * through its context; a hosted panel may open before the factory has ever
 * built that context, so the module can also speak for itself. Both read the
 * same `taskCapture*` keys from the pet's string table, so the two surfaces
 * cannot drift into two vocabularies.
 */
const { createTranslator } = require('./clawd/src/i18n') as {
  createTranslator: (getLang: () => string) => (key: string) => string
}
const captureT = createTranslator(() => {
  try { return getClawdLanguage() || 'en' } catch { return 'en' }
})

function localizedCaptureLabels(): TaskCaptureLabels {
  return {
    eyebrow: captureT('taskCaptureEyebrow'),
    placeholder: captureT('taskCapturePlaceholder'),
    save: captureT('taskCaptureSave'),
    cancel: captureT('taskCaptureCancel'),
    empty: captureT('taskCaptureEmpty'),
    failed: captureT('taskCaptureFailed'),
    stayHint: captureT('taskCaptureStayHint'),
    savedInline: captureT('taskCaptureSavedInline'),
    savedTitle: captureT('taskCaptureSavedTitle'),
    savedPill: captureT('taskCaptureSavedPill'),
    dueLabel: captureT('taskCaptureDueLabel'),
    dueClear: captureT('taskCaptureDueClear'),
    duePresets: captureT('taskCaptureDuePresets'),
    dueToday: captureT('taskCaptureDueToday'),
    dueTomorrow: captureT('taskCaptureDueTomorrow'),
    dueNextWeek: captureT('taskCaptureDueNextWeek'),
    repeatLabel: captureT('taskCaptureRepeatLabel'),
    repeatNone: captureT('taskCaptureRepeatNone'),
    repeatDaily: captureT('taskCaptureRepeatDaily'),
    repeatWeekly: captureT('taskCaptureRepeatWeekly'),
    repeatMonthly: captureT('taskCaptureRepeatMonthly'),
    repeatEveryDays: captureT('taskCaptureRepeatEveryDays'),
    repeatEveryWeeks: captureT('taskCaptureRepeatEveryWeeks'),
    repeatEveryMonths: captureT('taskCaptureRepeatEveryMonths'),
    repeatOtherWeek: captureT('taskCaptureRepeatOtherWeek'),
    repeatPresets: captureT('taskCaptureRepeatPresets'),
  }
}

/** Saved capture titles live beside the task store, newest first. */
function historyPath(): string {
  return path.join(app.getPath('userData'), HISTORY_FILE)
}

/**
 * Any I/O or parse failure is "no history": a corrupt file must never keep the
 * bar from opening, and the next saved capture rewrites it.
 */
function loadHistory(): string[] {
  let raw: string
  try {
    raw = fs.readFileSync(historyPath(), 'utf-8')
  } catch {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const entries: string[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      // Stored titles were normalized on the way in; normalize again so a
      // hand-edited or older file cannot put control whitespace in the bar.
      const title = normalizeTitle(item)
      if (!title || seen.has(title)) continue
      seen.add(title)
      entries.push(title)
      if (entries.length >= HISTORY_LIMIT) break
    }
    return entries
  } catch {
    return []
  }
}

/**
 * The menu window currently allowed to host the capture panel, and how an
 * action that would have closed the standalone bar returns to the icon
 * column instead. One host at a time, like the other hosted panels.
 */
interface CaptureHost {
  webContents: Electron.WebContents
  onClose: () => void
}
let captureHost: CaptureHost | null = null

interface CaptureLoadPayload {
  lang: string
  theme: 'sao' | 'clawd'
  labels: TaskCaptureLabels
  history: string[]
}

interface CaptureRuntime {
  api: {
    open: () => boolean
    close: (restoreFocus?: boolean) => void
    isOpen: () => boolean
    cleanup: () => void
    getWindow: () => BrowserWindow | null
  }
  setContext: (next: TaskCaptureContext) => void
  dispatch: {
    ready: (event: IpcMainEvent) => void
    save: (
      event: IpcMainEvent,
      raw: unknown,
      rawDue: unknown,
      rawRepeat: unknown,
      rawStay: unknown,
      rawRepeatEvery: unknown,
    ) => void
    close: (event: IpcMainEvent) => void
    focus: (event: IpcMainEvent) => void
    resize: (event: IpcMainEvent, raw: unknown) => void
    load: (event: IpcMainEvent | IpcMainInvokeEvent) => CaptureLoadPayload | null
  }
}
let captureRuntime: CaptureRuntime | null = null
let captureIpcReady = false

/**
 * A context for a runtime created by the host before the factory has built the
 * real one. The save path only needs labels and a language; opening the
 * standalone bar is impossible without a pet window, which is exactly what
 * `win: null` says.
 */
function createHostContext(): TaskCaptureContext {
  return {
    win: null,
    getNearestWorkArea: () => ({ x: 0, y: 0, width: 0, height: 0 }),
    getHitRectScreen: () => null,
    getLang: () => {
      try { return getClawdLanguage() || 'en' } catch { return 'en' }
    },
    getLabels: () => localizedCaptureLabels(),
    getTheme: () => 'sao',
  }
}

/**
 * The channels are registered once for the app's lifetime. The factory may not
 * have built its instance yet when the pet menu hosts the panel, so the
 * handlers dispatch to whichever runtime exists rather than being owned by a
 * particular instance. `task-capture-load` is the one hosted-only channel: it
 * answers the panel with the same labels/language/history the standalone page
 * receives through `task-capture-show`.
 */
function ensureCaptureIpc(): void {
  if (captureIpcReady) return
  captureIpcReady = true
  ipcMain.on('task-capture-ready', (event) => { captureRuntime?.dispatch.ready(event) })
  ipcMain.on('task-capture-save', (event, raw, rawDue, rawRepeat, rawStay, rawRepeatEvery) => {
    captureRuntime?.dispatch.save(event, raw, rawDue, rawRepeat, rawStay, rawRepeatEvery)
  })
  ipcMain.on('task-capture-close', (event) => { captureRuntime?.dispatch.close(event) })
  ipcMain.on('task-capture-focus', (event) => { captureRuntime?.dispatch.focus(event) })
  ipcMain.on('task-capture-resize', (event, raw) => { captureRuntime?.dispatch.resize(event, raw) })
  ipcMain.handle('task-capture-load', (event) => {
    if (captureRuntime) return captureRuntime.dispatch.load(event)
    return {
      lang: (() => { try { return getClawdLanguage() || 'en' } catch { return 'en' } })(),
      theme: 'sao' as const,
      labels: localizedCaptureLabels(),
      history: loadHistory(),
    }
  })
}

/**
 * Admit one menu window as a capture host. Called when the pet menu opens,
 * before its page can mount the panel. `onClose` is how an action that would
 * have destroyed the standalone bar (Enter, Escape, the orb) returns to the
 * icon column instead. The standalone window keeps its own path untouched.
 */
export function setClawdTaskCaptureHost(webContents: Electron.WebContents, onClose: () => void): void {
  ensureCaptureIpc()
  captureHost = { webContents, onClose }
  if (!captureRuntime) captureRuntime = createCapture(createHostContext())
}

/** Release the host. Safe to call with a window that has already gone. */
export function clearClawdTaskCaptureHost(webContents?: Electron.WebContents): void {
  if (!webContents || (captureHost && captureHost.webContents === webContents)) captureHost = null
}

export interface TaskCaptureLabels {
  eyebrow: string
  placeholder: string
  save: string
  cancel: string
  empty: string
  failed: string
  /** Footer hint for Shift+Enter, which files the line and keeps the bar up. */
  stayHint: string
  /** The in-bar confirmation a stay-save leaves where the chips were. */
  savedInline: string
  savedTitle: string
  savedPill: string
  dueLabel: string
  dueClear: string
  /** The chip's date is a guess: it opens a strip of these three days. */
  duePresets: string
  dueToday: string
  dueTomorrow: string
  dueNextWeek: string
  /** The cadence chip and its five-row strip. */
  repeatLabel: string
  repeatNone: string
  repeatDaily: string
  repeatWeekly: string
  repeatMonthly: string
  /** Interval labels behind `{n}` ("every 3 days") and the weekly ×2 phrase. */
  repeatEveryDays: string
  repeatEveryWeeks: string
  repeatEveryMonths: string
  repeatOtherWeek: string
  repeatPresets: string
}

export interface TaskCaptureContext {
  /** The pet's BrowserWindow, used as the anchor and the focus fallback. */
  win: BrowserWindow | null
  getNearestWorkArea: (cx: number, cy: number) => Rectangle
  getHitRectScreen: (bounds: Rectangle) => { left: number; top: number; right: number; bottom: number } | null
  getLang: () => string
  getLabels: () => TaskCaptureLabels
  getTheme: () => string
  guardAlwaysOnTop?: (w: BrowserWindow) => void
  reapplyMacVisibility?: () => void
  hideFromTaskbar?: (w: BrowserWindow) => void
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function cleanErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.replace(/^[A-Za-z]*Error:\s*/, '').trim()
}

/**
 * One line, no control whitespace, bounded by the store's title cap. Trimming
 * here is what makes a whitespace-only submit empty; the store would otherwise
 * keep the spaces as a title.
 */
function normalizeTitle(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= TASK_TITLE_MAX) return collapsed
  return collapsed.slice(0, TASK_TITLE_MAX).trimEnd()
}

/**
 * The page resolves the due day itself, but the boundary is still a gate: an
 * explicit day now rides with the capture even when the typed line says
 * nothing about it, so a malformed one must refuse the write instead of being
 * dropped behind the user's back. The check mirrors the task brief's defer
 * day: a real calendar day in this machine's local calendar, or null/absent
 * for "no due day". A hand-made IPC call cannot widen what the store accepts.
 */
const DUE_ON_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/

type DueOnArg = { ok: true; value: string | undefined } | { ok: false }

function normalizeDueOn(raw: unknown): DueOnArg {
  if (raw === null || raw === undefined) return { ok: true, value: undefined }
  if (typeof raw !== 'string') return { ok: false }
  const match = DUE_ON_SHAPE.exec(raw)
  if (!match) return { ok: false }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 2000 || year > 2100) return { ok: false }
  // Local parts, not UTC: `dueOn` is the user's calendar day, and the page
  // resolved it from `new Date(y, m - 1, d)` on this machine.
  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return { ok: false }
  return { ok: true, value: raw }
}

const REPEAT_VALUES: readonly TaskRepeat[] = ['daily', 'weekly', 'monthly']

/**
 * The page offers only the store's three cadences, but a bad sender still
 * reaches this boundary. An unknown value is dropped like a malformed day:
 * the capture is the point, the cadence is the bonus. Absent stays absent —
 * on create the store reads that as a one-off, while null would be a clear.
 */
function normalizeRepeatArg(raw: unknown): TaskRepeat | undefined {
  return typeof raw === 'string' && (REPEAT_VALUES as readonly string[]).includes(raw)
    ? raw as TaskRepeat
    : undefined
}

function clipText(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max).trimEnd()}…`
}

/**
 * Build one capture runtime. The default export below keeps a single runtime
 * for the app's lifetime and lets the factory's real context replace the
 * host-only one when the standalone window path is first used.
 */
function createCapture(initialCtx: TaskCaptureContext): CaptureRuntime {
  let ctx = initialCtx
  let barWin: BrowserWindow | null = null
  let previousFocus: BrowserWindow | null = null
  let revealTimer: NodeJS.Timeout | null = null
  let blurArmedAt = 0
  /** Current window height: the no-list height unless the strip asked for room. */
  let barHeight = HEIGHT
  /**
   * What the OS actually made of `HEIGHT` on creation. Windows has been seen
   * to hand back two pixels more for a transparent frameless window; shrinking
   * must return to that exact size, not to the requested constant.
   */
  let baseHeight = HEIGHT
  /** Saved capture titles, newest first. Reloaded at every open. */
  let history: string[] = []

  /**
   * Newest-first on disk. tmp+rename means a crash mid-write cannot truncate
   * the file; a failed write loses this line but never throws into the save
   * the user just made.
   */
  function persistHistory(entries: string[]): void {
    let tmp = ''
    try {
      const file = historyPath()
      tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(entries), 'utf-8')
      fs.renameSync(tmp, file)
    } catch (err) {
      if (tmp) {
        try { fs.unlinkSync(tmp) } catch { /* never created */ }
      }
      console.warn('Clawd: task capture history write failed:', cleanErrorText(err))
    }
  }

  function rememberCapture(title: string): void {
    const text = normalizeTitle(title)
    if (!text) return
    const next: string[] = [text]
    for (const entry of history) {
      if (entry === text) continue
      next.push(entry)
      if (next.length >= HISTORY_LIMIT) break
    }
    history = next
    persistHistory(next)
  }

  function isOpen(): boolean {
    return !!(barWin && !barWin.isDestroyed() && barWin.isVisible())
  }

  /**
   * The standalone bar first, the hosting menu second. A hosted panel has no
   * window of its own, so its confirmation and refusal lines travel to the menu
   * that paints it on the same channels the standalone page hears.
   */
  function sendToBar(channel: string, data: Record<string, unknown>): void {
    let target: Electron.WebContents | null = null
    if (barWin && !barWin.isDestroyed()) target = barWin.webContents
    else if (captureHost && !captureHost.webContents.isDestroyed()) target = captureHost.webContents
    if (!target) return
    try {
      target.send(channel, data)
    } catch {
      // The window went away between the guard and the send.
    }
  }

  /**
   * Above the pet's visible sprite when there is room, below it when there is
   * not, and beside it only when the vertical band cannot fit at all. The
   * result is always clamped to the work area of the pet's display: a pet near
   * a monitor edge must not get half a text field.
   */
  function computeBounds(height = HEIGHT): Rectangle | null {
    if (!ctx.win || ctx.win.isDestroyed()) return null
    const boxHeight = Math.max(HEIGHT, Math.round(height))
    const bounds = ctx.win.getBounds()
    const hit = typeof ctx.getHitRectScreen === 'function' ? ctx.getHitRectScreen(bounds) : null
    const left = hit ? hit.left : bounds.x
    const top = hit ? hit.top : bounds.y
    const right = hit ? hit.right : bounds.x + bounds.width
    const bottom = hit ? hit.bottom : bounds.y + bounds.height
    const cx = Math.round((left + right) / 2)
    const cy = Math.round((top + bottom) / 2)
    const wa = ctx.getNearestWorkArea(cx, cy)
    const minX = wa.x + EDGE_MARGIN
    const maxX = wa.x + wa.width - WIDTH - EDGE_MARGIN
    const minY = wa.y + EDGE_MARGIN
    const maxY = wa.y + wa.height - boxHeight - EDGE_MARGIN
    let x = clamp(Math.round(cx - WIDTH / 2), minX, maxX)
    let y: number | null = null

    const above = top - boxHeight - PET_GAP
    if (above >= minY) {
      y = above
    } else {
      const below = bottom + PET_GAP
      if (below <= maxY) y = below
    }
    if (y === null) {
      // No vertical room: place the bar beside the pet, right first.
      const rightX = right + PET_GAP
      if (rightX <= maxX) {
        x = rightX
        y = clamp(Math.round(cy - boxHeight / 2), minY, maxY)
      } else {
        x = clamp(left - WIDTH - PET_GAP, minX, maxX)
        y = clamp(Math.round(cy - boxHeight / 2), minY, maxY)
      }
    }
    // Electron centers a window whose x/y are fractional instead of honoring
    // the position, and the pet's hit rect is measured in fractional pixels.
    // Round both axes before they cross into BrowserWindow.
    return {
      x: Math.round(x),
      y: Math.round(clamp(y, minY, maxY)),
      width: WIDTH,
      height: boxHeight,
    }
  }

  /** The work area of the display under the pet, and how tall a bar may get. */
  function maxBarHeight(): number {
    if (!ctx.win || ctx.win.isDestroyed()) return HEIGHT
    const bounds = ctx.win.getBounds()
    const hit = typeof ctx.getHitRectScreen === 'function' ? ctx.getHitRectScreen(bounds) : null
    const cx = Math.round(hit ? (hit.left + hit.right) / 2 : bounds.x + bounds.width / 2)
    const cy = Math.round(hit ? (hit.top + hit.bottom) / 2 : bounds.y + bounds.height / 2)
    const wa = ctx.getNearestWorkArea(cx, cy)
    return Math.max(HEIGHT, wa.height - EDGE_MARGIN * 2)
  }

  function reveal(): void {
    if (!barWin || barWin.isDestroyed() || barWin.isVisible()) return
    clearRevealTimer()
    const focused = BrowserWindow.getFocusedWindow()
    previousFocus = focused && focused !== barWin ? focused : null
    // Applied before the first show: on Windows a transparent, focusable window
    // otherwise gets a taskbar button for the fraction of a second it is up.
    if (typeof ctx.hideFromTaskbar === 'function') ctx.hideFromTaskbar(barWin)
    barWin.show()
    barWin.focus()
    blurArmedAt = Date.now() + BLUR_ARM_MS
    if (isWin) barWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL)
    if (typeof ctx.reapplyMacVisibility === 'function') ctx.reapplyMacVisibility()
  }

  /**
   * Destroy the bar. `restoreFocus` is what keeps dismissing the bar from
   * handing the keyboard to AIPA: the window that owned focus when the bar
   * opened gets it back, and only when there was none does the pet take it.
   */
  function close(restoreFocus = true): void {
    clearRevealTimer()
    blurArmedAt = 0
    barHeight = HEIGHT
    baseHeight = HEIGHT
    const win = barWin
    barWin = null
    if (win && !win.isDestroyed()) {
      try { win.destroy() } catch (err) {
        console.warn('Clawd: task capture destroy failed:', cleanErrorText(err))
      }
    }
    const restore = previousFocus
    previousFocus = null
    if (!restoreFocus) return
    const restoreTarget = restore && !restore.isDestroyed() && restore.isVisible()
      ? restore
      : (ctx.win && !ctx.win.isDestroyed() && ctx.win.isVisible() ? ctx.win : null)
    if (restoreTarget) {
      try { restoreTarget.focus() } catch { /* window may be on its way out */ }
    }
  }

  /**
   * Close the hosted surface: reset the same per-open state `close()` resets,
   * then hand the slot back to the icon column. No window is destroyed because
   * there is none — the menu owns the surface.
   */
  function closeHostSurface(): void {
    clearRevealTimer()
    blurArmedAt = 0
    barHeight = HEIGHT
    baseHeight = HEIGHT
    previousFocus = null
    const host = captureHost
    if (!host || host.webContents.isDestroyed()) return
    try { host.onClose() } catch (err) {
      console.warn('Clawd: could not close the hosting menu:', cleanErrorText(err))
    }
  }

  /**
   * Open the bar. Already open means "bring it back", not "close it": the
   * shortcut is a way to capture, not a toggle that can silently swallow a
   * half-typed task.
   */
  function open(): boolean {
    if (barWin && !barWin.isDestroyed()) {
      if (!barWin.isVisible()) {
        reveal()
      } else {
        barWin.focus()
      }
      sendToBar('task-capture-focus', {})
      return true
    }
    if (!ctx.win || ctx.win.isDestroyed()) return false

    history = loadHistory()
    // Every open starts at the no-list geometry. The page asks for more only
    // when it has titles to show, and it asks before the reveal handshake.
    barHeight = HEIGHT
    const bounds = computeBounds()
    if (!bounds) return false
    let labels: TaskCaptureLabels
    try {
      labels = ctx.getLabels()
    } catch (err) {
      console.warn('Clawd: task capture labels failed:', cleanErrorText(err))
      return false
    }

    try {
      barWin = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        alwaysOnTop: !isMac,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        focusable: true,
        ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
        ...(isMac ? { type: 'panel', roundedCorners: false } : {}),
        webPreferences: {
          preload: path.join(__dirname, 'clawd', 'src', 'preload-task-capture.js'),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      })
    } catch (err) {
      barWin = null
      console.warn('Clawd: task capture window creation failed:', cleanErrorText(err))
      return false
    }

    baseHeight = barWin.getBounds().height
    barHeight = baseHeight
    if (isWin) barWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL)
    if (isLinux) barWin.setSkipTaskbar(true)
    if (typeof ctx.guardAlwaysOnTop === 'function') ctx.guardAlwaysOnTop(barWin)

    barWin.on('blur', () => {
      // Click-away dismisses the bar. There is no in-flight save to protect:
      // the store write is synchronous and closes the bar itself.
      if (Date.now() < blurArmedAt) return
      close(false)
    })
    barWin.on('closed', () => {
      clearRevealTimer()
      barWin = null
      previousFocus = null
    })

    barWin.webContents.once('did-finish-load', () => {
      if (!barWin || barWin.isDestroyed()) return
      sendToBar('task-capture-show', {
        lang: ctx.getLang(),
        theme: ctx.getTheme() === 'clawd' ? 'clawd' : 'sao',
        labels,
        // Newest first. The page walks it locally; a stale copy dies with the
        // window, and a fresh save is only ever read back on the next open.
        history: history.slice(),
      })
    })
    barWin.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false) return
      close()
    })
    barWin.webContents.on('render-process-gone', () => close())

    barWin.loadFile(path.join(__dirname, 'clawd', 'src', 'task-capture.html'))

    // If the page never reports that it painted, showing it would leave an
    // invisible window that still swallows clicks and the keyboard.
    revealTimer = setTimeout(() => close(false), REVEAL_TIMEOUT_MS)
    revealTimer.unref?.()
    return true
  }

  function clearRevealTimer(): void {
    if (!revealTimer) return
    clearTimeout(revealTimer)
    revealTimer = null
  }

  function isHostSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return !!captureHost && !captureHost.webContents.isDestroyed() &&
      event.sender === captureHost.webContents
  }

  function isSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    if (barWin && !barWin.isDestroyed() &&
        BrowserWindow.fromWebContents(event.sender) === barWin) return true
    return isHostSender(event)
  }

  function showBarError(message: string, kind: 'error' | 'empty'): void {
    sendToBar('task-capture-error', { message, kind })
  }

  /**
   * Tell an open AIPA that the store changed, without taking focus. The store
   * was written here, in main, so no IPC mutation broadcasted it; the list, the
   * counts and the pet's badge would otherwise keep the copy they read before
   * the capture. The stay path needs this most: the bar keeps the keyboard, so
   * nothing else in the app is going to notice the new tasks until the user
   * switches to AIPA by hand.
   */
  function notifyTasksChanged(): void {
    // A capture from the pet can happen with AIPA closed; the broadcast must
    // not create a window merely to tell an absent renderer about the write.
    withExistingClawdMainWindow(win => {
      if (!win.isDestroyed()) win.webContents.send('tasks:changed')
    })
  }

  /**
   * Focus AIPA and open the Tasks view. The store was written from main, not
   * through the IPC broadcast, so the open list is told before the view
   * switches; otherwise the task the notice just announced could be missing
   * from the list it opens.
   */
  function focusTasks(): void {
    withClawdMainWindow(win => {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('tasks:changed')
      win.webContents.send('menu:openTasks')
    })
  }

  /**
   * Focus AIPA and hand it the task just filed. This is the same hand-off the
   * pet's brief uses for a row: `menu:openTask` carries only the id, and the
   * renderer resolves the record itself (its latest conversation, or the
   * record on the Tasks view when no turn has run yet). Returns false when the
   * hand-off could not be delivered, which is the one case that falls through
   * to the list.
   */
  function focusTask(taskId: string): boolean {
    let handedOff = false
    withClawdMainWindow(win => {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      try {
        // The store was written from main, not through the IPC broadcast, so
        // the open list hears about the new task before the record opens.
        win.webContents.send('tasks:changed')
        win.webContents.send('menu:openTask', taskId)
        handedOff = true
      } catch {
        // The window went away between the guard and the send; the caller's
        // fallback makes one fresh attempt at the Tasks view.
      }
    })
    return handedOff
  }

  function openSavedTask(taskId: string): void {
    if (!focusTask(taskId)) focusTasks()
    try { refreshClawdTaskBadge() } catch { /* pet gone */ }
  }

  function announceSaved(task: TaskView): void {
    let labels: TaskCaptureLabels
    try {
      labels = ctx.getLabels()
    } catch {
      // The save happened; a missing translation cannot undo it. The task is
      // in the store and the notice simply does not speak.
      return
    }
    // The bar hands the keyboard back before this runs. That focus change is
    // an OS round-trip: creating and showing a second top-level window in the
    // same tick can leave it created but never painted. One beat later the
    // owner window is settled and the notice's first show sticks.
    const timer = setTimeout(() => {
      showClawdNotice(
        {
          kind: 'success',
          title: labels.savedTitle,
          message: clipText(task.title, NOTICE_TITLE_MAX),
          pill: labels.savedPill,
          mode: 'done',
          lang: ctx.getLang(),
          clickAction: 'open',
          typed: true,
        },
        NOTICE_TTL_MS,
        action => {
          // The confirmation points at the task it just made, not merely at
          // the list it will appear in.
          if (action) openSavedTask(task.id)
        },
        // The user just pressed Enter on this bar. A confirmation may speak
        // while the pet is silenced or asleep; the gate exists to mute
        // background noise, not to swallow the answer to a click.
        { userInitiated: true },
      )
    }, NOTICE_REVEAL_DELAY_MS)
    timer.unref?.()
  }

  function handleSave(
    event: IpcMainEvent,
    raw: unknown,
    rawDue: unknown,
    rawRepeat: unknown,
    rawStay: unknown,
    rawRepeatEvery: unknown,
  ): void {
    if (!isSender(event)) return
    let labels: TaskCaptureLabels
    try {
      labels = ctx.getLabels()
    } catch {
      return
    }
    const title = normalizeTitle(raw)
    if (!title) {
      showBarError(labels.empty, 'empty')
      return
    }

    // Refuse a malformed explicit day before the store is touched: the page
    // resolved it, so a bad one is a page bug or a hand-made call, and neither
    // may file the line under a day nobody chose.
    const due = normalizeDueOn(rawDue)
    if (!due.ok) {
      showBarError(labels.failed, 'error')
      return
    }

    const repeat = normalizeRepeatArg(rawRepeat)
    // The page may send no interval, a number or null; only an integer 2..99
    // reaches the store, which validates again and drops it without a cadence.
    const repeatEvery = normalizeRepeatEvery(rawRepeatEvery)
    let result: ReturnType<typeof createTask>
    try {
      // The store is the calendar gate: a day this boundary lets through but
      // the store refuses surfaces as the bar's normal failed-save reason.
      // `repeat` is spread in only when set, so a one-off is an absent field.
      result = createTask({
        title,
        dueOn: due.value,
        ...(repeat ? { repeat } : {}),
        ...(repeatEvery !== null ? { repeatEvery } : {}),
      })
    } catch (err) {
      const detail = cleanErrorText(err)
      showBarError(detail ? `${labels.failed}: ${detail}` : labels.failed, 'error')
      return
    }
    if (!result.ok) {
      // Lead with what happened in the user's language; the store's message
      // ("The task folder could not be created") is the detail, not the whole
      // sentence. The bar stays up so the typed title is not lost.
      const detail = result.error.trim()
      showBarError(detail ? `${labels.failed}: ${detail}` : labels.failed, 'error')
      return
    }

    // Remember the line before the window goes away. Every refusal above
    // (empty, whitespace-only, store failure) returned before this point, so a
    // line that did not become a task is never offered as a recall.
    rememberCapture(title)

    // Shift+Enter: the line is filed, but the bar stays for the next one. The
    // page clears itself only on this answer, so a refused write kept the text;
    // and no pet notice is shown, because the confirmation lives in the bar.
    if (rawStay === true) {
      // The page's walk is local. Hand it the list main now holds so ↑ recalls
      // the line filed a moment ago instead of the copy from the open.
      sendToBar('task-capture-saved', { history: history.slice() })
      // The bar stays in front; an open Tasks view would otherwise not learn
      // about this entry until some other mutation broadcasted a change.
      notifyTasksChanged()
      return
    }

    // Saved. The bar has done its job; the notice carries the confirmation and
    // the way into the task it just created. A hosted save closes the surface
    // through the menu (back to the icon column), never by destroying a window
    // the menu owns.
    if (isHostSender(event)) closeHostSurface()
    else close(true)
    announceSaved(result.task)
  }

  const handleReady = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    // A hosted panel has no window to reveal; the menu has already sized and
    // shown itself before mounting the panel.
    reveal()
  }
  const handleSaveEvent = (
    event: IpcMainEvent,
    raw: unknown,
    rawDue: unknown,
    rawRepeat: unknown,
    rawStay: unknown,
    rawRepeatEvery: unknown,
  ) => {
    if (!isSender(event)) return
    handleSave(event, raw, rawDue, rawRepeat, rawStay, rawRepeatEvery)
  }
  const handleClose = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    if (isHostSender(event)) {
      closeHostSurface()
      return
    }
    close()
  }
  const handleFocus = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    if (isHostSender(event)) {
      if (captureHost && !captureHost.webContents.isDestroyed()) captureHost.webContents.focus()
      return
    }
    if (barWin && !barWin.isDestroyed()) barWin.focus()
  }
  /**
   * The hosted panel asks for the same payload the standalone page receives
   * from `task-capture-show`. History is re-read at mount: the menu can open
   * long after the previous save, and the strip must offer what is on disk now.
   */
  const handleLoad = (event: IpcMainEvent | IpcMainInvokeEvent): CaptureLoadPayload | null => {
    if (!isSender(event)) return null
    let labels: TaskCaptureLabels
    try {
      labels = ctx.getLabels()
    } catch {
      labels = localizedCaptureLabels()
    }
    let lang = 'en'
    try {
      lang = ctx.getLang() || 'en'
    } catch { /* older context: English is the table's base */ }
    let theme: 'sao' | 'clawd' = 'sao'
    try {
      theme = ctx.getTheme() === 'clawd' ? 'clawd' : 'sao'
    } catch { /* older context: the pet's default skin */ }
    const entries = barWin && !barWin.isDestroyed() ? history.slice() : loadHistory()
    return { lang, theme, labels, history: entries }
  }
  /**
   * The remembered-titles strip asks for extra height and gives it back when
   * it hides. The payload is a hint, not a size: main owns the ceiling and the
   * work-area clamp, and re-anchors the bar to the pet so a grown window still
   * stays beside it instead of drifting to another corner. A send from a
   * window on its way out, or a refused setBounds, leaves the bar usable at
   * whatever size it already had.
   */
  const handleResize = (event: IpcMainEvent, raw: unknown) => {
    if (!isSender(event) || !barWin || barWin.isDestroyed()) return
    const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
    const requested = payload && typeof payload.extra === 'number' ? payload.extra : 0
    const extra = Number.isFinite(requested)
      ? clamp(Math.round(requested), 0, MAX_EXTRA_HEIGHT)
      : 0
    // Zero means "give the room back", which must be the exact no-list size;
    // with a list, add the strip to that same base so nothing clips.
    const wanted = extra > 0 ? baseHeight + extra : baseHeight
    const height = Math.min(wanted, Math.max(baseHeight, maxBarHeight()))
    if (height === barHeight) return
    const bounds = computeBounds(height)
    if (!bounds) return
    barHeight = height
    try {
      barWin.setBounds(bounds)
    } catch (err) {
      console.warn('Clawd: task capture resize failed:', cleanErrorText(err))
    }
  }

  function cleanup(): void {
    // The channels belong to the module, not this instance: the hosted panel
    // may still be open after the standalone window path is torn down.
    close(false)
  }

  return {
    api: {
      open,
      close,
      isOpen,
      cleanup,
      getWindow: () => barWin,
    },
    setContext(next: TaskCaptureContext): void {
      ctx = next
    },
    dispatch: {
      ready: handleReady,
      save: handleSaveEvent,
      close: handleClose,
      focus: handleFocus,
      resize: handleResize,
      load: handleLoad,
    },
  }
}

/**
 * The factory's entry point. The first call may come from either side: the pet
 * menu hosting the panel builds a runtime with a host-only context, and the
 * standalone window path later replaces it with the factory's real context.
 * One runtime means one set of handlers and one history, whichever surface is
 * showing it.
 */
export default function initTaskCapture(ctx: TaskCaptureContext): CaptureRuntime['api'] {
  ensureCaptureIpc()
  if (!captureRuntime) captureRuntime = createCapture(ctx)
  else captureRuntime.setContext(ctx)
  return captureRuntime.api
}
