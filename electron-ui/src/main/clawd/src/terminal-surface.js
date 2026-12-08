/**
 * terminal-surface.js — the pet's terminal as its own window.
 *
 * The main window's TerminalDock is a React dock; this window is the same
 * instrument without the main window. It is one window, one shell: reopening
 * focuses the existing window instead of stacking a second one, and closing
 * the window destroys its PTY.
 *
 * No new IPC exists for this. The page calls the same `pty:create`,
 * `pty:write`, `pty:resize` and `pty:destroy` handlers the renderer calls,
 * with the same argument shapes. The one thing those handlers cannot do for a
 * pet-only boot is address the pushes: their `send` sink belongs to the main
 * window. So this manager attaches the existing PTY events for the session id
 * it chose and forwards them over the *existing* `pty:data` / `pty:exit`
 * channels to this window. The id is generated here, never by the page, which
 * is also what keeps this window's shell separate from any shell the main
 * window already runs.
 *
 * Escape is left to the shell while the terminal has focus (so vim and a
 * running command get the key, which is the shell's chance to be left alone).
 * Escape closes the window when focus is on the surface chrome, and the close
 * button always closes it. Closing is explicit: it is the one action that
 * ends the shell.
 */
const { BrowserWindow, ipcMain } = require("electron");
const path = require("path");

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";
const LINUX_WINDOW_TYPE = "toolbar";

// A working terminal, not a 550px pet panel. The plate is still the same
// instrument; the window is wider because a shell needs columns.
const WIDTH = 900;
const HEIGHT = 580;
const MIN_WIDTH = 480;
const MIN_HEIGHT = 320;
const EDGE_MARGIN = 10;
const PET_GAP = 12;
const REVEAL_TIMEOUT_MS = 6000;

// The surface id the ring and the factory use.
const TERMINAL_SURFACE_ID = "terminal";

/**
 * A lazy export read. A standalone pet build may not ship AIPA's PTY layer;
 * the window then has no shell to start, which is a visible page message, not
 * a crash on the pet's boot path.
 */
