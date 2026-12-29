const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// The radial menu owns no state: it renders the payload it is handed, reports
// that it painted (so the window is not shown empty), and sends one action id
// back. Everything else — positioning, focus, fallback — stays in pet-menu.js.
contextBridge.exposeInMainWorld("petMenuAPI", {
  onShow: (cb) => ipcRenderer.on("pet-menu-show", (_, payload) => cb(payload)),
  // A summon chord pressed while the menu is already up asks for one of the
  // hosted panels instead of opening a second menu.
  onOpenPanel: (cb) => ipcRenderer.on("pet-menu-open-panel", (_, id) => cb(id)),
  // Contract AH: a surface row asks main to open that surface as its own
  // window. Main opens the window and closes this menu; the page does not
  // mount anything into the slot. `directive` is the one-shot instruction
  // (today only the chat panel's `{ fresh: true }`).
  openSurface: (id, directive) => {
    if (typeof id !== "string" || !id) return;
    ipcRenderer.send(
      "pet-menu-open-surface",
      id,
      directive && typeof directive === "object" ? directive : null,
    );
  },
  // A hosted panel's own "close the surface" (Enter on a filed line, Escape)
  // comes back here: the panel leaves the slot, the menu window stays up.
  onClosePanel: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = () => cb();
    ipcRenderer.on("pet-menu-close-panel", handler);
    return () => ipcRenderer.removeListener("pet-menu-close-panel", handler);
  },
  // The panel slot tells main which aspect to use: column-only or the wide
  // panel window, and how tall the current panel's content wants to be.
  setHosted: (hosted, height) => ipcRenderer.send("pet-menu-hosted", !!hosted, height),
  ready: () => ipcRenderer.send("pet-menu-ready"),
  choose: (actionId) => ipcRenderer.send("pet-menu-action", actionId),
  close: () => ipcRenderer.send("pet-menu-close"),
});

// The same surface the standalone brief page gets from preload-task-brief.js.
// The brief module inside the menu is the same render path, so its load/action
// channels, action ids and height report stay unchanged. A hosted panel has no
// window of its own: closing is the menu's job (the page's slot controller
// calls pet-menu-close only if it ever needs to), and the height report goes to
// the menu's own geometry rather than to the standalone window.
contextBridge.exposeInMainWorld("taskBriefAPI", {
  load: () => ipcRenderer.invoke("task-brief:load"),
  action: (action) => ipcRenderer.invoke("task-brief:action", action),
  onUpdate: (cb) => subscribe("task-brief:update", cb),
  close: () => ipcRenderer.send("pet-menu-close"),
  // The hosted "New task" row opens the dispatch form's own window; the "+"
  // shortcut continues to mount the one-line capture in this card.
  openDispatch: () => ipcRenderer.send("task-dispatch-open"),
  reportHeight: (height) => ipcRenderer.send("pet-menu-panel-height", height),
});

// The same surface the standalone notice log gets from preload-notice-center.js.
// The hosted module is the same render path, so its load/action/copy channels,
// action ids and payloads stay unchanged. Two hosting differences:
//   - a height report goes to the menu's own geometry, not a window of its own;
//   - "close" is the notice log's marking close (the painted-rows rule), so it
//     keeps the `notice-center:close` channel. The panel then returns to the
//     icon column itself; main keeps the menu alive and only records the read.
contextBridge.exposeInMainWorld("noticeCenterAPI", {
  load: () => ipcRenderer.invoke("notice-center:load"),
  action: (action) => ipcRenderer.invoke("notice-center:action", action),
  copy: (id) => ipcRenderer.invoke("notice-center:copy", id),
  onUpdate: (cb) => subscribe("notice-center:update", cb),
  close: (options) => ipcRenderer.send("notice-center:close", options),
  reportHeight: (height) => ipcRenderer.send("pet-menu-panel-height", height),
});

// The same surface the standalone week review gets from preload-week-review.js.
// The hosted module is the same render path, so its load/action/copy channels,
// action ids and payloads stay unchanged. Two hosting differences:
//   - a height report goes to the menu's own geometry, not a window of its own;
//   - the panel's last close returns to the icon column itself, so main keeps
//     the menu alive. `week-review:close` stays exposed for the window path and
//     for a hosted page that ever sends it; main routes it through the host.
contextBridge.exposeInMainWorld("weekReviewAPI", {
  load: (offset) => ipcRenderer.invoke("week-review:load", offset),
  action: (action) => ipcRenderer.invoke("week-review:action", action),
  copy: (text) => ipcRenderer.invoke("week-review:copy", text),
  close: () => ipcRenderer.send("week-review:close"),
  reportHeight: (height) => ipcRenderer.send("pet-menu-panel-height", height),
});

