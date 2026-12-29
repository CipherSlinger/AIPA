/**
 * preload-quick-command — the narrow bridge between the quick command page and
 * the main-process module that owns its window.
 *
 * One payload in, one prompt out. Nothing here can name a window, a path or a
 * session: the bar only says "this text" and the main process decides what a
 * turn is and where its answer goes.
 */
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("quickCommandAPI", {
  onShow: (cb) => subscribe("quick-command-show", cb),
  onPending: (cb) => subscribe("quick-command-pending", cb),
  onError: (cb) => subscribe("quick-command-error", cb),
  onFocus: (cb) => subscribe("quick-command-focus", cb),
  // The result phase: `state` is `running` when the turn starts, `streaming`
  // for each growing answer item, and `done` for the final card. The page owns
  // the plate; main only sends content and sizes.
  onResult: (cb) => subscribe("quick-command-result", cb),
  ready: () => ipcRenderer.send("quick-command-ready"),
  // The page states its choice, never an id: main holds the captured target.
  // An optional screenshot travels as the bounded inline data URL main already
  // showed it; main re-validates the prefix, shape and size before dispatch.
  submit: (text, mode, image) => {
    const payload = {
      prompt: String(text || ""),
      mode: mode === "continue" ? "continue" : "new",
    };
    if (image && typeof image === "object" && typeof image.dataUrl === "string") {
      payload.image = {
        dataUrl: image.dataUrl,
        mime: typeof image.mime === "string" ? image.mime : "image/png",
        width: Number(image.width) || 0,
        height: Number(image.height) || 0,
        bytes: Number(image.bytes) || 0,
      };
    }
    ipcRenderer.send("quick-command-submit", payload);
  },
  close: () => ipcRenderer.send("quick-command-close"),
  // The page measures its suggestion list; main owns the ceiling and the
  // work-area clamp, so this is only "I need this many more pixels". The
  // optional `history` flag says the plate is showing the result card for a
  // remembered answer (`true`) or has returned to the input bar (`false`);
  // omitted keeps the phase main already decided, as every live path does.
  resize: (extra, history) => {
    const payload = { extra: Number(extra) || 0 };
    if (history === true) payload.history = true;
    else if (history === false) payload.history = false;
    ipcRenderer.send("quick-command-resize", payload);
  },
  // The card's Copy action. The main process owns the OS clipboard: a hidden
  // or unfocused window cannot use the web clipboard API reliably, and this
  // page is often shown without focus once the answer lands. Resolves to
  // whether main actually wrote the clipboard, so the page can fall back
  // instead of showing "Copied" for a copy that failed.
  copyText: (text) => new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcRenderer.removeListener("quick-command-copy-result", onResult);
      resolve(ok === true);
    };
    const onResult = (_event, ok) => finish(ok === true);
    ipcRenderer.on("quick-command-copy-result", onResult);
    // A bridge that never answers (main gone) must not leave the button dead.
    timer = setTimeout(() => finish(false), 1500);
    try {
      ipcRenderer.send("quick-command-copy", { text: String(text || "") });
    } catch {
      finish(false);
    }
  }),
});
