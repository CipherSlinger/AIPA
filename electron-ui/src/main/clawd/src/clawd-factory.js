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

const { app, BrowserWindow, screen, Menu, ipcMain, globalShortcut, nativeTheme, dialog, shell, powerSaveBlocker } = require("electron");
const path = require("path");
const fs = require("fs");
const { applyStationaryCollectionBehavior } = require("./mac-window");
const hitGeometry = require("./hit-geometry");
const animationCycle = require("./animation-cycle");
const { findNearestWorkArea, computeLooseClamp, SYNTHETIC_WORK_AREA } = require("./work-area");
const { getLaunchSizingWorkArea, getLaunchPixelSize, getProportionalPixelSize } = require("./size-utils");
const { createRendererConfigChannel } = require("./renderer-config-channel");
const { PANELS_IN_MENU } = require("./panels-in-menu");
// Movement/decoration engines shared with the standalone pet's main.js. They
// are context-driven and carry no Electron state of their own.
const initRoam = require("./roam");
const initGravity = require("./gravity");
const { createIdleActivityController } = require("./idle-activity");
const { createTestReactionHandler } = require("./test-reaction");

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
// A reduced tick owned by this file (cursor polling / eye tracking / idle
// sleeper). It is the same module the standalone pet uses but does not drive
// roam or idle activities; see `tickMovement` below.
const initTick = require("./tick");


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
const { getBubblePolicy, isAllBubblesHidden } = require("./bubble-policy");
const { isSessionInProgress } = require("./state-session-snapshot");
const { resolveIdleVisualChoice } = require("./idle-visual");
const createCodexPetMain = require("./codex-pet-main");
const { setClaudeCollectionWithConsent } = require("./claude-statusline-consent");
const loginItemHelpers = require("./login-item");
const { createTranslator } = require("./i18n");

// In embedded mode, use AIPA's userData path for clawd prefs
const PREFS_PATH = path.join(app.getPath("userData"), "clawd-prefs.json");
const _initialPrefsLoad = prefsModule.load(PREFS_PATH);

// Codex cold-launch gate. The retained official Codex hook reads this durable
// file while Clawd is offline, so a toggle must publish a fail-closed value
// first and the effective value only after prefs persistence succeeds. The
// startup-authority inputs mirror the standalone pet's main.js: a locked,
// recovered or backup-failed prefs load must not be able to open the gate for
// the rest of this process.
const { createCodexAutoStartGateEvaluator } = require("./agent-gate");
const { effectiveClaudeConfigDirs, claudeConfigDirKey } = require("../hooks/claude-config-dirs");
const _codexAutoStartAuthorityLost = (
  _initialPrefsLoad.locked === true
  || _initialPrefsLoad.recovered === true
  || _initialPrefsLoad.recoveryBackupFailed === true
  || _initialPrefsLoad.codexAutoStartAuthoritative === false
);
const _evaluateCodexAutoStartGate = createCodexAutoStartGateEvaluator({
  authorityLost: _codexAutoStartAuthorityLost,
});
function _persistCodexAutoStartGate(enabled) {
  return require("../hooks/server-config").writeCodexAutoStartGate(enabled === true);
}
function _syncCodexAutoStartGate(snapshot, source) {
  if (_persistCodexAutoStartGate(_evaluateCodexAutoStartGate(snapshot))) return true;
  console.warn(`Clawd: failed to sync Codex auto-start gate (${source})`);
  return false;
}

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

// Per-action shortcut registration failures (settings-actions-shortcuts.js
// reads them through injectedDeps; the Settings page renders a warning badge).
const _shortcutFailures = new Map();
// Whether the running process was started with hardware acceleration off —
// the startup snapshot in _initialPrefsLoad is the only reliable source. The
// disabled-at-startup check lives in AIPA's main entry too (it must run before
// app.whenReady); this copy lets Settings show "restart pending" honestly.
const _hardwareAccelerationDisabledAtStartup = isWin
  && !!_initialPrefsLoad.snapshot
  && _initialPrefsLoad.snapshot.disableHardwareAcceleration === true;
let _restartScheduled = false;
function restartAppNow() {
  if (_restartScheduled) return;
  _restartScheduled = true;
  // setImmediate so the IPC reply lands before the app starts quitting.
  setImmediate(() => {
    isQuitting = true;
    try { app.relaunch(); } catch (err) { console.warn("Clawd: relaunch failed:", err && err.message); }
    app.quit();
  });
}

const _settingsController = createSettingsController({
  prefsPath: PREFS_PATH,
  loadResult: _initialPrefsLoad,
  injectedDeps: {
    installAutoStart: _installAutoStartHook,
    uninstallAutoStart: _uninstallAutoStartHook,
    syncClaudeHooksNow: () => _server.syncClawdHooks(),
    // Agent integration lifecycle. These close over `_server`, which is
    // created later in this file, exactly like `syncClaudeHooksNow` above:
    // every dep here is only called from a settings action, long after the
    // server object exists.
    syncIntegrationForAgent: (id, options) => _server.syncIntegrationForAgent(id, options),
    repairIntegrationForAgent: (id, options) => _server.repairIntegrationForAgent(id, options),
    uninstallIntegrationForAgent: (id) => _server.uninstallIntegrationForAgent(id),
    stopIntegrationForAgent: (id) => _server.stopIntegrationForAgent(id),
    uninstallClaudeHooksNow: _uninstallClaudeHooksNow,
    installClaudeConfigDir: (dir) => _server.installClaudeConfigDir(dir),
    uninstallClaudeConfigDir: (dir) => _server.uninstallClaudeConfigDir(dir),
    setClaudeQuotaCollectionEnabled: (enabled) => setClaudeCollectionWithConsent(enabled, {
      setEnabled: (options) => _server.setClaudeQuotaCollectionEnabled({
        ...options, source: "settings-quota-collection",
      }),
      confirm: async () => {
        const t = createTranslator(() => lang);
        const parent = (settingsWindow && !settingsWindow.isDestroyed() && settingsWindow)
          || (win && !win.isDestroyed() ? win : null);
        const options = {
          type: "question", noLink: true, defaultId: 1, cancelId: 1,
          buttons: [t("confirm"), t("cancel")],
          message: t("claudeStatuslineCoexistTitle"),
          detail: t("claudeStatuslineCoexistDetail"),
        };
        const { response } = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options);
        return response === 0;
      },
    }),
    startClaudeSettingsWatcher: () => _server.startClaudeSettingsWatcher(),
    stopClaudeSettingsWatcher: () => _server.stopClaudeSettingsWatcher(),
    setOpenAtLogin: _writeSystemOpenAtLogin,
    startMonitorForAgent: _deferredStartMonitorForAgent,
    stopMonitorForAgent: _deferredStopMonitorForAgent,
    writeCodexAutoStartGate: _persistCodexAutoStartGate,
    // WSL pairing. Deferred requires keep wsl-deploy (and its child_process
    // use of wsl.exe) out of the host's startup path.
    deployHooksToWsl: async (distro, agentId) => {
      const { deployToWsl } = require("./wsl-deploy");
      return deployToWsl(distro, { agentId, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath,
        localServerPort: _server.getRuntimeStatus().port });
    },
    removeHooksFromWsl: async (distro, agentId) => {
      const { removeFromWsl } = require("./wsl-deploy");
      return removeFromWsl(distro, { agentId, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath });
    },
    clearSessionsByAgent: _deferredClearSessionsByAgent,
    dismissPermissionsByAgent: _deferredDismissPermissionsByAgent,
    activateTheme: (id, variantId, overrideMap) => _deferredActivateTheme(id, variantId, overrideMap),
    getThemeInfo: (id) => _deferredGetThemeInfo(id),
    removeThemeDir: (id) => _deferredRemoveThemeDir(id),
    // Text scale: per-display key of the Settings window, and the "apply now"
    // fallback for a commit while no preview is active.
    resolveTextScaleDisplayKey: () => getSettingsDisplayKey(),
    // Default idle visual picker (#509) validates against the live theme.
    getActiveTheme: () => activeTheme,
    // Shortcuts: persistent bindings are owned by AIPA's process-level
    // globalShortcut; handlers mirror the standalone pet's set.
    globalShortcut,
    shortcutHandlers: {
      togglePet: () => togglePetVisibility(),
      quickSelectSession: () => openQuickSelectSurface(),
    },
    getShortcutFailure: (actionId) => (_shortcutFailures.get(actionId) || null),
    clearShortcutFailure: (actionId) => { _shortcutFailures.delete(actionId); },
    // Restart the whole app (the #1183 GPU switch's Restart button).
    restartClawd: () => restartAppNow(),
  },
});

// Post-commit Codex gate sync, mirroring main.js: publish the effective value
// only after the prefs commit that changed `agents` or `autoStartWithCodex`.
_settingsController.subscribeKey("agents", (_agents, snapshot) => {
  if (_settingsController.isLocked()) return;
  _syncCodexAutoStartGate(snapshot, "settings");
});
_settingsController.subscribeKey("autoStartWithCodex", (_enabled, snapshot) => {
  if (_settingsController.isLocked()) return;
  _syncCodexAutoStartGate(snapshot, "settings");
});

// Claude config folders: a change to the effective dir list must start or stop
// the settings watcher for the affected folder, or sessions written there never
// reach the pet. Mirrors main.js: keyed on the effective dirs, skipped while
// prefs are locked, and the baseline advances only after the sync call.
function _claudeConfigDirWatcherKey(agents) {
  const entries = agents && agents["claude-code"] && agents["claude-code"].configDirs;
  const dirs = effectiveClaudeConfigDirs(entries).map(({ dir }) => claudeConfigDirKey(dir));
  return JSON.stringify(dirs.sort());
}
let _lastClaudeConfigDirWatcherKey = _claudeConfigDirWatcherKey(_settingsController.get("agents"));
_settingsController.subscribeKey("agents", (agents) => {
  if (_settingsController.isLocked()) return;
  const key = _claudeConfigDirWatcherKey(agents);
  if (key === _lastClaudeConfigDirWatcherKey) return;
  _server.syncClaudeConfigDirWatchers();
  _lastClaudeConfigDirWatcherKey = key;
});

let lang = _settingsController.get("lang");

