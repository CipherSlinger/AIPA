/**
 * clawd-week-review.ts — the pet's "how did last week go?" card.
 *
 * The weekly review already exists as an attention bubble: one line on Monday
 * morning saying the week ended. This module is the surface behind it — the
 * card the bubble's `task-review` click opens, and the tray item that opens it
 * on demand. It reads the same aggregate the bubble speaks from
 * (`collectWeekReview`), rendered in full: the week's counts, a seven-day bar
 * strip, every finished task and the desk as it stands now.
 *
 * Shape of the thing (deliberately the same as `clawd-task-brief.ts`):
 *   - one window, created on demand and destroyed on close, because a hidden
 *     window would keep a GPU surface alive and keep answering IPC after the
 *     pet went away;
 *   - the renderer asks for `week-review:load`, paints, reports its measured
 *     height, and only then is the window revealed — no empty transparent
 *     rectangle ever sits over the desktop;
 *   - blur is click-away, but blurs during the reveal and during an in-flight
 *     action are ignored;
 *   - a finished row opens that task's latest conversation, or the task's own
 *     record on the Tasks view when it has no conversation yet;
 *   - the footer hands AIPA the Tasks view.
 *
 * The card is a read of the week with two deliberate exceptions, both on an
 * open row: Tomorrow defers that task's due day, and Done finishes it. Each
 * write arms exactly one Undo. Nothing is written on the card's own
 * initiative; copying the week, opening a conversation, a task record or the
 * Tasks page all stay reads or hand-offs.
 *
 * Everything is fail-open: a missing store, a display query that throws while
 * Electron is still starting, or a window that never paints must never take the
 * app down. The worst outcome is that the card does not open.
 */
import { BrowserWindow, clipboard, ipcMain, screen } from 'electron'
import * as path from 'path'
import { getPref } from './config/config-manager'
import {
  getClawdLanguage,
  getClawdPetRect,
  openClawdSessionRoute,
  openClawdTasksRoute,
  withExistingClawdMainWindow,
} from './clawd-integration'
import { refreshClawdTaskBadge } from './clawd-task-badge'
import { readTaskStore, updateTask, type TaskRecord, type TaskStatus } from './tasks/task-store'
import {
  collectWeekReview,
  weekStartOf,
  type WeekReviewAggregate,
} from './tasks/weekly-review'
import { safeHandle } from './ipc/register/safe-handle'
import { createLogger } from './utils/logger'

const log = createLogger('clawd-week-review')

export type ClawdWeekReviewTheme = 'sao' | 'clawd'

/** One finished task as the renderer sees it. */
export interface ClawdWeekReviewRow {
  id: string
  title: string
  /** Local `YYYY-MM-DD` of the task's last in-window completion. */
  day: string
  /** That day pre-formatted in the pet's language, weekday short, e.g. "Tue". */
  dayLabel: string
  /** Completions of this task inside the reviewed week (>= 1). */
  count: number
  /** Latest conversation on the task, when one has run. */
  sessionId?: string
}

/** One task still on the desk, with its due chip already written. */
export interface ClawdWeekReviewOpenRow {
  id: string
  title: string
  /** Local `YYYY-MM-DD` due day; absent when the task has none. */
  dueOn?: string
  /** Pre-formatted due label in the pet's language, e.g. "Fri" or "Oct 30". */
  dueLabel?: string
  /** True when `dueOn` is earlier than today. */
  overdue: boolean
  /** Whole days past due; 0 when not overdue. */
  overdueDays: number
  /**
   * Present only for a repeating task. Its Done is a refusal on this card
   * (see `case 'done'`), so the page says so before the press.
   */
  repeat?: boolean
}

/** The outcome of a `push-tomorrow` press, so the page can report it. */
export interface ClawdWeekReviewPush {
  id: string
  title: string
  ok: boolean
}

/**
 * The outcome of a `done` press. Same shape as a push's for the same reason:
 * the page needs the row's title to say which task it was, and `ok` to decide
 * between a report with Undo and a bare failure line.
 */
export interface ClawdWeekReviewDone {
  id: string
  title: string
  ok: boolean
}

/**
 * Why a Done was refused without a write. A repeating task is the only case:
 * finishing it here would roll its occurrence to the next day, which is the
 * brief's answer, not this card's (see the guard in `case 'done'`).
 */
export interface ClawdWeekReviewRefusal {
  id: string
  reason: 'repeat'
}

/** One Undo the card is offering: either a moved due day or a finished task. */
type PendingOffer =
  | {
    kind: 'push'
    id: string
    previousDueOn?: string
    /**
     * The day this offer's own write applied. Undo only puts `previousDueOn`
     * back while the task still carries this day: a day set by another surface
     * since then is newer intent, and restoring would erase it.
     */
    appliedDueOn: string
  }
  | {
    kind: 'done'
    id: string
    previous: TaskStatus
    /**
     * Why a `needs_you` task was waiting. The reason lives only on the latest
     * `status_changed` detail, which Done overwrites, so restoring the status
     * without it would bring the row back unable to say what it waits for.
     */
    reason?: string
  }

