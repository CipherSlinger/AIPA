/**
 * pet-memory-panel.js — the read-only Memory page, hosted in the pet menu.
 *
 * The second of Contract AA's two migrated pages. It lists the files
 * `memory:list` already returns (scope, size, modified time) and, when one is
 * selected, asks `memory:read` for its text and paints it in a scrollable
 * monospace block. Nothing is editable here and nothing is saved here: the
 * preload surface contains no write method at all.
 *
 * "Edit in AIPA" is the one door out. It sends the menu's existing `open-aipa`
 * action, so the main window's single write path owns every edit.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Memory">
    <header class="head">
      <span class="eyebrow" id="eyebrow">MEMORY</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search memory" placeholder="Search memory" title="Search memory" />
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
      <button class="ghost" id="editBtn" type="button" hidden>Edit in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "MEMORY",
      scope: "FILES",
      searchPlaceholder: "Search memory",
      searchLabel: "Search memory",
      clearSearch: "Clear search",
      readOnly: "Read-only · edits happen in AIPA",
      editInAipa: "Edit in AIPA",
      emptyTitle: "No memory files yet",
      emptySub: "Notes AIPA keeps about you and your projects land here.",
      noMatches: "No matching files",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      scopeGlobal: "GLOBAL",
      scopeProject: "PROJECT",
      reading: "Reading…",
      emptyFile: "This memory file is empty.",
      errorNotFound: "This file no longer exists.",
      errorOutside: "AIPA will not read outside its memory folders.",
      errorTooLarge: "This file is too large to preview.",
      errorRead: "Could not read this memory file.",
      sizeUnknown: "size unknown",
      noDescription: "No description.",
    },
    zh: {
      eyebrow: "记忆",
      scope: "文件",
      searchPlaceholder: "搜索记忆",
      searchLabel: "搜索记忆",
      clearSearch: "清除搜索",
      readOnly: "只读 · 在 AIPA 中编辑",
      editInAipa: "在 AIPA 中编辑",
      emptyTitle: "还没有记忆文件",
      emptySub: "AIPA 关于你和项目的笔记会出现在这里。",
      noMatches: "没有匹配的文件",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      scopeGlobal: "全局",
      scopeProject: "项目",
      reading: "读取中…",
      emptyFile: "这个记忆文件是空的。",
      errorNotFound: "这个文件已经不在了。",
      errorOutside: "AIPA 不会读取记忆文件夹以外的文件。",
      errorTooLarge: "这个文件太大，无法预览。",
      errorRead: "无法读取这个记忆文件。",
      sizeUnknown: "大小未知",
      noDescription: "没有说明。",
    },
    ko: {
      eyebrow: "기억",
      scope: "파일",
      searchPlaceholder: "기억 검색",
      searchLabel: "기억 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 · AIPA에서 편집",
      editInAipa: "AIPA에서 편집",
      emptyTitle: "아직 기억 파일이 없습니다",
      emptySub: "AIPA가 사용자와 프로젝트에 대해 남긴 노트가 여기에 표시됩니다.",
      noMatches: "일치하는 파일이 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      scopeGlobal: "전역",
      scopeProject: "프로젝트",
      reading: "읽는 중…",
      emptyFile: "이 기억 파일은 비어 있습니다.",
      errorNotFound: "이 파일은 더 이상 존재하지 않습니다.",
      errorOutside: "AIPA는 기억 폴더 밖의 파일을 읽지 않습니다.",
      errorTooLarge: "이 파일은 너무 커서 미리 볼 수 없습니다.",
      errorRead: "기억 파일을 읽지 못했습니다.",
      sizeUnknown: "크기 알 수 없음",
      noDescription: "설명이 없습니다.",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-memory-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.memoryPanelAPI || null;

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
    var editBtn = sh.getElementById("editBtn");

    var state = {
      files: [],
      query: "",
      selectedPath: "",
      reading: false,
      readSeq: 0,
      readContent: "",
      readSize: 0,
      readMtime: 0,
      readError: "",
      booted: false,
      closing: false,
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
    function asArray(value) { return Array.isArray(value) ? value : []; }

    // ── Normalization ────────────────────────────────────────────────────────
    // `memory:list` already carries each file's text; the list uses only the
    // metadata and the detail path asks `memory:read` for the authoritative
    // bytes, so the panel and the editor show the same file.
    function utf8Bytes(text) {
      var value = typeof text === "string" ? text : "";
      if (typeof TextEncoder === "function") {
        try { return new TextEncoder().encode(value).length; } catch (err) { /* fall through */ }
      }
      return value.length;
    }
    function normalizeFile(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.filePath !== "string" || !raw.filePath) return null;
      var name = typeof raw.name === "string" && raw.name
        ? raw.name
        : raw.filePath.split(/[\\/]/).pop();
      return {
        filePath: raw.filePath,
        name: name || raw.filePath,
        description: typeof raw.description === "string" ? raw.description : "",
        type: typeof raw.type === "string" ? raw.type : "",
        scope: raw.scope === "project" ? "project" : "global",
        projectHash: typeof raw.projectHash === "string" ? raw.projectHash : "",
        mtime: typeof raw.mtime === "number" && isFinite(raw.mtime) ? raw.mtime : 0,
        size: utf8Bytes(raw.content),
      };
    }
    function adopt(files) {
      state.files = asArray(files).map(normalizeFile).filter(function (file) { return file !== null; })
        .sort(function (a, b) {
          if (a.mtime !== b.mtime) return b.mtime - a.mtime;
          return a.name.localeCompare(b.name);
        });
    }
    function fileByPath(filePath) {
      for (var i = 0; i < state.files.length; i++) {
        if (state.files[i].filePath === filePath) return state.files[i];
      }
      return null;
    }

    // ── Formatting ───────────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function formatWhen(ms) {
      if (!ms) return "—";
      var date = new Date(ms);
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) +
        " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }
    function formatBytes(size) {
      var n = typeof size === "number" && isFinite(size) && size >= 0 ? size : 0;
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
      return (n / (1024 * 1024)).toFixed(1) + " MB";
    }
    function scopeText(scope) {
      return scope === "project" ? t().scopeProject : t().scopeGlobal;
    }
    function readErrorText(code) {
      if (code === "not_found") return t().errorNotFound;
      if (code === "outside_roots") return t().errorOutside;
      if (code === "too_large") return t().errorTooLarge;
      return t().errorRead;
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function fileMatches(file, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (file.name.toLowerCase().indexOf(q) !== -1) return true;
      if (file.description.toLowerCase().indexOf(q) !== -1) return true;
      if (file.type.toLowerCase().indexOf(q) !== -1) return true;
      if (scopeText(file.scope).toLowerCase().indexOf(q) !== -1) return true;
      if (file.projectHash.toLowerCase().indexOf(q) !== -1) return true;
      return false;
    }
    function visibleFiles() {
      return state.files.filter(function (file) { return fileMatches(file, state.query); });
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function paintChrome(files) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(files.length);
      countEl.setAttribute("data-zero", files.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      footNoteEl.textContent = copy.readOnly;
      editBtn.textContent = copy.editInAipa;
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

    function makeRow(file) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.path = file.filePath;
      btn.setAttribute("aria-label", file.name);
      if (file.description) btn.title = file.description;

      var body = document.createElement("span");
      body.className = "row-body";

      var title = document.createElement("span");
      title.className = "title";
      title.textContent = file.name;
      body.appendChild(title);

      var meta = document.createElement("span");
      meta.className = "meta";
      var scope = document.createElement("span");
      scope.className = "scope-badge";
      scope.dataset.scope = file.scope;
      scope.textContent = scopeText(file.scope);
      meta.appendChild(scope);
      appendSep(meta);
      var size = document.createElement("span");
      size.textContent = formatBytes(file.size);
      meta.appendChild(size);
      appendSep(meta);
      var when = document.createElement("span");
      when.textContent = formatWhen(file.mtime);
      meta.appendChild(when);
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectFile(file.filePath);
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
      var files = visibleFiles();
      listEl.textContent = "";
      emptyEl.textContent = "";
      listEl.hidden = false;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      detailEl.textContent = "";
      editBtn.hidden = true;
      paintChrome(files);
      if (!files.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : "empty"));
        reportHeight();
        return;
      }
      for (var i = 0; i < files.length; i++) listEl.appendChild(makeRow(files[i]));
      reportHeight();
    }

    function readBody(file) {
      var copy = t();
      if (state.reading) {
        var reading = document.createElement("p");
        reading.className = "read-note";
        reading.textContent = copy.reading;
        return reading;
      }
      if (state.readError) {
        var failed = document.createElement("p");
        failed.className = "read-note is-error";
        failed.textContent = state.readError;
        return failed;
      }
      if (!state.readContent) {
        var empty = document.createElement("p");
        empty.className = "read-note";
        empty.textContent = copy.emptyFile;
        return empty;
      }
      var pre = document.createElement("pre");
      pre.className = "memory-text";
      pre.textContent = state.readContent;
      return pre;
    }

    function paintDetail(file) {
      var copy = t();
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";
      editBtn.hidden = false;
      paintChrome(visibleFiles());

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
      badge.className = "scope-badge detail-scope";
      badge.dataset.scope = file.scope;
      badge.textContent = scopeText(file.scope);
      head.appendChild(back);
      head.appendChild(badge);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = file.name;
      detailEl.appendChild(title);

      var meta = document.createElement("div");
      meta.className = "detail-meta";
      var size = document.createElement("span");
      size.textContent = state.reading ? copy.reading : formatBytes(state.readSize || file.size);
      meta.appendChild(size);
      appendSep(meta);
      var when = document.createElement("span");
      when.textContent = formatWhen(state.readMtime || file.mtime);
      meta.appendChild(when);
      if (file.projectHash) {
        appendSep(meta);
        var project = document.createElement("span");
        project.textContent = file.projectHash;
        meta.appendChild(project);
      }
      detailEl.appendChild(meta);

      var section = document.createElement("section");
      section.className = "section";
      var headLine = document.createElement("h3");
      headLine.className = "section-title";
      headLine.textContent = file.type || copy.eyebrow;
      section.appendChild(headLine);
      if (file.description) {
        var description = document.createElement("p");
        description.className = "description";
        description.textContent = file.description;
        section.appendChild(description);
      }
      section.appendChild(readBody(file));
      detailEl.appendChild(section);
      reportHeight();
    }

    function render() {
      var selected = state.selectedPath ? fileByPath(state.selectedPath) : null;
      if (state.selectedPath && !selected) state.selectedPath = "";
      if (selected) paintDetail(selected);
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function goBackToList() {
      var keep = state.selectedPath;
      state.selectedPath = "";
      state.readSeq += 1;
      state.reading = false;
      state.readError = "";
      render();
      var row = keep ? listEl.querySelector('.row[data-path="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectFile(filePath) {
      if (!filePath) return;
      state.selectedPath = filePath;
      state.readContent = "";
      state.readSize = 0;
      state.readMtime = 0;
      state.readError = "";
      var seq = ++state.readSeq;
      if (!api || typeof api.read !== "function") {
        state.readError = t().errorRead;
        render();
        return;
      }
      state.reading = true;
      render();
      var back = detailEl.querySelector("#backBtn");
      if (back) {
        try { back.focus(); } catch (err) { focusPanel(); }
      }
      Promise.resolve(api.read(filePath)).then(function (result) {
        if (state.closing || seq !== state.readSeq) return;
        state.reading = false;
        if (result && result.ok === true) {
          state.readContent = typeof result.content === "string" ? result.content : "";
          state.readSize = typeof result.size === "number" && isFinite(result.size) ? result.size : 0;
          state.readMtime = typeof result.mtime === "number" && isFinite(result.mtime) ? result.mtime : 0;
          state.readError = "";
        } else {
          state.readContent = "";
          state.readError = readErrorText(result && result.code);
        }
        if (state.selectedPath === filePath) render();
      }).catch(function () {
        if (state.closing || seq !== state.readSeq) return;
        state.reading = false;
        state.readContent = "";
        state.readError = t().errorRead;
        if (state.selectedPath === filePath) render();
      });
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
      Promise.resolve(api.load()).then(function (files) {
        if (state.closing) return;
        adopt(files);
        render();
      }).catch(function () {
        if (state.closing) return;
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
      state.selectedPath = "";
      state.readSeq += 1;
      state.reading = false;
      state.readError = "";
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
    editBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (!api || typeof api.openInMain !== "function") return;
      api.openInMain();
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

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
          // Scrolling the text is the point; the menu's column is one Escape
          // away, so Left/Right never leave this panel either.
          detailEl.scrollTop += event.key === "ArrowDown" ? 48 : -48;
        }
        return;
      }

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
          selectFile(active.dataset.path);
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

  window.PetMemoryPanel = {
    available: true,
    mount: mount,
  };
})();
