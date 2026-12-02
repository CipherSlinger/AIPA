/**
 * pet-workflows-panel.js — the read-only Workflows page, hosted in the pet menu.
 *
 * The seventh row of the AIPA pages ring. It paints the same list AIPA's own
 * Workflows page paints, read through the existing `prefs:get('workflows')`
 * call the renderer's workflow list uses. Nothing here writes: this module and
 * its preload surface have no prefs:set, config:write or editor channel at all.
 * "Edit in AIPA" is the only door out, and it focuses the main window where
 * every edit lives.
 *
 * It follows the other guests: a shadow tree, the menu's tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to return to its ring.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Workflows">
    <header class="head">
      <span class="eyebrow" id="eyebrow">WORKFLOWS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search workflows" placeholder="Search workflows" title="Search workflows" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="sortControl" role="group" aria-label="Sort">
        <button class="seg is-active" type="button" data-sort="updated" aria-pressed="true"></button>
        <button class="seg" type="button" data-sort="runs" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="editBtn" type="button">Edit in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "WORKFLOWS",
      scope: "WORKFLOWS",
      sortGroup: "Sort",
      sortUpdated: "Updated",
      sortRuns: "Most run",
      searchPlaceholder: "Search workflows",
      searchLabel: "Search workflows",
      clearSearch: "Clear search",
      readOnly: "Read-only · edit in AIPA",
      edit: "Edit in AIPA",
      back: "Back",
      detailBadge: "WORKFLOW",
      stepsTitle: "STEPS",
      emptyTitle: "No workflows yet",
      emptySub: "Workflows kept in AIPA appear here.",
      noMatches: "No matching workflows",
      noMatchesSub: "Try a shorter search.",
      noSteps: "This workflow has no steps.",
      noInstruction: "No instruction.",
      stepLabel: "Step {n}",
      conditionLead: "If",
      stepsOne: "{n} step",
      stepsMany: "{n} steps",
      runsNone: "Never run",
      runsOne: "{n} run",
      runsMany: "{n} runs",
      ageNow: "just now",
      minutesAgo: "{n}m ago",
      hoursAgo: "{n}h ago",
      daysAgo: "{n}d ago",
      typeCondition: "CONDITION",
      typeParallel: "PARALLEL",
      typeNote: "NOTE",
      editFailed: "Could not open AIPA. Try again.",
    },
    zh: {
      eyebrow: "工作流",
      scope: "工作流",
      sortGroup: "排序",
      sortUpdated: "最近更新",
      sortRuns: "运行最多",
      searchPlaceholder: "搜索工作流",
      searchLabel: "搜索工作流",
      clearSearch: "清除搜索",
      readOnly: "只读 · 在 AIPA 中编辑",
      edit: "在 AIPA 中编辑",
      back: "返回",
      detailBadge: "工作流",
      stepsTitle: "步骤",
      emptyTitle: "还没有工作流",
      emptySub: "保存在 AIPA 中的工作流会出现在这里。",
      noMatches: "没有匹配的工作流",
      noMatchesSub: "换个更短的词试试。",
      noSteps: "这个工作流没有步骤。",
      noInstruction: "没有指令。",
      stepLabel: "步骤 {n}",
      conditionLead: "条件",
      stepsOne: "{n} 个步骤",
      stepsMany: "{n} 个步骤",
      runsNone: "尚未运行",
      runsOne: "运行 {n} 次",
      runsMany: "运行 {n} 次",
      ageNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
      typeCondition: "条件",
      typeParallel: "并行",
      typeNote: "备注",
      editFailed: "无法打开 AIPA，请重试。",
    },
    ko: {
      eyebrow: "워크플로",
      scope: "워크플로",
      sortGroup: "정렬",
      sortUpdated: "최근 업데이트",
      sortRuns: "많이 실행",
      searchPlaceholder: "워크플로 검색",
      searchLabel: "워크플로 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 · AIPA에서 편집",
      edit: "AIPA에서 편집",
      back: "뒤로",
      detailBadge: "워크플로",
      stepsTitle: "단계",
      emptyTitle: "아직 워크플로가 없습니다",
      emptySub: "AIPA에 보관된 워크플로가 여기에 표시됩니다.",
      noMatches: "일치하는 워크플로가 없습니다",
      noMatchesSub: "더 짧은 검색어를 시도하세요.",
      noSteps: "이 워크플로에는 단계가 없습니다.",
      noInstruction: "지시가 없습니다.",
      stepLabel: "{n}단계",
      conditionLead: "조건",
      stepsOne: "{n}단계",
      stepsMany: "{n}단계",
      runsNone: "실행 안 함",
      runsOne: "{n}회 실행",
      runsMany: "{n}회 실행",
      ageNow: "방금 전",
      minutesAgo: "{n}분 전",
      hoursAgo: "{n}시간 전",
      daysAgo: "{n}일 전",
      typeCondition: "조건",
      typeParallel: "병렬",
      typeNote: "노트",
      editFailed: "AIPA를 열지 못했습니다. 다시 시도하세요.",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-workflows-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.workflowsPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var sortControl = sh.getElementById("sortControl");
    var sortButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg"));
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var editBtn = sh.getElementById("editBtn");

    var state = {
      rows: [],
      query: "",
      sort: "updated",
      selected: null,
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
    // The preference is another process's data; every field is held to the
    // shape the panel is allowed to paint. Nothing is inferred: a missing
    // description stays empty, and a step without a prompt stays quiet.
    function normalizeStep(raw) {
      if (!raw || typeof raw !== "object") return null;
      var title = typeof raw.title === "string" ? raw.title.trim() : "";
      var prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
      var nodeType = raw.nodeType === "condition" || raw.nodeType === "parallel" || raw.nodeType === "note"
        ? raw.nodeType
        : "prompt";
      var condition = typeof raw.condition === "string" ? raw.condition.trim() : "";
      var branches = asArray(raw.branches).map(function (branch) {
        if (!branch || typeof branch !== "object") return null;
        var label = typeof branch.label === "string" ? branch.label.trim() : "";
        var branchPrompt = typeof branch.prompt === "string" ? branch.prompt.trim() : "";
        if (!label && !branchPrompt) return null;
        return { label: label, prompt: branchPrompt };
      }).filter(function (branch) { return branch !== null; });
      var parallelPrompts = asArray(raw.parallelPrompts).map(function (entry) {
        return typeof entry === "string" ? entry.trim() : "";
      }).filter(function (entry) { return !!entry; });
      if (!title && !prompt && !condition && !branches.length && !parallelPrompts.length) return null;
      return {
        title: title,
        prompt: prompt,
        nodeType: nodeType,
        condition: condition,
        branches: branches,
        parallelPrompts: parallelPrompts,
      };
    }
    function normalizeRow(raw) {
      if (!raw || typeof raw !== "object") return null;
      var name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (!name) return null;
      var updatedAt = typeof raw.updatedAt === "number" && isFinite(raw.updatedAt)
        ? raw.updatedAt
        : (typeof raw.createdAt === "number" && isFinite(raw.createdAt) ? raw.createdAt : 0);
      return {
        name: name,
        description: typeof raw.description === "string" ? raw.description.trim() : "",
        icon: typeof raw.icon === "string" ? raw.icon.trim() : "",
        steps: asArray(raw.steps).map(normalizeStep).filter(function (step) { return step !== null; }),
        runCount: typeof raw.runCount === "number" && isFinite(raw.runCount) && raw.runCount > 0
          ? Math.floor(raw.runCount)
          : 0,
        updatedAt: updatedAt,
      };
    }
    function adopt(rows) {
      state.rows = asArray(rows).map(normalizeRow).filter(function (row) { return row !== null; });
    }

    // ── Formatting ───────────────────────────────────────────────────────────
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
    function stepsText(n) {
      return n === 1 ? fmt(t().stepsOne, { n: n }) : fmt(t().stepsMany, { n: n });
    }
    function runsText(n) {
      if (n <= 0) return t().runsNone;
      return n === 1 ? fmt(t().runsOne, { n: n }) : fmt(t().runsMany, { n: n });
    }
    function typeText(nodeType) {
      if (nodeType === "condition") return t().typeCondition;
      if (nodeType === "parallel") return t().typeParallel;
      if (nodeType === "note") return t().typeNote;
      return "";
    }

    // ── Filtering and sorting ────────────────────────────────────────────────
    // Search reads the name and the one-line description, as the contract says;
    // it does not walk the steps. The default order is most recently updated;
    // "Most run" keeps the updated order as its tie-break so equal counts never
    // shuffle between paints.
    function visibleRows() {
      var q = state.query.toLowerCase();
      var rows = state.rows.filter(function (row) {
        if (!q) return true;
        return row.name.toLowerCase().indexOf(q) !== -1 ||
          row.description.toLowerCase().indexOf(q) !== -1;
      });
      rows.sort(function (a, b) {
        if (state.sort === "runs" && a.runCount !== b.runCount) return b.runCount - a.runCount;
        if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
        var byName = a.name.localeCompare(b.name);
        if (byName !== 0) return byName;
        return a.description.localeCompare(b.description);
      });
      return rows;
    }

    // ── Rendering ──────────��─────────────────────────────────────────────────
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
      sortControl.setAttribute("aria-label", copy.sortGroup);
      for (var i = 0; i < sortButtons.length; i++) {
        var btn = sortButtons[i];
        var isUpdated = btn.dataset.sort === "updated";
        btn.textContent = isUpdated ? copy.sortUpdated : copy.sortRuns;
        var active = btn.dataset.sort === state.sort;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      footNoteEl.textContent = state.statusText || copy.readOnly;
      footNoteEl.classList.toggle("is-error", state.statusError);
      editBtn.textContent = copy.edit;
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

    function appendSep(parent) {
      var sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      parent.appendChild(sep);
    }

    function makeRow(row, index) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row";
      btn.dataset.index = String(index);
      btn.setAttribute("aria-label", row.name);

      var body = document.createElement("span");
      body.className = "row-body";

      var titleLine = document.createElement("span");
      titleLine.className = "title-line";
      if (row.icon) {
        var icon = document.createElement("span");
        icon.className = "row-icon";
        icon.textContent = row.icon;
        icon.setAttribute("aria-hidden", "true");
        titleLine.appendChild(icon);
      }
      var title = document.createElement("span");
      title.className = "title";
      title.textContent = row.name;
      titleLine.appendChild(title);
      body.appendChild(titleLine);

      if (row.description) {
        var description = document.createElement("span");
        description.className = "description";
        description.textContent = row.description;
        body.appendChild(description);
      }

      var meta = document.createElement("span");
      meta.className = "meta";
      var steps = document.createElement("span");
      steps.className = "stat";
      steps.textContent = stepsText(row.steps.length);
      meta.appendChild(steps);
      appendSep(meta);
      var runs = document.createElement("span");
      runs.className = "stat";
      runs.textContent = runsText(row.runCount);
      meta.appendChild(runs);
      var age = relativeAge(row.updatedAt);
      if (age) {
        appendSep(meta);
        var ageEl = document.createElement("span");
        ageEl.className = "stat age";
        ageEl.textContent = age;
        meta.appendChild(ageEl);
      }
      body.appendChild(meta);
      btn.appendChild(body);

      btn.addEventListener("click", function (event) {
        event.preventDefault();
        selectRow(index);
      });
      return btn;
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
      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i], i));
      reportHeight();
    }

    function makeStep(step, index) {
      var copy = t();
      var li = document.createElement("li");
      li.className = "step";

      var head = document.createElement("div");
      head.className = "step-head";
      var num = document.createElement("span");
      num.className = "step-num";
      num.textContent = index < 9 ? "0" + (index + 1) : String(index + 1);
      head.appendChild(num);
      var title = document.createElement("span");
      title.className = "step-title";
      title.textContent = step.title || fmt(copy.stepLabel, { n: index + 1 });
      head.appendChild(title);
      var type = typeText(step.nodeType);
      if (type) {
        var badge = document.createElement("span");
        badge.className = "step-type";
        badge.dataset.type = step.nodeType;
        badge.textContent = type;
        head.appendChild(badge);
      }
      li.appendChild(head);

      var hasBody = false;
      if (step.prompt) {
        var prompt = document.createElement("p");
        prompt.className = "step-prompt";
        prompt.textContent = step.prompt;
        li.appendChild(prompt);
        hasBody = true;
      }
      if (step.condition) {
        var condition = document.createElement("p");
        condition.className = "step-condition";
        var lead = document.createElement("span");
        lead.className = "step-condition-lead";
        lead.textContent = copy.conditionLead + ": ";
        condition.appendChild(lead);
        condition.appendChild(document.createTextNode(step.condition));
        li.appendChild(condition);
        hasBody = true;
      }
      if (step.branches.length) {
        var branches = document.createElement("ul");
        branches.className = "step-branches";
        for (var b = 0; b < step.branches.length; b++) {
          var branch = step.branches[b];
          var item = document.createElement("li");
          item.className = "step-branch";
          if (branch.label) {
            var label = document.createElement("span");
            label.className = "branch-label";
            label.textContent = branch.label;
            item.appendChild(label);
          }
          if (branch.prompt) {
            var branchPrompt = document.createElement("span");
            branchPrompt.className = "branch-prompt";
            branchPrompt.textContent = branch.prompt;
            item.appendChild(branchPrompt);
          }
          branches.appendChild(item);
        }
        li.appendChild(branches);
        hasBody = true;
      }
      if (step.parallelPrompts.length) {
        var parallels = document.createElement("ul");
        parallels.className = "step-parallels";
        for (var p = 0; p < step.parallelPrompts.length; p++) {
          var parallel = document.createElement("li");
          parallel.className = "step-parallel";
          parallel.textContent = step.parallelPrompts[p];
          parallels.appendChild(parallel);
        }
        li.appendChild(parallels);
        hasBody = true;
      }
      if (!hasBody) {
        var quiet = document.createElement("p");
        quiet.className = "step-quiet";
        quiet.textContent = copy.noInstruction;
        li.appendChild(quiet);
      }
      return li;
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
      badge.textContent = copy.detailBadge;
      head.appendChild(back);
      head.appendChild(badge);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      if (row.icon) {
        var icon = document.createElement("span");
        icon.className = "detail-icon";
        icon.textContent = row.icon;
        icon.setAttribute("aria-hidden", "true");
        title.appendChild(icon);
      }
      title.appendChild(document.createTextNode(row.name));
      detailEl.appendChild(title);

      if (row.description) {
        var description = document.createElement("div");
        description.className = "detail-meta";
        description.textContent = row.description;
        detailEl.appendChild(description);
      }

      var stats = document.createElement("div");
      stats.className = "detail-stats";
      var steps = document.createElement("span");
      steps.textContent = stepsText(row.steps.length);
      stats.appendChild(steps);
      appendSep(stats);
      var runs = document.createElement("span");
      runs.textContent = runsText(row.runCount);
      stats.appendChild(runs);
      var age = relativeAge(row.updatedAt);
      if (age) {
        appendSep(stats);
        var ageEl = document.createElement("span");
        ageEl.textContent = age;
        stats.appendChild(ageEl);
      }
      detailEl.appendChild(stats);

      var section = document.createElement("section");
      section.className = "section";
      var sectionTitle = document.createElement("h3");
      sectionTitle.className = "section-title";
      sectionTitle.textContent = copy.stepsTitle;
      section.appendChild(sectionTitle);

      if (!row.steps.length) {
        var none = document.createElement("p");
        none.className = "no-steps";
        none.textContent = copy.noSteps;
        section.appendChild(none);
      } else {
        var stepsList = document.createElement("ol");
        stepsList.className = "steps";
        for (var i = 0; i < row.steps.length; i++) {
          stepsList.appendChild(makeStep(row.steps[i], i));
        }
        section.appendChild(stepsList);
      }
      detailEl.appendChild(section);
      reportHeight();
    }

    function render() {
      if (state.selected && state.rows.indexOf(state.selected) === -1) state.selected = null;
      if (state.selected) paintDetail(state.selected);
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
      var keep = state.selected;
      state.selected = null;
      render();
      var rows = visibleRows();
      var index = keep ? rows.indexOf(keep) : -1;
      var row = index >= 0 ? listEl.querySelector('.row[data-index="' + index + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectRow(index) {
      var rows = visibleRows();
      var row = rows[index];
      if (!row) return;
      state.selected = row;
      clearStatus();
      render();
      focusBack();
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    // One read, the same `prefs:get('workflows')` the app's own list uses. A
    // missing key and a read failure both paint the empty state; there is no
    // second source of truth to fall back to.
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
      state.selected = null;
      render();
    }
    function setSort(sort) {
      if (sort !== "updated" && sort !== "runs") return;
      if (sort === state.sort) return;
      state.sort = sort;
      state.selected = null;
      render();
      focusPanel();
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
    for (var s = 0; s < sortButtons.length; s++) {
      (function (btn) {
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          setSort(btn.dataset.sort);
        });
      })(sortButtons[s]);
    }
    editBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
      } else {
        showStatus(t().editFailed, true);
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
          selectRow(Number(active.dataset.index));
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

  window.PetWorkflowsPanel = {
    available: true,
    mount: mount,
  };
})();
