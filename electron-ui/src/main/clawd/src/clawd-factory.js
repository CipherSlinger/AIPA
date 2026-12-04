/**
 * clawd-factory.js — Embeddable Clawd desktop pet for AIPA.
 *
 * Wraps clawd-on-desk's standalone main.js into a factory function that
 * AIPA's main process can call to initialize the pet within its own
 * Electron lifecycle.
 *
 * Usage from AIPA:
 *   const createClawd = require('./clawd/src/clawd-factory')
 *   const clawd = createClawd({ mainWindow, isQuitting })
 *   clawd.notifyState('thinking', sessionId)
 */

const { app, BrowserWindow, screen, Menu, ipcMain, globalShortcut, nativeTheme, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { pathToFileURL } = require("url");
const { applyStationaryCollectionBehavior } = require("./mac-window");
const hitGeometry = require("./hit-geometry");
const animationCycle = require("./animation-cycle");
const { findNearestWorkArea, computeLooseClamp, SYNTHETIC_WORK_AREA } = require("./work-area");
const { getLaunchSizingWorkArea, getProportionalPixelSize } = require("./size-utils");
const { createRendererConfigChannel } = require("./renderer-config-channel");
const { PANELS_IN_MENU } = require("./panels-in-menu");

// Upstream 1.7 delivers the theme config to the sandboxed preloads over
// synchronous IPC (`renderer-config:get-pet` / `renderer-config:get-hit`)
// instead of `--theme-config=` command-line arguments, which could exceed the
// Windows 32,767-character command-line limit. Register the channels before
// any window loads so the preload's first sendSync finds a listener. The
// factory previously passed the config only via additionalArguments, leaving
// these channels unhandled.
const rendererConfigChannel = createRendererConfigChannel({ ipcMain });

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";
const isWin = process.platform === "win32";
const LINUX_WINDOW_TYPE = "toolbar";


// ── Windows: FFI for taskbar hiding ──
// On Windows, transparent BrowserWindows get WS_EX_APPWINDOW style which
// forces a taskbar button. We apply modifications BEFORE showInactive() so
// Windows never creates the taskbar button in the first place.
const GWL_EXSTYLE = -20;
const WS_EX_APPWINDOW = 0x00040000;
const WS_EX_TOOLWINDOW = 0x00000080;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SW_SHOWNA = 8;
const SW_HIDE = 0;

let _win32ffi = null;
if (isWin) {
  try {
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    _win32ffi = {
      GetWindowLongPtrW: user32.func("intptr __stdcall GetWindowLongPtrW(intptr hWnd, int nIndex)"),
      SetWindowLongPtrW: user32.func("intptr __stdcall SetWindowLongPtrW(intptr hWnd, int nIndex, intptr dwNewLong)"),
      ShowWindow: user32.func("bool __stdcall ShowWindow(intptr hWnd, int nCmdShow)"),
      SetWindowPos: user32.func("bool __stdcall SetWindowPos(intptr hWnd, intptr hWndInsertAfter, int X, int Y, int cx, int cy, unsigned int uFlags)"),
      AllowSetForegroundWindow: user32.func("bool __stdcall AllowSetForegroundWindow(unsigned int dwProcessId)"),
    };
  } catch (err) {
    console.warn("Clawd: koffi FFI not available:", err.message);
  }
}

/**
 * Hide window from taskbar. Applied BEFORE showInactive() so Windows
 * never creates the taskbar button.
 *
 * IMPORTANT: we use the HWND from getNativeWindowHandle() directly — NOT
 * GetAncestor(hwnd, GA_ROOT) — because the pet window has `parent` set to
 * AIPA's main window, so GetAncestor returns the parent HWND, not the pet's.
 */
function forceHideFromTaskbarWin(browserWin) {
  if (!isWin || !_win32ffi) return;
  try {
    const buf = browserWin.getNativeWindowHandle();
    let hwnd = buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
    if (!hwnd) return;

    console.log("Clawd: taskbar FFI — hwnd 0x" + hwnd.toString(16));

    // Step 1: Modify extended window style — strip WS_EX_APPWINDOW, add WS_EX_TOOLWINDOW
    const exStyle = Number(_win32ffi.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
    const newExStyle = (exStyle & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;
    if (newExStyle !== exStyle) {
      _win32ffi.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, newExStyle);
      console.log("Clawd: taskbar FFI — exStyle 0x" + exStyle.toString(16), "→ 0x" + newExStyle.toString(16));
    }

    // Step 2: Flush style changes without activating the window or adding to taskbar
    if (_win32ffi.SetWindowPos) {
      _win32ffi.SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE);
    } else {
      _win32ffi.ShowWindow(hwnd, SW_SHOWNA);
    }
  } catch (err) {
    console.warn("Clawd: forceHideFromTaskbar failed:", err.message);
  }
}



// ── Window size presets ──
const SIZES = {
  S: { width: 200, height: 200 },
  M: { width: 280, height: 280 },
  L: { width: 360, height: 360 },
};

// ── Settings (prefs.js + settings-controller.js) ──
const prefsModule = require("./prefs");
const { createSettingsController } = require("./settings-controller");
const loginItemHelpers = require("./login-item");
const { createTranslator } = require("./i18n");

// In embedded mode, use AIPA's userData path for clawd prefs
const PREFS_PATH = path.join(app.getPath("userData"), "clawd-prefs.json");
const _initialPrefsLoad = prefsModule.load(PREFS_PATH);

function _installAutoStartHook() {
  const { registerHooks } = require("../hooks/install.js");
  registerHooks({ silent: true, autoStart: true, port: getHookServerPort() });
}
function _uninstallAutoStartHook() {
  const { unregisterAutoStart } = require("../hooks/install.js");
  unregisterAutoStart();
}
function _uninstallClaudeHooksNow() {
  const { unregisterHooks } = require("../hooks/install.js");
  unregisterHooks();
}

function _writeSystemOpenAtLogin(enabled) {
  if (isLinux) {
    const launchScript = path.join(__dirname, "..", "launch.js");
    const execCmd = app.isPackaged
      ? `"${process.env.APPIMAGE || app.getPath("exe")}"`
      : `node "${launchScript}"`;
    loginItemHelpers.linuxSetOpenAtLogin(enabled, { execCmd });
    return;
  }
  app.setLoginItemSettings(
    loginItemHelpers.getLoginItemSettings({
      isPackaged: app.isPackaged,
      openAtLogin: enabled,
      execPath: process.execPath,
      appPath: app.getAppPath(),
    })
  );
}
function _readSystemOpenAtLogin() {
  if (isLinux) return loginItemHelpers.linuxGetOpenAtLogin();
  return app.getLoginItemSettings(
    app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] }
  ).openAtLogin;
}

function _deferredStartMonitorForAgent(id) {
  return startMonitorForAgent(id);
}
function _deferredStopMonitorForAgent(id) {
  return stopMonitorForAgent(id);
}
function _deferredClearSessionsByAgent(id) {
  return _state && typeof _state.clearSessionsByAgent === "function"
    ? _state.clearSessionsByAgent(id)
    : 0;
}
function _deferredDismissPermissionsByAgent(id) {
  return _perm && typeof _perm.dismissPermissionsByAgent === "function"
    ? _perm.dismissPermissionsByAgent(id)
    : 0;
}

const _settingsController = createSettingsController({
  prefsPath: PREFS_PATH,
  loadResult: _initialPrefsLoad,
  injectedDeps: {
    installAutoStart: _installAutoStartHook,
    uninstallAutoStart: _uninstallAutoStartHook,
    syncClaudeHooksNow: () => _server.syncClawdHooks(),
    syncOtherAgentHooks: (options) => _server.syncOtherAgentHooks(options),
    uninstallClaudeHooksNow: _uninstallClaudeHooksNow,
    startClaudeSettingsWatcher: () => _server.startClaudeSettingsWatcher(),
    stopClaudeSettingsWatcher: () => _server.stopClaudeSettingsWatcher(),
    setOpenAtLogin: _writeSystemOpenAtLogin,
    startMonitorForAgent: _deferredStartMonitorForAgent,
    stopMonitorForAgent: _deferredStopMonitorForAgent,
    clearSessionsByAgent: _deferredClearSessionsByAgent,
    dismissPermissionsByAgent: _deferredDismissPermissionsByAgent,
    activateTheme: (id, variantId, overrideMap) => _deferredActivateTheme(id, variantId, overrideMap),
    getThemeInfo: (id) => _deferredGetThemeInfo(id),
    removeThemeDir: (id) => _deferredRemoveThemeDir(id),
  },
});

let lang = _settingsController.get("lang");
// AIPA's theme id ("light" | "vscode" | "system"), pushed from the app. The
// pet never had a theme of its own; the ring resolves this per open so a
// switch while the menu is closed is picked up by the next right-click.
let appTheme = "";

/**
 * Resolve AIPA's theme id to the ring's two-value mode.
 *
 * `vscode` is AIPA's dark theme; `light` is explicit; `system` — and any id
 * this build does not know, including an absent push — follows the OS.
 * Kept pure so the mapping can be verified without an Electron window.
 */
function resolvePetMenuMode(themeId, osDark) {
  if (themeId === "light") return "light";
  if (themeId === "vscode") return "dark";
  return osDark ? "dark" : "light";
}

function hydrateSystemBackedSettings() {
  if (_settingsController.get("openAtLoginHydrated")) return;
  let systemValue = false;
  try {
    systemValue = !!_readSystemOpenAtLogin();
  } catch (err) {
    console.warn("Clawd: failed to read system openAtLogin during hydration:", err && err.message);
  }
  const result = _settingsController.hydrate({
    openAtLogin: systemValue,
    openAtLoginHydrated: true,
  });
  if (result && result.status === "error") {
    console.warn("Clawd: openAtLogin hydration failed:", result.message);
  }
}

function flushRuntimeStateToPrefs() {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  _settingsController.applyBulk({
    x: bounds.x,
    y: bounds.y,
    positionSaved: true,
    size: currentSize,
    miniMode: _mini.getMiniMode(),
    miniEdge: _mini.getMiniEdge(),
    preMiniX: _mini.getPreMiniX(),
    preMiniY: _mini.getPreMiniY(),
  });
}

let _codexMonitor = null;
let _geminiMonitor = null;

function startMonitorForAgent(agentId) {
  if (agentId === "codex" && _codexMonitor) _codexMonitor.start();
  else if (agentId === "gemini-cli" && _geminiMonitor) _geminiMonitor.start();
}
function stopMonitorForAgent(agentId) {
  if (agentId === "codex" && _codexMonitor) _codexMonitor.stop();
  else if (agentId === "gemini-cli" && _geminiMonitor) _geminiMonitor.stop();
}

// ── Theme loader ──
const themeLoader = require("./theme-loader");
themeLoader.init(__dirname, app.getPath("userData"));

const _requestedThemeId = _settingsController.get("theme") || "clawd";
const _initialVariantMap = _settingsController.get("themeVariant") || {};
const _requestedVariantId = _initialVariantMap[_requestedThemeId] || "default";
const _initialThemeOverrides = _settingsController.get("themeOverrides") || {};
const _requestedThemeOverrides = _initialThemeOverrides[_requestedThemeId] || null;
let activeTheme = themeLoader.loadTheme(_requestedThemeId, {
  variant: _requestedVariantId,
  overrides: _requestedThemeOverrides,
});
activeTheme._overrideSignature = JSON.stringify(_requestedThemeOverrides || {});
if (activeTheme._id !== _requestedThemeId || activeTheme._variantId !== _requestedVariantId) {
  const nextVariantMap = { ...(_settingsController.get("themeVariant") || {}) };
  nextVariantMap[activeTheme._id] = activeTheme._variantId;
  if (activeTheme._id !== _requestedThemeId) {
    delete nextVariantMap[_requestedThemeId];
  }
  const result = _settingsController.hydrate({
    theme: activeTheme._id,
    themeVariant: nextVariantMap,
  });
  if (result && result.status === "error") {
    console.warn("Clawd: theme hydrate after fallback failed:", result.message);
  }
}

// Upstream 1.7 moved active-theme ownership into theme-runtime; theme-loader's
// facades (getRendererConfig / getHitRendererConfig / getAssetPath /
// getSoundUrl) now delegate to a bound runtime owner. This factory owns
// `activeTheme` directly, so bind it back — otherwise the facades return null
// and the pet preload receives a null config.
let _activeThemeContextCache = null;
function _getFactoryThemeContext() {
  if (!activeTheme) return null;
  if (!_activeThemeContextCache) {
    _activeThemeContextCache = themeLoader.createThemeContext(activeTheme);
  }
  return _activeThemeContextCache;
}
themeLoader.bindActiveThemeRuntime({
  getActiveTheme: () => activeTheme,
  getActiveThemeContext: _getFactoryThemeContext,
});

function getObjRect(bounds) {
  const state = _state.getCurrentState();
  const file = _state.getCurrentSvg() || (activeTheme && activeTheme.states && activeTheme.states.idle[0]);
  return hitGeometry.getAssetRectScreen(activeTheme, bounds, state, file)
    || { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height };
}

let win;
let hitWin;
let _aipaMainWindow = null;  // AIPA main window, used as parent for taskbar merge
// Module-level because the IPC handlers live in createWindow(), which is a
// different scope than createClawdIntegration() where the callback arrives.
let _aipaAttentionActivate = null;
// AIPA callbacks for the radial pet menu. Optional: each missing entry hides
// the petal that would call it (see getPetMenuPayload).
let _aipaPetMenu = null;
let _petMenu = null;
// The two-choice plate a plain left click opens. Lazy and destroyed on close,
// like the ring; the page is its own window so the click does not depend on
// the menu being open.
let _petChooser = null;
// Contract AH: one standalone window per surface. Lazy like the menu; the
// manager is compiled next to it (dist/main/clawd/src/pet-surface.js).
let _petSurface = null;
// One standalone window per nav plugin (the Work Calendar today). Lazy like
// the other surfaces; reopening a plugin focuses its existing window.
let _pluginSurface = null;
// The terminal as its own window: one window, one shell, destroyed with its
// PTY. It has no UI route any more; the factory entry stays dormant for a
// future caller. Lazy like the others.
let _terminalSurface = null;
// Lazy like the radial menu: created on first use, destroyed on close, and
// removed with the pet on quit. The module lives one level up in the compiled
// tree (dist/main/quick-command.js).
let _quickCommand = null;
let _quickCommandChord = null;
// Same lifecycle as the ASK bar, one level up in the compiled tree
// (dist/main/task-capture.js). Own page, own window, own IPC.
let _taskCapture = null;
let _taskCaptureChord = null;
let _taskBriefChord = null;
// The radial menu's own summon chord. Kept beside the other pet surfaces so
// the fallback discipline and the footer hint are read in one place.
let _petMenuChord = null;
// The quiet "needs you" count the AIPA side pushes in (0 = hide). Kept here so
// a hit-window reload can restore the badge without waiting for the next push.
let needsYouBadgeCount = 0;
// Unread notice-log count for the lamp above the pet. Same contract: AIPA
// pushes, 0 hides, and the value is kept so a hit-window reload can restore it.
let noticeLampCount = 0;
let tray = null;
let contextMenuOwner = null;
let currentSize = _settingsController.get("size");

const PROPORTIONAL_RATIOS = [8, 10, 12, 15];

function isProportionalMode(size) {
  return typeof (size || currentSize) === "string" && (size || currentSize).startsWith("P:");
}

function getProportionalRatio(size) {
  return parseFloat((size || currentSize).slice(2)) || 10;
}

function getCurrentPixelSize(overrideWa) {
  if (!isProportionalMode()) return SIZES[currentSize] || SIZES.S;
  const ratio = getProportionalRatio();
  let wa = overrideWa;
  if (!wa && win && !win.isDestroyed()) {
    const { x, y, width, height } = win.getBounds();
    wa = getNearestWorkArea(x + width / 2, y + height / 2);
  }
  if (!wa) wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
  return getProportionalPixelSize(ratio, wa);
}
let contextMenu;
let doNotDisturb = false;
let isQuitting = false;
let showTray = _settingsController.get("showTray");
let showDock = _settingsController.get("showDock");
let manageClaudeHooksAutomatically = _settingsController.get("manageClaudeHooksAutomatically");
let autoStartWithClaude = _settingsController.get("autoStartWithClaude");
let openAtLogin = _settingsController.get("openAtLogin");
let bubbleFollowPet = _settingsController.get("bubbleFollowPet");
let hideBubbles = _settingsController.get("hideBubbles");
let showSessionId = _settingsController.get("showSessionId");
let soundMuted = _settingsController.get("soundMuted");
let petHidden = false;
const DEFAULT_TOGGLE_SHORTCUT = "CommandOrControl+Shift+Alt+C";

function togglePetVisibility() {
  if (!win || win.isDestroyed()) return;
  if (_mini.getMiniTransitioning()) return;
  if (petHidden) {
    win.showInactive();
    if (isLinux) win.setSkipTaskbar(true);
    if (hitWin && !hitWin.isDestroyed()) {
      hitWin.showInactive();
      if (isLinux) hitWin.setSkipTaskbar(true);
    }
    for (const perm of pendingPermissions) {
      if (perm.bubble && !perm.bubble.isDestroyed()) {
        perm.bubble.showInactive();
        if (isLinux) perm.bubble.setSkipTaskbar(true);
      }
    }
    syncUpdateBubbleVisibility();
    reapplyMacVisibility();
    petHidden = false;
    // The ring has an anchor again. Claim the chord only now, so it is not
    // held while the pet is hidden (see `openPetMenuFromShortcut`).
    registerPetMenuShortcut();
  } else {
    closePetMenu();
    closePetChooser();
    win.hide();
    if (hitWin && !hitWin.isDestroyed()) hitWin.hide();
    for (const perm of pendingPermissions) {
      if (perm.bubble && !perm.bubble.isDestroyed()) perm.bubble.hide();
    }
    hideUpdateBubble();
    petHidden = true;
    // Hiding the pet is the user asking for quiet: release the summon chord
    // rather than leaving it bound to a ring that cannot open. The toggle
    // chord stays bound so the pet can be brought back from the keyboard.
    unregisterPetMenuShortcut();
  }
  syncPermissionShortcuts();
  buildTrayMenu();
  buildContextMenu();
}

function registerToggleShortcut() {
  try {
    globalShortcut.register(DEFAULT_TOGGLE_SHORTCUT, togglePetVisibility);
  } catch (err) {
    console.warn("Clawd: failed to register global shortcut:", err.message);
  }
}

function unregisterToggleShortcut() {
  try {
    globalShortcut.unregister(DEFAULT_TOGGLE_SHORTCUT);
  } catch {}
}

