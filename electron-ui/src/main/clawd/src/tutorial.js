"use strict";

// First-run onboarding tutorial window. A standalone, dashboard-style wizard
// (welcome → connect/clean up agents → keyboard shortcuts → more features →
// done). The heavy lifting — agent detection, hook install/uninstall, deep-links
// into Settings, persisting the "seen" flag — is delegated to the host via `ctx`
// so this module stays a thin window shell (mirrors src/dashboard.js).

const path = require("path");
const { BrowserWindow, nativeTheme, ipcMain, screen } = require("electron");
const { createInferenceProbe } = require("./tutorial-inference-probe");

const DEFAULT_WIDTH = 720;
const DEFAULT_HEIGHT = 700;
const MIN_WIDTH = 560;
const MIN_HEIGHT = 600;

// One bounded probe: short enough that a dead relay does not hold the wizard,
// long enough for a real model turn on a slow connection.
const INFERENCE_TIMEOUT_MS = 20_000;

function getBackgroundColor() {
  // Match tutorial.html's dark-mode palette to avoid a white flash before the
  // CSS media query kicks in.
  return nativeTheme && nativeTheme.shouldUseDarkColors ? "#1c1c1f" : "#f5f5f7";
}

// Center the window on whichever display currently holds the cursor, falling
// back to the primary display, so the tutorial opens where the user is looking.
function computeCenteredBounds() {
  let work = { x: 0, y: 0, width: 1280, height: 800 };
  try {
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point) || screen.getPrimaryDisplay();
    if (display && display.workArea) work = display.workArea;
  } catch {
    // screen.* can be unavailable very early — defaults above are fine.
  }
  const width = Math.min(DEFAULT_WIDTH, work.width);
  const height = Math.min(DEFAULT_HEIGHT, work.height);
  return {
    width,
    height,
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 2),
  };
}

