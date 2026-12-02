/**
 * pet-notes-panel.js — the read-only Notes page, hosted in the pet menu.
 *
 * AIPA's notes are a preference (`notes`) plus the category table
 * (`noteCategories`), both already read by `prefs:get` for the renderer's
 * Notes view. This page lists those notes with their title, category and
 * modified time; selecting one paints its body as plain, read-only text. No
 * note and no category is ever changed here: the preload surface contains no
 * write method at all.
 *
 * "Open AIPA" is the one door out: the preload sends the menu's existing
 * `open-aipa` action, so the main window's single write path owns every edit.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Notes">
    <header class="head">
      <span class="eyebrow" id="eyebrow">NOTES</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search notes" placeholder="Search notes" title="Search notes" />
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
      eyebrow: "NOTES",
      scope: "NOTES",
      searchPlaceholder: "Search notes",
      searchLabel: "Search notes",
      clearSearch: "Clear search",
      readOnly: "Read-only · edits happen in AIPA",
      openAipa: "Open AIPA",
      openInAipa: "Open in AIPA",
      emptyTitle: "No notes yet",
      emptySub: "Notes you write in AIPA appear here.",
      noMatches: "No matching notes",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      previewTitle: "Note",
      emptyBody: "This note is empty.",
      idLabel: "Note",
      categoryLabel: "Category",
      untitled: "Untitled",
      uncategorized: "Uncategorized",
      pinned: "Pinned",
      words: "{n} words",
      wordOne: "{n} word",
      noWords: "empty",
      ageNow: "now",
      minutesAgo: "{n}m",
      hoursAgo: "{n}h",
      daysAgo: "{n}d",
      openFailed: "Could not open AIPA. Try again.",
    },
    zh: {
      eyebrow: "笔记",
      scope: "笔记",
      searchPlaceholder: "搜索笔记",
      searchLabel: "搜索笔记",
      clearSearch: "清除搜索",
      readOnly: "只读 · 在 AIPA 中编辑",
      openAipa: "打开 AIPA",
      openInAipa: "在 AIPA 中打开",
      emptyTitle: "还没有笔记",
      emptySub: "在 AIPA 里写的笔记会出现在这里。",
      noMatches: "没有匹配的笔记",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      previewTitle: "笔记内容",
      emptyBody: "这篇笔记是空的。",
      idLabel: "笔记",
      categoryLabel: "分类",
      untitled: "无标题",
      uncategorized: "未分类",
      pinned: "置顶",
      words: "{n} 个词",
      wordOne: "{n} 个词",
      noWords: "空",
      ageNow: "刚刚",
      minutesAgo: "{n} 分",
      hoursAgo: "{n} 小时",
      daysAgo: "{n} 天",
      openFailed: "无法打开 AIPA，请重试。",
    },
    ko: {
      eyebrow: "노트",
      scope: "노트",
      searchPlaceholder: "노트 검색",
      searchLabel: "노트 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 · AIPA에서 편집",
      openAipa: "AIPA 열기",
      openInAipa: "AIPA에서 열기",
      emptyTitle: "아직 노트가 없습니다",
      emptySub: "AIPA에서 작성한 노트가 여기에 표시됩니다.",
      noMatches: "일치하는 노트가 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      previewTitle: "노트 내용",
      emptyBody: "이 노트는 비어 있습니다.",
      idLabel: "노트",
      categoryLabel: "분류",
      untitled: "제목 없음",
      uncategorized: "분류 없음",
      pinned: "고정",
      words: "{n}단어",
      wordOne: "{n}단어",
      noWords: "비어 있음",
      ageNow: "방금",
      minutesAgo: "{n}분",
      hoursAgo: "{n}시간",
      daysAgo: "{n}일",
      openFailed: "AIPA를 열지 못했습니다. 다시 시도하세요.",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-notes-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.notesPanelAPI || null;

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
      categories: [],
      categoryById: {},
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
    // `prefs:get('notes')` and `prefs:get('noteCategories')` are another
    // process's data; every field is held to the shape the list is allowed to
    // paint. The body is displayed, never written.
    function normalizeCategory(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      return {
        id: raw.id,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : raw.id,
        color: typeof raw.color === "string" ? raw.color : "",
        emoji: typeof raw.emoji === "string" ? raw.emoji : "",
      };
    }
    function firstLineOf(text) {
      var lines = String(text || "").split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line) return line.slice(0, 30);
      }
      return "";
    }
    function normalizeNote(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      var content = typeof raw.content === "string" ? raw.content : "";
      var title = typeof raw.title === "string" ? raw.title.trim() : "";
      if (!title) title = firstLineOf(content);
      var updatedAt = typeof raw.updatedAt === "number" && isFinite(raw.updatedAt) ? raw.updatedAt : 0;
      var createdAt = typeof raw.createdAt === "number" && isFinite(raw.createdAt) ? raw.createdAt : 0;
      return {
        id: raw.id,
        title: title || t().untitled,
        content: content,
        createdAt: createdAt,
        updatedAt: updatedAt || createdAt,
        categoryId: typeof raw.categoryId === "string" ? raw.categoryId : "",
        pinned: raw.pinned === true,
        words: content.trim() ? content.trim().split(/\s+/).length : 0,
      };
    }
    function adoptNotes(notes) {
      state.rows = asArray(notes).map(normalizeNote).filter(function (row) { return row !== null; })
        .sort(function (a, b) {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.updatedAt - a.updatedAt;
        });
    }
    function adoptCategories(categories) {
      state.categories = asArray(categories).map(normalizeCategory)
        .filter(function (category) { return category !== null; });
      state.categoryById = {};
      for (var i = 0; i < state.categories.length; i++) {
        state.categoryById[state.categories[i].id] = state.categories[i];
      }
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
    function categoryFor(note) {
      return note && note.categoryId ? state.categoryById[note.categoryId] || null : null;
    }
    function categoryText(note) {
      var category = categoryFor(note);
      return category ? category.name : t().uncategorized;
    }
    function wordText(n) {
      if (!n) return t().noWords;
      return n === 1 ? fmt(t().wordOne, { n: n }) : fmt(t().words, { n: n });
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function rowMatches(row, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (row.title.toLowerCase().indexOf(q) !== -1) return true;
      if (row.content.toLowerCase().indexOf(q) !== -1) return true;
      if (row.id.toLowerCase().indexOf(q) !== -1) return true;
      return categoryText(row).toLowerCase().indexOf(q) !== -1;
    }
    function visibleRows() {
      return state.rows.filter(function (row) { return rowMatches(row, state.query); });
    }
    function rowById(id) {
      for (var i = 0; i < state.rows.length; i++) {
        if (state.rows[i].id === id) return state.rows[i];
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
      btn.dataset.id = row.id;
      btn.setAttribute("aria-label", row.title);

      var body = document.createElement("span");
      body.className = "row-body";

      var title = document.createElement("span");
      title.className = "title";
      title.textContent = row.title;
      body.appendChild(title);

      var meta = document.createElement("span");
      meta.className = "meta";
      var category = categoryFor(row);
      if (category) {
        var dot = document.createElement("span");
        dot.className = "cat-dot";
        if (category.color) dot.style.background = category.color;
        meta.appendChild(dot);
      }
      var categoryName = document.createElement("span");
      categoryName.className = "category";
      categoryName.textContent = categoryText(row);
      meta.appendChild(categoryName);
      appendSep(meta);
      var age = document.createElement("span");
      age.textContent = relativeAge(row.updatedAt) || formatWhen(row.updatedAt);
      meta.appendChild(age);
      if (row.pinned) {
        appendSep(meta);
        var pinned = document.createElement("span");
        pinned.textContent = copy.pinned;
        meta.appendChild(pinned);
      }
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(row.id);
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
      badge.textContent = categoryText(row);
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
      when.textContent = formatWhen(row.updatedAt);
      meta.appendChild(when);
      appendSep(meta);
      var words = document.createElement("span");
      words.textContent = wordText(row.words);
      meta.appendChild(words);
      if (row.pinned) {
        appendSep(meta);
        var pinned = document.createElement("span");
        pinned.textContent = copy.pinned;
        meta.appendChild(pinned);
      }
      detailEl.appendChild(meta);

      var idLine = document.createElement("div");
      idLine.className = "detail-id";
      var idLabel = document.createElement("span");
      idLabel.className = "detail-id-label";
      idLabel.textContent = copy.idLabel;
      var idValue = document.createElement("code");
      idValue.className = "detail-id-value";
      idValue.textContent = row.id;
      idLine.appendChild(idLabel);
      idLine.appendChild(idValue);
      detailEl.appendChild(idLine);

      var section = document.createElement("section");
      section.className = "section";
      var headLine = document.createElement("h3");
      headLine.className = "section-title";
      headLine.textContent = copy.previewTitle;
      section.appendChild(headLine);
      var body = document.createElement("pre");
      body.className = row.content ? "preview note-body" : "preview note-body is-empty";
      body.textContent = row.content || copy.emptyBody;
      section.appendChild(body);
      detailEl.appendChild(section);

      // The only door out opens AIPA, where the note can be edited. This page
      // never writes a note or a category itself.
      var actions = document.createElement("div");
      actions.className = "detail-actions";
      var open = document.createElement("button");
      open.type = "button";
      open.className = "primary open-aipa";
      open.textContent = copy.openInAipa;
      open.addEventListener("click", function (event) {
        event.preventDefault();
        if (!api || typeof api.openInMain !== "function") {
          showStatus(copy.openFailed, true);
          return;
        }
        var opened = api.openInMain();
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
        adoptCategories([]);
        adoptNotes([]);
        render();
        return;
      }
      state.loading = true;
      Promise.resolve(api.load()).then(function (data) {
        if (state.closing) return;
        state.loading = false;
        // The preload answers `{ notes, categories }` from the two existing
        // preference reads. A bare array stays supported for an older preload
        // and is treated as the note list with no categories.
        var notes = Array.isArray(data) ? data : (data && Array.isArray(data.notes) ? data.notes : []);
        var categories = !Array.isArray(data) && data && Array.isArray(data.categories) ? data.categories : [];
        adoptCategories(categories);
        adoptNotes(notes);
        render();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adoptCategories([]);
        adoptNotes([]);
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
      // The Notes surface deliberately has no "open AIPA" method: the same
      // destination is one escape away (the column's second circle). The
      // footer still works through the page's own action channel if this
      // module is mounted against an older preload.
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

  window.PetNotesPanel = {
    available: true,
    mount: mount,
  };
})();
