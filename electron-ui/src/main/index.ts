import { app, BrowserWindow, Menu, Tray, globalShortcut, nativeImage, shell, session, clipboard, Notification, screen, protocol } from 'electron'
import path from 'path'
import fs from 'fs'
import {
  initClawdIntegration,
  shutdownClawdIntegration,
  getClawdSubmenu,
  getClawdLanguage,
  applyClawdPetPref,
  isClawdAttentionAvailable,
  noteClawdMainWindow,
  openClawdPetMenuPanel,
  setClawdMainWindowRunner,
  showClawdNotice,
  type ClawdPetMenuDirective,
  type ClawdPetMenuPanel,
} from './clawd-integration'
import { refreshClawdTaskBadge } from './clawd-task-badge'
import { scheduleClawdBootGreeting } from './clawd-notice-sources'
import { initClawdAttention, shutdownClawdAttention } from './clawd-attention'
import { startDueReminder, stopDueReminder } from './tasks/due-reminder'
import { startWeeklyReview, stopWeeklyReview } from './tasks/weekly-review'
import { startDayWrap, stopDayWrap } from './tasks/day-wrap'
import { abortAllPluginAi } from './plugins/plugin-services'
import { listNavPlugins } from './plugins/nav-plugin-manager'
import { decodePluginPath, pluginHost } from './plugins/plugin-url'
import { endAllPluginEdits } from './plugins/plugin-edit-session'
import { registerAllHandlers } from './ipc/index'
import { runMainStartupTasks, syncDeptBudgetsFromOrgStore, watchOrgStore } from './startup/main-startup'
import { buildAutomationsSubmenu } from './automation-menu'
import { listAutomationJobs, runAutomationNow, setAutomationPausedAll } from './automation/scheduler'
import type { AutomationJobView } from './automation/types'
import { ptyManager } from './pty/pty-manager'
import { listSessions } from './codex/codex-session-reader'
import { saveNow as saveSessionIndexNow } from './sessions/session-index-cache'
import { getPref, setPref } from './config/config-manager'
import { clearActiveSession, noteActiveSession } from './active-session'
import { claimSummonChord, type SummonChord } from './window/summon'
import {
  CLIPBOARD_QUICK_ACTION_CHORD,
  recordClipboardRegistration,
  recordSummonRegistration,
  showAipaMenuLabel,
} from './window/shortcut-status'
import { createLogger } from './utils/logger'

const log = createLogger('main')
const isDev = process.env.NODE_ENV === 'development'

/**
 * AF3 — the one reversible switch for "does launch open the main window?".
 *
 * `false` (the default) boots AIPA as the desktop pet alone: no renderer
 * window exists until a hand-off asks for one. Flipping it to `true` restores
 * the pre-AF launch: `whenReady` creates the window exactly as it always did.
 * Nothing else changes with the flag — the on-demand path stays in place and
 * simply finds the window already there.
 */
const CREATE_MAIN_WINDOW_AT_LAUNCH = false

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false

/**
 * False until the current main window's renderer has finished its first load.
 * `menu:*` messages are attached by `App`'s first React commit, which happens
 * before `did-finish-load`; sending while this is false would drop them. Reset
 * on every navigation (`did-start-loading`) and set on `did-finish-load`.
 */
let mainWindowReady = false
/**
 * Callbacks waiting for the first `did-finish-load`. A hand-off that creates
 * the window queues here; a hand-off against a reloading window queues here
 * too, so its `menu:*` message is not sent into a page that has no listeners.
 */
const mainWindowReadyWaiters: Array<(win: BrowserWindow) => void> = []

/**
 * The session rows last handed to `rebuildAppMenu`. Automation changes force a
 * rebuild, and the session list is unrelated to them (and expensive to read),
 * so reuse the rows already computed instead of rescanning every transcript.
 */
let appMenuRecentSessions: Electron.MenuItemConstructorOptions[] | null = null
let appMenuBuilt = false
/** Same rows for the tray, reused when only the automations changed. */
let trayRecentSessions: Electron.MenuItemConstructorOptions[] | null = null
/** Coalesces a burst of `automation:changed` broadcasts into one menu rebuild. */
let automationMenuRefreshQueued = false

// Expose quit state for embedded clawd (avoids passing closures through factory)
Object.defineProperty(global, '__aipaIsQuitting', {
  get: () => isQuitting,
  configurable: true,
})

/**
 * Resolve a file from `build/` in both layouts: unpackaged runs read it from the
 * repo, packaged runs from `resources/build` (see extraResources in
 * electron-builder.yml).
 */
function resolveBuildAsset(name: string): string | null {
  const buildDir = app.isPackaged ? path.join(process.resourcesPath, 'build') : path.join(__dirname, '../../build')
  const asset = path.join(buildDir, name)
  return fs.existsSync(asset) ? asset : null
}

/** Window / taskbar icon: the multi-resolution .ico on Windows, PNG elsewhere. */
function resolveAppIcon(): string | null {
  const order = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  for (const name of order) {
    const asset = resolveBuildAsset(name)
    if (asset) return asset
  }
  return null
}

/**
 * Create the main renderer window, or return the live one. It is no longer
 * called only from `whenReady`: `withMainWindow` creates it on demand, so the
 * guard keeps two hand-offs landing at once from opening two windows.
 *
 * `show: false` is for the on-demand path. The window is revealed by the
 * hand-off's own callback once the renderer is ready — which avoids a white
 * flash, and lets `showInactive()`-style hand-offs (the notice log's Tasks
 * row) keep focus where the user put it.
 */