// The quick command bar's summon chords, in priority order. Q is the mnemonic;
// the modifier stack changes only when another application already owns the
// previous chord. Registering stops at the first success, the same discipline
// claimSummonChord() applies to the app's own summon shortcut — trying a later
// chord after one is bound would leave two accelerators firing one action.
const QUICK_COMMAND_CHORDS = [
  "CommandOrControl+Shift+Alt+Q",
  "CommandOrControl+Alt+Q",
  "CommandOrControl+Shift+Q",
];

function openQuickCommandFromShortcut() {
  if (isQuitting || !win || win.isDestroyed()) return;
  // The ring and the bar both own the keyboard while up. Opening the bar from
  // the shortcut while the ring was open means "ask", so close the ring first.
  closePetMenu();
  closePetChooser();
  try {
    getQuickCommand().open();
  } catch (err) {
    console.warn("Clawd: quick command could not open:", err && err.message);
  }
}

function registerQuickCommandShortcut() {
  _quickCommandChord = null;
  for (const chord of QUICK_COMMAND_CHORDS) {
    let claimed = false;
    try {
      claimed = globalShortcut.register(chord, openQuickCommandFromShortcut);
    } catch (err) {
      console.warn(`Clawd: failed to register quick command shortcut ${chord}:`, err.message);
    }
    if (claimed) {
      _quickCommandChord = chord;
      break;
    }
  }
  if (!_quickCommandChord) {
    // Every candidate is owned elsewhere. The ASK petal remains the way in;
    // saying nothing here would leave the feature looking broken.
    console.warn("Clawd: quick command shortcut could not be claimed");
  }
}

function unregisterQuickCommandShortcut() {
  if (!_quickCommandChord) return;
  try {
    globalShortcut.unregister(_quickCommandChord);
  } catch {}
  _quickCommandChord = null;
}

// The capture bar's summon chords, in priority order. T is the mnemonic; the
// fallback drops modifiers only when another application already owns the
// previous chord. Registration stops at the first success, the same discipline
// as ASK and the brief: a second binding would open the bar twice.
const TASK_CAPTURE_CHORDS = [
  "CommandOrControl+Shift+Alt+T",
  "CommandOrControl+Alt+T",
  "CommandOrControl+Shift+T",
];

function openTaskCaptureFromShortcut() {
  if (isQuitting || !win || win.isDestroyed()) return;
  // The capture bar is a surface now. The chord opens (or focuses) its own
  // window; opening the surface closes any ring that happened to be up, so
  // the user gets one instrument, not a menu plus a panel.
  if (PANELS_IN_MENU) {
    if (openPetMenu("capture")) return;
    // No standalone fallback while hosting is on: a chord must not quietly
    // open the retired window.
    console.warn("Clawd: task capture panel could not open");
    return;
  }
  // Rollback path (PANELS_IN_MENU = false): the standalone bar, as before.
  openStandaloneTaskCapture();
}

function registerTaskCaptureShortcut() {
  _taskCaptureChord = null;
  for (const chord of TASK_CAPTURE_CHORDS) {
    let claimed = false;
    try {
      claimed = globalShortcut.register(chord, openTaskCaptureFromShortcut);
    } catch (err) {
      console.warn(`Clawd: failed to register task capture shortcut ${chord}:`, err.message);
    }
    if (claimed) {
      _taskCaptureChord = chord;
      break;
    }
  }
  if (!_taskCaptureChord) {
    // Every candidate is owned elsewhere. The tray row remains the way in; the
    // page has no shortcut hint of its own, so there is nothing stale to show.
    console.warn("Clawd: task capture shortcut could not be claimed");
  }
}

function unregisterTaskCaptureShortcut() {
  if (!_taskCaptureChord) return;
  try {
    globalShortcut.unregister(_taskCaptureChord);
  } catch {}
  _taskCaptureChord = null;
}

// The task brief's summon chords, in priority order. B is the mnemonic; the
// fallback drops Shift when another application already owns the first chord.
// Registration stops at the first success, the same discipline as ASK and the
// app's own summon chord: a second binding would fire the brief twice.
// `CommandOrControl` on purpose: on macOS the physical Control key is a
// different chord from the one the ASK and capture chords use, and the footer
// hint rewrites this prefix to "Ctrl"/"Cmd" from the chord that was claimed.
const TASK_BRIEF_CHORDS = [
  "CommandOrControl+Shift+Alt+B",
  "CommandOrControl+Alt+B",
];

// The brief is a surface now. The standalone window is kept alive behind
// PANELS_IN_MENU for the rollback path (and for a standalone pet without the
// menu module); flipping that one constant is the whole revert.
function openTaskBriefFromShortcut() {
  if (isQuitting || petHidden || !win || win.isDestroyed()) return;
  // The chord opens (or focuses) the brief's own window. Any ring that was up
  // closes, so the brief is the surface in front rather than a second object.
  if (PANELS_IN_MENU) {
    if (openPetMenu("brief")) return;
    // No standalone fallback while hosting is on: a chord must not quietly
    // open the retired window.
    console.warn("Clawd: task brief panel could not open");
    return;
  }
  // Rollback path (PANELS_IN_MENU = false): the standalone card, as before.
  closePetMenu();
  // Pass the chord along so the card's footer hints at a shortcut that works.
  callPetMenuCallback("openTaskBrief", _taskBriefChord || "");
}

function registerTaskBriefShortcut() {
  _taskBriefChord = null;
  // No AIPA wiring (standalone pet): there is nowhere to open the brief, so
  // claiming a global chord would only shadow another application's.
  if (!hasPetMenuCallback("openTaskBrief")) return;
  for (const chord of TASK_BRIEF_CHORDS) {
    let claimed = false;
    try {
      claimed = globalShortcut.register(chord, openTaskBriefFromShortcut);
    } catch (err) {
      console.warn(`Clawd: failed to register task brief shortcut ${chord}:`, err.message);
    }
    if (claimed) {
      _taskBriefChord = chord;
      break;
    }
  }
  if (!_taskBriefChord) {
    // Every candidate is owned elsewhere. The BRIEF petal remains the way in;
    // the card hides its hint rather than naming a chord that does nothing.
    console.warn("Clawd: task brief shortcut could not be claimed");
  }
}

function unregisterTaskBriefShortcut() {
  if (!_taskBriefChord) return;
  try {
    globalShortcut.unregister(_taskBriefChord);
  } catch {}
  _taskBriefChord = null;
}

// The radial menu's summon chords, in priority order. P is the mnemonic; the
// stack drops modifiers only when another application already owns the previous
// chord. Registration stops at the first success, the same discipline as ASK,
// capture and the brief: a second binding would toggle the menu twice.
const PET_MENU_CHORDS = [
  "CommandOrControl+Shift+Alt+P",
  "CommandOrControl+Alt+P",
  "CommandOrControl+Shift+P",
];

function openPetMenuFromShortcut() {
  if (isQuitting || !win || win.isDestroyed()) return;
  // Deliberately nothing while the pet is hidden. The chord is also released
  // when the pet is hidden (`togglePetVisibility`), so this is only a guard for
  // a press already in flight during that transition. The ring is anchored to
  // the sprite, so there is no anchor to open at; and hiding the pet is the
  // user asking for quiet, which a keyboard chord must not override. The
  // toggle chord is the way back, and showing the pet reclaims this one.
  if (petHidden) return;
  // `openPetMenu` already toggles: one open menu becomes a close, exactly like
  // the other summon chords. `open` positions the ring on the pet's hit rect
  // and takes focus, so the keyboard path and a right-click land identically.
  openPetMenu();
}

function registerPetMenuShortcut() {
  _petMenuChord = null;
  for (const chord of PET_MENU_CHORDS) {
    let claimed = false;
    try {
      claimed = globalShortcut.register(chord, openPetMenuFromShortcut);
    } catch (err) {
      console.warn(`Clawd: failed to register pet menu shortcut ${chord}:`, err.message);
    }
    if (claimed) {
      _petMenuChord = chord;
      break;
    }
  }
  if (!_petMenuChord) {
    // Every candidate is owned elsewhere. The right-click path and the tray
    // remain the way in; the footer names no chord rather than a dead one.
    console.warn("Clawd: pet menu shortcut could not be claimed");
  }
}

function unregisterPetMenuShortcut() {
  if (!_petMenuChord) return;
  try {
    globalShortcut.unregister(_petMenuChord);
  } catch {}
  _petMenuChord = null;
}

// Accelerator spelling to the keys a reader sees on their keyboard, the same
// conversion the task brief's footer uses. An empty chord stays empty, which
// the menu reads as "no shortcut to name".
function formatPetMenuChord(chord) {
  if (typeof chord !== "string" || !chord) return "";
  return chord
    .replace(/^CommandOrControl/, isMac ? "Cmd" : "Ctrl")
    .replace(/^Control/, "Ctrl");
}

function sendToRenderer(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}
function sendToHitWin(channel, ...args) {
  if (hitWin && !hitWin.isDestroyed()) hitWin.webContents.send(channel, ...args);
}

function sendNeedsYouBadge() {
  // The page renders a bare number (or a dot for a large count); the sentence
  // is only the accessible name, so it is translated here where the pet's
  // current language lives. {n} is locale-independent digits either way.
  const t = createTranslator(() => lang);
  const label = t("needsYouBadgeLabel").replace("{n}", String(needsYouBadgeCount));
  sendToHitWin("pet-badge-sync", { count: needsYouBadgeCount, label });
}

function sendNoticeLamp() {
  // The lamp carries no numeral; its accessible name says what a click does
  // and how many are waiting. Built from the existing menu string rather than
  // a new key: digits are locale-independent in this label.
  const t = createTranslator(() => lang);
  const name = t("petMenuNotices");
  const label = noticeLampCount > 0 ? `${name} (${noticeLampCount})` : name;
  sendToHitWin("pet-notice-lamp-sync", { count: noticeLampCount, label });
}

function syncHitStateAfterLoad() {
  // The hit page owns the badge's visibility; its count comes on its own
  // channel so a task change does not repaint the whole pointer state.
  sendNeedsYouBadge();
  sendNoticeLamp();
  sendToHitWin("hit-state-sync", {
    currentSvg: _state.getCurrentSvg(),
    currentState: _state.getCurrentState(),
    miniMode: _mini.getMiniMode(),
    dndEnabled: doNotDisturb,
    // A single click on the pet opens the attention item instead of poking
    // it. The flag is synchronous state, not window visibility, so a click
    // that lands before the bubble finishes loading still works. Only an
    // answerable card earns this: a passive card is not something to open.
    attentionActive: actionableActive,
    // The page keeps the sprite at the window's bottom-left and the marks in
    // its top-right tab. Without this it would size the hit area to the whole
    // window and treat the empty tab as part of the pet.
    lampPad: hitLampPadFor(_lastHitW || 0) || _lastHitPad,
  });
}

function syncRendererStateAfterLoad({ includeStartupRecovery = true } = {}) {
  if (_mini.getMiniMode()) {
    sendToRenderer("mini-mode-change", true, _mini.getMiniEdge());
  }
  if (doNotDisturb) {
    sendToRenderer("dnd-change", true);
    if (_mini.getMiniMode()) {
      applyState("mini-sleep");
    } else {
      applyState("sleeping");
    }
    return;
  }
  if (_mini.getMiniMode()) {
    applyState("mini-idle");
    return;
  }

  if (!includeStartupRecovery) {
    const prev = _state.getCurrentState();
    applyState(prev, getSvgOverride(prev));
    return;
  }

  if (sessions.size > 0) {
    const resolved = resolveDisplayState();
    applyState(resolved, getSvgOverride(resolved));
    return;
  }

  applyState("idle", getSvgOverride("idle"));

  setTimeout(() => {
    if (sessions.size > 0 || doNotDisturb) return;
    detectRunningAgentProcesses((found) => {
      if (found && sessions.size === 0 && !doNotDisturb) {
        _startStartupRecovery();
        resetIdleTimer();
      }
    });
  }, 5000);
}

// ── Sound playback ──
let lastSoundTime = 0;
const SOUND_COOLDOWN_MS = 10000;

function playSound(name) {
  if (soundMuted || doNotDisturb) return;
  const now = Date.now();
  if (now - lastSoundTime < SOUND_COOLDOWN_MS) return;
  const url = themeLoader.getSoundUrl(name);
  if (!url) return;
  lastSoundTime = now;
  sendToRenderer("play-sound", url);
}

function resetSoundCooldown() {
  lastSoundTime = 0;
}

/**
 * The notice lamp sits outside the sprite, in a small tab above its right
 * corner. The hit window is therefore the sprite rect plus this square tab;
 * the input shape is the union of the two so the extension never steals a
 * click meant for the desktop. Scaled like the lamp itself.
 */
function hitLampPadFor(spriteW) {
  const badge = Math.round(Math.min(26, Math.max(11, spriteW * 0.22)));
  return Math.round(badge * 1.55) + 8;
}

