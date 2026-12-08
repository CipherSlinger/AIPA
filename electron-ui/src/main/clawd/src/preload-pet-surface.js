/**
 * preload-pet-surface.js — the bridge for a standalone pet surface window.
 *
 * Contract AH: each surface is its own window, but the panel modules are the
 * same ones the menu hosted. This preload therefore exposes exactly the same
 * panel bridges those modules already read from `window.*`, with the two
 * hosting differences the menu preload also had:
 *
 *   - a height report goes to the surface window's geometry
 *     (`pet-surface-height`), not to a panel slot;
 *   - "close the surface" goes to `pet-surface-close`, so the panel's own
 *     close really closes the window.
 *
 * Hand-offs that still have a destination (open a conversation, the Settings
 * footer's pet-settings window) travel over `pet-surface-action` as one action
 * id, which main routes through the same factory table the menu uses. There is
 * deliberately no `openInMain`: the React window is retired. No panel gets a
 * broader bridge than it has today: every `load`, `save`, `action`, `copy` and
 * `respond*` channel keeps its existing shape and narrow validation.
 *
 * The page itself uses `petSurfaceAPI` for the show payload, the ready
 * handshake, height reports and close. That is page infrastructure, not a
 * panel bridge, and is the only addition.
 */
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// Page infrastructure. One show payload in, one ready + height + close out.
contextBridge.exposeInMainWorld("petSurfaceAPI", {
  onShow: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("pet-surface-show", handler);
    return () => ipcRenderer.removeListener("pet-surface-show", handler);
  },
  // A re-open of an already-mounted surface. The directive is applied in place
  // by the panel (`applyDirective`), so the window and its listeners survive.
  onDirective: (cb) => {
    if (typeof cb !== "function") return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on("pet-surface-reveal", handler);
    return () => ipcRenderer.removeListener("pet-surface-reveal", handler);
  },
  ready: () => ipcRenderer.send("pet-surface-ready"),
  reportHeight: (height) => ipcRenderer.send("pet-surface-height", Number(height) || 0),
  close: () => ipcRenderer.send("pet-surface-close"),
  action: (actionId) => {
    if (typeof actionId !== "string" || !actionId) return;
    ipcRenderer.send("pet-surface-action", actionId);
  },
  // Ask main for another surface without closing this one. The Plugin Center
  // uses it for its Open rows. Main validates the id against its own surface
  // registry and the nav-plugin scan, so this is a request, not a route.
  openSurface: (id, directive) => {
    if (typeof id !== "string" || !id || id.length > 140) return false;
    ipcRenderer.send("pet-surface-open-surface", {
      id: id,
      directive: directive && typeof directive === "object" ? directive : null,
    });
    return true;
  },
});

// ── Plugin Center ───────────────────────────────────────────────────────────
// The centre lists nav plugins and opens one. It never receives a path: the
// rows are copied field by field out of `plugin:nav:list`, and the two open
// methods only ever send a validated id to the main-process surface router.
var PLUGIN_CENTER_ID = /^[A-Za-z0-9._-]{1,120}$/;

function pluginCenterText(value, max) {
  if (typeof value !== "string") return "";
  var text = value.trim();
  return text.length > max ? text.slice(0, max) : text;
}

// Categories the centre groups by. Anything else becomes a tool, the same
// fallback main uses, so the panel never hosts a group it has no label for.
var PLUGIN_CATEGORIES = ["data", "widget", "theme", "tool", "page"];

function pluginCenterCategory(value) {
  return PLUGIN_CATEGORIES.indexOf(value) >= 0 ? value : "tool";
}

/**
 * Copy a locale map (`{ en, zh, zh-CN, zh_TW, ja, ko }`) field by field:
 * bounded keys and bounded strings, unknown keys dropped. A missing map is
 * `{}`, never `undefined`, so the panel can index it unconditionally.
 */
function pluginCenterLocaleMap(raw, max) {
  var out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (var key in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    if (!/^[A-Za-z_-]{2,10}$/.test(key)) continue;
    var text = pluginCenterText(raw[key], max);
    if (text) out[key] = text;
  }
  return out;
}

function pluginCenterRow(raw) {
  if (!raw || typeof raw !== "object") return null;
  var manifest = raw.manifest && typeof raw.manifest === "object" ? raw.manifest : {};
  var id = pluginCenterText(manifest.id, 120);
  if (!id || !PLUGIN_CENTER_ID.test(id)) return null;
  var title = pluginCenterText(raw.title, 200);
  var description = pluginCenterText(raw.description, 600);
  var author = manifest.author && typeof manifest.author === "object" ? manifest.author : {};
  var bugs = manifest.bugs && typeof manifest.bugs === "object" ? manifest.bugs : {};
  return {
    id: id,
    name: pluginCenterText(manifest.name, 200) || id,
    nameEn: pluginCenterText(manifest.nameEn, 200),
    description: description || pluginCenterText(manifest.description, 600),
    descriptionEn: pluginCenterText(manifest.descriptionEn, 600),
    // v2 fields. `title` / `description` are already resolved for the current
    // UI language by main; `titleAll` / `descriptionAll` let the panel switch
    // language live without asking main again.
    title: title || pluginCenterText(manifest.name, 200) || id,
    titleAll: pluginCenterLocaleMap(raw.titleAll, 200),
    descriptionAll: pluginCenterLocaleMap(raw.descriptionAll, 600),
    lang: pluginCenterText(raw.lang, 10),
    category: pluginCenterCategory(raw.category || manifest.category),
    icon: pluginCenterText(manifest.icon, 200),
    author: {
      name: pluginCenterText(author.name, 200),
      email: pluginCenterText(author.email, 200),
      url: pluginCenterText(author.url, 500),
    },
    homepage: pluginCenterText(manifest.homepage, 500),
    bugs: {
      email: pluginCenterText(bugs.email, 200),
      url: pluginCenterText(bugs.url, 500),
    },
    version: pluginCenterText(manifest.version, 40),
    source: raw.source === "workspace" ? "workspace" : "global",
    valid: raw.valid !== false,
    error: pluginCenterText(raw.error, 300),
  };
}

/** The five groups the centre paints, in display order. */
var PLUGIN_CATEGORY_ORDER = ["data", "widget", "theme", "tool", "page"];

/** Fill `rows` into their groups. Empty groups are listed with `count: 0`. */
function pluginCenterGroups(rows) {
  var counts = { data: 0, widget: 0, theme: 0, tool: 0, page: 0 };
  for (var i = 0; i < rows.length; i++) counts[rows[i].category] += 1;
  return PLUGIN_CATEGORY_ORDER.map(function (category) {
    return {
      category: category,
      count: counts[category],
      rows: rows.filter(function (row) { return row.category === category; }),
    };
  });
}

/**
 * Shape a list/reload answer for the panel. `groups` is derived here so the
 * panel paints the same grouping main would describe, and `categories` mirrors
 * the count map main exposes on `plugin:nav:categories`.
 */
function pluginCenterAnswer(raw) {
  if (!Array.isArray(raw)) return { ok: false, rows: [], groups: [], categories: {} };
  var rows = [];
  for (var i = 0; i < raw.length && rows.length < 200; i++) {
    var row = pluginCenterRow(raw[i]);
    if (row) rows.push(row);
  }
  var groups = pluginCenterGroups(rows);
  var categories = {};
  for (var g = 0; g < groups.length; g++) categories[groups[g].category] = groups[g].count;
  categories.total = rows.length;
  return { ok: true, rows: rows, groups: groups, categories: categories };
}

// The id a new tool may choose. Stricter than PLUGIN_CENTER_ID because this
// one becomes a folder name: lowercase kebab, starting with a letter. Main
// validates it again (plugin-scaffold.ts) and refuses an existing folder.
var PLUGIN_CREATE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function pluginCreateAnswer(raw) {
  if (!raw || typeof raw !== "object") return { ok: false, code: "failed", plugins: [] };
  var rows = pluginCenterAnswer(raw.plugins);
  return {
    ok: raw.ok === true,
    code: typeof raw.code === "string" ? raw.code : undefined,
    id: typeof raw.id === "string" && PLUGIN_CENTER_ID.test(raw.id) ? raw.id : "",
    plugins: rows.rows,
    groups: rows.groups,
    categories: rows.categories,
  };
}

contextBridge.exposeInMainWorld("pluginsCenterAPI", {
  list: () => ipcRenderer.invoke("plugin:nav:list")
    .then(pluginCenterAnswer)
    .catch(function () { return { ok: false, rows: [] }; }),
  reload: () => ipcRenderer.invoke("plugin:nav:reload")
    .then(pluginCenterAnswer)
    .catch(function () { return { ok: false, rows: [] }; }),
  // The rescan push. Main broadcasts this to every pet surface; the panel
  // re-reads the same list instead of trusting a second payload shape.
  onUpdate: (cb) => subscribe("pet-plugin-nav-updated", cb),
  openPlugin: (pluginId) => {
    var id = typeof pluginId === "string" ? pluginId : "";
    if (!PLUGIN_CENTER_ID.test(id)) return false;
    ipcRenderer.send("pet-surface-open-surface", "plugin:" + id);
    return true;
  },
  // Notes is no longer listed here (it lives in Library), but the route stays
  // so a page that still means the notes surface can open it.
  openBuiltin: (surfaceId) => {
    if (surfaceId !== "notes") return false;
    ipcRenderer.send("pet-surface-open-surface", surfaceId);
    return true;
  },
  // Scaffold a new plugin folder. The panel validates the id for immediate
  // feedback; main is the authority (unique, not reserved, never overwrite).
  create: (id, name) => {
    var pluginId = typeof id === "string" ? id.trim() : "";
    if (!PLUGIN_CREATE_ID.test(pluginId) || pluginId.length > 40) {
      return Promise.resolve({ ok: false, code: "invalid_id", plugins: [] });
    }
    var label = typeof name === "string" ? name.trim().slice(0, 60) : "";
    return ipcRenderer.invoke("plugin:nav:create", { id: pluginId, name: label })
      .then(pluginCreateAnswer)
      .catch(function () { return { ok: false, code: "failed", plugins: [] }; });
  },
  // Reveal an existing plugin's folder in the OS file manager. The id is a
  // scanned plugin id; main looks it up in its own scan and opens that path.
  openFolder: (pluginId) => {
    var id = typeof pluginId === "string" ? pluginId : "";
    if (!PLUGIN_CENTER_ID.test(id)) return Promise.resolve(false);
    return ipcRenderer.invoke("plugin:nav:openFolder", { pluginId: id })
      .then(function (result) { return result === true; })
      .catch(function () { return false; });
  },
});

// ── Desktop widgets ─────────────────────────────────────────────────────────
// The Plugin Center's pin/drag path. Main is the source of truth: this bridge
// only names a plugin and, for a drag, an integer screen point. The answer is
// validated again before it reaches the panel, so a malformed main answer
// cannot paint an unbounded state.
function widgetPluginId(value) {
  return typeof value === "string" && PLUGIN_CENTER_ID.test(value) ? value : "";
}

function widgetState(raw) {
  if (!raw || typeof raw !== "object") return null;
  var pluginId = widgetPluginId(raw.pluginId);
  if (!pluginId) return null;
  function num(value, min, max, fallback) {
    if (typeof value !== "number" || !isFinite(value)) return fallback;
    return Math.max(min, Math.min(max, Math.round(value)));
  }
  var opacity = typeof raw.opacity === "number" && isFinite(raw.opacity)
    ? Math.max(0.3, Math.min(1, raw.opacity))
    : 1;
  return {
    pluginId: pluginId,
    x: num(raw.x, -100000, 100000, 0),
    y: num(raw.y, -100000, 100000, 0),
    width: num(raw.width, 220, 1600, 420),
    height: num(raw.height, 180, 1400, 520),
    opacity: opacity,
    focusOnHover: raw.focusOnHover !== false,
    locked: raw.locked === true,
  };
}

contextBridge.exposeInMainWorld("widgetsAPI", {
  list: () => ipcRenderer.invoke("widgets:list").then(function (rows) {
    if (!Array.isArray(rows)) return [];
    var out = [];
    for (var i = 0; i < rows.length && out.length < 100; i++) {
      var state = widgetState(rows[i]);
      if (state) out.push(state);
    }
    return out;
  }).catch(function () { return []; }),
  create: (pluginId, point) => {
    var id = widgetPluginId(pluginId);
    if (!id) return Promise.resolve({ ok: false, code: "invalid_plugin" });
    var payload = { pluginId: id };
    if (point && typeof point === "object" &&
      typeof point.x === "number" && isFinite(point.x) &&
      typeof point.y === "number" && isFinite(point.y)) {
      payload.x = Math.round(point.x);
      payload.y = Math.round(point.y);
    }
    return ipcRenderer.invoke("widgets:create", payload);
  },
  update: (pluginId, patch) => {
    var id = widgetPluginId(pluginId);
    if (!id) return Promise.resolve({ ok: false, code: "invalid_plugin" });
    var source = patch && typeof patch === "object" ? patch : {};
    var clean = {};
    if (typeof source.opacity === "number" && isFinite(source.opacity)) {
      clean.opacity = Math.max(0.3, Math.min(1, source.opacity));
    }
    if (typeof source.focusOnHover === "boolean") clean.focusOnHover = source.focusOnHover;
    if (typeof source.locked === "boolean") clean.locked = source.locked;
    if (!Object.keys(clean).length) return Promise.resolve({ ok: false, code: "invalid_patch" });
    return ipcRenderer.invoke("widgets:update", { pluginId: id, patch: clean });
  },
  remove: (pluginId) => {
    var id = widgetPluginId(pluginId);
    if (!id) return Promise.resolve({ ok: false, code: "invalid_plugin" });
    return ipcRenderer.invoke("widgets:remove", { pluginId: id });
  },
  restore: () => ipcRenderer.invoke("widgets:restore"),
});

// The brief module's own bridge. Its load/action/update channels are the same
// ones the standalone card and the hosted slot use; only the geometry and
// close channels are the surface's.
contextBridge.exposeInMainWorld("taskBriefAPI", {
  load: () => ipcRenderer.invoke("task-brief:load"),
  action: (action) => ipcRenderer.invoke("task-brief:action", action),
  onUpdate: (cb) => subscribe("task-brief:update", cb),
  close: () => ipcRenderer.send("pet-surface-close"),
  reportHeight: (height) => ipcRenderer.send("pet-surface-height", height),
});

// The notice log. `close(options)` is the marking close the module already
// means (the painted-rows rule), so it keeps `notice-center:close`; the page's
// host close follows it and closes the window.
contextBridge.exposeInMainWorld("noticeCenterAPI", {
  load: () => ipcRenderer.invoke("notice-center:load"),
  action: (action) => ipcRenderer.invoke("notice-center:action", action),
  copy: (id) => ipcRenderer.invoke("notice-center:copy", id),
  onUpdate: (cb) => subscribe("notice-center:update", cb),
  close: (options) => ipcRenderer.send("notice-center:close", options),
  reportHeight: (height) => ipcRenderer.send("pet-surface-height", height),
});

// The week review. Its window-path close is routed by main to whichever
// surface is hosting; the panel normally uses the page's host close instead.
contextBridge.exposeInMainWorld("weekReviewAPI", {
  load: (offset) => ipcRenderer.invoke("week-review:load", offset),
  action: (action) => ipcRenderer.invoke("week-review:action", action),
  copy: (text) => ipcRenderer.invoke("week-review:copy", text),
  close: () => ipcRenderer.send("week-review:close"),
  reportHeight: (height) => ipcRenderer.send("pet-surface-height", height),
});

// The capture bar. Its save/ready/focus channels are unchanged; `load` answers
// with the same labels/history/language the hosted slot received, and close
// returns to the host (which closes this surface).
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

// The Tasks panel. Same read-only shape as the hosted slot: `tasks:list` plus
// the usage ledger, the brief's three reversible row actions, the brief's
// open hand-offs, the menu's `session:<id>` action and `tasks:reveal`.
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
        return { tasks: list, usage: [], departments: departments };
      });
  }).catch(function () {
    return { tasks: [], usage: [], departments: [] };
  });
}

contextBridge.exposeInMainWorld("tasksPanelAPI", {
  load: () => loadTasksPanel(),
  onUpdate: (cb) => subscribe("pet-menu-tasks-updated", cb),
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
  openConversation: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
    ipcRenderer.send("pet-surface-action", "session:" + id);
    return true;
  },
  reveal: (taskId) => ipcRenderer.invoke("tasks:reveal", typeof taskId === "string" ? taskId : ""),
  // Reassign a task's department by hand. `null` clears it; the reason is the
  // user's assertion, so it overrides any organiser filing.
  route: (taskId, departmentId, reason) => {
    var id = typeof taskId === "string" ? taskId : "";
    if (!id) return Promise.resolve({ ok: false, error: "invalid_id" });
    var target = typeof departmentId === "string" && departmentId ? departmentId : null;
    var why = typeof reason === "string" && reason ? reason.slice(0, 300) : null;
    return ipcRenderer.invoke("tasks:route", id, target, "user", why);
  },
});

