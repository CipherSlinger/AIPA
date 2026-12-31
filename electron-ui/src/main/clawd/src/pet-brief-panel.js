/**
 * pet-brief-panel.js — the task brief, hosted in the pet menu's panel slot.
 *
 * This is task-brief.js's render path moved behind a mount seam, not a new
 * card: the same rows, due chooser, Done/Undo line, capture row, filters, row
 * chords and `task-brief` actions. It lives in a shadow tree so its IDs and
 * styles cannot leak into the menu that hosts it, and it talks to the same
 * `window.taskBriefAPI` the standalone page uses (the menu's preload exposes
 * the identical surface).
 *
 * The two hosting seams are explicit:
 *   - height reports go to the menu's slot (`hostOptions.reportHeight`) rather
 *     than resizing a window of its own;
 *   - closing returns to the icon column (`hostOptions.close`), and the last
 *     Escape is left to bubble to the menu.
 *
 * The card asks for a payload, paints every row of the desk, and sends one
 * action per gesture. It never imports the app's locale JSON: the payload
 * carries the pet's language plus every string.
 */
(function () {
  "use strict";

  // The brief's body, minus its window frame: no scan sweep and no close
  // button. The menu column is the close affordance; the panel is hosted in
  // the menu's slot, so it paints no background of its own.
  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1">
    <header class="head">
      <span class="eyebrow" id="eyebrow">TASK BRIEF</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="range" id="range" hidden></span>
      <span class="spacer"></span>
      <span class="date" id="date"></span>
      <div class="filter" id="filter" role="search" hidden>
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="filterInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Filter tasks" placeholder="Filter tasks" title="Filter tasks" />
        <button class="filter-clear" id="filterClear" type="button" aria-label="Clear filter" title="Clear filter">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
    </header>
    <div class="list" id="list"></div>
    <div class="empty" id="empty" hidden></div>
    <div class="error" id="error" role="status" aria-live="polite" hidden></div>
    <div class="undo" id="undo" hidden>
      <span class="undo-text" id="undoText" role="status" aria-live="polite"></span>
      <span class="undo-sep" aria-hidden="true">·</span>
      <button class="undo-btn" id="undoBtn" type="button">Undo</button>
    </div>
    <div class="capture" id="capture" hidden>
      <span class="capture-glyph" aria-hidden="true">+</span>
      <input class="capture-input" id="captureInput" type="text" maxlength="200" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Add a task" placeholder="What needs doing?" title="Add a task" />
      <span class="capture-hint" aria-hidden="true">↵</span>
    </div>
    <footer class="foot">
      <button class="new-task" id="newTaskBtn" type="button">
        <span id="newTaskLabel">New task</span>
      </button>
      <button class="open-tasks" id="openTasksBtn" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h15"/><path d="m13 6 6 6-6 6"/></svg>
        <span id="openTasksLabel">Open Tasks</span>
      </button>
      <span class="hint" id="hint" hidden>
        <kbd id="shortcut"></kbd>
        <span id="hintLabel">open brief</span>
      </span>
    </footer>
  </div>
  <div class="due-menu" id="dueMenu" role="menu" hidden></div>`;

  /**
   * Mount the brief into a host element (the menu's panel slot). All of the
   * card's state lives in this closure, so a closed panel is genuinely fresh
   * the next time it is opened — the same promise the standalone window kept
   * by destroying itself.
   */
  function mount(host, options) {
  var hostOptions = options || {};
  var sh = host.attachShadow({ mode: "open" });
  sh.innerHTML = '<link rel="stylesheet" href="pet-brief-panel.css">' + TEMPLATE;
  if (hostOptions.mode) host.dataset.mode = hostOptions.mode;
  // The menu already knows the brief's summon chord (it is the chord the
  // menu's own footer names). The standalone payload carries it too; when it
  // is absent this keeps the card's hint honest instead of silently hiding it.
  var hostShortcut = typeof hostOptions.shortcut === "string" ? hostOptions.shortcut : "";

  var api = window.taskBriefAPI || null;

  var panel = sh.getElementById("panel");
  var eyebrowEl = sh.getElementById("eyebrow");
  var countEl = sh.getElementById("count");
  var rangeEl = sh.getElementById("range");
  var dateEl = sh.getElementById("date");
  var filterEl = sh.getElementById("filter");
  var filterInput = sh.getElementById("filterInput");
  var filterClearBtn = sh.getElementById("filterClear");
  var listEl = sh.getElementById("list");
  var emptyEl = sh.getElementById("empty");
  var openTasksBtn = sh.getElementById("openTasksBtn");
  var openTasksLabel = sh.getElementById("openTasksLabel");
  var hintEl = sh.getElementById("hint");
  var shortcutEl = sh.getElementById("shortcut");
  var hintLabel = sh.getElementById("hintLabel");
  var errorEl = sh.getElementById("error");
  var undoEl = sh.getElementById("undo");
  var undoTextEl = sh.getElementById("undoText");
  var undoBtn = sh.getElementById("undoBtn");
  var captureEl = sh.getElementById("capture");
  var captureInput = sh.getElementById("captureInput");
  var newTaskBtn = sh.getElementById("newTaskBtn");
  var newTaskLabel = sh.getElementById("newTaskLabel");
  var dueMenuEl = sh.getElementById("dueMenu");

  var STATUSES = ["needs_you", "in_progress", "assigned", "ready", "inbox"];
  // How many rows the number chords name. `1`–`4` have always meant the first
  // four tasks on the desk, and they still do: the list scrolls the rest into
  // view, but the chords keep naming the same four rows, which is exactly what
  // the range indicator says. A row past the fourth gets no key badge.
  var KEYED_ROWS = 4;
  var STATUS_LABEL_KEY = {
    needs_you: "needsYou",
    in_progress: "inProgress",
    assigned: "assigned",
    ready: "ready",
    inbox: "inbox",
  };

  // Fallbacks exist for the standalone screenshot harness and for a main
  // process from an older build; a real payload always carries all of these.
  var FALLBACK_LABELS = {
    eyebrow: "TASK BRIEF",
    openTasks: "Open Tasks",
    empty: "Nothing on your desk",
    unassigned: "Unassigned",
    materials: "{n} materials",
    materialOne: "{n} material",
    close: "Close",
    needsYou: "Needs you",
    inProgress: "In progress",
    assigned: "Assigned",
    ready: "Ready",
    inbox: "Inbox",
    shortcutHint: "open brief",
    untitled: "Untitled task",
    justNow: "now",
    filterPlaceholder: "Filter tasks",
    filterEmpty: "No matching tasks",
    filterClear: "Clear filter",
    capture: "New task",
    captureHint: "Add a task",
    capturePlaceholder: "What needs doing?",
    captureFailed: "Couldn't add it",
    range: "{start}–{end} of {total}",
    scroll: "scroll",
    dueToday: "TODAY",
    dueTomorrow: "TOMORROW",
    dueLate: "{n}D LATE",
    start: "Start",
    startHint: "Start work on this task",
    done: "Done",
    doneHint: "Mark this task done",
    doneFailed: "Could not finish the task. Try again.",
    doneUndelivered: "Task finished, but AIPA was closed and its task list was not refreshed.",
    deferLabel: "Move the due day to tomorrow",
    deferHint: "Push this task to tomorrow",
    deferFailed: "Could not move the due day. Try again.",
    deferLine: "Due tomorrow · {name}",
    deferUndoFailed: "Could not put the due day back. Try again.",
    // The due marker's chooser. The marker names the control; the options are
    // the same four answers the main app's due chip gives. `dueLine` carries
    // `{day}` in the marker's own words, filled by the page.
    dueMenuLabel: "Set the due day",
    dueMenuToday: "Today",
    dueMenuTomorrow: "Tomorrow",
    dueNextWeek: "Next week",
    dueClear: "No due day",
    dueClearHint: "Remove the due day",
    dueLine: "Due {day} · {name}",
    dueClearedLine: "Due day cleared · {name}",
    dueFailed: "Could not change the due day. Try again.",
    repeatLine: "Done · next {when} · {name}",
    repeatUndoFailed: "Could not put the task back on its old day. Try again.",
    undoLine: "Task done · {name}",
    undo: "Undo",
    undoFailed: "Could not restore the task. It may have been archived or changed since.",
    undoUndelivered: "Task restored, but AIPA was closed and its task list was not refreshed.",
  };

  var LOCALES = { en: "en-US", zh: "zh-CN", "zh-TW": "zh-TW", ko: "ko-KR" };

  // Canonical pet language tag: Traditional Chinese keeps its own tag so
  // i18n lookups and date formatting use the Traditional table; every other
  // zh variant maps to the Simplified base.
  function normalizeLang(value) {
    var code = String(value || "").toLowerCase().replace(/_/g, "-");
    if (code === "zh-tw" || code === "zh-hk" || code === "zh-mo" || code.indexOf("zh-hant") === 0) return "zh-TW";
    if (code === "zh" || code.indexOf("zh-") === 0) return "zh";
    if (code === "ko" || code.indexOf("ko-") === 0) return "ko";
    return "en";
  }

  var state = {
    payload: { tasks: [], total: 0, lang: "en", theme: "sao", labels: FALLBACK_LABELS, shortcut: "" },
    booted: false,
    closing: false,
    // The text filter. It only ever changes what is painted: the payload, the
    // task store and the actions are exactly what they would be unfiltered.
    // `scrollTop` is the whole list's position when the filter opened, so
    // clearing it puts the reader back where they were.
    filter: { open: false, query: "", scrollTop: 0 },
    // The capture line above the footer. `open` only decides whether the line
    // is painted; `busy` spans one request so a held Enter cannot file the
    // same words twice before the answer repaints.
    capture: { open: false, busy: false },
  };

  var heightFrame = null;
  var unsubscribeUpdate = null;
  // The Undo line's own clock. Main owns the deadline; this timer only hides
  // the control when the window it describes has closed.
  var undoTimer = null;
  // True from the click until the answer paints. It is the page's half of the
  // "never write twice" rule; main holds the other half.
  var undoBusy = false;
  // Set when a defer click is waiting for its answer. That action rebuilds the
  // rows, so the button the user pressed is replaced; remembering which task
  // it named lets the fresh row keep the focus instead of dropping it to the
  // document and breaking keyboard flow.
  var pendingDeferFocus = "";
  // Set when a Done click is waiting for its answer. A one-off finish removes
  // the row, so that focus has nowhere to stay; a repeating finish keeps the
  // row and the repaint rebuilds the pressed control, so this remembers which
  // row should get its Done button back.
  var pendingDoneFocus = "";
  // Task ids whose Done is waiting for main's answer. The row stays on screen
  // until that answer paints, so without this a second click would send a
  // second write. On a repeating task that skips a whole occurrence, because
  // finishing leaves the status alone and only moves the day. Main refuses the
  // same double click on its side, but the page must not send the gesture at
  // all. Cleared when the answer arrives (or the call fails).
  var pendingDone = Object.create(null);

  function labels() {
    return state.payload.labels;
  }

  function normalizeTask(value) {
    if (!value || typeof value !== "object") return null;
    if (typeof value.id !== "string" || !value.id) return null;
    var status = STATUSES.indexOf(value.status) !== -1 ? value.status : "inbox";
    var materials = typeof value.materials === "number" && isFinite(value.materials)
      ? Math.max(0, Math.round(value.materials))
      : 0;
    var updatedAt = typeof value.updatedAt === "number" && isFinite(value.updatedAt)
      ? value.updatedAt
      : 0;
    return {
      id: value.id,
      title: typeof value.title === "string" && value.title ? value.title : "",
      status: status,
      department: typeof value.department === "string" ? value.department : "",
      materials: materials,
      updatedAt: updatedAt,
      // Only the main process decides whether a reason exists; the page only
      // renders a non-empty string.
      reason: typeof value.reason === "string" ? value.reason.trim() : "",
      // A due day is a stored calendar day, never an instant. A malformed value
      // is dropped rather than formatted into a date that was never stored.
      dueOn: typeof value.dueOn === "string" && parseDueDay(value.dueOn) ? value.dueOn : "",
      sessionId: typeof value.sessionId === "string" ? value.sessionId : "",
      // Locale-neutral `2/5 · current` summary; main already bounded it. An
      // older main sends nothing and the row keeps its current height.
      progress: value.progress && typeof value.progress === "object" &&
        typeof value.progress.done === "number" && isFinite(value.progress.done) &&
        typeof value.progress.total === "number" && isFinite(value.progress.total) &&
        value.progress.total > 0
        ? {
            done: Math.max(0, Math.min(value.progress.done, value.progress.total)),
            total: value.progress.total,
            current: typeof value.progress.current === "string" ? value.progress.current : "",
          }
        : null,
    };
  }

  function normalizePayload(payload) {
    var data = payload && typeof payload === "object" ? payload : {};
    var tasks = Array.isArray(data.tasks)
      ? data.tasks.map(normalizeTask).filter(function (task) { return !!task; })
      : [];
    var total = typeof data.total === "number" && isFinite(data.total)
      ? Math.max(0, Math.round(data.total))
      : tasks.length;
    // The count must never describe fewer rows than the page is holding; a
    // truncated payload from an older main would otherwise lie in the other
    // direction. The current main sends the whole desk, so this is a no-op.
    total = Math.max(total, tasks.length);
    var incoming = data.labels && typeof data.labels === "object" ? data.labels : {};
    var merged = {};
    for (var key in FALLBACK_LABELS) {
      if (Object.prototype.hasOwnProperty.call(FALLBACK_LABELS, key)) {
        merged[key] = typeof incoming[key] === "string" && incoming[key]
          ? incoming[key]
          : FALLBACK_LABELS[key];
      }
    }
    // The Undo offer is only what main says it is: an id, the name to show and
    // the instant main will stop accepting it. Anything malformed is simply no
    // offer — a line that cannot restore the right task must not appear.
    var undo = null;
    if (data.undo && typeof data.undo === "object") {
      var raw = data.undo;
      if (typeof raw.id === "string" && raw.id &&
          typeof raw.expiresAt === "number" && isFinite(raw.expiresAt)) {
        // Which change the line offers to put back. An older main sends no
        // kind; its only offer was a finish, so that is the safe default.
        var kind = raw.kind === "defer" ? "defer" : raw.kind === "repeat" ? "repeat" : "done";
        // The repeat line names the day the row moved to, so an offer without
        // a real day could only paint a half sentence. Such an offer is no
        // offer, the same rule every other malformed field follows.
        var nextDueOn = typeof raw.nextDueOn === "string" && parseDueDay(raw.nextDueOn)
          ? raw.nextDueOn
          : "";
        // A chooser defer says which line to draw: the day it wrote, or the
        // fact that it cleared one. A legacy defer carries neither and keeps
        // the old "tomorrow" line.
        var cleared = kind === "defer" && raw.cleared === true;
        if (kind !== "repeat" || nextDueOn) {
          undo = {
            id: raw.id,
            title: typeof raw.title === "string" ? raw.title : "",
            kind: kind,
            nextDueOn: nextDueOn,
            cleared: cleared,
            expiresAt: raw.expiresAt,
          };
        }
      }
    }
    return {
      tasks: tasks,
      total: total,
      lang: normalizeLang(data.lang),
      theme: data.theme === "clawd" ? "clawd" : "sao",
      labels: merged,
      shortcut: typeof data.shortcut === "string" ? data.shortcut : "",
      // An action may answer with one honest line about why it did not land.
      // It lives on this payload only, so the next refresh clears it.
      error: typeof data.error === "string" ? data.error : "",
      undo: undo,
      // The task a capture line just filed, if that is what this payload
      // answers. Absent on every other payload, so a normal paint never
      // touches the line.
      created: data.created && typeof data.created === "object" &&
        typeof data.created.id === "string" && data.created.id
        ? {
            id: data.created.id,
            title: typeof data.created.title === "string" ? data.created.title : "",
          }
        : null,
    };
  }

  function statusLabel(status) {
    return labels()[STATUS_LABEL_KEY[status]] || status;
  }

  function materialLabel(count) {
    var raw = (count === 1 && labels().materialOne) || labels().materials || "{n} materials";
    if (raw.indexOf("{n}") !== -1) return raw.replace("{n}", String(count));
    return count + " " + raw;
  }

  // ── Filter ─────────────────────────────────────────────────────────────────
  // The desk card scrolls past twenty rows on a busy day. A one-line field
  // narrows the paint to the rows whose own words contain the query; it is a
  // view, never a write, so the task state and every row action are untouched.

  /** True while the event target is somewhere the user is typing. */
  function isEditable(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
      target.isContentEditable === true;
  }

  /** The folded query; whitespace-only means "no query". */
  function activeFilter() {
    return state.filter.query.trim().toLowerCase();
  }

  /**
   * The rows the card should paint. The match is a plain case-insensitive
   * substring over exactly the words a row shows — title, department (the
   * unassigned word when there is none) and status label. No ranking, no
   * fuzzy guessing, and no matching on material counts or reasons that are
   * not what the user is reading for.
   */
  function visibleTasks() {
    var query = activeFilter();
    if (!query) return state.payload.tasks;
    return state.payload.tasks.filter(function (task) {
      var title = task.title || labels().untitled;
      var department = task.department || labels().unassigned;
      return title.toLowerCase().indexOf(query) !== -1 ||
        department.toLowerCase().indexOf(query) !== -1 ||
        statusLabel(task.status).toLowerCase().indexOf(query) !== -1;
    });
  }

  /** Keep the field's words and its clear affordance in the payload's language. */
  function syncFilterChrome() {
    var s = labels();
    filterInput.setAttribute("aria-label", s.filterPlaceholder);
    filterInput.title = s.filterPlaceholder;
    filterInput.placeholder = s.filterPlaceholder;
    filterClearBtn.setAttribute("aria-label", s.filterClear);
    filterClearBtn.title = s.filterClear;
    filterEl.classList.toggle("has-query", state.filter.query.length > 0);
  }

  function focusPanel() {
    try { panel.focus({ preventScroll: true }); } catch (err) { panel.focus(); }
  }

  function focusFilter(selectAll) {
    try { filterInput.focus({ preventScroll: true }); } catch (err) { filterInput.focus(); }
    if (selectAll) {
      // Ctrl+F means "find again": keep an existing query selected so typing
      // replaces it, the way a browser find bar behaves.
      try { filterInput.select(); } catch (err) { /* caret only */ }
      return;
    }
    try {
      var end = filterInput.value.length;
      filterInput.setSelectionRange(end, end);
    } catch (err) { /* not fatal */ }
  }

  /** Show the field under the eyebrow row and put the caret in it. */
  function openFilter(selectAll) {
    if (!state.filter.open) {
      state.filter.open = true;
      // Remember where the reader was before the list narrowed.
      state.filter.scrollTop = listEl.scrollTop;
      filterEl.hidden = false;
      syncFilterChrome();
      // One new line in the header block: the window has to follow it, and the
      // header row itself has not moved.
      reportHeight();
    }
    focusFilter(!!selectAll);
  }

  /**
   * Narrow (or restore) the paint for `value`. An empty value restores the
   * whole desk and its old scroll position; a non-empty one starts the matches
   * at the top, because the first match is what the reader is looking for.
   */
  function setFilterQuery(value, keepFocus) {
    var next = typeof value === "string" ? value : "";
    if (filterInput.value !== next) filterInput.value = next;
    state.filter.query = next;
    syncFilterChrome();
    if (next) {
      renderRows(visibleTasks(), false);
      listEl.scrollTop = 0;
    } else {
      renderRows(state.payload.tasks, false);
      listEl.scrollTop = state.filter.scrollTop;
    }
    reportHeight();
    if (keepFocus) focusFilter(false);
  }

  /** Put the field away and bring the whole desk back where it was. */
  function closeFilter() {
    state.filter.open = false;
    state.filter.query = "";
    filterInput.value = "";
    filterEl.hidden = true;
    syncFilterChrome();
    renderRows(state.payload.tasks, false);
    listEl.scrollTop = state.filter.scrollTop;
    reportHeight();
    focusPanel();
  }

  /** A (re)opened card always starts unfiltered. */
  function resetFilter() {
    state.filter.open = false;
    state.filter.query = "";
    state.filter.scrollTop = 0;
    filterInput.value = "";
    filterEl.hidden = true;
    syncFilterChrome();
  }

  // ── Capture ────────────────────────────────────────────────────────────────
  // The moment a reader sees the desk is the moment they remember what is
  // missing from it. The line files that thought without leaving the card:
  // one line above the footer, one Enter, and the new row appears in the same
  // paint. It is deliberately as quiet as the filter — a secondary gesture,
  // never a second task form.

  /** Put the capture line's words and its accessible name in the payload's language. */
  function syncCaptureChrome() {
    var s = labels();
    newTaskLabel.textContent = s.capture;
    newTaskBtn.setAttribute("aria-label", s.capture);
    newTaskBtn.title = s.capture;
    captureInput.setAttribute("aria-label", s.captureHint || s.capture);
    captureInput.title = s.captureHint || s.capture;
    captureInput.placeholder = s.capturePlaceholder || s.capture;
  }

  function focusCapture() {
    try { captureInput.focus({ preventScroll: true }); } catch (err) { captureInput.focus(); }
  }

  /** Show the line above the footer and put the caret in it. */
  function openCapture() {
    if (!state.capture.open) {
      state.capture.open = true;
      captureEl.hidden = false;
      syncCaptureChrome();
      // One new line above the footer: the window has to follow it. The
      // ResizeObserver would report it too, but asking here makes the growth
      // visible in the same frame the line appears.
      reportHeight();
    }
    focusCapture();
  }

  /**
   * Put the line away and hand focus back to the button that opened it, so a
   * keyboard reader who changed their mind is exactly where they started.
   * `restoreFocus` is false when the card itself is closing: there is no
   * footer left to return to.
   */
  function closeCapture(restoreFocus) {
    state.capture.open = false;
    captureEl.hidden = true;
    captureInput.value = "";
    reportHeight();
    if (restoreFocus) {
      try { newTaskBtn.focus({ preventScroll: true }); } catch (err) { newTaskBtn.focus(); }
    }
  }

  /** A (re)opened card always starts with the line put away. */
  function resetCapture() {
    state.capture.open = false;
    state.capture.busy = false;
    captureEl.hidden = true;
    captureInput.value = "";
  }

  /**
   * Enter on the capture line. Whitespace only is not an error — the user
   * changed their mind — so it closes the line and writes nothing. A real
   * title travels as one `create` action; the page never invents the store's
   * defaults, because main and the store own them.
   */
  function submitCapture() {
    if (state.capture.busy) return;
    var title = captureInput.value.replace(/\s+/g, " ").trim();
    if (!title) {
      closeCapture(true);
      return;
    }
    state.capture.busy = true;
    runAction({ type: "create", title: title }, function () {
      state.capture.busy = false;
    });
  }

  /** A successful capture: paint its answer, then leave the line ready for the next. */
  function applyCaptureResult(payload) {
    render(payload, false);
    // The list repainted with the new row; the line stays exactly where it is,
    // empty, with the caret in it, so the reader can file the next thing
    // without a second gesture. Nothing else on the card takes focus.
    captureInput.value = "";
    if (state.capture.open) focusCapture();
  }

  function relativeTime(at) {
    if (!at) return "";
    var seconds = Math.max(0, (Date.now() - at) / 1000);
    if (seconds < 45) return labels().justNow;
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + "m";
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + "h";
    var days = Math.floor(hours / 24);
    if (days < 7) return days + "d";
    return Math.floor(days / 7) + "w";
  }

  function todayLabel() {
    try {
      return new Intl.DateTimeFormat(LOCALES[state.payload.lang] || LOCALES.en, {
        month: "short",
        day: "numeric",
      }).format(new Date());
    } catch (err) {
      return "";
    }
  }

  // ── Due days ───────────────────────────────────────────────────────────────
  // These mirror `todayLocalDay` / `parseDueDay` / `dueInfo` in
  // src/renderer/components/tasks/taskUi.ts. Main and the renderer have no
  // shared source root, so the brief keeps its own copy, exactly as
  // `statusNote()` mirrors `taskWaitingReason()`. Keep the arithmetic in step: a
  // due date is a local calendar day, and the gap is counted in UTC so DST can
  // never turn it into the wrong day.

  /** Today as a local `YYYY-MM-DD` day. Read fresh on every paint. */
  function todayLocalDay(now) {
    var year = now.getFullYear();
    var month = String(now.getMonth() + 1).padStart(2, "0");
    var day = String(now.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  /**
   * A local day `days` away from today, in the same shape. Built from local
   * calendar fields rather than by adding hours, so a DST change can never
   * turn "tomorrow" or "next week" into the wrong calendar day.
   */
  function offsetLocalDay(days) {
    var now = new Date();
    return todayLocalDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  }

  /** Parse a stored day into calendar components; null when it is not one. */
  function parseDueDay(value) {
    if (!value) return null;
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    var date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day) {
      return null;
    }
    return { year: year, month: month, day: day };
  }

  /** Where a due day sits relative to today; `days` is negative when overdue. */
  function dueInfo(dueOn, today) {
    var target = parseDueDay(dueOn);
    var base = parseDueDay(today);
    if (!target || !base) return null;
    var targetMs = Date.UTC(target.year, target.month - 1, target.day);
    var baseMs = Date.UTC(base.year, base.month - 1, base.day);
    var days = Math.round((targetMs - baseMs) / 86400000);
    var state = days < 0 ? "overdue" : days === 0 ? "today" : days === 1 ? "tomorrow" : "future";
    return { state: state, days: days };
  }

  /** A short future day (`NOV 5` / `11月5日`), never a time. */
  function shortDueDay(dueOn) {
    var parsed = parseDueDay(dueOn);
    if (!parsed) return dueOn;
    try {
      return new Intl.DateTimeFormat(LOCALES[state.payload.lang] || LOCALES.en, {
        month: "short",
        day: "numeric",
      }).format(new Date(parsed.year, parsed.month - 1, parsed.day)).toUpperCase();
    } catch (err) {
      return dueOn;
    }
  }

  /**
   * The compact marker for one row. Every open row draws one, because the
   * marker is now the door to the due chooser; an undated row reads as the
   * quiet "no due day" affordance rather than disappearing. Overdue and today
   * are the warning states; tomorrow and later stay muted so a card with
   * ordinary future work does not cry wolf.
   *
   * "Tomorrow" here is the same local calendar comparison that chooses the
   * word below — there is no second notion of the day anywhere on this page.
   */
  function dueMarker(task) {
    if (!task.dueOn) {
      return { text: labels().dueClear || FALLBACK_LABELS.dueClear, warn: false, none: true };
    }
    var info = dueInfo(task.dueOn, todayLocalDay(new Date()));
    if (!info) {
      // A stored value the page cannot read is drawn as the quiet absence
      // instead of a date that was never really there.
      return { text: labels().dueClear || FALLBACK_LABELS.dueClear, warn: false, none: true };
    }
    if (info.state === "overdue") {
      var late = labels().dueLate || FALLBACK_LABELS.dueLate;
      return { text: late.replace("{n}", String(-info.days)), warn: true, none: false };
    }
    if (info.state === "today") {
      return { text: labels().dueToday || FALLBACK_LABELS.dueToday, warn: true, none: false };
    }
    if (info.state === "tomorrow") {
      return { text: labels().dueTomorrow || FALLBACK_LABELS.dueTomorrow, warn: false, none: false };
    }
    return { text: shortDueDay(task.dueOn), warn: false, none: false };
  }

  /**
   * The marker's word for one stored day, for a line that quotes a day. Going
   * through dueMarker keeps the rule in one place: the quiet line and the row
   * under it must never name the same day two different ways.
   */
  function dayWord(dueOn) {
    var marker = dueMarker({ dueOn: dueOn });
    return marker ? marker.text : dueOn;
  }

  function visibleRows() {
    return Array.prototype.slice.call(listEl.querySelectorAll(".row"));
  }

  // ── Due chooser ─────────────────────────────────────────────────────────────
  // One popover for the whole card, opened from any row's due marker. It lives
  // outside `.panel` because the panel clips its overflow and filters its own
  // shadow; a child there would be cropped, and `position: fixed` inside it
  // would resolve against the panel rather than the window. Main is the only
  // writer: an answer closes the chooser and sends one `defer` with the day.
  var dueMenu = { open: false, taskId: "", anchor: null, choices: [], options: [], index: 0 };
  // True for the click that dismissed the chooser: that press must not also be
  // read by whatever it landed on.
  var swallowNextClick = false;

  /** The four answers, in the order they are always drawn. */
  function dueChoices() {
    return [
      { label: labels().dueMenuToday || FALLBACK_LABELS.dueMenuToday, dueOn: offsetLocalDay(0) },
      { label: labels().dueMenuTomorrow || FALLBACK_LABELS.dueMenuTomorrow, dueOn: offsetLocalDay(1) },
      { label: labels().dueNextWeek || FALLBACK_LABELS.dueNextWeek, dueOn: offsetLocalDay(7) },
      {
        label: labels().dueClear || FALLBACK_LABELS.dueClear,
        dueOn: null,
        hint: labels().dueClearHint || FALLBACK_LABELS.dueClearHint,
      },
    ];
  }

  /**
   * Move the visible "active" mark to `dueMenu.index` and give that answer the
   * keyboard. Focus is what makes Enter/Space choose without a second global
   * chord, and the class keeps the mark visible when the menu was opened with
   * a pointer rather than the keyboard.
   */
  function syncDueIndex() {
    for (var i = 0; i < dueMenu.options.length; i++) {
      dueMenu.options[i].classList.toggle("is-active", i === dueMenu.index);
    }
    var active = dueMenu.options[dueMenu.index];
    if (!active) return;
    try { active.focus({ preventScroll: true }); } catch (err) { active.focus(); }
  }

  /**
   * Fill the popover for one task. The answer the row already carries is marked
   * — including "No due day" on an undated row — and the active mark starts
   * there so Enter repeats a known answer rather than guessing.
   */
  function buildDueOptions(task) {
    dueMenuEl.textContent = "";
    dueMenuEl.dataset.theme = state.payload.theme;
    dueMenu.choices = dueChoices();
    dueMenu.options = [];
    var current = task.dueOn || null;
    var currentIndex = 0;
    for (var i = 0; i < dueMenu.choices.length; i++) {
      var choice = dueMenu.choices[i];
      var option = document.createElement("button");
      option.type = "button";
      option.className = "due-option";
      option.setAttribute("role", "menuitemradio");
      option.setAttribute("tabindex", "-1");
      var isCurrent = choice.dueOn === current;
      option.setAttribute("aria-checked", isCurrent ? "true" : "false");
      option.classList.toggle("is-current", isCurrent);
      if (choice.hint) option.title = choice.hint;
      var tick = document.createElement("span");
      tick.className = "due-tick";
      tick.setAttribute("aria-hidden", "true");
      tick.textContent = "✓";
      var text = document.createElement("span");
      text.className = "due-option-text";
      text.textContent = choice.label;
      option.appendChild(tick);
      option.appendChild(text);
      // A pointerdown on an answer must not pull focus out of the popover
      // before its click has decided the day.
      option.addEventListener("pointerdown", function (event) { event.preventDefault(); });
      (function (index) {
        option.addEventListener("click", function (event) {
          event.stopPropagation();
          chooseDue(index);
        });
      })(i);
      dueMenuEl.appendChild(option);
      dueMenu.options.push(option);
      if (isCurrent) currentIndex = i;
    }
    dueMenu.index = currentIndex;
  }

  /**
   * Place the popover beside the pressed marker, inside the card. A marker in
   * the top row opens downward; one near the bottom flips above it. Both edges
   * are then clamped to the card, so a long answer never pushes past its right
   * side or off the window. Everything is measured, so a skin with different
   * line boxes clamps correctly too.
   */
  function positionDueMenu() {
    if (!dueMenu.open || !dueMenu.anchor || dueMenuEl.hidden) return;
    var anchorRect = dueMenu.anchor.getBoundingClientRect();
    var card = panel.getBoundingClientRect();
    var menu = dueMenuEl.getBoundingClientRect();
    var gap = 4;
    var inset = 4;
    var below = anchorRect.bottom + gap;
    var above = anchorRect.top - gap - menu.height;
    var top = below;
    if (below + menu.height > card.bottom - inset && above >= card.top + inset) top = above;
    top = Math.max(card.top + inset, Math.min(top, card.bottom - inset - menu.height));
    // Right-aligned to the marker, then pulled back inside the card's edge.
    var left = anchorRect.right - menu.width;
    left = Math.max(card.left + inset, Math.min(left, card.right - inset - menu.width));
    dueMenuEl.style.left = Math.round(left) + "px";
    dueMenuEl.style.top = Math.round(top) + "px";
  }

  function openDueMenu(task, marker) {
    if (dueMenu.open) closeDueMenu(false);
    dueMenu.open = true;
    dueMenu.taskId = task.id;
    dueMenu.anchor = marker;
    buildDueOptions(task);
    dueMenuEl.hidden = false;
    marker.setAttribute("aria-expanded", "true");
    positionDueMenu();
    syncDueIndex();
  }

  /**
   * Open the chooser for this row, or put away the one already open on the same
   * marker. Pressing a marker never changes the task by itself.
   */
  function toggleDueMenu(task, marker) {
    if (dueMenu.open && dueMenu.taskId === task.id && dueMenu.anchor === marker) {
      closeDueMenu(true);
      return;
    }
    openDueMenu(task, marker);
  }

  /**
   * Put the popover away. `restoreFocus` is for Escape, which returns the
   * reader to the marker they came from; every other close (another row, a
   * click-away, a repaint) leaves focus where the user put it.
   */
  function closeDueMenu(restoreFocus) {
    if (!dueMenu.open) return;
    var anchor = dueMenu.anchor;
    // Hiding the popover removes the focused answer from the layout. If the
    // keyboard was in the chooser — Escape, a chosen answer, a click-away or a
    // repaint — hand focus back to the marker so it never falls to the page.
    var hadFocus = dueMenuEl.contains(sh.activeElement);
    dueMenu.open = false;
    dueMenu.anchor = null;
    dueMenu.taskId = "";
    dueMenu.choices = [];
    dueMenu.options = [];
    dueMenu.index = 0;
    dueMenuEl.hidden = true;
    dueMenuEl.textContent = "";
    if (!anchor) return;
    anchor.setAttribute("aria-expanded", "false");
    if (!restoreFocus && !hadFocus) return;
    try { anchor.focus({ preventScroll: true }); } catch (err) { anchor.focus(); }
  }

  /** Send the answer the user picked, then repaint from main's response. */
  function chooseDue(index) {
    var choice = dueMenu.choices[index];
    var id = dueMenu.taskId;
    closeDueMenu(false);
    if (!choice || !id) return;
    deferTask(id, choice.dueOn);
  }

  // ── Range indicator ────────────────────────────────────────────────────────
  // The count badge says how many tasks are on the desk; this line says which
  // of them the 1–4 chords name, and whether there are more rows below the
  // fold. It is hidden at four or fewer tasks because nothing there needs
  // qualifying.
  //
  // While a filter holds a query the cards' rows are a subset, so the line
  // switches to that subset and is always shown: the count badge still names
  // the whole desk, and this line must not describe rows that are not painted.
  // A query that matches nothing says `0–0 of 0` rather than disappearing, so
  // the empty line below it is never unexplained.

  function rangeFact() {
    var raw = labels().range || FALLBACK_LABELS.range;
    if (activeFilter()) {
      var matched = visibleTasks().length;
      return raw
        .replace("{start}", matched ? "1" : "0")
        .replace("{end}", String(Math.min(KEYED_ROWS, matched)))
        .replace("{total}", String(matched));
    }
    var total = state.payload.total;
    if (total <= KEYED_ROWS) return "";
    return raw
      .replace("{start}", "1")
      .replace("{end}", String(KEYED_ROWS))
      .replace("{total}", String(total));
  }

  /**
   * True when an actual row sits outside the box showing it. The raw
   * scrollHeight can exceed the client box by the list's own trailing padding;
   * that is not a hidden row, so the indicator must not claim there is one.
   */
  function listScrolls() {
    if (listEl.hidden || listEl.scrollHeight - listEl.clientHeight <= 1) return false;
    var wraps = listEl.querySelectorAll(".row-wrap");
    if (!wraps.length) return false;
    var last = wraps[wraps.length - 1];
    return last.offsetTop + last.offsetHeight > listEl.clientHeight + 1;
  }

  function rangeLine() {
    var fact = rangeFact();
    if (!fact) return "";
    return listScrolls()
      ? fact + " · " + (labels().scroll || FALLBACK_LABELS.scroll)
      : fact;
  }

  /**
   * Write the fact into the head and into the dialog's accessible name. The
   * aria-label repeats it because a screen reader landing on the card should
   * hear the same qualification the visible count carries, not just "Task
   * brief". Called after every render and after every relayout: whether the
   * list scrolls depends on the window height main just applied.
   */
  function updateRangeFact() {
    var fact = rangeFact();
    var line = fact ? rangeLine() : "";
    rangeEl.textContent = line;
    rangeEl.hidden = !fact;
    var eyebrow = labels().eyebrow;
    panel.setAttribute("aria-label", fact ? eyebrow + ", " + line : eyebrow);
  }

  /** Keep the scrollbar's thumb visible for a moment after real scrolling. */
  var scrollTimer = null;
  function markScrolling() {
    listEl.classList.add("scrolling");
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(function () {
      scrollTimer = null;
      listEl.classList.remove("scrolling");
    }, 650);
  }

  function buildStartButton(task) {
    var start = document.createElement("button");
    start.type = "button";
    start.className = "start";
    // The visible mark is an icon, so the accessible name and tooltip carry the
    // action's words. They come from the pet's table like every other string.
    start.setAttribute("aria-label", labels().start);
    start.title = labels().startHint || labels().start;
    start.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
    start.addEventListener("click", function (event) {
      // The button is a sibling of the row, but the guard stays anyway: a click
      // here must never also be read as "open this task".
      event.stopPropagation();
      startTask(task.id);
    });
    return start;
  }

  function buildDoneButton(task) {
    var done = document.createElement("button");
    done.type = "button";
    done.className = "done";
    done.setAttribute("aria-label", labels().done);
    done.title = labels().doneHint || labels().done;
    done.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
    done.addEventListener("click", function (event) {
      // Same sibling rule as Start: never let this click fall through to open.
      event.stopPropagation();
      doneTask(task.id);
    });
    return done;
  }

  function buildRow(task, index) {
    var row = document.createElement("button");
    row.type = "button";
    row.className = "row";
    row.dataset.id = task.id;
    row.dataset.status = task.status;
    // One line only: the full title stays reachable as a tooltip and in the
    // accessible name even when the row ellipsizes it. A waiting task's reason
    // is part of both, because it is why the row is at the top of the card.
    var rowTitle = task.title || labels().untitled;
    row.title = task.reason ? rowTitle + " — " + task.reason : rowTitle;

    // Only the first four rows have a number chord. The rest keep the same
    // leading slot (so titles stay aligned) but draw no badge, because a badge
    // there would name a key that does nothing.
    var keyed = index < KEYED_ROWS;
    var key = document.createElement("span");
    key.className = keyed ? "key" : "key blank";
    key.setAttribute("aria-hidden", "true");
    key.textContent = keyed ? String(index + 1) : "";

    var body = document.createElement("span");
    body.className = "body";

    var statusline = document.createElement("span");
    statusline.className = "statusline";
    var dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");
    var status = document.createElement("span");
    status.textContent = statusLabel(task.status);
    statusline.appendChild(dot);
    statusline.appendChild(status);

    var title = document.createElement("span");
    title.className = "title";
    title.textContent = task.title || labels().untitled;

    var meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = task.department || labels().unassigned;
    var sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "·";
    meta.appendChild(sep);
    meta.appendChild(document.createTextNode(materialLabel(task.materials)));

    // The due marker rides the existing meta line, so it adds no row line and
    // no height. It leads the line on purpose: a long department or material
    // count may ellipsize, but the day the work is owed must stay legible.
    // Every open row carries one, undated rows included, because the marker is
    // the door to the due chooser. It stays a bare word — same text, colour and
    // size as any other marker — so the card still reads as a brief at a
    // glance; only the pointer cursor and a hover/focus underline say it is
    // pressable. It sits inside the row, so its click must stop before the row
    // opens the task, exactly like Start and Done do from their sibling slot.
    var marker = dueMarker(task);
    var due = document.createElement("button");
    due.type = "button";
    due.className = "due defer" +
      (marker.warn ? " due-warn" : "") +
      (marker.none ? " due-none" : "");
    due.textContent = marker.text;
    // The visible mark is a word, so the accessible name and tooltip carry the
    // action's words, like Start and Done do.
    due.setAttribute("aria-label", labels().dueMenuLabel || FALLBACK_LABELS.dueMenuLabel);
    due.title = labels().dueMenuLabel || FALLBACK_LABELS.dueMenuLabel;
    due.setAttribute("aria-haspopup", "menu");
    due.setAttribute("aria-expanded", "false");
    due.addEventListener("click", function (event) {
      event.stopPropagation();
      toggleDueMenu(task, due);
    });
    meta.insertBefore(due, meta.firstChild);
    var dueSep = document.createElement("span");
    dueSep.className = "sep";
    dueSep.textContent = "·";
    meta.insertBefore(dueSep, due.nextSibling);

    body.appendChild(statusline);
    body.appendChild(title);
    body.appendChild(meta);

    // One dim line under the meta: the row's status already says NEEDS YOU, so
    // the reason needs no label of its own. No reason means no element at all,
    // so an ordinary row keeps exactly today's height.
    if (task.reason) {
      var reason = document.createElement("span");
      reason.className = "reason";
      reason.textContent = task.reason;
      body.appendChild(reason);
    }

    // The latest turn's plan, one dim line. It is progress, not status: the
    // row's status line above is unchanged. Locale-neutral on purpose.
    if (task.progress) {
      var progress = document.createElement("span");
      progress.className = "progress";
      progress.textContent = task.progress.done + "/" + task.progress.total +
        (task.progress.current ? " · " + task.progress.current : "");
      progress.title = progress.textContent;
      body.appendChild(progress);
    }

    var age = document.createElement("span");
    age.className = "age";
    age.textContent = relativeTime(task.updatedAt);

    row.appendChild(key);
    row.appendChild(body);
    row.appendChild(age);

    row.setAttribute(
      "aria-label",
      [statusLabel(task.status), task.title || labels().untitled, meta.textContent]
        .concat(task.reason ? [task.reason] : [])
        .join(", ")
    );
    row.addEventListener("click", function () { openTask(task.id); });

    // Start and Done sit beside the row rather than inside it: nesting a real
    // <button> in the row's <button> is invalid markup. The due marker above is
    // the one exception — it has to ride the meta line to keep the row's height
    // — so it is a nested button whose click is stopped before the row sees it.
    // The wrapper is what anchors the trailing affordances at the row's edge.
    var wrap = document.createElement("div");
    wrap.className = "row-wrap";
    wrap.dataset.id = task.id;
    wrap.appendChild(row);
    // Done is left of Start, so it is appended first: tab order then runs
    // left-to-right across the pair.
    wrap.appendChild(buildDoneButton(task));
    wrap.appendChild(buildStartButton(task));
    return wrap;
  }

  /**
   * Paint every row. `resetScroll` is true only for the first paint of a card.
   *
   * A repaint while the card stays up — the answer to a row action, a refresh
   * arriving from main — must leave the user where they were reading: emptying
   * the list clamps its offset to zero, so the old offset is carried across the
   * rebuild instead of being deliberately reset. Only a (re)opened card starts
   * at the top, because the range line names rows 1–4 and those must be the
   * ones in sight when the desk first appears.
   */
  /**
   * Describe the list control that currently owns focus, if any. The rows are
   * rebuilt on every payload, which removes the focused button from the DOM;
   * remembering which row and which affordance held focus lets the rebuild put
   * it back instead of dropping the keyboard onto the document, where the
   * panel's own chords would stop hearing it.
   */
  function focusedRowControl() {
    var active = sh.activeElement;
    if (!active || !listEl.contains(active)) return null;
    var wrap = active.closest ? active.closest(".row-wrap") : null;
    if (!wrap || !wrap.dataset.id) return null;
    if (active.classList.contains("done")) return { id: wrap.dataset.id, part: ".done" };
    if (active.classList.contains("start")) return { id: wrap.dataset.id, part: ".start" };
    if (active.classList.contains("defer")) return { id: wrap.dataset.id, part: ".defer" };
    if (active.classList.contains("row")) return { id: wrap.dataset.id, part: ".row" };
    return null;
  }

  /** Put focus back on the freshly rebuilt twin of the control that had it. */
  function restoreRowControl(identity) {
    if (!identity) return;
    var wraps = listEl.querySelectorAll(".row-wrap");
    for (var i = 0; i < wraps.length; i++) {
      if (wraps[i].dataset.id !== identity.id) continue;
      var target = wraps[i].querySelector(identity.part);
      if (!target) return;
      try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); }
      try { target.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* older engines */ }
      return;
    }
  }

  function renderRows(tasks, resetScroll) {
    var previousTop = listEl.scrollTop;
    var focused = focusedRowControl();
    listEl.textContent = "";
    for (var i = 0; i < tasks.length; i++) listEl.appendChild(buildRow(tasks[i], i));
    var hasRows = tasks.length > 0;
    listEl.hidden = !hasRows;
    emptyEl.hidden = hasRows;
    // An ordinary empty desk and a filter that matched nothing say different
    // things: one is the day's fact, the other is about the query, and the
    // field above stays open in the second case.
    emptyEl.textContent = hasRows
      ? ""
      : (activeFilter() ? labels().filterEmpty : labels().empty);
    // A shorter desk clamps the restored offset on its own, which is exactly
    // what should happen when rows have left the card. Restore the offset
    // before putting focus back, so focus can scroll the row into view when
    // the list moved under it.
    listEl.scrollTop = resetScroll ? 0 : previousTop;
    restoreRowControl(focused);
    updateRangeFact();
  }

  function clearUndoTimer() {
    if (!undoTimer) return;
    clearTimeout(undoTimer);
    undoTimer = null;
  }

  function hideUndo() {
    clearUndoTimer();
    // Hiding the strip removes the focused Undo button from the layout; hand
    // focus back to the dialog so the keyboard stays in the card.
    var hadFocus = sh.activeElement === undoBtn;
    undoEl.hidden = true;
    undoTextEl.textContent = "";
    undoBtn.textContent = labels().undo;
    undoBtn.disabled = false;
    if (hadFocus && !state.closing) focusPanel();
  }

  /**
   * Draw the one post-action offer (a finish or a due-day move), or clear it.
   *
   * The line is a single in-flow row, so it grows the card by exactly its own
   * height and can never cover the footer. The title takes the remaining width
   * and ellipsizes; the Undo button keeps its intrinsic size, so the control
   * stays reachable on a narrow or long-named task. Reduced motion applies in
   * CSS: the only animation this element has is an opacity fade.
   */
  function applyUndo() {
    clearUndoTimer();
    var offer = state.payload.undo;
    if (!offer) {
      hideUndo();
      undoBusy = false;
      return;
    }
    var remaining = offer.expiresAt - Date.now();
    if (!(remaining > 0)) {
      hideUndo();
      undoBusy = false;
      return;
    }

    // One line, three verbs: a finish offers the old status back, a due-day
    // move and a repeating finish both offer the old day. A chooser move names
    // the day it wrote — or says the day was cleared — and a repeat names the
    // day it rolled to, all in the marker's own words. A defer without either
    // field is the legacy one-word press and keeps its old line. All use the
    // same Undo control and the same clock.
    var line;
    if (offer.kind === "defer") {
      if (offer.cleared) {
        line = labels().dueClearedLine || FALLBACK_LABELS.dueClearedLine;
      } else if (offer.nextDueOn) {
        line = (labels().dueLine || FALLBACK_LABELS.dueLine)
          .replace("{day}", dayWord(offer.nextDueOn));
      } else {
        line = labels().deferLine || FALLBACK_LABELS.deferLine;
      }
    } else if (offer.kind === "repeat") {
      line = (labels().repeatLine || FALLBACK_LABELS.repeatLine)
        .replace("{when}", dayWord(offer.nextDueOn));
    } else {
      line = labels().undoLine || FALLBACK_LABELS.undoLine;
    }
    var name = offer.title || labels().untitled;
    undoTextEl.textContent = line.indexOf("{name}") !== -1
      ? line.replace("{name}", name)
      : line + " · " + name;
    undoBtn.textContent = labels().undo;
    undoBtn.setAttribute("aria-label", labels().undo);
    undoBtn.title = labels().undo;
    undoBtn.disabled = !!undoBusy;
    undoEl.hidden = false;

    undoTimer = setTimeout(function () {
      undoTimer = null;
      // Quiet expiry: no message, no animation, the line is simply gone. A
      // newer payload has already replaced this one if it arrived in between.
      if (state.payload.undo && state.payload.undo.id === offer.id) {
        state.payload.undo = null;
      }
      hideUndo();
    }, remaining);
  }

  function applyChrome() {
    var s = labels();
    panel.dataset.theme = state.payload.theme;
    eyebrowEl.textContent = s.eyebrow;
    countEl.textContent = String(state.payload.total);
    countEl.dataset.zero = state.payload.total > 0 ? "false" : "true";
    countEl.title = String(state.payload.total);
    dateEl.textContent = todayLabel();
    dueMenuEl.setAttribute("aria-label", s.dueMenuLabel || FALLBACK_LABELS.dueMenuLabel);
    openTasksLabel.textContent = s.openTasks;
    syncCaptureChrome();
    // The card's aria-label is written by updateRangeFact(), which knows the
    // range as well as the eyebrow.

    // One honest line about a row action that did not land. The card has no
    // toast; this note sits where the footer begins and clears on the next
    // payload, so a refusal can never masquerade as success.
    if (state.payload.error) {
      errorEl.textContent = state.payload.error;
      errorEl.hidden = false;
    } else {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }

    var shortcut = state.payload.shortcut || hostShortcut;
    if (shortcut) {
      shortcutEl.textContent = shortcut;
      hintLabel.textContent = s.shortcutHint;
      hintEl.hidden = false;
    } else {
      // Naming a chord that was not actually claimed would be a lie.
      hintEl.hidden = true;
    }
  }

  function reportHeight() {
    // A close tears the window down; a measurement queued in the same frame
    // would only reach an IPC sender that is already gone.
    if (state.closing) return;
    if (heightFrame) return;
    heightFrame = requestAnimationFrame(function () {
      heightFrame = null;
      // The list may be scrolled: its client box is then shorter than its
      // content, so the panel alone under-reports. Add back what the scroll
      // hides to report what the whole desk wants; main clamps that to its cap
      // and work area, and the list scrolls the difference.
      updateRangeFact();
      if (typeof hostOptions.reportHeight !== "function") return;
      var rect = panel.getBoundingClientRect();
      var hiddenByScroll = listEl.hidden
        ? 0
        : Math.max(0, listEl.scrollHeight - listEl.clientHeight);
      // The panel fills the slot exactly; the hidden part is what the list
      // wants beyond it. The menu adds the slot's top/bottom padding.
      var height = Math.ceil(rect.height + hiddenByScroll);
      hostOptions.reportHeight(height);
    });
  }

  function render(payload, first) {
    // Every row is about to be rebuilt, so the popover's anchor will not
    // survive. A payload arriving while it is open — a refresh from main, the
    // answer to another action — puts it away quietly.
    closeDueMenu(false);
    state.payload = normalizePayload(payload);
    document.documentElement.lang = state.payload.lang;

    // The window is destroyed on close, so a fresh card is always a fresh page;
    // resetting here keeps that promise even for a page that survives a reload
    // or a standalone preview.
    if (first) {
      resetFilter();
      resetCapture();
    }
    applyChrome();
    renderRows(visibleTasks(), first);
    applyUndo();

    // A repaint can remove the control that had focus (a row filtered or
    // finished elsewhere, the chooser's anchor). Keep the keyboard in the card
    // rather than letting it fall to the document, where its chords are gone.
    if (!first && !state.closing && !sh.activeElement) focusPanel();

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

  // ── Actions ────────────────────────────────────────────────────────────────

  function closePanel() {
    if (state.closing) return;
    state.closing = true;
    if (heightFrame) {
      cancelAnimationFrame(heightFrame);
      heightFrame = null;
    }
    // Hosted: the menu owns the slot. Closing the card means returning to the
    // icon column, not sending the window away.
    if (typeof hostOptions.close === "function") hostOptions.close();
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (err) {
      return false;
    }
  }

  /**
   * Collapse one finished row before the fresh payload is painted. The row is
   * already gone from that payload, so repainting first would snap the card
   * shorter; letting the wrapper reach zero height lets the window follow it
   * down and keeps the rows below from jumping. A short fallback timer covers
   * a transition that never fires because the window was hidden mid-animation.
   */
  function animateRowOut(wrap, done) {
    if (!wrap || prefersReducedMotion()) { done(); return; }
    var height = wrap.getBoundingClientRect().height;
    if (!height) { done(); return; }

    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      wrap.removeEventListener("transitionend", onEnd);
      done();
    }
    function onEnd(event) {
      if (event.target === wrap && event.propertyName === "height") finish();
    }

    wrap.style.height = height + "px";
    wrap.style.overflow = "hidden";
    // Force the starting height to settle before the transition class turns
    // on, or the browser batches both styles and paints no animation at all.
    void wrap.offsetHeight;
    wrap.classList.add("leaving");
    void wrap.offsetHeight;
    wrap.style.height = "0px";
    wrap.addEventListener("transitionend", onEnd);
    setTimeout(finish, 260);
  }

  /**
   * An action that finished a task names the row it removed. Keep that row on
   * screen for one short collapse, then paint the payload the main process
   * already rebuilt. Every other action repaints immediately.
   */
  function applyActionResult(payload) {
    // A capture keeps its line open, so it takes the plain repaint rather than
    // the finished-row collapse below: there is no row leaving the desk, only
    // one arriving.
    if (payload && payload.created) {
      applyCaptureResult(payload);
      return;
    }
    var finished = payload && typeof payload.finished === "string" ? payload.finished : "";
    var wrap = null;
    if (finished) {
      var wraps = listEl.querySelectorAll(".row-wrap");
      for (var i = 0; i < wraps.length; i++) {
        if (wraps[i].dataset.id === finished) { wrap = wraps[i]; break; }
      }
    }
    if (wrap) {
      animateRowOut(wrap, function () {
        render(payload, false);
        restoreDeferFocus();
        restoreDoneFocus();
      });
    } else {
      render(payload, false);
      restoreDeferFocus();
      restoreDoneFocus();
    }
  }

  /**
   * Put focus back on the task that was just moved. The repaint rebuilds every
   * row, so the pressed marker is gone even though its row (possibly at a new
   * position) is still here. The fresh row still carries a marker button — the
   * chooser's door — so focus returns to it and keyboard flow stays anchored on
   * the same task.
   *
   * `preventScroll` keeps the document still while focusing, but the row has
   * re-sorted under its new day: `scrollIntoView({ block: "nearest" })` brings
   * it inside the list's own box without moving anything outside the card.
   */
  function restoreDeferFocus() {
    if (!pendingDeferFocus) return;
    var id = pendingDeferFocus;
    pendingDeferFocus = "";
    var wraps = listEl.querySelectorAll(".row-wrap");
    for (var i = 0; i < wraps.length; i++) {
      if (wraps[i].dataset.id !== id) continue;
      var target = wraps[i].querySelector(".defer") || wraps[i].querySelector(".row");
      if (!target) return;
      try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); }
      try {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch (err) { /* older engines: the offset is already preserved */ }
      return;
    }
  }

  /**
   * Put focus back on the Done button of a task that stayed on the card. Only
   * a repeating finish does: a one-off finish removed its row, so nothing is
   * found and focus stays wherever the disappearing control left it.
   */
  function restoreDoneFocus() {
    if (!pendingDoneFocus) return;
    var id = pendingDoneFocus;
    pendingDoneFocus = "";
    var wraps = listEl.querySelectorAll(".row-wrap");
    for (var i = 0; i < wraps.length; i++) {
      if (wraps[i].dataset.id !== id) continue;
      var btn = wraps[i].querySelector(".done");
      if (!btn) break;
      try { btn.focus({ preventScroll: true }); } catch (err) { btn.focus(); }
      return;
    }
    // A one-off finish removed its row, so the pressed control is gone. Keep
    // the keyboard inside the dialog rather than letting focus fall to the
    // document, where the card's own chords would no longer hear it.
    if (!sh.activeElement && !state.closing) focusPanel();
  }

  function runAction(action, onSettled) {
    function settled() {
      if (typeof onSettled === "function") onSettled();
    }
    if (!api || !api.action) {
      pendingDeferFocus = "";
      pendingDoneFocus = "";
      settled();
      return;
    }
    var answer;
    try {
      answer = api.action(action);
    } catch (err) {
      // A synchronous failure is still the end of this gesture; leave no row
      // marked as in flight.
      pendingDeferFocus = "";
      pendingDoneFocus = "";
      settled();
      return;
    }
    Promise.resolve(answer)
      .then(function (payload) {
        if (payload) applyActionResult(payload);
      })
      .catch(function () {
        // "open" destroys the window before replying; a rejected promise here
        // is the expected end of this renderer, not an error to surface.
        pendingDeferFocus = "";
        pendingDoneFocus = "";
      })
      .then(settled);
  }

  function openTask(id) {
    if (!id) return;
    runAction({ type: "open", id: id });
  }

  function startTask(id) {
    if (!id) return;
    runAction({ type: "start", id: id });
  }

  function doneTask(id) {
    // The trailing half of a double click lands while the first answer is
    // still in flight; the row has not repainted, so the same button is under
    // the cursor. Ignoring it here is what keeps one press one write.
    if (!id || pendingDone[id]) return;
    pendingDone[id] = true;
    pendingDoneFocus = id;
    runAction({ type: "done", id: id }, function () {
      delete pendingDone[id];
    });
  }

  function deferTask(id, dueOn) {
    if (!id) return;
    pendingDeferFocus = id;
    var action = { type: "defer", id: id };
    // A chooser answer always carries its day (a string, or null to clear).
    // Omitting the field is the legacy shape and means tomorrow in main.
    if (dueOn !== undefined) action.dueOn = dueOn;
    runAction(action);
  }

  function undoTask() {
    // The offer is the only thing Undo is allowed to restore, and it may be
    // consumed once. Disable before the invoke leaves so a double click — or
    // Enter followed by a click — cannot queue a second write; main enforces
    // the same rule on its side of the boundary.
    var offer = state.payload.undo;
    if (!offer || undoBusy) return;
    // Disabling a focused button makes the browser drop focus to the document,
    // so remember that the keyboard was on Undo before the busy guard is set.
    var hadFocus = undoEl.contains(sh.activeElement);
    undoBusy = true;
    undoBtn.disabled = true;
    clearUndoTimer();
    // Whatever the answer — a payload with no offer, an error that keeps the
    // offer, or a rejected IPC call — the gesture is over. Release the busy
    // guard and let applyUndo re-evaluate the control and re-arm its clock, so
    // a rejected Undo cannot wedge the button for the rest of the card's life.
    runAction({ type: "undo", id: offer.id }, function () {
      undoBusy = false;
      applyUndo();
      if (!hadFocus || sh.activeElement || state.closing) return;
      if (!undoEl.hidden && !undoBtn.disabled) {
        try { undoBtn.focus({ preventScroll: true }); } catch (err) { undoBtn.focus(); }
        return;
      }
      focusPanel();
    });
  }

  function openTasks() {
    runAction({ type: "open-tasks" });
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────

  // "New task" opens the dedicated dispatch form. The in-card capture line is
  // still the "+" shortcut's meaning; the button is a task hand-over, not a
  // one-line note, so it gets the form instead.
  newTaskBtn.addEventListener("click", function () {
    if (api && typeof api.openDispatch === "function") {
      api.openDispatch();
      return;
    }
    openCapture();
  });
  openTasksBtn.addEventListener("click", openTasks);

  captureInput.addEventListener("keydown", function (event) {
    // IME: Enter is choosing a candidate while the composition is open, and
    // Escape cancels it. Submitting mid-word would file the unfinished text.
    // This guard must live on the field itself — the document handler cannot
    // see keys the field has already consumed.
    if (event.isComposing || event.keyCode === 229) return;
    // A held Enter means one file, not a burst: without this the auto-repeat
    // would land after the field was cleared and close the line instead.
    if (event.repeat) return;
    if (event.key === "Enter") {
      event.preventDefault();
      // Enter belongs to this line and nowhere else; stopping here keeps the
      // document handler from also reading it as a gesture.
      event.stopPropagation();
      submitCapture();
      return;
    }
    if (event.key === "Escape") {
      // The capture line is a layer of its own: Escape here puts only the line
      // away and never falls through to the card's own Escape cascade.
      event.preventDefault();
      event.stopPropagation();
      closeCapture(true);
    }
  });
  // A real button: Tab reaches it and Enter/Space activate it through the
  // browser's native click, so no new global chord is introduced.
  undoBtn.addEventListener("click", undoTask);

  // Typing only narrows the paint. `setFilterQuery` owns the rows so the field,
  // the clear button and Escape all take one path.
  filterInput.addEventListener("input", function () {
    setFilterQuery(filterInput.value, false);
  });

  // Keep the caret in the field when the × is clicked; the button itself never
  // needs focus, and yanking focus to a control that then disappears is worse.
  filterClearBtn.addEventListener("mousedown", function (event) { event.preventDefault(); });
  filterClearBtn.addEventListener("click", function () {
    setFilterQuery("", true);
  });

  // The wheel is native on the list; this reveals the auto-hidden thumb while
  // the user is moving it, and puts the chooser away: its anchor row is moving
  // under it, and a popover left pointing at a row that scrolled elsewhere
  // would be lying about which task it edits.
  listEl.addEventListener("scroll", function () {
    markScrolling();
    if (dueMenu.open) closeDueMenu(false);
  });

  // Main sets the window height after each measurement. Whether the list
  // scrolls depends on that height, so the range line's "scroll" word is
  // refreshed here, not only at render time.
  window.addEventListener("resize", function () {
    updateRangeFact();
    if (dueMenu.open) positionDueMenu();
    reportHeight();
  });

  sh.addEventListener("keydown", function (event) {
    // IME composition owns Escape and the number row until the candidate
    // window closes; reacting mid-word would close the card or open a row.
    if (event.isComposing || event.keyCode === 229) return;
    // Holding a chord must mean one action. Auto-repeat would fire it against
    // whatever row now sits at that index after the list repainted — holding
    // Alt+1 would finish task after task instead of one keypress.
    if (event.repeat) return;

    // The chooser owns the keyboard while it is open. Its arrows walk the four
    // answers, Home/End jump to the ends, Enter/Space choose, and Escape peels
    // only the chooser and hands focus back to the marker. Every other key —
    // bare and Alt/Shift digits, "/", "+", the list's arrows — is swallowed
    // here, so a chord typed at the popover can never act on a row behind it.
    // Tab is the one exception: it leaves the popover and moves focus on.
    if (dueMenu.open) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDueMenu(true);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" ||
          event.key === "Home" || event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        var last = dueMenu.options.length - 1;
        if (event.key === "Home") dueMenu.index = 0;
        else if (event.key === "End") dueMenu.index = last;
        else if (event.key === "ArrowDown") dueMenu.index = (dueMenu.index + 1) % (last + 1);
        else dueMenu.index = (dueMenu.index - 1 + last + 1) % (last + 1);
        syncDueIndex();
        return;
      }
      if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        event.stopPropagation();
        chooseDue(dueMenu.index);
        return;
      }
      if (event.key === "Tab") {
        closeDueMenu(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    var mod = event.ctrlKey || event.metaKey;

    // Ctrl+F / Cmd+F opens the filter, like the notice log, and is swallowed
    // so the window never shows the browser's own find box. With the field
    // already open it only puts the caret back and selects the query.
    if (mod && !event.altKey && (event.key === "f" || event.key === "F")) {
      event.preventDefault();
      event.stopPropagation();
      openFilter(true);
      return;
    }
    // "/" opens the filter unless the caret already sits in a text field:
    // typing a slash into a query must stay a slash.
    if (event.key === "/" && !mod && !event.altKey && !isEditable(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      openFilter(false);
      return;
    }
    // "+" opens the capture line from anywhere the reader is not typing. A "+"
    // typed into the filter or the capture field is a character, which is why
    // the editable guard is the same one "/" uses.
    if (event.key === "+" && !mod && !event.altKey && !isEditable(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      openCapture();
      return;
    }
    if (event.key === "Escape") {
      // Escape undoes one layer at a time: the query, then the field, then the
      // capture line, then the card. Clearing the query keeps the field and
      // the card up, with the caret where the reader left it.
      if (state.filter.open && state.filter.query) {
        event.preventDefault();
        event.stopPropagation();
        setFilterQuery("", true);
        return;
      }
      if (state.filter.open) {
        event.preventDefault();
        event.stopPropagation();
        closeFilter();
        return;
      }
      // The capture line sits between the filter and the card so a card with
      // both open peels back in the order the reader sees them. The field's
      // own keydown normally handles this; reaching here means focus left the
      // field, and the line must still close before the card does.
      if (state.capture.open) {
        event.preventDefault();
        event.stopPropagation();
        closeCapture(true);
        return;
      }
      // Hosted: this is the panel's last layer, so Escape belongs to the
      // menu. It bubbles out and returns to the icon column; a second press
      // closes the window.
      return;
    }
    // Ctrl/Meta belong to the OS and the app; Alt and Shift are ours. Alt+digit
    // is not claimed by any menu in this window (it has no menu bar, and the
    // app template defines no Alt accelerator), so it reaches this handler.
    if (event.ctrlKey || event.metaKey) return;

    // The filter field owns its typing and its caret: while it has focus the
    // arrows move the caret and a digit is a character in the query, never a
    // row chord or a list scroll. The chords stay global everywhere else and
    // keep naming the rows that are actually painted, filtered or not.
    if (isEditable(event.target)) return;

    // Scrolling the desk's overflow. These keys are only claimed while the
    // list actually scrolls, never touch the number row, and are plain (no
    // Alt/Shift) so they cannot shadow the row chords.
    if (!event.altKey && !event.shiftKey && listScrolls()) {
      var page = Math.max(40, listEl.clientHeight - 40);
      var target = null;
      if (event.key === "ArrowDown") target = listEl.scrollTop + 40;
      else if (event.key === "ArrowUp") target = listEl.scrollTop - 40;
      else if (event.key === "PageDown") target = listEl.scrollTop + page;
      else if (event.key === "PageUp") target = listEl.scrollTop - page;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = listEl.scrollHeight;
      if (target !== null) {
        event.preventDefault();
        event.stopPropagation();
        // The browser clamps both ends, so a held key never overshoots.
        listEl.scrollTop = target;
        return;
      }
    }

    // Any remaining plain arrow stays here. Left/Right had no handler, and a
    // short desk claimed no arrow at all, so both fell through to the menu's
    // document handler, which walked focus out onto the icon column while this
    // panel was still up — the keyboard left the dialog without closing it.
    if (!event.altKey && !event.shiftKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight" ||
         event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    // Shift+1..4 starts a row, Alt+1..4 finishes it, the bare digit still opens
    // it. With Shift held `event.key` is the shifted glyph (Shift+1 is "!"),
    // and Alt+digit can vary by layout, so the physical digit comes from
    // `event.code` first and `event.key` is the fallback.
    var digit = /^Digit([1-4])$/.exec(event.code || "");
    var index = digit
      ? Number(digit[1]) - 1
      : (event.key >= "1" && event.key <= "4" ? event.key.charCodeAt(0) - 49 : -1);
    if (index < 0) return;

    var row = visibleRows()[index];
    if (!row) return;
    // Hosted: a bare digit switches the menu's icon column. It must reach the
    // menu, so this handler steps aside without consuming it.
    if (!event.altKey && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.altKey) doneTask(row.dataset.id);
    else startTask(row.dataset.id);
  });

  // A press outside the chooser puts it away, and that same press must not also
  // act on what it landed on. Both the pointerdown and the click it would
  // become are stopped in the capture phase, before the row, the marker, the
  // card's click-away or the popover's own answers can see them. A fresh press
  // with no popover open clears any dismissal flag left by a drag.
  sh.addEventListener("pointerdown", function (event) {
    if (!dueMenu.open) {
      swallowNextClick = false;
      return;
    }
    if (dueMenuEl.contains(event.target)) return;
    swallowNextClick = true;
    event.preventDefault();
    event.stopPropagation();
    closeDueMenu(false);
  }, true);
  sh.addEventListener("click", function (event) {
    if (!swallowNextClick) return;
    swallowNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  sh.addEventListener("contextmenu", function (event) { event.preventDefault(); });

  if (typeof ResizeObserver === "function") {
    var observer = new ResizeObserver(function () { reportHeight(); });
    observer.observe(panel);
  }

  function samplePayload() {
    var now = Date.now();
    return {
      lang: "en",
      theme: "sao",
      total: 3,
      shortcut: "Ctrl+Shift+Alt+B",
      tasks: [
        {
          id: "sample-1",
          title: "Review the Q4 launch checklist before Friday",
          status: "needs_you",
          department: "Engineering",
          materials: 3,
          updatedAt: now - 9 * 60000,
          sessionId: "sample-session",
        },
        {
          id: "sample-2",
          title: "Draft onboarding copy for the new hire page",
          status: "in_progress",
          department: "Marketing",
          materials: 5,
          updatedAt: now - 2 * 3600000,
        },
        {
          id: "sample-3",
          title: "Sort the vendor invoices",
          status: "inbox",
          department: "",
          materials: 0,
          updatedAt: now - 26 * 3600000,
        },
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
    if (api.onUpdate) unsubscribeUpdate = api.onUpdate(applyPayload);
    Promise.resolve(api.load())
      .then(applyPayload)
      .catch(function () { applyPayload({ tasks: [], total: 0, lang: "en" }); });
  }

  function destroy() {
    if (state.closing) {
      // closePanel() already froze the timers; still clear the shadow.
    }
    state.closing = true;
    if (heightFrame) {
      cancelAnimationFrame(heightFrame);
      heightFrame = null;
    }
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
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
    if (cssReady) { return; }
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

  window.PetBriefPanel = {
    available: true,
    mount: mount,
  };
})();
