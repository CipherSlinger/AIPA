/**
 * pet-run-panel.js — the read-only Run Activity page, hosted in the pet menu.
 *
 * The sixth circle's fifth page. It answers the one question a glance at the
 * pet should answer: what has the scheduler been doing? The top block lists
 * the jobs running right now; below it, every remembered run newest-first with
 * its outcome and duration. Selecting a run shows the record — job, trigger,
 * outcome, duration and the summary the run recorded — never a transcript and
 * never a re-run.
 *
 * Two existing reads are the only data source: `automation:list` for the live
 * `running` flag and each job's trigger, and `automation:runActivity` for the
 * flattened history. The menu's `automation:changed` broadcast is retargeted to
 * this window as a bare `pet-menu-runs-updated` signal; the panel re-reads the
 * same two channels, so there is one source of truth and no payload shape to
 * keep in sync. When the menu is closed nothing listens, and reopening reads
 * fresh.
 *
 * There is no write channel in this panel or its preload surface: no
 * `automation:runNow`, no `setEnabled`, no approval answer, no save-as-task.
 * A run the user wants to repeat is repeated from AIPA; the footer is the only
 * door out.
 *
 * It follows the other page guests: a shadow tree, the menu's tokens,
 * `data-mode` for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Run activity">
    <header class="head">
      <span class="eyebrow" id="eyebrow">RUN ACTIVITY</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search jobs" placeholder="Search jobs" title="Search jobs" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="outcomeFilter" role="group" aria-label="Outcome">
        <button class="seg is-active" type="button" data-outcome="all" aria-pressed="true"></button>
        <button class="seg" type="button" data-outcome="ok" aria-pressed="false"></button>
        <button class="seg" type="button" data-outcome="failed" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <div class="live" id="live" hidden>
        <div class="live-head">
          <span class="live-pulse" aria-hidden="true"></span>
          <span class="live-title" id="liveTitle"></span>
        </div>
        <div class="live-list" id="liveList" role="list"></div>
      </div>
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
      eyebrow: "RUN ACTIVITY",
      scope: "RUNS",
      searchPlaceholder: "Search jobs",
      searchLabel: "Search jobs",
      clearSearch: "Clear search",
      filterAll: "All",
      filterOk: "OK",
      filterFailed: "Failed",
      outcomeGroup: "Outcome",
      liveTitle: "Running now",
      readOnly: "Read-only · live from scheduler",
      openAipa: "Open AIPA",
      emptyTitle: "No runs yet",
      emptySub: "Scheduled jobs show their runs here after they finish.",
      noMatches: "No matching runs",
      noMatchesSub: "Try another name or outcome.",
      back: "Back",
      idLabel: "Job id",
      triggerLabel: "Trigger",
      outcomeLabel: "Outcome",
      durationLabel: "Duration",
      summaryTitle: "Recorded summary",
      noSummary: "No summary recorded.",
      statusSuccess: "OK",
      statusError: "Failed",
      statusSkipped: "Skipped",
      statusRunning: "Running",
      sourceManual: "Manual",
      sourceScheduled: "Scheduled",
      sourceWatch: "File watch",
      sourceChain: "Chained",
      sourceUnrecorded: "Not recorded",
      triggerCron: "Cron · {expr}",
      triggerInterval: "Every {n} min",
      triggerWatch: "Watch · {path}",
      triggerUnknown: "—",
      ageNow: "now",
      minutesAgo: "{n}m",
      hoursAgo: "{n}h",
      daysAgo: "{n}d",
      durationSeconds: "{s}s",
      durationMinutes: "{n}m",
      readFailed: "Could not read runs. Try again.",
    },
    zh: {
      eyebrow: "运行活动",
      scope: "运行",
      searchPlaceholder: "搜索任务",
      searchLabel: "搜索任务",
      clearSearch: "清除搜索",
      filterAll: "全部",
      filterOk: "成功",
      filterFailed: "失败",
      outcomeGroup: "结果",
      liveTitle: "正在运行",
      readOnly: "只读 · 调度器实时同步",
      openAipa: "打开 AIPA",
      emptyTitle: "还没有运行记录",
      emptySub: "定时任务运行结束后会出现在这里。",
      noMatches: "没有匹配的运行",
      noMatchesSub: "换个任务名或结果试试。",
      back: "返回",
      idLabel: "任务 ID",
      triggerLabel: "触发方式",
      outcomeLabel: "结果",
      durationLabel: "耗时",
      summaryTitle: "记录的摘要",
      noSummary: "这次运行没有记录摘要。",
      statusSuccess: "成功",
      statusError: "失败",
      statusSkipped: "已跳过",
      statusRunning: "运行中",
      sourceManual: "手动",
      sourceScheduled: "定时",
      sourceWatch: "文件变更",
      sourceChain: "链式",
      sourceUnrecorded: "未记录",
      triggerCron: "定时 · {expr}",
      triggerInterval: "每 {n} 分钟",
      triggerWatch: "监听 · {path}",
      triggerUnknown: "—",
      ageNow: "刚刚",
      minutesAgo: "{n} 分",
      hoursAgo: "{n} 小时",
      daysAgo: "{n} 天",
      durationSeconds: "{s} 秒",
      durationMinutes: "{n} 分钟",
      readFailed: "没能读取运行记录，请重试。",
    },
    ko: {
      eyebrow: "실행 기록",
      scope: "실행",
      searchPlaceholder: "작업 검색",
      searchLabel: "작업 검색",
      clearSearch: "검색 지우기",
      filterAll: "전체",
      filterOk: "성공",
      filterFailed: "실패",
      outcomeGroup: "결과",
      liveTitle: "지금 실행 중",
      readOnly: "읽기 전용 · 스케줄러 실시간",
      openAipa: "AIPA 열기",
      emptyTitle: "아직 실행 기록이 없습니다",
      emptySub: "예약 작업이 끝나면 여기에 표시됩니다.",
      noMatches: "일치하는 실행이 없습니다",
      noMatchesSub: "다른 작업 이름이나 결과를 시도해 보세요.",
      back: "뒤로",
      idLabel: "작업 ID",
      triggerLabel: "트리거",
      outcomeLabel: "결과",
      durationLabel: "소요 시간",
      summaryTitle: "기록된 요약",
      noSummary: "기록된 요약이 없습니다.",
      statusSuccess: "성공",
      statusError: "실패",
      statusSkipped: "건너뜀",
      statusRunning: "실행 중",
      sourceManual: "수동",
      sourceScheduled: "예약",
      sourceWatch: "파일 변경",
      sourceChain: "연쇄",
      sourceUnrecorded: "기록 없음",
      triggerCron: "예약 · {expr}",
      triggerInterval: "{n}분마다",
      triggerWatch: "감시 · {path}",
      triggerUnknown: "—",
      ageNow: "방금",
      minutesAgo: "{n}분",
      hoursAgo: "{n}시간",
      daysAgo: "{n}일",
      durationSeconds: "{s}초",
      durationMinutes: "{n}분",
      readFailed: "실행 기록을 읽지 못했습니다. 다시 시도하세요.",
    },
  };

  var RUN_STATUSES = { success: true, error: true, skipped: true };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-run-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.runPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var outcomeFilter = sh.getElementById("outcomeFilter");
    var outcomeButtons = Array.prototype.slice.call(outcomeFilter.querySelectorAll(".seg"));
    var liveEl = sh.getElementById("live");
    var liveTitleEl = sh.getElementById("liveTitle");
    var liveListEl = sh.getElementById("liveList");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var openAipaBtn = sh.getElementById("openAipaBtn");

    var state = {
      jobs: [],
      runs: [],
      query: "",
      outcome: "all",
      selectedKey: "",
      booted: false,
      closing: false,
      loading: false,
      loadToken: 0,
      reloadTimer: null,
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
    // `automation:list` and `automation:runActivity` are another process's
    // data. Only the fields this page paints are kept; a record without a job
    // id or a start time is not a row.
    function normalizeTrigger(raw) {
      if (!raw || typeof raw !== "object") return { kind: "unknown" };
      if (raw.kind === "cron" && typeof raw.expr === "string" && raw.expr) {
        return { kind: "cron", expr: raw.expr };
      }
      if (raw.kind === "interval" && typeof raw.minutes === "number" && isFinite(raw.minutes)) {
        return { kind: "interval", minutes: Math.max(1, Math.floor(raw.minutes)) };
      }
      if (raw.kind === "watch" && typeof raw.path === "string" && raw.path) {
        return { kind: "watch", path: raw.path };
      }
      return { kind: "unknown" };
    }
    function normalizeJob(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      var status = raw.lastStatus;
      return {
        id: raw.id,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : raw.id,
        running: raw.running === true,
        lastStatus: status === "success" || status === "error" || status === "skipped" || status === "running"
          ? status : null,
        lastRunAt: typeof raw.lastRunAt === "number" && isFinite(raw.lastRunAt) ? raw.lastRunAt : 0,
        trigger: normalizeTrigger(raw.trigger),
      };
    }
    function normalizeSource(raw) {
      return raw === "manual" || raw === "scheduled" || raw === "watch" || raw === "chain" ? raw : "";
    }
    function normalizeRun(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.jobId !== "string" || !raw.jobId) return null;
      var run = raw.run;
      if (!run || typeof run !== "object") return null;
      // A record is written only after an outcome. A `running` value here is
      // not a finished row: the live block above is the one place that says
      // "running", so it is dropped rather than painted as a failure.
      if (!RUN_STATUSES[run.status]) return null;
      if (typeof run.startedAt !== "number" || !isFinite(run.startedAt) || run.startedAt <= 0) return null;
      return {
        jobId: raw.jobId,
        jobName: typeof raw.jobName === "string" && raw.jobName.trim() ? raw.jobName.trim() : raw.jobId,
        status: run.status,
        startedAt: run.startedAt,
        durationMs: typeof run.durationMs === "number" && isFinite(run.durationMs) && run.durationMs >= 0
          ? run.durationMs : null,
        error: typeof run.error === "string" && run.error ? run.error : "",
        source: normalizeSource(run.source),
        key: "",
      };
    }
    function adoptJobs(raw) {
      var list = raw && typeof raw === "object" && Array.isArray(raw.jobs) ? raw.jobs : asArray(raw);
      state.jobs = list.map(normalizeJob).filter(function (job) { return job !== null; });
    }
    function adoptRuns(raw) {
      var list = raw && typeof raw === "object" && Array.isArray(raw.rows) ? raw.rows : asArray(raw);
      var rows = list.map(normalizeRun).filter(function (row) { return row !== null; });
      rows.sort(function (a, b) {
        if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt;
        return a.jobId < b.jobId ? -1 : (a.jobId > b.jobId ? 1 : 0);
      });
      // A stable key per record: selection survives a live repaint, and two
      // records that started in the same millisecond cannot overwrite each
      // other's identity.
      var lastBase = "";
      var duplicate = 0;
      for (var i = 0; i < rows.length; i++) {
        var base = rows[i].jobId + "@" + rows[i].startedAt;
        duplicate = base === lastBase ? duplicate + 1 : 0;
        lastBase = base;
        rows[i].key = duplicate ? base + "#" + duplicate : base;
      }
      state.runs = rows;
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
    function durationText(ms) {
      if (ms === null) return "";
      if (ms < 60000) {
        var seconds = ms / 1000;
        return fmt(t().durationSeconds, {
          s: seconds < 10 ? seconds.toFixed(1).replace(/\.0$/, "") : String(Math.round(seconds)),
        });
      }
      return fmt(t().durationMinutes, { n: Math.round(ms / 60000) });
    }
    function statusText(status) {
      var copy = t();
      if (status === "success") return copy.statusSuccess;
      if (status === "skipped") return copy.statusSkipped;
      if (status === "running") return copy.statusRunning;
      return copy.statusError;
    }
    function statusClass(status) {
      if (status === "success") return "is-ok";
      if (status === "skipped") return "is-skipped";
      return "is-failed";
    }
    function sourceText(source) {
      var copy = t();
      if (source === "manual") return copy.sourceManual;
      if (source === "scheduled") return copy.sourceScheduled;
      if (source === "watch") return copy.sourceWatch;
      if (source === "chain") return copy.sourceChain;
      return copy.sourceUnrecorded;
    }
    function triggerText(trigger) {
      var copy = t();
      if (!trigger || trigger.kind === "unknown") return copy.triggerUnknown;
      if (trigger.kind === "cron") return fmt(copy.triggerCron, { expr: trigger.expr });
      if (trigger.kind === "interval") return fmt(copy.triggerInterval, { n: trigger.minutes });
      return fmt(copy.triggerWatch, { path: trigger.path });
    }

    // ── Filtering ────────────────────────────────────────────────────────────
    function jobMatches(job) {
      return !state.query || job.name.toLowerCase().indexOf(state.query.toLowerCase()) !== -1;
    }
    function runMatches(row) {
      if (state.query && row.jobName.toLowerCase().indexOf(state.query.toLowerCase()) === -1) return false;
      if (state.outcome === "ok") return row.status === "success";
      if (state.outcome === "failed") return row.status === "error";
      return true;
    }
    function runningJobs() {
      return state.jobs.filter(function (job) { return job.running && jobMatches(job); })
        .sort(function (a, b) {
          if (a.lastRunAt !== b.lastRunAt) return a.lastRunAt - b.lastRunAt;
          return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
        });
    }
    function visibleRuns() {
      return state.runs.filter(runMatches);
    }
    function jobById(id) {
      for (var i = 0; i < state.jobs.length; i++) {
        if (state.jobs[i].id === id) return state.jobs[i];
      }
      return null;
    }
    function runByKey(key) {
      for (var i = 0; i < state.runs.length; i++) {
        if (state.runs[i].key === key) return state.runs[i];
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

    function paintChrome(runs) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(runs.length);
      countEl.setAttribute("data-zero", runs.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      outcomeFilter.setAttribute("aria-label", copy.outcomeGroup);
      outcomeButtons[0].textContent = copy.filterAll;
      outcomeButtons[1].textContent = copy.filterOk;
      outcomeButtons[2].textContent = copy.filterFailed;
      for (var i = 0; i < outcomeButtons.length; i++) {
        var active = outcomeButtons[i].dataset.outcome === state.outcome;
        outcomeButtons[i].classList.toggle("is-active", active);
        outcomeButtons[i].setAttribute("aria-pressed", active ? "true" : "false");
      }
      liveTitleEl.textContent = copy.liveTitle;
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

    function makeLiveRow(job) {
      var copy = t();
      var row = document.createElement("div");
      row.className = "live-row";
      row.setAttribute("role", "listitem");
      row.dataset.id = job.id;
      var dot = document.createElement("span");
      dot.className = "live-dot";
      dot.setAttribute("aria-hidden", "true");
      row.appendChild(dot);
      var body = document.createElement("span");
      body.className = "live-body";
      var name = document.createElement("span");
      name.className = "live-name";
      name.textContent = job.name;
      body.appendChild(name);
      var meta = document.createElement("span");
      meta.className = "live-meta";
      var age = relativeAge(job.lastRunAt);
      if (age) meta.appendChild(document.createTextNode(age));
      if (age) appendSep(meta);
      var status = document.createElement("span");
      // This block only ever holds jobs whose live `running` flag is true, so
      // the status word is the live fact, not a possibly stale last outcome.
      status.textContent = statusText("running");
      meta.appendChild(status);
      body.appendChild(meta);
      row.appendChild(body);
      return row;
    }

    function appendSep(parent) {
      var sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      parent.appendChild(sep);
    }

    function makeRow(row) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.id = row.key;
      btn.setAttribute("aria-label", row.jobName + " · " + statusText(row.status));

      var rail = document.createElement("span");
      rail.className = "row-rail " + statusClass(row.status);
      rail.setAttribute("aria-hidden", "true");
      btn.appendChild(rail);

      var body = document.createElement("span");
      body.className = "row-body";

      var title = document.createElement("span");
      title.className = "title";
      title.textContent = row.jobName;
      body.appendChild(title);

      var meta = document.createElement("span");
      meta.className = "meta";
      var when = document.createElement("span");
      when.textContent = relativeAge(row.startedAt) || formatWhen(row.startedAt);
      meta.appendChild(when);
      appendSep(meta);
      var outcome = document.createElement("span");
      outcome.className = "outcome " + statusClass(row.status);
      outcome.textContent = statusText(row.status);
      meta.appendChild(outcome);
      var duration = durationText(row.durationMs);
      if (duration) {
        appendSep(meta);
        var dur = document.createElement("span");
        dur.textContent = duration;
        meta.appendChild(dur);
      }
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(row.key);
      });
      return btn;
    }

    function paintLive() {
      var jobs = runningJobs();
      liveListEl.textContent = "";
      if (!jobs.length) {
        liveEl.hidden = true;
        return;
      }
      liveEl.hidden = false;
      for (var i = 0; i < jobs.length; i++) liveListEl.appendChild(makeLiveRow(jobs[i]));
    }

    function paintList() {
      var runs = visibleRuns();
      listEl.textContent = "";
      emptyEl.textContent = "";
      detailEl.textContent = "";
      listEl.hidden = false;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      paintLive();
      paintChrome(runs);

      if (!runs.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query || state.outcome !== "all" ? "search" : "empty"));
        reportHeight();
        return;
      }
      for (var i = 0; i < runs.length; i++) listEl.appendChild(makeRow(runs[i]));
      reportHeight();
    }

    function detailField(labelText, valueText, className) {
      var field = document.createElement("div");
      field.className = "detail-field";
      var label = document.createElement("span");
      label.className = "detail-field-label";
      label.textContent = labelText;
      var value = document.createElement("span");
      value.className = "detail-field-value" + (className ? " " + className : "");
      value.textContent = valueText;
      field.appendChild(label);
      field.appendChild(value);
      return field;
    }

    function paintDetail(row) {
      var copy = t();
      var job = jobById(row.jobId);
      liveEl.hidden = true;
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";
      paintChrome(visibleRuns());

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
      badge.className = "detail-badge " + statusClass(row.status);
      badge.textContent = statusText(row.status);
      head.appendChild(back);
      head.appendChild(badge);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = row.jobName;
      detailEl.appendChild(title);

      var meta = document.createElement("div");
      meta.className = "detail-meta";
      var when = document.createElement("span");
      when.textContent = formatWhen(row.startedAt);
      meta.appendChild(when);
      appendSep(meta);
      var source = document.createElement("span");
      source.textContent = sourceText(row.source);
      meta.appendChild(source);
      detailEl.appendChild(meta);

      var idLine = document.createElement("div");
      idLine.className = "detail-id";
      var idLabel = document.createElement("span");
      idLabel.className = "detail-id-label";
      idLabel.textContent = copy.idLabel;
      var idValue = document.createElement("code");
      idValue.className = "detail-id-value";
      idValue.textContent = row.jobId;
      idLine.appendChild(idLabel);
      idLine.appendChild(idValue);
      detailEl.appendChild(idLine);

      var fields = document.createElement("div");
      fields.className = "detail-fields";
      fields.appendChild(detailField(copy.triggerLabel, job ? triggerText(job.trigger) : copy.triggerUnknown));
      fields.appendChild(detailField(copy.outcomeLabel, statusText(row.status), statusClass(row.status)));
      fields.appendChild(detailField(copy.durationLabel, durationText(row.durationMs) || "—"));
      detailEl.appendChild(fields);

      var section = document.createElement("section");
      section.className = "section";
      var headLine = document.createElement("h3");
      headLine.className = "section-title";
      headLine.textContent = copy.summaryTitle;
      section.appendChild(headLine);
      var summary = document.createElement("pre");
      summary.className = row.error ? "summary" : "summary is-empty";
      summary.textContent = row.error || copy.noSummary;
      section.appendChild(summary);
      detailEl.appendChild(section);

      reportHeight();
    }

    function render() {
      var selected = state.selectedKey ? runByKey(state.selectedKey) : null;
      if (state.selectedKey && !selected) state.selectedKey = "";
      if (selected) paintDetail(selected);
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function goBackToList() {
      var keep = state.selectedKey;
      state.selectedKey = "";
      render();
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectRow(key) {
      if (!key) return;
      state.selectedKey = key;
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
    function snapshotScroll() {
      return {
        list: listEl.scrollTop,
        live: liveListEl.scrollTop,
        detail: detailEl.scrollTop,
      };
    }
    function restoreScroll(snap) {
      if (!snap) return;
      requestAnimationFrame(function () {
        if (state.closing) return;
        listEl.scrollTop = snap.list;
        liveListEl.scrollTop = snap.live;
        detailEl.scrollTop = snap.detail;
      });
    }

    function reload(preserve) {
      if (state.closing || !api) {
        adoptJobs(null);
        adoptRuns(null);
        render();
        if (preserve) restoreScroll(preserve);
        return;
      }
      var token = ++state.loadToken;
      var snap = preserve === true ? snapshotScroll() : null;
      state.loading = true;
      var jobsRead = typeof api.loadJobs === "function"
        ? Promise.resolve(api.loadJobs()).catch(function () { return null; })
        : Promise.resolve(null);
      var runsRead = typeof api.loadRunActivity === "function"
        ? Promise.resolve(api.loadRunActivity()).catch(function () { return null; })
        : Promise.resolve(null);
      Promise.all([jobsRead, runsRead]).then(function (result) {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        var jobsFailed = result[0] === null;
        var runsFailed = result[1] === null;
        adoptJobs(result[0]);
        adoptRuns(result[1]);
        if (runsFailed) showStatus(t().readFailed, true);
        else if (state.statusText === t().readFailed) clearStatus();
        render();
        if (snap) restoreScroll(snap);
        // A failed jobs read must not hide remembered runs: the rows still
        // paint, and the footer says the live block could not be refreshed.
        if (jobsFailed && !runsFailed) showStatus(t().readFailed, true);
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        adoptJobs(null);
        adoptRuns(null);
        showStatus(t().readFailed, true);
        render();
        if (snap) restoreScroll(snap);
      });
    }

    // The push carries no payload: it is only a signal to re-read the same two
    // channels. A short debounce coalesces a run's start/finish burst.
    function scheduleReload() {
      if (state.closing) return;
      if (state.reloadTimer) clearTimeout(state.reloadTimer);
      state.reloadTimer = setTimeout(function () {
        state.reloadTimer = null;
        reload(true);
      }, 120);
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var hiddenByScroll = 0;
        [listEl, detailEl, liveEl.hidden ? null : liveListEl].forEach(function (el) {
          if (!el || el.hidden) return;
          hiddenByScroll += Math.max(0, el.scrollHeight - el.clientHeight);
        });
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
      state.selectedKey = "";
      render();
    }
    function selectOutcome(outcome) {
      state.outcome = outcome;
      state.selectedKey = "";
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
    for (var b = 0; b < outcomeButtons.length; b++) {
      outcomeButtons[b].addEventListener("click", function (event) {
        event.preventDefault();
        selectOutcome(event.currentTarget.dataset.outcome || "all");
      });
    }
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
      }
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    liveListEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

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
    var unsubscribe = null;
    if (api && typeof api.onUpdate === "function") {
      try { unsubscribe = api.onUpdate(scheduleReload); } catch (err) { unsubscribe = null; }
    }
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    window.addEventListener("resize", reportHeight);

    function destroy() {
      state.closing = true;
      if (unsubscribe) {
        try { unsubscribe(); } catch (err) { /* gone */ }
        unsubscribe = null;
      }
      if (state.reloadTimer) {
        clearTimeout(state.reloadTimer);
        state.reloadTimer = null;
      }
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
      reload(false);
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

  window.PetRunPanel = {
    available: true,
    mount: mount,
  };
})();