// History. The same `session:list` read and `session:<id>` hand-off as the
// hosted page, plus the three row edits the main process already owns:
// `session:rename`, `session:delete` (the trash move) and the one pair that
// puts a deleted row back. Archiving is not a session write at all — it is the
// renderer's own `archivedSessions` preference, so it travels through the same
// `prefs:get` / `prefs:set` pair the Archive surface reads. No new channel.
var HISTORY_ID = /^[A-Za-z0-9_-]+$/;
var archivedWrites = Promise.resolve();

function historyIds(value) {
  return Array.isArray(value) ? value.filter(function (id) {
    return typeof id === "string" && HISTORY_ID.test(id);
  }) : [];
}

function writeArchived(sessionId, archived) {
  // Serialize the read-modify-write so two quick toggles cannot both start from
  // the same list and drop one another's change.
  archivedWrites = archivedWrites.catch(function () {}).then(function () {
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
  return archivedWrites;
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
    return writeArchived(id, archived === true);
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
    var id = typeof entryId === "string" ? entryId.trim() : "";
    if (!id) return Promise.resolve({ ok: false, code: "not_found", error: "No item was given" });
    return ipcRenderer.invoke("session:trash:restore", id);
  },
  openSession: (sessionId) => {
    var id = typeof sessionId === "string" ? sessionId : "";
    if (!HISTORY_ID.test(id)) return false;
    ipcRenderer.send("pet-surface-action", "session:" + id);
    return true;
  },
});

// Memory. The panel reads with `memory:list` / `memory:read` and writes only
// through the three handlers the main process already owns: `memory:create`,
// `memory:write` and `memory:delete`. No new channel, no arbitrary path.
//
// Every argument is checked here before an invoke exists: bounded name, body
// and path sizes; the two-value scope enum; a four-value type enum; no NUL,
// CR or LF in a name (main interpolates it into a frontmatter line); and a
// path that is absolute, ends in `.md`, lives under a `.claude` segment and
// carries no `.`/`..` segment. `memory-manager`'s `resolveMemoryPath` and
// `createMemoryFile` remain the authority — this is the second gate, the one
// an injected page cannot skip. `rename` is not a channel: renaming is a
// `memory:write` of the same path with the frontmatter `name:` line changed,
// so the panel keeps the path and the CAS token visible while it does it.
var MEMORY_PANEL_MAX_PATH = 4096;
var MEMORY_PANEL_MAX_NAME = 80;
var MEMORY_PANEL_MAX_DESC = 500;
var MEMORY_PANEL_MAX_BODY = 256 * 1024;
var MEMORY_PANEL_TYPES = ["user", "feedback", "project", "reference"];
var MEMORY_PANEL_SHA = /^[a-f0-9]{64}$/;
var INTENTS_PANEL_MAX_TEXT = 300;
var INTENTS_PANEL_MAX_KEYWORDS = 8;
var INTENTS_PANEL_MAX_KEYWORD = 40;

function intentsPanelInvalid(code) {
  return Promise.resolve({ ok: false, code: code || "invalid_request" });
}

function memoryPanelInvalid(code) {
  return Promise.resolve({ ok: false, code: code || "invalid_request", message: "Invalid memory request" });
}

function memoryPanelUtf8Bytes(text) {
  // TextEncoder, not Buffer: this preload also runs in a sandboxed renderer
  // where the Node Buffer global is not guaranteed.
  if (typeof TextEncoder === "function") {
    try { return new TextEncoder().encode(text).length; } catch (err) { /* fall through */ }
  }
  return String(text).length;
}

// An absolute path under a `.claude` directory, ending in `.md`, with no
// traversal segment. Relative paths are refused outright: main would resolve
// them against whatever cwd it happens to hold.
function memoryPanelPath(value) {
  if (typeof value !== "string") return "";
  var target = value.trim();
  if (!target || target.length > MEMORY_PANEL_MAX_PATH) return "";
  if (/[\u0000\r\n]/.test(target)) return "";
  var absolute = target.charAt(0) === "/" ||
    /^[A-Za-z]:[\\/]/.test(target) ||
    target.slice(0, 2) === "\\\\";
  if (!absolute) return "";
  var parts = target.split(/[\\/]+/);
  var inClaude = false;
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === ".." || parts[i] === ".") return "";
    if (parts[i] === ".claude") inClaude = true;
  }
  if (!inClaude) return "";
  if (!/\.md$/i.test(parts[parts.length - 1] || "")) return "";
  return target;
}

function memoryPanelName(value) {
  if (typeof value !== "string") return "";
  var name = value.trim();
  if (!name || name.length > MEMORY_PANEL_MAX_NAME) return "";
  if (/[\u0000\r\n]/.test(name)) return "";
  return name;
}

function memoryPanelDescription(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  var text = value.trim();
  if (text.length > MEMORY_PANEL_MAX_DESC) return null;
  // Main writes `description: ${value}` verbatim; a newline would inject a
  // second frontmatter field. Refuse rather than strip.
  if (/[\u0000\r\n]/.test(text)) return null;
  return text;
}

function memoryPanelBody(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  return memoryPanelUtf8Bytes(value) > MEMORY_PANEL_MAX_BODY ? null : value;
}

function memoryPanelProjectHash(value) {
  if (typeof value !== "string") return "";
  var hash = value.trim();
  if (!hash || hash.length > 200) return "";
  if (hash === "." || hash === ".." || /[\\/:\u0000\r\n]/.test(hash)) return "";
  return hash;
}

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
    var target = memoryPanelPath(filePath);
    if (!target) return memoryPanelInvalid("outside_roots");
    return ipcRenderer.invoke("memory:read", { filePath: target });
  },
  create: (input) => {
    var raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    var scope = raw.scope === "project" ? "project" : (raw.scope === "global" || raw.scope === undefined ? "global" : "");
    if (!scope) return memoryPanelInvalid("invalid_scope");
    var name = memoryPanelName(raw.name);
    if (!name) return memoryPanelInvalid("invalid_name");
    var description = memoryPanelDescription(raw.description);
    if (description === null) return memoryPanelInvalid("invalid_description");
    var type = raw.type === undefined ? "reference" : raw.type;
    if (MEMORY_PANEL_TYPES.indexOf(type) === -1) return memoryPanelInvalid("invalid_type");
    var body = memoryPanelBody(raw.body);
    if (body === null) return memoryPanelInvalid("too_large");
    var payload = {
      name: name,
      description: description,
      type: type,
      body: body,
      scope: scope,
    };
    if (scope === "project") {
      var projectHash = memoryPanelProjectHash(raw.projectHash);
      // Main refuses a project create without a usable hash rather than
      // redirecting it to global; the same refusal happens here first.
      if (!projectHash) return memoryPanelInvalid("invalid_scope");
      payload.projectHash = projectHash;
    }
    return ipcRenderer.invoke("memory:create", payload).catch(function () {
      return { ok: false, code: "write_failed", message: "Could not create the memory file" };
    });
  },
  write: (filePath, content, expectedSha256) => {
    var target = memoryPanelPath(filePath);
    if (!target) return memoryPanelInvalid("outside_roots");
    if (typeof content !== "string") return memoryPanelInvalid("invalid_content");
    if (memoryPanelUtf8Bytes(content) > MEMORY_PANEL_MAX_BODY) return memoryPanelInvalid("too_large");
    var payload = { filePath: target, content: content };
    if (expectedSha256 !== undefined && expectedSha256 !== null && expectedSha256 !== "") {
      if (typeof expectedSha256 !== "string" || !MEMORY_PANEL_SHA.test(expectedSha256)) {
        return memoryPanelInvalid("invalid_sha");
      }
      payload.expectedSha256 = expectedSha256;
    }
    return ipcRenderer.invoke("memory:write", payload).catch(function () {
      return { ok: false, code: "write_failed", message: "Could not write the memory file" };
    });
  },
  remove: (filePath) => {
    var target = memoryPanelPath(filePath);
    if (!target) {
      return Promise.resolve({ success: false, code: "outside_roots", error: "Invalid memory file path" });
    }
    return ipcRenderer.invoke("memory:delete", { filePath: target }).catch(function () {
      return { success: false, error: "Could not delete the memory file" };
    });
  },
  // Event-conditioned reminders. They are not memory files and never travel
  // through `memory:write`; the four bounds below are the same ones main
  // enforces. Main stays the authority — this is the second gate an injected
  // page cannot skip.
  intents: {
    list: () => ipcRenderer.invoke("intents:list").then(function (rows) {
      return Array.isArray(rows) ? rows : [];
    }).catch(function () {
      return [];
    }),
    create: (input) => {
      var raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
      if (typeof raw.text !== "string") return intentsPanelInvalid("invalid_text");
      var text = raw.text.replace(/\s+/g, " ").trim();
      if (!text || text.length > INTENTS_PANEL_MAX_TEXT) return intentsPanelInvalid("invalid_text");
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
        return intentsPanelInvalid("invalid_text");
      }
      if (!Array.isArray(raw.keywords) || raw.keywords.length < 1 ||
          raw.keywords.length > INTENTS_PANEL_MAX_KEYWORDS) {
        return intentsPanelInvalid("invalid_keywords");
      }
      var keywords = [];
      for (var i = 0; i < raw.keywords.length; i++) {
        if (typeof raw.keywords[i] !== "string") return intentsPanelInvalid("invalid_keywords");
        var keyword = raw.keywords[i].replace(/\s+/g, " ").trim();
        if (!keyword || keyword.length > INTENTS_PANEL_MAX_KEYWORD) {
          return intentsPanelInvalid("invalid_keywords");
        }
        keywords.push(keyword);
      }
      var payload = { text: text, keywords: keywords };
      if (raw.expiresAt !== undefined && raw.expiresAt !== null) {
        if (typeof raw.expiresAt !== "number" || !isFinite(raw.expiresAt)) {
          return intentsPanelInvalid("invalid_expiry");
        }
        payload.expiresAt = raw.expiresAt;
      }
      if (raw.cooldownMs !== undefined && raw.cooldownMs !== null) {
        if (typeof raw.cooldownMs !== "number" || !isFinite(raw.cooldownMs) || raw.cooldownMs < 0) {
          return intentsPanelInvalid("invalid_cooldown");
        }
        payload.cooldownMs = raw.cooldownMs;
      }
      if (raw.maxFires !== undefined && raw.maxFires !== null) {
        if (typeof raw.maxFires !== "number" || !isFinite(raw.maxFires) || raw.maxFires < 1) {
          return intentsPanelInvalid("invalid_max_fires");
        }
        payload.maxFires = raw.maxFires;
      }
      return ipcRenderer.invoke("intents:create", payload).catch(function () {
        return { ok: false, code: "write_failed" };
      });
    },
    remove: (id) => {
      var target = typeof id === "string" ? id.trim() : "";
      if (!target || target.length > 120 || /[\u0000-\u001f\u007f]/.test(target)) {
        return Promise.resolve({ ok: false, code: "invalid_id" });
      }
      return ipcRenderer.invoke("intents:delete", { id: target }).catch(function () {
        return { ok: false, code: "write_failed" };
      });
    },
  },
});

// Archive. Same two reads and `session:<id>` hand-off.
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
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
    ipcRenderer.send("pet-surface-action", "session:" + id);
    return true;
  },
});

// Notes. The read is still the two preferences the renderer's Notes page
// reads; the write is the same pair, `prefs:set('notes')` and
// `prefs:set('noteCategories')`, never an arbitrary key.
//
// The complete document is copied and checked before either invoke: bounded
// arrays and strings, unique note/category ids, a known category for every
// non-empty `categoryId`, JSON-shaped values only, and prototype keys
// (`__proto__`, `constructor`, `prototype`) refused at any depth. The copy
// keeps unknown fields, so a note or category written by a newer build
// survives this editor's read-modify-write unchanged. Writes are serialized
// here as well as in the panel, so two windows can never interleave the two
// keys of one document.
var NOTES_PANEL_MAX_NOTES = 200;
var NOTES_PANEL_MAX_CATEGORIES = 50;
var NOTES_PANEL_MAX_ID = 200;
var NOTES_PANEL_MAX_TITLE = 2000;
var NOTES_PANEL_MAX_CONTENT = 20000;
var NOTES_PANEL_MAX_NAME = 200;
var NOTES_PANEL_MAX_COLOR = 100;
var NOTES_PANEL_MAX_EMOJI = 32;
var NOTES_PANEL_MAX_DEPTH = 8;
var NOTES_PANEL_BUDGET = 2000000;

function notesPanelInvalid() {
  return { ok: false, error: "invalid_document" };
}

function notesPanelDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

// Structured copy of JSON-shaped data with hard bounds. `undefined` object
// members are dropped the way JSON drops them (the Notes page clears a
// category by writing undefined); any other non-JSON value is refused rather
// than silently lost. Unknown keys survive this copy.
function notesPanelCopy(value, depth, budget) {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > NOTES_PANEL_MAX_DEPTH) return { ok: false };

  if (value === null) return { ok: true, value: null };
  var type = typeof value;
  if (type === "string") {
    if (value.length > NOTES_PANEL_MAX_CONTENT) return { ok: false };
    budget.remaining -= value.length;
    return budget.remaining < 0 ? { ok: false } : { ok: true, value: value };
  }
  if (type === "number") {
    return isFinite(value) ? { ok: true, value: value } : { ok: false };
  }
  if (type === "boolean") return { ok: true, value: value };
  if (type !== "object") return { ok: false };

  if (Array.isArray(value)) {
    if (value.length > 500) return { ok: false };
    var array = [];
    for (var i = 0; i < value.length; i++) {
      if (value[i] === undefined) return { ok: false };
      var item = notesPanelCopy(value[i], depth + 1, budget);
      if (!item.ok) return item;
      array.push(item.value);
    }
    return { ok: true, value: array };
  }

  var keys = Object.keys(value);
  if (keys.length > 100) return { ok: false };
  var copy = {};
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    if (key.length > NOTES_PANEL_MAX_ID || notesPanelDangerousKey(key)) return { ok: false };
    var member = value[key];
    if (member === undefined) continue;
    var copied = notesPanelCopy(member, depth + 1, budget);
    if (!copied.ok) return copied;
    copy[key] = copied.value;
  }
  return { ok: true, value: copy };
}

function notesPanelText(value, max) {
  return typeof value === "string" && value.length <= max;
}

function notesPanelId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= NOTES_PANEL_MAX_ID;
}

function notesPanelTime(value) {
  return typeof value === "number" && isFinite(value) && value >= 0;
}

// The whole document, copied once then checked. A refusal happens here, before
// either `prefs:set` invoke, so a malformed edit never reaches the store.
function notesPanelValidateDocument(document) {
  var copied = notesPanelCopy(document, 0, { remaining: NOTES_PANEL_BUDGET });
  if (!copied.ok) return notesPanelInvalid();
  var doc = copied.value;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return notesPanelInvalid();
  if (!Array.isArray(doc.notes) || doc.notes.length > NOTES_PANEL_MAX_NOTES) return notesPanelInvalid();
  if (!Array.isArray(doc.categories) || doc.categories.length > NOTES_PANEL_MAX_CATEGORIES) {
    return notesPanelInvalid();
  }

  var categoryIds = {};
  for (var c = 0; c < doc.categories.length; c++) {
    var category = doc.categories[c];
    if (!category || typeof category !== "object" || Array.isArray(category)) return notesPanelInvalid();
    if (!notesPanelId(category.id) || categoryIds[category.id]) return notesPanelInvalid();
    categoryIds[category.id] = true;
    if (!notesPanelText(category.name, NOTES_PANEL_MAX_NAME) || !category.name.trim()) {
      return notesPanelInvalid();
    }
    if (category.color !== undefined && !notesPanelText(category.color, NOTES_PANEL_MAX_COLOR)) {
      return notesPanelInvalid();
    }
    if (category.emoji !== undefined && !notesPanelText(category.emoji, NOTES_PANEL_MAX_EMOJI)) {
      return notesPanelInvalid();
    }
    if (category.createdAt !== undefined && !notesPanelTime(category.createdAt)) return notesPanelInvalid();
  }

  var noteIds = {};
  for (var n = 0; n < doc.notes.length; n++) {
    var note = doc.notes[n];
    if (!note || typeof note !== "object" || Array.isArray(note)) return notesPanelInvalid();
    if (!notesPanelId(note.id) || noteIds[note.id]) return notesPanelInvalid();
    noteIds[note.id] = true;
    if (!notesPanelText(note.title, NOTES_PANEL_MAX_TITLE)) return notesPanelInvalid();
    if (!notesPanelText(note.content, NOTES_PANEL_MAX_CONTENT)) return notesPanelInvalid();
    if (!notesPanelTime(note.createdAt) || !notesPanelTime(note.updatedAt)) return notesPanelInvalid();
    // An empty/absent category is "uncategorized"; a non-empty id must name a
    // category in the same document, or the editor would save a dangling ref.
    if (note.categoryId !== undefined && note.categoryId !== null) {
      if (!notesPanelId(note.categoryId) || !categoryIds[note.categoryId]) return notesPanelInvalid();
    }
    if (note.pinned !== undefined && typeof note.pinned !== "boolean") return notesPanelInvalid();
  }
  return { ok: true, notes: doc.notes, categories: doc.categories };
}

