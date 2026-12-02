/**
 * pet-history-panel.js — the read-only History page, hosted in the pet menu.
 *
 * The first of Contract AA's two migrated pages: the conversation list AIPA's
 * own sidebar shows, painted from the existing `session:list` read. Each row
 * carries the title (or first prompt), the relative time and the origin
 * (automation, plugin, or the user). Selecting one shows a short preview — id,
 * time, origin, message count, and the last prompt when the row carries one —
 * never a transcript: this module never asks main to load a conversation.
 *
 * "Open in AIPA" is the only door out: the preload sends the menu's existing
 * `session:<id>` action, which main turns into `menu:openSession` on the main
 * window. There is no write channel in this panel or its preload surface.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="History">
    <header class="head">
      <span class="eyebrow" id="eyebrow">HISTORY</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search conversations" placeholder="Search conversations" title="Search conversations" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <button class="archived-toggle" id="archivedToggle" type="button" aria-pressed="false" hidden></button>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <div class="undo" id="undo" role="status" aria-live="polite" hidden>
      <span class="undo-text" id="undoText"></span>
      <button class="undo-btn" id="undoBtn" type="button"></button>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="openAipaBtn" type="button">Open AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "HISTORY",
      scope: "SESSIONS",
      searchPlaceholder: "Search conversations",
      searchLabel: "Search conversations",
      clearSearch: "Clear search",
      readOnly: "Read-only · opens in AIPA",
      hint: "Edits save here · opens in AIPA",
      openAipa: "Open AIPA",
      openInAipa: "Open in AIPA",
      emptyTitle: "No conversations yet",
      emptySub: "Conversations you start in AIPA appear here.",
      archivedEmptyTitle: "No active conversations",
      archivedEmptySub: "Every conversation is archived. Show archived to bring them back.",
      noMatches: "No matching conversations",
      noMatchesSub: "Try a shorter search or another word.",
      back: "Back",
      rename: "Rename",
      renameLabel: "Rename conversation",
      renameSave: "Save",
      renameCancel: "Cancel",
      renameEmpty: "Enter a title first.",
      renameFailed: "Could not rename the conversation. Try again.",
      renamedLine: "Renamed · {title}",
      archive: "Archive",
      archiveLabel: "Archive conversation",
      unarchive: "Unarchive",
      unarchiveLabel: "Unarchive conversation",
      delete: "Delete",
      deleteLabel: "Delete conversation",
      archivedTag: "Archived",
      scopeArchived: "SESSIONS · ARCHIVED",
      archivedToggleShow: "Show {n} archived",
      archivedToggleHide: "Hide archived",
      archivedLine: "Archived {title}",
      unarchivedLine: "Back in history · {title}",
      archiveFailed: "Could not archive the conversation. Try again.",
      unarchiveFailed: "Could not unarchive the conversation. Try again.",
      deletedLine: "Deleted {title}",
      deleteFailed: "Could not delete the conversation. Try again.",
      undo: "Undo",
      restoredLine: "Restored {title}",
      undoFailed: "Could not restore the conversation. It may no longer be in the trash.",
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
      eyebrow: "会话历史",
      scope: "会话",
      searchPlaceholder: "搜索会话",
      searchLabel: "搜索会话",
      clearSearch: "清除搜索",
      readOnly: "只读 · 在 AIPA 中打开",
      hint: "修改直接保存 · 在 AIPA 中打开",
      openAipa: "打开 AIPA",
      openInAipa: "在 AIPA 中打开",
      emptyTitle: "还没有会话",
      emptySub: "在 AIPA 里开始的会话会出现在这里。",
      archivedEmptyTitle: "没有进行中的会话",
      archivedEmptySub: "所有会话都已归档。显示归档即可找回。",
      noMatches: "没有匹配的会话",
      noMatchesSub: "换个更短的词试试。",
      back: "返回",
      rename: "重命名",
      renameLabel: "重命名会话",
      renameSave: "保存",
      renameCancel: "取消",
      renameEmpty: "请先输入标题。",
      renameFailed: "无法重命名会话，请重试。",
      renamedLine: "已重命名 · {title}",
      archive: "归档",
      archiveLabel: "归档会话",
      unarchive: "取消归档",
      unarchiveLabel: "取消归档会话",
      delete: "删除",
      deleteLabel: "删除会话",
      archivedTag: "已归档",
      scopeArchived: "会话 · 含归档",
      archivedToggleShow: "显示 {n} 条归档",
      archivedToggleHide: "隐藏归档",
      archivedLine: "已归档 {title}",
      unarchivedLine: "已回到历史 · {title}",
      archiveFailed: "无法归档会话，请重试。",
      unarchiveFailed: "无法取消归档，请重试。",
      deletedLine: "已删除 {title}",
      deleteFailed: "无法删除会话，请重试。",
      undo: "撤销",
      restoredLine: "已恢复 {title}",
      undoFailed: "无法恢复会话，它可能已不在回收站中。",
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
      eyebrow: "대화 기록",
      scope: "대화",
      searchPlaceholder: "대화 검색",
      searchLabel: "대화 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 · AIPA에서 열기",
      hint: "편집은 여기에서 저장 · AIPA에서 열기",
      openAipa: "AIPA 열기",
      openInAipa: "AIPA에서 열기",
      emptyTitle: "아직 대화가 없습니다",
      emptySub: "AIPA에서 시작한 대화가 여기에 표시됩니다.",
      archivedEmptyTitle: "진행 중인 대화가 없습니다",
      archivedEmptySub: "모든 대화가 보관되어 있습니다. 보관된 대화를 표시해 보세요.",
      noMatches: "일치하는 대화가 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      back: "뒤로",
      rename: "이름 변경",
      renameLabel: "대화 이름 변경",
      renameSave: "저장",
      renameCancel: "취소",
      renameEmpty: "먼저 제목을 입력하세요.",
      renameFailed: "대화 이름을 바꾸지 못했습니다. 다시 시도하세요.",
      renamedLine: "{title} 이름 변경됨",
      archive: "보관",
      archiveLabel: "대화 보관",
      unarchive: "보관 해제",
      unarchiveLabel: "대화 보관 해제",
      delete: "삭제",
      deleteLabel: "대화 삭제",
      archivedTag: "보관됨",
      scopeArchived: "대화 · 보관 포함",
      archivedToggleShow: "보관된 대화 {n}개 표시",
      archivedToggleHide: "보관된 대화 숨기기",
      archivedLine: "{title} 보관함",
      unarchivedLine: "대화 기록으로 복귀 · {title}",
      archiveFailed: "대화를 보관하지 못했습니다. 다시 시도하세요.",
      unarchiveFailed: "보관을 해제하지 못했습니다. 다시 시도하세요.",
      deletedLine: "{title} 삭제됨",
      deleteFailed: "대화를 삭제하지 못했습니다. 다시 시도하세요.",
      undo: "실행 취소",
      restoredLine: "{title} 복원됨",
      undoFailed: "대화를 복원하지 못했습니다. 휴지통에 없을 수 있습니다.",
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
    sh.innerHTML = '<link rel="stylesheet" href="pet-history-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.historyPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var archivedToggle = sh.getElementById("archivedToggle");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var undoEl = sh.getElementById("undo");
    var undoTextEl = sh.getElementById("undoText");
    var undoBtn = sh.getElementById("undoBtn");
    var footNoteEl = sh.getElementById("footNote");
    var openAipaBtn = sh.getElementById("openAipaBtn");

    var state = {
      rows: [],
      archived: Object.create(null),
      showArchived: false,
      query: "",
      selectedId: "",
      renamingId: "",
      booted: false,
      closing: false,
      loading: false,
      heightFrame: null,
      statusTimer: null,
      statusText: "",
      statusError: false,
      offer: null,
      offerBusy: false,
      offerTimer: null,
      pendingFocusId: "",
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
    // `session:list` is another process's data; every field is held to the
    // shape the list is allowed to paint. No transcript is read here.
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
    function adoptArchived(list) {
      state.archived = Object.create(null);
      var ids = asArray(list);
      for (var i = 0; i < ids.length; i++) {
        if (typeof ids[i] === "string" && ids[i]) state.archived[ids[i]] = true;
      }
    }
    function isArchived(id) { return state.archived[id] === true; }
    function canRename() { return !!api && typeof api.rename === "function"; }
    function canArchive() { return !!api && typeof api.setArchived === "function"; }
    function canDelete() { return !!api && typeof api.delete === "function"; }
    function nextRowId(id) {
      for (var i = 0; i < state.rows.length; i++) {
        if (state.rows[i].sessionId !== id) continue;
        var next = state.rows[i + 1] || state.rows[i - 1] || null;
        return next ? next.sessionId : "";
      }
      return "";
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
      return state.rows.filter(function (row) {
        if (!state.showArchived && isArchived(row.sessionId)) return false;
        return rowMatches(row, state.query);
      });
    }
    function archivedCount() {
      var n = 0;
      for (var i = 0; i < state.rows.length; i++) {
        if (isArchived(state.rows[i].sessionId)) n++;
      }
      return n;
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
      paintFoot();
      reportHeight();
    }
    function paintFoot() {
      var copy = t();
      footNoteEl.textContent = state.statusText || copy.hint;
      footNoteEl.classList.toggle("is-error", state.statusError);
    }
    function showStatus(text, isError) {
      state.statusText = text;
      state.statusError = isError === true;
      paintFoot();
      if (state.statusTimer) clearTimeout(state.statusTimer);
      state.statusTimer = setTimeout(function () {
        state.statusTimer = null;
        state.statusText = "";
        state.statusError = false;
        paintFoot();
        reportHeight();
      }, 5000);
      reportHeight();
    }

    // The same one-offer strip the notice centre and the task panels use: an
    // in-flow line that says what just happened and carries at most one Undo.
    function clearOffer() {
      if (state.offerTimer) {
        clearTimeout(state.offerTimer);
        state.offerTimer = null;
      }
      state.offer = null;
      state.offerBusy = false;
    }
    function hideOffer() {
      clearOffer();
      undoEl.hidden = true;
      undoTextEl.textContent = "";
      undoBtn.textContent = "";
      undoBtn.disabled = false;
      reportHeight();
    }
    function showOffer(offer, text) {
      clearStatus();
      clearOffer();
      state.offer = offer;
      undoTextEl.textContent = text;
      undoBtn.textContent = t().undo;
      undoBtn.setAttribute("aria-label", t().undo);
      undoBtn.title = t().undo;
      undoBtn.disabled = false;
      undoEl.hidden = false;
      undoEl.dataset.tone = "";
      reportHeight();
      state.offerTimer = setTimeout(function () {
        state.offerTimer = null;
        if (state.offer === offer) hideOffer();
      }, 8000);
    }
    function offerError(text) {
      if (!state.offer) return;
      undoTextEl.textContent = text;
      undoEl.dataset.tone = "error";
      undoBtn.disabled = state.offerBusy === true;
      reportHeight();
    }

    function paintChrome(rows) {
      var copy = t();
      var archivedTotal = archivedCount();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = state.showArchived ? copy.scopeArchived : copy.scope;
      countEl.textContent = String(rows.length);
      countEl.setAttribute("data-zero", rows.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      paintFoot();
      openAipaBtn.textContent = copy.openAipa;
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;

      archivedToggle.hidden = archivedTotal === 0;
      archivedToggle.setAttribute("aria-pressed", state.showArchived ? "true" : "false");
      archivedToggle.dataset.active = state.showArchived ? "true" : "false";
      var label = state.showArchived
        ? copy.archivedToggleHide
        : fmt(copy.archivedToggleShow, { n: archivedTotal });
      archivedToggle.textContent = label;
      archivedToggle.title = label;
      archivedToggle.setAttribute("aria-label", label);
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
      } else if (kind === "archived") {
        title.textContent = copy.archivedEmptyTitle;
        sub.textContent = copy.archivedEmptySub;
      } else {
        title.textContent = copy.emptyTitle;
        sub.textContent = copy.emptySub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    var ACTION_ICONS = {
      rename: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4.2L19 9.2 14.8 5 4 15.8Z"/><path d="m13.4 6.4 4.2 4.2"/></svg>',
      archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5 6 4h12l2 3.5"/><path d="M4 7.5h16v12H4Z"/><path d="M9.4 11.5h5.2"/></svg>',
      unarchive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5 6 4h12l2 3.5"/><path d="M4 7.5h16v12H4Z"/><path d="M12 16.2V11"/><path d="m9.6 13.2 2.4-2.4 2.4 2.4"/></svg>',
      delete: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="m6.5 7 1 13h9l1-13"/><path d="M10.2 10.5v6M13.8 10.5v6"/></svg>',
    };

    function rowWrapById(id) {
      if (!id) return null;
      try {
        return listEl.querySelector('.row-wrap[data-id="' + cssEscape(id) + '"]');
      } catch (err) {
        return null;
      }
    }

    function makeRowAction(kind, label, handler) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row-act act-" + kind;
      btn.innerHTML = ACTION_ICONS[kind] || "";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        handler();
      });
      return btn;
    }

    function makeRowActions(row) {
      var copy = t();
      var archived = isArchived(row.sessionId);
      var wrap = document.createElement("span");
      wrap.className = "row-actions";
      var any = false;
      if (canRename()) {
        wrap.appendChild(makeRowAction("rename", copy.renameLabel, function () {
          startRename(row.sessionId);
        }));
        any = true;
      }
      if (canArchive()) {
        var archiveLabel = archived ? copy.unarchiveLabel : copy.archiveLabel;
        var archiveKind = archived ? "unarchive" : "archive";
        wrap.appendChild(makeRowAction(archiveKind, archiveLabel, function () {
          setRowArchived(row, !archived);
        }));
        any = true;
      }
      if (canDelete()) {
        wrap.appendChild(makeRowAction("delete", copy.deleteLabel, function () {
          deleteRow(row);
        }));
        any = true;
      }
      return any ? wrap : null;
    }

    function makeRenameEditor(row) {
      var copy = t();
      var editor = document.createElement("div");
      editor.className = "row-edit";

      var input = document.createElement("input");
      input.type = "text";
      input.className = "rename-input";
      input.value = row.title;
      input.maxLength = 400;
      input.setAttribute("autocomplete", "off");
      input.setAttribute("autocapitalize", "off");
      input.setAttribute("autocorrect", "off");
      input.setAttribute("spellcheck", "false");
      input.setAttribute("aria-label", copy.renameLabel);
      input.addEventListener("keydown", function (event) {
        // The panel's Escape closes the window; in the editor Escape is the
        // cancel gesture and must not leave the shadow tree.
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commitRename(row, input);
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelRename(row.sessionId);
        }
      });
      input.addEventListener("input", function () {
        input.removeAttribute("aria-invalid");
      });
      editor.appendChild(input);

      var save = document.createElement("button");
      save.type = "button";
      save.className = "rename-act rename-save";
      save.textContent = copy.renameSave;
      save.addEventListener("click", function (event) {
        event.preventDefault();
        commitRename(row, input);
      });
      editor.appendChild(save);

      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "rename-act rename-cancel";
      cancel.textContent = copy.renameCancel;
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        cancelRename(row.sessionId);
      });
      editor.appendChild(cancel);
      return editor;
    }

    function makeRow(row) {
      var copy = t();
      var id = row.sessionId;
      var archived = isArchived(id);
      var wrap = document.createElement("div");
      wrap.className = "row-wrap";
      wrap.dataset.id = id;
      wrap.classList.toggle("is-archived", archived);

      if (state.renamingId === id) {
        wrap.classList.add("is-editing");
        wrap.appendChild(makeRenameEditor(row));
        return wrap;
      }

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.id = id;
      btn.dataset.archived = archived ? "true" : "false";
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
      if (archived) {
        appendSep(meta);
        var badge = document.createElement("span");
        badge.className = "archived-tag";
        badge.textContent = copy.archivedTag;
        meta.appendChild(badge);
      }
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(id);
      });
      wrap.appendChild(btn);

      var actions = makeRowActions(row);
      if (actions) wrap.appendChild(actions);
      return wrap;
    }

    // ── Row edits ────────────────────────────────────────────────────────────
    function startRename(id) {
      if (!canRename() || !rowById(id)) return;
      clearStatus();
      state.renamingId = id;
      state.selectedId = "";
      state.pendingFocusId = "";
      render();
      var wrap = rowWrapById(id);
      var input = wrap && wrap.querySelector(".rename-input");
      if (input) {
        try {
          input.focus({ preventScroll: true });
          input.select();
        } catch (err) {
          try { input.focus(); input.select(); } catch (err2) { /* gone */ }
        }
      }
    }

    function cancelRename(id) {
      state.renamingId = "";
      state.pendingFocusId = id || "";
      render();
      if (id) focusRow(id);
    }

    function commitRename(row, input) {
      var copy = t();
      var name = input.value.replace(/\s+/g, " ").trim();
      if (!name) {
        input.setAttribute("aria-invalid", "true");
        showStatus(copy.renameEmpty, true);
        try { input.focus({ preventScroll: true }); input.select(); } catch (err) { /* gone */ }
        return;
      }
      if (!canRename()) {
        showStatus(copy.renameFailed, true);
        return;
      }
      input.disabled = true;
      var id = row.sessionId;
      Promise.resolve(api.rename(id, name)).then(function (ok) {
        if (state.closing) return;
        if (ok !== true) {
          input.disabled = false;
          showStatus(copy.renameFailed, true);
          try { input.focus({ preventScroll: true }); input.select(); } catch (err) { /* gone */ }
          return;
        }
        row.title = name;
        state.renamingId = "";
        state.pendingFocusId = id;
        showStatus(fmt(copy.renamedLine, { title: name }), false);
        render();
        reload(function () { focusRow(id); });
      }).catch(function () {
        if (state.closing) return;
        input.disabled = false;
        showStatus(copy.renameFailed, true);
        try { input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
      });
    }

    function setRowArchived(row, archived) {
      var copy = t();
      clearStatus();
      if (!canArchive()) {
        showStatus(archived ? copy.archiveFailed : copy.unarchiveFailed, true);
        return;
      }
      var id = row.sessionId;
      var fallbackId = archived ? nextRowId(id) : id;
      Promise.resolve(api.setArchived(id, archived)).then(function (list) {
        if (state.closing) return;
        adoptArchived(list);
        if (state.selectedId === id && archived) state.selectedId = "";
        state.pendingFocusId = fallbackId;
        if (archived) {
          showOffer(
            { kind: "archive", sessionId: id, title: row.title, archived: false },
            fmt(copy.archivedLine, { title: row.title }),
          );
        } else {
          showOffer(
            { kind: "archive", sessionId: id, title: row.title, archived: true },
            fmt(copy.unarchivedLine, { title: row.title }),
          );
        }
        render();
        reload(function () { focusRow(fallbackId); });
      }).catch(function () {
        if (state.closing) return;
        showStatus(archived ? copy.archiveFailed : copy.unarchiveFailed, true);
      });
    }

    function deleteRow(row) {
      var copy = t();
      clearStatus();
      if (!canDelete()) {
        showStatus(copy.deleteFailed, true);
        return;
      }
      var id = row.sessionId;
      var fallbackId = nextRowId(id);
      Promise.resolve(api.delete(id, row.title)).then(function (result) {
        if (state.closing) return;
        if (!result || result.success !== true) {
          var why = result && typeof result.error === "string" && result.error
            ? copy.deleteFailed + " " + result.error
            : copy.deleteFailed;
          showStatus(why, true);
          return;
        }
        var entryId = result.entry && typeof result.entry.id === "string" ? result.entry.id : "";
        state.rows = state.rows.filter(function (item) { return item.sessionId !== id; });
        delete state.archived[id];
        if (state.selectedId === id) state.selectedId = "";
        if (state.renamingId === id) state.renamingId = "";
        state.pendingFocusId = fallbackId;
        var line = fmt(copy.deletedLine, { title: row.title });
        if (entryId) {
          showOffer({ kind: "delete", entryId: entryId, sessionId: id, title: row.title }, line);
        } else {
          hideOffer();
          showStatus(line, false);
        }
        render();
        reload(function () { focusRow(fallbackId); });
      }).catch(function () {
        if (state.closing) return;
        showStatus(copy.deleteFailed, true);
      });
    }

    function undoOffer() {
      var offer = state.offer;
      if (!offer || state.offerBusy) return;
      var copy = t();
      state.offerBusy = true;
      undoBtn.disabled = true;
      if (offer.kind === "delete") {
        Promise.resolve(api.restore(offer.entryId)).then(function (result) {
          if (state.closing) return;
          state.offerBusy = false;
          undoBtn.disabled = false;
          if (!result || result.ok !== true) {
            offerError(copy.undoFailed);
            return;
          }
          hideOffer();
          state.pendingFocusId = offer.sessionId;
          showStatus(fmt(copy.restoredLine, { title: offer.title }), false);
          render();
          reload(function () { focusRow(offer.sessionId); });
        }).catch(function () {
          if (state.closing) return;
          state.offerBusy = false;
          undoBtn.disabled = false;
          offerError(copy.undoFailed);
        });
        return;
      }
      Promise.resolve(api.setArchived(offer.sessionId, offer.archived === undefined ? true : offer.archived)).then(function (list) {
        if (state.closing) return;
        adoptArchived(list);
        state.offerBusy = false;
        undoBtn.disabled = false;
        var line = offer.archived
          ? fmt(copy.archivedLine, { title: offer.title })
          : fmt(copy.unarchivedLine, { title: offer.title });
        hideOffer();
        state.pendingFocusId = offer.sessionId;
        showStatus(line, false);
        render();
        reload(function () { focusRow(offer.sessionId); });
      }).catch(function () {
        if (state.closing) return;
        state.offerBusy = false;
        undoBtn.disabled = false;
        offerError(offer.archived ? copy.archiveFailed : copy.unarchiveFailed);
      });
    }

    function focusRow(id) {
      var wrap = rowWrapById(id);
      var el = wrap && (wrap.querySelector(".row") || wrap.querySelector(".rename-input"));
      if (el) {
        try { el.focus({ preventScroll: true }); } catch (err) { try { el.focus(); } catch (err2) { /* gone */ } }
        try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* old engines */ }
        return;
      }
      focusPanel();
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
        var kind = state.query ? "search" : (archivedCount() > 0 ? "archived" : "empty");
        emptyEl.appendChild(makeEmpty(kind));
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
      badge.textContent = originText(row.origin) +
        (isArchived(row.sessionId) ? " · " + copy.archivedTag : "");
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
      if (canArchive()) {
        var archived = isArchived(row.sessionId);
        var toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "ghost detail-arch";
        toggle.textContent = archived ? copy.unarchive : copy.archive;
        toggle.setAttribute("aria-label", archived ? copy.unarchiveLabel : copy.archiveLabel);
        toggle.addEventListener("click", function (event) {
          event.preventDefault();
          setRowArchived(row, !archived);
        });
        actions.appendChild(toggle);
      }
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
    function reload(done) {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt([]);
        adoptArchived([]);
        render();
        if (typeof done === "function") done();
        return;
      }
      state.loading = true;
      Promise.resolve(api.load()).then(function (data) {
        if (state.closing) return;
        state.loading = false;
        // The surface preload answers `{ sessions, archived }`; a bare array
        // stays supported for an older host, where the archived set is unknown.
        if (Array.isArray(data)) {
          adopt(data);
        } else {
          adopt(data && Array.isArray(data.sessions) ? data.sessions : []);
          adoptArchived(data && Array.isArray(data.archived) ? data.archived : []);
        }
        if (state.renamingId && !rowById(state.renamingId)) state.renamingId = "";
        render();
        if (typeof done === "function") done();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adopt([]);
        adoptArchived([]);
        render();
        if (typeof done === "function") done();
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
    archivedToggle.addEventListener("click", function (event) {
      event.preventDefault();
      state.showArchived = !state.showArchived;
      state.selectedId = "";
      render();
    });
    undoBtn.addEventListener("click", function (event) {
      event.preventDefault();
      undoOffer();
    });
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      // The History surface deliberately has no "open AIPA" method: the same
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
      if (state.offerTimer) {
        clearTimeout(state.offerTimer);
        state.offerTimer = null;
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

  window.PetHistoryPanel = {
    available: true,
    mount: mount,
  };
})();