function createWindow(options: { show?: boolean } = {}): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow

  // Restore saved window bounds, or use defaults
  const savedBounds = getPref('windowBounds' as any) as { x: number; y: number; width: number; height: number; isMaximized: boolean } | null

  // Theme-aware startup: read saved theme to set correct initial colors
  const savedTheme = (getPref as any)('theme') || 'light'
  const isLightTheme = savedTheme === 'light' || (savedTheme === 'system' && false) // system theme resolved in renderer
  const bgColor = isLightTheme ? '#f5f5f7' : '#1e1e1e'
  const overlayColor = isLightTheme ? '#f8f8f8' : '#2c2c2c'
  const overlaySymbol = isLightTheme ? '#1a1a1a' : '#cccccc'

  const iconFile = resolveAppIcon()

  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    // Launch (and macOS activate) keep the default: the window appears at
    // once. On-demand creation stays hidden until the hand-off shows it.
    show: options.show !== false,
    width: savedBounds?.width || 1400,
    height: savedBounds?.height || 900,
    minWidth: 800,
    minHeight: 600,
    title: 'AIPA',
    backgroundColor: bgColor,
    ...(iconFile ? { icon: iconFile } : {}),
    // The window has its own title bar (`titleBarStyle: 'hidden'`), so the
    // native menu bar is a second, unexpected strip — and on Windows Chromium
    // claims `Alt+<letter>` for menu mnemonics before the page sees the key,
    // which would swallow the `Alt+1..9` department chords. Hidden, not removed:
    // the accelerators the template defines still work, and Alt reveals the bar
    // only while it is focused, which is the platform's normal behaviour.
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: overlayColor,
      symbolColor: overlaySymbol,
      height: 32,
    },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  }
  // Only set x/y if we have saved position and it's still on a visible display
  if (savedBounds && savedBounds.x !== undefined && savedBounds.y !== undefined) {
    // Validate that at least part of the window is on a visible display
    try {
      const displays = screen.getAllDisplays()
      const centerX = savedBounds.x + (savedBounds.width || 1400) / 2
      const centerY = savedBounds.y + (savedBounds.height || 900) / 2
      const isOnScreen = displays.some(d => {
        const { x, y, width, height } = d.workArea
        return centerX >= x && centerX <= x + width && centerY >= y && centerY <= y + height
      })
      if (isOnScreen) {
        windowOptions.x = savedBounds.x
        windowOptions.y = savedBounds.y
      }
    } catch {
      // If screen API fails, skip position restore — OS will center the window
    }
  }

  mainWindow = new BrowserWindow(windowOptions)
  const win = mainWindow
  mainWindowReady = false
  // Broadcasts that must not create a window read this reference; keep it
  // current even when the window came from the tray/app menu rather than a
  // withClawdMainWindow hand-off.
  noteClawdMainWindow(win)

  // A renderer reload makes the chat view unknown. A conversation the renderer
  // restores re-reports itself through `session:detectInterruption` or
  // `session:setActive`; keeping the previous pointer would let the pet's quick
  // command label a fresh draft with the conversation from before the reload.
  // It also means listeners are being torn down and rebuilt: every hand-off
  // waits for the next `did-finish-load` again.
  win.webContents.on('did-start-loading', () => {
    mainWindowReady = false
    clearActiveSession()
  })

  // The renderer's listeners exist by the time the load event is dispatched
  // (App attaches them during the first React commit), so this is the first
  // moment a `menu:*` send cannot be lost. The empty initial document is
  // ignored: only the app's own document marks the window ready.
  const onFinishedLoad = () => {
    if (win.isDestroyed()) return
    const url = win.webContents.getURL()
    if (!url || url === 'about:blank') return
    if (win !== mainWindow) return
    mainWindowReady = true
    while (mainWindowReadyWaiters.length > 0) {
      const waiter = mainWindowReadyWaiters.shift()
      if (waiter) runMainWindowCallback(win, waiter)
    }
  }
  win.webContents.on('did-finish-load', onFinishedLoad)

  // Restore maximized state after window is created
  if (savedBounds?.isMaximized) {
    mainWindow.maximize()
  }

  // Debounced save of window bounds
  let boundsTimeout: ReturnType<typeof setTimeout> | null = null
  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (boundsTimeout) clearTimeout(boundsTimeout)
    boundsTimeout = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      const isMaximized = mainWindow.isMaximized()
      // Save normal (non-maximized) bounds so restore position is correct
      const bounds = isMaximized ? (mainWindow.getNormalBounds?.() || mainWindow.getBounds()) : mainWindow.getBounds()
      ;(setPref as any)('windowBounds', {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        isMaximized,
      })
    }, 500)
  }
  mainWindow.on('resize', saveBounds)
  mainWindow.on('move', saveBounds)
  mainWindow.on('maximize', saveBounds)
  mainWindow.on('unmaximize', saveBounds)

  // Register IPC handlers BEFORE loading the renderer to eliminate race conditions.
  registerAllHandlers(mainWindow, {
    onAutomationsChanged: scheduleAutomationMenuRefresh,
    // Task mutations reach the badge even when the main window is hidden,
    // which is exactly when the pet is the only thing the user can see.
    onTasksChanged: refreshClawdTaskBadge,
  })

  // Load renderer first — defer heavy clawd init until after renderer is ready.
  // Calling initClawdIntegration synchronously here would block the event loop
  // for seconds (window creation, theme loading, HTTP server, tick loop, etc.),
  // preventing loadFile/loadURL from rendering and causing a black screen.
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.webContents.on('console-message', (e) => {
      const level = (e as any).level ?? 1
      const message = (e as any).message ?? ''
      const line = (e as any).line ?? 0
      const sourceId = (e as any).sourceId ?? ''
      const prefix = ['verbose', 'info', 'warning', 'error'][level] || 'log'
      console.log(`[RENDERER:${prefix}] ${message}  (${sourceId}:${line})`)
    })
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // Detect renderer load failure and attempt recovery
  let loadResolved = false
  mainWindow.webContents.once('did-finish-load', () => {
    loadResolved = true
    log.debug('Renderer did-finish-load fired successfully')
  })
  mainWindow.webContents.once('did-fail-load', (_e: any, errorCode: number, errorDescription: string) => {
    loadResolved = true
    log.warn(`Renderer did-fail-load: ${errorCode} ${errorDescription}`)
    // Attempt a single reload
    if (mainWindow && !mainWindow.isDestroyed()) {
      log.debug('Attempting renderer reload after did-fail-load...')
      mainWindow.webContents.reload()
    }
  })
  // Timeout: if renderer hasn't loaded in 10 seconds, attempt reload
  setTimeout(() => {
    if (!loadResolved && mainWindow && !mainWindow.isDestroyed()) {
      log.warn('Renderer load timeout (10s), attempting reload...')
      mainWindow.webContents.reload()
    }
  }, 10000)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })

  // A renderer that can navigate itself can also hand off a file:// URL to an
  // OS handler; keep the window on the app's own document.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault()
      openExternalSafely(url)
    }
  })
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault()
  })
  // Deny every web permission by default: no device, location, or notification
  // capability is needed (desktop notifications go through
  // `windowShowNotification`). The one exception is clipboard *writes* — the copy
  // buttons in Chat, the source preview and the plugins break without it, and a
  // write only puts user-selected text on the clipboard. Clipboard reads and all
  // other permissions stay denied on both the request and the check path;
  // Chromium consults the check handler for same-origin writes.
  const CLIPBOARD_WRITE = 'clipboard-sanitized-write'
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === CLIPBOARD_WRITE)
  })
  mainWindow.webContents.session.setPermissionCheckHandler((_wc, permission) => permission === CLIPBOARD_WRITE)

  win.on('closed', () => {
    if (win !== mainWindow) return
    mainWindow = null
    mainWindowReady = false
    // Callbacks queued for this renderer cannot run against a window that no
    // longer exists; a later hand-off creates a fresh window and starts over.
    mainWindowReadyWaiters.length = 0
  })

  // Minimize to tray instead of closing
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      win.hide()
    }
  })

  return win
}

