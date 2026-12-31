/**
 * pet-surface.js — one standalone window per pet surface.
 *
 * Contract AH: the ring is a menu. Choosing a row opens that surface as its
 * own window, drawn in the same visual language, and the menu closes. The
 * ten panel modules and the five nested ones already know how to mount
 * themselves with `(hostEl, api)`; this manager is the window side of that
 * seam. It owns geometry, focus, the reveal handshake and the panel-specific
 * host registrations. The page (pet-surface.html) owns one mount and one
 * height report; the panel module is never rewritten.
 *
 * One window per surface id. Reopening focuses the existing window instead of
 * stacking a second one. Closing destroys the window: a hidden window would
 * keep a GPU-backed surface (and its IPC listeners) alive for every surface
 * the user ever opened.
 *
 * Unlike the menu, a surface does not close on blur: the user may keep
 * several open at once. Escape (through the panel's own close, or the page's
 * fallback) and the panel's close() are the ways out.
 */
const { BrowserWindow, ipcMain, session } = require("electron");
const path = require("path");

// The plate is the menu's hosted lane, standalone: 550 wide. The window is
// wider by a transparent gutter on each side, so the plate's layered shadow
// can fall away outside its silhouette; the plate's width is what reads as the
// instrument, and every surface shares it. Height follows the panel's
// reportHeight, clamped to a sensible band and to the work area.
const PLATE_WIDTH = 550;
const SHADOW_PAD = 18;
const WIDTH = PLATE_WIDTH + SHADOW_PAD * 2;
const MIN_HEIGHT = 260;
const MAX_HEIGHT = 720;
const EDGE_MARGIN = 8;

// The organisation surface is not a plate: it is the chart. It reports both a
// natural width and a height and gets its own envelope, keyed on `id === "org"`
// alone. The ceiling is the smaller of a fixed box and 90% of the work area, so
// a normal company tree opens whole; only a tree that genuinely exceeds the
// ceiling falls back to the page's scale-to-fit / scroll.
const ORG_MIN_WIDTH = 720;
const ORG_MIN_HEIGHT = 520;
const ORG_MAX_WIDTH = 1400;
const ORG_MAX_HEIGHT = 1000;
const ORG_WORK_AREA_FRACTION = 0.9;
const ORG_ID = "org";
// Surfaces open centred on the work area. A second window peeks one step down
// and to the right so a stack stays distinguishable, then the clamp keeps it
// on screen.
const CASCADE_STEP = 26;
const LINUX_WINDOW_TYPE = "toolbar";
const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";

// A local file either loads or does not; this only guards the reveal
// handshake so a renderer that never reports back cannot leave an invisible,
// focused window sitting over the desktop. A surface loads fourteen panel
// modules and a panel stylesheet, so the budget is wider than the menu's.
const REVEAL_TIMEOUT_MS = 3000;

// Every surface window carries two preloads. The panel bridge is the primary
// `webPreferences.preload`; the Settings bridge is the one the Settings panel
// reads, and it lives in its own file so the clawd Settings window can expose
// the same API. A sandboxed preload cannot require a sibling, so the second
// one runs as a session-registered script. Only the PANEL bridge goes in the
// session: registering the primary there too would execute it twice, and the
// second `contextBridge.exposeInMainWorld` would throw.
const SURFACE_PARTITION = "clawd-pet-surface";
let surfaceSession = null;
function getSurfaceSession() {
  if (surfaceSession) return surfaceSession;
  try {
    // No "persist:" prefix: the partition lives in memory, so the injected
    // bridge never writes a cache to the user's profile.
    const ses = session.fromPartition(SURFACE_PARTITION);
    // Registered scripts are idempotent by id: re-registering on a later
    // surface open replaces the entry rather than stacking a second one.
    ses.registerPreloadScript({
      id: "clawd-settings-bridge",
      type: "frame",
      filePath: path.join(__dirname, "preload-pet-settings.js"),
    });
    surfaceSession = ses;
  } catch (err) {
    console.warn("Clawd: pet surface session unavailable:", err && err.message);
    surfaceSession = null;
  }
  return surfaceSession;
}

