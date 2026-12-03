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
const { BrowserWindow, ipcMain } = require("electron");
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
const PET_GAP = 10;
// Several surfaces read as one set: same plate width, one consistent visual
// gap, and a shared top edge. The window gap includes the two transparent
// shadow gutters, so neighbouring plates sit 12px apart. They tile left one
// window-plus-gap at a time; if the work area runs out, the remaining windows
// cascade down so their surface rows stay distinguishable instead of landing
// exactly on top of each other.
const PLATE_GAP = 12;
const TILE_GAP = SHADOW_PAD * 2 + PLATE_GAP;
const CASCADE_STEP = 26;
const WIN_TOPMOST_LEVEL = "pop-up-menu";
const LINUX_WINDOW_TYPE = "toolbar";
const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const isLinux = process.platform === "linux";

// A local file either loads or does not; this only guards the reveal
// handshake so a renderer that never reports back cannot leave an invisible,
// focused window sitting over the desktop. A surface loads fourteen panel
// modules and a panel stylesheet, so the budget is wider than the menu's.
const REVEAL_TIMEOUT_MS = 3000;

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
  "notes",
  "runs",
  "skills",
  "workflows",
  "org",
  "personas",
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
  // The newest surface in a group. Its first height report is the moment the
  // group's tallest body is known; that is when the shared top edge is set.
  let pendingAlignWin = null;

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

  function clampAxis(value, areaStart, areaSize, size) {
    const min = areaStart + EDGE_MARGIN;
    const max = areaStart + areaSize - size - EDGE_MARGIN;
    if (max < min) {
      return areaStart + Math.round(Math.min(EDGE_MARGIN, Math.max(0, areaSize - size) / 2));
    }
    return Math.round(Math.max(min, Math.min(max, value)));
  }

  /**
   * Anchor a surface beside the pet, then clamp to the work area of the
   * display the pet is on. This is the menu's rule with a wider body: prefer
   * the pet's right, fall back to its left, then to the inside edge. Every
   * surface takes the pet's top edge, not its own centre, so windows of
   * different heights still share a top; `cascade` tiles later windows one
   * window-plus-gap to the left so several surfaces read side by side.
   */
  function computeBounds(height, cascade) {
    const h = Math.round(height);
    const petBounds = ctx.win && !ctx.win.isDestroyed() ? ctx.win.getBounds() : null;
    if (!petBounds) {
      // No pet to anchor on (a harness or a dying pet): centre-right of the
      // primary display rather than failing to open.
      let fallbackArea = { x: 0, y: 0, width: 1280, height: 800 };
      try {
        const area = ctx.getNearestWorkArea(0, 0);
        if (area && area.width > 0) fallbackArea = area;
      } catch { /* keep the default */ }
      return {
        x: clampAxis(fallbackArea.x + fallbackArea.width - WIDTH - 24,
          fallbackArea.x, fallbackArea.width, WIDTH),
        y: clampAxis(fallbackArea.y + Math.round((fallbackArea.height - h) / 2),
          fallbackArea.y, fallbackArea.height, h),
        width: WIDTH,
        height: h,
      };
    }

    const hit = typeof ctx.getHitRectScreen === "function"
      ? ctx.getHitRectScreen(petBounds)
      : null;
    const petRight = hit ? Math.round(hit.right) : Math.round(petBounds.x + petBounds.width);
    const petLeft = hit ? Math.round(hit.left) : Math.round(petBounds.x);
    const centreY = hit
      ? Math.round((hit.top + hit.bottom) / 2)
      : Math.round(petBounds.y + petBounds.height / 2);
    const petTop = hit ? Math.round(hit.top) : Math.round(petBounds.y);
    const area = ctx.getNearestWorkArea(petRight, centreY);
    const targetHeight = Math.max(MIN_HEIGHT, Math.min(maxHeightFor(area), h));

    let x;
    const rightRoom = area.x + area.width - EDGE_MARGIN;
    const leftRoom = area.x + EDGE_MARGIN;
    if (petRight + PET_GAP + WIDTH <= rightRoom) {
      x = petRight + PET_GAP;
    } else if (petLeft - PET_GAP - WIDTH >= leftRoom) {
      x = petLeft - PET_GAP - WIDTH;
    } else {
      x = area.x + area.width - WIDTH - EDGE_MARGIN;
    }
    // Shared top edge: the instrument starts level with the pet, and a panel
    // that grows keeps that edge (applyReportedHeight only pulls it up when
    // the bottom would leave the work area).
    let y = clampAxis(petTop, area.y, area.height, targetHeight);

    // Surfaces already open tile to the left of the new one, one gap apart, on
    // the same top edge, so they read as a row of instruments instead of
    // hiding each other. When the work area runs out, the later windows
    // cascade down instead. The clamps below keep every result reachable.
    const openCount = Math.max(0, cascade);
    if (openCount > 0) {
      const step = WIDTH + TILE_GAP;
      const rawX = x - step * openCount;
      const tiledX = clampAxis(rawX, area.x, area.width, WIDTH);
      // A clamp only means the gap widened (there was no room for the full
      // window-plus-gap), not that the plates collide: the transparent
      // gutters are allowed to meet the work-area edge. Cascade down only when
      // the new plate would actually overlap the previous plate; otherwise the
      // row keeps its shared top edge.
      const previousX = clampAxis(
        x - step * (openCount - 1), area.x, area.width, WIDTH);
      const previousPlateLeft = Math.round(previousX + SHADOW_PAD);
      const newPlateRight = tiledX + SHADOW_PAD + PLATE_WIDTH;
      if (tiledX !== Math.round(rawX) && newPlateRight > previousPlateLeft) {
        // No horizontal room left: a diagonal cascade keeps the surface rows
        // of the stacked windows distinguishable.
        const overflow = Math.max(1, Math.ceil((Math.round(rawX) - tiledX) / step));
        y = clampAxis(y + CASCADE_STEP * overflow, area.y, area.height, targetHeight);
      }
      x = tiledX;
    }

    return {
      x: clampAxis(x, area.x, area.width, WIDTH),
      y: clampAxis(y, area.y, area.height, targetHeight),
      width: WIDTH,
      height: targetHeight,
    };
  }

  /** The pet's top edge and centre on the display it occupies, or null. */
  function petAnchor() {
    const petBounds = ctx.win && !ctx.win.isDestroyed() ? ctx.win.getBounds() : null;
    if (!petBounds) return null;
    const hit = typeof ctx.getHitRectScreen === "function"
      ? ctx.getHitRectScreen(petBounds)
      : null;
    return {
      petTop: hit ? Math.round(hit.top) : Math.round(petBounds.y),
      petRight: hit ? Math.round(hit.right) : Math.round(petBounds.x + petBounds.width),
      centreY: hit
        ? Math.round((hit.top + hit.bottom) / 2)
        : Math.round(petBounds.y + petBounds.height / 2),
    };
  }

  /**
   * Line up a group of open surfaces on one top edge. The edge is the pet's
   * top, pulled up only as far as the tallest body in the group needs so every
   * window stays inside the work area. Heights differ, the top does not.
   */
  function alignGroupTop(win, height) {
    const anchor = petAnchor();
    if (!anchor) return false;
    const area = ctx.getNearestWorkArea(anchor.petRight, anchor.centreY);
    const members = [];
    for (const entry of windows.values()) {
      const other = entry.win;
      if (!other || other.isDestroyed()) continue;
      if (!other.isVisible() && other !== win) continue;
      members.push(other);
    }
    // Aligned tops need a row that actually fits. When the work area cannot
    // hold another plate beside the open ones, leave the vertical cascade in
    // place: stacking three full surfaces would hide the lower rows entirely.
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const a = members[i].getBounds().x + SHADOW_PAD;
        const b = members[j].getBounds().x + SHADOW_PAD;
        if (Math.min(a + PLATE_WIDTH, b + PLATE_WIDTH) > Math.max(a, b)) return false;
      }
    }
    let maxHeight = height;
    for (const other of members) {
      if (other === win) continue;
      maxHeight = Math.max(maxHeight, other.getBounds().height);
    }
    const top = clampAxis(anchor.petTop, area.y, area.height, maxHeight);
    for (const entry of windows.values()) {
      const other = entry.win;
      if (!other || other.isDestroyed()) continue;
      if (!other.isVisible() && other !== win) continue;
      const b = other.getBounds();
      const h = other === win ? height : b.height;
      const x = clampAxis(b.x, area.x, area.width, WIDTH);
      const y = clampAxis(top, area.y, area.height, h);
      if (b.x === x && b.y === y && b.width === WIDTH && b.height === h) continue;
      try {
        other.setBounds({ x, y, width: WIDTH, height: h });
      } catch (err) {
        console.warn("Clawd: pet surface group align failed:", err && err.message);
      }
    }
    return true;
  }

  /** Resize to a panel's reported height, keeping the top edge stable. */
  function applyReportedHeight(win, rawHeight) {
    if (!win || win.isDestroyed()) return;
    if (typeof rawHeight !== "number" || !Number.isFinite(rawHeight)) return;
    const current = win.getBounds();
    const area = ctx.getNearestWorkArea(
      current.x + Math.round(current.width / 2),
      current.y + Math.round(current.height / 2));
    const height = Math.max(MIN_HEIGHT, Math.min(maxHeightFor(area), Math.round(rawHeight)));
    // The newest surface in a group has just revealed the body the row must
    // accommodate; line the whole group up before the window is shown.
    if (pendingAlignWin === win) {
      pendingAlignWin = null;
      let others = false;
      for (const entry of windows.values()) {
        if (entry.win !== win && entry.win && !entry.win.isDestroyed() && entry.win.isVisible()) {
          others = true;
          break;
        }
      }
      if (others && alignGroupTop(win, height)) return;
    }
    const x = clampAxis(current.x, area.x, area.width, WIDTH);
    // Keep the top edge stable while the panel grows; only pull it up when the
    // bottom would leave the work area.
    const y = clampAxis(current.y, area.y, area.height, height);
    if (current.x === x && current.y === y && current.width === WIDTH && current.height === height) {
      return;
    }
    try {
      win.setBounds({ x, y, width: WIDTH, height });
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
      // Within the always-on-top band, the newest surface is the one in front.
      win.moveTop();
    } catch (err) {
      console.warn("Clawd: pet surface could not reveal:", err && err.message);
      return;
    }
    if (isWin) {
      try { win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL); } catch { /* not fatal */ }
    }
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
    const register = (modulePath, setName, clearName) => {
      try {
        const mod = require(modulePath);
        if (mod && typeof mod[setName] === "function") {
          mod[setName](win.webContents, onClose);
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
    } else if (id === "review") {
      register("../../clawd-week-review", "setClawdWeekReviewHost", "clearClawdWeekReviewHost");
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
        existing.win.moveTop();
        if (isWin) existing.win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      } catch (err) {
        console.warn("Clawd: pet surface could not focus:", err && err.message);
      }
      // The surface already exists, so its panel already mounted. Apply the
      // instruction in place instead of replacing the window.
      sendReveal(existing.win, id, directive);
      return true;
    }

    if (!ctx.win || ctx.win.isDestroyed()) return false;

    const bounds = computeBounds(MIN_HEIGHT, visibleCount());
    let win;
    try {
      win = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        alwaysOnTop: !isMac,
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
    // Opening beside an already-visible surface makes this the newest member
    // of a group; its first height report will set the shared top for all.
    if (visibleCount() > 0) pendingAlignWin = win;
    windows.set(id, entry);

    const detachHosts = attachHosts(id, win);
    entry.detachHosts = detachHosts;

    if (isWin) {
      try { win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL); } catch { /* not fatal */ }
    }
    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }
    if (typeof ctx.guardAlwaysOnTop === "function") ctx.guardAlwaysOnTop(win);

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
    if (entry.win === pendingAlignWin) pendingAlignWin = null;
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

  const handleHeight = (event, height) => {
    const found = surfaceForSender(event);
    if (!found) return;
    applyReportedHeight(found.entry.win, height);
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

  ipcMain.on("pet-surface-ready", handleReady);
  ipcMain.on("pet-surface-height", handleHeight);
  ipcMain.on("pet-surface-close", handleClose);
  ipcMain.on("pet-surface-action", handleAction);

  function cleanup() {
    for (const id of Array.from(windows.keys())) close(id);
    ipcMain.removeListener("pet-surface-ready", handleReady);
    ipcMain.removeListener("pet-surface-height", handleHeight);
    ipcMain.removeListener("pet-surface-close", handleClose);
    ipcMain.removeListener("pet-surface-action", handleAction);
  }

  return {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: (id) => {
      const entry = windows.get(id);
      return entry && entry.win && !entry.win.isDestroyed() ? entry.win : null;
    },
    listOpen: () => Array.from(windows.keys()),
  };
};
