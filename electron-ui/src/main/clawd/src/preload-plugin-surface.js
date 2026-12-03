/**
 * preload-plugin-surface.js — the bridge for a standalone nav-plugin window.
 *
 * The window is the plugin's own page in an iframe, but the plugin still talks
 * to the host through the same `postMessage` contract the main window's
 * PluginHostView implements:
 *
 *   aipa:invoke / aipa:response   request/response host capabilities
 *   aipa:ai:event                 streaming generation events
 *   aipa:ai:model                 the host-chosen work model
 *   aipa:theme / aipa:ready       the skin handshake
 *   aipa:toast / aipa:sendPrompt  fire-and-forget host UI actions
 *   aipa:openPlugin / openFolder  navigation and folder hand-offs
 *   aipa:storage:get / set        the host's localStorage pair
 *
 * The page owns the iframe and the message plumbing; this preload owns the
 * capability calls. Two things keep it safe:
 *
 *   1. The method table and its permission are the exact copy of the host's
 *      `INVOKE_METHODS`: a method the plugin's manifest did not declare is
 *      refused here, before any IPC is sent.
 *   2. Main re-checks the same permission on every channel it registers, so a
 *      page that bypasses this gate still cannot reach an undeclared
 *      capability.
 *
 * The plugin id is never taken from the page or the payload. Main answers
 * `plugin-surface:describe` for the sender's window, and every channel below
 * is stamped with that id.
 */
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  if (typeof cb !== "function") return () => {};
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function text(value, max) {
  if (typeof value !== "string") return "";
  var trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function errorMessage(err) {
  return (err instanceof Error ? err.message : String(err || ""))
    .replace(/^Error invoking remote method '[^']+':\s*/, "")
    .replace(/^Error:\s*/, "");
}

/** Lift main's `[code] message` prefix into the response's typed `code`. */
function shapeError(err) {
  var message = errorMessage(err);
  var coded = /^\[([a-z_]+)\]\s*([\s\S]*)$/.exec(message);
  return coded
    ? { ok: false, error: coded[2], code: coded[1] }
    : { ok: false, error: message };
}

function objectPayload(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * The capabilities a plugin can call through `aipa:invoke` — the same table
 * PluginHostView uses. Each entry names the manifest permission and builds the
 * IPC request from the payload using the plugin id main supplied.
 */
var METHODS = {
  "data.get": {
    permission: "storage",
    request: function (id, p) {
      return { channel: "plugin:data:get", args: { pluginId: id, key: text(p && p.key, 80) } };
    },
  },
  "data.set": {
    permission: "storage",
    request: function (id, p) {
      return {
        channel: "plugin:data:set",
        args: { pluginId: id, key: text(p && p.key, 80), value: p && p.value },
      };
    },
  },
  "github.commits": {
    permission: "network",
    request: function (id, p) {
      return { channel: "plugin:github:commits", args: { pluginId: id, args: objectPayload(p) } };
    },
  },
  "fs.scanFolder": {
    permission: "fs",
    request: function (id, p) {
      return { channel: "plugin:fs:scanFolder", args: { pluginId: id, args: objectPayload(p) } };
    },
  },
  "fs.pickFolder": {
    permission: "fs",
    request: function (id, p) {
      return {
        channel: "plugin:fs:pickFolder",
        args: { pluginId: id, title: text(p && p.title, 200) || undefined },
      };
    },
  },
  // `ai.generate` travels on the surface's own relay: the main-window handler
  // streams through the renderer's live window, which does not exist in a
  // pet-only boot. The relay in plugin-surface.js runs the same
  // `startPluginAi` and re-checks the `ai` permission.
  "ai.generate": {
    permission: "ai",
    request: function (id, p) {
      return {
        channel: "plugin-surface:ai:generate",
        args: {
          pluginId: id,
          requestId: text(p && p.requestId, 200),
          prompt: text(p && p.prompt, 200000),
          instructions: text(p && p.instructions, 200000) || undefined,
          model: text(p && p.model, 200) || undefined,
        },
      };
    },
  },
  "ai.abort": {
    permission: "ai",
    request: function (id, p) {
      return {
        channel: "plugin-surface:ai:abort",
        args: { pluginId: id, requestId: text(p && p.requestId, 200) },
      };
    },
  },
  "ai.models": {
    permission: "ai",
    request: function (id) {
      return { channel: "plugin:ai:models", args: { pluginId: id } };
    },
  },
  "ai.model.get": {
    permission: "ai",
    request: function (id) {
      return { channel: "plugin:ai:model:get", args: { pluginId: id } };
    },
  },
  "ai.model.set": {
    permission: "ai",
    request: function (id, p) {
      return {
        channel: "plugin:ai:model:set",
        args: { pluginId: id, model: String(p && p.model != null ? p.model : "") },
      };
    },
  },
  "chat.ask": {
    permission: "chat",
    request: function (id, p) {
      var record = objectPayload(p);
      var args = {
        prompt: text(record.prompt, 200000),
        visible: record.visible === true,
      };
      if (typeof record.sessionId === "string") args.sessionId = record.sessionId;
      if (typeof record.title === "string") args.title = record.title;
      if (typeof record.timeoutMs === "number") args.timeoutMs = record.timeoutMs;
      return { channel: "plugin:chat:ask", args: { pluginId: id, args: args } };
    },
  },
  "automation.create": {
    permission: "schedule",
    request: function (id, p) {
      var record = objectPayload(p);
      var input = {
        name: text(record.name, 200),
        prompt: text(record.prompt, 200000),
        trigger: record.trigger,
      };
      if (typeof record.enabled === "boolean") input.enabled = record.enabled;
      if (typeof record.quietOnSuccess === "boolean") input.quietOnSuccess = record.quietOnSuccess;
      if (typeof record.retryOnFailure === "boolean") input.retryOnFailure = record.retryOnFailure;
      if (typeof record.dailyCostLimitUsd === "number" && Number.isFinite(record.dailyCostLimitUsd)) {
        input.dailyCostLimitUsd = record.dailyCostLimitUsd;
      }
      return { channel: "plugin:automation:create", args: { pluginId: id, input: input } };
    },
  },
  "automation.list": {
    permission: "schedule",
    request: function (id) {
      return { channel: "plugin:automation:list", args: { pluginId: id } };
    },
  },
  "automation.delete": {
    permission: "schedule",
    request: function (id, p) {
      return {
        channel: "plugin:automation:delete",
        args: { pluginId: id, id: text(p && p.id, 200) },
      };
    },
  },
};

// Main answers this for the sender's window. It is the only way this preload
// learns both its plugin id and the manifest permissions, so neither can be
// chosen by the page.
var descriptorPromise = Promise.resolve(ipcRenderer.invoke("plugin-surface:describe"))
  .then(function (descriptor) {
    return descriptor && typeof descriptor === "object" && typeof descriptor.id === "string"
      ? descriptor
      : null;
  })
  .catch(function () { return null; });

function refuse(error, code) {
  return { ok: false, error: error, code: code };
}

function invoke(method, payload) {
  var name = typeof method === "string" ? method : "";
  var spec = Object.prototype.hasOwnProperty.call(METHODS, name) ? METHODS[name] : null;
  if (!spec) return Promise.resolve(refuse("未知的宿主能力：" + name, "unknown_method"));

  return descriptorPromise.then(function (descriptor) {
    if (!descriptor) return refuse("插件窗口未就绪", "unknown_plugin");
    var permissions = Array.isArray(descriptor.permissions) ? descriptor.permissions : [];
    if (permissions.indexOf(spec.permission) === -1) {
      return refuse(
        '插件未声明 "' + spec.permission + '" 权限（plugin.json → permissions）',
        "permission_denied"
      );
    }
    var request;
    try {
      request = spec.request(descriptor.id, payload);
    } catch (err) {
      return refuse(errorMessage(err) || "invalid request", "invalid_request");
    }
    if (!request || !request.channel) return refuse("invalid request", "invalid_request");
    return Promise.resolve(ipcRenderer.invoke(request.channel, request.args))
      .then(function (result) { return { ok: true, result: result }; })
      .catch(shapeError);
  });
}

contextBridge.exposeInMainWorld("pluginSurfaceAPI", {
  // Page infrastructure: the show payload, the reveal handshake and close.
  onShow: (cb) => subscribe("plugin-surface-show", cb),
  ready: () => ipcRenderer.send("plugin-surface-ready"),
  close: () => ipcRenderer.send("plugin-surface-close"),
  // Escape belongs to an open host overlay (the work-model menu) before it
  // belongs to the window. Main keeps this flag synchronously so it can stop
  // the key before the page removes the overlay in the same keystroke.
  overlay: (open) => ipcRenderer.send("plugin-surface-overlay", open === true),
  onDismissOverlay: (cb) => subscribe("plugin-surface-dismiss-overlay", cb),
  // Desktop-widget chrome. Only the host's own page sends these; the channels
  // carry no arguments, so nothing from the plugin frame can reach them.
  onWidgetConfig: (cb) => subscribe("plugin-surface-widget-config", cb),
  widgetMenu: () => ipcRenderer.send("plugin-surface-widget-menu"),
  widgetHover: () => ipcRenderer.send("plugin-surface-widget-hover"),

  // The plugin's host capabilities.
  invoke: invoke,
  onAiEvent: (cb) => subscribe("plugin-surface:ai:event", cb),

  // Host navigation. The id is validated here and again in main; neither the
  // plugin nor a compromised page can name a capability, only a plugin to open.
  openPlugin: (pluginId) => {
    if (typeof pluginId !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(pluginId)) return false;
    ipcRenderer.send("plugin-surface-open-plugin", pluginId);
    return true;
  },
  openFolder: () => descriptorPromise.then(function (descriptor) {
    if (!descriptor) return false;
    return ipcRenderer.invoke("plugin:nav:openFolder", { pluginId: descriptor.id });
  }).catch(function () { return false; }),
});
