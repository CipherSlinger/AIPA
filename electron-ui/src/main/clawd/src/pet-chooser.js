/**
 * pet-chooser.js — the two-choice plate a plain left click on the pet opens.
 *
 * One window, created on demand and destroyed on close, like the radial menu
 * and the quick command bar. It is a transient decision surface: keeping a
 * hidden GPU-backed window around would answer IPC after the pet was hidden
 * and would outlive the click that made it. It is focusable because 1/2,
 * Up/Down, Enter and Esc are its whole keyboard story, skipped from the
 * taskbar, and clamped to the work area of the display the pet is on. Focus is
 * borrowed for the visit: dismissing the plate restores the window that owned
 * it, unless the user chose an option (that surface is about to take focus).
 *
 * The choices are not implemented here. NEW TASK is the chat surface with the
 * same `{ fresh: true }` directive the ring's New Task circle sends; QUICK ASK
 * is the quick command bar. Both are opened by the factory through
 * `ctx.onChoose`, after this window has closed, so neither opener has to know
 * the plate existed.
 */
const { BrowserWindow, ipcMain } = require("electron");
const path = require("path");

// About 220x120, a compact plate over the sprite. The page measures its own
// content and may ask for a little more; the ceiling keeps a long translation
// inside the display rather than letting the plate grow without bound.
const WIDTH = 220;
const HEIGHT = 128;
const MIN_HEIGHT = 112;
const MAX_HEIGHT = 260;
const EDGE_MARGIN = 8;
const PET_GAP = 10;
// A local page either loads or it does not; this only guards the ready
// handshake so a renderer that never reports back cannot leave an invisible,
// focused window over the desktop.
const REVEAL_TIMEOUT_MS = 1500;
// The plate is revealed after it painted. A blur in the first moment is the
// owner window losing activation, not the user clicking away.
const BLUR_ARM_MS = 220;
// The click that dismisses the plate by clicking the pet lands on the hit
// window: the chooser blurs (and closes) on mousedown, then the hit page sends
// its toggle on pointerup. Without this guard that second half would reopen
// the plate immediately. The same window covers a click-away to any other
// application.
const REOPEN_GUARD_MS = 400;

const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const isLinux = process.platform === "linux";
const WIN_TOPMOST_LEVEL = "pop-up-menu";
const LINUX_WINDOW_TYPE = "toolbar";

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