/** Everything the renderer needs for one paint. */
export interface ClawdWeekReviewPayload {
  /** Pet language: "en" | "zh" | "ko". */
  lang: string
  theme: ClawdWeekReviewTheme
  /** The week on show: 0 is the week that just ended, negative is earlier. */
  weekOffset: number
  /** True while an earlier week may still be shown (above the -52 floor). */
  canGoBack: boolean
  /** True when an earlier week is on show — the review never looks ahead. */
  canGoForward: boolean
  /** Monday of the reviewed week, `YYYY-MM-DD`. */
  weekStart: string
  /** Sunday of the reviewed week, `YYYY-MM-DD`. */
  weekEnd: string
  /** Pre-formatted range in the pet's language, e.g. "Oct 19 – Oct 25". */
  range: string
  /** Completions (occurrences) inside the reviewed week. */
  finished: number
  /** Distinct tasks with at least one completion inside the week. */
  finishedTasks: number
  /** Completions in the week before; used for the comparison line. */
  previousFinished: number
  /** Tasks open right now (not done, not archived). */
  open: number
  /** Of those, how many are past due. */
  overdue: number
  /** Exactly 7 entries, Monday → Sunday, local calendar. */
  days: { day: string; count: number }[]
  /** All distinct finished tasks, newest completion first, ties by title. */
  rows: ClawdWeekReviewRow[]
  /** Tasks still open: past due first, then nearest due, then title. */
  openRows: ClawdWeekReviewOpenRow[]
  /** Pre-built strings; the page renders them verbatim. */
  labels: Record<string, string>
  /**
   * Present only on the answer to a `push-tomorrow` press that actually moved
   * a due day (or tried to). A push that was a no-op carries nothing, so the
   * page cannot show a strip for a gesture that changed nothing.
   */
  push?: ClawdWeekReviewPush
  /**
   * Present only on the answer to a `done` press that actually tried a write.
   * A Done on a row that was already finished (or is repeating) answers with
   * no `done`, so the page cannot offer an Undo for a gesture that changed
   * nothing.
   */
  done?: ClawdWeekReviewDone
  /**
   * Present only on the answer to a `done` press that main deliberately
   * declined: nothing was written, so there is no `done` and no Undo, but the
   * page still needs to say why rather than look like it missed the press.
   */
  refused?: ClawdWeekReviewRefusal
}

/** The pet's screen rectangle, in Electron's DIP screen coordinates. */
export interface ClawdWeekReviewAnchor {
  x: number
  y: number
  width: number
  height: number
}

type WeekReviewActionType =
  | 'open'
  | 'open-tasks'
  | 'close'
  | 'push-tomorrow'
  | 'done'
  | 'undo'

interface WeekReviewAction {
  type?: unknown
  id?: unknown
}

/** The pet's string table; the card speaks the pet's language. */
const { createTranslator } = require('./clawd/src/i18n') as {
  createTranslator: (getLang: () => string) => (key: string) => string
}
const petT = createTranslator(() => {
  try { return getClawdLanguage() || 'en' } catch { return 'en' }
})

// Width is fixed; height follows the content between these bounds. The page
// reports the height its whole content wants; the window grows to meet it
// until this cap, and past the cap the page scrolls inside the card. 420 is
// wide enough for a title and a due chip, 560 tall enough for the strip, both
// lists and the footer before anything has to scroll.
const WIDTH = 420
const MIN_HEIGHT = 300
const MAX_HEIGHT = 560
const EDGE_MARGIN = 10
/** Gap between the pet and the panel, so the panel never covers the sprite. */
const PET_GAP = 12

// A local file either loads or it does not; this only guards the reveal so a
// renderer that never reports back cannot leave an invisible, focused window
// sitting over the desktop.
const REVEAL_TIMEOUT_MS = 900
// The window is revealed after it painted. A blur in that first moment is the
// pet or another window losing activation, not the user clicking away.
const BLUR_ARM_MS = 250

const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'
const LINUX_WINDOW_TYPE = 'toolbar'

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCALES: Record<string, string> = { en: 'en-US', zh: 'zh-CN', 'zh-TW': 'zh-TW', ko: 'ko-KR' }

let weekReviewWin: BrowserWindow | null = null
let revealTimer: NodeJS.Timeout | null = null
let blurArmedAt = 0
let ipcRegistered = false
let lastAnchor: ClawdWeekReviewAnchor | null = null
/** Window to hand focus back to on an explicit close (not a click-away). */
let previousFocus: BrowserWindow | null = null
/**
 * True from the moment a row action arrives until the window is gone. The
 * action focuses AIPA, which blurs this window; without the guard the blur
 * handler could destroy the window before the click-through is delivered.
 */
let actionInFlight = false
/**
 * The week the card is currently showing: 0 is the week that just ended,
 * negative walks back. A fresh window always starts at 0; `week-review:load`
 * moves it and every action answer repaints the same week.
 */
let currentWeekOffset = 0
/**
 * The pet windows currently allowed to host this card (the menu, the standalone
 * Review surface, and the Tasks surface's Review tab can all be open at once),
 * and how an action that would have destroyed the standalone window asks that
 * host to go away. Hosts register when their window opens and are removed by
 * webContents when it closes; one host going away never revokes the others.
 */
const weekReviewHosts: Array<{
  webContents: Electron.WebContents
  onClose: () => void
  /** False when an Open/Open Tasks hand-off focuses this same surface (Tasks tab). */
  closeOnAction: boolean
}> = []
/**
 * The one gesture Undo can still reverse. A push remembers the due day the
 * task had before it (absent when it had none); a Done remembers the status
 * the task had. Either gesture replaces the other — the card offers one Undo,
 * never a history — and destroying the window forgets it.
 */
let pendingOffer: PendingOffer | null = null

/** How far back the card may walk: 52 whole weeks. */
const MIN_WEEK_OFFSET = -52

/** A copy is clipboard text, not a payload; bound what one press may carry. */
const MAX_COPY_CHARS = 20_000

/**
 * The clip, kept from cutting an emoji or any other astral character in half.
 * A lone surrogate pastes as a replacement glyph, which is worse than one
 * fewer character of a title nobody asked to keep whole.
 */
function clampCopy(text: string): string {
  if (text.length <= MAX_COPY_CHARS) return text
  const last = text.charCodeAt(MAX_COPY_CHARS - 1)
  const cut = last >= 0xd800 && last <= 0xdbff ? MAX_COPY_CHARS - 1 : MAX_COPY_CHARS
  return text.slice(0, cut)
}

// ── Payload ──────────────────────────────────────────────────────────────────

function petLanguage(): string {
  try {
    return getClawdLanguage() || 'en'
  } catch {
    return 'en'
  }
}

function petTheme(): ClawdWeekReviewTheme {
  try {
    return getPref('petBubbleTheme') === 'clawd' ? 'clawd' : 'sao'
  } catch {
    return 'sao'
  }
}

/** The pet translator returns raw templates; main fills their one variable. */
function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  )
}

interface CalendarDay {
  year: number
  month: number
  day: number
}

