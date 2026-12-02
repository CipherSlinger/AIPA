/**
 * pet-menu.js — the SAO-style quick menu that replaces the pet's native
 * context menu on right-click: a vertical column of circular icon buttons on
 * the left, with a rectangular list sliding out to the right.
 *
 * One window, created on demand and destroyed on close. A menu is a transient
 * surface: a hidden window kept around would hold a GPU-backed surface for
 * every open/close cycle and would keep answering IPC after the pet was hidden
 * or shut down. It is focusable because Escape and the 1–5 shortcuts need a
 * real focus owner, but it is skipped from the taskbar and sized to its
 * content so it never covers more of the desktop than it draws on.
 *
 * Failure policy: if the window cannot be created or the page cannot load, the
 * caller falls back to the native context menu. A quick menu that swallows the
 * right-click and then shows nothing would make the pet unusable.
 *
 * The lists behind MORE and RECENT are a renderer-only concern: the page
 * swaps layers inside this same window, so no second window, no re-measure and
 * no second reveal handshake are involved. Only the final action id crosses
 * IPC.
 */
const { BrowserWindow, ipcMain } = require("electron");
const path = require("path");

// The SAO menu is a narrow portrait surface: a 54px icon column on the left,
// a 130px list sliding out beside it, and the footer rows under the column.
// The window is sized to that content rather than to the old ring's square.
// Contract AA added a sixth circle under the old five (the AIPA pages mark),
// which needs the column to be 544px tall: the icons now end at 456 and the
// running line sits at 466, so the taller window keeps the foot clear. The
// hosted window uses the same floor; its width (664) is unchanged.
const MENU_WIDTH = 272;
const MENU_HEIGHT = 544;
// A hosted panel takes the list lane: the panel starts at the list edge (x106)
// and runs to the window edge. The column-only 272px is therefore also the
// hosted window's floor, and the extra width is the panel itself. The page's
// --panel-x/gap/w and its controller use the same numbers.
const HOSTED_WIDTH = 664;
const HOSTED_MAX_HEIGHT = 620;
const EDGE_MARGIN = 8;
const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const isLinux = process.platform === "linux";
const WIN_TOPMOST_LEVEL = "pop-up-menu";
const LINUX_WINDOW_TYPE = "toolbar";

// A local file either loads or does not; this only guards the ready handshake
// so a renderer that never reports back cannot leave an invisible, focused
// window sitting over the desktop. The page loads every panel module, so a
// cold file cache (the first open after an update) can take longer than the
// old 700ms.
const REVEAL_TIMEOUT_MS = 2500;
// The window is revealed after it painted. A blur in the first moment is the
// owner window losing activation, not the user clicking away.
const BLUR_ARM_MS = 250;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

