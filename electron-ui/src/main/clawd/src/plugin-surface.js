/**
 * plugin-surface.js — one standalone window per nav plugin.
 *
 * The pet's other surfaces are built from the menu's panel modules. A nav
 * plugin is different: it is a complete page (the Work Calendar is four
 * thousand lines with eight tabs), so this window hosts the plugin's own
 * `index.html` in an iframe and mirrors the `postMessage` bridge the main
 * window's PluginHostView implements. The same manifest permission table is
 * enforced twice — once in the window's preload, and again here for the one
 * capability whose event stream has to be relayed (`ai.generate`); every other
 * channel is the existing `plugin:*` handler, which already re-checks the
 * manifest.
 *
 * One window per plugin id. Reopening focuses the existing window instead of
 * stacking a second one. Closing destroys it. Escape closes it — unless the
 * plugin has a modal or popover open, in which case Escape is left to the
 * plugin, which is what its own document listener expects.
 *
 * The window never creates the AIPA main window: every path through this
 * module is the plugin page, the host bridge, or the existing plugin IPC.
 */
const { BrowserWindow, ipcMain } = require("electron");
const path = require("path");

const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const isLinux = process.platform === "linux";
const WIN_TOPMOST_LEVEL = "pop-up-menu";
const LINUX_WINDOW_TYPE = "toolbar";

// The plate is the same instrument silhouette as the pet's surfaces; the
// window is wider because the plugin is a working page, not a 550px lane.
const WIDTH = 1040;
const HEIGHT = 760;
const MIN_WIDTH = 720;
const MIN_HEIGHT = 520;
const EDGE_MARGIN = 10;
const PET_GAP = 12;
const REVEAL_TIMEOUT_MS = 6000;

const PLUGIN_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

// A standalone pet build may not ship AIPA's plugin modules. Everything is
// looked up lazily and a missing module simply means "no plugin surfaces",
// never a crash on the pet's boot path.
function loadOptional(modulePath, exportName) {
  try {
    const mod = require(modulePath);
    return mod && typeof mod[exportName] === "function" ? mod[exportName] : null;
  } catch {
    return null;
  }
}

function clampAxis(value, areaStart, areaSize, size) {
  const min = areaStart + EDGE_MARGIN;
  const max = areaStart + areaSize - size - EDGE_MARGIN;
  if (max < min) {
    return areaStart + Math.round(Math.min(EDGE_MARGIN, Math.max(0, areaSize - size) / 2));
  }
  return Math.round(Math.max(min, Math.min(max, value)));
}