function parseDayKey(day: string): CalendarDay | null {
  const match = DAY_RE.exec(day)
  if (!match) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** Local `YYYY-MM-DD` for a moment. */
function localDayKey(nowMs: number): string {
  const date = new Date(nowMs)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** `day` moved by whole calendar days; built from fields, never milliseconds. */
function addDays(day: string, offset: number): string {
  const parsed = parseDayKey(day)
  if (!parsed) return day
  const moved = new Date(parsed.year, parsed.month - 1, parsed.day + offset)
  return `${moved.getFullYear()}-${pad2(moved.getMonth() + 1)}-${pad2(moved.getDate())}`
}

/**
 * A week offset from the page, made safe: a finite integer floored to whole
 * weeks and clamped between the -52 floor and 0. Anything else — a missing
 * argument, a string, NaN — means the week that just ended.
 */
function normalizeWeekOffset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(MIN_WEEK_OFFSET, Math.min(0, Math.floor(value)))
}

function localeFor(lang: string): string {
  // Traditional Chinese formats its own region's weekdays and dates; the other
  // region-tagged variants follow their base language.
  if (lang === 'zh-TW') return LOCALES['zh-TW']
  if (lang.startsWith('zh')) return LOCALES.zh
  if (lang.startsWith('ko')) return LOCALES.ko
  return LOCALES[lang] ?? LOCALES.en
}

/**
 * A local day as a weekday short ("Tue", "周四", "화"). Intl owns the words;
 * a malformed day or a missing locale falls back to the stored day string, so
 * a paint can never throw over a date.
 */
function weekdayShort(day: string, lang: string): string {
  try {
    const parsed = parseDayKey(day)
    if (!parsed) return day
    return new Intl.DateTimeFormat(localeFor(lang), { weekday: 'short' })
      .format(new Date(parsed.year, parsed.month - 1, parsed.day))
  } catch {
    return day
  }
}

/** A local day as a short month + day ("Oct 30", "10月30日"). */
function monthDayShort(day: string, lang: string): string {
  try {
    const parsed = parseDayKey(day)
    if (!parsed) return day
    return new Intl.DateTimeFormat(localeFor(lang), { month: 'short', day: 'numeric' })
      .format(new Date(parsed.year, parsed.month - 1, parsed.day))
  } catch {
    return day
  }
}

/** "Oct 19 – Oct 25": both ends in the pet's language. */
function rangeLabel(weekStart: string, weekEnd: string, lang: string): string {
  return `${monthDayShort(weekStart, lang)} – ${monthDayShort(weekEnd, lang)}`
}

/**
 * The due chip's word for one stored day. The named near days come from the
 * label table; anything else in the current local week reads as a weekday, and
 * a day beyond it as a month + day. The page never formats a date itself.
 */
function dueLabelFor(
  day: string,
  today: string,
  labels: Record<string, string>,
  lang: string,
): string {
  if (day === today) return labels.today
  if (day === addDays(today, 1)) return labels.tomorrow
  if (day === addDays(today, -1)) return labels.yesterday

  const weekEnd = addDays(weekStartOf(today), 6)
  if (day >= weekStartOf(today) && day <= weekEnd) return weekdayShort(day, lang)
  return monthDayShort(day, lang)
}

/**
 * The label table the page renders verbatim.
 *
 * `difference` is `finished - previousFinished`; both comparison templates are
 * filled with its absolute value here, and the page picks the one that matches
 * its sign. `daysLate` is the one template left with `{n}`: a single label
 * cannot carry a different number for every row, so the page fills it from
 * that row's `overdueDays` (the row already travels with the count).
 */
function weekReviewLabels(difference: number): Record<string, string> {
  const n = Math.abs(difference)
  return {
    title: petT('weekReviewTitle'),
    finished: petT('weekReviewFinished'),
    tasks: petT('weekReviewTasks'),
    open: petT('weekReviewOpen'),
    overdue: petT('weekReviewOverdue'),
    vsMore: fmt(petT('weekReviewVsMore'), { n }),
    vsFewer: fmt(petT('weekReviewVsFewer'), { n }),
    vsSame: petT('weekReviewVsSame'),
    vsNone: petT('weekReviewVsNone'),
    finishedTitle: petT('weekReviewFinishedTitle'),
    openTitle: petT('weekReviewOpenTitle'),
    emptyFinished: petT('weekReviewEmptyFinished'),
    emptyOpen: petT('weekReviewEmptyOpen'),
    close: petT('weekReviewClose'),
    openTasks: petT('weekReviewOpenTasks'),
    today: petT('weekReviewToday'),
    tomorrow: petT('weekReviewTomorrow'),
    yesterday: petT('weekReviewYesterday'),
    daysLate: petT('weekReviewDaysLate'),
    more: petT('attentionReviewMore'),
    prevWeek: petT('weekReviewPrevWeek'),
    nextWeek: petT('weekReviewNextWeek'),
    copy: petT('weekReviewCopy'),
    copied: petT('weekReviewCopied'),
    copyFailed: petT('weekReviewCopyFailed'),
    pushTomorrow: petT('weekReviewPushTomorrow'),
    pushed: petT('weekReviewPushed'),
    pushUndo: petT('weekReviewPushUndo'),
    pushFailed: petT('weekReviewPushFailed'),
    done: petT('weekReviewDone'),
    doneHint: petT('weekReviewDoneHint'),
    doneStrip: petT('weekReviewDoneStrip'),
    doneFailed: petT('weekReviewDoneFailed'),
    doneRefused: petT('weekReviewDoneRefused'),
    doneRefusedHint: petT('weekReviewDoneRefusedHint'),
    pastDueFilter: petT('weekReviewPastDueFilter'),
    pastDueFilterHint: petT('weekReviewPastDueFilterHint'),
    pastDueEmpty: petT('weekReviewPastDueEmpty'),
  }
}

function readAggregate(nowMs: number, weekOffset: number): WeekReviewAggregate {
  try {
    return collectWeekReview(readTaskStore().tasks, nowMs, weekOffset)
  } catch (err) {
    // A store that cannot be read is an empty desk, not a failed card: the
    // week still has its dates and its empty states.
    log.warn('Could not read tasks for the week review:', err)
    return collectWeekReview([], nowMs, weekOffset)
  }
}

function buildPayload(weekOffset = currentWeekOffset): ClawdWeekReviewPayload {
  const lang = petLanguage()
  const nowMs = Date.now()
  const offset = normalizeWeekOffset(weekOffset)
  const aggregate = readAggregate(nowMs, offset)
  const labels = weekReviewLabels(aggregate.finished - aggregate.previousFinished)
  const today = localDayKey(nowMs)

  return {
    lang,
    theme: petTheme(),
    weekOffset: offset,
    canGoBack: offset > MIN_WEEK_OFFSET,
    canGoForward: offset < 0,
    weekStart: aggregate.weekStart,
    weekEnd: aggregate.weekEnd,
    range: rangeLabel(aggregate.weekStart, aggregate.weekEnd, lang),
    finished: aggregate.finished,
    finishedTasks: aggregate.finishedTasks,
    previousFinished: aggregate.previousFinished,
    open: aggregate.open,
    overdue: aggregate.overdue,
    days: aggregate.days,
    rows: aggregate.rows.map(row => ({
      id: row.id,
      title: row.title,
      day: row.day,
      dayLabel: weekdayShort(row.day, lang),
      count: row.count,
      // Passed through untouched: an absent conversation stays absent rather
      // than becoming an empty string the page would have to interpret.
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    })),
    openRows: aggregate.openRows.map(row => ({
      id: row.id,
      title: row.title,
      ...(row.dueOn ? { dueOn: row.dueOn } : {}),
      ...(row.dueOn ? { dueLabel: dueLabelFor(row.dueOn, today, labels, lang) } : {}),
      overdue: row.overdue,
      overdueDays: row.overdueDays,
      ...(row.repeat ? { repeat: true } : {}),
    })),
    labels,
  }
}

function emptyPayload(weekOffset = 0): ClawdWeekReviewPayload {
  const nowMs = Date.now()
  const offset = normalizeWeekOffset(weekOffset)
  const aggregate = collectWeekReview([], nowMs, offset)
  return {
    lang: 'en',
    theme: 'sao',
    weekOffset: offset,
    canGoBack: offset > MIN_WEEK_OFFSET,
    canGoForward: offset < 0,
    weekStart: aggregate.weekStart,
    weekEnd: aggregate.weekEnd,
    range: rangeLabel(aggregate.weekStart, aggregate.weekEnd, 'en'),
    finished: 0,
    finishedTasks: 0,
    previousFinished: 0,
    open: 0,
    overdue: 0,
    days: aggregate.days,
    rows: [],
    openRows: [],
    labels: weekReviewLabels(0),
  }
}

// ── Geometry ────────────────────────────────────────────────────────────────

function hostForSender(sender: Electron.WebContents): (typeof weekReviewHosts)[number] | null {
  for (const host of weekReviewHosts) {
    if (host.webContents === sender && !host.webContents.isDestroyed()) return host
  }
  return null
}

function isHostSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return !!hostForSender(event.sender)
}

function isSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  if (weekReviewWin && !weekReviewWin.isDestroyed() &&
      event.sender === weekReviewWin.webContents) return true
  return isHostSender(event)
}

/**
 * Admit one pet window as a week-review host. Called when the pet menu, the
 * Review surface or the Tasks surface opens, before its page can mount the
 * panel. `onClose` is how an action that would have destroyed the standalone
 * window (Open row / Open Tasks) closes the surface that hosts it. The IPC
 * handlers are registered here too, so hosting does not depend on the
 * standalone window ever having been opened.
 */
export function setClawdWeekReviewHost(
  webContents: Electron.WebContents,
  onClose: () => void,
  options?: { closeOnAction?: boolean },
): void {
  ensureIpc()
  const closeOnAction = options?.closeOnAction !== false
  for (const host of weekReviewHosts) {
    if (host.webContents === webContents) {
      host.onClose = onClose
      host.closeOnAction = closeOnAction
      return
    }
  }
  weekReviewHosts.push({ webContents, onClose, closeOnAction })
}

/** Release one host, or every host when called without a window. */
export function clearClawdWeekReviewHost(webContents?: Electron.WebContents): void {
  if (!webContents) {
    weekReviewHosts.length = 0
    return
  }
  for (let i = weekReviewHosts.length - 1; i >= 0; i -= 1) {
    if (weekReviewHosts[i].webContents === webContents) weekReviewHosts.splice(i, 1)
  }
}

/**
 * Close whichever surface is showing the card: its own window, or the host
 * that sent the action. The card's state (the week on show, the one Undo) is
 * forgotten with the surface exactly as `destroyWindow` forgets it. Window
 * lifecycle stays in `destroyWindow`; hosting only borrows the same gesture.
 */
function closeReviewSurface(
  restoreFocus: boolean,
  sender?: Electron.WebContents,
  fromAction = false,
): void {
  const standaloneWin = weekReviewWin && !weekReviewWin.isDestroyed() ? weekReviewWin : null
  const host = sender ? hostForSender(sender) : null
  // A hosted action closes its own host even when a standalone window is up.
  const fromHost = !!(sender && host && (!standaloneWin || sender !== standaloneWin.webContents))
  if (standaloneWin && !fromHost) {
    destroyWindow(restoreFocus)
    return
  }
  const target = fromHost ? host : (sender ? null : weekReviewHosts[weekReviewHosts.length - 1] ?? null)
  if (!target || target.webContents.isDestroyed()) return
  // The action's hand-off is complete. Reset the window-path guard too, or a
  // later standalone review would start out ignoring click-away.
  actionInFlight = false
  currentWeekOffset = 0
  pendingOffer = null
  // On the Tasks surface the Review tab is one of three tabs: an Open hand-off
  // focuses this same surface and reveals the row on the Tasks tab, so closing
  // it here would close the window the user just landed on.
  if (fromAction && !target.closeOnAction) return
  try { target.onClose() } catch (err) {
    log.warn('Could not close the hosting surface:', err)
  }
}

function toRect(anchor: ClawdWeekReviewAnchor): Electron.Rectangle {
  return {
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
    width: Math.round(anchor.width),
    height: Math.round(anchor.height),
  }
}