let _lastHitW = 0, _lastHitH = 0, _lastHitPad = 0;
function syncHitWin() {
  if (!hitWin || hitWin.isDestroyed() || !win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const hit = getHitRectScreen(bounds);
  const x = Math.round(hit.left);
  const y = Math.round(hit.top);
  const w = Math.round(hit.right - hit.left);
  const h = Math.round(hit.bottom - hit.top);
  if (w <= 0 || h <= 0) return;
  const pad = hitLampPadFor(w);
  hitWin.setBounds({ x, y: y - pad, width: w + pad, height: h + pad });
  if (w !== _lastHitW || h !== _lastHitH || pad !== _lastHitPad) {
    _lastHitW = w; _lastHitH = h; _lastHitPad = pad;
    hitWin.setShape([
      { x: 0, y: pad, width: w, height: h },
      { x: w, y: 0, width: pad, height: pad },
    ]);
  }
}

// Set by the state module while a sweep is running; the tick reads it to pause
// eye tracking. Shared through the contexts rather than reimplemented.
let eyePauseUntil = null;
let mouseOverPet = false;
let dragLocked = false;
// Where the pointer and the window were when the current drag began. The drag
// is computed from this origin on every move, never from a running delta.
let dragAnchor = null;
let menuOpen = false;
let idlePaused = false;
let forceEyeResend = false;
let themeReloadInProgress = false;
// True while a card is displayed in the attention bubble — actionable or not.
// Kept apart from the bubble window's visibility so the hit window can act on a
// click immediately.
let attentionActive = false;
// True only when that card is one the user can answer. A passive card (the live
// activity strip, a notice) must not hijack a click on the pet: the pet stays a
// pet, and clicking it still brings the terminal forward.
let actionableActive = false;

// ── Permission bubble ──
const { isAgentEnabled: _isAgentEnabled, isAgentPermissionsEnabled: _isAgentPermissionsEnabled } = require("./agent-gate");
const _permCtx = {
  get win() { return win; },
  get lang() { return lang; },
  get sessions() { return sessions; },
  get bubbleFollowPet() { return bubbleFollowPet; },
  get permDebugLog() { return permDebugLog; },
  get doNotDisturb() { return doNotDisturb; },
  get hideBubbles() { return hideBubbles; },
  get petHidden() { return petHidden; },
  getNearestWorkArea,
  getHitRectScreen,
  guardAlwaysOnTop,
  reapplyMacVisibility,
  isAgentPermissionsEnabled: (agentId) =>
    _isAgentPermissionsEnabled({ agents: _settingsController.get("agents") }, agentId),
  focusTerminalForSession: (sessionId) => {
    const s = sessions.get(sessionId);
    if (s && s.sourcePid) focusTerminalWindow(s.sourcePid, s.cwd, s.editor, s.pidChain);
  },
};
const _perm = require("./permission")(_permCtx);
const { showPermissionBubble, resolvePermissionEntry, sendPermissionResponse, repositionBubbles, permLog, PASSTHROUGH_TOOLS, showCodexNotifyBubble, clearCodexNotifyBubbles, syncPermissionShortcuts, replyOpencodePermission } = _perm;
const pendingPermissions = _perm.pendingPermissions;
let permDebugLog = null;
let updateDebugLog = null;
let sessionDebugLog = null;

// update-bubble.js is upstream 1.7's module and reads more of the context than
// this factory used to supply. The gap surfaced as "showClawdNotice failed:
// ctx.getPetWindowBounds is not a function" on the boot greeting — the first
// notice anyone sees — so every member the module actually touches is now
// provided, with the pet's own window as the anchor source.
const _updateBubbleCtx = {
  get win() { return win; },
  get bubbleFollowPet() { return bubbleFollowPet; },
  get petHidden() { return petHidden; },
  getPendingPermissions: () => pendingPermissions,
  getNearestWorkArea,
  getHitRectScreen,
  guardAlwaysOnTop,
  reapplyMacVisibility,
  getPetWindowBounds: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getBubblePolicy: () => ({}),
  getBubbleWorkArea: (bounds) => getNearestWorkArea(
    bounds && typeof bounds.x === "number" ? bounds.x : 0,
    bounds && typeof bounds.y === "number" ? bounds.y : 0,
  ),
  getUpdateBubbleAnchorRect: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getTextScale: () => 1,
  // The card's Copy action writes through this. null disables Copy with a
  // "clipboard unavailable" error; the factory has Electron's clipboard, so it
  // says so rather than letting the action fail for no reason.
  get clipboard() {
    try { return require("electron").clipboard; } catch { return null; }
  },
  bubbleFixedCorner: false,
  get bubbleFollowPreference() { return bubbleFollowPet; },
  repositionQuotaRing: () => {},
  repositionSessionHud: () => {},
};
const _updateBubble = require("./update-bubble")(_updateBubbleCtx);
const {
  showUpdateBubble,
  hideUpdateBubble,
  repositionUpdateBubble,
  handleUpdateBubbleAction,
  handleUpdateBubbleHeight,
  syncVisibility: syncUpdateBubbleVisibility,
} = _updateBubble;

// A second instance of the same generic bubble module: its own window and
// pending promise, sharing the HTML/preload and IPC channel. Each instance
// filters incoming IPC by sender, so the updater bubble and the attention
// bubble never consume each other's actions.
const _attentionBubbleCtx = {
  get win() { return win; },
  get bubbleFollowPet() { return bubbleFollowPet; },
  get petHidden() { return petHidden; },
  getPendingPermissions: () => pendingPermissions,
  getNearestWorkArea,
  getHitRectScreen,
  guardAlwaysOnTop,
  reapplyMacVisibility,
  // The same members the update bubble needed: both are instances of the one
  // upstream module, and the greeting notice rides this instance. Missing
  // `getPetWindowBounds` here is what failed `showClawdNotice` at boot.
  getPetWindowBounds: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getBubblePolicy: () => ({}),
  getBubbleWorkArea: (bounds) => getNearestWorkArea(
    bounds && typeof bounds.x === "number" ? bounds.x : 0,
    bounds && typeof bounds.y === "number" ? bounds.y : 0,
  ),
  getUpdateBubbleAnchorRect: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getTextScale: () => 1,
  get clipboard() {
    try { return require("electron").clipboard; } catch { return null; }
  },
  bubbleFixedCorner: false,
  get bubbleFollowPreference() { return bubbleFollowPet; },
  repositionQuotaRing: () => {},
  repositionSessionHud: () => {},
  // The card hid itself — the user clicked it, or its own hide animation ran.
  // Clearing here is what lets the next card through and stops the hit window
  // routing clicks to an item that is already gone.
  onBubbleHidden: () => {
    if (!attentionActive && !actionableActive) return;
    attentionActive = false;
    actionableActive = false;
    syncHitStateAfterLoad();
  },
};
const _attentionBubble = require("./update-bubble")(_attentionBubbleCtx);
const {
  showUpdateBubble: showAttentionBubbleWindow,
  hideUpdateBubble: hideAttentionBubbleWindow,
  repositionUpdateBubble: repositionAttentionBubble,
  handleUpdateBubbleAction: handleAttentionBubbleAction,
  handleUpdateBubbleHeight: handleAttentionBubbleHeight,
} = _attentionBubble;

function repositionFloatingBubbles() {
  if (pendingPermissions.length) repositionBubbles();
  repositionUpdateBubble();
  repositionAttentionBubble();
}

function reapplyMacVisibility() {
  if (!isMac) return;
  const apply = (w) => {
    if (w && !w.isDestroyed()) {
      const deferUntil = Number(w.__clawdMacDeferredVisibilityUntil) || 0;
      if (deferUntil > Date.now()) return;
      if (deferUntil) delete w.__clawdMacDeferredVisibilityUntil;
      w.setAlwaysOnTop(true, MAC_TOPMOST_LEVEL);
      if (!applyStationaryCollectionBehavior(w)) {
        const opts = { visibleOnFullScreen: true };
        if (!showDock) opts.skipTransformProcessType = true;
        w.setVisibleOnAllWorkspaces(true, opts);
        applyStationaryCollectionBehavior(w);
      }
    }
  };
  apply(win);
  apply(hitWin);
  for (const perm of pendingPermissions) apply(perm.bubble);
  apply(_updateBubble.getBubbleWindow());
  apply(_attentionBubble.getBubbleWindow());
  apply(contextMenuOwner);
  apply(_petMenu && _petMenu.getWindow());
  apply(_petChooser && _petChooser.getWindow());
  apply(_quickCommand && _quickCommand.getWindow());
  apply(_taskCapture && _taskCapture.getWindow());
}

// ── State machine ──
const _stateCtx = {
  get eyePauseUntil() { return eyePauseUntil; },
  set eyePauseUntil(v) { eyePauseUntil = v; },
  // The module carries fallbacks for both, but the factory should provide what
  // it already has rather than make the module fall back to a global.
  getCursorScreenPoint: () => screen.getCursorScreenPoint(),
  processKill: (pid, sig) => process.kill(pid, sig),
  get theme() { return activeTheme; },
  get win() { return win; },
  get hitWin() { return hitWin; },
  get doNotDisturb() { return doNotDisturb; },
  set doNotDisturb(v) { doNotDisturb = v; },
  get miniMode() { return _mini.getMiniMode(); },
  get miniTransitioning() { return _mini.getMiniTransitioning(); },
  get mouseOverPet() { return mouseOverPet; },
  get miniSleepPeeked() { return _mini.getMiniSleepPeeked(); },
  set miniSleepPeeked(v) { _mini.setMiniSleepPeeked(v); },
  get miniPeeked() { return _mini.getMiniPeeked(); },
  set miniPeeked(v) { _mini.setMiniPeeked(v); },
  get idlePaused() { return idlePaused; },
  set idlePaused(v) { idlePaused = v; },
  get forceEyeResend() { return forceEyeResend; },
  set forceEyeResend(v) { forceEyeResend = v; },
  get mouseStillSince() { return _tick ? _tick._mouseStillSince : Date.now(); },
  get pendingPermissions() { return pendingPermissions; },
  get showSessionId() { return showSessionId; },
  sendToRenderer,
  sendToHitWin,
  syncHitWin,
  playSound,
  t: (key) => t(key),
  focusTerminalWindow: (...args) => focusTerminalWindow(...args),
  resolvePermissionEntry: (...args) => resolvePermissionEntry(...args),
  miniPeekIn: () => miniPeekIn(),
  miniPeekOut: () => miniPeekOut(),
  buildContextMenu: () => buildContextMenu(),
  buildTrayMenu: () => buildTrayMenu(),
  debugLog: (msg) => sessionLog(msg),
  isOneshotDisabled: (stateKey) => {
    const themeId = activeTheme && activeTheme._id;
    if (!themeId || !stateKey) return false;
    const overrides = _settingsController.get("themeOverrides");
    const themeMap = overrides && overrides[themeId];
    const stateMap = themeMap && themeMap.states;
    const entry = (stateMap && stateMap[stateKey]) || (themeMap && themeMap[stateKey]);
    return !!(entry && entry.disabled === true);
  },
  hasAnyEnabledAgent: () => {
    const agents = _settingsController.get("agents");
    if (!agents || typeof agents !== "object") return true;
    const probe = { agents };
    for (const id of Object.keys(agents)) {
      if (_isAgentEnabled(probe, id)) return true;
    }
    return false;
  },
};
const _state = require("./state")(_stateCtx);
const { setState, applyState, updateSession, resolveDisplayState, getSvgOverride,
        enableDoNotDisturb, disableDoNotDisturb, startStaleCleanup, stopStaleCleanup,
        startWakePoll, stopWakePoll, detectRunningAgentProcesses, buildSessionSubmenu,
        startStartupRecovery: _startStartupRecovery } = _state;
const sessions = _state.sessions;
const STATE_PRIORITY = _state.STATE_PRIORITY;

function getHitRectScreen(bounds) {
  const state = _state.getCurrentState();
  const file = _state.getCurrentSvg() || (activeTheme && activeTheme.states && activeTheme.states.idle[0]);
  const hit = hitGeometry.getHitRectScreen(
    activeTheme,
    bounds,
    state,
    file,
    _state.getCurrentHitBox(),
    {
      padX: _mini.getMiniMode() ? _mini.PEEK_OFFSET : 0,
      padY: _mini.getMiniMode() ? 8 : 0,
    }
  );
  return hit || { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height };
}

// ── Main tick ──
const _tickCtx = {
  // Shared with the state module: a sweep sets it, the tick reads it to pause
  // eye tracking. It lives on the contexts so both modules agree on one value.
  get eyePauseUntil() { return eyePauseUntil; },
  set eyePauseUntil(v) { eyePauseUntil = v; },
  get theme() { return activeTheme; },
  get win() { return win; },
  get currentState() { return _state.getCurrentState(); },
  get currentSvg() { return _state.getCurrentSvg(); },
  get miniMode() { return _mini.getMiniMode(); },
  get miniTransitioning() { return _mini.getMiniTransitioning(); },
  get dragLocked() { return dragLocked; },
  get menuOpen() { return menuOpen; },
  get idlePaused() { return idlePaused; },
  get isAnimating() { return _mini.getIsAnimating(); },
  get miniSleepPeeked() { return _mini.getMiniSleepPeeked(); },
  set miniSleepPeeked(v) { _mini.setMiniSleepPeeked(v); },
  get miniPeeked() { return _mini.getMiniPeeked(); },
  set miniPeeked(v) { _mini.setMiniPeeked(v); },
  get mouseOverPet() { return mouseOverPet; },
  set mouseOverPet(v) { mouseOverPet = v; },
  get forceEyeResend() { return forceEyeResend; },
  set forceEyeResend(v) { forceEyeResend = v; },
  get startupRecoveryActive() { return _state.getStartupRecoveryActive(); },
  sendToRenderer,
  sendToHitWin,
  setState,
  applyState,
  miniPeekIn: () => miniPeekIn(),
  miniPeekOut: () => miniPeekOut(),
  getObjRect,
  getHitRectScreen,
};
const _tick = require("./tick")(_tickCtx);
const { startMainTick, resetIdleTimer } = _tick;

// ── Terminal focus ──
const _allowSetForeground = _win32ffi ? _win32ffi.AllowSetForegroundWindow : null;
const _focus = require("./focus")({ _allowSetForeground });
const { initFocusHelper, killFocusHelper, focusTerminalWindow, clearMacFocusCooldownTimer } = _focus;

// ── HTTP server ──
const _serverCtx = {
  get manageClaudeHooksAutomatically() { return manageClaudeHooksAutomatically; },
  get autoStartWithClaude() { return autoStartWithClaude; },
  get doNotDisturb() { return doNotDisturb; },
  get hideBubbles() { return hideBubbles; },
  get pendingPermissions() { return pendingPermissions; },
  get PASSTHROUGH_TOOLS() { return PASSTHROUGH_TOOLS; },
  get STATE_SVGS() { return _state.STATE_SVGS; },
  get sessions() { return sessions; },
  isAgentEnabled: (agentId) => _isAgentEnabled({ agents: _settingsController.get("agents") }, agentId),
  isAgentPermissionsEnabled: (agentId) => _isAgentPermissionsEnabled({ agents: _settingsController.get("agents") }, agentId),
  setState,
  updateSession,
  resolvePermissionEntry,
  sendPermissionResponse,
  // A permission card is the one bubble that must never be hidden behind an
  // open menu, so the menu steps aside before the card is created.
  showPermissionBubble: (...args) => { closePetMenu(); return showPermissionBubble(...args); },
  replyOpencodePermission,
  permLog,
};
const _server = require("./server")(_serverCtx);
const { startHttpServer, getHookServerPort } = _server;

const WIN_TOPMOST_LEVEL = "pop-up-menu";
const MAC_TOPMOST_LEVEL = "screen-saver";
const TOPMOST_WATCHDOG_MS = 5_000;
let topmostWatchdog = null;
let hwndRecoveryTimer = null;

function scheduleHwndRecovery() {
  if (!isWin) return;
  if (hwndRecoveryTimer) clearTimeout(hwndRecoveryTimer);
  hwndRecoveryTimer = setTimeout(() => {
    hwndRecoveryTimer = null;
    if (!win || win.isDestroyed()) return;
    win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (hitWin && !hitWin.isDestroyed()) hitWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    forceEyeResend = true;
  }, 1000);
}

function guardAlwaysOnTop(w) {
  if (!isWin) return;
  w.on("always-on-top-changed", (_, isOnTop) => {
    if (!isOnTop && w && !w.isDestroyed()) {
      w.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      if (w === win && !dragLocked && !_mini.getIsAnimating()) {
        forceEyeResend = true;
        const { x, y } = win.getBounds();
        win.setPosition(x + 1, y);
        win.setPosition(x, y);
        syncHitWin();
        scheduleHwndRecovery();
      }
    }
  });
}

function startTopmostWatchdog() {
  if (!isWin || topmostWatchdog) return;
  topmostWatchdog = setInterval(() => {
    if (win && !win.isDestroyed()) {
      win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }
    if (hitWin && !hitWin.isDestroyed()) {
      hitWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }
    for (const perm of pendingPermissions) {
      if (perm.bubble && !perm.bubble.isDestroyed() && perm.bubble.isVisible()) perm.bubble.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }
    const updateBubbleWin = _updateBubble.getBubbleWindow();
    if (updateBubbleWin && !updateBubbleWin.isDestroyed() && updateBubbleWin.isVisible()) {
      updateBubbleWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }
    const petMenuWin = _petMenu && _petMenu.getWindow();
    if (petMenuWin && !petMenuWin.isDestroyed() && petMenuWin.isVisible()) {
      petMenuWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }
  }, TOPMOST_WATCHDOG_MS);
}

function stopTopmostWatchdog() {
  if (topmostWatchdog) { clearInterval(topmostWatchdog); topmostWatchdog = null; }
}

function updateLog(msg) {
  if (!updateDebugLog) return;
  const { rotatedAppend } = require("./log-rotate");
  rotatedAppend(updateDebugLog, `[${new Date().toISOString()}] ${msg}\n`);
}

function sessionLog(msg) {
  if (!sessionDebugLog) return;
  const { rotatedAppend } = require("./log-rotate");
  rotatedAppend(sessionDebugLog, `[${new Date().toISOString()}] ${msg}\n`);
}

// ── Menu ──
const _menuCtx = {
  get win() { return win; },
  get sessions() { return sessions; },
  get currentSize() { return currentSize; },
  set currentSize(v) { _settingsController.applyUpdate("size", v); },
  get doNotDisturb() { return doNotDisturb; },
  get lang() { return lang; },
  set lang(v) { _settingsController.applyUpdate("lang", v); },
  get showTray() { return showTray; },
  set showTray(v) { _settingsController.applyUpdate("showTray", v); },
  get showDock() { return showDock; },
  set showDock(v) { _settingsController.applyUpdate("showDock", v); },
  get manageClaudeHooksAutomatically() { return manageClaudeHooksAutomatically; },
  get autoStartWithClaude() { return autoStartWithClaude; },
  set autoStartWithClaude(v) { _settingsController.applyUpdate("autoStartWithClaude", v); },
  get openAtLogin() { return openAtLogin; },
  set openAtLogin(v) { _settingsController.applyUpdate("openAtLogin", v); },
  get bubbleFollowPet() { return bubbleFollowPet; },
  set bubbleFollowPet(v) { _settingsController.applyUpdate("bubbleFollowPet", v); },
  get hideBubbles() { return hideBubbles; },
  set hideBubbles(v) { _settingsController.applyUpdate("hideBubbles", v); },
  get showSessionId() { return showSessionId; },
  set showSessionId(v) { _settingsController.applyUpdate("showSessionId", v); },
  get soundMuted() { return soundMuted; },
  set soundMuted(v) { _settingsController.applyUpdate("soundMuted", v); },
  get pendingPermissions() { return pendingPermissions; },
  repositionBubbles: () => repositionFloatingBubbles(),
  get petHidden() { return petHidden; },
  togglePetVisibility: () => togglePetVisibility(),
  get isQuitting() { return isQuitting; },
  set isQuitting(v) { isQuitting = v; },
  get menuOpen() { return menuOpen; },
  set menuOpen(v) { menuOpen = v; },
  get tray() { return tray; },
  set tray(v) { tray = v; },
  get contextMenuOwner() { return contextMenuOwner; },
  set contextMenuOwner(v) { contextMenuOwner = v; },
  get contextMenu() { return contextMenu; },
  set contextMenu(v) { contextMenu = v; },
  // A sleeping pet has nothing to offer through the quick menu, and the menu
  // would otherwise outlive the pet it belongs to.
  enableDoNotDisturb: () => { closePetMenu(); enableDoNotDisturb(); },
  disableDoNotDisturb: () => { closePetMenu(); disableDoNotDisturb(); },
  enterMiniViaMenu: () => enterMiniViaMenu(),
  exitMiniMode: () => exitMiniMode(),
  getMiniMode: () => _mini.getMiniMode(),
  getMiniTransitioning: () => _mini.getMiniTransitioning(),
  miniHandleResize: (sizeKey) => _mini.handleResize(sizeKey),
  focusTerminalWindow: (...args) => focusTerminalWindow(...args),
  checkForUpdates: (...args) => checkForUpdates(...args),
  getUpdateMenuItem: () => getUpdateMenuItem(),
  buildSessionSubmenu: () => buildSessionSubmenu(),
  flushRuntimeStateToPrefs,
  settings: _settingsController,
  syncHitWin,
  getCurrentPixelSize,
  isProportionalMode,
  PROPORTIONAL_RATIOS,
  getHookServerPort: () => getHookServerPort(),
  clampToScreen,
  getNearestWorkArea,
  reapplyMacVisibility,
  discoverThemes: () => themeLoader.discoverThemes(),
  getActiveThemeId: () => activeTheme ? activeTheme._id : "clawd",
  ensureUserThemesDir: () => themeLoader.ensureUserThemesDir(),
  openSettingsWindow: () => openSettingsWindow(),
};
const _menu = require("./menu")(_menuCtx);
const { t, buildContextMenu, buildTrayMenu, rebuildAllMenus,
        showPetContextMenu, popupMenuAt, ensureContextMenuOwner,
        requestAppQuit, applyDockVisibility } = _menu;

// ── Radial pet menu (SAO quick menu on right-click) ──
// Every AIPA callback is optional and called through this shim: a pet menu
// must never throw because one half of the app was not wired. A callback that
// is missing hides its petal instead (see getPetMenuPayload).
function callPetMenuCallback(name, ...args) {
  const fn = _aipaPetMenu && _aipaPetMenu[name];
  if (typeof fn !== "function") return undefined;
  try {
    return fn(...args);
  } catch (err) {
    console.warn(`Clawd: pet menu ${name} failed:`, err && err.message);
    return undefined;
  }
}

function hasPetMenuCallback(name) {
  return !!(_aipaPetMenu && typeof _aipaPetMenu[name] === "function");
}

// Session chips carry their id after this prefix. The menu's IPC still moves
// exactly one action id, so the renderer never needs a second channel for what
// is still "close the menu and open this conversation".
const PET_MENU_SESSION_PREFIX = "session:";
// The RUNNING chip carries the conversation it *displayed*. By the time it is
// clicked the turn may have ended or another one may have begun, and the user
// must open what they saw, not whatever is current.
const PET_MENU_RUNNING_PREFIX = "running-session:";
// One chip per finger shortcut on the third ring.
const PET_MENU_SESSION_LIMIT = 5;
// The full conversation count changes at the same minute-granularity as the
// list itself. Counting it walks the same store the list already walked, so the
// result is cached on the same fifteen-second cadence the AIPA callback uses.
const PET_MENU_SESSION_COUNT_TTL_MS = 15_000;
let _petMenuSessionCountCache = null;
// A per-open instruction for the panel the menu is about to mount (e.g. the
// chat panel's fresh-conversation directive). It is copied into the next
// `pet-menu-show` payload and cleared there, which is what makes it one-shot:
// a later right-click or chord builds a payload without it.
let _pendingPetMenuDirective = null;

/**
 * Keep only the fields the page understands. The directive crosses from AIPA's
 * main process into a sandboxed page, so it is narrowed here like every other
 * value on this payload.
 */
// A task id is an opaque store key (`task-<uuid>`), never a path. Restricting it
// to the store's own alphabet keeps a renderer-supplied string from becoming
// something that looks like a directory in a later hand-off.
const PET_DIRECTIVE_TASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// The chat directive carries the task folder the turn must run in. Main builds
// it from the task record, but it still crosses into a sandboxed page and back
// through `pet-chat:send`, so it is bounded here; the send handler runs the
// real allowed-roots check before the engine sees it.
const PET_DIRECTIVE_CWD_MAX = 1024;
const PET_DIRECTIVE_PREFILL_MAX = 20_000;

function sanitizePetMenuDirective(directive) {
  if (!directive || typeof directive !== "object") return null;
  const out = {};
  if (directive.fresh === true) out.fresh = true;
  if (typeof directive.taskId === "string") {
    const taskId = directive.taskId.trim();
    if (PET_DIRECTIVE_TASK_ID_RE.test(taskId)) out.taskId = taskId;
  }
  if (typeof directive.cwd === "string") {
    const cwd = directive.cwd.trim();
    // No NUL and no line breaks: a path is one value, not a list. Absolute-ness
    // is the send handler's job (`safePath` resolves and gates it).
    if (cwd && cwd.length <= PET_DIRECTIVE_CWD_MAX && !/[\0\r\n]/.test(cwd)) out.cwd = cwd;
  }
  if (typeof directive.prefill === "string" && directive.prefill.trim()) {
    out.prefill = directive.prefill.length > PET_DIRECTIVE_PREFILL_MAX
      ? directive.prefill.slice(0, PET_DIRECTIVE_PREFILL_MAX)
      : directive.prefill;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * How many conversations the RECENT ring is hiding.
 *
 * The AIPA callback hands back its five-row slice — one per number key — so the
 * slice alone cannot say whether there are six or sixty. The count comes from
 * the same Codex reader the callback uses, and only when the slice is full: an
 * absent reader (a standalone pet, a build without the session store) leaves
 * the total at the rows we have, which draws no "+N".
 */
function countPetMenuSessions() {
  const now = Date.now();
  if (_petMenuSessionCountCache && now - _petMenuSessionCountCache.at < PET_MENU_SESSION_COUNT_TTL_MS) {
    return _petMenuSessionCountCache.total;
  }
  let total = 0;
  try {
    const { listSessions } = require("../../codex/codex-session-reader");
    const rows = typeof listSessions === "function" ? listSessions() : [];
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row || row.archived === true) continue;
        if (typeof row.sessionId !== "string" || !row.sessionId) continue;
        total += 1;
      }
    }
  } catch (err) {
    // A count is a courtesy, never a reason for the ring to fail.
    console.warn("Clawd: pet menu session count failed:", err && err.message);
    total = 0;
  }
  _petMenuSessionCountCache = { at: now, total };
  return total;
}

