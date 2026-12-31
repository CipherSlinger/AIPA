/**
 * pet-tasks-panel.js — the Tasks surface: Tasks | Automations | Review.
 *
 * The first tab is the task desk: a list of the task list and one task's
 * record, painted from the same `tasks:list` the brief and the Tasks page
 * read. It is read-only apart from the two reversible row gestures readers
 * reach for first — Done and the due-day chooser. Both speak the brief's
 * existing `task-brief:action` shapes (`{ type: 'done' | 'defer' | 'undo', id,
 * dueOn }`) through the preload surface; there is no create, rename, note,
 * material, archive, delete, move or link call here or in its preload surface.
 * A conversation opens through the pet chat surface. When the latest transcript
 * cannot be opened (a legacy placeholder or no conversation yet) the primary
 * header action offers a fresh conversation through the narrow `tasks:start`
 * hand-off, which opens the same chat surface rooted in the task folder with
 * the brief prefilled; there is no hand-off to a React window.
 *
 * The second tab mounts the existing Automations panel (`pet-run-panel.js`)
 * unchanged, so job CRUD, run now, approvals, budgets, pause-all and the live
 * `automation:changed` refresh all stay in one place. The third mounts the
 * existing week Review (`pet-review-panel.js`), which used to be a row in the
 * menu's More level. The tab shell follows `pet-library-panel.js`: a rail, one
 * host per tab, per-tab scroll and focus, and the active child's height
 * forwarded to the window.
 *
 * The task panel follows the four existing guests:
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
    <div class="reveal-note" id="revealNote" role="status" aria-live="polite" hidden></div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <div class="error" id="error" role="status" aria-live="polite" hidden></div>
    <div class="undo" id="undo" hidden>
      <span class="undo-text" id="undoText" role="status" aria-live="polite"></span>
      <span class="undo-sep" aria-hidden="true">·</span>
      <button class="undo-btn" id="undoBtn" type="button">Undo</button>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
    </footer>
    <div class="status" id="status" role="status" aria-live="polite" hidden></div>
  </div>
  <div class="due-menu" id="dueMenu" role="menu" hidden></div>`;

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
      // The engine's plan snapshot on a task. The numeric line is
      // locale-neutral; only these words live in the table.
      progressTitle: "Progress",
      progressCount: "{done}/{total}",
      progressStepDone: "Done",
      progressStepCurrent: "In progress",
      progressStepPending: "Pending",
      archived: "Archived",
      active: "Active",
      readOnly: "Done and due day · read-only otherwise",
      detailReadOnly: "Read-only · use Continue adjusting above to continue.",
      detailReadOnlyStart: "Read-only · use Start new conversation above to continue.",
      detailReadOnlyPlain: "Read-only",
      departmentTitle: "DEPARTMENT",
      departmentNone: "Unassigned department",
      departmentInbox: "Unassigned",
      departmentReason: "Filed because: {reason}",
      departmentNoReason: "No filing reason recorded",
      departmentChanged: "Task moved to {name}",
      departmentChangeFailed: "The task could not be reassigned",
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
      done: "Done",
      doneHint: "Mark this task done",
      doneFailed: "Could not finish the task. Try again.",
      dueMenuLabel: "Set the due day",
      dueMenuToday: "Today",
      dueMenuTomorrow: "Tomorrow",
      dueNextWeek: "Next week",
      dueClear: "No due day",
      dueClearHint: "Remove the due day",
      dueFailed: "Could not change the due day. Try again.",
      undoDueLine: "Due {day} · {name}",
      dueClearedLine: "Due day cleared · {name}",
      repeatLine: "Done · next {when} · {name}",
      repeatUndoFailed: "Could not put the task back on its old day. Try again.",
      undoLine: "Task done · {name}",
      undo: "Undo",
      deferUndoFailed: "Could not put the due day back. Try again.",
      undoFailed: "Could not restore the task. It may have been archived or changed since.",
      undoUndelivered: "Task restored, but AIPA was closed and its task list was not refreshed.",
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
      noConversationsInbox: "No conversation has run for this task yet. Start one in its folder to put it to work.",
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
      openConversation: "Open",
      openConversationLabel: "Open conversation {id}",
      continueWork: "Continue adjusting",
      continueWorkHint: "Open the latest conversation and ask for changes in the same context.",
      continueUnavailable: "The latest conversation cannot be opened. Start a new conversation to continue.",
      startNewWork: "Start new conversation",
      startNewWorkHint: "Open a fresh conversation in this task's folder with its brief prefilled. Nothing is sent until you press Enter.",
      startNewWorkFailed: "Could not open a new conversation. Check that the task's folder still exists.",
      legacyConversation: "Earlier dispatch",
      unknownConversation: "Conversation",
      conversationUnavailable: "Transcript unavailable",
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
      revealMissing: "That task is no longer on your desk — showing all tasks.",
    },
    zh: {
      eyebrow: "任务",
      scopeActive: "进行中",
      scopeArchived: "已归档",
      searchPlaceholder: "搜索任务",
      searchLabel: "搜索任务",
      clearSearch: "清除搜索",
      progressTitle: "进度",
      progressCount: "{done}/{total}",
      progressStepDone: "已完成",
      progressStepCurrent: "进行中",
      progressStepPending: "待开始",
      archived: "已归档",
      active: "进行中",
      readOnly: "完成和截止日 · 其余只读",
      detailReadOnly: "只读 · 用上方的“继续调整”继续。",
      detailReadOnlyStart: "只读 · 用上方的“开始新对话”继续。",
      detailReadOnlyPlain: "只读",
      departmentTitle: "部门",
      departmentNone: "未分配部门",
      departmentInbox: "未分配",
      departmentReason: "归类原因：{reason}",
      departmentNoReason: "没有记录归档原因",
      departmentChanged: "任务已移到 {name}",
      departmentChangeFailed: "无法重新分配任务",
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
      done: "完成",
      doneHint: "把这项任务标记为完成",
      doneFailed: "无法完成任务，请重试。",
      dueMenuLabel: "设置截止日",
      dueMenuToday: "今天",
      dueMenuTomorrow: "明天",
      dueNextWeek: "下周",
      dueClear: "不设截止日",
      dueClearHint: "去掉截止日",
      dueFailed: "没能改截止日，再试一次。",
      undoDueLine: "已改到 {day} · {name}",
      dueClearedLine: "已去掉截止日 · {name}",
      repeatLine: "这次做完了 · 下次 {when} · {name}",
      repeatUndoFailed: "没能把这个任务改回原来的日子，再试一次。",
      undoLine: "任务已完成 · {name}",
      undo: "撤销",
      deferUndoFailed: "没能把截止日恢复回去，再试一次。",
      undoFailed: "无法恢复该任务，它可能已被归档或改动。",
      undoUndelivered: "任务已恢复，但 AIPA 已关闭，任务列表未能刷新。",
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
      noConversationsInbox: "这个任务还没有运行过会话。开始新对话即可让它在任务文件夹里开工。",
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
      openConversation: "打开",
      openConversationLabel: "打开会话 {id}",
      continueWork: "继续调整",
      continueWorkHint: "打开最近一次对话，在同一上下文里继续提修改要求。",
      continueUnavailable: "无法打开最近一次对话。请点击“开始新对话”，在新对话里继续调整。",
      startNewWork: "开始新对话",
      startNewWorkHint: "在这个任务的文件夹里打开新对话，并预填任务说明。按回车前不会发送。",
      startNewWorkFailed: "无法打开新对话，请确认任务文件夹仍然存在。",
      legacyConversation: "早期派发记录",
      unknownConversation: "对话",
      conversationUnavailable: "对话记录不可用",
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
        routed: "归类",
        reassigned: "重新分配",
        session_started: "会话",
        from_automation: "来自自动化",
        imported_folder: "导入文件夹",
        from_notice: "来自通知",
      },
      untitled: "未命名任务",
      updated: "更新于 {when}",
      dueLine: "截止 {when}",
      revealMissing: "这个任务已不在桌面上，已显示全部任务。",
    },
    ko: {
      eyebrow: "작업",
      scopeActive: "진행 중",
      scopeArchived: "보관됨",
      searchPlaceholder: "작업 검색",
      searchLabel: "작업 검색",
      clearSearch: "검색 지우기",
      progressTitle: "진행",
      progressCount: "{done}/{total}",
      progressStepDone: "완료",
      progressStepCurrent: "진행 중",
      progressStepPending: "대기 중",
      archived: "보관됨",
      active: "진행 중",
      readOnly: "완료 및 마감일 · 그 외에는 읽기 전용",
      detailReadOnly: "읽기 전용 · 위의 '계속 편집'으로 계속하세요.",
      detailReadOnlyStart: "읽기 전용 · 위의 '새 대화 시작'으로 계속하세요.",
      detailReadOnlyPlain: "읽기 전용",
      departmentTitle: "부서",
      departmentNone: "미배정 부서",
      departmentInbox: "미배정",
      departmentReason: "분류 이유: {reason}",
      departmentNoReason: "분류 이유가 기록되지 않았습니다",
      departmentChanged: "작업을 {name}(으)로 옮겼습니다",
      departmentChangeFailed: "작업을 다시 배정하지 못했습니다",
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
      done: "완료",
      doneHint: "이 작업을 완료로 표시",
      doneFailed: "작업을 완료하지 못했습니다. 다시 시도하세요.",
      dueMenuLabel: "마감일 설정",
      dueMenuToday: "오늘",
      dueMenuTomorrow: "내일",
      dueNextWeek: "다음 주",
      dueClear: "마감일 없음",
      dueClearHint: "마감일을 지웁니다",
      dueFailed: "마감일을 바꾸지 못했습니다. 다시 시도하세요.",
      undoDueLine: "마감 {day} · {name}",
      dueClearedLine: "마감일을 지움 · {name}",
      repeatLine: "이번 완료 · 다음 {when} · {name}",
      repeatUndoFailed: "작업을 이전 날짜로 되돌리지 못했습니다. 다시 시도하세요.",
      undoLine: "작업 완료 · {name}",
      undo: "실행 취소",
      deferUndoFailed: "마감일을 되돌리지 못했습니다. 다시 시도하세요.",
      undoFailed: "작업을 복원할 수 없습니다. 보관되었거나 변경되었을 수 있습니다.",
      undoUndelivered: "작업은 복원되었지만 AIPA가 닫혀 있어 작업 목록이 새로고침되지 않았습니다.",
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
      noConversationsInbox: "이 작업에서 실행된 대화가 아직 없습니다. 새 대화를 시작해 작업 폴더에서 시작하세요.",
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
      openConversation: "열기",
      openConversationLabel: "대화 {id} 열기",
      continueWork: "계속 편집",
      continueWorkHint: "가장 최근 대화를 열어 같은 맥락에서 계속 수정하세요.",
      continueUnavailable: "가장 최근 대화를 열 수 없습니다. '새 대화 시작'으로 새 대화를 연 뒤 계속 편집하세요.",
      startNewWork: "새 대화 시작",
      startNewWorkHint: "이 작업 폴더에서 새 대화를 열고 작업 요약을 미리 채웁니다. Enter를 누르기 전에는 전송되지 않습니다.",
      startNewWorkFailed: "새 대화를 열 수 없습니다. 작업 폴더가 있는지 확인하세요.",
      legacyConversation: "이전 배정 기록",
      unknownConversation: "대화",
      conversationUnavailable: "대화 기록 없음",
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
      revealMissing: "해당 작업이 더 이상 목록에 없습니다. 전체 작업을 표시합니다.",
    },
  };

  function langOf() {
    var code = (document.documentElement.lang || "en").toLowerCase();
    if (code.indexOf("zh") === 0) return "zh";
    if (code.indexOf("ko") === 0) return "ko";
    return "en";
  }

  function mountTasks(host, options) {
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
    var statusEl = sh.getElementById("status");
    var errorEl = sh.getElementById("error");
    var undoEl = sh.getElementById("undo");
    var undoTextEl = sh.getElementById("undoText");
    var undoBtn = sh.getElementById("undoBtn");
    var dueMenuEl = sh.getElementById("dueMenu");
    var revealNoteEl = sh.getElementById("revealNote");

    var state = {
      tasks: [],
      usage: {},
      departments: [],
      departmentById: Object.create(null),
      query: "",
      archived: false,
      selectedId: "",
      // A task this surface was opened to reveal. It survives a reload until
      // the task is found, so a list that starts empty still reveals when the
      // store catches up; `revealedId` is the row currently highlighted.
      pendingRevealId: "",
      revealedId: "",
      revealNote: "",
      booted: false,
      closing: false,
      loading: false,
      loadSeq: 0,
      pendingReload: false,
      heightFrame: null,
      statusTimer: null,
      // The one live reversible offer from the most recent row action. It is
      // kept apart from the task list because `tasks:list` does not carry it:
      // the brief's action answer does, and only until it expires.
      undo: null,
      undoBusy: false,
      // One honest line about a row action that did not land. It is replaced
      // by the next action and cleared by an unsolicited refresh.
      actionError: "",
      // Ids whose Done is waiting for an answer. A second click before the
      // repaint must not send a second write — on a repeating task that would
      // skip an occurrence, because Done leaves its status alone.
      pendingDone: Object.create(null),
      pendingDoneFocus: "",
      pendingDeferFocus: "",
      pendingUndoFocus: "",
      // Where the list was scrolled when a row was opened, so Back returns to
      // the same place instead of the top of a long desk.
      listScroll: 0,
      // The task a "Start new conversation" request is in flight for, so a
      // double click cannot open two chat surfaces.
      startingId: "",
      // Latest session ids that failed to open in this panel lifetime. Keyed by
      // task id; once a latest conversation is known to be unopenable the
      // primary header action offers the new-conversation fallback instead of
      // the same dead button again.
      unopenableLatest: Object.create(null),
    };
    // The surface's one-shot open instruction: reveal this task's row once the
    // first read lands. An older host sends none and boots as before.
    var initialDirective = hostOptions.directive && typeof hostOptions.directive === "object"
      ? hostOptions.directive
      : null;
    if (initialDirective && typeof initialDirective.taskId === "string" && initialDirective.taskId) {
      state.pendingRevealId = initialDirective.taskId;
    }
    // A surface is shown only after its first height report, which can be later
    // than the frame that tried to focus the row. Arm one focus hand-back so
    // the row still takes focus when the window itself becomes active.
    var revealFocusArmed = false;
    var observer = null;
    var unsubscribeUpdate = null;
    var undoTimer = null;
    // Callbacks waiting for the next painted reload (focus hand-back, action
    // guard release). A list rather than one slot: a second reload coalesced
    // behind the first must not drop the earlier action's callback.
    var afterReload = [];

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
    // The plan is advisory and bounded by main. The page re-checks the same
    // three statuses and the same 20-step cap so a hand-edited or older record
    // paints exactly what main would accept.
    function normalizeProgress(raw) {
      if (!raw || typeof raw !== "object") return null;
      var steps = [];
      var rows = asArray(raw.steps);
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var text = typeof row.step === "string" ? row.step.trim() : "";
        if (!text) continue;
        steps.push({
          step: text,
          status: row.status === "completed" ? "completed"
            : row.status === "in_progress" ? "in_progress" : "pending",
        });
        if (steps.length >= 20) break;
      }
      if (!steps.length) return null;
      return {
        explanation: typeof raw.explanation === "string" ? raw.explanation : "",
        steps: steps,
        updatedAt: typeof raw.updatedAt === "number" && isFinite(raw.updatedAt) ? raw.updatedAt : 0,
      };
    }
    // `2/5 · <current step>`: completed count over the whole plan, and the step
    // the engine says is running now (otherwise the first one still pending).
    function progressSummary(progress) {
      var done = 0;
      var current = "";
      for (var i = 0; i < progress.steps.length; i++) {
        var step = progress.steps[i];
        if (step.status === "completed") done++;
        else if (!current && step.status === "in_progress") current = step.step;
      }
      if (!current) {
        for (var j = 0; j < progress.steps.length; j++) {
          if (progress.steps[j].status !== "completed") { current = progress.steps[j].step; break; }
        }
      }
      return { done: done, total: progress.steps.length, current: current };
    }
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
        routingReason: typeof raw.routingReason === "string" ? raw.routingReason : "",
        brief: typeof raw.brief === "string" ? raw.brief : "",
        labels: asArray(raw.labels).filter(function (label) { return typeof label === "string" && label; }),
        materials: asArray(raw.materials).filter(function (m) {
          return m && typeof m === "object" && typeof m.name === "string" && m.name.trim() !== "";
        }),
        sessions: asArray(raw.sessions).filter(function (s) {
          return s && typeof s === "object" && typeof s.sessionId === "string" && s.sessionId;
        }),
        progress: normalizeProgress(raw.progress),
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
    function normalizeDepartment(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      return {
        id: raw.id,
        name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
      };
    }

    function adopt(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var tasks = asArray(data.tasks).map(normalizeTask).filter(function (task) { return task !== null; });
      state.tasks = tasks;
      state.usage = normalizeUsage(data.usage);
      state.departments = asArray(data.departments)
        .map(normalizeDepartment)
        .filter(function (department) { return department !== null; });
      state.departmentById = Object.create(null);
      for (var i = 0; i < state.departments.length; i++) {
        state.departmentById[state.departments[i].id] = state.departments[i];
      }
    }

    function departmentName(id) {
      var department = id ? state.departmentById[id] : null;
      return department ? department.name : "";
    }

    // ── Dates and numbers ────────────────────────────────────────────────────
    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function localDayKey(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }
    function todayKey() { return localDayKey(new Date()); }
    // Local calendar arithmetic, never an instant plus hours: a DST change can
    // otherwise turn "tomorrow" or "next week" into the wrong stored day.
    function offsetLocalDay(days) {
      var now = new Date();
      return localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
    }
    // Done and the due chooser belong to work still on the desk. A finished or
    // archived row keeps the plain marker and no Done button, exactly like the
    // brief never shows those rows at all.
    function isOnDesk(task) {
      return !!task && task.status !== "done" && task.status !== "archived";
    }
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
    // A line that quotes a day goes through dueMarker, so the row's word and
    // the Undo line can never name the same stored day two different ways.
    function dayWord(dueOn) {
      var marker = dueMarker(dueOn);
      return marker ? marker.text : dueOn;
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
      if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return "";
      var date = new Date(ms);
      if (!isFinite(date.getTime())) return "";
      return localDayKey(date) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
    }

    // ── Due chooser (the brief's four answers) ───────────────────────────────
    // One popover for the whole panel, opened from any open row's due marker.
    // It lives outside `.panel` because the panel clips its overflow; a child
    // there would be cropped. Main is the only writer: an answer closes the
    // chooser and sends one `defer` with the chosen local day (or null).
    var dueMenu = { open: false, taskId: "", anchor: null, choices: [], options: [], index: 0 };
    // True for the press that dismissed the chooser: it must not also act on
    // whatever it landed on.
    var swallowNextClick = false;

    function dueChoices() {
      return [
        { label: t().dueMenuToday, dueOn: offsetLocalDay(0) },
        { label: t().dueMenuTomorrow, dueOn: offsetLocalDay(1) },
        { label: t().dueNextWeek, dueOn: offsetLocalDay(7) },
        { label: t().dueClear, dueOn: null, hint: t().dueClearHint },
      ];
    }

    function syncDueIndex() {
      for (var i = 0; i < dueMenu.options.length; i++) {
        dueMenu.options[i].classList.toggle("is-active", i === dueMenu.index);
      }
      var active = dueMenu.options[dueMenu.index];
      if (!active) return;
      try { active.focus({ preventScroll: true }); } catch (err) { active.focus(); }
    }

    // The answer the row already carries is marked, and the active mark starts
    // there, so Enter repeats a known answer rather than guessing.
    function buildDueOptions(task) {
      dueMenuEl.textContent = "";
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

    // Place the popover beside the pressed marker, inside the panel. A marker
    // in the top row opens downward; one near the bottom flips above it.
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

    function toggleDueMenu(task, marker) {
      if (dueMenu.open && dueMenu.taskId === task.id && dueMenu.anchor === marker) {
        closeDueMenu(true);
        return;
      }
      openDueMenu(task, marker);
    }

    function closeDueMenu(restoreFocus) {
      if (!dueMenu.open) return;
      var anchor = dueMenu.anchor;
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
      if (!restoreFocus) return;
      try { anchor.focus({ preventScroll: true }); } catch (err) { anchor.focus(); }
    }

    function chooseDue(index) {
      var choice = dueMenu.choices[index];
      var id = dueMenu.taskId;
      closeDueMenu(false);
      if (!choice || !id) return;
      deferTask(id, choice.dueOn);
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
      // The Done and due buttons are recreated with their row and carry no
      // id of their own; remember which row they belong to.
      if (active.classList && (active.classList.contains("done") || active.classList.contains("defer"))) {
        var wrap = active.closest ? active.closest(".row-wrap") : null;
        if (wrap && wrap.dataset.id) {
          return active.classList.contains("done") ? { done: wrap.dataset.id } : { due: wrap.dataset.id };
        }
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
        else if (snapshot.done) {
          var doneWrap = rowWrapById(snapshot.done);
          el = doneWrap && doneWrap.querySelector(".done");
        } else if (snapshot.due) {
          var dueWrap = rowWrapById(snapshot.due);
          el = dueWrap && dueWrap.querySelector(".defer");
        }
      } catch (err) { el = null; }
      if (el) {
        try { el.focus(); return; } catch (err) { /* the focus target may have been removed */ }
      }
      // The old target was rebuilt away; keep the keyboard inside the panel.
      focusPanel();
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

    // Open one conversation through the preload and report its answer. The
    // preload returns false for an id it rejects (a legacy dispatch placeholder
    // or a malformed id); a throw means the host is gone. Either way the user
    // gets one inline line instead of a silent no-op.
    // A failed latest-conversation open remembers the id so the header can
    // swap "Continue adjusting" for the new-conversation fallback on the next
    // paint. An older row failing does not change the latest thread's door.
    function markLatestUnopenable(task, sessionId) {
      if (!task || !sessionId) return;
      var latest = latestSession(task.sessions);
      if (!latest || latest.sessionId !== sessionId) return;
      if (state.unopenableLatest[task.id] === sessionId) return;
      state.unopenableLatest[task.id] = sessionId;
      render(true);
      // The dead Continue button was replaced by the fresh-conversation
      // fallback; hand the keyboard to the new primary action (or the panel)
      // instead of letting focus fall out of the shadow tree.
      if (state.selectedId === task.id) {
        var next = detailEl.querySelector("#startConversationBtn");
        if (!next || !focusEl(next)) focusPanel();
      }
    }

    // Open one conversation through the preload and report its answer. The
    // preload returns false for an id it rejects (a legacy dispatch placeholder
    // or a malformed id); a throw means the host is gone. Either way the user
    // gets one inline line pointing at the fallback instead of a silent no-op.
    function openSession(sessionId, task) {
      var copy = t();
      if (!sessionId) return false;
      function failed() {
        markLatestUnopenable(task, sessionId);
        showStatus(copy.continueUnavailable, true);
        return false;
      }
      // A legacy dispatch placeholder passes the preload's id regex, so the
      // preload would send a dead action and report success. The placeholder
      // names no transcript; say so before asking anyone to open it.
      if (isLegacyDispatch(sessionId)) return failed();
      if (!api || typeof api.openConversation !== "function") return failed();
      var opened;
      try {
        opened = api.openConversation(sessionId);
      } catch (err) {
        return failed();
      }
      if (opened === false) return failed();
      return true;
    }

    // A task can start a fresh conversation only when it still exists on the
    // desk, its folder is present, and this host exposes the validated start
    // bridge. Main re-checks existence, archived state and the folder itself.
    function canStartNewWork(task) {
      return !!task && task.status !== "archived" && task.missing !== true &&
        !!(api && typeof api.startTask === "function");
    }
    function latestIsUnopenable(task, latest) {
      if (!latest) return false;
      return isLegacyDispatch(latest.sessionId) ||
        state.unopenableLatest[task.id] === latest.sessionId;
    }
    // The header offers Continue when the latest transcript can open; when it
    // cannot (legacy placeholder, rejected id, failed open) or when an open
    // desk task has no conversation yet, the primary action becomes a fresh
    // conversation rooted in the task folder. A finished task with no
    // conversation stays quiet; a legacy one can still be continued.
    function shouldOfferStart(task, latest) {
      if (!canStartNewWork(task)) return false;
      if (!latest) return task.status !== "done";
      return latestIsUnopenable(task, latest);
    }
    function shouldOfferContinue(task, latest) {
      return !!latest && !latestIsUnopenable(task, latest);
    }

    // Keep the header and empty-state start buttons in step while one request
    // is in flight, including a copy rebuilt by a `tasks:changed` repaint.
    function setStartButtonsDisabled(taskId, disabled) {
      if (detailEl.hidden || state.selectedId !== taskId) return;
      var buttons = detailEl.querySelectorAll("[data-task-start]");
      for (var i = 0; i < buttons.length; i++) buttons[i].disabled = disabled;
    }

    // Ask main to open the chat surface on a fresh conversation for this task
    // (the task brief, prefilled, never sent). One request at a time; the
    // buttons disable until the answer lands so a double click cannot open two
    // surfaces. A refusal is shown inline with the same honest line every
    // other action uses — never a silent no-op.
    function startNewConversation(task, button) {
      var copy = t();
      if (!task || !canStartNewWork(task) || state.startingId) return false;
      if (!api || typeof api.startTask !== "function") {
        showStatus(copy.startNewWorkFailed, true);
        return false;
      }
      state.startingId = task.id;
      if (button) button.disabled = true;
      setStartButtonsDisabled(task.id, true);
      var answer;
      var failed = false;
      try {
        answer = api.startTask(task.id);
      } catch (err) {
        state.startingId = "";
        if (button) button.disabled = false;
        setStartButtonsDisabled(task.id, false);
        showStatus(copy.startNewWorkFailed, true);
        if (button && button.isConnected !== false) focusEl(button); else focusPanel();
        return false;
      }
      Promise.resolve(answer).then(function (result) {
        if (result && result.ok === true) {
          clearStatus();
          return;
        }
        failed = true;
        var message = result && result.code === "folder_missing"
          ? copy.missingFolder
          : copy.startNewWorkFailed;
        showStatus(message, true);
      }).catch(function () {
        failed = true;
        showStatus(copy.startNewWorkFailed, true);
      }).then(function () {
        if (state.startingId === task.id) state.startingId = "";
        if (button && button.isConnected !== false) button.disabled = false;
        // A `tasks:changed` repaint during the request may have built a fresh
        // button from the in-flight state; clear that copy too once settled.
        if (!state.startingId) setStartButtonsDisabled(task.id, false);
        // A refusal stays in the record: the disabled button dropped focus on
        // disable, so return it once the button is live again.
        if (failed) {
          if (button && button.isConnected !== false) focusEl(button);
          else focusPanel();
        }
      });
      return true;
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
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
    }

    // A thin segmented bar: one segment per step, filled for completed, half
    // lit for the running one. It is decorative; the numeric line beside it is
    // the readable value.
    function makeProgressSegments(progress) {
      var bar = document.createElement("span");
      bar.className = "progress-bar";
      bar.setAttribute("aria-hidden", "true");
      for (var i = 0; i < progress.steps.length; i++) {
        var seg = document.createElement("span");
        seg.className = "progress-seg is-" + progress.steps[i].status;
        bar.appendChild(seg);
      }
      return bar;
    }

    function makeProgressLine(progress, copy) {
      var summary = progressSummary(progress);
      var line = document.createElement("span");
      line.className = "progress-line";
      line.appendChild(makeProgressSegments(progress));
      var text = document.createElement("span");
      text.className = "progress-text";
      text.textContent = fmt(copy.progressCount, { done: summary.done, total: summary.total })
        + (summary.current ? " · " + summary.current : "");
      text.title = text.textContent;
      line.appendChild(text);
      return line;
    }

    function makeRow(task) {
      var copy = t();
      var row = document.createElement("button");
      row.type = "button";
      row.className = "row" + (task.id === state.revealedId ? " is-revealed" : "");
      row.dataset.id = task.id;
      row.dataset.status = task.status;
      row.setAttribute("aria-label", task.title);
      if (task.id === state.revealedId) row.setAttribute("aria-current", "true");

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

      // The engine's plan is a progress line, not a status: it never changes
      // the status rail above it. Absent means no plan was reported (or the
      // turn that had one failed), so a planless row keeps its current height.
      if (task.progress) body.appendChild(makeProgressLine(task.progress, copy));

      var meta = document.createElement("span");
      meta.className = "meta";
      var mutable = isOnDesk(task);
      if (mutable) row.classList.add("has-done");
      var due = dueMarker(task.dueOn);
      var dueEl;
      if (mutable) {
        // The due marker is the door to the chooser, exactly as in the brief.
        // It stays a bare word; only the pointer, underline and the menu it
        // opens say it is pressable. Its click must stop before the row turns
        // it into "open the task".
        dueEl = document.createElement("button");
        dueEl.type = "button";
        dueEl.className = "due defer" +
          (due.warn ? " due-warn" : "") +
          (due.none ? " due-none" : "");
        dueEl.textContent = due.text;
        dueEl.setAttribute("aria-label", copy.dueMenuLabel);
        dueEl.title = copy.dueMenuLabel;
        dueEl.setAttribute("aria-haspopup", "menu");
        dueEl.setAttribute("aria-expanded", "false");
        dueEl.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          toggleDueMenu(task, dueEl);
        });
      } else {
        dueEl = document.createElement("span");
        dueEl.className = "due" + (due.warn ? " due-warn" : "") + (due.none ? " due-none" : "");
        dueEl.textContent = due.text;
      }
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
      var ownerName = departmentName(task.departmentId);
      if (ownerName) {
        appendSep(meta);
        var owner = document.createElement("span");
        owner.className = "dept-chip";
        owner.textContent = ownerName;
        if (task.routingReason) owner.title = fmt(copy.departmentReason, { reason: task.routingReason });
        meta.appendChild(owner);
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

      // Done is a sibling of the row, not a child: a real <button> inside the
      // row's <button> is invalid markup. The wrapper anchors it at the row's
      // trailing edge and carries the row's id for focus restoration.
      var wrap = document.createElement("div");
      wrap.className = "row-wrap";
      wrap.dataset.id = task.id;
      wrap.appendChild(row);
      if (mutable) wrap.appendChild(makeDoneButton(task));
      return wrap;
    }

    function makeDoneButton(task) {
      var done = document.createElement("button");
      done.type = "button";
      done.className = "done";
      done.setAttribute("aria-label", t().done);
      done.title = t().doneHint;
      done.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
      done.addEventListener("click", function (event) {
        // Never let this click fall through to the row and open the task.
        event.preventDefault();
        event.stopPropagation();
        doneTask(task.id);
      });
      return done;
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

    // The last conversation that ran, same rule as `openTaskById` in
    // src/renderer/lib/taskDispatch.ts: the array order is the link order, and
    // a reused task can be re-linked out of order.
    function latestSession(sessions) {
      return sessions.reduce(function (best, item) {
        return !best || item.startedAt >= best.startedAt ? item : best;
      }, null);
    }

    // The preload's `openConversation` only accepts an id matching this shape
    // (a real session id, never an internal dispatch placeholder). The panel
    // checks the same rule so an unopenable link is visible before a click.
    var OPENABLE_SESSION = /^[A-Za-z0-9_-]+$/;
    var LEGACY_DISPATCH_PREFIX = "internal-task-dispatch-bridge-";
    function isOpenableSession(sessionId) {
      return typeof sessionId === "string" && OPENABLE_SESSION.test(sessionId);
    }
    function isLegacySession(sessionId) {
      return typeof sessionId === "string" && sessionId.indexOf(LEGACY_DISPATCH_PREFIX) === 0;
    }
    // What a conversation row shows when the id names no openable transcript.
    // A real session id is still shown in full: two conversations of one task
    // can share a prefix.
    function sessionLabel(sessionId) {
      var copy = t();
      // A legacy dispatch placeholder passes the openable-id regex, so it has
      // to be recognised first; otherwise it would print the raw internal id
      // and never reach the short localised label.
      if (isLegacySession(sessionId)) return copy.legacyConversation;
      if (isOpenableSession(sessionId)) return sessionId;
      return copy.unknownConversation;
    }
    function isLegacyDispatch(sessionId) {
      return !isOpenableSession(sessionId) || isLegacySession(sessionId);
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
      // A freshly opened record starts at its head; a reload of the same
      // record restores its own scroll in render().
      detailEl.scrollTop = 0;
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

      // The way back into the latest thread sits in the sticky header next to
      // Back and the status pill, so it is visible without scrolling past
      // department, materials and note. It opens the same session the
      // conversations list marks as latest (`latestSession`). When that latest
      // transcript cannot open — a legacy dispatch placeholder, a rejected id,
      // or a failed open — the primary action becomes "Start new conversation"
      // instead of a dead Continue button. An open task with no conversation at
      // all gets the same door.
      var latest = latestSession(task.sessions);
      var canContinue = shouldOfferContinue(task, latest);
      var canStart = shouldOfferStart(task, latest);
      if (canContinue) {
        var continueBtn = document.createElement("button");
        continueBtn.type = "button";
        continueBtn.className = "primary detail-continue";
        continueBtn.id = "continueWorkBtn";
        continueBtn.textContent = copy.continueWork;
        continueBtn.title = copy.continueWorkHint;
        continueBtn.setAttribute("aria-label", copy.continueWork);
        continueBtn.addEventListener("click", function (event) {
          event.preventDefault();
          openSession(latest.sessionId, task);
        });
        head.appendChild(continueBtn);
      } else if (canStart) {
        var startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "primary detail-continue detail-start";
        startBtn.id = "startConversationBtn";
        startBtn.textContent = copy.startNewWork;
        startBtn.title = copy.startNewWorkHint;
        startBtn.setAttribute("aria-label", copy.startNewWork);
        startBtn.setAttribute("data-task-start", "1");
        startBtn.disabled = state.startingId === task.id;
        startBtn.addEventListener("click", function (event) {
          event.preventDefault();
          startNewConversation(task, startBtn);
        });
        head.appendChild(startBtn);
      }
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

      // When the latest transcript is unopenable, say why right under the
      // record's meta line so the new primary action above has context. The
      // same sentence is the inline error a failed open shows.
      if (latest && latestIsUnopenable(task, latest) && canStart) {
        var legacyNote = document.createElement("p");
        legacyNote.className = "start-note quiet";
        legacyNote.textContent = copy.continueUnavailable;
        detailEl.appendChild(legacyNote);
      }

      // ── The engine's plan, as a checklist ───────────────────────────────
      // The same bounded snapshot the row summarizes, drawn in full with the
      // newest status of every step. It is advisory: no row here writes the
      // task's status. A plan the engine never sent adds no section.
      if (task.progress) {
        var progressSummaryValue = progressSummary(task.progress);
        var progressSection = section(
          copy.progressTitle,
          fmt(copy.progressCount, { done: progressSummaryValue.done, total: progressSummaryValue.total }),
        );
        if (task.progress.explanation) {
          var explain = document.createElement("p");
          explain.className = "quiet progress-explanation";
          explain.textContent = task.progress.explanation;
          progressSection.appendChild(explain);
        }
        var planList = document.createElement("ul");
        planList.className = "plain-list plan";
        for (var ps = 0; ps < task.progress.steps.length; ps++) {
          var planStep = task.progress.steps[ps];
          var planRow = document.createElement("li");
          planRow.className = "plan-step is-" + planStep.status;
          var planMark = document.createElement("span");
          planMark.className = "plan-mark";
          planMark.setAttribute("aria-hidden", "true");
          planMark.textContent = planStep.status === "completed" ? "✓"
            : planStep.status === "in_progress" ? "●" : "○";
          var planText = document.createElement("span");
          planText.className = "plan-step-text";
          planText.textContent = planStep.step;
          // The state is carried as a title, not spoken by the mark, so a
          // screen reader hears the step once.
          planRow.title = planStep.status === "completed" ? copy.progressStepDone
            : planStep.status === "in_progress" ? copy.progressStepCurrent
            : copy.progressStepPending;
          planRow.appendChild(planMark);
          planRow.appendChild(planText);
          planList.appendChild(planRow);
        }
        progressSection.appendChild(planList);
        detailEl.appendChild(progressSection);
      }

      // ── Department + filing reason ───────────────────────────────────────
      // The department is attribution, not a folder. A manual choice here
      // always outranks the organiser's expertise score.
      var deptSection = section(copy.departmentTitle);
      var deptRow = document.createElement("div");
      deptRow.className = "dept-row";
      var deptSelect = document.createElement("select");
      deptSelect.className = "dept-select";
      deptSelect.id = "deptSelect";
      deptSelect.setAttribute("aria-label", copy.departmentTitle);
      var inboxOption = document.createElement("option");
      inboxOption.value = "";
      inboxOption.textContent = copy.departmentInbox;
      deptSelect.appendChild(inboxOption);
      for (var d = 0; d < state.departments.length; d++) {
        var department = state.departments[d];
        var option = document.createElement("option");
        option.value = department.id;
        option.textContent = department.name;
        deptSelect.appendChild(option);
      }
      deptSelect.value = task.departmentId || "";
      var canRoute = !!(api && typeof api.route === "function");
      deptSelect.disabled = !canRoute || task.status === "archived";
      deptRow.appendChild(deptSelect);
      deptSection.appendChild(deptRow);

      var reasonLine = document.createElement("p");
      reasonLine.className = task.routingReason ? "dept-reason" : "dept-reason quiet";
      reasonLine.textContent = task.routingReason
        ? fmt(copy.departmentReason, { reason: task.routingReason })
        : copy.departmentNoReason;
      deptSection.appendChild(reasonLine);

      if (canRoute) {
        deptSelect.addEventListener("change", function (event) {
          event.preventDefault();
          var target = deptSelect.value || null;
          var label = target ? departmentName(target) : copy.departmentInbox;
          deptSelect.disabled = true;
          function failed() {
            if (!deptSelect.isConnected) return;
            deptSelect.disabled = false;
            deptSelect.value = task.departmentId || "";
            showStatus(copy.departmentChangeFailed, true);
            // Disabling the focused select blurs it; hand focus back after the
            // refusal so the keyboard stays in the record.
            focusEl(deptSelect);
          }
          Promise.resolve(api.route(task.id, target, target ? "Assigned by user" : "Cleared by user"))
            .then(function (result) {
              if (result && result.ok) {
                showStatus(fmt(copy.departmentChanged, { name: label }), false);
                reload(true, function () {
                  if (state.selectedId !== task.id) return;
                  var next = sh.getElementById("deptSelect");
                  if (!next || !focusEl(next)) focusPanel();
                });
              } else {
                failed();
              }
            })
            .catch(function () {
              failed();
            });
        });
      }
      detailEl.appendChild(deptSection);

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
        if (canStart) {
          // Any open task with no conversation yet — inbox, ready, assigned,
          // in_progress or needs_you — is waiting for its first turn. The
          // sticky header already carries the primary door; repeat it quietly
          // beside the empty-state sentence so the empty section is actionable
          // without adding another gesture to the list rows. `canStart` is the
          // same predicate the header uses (not archived, not done, folder
          // present, start bridge available).
          var emptyConvs = document.createElement("div");
          emptyConvs.className = "conv-empty";
          var emptyText = document.createElement("p");
          emptyText.className = "quiet";
          emptyText.textContent = copy.noConversationsInbox;
          emptyConvs.appendChild(emptyText);
          var emptyStart = document.createElement("button");
          emptyStart.type = "button";
          emptyStart.className = "ghost empty-start";
          emptyStart.id = "startEmptyConversationBtn";
          emptyStart.textContent = copy.startNewWork;
          emptyStart.title = copy.startNewWorkHint;
          emptyStart.setAttribute("aria-label", copy.startNewWork);
          emptyStart.setAttribute("data-task-start", "1");
          emptyStart.disabled = state.startingId === task.id;
          emptyStart.addEventListener("click", function (event) {
            event.preventDefault();
            startNewConversation(task, emptyStart);
          });
          emptyConvs.appendChild(emptyStart);
          conversations.appendChild(emptyConvs);
        } else {
          var noConvs = document.createElement("p");
          noConvs.className = "quiet";
          noConvs.textContent = copy.noConversations;
          conversations.appendChild(noConvs);
        }
      } else {
        // The primary way back into the latest thread now lives in the sticky
        // `.detail-head`; the list keeps only its rows and each row's shape.
        var convList = document.createElement("ul");
        convList.className = "plain-list convs";
        for (var c = 0; c < task.sessions.length; c++) {
          var ref = task.sessions[c];
          var legacy = isLegacyDispatch(ref.sessionId);
          var conv = document.createElement("li");
          conv.className = "conv" + (legacy ? " is-unavailable" : "");
          var convBody = document.createElement("span");
          convBody.className = "conv-body";
          var convTitle = document.createElement("span");
          convTitle.className = "conv-title";
          // A real session id is shown in full: two conversations of one task
          // can share the first eight characters. A legacy dispatch placeholder
          // is not a transcript anyone can open, so it gets a short label.
          convTitle.textContent = sessionLabel(ref.sessionId);
          // Keep the raw id on hover, including for an unavailable placeholder,
          // so the stored record is still inspectable.
          convTitle.title = ref.sessionId;
          if (legacy) {
            var warn = document.createElement("span");
            warn.className = "conv-warn";
            warn.textContent = copy.conversationUnavailable;
            convTitle.appendChild(warn);
          }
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
          var startedLabel = formatWhen(ref.startedAt);
          convMeta.textContent = [purpose, startedLabel, spendText].filter(function (part) {
            return !!part;
          }).join(" · ");
          convBody.appendChild(convTitle);
          convBody.appendChild(convMeta);
          if (!legacy) {
            var openConv = document.createElement("button");
            openConv.type = "button";
            openConv.className = "conv-open";
            openConv.textContent = copy.openConversation;
            openConv.setAttribute("aria-label", fmt(copy.openConversationLabel, { id: sessionLabel(ref.sessionId) }));
            openConv.dataset.session = ref.sessionId;
            openConv.addEventListener("click", function (event) {
              event.preventDefault();
              event.stopPropagation();
              openSession(event.currentTarget.dataset.session, task);
            });
            conv.appendChild(convBody);
            conv.appendChild(openConv);
          } else {
            conv.appendChild(convBody);
          }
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

      // The folder reveal is a read. There is no "open in AIPA" hand-off any
      // more: every conversation opens through the pet chat surface, and the
      // static note says so instead of offering a window that will not open.
      var actions = document.createElement("div");
      actions.className = "detail-actions";
      var reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "ghost reveal-btn";
      reveal.id = "revealBtn";
      reveal.textContent = copy.reveal;
      reveal.addEventListener("click", function (event) {
        event.preventDefault();
        if (!api || typeof api.reveal !== "function") return;
        Promise.resolve(api.reveal(task.id)).then(function (result) {
          if (result && result.ok === false) {
            // Main answers with stable codes; the wording stays local.
            showStatus(result.code === "folder_missing" ? copy.missingFolder : copy.folderMissingError, true);
          } else {
            clearStatus();
          }
        }).catch(function () {
          showStatus(copy.folderMissingError, true);
        });
      });
      var note = document.createElement("span");
      note.className = "foot-note";
      note.textContent = canStart ? copy.detailReadOnlyStart
        : canContinue ? copy.detailReadOnly
        : copy.detailReadOnlyPlain;
      actions.appendChild(reveal);
      actions.appendChild(note);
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
      // Every row is about to be rebuilt, so the chooser's anchor will not
      // survive. A repaint while it is open puts it away quietly; if it held
      // keyboard focus, remember its task so focus lands on that row again
      // rather than falling out of the shadow tree.
      var menuHadFocus = dueMenu.open && !!(sh.activeElement && dueMenuEl.contains(sh.activeElement));
      var menuTaskId = dueMenu.open ? dueMenu.taskId : "";
      closeDueMenu(false);
      var snapshot = preserve ? scrollSnapshot() : null;
      var focus = preserve ? focusSnapshot() : null;
      if (preserve && !focus && menuHadFocus && menuTaskId) focus = { row: menuTaskId };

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
      clearReveal();
      var keep = state.selectedId;
      state.selectedId = "";
      render(true);
      // Return to the list's old scroll position before focusing the row, so a
      // long desk does not jump back to the top on every Back.
      if (!listEl.hidden && state.listScroll > 0) {
        try { listEl.scrollTop = state.listScroll; } catch (err) { /* gone */ }
      }
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) {
        try { row.focus(); } catch (err) { focusPanel(); }
      } else {
        focusPanel();
      }
    }

    function selectTask(id) {
      if (!id) return;
      clearReveal();
      if (!listEl.hidden) state.listScroll = listEl.scrollTop || 0;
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

    // ── Reversible row actions (Done, due day, Undo) ─────────────────────────
    // The action shapes, the single-offer rule and the refusal rules are the
    // brief's; main owns the writes and the deadlines. The panel only paints
    // the offer the answer carries and sends one action per gesture.

    function rowWrapById(id) {
      if (!id) return null;
      try {
        return listEl.querySelector('.row-wrap[data-id="' + cssEscape(id) + '"]');
      } catch (err) {
        return null;
      }
    }

    function focusEl(el) {
      if (!el) return false;
      try { el.focus({ preventScroll: true }); return true; } catch (err) {
        try { el.focus(); return true; } catch (err2) { return false; }
      }
    }

    // ── Reveal (a task click from a notice, the brief or AIPA) ───────────────
    // The row is selected, scrolled to and focused; it is not opened into the
    // detail view. A click that asked "show me this task" must not also decide
    // that the user wanted the whole record. A task id the store does not hold
    // still lands on the list, with one quiet line saying why it is not marked.
    function clearReveal() {
      state.pendingRevealId = "";
      state.revealedId = "";
      if (state.revealNote) {
        state.revealNote = "";
        revealNoteEl.textContent = "";
        revealNoteEl.hidden = true;
        reportHeight();
      }
    }

    function showRevealNote(text) {
      state.revealNote = text || "";
      revealNoteEl.textContent = state.revealNote;
      revealNoteEl.hidden = !state.revealNote;
      reportHeight();
    }

    function findTaskById(id) {
      if (!id) return null;
      for (var i = 0; i < state.tasks.length; i++) {
        if (state.tasks[i].id === id) return state.tasks[i];
      }
      return null;
    }

    function maybeReveal() {
      var id = state.pendingRevealId;
      if (!id) return false;
      var task = findTaskById(id);
      if (!task) {
        // Keep the pending id: a reload (tasks:changed) may bring the record
        // in behind the click. The note is the honest state meanwhile.
        showRevealNote(t().revealMissing);
        return false;
      }
      state.pendingRevealId = "";
      state.revealedId = id;
      showRevealNote("");
      // A search or the archived scope must not hide the row the click named.
      if (state.query) {
        state.query = "";
        searchInput.value = "";
      }
      var archived = task.status === "archived";
      if (state.archived !== archived) state.archived = archived;
      // Reveal is a list gesture, not an open. Leave any record the user was
      // reading and show the list the row belongs to.
      if (state.selectedId) state.selectedId = "";
      render(false);
      var row = listEl.querySelector('.row[data-id="' + cssEscape(id) + '"]');
      if (!row) return false;
      // The boot paint parks focus on the panel in a frame; land the row's
      // focus after that so the reveal is the one the user sees, not a flash
      // of the panel then a move to the row.
      revealFocusArmed = true;
      requestAnimationFrame(function () {
        try { row.scrollIntoView({ block: "nearest" }); } catch (err) {
          try { row.scrollIntoView(); } catch (err2) { /* gone */ }
        }
        focusEl(row);
        // A focused window means the focus really landed; a hidden one will
        // not deliver it, so leave the one-shot hand-back armed for `focus`.
        if (document.hasFocus()) revealFocusArmed = false;
      });
      return true;
    }

    function normalizeUndo(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      if (typeof raw.expiresAt !== "number" || !isFinite(raw.expiresAt)) return null;
      var kind = raw.kind === "defer" ? "defer" : raw.kind === "repeat" ? "repeat" : "done";
      var nextDueOn = typeof raw.nextDueOn === "string" && parseDay(raw.nextDueOn) ? raw.nextDueOn : "";
      // A repeat line names the day the row moved to; an offer without a real
      // day could only paint half a sentence, so it is no offer at all.
      if (kind === "repeat" && !nextDueOn) return null;
      return {
        id: raw.id,
        title: typeof raw.title === "string" ? raw.title : "",
        kind: kind,
        nextDueOn: nextDueOn,
        cleared: kind === "defer" && raw.cleared === true,
        expiresAt: raw.expiresAt,
      };
    }

    function renderError() {
      if (state.actionError) {
        errorEl.textContent = state.actionError;
        errorEl.hidden = false;
      } else {
        errorEl.textContent = "";
        errorEl.hidden = true;
      }
      reportHeight();
    }

    function clearUndoTimer() {
      if (!undoTimer) return;
      clearTimeout(undoTimer);
      undoTimer = null;
    }

    function hideUndo() {
      clearUndoTimer();
      undoEl.hidden = true;
      undoTextEl.textContent = "";
      undoBtn.textContent = t().undo;
      undoBtn.disabled = false;
      // The strip is in-flow: removing it must shrink the window back, or the
      // panel keeps the empty band until the next action.
      reportHeight();
    }

    // Draw the one live offer, or clear it. The line is one in-flow row, so it
    // grows the panel by exactly its own height and never covers the footer.
    function renderUndo() {
      clearUndoTimer();
      var offer = state.undo;
      if (!offer) {
        state.undoBusy = false;
        hideUndo();
        return;
      }
      var remaining = offer.expiresAt - Date.now();
      if (!(remaining > 0)) {
        state.undo = null;
        state.undoBusy = false;
        hideUndo();
        return;
      }
      var copy = t();
      var line;
      if (offer.kind === "defer") {
        line = offer.cleared
          ? copy.dueClearedLine
          : fmt(copy.undoDueLine, { day: dayWord(offer.nextDueOn) });
      } else if (offer.kind === "repeat") {
        line = fmt(copy.repeatLine, { when: dayWord(offer.nextDueOn) });
      } else {
        line = copy.undoLine;
      }
      var name = offer.title || copy.untitled;
      undoTextEl.textContent = line.indexOf("{name}") !== -1
        ? line.split("{name}").join(name)
        : line + " · " + name;
      undoBtn.textContent = copy.undo;
      undoBtn.setAttribute("aria-label", copy.undo);
      undoBtn.title = copy.undo;
      undoBtn.disabled = state.undoBusy === true;
      undoEl.hidden = false;
      reportHeight();
      undoTimer = setTimeout(function () {
        undoTimer = null;
        if (state.undo && state.undo.id === offer.id) state.undo = null;
        hideUndo();
      }, remaining);
    }

    function restoreActionFocus() {
      var id = state.pendingDeferFocus;
      if (id) {
        state.pendingDeferFocus = "";
        var moved = rowWrapById(id);
        var marker = moved && moved.querySelector(".defer");
        if (marker) {
          focusEl(marker);
          try { marker.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* old engines */ }
          return;
        }
      }

      var doneId = state.pendingDoneFocus;
      var nextId = state.pendingDoneNext;
      state.pendingDoneFocus = "";
      state.pendingDoneNext = "";
      if (doneId) {
        var wrap = rowWrapById(doneId);
        // A repeating Done keeps the row; focus goes back to its Done button.
        // A one-off Done leaves the row under the finished group without a Done
        // button, so focus moves to the row that followed it.
        if (wrap) {
          var done = wrap.querySelector(".done");
          if (done) { focusEl(done); return; }
        }
        var next = rowWrapById(nextId);
        var nextRow = next && next.querySelector(".row");
        if (nextRow && focusEl(nextRow)) return;
      }

      var undoId = state.pendingUndoFocus;
      state.pendingUndoFocus = "";
      if (undoId) {
        var restored = rowWrapById(undoId);
        var restoredRow = restored && restored.querySelector(".row");
        if (restoredRow && focusEl(restoredRow)) return;
      }
      // The row left the desk and there is no row after it: keep the keyboard
      // inside the panel instead of dropping it to the document.
      focusPanel();
    }

    // The answer to an action rebuilds the list from `tasks:list` (the same
    // source every other surface reads), but the offer and the error line come
    // from the answer itself: `tasks:list` carries neither. `onReloaded` runs
    // after the fresh rows are painted so an action's focus target and its
    // in-flight guard both land on the new DOM, not the old one.
    function applyActionResult(payload, onReloaded) {
      var data = payload && typeof payload === "object" ? payload : {};
      state.actionError = typeof data.error === "string" ? data.error : "";
      state.undo = normalizeUndo(data.undo);
      state.undoBusy = false;
      renderError();
      renderUndo();
      reportHeight();
      reload(true, function () {
        restoreActionFocus();
        if (typeof onReloaded === "function") onReloaded();
      });
    }

    function actionFailureCopy(action) {
      var type = action && action.type;
      if (type === "defer") return t().dueFailed;
      if (type === "undo") return t().undoFailed;
      return t().doneFailed;
    }

    function runAction(action, onSettled) {
      var type = action && action.type;
      function settled() {
        if (typeof onSettled === "function") onSettled();
      }
      function fail() {
        // Keep the intended focus target long enough to hand focus back to the
        // row after the error paints; a rejected write must not strand the
        // keyboard on the document.
        var keepDone = state.pendingDoneFocus;
        var keepNext = state.pendingDoneNext;
        var keepDefer = state.pendingDeferFocus;
        state.pendingDoneFocus = "";
        state.pendingDoneNext = "";
        state.pendingDeferFocus = "";
        state.pendingUndoFocus = "";
        state.undoBusy = false;
        state.actionError = actionFailureCopy(action);
        renderError();
        renderUndo();
        if (type === "undo") {
          if (!undoEl.hidden) focusEl(undoBtn);
          else focusPanel();
          return;
        }
        state.pendingDoneFocus = keepDone;
        state.pendingDoneNext = keepNext;
        state.pendingDeferFocus = keepDefer;
        restoreActionFocus();
      }
      if (!api || typeof api.action !== "function") {
        fail();
        settled();
        return;
      }
      var answer;
      try {
        answer = api.action(action);
      } catch (err) {
        fail();
        settled();
        return;
      }
      Promise.resolve(answer).then(function (payload) {
        if (payload) {
          // The guard (for Done) is released only once the reload has painted:
          // the old row stays clickable while `tasks:list` is in flight.
          applyActionResult(payload, settled);
        } else {
          state.undoBusy = false;
          renderError();
          renderUndo();
          settled();
        }
      }).catch(function () {
        // A missing host or a torn-down window is not a reason to leave a row
        // marked in flight.
        fail();
        settled();
      });
    }

    function doneTask(id) {
      // The trailing half of a double click lands before the first answer
      // paints; the same button is still under the cursor. One press, one
      // write — main holds the same guard for a repeat task. The pending mark
      // is released by the reload that repaints the row, not by the action
      // answer alone, so a slow `tasks:list` cannot let a second click through.
      if (!id || state.pendingDone[id]) return;
      state.pendingDone[id] = true;
      state.pendingDoneFocus = id;
      state.pendingDoneNext = "";
      var wrap = rowWrapById(id);
      var wraps = listEl.querySelectorAll(".row-wrap");
      var at = wrap ? Array.prototype.indexOf.call(wraps, wrap) : -1;
      var sibling = at >= 0 ? wraps[at + 1] : null;
      if (sibling && sibling.dataset && typeof sibling.dataset.id === "string") {
        state.pendingDoneNext = sibling.dataset.id;
      }
      runAction({ type: "done", id: id }, function () {
        delete state.pendingDone[id];
      });
    }

    function deferTask(id, dueOn) {
      if (!id) return;
      state.pendingDeferFocus = id;
      var action = { type: "defer", id: id };
      // A chooser answer always carries its day (a string, or null to clear).
      if (dueOn !== undefined) action.dueOn = dueOn;
      runAction(action);
    }

    function undoTask() {
      // The offer may be consumed once; disable before the invoke leaves so a
      // double click cannot queue a second write. Main enforces it too.
      var offer = state.undo;
      if (!offer || state.undoBusy) return;
      state.undoBusy = true;
      state.pendingUndoFocus = offer.id;
      undoBtn.disabled = true;
      clearUndoTimer();
      runAction({ type: "undo", id: offer.id });
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function finishReload() {
      var waiting = afterReload;
      afterReload = [];
      for (var i = 0; i < waiting.length; i++) {
        try { waiting[i](); } catch (err) { /* the panel may already be gone */ }
      }
    }

    function reload(preserve, done) {
      if (typeof done === "function") afterReload.push(done);
      if (state.closing || !api || typeof api.load !== "function") {
        finishReload();
        return;
      }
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
        maybeReveal();
        reportHeight();
        if (state.pendingReload) {
          state.pendingReload = false;
          reload(true);
        } else {
          finishReload();
        }
      }).catch(function () {
        if (seq !== state.loadSeq) return;
        state.loading = false;
        state.pendingReload = false;
        adopt({ tasks: [], usage: [] });
        render(preserve === true || state.booted);
        reportHeight();
        finishReload();
      });
    }

    function applyUpdate() {
      // The push is only a signal: the panel re-reads `tasks:list` instead of
      // trusting a second payload shape. Selection, query, scroll and the
      // archived toggle are preserved, so a change made in AIPA repaints in
      // place. An unsolicited refresh also clears the last action's error,
      // exactly like the brief's next payload does.
      state.actionError = "";
      renderError();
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
      clearReveal();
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
      clearReveal();
      state.archived = !state.archived;
      state.selectedId = "";
      render(false);
      reportHeight();
    });
    // A real button: Tab reaches it and Enter/Space activate it through the
    // browser's native click, so no new global chord is introduced.
    undoBtn.addEventListener("click", undoTask);
    listEl.addEventListener("scroll", function () {
      reportHeight();
      // The chooser's anchor row is moving under it; a popover left pointing
      // at a row that scrolled elsewhere would be lying about which task it
      // edits. Focus returns to the marker rather than leaving the tree.
      if (dueMenu.open) closeDueMenu(true);
    }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    // A press outside the chooser puts it away, and that same press must not
    // also act on what it landed on. Both the pointerdown and the click it
    // would become are stopped in the capture phase.
    sh.addEventListener("pointerdown", function (event) {
      if (!dueMenu.open) {
        swallowNextClick = false;
        return;
      }
      if (dueMenuEl.contains(event.target)) return;
      swallowNextClick = true;
      event.preventDefault();
      event.stopPropagation();
      // The press may not move focus to whatever it landed on (the click is
      // swallowed), so return the keyboard to the marker that opened the menu.
      closeDueMenu(true);
    }, true);
    sh.addEventListener("click", function (event) {
      if (!swallowNextClick) return;
      swallowNextClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    // Keys are handled on the shadow root so the menu's document handler only
    // sees the keys this panel does not consume — notably the bare 1–9 that
    // keep switching the icon column while the panel is open.
    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // The chooser owns the keyboard while it is open: its arrows walk the
      // four answers, Home/End jump to the ends, Enter/Space choose, and
      // Escape peels only the chooser and hands focus back to the marker.
      // Every other key is swallowed so a chord typed at the popover can never
      // act on a row behind it. Tab is the one exception: it closes the
      // popover and moves focus on.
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

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in a search field those are text.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // Escape peels one layer at a time: the live query, the open record,
        // then the surface itself.
        if (state.query) {
          searchInput.value = "";
          selectFromSearch("");
          return;
        }
        if (state.selectedId) {
          goBackToList();
          return;
        }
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

      // Inside a shadow tree `document.activeElement` is only the host, so the
      // focused row/button has to be read from this shadow root (with the
      // event target as the fallback for a synthetic key event).
      var focused = sh.activeElement || event.target;
      var arrow = event.key;
      if (arrow === "ArrowLeft" || arrow === "ArrowRight" ||
          arrow === "ArrowUp" || arrow === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        if (arrow === "ArrowUp" || arrow === "ArrowDown") {
          if (!listEl.hidden) {
            var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
            if (!rows.length) return;
            var index = rows.indexOf(focused);
            index = index < 0 ? 0 : (index + (arrow === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
            try { rows[index].focus(); } catch (err) { /* gone */ }
          } else if (!detailEl.hidden) {
            detailEl.scrollTop += arrow === "ArrowDown" ? 48 : -48;
          }
        }
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = focused;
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
      observer = new ResizeObserver(function () {
        reportHeight();
        if (dueMenu.open) positionDueMenu();
      });
      observer.observe(panel);
    }
    function onWindowResize() {
      reportHeight();
      if (dueMenu.open) positionDueMenu();
    }
    window.addEventListener("resize", onWindowResize);
    // The window becomes active after the first height report. If the row's
    // focus was attempted while it was still hidden, land it now — once.
    function onWindowFocus() {
      if (!revealFocusArmed) return;
      revealFocusArmed = false;
      if (!state.revealedId || listEl.hidden) return;
      var row = listEl.querySelector('.row[data-id="' + cssEscape(state.revealedId) + '"]');
      if (row) focusEl(row);
    }
    window.addEventListener("focus", onWindowFocus);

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
      clearUndoTimer();
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      if (typeof unsubscribeUpdate === "function") {
        try { unsubscribeUpdate(); } catch (err) { /* gone */ }
        unsubscribeUpdate = null;
      }
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("resize", onWindowResize);
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var cssReady = false;
    var startTimer = null;
    function start() {
      if (cssReady || state.closing) return;
      cssReady = true;
      reload(false);
    }
    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    startTimer = setTimeout(start, 150);

    /**
     * A re-open of this surface (another notice for a task, the brief's Open).
     * The window is reused, so the reveal happens in place. It works before
     * boot too: the pending id is picked up by the first read.
     */
    function applyDirective(next) {
      if (!next || typeof next !== "object") return;
      if (typeof next.taskId !== "string" || !next.taskId) return;
      state.pendingRevealId = next.taskId;
      state.revealedId = "";
      showRevealNote("");
      if (state.booted) maybeReveal();
    }

    return {
      focus: focusPanel,
      destroy: destroy,
      applyDirective: applyDirective,
    };
  }

  // ── Tab shell ─────────────────────────────────────────────────────────────
  // The Tasks surface is one window with three views. The first is the task
  // list above (unchanged, mounted into its own host); the second is the
  // existing Automations panel (`pet-run-panel.js`), which keeps its jobs,
  // approvals, budgets, pause-all and live `automation:changed` refresh; the
  // third is the existing week Review (`pet-review-panel.js`), which used to
  // be a row in More. This shell owns only the rail, the three hosts and the
  // height contract, exactly as `pet-library-panel.js` owns Library's tabs.
  //
  // Each child is mounted once and keeps its own header, filters, scrolling
  // and keyboard handling. Inactive hosts are hidden with `display:none`;
  // their scroll positions are captured before the hide and restored after
  // the show so a tab survives a round trip. Height is reported per tab: the
  // shell forwards the ACTIVE tab's content height plus the rail through the
  // outer `options.reportHeight`, so the window resizes when a tab is chosen
  // and when that tab's content loads.
  var SHELL_STRINGS = {
    en: {
      list: "Tasks sections",
      tabs: ["Tasks", "Automations", "Review"],
      unavailable: "This section is unavailable.",
    },
    zh: {
      list: "任务分区",
      tabs: ["任务", "自动化", "回顾"],
      unavailable: "此分区不可用。",
    },
    ko: {
      list: "작업 섹션",
      tabs: ["작업", "자동화", "리뷰"],
      unavailable: "이 섹션을 사용할 수 없습니다.",
    },
  };

  var SHELL_TEMPLATE =
    '<div class="shell" id="shell">' +
      '<div class="tabs" id="tabs" role="tablist"></div>' +
      '<div class="panes" id="panes"></div>' +
    '</div>';

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-tasks-shell.css">' + SHELL_TEMPLATE;

    var mode = hostOptions.mode === "light" ? "light" : "dark";
    host.dataset.mode = mode;

    var copy = SHELL_STRINGS[langOf()] || SHELL_STRINGS.en;
    var tabBar = sh.getElementById("tabs");
    var panesEl = sh.getElementById("panes");
    var buttons = [];
    var panes = [];
    var mounted = [];
    var heights = [];
    var scrollMemory = [];
    var active = 0;
    var destroyed = false;
    var resizeObserver = null;
    var currentMeasureTimer = null;

    // A one-shot instruction. The taskId reveal must select the list tab, so
    // the shell resolves that before it hands the directive to the child.
    var initialDirective = hostOptions.directive && typeof hostOptions.directive === "object"
      ? hostOptions.directive
      : null;

    tabBar.setAttribute("aria-label", copy.list);

    function forwardHeight() {
      if (destroyed) return;
      if (typeof hostOptions.reportHeight !== "function") return;
      var bar = 0;
      try { bar = tabBar.getBoundingClientRect().height; } catch (err) { /* not laid out */ }
      hostOptions.reportHeight(Math.ceil(bar + (heights[active] || 0)));
    }

    function applyActiveHeight() {
      if (destroyed) return;
      var pane = panes[active];
      var natural = heights[active] || 0;
      if (!pane || !(natural > 0)) return;
      var available = panesEl.clientHeight;
      var height = natural;
      if (available > 0 && natural > available) height = available;
      var next = height + "px";
      if (pane.style.height !== next) pane.style.height = next;
    }

    // Measure the active child at its natural height. The child's `.panel` is
    // `height:100%`; against an `auto` host that percentage resolves to auto,
    // so the read is the whole content rather than the window's current
    // height. That is what lets the window shrink when the shorter tab is
    // chosen (a constrained child alone would only report the stale height).
    function measureActive(index, report) {
      if (destroyed) return;
      var pane = panes[index];
      if (!pane) return;
      pane.style.height = "auto";
      var natural = 0;
      try { natural = Math.ceil(pane.getBoundingClientRect().height); } catch (err) { /* hidden */ }
      if (natural > 0) heights[index] = natural;
      applyActiveHeight();
      if (report) forwardHeight();
    }

    function scheduleMeasure(index, delay) {
      if (currentMeasureTimer) clearTimeout(currentMeasureTimer);
      currentMeasureTimer = setTimeout(function () {
        currentMeasureTimer = null;
        if (destroyed || active !== index) return;
        measureActive(index, true);
        restoreScroll(index);
      }, delay);
    }

    function captureScroll(index) {
      var pane = panes[index];
      var root = pane && pane.shadowRoot;
      if (!root) return;
      var saved = [];
      var nodes;
      try { nodes = root.querySelectorAll("*"); } catch (err) { return; }
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (el.scrollTop || el.scrollLeft) saved.push([el, el.scrollTop, el.scrollLeft]);
      }
      scrollMemory[index] = saved;
    }

    function restoreScroll(index) {
      var saved = scrollMemory[index];
      if (!saved || !saved.length) return;
      for (var i = 0; i < saved.length; i++) {
        var el = saved[i][0];
        if (!el || el.isConnected === false) continue;
        try {
          el.scrollTop = saved[i][1];
          el.scrollLeft = saved[i][2];
        } catch (err) { /* the row may be gone */ }
      }
    }

    function paintTabs() {
      for (var i = 0; i < buttons.length; i++) {
        var on = i === active;
        buttons[i].setAttribute("aria-selected", on ? "true" : "false");
        buttons[i].tabIndex = on ? 0 : -1;
      }
    }

    function focusActive() {
      var child = mounted[active];
      if (child && typeof child.focus === "function") {
        try { child.focus(); return; } catch (err) { /* fall through */ }
      }
      try { buttons[active].focus(); } catch (err) { /* gone */ }
    }

    function activate(index, focusChild) {
      if (destroyed) return;
      index = Math.max(0, Math.min(buttons.length - 1, index));
      var changed = index !== active;
      if (changed) {
        captureScroll(active);
        active = index;
        for (var i = 0; i < panes.length; i++) {
          if (i === index) {
            panes[i].hidden = false;
            panes[i].style.height = "auto";
          } else {
            panes[i].hidden = true;
          }
        }
        paintTabs();
        measureActive(index, true);
      }
      if (focusChild) focusActive();
      if (changed) {
        restoreScroll(index);
        scheduleMeasure(index, 160);
      }
    }

    function makeReporter(index) {
      return function (contentHeight) {
        if (destroyed) return;
        var value = typeof contentHeight === "number" && isFinite(contentHeight)
          ? Math.ceil(contentHeight)
          : 0;
        if (!(value > 0)) return;
        heights[index] = value;
        if (index !== active) return;
        applyActiveHeight();
        forwardHeight();
      };
    }

    for (var t = 0; t < copy.tabs.length; t++) {
      (function (index) {
        var id = index === 0 ? "tasks" : index === 1 ? "automations" : "review";
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tab";
        btn.id = "tab-" + id;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-controls", "pane-" + id);
        btn.setAttribute("aria-selected", index === active ? "true" : "false");
        btn.tabIndex = index === active ? 0 : -1;
        btn.textContent = copy.tabs[index] || id;
        tabBar.appendChild(btn);
        buttons.push(btn);

        var pane = document.createElement("div");
        pane.className = "pane";
        pane.id = "pane-" + id;
        pane.setAttribute("role", "tabpanel");
        pane.setAttribute("aria-labelledby", "tab-" + id);
        pane.dataset.mode = mode;
        if (index !== active) pane.hidden = true;
        panesEl.appendChild(pane);
        panes.push(pane);
        heights.push(0);
        scrollMemory.push(null);

        var subOptions = {
          mode: mode,
          shortcut: typeof hostOptions.shortcut === "string" ? hostOptions.shortcut : "",
          // The directive belongs to the task list only; the Automations tab
          // must not receive a taskId it will never use.
          directive: index === 0 ? initialDirective : null,
          reportHeight: makeReporter(index),
          close: typeof hostOptions.close === "function" ? hostOptions.close : function () {},
        };
        // The Review tab's "Open Tasks" hands back to the list inside this
        // same shell; main's open-tasks action keeps the surface open.
        if (index === 2) {
          subOptions.openTasks = function () {
            activate(0, true);
          };
        }
        var controller = null;
        try {
          if (index === 0) {
            controller = mountTasks(pane, subOptions);
          } else if (index === 1 && window.PetRunPanel &&
            typeof window.PetRunPanel.mount === "function") {
            controller = window.PetRunPanel.mount(pane, subOptions);
          } else if (index === 2 && window.PetReviewPanel &&
            typeof window.PetReviewPanel.mount === "function") {
            controller = window.PetReviewPanel.mount(pane, subOptions);
          }
        } catch (err) {
          console.warn("Clawd: Tasks tab failed to mount:", id, err && err.message);
          controller = null;
        }
        if (!controller) {
          pane.classList.add("is-unavailable");
          pane.textContent = copy.unavailable;
        }
        mounted.push(controller || null);
      })(t);
    }

    tabBar.addEventListener("click", function (event) {
      var target = event.target;
      var btn = target && typeof target.closest === "function" ? target.closest(".tab") : null;
      if (!btn) return;
      event.preventDefault();
      activate(buttons.indexOf(btn), true);
    });

    tabBar.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      var key = event.key;
      if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return;
      event.preventDefault();
      var focused = sh.activeElement;
      var current = buttons.indexOf(focused);
      if (current < 0) current = active;
      var next;
      if (key === "Home") next = 0;
      else if (key === "End") next = buttons.length - 1;
      else if (key === "ArrowRight") next = (current + 1) % buttons.length;
      else next = (current - 1 + buttons.length) % buttons.length;
      // Arrowing the rail moves selection and keeps focus on the rail so the
      // next Arrow press continues from the new tab. A click still hands
      // focus to the child panel.
      activate(next, false);
      try { buttons[next].focus(); } catch (err) { /* gone */ }
    });

    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", function () {
        if (!destroyed) measureActive(active, true);
      });
      cssLink.addEventListener("error", function () {
        if (!destroyed) measureActive(active, true);
      });
    }

    function onResize() {
      applyActiveHeight();
    }
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(panesEl);
    } else {
      window.addEventListener("resize", onResize);
    }

    measureActive(active, true);
    scheduleMeasure(active, 180);

    function applyDirective(next) {
      if (!next || typeof next !== "object") return;
      var hasTask = typeof next.taskId === "string" && !!next.taskId;
      var wantsList = next.openTasks === true;
      if (!hasTask && !wantsList) return;
      // A reveal is always a list gesture: select the Tasks tab first, then
      // let the panel apply the reveal in place.
      activate(0, false);
      if (hasTask) {
        var child = mounted[0];
        if (child && typeof child.applyDirective === "function") {
          try { child.applyDirective(next); } catch (err) {
            console.warn("Clawd: Tasks reveal failed:", err && err.message);
          }
        }
      }
      focusActive();
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (currentMeasureTimer) {
        clearTimeout(currentMeasureTimer);
        currentMeasureTimer = null;
      }
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch (err) { /* gone */ }
        resizeObserver = null;
      }
      window.removeEventListener("resize", onResize);
      for (var i = 0; i < mounted.length; i++) {
        if (!mounted[i] || typeof mounted[i].destroy !== "function") continue;
        try { mounted[i].destroy(); } catch (err) { /* already gone */ }
      }
      mounted = [];
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    return {
      focus: focusActive,
      destroy: destroy,
      applyDirective: applyDirective,
    };
  }

  window.PetTasksPanel = {
    available: true,
    mount: mount,
  };
})();