/** Validate an anchor coming from JS: finite numbers, real size. */
function normalizeAnchor(anchor?: ClawdWeekReviewAnchor | null): ClawdWeekReviewAnchor | null {
  if (!anchor || typeof anchor !== 'object') return null
  const { x, y, width, height } = anchor
  if (![x, y, width, height].every(value => typeof value === 'number' && Number.isFinite(value))) return null
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** The pet's rectangle for an open-from-tray click, or null when it is gone. */
function petAnchor(): ClawdWeekReviewAnchor | null {
  try {
    return normalizeAnchor(getClawdPetRect() ?? null)
  } catch {
    return null
  }
}

function workAreaFor(anchor: ClawdWeekReviewAnchor | null): Electron.Rectangle {
  try {
    const display = anchor
      ? screen.getDisplayMatching(toRect(anchor))
      : screen.getPrimaryDisplay()
    return display.workArea
  } catch {
    // Electron's screen module is unavailable in harnesses; a sane fallback
    // keeps positioning deterministic instead of throwing out of open().
    return { x: 0, y: 0, width: 1280, height: 800 }
  }
}

/**
 * Clamp one axis inside the work area. A work area smaller than the panel pins
 * to the top-left edge rather than producing a negative range.
 */
function clampAxis(value: number, areaStart: number, areaSize: number, size: number): number {
  const min = areaStart + EDGE_MARGIN
  const max = areaStart + areaSize - size - EDGE_MARGIN
  if (max < min) return areaStart + Math.round(Math.min(EDGE_MARGIN, Math.max(0, areaSize - size) / 2))
  return Math.round(Math.max(min, Math.min(max, value)))
}

/**
 * The tallest the card may get on this display. The content ceiling is the
 * maximum; the work area (which already excludes the taskbar) only lowers it,
 * so the card can never extend under the taskbar or off the screen.
 */
function maxHeightFor(area: Electron.Rectangle): number {
  const room = Math.max(MIN_HEIGHT, area.height - EDGE_MARGIN * 2)
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, room))
}

/**
 * Place the card beside the pet: left first (the pet usually sits at the
 * bottom-right), then right, then above/below when both sides are too narrow.
 * Clamping is per-axis against the work area nearest the anchor, so a pet on a
 * secondary monitor is never answered by a card on the primary one. Without an
 * anchor the card opens centre-right of the primary display.
 */
function computeBounds(
  anchor: ClawdWeekReviewAnchor | null,
  height: number,
): Electron.Rectangle {
  const area = workAreaFor(anchor)
  const h = Math.max(MIN_HEIGHT, Math.min(maxHeightFor(area), Math.round(height)))

  if (!anchor) {
    return {
      x: clampAxis(area.x + area.width - WIDTH - 24, area.x, area.width, WIDTH),
      y: clampAxis(area.y + Math.round((area.height - h) / 2), area.y, area.height, h),
      width: WIDTH,
      height: h,
    }
  }

  const petLeft = Math.round(anchor.x)
  const petRight = Math.round(anchor.x + anchor.width)
  const petTop = Math.round(anchor.y)
  const petBottom = Math.round(anchor.y + anchor.height)
  const petCenterY = Math.round(anchor.y + anchor.height / 2)
  const areaRight = area.x + area.width
  const areaBottom = area.y + area.height

  let x: number
  let y: number

  const fitsLeft = petLeft - PET_GAP - WIDTH >= area.x + EDGE_MARGIN
  const fitsRight = petRight + PET_GAP + WIDTH <= areaRight - EDGE_MARGIN

  if (fitsLeft) {
    x = petLeft - PET_GAP - WIDTH
    y = petCenterY - Math.round(h / 2)
  } else if (fitsRight) {
    x = petRight + PET_GAP
    y = petCenterY - Math.round(h / 2)
  } else {
    // No horizontal room: try above, then below, then centre over the pet.
    x = Math.round(petLeft + anchor.width / 2 - WIDTH / 2)
    if (petTop - PET_GAP - h >= area.y + EDGE_MARGIN) {
      y = petTop - PET_GAP - h
    } else if (petBottom + PET_GAP + h <= areaBottom - EDGE_MARGIN) {
      y = petBottom + PET_GAP
    } else {
      y = petCenterY - Math.round(h / 2)
    }
  }

  return {
    x: clampAxis(x, area.x, area.width, WIDTH),
    y: clampAxis(y, area.y, area.height, h),
    width: WIDTH,
    height: h,
  }
}

// ── Window lifecycle ─────────────────────────────────────────────────────────

function isOpen(): boolean {
  return !!(weekReviewWin && !weekReviewWin.isDestroyed() && weekReviewWin.isVisible())
}

/** The assets live next to the compiled factory: dist/main/clawd/src/. */
function assetPath(file: string): string {
  return path.join(__dirname, 'clawd', 'src', file)
}

function clearRevealTimer(): void {
  if (!revealTimer) return
  clearTimeout(revealTimer)
  revealTimer = null
}

function reveal(): void {
  if (!weekReviewWin || weekReviewWin.isDestroyed() || weekReviewWin.isVisible()) return
  clearRevealTimer()

  const focused = BrowserWindow.getFocusedWindow()
  previousFocus = focused && focused !== weekReviewWin ? focused : null

  try {
    weekReviewWin.show()
    weekReviewWin.focus()
  } catch (err) {
    log.warn('Could not reveal the week review:', err)
    destroyWindow(false)
    return
  }
  blurArmedAt = Date.now() + BLUR_ARM_MS
  // No setAlwaysOnTop: the review is a page. show()+focus() brings it forward
  // at open; it must not remain pinned over the next application.
}

/**
 * Destroy the window. Destroy rather than hide: the next open starts from a
 * clean renderer, so a stale payload or a stuck focus cannot survive a cycle.
 *
 * `restoreFocus` is false on click-away and on an action that already chose
 * where focus belongs (a conversation, or the Tasks view).
 */
