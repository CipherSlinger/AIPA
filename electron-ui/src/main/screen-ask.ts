/**
 * screen-ask — "screenshot & ask": one explicit global chord captures what is
 * on screen and opens the pet's quick-ask bar with that frame attached.
 *
 * The gesture is the consent. There is no background capture and no timer:
 * this module registers one accelerator, and every capture is synchronous with
 * a user keypress. The image is kept in memory as a bounded PNG data URL and
 * handed to the quick-command bar; it is never logged or written under
 * userData. The bar shows the exact frame that will be sent, and its × drops it.
 *
 * AIPA's own windows are kept out of the shot by dropping every visible
 * BrowserWindow to opacity 0 for a compositor tick before `desktopCapturer`
 * runs and restoring the recorded opacity immediately after. This covers the
 * pet, its hit window, the radial menu, hosted surfaces, bubbles and the quick
 * bar alike, without hiding, closing, moving or refocusing any of them. Where a
 * window manager does not implement opacity, the fallback hides the window and
 * restores it with `showInactive` (or `show` + `focus` if it owned the
 * keyboard).
 *
 * The engine side is Codex-only today: the quick-command submit adds an
 * `image` UserInput carrying this data URL. Every other engine still answers
 * the text question and the result card states that the screenshot was not
 * read (see `quick-command.ts`).
 */
import { BrowserWindow, desktopCapturer, globalShortcut, screen } from 'electron'
import type { Display, NativeImage } from 'electron'
import { isClawdAttentionAvailable, openClawdQuickAskWithAttachment } from './clawd-integration'
import { createLogger } from './utils/logger'

const log = createLogger('screen-ask')

/**
 * The primary chord is deliberately four modifiers so it cannot collide with
 * the pet's ASK (…+Q), capture (…+T) or brief (…+B) chords. The fallbacks keep
 * a collision with another application from costing the feature entirely;
 * registration stops at the first chord the OS accepts.
 */
export const SCREEN_ASK_CHORDS = [
  'CommandOrControl+Shift+Alt+S',
  'CommandOrControl+Alt+S',
  'CommandOrControl+Shift+S',
] as const

/** Let the compositor present the opacity change before grabbing pixels. */
const CAPTURE_DIP_MS = 150
/** Sensible ceiling for a context image; display sources are scaled to fit. */
const MAX_CAPTURE_WIDTH = 1920
const MAX_CAPTURE_HEIGHT = 1080
/** Must stay in step with quick-command's renderer-boundary ceiling. */
const MAX_DATA_URL_CHARS = 6_000_000
/** Below this there is no point sending the shot; the text alone is better. */
const MIN_CAPTURE_DIMENSION = 320

export interface ScreenAskAttachment {
  dataUrl: string
  mime: string
  width: number
  height: number
  bytes: number
}

interface DimmedWindow {
  win: BrowserWindow
  /** Opacity before the dip; restored when `applied` is true. */
  opacity: number
  /** True when opacity was unavailable and the window was hidden instead. */
  didHide: boolean
  /** Whether the window owned the keyboard before the dip. */
  focused: boolean
  /** True when this window was actually made invisible for the capture. */
  applied: boolean
}

let registeredChord: string | null = null
/** A second chord press while the capture is pending is ignored, not queued. */
let captureInFlight = false

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    // Never keep the process alive solely for the capture dip.
    timer.unref?.()
  })
}

/**
 * Drop every visible AIPA window out of the frame. Opacity is used first
 * because it neither moves the pet nor changes focus or stacking; hiding is
 * only the fallback for platforms that refuse it.
 */
function dimOwnWindows(): DimmedWindow[] {
  const dimmed: DimmedWindow[] = []
  let windows: BrowserWindow[] = []
  try {
    windows = BrowserWindow.getAllWindows()
  } catch {
    return dimmed
  }
  for (const win of windows) {
    if (!win || win.isDestroyed()) continue
    let visible = false
    try { visible = win.isVisible() } catch { visible = false }
    if (!visible) continue
    let opacity = 1
    let focused = false
    try { opacity = win.getOpacity() } catch { opacity = 1 }
    try { focused = win.isFocused() } catch { focused = false }
    let didHide = false
    let applied = false
    // An already fully transparent window draws nothing; leave it alone.
    if (opacity > 0) {
      try {
        win.setOpacity(0)
        applied = true
      } catch {
        try {
          win.hide()
          didHide = true
          applied = true
        } catch {
          // Nothing more can be done for this window; it may show up in the
          // shot. The alternative — aborting the capture — is worse.
        }
      }
    }
    dimmed.push({ win, opacity, didHide, focused, applied })
  }
  return dimmed
}

/** Put back exactly what was there. Never leave a surface closed or moved. */
function restoreWindows(dimmed: DimmedWindow[]): void {
  for (const item of dimmed) {
    const win = item.win
    if (!win || win.isDestroyed() || !item.applied) continue
    try {
      if (item.didHide) {
        if (item.focused) {
          win.show()
          win.focus()
        } else {
          win.showInactive()
        }
      } else {
        win.setOpacity(item.opacity)
      }
    } catch (err) {
      log.warn('could not restore a window after capture:', cleanError(err))
    }
  }
}

function cleanError(err: unknown): string {
  return (err instanceof Error ? err.message : String(err ?? '')).slice(0, 300)
}