/**
 * LAST RESORT ONLY — creates the React main window when none exists.
 *
 * Ordinary tray rows, application-menu rows and global chords must NEVER call
 * this: the desktop pet and its surfaces are the whole UI now, and a menu click
 * must not resurrect the React window. Route those through
 * `openClawdPetMenuPanel` (see the `openPetPanel` helpers below) instead.
 *
 * It remains for exactly one deliberate path: an in-pet "Open in AIPA"
 * hand-off registered through `setClawdMainWindowRunner` — the user explicitly
 * asked for the full window from a pet surface. An OS `activate`
 * (dock/taskbar) opens the pet chat instead.
 *
 * A `menu:*` message sent before the renderer's listeners exist is lost, so
 * this waits for `did-finish-load` (the signal `App`'s first React commit
 * precedes) whenever the window is still loading or reloading. Callers keep
 * their old shape: show/focus, then send.
 */
function withMainWindow(fn: (win: BrowserWindow) => void): void {
  let win = mainWindow
  if (!win || win.isDestroyed()) {
    try {
      win = createWindow({ show: false })
    } catch (err) {
      log.error('Could not create the main window on demand:', String(err))
      return
    }
  }
  if (!win || win.isDestroyed()) return
  if (win === mainWindow && mainWindowReady) {
    runMainWindowCallback(win, fn)
    return
  }
  mainWindowReadyWaiters.push(fn)
}

/** Try/catch around one queued hand-off; a broken callback must not poison the queue. */
function runMainWindowCallback(win: BrowserWindow, fn: (win: BrowserWindow) => void): void {
  if (win.isDestroyed()) return
  try {
    fn(win)
  } catch (err) {
    log.warn('main-window callback threw:', String(err))
  }
}

function setupCSP(): void {
  // Content Security Policy prevents XSS and unauthorized resource loading
  const prodCSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    // Nav plugins are served by the app's own `aipa-plugin:` scheme.
    "frame-src 'self' aipa-plugin:",
  ].join('; ')

  const devCSP = [
    "default-src 'self' http://localhost:5173 ws://localhost:5173",
    "script-src 'self' 'unsafe-eval' http://localhost:5173",
    "style-src 'self' 'unsafe-inline' http://localhost:5173",
    "img-src 'self' data: blob: http://localhost:5173",
    "connect-src 'self' http://localhost:5173 ws://localhost:5173",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-src 'self' aipa-plugin:",
  ].join('; ')

  const csp = isDev ? devCSP : prodCSP
  // The pet pages are the one document family that legitimately embeds SVG
  // through `<object>`: eye tracking and scripted accessories need the SVG
  // document, not an `<img>` frame. The global `object-src 'none'` blocked
  // every such load, so the sprite silently fell back to the image channel
  // (losing the animation) and logged a CSP error on each swap. Relaxed for
  // pet main frames only — every other document keeps `object-src 'none'`.
  const petCsp = (isDev ? devCSP : prodCSP).replace("object-src 'none'", "object-src 'self' file:")

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // Plugin frames are served by our own protocol handler, which sets this
    // header explicitly — and that header is the plugin's only CSP (the frame
    // has its own document, so the app page's policy does not apply there).
    // Overwriting it here stripped the plugin's policy *and* injected
    // `frame-src 'self' aipa-plugin:` into the plugin itself, which made the
    // app refuse to load the frame at all.
    if (details.url.startsWith(`${PLUGIN_SCHEME}://`)) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }
    // Only the pet's own main frames get the object-permitting policy.
    const isPetDocument = details.resourceType === 'mainFrame'
      && details.url.startsWith('file:')
      && /[\\/]clawd[\\/]src[\\/]/.test(details.url)
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [isPetDocument ? petCsp : csp],
      },
    })
  })
}

function createAppMenu(): void {
  // Build recent sessions submenu -- deferred to avoid blocking startup.
  // listSessions() walks every Codex rollout synchronously, which can take
  // seconds with hundreds of sessions. We start with a placeholder and rebuild
  // async. The source is the Codex store, the same one the pet menu's session
  // ring and the chat surface read: a Claude JSONL id is also a UUID, so
  // listing those here produced rows that opened an empty conversation.
  let recentSessionItems: Electron.MenuItemConstructorOptions[] = [{ label: 'Loading...', enabled: false }]

  // Defer session loading to avoid blocking the main process event loop during startup
  setImmediate(() => {
    try {
      const sessions = listSessions()
      const sorted = sessions.sort((a, b) => b.timestamp - a.timestamp).slice(0, 10)
      if (sorted.length > 0) {
        recentSessionItems = sorted.map(s => ({
          label: (s.title || s.lastPrompt || 'Untitled').slice(0, 60),
          click: () => {
            openRecentSessionInPet(s.sessionId)
          },
        }))
      } else {
        recentSessionItems = [{ label: 'No recent sessions', enabled: false }]
      }
    } catch {
      recentSessionItems = [{ label: 'No recent sessions', enabled: false }]
    }
    // Rebuild the menu with actual session data
    rebuildAppMenu(recentSessionItems)
  })

  // Build initial menu with placeholder sessions (deferred load will rebuild)
  rebuildAppMenu(recentSessionItems)
}

/**
 * Menu labels are inline bilingual (`isZh`), matching the tray; the main
 * process does not load the renderer's i18n catalogs.
 */
function isZhMenu(): boolean {
  const prefLang = (getPref as any)('language')
  return prefLang === 'zh-CN' || (prefLang !== 'en' && app.getLocale().toLowerCase().startsWith('zh'))
}

/**
 * The surface ids this file routes to. The integration's exported union still
 * names the original panel set; the factory's `openPetSurface` validates the
 * id against its own registry (`PET_SURFACE_IDS` plus the terminal id), so
 * these are real routes even when the compile-time union has not caught up.
 */
type PetRoutePanel = ClawdPetMenuPanel | 'settings' | 'runs' | 'terminal'

/**
 * Open one pet surface. Returns false when the pet is off, hidden, or the
 * panel is not routable. A false result is never a reason to create the React
 * window the pet surfaces exist to replace.
 */
function openPetPanel(panel: PetRoutePanel, directive?: ClawdPetMenuDirective): boolean {
  // The cast only bridges the narrower integration type; the factory performs
  // the real validation before opening anything.
  return openClawdPetMenuPanel(panel as ClawdPetMenuPanel, directive)
}

/** The pet's chat surface, which is AIPA's home now. */
function openPetChat(directive?: ClawdPetMenuDirective): boolean {
  return openPetPanel('chat', directive)
}

function liveMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