var notesPanelWriteChain = Promise.resolve();

function notesPanelSave(document) {
  var checked = notesPanelValidateDocument(document);
  if (!checked.ok) return Promise.resolve(checked);
  notesPanelWriteChain = notesPanelWriteChain.catch(function () {}).then(function () {
    return ipcRenderer.invoke("prefs:set", "notes", checked.notes)
      .then(function () {
        return ipcRenderer.invoke("prefs:set", "noteCategories", checked.categories);
      })
      .then(function () {
        return { ok: true };
      })
      .catch(function () {
        return { ok: false, error: "write_failed" };
      });
  });
  return notesPanelWriteChain;
}

contextBridge.exposeInMainWorld("notesPanelAPI", {
  load: () => Promise.all([
    ipcRenderer.invoke("prefs:get", "notes"),
    ipcRenderer.invoke("prefs:get", "noteCategories"),
  ]).then(function (result) {
    // Raw rows on purpose: the panel edits the stored objects and keeps every
    // field this build does not know about.
    return {
      notes: Array.isArray(result[0]) ? result[0] : [],
      categories: Array.isArray(result[1]) ? result[1] : [],
    };
  }).catch(function () {
    return { notes: [], categories: [] };
  }),
  save: (document) => notesPanelSave(document),
});

// Automations (formerly Run activity). Reads the same two channels the menu
// retargets and the same push signal, plus the job catalogue reads the editor
// needs (`prefs:get('workflows')`, `skills:list`). Every write is one of the
// automation handlers that already exists — no new channel and no arbitrary
// channel name: each method below names its channel literally.
//
// Validation happens here, before IPC. A value that is not the shape the
// handler accepts is refused with `{ ok:false, error:'invalid_request' }`
// rather than being coerced into a store write: bounded strings, the three
// known trigger kinds, the three action kinds, the two skill roots and strict
// booleans. The panel also validates for the user's sake; this is the second
// gate and the one an injected page cannot skip. No key material is read or
// written by any method here.
var RUN_PANEL_MAX = {
  id: 200,
  name: 80,
  prompt: 4000,
  path: 2048,
  cron: 120,
  skillDir: 256,
  workflowId: 200,
};

function runPanelString(value, max) {
  if (typeof value !== "string") return null;
  var text = value.trim();
  if (!text || text.length > max) return null;
  return text;
}

function runPanelOptionalString(value, max) {
  if (value === undefined || value === null || value === "") return "";
  return runPanelString(value, max);
}

function runPanelTrigger(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.kind === "cron") {
    var expr = runPanelString(raw.expr, RUN_PANEL_MAX.cron);
    return expr ? { kind: "cron", expr: expr } : null;
  }
  if (raw.kind === "interval") {
    if (typeof raw.minutes !== "number" || !isFinite(raw.minutes) ||
      Math.floor(raw.minutes) !== raw.minutes || raw.minutes < 1 || raw.minutes > 10080) return null;
    return { kind: "interval", minutes: raw.minutes };
  }
  if (raw.kind === "watch") {
    var watchPath = runPanelString(raw.path, RUN_PANEL_MAX.path);
    if (!watchPath) return null;
    if (raw.recursive !== undefined && typeof raw.recursive !== "boolean") return null;
    var debounce = raw.debounceMinutes === undefined ? 5 : raw.debounceMinutes;
    if (typeof debounce !== "number" || !isFinite(debounce) ||
      Math.floor(debounce) !== debounce || debounce < 1 || debounce > 1440) return null;
    return {
      kind: "watch",
      path: watchPath,
      recursive: raw.recursive !== false,
      debounceMinutes: debounce,
    };
  }
  return null;
}

function runPanelAction(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.kind === "workflow") {
    var workflowId = runPanelString(raw.workflowId, RUN_PANEL_MAX.workflowId);
    return workflowId ? { kind: "workflow", workflowId: workflowId } : null;
  }
  if (raw.kind === "prompt") {
    var prompt = runPanelString(raw.prompt, RUN_PANEL_MAX.prompt);
    if (!prompt) return null;
    var cwd = runPanelOptionalString(raw.cwd, RUN_PANEL_MAX.path);
    return cwd ? { kind: "prompt", prompt: prompt, cwd: cwd } : { kind: "prompt", prompt: prompt };
  }
  if (raw.kind === "skill") {
    if (raw.skillSource !== "personal" && raw.skillSource !== "project") return null;
    // '' is the documented identity of a root-level SKILL.md, so an empty dir
    // is a real choice rather than a missing value.
    if (typeof raw.skillDir !== "string" || raw.skillDir.length > RUN_PANEL_MAX.skillDir) return null;
    return { kind: "skill", skillSource: raw.skillSource, skillDir: raw.skillDir.trim() };
  }
  return null;
}

function runPanelInput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  var name = runPanelString(raw.name, RUN_PANEL_MAX.name);
  var trigger = runPanelTrigger(raw.trigger);
  var action = runPanelAction(raw.action);
  if (!name || !trigger || !action) return null;
  // Every flag, when present, must be a real boolean; absence is the default
  // (on / off / catch up). A string like "false" must not be read as truthy.
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") return null;
  if (raw.quietOnSuccess !== undefined && typeof raw.quietOnSuccess !== "boolean") return null;
  if (raw.retryOnFailure !== undefined && typeof raw.retryOnFailure !== "boolean") return null;
  if (raw.missedRunPolicy !== undefined && raw.missedRunPolicy !== "run" && raw.missedRunPolicy !== "skip") {
    return null;
  }
  // A malformed limit is refused, never dropped: dropping it on an edit would
  // silently remove the user's spend rail.
  if (raw.dailyCostLimitUsd !== undefined &&
    (typeof raw.dailyCostLimitUsd !== "number" || !isFinite(raw.dailyCostLimitUsd) || raw.dailyCostLimitUsd <= 0)) {
    return null;
  }
  var input = {
    name: name,
    enabled: raw.enabled !== false,
    trigger: trigger,
    action: action,
  };
  if (raw.quietOnSuccess === true) input.quietOnSuccess = true;
  if (raw.retryOnFailure === true) input.retryOnFailure = true;
  if (raw.missedRunPolicy === "skip") input.missedRunPolicy = "skip";
  if (typeof raw.dailyCostLimitUsd === "number" && isFinite(raw.dailyCostLimitUsd) && raw.dailyCostLimitUsd > 0) {
    input.dailyCostLimitUsd = raw.dailyCostLimitUsd;
  }
  return input;
}

function runPanelId(value) {
  return runPanelString(value, RUN_PANEL_MAX.id);
}

function runPanelInvalid() {
  return Promise.resolve({ ok: false, error: "invalid_request" });
}

contextBridge.exposeInMainWorld("runPanelAPI", {
  // Read: jobs, limits, and the held approvals (same list call).
  loadJobs: () => ipcRenderer.invoke("automation:list").then(function (listed) {
    var jobs = listed && Array.isArray(listed.jobs) ? listed.jobs : [];
    var approvals = listed && Array.isArray(listed.approvals) ? listed.approvals : [];
    return {
      jobs: jobs,
      limits: listed && listed.limits ? listed.limits : null,
      approvals: approvals,
    };
  }).catch(function () {
    // null, not an empty payload: an unreadable store must not be painted as
    // "no jobs" / "nothing waiting".
    return null;
  }),
  loadRunActivity: () => ipcRenderer.invoke("automation:runActivity"),
  loadWorkflows: () => ipcRenderer.invoke("prefs:get", "workflows").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () { return []; }),
  // Skills are scanned from the app working directory, exactly as the React
  // editor does. A missing preference is the personal root only.
  loadSkills: () => ipcRenderer.invoke("prefs:get", "workingDir").then(function (dir) {
    return ipcRenderer.invoke("skills:list", typeof dir === "string" && dir ? dir : undefined);
  }).then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () { return []; }),
  loadTrash: () => ipcRenderer.invoke("automation:trash:list").then(function (result) {
    if (!result || typeof result !== "object") return { ok: false, code: "write_failed" };
    return result;
  }).catch(function () { return { ok: false, code: "write_failed" }; }),

  // Read-only schedule preview for the form's trigger sentence.
  previewTrigger: (trigger) => {
    var normalized = runPanelTrigger(trigger);
    if (!normalized) return Promise.resolve({ ok: false, error: "trigger_invalid" });
    return ipcRenderer.invoke("automation:preview", normalized);
  },

  createJob: (input) => {
    var normalized = runPanelInput(input);
    return normalized ? ipcRenderer.invoke("automation:create", normalized) : runPanelInvalid();
  },
  updateJob: (id, input) => {
    var jobId = runPanelId(id);
    var normalized = runPanelInput(input);
    return jobId && normalized ? ipcRenderer.invoke("automation:update", jobId, normalized) : runPanelInvalid();
  },
  cloneJob: (id) => {
    var jobId = runPanelId(id);
    return jobId ? ipcRenderer.invoke("automation:clone", { id: jobId }) : runPanelInvalid();
  },
  deleteJob: (id) => {
    var jobId = runPanelId(id);
    return jobId ? ipcRenderer.invoke("automation:delete", jobId) : runPanelInvalid();
  },
  restoreTrash: (id) => {
    var trashId = runPanelId(id);
    return trashId ? ipcRenderer.invoke("automation:trash:restore", trashId) : runPanelInvalid();
  },
  removeTrash: (id) => {
    var trashId = runPanelId(id);
    return trashId ? ipcRenderer.invoke("automation:trash:remove", trashId) : runPanelInvalid();
  },
  setEnabled: (id, enabled) => {
    var jobId = runPanelId(id);
    if (!jobId || typeof enabled !== "boolean") return runPanelInvalid();
    return ipcRenderer.invoke("automation:setEnabled", jobId, enabled);
  },
  runNow: (id) => {
    var jobId = runPanelId(id);
    return jobId ? ipcRenderer.invoke("automation:runNow", jobId) : runPanelInvalid();
  },
  setPausedAll: (paused) => {
    if (typeof paused !== "boolean") return runPanelInvalid();
    return ipcRenderer.invoke("automation:setPausedAll", paused);
  },
  setGlobalBudget: (limitUsd) => {
    if (limitUsd !== null && (typeof limitUsd !== "number" || !isFinite(limitUsd) || limitUsd <= 0)) {
      return runPanelInvalid();
    }
    return ipcRenderer.invoke("automation:setGlobalBudget", limitUsd);
  },
  // Names job and request; the handler already refuses anything else. There is
  // deliberately no per-job or "always allow" method.
  respondApproval: (jobId, requestId, approved) => {
    var job = runPanelId(jobId);
    var request = runPanelId(requestId);
    if (!job || !request || typeof approved !== "boolean") return runPanelInvalid();
    return ipcRenderer.invoke("automation:approvalRespond", {
      jobId: job,
      requestId: request,
      approved: approved,
    });
  },

  onUpdate: (cb) => subscribe("pet-menu-runs-updated", cb),
});

// Skills. The catalogue reads are the same pair as before; the equipment
// screen adds one durable loadout plus a whole-loadout write. The write is
// shape-checked here before any IPC exists — four skill slots, one key slot,
// up to two MCP ids, a known engine id, a bounded model id and bounded skill
// ids. Main still validates every id against its own live catalogue/pool and
// applies an equipped model, engine and key through their own prefs.
var SKILL_LOADOUT_MAX_ID = 256;
var SKILL_POOL_ID_MAX = 200;
var SKILL_MCP_MAX = 2;
// The engine vocabulary the equipment slot may send. Main validates it again
// against the registry; this copy only keeps an arbitrary string off the IPC.
var SKILL_ENGINE_IDS = ["codex", "claude", "gemini", "qwen", "deepseek"];
function skillLoadoutId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= SKILL_LOADOUT_MAX_ID
    ? value
    : null;
}
function skillEngineId(value) {
  return typeof value === "string" && SKILL_ENGINE_IDS.indexOf(value) !== -1 ? value : "";
}
// A pool entry id / MCP server name: bounded, no control characters. Main
// checks it against the live pool/config; this only keeps junk off the wire.
var SKILL_ID_CONTROL_RE = new RegExp("[\\u0000-\\u001F\\u007F]");
function skillToolIdShape(id) {
  // The shared control/PROTO guards for an id that reaches main. skillToolId
  // checks the same set, so the two can never disagree.
  if (!id) return false;
  if (SKILL_ID_CONTROL_RE.test(id)) return false;
  if (id === "__proto__" || id === "constructor" || id === "prototype") return false;
  return true;
}
function skillToolId(value, max) {
  if (typeof value !== "string") return "";
  var id = value.trim();
  if (!id || id.length > max) return "";
  if (!skillToolIdShape(id)) return "";
  return id;
}
function skillLoadoutPayload(raw) {
  var source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  var skills = Array.isArray(source.skills) ? source.skills.slice(0, 4).map(skillLoadoutId) : [];
  while (skills.length < 4) skills.push(null);
  var model = typeof source.model === "string" && source.model.trim()
    ? source.model.trim().slice(0, 200)
    : null;
  // `null` is an explicit unequip; anything else must name a known engine.
  var engine = source.engine === null ? null : skillEngineId(source.engine) || "codex";
  // `null` clears the key; anything else is a pool id (main checks existence).
  var keyId = source.keyId === null ? null : skillToolId(source.keyId, SKILL_POOL_ID_MAX) || null;
  var mcpServerIds = [];
  if (Array.isArray(source.mcpServerIds)) {
    for (var i = 0; i < source.mcpServerIds.length && mcpServerIds.length < SKILL_MCP_MAX; i++) {
      var mcpId = skillToolId(source.mcpServerIds[i], SKILL_POOL_ID_MAX);
      if (mcpId && mcpServerIds.indexOf(mcpId) === -1) mcpServerIds.push(mcpId);
    }
  }
  return {
    engine: engine,
    model: model,
    skills: skills,
    keyId: keyId,
    mcpServerIds: mcpServerIds,
  };
}

/**
 * Per-engine credentials as the equipment screen paints them. Presence only
 * for the key; base URL and default model are ordinary strings. A fallback
 * (an older main process, or a refused load) is empty, never guessed.
 */
function emptySkillEngineConfig() {
  return {
    deepseek: { keyConfigured: false, baseUrl: "", model: "" },
    gemini: { keyConfigured: false, baseUrl: "", model: "" },
    qwen: { keyConfigured: false, baseUrl: "", model: "" },
  };
}

function skillEngineConfigAnswer(result) {
  if (!result || typeof result !== "object") return { ok: false, code: "bad_answer" };
  var config = result.engineConfig && typeof result.engineConfig === "object"
    ? result.engineConfig
    : emptySkillEngineConfig();
  var out = {};
  for (var id in emptySkillEngineConfig()) {
    if (!Object.prototype.hasOwnProperty.call(emptySkillEngineConfig(), id)) continue;
    var row = config[id] && typeof config[id] === "object" ? config[id] : {};
    out[id] = {
      keyConfigured: row.keyConfigured === true,
      baseUrl: typeof row.baseUrl === "string" ? row.baseUrl.slice(0, 300) : "",
      model: typeof row.model === "string" ? row.model.slice(0, 120) : "",
    };
  }
  return {
    ok: result.ok === true,
    code: typeof result.code === "string" ? result.code : undefined,
    engineConfig: out,
    engines: Array.isArray(result.engines) ? result.engines : null,
  };
}

