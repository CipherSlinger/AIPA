/**
 * pet-review-panel.js — the week review, the Tasks surface's third tab.
 *
 * This is week-review.html's render path moved behind a mount seam, not a new
 * surface: the same stat tiles (with the pressable Past-due tile), the
 * seven-day chart whose day columns filter the finished list, the finished and
 * open sections, every open row's Done and Tomorrow with their single Undo,
 * the repeat refusal, and every `week-review` action id. It lives in a shadow
 * tree so its IDs and styles cannot leak into the menu that hosts it, and it
 * talks to the same `window.weekReviewAPI` the standalone page uses (the menu's
 * preload exposes the identical surface).
 *
 * The hosting seams are explicit:
 *   - height reports go to the menu's slot (`hostOptions.reportHeight`) rather
 *     than resizing a window of its own;
 *   - the panel's last close closes the host (`hostOptions.close`); in a tab
 *     shell that is the surface window, not a return to a ring;
 *   - the standalone window's own frame, scan sweep and close button are gone:
 *     the host is the close affordance, and the panel paints no plate.
 *
 * The Escape order is the card's own and is preserved exactly: the Past-due
 * filter peels first, then the day filter, then the panel. The panel consumes
 * the keys it handles (arrows, Enter/Space, Escape) on the shadow root, so the
 * menu's document handler only sees the bare 1–5 that switch the icon column.
 */
