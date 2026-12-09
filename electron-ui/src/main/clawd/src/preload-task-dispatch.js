/**
 * preload-task-dispatch — the bridge between the dispatch form and main.
 *
 * The page owns no state that matters: it sends one form payload, asks main to
 * pick a folder, and reports how tall its own plate is so main can size the
 * window. Task creation, path validation, the turn and the notices all stay in
 * `task-dispatch.ts`; the page never names a task id or a directory it made up.
 */
const { contextBridge, ipcRenderer } = require("electron");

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
  // All five fields are sent, always: an empty persona/workflow is "", which
  // main reads as "none". `folder` is the displayed path; main validates it.
  submit: (payload) => {
    const value = payload && typeof payload === "object" ? payload : {};
    ipcRenderer.send("task-dispatch-submit", {
      title: typeof value.title === "string" ? value.title : "",
      goal: typeof value.goal === "string" ? value.goal : "",
      folder: typeof value.folder === "string" ? value.folder : "",
      personaId: typeof value.personaId === "string" ? value.personaId : "",
      workflowId: typeof value.workflowId === "string" ? value.workflowId : "",
    });
  },
  close: () => ipcRenderer.send("task-dispatch-close"),
  resize: (height) =>
    ipcRenderer.send("task-dispatch-resize", { height: Number(height) || 0 }),
  // The system folder dialog is main's, so the grant it creates is main's too.
  pickFolder: (current) =>
    ipcRenderer.invoke(
      "task-dispatch-pick-folder",
      typeof current === "string" ? current : "",
    ),
});