function loadExport(modulePath, name) {
  try {
    const mod = require(modulePath);
    return mod ? mod[name] || null : null;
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

module.exports = function initTerminalSurface(ctx) {
  const ptyManager = loadExport("../../pty/pty-manager", "ptyManager");
  const fallbackShellManager = loadExport("../../pty/fallback-shell", "fallbackShellManager");
  const shellCommand = loadExport("../../pty/shell-command", "resolveShellCommand");
  const configManager = loadExport("../../config/config-manager", "getPref");
  const electronApp = require("electron").app;

  /** The one window. `entry.sessionId` is the shell that window owns. */
  let entry = null;

  function isOpen() {
    return !!(entry && entry.win && !entry.win.isDestroyed() && entry.win.isVisible());
  }

  function locale() {
    try {
      const base = typeof ctx.getPayload === "function" ? (ctx.getPayload() || {}) : {};
      return typeof base.lang === "string" && base.lang ? base.lang : "en";
    } catch {
      return "en";
    }
  }

  /** The folder the shell starts in. Same preference the main window's dock uses. */
  function workingDir() {
    let preferred = "";
    try {
      preferred = typeof configManager === "function" ? (configManager("workingDir") || "") : "";
    } catch { /* a store read must not block the window */ }
    if (typeof preferred === "string" && preferred.trim()) return preferred.trim();
    try {
      return electronApp.getPath("home");
    } catch {
      return process.env.USERPROFILE || process.env.HOME || process.cwd();
    }
  }

  /** A session id no other window can share. */
  function createSessionId() {
    const salt = Math.floor(Math.random() * 0xffffff).toString(36);
    return `terminal-surface-${process.pid.toString(36)}-${Date.now().toString(36)}-${salt}`;
  }

  /** Place the window beside the pet, then clamp it into the work area. */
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

    const area = petRight != null ? ctx.getNearestWorkArea(petRight, petTop) : fallbackArea;
    const width = Math.max(
      Math.min(MIN_WIDTH, Math.max(320, area.width - EDGE_MARGIN * 2)),
      Math.min(WIDTH, Math.max(320, area.width - EDGE_MARGIN * 2))
    );
    const height = Math.max(
      Math.min(MIN_HEIGHT, Math.max(240, area.height - EDGE_MARGIN * 2)),
      Math.min(HEIGHT, Math.max(240, area.height - EDGE_MARGIN * 2))
    );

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
      width,
      height,
    };
  }

  function reveal(target) {
    if (!target || target.isDestroyed() || target.isVisible()) return;
    if (typeof ctx.hideFromTaskbar === "function") ctx.hideFromTaskbar(target);
    try {
      target.show();
      target.focus();
      // Normal-band window: moveTop is the whole "open in front" step. The
      // terminal is a page, so it must not be pinned above other applications.
      target.moveTop();
    } catch (err) {
      console.warn("Clawd: terminal surface could not reveal:", err && err.message);
      return;
    }
    // Re-applies visibility to the PET and its bubbles only; the terminal is
    // not in that list, so this does not re-top it.
    if (typeof ctx.reapplyMacVisibility === "function") ctx.reapplyMacVisibility();
  }

  function send(win, channel, ...args) {
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send(channel, ...args); } catch { /* the window went away */ }
  }

  /**
   * Forward this window's PTY events to this window. Both managers are
   * subscribed: only the one that actually spawned the session emits, and a
   * missing manager simply never does. The listeners exist before the page
   * can call `pty:create`, so the shell's first prompt is not lost.
   */
  function attachPty(record, win, sessionId) {
    const dataChannel = `data:${sessionId}`;
    const exitChannel = `exit:${sessionId}`;
    const onData = (data) => send(win, "pty:data", sessionId, data);
    const onExit = (info) => send(win, "pty:exit", sessionId, info);
    const managers = [ptyManager, fallbackShellManager].filter(Boolean);

    for (const manager of managers) {
      manager.on(dataChannel, onData);
      manager.on(exitChannel, onExit);
    }

    record.detachPty = () => {
      for (const manager of managers) {
        try { manager.removeListener(dataChannel, onData); } catch { /* gone */ }
        try { manager.removeListener(exitChannel, onExit); } catch { /* gone */ }
      }
    };
    const killNow = () => {
      for (const manager of managers) {
        try { manager.destroy(sessionId); } catch { /* the session may already be gone */ }
      }
    };
    record.destroyPty = () => {
      if (record.ptyDestroyed) return;
      record.ptyDestroyed = true;
      if (typeof record.detachPty === "function") record.detachPty();
      killNow();
      // A window closed while `pty:create` was still in flight would reach the
      // line above before the shell existed. These two late passes catch that
      // creation and kill it; destroying a session that never appeared is a
      // no-op. The ids are unique per window, so a newer window is never hit.
      for (const delay of [1500, 5000]) {
        const timer = setTimeout(killNow, delay);
        timer.unref?.();
      }
    };
  }

  function sendShow(record) {
    const win = record.win;
    if (!win || win.isDestroyed()) return;
    let base = {};
    try {
      base = typeof ctx.getPayload === "function" ? (ctx.getPayload() || {}) : {};
    } catch (err) {
      console.warn("Clawd: terminal surface payload failed:", err && err.message);
    }
    let shell = "";
    try {
      shell = typeof shellCommand === "function" ? shellCommand().label : "";
    } catch { /* a label is cosmetic */ }
    send(win, "terminal-surface-show", {
      lang: typeof base.lang === "string" ? base.lang : "en",
      mode: base.mode === "light" ? "light" : "dark",
      sessionId: record.sessionId,
      cwd: record.cwd,
      shell: shell,
    });
  }

  function open() {
    if (entry && entry.win && !entry.win.isDestroyed()) {
      // Still loading: the ready handshake will reveal and focus it.
      if (!entry.ready) return true;
      try {
        entry.win.show();
        entry.win.focus();
        // Raise within the normal band on re-open; never re-enter topmost.
        entry.win.moveTop();
      } catch (err) {
        console.warn("Clawd: terminal surface could not focus:", err && err.message);
      }
      return true;
    }

    if (!ctx.win || ctx.win.isDestroyed()) return false;

    const bounds = computeBounds();
    const sessionId = createSessionId();
    let win;
    try {
      win = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        // The terminal is a page, not part of the pet: it may open in front,
        // but it must go behind another application when the user switches to
        // one instead of staying glued to the desktop's top.
        alwaysOnTop: false,
        resizable: true,
        minWidth: Math.min(MIN_WIDTH, bounds.width),
        minHeight: Math.min(MIN_HEIGHT, bounds.height),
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
          preload: path.join(__dirname, "preload-terminal-surface.js"),
          nodeIntegration: false,
          contextIsolation: true,
          // The preload only reads the installed xterm UMD file paths for the
          // page; it needs Node resolution, not page access to Node.
          sandbox: false,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      console.warn("Clawd: terminal surface window creation failed:", err && err.message);
      return false;
    }

    const record = {
      win,
      ready: false,
      sessionId,
      cwd: workingDir(),
      revealTimer: null,
      ptyDestroyed: false,
      detachPty: null,
      destroyPty: null,
    };
    entry = record;
    attachPty(record, win, sessionId);

    if (isLinux) {
      try { win.setSkipTaskbar(true); } catch { /* not fatal */ }
    }
    // No guardAlwaysOnTop: it would re-top this page every time another window
    // legitimately took the front. The guard stays reserved for pet windows.

    win.webContents.once("did-finish-load", () => sendShow(record));
    win.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      console.warn("Clawd: terminal surface failed to load");
      close();
    });
    win.webContents.on("render-process-gone", () => close());

    // No before-input-event Escape here: the page decides whether the shell
    // or the window owns the key, so a focused terminal keeps Escape.
    win.on("closed", () => {
      if (record.destroyPty) record.destroyPty();
      if (entry && entry.win === win) entry = null;
    });

    win.loadFile(path.join(__dirname, "terminal-surface.html"));

    const timer = setTimeout(() => {
      if (!record.ready) {
        console.warn("Clawd: terminal surface never reported ready");
        close();
      }
    }, REVEAL_TIMEOUT_MS);
    timer.unref?.();
    record.revealTimer = timer;

    return true;
  }

  /** Destroy the terminal window and the shell it owns. */
  function close() {
    const record = entry;
    entry = null;
    if (!record) return;
    if (record.revealTimer) {
      clearTimeout(record.revealTimer);
      record.revealTimer = null;
    }
    if (record.destroyPty) record.destroyPty();
    if (record.win && !record.win.isDestroyed()) {
      try { record.win.destroy(); } catch (err) {
        console.warn("Clawd: terminal surface destroy failed:", err && err.message);
      }
    }
  }

  // ── IPC: the window's own lifecycle ───────────────────────────────────────
  function senderRecord(event) {
    if (!entry || !entry.win || entry.win.isDestroyed()) return null;
    return event.sender === entry.win.webContents ? entry : null;
  }

  const handleReady = (event) => {
    const record = senderRecord(event);
    if (!record) return;
    record.ready = true;
    if (record.revealTimer) {
      clearTimeout(record.revealTimer);
      record.revealTimer = null;
    }
    reveal(record.win);
  };

  const handleClose = (event) => {
    if (!senderRecord(event)) return;
    close();
  };

  ipcMain.on("terminal-surface-ready", handleReady);
  ipcMain.on("terminal-surface-close", handleClose);

  function cleanup() {
    close();
    ipcMain.removeListener("terminal-surface-ready", handleReady);
    ipcMain.removeListener("terminal-surface-close", handleClose);
  }

  return {
    open,
    close,
    isOpen,
    cleanup,
    getWindow: () => (entry && entry.win && !entry.win.isDestroyed() ? entry.win : null),
    // Main-side identity for the harness and diagnostics: the shell this
    // window owns, never a page-supplied value.
    getSessionId: () => (entry ? entry.sessionId : ""),
    listOpen: () => (entry && entry.win && !entry.win.isDestroyed() ? [TERMINAL_SURFACE_ID] : []),
  };
};