(function () {
  "use strict";

  // The review body, minus its window frame: no scan sweep, no close button,
  // no background plate. The menu column is the close affordance.
  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-labelledby="title">
    <header class="head">
      <div class="head-line">
        <button class="btn nav-btn" id="prevBtn" type="button" disabled
                aria-label="Previous week" title="Previous week">
          <span class="nav-glyph" aria-hidden="true">&#8249;</span>
        </button>
        <h1 class="title" id="title"></h1>
        <button class="btn nav-btn" id="nextBtn" type="button" disabled
                aria-label="Next week" title="Next week">
          <span class="nav-glyph" aria-hidden="true">&#8250;</span>
        </button>
      </div>
      <div class="range" id="range"></div>
    </header>

    <div class="body" id="body" tabindex="-1">
      <section class="stats" id="stats">
        <div class="stat" id="statFinished" data-stat="finished">
          <span class="stat-num" data-num>0</span>
          <span class="stat-cap" data-cap id="capFinished"></span>
        </div>
        <div class="stat" id="statTasks" data-stat="tasks">
          <span class="stat-num" data-num>0</span>
          <span class="stat-cap" data-cap id="capTasks"></span>
        </div>
        <div class="stat" id="statOpen" data-stat="open">
          <span class="stat-num" data-num>0</span>
          <span class="stat-cap" data-cap id="capOpen"></span>
        </div>
        <!-- Only "Past due" is pressable: it narrows the desk list below to the
             rows already late (the one tile whose number has a subset to show).
             Done and Tasks describe their own lists, and every desk row is
             already open, so those three stay inert numbers. -->
        <button class="stat stat-btn" id="statOverdue" data-stat="overdue" type="button"
                aria-pressed="false" disabled>
          <span class="stat-num" data-num>0</span>
          <span class="stat-cap" data-cap id="capOverdue"></span>
        </button>
      </section>

      <div class="compare" id="compare">
        <span class="cmp-arrow" id="cmpArrow" aria-hidden="true"></span>
        <span class="cmp-text" id="cmpText"></span>
      </div>

      <section class="chart" id="chart"></section>

      <section class="section">
        <h2 class="section-title" id="finishedTitle"></h2>
        <!-- Only while a day filter is active: clears it. The menu re-measures
             the slot after every show/hide. -->
        <button class="filter-chip" id="filterChip" type="button" hidden></button>
        <div class="rows" id="finishedRows"></div>
        <!-- Only when main caps the list (at 40 rows): how many distinct
             finished tasks the names do not cover. -->
        <p class="more-line" id="finishedMore" hidden></p>
        <p class="empty" id="finishedEmpty" hidden></p>
      </section>

      <section class="section">
        <h2 class="section-title" id="openTitle"></h2>
        <div class="rows" id="openRows"></div>
        <p class="empty" id="openEmpty" hidden></p>
      </section>
    </div>

    <!-- The result of an open-row gesture (a push or a Done) lives directly
         above the footer, outside the scrolling body, so it never scrolls away
         from the gesture that caused it. It is shown only after a real answer,
         and only one offer is up at a time. -->
    <div class="action-strip" id="actionStrip" role="status" hidden>
      <span id="actionText"></span>
      <button class="action-undo" id="actionUndoBtn" type="button" hidden></button>
    </div>

    <footer class="foot">
      <button class="btn ghost" id="copyBtn" type="button"></button>
      <button class="btn primary" id="openTasksBtn" type="button"></button>
    </footer>
  </div>`;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-review-panel.css">' + TEMPLATE;
    // Light/dark follows the menu's `data-mode`, not the pet's separate
    // SAO/Clawd skins: a hosted panel belongs to the menu it sits in.
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.weekReviewAPI || null;

    var panel = sh.getElementById("panel");
    var bodyEl = sh.getElementById("body");
    var titleEl = sh.getElementById("title");
    var rangeEl = sh.getElementById("range");
    var statFinished = sh.getElementById("statFinished");
    var statTasks = sh.getElementById("statTasks");
    var statOpen = sh.getElementById("statOpen");
    var statOverdue = sh.getElementById("statOverdue");
    var capFinished = sh.getElementById("capFinished");
    var capTasks = sh.getElementById("capTasks");
    var capOpen = sh.getElementById("capOpen");
    var capOverdue = sh.getElementById("capOverdue");
    var cmpArrow = sh.getElementById("cmpArrow");
    var cmpText = sh.getElementById("cmpText");
    var chartEl = sh.getElementById("chart");
    var finishedTitleEl = sh.getElementById("finishedTitle");
    var filterChipEl = sh.getElementById("filterChip");
    var finishedRowsEl = sh.getElementById("finishedRows");
    var finishedMoreEl = sh.getElementById("finishedMore");
    var finishedEmptyEl = sh.getElementById("finishedEmpty");
    var openTitleEl = sh.getElementById("openTitle");
    var openRowsEl = sh.getElementById("openRows");
    var openEmptyEl = sh.getElementById("openEmpty");
    var actionStripEl = sh.getElementById("actionStrip");
    var actionTextEl = sh.getElementById("actionText");
    var actionUndoBtn = sh.getElementById("actionUndoBtn");
    var copyBtn = sh.getElementById("copyBtn");
    var openTasksBtn = sh.getElementById("openTasksBtn");
    var prevBtn = sh.getElementById("prevBtn");
    var nextBtn = sh.getElementById("nextBtn");

    // Used only if a payload arrives without its label table (an older main or
    // a truncated fixture). A real payload always carries every string.
    var FALLBACK_LABELS = {
      title: "Last week",
      finished: "Done",
      tasks: "Tasks",
      open: "Open",
      overdue: "Past due",
      vsMore: "{n} more than the week before",
      vsFewer: "{n} fewer than the week before",
      vsSame: "Same as the week before",
      vsNone: "Nothing finished in either week",
      finishedTitle: "Finished",
      openTitle: "Still on the desk",
      emptyFinished: "Nothing was checked off last week.",
      emptyOpen: "The desk is clear.",
      close: "Close",
      openTasks: "Open Tasks",
      today: "today",
      tomorrow: "tomorrow",
      yesterday: "yesterday",
      daysLate: "{n} days late",
      more: "+{n} more",
      prevWeek: "Previous week",
      nextWeek: "Next week",
      copy: "Copy",
      copied: "Copied",
      copyFailed: "Couldn't copy",
      pushTomorrow: "Tomorrow",
      pushed: "Moved to tomorrow",
      pushUndo: "Undo",
      pushFailed: "Couldn't move it",
      done: "Done",
      doneHint: "Mark this task done",
      doneStrip: "{name} done",
      doneFailed: "Couldn't finish it",
      doneRefused: "Repeating — left alone",
      doneRefusedHint: "A repeat rolls to its next day on the brief, so this card leaves it alone",
      pastDueFilter: "Only past due",
      pastDueFilterHint: "Show just the tasks that are late",
      pastDueEmpty: "Nothing is past due",
    };

    var LOCALES = { en: "en-US", zh: "zh-CN", "zh-TW": "zh-TW", ko: "ko-KR" };

    var state = {
      payload: null,
      booted: false,
      closing: false,
      // Local `YYYY-MM-DD` of the day column narrowing the finished list, or
      // null when the list is whole. Reset on every week change.
      dayFilter: null,
      // True while the desk list is narrowed to rows already past due. Lives
      // beside the day filter and independently of it: a day narrows the
      // finished list, this narrows the desk. Reset on every week change.
      pastDueFilter: false,
      focusIndex: -1,
      heightFrame: null,
      animated: false,
      // Every week request gets a sequence number; only the newest answer may
      // repaint, so a slow older answer cannot overwrite a newer week.
      loadSeq: 0,
      // A copy is in flight; a second press is ignored until it answers.
      copyPending: false,
      // The timer that returns the Copy label after "Copied" / "Couldn't copy".
      copyResetTimer: null,
    };

    function isNum(value) {
      return typeof value === "number" && isFinite(value);
    }

    function num(value) {
      return isNum(value) ? Math.max(0, Math.round(value)) : 0;
    }

    function str(value) {
      return typeof value === "string" ? value : "";
    }

    function localeFor(lang) {
      // Region variants follow their base language, like main's LOCALES and the
      // other panel modules' lang() helpers.
      if (lang === "zh-TW") return LOCALES["zh-TW"];
      if (lang && String(lang).indexOf("zh") === 0) return LOCALES.zh;
      if (lang && String(lang).indexOf("ko") === 0) return LOCALES.ko;
      return LOCALES[lang] || LOCALES.en;
    }

    function normalizeLang(value) {
      var code = String(value || "").toLowerCase().replace(/_/g, "-");
      if (code === "zh-tw" || code === "zh-hk" || code === "zh-mo" || code.indexOf("zh-hant") === 0) return "zh-TW";
      if (code === "zh" || code.indexOf("zh-") === 0) return "zh";
      if (code === "ko" || code.indexOf("ko-") === 0) return "ko";
      return "en";
    }

    function normalizePayload(raw) {
      var data = raw && typeof raw === "object" ? raw : {};
      var incoming = data.labels && typeof data.labels === "object" ? data.labels : {};
      var labels = {};
      var key;
      for (key in FALLBACK_LABELS) {
        if (Object.prototype.hasOwnProperty.call(FALLBACK_LABELS, key)) {
          labels[key] = typeof incoming[key] === "string" ? incoming[key] : FALLBACK_LABELS[key];
        }
      }

      var days = [];
      var sourceDays = Array.isArray(data.days) ? data.days : [];
      var i;
      for (i = 0; i < 7; i += 1) {
        var source = sourceDays[i];
        if (source && typeof source === "object") {
          days.push({ day: str(source.day), count: num(source.count) });
        } else {
          days.push({ day: "", count: 0 });
        }
      }

      var rows = [];
      if (Array.isArray(data.rows)) {
        for (i = 0; i < data.rows.length; i += 1) {
          var row = data.rows[i];
          if (!row || typeof row !== "object") continue;
          var rowId = str(row.id);
          if (!rowId) continue;
          rows.push({
            id: rowId,
            title: str(row.title),
            day: str(row.day),
            dayLabel: str(row.dayLabel),
            count: Math.max(1, num(row.count)),
          });
        }
      }

      var openRows = [];
      if (Array.isArray(data.openRows)) {
        for (i = 0; i < data.openRows.length; i += 1) {
          var open = data.openRows[i];
          if (!open || typeof open !== "object") continue;
          var openId = str(open.id);
          if (!openId) continue;
          openRows.push({
            id: openId,
            title: str(open.title),
            dueOn: str(open.dueOn),
            dueLabel: str(open.dueLabel),
            overdue: open.overdue === true,
            overdueDays: num(open.overdueDays),
            repeat: open.repeat === true,
          });
        }
      }

      // Navigation state is whatever the payload says. A payload from an older
      // main has none of these: it still renders, with both arrows disabled.
      var weekOffset = isNum(data.weekOffset) ? Math.floor(data.weekOffset) : 0;

      return {
        lang: normalizeLang(data.lang),
        weekOffset: weekOffset,
        canGoBack: data.canGoBack === true,
        canGoForward: data.canGoForward === true,
        weekStart: str(data.weekStart),
        weekEnd: str(data.weekEnd),
        range: str(data.range),
        finished: num(data.finished),
        finishedTasks: num(data.finishedTasks),
        previousFinished: num(data.previousFinished),
        open: num(data.open),
        overdue: num(data.overdue),
        days: days,
        rows: rows,
        openRows: openRows,
        labels: labels,
      };
    }

    // ── Height reporting ──────────────────────────────────────────────────────
    // The menu grows the window to this number, clamped to its own cap and the
    // work area. We report what the card wants rather than what the clamped
    // slot shows, so the difference becomes the body's scroll range. The menu
    // adds the slot's own top/bottom padding.
    // The card's natural height, measured from its own children rather than
    // from the panel box: the panel fills the slot, so a taller slot would
    // otherwise keep reporting its old height and the window could grow but
    // never shrink back after a filter or a shorter week.
    function outerHeight(el) {
      if (!el || el.hidden) return 0;
      var cs = getComputedStyle(el);
      if (cs.display === "none") return 0;
      return el.getBoundingClientRect().height +
        (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    }

    function naturalHeight() {
      var cs = getComputedStyle(panel);
      var total = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      var kids = panel.children;
      for (var i = 0; i < kids.length; i += 1) {
        var child = kids[i];
        if (child === bodyEl) {
          var bs = getComputedStyle(bodyEl);
          total += (parseFloat(bs.paddingTop) || 0) + (parseFloat(bs.paddingBottom) || 0) +
            (parseFloat(bs.borderTopWidth) || 0) + (parseFloat(bs.borderBottomWidth) || 0);
          var rows = bodyEl.children;
          for (var j = 0; j < rows.length; j += 1) total += outerHeight(rows[j]);
          continue;
        }
        total += outerHeight(child);
      }
      return Math.ceil(total);
    }

    function reportHeight() {
      if (state.closing || state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (state.closing) return;
        if (typeof hostOptions.reportHeight !== "function") return;
        hostOptions.reportHeight(naturalHeight());
      });
    }

    // ── Date helpers (no payload date is reformatted as text) ─────────────────
    function weekdayLabel(dayString, lang) {
      var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayString || "");
      if (!match) return "";
      try {
        var date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
        return date.toLocaleDateString(localeFor(lang), { weekday: "short" });
      } catch (err) {
        return "";
      }
    }

    function fillTemplate(template, n) {
      return String(template || "").replace(/\{n\}/g, String(n));
    }

    function fillName(template, name) {
      return String(template || "").replace(/\{name\}/g, String(name == null ? "" : name));
    }

    function pad2(value) {
      return value < 10 ? "0" + value : String(value);
    }

    function localDayString(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }

    function shiftDay(dayString, offset) {
      var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayString || "");
      if (!match) return "";
      try {
        return localDayString(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + offset));
      } catch (err) {
        return "";
      }
    }

    // The due chip has one precedence order: one day late says "yesterday",
    // several days late fills `daysLate`'s `{n}`, a due day of today/tomorrow
    // says so, and only then does the main process's pre-formatted `dueLabel`
    // win. `daysLate` is the one label that arrives with a literal placeholder.
    function dueChipText(open, labels) {
      if (open.overdue) {
        if (open.overdueDays === 1) return labels.yesterday;
        if (open.overdueDays > 1) return fillTemplate(labels.daysLate, open.overdueDays);
      }
      if (open.dueOn) {
        var today = localDayString(new Date());
        if (open.dueOn === today) return labels.today;
        if (open.dueOn === shiftDay(today, 1)) return labels.tomorrow;
      }
      return open.dueLabel;
    }

    // ── Chrome ────────────────────────────────────────────────────────────────
    function setStat(el, value, capEl, caption) {
      var numberEl = el.querySelector("[data-num]");
      numberEl.textContent = String(value);
      capEl.textContent = caption;
      el.dataset.zero = value > 0 ? "false" : "true";
    }

    // The week-over-week sentence and its arrow. The copy builds the same
    // sentence the header shows, so both read from one place.
    function comparisonFor(p) {
      var s = p.labels;
      var arrowClass = "none";
      var arrow = "";
      var text;
      if (p.finished === p.previousFinished) {
        if (p.finished === 0) {
          text = s.vsNone;
          arrowClass = "none";
        } else {
          text = s.vsSame;
          arrowClass = "same";
        }
      } else if (p.finished > p.previousFinished) {
        text = fillTemplate(s.vsMore, p.finished - p.previousFinished);
        arrowClass = "more";
        arrow = "▲";
      } else {
        text = fillTemplate(s.vsFewer, p.previousFinished - p.finished);
        arrowClass = "fewer";
        arrow = "▼";
      }
      return { text: text, arrow: arrow, arrowClass: arrowClass };
    }

    function renderChrome(p) {
      var s = p.labels;
      titleEl.textContent = s.title;
      rangeEl.textContent = p.range;

      setStat(statFinished, p.finished, capFinished, s.finished);
      setStat(statTasks, p.finishedTasks, capTasks, s.tasks);
      setStat(statOpen, p.open, capOpen, s.open);
      setStat(statOverdue, p.overdue, capOverdue, s.overdue);
      statOverdue.classList.toggle("alert", p.overdue > 0);
      syncPastDueTile(p);

      var comparison = comparisonFor(p);
      cmpArrow.textContent = comparison.arrow;
      cmpArrow.className = "cmp-arrow " + comparison.arrowClass;
      cmpText.textContent = comparison.text;

      finishedTitleEl.textContent = s.finishedTitle;
      openTitleEl.textContent = openSectionText(p);
      openTasksBtn.textContent = s.openTasks;
      // A repaint must not interrupt copy feedback or reopen the button mid-call.
      if (!state.copyPending && !state.copyResetTimer) setCopyLabel(s.copy);
      copyBtn.disabled = state.copyPending;
      openTasksBtn.setAttribute("aria-label", s.openTasks);
      panel.setAttribute("aria-label", s.title);

      // The arrows follow the payload's own go/no-go flags; the page never
      // decides a week exists on its own.
      prevBtn.disabled = !p.canGoBack;
      nextBtn.disabled = !p.canGoForward;
      prevBtn.setAttribute("aria-label", s.prevWeek);
      nextBtn.setAttribute("aria-label", s.nextWeek);
      prevBtn.title = s.prevWeek;
      nextBtn.title = s.nextWeek;
    }

    // ── Day filter ─────────────────────────────────────────────────────────────
    // Clicking a day column narrows the finished list to the tasks whose last
    // completion fell on that day. Clicking it again, the chip, or Escape
    // clears it. Everything repaints through renderRows(), and the panel
    // re-reports its height because the chip and the list length change.
    function filterHasDay(p, day) {
      for (var i = 0; i < p.days.length; i += 1) {
        if (p.days[i].day === day && p.days[i].count > 0) return true;
      }
      return false;
    }

    // The chip's exact words. Copy writes the same line, so the clipboard and
    // the screen cannot disagree about which day is being shown.
    function filterChipText(p) {
      if (!state.dayFilter) return "";
      return weekdayLabel(state.dayFilter, p.lang) + " · " + visibleRows(p).length + " ×";
    }

    function updateFilterChip(p) {
      if (!state.dayFilter) {
        filterChipEl.hidden = true;
        filterChipEl.textContent = "";
        filterChipEl.title = "";
        filterChipEl.removeAttribute("aria-label");
        return;
      }
      var text = filterChipText(p);
      filterChipEl.textContent = text;
      filterChipEl.title = text;
      filterChipEl.setAttribute("aria-label", text);
      filterChipEl.hidden = false;
    }

    // Repaint the selected column state, the chip and the rows without
    // rebuilding the chart, so the focused/clicked column keeps focus.
    function applyFilterUi() {
      var p = state.payload;
      if (!p) return;
      var cols = chartEl.querySelectorAll('[data-testid="day-col"]');
      for (var i = 0; i < cols.length; i += 1) {
        var col = cols[i];
        if (col.tagName !== "BUTTON") continue;
        var selected = !!state.dayFilter && col.dataset.day === state.dayFilter;
        col.classList.toggle("selected", selected);
        col.setAttribute("aria-pressed", selected ? "true" : "false");
      }
      chartEl.classList.toggle("filtered", !!state.dayFilter);
      updateFilterChip(p);
      // The list is rebuilt for a different set of rows, so an old keyboard
      // position inside it no longer means anything.
      state.focusIndex = -1;
      renderRows(p);
      reportHeight();
    }

    function toggleDayFilter(day) {
      if (!state.payload || !filterHasDay(state.payload, day)) return;
      state.dayFilter = state.dayFilter === day ? null : day;
      applyFilterUi();
    }

    function clearDayFilter() {
      if (!state.dayFilter) return;
      state.dayFilter = null;
      applyFilterUi();
    }

    // ── Past-due filter ────────────────────────────────────────────────────────
    // The "Past due" tile is a second, independent door: the day filter narrows
    // the finished list, this narrows the desk to the rows already late. The
    // tile is disabled when nothing is past due, so a press can never open an
    // empty list; an active filter that loses its last row clears itself below.
    function pastDueRows(p) {
      var out = [];
      for (var i = 0; i < p.openRows.length; i += 1) {
        if (p.openRows[i].overdue) out.push(p.openRows[i]);
      }
      return out;
    }

    function shownOpenRows(p) {
      return state.pastDueFilter ? pastDueRows(p) : p.openRows;
    }

    // The desk section's heading. While the filter is on it carries the count
    // of rows shown, in the same quiet style the range line uses; the whole desk
    // omits the count, exactly like the unfolded list.
    function openSectionText(p) {
      if (state.pastDueFilter) {
        return p.labels.openTitle + " · " + shownOpenRows(p).length;
      }
      return p.labels.openTitle;
    }

    function syncPastDueTile(p) {
      // The rows themselves decide whether the door opens: a tile that says
      // "past due" but has none on the desk would open onto nothing.
      var canFilter = pastDueRows(p).length > 0;
      statOverdue.disabled = !canFilter;
      statOverdue.classList.toggle("selected", state.pastDueFilter);
      statOverdue.setAttribute("aria-pressed", state.pastDueFilter ? "true" : "false");
      var label = canFilter ? p.labels.pastDueFilter : p.labels.pastDueEmpty;
      statOverdue.setAttribute("aria-label", label);
      statOverdue.title = canFilter ? p.labels.pastDueFilterHint : p.labels.pastDueEmpty;
    }

    // A filter whose rows are all gone is pointless: it clears itself rather than
    // leaving an empty list under a lit tile. A desk that can still show one late
    // row leaves the filter exactly as the user set it.
    function normalizePastDueFilter(p) {
      if (state.pastDueFilter && pastDueRows(p).length === 0) state.pastDueFilter = false;
    }

    // Repaint everything the past-due filter touches: the tile, the desk list
    // (whose heading carries the shown count while on) and the measured height.
    function applyPastDueUi() {
      var p = state.payload;
      if (!p) return;
      normalizePastDueFilter(p);
      syncPastDueTile(p);
      renderRows(p);
      reportHeight();
    }

    function togglePastDueFilter() {
      var p = state.payload;
      if (!p || pastDueRows(p).length === 0) return;
      state.pastDueFilter = !state.pastDueFilter;
      applyPastDueUi();
    }

    // ── Chart ──────────────────────────────────────────────────────────────────
    function renderChart(p, first) {
      var max = 1;
      var i;
      for (i = 0; i < p.days.length; i += 1) {
        if (p.days[i].count > max) max = p.days[i].count;
      }
      // max stays 1 when every day is empty, so a zero week is all baselines.
      var hasPeak = false;
      for (i = 0; i < p.days.length; i += 1) {
        if (p.days[i].count > 0 && p.days[i].count === max) { hasPeak = true; break; }
      }

      chartEl.textContent = "";
      chartEl.classList.remove("grow");
      chartEl.classList.toggle("filtered", !!state.dayFilter);
      for (i = 0; i < p.days.length; i += 1) {
        var day = p.days[i];
        var isZero = day.count === 0;
        var isPeak = hasPeak && day.count === max;
        var isSelected = !isZero && state.dayFilter === day.day;
        // Only a day with something finished is interactive. A zero day keeps
        // today's inert div, so it never enters the tab order.
        var col = document.createElement(isZero ? "div" : "button");
        if (!isZero) col.type = "button";
        col.className = "day-col" + (isZero ? " zero" : "") + (isPeak ? " peak" : "") +
          (isSelected ? " selected" : "");
        col.setAttribute("data-testid", "day-col");
        col.dataset.day = day.day;
        if (!isZero) {
          var colLabel = weekdayLabel(day.day, p.lang) + " · " + day.count;
          col.title = colLabel;
          col.setAttribute("aria-label", colLabel);
          col.setAttribute("aria-pressed", isSelected ? "true" : "false");
          col.addEventListener("click", function () {
            toggleDayFilter(this.getAttribute("data-day"));
          });
        }

        var countEl = document.createElement("span");
        countEl.className = "day-count";
        countEl.textContent = isZero ? "0" : String(day.count);
        col.appendChild(countEl);

        var track = document.createElement("div");
        track.className = "bar-track";
        var bar = document.createElement("div");
        bar.className = "bar-fill";
        bar.setAttribute("data-testid", "bar");
        bar.setAttribute("data-count", String(day.count));
        // Proportional to the busiest day, with a small floor so a count of 1
        // beside a huge peak is still visible rather than a hairline.
        bar.style.height = isZero ? "2px" : Math.max(6, Math.round((day.count / max) * 54)) + "px";
        bar.style.animationDelay = (i * 32) + "ms";
        track.appendChild(bar);
        col.appendChild(track);

        var label = document.createElement("span");
        label.className = "day-label";
        label.textContent = weekdayLabel(day.day, p.lang);
        col.appendChild(label);

        chartEl.appendChild(col);
      }

      // Grow once, on the very first paint only. A reduced-motion user gets the
      // settled chart because the stylesheet disables the keyframes.
      if (first && !state.animated) {
        state.animated = true;
        chartEl.classList.add("grow");
      }
    }

    // ── Rows ───────────────────────────────────────────────────────────────────
    // A row is a div rather than a button because an open row can carry its own
    // Tomorrow button, and a button may not contain another control. It keeps
    // the button's behaviour: role, tab stop, and Enter/Space activation below.
    function makeRow(className, id) {
      var row = document.createElement("div");
      row.className = "row " + className;
      row.dataset.action = "open";
      row.dataset.id = id;
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.setAttribute("data-testid", className === "finished-row" ? "finished-row" : "open-row");
      return row;
    }

    // Rows shown for the current day filter. The desk half is never filtered:
    // it describes now, not the reviewed day.
    function visibleRows(p) {
      if (!state.dayFilter) return p.rows;
      var out = [];
      for (var i = 0; i < p.rows.length; i += 1) {
        if (p.rows[i].day === state.dayFilter) out.push(p.rows[i]);
      }
      return out;
    }

    function renderRows(p) {
      finishedRowsEl.textContent = "";
      var rows = visibleRows(p);
      var i;
      for (i = 0; i < rows.length; i += 1) {
        var row = rows[i];
        var button = makeRow("finished-row", row.id);
        button.title = row.title;

        var main = document.createElement("span");
        main.className = "row-main";
        var title = document.createElement("span");
        title.className = "row-title";
        title.textContent = row.title;
        main.appendChild(title);
        if (row.count > 1) {
          var mult = document.createElement("span");
          mult.className = "row-mult";
          mult.textContent = "×" + row.count;
          main.appendChild(mult);
        }
        button.appendChild(main);

        var day = document.createElement("span");
        day.className = "row-day";
        day.textContent = row.dayLabel;
        button.appendChild(day);
        finishedRowsEl.appendChild(button);
      }
      // A filtered day with no matching named row (the cap could have hidden
      // the whole day) shows the usual empty copy rather than a blank section.
      finishedRowsEl.hidden = rows.length === 0;
      finishedEmptyEl.textContent = p.labels.emptyFinished;
      finishedEmptyEl.hidden = rows.length > 0;

      // Main caps the named rows (40). `finishedTasks` still carries the whole
      // week, so the difference is exactly how many names were left out. While
      // a day filter is active we cannot know how many of the missing names fell
      // on that day, so the line is hidden instead of inventing a number.
      var hiddenFinished = Math.max(0, p.finishedTasks - p.rows.length);
      if (!state.dayFilter && hiddenFinished > 0 && p.labels.more) {
        finishedMoreEl.textContent = fillTemplate(p.labels.more, hiddenFinished);
        finishedMoreEl.hidden = false;
      } else {
        finishedMoreEl.textContent = "";
        finishedMoreEl.hidden = true;
      }

      openRowsEl.textContent = "";
      openTitleEl.textContent = openSectionText(p);
      var deskRows = shownOpenRows(p);
      for (i = 0; i < deskRows.length; i += 1) {
        var open = deskRows[i];
        var openButton = makeRow("open-row" + (open.overdue ? " overdue" : ""), open.id);
        openButton.title = open.title;

        var openMain = document.createElement("span");
        openMain.className = "row-main";
        // The late rows carry a 5px alert dot as well as their warn chip: the
        // dot is the same row marker the brief and notice panels use, and it
        // keeps "late" readable without relying on colour alone.
        if (open.overdue) {
          var dot = document.createElement("span");
          dot.className = "row-dot";
          dot.setAttribute("aria-hidden", "true");
          openMain.appendChild(dot);
        }
        var openTitle = document.createElement("span");
        openTitle.className = "row-title";
        openTitle.textContent = open.title;
        openMain.appendChild(openTitle);
        openButton.appendChild(openMain);

        var side = document.createElement("span");
        side.className = "row-side";
        var chip = dueChipText(open, p.labels);
        if (chip) {
          var due = document.createElement("span");
          due.className = "due" + (open.overdue ? " warn" : "");
          due.textContent = chip;
          side.appendChild(due);
        }
        // Every open row can be finished, dated or not: "this one is actually
        // done" does not depend on when it was owed. Done sits first so the row
        // reads as finish, then defer.
        var done = document.createElement("button");
        done.type = "button";
        done.className = "action-btn done-btn";
        done.setAttribute("data-testid", "done-btn");
        done.setAttribute("data-id", open.id);
        done.textContent = p.labels.done;
        // A repeating task is a refusal here — main leaves it alone rather than
        // rolling the occurrence forward (that is the brief's answer). The button
        // still presses and still sends Done, so main stays the single
        // authority; it only says so beforehand and never hides.
        if (open.repeat) done.setAttribute("aria-disabled", "true");
        done.setAttribute("aria-label", open.repeat ? p.labels.doneRefusedHint : p.labels.doneHint);
        done.title = open.repeat ? p.labels.doneRefusedHint : p.labels.doneHint;
        side.appendChild(done);

        // Only a dated row due today or earlier may be pushed. An undated row
        // gets nothing: moving it to tomorrow would invent a deadline the user
        // never set. A row already due tomorrow or later gets nothing either.
        var today = localDayString(new Date());
        if (open.dueOn && open.dueOn <= today) {
          var push = document.createElement("button");
          push.type = "button";
          push.className = "action-btn push-btn";
          push.setAttribute("data-testid", "push-btn");
          push.setAttribute("data-id", open.id);
          push.textContent = p.labels.pushTomorrow;
          push.setAttribute("aria-label", p.labels.pushTomorrow);
          push.title = p.labels.pushTomorrow;
          side.appendChild(push);
        }
        if (side.childNodes.length) openButton.appendChild(side);
        openRowsEl.appendChild(openButton);
      }
      openRowsEl.hidden = deskRows.length === 0;
      // A filtered desk with nothing left reads as the past-due empty state,
      // though the tile normally clears itself first. The whole desk keeps its
      // own copy.
      openEmptyEl.textContent = state.pastDueFilter ? p.labels.pastDueEmpty : p.labels.emptyOpen;
      openEmptyEl.hidden = deskRows.length > 0;
    }

    // Describe the row control that currently owns focus, if any. Rows are
    // rebuilt on every payload, which removes the focused control from the DOM;
    // remembering which row and which affordance held focus lets the rebuild
    // put it back instead of dropping the keyboard onto the document, where
    // this panel's own key handler would stop hearing it.
    function focusedRowControl() {
      var active = sh.activeElement;
      if (!active || !active.classList) return null;
      var row = active.classList.contains("row")
        ? active
        : (active.closest ? active.closest('.row[data-action="open"]') : null);
      if (!row || !row.dataset.id) return null;
      if (active.classList.contains("done-btn")) return { id: row.dataset.id, part: ".done-btn" };
      if (active.classList.contains("push-btn")) return { id: row.dataset.id, part: ".push-btn" };
      if (active === row) return { id: row.dataset.id, part: "" };
      return null;
    }

    // Put focus back on the freshly rebuilt twin of the control that had it.
    // A row that left the card (a finished one-off) has no twin; the caller
    // then keeps focus on the dialog itself.
    function restoreRowControl(identity) {
      if (!identity) return false;
      var rows = actionRows();
      for (var i = 0; i < rows.length; i += 1) {
        if (rows[i].dataset.id !== identity.id) continue;
        var target = identity.part ? rows[i].querySelector(identity.part) : rows[i];
        if (!target) target = rows[i];
        state.focusIndex = i;
        try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); }
        try { target.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* older engines */ }
        return true;
      }
      return false;
    }

    function render(raw, first) {
      if (state.closing) return;
      var focused = !first ? focusedRowControl() : null;
      var payload = normalizePayload(raw);
      state.payload = payload;
      // Every fresh card is a fresh desk: a Done may have finished the last
      // past-due row while the filter was on, so the filter settles before the
      // chrome paints the tile it belongs to.
      normalizePastDueFilter(payload);
      // Rows are rebuilt, so any old keyboard position is meaningless.
      state.focusIndex = -1;
      renderChrome(payload);
      renderChart(payload, first);
      renderRows(payload);
      updateFilterChip(payload);
      restoreRowControl(focused);
      // A repaint can remove the control that had focus (a finished row, a
      // week's day column). Keep the keyboard inside the card rather than
      // letting it fall to the document, where its chords are gone.
      if (!first && !state.closing && !sh.activeElement) focusPanel();

      if (first) {
        panel.classList.add("visible");
        requestAnimationFrame(function () {
          if (state.closing) return;
          try { panel.focus({ preventScroll: true }); } catch (err) { panel.focus(); }
          reportHeight();
        });
      }
      reportHeight();
    }

    // ── Actions ────────────────────────────────────────────────────────────────
    function sendAction(action) {
      if (!api || typeof api.action !== "function") return;
      try {
        var answer = api.action(action);
        if (answer && typeof answer.catch === "function") answer.catch(function () {});
      } catch (err) { /* fail open: the card just stays */ }
    }

    function openTask(id) {
      if (!id) return;
      sendAction({ type: "open", id: id });
    }

    function openTasks() {
      // When hosted as the Tasks surface's Review tab, switch that shell back
      // to its task list first. Standalone/menu hosts pass no callback and
      // keep the action-only hand-off.
      if (typeof hostOptions.openTasks === "function") {
        try { hostOptions.openTasks(); } catch (err) { /* fall through to the action */ }
      }
      sendAction({ type: "open-tasks" });
    }

    // ── Copy ──────────────────────────────────────────────────────────────────
    function setCopyLabel(text) {
      copyBtn.textContent = text;
      copyBtn.setAttribute("aria-label", text);
      copyBtn.title = text;
    }

    // The clipboard text is the card, flattened: the header, the counts, the
    // comparison sentence, the seven-day strip, then both lists in their own
    // order. A filtered finished list narrows to what is on screen, and the chip
    // says which day that is; the desk list narrows only when its own tile is
    // pressed, and its heading says how many rows that left.
    function copyTextFor(p) {
      var s = p.labels;
      var lines = [];
      var i;

      lines.push(s.title + " · " + p.range);
      lines.push(
        p.finished + " " + String(s.finished).toLowerCase() +
        " · " + p.finishedTasks + " " + String(s.tasks).toLowerCase() +
        " · " + p.open + " " + String(s.open).toLowerCase() +
        " · " + p.overdue + " " + String(s.overdue).toLowerCase()
      );
      if (state.dayFilter) lines.push(filterChipText(p));
      lines.push(comparisonFor(p).text);

      var dayParts = [];
      for (i = 0; i < p.days.length; i += 1) {
        dayParts.push(weekdayLabel(p.days[i].day, p.lang) + " " + p.days[i].count);
      }
      lines.push("");
      lines.push(dayParts.join(" · "));

      lines.push("");
      lines.push(s.finishedTitle);
      var rows = visibleRows(p);
      if (rows.length === 0) {
        lines.push(s.emptyFinished);
      } else {
        for (i = 0; i < rows.length; i += 1) {
          lines.push(rows[i].count > 1
            ? "- " + rows[i].title + " (×" + rows[i].count + ") · " + rows[i].dayLabel
            : "- " + rows[i].title);
        }
      }

      lines.push("");
      // The desk heading carries the shown count while filtered, so the
      // clipboard and the screen cannot disagree about which rows are on it.
      lines.push(openSectionText(p));
      var openShown = shownOpenRows(p);
      if (openShown.length === 0) {
        lines.push(state.pastDueFilter ? s.pastDueEmpty : s.emptyOpen);
      } else {
        for (i = 0; i < openShown.length; i += 1) {
          var chip = dueChipText(openShown[i], s);
          lines.push(chip
            ? "- " + openShown[i].title + " · " + chip
            : "- " + openShown[i].title);
        }
      }

      // No trailing blank line: the last line is the last row (or empty copy).
      return lines.join("\n");
    }

    function finishCopy(ok) {
      state.copyPending = false;
      copyBtn.disabled = false;
      var s = state.payload ? state.payload.labels : FALLBACK_LABELS;
      setCopyLabel(ok ? s.copied : s.copyFailed);
      if (state.copyResetTimer) clearTimeout(state.copyResetTimer);
      state.copyResetTimer = setTimeout(function () {
        state.copyResetTimer = null;
        var current = state.payload ? state.payload.labels : FALLBACK_LABELS;
        setCopyLabel(current.copy);
      }, ok ? 1600 : 2400);
    }

    function copyCard() {
      if (state.copyPending) return;
      var p = state.payload;
      if (!p || !api || typeof api.copy !== "function") return;
      // A new press during the feedback window replaces that feedback rather
      // than stacking timers; the label is about to become Copy again anyway.
      if (state.copyResetTimer) {
        clearTimeout(state.copyResetTimer);
        state.copyResetTimer = null;
      }
      var text = copyTextFor(p);
      state.copyPending = true;
      copyBtn.disabled = true;
      setCopyLabel(p.labels.copy);
      var answer;
      try {
        answer = api.copy(text);
      } catch (err) {
        answer = Promise.reject(err);
      }
      Promise.resolve(answer).then(function (result) {
        finishCopy(!!result && result.ok === true);
      }).catch(function () {
        finishCopy(false);
      });
    }

    // ── Open-row actions: Tomorrow and Done ────────────────────────────────────
    function isPayload(data) {
      return !!data && typeof data === "object" &&
        !!data.labels && typeof data.labels === "object" && Array.isArray(data.days);
    }

    // One strip serves both gestures. `text` is already complete: the caller
    // says what happened, and `ok` decides only whether Undo can be offered.
    function showActionStrip(text, ok) {
      var s = state.payload ? state.payload.labels : FALLBACK_LABELS;
      actionTextEl.textContent = text;
      actionUndoBtn.textContent = ok ? s.pushUndo : "";
      actionUndoBtn.hidden = !ok;
      actionStripEl.classList.toggle("failed", !ok);
      actionStripEl.hidden = false;
      reportHeight();
    }

    function hideActionStrip() {
      if (actionStripEl.hidden) return;
      var hadFocus = !!sh.activeElement && actionStripEl.contains(sh.activeElement);
      actionStripEl.hidden = true;
      actionStripEl.classList.remove("failed");
      actionTextEl.textContent = "";
      actionUndoBtn.textContent = "";
      actionUndoBtn.hidden = true;
      reportHeight();
      // Hiding the strip removes the focused Undo button from the layout; hand
      // focus back to the dialog so the keyboard stays in the card.
      if (hadFocus && !state.closing && !sh.activeElement) focusPanel();
    }

    // Show the outcome of one answer, if it carried one. A push that changed
    // nothing and a Done on a row that was already finished carry no outcome, so
    // they leave no strip: silence is the honest answer for a no-op. A refusal
    // is not a no-op from the page's side — the gesture was denied, not ignored.
    function showOutcome(payload) {
      // The strip copies the card's own label table, which `render` has just
      // normalized: a payload from an older main may carry none of these keys,
      // and the fallback table is what keeps the strip speaking.
      var labels = state.payload ? state.payload.labels : FALLBACK_LABELS;
      // A refused Done wrote nothing, so it has no Undo; it still answers, or
      // the press would look like it never registered.
      var refused = payload.refused && typeof payload.refused === "object" ? payload.refused : null;
      if (refused && refused.reason === "repeat") {
        showActionStrip(labels.doneRefused, false);
        return;
      }
      var push = payload.push && typeof payload.push === "object" ? payload.push : null;
      // The em dash only separates a success from its Undo; a failure line
      // stands alone, as it always has.
      if (push) {
        showActionStrip(
          push.ok === true ? labels.pushed + " — " : labels.pushFailed,
          push.ok === true
        );
        return;
      }
      var done = payload.done && typeof payload.done === "object" ? payload.done : null;
      if (done) {
        showActionStrip(
          done.ok === true
            ? fillName(labels.doneStrip, done.title) + " — "
            : labels.doneFailed,
          done.ok === true
        );
        return;
      }
      // An answer that carried no outcome (the task was gone or had already
      // been settled elsewhere) must not leave the previous gesture's strip up.
      hideActionStrip();
    }

    // The answer to an action carries the whole fresh card. Repaint first, then
    // report the outcome, so the strip sits under the list it just shortened and
    // the slot's measured height includes it.
    function runAction(action) {
      if (!action || !action.id || !api || typeof api.action !== "function") return;
      var answer;
      try {
        answer = api.action(action);
      } catch (err) {
        return;
      }
      Promise.resolve(answer).then(function (payload) {
        if (state.closing || !isPayload(payload)) return;
        render(payload, false);
        showOutcome(payload);
      }).catch(function () { /* fail open: the card stays */ });
    }

    function pushTomorrow(id) {
      runAction({ type: "push-tomorrow", id: id });
    }

    function finishTask(id) {
      runAction({ type: "done", id: id });
    }

    function undoAction() {
      // The strip describes the gesture being undone; it goes at the press, and
      // the fresh card that comes back puts the row back as it was.
      hideActionStrip();
      if (!api || typeof api.action !== "function") return;
      var answer;
      try {
        answer = api.action({ type: "undo" });
      } catch (err) {
        return;
      }
      Promise.resolve(answer).then(function (payload) {
        if (state.closing) return;
        if (isPayload(payload)) render(payload, false);
        hideActionStrip();
      }).catch(function () { /* fail open */ });
    }

    // Hosted: the menu owns the slot. Closing the card means returning to the
    // icon column, not sending a window away; the last Escape is the menu's.
    function closePanel() {
      state.closing = true;
      hideActionStrip();
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (typeof hostOptions.close === "function") {
        hostOptions.close();
        return;
      }
      try {
        if (api && typeof api.close === "function") api.close();
        else window.close();
      } catch (err) { /* window already gone */ }
    }

    function actionRows() {
      return Array.prototype.slice.call(
        bodyEl.querySelectorAll('.row[data-action="open"]')
      );
    }

    function focusRow(rows, index) {
      var i;
      for (i = 0; i < rows.length; i += 1) rows[i].classList.remove("kb-focus");
      var target = rows[index];
      if (!target) return;
      state.focusIndex = index;
      target.classList.add("kb-focus");
      try { target.focus({ preventScroll: false }); } catch (err) { target.focus(); }
    }

    // ── Week navigation ────────────────────────────────────────────────────────
    // The page keeps the current card exactly as it is until the answer arrives;
    // there is deliberately no spinner and no clearing. `weekOffset` comes from
    // the payload, so the step is always relative to the week on screen.
    function currentOffset() {
      return state.payload && isNum(state.payload.weekOffset) ? state.payload.weekOffset : 0;
    }

    function loadWeek(offset) {
      if (!api || typeof api.load !== "function") return false;
      var seq = state.loadSeq + 1;
      state.loadSeq = seq;
      var answer;
      try {
        answer = api.load(offset);
      } catch (err) {
        return false;
      }
      Promise.resolve(answer).then(function (payload) {
        // A newer request has superseded this one; its answer is stale.
        if (state.closing || seq !== state.loadSeq) return;
        // A day belongs to exactly one week, so a filter cannot survive a week
        // change (including a stale answer landing after a newer one). The desk
        // filter is about "now", not the reviewed week, but its tile and heading
        // belong to the card being replaced; the fresh card starts unfolded.
        // Neither can a push result: it described a row on the week being left.
        state.dayFilter = null;
        state.pastDueFilter = false;
        hideActionStrip();
        render(payload, false);
      }).catch(function () { /* fail open: the current week stays */ });
      return true;
    }

    function goBack() {
      if (!state.payload || !state.payload.canGoBack) return false;
      return loadWeek(currentOffset() - 1);
    }

    function goForward() {
      if (!state.payload || !state.payload.canGoForward) return false;
      return loadWeek(currentOffset() + 1);
    }

    // ── Wiring ────────────────────────────────────────────────────────────────
    // One click path for pointer and keyboard: Enter calls the focused row's
    // own click(), so both gestures produce the same action.
    bodyEl.addEventListener("click", function (event) {
      var target = event.target;
      // The row's own controls own their click; the row's open gesture never
      // sees it.
      var done = target && target.closest ? target.closest(".done-btn") : null;
      if (done) {
        event.preventDefault();
        event.stopPropagation();
        finishTask(done.getAttribute("data-id"));
        return;
      }
      var push = target && target.closest ? target.closest(".push-btn") : null;
      if (push) {
        event.preventDefault();
        event.stopPropagation();
        pushTomorrow(push.getAttribute("data-id"));
        return;
      }
      var row = target && target.closest ? target.closest('.row[data-action="open"]') : null;
      if (!row) return;
      var rows = actionRows();
      state.focusIndex = rows.indexOf(row);
      openTask(row.getAttribute("data-id"));
    });

    copyBtn.addEventListener("click", copyCard);
    // The tile is outside the body's delegated click path (it sits above the
    // lists, in the header strip), so it owns its own listener.
    statOverdue.addEventListener("click", togglePastDueFilter);
    actionUndoBtn.addEventListener("click", undoAction);
    openTasksBtn.addEventListener("click", openTasks);
    filterChipEl.addEventListener("click", clearDayFilter);
    prevBtn.addEventListener("click", function () {
      if (prevBtn.disabled) return;
      goBack();
    });
    nextBtn.addEventListener("click", function () {
      if (nextBtn.disabled) return;
      goForward();
    });

    // Only reveal the scrollbar thumb while the body is actually being scrolled.
    var scrollTimer = null;
    bodyEl.addEventListener("scroll", function () {
      bodyEl.classList.add("scrolling");
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(function () {
        scrollTimer = null;
        bodyEl.classList.remove("scrolling");
      }, 600);
    });

    function onPointerDown() {
      var rows = actionRows();
      for (var i = 0; i < rows.length; i += 1) rows[i].classList.remove("kb-focus");
    }
    sh.addEventListener("pointerdown", onPointerDown, true);

    // Keys are handled on the shadow root, not the page: the menu hears only
    // the keys this panel does not consume (notably the bare 1–5 that keep
    // switching the icon column while a panel is open). Handled keys stop here
    // so the menu's document handler cannot also move the column's focus.
    function onKeyDown(event) {
      // An IME owns Escape and the arrow keys until its candidate window closes;
      // reacting mid-word would close the card or move focus under the user.
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // A filter clears before the card closes, the same way the notice log's
        // search field clears first. The desk filter peels first, then the day
        // filter, then the card: the more recently opened door closes first.
        if (state.pastDueFilter) {
          state.pastDueFilter = false;
          applyPastDueUi();
          return;
        }
        if (state.dayFilter) {
          clearDayFilter();
          return;
        }
        closePanel();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      // Enter/Space on a focused day column or the Past-due tile must behave like
      // a click even for a synthetic keydown (a real browser does this natively;
      // isolated test harnesses do not). Both are real buttons, so Tab reaches
      // them, and handling them here never interferes with ←/→ below: only these
      // two keys are consumed.
      if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        var focused = sh.activeElement;
        if (focused && focused.tagName === "BUTTON" &&
            focused.classList &&
            (focused.classList.contains("day-col") || focused.classList.contains("stat-btn"))) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) focused.click();
          return;
        }
      }

      // The week is the card's primary axis: left/right walk weeks from
      // anywhere, including while a row has focus. The payload's flags decide
      // whether a step exists, so a disabled direction does nothing. The keys
      // stop here either way: the menu must not move the column's focus while
      // the card owns the keyboard.
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) goBack();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) goForward();
        return;
      }

      var rows = actionRows();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        if (!rows.length) return;
        var next;
        if (event.key === "ArrowDown") {
          next = state.focusIndex < 0 ? 0 : (state.focusIndex + 1) % rows.length;
        } else {
          next = state.focusIndex < 0 ? rows.length - 1 : (state.focusIndex - 1 + rows.length) % rows.length;
        }
        focusRow(rows, next);
        return;
      }
      // A row is a div with role="button", so it has none of a button's native
      // key activation; Enter and Space reproduce it. The Tomorrow button inside
      // a row is a real button, so it keeps its own native activation.
      if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        var active = sh.activeElement;
        if (event.repeat) return;
        if (active && active.classList && active.classList.contains("row") &&
            active.getAttribute("data-action") === "open") {
          event.preventDefault();
          event.stopPropagation();
          active.click();
        }
      }
    }
    sh.addEventListener("keydown", onKeyDown);

    window.addEventListener("resize", reportHeight);
    sh.addEventListener("contextmenu", function (event) { event.preventDefault(); });

    var observer = null;
    if (typeof ResizeObserver === "function") {
      try {
        observer = new ResizeObserver(function () { reportHeight(); });
        observer.observe(panel);
        observer.observe(bodyEl);
      } catch (err) { /* measurement is best-effort */ }
    }

    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
      document.fonts.ready.then(reportHeight).catch(function () {});
    }

    // A bare browser (a screenshot harness without the product preload) gets
    // representative rows instead of a blank card. The real menu always has
    // `weekReviewAPI`.
    function samplePayload() {
      var labels = {};
      for (var key in FALLBACK_LABELS) {
        if (Object.prototype.hasOwnProperty.call(FALLBACK_LABELS, key)) labels[key] = FALLBACK_LABELS[key];
      }
      function dayKey(offset) {
        var now = new Date();
        return localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
      }
      var days = [];
      for (var i = 6; i >= 0; i -= 1) {
        days.push({ day: dayKey(-i - 7), count: i === 1 ? 2 : (i % 3 === 0 ? 1 : 0) });
      }
      return {
        lang: "en",
        weekOffset: 0,
        canGoBack: true,
        canGoForward: false,
        weekStart: dayKey(-13),
        weekEnd: dayKey(-7),
        range: "Last week",
        finished: 4,
        finishedTasks: 3,
        previousFinished: 2,
        open: 3,
        overdue: 1,
        days: days,
        rows: [
          { id: "s1", title: "Ship the menu shell", day: dayKey(-9), dayLabel: "Tue", count: 2 },
          { id: "s2", title: "Audit the notice colours", day: dayKey(-11), dayLabel: "Thu", count: 1 },
          { id: "s3", title: "Sort the vendor invoices", day: dayKey(-12), dayLabel: "Fri", count: 1 },
        ],
        openRows: [
          { id: "o1", title: "Polish the review panel", dueOn: dayKey(-2), dueLabel: "Wed", overdue: true, overdueDays: 2 },
          { id: "o2", title: "Refactor the pet menu", dueOn: dayKey(0), dueLabel: "today", overdue: false, overdueDays: 0 },
          { id: "o3", title: "Weekly status report", dueOn: dayKey(1), dueLabel: "tomorrow", overdue: false, overdueDays: 0, repeat: true },
        ],
        labels: labels,
      };
    }

    function boot() {
      if (state.closing) return;
      state.booted = true;
      if (!api) {
        render(samplePayload(), true);
        return;
      }
      var loading;
      try { loading = api.load(); } catch (err) { loading = null; }
      Promise.resolve(loading)
        .then(function (payload) { render(payload, true); })
        .catch(function () { render(null, true); });
    }

    function focusPanel() {
      if (!panel) return;
      try { panel.focus({ preventScroll: true }); } catch (err) { panel.focus(); }
    }

    function destroy() {
      state.closing = true;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.copyResetTimer) {
        clearTimeout(state.copyResetTimer);
        state.copyResetTimer = null;
      }
      if (scrollTimer) {
        clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* already gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      sh.removeEventListener("pointerdown", onPointerDown, true);
      sh.removeEventListener("keydown", onKeyDown);
      try { sh.innerHTML = ""; } catch (err) { /* already gone */ }
    }

    // The stylesheet arrives through a shadow-root <link>. Boot once it is in,
    // so the first measured height is the real one; the timeout is the belt to
    // the load event's braces.
    var cssReady = false;
    var startTimer = null;
    function start() {
      if (cssReady) return;
      cssReady = true;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      boot();
    }

    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    startTimer = setTimeout(start, 150);

    return {
      focus: focusPanel,
      destroy: destroy,
    };
  }

  window.PetReviewPanel = {
    available: true,
    mount: mount,
  };
})();
