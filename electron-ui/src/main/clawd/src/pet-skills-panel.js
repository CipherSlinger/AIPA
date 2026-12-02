/**
 * pet-skills-panel.js — the read-only Skills page, hosted in the pet menu.
 *
 * The sixth row of the AIPA pages ring. It paints the same list AIPA's own
 * Skills page paints (`skills:list`) and shows one skill's body through
 * `skills:read`. Both are pure reads: this module and its preload surface have
 * no way to create, change, move or remove a skill — "Manage in AIPA" is the
 * only door out, and it focuses the main window where every write lives.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Skills">
    <header class="head">
      <span class="eyebrow" id="eyebrow">SKILLS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search skills" placeholder="Search skills" title="Search skills" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="scopeFilter" role="group" aria-label="Scope">
        <button class="seg is-active" type="button" data-scope="all" aria-pressed="true"></button>
        <button class="seg" type="button" data-scope="personal" aria-pressed="false"></button>
        <button class="seg" type="button" data-scope="project" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="manageBtn" type="button">Manage in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SKILLS",
      scope: "SKILLS",
      scopeGroup: "Scope",
      searchPlaceholder: "Search skills",
      searchLabel: "Search skills",
      clearSearch: "Clear search",
      filterAll: "All",
      filterPersonal: "Personal",
      filterProject: "Project",
      readOnly: "Read-only · manage in AIPA",
      manage: "Manage in AIPA",
      personal: "PERSONAL",
      project: "PROJECT",
      emptyTitle: "No skills yet",
      emptySub: "Skills kept in AIPA appear here.",
      noMatches: "No matching skills",
      noMatchesSub: "Try a shorter search or another scope.",
      back: "Back",
      bodyTitle: "SKILL BODY",
      fromTitle: "From {title}",
      fromConversation: "From conversation {id}",
      emptyBody: "This skill has no body.",
      reading: "Reading…",
      readFailed: "Could not read this skill. Try again.",
      manageFailed: "Could not open AIPA. Try again.",
    },
    zh: {
      eyebrow: "技能",
      scope: "技能",
      scopeGroup: "范围",
      searchPlaceholder: "搜索技能",
      searchLabel: "搜索技能",
      clearSearch: "清除搜索",
      filterAll: "全部",
      filterPersonal: "个人",
      filterProject: "项目",
      readOnly: "只读 · 在 AIPA 中管理",
      manage: "在 AIPA 中管理",
      personal: "个人",
      project: "项目",
      emptyTitle: "还没有技能",
      emptySub: "保存在 AIPA 中的技能会出现在这里。",
      noMatches: "没有匹配的技能",
      noMatchesSub: "换个更短的词或范围试试。",
      back: "返回",
      bodyTitle: "技能正文",
      fromTitle: "来自「{title}」",
      fromConversation: "来自会话 {id}",
      emptyBody: "这个技能没有正文。",
      reading: "读取中…",
      readFailed: "无法读取技能，请重试。",
      manageFailed: "无法打开 AIPA，请重试。",
    },
    ko: {
      eyebrow: "스킬",
      scope: "스킬",
      scopeGroup: "범위",
      searchPlaceholder: "스킬 검색",
      searchLabel: "스킬 검색",
      clearSearch: "검색 지우기",
      filterAll: "전체",
      filterPersonal: "개인",
      filterProject: "프로젝트",
      readOnly: "읽기 전용 · AIPA에서 관리",
      manage: "AIPA에서 관리",
      personal: "개인",
      project: "프로젝트",
      emptyTitle: "아직 스킬이 없습니다",
      emptySub: "AIPA에 보관된 스킬이 여기에 표시됩니다.",
      noMatches: "일치하는 스킬이 없습니다",
      noMatchesSub: "더 짧은 검색어나 다른 범위를 시도하세요.",
      back: "뒤로",
      bodyTitle: "스킬 본문",
      fromTitle: "{title}에서",
      fromConversation: "대화 {id}에서",
      emptyBody: "이 스킬에는 본문이 없습니다.",
      reading: "읽는 중…",
      readFailed: "스킬을 읽지 못했습니다. 다시 시도하세요.",
      manageFailed: "AIPA를 열지 못했습니다. 다시 시도하세요.",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-skills-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.skillsPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var scopeFilter = sh.getElementById("scopeFilter");
    var scopeButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg"));
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var manageBtn = sh.getElementById("manageBtn");

    var state = {
      rows: [],
      query: "",
      scope: "all",
      selectedPath: "",
      bodyText: "",
      bodyError: "",
      reading: false,
      readSeq: 0,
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
    // `skills:list` is another process's data; every field is held to the
    // shape the list is allowed to paint. The body is never read here.
    function baseName(value) {
      var text = typeof value === "string" ? value : "";
      var parts = text.split(/[\\/]/);
      return parts.length ? parts[parts.length - 1] : "";
    }
    function normalizeRow(raw) {
      if (!raw || typeof raw !== "object") return null;
      var dirPath = typeof raw.dirPath === "string" ? raw.dirPath : "";
      if (!dirPath) return null;
      var fileName = typeof raw.fileName === "string" && raw.fileName
        ? raw.fileName
        : baseName(dirPath);
      var name = typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim()
        : fileName;
      if (!name) return null;
      return {
        name: name,
        description: typeof raw.description === "string" ? raw.description.trim() : "",
        source: raw.source === "project" ? "project" : "personal",
        dirPath: dirPath,
        fileName: fileName,
        skillDir: typeof raw.skillDir === "string" ? raw.skillDir : "",
        sourceConversation: typeof raw.sourceConversation === "string" ? raw.sourceConversation : "",
        sourceTitle: typeof raw.sourceTitle === "string" ? raw.sourceTitle : "",
        createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      };
    }
    function adopt(rows) {
      state.rows = asArray(rows).map(normalizeRow).filter(function (row) { return row !== null; })
        .sort(function (a, b) {
          if (a.source !== b.source) return a.source === "personal" ? -1 : 1;
          var byName = a.name.localeCompare(b.name);
          if (byName !== 0) return byName;
          return a.dirPath.localeCompare(b.dirPath);
        });
    }
    function rowByPath(dirPath) {
      for (var i = 0; i < state.rows.length; i++) {
        if (state.rows[i].dirPath === dirPath) return state.rows[i];
      }
      return null;
    }

    // ── Formatting ───────────────────────────────────────────────────────────
    function scopeText(scope) {
      return scope === "project" ? t().project : t().personal;
    }
    function provenanceText(row) {
      if (row.sourceTitle) return fmt(t().fromTitle, { title: row.sourceTitle });
      if (row.sourceConversation) return fmt(t().fromConversation, { id: row.sourceConversation });
      return "";
    }
    // The body is what the assistant follows, not the YAML that labels it.
    // This mirrors the app's own reader: a leading frontmatter block is
    // removed; a hand-written file with none is shown whole.
    function extractBody(raw) {
      var text = String(raw == null ? "" : raw).replace(/\r\n?/g, "\n");
      var match = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text);
      var body = match ? match[2] : text;
      return body.replace(/^\s+|\s+$/g, "");
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function rowMatches(row, query, scope) {
      if (scope === "personal" || scope === "project") {
        if (row.source !== scope) return false;
      }
      if (!query) return true;
      var q = query.toLowerCase();
      if (row.name.toLowerCase().indexOf(q) !== -1) return true;
      return row.description.toLowerCase().indexOf(q) !== -1;
    }
    function visibleRows() {
      return state.rows.filter(function (row) {
        return rowMatches(row, state.query, state.scope);
      });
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
      scopeFilter.setAttribute("aria-label", copy.scopeGroup);
      for (var i = 0; i < scopeButtons.length; i++) {
        var btn = scopeButtons[i];
        var scope = btn.dataset.scope;
        btn.textContent = scope === "personal" ? copy.filterPersonal
          : scope === "project" ? copy.filterProject : copy.filterAll;
        var active = scope === state.scope;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      footNoteEl.textContent = state.statusText || copy.readOnly;
      footNoteEl.classList.toggle("is-error", state.statusError);
      manageBtn.textContent = copy.manage;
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
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.path = row.dirPath;
      btn.setAttribute("aria-label", row.name);

      var body = document.createElement("span");
      body.className = "row-body";

      var titleLine = document.createElement("span");
      titleLine.className = "title-line";
      var title = document.createElement("span");
      title.className = "title";
      title.textContent = row.name;
      titleLine.appendChild(title);
      var badge = document.createElement("span");
      badge.className = "scope-badge";
      badge.dataset.scope = row.source;
      badge.textContent = scopeText(row.source);
      titleLine.appendChild(badge);
      body.appendChild(titleLine);

      var provenance = provenanceText(row);
      if (row.description || provenance) {
        var meta = document.createElement("span");
        meta.className = "meta";
        if (row.description) {
          var description = document.createElement("span");
          description.className = "description";
          description.textContent = row.description;
          meta.appendChild(description);
        }
        if (provenance) {
          if (row.description) appendSep(meta);
          var from = document.createElement("span");
          from.className = "provenance";
          from.textContent = provenance;
          if (row.sourceConversation) from.title = row.sourceConversation;
          meta.appendChild(from);
        }
        body.appendChild(meta);
      }
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(row.dirPath);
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
        emptyEl.appendChild(makeEmpty(state.query || state.scope !== "all" ? "search" : "empty"));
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
      badge.textContent = scopeText(row.source);
      head.appendChild(back);
      head.appendChild(badge);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = row.name;
      detailEl.appendChild(title);

      if (row.description) {
        var description = document.createElement("div");
        description.className = "detail-meta";
        description.textContent = row.description;
        detailEl.appendChild(description);
      }

      // The file's identity sits quietly at the top: what it is and where it
      // lives, without competing with the body.
      var file = document.createElement("div");
      file.className = "detail-file";
      var fileName = document.createElement("span");
      fileName.className = "detail-file-name";
      fileName.textContent = row.fileName;
      file.appendChild(fileName);
      var dir = document.createElement("span");
      dir.className = "detail-file-dir";
      dir.textContent = row.dirPath;
      file.appendChild(dir);
      detailEl.appendChild(file);

      var provenance = provenanceText(row);
      if (provenance) {
        var from = document.createElement("div");
        from.className = "detail-provenance";
        from.textContent = provenance;
        if (row.sourceConversation) from.title = row.sourceConversation;
        detailEl.appendChild(from);
      }

      var section = document.createElement("section");
      section.className = "section";
      var sectionTitle = document.createElement("h3");
      sectionTitle.className = "section-title";
      sectionTitle.textContent = copy.bodyTitle;
      section.appendChild(sectionTitle);

      var body = document.createElement("pre");
      if (state.reading) {
        body.className = "skill-body is-empty";
        body.textContent = copy.reading;
      } else if (state.bodyError) {
        body.className = "skill-body is-empty is-error";
        body.textContent = state.bodyError;
      } else if (!state.bodyText) {
        body.className = "skill-body is-empty";
        body.textContent = copy.emptyBody;
      } else {
        body.className = "skill-body";
        body.textContent = state.bodyText;
      }
      section.appendChild(body);
      detailEl.appendChild(section);
      reportHeight();
    }

    function render() {
      var selected = state.selectedPath ? rowByPath(state.selectedPath) : null;
      if (state.selectedPath && !selected) state.selectedPath = "";
      if (selected) paintDetail(selected);
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function focusBack() {
      var back = detailEl.querySelector("#backBtn");
      if (back) {
        try { back.focus({ preventScroll: true }); return true; } catch (err) { /* fall through */ }
        try { back.focus(); return true; } catch (err2) { /* gone */ }
      }
      return false;
    }

    function goBackToList() {
      var keep = state.selectedPath;
      state.selectedPath = "";
      state.readSeq += 1;
      state.bodyText = "";
      state.bodyError = "";
      state.reading = false;
      render();
      var row = keep ? listEl.querySelector('.row[data-path="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectRow(dirPath) {
      if (!dirPath) return;
      state.selectedPath = dirPath;
      state.bodyText = "";
      state.bodyError = "";
      state.reading = true;
      state.readSeq += 1;
      var seq = state.readSeq;
      clearStatus();
      render();
      focusBack();

      if (!api || typeof api.read !== "function") {
        state.reading = false;
        state.bodyError = t().readFailed;
        render();
        focusBack();
        return;
      }
      Promise.resolve(api.read(dirPath)).then(function (result) {
        if (state.closing || state.readSeq !== seq || state.selectedPath !== dirPath) return;
        state.reading = false;
        if (result && result.ok === true && typeof result.content === "string") {
          state.bodyText = extractBody(result.content);
        } else {
          state.bodyError = t().readFailed;
        }
        render();
        focusBack();
      }).catch(function () {
        if (state.closing || state.readSeq !== seq || state.selectedPath !== dirPath) return;
        state.reading = false;
        state.bodyError = t().readFailed;
        render();
        focusBack();
      });
    }

    function cssEscape(value) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing || !api || typeof api.list !== "function") {
        adopt([]);
        render();
        return;
      }
      state.loading = true;
      Promise.resolve(api.list()).then(function (rows) {
        if (state.closing) return;
        state.loading = false;
        adopt(rows);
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
      state.selectedPath = "";
      state.readSeq += 1;
      state.bodyText = "";
      state.bodyError = "";
      state.reading = false;
      render();
    }
    function setScope(scope) {
      if (scope !== "all" && scope !== "personal" && scope !== "project") return;
      if (scope === state.scope) return;
      state.scope = scope;
      state.selectedPath = "";
      state.readSeq += 1;
      state.bodyText = "";
      state.bodyError = "";
      state.reading = false;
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
    for (var s = 0; s < scopeButtons.length; s++) {
      (function (btn) {
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          setScope(btn.dataset.scope);
        });
      })(scopeButtons[s]);
    }
    manageBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
      } else {
        showStatus(t().manageFailed, true);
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
          selectRow(active.dataset.path);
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

  window.PetSkillsPanel = {
    available: true,
    mount: mount,
  };
})();
