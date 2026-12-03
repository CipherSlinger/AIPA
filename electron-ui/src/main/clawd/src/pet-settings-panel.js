/**
 * pet-settings-panel.js — the editable Settings surface, hosted in its own
 * window (and still mountable from the menu's slot).
 *
 * The controls cover the settings people actually change day to day. Each one
 * reuses a channel the app already owns — no new IPC is registered:
 *
 *   model        → prefs:set('model')          (the model picker's own key)
 *   API key      → config:setApiKey            (the renderer's key channel;
 *                  an active apiKeyPool entry is replaced in the preload, so
 *                  the pool keeps winning the way it already does)
 *   folder       → fs:showOpenDialog → prefs:set('workingDir')
 *   theme        → prefs:set('theme')          (the same three ids)
 *   language     → prefs:set('language')       (the same two choices)
 *   text size    → prefs:set('fontSize')       (stepper, 12–20)
 *   permission   → prefs:set('permissionMode') (segmented)
 *   alerts/sound → prefs:set('notifySound' | 'desktopNotifications')
 *   pet size     → clawd:setPrefs('size')      (segmented S/M/L)
 *   pet sound    → clawd:setPrefs('soundMuted')
 *   launch login → settings:update('openAtLogin')  (the OS login-item effect;
 *                  clawd:setPrefs only writes the file for this key)
 *
 * DND is deliberately still a status row: the pet keeps it as module-level
 * runtime state (`doNotDisturb` in the pet's main loop), and its prefs schema
 * has no such key. Writing one here would only leave a stray file entry that
 * the pet never reads, so the row shows the live value instead.
 *
 * The preload whitelists every key and validates type/value before invoking;
 * `allowedFolders` and key material have no path through this surface.
 *
 * The key is write-only here. `load()` adopts booleans, never key material;
 * the password field starts empty and is only ever filled with what the user
 * types. Every write returns a status object, never the stored value.
 *
 * The mount seam is unchanged — `{ focus, destroy }` — and the panel keeps
 * following the menu's tokens, `data-mode`, `api.reportHeight` and `api.close`.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Settings">
    <header class="head">
      <span class="eyebrow" id="eyebrow">SETTINGS</span>
      <span class="count" id="count" data-zero="false" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="body" id="body">
      <div class="sections" id="sections"></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote" aria-live="polite"></span>
      <button class="ghost" id="openAipaBtn" type="button">More settings in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SETTINGS",
      scope: "EDITABLE",
      engineModel: "Engine & model",
      engine: "Engine",
      model: "Model",
      apiKey: "API key",
      configured: "Configured",
      notConfigured: "Not configured",
      workingDir: "Working directory",
      path: "Path",
      appearanceLanguage: "Appearance & language",
      theme: "Theme",
      language: "Language",
      version: "Version",
      appVersion: "App version",
      missing: "—",
      moreNote: "Everything else lives in AIPA",
      openSettings: "More settings in AIPA",
      loadFailed: "Could not read settings.",
      saved: "Saved",
      saveFailed: "Could not save.",
      themeLight: "Light",
      themeDark: "Dark",
      themeSystem: "System",
      languageEnglish: "English",
      languageChinese: "Chinese",
      chooseFolder: "Choose folder",
      replaceKey: "Replace",
      keyPlaceholder: "Enter a new key",
      keyHidden: "The saved key is never shown here.",
      keyEmpty: "Enter a key first.",
      keyInvalid: "That does not look like an API key.",
      keyRejected: "The key was rejected.",
      keySaved: "Key replaced.",
      keyStatusLabel: "Key status",
      modelsFailed: "Showing the saved model list.",
      currentModel: "Current",
      noModels: "No models available.",
      behavior: "Behavior",
      textSize: "Text size",
      permissionMode: "Permission mode",
      completionSound: "Completion sound",
      desktopNotifications: "Desktop alerts",
      on: "On",
      off: "Off",
      pet: "Pet",
      petSize: "Size",
      petSound: "Sound",
      soundMuted: "Muted",
      doNotDisturb: "Do not disturb",
      dndRuntimeHint: "Set from the pet menu; not saved.",
      launchAtLogin: "Launch at login",
      textSizeDown: "Smaller text",
      textSizeUp: "Larger text",
      shortcuts: "Shortcuts",
      briefShortcut: "Brief shortcut",
      petSettings: "Pet settings",
      petSettingsHint: "Opens the pet's full settings window.",
      open: "Open",
      modeDefault: "Default",
      modeAcceptEdits: "Accept Edits",
      modeDontAsk: "Don't Ask",
      modePlan: "Plan Only",
      modeBypass: "Bypass",
    },
    zh: {
      eyebrow: "设置",
      scope: "可编辑",
      engineModel: "引擎与模型",
      engine: "引擎",
      model: "模型",
      apiKey: "API 密钥",
      configured: "已配置",
      notConfigured: "未配置",
      workingDir: "工作目录",
      path: "路径",
      appearanceLanguage: "外观与语言",
      theme: "主题",
      language: "语言",
      version: "版本",
      appVersion: "应用版本",
      missing: "—",
      moreNote: "其余设置请在 AIPA 中调整",
      openSettings: "更多设置请在 AIPA 中调整",
      loadFailed: "无法读取设置。",
      saved: "已保存",
      saveFailed: "保存失败。",
      themeLight: "浅色",
      themeDark: "深色",
      themeSystem: "跟随系统",
      languageEnglish: "英语",
      languageChinese: "中文",
      chooseFolder: "选择文件夹",
      replaceKey: "替换",
      keyPlaceholder: "输入新密钥",
      keyHidden: "此处永远不会显示已保存的密钥。",
      keyEmpty: "请先输入密钥。",
      keyInvalid: "这不像一个 API 密钥。",
      keyRejected: "密钥被拒绝。",
      keySaved: "密钥已替换。",
      keyStatusLabel: "密钥状态",
      modelsFailed: "显示已保存的模型列表。",
      currentModel: "当前",
      noModels: "没有可用模型。",
      behavior: "行为",
      textSize: "文字大小",
      permissionMode: "权限模式",
      completionSound: "完成提示音",
      desktopNotifications: "桌面通知",
      on: "开",
      off: "关",
      pet: "桌宠",
      petSize: "尺寸",
      petSound: "提示音",
      soundMuted: "静音",
      doNotDisturb: "勿扰模式",
      dndRuntimeHint: "在桌宠菜单中切换，不会被保存。",
      launchAtLogin: "开机启动",
      textSizeDown: "减小文字",
      textSizeUp: "增大文字",
      shortcuts: "快捷键",
      briefShortcut: "简报快捷键",
      petSettings: "桌宠设置",
      petSettingsHint: "打开桌宠的完整设置窗口。",
      open: "打开",
      modeDefault: "默认",
      modeAcceptEdits: "接受编辑",
      modeDontAsk: "不再询问",
      modePlan: "仅计划",
      modeBypass: "跳过",
    },
    ko: {
      eyebrow: "설정",
      scope: "편집 가능",
      engineModel: "엔진 및 모델",
      engine: "엔진",
      model: "모델",
      apiKey: "API 키",
      configured: "설정됨",
      notConfigured: "설정 안 됨",
      workingDir: "작업 폴더",
      path: "경로",
      appearanceLanguage: "모양 및 언어",
      theme: "테마",
      language: "언어",
      version: "버전",
      appVersion: "앱 버전",
      missing: "—",
      moreNote: "나머지 설정은 AIPA에 있습니다",
      openSettings: "AIPA에서 더 많은 설정",
      loadFailed: "설정을 읽지 못했습니다.",
      saved: "저장됨",
      saveFailed: "저장하지 못했습니다.",
      themeLight: "라이트",
      themeDark: "다크",
      themeSystem: "시스템",
      languageEnglish: "영어",
      languageChinese: "중국어",
      chooseFolder: "폴더 선택",
      replaceKey: "교체",
      keyPlaceholder: "새 키 입력",
      keyHidden: "저장된 키는 여기에 표시되지 않습니다.",
      keyEmpty: "먼저 키를 입력하세요.",
      keyInvalid: "API 키 형식이 아닙니다.",
      keyRejected: "키가 거부되었습니다.",
      keySaved: "키를 교체했습니다.",
      keyStatusLabel: "키 상태",
      modelsFailed: "저장된 모델 목록을 표시합니다.",
      currentModel: "현재",
      noModels: "사용 가능한 모델이 없습니다.",
      behavior: "동작",
      textSize: "글자 크기",
      permissionMode: "권한 모드",
      completionSound: "완료 알림음",
      desktopNotifications: "데스크톱 알림",
      on: "켜짐",
      off: "꺼짐",
      pet: "펫",
      petSize: "크기",
      petSound: "소리",
      soundMuted: "음소거",
      doNotDisturb: "방해 금지",
      dndRuntimeHint: "펫 메뉴에서 전환되며 저장되지 않습니다.",
      launchAtLogin: "로그인 시 실행",
      textSizeDown: "글자 작게",
      textSizeUp: "글자 크게",
      shortcuts: "단축키",
      briefShortcut: "브리핑 단축키",
      petSettings: "펫 설정",
      petSettingsHint: "펫의 전체 설정 창을 엽니다.",
      open: "열기",
      modeDefault: "기본",
      modeAcceptEdits: "편집 허용",
      modeDontAsk: "묻지 않음",
      modePlan: "계획만",
      modeBypass: "권한 우회",
    },
  };

  // The same ids the app writes. Theme order mirrors THEMES in
  // settingsConstants.ts; language offers the two languages the app ships.
  var THEMES = ["system", "vscode", "light"];
  var LANGUAGES = ["en", "zh-CN"];
  // The ids SettingsAdvanced.tsx writes; anything else is shown as missing.
  var PERMISSION_MODES = [
    "default", "acceptEdits", "dontAsk", "plan", "bypassPermissions",
  ];

  function mount(host, api) {
    var hostApi = api || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-settings-panel.css">' + TEMPLATE;
    var initialMode = hostApi.mode === "light" ? "light" : "dark";
    host.dataset.mode = initialMode;
    if (document.documentElement) document.documentElement.dataset.mode = initialMode;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var bodyEl = sh.getElementById("body");
    var sectionsEl = sh.getElementById("sections");
    var footNoteEl = sh.getElementById("footNote");
    var openAipaBtn = sh.getElementById("openAipaBtn");

    var state = {
      summary: emptySummary(),
      models: [],
      modelsNote: "",
      keyDraft: "",
      keyError: "",
      keyOk: "",
      note: "",
      noteTone: "",
      mode: initialMode,
      busy: "",
      focusKey: "",
      pathEl: null,
      booted: false,
      closing: false,
      failed: false,
      heightFrame: null,
      fitFrame: null,
    };
    var observer = null;

    function lang() {
      var code = (document.documentElement.lang || "en").toLowerCase();
      if (code.indexOf("zh") === 0) return "zh";
      if (code.indexOf("ko") === 0) return "ko";
      return "en";
    }
    function t() { return STRINGS[lang()] || STRINGS.en; }

    function textValue(value) {
      if (typeof value === "string") {
        var trimmed = value.trim();
        return trimmed || "";
      }
      if (typeof value === "number" && isFinite(value)) return String(value);
      return "";
    }

    // ── Normalization ────────────────────────────────────────────────────────
    // `load()` is another process's data; only these fields are adopted. A key
    // or token in the payload has no field here to land in.
    function emptySummary() {
      return {
        model: "",
        workingDir: "",
        theme: "",
        language: "",
        hasApiKey: null,
        keyCount: 0,
        appVersion: "",
        engine: "",
        fontSize: 0,
        permissionMode: "",
        notifySound: null,
        desktopNotifications: null,
        petSize: "",
        petSoundMuted: null,
        petDoNotDisturb: null,
        launchAtLogin: null,
      };
    }
    function normalize(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var rawSize = source.fontSize;
      return {
        model: textValue(source.model),
        workingDir: textValue(source.workingDir),
        theme: textValue(source.theme),
        language: textValue(source.language),
        hasApiKey: typeof source.hasApiKey === "boolean" ? source.hasApiKey : null,
        keyCount: typeof source.keyCount === "number" && source.keyCount > 0 ? source.keyCount : 0,
        appVersion: textValue(source.appVersion),
        engine: textValue(source.engine),
        fontSize: typeof rawSize === "number" && isFinite(rawSize) && rawSize > 0
          ? Math.max(10, Math.min(32, Math.round(rawSize))) : 0,
        permissionMode: PERMISSION_MODES.indexOf(textValue(source.permissionMode)) !== -1
          ? textValue(source.permissionMode) : "",
        notifySound: typeof source.notifySound === "boolean" ? source.notifySound : null,
        desktopNotifications: typeof source.desktopNotifications === "boolean"
          ? source.desktopNotifications : null,
        petSize: textValue(source.petSize),
        petSoundMuted: typeof source.petSoundMuted === "boolean" ? source.petSoundMuted : null,
        petDoNotDisturb: typeof source.petDoNotDisturb === "boolean"
          ? source.petDoNotDisturb : null,
        launchAtLogin: typeof source.launchAtLogin === "boolean" ? source.launchAtLogin : null,
      };
    }
    function configured(summary) {
      return summary.hasApiKey === true || summary.keyCount > 0;
    }

    function normalizeModels(rows) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(rows)) return out;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var id = textValue(row.id);
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, label: textValue(row.label) || textValue(row.name) || id });
        if (out.length >= 200) break;
      }
      return out;
    }

    function modelOptions(summary, models) {
      var out = [];
      var seen = Object.create(null);
      for (var i = 0; i < models.length; i++) {
        if (seen[models[i].id]) continue;
        seen[models[i].id] = true;
        out.push(models[i]);
      }
      if (summary.model && !seen[summary.model]) {
        out.unshift({ id: summary.model, label: summary.model });
      }
      return out;
    }

    function themeLabel(id) {
      var copy = t();
      if (id === "light") return copy.themeLight;
      if (id === "vscode") return copy.themeDark;
      if (id === "system") return copy.themeSystem;
      return id;
    }
    function currentTheme(summary) {
      var raw = (summary.theme || "").toLowerCase();
      return THEMES.indexOf(raw) !== -1 ? raw : "system";
    }
    function currentLanguage(summary) {
      var raw = (summary.language || "").toLowerCase();
      if (raw.indexOf("zh") === 0) return "zh-CN";
      if (raw.indexOf("en") === 0) return "en";
      // "system" (the app's follow-the-OS sentinel) is shown as the language
      // the surface is painting right now; choosing one pins it.
      var shown = (document.documentElement.lang || "en").toLowerCase();
      return shown.indexOf("zh") === 0 ? "zh-CN" : "en";
    }
    function resolveMode(themeId) {
      if (themeId === "light") return "light";
      if (themeId === "vscode") return "dark";
      if (themeId === "system") {
        try {
          return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark" : "light";
        } catch (err) { /* fall through */ }
      }
      return state.mode || "dark";
    }

    // ── Bridge ───────────────────────────────────────────────────────────────
    // Writes live on the preload's `settingsPanelAPI`, not on the hosting page:
    // the surface page owns `load`/`openInMain`, while the write bridge is the
    // same one the menu exposes. A missing bridge degrades to a read-only
    // summary rather than throwing.
    function bridge() {
      var candidate = window.settingsPanelAPI;
      return candidate && typeof candidate === "object" ? candidate : null;
    }
    function call(method, args) {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject[method] !== "function") {
        return Promise.reject(new Error("no bridge"));
      }
      try {
        return Promise.resolve(apiObject[method].apply(apiObject, args || []));
      } catch (err) {
        return Promise.reject(err);
      }
    }
    function canWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setModel === "function");
    }
    function canPrefWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setPref === "function");
    }
    function canPetPrefWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setPetPref === "function");
    }

    function errorText(err) {
      var raw = err instanceof Error ? err.message : String(err || "");
      return raw
        .replace(/^Error invoking remote method '[^']+':\s*/, "")
        .replace(/^Error:\s*/, "")
        .slice(0, 200);
    }
    function keyErrorText(result) {
      var copy = t();
      var code = result && typeof result.code === "string" ? result.code : "";
      if (code === "empty") return copy.keyEmpty;
      if (code === "invalid") return copy.keyInvalid;
      if (code === "rejected") return copy.keyRejected;
      if (result && typeof result.error === "string" && result.error) return result.error.slice(0, 200);
      return copy.saveFailed;
    }

    function setNote(message, tone) {
      state.note = message || "";
      state.noteTone = tone || "";
    }

    // ── Preference writes ────────────────────────────────────────────────────
    // One write in flight per control. A click while it runs replaces the
    // queued value instead of appending, so a rapid burst coalesces to the
    // user's last choice rather than replaying stale intermediates. Each change
    // paints optimistically, then settles on the value the write returns; a
    // failure restores the last confirmed value and reports via the footer note.
    var pendingWrites = Object.create(null);

    function writeThroughControl(controlId, requested, plan) {
      var slot = pendingWrites[controlId];
      if (!slot) {
        slot = pendingWrites[controlId] = { running: false, queued: null, confirmed: plan.read() };
      }
      // The confirmed value is what the store last agreed to — captured before
      // this optimistic paint so a failure has somewhere honest to return to.
      if (!slot.running) slot.confirmed = plan.read();
      plan.paint(requested);
      state.focusKey = typeof plan.focusId === "function"
        ? plan.focusId(requested) : plan.focusId;
      render();
      if (slot.running) {
        slot.queued = requested;
        return;
      }
      slot.running = true;
      settleWrite(slot, requested, plan);
    }

    function settleWrite(slot, requested, plan) {
      plan.invoke(requested).then(function (result) {
        var ok = !!result && result.ok === true;
        if (ok) slot.confirmed = result.value !== undefined ? result.value : requested;
        if (slot.queued !== null && slot.queued !== undefined) {
          var next = slot.queued;
          slot.queued = null;
          settleWrite(slot, next, plan);
          return;
        }
        slot.running = false;
        state.focusKey = typeof plan.focusId === "function"
          ? plan.focusId(requested) : plan.focusId;
        if (ok) {
          plan.paint(slot.confirmed);
          setNote(t().saved, "ok");
        } else {
          plan.paint(slot.confirmed);
          setNote(result && typeof result.error === "string" && result.error
            ? result.error.slice(0, 200) : t().saveFailed, "error");
        }
        render();
      }, function (err) {
        // A transport failure is not a rejected value: if the user already
        // picked something newer, run that; otherwise roll back.
        if (slot.queued !== null && slot.queued !== undefined) {
          var next = slot.queued;
          slot.queued = null;
          settleWrite(slot, next, plan);
          return;
        }
        slot.running = false;
        state.focusKey = typeof plan.focusId === "function"
          ? plan.focusId(requested) : plan.focusId;
        plan.paint(slot.confirmed);
        setNote(errorText(err) || t().saveFailed, "error");
        render();
      });
    }

    function writeFontSize(value) {
      var next = Math.max(12, Math.min(20, Math.round(value)));
      writeThroughControl("fontSize", next, {
        read: function () { return state.summary.fontSize; },
        paint: function (v) { state.summary.fontSize = v; },
        focusId: function () { return next <= 12 ? "fontSize-plus" : "fontSize-minus"; },
        invoke: function (v) { return call("setPref", ["fontSize", v]); },
      });
    }

    function writePermissionMode(value) {
      writeThroughControl("permissionMode", value, {
        read: function () { return state.summary.permissionMode; },
        paint: function (v) { state.summary.permissionMode = v; },
        focusId: function (v) { return "permission-" + v; },
        invoke: function (v) { return call("setPref", ["permissionMode", v]); },
      });
    }

    function writeAppBool(key, field, focusId) {
      return function (value) {
        writeThroughControl(focusId, value, {
          read: function () { return state.summary[field]; },
          paint: function (v) { state.summary[field] = v; },
          focusId: focusId,
          invoke: function (v) { return call("setPref", [key, v]); },
        });
      };
    }

    function writePetBool(key, field, focusId) {
      return function (value) {
        writeThroughControl(focusId, value, {
          read: function () { return state.summary[field]; },
          paint: function (v) { state.summary[field] = v; },
          focusId: focusId,
          invoke: function (v) { return call("setPetPref", [key, v]); },
        });
      };
    }

    function writePetSize(value) {
      writeThroughControl("petSize", value, {
        read: function () { return petSizeLabel(state.summary.petSize); },
        paint: function (v) { state.summary.petSize = v; },
        focusId: function (v) { return "petSize-" + v; },
        invoke: function (v) { return call("setPetPref", ["size", v]); },
      });
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function paintChrome(sectionCount) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(sectionCount);
      countEl.setAttribute("data-zero", sectionCount === 0 ? "true" : "false");
      footNoteEl.textContent = state.failed
        ? copy.loadFailed
        : (state.note || copy.moreNote);
      footNoteEl.classList.toggle("is-error", state.failed || state.noteTone === "error");
      footNoteEl.classList.toggle("is-ok", !state.failed && state.noteTone === "ok");
      openAipaBtn.textContent = copy.openSettings;
    }

    function makeSection(title, index) {
      var el = document.createElement("section");
      el.className = "section";

      var heading = document.createElement("h3");
      heading.className = "section-title";
      heading.id = "settings-section-" + index;
      heading.textContent = title;
      el.setAttribute("aria-labelledby", heading.id);
      el.appendChild(heading);

      var fields = document.createElement("div");
      fields.className = "fields";
      el.appendChild(fields);
      return { el: el, fields: fields };
    }

    function makeRow(labelText) {
      var row = document.createElement("div");
      row.className = "field";
      var label = document.createElement("span");
      label.className = "field-label";
      label.textContent = labelText;
      var control = document.createElement("div");
      control.className = "field-control";
      row.appendChild(label);
      row.appendChild(control);
      return { row: row, control: control };
    }

    function readOnlyValue(text, options) {
      var value = document.createElement("span");
      value.className = "field-value";
      var opts = options || {};
      if (opts.missing) value.classList.add("is-missing");
      if (opts.path) value.classList.add("is-path");
      value.textContent = text;
      if (opts.title) value.title = opts.title;
      return value;
    }

    function engineRow() {
      var copy = t();
      var made = makeRow(copy.engine);
      var value = state.summary.engine || copy.missing;
      made.control.appendChild(readOnlyValue(value, { missing: !state.summary.engine }));
      return made.row;
    }

    function modelRow() {
      var copy = t();
      var made = makeRow(copy.model);
      var select = document.createElement("select");
      select.className = "control select";
      select.id = "model-select";
      select.setAttribute("aria-label", copy.model);
      select.disabled = !!state.busy || !canWrite();

      var options = modelOptions(state.summary, state.models);
      if (!options.length) {
        var empty = document.createElement("option");
        empty.value = "";
        empty.textContent = copy.noModels;
        empty.disabled = true;
        empty.selected = true;
        select.appendChild(empty);
      } else {
        for (var i = 0; i < options.length; i++) {
          var option = document.createElement("option");
          option.value = options[i].id;
          option.textContent = options[i].label;
          if (options[i].id === state.summary.model) option.selected = true;
          select.appendChild(option);
        }
      }
      select.addEventListener("change", function () {
        var next = select.value;
        if (next) writeModel(next);
      });
      var wrap = document.createElement("div");
      wrap.className = "select-wrap";
      wrap.appendChild(select);
      made.control.appendChild(wrap);
      if (state.modelsNote) {
        made.control.appendChild(noteNode(state.modelsNote, ""));
      }
      return made.row;
    }

    function noteNode(text, tone) {
      var note = document.createElement("span");
      note.className = "note";
      if (tone === "error") note.classList.add("is-error");
      if (tone === "ok") note.classList.add("is-ok");
      note.textContent = text;
      return note;
    }

    function keyRow() {
      var copy = t();
      var made = makeRow(copy.apiKey);

      var status = document.createElement("span");
      status.className = "field-value key-status";
      status.setAttribute("aria-label", copy.keyStatusLabel);
      if (configured(state.summary)) {
        status.classList.add("is-ok");
        status.textContent = "✓ " + copy.configured;
      } else {
        status.classList.add("is-missing");
        status.textContent = copy.notConfigured;
      }
      made.control.appendChild(status);

      var entry = document.createElement("div");
      entry.className = "key-entry";

      var input = document.createElement("input");
      input.className = "control";
      input.id = "key-input";
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = copy.keyPlaceholder;
      input.setAttribute("aria-label", copy.apiKey);
      input.value = state.keyDraft;
      input.disabled = !!state.busy || !canWrite();
      input.addEventListener("input", function () {
        state.keyDraft = input.value;
        state.keyError = "";
        state.keyOk = "";
      });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          writeKey();
        }
      });

      var replace = document.createElement("button");
      replace.className = "action";
      replace.id = "key-replace";
      replace.type = "button";
      replace.textContent = copy.replaceKey;
      replace.disabled = !!state.busy || !canWrite();
      replace.addEventListener("click", function (event) {
        event.preventDefault();
        writeKey();
      });

      entry.appendChild(input);
      entry.appendChild(replace);
      made.control.appendChild(entry);

      var message = state.keyError || state.keyOk || copy.keyHidden;
      var tone = state.keyError ? "error" : (state.keyOk ? "ok" : "");
      var note = noteNode(message, tone);
      note.classList.add("key-note");
      made.control.appendChild(note);
      return made.row;
    }

    function dirRow() {
      var copy = t();
      var made = makeRow(copy.path);
      var line = document.createElement("div");
      line.className = "dir-line";

      var value = readOnlyValue(state.summary.workingDir || copy.missing, {
        missing: !state.summary.workingDir,
        path: true,
        title: state.summary.workingDir,
      });
      state.pathEl = value;

      var choose = document.createElement("button");
      choose.className = "action";
      choose.id = "dir-choose";
      choose.type = "button";
      choose.textContent = copy.chooseFolder;
      choose.disabled = !!state.busy || !canWrite() ||
        typeof (bridge() || {}).chooseFolder !== "function";
      choose.addEventListener("click", function (event) {
        event.preventDefault();
        chooseFolder();
      });

      line.appendChild(value);
      line.appendChild(choose);
      made.control.appendChild(line);
      return made.row;
    }

    function segmented(groupLabel, idPrefix, options, activeId, onPick, opts) {
      var config = opts || {};
      var writable = config.canWrite === undefined
        ? (!state.busy && canWrite()) : config.canWrite === true;
      var group = document.createElement("div");
      group.className = "seg-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", groupLabel);
      for (var i = 0; i < options.length; i++) {
        (function (option) {
          var button = document.createElement("button");
          button.className = "seg";
          button.id = idPrefix + "-" + option.id;
          button.type = "button";
          button.textContent = option.label;
          button.setAttribute("aria-pressed", option.id === activeId ? "true" : "false");
          button.disabled = !writable;
          button.addEventListener("click", function (event) {
            event.preventDefault();
            onPick(option.id);
          });
          group.appendChild(button);
        })(options[i]);
      }
      return group;
    }

    // A boolean control matching the segmented pickers' weight: a small track
    // and knob, amber when on, the state word beside it. It is a real button
    // with role=switch, so Space/Enter activate it like any other button.
    function switchControl(label, id, checked, onToggle, disabled, onText, offText) {
      var button = document.createElement("button");
      button.className = "switch";
      button.id = id;
      button.type = "button";
      button.setAttribute("role", "switch");
      button.setAttribute("aria-checked", checked === true ? "true" : "false");
      button.setAttribute("aria-label", label);
      button.disabled = !!disabled;

      var track = document.createElement("span");
      track.className = "switch-track";
      track.setAttribute("aria-hidden", "true");
      var knob = document.createElement("span");
      knob.className = "switch-knob";
      track.appendChild(knob);

      var text = document.createElement("span");
      text.className = "switch-text";
      text.setAttribute("aria-hidden", "true");
      text.textContent = checked === true
        ? (onText || t().on)
        : (offText || t().off);

      button.appendChild(track);
      button.appendChild(text);
      button.addEventListener("click", function (event) {
        event.preventDefault();
        if (button.disabled) return;
        onToggle(checked !== true);
      });
      return button;
    }

    function themeRow() {
      var copy = t();
      var made = makeRow(copy.theme);
      var options = [
        { id: "system", label: copy.themeSystem },
        { id: "vscode", label: copy.themeDark },
        { id: "light", label: copy.themeLight },
      ];
      made.control.appendChild(segmented(
        copy.theme, "theme", options, currentTheme(state.summary), writeTheme));
      return made.row;
    }

    function languageRow() {
      var copy = t();
      var made = makeRow(copy.language);
      var options = [
        { id: "en", label: copy.languageEnglish },
        { id: "zh-CN", label: copy.languageChinese },
      ];
      made.control.appendChild(segmented(
        copy.language, "lang", options, currentLanguage(state.summary), writeLanguage));
      return made.row;
    }

    function versionRow() {
      var copy = t();
      var made = makeRow(copy.appVersion);
      made.control.appendChild(readOnlyValue(state.summary.appVersion || copy.missing, {
        missing: !state.summary.appVersion,
      }));
      return made.row;
    }

    // ── Controls ────────────────────────────────────────────────────────────
    // Every row below writes through the whitelisted bridge. A null value is
    // shown as missing rather than guessed at; "On" uses the normal ink, "Off"
    // the muted one — state, not a new colour.
    function boolText(value) {
      var copy = t();
      if (value === true) return copy.on;
      if (value === false) return copy.off;
      return copy.missing;
    }
    function boolSwitchRow(label, id, value, onToggle, writable, onText, offText) {
      var made = makeRow(label);
      if (value !== true && value !== false) {
        made.control.appendChild(readOnlyValue(t().missing, { missing: true }));
        return made.row;
      }
      made.control.appendChild(switchControl(
        label, id, value, onToggle, !writable, onText, offText));
      return made.row;
    }
    function modeLabel(id) {
      var copy = t();
      if (id === "acceptEdits") return copy.modeAcceptEdits;
      if (id === "dontAsk") return copy.modeDontAsk;
      if (id === "plan") return copy.modePlan;
      if (id === "bypassPermissions") return copy.modeBypass;
      if (id === "default") return copy.modeDefault;
      return "";
    }
    function textSizeRow() {
      var copy = t();
      var made = makeRow(copy.textSize);
      var size = state.summary.fontSize;
      if (!size) {
        made.control.appendChild(readOnlyValue(copy.missing, { missing: true }));
        return made.row;
      }
      var writable = canPrefWrite();
      var stepper = document.createElement("div");
      stepper.className = "stepper";
      stepper.setAttribute("role", "group");
      stepper.setAttribute("aria-label", copy.textSize);

      function stepButton(glyph, id, delta, disabled, ariaLabel) {
        var button = document.createElement("button");
        button.className = "step";
        button.id = id;
        button.type = "button";
        button.textContent = glyph;
        button.setAttribute("aria-label", ariaLabel);
        button.disabled = disabled;
        button.addEventListener("click", function (event) {
          event.preventDefault();
          writeFontSize(size + delta);
        });
        return button;
      }

      var readout = document.createElement("span");
      readout.className = "step-value";
      readout.id = "fontSize-value";
      readout.textContent = size + " px";
      readout.setAttribute("aria-live", "polite");

      stepper.appendChild(stepButton("−", "fontSize-minus", -1,
        !writable || size <= 12, copy.textSizeDown));
      stepper.appendChild(readout);
      stepper.appendChild(stepButton("+", "fontSize-plus", 1,
        !writable || size >= 20, copy.textSizeUp));
      made.control.appendChild(stepper);
      return made.row;
    }
    function permissionRow() {
      var copy = t();
      var made = makeRow(copy.permissionMode);
      var options = [];
      for (var i = 0; i < PERMISSION_MODES.length; i++) {
        var id = PERMISSION_MODES[i];
        options.push({ id: id, label: modeLabel(id) || id });
      }
      made.control.appendChild(segmented(
        copy.permissionMode, "permission", options,
        state.summary.permissionMode, writePermissionMode,
        { canWrite: canPrefWrite() }));
      return made.row;
    }
    // Same mapping AIPA's Settings page uses: P:8 = S, P:10 = M, larger = L.
    // The pet's own default is P:9, which reads as M.
    function petSizeLabel(raw) {
      var text = String(raw || "");
      var value = text.indexOf("P:") === 0 ? Number(text.slice(2))
        : text === "S" ? 8 : text === "M" ? 10 : text === "L" ? 15 : 0;
      if (!isFinite(value) || value <= 0) return "";
      if (value <= 8) return "S";
      if (value <= 10) return "M";
      return "L";
    }
    function petSizeRow() {
      var copy = t();
      var made = makeRow(copy.petSize);
      var options = [
        { id: "S", label: "S" },
        { id: "M", label: "M" },
        { id: "L", label: "L" },
      ];
      made.control.appendChild(segmented(
        copy.petSize, "petSize", options, petSizeLabel(state.summary.petSize),
        writePetSize, { canWrite: canPetPrefWrite() }));
      return made.row;
    }
    function petSoundRow() {
      var copy = t();
      // The switch means "sound on", the way a reader expects, so its
      // on-state is the inverse of the stored `soundMuted` flag.
      var muted = state.summary.petSoundMuted;
      var enabled = muted === true ? false : muted === false ? true : null;
      return boolSwitchRow(
        copy.petSound, "petSoundMuted", enabled,
        function (nextEnabled) {
          writePetBool("soundMuted", "petSoundMuted", "petSoundMuted")(nextEnabled !== true);
        },
        canPetPrefWrite(), copy.on, copy.soundMuted);
    }
    // DND has no persisted pet pref (the pet's schema carries no such key); the
    // live instance owns the state and its menu toggles it. Keep the row as a
    // status read so it never disagrees with what is running.
    function dndRow() {
      var copy = t();
      var made = makeRow(copy.doNotDisturb);
      var value = state.summary.petDoNotDisturb;
      made.control.appendChild(readOnlyValue(boolText(value), {
        missing: value !== true && value !== false,
      }));
      made.control.appendChild(noteNode(copy.dndRuntimeHint, ""));
      return made.row;
    }
    function shortcutRow() {
      var copy = t();
      var made = makeRow(copy.briefShortcut);
      var chord = hostApi && typeof hostApi.shortcut === "string"
        ? hostApi.shortcut.trim() : "";
      made.control.appendChild(readOnlyValue(chord || copy.missing, { missing: !chord }));
      return made.row;
    }
    function petSettingsRow() {
      var copy = t();
      var made = makeRow(copy.petSettings);
      var surface = window.petSurfaceAPI;
      if (surface && typeof surface.action === "function") {
        var open = document.createElement("button");
        open.className = "action";
        open.id = "pet-settings-open";
        open.type = "button";
        open.textContent = copy.open;
        open.setAttribute("aria-label", copy.petSettings);
        open.addEventListener("click", function (event) {
          event.preventDefault();
          // The surface manager closes this window first, then main routes the
          // action to the full pet Settings window.
          surface.action("pet-settings");
        });
        made.control.appendChild(open);
        made.control.appendChild(noteNode(copy.petSettingsHint, ""));
      } else {
        // Menu-hosted fallback (no surface action bridge): nothing to open.
        made.control.appendChild(readOnlyValue(copy.missing, { missing: true }));
      }
      return made.row;
    }

    function appendSection(title, rows, index) {
      var section = makeSection(title, index);
      for (var i = 0; i < rows.length; i++) section.fields.appendChild(rows[i]);
      sectionsEl.appendChild(section.el);
      return section.el;
    }

    function render() {
      var copy = t();
      // A background repaint (models arriving) must not drop the control the
      // user is in. Capture its id before the subtree is replaced.
      var active = sh.activeElement;
      var activeId = active && active.id &&
        (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "BUTTON")
        ? active.id : "";
      sectionsEl.textContent = "";
      state.pathEl = null;

      appendSection(copy.engineModel, [engineRow(), modelRow(), keyRow()], 0);
      appendSection(copy.workingDir, [dirRow()], 1);
      appendSection(copy.behavior, [
        textSizeRow(),
        permissionRow(),
        boolSwitchRow(copy.completionSound, "notifySound", state.summary.notifySound,
          writeAppBool("notifySound", "notifySound", "notifySound"), canPrefWrite()),
        boolSwitchRow(copy.desktopNotifications, "desktopNotifications",
          state.summary.desktopNotifications,
          writeAppBool("desktopNotifications", "desktopNotifications", "desktopNotifications"),
          canPrefWrite()),
      ], 2);
      appendSection(copy.pet, [
        petSizeRow(),
        petSoundRow(),
        dndRow(),
        boolSwitchRow(copy.launchAtLogin, "launchAtLogin", state.summary.launchAtLogin,
          writePetBool("openAtLogin", "launchAtLogin", "launchAtLogin"), canPetPrefWrite()),
        petSettingsRow(),
      ], 3);
      appendSection(copy.appearanceLanguage, [themeRow(), languageRow()], 4);
      appendSection(copy.shortcuts, [shortcutRow()], 5);
      appendSection(copy.version, [versionRow()], 6);

      paintChrome(7);
      if (!state.focusKey && activeId) state.focusKey = activeId;
      restoreFocus();
      scheduleFit();
      reportHeight();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function restoreFocus() {
      if (!state.focusKey) return;
      var id = state.focusKey;
      state.focusKey = "";
      var el = sh.getElementById(id);
      if (!el) return;
      try { el.focus({ preventScroll: true }); } catch (err) {
        try { el.focus(); } catch (err2) { /* gone */ }
      }
    }

    // ── Path fitting ────────────────────────────────────────────────────────
    // A long path is cut in the middle, not the end, so the drive and the
    // filename both stay readable. The character budget is measured against
    // the row's real width rather than guessed, and the full value stays in
    // the tooltip.
    function middleTruncate(value, max) {
      var text = String(value);
      if (text.length <= max) return text;
      if (max <= 1) return "…";
      var keep = max - 1;
      var head = Math.ceil(keep / 2);
      var tail = keep - head;
      return text.slice(0, head) + "…" + (tail > 0 ? text.slice(text.length - tail) : "");
    }
    function fitPath() {
      var el = state.pathEl;
      var full = state.summary.workingDir;
      if (!el || !full) return;
      el.textContent = full;
      el.title = full;
      var available = el.clientWidth;
      if (!available) return;
      if (el.scrollWidth <= available) return;
      var low = 1;
      var high = full.length;
      var best = 0;
      while (low <= high) {
        var mid = (low + high) >> 1;
        el.textContent = middleTruncate(full, mid);
        if (el.scrollWidth <= available) {
          best = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      el.textContent = middleTruncate(full, best || 12);
    }
    function scheduleFit() {
      if (state.fitFrame) return;
      state.fitFrame = requestAnimationFrame(function () {
        state.fitFrame = null;
        fitPath();
      });
    }

    // ── Writes ───────────────────────────────────────────────────────────────
    function writeModel(modelId) {
      if (state.busy || !modelId) return;
      state.busy = "model";
      setNote("", "");
      call("setModel", [modelId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
        } else {
          state.summary.model = textValue(result.model) || modelId;
          setNote(t().saved, "ok");
        }
        state.focusKey = "model-select";
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function writeKey() {
      if (state.busy) return;
      if (!canWrite() || typeof (bridge() || {}).setApiKey !== "function") return;
      var draft = state.keyDraft;
      state.busy = "key";
      state.keyError = "";
      state.keyOk = "";
      setNote("", "");
      call("setApiKey", [draft]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          // A rejected secret is not kept in the field (or in state).
          state.keyDraft = "";
          state.keyError = keyErrorText(result);
          setNote(state.keyError, "error");
          state.focusKey = "key-input";
          render();
          return;
        }
        state.keyDraft = "";
        state.summary.hasApiKey = true;
        if (typeof result.keyCount === "number" && result.keyCount > 0) {
          state.summary.keyCount = result.keyCount;
        }
        state.keyOk = t().keySaved;
        setNote(t().keySaved, "ok");
        state.focusKey = "key-replace";
        render();
      }).catch(function (err) {
        state.busy = "";
        state.keyDraft = "";
        state.keyError = errorText(err) || t().saveFailed;
        setNote(state.keyError, "error");
        state.focusKey = "key-input";
        render();
      });
    }

    function chooseFolder() {
      if (state.busy || typeof (bridge() || {}).chooseFolder !== "function") return;
      state.busy = "folder";
      setNote("", "");
      call("chooseFolder", [state.summary.workingDir]).then(function (result) {
        state.busy = "";
        if (result && result.cancelled) {
          render();
          return;
        }
        if (!result || result.ok !== true || !textValue(result.path)) {
          setNote(result && result.error ? String(result.error).slice(0, 200) : t().saveFailed, "error");
          state.focusKey = "dir-choose";
          render();
          return;
        }
        state.summary.workingDir = textValue(result.path);
        setNote(t().saved, "ok");
        state.focusKey = "dir-choose";
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err) || t().saveFailed, "error");
        state.focusKey = "dir-choose";
        render();
      });
    }

    function applyTheme(themeId) {
      var mode = resolveMode(themeId);
      state.mode = mode;
      host.dataset.mode = mode;
      if (document.documentElement) document.documentElement.dataset.mode = mode;
    }

    function writeTheme(themeId) {
      if (state.busy || THEMES.indexOf(themeId) === -1) return;
      state.busy = "theme";
      setNote("", "");
      call("setTheme", [themeId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
          state.focusKey = "theme-" + currentTheme(state.summary);
          render();
          return;
        }
        state.summary.theme = textValue(result.theme) || themeId;
        applyTheme(state.summary.theme);
        setNote(t().saved, "ok");
        state.focusKey = "theme-" + currentTheme(state.summary);
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function applyLanguage(languageId) {
      if (document.documentElement) {
        document.documentElement.lang = languageId.indexOf("zh") === 0 ? "zh" : "en";
      }
    }

    function writeLanguage(languageId) {
      if (state.busy || LANGUAGES.indexOf(languageId) === -1) return;
      state.busy = "language";
      setNote("", "");
      call("setLanguage", [languageId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
          state.focusKey = "lang-" + currentLanguage(state.summary);
          render();
          return;
        }
        state.summary.language = textValue(result.language) || languageId;
        applyLanguage(state.summary.language);
        setNote(STRINGS[lang()].saved, "ok");
        state.focusKey = "lang-" + currentLanguage(state.summary);
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        state.focusKey = "lang-" + currentLanguage(state.summary);
        render();
      });
    }

    // ── Model list ───────────────────────────────────────────────────────────
    function loadModels() {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject.listModels !== "function") return;
      state.modelsNote = "";
      var cwd = state.summary.workingDir || "";
      call("listModels", [cwd]).then(function (rows) {
        if (state.closing) return;
        state.models = normalizeModels(rows);
        if (!state.models.length) state.modelsNote = t().modelsFailed;
        render();
      }).catch(function () {
        if (state.closing) return;
        state.models = [];
        state.modelsNote = t().modelsFailed;
        render();
      });
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing) return;
      state.summary = emptySummary();
      state.models = [];
      state.modelsNote = "";
      state.keyDraft = "";
      state.keyError = "";
      state.keyOk = "";
      setNote("", "");
      state.failed = false;
      // A reload replaces the confirmed state; do not let an in-flight control
      // roll back to a value from the previous snapshot.
      pendingWrites = Object.create(null);
      render();

      var pending;
      if (hostApi && typeof hostApi.load === "function") {
        try {
          pending = hostApi.load();
        } catch (err) {
          state.failed = true;
          render();
          return;
        }
      } else {
        var apiObject = bridge();
        if (!apiObject || typeof apiObject.load !== "function") return;
        pending = apiObject.load();
      }

      Promise.resolve(pending).then(function (raw) {
        if (state.closing) return;
        state.summary = normalize(raw);
        state.failed = false;
        render();
        loadModels();
      }).catch(function () {
        if (state.closing) return;
        state.summary = emptySummary();
        state.failed = true;
        render();
      });
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostApi.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var hidden = bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0;
        hostApi.reportHeight(Math.ceil(rect.height + hidden));
      });
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }

    function inControl(target) {
      var el = target;
      while (el && el !== sh) {
        var tag = el.tagName;
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return true;
        el = el.parentNode;
      }
      return false;
    }

    // ── Events ───────────────────────────────────────────────────────────────
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (hostApi && typeof hostApi.openInMain === "function") hostApi.openInMain();
    });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (typeof hostApi.close === "function") hostApi.close();
        return;
      }

      // Let a focused field or select own its arrow keys; they are text
      // navigation there, not panel scrolling.
      if (inControl(event.target)) return;

      // Left/Right never escape the panel either; the menu's column is one
      // deliberate Escape away.
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        if (!bodyEl || bodyEl.scrollHeight <= bodyEl.clientHeight) return;
        event.preventDefault();
        event.stopPropagation();
        bodyEl.scrollTop += event.key === "ArrowDown" ? 40 : -40;
      }
    });

    function onWindowResize() {
      scheduleFit();
      reportHeight();
    }
    window.addEventListener("resize", onWindowResize);

    // ── Boot ─────────────────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () {
        scheduleFit();
        reportHeight();
      });
      observer.observe(panel);
    }

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.fitFrame) {
        cancelAnimationFrame(state.fitFrame);
        state.fitFrame = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", onWindowResize);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var started = false;
    function start() {
      if (started) return;
      started = true;
      reload();
    }
    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    setTimeout(start, 150);

    return {
      focus: focusPanel,
      destroy: destroy,
    };
  }

  window.PetSettingsPanel = {
    available: true,
    mount: mount,
  };
})();
