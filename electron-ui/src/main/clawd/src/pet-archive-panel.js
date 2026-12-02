/**
 * pet-archive-panel.js — the read-only Archive page, hosted in the pet menu.
 *
 * AIPA's archived-conversation list. It reads `session:list` (the same rows
 * the renderer's sidebar and History page read) and the existing
 * `archivedSessions` preference, then paints only the rows whose ids appear in
 * that preference. Each row carries the title (or first prompt), the relative
 * time, the origin (automation, plugin, or the user) and the message count.
 * Selecting one shows the same short preview as History — id, time, origin,
 * message count, and the last prompt when the row carries one — never a
 * transcript: this module never asks main to load a conversation.
 *
 * "Open in AIPA" is the only door out: the preload sends the menu's existing
 * `session:<id>` action, which main turns into `menu:openSession` on the main
 * window. There is no write channel in this panel or its preload surface; the
 * archived set is only ever read, never changed here.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Archive">
    <header class="head">
      <span class="eyebrow" id="eyebrow">ARCHIVE</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search archived conversations" placeholder="Search archived conversations" title="Search archived conversations" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="openAipaBtn" type="button">Open AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "ARCHIVE",
      scope: "ARCHIVED",
      searchPlaceholder: "Search archived conversations",
      searchLabel: "Search archived conversations",
      clearSearch: "Clear search",
      readOnly: "Read-only · opens in AIPA",
      openAipa: "Open AIPA",
      openInAipa: "Open in AIPA",
      emptyTitle: "No archived conversations",
      emptySub: "Archive a conversation in AIPA and it appears here.",
      noMatches: "No matching conversations",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      previewTitle: "Last prompt",
      noPreview: "This row carries no prompt text.",
      idLabel: "Session",
      messages: "{n} messages",
      messageOne: "{n} message",
      originYou: "You",
      originAutomation: "Automation · {name}",
      originPlugin: "Plugin · {name}",
      originUnknown: "—",
      ageNow: "now",
      minutesAgo: "{n}m",
      hoursAgo: "{n}h",
      daysAgo: "{n}d",
      openFailed: "Could not open the conversation. Try again.",
    },
    zh: {
      eyebrow: "归档",
      scope: "会话",
      searchPlaceholder: "搜索归档会话",
      searchLabel: "搜索归档会话",
      clearSearch: "清除搜索",
      readOnly: "只读 · 在 AIPA 中打开",
      openAipa: "打开 AIPA",
      openInAipa: "在 AIPA 中打开",
      emptyTitle: "还没有归档会话",
      emptySub: "在 AIPA 里归档的会话会出现在这里。",
      noMatches: "没有匹配的会话",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      previewTitle: "最后一条提示",
      noPreview: "这一行没有提示文本。",
      idLabel: "会话",
      messages: "{n} 条消息",
      messageOne: "{n} 条消息",
      originYou: "你",
      originAutomation: "自动化 · {name}",
      originPlugin: "插件 · {name}",
      originUnknown: "—",
      ageNow: "刚刚",
      minutesAgo: "{n} 分",
      hoursAgo: "{n} 小时",
      daysAgo: "{n} 天",
      openFailed: "无法打开会话，请重试。",
    },
    ko: {
      eyebrow: "보관함",
      scope: "대화",
      searchPlaceholder: "보관된 대화 검색",
      searchLabel: "보관된 대화 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 · AIPA에서 열기",
      openAipa: "AIPA 열기",
      openInAipa: "AIPA에서 열기",
      emptyTitle: "아직 보관된 대화가 없습니다",
      emptySub: "AIPA에서 보관한 대화가 여기에 표시됩니다.",
      noMatches: "일치하는 대화가 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      previewTitle: "마지막 프롬프트",
      noPreview: "이 행에는 프롬프트 텍스트가 없습니다.",
      idLabel: "대화",
      messages: "메시지 {n}개",
      messageOne: "메시지 {n}개",
      originYou: "나",
      originAutomation: "자동화 · {name}",
      originPlugin: "플러그인 · {name}",
      originUnknown: "—",
      ageNow: "방금",
      minutesAgo: "{n}분",
      hoursAgo: "{n}시간",
      daysAgo: "{n}일",
      openFailed: "대화를 열지 못했습니다. 다시 시도하세요.",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-archive-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.archivePanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var openAipaBtn = sh.getElementById("openAipaBtn");

    var state = {
      rows: [],
      query: "",
      selectedId: "",
      booted: false,
      closing: false,
      loading: false,
      heightFrame: null,
      statusTimer: null,
      statusText: "",
      statusError: false,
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
    function asArray(value) { return Array.isArray(value) ? value : []; }

    // ── Normalization ────────────────────────────────────────────────────────
    // `session:list` and the archived-id preference are another process's
    // data; every field is held to the shape the list is allowed to paint. No
    // transcript is read here, and the preference is never written.
    function normalizeOrigin(raw) {
      if (!raw || typeof raw !== "object") return { kind: "you", name: "" };
      if (raw.kind === "automation") {
        return {
          kind: "automation",
          name: typeof raw.jobName === "string" && raw.jobName
            ? raw.jobName
            : (typeof raw.jobId === "string" ? raw.jobId : ""),
        };
      }
      if (raw.kind === "plugin") {
        return {
          kind: "plugin",
          name: typeof raw.pluginLabel === "string" && raw.pluginLabel
            ? raw.pluginLabel
            : (typeof raw.pluginId === "string" ? raw.pluginId : ""),
        };
      }
      return { kind: "you", name: "" };
    }
    function normalizeRow(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.sessionId !== "string" || !raw.sessionId) return null;
      var title = typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : (typeof raw.lastPrompt === "string" ? raw.lastPrompt.trim() : "");
      return {
        sessionId: raw.sessionId,
        title: title || raw.sessionId,
        lastPrompt: typeof raw.lastPrompt === "string" ? raw.lastPrompt : "",
        timestamp: typeof raw.timestamp === "number" && isFinite(raw.timestamp) ? raw.timestamp : 0,
        firstTimestamp: typeof raw.firstTimestamp === "number" && isFinite(raw.firstTimestamp)
          ? raw.firstTimestamp : 0,
        messageCount: typeof raw.messageCount === "number" && isFinite(raw.messageCount)
          ? Math.max(0, Math.floor(raw.messageCount)) : 0,
        project: typeof raw.project === "string" ? raw.project : "",
        origin: normalizeOrigin(raw.origin),
      };
    }
    function adopt(rows) {
      state.rows = asArray(rows).map(normalizeRow).filter(function (row) { return row !== null; })
        .sort(function (a, b) { return b.timestamp - a.timestamp; });
    }

    // ── Dates ────────────────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function localDayKey(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }
    function formatWhen(ms) {
      if (!ms) return "—";
      var date = new Date(ms);
      return localDayKey(date) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }
    function relativeAge(ms) {
      if (!ms) return "";
      var delta = Date.now() - ms;
      if (delta < 60000) return t().ageNow;
      var mins = Math.floor(delta / 60000);
      if (mins < 60) return fmt(t().minutesAgo, { n: mins });
      var hours = Math.floor(mins / 60);
      if (hours < 24) return fmt(t().hoursAgo, { n: hours });
      return fmt(t().daysAgo, { n: Math.floor(hours / 24) });
    }
    function originText(origin) {
      if (!origin || origin.kind === "you") return t().originYou;
      if (origin.kind === "automation") {
        return origin.name ? fmt(t().originAutomation, { name: origin.name }) : t().originUnknown;
      }
      if (origin.kind === "plugin") {
        return origin.name ? fmt(t().originPlugin, { name: origin.name }) : t().originUnknown;
      }
      return t().originUnknown;
    }
    function messageText(n) {
      return n === 1 ? fmt(t().messageOne, { n: n }) : fmt(t().messages, { n: n });
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function rowMatches(row, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (row.title.toLowerCase().indexOf(q) !== -1) return true;
      if (row.lastPrompt.toLowerCase().indexOf(q) !== -1) return true;
      if (row.sessionId.toLowerCase().indexOf(q) !== -1) return true;
      if (row.project.toLowerCase().indexOf(q) !== -1) return true;
      return originText(row.origin).toLowerCase().indexOf(q) !== -1;
    }
    function visibleRows() {
      return state.rows.filter(function (row) { return rowMatches(row, state.query); });
    }
    function rowById(id) {
      for (var i = 0; i < state.rows.length; i++) {
        if (state.rows[i].sessionId === id) return state.rows[i];
      }
      return null;
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function clearStatus() {
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
      }
      state.statusText = "";
      state.statusError = false;
    }
    function showStatus(text, isError) {
      state.statusText = text;
      state.statusError = isError === true;
      if (state.statusTimer) clearTimeout(state.statusTimer);
      state.statusTimer = setTimeout(function () {
        state.statusTimer = null;
        state.statusText = "";
        state.statusError = false;
        reportHeight();
      }, 5000);
      reportHeight();
    }

    function paintChrome(rows) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(rows.length);
      countEl.setAttribute("data-zero", rows.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      footNoteEl.textContent = state.statusText || copy.readOnly;
      footNoteEl.classList.toggle("is-error", state.statusError);
      openAipaBtn.textContent = copy.openAipa;
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
    }

    function makeEmpty(kind) {
      var copy = t();
      var wrap = document.createElement("div");
      wrap.className = "empty-box";
      var title = document.createElement("span");
      title.className = "empty-title";
      var sub = document.createElement("span");
      sub.className = "empty-sub";
      if (kind === "search") {
        title.textContent = copy.noMatches;
        sub.textContent = copy.noMatchesSub;
      } else {
        title.textContent = copy.emptyTitle;
        sub.textContent = copy.emptySub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    function makeRow(row) {
      var copy = t();
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.id = row.sessionId;
      btn.setAttribute("aria-label", row.title);

      var body = document.createElement("span");
      body.className = "row-body";

      var title = document.createElement("span");
      title.className = "title";
      title.textContent = row.title;
      body.appendChild(title);

      var meta = document.createElement("span");
      meta.className = "meta";
      var age = document.createElement("span");
      age.textContent = relativeAge(row.timestamp) || formatWhen(row.timestamp);
      meta.appendChild(age);
      appendSep(meta);
      var origin = document.createElement("span");
      origin.className = "origin";
      origin.textContent = originText(row.origin);
      meta.appendChild(origin);
      if (row.messageCount) {
        appendSep(meta);
        var count = document.createElement("span");
        count.textContent = messageText(row.messageCount);
        meta.appendChild(count);
      }
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(row.sessionId);
      });
      return btn;
    }

    function appendSep(parent) {
      var sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      parent.appendChild(sep);
    }

    function paintList() {
      var rows = visibleRows();
      listEl.textContent = "";
      emptyEl.textContent = "";
      listEl.hidden = false;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      detailEl.textContent = "";
      paintChrome(rows);

      if (!rows.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : "empty"));
        reportHeight();
        return;
      }
      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i]));
      reportHeight();
    }

    function paintDetail(row) {
      var copy = t();
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";
      paintChrome(visibleRows());

      var head = document.createElement("div");
      head.className = "detail-head";
      var back = document.createElement("button");
      back.type = "button";
      back.className = "back-btn";
      back.id = "backBtn";
      back.textContent = "‹ " + copy.back;
      back.addEventListener("click", function (event) {
        event.preventDefault();
        goBackToList();
      });
      var badge = document.createElement("span");
      badge.className = "detail-badge";
      badge.textContent = originText(row.origin);
      head.appendChild(back);
      head.appendChild(badge);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = row.title;
      detailEl.appendChild(title);

      var meta = document.createElement("div");
      meta.className = "detail-meta";
      var when = document.createElement("span");
      when.textContent = formatWhen(row.timestamp);
      meta.appendChild(when);
      appendSep(meta);
      var messages = document.createElement("span");
      messages.textContent = messageText(row.messageCount);
      meta.appendChild(messages);
      if (row.project) {
        appendSep(meta);
        var project = document.createElement("span");
        project.textContent = row.project;
        meta.appendChild(project);
      }
      detailEl.appendChild(meta);

      var idLine = document.createElement("div");
      idLine.className = "detail-id";
      var idLabel = document.createElement("span");
      idLabel.className = "detail-id-label";
      idLabel.textContent = copy.idLabel;
      var idValue = document.createElement("code");
      idValue.className = "detail-id-value";
      idValue.textContent = row.sessionId;
      idLine.appendChild(idLabel);
      idLine.appendChild(idValue);
      detailEl.appendChild(idLine);

      var section = document.createElement("section");
      section.className = "section";
      var headLine = document.createElement("h3");
      headLine.className = "section-title";
      headLine.textContent = copy.previewTitle;
      section.appendChild(headLine);
      var preview = document.createElement("pre");
      preview.className = row.lastPrompt ? "preview" : "preview is-empty";
      preview.textContent = row.lastPrompt || copy.noPreview;
      section.appendChild(preview);
      detailEl.appendChild(section);

      var actions = document.createElement("div");
      actions.className = "detail-actions";
      var open = document.createElement("button");
      open.type = "button";
      open.className = "primary open-session";
      open.textContent = copy.openInAipa;
      open.addEventListener("click", function (event) {
        event.preventDefault();
        if (!api || typeof api.openSession !== "function") {
          showStatus(copy.openFailed, true);
          return;
        }
        var opened = api.openSession(row.sessionId);
        if (opened === false) showStatus(copy.openFailed, true);
      });
      actions.appendChild(open);
      detailEl.appendChild(actions);
      reportHeight();
    }

    function render() {
      var selected = state.selectedId ? rowById(state.selectedId) : null;
      if (state.selectedId && !selected) state.selectedId = "";
      if (selected) paintDetail(selected);
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function goBackToList() {
      var keep = state.selectedId;
      state.selectedId = "";
      render();
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectRow(id) {
      if (!id) return;
      state.selectedId = id;
      render();
      var back = detailEl.querySelector("#backBtn");
      if (back) {
        try { back.focus(); } catch (err) { focusPanel(); }
      }
    }

    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt([]);
        render();
        return;
      }
      state.loading = true;
      Promise.resolve(api.load()).then(function (data) {
        if (state.closing) return;
        state.loading = false;
        // The preload answers `{ sessions, archived }`: `session:list` carries
        // every conversation and the existing `archivedSessions` preference
        // names the subset. A bare array stays supported for an older preload;
        // it is already the archived set in that case.
        var sessions = Array.isArray(data) ? data : (data && Array.isArray(data.sessions) ? data.sessions : []);
        var archived = !Array.isArray(data) && data && Array.isArray(data.archived) ? data.archived : null;
        if (archived) {
          var wanted = {};
          for (var i = 0; i < archived.length; i++) {
            if (typeof archived[i] === "string" && archived[i]) wanted[archived[i]] = true;
          }
          sessions = sessions.filter(function (row) {
            return row && typeof row === "object" && wanted[row.sessionId] === true;
          });
        }
        adopt(sessions);
        render();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adopt([]);
        render();
      });
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var scroller = !listEl.hidden ? listEl : (!detailEl.hidden ? detailEl : null);
        var hiddenByScroll = scroller
          ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          : 0;
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }
    function focusSearch(selectAll) {
      try {
        searchInput.focus({ preventScroll: true });
        if (selectAll) searchInput.select();
      } catch (err) { /* gone */ }
    }
    function isEditable(target) {
      var el = target;
      while (el) {
        if (el === sh) break;
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
            el.isContentEditable === true) return true;
        el = el.parentNode;
      }
      return false;
    }
    function selectFromSearch(query) {
      state.query = query;
      state.selectedId = "";
      render();
    }

    // ── Events ───────────────────────────────────────────────────────────────
    searchInput.addEventListener("input", function () {
      selectFromSearch(searchInput.value);
    });
    searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.query) {
        event.preventDefault();
        event.stopPropagation();
        searchInput.value = "";
        selectFromSearch("");
      }
    });
    searchClear.addEventListener("click", function (event) {
      event.preventDefault();
      searchInput.value = "";
      selectFromSearch("");
      focusSearch(false);
    });
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      // The Archive surface's own "open AIPA" hand-off; the menu's second
      // circle is the same destination. The footer still works through the
      // page's own action channel if this module is mounted against an older
      // preload.
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
      }
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in the search field those are text.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }

      if (isEditable(event.target)) return;

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }

      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        if (!listEl.hidden) {
          var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
          if (!rows.length) return;
          var index = rows.indexOf(document.activeElement);
          index = index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          try { rows[index].focus(); } catch (err) { /* gone */ }
        } else if (!detailEl.hidden) {
          detailEl.scrollTop += event.key === "ArrowDown" ? 48 : -48;
        }
        return;
      }

      // Left/Right never escape the panel either; the menu's column is one
      // deliberate Escape away.
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = document.activeElement;
        if (active && active.classList && active.classList.contains("row")) {
          event.preventDefault();
          event.stopPropagation();
          selectRow(active.dataset.id);
        }
      }
    });

    // ── Boot ─────────────────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    window.addEventListener("resize", reportHeight);

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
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

  window.PetArchivePanel = {
    available: true,
    mount: mount,
  };
})();