function bringExistingWindowForward(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

/**
 * Hand a `menu:*` message to an ALREADY-created React window. This is the
 * fallback when the pet is not running or is hidden and the user still has a
 * window open from an earlier explicit "open in AIPA" action. It never
 * creates a window: the readiness queue is only reached once `win` exists.
 */
function sendMenuToExistingWindow(channel: string, ...args: unknown[]): boolean {
  const win = liveMainWindow()
  if (!win) return false
  bringExistingWindowForward(win)
  const deliver = (): void => {
    if (win.isDestroyed()) return
    try {
      win.webContents.send(channel, ...args)
    } catch (err) {
      log.warn(`Could not send ${channel} to the existing main window:`, String(err))
    }
  }
  if (win === mainWindow && mainWindowReady) deliver()
  else mainWindowReadyWaiters.push(() => deliver())
  return true
}

/**
 * Tray click / "Show AIPA" / View → Show AIPA. The pet chat is the app's
 * front door; there is no exported "bare ring" opener, so the chat surface is
 * the routable equivalent of the menu. If the pet is gone but a React window
 * already exists, reveal that — but never create one.
 */
function showAipaFromMenu(): void {
  if (openPetChat()) return
  const win = liveMainWindow()
  if (win) {
    bringExistingWindowForward(win)
    return
  }
  log.warn('Show AIPA: the pet chat surface is not routable and no main window exists')
}

/** Tray "New Chat" / File → New Session. Same fresh directive as the pet menu's New Task. */
function newChatFromNativeMenu(): void {
  if (openPetChat({ fresh: true })) return
  // The pet is not up. An existing React window can still start a draft; the
  // active pointer is cleared exactly as the old row did.
  clearActiveSession()
  if (sendMenuToExistingWindow('menu:newSession')) return
  log.warn('New Chat: the pet chat surface is not routable and no main window exists')
}

/**
 * Tray/app-menu recent session. Mirrors the pet menu's `openRecentSession`:
 * open the chat panel first so a hidden pet is a no-op rather than a stray
 * pointer move, then make the chip's conversation the active one.
 */
function openRecentSessionInPet(sessionId: string): void {
  if (openPetChat()) {
    noteActiveSession(sessionId)
    return
  }
  if (sendMenuToExistingWindow('menu:openSession', sessionId)) return
  log.warn(`Recent session ${sessionId}: the pet chat surface is not routable and no main window exists`)
}

/**
 * Automations → "Manage Automations" and the Automations menu section. The
 * pet's runs surface is the management surface now.
 */
function openAutomationsSettings(): void {
  if (openPetPanel('runs')) return
  if (sendMenuToExistingWindow('menu:openAutomations')) return
  log.warn('Automations: the pet runs surface is not routable and no main window exists')
}

/** Edit → Settings, Help → Keyboard Shortcuts / About. The pet settings surface owns all three. */
function openPetSettingsSurface(fallbackChannel: string): void {
  if (openPetPanel('settings')) return
  if (sendMenuToExistingWindow(fallbackChannel)) return
  log.warn('Settings: the pet settings surface is not routable and no main window exists')
}

/** View → Toggle Terminal. The terminal is its own pet surface window. */
function openPetTerminalSurface(): void {
  if (openPetPanel('terminal')) return
  if (sendMenuToExistingWindow('menu:toggleTerminal')) return
  log.warn('Terminal: the pet terminal surface is not routable and no main window exists')
}

/**
 * Tray "Ask about Clipboard" and the clipboard chord. The pet chat surface is
 * the routable ask surface: the quick-command bar has no main-process opener
 * and no prefill channel, so the text stays on the clipboard for the user to
 * paste into the composer this focuses. It never creates the React window.
 */
function askAboutClipboardFromNativeMenu(): void {
  const clipboardText = clipboard.readText().trim()
  if (!clipboardText) {
    log.debug('Clipboard quick action: clipboard is empty')
    return
  }
  if (openPetChat()) return
  if (sendMenuToExistingWindow('menu:clipboardQuickAction', clipboardText)) return
  log.warn('Clipboard quick action: the pet chat surface is not routable and no main window exists')
}

/**
 * A native menu cannot show an error, and the React window is no longer a
 * surface we may create for one. The pet notice says what was refused without
 * changing any state; when the pet is not running the refusal is only logged
 * (the menu rows already describe the real state, since nothing changed).
 */
function showAutomationMenuError(message: string): void {
  log.warn(message)
  const zh = isZhMenu()
  try {
    showClawdNotice({
      kind: 'warning',
      title: zh ? '定时任务' : 'Automations',
      message,
      pill: 'AIPA',
      mode: 'error',
      lang: getClawdLanguage(),
      clickAction: 'none',
      typed: true,
    }, 9000)
  } catch (err) {
    log.warn('Could not show the automation error in the pet:', String(err))
  }
}

function runAutomationNowFromMenu(id: string): void {
  const result = runAutomationNow(id)
  if (result.ok) return
  // The menu snapshot can be stale: the job may have started or been deleted
  // between the last rebuild and the click. A native menu has nowhere to show
  // an error, so the pet speaks the refusal instead of swallowing it — never
  // the React window.
  showAutomationMenuError(
    isZhMenu()
      ? `无法立即运行该定时任务：${result.error}`
      : `Could not run this automation now: ${result.error}`,
  )
}

/**
 * Flip the global pause from a menu row. The success path needs no menu work
 * here: `setAutomationPausedAll` persists and broadcasts `automation:changed`,
 * and that broadcast is what rebuilds both menus from the new state.
 */
function toggleAutomationPause(pausedNow: boolean): void {
  let result: ReturnType<typeof setAutomationPausedAll>
  try {
    result = setAutomationPausedAll(!pausedNow)
  } catch (err) {
    log.warn('Pause-all toggle failed:', String(err))
    return
  }
  if (result.ok) return
  // Same surface as a refused run-now: a native menu cannot show an error, and
  // nothing changed, so the rows on screen still describe the real state.
  showAutomationMenuError(
    isZhMenu()
      ? `无法切换全部定时任务：${result.error}`
      : `Could not toggle all automations: ${result.error}`,
  )
}

/** The Automations row, with the job list read fresh at rebuild time. */
function automationsMenuItem(isZh: boolean): Electron.MenuItemConstructorOptions {
  let jobs: AutomationJobView[] = []
  let pausedAll = false
  try {
    // Jobs and the pause come from one read so the toggle row and every job
    // row describe the same snapshot.
    const listed = listAutomationJobs()
    jobs = listed.jobs
    pausedAll = listed.limits.pausedAll
    noteAutomationPause(pausedAll)
  } catch (err) {
    // A broken automation store must not take the whole menu down. The pause
    // is unknown here; with no jobs listed the toggle row is disabled, so the
    // submenu makes no claim about a schedule it could not read.
    log.warn('Could not list automations for the menu:', String(err))
  }
  return {
    label: isZh ? '定时任务' : 'Automations',
    submenu: buildAutomationsSubmenu(jobs, {
      isZh,
      pausedAll,
      runNow: runAutomationNowFromMenu,
      onTogglePauseAll: () => toggleAutomationPause(pausedAll),
      openSettings: openAutomationsSettings,
    }),
  }
}

/**
 * The scheduler broadcasts `automation:changed` for create/edit/delete,
 * enable/disable and the start/end of a run. That is the only refresh signal:
 * rebuilding on every tick would burn main-process time for a menu that cannot
 * have changed. Bursts (a run start and finish, or one workflow deletion
 * disabling several jobs) coalesce into a single rebuild.
 */
function scheduleAutomationMenuRefresh(): void {
  if (!appMenuBuilt && !tray) return
  if (automationMenuRefreshQueued) return
  automationMenuRefreshQueued = true
  setImmediate(() => {
    automationMenuRefreshQueued = false
    if (isQuitting) return
    if (appMenuBuilt && appMenuRecentSessions) rebuildAppMenu(appMenuRecentSessions)
    // Sessions did not change, and rescanning them synchronously here would
    // turn a background run's start/finish into main-process work.
    if (tray) rebuildTrayMenu({ reuseSessionCache: true })
  })
}

function rebuildAppMenu(recentSessionItems: Electron.MenuItemConstructorOptions[]): void {
  const isZh = isZhMenu()
  const template = Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        // Every row below routes to a pet surface (or an already-open React
        // window as a last resort). Rows with no pet equivalent — Open Folder,
        // Export Conversation — are omitted instead of creating the window the
        // pet exists to replace.
        { label: 'New Session', accelerator: 'CmdOrCtrl+N', click: () => newChatFromNativeMenu() },
        {
          label: 'Recent Sessions',
          submenu: recentSessionItems,
        },
        { type: 'separator' },
        automationsMenuItem(isZh),
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => openPetSettingsSurface('menu:openSettings') },
      ],
    },
    {
      label: 'View',
      submenu: [
        // Deliberately no accelerator: the summon chord is registered globally,
        // and a menu accelerator only fires while AIPA itself is focused — it
        // would double-fire with the global registration whenever the app is in
        // front. This row is the fallback when another app owns every chord.
        { label: showAipaMenuLabel(isZh), click: () => showAipaFromMenu() },
        { type: 'separator' },
        // Toggle Terminal has a pet surface of its own. Sidebar, Command
        // Palette (its quick-command bar has no main-process route), Focus
        // Mode and Always on Top are React-window-only, so they are omitted.
        { label: 'Toggle Terminal', accelerator: 'CmdOrCtrl+`', click: () => openPetTerminalSurface() },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', click: () => openPetSettingsSurface('menu:keyboardShortcuts') },
        { type: 'separator' },
        // The settings surface's Version section answers "which AIPA is this?".
        { label: 'About AIPA', click: () => openPetSettingsSurface('menu:about') },
        {
          label: 'Open Config Folder',
          click: () => {
            const configDir = path.join(require('os').homedir(), '.claude')
            shell.openPath(configDir)
          },
        },
      ],
    },
  ])
  Menu.setApplicationMenu(template)
  appMenuRecentSessions = recentSessionItems
  appMenuBuilt = true
}

