/**
 * preload-task-dispatch — the bridge between the dispatch form and main.
 *
 * The page owns no state that matters: it sends one form payload, asks main to
 * pick files, and reports how tall its own plate is so main can size the
 * window. Task creation, material copying, the turn and the notices all stay in
 * `task-dispatch.ts`; the page never names a task id or a path it made up.
 *
 * A dropped file's native path is not on the File object (Electron 32 removed
 * `File.path`); `webUtils.getPathForFile` is the supported replacement and has
 * to be called here, where the File is still native.
 */
const { contextBridge, ipcRenderer, webUtils } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("taskDispatchAPI", {
  onShow: (cb) => subscribe("task-dispatch-show", cb),
  onError: (cb) => subscribe("task-dispatch-error", cb),
  onState: (cb) => subscribe("task-dispatch-state", cb),
  onFocus: (cb) => subscribe("task-dispatch-focus", cb),
  ready: () => ipcRenderer.send("task-dispatch-ready"),
  // The task's parent folder is the app's default (`~/AIPA/Tasks`), so the
  // form names no directory: goal, and the materials to copy in. Main derives
  // a provisional title from the goal; the model summarizes the real one.
  submit: (payload) => {
    const value = payload && typeof payload === "object" ? payload : {};
    const materials = Array.isArray(value.materials)
      ? value.materials
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const path = typeof item.path === "string" ? item.path : "";
            if (!path) return null;
            return {
              path,
              source: item.source === "drop" ? "drop" : "picker",
            };
          })
          .filter(Boolean)
          .slice(0, 40)
      : [];
    ipcRenderer.send("task-dispatch-submit", {
      goal: typeof value.goal === "string" ? value.goal : "",
      materials,
    });
  },
  close: () => ipcRenderer.send("task-dispatch-close"),
  resize: (height) =>
    ipcRenderer.send("task-dispatch-resize", { height: Number(height) || 0 }),
  // The system file dialog is main's, so the grant it creates is main's too.
  pickFiles: () => ipcRenderer.invoke("task-dispatch-pick-files"),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});