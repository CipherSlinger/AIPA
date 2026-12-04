/**
 * preload-pet-chooser — the narrow bridge between the left-click chooser page
 * and the main-process module that owns its window.
 *
 * One payload in, one action id out. The page never names a window, a path or a
 * conversation: it only says which of its two choices was picked, and main
 * opens the existing surface for that choice.
 */
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("petChooserAPI", {
  onShow: (cb) => subscribe("pet-chooser-show", cb),
  // The page states its choice, never a window or a session.
  choose: (action) => {
    if (action !== "new-task" && action !== "quick-ask") return;
    ipcRenderer.send("pet-chooser-choose", action);
  },
  // The page measures its own content; main owns the ceiling and the clamp.
  resize: (height) =>
    ipcRenderer.send("pet-chooser-resize", Number(height) || 0),
  close: () => ipcRenderer.send("pet-chooser-close"),
  // "I painted": main reveals the window only after this arrives.
  ready: () => ipcRenderer.send("pet-chooser-ready"),
});