function createTray(): void {
  // build/tray.png is a 32x32 glyph — Windows scales it to the 16/20/24px the
  // taskbar asks for at the current DPI. It must be a raster file:
  // nativeImage.createFromDataURL cannot decode SVG, and an undecodable source
  // leaves an invisible tray icon (a blank slot in the notification area).
  const trayAsset = resolveBuildAsset('tray.png') ?? resolveAppIcon()
  const trayIcon = trayAsset ? nativeImage.createFromPath(trayAsset) : nativeImage.createEmpty()
  if (trayIcon.isEmpty()) {
    log.warn('createTray: no usable icon found in build/ — skipping tray')
    return
  }

  // Hand Windows 32px and let it scale down for the tray (16px at 100% DPI, 24px
  // at 150%) — upscaling a 16px source would be visibly soft.
  tray = new Tray(trayIcon.resize({ width: 32, height: 32 }))
  tray.setToolTip('AIPA - AI Personal Assistant')

  // Build tray menu with placeholder, then rebuild async with real session data
  rebuildTrayMenu()

  // Rebuild tray menu dynamically on right-click so recent sessions stay current
  tray.on('right-click', () => {
    rebuildTrayMenu()
  })

  // Single click on the tray icon asks for AIPA. A visible React window can
  // still be hidden (no creation involved), but everything else opens the pet
  // chat — the tray click never creates the React window.
  tray.on('click', () => {
    const win = liveMainWindow()
    if (win && win.isVisible()) {
      win.hide()
      return
    }
    showAipaFromMenu()
  })
}

/**
 * The global automation pause last read by `automationsMenuItem`. The tray
 * tooltip repeats it because the tray icon is the one automation surface that
 * stays visible with the window closed, and "why did nothing run overnight?"
 * should be answerable by hovering it.
 */
let automationPausedAll = false
/** Session count for the tooltip, cached so a pause change need not rescan. */
let traySessionCount: number | null = null

function trayTooltipText(): string {
  let text = 'AIPA - AI Personal Assistant'
  if (traySessionCount !== null) text += ` (${traySessionCount} sessions)`
  if (automationPausedAll) text += ' — Automations paused'
  return text
}

/**
 * Record the pause read from the scheduler and refresh the tooltip when it
 * changed. `rebuildTrayMenu({ reuseSessionCache: true })` — the path a pause
 * broadcast takes — deliberately skips the session scan, so the tooltip has to
 * be caught up from the count already on screen.
 */
function noteAutomationPause(pausedAll: boolean): void {
  if (pausedAll === automationPausedAll) return
  automationPausedAll = pausedAll
  if (tray && !tray.isDestroyed()) tray.setToolTip(trayTooltipText())
}

/** Update tray tooltip with session count */
function updateTrayTooltip(): void {
  if (!tray) return
  try {
    traySessionCount = listSessions().length
  } catch {
    traySessionCount = null
  }
  tray.setToolTip(trayTooltipText())
}

/**
 * Rebuild the tray context menu with current state (recent sessions, theme).
 *
 * `reuseSessionCache` is for rebuilds caused by something other than the
 * session list (automations): re-reading every transcript synchronously would
 * block the main process for a menu section that cannot have changed.
 */