module.exports = function initPetChooser(ctx) {
  let chooserWin = null;
  let previousFocus = null;
  let revealTimer = null;
  let blurArmedAt = 0;
  // Timestamp of the last blur-dismissed close. A toggle arriving inside
  // REOPEN_GUARD_MS of it is the second half of that same click, not a request
  // to open again.
  let lastDismissAt = 0;
  let boxHeight = HEIGHT;

  function isOpen() {
    return !!(chooserWin && !chooserWin.isDestroyed() && chooserWin.isVisible());
  }

  // A window that is still loading counts as open for the toggle: the click
  // that would close an on-screen plate must not create a second window just
  // because the first one has not painted yet.
  function hasWindow() {
    return !!(chooserWin && !chooserWin.isDestroyed());
  }

  function clearRevealTimer() {
    if (!revealTimer) return;
    clearTimeout(revealTimer);
    revealTimer = null;
  }

  /**
   * Anchor the plate above the pet's visible sprite, centred on it, then clamp
   * to the work area of the display the pet is on. Above is the reading
   * direction — the plate is an answer to the pet — and a pet near the top of
   * a display falls back to below before the clamp. Both axes are rounded:
   * Electron centres a window whose x/y are fractional instead of honouring
   * the position, and the sprite's hit rect is measured in fractional pixels.
   */
  function computeBounds(height = HEIGHT) {
    if (!ctx.win || ctx.win.isDestroyed()) return null;
    const boxHeight = clamp(Math.round(height), MIN_HEIGHT, MAX_HEIGHT);
    const bounds = ctx.win.getBounds();
    const hit = typeof ctx.getHitRectScreen === "function" ? ctx.getHitRectScreen(bounds) : null;
    const left = hit ? hit.left : bounds.x;
    const top = hit ? hit.top : bounds.y;
    const right = hit ? hit.right : bounds.x + bounds.width;
    const bottom = hit ? hit.bottom : bounds.y + bounds.height;
    const cx = Math.round((left + right) / 2);
    const cy = Math.round((top + bottom) / 2);
    const wa = ctx.getNearestWorkArea(cx, cy);
    const minX = wa.x + EDGE_MARGIN;
    const maxX = wa.x + wa.width - WIDTH - EDGE_MARGIN;
    const minY = wa.y + EDGE_MARGIN;
    const maxY = wa.y + wa.height - boxHeight - EDGE_MARGIN;
    const x = clamp(Math.round(cx - WIDTH / 2), minX, maxX);

    const above = top - boxHeight - PET_GAP;
    const below = bottom + PET_GAP;
    const y = above >= minY ? above : (below <= maxY ? below : above);
    return {
      x: Math.round(x),
      y: Math.round(clamp(y, minY, maxY)),
      width: WIDTH,
      height: boxHeight,
    };
  }

  function reveal() {
    if (!chooserWin || chooserWin.isDestroyed() || chooserWin.isVisible()) return;
    clearRevealTimer();
    const focused = BrowserWindow.getFocusedWindow();
    previousFocus = focused && focused !== chooserWin ? focused : null;
    // Applied before the first show: on Windows a transparent, focusable window
    // otherwise gets a taskbar button for the fraction of a second it is up.
    if (typeof ctx.hideFromTaskbar === "function") ctx.hideFromTaskbar(chooserWin);
    chooserWin.show();
    chooserWin.focus();
    blurArmedAt = Date.now() + BLUR_ARM_MS;
    if (isWin) chooserWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  /**
   * Destroy the plate. `restoreFocus` is false for click-away and for a chosen
   * option: in both cases the user has already said where attention should go.
   * Esc keeps the old owner focused, so a chooser opened over a text field does
   * not cost the user their place.
   */
  function close(restoreFocus = true) {
    clearRevealTimer();
    blurArmedAt = 0;
    const win = chooserWin;
    chooserWin = null;
    boxHeight = HEIGHT;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (err) {
        console.warn("Clawd: pet chooser destroy failed:", err && err.message);
      }
    }
    const restore = previousFocus;
    previousFocus = null;
    if (!restoreFocus) return;
    if (restore && !restore.isDestroyed() && restore.isVisible()) {
      try { restore.focus(); } catch { /* window may be on its way out */ }
    }
  }

  /**
   * A plain click on the pet. If the plate is up (or still loading), the click
   * dismisses it; otherwise it opens. The blur guard is what makes "the click
   * that dismissed it" a close rather than an immediate reopen.
   */
  function toggle() {
    if (hasWindow()) {
      close(false);
      return true;
    }
    if (Date.now() - lastDismissAt < REOPEN_GUARD_MS) return false;
    return open();
  }

  function focusWindow() {
    if (!chooserWin || chooserWin.isDestroyed()) return;
    try {
      chooserWin.show();
      chooserWin.focus();
      if (isWin) chooserWin.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    } catch {
      // The window went away between the guard and the call.
    }
  }

  function open() {
    if (hasWindow()) {
      focusWindow();
      return true;
    }
    if (!ctx.win || ctx.win.isDestroyed()) {
      console.warn("Clawd: pet chooser has no pet window to anchor to");
      return false;
    }

    const bounds = computeBounds(HEIGHT);
    if (!bounds) return false;
    boxHeight = HEIGHT;
    lastDismissAt = 0;

    let win;
    try {
      win = new BrowserWindow({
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
          preload: path.join(__dirname, "preload-pet-chooser.js"),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.warn("Clawd: pet chooser window creation failed:", err && err.message);
      return false;
    }
    chooserWin = win;

    // Every handler below belongs to this window. A toggle-close destroys it
    // asynchronously; a click that opens the next plate in between must not
    // have a late event fire against the new window.
    const isCurrent = () => chooserWin === win;

    if (isWin) win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
    if (isLinux) win.setSkipTaskbar(true);
    if (typeof ctx.guardAlwaysOnTop === "function") ctx.guardAlwaysOnTop(win);

    win.on("blur", () => {
      if (!isCurrent()) return;
      if (Date.now() < blurArmedAt) return;
      // Click-away. The user chose where focus should go; restore nothing.
      lastDismissAt = Date.now();
      close(false);
    });
    win.on("closed", () => {
      if (!isCurrent()) return;
      clearRevealTimer();
      chooserWin = null;
      previousFocus = null;
      boxHeight = HEIGHT;
    });

    win.webContents.once("did-finish-load", () => {
      if (!isCurrent() || win.isDestroyed()) return;
      sendToWindow(win, "pet-chooser-show", {
        lang: typeof ctx.getLang === "function" ? ctx.getLang() : "en",
        // The ring's resolved skin, the same two-value mode every pet surface
        // gets; anything but an explicit light keeps dark.
        mode: typeof ctx.getMode === "function" && ctx.getMode() === "light" ? "light" : "dark",
      });
    });
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false || !isCurrent()) return;
      console.warn("Clawd: pet chooser page failed to load");
      close(false);
    });
    win.webContents.on("render-process-gone", () => {
      if (!isCurrent()) return;
      console.warn("Clawd: pet chooser renderer went away");
      close(false);
    });

    win.loadFile(path.join(__dirname, "pet-chooser.html"));

    // If the page never reports a paint, showing it would leave an invisible,
    // focused window that still swallows clicks.
    revealTimer = setTimeout(() => {
      if (!isCurrent()) return;
      console.warn("Clawd: pet chooser did not become ready");
      close(false);
    }, REVEAL_TIMEOUT_MS);
    revealTimer.unref?.();
    return true;
  }

  function sendToWindow(win, channel, payload) {
    try {
      win.webContents.send(channel, payload);
    } catch {
      // The window went away between the guard and the send.
    }
  }

  function isSender(event) {
    if (!chooserWin || chooserWin.isDestroyed()) return false;
    return BrowserWindow.fromWebContents(event.sender) === chooserWin;
  }

  /**
   * Close first, act second. The chosen surface is about to take focus; a
   * focus restore from this window a moment later would steal it back.
   */
  function finish(actionId) {
    close(false);
    setTimeout(() => {
      if (typeof ctx.onChoose !== "function") return;
      try {
        ctx.onChoose(actionId);
      } catch (err) {
        console.warn("Clawd: pet chooser action failed:", err && err.message);
      }
    }, 0);
  }

  const handleReady = (event) => {
    if (!isSender(event)) return;
    reveal();
  };
  const handleChoose = (event, actionId) => {
    if (!isSender(event)) return;
    if (actionId !== "new-task" && actionId !== "quick-ask") {
      console.warn("Clawd: pet chooser sent an unknown action:", actionId);
      return;
    }
    finish(actionId);
  };
  const handleClose = (event) => {
    if (!isSender(event)) return;
    close();
  };
  /**
   * The page measures its own content. Main owns the ceiling and re-anchors
   * from the sprite, so a grown plate still sits above the pet and inside the
   * work area.
   */
  const handleResize = (event, height) => {
    if (!isSender(event) || !chooserWin || chooserWin.isDestroyed()) return;
    const requested = typeof height === "number" && Number.isFinite(height)
      ? height
      : HEIGHT;
    const next = clamp(Math.round(requested), MIN_HEIGHT, MAX_HEIGHT);
    if (next === boxHeight) return;
    const bounds = computeBounds(next);
    if (!bounds) return;
    boxHeight = next;
    try {
      chooserWin.setBounds(bounds);
    } catch (err) {
      console.warn("Clawd: pet chooser resize failed:", err && err.message);
    }
  };

  ipcMain.on("pet-chooser-ready", handleReady);
  ipcMain.on("pet-chooser-choose", handleChoose);
  ipcMain.on("pet-chooser-close", handleClose);
  ipcMain.on("pet-chooser-resize", handleResize);

  function cleanup() {
    close(false);
    ipcMain.removeListener("pet-chooser-ready", handleReady);
    ipcMain.removeListener("pet-chooser-choose", handleChoose);
    ipcMain.removeListener("pet-chooser-close", handleClose);
    ipcMain.removeListener("pet-chooser-resize", handleResize);
  }

  return {
    open,
    close,
    toggle,
    isOpen,
    cleanup,
    getWindow: () => chooserWin,
  };
};
