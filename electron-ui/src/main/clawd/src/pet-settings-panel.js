/**
 * pet-settings-panel.js — the read-only Settings summary, hosted in the pet menu.
 *
 * The one page whose subject is AIPA's own configuration. It paints a summary
 * only: the engine and model, whether an API key is configured, the working
 * directory, the appearance/language choice and the app version. It never
 * reads a key or a token — `load()` is held to that shape here, and only the
 * values below are ever adopted.
 *
 * "Edit settings in AIPA" is the only door out: `openInMain()` hands the
 * destination back to main, which focuses the settings window. There is no
 * write channel in this panel or its preload surface.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `api.reportHeight` for the window, and `api.close` (Escape /
 * the back door) to return to its ring. The mount seam is the same as every
 * other panel's — `{ focus, destroy }` — with the panel's data and host hooks
 * collected in one `api` object.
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
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="openAipaBtn" type="button">Edit settings in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SETTINGS",
      scope: "SUMMARY",
      engineModel: "Engine & model",
      engine: "Engine",
      model: "Model",
      apiKey: "API key",
      configured: "✓ Configured",
      notConfigured: "Not configured",
      workingDir: "Working directory",
      path: "Path",
      appearanceLanguage: "Appearance & language",
      theme: "Theme",
      language: "Language",
      version: "Version",
      appVersion: "App version",
      missing: "—",
      readOnlyNote: "Read-only · edit in AIPA",
      openSettings: "Edit settings in AIPA",
      loadFailed: "Could not read settings.",
      themeLight: "Light",
      themeDark: "Dark",
      themeSystem: "System",
      languageEnglish: "English",
      languageChinese: "Chinese",
      languageKorean: "Korean",
    },
    zh: {
      eyebrow: "设置",
      scope: "摘要",
      engineModel: "引擎与模型",
      engine: "引擎",
      model: "模型",
      apiKey: "API 密钥",
      configured: "✓ 已配置",
      notConfigured: "未配置",
      workingDir: "工作目录",
      path: "路径",
      appearanceLanguage: "外观与语言",
      theme: "主题",
      language: "语言",
      version: "版本",
      appVersion: "应用版本",
      missing: "—",
      readOnlyNote: "只读 · 在 AIPA 中修改",
      openSettings: "在 AIPA 中修改设置",
      loadFailed: "无法读取设置。",
      themeLight: "浅色",
      themeDark: "深色",
      themeSystem: "跟随系统",
      languageEnglish: "英语",
      languageChinese: "中文",
      languageKorean: "韩语",
    },
    ko: {
      eyebrow: "설정",
      scope: "요약",
      engineModel: "엔진 및 모델",
      engine: "엔진",
      model: "모델",
      apiKey: "API 키",
      configured: "✓ 설정됨",
      notConfigured: "설정 안 됨",
      workingDir: "작업 폴더",
      path: "경로",
      appearanceLanguage: "모양 및 언어",
      theme: "테마",
      language: "언어",
      version: "버전",
      appVersion: "앱 버전",
      missing: "—",
      readOnlyNote: "읽기 전용 · AIPA에서 수정",
      openSettings: "AIPA에서 설정 변경",
      loadFailed: "설정을 읽지 못했습니다.",
      themeLight: "라이트",
      themeDark: "다크",
      themeSystem: "시스템",
      languageEnglish: "영어",
      languageChinese: "중국어",
      languageKorean: "한국어",
    },
  };

  function mount(host, api) {
    var hostApi = api || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-settings-panel.css">' + TEMPLATE;
    if (hostApi.mode) host.dataset.mode = hostApi.mode;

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
    // `load()` is another process's data; only these fields are adopted, and
    // only strings/booleans reach the paint. A key or token in the payload has
    // no field here to land in.
    function emptySummary() {
      return {
        model: "",
        workingDir: "",
        theme: "",
        language: "",
        hasApiKey: null,
        appVersion: "",
        engine: "",
      };
    }
    function normalize(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      return {
        model: textValue(source.model),
        workingDir: textValue(source.workingDir),
        theme: textValue(source.theme),
        language: textValue(source.language),
        hasApiKey: typeof source.hasApiKey === "boolean" ? source.hasApiKey : null,
        appVersion: textValue(source.appVersion),
        engine: textValue(source.engine),
      };
    }

    function themeText(raw) {
      var copy = t();
      var key = raw.toLowerCase();
      if (key === "light") return copy.themeLight;
      if (key === "dark") return copy.themeDark;
      if (key === "system" || key === "auto") return copy.themeSystem;
      return raw;
    }
    function languageText(raw) {
      var copy = t();
      var key = raw.toLowerCase();
      if (key.indexOf("zh") === 0) return copy.languageChinese;
      if (key.indexOf("ko") === 0) return copy.languageKorean;
      if (key.indexOf("en") === 0) return copy.languageEnglish;
      return raw;
    }

    function sectionsFor(summary) {
      var copy = t();
      var keyField = { label: copy.apiKey, value: copy.missing, missing: true };
      if (summary.hasApiKey === true) {
        keyField = { label: copy.apiKey, value: copy.configured, tone: "ok" };
      } else if (summary.hasApiKey === false) {
        keyField = { label: copy.apiKey, value: copy.notConfigured };
      }
      return [
        {
          title: copy.engineModel,
          fields: [
            { label: copy.engine, value: summary.engine || copy.missing, missing: !summary.engine },
            { label: copy.model, value: summary.model || copy.missing, missing: !summary.model },
            keyField,
          ],
        },
        {
          title: copy.workingDir,
          fields: [
            {
              label: copy.path,
              value: summary.workingDir || copy.missing,
              missing: !summary.workingDir,
              path: true,
              full: summary.workingDir,
            },
          ],
        },
        {
          title: copy.appearanceLanguage,
          fields: [
            {
              label: copy.theme,
              value: summary.theme ? themeText(summary.theme) : copy.missing,
              missing: !summary.theme,
            },
            {
              label: copy.language,
              value: summary.language ? languageText(summary.language) : copy.missing,
              missing: !summary.language,
            },
          ],
        },
        {
          title: copy.version,
          fields: [
            {
              label: copy.appVersion,
              value: summary.appVersion || copy.missing,
              missing: !summary.appVersion,
            },
          ],
        },
      ];
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function paintChrome(count) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(count);
      countEl.setAttribute("data-zero", count === 0 ? "true" : "false");
      footNoteEl.textContent = state.failed ? copy.loadFailed : copy.readOnlyNote;
      footNoteEl.classList.toggle("is-error", state.failed);
      openAipaBtn.textContent = copy.openSettings;
    }

    function makeSection(section, index) {
      var el = document.createElement("section");
      el.className = "section";

      var title = document.createElement("h3");
      title.className = "section-title";
      title.id = "settings-section-" + index;
      title.textContent = section.title;
      el.setAttribute("aria-labelledby", title.id);
      el.appendChild(title);

      var fields = document.createElement("div");
      fields.className = "fields";
      for (var i = 0; i < section.fields.length; i++) {
        var field = section.fields[i];
        var row = document.createElement("div");
        row.className = "field";

        var label = document.createElement("span");
        label.className = "field-label";
        label.textContent = field.label;

        var value = document.createElement("span");
        value.className = "field-value";
        if (field.missing) value.classList.add("is-missing");
        if (field.tone === "ok") value.classList.add("is-ok");
        if (field.path) value.classList.add("is-path");
        value.textContent = field.value;
        if (field.full) value.title = field.full;
        if (field.path) state.pathEl = value;

        row.appendChild(label);
        row.appendChild(value);
        fields.appendChild(row);
      }
      el.appendChild(fields);
      return el;
    }

    function render() {
      var sections = sectionsFor(state.summary);
      sectionsEl.textContent = "";
      state.pathEl = null;
      for (var i = 0; i < sections.length; i++) {
        sectionsEl.appendChild(makeSection(sections[i], i));
      }
      paintChrome(sections.length);
      scheduleFit();
      reportHeight();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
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

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing) return;
      state.summary = emptySummary();
      state.failed = false;
      render();
      if (!hostApi || typeof hostApi.load !== "function") return;

      var pending;
      try {
        pending = hostApi.load();
      } catch (err) {
        if (!state.closing) {
          state.failed = true;
          render();
        }
        return;
      }
      Promise.resolve(pending).then(function (raw) {
        if (state.closing) return;
        state.summary = normalize(raw);
        state.failed = false;
        render();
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