module.exports = function initTutorial(ctx = {}) {
  let win = null;
  let ipcReady = false;
  // The single in-flight "Test the assistant" probe. Created with the IPC
  // handlers; aborted by `close()` so a dismissed tutorial never leaves a turn
  // running.
  let inferenceProbe = null;
  // Re-entrancy guard: when the tutorial's own language picker calls
  // ctx.setLang, the settings-controller effect fires syncLocalization
  // synchronously inside that call. The picker handler sends fresh state
  // itself right after, so the effect's invocation must skip to avoid a
  // duplicate state push. External language changes from Settings do not
  // set this flag, so their effect-driven syncLocalization sends once.
  let _langChangeFromPicker = false;

  function t(key) {
    return typeof ctx.t === "function" ? ctx.t(key) : key;
  }

  // What the test step may display: the configured model name and whether a
  // previous probe succeeded. Never the key or the relay URL.
  function inferenceInfo() {
    let info = {};
    try {
      if (typeof ctx.getInferenceInfo === "function") info = ctx.getInferenceInfo() || {};
    } catch (err) {
      console.warn("Clawd: tutorial getInferenceInfo failed:", err && err.message);
    }
    const model = typeof info.model === "string" && info.model.trim() ? info.model.trim() : "default";
    const verifiedAt = Number(info.verifiedAt);
    return {
      model,
      verifiedAt: Number.isFinite(verifiedAt) && verifiedAt > 0 ? Math.round(verifiedAt) : 0,
    };
  }

  // The full payload the renderer needs to draw every step. Pushed on load and
  // re-pushed after each agent action so step 2 reflects the new install state.
  function buildState() {
    let agents = { install: [], cleanup: [], active: [] };
    try {
      if (typeof ctx.getAgentOnboardingState === "function") {
        agents = ctx.getAgentOnboardingState() || agents;
      }
    } catch (err) {
      console.warn("Clawd: tutorial getAgentOnboardingState failed:", err && err.message);
    }
    return {
      i18n: typeof ctx.getI18n === "function" ? ctx.getI18n() : {},
      lang: typeof ctx.getLang === "function" ? ctx.getLang() : "en",
      langs: typeof ctx.getLangs === "function" ? ctx.getLangs() : [],
      heroSrc: typeof ctx.getHeroSrc === "function" ? ctx.getHeroSrc() : "",
      doneHeroSvg: typeof ctx.getDoneHeroSvg === "function" ? ctx.getDoneHeroSvg() : "",
      platform: process.platform,
      shortcuts: typeof ctx.getShortcutsSummary === "function" ? ctx.getShortcutsSummary() : [],
      agents,
      inference: inferenceInfo(),
    };
  }

  function sendState() {
    if (!win || win.isDestroyed()) return;
    if (!win.webContents || win.webContents.isDestroyed()) return;
    win.webContents.send("tutorial:state", buildState());
  }

  function applyTitleToWindow() {
    if (!win || win.isDestroyed() || typeof win.setTitle !== "function") return;
    win.setTitle(t("tutorialWindowTitle"));
  }

  // Centralized localization sync: native title + renderer state.
  // Called both by the external language effect (syncWindowTitles in
  // settings-effect-router via main.js) and by the tutorial:set-lang picker
  // handler. When the picker triggers ctx.setLang, the controller effect
  // fires this synchronously; the picker handler then calls this itself, so
  // the effect's call is suppressed by _langChangeFromPicker to avoid a
  // duplicate state push. External changes leave the flag false and sync once.
  function syncLocalization() {
    if (_langChangeFromPicker) return;
    applyTitleToWindow();
    sendState();
  }

  function applyZoom() {
    if (!win || win.isDestroyed() || !win.webContents) return;
    if (typeof ctx.getTextScale !== "function") return;
    let scale = 1;
    try {
      const v = Number(ctx.getTextScale());
      if (Number.isFinite(v) && v > 0) scale = Math.max(0.5, Math.min(3, v));
    } catch {}
    try { win.webContents.setZoomFactor(scale); } catch {}
  }

  // Only the tutorial's own renderer may spend a probe. The channel is a
  // narrow, side-effecting surface, so both the webContents identity and the
  // originating frame are checked; any other caller gets a generic failure.
  function isTrustedTutorialSender(event) {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
      return false;
    }
    if (!event || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (frame && typeof frame.url === "string" && frame.url) {
      try {
        const pathname = new URL(frame.url).pathname.replace(/\\/g, "/");
        if (!/\/tutorial\.html$/.test(pathname)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function createInferenceRunner() {
    return createInferenceProbe({
      timeoutMs: INFERENCE_TIMEOUT_MS,
      runTurn: (args, signal) => {
        if (typeof ctx.runInferenceTurn !== "function") {
          return { success: false, error: "inference probe not wired" };
        }
        return ctx.runInferenceTurn(args, signal);
      },
      getModel: () => inferenceInfo().model,
      onVerified: () => {
        // Success is the only thing that records a verification time. The
        // write belongs to the host's app prefs, not this window.
        if (typeof ctx.recordInferenceVerified === "function") ctx.recordInferenceVerified();
      },
    });
  }

  function registerIpcOnce() {
    if (ipcReady) return;
    ipcReady = true;
    if (!inferenceProbe) inferenceProbe = createInferenceRunner();
    // handle() throws if a stale handler lingers (tests/HMR) — clear first.
    ipcMain.removeHandler("tutorial:get-state");
    ipcMain.handle("tutorial:get-state", () => buildState());

    // One bounded, tool-free turn: returns { ok, model, latencyMs, error }.
    // The prompt and the engine's raw error text never cross this boundary.
    ipcMain.removeHandler("tutorial:test-inference");
    ipcMain.handle("tutorial:test-inference", async (event) => {
      if (!isTrustedTutorialSender(event)) {
        return { ok: false, model: inferenceInfo().model, latencyMs: 0, error: "unknown" };
      }
      return inferenceProbe.test();
    });

    ipcMain.removeHandler("tutorial:install-agent");
    ipcMain.handle("tutorial:install-agent", async (_e, agentId) => {
      const result = typeof ctx.installAgent === "function"
        ? await ctx.installAgent(agentId)
        : { status: "error", message: "install not wired" };
      sendState();
      return result;
    });

    ipcMain.removeHandler("tutorial:uninstall-agent");
    ipcMain.handle("tutorial:uninstall-agent", async (_e, agentId) => {
      const result = typeof ctx.uninstallAgent === "function"
        ? await ctx.uninstallAgent(agentId)
        : { status: "error", message: "uninstall not wired" };
      sendState();
      return result;
    });

    ipcMain.removeHandler("tutorial:register-shortcut");
    ipcMain.handle("tutorial:register-shortcut", async (_e, payload) => {
      const result = typeof ctx.registerShortcut === "function"
        ? await ctx.registerShortcut(payload)
        : { status: "error", message: "register shortcut not wired" };
      sendState();
      return result;
    });

    ipcMain.removeHandler("tutorial:reset-shortcut");
    ipcMain.handle("tutorial:reset-shortcut", async (_e, payload) => {
      const result = typeof ctx.resetShortcut === "function"
        ? await ctx.resetShortcut(payload)
        : { status: "error", message: "reset shortcut not wired" };
      sendState();
      return result;
    });

    ipcMain.removeAllListeners("tutorial:open-settings-tab");
    ipcMain.on("tutorial:open-settings-tab", (_e, tab) => {
      try { if (typeof ctx.openSettingsTab === "function") ctx.openSettingsTab(tab); } catch (err) {
        console.warn("Clawd: tutorial openSettingsTab failed:", err && err.message);
      }
    });

    ipcMain.removeAllListeners("tutorial:set-lang");
    ipcMain.on("tutorial:set-lang", (_e, value) => {
      // Setting the flag prevents the centralized syncLocalization (fired
      // synchronously by the settings-controller effect inside ctx.setLang)
      // from pushing state here — the handler sends once itself below.
      _langChangeFromPicker = true;
      try { if (typeof ctx.setLang === "function") ctx.setLang(value); } catch (err) {
        console.warn("Clawd: tutorial setLang failed:", err && err.message);
      }
      _langChangeFromPicker = false;
      // Re-push so the wizard re-renders in the newly chosen language.
      syncLocalization();
    });

    ipcMain.removeAllListeners("tutorial:open-shortcuts");
    ipcMain.on("tutorial:open-shortcuts", () => {
      try { if (typeof ctx.openSettingsTab === "function") ctx.openSettingsTab("shortcuts"); } catch (err) {
        console.warn("Clawd: tutorial open shortcuts failed:", err && err.message);
      }
    });

    ipcMain.removeAllListeners("tutorial:finish");
    ipcMain.on("tutorial:finish", () => {
      markSeen();
      close();
    });

    ipcMain.removeAllListeners("tutorial:mark-seen");
    ipcMain.on("tutorial:mark-seen", () => markSeen());
  }

  function markSeen() {
    try { if (typeof ctx.markTutorialSeen === "function") ctx.markTutorialSeen(); } catch (err) {
      console.warn("Clawd: tutorial markTutorialSeen failed:", err && err.message);
    }
  }

  function createWindow() {
    registerIpcOnce();
    const opts = {
      ...computeCenteredBounds(),
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      frame: true,
      transparent: false,
      resizable: true,
      minimizable: true,
      maximizable: false,
      skipTaskbar: false,
      alwaysOnTop: false,
      title: t("tutorialWindowTitle"),
      backgroundColor: getBackgroundColor(),
      webPreferences: {
        preload: path.join(__dirname, "preload-tutorial.js"),
        nodeIntegration: false,
        contextIsolation: true,
      },
    };
    if (ctx.iconPath) opts.icon = ctx.iconPath;

    win = new BrowserWindow(opts);
    win.setMenuBarVisibility(false);
    win.loadFile(path.join(__dirname, "tutorial.html"));
    win.webContents.once("did-finish-load", () => {
      applyZoom();
      applyTitleToWindow();
      sendState();
    });
    win.once("ready-to-show", () => {
      if (!win || win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    // Any dismissal — Finish, Skip, or the OS window close button — counts as
    // "seen", so the tutorial never auto-reopens once the user has closed it.
    win.on("close", () => {
      // The window is going away; no probe it started may keep spending the
      // user's quota. `cancel()` is the probe's only public abort handle.
      if (inferenceProbe) inferenceProbe.cancel();
      markSeen();
    });
    win.on("closed", () => {
      win = null;
    });
    return win;
  }

  function open() {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      applyTitleToWindow();
      sendState();
      return win;
    }
    return createWindow();
  }

  function close() {
    if (win && !win.isDestroyed()) win.close();
  }

  function syncThemeBackground() {
    if (!win || win.isDestroyed()) return;
    win.setBackgroundColor(getBackgroundColor());
  }
  if (nativeTheme && typeof nativeTheme.on === "function") {
    nativeTheme.on("updated", syncThemeBackground);
  }

  return {
    open,
    close,
    sendState,
    applyTitleToWindow,
    syncLocalization,
    getWindow: () => win,
  };
};
