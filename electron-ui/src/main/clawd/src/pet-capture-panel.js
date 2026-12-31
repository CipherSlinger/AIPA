/**
 * pet-capture-panel.js — the task capture bar, hosted in the pet menu's panel
 * slot.
 *
 * This is task-capture.html's render path moved behind a mount seam, not a new
 * surface: the one-line field, the always-visible due/repeat rows, both preset
 * strips, the remembered-captures list with the ↑/↓ walk, the error line,
 * "Saved · next one?", the stay-save cycle, and the exact due/cadence parsing
 * rules (including every phrase and interval the standalone page accepts). It
 * lives in a shadow tree so its IDs and styles cannot leak into the menu that
 * hosts it, and it talks to the same `window.taskCaptureAPI` the standalone
 * page uses (the menu's preload exposes the identical surface plus `load`).
 *
 * The hosting seams are explicit:
 *   - the payload arrives through `hostOptions`/`api.load` instead of a fresh
 *     window's `task-capture-show`, because the menu window already exists;
 *   - height reports go to the menu's slot (`hostOptions.reportHeight`) rather
 *     than resizing a window of its own;
 *   - "close the surface" still goes through `api.close()`, which main routes
 *     to the host (back to the icon column) instead of destroying a window;
 *   - the standalone window's frame, scan sweep and close affordance are gone:
 *     the column is the close affordance and the panel paints no plate.
 *
 * The menu's own Escape order is preserved: an open preset strip closes first,
 * then the bar returns to the column, then a second Escape closes the window.
 * The panel consumes the keys it handles on the shadow root so the menu's
 * document handler only sees the bare 1–5 that switch the icon column.
 */