// The same surface the standalone capture bar gets from
// preload-task-capture.js. The hosted module is the same render path, so its
// save/close/focus channels, action shapes and parsing stay unchanged. Three
// hosting differences:
//   - `load` answers with the labels/language/history the standalone page
//     receives through `task-capture-show`, because the menu window already
//     existed when the panel mounts and there is no did-finish-load to wait on;
//   - a height report goes to the menu's own geometry, not a window of its own;
//   - "close the surface" is the menu's slot (back to the icon column), which
//     main routes through the host rather than destroying a window.
contextBridge.exposeInMainWorld("taskCaptureAPI", {
  load: () => ipcRenderer.invoke("task-capture-load"),
  onShow: (cb) => subscribe("task-capture-show", cb),
  onSaved: (cb) => subscribe("task-capture-saved", cb),
  onError: (cb) => subscribe("task-capture-error", cb),
  onFocus: (cb) => subscribe("task-capture-focus", cb),
  save: (title, dueOn, repeat, stay, repeatEvery) => {
    ipcRenderer.send(
      "task-capture-save",
      String(title || ""),
      dueOn == null ? null : String(dueOn),
      repeat == null ? null : String(repeat),
      stay === true,
      repeatEvery == null ? null : Number(repeatEvery),
    );
  },
  close: () => ipcRenderer.send("task-capture-close"),
  ready: () => ipcRenderer.send("task-capture-ready"),
  resize: (extra) => ipcRenderer.send("task-capture-resize", { extra: Number(extra) || 0 }),
});

// Contract U: the Tasks panel. It reads the desk through the existing
// `tasks:list` (and the usage ledger, a read-only report). Two reversible row
// gestures are now local — Done, and the due-day chooser — because they are the
// gestures a reader reaches for before opening AIPA. Both reuse the brief's
// existing `task-brief:action` channel and its exact action shapes
// (`{ type: 'done' | 'defer' | 'undo', id, dueOn }`); this surface adds no IPC
// of its own and main still validates and performs every write. Everything
// else that would change something remains a hand-off:
//   - openInMain uses the brief's existing hand-off action, which focuses the
//     main window on the task (or on the Tasks view when no id is given);
//   - openConversation is the menu's own `session:<id>` action, the same path
//     the RECENT ring uses;
//   - startTask is the narrow `tasks:start` hand-off: main validates the task,
//     refuses archived or missing-folder records, and opens the pet chat
//     surface on a fresh conversation rooted in the task folder;
//   - reveal uses the existing `tasks:reveal` handler, which only opens the
//     task folder in the OS file manager.
// A menu-window push (`pet-menu-tasks-updated`, retargeted from the existing
// `tasks:changed` broadcast) tells an open panel to re-read `tasks:list`; the
// panel never trusts a second payload shape.
function loadTasksPanel() {
  return Promise.all([
    ipcRenderer.invoke("tasks:list"),
    ipcRenderer.invoke("org:load").catch(function () { return null; }),
  ]).then(function (answer) {
    var tasks = answer[0];
    var list = Array.isArray(tasks) ? tasks : [];
    var org = answer[1] && typeof answer[1] === "object" ? answer[1] : null;
    var departments = org && org.document && Array.isArray(org.document.departments)
      ? org.document.departments.map(function (node) {
          return node && typeof node === "object"
            ? { id: node.id, name: typeof node.name === "string" ? node.name : "" }
            : null;
        }).filter(function (node) { return node && typeof node.id === "string" && node.id; })
      : [];
    var ids = [];
    for (var i = 0; i < list.length; i++) {
      var sessions = list[i] && Array.isArray(list[i].sessions) ? list[i].sessions : [];
      for (var j = 0; j < sessions.length; j++) {
        var id = sessions[j] && sessions[j].sessionId;
        if (typeof id === "string" && id && ids.indexOf(id) === -1 && ids.length < 200) ids.push(id);
      }
    }
    if (!ids.length) return { tasks: list, usage: [], departments: departments };
    return Promise.resolve(ipcRenderer.invoke("usage:getForSessions", ids))
      .then(function (usage) {
        return { tasks: list, usage: Array.isArray(usage) ? usage : [], departments: departments };
      })
      .catch(function () {
        // An unreadable ledger is unknown spend, not a failed panel.
        return { tasks: list, usage: [], departments: departments };
      });
  }).catch(function () {
    return { tasks: [], usage: [], departments: [] };
  });
}