function destroyWindow(restoreFocus: boolean): void {
  clearRevealTimer()
  blurArmedAt = 0
  actionInFlight = false
  // A fresh open starts at the week that just ended, and no Undo survives the
  // window that offered it.
  currentWeekOffset = 0
  pendingOffer = null

  const win = weekReviewWin
  weekReviewWin = null
  lastAnchor = null
  if (win && !win.isDestroyed()) {
    try { win.destroy() } catch (err) {
      log.warn('Could not destroy the week review:', err)
    }
  }

  const restore = previousFocus
  previousFocus = null
  if (restoreFocus && restore && !restore.isDestroyed() && restore.isVisible()) {
    try { restore.focus() } catch { /* window may be on its way out */ }
  }
}

function applyReportedHeight(rawHeight: unknown): void {
  if (!weekReviewWin || weekReviewWin.isDestroyed()) return
  if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) return

  const current = weekReviewWin.getBounds()
  const area = workAreaFor(lastAnchor)
  // The page reports what the whole content wants; the cap (content ceiling
  // and this display's work area) decides what it gets. The page scrolls the
  // rest.
  const height = Math.max(MIN_HEIGHT, Math.min(maxHeightFor(area), Math.round(rawHeight)))
  const x = clampAxis(current.x, area.x, area.width, WIDTH)
  // Keep the top edge stable while the card grows; only pull it up when the
  // bottom would leave the work area.
  const y = clampAxis(current.y, area.y, area.height, height)

  if (current.x !== x || current.y !== y || current.height !== height || current.width !== WIDTH) {
    try { weekReviewWin.setBounds({ x, y, width: WIDTH, height }) } catch { /* closing */ }
  }
  reveal()
}

function createWindow(anchor: ClawdWeekReviewAnchor | null): boolean {
  // Every new window opens on the week that just ended, whatever week the
  // previous window was left showing.
  currentWeekOffset = 0
  const bounds = computeBounds(anchor, MIN_HEIGHT)
  let win: BrowserWindow
  try {
    win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      // A review page, not part of the pet: normal band, so switching apps
      // covers it instead of leaving it glued to the desktop's top.
      alwaysOnTop: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      title: 'AIPA Week in Review',
      ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
      ...(isMac ? { type: 'panel', roundedCorners: false } : {}),
      webPreferences: {
        preload: assetPath('preload-week-review.js'),
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    })
  } catch (err) {
    log.warn('Week review window creation failed:', err)
    weekReviewWin = null
    return false
  }

  weekReviewWin = win
  try { win.setMenuBarVisibility(false) } catch { /* mac panels have no menu bar */ }
  // No topmost re-assert at creation: a page must not be glued above other apps.
  if (isLinux) {
    try { win.setSkipTaskbar(true) } catch { /* not fatal */ }
  }

  win.on('blur', () => {
    // Click-away. An early blur belongs to the reveal, and a row action is
    // already focusing what the user picked — neither should close the card
    // before that click-through is delivered.
    if (actionInFlight) return
    if (Date.now() < blurArmedAt) return
    destroyWindow(false)
  })
  win.on('closed', () => {
    clearRevealTimer()
    if (weekReviewWin === win) weekReviewWin = null
    previousFocus = null
  })

  win.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
    if (isMainFrame === false) return
    log.warn('Week review failed to load')
    destroyWindow(false)
  })
  win.webContents.on('render-process-gone', () => destroyWindow(false))

  void win.loadFile(assetPath('week-review.html')).catch((err: unknown) => {
    log.warn('Week review loadFile rejected:', err)
    destroyWindow(false)
  })

  // If the renderer never reports its height, still show at the initial size
  // rather than leaving an invisible focused window over the desktop.
  revealTimer = setTimeout(() => {
    revealTimer = null
    reveal()
  }, REVEAL_TIMEOUT_MS)
  revealTimer.unref?.()

  return true
}

// ── Actions ─────────────────────────────────────────────────────────────────

/** What AIPA should show once it has focus. At most one is sent. */
interface AipaTarget {
  /** Open this conversation. */
  sessionId?: string
  /** Open this task's work; the renderer resolves the record itself. */
  taskId?: string
  /** Land on the Tasks view. */
  openTasks?: boolean
}

/**
 * Open what the review row is about on a pet surface. Returns false when no
 * surface could open, so the caller can keep the card up instead of closing
 * onto an unchanged desktop.
 *
 * The window scan is gone: with a pet-only boot its only candidates are pet
 * surfaces, none of which listens for `menu:*`.
 */
function focusAipa(target: AipaTarget): boolean {
  if (target.sessionId) return openClawdSessionRoute(target.sessionId)
  if (target.taskId) return openClawdTasksRoute(target.taskId)
  if (target.openTasks) return openClawdTasksRoute()
  return false
}

/**
 * Tell AIPA's own surfaces that a due day moved: the Tasks view repaints and
 * the pet's badge recounts. The card writes the store directly rather than
 * through the task IPC broadcast, exactly like the brief's defer, so the
 * notification the IPC layer would have sent has to be sent here.
 */
/**
 * The reason a status carries, as recorded by `updateTask`.
 *
 * A status reason is stored on the event as `<from> -> <to> | <note>`; the
 * prefix is the store's, not the card's. Only the latest status change may
 * speak: a task that was waiting on an error, ran again and came back with no
 * reason must not keep showing the old error. This is the same read the brief
 * makes, because it guards the same thing — a `needs_you` row restored without
 * its reason is a row that no longer explains itself.
 */
function statusNote(task: TaskRecord): string | undefined {
  for (let i = task.history.length - 1; i >= 0; i--) {
    const event = task.history[i]
    if (event.kind !== 'status_changed' || !event.detail) continue
    const separator = event.detail.indexOf(' | ')
    const transition = separator === -1 ? event.detail : event.detail.slice(0, separator)
    if (!transition.endsWith(' -> needs_you')) return undefined
    if (separator === -1) return undefined
    const note = event.detail.slice(separator + ' | '.length).trim()
    return note || undefined
  }
  return undefined
}

/**
 * A task is on the desk when it is neither done nor archived. Undo is only
 * allowed while the row still looks like the one its offer described: a row
 * that left the desk, or that changed status, is a different row by now.
 */
function isOnDesk(task: TaskRecord): boolean {
  return task.status !== 'done' && task.status !== 'archived'
}