(function () {
  "use strict";

  // The capture body, minus its window frame: no scan sweep, no background
  // plate. The menu column is the close affordance.
  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" aria-modal="false">
    <div class="head">
      <span class="eyebrow" id="eyebrow">CAPTURE TASK</span>
      <span class="spacer"></span>
      <span class="dest" id="dest">INBOX</span>
    </div>
    <form class="field" id="form" autocomplete="off">
      <span class="prompt" aria-hidden="true">&gt;</span>
      <input id="input" type="text" spellcheck="false" autocomplete="off"
             aria-label="Capture a task" />
    </form>
    <div class="chips" id="chips" hidden>
      <div class="due" id="due" hidden>
        <span class="due-text"><span id="duePhrase"></span><span class="due-sep" id="dueSep" aria-hidden="true"> · </span><button class="due-date" id="dueDate" type="button"
                aria-haspopup="true" aria-expanded="false" aria-controls="duePresets"
                aria-label="Change the due day"></button></span>
        <button class="due-clear" id="dueClear" type="button">×</button>
      </div>
      <button class="due repeat" id="repeat" type="button"
              aria-haspopup="true" aria-expanded="false" aria-controls="repeatPresets" hidden>
        <span class="due-text" id="repeatText"></span>
      </button>
    </div>
    <div class="due-presets" id="duePresets" role="group" aria-label="Change the due day" hidden>
      <button class="due-preset" id="duePresetToday" type="button" data-days="0">Today</button>
      <button class="due-preset" id="duePresetTomorrow" type="button" data-days="1">Tomorrow</button>
      <button class="due-preset" id="duePresetNextWeek" type="button" data-days="7">Next week</button>
    </div>
    <div class="due-presets" id="repeatPresets" role="group" aria-label="Change the repeat" hidden>
      <button class="due-preset" id="repeatPresetNone" type="button" data-repeat="none">Doesn't repeat</button>
      <button class="due-preset" id="repeatPresetDaily" type="button" data-repeat="daily">Every day</button>
      <button class="due-preset" id="repeatPresetWeekly" type="button" data-repeat="weekly">Every week</button>
      <button class="due-preset" id="repeatPresetOtherWeek" type="button" data-repeat="weekly" data-every="2">Every other week</button>
      <button class="due-preset" id="repeatPresetMonthly" type="button" data-repeat="monthly">Every month</button>
    </div>
    <div class="error" id="error" role="alert" hidden></div>
    <div class="saved-inline" id="savedInline" role="status" hidden></div>
    <div class="suggest" id="suggest" hidden>
      <div class="suggest-list" id="suggestList"></div>
    </div>
    <div class="foot">
      <span class="hint"><kbd>Enter</kbd><span id="saveHint">Save</span></span>
      <span class="hint"><kbd>Esc</kbd><span id="cancelHint">Cancel</span></span>
      <span class="hint"><span id="stayHint"></span></span>
      <span class="spacer2"></span>
      <span class="aipa">AIPA</span>
    </div>
  </div>`;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-capture-panel.css">' + TEMPLATE;
    // Light/dark follows the menu's `data-mode`, not the pet's separate
    // SAO/Clawd skins: a hosted panel belongs to the menu it sits in.
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    function byId(id) { return sh.getElementById(id); }
    var api = window.taskCaptureAPI || null;

    var panel = byId("panel");
    var eyebrow = byId("eyebrow");
    var dest = byId("dest");
    var form = byId("form");
    var input = byId("input");
    var errorEl = byId("error");
    var savedInlineEl = byId("savedInline");
    var suggestEl = byId("suggest");
    var suggestList = byId("suggestList");
    var chipsEl = byId("chips");
    var dueEl = byId("due");
    var duePhrase = byId("duePhrase");
    var dueSep = byId("dueSep");
    var dueDate = byId("dueDate");
    var dueClear = byId("dueClear");
    var duePresets = byId("duePresets");
    var repeatEl = byId("repeat");
    var repeatText = byId("repeatText");
    var repeatPresets = byId("repeatPresets");
    // The strip's five cadences, in reading order. `value` is the store's own
    // vocabulary; null is "no repeat", which is not sent at all on create.
    // `every` is the interval that turns a cadence into "every N ...": only the
    // other-week row carries one, and a row without it is the plain cadence.
    var repeatPresetButtons = [
      { el: byId("repeatPresetNone"), value: null, every: null, key: "repeatNone" },
      { el: byId("repeatPresetDaily"), value: "daily", every: null, key: "repeatDaily" },
      { el: byId("repeatPresetWeekly"), value: "weekly", every: null, key: "repeatWeekly" },
      { el: byId("repeatPresetOtherWeek"), value: "weekly", every: 2, key: "repeatOtherWeek" },
      { el: byId("repeatPresetMonthly"), value: "monthly", every: null, key: "repeatMonthly" }
    ];
    // The strip's days, in reading order. `days` is a local calendar offset;
    // "next week" is today + 7, not "+7 × 86400000" — see choosePreset.
    var presetButtons = [
      { el: byId("duePresetToday"), days: 0, key: "dueToday" },
      { el: byId("duePresetTomorrow"), days: 1, key: "dueTomorrow" },
      { el: byId("duePresetNextWeek"), days: 7, key: "dueNextWeek" }
    ];
    var footEl = sh.querySelector(".foot");
    var saveHint = byId("saveHint");
    var cancelHint = byId("cancelHint");
    var stayHintEl = byId("stayHint");

    var labels = {
      eyebrow: "Capture task",
      placeholder: "What needs doing?",
      save: "Save",
      cancel: "Cancel",
      empty: "Enter a task first",
      failed: "Could not save the task",
      stayHint: "Shift+Enter saves and keeps this bar open",
      savedInline: "Saved · next one?",
      savedTitle: "Saved to Inbox",
      savedPill: "INBOX",
      dueLabel: "Due date",
      dueClear: "Remove due date",
      duePresets: "Change the due day",
      dueToday: "Today",
      dueTomorrow: "Tomorrow",
      dueNextWeek: "Next week",
      repeatLabel: "Repeat",
      repeatNone: "Doesn't repeat",
      repeatDaily: "Every day",
      repeatWeekly: "Every week",
      repeatMonthly: "Every month",
      repeatEveryDays: "Every {n} days",
      repeatEveryWeeks: "Every {n} weeks",
      repeatEveryMonths: "Every {n} months",
      repeatOtherWeek: "Every other week",
      repeatPresets: "Change the repeat"
    };

    // The page's own language, used only to spell the recognised day.
    var lang = "en";
    // The day the last parse resolved to, or null. Riding along with the save.
    var due = null;
    // Set by ×: the same line keeps its day hidden until the text changes.
    var dueDismissed = false;
    // A day picked from the preset strip, or null. It is the user's correction
    // to the line's guess and outranks the parser until the line names a new day.
    // `fromPhrase` / `fromDueOn` remember the parse standing at the moment of the
    // choice: the same phrase staying put must not undo the choice on the next
    // keystroke, but a different day typed into the line replaces it.
    var chosenDue = null;
    // The cadence in force, or null. Rides along with the save as `repeat`.
    var repeat = null;
    // The interval in force beside `repeat`: 2 means "every other"/"every 2 ...",
    // null means the plain cadence. n = 1 is never stored, it is the plain one.
    var repeatEvery = null;
    // A cadence picked from the strip, or null. Mirrors chosenDue exactly: the
    // line wins over the click, but the click survives typing while the line's
    // cadence phrase has not changed. `repeat: null` is a real choice ("Doesn't
    // repeat"), so the object's presence — not its value — says a choice exists.
    // `every` rides with the choice so "every other week" survives the keystroke.
    var chosenRepeat = null;

    var composing = false;
    // True only for the keystroke that confirmed an IME composition. The submit
    // fires during that same keydown, before the flag can be cleared.
    var imeEnter = false;
    // A save is one synchronous store write; this only stops a double Enter from
    // sending two. Main closes the surface on success and sends a reason on
    // failure, which clears it.
    var saving = false;
    // The line a Shift+Enter save is currently writing, and whether the user
    // already pressed Shift+Enter again on a *different* line while it was in
    // flight. The write is one synchronous store call but the answer comes back
    // through IPC, and a fast typist can be on the next sentence by then.
    var pendingStayText = "";
    var queuedStay = false;
    // Newest first. Main sends it at mount; the walk never outlives the panel.
    var history = [];
    // -1 = the draft; 0 = newest saved capture. Increasing walks back in time.
    var recallIndex = -1;
    // What the field held when the walk began, restored at the bottom.
    var draft = "";
    // The preset that belonged to that draft. A recalled line is not the line the
    // choice was made on, so the walk carries the choice aside and puts it back
    // only when the draft itself comes back.
    var draftChosenDue = null;
    // Same rule for the cadence: it belongs to the draft, not to a line recalled
    // from before, and comes back only when the draft does.
    var draftChosenRepeat = null;
    // How many rows of history the strip may show. The whole list still walks.
    var SUGGEST_LIMIT = 5;
    // Last extra height sent to the slot, so an idle render does not spam it.
    var lastExtra = -1;
    var heightFrame = null;
    var closing = false;
    var readyTimer = null;
    var startTimer = null;
    // Preload subscriptions are released when the panel is destroyed so a
    // reopened surface never runs a stale handler against a detached tree.
    var unsubscribers = [];

    // <due-parser>
    // ── Due-phrase parser ──────────────────────────────────────────────────────
    // Self-contained on purpose: the parser probe lifts this block verbatim and
    // runs it against a pinned clock, so it may not read anything above it.
    // Deliberately narrow: only the phrases listed below, only as standalone
    // words, and the first one in the line wins. The typed title is never
    // rewritten — the matched phrase only decides which day rides along.
    // Day maths stays in local parts (`new Date(y, m - 1, d)`) so a DST shift or
    // a month rollover is decided by the calendar, never by an instant.

    var MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                     "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    // Chinese weekday index by character; 0 is Sunday.
    var WEEKDAY_ZH = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0 };
    var WEEKDAY_EN = {
      sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
      sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6
    };
    var OFFSET_ZH = { "今天": 0, "明天": 1, "后天": 2, "大后天": 3 };
    // The bar's own name for a weekday, Sunday first. Used only when a weekly
    // cadence has moved the day the line named ("tomorrow, every Friday"), so
    // the chip names the day it will actually use instead of contradicting it.
    var WEEKDAY_NAMES = {
      zh: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
      "zh-TW": ["週日", "週一", "週二", "週三", "週四", "週五", "週六"],
      ko: ["일", "월", "화", "수", "목", "금", "토"],
      en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    };

    function weekdayName(date) {
      var names = WEEKDAY_NAMES[lang] || WEEKDAY_NAMES[langBase(lang)] || WEEKDAY_NAMES.en;
      return names[date.getDay()] || "";
    }

    function pad2(n) {
      return (n < 10 ? "0" : "") + n;
    }

    /** Local calendar day, or null when the parts are not a real day. */
    function localDay(y, m, d) {
      if (!(y >= 2000 && y <= 2100)) return null;
      var date = new Date(y, m - 1, d);
      if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
      return date;
    }

    function todayParts(date) {
      return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), dow: date.getDay() };
    }

    function addDays(today, n) {
      var date = new Date(today.y, today.m - 1, today.d + n);
      return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
    }

    /** A month/day with no year: the next occurrence, today included. */
    function nextOccurrence(today, month, day) {
      var base = new Date(today.y, today.m - 1, today.d).getTime();
      // Feb 29 exists in only one year out of four, so walking one year forward
      // would drop the most memorable date there is. The bound is small and
      // finite; the localDay check still owns leap years (2100 is not one).
      for (var y = today.y; y <= today.y + 8; y++) {
        var date = localDay(y, month, day);
        if (date && date.getTime() >= base) return date;
      }
      return null;
    }

    function weekdayFrom(today, target) {
      // Today counts: "Friday" typed on a Friday means today.
      var d = addDays(today, (target - today.dow + 7) % 7);
      return localDay(d.y, d.m, d.d);
    }

    function dueOnOf(date) {
      return pad2(date.getFullYear()) + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }

    /** A word or a number may not continue into the match from either side. */
    function standalone(text, index, length) {
      var before = index > 0 ? text.charAt(index - 1) : "";
      var after = index + length < text.length ? text.charAt(index + length) : "";
      if (before && /[A-Za-z0-9\/.\-]/.test(before)) return false;
      if (after && /[A-Za-z0-9\/.]/.test(after)) return false;
      return true;
    }

    /**
     * First matching phrase in the text, or null. `today` is a parts object so
     * the caller can pin the clock (the probe script does exactly that).
     */
    function parseDue(text, today) {
      if (typeof text !== "string" || !text) return null;
      var found = [];

      function offer(match, resolve, needsStandalone) {
        if (!match) return;
        if (needsStandalone && !standalone(text, match.index, match[0].length)) return;
        var date = resolve(match);
        if (!date) return;
        found.push({
          index: match.index,
          phrase: match[0],
          dueOn: dueOnOf(date),
          date: date
        });
      }

      // An explicit ISO day is unambiguous, so it is collected first; the M/D
      // rule below must not read "11-05" out of the middle of it.
      var iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
      offer(iso, function (m) { return localDay(+m[1], +m[2], +m[3]); }, true);
      var isoEnd = iso ? iso.index + iso[0].length : -1;

      // Chinese: relative days first (longest alternative first, so 大后天 never
      // degrades to 后天), then weekdays, then a month/day.
      offer(/(大后天|后天|明天|今天)/.exec(text), function (m) {
        var d = addDays(today, OFFSET_ZH[m[1]]);
        return localDay(d.y, d.m, d.d);
      }, false);

      offer(/(\d{1,3})\s*天后/.exec(text), function (m) {
        var d = addDays(today, +m[1]);
        return localDay(d.y, d.m, d.d);
      }, true);

      // The lookahead keeps a count from reading as a weekday: 每周三次 is "three
      // times a week", not "every Wednesday", and 周四天 would be a stray case of
      // the same shape. 下周三 still matches, because 次/回/遍/趟 cannot follow it.
      offer(/(下周|周)([一二三四五六日天])(?![次回遍趟号])/.exec(text), function (m) {
        // 上周五 is a day that has already been; pretending it is next week's
        // Friday would put a wrong deadline on a note about the past.
        if (m.index > 0 && text.charAt(m.index - 1) === "上") return null;
        var target = WEEKDAY_ZH[m[2]];
        var delta;
        if (m[1] === "下周") {
          // The X of the next Monday-started week, the everyday reading.
          var toMonday = (1 - today.dow + 7) % 7 || 7;
          delta = toMonday + (target === 0 ? 6 : target - 1);
        } else {
          delta = (target - today.dow + 7) % 7;
        }
        var d = addDays(today, delta);
        return localDay(d.y, d.m, d.d);
      }, false);

      // Bare 下周 / 下星期 / 下礼拜 names the coming Monday-started week, the same
      // day English "next week" does; before this it named no day at all. The
      // weekday form above is offered first, so 下周一 still wins at the same
      // index. A following number is left alone: "下周 5" is someone writing next
      // week's Friday (or the 5th) by hand, and today+7 is neither, so it stays a
      // line with no day rather than one with a wrong day.
      offer(/(下周|下星期|下礼拜)(?!\s*\d)/.exec(text), function () {
        var d = addDays(today, 7);
        return localDay(d.y, d.m, d.d);
      }, false);

      offer(/(\d{1,2})月(\d{1,2})[日号]/.exec(text), function (m) {
        return nextOccurrence(today, +m[1], +m[2]);
      }, true);

      // English: single words and phrases, bounded so "tomorrowland" is not a day.
      offer(/\b(today|tomorrow|tonight)\b/i.exec(text), function (m) {
        var d = addDays(today, m[1].toLowerCase() === "tomorrow" ? 1 : 0);
        return localDay(d.y, d.m, d.d);
      }, false);

      // Full names are words of their own; the three-letter forms are also
      // ordinary English ("buy a sun lamp", "I sat with the client"), so they
      // only count when written the way a date is: capitalised.
      offer(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text), function (m) {
        // "last Friday" is behind us; a due day cannot point there.
        if (/(?:last|previous|past)\s+$/i.test(text.slice(0, m.index))) return null;
        return weekdayFrom(today, WEEKDAY_EN[m[1].toLowerCase()]);
      }, false);

      offer(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.exec(text), function (m) {
        if (/(?:last|previous|past)\s+$/i.test(text.slice(0, m.index))) return null;
        return weekdayFrom(today, WEEKDAY_EN[m[1].toLowerCase()]);
      }, false);

      offer(/\bnext\s+week\b/i.exec(text), function () {
        var d = addDays(today, 7);
        return localDay(d.y, d.m, d.d);
      }, false);

      offer(/\bin\s+(\d{1,3})\s+days?\b/i.exec(text), function (m) {
        var d = addDays(today, +m[1]);
        return localDay(d.y, d.m, d.d);
      }, false);

      // M/D (year optional) and M-D-YYYY. A bare M-D is not a date here: "5-10
      // min" and "2024-2025" are ranges far more often than they are days, and a
      // wrong day rides into the saved task. Nor is a slash date followed by a
      // unit — "2/3 of the budget", "5/8 cup" — a fraction, not a deadline. The
      // scan walks past shapes it cannot use (and past the inside of an ISO day)
      // instead of giving up on the line.
      var MD_UNIT = /^\s*(?:%|percent|mins?\b|minutes?\b|h\b|hrs?\b|hours?\b|days?\b|weeks?\b|wks?\b|months?\b|x\b|times?\b|of\b|cups?\b|people\b|persons?\b|items?\b|pages?\b|chars?\b|words?\b|分|小时|天|周|个月|倍|人|页|字|条|次)/i;
      var mdRe = /(\d{1,2})([\/-])(\d{1,2})(?:[\/-](\d{2,4}))?/g;
      var md;
      while ((md = mdRe.exec(text)) !== null) {
        if (isoEnd > 0 && md.index < isoEnd && md.index + md[0].length > iso.index) continue;
        if (!standalone(text, md.index, md[0].length)) continue;
        // The hyphen form needs its year to be a date at all.
        if (md[2] === "-" && !md[4]) continue;
        if (!md[4] && MD_UNIT.test(text.slice(md.index + md[0].length))) continue;
        var year = md[4] ? +md[4] : 0;
        if (year && year < 100) year += 2000;
        var date = year
          ? localDay(year, +md[1], +md[3])
          : nextOccurrence(today, +md[1], +md[3]);
        if (!date) continue;
        found.push({
          index: md.index,
          phrase: md[0],
          dueOn: dueOnOf(date),
          date: date
        });
      }

      if (!found.length) return null;
      found.sort(function (a, b) { return a.index - b.index; });
      return found[0];
    }

    // ── Repeat-cadence scan ────────────────────────────────────────────────────
    // The same narrow discipline as the day scan: only the listed phrases, only
    // as a phrase of their own, and the first one in the line wins. A cadence and
    // a day may both be present; each is collected independently, so "每周五交
    // 周报" gets Friday from the day scan and weekly from here.
    //
    // English "every day" must keep its space: "everyday" is ordinary prose and
    // is never a cadence. "every <weekday>" borrows the day scan's capitalisation
    // rule: full weekday names are unambiguous in any case, so "every friday"
    // counts, while three-letter forms still need a capital ("every Fri" yes,
    // "every fri" no — that is also the word "fri" in ordinary text).
    // A cadence may carry an interval: "every other week" is weekly with N = 2,
    // "every 3 days" is daily with N = 3. N = 1 is the plain cadence and carries
    // no interval, so only 2..99 ever ride with a task. The words run two..ten,
    // the same small numbers people spell instead of type.
    var NUMBER_WORDS = {
      two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
    };
    // Chinese counts the same way: 两 for two, 三四五六七八九十 for 3..10. 二 is
    // the counting form and accepted alongside 两.
    var NUMBER_ZH = {
      "两": 2, "二": 2, "三": 3, "四": 4, "五": 5,
      "六": 6, "七": 7, "八": 8, "九": 9, "十": 10
    };

    /**
     * The interval a matched count means, or false when it is not a usable
     * cadence interval at all (0, a fraction, past 99). 1 normalises to null:
     * "every 1 week" is just "every week".
     */
    function intervalOf(token, words) {
      var key = String(token).toLowerCase();
      var n = Object.prototype.hasOwnProperty.call(words, key) ? words[key] : +key;
      if (!isFinite(n) || n !== Math.floor(n) || n < 1 || n > 99) return false;
      return n === 1 ? null : n;
    }

    function everyFrom(words, index) {
      return function (m) { return intervalOf(m[index || 1], words); };
    }

    function parseCadence(text) {
      if (typeof text !== "string" || !text) return null;
      var found = [];

      /**
       * `everyOf`, when given, reads the interval out of the match. It may
       * return false to reject the match (a rejected "every 0 days" must not
       * stop a later, genuine phrase in the same line from winning).
       */
      function offer(re, value, weekdayOf, everyOf) {
        // A hyphen counts as a word boundary to \b, so "bi-weekly" and
        // "semi-monthly" would otherwise read as bare cadences. A hyphen that
        // follows a letter marks a compound, and the word after it is not a
        // cadence of its own; "daily-ish" keeps its hyphen after the phrase, so
        // it still counts. A rejected match is skipped so a later, genuine
        // phrase in the same line can still win ("bi-weekly, then weekly").
        var scan = new RegExp(re.source, re.flags.indexOf("g") < 0 ? re.flags + "g" : re.flags);
        var match;
        while ((match = scan.exec(text)) !== null) {
          if (match[0].length === 0) { scan.lastIndex += 1; continue; }
          var afterCompoundHyphen = match.index >= 2 &&
            text.charAt(match.index - 1) === "-" &&
            /[A-Za-z]/.test(text.charAt(match.index - 2));
          if (afterCompoundHyphen) continue;
          // A link is one token, and nothing inside it is the user's own words:
          // "review https://example.com/weekly-report" is a task about a URL, not
          // a weekly series. Slashes, a scheme or a leading www. mark the token as
          // a link; the phrase inside it is skipped like a compound's tail. The
          // same rule keeps "https://x.dev/every-2-weeks" from starting a series.
          // A backslash marks a Windows path ("C:\reports\weekly"), which is one
          // token too: the user named a folder, not a cadence.
          var tokenStart = match.index;
          while (tokenStart > 0 && !/\s/.test(text.charAt(tokenStart - 1))) tokenStart -= 1;
          var tokenEnd = match.index + match[0].length;
          while (tokenEnd < text.length && !/\s/.test(text.charAt(tokenEnd))) tokenEnd += 1;
          var token = text.slice(tokenStart, tokenEnd);
          if (token.indexOf("://") >= 0 || /www\./i.test(token) || token.indexOf("/") >= 0 ||
              token.indexOf("\\") >= 0) continue;
          var every = typeof everyOf === "function" ? everyOf(match) : null;
          if (every === false) continue;
          found.push({
            index: match.index,
            phrase: match[0],
            repeat: value,
            weekday: typeof weekdayOf === "function" ? weekdayOf(match) : null,
            every: every == null ? null : every
          });
          return;
        }
      }

      offer(/\bevery\s+day\b/i, "daily");
      offer(/\bdaily\b/i, "daily");
      offer(/\beach\s+day\b/i, "daily");
      offer(/\bevery\s+week\b/i, "weekly");
      offer(/\bweekly\b/i, "weekly");
      offer(/\bevery\s+month\b/i, "monthly");
      offer(/\bmonthly\b/i, "monthly");

      // Intervals. "every other week/day" is N = 2; "every N days/weeks/months"
      // reads digits or the words two..ten. N = 1 is the plain cadence above and
      // is normalised away, 0 and anything past 99 are not a cadence at all.
      // Only "every other" is special-cased: "bi-weekly" stays unrecognised
      // because English cannot agree on what it means.
      offer(/\bevery\s+other\s+week\b/i, "weekly", null, function () { return 2; });
      offer(/\bevery\s+other\s+day\b/i, "daily", null, function () { return 2; });
      offer(/\bevery\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+days?\b/i,
        "daily", null, everyFrom(NUMBER_WORDS));
      offer(/\bevery\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+weeks?\b/i,
        "weekly", null, everyFrom(NUMBER_WORDS));
      offer(/\bevery\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+months?\b/i,
        "monthly", null, everyFrom(NUMBER_WORDS));

      offer(/\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i, "weekly",
        function (m) { return WEEKDAY_EN[m[1].toLowerCase()]; });
      offer(/\bevery\s+(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/, "weekly",
        function (m) { return WEEKDAY_EN[m[1].toLowerCase()]; });

      // Chinese has no word boundaries; these are bound phrases, so the listed
      // form itself is the bound. The weekday form is offered separately from
      // the bare 每周 so the day it names is remembered even when the day scan
      // has no 周 to hold on to ("每星期五" has no bare 周五 match today).
      // The qualifiers 末 / 底 / 初 / 中 fall outside these cadences, so they get
      // no cadence rather than a wrong one: 周末 names two days, not a weekday a
      // weekly series could repeat on, and 月底 / 月初 / 月中 name a point in the
      // month that a same-day monthly series cannot honour.
      offer(/每天|每日|天天/, "daily");
      offer(/每周(?!末)|每星期(?!末)|每礼拜(?!末)/, "weekly");
      // 每个月 is the same phrase with a measure word; it needs the same guard, or
      // 每个月末 becomes a monthly series that starts today.
      offer(/每月(?!底|初|中)|每个月(?!末|底|初|中)/, "monthly");
      // A following count is not a weekday: 每周三次 is "three times a week".
      offer(/每(?:周|星期|礼拜)(?:周|星期|礼拜)?([一二三四五六日天])(?![次回遍趟号])/, "weekly",
        function (m) { return WEEKDAY_ZH[m[1]]; });

      // Chinese intervals. 每隔 is only ever read as the explicit 每隔一周 ("every
      // other week"); 每隔一天 and the other shapes are left unread rather than
      // guessed. The number may be a small character (两..十) or digits 1..99.
      offer(/每隔一周/, "weekly", null, function () { return 2; });
      offer(/每([两二三四五六七八九十]|\d{1,2})天/, "daily", null, everyFrom(NUMBER_ZH));
      offer(/每([两二三四五六七八九十]|\d{1,2})周(?!末)/, "weekly", null, everyFrom(NUMBER_ZH));
      offer(/每([两二三四五六七八九十]|\d{1,2})个月(?!末|底|初|中)/, "monthly", null,
        everyFrom(NUMBER_ZH));

      offer(/매일/, "daily");
      offer(/매주/, "weekly");
      offer(/매월/, "monthly");

      // Korean intervals: 격주 is every other week, N일/주/개월마다 is N = 2..99.
      // Korean has no space before the counter, so the number needs a left bound
      // of its own: without it "120일마다" matches "20일마다" and silently files a
      // daily ×20 series while English "every 120 days" and Chinese "每120天" are
      // rejected. A digit immediately before the number means it is part of a
      // longer number, not an interval.
      offer(/격주/, "weekly", null, function () { return 2; });
      offer(/(?<!\d)(\d{1,2})일마다/, "daily", null, everyFrom({}));
      offer(/(?<!\d)(\d{1,2})주마다/, "weekly", null, everyFrom({}));
      offer(/(?<!\d)(\d{1,2})개월마다/, "monthly", null, everyFrom({}));

      if (!found.length) return null;
      // Earliest phrase wins; at the same index the longer phrase wins so
      // "每星期五" is remembered as itself rather than as the bare 每星期.
      found.sort(function (a, b) {
        return a.index - b.index || b.phrase.length - a.phrase.length;
      });
      return found[0];
    }

    /**
     * Both recognitions from one read of the line. The typed title is never
     * rewritten; this only says what will ride along with it.
     */
    function parseCapture(text, today) {
      var cadence = parseCadence(text);
      return {
        due: parseDue(text, today),
        repeat: cadence ? cadence.repeat : null,
        repeatEvery: cadence ? cadence.every : null,
        repeatPhrase: cadence ? cadence.phrase : null,
        weekday: cadence ? cadence.weekday : null
      };
    }

    /**
     * The day a repeating task starts on. Daily and monthly land today; weekly
     * lands on the weekday the phrase named (today counts when it is that
     * weekday), otherwise today. An explicit day in the line outranks anything
     * the cadence would invent — except that a weekly cadence naming a weekday
     * starts on the first such weekday on or after the explicit day: "next week,
     * every Friday" begins on the coming Friday, not on next week's Saturday.
     */
    function cadenceDay(parsed, today) {
      if (!parsed) return null;
      var weeklyWeekday = parsed.repeat === "weekly" &&
        parsed.weekday !== null && parsed.weekday !== undefined;
      if (parsed.due) {
        // The explicit day already being that weekday makes it the first
        // occurrence, so "每周五" typed on a Friday starts today.
        if (weeklyWeekday) return weekdayFrom(todayParts(parsed.due.date), parsed.weekday);
        return parsed.due.date;
      }
      if (!parsed.repeat) return null;
      if (weeklyWeekday) return weekdayFrom(today, parsed.weekday);
      return localDay(today.y, today.m, today.d);
    }
    // </due-parser>

    /** The day as the bar spells it: 11月1日 / Nov 1 / 11월 1일. */
    function formatChipDate(date, today) {
      var y = date.getFullYear();
      var m = date.getMonth() + 1;
      var d = date.getDate();
      if (langBase(lang) === "zh") return y !== today.y ? y + "年" + m + "月" + d + "日" : m + "月" + d + "日";
      if (langBase(lang) === "ko") return y !== today.y ? y + "년 " + m + "월 " + d + "일" : m + "월 " + d + "일";
      return y !== today.y ? MONTHS_EN[m - 1] + " " + d + ", " + y : MONTHS_EN[m - 1] + " " + d;
    }

    /**
     * Show the day the line names, the day a chip chose, or the day a cadence
     * lands on. The row never disappears: with no day it is the quiet label that
     * opens the preset strip. Nothing here touches the input: no value rewrite,
     * no selection, no focus.
     */
    function renderDue(parsed, today) {
      var match = parsed.due;
      // A different recognised phrase replaces the chosen preset: the line now
      // names a day of its own. The phrase that was already there when the
      // preset was chosen does not, or one more keystroke would undo the choice.
      if (chosenDue && match &&
          (match.phrase !== chosenDue.fromPhrase || match.dueOn !== chosenDue.fromDueOn)) {
        chosenDue = null;
      }
      due = null;
      if (!dueDismissed) {
        if (chosenDue) {
          // The phrase text follows the choice, never the stale line phrase.
          due = { phrase: chosenDue.label, dueOn: chosenDue.dueOn, date: chosenDue.date };
        } else if (match) {
          // The cadence can move the day the series starts on (weekly + a named
          // weekday), so the anchored day outranks the plain day phrase. When it
          // moves the day, the typed phrase would contradict the date beside it —
          // "tomorrow · Nov 6" with tomorrow being Thursday — so the chip names
          // the weekday it will actually use. The input text is never touched.
          var anchored = cadenceDay(parsed, today);
          var anchoredDay = anchored ? dueOnOf(anchored) : "";
          due = anchored
            ? {
                phrase: anchoredDay === dueOnOf(match.date) ? match.phrase : weekdayName(anchored),
                dueOn: anchoredDay,
                date: anchored
              }
            : match;
        } else {
          // A cadence with no day still needs a day to appear on the desk. Its
          // phrase is empty: the cadence chip beside this one already says why.
          var derived = cadenceDay(parsed, today);
          if (derived) due = { phrase: "", dueOn: dueOnOf(derived), date: derived };
        }
      }
      // The row is always on screen now. With no day it is the quiet label that
      // opens the same strip; a day set by the text or by a chip reads as before.
      dueEl.hidden = false;
      dueEl.classList.toggle("placeholder", !due);
      if (!due) {
        duePhrase.textContent = "";
        dueSep.hidden = true;
        dueDate.textContent = labels.dueLabel;
        dueEl.setAttribute("aria-label", labels.dueLabel);
        dueClear.hidden = true;
        // The strip stays reachable: it is the placeholder row's whole purpose.
        hidePresets();
        return;
      }
      dueClear.hidden = false;
      duePhrase.textContent = due.phrase;
      dueSep.hidden = !due.phrase;
      dueDate.textContent = formatChipDate(due.date, today);
      dueEl.setAttribute("aria-label", labels.dueLabel + ": " +
        (due.phrase ? due.phrase + " · " + dueDate.textContent : dueDate.textContent));
    }

    // Chinese spells small intervals in characters: 每两天, 每三天 … 每十天. The
    // counting form 二 is not used after 每 in everyday writing; 两 is.
    var NUMBER_ZH_WORDS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

    function repeatIntervalNumber(n) {
      if (langBase(lang) === "zh") {
        if (n === 2) return lang === "zh-TW" ? "兩" : "两";
        if (n >= 3 && n <= 10) return NUMBER_ZH_WORDS[n];
      }
      return String(n);
    }

    /**
     * The chip's own name for a cadence and its interval. Weekly ×2 has its own
     * phrase ("every other week" / 每两周); every other interval is the cadence's
     * template with `{n}` filled in. No interval means the plain cadence.
     */
    function repeatLabelFor(value, every) {
      if (every && every >= 2) {
        var template = null;
        if (value === "weekly" && every === 2) template = labels.repeatOtherWeek;
        else if (value === "daily") template = labels.repeatEveryDays;
        else if (value === "weekly") template = labels.repeatEveryWeeks;
        else if (value === "monthly") template = labels.repeatEveryMonths;
        if (template) return template.replace("{n}", repeatIntervalNumber(every));
      }
      if (value === "daily") return labels.repeatDaily;
      if (value === "weekly") return labels.repeatWeekly;
      if (value === "monthly") return labels.repeatMonthly;
      return labels.repeatNone;
    }

    /**
     * Show the cadence in force. The line outranks the manual pick exactly as it
     * does for the day: a different cadence phrase in the line replaces the
     * choice, while the same phrase survives further typing. A manual "Doesn't
     * repeat" is a choice with a null value, so the chip falls back to its muted
     * resting label and the day chip beside it is left alone.
     */
    function renderRepeat(parsed) {
      // The phrase is the whole comparison: a pick survives further keystrokes
      // while the line's cadence phrase stays put, and a new phrase — "every 3
      // days" typed after picking "every other week" — replaces the pick whole,
      // interval included.
      if (chosenRepeat && parsed.repeatPhrase !== chosenRepeat.fromPhrase) {
        chosenRepeat = null;
      }
      repeat = chosenRepeat ? chosenRepeat.repeat : parsed.repeat;
      repeatEvery = repeat
        ? (chosenRepeat ? chosenRepeat.every : parsed.repeatEvery) || null
        : null;
      // Both rows are always on screen now; no cadence is the muted resting
      // state, and its five-row strip is still reachable from it.
      repeatEl.hidden = false;
      repeatEl.classList.toggle("placeholder", !repeat);
      if (!repeat) {
        repeatText.textContent = labels.repeatNone;
        repeatEl.setAttribute("aria-label", labels.repeatLabel + ": " + repeatText.textContent);
        hideRepeatPresets();
        return;
      }
      repeatText.textContent = repeatLabelFor(repeat, repeatEvery);
      repeatEl.setAttribute("aria-label", labels.repeatLabel + ": " + repeatText.textContent);
    }

    /** Both rows live under the field for the whole life of the bar. */
    function syncChips() {
      chipsEl.hidden = false;
    }

    /**
     * The local calendar day a preset stands for. Going through `addDays` keeps
     * month ends and DST shifts the calendar's business, never a fixed 24-hour
     * increment added to an instant.
     */
    function presetDate(days) {
      var d = addDays(todayParts(new Date()), days);
      return localDay(d.y, d.m, d.d);
    }

    /**
     * A preset is a correction to the shown day, so it also becomes the phrase
     * the chip reads. The typed line is never rewritten: only the day riding
     * with it changes.
     */
    function choosePreset(days, label) {
      var date = presetDate(days);
      if (!date) return;
      var today = todayParts(new Date());
      var match = parseDue(input.value, today);
      chosenDue = {
        label: label,
        dueOn: dueOnOf(date),
        date: date,
        fromPhrase: match ? match.phrase : null,
        fromDueOn: match ? match.dueOn : null
      };
      dueDismissed = false;
      hidePresets();
      refresh();
      // Hand the keyboard back to the line; the caret is where it was.
      try { input.focus(); } catch (err) { /* panel may be going away */ }
    }

    function openPresets() {
      // The placeholder row opens the same strip: "no day yet" is exactly the
      // state the three offers are for.
      if (!duePresets.hidden) return;
      // Two strips under the same field would stack two answers to "when".
      hideRepeatPresets();
      duePresets.hidden = false;
      dueDate.setAttribute("aria-expanded", "true");
      // Name the day already in force, so the three offers are a choice and not a
      // question the user has to answer by comparing dates.
      for (var p = 0; p < presetButtons.length; p++) {
        var presetDay = presetDate(presetButtons[p].days);
        var isCurrent = !!due && !!presetDay && dueOnOf(presetDay) === due.dueOn;
        if (isCurrent) presetButtons[p].el.setAttribute("aria-current", "true");
        else presetButtons[p].el.removeAttribute("aria-current");
      }
      // The strip is a keyboard stop of its own, so ←/→ work the moment it opens;
      // a synthetic click (or a screen reader's activation) does not focus the
      // button the way a mouse press does, so say it here rather than rely on it.
      try { dueDate.focus(); } catch (err) { /* panel may be going away */ }
      requestExtraHeight();
    }

    /** Close the strip and give its room back. Never touches the shown day. */
    function hidePresets() {
      if (duePresets.hidden) return;
      duePresets.hidden = true;
      dueDate.setAttribute("aria-expanded", "false");
      requestExtraHeight();
    }

    function closePresets(restoreTrigger) {
      hidePresets();
      if (restoreTrigger) {
        try { dueDate.focus(); } catch (err) { /* panel may be going away */ }
      }
    }

    function openRepeatPresets() {
      // Mirrors the day row: the muted "Doesn't repeat" opens the five offers.
      if (!repeatPresets.hidden) return;
      // Mirrors the day strip: one open strip at a time.
      hidePresets();
      repeatPresets.hidden = false;
      repeatEl.setAttribute("aria-expanded", "true");
      // Name the cadence already in force, so the five offers are a choice and
      // not a question the user has to answer by comparing labels. Weekly ×2
      // and plain weekly share a repeat value, so the interval decides between
      // them: "every week" must not light up over an "every other week" task.
      for (var r = 0; r < repeatPresetButtons.length; r++) {
        var presetEvery = repeatPresetButtons[r].every || null;
        if (repeatPresetButtons[r].value === repeat && presetEvery === (repeatEvery || null)) {
          repeatPresetButtons[r].el.setAttribute("aria-current", "true");
        } else {
          repeatPresetButtons[r].el.removeAttribute("aria-current");
        }
      }
      // A synthetic click does not focus the trigger the way a mouse press does,
      // and the keyboard walk needs a deterministic starting point.
      try { repeatEl.focus(); } catch (err) { /* panel may be going away */ }
      requestExtraHeight();
    }

    /** Close the strip and give its room back. Never touches the cadence. */
    function hideRepeatPresets() {
      if (repeatPresets.hidden) return;
      repeatPresets.hidden = true;
      repeatEl.setAttribute("aria-expanded", "false");
      requestExtraHeight();
    }

    function closeRepeatPresets(restoreTrigger) {
      hideRepeatPresets();
      if (restoreTrigger) {
        try { repeatEl.focus(); } catch (err) { /* panel may be going away */ }
      }
    }

    /**
     * A pick is a correction to the cadence, never to the day: `null` clears the
     * repeat only. The typed line is not rewritten, and the choice is remembered
     * against the cadence phrase standing at this moment. `every` rides with the
     * choice: the other-week row picks weekly with N = 2, every other row N = 1.
     */
    function chooseRepeat(value, every) {
      var parsed = parseCapture(input.value, todayParts(new Date()));
      chosenRepeat = {
        repeat: value,
        every: value ? (every || null) : null,
        fromPhrase: parsed.repeatPhrase
      };
      hideRepeatPresets();
      refresh();
      // Hand the keyboard back to the line, as the day strip does.
      try { input.focus(); } catch (err) { /* panel may be going away */ }
    }

    function applyLabels() {
      eyebrow.textContent = labels.eyebrow;
      dest.textContent = labels.savedPill;
      input.placeholder = labels.placeholder;
      input.setAttribute("aria-label", labels.placeholder);
      saveHint.textContent = labels.save;
      cancelHint.textContent = labels.cancel;
      stayHintEl.textContent = labels.stayHint;
      // The line stays hidden until a stay-save puts it on screen; naming it here
      // keeps the confirmation in the page's own language without a second send.
      savedInlineEl.textContent = labels.savedInline;
      dueClear.setAttribute("aria-label", labels.dueClear);
      // The date button is named for what it opens, not for the date itself;
      // the chip's own label already carries the phrase and the day.
      dueDate.setAttribute("aria-label", labels.duePresets);
      duePresets.setAttribute("aria-label", labels.duePresets);
      for (var p = 0; p < presetButtons.length; p++) {
        presetButtons[p].el.textContent = labels[presetButtons[p].key];
      }
      repeatPresets.setAttribute("aria-label", labels.repeatPresets);
      for (var r = 0; r < repeatPresetButtons.length; r++) {
        repeatPresetButtons[r].el.textContent = labels[repeatPresetButtons[r].key];
      }
      panel.setAttribute("aria-label", labels.eyebrow);
    }

    function placeCaretAtEnd() {
      try {
        var end = input.value.length;
        input.setSelectionRange(end, end);
      } catch (err) { /* not focusable yet */ }
    }

    /**
     * The strip is a suggestion, never a mode: it exists only while there is
     * something to remember and nothing typed. Any text in the field means the
     * user is drafting, so the rows get out of the way.
     */
    function suggestVisible() {
      // A stay-save leaves an empty field, but the just-saved line is already
      // named above it. Showing the remembered list in the same breath would
      // repeat that answer, grow the bar by a whole strip, and hand the eye a
      // row to click when the user is meant to type the next line. The list
      // comes back as soon as the field is emptied again by an edit.
      return !saving && savedInlineEl.hidden && history.length > 0 && input.value.length === 0;
    }

    /** The real height a block adds to the panel, gap above it included. */
    function blockHeight(el) {
      if (!el || el.hidden) return 0;
      var margin = parseFloat(window.getComputedStyle(el).marginTop) || 0;
      return Math.round(el.getBoundingClientRect().height + margin);
    }

    /**
     * The menu owns the window, so "more room" is a content-height report, not
     * a window resize. Measure the panel's natural content height from its
     * children: the panel fills the slot, so a taller slot would otherwise keep
     * reporting its old height and the surface could grow but never shrink back
     * when the strip, the confirmation or the error line goes away.
     */
    function outerHeight(el, ignoreMargins) {
      if (!el || el.hidden) return 0;
      var cs = getComputedStyle(el);
      if (cs.display === "none") return 0;
      var height = el.getBoundingClientRect().height;
      if (!ignoreMargins) {
        height += (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      }
      return height;
    }

    function naturalHeight() {
      var cs = getComputedStyle(panel);
      var total = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      var kids = panel.children;
      for (var i = 0; i < kids.length; i += 1) {
        var child = kids[i];
        // The footer's auto top margin absorbs free space in a taller slot; it
        // is not content and would keep the reported height anchored to the
        // slot we are trying to shrink away from.
        total += outerHeight(child, child === footEl);
      }
      return Math.ceil(total);
    }

    function reportHeight() {
      if (closing || heightFrame) return;
      heightFrame = requestAnimationFrame(function () {
        heightFrame = null;
        if (closing) return;
        if (typeof hostOptions.reportHeight !== "function") return;
        hostOptions.reportHeight(naturalHeight());
      });
    }

    /**
     * Ask the slot for exactly the room the blocks below the field occupy. The
     * two chip rows are always on screen, so the base height already holds
     * them; only blocks that come and go ask for more room. Counting the chip
     * row here as well would double its height.
     */
    function requestExtraHeight() {
      var extra = blockHeight(duePresets) + blockHeight(repeatPresets) +
        blockHeight(savedInlineEl) + blockHeight(suggestEl);
      if (extra === lastExtra) return;
      lastExtra = extra;
      if (typeof hostOptions.reportHeight === "function") {
        reportHeight();
        return;
      }
      if (api && typeof api.resize === "function") api.resize(extra);
    }

    /** Everything below the field is derived from the line; draw it together. */
    function refresh() {
      var today = todayParts(new Date());
      var parsed = parseCapture(input.value, today);
      renderDue(parsed, today);
      renderRepeat(parsed);
      syncChips();
      requestExtraHeight();
      renderSuggestions();
    }

    function buildSuggestionRow(text, index) {
      var row = document.createElement("button");
      row.type = "button";
      row.className = "suggest-row";
      row.textContent = text;
      // The row ellipsizes; the whole saved line stays reachable on hover.
      row.title = text;
      row.addEventListener("click", function (event) {
        event.preventDefault();
        insertFromSuggestion(index);
      });
      return row;
    }

    function renderSuggestions() {
      if (!suggestVisible()) {
        suggestEl.hidden = true;
        if (suggestList.childNodes.length) suggestList.replaceChildren();
        requestExtraHeight();
        return;
      }
      suggestEl.hidden = false;
      suggestList.replaceChildren();
      for (var i = 0; i < history.length && i < SUGGEST_LIMIT; i++) {
        suggestList.appendChild(buildSuggestionRow(history[i], i));
      }
      requestExtraHeight();
    }

    /**
     * A click (or Enter on a Tab-focused row) fills the field; it never saves
     * and never submits. The strip collapses on its own because the field is no
     * longer empty, which also hands the extra height back to the slot.
     */
    function insertFromSuggestion(index) {
      if (!history[index]) return;
      // A suggestion is a line being started, not the one just filed.
      hideSavedInline();
      recallIndex = -1;
      draft = "";
      draftChosenDue = null;
      draftChosenRepeat = null;
      // A suggestion is a line from before the draft; the draft's presets must
      // not ride along with it.
      chosenDue = null;
      chosenRepeat = null;
      input.value = history[index];
      dueDismissed = false;
      if (!errorEl.hidden) clearError();
      try { input.focus(); } catch (err) { /* panel may be going away */ }
      placeCaretAtEnd();
      refresh();
    }

    /**
     * One step along the walk: negative is older (↑), positive is newer (↓).
     * The draft sits one step below the newest entry and is restored there.
     * Mirrors the ASK bar's rule exactly.
     */
    function recallHistory(step) {
      if (history.length === 0) return false;
      // Recalling a line is starting the next one; the confirmation belongs to
      // the line that was filed and must not sit under a different sentence.
      hideSavedInline();
      if (step < 0) {
        if (recallIndex < 0) {
          draft = input.value;
          // The strips belong to the draft, not to a line recalled from before.
          draftChosenDue = chosenDue;
          draftChosenRepeat = chosenRepeat;
          recallIndex = 0;
        } else if (recallIndex < history.length - 1) {
          recallIndex += 1;
        } else {
          // Already at the oldest entry; the key is consumed but nothing moves.
          return true;
        }
      } else {
        if (recallIndex < 0) return false;
        if (recallIndex > 0) {
          recallIndex -= 1;
        } else {
          recallIndex = -1;
          input.value = draft;
          // Back on the draft, so its own choices come back with it.
          chosenDue = draftChosenDue;
          chosenRepeat = draftChosenRepeat;
          dueDismissed = false;
          placeCaretAtEnd();
          refresh();
          return true;
        }
      }
      // A recalled entry is a different line: any preset chosen for the draft
      // stops applying, even when the entry happens to parse to the same day.
      chosenDue = null;
      chosenRepeat = null;
      input.value = history[recallIndex];
      dueDismissed = false;
      placeCaretAtEnd();
      refresh();
      return true;
    }

    function clearError() {
      if (errorEl.hidden) return;
      errorEl.hidden = true;
      errorEl.textContent = "";
      errorEl.removeAttribute("data-kind");
      reportHeight();
    }

    function showError(message, kind) {
      errorEl.textContent = message || labels.failed;
      errorEl.dataset.kind = kind || "error";
      errorEl.hidden = false;
      reportHeight();
    }

    /**
     * `stay` is Shift+Enter: file the line and keep the bar up for the next one.
     * The page never clears on its own — main owns the store and answers with
     * `task-capture-saved`, so a refused write leaves the text and the reason
     * exactly where they were for both keys.
     */
    function submit(stay) {
      if (saving) {
        // A second Shift+Enter while the first line is still being written: only
        // a *different* line is a new entry. The same text is the key repeating
        // (or a double press) on the line already in flight and must not be filed
        // twice; a genuinely new line waits for the write and goes right after.
        if (stay === true && pendingStayText && input.value.trim() && input.value !== pendingStayText) {
          queuedStay = true;
        }
        return;
      }
      // Enter that commits an IME composition is not a save. The browser fires
      // `compositionend` between the keydown and this submit, so the flag read
      // alone is not enough; `imeEnter` remembers the exact keystroke.
      if (composing || imeEnter) {
        imeEnter = false;
        return;
      }
      if (!input.value.trim()) {
        // "Enter a task first" and "Saved · next one?" under one another describe
        // two different lines at once; the empty field is the newer fact.
        hideSavedInline();
        showError(labels.empty, "empty");
        try { input.focus(); } catch (err) { /* panel may be going away */ }
        return;
      }
      if (!api) return;
      saving = true;
      // Kept so the answer can tell "nothing was typed meanwhile" from "the next
      // line is already under way" — clearing the field blindly would eat it.
      pendingStayText = stay === true ? input.value : "";
      // The typed line goes as typed; only the resolved day and cadence ride
      // beside it. An absent cadence is passed as null and the preload omits it:
      // on create the store's contract is "absent means a one-off". The interval
      // is the fifth argument and is null — never 0 — when the cadence is plain.
      api.save(input.value, due ? due.dueOn : null, repeat, stay === true,
        repeat ? (repeatEvery || null) : null);
    }

    /** The confirmation is not a status: the next edit takes it away. */
    function hideSavedInline() {
      if (savedInlineEl.hidden) return;
      savedInlineEl.hidden = true;
    }

    /**
     * Main accepted a stay-save. Start from the same state a fresh open has —
     * empty field, no chips, walk at the draft — but keep the surface and name
     * what just happened. Main sends the new history so ↑ can recall the line
     * that was filed moments ago, not a list frozen when the panel opened.
     */
    function applyStaySaved(payload) {
      var data = payload || {};
      // What was filed, and whether the next line is already under way. The field
      // is not cleared while the write is in flight, so a fast typist can be two
      // sentences ahead by the time this runs; clearing then would eat the line
      // they are writing. The chips and the field reset only when the field still
      // holds exactly the text that was filed.
      var submitted = pendingStayText;
      var startedNext = input.value !== "" && input.value !== submitted;
      pendingStayText = "";
      saving = false;
      composing = false;
      imeEnter = false;
      if (Array.isArray(data.history)) {
        var next = [];
        for (var h = 0; h < data.history.length && next.length < 20; h++) {
          var item = data.history[h];
          if (typeof item !== "string" || !item) continue;
          next.push(item);
        }
        history = next;
      }
      recallIndex = -1;
      draft = "";
      draftChosenDue = null;
      draftChosenRepeat = null;
      dueDismissed = false;
      if (!startedNext) {
        due = null;
        chosenDue = null;
        repeat = null;
        repeatEvery = null;
        chosenRepeat = null;
        duePresets.hidden = true;
        dueDate.setAttribute("aria-expanded", "false");
        repeatPresets.hidden = true;
        repeatEl.setAttribute("aria-expanded", "false");
        input.value = "";
      } else {
        // A new line is already under way. The chips must start from that line's
        // own parse, never from a pick made for the line just filed: a pick with
        // no cadence phrase records `fromPhrase: null` (chooseRepeat), and a new
        // line with no cadence phrase also parses to null, so renderRepeat's
        // same-phrase guard cannot tell the two lines apart and would carry
        // "every other week" onto "buy milk". Clear the picked state only; the
        // text being typed is left exactly as it is.
        due = null;
        chosenDue = null;
        repeat = null;
        repeatEvery = null;
        chosenRepeat = null;
        duePresets.hidden = true;
        dueDate.setAttribute("aria-expanded", "false");
        repeatPresets.hidden = true;
        repeatEl.setAttribute("aria-expanded", "false");
      }
      clearError();
      // Set before refresh(): the suggestion strip must see the confirmation and
      // stay away, and the height request must include the line in one pass.
      savedInlineEl.hidden = false;
      refresh();
      try { input.focus(); } catch (err) { /* panel may be going away */ }
      // A line Shift+Entered while this one was in flight is a real entry the user
      // already asked to file. It waited for this write; it does not wait longer.
      if (queuedStay) {
        queuedStay = false;
        if (input.value.trim()) submit(true);
      }
    }

    // Canonical pet language tag: Traditional Chinese keeps its own tag so the
// document and i18n lookups use the Traditional table; Chinese date/cadence
// spelling uses the zh base (see langBase()).
function normalizeLang(value) {
  var code = String(value || "").toLowerCase().replace(/_/g, "-");
  if (code === "zh-tw" || code === "zh-hk" || code === "zh-mo" || code.indexOf("zh-hant") === 0) return "zh-TW";
  if (code === "zh" || code.indexOf("zh-") === 0) return "zh";
  if (code === "ko" || code.indexOf("ko-") === 0) return "ko";
  return "en";
}
function langBase(value) {
  var code = normalizeLang(value);
  return code === "zh-TW" ? "zh" : code;
}
function show(payload) {
      var data = payload || {};
      if (data.labels) {
        for (var key in data.labels) {
          if (Object.prototype.hasOwnProperty.call(data.labels, key)) {
            labels[key] = data.labels[key];
          }
        }
      }
      lang = normalizeLang(data.lang);
      // The menu owns the document; the panel only lends its own language to the
      // shadow tree's accessible names and date spellings.
      try { host.setAttribute("lang", lang); } catch (err) { /* gone */ }
      applyLabels();

      // History arrives newest first. Only usable entries are kept, and the cap
      // is main's: a malformed payload cannot grow the walk beyond what the
      // store holds.
      history = [];
      if (Array.isArray(data.history)) {
        for (var h = 0; h < data.history.length && history.length < 20; h++) {
          var item = data.history[h];
          if (typeof item !== "string" || !item) continue;
          history.push(item);
        }
      }
      recallIndex = -1;
      draft = "";
      draftChosenDue = null;
      draftChosenRepeat = null;
      lastExtra = -1;

      composing = false;
      imeEnter = false;
      saving = false;
      pendingStayText = "";
      queuedStay = false;
      due = null;
      dueDismissed = false;
      chosenDue = null;
      repeat = null;
      repeatEvery = null;
      chosenRepeat = null;
      duePresets.hidden = true;
      dueDate.setAttribute("aria-expanded", "false");
      repeatPresets.hidden = true;
      repeatEl.setAttribute("aria-expanded", "false");
      input.value = "";
      savedInlineEl.hidden = true;
      clearError();

      // Run before ready(): the resize request reaches main ahead of the reveal
      // handshake, so the surface is first shown at its final height.
      refresh();

      panel.classList.add("visible");
      if (readyTimer) clearTimeout(readyTimer);
      readyTimer = window.setTimeout(function () {
        readyTimer = null;
        if (closing) return;
        if (api) api.ready();
        try { input.focus(); } catch (err) { /* not focusable yet */ }
      }, 0);
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      submit(false);
    });

    input.addEventListener("compositionstart", function () {
      composing = true;
    });
    input.addEventListener("compositionend", function () {
      composing = false;
    });
    input.addEventListener("keydown", function (event) {
      // An IME owns the keys it is consuming: Enter commits the composition and
      // must not also file a task. 229 is the legacy keyCode Chromium reports
      // while an IME owns the key.
      if (composing || event.isComposing || event.keyCode === 229) {
        if (event.key === "Enter") {
          imeEnter = true;
          window.setTimeout(function () { imeEnter = false; }, 0);
        }
        return;
      }
      // Enter files and closes; Shift+Enter files and stays. Both go through the
      // same submit, and preventDefault keeps the browser's implicit submission
      // from producing a second save from the same keystroke.
      if (event.key === "Enter") {
        event.preventDefault();
        submit(event.shiftKey === true);
        return;
      }
      // ↑ walks back through saved captures, ↓ walks forward and finally puts the
      // draft back. Both consume the key so the caret does not jump instead.
      if (event.key === "ArrowUp") {
        if (recallHistory(-1)) event.preventDefault();
        return;
      }
      if (event.key === "ArrowDown") {
        if (recallHistory(1)) event.preventDefault();
      }
    });
    input.addEventListener("input", function () {
      // A stay-save's confirmation has done its job the moment the next line
      // begins; it never lingers as a status.
      hideSavedInline();
      // Typing after a recall makes the field a draft again: the walk is a
      // shortcut borrowed from the past, not a mode the field stays in. The
      // remembered-titles strip is part of that borrowed mode: any text hides it
      // and the slot gives the extra room back.
      recallIndex = -1;
      draft = "";
      // A dismissed day is dismissed for that line only; retyping the phrase
      // brings it back.
      dueDismissed = false;
      // A reason about the previous attempt stops applying once the line changes.
      if (!errorEl.hidden) clearError();
      refresh();
    });

    // The × must not take focus from the field: the caret stays where the user
    // left it and the bar keeps reading keys. Dismissing hides the day, never
    // the text, and the next edit may offer it again.
    dueClear.addEventListener("mousedown", function (event) {
      event.preventDefault();
    });
    dueClear.addEventListener("click", function (event) {
      event.preventDefault();
      dueDismissed = true;
      // A day set by a chip is a choice too; clearing it must clear the choice,
      // or the next keystroke would put it back.
      chosenDue = null;
      due = null;
      hidePresets();
      // The × removes the day only; a cadence chip beside it stays. When the day
      // was derived from that cadence, this is the user's explicit override: the
      // task lives on the desk as an undated repeating row, and its first Done
      // rolls it forward from today. The row itself drops back to its quiet
      // placeholder rather than disappearing.
      refresh();
    });

    // The date is the strip's trigger. A second Enter/click on it closes the
    // strip, so the button is a toggle and not a one-way door.
    dueDate.addEventListener("click", function (event) {
      event.preventDefault();
      if (duePresets.hidden) openPresets();
      else closePresets(true);
    });

    for (var pb = 0; pb < presetButtons.length; pb++) {
      (function (preset) {
        preset.el.addEventListener("click", function (event) {
          event.preventDefault();
          choosePreset(preset.days, labels[preset.key]);
        });
      })(presetButtons[pb]);
    }

    // The cadence chip is the strip's trigger; a second click closes it.
    repeatEl.addEventListener("click", function (event) {
      event.preventDefault();
      if (repeatPresets.hidden) openRepeatPresets();
      else closeRepeatPresets(true);
    });

    for (var rb = 0; rb < repeatPresetButtons.length; rb++) {
      (function (preset) {
        preset.el.addEventListener("click", function (event) {
          event.preventDefault();
          chooseRepeat(preset.value, preset.every);
        });
      })(repeatPresetButtons[rb]);
    }

    // Clicking the panel anywhere else closes an open strip but leaves the chips
    // showing and unchanged; clicking a trigger is the toggle above. The
    // listener sits on the shadow root so the menu's own pointer handling never
    // has to know about the strips.
    function onShadowMouseDown(event) {
      var target = event.target;
      if (!duePresets.hidden &&
          !duePresets.contains(target) && !dueDate.contains(target)) {
        var active = sh.activeElement;
        hidePresets();
        // If the strip had the keyboard, hand it back to the line rather than
        // leaving focus on a button that just disappeared from the page.
        if (duePresets.contains(active)) {
          try { input.focus(); } catch (err) { /* panel may be going away */ }
        }
      }
      if (!repeatPresets.hidden &&
          !repeatPresets.contains(target) && !repeatEl.contains(target)) {
        var activeRepeat = sh.activeElement;
        hideRepeatPresets();
        if (repeatPresets.contains(activeRepeat)) {
          try { input.focus(); } catch (err) { /* panel may be going away */ }
        }
      }
    }
    sh.addEventListener("mousedown", onShadowMouseDown);

    // Keys are handled on the shadow root, not the page: the menu hears only
    // the keys this panel does not consume (notably the bare 1–5 that keep
    // switching the icon column while a panel is open). Handled keys stop here
    // so the menu's document handler cannot also move the column's focus.
    function onKeyDown(event) {
      // An IME owns the keys it is consuming: 229 is the legacy keyCode Chromium
      // reports while it does. Such a key never picks, moves or closes anything.
      var composingKey = event.isComposing || event.keyCode === 229;
      if (event.key === "Escape") {
        // While composing, Escape means "cancel the IME composition", not
        // "dismiss the bar".
        if (composingKey) return;
        event.preventDefault();
        event.stopPropagation();
        // The strips are innermost: Escape closes one before the bar.
        if (!repeatPresets.hidden) {
          closeRepeatPresets(true);
          return;
        }
        if (!duePresets.hidden) {
          closePresets(true);
          return;
        }
        // Hosted: main routes this through the host, back to the icon column.
        // Without the capture bridge (a broken preload / preview) the host's
        // own close is still the right way out rather than swallowing Escape.
        if (api && typeof api.close === "function") api.close();
        else if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }
      if (composingKey) return;

      if (!repeatPresets.hidden) {
        var activeRepeat = sh.activeElement;
        if (event.key === "Enter") {
          // Enter picks the focused cadence. The real button click would also
          // do it, but this keeps the keyboard path deterministic.
          for (var re = 0; re < repeatPresetButtons.length; re++) {
            if (repeatPresetButtons[re].el === activeRepeat) {
              event.preventDefault();
              event.stopPropagation();
              chooseRepeat(repeatPresetButtons[re].value, repeatPresetButtons[re].every);
              return;
            }
          }
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          // ←/→ step through the five cadences while the strip owns the keyboard.
          // ↑/↓ stay with the input's history walk, as they do for the day strip.
          var repeatInside = activeRepeat === repeatEl;
          var repeatIndex = -1;
          for (var ri = 0; ri < repeatPresetButtons.length; ri++) {
            if (repeatPresetButtons[ri].el === activeRepeat) {
              repeatInside = true;
              repeatIndex = ri;
            }
          }
          if (!repeatInside) return;
          event.preventDefault();
          event.stopPropagation();
          var repeatNext = event.key === "ArrowRight"
            ? (repeatIndex < 0 ? 0 : (repeatIndex + 1) % repeatPresetButtons.length)
            : (repeatIndex < 0 ? repeatPresetButtons.length - 1
              : (repeatIndex + repeatPresetButtons.length - 1) % repeatPresetButtons.length);
          try { repeatPresetButtons[repeatNext].el.focus(); } catch (err) { /* panel may be going away */ }
          return;
        }
      }

      if (duePresets.hidden) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      // ←/→ step through the three days while the strip owns the keyboard. ↑/↓
      // are deliberately left alone: the input keeps its history walk. If the
      // text field has focus, the arrows remain ordinary caret movement.
      var active = sh.activeElement;
      var inside = active === dueDate;
      var index = -1;
      for (var i = 0; i < presetButtons.length; i++) {
        if (presetButtons[i].el === active) {
          inside = true;
          index = i;
        }
      }
      if (!inside) return;
      event.preventDefault();
      event.stopPropagation();
      var next = event.key === "ArrowRight"
        ? (index < 0 ? 0 : (index + 1) % presetButtons.length)
        : (index < 0 ? presetButtons.length - 1
          : (index + presetButtons.length - 1) % presetButtons.length);
      try { presetButtons[next].el.focus(); } catch (err) { /* panel may be going away */ }
    }
    sh.addEventListener("keydown", onKeyDown);

    // Discoverability only: the arrows walk the saved captures. A bare glyph
    // rather than a new string, so this panel adds nothing to the i18n table.
    (function addRecallGlyph() {
      var keys = document.createElement("span");
      keys.textContent = "↑↓";
      keys.setAttribute("aria-hidden", "true");
      keys.style.opacity = "0.72";
      saveHint.parentNode.appendChild(keys);
    })();

    // A bare browser (a screenshot harness without the product preload) gets
    // representative labels and history instead of a blank panel. The real menu
    // always has `taskCaptureAPI`.
    function samplePayload() {
      return {
        lang: "en",
        theme: "sao",
        labels: labels,
        history: [
          "Send the Q4 deck tomorrow",
          "Book the dentist next week",
          "Review the launch checklist",
          "Renew the domain by Dec 12",
          "Ask Sam about the vendor invoice",
        ],
      };
    }

    function boot() {
      if (closing) return;
      if (!api) {
        show(samplePayload());
        return;
      }
      if (typeof api.load === "function") {
        var loading;
        try { loading = api.load(); } catch (err) { loading = null; }
        // A null/failed load is a real IPC answer in the app (for example the
        // host went away mid-mount); it must paint an empty bar with the
        // default labels, never the harness's representative sample history.
        var emptyPayload = { lang: "en", history: [] };
        Promise.resolve(loading)
          .then(function (payload) { if (!closing) show(payload || emptyPayload); })
          .catch(function () { if (!closing) show(emptyPayload); });
        return;
      }
      show(samplePayload());
    }

    function listen(register, handler) {
      if (!api || typeof register !== "function") return;
      var off = register(handler);
      if (typeof off === "function") unsubscribers.push(off);
    }

    if (api) {
      listen(api.onShow, show);
      listen(api.onSaved, applyStaySaved);
      listen(api.onError, function (data) {
        saving = false;
        // A refused write ends the stay cycle: the field still holds the line
        // the user is writing now, and nothing is filed behind their back.
        pendingStayText = "";
        queuedStay = false;
        // A confirmation about the line that was just filed must not sit under
        // the error of the line that failed behind it.
        hideSavedInline();
        showError(data && data.message, data && data.kind);
        try { input.focus(); } catch (err) { /* not focusable */ }
      });
      listen(api.onFocus, function () {
        try { input.focus(); } catch (err) { /* not focusable */ }
      });
    }

    // The stylesheet arrives through a shadow-root <link>. Boot once it is in,
    // so the first measured height is the real one; the timeout is the belt to
    // the load event's braces.
    var cssReady = false;
    function start() {
      if (cssReady || closing) return;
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

    var observer = null;
    if (typeof ResizeObserver === "function") {
      try {
        observer = new ResizeObserver(function () { reportHeight(); });
        observer.observe(panel);
      } catch (err) { /* measurement is best-effort */ }
    }
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
      document.fonts.ready.then(reportHeight).catch(function () {});
    }

    function focusPanel() {
      if (closing) return;
      try { input.focus(); } catch (err) { /* not focusable */ }
    }

    function destroy() {
      closing = true;
      if (heightFrame) {
        cancelAnimationFrame(heightFrame);
        heightFrame = null;
      }
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      for (var u = 0; u < unsubscribers.length; u += 1) {
        try { unsubscribers[u](); } catch (err) { /* bridge already gone */ }
      }
      unsubscribers = [];
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* already gone */ }
        observer = null;
      }
      sh.removeEventListener("mousedown", onShadowMouseDown);
      sh.removeEventListener("keydown", onKeyDown);
      try { sh.innerHTML = ""; } catch (err) { /* already gone */ }
    }

    return {
      focus: focusPanel,
      destroy: destroy,
    };
  }

  window.PetCapturePanel = {
    available: true,
    mount: mount,
  };
})();