contextBridge.exposeInMainWorld("tasksPanelAPI", {
  load: () => loadTasksPanel(),
  // A bare signal: the panel re-reads the same `tasks:list` everything else
  // reads. No second source of truth travels on this channel.
  onUpdate: (cb) => subscribe("pet-menu-tasks-updated", cb),
  // The brief's reversible row actions, forwarded exactly as the brief sends
  // them. The surface is deliberately narrow: only these three action types
  // cross the bridge, so a panel bug cannot turn into a hand-made call to
  // another action the brief happens to support (capture, start, close).
  // Main remains the writer and the validator; a malformed `dueOn` is refused
  // there, not here, with the same sentence the brief would show.
  action: (action) => {
    var type = action && typeof action === "object" ? action.type : "";
    if (type !== "done" && type !== "defer" && type !== "undo") return Promise.resolve(null);
    var out = { type: type };
    if (typeof action.id === "string" && action.id) out.id = action.id;
    if (type === "defer") {
      if (action.dueOn === null) out.dueOn = null;
      else if (typeof action.dueOn === "string") out.dueOn = action.dueOn;
    }
    return ipcRenderer.invoke("task-brief:action", out);
  },
  openInMain: (taskId) => {
    var id = typeof taskId === "string" ? taskId : "";
    return ipcRenderer.invoke(
      "task-brief:action",
      id ? { type: "open", id: id } : { type: "open-tasks" },
    );
  },
  openConversation: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    // The same shape the menu's own session chips accept; a malformed id is
    // simply not an offer.
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
    ipcRenderer.send("pet-menu-action", "session:" + id);
    return true;
  },
  reveal: (taskId) => ipcRenderer.invoke("tasks:reveal", typeof taskId === "string" ? taskId : ""),
  // Open a fresh conversation for one task in its own folder with the task
  // brief prefilled — the same route the brief's Start action uses. The
  // channel accepts only a well-formed task id; main validates the task,
  // refuses archived or missing-folder records, and opens the pet chat surface.
  startTask: (taskId) => {
    var id = typeof taskId === "string" ? taskId : "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      return Promise.resolve({ ok: false, code: "invalid_id", error: "Invalid task" });
    }
    return ipcRenderer.invoke("tasks:start", id);
  },
  route: (taskId, departmentId, reason) => {
    var id = typeof taskId === "string" ? taskId : "";
    if (!id) return Promise.resolve({ ok: false, error: "invalid_id" });
    var target = typeof departmentId === "string" && departmentId ? departmentId : null;
    var why = typeof reason === "string" && reason ? reason.slice(0, 300) : null;
    return ipcRenderer.invoke("tasks:route", id, target, "user", why);
  },
});

// Contract AA, revised for conversation management: History reads
// `session:list` and the renderer's own `archivedSessions` preference, opens a
// row through the menu's `session:<id>` action, and edits rows through the
// channels main already owns (`session:rename`, `session:delete`, the trash's
// `session:trash:restore`). Archiving is a preference write, not a session
// write: the same `archivedSessions` key the Archive surface reads.
var HISTORY_ID = /^[A-Za-z0-9_-]+$/;
var historyArchivedWrites = Promise.resolve();

function historyIds(value) {
  return Array.isArray(value) ? value.filter(function (id) {
    return typeof id === "string" && HISTORY_ID.test(id);
  }) : [];
}

function historyWriteArchived(sessionId, archived) {
  historyArchivedWrites = historyArchivedWrites.catch(function () {}).then(function () {
    return ipcRenderer.invoke("prefs:get", "archivedSessions").then(function (current) {
      var list = historyIds(current);
      var has = list.indexOf(sessionId) !== -1;
      var want = archived === true;
      if (want === has) return list;
      var next = want ? list.concat([sessionId]) : list.filter(function (id) {
        return id !== sessionId;
      });
      return ipcRenderer.invoke("prefs:set", "archivedSessions", next).then(function () {
        return next;
      });
    });
  });
  return historyArchivedWrites;
}

contextBridge.exposeInMainWorld("historyPanelAPI", {
  load: () => Promise.all([
    ipcRenderer.invoke("session:list"),
    ipcRenderer.invoke("prefs:get", "archivedSessions"),
  ]).then(function (result) {
    return {
      sessions: Array.isArray(result[0]) ? result[0] : [],
      archived: historyIds(result[1]),
    };
  }).catch(function () {
    return { sessions: [], archived: [] };
  }),
  rename: (sessionId, title) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    var name = typeof title === "string" ? title.trim() : "";
    if (!HISTORY_ID.test(id) || !name) return Promise.resolve(false);
    return ipcRenderer.invoke("session:rename", { sessionId: id, title: name.slice(0, 400) })
      .then(function (ok) { return ok === true; })
      .catch(function () { return false; });
  },
  setArchived: (sessionId, archived) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    if (!HISTORY_ID.test(id)) return Promise.reject(new Error("invalid session"));
    return historyWriteArchived(id, archived === true);
  },
  delete: (sessionId, title) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    if (!HISTORY_ID.test(id)) {
      return Promise.resolve({ success: false, code: "not_found", error: "Invalid session" });
    }
    var payload = { sessionId: id };
    if (typeof title === "string" && title.trim()) payload.title = title.trim().slice(0, 400);
    return ipcRenderer.invoke("session:delete", payload);
  },
  restore: (entryId) => {
    var entry = typeof entryId === "string" ? entryId.trim() : "";
    if (!entry) return Promise.resolve({ ok: false, code: "not_found", error: "No item was given" });
    return ipcRenderer.invoke("session:trash:restore", entry);
  },
  openSession: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    // The same shape the RECENT chips and the Tasks panel accept; a malformed
    // id is simply not an offer.
    if (!HISTORY_ID.test(id)) return false;
    ipcRenderer.send("pet-menu-action", "session:" + id);
    return true;
  },
});