/**
 * The surface ids the ring can open. Each maps 1:1 to a panel module global in
 * pet-surface.html; keeping the set here means a typo in a row is a refused
 * open rather than an empty window.
 */
const SURFACE_IDS = new Set([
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

module.exports = function initPetSurface(ctx) {
  /** id -> { win, detachHosts, ready } */
  const windows = new Map();
  // A surface is centred on its first size report, when the body it was asked
  // to carry is known; later resizes keep the top edge stable instead of
  // re-centring content that grew.
  const firstHeightSeen = new WeakSet();
  // The cascade peek each window was created with, so its first size report
  // can re-centre without losing the diagonal offset.
  const peekFor = new WeakMap();

  function isOpen(id) {
    const entry = windows.get(id);
    return !!(entry && entry.win && !entry.win.isDestroyed() && entry.win.isVisible());
  }

  function visibleCount() {
    let count = 0;
    for (const entry of windows.values()) {
      if (entry.win && !entry.win.isDestroyed() && entry.win.isVisible()) count += 1;
    }
    return count;
  }

  function maxHeightFor(area) {
    const room = Math.max(MIN_HEIGHT, area.height - EDGE_MARGIN * 2);
    return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, room));
  }

  /**
   * The size band for one surface. Every surface but the org chart keeps the
   * shared 550px plate: a fixed width and the 260–720 height band. The org
   * chart gets a wide, tall box clamped to 90% of the work area.
   */
  function sizeBand(id, area) {
    if (id !== ORG_ID) {
      return { minW: WIDTH, maxW: WIDTH, minH: MIN_HEIGHT, maxH: maxHeightFor(area) };
    }
    const roomW = Math.max(1, area.width - EDGE_MARGIN * 2);
    const roomH = Math.max(1, area.height - EDGE_MARGIN * 2);
    const minW = Math.min(ORG_MIN_WIDTH, roomW);
    const minH = Math.min(ORG_MIN_HEIGHT, roomH);
    const maxW = Math.max(minW, Math.min(
      ORG_MAX_WIDTH,
      roomW,
      Math.floor(area.width * ORG_WORK_AREA_FRACTION),
    ));
    const maxH = Math.max(minH, Math.min(
      ORG_MAX_HEIGHT,
      roomH,
      Math.floor(area.height * ORG_WORK_AREA_FRACTION),
    ));
    return { minW, maxW, minH, maxH };
  }

  function clampSize(id, area, rawWidth, rawHeight) {
    const band = sizeBand(id, area);
    return {
      width: Math.round(Math.max(band.minW, Math.min(band.maxW, rawWidth))),
      height: Math.round(Math.max(band.minH, Math.min(band.maxH, rawHeight))),
    };
  }

  function clampAxis(value, areaStart, areaSize, size) {
    const min = areaStart + EDGE_MARGIN;
    const max = areaStart + areaSize - size - EDGE_MARGIN;
    if (max < min) {
      return areaStart + Math.round(Math.min(EDGE_MARGIN, Math.max(0, areaSize - size) / 2));
    }
    return Math.round(Math.max(min, Math.min(max, value)));
  }

  /**
   * Centre a surface on the work area of the display the pet is on. The first
   * window lands exactly in the middle; later windows peek a step down and to
   * the right so a stack stays distinguishable without leaving the centre.
   * Without a pet (a harness or a dying pet) the primary display is used.
   */
  function computeBounds(id, width, height, cascade) {
    const w = Math.round(width);
    const h = Math.round(height);
    const petBounds = ctx.win && !ctx.win.isDestroyed() ? ctx.win.getBounds() : null;
    let area = { x: 0, y: 0, width: 1280, height: 800 };
    try {
      const anchorX = petBounds ? Math.round(petBounds.x + petBounds.width / 2) : 0;
      const anchorY = petBounds ? Math.round(petBounds.y + petBounds.height / 2) : 0;
      const found = ctx.getNearestWorkArea(anchorX, anchorY);
      if (found && found.width > 0) area = found;
    } catch { /* keep the default */ }

    const band = sizeBand(id, area);
    const targetWidth = Math.max(band.minW, Math.min(band.maxW, w));
    const targetHeight = Math.max(band.minH, Math.min(band.maxH, h));
    const peek = Math.min(Math.max(0, cascade), 4) * CASCADE_STEP;
    return {
      x: clampAxis(area.x + Math.round((area.width - targetWidth) / 2) + peek,
        area.x, area.width, targetWidth),
      y: clampAxis(area.y + Math.round((area.height - targetHeight) / 2) + peek,
        area.y, area.height, targetHeight),
      width: targetWidth,
      height: targetHeight,
    };
  }

  /**
   * Resize to a panel's reported size, keeping the top edge stable.
   *
   * Every surface but the org chart reports only a height and is clamped to the
   * fixed plate width. The org chart also reports its natural width; its own
   * band lets the window grow to fit the whole tree (within the ceiling), and
   * on the first report it is re-centred, because the window was created at the
   * minimum size.
   */
  function applyReportedHeight(id, win, rawHeight, rawWidth) {
    if (!win || win.isDestroyed()) return;
    if (typeof rawHeight !== "number" || !Number.isFinite(rawHeight)) return;
    const current = win.getBounds();
    const area = ctx.getNearestWorkArea(
      current.x + Math.round(current.width / 2),
      current.y + Math.round(current.height / 2));
    const org = id === ORG_ID && typeof rawWidth === "number" && Number.isFinite(rawWidth);
    const knownWidth = org ? rawWidth : current.width;
    const size = clampSize(id, area, knownWidth, rawHeight);
    const width = org ? size.width : WIDTH;
    const height = org ? size.height : Math.max(MIN_HEIGHT, Math.min(maxHeightFor(area), size.height));

    // The window was created at the minimum size, so the first real size report
    // is what makes "centred" true: re-centre on both axes (the org chart also
    // changes width). Later reports keep the top edge stable, and the org chart
    // keeps its left edge too, instead of re-centring a tree that merely grew.
    const firstSizing = !firstHeightSeen.has(win);
    if (firstSizing) firstHeightSeen.add(win);
    const peek = peekFor.get(win) || 0;
    const x = firstSizing
      ? clampAxis(area.x + Math.round((area.width - width) / 2) + peek,
        area.x, area.width, width)
      : clampAxis(current.x, area.x, area.width, width);
    const y = firstSizing
      ? clampAxis(area.y + Math.round((area.height - height) / 2) + peek,
        area.y, area.height, height)
      : clampAxis(current.y, area.y, area.height, height);
    if (current.x === x && current.y === y && current.width === width && current.height === height) {
      return;
    }
    try {
      win.setBounds({ x, y, width, height });
    } catch (err) {
      console.warn("Clawd: pet surface resize failed:", err && err.message);
    }
  }

  function reveal(win) {
    if (!win || win.isDestroyed() || win.isVisible()) return;
    if (typeof ctx.hideFromTaskbar === "function") ctx.hideFromTaskbar(win);
    try {
      win.show();
      win.focus();
      // Normal-band window: moveTop raises the newest surface above the other
      // app windows, which is all "opens in front" needs. It must never be
      // re-topped into the always-on-top band — a panel/page is not a pet part,
      // and staying above other apps is exactly what the user asked to stop.
      win.moveTop();
    } catch (err) {
      console.warn("Clawd: pet surface could not reveal:", err && err.message);
      return;
    }
    // Re-applies visibility to the PET and its bubbles only; the surface itself
    // is deliberately not in that list, so this does not re-top the panel.
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  /**
   * Panel-specific host registrations. The brief, notice log, review and
   * capture modules only answer the webContents that owns their surface. The
   * brief's host slot is single, and both the brief and the Tasks panel use
   * its action channel, so those two re-register on focus: whichever surface
   * the user is actually using is the one admitted when they act.
   */
  function attachHosts(id, win) {
    const cleanups = [];
    const onClose = () => close(id);
    const register = (modulePath, setName, clearName, options) => {
      try {
        const mod = require(modulePath);
        if (mod && typeof mod[setName] === "function") {
          mod[setName](win.webContents, onClose, options);
          cleanups.push(() => {
            try {
              if (typeof mod[clearName] === "function") mod[clearName](win.webContents);
            } catch { /* the module may already be gone */ }
          });
        }
      } catch {
        // A standalone pet build without AIPA's module has nothing to host.
      }
    };

    if (id === "notices") {
      register("../../clawd-notice-center", "setClawdNoticeCenterHost", "clearClawdNoticeCenterHost");
    } else if (id === "review" || id === "tasks") {
      // The Tasks surface mounts the Review panel as its third tab, so it hosts
      // the same IPC the standalone Review surface does. Registering here (before
      // loadFile) both installs the handlers and admits the tasks sender. On the
      // Tasks surface an Open hand-off focuses this same window (and switches to
      // its Tasks tab via the directive), so closing it on action would be wrong.
      register("../../clawd-week-review", "setClawdWeekReviewHost", "clearClawdWeekReviewHost",
        id === "tasks" ? { closeOnAction: false } : undefined);
    } else if (id === "capture") {
      register("../../task-capture", "setClawdTaskCaptureHost", "clearClawdTaskCaptureHost");
    }

    if (id === "brief" || id === "tasks") {
      let registered = false;
      const registerBrief = () => {
        try {
          const brief = require("../../clawd-task-brief");
          if (brief && typeof brief.setClawdTaskBriefHost === "function") {
            brief.setClawdTaskBriefHost(win.webContents, onClose);
            registered = true;
          }
        } catch { /* no brief module in this build */ }
      };
      registerBrief();
      win.on("focus", registerBrief);
      cleanups.push(() => {
        try { win.removeListener("focus", registerBrief); } catch { /* gone */ }
        if (!registered) return;
        try {
          const brief = require("../../clawd-task-brief");
          if (brief && typeof brief.clearClawdTaskBriefHost === "function") {
            brief.clearClawdTaskBriefHost(win.webContents);
          }
        } catch { /* gone */ }
      });
    }

    return () => {
      for (const cleanup of cleanups) {
        try { cleanup(); } catch { /* best-effort */ }
      }
    };
  }

  /**
   * Re-open instruction for an ALREADY-mounted surface. The page hands it to
   * the panel's `applyDirective`, so the window is not recreated and its list,
   * scroll and mounted listeners survive. This is the `tasks:reveal` push path:
   * an open Tasks surface selects the clicked row instead of being replaced.
   */
  function sendReveal(win, id, directive) {
    if (!win || win.isDestroyed()) return;
    if (!directive || typeof directive !== "object") return;
    try {
      win.webContents.send("pet-surface-reveal", { surface: id, directive });
    } catch {
      // The window went away between the guard and the send.
    }
  }

  function sendShow(win, id, directive) {
    if (!win || win.isDestroyed()) return;
    let base = {};
    try {
      base = typeof ctx.getPayload === "function" ? (ctx.getPayload(directive) || {}) : {};
    } catch (err) {
      console.warn("Clawd: pet surface payload failed:", err && err.message);
    }
    const payload = {
      surface: id,
      lang: typeof base.lang === "string" ? base.lang : "en",
      mode: base.mode === "light" ? "light" : "dark",
      shortcut: typeof base.shortcut === "string" ? base.shortcut : "",
      briefShortcut: typeof base.briefShortcut === "string" ? base.briefShortcut : "",
    };
    if (directive && typeof directive === "object") payload.directive = directive;
    try {
      win.webContents.send("pet-surface-show", payload);
    } catch {
      // The window went away between the guard and the send.
    }
  }

  function open(id, directive) {
    if (typeof id !== "string" || !SURFACE_IDS.has(id)) return false;

    const existing = windows.get(id);
    if (existing && existing.win && !existing.win.isDestroyed()) {
      // Still loading: the ready handshake will reveal it and take focus. Do
      // not show an empty frame just because the row was hit twice. A directive
      // that arrives in this window is kept and delivered on ready, so a
      // reveal is not lost between the load and the mount.
      if (!existing.ready) {
        if (directive && typeof directive === "object") existing.pendingDirective = directive;
        return true;
      }
      try {
        existing.win.show();
        existing.win.focus();
        // Raise the page within the normal band on re-open. No setAlwaysOnTop:
        // a surface is a page, and must fall behind another app like one.
        existing.win.moveTop();
      } catch (err) {
        console.warn("Clawd: pet surface could not focus:", err && err.message);
      }
      // The surface already exists, so its panel already mounted. Apply the
      // instruction in place instead of replacing the window.
      sendReveal(existing.win, id, directive);
      return true;
    }

    if (!ctx.win || ctx.win.isDestroyed()) return false;

    const cascade = visibleCount();
    const bounds = computeBounds(id, WIDTH, MIN_HEIGHT, cascade);
    const ses = getSurfaceSession();
    let win;
    try {
      win = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        // A surface is a page (Library, Skills, Tasks, Plugin Center, …), not
        // part of the pet. It may open in front, but when the user switches to
        // another application it must go behind that application rather than
        // covering it. Keep this false; the pet alone owns the topmost band.
        alwaysOnTop: false,
        resizable: false,
        // Draggable by the surface row at the top of the plate (the page marks
        // it), so the window must be movable; everything else is fixed.
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        focusable: true,
        ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
        ...(isMac ? { type: "panel", roundedCorners: false } : {}),
        webPreferences: {
          // Only the primary preload can be named here; the Settings bridge
          // rides along through the session's registered script (see
          // getSurfaceSession). Without the session, fall back to a plain
          // window with the panel bridge alone, as before.
          ...(ses ? { session: ses } : {}),
          preload: path.join(__dirname, "preload-pet-surface.js"),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.warn("Clawd: pet surface window creation failed:", err && err.message);
      return false;
    }

    const entry = { win, detachHosts: () => {}, ready: false, pendingDirective: null };
    peekFor.set(win, Math.min(cascade, 4) * CASCADE_STEP);
    windows.set(id, entry);

    const detachHosts = attachHosts(id, win);
    entry.detachHosts = detachHosts;

    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }
    // No guardAlwaysOnTop here: that helper re-tops a window every time it
    // loses topmost, which would glue this page back over other applications.
    // The guard remains for the pet's own windows and bubbles.

    win.webContents.once("did-finish-load", () => {
      sendShow(win, id, directive);
    });
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      console.warn("Clawd: pet surface failed to load:", id);
      close(id, false);
    });
    win.webContents.on("render-process-gone", () => {
      close(id, false);
    });
    win.on("closed", () => {
      detachHosts();
      entry.detachHosts = () => {};
      const current = windows.get(id);
      if (current && current.win === win) windows.delete(id);
    });

    // A plain surface URL. The main process recognises both pet pages by name
    // (the chat bridge's sender gate and the tasks/runs broadcast), so no fake
    // fragment is needed to look like the ring.
    win.loadFile(path.join(__dirname, "pet-surface.html"), {
      query: { surface: id },
    });

    const timer = setTimeout(() => {
      if (!entry.ready) {
        console.warn("Clawd: pet surface never reported ready:", id);
        close(id, false);
      }
    }, REVEAL_TIMEOUT_MS);
    timer.unref?.();
    entry.revealTimer = timer;

    return true;
  }

  /**
   * Destroy a surface window. `id` may be omitted (cleanup). Destroy rather
   * than hide: the next open starts from a clean renderer.
   */
  function close(id) {
    const entry = id ? windows.get(id) : null;
    if (id) windows.delete(id);
    if (!entry) return;
    if (entry.revealTimer) {
      clearTimeout(entry.revealTimer);
      entry.revealTimer = null;
    }
    entry.detachHosts();
    entry.detachHosts = () => {};
    if (entry.win && !entry.win.isDestroyed()) {
      try { entry.win.destroy(); } catch (err) {
        console.warn("Clawd: pet surface destroy failed:", err && err.message);
      }
    }
  }

  function surfaceForSender(event) {
    for (const [id, entry] of windows) {
      if (entry.win && !entry.win.isDestroyed() && event.sender === entry.win.webContents) {
        return { id, entry };
      }
    }
    return null;
  }

  const handleReady = (event) => {
    const found = surfaceForSender(event);
    if (!found) return;
    found.entry.ready = true;
    if (found.entry.revealTimer) {
      clearTimeout(found.entry.revealTimer);
      found.entry.revealTimer = null;
    }
    // A re-open that landed while the page was loading: deliver its directive
    // now that the panel is mounted, then reveal. The initial show already
    // carried the directive for a first open, so this is never a duplicate.
    const pending = found.entry.pendingDirective;
    found.entry.pendingDirective = null;
    if (pending) sendReveal(found.entry.win, found.id, pending);
    reveal(found.entry.win);
  };

  const handleHeight = (event, height, width) => {
    const found = surfaceForSender(event);
    if (!found) return;
    applyReportedHeight(found.id, found.entry.win, height, width);
  };

  const handleClose = (event) => {
    const found = surfaceForSender(event);
    if (!found) return;
    close(found.id);
  };

  /**
   * The page's hand-offs (Open AIPA, open a conversation, a notice's session,
   * the settings footer) travel as one action id. Close the surface first so
   * an action that brings another window forward is not undone by it a moment
   * later, then route through the same factory table the menu uses.
   */
  const handleAction = (event, actionId) => {
    const found = surfaceForSender(event);
    if (!found) return;
    if (typeof actionId !== "string" || !actionId) return;
    close(found.id);
    setTimeout(() => {
      if (typeof ctx.onAction === "function") ctx.onAction(actionId);
    }, 0);
  };

  /**
   * A surface asking for another surface. The Plugin Center is the first
   * caller: its "Open" rows ask for `plugin:<id>` (Notes is a Library tab now,
   * not a surface of its own). The id is not closed over by the page — the
   * factory's `openPetSurface` re-validates it against both registries — and
   * the asking window stays open, because opening a plugin is not a hand-off.
   */
  const handleOpenSurface = (event, payload) => {
    const found = surfaceForSender(event);
    if (!found) return;
    // A bare id (Plugin Center) or `{ id, directive }` (the org panel opening a
    // task). Main's surface router still validates the id against its registry.
    const id = typeof payload === "string"
      ? payload
      : (payload && typeof payload === "object" && typeof payload.id === "string" ? payload.id : "");
    if (!id) return;
    const directive = payload && typeof payload === "object" && payload.directive &&
      typeof payload.directive === "object" && !Array.isArray(payload.directive)
      ? payload.directive
      : null;
    if (typeof ctx.openSurface === "function") ctx.openSurface(id, directive);
  };

  /**
   * Re-send the environment (language, skin) to every mounted surface.
   *
   * A surface reads `document.documentElement.lang` once, inside `build()`,
   * and nothing re-sends it afterwards. A window opened in English stayed
   * English for its whole life, even after AIPA's language was switched to
   * Chinese — the ring and menus relabelled, the surface did not. `build()`
   * already re-mounts the panel from scratch, so a fresh show payload is
   * enough; the panel re-reads its data through its own bridge.
   *
   * Windows still loading are skipped: their `did-finish-load` sends the
   * payload again, and a pending directive must survive that first delivery.
   */
  function refreshEnvironment() {
    for (const [id, entry] of windows) {
      if (!entry.ready || !entry.win || entry.win.isDestroyed()) continue;
      sendShow(entry.win, id, undefined);
    }
  }

  ipcMain.on("pet-surface-ready", handleReady);
  ipcMain.on("pet-surface-height", handleHeight);
  ipcMain.on("pet-surface-close", handleClose);
  ipcMain.on("pet-surface-action", handleAction);
  ipcMain.on("pet-surface-open-surface", handleOpenSurface);

  function cleanup() {
    for (const id of Array.from(windows.keys())) close(id);
    ipcMain.removeListener("pet-surface-ready", handleReady);
    ipcMain.removeListener("pet-surface-height", handleHeight);
    ipcMain.removeListener("pet-surface-close", handleClose);
    ipcMain.removeListener("pet-surface-action", handleAction);
    ipcMain.removeListener("pet-surface-open-surface", handleOpenSurface);
  }

  return {
    open,
    close,
    isOpen,
    refreshEnvironment,
    cleanup,
    getWindow: (id) => {
      const entry = windows.get(id);
      return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
    },
    listOpen: () => Array.from(windows.keys()),
  };
};
