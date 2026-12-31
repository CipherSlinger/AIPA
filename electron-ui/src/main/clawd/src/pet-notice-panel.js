/**
 * pet-notice-panel.js — the notice log, hosted in the pet menu's panel slot.
 *
 * This is notice-center.js's render path moved behind a mount seam, not a new
 * surface: the same day-grouped rows, kind icons, unread dots, All/Unread/kind
 * chips, search, keyboard model, per-row dismiss, Copy, save-as-task, Clear all
 * with its Undo strip, and the `notice-center` actions. It lives in a shadow
 * tree so its IDs and styles cannot leak into the menu that hosts it, and it
 * talks to the same `window.noticeCenterAPI` the standalone page uses (the
 * menu's preload exposes the identical surface).
 *
 * The three hosting seams are explicit:
 *   - height reports go to the menu's slot (`hostOptions.reportHeight`) rather
 *     than resizing a window of its own;
 *   - "close" returns to the icon column (`hostOptions.close`), and the last
 *     Escape is left to the menu;
 *   - the standalone window's own frame, scan sweep and close button are gone:
 *     the column is the close affordance, and the panel paints no plate.
 *
 * The notice log asks for a payload, paints every row of the filtered view, and
 * sends one action per gesture. It never imports the app's locale JSON: the
 * payload carries which language the pet speaks, and the menu page loads the
 * same `aipa-strings.js` + `i18n.js` bundle the standalone page does.
 */