// Contract AA: the Memory page. It lists with the existing `memory:list` read
// and opens one file with `memory:read`; the text is displayed, never written.
// "Edit in AIPA" is a hand-off: it sends the menu's existing `open-aipa`
// action, so the main window's single write path owns every edit. This surface
// deliberately has no write method of any kind.
contextBridge.exposeInMainWorld("memoryPanelAPI", {
  load: (scope) => {
    var wanted = scope === "global" || scope === "project" ? scope : "all";
    return ipcRenderer.invoke("memory:list", { scope: wanted }).then(function (files) {
      return Array.isArray(files) ? files : [];
    }).catch(function () {
      return [];
    });
  },
  read: (filePath) => {
    var target = typeof filePath === "string" ? filePath : "";
    if (!target) return Promise.resolve({ ok: false, code: "not_found", message: "No file selected" });
    return ipcRenderer.invoke("memory:read", { filePath: target });
  },
  openInMain: () => {
    // The same action the second column circle sends; AIPA owns the editor.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
  // Standing intents are reminders, not files. This read-only host may show the
  // list; creation and deletion stay on the surface that owns the write bridge.
  intents: {
    list: () => ipcRenderer.invoke("intents:list").then(function (rows) {
      return Array.isArray(rows) ? rows : [];
    }).catch(function () {
      return [];
    }),
  },
});

// Contract AA, third page: Archive. `session:list` already carries every
// conversation (Codex + Claude) and the existing `archivedSessions`
// preference names the archived subset — the renderer's Archive view reads
// the same two sources. Both are reads; this surface has no method that can
// change the archived set. Opening a row is the same `session:<id>` action
// the History page sends, which main forwards to `menu:openSession`.
contextBridge.exposeInMainWorld("archivePanelAPI", {
  load: () => Promise.all([
    ipcRenderer.invoke("session:list"),
    ipcRenderer.invoke("prefs:get", "archivedSessions"),
  ]).then(function (result) {
    var rows = Array.isArray(result[0]) ? result[0] : [];
    var archived = Array.isArray(result[1]) ? result[1].filter(function (id) {
      return typeof id === "string" && id;
    }) : [];
    return { sessions: rows, archived: archived };
  }).catch(function () {
    return { sessions: [], archived: [] };
  }),
  openSession: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    // The same shape the History page, the RECENT chips and the Tasks panel
    // accept; a malformed id is simply not an offer.
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
    ipcRenderer.send("pet-menu-action", "session:" + id);
    return true;
  },
  openInMain: () => {
    // The same hand-off the History and Memory pages use.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract AA, fourth page: Notes. AIPA keeps notes in the `notes` preference
// and their categories in `noteCategories`; the renderer's Notes view reads
// exactly these two keys. This surface reads them through the existing
// `prefs:get` and exposes no way to change either one. "Open AIPA" is the
// single hand-off, where the renderer's editor owns every write.
contextBridge.exposeInMainWorld("notesPanelAPI", {
  load: () => Promise.all([
    ipcRenderer.invoke("prefs:get", "notes"),
    ipcRenderer.invoke("prefs:get", "noteCategories"),
  ]).then(function (result) {
    return {
      notes: Array.isArray(result[0]) ? result[0] : [],
      categories: Array.isArray(result[1]) ? result[1] : [],
    };
  }).catch(function () {
    return { notes: [], categories: [] };
  }),
  openInMain: () => {
    // The same action the second column circle sends; AIPA owns the editor.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract AB: the Run Activity page. Two existing reads and nothing else:
// `automation:list` carries each job's live `running` flag and trigger, and
// `automation:runActivity` carries every remembered run newest-first. The
// panel's push is a bare signal (`pet-menu-runs-updated`, retargeted from the
// existing `automation:changed` broadcast) that makes it re-read these same
// two channels; no payload shape travels with it. This surface has no
// runNow, setEnabled, approval or save method by construction — repeating a
// run is AIPA's job, and the footer is the only hand-off.
contextBridge.exposeInMainWorld("runPanelAPI", {
  loadJobs: () => ipcRenderer.invoke("automation:list").then(function (listed) {
    // `{ok:false,error}` (or no job array) is a failed read, not an empty
    // store; null keeps the panel's read-failure state reachable.
    if (!listed || listed.ok === false || !Array.isArray(listed.jobs)) return null;
    return { jobs: listed.jobs, limits: listed.limits ? listed.limits : null };
  }).catch(function () {
    return null;
  }),
  loadRunActivity: () => ipcRenderer.invoke("automation:runActivity"),
  onUpdate: (cb) => subscribe("pet-menu-runs-updated", cb),
  openInMain: () => {
    // The same hand-off the other pages use; AIPA owns the scheduler controls.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract AC: the Skills page. Two existing reads and nothing else:
// `skills:list` paints the same rows AIPA's Skills page shows, and
// `skills:read` returns one SKILL.md. This surface deliberately exposes only
// the body, never the edit token the app's editor needs, and has no method
// that can create, change, move or remove a skill. "Manage in AIPA" is the
// single hand-off, where the main window owns every edit.
var SKILL_LOADOUT_MAX_ID = 256;
var SKILL_POOL_ID_MAX = 200;
var SKILL_ITEM_MAX = 200;
var SKILL_ENGINES = ["codex", "claude", "gemini", "qwen", "deepseek"];
function skillToolId(value, max) {
  if (typeof value !== "string") return "";
  var id = value.trim();
  if (!id || id.length > max) return "";
  if (/[\u0000-\u001F\u007F]/.test(id)) return "";
  return id;
}
function skillIdList(value, max, clean) {
  var out = [];
  if (!Array.isArray(value)) return out;
  for (var i = 0; i < value.length && out.length < SKILL_ITEM_MAX; i++) {
    var id = clean(value[i], max);
    if (id && out.indexOf(id) === -1) out.push(id);
  }
  return out;
}
function skillSkillId(value, max) {
  if (typeof value !== "string") return "";
  var id = value.trim().slice(0, max);
  return id.length > 0 && id.length <= SKILL_LOADOUT_MAX_ID ? id : "";
}
function skillLoadoutPayload(raw) {
  var source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  var skills = skillIdList(source.skills, SKILL_LOADOUT_MAX_ID, skillSkillId);
  var workflows = skillIdList(source.workflows, SKILL_POOL_ID_MAX, skillToolId);
  var experts = skillIdList(source.experts, SKILL_POOL_ID_MAX, skillToolId);
  var keyId = source.keyId === null ? null : skillToolId(source.keyId, SKILL_POOL_ID_MAX) || null;
  var mcpServerIds = skillIdList(source.mcpServerIds, SKILL_POOL_ID_MAX, skillToolId);
  return {
    // The engine slot is carried through like the rest of the equipment; main
    // still validates it against the registry.
    engine: source.engine === null ? null
      : (typeof source.engine === "string" && SKILL_ENGINES.indexOf(source.engine) !== -1
        ? source.engine : "codex"),
    model: typeof source.model === "string" && source.model.trim()
      ? source.model.trim().slice(0, 200)
      : null,
    skills: skills,
    workflows: workflows,
    experts: experts,
    keyId: keyId,
    mcpServerIds: mcpServerIds,
  };
}

// The active pet theme's standing figure, read from the same read-only
// settings:list-themes list the Settings window uses. Only a bounded view
// crosses the bridge: a relative asset path for builtin themes (same file://
// origin as this page, so img-src 'self' accepts it), the absolute file URL as
// a fallback for user themes, and the theme's framing geometry. Any failure
// answers null and the panel keeps its 2D fallback.
var PET_FIGURE_ID_RE = /^[A-Za-z0-9._-]+$/;
function petFigureFileUrl(value) {
  if (typeof value !== "string" || !value || value.length > 2000) return "";
  try {
    var url = new URL(value);
    return url.protocol === "file:" ? url.href : "";
  } catch (err) {
    return "";
  }
}
function petFigureRelativeSrc(id, fileUrl) {
  if (typeof id !== "string" || !PET_FIGURE_ID_RE.test(id) || id === "." || id === "..") return "";
  var url;
  try { url = new URL(fileUrl); } catch (err) { return ""; }
  if (url.protocol !== "file:") return "";
  var parts = url.pathname.split("/");
  var n = parts.length;
  if (n < 4) return "";
  if (parts[n - 4] !== "themes" || parts[n - 3] !== id || parts[n - 2] !== "assets") return "";
  var file = parts[n - 1];
  if (!file || file === "." || file === ".." || /%2f|%5c/i.test(file)) return "";
  return "../themes/" + encodeURIComponent(id) + "/assets/" + file;
}
function petFigureAnswer(rows) {
  var list = Array.isArray(rows) ? rows : [];
  var active = null;
  for (var i = 0; i < list.length; i += 1) {
    var row = list[i];
    if (row && typeof row === "object" && row.active === true) { active = row; break; }
  }
  if (!active) return null;
  var id = typeof active.id === "string" ? active.id.trim().slice(0, 120) : "";
  if (!PET_FIGURE_ID_RE.test(id) || id === "." || id === "..") return null;
  var name = typeof active.name === "string" && active.name.trim()
    ? active.name.trim().slice(0, 80)
    : "";
  var fallback = petFigureFileUrl(active.previewFileUrl);
  var src = active.builtin === true ? petFigureRelativeSrc(id, fallback) : "";
  if (!src) src = fallback;
  if (!src) return null;
  var ratio = Number(active.previewContentRatio);
  var offset = active.previewContentOffsetPct && typeof active.previewContentOffsetPct === "object"
    ? { x: Number(active.previewContentOffsetPct.x), y: Number(active.previewContentOffsetPct.y) }
    : null;
  if (offset && (!Number.isFinite(offset.x) || !Number.isFinite(offset.y))) offset = null;
  return {
    id: id,
    name: name,
    src: src,
    fallbackSrc: fallback,
    contentRatio: Number.isFinite(ratio) && ratio > 0 ? ratio : null,
    contentOffsetPct: offset,
  };
}

contextBridge.exposeInMainWorld("skillsPanelAPI", {
  list: () => ipcRenderer.invoke("skills:list").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () {
    return [];
  }),
  getPetFigure: () => ipcRenderer.invoke("settings:list-themes")
    .then(petFigureAnswer)
    .catch(function () { return null; }),
  loadLoadout: () => ipcRenderer.invoke("skills:loadout:load").then(function (result) {
    if (!result || result.ok !== true || !result.loadout) {
      return {
        ok: false, loadout: null, models: [], engine: "codex", engineWritable: false,
        keys: [], keyActiveId: "", mcpServers: [], mcpEngine: "", mcpReadsMcp: false,
      };
    }
    return result;
  }).catch(function () {
    return {
      ok: false, loadout: null, models: [], engine: "codex", engineWritable: false,
      keys: [], keyActiveId: "", mcpServers: [], mcpEngine: "", mcpReadsMcp: false,
    };
  }),
  saveLoadout: (loadout) => ipcRenderer.invoke("skills:loadout:save", skillLoadoutPayload(loadout))
    .then(function (result) {
      if (!result || typeof result !== "object") return { ok: false, code: "bad_answer" };
      return result;
    }).catch(function () {
      return { ok: false, code: "write_failed" };
    }),
  // Per-key quota lookup, the same narrow bridge the standalone surface has:
  // only `{ id }` travels, main resolves the stored key and never returns it.
  checkKeyQuota: (args) => {
    var record = args && typeof args === "object" ? args : {};
    var id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || id.length > SKILL_POOL_ID_MAX || /[\u0000-\u001F\u007F]/.test(id)) {
      return Promise.resolve({ ok: false, code: "invalid_key" });
    }
    return ipcRenderer.invoke("skills:keyQuota", { id: id }).then(function (result) {
      if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
        return { ok: false, code: "provider_error", reason: "unknown-error" };
      }
      return result;
    }).catch(function () {
      return { ok: false, code: "provider_error", reason: "unknown-error" };
    });
  },
  read: (dirPath) => {
    var target = typeof dirPath === "string" ? dirPath : "";
    if (!target) return Promise.resolve({ ok: false, error: "no_path" });
    return ipcRenderer.invoke("skills:read", target).then(function (result) {
      if (!result || typeof result.content !== "string") {
        return {
          ok: false,
          error: typeof result?.error === "string" ? result.error : "read_failed",
        };
      }
      return { ok: true, content: result.content };
    }).catch(function () {
      return { ok: false, error: "read_failed" };
    });
  },
  openInMain: () => {
    // The same hand-off the other pages use; AIPA owns the skill editor.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract AD: the Workflows page. Its only data source is the existing
// `prefs:get('workflows')` read — the same key the renderer's workflow list
// reads. This surface deliberately has no preference write, config write,
// editor or run method: it can paint the list and one workflow's steps, and
// its single hand-off focuses the main window, where every edit and every run
// lives.
contextBridge.exposeInMainWorld("workflowsPanelAPI", {
  list: () => ipcRenderer.invoke("prefs:get", "workflows").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () {
    return [];
  }),
  openInMain: () => {
    // The same hand-off the other pages use; AIPA owns the workflow editor.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract AD/AC: the chat panel's narrow bridge. This is deliberately NOT a
// second chat surface: `send` and `abort` reach the same main-process bridge
// the renderer's `cli:sendMessage` / `cli:abort` reach, and `onEvent` only
// carries the handful of events the panel draws (text, turn boundaries,
// one-line tools, errors/results, permission/question/plan requests, their
// server-side resolution notices, process exit). The `respond*` methods
// (respondPermission, respondPermissionAlways, respondElicitation,
// respondPlanApproval) are the ONLY answer path and each invokes main's own
// handler with a narrowed argument shape; there is no generic `cli:*` invoke
// here and no other channel can cross this surface. `openInMain` remains the hand-off for
// everything the panel does not do (diffs, tool cards, terminal, settings).
function petChatString(value, max) {
  if (typeof value !== "string") return "";
  var text = value.trim();
  return text.length > max ? text.slice(0, max) : text;
}

// A question answer is the renderer's `{ action, content? }` shape. Keep it to
// the same three actions and the same content map, bounded, so a malformed
// panel call cannot become an arbitrary object on the bridge.
function petChatElicitationResult(result) {
  var record = result && typeof result === "object" ? result : {};
  var action = record.action === "decline" || record.action === "cancel" ? record.action : "accept";
  var out = { action: action };
  if (action !== "accept") return out;
  var content = record.content && typeof record.content === "object" && !Array.isArray(record.content)
    ? record.content
    : {};
  var clean = {};
  var keys = Object.keys(content).slice(0, 20);
  for (var i = 0; i < keys.length; i++) {
    var key = petChatString(keys[i], 200);
    if (!key) continue;
    var value = content[keys[i]];
    if (typeof value === "string") {
      clean[key] = value.slice(0, 4000);
    } else if (typeof value === "number" || typeof value === "boolean") {
      clean[key] = value;
    } else if (Array.isArray(value)) {
      var list = [];
      for (var j = 0; j < value.length && list.length < 20; j++) {
        var item = value[j];
        if (typeof item === "string") list.push(item.slice(0, 2000));
        else if (typeof item === "number" || typeof item === "boolean") list.push(item);
      }
      clean[key] = list;
    }
  }
  out.content = clean;
  return out;
}

// The permission card's tool identity, reduced to plain bounded values before
// it reaches main's rule writer. Nested objects/arrays are kept one level deep
// and bounded so a malformed payload cannot become an arbitrary object.
function petChatToolInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  var out = {};
  var keys = Object.keys(input).slice(0, 30);
  for (var i = 0; i < keys.length; i++) {
    var key = petChatString(keys[i], 80);
    if (!key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    var value = input[keys[i]];
    if (typeof value === "string") out[key] = value.slice(0, 4000);
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    else if (Array.isArray(value)) {
      var list = [];
      for (var j = 0; j < value.length && list.length < 30; j++) {
        var item = value[j];
        if (typeof item === "string") list.push(item.slice(0, 1000));
        else if (typeof item === "number" || typeof item === "boolean") list.push(item);
      }
      out[key] = list;
    } else if (value && typeof value === "object") {
      var nested = {};
      var nkeys = Object.keys(value).slice(0, 20);
      for (var k = 0; k < nkeys.length; k++) {
        var nk = petChatString(nkeys[k], 80);
        if (!nk || nk === "__proto__" || nk === "constructor" || nk === "prototype") continue;
        var nv = value[nkeys[k]];
        if (typeof nv === "string") nested[nk] = nv.slice(0, 1000);
        else if (typeof nv === "number" || typeof nv === "boolean") nested[nk] = nv;
      }
      out[key] = nested;
    }
  }
  return out;
}

contextBridge.exposeInMainWorld("petChatAPI", {
  // The active conversation's history, or one named conversation when a reveal
  // directive asks to load a session in place, through the same session reader
  // the renderer's own conversation load uses. Returns `{ ok, sessionId, messages,
  // engine, pending }`; `engine.available` being false disables the composer
  // with `engine.reason`. `pending` is main's replay of the answer request it
  // is still holding (or null): `{ kind, stale, receivedAt, payload }`. It is
  // passed through untouched — the panel decides how to draw it, and an answer
  // still goes through the narrow `respond*` methods below.
  load: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (id && !/^[A-Za-z0-9_-]{1,300}$/.test(id)) {
      return Promise.resolve({
        ok: false,
        reason: "invalid_session",
        sessionId: null,
        messages: [],
        engine: { available: true, kind: "codex" },
        pending: null,
      });
    }
    return ipcRenderer.invoke("pet-chat:history", id ? { sessionId: id } : undefined);
  },
  send: (prompt, options) => {
    const payload = { prompt: typeof prompt === "string" ? prompt : "" };
    if (options && options.newConversation === true) payload.newConversation = true;
    // A task dispatch roots a fresh conversation in the task folder. Main still
    // runs `safePath` against the allowed roots before the engine sees this.
    if (options && typeof options.cwd === "string" && options.cwd) {
      payload.cwd = options.cwd.slice(0, 1024);
    }
    if (options && typeof options.taskId === "string" && options.taskId.trim()) {
      payload.taskId = petChatString(options.taskId, 128);
    }
    return ipcRenderer.invoke("pet-chat:send", payload);
  },
  abort: () => ipcRenderer.invoke("pet-chat:abort"),
  onEvent: (cb) => subscribe("pet-chat:event", cb),
  // The answer channels, and only these. Each carries the same
  // argument object the renderer's own preload would send to the same handler.
  respondPermission: (args) => {
    const record = args && typeof args === "object" ? args : {};
    const sessionId = petChatString(record.sessionId, 300);
    const requestId = petChatString(record.requestId, 300);
    if (!sessionId || !requestId) return Promise.resolve(false);
    return ipcRenderer.invoke("cli:respondPermission", {
      sessionId: sessionId,
      requestId: requestId,
      allowed: record.allowed === true,
    });
  },
  // "Always allow/deny": the same handler answers the request with the
  // engine's standing decision and writes the rule in main. Only the bounded
  // tool identity crosses the bridge; main re-validates every piece.
  respondPermissionAlways: (args) => {
    const record = args && typeof args === "object" ? args : {};
    const sessionId = petChatString(record.sessionId, 300);
    const requestId = petChatString(record.requestId, 300);
    if (!sessionId || !requestId) return Promise.resolve(false);
    return ipcRenderer.invoke("cli:respondPermission", {
      sessionId: sessionId,
      requestId: requestId,
      allowed: record.allowed === true,
      always: true,
      toolName: petChatString(record.toolName, 120),
      toolInput: petChatToolInput(record.toolInput),
    });
  },
  respondElicitation: (args) => {
    const record = args && typeof args === "object" ? args : {};
    const sessionId = petChatString(record.sessionId, 300);
    const requestId = petChatString(record.requestId, 300);
    if (!sessionId || !requestId) return Promise.resolve(false);
    return ipcRenderer.invoke("cli:respondElicitation", {
      sessionId: sessionId,
      requestId: requestId,
      result: petChatElicitationResult(record.result),
    });
  },
  respondPlanApproval: (args) => {
    const record = args && typeof args === "object" ? args : {};
    const sessionId = petChatString(record.sessionId, 300);
    const requestId = petChatString(record.requestId, 300);
    if (!sessionId || !requestId) return Promise.resolve(false);
    const payload = {
      sessionId: sessionId,
      requestId: requestId,
      approved: record.approved === true,
    };
    // Feedback is optional on the renderer's own call; forward it only when it
    // is a non-empty string, capped like every other cross-bridge text.
    if (typeof record.feedback === "string" && record.feedback.trim()) {
      payload.feedback = record.feedback.trim().slice(0, 2000);
    }
    return ipcRenderer.invoke("cli:respondPlanApproval", payload);
  },
  openInMain: () => {
    // The same hand-off every page uses: close the menu, focus AIPA.
    ipcRenderer.send("pet-menu-action", "open-aipa");
    return true;
  },
});

// Contract: a whole nav plugin opens as its own window. The menu only needs to
// know the bridge exists (it gates the Work Calendar row on it) and to send one
// plugin id; main resolves the manifest and hosts the page. No capability is
// exposed here — the plugin's own window has the gated bridge.
contextBridge.exposeInMainWorld("pluginSurfaceAPI", {
  openPlugin: (pluginId) => {
    if (typeof pluginId !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(pluginId)) return false;
    ipcRenderer.send("pet-menu-open-surface", "plugin:" + pluginId);
    return true;
  },
});

// The Settings panel only needs a summary — enough to confirm "which engine,
// which model, which folder, is a key configured, which version". The key
// itself never crosses this bridge; the main process answers with a boolean.
//
// Settings now opens as its own surface, so its write bridge lives in
// preload-pet-surface.js. The menu keeps the read-only summary it always had;
// the pages/workflows/run-activity harnesses hold that line.
contextBridge.exposeInMainWorld("settingsPanelAPI", {
  load: () => ipcRenderer.invoke("pet-settings:summary").then(function (summary) {
    return summary && typeof summary === "object" ? summary : {};
  }).catch(function () {
    return {};
  }),
});