// ── Behaviour preferences (the old Pet tab) ──
// The settings controller is the single writer; these mirrors follow its
// broadcasts so a switch written from AIPA's Settings panel (or the pet's own
// window) reaches the live pet. Updated in wireSettingsSubscribers below.
let allowEdgePinningCached = _settingsController.get("allowEdgePinning") === true;
let disableMiniModeCached = _settingsController.get("disableMiniMode") === true;
let keepSizeAcrossDisplaysCached = _settingsController.get("keepSizeAcrossDisplays") === true;
let gravityEnabledCached = _settingsController.get("gravity") === true;
let freeRoamEnabledCached = _settingsController.get("freeRoam") === true;
let idleActivitiesEnabledCached = _settingsController.get("idleActivities") === true;
let idleActivityFrequencyCached = _settingsController.get("idleActivityFrequency") || "medium";
let eyeTrackingEnabledCached = _settingsController.get("eyeTrackingEnabled") !== false;
let fullscreenAutoHideCached = _settingsController.get("fullscreenAutoHide") === true;
let testReactionsEnabledCached = _settingsController.get("testReactionsEnabled") === true;
// macOS cannot leave the private Space once delegated into it, so there the
// stored launch value stays the applied one; everywhere else this follows the
// switch live (and the topmost watchdog reads it).
let petAlwaysOnTopCached = !isMac && _settingsController.get("petAlwaysOnTop") !== false;
// Captured at boot so Settings can show Mac's "restart pending" note (macOS
// cannot leave the private Space it delegated into this launch).
const petAlwaysOnTopAtStartup = _settingsController.get("petAlwaysOnTop") !== false;
let lowPowerIdlePaused = false;
let keepAwakeWhileWorkingCached = _settingsController.get("keepAwakeWhileWorking") === true;
let powerSaveBlockerId = null;
let bubbleFollowPreference = _settingsController.get("bubbleFollowPreference") || "auto";
let bubbleFixedCorner = _settingsController.get("bubbleFixedCorner") || "bottom-right";
let soundVolume = _settingsController.get("soundVolume");
if (typeof soundVolume !== "number" || !Number.isFinite(soundVolume)) soundVolume = 1;
// The Codex-Pet manager shares AIPA's userData and theme directory. Created
// lazily after the theme loader is initialised (it needs themeLoader).
let codexPetMain = null;
function getRuntimeBubblePolicy(kind) {
  return getBubblePolicy(_settingsController.getSnapshot(), kind);
}
function getAllBubblesHidden() {
  return isAllBubblesHidden(_settingsController.getSnapshot());
}
function getSettingsDisplayKey() {
  try {
    const bounds = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow.getBounds() : null;
    const display = bounds ? screen.getDisplayMatching(bounds) : null;
    if (display && display.id != null) return String(display.id);
  } catch { /* fall through */ }
  try {
    if (win && !win.isDestroyed()) {
      const b = win.getBounds();
      const display = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
      if (display && display.id != null) return String(display.id);
    }
    if (typeof screen.getPrimaryDisplay === "function") {
      const display = screen.getPrimaryDisplay();
      if (display && display.id != null) return String(display.id);
    }
  } catch { /* no screen */ }
  return null;
}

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
  // "Keep size across displays" (size-utils.js) freezes the pet at the pixel
  // size it was picked at and remembers the display it was realized on. This
  // flush is the only writer of those fields in this factory, so they ride
  // along whenever the toggle is on.
  const keepSnapshot = keepSizeAcrossDisplaysCached && isProportionalMode()
    ? {
        savedPixelWidth: bounds.width,
        savedPixelHeight: bounds.height,
        savedPixelWorkArea: (() => {
          const wa = getNearestWorkArea(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          return wa ? { width: wa.width, height: wa.height } : null;
        })(),
      }
    : {};
  _settingsController.applyBulk({
    x: bounds.x,
    y: bounds.y,
    positionSaved: true,
    size: currentSize,
    miniMode: _mini.getMiniMode(),
    miniEdge: _mini.getMiniEdge(),
    preMiniX: _mini.getPreMiniX(),
    preMiniY: _mini.getPreMiniY(),
    ...keepSnapshot,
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

// Codex Pet theme sync (user themes under userData/themes generated from
// ~/.codex/pets packages). Runs before the active theme loads so an imported
// pet exists when Settings lists themes or the user selects it.
let _requestedThemeId = _settingsController.get("theme") || "clawd";
const _initialVariantMap = _settingsController.get("themeVariant") || {};
let _requestedVariantId = _initialVariantMap[_requestedThemeId] || "default";
const _initialThemeOverrides = _settingsController.get("themeOverrides") || {};
let _requestedThemeOverrides = _initialThemeOverrides[_requestedThemeId] || null;
let activeTheme = null;
// synced below once codexPetMain is constructed (it needs themeLoader).
function syncCodexPetsAtStartup() {
  if (!codexPetMain) return;
  try {
    const summary = codexPetMain.syncThemes(_requestedThemeId);
    if (codexPetMain.summaryHasActiveOrphan && codexPetMain.summaryHasActiveOrphan(summary, _requestedThemeId)) {
      // The active theme was a managed Codex Pet whose package disappeared;
      // fall back to the built-in default and remember that in prefs.
      const nextVariantMap = { ...(_settingsController.get("themeVariant") || {}) };
      const nextOverrides = { ...(_settingsController.get("themeOverrides") || {}) };
      delete nextVariantMap[_requestedThemeId];
      delete nextOverrides[_requestedThemeId];
      _requestedThemeId = "clawd";
      _requestedVariantId = nextVariantMap[_requestedThemeId] || "default";
      _requestedThemeOverrides = nextOverrides[_requestedThemeId] || null;
      const result = _settingsController.hydrate({
        theme: _requestedThemeId,
        themeVariant: nextVariantMap,
        themeOverrides: nextOverrides,
      });
      if (result && result.status === "error") {
        console.warn("Clawd: Codex Pet fallback hydrate failed:", result.message);
      }
      codexPetMain.syncThemes(_requestedThemeId);
    }
  } catch (err) {
    console.warn("Clawd: Codex Pet startup sync failed:", err && err.message);
  }
}

codexPetMain = createCodexPetMain({
  app,
  BrowserWindow,
  dialog,
  shell,
  fs,
  path,
  themeLoader,
  settingsController: _settingsController,
  getActiveTheme: () => activeTheme,
  getLang: () => lang,
  getMainWindow: () => win,
  getSettingsWindow: () => settingsWindow,
  reloadActiveTheme: () => {
    if (!win || win.isDestroyed()) {
      if (activeTheme) {
        const overrides = _settingsController.get("themeOverrides") || {};
        const next = themeLoader.loadTheme(activeTheme._id, {
          strict: true,
          variant: activeTheme._variantId || "default",
          overrides: overrides[activeTheme._id] || null,
        });
        next._overrideSignature = JSON.stringify(overrides[activeTheme._id] || {});
        activeTheme = next;
        _activeThemeContextCache = null;
      }
      return;
    }
    try {
      activateTheme(activeTheme ? activeTheme._id : "clawd", null, undefined, true);
    } catch (err) {
      console.warn("Clawd: reloadActiveTheme failed:", err && err.message);
    }
  },
  rebuildAllMenus: () => { try { rebuildAllMenus(); } catch { /* best-effort */ } },
});
// The pet-menu / brief / capture shortcut registrars are invoked from the
// integration factory below (they need the toggle and the state handlers).

syncCodexPetsAtStartup();

activeTheme = themeLoader.loadTheme(_requestedThemeId, {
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

// #509: the user-selected resting idle visual for the active theme, or null
// for the theme default. Read live so a picker change or theme switch is
// immediately reflected by state.js / tick.js and the renderer theme config.
function getIdleVisualChoice() {
  return resolveIdleVisualChoice(activeTheme, _settingsController.get("idleVisual"));
}

// The renderer theme config with pre-IPC choices stamped on: the first frame
// already rests on the chosen idle visual (same contract as standalone
// buildRendererThemeConfig), and a reload picks it up from the sync IPC.
function buildRendererThemeConfig() {
  const cfg = themeLoader.getRendererConfig();
  if (cfg) cfg.idleDefaultVisual = getIdleVisualChoice();
  return cfg;
}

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

// Keep-size remembers the realized pixel size. These two helpers are the
// factory's single source for "how big is the pet right now, on this display".
let keepSizeFrozen = null;

function getEffectiveCurrentPixelSize(overrideWa) {
  if (keepSizeAcrossDisplaysCached && isProportionalMode() && keepSizeFrozen) {
    return keepSizeFrozen;
  }
  return getCurrentPixelSize(overrideWa);
}

function resetKeepSizeFrozen() {
  keepSizeFrozen = null;
}

// Re-seed the frozen size after the toggle or the size key changed. Called
// only from the settings subscriber, so the window is normally up.
function seedKeepSizeFrozen() {
  if (!keepSizeAcrossDisplaysCached || !isProportionalMode()) {
    resetKeepSizeFrozen();
    return;
  }
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  keepSizeFrozen = { width: bounds.width, height: bounds.height };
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
// Bubble placement always follows the pet in embedded AIPA; the old toggle
// was removed from Settings, so a stale saved preference cannot pin bubbles.
let bubbleFollowPet = true;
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
  // The toggle chord is now user-configurable (settings: shortcuts.togglePet);
  // registerPersistentShortcuts owns it. Keep this as the fallback that claims
  // the old default only when the Settings shortcut storage is missing.
  if (_settingsController.get("shortcuts") == null) {
    try {
      globalShortcut.register(DEFAULT_TOGGLE_SHORTCUT, togglePetVisibility);
    } catch (err) {
      console.warn("Clawd: failed to register global shortcut:", err.message);
    }
  }
}

function unregisterToggleShortcut() {
  try {
    globalShortcut.unregister(DEFAULT_TOGGLE_SHORTCUT);
  } catch {}
}

// Persistent shortcuts (Toggle pet / Quick select session): validated prefs
// drive the OS registration, same contract as standalone shortcut-runtime.js.
function registerPersistentShortcuts() {
  const shortcuts = _settingsController.get("shortcuts") || {};
  const persistentHandlers = {
    togglePet: () => togglePetVisibility(),
    quickSelectSession: () => openQuickSelectSurface(),
  };
  let supported = null;
  try {
    const { SHORTCUT_ACTIONS, SHORTCUT_ACTION_IDS, isShortcutActionSupported } = require("./shortcut-actions");
    supported = (actionId) => isShortcutActionSupported(actionId, process.platform);
    void SHORTCUT_ACTIONS; void SHORTCUT_ACTION_IDS;
  } catch { /* treat all as supported */ }
  for (const [actionId, handler] of Object.entries(persistentHandlers)) {
    if (supported && !supported(actionId)) continue;
    const accelerator = shortcuts[actionId];
    // Release the previous chord (even when it is now null) so a Clear or a
    // re-record never leaves the old registration live.
    try {
      const previous = _registeredShortcutChords.get(actionId);
      if (previous && previous !== accelerator && globalShortcut.isRegistered(previous)) {
        globalShortcut.unregister(previous);
      }
    } catch { /* not registered */ }
    if (!accelerator) {
      _registeredShortcutChords.delete(actionId);
      _shortcutFailures.delete(actionId);
      continue;
    }
    // A Settings command already registered the new chord with this same
    // handler before committing; re-registering would report a false conflict.
    let ok = false;
    try {
      ok = globalShortcut.isRegistered(accelerator)
        ? true
        : !!globalShortcut.register(accelerator, handler);
    } catch { ok = false; }
    if (ok) {
      _registeredShortcutChords.set(actionId, accelerator);
      _shortcutFailures.delete(actionId);
    } else {
      _shortcutFailures.set(actionId, "system conflict");
      console.warn(`Clawd: failed to register shortcut ${actionId}: ${accelerator}`);
    }
  }
}
const _registeredShortcutChords = new Map();

// Quick-select session: the nearest AIPA surface is the pet's conversation
// history (the standalone dashboard quick host is not mounted here).
function openQuickSelectSurface() {
  closePetMenu();
  closePetChooser();
  try {
    return openPetSurface("history", undefined) === true;
  } catch (err) {
    console.warn("Clawd: quick select could not open the history surface:", err && err.message);
    return false;
  }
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

/**
 * Open the ASK bar with a screenshot already attached. Main's screen-ask module
 * captures the frame and calls this; the factory owns the pet anchor, the ring
 * cleanup and the module lifetime, exactly as the shortcut path does. The
 * attachment is an in-memory `{ dataUrl, mime, width, height, bytes }`.
 */
function openQuickAskWithAttachment(attachment) {
  if (isQuitting || !win || win.isDestroyed()) return false;
  if (!attachment || typeof attachment !== "object" || typeof attachment.dataUrl !== "string") {
    return false;
  }
  // The ring and the bar both own the keyboard while up; a screenshot ask
  // means "ask", so the ring gives way just like the plain chord.
  closePetMenu();
  closePetChooser();
  try {
    return getQuickCommand().open({ attachment }) === true;
  } catch (err) {
    console.warn("Clawd: screenshot ask could not open:", err && err.message);
    return false;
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
  // The renderer's low-power flag lives in the page, so push it on every load
  // (fresh window, reload after theme switch, crash recovery).
  sendToRenderer("low-power-idle-mode-change", _settingsController.get("lowPowerIdleMode") === true);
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
  // The renderer reads { url, volume } (renderer.js onPlaySound); a bare URL
  // string defaulted to volume 1, which ignored the Settings volume slider.
  sendToRenderer("play-sound", { url, volume: soundVolume });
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
    // The page sizes the hit area and the marks from this pad. A scale change
    // resizes the sprite without reloading the page, so the new pad has to be
    // pushed or the marks keep the old geometry.
    if (pad !== _lastHitPad) sendToHitWin("hit-state-sync", { lampPad: pad });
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
  get bubbleFollowPreference() { return bubbleFollowPreference; },
  get bubbleFixedCorner() { return bubbleFixedCorner; },
  get permDebugLog() { return permDebugLog; },
  get doNotDisturb() { return doNotDisturb; },
  get hideBubbles() { return getAllBubblesHidden(); },
  get petHidden() { return petHidden; },
  getBubblePolicy: getRuntimeBubblePolicy,
  getShortcutSetting: (actionId) => {
    const shortcuts = _settingsController.get("shortcuts") || {};
    return shortcuts[actionId] ?? null;
  },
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
  get bubbleFollowPreference() { return bubbleFollowPreference; },
  get bubbleFixedCorner() { return bubbleFixedCorner; },
  get petHidden() { return petHidden; },
  getPendingPermissions: () => pendingPermissions,
  getNearestWorkArea,
  getHitRectScreen,
  guardAlwaysOnTop,
  reapplyMacVisibility,
  getPetWindowBounds: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getBubblePolicy: getRuntimeBubblePolicy,
  // update-bubble.js calls this with (followPet, petBounds) like the legacy
  // main.js context; resolve the nearest display around the pet window, not
  // around the boolean cast to a bounds object.
  getBubbleWorkArea: (_followPet, petBounds) => {
    const b = petBounds && typeof petBounds.x === "number"
      ? petBounds
      : (win && !win.isDestroyed() ? win.getBounds() : null);
    const x = b ? b.x + (b.width || 0) / 2 : 0;
    const y = b ? b.y + (b.height || 0) / 2 : 0;
    return getNearestWorkArea(x, y);
  },
  getUpdateBubbleAnchorRect: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getTextScale: () => 1,
  // The card's Copy action writes through this. null disables Copy with a
  // "clipboard unavailable" error; the factory has Electron's clipboard, so it
  // says so rather than letting the action fail for no reason.
  get clipboard() {
    try { return require("electron").clipboard; } catch { return null; }
  },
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
  get bubbleFollowPreference() { return bubbleFollowPreference; },
  get bubbleFixedCorner() { return bubbleFixedCorner; },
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
  // AIPA's attention/notice cards are actionable (approval queue, notices)
  // and gate themselves through AIPA's attention flow; the standalone
  // update-bubble policy's auto-close must never dismiss them, so this
  // instance reports "always on, never auto-closed".
  getBubblePolicy: () => ({ enabled: true, autoCloseMs: 0 }),
  // update-bubble.js calls this with (followPet, petBounds) like the legacy
  // main.js context; resolve the nearest display around the pet window, not
  // around the boolean cast to a bounds object.
  getBubbleWorkArea: (_followPet, petBounds) => {
    const b = petBounds && typeof petBounds.x === "number"
      ? petBounds
      : (win && !win.isDestroyed() ? win.getBounds() : null);
    const x = b ? b.x + (b.width || 0) / 2 : 0;
    const y = b ? b.y + (b.height || 0) / 2 : 0;
    return getNearestWorkArea(x, y);
  },
  getUpdateBubbleAnchorRect: () => (win && !win.isDestroyed() ? win.getBounds() : null),
  getTextScale: () => 1,
  get clipboard() {
    try { return require("electron").clipboard; } catch { return null; }
  },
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
  // Deliberately NOT the quick-command or task-capture windows: they are
  // page-level instruments, not pet parts. Re-applying topmost here would
  // glue them over another application on macOS after a Space/dock refresh.
}

// ── State machine ──
const _stateCtx = {
  get eyePauseUntil() { return eyePauseUntil; },
  set eyePauseUntil(v) { eyePauseUntil = v; },
  // #509: the resting idle visual the user picked in Settings → Theme. Read
  // live per apply so a pref change (or theme switch) is never stale.
  getIdleVisualChoice: () => getIdleVisualChoice(),
  onSessionsChanged: () => reconcileKeepAwake(),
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
  // A decorative idle beat keeps the logical state at "idle"; the walk visual
  // must not overwrite it (state.js checks this before applying "roam").
  isIdleActivityPlaying: () => !!(_moveRuntime.idleActivity
    && _moveRuntime.idleActivity.isAnimating()),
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

// ── Keep awake while working ──
// Blocks OS sleep while an agent session is in progress, mirroring standalone
// main.js's powerSaveBlocker reconciliation. Called from the state ctx after
// every applyState and from the pref subscriber.
function anySessionInProgress() {
  if (typeof _state.hasActiveCodexSubagents === "function" && _state.hasActiveCodexSubagents()) return true;
  if (typeof _state.hasActiveQoderSubagents === "function" && _state.hasActiveQoderSubagents()) return true;
  for (const [, s] of sessions) {
    if (isSessionInProgress(s)) return true;
  }
  return false;
}
function reconcileKeepAwake() {
  try {
    if (!powerSaveBlocker || typeof powerSaveBlocker.start !== "function") return;
    const shouldBlock = keepAwakeWhileWorkingCached && anySessionInProgress();
    const active = powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId);
    if (shouldBlock && !active) {
      powerSaveBlockerId = powerSaveBlocker.start("prevent-app-suspension");
    } else if (!shouldBlock && active) {
      powerSaveBlocker.stop(powerSaveBlockerId);
      powerSaveBlockerId = null;
    }
  } catch (err) {
    console.warn("Clawd: reconcileKeepAwake failed:", err && err.message);
  }
}
function releaseKeepAwake() {
  try {
    if (powerSaveBlockerId !== null && powerSaveBlocker && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
      powerSaveBlocker.stop(powerSaveBlockerId);
    }
  } catch { /* gone */ }
  powerSaveBlockerId = null;
}

function getHitRectScreen(bounds) {
  const state = _state.getCurrentState();
  const file = _state.getCurrentSvg() || (activeTheme && activeTheme.states && activeTheme.states.idle[0]);
  const miniMode = _mini.getMiniMode();
  const miniEdge = miniMode ? _mini.getMiniEdge() : null;
  const verticalDock = miniEdge === "top" || miniEdge === "bottom";
  const hit = hitGeometry.getHitRectScreen(
    activeTheme,
    bounds,
    state,
    file,
    _state.getCurrentHitBox(),
    {
      // Peek slides the window along the edge normal, so pad that axis with
      // the peek offset and keep only a light pad on the other one.
      padX: miniMode ? (verticalDock ? 8 : _mini.PEEK_OFFSET) : 0,
      padY: miniMode ? (verticalDock ? _mini.PEEK_OFFSET : 8) : 0,
    }
  );
  if (hit) {
    // Non-native themes dock with CSS poses (styles.css .dock-*): every edge
    // moves the sprite away from the un-posed layout, so move the hit rect by
    // the same rest-pose offsets or hover-peek misses the visible half.
    const nativeMini = !!(activeTheme && activeTheme.miniMode && activeTheme.miniMode.supported);
    if (miniMode && !nativeMini) {
      if (miniEdge === "bottom") {
        // Rest pose lifts the sprite 28% of the window height.
        const shift = Math.round(bounds.height * 0.28);
        hit.top -= shift;
        hit.bottom -= shift;
      } else if (miniEdge === "top") {
        // Rest pose (172deg about 66%, translate -7%) tucks the body above the
        // top edge; the hit rect follows it upward.
        const shift = Math.round(bounds.height * 0.07);
        hit.top -= shift;
        hit.bottom -= shift;
      } else if (miniEdge === "left" || miniEdge === "right") {
        // Neck-bend side peek (renderer.js `.clawd-dock-pet` canvas): the
        // standing body sits upright behind the frame and the head arcs at
        // the neck ~26-38deg into the room around the visible neck
        // centreline with one grip paw composited on the edge. The rest pose
        // sits deeper in the room (dx ~-10% of the sprite box, full-width
        // canvas), so the visible silhouette spans the full visible strip
        // x 0-51.4% and roughly y 27-97% of the window (ears/antennae/bulb/
        // tail reach the room side and above the upright head box, chest/
        // legs/feet stand down to the bottom edge). Shift the rect inward by
        // 15% of the window width and lift its top by 8% of the window height
        // so hover-peek covers the whole silhouette; the left dock mirror
        // flips the inward X to the opposite sign. Bottom stays unshifted:
        // the feet fill the base rect's bottom edge.
        const shiftX = Math.round(bounds.width * 0.15) * (miniEdge === "left" ? 1 : -1);
        hit.left += shiftX;
        hit.right += shiftX;
        hit.top -= Math.round(bounds.height * 0.08);
      }
    }
    return hit;
  }
  return { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height };
}

// ── Main tick ──
const _tickCtx = {
  // Shared with the state module: a sweep sets it, the tick reads it to pause
  // eye tracking. It lives on the contexts so both modules agree on one value.
  get eyePauseUntil() { return eyePauseUntil; },
  set eyePauseUntil(v) { eyePauseUntil = v; },
  get lowPowerIdleMode() { return _settingsController.get("lowPowerIdleMode") === true; },
  get lowPowerIdlePaused() { return lowPowerIdlePaused; },
  // #509: tick's resting idle visual helper (idleRestSvg in tick.js).
  getIdleVisualChoice: () => getIdleVisualChoice(),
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
  get eyeTrackingEnabled() { return eyeTrackingEnabledCached; },
  get startupRecoveryActive() { return _state.getStartupRecoveryActive(); },
  // Free roam and idle activities schedule themselves off this loop. The
  // engines are constructed after `_mini`, so the hook reads them lazily.
  onTick: () => {
    if (_moveRuntime.roam) _moveRuntime.roam.tick();
    if (_moveRuntime.idleActivity) _moveRuntime.idleActivity.tick();
  },
  sendToRenderer,
  sendToHitWin,
  setState,
  applyState,
  miniPeekIn: () => miniPeekIn(),
  miniPeekOut: () => miniPeekOut(),
  getObjRect,
  getHitRectScreen,
};
const _tick = initTick(_tickCtx);
const { startMainTick, resetIdleTimer } = _tick;

// Filled by `wireMovementRuntimes()` once `_mini` and the theme are ready.
const _moveRuntime = { roam: null, gravity: null, idleActivity: null };

// ── Terminal focus ──
const _allowSetForeground = _win32ffi ? _win32ffi.AllowSetForegroundWindow : null;
const _focus = require("./focus")({ _allowSetForeground });
const { initFocusHelper, killFocusHelper, focusTerminalWindow, clearMacFocusCooldownTimer } = _focus;

// ── HTTP server ──
const _serverCtx = {
  get manageClaudeHooksAutomatically() { return manageClaudeHooksAutomatically; },
  get autoStartWithClaude() { return autoStartWithClaude; },
  get doNotDisturb() { return doNotDisturb; },
  get hideBubbles() { return getAllBubblesHidden(); },
  getBubblePolicy: getRuntimeBubblePolicy,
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
  // Decorative test-result reactions ride the same validated state POST; the
  // handler above owns the opt-in and visibility gate.
  handleTestResult: (result, context) => handleTestResult(result, context),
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
    if (!petAlwaysOnTopCached) return;
    win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (hitWin && !hitWin.isDestroyed()) hitWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    forceEyeResend = true;
  }, 1000);
}

// Keep a PET-ATTACHED window in the topmost band (the pet, its hit window, a
// permission bubble, the pet menu/chooser, a bubble). Never call this for a
// page/panel window — the handler re-tops on every loss, which is exactly the
// "glued over other applications" behaviour pages must not have.
function guardAlwaysOnTop(w) {
  if (!isWin) return;
  w.on("always-on-top-changed", (_, isOnTop) => {
    if (!isOnTop && w && !w.isDestroyed()) {
      // "Keep the pet on top of other windows" off is the user asking other
      // windows to be able to cover the pet; the guard must not fight it.
      if (w === win && !petAlwaysOnTopCached) return;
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
    // The whole band follows the preference. Bubbles and the menu keep their
    // own levels when the pet itself is allowed to sit below other windows.
    if (win && !win.isDestroyed() && petAlwaysOnTopCached) {
      win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      if (hitWin && !hitWin.isDestroyed()) {
        hitWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      }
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
// A session id a reveal directive may name. Same safe path-segment alphabet
// the session store accepts, bounded so a hand-crafted id cannot bloat the
// payload that crosses into the sandboxed chat page.
const PET_DIRECTIVE_SESSION_ID_MAX = 300;
const PET_DIRECTIVE_SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;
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
  // A tab id names one of the Library shell's tabs; the shell ignores an id it
  // does not know, so the bound only has to keep junk off the payload.
  if (typeof directive.tab === "string") {
    const tab = directive.tab.trim();
    if (tab && tab.length <= 32 && /^[a-z][a-z0-9-]*$/.test(tab)) out.tab = tab;
  }
  // A chat reveal names one conversation to load in place. The id travels to
  // the sandboxed page and later back through pet-chat:history, so it is held
  // to the session store's file-name-safe shape here too.
  if (typeof directive.openSessionId === "string") {
    const sessionId = directive.openSessionId.trim();
    if (sessionId && sessionId.length <= PET_DIRECTIVE_SESSION_ID_MAX &&
      PET_DIRECTIVE_SESSION_ID_RE.test(sessionId)) {
      out.openSessionId = sessionId;
    }
  }
  return Object.keys(out).length ? out : null;
}

function getPetMenuPayload() {
  // The directive belongs to exactly this open. Consume it here so a later
  // open cannot start another fresh conversation by accident.
  const initialDirective = _pendingPetMenuDirective;
  _pendingPetMenuDirective = null;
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
    },
    // The brief's own summon chord. The hosted brief has no window of its own
    // to be told, so the menu's payload carries it for the panel's footer hint.
    briefShortcut: formatPetMenuChord(_taskBriefChord),
    // The same flag that routes the B chord: when false, the menu's BRIEF row
    // closes the menu and opens the standalone brief window, exactly as before.
    hostBrief: PANELS_IN_MENU,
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
    // The 550px Settings surface is retired from the ring: its four pages are
    // the first four tabs of the merged window now, and a hand-off that used
    // to open the surface opens that window on the page it meant.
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
      // The id after the prefix is the Codex thread id, already validated by
      // the session reader before it reached this payload.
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
  "market",
  "org",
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
  // No guardAlwaysOnTop for surfaces: a surface is a page and must not be
  // re-topped. reapplyMacVisibility only touches the pet and its bubbles.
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
  // A plugin page is not guarded: see the pet-surface context above. The
  // pinned-widget path keeps its own topmost calls inside the module.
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
  // The terminal is a page, not a pet part: no topmost guard.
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
  // it, and restoring focus in between would flash the desktop. If the window
  // did not open, the ring stays up so the user still has a menu to choose from.
  if (opened && _petMenu) {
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
/**
 * The quick-command result card's two inline strings. Kept here rather than in
 * i18n.js (which this change must not touch) and localized on the same three
 * languages the pet speaks. Anything else falls back to English, matching the
 * page's own default.
 */
function quickCommandResultLabels(lang) {
  if (lang === "zh") {
    return { done: "完成", copy: "复制", copied: "已复制", thinking: "正在思考…" };
  }
  if (lang === "zh-TW") {
    return { done: "完成", copy: "複製", copied: "已複製", thinking: "正在思考…" };
  }
  if (lang === "ko") return { done: "완료", copy: "복사", copied: "복사됨", thinking: "생각 중…" };
  return { done: "Done", copy: "Copy", copied: "Copied", thinking: "Thinking…" };
}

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
    // Screenshot chip and the "engine cannot read images" result note. The
    // screenshot itself is captured by main's screen-ask module; this bar only
    // renders it and hands the same data URL back on submit.
    attachmentLabel: t("quickCommandAttachmentLabel"),
    attachmentRemove: t("quickCommandAttachmentRemove"),
    attachmentNotice: t("quickCommandAttachmentNotice"),
    attachmentUnsupported: t("quickCommandAttachmentUnsupported"),
    // The result card's close control and its in-flight caption. Inline
    // page strings, like the rest of the quick-command copy; no i18n edit.
    ...quickCommandResultLabels(lang),
  }),
  // No guardAlwaysOnTop / reapplyMacVisibility: the bar is a page-level
  // surface and must not be forced back into the topmost band.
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
 * The chooser's two decisions. NEW TASK opens the dedicated dispatch form —
 * a window that creates the task and starts one turn, instead of a blank
 * conversation — and QUICK ASK is the bar the ASK petal and the Q chord open.
 * A failure falls back to the fresh chat this row used to route to, so the
 * choice is never a dead end; if that also fails it is a no-op with a log.
 */
function handlePetChooserChoice(actionId) {
  if (actionId === "new-task") {
    // task-dispatch.ts is TypeScript-compiled CommonJS; its opener is a named
    // export and is required at call time so the factory stays loadable on its
    // own (the module imports the integration this file sits behind).
    try {
      var dispatch = require("../../task-dispatch");
      if (dispatch && typeof dispatch.openTaskDispatch === "function" &&
          dispatch.openTaskDispatch()) return;
    } catch (err) {
      console.warn("Clawd: pet chooser could not open the dispatch window:", err && err.message);
    }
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
  // Same reason as the quick-command bar: a page-level surface, not a pet part.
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
    // A menu that did not open must not leave its directive waiting for the
    // next, unrelated open.
    if (!opened) _pendingPetMenuDirective = null;
    return opened;
  } catch (err) {
    _pendingPetMenuDirective = null;
    console.warn("Clawd: pet menu could not open:", err && err.message);
    return false;
  }
}

function closePetMenu() {
  if (!_petMenu) return;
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
      // An open surface (Settings, Library, Skills, Organisation, …) read its
      // language once when it mounted. Without this it stayed in the old
      // language for the rest of its life while the ring relabelled around it.
      try { getPetSurface().refreshEnvironment(); } catch (err) {
        console.warn("Clawd: surface language refresh failed:", err && err.message);
      }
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
    if ("bubbleFollowPet" in changes) bubbleFollowPet = true;
    if ("bubbleFollowPreference" in changes) bubbleFollowPreference = changes.bubbleFollowPreference || "auto";
    if ("bubbleFixedCorner" in changes) bubbleFixedCorner = changes.bubbleFixedCorner || "bottom-right";
    if ("hideBubbles" in changes) hideBubbles = changes.hideBubbles;
    if ("showSessionId" in changes) showSessionId = changes.showSessionId;
    if ("soundMuted" in changes) soundMuted = changes.soundMuted;
    if ("soundVolume" in changes) {
      const nextVolume = Number(changes.soundVolume);
      if (Number.isFinite(nextVolume)) soundVolume = Math.min(1, Math.max(0, nextVolume));
    }
    if ("lowPowerIdleMode" in changes) {
      // The renderer owns the media-channel pause; main only forwards the
      // switch. The tick reads the pref directly for its low-power cadence.
      sendToRenderer("low-power-idle-mode-change", changes.lowPowerIdleMode === true);
    }
    if ("keepAwakeWhileWorking" in changes) {
      keepAwakeWhileWorkingCached = changes.keepAwakeWhileWorking === true;
      reconcileKeepAwake();
    }
    if ("idleVisual" in changes) {
      // Re-rest immediately while idle; active states pick the new visual up
      // on their next natural revert.
      if (_state && _state.getCurrentState() === "idle") {
        try { applyState("idle", getSvgOverride("idle")); } catch { /* gone */ }
      }
    }

    // ── Behaviour switches (the old Pet tab) ──
    if ("allowEdgePinning" in changes) {
      allowEdgePinningCached = changes.allowEdgePinning === true;
      reclampPetAfterEdgePinningChange();
    }
    if ("disableMiniMode" in changes) {
      disableMiniModeCached = changes.disableMiniMode === true;
      rebuildAllMenus();
      if (disableMiniModeCached && _mini && _mini.getMiniMode()) exitMiniMode();
    }
    if ("keepSizeAcrossDisplays" in changes) {
      keepSizeAcrossDisplaysCached = changes.keepSizeAcrossDisplays === true;
      if (!keepSizeAcrossDisplaysCached) {
        resetKeepSizeFrozen();
        // Rebase to the size this display would compute, matching the
        // standalone pet's rebase-before-commit contract.
        if (win && !win.isDestroyed()) {
          const size = getCurrentPixelSize();
          const { x, y } = win.getBounds();
          const clamped = clampToScreen(x, y, size.width, size.height);
          win.setBounds({ ...clamped, width: size.width, height: size.height });
          syncHitWin();
          flushRuntimeStateToPrefs();
        }
      } else {
        seedKeepSizeFrozen();
      }
    }
    if ("gravity" in changes) {
      gravityEnabledCached = changes.gravity === true;
      if (_moveRuntime.gravity) _moveRuntime.gravity.setEnabled(gravityEnabledCached);
    }
    if ("freeRoam" in changes) {
      freeRoamEnabledCached = changes.freeRoam === true;
      if (_moveRuntime.roam) _moveRuntime.roam.setEnabled(freeRoamEnabledCached);
    }
    if ("roamConstrainAxis" in changes) {
      if (_moveRuntime.roam) _moveRuntime.roam.setConstrainAxis(changes.roamConstrainAxis === true);
    }
    if ("idleActivities" in changes) {
      idleActivitiesEnabledCached = changes.idleActivities === true;
      if (_moveRuntime.idleActivity) _moveRuntime.idleActivity.setEnabled(idleActivitiesEnabledCached);
    }
    if ("idleActivityFrequency" in changes) {
      idleActivityFrequencyCached = changes.idleActivityFrequency || "medium";
      if (_moveRuntime.idleActivity) _moveRuntime.idleActivity.setFrequency(idleActivityFrequencyCached);
    }
    if ("eyeTrackingEnabled" in changes) {
      eyeTrackingEnabledCached = changes.eyeTrackingEnabled !== false;
      // Apply without waiting for the next cursor move: a re-enable forces a
      // resend; a disable parks the gaze. The tick owns the actual gate.
      forceEyeResend = true;
      if (!eyeTrackingEnabledCached) {
        sendToRenderer("eye-move", 0, 0);
      }
    }
    if ("testReactionsEnabled" in changes) {
      testReactionsEnabledCached = changes.testReactionsEnabled === true;
    }
    if ("fullscreenAutoHide" in changes) {
      fullscreenAutoHideCached = changes.fullscreenAutoHide === true;
      if (fullscreenAutoHideCached) startFullscreenAutoHidePolling();
      else stopFullscreenAutoHidePolling();
    }
    // The always-on-top preference is cross-platform here (the pet body's
    // topmost band is maintained on every OS). macOS cannot leave the private
    // Space it delegated into, so there it applies on the next launch.
    if ("petAlwaysOnTop" in changes && !isMac) {
      petAlwaysOnTopCached = changes.petAlwaysOnTop !== false;
      if (win && !win.isDestroyed()) {
        win.setAlwaysOnTop(petAlwaysOnTopCached, WIN_TOPMOST_LEVEL);
        if (hitWin && !hitWin.isDestroyed()) {
          hitWin.setAlwaysOnTop(petAlwaysOnTopCached, WIN_TOPMOST_LEVEL);
        }
      }
    }

    if ("hideBubbles" in changes || "permissionBubblesEnabled" in changes) {
      try { syncPermissionShortcuts(); } catch (err) {
        console.warn("Clawd: syncPermissionShortcuts failed:", err && err.message);
      }
    }
    // Bubble policy broadcast → live bubbles react like the standalone
    // settings-effect-router: an all-hidden switch or a disabled category
    // dismisses what is on screen; a seconds change re-arms the timers.
    if (
      "hideBubbles" in changes
      || "permissionBubblesEnabled" in changes
      || "permissionBubbleAutoCloseSeconds" in changes
      || "notificationBubbleAutoCloseSeconds" in changes
      || "updateBubbleAutoCloseSeconds" in changes
    ) {
      const hiddenNow = getAllBubblesHidden();
      if (hiddenNow || changes.permissionBubblesEnabled === false) {
        if (typeof _perm.dismissInteractivePermissionBubbles === "function") {
          try { _perm.dismissInteractivePermissionBubbles(); } catch { /* none */ }
        }
      }
      if (changes.permissionBubbleAutoCloseSeconds !== undefined
        && typeof _perm.refreshPermissionAutoCloseForPolicy === "function") {
        try { _perm.refreshPermissionAutoCloseForPolicy(); } catch { /* none */ }
      }
      // Notification category: seconds = 0 (off) or hide-bubbles dismisses
      // Codex notify bubbles; otherwise re-arm their auto-close timers.
      if (hiddenNow || changes.notificationBubbleAutoCloseSeconds === 0) {
        try { clearCodexNotifyBubbles(undefined); } catch { /* none */ }
      } else if (typeof _perm.refreshPassiveNotifyAutoClose === "function") {
        try { _perm.refreshPassiveNotifyAutoClose(); } catch { /* none */ }
      }
      if (hiddenNow || changes.updateBubbleAutoCloseSeconds === 0) {
        try { _updateBubble.hideForPolicy(); } catch { /* none */ }
      } else if (changes.updateBubbleAutoCloseSeconds > 0) {
        try { _updateBubble.refreshAutoCloseForPolicy(); } catch { /* none */ }
      }
    }
    if ("bubbleFollowPet" in changes
      || "bubbleFollowPreference" in changes
      || "bubbleFixedCorner" in changes) {
      try { repositionFloatingBubbles(); } catch (err) {
        console.warn("Clawd: repositionFloatingBubbles failed:", err && err.message);
      }
    }
    if ("textScale" in changes || "textScaleByDisplay" in changes) {
      // A commit clears any stale drag preview and re-applies at once.
      if (typeof _textScalePreview === "object") _textScalePreview = null;
      try { applyTextScaleNow(); } catch (err) {
        console.warn("Clawd: applyTextScale failed:", err && err.message);
      }
    }
    if ("shortcuts" in changes) {
      try { registerPersistentShortcuts(); } catch (err) {
        console.warn("Clawd: persistent shortcut registration failed:", err && err.message);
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

// ── Animation overrides / sound overrides / idle visual data ──
// The full upstream runtime (sections, sounds, idle default visual picker,
// asset previews, preview posters, export/import) lives in
// settings-animation-overrides-main.js; the factory exposes it through the same
// channels the Settings page asks for. The runtime's own IPC registrar is not
// called (the factory's handlers below own those channels).
const createSettingsAnimationOverridesMain = require("./settings-animation-overrides-main");
let animationOverridesMain = null;


function _buildAnimationOverrideData() {
  return ensureAnimationOverridesMain().buildAnimationOverrideData();
}

// The runtime is constructed lazily: the first IPC call initialises it through
// ensureAnimationOverridesMain(), once state/theme modules exist.
function ensureAnimationOverridesMain() {
  if (animationOverridesMain) return animationOverridesMain;
  animationOverridesMain = createSettingsAnimationOverridesMain({
    app,
    BrowserWindow,
    dialog,
    shell,
    fs,
    path,
    themeLoader,
    settingsController: _settingsController,
    getActiveTheme: () => activeTheme,
    getSettingsWindow: () => settingsWindow,
    getLang: () => lang,
    getThemeReloadInProgress: () => themeReloadInProgress,
    getStateRuntime: () => _state,
    sendToRenderer,
  });
  return animationOverridesMain;
}

// Keep the override runtime's preview cancel in step with theme reloads and
// Settings closing. Called from activateTheme().
function _cancelAnimationOverridePreview() {
  if (!animationOverridesMain) return;
  try { animationOverridesMain.cancelAnimationPreview(); } catch { /* none */ }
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
  return ensureAnimationOverridesMain().openThemeAssetsDir();
});
ipcMain.handle("settings:preview-animation-override", async (_event, payload) => {
  return ensureAnimationOverridesMain().previewAnimationOverride(payload);
});
ipcMain.handle("settings:preview-reaction", async (_event, payload) => {
  return ensureAnimationOverridesMain().previewReaction(payload);
});
ipcMain.handle("settings:export-animation-overrides", async (event) => {
  return ensureAnimationOverridesMain().exportAnimationOverrides(event);
});
ipcMain.handle("settings:import-animation-overrides", async (event) => {
  return ensureAnimationOverridesMain().importAnimationOverrides(event);
});


ipcMain.handle("settings:list-themes", () => {
  try {
    const activeId = activeTheme ? activeTheme._id : "clawd";
    return themeLoader.listThemesWithMetadata().map((theme) => {
      const active = theme.id === activeId;
      const runtimeCapabilities = active
        && activeTheme
        && activeTheme._capabilities
        && typeof activeTheme._capabilities === "object"
        ? activeTheme._capabilities
        : null;
      const entry = {
        ...theme,
        active,
        ...(runtimeCapabilities
          ? { capabilities: { ...(theme.capabilities || {}), ...runtimeCapabilities } }
          : {}),
      };
      return codexPetMain && typeof codexPetMain.decorateThemeMetadata === "function"
        ? codexPetMain.decorateThemeMetadata(entry)
        : entry;
    });
  } catch (err) {
    console.warn("Clawd: settings:list-themes failed:", err && err.message);
    return [];
  }
});

const REMOVE_THEME_DIALOG_STRINGS = {
  en: { delete: "Delete", cancel: "Cancel", message: (name) => `Delete theme "${name}"?`, detail: "This cannot be undone. All files for this theme will be removed from disk." },
  zh: { delete: "删除", cancel: "取消", message: (name) => `确认删除主题 "${name}"？`, detail: "此操作不可撤销。主题的所有文件将从磁盘移除。" },
  "zh-TW": { delete: "刪除", cancel: "取消", message: (name) => `確認刪除主題 "${name}"？`, detail: "此操作無法復原。此主題的所有檔案將從磁碟移除。" },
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
  "zh-TW": { disableTitle: "關閉 Claude hooks 自動管理？", disableDetail: "如果不選擇立即移除，`~/.claude/settings.json` 裡目前已安裝的 Claude hooks 會繼續保留。", disableOnly: "只關閉自動管理", disableAndRemove: "關閉並移除目前的 hooks", cancel: "取消", disconnectTitle: "中斷 Claude hooks？", disconnectDetail: "這會從 `~/.claude/settings.json` 移除 Clawd 管理的 Claude hooks，並關閉自動管理。", disconnect: "中斷 hooks" },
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

// The Settings window owned the WSL rescan. Its Agents page is gone and the
// embedded bridge serves the read-only detection cache, so the Skills panel's
// Configure dialog needs one explicit door to the real scan before it reads
// that cache. Runs only when the user presses Scan: probing a distro boots its
// VM, so nothing here fires at startup.
ipcMain.handle("pet-settings:scan-wsl", async () => {
  if (process.platform !== "win32") {
    return { ok: true, scanned: false };
  }
  try {
    const { refreshWslDetection } = require("./agent-installation-detector");
    await refreshWslDetection({ skipDefaultIntegrations: false });
    return { ok: true, scanned: true };
  } catch (err) {
    console.warn("Clawd: pet-settings:scan-wsl failed:", err && err.message);
    return { ok: false, error: (err && err.message) || String(err) };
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
function readAppVersion() {
  try {
    const fs = require("fs");
    const path = require("path");
    for (const rel of ["../../../../package.json", "../../../../../package.json"]) {
      const file = path.join(__dirname, rel);
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
      if (parsed && typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch { /* fall through to Electron's answer */ }
  try { return app.getVersion(); } catch { return "unknown"; }
}

ipcMain.handle("settings:get-about-info", () => ({
  version: readAppVersion(),
  repoUrl: "https://github.com/CipherSlinger/AIPA",
  license: "Personal use",
  copyright: "© 2026 AIPA",
  authorName: "AIPA",
  authorUrl: "https://github.com/CipherSlinger/AIPA",
  heroSvgContent: "",
  pendingUpdateVersion: "",
  // No scheduler exists in this build, so the toggle reflects reality.
  autoUpdateCheck: false,
  updateCheckSnapshot: _updater.getUpdateCheckSnapshot(),
}));
ipcMain.handle("settings:check-for-updates", () => _updater.getUpdateCheckSnapshot());
ipcMain.handle("settings:clear-update-error", () => _updater.getUpdateCheckSnapshot());

// The AIPA panel's Organisation row asks for the org surface from inside the
// merged Settings window. Ids are validated by `openPetSurface` against its
// own registry; this is a request, not a route.
ipcMain.handle("settings:open-pet-surface", (_event, id) => {
  if (typeof id !== "string" || !id) return false;
  return openPetSurface(id, undefined) === true;
});

// The AIPA About panel's "Brief shortcut" row reads hostApi.shortcut. In the
// standalone surface that value is the brief chord (pet-surface.html maps
// `payload.briefShortcut` onto it); the merged Settings window has no payload,
// so the panel adapter asks main synchronously for the same formatted chord.
ipcMain.on("settings:pet-menu-shortcut", (event) => {
  event.returnValue = formatPetMenuChord(_taskBriefChord);
});

// ── Settings window ──
// One window for everything: AIPA's four pages (the old 550px Settings surface,
// mounted from pet-settings-panel.js) and the pet's own thirteen tabs. The
// ring's Settings petal, the pet menu's footer, the tray and the app menu all
// land here now; the separate 550px surface is retired from the ring.
let settingsWindow = null;
// The window is created in the ring's skin. A timer re-sends a resolved mode
// when AIPA's theme or the OS changes while it is open; the page repaints from
// the two-value mode alone.
let settingsWindowMode = "dark";
let settingsThemeWatch = null;

const SETTINGS_WINDOW_THEME_POLL_MS = 4000;

// The merged window carries two preloads: the fork's `settingsAPI` and AIPA's
// panel bridge. A sandboxed preload cannot `require` a sibling, so the panel
// bridge is registered on a dedicated session next to the primary preload.
// The isolation also keeps the injected bridge out of AIPA's React window.
let settingsWindowSession = null;
function getSettingsWindowSession() {
  if (settingsWindowSession) return settingsWindowSession;
  try {
    const { session } = require("electron");
    // Persisted partition so the fork's saved tab and collapsed-group
    // localStorage survive a restart, as they did before this window got its
    // own preload script.
    const ses = session.fromPartition("persist:clawd-settings");
    ses.registerPreloadScript({
      id: "clawd-settings-panel-bridge",
      type: "frame",
      filePath: path.join(__dirname, "preload-pet-settings.js"),
    });
    settingsWindowSession = ses;
  } catch (err) {
    console.warn("Clawd: Settings panel bridge unavailable:", err && err.message);
    settingsWindowSession = null;
  }
  return settingsWindowSession;
}

function getSettingsWindowIcon() {
  if (isMac) return undefined;
  if (isWin) {
    return app.isPackaged
      ? path.join(process.resourcesPath, "icon.ico")
      : path.join(__dirname, "..", "assets", "icon.ico");
  }
  return undefined;
}

/** How the merged Settings window should paint right now. */
function resolveSettingsWindowMode() {
  return resolvePetMenuMode(
    appTheme,
    nativeTheme && nativeTheme.shouldUseDarkColors === true
  );
}

function sendSettingsWindowMode() {
  if (!settingsWindow || settingsWindow.isDestroyed()) return;
  const mode = resolveSettingsWindowMode();
  if (mode === settingsWindowMode) return;
  settingsWindowMode = mode;
  try { settingsWindow.webContents.send("settings:mode-changed", mode); } catch { /* gone */ }
}

function startSettingsThemeWatch() {
  if (settingsThemeWatch) return;
  settingsThemeWatch = setInterval(sendSettingsWindowMode, SETTINGS_WINDOW_THEME_POLL_MS);
  if (settingsThemeWatch && typeof settingsThemeWatch.unref === "function") settingsThemeWatch.unref();
}

function stopSettingsThemeWatch() {
  if (!settingsThemeWatch) return;
  clearInterval(settingsThemeWatch);
  settingsThemeWatch = null;
}

// A route tab requested before the renderer is ready. settings-renderer.js
// consumes it on boot (`settingsAPI.consumeRequestedTab`) and on re-open
// (`onRequestedTab`), the same contract the standalone runtime uses.
let pendingSettingsTab = null;
let settingsRendererReady = false;

function sendSettingsRequestedTab() {
  if (!pendingSettingsTab || !settingsWindow || settingsWindow.isDestroyed()) return;
  if (!settingsRendererReady) return;
  const wc = settingsWindow.webContents;
  if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return;
  const tab = pendingSettingsTab;
  pendingSettingsTab = null;
  try { wc.send("settings:select-tab", tab); } catch { /* gone */ }
}

/**
 * Open (or focus) the merged Settings window. `tab` names a page: an AIPA
 * adapter id (`aipa-general` …), a fork tab (`sessions`, `recap`, …), or one
 * of the aliases settings-window.js normalises. The ring's Settings petal,
 * the tray, the app menu and the pet's own rows all land here; the old 550px
 * surface is retired from them.
 */
function openSettingsWindow(tab) {
  if (typeof tab === "string" && tab) pendingSettingsTab = tab;
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    sendSettingsWindowMode();
    sendSettingsRequestedTab();
    applyTextScaleForSettings();
    return;
  }
  const iconPath = getSettingsWindowIcon();
  settingsWindowMode = resolveSettingsWindowMode();
  const opts = {
    width: 860, height: 640, minWidth: 640, minHeight: 480, show: false,
    // Frameless: the page draws the same 32px surface row every pet surface
    // wears (glyph, uppercase title, quiet close). A native title bar above it
    // would be the second bar the user sees.
    frame: false, transparent: false, resizable: true, minimizable: true,
    maximizable: true, skipTaskbar: false, alwaysOnTop: false, title: "AIPA Settings",
    // The near-opaque plate (pet-surface.css) behind the first paint.
    backgroundColor: settingsWindowMode === "light" ? "#f6f8f7" : "#0c181c",
    webPreferences: {
      ...(() => {
        const ses = getSettingsWindowSession();
        return ses ? { session: ses } : {};
      })(),
      preload: path.join(__dirname, "preload-settings.js"),
      nodeIntegration: false, contextIsolation: true,
      additionalArguments: [
        `--settings-mode=${settingsWindowMode}`,
        // This factory is AIPA's embedded entry point; the Settings pages use
        // this to hide surfaces whose standalone runtime does not exist here
        // (recap, remote SSH / LAN, Telegram / Feishu / Slack, persistent
        // shortcuts). The standalone settings-window.js never passes it.
        "--settings-embedded=1",
      ],
    },
  };
  if (iconPath) opts.icon = iconPath;
  settingsWindow = new BrowserWindow(opts);
  settingsRendererReady = false;
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, "settings.html"));
  if (settingsWindow.webContents && typeof settingsWindow.webContents.once === "function") {
    settingsWindow.webContents.once("did-finish-load", () => {
      settingsRendererReady = true;
      // Text scale is per display: apply the committed zoom for the display
      // this window opened on, before the user touches the slider.
      _textScalePreview = null;
      applyTextScaleForSettings();
      sendSettingsRequestedTab();
    });
  }
  settingsWindow.once("ready-to-show", () => { settingsWindow.show(); settingsWindow.focus(); });
  // Moving the Settings window to another display should re-resolve its text
  // scale (matching standalone settings-window.js).
  let settingsMoveScaleTimer = null;
  settingsWindow.on("move", () => {
    if (settingsMoveScaleTimer) clearTimeout(settingsMoveScaleTimer);
    settingsMoveScaleTimer = setTimeout(() => {
      settingsMoveScaleTimer = null;
      if (!settingsWindow || settingsWindow.isDestroyed()) return;
      applyTextScaleForSettings();
      const wc = settingsWindow.webContents;
      if (wc && !wc.isDestroyed()) {
        try { wc.send("settings:text-scale-context-changed"); } catch { /* gone */ }
      }
    }, 350);
  });
  settingsWindow.on("closed", () => {
    settingsWindow = null;
    settingsRendererReady = false;
    _textScalePreview = null;
    if (settingsMoveScaleTimer) { clearTimeout(settingsMoveScaleTimer); settingsMoveScaleTimer = null; }
    stopSettingsThemeWatch();
    _cancelAnimationOverridePreview();
    if (animationOverridesMain && typeof animationOverridesMain.maybeDestroyIdlePreviewPosterWindow === "function") {
      try { animationOverridesMain.maybeDestroyIdlePreviewPosterWindow(); } catch { /* none */ }
    }
  });
  startSettingsThemeWatch();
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
  // Keep-size across displays: honor the frozen pixel size saved by the last
  // flush instead of recomputing it from this launch display.
  const launchSize = getLaunchPixelSize(
    prefs,
    getCurrentPixelSize(launchSizingWorkArea),
  );
  keepSizeFrozen = keepSizeAcrossDisplaysCached && isProportionalMode() && launchSize
    ? { width: launchSize.width, height: launchSize.height }
    : null;
  const size = keepSizeFrozen || launchSize;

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
  rendererConfigChannel.setPetConfig(buildRendererThemeConfig());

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
    // The stored preference decides the first launch band too; off lets
    // ordinary windows cover the pet, which is the whole point of the switch.
    win.setAlwaysOnTop(petAlwaysOnTopCached, WIN_TOPMOST_LEVEL);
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
    const size = getEffectiveCurrentPixelSize();
    const newX = x + dx, newY = y + dy;
    const looseClamped = looseClampToDisplays(newX, newY, size.width, size.height);
    win.setBounds({ ...looseClamped, width: size.width, height: size.height });
    syncHitWin();
    if (bubbleFollowPet) repositionFloatingBubbles();
  });

  ipcMain.on("pause-cursor-polling", () => { idlePaused = true; });
  // The renderer pauses idle SVG animation itself when low-power mode asks it
  // to; main learns about it so idle activities do not start during the pause.
  ipcMain.on("low-power-idle-paused", (_event, paused) => {
    const next = !!paused;
    if (lowPowerIdlePaused === next) return;
    lowPowerIdlePaused = next;
    if (!next) forceEyeResend = true;
  });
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
      if (_moveRuntime.gravity) _moveRuntime.gravity.beginDrag();
    } else {
      dragAnchor = null;
      // A click on a falling pet sends no drag-end: let it fall again.
      if (_moveRuntime.gravity) _moveRuntime.gravity.endPress();
    }
  });

  // Absolute drag: the window follows the pointer's displacement from the grab
  // point, so the error cannot accumulate however fast the gesture is.
  ipcMain.on("drag-move-to", (event, cursorX, cursorY) => {
    if (!dragAnchor || !win || win.isDestroyed()) return;
    if (_mini.getMiniMode() || _mini.getMiniTransitioning()) return;
    if (typeof cursorX !== "number" || typeof cursorY !== "number") return;
    const size = Math.round(getEffectiveCurrentPixelSize().width);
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
      // The "disable mini mode" switch is the user saying "never collapse on
      // an edge snap", so the snap is skipped entirely while it is on.
      if (!disableMiniModeCached) checkMiniModeSnap();
      if (_mini.getMiniMode() || _mini.getMiniTransitioning()) return;
      if (win && !win.isDestroyed()) {
        const size = getEffectiveCurrentPixelSize();
        const { x, y } = win.getBounds();
        const clamped = clampToScreen(x, y, size.width, size.height);
        win.setBounds({ ...clamped, width: size.width, height: size.height });
        syncHitWin();
        repositionUpdateBubble();
        flushRuntimeStateToPrefs();
        // Gravity on: a pet released in mid-air falls to the floor.
        if (_moveRuntime.gravity) {
          _moveRuntime.gravity.startFall((landed, landing) => {
            if (landed && landing && landing.intensity > 0) {
              sendToRenderer("gravity-landed", landing.intensity);
            }
            if (landed) flushRuntimeStateToPrefs();
          });
        }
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
    const petThemeConfig = buildRendererThemeConfig();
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
    // Keep-size freezes the pixel size, so a display metric change must not
    // recompute it; only the position is re-clamped.
    const size = getEffectiveCurrentPixelSize();
    const { x, y } = win.getBounds();
    const clamped = clampToScreen(x, y, size.width, size.height);
    if ((isProportionalMode() && !keepSizeFrozen) || clamped.x !== x || clamped.y !== y) {
      win.setBounds({ ...clamped, width: size.width, height: size.height });
      syncHitWin();
      repositionUpdateBubble();
    }
  });
  screen.on("display-removed", () => {
    reapplyMacVisibility();
    if (!win || win.isDestroyed()) return;
    if (_mini.getMiniMode()) { exitMiniMode(); return; }
    const size = getEffectiveCurrentPixelSize();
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
  // Drag limits keep the usual 0.25h overhang at the bottom (so the bottom
  // dock remains reachable without edge pinning) and let the top overhang
  // follow edge pinning, matching the snap zones in mini.js.
  return computeLooseClamp(screen.getAllDisplays(), getPrimaryWorkAreaSafe(), x, y, w, h, {
    marginX: Math.round(w * 0.25),
    marginTop: Math.round(h * (allowEdgePinningCached ? 0.6 : 0.25)),
    marginBottom: Math.round(h * 0.25),
  });
}

function clampToScreen(x, y, w, h) {
  const nearest = getNearestWorkArea(x + w / 2, y + h / 2);
  const mLeft  = Math.round(w * 0.25);
  const mRight = Math.round(w * 0.25);
  // Edge pinning lets the pet's body hang off the screen edge, so its top and
  // bottom decorations can reach beyond the work area. Off, the usual narrow
  // margins keep the whole sprite on screen.
  const mTop   = allowEdgePinningCached ? Math.round(h * 0.6) : Math.round(h * 0.25);
  const mBot   = allowEdgePinningCached ? Math.round(h * 0.25) : Math.round(h * 0.04);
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
  // Snap/dock margins follow the user's edge-pinning preference (see mini.js).
  get allowEdgePinning() { return allowEdgePinningCached; },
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
        checkMiniModeSnap, cancelMiniTransition, animateWindowX, animateWindowParabola,
        setFullscreenAutoHidden } = _mini;

// ── Movement & decoration engines ──
// Free roam, gravity, idle activities and test-result reactions are the same
// modules the standalone pet runs; they need the pet window, the mini state
// and the renderer bridge, so they are built once `_mini` exists.

// Turning edge pinning on or off changes where the pet may rest; re-apply the
// clamp now so the change shows without waiting for the next drag.
function reclampPetAfterEdgePinningChange() {
  if (!win || win.isDestroyed()) return;
  if (dragLocked || _mini.getMiniMode() || _mini.getMiniTransitioning()) return;
  const size = getEffectiveCurrentPixelSize();
  const { x, y } = win.getBounds();
  const clamped = clampToScreen(x, y, size.width, size.height);
  if (clamped.x !== x || clamped.y !== y) {
    win.setBounds({ ...clamped, width: size.width, height: size.height });
    syncHitWin();
  }
}

// The fullscreen auto-hide probe is only constructed while the switch is on:
// polling user32/SkyLight for a feature that is off is waste.
let _fullscreenProbe = null;
let _fullscreenAutoHideTimer = null;
function clearFullscreenAutoHideOverride() {
  setFullscreenAutoHidden(false);
}
function stopFullscreenAutoHidePolling() {
  if (_fullscreenAutoHideTimer) {
    clearInterval(_fullscreenAutoHideTimer);
    _fullscreenAutoHideTimer = null;
  }
  _fullscreenProbe = null;
  clearFullscreenAutoHideOverride();
}
function startFullscreenAutoHidePolling() {
  if (!isWin && !isMac) return;
  if (_fullscreenAutoHideTimer) return;
  try {
    _fullscreenProbe = isMac
      ? require("./mac-fullscreen-detect").createMacFullscreenProbe({ isMac })
      : require("./win-fullscreen-detect").createForegroundFullscreenProbe({ isWin });
  } catch (err) {
    console.warn("Clawd: fullscreen probe unavailable:", err && err.message);
    _fullscreenProbe = null;
    return;
  }
  const poll = () => {
    if (!_fullscreenProbe || !fullscreenAutoHideCached) return;
    let fullscreen = false;
    try { fullscreen = _fullscreenProbe() === true; } catch { fullscreen = false; }
    setFullscreenAutoHidden(fullscreen);
  };
  _fullscreenAutoHideTimer = setInterval(poll, 1500);
  _fullscreenAutoHideTimer.unref?.();
  poll();
}
if (fullscreenAutoHideCached) startFullscreenAutoHidePolling();

function applyPetWindowBounds(bounds) {
  if (!win || win.isDestroyed() || !bounds) return;
  win.setBounds({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  });
}

function getPetWindowBounds() {
  return win && !win.isDestroyed() ? win.getBounds() : null;
}

// Movement modules clamp against the edge-pinning-aware margins and the
// keep-size frozen size, which is why they do not use `clampToScreen` alone.
function clampToScreenVisual(x, y, w, h) {
  return clampToScreen(x, y, w, h);
}

const _moveCtx = {
  get win() { return win; },
  get dragLocked() { return dragLocked; },
  get bubbleFollowPet() { return bubbleFollowPet; },
  get pendingPermissions() { return pendingPermissions; },
  get miniTransitioning() { return _mini.getMiniTransitioning(); },
  getPetWindowBounds,
  applyPetWindowBounds,
  getEffectiveCurrentPixelSize,
  syncHitWin,
  clampToScreenVisual,
  getNearestWorkArea,
  getMiniMode: () => _mini.getMiniMode(),
  getCurrentState: () => _state.getCurrentState(),
  resolveDisplayState,
  setState,
  applyState,
  getUnattendedMs: () => {
    const since = _tick ? _tick._mouseStillSince : Date.now();
    return Date.now() - since;
  },
  getSleepTimeoutMs: () => activeTheme.timings.mouseSleepTimeout,
  isPetHidden: () => petHidden,
  isSizePreviewActive: () => false,
  isImeEditingActive: () => pendingPermissions.some(p => p && p.bubble && p.bubble.__clawdMacImeEditing),
  hasVisiblePermissionBubbles: () => pendingPermissions.some(p => p && p.bubble
    && !p.bubble.isDestroyed() && p.bubble.isVisible()),
  hasActiveSessions: () => {
    for (const [, s] of sessions) {
      if (s && (s.activity === "working" || s.activity === "thinking" || s.activity === "awaiting")) return true;
    }
    return false;
  },
  isGravityFalling: () => _moveRuntime.gravity ? _moveRuntime.gravity.isFalling() : false,
  isGravityEnabled: () => _moveRuntime.gravity ? _moveRuntime.gravity.isEnabled() : false,
  isIdleActivityPlaying: () => _moveRuntime.idleActivity ? _moveRuntime.idleActivity.isAnimating() : false,
  setRoamHeading: (headingLeft) => sendToRenderer("roam-heading", !!headingLeft),
  repositionAnchoredSurfaces: () => repositionFloatingBubbles(),
  repositionBubbles: () => repositionFloatingBubbles(),
  // There is no fence in this factory: roam stays inside the clamp region.
  roamFence: null,
};

function wireMovementRuntimes() {
  _moveRuntime.roam = initRoam(_moveCtx);
  _moveRuntime.gravity = initGravity(_moveCtx, { enabled: gravityEnabledCached });
  _moveRuntime.roam.setEnabled(freeRoamEnabledCached);
  _moveRuntime.roam.setConstrainAxis(_settingsController.get("roamConstrainAxis") === true);
  _moveRuntime.idleActivity = createIdleActivityController({
    getTheme: () => activeTheme,
    getCurrentState: () => _state.getCurrentState(),
    canPlay: () => {
      if (!win || win.isDestroyed()) return false;
      if (doNotDisturb || lowPowerIdlePaused || idlePaused || menuOpen) return false;
      if (dragLocked) return false;
      if (_mini.getMiniMode() || _mini.getMiniTransitioning()) return false;
      if (petHidden) return false;
      return true;
    },
    restoreIdleVisual: () => {
      if (_state.getCurrentState() !== "idle") return;
      _state.applyState("idle", _state.getSvgOverride("idle"));
    },
    // This renderer does not settle visual generations, so every beat commits
    // on send; the controller has a timeout fallback of its own.
    isVisualGenerationCurrent: () => true,
    sendToRenderer,
  });
  _moveRuntime.idleActivity.setEnabled(idleActivitiesEnabledCached);
  _moveRuntime.idleActivity.setFrequency(idleActivityFrequencyCached);
}
wireMovementRuntimes();

// Test-result reactions (decorative; the gate owns the opt-in and visibility).
const handleTestResult = createTestReactionHandler({
  getEnabled: () => testReactionsEnabledCached === true,
  getDoNotDisturb: () => doNotDisturb,
  isPetHidden: () => petHidden,
  getMiniMode: () => _mini.getMiniMode(),
  getMiniTransitioning: () => _mini.getMiniTransitioning(),
  isDragging: () => dragLocked,
  hasPetWindow: () => !!(win && !win.isDestroyed()),
  sendToRenderer,
});

Object.defineProperties(this || {}, {});

// ── Theme switching ──
function activateTheme(themeId, variantId) {
  if (!win || win.isDestroyed()) {
    throw new Error("theme switch requires ready windows");
  }
  const forceReload = arguments.length >= 4 && arguments[3] === true;
  const currentVariantMap = _settingsController.get("themeVariant") || {};
  const targetVariant = (typeof variantId === "string" && variantId) ? variantId
    : (currentVariantMap[themeId] || "default");
  const currentOverrides = _settingsController.get("themeOverrides") || {};
  const targetOverrideMap = arguments.length >= 3 && arguments[2] !== undefined
    ? arguments[2]
    : (currentOverrides[themeId] || null);
  const targetOverrideSignature = JSON.stringify(targetOverrideMap || {});

  if (
    !forceReload &&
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
  _cancelAnimationOverridePreview();

  _state.cleanup();
  _tick.cleanup();
  _mini.cleanup();

  // Mini/dock mode now works for themes without native mini assets too (the
  // renderer applies CSS edge poses), so a theme switch keeps the dock.

  activeTheme = newTheme;
  _activeThemeContextCache = null;
  _mini.refreshTheme();
  _state.refreshTheme();
  _tick.refreshTheme();
  if (_mini.getMiniMode()) _mini.handleDisplayChange();

  themeReloadInProgress = true;
  // Refresh the sync-IPC source before the preloads re-read it on reload, so
  // the new document's first paint uses the new theme rather than the old one.
  rendererConfigChannel.setPetConfig(buildRendererThemeConfig());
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
    if (animationOverridesMain && typeof animationOverridesMain.runPendingPostReloadTasks === "function") {
      try { animationOverridesMain.runPendingPostReloadTasks(); } catch { /* none */ }
    }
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
  return {
    builtin: !!entry.builtin,
    active: activeTheme && activeTheme._id === themeId,
    managedCodexPet: !!(codexPetMain && typeof codexPetMain.isManagedTheme === "function"
      && codexPetMain.isManagedTheme(themeId)),
  };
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
    releaseKeepAwake();
    if (animationOverridesMain && typeof animationOverridesMain.cleanup === "function") {
      try { animationOverridesMain.cleanup(); } catch { /* none */ }
    }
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
    if (_clawdSettingsBridge && typeof _clawdSettingsBridge.dispose === "function") {
      _clawdSettingsBridge.dispose();
    }
    if (_clawdQuota && typeof _clawdQuota.dispose === "function") _clawdQuota.dispose();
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
  // …and the user-configurable persistent shortcuts (toggle pet / quick select).
  registerPersistentShortcuts();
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
      // update-bubble.js resolves a tagged {action, source} tuple for the
      // updater's dedupe path; attention/notice/activity callers expect the
      // plain action id (or null). Normalize at this boundary.
      return Promise.resolve(handle).then((r) =>
        r && typeof r === "object" && "action" in r ? (r.action ?? null) : (r ?? null)
      );
    },
    /** Remove the attention bubble (app focused, queue drained, or shutdown). */
    hideAttentionBubble: () => {
      // Force: a timer or pet-hide dismissal must never wait on a hovering
      // pointer, or the card would outlive the notice that asked it to go.
      hideAttentionBubbleWindow(true);
      if (!attentionActive) return;
      attentionActive = false;
      actionableActive = false;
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
    /** The pet's own UI language ("en" | "zh" | "zh-TW" | "ko"). */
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
     * Open the ASK bar with an in-memory screenshot attached. Main's screen-ask
     * chord calls this; returns false when the pet is hidden/gone (nothing to
     * anchor the bar to) or the attachment is malformed.
     */
    openQuickAskWithAttachment: (attachment) => openQuickAskWithAttachment(attachment),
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
    /** Set the pet UI language ("en" | "zh" | "zh-TW" | "ko") */
    setLanguage: (lang) => {
      _settingsController.applyUpdate("lang", lang);
    },
    /**
     * AIPA's theme id ("light" | "vscode" | "system"). Stored raw; the ring
     * resolves it against the OS on each open (see resolvePetMenuMode).
     */
    setAppTheme: (themeId) => {
      appTheme = typeof themeId === "string" ? themeId : "";
      // Same reason as the language refresh above: an open surface resolved
      // its dark/light mode on mount and would otherwise keep the old skin
      // until it was closed and reopened. The merged Settings window takes the
      // two-value mode over its own channel so it repaints in place.
      try { getPetSurface().refreshEnvironment(); } catch (err) {
        console.warn("Clawd: surface theme refresh failed:", err && err.message);
      }
      sendSettingsWindowMode();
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
    /** Open the merged clawd Settings window (AIPA's pages + the pet's tabs). */
    openSettings: (tab) => {
      try {
        openSettingsWindow(tab);
        return true;
      } catch (err) {
        console.warn("Clawd: settings window could not open:", err && err.message);
        return false;
      }
    },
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

// ── Settings bridge (channels the factory does not own) ──
// The merged Settings page is the upstream pet's window; its preload asks for
// ~90 `settings:*` channels while this factory registers 15. The rest used to
// come from the standalone runtime, which AIPA does not construct. This bridge
// serves them from the embedded pet: upstream subsystems built against what
// the factory already has, AIPA-native answers where that is the honest
// source, and shaped `unavailable` results where the standalone runtime is
// required. It registers at module load (after the factory handlers above, so
// the factory wins any overlap) and is released on shutdown.
//
// `settingsWindow` is a `let` declared in the Settings-window section below;
// text scale and size context can be asked for before it exists, so every read
// here tolerates a missing window.
const { registerClawdSettingsBridge } = require("./clawd-settings-bridge");
const { createEmbeddedQuotaRuntimes } = require("./clawd-quota-embedded");
const { applyZoomToWindow, resolveTextScaleForKey, clampTextScale } = require("./text-scale");
const { resolveSizeSliderContext } = require("./size-utils");

// Kimi / DeepSeek quota: the upstream runtimes against AIPA's userData. Both
// are opt-in (`*CollectionEnabled` defaults false), so constructing them boots
// no network traffic until the user connects a key.
let _clawdSafeStorage = null;
try { _clawdSafeStorage = require("electron").safeStorage || null; } catch { _clawdSafeStorage = null; }
const _clawdQuota = createEmbeddedQuotaRuntimes({
  app,
  safeStorage: _clawdSafeStorage,
  settingsController: _settingsController,
  logWarn: (...args) => console.warn(...args),
});
if (_clawdQuota.kimiQuotaRuntime) {
  _settingsController.subscribeKey("kimiQuotaCollectionEnabled", (enabled) => {
    void _clawdQuota.kimiQuotaRuntime.onCollectionPreferenceChanged(enabled)
      .catch((err) => console.warn("Clawd: Kimi quota preference reconciliation failed:", err && err.message));
  });
}
if (_clawdQuota.deepseekBalanceRuntime) {
  _settingsController.subscribeKey("deepseekBalanceCollectionEnabled", () => {
    try { _clawdQuota.deepseekBalanceRuntime.onSettingsChanged(); } catch { /* runtime gone */ }
  });
  _settingsController.subscribeKey("agents", () => {
    try { _clawdQuota.deepseekBalanceRuntime.onSettingsChanged(); } catch { /* runtime gone */ }
  });
}

// Text scale reaches every resizable pet window. The standalone build threads
// this through a settings-window runtime; here the factory owns the windows,
// so the bridge receives the same "apply now" closure the pet uses.
// The slider's drag preview is a transient per-display override on the key the
// Settings window sits on; without it the live drag would have no visible
// effect and the release would snap back to the committed value.
let _textScalePreview = null; // { key, value }
// `preview` is a number to set a transient drag override, null to clear it, or
// undefined (the subscriber/reopen path) to leave it alone.
function applyTextScaleForSettings(preview) {
  if (typeof preview === "number" && Number.isFinite(preview)) {
    const key = getSettingsDisplayKey();
    _textScalePreview = key ? { key, value: clampTextScale(preview) } : null;
  } else if (preview === null) {
    _textScalePreview = null;
  }
  try {
    if (!settingsWindow || settingsWindow.isDestroyed()) return;
    applyZoomToWindow(settingsWindow, resolveSettingsTextScale());
  } catch { /* window gone */ }
}

function resolveSettingsTextScale() {
  const key = getSettingsDisplayKey();
  if (!key) return 1;
  if (_textScalePreview && _textScalePreview.key === key) {
    return clampTextScale(_textScalePreview.value);
  }
  return resolveTextScaleForKey(
    _settingsController.get("textScaleByDisplay") || {},
    _settingsController.get("textScale") || 1,
    key,
  );
}

// Text scale changed: re-zoom the Settings window (where the slider lives),
// notify its slider context so a display move / cross-window commit resyncs
// the readout, and bring the pet-anchored bubbles along.
function applyTextScaleNow() {
  applyTextScaleForSettings();
  const wc = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow.webContents : null;
  if (wc && !wc.isDestroyed()) {
    try { wc.send("settings:text-scale-context-changed"); } catch { /* gone */ }
  }
  try { repositionBubbles(); } catch { /* none */ }
  try { repositionUpdateBubble(); } catch { /* none */ }
  try { repositionAttentionBubble(); } catch { /* none */ }
}

function getSettingsSizeContext() {
  let wa = null;
  try {
    const bounds = win && !win.isDestroyed() ? win.getBounds() : null;
    if (bounds) wa = getNearestWorkArea(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  } catch { wa = null; }
  if (!wa) wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
  return resolveSizeSliderContext(
    currentSize, getEffectiveCurrentPixelSize(), wa,
    keepSizeAcrossDisplaysCached && isProportionalMode(),
  );
}

// The Settings "Sessions dashboard" row asks for the standalone pet's
// dashboard, which AIPA does not mount. The nearest real AIPA surface is the
// Library's Conversations tab, opened through the same `openPetSurface` router
// every other route uses. `openPetSurface` is a hoisted function declaration
// in this module, so the reference is valid at registration time.
function openSettingsDashboard() {
  return openPetSurface("library", { tab: "conversations" }) === true;
}

// The Settings bridge. Quota numbers come from the embedded runtimes above
// (AIPA userData); Claude/Codex bucket sinks stay absent, so those provider
// rows hide themselves rather than claiming connectivity.
const _clawdSettingsBridge = registerClawdSettingsBridge({
  ipcMain, app, dialog, shell, BrowserWindow,
  openDashboard: openSettingsDashboard,
  // The hook server exists in the embedded build, which is all doctor-ipc
  // needs for its local-server and agent-integration checks.
  server: _server,
  settingsController: _settingsController,
  themeLoader,
  getSettingsWindow: () => settingsWindow,
  getActiveTheme: () => activeTheme,
  getLang: () => lang,
  getPetWindowBounds,
  sendToRenderer,
  screen,
  previewSize: (sizeKey) => {
    // Live drag preview: resize the pet now, leave the commit to end-preview.
    if (!isProportionalMode(sizeKey)) return;
    const ratio = parseFloat(sizeKey.slice(2));
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const wa = getPrimaryWorkAreaSafe() || SYNTHETIC_WORK_AREA;
    const { width, height } = getProportionalPixelSize(ratio, wa);
    applyPetWindowBounds({ width, height });
    syncHitWin();
  },
  getSizeContext: getSettingsSizeContext,
  applyTextScale: applyTextScaleForSettings,
  // The same commit the menu's own size rows use: physical resize, hit box,
  // bubble reposition and the prefs flush.
  resizePet: (sizeKey) => _menu.resizeWindow(sizeKey),
  // Startup render state for the #1183 GPU switch and Mac always-on-top note.
  getHardwareAccelerationDisabledAtStartup: _hardwareAccelerationDisabledAtStartup === true,
  getPetAlwaysOnTopAtStartup: petAlwaysOnTopAtStartup,
  codexPetMain,
  getShortcutFailures: () => Object.fromEntries(_shortcutFailures),
  getQuotaSourceCount: () => (_clawdQuota.deps ? _clawdQuota.deps.getQuotaSourceCount() : 0),
  getQuotaRingProviders: () => (_clawdQuota.deps ? _clawdQuota.deps.getQuotaRingProviders() : []),
  getAccountQuotaSnapshot: () => (_clawdQuota.deps ? _clawdQuota.deps.getAccountQuotaSnapshot() : []),
  kimiQuotaRuntime: _clawdQuota.kimiQuotaRuntime,
  deepseekBalanceRuntime: _clawdQuota.deepseekBalanceRuntime,
  testQuotaNotification: () => ({ ok: false, code: "NOTIFICATIONS_UNAVAILABLE" }),
});

// Pure helper exposed for the theme-mapping harness; the factory itself is
// still the single export AIPA calls.
module.exports.resolvePetMenuMode = resolvePetMenuMode;

// Test-only hook: lets an isolated harness drive the real settings controller
// (and therefore the real settings:command actions) without starting the pet
// windows. Never populated in a normal launch.
if (process.env.CLAWD_TEST === "1") {
  module.exports.__test = {
    settingsController: _settingsController,
    server: _server,
  };
}
