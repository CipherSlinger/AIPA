/**
 * quick-command — the HUD bar behind the pet's ASK petal and the global
 * shortcut. One line in, one real Codex turn out.
 *
 * The input popup is deliberately short-lived: an accepted ask destroys it at
 * once, the pet itself animates the wait (the internal turn skips the normal
 * pet wiring, so this module drives it), and the finished answer opens in the
 * same result card the bar used to turn into. If the user has meanwhile opened
 * another quick-ask bar, that live window takes the answer instead.
 *
 * The window is created on demand and destroyed on close, like the radial pet
 * menu: a hidden BrowserWindow would keep a GPU surface alive for every ask and
 * would still answer IPC after the pet was hidden or the app quit. It is
 * focusable because typing is the whole point, skipped from the taskbar, and
 * clamped to the work area of the display the pet is on.
 *
 * The turn is started as an internal bridge (internal-tagged id). That is the
 * existing "no UI can answer this" path: Codex approvals are pinned to `never`
 * and an elicitation with no listener is declined by the bridge instead of
 * parking the turn for ten minutes on a card no window can resolve. It is
 * persisted (`ephemeral:false`) so the reply's session id is a real
 * conversation the result card's notice row can open.
 *
 * By default the ask continues the conversation the user has open in AIPA: the
 * target is resolved once, when the bar opens, from `active-session.ts` (the
 * renderer's "I opened this" signal plus the turns it sent). The chip says
 * which decision Enter will make, and one click flips it for that ask only.
 * With no trustworthy target the bar says NEW CONVERSATION, exactly as before.
 */