contextBridge.exposeInMainWorld("skillsPanelAPI", {
  list: () => ipcRenderer.invoke("skills:list").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () {
    return [];
  }),
  loadLoadout: () => ipcRenderer.invoke("skills:loadout:load").then(function (result) {
    if (!result || result.ok !== true || !result.loadout) {
      return {
        ok: false, loadout: null, models: [], engines: [], installPackages: {},
        engine: "codex", engineWritable: true, keys: [], keyActiveId: "", engineConfig: emptySkillEngineConfig(),
        mcpServers: [], mcpEngine: "", mcpConfigPath: "", mcpFormat: "",
        engineReadsMcp: false,
      };
    }
    return result;
  }).catch(function () {
    return {
      ok: false, loadout: null, models: [], engines: [], installPackages: {},
      engine: "codex", engineWritable: true, keys: [], keyActiveId: "", engineConfig: emptySkillEngineConfig(),
      mcpServers: [], mcpEngine: "", mcpConfigPath: "", mcpFormat: "",
      engineReadsMcp: false,
    };
  }),
  saveLoadout: (loadout) => ipcRenderer.invoke("skills:loadout:save", skillLoadoutPayload(loadout))
    .then(function (result) {
      if (!result || typeof result !== "object") return { ok: false, code: "bad_answer" };
      return result;
    }).catch(function () {
      return { ok: false, code: "write_failed" };
    }),
  // Installing a ghost card's CLI. The payload is an engine id only; main
  // looks the npm package up in its own table and never trusts the renderer.
  installEngine: (engine) => {
    var id = skillEngineId(engine);
    if (!id) return Promise.resolve({ ok: false, code: "invalid_engine" });
    return ipcRenderer.invoke("engine:install", { engine: id }).then(function (result) {
      if (!result || typeof result !== "object") return { ok: false, code: "bad_answer" };
      return result;
    }).catch(function () {
      return { ok: false, code: "install_failed" };
    });
  },
  onInstallProgress: (cb) => subscribe("engine:installProgress", cb),
  // Per-engine key / base URL / default model. Moved from Settings: the
  // engine card is where the engine is equipped, so its configuration is
  // edited there. The key is write-only and only its presence comes back.
  saveEngineConfig: (engine, values) => {
    var id = skillEngineId(engine);
    if (id !== "deepseek" && id !== "gemini" && id !== "qwen") {
      return Promise.resolve({ ok: false, code: "invalid_engine", engineConfig: emptySkillEngineConfig() });
    }
    var source = values && typeof values === "object" ? values : {};
    var payload = { engine: id };
    if (source.key !== undefined) {
      var key = typeof source.key === "string" ? source.key.trim() : "";
      if (key.length > 512) return Promise.resolve({ ok: false, code: "invalid_key", engineConfig: emptySkillEngineConfig() });
      payload.key = key;
    }
    if (source.baseUrl !== undefined) {
      var url = typeof source.baseUrl === "string" ? source.baseUrl.trim() : "";
      if (url.length > 300) return Promise.resolve({ ok: false, code: "invalid_base_url", engineConfig: emptySkillEngineConfig() });
      payload.baseUrl = url;
    }
    if (source.model !== undefined) {
      var model = typeof source.model === "string" ? source.model.trim() : "";
      if (model.length > 120) return Promise.resolve({ ok: false, code: "invalid_model", engineConfig: emptySkillEngineConfig() });
      payload.model = model;
    }
    return ipcRenderer.invoke("skills:engineConfig:save", payload)
      .then(skillEngineConfigAnswer)
      .catch(function () { return { ok: false, code: "write_failed", engineConfig: emptySkillEngineConfig() }; });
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
});

// Workflows. The catalogue and the editor are both here now, so this bridge
// reads the same `workflows` key the renderer's list reads and writes the
// whole document back through the existing `prefs:set` — two fixed keys, never
// an arbitrary one. `save` validates the complete document before any invoke:
// array/string bounds, unique ids, known step kinds and prototype-key refusal.
// Validation copies known and unknown fields alike, so a read-modify-write
// round-trip does not drop fields this editor does not understand.
var WORKFLOW_PANEL_MAX_WORKFLOWS = 50;
var WORKFLOW_PANEL_MAX_STEPS = 20;
var WORKFLOW_PANEL_MAX_TRASH = 20;
var WORKFLOW_PANEL_MAX_NAME = 50;
var WORKFLOW_PANEL_MAX_DESC = 200;
var WORKFLOW_PANEL_MAX_PROMPT = 2000;
var WORKFLOW_PANEL_MAX_TITLE = 50;
var WORKFLOW_PANEL_MAX_BRANCHES = 20;
var WORKFLOW_PANEL_MAX_PARALLEL = 20;
var WORKFLOW_PANEL_NODE_TYPES = {
  prompt: true,
  condition: true,
  parallel: true,
  note: true,
};
var WORKFLOW_PANEL_BUDGET = 8000000;

function workflowPanelInvalid(error) {
  return { ok: false, error: error || "invalid_document" };
}

function workflowPanelDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

// Structured copy of JSON-shaped data with hard bounds. `undefined` object
// members are dropped the way JSON drops them (React clears `personaId` by
// writing undefined); anything else non-JSON is refused rather than silently
// lost. Unknown keys survive this copy.
function workflowPanelCopy(value, depth, budget) {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > 10) return { ok: false };

  if (value === null) return { ok: true, value: null };
  var type = typeof value;
  if (type === "string") {
    if (value.length > 4000) return { ok: false };
    budget.remaining -= value.length;
    return budget.remaining < 0 ? { ok: false } : { ok: true, value: value };
  }
  if (type === "number") {
    return isFinite(value) ? { ok: true, value: value } : { ok: false };
  }
  if (type === "boolean") return { ok: true, value: value };
  if (type !== "object") return { ok: false };

  if (Array.isArray(value)) {
    if (value.length > 100) return { ok: false };
    var array = [];
    for (var i = 0; i < value.length; i++) {
      if (value[i] === undefined) return { ok: false };
      var item = workflowPanelCopy(value[i], depth + 1, budget);
      if (!item.ok) return item;
      array.push(item.value);
    }
    return { ok: true, value: array };
  }

  var keys = Object.keys(value);
  if (keys.length > 100) return { ok: false };
  var copy = {};
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    if (key.length > 200 || workflowPanelDangerousKey(key)) return { ok: false };
    var member = value[key];
    if (member === undefined) continue;
    var copied = workflowPanelCopy(member, depth + 1, budget);
    if (!copied.ok) return copied;
    copy[key] = copied.value;
  }
  return { ok: true, value: copy };
}

function workflowPanelText(value, max) {
  return typeof value === "string" && value.length <= max;
}

function workflowPanelId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function workflowPanelStep(step, seenIds) {
  if (!step || typeof step !== "object" || Array.isArray(step)) return false;
  if (!workflowPanelId(step.id) || seenIds[step.id]) return false;
  seenIds[step.id] = true;
  if (!workflowPanelText(step.title, WORKFLOW_PANEL_MAX_TITLE)) return false;
  if (!workflowPanelText(step.prompt, WORKFLOW_PANEL_MAX_PROMPT)) return false;
  if (step.nodeType !== undefined && WORKFLOW_PANEL_NODE_TYPES[step.nodeType] !== true) return false;
  if (step.condition !== undefined && !workflowPanelText(step.condition, WORKFLOW_PANEL_MAX_PROMPT)) return false;
  if (step.branches !== undefined) {
    if (!Array.isArray(step.branches) || step.branches.length > WORKFLOW_PANEL_MAX_BRANCHES) return false;
    for (var b = 0; b < step.branches.length; b++) {
      var branch = step.branches[b];
      if (!branch || typeof branch !== "object" || Array.isArray(branch)) return false;
      if (!workflowPanelText(branch.label, WORKFLOW_PANEL_MAX_TITLE)) return false;
      if (!workflowPanelText(branch.prompt, WORKFLOW_PANEL_MAX_PROMPT)) return false;
    }
  }
  if (step.parallelPrompts !== undefined) {
    if (!Array.isArray(step.parallelPrompts) || step.parallelPrompts.length > WORKFLOW_PANEL_MAX_PARALLEL) return false;
    for (var p = 0; p < step.parallelPrompts.length; p++) {
      if (!workflowPanelText(step.parallelPrompts[p], WORKFLOW_PANEL_MAX_PROMPT)) return false;
    }
  }
  if (step.canvasPos !== undefined) {
    var pos = step.canvasPos;
    if (!pos || typeof pos !== "object" || Array.isArray(pos)) return false;
    if (typeof pos.x !== "number" || !isFinite(pos.x)) return false;
    if (typeof pos.y !== "number" || !isFinite(pos.y)) return false;
  }
  if (step.groupId !== undefined && !workflowPanelText(step.groupId, 200)) return false;
  if (step.groupLabel !== undefined && !workflowPanelText(step.groupLabel, WORKFLOW_PANEL_MAX_TITLE)) return false;
  if (step.nodeColor !== undefined && !workflowPanelText(step.nodeColor, 100)) return false;
  return true;
}

function workflowPanelWorkflow(workflow, seenIds) {
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) return false;
  if (!workflowPanelId(workflow.id) || seenIds[workflow.id]) return false;
  seenIds[workflow.id] = true;
  if (!workflowPanelText(workflow.name, WORKFLOW_PANEL_MAX_NAME) || !workflow.name.trim()) return false;
  if (workflow.description !== undefined && !workflowPanelText(workflow.description, WORKFLOW_PANEL_MAX_DESC)) return false;
  if (workflow.icon !== undefined && !workflowPanelText(workflow.icon, 32)) return false;
  if (!Array.isArray(workflow.steps) || workflow.steps.length > WORKFLOW_PANEL_MAX_STEPS) return false;
  var stepIds = {};
  for (var s = 0; s < workflow.steps.length; s++) {
    if (!workflowPanelStep(workflow.steps[s], stepIds)) return false;
  }
  if (workflow.createdAt !== undefined &&
      (typeof workflow.createdAt !== "number" || !isFinite(workflow.createdAt) || workflow.createdAt < 0)) return false;
  if (workflow.updatedAt !== undefined &&
      (typeof workflow.updatedAt !== "number" || !isFinite(workflow.updatedAt) || workflow.updatedAt < 0)) return false;
  if (workflow.runCount !== undefined &&
      (typeof workflow.runCount !== "number" || !isFinite(workflow.runCount) || workflow.runCount < 0)) return false;
  if (workflow.presetKey !== undefined && !workflowPanelText(workflow.presetKey, 100)) return false;
  if (workflow.personaId !== undefined && !workflowPanelText(workflow.personaId, 200)) return false;
  if (workflow.teamwork !== undefined && typeof workflow.teamwork !== "boolean") return false;
  if (workflow.sourceConversation !== undefined && !workflowPanelText(workflow.sourceConversation, 500)) return false;
  if (workflow.sourceTitle !== undefined && !workflowPanelText(workflow.sourceTitle, 200)) return false;
  if (workflow.sourceDraftedAt !== undefined && !workflowPanelText(workflow.sourceDraftedAt, 40)) return false;
  return true;
}

function workflowPanelTrashEntry(entry, seenIds) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  if (typeof entry.deletedAt !== "number" || !isFinite(entry.deletedAt) || entry.deletedAt < 0) return false;
  return workflowPanelWorkflow(entry.workflow, seenIds);
}

// The whole document, copied once then checked. A refusal happens here, before
// either `prefs:set` invoke, so a malformed edit never reaches the store.
function workflowPanelValidateDocument(document) {
  var copied = workflowPanelCopy(document, 0, { remaining: WORKFLOW_PANEL_BUDGET });
  if (!copied.ok) return workflowPanelInvalid();
  var doc = copied.value;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return workflowPanelInvalid();
  if (!Array.isArray(doc.workflows) || doc.workflows.length > WORKFLOW_PANEL_MAX_WORKFLOWS) {
    return workflowPanelInvalid();
  }
  var trash = doc.trashedWorkflows === undefined ? [] : doc.trashedWorkflows;
  if (!Array.isArray(trash) || trash.length > WORKFLOW_PANEL_MAX_TRASH) return workflowPanelInvalid();

  var liveIds = {};
  for (var w = 0; w < doc.workflows.length; w++) {
    if (!workflowPanelWorkflow(doc.workflows[w], liveIds)) return workflowPanelInvalid();
  }
  var trashIds = {};
  for (var t = 0; t < trash.length; t++) {
    if (!workflowPanelTrashEntry(trash[t], trashIds)) return workflowPanelInvalid();
  }
  return { ok: true, workflows: doc.workflows, trashedWorkflows: trash };
}

contextBridge.exposeInMainWorld("workflowsPanelAPI", {
  list: () => ipcRenderer.invoke("prefs:get", "workflows").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () {
    return [];
  }),
  // Both arrays in one read so the editor paints the grid and its holding area
  // from the same instant.
  load: () => Promise.all([
    ipcRenderer.invoke("prefs:get", "workflows"),
    ipcRenderer.invoke("prefs:get", "trashedWorkflows"),
  ]).then(function (parts) {
    return {
      ok: true,
      workflows: Array.isArray(parts[0]) ? parts[0] : [],
      trashedWorkflows: Array.isArray(parts[1]) ? parts[1] : [],
    };
  }).catch(function () {
    return { ok: false, workflows: [], trashedWorkflows: [] };
  }),
  // Fixed keys only: the document carries the two arrays, never a key name.
  save: (document) => {
    var checked = workflowPanelValidateDocument(document);
    if (!checked.ok) return Promise.resolve(checked);
    return ipcRenderer.invoke("prefs:set", "workflows", checked.workflows)
      .then(function () {
        return ipcRenderer.invoke("prefs:set", "trashedWorkflows", checked.trashedWorkflows);
      })
      .then(function () {
        return { ok: true };
      })
      .catch(function () {
        return { ok: false, error: "write_failed" };
      });
  },
});

// Personas. The catalogue was the last page with no pet surface. The list
// lives in `prefs.personas`; this bridge reads it (plus the model catalogue the
// editor's picker shows) through `prefs:get`, and writes the whole document
// back through `prefs:set('personas')` — one fixed key, never an arbitrary one.
//
// The complete document is copied and checked before the invoke: bounded
// counts, string lengths and field types, unique ids, known output styles,
// JSON-shaped values only, and prototype keys refused at any depth. Unknown
// fields are copied through unchanged, so a persona written by a newer build
// survives this editor's read-modify-write.
//
// Two persona-specific protections sit on top of the shape checks:
//   - `presetKey` is a flag, not a setting. A stored preset keeps its key for
//     the life of the entry — the key cannot be removed or changed — and no
//     entry may gain one. This is the same flag the React editor spreads
//     through every save; dropping it would silently make a preset resolve its
//     custom name/prompt instead of its translated one.
//   - The snapshot read at load is the reference for that check, so a surface
//     must load before it saves. A document with a preset flag and no snapshot
//     is refused rather than guessed.
var PERSONA_PANEL_MAX_PERSONAS = 10;
var PERSONA_PANEL_MAX_ID = 200;
var PERSONA_PANEL_MAX_NAME = 30;
var PERSONA_PANEL_MAX_DESC = 200;
var PERSONA_PANEL_MAX_PROMPT = 2000;
var PERSONA_PANEL_MAX_EMOJI = 32;
var PERSONA_PANEL_MAX_COLOR = 100;
var PERSONA_PANEL_MAX_MODEL = 200;
var PERSONA_PANEL_MAX_PRESET_KEY = 100;
var PERSONA_PANEL_MAX_DEPTH = 8;
var PERSONA_PANEL_BUDGET = 400000;
var PERSONA_PANEL_OUTPUT_STYLES = {
  default: true,
  explanatory: true,
  learning: true,
};
// id -> presetKey ("" for a custom persona). Null until the first successful
// load, which is what makes the preset check refuse rather than pass blind.
var personaPanelKnown = null;

function personaPanelInvalid(error) {
  return { ok: false, error: error || "invalid_document" };
}

function personaPanelDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

// Structured copy of JSON-shaped data with hard bounds. `undefined` object
// members are dropped the way JSON drops them; anything else non-JSON is
// refused rather than silently lost. Unknown keys survive this copy.
function personaPanelCopy(value, depth, budget) {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > PERSONA_PANEL_MAX_DEPTH) return { ok: false };

  if (value === null) return { ok: true, value: null };
  var type = typeof value;
  if (type === "string") {
    if (value.length > 20000) return { ok: false };
    budget.remaining -= value.length;
    return budget.remaining < 0 ? { ok: false } : { ok: true, value: value };
  }
  if (type === "number") {
    return isFinite(value) ? { ok: true, value: value } : { ok: false };
  }
  if (type === "boolean") return { ok: true, value: value };
  if (type !== "object") return { ok: false };

  if (Array.isArray(value)) {
    if (value.length > 100) return { ok: false };
    var array = [];
    for (var i = 0; i < value.length; i++) {
      if (value[i] === undefined) return { ok: false };
      var item = personaPanelCopy(value[i], depth + 1, budget);
      if (!item.ok) return item;
      array.push(item.value);
    }
    return { ok: true, value: array };
  }

  var keys = Object.keys(value);
  if (keys.length > 100) return { ok: false };
  var out = {};
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    if (key.length > PERSONA_PANEL_MAX_ID || personaPanelDangerousKey(key)) return { ok: false };
    var member = value[key];
    if (member === undefined) continue;
    var copied = personaPanelCopy(member, depth + 1, budget);
    if (!copied.ok) return copied;
    out[key] = copied.value;
  }
  return { ok: true, value: out };
}

function personaPanelText(value, max) {
  return typeof value === "string" && value.length <= max;
}

function personaPanelId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= PERSONA_PANEL_MAX_ID;
}

function personaPanelTime(value) {
  return typeof value === "number" && isFinite(value) && value >= 0;
}

