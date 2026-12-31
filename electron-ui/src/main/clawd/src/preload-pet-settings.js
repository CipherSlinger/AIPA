/**
 * preload-pet-settings.js — the Settings panel's bridge, split out so two
 * windows can expose it:
 *
 *   - the standalone pet surface window (pet-surface.js), so
 *     `window.settingsPanelAPI` there is byte-for-byte the bridge the panel
 *     has always read;
 *   - the clawd Settings window (settings-window.js), where the panel mounts
 *     as four host tabs next to the pet's own thirteen. That surface already
 *     has `window.settingsAPI` for the fork's tabs; this preload adds the
 *     panel's own vocabulary beside it instead of translating between them,
 *     so the panel module runs unchanged.
 *
 * Both hosts load this file as a SECOND preload script. A sandboxed preload
 * cannot `require()` a sibling file (the module loader only knows "electron"),
 * so the bridge installs itself when the script runs; there is no exported
 * function for another preload to call.
 *
 * The body below is the Settings block that used to sit at the bottom of
 * preload-pet-surface.js, verbatim — same validation, same channels, same
 * answers. Only the function wrapper is new.
 */
const { contextBridge, ipcRenderer } = require("electron");

(function exposeSettingsPanelBridge() {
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
  var SETTINGS_LANGUAGES = ["en", "zh-CN", "zh-TW"];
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
  // refused in this process before any IPC exists — in particular `restrictedFolders`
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
  // (writes clawd-prefs.json and applies the value to the live pet). Everything
  // else goes through the pet's `settings:update` controller: it persists the
  // same file AND runs the live effects (login item, edge re-clamp, topmost,
  // eye tracking, …), which `clawd:setPrefs` does not. `size` uses the pet's
  // legacy S/M/L ids; the summary's P:<num> value is mapped by the panel.
  var SETTINGS_PET_PREF_KEYS = [
    "size", "soundMuted", "openAtLogin",
    // Window & movement (the old Pet tab's switches).
    "keepSizeAcrossDisplays", "gravity", "allowEdgePinning", "disableMiniMode",
    "fullscreenAutoHide", "petAlwaysOnTop", "eyeTrackingEnabled",
    "testReactionsEnabled", "roamConstrainAxis",
    // Startup & system, moved from the fork's General tab into the panel for
    // embedded AIPA (low power idle, sleep block, GPU switch, macOS presence).
    "lowPowerIdleMode", "keepAwakeWhileWorking", "disableHardwareAcceleration",
    "showTray", "showDock",
    // Enum: how often idle activities play.
    "idleActivityFrequency",
  ];
  var SETTINGS_PET_IDLE_BEHAVIORS = ["none", "roam", "activities"];
  var SETTINGS_IDLE_FREQUENCIES = ["low", "medium", "high"];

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
    if (key === "idleActivityFrequency") {
      return typeof value === "string" && SETTINGS_IDLE_FREQUENCIES.indexOf(value) !== -1
        ? value : null;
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

    // openAtLogin is system-backed, and the behaviour switches below need their
    // live effects (edge re-clamp, topmost, eye tracking, …). `clawd:setPrefs`
    // only writes the file, so those keys go through the pet's own
    // `settings:update`: the settings controller persists the same file and runs
    // the effect. `size`/`soundMuted` stay on `clawd:setPrefs`, which already
    // applies them to the live pet.
    if (name !== "size" && name !== "soundMuted") {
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

  // A two-key write: "none" clears both flags, "roam"/"activities" set theirs and
  // clear the other. The controller owns that invariant (the two are mutually
  // exclusive), so this is one command, not two independent booleans.
  function settingsSetPetIdleBehavior(mode) {
    if (SETTINGS_PET_IDLE_BEHAVIORS.indexOf(mode) === -1) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    return ipcRenderer.invoke("settings:command", { action: "setIdleBehavior", payload: { mode: mode } })
      .then(function (result) {
        var ok = !!result && result.status === "ok";
        return Promise.all([
          settingsReadPetPref("freeRoam"),
          settingsReadPetPref("idleActivities"),
        ]).then(function (stored) {
          var roam = stored[0] === true;
          var activities = stored[1] === true;
          var settled = roam ? "roam" : activities ? "activities" : "none";
          if (!ok) {
            return { ok: false, code: "failed", mode: settled, error: settingsError(result && result.message) };
          }
          return { ok: true, mode: settled };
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

  // ── Restricted areas ────────────────────────────────────────────────────────
  // The file-system gate is a deny-list: every path is allowed unless the user
  // adds its folder (or a parent) to the restricted areas. Adding goes through
  // an OS folder dialog in main so the list and the live gate change together;
  // this bridge reads the list, asks for the dialog, and removes an entry.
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

  function settingsGetRestrictedFolders() {
    return ipcRenderer.invoke("folders:restricted").then(function (list) {
      var folders = settingsSanitizeFolders(list);
      if (!folders) return { ok: false, code: "malformed" };
      return { ok: true, folders: folders };
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
  }

  function settingsRemoveRestrictedFolder(dir) {
    var target = settingsText(dir, 1000);
    if (!target || target.indexOf("\0") !== -1) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    return ipcRenderer.invoke("folders:unrestrict", { dir: target }).then(function (result) {
      var folders = settingsSanitizeFolders(result && result.folders);
      if (!folders) return { ok: false, code: "malformed" };
      return { ok: true, removed: !!result && result.removed === true, folders: folders };
    }).catch(function (err) {
      return { ok: false, code: "failed", error: settingsError(err) };
    });
  }

  function settingsAddRestrictedFolder() {
    return ipcRenderer.invoke("folders:restrict-dialog").then(function (result) {
      var folders = settingsSanitizeFolders(result && result.folders);
      if (!folders) return { ok: false, code: "malformed" };
      return {
        ok: true,
        cancelled: !result || result.cancelled === true,
        picked: result && typeof result.dir === "string" ? result.dir : "",
        added: !!result && result.added === true,
        folders: folders,
      };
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
            confirmed: success && !!found && found.type === type && found.disabled === false,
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

  function settingsMcpUpdate(name, patch) {
    var serverName = typeof name === "string" ? name.trim() : "";
    if (!SETTINGS_MCP_NAME_RE.test(serverName)) return Promise.resolve({ ok: false, code: "invalid" });
    var clean = settingsMcpConfig(patch);
    if (!clean) return Promise.resolve({ ok: false, code: "invalid" });
    delete clean.disabled;
    if (clean.type !== undefined && SETTINGS_MCP_TYPES.indexOf(clean.type) === -1) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    // A transport switch must carry its required endpoint in the same patch:
    // the preload cannot see the stored server, and an empty url/command would
    // leave the server unusable.
    if (clean.type === "http" || clean.type === "sse") {
      if (!clean.url || !/^https?:\/\/[^\s]+$/i.test(clean.url)) {
        return Promise.resolve({ ok: false, code: "invalid" });
      }
    } else if (clean.type === "stdio") {
      if (!clean.command) return Promise.resolve({ ok: false, code: "invalid" });
    }
    if (clean.url !== undefined && (!clean.url || !/^https?:\/\/[^\s]+$/i.test(clean.url))) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    if (clean.command !== undefined) {
      if (!clean.command || (clean.type !== undefined && clean.type !== "stdio")) {
        return Promise.resolve({ ok: false, code: "invalid" });
      }
    }
    if (clean.type !== undefined && clean.type !== "stdio" && clean.args !== undefined) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    return ipcRenderer.invoke("mcp:update", { name: serverName, patch: clean })
      .then(function (raw) {
        var answered = raw && typeof raw === "object" ? raw : {};
        var success = answered.success === true;
        return settingsMcpList().then(function (read) {
          if (!read.ok) return { ok: false, code: "failed", error: read.error || "" };
          return {
            ok: true,
            success: success,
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
            confirmed: success && !!found && found.disabled === !enabled,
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
            confirmed: success && !stillThere,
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

  // ── Coding-agent integrations ─────────────────────────────────────────────
  // The Settings window's Agents page is gone; the Skills engine card's
  // Configure dialog owns its full card body now (approvals, alerts,
  // connection, WSL, quota, advanced, info, discover). This is an allowlist,
  // not a pass-through: only the four engines the Skills screen equips, the
  // flags that dialog renders, Codex's two approval modes, the agent-scoped
  // preferences, Claude's config-dir list, custom discovery paths, WSL
  // pairing, and install/uninstall can reach main. The agent id, flag, key and
  // value are checked here before `settings:command` exists.
  var SETTINGS_AGENT_IDS = ["codex", "claude-code", "gemini-cli", "qwen-code"];
  // The full registry, as `settings:list-agents` reports it. Populated by
  // `settingsAllAgentList` and by the install validator below, so an id outside
  // this set is refused before the install command reaches main. The four-id
  // vocabulary above stays the allowlist for every other agent action; this
  // set widens only the install path.
  var settingsKnownRegistryIds = null;
  var SETTINGS_MAX_DETECTED_AGENTS = 64;
  var SETTINGS_AGENT_FLAGS = [
    "enabled",
    "permissionsEnabled",
    "subagentPermissionsEnabled",
    "notificationHookEnabled",
    "nativeNotificationSoundEnabled",
  ];
  // The flags that are safe to write for any registry agent an engine card
  // maps to. The other two stay scoped to the one agent that can act on them:
  // subagent permissions are Claude-only and native sound is Codex-only.
  var SETTINGS_SAFE_AGENT_FLAGS = [
    "enabled",
    "permissionsEnabled",
    "notificationHookEnabled",
  ];
  // Preferences the dialog writes through `settings:update`. Each is scoped to
  // the one agent whose card renders it, so a stale call cannot toggle another
  // engine's gate. `manageClaudeHooksAutomatically` keeps its own action
  // because turning it off has a two-step consequence dialog.
  var SETTINGS_AGENT_PREF_KEYS = {
    "claude-code": ["autoStartWithClaude", "claudeQuotaCollectionEnabled"],
    "codex": ["autoStartWithCodex", "codexHookHealthNotifyEnabled"],
  };
  var SETTINGS_AGENT_ACTIONS = [
    "setAgentFlag",
    "setAgentPermissionMode",
    "setAgentPref",
    "installAgentIntegration",
    "uninstallAgentIntegration",
    "manageClaudeHooksAutomatically",
    "uninstallClaudeHooks",
    "addClaudeConfigDir",
    "removeClaudeConfigDir",
    "setClaudeConfigDirLabel",
    "setAgentCustomDiscoveryPaths",
    "deployToWsl",
    "removeFromWsl",
  ];
  var SETTINGS_CODEX_PERMISSION_MODES = ["auto", "intercept"];
  var SETTINGS_MAX_DISCOVERY_PATHS = 64;
  var SETTINGS_MAX_DISCOVERY_PATH_LENGTH = 2048;

  function settingsAgentId(value) {
    var id = typeof value === "string" ? value : "";
    return SETTINGS_AGENT_IDS.indexOf(id) !== -1 ? id : "";
  }

  // The registry's own identifier shape (`claude-code`, `kimi-cli`, …). This is
  // only a syntax gate; the install path additionally requires the id to be in
  // the list `settings:list-agents` returned, so an invented id is still
  // refused before any IPC.
  var SETTINGS_REGISTRY_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

  function settingsRegistryId(value) {
    var id = typeof value === "string" ? value : "";
    return SETTINGS_REGISTRY_ID_RE.test(id) ? id : "";
  }

  /** The ids `settings:list-agents` reported, cached for the install check.
   *  `null` means "not read yet"; a failed read leaves it null and the caller
   *  fails closed. */
  function settingsRegistryIdsFrom(rows) {
    var ids = [];
    if (!Array.isArray(rows)) return ids;
    for (var i = 0; i < rows.length && ids.length < 200; i++) {
      var row = rows[i];
      if (!row || typeof row !== "object") continue;
      var id = settingsRegistryId(row.id);
      if (id && ids.indexOf(id) === -1) ids.push(id);
    }
    return ids;
  }

  function settingsEnsureRegistryIds() {
    if (settingsKnownRegistryIds) return Promise.resolve(settingsKnownRegistryIds);
    return Promise.resolve(ipcRenderer.invoke("settings:list-agents")).then(function (rows) {
      var ids = settingsRegistryIdsFrom(rows);
      settingsKnownRegistryIds = ids;
      return ids;
    }).catch(function () {
      return null;
    });
  }

  // An absolute folder path, or "" when the value is not one. Mirrors the
  // main-process `addClaudeConfigDir`/`removeClaudeConfigDir` validators so a
  // malformed path is refused in this process rather than crossing IPC.
  function settingsAbsoluteDir(value) {
    if (typeof value !== "string") return "";
    var dir = value.trim();
    if (!dir || dir.length > 4096) return "";
    var absolute = /^[A-Za-z]:[\\/]/.test(dir) || dir.charAt(0) === "/" || /^\\\\/.test(dir);
    return absolute ? dir : "";
  }

  function settingsDiscoveryPathList(value) {
    if (!Array.isArray(value) || value.length > SETTINGS_MAX_DISCOVERY_PATHS) return null;
    var out = [];
    for (var i = 0; i < value.length; i++) {
      var path = settingsAbsoluteDir(value[i]);
      if (!path || path.length > SETTINGS_MAX_DISCOVERY_PATH_LENGTH) return null;
      if (out.indexOf(path) === -1) out.push(path);
    }
    return out;
  }

  function settingsWslDistro(value) {
    if (typeof value !== "string") return "";
    var distro = value.trim();
    if (!distro || distro.length > 128) return "";
    return /[\u0000-\u001f]/.test(distro) ? "" : distro;
  }

  function settingsAgentResult(result) {
    if (!result || typeof result !== "object") return { status: "error" };
    var out = { status: result.status === "ok" ? "ok" : "error" };
    if (typeof result.message === "string" && result.message) {
      out.message = settingsText(result.message, 300);
    }
    if (result.noop === true) out.noop = true;
    return out;
  }

  function settingsAgentCommand(action, payload) {
    var name = typeof action === "string" ? action : "";
    if (SETTINGS_AGENT_ACTIONS.indexOf(name) === -1) {
      return Promise.resolve({ status: "error", message: "unsupported agent action" });
    }
    var record = payload && typeof payload === "object" ? payload : {};

    // Claude's config-dir list is not agent-scoped in the controller; these
    // three actions carry only the folder. The label is capped at the same 24
    // characters the old list editor used.
    if (name === "addClaudeConfigDir" || name === "removeClaudeConfigDir"
      || name === "setClaudeConfigDirLabel") {
      var dir = settingsAbsoluteDir(record.dir);
      if (!dir) return Promise.resolve({ status: "error", message: "invalid config directory" });
      var out = { dir: dir };
      if (name === "setClaudeConfigDirLabel") {
        if (typeof record.label !== "string" || record.label.length > 24) {
          return Promise.resolve({ status: "error", message: "invalid config directory label" });
        }
        out.label = record.label;
      }
      return ipcRenderer.invoke("settings:command", { action: name, payload: out })
        .then(settingsAgentResult).catch(function (err) {
          return { status: "error", message: settingsError(err) };
        });
    }

    // The Discover view edits the one `custom` discovery list the old page's
    // manual-path editor owned. Bounded here as well as in main.
    if (name === "setAgentCustomDiscoveryPaths") {
      if (record.agentId !== "custom") {
        return Promise.resolve({ status: "error", message: "unsupported discovery list" });
      }
      var paths = settingsDiscoveryPathList(record.value);
      if (!paths) return Promise.resolve({ status: "error", message: "invalid discovery paths" });
      return ipcRenderer.invoke("settings:command", {
        action: "setAgentCustomDiscoveryPaths",
        payload: { agentId: "custom", value: paths },
      }).then(settingsAgentResult).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
    }

    var agentId = settingsAgentId(record.agentId);
    // Install/uninstall are registry-wide (the Discover view lists all of
    // them); every other agent-scoped write below stays on the four engines
    // this dialog equips, except the three safe flags below which any
    // registry agent the engine cards map to may write. The id must parse as
    // a registry id here, and both wider paths then check it against the list
    // `settings:list-agents` returned — an unknown id never reaches
    // `settings:command`.
    if (!agentId) {
      var registryId = settingsRegistryId(record.agentId);
      if (!registryId) return Promise.resolve({ status: "error", message: "unsupported agent" });
      if (name === "setAgentFlag") {
        var wideFlag = typeof record.flag === "string" ? record.flag : "";
        if (SETTINGS_SAFE_AGENT_FLAGS.indexOf(wideFlag) === -1) {
          return Promise.resolve({ status: "error", message: "invalid agent flag" });
        }
        if (typeof record.value !== "boolean") {
          return Promise.resolve({ status: "error", message: "invalid agent flag value" });
        }
        return settingsEnsureRegistryIds().then(function (ids) {
          if (!ids || ids.indexOf(registryId) === -1) {
            return { status: "error", message: "unsupported agent" };
          }
          return ipcRenderer.invoke("settings:command", {
            action: "setAgentFlag",
            payload: { agentId: registryId, flag: wideFlag, value: record.value },
          }).then(settingsAgentResult).catch(function (err) {
            return { status: "error", message: settingsError(err) };
          });
        });
      }
      if (name !== "installAgentIntegration" && name !== "uninstallAgentIntegration") {
        return Promise.resolve({ status: "error", message: "unsupported agent" });
      }
      return settingsEnsureRegistryIds().then(function (ids) {
        if (!ids || ids.indexOf(registryId) === -1) {
          return { status: "error", message: "unsupported agent" };
        }
        return ipcRenderer.invoke("settings:command", {
          action: name,
          payload: { agentId: registryId },
        }).then(settingsAgentResult).catch(function (err) {
          return { status: "error", message: settingsError(err) };
        });
      });
    }

    if (name === "uninstallClaudeHooks") {
      // `uninstallHooks` is a global Claude action in the controller; refuse it
      // from any card other than Claude's own.
      if (agentId !== "claude-code") {
        return Promise.resolve({ status: "error", message: "unsupported agent" });
      }
      return ipcRenderer.invoke("settings:command", { action: "uninstallHooks", payload: {} })
        .then(settingsAgentResult).catch(function (err) {
          return { status: "error", message: settingsError(err) };
        });
    }

    if (name === "setAgentFlag") {
      var flag = typeof record.flag === "string" ? record.flag : "";
      if (SETTINGS_AGENT_FLAGS.indexOf(flag) === -1) {
        return Promise.resolve({ status: "error", message: "invalid agent flag" });
      }
      if (flag === "subagentPermissionsEnabled" && agentId !== "claude-code") {
        return Promise.resolve({ status: "error", message: "invalid agent flag" });
      }
      // These two exist on one card each. Notification hooks are the alert
      // path for Claude, Gemini and Qwen; Codex has no notification hook.
      if (flag === "nativeNotificationSoundEnabled" && agentId !== "codex") {
        return Promise.resolve({ status: "error", message: "invalid agent flag" });
      }
      if (flag === "notificationHookEnabled" && agentId === "codex") {
        return Promise.resolve({ status: "error", message: "invalid agent flag" });
      }
      if (typeof record.value !== "boolean") {
        return Promise.resolve({ status: "error", message: "invalid agent flag value" });
      }
      return ipcRenderer.invoke("settings:command", {
        action: "setAgentFlag",
        payload: { agentId: agentId, flag: flag, value: record.value },
      }).then(settingsAgentResult).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
    }

    if (name === "setAgentPermissionMode") {
      if (agentId !== "codex" || SETTINGS_CODEX_PERMISSION_MODES.indexOf(record.mode) === -1) {
        return Promise.resolve({ status: "error", message: "invalid approval routing" });
      }
      return ipcRenderer.invoke("settings:command", {
        action: "setAgentPermissionMode",
        payload: { agentId: agentId, mode: record.mode },
      }).then(settingsAgentResult).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
    }

    if (name === "setAgentPref") {
      var key = typeof record.key === "string" ? record.key : "";
      var allowed = SETTINGS_AGENT_PREF_KEYS[agentId] || [];
      if (allowed.indexOf(key) === -1) {
        return Promise.resolve({ status: "error", message: "invalid agent preference" });
      }
      if (typeof record.value !== "boolean") {
        return Promise.resolve({ status: "error", message: "invalid agent preference value" });
      }
      return ipcRenderer.invoke("settings:update", { key: key, value: record.value })
        .then(settingsAgentResult).catch(function (err) {
          return { status: "error", message: settingsError(err) };
        });
    }

    if (name === "manageClaudeHooksAutomatically") {
      // There is no command-registry entry for this field. The old tab wrote it
      // through the system-backed `settings:update`; the key is fixed here so
      // the dialog can never choose another preference.
      if (agentId !== "claude-code" || typeof record.value !== "boolean") {
        return Promise.resolve({ status: "error", message: "invalid hook preference" });
      }
      return ipcRenderer.invoke("settings:update", {
        key: "manageClaudeHooksAutomatically",
        value: record.value,
      }).then(settingsAgentResult).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
    }

    if (name === "deployToWsl" || name === "removeFromWsl") {
      var distro = settingsWslDistro(record.distro);
      if (!distro) return Promise.resolve({ status: "error", message: "invalid WSL distro" });
      return ipcRenderer.invoke("settings:command", {
        action: name,
        payload: { agentId: agentId, distro: distro },
      }).then(settingsAgentResult).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
    }

    // installAgentIntegration / uninstallAgentIntegration
    return ipcRenderer.invoke("settings:command", {
      action: name,
      payload: { agentId: agentId },
    }).then(settingsAgentResult).catch(function (err) {
      return { status: "error", message: settingsError(err) };
    });
  }

  /** One row of `settings:list-agents`, merged with the snapshot. `registryWide`
   *  admits every registry id (the Discover view); the default keeps the four
   *  engines this dialog equips. The shape is identical either way, and an
   *  engine outside the four just reads generic flags from an empty entry. */
  function settingsAgentEntry(row, snapshot, registryWide) {
    if (!row || typeof row !== "object" || typeof row.id !== "string") return null;
    var id = registryWide ? settingsRegistryId(row.id) : settingsAgentId(row.id);
    if (!id) return null;
    var agents = snapshot && snapshot.agents && typeof snapshot.agents === "object"
      ? snapshot.agents : {};
    var entry = agents[id] && typeof agents[id] === "object" ? agents[id] : {};
    var caps = row.capabilities && typeof row.capabilities === "object" ? row.capabilities : {};
    function flag(name, fallback) {
      return typeof entry[name] === "boolean" ? entry[name] : fallback;
    }
    function pref(name, fallback) {
      return snapshot && typeof snapshot[name] === "boolean" ? snapshot[name] : fallback;
    }
    function discoveryPaths(value) {
      if (!Array.isArray(value)) return [];
      var out = [];
      for (var i = 0; i < value.length && out.length < SETTINGS_MAX_DISCOVERY_PATHS; i++) {
        var path = settingsAbsoluteDir(value[i]);
        if (path && path.length <= SETTINGS_MAX_DISCOVERY_PATH_LENGTH) out.push(path);
      }
      return out;
    }
    return {
      id: id,
      name: settingsText(row.name, 120) || id,
      eventSource: settingsText(row.eventSource, 60),
      // Only some engines report a CLI version; omitting it lets the dialog
      // leave the field out rather than paint an empty "v".
      version: settingsText(row.version, 60),
      integrationInstalled: typeof entry.integrationInstalled === "boolean"
        ? entry.integrationInstalled : null,
      enabled: flag("enabled", true),
      permissionsEnabled: flag("permissionsEnabled", true),
      subagentPermissionsEnabled: flag("subagentPermissionsEnabled", true),
      notificationHookEnabled: flag("notificationHookEnabled", true),
      nativeNotificationSoundEnabled: flag("nativeNotificationSoundEnabled", false),
      permissionMode: entry.permissionMode === "intercept" ? "intercept" : "auto",
      hooksManagedAutomatically: !snapshot || snapshot.manageClaudeHooksAutomatically !== false,
      // The card body's connection/quota groups read these the same way the
      // old Agents page did: from the settings snapshot, one key per engine.
      autoStartWithClaude: pref("autoStartWithClaude", false),
      autoStartWithCodex: pref("autoStartWithCodex", false),
      codexHookHealthNotifyEnabled: pref("codexHookHealthNotifyEnabled", true),
      claudeQuotaCollectionEnabled: pref("claudeQuotaCollectionEnabled", false),
      customDiscoveryPaths: discoveryPaths(entry.customDiscoveryPaths),
      capabilities: {
        permissionApproval: caps.permissionApproval === true,
        interactiveBubble: caps.interactiveBubble === true,
        approvalReminder: caps.approvalReminder === true,
        subagent: caps.subagent === true,
        notificationHook: caps.notificationHook === true,
        httpHook: caps.httpHook === true,
      },
    };
  }

  function settingsAgentList() {
    // Metadata (id/name/capabilities) comes from `settings:list-agents`; the
    // per-agent flags live in the settings snapshot, so both are read here and
    // merged in the preload. The renderer only ever sees the merged view.
    return settingsAgentListWith(false);
  }

  /** Every registry agent, in the order `settings:list-agents` returned. This
   *  is the Discover view's catalogue; `listAgents` above stays the four
   *  engines the Configure dialog equips. Same entry shape, same caps. */
  function settingsAllAgentList() {
    return settingsAgentListWith(true);
  }

  function settingsAgentListWith(registryWide) {
    var metadata = Promise.resolve(ipcRenderer.invoke("settings:list-agents"))
      .catch(function () { return []; });
    var snapshot = Promise.resolve(ipcRenderer.invoke("settings:get-snapshot"))
      .catch(function () { return null; });
    return Promise.all([metadata, snapshot]).then(function (pair) {
      var rows = Array.isArray(pair[0]) ? pair[0] : [];
      // A full read doubles as the install validators' allowlist.
      if (registryWide) settingsKnownRegistryIds = settingsRegistryIdsFrom(rows);
      var out = [];
      var limit = registryWide ? 200 : SETTINGS_AGENT_IDS.length;
      for (var i = 0; i < rows.length && out.length < limit; i++) {
        var clean = settingsAgentEntry(rows[i], pair[1], registryWide);
        if (clean) out.push(clean);
      }
      return out;
    });
  }

  function settingsDetectionEntry(row) {
    var integration = row.clawdIntegration && typeof row.clawdIntegration === "object"
      ? row.clawdIntegration : {};
    var paths = row.paths && typeof row.paths === "object" ? row.paths : {};
    var commandPaths = Array.isArray(paths.commandPaths) ? paths.commandPaths : [];
    var executables = [];
    for (var j = 0; j < commandPaths.length && executables.length < 4; j++) {
      var executable = settingsText(commandPaths[j], 2048);
      if (executable) executables.push(executable);
    }
    return {
      agentId: settingsRegistryId(row.agentId),
      detectedInstalled: typeof row.detectedInstalled === "boolean"
        ? row.detectedInstalled : null,
      reason: settingsText(row.reason, 80),
      detail: settingsText(row.detail, 240),
      version: settingsText(row.version, 60),
      configPath: settingsText(paths.configPath, 2048),
      parentDir: settingsText(paths.parentDir, 2048),
      executablePaths: executables,
      clawdIntegration: {
        detected: integration.detected === true,
        reason: settingsText(integration.reason, 80),
      },
    };
  }

  function settingsDetectionWslEntry(wsl) {
    return {
      agentId: settingsRegistryId(wsl.agentId),
      distro: settingsWslDistro(wsl.distro),
      detectedInstalled: wsl.detectedInstalled === true,
      parentDir: settingsText(wsl.wslParentDir, 2048),
      integrationFilesPresent: typeof wsl.integrationFilesPresent === "boolean"
        ? wsl.integrationFilesPresent : null,
      hooksFilesPresent: typeof wsl.hooksFilesPresent === "boolean"
        ? wsl.hooksFilesPresent : null,
      hooksDeployed: wsl.hooksDeployed === true,
    };
  }

  function settingsAgentDetection(options) {
    return settingsAgentDetectionWith(options, false);
  }

  /** The same detection answer, unfiltered: every registry agent plus its WSL
   *  rows. The four-engine view above keeps its filter; this is what the
   *  Discover catalogue reads. */
  function settingsAllAgentDetection(options) {
    return settingsAgentDetectionWith(options, true);
  }

  function settingsAgentDetectionWith(options, registryWide) {
    var refreshWsl = !!(options && options.refreshWsl === true);
    // A refresh goes through the main-side scan first; the detection channel
    // itself only returns the detector's cache. On a non-Windows host the scan
    // is a no-op and the cached answer is already complete.
    var prepare = refreshWsl && typeof ipcRenderer.invoke === "function"
      ? Promise.resolve(ipcRenderer.invoke("pet-settings:scan-wsl"))
        .catch(function () { return null; })
      : Promise.resolve(null);
    return prepare.then(function () {
      return ipcRenderer.invoke("settings:detect-agent-installations", { refreshWsl: false });
    }).then(function (raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var rows = Array.isArray(source.agents) ? source.agents : [];
      var agents = [];
      var limit = registryWide ? SETTINGS_MAX_DETECTED_AGENTS : SETTINGS_AGENT_IDS.length;
      for (var i = 0; i < rows.length && agents.length < limit; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var id = registryWide ? settingsRegistryId(row.agentId) : settingsAgentId(row.agentId);
        if (!id) continue;
        agents.push(settingsDetectionEntry(row));
      }
      var wslRows = Array.isArray(source.wslAgents) ? source.wslAgents : [];
      var wslAgents = [];
      for (var k = 0; k < wslRows.length && wslAgents.length < 64; k++) {
        var wsl = wslRows[k];
        if (!wsl || typeof wsl !== "object") continue;
        var entry = settingsDetectionWslEntry(wsl);
        if (!entry.agentId || !entry.distro) continue;
        if (!registryWide && SETTINGS_AGENT_IDS.indexOf(entry.agentId) === -1) continue;
        wslAgents.push(entry);
      }
      var distros = [];
      if (Array.isArray(source.wslDistros)) {
        for (var d = 0; d < source.wslDistros.length && distros.length < 32; d++) {
          var named = settingsWslDistro(source.wslDistros[d] && source.wslDistros[d].name);
          if (named) distros.push(named);
        }
      }
      return {
        ok: true,
        checkedAt: typeof source.checkedAt === "number" ? source.checkedAt : null,
        agents: agents,
        wslAgents: wslAgents,
        wslDistros: distros,
        wslSupported: source.wslSupported === true,
        wslPending: source.wslPending === true,
      };
    }).catch(function (err) {
      return {
        ok: false, agents: [], wslAgents: [], wslDistros: [],
        wslSupported: false, wslPending: false, error: settingsError(err),
      };
    });
  }

  // Claude's config-dir list, its folder picker, and the manual discovery-path
  // picker are the same channels the old Agents page used. Answers are shaped
  // so the panel never has to guess between "cancel" and "failed".
  function settingsClaudeConfigDirs() {
    return ipcRenderer.invoke("settings:claude-config-dirs").then(function (raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var rows = Array.isArray(source.dirs) ? source.dirs : [];
      var dirs = [];
      for (var i = 0; i < rows.length && dirs.length < 32; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var dir = settingsText(row.dir, 2048);
        if (!dir) continue;
        dirs.push({
          dir: dir,
          label: settingsText(row.label, 24),
          primary: row.primary === true,
          exists: row.exists !== false,
        });
      }
      return {
        ok: source.status === "ok",
        dirs: dirs,
        error: source.status === "ok" ? "" : settingsText(source.message, 300),
      };
    }).catch(function (err) {
      return { ok: false, dirs: [], error: settingsError(err) };
    });
  }

  function settingsPickClaudeConfigDir() {
    return ipcRenderer.invoke("settings:pick-claude-config-dir").then(function (raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      if (source.status === "ok" && typeof source.path === "string" && source.path) {
        return { status: "ok", path: source.path.slice(0, 4096) };
      }
      if (source.status === "cancel") return { status: "cancel" };
      return { status: "error", message: settingsText(source.message, 300) || "folder picker failed" };
    }).catch(function (err) {
      return { status: "error", message: settingsError(err) };
    });
  }

  function settingsPickAgentDiscoveryPath(kind) {
    if (kind !== "directory" && kind !== "file") {
      return Promise.resolve({ status: "error", message: "invalid path kind" });
    }
    return ipcRenderer.invoke("settings:pick-agent-discovery-path", { kind: kind })
      .then(function (raw) {
        var source = raw && typeof raw === "object" ? raw : {};
        if (source.status === "ok" && typeof source.path === "string" && source.path) {
          return { status: "ok", path: source.path.slice(0, 4096) };
        }
        if (source.status === "cancel") return { status: "cancel" };
        return { status: "error", message: settingsText(source.message, 300) || "path picker failed" };
      }).catch(function (err) {
        return { status: "error", message: settingsError(err) };
      });
  }

  function settingsDiscoveryPaths() {
    return ipcRenderer.invoke("settings:get-snapshot").then(function (snapshot) {
      var agents = snapshot && snapshot.agents && typeof snapshot.agents === "object"
        ? snapshot.agents : {};
      var custom = agents.custom && typeof agents.custom === "object" ? agents.custom : {};
      return { ok: true, paths: settingsDiscoveryPathList(custom.customDiscoveryPaths) || [] };
    }).catch(function (err) {
      return { ok: false, paths: [], error: settingsError(err) };
    });
  }

  function settingsCopyText(text) {
    var value = typeof text === "string" ? text : "";
    if (!value || value.length > 8 * 1024) {
      return Promise.resolve({ ok: false, code: "invalid" });
    }
    return ipcRenderer.invoke("settings:copy-update-error", value)
      .then(function (raw) {
        return { ok: !!raw && raw.status === "ok" };
      }).catch(function () {
        return { ok: false };
      });
  }

  // Provider quota credentials. These are the same channels the old Agents
  // page's Kimi and DeepSeek cards used; the key is typed here, validated as a
  // bounded string, and handed straight to the runtime. No answer carries it
  // back. The Skills engine cards do not host these two agents today, but the
  // bridge stays complete so a provider card can use it.
  function settingsQuotaKey(value) {
    if (typeof value !== "string") return "";
    var key = value.trim();
    return key && key.length <= 512 ? key : "";
  }

  function settingsQuotaStatus(channel) {
    return ipcRenderer.invoke(channel).then(function (raw) {
      return raw && typeof raw === "object" ? raw : { status: "error", reason: "runtime-unavailable" };
    }).catch(function (err) {
      return { status: "error", reason: settingsError(err) };
    });
  }

  function settingsQuotaConnect(channel, apiKey) {
    var key = settingsQuotaKey(apiKey);
    if (!key) return Promise.resolve({ status: "error", reason: "invalid-credential-input" });
    return ipcRenderer.invoke(channel, { apiKey: key }).then(function (raw) {
      return raw && typeof raw === "object" ? raw : { status: "error", reason: "runtime-unavailable" };
    }).catch(function (err) {
      return { status: "error", reason: settingsError(err) };
    });
  }

  function settingsQuotaAction(channel) {
    return ipcRenderer.invoke(channel).then(function (raw) {
      return raw && typeof raw === "object" ? raw : { status: "error", reason: "runtime-unavailable" };
    }).catch(function (err) {
      return { status: "error", reason: settingsError(err) };
    });
  }

  // The provider console links on the usage cards. This is the existing
  // `settings:open-external` channel the Settings pages use — not a new URL
  // route — and it re-checks the scheme here as well, so a page can only hand
  // over a web link. The answer is a plain boolean; nothing is navigated in
  // the surface itself.
  function settingsOpenExternal(url) {
    var target = typeof url === "string" ? url.trim() : "";
    if (!target || target.length > 2048 || !/^https?:\/\//i.test(target)) {
      return Promise.resolve({ ok: false });
    }
    return ipcRenderer.invoke("settings:open-external", target).then(function (raw) {
      return { ok: !!raw && raw.status === "ok" };
    }).catch(function () {
      return { ok: false };
    });
  }

  function settingsAgentHealth(kind) {
    var channel = kind === "claude" ? "doctor:claude-hook-health" : "doctor:codex-hook-health";
    return ipcRenderer.invoke(channel).then(function (raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      return {
        available: source.available === true,
        healthy: typeof source.healthy === "boolean" ? source.healthy : null,
        status: settingsText(source.status, 40),
      };
    }).catch(function () {
      // A missing doctor handler is "not reported", never a health alarm.
      return { available: false, healthy: null, status: "unknown" };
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
    // The mutually-exclusive idle behaviour (none / roam / activities), written
    // as the controller's one command rather than two racing booleans.
    setPetIdleBehavior: (mode) => settingsSetPetIdleBehavior(mode),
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
    // Restricted areas. Adding goes through the OS folder dialog in main.
    getRestrictedFolders: () => settingsGetRestrictedFolders(),
    removeRestrictedFolder: (dir) => settingsRemoveRestrictedFolder(dir),
    addRestrictedFolder: () => settingsAddRestrictedFolder(),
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
    mcpUpdate: (name, patch) => settingsMcpUpdate(name, patch),
    mcpRemove: (name) => settingsMcpRemove(name),
    mcpReload: () => settingsMcpReload(),
    // Coding-agent integration, shown inside the Skills engine Configure
    // dialog. `command` is allowlisted above (see settingsAgentCommand).
    listAgents: () => settingsAgentList(),
    // The Discover view's full registry (every agent, same entry shape).
    // `listAgents` above stays the four engines the Configure dialog equips.
    listAllAgents: () => settingsAllAgentList(),
    command: (action, payload) => settingsAgentCommand(action, payload),
    detectAgentInstallations: (opts) => settingsAgentDetection(opts),
    detectAllAgentInstallations: (opts) => settingsAllAgentDetection(opts),
    scanWsl: () => ipcRenderer.invoke("pet-settings:scan-wsl").then(function (raw) {
      return { ok: !!raw && raw.ok === true, error: raw && settingsText(raw.error, 300) };
    }).catch(function (err) {
      return { ok: false, error: settingsError(err) };
    }),
    codexHookHealth: () => settingsAgentHealth("codex"),
    claudeHookHealth: () => settingsAgentHealth("claude"),
    // Claude config folders (read, pick, and the three list edits that travel
    // through `command` above).
    claudeConfigDirs: () => settingsClaudeConfigDirs(),
    pickClaudeConfigDir: () => settingsPickClaudeConfigDir(),
    // Manual discovery paths (the Discover view's folder picker and list).
    pickAgentDiscoveryPath: (kind) => settingsPickAgentDiscoveryPath(kind),
    discoveryPaths: () => settingsDiscoveryPaths(),
    copyText: (text) => settingsCopyText(text),
    // Provider quota cards from the old Agents page. Same channels, key never
    // returned; see settingsQuota*.
    getKimiQuotaStatus: () => settingsQuotaStatus("settings:kimi-quota-status"),
    connectKimiQuota: (apiKey) => settingsQuotaConnect("settings:kimi-quota-connect", apiKey),
    reconnectKimiQuota: () => settingsQuotaAction("settings:kimi-quota-reconnect"),
    disconnectKimiQuota: () => settingsQuotaAction("settings:kimi-quota-disconnect"),
    forgetKimiQuotaCredential: () => settingsQuotaAction("settings:kimi-quota-forget"),
    getDeepseekBalanceStatus: () => settingsQuotaStatus("settings:deepseek-balance-status"),
    connectDeepseekBalance: (apiKey) => settingsQuotaConnect("settings:deepseek-balance-connect", apiKey),
    reconnectDeepseekBalance: () => settingsQuotaAction("settings:deepseek-balance-reconnect"),
    disconnectDeepseekBalance: () => settingsQuotaAction("settings:deepseek-balance-disconnect"),
    forgetDeepseekBalanceCredential: () => settingsQuotaAction("settings:deepseek-balance-forget"),
    // The two usage cards' "open console" links. Same existing channel the
    // Settings pages use; the URL is fixed by the panel, never user input.
    openExternal: (url) => settingsOpenExternal(url),
  });

})();