import { app, BrowserWindow, clipboard, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { getPref } from './config/config-manager'
import { getAllowedFsRoots, isValidSessionId, safePath } from './utils/validate'
import { dispatchEngineTurn } from './engines/dispatch'
import { abortCliTurn } from './ipc/register/cli/register-cli-handlers'
import { answerInternalRequest, internalRequestsAllowed } from './ipc/register/cli/internal-request-answer'
import { markClawdNoticesRead, recordClawdNotice } from './clawd-notifications'
import { notifyClawdState } from './clawd-bridge'
import { resolveQuickCommandTarget, type QuickCommandTarget } from './active-session'
import { getSelectedEngineId } from './engines/registry'
import type { BridgeSink } from './ipc/register/types'
import type { IpcMainEvent, Rectangle } from 'electron'

const WIDTH = 408
/** The bar with no suggestion list. The page asks for more when it shows one. */
const HEIGHT = 152
/**
 * Ceiling on how much taller the suggestion list may make the bar. Five rows
 * plus their micro-label come to ~163 px; the slack covers the rounded skin.
 */
const MAX_EXTRA_HEIGHT = 200
/**
 * The result card's own band. The page measures the answer and asks for what
 * it needs; main clamps it into this band and into the pet's work area, so a
 * long answer scrolls inside the plate instead of growing the window off the
 * screen. The plate's chrome (head + footer + gutter) needs ~228 px; past 420
 * the card is a reading surface and the body takes over the scrolling.
 */
const RESULT_MIN_HEIGHT = 228
const RESULT_MAX_HEIGHT = 420
const HISTORY_LIMIT = 40
const HISTORY_MAX_CHARS = 2000
/**
 * A remembered answer rides its ask row so picking that ask can show what was
 * said last time. 4000 characters is roughly a screenful of prose: enough to
 * recognise the reply in the preview and open it fully, bounded so the on-disk
 * history and the one-shot bar payload cannot grow without limit.
 */
const HISTORY_ANSWER_MAX_CHARS = 4000
const EDGE_MARGIN = 8
const PET_GAP = 10
/**
 * The screenshot chip sits above the field. Main sizes the fresh window with
 * it already included so the bar does not open clipped and then grow; the
 * page reports its measured height on the ordinary resize channel afterwards.
 */
const ATTACHMENT_EXTRA_HEIGHT = 48
/**
 * A 1920x1080 PNG data URL is usually 1–4 MB. This ceiling is the trust
 * boundary for the renderer round-trip: anything larger is treated as no
 * attachment rather than handed to the engine.
 */
const MAX_ATTACHMENT_DATA_URL = 6_000_000
const INLINE_IMAGE_PREFIX = /^data:image\/(png|jpeg);base64,/i
// A local page either loads or it does not; this only guards the ready
// handshake so a renderer that never reports back cannot leave an invisible,
// focused window over the desktop.
const REVEAL_TIMEOUT_MS = 900
// The bar is revealed after it painted. A blur in the first moment is the owner
// window losing activation, not the user clicking away.
const BLUR_ARM_MS = 250
const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'
const LINUX_WINDOW_TYPE = 'toolbar'

export interface QuickCommandLabels {
  ask: string
  placeholder: string
  send: string
  cancel: string
  starting: string
  empty: string
  busy: string
  failed: string
  turnFailed: string
  replyTitle: string
  replyPill: string
  noReply: string
  errorTitle: string
  errorPill: string
  metaTime: string
  metaTools: string
  /** `CONTINUE · <name>` chip on the open bar. */
  continueChip: string
  /** `NEW CONVERSATION` chip. */
  newChip: string
  switchToNew: string
  switchToContinue: string
  /** A remembered thread the engine refused on resume. */
  continueFailed: string
  /** CONTINUE was requested after the target had gone. */
  continueUnavailable: string
  /** Fallback name when the store knows the thread but has no title yet. */
  untitledThread: string
  /** The result card's close control and its two in-flight captions. */
  done: string
  thinking: string
  /** Screenshot chip: what the thumbnail is and its remove control. */
  attachmentLabel: string
  attachmentRemove: string
  /** First screenshot in this app session: the one-line privacy notice. */
  attachmentNotice: string
  /** Result note when the selected engine cannot read images. */
  attachmentUnsupported: string
}

/**
 * A screenshot captured by `screen-ask.ts` and carried to the bar in memory
 * only. `dataUrl` is a small PNG; nothing here is ever written to disk by the
 * quick-command path.
 */
export interface QuickAskAttachment {
  dataUrl: string
  mime: string
  width: number
  height: number
  bytes: number
}

export interface QuickCommandOpenOptions {
  attachment?: QuickAskAttachment
}

/** The pet factory's labels plus the two history captions read from i18n. */
interface QuickCommandShowLabels extends QuickCommandLabels {
  historyLabel: string
  historyHint: string
  /** "Last answer" band shown when a remembered ask is picked. */
  lastAnswerLabel: string
  /** The band's affordance to open the full answer card. */
  lastAnswerOpen: string
  /** The card's action to return to the ask without losing the text. */
  lastAnswerBack: string
}

/** One accepted ask. `at` is an epoch millisecond stamp for the row's age.
 * `answer` is the successful reply the card showed for this ask (the row can
 * still be awaiting or never have had one); `sessionId` opens the thread it
 * came from. Older history files predate both fields and simply lack them. */
interface HistoryEntry {
  text: string
  at: number
  answer?: string
  sessionId?: string
}

interface QuickCommandI18nModule {
  createTranslator?: (getLang: () => string) => (key: string) => string
  i18n?: Record<string, Record<string, string>>
}

export interface QuickCommandContext {
  /** The pet's BrowserWindow, used as the anchor and the focus fallback. */
  win: BrowserWindow | null
  getNearestWorkArea: (cx: number, cy: number) => Rectangle
  getHitRectScreen: (bounds: Rectangle) => { left: number; top: number; right: number; bottom: number } | null
  getLang: () => string
  getLabels: () => QuickCommandLabels
  /** The ring's resolved skin: `light` or `dark`, never an app theme id. */
  getMode: () => string
  isBusy: () => boolean
  hideFromTaskbar?: (w: BrowserWindow) => void
}

interface PendingStart {
  cancelled: boolean
  /** The accepted question, kept so its answer can be written to history. */
  prompt: string
  bridgeId: string | null
  /**
   * The id the pet is animating this turn under. It starts as a synthetic
   * per-attempt id (the bridge id is not known until dispatch resolves) and is
   * replaced by the real bridge id once it is. Kept per attempt so two quick
   * turns in flight never idle each other's animation.
   */
  petId: string
  /** Thread this turn was asked to continue; a last-resort notice target. */
  targetId: string | null
  /** Per Codex item id; the last item with text is the final answer. */
  texts: Map<string, string>
  lastTextItem: string
  toolCount: number
  turnError: string
  /** The engine rejected the equipped model; the turn continued on its default. */
  modelFallback: string
  /** A screenshot was attached but the selected engine cannot read images. */
  attachmentDropped: boolean
  done: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function cleanErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.replace(/^[A-Za-z]*Error:\s*/, '').trim()
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, '0')}s`
}

function trimReply(text: string): string {
  return text.trim()
}

function sanitizeHistoryText(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.length > HISTORY_MAX_CHARS ? trimmed.slice(0, HISTORY_MAX_CHARS) : trimmed
}

/**
 * The stored answer is trusted content read from this app's own userData, but
 * it is bounded on the way in and out: a hostile or corrupted file cannot make
 * the bar load megabytes, and a run of whitespace must not become an "answer".
 * Trimming is done on the raw value so leading blank lines do not survive.
 */
function sanitizeHistoryAnswer(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.length > HISTORY_ANSWER_MAX_CHARS
    ? trimmed.slice(0, HISTORY_ANSWER_MAX_CHARS)
    : trimmed
}

/**
 * The page round-trips the screenshot it was shown, so this is a boundary:
 * only a bounded inline PNG/JPEG data URL is accepted. The bytes are already
 * in memory; no path or URL from the page is ever read.
 */
function sanitizeAttachment(raw: unknown): QuickAskAttachment | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const dataUrl = typeof record.dataUrl === 'string' ? record.dataUrl : ''
  const match = INLINE_IMAGE_PREFIX.exec(dataUrl)
  if (!match) return null
  if (dataUrl.length <= match[0].length || dataUrl.length > MAX_ATTACHMENT_DATA_URL) return null
  if (!/^[A-Za-z0-9+/=]+$/.test(dataUrl.slice(match[0].length))) return null
  const width = typeof record.width === 'number' && Number.isFinite(record.width) && record.width > 0
    ? Math.round(record.width)
    : 0
  const height = typeof record.height === 'number' && Number.isFinite(record.height) && record.height > 0
    ? Math.round(record.height)
    : 0
  const bytes = typeof record.bytes === 'number' && Number.isFinite(record.bytes) && record.bytes > 0
    ? Math.round(record.bytes)
    : 0
  return {
    dataUrl,
    mime: match[1].toLowerCase() === 'jpeg' ? 'image/jpeg' : 'image/png',
    width,
    height,
    bytes,
  }
}

/**
 * The history captions are quickCommand* keys like every other bar string, but
 * getLabels is owned by the pet factory. Read them from the same table here so
 * the new strings still live in i18n.js for all three languages.
 */
function readHistoryLabels(lang: string): {
  historyLabel: string
  historyHint: string
  lastAnswerLabel: string
  lastAnswerOpen: string
  lastAnswerBack: string
} {
  try {
    const table = require('./clawd/src/i18n') as QuickCommandI18nModule
    const translate = typeof table.createTranslator === 'function'
      ? table.createTranslator(() => lang)
      : (key: string) => table.i18n?.en?.[key] || ''
    return {
      historyLabel: translate('quickCommandHistoryLabel'),
      historyHint: translate('quickCommandHistoryHint'),
      lastAnswerLabel: translate('quickCommandLastAnswerLabel'),
      lastAnswerOpen: translate('quickCommandLastAnswerOpen'),
      lastAnswerBack: translate('quickCommandLastAnswerBack'),
    }
  } catch {
    // A missing table must not take the bar down; the history surfaces just
    // render without captions.
    return {
      historyLabel: '',
      historyHint: '',
      lastAnswerLabel: '',
      lastAnswerOpen: '',
      lastAnswerBack: '',
    }
  }
}

export default function initQuickCommand(ctx: QuickCommandContext) {
  let barWin: BrowserWindow | null = null
  /** Whether the bar page has reported its first paint payload is on its way. */
  let barLoaded = false
  /**
   * A finished result that arrived while the bar was still loading. It rides
   * the first `quick-command-show` payload instead of being sent into a page
   * that has not subscribed yet (and would drop it).
   */
  let queuedResult: Record<string, unknown> | null = null
  /** The same, for a refused start whose fresh bar has not loaded yet. */
  let queuedError: { message: string; kind: 'error' | 'empty' | 'busy' } | null = null
  let previousFocus: BrowserWindow | null = null
  let revealTimer: NodeJS.Timeout | null = null
  let blurArmedAt = 0
  /**
   * The start owned by an open bar. A close of that window cancels it; once
   * the ask is accepted the bar is dismissed and this is cleared, so a later
   * window's close can never abort a turn that is already running.
   */
  let starting: PendingStart | null = null
  /**
   * Every quick turn from accepted submit until it finishes, including turns
   * whose bar has already gone. `busyNow` and `cleanup` read this set, so an
   * in-flight turn keeps blocking CONTINUE even while its input popup is gone.
   */
  const starts = new Set<PendingStart>()
  /**
   * The conversation this bar offered when it opened, or null for NEW. Held
   * here (not trusted from the page) so a submitted target always belongs to
   * the bar the user saw; reset on every open/close, never sticky.
   */
  let target: QuickCommandTarget | null = null
  /** Newest first. Reloaded at every open, updated only by an accepted ask. */
  let history: HistoryEntry[] = []
  /**
   * The privacy line is shown once per app session, with the first screenshot
   * a user attaches. It is a notice, not consent: the chord was the gesture.
   */
  let attachmentNoticeShown = false
  /** Window height in device-independent pixels, grown for suggestions. */
  let barHeight = HEIGHT
  /**
   * True while the bar is a result card rather than an input bar. A result
   * owns the window until the user dismisses it; hiding it briefly (another
   * surface opening, the OS stealing focus) must not destroy the window and
   * its content. Reset on every open.
   */
  let resultSession = false

  function historyPath(): string {
    return path.join(app.getPath('userData'), 'quick-command-history.json')
  }

  /**
   * Any I/O or parse failure is "no history": a corrupt file must never keep
   * the bar from opening, and the next accepted ask rewrites it.
   */
  function loadHistory(): HistoryEntry[] {
    let raw: string
    try {
      raw = fs.readFileSync(historyPath(), 'utf-8')
    } catch {
      return []
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const entries: HistoryEntry[] = []
      const seen = new Set<string>()
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const record = item as Record<string, unknown>
        const text = sanitizeHistoryText(record.text)
        if (!text || seen.has(text)) continue
        seen.add(text)
        const at = typeof record.at === 'number' && Number.isFinite(record.at) && record.at > 0
          ? record.at
          : 0
        const answer = sanitizeHistoryAnswer(record.answer)
        const sessionId = isValidSessionId(record.sessionId) ? record.sessionId : ''
        entries.push({
          text,
          at,
          ...(answer ? { answer } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
        if (entries.length >= HISTORY_LIMIT) break
      }
      return entries
    } catch {
      return []
    }
  }

  /**
   * Newest-first on disk. tmp+rename means a crash mid-write cannot truncate
   * the file; a failed write loses this prompt but never throws into the turn.
   */
  function persistHistory(entries: HistoryEntry[]): void {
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
      console.warn('Clawd: quick command history write failed:', cleanErrorText(err))
    }
  }

  function rememberPrompt(prompt: string): void {
    const text = sanitizeHistoryText(prompt)
    if (!text) return
    // A re-asked prompt keeps the answer it had before: the row is refreshed to
    // the front with its new timestamp, and `attachAnswer` will overwrite the
    // answer once this turn lands (a failed re-ask then keeps the old one,
    // which is still the answer the user saw for this exact wording).
    const previous = history.find(entry => entry.text === text)
    const next: HistoryEntry[] = [{
      text,
      at: Date.now(),
      ...(previous?.answer ? { answer: previous.answer } : {}),
      ...(previous?.sessionId ? { sessionId: previous.sessionId } : {}),
    }]
    for (const entry of history) {
      if (entry.text === text) continue
      next.push(entry)
      if (next.length >= HISTORY_LIMIT) break
    }
    history = next
    persistHistory(next)
  }

  /**
   * Write the successful answer back onto the row `rememberPrompt` created for
   * this ask. Called from `finishTurn` after a success; a failed, interrupted
   * or unknown turn never reaches it, so those rows keep whatever answer they
   * already had (usually none). `rememberPrompt` normally ran before the turn
   * finished, but the finish can beat the dispatch promise, so the row is
   * created here if the submit path has not landed yet.
   */
  function attachAnswer(prompt: string, answer: string, sessionId: string): void {
    const text = sanitizeHistoryText(prompt)
    const value = sanitizeHistoryAnswer(answer)
    if (!text || !value) return
    const id = isValidSessionId(sessionId) ? sessionId : ''
    let found = false
    const next: HistoryEntry[] = history.map(entry => {
      if (entry.text !== text) return entry
      found = true
      return {
        ...entry,
        answer: value,
        ...(id ? { sessionId: id } : {}),
      }
    })
    if (!found) {
      // The turn finished before the accepted-submit path wrote the row; add it
      // at the front with this answer so the knowledge is not lost.
      next.unshift({
        text,
        at: Date.now(),
        answer: value,
        ...(id ? { sessionId: id } : {}),
      })
      if (next.length > HISTORY_LIMIT) next.length = HISTORY_LIMIT
    }
    history = next
    persistHistory(next)
  }

  function clearRevealTimer(): void {
    if (!revealTimer) return
    clearTimeout(revealTimer)
    revealTimer = null
  }

  function isOpen(): boolean {
    return !!(barWin && !barWin.isDestroyed() && barWin.isVisible())
  }

  /**
   * Whether asking now would stack a second turn.
   *
   * The app's pet activity strip only follows user-facing bridges; a quick
   * command runs as an internal bridge on purpose (no renderer stream, no
   * approval surface), so its own turn would otherwise be invisible here and
   * a second ask would start alongside it. `starts` closes that gap.
   */
  function busyNow(): boolean {
    return ctx.isBusy() === true || starts.size > 0
  }

  /**
   * Drive the pet's animation for a quick turn. Quick asks run as internal
   * bridges, which the normal pet wiring deliberately skips, so this module
   * owns the two states the user should see: thinking while the turn runs and
   * idle once its result has been handled. A missing pet is not an error.
   */
  function petState(state: 'thinking' | 'idle', id: string): void {
    try {
      notifyClawdState(state, id)
    } catch {
      // Clawd may be absent, hidden or gone; the turn must not care.
    }
  }

  function idlePet(attempt: PendingStart): void {
    petState('idle', attempt.petId)
    // A turn may have handed the animation from its synthetic id to the real
    // bridge id; retiring both is idempotent and cannot strand a thinking pet.
    if (attempt.bridgeId && attempt.bridgeId !== attempt.petId) {
      petState('idle', attempt.bridgeId)
    }
  }

  function sendToBar(channel: string, data: Record<string, unknown>): void {
    if (!barWin || barWin.isDestroyed()) return
    try {
      barWin.webContents.send(channel, data)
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

  function reveal(): void {
    if (!barWin || barWin.isDestroyed() || barWin.isVisible()) return
    clearRevealTimer()
    const focused = BrowserWindow.getFocusedWindow()
    previousFocus = focused && focused !== barWin ? focused : null
    // Applied before the first show: on Windows a transparent, focusable window
    // otherwise gets a taskbar button for the fraction of a second it is up.
    if (typeof ctx.hideFromTaskbar === 'function') ctx.hideFromTaskbar(barWin)
    // A result card that appears while the user is elsewhere is an answer, not
    // an interruption: it shows without taking the keyboard. The input bar is
    // the opposite — typing is its whole point — so it takes focus.
    if (resultSession) {
      barWin.showInactive()
    } else {
      barWin.show()
      barWin.focus()
    }
    blurArmedAt = Date.now() + BLUR_ARM_MS
    // The bar/result card is a page-level instrument, not the pet: show/focus
    // (input) or showInactive (result) already places it in front. It is
    // deliberately not re-topped into the always-on-top band.
  }

  /**
   * Destroy the bar. `restoreFocus` is what keeps dismissing the HUD from
   * handing the keyboard to AIPA: the window that owned focus when the bar
   * opened gets it back, and only when there was none does the pet take it.
   *
   * `keepTurn` is the accepted-submit path: the window goes away the moment
   * the ask is in, but the attempt it just started must keep running. The
   * normal close (Esc, click-away, a reveal that never landed) still cancels a
   * start that never got the chance to run.
   */
  function close(restoreFocus = true, keepTurn = false): void {
    clearRevealTimer()
    blurArmedAt = 0
    // The per-ask choice dies with the bar.
    target = null
    resultSession = false
    barHeight = HEIGHT
    barLoaded = false
    queuedResult = null
    queuedError = null
    const win = barWin
    barWin = null
    // A start still in flight is cancelled with the bar. The turn may already
    // have been created by the time the send resolves, so the caller aborts it
    // once the bridge id is known (see handleSubmit). `keepTurn` detaches the
    // attempt instead: the window is gone but the turn was accepted.
    if (starting) {
      const attempt = starting
      starting = null
      if (!keepTurn) {
        attempt.cancelled = true
        starts.delete(attempt)
      }
    }
    if (win && !win.isDestroyed()) {
      try { win.destroy() } catch (err) {
        console.warn('Clawd: quick command destroy failed:', cleanErrorText(err))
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

  /** Extra state the page starts with beyond the ordinary input bar. */
  interface BarPageState {
    /** Restored prompt for a refused start. */
    prompt?: string
    /** Inline error that belongs to that prompt. */
    error?: { message: string; kind: 'error' | 'empty' | 'busy' }
    /** A finished card this window is opening straight into. */
    result?: Record<string, unknown>
    /** A screenshot the ask will carry, already measured and in memory. */
    attachment?: QuickAskAttachment
    /** First-use privacy line; omitted after the session's first attachment. */
    attachmentNotice?: string
  }

  /**
   * Create and wire one bar window. The page receives a single `show` payload
   * on load; `page.result` paints the finished card without ever showing the
   * input state, which is what the answer popup needs.
   */
  function createBarWindow(
    page: BarPageState,
    targetForBar: QuickCommandTarget | null,
    historyForBar: HistoryEntry[],
  ): boolean {
    if (!ctx.win || ctx.win.isDestroyed()) return false
    // A result window opens already in the result band, so the card never
    // flashes at the input bar's height before its own measurement lands. An
    // attachment opens with the chip's band already reserved for the same
    // reason: the first paint should be the final shape.
    const initialHeight = page.result
      ? RESULT_MIN_HEIGHT
      : HEIGHT + (page.attachment ? ATTACHMENT_EXTRA_HEIGHT : 0)
    barHeight = initialHeight
    barLoaded = false
    resultSession = !!page.result
    const bounds = computeBounds(initialHeight)
    if (!bounds) return false
    let labels: QuickCommandShowLabels
    try {
      labels = { ...ctx.getLabels(), ...readHistoryLabels(ctx.getLang()) }
    } catch (err) {
      console.warn('Clawd: quick command labels failed:', cleanErrorText(err))
      return false
    }

    try {
      barWin = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        // A page-level ask/result surface, not part of the pet. It opens in
        // front (and the result card is meant to be read), but switching to
        // another application must cover it instead of leaving it glued on top.
        alwaysOnTop: false,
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
          preload: path.join(__dirname, 'clawd', 'src', 'preload-quick-command.js'),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      })
    } catch (err) {
      barWin = null
      console.warn('Clawd: quick command window creation failed:', cleanErrorText(err))
      return false
    }

    if (isLinux) barWin.setSkipTaskbar(true)
    // No guardAlwaysOnTop: it would fight every legitimate loss of topmost and
    // glue this page back over the application the user switched to.
    //
    // Every handler below belongs to this window. A replaced bar can deliver
    // its late `closed` event after the next window exists; without this guard
    // that event would clear the new window's reference and state.
    const win = barWin
    const isCurrent = () => barWin === win && !win.isDestroyed()

    win.on('blur', () => {
      if (!isCurrent()) return
      // Click-away dismisses an idle bar, but never a start the user already
      // committed to with Enter: the turn is already being accepted.
      if (Date.now() < blurArmedAt) return
      if (starting) return
      // A result card is there to be read. Destroying it because the pointer
      // wandered (or the OS notification stole focus) would throw the answer
      // away mid-sentence; the card lives until Done or Escape.
      if (resultSession) return
      close(false)
    })
    win.on('closed', () => {
      if (barWin !== win) return
      clearRevealTimer()
      barWin = null
      barLoaded = false
      queuedResult = null
      queuedError = null
      previousFocus = null
      target = null
      resultSession = false
      barHeight = HEIGHT
    })

    win.webContents.once('did-finish-load', () => {
      if (!isCurrent()) return
      // A result that landed while the page was loading takes precedence over
      // the state this window was created with; it is the freshest answer.
      const result = queuedResult ?? page.result
      const error = queuedError ?? page.error
      queuedResult = null
      queuedError = null
      if (result) resultSession = true
      const busy = busyNow()
      sendToBar('quick-command-show', {
        lang: ctx.getLang(),
        // The same two-value mode the pet ring and its surfaces resolve, so
        // the bar's light skin is the ring's light skin rather than a separate
        // card. Anything but an explicit light is dark.
        mode: ctx.getMode() === 'light' ? 'light' : 'dark',
        labels,
        // The bar opens in NEW mode when a turn is already running, so a
        // blanket "busy" banner would contradict the enabled send button.
        // Continuations are refused at submit time instead.
        busy: false,
        // Newest first, all of them: the page shows five and recalls the rest.
        // An answer travels only when there is one; the page treats a missing
        // answer as "this ask has no previous reply to preview".
        history: historyForBar.map(entry => ({
          text: entry.text,
          at: entry.at,
          ...(entry.answer ? { answer: entry.answer } : {}),
          ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        })),
        // One word for the decision, one human name for what it will touch.
        // The page never sends an id back; it only says which half of the chip
        // the user chose, and main resolves that against this captured target.
        target: {
          // A busy conversation cannot be continued: the bar cannot name the
          // live turn, so it would answer the wrong conversation. Offer NEW
          // instead, which is an independent thread and works while another
          // turn runs.
          canContinue: !!targetForBar && !busy,
          mode: targetForBar && !busy ? 'continue' : 'new',
          label: targetForBar ? (targetForBar.label || targetForBar.id.slice(0, 8)) : '',
        },
        ...(page.prompt ? { prompt: page.prompt } : {}),
        ...(error ? { error } : {}),
        ...(result ? { result } : {}),
        // Inline image data stays in this renderer's memory; it is never
        // persisted or logged here. The page shows exactly this data URL.
        ...(page.attachment ? { attachment: page.attachment } : {}),
        ...(page.attachment && page.attachmentNotice ? { attachmentNotice: page.attachmentNotice } : {}),
      })
      barLoaded = true
    })
    win.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false || !isCurrent()) return
      close()
    })
    win.webContents.on('render-process-gone', () => {
      if (!isCurrent()) return
      close()
    })

    win.loadFile(path.join(__dirname, 'clawd', 'src', 'quick-command.html'))

    // If the page never reports that it painted, showing it would leave an
    // invisible window that still swallows clicks and the keyboard.
    revealTimer = setTimeout(() => close(false), REVEAL_TIMEOUT_MS)
    revealTimer.unref?.()
    return true
  }

  /** Resolve the conversation this bar offers, once, before it exists. */
  function resolveTarget(): QuickCommandTarget | null {
    try {
      return resolveQuickCommandTarget()
    } catch (err) {
      console.warn('Clawd: quick command target lookup failed:', cleanErrorText(err))
      return null
    }
  }

  /**
   * Open the bar. Already open means "bring it back", not "close it": the
   * shortcut is a way to ask, not a toggle that can silently swallow a
   * half-typed question.
   */
  function open(options: QuickCommandOpenOptions = {}): boolean {
    const attachment = sanitizeAttachment(options.attachment)
    if (barWin && !barWin.isDestroyed()) {
      // A result card is a reading surface, not an ask surface. Asking again
      // replaces it with a fresh input bar rather than focusing the answer.
      if (resultSession) {
        close(false)
      } else if (attachment && !starting) {
        // The chord captured a fresh screen; replace an idle bar so the chip
        // shows the new shot instead of silently ignoring it. A bar that has
        // already committed its start is never closed out from under the turn.
        close(false)
      } else {
        if (!barWin.isVisible()) {
          reveal()
        } else {
          barWin.focus()
        }
        sendToBar('quick-command-focus', {})
        return true
      }
    }
    if (!ctx.win || ctx.win.isDestroyed()) return false
    history = loadHistory()
    target = resolveTarget()
    let attachmentNotice = ''
    if (attachment && !attachmentNoticeShown) {
      try {
        attachmentNotice = ctx.getLabels().attachmentNotice
      } catch {
        // The bar's own label read below will fail visibly; the notice is
        // optional and must not be the reason opening throws.
      }
    }
    const created = createBarWindow(
      {
        ...(attachment ? { attachment } : {}),
        ...(attachmentNotice ? { attachmentNotice } : {}),
      },
      target,
      history,
    )
    if (created && attachmentNotice) attachmentNoticeShown = true
    return created
  }

  /**
   * Open a fresh window straight into the finished result card. Used when a
   * quick turn finishes after its input bar has already been dismissed; the
   * answer must still appear in the pet's own card even though no window was
   * kept around for it.
   */
  function openResultWindow(result: Record<string, unknown>): boolean {
    queuedResult = null
    return createBarWindow({ result }, null, [])
  }

  /**
   * Put a refused start back in front of the user: a fresh input bar with the
   * prompt intact and the reason inline, which is what they saw when the bar
   * was the one that refused. A bar the user has opened in the meantime is
   * preferred over spawning another.
   */
  function reopenInput(prompt: string, message: string, attachment?: QuickAskAttachment): void {
    if (barWin && !barWin.isDestroyed()) {
      if (barLoaded) showBarError(message, 'error')
      else queuedError = { message, kind: 'error' }
      return
    }
    if (!ctx.win || ctx.win.isDestroyed()) return
    history = loadHistory()
    target = resolveTarget()
    createBarWindow(
      {
        prompt,
        error: { message, kind: 'error' },
        ...(attachment ? { attachment } : {}),
      },
      target,
      history,
    )
  }

  function isSender(event: IpcMainEvent): boolean {
    if (!barWin || barWin.isDestroyed()) return false
    return BrowserWindow.fromWebContents(event.sender) === barWin
  }

  function showBarError(message: string, kind: 'error' | 'empty' | 'busy'): void {
    sendToBar('quick-command-error', { message, kind })
  }

  /**
   * Write the answer into the pet's notice history and return the row. The
   * card outlives its window: without the row, closing the card would be the
   * only trace of the answer. The caller marks it read once the card is
   * actually on its way to the user.
   */
  function recordResultNotice(payload: Record<string, unknown>): { id: string } | null {
    try {
      const labels = ctx.getLabels()
      const message = typeof payload.message === 'string' ? payload.message : ''
      const mode = payload.mode === 'error' ? 'error' : 'done'
      return recordClawdNotice({
        kind: mode === 'error' ? 'error' : 'quest',
        title: mode === 'error' ? labels.errorTitle : labels.replyTitle,
        message,
        detail: Array.isArray(payload.meta)
          ? (payload.meta as Array<{ label: string; value: string }>)
              .map(row => `${row.label}: ${row.value}`)
              .join('\n')
          : '',
        ...(typeof payload.sessionId === 'string' && payload.sessionId
          ? { sessionId: payload.sessionId }
          : {}),
      })
    } catch (err) {
      console.warn('Clawd: quick command result record failed:', cleanErrorText(err))
      return null
    }
  }

  /**
   * Paint a finished turn as the pet's result card. The card is the pet's own
   * instrument and stays on screen until the user dismisses it — a quick answer
   * is not a toast that fades before the user finishes reading it.
   *
   * The surface is chosen here, not by the caller: a bar (either the live input
   * the user reopened, or one still loading) is preferred, and only when no
   * window exists is a result-only window created on demand. The notice row is
   * marked read immediately because the user is looking at the card that
   * carries the same answer; the row itself stays in the notice centre.
   */
  function showResultCard(payload: Record<string, unknown>): void {
    if (!resultSession) {
      resultSession = true
      barHeight = HEIGHT
    }
    const done = { state: 'done', ...payload }
    let shown: boolean
    if (barWin && !barWin.isDestroyed()) {
      if (barLoaded) {
        sendToBar('quick-command-result', done)
      } else {
        // The page has not subscribed yet; ride the first show payload so the
        // answer is not dropped into a renderer that cannot receive it.
        queuedResult = done
      }
      shown = true
    } else {
      shown = openResultWindow(done)
    }

    const record = recordResultNotice(payload)
    // Only a card the user actually received counts as seen. A failed window
    // leaves the row unread, which is the one way the notice centre can still
    // surface an answer that never got a surface.
    if (record && shown) {
      try {
        markClawdNoticesRead([record.id])
      } catch (err) {
        console.warn('Clawd: quick command result mark-read failed:', cleanErrorText(err))
      }
    }
  }

  /**
   * Collect the answer as it streams. A reply can start arriving before
   * `registerCodexSendMessage` resolves (it resolves after turn/start), so the
   * sink is wired before the await; nothing here depends on the bar still being
   * on screen.
   */
  function makeSink(attempt: PendingStart, allowRequests: boolean): BridgeSink {
    return (channel, data) => {
      if (attempt.cancelled || attempt.done) return
      // The bar is gone by the time the turn runs and no renderer sees its
      // cards, so the sink answers approval/elicitation requests itself; an
      // unanswered control request parked the legacy bridge forever.
      if (answerInternalRequest(channel, data, allowRequests, attempt.bridgeId)) return
      if (channel === 'cli:assistantText') {
        const itemId = typeof data.itemId === 'string' && data.itemId ? data.itemId : '__text'
        const text = typeof data.text === 'string' ? data.text : ''
        if (!text) return
        attempt.texts.set(itemId, (attempt.texts.get(itemId) || '') + text)
        attempt.lastTextItem = itemId
        // Partial text only goes to a window that is already a result card
        // (the live bar the user reopened, or a result window). During the
        // ordinary quick ask there is no window at all: the text accumulates
        // here and the finished answer opens the card when `finishTurn` runs.
        // A fresh input bar must never be hijacked mid-typing by a stream.
        if (resultSession && barWin && !barWin.isDestroyed() && barLoaded) {
          sendToBar('quick-command-result', {
            state: 'streaming',
            itemId,
            text: attempt.texts.get(itemId) || '',
          })
        }
        return
      }
      if (channel === 'cli:toolUse') {
        attempt.toolCount += 1
        return
      }
      if (channel === 'cli:modelFallback') {
        // The engine rejected the equipped model before running anything and
        // the turn continued on its own default. Keep the one sentence; the
        // result card shows it so the answer is not silently attributed to a
        // model that never ran.
        if (typeof data.message === 'string' && data.message) attempt.modelFallback = data.message
        return
      }
      if (channel === 'cli:turnError') {
        if (data.willRetry === true) return
        if (typeof data.message === 'string' && data.message) attempt.turnError = data.message
        return
      }
      if (channel === 'cli:result') {
        finishTurn(attempt, data)
        return
      }
      if (channel === 'cli:processExit') {
        // The engine adapter always emits `result` first; an exit without one
        // means the turn died before it could answer. Finalize it as a failed
        // turn so the pet stops thinking and the card says what happened,
        // instead of an attempt silently dropping out of `starts`.
        if (!attempt.done) finishTurn(attempt, { subtype: 'error' })
      }
    }
  }

  function replyText(attempt: PendingStart): string {
    const last = attempt.lastTextItem ? attempt.texts.get(attempt.lastTextItem) || '' : ''
    if (last.trim()) return last
    // A turn whose last item was not text (a tool-only answer, an interrupted
    // stream) still has earlier assistant text; the longest item is the best
    // available summary of what the model said.
    let best = ''
    for (const value of attempt.texts.values()) {
      if (value.length > best.length) best = value
    }
    return best
  }

  /**
   * A quick turn is single-shot. Keeping its internal app-server alive would
   * leave one idle process per ask, and a later CONTINUE that resumes the same
   * thread would race a server still holding the thread's old in-memory state.
   * Abort is deferred one tick so the bridge's remaining result listeners (the
   * notice, dream bookkeeping) finish before the process goes away.
   */
  function reapBridge(bridgeId: string | null): void {
    if (!bridgeId) return
    setImmediate(() => {
      try { abortCliTurn(bridgeId) } catch { /* already gone */ }
    })
  }

  function finishTurn(attempt: PendingStart, data: Record<string, unknown>): void {
    if (attempt.done) return
    attempt.done = true
    starts.delete(attempt)
    reapBridge(attempt.bridgeId)
    const labels = ctx.getLabels()
    // The engine's reported thread wins; a resumed turn's requested id is the
    // honest fallback if an older build omits it, so the notice still opens the
    // conversation that actually ran.
    const sessionRaw = data.claudeSessionId ?? data.codexThreadId ?? attempt.targetId
    const sessionId = typeof sessionRaw === 'string' && isValidSessionId(sessionRaw) ? sessionRaw : ''
    const subtype = typeof data.subtype === 'string' ? data.subtype : 'unknown'
    // One details line under the answer. An engine that could not read the
    // screenshot says so here; a model fallback keeps its own sentence. Both
    // may be true at once and neither may silently disappear.
    const noteText = [
      attempt.modelFallback,
      attempt.attachmentDropped ? labels.attachmentUnsupported : '',
    ].filter(Boolean).join(' · ')

    // The turn is over, whatever it produced: the pet must not keep claiming
    // it is thinking. The result card (or its absence) is what comes next.
    idlePet(attempt)

    if (subtype === 'success') {
      const text = replyText(attempt)
      const meta: Array<{ label: string; value: string }> = []
      const duration = typeof data.durationMs === 'number' ? data.durationMs : null
      if (duration !== null) {
        const value = formatDuration(duration)
        if (value) meta.push({ label: labels.metaTime, value })
      }
      if (attempt.toolCount > 0) {
        meta.push({ label: labels.metaTools, value: String(attempt.toolCount) })
      }
      const message = trimReply(text) || labels.noReply
      // A successful turn is the only thing that earns a remembered answer: the
      // ask row now carries what the card showed, so picking it again can show
      // the same answer. A no-text reply ("(no text reply)") is stored too — it
      // is exactly what the user saw, and its absence would be confusing.
      attachAnswer(attempt.prompt, message, sessionId)
      // The answer came from the engine's default, not the equipped model. The
      // card states it in its details line so the reply is never attributed to
      // a model that did not run; it is still an answer, not an error.
      // `noteText` may also say the engine could not take the screenshot.
      // The card is the product surface. showResultCard reuses a live bar when
      // the user has one open and otherwise creates a result-only window; the
      // answer is never demoted to a transient bubble.
      showResultCard({
        mode: 'answer',
        title: labels.replyTitle,
        pill: labels.replyPill,
        message,
        meta,
        ...(noteText ? { note: noteText } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
      return
    }

    if (subtype === 'error') {
      const raw = attempt.turnError
        || (typeof (data.event as Record<string, unknown> | undefined)?.turn === 'object'
          ? String((((data.event as Record<string, unknown>).turn as Record<string, unknown>).error as Record<string, unknown> | undefined)?.message || '')
          : '')
        || labels.turnFailed
      const message = trimReply(raw) || labels.turnFailed
      showResultCard({
        mode: 'error',
        title: labels.errorTitle,
        pill: labels.errorPill,
        message,
        ...(noteText ? { note: noteText } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
      return
    }
    // interrupted is the user stopping; unknown is not a statement of failure.
    // Neither earns a card: the pet must not claim a task failed when it did not.
  }

  /**
   * Start the turn. A busy user-facing turn is refused rather than steered:
   * the pet knows the activity owner's bridge id but not the live turn id
   * `cli:steerTurn` requires, and merging a fresh question into a turn this
   * bar cannot name would answer the wrong conversation.
   *
   * The page sends `{ prompt, mode, image? }`; a bare string is the old
   * one-payload contract and means "the target this bar opened with". CONTINUE
   * supplies the thread id captured at open, NEW supplies none. The page never
   * names an id or a path; an image, if present, is a bounded inline data URL.
   */
  async function handleSubmit(raw: unknown): Promise<void> {
    const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
    const prompt = typeof raw === 'string'
      ? raw.trim()
      : (typeof payload?.prompt === 'string' ? payload.prompt.trim() : '')
    if (!prompt) {
      showBarError(ctx.getLabels().empty, 'empty')
      return
    }
    // The page names the choice it displayed. Anything else (a stale page, a
    // malformed payload) falls back to what this bar opened with.
    const rawMode = payload?.mode
    const mode = rawMode === 'continue' || rawMode === 'new'
      ? rawMode
      : (target ? 'continue' : 'new')
    const continueId = mode === 'continue' ? target?.id ?? null : null
    if (mode === 'continue') {
      if (!continueId) {
        showBarError(ctx.getLabels().continueUnavailable, 'error')
        return
      }
      // Only a continuation is refused while something is running; NEW starts
      // its own thread and must stay available, including from a task
      // conversation whose turn is in flight.
      if (busyNow()) {
        showBarError(ctx.getLabels().busy, 'busy')
        return
      }
    }

    let cwd = ''
    try {
      const workingDir = (getPref('workingDir')) || os.homedir()
      cwd = safePath(workingDir, getAllowedFsRoots(workingDir))
    } catch (err) {
      const detail = cleanErrorText(err)
      showBarError(detail ? `${ctx.getLabels().failed}: ${detail}` : ctx.getLabels().failed, 'error')
      return
    }

    // A screenshot is a Codex-only input today. Every other engine still gets
    // the question as text; the result card says the image was dropped rather
    // than letting the user believe it was read. `image` is only the accepted
    // in-memory data URL, never a path.
    const pickedImage = sanitizeAttachment(payload?.image)
    const image = pickedImage && getSelectedEngineId() === 'codex' ? pickedImage : null
    const attachmentDropped = !!pickedImage && !image

    const attempt: PendingStart = {
      cancelled: false,
      prompt,
      bridgeId: null,
      // The bridge id is only known after dispatch resolves; until then the
      // pet animates this turn under a private, stable per-attempt id.
      petId: `quick-command-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      targetId: continueId,
      texts: new Map(),
      lastTextItem: '',
      toolCount: 0,
      turnError: '',
      modelFallback: '',
      attachmentDropped,
      done: false,
    }
    starts.add(attempt)
    starting = attempt
    // The ask is accepted. The input popup has done its job and must vanish
    // now — not flip to a thinking card. `keepTurn` destroys the window while
    // leaving this attempt running; focus goes back to whatever owned it.
    close(true, true)
    petState('thinking', attempt.petId)

    // The ask allows tool use even though no renderer sees its approval cards;
    // `plan` mode stays read-only and denies instead.
    const permissionMode = getPref('permissionMode')
    const allowRequests = internalRequestsAllowed(permissionMode)

    let result: { success: boolean; sessionId?: string; error?: string; code?: string }
    try {
      result = await dispatchEngineTurn(
        {
          prompt,
          cwd,
          // Only CONTINUE resumes; NEW omits the id exactly as before.
          ...(continueId ? { sessionId: continueId } : {}),
          model: getPref('model'),
          permissionMode,
          // Codex 0.145 accepts `image` UserInputs whose `url` is an inline
          // `data:image/...;base64,` URL. The text part stays first so an
          // image-only turn can never leave the model without the question.
          ...(image
            ? {
                input: [
                  { type: 'text', text: prompt },
                  { type: 'image', url: image.dataUrl },
                ],
              }
            : {}),
          // Persist the thread: the reply notice opens it afterwards.
          ephemeral: false,
          internalTag: 'quick-command',
        },
        makeSink(attempt, allowRequests),
        // Internal: no renderer-facing event stream; the sink answers the
        // engine's approval/elicitation requests itself (see makeSink).
        { internal: true, requireAuth: true },
      )
    } catch (err) {
      result = { success: false, error: cleanErrorText(err) }
    }

    if (starting === attempt) starting = null

    if (attempt.cancelled) {
      // Cleanup (app quit) or an explicit abort landed while the app-server
      // was starting. If the turn did start, stop it: nothing that was
      // cancelled may keep running.
      starts.delete(attempt)
      idlePet(attempt)
      if (result.success && result.sessionId) {
        try { abortCliTurn(result.sessionId) } catch { /* bridge already gone */ }
      }
      return
    }

    if (!result.success) {
      if (attempt.done) {
        // The turn had already failed and its card was shown (the bridge's
        // exit finalized it). Reopening an input bar on top would stack a
        // second surface for one failure.
        return
      }
      // Lead with what happened in the user's own language; the engine's
      // message ("not signed in", "Process exited with code 1") is detail, not
      // the whole sentence.
      //
      // A refused resume is not a generic start failure: say which promise
      // broke and stay on CONTINUE. The engine rejects before any new thread
      // exists, so nothing was silently started under the CONTINUE label; the
      // user can click the chip to NEW and press Enter again.
      const detail = cleanErrorText(result.error)
      const lead = continueId
        ? ctx.getLabels().continueFailed
        : ctx.getLabels().failed
      const dropNote = attachmentDropped ? ctx.getLabels().attachmentUnsupported : ''
      const message = [detail ? `${lead}: ${detail}` : lead, dropNote]
        .filter(Boolean)
        .join(' ')
      // Nothing ran, so this is a refused start, not a failed answer. The input
      // popup is already gone; bring it back with the prompt and the reason so
      // the user can correct the question and press Enter again. The error
      // *card* is for a turn that started and then failed. A Codex screenshot
      // rides back with it; a dropped one stays dropped, because the engine
      // that refused it still cannot read it.
      starts.delete(attempt)
      idlePet(attempt)
      reopenInput(prompt, message, image ?? undefined)
      return
    }

    // A turn was accepted, so this prompt has earned its place in history.
    // Every refusal above (empty, busy, no key, bad cwd, failed resume) and a
    // cancelled start return before this line and are never remembered.
    rememberPrompt(prompt)

    if (attempt.done) {
      // finishTurn ran before this promise resolved, so the bridge was reaped
      // there without an id; reap it here instead.
      reapBridge(result.sessionId || null)
    }

    attempt.bridgeId = result.sessionId || null
    if (attempt.bridgeId && attempt.bridgeId !== attempt.petId) {
      // The real bridge id is known now: animate under it and retire the
      // synthetic id so the pet cannot be left thinking after this turn.
      if (!attempt.done) petState('thinking', attempt.bridgeId)
      petState('idle', attempt.petId)
      attempt.petId = attempt.bridgeId
    }
    // The turn finishes into the result card (finishTurn); the input bar is
    // already gone and nothing here reopens it.
  }

  const handleReady = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    reveal()
  }
  const handleSubmitEvent = (event: IpcMainEvent, raw: unknown) => {
    if (!isSender(event)) return
    void handleSubmit(raw)
  }
  const handleClose = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    close()
  }
  const handleFocus = (event: IpcMainEvent) => {
    if (!isSender(event)) return
    if (barWin && !barWin.isDestroyed()) barWin.focus()
  }
  /**
   * The suggestion list asks for extra height and gives it back when it hides.
   * The payload is a hint, not a size: main owns the ceiling and re-anchors the
   * bar to the pet so a grown window still clamps inside the work area.
   *
   * The result card uses the same channel with its own ceiling: the page
   * measures its plate and sends the full height, and main clamps it into the
   * result band and re-anchors. The window never grows past the work area, so
   * a long answer scrolls inside the plate.
   */
  const handleResize = (event: IpcMainEvent, raw: unknown) => {
    if (!isSender(event) || !barWin || barWin.isDestroyed()) return
    const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
    const requested = payload && typeof payload.extra === 'number' ? payload.extra : 0
    // The page can read a remembered answer on the result card without running
    // a turn. `history: true` says "this is a result-shaped card" so main uses
    // the result band and keeps the card alive on blur; `history: false` is the
    // Back path and returns the window to the input bar. A page that never
    // sends the flag keeps the phase main already decided.
    if (payload?.history === true) resultSession = true
    else if (payload?.history === false) resultSession = false
    const height = resultSession
      ? clamp(
          Math.round(Number.isFinite(requested) ? requested : RESULT_MIN_HEIGHT),
          RESULT_MIN_HEIGHT,
          RESULT_MAX_HEIGHT,
        )
      : HEIGHT + (Number.isFinite(requested) ? clamp(Math.round(requested), 0, MAX_EXTRA_HEIGHT) : 0)
    if (height === barHeight) return
    const bounds = computeBounds(height)
    if (!bounds) return
    barHeight = height
    try {
      barWin.setBounds(bounds)
    } catch (err) {
      console.warn('Clawd: quick command resize failed:', cleanErrorText(err))
    }
  }

  /**
   * The result card's Copy button. The page cannot rely on the web clipboard
   * API here: the card is shown without focus, and a hidden window has no
   * selection to copy. Main writes the OS clipboard instead, and the text is
   * exactly what the card displays (the page sends its rendered text).
   */
  const handleCopy = (event: IpcMainEvent, raw: unknown) => {
    if (!isSender(event)) return
    const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
    const text = typeof payload?.text === 'string' ? payload.text : ''
    let copied = false
    if (text.trim()) {
      try {
        clipboard.writeText(text)
        copied = true
      } catch (err) {
        console.warn('Clawd: quick command copy failed:', cleanErrorText(err))
      }
    }
    // Tell the card whether the clipboard was actually written; a failed copy
    // falls back to the page's own clipboard path instead of claiming success.
    try {
      event.sender.send('quick-command-copy-result', copied)
    } catch {
      // The window went away between the guard and the reply.
    }
  }
  ipcMain.on('quick-command-copy', handleCopy)
  ipcMain.on('quick-command-ready', handleReady)
  ipcMain.on('quick-command-submit', handleSubmitEvent)
  ipcMain.on('quick-command-close', handleClose)
  ipcMain.on('quick-command-focus', handleFocus)
  ipcMain.on('quick-command-resize', handleResize)

  function cleanup(): void {
    close(false)
    ipcMain.removeListener('quick-command-copy', handleCopy)
    ipcMain.removeListener('quick-command-ready', handleReady)
    ipcMain.removeListener('quick-command-submit', handleSubmitEvent)
    ipcMain.removeListener('quick-command-close', handleClose)
    ipcMain.removeListener('quick-command-focus', handleFocus)
    ipcMain.removeListener('quick-command-resize', handleResize)
    // A quick turn still running at quit has no bar to report to; abort it so
    // the app-server process does not outlive the app.
    for (const attempt of starts) {
      attempt.cancelled = true
      if (attempt.bridgeId) {
        try { abortCliTurn(attempt.bridgeId) } catch { /* already gone */ }
      }
    }
    starts.clear()
  }

  return {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: () => barWin,
  }
}