// The whole document, copied once then checked. A refusal happens here, before
// `prefs:set`, so a malformed edit never reaches the store.
function personaPanelValidateDocument(document) {
  var copied = personaPanelCopy(document, 0, { remaining: PERSONA_PANEL_BUDGET });
  if (!copied.ok) return personaPanelInvalid();
  var rows = copied.value;
  if (!Array.isArray(rows)) return personaPanelInvalid();
  if (rows.length > PERSONA_PANEL_MAX_PERSONAS) return personaPanelInvalid();

  var ids = {};
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) return personaPanelInvalid();
    if (!personaPanelId(row.id) || ids[row.id]) return personaPanelInvalid();
    ids[row.id] = true;
    if (!personaPanelText(row.name, PERSONA_PANEL_MAX_NAME) || !row.name.trim()) {
      return personaPanelInvalid();
    }
    if (row.description !== undefined && !personaPanelText(row.description, PERSONA_PANEL_MAX_DESC)) {
      return personaPanelInvalid();
    }
    if (!personaPanelText(row.emoji, PERSONA_PANEL_MAX_EMOJI)) return personaPanelInvalid();
    if (!personaPanelText(row.model, PERSONA_PANEL_MAX_MODEL)) return personaPanelInvalid();
    if (!personaPanelText(row.systemPrompt, PERSONA_PANEL_MAX_PROMPT) || !row.systemPrompt.trim()) {
      return personaPanelInvalid();
    }
    if (!personaPanelText(row.color, PERSONA_PANEL_MAX_COLOR)) return personaPanelInvalid();
    if (row.outputStyle !== undefined && PERSONA_PANEL_OUTPUT_STYLES[row.outputStyle] !== true) {
      return personaPanelInvalid();
    }
    if (row.presetKey !== undefined &&
        (!personaPanelText(row.presetKey, PERSONA_PANEL_MAX_PRESET_KEY) || !row.presetKey)) {
      return personaPanelInvalid();
    }
    if (!personaPanelTime(row.createdAt) || !personaPanelTime(row.updatedAt)) {
      return personaPanelInvalid();
    }
  }

  // Preset flags are immutable. A preset that lost its key, changed it, or a
  // custom/new entry that gained one is refused as a whole document: the panel
  // and the React editor both treat that flag as identity, not a value.
  for (var p = 0; p < rows.length; p++) {
    var entry = rows[p];
    var known = personaPanelKnown && personaPanelKnown.has(entry.id)
      ? personaPanelKnown.get(entry.id)
      : null;
    var hadPreset = typeof known === "string" && known.length > 0;
    var hasPreset = entry.presetKey !== undefined;
    if (hadPreset) {
      if (!hasPreset || entry.presetKey !== known) return personaPanelInvalid();
    } else if (hasPreset) {
      // Either a known custom persona gained a flag, a brand-new id arrived
      // with one, or nothing has been loaded to compare against yet.
      return personaPanelInvalid();
    }
  }

  return { ok: true, personas: rows };
}

function personaPanelRemember(rows) {
  var known = new Map();
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id) continue;
    known.set(row.id, typeof row.presetKey === "string" && row.presetKey ? row.presetKey : "");
  }
  personaPanelKnown = known;
}

var personaPanelWriteChain = Promise.resolve();

function personaPanelSave(document) {
  var checked = personaPanelValidateDocument(document);
  if (!checked.ok) return Promise.resolve(checked);
  personaPanelWriteChain = personaPanelWriteChain.catch(function () {}).then(function () {
    return ipcRenderer.invoke("prefs:set", "personas", checked.personas)
      .then(function () {
        personaPanelRemember(checked.personas);
        return { ok: true };
      })
      .catch(function () {
        return { ok: false, error: "write_failed" };
      });
  });
  return personaPanelWriteChain;
}

contextBridge.exposeInMainWorld("personaPanelAPI", {
  // Raw rows on purpose: the panel edits the stored objects and keeps every
  // field this build does not know about. The model catalogue is a read-only
  // preference the picker uses; it never travels back through save.
  load: () => Promise.all([
    ipcRenderer.invoke("prefs:get", "personas"),
    ipcRenderer.invoke("prefs:get", "availableModels"),
  ]).then(function (parts) {
    var personas = Array.isArray(parts[0]) ? parts[0] : [];
    var models = Array.isArray(parts[1]) ? parts[1].filter(function (model) {
      return model && typeof model === "object" &&
        typeof model.id === "string" && model.id.length <= PERSONA_PANEL_MAX_MODEL;
    }).map(function (model) {
      return {
        id: model.id,
        name: typeof model.name === "string" ? model.name.slice(0, 200) : model.id,
      };
    }) : [];
    personaPanelRemember(personas);
    return { ok: true, personas: personas, availableModels: models };
  }).catch(function () {
    return { ok: false, personas: [], availableModels: [] };
  }),
  save: (document) => personaPanelSave(document),
});

// Organisation. With the React main window retired, the pet surface is the
// org chart's editor. The three calls below are exactly the handlers
// `org-handlers.ts` already registers — no new channel:
//
//   load      org:load       the whole document plus `exists`
//   save      org:save       whole-document write, validated by the store
//   setActive org:setActive  the narrow active-department write
//
// The panel serialises its own writes (one in flight, coalesced follow-ups), so
// main never has to merge two concurrent surfaces. Payloads are shape-checked
// here only to keep an obvious non-document out of the IPC; the store is still
// the authority that validates and normalises whatever reaches it.
contextBridge.exposeInMainWorld("orgPanelAPI", {
  load: () => ipcRenderer.invoke("org:load"),
  save: (document) => {
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      return Promise.resolve({ ok: false, error: "invalid_document" });
    }
    return ipcRenderer.invoke("org:save", document);
  },
  setActive: (id) => {
    if (id !== null && typeof id !== "string") {
      return Promise.resolve({ ok: false, error: "invalid_id" });
    }
    return ipcRenderer.invoke("org:setActive", id);
  },
  // The main-side self-organising pass: its last rationale, a manual run and
  // the one Undo. Main remains the only structural writer.
  organiserStatus: () => ipcRenderer.invoke("org:organiserStatus"),
  organiserRun: () => ipcRenderer.invoke("org:organiserRun"),
  organiserUndo: () => ipcRenderer.invoke("org:organiserUndo"),
  // Open the Tasks surface at one task. The directive travels with the surface
  // request; main validates the id and the panel applies `taskId` on mount.
  openTask: (taskId) => {
    var id = typeof taskId === "string" ? taskId.trim() : "";
    if (!id) return false;
    ipcRenderer.send("pet-surface-open-surface", { id: "tasks", directive: { taskId: id } });
    return true;
  },
});

// Chat. The same narrow bridge the menu's chat panel uses: one send, one
// abort, one event stream, and exactly the three answer channels.
function petChatString(value, max) {
  if (typeof value !== "string") return "";
  var text = value.trim();
  return text.length > max ? text.slice(0, max) : text;
}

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

contextBridge.exposeInMainWorld("petChatAPI", {
  load: () => ipcRenderer.invoke("pet-chat:history"),
  send: (prompt, options) => {
    const payload = { prompt: typeof prompt === "string" ? prompt : "" };
    if (options && options.newConversation === true) payload.newConversation = true;
    // A task dispatch roots a fresh conversation in the task folder. Main still
    // runs `safePath` against the allowed roots before the engine sees this.
    if (options && typeof options.cwd === "string" && options.cwd) {
      payload.cwd = options.cwd.slice(0, 1024);
    }
    return ipcRenderer.invoke("pet-chat:send", payload);
  },
  abort: () => ipcRenderer.invoke("pet-chat:abort"),
  onEvent: (cb) => subscribe("pet-chat:event", cb),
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
    if (typeof record.feedback === "string" && record.feedback.trim()) {
      payload.feedback = record.feedback.trim().slice(0, 2000);
    }
    return ipcRenderer.invoke("cli:respondPlanApproval", payload);
  },
});

// ── Settings ──────────────────────────────────────────────────────────────
// The read is the same summary as before. The five writes below reuse the
// channels the renderer already uses for each setting — nothing new is
// registered in main:
//
//   model     prefs:set('model')
//   key       config:setApiKey (+ the active apiKeyPool entry, in this preload)
//   folder    fs:showOpenDialog then prefs:set('workingDir')
//   theme     prefs:set('theme')
//   language  prefs:set('language')
//
// The key is write-only through this bridge. `load()` carries presence, never
// material; `setApiKey` answers with a status object. The pool read needed to
// replace the entry the next turn would use stays in this preload process and
// is never returned across contextBridge. Every payload is length-capped and
// an unknown value is refused before it reaches main.
var SETTINGS_THEMES = ["system", "vscode", "light"];
var SETTINGS_LANGUAGES = ["en", "zh-CN"];
// The same format main's validateApiKey enforces. Refusing here keeps a
// malformed key out of the IPC; main still validates whatever reaches it.
var SETTINGS_KEY_RE = /^(sk-ant-|sk-)[A-Za-z0-9_-]+$/;

function settingsText(value, max) {
  if (typeof value !== "string") return "";
  var text = value.trim();
  return text.length > max ? text.slice(0, max) : text;
}

function settingsModelId(value) {
  var id = settingsText(value, 120);
  return id && !/\s/.test(id) ? id : "";
}

function settingsError(err) {
  return (err instanceof Error ? err.message : String(err || ""))
    .replace(/^Error invoking remote method '[^']+':\s*/, "")
    .replace(/^Error:\s*/, "")
    .slice(0, 200);
}

function settingsReadPref(key) {
  return Promise.resolve(ipcRenderer.invoke("prefs:get", key)).catch(function () {
    return undefined;
  });
}

function settingsWithTimeout(promise, fallback, ms) {
  return new Promise(function (resolve) {
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    Promise.resolve(promise).then(function (value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(fallback);
    });
  });
}

function settingsListModels(cwd) {
  var dir = settingsText(cwd, 400);
  // The engine's own catalogue is the list the picker uses. It may need a
  // short-lived app-server probe, so it is capped: the saved catalogue below
  // still answers if the probe is slow or the engine is not installed.
  var fromCodex = settingsWithTimeout(
    ipcRenderer.invoke("codex:modelList", dir ? { cwd: dir } : undefined).then(function (result) {
      if (!result || result.success !== true || !Array.isArray(result.models)) return [];
      return result.models;
    }).catch(function () {
      return [];
    }),
    [],
    8000,
  );
  var fromPrefs = ipcRenderer.invoke("prefs:get", "availableModels").then(function (rows) {
    return Array.isArray(rows) ? rows : [];
  }).catch(function () {
    return [];
  });

  return Promise.all([fromCodex, fromPrefs]).then(function (pair) {
    var out = [];
    var seen = Object.create(null);
    function add(id, label) {
      if (!id || seen[id] || out.length >= 200) return;
      seen[id] = true;
      out.push({ id: id, label: label || id });
    }
    var codex = pair[0];
    for (var i = 0; i < codex.length; i++) {
      var model = codex[i];
      if (!model || typeof model !== "object" || model.hidden === true) continue;
      add(settingsText(model.id, 120),
        settingsText(model.displayName, 120) || settingsText(model.model, 120));
    }
    // The engine's catalogue is the list the next turn can actually run. The
    // saved key catalogue is only the fallback when that probe answers
    // nothing — mixing the two would offer Anthropic ids to a Codex engine.
    if (out.length) return out;
    var stored = pair[1];
    for (var j = 0; j < stored.length; j++) {
      var row = stored[j];
      if (!row || typeof row !== "object") continue;
      add(settingsText(row.id, 120), settingsText(row.name, 120));
    }
    return out;
  });
}