(function () {
  "use strict";

  // The notice centre's body, minus its window frame: no scan sweep, no close
  // button, no background plate. The menu column is the close affordance.
  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" aria-label="Notice log" tabindex="-1">
    <header class="head">
      <span class="eyebrow" id="eyebrow">NOTICE LOG</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <button class="ghost clear" id="clearBtn" type="button"></button>
    </header>
    <div class="filters" id="filters" role="tablist"></div>
    <div class="search" id="searchBar" role="search">
      <span class="search-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
      <input class="search-input" id="searchInput" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search notices" placeholder="SEARCH TITLE OR MESSAGE" title="Search notices" />
      <button class="search-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
      <span class="search-hint" aria-hidden="true">/</span>
    </div>
    <div class="list-wrap" id="listWrap">
      <div class="list" id="list" role="list"></div>
    </div>
    <div class="empty" id="empty" hidden></div>
    <div class="row-status strip" id="clearStrip" role="status" aria-live="polite" hidden>
      <span class="status-text" id="clearStripText"></span>
      <button class="status-action" id="clearUndoBtn" type="button" hidden></button>
    </div>
  </div>`;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-notice-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.noticeCenterAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var clearBtn = sh.getElementById("clearBtn");
    var filtersEl = sh.getElementById("filters");
    var searchBar = sh.getElementById("searchBar");
    var searchInput = sh.getElementById("searchInput");
    var searchClearBtn = sh.getElementById("searchClear");
    var listWrap = sh.getElementById("listWrap");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var clearStrip = sh.getElementById("clearStrip");
    var clearStripText = sh.getElementById("clearStripText");
    var clearUndoBtn = sh.getElementById("clearUndoBtn");

    var KIND_ORDER = ["system", "info", "success", "warning", "error", "quest", "approval", "clarification", "due", "review"];

    // Stroke-only glyphs copied from the bubble vocabulary: the accent colour is
    // the only fill, so one icon set reads at 18px on every kind.
    var KIND_ICONS = {
      system:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z"/><path d="M12 8v5"/><circle cx="12" cy="16.2" r="0.9" fill="currentColor" stroke="none"/></svg>',
      info:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v6"/><circle cx="12" cy="7.2" r="0.9" fill="currentColor" stroke="none"/></svg>',
      success:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m7.8 12.3 2.8 2.8 5.6-5.8"/></svg>',
      warning:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.4 21.2 20H2.8z"/><path d="M12 9v5"/><circle cx="12" cy="17.1" r="0.9" fill="currentColor" stroke="none"/></svg>',
      error:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8.2 2.8h7.6l5.4 5.4v7.6l-5.4 5.4H8.2l-5.4-5.4V8.2z"/><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6"/></svg>',
      quest:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 5h11l-1.8 3.5L16 12H5"/></svg>',
      approval:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8 20 6v6.2c0 4.3-3.2 7.6-8 9-4.8-1.4-8-4.7-8-9V6z"/><path d="m8.6 12.1 2.4 2.4 4.4-4.6"/></svg>',
      clarification:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.4 9.2a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.2-2.6 3.7"/><circle cx="12" cy="17.1" r="0.9" fill="currentColor" stroke="none"/></svg>',
      due:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><circle cx="12" cy="15.2" r="1.2" fill="currentColor" stroke="none"/></svg>',
      // A clock face with a counter-clockwise arrow: the weekly review and the
      // evening wrap both ask the user to look back, never forward.
      review:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.4 12A7.6 7.6 0 1 0 12 4.4"/><path d="M12 4.4l2.6 1.7M12 4.4l2.6-1.7"/><path d="M12 8.1V12l2.6 1.5"/></svg>',
    };

    var STRINGS = {
      en: {
        eyebrow: "NOTICE LOG",
        clear: "CLEAR ALL",
        all: "ALL",
        unread: "UNREAD",
        empty: "NO NOTICES YET",
        emptyFilter: "NOTHING MATCHES",
        noMatches: "NO MATCHES",
        search: "Search notices",
        searchPlaceholder: "SEARCH TITLE OR MESSAGE",
        clearSearch: "Clear search",
        dismiss: "Dismiss",
        close: "Close",
        justNow: "just now",
        // Clear all leaves one undoable strip. Same voice as the row feedback:
        // what happened, in a sentence, with one action after it.
        noticeCenterCleared: "Cleared {n} notices",
        noticeCenterUndo: "Undo",
        noticeCenterUndoFailed: "Couldn't restore them",
        // Same values as `i18n.js`; this page loads the bundle as a plain script
        // and prefers it, so these are only the fallback if it never arrives.
        noticeCenterToday: "Today",
        noticeCenterYesterday: "Yesterday",
      },
      zh: {
        eyebrow: "通知中心",
        clear: "清空全部",
        all: "全部",
        unread: "未读",
        empty: "暂无通知",
        emptyFilter: "没有符合条件的通知",
        noMatches: "没有匹配结果",
        search: "搜索通知",
        searchPlaceholder: "搜索标题或内容",
        clearSearch: "清除搜索",
        dismiss: "忽略",
        close: "关闭",
        justNow: "刚刚",
        noticeCenterCleared: "已清空 {n} 条通知",
        noticeCenterUndo: "撤销",
        noticeCenterUndoFailed: "没能恢复",
        noticeCenterToday: "今天",
        noticeCenterYesterday: "昨天",
      },
      "zh-TW": {
        eyebrow: "通知中心",
        clear: "清除全部",
        all: "全部",
        unread: "未讀",
        empty: "暫無通知",
        emptyFilter: "沒有符合條件的通知",
        noMatches: "沒有相符的結果",
        search: "搜尋通知",
        searchPlaceholder: "搜尋標題或內容",
        clearSearch: "清除搜尋",
        dismiss: "忽略",
        close: "關閉",
        justNow: "剛剛",
        noticeCenterCleared: "已清除 {n} 則通知",
        noticeCenterUndo: "復原",
        noticeCenterUndoFailed: "無法還原",
        noticeCenterToday: "今天",
        noticeCenterYesterday: "昨天",
      },
      ko: {
        eyebrow: "알림 센터",
        clear: "모두 지우기",
        all: "전체",
        unread: "안 읽음",
        empty: "아직 알림이 없습니다",
        emptyFilter: "조건에 맞는 알림이 없습니다",
        noMatches: "일치하는 알림 없음",
        search: "알림 검색",
        searchPlaceholder: "제목 또는 내용 검색",
        clearSearch: "검색 지우기",
        dismiss: "무시",
        close: "닫기",
        justNow: "방금",
        noticeCenterCleared: "알림 {n}개를 지웠습니다",
        noticeCenterUndo: "실행 취소",
        noticeCenterUndoFailed: "복원하지 못했습니다",
        noticeCenterToday: "오늘",
        noticeCenterYesterday: "어제",
      },
    };

    var KIND_LABEL = {
      en: {
        system: "SYSTEM", info: "INFO", success: "SUCCESS", warning: "WARNING",
        error: "ERROR", quest: "QUEST", approval: "APPROVAL", clarification: "INPUT",
        due: "DUE", review: "REVIEW",
      },
      zh: {
        system: "系统", info: "信息", success: "成功", warning: "警告",
        error: "错误", quest: "任务", approval: "审批", clarification: "询问",
        due: "到期", review: "回顾",
      },
      "zh-TW": {
        system: "系統", info: "資訊", success: "成功", warning: "警告",
        error: "錯誤", quest: "任務", approval: "審批", clarification: "詢問",
        due: "到期", review: "回顧",
      },
      ko: {
        system: "시스템", info: "정보", success: "성공", warning: "경고",
        error: "오류", quest: "퀘스트", approval: "승인", clarification: "질문",
        due: "마감", review: "회고",
      },
    };

    var state = {
      payload: { notices: [], lang: "en", unread: 0 },
      filter: "all",
      query: "",
      selectedId: null,
      expandedId: null,
      /** Per-notice transient copy/save feedback, keyed by notice id. */
      rowStatus: {},
      /**
       * The ids the last render actually painted. A close reports these, not the
       * store's full list: a row hidden by the query or a kind chip was never
       * seen and must stay unread.
       */
      paintedIds: [],
      booted: false,
      closing: false,
    };

    var heightFrame = null;
    var statusTimers = {};
    var observer = null;
    var unsubscribeUpdate = null;
    // One write per gesture: a second click on the same control while its
    // answer is in flight is ignored instead of sending a duplicate action.
    var pendingDismiss = Object.create(null);
    var clearBusy = false;
    var clearUndoBusy = false;

    // The page's own table is en/zh/ko; Traditional Chinese reuses the zh
    // copy as its safe base while i18n.js serves the Traditional chrome.
    function langKey(value) {
      var code = String(value || "").toLowerCase().replace(/_/g, "-");
      if (code === "zh-tw" || code === "zh-hk" || code === "zh-mo" || code.indexOf("zh-hant") === 0) return "zh-TW";
      if (code === "zh" || code.indexOf("zh-") === 0) return "zh";
      if (code === "ko" || code.indexOf("ko-") === 0) return "ko";
      return "en";
    }
    function tableKey(value) {
      var key = langKey(value);
      return key === "zh-TW" ? "zh" : key;
    }
    function strings() {
      return STRINGS[state.payload.lang] || STRINGS[tableKey(state.payload.lang)] || STRINGS.en;
    }

    // Newer notice-log copy lives in the pet's shared string table, which the
    // menu loads as a plain script before this module. Keeping it there means
    // the log and the bubbles speak from one dictionary instead of a second one
    // here. A key the bundle lacks (or a page opened without it) falls through
    // to the local table rather than showing a raw identifier.
    function petString(key) {
      var bundle = window.clawdI18n;
      var dict = bundle
      ? (bundle.i18n[state.payload.lang] || (langKey(state.payload.lang) === "zh-TW" ? bundle.i18n.zh : null) || bundle.i18n.en)
      : null;
      if (dict && dict[key]) return dict[key];
      var local = strings();
      if (local && typeof local[key] === "string" && local[key]) return local[key];
      return key;
    }

    function kindLabel(kind) {
      var dict = KIND_LABEL[state.payload.lang] || KIND_LABEL[tableKey(state.payload.lang)] ||
      (langKey(state.payload.lang) === "zh-TW" ? KIND_LABEL.zh : null) || KIND_LABEL.en;
      return dict[kind] || String(kind || "").toUpperCase();
    }

    function isNotice(value) {
      return !!value && typeof value === "object" &&
        typeof value.id === "string" && typeof value.title === "string";
    }

    // `sourceKind` is the attention kind whose card the notice mirrored. The
    // expanded strip offers Open for a review or wrap row because that field
    // names a window to open even though the row has no session. Keep it only
    // when it is a real non-empty string; anything else is dropped rather than
    // letting a malformed payload advertise an action that cannot run.
    function normalizeNotice(notice) {
      if (!isNotice(notice)) return null;
      var usable = typeof notice.sourceKind === "string" && notice.sourceKind.length > 0;
      if (usable) return notice;
      if (!Object.prototype.hasOwnProperty.call(notice, "sourceKind")) return notice;
      var copy = {};
      for (var key in notice) {
        if (Object.prototype.hasOwnProperty.call(notice, key) && key !== "sourceKind") copy[key] = notice[key];
      }
      return copy;
    }

    function normalizePayload(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var notices = Array.isArray(data.notices)
        ? data.notices.map(normalizeNotice).filter(function (n) { return n !== null; })
        : [];
      // Main owns the clear snapshot, so the offer is part of every payload. A
      // count that is not a positive integer is simply no offer instead of a
      // strip that cannot be undone.
      var count = data.undo && typeof data.undo === "object" && typeof data.undo.count === "number" &&
        isFinite(data.undo.count) && data.undo.count > 0
        ? Math.round(data.undo.count)
        : 0;
      return {
        notices: notices,
        lang: langKey(data.lang),
        unread: typeof data.unread === "number" && isFinite(data.unread)
          ? Math.max(0, Math.round(data.unread))
          : notices.filter(function (n) { return !n.read; }).length,
        undo: count > 0 ? { count: count } : null,
        undoFailed: data.undoFailed === true,
      };
    }

    function relativeTime(at) {
      if (typeof at !== "number" || !isFinite(at) || at <= 0) return "";
      var seconds = Math.max(0, (Date.now() - at) / 1000);
      if (seconds < 45) return strings().justNow;
      var minutes = Math.floor(seconds / 60);
      if (minutes < 60) return minutes + "m";
      var hours = Math.floor(minutes / 60);
      if (hours < 24) return hours + "h";
      var days = Math.floor(hours / 24);
      if (days < 7) return days + "d";
      return Math.floor(days / 7) + "w";
    }

    // The expanded row names the exact moment. The shape is HUD chrome (month
    // token + 24-hour clock), so it needs no per-language sentence.
    function absoluteTime(at) {
      if (typeof at !== "number" || !isFinite(at) || at <= 0) return "";
      var d = new Date(at);
      var pad = function (n) { return n < 10 ? "0" + n : String(n); };
      return MONTHS[d.getMonth()] + " " + d.getDate() + " " + d.getFullYear() +
        " · " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
    }

    function noticeById(id) {
      var notices = state.payload.notices;
      for (var i = 0; i < notices.length; i++) {
        if (notices[i].id === id) return notices[i];
      }
      return null;
    }

    function findRow(id) {
      var rows = visibleRows();
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].dataset.id === id) return rows[i];
      }
      return null;
    }

    // ── Day grouping ─────────────────────────────────────────────────────────
    // One header per local calendar day: a log opened after a weekend still says
    // which day each older row belongs to instead of flattening the whole past
    // into one lump. Rows keep their short relative times (just now / 4m / 2h)
    // because the header carries the date. Month names stay in the HUD's
    // uppercase monospace idiom for every language; only today/yesterday are
    // translated.

    var MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

    function dayStart(ts) {
      var d = new Date(ts);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }

    // YYYYMMDD as a number: a stable key that needs no timestamp arithmetic.
    function dayKey(date) {
      return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
    }

    // A notice with no usable timestamp gets no header rather than a bogus one.
    function noticeDay(notice) {
      var at = notice && notice.at;
      if (typeof at !== "number" || !isFinite(at) || at <= 0) return null;
      return dayStart(at);
    }

    function dayLabel(date) {
      var now = new Date();
      var today = dayStart(now.getTime());
      // Step through the Date constructor instead of subtracting 86400000 so a
      // DST change, a month boundary or a year boundary lands on the real
      // previous calendar day.
      var yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      var key = dayKey(date);
      if (key === dayKey(today)) return petString("noticeCenterToday");
      if (key === dayKey(yesterday)) return petString("noticeCenterYesterday");
      var label = MONTHS[date.getMonth()] + " " + date.getDate();
      if (date.getFullYear() !== today.getFullYear()) label += " " + date.getFullYear();
      return label;
    }

    function presentKinds() {
      var notices = state.payload.notices;
      var seen = {};
      var kinds = [];
      for (var i = 0; i < KIND_ORDER.length; i++) {
        var kind = KIND_ORDER[i];
        if (notices.some(function (n) { return n.kind === kind; })) {
          seen[kind] = true;
          kinds.push(kind);
        }
      }
      // Unknown kinds from a newer pet build still get a chip instead of
      // disappearing from the filter bar.
      for (var j = 0; j < notices.length; j++) {
        var extra = notices[j].kind || "system";
        if (!seen[extra]) {
          seen[extra] = true;
          kinds.push(extra);
        }
      }
      return kinds;
    }

    // Folded once per paint. The raw value stays in the field so the caret and
    // the clear affordance agree with what the user typed; a whitespace-only
    // query is "no query" for filtering and for the empty state.
    function activeQuery() {
      return state.query.trim().toLowerCase();
    }

    function filteredNotices() {
      var notices = state.payload.notices;
      var query = activeQuery();
      return notices.filter(function (n) {
        // Search stacks on top of the chip filter: UNREAD and a kind both keep
        // their own semantics, and only the rows that survive both paint.
        if (state.filter === "unread") {
          if (n.read) return false;
        } else if (state.filter !== "all" && n.kind !== state.filter) {
          return false;
        }
        if (!query) return true;
        var haystack = (String(n.title || "") + " " + String(n.message || "")).toLowerCase();
        return haystack.indexOf(query) !== -1;
      });
    }

    function visibleRows() {
      return Array.prototype.slice.call(listEl.querySelectorAll(".row"));
    }

    function chip(filter, label) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.dataset.filter = filter;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", state.filter === filter ? "true" : "false");
      btn.textContent = label;
      return btn;
    }

    function syncSearchChrome() {
      var s = strings();
      searchBar.classList.toggle("has-query", state.query.length > 0);
      searchInput.setAttribute("aria-label", s.search);
      searchInput.title = s.search;
      searchInput.placeholder = s.searchPlaceholder;
      searchClearBtn.setAttribute("aria-label", s.clearSearch);
      searchClearBtn.title = s.clearSearch;
    }

    function applyChrome() {
      var s = strings();
      eyebrowEl.textContent = s.eyebrow || "NOTICE LOG";
      panel.setAttribute("aria-label", s.eyebrow || "NOTICE LOG");
      clearBtn.textContent = s.clear;
      clearBtn.disabled = state.payload.notices.length === 0;
      countEl.textContent = String(state.payload.unread);
      countEl.dataset.zero = state.payload.unread > 0 ? "false" : "true";
      countEl.title = state.payload.unread + " " + s.unread;
      syncSearchChrome();
    }

    function applyFilters() {
      var kinds = presentKinds();
      if (state.filter !== "all" && state.filter !== "unread" && kinds.indexOf(state.filter) === -1) {
        state.filter = "all";
      }

      filtersEl.textContent = "";
      filtersEl.appendChild(chip("all", strings().all));
      filtersEl.appendChild(chip("unread", strings().unread));
      for (var i = 0; i < kinds.length; i++) {
        filtersEl.appendChild(chip(kinds[i], kindLabel(kinds[i])));
      }
      // The strip scrolls sideways rather than wrapping: the kinds that are
      // present depend on what the pet happened to say, so a second row would
      // appear and disappear between days, shifting the whole list down. The
      // right-edge mask tells the user there is more than what fits.
      filtersEl.classList.toggle("is-overflow", filtersEl.scrollWidth > filtersEl.clientWidth + 2);
    }

    /**
     * The quiet chip that names the task a notice became. It is inert by design:
     * a span with no tab stop, no click handler and no hover state of its own,
     * sitting inside the row's existing title line. The stored title is
     * ellipsized; the short label is flex:none, so even when the title has no
     * room left the chip shows "Task" rather than an empty box. The full title is
     * always in `title`.
     *
     * Search deliberately ignores it: this row's haystack is title + message,
     * and the chip is meta (like the expanded KIND/TIME facts), so adding it
     * would make the filter mean something the rest of the meta does not.
     */
    function buildTaskChip(taskTitle) {
      var labelText = petString("noticeCenterTaskChip");
      var text = typeof taskTitle === "string" ? taskTitle.trim() : "";
      var chip = document.createElement("span");
      chip.className = "task-chip";
      chip.title = text || labelText;
      var label = document.createElement("span");
      label.className = "task-chip-label";
      label.textContent = labelText;
      chip.appendChild(label);
      if (text) {
        var value = document.createElement("span");
        value.className = "task-chip-title";
        value.textContent = text;
        chip.appendChild(value);
      }
      return chip;
    }

    /**
     * Keep a saved row's chip honest without repainting the list: after "Save as
     * task" the durable payload has not been re-rendered (that would close the
     * open row), but the outcome carries the new task's title. `fallbackTitle` is
     * only used when the notice object itself has not caught up yet.
     */
    function renderTaskChip(row, id, fallbackTitle) {
      if (!row) return;
      var titleLine = row.querySelector(".title-line");
      if (!titleLine) return;
      var notice = noticeById(id);
      var taskId = notice && notice.taskId ? notice.taskId : (state.rowStatus[id] && state.rowStatus[id].taskId);
      if (!taskId) return;
      var stored = notice && typeof notice.taskTitle === "string" ? notice.taskTitle : "";
      var title = stored.trim() ? stored : (typeof fallbackTitle === "string" ? fallbackTitle : "");
      var existing = titleLine.querySelector(".task-chip");
      var replacement = buildTaskChip(title);
      if (existing) titleLine.replaceChild(replacement, existing);
      else titleLine.insertBefore(replacement, titleLine.querySelector(".expand"));
    }

    function buildRow(notice) {
      var s = strings();
      var expanded = state.expandedId === notice.id;
      var row = document.createElement("div");
      row.className = "row" + (expanded ? " expanded" : "");
      row.dataset.id = notice.id;
      row.dataset.kind = notice.kind || "system";
      row.dataset.read = notice.read ? "true" : "false";
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", notice.title);
      row.setAttribute("aria-expanded", expanded ? "true" : "false");
      row.tabIndex = -1;
      if (state.selectedId === notice.id) row.classList.add("selected");

      var icon = document.createElement("span");
      icon.className = "icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = KIND_ICONS[notice.kind] || KIND_ICONS.system;

      var body = document.createElement("span");
      body.className = "body";

      var titleLine = document.createElement("span");
      titleLine.className = "title-line";
      var dot = document.createElement("span");
      dot.className = "dot";
      dot.setAttribute("aria-hidden", "true");
      var title = document.createElement("span");
      title.className = "title";
      title.textContent = notice.title;
      // The title is ellipsized; the full line stays reachable on hover.
      title.title = notice.title;
      var expand = document.createElement("button");
      expand.type = "button";
      expand.className = "expand";
      expand.setAttribute("aria-expanded", expanded ? "true" : "false");
      expand.setAttribute("aria-label", expanded ? petString("noticeCenterCollapse") : petString("noticeCenterExpand"));
      expand.title = expanded ? petString("noticeCenterCollapse") : petString("noticeCenterExpand");
      expand.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
      expand.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        toggleExpanded(notice.id);
      });
      titleLine.appendChild(dot);
      titleLine.appendChild(title);
      // A notice that already became a task says so before the row is opened.
      // The chip stays inside the title line so the collapsed row's height is
      // unchanged; it is a span, not a control, and clicks fall through to the
      // row exactly as they do on the title itself.
      if (notice.taskId) titleLine.appendChild(buildTaskChip(notice.taskTitle));
      titleLine.appendChild(expand);

      var message = document.createElement("span");
      message.className = "msg";
      message.textContent = notice.message || "";
      message.title = notice.message || "";
      message.hidden = !notice.message;

      var statusEl = document.createElement("span");
      statusEl.className = "row-status";
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");
      statusEl.hidden = true;

      body.appendChild(titleLine);
      body.appendChild(message);
      body.appendChild(statusEl);
      body.appendChild(buildDetail(notice));

      var side = document.createElement("span");
      side.className = "side";
      var time = document.createElement("span");
      time.className = "time";
      time.textContent = relativeTime(notice.at);
      var dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "dismiss";
      dismiss.tabIndex = -1;
      dismiss.textContent = "×";
      dismiss.setAttribute("aria-label", s.dismiss);
      dismiss.title = s.dismiss;
      dismiss.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        dismissNotice(notice.id);
      });
      side.appendChild(time);
      side.appendChild(dismiss);

      row.appendChild(icon);
      row.appendChild(body);
      row.appendChild(side);

      row.addEventListener("click", function () { openNotice(notice.id); });
      row.addEventListener("focus", function () { selectRow(row, false); });

      renderStatus(statusEl, notice.id);
      return row;
    }

    /**
     * The expanded half of a row: meta rows, kind, exact timestamp and the
     * action strip. Everything here is inert except the buttons, so clicking the
     * detail still means "open the conversation" like the rest of the row.
     */
    function buildDetail(notice) {
      var detail = document.createElement("span");
      detail.className = "detail";

      var meta = Array.isArray(notice.meta) ? notice.meta : [];
      var metaRows = [];
      for (var i = 0; i < meta.length; i++) {
        // A malformed entry from an older or hand-written payload must not
        // take the whole list down; keep every entry that names a row.
        var entry = meta[i];
        if (!entry || typeof entry !== "object") continue;
        var labelText = typeof entry.label === "string" ? entry.label : "";
        var valueText = typeof entry.value === "string" ? entry.value : "";
        if (!labelText && !valueText) continue;
        var metaRow = document.createElement("span");
        metaRow.className = "meta-row";
        var label = document.createElement("span");
        label.className = "meta-label";
        label.textContent = labelText;
        var value = document.createElement("span");
        value.className = "meta-value";
        value.textContent = valueText;
        metaRow.appendChild(label);
        metaRow.appendChild(value);
        metaRows.push(metaRow);
      }
      if (metaRows.length) {
        var metaWrap = document.createElement("span");
        metaWrap.className = "meta";
        for (var m = 0; m < metaRows.length; m++) metaWrap.appendChild(metaRows[m]);
        detail.appendChild(metaWrap);
      }

      var facts = document.createElement("span");
      facts.className = "facts";
      facts.appendChild(fact(petString("noticeCenterKind"), kindLabel(notice.kind || "system")));
      // An undated row has no moment to name; an empty TIME fact would read
      // as a missing value rather than an absent one.
      var when = absoluteTime(notice.at);
      if (when) facts.appendChild(fact(petString("noticeCenterTime"), when));
      detail.appendChild(facts);

      var actions = document.createElement("span");
      actions.className = "actions";
      actions.setAttribute("role", "group");
      actions.setAttribute("aria-label", petString("noticeCenterActions"));
      // A session is the usual destination. A review or wrap row has no
      // session but still mirrors a card with a window of its own; the main
      // process reads `sourceKind` and opens that window for the row.
      var openable = !!notice.sessionId ||
        notice.sourceKind === "task-review" ||
        notice.sourceKind === "day-wrap";
      if (openable) {
        actions.appendChild(actionButton(petString("noticeCenterOpen"), "act--primary", function () {
          openNotice(notice.id);
        }));
      }
      actions.appendChild(actionButton(petString("noticeCenterCopy"), "", function () {
        copyNotice(notice.id);
      }));
      // Only text worth keeping earns a task: an empty notice has nothing to put
      // in materials/, and main re-checks the same rule.
      if (notice.canSaveTask) {
        var save = actionButton(petString("noticeCenterSaveTask"), "", function () {
          saveNotice(notice.id);
        });
        save.classList.add("act--save");
        actions.appendChild(save);
      }
      actions.appendChild(actionButton(petString("noticeCenterDismiss"), "act--danger", function () {
        dismissNotice(notice.id);
      }));
      detail.appendChild(actions);

      return detail;
    }

    function fact(labelText, valueText) {
      var factEl = document.createElement("span");
      factEl.className = "fact";
      var label = document.createElement("span");
      label.className = "fact-label";
      label.textContent = labelText;
      var value = document.createElement("span");
      value.className = "fact-value";
      value.textContent = valueText;
      factEl.appendChild(label);
      factEl.appendChild(value);
      return factEl;
    }

    function actionButton(labelText, extraClass, onClick) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "act" + (extraClass ? " " + extraClass : "");
      btn.textContent = labelText;
      btn.setAttribute("aria-label", labelText);
      btn.title = labelText;
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return btn;
    }

    // ── Row feedback / expansion ─────────────────────────────────────────────

    function saveErrorText(code) {
      if (code === "empty_text") return petString("noticeCenterSaveErrorEmpty");
      if (code === "folder_missing") return petString("noticeCenterSaveErrorFolder");
      if (code === "write_failed" || code === "directory_failed") return petString("noticeCenterSaveErrorWrite");
      if (code === "not_found") return petString("noticeCenterSaveErrorNotFound");
      return petString("noticeCenterSaveErrorInvalid");
    }

    function statusText(status) {
      if (status.kind === "copied") return petString("noticeCenterCopied");
      if (status.kind === "copy-failed") return petString("noticeCenterCopyFailed");
      if (status.kind === "task-created") return petString("noticeCenterTaskCreated");
      if (status.kind === "task-failed") {
        return petString("noticeCenterTaskFailed") + " — " + saveErrorText(status.code);
      }
      return "";
    }

    // ── The clear strip ──────────────────────────────────────────────────────
    // Clear all is the one gesture that is not about one row, so its feedback
    // lives in a panel-level strip. It reuses the row feedback's type and action
    // control, and there is exactly one: a later clear, or a failed Undo,
    // replaces the line instead of stacking a second one. The offer itself is
    // main's snapshot, which is why every payload can repaint it after a reload.

    function fillCount(template, n) {
      return String(template || "").replace(/\{n\}/g, String(n));
    }

    function showClearStrip(text, canUndo, failed) {
      clearStripText.textContent = text;
      clearUndoBtn.textContent = canUndo ? petString("noticeCenterUndo") : "";
      clearUndoBtn.hidden = !canUndo;
      clearStrip.dataset.tone = failed ? "error" : "ok";
      clearStrip.hidden = false;
      reportHeight();
    }

    function hideClearStrip() {
      if (clearStrip.hidden) return;
      clearStrip.hidden = true;
      clearStrip.dataset.tone = "";
      clearStripText.textContent = "";
      clearUndoBtn.textContent = "";
      clearUndoBtn.hidden = true;
      reportHeight();
    }

    function syncClearStrip() {
      var undo = state.payload.undo;
      if (undo && undo.count > 0) {
        // A failed write leaves the offer armed, so the retry control stays and
        // only the sentence changes.
        if (state.payload.undoFailed) {
          showClearStrip(petString("noticeCenterUndoFailed"), true, true);
          return;
        }
        showClearStrip(fillCount(petString("noticeCenterCleared"), undo.count), true, false);
        return;
      }
      hideClearStrip();
    }

    function renderStatus(el, id) {
      var status = state.rowStatus[id];
      // The link outlives this panel session: main derives it from the task's own
      // history (`from_notice`), so a notice saved yesterday still offers its task
      // after the log is closed and reopened.
      var notice = noticeById(id);
      var taskId = status && status.taskId
        ? status.taskId
        : (notice && notice.taskId ? notice.taskId : "");
      el.textContent = "";
      if (!status && !taskId) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      el.dataset.tone = status && (status.kind === "copy-failed" || status.kind === "task-failed")
        ? "error"
        : "ok";
      if (status) {
        var text = document.createElement("span");
        text.className = "status-text";
        text.textContent = statusText(status);
        el.appendChild(text);
      }
      // A saved notice keeps its offer: opening the task later is one click, and
      // the notice itself stays in the log untouched.
      if (taskId) {
        var open = document.createElement("button");
        open.type = "button";
        open.className = "status-action";
        var label = petString("noticeCenterOpenTasks");
        open.textContent = label;
        open.setAttribute("aria-label", label);
        open.title = label;
        open.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          runAction({ type: "open-task", id: id, taskId: taskId });
        });
        el.appendChild(open);
      }
      // Saving from this row is the one moment the payload is stale; the outcome
      // carries the new task's title, so patch the chip in place instead of
      // repainting the list and collapsing the open row.
      if (status && status.taskId) {
        renderTaskChip(el.closest ? el.closest(".row") : null, id, status.taskTitle);
      }
    }

    // Copy is a glance, not a state: the confirmation clears itself, but a
    // failure is reported the same way rather than swallowed.
    function setRowStatus(id, status) {
      if (statusTimers[id]) {
        clearTimeout(statusTimers[id]);
        statusTimers[id] = null;
      }
      if (status) state.rowStatus[id] = status;
      else delete state.rowStatus[id];
      var row = findRow(id);
      var el = row ? row.querySelector(".row-status") : null;
      if (el) renderStatus(el, id);
      if (status && (status.kind === "copied" || status.kind === "copy-failed")) {
        statusTimers[id] = setTimeout(function () {
          statusTimers[id] = null;
          delete state.rowStatus[id];
          var current = findRow(id);
          var target = current ? current.querySelector(".row-status") : null;
          if (target) renderStatus(target, id);
        }, 2600);
      }
    }

    function applyExpanded(row, expanded) {
      if (!row) return;
      row.classList.toggle("expanded", expanded);
      row.setAttribute("aria-expanded", expanded ? "true" : "false");
      var chevron = row.querySelector(".expand");
      if (!chevron) return;
      chevron.setAttribute("aria-expanded", expanded ? "true" : "false");
      var label = petString(expanded ? "noticeCenterCollapse" : "noticeCenterExpand");
      chevron.setAttribute("aria-label", label);
      chevron.title = label;
    }

    // Expansion is pure presentation: the payload, the read flag and the order
    // are all untouched, and the row is patched in place so scroll and focus
    // survive.
    function toggleExpanded(id) {
      if (!id) return;
      var next = state.expandedId === id ? null : id;
      if (state.expandedId && state.expandedId !== id) {
        applyExpanded(findRow(state.expandedId), false);
      }
      state.expandedId = next;
      applyExpanded(findRow(id), next === id);
      reportHeight();
    }

    function copyNotice(id) {
      if (!id) return;
      if (!api || !api.copy) {
        setRowStatus(id, { kind: "copy-failed" });
        return;
      }
      // Call through a promise chain so a synchronous throw from a broken
      // bridge becomes a rejection the row can report, not an uncaught error.
      Promise.resolve()
        .then(function () { return api.copy(id); })
        .then(function (result) {
          setRowStatus(id, result && result.ok ? { kind: "copied" } : { kind: "copy-failed" });
        })
        .catch(function () {
          setRowStatus(id, { kind: "copy-failed" });
        });
    }

    function saveNotice(id) {
      if (!id) return Promise.resolve();
      var row = findRow(id);
      var btn = row ? row.querySelector(".act--save") : null;
      if (btn && btn.disabled) return Promise.resolve();
      // Disabling a focused button sends focus to the document; remember the
      // keyboard was on it so the answer can hand it back.
      var hadFocus = !!btn && sh.activeElement === btn;
      if (btn) btn.disabled = true;
      return runAction({ type: "save-task", id }).then(function () {
        if (btn) btn.disabled = false;
        if (!hadFocus || sh.activeElement || state.closing) return;
        if (btn && btn.isConnected) {
          try { btn.focus({ preventScroll: true }); } catch (err) { btn.focus(); }
        } else {
          focusPanel();
        }
      });
    }

    /**
     * A section separator, not a row. It has no data-id, no tabindex, no role
     * and no click handler, so `visibleRows()` (which only collects `.row`),
     * the keyboard model and the card's own unread badge are all blind to it.
     * The count is the number of rows painted under this day in the *current*
     * filtered set, right-aligned past a hairline rule.
     */
    function buildDayHeader(date, count) {
      var header = document.createElement("div");
      header.className = "day";
      header.dataset.day = String(dayKey(date));

      var label = document.createElement("span");
      label.className = "day-label";
      label.textContent = dayLabel(date);

      var rule = document.createElement("span");
      rule.className = "day-rule";
      rule.setAttribute("aria-hidden", "true");

      var tally = document.createElement("span");
      tally.className = "day-count";
      tally.setAttribute("aria-hidden", "true");
      tally.textContent = String(count);

      header.appendChild(label);
      header.appendChild(rule);
      header.appendChild(tally);
      return header;
    }

    /**
     * Describe the list control that currently owns focus. Every paint rebuilds
     * the rows, which removes the focused node from the DOM; remembering which
     * row and affordance held focus lets the repaint put it back instead of
     * dropping the keyboard onto the document, where the list's keys stop
     * reaching the shadow root.
     */
    function focusedListControl() {
      var active = sh.activeElement;
      if (!active || !listEl.contains(active)) return null;
      var row = active.closest ? active.closest(".row") : null;
      if (!row || !row.dataset.id) return null;
      if (active.classList.contains("row")) return { id: row.dataset.id, selector: ".row", index: 0 };
      if (active.classList.contains("expand")) return { id: row.dataset.id, selector: ".expand", index: 0 };
      if (active.classList.contains("dismiss")) return { id: row.dataset.id, selector: ".dismiss", index: 0 };
      if (active.classList.contains("status-action")) return { id: row.dataset.id, selector: ".status-action", index: 0 };
      if (active.classList.contains("act")) {
        var acts = row.querySelectorAll(".act");
        var index = Array.prototype.indexOf.call(acts, active);
        if (index >= 0) return { id: row.dataset.id, selector: ".act", index: index };
      }
      return { id: row.dataset.id, selector: ".row", index: 0 };
    }

    function restoreListControl(identity) {
      if (!identity) return;
      var rows = listEl.querySelectorAll(".row");
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].dataset.id !== identity.id) continue;
        var target = null;
        if (identity.selector === ".row") target = rows[i];
        else if (identity.selector === ".act") {
          target = rows[i].querySelectorAll(".act")[identity.index] || null;
        } else {
          target = rows[i].querySelector(identity.selector);
        }
        if (!target) return;
        try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); }
        if (identity.selector === ".row") {
          try { target.scrollIntoView({ block: "nearest" }); } catch (err) { /* older Chromium */ }
        }
        return;
      }
    }

    function renderList(notices, resetScroll) {
      var previousTop = listEl.scrollTop;
      var focused = focusedListControl();
      listEl.textContent = "";
      // What this pass paints is what the reader can see. `closePanel` reports
      // exactly this set, so a row the filter hid keeps its unread dot.
      state.paintedIds = notices.map(function (n) { return n.id; });
      var stillSelected = notices.some(function (n) { return n.id === state.selectedId; });
      if (!stillSelected) state.selectedId = null;
      // Tally the filtered rows per calendar day first: the header shows that
      // count, so it must be known before the day's first row is appended. An
      // undated row is not tallied and never owns a header.
      var counts = {};
      for (var c = 0; c < notices.length; c++) {
        var counted = noticeDay(notices[c]);
        if (!counted) continue;
        var countedKey = dayKey(counted);
        counts[countedKey] = (counts[countedKey] || 0) + 1;
      }
      // Notices arrive newest first, so one pass in order is enough: a header is
      // emitted for the first painted row of a day, and a day whose rows were
      // all filtered out never reaches this loop, so it emits no header at all.
      var lastDay = null;
      for (var i = 0; i < notices.length; i++) {
        var notice = notices[i];
        var day = noticeDay(notice);
        if (day) {
          var key = dayKey(day);
          if (key !== lastDay) {
            listEl.appendChild(buildDayHeader(day, counts[key]));
            lastDay = key;
          }
        }
        listEl.appendChild(buildRow(notice));
      }
      restoreListControl(focused);
      // A repaint of the same view (an action answer or a refresh) keeps the
      // reader where they were; a new filter or query starts at the top.
      listEl.scrollTop = resetScroll ? 0 : previousTop;
    }

    function updateEmpty(notices) {
      // The list wrapper carries the scrollport and the bottom fade. With no
      // painted rows it has nothing to scroll, and leaving it to flex would
      // push the empty line and the strip to the bottom of the slot.
      listWrap.hidden = notices.length === 0;
      if (notices.length > 0) {
        emptyEl.hidden = true;
        return;
      }
      emptyEl.hidden = false;
      // A typed query gets its own wording: "no notices yet" would read as if the
      // log were empty rather than the search having missed.
      if (activeQuery()) {
        emptyEl.textContent = strings().noMatches;
        return;
      }
      emptyEl.textContent = state.payload.notices.length > 0
        ? strings().emptyFilter
        : strings().empty;
    }

    // One paint path for every filter change (chip, query, payload): rows and the
    // empty state are always rebuilt from the same list, and the height report
    // rides along with them.
    function paintList(resetScroll) {
      var notices = filteredNotices();
      renderList(notices, resetScroll === true);
      updateEmpty(notices);
      reportHeight();
    }

    function selectRow(row, moveFocus) {
      var rows = visibleRows();
      for (var i = 0; i < rows.length; i++) {
        rows[i].classList.toggle("selected", rows[i] === row);
      }
      state.selectedId = row ? row.dataset.id : null;
      if (moveFocus && row) {
        try { row.focus({ preventScroll: true }); } catch (err) { row.focus(); }
        try { row.scrollIntoView({ block: "nearest" }); } catch (err) { /* older Chromium */ }
      }
    }

    function moveSelection(delta, keepFocus) {
      var rows = visibleRows();
      if (!rows.length) return;
      var index = -1;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].classList.contains("selected")) { index = i; break; }
      }
      if (index < 0) index = delta > 0 ? -1 : rows.length;
      index = (index + delta + rows.length) % rows.length;
      if (keepFocus) {
        // Arrowing out of the search field highlights a row without moving the
        // caret: the user can keep typing, and Enter/Delete still act on what
        // the highlight is on.
        selectRow(rows[index], false);
        try { rows[index].scrollIntoView({ block: "nearest" }); } catch (err) { /* older Chromium */ }
        return;
      }
      selectRow(rows[index], true);
    }

    function selectedRow() {
      var rows = visibleRows();
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].classList.contains("selected")) return rows[i];
      }
      return null;
    }

    function focusPanel() {
      if (!panel) return;
      try { panel.focus({ preventScroll: true }); } catch (err) { panel.focus(); }
    }

    function isSearchTarget(target) {
      return !!searchInput && target === searchInput;
    }

    function isEditable(target) {
      if (!target || !target.tagName) return false;
      var tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
    }

    function focusSearch(selectAll) {
      if (!searchInput) return;
      try { searchInput.focus({ preventScroll: true }); } catch (err) { searchInput.focus(); }
      if (selectAll) {
        // Ctrl+F means "find again": keep an existing query selected so typing
        // replaces it, the way a browser find bar behaves.
        try { searchInput.select(); } catch (err) { /* caret only */ }
        return;
      }
      try {
        var end = searchInput.value.length;
        searchInput.setSelectionRange(end, end);
      } catch (err) { /* not fatal */ }
    }

    function setQuery(value, keepFocus) {
      var next = typeof value === "string" ? value : "";
      if (searchInput.value !== next) searchInput.value = next;
      state.query = next;
      syncSearchChrome();
      paintList(true);
      if (keepFocus) focusSearch(false);
    }

    /**
     * Only a list that actually overflows earns the bottom fade: on a short log
     * the same gradient would dim the last row for no reason.
     */
    function syncScrollFade() {
      if (!panel || !listEl) return;
      panel.classList.toggle("is-scrollable", listEl.scrollHeight - listEl.clientHeight > 2);
    }

    function reportHeight() {
      // A close tears the panel down; a measurement queued in the same frame
      // would only reach a slot that is already gone.
      if (state.closing) return;
      if (heightFrame) return;
      heightFrame = requestAnimationFrame(function () {
        heightFrame = null;
        syncScrollFade();
        if (typeof hostOptions.reportHeight !== "function") return;
        // The list may be scrolled: its client box is then shorter than its
        // content, so the panel alone under-reports. Add back what the scroll
        // hides to report what the whole log wants; the menu clamps that to its
        // cap and work area, and the list scrolls the difference. The menu adds
        // the slot's own top/bottom padding.
        var rect = panel.getBoundingClientRect();
        var hiddenByScroll = listWrap.hidden || !listEl
          ? 0
          : Math.max(0, listEl.scrollHeight - listEl.clientHeight);
        var height = Math.ceil(rect.height + hiddenByScroll);
        hostOptions.reportHeight(height);
      });
    }

    function pruneTransientState() {
      var notices = state.payload.notices;
      var alive = {};
      for (var i = 0; i < notices.length; i++) alive[notices[i].id] = true;
      if (state.expandedId && !alive[state.expandedId]) state.expandedId = null;
      for (var id in state.rowStatus) {
        if (!alive[id]) {
          delete state.rowStatus[id];
          if (statusTimers[id]) {
            clearTimeout(statusTimers[id]);
            statusTimers[id] = null;
          }
        }
      }
    }

    function render(payload, first) {
      // Remember whether the keyboard was inside the card before this paint;
      // if the paint removes the focused control (a dismissed row, the clear
      // strip, a disabled button) focus must not fall out to the page.
      var focusWasInside = !!sh.activeElement;
      state.payload = normalizePayload(payload);
      document.documentElement.lang = state.payload.lang;
      pruneTransientState();

      applyChrome();
      applyFilters();
      paintList(false);
      // The offer rides the payload, so a reload or a refresh repaints the same
      // strip; only main forgetting the snapshot takes it away.
      syncClearStrip();

      if (!first && !state.closing && focusWasInside && !sh.activeElement) focusPanel();

      if (first) {
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
      reportHeight();
    }

    function applyPayload(payload) {
      if (state.closing) return;
      var first = !state.booted;
      state.booted = true;
      render(payload, first);
    }

    // ── Actions ──────────────────────────────────────────────────────────────

    // `markRead` is true for the close the user means as "done" (Escape). The
    // menu's column is the close affordance now, so this is the panel's own
    // marking close. A closing report names the rows it painted; a filtered-out
    // row was never on screen and stays unread, which is the point of keeping
    // the unread dot. Clicking away or closing the menu never reaches here, so
    // it leaves the unread state alone, exactly like the window's blur did.
    function closePanel(markRead) {
      if (state.closing) return;
      state.closing = true;
      if (heightFrame) {
        cancelAnimationFrame(heightFrame);
        heightFrame = null;
      }
      if (api && api.close) {
        api.close(markRead === false
          ? { markRead: false }
          : { markRead: true, seen: state.paintedIds.slice() });
      }
      // Hosted: the menu owns the slot. Closing the log means returning to the
      // icon column, not sending the window away.
      if (typeof hostOptions.close === "function") {
        hostOptions.close();
        return;
      }
      window.close();
    }

    function applyOutcome(outcome) {
      if (!outcome || typeof outcome.id !== "string" || outcome.action !== "save-task") return;
      if (outcome.ok) {
        // A save answer does not repaint the list (it would collapse the open
        // row), so mirror the new link into the notice it belongs to. Without
        // this, the next filter or search repaint would rebuild the row from a
        // stale notice and drop the task chip that was just added.
        var notice = noticeById(outcome.id);
        if (notice) {
          if (typeof outcome.taskId === "string" && outcome.taskId) notice.taskId = outcome.taskId;
          if (typeof outcome.taskTitle === "string") notice.taskTitle = outcome.taskTitle;
        }
        setRowStatus(outcome.id, {
          kind: "task-created",
          taskId: outcome.taskId,
          taskTitle: outcome.taskTitle,
        });
      } else {
        setRowStatus(outcome.id, { kind: "task-failed", code: outcome.code });
      }
    }

    function runAction(action) {
      if (!api || !api.action) return Promise.resolve();
      var answer;
      try {
        answer = api.action(action);
      } catch (err) {
        // A synchronous throw from the bridge is still a failed gesture; feed
        // it through the same rejection path instead of escaping the handler.
        answer = Promise.reject(err);
      }
      return Promise.resolve(answer)
        .then(function (payload) {
          if (!payload) return;
          if (payload.outcome) applyOutcome(payload.outcome);
          // A save changes no row's content or order; repainting would throw away
          // the open row and its scroll position for a payload that is identical.
          if (action && action.type === "save-task") return;
          render(payload, false);
        })
        .catch(function () {
          // "open" destroys the surface before replying; a rejected promise here
          // is the expected end of this renderer, not an error to surface. A
          // failed save is different: it must still say why on the row.
          if (action && action.type === "save-task" && typeof action.id === "string") {
            setRowStatus(action.id, { kind: "task-failed", code: "invalid" });
          }
        });
    }

    function openNotice(id) {
      if (!id) return;
      runAction({ type: "open", id: id });
    }

    function dismissNotice(id) {
      if (!id || pendingDismiss[id]) return;
      pendingDismiss[id] = true;
      runAction({ type: "dismiss", id: id }).then(function () {
        delete pendingDismiss[id];
      });
    }

    // ── Wiring ───────────────────────────────────────────────────────────────

    filtersEl.addEventListener("click", function (event) {
      var target = event.target && event.target.closest ? event.target.closest(".chip") : null;
      if (!target) return;
      var filter = target.dataset.filter;
      if (!filter || filter === state.filter) return;
      state.filter = filter;
      state.selectedId = null;
      applyFilters();
      paintList(true);
      focusPanel();
    });

    // Typing only narrows the paint: the payload, the unread flag and the chip
    // filter are untouched, so the search never marks anything read.
    searchInput.addEventListener("input", function () {
      state.query = searchInput.value;
      syncSearchChrome();
      paintList(true);
    });

    // The whole bar is the target, not just the 10px text line: clicking the
    // glyph or the padding should still put the caret in the field.
    searchBar.addEventListener("mousedown", function (event) {
      if (event.target === searchInput) return;
      if (event.target && event.target.closest && event.target.closest("button")) return;
      event.preventDefault();
      focusSearch(false);
    });

    // Keep the caret in the field when the × is clicked; the button itself never
    // needs focus, and yanking focus to a control that then disappears is worse.
    searchClearBtn.addEventListener("mousedown", function (event) { event.preventDefault(); });
    searchClearBtn.addEventListener("click", function () { setQuery("", true); });

    clearBtn.addEventListener("click", function () {
      if (state.payload.notices.length === 0 || clearBusy) return;
      clearBusy = true;
      runAction({ type: "clear-all" }).then(function () {
        clearBusy = false;
      });
    });

    // The offer is one press: main puts the snapshot back at its original
    // timestamps and clears it, so a second press has nothing left to restore.
    clearUndoBtn.addEventListener("click", function () {
      if (clearUndoBusy) return;
      clearUndoBusy = true;
      runAction({ type: "undo-clear" }).then(function () {
        clearUndoBusy = false;
      });
    });

    // Keys are handled on the shadow root, not the page: the menu hears only the
    // keys this panel does not consume (notably the bare 1–5 that keep switching
    // the icon column while a panel is open). Handled keys stop here so the
    // menu's document handler cannot also move the column's focus.
    sh.addEventListener("keydown", function (event) {
      // IME composition owns Escape/Enter/arrows until the candidate window
      // closes; reacting mid-word would clear the query or open a row.
      if (event.isComposing || event.keyCode === 229) return;

      // The menu's document handler steps back on Backspace and 0 before it
      // consults the editable target. In a hosted panel those are text in the
      // search field, so they must not bubble out as menu chords.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      var mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey && (event.key === "f" || event.key === "F")) {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(true);
        return;
      }
      // "/" is the search key whenever the caret is not already in a text field;
      // typing a slash into the query must stay a slash.
      if (event.key === "/" && !mod && !event.altKey && !isEditable(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }
      if (event.key === "Escape") {
        // Esc in the field is an undo of the query, not a close; only an empty
        // query falls through. An open row collapses before the panel does.
        if (isSearchTarget(event.target) && state.query) {
          event.preventDefault();
          event.stopPropagation();
          setQuery("", true);
          return;
        }
        if (state.expandedId) {
          event.preventDefault();
          event.stopPropagation();
          toggleExpanded(state.expandedId);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        closePanel();
        return;
      }

      var inSearch = isSearchTarget(event.target);
      // Enter on a focused chrome button is that button's activation, not the
      // highlighted row's. Without this, tabbing to a chip and pressing Enter
      // would open the previously selected notice instead.
      var onButton = event.target && event.target.closest
        ? event.target.closest("button")
        : null;
      if (onButton && (event.key === "Enter" || event.key === " ")) return;

      // Home/End jump the highlight to the ends of the painted list. The search
      // field keeps them for caret movement, and a focused button keeps its own
      // defaults.
      if ((event.key === "Home" || event.key === "End") && !mod && !event.altKey &&
          !inSearch && !isEditable(event.target) && !onButton) {
        var edgeRows = visibleRows();
        if (edgeRows.length) {
          event.preventDefault();
          event.stopPropagation();
          selectRow(event.key === "Home" ? edgeRows[0] : edgeRows[edgeRows.length - 1], true);
          return;
        }
      }

      // Space opens the openable row. The search field owns its own typing, so a
      // space typed into it is a space, not a toggle.
      if (event.key === " " && !mod && !event.altKey && !inSearch && !isEditable(event.target)) {
        var spaceRow = selectedRow();
        if (spaceRow) {
          event.preventDefault();
          event.stopPropagation();
          toggleExpanded(spaceRow.dataset.id);
          return;
        }
      }
      // c / s are single-letter actions on the highlighted row. They must never
      // fire while the caret is in the search field.
      if (!mod && !event.altKey && !event.repeat && !isEditable(event.target)) {
        var key = event.key.toLowerCase();
        var keyRow = selectedRow();
        if (keyRow) {
          var keyNotice = noticeById(keyRow.dataset.id);
          if (key === "c") {
            event.preventDefault();
            event.stopPropagation();
            copyNotice(keyRow.dataset.id);
            return;
          }
          if (key === "s" && keyNotice && keyNotice.canSaveTask) {
            event.preventDefault();
            event.stopPropagation();
            saveNotice(keyRow.dataset.id);
            return;
          }
        }
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        moveSelection(1, inSearch);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        moveSelection(-1, inSearch);
        return;
      }
      // Left/Right have no meaning in a one-dimensional log, but leaving them
      // unclaimed let them bubble to the menu's document handler, which moved
      // focus out of the panel onto the icon column while the panel stayed up —
      // the keyboard silently left the dialog. Swallow them here.
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Enter") {
        var row = selectedRow();
        if (row) {
          event.preventDefault();
          event.stopPropagation();
          openNotice(row.dataset.id);
        }
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        // Backspace is always text editing in the field. Delete doubles as the
        // list's dismiss key whenever a row is highlighted, as it is on the list.
        if (inSearch && (event.key === "Backspace" || !selectedRow())) return;
        var target = selectedRow();
        if (target) {
          event.preventDefault();
          event.stopPropagation();
          dismissNotice(target.dataset.id);
        }
      }
    });

    // The panel is a slot, not a window: clicking its empty area is not a
    // click-away (the menu owns that). Keep the browser's context menu away.
    sh.addEventListener("contextmenu", function (event) { event.preventDefault(); });

    // The list changes height as rows and chips are added or filtered. One
    // observer keeps the slot measurement honest without every path calling
    // reportHeight by hand.
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }

    function samplePayload() {
      var now = Date.now();
      return {
        lang: "en",
        unread: 2,
        notices: [
          { id: "sample-1", kind: "warning", title: "Context running low", message: "This conversation is close to the model's context window. Start a new chat to keep responses fast.", at: now - 4 * 60000, read: false, sessionId: "sample-session", canSaveTask: true, meta: [{ label: "TIME", value: "3s" }, { label: "TOOLS", value: "2" }] },
          { id: "sample-2", kind: "success", title: "Background task finished", message: "The scheduled dependency audit completed with no critical findings.", at: now - 2 * 3600000, read: false, canSaveTask: true },
          { id: "sample-3", kind: "system", title: "Link start", message: "AIPA is online and standing by.", at: now - 3 * 86400000, read: true, canSaveTask: true },
        ],
      };
    }

    function boot() {
      // A panel can be closed while its stylesheet or payload is still in
      // flight. Nothing after that point should paint into a cleared shadow.
      if (state.closing) return;
      if (!api) {
        // Loaded outside Electron (screenshot harness): show representative rows
        // so both skins can be inspected without the factory.
        applyPayload(samplePayload());
        return;
      }
      if (typeof api.onUpdate === "function") unsubscribeUpdate = api.onUpdate(applyPayload);
      Promise.resolve(api.load())
        .then(applyPayload)
        .catch(function () { applyPayload({ notices: [], lang: "en", unread: 0 }); });
    }

    function destroy() {
      state.closing = true;
      if (heightFrame) {
        cancelAnimationFrame(heightFrame);
        heightFrame = null;
      }
      for (var id in statusTimers) {
        if (statusTimers[id]) clearTimeout(statusTimers[id]);
      }
      statusTimers = {};
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* already gone */ }
        observer = null;
      }
      if (typeof unsubscribeUpdate === "function") {
        try { unsubscribeUpdate(); } catch (err) { /* already gone */ }
        unsubscribeUpdate = null;
      }
      try { sh.innerHTML = ""; } catch (err) { /* already gone */ }
    }

    // The stylesheet arrives through a shadow-root <link>. Boot once it is in,
    // so the first measured height is the real one; the timeout is the belt to
    // the load event's braces.
    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      boot();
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

  window.PetNoticePanel = {
    available: true,
    mount: mount,
  };
})();
