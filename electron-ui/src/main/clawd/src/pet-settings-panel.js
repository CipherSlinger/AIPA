/**
 * pet-settings-panel.js — the editable Settings surface, hosted in its own
 * window (and still mountable from the menu's slot).
 *
 * Five controls cover the settings people actually change day to day:
 *
 *   model        → prefs:set('model')          (the model picker's own key)
 *   API key      → config:setApiKey            (the renderer's key channel;
 *                  an active apiKeyPool entry is replaced in the preload, so
 *                  the pool keeps winning the way it already does)
 *   folder       → fs:showOpenDialog → prefs:set('workingDir')
 *   theme        → prefs:set('theme')          (the same three ids)
 *   language     → prefs:set('language')       (the same two choices)
 *
 * The rest of the bridge is read-only, so everything else is a status row:
 * engine/version, plus text size, permission mode, notification sound, desktop
 * alerts, pet size/sound/DND and launch at login. Those values travel on the
 * same `pet-settings:summary` channel; the surface preload has no write for
 * them, so editing stays in AIPA Settings (the footer) or the full pet
 * Settings window (the Pet section's Open row).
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
      launchAtLogin: "Launch at login",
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
      launchAtLogin: "开机启动",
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
      launchAtLogin: "로그인 시 실행",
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

    function segmented(groupLabel, idPrefix, options, activeId, onPick) {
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
          button.disabled = !!state.busy || !canWrite();
          button.addEventListener("click", function (event) {
            event.preventDefault();
            onPick(option.id);
          });
          group.appendChild(button);
        })(options[i]);
      }
      return group;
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

    // ── Status rows ──────────────────────────────────────────────────────────
    // These settings are read-only on this bridge: the surface preload exposes
    // writes for model, key, folder, theme and language only. The values come
    // from the same summary channel; the full AIPA / pet Settings windows own
    // the edits. "On" uses the normal ink, "Off" the muted one — state, not a
    // new colour.
    function boolText(value) {
      var copy = t();
      if (value === true) return copy.on;
      if (value === false) return copy.off;
      return copy.missing;
    }
    function boolRow(label, value) {
      var made = makeRow(label);
      made.control.appendChild(readOnlyValue(boolText(value), { missing: value !== true }));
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
      made.control.appendChild(readOnlyValue(size ? size + " px" : copy.missing, {
        missing: !size,
      }));
      return made.row;
    }
    function permissionRow() {
      var copy = t();
      var made = makeRow(copy.permissionMode);
      var label = modeLabel(state.summary.permissionMode);
      made.control.appendChild(readOnlyValue(label || copy.missing, { missing: !label }));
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
      var label = petSizeLabel(state.summary.petSize);
      made.control.appendChild(readOnlyValue(label || copy.missing, { missing: !label }));
      return made.row;
    }
    function petSoundRow() {
      var copy = t();
      var made = makeRow(copy.petSound);
      var muted = state.summary.petSoundMuted;
      var text = muted === true ? copy.soundMuted : boolText(muted);
      made.control.appendChild(readOnlyValue(text, { missing: muted !== false }));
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
        boolRow(copy.completionSound, state.summary.notifySound),
        boolRow(copy.desktopNotifications, state.summary.desktopNotifications),
      ], 2);
      appendSection(copy.pet, [
        petSizeRow(),
        petSoundRow(),
        boolRow(copy.doNotDisturb, state.summary.petDoNotDisturb),
        boolRow(copy.launchAtLogin, state.summary.launchAtLogin),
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