/**
 * Scale down until the PNG data URL fits the renderer-boundary cap. A screen
 * capture is scaled to 1920x1080 first; if PNG compression still leaves it too
 * large, successive 70% steps trade detail for a payload the engine accepts.
 * Returning null is honest: no image at all beats a partial or corrupt one.
 */
function encodeAttachment(image: NativeImage): ScreenAskAttachment | null {
  if (!image || image.isEmpty()) return null
  let current = image
  try {
    const size = current.getSize()
    if (size.width > MAX_CAPTURE_WIDTH || size.height > MAX_CAPTURE_HEIGHT) {
      const scale = Math.min(MAX_CAPTURE_WIDTH / size.width, MAX_CAPTURE_HEIGHT / size.height)
      current = current.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good',
      })
    }
  } catch (err) {
    log.warn('screenshot resize failed:', cleanError(err))
    return null
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    let png: Buffer
    let width = 0
    let height = 0
    try {
      png = current.toPNG()
      const size = current.getSize()
      width = size.width
      height = size.height
    } catch (err) {
      log.warn('screenshot encode failed:', cleanError(err))
      return null
    }
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`
    if (dataUrl.length <= MAX_DATA_URL_CHARS) {
      return { dataUrl, mime: 'image/png', width, height, bytes: png.length }
    }
    const nextWidth = Math.round(width * 0.7)
    const nextHeight = Math.round(height * 0.7)
    if (nextWidth < MIN_CAPTURE_DIMENSION || nextHeight < MIN_CAPTURE_DIMENSION) return null
    try {
      current = current.resize({ width: nextWidth, height: nextHeight, quality: 'good' })
    } catch (err) {
      log.warn('screenshot downscale failed:', cleanError(err))
      return null
    }
  }
  return null
}

/**
 * Pick the display the pointer is on. The chord is pressed in the context the
 * user is looking at, and the cursor is the best available signal for which
 * monitor that is; the primary source is the fallback when the platform does
 * not report `display_id`.
 */
async function captureDisplay(): Promise<ScreenAskAttachment | null> {
  let display: Display | null = null
  try {
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  } catch {
    display = null
  }
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    // Electron preserves aspect ratio within this box. 1920x1080 keeps text
    // legible for a model while bounding the data URL.
    thumbnailSize: { width: MAX_CAPTURE_WIDTH, height: MAX_CAPTURE_HEIGHT },
    fetchWindowIcons: false,
  })
  if (sources.length === 0) return null
  const source = sources.find(item => {
    if (!display || !item.display_id) return false
    return item.display_id === String(display.id)
  }) || sources[0]
  if (!source || !source.thumbnail || source.thumbnail.isEmpty()) return null
  return encodeAttachment(source.thumbnail)
}

/**
 * Capture one frame with AIPA's windows dimmed out. Exported for the harness:
 * production callers should use `runScreenAsk`, which also checks the pet and
 * opens the bar. The image is never written anywhere.
 */
export async function captureScreenForAsk(): Promise<ScreenAskAttachment | null> {
  const dimmed = dimOwnWindows()
  try {
    // One compositor tick is enough for the DWM to present opacity 0. The
    // previous windows are restored in `finally`, even if the grab throws.
    await delay(CAPTURE_DIP_MS)
    return await captureDisplay()
  } catch (err) {
    log.warn('screen capture failed:', cleanError(err))
    return null
  } finally {
    restoreWindows(dimmed)
  }
}

/**
 * The chord's whole action: capture, then hand the in-memory PNG to the pet's
 * quick-ask bar. A disabled or absent pet is a normal no-op — there is no
 * surface to ask on, and capturing with nowhere to put the image would only
 * risk leaving it somewhere.
 */
export async function runScreenAsk(): Promise<boolean> {
  if (captureInFlight) return false
  if (!isClawdAttentionAvailable()) {
    log.debug('screenshot ask ignored: the pet is not running')
    return false
  }
  captureInFlight = true
  try {
    const attachment = await captureScreenForAsk()
    if (!attachment) return false
    return openClawdQuickAskWithAttachment({
      dataUrl: attachment.dataUrl,
      mime: attachment.mime,
      width: attachment.width,
      height: attachment.height,
      bytes: attachment.bytes,
    })
  } finally {
    captureInFlight = false
  }
}

/** Register the chord alongside the pet's other global shortcuts. */
export function registerScreenAsk(): void {
  if (registeredChord) return
  for (const candidate of SCREEN_ASK_CHORDS) {
    let claimed = false
    try {
      claimed = globalShortcut.register(candidate, () => {
        void runScreenAsk()
      })
    } catch (err) {
      log.warn(`failed to register screenshot-ask shortcut ${candidate}:`, cleanError(err))
    }
    if (claimed) {
      registeredChord = candidate
      log.info(`Global screenshot-ask shortcut registered: ${candidate}`)
      return
    }
  }
  log.warn(
    `No screenshot-ask shortcut could be registered; tried ${SCREEN_ASK_CHORDS.join(', ')}. ` +
    'Another application likely owns each one.',
  )
}

/** Release the chord on quit. Unregistering an unheld chord is a no-op. */
export function unregisterScreenAsk(): void {
  if (!registeredChord) return
  const held = registeredChord
  registeredChord = null
  try {
    globalShortcut.unregister(held)
    log.debug(`Global screenshot-ask shortcut released: ${held}`)
  } catch {
    // Already released by `globalShortcut.unregisterAll`.
  }
}

/** The chord this process actually claimed, or null when none was available. */
export function getScreenAskChord(): string | null {
  return registeredChord
}