/**
 * The RECENT ring's data. Read once per open, and sanitized here rather than in
 * the renderer: a half-updated AIPA callback must not be able to put a
 * non-string into the chip's textContent or a non-string id into an action.
 *
 * The reply is an envelope, not a bare array: `ok:false` is what lets the menu
 * offer Retry instead of claiming the user has no conversations, and `total`
 * is what lets it say "+N" instead of silently stopping at the fifth chip.
 */
function getPetMenuSessions() {
  if (!hasPetMenuCallback("recentSessions")) {
    return { ok: false, list: [], total: 0 };
  }
  const raw = callPetMenuCallback("recentSessions");
  // A missing callback and one that threw both arrive as undefined. A real
  // empty list is [] and stays a successful "no recent chats" answer.
  if (!Array.isArray(raw)) return { ok: false, list: [], total: 0 };
  const seen = new Set();
  const out = [];
  let total = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    total += 1;
    if (out.length >= PET_MENU_SESSION_LIMIT) continue;
    out.push({
      id: item.id,
      label: typeof item.label === "string" ? item.label : "",
      when: typeof item.when === "string" ? item.when : "",
    });
  }
  // The callback's own slice is capped, so a full slice may still be the whole
  // list. Ask the store only in that ambiguous case, and never let the count
  // shrink below what was actually handed to us.
  if (total >= PET_MENU_SESSION_LIMIT) {
    total = Math.max(total, countPetMenuSessions());
  }
  return { ok: true, list: out, total };
}

// ── Radial menu telemetry ──
// Two gauges on the menu. Sampling happens at open time and once every few
// seconds while the ring is up — never on a background poll, so a closed menu
// costs nothing. Every reading is 0–1 or null; null hides the bar.
const PET_MENU_TELEMETRY_MS = 4000;
// The previous os.cpus() totals, kept at module scope so the next reading is a
// delta over the real interval rather than since boot.
let _cpuTotals = null;
let _petMenuTelemetryTimer = null;

function clampRatio(value) {
  if (!(value > 0)) return 0;
  return value > 1 ? 1 : value;
}

function readCpuTotals() {
  const cpus = os.cpus();
  if (!Array.isArray(cpus) || cpus.length === 0) return null;
  let busy = 0;
  let idle = 0;
  for (const cpu of cpus) {
    const times = cpu && cpu.times;
    if (!times) continue;
    busy += (times.user || 0) + (times.nice || 0) + (times.sys || 0) + (times.irq || 0);
    idle += times.idle || 0;
  }
  const total = busy + idle;
  return total > 0 ? { busy, idle, total, cores: cpus.length } : null;
}

// Baseline taken when the factory loads, so the first menu open already has an
// interval to measure. Sampling only on open made the first reading meaningless:
// the delta was a few milliseconds wide, and the load-average fallback is always
// zero on Windows.
_cpuTotals = readCpuTotals();

/**
 * CPU load as a fraction. With a previous sample this is the busy delta over
 * the total delta of that interval; on the first call (nothing to subtract)
 * it falls back to the one-minute load average spread over the cores.
 */
function getPetMenuCpuRatio() {
  try {
    const sample = readCpuTotals();
    if (!sample) return null;
    const prev = _cpuTotals;
    _cpuTotals = sample;
    if (prev) {
      const busy = sample.busy - prev.busy;
      const total = sample.total - prev.total;
      // The kernel's CPU counters are monotonic in practice, but a negative
      // or zero interval means the reading is unusable, not that the CPU idled.
      if (total > 0 && busy >= 0) return clampRatio(busy / total);
    }
    const load = os.loadavg();
    return clampRatio((Array.isArray(load) && load[0] > 0 ? load[0] : 0) / sample.cores);
  } catch {
    // os.cpus()/loadavg() should not throw, but a menu must not fail to open
    // because a gauge could not read the machine.
    return null;
  }
}

/** Used physical memory as a fraction; null when Electron has no reading. */
function getPetMenuMemoryRatio() {
  try {
    if (typeof process.getSystemMemoryInfo !== "function") return null;
    const info = process.getSystemMemoryInfo();
    if (!info || !(info.total > 0)) return null;
    return clampRatio((info.total - info.free) / info.total);
  } catch {
    return null;
  }
}

function getPetMenuTelemetry() {
  return {
    cpu: getPetMenuCpuRatio(),
    mem: getPetMenuMemoryRatio(),
  };
}

function getPetMenuPayload() {
  // When the silence lifts (epoch ms). Anything that is not a usable instant —
  // a missing callback, a string, NaN, a clock already in the past — collapses
  // to 0, which the menu reads as "no countdown" and renders the plain petal.
  const quietUntilRaw = callPetMenuCallback("quietUntil");
  const quietUntil = typeof quietUntilRaw === "number" && isFinite(quietUntilRaw) && quietUntilRaw > 0
    ? Math.floor(quietUntilRaw)
    : 0;
  // The conversation the running turn belongs to, when the main process can
  // name one. Sanitized here like the session chips: a half-updated callback
  // must not put a non-string into the chip's label or its action id. Null (no
  // turn, unknown session, missing callback) keeps the plain RUNNING line.
  // The directive belongs to exactly this open. Consume it here so a later
  // open cannot start another fresh conversation by accident.
  const initialDirective = _pendingPetMenuDirective;
  _pendingPetMenuDirective = null;
  const runningRaw = callPetMenuCallback("runningSession");
  const runningSession = runningRaw && typeof runningRaw === "object"
    && typeof runningRaw.id === "string" && runningRaw.id
    ? {
        id: runningRaw.id,
        // An empty label is a real state: the id is known, the name is not yet
        // (the main process refuses to walk the session store on the reveal
        // path). The page draws the plain RUNNING line and upgrades it when
        // the lazy listing arrives.
        label: typeof runningRaw.label === "string" ? runningRaw.label.trim() : "",
      }
    : null;
  return {
    lang,
    // Present only on the open that carried one; the page applies it once
    // while mounting the initial panel.
    ...(initialDirective ? { initialDirective } : {}),
    // Resolved here, not at startup: the ring window is recreated on every
    // open, so the next right-click sees the theme AIPA last pushed.
    mode: resolvePetMenuMode(
      appTheme,
      nativeTheme && nativeTheme.shouldUseDarkColors === true
    ),
    labels: {
      newChat: t("petMenuNewChat"),
      stop: t("petMenuStop"),
      taskList: t("petMenuTaskList"),
      silence: t("petMenuSilence"),
      resume: t("petMenuResume"),
      silencedUntil: t("petMenuSilencedUntil"),
      more: t("petMenuMore"),
      // Second ring behind MORE.
      notices: t("petMenuNotices"),
      settings: t("petMenuSettings"),
      hidePet: t("petMenuHidePet"),
      allCommands: t("petMenuAllCommands"),
      // Third ring behind RECENT.
      recent: t("petMenuRecent"),
      // Second-ring leaf: opens the quick command bar.
      ask: t("petMenuAsk"),
      // Second-ring leaf: opens the task brief beside the pet.
      brief: t("petMenuBrief"),
      noRecentChats: t("petMenuNoRecentChats"),
      back: t("petMenuBack"),
      close: t("petMenuClose"),
      nothingRunning: t("petMenuNothingRunning"),
      // Tooltip of the named RUNNING chip; the word RUNNING itself is drawn
      // by the menu page (INLINE_LABELS), like the rest of the HUD chrome.
      runningIn: t("petMenuRunningIn"),
    },
    // The chord that actually opened the keyboard path, display-ready; empty
    // when every candidate was taken, in which case the footer names none.
    shortcut: formatPetMenuChord(_petMenuChord),
    // The brief's own summon chord. The hosted brief has no window of its own
    // to be told, so the menu's payload carries it for the panel's footer hint.
    briefShortcut: formatPetMenuChord(_taskBriefChord),
    // The same flag that routes the B chord: when false, the menu's BRIEF row
    // closes the menu and opens the standalone brief window, exactly as before.
    hostBrief: PANELS_IN_MENU,
    // Deliberately not part of the payload: the session list costs a walk of
    // the conversation store, and the menu must appear before that walk can
    // time the reveal out. The renderer asks for it (`pet-menu-sessions`) only
    // when RECENT is chosen. A renderer that still expects `sessions` here sees
    // an empty ring with its "no recent chats" chip rather than a crash.
    state: {
      canStop: callPetMenuCallback("isBusy") === true,
      quiet: callPetMenuCallback("isQuiet") === true,
      quietUntil,
      // Absent on an older main process; the menu then shows its plain dot.
      runningSession,
    },
    // Optional for the renderer: an older pet-menu.html that does not know
    // this key simply draws no gauges. `cpu`/`mem` are 0–1 or null.
    telemetry: getPetMenuTelemetry(),
    // A petal whose AIPA callback is missing is not rendered at all; anything
    // else is an offer the user cannot take. `native` needs no callback — the
    // pet's own context menu is always there.
    available: {
      newChat: hasPetMenuCallback("newChat"),
      // The React window is retired. The row stays in the fixed PETALS map (so
      // its digit stays reserved and the rest do not renumber) but is never
      // rendered: `openMain` is deliberately not in the callback object.
      stop: hasPetMenuCallback("stopTurn") && hasPetMenuCallback("isBusy"),
      taskList: hasPetMenuCallback("openTaskList"),
      silence: hasPetMenuCallback("toggleSilence"),
      notices: hasPetMenuCallback("openNotices"),
      settings: hasPetMenuCallback("openSettings"),
      hide: hasPetMenuCallback("toggleHidden"),
      native: true,
      // RECENT needs both halves: the list to draw and the action to open a
      // chip. Showing the ring with no way to open a session would be a dead end.
      recent: hasPetMenuCallback("recentSessions") && hasPetMenuCallback("openRecentSession"),
      // ASK is owned by the pet itself (its own window), not by an AIPA
      // callback, so it is always offered once the pet window exists.
      ask: true,
      // BRIEF is an AIPA window like NOTICES; without the callback there is
      // nothing to open.
      brief: hasPetMenuCallback("openTaskBrief"),
      // The "+N" overflow opens the pet menu's own history panel, so it needs
      // the routing callback rather than the OPEN AIPA one.
      recentAll: hasPetMenuCallback("openHistory"),
    },
  };
}

function handlePetMenuAction(actionId) {
  switch (actionId) {
    case "new-chat": callPetMenuCallback("newChat"); break;
    case "stop": callPetMenuCallback("stopTurn"); break;
    // The third petal: the pet's door to AIPA's task list, replacing STOP there
    // (a turn can still be aborted from the strip's own button).
    case "tasks": callPetMenuCallback("openTaskList"); break;
    case "silence": callPetMenuCallback("toggleSilence"); break;
    // Second ring. `native` is the old MORE: the full menu, still complete.
    // Hosted panels are opened by the page itself (it owns the slot); these
    // cases are the rollback path for a page that sent the action instead, and
    // they still route to the menu first while hosting is on.
    case "notices":
      if (PANELS_IN_MENU && openPetMenu("notices")) break;
      callPetMenuCallback("openNotices");
      break;
    case "settings": callPetMenuCallback("openSettings"); break;
    // The settings surface's status rows cannot write their prefs (its bridge
    // has no channel for them), so this hands off to the full pet Settings
    // window, which already owns size/sound/login/update and the rest.
    case "pet-settings": openSettingsWindow(); break;
    case "hide": callPetMenuCallback("toggleHidden"); break;
    case "native": showPetContextMenu(); break;
    // The pet's own bar — no AIPA callback involved.
    case "ask":
      try { getQuickCommand().open(); } catch (err) {
        console.warn("Clawd: quick command could not open:", err && err.message);
      }
      break;
    // Task brief. The chord travels with the call so the card can hint at the
    // one that was actually claimed (empty when none was). A hosted brief has
    // no window of its own to be told: the menu payload carries the chord.
    case "brief":
      if (PANELS_IN_MENU && openPetMenu("brief")) break;
      callPetMenuCallback("openTaskBrief", _taskBriefChord || "");
      break;
    // The RECENT ring's "+N": the five chips are a finger index, not the whole
    // list. The history panel is the list it is a count of, and it lives in
    // this same menu rather than in AIPA's window.
    case "recent-all": callPetMenuCallback("openHistory"); break;
    default:
      // The RUNNING chip's id travels with the action, so a turn ending while
      // the ring is up cannot redirect the click to a different conversation.
      if (actionId.startsWith(PET_MENU_RUNNING_PREFIX)) {
        callPetMenuCallback("openRecentSession", actionId.slice(PET_MENU_RUNNING_PREFIX.length));
        break;
      }
      // Third ring. The id after the prefix is the Codex thread id, already
      // validated by the session reader before it reached this payload.
      if (actionId.startsWith(PET_MENU_SESSION_PREFIX)) {
        callPetMenuCallback("openRecentSession", actionId.slice(PET_MENU_SESSION_PREFIX.length));
      }
      break;
  }
}

const _petMenuCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getPayload: () => getPetMenuPayload(),
  getSessions: () => getPetMenuSessions(),
  onAction: (actionId) => handlePetMenuAction(actionId),
  // MORE no longer ends here: it opens the second ring inside the menu window,
  // and only the petal chosen there comes back as an action id.
  onUnavailable: () => showPetContextMenu(),
  // Contract AH: a surface row hands its id to the surface manager. The menu
  // closes itself after this returns; the window is not the menu's child.
  openSurface: (id, directive) => openPetSurface(id, directive),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

/**
 * Contract AH: the surfaces the ring can open. A surface id outside this set
 * is a refused open rather than an empty window. The list mirrors the panel
 * registry in pet-surface.html and the modules the menu used to host.
 */
// A route id with this prefix names a nav plugin instead of a panel surface.
const PLUGIN_SURFACE_PREFIX = "plugin:";
// The one surface that owns a PTY rather than a panel module.
const TERMINAL_SURFACE_ID = "terminal";

const PET_SURFACE_IDS = new Set([
  "chat",
  "history",
  "memory",
  "archive",
  "library",
  "notes",
  "plugins",
  "runs",
  "skills",
  "workflows",
  "market",
  "org",
  "personas",
  "settings",
  "brief",
  "notices",
  "review",
  "capture",
  "tasks",
]);

/**
 * The smaller payload a surface window needs: the language, the skin, and the
 * two shortcut hints the panels draw in their footers. It deliberately does
 * not consume `_pendingPetMenuDirective` (that belongs to the ring payload);
 * the caller passes the one-shot directive explicitly.
 */
function getPetSurfacePayload(directive) {
  return {
    lang,
    mode: resolvePetMenuMode(
      appTheme,
      nativeTheme && nativeTheme.shouldUseDarkColors === true
    ),
    shortcut: formatPetMenuChord(_petMenuChord),
    briefShortcut: formatPetMenuChord(_taskBriefChord),
    ...(directive && typeof directive === "object" ? { directive } : {}),
  };
}

const _petSurfaceCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getPayload: (directive) => getPetSurfacePayload(directive),
  onAction: (actionId) => handlePetMenuAction(actionId),
  // A surface can ask main for another surface (the Plugin Center opens a
  // plugin window or the built-in Notes page). The id is validated by the same
  // `openPetSurface` every other route uses; the caller is not closed first.
  openSurface: (id, directive) => openPetSurface(id, directive),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getPetSurface() {
  if (!_petSurface) _petSurface = require("./pet-surface")(_petSurfaceCtx);
  return _petSurface;
}

/**
 * The plugin window manager. It hosts a nav plugin's own page (the Work
 * Calendar) in the surface shell. The context is the same one the panel
 * surfaces get; the plugin module resolves its own manifest and capabilities,
 * so a build without AIPA's plugins simply has no plugin surfaces.
 */
const _pluginSurfaceCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getPayload: (directive) => getPetSurfacePayload(directive),
  onAction: (actionId) => handlePetMenuAction(actionId),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getPluginSurface() {
  if (!_pluginSurface) _pluginSurface = require("./plugin-surface")(_pluginSurfaceCtx);
  return _pluginSurface;
}

/**
 * The terminal window manager. It opens the pet's own terminal page (not a
 * panel and not a plugin), starts one shell, and forwards that shell's events
 * to the window. The same anchoring/payload context as the other surfaces; the
 * module resolves its own PTY layer so a build without it simply has no shell.
 */
const _terminalSurfaceCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getPayload: (directive) => getPetSurfacePayload(directive),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getTerminalSurface() {
  if (!_terminalSurface) _terminalSurface = require("./terminal-surface")(_terminalSurfaceCtx);
  return _terminalSurface;
}

/**
 * Open (or focus) one surface window. A surface never creates the AIPA main
 * window; the panel's own hand-off is what decides to go there. Returns false
 * when the pet or the surface manager is gone, so every route stays a visible
 * no-op rather than a fallback to the window these surfaces exist to avoid.
 */