module.exports = function initPluginSurface(ctx) {
  const listPlugins = loadOptional("../../plugins/nav-plugin-manager", "listNavPlugins");
  const pluginUrl = loadOptional("../../plugins/plugin-url", "pluginUrl");
  const startPluginAi = loadOptional("../../plugins/plugin-services", "startPluginAi");
  const abortPluginAi = loadOptional("../../plugins/plugin-services", "abortPluginAi");
  const getPluginAiModel = loadOptional("../../plugins/plugin-services", "getPluginAiModel");
  const getApiKey = loadOptional("../../config/config-manager", "getApiKey");
  const raiseAttention = loadOptional("../../clawd-attention", "raiseAttention");
  const getClawdLanguage = loadOptional("../../clawd-integration", "getClawdLanguage");

  /** pluginId -> { win, ready, revealTimer } */
  const windows = new Map();
  // AI jobs the user stopped. Their terminal error is an acknowledgement, not
  // a failure, exactly like the renderer's plugin jobs.
  const stoppedJobs = new Set();

  function pluginFor(pluginId) {
    if (!listPlugins || typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) return null;
    try {
      const plugins = listPlugins();
      if (!Array.isArray(plugins)) return null;
      return plugins.find((p) => p && p.manifest && p.manifest.id === pluginId && p.valid !== false) || null;
    } catch {
      return null;
    }
  }

  function permissionsFor(plugin) {
    return plugin && plugin.manifest && Array.isArray(plugin.manifest.permissions)
      ? plugin.manifest.permissions
      : [];
  }

  function locale() {
    let lang = "en";
    try {
      if (typeof getClawdLanguage === "function") lang = getClawdLanguage() || "en";
    } catch { /* the pet may be shutting down */ }
    return typeof lang === "string" && lang ? lang : "en";
  }

  function pluginLabel(plugin) {
    const manifest = plugin && plugin.manifest ? plugin.manifest : {};
    return locale().indexOf("zh") === 0
      ? (manifest.name || manifest.id || "")
      : (manifest.nameEn || manifest.name || manifest.id || "");
  }

  function pluginLang(lang) {
    // The plugin is bilingual with zh/en; Korean falls back to English rather
    // than rendering Chinese to a Korean reader.
    return typeof lang === "string" && lang.indexOf("zh") === 0 ? "zh-CN" : "en";
  }

  function isOpen(pluginId) {
    const entry = windows.get(pluginId);
    return !!(entry && entry.win && !entry.win.isDestroyed() && entry.win.isVisible());
  }

  function senderEntry(event) {
    for (const [pluginId, entry] of windows) {
      if (entry.win && !entry.win.isDestroyed() && event.sender === entry.win.webContents) {
        return { pluginId, entry };
      }
    }
    return null;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /**
   * Place the working page beside the pet when the display has room, then
   * clamp it into the work area. The window is large enough that a 1366px
   * display will put it over the pet; that is why the clamp, not the anchor,
   * decides the final x.
   */
  function computeBounds() {
    const petBounds = ctx.win && !ctx.win.isDestroyed() ? ctx.win.getBounds() : null;
    let fallbackArea = { x: 0, y: 0, width: 1280, height: 800 };
    try {
      const area = ctx.getNearestWorkArea(0, 0);
      if (area && area.width > 0) fallbackArea = area;
    } catch { /* keep the default */ }

    let petRight = null;
    let petLeft = null;
    let petTop = null;
    if (petBounds) {
      const hit = typeof ctx.getHitRectScreen === "function" ? ctx.getHitRectScreen(petBounds) : null;
      petRight = hit ? Math.round(hit.right) : Math.round(petBounds.x + petBounds.width);
      petLeft = hit ? Math.round(hit.left) : Math.round(petBounds.x);
      petTop = hit ? Math.round(hit.top) : Math.round(petBounds.y);
    }

    const area = petRight != null
      ? ctx.getNearestWorkArea(petRight, petTop)
      : fallbackArea;
    const width = clamp(WIDTH, Math.min(MIN_WIDTH, Math.max(480, area.width - EDGE_MARGIN * 2)),
      Math.max(480, area.width - EDGE_MARGIN * 2));
    const height = clamp(HEIGHT, Math.min(MIN_HEIGHT, Math.max(420, area.height - EDGE_MARGIN * 2)),
      Math.max(420, area.height - EDGE_MARGIN * 2));

    let x;
    const rightRoom = area.x + area.width - EDGE_MARGIN;
    const leftRoom = area.x + EDGE_MARGIN;
    if (petRight != null && petRight + PET_GAP + width <= rightRoom) {
      x = petRight + PET_GAP;
    } else if (petLeft != null && petLeft - PET_GAP - width >= leftRoom) {
      x = petLeft - PET_GAP - width;
    } else {
      x = area.x + Math.round((area.width - width) / 2);
    }
    const y = petTop != null ? petTop : area.y + Math.round((area.height - height) / 2);

    return {
      x: clampAxis(x, area.x, area.width, width),
      y: clampAxis(y, area.y, area.height, height),
      width: width,
      height: height,
    };
  }

  function reveal(entry) {
    const win = entry.win;
    if (!win || win.isDestroyed() || win.isVisible()) return;
    if (typeof ctx.hideFromTaskbar === "function") ctx.hideFromTaskbar(win);
    try {
      win.show();
      win.focus();
      win.moveTop();
    } catch (err) {
      console.warn("Clawd: plugin surface could not reveal:", err && err.message);
      return;
    }
    if (isWin) {
      try { win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL); } catch { /* not fatal */ }
    }
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  /**
   * True when an overlay should consume Escape: the plugin's own modal or
   * popover (both live in `#overlay-root`), or the host's work-model menu in
   * the surface row. Escape belongs to that overlay, not to the window. A page
   * that has not painted yet counts as "no overlay" and closes the window.
   */
  function windowHasOverlay(win) {
    let top = Promise.resolve(false);
    try {
      top = Promise.resolve(win.webContents.executeJavaScript(
        "!!document.querySelector('.model-menu')",
        true
      )).then((value) => value === true).catch(() => false);
    } catch { /* the top page may be navigating */ }

    let child = Promise.resolve(false);
    try {
      const frames = win.webContents.mainFrame.frames || [];
      const frame = frames.find((f) => String(f.url || "").startsWith("aipa-plugin:"));
      if (frame) {
        child = Promise.resolve(frame.executeJavaScript(
          "(() => { const r = document.getElementById('overlay-root'); return !!(r && r.childElementCount > 0); })()",
          true
        )).then((value) => value === true).catch(() => false);
      }
    } catch { /* the child frame may be gone */ }

    return Promise.all([top, child]).then(([a, b]) => a || b);
  }

  function sendShow(entry, pluginId, plugin) {
    const win = entry.win;
    if (!win || win.isDestroyed()) return;
    let base = {};
    try {
      base = typeof ctx.getPayload === "function" ? (ctx.getPayload() || {}) : {};
    } catch (err) {
      console.warn("Clawd: plugin surface payload failed:", err && err.message);
    }
    const lang = typeof base.lang === "string" ? base.lang : "en";
    const url = pluginUrl(pluginId, plugin.entryPath);
    try {
      win.webContents.send("plugin-surface-show", {
        pluginId: pluginId,
        name: pluginLabel(plugin),
        url: url,
        lang: lang,
        mode: base.mode === "light" ? "light" : "dark",
      });
    } catch {
      // The window went away between the guard and the send.
    }
  }

  function open(pluginId) {
    if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) return false;
    const plugin = pluginFor(pluginId);
    if (!plugin || !plugin.entryPath || typeof pluginUrl !== "function") return false;

    const existing = windows.get(pluginId);
    if (existing && existing.win && !existing.win.isDestroyed()) {
      if (!existing.ready) return true;
      try {
        existing.win.show();
        existing.win.focus();
        existing.win.moveTop();
        if (isWin) existing.win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      } catch (err) {
        console.warn("Clawd: plugin surface could not focus:", err && err.message);
      }
      return true;
    }

    if (!ctx.win || ctx.win.isDestroyed()) return false;

    const bounds = computeBounds();
    let win;
    try {
      win = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        alwaysOnTop: !isMac,
        resizable: true,
        minWidth: Math.min(MIN_WIDTH, bounds.width),
        minHeight: Math.min(MIN_HEIGHT, bounds.height),
        movable: true,
        // Skip-taskbar plus minimizable would leave the page with no way back.
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        focusable: true,
        ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
        ...(isMac ? { type: "panel", roundedCorners: false } : {}),
        webPreferences: {
          preload: path.join(__dirname, "preload-plugin-surface.js"),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.warn("Clawd: plugin surface window creation failed:", err && err.message);
      return false;
    }

    const entry = { win: win, ready: false, revealTimer: null, overlay: false };
    windows.set(pluginId, entry);

    if (isWin) {
      try { win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL); } catch { /* not fatal */ }
    }
    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }
    if (typeof ctx.guardAlwaysOnTop === "function") ctx.guardAlwaysOnTop(win);

    win.webContents.once("did-finish-load", () => sendShow(entry, pluginId, plugin));
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      console.warn("Clawd: plugin surface failed to load:", pluginId);
      close(pluginId);
    });
    win.webContents.on("render-process-gone", () => close(pluginId));

    // Escape closes the window, except while the plugin is showing a modal or
    // popover: there, the plugin's own document listener owns the key.
    win.webContents.on("before-input-event", (event, input) => {
      if (!input || input.type !== "keyDown" || input.key !== "Escape" || input.isAutoRepeat) return;
      // The host's own overlay (the work-model menu) is known synchronously.
      // Stop the key here and let the page close the menu, or the same
      // keystroke would both close the menu and destroy the window.
      const current = windows.get(pluginId);
      if (current && current.overlay) {
        event.preventDefault();
        try { win.webContents.send("plugin-surface-dismiss-overlay"); } catch { /* gone */ }
        return;
      }
      windowHasOverlay(win).then((overlay) => {
        if (!overlay && !win.isDestroyed()) close(pluginId);
      }).catch(() => { /* the window may be gone */ });
    });

    win.on("closed", () => {
      const current = windows.get(pluginId);
      if (current && current.win === win) windows.delete(pluginId);
    });

    win.loadFile(path.join(__dirname, "plugin-surface.html"), {
      query: { plugin: pluginId },
    });

    const timer = setTimeout(() => {
      if (!entry.ready) {
        console.warn("Clawd: plugin surface never reported ready:", pluginId);
        close(pluginId);
      }
    }, REVEAL_TIMEOUT_MS);
    timer.unref?.();
    entry.revealTimer = timer;

    return true;
  }

  /** Destroy a plugin window. `pluginId` may be omitted (cleanup). */
  function close(pluginId) {
    const entry = pluginId ? windows.get(pluginId) : null;
    if (pluginId) windows.delete(pluginId);
    if (!entry) return;
    if (entry.revealTimer) {
      clearTimeout(entry.revealTimer);
      entry.revealTimer = null;
    }
    if (entry.win && !entry.win.isDestroyed()) {
      try { entry.win.destroy(); } catch (err) {
        console.warn("Clawd: plugin surface destroy failed:", err && err.message);
      }
    }
  }

  // ── IPC: the window's own lifecycle ──────────────────────────────────────
  const handleReady = (event) => {
    const found = senderEntry(event);
    if (!found) return;
    found.entry.ready = true;
    if (found.entry.revealTimer) {
      clearTimeout(found.entry.revealTimer);
      found.entry.revealTimer = null;
    }
    reveal(found.entry);
  };

  const handleClose = (event) => {
    const found = senderEntry(event);
    if (!found) return;
    close(found.pluginId);
  };

  const handleOverlay = (event, open) => {
    const found = senderEntry(event);
    if (!found) return;
    found.entry.overlay = open === true;
  };

  const handleOpenPlugin = (event, targetId) => {
    if (!senderEntry(event)) return;
    if (typeof targetId !== "string" || !PLUGIN_ID_RE.test(targetId)) return;
    open(targetId);
  };

  // ── IPC: the capability relay ────────────────────────────────────────────
  /**
   * The descriptor is what the preload gates against. It is answered for the
   * sender's window only, so the id and permissions cannot be chosen by the
   * page.
   */
  const handleDescribe = (event) => {
    const found = senderEntry(event);
    if (!found) return null;
    const plugin = pluginFor(found.pluginId);
    if (!plugin) return null;
    return {
      id: plugin.manifest.id,
      name: pluginLabel(plugin),
      permissions: permissionsFor(plugin).slice(),
    };
  };

  function requireAi(pluginId) {
    const plugin = pluginFor(pluginId);
    if (!plugin) throw new Error("[unknown_plugin] Unknown plugin: " + pluginId);
    if (permissionsFor(plugin).indexOf("ai") === -1) {
      throw new Error('[permission_denied] Plugin ' + pluginId + ' lacks "ai" permission');
    }
    return plugin;
  }

  /**
   * `ai.generate` for a pet-only boot. The main window's handler streams via
   * the renderer's live window; there is no such window here, so the same
   * `startPluginAi` runs in main and the events are addressed to this window.
   */
  const handleAiGenerate = async (event, args) => {
    const found = senderEntry(event);
    if (!found) throw new Error("[unknown_sender] Not a plugin surface window");
    const pluginId = found.pluginId;
    const plugin = requireAi(pluginId);
    if (typeof startPluginAi !== "function") throw new Error("[ai_unavailable] AI runner is not available");

    const record = args && typeof args === "object" ? args : {};
    const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
    if (!requestId) throw new Error("[invalid_request] requestId is required");
    const prompt = typeof record.prompt === "string" ? record.prompt : "";
    if (!prompt.trim()) throw new Error("[invalid_request] prompt is required");
    const instructions = typeof record.instructions === "string" ? record.instructions : undefined;
    const model = typeof record.model === "string" ? record.model.trim() : "";
    const effectiveModel = model || (typeof getPluginAiModel === "function"
      ? (getPluginAiModel(pluginId).model || "")
      : "");
    const scopedId = pluginId + ":" + requestId;
    const win = found.entry.win;

    const sendEvent = (payload) => {
      if (!win || win.isDestroyed()) return;
      try { win.webContents.send("plugin-surface:ai:event", payload); } catch { /* gone */ }
    };

    await startPluginAi({
      requestId: scopedId,
      prompt: prompt,
      instructions: instructions,
      model: effectiveModel || undefined,
      apiKey: typeof getApiKey === "function" ? (getApiKey() || undefined) : undefined,
    }, (ev) => {
      sendEvent({ ...ev, pluginId: pluginId, requestId: requestId });
      if (ev.type === "done") {
        stoppedJobs.delete(scopedId);
        if (typeof raiseAttention === "function") {
          raiseAttention({ kind: "plugin-done", pluginId: pluginId, detail: pluginLabel(plugin) });
        }
      } else if (ev.type === "error" && !stoppedJobs.delete(scopedId)) {
        if (typeof raiseAttention === "function") {
          raiseAttention({ kind: "failed", pluginId: pluginId, detail: pluginLabel(plugin) });
        }
      }
    });
    return { started: true };
  };

  const handleAiAbort = (event, args) => {
    const found = senderEntry(event);
    if (!found) return false;
    const pluginId = found.pluginId;
    requireAi(pluginId);
    const record = args && typeof args === "object" ? args : {};
    const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
    if (!requestId) return false;
    const scopedId = pluginId + ":" + requestId;
    stoppedJobs.add(scopedId);
    if (typeof abortPluginAi === "function") abortPluginAi(scopedId);
    return true;
  };

  ipcMain.on("plugin-surface-ready", handleReady);
  ipcMain.on("plugin-surface-close", handleClose);
  ipcMain.on("plugin-surface-overlay", handleOverlay);
  ipcMain.on("plugin-surface-open-plugin", handleOpenPlugin);
  ipcMain.handle("plugin-surface:describe", handleDescribe);
  ipcMain.handle("plugin-surface:ai:generate", handleAiGenerate);
  ipcMain.handle("plugin-surface:ai:abort", handleAiAbort);

  function cleanup() {
    for (const pluginId of Array.from(windows.keys())) close(pluginId);
    ipcMain.removeListener("plugin-surface-ready", handleReady);
    ipcMain.removeListener("plugin-surface-close", handleClose);
    ipcMain.removeListener("plugin-surface-overlay", handleOverlay);
    ipcMain.removeListener("plugin-surface-open-plugin", handleOpenPlugin);
    ipcMain.removeHandler("plugin-surface:describe");
    ipcMain.removeHandler("plugin-surface:ai:generate");
    ipcMain.removeHandler("plugin-surface:ai:abort");
  }

  return {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: (pluginId) => {
      const entry = windows.get(pluginId);
      return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
    },
    listOpen: () => Array.from(windows.keys()),
  };
};