function rebuildTrayMenu(options: { reuseSessionCache?: boolean } = {}): void {
  if (!tray) return

  // Detect current locale
  const isZh = isZhMenu()

  // Fetch recent sessions (last 5, sorted by timestamp desc)
  let recentSessionItems: Electron.MenuItemConstructorOptions[]
  if (options.reuseSessionCache && trayRecentSessions) {
    recentSessionItems = trayRecentSessions
  } else {
    recentSessionItems = []
    try {
      const sessions = listSessions()
      const sorted = sessions.sort((a, b) => b.timestamp - a.timestamp).slice(0, 5)
      if (sorted.length > 0) {
        recentSessionItems = sorted.map(s => ({
          label: (s.title || s.lastPrompt || 'Untitled').slice(0, 50),
          click: () => {
            openRecentSessionInPet(s.sessionId)
          },
        }))
      } else {
        recentSessionItems = [{ label: isZh ? '暂无最近会话' : 'No recent sessions', enabled: false }]
      }
    } catch {
      recentSessionItems = [{ label: isZh ? '暂无最近会话' : 'No recent sessions', enabled: false }]
    }
    trayRecentSessions = recentSessionItems
  }

  // Detect current theme
  const currentTheme = (getPref as any)('theme') || 'light'
  const themeLabel = isZh
    ? (currentTheme === 'light' ? '切换为深色主题' : '切换为浅色主题')
    : (currentTheme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme')

  // Get working directory
  const workingDir = (getPref as any)('workingDir') || require('os').homedir()

  // Desktop Pet (Clawd) menu integration
  const clawdSubmenu = getClawdSubmenu(isZh, () => rebuildTrayMenu())

  const contextMenu = Menu.buildFromTemplate([
    {
      label: showAipaMenuLabel(isZh),
      click: () => showAipaFromMenu(),
    },
    { type: 'separator' },
    {
      label: isZh ? '新建会话' : 'New Chat',
      // Same fresh directive the pet menu's New Task uses.
      click: () => newChatFromNativeMenu(),
    },
    // Automations sit next to New Chat because both are ways to start work;
    // everything after this point is navigation or app-level settings.
    automationsMenuItem(isZh),
    {
      label: isZh ? '询问剪贴板内容' : 'Ask about Clipboard',
      click: () => askAboutClipboardFromNativeMenu(),
    },
    {
      label: isZh ? '最近会话' : 'Recent Sessions',
      submenu: recentSessionItems,
    },
    { type: 'separator' },
    clawdSubmenu,
    { type: 'separator' },
    {
      label: themeLabel,
      click: () => {
        const newTheme = currentTheme === 'light' ? 'vscode' : 'light'
        setPref('theme', newTheme)
        // Same sync path as `prefs:set` (config-handlers): the running pet has
        // its own in-memory theme and only repaints when it is told. This is
        // the whole point of the toggle now that the pet may be the only UI.
        applyClawdPetPref('appTheme', newTheme)
        // Keep an already-open renderer in step; never create one for a theme
        // flip.
        const win = liveMainWindow()
        if (win && mainWindowReady) {
          try {
            win.webContents.send('menu:themeChanged', newTheme)
          } catch (err) {
            log.warn('Could not send theme change to the existing main window:', String(err))
          }
        }
        // Rebuild tray menu to update the theme label
        rebuildTrayMenu()
      },
    },
    {
      label: isZh ? '打开工作目录' : 'Open Working Directory',
      click: () => {
        shell.openPath(workingDir)
      },
    },
    { type: 'separator' },
    {
      label: isZh ? '退出 AIPA' : 'Quit AIPA',
      click: () => {
        isQuitting = true
        app.quit()
      },
    },
  ])
  tray.setContextMenu(contextMenu)
  // The tooltip carries the session count, so it needs the same scan the
  // cached rebuild just skipped.
  if (!options.reuseSessionCache) updateTrayTooltip()
}

/**
 * The chord actually claimed for "summon AIPA", or null when every candidate
 * was refused. The value is the truth: nothing in the app may advertise a
 * chord that is not in this variable.
 */
let summonShortcutChord: SummonChord | null = null
/** Registration runs from `whenReady`; a re-evaluated module must not re-claim. */
let summonShortcutAttempted = false
/** The unavailable notice is a once-per-launch message, not a per-window one. */
let summonUnavailableNoticeSent = false
/**
 * Set when registration failed before the pet was up. `bootPetSurfaces` calls
 * `notifySummonUnavailable` once the HUD exists; this keeps that call from
 * speaking on every normal launch.
 */
let summonUnavailableNoticeNeeded = false

/**
 * Tell the user, once, that no global chord could be claimed. The pet is the
 * surface that exists at launch, so its HUD says so; nothing is queued for a
 * React window that may never be created. If the pet never comes up, the warn
 * line in `registerSummonShortcut` (which chords were tried, what still works)
 * is the remaining trace.
 */
function notifySummonUnavailable(): void {
  if (!summonUnavailableNoticeNeeded || summonUnavailableNoticeSent) return
  // Hotkeys are registered a turn before the pet boots. Returning here leaves
  // the notice pending; `bootPetSurfaces` retries once the pet is running.
  if (!isClawdAttentionAvailable()) return
  summonUnavailableNoticeSent = true
  const zh = isZhMenu()
  const shown = showClawdNotice({
    kind: 'warning',
    title: zh ? '唤出快捷键不可用' : 'Summon shortcut unavailable',
    message: zh
      ? '所有候选全局快捷键都被其他程序占用。请从托盘菜单或应用菜单打开 AIPA。'
      : 'Every candidate global shortcut is owned by another app. Open AIPA from the tray or app menu.',
    pill: '',
    mode: 'error',
    lang: getClawdLanguage(),
    clickAction: 'none',
    typed: true,
  }, 12000)
  if (!shown) log.debug('Summon-unavailable notice could not be shown (pet unavailable)')
}

/**
 * Register the global summon hotkey.
 *
 * Each candidate is claimed in priority order; the first the OS answers yes to
 * wins. A chord owned by another application is not silently replaced by
 * "nothing configured": the fallbacks exist precisely so a collision costs a
 * different chord rather than the whole feature. When even the last one is
 * refused, the renderer is told so it can point at View → Show AIPA instead of
 * a hotkey that does nothing.
 */
function registerSummonShortcut(): void {
  if (summonShortcutAttempted) return
  summonShortcutAttempted = true

  const onTrigger = () => {
    // The pet chat surface is the composer now: opening it puts the user in
    // the same "start typing" state `menu:quickCapture` did, without creating
    // the React window. A hidden or sleeping pet returns false (no surface),
    // which is the same no-op the old chord had when no window could be shown.
    if (!openPetChat()) log.warn('Summon chord: the pet chat surface is not routable')
  }

  const { chord, attempts } = claimSummonChord(candidate => globalShortcut.register(candidate, onTrigger))
  summonShortcutChord = chord
  // The status snapshot is built from this exact result — not from a second
  // guess at which chord won. Settings may only report what was recorded here.
  recordSummonRegistration({ chord, attempts })

  if (chord) {
    log.info(`Global summon shortcut registered: ${chord}`)
  } else {
    log.warn(
      `No global summon shortcut could be registered; tried ${attempts.map(a => a.chord).join(', ')}. ` +
      'globalShortcut.register refused each one — another application almost certainly owns it. ' +
      `View > ${showAipaMenuLabel(false)} in the app menu still opens the pet chat.`,
    )
    summonUnavailableNoticeNeeded = true
    notifySummonUnavailable()
  }
}

function registerGlobalHotkey(): void {
  registerSummonShortcut()

  // Quick clipboard action — reads the clipboard and focuses the pet's chat
  // composer. Never opens the React window.
  const clipboardRegistered = globalShortcut.register(
    CLIPBOARD_QUICK_ACTION_CHORD,
    () => askAboutClipboardFromNativeMenu(),
  )
  // Same boolean the OS returned; the status snapshot never re-derives it.
  recordClipboardRegistration(clipboardRegistered)
  if (clipboardRegistered) {
    log.info(`Global hotkey registered: ${CLIPBOARD_QUICK_ACTION_CHORD} (clipboard quick action)`)
  } else {
    log.warn(`Failed to register global hotkey: ${CLIPBOARD_QUICK_ACTION_CHORD}`)
  }
}

/**
 * Open a URL outside the app, but only for schemes that are safe to hand to the
 * OS. Without this allowlist, renderer content (or a prompt-injected plugin)
 * can pass `file:` / `ms-msdt:` / `search-ms:` and get the shell to execute or
 * open something other than a web page.
 */
function openExternalSafely(rawUrl: string): void {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    log.warn('Refused to open malformed URL:', rawUrl)
    return
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    log.warn('Refused to open non-web URL:', parsed.protocol)
    return
  }
  shell.openExternal(rawUrl).catch(err => log.warn('openExternal failed:', String(err)))
}

