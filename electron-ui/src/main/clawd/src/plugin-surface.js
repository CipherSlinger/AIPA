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
const isLinux = process.platform === "linux";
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

// Desktop widgets are the same plugin page in a small floating frame. They
// use the *same* preload, page and capability relay as a plugin surface, so
// the `aipa-plugin:` isolation and the manifest permission gate are unchanged.
// The always-on-top level is deliberately calmer than the surfaces'
// "pop-up-menu": a widget floats over normal windows, not over menus.
const WIDGET_TOPMOST_LEVEL = "floating";
const WIDGET_MIN_WIDTH = 220;
const WIDGET_MIN_HEIGHT = 180;
const WIDGET_MAX_WIDTH = 1600;
const WIDGET_MAX_HEIGHT = 1400;
const WIDGET_DEFAULT_WIDTH = 420;
const WIDGET_DEFAULT_HEIGHT = 520;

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

function initPluginSurface(ctx) {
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
  /**
   * pluginId -> widget entry. A plugin can have both a full surface and a
   * desktop widget; both are found by `senderEntry` through the webContents
   * identity, so the bridge answers whichever window made the call.
   */
  const widgets = new Map();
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
    for (const [pluginId, entry] of widgets) {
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
      // A plugin PAGE opens in front (moveTop) but is not pinned topmost: like
      // any page it must yield to the app the user switches to. Widgets are a
      // different path and keep their floating band (see revealWidget).
      win.moveTop();
    } catch (err) {
      console.warn("Clawd: plugin surface could not reveal:", err && err.message);
      return;
    }
    // Re-applies visibility to the PET and its bubbles only; the plugin page is
    // not in that list, so this does not re-top it.
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  // ── Desktop widgets ──────────────────────────────────────────────────────
  // A widget is a plugin surface in a small floating frame. It shares the
  // preload, the page and every IPC path below; only geometry, focus policy,
  // opacity and the chrome differ.
  function widgetAlive(pluginId) {
    const entry = widgets.get(pluginId);
    return !!(entry && entry.win && !entry.win.isDestroyed());
  }

  function clampNumber(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /**
   * Reveal a widget without taking focus. A widget is already always-on-top;
   * showing it inactive keeps the user's current window focused, which is the
   * whole point of a background desktop widget.
   */
  function revealWidget(entry) {
    const win = entry.win;
    if (!win || win.isDestroyed() || win.isVisible()) return;
    try {
      win.showInactive();
    } catch (err) {
      console.warn("Clawd: desktop widget could not reveal:", err && err.message);
      return;
    }
    try { win.setAlwaysOnTop(true, WIDGET_TOPMOST_LEVEL); } catch { /* not fatal */ }
  }

  function sendWidgetConfig(entry) {
    const win = entry && entry.win;
    if (!win || win.isDestroyed()) return;
    let opacity = 1;
    try { opacity = win.getOpacity(); } catch { /* unsupported platform */ }
    try {
      win.webContents.send("plugin-surface-widget-config", {
        locked: entry.locked === true,
        focusOnHover: entry.focusOnHover !== false,
        opacity: opacity,
      });
    } catch {
      // The window went away between the guard and the send.
    }
  }

  function closeWidgetEntry(entry) {
    if (!entry) return;
    if (widgets.get(entry.pluginId) === entry) widgets.delete(entry.pluginId);
    if (entry.revealTimer) {
      clearTimeout(entry.revealTimer);
      entry.revealTimer = null;
    }
    if (entry.win && !entry.win.isDestroyed()) {
      try { entry.win.destroy(); } catch (err) {
        console.warn("Clawd: desktop widget destroy failed:", err && err.message);
      }
    }
  }

  /**
   * Create (or return) the widget window for one plugin.
   *
   * `options` is the validated persisted state from `desktop-widgets.ts`:
   * geometry, opacity, focus policy, lock, plus callbacks for move/resize/
   * close/menu. Main never trusts the page for any of it; the id is checked
   * against the nav-plugin scan before a window exists.
   */
  function openWidget(pluginId, options) {
    if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) return null;
    const plugin = pluginFor(pluginId);
    if (!plugin || !plugin.entryPath || typeof pluginUrl !== "function") return null;

    const existing = widgets.get(pluginId);
    if (existing && existing.win && !existing.win.isDestroyed()) return existing.win;

    const opts = options && typeof options === "object" ? options : {};
    const width = clampNumber(
      Number.isFinite(opts.width) ? Math.round(opts.width) : WIDGET_DEFAULT_WIDTH,
      WIDGET_MIN_WIDTH, WIDGET_MAX_WIDTH);
    const height = clampNumber(
      Number.isFinite(opts.height) ? Math.round(opts.height) : WIDGET_DEFAULT_HEIGHT,
      WIDGET_MIN_HEIGHT, WIDGET_MAX_HEIGHT);
    const hasX = Number.isFinite(opts.x);
    const hasY = Number.isFinite(opts.y);

    let win;
    try {
      win = new BrowserWindow({
        ...(hasX ? { x: Math.round(opts.x) } : {}),
        ...(hasY ? { y: Math.round(opts.y) } : {}),
        width: width,
        height: height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        alwaysOnTop: true,
        // "Locked" means fixed completely: no move and no resize. A widget
        // created with `locked: true` (an old store, or a restored state)
        // starts non-resizable as well as non-movable.
        resizable: opts.locked !== true,
        minWidth: Math.min(WIDGET_MIN_WIDTH, width),
        minHeight: Math.min(WIDGET_MIN_HEIGHT, height),
        movable: opts.locked !== true,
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
      console.warn("Clawd: desktop widget window creation failed:", err && err.message);
      return null;
    }

    const entry = {
      kind: "widget",
      pluginId: pluginId,
      win: win,
      ready: false,
      revealTimer: null,
      overlay: false,
      locked: opts.locked === true,
      focusOnHover: opts.focusOnHover !== false,
      onMoved: typeof opts.onMoved === "function" ? opts.onMoved : null,
      onResized: typeof opts.onResized === "function" ? opts.onResized : null,
      onClosed: typeof opts.onClosed === "function" ? opts.onClosed : null,
      onMenu: typeof opts.onMenu === "function" ? opts.onMenu : null,
    };
    widgets.set(pluginId, entry);

    try {
      win.setOpacity(clampNumber(
        Number.isFinite(opts.opacity) ? opts.opacity : 1, 0.3, 1));
    } catch { /* opacity is unsupported on some Linux composers */ }
    try { win.setAlwaysOnTop(true, WIDGET_TOPMOST_LEVEL); } catch { /* not fatal */ }
    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }

    win.webContents.on("did-finish-load", () => sendShow(entry, pluginId, plugin));
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      console.warn("Clawd: desktop widget failed to load:", pluginId);
      closeWidgetEntry(entry);
    });
    win.webContents.on("render-process-gone", () => closeWidgetEntry(entry));
    // A right-click on the page around the plugin (the grip is the reliable
    // spot; the plugin's own document is cross-origin and cannot reach this)
    // asks the host for the native settings menu.
    win.webContents.on("context-menu", () => {
      if (entry.onMenu) { try { entry.onMenu(); } catch { /* the host is gone */ } }
    });

    // Escape removes the widget, except while the plugin has a modal or the
    // host's model menu is open — the same rule the full surface uses.
    win.webContents.on("before-input-event", (event, input) => {
      if (!input || input.type !== "keyDown" || input.key !== "Escape" || input.isAutoRepeat) return;
      if (entry.overlay) {
        event.preventDefault();
        try { win.webContents.send("plugin-surface-dismiss-overlay"); } catch { /* gone */ }
        return;
      }
      windowHasOverlay(win).then((overlay) => {
        if (!overlay && !win.isDestroyed()) closeWidgetEntry(entry);
      }).catch(() => { /* the window may be gone */ });
    });

    win.on("moved", () => {
      if (!entry.onMoved || win.isDestroyed()) return;
      try { entry.onMoved(win.getBounds()); } catch { /* the host is gone */ }
    });
    win.on("resized", () => {
      if (!entry.onResized || win.isDestroyed()) return;
      try { entry.onResized(win.getBounds()); } catch { /* the host is gone */ }
    });
    win.on("closed", () => {
      if (widgets.get(pluginId) === entry) widgets.delete(pluginId);
      if (entry.onClosed) {
        try { entry.onClosed(); } catch { /* the host is gone */ }
      }
    });

    win.loadFile(path.join(__dirname, "plugin-surface.html"), {
      query: { plugin: pluginId, widget: "1" },
    });

    const timer = setTimeout(() => {
      if (!entry.ready) {
        console.warn("Clawd: desktop widget never reported ready:", pluginId);
        closeWidgetEntry(entry);
      }
    }, REVEAL_TIMEOUT_MS);
    timer.unref?.();
    entry.revealTimer = timer;

    return win;
  }

  function closeWidget(pluginId) {
    const entry = widgets.get(pluginId);
    if (!entry) return;
    closeWidgetEntry(entry);
  }

  function focusWidget(pluginId) {
    const entry = widgets.get(pluginId);
    if (!entry || !entry.win || entry.win.isDestroyed()) return false;
    try {
      entry.win.show();
      entry.win.focus();
      entry.win.moveTop();
      entry.win.setAlwaysOnTop(true, WIDGET_TOPMOST_LEVEL);
    } catch (err) {
      console.warn("Clawd: desktop widget could not focus:", err && err.message);
      return false;
    }
    return true;
  }

  function applyWidgetConfig(pluginId, config) {
    const entry = widgets.get(pluginId);
    if (!entry || !entry.win || entry.win.isDestroyed()) return false;
    const next = config && typeof config === "object" ? config : {};
    if (Number.isFinite(next.opacity)) {
      try { entry.win.setOpacity(clampNumber(next.opacity, 0.3, 1)); } catch { /* unsupported */ }
    }
    if (typeof next.locked === "boolean") {
      entry.locked = next.locked;
      // The menu's one "Lock position & size" check toggles both axes of
      // freedom together.
      try { entry.win.setMovable(!entry.locked); } catch { /* not fatal */ }
      try { entry.win.setResizable(!entry.locked); } catch { /* not fatal */ }
    }
    if (typeof next.focusOnHover === "boolean") {
      entry.focusOnHover = next.focusOnHover;
    }
    sendWidgetConfig(entry);
    return true;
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
        // The same page serves both windows. In widget mode it hides the
        // surface row, draws the always-visible grip and follows the lock.
        widget: entry.kind === "widget",
        locked: entry.locked === true,
        focusOnHover: entry.focusOnHover !== false,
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
        // Raise within the normal band on re-open; never re-enter topmost.
        existing.win.moveTop();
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
        // A plugin PAGE is a page, not a pinned desktop widget. Keep it in the
        // normal band so it goes behind another application on switch. The
        // widget path above (openWidget) deliberately stays alwaysOnTop.
        alwaysOnTop: false,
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

    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }
    // No guardAlwaysOnTop for the page path: re-topping on every loss is the
    // behaviour being removed. Pinned widgets keep their own topmost calls.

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
    if (found.entry.kind === "widget") {
      revealWidget(found.entry);
      sendWidgetConfig(found.entry);
      return;
    }
    reveal(found.entry);
  };

  const handleClose = (event) => {
    const found = senderEntry(event);
    if (!found) return;
    if (found.entry.kind === "widget") {
      closeWidgetEntry(found.entry);
      return;
    }
    close(found.pluginId);
  };

  /**
   * Pointer entry on a widget. With `focusOnHover` on, this raises and focuses
   * it; with it off the message is ignored, so a widget that is only being read
   * never steals the keyboard. The page sends this from its grip and its
   * document; the policy lives here, not in the page.
   */
  const handleWidgetHover = (event) => {
    const found = senderEntry(event);
    if (!found || found.entry.kind !== "widget") return;
    if (found.entry.focusOnHover === false) return;
    const win = found.entry.win;
    if (!win || win.isDestroyed()) return;
    try {
      win.moveTop();
      win.focus();
    } catch { /* the window may be gone mid-hover */ }
  };

  /** The widget page's grip asks the host to pop up its native settings menu. */
  const handleWidgetMenu = (event) => {
    const found = senderEntry(event);
    if (!found || found.entry.kind !== "widget") return;
    if (found.entry.onMenu) {
      try { found.entry.onMenu(); } catch { /* the host is gone */ }
    }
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
  ipcMain.on("plugin-surface-widget-hover", handleWidgetHover);
  ipcMain.on("plugin-surface-widget-menu", handleWidgetMenu);
  ipcMain.handle("plugin-surface:describe", handleDescribe);
  ipcMain.handle("plugin-surface:ai:generate", handleAiGenerate);
  ipcMain.handle("plugin-surface:ai:abort", handleAiAbort);

  function cleanup() {
    for (const pluginId of Array.from(windows.keys())) close(pluginId);
    // A widget destroyed by a pet restart (not an app quit) must keep its
    // persisted state. Nulling the callback is what tells desktop-widgets this
    // close was not the user's removal.
    for (const pluginId of Array.from(widgets.keys())) {
      const entry = widgets.get(pluginId);
      if (entry) {
        entry.onClosed = null;
        entry.onMoved = null;
        entry.onResized = null;
        entry.onMenu = null;
      }
      closeWidget(pluginId);
    }
    ipcMain.removeListener("plugin-surface-ready", handleReady);
    ipcMain.removeListener("plugin-surface-close", handleClose);
    ipcMain.removeListener("plugin-surface-overlay", handleOverlay);
    ipcMain.removeListener("plugin-surface-open-plugin", handleOpenPlugin);
    ipcMain.removeListener("plugin-surface-widget-hover", handleWidgetHover);
    ipcMain.removeListener("plugin-surface-widget-menu", handleWidgetMenu);
    ipcMain.removeHandler("plugin-surface:describe");
    ipcMain.removeHandler("plugin-surface:ai:generate");
    ipcMain.removeHandler("plugin-surface:ai:abort");
    activeInstance = null;
    try { delete globalThis.__aipaPluginSurface; } catch { /* frozen */ }
  }

  const api = {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: (pluginId) => {
      const entry = windows.get(pluginId);
      return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
    },
    listOpen: () => Array.from(windows.keys()),

    // Desktop widgets. The widget windows live in this same manager so they
    // inherit the bridge, the permission relay and the per-plugin identity.
    openWidget,
    closeWidget,
    focusWidget,
    applyWidgetConfig,
    isWidgetOpen: (pluginId) => widgetAlive(pluginId),
    getWidgetWindow: (pluginId) => {
      const entry = widgets.get(pluginId);
      return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
    },
    reloadWidget: (pluginId) => {
      const entry = widgets.get(pluginId);
      if (!entry || !entry.win || entry.win.isDestroyed()) return false;
      try {
        entry.win.webContents.reload();
        return true;
      } catch {
        return false;
      }
    },
    listWidgets: () => Array.from(widgets.keys()),
  };

  activeInstance = api;
  try { globalThis.__aipaPluginSurface = api; } catch { /* frozen */ }
  return api;
}

// The factory keeps the instance; desktop-widgets restores persisted widgets
// through it without importing the factory's closures.
let activeInstance = null;
module.exports = initPluginSurface;
module.exports.getActive = () => activeInstance;