module.exports = function initPetMenu(ctx) {
  let menuWin = null;
  let previousFocus = null;
  let revealTimer = null;
  let blurArmedAt = 0;
  let fallbackFired = false;
  // A hosted panel changes the window's aspect. The page owns the panel's
  // content height; this side owns the screen geometry.
  let hosted = false;

  function isOpen() {
    return !!(menuWin && !menuWin.isDestroyed() && menuWin.isVisible());
  }

  function clearRevealTimer() {
    if (!revealTimer) return;
    clearTimeout(revealTimer);
    revealTimer = null;
  }

  /**
   * Anchor the menu to the pet's visible sprite, then clamp to the work area
   * of the display the pet is on. Clamping matters on a secondary monitor
   * whose work area starts left of the primary: the pet may sit near that
   * edge, and the menu must still be fully reachable instead of half
   * off-screen.
   *
   * The icon column sits beside the sprite rather than around it, vertically
   * centred on the sprite: the column's centre line is the sprite's centre
   * line, and its left edge is just past the sprite's right edge, so the menu
   * opens to the pet's right without covering it.
   *
   * The page places the column at COLUMN_X = 20 with a 54px circle, so the
   * column's centre is 47px from the window's left edge (20 + 54/2). The
   * vertical centre of the column is the MORE icon, at COLUMN_CENTRE_Y = 365
   * (icons start at 82 and step by 64; the fifth icon's centre is 338 + 27).
   * The sixth circle sits below MORE and does not move this anchor: the
   * column still opens centred on the sprite, with the new row and the foot
   * extending downward. Keep these two numbers in step with pet-menu.html's
   * --col-x/--icons-top and with the geometry assertions in
   * .scratch/wave14/menu/harness.js (which now expects 272x544).
   */
  const COLUMN_CENTRE_X = 47;
  const COLUMN_CENTRE_Y = 365;
  function computeBounds(width = MENU_WIDTH, height = MENU_HEIGHT) {
    if (!ctx.win || ctx.win.isDestroyed()) return null;
    const bounds = ctx.win.getBounds();
    const hit = typeof ctx.getHitRectScreen === "function" ? ctx.getHitRectScreen(bounds) : null;
    const cx = hit ? Math.round((hit.left + hit.right) / 2) : Math.round(bounds.x + bounds.width / 2);
    const cy = hit ? Math.round((hit.top + hit.bottom) / 2) : Math.round(bounds.y + bounds.height / 2);
    const wa = ctx.getNearestWorkArea(cx, cy);
    const spriteRight = hit ? Math.round(hit.right) : Math.round(bounds.x + bounds.width);
    const desiredX = spriteRight + 6 - COLUMN_CENTRE_X;
    const desiredY = cy - COLUMN_CENTRE_Y;
    // A hosted panel keeps the column where the column-only menu had it and
    // grows to the right; it only slides left when the display's edge is
    // closer than the panel. The column returns to its anchored position when
    // the panel closes, because that is recomputed from the sprite each time.
    const targetWidth = Math.max(MENU_WIDTH, Math.min(width, wa.width - EDGE_MARGIN * 2));
    const targetHeight = Math.max(MENU_HEIGHT, Math.min(height, wa.height - EDGE_MARGIN * 2));
    const x = clamp(desiredX, wa.x + EDGE_MARGIN, wa.x + wa.width - targetWidth - EDGE_MARGIN);
    const y = clamp(desiredY, wa.y + EDGE_MARGIN, wa.y + wa.height - targetHeight - EDGE_MARGIN);
    return { x, y, width: targetWidth, height: targetHeight };
  }

  /**
   * Resize between the column-only aspect and a hosted panel's. Called by the
   * page, which knows what it is showing and how tall the panel's content
   * wants to be. The bounds are rebuilt from the sprite anchor rather than from
   * the current rect, so closing a panel puts the column back exactly where a
   * right-click would have put it.
   */
  function setHosted(nextHosted, height) {
    if (!menuWin || menuWin.isDestroyed()) return;
    hosted = nextHosted === true;
    const rawHeight = typeof height === "number" && Number.isFinite(height) ? height : MENU_HEIGHT;
    const wantedHeight = hosted
      ? clamp(Math.round(rawHeight), MENU_HEIGHT, HOSTED_MAX_HEIGHT)
      : MENU_HEIGHT;
    const wantedWidth = hosted ? HOSTED_WIDTH : MENU_WIDTH;
    const next = computeBounds(wantedWidth, wantedHeight);
    if (!next) return;
    const current = menuWin.getBounds();
    if (current.x === next.x && current.y === next.y &&
        current.width === next.width && current.height === next.height) return;
    try {
      menuWin.setBounds(next);
    } catch (err) {
      console.warn("Clawd: pet menu resize failed:", err.message);
    }
  }

  /**
   * Let the task brief's existing IPC answer requests from this menu window.
   * The channels, action ids and payloads are unchanged; only the sender is
   * admitted, and an action that would otherwise close the brief window closes
   * the menu instead. The standalone brief keeps its own window path.
   */
  function attachBriefHost(win) {
    try {
      const brief = require("../../clawd-task-brief");
      if (brief && typeof brief.setClawdTaskBriefHost === "function") {
        brief.setClawdTaskBriefHost(win.webContents, () => {
          if (menuWin === win) close(false);
        });
        return () => {
          try {
            if (typeof brief.clearClawdTaskBriefHost === "function") {
              brief.clearClawdTaskBriefHost(win.webContents);
            }
          } catch { /* the module may already be gone */ }
        };
      }
    } catch {
      // A standalone pet build without AIPA's task brief has nothing to host;
      // the BRIEF row is not offered there either.
    }
    return () => {};
  }

  /**
   * Let the notice centre's existing IPC answer requests from this menu window.
   * The channels, action ids, copy path and painted-rows read rule are
   * unchanged; only the sender is admitted. An action that would otherwise
   * destroy the standalone window — Open, Open task — closes the menu instead.
   * The notice log's own Escape returns to the icon column before any of this:
   * the panel calls the slot's close, so the window is never asked to go away.
   * The standalone notice-centre window keeps its own path and IPC.
   */
  function attachNoticeHost(win) {
    try {
      const notices = require("../../clawd-notice-center");
      if (notices && typeof notices.setClawdNoticeCenterHost === "function") {
        notices.setClawdNoticeCenterHost(win.webContents, () => {
          if (menuWin === win) close(false);
        });
        return () => {
          try {
            if (typeof notices.clearClawdNoticeCenterHost === "function") {
              notices.clearClawdNoticeCenterHost(win.webContents);
            }
          } catch { /* the module may already be gone */ }
        };
      }
    } catch {
      // A standalone pet build without AIPA's notice centre has nothing to
      // host; the NOTICES row is not offered there either.
    }
    return () => {};
  }

  /**
   * Let the week review's existing IPC answer requests from this menu window.
   * The channels, action ids, clipboard path and store writes are unchanged;
   * only the sender is admitted, and an action that would otherwise destroy the
   * standalone window — Open row, Open Tasks — closes the menu instead. The
   * card's own Escape returns to the icon column before any of this: the panel
   * calls the slot's close, so the window is never asked to go away. The
   * standalone week-review window keeps its own path and IPC.
   */
  function attachReviewHost(win) {
    try {
      const review = require("../../clawd-week-review");
      if (review && typeof review.setClawdWeekReviewHost === "function") {
        review.setClawdWeekReviewHost(win.webContents, () => {
          if (menuWin === win) close(false);
        });
        return () => {
          try {
            if (typeof review.clearClawdWeekReviewHost === "function") {
              review.clearClawdWeekReviewHost(win.webContents);
            }
          } catch { /* the module may already be gone */ }
        };
      }
    } catch {
      // A build without AIPA's week review has nothing to host; the standalone
      // window remains the path for review notices and the pet's own menu.
    }
    return () => {};
  }

  /**
   * Let the capture bar's existing IPC answer requests from this menu window.
   * The channels, parsing rules and store write are unchanged; only the sender
   * is admitted, and an action that would otherwise destroy the standalone bar
   * (Enter on a filed line, Escape, api.close) closes the panel back to the
   * icon column instead. The standalone window keeps its own path and IPC.
   */
  function attachCaptureHost(win) {
    try {
      const capture = require("../../task-capture");
      if (capture && typeof capture.setClawdTaskCaptureHost === "function") {
        // The capture bar's "close" is the slot's: return to the icon column,
        // not the window. The page owns that transition; main only says when.
        capture.setClawdTaskCaptureHost(win.webContents, () => {
          if (menuWin !== win || win.isDestroyed()) return;
          try { win.webContents.send("pet-menu-close-panel"); } catch { /* gone */ }
        });
        return () => {
          try {
            if (typeof capture.clearClawdTaskCaptureHost === "function") {
              capture.clearClawdTaskCaptureHost(win.webContents);
            }
          } catch { /* the module may already be gone */ }
        };
      }
    } catch {
      // A standalone pet build without AIPA's task store has nothing to host;
      // the CAPTURE row is not offered there either.
    }
    return () => {};
  }

  function reveal() {
    if (!menuWin || menuWin.isDestroyed() || menuWin.isVisible()) return;
    clearRevealTimer();
    const focused = BrowserWindow.getFocusedWindow();
    previousFocus = focused && focused !== menuWin ? focused : null;
    // Applied before the first show: on Windows a transparent, focusable window
    // otherwise gets a taskbar button for the fraction of a second it is up.
    if (typeof ctx.hideFromTaskbar === "function") ctx.hideFromTaskbar(menuWin);
    menuWin.show();
    menuWin.focus();
    blurArmedAt = Date.now() + BLUR_ARM_MS;
    if (isWin) menuWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  /**
   * Destroy the menu. Destroy rather than hide: the next open starts from a
   * clean renderer, so a stuck animation or a stale state flag cannot survive
   * an open/close cycle.
   *
   * `restoreFocus` is false on the click-away path. There the user already
   * chose where focus should go by clicking; handing it back to the pet would
   * undo that choice and steal focus from the app they just switched to.
   */
  function close(restoreFocus = true) {
    clearRevealTimer();
    blurArmedAt = 0;
    hosted = false;
    const win = menuWin;
    menuWin = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (err) {
        console.warn("Clawd: pet menu destroy failed:", err.message);
      }
    }
    const restore = previousFocus;
    previousFocus = null;
    // Restoring the window that owned focus before the menu opened is what
    // keeps the menu from holding the keyboard away from a text field.
    if (restoreFocus && restore && !restore.isDestroyed() && restore.isVisible()) {
      try { restore.focus(); } catch { /* window may be on its way out */ }
    }
  }

  function fail() {
    if (fallbackFired) return;
    fallbackFired = true;
    close();
    if (typeof ctx.onUnavailable === "function") ctx.onUnavailable();
  }

  /**
   * `options.panel` opens a hosted panel as part of this menu: the page mounts
   * it before reporting ready, and main resizes before showing. On an already
   * open menu the same request means "show this panel here" rather than the
   * usual toggle-closed.
   */
  function open(options) {
    const panelId = options && typeof options.panel === "string" ? options.panel : "";
    if (isOpen()) {
      if (panelId) {
        try {
          menuWin.webContents.send("pet-menu-open-panel", panelId);
          if (isWin) menuWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
          menuWin.show();
          menuWin.focus();
        } catch (err) {
          return false;
        }
        return true;
      }
      close();
      return true;
    }
    if (menuWin && !menuWin.isDestroyed()) close();
    if (!ctx.win || ctx.win.isDestroyed()) {
      return false;
    }

    const bounds = computeBounds();
    if (!bounds) {
      return false;
    }

    hosted = false;
    fallbackFired = false;
    try {
      menuWin = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        alwaysOnTop: !isMac,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        focusable: true,
        ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
        ...(isMac ? { type: "panel", roundedCorners: false } : {}),
        webPreferences: {
          preload: path.join(__dirname, "preload-pet-menu.js"),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      menuWin = null;
      console.warn("Clawd: pet menu window creation failed:", err.message);
      return false;
    }

    // Every handler below belongs to this window, not to whichever menu is
    // current later. A toggle-close destroys the old window asynchronously; a
    // right-click that opens the next menu in between must not have its blur,
    // "closed" or reveal-timeout handler fire against the *new* window.
    const win = menuWin;
    const isCurrent = () => menuWin === win;
    // The brief and notice centre IPCs register once for the app's lifetime;
    // this window is the sender they accept while the menu is up. A callback
    // closes this menu when an action (open task, start, open tasks, open a
    // notice's session) hands off to AIPA.
    const detachBriefHost = attachBriefHost(win);
    const detachNoticeHost = attachNoticeHost(win);
    const detachReviewHost = attachReviewHost(win);
    const detachCaptureHost = attachCaptureHost(win);

    if (isWin) win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (isLinux) win.setSkipTaskbar(true);
    if (typeof ctx.guardAlwaysOnTop === "function") ctx.guardAlwaysOnTop(win);

    win.on("blur", () => {
      // Click-away: the menu is the only window that should hold focus while
      // it is up. An early blur during reveal is ignored.
      if (!isCurrent()) return;
      if (Date.now() < blurArmedAt) return;
      close(false);
    });
    win.on("closed", () => {
      // The host registration is per-window, not per-menu-instance; clear it
      // even when a newer menu has already replaced this one.
      detachBriefHost();
      detachNoticeHost();
      detachReviewHost();
      detachCaptureHost();
      if (!isCurrent()) return;
      clearRevealTimer();
      menuWin = null;
      previousFocus = null;
      hosted = false;
    });

    win.webContents.once("did-finish-load", () => {
      if (!isCurrent() || win.isDestroyed()) return;
      const base = ctx.getPayload();
      const payload = base && typeof base === "object" ? { ...base } : {};
      if (panelId) payload.initialPanel = panelId;
      win.webContents.send("pet-menu-show", payload);
    });
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false || !isCurrent()) return;
      fail();
    });
    win.webContents.on("render-process-gone", () => {
      if (!isCurrent()) return;
      fail();
    });

    win.loadFile(path.join(__dirname, "pet-menu.html"));

    // If the page never reports that it painted, showing it would leave an
    // invisible window that still swallows clicks. Hand the click back to the
    // native menu instead. Ownership matters here too: the previous menu's
    // timer must not fail a menu opened after it.
    revealTimer = setTimeout(() => {
      if (isCurrent()) fail();
    }, REVEAL_TIMEOUT_MS);
    revealTimer.unref?.();
    return true;
  }

  function isSender(event) {
    if (!menuWin || menuWin.isDestroyed()) return false;
    return BrowserWindow.fromWebContents(event.sender) === menuWin;
  }

  /**
   * Close first, act second. An action that brings AIPA forward must not be
   * undone by the menu's own focus restore a moment later.
   *
   * Every petal — including the second ring behind MORE — is one action id.
   * The nested ring itself lives in the renderer, so by the time anything
   * arrives here it is already a decision, not a navigation step.
   */
  function finish(actionId) {
    close();
    setTimeout(() => {
      if (typeof ctx.onAction === "function") ctx.onAction(actionId);
    }, 0);
  }

  const handleReady = (event) => {
    if (!isSender(event)) return;
    reveal();
  };
  const handleAction = (event, actionId) => {
    if (!isSender(event)) return;
    if (typeof actionId !== "string" || !actionId) return;
    finish(actionId);
  };
  const handleClose = (event) => {
    if (!isSender(event)) return;
    close();
  };
  /**
   * The page's panel slot tells main its aspect: `hosted` for the wide panel
   * window, and the content height the current panel asked for. Main clamps
   * both to the display, so a short work area scrolls the panel rather than
   * pushing it off-screen.
   */
  const handleHosted = (event, nextHosted, height) => {
    if (!isSender(event)) return;
    setHosted(nextHosted === true, height);
  };
  const handlePanelHeight = (event, height) => {
    if (!isSender(event)) return;
    if (hosted) setHosted(true, height);
  };
  /**
   * Contract AH: a surface row asks for its own window. Main opens it (the
   * factory owns the surface manager) and then closes this menu without
   * restoring focus, so the new window keeps the activation the user just
   * asked for. The menu is a menu, not a host: nothing is mounted here.
   */
  const handleOpenSurface = (event, id, directive) => {
    if (!isSender(event)) return;
    if (typeof id !== "string" || !id) return;
    if (typeof ctx.openSurface !== "function") return;
    try {
      ctx.openSurface(id, directive && typeof directive === "object" ? directive : null);
    } catch (err) {
      console.warn("Clawd: pet surface could not open:", err && err.message);
    }
    close(false);
  };
  /**
   * The RECENT ring asks for the conversation list on demand. Building it into
   * every payload would put a session-store walk between the page loading and
   * the menu appearing, inside the reveal budget. A reply that arrives after
   * the menu closed is simply never sent.
   */
  const handleSessions = (event) => {
    if (!isSender(event)) return;
    // An envelope: `ok:false` lets the page say the load failed and offer
    // Retry, instead of showing the same empty ring as "no conversations".
    // `total` is the full store count behind the five chips the ring can hold.
    let reply = { ok: false, list: [], total: 0 };
    try {
      const value = typeof ctx.getSessions === "function" ? ctx.getSessions() : null;
      if (Array.isArray(value)) {
        // Tolerate an older factory that still sends a bare list.
        reply = { ok: true, list: value, total: value.length };
      } else if (value && typeof value === "object" && Array.isArray(value.list)) {
        reply = {
          ok: value.ok !== false,
          list: value.list,
          total: typeof value.total === "number" && value.total >= value.list.length
            ? value.total
            : value.list.length,
        };
      }
    } catch (err) {
      console.warn("Clawd: pet menu session list failed:", err.message);
      reply = { ok: false, list: [], total: 0 };
    }
    if (!menuWin || menuWin.isDestroyed()) return;
    try {
      menuWin.webContents.send("pet-menu-sessions", reply);
    } catch {
      // The window went away between the guard and the send.
    }
  };

  ipcMain.on("pet-menu-ready", handleReady);
  ipcMain.on("pet-menu-action", handleAction);
  ipcMain.on("pet-menu-close", handleClose);
  ipcMain.on("pet-menu-sessions", handleSessions);
  ipcMain.on("pet-menu-hosted", handleHosted);
  ipcMain.on("pet-menu-panel-height", handlePanelHeight);
  ipcMain.on("pet-menu-open-surface", handleOpenSurface);

  function cleanup() {
    close(false);
    ipcMain.removeListener("pet-menu-ready", handleReady);
    ipcMain.removeListener("pet-menu-action", handleAction);
    ipcMain.removeListener("pet-menu-close", handleClose);
    ipcMain.removeListener("pet-menu-sessions", handleSessions);
    ipcMain.removeListener("pet-menu-hosted", handleHosted);
    ipcMain.removeListener("pet-menu-panel-height", handlePanelHeight);
    ipcMain.removeListener("pet-menu-open-surface", handleOpenSurface);
  }

  return {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: () => menuWin,
  };
};