/** Is `url` a document the app itself loaded (renderer bundle or Vite server)? */
function isAppUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    if (isDev) return url.origin === 'http://localhost:5173'
    if (url.protocol !== 'file:') return false
    const rendererDir = path.resolve(__dirname, '../renderer')
    const target = path.resolve(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'))
    const rel = path.relative(rendererDir, target)
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  } catch {
    return false
  }
}

/**
 * Dedicated scheme for plugin iframes
 * (`aipa-plugin://p-<slug>-<hash>/C:/…/plugin/index.html`).
 *
 * Why not `file://`: a file-backed frame with `allow-same-origin` inherits the
 * renderer's origin, so a plugin could reach `window.parent`'s document and the
 * app's own `localStorage`. A custom scheme gives each plugin a real, distinct
 * origin (one host per plugin, see `plugin-url.ts`), so it can keep
 * `allow-same-origin` — which `localStorage` requires — while `parent.document`
 * and sibling plugins stay out of reach. The `aipa:invoke` postMessage bridge is
 * the only host channel, and `postMessage` needs no shared origin.
 *
 * Only files inside a plugin directory discovered by the scanner are served.
 */
const PLUGIN_SCHEME = 'aipa-plugin'

const PLUGIN_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

function registerPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([{
    scheme: PLUGIN_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  }])
}

function servePluginProtocol(): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const plugins = listNavPlugins()
      // The host names the plugin: resolving the file against that plugin's own
      // directory is what isolates one plugin's assets from another's.
      const plugin = plugins.find(p => pluginHost(p.manifest.id) === url.host)
      if (!plugin) {
        log.warn(`Blocked aipa-plugin request for unknown host: ${url.host}`)
        return new Response('Forbidden', { status: 403 })
      }
      const filePath = path.resolve(decodePluginPath(url.pathname))
      const rel = path.relative(path.resolve(plugin.dirPath), filePath)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        log.warn(`Blocked plugin asset escaping ${plugin.dirPath}: ${filePath}`)
        return new Response('Forbidden', { status: 403 })
      }
      const data = await fs.promises.readFile(filePath)
      const ext = path.extname(filePath).toLowerCase()
      const mime = PLUGIN_MIME[ext] || 'application/octet-stream'
      return new Response(data, {
        headers: {
          'content-type': mime,
          // A plugin editing its own files must see the change on reload.
          'cache-control': 'no-store',
          // The frame's own document needs its own policy: scripts and styles
          // only from the plugin's origin, no network egress at all (plugins
          // reach the host through the postMessage bridge, not fetch), and
          // inline script allowed because plugin authors ship single-file HTML.
          ...(ext === '.html'
            ? {
                'content-security-policy': [
                  "default-src 'self'",
                  "script-src 'self' 'unsafe-inline'",
                  "style-src 'self' 'unsafe-inline'",
                  "img-src 'self' data: blob:",
                  "font-src 'self' data:",
                  "connect-src 'none'",
                  "object-src 'none'",
                  "base-uri 'none'",
                  "frame-src 'none'",
                ].join('; '),
              }
            : {}),
        },
      })
    } catch (err) {
      log.warn('aipa-plugin request failed:', String(err))
      return new Response('Not found', { status: 404 })
    }
  })
}

registerPluginScheme()

// LAST RESORT — the pet's explicit "Open in AIPA" hand-offs (openMain, an org
// panel's "open in main", a notice whose only destination is the full app)
// still create the React window when the user asks for it from inside a pet
// surface. Ordinary tray/menu/chord entries never reach this runner; they route
// to pet surfaces above.
setClawdMainWindowRunner(withMainWindow)

/**
 * AF1 — boot the pet with no main window to point at.
 *
 * Attention, the integration, the boot greeting and the tray's pet submenu all
 * exist without a renderer window. Only the hand-offs in `petMenuCallbacks`
 * (new chat, settings, tasks, a recent session, a notice row) need one, and
 * those now create it through `withClawdMainWindow`.
 *
 * Deferred a turn so the tray and the global hotkeys are registered first: with
 * the window absent they are the only way to summon AIPA, and they must not
 * wait on the pet's heavier init.
 */