function settingsSetModel(value) {
  var id = settingsModelId(value);
  if (!id) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("prefs:set", "model", id).then(function () {
    return settingsReadPref("model");
  }).then(function (stored) {
    return { ok: stored === id, model: typeof stored === "string" && stored ? stored : id };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

// Per-engine credentials used to be written from here (`setEngine`,
// `setEngineKey`, `setEngineConfig`). That section of Settings is gone: the
// Skills equipment screen owns the engine choice and its key/base-URL/model
// through `skillsPanelAPI.saveEngineConfig`. The Settings panel keeps only
// the key pool; the model is equipped in Skills too, so `setModel` and
// `listModels` below remain for older surfaces but have no Settings caller.
function settingsSetTheme(value) {
  var theme = settingsText(value, 20);
  if (SETTINGS_THEMES.indexOf(theme) === -1) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("prefs:set", "theme", theme).then(function () {
    return settingsReadPref("theme");
  }).then(function (stored) {
    return { ok: stored === theme, theme: typeof stored === "string" && stored ? stored : theme };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsSetLanguage(value) {
  var language = settingsText(value, 20);
  if (SETTINGS_LANGUAGES.indexOf(language) === -1) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("prefs:set", "language", language).then(function () {
    return settingsReadPref("language");
  }).then(function (stored) {
    return {
      ok: stored === language,
      language: typeof stored === "string" && stored ? stored : language,
    };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsSetApiKey(value) {
  var key = settingsText(value, 512);
  // Empty is a refusal, not a clear: this control replaces a key.
  if (!key) return Promise.resolve({ ok: false, code: "empty" });
  if (!SETTINGS_KEY_RE.test(key)) return Promise.resolve({ ok: false, code: "invalid" });

  return ipcRenderer.invoke("config:setApiKey", key).then(function (result) {
    if (result && typeof result === "object" && typeof result.error === "string") {
      return { ok: false, code: "rejected", error: settingsError(result.error) };
    }
    // Key-pool semantics: the pool entry the next turn would use is the one
    // that must change, or a pool user keeps running on the old key. This
    // read-modify-write stays in the preload; only the counts return.
    return ipcRenderer.invoke("prefs:get", "apiKeyPool").catch(function () {
      return null;
    }).then(function (pool) {
      var list = Array.isArray(pool) ? pool : [];
      if (!list.length) return { ok: true, hasApiKey: true, keyCount: 1 };
      return ipcRenderer.invoke("prefs:get", "activeApiKeyId").catch(function () {
        return null;
      }).then(function (activeId) {
        var target = null;
        for (var i = 0; i < list.length; i++) {
          var entry = list[i];
          if (!entry || typeof entry !== "object") continue;
          if (entry.enabled !== true || entry.exhausted === true) continue;
          if (typeof entry.apiKey !== "string" || !entry.apiKey) continue;
          if (typeof activeId === "string" && entry.id === activeId) {
            target = entry;
            break;
          }
          if (!target) target = entry;
        }
        if (!target) return { ok: true, hasApiKey: true, keyCount: list.length };
        var next = [];
        for (var j = 0; j < list.length; j++) {
          var current = list[j];
          next.push(current === target
            ? Object.assign({}, current, { apiKey: key, exhausted: false })
            : current);
        }
        return ipcRenderer.invoke("prefs:set", "apiKeyPool", next).then(function () {
          return { ok: true, hasApiKey: true, keyCount: next.length };
        }).catch(function () {
          // The single key is already saved; the active entry is not. Say so
          // without pretending nothing changed (never include key material).
          return { ok: true, hasApiKey: true, keyCount: list.length, poolUpdated: false };
        });
      });
    });
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

// ── Narrow preference writes ────────────────────────────────────────────────
// The Settings panel may change a handful of preferences directly, but the
// bridge is a whitelist, not a generic prefs door. A key outside these sets is
// refused in this process before any IPC exists — in particular `allowedFolders`
// (the file-system gate) and anything key-shaped never reach main. Types and
// values are checked here too, so a stale call cannot store a malformed pref.
var SETTINGS_FONT_SIZE_MIN = 12;
var SETTINGS_FONT_SIZE_MAX = 20;
var SETTINGS_PERMISSION_MODES = [
  "default", "acceptEdits", "autoReview", "dontAsk", "plan", "bypassPermissions",
];
// AIPA-side preferences, written through the channel the renderer already uses.
var SETTINGS_APP_PREF_KEYS = [
  "fontSize", "permissionMode", "notifySound", "desktopNotifications",
];
// The pet's own preferences. `size`/`soundMuted` go through `clawd:setPrefs`
// (writes clawd-prefs.json and applies the value to the live pet); `openAtLogin`
// goes through the pet's `settings:update` because only that path runs the OS
// login-item effect. `size` uses the pet's legacy S/M/L ids; the summary's
// P:<num> value is mapped by the panel.
var SETTINGS_PET_PREF_KEYS = ["size", "soundMuted", "openAtLogin"];

function settingsValidAppPref(key, value) {
  if (key === "fontSize") {
    return typeof value === "number" && Number.isFinite(value) &&
      Math.round(value) === value &&
      value >= SETTINGS_FONT_SIZE_MIN && value <= SETTINGS_FONT_SIZE_MAX
      ? value : null;
  }
  if (key === "permissionMode") {
    return typeof value === "string" && SETTINGS_PERMISSION_MODES.indexOf(value) !== -1
      ? value : null;
  }
  return typeof value === "boolean" ? value : null;
}

function settingsValidPetPref(key, value) {
  if (key === "size") {
    return value === "S" || value === "M" || value === "L" ? value : null;
  }
  return typeof value === "boolean" ? value : null;
}

function settingsSetPref(key, value) {
  var name = typeof key === "string" ? key : "";
  if (SETTINGS_APP_PREF_KEYS.indexOf(name) === -1) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  var next = settingsValidAppPref(name, value);
  if (next === null) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("prefs:set", name, next).then(function () {
    return settingsReadPref(name);
  }).then(function (stored) {
    // Reconcile with what the store actually holds; a failed read falls back to
    // the value this call wrote rather than claiming failure after a good write.
    var settled = stored === undefined ? next : stored;
    return { ok: true, key: name, value: settled };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsReadPetPref(name) {
  // The pet's own prefs file is the source the summary reads, so re-read it
  // rather than assuming a write landed. `undefined` means the read failed; the
  // caller falls back to the value it wrote.
  return ipcRenderer.invoke("clawd:getPrefs").then(function (answer) {
    var prefs = answer && typeof answer === "object" &&
      answer.prefs && typeof answer.prefs === "object" ? answer.prefs : {};
    var stored = prefs[name];
    return stored === undefined || stored === null ? undefined : stored;
  }).catch(function () {
    return undefined;
  });
}

function settingsSetPetPref(key, value) {
  var name = typeof key === "string" ? key : "";
  if (SETTINGS_PET_PREF_KEYS.indexOf(name) === -1) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  var next = settingsValidPetPref(name, value);
  if (next === null) return Promise.resolve({ ok: false, code: "invalid" });

  // openAtLogin is system-backed: `clawd:setPrefs` writes the file but its
  // `applyClawdPetPref` switch has no case for this key, so the OS login item
  // would not change. The pet's own `settings:update` channel runs the
  // controller's openAtLogin effect (and persists the same file). Reuse it
  // rather than leave a control that only appears to work.
  if (name === "openAtLogin") {
    return ipcRenderer.invoke("settings:update", { key: name, value: next })
      .then(function (result) {
        var ok = !!result && result.status === "ok";
        return settingsReadPetPref(name).then(function (stored) {
          var settled = stored === undefined ? next : stored;
          if (!ok) {
            return {
              ok: false,
              code: "failed",
              value: settled,
              error: settingsError(result && result.message),
            };
          }
          return { ok: true, key: name, value: settled };
        });
      }).catch(function (err) {
        return { ok: false, code: "failed", error: settingsError(err) };
      });
  }

  return ipcRenderer.invoke("clawd:setPrefs", name, next).then(function (result) {
    var wrote = result && result.success === true;
    return settingsReadPetPref(name).then(function (stored) {
      var settled = stored === undefined ? next : stored;
      if (!wrote) {
        return {
          ok: false,
          code: "failed",
          value: settled,
          error: settingsError(result && result.error),
        };
      }
      return { ok: true, key: name, value: settled };
    });
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsChooseFolder(defaultPath) {
  var seed = settingsText(defaultPath, 400);
  return ipcRenderer.invoke("fs:showOpenDialog", seed ? { defaultPath: seed } : undefined)
    .then(function (picked) {
      var dir = settingsText(picked, 400);
      if (!dir) return { cancelled: true };
      return ipcRenderer.invoke("prefs:set", "workingDir", dir).then(function () {
        return settingsReadPref("workingDir");
      }).then(function (stored) {
        var path = typeof stored === "string" && stored ? stored : dir;
        return { cancelled: false, ok: path === dir, path: path };
      }).catch(function (err) {
        return { cancelled: false, ok: false, error: settingsError(err) };
      });
    }).catch(function (err) {
      return { cancelled: false, ok: false, error: settingsError(err) };
    });
}

// ── API key pool ────────────────────────────────────────────────────────────
// The pool lives in prefs (`apiKeyPool`, active id in `activeApiKeyId`). Every
// entry keeps its `apiKey` in the store; nothing in this block returns one.
// Answers carry a masked preview and `hasKey` only. A save is a read-modify-
// write by id, so an edit that does not re-enter a key keeps the stored one and
// a pool is never written with keys erased.
//
// The whole array is validated before any write: bounded length, unique ids,
// known fields only, and no prototype keys. The panel is not trusted for any
// of this; an operation that would store something malformed is refused here,
// before `prefs:set` exists.
var SETTINGS_POOL_MAX = 50;
var SETTINGS_POOL_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
var SETTINGS_POOL_ENTRY_FIELDS = [
  "id", "label", "apiKey", "baseUrl", "enabled", "exhausted", "addedAt", "models",
];
var SETTINGS_BASE_URL_RE = /^https?:\/\/[^\s]+$/i;
var SETTINGS_POOL_ID_SEQ = 0;
// Serialises read-modify-write operations so two quick clicks cannot both
// start from the same snapshot and erase each other's change.
var settingsPoolChain = Promise.resolve();

/** Last four characters only, and only for a key long enough for that to be a
 *  preview rather than most of the secret. */
function settingsMaskedKey(key) {
  if (typeof key !== "string" || !key) return "";
  var tail = key.length >= 8 ? key.slice(-4) : "";
  return tail ? "••••" + tail : "••••";
}

function settingsCleanLabel(value) {
  return settingsText(value, 80).replace(/[\u0000-\u001F\u007F]/g, "").trim();
}

/** One stored entry, copied field by field into a fresh object. Unknown keys
 *  never travel into the copy, so no value can reach a prototype slot. */
function settingsStoredPool(raw) {
  // Absent is an empty pool and safe to add to. `null` is not: the main
  // `prefs:get` handler answers a failed read with null, and treating that as
  // empty on a write would save a one-entry pool over the user's keys.
  if (raw === undefined) return { ok: true, entries: [] };
  if (!Array.isArray(raw) || raw.length > SETTINGS_POOL_MAX) return { ok: false };
  var entries = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var row = raw[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) return { ok: false };
    var names = Object.keys(row);
    for (var k = 0; k < names.length; k++) {
      var name = names[k];
      if (name === "__proto__" || name === "constructor" || name === "prototype") {
        return { ok: false };
      }
      if (SETTINGS_POOL_ENTRY_FIELDS.indexOf(name) === -1) return { ok: false };
    }
    var id = typeof row.id === "string" ? row.id.trim() : "";
    if (!SETTINGS_POOL_ID_RE.test(id) || seen[id]) return { ok: false };
    seen[id] = true;
    var entry = {
      id: id,
      label: settingsCleanLabel(row.label) || id,
      enabled: row.enabled === true,
      exhausted: row.exhausted === true,
      addedAt: typeof row.addedAt === "number" && Number.isFinite(row.addedAt)
        ? row.addedAt : Date.now(),
    };
    if (typeof row.apiKey === "string" && row.apiKey) entry.apiKey = row.apiKey;
    var baseUrl = settingsText(row.baseUrl, 300);
    if (baseUrl) entry.baseUrl = baseUrl;
    // `models` is the key's own catalogue, read by the renderer's pickers. It
    // is not shown here, but a pool edit must not erase it.
    if (Array.isArray(row.models)) {
      var models = [];
      for (var m = 0; m < row.models.length && models.length < 200; m++) {
        var item = row.models[m];
        if (!item || typeof item !== "object") continue;
        var modelId = settingsText(item.id, 120);
        if (!modelId) continue;
        models.push({ id: modelId, name: settingsText(item.name, 160) || modelId });
      }
      if (models.length) entry.models = models;
    }
    entries.push(entry);
  }
  return { ok: true, entries: entries };
}

/** The bridge's view of one entry: no key, only a preview and presence. */
function settingsPoolEntryForDisplay(entry) {
  var hasKey = typeof entry.apiKey === "string" && !!entry.apiKey;
  return {
    id: entry.id,
    label: entry.label,
    baseUrl: entry.baseUrl || "",
    enabled: entry.enabled === true,
    exhausted: entry.exhausted === true,
    hasKey: hasKey,
    masked: hasKey ? settingsMaskedKey(entry.apiKey) : "",
  };
}

function settingsPoolDisplay(entries, activeId) {
  var ids = Object.create(null);
  var pool = [];
  for (var i = 0; i < entries.length; i++) {
    ids[entries[i].id] = true;
    pool.push(settingsPoolEntryForDisplay(entries[i]));
  }
  return {
    ok: true,
    pool: pool,
    activeId: typeof activeId === "string" && ids[activeId] ? activeId : "",
  };
}

function settingsReadPoolAndActive() {
  return Promise.all([
    // No catch: a failed pool read must abort the operation. Defaulting it to
    // an empty array and then writing would erase every stored key.
    ipcRenderer.invoke("prefs:get", "apiKeyPool"),
    ipcRenderer.invoke("prefs:get", "activeApiKeyId").catch(function () { return null; }),
  ]);
}

function settingsPoolAnswer() {
  return settingsReadPoolAndActive().then(function (pair) {
    var parsed = settingsStoredPool(pair[0]);
    if (!parsed.ok) return { ok: false, code: "invalid", error: "stored key pool is malformed" };
    return settingsPoolDisplay(parsed.entries, pair[1]);
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

/**
 * Read-modify-write the pool. `mutator(entries, activeId)` returns either a
 * refusal `{ ok:false, code }` (nothing is written) or
 * `{ entries, setActive?, clearActive? }`. The answer is re-read from the
 * store, so the panel reconciles with what is actually saved.
 */
function settingsPoolWrite(mutator) {
  var task = function () {
    return settingsReadPoolAndActive().then(function (pair) {
      var parsed = settingsStoredPool(pair[0]);
      if (!parsed.ok) return { ok: false, code: "invalid", error: "stored key pool is malformed" };
      var activeId = typeof pair[1] === "string" ? pair[1] : "";
      var changed = mutator(parsed.entries, activeId);
      if (!changed || !Array.isArray(changed.entries)) return changed || { ok: false, code: "failed" };
      // A rejected write is a failure, not an empty success: re-reading would
      // otherwise report the old pool as if this call had saved the change.
      return ipcRenderer.invoke("prefs:set", "apiKeyPool", changed.entries)
        .then(function () {
          if (changed.clearActive) return ipcRenderer.invoke("prefs:set", "activeApiKeyId", null);
          if (typeof changed.setActive === "string") {
            return ipcRenderer.invoke("prefs:set", "activeApiKeyId", changed.setActive);
          }
          return null;
        })
        .then(function () {
          return settingsPoolAnswer();
        })
        .catch(function (err) {
          return { ok: false, code: "failed", error: settingsError(err) };
        });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
  };
  settingsPoolChain = settingsPoolChain.then(task, task);
  return settingsPoolChain;
}

function settingsAddApiKey(args) {
  var record = args && typeof args === "object" ? args : {};
  var apiKey = settingsText(record.apiKey, 512);
  if (!apiKey) return Promise.resolve({ ok: false, code: "empty" });
  if (!SETTINGS_KEY_RE.test(apiKey)) return Promise.resolve({ ok: false, code: "invalid" });
  var baseUrl = settingsText(record.baseUrl, 300);
  if (baseUrl && !SETTINGS_BASE_URL_RE.test(baseUrl)) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  var label = settingsCleanLabel(record.label);
  var addedId = "";
  return settingsPoolWrite(function (entries) {
    if (entries.length >= SETTINGS_POOL_MAX) return { ok: false, code: "limit" };
    SETTINGS_POOL_ID_SEQ += 1;
    var id = "key-" + Date.now() + "-" + SETTINGS_POOL_ID_SEQ;
    var entry = {
      id: id,
      label: label || "Key " + (entries.length + 1),
      apiKey: apiKey,
      enabled: true,
      exhausted: false,
      addedAt: Date.now(),
    };
    if (baseUrl) entry.baseUrl = baseUrl;
    entries.push(entry);
    addedId = id;
    return { entries: entries };
  }).then(function (answer) {
    if (answer && answer.ok === true) answer.addedId = addedId;
    return answer;
  });
}

function settingsUpdateApiKey(args) {
  var record = args && typeof args === "object" ? args : {};
  var id = typeof record.id === "string" ? record.id.trim() : "";
  if (!SETTINGS_POOL_ID_RE.test(id)) return Promise.resolve({ ok: false, code: "invalid" });
  var baseUrl = record.baseUrl === undefined ? undefined : settingsText(record.baseUrl, 300);
  if (baseUrl && !SETTINGS_BASE_URL_RE.test(baseUrl)) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  // An empty key field means "keep the stored key": the edit form never shows
  // the saved secret, so an empty box is the ordinary case, not a deletion.
  var apiKey = settingsText(record.apiKey, 512);
  if (apiKey && !SETTINGS_KEY_RE.test(apiKey)) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  var label = record.label === undefined ? undefined : settingsCleanLabel(record.label);
  return settingsPoolWrite(function (entries) {
    var target = null;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id === id) { target = entries[i]; break; }
    }
    if (!target) return { ok: false, code: "missing" };
    if (label) target.label = label;
    if (baseUrl !== undefined) {
      if (baseUrl) target.baseUrl = baseUrl;
      else delete target.baseUrl;
    }
    if (apiKey) target.apiKey = apiKey;
    return { entries: entries };
  });
}

function settingsSetApiKeyEnabled(args) {
  var record = args && typeof args === "object" ? args : {};
  var id = typeof record.id === "string" ? record.id.trim() : "";
  if (!SETTINGS_POOL_ID_RE.test(id) || typeof record.enabled !== "boolean") {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  return settingsPoolWrite(function (entries) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id !== id) continue;
      entries[i].enabled = record.enabled;
      return { entries: entries };
    }
    return { ok: false, code: "missing" };
  });
}

function settingsDeleteApiKey(args) {
  var record = args && typeof args === "object" ? args : {};
  var id = typeof record.id === "string" ? record.id.trim() : "";
  if (!SETTINGS_POOL_ID_RE.test(id)) return Promise.resolve({ ok: false, code: "invalid" });
  return settingsPoolWrite(function (entries, activeId) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id !== id) continue;
      entries.splice(i, 1);
      return { entries: entries, clearActive: activeId === id };
    }
    return { ok: false, code: "missing" };
  });
}

function settingsResetApiKeyExhausted(args) {
  var record = args && typeof args === "object" ? args : {};
  var id = record.id === undefined ? "" : (typeof record.id === "string" ? record.id.trim() : "");
  if (record.id !== undefined && !SETTINGS_POOL_ID_RE.test(id)) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  return settingsPoolWrite(function (entries) {
    var touched = false;
    for (var i = 0; i < entries.length; i++) {
      if (id && entries[i].id !== id) continue;
      if (entries[i].exhausted === true) touched = true;
      entries[i].exhausted = false;
    }
    if (id && !touched && !entries.some(function (e) { return e.id === id; })) {
      return { ok: false, code: "missing" };
    }
    // Resetting the whole pool also drops the "active" pin, exactly as the
    // renderer's Reset exhausted action does.
    return { entries: entries, clearActive: !id };
  });
}

function settingsSetActiveApiKey(args) {
  var record = args && typeof args === "object" ? args : {};
  var id = typeof record.id === "string" ? record.id.trim() : "";
  if (!SETTINGS_POOL_ID_RE.test(id)) return Promise.resolve({ ok: false, code: "invalid" });
  return settingsPoolWrite(function (entries) {
    var found = entries.some(function (entry) { return entry.id === id; });
    if (!found) return { ok: false, code: "missing" };
    return { entries: entries, setActive: id };
  });
}

// ── Permissions ─────────────────────────────────────────────────────────────
// `config:writeCLISettings` replaces the whole `permissions` object, so this
// block reads the document first and merges the edited fields into what is
// there. Unknown permission keys (a newer CLI's flags) survive; so do every
// other top-level key (env, hooks, model, …), which main's writer preserves.
// The full document never crosses the bridge — only this view.
var SETTINGS_CLI_DEFAULT_MODES = [
  "default", "acceptEdits", "autoEdit", "plan", "dontAsk", "bypassPermissions",
];
var SETTINGS_PERMISSION_RULES_MAX = 200;
var SETTINGS_PERMISSION_RULE_MAX = 400;
var SETTINGS_PERMISSION_FIELDS = ["allow", "deny", "ask", "additionalDirectories"];

function settingsValidRuleList(value) {
  if (!Array.isArray(value) || value.length > SETTINGS_PERMISSION_RULES_MAX) return null;
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return null;
    var rule = value[i].trim();
    if (!rule || rule.length > SETTINGS_PERMISSION_RULE_MAX) return null;
    if (/[\u0000-\u001F\u007F]/.test(rule)) return null;
    if (seen[rule]) continue;
    seen[rule] = true;
    out.push(rule);
  }
  return out;
}

/** Only present, known fields are accepted; anything else is refused before
 *  the IPC call. */
function settingsValidPermissionsPatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  var patch = {};
  for (var i = 0; i < SETTINGS_PERMISSION_FIELDS.length; i++) {
    var field = SETTINGS_PERMISSION_FIELDS[i];
    if (raw[field] === undefined) continue;
    var list = settingsValidRuleList(raw[field]);
    if (!list) return null;
    patch[field] = list;
  }
  if (raw.defaultMode !== undefined) {
    if (typeof raw.defaultMode !== "string" ||
      SETTINGS_CLI_DEFAULT_MODES.indexOf(raw.defaultMode) === -1) return null;
    patch.defaultMode = raw.defaultMode;
  }
  return patch;
}

function settingsPermissionsView(raw) {
  var source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  var view = { allow: [], deny: [], ask: [], additionalDirectories: [], defaultMode: "default" };
  for (var i = 0; i < SETTINGS_PERMISSION_FIELDS.length; i++) {
    var field = SETTINGS_PERMISSION_FIELDS[i];
    var list = settingsValidRuleList(source[field]);
    view[field] = list || [];
  }
  if (SETTINGS_CLI_DEFAULT_MODES.indexOf(source.defaultMode) !== -1) {
    view.defaultMode = source.defaultMode;
  }
  return view;
}

function settingsReadPermissionsDoc() {
  return ipcRenderer.invoke("config:readCLISettings").then(function (doc) {
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      return { ok: false, code: "malformed" };
    }
    if (typeof doc.error === "string" && doc.error) {
      return { ok: false, code: "failed", error: settingsError(doc.error) };
    }
    return { ok: true, doc: doc };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsGetPermissions() {
  return settingsReadPermissionsDoc().then(function (read) {
    if (!read.ok) return read;
    return { ok: true, permissions: settingsPermissionsView(read.doc.permissions) };
  });
}

function settingsSavePermissions(raw) {
  var patch = settingsValidPermissionsPatch(raw);
  if (!patch) return Promise.resolve({ ok: false, code: "invalid" });
  return settingsReadPermissionsDoc().then(function (read) {
    if (!read.ok) return read;
    var current = read.doc.permissions;
    var merged = {};
    if (current && typeof current === "object" && !Array.isArray(current)) {
      var names = Object.keys(current);
      for (var i = 0; i < names.length; i++) {
        var name = names[i];
        if (name === "__proto__" || name === "constructor" || name === "prototype") continue;
        merged[name] = current[name];
      }
    }
    for (var f = 0; f < SETTINGS_PERMISSION_FIELDS.length; f++) {
      var field = SETTINGS_PERMISSION_FIELDS[f];
      if (patch[field] !== undefined) merged[field] = patch[field];
    }
    if (patch.defaultMode !== undefined) merged.defaultMode = patch.defaultMode;

    return ipcRenderer.invoke("config:writeCLISettings", { permissions: merged })
      .then(function (result) {
        if (result && typeof result === "object" && typeof result.error === "string" && result.error) {
          return { ok: false, code: "failed", error: settingsError(result.error) };
        }
        if (result && result.success === false) {
          return { ok: false, code: "failed" };
        }
        // The answer is read back from disk, not echoed from the request.
        return settingsGetPermissions();
      }).catch(function (err) {
        return { ok: false, code: "failed", error: settingsError(err) };
      });
  });
}

// ── Folders the file-system gate may read ───────────────────────────────────
// There is deliberately no renderer channel that adds a root. A grant is the
// answer to an OS dialog, recorded in main. This bridge can only ask for that
// dialog and then report the list main returned.
function settingsSanitizeFolders(list) {
  if (!Array.isArray(list)) return null;
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < list.length; i++) {
    if (typeof list[i] !== "string") return null;
    var dir = list[i].trim();
    if (!dir || dir.length > 1000 || dir.indexOf("\0") !== -1) continue;
    var key = dir.replace(/[\\/]+$/, "").toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    out.push(dir);
    if (out.length >= 100) break;
  }
  return out;
}

function settingsFolderListed(folders, picked) {
  var needle = picked.replace(/[\\/]+$/, "").toLowerCase();
  for (var i = 0; i < folders.length; i++) {
    if (folders[i].replace(/[\\/]+$/, "").toLowerCase() === needle) return true;
  }
  return false;
}

function settingsGetAllowedFolders() {
  return ipcRenderer.invoke("folders:allowed").then(function (list) {
    var folders = settingsSanitizeFolders(list);
    if (!folders) return { ok: false, code: "malformed" };
    return { ok: true, folders: folders };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsForgetAllowedFolder(dir) {
  var target = settingsText(dir, 1000);
  if (!target || target.indexOf("\0") !== -1) {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  return ipcRenderer.invoke("folders:forget", { dir: target }).then(function (result) {
    var folders = settingsSanitizeFolders(result && result.folders);
    if (!folders) return { ok: false, code: "malformed" };
    return { ok: true, forgotten: !!result && result.forgotten === true, folders: folders };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsGrantAllowedFolder() {
  return ipcRenderer.invoke("fs:showOpenDialog").then(function (picked) {
    var chosen = typeof picked === "string" ? settingsText(picked, 1000) : "";
    return settingsGetAllowedFolders().then(function (read) {
      if (!read.ok) {
        return {
          ok: false, cancelled: !chosen, picked: chosen,
          added: false, folders: [], error: read.error,
        };
      }
      // "Added" is only what the list main returned says. The dialog's path
      // alone is not evidence a root was recorded.
      return {
        ok: true,
        cancelled: !chosen,
        picked: chosen,
        added: !!chosen && settingsFolderListed(read.folders, chosen),
        folders: read.folders,
      };
    });
  }).catch(function (err) {
    return { ok: false, cancelled: false, picked: "", added: false, folders: [], error: settingsError(err) };
  });
}

// ── Plugins ─────────────────────────────────────────────────────────────────
// The list is `~/.claude/plugins.json`. Writes are a name + a boolean, and
// every answer ends with a re-read of the list, so the panel never reports a
// change the registry did not record. A local install is a path the OS folder
// dialog returned in this same call; no renderer-supplied path is accepted,
// which is what makes "grant only through the dialog" true here rather than a
// convention the panel is trusted to follow.
var SETTINGS_PLUGIN_NAME_MAX = 200;
// The same conservative spec main validates, repeated here so an invalid name
// never leaves this process. Main still decides.
var SETTINGS_NPM_SPEC_SOURCE = "^(?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._-]*)?$";
var SETTINGS_NPM_SPEC_RE = new RegExp(SETTINGS_NPM_SPEC_SOURCE);
var SETTINGS_NPM_ALLOWED_RE = /^[@A-Za-z0-9._\/-]+$/;
var SETTINGS_NPM_SPEC_MAX = 214;

function settingsNpmSpec(value) {
  if (typeof value !== "string") return { ok: false, reason: "empty" };
  var raw = value.trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (raw.length > SETTINGS_NPM_SPEC_MAX) return { ok: false, reason: "too_long" };
  if (/^[A-Za-z]:[\\/]/.test(raw) || /^(?:\\\\|\/\/)/.test(raw) ||
    raw.charAt(0) === "/" || raw.charAt(0) === "~") {
    return { ok: false, reason: "absolute_path" };
  }
  if (raw.charAt(0) === "-") return { ok: false, reason: "leading_dash" };
  if (raw.indexOf("..") !== -1) return { ok: false, reason: "path_traversal" };
  if (/\s/.test(raw)) return { ok: false, reason: "whitespace" };
  if (!SETTINGS_NPM_ALLOWED_RE.test(raw)) return { ok: false, reason: "invalid_chars" };
  if (!SETTINGS_NPM_SPEC_RE.test(raw)) return { ok: false, reason: "invalid_shape" };
  var at = raw.lastIndexOf("@");
  var packageName = at > 0 ? raw.slice(0, at) : raw;
  var version = at > 0 ? raw.slice(at + 1) : "";
  if (!packageName || (at > 0 && !version)) return { ok: false, reason: "invalid_shape" };
  return { ok: true, spec: raw, packageName: packageName, version: at > 0 ? version : null };
}

function settingsPluginName(value) {
  var name = settingsText(value, SETTINGS_PLUGIN_NAME_MAX);
  if (!name || /[\u0000-\u001F\u007F]/.test(name)) return "";
  return name;
}

function settingsPluginRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  var name = settingsPluginName(row.name);
  if (!name) return null;
  return {
    name: name,
    version: settingsText(row.version, 80),
    source: settingsText(row.source, 1000),
    enabled: row.enabled === true,
    description: settingsText(row.description, 500),
    installDate: settingsText(row.installDate, 80),
    mcpCount: row.mcpServers && typeof row.mcpServers === "object"
      ? Object.keys(row.mcpServers).length : 0,
    hooksCount: row.hooks && typeof row.hooks === "object"
      ? Object.keys(row.hooks).length : 0,
  };
}

function settingsPluginRows(raw) {
  if (!Array.isArray(raw)) return null;
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var row = settingsPluginRow(raw[i]);
    if (!row || seen[row.name]) continue;
    seen[row.name] = true;
    out.push(row);
    if (out.length >= 200) break;
  }
  return out;
}

function settingsPluginListAnswer() {
  return ipcRenderer.invoke("plugin:list").then(function (rows) {
    var plugins = settingsPluginRows(rows);
    if (!plugins) return { ok: false, code: "malformed" };
    return { ok: true, plugins: plugins };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsPluginSetEnabled(name, enabled) {
  var plugin = settingsPluginName(name);
  if (!plugin || typeof enabled !== "boolean") {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  return ipcRenderer.invoke("plugin:setEnabled", { name: plugin, enabled: enabled })
    .then(function () {
      return settingsPluginListAnswer();
    }).then(function (answer) {
      if (!answer.ok) return answer;
      var found = null;
      for (var i = 0; i < answer.plugins.length; i++) {
        if (answer.plugins[i].name === plugin) { found = answer.plugins[i]; break; }
      }
      return {
        ok: true,
        confirmed: !!found && found.enabled === enabled,
        plugins: answer.plugins,
      };
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsPluginUninstall(name) {
  var plugin = settingsPluginName(name);
  if (!plugin) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("plugin:uninstall", { name: plugin })
    .then(function () {
      return settingsPluginListAnswer();
    }).then(function (answer) {
      if (!answer.ok) return answer;
      var stillThere = false;
      for (var i = 0; i < answer.plugins.length; i++) {
        if (answer.plugins[i].name === plugin) { stillThere = true; break; }
      }
      return { ok: true, confirmed: !stillThere, plugins: answer.plugins };
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsNpmResult(raw) {
  var source = raw && typeof raw === "object" ? raw : {};
  var plugin = source.plugin && typeof source.plugin === "object" ? source.plugin : null;
  var name = plugin ? settingsPluginName(plugin.name) : "";
  return {
    ok: source.ok === true,
    pluginName: name,
    version: plugin ? settingsText(plugin.version, 80) : "",
    source: plugin ? settingsText(plugin.source, 1000) : "",
    reason: settingsText(source.reason, 80),
    detail: settingsText(source.detail, 500),
  };
}

function settingsPluginInstallNpm(spec) {
  var checked = settingsNpmSpec(spec);
  if (!checked.ok) {
    return Promise.resolve({ ok: false, code: "invalid", reason: checked.reason });
  }
  return ipcRenderer.invoke("plugin:install:npm", { packageName: checked.spec })
    .then(function (raw) {
      var result = settingsNpmResult(raw);
      return settingsPluginListAnswer().then(function (answer) {
        if (!answer.ok) return answer;
        var confirmed = false;
        if (result.ok && result.pluginName) {
          for (var i = 0; i < answer.plugins.length; i++) {
            // An npm install is recorded as `npm:<spec>`; a same-named local
            // plugin is not evidence this install landed.
            if (answer.plugins[i].name === result.pluginName &&
              answer.plugins[i].source.indexOf("npm:") === 0) {
              confirmed = true;
              break;
            }
          }
        }
        return { ok: true, result: result, confirmed: confirmed, plugins: answer.plugins };
      });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsPluginInstallLocal() {
  // The dialog is the grant. A picked path is handed straight to the registry
  // channel; nothing the page says can substitute for it.
  return ipcRenderer.invoke("fs:showOpenDialog").then(function (picked) {
    var folder = settingsText(picked, 1000);
    if (!folder || folder.indexOf("\0") !== -1) {
      return { ok: true, cancelled: true, picked: "", plugins: [] };
    }
    return ipcRenderer.invoke("plugin:registerLocal", { pluginPath: folder })
      .then(function (raw) {
        var refused = raw && typeof raw === "object" && raw.success === false;
        var plugin = !refused && raw && typeof raw === "object" ? settingsPluginRow(raw) : null;
        return settingsPluginListAnswer().then(function (answer) {
          if (!answer.ok) return answer;
          var confirmed = !!plugin && (function () {
            for (var i = 0; i < answer.plugins.length; i++) {
              if (answer.plugins[i].name === plugin.name &&
                answer.plugins[i].source.indexOf("local:") === 0) return true;
            }
            return false;
          })();
          return {
            ok: true,
            cancelled: false,
            picked: folder,
            refused: refused,
            confirmed: confirmed,
            pluginName: plugin ? plugin.name : "",
            error: refused ? settingsText(raw.error, 300) : "",
            plugins: answer.plugins,
          };
        });
      }).catch(function (err) {
        return { ok: false, cancelled: false, picked: folder, plugins: [], error: settingsError(err) };
      });
  }).catch(function (err) {
    return { ok: false, cancelled: false, picked: "", plugins: [], error: settingsError(err) };
  });
}

function settingsNavRows(raw) {
  if (!Array.isArray(raw)) return null;
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var row = raw[i];
    if (!row || typeof row !== "object") continue;
    var manifest = row.manifest && typeof row.manifest === "object" ? row.manifest : {};
    var id = settingsText(manifest.id, 200);
    if (!id || seen[id]) continue;
    seen[id] = true;
    out.push({ id: id, dirPath: settingsText(row.dirPath, 1000) });
    if (out.length >= 200) break;
  }
  return out;
}

function settingsPluginNavList() {
  return ipcRenderer.invoke("plugin:nav:list").then(function (rows) {
    var plugins = settingsNavRows(rows);
    if (!plugins) return { ok: false, code: "malformed" };
    return { ok: true, plugins: plugins };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsPluginNavReload() {
  return ipcRenderer.invoke("plugin:nav:reload").then(function (rows) {
    var plugins = settingsNavRows(rows);
    if (!plugins) return { ok: false, code: "malformed" };
    return { ok: true, plugins: plugins };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

// ── MCP ─────────────────────────────────────────────────────────────────────
// The config carries credentials in `env` and `headers`; main redacts every
// value to `***` and this block reads only the key names. No value is copied
// into an answer, so there is nothing for the panel (or its logs) to leak.
var SETTINGS_MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var SETTINGS_MCP_TYPES = ["stdio", "http", "sse"];
var SETTINGS_SECRET_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;

function settingsSecretKeyNames(map) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return [];
  var names = Object.keys(map);
  var out = [];
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    if (!SETTINGS_SECRET_KEY_RE.test(name)) continue;
    out.push(name);
    if (out.length >= 50) break;
  }
  return out;
}

function settingsMcpStringList(value) {
  if (!Array.isArray(value)) return undefined;
  var out = [];
  for (var i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return undefined;
    out.push(settingsText(value[i], 500));
    if (out.length >= 32) break;
  }
  return out;
}

function settingsMcpServer(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  var name = settingsText(row.name, 200);
  if (!name || /[\u0000-\u001F\u007F]/.test(name)) return null;
  var type = row.type === "http" || row.type === "sse" ? row.type : "stdio";
  var args = settingsMcpStringList(row.args);
  return {
    name: name,
    type: type,
    command: settingsText(row.command, 500),
    args: args || [],
    url: settingsText(row.url, 2000),
    disabled: row.disabled === true,
    envKeys: settingsSecretKeyNames(row.env || row.envKeys),
    headerKeys: settingsSecretKeyNames(row.headers || row.headerKeys),
  };
}

function settingsMcpServers(raw) {
  if (!Array.isArray(raw)) return null;
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var row = settingsMcpServer(raw[i]);
    if (!row || seen[row.name]) continue;
    seen[row.name] = true;
    out.push(row);
    if (out.length >= 200) break;
  }
  return out;
}

function settingsMcpList() {
  return ipcRenderer.invoke("mcp:readConfig").then(function (cfg) {
    if (!cfg || typeof cfg !== "object") throw new Error("no config");
    var servers = settingsMcpServers(cfg.servers);
    if (!servers) throw new Error("no servers");
    return {
      ok: true,
      engine: settingsText(cfg.engine, 40),
      path: settingsText(cfg.path, 1000),
      format: settingsText(cfg.format, 20),
      scope: settingsText(cfg.scope, 20),
      servers: servers,
    };
  }).catch(function () {
    // `mcp:list` already omits env/headers. The engine and path still come from
    // the info channel; a failed info read leaves them blank, never guessed.
    return ipcRenderer.invoke("mcp:list").then(function (rows) {
      var servers = settingsMcpServers(rows);
      if (!servers) return { ok: false, code: "malformed" };
      return settingsMcpConfigInfo().then(function (info) {
        return {
          ok: true,
          engine: info && info.ok === true ? info.engine : "",
          path: info && info.ok === true ? info.path : "",
          format: info && info.ok === true ? info.format : "",
          scope: info && info.ok === true ? info.scope : "",
          servers: servers,
        };
      });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
  });
}

function settingsMcpConfigInfo() {
  return ipcRenderer.invoke("mcp:configInfo").then(function (info) {
    if (!info || typeof info !== "object") return { ok: false, code: "malformed" };
    return {
      ok: true,
      engine: settingsText(info.engine, 40),
      path: settingsText(info.path, 1000),
      format: settingsText(info.format, 20),
      scope: settingsText(info.scope, 20),
    };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsMcpRuntimeStatus() {
  return ipcRenderer.invoke("mcp:runtimeStatus").then(function (raw) {
    var startup = raw && typeof raw === "object" && Array.isArray(raw.startup) ? raw.startup : [];
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < startup.length; i++) {
      var row = startup[i];
      if (!row || typeof row !== "object") continue;
      var name = settingsText(row.serverName, 200);
      var status = row.status;
      if (!name || seen[name]) continue;
      if (status !== "starting" && status !== "ready" &&
        status !== "failed" && status !== "cancelled") continue;
      seen[name] = true;
      out.push({
        serverName: name,
        status: status,
        failureReason: settingsText(row.failureReason, 120),
      });
      if (out.length >= 200) break;
    }
    // Engine error text is deliberately omitted: it can quote a URL or a
    // header the server was given, and this panel never echoes credentials.
    return { ok: true, startup: out };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function settingsNoPrototypeKeys(object) {
  var keys = Object.keys(object);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i] === "__proto__" || keys[i] === "constructor" || keys[i] === "prototype") {
      return false;
    }
  }
  return true;
}

function settingsJsonSafe(value, depth, seen) {
  if (depth > 4) return false;
  if (value === null) return true;
  var kind = typeof value;
  if (kind === "string") return value.length <= 4000;
  if (kind === "boolean") return true;
  if (kind === "number") return isFinite(value);
  if (kind !== "object") return false;
  if (seen.indexOf(value) !== -1) return false;
  seen.push(value);
  var ok = true;
  if (Array.isArray(value)) {
    if (value.length > 64) ok = false;
    for (var i = 0; ok && i < value.length; i++) {
      if (!settingsJsonSafe(value[i], depth + 1, seen)) ok = false;
    }
  } else {
    if (!settingsNoPrototypeKeys(value)) ok = false;
    var keys = Object.keys(value);
    if (keys.length > 64) ok = false;
    for (var j = 0; ok && j < keys.length; j++) {
      if (keys[j].length > 100) { ok = false; break; }
      if (!settingsJsonSafe(value[keys[j]], depth + 1, seen)) ok = false;
    }
  }
  seen.pop();
  return ok;
}

function settingsMcpEnvMap(value) {
  if (!settingsPlainObject(value)) return null;
  if (!settingsNoPrototypeKeys(value)) return null;
  var keys = Object.keys(value);
  if (keys.length > 50) return null;
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!SETTINGS_SECRET_KEY_RE.test(key)) return null;
    if (typeof value[key] !== "string" || value[key].length > 2000) return null;
    out[key] = value[key];
  }
  return out;
}

function settingsMcpConfig(value) {
  if (!settingsPlainObject(value)) return null;
  if (!settingsNoPrototypeKeys(value)) return null;
  if (!settingsJsonSafe(value, 0, [])) return null;
  var allowed = {
    type: true, command: true, args: true, url: true,
    disabled: true, env: true, headers: true,
  };
  var keys = Object.keys(value);
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    if (!allowed[keys[i]]) return null;
  }
  if (value.type !== undefined) {
    if (SETTINGS_MCP_TYPES.indexOf(value.type) === -1) return null;
    out.type = value.type;
  }
  if (value.command !== undefined) {
    if (typeof value.command !== "string" || value.command.length > 500) return null;
    out.command = value.command.trim();
  }
  if (value.args !== undefined) {
    var args = settingsMcpStringList(value.args);
    if (!args) return null;
    out.args = args;
  }
  if (value.url !== undefined) {
    if (typeof value.url !== "string" || value.url.length > 2000) return null;
    out.url = value.url.trim();
  }
  if (value.disabled !== undefined) {
    if (typeof value.disabled !== "boolean") return null;
    out.disabled = value.disabled;
  }
  if (value.env !== undefined) {
    var env = settingsMcpEnvMap(value.env);
    if (!env) return null;
    out.env = env;
  }
  if (value.headers !== undefined) {
    var headers = settingsMcpEnvMap(value.headers);
    if (!headers) return null;
    out.headers = headers;
  }
  return out;
}

function settingsMcpAdd(name, type, config) {
  var serverName = typeof name === "string" ? name.trim() : "";
  if (!SETTINGS_MCP_NAME_RE.test(serverName)) return Promise.resolve({ ok: false, code: "invalid" });
  if (SETTINGS_MCP_TYPES.indexOf(type) === -1) return Promise.resolve({ ok: false, code: "invalid" });
  var clean = settingsMcpConfig(config);
  if (!clean) return Promise.resolve({ ok: false, code: "invalid" });
  clean.type = type;
  if (type === "stdio") {
    if (!clean.command) return Promise.resolve({ ok: false, code: "invalid" });
    delete clean.url;
  } else {
    if (!clean.url || !/^https?:\/\/[^\s]+$/i.test(clean.url)) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    delete clean.command;
    delete clean.args;
  }
  return ipcRenderer.invoke("mcp:add", { name: serverName, type: type, config: clean })
    .then(function (raw) {
      var answered = raw && typeof raw === "object" ? raw : {};
      var success = answered.success === true;
      return settingsMcpList().then(function (read) {
        if (!read.ok) {
          return { ok: false, code: "failed", error: read.error || "" };
        }
        var found = null;
        for (var i = 0; i < read.servers.length; i++) {
          if (read.servers[i].name === serverName) { found = read.servers[i]; break; }
        }
        return {
          ok: true,
          success: success,
          confirmed: !!found && found.type === type && found.disabled === false,
          error: success ? "" : settingsText(answered.error, 300),
          servers: read.servers,
          engine: read.engine,
          path: read.path,
          format: read.format,
          scope: read.scope,
        };
      });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsMcpSetEnabled(name, enabled) {
  var serverName = typeof name === "string" ? name.trim() : "";
  if (!serverName || serverName.length > 200 || typeof enabled !== "boolean") {
    return Promise.resolve({ ok: false, code: "invalid" });
  }
  return ipcRenderer.invoke("mcp:setEnabled", { serverName: serverName, enabled: enabled })
    .then(function (raw) {
      var answered = raw && typeof raw === "object" ? raw : {};
      var success = answered.success === true;
      return settingsMcpList().then(function (read) {
        if (!read.ok) return { ok: false, code: "failed", error: read.error || "" };
        var found = null;
        for (var i = 0; i < read.servers.length; i++) {
          if (read.servers[i].name === serverName) { found = read.servers[i]; break; }
        }
        return {
          ok: true,
          success: success,
          confirmed: !!found && found.disabled === !enabled,
          error: success ? "" : settingsText(answered.error, 300),
          servers: read.servers,
          engine: read.engine,
          path: read.path,
          format: read.format,
          scope: read.scope,
        };
      });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsMcpRemove(name) {
  var serverName = typeof name === "string" ? name.trim() : "";
  if (!serverName || serverName.length > 200) return Promise.resolve({ ok: false, code: "invalid" });
  return ipcRenderer.invoke("mcp:remove", { name: serverName })
    .then(function (raw) {
      var answered = raw && typeof raw === "object" ? raw : {};
      var success = answered.success === true;
      return settingsMcpList().then(function (read) {
        if (!read.ok) return { ok: false, code: "failed", error: read.error || "" };
        var stillThere = false;
        for (var i = 0; i < read.servers.length; i++) {
          if (read.servers[i].name === serverName) { stillThere = true; break; }
        }
        return {
          ok: true,
          success: success,
          confirmed: !stillThere,
          error: success ? "" : settingsText(answered.error, 300),
          servers: read.servers,
          engine: read.engine,
          path: read.path,
          format: read.format,
          scope: read.scope,
        };
      });
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

function settingsMcpReload() {
  return ipcRenderer.invoke("mcp:reload").then(function (raw) {
    var answered = raw && typeof raw === "object" ? raw : {};
    if (answered.success === true) return { ok: true };
    if (answered.code === "no_engine") return { ok: false, code: "no_engine" };
    return { ok: false, code: "failed", error: settingsText(answered.error, 300) };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

// ── Text snippets ───────────────────────────────────────────────────────────
// One whole-document validator. The composer expands `::(\w*)$`, so a keyword
// must be 1–32 word characters; the list is capped at 50 and content at 4000.
// Unknown fields on a snippet are preserved (a future field must survive an
// edit made here), but every value is JSON-safe, bounded and free of
// prototype keys before it is written.
var SETTINGS_SNIPPET_LIMIT = 50;
var SETTINGS_SNIPPET_KEYWORD_MAX = 32;
var SETTINGS_SNIPPET_CONTENT_MAX = 4000;
// Ids are local keys, not paths; a legacy restore may carry any printable
// spelling. Bound the length and refuse control characters, nothing more.
var SETTINGS_SNIPPET_ID_RE = /^[^\u0000-\u001F\u007F]{1,100}$/;
var SETTINGS_SNIPPET_KEYWORD_RE = /^[A-Za-z0-9_]{1,32}$/;

function settingsSnippetKeyword(value) {
  return typeof value === "string" ? value.replace(/\s+/g, "").trim() : "";
}

function settingsCanonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    var parts = [];
    for (var i = 0; i < value.length; i++) parts.push(settingsCanonical(value[i]));
    return "[" + parts.join(",") + "]";
  }
  var keys = Object.keys(value).sort();
  var pairs = [];
  for (var j = 0; j < keys.length; j++) {
    pairs.push(JSON.stringify(keys[j]) + ":" + settingsCanonical(value[keys[j]]));
  }
  return "{" + pairs.join(",") + "}";
}

function settingsSnippetDocument(raw) {
  if (!Array.isArray(raw)) return { ok: false, code: "malformed" };
  if (raw.length > SETTINGS_SNIPPET_LIMIT) return { ok: false, code: "limit" };
  var out = [];
  var ids = Object.create(null);
  var keywords = Object.create(null);
  for (var i = 0; i < raw.length; i++) {
    var row = raw[i];
    if (!settingsPlainObject(row)) return { ok: false, code: "malformed", index: i };
    if (!settingsNoPrototypeKeys(row)) return { ok: false, code: "malformed", index: i };
    if (!settingsJsonSafe(row, 0, [])) return { ok: false, code: "malformed", index: i };
    var id = typeof row.id === "string" ? row.id.trim() : "";
    if (!SETTINGS_SNIPPET_ID_RE.test(id) || ids[id]) {
      return { ok: false, code: "malformed", index: i };
    }
    ids[id] = true;
    var keyword = settingsSnippetKeyword(row.keyword);
    if (!keyword) return { ok: false, code: "keyword_empty", index: i };
    if (keyword.length > SETTINGS_SNIPPET_KEYWORD_MAX) {
      return { ok: false, code: "keyword_too_long", index: i };
    }
    if (!SETTINGS_SNIPPET_KEYWORD_RE.test(keyword)) {
      return { ok: false, code: "keyword_invalid", index: i };
    }
    var lower = keyword.toLowerCase();
    if (keywords[lower]) return { ok: false, code: "keyword_duplicate", index: i };
    keywords[lower] = true;
    var content = typeof row.content === "string" ? row.content.trim() : "";
    if (!content) return { ok: false, code: "content_empty", index: i };
    if (content.length > SETTINGS_SNIPPET_CONTENT_MAX) {
      return { ok: false, code: "content_too_long", index: i };
    }
    var next = {};
    var keys = Object.keys(row);
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      if (key === "id" || key === "keyword" || key === "content") continue;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      next[key] = row[key];
    }
    next.id = id;
    next.keyword = keyword;
    next.content = content;
    out.push(next);
  }
  return { ok: true, snippets: out };
}

function settingsLoadSnippets() {
  return ipcRenderer.invoke("prefs:get", "textSnippets").then(function (raw) {
    if (raw === undefined || raw === null) return { ok: true, snippets: [] };
    var doc = settingsSnippetDocument(raw);
    if (!doc.ok) return { ok: false, code: "malformed" };
    return { ok: true, snippets: doc.snippets };
  }).catch(function (err) {
    return { ok: false, code: "failed", error: settingsError(err) };
  });
}

function settingsSaveSnippets(list) {
  var doc = settingsSnippetDocument(list);
  if (!doc.ok) return Promise.resolve({ ok: false, code: doc.code });
  return ipcRenderer.invoke("prefs:set", "textSnippets", doc.snippets)
    .then(function () {
      return ipcRenderer.invoke("prefs:get", "textSnippets").catch(function () {
        return undefined;
      });
    }).then(function (stored) {
      // Success is what the store reads back, not what this call sent.
      var back = settingsSnippetDocument(stored);
      if (!back.ok) return { ok: false, code: "unconfirmed" };
      if (settingsCanonical(back.snippets) !== settingsCanonical(doc.snippets)) {
        return { ok: false, code: "unconfirmed" };
      }
      return { ok: true, snippets: back.snippets };
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
}

contextBridge.exposeInMainWorld("settingsPanelAPI", {
  load: () => ipcRenderer.invoke("pet-settings:summary").then(function (summary) {
    return summary && typeof summary === "object" ? summary : {};
  }).catch(function () {
    return {};
  }),
  listModels: (cwd) => settingsListModels(cwd),
  setModel: (value) => settingsSetModel(value),
  setApiKey: (value) => settingsSetApiKey(value),
  chooseFolder: (defaultPath) => settingsChooseFolder(defaultPath),
  setTheme: (value) => settingsSetTheme(value),
  setLanguage: (value) => settingsSetLanguage(value),
  // Whitelisted single-value writes; see settingsSetPref / settingsSetPetPref.
  setPref: (key, value) => settingsSetPref(key, value),
  setPetPref: (key, value) => settingsSetPetPref(key, value),
  // API key pool. Answers are sanitized — no key material crosses the bridge.
  getApiKeyPool: () => settingsPoolAnswer(),
  addApiKey: (args) => settingsAddApiKey(args),
  updateApiKey: (args) => settingsUpdateApiKey(args),
  setApiKeyEnabled: (args) => settingsSetApiKeyEnabled(args),
  deleteApiKey: (args) => settingsDeleteApiKey(args),
  resetApiKeyExhausted: (args) => settingsResetApiKeyExhausted(args),
  setActiveApiKey: (args) => settingsSetActiveApiKey(args),
  // Permissions, merged into the existing CLI settings document.
  getPermissions: () => settingsGetPermissions(),
  savePermissions: (permissions) => settingsSavePermissions(permissions),
  // Allowed folders. Grants only through the OS dialog.
  getAllowedFolders: () => settingsGetAllowedFolders(),
  forgetAllowedFolder: (dir) => settingsForgetAllowedFolder(dir),
  grantAllowedFolder: () => settingsGrantAllowedFolder(),
  // Plugins. Every mutating answer carries the list as re-read afterwards, so
  // the panel reports a change only when the registry recorded it.
  pluginList: () => settingsPluginListAnswer(),
  pluginSetEnabled: (name, enabled) => settingsPluginSetEnabled(name, enabled),
  pluginUninstall: (name) => settingsPluginUninstall(name),
  pluginInstallNpm: (spec) => settingsPluginInstallNpm(spec),
  pluginInstallLocal: () => settingsPluginInstallLocal(),
  pluginNavList: () => settingsPluginNavList(),
  pluginNavReload: () => settingsPluginNavReload(),
  // MCP. Keys only, never values; config info is read-only.
  mcpList: () => settingsMcpList(),
  mcpConfigInfo: () => settingsMcpConfigInfo(),
  mcpRuntimeStatus: () => settingsMcpRuntimeStatus(),
  mcpSetEnabled: (name, enabled) => settingsMcpSetEnabled(name, enabled),
  mcpAdd: (name, type, config) => settingsMcpAdd(name, type, config),
  mcpRemove: (name) => settingsMcpRemove(name),
  mcpReload: () => settingsMcpReload(),
  // Text snippets, validated as one document in both directions.
  loadSnippets: () => settingsLoadSnippets(),
  saveSnippets: (list) => settingsSaveSnippets(list),
});