function openPetSurface(panelId, directive) {
  if (isQuitting || !win || win.isDestroyed()) return false;
  if (typeof panelId !== "string" || !panelId) return false;
  // The chooser is a decision, not a host: every route that opens a surface
  // has finished deciding, so the plate goes first. This is idempotent on the
  // chooser's own choose path, where it has already closed itself.
  closePetChooser();
  let opened = false;
  // The terminal is its own window manager (one window, one shell), not a
  // panel surface and not a nav plugin. It is matched before both so the id
  // never has to live in the panel registry.
  if (panelId === TERMINAL_SURFACE_ID) {
    try {
      opened = getTerminalSurface().open() === true;
    } catch (err) {
      console.warn("Clawd: terminal surface could not open:", err && err.message);
      opened = false;
    }
  } else if (panelId.startsWith(PLUGIN_SURFACE_PREFIX)) {
    // `plugin:<id>` is a hosted nav plugin; every other id is one of the pet's
    // own panel surfaces. Both routes open a window and never the main app.
    const pluginId = panelId.slice(PLUGIN_SURFACE_PREFIX.length);
    if (!pluginId) return false;
    try {
      opened = getPluginSurface().open(pluginId) === true;
    } catch (err) {
      console.warn("Clawd: plugin surface could not open:", err && err.message);
      opened = false;
    }
  } else {
    if (!PET_SURFACE_IDS.has(panelId)) return false;
    try {
      // The directive crosses from a renderer into a sandboxed page, so it is
      // narrowed here exactly as the menu payload narrows it.
      opened = getPetSurface().open(panelId, sanitizePetMenuDirective(directive)) === true;
    } catch (err) {
      console.warn("Clawd: pet surface could not open:", err && err.message);
      opened = false;
    }
  }
  // A surface is a menu choice: if the ring is somehow still up (the tray and
  // chord paths call this directly), it closes after the window exists rather
  // than sitting beside the surface the user just asked for. Focus is not
  // handed back to the app the menu interrupted: the surface is about to take
  // it, and restoring focus in between would flash the desktop.
  if (_petMenu) {
    stopPetMenuTelemetryRefresh();
    try { _petMenu.close(false); } catch (err) {
      console.warn("Clawd: pet menu could not close for a surface:", err && err.message);
    }
  }
  return opened;
}

function getPetMenu() {
  if (!_petMenu) _petMenu = require("./pet-menu")(_petMenuCtx);
  return _petMenu;
}

// The quick command bar's slice of the factory. It anchors on the pet, speaks
// the pet's language and skin, and asks the same "busy" question the STOP
// petal does. Everything that turns a prompt into a turn lives in the module.
const _quickCommandCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getLang: () => lang,
  // The bar wears the ring's skin, not the permission bubble's: resolve AIPA's
  // theme id against the OS exactly as the menu and surfaces do on each open.
  getMode: () => resolvePetMenuMode(
    appTheme,
    nativeTheme && nativeTheme.shouldUseDarkColors === true
  ),
  isBusy: () => callPetMenuCallback("isBusy") === true,
  getLabels: () => ({
    ask: t("quickCommandAsk"),
    placeholder: t("quickCommandPlaceholder"),
    send: t("quickCommandSend"),
    cancel: t("quickCommandCancel"),
    starting: t("quickCommandStarting"),
    empty: t("quickCommandEmpty"),
    busy: t("quickCommandBusy"),
    failed: t("quickCommandFailed"),
    turnFailed: t("quickCommandTurnFailed"),
    replyTitle: t("quickCommandReplyTitle"),
    replyPill: t("quickCommandReplyPill"),
    noReply: t("quickCommandNoReply"),
    errorTitle: t("quickCommandErrorTitle"),
    errorPill: t("quickCommandErrorPill"),
    metaTime: t("quickCommandMetaTime"),
    metaTools: t("quickCommandMetaTools"),
    continueChip: t("quickCommandContinueChip"),
    newChip: t("quickCommandNewChip"),
    switchToNew: t("quickCommandSwitchToNew"),
    switchToContinue: t("quickCommandSwitchToContinue"),
    continueFailed: t("quickCommandContinueFailed"),
    continueUnavailable: t("quickCommandContinueUnavailable"),
    untitledThread: t("quickCommandUntitledThread"),
  }),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getQuickCommand() {
  // quick-command.ts is TypeScript-compiled CommonJS, so its factory sits on
  // `.default`; pet-menu.js is hand-written and exports the function directly.
  if (!_quickCommand) _quickCommand = require("../../quick-command").default(_quickCommandCtx);
  return _quickCommand;
}

// The left-click chooser's slice of the factory. It anchors on the pet, speaks
// the pet's language and skin, and hands the one decision it collects to the
// same openers every other route uses: the chat surface with a fresh directive,
// or the quick command bar. The chooser never opens either window itself.
const _petChooserCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getLang: () => lang,
  getMode: () => resolvePetMenuMode(
    appTheme,
    nativeTheme && nativeTheme.shouldUseDarkColors === true
  ),
  onChoose: (actionId) => handlePetChooserChoice(actionId),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getPetChooser() {
  if (!_petChooser) _petChooser = require("./pet-chooser")(_petChooserCtx);
  return _petChooser;
}

/**
 * The chooser's two decisions. NEW TASK is the same route the ring's New Task
 * circle takes — the chat surface with `{ fresh: true }` — and QUICK ASK is the
 * bar the ASK petal and the Q chord open. A failure is a no-op with a log: the
 * pet must not promise a surface it cannot route.
 */
function handlePetChooserChoice(actionId) {
  if (actionId === "new-task") {
    if (openPetMenu("chat", { fresh: true })) return;
    console.warn("Clawd: pet chooser could not open the chat surface");
    return;
  }
  if (actionId === "quick-ask") {
    try {
      if (getQuickCommand().open()) return;
    } catch (err) {
      console.warn("Clawd: pet chooser could not open quick command:", err && err.message);
      return;
    }
    console.warn("Clawd: pet chooser could not open quick command");
    return;
  }
  console.warn("Clawd: pet chooser asked for an unknown action:", actionId);
}

// The capture bar's slice of the factory. It anchors on the pet, speaks the
// pet's language and skin, and files a task instead of starting a turn.
// Everything that validates and stores the title lives in the module.
const _taskCaptureCtx = {
  get win() { return win; },
  getNearestWorkArea,
  getHitRectScreen,
  getLang: () => lang,
  getTheme: () => {
    try {
      return require("./bubble-theme").getBubbleTheme();
    } catch {
      return "sao";
    }
  },
  getLabels: () => ({
    eyebrow: t("taskCaptureEyebrow"),
    placeholder: t("taskCapturePlaceholder"),
    save: t("taskCaptureSave"),
    cancel: t("taskCaptureCancel"),
    empty: t("taskCaptureEmpty"),
    failed: t("taskCaptureFailed"),
    stayHint: t("taskCaptureStayHint"),
    savedInline: t("taskCaptureSavedInline"),
    savedTitle: t("taskCaptureSavedTitle"),
    savedPill: t("taskCaptureSavedPill"),
    dueLabel: t("taskCaptureDueLabel"),
    dueClear: t("taskCaptureDueClear"),
    duePresets: t("taskCaptureDuePresets"),
    dueToday: t("taskCaptureDueToday"),
    dueTomorrow: t("taskCaptureDueTomorrow"),
    dueNextWeek: t("taskCaptureDueNextWeek"),
    repeatLabel: t("taskCaptureRepeatLabel"),
    repeatNone: t("taskCaptureRepeatNone"),
    repeatDaily: t("taskCaptureRepeatDaily"),
    repeatWeekly: t("taskCaptureRepeatWeekly"),
    repeatMonthly: t("taskCaptureRepeatMonthly"),
    repeatEveryDays: t("taskCaptureRepeatEveryDays"),
    repeatEveryWeeks: t("taskCaptureRepeatEveryWeeks"),
    repeatEveryMonths: t("taskCaptureRepeatEveryMonths"),
    repeatOtherWeek: t("taskCaptureRepeatOtherWeek"),
    repeatPresets: t("taskCaptureRepeatPresets"),
  }),
  guardAlwaysOnTop,
  reapplyMacVisibility,
  hideFromTaskbar: (w) => forceHideFromTaskbarWin(w),
};

function getTaskCapture() {
  // task-capture.ts is TypeScript-compiled CommonJS, same `.default` shape as
  // quick-command.ts.
  if (!_taskCapture) _taskCapture = require("../../task-capture").default(_taskCaptureCtx);
  return _taskCapture;
}

/**
 * The standalone capture bar, used only by the rollback path
 * (PANELS_IN_MENU = false) and reachable directly through
 * `openTaskCaptureStandalone` so the window path is never deleted.
 */
function openStandaloneTaskCapture() {
  closePetMenu();
  try {
    return getTaskCapture().open() === true;
  } catch (err) {
    console.warn("Clawd: task capture could not open:", err && err.message);
    return false;
  }
}

/**
 * Push a fresh gauge reading into the open menu. The menu's IPC surface is one
 * payload in / one action out by design, so this calls the page hook directly
 * rather than adding a channel for a value that is already optional in the
 * payload. A page that predates the hook ignores the call.
 */
function pushPetMenuTelemetry() {
  const menu = _petMenu && typeof _petMenu.getWindow === "function" ? _petMenu.getWindow() : null;
  if (!menu || menu.isDestroyed()) {
    stopPetMenuTelemetryRefresh();
    return;
  }
  try {
    menu.webContents.send("pet-menu-telemetry", getPetMenuTelemetry());
  } catch {
    stopPetMenuTelemetryRefresh();
  }
}

function stopPetMenuTelemetryRefresh() {
  if (!_petMenuTelemetryTimer) return;
  clearInterval(_petMenuTelemetryTimer);
  _petMenuTelemetryTimer = null;
}

function startPetMenuTelemetryRefresh() {
  stopPetMenuTelemetryRefresh();
  const menu = _petMenu && typeof _petMenu.getWindow === "function" ? _petMenu.getWindow() : null;
  if (!menu || menu.isDestroyed()) return;
  // The menu window is destroyed on close, so its own event is what guarantees
  // the timer cannot outlive it — even on the click-away path the factory never
  // hears about. A late event from a replaced window must not cancel the next
  // menu's timer, hence the ownership check.
  menu.once("closed", () => {
    const current = _petMenu && typeof _petMenu.getWindow === "function" ? _petMenu.getWindow() : null;
    if (current && current !== menu) return;
    stopPetMenuTelemetryRefresh();
  });
  _petMenuTelemetryTimer = setInterval(pushPetMenuTelemetry, PET_MENU_TELEMETRY_MS);
  _petMenuTelemetryTimer.unref?.();
}

function openPetMenu(panelId, directive) {
  // Contract AH: a named panel opens its own surface window. The ring itself
  // (no panelId) is still the menu. This is also the door the four routes from
  // e28798c6 reach, so "新任务", "任务列表", a session chip and "+N" no longer
  // mount a panel in the menu they just closed — and never create the AIPA
  // window.
  if (typeof panelId === "string" && panelId) {
    return openPetSurface(panelId, directive);
  }
  // Right-click / the ring chord is a different decision; two focusable plates
  // over the same pet would fight for the keyboard.
  closePetChooser();
  try {
    const menuModule = getPetMenu();
    // An already-open menu switches its panel in place, so this open will not
    // build a payload. A directive then has nowhere to travel; it must not
    // leak into the next, unrelated open.
    const alreadyOpen = typeof menuModule.isOpen === "function" && menuModule.isOpen();
    // A directive only means something alongside a panel, and only for the open
    // it was requested with. Store it for the payload this open will send; a
    // plain right-click clears any stale one.
    _pendingPetMenuDirective = !alreadyOpen && typeof panelId === "string" && panelId
      ? sanitizePetMenuDirective(directive)
      : null;
    const opened = menuModule.open(
      typeof panelId === "string" && panelId ? { panel: panelId } : undefined
    );
    // `open()` also returns true when it just toggled an open menu shut; the
    // refresh then has no window and stops itself. A menu that did not open
    // must not leave its directive waiting for the next, unrelated open.
    if (!opened) _pendingPetMenuDirective = null;
    if (opened) startPetMenuTelemetryRefresh();
    else stopPetMenuTelemetryRefresh();
    return opened;
  } catch (err) {
    _pendingPetMenuDirective = null;
    stopPetMenuTelemetryRefresh();
    console.warn("Clawd: pet menu could not open:", err && err.message);
    return false;
  }
}

function closePetMenu() {
  if (!_petMenu) return;
  stopPetMenuTelemetryRefresh();
  try {
    _petMenu.close();
  } catch (err) {
    console.warn("Clawd: pet menu could not close:", err && err.message);
  }
}

// The plate has no focus to restore when it is closed on someone else's
// behalf (the pet is hidden or another surface is opening), so every internal
// close uses `false`.
function closePetChooser() {
  if (!_petChooser) return;
  try {
    _petChooser.close(false);
  } catch (err) {
    console.warn("Clawd: pet chooser could not close:", err && err.message);
  }
}

// Right-click lands here. If the radial menu cannot be built or loaded, the
// native menu takes the click instead of it disappearing into nothing.
function openPetMenuOrFallback() {
  const opened = openPetMenu();
  if (!opened) showPetContextMenu();
}

const MENU_AFFECTING_KEYS = new Set([
  "lang", "soundMuted", "bubbleFollowPet", "hideBubbles", "showSessionId",
  "manageClaudeHooksAutomatically", "autoStartWithClaude", "openAtLogin", "showTray", "showDock", "theme", "size",
]);
function wireSettingsSubscribers() {
  _settingsController.subscribe(({ changes }) => {
    if ("lang" in changes) {
      lang = changes.lang;
      // Both marks' accessible names are written in the pet's language.
      if (needsYouBadgeCount > 0) sendNeedsYouBadge();
      if (noticeLampCount > 0) sendNoticeLamp();
    }
    if ("size" in changes) currentSize = changes.size;
    if ("showTray" in changes) {
      showTray = changes.showTray;
      // Embedded mode: tray controls are merged into AIPA's main tray.
    }
    if ("showDock" in changes) {
      showDock = changes.showDock;
      try { applyDockVisibility(); } catch (err) {
        console.warn("Clawd: applyDockVisibility failed:", err && err.message);
      }
    }
    if ("manageClaudeHooksAutomatically" in changes) {
      manageClaudeHooksAutomatically = changes.manageClaudeHooksAutomatically;
    }
    if ("autoStartWithClaude" in changes) {
      autoStartWithClaude = changes.autoStartWithClaude;
    }
    if ("openAtLogin" in changes) {
      openAtLogin = changes.openAtLogin;
    }
    if ("bubbleFollowPet" in changes) bubbleFollowPet = changes.bubbleFollowPet;
    if ("hideBubbles" in changes) hideBubbles = changes.hideBubbles;
    if ("showSessionId" in changes) showSessionId = changes.showSessionId;
    if ("soundMuted" in changes) soundMuted = changes.soundMuted;

    if ("hideBubbles" in changes) {
      try { syncPermissionShortcuts(); } catch (err) {
        console.warn("Clawd: syncPermissionShortcuts failed:", err && err.message);
      }
    }
    if ("bubbleFollowPet" in changes) {
      try { repositionFloatingBubbles(); } catch (err) {
        console.warn("Clawd: repositionFloatingBubbles failed:", err && err.message);
      }
    }

    for (const key of Object.keys(changes)) {
      if (MENU_AFFECTING_KEYS.has(key)) {
        try { rebuildAllMenus(); } catch (err) {
          console.warn("Clawd: rebuildAllMenus failed:", err && err.message);
        }
        break;
      }
    }

    try {
      for (const bw of BrowserWindow.getAllWindows()) {
        if (!bw.isDestroyed() && bw.webContents && !bw.webContents.isDestroyed()) {
          // Upstream 1.7 dropped the derived `hooksInstalled` field from the
          // settings snapshot; hook health is now reported separately through
          // doctor:claude-hook-health (server.getClaudeHookHealthStatus).
          bw.webContents.send("settings-changed", {
            changes,
            snapshot: _settingsController.getSnapshot(),
          });
        }
      }
    } catch (err) {
      console.warn("Clawd: settings-changed broadcast failed:", err && err.message);
    }
  });
}
wireSettingsSubscribers();

const ANIMATION_OVERRIDE_ASSET_EXTS = new Set([".svg", ".gif", ".apng", ".png", ".webp"]);
let animationOverridePreviewTimer = null;

function _buildFileUrl(absPath) {
  try { return pathToFileURL(absPath).href; }
  catch { return null; }
}

function _resolveAnimationAssetAbsPath(filename) {
  if (!filename || !activeTheme) return null;
  try {
    const absPath = themeLoader.getAssetPath(filename);
    return absPath && fs.existsSync(absPath) ? absPath : null;
  } catch {
    return null;
  }
}

function _resolveAnimationAssetsDir(theme = activeTheme) {
  if (!theme) return null;
  const themeAssetsDir = theme._themeDir ? path.join(theme._themeDir, "assets") : null;
  if (themeAssetsDir && fs.existsSync(themeAssetsDir)) return themeAssetsDir;
  const idleFile = theme.states && theme.states.idle && theme.states.idle[0];
  if (!idleFile) return null;
  const resolved = themeLoader.getAssetPath(idleFile);
  return resolved ? path.dirname(resolved) : null;
}

function _buildAnimationAssetUrl(filename) {
  const absPath = _resolveAnimationAssetAbsPath(filename);
  return absPath ? _buildFileUrl(absPath) : null;
}

function _buildAnimationAssetProbe(file) {
  const absPath = _resolveAnimationAssetAbsPath(file);
  if (!absPath) {
    return { assetCycleMs: null, assetCycleStatus: "unavailable", assetCycleSource: null };
  }
  const probe = animationCycle.probeAssetCycle(absPath);
  return {
    assetCycleMs: Number.isFinite(probe && probe.ms) && probe.ms > 0 ? probe.ms : null,
    assetCycleStatus: (probe && probe.status) || "unavailable",
    assetCycleSource: (probe && probe.source) || null,
  };
}

function _readCurrentThemeOverrideMap() {
  const themeId = activeTheme && activeTheme._id;
  if (!themeId || !_settingsController || typeof _settingsController.getSnapshot !== "function") return null;
  const snapshot = _settingsController.getSnapshot();
  return snapshot && snapshot.themeOverrides ? snapshot.themeOverrides[themeId] || null : null;
}

function _hasExplicitAutoReturnOverride(themeOverrideMap, stateKey) {
  const autoReturn = themeOverrideMap && themeOverrideMap.timings && themeOverrideMap.timings.autoReturn;
  return !!(autoReturn && Object.prototype.hasOwnProperty.call(autoReturn, stateKey));
}

function _buildTimingHint(file, fallbackMs = null) {
  const assetProbe = _buildAnimationAssetProbe(file);
  const suggestedDurationMs = assetProbe.assetCycleMs != null
    ? assetProbe.assetCycleMs
    : (Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs : null);
  const suggestedDurationStatus = assetProbe.assetCycleMs != null
    ? assetProbe.assetCycleStatus
    : (suggestedDurationMs != null ? "fallback" : "unavailable");
  return { ...assetProbe, suggestedDurationMs, suggestedDurationStatus, previewDurationMs: suggestedDurationMs };
}