function bootPetSurfaces(): void {
  try {
    // Attention first: it only registers focus listeners and a window
    // getter, and events must be routable as soon as a bridge can raise one.
    initClawdAttention(() => mainWindow)
    // No window yet is a supported state: the pet's own surfaces (menu,
    // bubbles, brief, notices) do not need one; only hand-offs do.
    initClawdIntegration(mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)
    scheduleClawdBootGreeting()
    rebuildTrayMenu()
  } catch (err) {
    log.warn('initClawdIntegration failed (non-fatal):', String(err))
  }
  // Registration failed before this boot, so the HUD was not there to hear it.
  // A no-op on every normal launch (`summonUnavailableNoticeNeeded` is false).
  notifySummonUnavailable()
  // After the task store exists and attention can route a raise. The
  // scheduler checks immediately (silent before 08:00), then on a daily
  // timer aimed at the next local 08:00, a minute heartbeat and system
  // resume. It never writes a task; it only reads the store and speaks
  // through the attention queue.
  try {
    startDueReminder({ getQuitting: () => isQuitting })
  } catch (err) {
    log.warn('startDueReminder failed (non-fatal):', String(err))
  }
  // The once-a-week look back at the week that just ended, on the same
  // scheduler discipline (Monday 08:00, a minute heartbeat, resume). It
  // only reads the store and speaks through the attention queue; it never
  // writes a task.
  try {
    startWeeklyReview({ getQuitting: () => isQuitting })
  } catch (err) {
    log.warn('startWeeklyReview failed (non-fatal):', String(err))
  }
  // The opt-in evening wrap: one card at 18:30 local saying what got done
  // today and what waits for tomorrow. Off unless `petEveningWrap` is true;
  // when disabled it never reads the store or raises anything.
  try {
    startDayWrap({
      getQuitting: () => isQuitting,
      getEnabled: () => getPref('petEveningWrap') === true,
    })
  } catch (err) {
    log.warn('startDayWrap failed (non-fatal):', String(err))
  }
}

app.whenReady().then(() => {
  // Ensure Windows groups all windows from this process under one taskbar button.
  // Must match the appId used in electron-builder.yml and be set before any
  // BrowserWindow is created.
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.anthropic.claude-code-ui')
  }

  try {
    servePluginProtocol()
  } catch (err) {
    log.warn('registerPluginProtocol failed (non-fatal):', String(err))
  }

  try {
    setupCSP()
  } catch (err) {
    log.warn('setupCSP failed (non-fatal):', String(err))
  }
  try {
    createAppMenu()
  } catch (err) {
    log.warn('createAppMenu failed (non-fatal):', String(err))
  }

  // Durable startup work that used to live only in the React renderer's init
  // effect (App.tsx). A pet-only launch has no window to run it, so main does
  // the same idempotent writes here: seed presets, migrate prefs, purge the
  // trash holding areas, set the onboarding flag, and derive the handbook
  // snapshot from the org store. It runs before the automation scheduler starts
  // so a due job's first tick already sees the handbook.
  try {
    runMainStartupTasks()
  } catch (err) {
    log.warn('runMainStartupTasks failed (non-fatal):', String(err))
  }

  // AF3 — the single switch. `false` (default) boots pet-only; `true` restores
  // the old launch-with-window behaviour with no other change.
  if (CREATE_MAIN_WINDOW_AT_LAUNCH) {
    try {
      createWindow()
    } catch (err) {
      log.error('createWindow failed at launch:', String(err))
    }
  }

  // IPC handlers must exist even with zero windows: the pet's hosted menu
  // panels (brief, notices, history, memory, tasks, settings, chat) invoke the
  // same channels the renderer does, and nothing else registers them at boot.
  // `createWindow` re-registers only the live-window reference later.
  try {
    registerAllHandlers(mainWindow && !mainWindow.isDestroyed() ? mainWindow : null, {
      onAutomationsChanged: scheduleAutomationMenuRefresh,
      onTasksChanged: refreshClawdTaskBadge,
    })
  } catch (err) {
    log.warn('registerAllHandlers failed (non-fatal):', String(err))
  }

  // The scheduler owns the live cap list and loads it when it starts, so the
  // membership refresh has to come after `registerAllHandlers`. Idempotent: a
  // tree whose memberships already match writes nothing.
  try {
    syncDeptBudgetsFromOrgStore()
  } catch (err) {
    log.warn('syncDeptBudgetsFromOrgStore failed (non-fatal):', String(err))
  }
  // The pet org panel edits the tree through `org:save`; keep the derived
  // handbook snapshot and cap membership in step without a React window.
  try {
    watchOrgStore()
  } catch (err) {
    log.warn('watchOrgStore failed (non-fatal):', String(err))
  }

  try {
    createTray()
  } catch (err) {
    log.warn('createTray failed (non-fatal):', String(err))
  }
  try {
    registerGlobalHotkey()
  } catch (err) {
    log.warn('registerGlobalHotkey failed (non-fatal):', String(err))
  }

  // The pet comes up after the tray and hotkeys, so a slow pet init can never
  // delay the only surfaces available while there is no window.
  setImmediate(bootPetSurfaces)

  log.info(
    CREATE_MAIN_WINDOW_AT_LAUNCH
      ? 'AIPA started (main window at launch)'
      : 'AIPA started (pet only; main window created on demand)',
  )

  app.on('activate', () => {
    // A dock/taskbar activation is a request to see AIPA, not a request to
    // resurrect the retired React window. `showAipaFromMenu` opens the pet's
    // chat surface and — if the pet is not routable — raises an existing React
    // window, but never creates one.
    showAipaFromMenu()
  })
})

app.on('window-all-closed', () => {
  // The pet is a zero-window application. While it is running, losing the last
  // window (a crash, a destroyed renderer) must not take the pet, the tray, the
  // hotkeys or the automation scheduler with it. Quit through the explicit
  // paths instead (tray Quit, Cmd+Q, the app menu); those run `before-quit`,
  // which still destroys PTYs and the pet.
  if (isClawdAttentionAvailable()) return
  // Pet not running: preserve the legacy behaviour — nothing is left to keep.
  ptyManager.destroyAll()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  isQuitting = true
  // Stop the due reminder first: its timers must not fire while the surfaces
  // below are being torn down.
  try { stopDueReminder() } catch { /* best-effort */ }
  try { stopWeeklyReview() } catch { /* best-effort */ }
  try { stopDayWrap() } catch { /* best-effort */ }
  // Run clawd cleanup hooks (registered during initClawdIntegration)
  try { shutdownClawdAttention() } catch { /* best-effort */ }
  try { shutdownClawdIntegration() } catch { /* best-effort */ }
  // The session list no longer flushes its summary index inline (that was
  // ~400ms of blocking work on the first list of a launch); the debounced
  // writer does it, but a quit before the debounce fires would lose the
  // whole cold scan and pay for it again next launch.
  try { saveSessionIndexNow() } catch { /* best-effort */ }
  ptyManager.destroyAll()
  abortAllPluginAi()
  endAllPluginEdits()
  globalShortcut.unregisterAll()
})

// `before-quit` covers a normal quit; `will-quit` is the last point at which
// the OS still lets us release accelerators, and catches quit paths that do not
// go through `before-quit`. Releasing twice is harmless — unregistering a chord
// that is not held is a no-op.
app.on('will-quit', () => {
  log.debug(`Releasing global shortcuts (summon chord: ${summonShortcutChord ?? 'none'})`)
  globalShortcut.unregisterAll()
})
