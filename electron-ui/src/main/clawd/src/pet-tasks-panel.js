/**
 * pet-tasks-panel.js — the read-only Tasks panel, hosted in the pet menu's slot.
 *
 * This is the first step of moving AIPA's main interface into the pet menu: a
 * list of the task desk and one task's record, painted from the same
 * `tasks:list` the brief and the Tasks page read. It is deliberately read-only.
 * There is no create, update, archive, delete, material, route or link call in
 * this file or its preload surface. Every gesture that would change something
 * is a hand-off: it focuses AIPA on the task (or the conversation), and AIPA's
 * own single write path does the work.
 *
 * The panel follows the four existing guests:
 *   - it lives in a shadow tree so its ids and styles cannot leak into the menu;
 *   - it reads the menu's custom-property tokens and follows `data-mode` for
 *     light/dark, not the pet's separate skins;
 *   - height reports go to the menu slot (`hostOptions.reportHeight`);
 *   - its own Escape / "close" returns to the icon column (`hostOptions.close`).
 *
 * Ordering is the brief's, not a second one: the status tiers are
 * needs_you → in_progress/assigned → ready → inbox, dated work first and
 * soonest first inside a tier, then undated work by newest activity. `done`
 * follows the desk; `archived` is behind the toggle. The task record is read
 * again whenever main says `tasks:changed`, so a change made in AIPA repaints
 * in place without losing the selection, the query or the scroll.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Tasks">
    <header class="head">
      <span class="eyebrow" id="eyebrow">TASKS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search tasks" placeholder="Search tasks" title="Search tasks" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <button class="archive-toggle" id="archiveToggle" type="button" aria-pressed="false">Archived</button>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="openTasksBtn" type="button">Open Tasks</button>
    </footer>
    <div class="status" id="status" role="status" aria-live="polite" hidden></div>
  </div>`;

  var STATUS_ORDER = {
    needs_you: 0,
    in_progress: 1,
    assigned: 1,
    ready: 2,
    inbox: 3,
    done: 4,
    archived: 5,
  };

  var STRINGS = {
    en: {
      eyebrow: "TASKS",
      scopeActive: "ACTIVE",
      scopeArchived: "ARCHIVED",
      searchPlaceholder: "Search tasks",
      searchLabel: "Search tasks",
      clearSearch: "Clear search",
      archived: "Archived",
      active: "Active",
      openTasks: "Open Tasks",
      readOnly: "Read-only · open in AIPA to change",
      emptyDesk: "Nothing on your desk",
      emptyDeskSub: "Captured and dispatched tasks land here.",
      emptyArchived: "Nothing archived",
      emptyArchivedSub: "Archived tasks stay out of the desk list.",
      noMatches: "No matching tasks",
      noMatchesSub: "Try a shorter search or another word.",
      groups: {
        needs_you: "Needs you",
        in_progress: "In progress",
        ready: "Ready",
        inbox: "Inbox",
        done: "Done",
        archived: "Archived",
      },
      statuses: {
        needs_you: "Needs you",
        in_progress: "In progress",
        assigned: "Assigned",
        ready: "Ready",
        inbox: "Inbox",
        done: "Done",
        archived: "Archived",
      },
      dueToday: "TODAY",
      dueTomorrow: "TOMORROW",
      dueLate: "{n}D LATE",
      noDue: "No due day",
      materials: "{n} materials",
      materialOne: "{n} material",
      conversations: "{n} conversations",
      conversationOne: "{n} conversation",
      ageNow: "now",
      minutesAgo: "{n}m",
      hoursAgo: "{n}h",
      daysAgo: "{n}d",
      back: "Back",
      materialsTitle: "Materials",
      noteTitle: "Note",
      conversationsTitle: "Conversations",
      spendTitle: "Spend",
      historyTitle: "History",
      noMaterials: "No materials attached.",
      noNote: "No note on this task.",
      noConversations: "No conversation has run for this task.",
      noHistory: "No history yet.",
      noUsage: "No usage recorded",
      usageUnknown: "Unknown",
      turns: "{n} turns",
      turnOne: "{n} turn",
      tokens: "{n} output tokens",
      costLabel: "Cost",
      turnsLabel: "Turns",
      tokensLabel: "Tokens",
      cost: "{amount}",
      costAtLeast: "≥{amount}",
      reveal: "Reveal folder",
      openInAipa: "Open in AIPA",
      openConversation: "Open",
      openConversationLabel: "Open conversation {id}",
      missingFolder: "This task's folder is missing.",
      folderMissingError: "The folder could not be opened.",
      purposeDispatch: "Dispatch",
      purposeFollowup: "Follow-up",
      purposeOther: "Conversation",
      eventKinds: {
        created: "Created",
        material_added: "Material added",
        material_removed: "Material removed",
        renamed: "Renamed",
        status_changed: "Status",
        due_changed: "Due day",
        repeat_changed: "Repeat",
        completed: "Completed",
        moved: "Moved",
        folder_missing: "Folder missing",
        restored: "Restored",
        routed: "Routed",
        reassigned: "Reassigned",
        session_started: "Conversation",
        from_automation: "From automation",
        imported_folder: "Imported folder",
        from_notice: "From notice",
      },
      untitled: "Untitled task",
      updated: "Updated {when}",
      dueLine: "Due {when}",
    },
    zh: {
      eyebrow: "任务",
      scopeActive: "进行中",
      scopeArchived: "已归档",
      searchPlaceholder: "搜索任务",
      searchLabel: "搜索任务",
      clearSearch: "清除搜索",
      archived: "已归档",
      active: "进行中",
      openTasks: "打开任务",
      readOnly: "只读 · 修改请到 AIPA",
      emptyDesk: "桌面上没有任务",
      emptyDeskSub: "记下的和派发的任务会出现在这里。",
      emptyArchived: "没有归档任务",
      emptyArchivedSub: "归档任务不会出现在桌面列表里。",
      noMatches: "没有匹配的任务",
      noMatchesSub: "换个更短的词试试。",
      groups: {
        needs_you: "需要你",
        in_progress: "进行中",
        ready: "就绪",
        inbox: "收件箱",
        done: "已完成",
        archived: "已归档",
      },
      statuses: {
        needs_you: "需要你",
        in_progress: "进行中",
        assigned: "已分配",
        ready: "就绪",
        inbox: "收件箱",
        done: "已完成",
        archived: "已归档",
      },
      dueToday: "今天",
      dueTomorrow: "明天",
      dueLate: "迟 {n} 天",
      noDue: "无截止日",
      materials: "{n} 个附件",
      materialOne: "{n} 个附件",
      conversations: "{n} 个会话",
      conversationOne: "{n} 个会话",
      ageNow: "刚刚",
      minutesAgo: "{n} 分",
      hoursAgo: "{n} 小时",
      daysAgo: "{n} 天",
      back: "返回",
      materialsTitle: "附件",
      noteTitle: "备注",
      conversationsTitle: "会话",
      spendTitle: "花费",
      historyTitle: "历史",
      noMaterials: "没有附件。",
      noNote: "这个任务没有备注。",
      noConversations: "这个任务还没有运行过会话。",
      noHistory: "还没有历史。",
      noUsage: "没有用量记录",
      usageUnknown: "未知",
      turns: "{n} 轮",
      turnOne: "{n} 轮",
      tokens: "{n} 个输出 token",
      costLabel: "花费",
      turnsLabel: "轮次",
      tokensLabel: "Token",
      cost: "{amount}",
      costAtLeast: "≥{amount}",
      reveal: "打开文件夹",
      openInAipa: "在 AIPA 中打开",
      openConversation: "打开",
      openConversationLabel: "打开会话 {id}",
      missingFolder: "这个任务的文件夹不见了。",
      folderMissingError: "无法打开文件夹。",
      purposeDispatch: "派发",
      purposeFollowup: "跟进",
      purposeOther: "会话",
      eventKinds: {
        created: "创建",
        material_added: "添加附件",
        material_removed: "移除附件",
        renamed: "重命名",
        status_changed: "状态",
        due_changed: "截止日",
        repeat_changed: "重复",
        completed: "完成",
        moved: "移动",
        folder_missing: "文件夹缺失",
        restored: "恢复",
        routed: "归档路由",
        reassigned: "重新分配",
        session_started: "会话",
        from_automation: "来自自动化",
        imported_folder: "导入文件夹",
        from_notice: "来自通知",
      },
      untitled: "未命名任务",
      updated: "更新于 {when}",
      dueLine: "截止 {when}",
    },
    ko: {
      eyebrow: "작업",
      scopeActive: "진행 중",
      scopeArchived: "보관됨",
      searchPlaceholder: "작업 검색",
      searchLabel: "작업 검색",
      clearSearch: "검색 지우기",
      archived: "보관됨",
      active: "진행 중",
      openTasks: "작업 열기",
      readOnly: "읽기 전용 · 변경은 AIPA에서",
      emptyDesk: "책상에 작업이 없습니다",
      emptyDeskSub: "기록하거나 배정한 작업이 여기에 표시됩니다.",
      emptyArchived: "보관된 작업이 없습니다",
      emptyArchivedSub: "보관된 작업은 책상 목록에 나오지 않습니다.",
      noMatches: "일치하는 작업이 없습니다",
      noMatchesSub: "더 짧은 검색어를 입력해 보세요.",
      groups: {
        needs_you: "확인 필요",
        in_progress: "진행 중",
        ready: "준비됨",
        inbox: "받은편지함",
        done: "완료",
        archived: "보관됨",
      },
      statuses: {
        needs_you: "확인 필요",
        in_progress: "진행 중",
        assigned: "배정됨",
        ready: "준비됨",
        inbox: "받은편지함",
        done: "완료",
        archived: "보관됨",
      },
      dueToday: "오늘",
      dueTomorrow: "내일",
      dueLate: "{n}일 지남",
      noDue: "마감일 없음",
      materials: "자료 {n}개",
      materialOne: "자료 {n}개",
      conversations: "대화 {n}개",
      conversationOne: "대화 {n}개",
      ageNow: "방금",
      minutesAgo: "{n}분",
      hoursAgo: "{n}시간",
      daysAgo: "{n}일",
      back: "뒤로",
      materialsTitle: "자료",
      noteTitle: "메모",
      conversationsTitle: "대화",
      spendTitle: "비용",
      historyTitle: "기록",
      noMaterials: "첨부된 자료가 없습니다.",
      noNote: "이 작업에는 메모가 없습니다.",
      noConversations: "이 작업에서 실행된 대화가 없습니다.",
      noHistory: "기록이 없습니다.",
      noUsage: "사용 기록 없음",
      usageUnknown: "알 수 없음",
      turns: "{n}턴",
      turnOne: "{n}턴",
      tokens: "출력 토큰 {n}개",
      costLabel: "비용",
      turnsLabel: "턴",
      tokensLabel: "토큰",
      cost: "{amount}",
      costAtLeast: "≥{amount}",
      reveal: "폴더 열기",
      openInAipa: "AIPA에서 열기",
      openConversation: "열기",
      openConversationLabel: "대화 {id} 열기",
      missingFolder: "이 작업의 폴더를 찾을 수 없습니다.",
      folderMissingError: "폴더를 열 수 없습니다.",
      purposeDispatch: "배정",
      purposeFollowup: "후속",
      purposeOther: "대화",
      eventKinds: {
        created: "생성",
        material_added: "자료 추가",
        material_removed: "자료 제거",
        renamed: "이름 변경",
        status_changed: "상태",
        due_changed: "마감일",
        repeat_changed: "반복",
        completed: "완료",
        moved: "이동",
        folder_missing: "폴더 없음",
        restored: "복원",
        routed: "분류",
        reassigned: "재배정",
        session_started: "대화",
        from_automation: "자동화에서",
        imported_folder: "폴더 가져옴",
        from_notice: "알림에서",
      },
      untitled: "제목 없는 작업",
      updated: "{when} 업데이트",
      dueLine: "마감 {when}",
    },
  };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-tasks-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.tasksPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var archiveToggle = sh.getElementById("archiveToggle");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var openTasksBtn = sh.getElementById("openTasksBtn");
    var statusEl = sh.getElementById("status");

    var state = {
      tasks: [],
      usage: {},
      query: "",
      archived: false,
      selectedId: "",
      booted: false,
      closing: false,
      loading: false,
      loadSeq: 0,
      pendingReload: false,
      heightFrame: null,
      statusTimer: null,
    };
    var observer = null;
    var unsubscribeUpdate = null;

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

    // ── Data normalization ───────────────────────────────────────────────────
    function asArray(value) { return Array.isArray(value) ? value : []; }
    function normalizeTask(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      var status = typeof raw.status === "string" && STATUS_ORDER[raw.status] !== undefined
        ? raw.status
        : "inbox";
      return {
        id: raw.id,
        title: typeof raw.title === "string" && raw.title ? raw.title : t().untitled,
        status: status,
        dueOn: typeof raw.dueOn === "string" ? raw.dueOn : "",
        departmentId: typeof raw.departmentId === "string" ? raw.departmentId : "",
        materials: asArray(raw.materials).filter(function (m) {
          return m && typeof m === "object" && typeof m.name === "string";
        }),
        sessions: asArray(raw.sessions).filter(function (s) {
          return s && typeof s === "object" && typeof s.sessionId === "string" && s.sessionId;
        }),
        history: asArray(raw.history).filter(function (e) {
          return e && typeof e === "object" && typeof e.kind === "string";
        }),
        updatedAt: typeof raw.updatedAt === "number" && isFinite(raw.updatedAt) ? raw.updatedAt : 0,
        createdAt: typeof raw.createdAt === "number" && isFinite(raw.createdAt) ? raw.createdAt : 0,
        missing: raw.missing === true,
      };
    }
    function normalizeUsage(rows) {
      var map = {};
      var list = asArray(rows);
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || typeof row.sessionId !== "string" || !row.sessionId) continue;
        map[row.sessionId] = {
          sessionId: row.sessionId,
          turns: typeof row.turns === "number" && isFinite(row.turns) ? row.turns : 0,
          outputTokens: typeof row.outputTokens === "number" && isFinite(row.outputTokens) ? row.outputTokens : 0,
          costUsd: typeof row.costUsd === "number" && isFinite(row.costUsd) ? row.costUsd : null,
        };
      }
      return map;
    }
    function adopt(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var tasks = asArray(data.tasks).map(normalizeTask).filter(function (task) { return task !== null; });
      state.tasks = tasks;
      state.usage = normalizeUsage(data.usage);
    }

    // ── Dates and numbers ────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function localDayKey(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }
    function todayKey() { return localDayKey(new Date()); }
    function parseDay(value) {
      var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === "string" ? value : "");
      if (!match) return null;
      var y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
      var probe = new Date(Date.UTC(y, m - 1, d));
      if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
      return { y: y, m: m, d: d };
    }
    function dayDiff(dueOn, today) {
      var a = parseDay(dueOn);
      var b = parseDay(today);
      if (!a || !b) return null;
      var ua = Date.UTC(a.y, a.m - 1, a.d);
      var ub = Date.UTC(b.y, b.m - 1, b.d);
      return Math.round((ua - ub) / 86400000);
    }
    function shortDate(dueOn) {
      var parsed = parseDay(dueOn);
      if (!parsed) return dueOn;
      var today = parseDay(todayKey());
      if (!today) return dueOn;
      if (parsed.y === today.y) return pad2(parsed.m) + "/" + pad2(parsed.d);
      return parsed.y + "/" + pad2(parsed.m) + "/" + pad2(parsed.d);
    }
    function dueMarker(dueOn) {
      if (!dueOn || !parseDay(dueOn)) return { text: t().noDue, warn: false, none: true };
      var days = dayDiff(dueOn, todayKey());
      if (days === null) return { text: t().noDue, warn: false, none: true };
      if (days < 0) return { text: fmt(t().dueLate, { n: -days }), warn: true, none: false };
      if (days === 0) return { text: t().dueToday, warn: true, none: false };
      if (days === 1) return { text: t().dueTomorrow, warn: false, none: false };
      return { text: shortDate(dueOn), warn: false, none: false };
    }
    function relativeAge(updatedAt) {
      if (!updatedAt) return "";
      var delta = Date.now() - updatedAt;
      if (delta < 60000) return t().ageNow;
      var mins = Math.floor(delta / 60000);
      if (mins < 60) return fmt(t().minutesAgo, { n: mins });
      var hours = Math.floor(mins / 60);
      if (hours < 24) return fmt(t().hoursAgo, { n: hours });
      return fmt(t().daysAgo, { n: Math.floor(hours / 24) });
    }
    function formatBytes(size) {
      var n = typeof size === "number" && isFinite(size) && size >= 0 ? size : 0;
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
      if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
      return (n / (1024 * 1024 * 1024)).toFixed(1) + " GB";
    }
    function formatTokens(n) {
      if (typeof n !== "number" || !isFinite(n) || n <= 0) return "0";
      if (n < 1000) return String(Math.round(n));
      if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + "k";
      return (n / 1000000).toFixed(1) + "M";
    }
    function formatUsd(n) {
      if (typeof n !== "number" || !isFinite(n)) return "";
      return "$" + n.toFixed(2);
    }
    function formatWhen(ms) {
      if (!ms) return "";
      var date = new Date(ms);
      return localDayKey(date) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }

    // ── Ordering (the brief's order, extended with done) ─────────────────────
    function rank(task) {
      var value = STATUS_ORDER[task.status];
      return value === undefined ? 99 : value;
    }
    function compareDesk(a, b) {
      var ar = rank(a), br = rank(b);
      if (ar !== br) return ar - br;
      if (a.dueOn && b.dueOn) {
        if (a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      }
      if (a.dueOn) return -1;
      if (b.dueOn) return 1;
      return b.updatedAt - a.updatedAt;
    }
    function matches(task, query) {
      if (!query) return true;
      var q = query.toLowerCase();
      if (task.title.toLowerCase().indexOf(q) !== -1) return true;
      if ((t().statuses[task.status] || task.status).toLowerCase().indexOf(q) !== -1) return true;
      if (task.dueOn && task.dueOn.indexOf(q) !== -1) return true;
      for (var i = 0; i < task.materials.length; i++) {
        if (task.materials[i].name.toLowerCase().indexOf(q) !== -1) return true;
      }
      return false;
    }
    function visibleTasks() {
      var list = state.tasks.filter(function (task) {
        if (state.archived) return task.status === "archived";
        return task.status !== "archived";
      });
      return list.filter(function (task) { return matches(task, state.query); }).sort(
        state.archived
          ? function (a, b) { return b.updatedAt - a.updatedAt; }
          : compareDesk
      );
    }
    function groupsFor(tasks) {
      if (state.archived) {
        return tasks.length ? [{ key: "archived", label: t().groups.archived, tasks: tasks }] : [];
      }
      var buckets = [
        { key: "needs_you", label: t().groups.needs_you, tasks: [] },
        { key: "in_progress", label: t().groups.in_progress, tasks: [] },
        { key: "ready", label: t().groups.ready, tasks: [] },
        { key: "inbox", label: t().groups.inbox, tasks: [] },
        { key: "done", label: t().groups.done, tasks: [] },
      ];
      for (var i = 0; i < tasks.length; i++) {
        var task = tasks[i];
        var bucket = task.status === "assigned" ? buckets[1]
          : task.status === "in_progress" ? buckets[1]
          : task.status === "needs_you" ? buckets[0]
          : task.status === "ready" ? buckets[2]
          : task.status === "inbox" ? buckets[3]
          : buckets[4];
        bucket.tasks.push(task);
      }
      return buckets.filter(function (bucket) { return bucket.tasks.length > 0; });
    }

    // ── Focus and scroll preservation ────────────────────────────────────────
    function scrollSnapshot() {
      return {
        list: listEl.scrollTop || 0,
        detail: detailEl.scrollTop || 0,
      };
    }
    function restoreScroll(snapshot) {
      if (!snapshot) return;
      if (!listEl.hidden) {
        try { listEl.scrollTop = snapshot.list; } catch (err) { /* gone */ }
      }
      if (!detailEl.hidden) {
        try { detailEl.scrollTop = snapshot.detail; } catch (err) { /* gone */ }
      }
    }
    function focusSnapshot() {
      var active = null;
      try { active = sh.activeElement; } catch (err) { active = null; }
      if (!active) return null;
      if (active.id) return { id: active.id };
      if (active.dataset && active.dataset.session) return { session: active.dataset.session };
      if (active.classList && active.classList.contains("row") && active.dataset.id) {
        return { row: active.dataset.id };
      }
      return null;
    }
    function restoreFocus(snapshot) {
      if (!snapshot) return;
      var el = null;
      try {
        if (snapshot.id) el = sh.getElementById(snapshot.id);
        else if (snapshot.session) el = sh.querySelector('.conv-open[data-session="' + cssEscape(snapshot.session) + '"]');
        else if (snapshot.row) el = sh.querySelector('.row[data-id="' + cssEscape(snapshot.row) + '"]');
        if (el) el.focus();
      } catch (err) { /* the focus target may have been removed */ }
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function clearStatus() {
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
      }
      statusEl.hidden = true;
      statusEl.textContent = "";
    }
    function showStatus(text, isError) {
      statusEl.hidden = false;
      statusEl.textContent = text;
      statusEl.classList.toggle("is-error", isError === true);
      if (state.statusTimer) clearTimeout(state.statusTimer);
      state.statusTimer = setTimeout(clearStatus, 5000);
    }

    function paintChrome(tasks) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = state.archived ? copy.scopeArchived : copy.scopeActive;
      var shown = tasks.length;
      countEl.textContent = String(shown);
      countEl.setAttribute("data-zero", shown === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      archiveToggle.textContent = copy.archived;
      archiveToggle.setAttribute("aria-pressed", state.archived ? "true" : "false");
      archiveToggle.setAttribute("aria-label", state.archived ? copy.active : copy.archived);
      archiveToggle.title = state.archived ? copy.active : copy.archived;
      footNoteEl.textContent = copy.readOnly;
      openTasksBtn.textContent = copy.openTasks;
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
    }

    function makeRow(task) {
      var copy = t();
      var row = document.createElement("button");
      row.type = "button";
      row.className = "row";
      row.dataset.id = task.id;
      row.dataset.status = task.status;
      row.setAttribute("aria-label", task.title);

      var body = document.createElement("span");
      body.className = "row-body";

      var line = document.createElement("span");
      line.className = "statusline";
      var dot = document.createElement("span");
      dot.className = "dot";
      var statusText = document.createElement("span");
      statusText.className = "status-text";
      statusText.textContent = copy.statuses[task.status] || task.status;
      line.appendChild(dot);
      line.appendChild(statusText);
      body.appendChild(line);

      var title = document.createElement("span");
      title.className = "title";
      title.textContent = task.title;
      body.appendChild(title);

      var meta = document.createElement("span");
      meta.className = "meta";
      var due = dueMarker(task.dueOn);
      var dueEl = document.createElement("span");
      dueEl.className = "due" + (due.warn ? " due-warn" : "") + (due.none ? " due-none" : "");
      dueEl.textContent = due.text;
      meta.appendChild(dueEl);
      if (task.materials.length) {
        appendSep(meta);
        var materials = document.createElement("span");
        materials.textContent = task.materials.length === 1
          ? fmt(copy.materialOne, { n: task.materials.length })
          : fmt(copy.materials, { n: task.materials.length });
        meta.appendChild(materials);
      }
      if (task.sessions.length) {
        appendSep(meta);
        var chats = document.createElement("span");
        chats.textContent = task.sessions.length === 1
          ? fmt(copy.conversationOne, { n: task.sessions.length })
          : fmt(copy.conversations, { n: task.sessions.length });
        meta.appendChild(chats);
      }
      if (task.updatedAt) {
        appendSep(meta);
        var age = document.createElement("span");
        age.textContent = relativeAge(task.updatedAt);
        meta.appendChild(age);
      }
      body.appendChild(meta);
      row.appendChild(body);

      row.addEventListener("click", function (event) {
        event.preventDefault();
        selectTask(task.id);
      });
      return row;
    }

    function appendSep(parent) {
      var sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      parent.appendChild(sep);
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
        title.textContent = copy.emptyArchived;
        sub.textContent = copy.emptyArchivedSub;
      } else {
        title.textContent = copy.emptyDesk;
        sub.textContent = copy.emptyDeskSub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    function paintList() {
      var copy = t();
      var tasks = visibleTasks();
      listEl.textContent = "";
      emptyEl.textContent = "";
      listEl.hidden = false;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      detailEl.textContent = "";
      paintChrome(tasks);

      if (!tasks.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : state.archived ? "archived" : "desk"));
        return;
      }

      var groups = groupsFor(tasks);
      for (var g = 0; g < groups.length; g++) {
        var group = groups[g];
        var section = document.createElement("section");
        section.className = "group";
        section.dataset.group = group.key;
        var head = document.createElement("div");
        head.className = "group-head";
        var label = document.createElement("span");
        label.className = "group-label";
        label.textContent = group.label;
        var count = document.createElement("span");
        count.className = "group-count";
        count.textContent = String(group.tasks.length);
        head.appendChild(label);
        head.appendChild(count);
        section.appendChild(head);
        for (var i = 0; i < group.tasks.length; i++) {
          section.appendChild(makeRow(group.tasks[i]));
        }
        listEl.appendChild(section);
      }
    }

    // Mirrors `statusNote()` in `src/main/clawd-task-brief.ts`: only a task
    // that is waiting right now can show a reason, and only the latest status
    // change may speak. A note from an older transition (or from a task that
    // has moved on) would explain a state the task is no longer in.
    function statusNote(task) {
      if (task.status !== "needs_you") return "";
      for (var i = task.history.length - 1; i >= 0; i--) {
        var event = task.history[i];
        if (event.kind !== "status_changed" || typeof event.detail !== "string" || !event.detail) continue;
        var separator = event.detail.indexOf(" | ");
        var transition = separator === -1 ? event.detail : event.detail.slice(0, separator);
        if (!transition.endsWith(" -> needs_you")) return "";
        if (separator === -1) return "";
        return event.detail.slice(separator + 3).trim();
      }
      return "";
    }

    function usageFor(task) {
      var result = { entries: [], turns: 0, outputTokens: 0, costUsd: null, costPartial: false, known: false };
      for (var i = 0; i < task.sessions.length; i++) {
        var entry = state.usage[task.sessions[i].sessionId];
        if (!entry) continue;
        result.known = true;
        result.entries.push(entry);
        result.turns += entry.turns;
        result.outputTokens += entry.outputTokens;
        if (entry.costUsd === null) result.costPartial = true;
        else result.costUsd = (result.costUsd === null ? 0 : result.costUsd) + entry.costUsd;
      }
      if (result.costUsd !== null && result.costPartial) result.costPartial = true;
      return result;
    }

    function section(titleText, countText) {
      var sec = document.createElement("section");
      sec.className = "section";
      var head = document.createElement("h3");
      head.className = "section-head";
      var title = document.createElement("span");
      title.className = "section-title";
      title.textContent = titleText;
      head.appendChild(title);
      if (countText !== undefined && countText !== "") {
        var count = document.createElement("span");
        count.className = "section-count";
        count.textContent = countText;
        head.appendChild(count);
      }
      sec.appendChild(head);
      return sec;
    }

    function paintDetail(task) {
      var copy = t();
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";
      paintChrome(visibleTasks());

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
      var status = document.createElement("span");
      status.className = "detail-status";
      status.dataset.status = task.status;
      var dot = document.createElement("span");
      dot.className = "dot";
      var statusText = document.createElement("span");
      statusText.textContent = copy.statuses[task.status] || task.status;
      status.appendChild(dot);
      status.appendChild(statusText);
      head.appendChild(back);
      head.appendChild(status);
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = task.title;
      detailEl.appendChild(title);

      var meta = document.createElement("div");
      meta.className = "detail-meta";
      var due = dueMarker(task.dueOn);
      var dueLine = document.createElement("span");
      dueLine.className = due.warn ? "due due-warn" : due.none ? "due due-none" : "due";
      dueLine.textContent = due.none ? copy.noDue : fmt(copy.dueLine, { when: due.text });
      meta.appendChild(dueLine);
      if (task.updatedAt) {
        appendSep(meta);
        var updated = document.createElement("span");
        updated.textContent = fmt(copy.updated, { when: relativeAge(task.updatedAt) });
        meta.appendChild(updated);
      }
      detailEl.appendChild(meta);

      if (task.missing) {
        var missing = document.createElement("p");
        missing.className = "missing";
        missing.textContent = copy.missingFolder;
        detailEl.appendChild(missing);
      }

      // Materials
      var materials = section(copy.materialsTitle, String(task.materials.length));
      if (!task.materials.length) {
        var noMaterials = document.createElement("p");
        noMaterials.className = "quiet";
        noMaterials.textContent = copy.noMaterials;
        materials.appendChild(noMaterials);
      } else {
        var materialList = document.createElement("ul");
        materialList.className = "plain-list materials";
        for (var m = 0; m < task.materials.length; m++) {
          var material = task.materials[m];
          var item = document.createElement("li");
          item.className = "material";
          var name = document.createElement("span");
          name.className = "material-name";
          name.textContent = material.name;
          name.title = material.name;
          var size = document.createElement("span");
          size.className = "material-size";
          size.textContent = formatBytes(material.size);
          item.appendChild(name);
          item.appendChild(size);
          materialList.appendChild(item);
        }
        materials.appendChild(materialList);
      }
      detailEl.appendChild(materials);

      // Note — the engine's reason on the latest transition into `needs_you`.
      // There is no free-form note field on a task record; the note that exists
      // is this one, so the section says exactly that rather than inventing one.
      var note = section(copy.noteTitle);
      var noteText = statusNote(task);
      var noteBody = document.createElement("p");
      noteBody.className = noteText ? "note" : "quiet";
      noteBody.textContent = noteText || copy.noNote;
      note.appendChild(noteBody);
      detailEl.appendChild(note);

      // Conversations
      var conversations = section(copy.conversationsTitle, String(task.sessions.length));
      if (!task.sessions.length) {
        var noConvs = document.createElement("p");
        noConvs.className = "quiet";
        noConvs.textContent = copy.noConversations;
        conversations.appendChild(noConvs);
      } else {
        var convList = document.createElement("ul");
        convList.className = "plain-list convs";
        for (var c = 0; c < task.sessions.length; c++) {
          var ref = task.sessions[c];
          var conv = document.createElement("li");
          conv.className = "conv";
          var convBody = document.createElement("span");
          convBody.className = "conv-body";
          var convTitle = document.createElement("span");
          convTitle.className = "conv-title";
          // The full id, not a prefix: two conversations of one task can share
          // the first eight characters, and then the rows would look identical.
          convTitle.textContent = ref.sessionId;
          convTitle.title = ref.sessionId;
          var convMeta = document.createElement("span");
          convMeta.className = "conv-meta";
          var purpose = ref.purpose === "dispatch" ? copy.purposeDispatch
            : ref.purpose === "followup" ? copy.purposeFollowup
            : copy.purposeOther;
          var entry = state.usage[ref.sessionId];
          var spendText = entry
            ? fmt(entry.turns === 1 ? copy.turnOne : copy.turns, { n: entry.turns }) +
              " · " + (entry.costUsd === null ? copy.usageUnknown : formatUsd(entry.costUsd))
            : copy.noUsage;
          convMeta.textContent = purpose + " · " + formatWhen(ref.startedAt) + " · " + spendText;
          convBody.appendChild(convTitle);
          convBody.appendChild(convMeta);
          var openConv = document.createElement("button");
          openConv.type = "button";
          openConv.className = "conv-open";
          openConv.textContent = copy.openConversation;
          openConv.setAttribute("aria-label", fmt(copy.openConversationLabel, { id: ref.sessionId }));
          openConv.dataset.session = ref.sessionId;
          openConv.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (api && typeof api.openConversation === "function") {
              api.openConversation(event.currentTarget.dataset.session);
            }
          });
          conv.appendChild(convBody);
          conv.appendChild(openConv);
          convList.appendChild(conv);
        }
        conversations.appendChild(convList);
      }
      detailEl.appendChild(conversations);

      // Spend
      var spend = usageFor(task);
      var spendSection = section(copy.spendTitle);
      var spendGrid = document.createElement("div");
      spendGrid.className = "spend";
      if (!spend.known) {
        var noUsage = document.createElement("p");
        noUsage.className = "quiet";
        noUsage.textContent = copy.noUsage;
        spendSection.appendChild(noUsage);
      } else {
        var costText = spend.costUsd === null
          ? copy.usageUnknown
          : (spend.costPartial ? fmt(copy.costAtLeast, { amount: formatUsd(spend.costUsd) }) : formatUsd(spend.costUsd));
        addSpendCell(spendGrid, copy.costLabel, costText);
        addSpendCell(spendGrid, copy.turnsLabel, String(spend.turns));
        addSpendCell(spendGrid, copy.tokensLabel, formatTokens(spend.outputTokens));
        spendSection.appendChild(spendGrid);
      }
      detailEl.appendChild(spendSection);

      // History
      var history = section(copy.historyTitle, String(task.history.length));
      if (!task.history.length) {
        var noHistory = document.createElement("p");
        noHistory.className = "quiet";
        noHistory.textContent = copy.noHistory;
        history.appendChild(noHistory);
      } else {
        var historyList = document.createElement("ul");
        historyList.className = "plain-list history";
        var events = task.history.slice().reverse().slice(0, 20);
        for (var h = 0; h < events.length; h++) {
          var event = events[h];
          var row = document.createElement("li");
          row.className = "event";
          var eventHead = document.createElement("span");
          eventHead.className = "event-head";
          var kind = document.createElement("span");
          kind.className = "event-kind";
          kind.textContent = (copy.eventKinds[event.kind] || event.kind);
          var when = document.createElement("span");
          when.className = "event-when";
          when.textContent = formatWhen(event.at);
          eventHead.appendChild(kind);
          eventHead.appendChild(when);
          row.appendChild(eventHead);
          if (typeof event.detail === "string" && event.detail) {
            var detail = document.createElement("span");
            detail.className = "event-detail";
            detail.textContent = event.detail;
            detail.title = event.detail;
            row.appendChild(detail);
          }
          historyList.appendChild(row);
        }
        history.appendChild(historyList);
      }
      detailEl.appendChild(history);

      // The only buttons that leave the panel. Both are hand-offs: AIPA owns
      // every write, and the folder reveal is a read.
      var actions = document.createElement("div");
      actions.className = "detail-actions";
      var reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "ghost reveal-btn";
      reveal.textContent = copy.reveal;
      reveal.addEventListener("click", function (event) {
        event.preventDefault();
        if (!api || typeof api.reveal !== "function") return;
        Promise.resolve(api.reveal(task.id)).then(function (result) {
          if (result && result.ok === false) {
            showStatus(result.error || copy.folderMissingError, true);
          }
        }).catch(function () {
          showStatus(copy.folderMissingError, true);
        });
      });
      var open = document.createElement("button");
      open.type = "button";
      open.className = "primary open-in-main";
      open.textContent = copy.openInAipa;
      open.addEventListener("click", function (event) {
        event.preventDefault();
        if (api && typeof api.openInMain === "function") {
          // A build without the brief host has no hand-off handler; the
          // rejection is not something this read-only panel can fix.
          Promise.resolve(api.openInMain(task.id)).catch(function () { /* no host */ });
        }
      });
      actions.appendChild(reveal);
      actions.appendChild(open);
      detailEl.appendChild(actions);
    }

    function addSpendCell(parent, label, value) {
      var cell = document.createElement("div");
      cell.className = "spend-cell";
      var cellLabel = document.createElement("span");
      cellLabel.className = "spend-label";
      cellLabel.textContent = label;
      var cellValue = document.createElement("span");
      cellValue.className = "spend-value";
      cellValue.textContent = value;
      cell.appendChild(cellLabel);
      cell.appendChild(cellValue);
      parent.appendChild(cell);
    }

    function render(preserve) {
      var snapshot = preserve ? scrollSnapshot() : null;
      var focus = preserve ? focusSnapshot() : null;

      // A selected task that is gone (archived/deleted elsewhere) falls back to
      // the list rather than painting an empty record.
      var selected = null;
      if (state.selectedId) {
        for (var i = 0; i < state.tasks.length; i++) {
          if (state.tasks[i].id === state.selectedId) { selected = state.tasks[i]; break; }
        }
        if (!selected) state.selectedId = "";
      }

      if (selected) {
        paintDetail(selected);
      } else {
        paintList();
      }
      restoreScroll(snapshot);
      restoreFocus(focus);
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function goBackToList() {
      var keep = state.selectedId;
      state.selectedId = "";
      render(true);
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectTask(id) {
      if (!id) return;
      state.selectedId = id;
      render(false);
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
    function reload(preserve) {
      if (state.closing || !api || typeof api.load !== "function") return;
      if (state.loading || state.pendingReload) {
        // Coalesce a burst (several writes in one action) into one re-read.
        // The sequence number is only taken when a read actually starts, so
        // this pending read is the one the in-flight answer schedules.
        state.pendingReload = true;
        return;
      }
      var seq = ++state.loadSeq;
      state.loading = true;
      Promise.resolve(api.load()).then(function (payload) {
        if (state.closing || seq !== state.loadSeq) return;
        state.loading = false;
        adopt(payload);
        render(preserve === true || state.booted);
        reportHeight();
        if (state.pendingReload) {
          state.pendingReload = false;
          reload(true);
        }
      }).catch(function () {
        if (seq !== state.loadSeq) return;
        state.loading = false;
        state.pendingReload = false;
        adopt({ tasks: [], usage: [] });
        render(preserve === true || state.booted);
        reportHeight();
      });
    }

    function applyUpdate() {
      // The push is only a signal: the panel re-reads `tasks:list` instead of
      // trusting a second payload shape. Selection, query, scroll and the
      // archived toggle are preserved, so a change made in AIPA repaints in
      // place.
      reload(true);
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
      render(false);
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
    archiveToggle.addEventListener("click", function (event) {
      event.preventDefault();
      state.archived = !state.archived;
      state.selectedId = "";
      render(false);
      reportHeight();
    });
    openTasksBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        Promise.resolve(api.openInMain("")).catch(function () { /* no host */ });
      }
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    // Keys are handled on the shadow root so the menu's document handler only
    // sees the keys this panel does not consume — notably the bare 1–9 that
    // keep switching the icon column while the panel is open.
    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in a search field those are text.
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

      var arrow = event.key;
      if (arrow === "ArrowLeft" || arrow === "ArrowRight" ||
          arrow === "ArrowUp" || arrow === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        if (arrow === "ArrowUp" || arrow === "ArrowDown") {
          if (!listEl.hidden) {
            var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
            if (!rows.length) return;
            var index = rows.indexOf(document.activeElement);
            index = index < 0 ? 0 : (index + (arrow === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
            try { rows[index].focus(); } catch (err) { /* gone */ }
          } else if (!detailEl.hidden) {
            detailEl.scrollTop += arrow === "ArrowDown" ? 48 : -48;
          }
        }
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = document.activeElement;
        if (active && active.classList && active.classList.contains("row")) {
          event.preventDefault();
          event.stopPropagation();
          selectTask(active.dataset.id);
        }
      }
    });

    // ── Boot ─────────────────────────────────────────────────────────────────
    if (api && typeof api.onUpdate === "function") {
      unsubscribeUpdate = api.onUpdate(applyUpdate);
    }
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }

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
      if (typeof unsubscribeUpdate === "function") {
        try { unsubscribeUpdate(); } catch (err) { /* gone */ }
        unsubscribeUpdate = null;
      }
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

  window.PetTasksPanel = {
    available: true,
    mount: mount,
  };
})();