function _listAnimationOverrideAssets(theme = activeTheme) {
  if (!theme) return [];
  const dirs = [];
  const primaryDir = _resolveAnimationAssetsDir(theme);
  const sourceDir = theme._themeDir ? path.join(theme._themeDir, "assets") : null;
  const cacheDir = theme._assetsDir || null;
  for (const dir of [primaryDir, sourceDir, cacheDir]) {
    if (!dir || !fs.existsSync(dir)) continue;
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  const seen = new Set();
  const assets = [];
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!ANIMATION_OVERRIDE_ASSET_EXTS.has(ext)) continue;
      if (seen.has(entry.name)) continue;
      const absPath = _resolveAnimationAssetAbsPath(entry.name) || path.join(dir, entry.name);
      const previewUrl = _buildFileUrl(absPath);
      const probe = animationCycle.probeAssetCycle(absPath);
      assets.push({
        name: entry.name, fileUrl: previewUrl, ext,
        cycleMs: Number.isFinite(probe && probe.ms) && probe.ms > 0 ? probe.ms : null,
        cycleStatus: (probe && probe.status) || "unavailable",
        cycleSource: (probe && probe.source) || null,
      });
      seen.add(entry.name);
    }
  }
  assets.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  return assets;
}

function _readResolvedTransition(file) {
  const entry = activeTheme && activeTheme.transitions && activeTheme.transitions[file];
  return {
    in: entry && Number.isFinite(entry.in) ? entry.in : 150,
    out: entry && Number.isFinite(entry.out) ? entry.out : 150,
  };
}

function _buildTierCardGroup(tierGroup, triggerKind, resolvedTiers, baseTiers, baseHintMap) {
  if (!Array.isArray(resolvedTiers)) return [];
  return resolvedTiers.map((tier, index) => {
    const baseTier = Array.isArray(baseTiers) ? baseTiers[index] : null;
    const originalFile = (baseTier && baseTier.originalFile) || tier.file;
    const higherTier = index === 0 ? null : resolvedTiers[index - 1];
    const maxSessions = higherTier ? Math.max(tier.minSessions, higherTier.minSessions - 1) : null;
    const hintTarget = baseHintMap && baseHintMap[originalFile];
    const timingHint = _buildTimingHint(tier.file);
    return {
      id: `${tierGroup}:${originalFile}`, slotType: "tier", tierGroup, triggerKind,
      originalFile, baseFile: originalFile, minSessions: tier.minSessions, maxSessions,
      currentFile: tier.file, currentFileUrl: _buildAnimationAssetUrl(tier.file),
      bindingLabel: `${tierGroup}[${originalFile}]`, transition: _readResolvedTransition(tier.file),
      supportsAutoReturn: false, autoReturnMs: null, hasAutoReturnOverride: false,
      ...timingHint, displayHintWarning: !!(hintTarget && hintTarget !== originalFile),
      displayHintTarget: hintTarget || null,
    };
  });
}

function _buildStateCard(stateKey, triggerKind, themeOverrideMap) {
  const files = activeTheme && activeTheme.states && activeTheme.states[stateKey];
  if (!Array.isArray(files) || !files[0]) return null;
  const currentFile = files[0];
  const autoReturnMap = (activeTheme && activeTheme.timings && activeTheme.timings.autoReturn) || {};
  const supportsAutoReturn = Object.prototype.hasOwnProperty.call(autoReturnMap, stateKey);
  const resolvedAutoReturnMs = supportsAutoReturn ? autoReturnMap[stateKey] : null;
  const timingHint = _buildTimingHint(currentFile, resolvedAutoReturnMs);
  return {
    id: `state:${stateKey}`, slotType: "state", stateKey, triggerKind,
    currentFile, baseFile: (activeTheme._bindingBase && activeTheme._bindingBase.states && activeTheme._bindingBase.states[stateKey]) || currentFile,
    currentFileUrl: _buildAnimationAssetUrl(currentFile), bindingLabel: `states.${stateKey}[0]`,
    transition: _readResolvedTransition(currentFile), supportsAutoReturn,
    autoReturnMs: resolvedAutoReturnMs,
    hasAutoReturnOverride: supportsAutoReturn ? _hasExplicitAutoReturnOverride(themeOverrideMap, stateKey) : false,
    ...timingHint, displayHintWarning: false, displayHintTarget: null,
  };
}

function _buildAnimationOverrideCards() {
  if (!activeTheme) return [];
  const cards = [];
  const themeOverrideMap = _readCurrentThemeOverrideMap();
  const thinking = _buildStateCard("thinking", "thinking", themeOverrideMap);
  if (thinking) cards.push(thinking);
  const baseBindings = activeTheme._bindingBase || {};
  cards.push(..._buildTierCardGroup("workingTiers", "working", activeTheme.workingTiers || [], baseBindings.workingTiers || [], baseBindings.displayHintMap || {}));
  cards.push(..._buildTierCardGroup("jugglingTiers", "juggling", activeTheme.jugglingTiers || [], baseBindings.jugglingTiers || [], baseBindings.displayHintMap || {}));
  for (const [stateKey, triggerKind] of [
    ["error", "error"], ["attention", "attention"], ["notification", "notification"],
    ["sweeping", "sweeping"], ["carrying", "carrying"], ["sleeping", "sleeping"], ["waking", "waking"],
  ]) {
    const card = _buildStateCard(stateKey, triggerKind, themeOverrideMap);
    if (card) cards.push(card);
  }
  return cards;
}

function _buildAnimationOverrideData() {
  if (!activeTheme) return null;
  const meta = themeLoader.getThemeMetadata(activeTheme._id) || {};
  return {
    theme: { id: activeTheme._id, name: meta.name || activeTheme._id, variantId: activeTheme._variantId || "default", assetsDir: _resolveAnimationAssetsDir(activeTheme) },
    assets: _listAnimationOverrideAssets(activeTheme), cards: _buildAnimationOverrideCards(),
  };
}

function _previewAnimationOverride(payload) {
  if (!payload || typeof payload !== "object") {
    return { status: "error", message: "previewAnimationOverride payload must be an object" };
  }
  const { stateKey, file, durationMs } = payload;
  if (typeof stateKey !== "string" || !stateKey) {
    return { status: "error", message: "previewAnimationOverride.stateKey must be a non-empty string" };
  }
  if (typeof file !== "string" || !file) {
    return { status: "error", message: "previewAnimationOverride.file must be a non-empty string" };
  }
  if (!_state || typeof _state.applyState !== "function" || typeof _state.resolveDisplayState !== "function") {
    return { status: "error", message: "previewAnimationOverride requires state runtime" };
  }
  if (animationOverridePreviewTimer) {
    clearTimeout(animationOverridePreviewTimer);
    animationOverridePreviewTimer = null;
  }
  try {
    _state.applyState(stateKey, file);
  } catch (err) {
    return { status: "error", message: `previewAnimationOverride: ${err && err.message}` };
  }
  const fallbackMs = (activeTheme && activeTheme.timings && activeTheme.timings.autoReturn && activeTheme.timings.autoReturn[stateKey]) || 1800;
  const holdMs = (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 300)
    ? durationMs : fallbackMs;
  animationOverridePreviewTimer = setTimeout(() => {
    animationOverridePreviewTimer = null;
    try {
      const resolved = _state.resolveDisplayState();
      _state.applyState(resolved, _state.getSvgOverride(resolved));
    } catch {}
  }, holdMs);
  return { status: "ok" };
}

// ── IPC: settings panel write entry points ──
ipcMain.handle("settings:get-snapshot", () => _settingsController.getSnapshot());
ipcMain.handle("settings:update", (_event, payload) => {
  if (!payload || typeof payload !== "object") {
    return { status: "error", message: "settings:update payload must be { key, value }" };
  }
  return _settingsController.applyUpdate(payload.key, payload.value);
});
ipcMain.handle("settings:command", async (_event, payload) => {
  if (!payload || typeof payload !== "object") {
    return { status: "error", message: "settings:command payload must be { action, payload }" };
  }
  return _settingsController.applyCommand(payload.action, payload.payload);
});
ipcMain.handle("settings:get-animation-overrides-data", () => _buildAnimationOverrideData());
ipcMain.handle("settings:open-theme-assets-dir", async () => {
  const dir = _resolveAnimationAssetsDir(activeTheme);
  if (!dir || !fs.existsSync(dir)) {
    return { status: "error", message: "theme assets directory unavailable" };
  }
  const result = await shell.openPath(dir);
  if (result) return { status: "error", message: result };
  return { status: "ok", path: dir };
});
ipcMain.handle("settings:preview-animation-override", (_event, payload) => _previewAnimationOverride(payload));

ipcMain.handle("settings:list-themes", () => {
  try {
    const activeId = activeTheme ? activeTheme._id : "clawd";
    return themeLoader.listThemesWithMetadata().map((t) => ({ ...t, active: t.id === activeId }));
  } catch (err) {
    console.warn("Clawd: settings:list-themes failed:", err && err.message);
    return [];
  }
});

const REMOVE_THEME_DIALOG_STRINGS = {
  en: { delete: "Delete", cancel: "Cancel", message: (name) => `Delete theme "${name}"?`, detail: "This cannot be undone. All files for this theme will be removed from disk." },
  zh: { delete: "删除", cancel: "取消", message: (name) => `确认删除主题 "${name}"？`, detail: "此操作不可撤销。主题的所有文件将从磁盘移除。" },
  ko: { delete: "삭제", cancel: "취소", message: (name) => `테마 "${name}"을(를) 삭제할까요?`, detail: "이 작업은 되돌릴 수 없습니다. 이 테마의 모든 파일이 디스크에서 제거됩니다。" },
};
ipcMain.handle("settings:confirm-remove-theme", async (event, themeId) => {
  if (typeof themeId !== "string" || !themeId) return { confirmed: false };
  const meta = themeLoader.getThemeMetadata(themeId);
  const displayName = (meta && meta.name) || themeId;
  const parent = BrowserWindow.fromWebContents(event.sender) || settingsWindow || null;
  const s = REMOVE_THEME_DIALOG_STRINGS[lang] || REMOVE_THEME_DIALOG_STRINGS.en;
  try {
    const { response } = await dialog.showMessageBox(parent, {
      type: "warning", buttons: [s.delete, s.cancel], defaultId: 1, cancelId: 1,
      message: s.message(displayName), detail: s.detail, noLink: true,
    });
    return { confirmed: response === 0 };
  } catch (err) {
    console.warn("Clawd: confirm-remove-theme dialog failed:", err && err.message);
    return { confirmed: false };
  }
});

const CLAUDE_HOOKS_DIALOG_STRINGS = {
  en: { disableTitle: "Turn off automatic Claude hook management?", disableDetail: "Existing Claude hooks in ~/.claude/settings.json stay in place unless you remove them now.", disableOnly: "Disable automatic management only", disableAndRemove: "Disable and remove installed hooks", cancel: "Cancel", disconnectTitle: "Disconnect Claude hooks?", disconnectDetail: "This removes Clawd-managed Claude hooks from ~/.claude/settings.json and turns off automatic management.", disconnect: "Disconnect hooks" },
  zh: { disableTitle: "关闭 Claude hooks 自动管理？", disableDetail: "如果不选择立即移除，`~/.claude/settings.json` 里当前已安装的 Claude hooks 会继续保留。", disableOnly: "只关闭自动管理", disableAndRemove: "关闭并移除当前 hooks", cancel: "取消", disconnectTitle: "断开 Claude hooks？", disconnectDetail: "这会从 `~/.claude/settings.json` 移除 Clawd 管理的 Claude hooks，并关闭自动管理。", disconnect: "断开 hooks" },
  ko: { disableTitle: "Claude hooks 자동 관리를 끌까요?", disableDetail: "지금 제거하지 않으면 `~/.claude/settings.json`에 설치된 Claude hooks는 그대로 유지됩니다.", disableOnly: "자동 관리만 끄기", disableAndRemove: "끄고 설치된 hooks 제거", cancel: "취소", disconnectTitle: "Claude hooks 연결을 해제할까요?", disconnectDetail: "`~/.claude/settings.json`에서 Clawd가 관리하는 Claude hooks를 제거하고 자동 관리를 끕니다.", disconnect: "hooks 연결 해제" },
};
function _getSettingsDialogParent(event) {
  return BrowserWindow.fromWebContents(event.sender) || settingsWindow || null;
}
ipcMain.handle("settings:confirm-disable-claude-hooks", async (event) => {
  const s = CLAUDE_HOOKS_DIALOG_STRINGS[lang] || CLAUDE_HOOKS_DIALOG_STRINGS.en;
  try {
    const { response } = await dialog.showMessageBox(_getSettingsDialogParent(event), {
      type: "warning", buttons: [s.disableAndRemove, s.disableOnly, s.cancel],
      defaultId: 1, cancelId: 2, message: s.disableTitle, detail: s.disableDetail, noLink: true,
    });
    if (response === 0) return { choice: "disconnect" };
    if (response === 1) return { choice: "disable" };
    return { choice: "cancel" };
  } catch (err) {
    console.warn("Clawd: confirm-disable-claude-hooks dialog failed:", err && err.message);
    return { choice: "cancel" };
  }
});
ipcMain.handle("settings:confirm-disconnect-claude-hooks", async (event) => {
  const s = CLAUDE_HOOKS_DIALOG_STRINGS[lang] || CLAUDE_HOOKS_DIALOG_STRINGS.en;
  try {
    const { response } = await dialog.showMessageBox(_getSettingsDialogParent(event), {
      type: "warning", buttons: [s.disconnect, s.cancel], defaultId: 1, cancelId: 1,
      message: s.disconnectTitle, detail: s.disconnectDetail, noLink: true,
    });
    return { confirmed: response === 0 };
  } catch (err) {
    console.warn("Clawd: confirm-disconnect-claude-hooks dialog failed:", err && err.message);
    return { confirmed: false };
  }
});

ipcMain.handle("settings:list-agents", () => {
  try {
    const { getAllAgents } = require("../agents/registry");
    return getAllAgents().map((a) => ({ id: a.id, name: a.name, eventSource: a.eventSource, capabilities: a.capabilities || {} }));
  } catch (err) {
    console.warn("Clawd: settings:list-agents failed:", err && err.message);
    return [];
  }
});

// ── Auto-updater (constructed disabled for the embedded AIPA build) ──
const _updaterCtx = {
  get doNotDisturb() { return doNotDisturb; },
  get miniMode() { return _mini.getMiniMode(); },
  get lang() { return lang; },
  t, rebuildAllMenus, updateLog,
  showUpdateBubble: (payload) => { closePetMenu(); return showUpdateBubble(payload); },
  hideUpdateBubble: () => hideUpdateBubble(),
  setUpdateVisualState: (kind) => _state.setUpdateVisualState(kind),
  applyState: (state, svgOverride) => applyState(state, svgOverride),
  resolveDisplayState: () => resolveDisplayState(),
  getSvgOverride: (state) => getSvgOverride(state),
  resetSoundCooldown: () => resetSoundCooldown(),
};
// This factory is AIPA's embedded entry point (the standalone pet uses
// src/main.js), so the pet's own update channel is permanently off: AIPA
// ships and updates the whole app, while this updater points at
// rullerzhou-afk/clawd-on-desk releases. `embedded` also makes the updater
// avoid requiring the optional electron-updater package at boot.
const _updater = require("./updater")(_updaterCtx, { embedded: true });
const { setupAutoUpdater, checkForUpdates, getUpdateMenuItem, getUpdateMenuLabel } = _updater;

// The pet's About tab reads updater state through these channels. In the
// embedded build there is no pet update channel (see `embedded: true` above),
// so answer with a well-formed, disabled snapshot instead of leaving the IPC
// unhandled and forcing the tab to swallow a rejection.
ipcMain.handle("settings:get-about-info", () => ({
  version: app.getVersion(),
  repoUrl: "https://github.com/rullerzhou-afk/clawd-on-desk",
  license: "AGPL-3.0",
  copyright: "© 2026 Ruller_Lulu",
  authorName: "Ruller_Lulu / 鹿鹿",
  authorUrl: "https://github.com/rullerzhou-afk",
  heroSvgContent: "",
  pendingUpdateVersion: "",
  // No scheduler exists in this build, so the toggle reflects reality.
  autoUpdateCheck: false,
  updateCheckSnapshot: _updater.getUpdateCheckSnapshot(),
}));
ipcMain.handle("settings:check-for-updates", () => _updater.getUpdateCheckSnapshot());
ipcMain.handle("settings:clear-update-error", () => _updater.getUpdateCheckSnapshot());

// ── Settings panel window ──
let settingsWindow = null;

function getSettingsWindowIcon() {
  if (isMac) return undefined;
  if (isWin) {
    return app.isPackaged
      ? path.join(process.resourcesPath, "icon.ico")
      : path.join(__dirname, "..", "assets", "icon.ico");
  }
  return undefined;
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  const iconPath = getSettingsWindowIcon();
  const opts = {
    width: 800, height: 560, minWidth: 640, minHeight: 480, show: false,
    frame: true, transparent: false, resizable: true, minimizable: true,
    maximizable: true, skipTaskbar: false, alwaysOnTop: false, title: "Clawd Settings",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1c1c1f" : "#f5f5f7",
    webPreferences: {
      preload: path.join(__dirname, "preload-settings.js"),
      nodeIntegration: false, contextIsolation: true,
    },
  };
  if (iconPath) opts.icon = iconPath;
  settingsWindow = new BrowserWindow(opts);
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, "settings.html"));
  settingsWindow.once("ready-to-show", () => { settingsWindow.show(); settingsWindow.focus(); });
  settingsWindow.on("closed", () => { settingsWindow = null; });
}