function notifyTasksChanged(): void {
  try {
    // Broadcast only: a pet running alone must not spawn a hidden AIPA window
    // just to announce a task change.
    withExistingClawdMainWindow(win => {
      if (!win.webContents.isDestroyed()) win.webContents.send('tasks:changed')
    })
  } catch { /* no main window */ }
  try { refreshClawdTaskBadge() } catch { /* pet gone */ }
}

function handleAction(action: unknown, sender?: Electron.WebContents): ClawdWeekReviewPayload {
  const input = (action && typeof action === 'object' ? action : {}) as WeekReviewAction
  const type = typeof input.type === 'string' ? input.type as WeekReviewActionType : null
  const id = typeof input.id === 'string' ? input.id : ''

  switch (type) {
    case 'open': {
      actionInFlight = true
      let taskId = ''
      try {
        taskId = id ? (readTaskStore().tasks.find(task => task.id === id)?.id ?? '') : ''
      } catch (err) {
        log.warn('Could not look up a task to open:', err)
      }
      if (!taskId) {
        // The row's task disappeared between paint and click. Keep the card up
        // with a fresh payload instead of closing onto nothing.
        actionInFlight = false
        return buildPayload()
      }
      // Hand off the task record itself, never the bare Tasks view: the
      // renderer's `openTaskById` opens the latest conversation when one exists
      // and otherwise selects this record on the Tasks page. That is exactly
      // the contract's "latest conversation, or the Tasks view", and it still
      // opens no draft — a glance at the card must not become an unsent
      // message.
      if (focusAipa({ taskId })) closeReviewSurface(false, sender, true)
      else actionInFlight = false
      return buildPayload()
    }
    case 'open-tasks':
      actionInFlight = true
      if (focusAipa({ openTasks: true })) closeReviewSurface(false, sender, true)
      else actionInFlight = false
      return buildPayload()
    case 'push-tomorrow': {
      let task: TaskRecord | undefined
      try {
        task = id ? readTaskStore().tasks.find(item => item.id === id) : undefined
      } catch (err) {
        log.warn('Could not look up a task to push:', err)
      }
      // Gone between paint and press. Nothing changed, so nothing is owed.
      if (!task) return buildPayload()

      const tomorrow = addDays(localDayKey(Date.now()), 1)
      // Tomorrow or later is not a deferral: it would either leave the row
      // where it is or pull a later deadline earlier. The page only offers the
      // gesture on rows due today or earlier, and this refuses a stale card too.
      if (task.dueOn && task.dueOn >= tomorrow) return buildPayload()

      // Captured before the write: `undefined` means the task had no due day,
      // and Undo must be able to restore that exact absence.
      const previousDueOn = task.dueOn
      let mutation: ReturnType<typeof updateTask> | null = null
      try {
        mutation = updateTask(task.id, { dueOn: tomorrow })
      } catch (err) {
        log.warn('Could not move a task due day:', err)
      }
      if (!mutation || !mutation.ok) {
        log.warn(
          `Could not defer task ${task.id}:`,
          mutation && !mutation.ok ? mutation.error : 'write failed',
        )
        return { ...buildPayload(), push: { id: task.id, title: task.title, ok: false } }
      }

      // One entry, replaced by the next gesture: the strip offers one Undo.
      pendingOffer = {
        kind: 'push',
        id: task.id,
        ...(previousDueOn ? { previousDueOn } : {}),
        appliedDueOn: tomorrow,
      }
      notifyTasksChanged()
      return { ...buildPayload(), push: { id: task.id, title: task.title, ok: true } }
    }
    case 'done': {
      let task: TaskRecord | undefined
      try {
        task = id ? readTaskStore().tasks.find(item => item.id === id) : undefined
      } catch (err) {
        log.warn('Could not look up a task to finish:', err)
      }
      // Gone between paint and press: nothing changed, so nothing is owed.
      if (!task) return buildPayload()

      // Already finished elsewhere, or this is the second half of a double
      // click that landed before the row collapsed. There is nothing to finish
      // and nothing to undo, so no offer is armed — a Done that visibly did
      // nothing must not claim an Undo.
      if (task.status === 'done' || task.status === 'archived') return buildPayload()

      // A repeating task is a refusal on this card, deliberately unlike the
      // brief. `updateTask` answers `status: 'done'` on a task with `repeat` by
      // rolling the occurrence forward and keeping the status — the right
      // answer where the brief is about the work in front of the user. This
      // card is a retrospective of a finished week, and moving a recurring
      // task's next due day from it would be a write nobody asked for, while a
      // strip saying "done" with an Undo would be describing a finish that the
      // store never recorded. So the guard lives here, before the call, and the
      // card does nothing rather than something the user did not mean.
      if (task.repeat) {
        log.debug(`Week review left repeating task ${task.id} alone: Done does not finish a repeat here`)
        // The answer still says so: a press that visibly did nothing reads as
        // a missed click. No `done`, so the strip carries no Undo — nothing
        // was written to reverse.
        return { ...buildPayload(), refused: { id: task.id, reason: 'repeat' } }
      }

      // Captured before the write: this is the exact status the task had when
      // the user pressed Done, so Undo can put the row back as it was. A
      // waiting task's reason lives only on its latest `status_changed` event,
      // which this Done replaces, so it has to be carried into the offer or
      // Undo cannot bring the row back saying what it waits for.
      const previous = task.status
      const reason = previous === 'needs_you' ? statusNote(task) : undefined
      let mutation: ReturnType<typeof updateTask> | null = null
      try {
        mutation = updateTask(task.id, { status: 'done' })
      } catch (err) {
        log.warn('Could not finish a task:', err)
      }
      if (!mutation || !mutation.ok) {
        log.warn(
          `Could not finish task ${task.id}:`,
          mutation && !mutation.ok ? mutation.error : 'write failed',
        )
        return { ...buildPayload(), done: { id: task.id, title: task.title, ok: false } }
      }

      pendingOffer = { kind: 'done', id: task.id, previous, ...(reason ? { reason } : {}) }
      notifyTasksChanged()
      return { ...buildPayload(), done: { id: task.id, title: task.title, ok: true } }
    }
    case 'undo': {
      if (!pendingOffer) return buildPayload()
      const offer = pendingOffer
      // Consume before the write: a double press can only find nothing.
      pendingOffer = null

      // Undo may only claim the row its own write produced. The card can be
      // up for a while, and AIPA may have finished, archived or re-dated the
      // task in between; restoring the old state then would silently overwrite
      // a newer intent. The brief refuses in the same case, and answers the
      // unchanged card — the strip is already gone, so silence is the honest
      // outcome. A row that is missing altogether is the same story.
      let task: TaskRecord | undefined
      try {
        task = readTaskStore().tasks.find(item => item.id === offer.id)
      } catch (err) {
        log.warn('Could not look up a task to restore:', err)
      }
      if (!task) return buildPayload()

      let mutation: ReturnType<typeof updateTask> | null = null
      if (offer.kind === 'push') {
        // The pushed day must still be the one on the task. A different day
        // set since the push is newer intent; putting the old one back would
        // erase an edit made after this card offered to undo.
        if (!isOnDesk(task) || task.dueOn !== offer.appliedDueOn) return buildPayload()
        try {
          // `null` clears the field, which is how a task that had no due day
          // must come back; omitting the patch would leave the pushed day in
          // place and make Undo a silent no-op.
          mutation = updateTask(offer.id, { dueOn: offer.previousDueOn ?? null })
        } catch (err) {
          log.warn('Could not restore a task due day:', err)
        }
      } else {
        // A Done offer is only valid while the task is still finished. If it
        // is back on the desk (someone else restored it) or archived, the row
        // is not the one this Undo describes.
        if (task.status !== 'done') return buildPayload()
        try {
          // Restoring `needs_you` restores its reason too, or the row comes
          // back saying it waits on the user but no longer saying why. The
          // store only records a note alongside an actual status change, and
          // this restore is one.
          mutation = updateTask(offer.id, {
            status: offer.previous,
            ...(offer.previous === 'needs_you' && offer.reason ? { note: offer.reason } : {}),
          })
        } catch (err) {
          log.warn('Could not restore a finished task:', err)
        }
      }

      if (!mutation || !mutation.ok) {
        log.warn(
          `Could not undo the ${offer.kind} of task ${offer.id}:`,
          mutation && !mutation.ok ? mutation.error : 'write failed',
        )
      } else {
        notifyTasksChanged()
      }
      return buildPayload()
    }
    case 'close':
      closeReviewSurface(true, sender)
      return buildPayload()
    default:
      return buildPayload()
  }
}

