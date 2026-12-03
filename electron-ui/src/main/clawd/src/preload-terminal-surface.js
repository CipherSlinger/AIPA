/**
 * preload-terminal-surface.js — the terminal window's only bridge.
 *
 * It mirrors the main renderer's PTY calls exactly:
 *
 *   ptyCreate(args)              → ipcRenderer.invoke("pty:create", args)
 *   ptyWrite({ sessionId, data })→ ipcRenderer.invoke("pty:write", args)
 *   ptyResize({sessionId, cols, rows}) → ipcRenderer.invoke("pty:resize", args)
 *   ptyDestroy(sessionId)        → ipcRenderer.invoke("pty:destroy", sessionId)
 *   onPtyData(sessionId, cb)     → "pty:data" filtered by session id
 *   onPtyExit(sessionId, cb)     → "pty:exit" filtered by session id
 *
 * No new channel is introduced. The window manager forwards the existing
 * events for the session id it generated; this bridge only filters them.
 *
 * `xtermAssets()` is page infrastructure, not a terminal capability. The page
 * is a plain HTML document (no bundler), so it loads the installed UMD builds
 * by path. Exposing the resolved paths here keeps the page independent of
 * where node_modules sits and works both in development and inside app.asar.
 */
const { contextBridge, ipcRenderer } = require("electron");
const { pathToFileURL } = require("url");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function resolveAsset(moduleId) {
  try {
    return pathToFileURL(require.resolve(moduleId)).href;
  } catch {
    return "";
  }
}

contextBridge.exposeInMainWorld("terminalSurfaceAPI", {
  // Page infrastructure: the show payload, the reveal handshake, close.
  onShow: (cb) => subscribe("terminal-surface-show", cb),
  ready: () => ipcRenderer.send("terminal-surface-ready"),
  close: () => ipcRenderer.send("terminal-surface-close"),

  // The PTY calls — the same shape the renderer's preload exposes.
  ptyCreate: (args) => ipcRenderer.invoke("pty:create", args),
  ptyWrite: (args) => ipcRenderer.invoke("pty:write", args),
  ptyResize: (args) => ipcRenderer.invoke("pty:resize", args),
  ptyDestroy: (sessionId) => ipcRenderer.invoke("pty:destroy", sessionId),

  // The two subscriptions. Each filters by the session id the page was given,
  // exactly like the renderer's `onPtyData` / `onPtyExit`.
  onPtyData: (sessionId, cb) => {
    const handler = (_event, sid, data) => { if (sid === sessionId) cb(data); };
    ipcRenderer.on("pty:data", handler);
    return () => ipcRenderer.removeListener("pty:data", handler);
  },
  onPtyExit: (sessionId, cb) => {
    const handler = (_event, sid, info) => { if (sid === sessionId) cb(info); };
    ipcRenderer.on("pty:exit", handler);
    return () => ipcRenderer.removeListener("pty:exit", handler);
  },

  // The installed xterm UMD files, loaded by the page as <script>/<link>.
  xtermAssets: () => ({
    js: resolveAsset("@xterm/xterm"),
    css: resolveAsset("@xterm/xterm/css/xterm.css"),
    fit: resolveAsset("@xterm/addon-fit"),
  }),
});