function createWindow() {
  const prefs = _settingsController.getSnapshot();
  if (SIZES[prefs.size]) {
    const wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
    const px = SIZES[prefs.size].width;
    const ratio = Math.round(px / wa.width * 100);
    const migrated = `P:${Math.max(1, Math.min(75, ratio))}`;
    _settingsController.applyUpdate("size", migrated);
  }
  if (isMac) { applyDockVisibility(); }
  const launchSizingWorkArea = getLaunchSizingWorkArea(
    prefs, getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA, getNearestWorkArea,
  );
  const size = getCurrentPixelSize(launchSizingWorkArea);

  let startX, startY;
  if (prefs.miniMode) {
    const miniPos = _mini.restoreFromPrefs(prefs, size);
    startX = miniPos.x; startY = miniPos.y;
  } else if (prefs.positionSaved) {
    const clamped = clampToScreen(prefs.x, prefs.y, size.width, size.height);
    startX = clamped.x; startY = clamped.y;
  } else {
    const workArea = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
    startX = workArea.x + workArea.width - size.width - 20;
    startY = workArea.y + workArea.height - size.height - 20;
  }

  // Publish the config for the preload's synchronous read before the window
  // loads; the JSON no longer rides in argv (see rendererConfigChannel).
  rendererConfigChannel.setPetConfig(themeLoader.getRendererConfig());

  win = new BrowserWindow({
    width: size.width, height: size.height, x: startX, y: startY,
    frame: false, transparent: true, resizable: false,
    skipTaskbar: true, hasShadow: false, fullscreenable: false,
    enableLargerThanScreen: true,
    parent: _aipaMainWindow,
    ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
    ...(isMac ? { type: "panel", roundedCorners: false } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      backgroundThrottling: false,
    },
  });

  win.setFocusable(false);

  if (isLinux) {
    win.on("close", (event) => {
      if (!isQuitting) { event.preventDefault(); if (!win.isVisible()) win.showInactive(); }
    });
    win.on("unresponsive", () => {
      if (isQuitting) return;
      console.warn("Clawd: renderer unresponsive — reloading");
      win.webContents.reload();
    });
  }

  if (isWin) {
    win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
  }

  // On Linux, setSkipTaskbar must be called BEFORE showInactive().
  if (isLinux) win.setSkipTaskbar(true);

  win.loadFile(path.join(__dirname, "index.html"));

  // On Windows, apply FFI taskbar-hiding modifications BEFORE the window is
  // shown. This prevents Windows from creating a taskbar button in the first
  // place. The native window handle is available after BrowserWindow creation.
  if (isWin) {
    try { forceHideFromTaskbarWin(win) } catch { /* best-effort */ }
  }

  win.showInactive();

  reapplyMacVisibility();

  if (isMac) {
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      applyDockVisibility();
    }, 0);
  }

  buildContextMenu();
  ensureContextMenuOwner();

  // ── Create input window (hitWin) ──
  {
    const initBounds = win.getBounds();
    const initHit = getHitRectScreen(initBounds);
    const hx = Math.round(initHit.left), hy = Math.round(initHit.top);
    const hw = Math.round(initHit.right - initHit.left);
    const hh = Math.round(initHit.bottom - initHit.top);
    const lampPad = hitLampPadFor(hw);

    rendererConfigChannel.setHitConfig(themeLoader.getHitRendererConfig());

    hitWin = new BrowserWindow({
      width: hw + lampPad, height: hh + lampPad, x: hx, y: hy - lampPad,
      frame: false, transparent: true, resizable: false,
      skipTaskbar: true, hasShadow: false, fullscreenable: false,
      enableLargerThanScreen: true,
      parent: _aipaMainWindow,
      ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
      ...(isMac ? { type: "panel", roundedCorners: false } : {}),
      focusable: !isLinux,
      webPreferences: {
        preload: path.join(__dirname, "preload-hit.js"),
        backgroundThrottling: false,
      },
    });
    hitWin.setShape([
      { x: 0, y: lampPad, width: hw, height: hh },
      { x: hw, y: 0, width: lampPad, height: lampPad },
    ]);
    _lastHitW = hw; _lastHitH = hh; _lastHitPad = lampPad;
    hitWin.setIgnoreMouseEvents(false);
    if (isMac) hitWin.setFocusable(false);
    if (isWin) {
      hitWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    }

    // On Linux, setSkipTaskbar must be called BEFORE showInactive().
    if (isLinux) hitWin.setSkipTaskbar(true);

    reapplyMacVisibility();
    hitWin.loadFile(path.join(__dirname, "hit.html"));

    // On Windows, apply FFI taskbar-hiding modifications BEFORE the window is
    // shown. Same approach as the main pet window.
    if (isWin) {
      try { forceHideFromTaskbarWin(hitWin) } catch { /* best-effort */ }
    }

    hitWin.showInactive();

    if (isWin) guardAlwaysOnTop(hitWin);

    const syncFloatingWindows = () => { syncHitWin(); if (bubbleFollowPet) repositionFloatingBubbles(); else repositionUpdateBubble(); };
    win.on("move", syncFloatingWindows);
    win.on("resize", syncFloatingWindows);

    hitWin.webContents.on("did-finish-load", () => {
      const hitThemeConfig = themeLoader.getHitRendererConfig();
      rendererConfigChannel.setHitConfig(hitThemeConfig);
      sendToHitWin("theme-config", hitThemeConfig);
      if (themeReloadInProgress) return;
      syncHitStateAfterLoad();
    });

    hitWin.webContents.on("render-process-gone", (_event, details) => {
      console.error("hitWin renderer crashed:", details.reason);
      hitWin.webContents.reload();
    });
  }

  ipcMain.on("show-context-menu", openPetMenuOrFallback);

  ipcMain.on("move-window-by", (event, dx, dy) => {
    if (_mini.getMiniMode() || _mini.getMiniTransitioning()) return;
    const { x, y } = win.getBounds();
    const size = getCurrentPixelSize();
    const newX = x + dx, newY = y + dy;
    const looseClamped = looseClampToDisplays(newX, newY, size.width, size.height);
    win.setBounds({ ...looseClamped, width: size.width, height: size.height });
    syncHitWin();
    if (bubbleFollowPet) repositionFloatingBubbles();
  });

  ipcMain.on("pause-cursor-polling", () => { idlePaused = true; });
  ipcMain.on("resume-from-reaction", () => {
    idlePaused = false;
    if (_mini.getMiniTransitioning()) return;
    sendToRenderer("state-change", _state.getCurrentState(), _state.getCurrentSvg());
  });

  ipcMain.on("drag-lock", (event, locked) => {
    dragLocked = !!locked;
    if (locked) {
      mouseOverPet = true;
      // Remember where the pointer and the window were when the gesture began.
      // Every move is then computed from this origin instead of accumulating
      // per-event deltas: with deltas, one dropped frame, one rounded pixel or
      // one out-of-order IPC message left the pet permanently offset from the
      // pointer, and a few quick flings walked it across the desktop.
      if (win && !win.isDestroyed()) {
        dragAnchor = { cursor: screen.getCursorScreenPoint(), bounds: win.getBounds() };
      }
    } else {
      dragAnchor = null;
    }
  });

  // Absolute drag: the window follows the pointer's displacement from the grab
  // point, so the error cannot accumulate however fast the gesture is.
  ipcMain.on("drag-move-to", (event, cursorX, cursorY) => {
    if (!dragAnchor || !win || win.isDestroyed()) return;
    if (_mini.getMiniMode() || _mini.getMiniTransitioning()) return;
    if (typeof cursorX !== "number" || typeof cursorY !== "number") return;
    const size = Math.round(getCurrentPixelSize().width);
    const newX = Math.round(dragAnchor.bounds.x + (cursorX - dragAnchor.cursor.x));
    const newY = Math.round(dragAnchor.bounds.y + (cursorY - dragAnchor.cursor.y));
    const looseClamped = looseClampToDisplays(newX, newY, size, size);
    win.setBounds({ ...looseClamped, width: size, height: size });
    syncHitWin();
    if (bubbleFollowPet) repositionFloatingBubbles();
  });

  // Reaction relay
  ipcMain.on("start-drag-reaction", () => sendToRenderer("start-drag-reaction"));
  ipcMain.on("end-drag-reaction", () => sendToRenderer("end-drag-reaction"));
  ipcMain.on("play-click-reaction", (_, svg, duration) => {
    sendToRenderer("play-click-reaction", svg, duration);
  });

  ipcMain.on("drag-end", () => {
    if (!_mini.getMiniMode() && !_mini.getMiniTransitioning()) {
      checkMiniModeSnap();
      if (win && !win.isDestroyed()) {
        const size = getCurrentPixelSize();
        const { x, y } = win.getBounds();
        const clamped = clampToScreen(x, y, size.width, size.height);
        win.setBounds({ ...clamped, width: size.width, height: size.height });
        syncHitWin();
        repositionUpdateBubble();
      }
    }
  });

  ipcMain.on("exit-mini-mode", () => { if (_mini.getMiniMode()) exitMiniMode(); });

  // The badge is drawn inside the hit window, so its click is a hit-window
  // gesture, not a window of its own. Opening the brief is exactly what the
  // BRIEF petal does, and the hit renderer has already ruled out a drag.
  ipcMain.on("pet-badge-open-brief", () => {
    if (isQuitting || petHidden || !win || win.isDestroyed()) return;
    if (PANELS_IN_MENU) {
      if (openPetMenu("brief")) return;
      console.warn("Clawd: task brief panel could not open from the badge");
      return;
    }
    closePetMenu();
    callPetMenuCallback("openTaskBrief", _taskBriefChord || "");
  });

  // The notice lamp's click. Same contract as the badge: drawn inside the hit
  // window, so this is a hit-window gesture main routes like the NOTICES petal
  // did. Opening marks nothing read; the log's own marking close does that.
  ipcMain.on("pet-lamp-open-notices", () => {
    if (isQuitting || petHidden || !win || win.isDestroyed()) return;
    if (PANELS_IN_MENU) {
      if (openPetMenu("notices")) return;
      console.warn("Clawd: notice panel could not open from the lamp");
      return;
    }
    closePetMenu();
    callPetMenuCallback("openNotices");
  });

  ipcMain.on("focus-terminal", () => {
    let best = null, bestTime = 0, bestPriority = -1;
    for (const [, s] of sessions) {
      if (!s.sourcePid) continue;
      const pri = STATE_PRIORITY[s.state] || 0;
      if (pri > bestPriority || (pri === bestPriority && s.updatedAt > bestTime)) {
        best = s; bestTime = s.updatedAt; bestPriority = pri;
      }
    }
    if (best) focusTerminalWindow(best.sourcePid, best.cwd, best.editor, best.pidChain);
  });

  ipcMain.on("show-session-menu", () => { popupMenuAt(Menu.buildFromTemplate(buildSessionSubmenu())); });

  ipcMain.on("bubble-height", (event, height) => _perm.handleBubbleHeight(event, height));
  ipcMain.on("permission-decide", (event, behavior) => _perm.handleDecide(event, behavior));
  // Both bubbles share these channels; each handler ignores senders that are
  // not its own window, so registering both is safe and keeps one preload.
  ipcMain.on("update-bubble-height", (event, height) => {
    handleUpdateBubbleHeight(event, height);
    handleAttentionBubbleHeight(event, height);
  });
  ipcMain.on("update-bubble-action", (event, actionId) => {
    handleUpdateBubbleAction(event, actionId);
    handleAttentionBubbleAction(event, actionId);
  });
  ipcMain.on("attention-open", () => {
    if (typeof _aipaAttentionActivate === "function") _aipaAttentionActivate();
  });

  // A plain left click on the pet. The hit page has already ruled out a drag,
  // the badge/lamp and the attention card, so this is exactly the gesture the
  // chooser belongs to. Main decides open vs. close; the click that dismissed
  // the plate by blurring it is recognised by the module and does not reopen.
  ipcMain.on("pet-chooser-toggle", (event) => {
    if (!hitWin || hitWin.isDestroyed() || event.sender !== hitWin.webContents) return;
    if (isQuitting || petHidden || !win || win.isDestroyed()) {
      closePetChooser();
      console.warn("Clawd: pet chooser ignored while the pet is hidden or gone");
      return;
    }
    try {
      getPetChooser().toggle();
    } catch (err) {
      console.warn("Clawd: pet chooser could not open:", err && err.message);
    }
  });

  initFocusHelper();
  startMainTick();
  startHttpServer();
  startStaleCleanup();

  win.webContents.on("did-finish-load", () => {
    const petThemeConfig = themeLoader.getRendererConfig();
    rendererConfigChannel.setPetConfig(petThemeConfig);
    sendToRenderer("theme-config", petThemeConfig);
    if (themeReloadInProgress) return;
    syncRendererStateAfterLoad();
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    console.error("Renderer crashed:", details.reason);
    dragLocked = false; idlePaused = false; mouseOverPet = false;
    win.webContents.reload();
  });

  guardAlwaysOnTop(win);
  startTopmostWatchdog();

  screen.on("display-metrics-changed", () => {
    reapplyMacVisibility();
    if (!win || win.isDestroyed()) return;
    if (_mini.getMiniMode()) { _mini.handleDisplayChange(); return; }
    const size = getCurrentPixelSize();
    const { x, y } = win.getBounds();
    const clamped = clampToScreen(x, y, size.width, size.height);
    if (isProportionalMode() || clamped.x !== x || clamped.y !== y) {
      win.setBounds({ ...clamped, width: size.width, height: size.height });
      syncHitWin();
      repositionUpdateBubble();
    }
  });
  screen.on("display-removed", () => {
    reapplyMacVisibility();
    if (!win || win.isDestroyed()) return;
    if (_mini.getMiniMode()) { exitMiniMode(); return; }
    const size = getCurrentPixelSize();
    const { x, y } = win.getBounds();
    const clamped = clampToScreen(x, y, size.width, size.height);
    win.setBounds({ ...clamped, width: size.width, height: size.height });
    syncHitWin();
    repositionUpdateBubble();
  });
  screen.on("display-added", () => { reapplyMacVisibility(); repositionUpdateBubble(); });
}

function getPrimaryWorkAreaSafe() {
  try {
    const primary = screen.getPrimaryDisplay();
    return (primary && primary.workArea) || null;
  } catch { return null; }
}

function getNearestWorkArea(cx, cy) {
  return findNearestWorkArea(screen.getAllDisplays(), getPrimaryWorkAreaSafe(), cx, cy);
}

function looseClampToDisplays(x, y, w, h) {
  return computeLooseClamp(screen.getAllDisplays(), getPrimaryWorkAreaSafe(), x, y, w, h);
}

function clampToScreen(x, y, w, h) {
  const nearest = getNearestWorkArea(x + w / 2, y + h / 2);
  const mLeft  = Math.round(w * 0.25);
  const mRight = Math.round(w * 0.25);
  const mTop   = Math.round(h * 0.6);
  const mBot   = Math.round(h * 0.04);
  return {
    x: Math.max(nearest.x - mLeft, Math.min(x, nearest.x + nearest.width - w + mRight)),
    y: Math.max(nearest.y - mTop,  Math.min(y, nearest.y + nearest.height - h + mBot)),
  };
}

// ── Mini Mode ──
const _miniCtx = {
  get theme() { return activeTheme; },
  get win() { return win; },
  get currentSize() { return currentSize; },
  get doNotDisturb() { return doNotDisturb; },
  set doNotDisturb(v) { doNotDisturb = v; },
  SIZES, getCurrentPixelSize, isProportionalMode,
  sendToRenderer, sendToHitWin, syncHitWin,
  applyState, resolveDisplayState, getSvgOverride,
  stopWakePoll, clampToScreen, getNearestWorkArea,
  get bubbleFollowPet() { return bubbleFollowPet; },
  get pendingPermissions() { return pendingPermissions; },
  repositionBubbles: () => repositionFloatingBubbles(),
  buildContextMenu: () => buildContextMenu(),
  buildTrayMenu: () => buildTrayMenu(),
  // The eye-tracking pause is a plain value the tick and state modules read and
  // write. It has to be a context member, not a stray global, or the modules
  // and the factory disagree about where it lives.
  get eyePauseUntil() { return eyePauseUntil; },
  set eyePauseUntil(v) { eyePauseUntil = v; },
};
const _mini = require("./mini")(_miniCtx);
const { enterMiniMode, exitMiniMode, enterMiniViaMenu, miniPeekIn, miniPeekOut,
        checkMiniModeSnap, cancelMiniTransition, animateWindowX, animateWindowParabola } = _mini;

Object.defineProperties(this || {}, {});

// ── Theme switching ──
function activateTheme(themeId, variantId) {
  if (!win || win.isDestroyed()) {
    throw new Error("theme switch requires ready windows");
  }
  const currentVariantMap = _settingsController.get("themeVariant") || {};
  const targetVariant = (typeof variantId === "string" && variantId) ? variantId
    : (currentVariantMap[themeId] || "default");
  const currentOverrides = _settingsController.get("themeOverrides") || {};
  const targetOverrideMap = arguments.length >= 3 ? arguments[2] : (currentOverrides[themeId] || null);
  const targetOverrideSignature = JSON.stringify(targetOverrideMap || {});

  if (
    activeTheme &&
    activeTheme._id === themeId &&
    activeTheme._variantId === targetVariant &&
    (activeTheme._overrideSignature || "{}") === targetOverrideSignature
  ) {
    return { themeId, variantId: activeTheme._variantId };
  }

  const newTheme = themeLoader.loadTheme(themeId, {
    strict: true, variant: targetVariant, overrides: targetOverrideMap,
  });
  newTheme._overrideSignature = targetOverrideSignature;
  if (animationOverridePreviewTimer) {
    clearTimeout(animationOverridePreviewTimer);
    animationOverridePreviewTimer = null;
  }

  _state.cleanup();
  _tick.cleanup();
  _mini.cleanup();

  if (_mini.getMiniMode() && !newTheme.miniMode.supported) {
    _mini.exitMiniMode();
  }

  activeTheme = newTheme;
  _activeThemeContextCache = null;
  _mini.refreshTheme();
  _state.refreshTheme();
  _tick.refreshTheme();
  if (_mini.getMiniMode()) _mini.handleDisplayChange();

  themeReloadInProgress = true;
  // Refresh the sync-IPC source before the preloads re-read it on reload, so
  // the new document's first paint uses the new theme rather than the old one.
  rendererConfigChannel.setPetConfig(themeLoader.getRendererConfig());
  rendererConfigChannel.setHitConfig(themeLoader.getHitRendererConfig());
  win.webContents.reload();
  hitWin.webContents.reload();

  let ready = 0;
  const onReady = () => {
    if (++ready < 2) return;
    themeReloadInProgress = false;
    syncHitStateAfterLoad();
    syncRendererStateAfterLoad({ includeStartupRecovery: false });
    syncHitWin();
    startMainTick();
  };
  win.webContents.once("did-finish-load", onReady);
  hitWin.webContents.once("did-finish-load", onReady);

  flushRuntimeStateToPrefs();
  return { themeId, variantId: newTheme._variantId };
}