// ── IPC ──────────────────────────────────────────────────────────────────────

/**
 * Register the channels exactly once. A second call is a no-op: the
 * listener-based channels (height, close) would otherwise accumulate.
 */
function ensureIpc(): void {
  if (ipcRegistered) return
  ipcRegistered = true

  // The page asks for a week; omitting the argument (or sending anything that
  // is not a finite number) means the week that just ended. The choice is
  // remembered so a later action answer repaints the same week.
  safeHandle('week-review:load', (event: Electron.IpcMainInvokeEvent, offset: unknown) => {
    if (!isSender(event)) return emptyPayload(0)
    currentWeekOffset = normalizeWeekOffset(offset)
    return buildPayload(currentWeekOffset)
  })

  safeHandle('week-review:action', (event: Electron.IpcMainInvokeEvent, action: unknown) => {
    if (!isSender(event)) return emptyPayload(currentWeekOffset)
    return handleAction(action, event.sender)
  })

  // Copy is its own channel because it touches the OS clipboard and nothing
  // else: no store read, no window lifecycle. `isSender` keeps every other
  // webContents in the app from writing the clipboard through this card, and
  // the handler never throws across IPC — the page only needs ok / not-ok.
  safeHandle('week-review:copy', (event: Electron.IpcMainInvokeEvent, text: unknown) => {
    if (!isSender(event)) return { ok: false }
    if (typeof text !== 'string') return { ok: false }
    try {
      clipboard.writeText(clampCopy(text))
      return { ok: true }
    } catch (err) {
      log.warn('Could not copy the week review:', err)
      return { ok: false }
    }
  })

  ipcMain.on('week-review:report-height', (event: Electron.IpcMainEvent, height: unknown) => {
    if (!isSender(event)) return
    // A hosted panel's height belongs to the menu's own geometry, which the
    // page reports on `pet-menu-panel-height`; it must never resize the
    // standalone window if one is somehow also up.
    if (isHostSender(event) && (!weekReviewWin || weekReviewWin.isDestroyed())) return
    applyReportedHeight(height)
  })

  ipcMain.on('week-review:close', (event: Electron.IpcMainEvent) => {
    if (!isSender(event)) return
    // A hosted panel normally returns to the icon column itself; if it sends
    // the window path's close instead, the host is the surface to close.
    closeReviewSurface(true, event.sender)
  })
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Open the week review beside the pet, or focus the existing instance.
 * `anchor` is the pet's screen rectangle; omitted on a tray click, where the
 * pet's own rectangle is looked up instead, and centre-right of the primary
 * display is the last resort.
 *
 * Returns false only when a window could not be created at all. A page that
 * later fails to load closes itself.
 */
export function openClawdWeekReview(anchor?: ClawdWeekReviewAnchor): boolean {
  ensureIpc()
  const normalized = normalizeAnchor(anchor ?? petAnchor())
  if (normalized) lastAnchor = normalized

  try {
    if (weekReviewWin && !weekReviewWin.isDestroyed()) {
      // One instance only. Re-creating would reset the card's scroll position
      // and focus under the user's cursor.
      const bounds = computeBounds(lastAnchor, weekReviewWin.getBounds().height)
      try { weekReviewWin.setBounds(bounds) } catch { /* closing */ }
      if (weekReviewWin.isVisible()) {
        try { weekReviewWin.focus() } catch { /* not fatal */ }
      } else {
        reveal()
      }
      return true
    }
    return createWindow(lastAnchor)
  } catch (err) {
    log.warn('openClawdWeekReview failed:', err)
    destroyWindow(false)
    return false
  }
}

/** Close (and destroy) the week review. Safe to call when it is not open. */
export function closeClawdWeekReview(): void {
  destroyWindow(true)
}

export function isClawdWeekReviewOpen(): boolean {
  return isOpen()
}
