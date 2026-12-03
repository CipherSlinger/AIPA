/**
 * pet-plugins-panel.js — the Plugin Center, hosted in its own pet surface.
 *
 * Two groups, and the grouping is the point of the page:
 *
 *   Plugins   every valid entry from `plugin:nav:list`. Each row names the
 *             plugin in the panel's language, prints its version and source,
 *             and offers the two gestures the centre exists for: open it in
 *             its own window, or pin it to the desktop as a widget.
 *   Built-in  AIPA's own pages that deliberately live with the plugins.
 *             Notes is here because it is a page the pet owns, not an
 *             installed add-on. Built-in pages open, but cannot be pinned:
 *             there is no plugin manifest behind them, so there is no
 *             plugin id for a widget to host.
 *
 * The list is refreshed on the `pet-plugin-nav-updated` push (main broadcasts
 * it after a rescan) and every time the window regains focus. An invalid
 * plugin is shown with its error and no actions — an unreadable manifest is
 * still worth naming. An empty directory says so and says where plugins go.
 *
 * Dragging a row out of the window is the pointer gesture: `dragstart` records
 * the plugin, `dragend` carries the screen point of the drop, and main clamps
 * it to the work area before creating the widget. The Pin button is the
 * keyboard/accessible path to the same action. A plugin that already has a
 * widget is never duplicated: `widgets:create` focuses the existing one and
 * says so.
 *
 * The bridge is narrow: `pluginsCenterAPI` can only list, reload and open a
 * plugin; `widgetsAPI` can only list, create, update, remove and restore the
 * widgets main already validates.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1">
    <header class="head">
      <span class="eyebrow" id="eyebrow">PLUGIN CENTER</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <button class="refresh" id="refreshBtn" type="button">Refresh</button>
    </header>
    <div class="body" id="body">
      <section class="group" id="pluginsGroup">
        <div class="group-head">
          <span class="group-title" id="pluginsTitle">Plugins</span>
          <span class="group-count" id="pluginsCount"></span>
        </div>
        <p class="group-copy" id="pluginsCopy"></p>
        <div class="rows" id="pluginRows"></div>
        <div class="empty" id="pluginsEmpty" hidden></div>
      </section>
      <section class="group" id="builtinGroup">
        <div class="group-head">
          <span class="group-title" id="builtinTitle">Built-in</span>
        </div>
        <p class="group-copy" id="builtinCopy"></p>
        <div class="rows" id="builtinRows"></div>
      </section>
    </div>
    <footer class="foot">
      <span class="foot-note" id="notice" aria-live="polite"></span>
      <span class="foot-hint" id="footHint"></span>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "PLUGIN CENTER",
      refresh: "Refresh",
      pluginsTitle: "Plugins",
      pluginsCopy: "Installed add-ons. Open one in its own window, or drag it out (or use Pin) to keep it on the desktop.",
      builtinTitle: "Built-in",
      builtinCopy: "AIPA's own pages ship with the app. They open here but stay out of the desktop pin list — only installed plugins can become widgets.",
      open: "Open",
      pin: "Pin to desktop",
      pinned: "On desktop",
      invalid: "Invalid",
      sourceGlobal: "Global",
      sourceWorkspace: "Workspace",
      version: "v{version}",
      noVersion: "No version",
      emptyTitle: "No plugins installed",
      emptyHint: "Put a plugin folder with a plugin.json in ~/.aipa/plugins, then press Refresh.",
      loadFailed: "Could not read the plugin list",
      retry: "Retry",
      pinnedNow: "Pinned to the desktop.",
      pinnedExisting: "Already on the desktop — brought it to the front.",
      pinnedDefault: "Pinned at the default position (the drop point was outside the window).",
      pinFailed: "Could not pin {name}.",
      openedFailed: "Could not open {name}.",
      notesName: "Notes",
      notesDesc: "AIPA's built-in notes page. Edits save as you type.",
      builtinTag: "Built-in",
      countOne: "{n} plugin",
      countMany: "{n} plugins",
      invalidNote: "Fix the manifest or remove the folder, then Refresh.",
      footHint: "Drag a row out, or use Pin · Esc closes",
      widgetList: "{n} on desktop",
      notBridge: "This surface is missing its bridge.",
    },
    zh: {
      eyebrow: "插件中心",
      refresh: "刷新",
      pluginsTitle: "插件",
      pluginsCopy: "已安装的扩展。可以在独立窗口中打开，也可以把卡片拖出去（或用「固定到桌面」）让它常驻桌面。",
      builtinTitle: "内置",
      builtinCopy: "AIPA 自带页面随应用一起发布。它们可以在这里打开，但不会进入桌面固定列表——只有已安装的插件能变成桌面小组件。",
      open: "打开",
      pin: "固定到桌面",
      pinned: "已在桌面",
      invalid: "无效",
      sourceGlobal: "全局",
      sourceWorkspace: "工作区",
      version: "v{version}",
      noVersion: "无版本号",
      emptyTitle: "还没有安装插件",
      emptyHint: "把带 plugin.json 的插件文件夹放进 ~/.aipa/plugins，然后点「刷新」。",
      loadFailed: "无法读取插件列表",
      retry: "重试",
      pinnedNow: "已固定到桌面。",
      pinnedExisting: "已经在桌面上——已把它带到最前面。",
      pinnedDefault: "已固定在默认位置（拖放点不在窗口外）。",
      pinFailed: "无法固定 {name}。",
      openedFailed: "无法打开 {name}。",
      notesName: "笔记",
      notesDesc: "AIPA 内置的笔记页面，输入时自动保存。",
      builtinTag: "内置",
      countOne: "{n} 个插件",
      countMany: "{n} 个插件",
      invalidNote: "修好清单或移除该文件夹，然后刷新。",
      footHint: "拖出卡片，或使用「固定」· Esc 关闭",
      widgetList: "桌面 {n} 个",
      notBridge: "此界面缺少桥接。",
    },
    ko: {
      eyebrow: "플러그인",
      refresh: "새로고침",
      pluginsTitle: "플러그인",
      pluginsCopy: "설치된 확장 기능입니다. 자체 창에서 열거나, 카드를 밖으로 끌어(또는 '바탕화면에 고정'으로) 바탕화면에 둘 수 있습니다.",
      builtinTitle: "내장",
      builtinCopy: "AIPA 자체 페이지는 앱과 함께 제공됩니다. 여기서 열 수 있지만 바탕화면 고정 목록에는 들어가지 않습니다. 설치된 플러그인만 위젯이 될 수 있습니다.",
      open: "열기",
      pin: "바탕화면에 고정",
      pinned: "바탕화면에 있음",
      invalid: "잘못됨",
      sourceGlobal: "전역",
      sourceWorkspace: "작업 공간",
      version: "v{version}",
      noVersion: "버전 없음",
      emptyTitle: "설치된 플러그인이 없습니다",
      emptyHint: "plugin.json이 있는 플러그인 폴더를 ~/.aipa/plugins에 넣고 '새로고침'을 누르세요.",
      loadFailed: "플러그인 목록을 읽을 수 없습니다",
      retry: "다시 시도",
      pinnedNow: "바탕화면에 고정했습니다.",
      pinnedExisting: "이미 바탕화면에 있습니다. 맨 앞으로 가져왔습니다.",
      pinnedDefault: "기본 위치에 고정했습니다(놓은 지점이 창 밖이 아니었습니다).",
      pinFailed: "{name}을(를) 고정할 수 없습니다.",
      openedFailed: "{name}을(를) 열 수 없습니다.",
      notesName: "노트",
      notesDesc: "AIPA 내장 노트 페이지입니다. 입력하면 자동으로 저장됩니다.",
      builtinTag: "내장",
      countOne: "플러그인 {n}개",
      countMany: "플러그인 {n}개",
      invalidNote: "매니페스트를 고치거나 폴더를 제거한 뒤 새로고침하세요.",
      footHint: "카드를 밖으로 끌거나 '고정' 사용 · Esc 닫기",
      widgetList: "바탕화면 {n}개",
      notBridge: "이 화면에 브리지가 없습니다.",
    },
  };

  var PLUGIN_GLYPH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4.4h4v2.2a2.1 2.1 0 0 0 4.2 0V4.4h1.4v5h-2.2a2.1 2.1 0 0 0 0 4.2h2.2v5h-5v-2.2a2.1 2.1 0 0 0-4.2 0v2.2h-5v-5h2.2a2.1 2.1 0 0 0 0-4.2H4.4v-5h5z"/></svg>';
  var NOTES_GLYPH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 4.4h9.4l4.2 4.2v11H5.2z"/><path d="M14.6 4.4v4.2h4.2"/><path d="M8.4 12h7.2M8.4 15.2h4.8"/></svg>';

  var BUILTIN_PAGES = [
    {
      id: "notes",
      name: { en: "Notes", zh: "笔记", ko: "노트" },
      desc: { en: "AIPA's built-in notes page. Edits save as you type.", zh: "AIPA 内置的笔记页面，输入时自动保存。", ko: "AIPA 내장 노트 페이지입니다. 입력하면 자동으로 저장됩니다." },
      glyph: NOTES_GLYPH,
    },
  ];

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-plugins-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var pluginsApi = window.pluginsCenterAPI || null;
    var widgetsApi = window.widgetsAPI || null;

    var panel = sh.getElementById("panel");
    var bodyEl = sh.getElementById("body");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var refreshBtn = sh.getElementById("refreshBtn");
    var pluginsTitle = sh.getElementById("pluginsTitle");
    var pluginsCopy = sh.getElementById("pluginsCopy");
    var pluginsCount = sh.getElementById("pluginsCount");
    var pluginRows = sh.getElementById("pluginRows");
    var pluginsEmpty = sh.getElementById("pluginsEmpty");
    var builtinTitle = sh.getElementById("builtinTitle");
    var builtinCopy = sh.getElementById("builtinCopy");
    var builtinRows = sh.getElementById("builtinRows");
    var noticeEl = sh.getElementById("notice");
    var footHint = sh.getElementById("footHint");

    var state = {
      plugins: [],
      widgets: [],
      loading: true,
      failed: false,
      notice: "",
      noticeTimer: null,
      dragId: "",
      closing: false,
      loadToken: 0,
      heightFrame: null,
    };
    var observer = null;

    function lang() {
      var code = (document.documentElement.lang || "en").toLowerCase();
      if (code.indexOf("zh") === 0) return "zh";
      if (code.indexOf("ko") === 0) return "ko";
      return "en";
    }
    function t() { return STRINGS[lang()] || STRINGS.en; }
    function fmt(template, values) {
      var out = String(template || "");
      for (var key in values) {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
          out = out.split("{" + key + "}").join(String(values[key]));
        }
      }
      return out;
    }
    function el(tag, className, textValue) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (textValue !== undefined) node.textContent = textValue;
      return node;
    }
    function pluginName(row) {
      var manifest = row && typeof row === "object" ? row : {};
      var useZh = lang() === "zh";
      var primary = useZh ? manifest.name : manifest.nameEn;
      return primary || manifest.name || manifest.id || "";
    }
    function pluginDescription(row) {
      var manifest = row && typeof row === "object" ? row : {};
      var useZh = lang() === "zh";
      return (useZh ? manifest.description : manifest.descriptionEn) ||
        manifest.description || manifest.descriptionEn || "";
    }
    function knownWidget(pluginId) {
      for (var i = 0; i < state.widgets.length; i++) {
        if (state.widgets[i] && state.widgets[i].pluginId === pluginId) return true;
      }
      return false;
    }

    function setNotice(text) {
      state.notice = text || "";
      noticeEl.textContent = state.notice;
      if (state.noticeTimer) clearTimeout(state.noticeTimer);
      state.noticeTimer = null;
      if (!state.notice) return;
      state.noticeTimer = setTimeout(function () {
        state.notice = "";
        noticeEl.textContent = "";
      }, 4200);
    }

    // ── Paint ───────────────────────────────────────────────────────────────
    function paintChrome() {
      var strings = t();
      eyebrowEl.textContent = strings.eyebrow;
      pluginsTitle.textContent = strings.pluginsTitle;
      pluginsCopy.textContent = strings.pluginsCopy;
      builtinTitle.textContent = strings.builtinTitle;
      builtinCopy.textContent = strings.builtinCopy;
      refreshBtn.textContent = strings.refresh;
      refreshBtn.title = strings.refresh;
      footHint.textContent = strings.footHint;
      panel.setAttribute("aria-label", strings.eyebrow);
    }

    function actionButton(label, className, onClick) {
      var btn = el("button", "act " + (className || ""), label);
      btn.type = "button";
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return btn;
    }

    function makePluginRow(row) {
      var strings = t();
      var valid = row && row.valid !== false;
      var id = row && typeof row.id === "string" ? row.id : "";
      var card = el("div", "card" + (valid ? "" : " is-invalid"));
      card.dataset.id = id;
      if (valid) {
        card.draggable = true;
        card.title = strings.footHint;
      }

      var mark = el("span", "card-mark");
      mark.innerHTML = PLUGIN_GLYPH;
      card.appendChild(mark);

      var main = el("div", "card-main");
      main.appendChild(el("span", "card-name", pluginName(row)));
      var meta = el("span", "card-meta");
      var version = row && typeof row.version === "string" && row.version
        ? fmt(strings.version, { version: row.version })
        : strings.noVersion;
      var source = row && row.source === "workspace" ? strings.sourceWorkspace : strings.sourceGlobal;
      meta.textContent = valid
        ? version + " · " + source
        : strings.invalid + (row && row.error ? " · " + String(row.error) : "");
      main.appendChild(meta);
      var description = pluginDescription(row);
      if (description) main.appendChild(el("span", "card-desc", description));
      card.appendChild(main);

      var actions = el("div", "card-actions");
      if (valid) {
        actions.appendChild(actionButton(strings.open, "open", function () { openPlugin(id); }));
        var pinned = knownWidget(id);
        actions.appendChild(actionButton(
          pinned ? strings.pinned : strings.pin,
          "pin" + (pinned ? " is-pinned" : ""),
          function () { pinPlugin(id, null); }
        ));
      } else {
        actions.appendChild(el("span", "card-note", strings.invalidNote));
      }
      card.appendChild(actions);

      if (valid) {
        card.addEventListener("dragstart", function (event) {
          if (!widgetsApi) {
            event.preventDefault();
            return;
          }
          state.dragId = id;
          card.classList.add("is-dragging");
          try {
            event.dataTransfer.setData("text/plain", "aipa-plugin:" + id);
            event.dataTransfer.effectAllowed = "copy";
          } catch (err) { /* a restricted drag data store is not fatal */ }
        });
        card.addEventListener("dragend", function (event) {
          card.classList.remove("is-dragging");
          var dragged = state.dragId;
          state.dragId = "";
          if (!dragged) return;
          var x = typeof event.screenX === "number" && isFinite(event.screenX) ? Math.round(event.screenX) : 0;
          var y = typeof event.screenY === "number" && isFinite(event.screenY) ? Math.round(event.screenY) : 0;
          if (x === 0 && y === 0) {
            // Chromium sometimes reports 0,0 when the drag leaves the window.
            // The pin still happens, at the default spot, and the notice says
            // which position was used rather than pretending the point was used.
            pinPlugin(dragged, null, true);
            return;
          }
          if (!pointOutsideWindow(x, y)) return;
          pinPlugin(dragged, { x: x, y: y });
        });
      }
      return card;
    }

    function makeBuiltinRow(page) {
      var strings = t();
      var card = el("div", "card is-builtin");
      card.dataset.id = page.id;
      var mark = el("span", "card-mark");
      mark.innerHTML = page.glyph;
      card.appendChild(mark);
      var main = el("div", "card-main");
      main.appendChild(el("span", "card-name", page.name[lang()] || page.name.en));
      main.appendChild(el("span", "card-meta", strings.builtinTag));
      main.appendChild(el("span", "card-desc", page.desc[lang()] || page.desc.en));
      card.appendChild(main);
      var actions = el("div", "card-actions");
      actions.appendChild(actionButton(strings.open, "open", function () { openBuiltin(page.id); }));
      card.appendChild(actions);
      return card;
    }

    function render() {
      var strings = t();
      paintChrome();

      pluginRows.textContent = "";
      var valid = 0;
      for (var i = 0; i < state.plugins.length; i++) {
        var row = state.plugins[i];
        if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id) continue;
        pluginRows.appendChild(makePluginRow(row));
        if (row.valid !== false) valid += 1;
      }
      pluginsCount.textContent = state.plugins.length
        ? fmt(state.plugins.length === 1 ? strings.countOne : strings.countMany, { n: state.plugins.length })
        : "";
      countEl.textContent = String(valid);
      countEl.dataset.zero = valid ? "false" : "true";

      pluginsEmpty.hidden = state.plugins.length > 0 || state.loading;
      if (!pluginsEmpty.hidden) {
        pluginsEmpty.textContent = "";
        if (state.failed) {
          pluginsEmpty.appendChild(el("div", "empty-title", strings.loadFailed));
          var retry = actionButton(strings.retry, "open", function () { load(true); });
          pluginsEmpty.appendChild(retry);
        } else if (!state.loading) {
          pluginsEmpty.appendChild(el("div", "empty-title", strings.emptyTitle));
          pluginsEmpty.appendChild(el("div", "empty-hint", strings.emptyHint));
        }
      }

      builtinRows.textContent = "";
      for (var b = 0; b < BUILTIN_PAGES.length; b++) {
        builtinRows.appendChild(makeBuiltinRow(BUILTIN_PAGES[b]));
      }

      if (state.widgets.length) {
        pluginsCount.textContent = (pluginsCount.textContent ? pluginsCount.textContent + " · " : "") +
          fmt(strings.widgetList, { n: state.widgets.length });
      }
      scheduleHeight();
    }

    // ── Actions ─────────────────────────────────────────────────────────────
    function pointOutsideWindow(x, y) {
      var left = window.screenX;
      var top = window.screenY;
      if (typeof left !== "number" || typeof top !== "number") return true;
      var right = left + (window.outerWidth || window.innerWidth || 0);
      var bottom = top + (window.outerHeight || window.innerHeight || 0);
      return x < left || y < top || x > right || y > bottom;
    }

    function openPlugin(id) {
      if (!pluginsApi || typeof pluginsApi.openPlugin !== "function") {
        setNotice(t().notBridge);
        return;
      }
      var ok = false;
      try { ok = pluginsApi.openPlugin(id) !== false; } catch (err) { ok = false; }
      if (!ok) setNotice(fmt(t().openedFailed, { name: id }));
    }

    function openBuiltin(id) {
      if (!pluginsApi || typeof pluginsApi.openBuiltin !== "function") {
        setNotice(t().notBridge);
        return;
      }
      try { pluginsApi.openBuiltin(id); } catch (err) {
        setNotice(fmt(t().openedFailed, { name: id }));
      }
    }

    function pinPlugin(id, point, coordinateFallback) {
      if (!widgetsApi || typeof widgetsApi.create !== "function") {
        setNotice(t().notBridge);
        return;
      }
      var answer = null;
      try {
        answer = widgetsApi.create(id, point || undefined);
      } catch (err) {
        answer = null;
      }
      Promise.resolve(answer).then(function (result) {
        if (state.closing) return;
        if (!result || result.ok !== true) {
          setNotice(fmt(t().pinFailed, { name: id }));
          return;
        }
        if (result.focused === true) setNotice(t().pinnedExisting);
        else if (coordinateFallback) setNotice(t().pinnedDefault);
        else setNotice(t().pinnedNow);
        load(false);
      }).catch(function () {
        if (!state.closing) setNotice(fmt(t().pinFailed, { name: id }));
      });
    }

    // ── Data ────────────────────────────────────────────────────────────────
    function adoptPlugins(answer) {
      if (!answer || answer.ok !== true || !Array.isArray(answer.rows)) {
        state.failed = true;
        state.plugins = [];
        return;
      }
      state.failed = false;
      state.plugins = answer.rows;
    }

    function load(showLoading) {
      if (state.closing) return;
      if (showLoading) {
        state.loading = true;
        render();
      }
      state.loadToken += 1;
      var token = state.loadToken;
      var listPromise = pluginsApi && typeof pluginsApi.list === "function"
        ? Promise.resolve(pluginsApi.list()).catch(function () { return { ok: false, rows: [] }; })
        : Promise.resolve({ ok: false, rows: [] });
      var widgetPromise = widgetsApi && typeof widgetsApi.list === "function"
        ? Promise.resolve(widgetsApi.list()).catch(function () { return []; })
        : Promise.resolve([]);
      Promise.all([listPromise, widgetPromise]).then(function (results) {
        if (state.closing || token !== state.loadToken) return;
        adoptPlugins(results[0]);
        state.widgets = Array.isArray(results[1]) ? results[1] : [];
        state.loading = false;
        render();
      });
    }

    function reloadFromDisk() {
      if (state.closing || state.dragId) return;
      if (!pluginsApi || typeof pluginsApi.reload !== "function") {
        load(false);
        return;
      }
      Promise.resolve(pluginsApi.reload()).then(function (answer) {
        if (state.closing) return;
        adoptPlugins(answer);
        state.loading = false;
        render();
      }).catch(function () {
        if (!state.closing) load(false);
      });
    }

    // ── Height ──────────────────────────────────────────────────────────────
    function scheduleHeight() {
      if (state.heightFrame) return;
      state.heightFrame = window.requestAnimationFrame(function () {
        state.heightFrame = null;
        reportHeight();
      });
    }

    function reportHeight() {
      if (state.closing || typeof hostOptions.reportHeight !== "function") return;
      var head = sh.querySelector(".head");
      var foot = sh.querySelector(".foot");
      var content = (head ? head.offsetHeight : 0) +
        (bodyEl ? bodyEl.scrollHeight : 0) +
        (foot ? foot.offsetHeight : 0) + 24;
      hostOptions.reportHeight(Math.ceil(content));
    }

    // ── Events ──────────────────────────────────────────────────────────────
    refreshBtn.addEventListener("click", function (event) {
      event.preventDefault();
      reloadFromDisk();
    });

    if (pluginsApi && typeof pluginsApi.onUpdate === "function") {
      pluginsApi.onUpdate(function () { load(false); });
    }

    window.addEventListener("focus", function () {
      if (!state.closing) load(false);
    });

    window.addEventListener("resize", reportHeight);

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || event.repeat || event.isComposing || event.keyCode === 229) return;
      // The page's own Escape closes the surface; a nested control that wants
      // the key can stop it first.
      if (typeof hostOptions.close === "function") hostOptions.close();
    });

    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { scheduleHeight(); });
      observer.observe(bodyEl);
    }

    function focusPanel() {
      var first = pluginRows.querySelector("button") || builtinRows.querySelector("button") || refreshBtn;
      try { first.focus({ preventScroll: true }); } catch (err) { /* not focusable yet */ }
    }

    function destroy() {
      state.closing = true;
      state.loadToken += 1;
      if (state.noticeTimer) clearTimeout(state.noticeTimer);
      if (state.heightFrame) {
        try { window.cancelAnimationFrame(state.heightFrame); } catch (err) { /* gone */ }
        state.heightFrame = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      panel.classList.add("visible");
      load(true);
    }
    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    setTimeout(start, 150);

    return { focus: focusPanel, destroy: destroy };
  }

  window.PetPluginsPanel = { available: true, mount: mount };
})();