function _deferredActivateTheme(themeId, variantId, overrideMap) {
  return activateTheme(themeId, variantId, overrideMap);
}
function _deferredGetThemeInfo(themeId) {
  const all = themeLoader.discoverThemes();
  const entry = all.find((t) => t.id === themeId);
  if (!entry) return null;
  return { builtin: !!entry.builtin, active: activeTheme && activeTheme._id === themeId };
}
function _deferredRemoveThemeDir(themeId) {
  const userThemesDir = themeLoader.ensureUserThemesDir();
  if (!userThemesDir) throw new Error("user themes directory unavailable");
  const target = path.resolve(path.join(userThemesDir, themeId));
  const root = path.resolve(userThemesDir);
  if (!target.startsWith(root + path.sep)) {
    throw new Error(`theme path escapes user themes directory: ${themeId}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  try { rebuildAllMenus(); } catch { /* best-effort */ }
}

// ── Auto-install VS Code / Cursor terminal-focus extension ──
const EXT_ID = "clawd.clawd-terminal-focus";
const EXT_VERSION = "0.1.0";
const EXT_DIR_NAME = `${EXT_ID}-${EXT_VERSION}`;

function installTerminalFocusExtension() {
  const os = require("os");
  const home = os.homedir();

  let extSrc = path.join(__dirname, "..", "extensions", "vscode");
  extSrc = extSrc.replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);

  if (!fs.existsSync(extSrc)) {
    console.log("Clawd: terminal-focus extension source not found, skipping auto-install");
    return;
  }

  const targets = [
    path.join(home, ".vscode", "extensions"),
    path.join(home, ".cursor", "extensions"),
  ];

  const filesToCopy = ["package.json", "extension.js"];
  let installed = 0;

  for (const extRoot of targets) {
    if (!fs.existsSync(extRoot)) continue;
    const dest = path.join(extRoot, EXT_DIR_NAME);
    if (fs.existsSync(path.join(dest, "package.json"))) continue;
    try {
      fs.mkdirSync(dest, { recursive: true });
      for (const file of filesToCopy) {
        fs.copyFileSync(path.join(extSrc, file), path.join(dest, file));
      }
      installed++;
      console.log(`Clawd: installed terminal-focus extension to ${dest}`);
    } catch (err) {
      console.warn(`Clawd: failed to install extension to ${dest}:`, err.message);
    }
  }
  if (installed > 0) {
    console.log(`Clawd: terminal-focus extension installed to ${installed} editor(s). Restart VS Code/Cursor to activate.`);
  }
}

// ── Factory export ──
module.exports = function createClawdIntegration(aipaContext) {
  // aipaContext: { mainWindow, isQuitting: () => boolean, onQuit: (fn) => void,
  //                onAttentionActivate?: () => void }
  const { mainWindow, isQuitting: isAipaQuitting, onQuit, onAttentionActivate, petMenu } = aipaContext

  // Wire AIPA's quit state into clawd's isQuitting
  Object.defineProperty(global, '__clawdIsQuitting', {
    get: () => isAipaQuitting(),
    configurable: true,
  });

  // Store AIPA main window for parent-child relationship (taskbar merge)
  _aipaMainWindow = mainWindow;
  // Pet clicks route through this while an attention bubble is up.
  _aipaAttentionActivate = typeof onAttentionActivate === "function" ? onAttentionActivate : null;
  // Radial quick menu callbacks. Stored whole rather than validated entry by
  // entry: the payload builder checks each name when the menu opens, so a
  // later wiring change needs no new option on this side.
  _aipaPetMenu = petMenu && typeof petMenu === "object" ? petMenu : null;

  // Register cleanup
  onQuit(() => {
    isQuitting = true;
    flushRuntimeStateToPrefs();
    unregisterToggleShortcut();
    unregisterQuickCommandShortcut();
    unregisterTaskCaptureShortcut();
    unregisterTaskBriefShortcut();
    unregisterPetMenuShortcut();
    globalShortcut.unregisterAll();
    _perm.cleanup();
    _server.cleanup();
    _updateBubble.cleanup();
    _attentionBubble.cleanup();
    stopPetMenuTelemetryRefresh();
    if (_petMenu) {
      _petMenu.cleanup();
      _petMenu = null;
    }
    if (_petChooser) {
      _petChooser.cleanup();
      _petChooser = null;
    }
    if (_petSurface) {
      _petSurface.cleanup();
      _petSurface = null;
    }
    if (_pluginSurface) {
      _pluginSurface.cleanup();
      _pluginSurface = null;
    }
    if (_terminalSurface) {
      _terminalSurface.cleanup();
      _terminalSurface = null;
    }
    if (_quickCommand) {
      _quickCommand.cleanup();
      _quickCommand = null;
    }
    if (_taskCapture) {
      _taskCapture.cleanup();
      _taskCapture = null;
    }
    _aipaPetMenu = null;
    attentionActive = false;
    _state.cleanup();
    _tick.cleanup();
    _mini.cleanup();
    if (_codexMonitor) _codexMonitor.stop();
    if (_geminiMonitor) _geminiMonitor.stop();
    stopTopmostWatchdog();
    if (hwndRecoveryTimer) { clearTimeout(hwndRecoveryTimer); hwndRecoveryTimer = null; }
    _focus.cleanup();
    if (hitWin && !hitWin.isDestroyed()) hitWin.destroy();
  });

  // Embedded mode: never initialise the pet's updater. The updater object was
  // constructed with { embedded: true }, so this guard skips the call entirely
  // and no code path reaches electron-updater. Kept explicit so a future
  // upstream merge cannot silently re-enable an updater that targets the
  // standalone pet's releases.
  if (!_updater.isEmbedded()) {
    try { setupAutoUpdater(); } catch (err) {
      console.warn("Clawd: auto-updater setup skipped:", err.message);
    }
  }

  // Hydrate system-backed settings
  hydrateSystemBackedSettings();

  // Create clawd windows
  permDebugLog = path.join(app.getPath("userData"), "permission-debug.log");
  updateDebugLog = path.join(app.getPath("userData"), "update-debug.log");
  sessionDebugLog = path.join(app.getPath("userData"), "session-debug.log");

  createWindow();

  // Register global shortcut for toggling pet visibility
  registerToggleShortcut();
  // …and the second one: summon the quick command bar from anywhere.
  registerQuickCommandShortcut();
  // …and the task capture bar, which files a task instead of starting a turn.
  registerTaskCaptureShortcut();
  // …and the third: the task brief beside the pet.
  registerTaskBriefShortcut();
  // …and the ring menu itself, so a keyboard-only user can reach it.
  registerPetMenuShortcut();

  // Construct log monitors
  try {
    const CodexLogMonitor = require("../agents/codex-log-monitor");
    const codexAgent = require("../agents/codex");
    _codexMonitor = new CodexLogMonitor(codexAgent, (sid, state, event, extra) => {
      if (state === "codex-permission") {
        updateSession(sid, "notification", event, null, extra.cwd, null, null, null, "codex");
        closePetMenu();
        showCodexNotifyBubble({ sessionId: sid, command: extra.permissionDetail?.command || "" });
        return;
      }
      clearCodexNotifyBubbles(sid);
      updateSession(sid, state, event, null, extra.cwd, null, null, null, "codex");
    });
    if (_isAgentEnabled(_settingsController.getSnapshot(), "codex")) {
      _codexMonitor.start();
    }
  } catch (err) {
    console.warn("Clawd: Codex log monitor not started:", err.message);
  }

  try {
    const GeminiLogMonitor = require("../agents/gemini-log-monitor");
    const geminiAgent = require("../agents/gemini-cli");
    // Upstream 1.7 made the Gemini CLI integration hook-only: gemini-cli.js no
    // longer ships a `logConfig`, and upstream main.js never constructs this
    // legacy JSON monitor. Only start it if an agent config ever reintroduces
    // logConfig.sessionDir, so a missing setting disables it quietly.
    if (geminiAgent && geminiAgent.logConfig && geminiAgent.logConfig.sessionDir) {
      _geminiMonitor = new GeminiLogMonitor(geminiAgent, (sid, state, event, extra) => {
        updateSession(sid, state, event, null, extra.cwd, null, null, null, "gemini-cli");
      });
      if (_isAgentEnabled(_settingsController.getSnapshot(), "gemini-cli")) {
        _geminiMonitor.start();
      }
    }
  } catch (err) {
    console.warn("Clawd: Gemini log monitor not started:", err.message);
  }

  // Auto-install VS Code/Cursor terminal-focus extension
  try { installTerminalFocusExtension(); } catch (err) {
    console.warn("Clawd: failed to auto-install terminal-focus extension:", err.message);
  }

  // Install terminal-focus extension
  autoInstallTerminalFocusExtension();

  // Public API for AIPA to call
  return {
    /** Notify clawd of AIPA session state changes */
    notifyState: (state, sessionId) => {
      updateSession(sessionId, state, "aipa", null, null, null, null, null, "aipa");
    },
    /**
     * Show one attention item in the pet's generic bubble. Resolves with the
     * action id the user chose ("open" / "dismiss"), or null when the item was
     * replaced by a newer one or the bubble was hidden.
     */
    showAttentionBubble: (payload) => {
      // A transient notice passes `requireAction: false`; the attention queue
      // keeps the historical default of true. Spreading first and overriding
      // second would silently turn every old caller into a non-blocking card.
      const requireAction = payload && payload.requireAction === false ? false : true;
      const defaultAction = payload && payload.defaultAction !== undefined ? payload.defaultAction : null;
      // Only an answerable card takes the screen from the menu. The live
      // activity strip repaints every few seconds, and closing the menu on
      // each refresh would make the STOP petal impossible to click — the one
      // thing the menu exists for while a turn runs.
      if (requireAction) {
        closePetMenu();
        // A card that wants an answer is the surface that owns the moment; a
        // chooser still up behind it would compete for the same click.
        closePetChooser();
      }
      // A hidden pet stays hidden: the user asked it to go away, so a
      // background alert must not resurrect it.
      if (win && !win.isDestroyed() && !petHidden) win.showInactive();
      // Show first, flag second. Replacing a card settles the previous one
      // synchronously, and that settle reports "hidden" — flagging before the
      // call would have the new card clear its own state on arrival.
      const handle = showAttentionBubbleWindow({ ...payload, requireAction, defaultAction });
      attentionActive = true;
      actionableActive = requireAction;
      syncHitStateAfterLoad();
      return handle;
    },
    /** Remove the attention bubble (app focused, queue drained, or shutdown). */
    hideAttentionBubble: () => {
      if (!attentionActive) return;
      attentionActive = false;
      actionableActive = false;
      hideAttentionBubbleWindow();
      syncHitStateAfterLoad();
    },
    /** Whether an attention item is currently displayed (for the hit window). */
    isAttentionBubbleVisible: () => attentionActive,
    /**
     * Whether the card on screen is still waiting for the user. A passive
     * notice or the activity strip is not: those may be replaced by a newer
     * card, while an answerable one must never be.
     */
    isAttentionActionable: () => actionableActive && attentionActive,
    /** The pet's own UI language ("en" | "zh" | "ko"). */
    getLanguage: () => lang,
    /**
     * Set the badge count drawn on the pet (0 hides it). The caller has already
     * applied the user's badge preference and the silence/DND gates; this only
     * stores and pushes the number.
     */
    setNeedsYouBadge: (count) => {
      const next = typeof count === "number" && Number.isFinite(count)
        ? Math.max(0, Math.round(count))
        : 0;
      if (next === needsYouBadgeCount) return;
      needsYouBadgeCount = next;
      sendNeedsYouBadge();
    },
    /**
     * Set the unread notice count drawn as the lamp above the pet (0 hides
     * it). The caller has already applied "pet hidden" and quiet/DND gates the
     * same way it does for `setNeedsYouBadge`; this only stores and pushes.
     */
    setNoticeLamp: (count) => {
      const next = typeof count === "number" && Number.isFinite(count)
        ? Math.max(0, Math.round(count))
        : 0;
      if (next === noticeLampCount) return;
      noticeLampCount = next;
      sendNoticeLamp();
    },
    /**
     * Local day (YYYY-MM-DD) the morning brief was last shown, from the pet's
     * own prefs. `""` means it has never been shown.
     */
    getMorningBriefDate: () => _settingsController.get("morningBriefShownDate") || "",
    /** Record that the morning brief was shown on a local day. */
    setMorningBriefDate: (date) => {
      _settingsController.applyUpdate(
        "morningBriefShownDate",
        typeof date === "string" ? date : ""
      );
    },
    /** Check if clawd windows are alive */
    isRunning: () => win && !win.isDestroyed(),
    /** Get current state for debugging */
    getState: () => _state.getCurrentState(),
    /** Get sessions map */
    getSessions: () => sessions,
    /** Get window refs */
    getWindows: () => ({ win, hitWin }),
    /** Toggle pet visibility (show/hide) */
    toggleVisibility: () => togglePetVisibility(),
    /** Check if pet is currently hidden */
    isPetHidden: () => petHidden,
    /** Check if pet is currently in DND / sleep mode */
    isDoNotDisturb: () => doNotDisturb,
    /** Toggle DND / sleep mode */
    toggleDoNotDisturb: () => {
      closePetMenu();
      return doNotDisturb ? disableDoNotDisturb() : enableDoNotDisturb();
    },
    /**
     * Open the same radial menu a right-click opens (harness / tray paths).
     * `panel` opens one hosted panel as part of the menu; on an already open
     * menu it switches that menu's slot instead of opening a second window.
     */
    openPetMenu: (panel, directive) => openPetMenu(panel, directive),
    /**
     * Contract AH: open or focus one surface window. Named separately from
     * `openPetMenu` so a caller that means "this surface" says so; the menu
     * itself is never opened on the way.
     */
    openPetSurface: (panel, directive) => openPetSurface(panel, directive),
    /**
     * Build the plugin-surface manager without opening a window. Desktop
     * widgets need its host (the plugin bridge, the `aipa-plugin:` isolation,
     * the native settings menu) before the user has opened any plugin page.
     */
    ensurePluginSurface: () => {
      try {
        getPluginSurface();
        return true;
      } catch (err) {
        console.warn("Clawd: plugin surface could not be initialised:", err && err.message);
        return false;
      }
    },
    /** Close one surface window by id, or every one when no id is given. */
    closePetSurface: (panel) => {
      if (panel === TERMINAL_SURFACE_ID) {
        if (_terminalSurface) _terminalSurface.close();
        return;
      }
      if (typeof panel === "string" && panel.startsWith(PLUGIN_SURFACE_PREFIX)) {
        if (_pluginSurface) _pluginSurface.close(panel.slice(PLUGIN_SURFACE_PREFIX.length));
        return;
      }
      if (_petSurface) {
        if (typeof panel === "string" && panel) {
          _petSurface.close(panel);
        } else {
          for (const id of _petSurface.listOpen()) _petSurface.close(id);
        }
      }
      if (typeof panel === "string" && panel) return;
      if (_pluginSurface) {
        for (const id of _pluginSurface.listOpen()) _pluginSurface.close(id);
      }
      if (_terminalSurface) _terminalSurface.close();
    },
    /** Close the radial menu if it is up. */
    closePetMenu: () => closePetMenu(),
    /** Whether the radial menu window is currently visible. */
    isPetMenuOpen: () => !!(_petMenu && _petMenu.isOpen()),
    /** Open the one-line task capture bar (shortcut / tray paths). */
    openTaskCapture: () => {
      if (isQuitting || !win || win.isDestroyed()) return false;
      // Hosted by default: the capture row opens the menu's capture panel.
      if (PANELS_IN_MENU) return openPetMenu("capture");
      // Rollback path: the standalone bar, as before.
      return openStandaloneTaskCapture();
    },
    /**
     * Rollback primitive: open the standalone capture bar regardless of the
     * hosting flag. No UI entry calls this while PANELS_IN_MENU is on; it
     * keeps the window path reachable for the flag and for harnesses.
     */
    openTaskCaptureStandalone: () => {
      if (isQuitting || !win || win.isDestroyed()) return false;
      return openStandaloneTaskCapture();
    },
    /** Get current pet size string (e.g. 'P:10') */
    getSize: () => currentSize,
    /** Set pet size (e.g. 'P:5', 'P:8', 'P:10', 'P:15') */
    setSize: (sizeKey) => _menu.resizeWindow(sizeKey),
    /** Check if bubbles follow pet */
    getBubbleFollow: () => bubbleFollowPet,
    /** Check if the user hid bubbles in the pet's own settings */
    getBubblesHidden: () => hideBubbles,
    /** Set whether bubbles are suppressed (AIPA settings panel path) */
    setBubblesHidden: (v) => {
      _settingsController.applyUpdate("hideBubbles", !!v);
    },
    /** Set the pet UI language ("en" | "zh" | "ko") */
    setLanguage: (lang) => {
      _settingsController.applyUpdate("lang", lang);
    },
    /**
     * AIPA's theme id ("light" | "vscode" | "system"). Stored raw; the ring
     * resolves it against the OS on each open (see resolvePetMenuMode).
     */
    setAppTheme: (themeId) => {
      appTheme = typeof themeId === "string" ? themeId : "";
    },
    /**
     * Skin for the permission bubble ("sao" | "clawd"). Applies to the next
     * bubble that opens: an open request was laid out in the old skin and
     * re-skinning it mid-decision would move the Allow button under the
     * pointer, which is exactly the wrong moment for that.
     */
    setBubbleTheme: (theme) => require("./bubble-theme").setBubbleTheme(theme),
    /** Set whether bubbles follow pet */
    setBubbleFollow: (v) => {
      bubbleFollowPet = v;
      _settingsController.applyUpdate("bubbleFollowPet", v);
    },
    /** Check if sound effects are muted */
    getSoundMuted: () => soundMuted,
    /** Set sound effects muted */
    setSoundMuted: (v) => {
      soundMuted = v;
      _settingsController.applyUpdate("soundMuted", v);
    },
    /** Open clawd settings window */
    openSettings: () => openSettingsWindow(),
    /** Reset pet position to screen bottom right */
    resetPosition: () => {
      if (!win || win.isDestroyed()) return;
      const workArea = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
      const size = getCurrentPixelSize();
      const x = workArea.x + workArea.width - size.width - 20;
      const y = workArea.y + workArea.height - size.height - 20;
      win.setBounds({ x, y, width: size.width, height: size.height });
      syncHitWin();
      if (bubbleFollowPet) repositionFloatingBubbles();
      flushRuntimeStateToPrefs();
    },
  };
};

function autoInstallTerminalFocusExtension() {
  try {
    const os = require("os");
    const home = os.homedir();
    const extSrc = path.join(__dirname, "..", "extensions", "vscode");
    const EXT_ID = "clawd.clawd-terminal-focus";
    const EXT_VERSION = "0.1.0";
    const EXT_DIR_NAME = `${EXT_ID}-${EXT_VERSION}`;
    const filesToCopy = ["package.json", "extension.js"];

    for (const extRoot of [path.join(home, ".vscode", "extensions"), path.join(home, ".cursor", "extensions")]) {
      if (!fs.existsSync(extRoot)) continue;
      const dest = path.join(extRoot, EXT_DIR_NAME);
      if (fs.existsSync(path.join(dest, "package.json"))) continue;
      fs.mkdirSync(dest, { recursive: true });
      for (const file of filesToCopy) {
        fs.copyFileSync(path.join(extSrc, file), path.join(dest, file));
      }
    }
  } catch (err) {
    console.warn("Clawd: terminal-focus extension auto-install failed:", err.message);
  }
}

// Pure helper exposed for the theme-mapping harness; the factory itself is
// still the single export AIPA calls.
module.exports.resolvePetMenuMode = resolvePetMenuMode;
