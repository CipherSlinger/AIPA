/**
 * pet-run-panel.js — the Automations panel, the Tasks surface's second tab.
 *
 * It began as a read-only Run Activity view:
 * what has the scheduler been doing? That history is still here, unchanged, but
 * with the React main window retired this page is now the place a user manages
 * automation jobs and answers the one permission request an unattended run is
 * holding. Two views share one surface:
 *
 *   Runs  the live jobs and every remembered run, newest first (the original).
 *   Jobs  the jobs themselves: create/edit/duplicate/delete, enable, run now,
 *         pause all, the global daily budget, Recently deleted, and approval
 *         cards for held runs.
 *
 * Data comes from the channels the app already has: `automation:list` (now
 * carrying a sanitized `approvals` array), `automation:runActivity`,
 * `automation:create/update/clone/delete`, `automation:trash:*`,
 * `automation:setEnabled/runNow/setPausedAll/setGlobalBudget`,
 * `automation:preview` and `automation:approvalRespond`. The catalogue reads
 * for the editor are `prefs:get('workflows')` and `skills:list`. No payload
 * names an arbitrary channel: `preload-pet-surface.js` whitelists every method
 * and validates its arguments before IPC.
 *
 * The menu's `automation:changed` broadcast is retargeted to this window as a
 * bare `pet-menu-runs-updated` signal; the panel re-reads the same channels, so
 * there is one source of truth and no payload shape to keep in sync.
 *
 * It follows the other tab guests: a shadow tree, the surface's tokens,
 * `data-mode` for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the back door) to close the surface.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Automations">
    <header class="head">
      <span class="eyebrow" id="eyebrow">AUTOMATIONS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <div class="views" id="viewSwitch" role="tablist" aria-label="View">
        <button class="view-seg" id="viewRuns" type="button" role="tab" data-view="runs"></button>
        <button class="view-seg" id="viewJobs" type="button" role="tab" data-view="jobs"></button>
      </div>
      <span class="scope" id="scope"></span>
    </header>
    <div class="body" id="body">
      <div class="approvals" id="approvals" hidden>
        <div class="approvals-head">
          <span class="live-pulse" aria-hidden="true"></span>
          <span class="approvals-title" id="approvalsTitle"></span>
          <span class="spacer"></span>
          <span class="approvals-count" id="approvalsCount"></span>
        </div>
        <div class="approvals-list" id="approvalsList" role="list"></div>
      </div>
      <div class="view runs-view" id="runsView">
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
      <div class="view jobs-view" id="jobsView" hidden>
        <div class="jobs-tools" id="jobsTools">
          <button class="mini is-primary" id="newJobBtn" type="button"></button>
          <button class="mini" id="trashToggle" type="button"></button>
          <span class="spacer"></span>
          <button class="mini" id="pauseBtn" type="button"></button>
        </div>
        <div class="limits" id="limitsLine"></div>
        <div class="budget" id="budgetBlock"></div>
        <div class="trash" id="trashBlock" hidden></div>
        <div class="jobs-list" id="jobsList" role="list"></div>
        <div class="empty" id="jobsEmpty" hidden></div>
        <div class="editor-wrap" id="editorWrap" hidden></div>
      </div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrowJobs: "AUTOMATIONS", eyebrowRuns: "RUN ACTIVITY",
      scopeJobs: "JOBS", scopeRuns: "RUNS",
      viewRuns: "Runs", viewJobs: "Jobs", viewGroup: "View",
      searchPlaceholder: "Search runs", searchLabel: "Search runs", clearSearch: "Clear search",
      filterAll: "All", filterOk: "OK", filterFailed: "Failed", outcomeGroup: "Outcome",
      liveTitle: "Running now", readOnlyRuns: "Read-only history · live from scheduler",
      manageNote: "Jobs and approvals · live from scheduler",
      emptyTitle: "No runs yet", emptySub: "Scheduled jobs show their runs here after they finish.",
      noMatches: "No matching runs", noMatchesSub: "Try another name or outcome.",
      back: "Back", idLabel: "Job id", triggerLabel: "Trigger", outcomeLabel: "Outcome",
      durationLabel: "Duration", summaryTitle: "Recorded summary", noSummary: "No summary recorded.",
      statusSuccess: "OK", statusError: "Failed", statusSkipped: "Skipped", statusRunning: "Running",
      sourceManual: "Manual", sourceScheduled: "Scheduled", sourceWatch: "File watch",
      sourceChain: "Chained", sourceUnrecorded: "Not recorded",
      agentLabel: "Agent", agentPlain: "Plain assistant", agentRow: "{name} · {source}",
      agentUnnamed: "Unnamed persona", agentSourceWorkflow: "workflow",
      agentSourceDepartment: "department", agentSourceNone: "none",
      agentReasonJobOverride: "job override", agentReasonWorkflowBinding: "workflow binding",
      agentReasonDepartmentDefault: "department default",
      agentReasonExplicitAssistant: "plain assistant chosen",
      agentReasonNoDepartment: "not filed under a department",
      agentReasonDepartmentUnknown: "department not found",
      agentReasonDepartmentNoPersona: "department has no default persona",
      agentReasonPersonaMissing: "persona missing",
      agentReasonDepartmentUnavailable: "department unreadable",
      agentDegraded: "no agent: {reason}",
      agentDegradedHint: "The job names a department or persona that could not be resolved when the run started, so the run went ahead as the plain assistant. Check the job's department and expert settings to see what is missing.",
      triggerCron: "Cron · {expr}", triggerInterval: "Every {n} min", triggerWatch: "Watch · {path}",
      triggerUnknown: "—",
      ageNow: "now", minutesAgo: "{n}m", hoursAgo: "{n}h", daysAgo: "{n}d",
      durationSeconds: "{s}s", durationMinutes: "{n}m",
      approvalsTitle: "Waiting for you", approvalsCount: "{n}",
      waited: "waiting {age}", approve: "Approve", deny: "Deny",
      approvalGone: "That request is already gone.", approvalAnswered: "Answer sent.",
      approvalFailed: "Could not answer: {error}",
      pauseAll: "Pause all", resumeAll: "Resume all",
      pausedNote: "Scheduled runs are paused.", activeNote: "Scheduled runs are active.",
      limitsMinInterval: "min {n} min", limitsPerHour: "{n}/hour",
      limitsConcurrent: "{n} at once", limitsJobs: "{n}/{max} jobs",
      budgetTitle: "Daily budget", budgetNone: "No daily cap", budgetToday: "{spent} today",
      budgetOf: "{spent} of {limit} today", budgetUnmeasured: "not fully reported",
      budgetPartial: "history clipped", budgetEdit: "Edit", budgetSave: "Save",
      budgetClear: "Clear", budgetInvalid: "Enter a positive amount.",
      budgetFailed: "Could not save: {error}", budgetPlaceholder: "No cap",
      newJob: "New job", recentlyDeleted: "Recently deleted ({n})", recentlyDeletedNone: "Recently deleted",
      trashEmpty: "Nothing deleted.", trashUnreadable: "Could not read recently deleted.",
      trashLoading: "Reading…", trashRestore: "Restore", trashRemove: "Delete forever",
      trashPurge: "Kept {days} days", trashConfirm: "Delete this forever?",
      confirm: "Delete", cancel: "Cancel",
      jobsEmptyTitle: "No automations yet",
      jobsEmptySub: "Schedule a prompt, workflow or skill to run on a clock or a file change.",
      runNowLabel: "Run now", editLabel: "Edit", duplicateLabel: "Duplicate", deleteLabel: "Delete",
      switchOn: "On", switchOff: "Off", switchLabel: "Enabled",
      badgeRunning: "Running", badgeWaiting: "Waiting", badgeOff: "Off",
      badgePaused: "Paused", badgeMissing: "Action missing",
      nextRun: "Next {when}", nextWatch: "Runs on file change", nextNone: "No upcoming run",
      lastRun: "Last {when}", neverRun: "Never run",
      runStarted: "Run started — it is working now.", runStartFailed: "Could not start: {error}",
      jobUpdated: "Saved.", jobCreated: "Created.", jobDeleted: "Moved to Recently deleted.",
      jobDeleteFailed: "Could not delete: {error}", jobCloned: "Created a switched-off copy.",
      jobCloneFailed: "Could not duplicate: {error}", toggleFailed: "Could not change: {error}",
      trashRestored: "Restored.", trashRestoreFailed: "Could not restore: {error}",
      trashRemoved: "Deleted forever.", trashRemoveFailed: "Could not delete: {error}",
      readFailed: "Could not read automations. Try again.",
      readFailedSub: "Check that automations can be read, then try again.",
      retry: "Retry",
      jobDeleteBody: "Move “{name}” to Recently deleted? You can restore it for 30 days.",
      discardTitle: "Discard changes?",
      discardBody: "Your edits to this automation will be lost.",
      discard: "Discard",
      keepEditing: "Keep editing",
      actionWorkflow: "Workflow", actionPrompt: "Prompt", actionSkill: "Skill",
      editorNew: "New automation", editorEdit: "Edit automation", editorBack: "Cancel",
      fieldName: "Name", namePlaceholder: "Nightly briefing",
      fieldAction: "Action", fieldWorkflow: "Workflow", fieldPrompt: "Prompt", fieldSkill: "Skill",
      noWorkflows: "No workflows available.", noSkills: "No skills installed.",
      chooseWorkflow: "Choose a workflow…", chooseSkill: "Choose a skill…",
      missingValue: "missing", promptPlaceholder: "What should this run do?",
      folderLabel: "Working directory", folderPlaceholder: "App default folder",
      fieldSchedule: "Schedule", kindDaily: "Daily", kindWeekly: "Weekly", kindMonthly: "Monthly",
      kindCron: "Cron", kindInterval: "Interval", kindWatch: "File watch",
      fieldHour: "Hour", fieldMinute: "Minute", fieldWeekday: "Day", fieldDay: "Day of month",
      intervalLabel: "Every (minutes)", cronLabel: "Cron expression", watchPathLabel: "Path to watch",
      watchRecursive: "Include subfolders", debounceLabel: "Quiet minutes",
      previewTitle: "Next runs", previewPending: "Checking schedule…", previewNone: "No upcoming run.",
      previewWatch: "Runs when the watched path changes.", previewInvalid: "This schedule is not valid.",
      weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
      enabledLabel: "Enabled", quietLabel: "Stay quiet when it succeeds",
      missedLabel: "Missed while closed", missedRunLabel: "Run once on launch", missedSkipLabel: "Skip",
      retryLabel: "Retry failed runs", spendLabel: "Daily spend limit (USD)",
      spendPlaceholder: "No limit", save: "Save", saving: "Saving…",
      errors: {
        name_required: "A name is required.", name_too_long: "That name is too long.",
        trigger_invalid: "Choose a valid schedule.", watch_path_invalid: "Use an absolute path.",
        cron_invalid: "That cron expression is not valid.", cron_too_frequent: "That schedule runs too often.",
        interval_invalid: "Enter a minute count.", interval_too_short: "The minimum interval is {min} minutes.",
        interval_too_long: "The maximum interval is one week.", cost_limit_invalid: "Enter a positive amount.",
        cost_limit_too_high: "That limit is too high.", action_invalid: "Choose an action.",
        workflow_missing: "That workflow no longer exists.", prompt_required: "Enter a prompt.",
        prompt_too_long: "That prompt is too long.", cwd_not_allowed: "That folder is not allowed.",
        skill_invalid: "Choose a skill.", skill_missing: "That skill is no longer installed.",
        too_many_jobs: "The job limit is reached. Delete one first.",
        not_found: "That job no longer exists.", already_running: "That job is already running.",
        too_many_running: "Too many runs are in progress.", invalid_request: "The request was not valid.",
        not_waiting: "That request is already gone.", chain_cycle: "That chain would loop through {job}.",
        unexpected_error: "Something went wrong."
      }
    },
    zh: {
      eyebrowJobs: "自动化", eyebrowRuns: "运行活动",
      scopeJobs: "任务", scopeRuns: "运行",
      viewRuns: "运行", viewJobs: "任务", viewGroup: "视图",
      searchPlaceholder: "搜索运行", searchLabel: "搜索运行", clearSearch: "清除搜索",
      filterAll: "全部", filterOk: "成功", filterFailed: "失败", outcomeGroup: "结果",
      liveTitle: "正在运行", readOnlyRuns: "只读历史 · 调度器实时同步",
      manageNote: "任务与审批 · 调度器实时同步",
      emptyTitle: "还没有运行记录", emptySub: "定时任务运行结束后会出现在这里。",
      noMatches: "没有匹配的运行", noMatchesSub: "换个任务名或结果试试。",
      back: "返回", idLabel: "任务 ID", triggerLabel: "触发方式", outcomeLabel: "结果",
      durationLabel: "耗时", summaryTitle: "记录的摘要", noSummary: "这次运行没有记录摘要。",
      statusSuccess: "成功", statusError: "失败", statusSkipped: "已跳过", statusRunning: "运行中",
      sourceManual: "手动", sourceScheduled: "定时", sourceWatch: "文件变更",
      sourceChain: "链式", sourceUnrecorded: "未记录",
      agentLabel: "代理", agentPlain: "普通助手", agentRow: "{name} · {source}",
      agentUnnamed: "未命名专家", agentSourceWorkflow: "工作流",
      agentSourceDepartment: "部门", agentSourceNone: "无",
      agentReasonJobOverride: "任务覆盖", agentReasonWorkflowBinding: "工作流绑定",
      agentReasonDepartmentDefault: "部门默认",
      agentReasonExplicitAssistant: "明确选择普通助手",
      agentReasonNoDepartment: "未归属部门",
      agentReasonDepartmentUnknown: "找不到部门",
      agentReasonDepartmentNoPersona: "部门没有默认专家",
      agentReasonPersonaMissing: "专家不存在",
      agentReasonDepartmentUnavailable: "部门无法读取",
      agentDegraded: "没有代理：{reason}",
      agentDegradedHint: "任务指定的部门或专家在启动时没能解析出来，所以这次运行以普通助手继续。检查任务的部门和专家设置即可看到缺了什么。",
      triggerCron: "定时 · {expr}", triggerInterval: "每 {n} 分钟", triggerWatch: "监听 · {path}",
      triggerUnknown: "—",
      ageNow: "刚刚", minutesAgo: "{n} 分", hoursAgo: "{n} 小时", daysAgo: "{n} 天",
      durationSeconds: "{s} 秒", durationMinutes: "{n} 分钟",
      approvalsTitle: "等待你处理", approvalsCount: "{n}",
      waited: "已等待 {age}", approve: "批准", deny: "拒绝",
      approvalGone: "这个请求已经不存在了。", approvalAnswered: "已答复。",
      approvalFailed: "无法答复：{error}",
      pauseAll: "全部暂停", resumeAll: "全部恢复",
      pausedNote: "定时运行已暂停。", activeNote: "定时运行正常。",
      limitsMinInterval: "最短 {n} 分钟", limitsPerHour: "每小时 {n} 次",
      limitsConcurrent: "同时 {n} 个", limitsJobs: "{n}/{max} 个任务",
      budgetTitle: "每日预算", budgetNone: "未设每日上限", budgetToday: "今日 {spent}",
      budgetOf: "今日 {spent} / {limit}", budgetUnmeasured: "花费未完全上报",
      budgetPartial: "历史被截断", budgetEdit: "编辑", budgetSave: "保存",
      budgetClear: "清除", budgetInvalid: "请输入正数。",
      budgetFailed: "无法保存：{error}", budgetPlaceholder: "无上限",
      newJob: "新建任务", recentlyDeleted: "最近删除（{n}）", recentlyDeletedNone: "最近删除",
      trashEmpty: "没有已删除的任务。", trashUnreadable: "没能读取最近删除。",
      trashLoading: "读取中…", trashRestore: "恢复", trashRemove: "永久删除",
      trashPurge: "保留 {days} 天", trashConfirm: "永久删除这个任务？",
      confirm: "删除", cancel: "取消",
      jobsEmptyTitle: "还没有自动化任务",
      jobsEmptySub: "把提示词、工作流或技能安排在定时或文件变更时运行。",
      runNowLabel: "立即运行", editLabel: "编辑", duplicateLabel: "复制", deleteLabel: "删除",
      switchOn: "开", switchOff: "关", switchLabel: "启用",
      badgeRunning: "运行中", badgeWaiting: "等待审批", badgeOff: "已关闭",
      badgePaused: "已暂停", badgeMissing: "动作缺失",
      nextRun: "下次 {when}", nextWatch: "文件变更时运行", nextNone: "没有下次运行",
      lastRun: "上次 {when}", neverRun: "从未运行",
      runStarted: "已启动，正在运行。", runStartFailed: "无法启动：{error}",
      jobUpdated: "已保存。", jobCreated: "已创建。", jobDeleted: "已移到最近删除。",
      jobDeleteFailed: "无法删除：{error}", jobCloned: "已创建一份关闭的副本。",
      jobCloneFailed: "无法复制：{error}", toggleFailed: "无法修改：{error}",
      trashRestored: "已恢复。", trashRestoreFailed: "无法恢复：{error}",
      trashRemoved: "已永久删除。", trashRemoveFailed: "无法删除：{error}",
      readFailed: "没能读取自动化，请重试。",
      readFailedSub: "确认可以读取自动化后重试。",
      retry: "重试",
      jobDeleteBody: "将“{name}”移入最近删除？30 天内可恢复。",
      discardTitle: "放弃更改？",
      discardBody: "对这个自动化的编辑将丢失。",
      discard: "放弃",
      keepEditing: "继续编辑",
      actionWorkflow: "工作流", actionPrompt: "提示词", actionSkill: "技能",
      editorNew: "新建自动化", editorEdit: "编辑自动化", editorBack: "取消",
      fieldName: "名称", namePlaceholder: "每晚简报",
      fieldAction: "动作", fieldWorkflow: "工作流", fieldPrompt: "提示词", fieldSkill: "技能",
      noWorkflows: "没有可用的工作流。", noSkills: "没有安装技能。",
      chooseWorkflow: "选择工作流…", chooseSkill: "选择技能…",
      missingValue: "缺失", promptPlaceholder: "这次运行要做什么？",
      folderLabel: "工作目录", folderPlaceholder: "应用默认目录",
      fieldSchedule: "计划", kindDaily: "每天", kindWeekly: "每周", kindMonthly: "每月",
      kindCron: "Cron", kindInterval: "间隔", kindWatch: "文件监听",
      fieldHour: "小时", fieldMinute: "分钟", fieldWeekday: "星期", fieldDay: "日期",
      intervalLabel: "间隔（分钟）", cronLabel: "Cron 表达式", watchPathLabel: "监听路径",
      watchRecursive: "包含子目录", debounceLabel: "静默分钟",
      previewTitle: "接下来", previewPending: "正在检查计划…", previewNone: "没有下次运行。",
      previewWatch: "监听的路径变化时运行。", previewInvalid: "这个计划无效。",
      weekdays: ["日", "一", "二", "三", "四", "五", "六"],
      enabledLabel: "启用", quietLabel: "成功时保持安静",
      missedLabel: "关闭期间错过", missedRunLabel: "启动后补跑一次", missedSkipLabel: "跳过",
      retryLabel: "失败后重试", spendLabel: "每日花费上限（美元）",
      spendPlaceholder: "无上限", save: "保存", saving: "保存中…",
      errors: {
        name_required: "需要填写名称。", name_too_long: "名称太长。",
        trigger_invalid: "请选择有效的计划。", watch_path_invalid: "请使用绝对路径。",
        cron_invalid: "Cron 表达式无效。", cron_too_frequent: "运行太频繁了。",
        interval_invalid: "请输入分钟数。", interval_too_short: "最短间隔为 {min} 分钟。",
        interval_too_long: "最长间隔为一周。", cost_limit_invalid: "请输入正数。",
        cost_limit_too_high: "上限太高了。", action_invalid: "请选择动作。",
        workflow_missing: "这个工作流已不存在。", prompt_required: "请输入提示词。",
        prompt_too_long: "提示词太长。", cwd_not_allowed: "这个目录不被允许。",
        skill_invalid: "请选择技能。", skill_missing: "这个技能已不再安装。",
        too_many_jobs: "任务数量已达上限，请先删除一个。",
        not_found: "这个任务已不存在。", already_running: "这个任务正在运行。",
        too_many_running: "同时运行的任务太多。", invalid_request: "请求无效。",
        not_waiting: "这个请求已经不存在了。", chain_cycle: "这条链会经过 {job} 形成循环。",
        unexpected_error: "出了点问题。"
      }
    },
    ko: {
      eyebrowJobs: "자동화", eyebrowRuns: "실행 기록",
      scopeJobs: "작업", scopeRuns: "실행",
      viewRuns: "실행", viewJobs: "작업", viewGroup: "보기",
      searchPlaceholder: "실행 검색", searchLabel: "실행 검색", clearSearch: "검색 지우기",
      filterAll: "전체", filterOk: "성공", filterFailed: "실패", outcomeGroup: "결과",
      liveTitle: "지금 실행 중", readOnlyRuns: "읽기 전용 기록 · 스케줄러 실시간",
      manageNote: "작업과 승인 · 스케줄러 실시간",
      emptyTitle: "아직 실행 기록이 없습니다", emptySub: "예약 작업이 끝나면 여기에 표시됩니다.",
      noMatches: "일치하는 실행이 없습니다", noMatchesSub: "다른 작업 이름이나 결과를 시도해 보세요.",
      back: "뒤로", idLabel: "작업 ID", triggerLabel: "트리거", outcomeLabel: "결과",
      durationLabel: "소요 시간", summaryTitle: "기록된 요약", noSummary: "기록된 요약이 없습니다.",
      statusSuccess: "성공", statusError: "실패", statusSkipped: "건너뜀", statusRunning: "실행 중",
      sourceManual: "수동", sourceScheduled: "예약", sourceWatch: "파일 변경",
      sourceChain: "연쇄", sourceUnrecorded: "기록 없음",
      agentLabel: "에이전트", agentPlain: "일반 어시스턴트", agentRow: "{name} · {source}",
      agentUnnamed: "이름 없는 페르소나", agentSourceWorkflow: "워크플로",
      agentSourceDepartment: "부서", agentSourceNone: "없음",
      agentReasonJobOverride: "작업 재정의", agentReasonWorkflowBinding: "워크플로 바인딩",
      agentReasonDepartmentDefault: "부서 기본값",
      agentReasonExplicitAssistant: "일반 어시스턴트 선택",
      agentReasonNoDepartment: "부서 미지정",
      agentReasonDepartmentUnknown: "부서를 찾을 수 없음",
      agentReasonDepartmentNoPersona: "부서 기본 페르소나 없음",
      agentReasonPersonaMissing: "페르소나 없음",
      agentReasonDepartmentUnavailable: "부서를 읽을 수 없음",
      agentDegraded: "에이전트 없음: {reason}",
      agentDegradedHint: "작업이 지정한 부서나 페르소나를 실행 시작 시 확인하지 못해 일반 어시스턴트로 진행했습니다. 작업의 부서 및 전문가 설정에서 누락된 항목을 확인하세요.",
      triggerCron: "예약 · {expr}", triggerInterval: "{n}분마다", triggerWatch: "감시 · {path}",
      triggerUnknown: "—",
      ageNow: "방금", minutesAgo: "{n}분", hoursAgo: "{n}시간", daysAgo: "{n}일",
      durationSeconds: "{s}초", durationMinutes: "{n}분",
      approvalsTitle: "확인을 기다림", approvalsCount: "{n}",
      waited: "{age} 대기", approve: "승인", deny: "거부",
      approvalGone: "이 요청은 이미 사라졌습니다.", approvalAnswered: "응답을 보냈습니다.",
      approvalFailed: "응답할 수 없습니다: {error}",
      pauseAll: "모두 일시정지", resumeAll: "모두 재개",
      pausedNote: "예약 실행이 일시정지되었습니다.", activeNote: "예약 실행이 정상입니다.",
      limitsMinInterval: "최소 {n}분", limitsPerHour: "시간당 {n}회",
      limitsConcurrent: "동시 {n}개", limitsJobs: "{n}/{max}개 작업",
      budgetTitle: "일일 예산", budgetNone: "일일 상한 없음", budgetToday: "오늘 {spent}",
      budgetOf: "오늘 {spent} / {limit}", budgetUnmeasured: "지출 일부 미보고",
      budgetPartial: "기록 잘림", budgetEdit: "편집", budgetSave: "저장",
      budgetClear: "지우기", budgetInvalid: "양수를 입력하세요.",
      budgetFailed: "저장할 수 없습니다: {error}", budgetPlaceholder: "상한 없음",
      newJob: "새 작업", recentlyDeleted: "최근 삭제({n})", recentlyDeletedNone: "최근 삭제",
      trashEmpty: "삭제된 작업이 없습니다.", trashUnreadable: "최근 삭제를 읽지 못했습니다.",
      trashLoading: "읽는 중…", trashRestore: "복원", trashRemove: "영구 삭제",
      trashPurge: "{days}일 보관", trashConfirm: "영구 삭제할까요?",
      confirm: "삭제", cancel: "취소",
      jobsEmptyTitle: "아직 자동화가 없습니다",
      jobsEmptySub: "프롬프트, 워크플로 또는 스킬을 시계나 파일 변경에 맞춰 실행하세요.",
      runNowLabel: "지금 실행", editLabel: "편집", duplicateLabel: "복제", deleteLabel: "삭제",
      switchOn: "켜짐", switchOff: "꺼짐", switchLabel: "사용",
      badgeRunning: "실행 중", badgeWaiting: "승인 대기", badgeOff: "꺼짐",
      badgePaused: "일시정지", badgeMissing: "동작 없음",
      nextRun: "다음 {when}", nextWatch: "파일 변경 시 실행", nextNone: "다음 실행 없음",
      lastRun: "마지막 {when}", neverRun: "실행한 적 없음",
      runStarted: "시작되었습니다 — 지금 실행 중입니다.", runStartFailed: "시작할 수 없습니다: {error}",
      jobUpdated: "저장했습니다.", jobCreated: "만들었습니다.", jobDeleted: "최근 삭제로 이동했습니다.",
      jobDeleteFailed: "삭제할 수 없습니다: {error}", jobCloned: "꺼진 사본을 만들었습니다.",
      jobCloneFailed: "복제할 수 없습니다: {error}", toggleFailed: "변경할 수 없습니다: {error}",
      trashRestored: "복원했습니다.", trashRestoreFailed: "복원할 수 없습니다: {error}",
      trashRemoved: "영구 삭제했습니다.", trashRemoveFailed: "삭제할 수 없습니다: {error}",
      readFailed: "자동화를 읽지 못했습니다. 다시 시도하세요.",
      readFailedSub: "자동화를 읽을 수 있는지 확인한 뒤 다시 시도하세요.",
      retry: "다시 시도",
      jobDeleteBody: "“{name}”을(를) 최근 삭제됨으로 이동할까요? 30일 동안 복원할 수 있습니다.",
      discardTitle: "변경 사항을 버릴까요?",
      discardBody: "이 자동화에 대한 편집 내용이 사라집니다.",
      discard: "버리기",
      keepEditing: "계속 편집",
      actionWorkflow: "워크플로", actionPrompt: "프롬프트", actionSkill: "스킬",
      editorNew: "새 자동화", editorEdit: "자동화 편집", editorBack: "취소",
      fieldName: "이름", namePlaceholder: "매일 밤 브리핑",
      fieldAction: "동작", fieldWorkflow: "워크플로", fieldPrompt: "프롬프트", fieldSkill: "스킬",
      noWorkflows: "사용 가능한 워크플로가 없습니다.", noSkills: "설치된 스킬이 없습니다.",
      chooseWorkflow: "워크플로 선택…", chooseSkill: "스킬 선택…",
      missingValue: "없음", promptPlaceholder: "이 실행이 무엇을 해야 하나요?",
      folderLabel: "작업 디렉터리", folderPlaceholder: "앱 기본 폴더",
      fieldSchedule: "일정", kindDaily: "매일", kindWeekly: "매주", kindMonthly: "매월",
      kindCron: "Cron", kindInterval: "간격", kindWatch: "파일 감시",
      fieldHour: "시", fieldMinute: "분", fieldWeekday: "요일", fieldDay: "일",
      intervalLabel: "간격(분)", cronLabel: "Cron 식", watchPathLabel: "감시 경로",
      watchRecursive: "하위 폴더 포함", debounceLabel: "조용한 분",
      previewTitle: "다음 실행", previewPending: "일정 확인 중…", previewNone: "다음 실행이 없습니다.",
      previewWatch: "감시 경로가 바뀌면 실행합니다.", previewInvalid: "이 일정은 유효하지 않습니다.",
      weekdays: ["일", "월", "화", "수", "목", "금", "토"],
      enabledLabel: "사용", quietLabel: "성공 시 조용히",
      missedLabel: "닫힌 동안 놓침", missedRunLabel: "시작 시 한 번 실행", missedSkipLabel: "건너뛰기",
      retryLabel: "실패 시 재시도", spendLabel: "일일 지출 한도(USD)",
      spendPlaceholder: "한도 없음", save: "저장", saving: "저장 중…",
      errors: {
        name_required: "이름이 필요합니다.", name_too_long: "이름이 너무 깁니다.",
        trigger_invalid: "유효한 일정을 선택하세요.", watch_path_invalid: "절대 경로를 사용하세요.",
        cron_invalid: "Cron 식이 유효하지 않습니다.", cron_too_frequent: "너무 자주 실행됩니다.",
        interval_invalid: "분을 입력하세요.", interval_too_short: "최소 간격은 {min}분입니다.",
        interval_too_long: "최대 간격은 일주일입니다.", cost_limit_invalid: "양수를 입력하세요.",
        cost_limit_too_high: "한도가 너무 높습니다.", action_invalid: "동작을 선택하세요.",
        workflow_missing: "해당 워크플로가 없습니다.", prompt_required: "프롬프트를 입력하세요.",
        prompt_too_long: "프롬프트가 너무 깁니다.", cwd_not_allowed: "허용되지 않는 폴더입니다.",
        skill_invalid: "스킬을 선택하세요.", skill_missing: "해당 스킬이 설치되어 있지 않습니다.",
        too_many_jobs: "작업 한도에 도달했습니다. 먼저 하나를 삭제하세요.",
        not_found: "해당 작업이 없습니다.", already_running: "이 작업은 이미 실행 중입니다.",
        too_many_running: "동시 실행이 너무 많습니다.", invalid_request: "요청이 유효하지 않습니다.",
        not_waiting: "이 요청은 이미 사라졌습니다.", chain_cycle: "이 체인은 {job}을 거쳐 순환합니다.",
        unexpected_error: "문제가 발생했습니다."
      }
    }
  };

  var RUN_STATUSES = { success: true, error: true, skipped: true };

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-run-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.runPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var viewSwitch = sh.getElementById("viewSwitch");
    var viewRunsBtn = sh.getElementById("viewRuns");
    var viewJobsBtn = sh.getElementById("viewJobs");
    var approvalsEl = sh.getElementById("approvals");
    var approvalsTitleEl = sh.getElementById("approvalsTitle");
    var approvalsCountEl = sh.getElementById("approvalsCount");
    var approvalsListEl = sh.getElementById("approvalsList");
    var runsViewEl = sh.getElementById("runsView");
    var toolsEl = runsViewEl.querySelector(".tools");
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
    var jobsViewEl = sh.getElementById("jobsView");
    var jobsToolsEl = sh.getElementById("jobsTools");
    var newJobBtn = sh.getElementById("newJobBtn");
    var trashToggleBtn = sh.getElementById("trashToggle");
    var pauseBtn = sh.getElementById("pauseBtn");
    var limitsLineEl = sh.getElementById("limitsLine");
    var budgetBlockEl = sh.getElementById("budgetBlock");
    var trashBlockEl = sh.getElementById("trashBlock");
    var jobsListEl = sh.getElementById("jobsList");
    var jobsEmptyEl = sh.getElementById("jobsEmpty");
    var editorWrapEl = sh.getElementById("editorWrap");
    var footNoteEl = sh.getElementById("footNote");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      view: "runs",
      jobs: [],
      runs: [],
      approvals: [],
      limits: null,
      workflows: [],
      skills: [],
      catalogLoaded: false,
      query: "",
      outcome: "all",
      selectedKey: "",
      booted: false,
      closing: false,
      loading: false,
      readFailed: false,
      loadToken: 0,
      editorPreviewToken: 0,
      reloadTimer: null,
      heightFrame: null,
      statusTimer: null,
      statusText: "",
      statusError: false,
      busyId: "",
      confirmDialog: null,
      approvalBusy: "",
      editor: null,
      editorRefs: null,
      editorPreviewTimer: null,
      trash: { open: false, entries: null, error: false, loading: false },
      budget: { open: false, draft: null, busy: false, error: "" }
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
    function textOf(value, fallback) {
      return typeof value === "string" && value ? value : (fallback || "");
    }
    function finite(value) { return typeof value === "number" && isFinite(value); }

    function errorText(code, detail) {
      var copy = t();
      if (!code) return copy.errors.unexpected_error;
      var message = copy.errors[code];
      if (!message) return String(code);
      if (code === "interval_too_short") {
        var min = state.limits && finite(state.limits.minIntervalMinutes)
          ? state.limits.minIntervalMinutes : 5;
        return fmt(message, { min: min });
      }
      if (code === "chain_cycle") return fmt(message, { job: detail || "" });
      return message;
    }

    // ── Normalization ────────────────────────────────────────────────────────
    // The IPC payloads are another process's data. Only the fields this page
    // paints are kept; a record without the identity it needs is not a row.
    function normalizeTrigger(raw) {
      if (!raw || typeof raw !== "object") return { kind: "unknown" };
      if (raw.kind === "cron" && typeof raw.expr === "string" && raw.expr) {
        return { kind: "cron", expr: raw.expr };
      }
      if (raw.kind === "interval" && finite(raw.minutes)) {
        return { kind: "interval", minutes: Math.max(1, Math.floor(raw.minutes)) };
      }
      if (raw.kind === "watch" && typeof raw.path === "string" && raw.path) {
        return {
          kind: "watch",
          path: raw.path,
          recursive: raw.recursive !== false,
          debounceMinutes: finite(raw.debounceMinutes) ? Math.floor(raw.debounceMinutes) : 5
        };
      }
      return { kind: "unknown" };
    }
    function normalizeAction(raw) {
      if (!raw || typeof raw !== "object") return { kind: "unknown" };
      if (raw.kind === "workflow" && typeof raw.workflowId === "string" && raw.workflowId) {
        return { kind: "workflow", workflowId: raw.workflowId };
      }
      if (raw.kind === "prompt" && typeof raw.prompt === "string" && raw.prompt) {
        return {
          kind: "prompt",
          prompt: raw.prompt,
          cwd: typeof raw.cwd === "string" && raw.cwd ? raw.cwd : ""
        };
      }
      if (raw.kind === "skill" && (raw.skillSource === "personal" || raw.skillSource === "project") &&
        typeof raw.skillDir === "string") {
        return { kind: "skill", skillSource: raw.skillSource, skillDir: raw.skillDir };
      }
      return { kind: "unknown" };
    }
    function normalizeWaiting(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.requestId !== "string" || !raw.requestId) return null;
      if (!finite(raw.since) || raw.since <= 0) return null;
      if (typeof raw.subject !== "string" || !raw.subject) return null;
      return { requestId: raw.requestId, since: raw.since, subject: raw.subject };
    }
    function normalizeJob(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      var status = raw.lastStatus;
      return {
        id: raw.id,
        name: textOf(raw.name, raw.id),
        enabled: raw.enabled === true,
        running: raw.running === true,
        // Derived live state: the agent the running job resolved at start.
        runningAgent: normalizeAgent(raw.runningAgent),
        pausedAll: raw.pausedAll === true,
        actionMissing: raw.actionMissing === true,
        failureStreak: finite(raw.failureStreak) ? raw.failureStreak : 0,
        lastStatus: (status === "success" || status === "error" || status === "skipped" || status === "running")
          ? status : null,
        quietOnSuccess: raw.quietOnSuccess === true,
        retryOnFailure: raw.retryOnFailure === true,
        missedRunPolicy: raw.missedRunPolicy === "skip" ? "skip" : "run",
        lastRunAt: finite(raw.lastRunAt) ? raw.lastRunAt : 0,
        nextRunAt: finite(raw.nextRunAt) ? raw.nextRunAt : null,
        dailyCostLimitUsd: finite(raw.dailyCostLimitUsd) ? raw.dailyCostLimitUsd : undefined,
        trigger: normalizeTrigger(raw.trigger),
        action: normalizeAction(raw.action),
        waitingApproval: normalizeWaiting(raw.waitingApproval)
      };
    }
    function normalizeApproval(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.jobId !== "string" || !raw.jobId) return null;
      if (typeof raw.requestId !== "string" || !raw.requestId) return null;
      if (typeof raw.subject !== "string" || !raw.subject) return null;
      if (!finite(raw.since) || raw.since <= 0) return null;
      return {
        jobId: raw.jobId,
        requestId: raw.requestId,
        jobName: textOf(raw.jobName, raw.jobId),
        subject: raw.subject,
        since: raw.since,
        key: raw.jobId + "\u0000" + raw.requestId
      };
    }
    function normalizeLimits(raw) {
      if (!raw || typeof raw !== "object") return null;
      return {
        minIntervalMinutes: finite(raw.minIntervalMinutes) ? raw.minIntervalMinutes : 5,
        maxRunsPerHour: finite(raw.maxRunsPerHour) ? raw.maxRunsPerHour : 12,
        maxConcurrentRuns: finite(raw.maxConcurrentRuns) ? raw.maxConcurrentRuns : 2,
        maxJobs: finite(raw.maxJobs) ? raw.maxJobs : 50,
        pausedAll: raw.pausedAll === true,
        globalDailyCostLimitUsd: finite(raw.globalDailyCostLimitUsd) ? raw.globalDailyCostLimitUsd : undefined,
        globalSpend: raw.globalSpend && typeof raw.globalSpend === "object" ? {
          measuredUsd: finite(raw.globalSpend.measuredUsd) ? raw.globalSpend.measuredUsd : undefined,
          unreportedRuns: finite(raw.globalSpend.unreportedRuns) ? raw.globalSpend.unreportedRuns : 0,
          unmeasured: raw.globalSpend.unmeasured === true,
          partial: raw.globalSpend.partial === true
        } : undefined
      };
    }
    function normalizeWorkflow(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.id !== "string" || !raw.id) return null;
      return { id: raw.id, name: textOf(raw.name, raw.id) };
    }
    function normalizeSkill(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (raw.source !== "personal" && raw.source !== "project") return null;
      if (typeof raw.skillDir !== "string") return null;
      return {
        name: textOf(raw.name, raw.skillDir || "SKILL.md"),
        source: raw.source,
        skillDir: raw.skillDir
      };
    }
    function normalizeSource(raw) {
      return raw === "manual" || raw === "scheduled" || raw === "watch" || raw === "chain" ? raw : "";
    }
    // Which source may carry which reason; mirrors main's run-agent receipt so
    // a malformed or hand-edited digest is dropped rather than shown as a fact.
    var AGENT_REASON_SOURCE = {
      "job-override": "workflow",
      "workflow-binding": "workflow",
      "department-default": "department",
      "explicit-assistant": "none",
      "no-department": "none",
      "department-unknown": "none",
      "department-no-persona": "none",
      "persona-missing": "none",
      "department-unavailable": "none"
    };
    function clippedAgentText(value) {
      if (typeof value !== "string") return "";
      var text = value.replace(/\s+/g, " ").trim();
      return text.length > 200 ? text.slice(0, 200) : text;
    }
    function normalizeAgent(raw) {
      if (!raw || typeof raw !== "object") return null;
      var source = raw.source;
      if (source !== "workflow" && source !== "department" && source !== "none") return null;
      if (typeof raw.reason !== "string" || AGENT_REASON_SOURCE[raw.reason] !== source) return null;
      var personaId = clippedAgentText(raw.personaId);
      var personaName = clippedAgentText(raw.personaName);
      if (source === "department" && (!personaId || !personaName)) return null;
      if (source === "none") {
        if (personaName) return null;
        if (personaId && raw.reason !== "persona-missing") return null;
      }
      return {
        source: source,
        reason: raw.reason,
        personaId: personaId,
        personaName: personaName
      };
    }
    // Reasons where the agent was lost (missing/unknown department or persona)
    // rather than deliberately absent. Mirrors the renderer's warning set.
    var AGENT_DEGRADED_REASONS = {
      "department-unknown": true,
      "department-no-persona": true,
      "persona-missing": true,
      "department-unavailable": true
    };
    function isDegradedAgent(agent) {
      return !!agent && agent.source === "none" && AGENT_DEGRADED_REASONS[agent.reason] === true;
    }
    function agentDegradedText(agent) {
      var copy = t();
      return fmt(copy.agentDegraded, { reason: agentReasonText(agent.reason) });
    }
    function normalizeRun(raw) {
      if (!raw || typeof raw !== "object") return null;
      if (typeof raw.jobId !== "string" || !raw.jobId) return null;
      var run = raw.run;
      if (!run || typeof run !== "object") return null;
      if (!RUN_STATUSES[run.status]) return null;
      if (!finite(run.startedAt) || run.startedAt <= 0) return null;
      return {
        jobId: raw.jobId,
        jobName: textOf(raw.jobName, raw.jobId),
        status: run.status,
        startedAt: run.startedAt,
        durationMs: finite(run.durationMs) && run.durationMs >= 0 ? run.durationMs : null,
        error: typeof run.error === "string" && run.error ? run.error : "",
        source: normalizeSource(run.source),
        agent: normalizeAgent(run.agent),
        key: ""
      };
    }
    function adoptJobs(raw) {
      if (!raw || typeof raw !== "object" || raw.ok === false || !Array.isArray(raw.jobs)) return false;
      state.jobs = raw.jobs.map(normalizeJob).filter(function (job) { return job !== null; });
      state.limits = raw.limits ? normalizeLimits(raw.limits) : null;
      state.approvals = asArray(raw.approvals).map(normalizeApproval)
        .filter(function (a) { return a !== null; });
      return true;
    }
    function adoptRuns(raw) {
      if (!raw || typeof raw !== "object") return false;
      var list;
      if (Array.isArray(raw)) list = raw;
      else if (Array.isArray(raw.rows)) list = raw.rows;
      else return false;
      var rows = list.map(normalizeRun).filter(function (row) { return row !== null; });
      rows.sort(function (a, b) {
        if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt;
        return a.jobId < b.jobId ? -1 : (a.jobId > b.jobId ? 1 : 0);
      });
      var lastBase = "";
      var duplicate = 0;
      for (var i = 0; i < rows.length; i++) {
        var base = rows[i].jobId + "@" + rows[i].startedAt;
        duplicate = base === lastBase ? duplicate + 1 : 0;
        lastBase = base;
        rows[i].key = duplicate ? base + "#" + duplicate : base;
      }
      state.runs = rows;
      return true;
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
          s: seconds < 10 ? seconds.toFixed(1).replace(/\.0$/, "") : String(Math.round(seconds))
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
    function agentSourceText(source) {
      var copy = t();
      if (source === "workflow") return copy.agentSourceWorkflow;
      if (source === "department") return copy.agentSourceDepartment;
      return copy.agentSourceNone;
    }
    function agentReasonText(reason) {
      var copy = t();
      if (reason === "job-override") return copy.agentReasonJobOverride;
      if (reason === "workflow-binding") return copy.agentReasonWorkflowBinding;
      if (reason === "department-default") return copy.agentReasonDepartmentDefault;
      if (reason === "explicit-assistant") return copy.agentReasonExplicitAssistant;
      if (reason === "no-department") return copy.agentReasonNoDepartment;
      if (reason === "department-unknown") return copy.agentReasonDepartmentUnknown;
      if (reason === "department-no-persona") return copy.agentReasonDepartmentNoPersona;
      if (reason === "persona-missing") return copy.agentReasonPersonaMissing;
      if (reason === "department-unavailable") return copy.agentReasonDepartmentUnavailable;
      return String(reason || "");
    }
    function agentRowText(agent) {
      if (!agent || agent.source === "none") return "";
      var copy = t();
      var name = agent.personaName || agent.personaId || copy.agentUnnamed;
      return fmt(copy.agentRow, { name: name, source: agentSourceText(agent.source) });
    }
    function agentDetailText(agent) {
      if (!agent) return "";
      var copy = t();
      var source = agentSourceText(agent.source);
      var reason = agentReasonText(agent.reason);
      if (agent.source === "none") {
        var missing = agent.personaId ? " " + agent.personaId : "";
        return copy.agentPlain + " · " + source + " (" + reason + missing + ")";
      }
      var name = agent.personaName || agent.personaId || copy.agentUnnamed;
      if (agent.source === "workflow" && !agent.personaName && agent.personaId) {
        name = agent.personaId;
      }
      return name + " · " + source + " (" + reason + ")";
    }
    function triggerText(trigger) {
      var copy = t();
      if (!trigger || trigger.kind === "unknown") return copy.triggerUnknown;
      if (trigger.kind === "cron") return fmt(copy.triggerCron, { expr: trigger.expr });
      if (trigger.kind === "interval") return fmt(copy.triggerInterval, { n: trigger.minutes });
      return fmt(copy.triggerWatch, { path: trigger.path });
    }
    function workflowName(id) {
      for (var i = 0; i < state.workflows.length; i++) {
        if (state.workflows[i].id === id) return state.workflows[i].name;
      }
      return "";
    }
    function skillName(source, dir) {
      for (var i = 0; i < state.skills.length; i++) {
        if (state.skills[i].source === source && state.skills[i].skillDir === dir) {
          return state.skills[i].name;
        }
      }
      return "";
    }
    function firstLine(value) {
      var line = String(value || "").split(/\r?\n/)[0];
      return line.length > 48 ? line.slice(0, 47) + "…" : line;
    }
    function actionText(action) {
      var copy = t();
      if (!action || action.kind === "unknown") return copy.missingValue;
      if (action.kind === "workflow") {
        return copy.actionWorkflow + " · " + (workflowName(action.workflowId) || action.workflowId);
      }
      if (action.kind === "prompt") return copy.actionPrompt + " · " + firstLine(action.prompt);
      var name = skillName(action.skillSource, action.skillDir) || action.skillDir || "SKILL.md";
      return copy.actionSkill + " · " + name;
    }
    function money(value) {
      return "$" + (Math.round(value * 100) / 100).toFixed(2);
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
    function visibleRuns() { return state.runs.filter(runMatches); }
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

    // ── Status + chrome ──────────────────────────────────────────────────────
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
      paintFoot();
      reportHeight();
    }
    function paintFoot() {
      var copy = t();
      var jobsView = state.view === "jobs";
      footNoteEl.textContent = state.statusText || (jobsView ? copy.manageNote : copy.readOnlyRuns);
      footNoteEl.classList.toggle("is-error", state.statusError);
    }
    function paintChrome() {
      var copy = t();
      var jobsView = state.view === "jobs";
      eyebrowEl.textContent = jobsView ? copy.eyebrowJobs : copy.eyebrowRuns;
      panel.setAttribute("aria-label", eyebrowEl.textContent);
      // The view switch already names the current view; a second scope word
      // beside it would only repeat it.
      scopeEl.textContent = "";
      var count = jobsView ? state.jobs.length : visibleRuns().length;
      countEl.textContent = String(count);
      countEl.setAttribute("data-zero", count === 0 ? "true" : "false");
      viewSwitch.setAttribute("aria-label", copy.viewGroup);
      viewRunsBtn.textContent = copy.viewRuns;
      viewJobsBtn.textContent = copy.viewJobs;
      viewRunsBtn.setAttribute("aria-selected", jobsView ? "false" : "true");
      viewJobsBtn.setAttribute("aria-selected", jobsView ? "true" : "false");
      viewRunsBtn.classList.toggle("is-active", !jobsView);
      viewJobsBtn.classList.toggle("is-active", jobsView);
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
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      paintFoot();
    }

    function el(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    }
    function appendSep(parent) {
      parent.appendChild(el("span", "sep", "·"));
    }
    function makeBadge(label, cls) {
      return el("span", "badge" + (cls ? " " + cls : ""), label);
    }
    function makeEmpty(kind) {
      var copy = t();
      var wrap = el("div", "empty-box");
      var title = el("span", "empty-title");
      var sub = el("span", "empty-sub");
      if (kind === "search") {
        title.textContent = copy.noMatches;
        sub.textContent = copy.noMatchesSub;
      } else if (kind === "failed") {
        title.textContent = copy.readFailed;
        sub.textContent = copy.readFailedSub;
        var retry = el("button", "mini is-primary", copy.retry);
        retry.type = "button";
        retry.addEventListener("click", function (event) {
          event.preventDefault();
          reload(true);
        });
        wrap.appendChild(title);
        wrap.appendChild(sub);
        wrap.appendChild(retry);
        return wrap;
      } else if (kind === "jobs") {
        title.textContent = copy.jobsEmptyTitle;
        sub.textContent = copy.jobsEmptySub;
      } else {
        title.textContent = copy.emptyTitle;
        sub.textContent = copy.emptySub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    // ── Held approvals ───────────────────────────────────────────────────────
    // A card is the only place an unattended run's permission request can be
    // answered. The request id is part of the call: approving one ask never
    // becomes a rule for the job.
    function respondApproval(approval, approved) {
      if (!api || typeof api.respondApproval !== "function") return;
      if (state.approvalBusy) return;
      state.approvalBusy = approval.key;
      paintApprovals();
      function finish() {
        state.approvalBusy = "";
        reload(true);
      }
      Promise.resolve(api.respondApproval(approval.jobId, approval.requestId, approved))
        .then(function (result) {
          if (result && result.ok) {
            showStatus(approved ? t().approve + " · " + t().approvalAnswered : t().deny + " · " + t().approvalAnswered, false);
          } else if (result && result.error === "not_waiting") {
            // The card is stale: the wait timed out, the run ended, or another
            // click answered it. Say it is gone instead of reporting success.
            showStatus(t().approvalGone, true);
          } else {
            showStatus(fmt(t().approvalFailed, { error: errorText(result && result.error) }), true);
          }
        })
        .catch(function (err) {
          showStatus(fmt(t().approvalFailed, { error: errorText("unexpected_error") }), true);
        })
        .then(finish, finish);
    }
    function paintApprovals() {
      var copy = t();
      approvalsListEl.textContent = "";
      var list = state.approvals;
      approvalsEl.hidden = list.length === 0;
      if (!list.length) return;
      approvalsTitleEl.textContent = copy.approvalsTitle;
      approvalsCountEl.textContent = fmt(copy.approvalsCount, { n: list.length });
      for (var i = 0; i < list.length; i++) {
        (function (approval) {
          var card = el("div", "approval-card");
          card.setAttribute("role", "listitem");
          card.dataset.key = approval.key;
          var head = el("div", "approval-head");
          head.appendChild(el("span", "approval-job", approval.jobName));
          var waited = el("span", "approval-waited",
            fmt(copy.waited, { age: relativeAge(approval.since) }));
          waited.title = formatWhen(approval.since);
          head.appendChild(waited);
          card.appendChild(head);
          var subject = el("pre", "approval-subject", approval.subject);
          card.appendChild(subject);
          var actions = el("div", "approval-actions");
          var busy = state.approvalBusy === approval.key;
          var approve = el("button", "mini is-ok", copy.approve);
          approve.type = "button";
          approve.disabled = busy;
          approve.addEventListener("click", function (event) {
            event.preventDefault();
            respondApproval(approval, true);
          });
          var deny = el("button", "mini is-danger", copy.deny);
          deny.type = "button";
          deny.disabled = busy;
          deny.addEventListener("click", function (event) {
            event.preventDefault();
            respondApproval(approval, false);
          });
          actions.appendChild(approve);
          actions.appendChild(deny);
          card.appendChild(actions);
          approvalsListEl.appendChild(card);
        })(list[i]);
      }
    }

    // ── Runs view ────────────────────────────────────────────────────────────
    function makeLiveRow(job) {
      var copy = t();
      var row = el("div", "live-row");
      row.setAttribute("role", "listitem");
      row.dataset.id = job.id;
      var dot = el("span", "live-dot");
      dot.setAttribute("aria-hidden", "true");
      row.appendChild(dot);
      var body = el("span", "live-body");
      body.appendChild(el("span", "live-name", job.name));
      var meta = el("span", "live-meta");
      var sep = function () { if (meta.childNodes.length) appendSep(meta); };
      var age = relativeAge(job.lastRunAt);
      if (age) meta.appendChild(document.createTextNode(age));
      var agentLabel = agentRowText(job.runningAgent);
      if (agentLabel) {
        sep();
        meta.appendChild(el("span", "agent", agentLabel));
      } else if (isDegradedAgent(job.runningAgent)) {
        sep();
        var liveWarn = el("span", "agent is-warn", agentDegradedText(job.runningAgent));
        liveWarn.title = copy.agentDegradedHint;
        meta.appendChild(liveWarn);
      }
      sep();
      meta.appendChild(el("span", null, statusText("running")));
      body.appendChild(meta);
      row.appendChild(body);
      return row;
    }
    function makeRunRow(row) {
      var btn = el("button", "row");
      btn.type = "button";
      btn.dataset.id = row.key;
      btn.setAttribute("aria-label", row.jobName + " · " + statusText(row.status));
      var rail = el("span", "row-rail " + statusClass(row.status));
      rail.setAttribute("aria-hidden", "true");
      btn.appendChild(rail);
      var body = el("span", "row-body");
      body.appendChild(el("span", "title", row.jobName));
      var meta = el("span", "meta");
      meta.appendChild(el("span", null, relativeAge(row.startedAt) || formatWhen(row.startedAt)));
      appendSep(meta);
      meta.appendChild(el("span", "outcome " + statusClass(row.status), statusText(row.status)));
      var agentLabel = agentRowText(row.agent);
      if (agentLabel) {
        appendSep(meta);
        meta.appendChild(el("span", "agent", agentLabel));
      } else if (isDegradedAgent(row.agent)) {
        appendSep(meta);
        var warn = el("span", "agent is-warn", agentDegradedText(row.agent));
        warn.title = t().agentDegradedHint;
        meta.appendChild(warn);
      }
      var duration = durationText(row.durationMs);
      if (duration) {
        appendSep(meta);
        meta.appendChild(el("span", null, duration));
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
    function paintRunsList() {
      var runs = visibleRuns();
      listEl.textContent = "";
      emptyEl.textContent = "";
      detailEl.textContent = "";
      listEl.hidden = false;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      paintLive();
      if (!runs.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.readFailed ? "failed"
          : (state.query || state.outcome !== "all" ? "search" : "empty")));
        return;
      }
      for (var i = 0; i < runs.length; i++) listEl.appendChild(makeRunRow(runs[i]));
    }
    function detailField(labelText, valueText, className, titleText) {
      var field = el("div", "detail-field");
      field.appendChild(el("span", "detail-field-label", labelText));
      var value = el("span", "detail-field-value" + (className ? " " + className : ""), valueText);
      if (titleText) value.title = titleText;
      field.appendChild(value);
      return field;
    }
    function paintRunDetail(row) {
      var copy = t();
      var job = jobById(row.jobId);
      liveEl.hidden = true;
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";

      var head = el("div", "detail-head");
      var back = el("button", "back-btn", "‹ " + copy.back);
      back.type = "button";
      back.id = "backBtn";
      back.addEventListener("click", function (event) {
        event.preventDefault();
        goBackToList();
      });
      head.appendChild(back);
      head.appendChild(el("span", "detail-badge " + statusClass(row.status), statusText(row.status)));
      detailEl.appendChild(head);

      detailEl.appendChild(el("h2", "detail-title", row.jobName));
      var meta = el("div", "detail-meta");
      meta.appendChild(el("span", null, formatWhen(row.startedAt)));
      appendSep(meta);
      meta.appendChild(el("span", null, sourceText(row.source)));
      detailEl.appendChild(meta);

      var idLine = el("div", "detail-id");
      idLine.appendChild(el("span", "detail-id-label", copy.idLabel));
      idLine.appendChild(el("code", "detail-id-value", row.jobId));
      detailEl.appendChild(idLine);

      var fields = el("div", "detail-fields");
      fields.appendChild(detailField(copy.triggerLabel, job ? triggerText(job.trigger) : copy.triggerUnknown));
      fields.appendChild(detailField(copy.outcomeLabel, statusText(row.status), statusClass(row.status)));
      fields.appendChild(detailField(copy.durationLabel, durationText(row.durationMs) || "—"));
      if (row.agent) {
        var degradedAgent = isDegradedAgent(row.agent);
        fields.appendChild(detailField(
          copy.agentLabel,
          agentDetailText(row.agent),
          degradedAgent ? "is-warn" : undefined,
          degradedAgent ? copy.agentDegradedHint : undefined
        ));
      }
      detailEl.appendChild(fields);

      var section = el("section", "section");
      section.appendChild(el("h3", "section-title", copy.summaryTitle));
      var summary = el("pre", row.error ? "summary" : "summary is-empty", row.error || copy.noSummary);
      section.appendChild(summary);
      detailEl.appendChild(section);
    }

    // ── Jobs view ────────────────────────────────────────────────────────────
    function limitsText() {
      var copy = t();
      var limits = state.limits;
      if (!limits) return "";
      var parts = [];
      parts.push(fmt(copy.limitsMinInterval, { n: limits.minIntervalMinutes }));
      parts.push(fmt(copy.limitsPerHour, { n: limits.maxRunsPerHour }));
      parts.push(fmt(copy.limitsConcurrent, { n: limits.maxConcurrentRuns }));
      parts.push(fmt(copy.limitsJobs, { n: state.jobs.length, max: limits.maxJobs }));
      return parts.join(" · ");
    }
    function paintBudget() {
      var copy = t();
      var budget = state.budget;
      budgetBlockEl.textContent = "";
      var head = el("div", "budget-head");
      head.appendChild(el("span", "budget-title", copy.budgetTitle));
      var spent = state.limits && state.limits.globalSpend;
      var limit = state.limits ? state.limits.globalDailyCostLimitUsd : undefined;
      var spentText = spent && finite(spent.measuredUsd) ? money(spent.measuredUsd) : "";
      var line;
      if (limit !== undefined) {
        line = fmt(copy.budgetOf, { spent: spentText || "—", limit: money(limit) });
      } else if (spentText) {
        line = fmt(copy.budgetToday, { spent: spentText });
      } else {
        line = copy.budgetNone;
      }
      var flags = [];
      if (spent && spent.unmeasured) flags.push(copy.budgetUnmeasured);
      if (spent && spent.partial) flags.push(copy.budgetPartial);
      if (flags.length) line += " · " + flags.join(" · ");
      head.appendChild(el("span", "budget-line", line));
      var spacer = el("span", "spacer");
      head.appendChild(spacer);
      if (!budget.open) {
        var edit = el("button", "mini", copy.budgetEdit);
        edit.type = "button";
        edit.addEventListener("click", function (event) {
          event.preventDefault();
          budget.open = true;
          budget.error = "";
          paintBudget();
          var input = budgetBlockEl.querySelector(".budget-input");
          if (input) { try { input.focus(); input.select(); } catch (err) { /* gone */ } }
        });
        head.appendChild(edit);
        budgetBlockEl.appendChild(head);
        if (budget.error) budgetBlockEl.appendChild(el("div", "budget-error", budget.error));
        return;
      }
      budgetBlockEl.appendChild(head);
      var row = el("div", "budget-row");
      var input = el("input", "field-input budget-input");
      input.type = "text";
      input.inputMode = "decimal";
      input.maxLength = 12;
      input.placeholder = copy.budgetPlaceholder;
      input.value = budget.draft !== null ? budget.draft
        : (limit !== undefined ? String(limit) : "");
      input.disabled = budget.busy;
      input.addEventListener("input", function () { budget.draft = input.value; });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          saveBudget(false);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          budget.open = false;
          budget.draft = null;
          budget.error = "";
          paintBudget();
        }
      });
      row.appendChild(input);
      var save = el("button", "mini is-primary", copy.budgetSave);
      save.type = "button";
      save.disabled = budget.busy;
      save.addEventListener("click", function (event) { event.preventDefault(); saveBudget(false); });
      row.appendChild(save);
      var clear = el("button", "mini", copy.budgetClear);
      clear.type = "button";
      clear.disabled = budget.busy;
      clear.addEventListener("click", function (event) { event.preventDefault(); saveBudget(true); });
      row.appendChild(clear);
      budgetBlockEl.appendChild(row);
      if (budget.error) budgetBlockEl.appendChild(el("div", "budget-error", budget.error));
    }
    function saveBudget(clear) {
      var copy = t();
      if (!api || typeof api.setGlobalBudget !== "function" || state.budget.busy) return;
      var value = null;
      if (!clear) {
        var raw = state.budget.draft !== null ? state.budget.draft
          : (state.limits && state.limits.globalDailyCostLimitUsd !== undefined
            ? String(state.limits.globalDailyCostLimitUsd) : "");
        var parsed = Number(String(raw).trim());
        if (!isFinite(parsed) || parsed <= 0) {
          state.budget.error = copy.budgetInvalid;
          paintBudget();
          return;
        }
        value = parsed;
      }
      state.budget.busy = true;
      state.budget.error = "";
      paintBudget();
      Promise.resolve(api.setGlobalBudget(value))
        .then(function (result) {
          state.budget.busy = false;
          if (result && result.ok) {
            state.budget.open = false;
            state.budget.draft = null;
            showStatus(copy.jobUpdated, false);
            reload(true);
          } else {
            state.budget.error = fmt(copy.budgetFailed, { error: errorText(result && result.error) });
            paintBudget();
          }
        })
        .catch(function (err) {
          state.budget.busy = false;
          state.budget.error = fmt(copy.budgetFailed, { error: errorText("unexpected_error") });
          paintBudget();
        });
    }

    function loadTrash() {
      if (!api || typeof api.loadTrash !== "function") return;
      if (state.trash.loading) return;
      state.trash.loading = true;
      state.trash.error = false;
      paintTrash();
      Promise.resolve(api.loadTrash())
        .then(function (result) {
          state.trash.loading = false;
          if (result && result.ok === true && Array.isArray(result.entries)) {
            state.trash.entries = result.entries;
            state.trash.retentionDays = finite(result.retentionDays) ? result.retentionDays : 30;
            state.trash.error = false;
          } else {
            state.trash.entries = null;
            state.trash.error = true;
          }
          paintTrashToggle();
          paintTrash();
        })
        .catch(function () {
          state.trash.loading = false;
          state.trash.entries = null;
          state.trash.error = true;
          paintTrashToggle();
          paintTrash();
        });
    }
    function paintTrash() {
      var copy = t();
      var trash = state.trash;
      trashBlockEl.textContent = "";
      trashBlockEl.hidden = !trash.open;
      if (!trash.open) return;
      var head = el("div", "trash-head");
      head.appendChild(el("span", "trash-title", copy.recentlyDeletedNone));
      head.appendChild(el("span", "trash-note", fmt(copy.trashPurge, { days: trash.retentionDays || 30 })));
      trashBlockEl.appendChild(head);
      if (trash.loading) {
        trashBlockEl.appendChild(el("div", "trash-note", copy.trashLoading));
        return;
      }
      if (trash.error) {
        var retry = el("div", "trash-note is-error", copy.trashUnreadable + " ");
        var btn = el("button", "mini", copy.retry);
        btn.type = "button";
        btn.addEventListener("click", function (event) { event.preventDefault(); loadTrash(); });
        retry.appendChild(btn);
        trashBlockEl.appendChild(retry);
        return;
      }
      var entries = trash.entries || [];
      if (!entries.length) {
        trashBlockEl.appendChild(el("div", "trash-note", copy.trashEmpty));
        return;
      }
      for (var i = 0; i < entries.length; i++) {
        (function (entry) {
          var row = el("div", "trash-entry");
          var info = el("div", "trash-info");
          var entryName = entry && entry.job && typeof entry.job.name === "string" && entry.job.name
            ? entry.job.name : (entry && entry.id) || "—";
          info.appendChild(el("span", "trash-name", entryName));
          if (entry && finite(entry.deletedAt)) {
            info.appendChild(el("span", "trash-meta", relativeAge(entry.deletedAt)));
          }
          row.appendChild(info);
          var actions = el("div", "trash-actions");
          var restore = el("button", "mini", copy.trashRestore);
          restore.type = "button";
          restore.addEventListener("click", function (event) {
            event.preventDefault();
            trashRestore(entry.id);
          });
          actions.appendChild(restore);
          var remove = el("button", "mini is-danger", copy.trashRemove);
          remove.type = "button";
          remove.addEventListener("click", function (event) {
            event.preventDefault();
            openAutomationConfirm({
              title: copy.trashRemove,
              body: copy.trashConfirm,
              confirm: copy.confirm,
              cancel: copy.cancel,
              onConfirm: function () { trashRemove(entry.id); },
            });
          });
          actions.appendChild(remove);
          row.appendChild(actions);
          trashBlockEl.appendChild(row);
        })(entries[i]);
      }
    }
    // ── Destructive confirmation dialog ─────────────────────────────────────
    var dialogCloseTimer = null;

    function prefersReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (err) {
        return false;
      }
    }

    function openAutomationConfirm(options) {
      if (state.confirmDialog) closeAutomationDialog(false);
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      dialogLayer.classList.remove("is-closing");
      var opener = sh.activeElement || document.activeElement;
      state.confirmDialog = {
        title: options.title || "",
        body: options.body || "",
        confirm: options.confirm || t().confirm,
        cancel: options.cancel || t().cancel,
        onConfirm: options.onConfirm,
        opener: opener && opener !== sh ? opener : null,
      };
      paintAutomationDialog();
    }

    function paintAutomationDialog() {
      var dialog = state.confirmDialog;
      dialogLayer.textContent = "";
      if (!dialog) {
        dialogLayer.hidden = true;
        return;
      }
      dialogLayer.hidden = false;
      var box = el("div", "dialog sao-dialog is-confirm");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.setAttribute("aria-labelledby", "dialogTitle");
      var titleBand = el("div", "sao-band sao-band-title");
      var title = el("h2", "dialog-title sao-title");
      title.id = "dialogTitle";
      title.textContent = dialog.title;
      titleBand.appendChild(title);
      box.appendChild(titleBand);
      var bodyBand = el("div", "sao-band sao-band-body");
      var body = el("p", "dialog-body");
      body.textContent = dialog.body;
      bodyBand.appendChild(body);
      box.appendChild(bodyBand);
      var actions = el("div", "sao-band sao-band-actions dialog-actions");
      var cancel = el("button", "sao-circle sao-circle--cancel");
      cancel.type = "button";
      cancel.id = "dialogCancel";
      cancel.setAttribute("aria-label", dialog.cancel);
      cancel.title = dialog.cancel;
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        closeAutomationDialog(true);
      });
      var confirm = el("button", "sao-circle sao-circle--ok");
      confirm.type = "button";
      confirm.id = "dialogConfirm";
      confirm.setAttribute("aria-label", dialog.confirm);
      confirm.title = dialog.confirm;
      confirm.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        confirmAutomationDialog();
      });
      actions.appendChild(cancel);
      actions.appendChild(confirm);
      box.appendChild(actions);
      dialogLayer.appendChild(box);
      try { confirm.focus({ preventScroll: true }); } catch (err) { /* not focusable yet */ }
    }

    function confirmAutomationDialog() {
      if (!state.confirmDialog) return;
      var action = state.confirmDialog.onConfirm;
      closeAutomationDialog(false);
      if (typeof action === "function") action();
    }

    function closeAutomationDialog(restoreFocus) {
      var dialog = state.confirmDialog;
      if (!dialog) return;
      state.confirmDialog = null;
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      var box = dialogLayer.querySelector(".sao-dialog");
      if (!prefersReducedMotion() && box) {
        box.classList.add("is-closing");
        dialogLayer.classList.add("is-closing");
        dialogCloseTimer = setTimeout(function () {
          dialogCloseTimer = null;
          dialogLayer.hidden = true;
          dialogLayer.textContent = "";
          dialogLayer.classList.remove("is-closing");
        }, 180);
      } else {
        dialogLayer.hidden = true;
        dialogLayer.textContent = "";
        dialogLayer.classList.remove("is-closing");
      }
      if (restoreFocus && dialog.opener && dialog.opener.isConnected &&
        typeof dialog.opener.focus === "function") {
        try { dialog.opener.focus({ preventScroll: true }); } catch (err) { focusPanel(); }
      } else if (restoreFocus) {
        focusPanel();
      }
    }

    function trashRestore(id) {
      if (!api || typeof api.restoreTrash !== "function" || state.busyId) return;
      state.busyId = "trash:" + id;
      Promise.resolve(api.restoreTrash(id))
        .then(function (result) {
          state.busyId = "";
          if (result && result.ok) showStatus(t().trashRestored, false);
          else showStatus(fmt(t().trashRestoreFailed, { error: errorText(result && (result.code || result.error)) }), true);
          loadTrash();
          reload(true);
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().trashRestoreFailed, { error: errorText("unexpected_error") }), true);
        });
    }
    function trashRemove(id) {
      if (!api || typeof api.removeTrash !== "function" || state.busyId) return;
      state.busyId = "trash:" + id;
      Promise.resolve(api.removeTrash(id))
        .then(function (result) {
          state.busyId = "";
          if (result && result.ok) showStatus(t().trashRemoved, false);
          else showStatus(fmt(t().trashRemoveFailed, { error: errorText(result && (result.code || result.error)) }), true);
          loadTrash();
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().trashRemoveFailed, { error: errorText("unexpected_error") }), true);
        });
    }
    function toggleTrash() {
      state.trash.open = !state.trash.open;
      if (state.trash.open && state.trash.entries === null) loadTrash();
      paintJobs();
    }

    function makeJobRow(job) {
      var copy = t();
      var row = el("div", "job-row");
      row.setAttribute("role", "listitem");
      row.dataset.id = job.id;
      var rail = el("span", "job-rail " + statusClass(job.running ? "success" : job.lastStatus || "success"));
      rail.setAttribute("aria-hidden", "true");
      row.appendChild(rail);

      var top = el("div", "job-top");
      var main = el("button", "job-main");
      main.type = "button";
      main.dataset.editId = job.id;
      main.setAttribute("aria-label", copy.editLabel + " " + job.name);
      main.addEventListener("click", function (event) {
        event.preventDefault();
        openEditor(job);
      });
      main.appendChild(el("span", "job-name", job.name));
      var meta = el("span", "job-meta");
      meta.appendChild(el("span", null, triggerText(job.trigger)));
      appendSep(meta);
      meta.appendChild(el("span", null, actionText(job.action)));
      main.appendChild(meta);
      var badges = el("span", "badges");
      if (job.running) badges.appendChild(makeBadge(copy.badgeRunning, "is-ok"));
      if (job.waitingApproval) badges.appendChild(makeBadge(copy.badgeWaiting, "is-waiting"));
      if (!job.enabled) badges.appendChild(makeBadge(copy.badgeOff, "is-off"));
      else if (job.pausedAll) badges.appendChild(makeBadge(copy.badgePaused, "is-paused"));
      if (job.actionMissing) badges.appendChild(makeBadge(copy.badgeMissing, "is-failed"));
      if (badges.childNodes.length) main.appendChild(badges);
      var schedule = el("span", "job-schedule");
      if (job.trigger.kind === "watch") {
        schedule.textContent = copy.nextWatch;
      } else if (job.nextRunAt !== null && job.enabled && !job.pausedAll) {
        schedule.textContent = fmt(copy.nextRun, { when: formatWhen(job.nextRunAt) });
      } else {
        schedule.textContent = job.lastRunAt
          ? fmt(copy.lastRun, { when: formatWhen(job.lastRunAt) })
          : copy.nextNone;
      }
      main.appendChild(schedule);
      top.appendChild(main);

      var toggle = el("button", "switch-pill" + (job.enabled ? " is-on" : ""), job.enabled ? copy.switchOn : copy.switchOff);
      toggle.type = "button";
      toggle.setAttribute("aria-pressed", job.enabled ? "true" : "false");
      toggle.setAttribute("aria-label", copy.switchLabel + " " + job.name);
      toggle.disabled = state.busyId === job.id;
      toggle.addEventListener("click", function (event) {
        event.preventDefault();
        toggleJob(job);
      });
      top.appendChild(toggle);
      row.appendChild(top);

      var actions = el("div", "job-actions");
      var busy = state.busyId === job.id;
      var run = el("button", "mini", copy.runNowLabel);
      run.type = "button";
      run.disabled = busy || job.running;
      run.addEventListener("click", function (event) {
        event.preventDefault();
        runJob(job);
      });
      actions.appendChild(run);
      var dup = el("button", "mini", copy.duplicateLabel);
      dup.type = "button";
      dup.disabled = busy;
      dup.addEventListener("click", function (event) {
        event.preventDefault();
        cloneJob(job);
      });
      actions.appendChild(dup);
      var del = el("button", "mini is-danger", copy.deleteLabel);
      del.type = "button";
      del.disabled = busy;
      del.addEventListener("click", function (event) {
        event.preventDefault();
        openAutomationConfirm({
          title: copy.deleteLabel,
          body: fmt(copy.jobDeleteBody, { name: job.name }),
          confirm: copy.confirm,
          cancel: copy.cancel,
          onConfirm: function () { deleteJob(job); },
        });
      });
      actions.appendChild(del);
      row.appendChild(actions);
      return row;
    }
    function focusJobMain(id) {
      var node = jobsListEl.querySelector('.job-main[data-edit-id="' + cssEscape(id) + '"]');
      if (node) { try { node.focus(); } catch (err) { focusPanel(); } return; }
      focusPanel();
    }
    function toggleJob(job) {
      if (!api || typeof api.setEnabled !== "function" || state.busyId) return;
      state.busyId = job.id;
      paintJobs();
      Promise.resolve(api.setEnabled(job.id, !job.enabled))
        .then(function (result) {
          state.busyId = "";
          if (!result || !result.ok) {
            showStatus(fmt(t().toggleFailed, { error: errorText(result && result.error) }), true);
          }
          reload(true);
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().toggleFailed, { error: errorText("unexpected_error") }), true);
          reload(true);
        });
    }
    function runJob(job) {
      if (!api || typeof api.runNow !== "function" || state.busyId) return;
      state.busyId = job.id;
      paintJobs();
      Promise.resolve(api.runNow(job.id))
        .then(function (result) {
          state.busyId = "";
          if (result && result.ok) {
            // main starts the run and returns before it finishes. Say exactly
            // that; the run's outcome arrives later through `automation:changed`.
            showStatus(t().runStarted, false);
          } else {
            showStatus(fmt(t().runStartFailed, { error: errorText(result && result.error) }), true);
          }
          reload(true);
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().runStartFailed, { error: errorText("unexpected_error") }), true);
          reload(true);
        });
    }
    function cloneJob(job) {
      if (!api || typeof api.cloneJob !== "function" || state.busyId) return;
      state.busyId = job.id;
      paintJobs();
      Promise.resolve(api.cloneJob(job.id))
        .then(function (result) {
          state.busyId = "";
          if (result && result.ok) showStatus(t().jobCloned, false);
          else showStatus(fmt(t().jobCloneFailed, { error: errorText(result && result.error) }), true);
          reload(true);
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().jobCloneFailed, { error: errorText("unexpected_error") }), true);
          reload(true);
        });
    }
    function deleteJob(job) {
      if (!api || typeof api.deleteJob !== "function" || state.busyId) return;
      state.busyId = job.id;
      paintJobs();
      Promise.resolve(api.deleteJob(job.id))
        .then(function (result) {
          state.busyId = "";
          if (result && result.ok) {
            showStatus(t().jobDeleted, false);
            if (state.trash.open) loadTrash();
          } else {
            showStatus(fmt(t().jobDeleteFailed, { error: errorText(result && (result.code || result.error)) }), true);
          }
          reload(true);
          focusPanel();
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().jobDeleteFailed, { error: errorText("unexpected_error") }), true);
          reload(true);
          focusPanel();
        });
    }
    function togglePausedAll() {
      if (!api || typeof api.setPausedAll !== "function" || state.busyId) return;
      var paused = !(state.limits && state.limits.pausedAll);
      state.busyId = "pause";
      paintJobs();
      Promise.resolve(api.setPausedAll(paused))
        .then(function (result) {
          state.busyId = "";
          if (!result || !result.ok) {
            showStatus(fmt(t().toggleFailed, { error: errorText(result && result.error) }), true);
          }
          reload(true);
        })
        .catch(function (err) {
          state.busyId = "";
          showStatus(fmt(t().toggleFailed, { error: errorText("unexpected_error") }), true);
          reload(true);
        });
    }

    function paintTrashToggle() {
      trashToggleBtn.textContent = state.trash.entries && state.trash.open
        ? fmt(t().recentlyDeleted, { n: state.trash.entries.length })
        : t().recentlyDeletedNone;
    }
    function paintJobs() {
      var copy = t();
      editorWrapEl.hidden = true;
      editorWrapEl.textContent = "";
      jobsToolsEl.hidden = false;
      limitsLineEl.hidden = false;
      budgetBlockEl.hidden = false;
      jobsListEl.hidden = false;
      jobsEmptyEl.hidden = true;

      newJobBtn.textContent = copy.newJob;
      paintTrashToggle();
      var paused = state.limits && state.limits.pausedAll;
      pauseBtn.textContent = paused ? copy.resumeAll : copy.pauseAll;
      pauseBtn.classList.toggle("is-armed", !!paused);
      pauseBtn.disabled = state.busyId === "pause";
      limitsLineEl.textContent = limitsText() + (paused ? " · " + copy.pausedNote : "");

      paintBudget();
      paintTrash();

      jobsListEl.textContent = "";
      if (!state.jobs.length) {
        jobsListEl.hidden = true;
        jobsEmptyEl.hidden = false;
        jobsEmptyEl.textContent = "";
        jobsEmptyEl.appendChild(makeEmpty(state.readFailed ? "failed" : "jobs"));
        return;
      }
      for (var i = 0; i < state.jobs.length; i++) jobsListEl.appendChild(makeJobRow(state.jobs[i]));
    }

    // ── Editor ───────────────────────────────────────────────────────────────
    function isAbsolutePath(value) {
      var text = String(value || "");
      return /^[A-Za-z]:[\\/]/.test(text) || /^\\\\/.test(text) || /^\//.test(text);
    }
    function parseSimpleCron(expr) {
      var parts = String(expr || "").trim().split(/\s+/);
      if (parts.length !== 5) return null;
      if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) return null;
      var minute = Number(parts[0]);
      var hour = Number(parts[1]);
      if (minute > 59 || hour > 23) return null;
      if (parts[2] === "*" && parts[3] === "*" && parts[4] === "*") {
        return { kind: "daily", minute: minute, hour: hour, weekday: 1, dayOfMonth: 1 };
      }
      if (parts[2] === "*" && parts[3] === "*" && /^\d+$/.test(parts[4])) {
        return { kind: "weekly", minute: minute, hour: hour, weekday: Number(parts[4]), dayOfMonth: 1 };
      }
      if (/^\d+$/.test(parts[2]) && parts[3] === "*" && parts[4] === "*") {
        return { kind: "monthly", minute: minute, hour: hour, weekday: 1, dayOfMonth: Number(parts[2]) };
      }
      return null;
    }
    function buildEditorState(job) {
      var trigger = job ? job.trigger : { kind: "cron", expr: "0 9 * * *" };
      var parsed = trigger.kind === "cron" ? parseSimpleCron(trigger.expr) : null;
      var scheduleKind = "cron";
      if (trigger.kind === "watch") scheduleKind = "watch";
      else if (trigger.kind === "interval") scheduleKind = "interval";
      else if (parsed) scheduleKind = parsed.kind;
      var action = job ? job.action : null;
      var actionKind = action && action.kind !== "unknown" ? action.kind : "";
      if (!actionKind) actionKind = state.workflows.length ? "workflow" : (state.skills.length ? "skill" : "prompt");
      var firstSkill = state.skills[0];
      var skillKey = actionKind === "skill" && action && action.kind === "skill"
        ? action.skillSource + ":" + action.skillDir
        : (firstSkill ? firstSkill.source + ":" + firstSkill.skillDir : "");
      return {
        jobId: job ? job.id : "",
        editing: !!job,
        returnId: job ? job.id : "new",
        error: "",
        saving: false,
        dirty: false,
        previewInvalid: false,
        form: {
          name: job ? job.name : "",
          actionKind: actionKind,
          workflowId: action && action.kind === "workflow"
            ? action.workflowId : (state.workflows[0] ? state.workflows[0].id : ""),
          prompt: action && action.kind === "prompt" ? action.prompt : "",
          folder: action && action.kind === "prompt" ? (action.cwd || "") : "",
          skillKey: skillKey,
          scheduleKind: scheduleKind,
          hour: String(parsed ? parsed.hour : 9),
          minute: String(parsed ? parsed.minute : 0),
          weekday: String(parsed ? parsed.weekday : 1),
          day: String(parsed ? parsed.dayOfMonth : 1),
          interval: trigger.kind === "interval" ? String(trigger.minutes) : "60",
          cron: trigger.kind === "cron" ? trigger.expr : "0 9 * * *",
          watchPath: trigger.kind === "watch" ? trigger.path : "",
          watchRecursive: trigger.kind === "watch" ? trigger.recursive !== false : true,
          watchDebounce: trigger.kind === "watch" ? String(trigger.debounceMinutes || 5) : "5",
          enabled: job ? job.enabled : true,
          quietOnSuccess: job ? job.quietOnSuccess === true : false,
          retryOnFailure: job ? job.retryOnFailure === true : false,
          missedRunPolicy: job && job.missedRunPolicy === "skip" ? "skip" : "run",
          spend: job && job.dailyCostLimitUsd !== undefined ? String(job.dailyCostLimitUsd) : ""
        }
      };
    }
    function openEditor(job) {
      if (state.editor) return;
      var ed = buildEditorState(job);
      state.editor = ed;
      buildEditorDom();
      render();
      requestAnimationFrame(function () {
        if (state.editor !== ed || !state.editorRefs) return;
        try { state.editorRefs.name.focus(); state.editorRefs.name.select(); } catch (err) { focusPanel(); }
      });
      if (!state.catalogLoaded) {
        loadCatalog().then(function () {
          if (state.editor === ed) refreshEditorCatalogs();
        });
      }
    }
    function closeEditor(focusBack) {
      if (state.editorPreviewTimer) {
        clearTimeout(state.editorPreviewTimer);
        state.editorPreviewTimer = null;
      }
      var returnId = state.editor ? state.editor.returnId : "";
      state.editor = null;
      state.editorRefs = null;
      editorWrapEl.textContent = "";
      editorWrapEl.hidden = true;
      render();
      if (focusBack) {
        requestAnimationFrame(function () {
          if (returnId && returnId !== "new") {
            focusJobMain(returnId);
          } else {
            try { newJobBtn.focus(); } catch (err) { focusPanel(); }
          }
        });
      }
    }
    function requestCloseEditor(focusBack) {
      var ed = state.editor;
      if (!ed) return;
      if (!ed.dirty) {
        closeEditor(focusBack);
        return;
      }
      var copy = t();
      openAutomationConfirm({
        title: copy.discardTitle,
        body: copy.discardBody,
        confirm: copy.discard,
        cancel: copy.keepEditing,
        onConfirm: function () { closeEditor(focusBack); },
      });
    }
    function field(labelText, control, hintText) {
      var wrap = el("div", "field");
      wrap.appendChild(el("span", "field-label", labelText));
      wrap.appendChild(control);
      if (hintText) wrap.appendChild(el("span", "field-hint", hintText));
      return wrap;
    }
    function choices(items, activeValue, onPick) {
      var group = el("div", "choices");
      group.setAttribute("role", "group");
      for (var i = 0; i < items.length; i++) {
        (function (item) {
          var btn = el("button", "choice" + (item.value === activeValue ? " is-active" : ""), item.label);
          btn.type = "button";
          btn.dataset.value = item.value;
          btn.setAttribute("aria-pressed", item.value === activeValue ? "true" : "false");
          btn.addEventListener("click", function (event) {
            event.preventDefault();
            if (state.editor) onPick(item.value);
          });
          group.appendChild(btn);
        })(items[i]);
      }
      return group;
    }
    function selectInput(options, value, onChange) {
      var select = el("select", "field-input");
      fillOptions(select, options, value);
      select.addEventListener("change", function () { onChange(select.value); });
      return select;
    }
    function fillOptions(select, options, value) {
      select.textContent = "";
      var found = false;
      for (var i = 0; i < options.length; i++) {
        var option = el("option", null, options[i].label);
        option.value = options[i].value;
        if (options[i].value === value) { option.selected = true; found = true; }
        select.appendChild(option);
      }
      if (!found && value) {
        var missing = el("option", null, value + " (" + t().missingValue + ")");
        missing.value = value;
        missing.selected = true;
        select.appendChild(missing);
      }
      return select;
    }
    function numberInput(value, min, max, onInput) {
      var input = el("input", "field-input is-number");
      input.type = "number";
      input.inputMode = "numeric";
      input.min = String(min);
      input.max = String(max);
      input.value = value;
      input.addEventListener("input", function () { onInput(input.value); });
      return input;
    }
    function textInput(value, placeholder, maxLength, onInput) {
      var input = el("input", "field-input");
      input.type = "text";
      input.value = value;
      input.maxLength = maxLength;
      if (placeholder) input.placeholder = placeholder;
      input.addEventListener("input", function () { onInput(input.value); });
      return input;
    }
    function toggleRow(labelText, checked, onChange) {
      var row = el("label", "toggle-row");
      var input = el("input", "toggle-input");
      input.type = "checkbox";
      input.checked = checked;
      input.addEventListener("change", function () { onChange(input.checked); });
      row.appendChild(input);
      row.appendChild(el("span", "toggle-text", labelText));
      return row;
    }
    function buildEditorDom() {
      var copy = t();
      var ed = state.editor;
      if (!ed) return;
      if (state.editorPreviewTimer) {
        clearTimeout(state.editorPreviewTimer);
        state.editorPreviewTimer = null;
      }
      state.editorPreviewToken += 1;
      editorWrapEl.textContent = "";
      editorWrapEl.hidden = false;
      var frame = el("div", "editor");

      var head = el("div", "editor-head");
      var back = el("button", "back-btn", "‹ " + copy.editorBack);
      back.type = "button";
      back.addEventListener("click", function (event) { event.preventDefault(); requestCloseEditor(true); });
      head.appendChild(back);
      head.appendChild(el("span", "editor-title", ed.editing ? copy.editorEdit : copy.editorNew));
      frame.appendChild(head);

      var scroll = el("div", "editor-scroll");
      var refs = {};

      refs.name = textInput(ed.form.name, copy.namePlaceholder, 80, function (value) {
        ed.form.name = value;
        clearEditorError();
        updateSaveState();
      });
      scroll.appendChild(field(copy.fieldName, refs.name));

      var actionItems = [{ value: "prompt", label: copy.fieldPrompt }];
      if (state.workflows.length || ed.form.actionKind === "workflow") {
        actionItems.unshift({ value: "workflow", label: copy.fieldWorkflow });
      }
      if (state.skills.length || ed.form.actionKind === "skill") {
        actionItems.push({ value: "skill", label: copy.fieldSkill });
      }
      if (!actionItems.some(function (item) { return item.value === ed.form.actionKind; })) {
        ed.form.actionKind = "prompt";
      }
      scroll.appendChild(field(copy.fieldAction, choices(actionItems, ed.form.actionKind, function (value) {
        ed.form.actionKind = value;
        ed.dirty = true;
        updateActionGroups();
        clearEditorError();
        updateSaveState();
      })));

      refs.workflowGroup = el("div", "field-group");
      var workflowOptions = state.workflows.map(function (w) { return { value: w.id, label: w.name }; });
      if (!workflowOptions.length) {
        refs.workflowGroup.appendChild(el("div", "field-hint", copy.noWorkflows));
      }
      refs.workflow = selectInput(workflowOptions, ed.form.workflowId, function (value) {
        ed.form.workflowId = value;
        clearEditorError();
        updateSaveState();
      });
      refs.workflowGroup.appendChild(field(copy.chooseWorkflow, refs.workflow));
      scroll.appendChild(refs.workflowGroup);

      refs.promptGroup = el("div", "field-group");
      refs.prompt = el("textarea", "field-textarea");
      refs.prompt.rows = 4;
      refs.prompt.maxLength = 4000;
      refs.prompt.value = ed.form.prompt;
      refs.prompt.placeholder = copy.promptPlaceholder;
      refs.prompt.addEventListener("input", function () {
        ed.form.prompt = refs.prompt.value;
        clearEditorError();
        updateSaveState();
      });
      refs.promptGroup.appendChild(field(copy.fieldPrompt, refs.prompt));
      refs.folder = textInput(ed.form.folder, copy.folderPlaceholder, 2048, function (value) {
        ed.form.folder = value;
        clearEditorError();
        updateSaveState();
      });
      refs.promptGroup.appendChild(field(copy.folderLabel, refs.folder));
      scroll.appendChild(refs.promptGroup);

      refs.skillGroup = el("div", "field-group");
      var skillOptions = state.skills.map(function (s) {
        return { value: s.source + ":" + s.skillDir, label: s.name + " · " + s.source };
      });
      if (!skillOptions.length) {
        refs.skillGroup.appendChild(el("div", "field-hint", copy.noSkills));
      }
      refs.skill = selectInput(skillOptions, ed.form.skillKey, function (value) {
        ed.form.skillKey = value;
        clearEditorError();
        updateSaveState();
      });
      refs.skillGroup.appendChild(field(copy.chooseSkill, refs.skill));
      scroll.appendChild(refs.skillGroup);

      var scheduleItems = [
        { value: "daily", label: copy.kindDaily },
        { value: "weekly", label: copy.kindWeekly },
        { value: "monthly", label: copy.kindMonthly },
        { value: "cron", label: copy.kindCron },
        { value: "interval", label: copy.kindInterval },
        { value: "watch", label: copy.kindWatch }
      ];
      scroll.appendChild(field(copy.fieldSchedule, choices(scheduleItems, ed.form.scheduleKind, function (value) {
        ed.form.scheduleKind = value;
        ed.dirty = true;
        updateScheduleGroups();
        schedulePreview();
        clearEditorError();
        updateSaveState();
      })));

      refs.scheduleGroups = {};
      function clockFields(extra) {
        var group = el("div", "field-group clock-fields");
        if (extra) group.appendChild(extra);
        var hour = numberInput(ed.form.hour, 0, 23, function (value) {
          ed.form.hour = value; schedulePreview(); updateSaveState();
        });
        var minute = numberInput(ed.form.minute, 0, 59, function (value) {
          ed.form.minute = value; schedulePreview(); updateSaveState();
        });
        group.appendChild(field(copy.fieldHour, hour));
        group.appendChild(field(copy.fieldMinute, minute));
        return group;
      }
      refs.scheduleGroups.daily = clockFields(null);
      var weekdaySelect = el("select", "field-input");
      var weekdayOptions = copy.weekdays.map(function (label, index) {
        return { value: String(index), label: label };
      });
      fillOptions(weekdaySelect, weekdayOptions, ed.form.weekday);
      weekdaySelect.addEventListener("change", function () {
        ed.form.weekday = weekdaySelect.value; schedulePreview(); updateSaveState();
      });
      refs.scheduleGroups.weekly = clockFields(field(copy.fieldWeekday, weekdaySelect));
      var dayInput = numberInput(ed.form.day, 1, 31, function (value) {
        ed.form.day = value; schedulePreview(); updateSaveState();
      });
      refs.scheduleGroups.monthly = clockFields(field(copy.fieldDay, dayInput));
      refs.scheduleGroups.cron = el("div", "field-group");
      var cronInput = textInput(ed.form.cron, "0 9 * * *", 120, function (value) {
        ed.form.cron = value; schedulePreview(); updateSaveState();
      });
      refs.scheduleGroups.cron.appendChild(field(copy.cronLabel, cronInput));
      refs.scheduleGroups.interval = el("div", "field-group");
      var intervalInput = numberInput(ed.form.interval, 1, 10080, function (value) {
        ed.form.interval = value; schedulePreview(); updateSaveState();
      });
      refs.scheduleGroups.interval.appendChild(field(copy.intervalLabel, intervalInput));
      refs.scheduleGroups.watch = el("div", "field-group");
      var watchPath = textInput(ed.form.watchPath, "C:\\\\folder\\\\file", 2048, function (value) {
        ed.form.watchPath = value; schedulePreview(); updateSaveState();
      });
      refs.scheduleGroups.watch.appendChild(field(copy.watchPathLabel, watchPath));
      refs.watchRecursive = toggleRow(copy.watchRecursive, ed.form.watchRecursive, function (checked) {
        ed.form.watchRecursive = checked; updateSaveState();
      });
      refs.scheduleGroups.watch.appendChild(refs.watchRecursive);
      var debounce = numberInput(ed.form.watchDebounce, 1, 1440, function (value) {
        ed.form.watchDebounce = value; updateSaveState();
      });
      refs.scheduleGroups.watch.appendChild(field(copy.debounceLabel, debounce));
      for (var key in refs.scheduleGroups) {
        if (Object.prototype.hasOwnProperty.call(refs.scheduleGroups, key)) {
          scroll.appendChild(refs.scheduleGroups[key]);
        }
      }

      refs.preview = el("div", "preview-line");
      scroll.appendChild(field(copy.previewTitle, refs.preview));

      refs.enabled = toggleRow(copy.enabledLabel, ed.form.enabled, function (checked) {
        ed.form.enabled = checked; updateSaveState();
      });
      scroll.appendChild(refs.enabled);
      scroll.appendChild(toggleRow(copy.quietLabel, ed.form.quietOnSuccess, function (checked) {
        ed.form.quietOnSuccess = checked;
      }));
      refs.missed = el("select", "field-input");
      fillOptions(refs.missed, [
        { value: "run", label: copy.missedRunLabel },
        { value: "skip", label: copy.missedSkipLabel }
      ], ed.form.missedRunPolicy);
      refs.missed.addEventListener("change", function () { ed.form.missedRunPolicy = refs.missed.value; });
      scroll.appendChild(field(copy.missedLabel, refs.missed));
      scroll.appendChild(toggleRow(copy.retryLabel, ed.form.retryOnFailure, function (checked) {
        ed.form.retryOnFailure = checked;
      }));
      refs.spend = textInput(ed.form.spend, copy.spendPlaceholder, 12, function (value) {
        ed.form.spend = value; clearEditorError(); updateSaveState();
      });
      scroll.appendChild(field(copy.spendLabel, refs.spend));

      refs.error = el("div", "editor-error");
      refs.error.hidden = true;
      scroll.appendChild(refs.error);
      frame.appendChild(scroll);

      var foot = el("div", "editor-foot");
      // The editor's commit + dismiss pair is SAO's disc pair, centred in the
      // foot. The discs keep the foot's height instead of stretching it.
      refs.cancel = el("button", "sao-circle sao-circle--cancel");
      refs.cancel.type = "button";
      refs.cancel.setAttribute("aria-label", copy.cancel);
      refs.cancel.title = copy.cancel;
      refs.cancel.addEventListener("click", function (event) { event.preventDefault(); requestCloseEditor(true); });
      foot.appendChild(refs.cancel);
      refs.save = el("button", "sao-circle sao-circle--ok");
      refs.save.type = "button";
      refs.save.setAttribute("aria-label", copy.save);
      refs.save.title = copy.save;
      refs.save.addEventListener("click", function (event) { event.preventDefault(); saveEditor(); });
      foot.appendChild(refs.save);
      frame.appendChild(foot);

      editorWrapEl.appendChild(frame);
      state.editorRefs = refs;

      frame.addEventListener("input", function () {
        if (state.editor) state.editor.dirty = true;
      });
      frame.addEventListener("change", function () {
        if (state.editor) state.editor.dirty = true;
      });
      frame.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          requestCloseEditor(true);
          return;
        }
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          var tag = event.target && event.target.tagName;
          if (tag === "TEXTAREA" || tag === "BUTTON" || tag === "SELECT" || tag === "OPTION") return;
          event.preventDefault();
          saveEditor();
        }
      });

      updateActionGroups();
      updateScheduleGroups();
      updateSaveState();
      schedulePreview();
    }
    var ACTION_VALUES = { workflow: true, prompt: true, skill: true };
    var SCHEDULE_VALUES = { daily: true, weekly: true, monthly: true, cron: true, interval: true, watch: true };
    function updateActionGroups() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed || !refs) return;
      refs.workflowGroup.hidden = ed.form.actionKind !== "workflow";
      refs.promptGroup.hidden = ed.form.actionKind !== "prompt";
      refs.skillGroup.hidden = ed.form.actionKind !== "skill";
      var nodes = editorWrapEl.querySelectorAll(".choices .choice");
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        var value = node.dataset.value;
        if (!ACTION_VALUES[value]) continue;
        var active = ed.form.actionKind === value;
        node.classList.toggle("is-active", active);
        node.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }
    function updateScheduleGroups() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed || !refs || !refs.scheduleGroups) return;
      for (var key in refs.scheduleGroups) {
        if (Object.prototype.hasOwnProperty.call(refs.scheduleGroups, key)) {
          refs.scheduleGroups[key].hidden = key !== ed.form.scheduleKind;
        }
      }
      var nodes = editorWrapEl.querySelectorAll(".choices .choice");
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        var value = node.dataset.value;
        var isSchedule = ["daily", "weekly", "monthly", "cron", "interval", "watch"].indexOf(value) !== -1;
        if (!isSchedule) continue;
        var active = ed.form.scheduleKind === value;
        node.classList.toggle("is-active", active);
        node.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }

    // ── Editor validation + save ─────────────────────────────────────────────
    function clearEditorError() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed || !ed.error) return;
      ed.error = "";
      if (refs && refs.error) {
        refs.error.textContent = "";
        refs.error.hidden = true;
      }
    }
    function renderEditorError() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed || !refs || !refs.error) return;
      refs.error.textContent = ed.error || "";
      refs.error.hidden = !ed.error;
      refs.error.classList.toggle("is-error", !!ed.error);
    }
    function toInt(value) {
      var text = String(value === undefined || value === null ? "" : value).trim();
      if (!/^\d+$/.test(text)) return NaN;
      var number = Number(text);
      return isFinite(number) ? number : NaN;
    }
    function triggerFromForm(f) {
      if (f.scheduleKind === "daily" || f.scheduleKind === "weekly" || f.scheduleKind === "monthly") {
        var hour = toInt(f.hour);
        var minute = toInt(f.minute);
        if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return null;
        if (f.scheduleKind === "daily") return { kind: "cron", expr: minute + " " + hour + " * * *" };
        if (f.scheduleKind === "weekly") {
          var weekday = toInt(f.weekday);
          if (!(weekday >= 0 && weekday <= 6)) return null;
          return { kind: "cron", expr: minute + " " + hour + " * * " + weekday };
        }
        var day = toInt(f.day);
        if (!(day >= 1 && day <= 31)) return null;
        return { kind: "cron", expr: minute + " " + hour + " " + day + " * *" };
      }
      if (f.scheduleKind === "cron") {
        var expr = String(f.cron || "").trim();
        return expr ? { kind: "cron", expr: expr } : null;
      }
      if (f.scheduleKind === "interval") {
        var minutes = toInt(f.interval);
        if (!(minutes >= 1 && minutes <= 10080)) return null;
        return { kind: "interval", minutes: minutes };
      }
      if (f.scheduleKind === "watch") {
        var watchPath = String(f.watchPath || "").trim();
        var debounce = toInt(f.watchDebounce);
        if (!watchPath || !isAbsolutePath(watchPath) || !(debounce >= 1 && debounce <= 1440)) return null;
        return {
          kind: "watch",
          path: watchPath,
          recursive: f.watchRecursive === true,
          debounceMinutes: debounce
        };
      }
      return null;
    }
    function actionFromForm(f) {
      if (f.actionKind === "workflow") {
        return f.workflowId ? { kind: "workflow", workflowId: f.workflowId } : null;
      }
      if (f.actionKind === "prompt") {
        var prompt = String(f.prompt || "").trim();
        if (!prompt) return null;
        var cwd = String(f.folder || "").trim();
        return cwd ? { kind: "prompt", prompt: prompt, cwd: cwd } : { kind: "prompt", prompt: prompt };
      }
      if (f.actionKind === "skill") {
        var key = String(f.skillKey || "");
        var split = key.indexOf(":");
        if (split < 0) return null;
        var source = key.slice(0, split);
        var dir = key.slice(split + 1);
        if (source !== "personal" && source !== "project") return null;
        return { kind: "skill", skillSource: source, skillDir: dir };
      }
      return null;
    }
    function editorValid() {
      var ed = state.editor;
      if (!ed) return false;
      var f = ed.form;
      if (ed.saving || ed.previewInvalid) return false;
      var name = String(f.name || "").trim();
      if (!name || name.length > 80) return false;
      if (!actionFromForm(f)) return false;
      if (!triggerFromForm(f)) return false;
      var spend = String(f.spend || "").trim();
      if (spend !== "") {
        var amount = Number(spend);
        if (!isFinite(amount) || amount <= 0) return false;
      }
      return true;
    }
    function buildInputFromForm(f) {
      var action = actionFromForm(f);
      var trigger = triggerFromForm(f);
      if (!action || !trigger) return null;
      var input = {
        name: String(f.name || "").trim(),
        enabled: f.enabled === true,
        trigger: trigger,
        action: action
      };
      if (f.quietOnSuccess === true) input.quietOnSuccess = true;
      if (f.retryOnFailure === true) input.retryOnFailure = true;
      if (f.missedRunPolicy === "skip") input.missedRunPolicy = "skip";
      var spend = String(f.spend || "").trim();
      if (spend !== "") input.dailyCostLimitUsd = Number(spend);
      return input;
    }
    function updateSaveState() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed || !refs || !refs.save) return;
      refs.save.disabled = !editorValid();
      // The disc carries no text; its accessible name states the current
      // intent, so the saving state is heard as well as dimmed.
      var label = ed.saving ? t().saving : t().save;
      refs.save.setAttribute("aria-label", label);
      refs.save.title = label;
    }
    function schedulePreview() {
      var ed = state.editor;
      var refs = state.editorRefs;
      if (!ed) return;
      var previewToken = ++state.editorPreviewToken;
      if (state.editorPreviewTimer) {
        clearTimeout(state.editorPreviewTimer);
        state.editorPreviewTimer = null;
      }
      if (!refs || !refs.preview) return;
      var copy = t();
      var trigger = triggerFromForm(ed.form);
      if (!trigger) {
        ed.previewInvalid = true;
        refs.preview.textContent = copy.previewInvalid;
        refs.preview.classList.add("is-error");
        updateSaveState();
        return;
      }
      if (trigger.kind === "watch") {
        // A file has no calendar; "not applicable" is the answer, not an error.
        ed.previewInvalid = false;
        refs.preview.textContent = copy.previewWatch;
        refs.preview.classList.remove("is-error");
        updateSaveState();
        return;
      }
      if (!api || typeof api.previewTrigger !== "function") {
        ed.previewInvalid = false;
        refs.preview.textContent = "";
        refs.preview.classList.remove("is-error");
        updateSaveState();
        return;
      }
      refs.preview.textContent = copy.previewPending;
      refs.preview.classList.remove("is-error");
      state.editorPreviewTimer = setTimeout(function () {
        state.editorPreviewTimer = null;
        Promise.resolve(api.previewTrigger(trigger))
          .then(function (result) {
            if (state.editor !== ed || state.editorPreviewToken !== previewToken ||
                !state.editorRefs || !state.editorRefs.preview) return;
            if (result && result.ok === true && Array.isArray(result.runs)) {
              ed.previewInvalid = false;
              refs.preview.classList.remove("is-error");
              refs.preview.textContent = result.runs.length
                ? copy.previewTitle + ": " + result.runs.map(formatWhen).join(" · ")
                : copy.previewNone;
            } else if (result && result.error === "not_applicable" && trigger.kind === "watch") {
              ed.previewInvalid = false;
              refs.preview.classList.remove("is-error");
              refs.preview.textContent = copy.previewWatch;
            } else {
              ed.previewInvalid = true;
              refs.preview.classList.add("is-error");
              refs.preview.textContent = copy.previewInvalid;
            }
            updateSaveState();
          })
          .catch(function () {
            // A preview outage is not a reason the user cannot save: main
            // validates the same schedule again. Leave the prior state alone.
            if (state.editor !== ed || state.editorPreviewToken !== previewToken) return;
            refs.preview.textContent = "";
            refs.preview.classList.remove("is-error");
            updateSaveState();
          });
      }, 240);
    }
    function saveEditor() {
      var ed = state.editor;
      if (!ed || !editorValid()) return;
      var input = buildInputFromForm(ed.form);
      if (!input) {
        ed.error = errorText("action_invalid");
        renderEditorError();
        updateSaveState();
        return;
      }
      ed.saving = true;
      ed.error = "";
      renderEditorError();
      updateSaveState();
      var wasEditing = ed.editing;
      var request;
      if (wasEditing) {
        request = api && typeof api.updateJob === "function"
          ? api.updateJob(ed.jobId, input)
          : Promise.resolve({ ok: false, error: "invalid_request" });
      } else {
        request = api && typeof api.createJob === "function"
          ? api.createJob(input)
          : Promise.resolve({ ok: false, error: "invalid_request" });
      }
      Promise.resolve(request)
        .then(function (result) {
          if (state.editor !== ed) return;
          ed.saving = false;
          if (result && result.ok) {
            closeEditor(true);
            showStatus(wasEditing ? t().jobUpdated : t().jobCreated, false);
            reload(true);
          } else {
            ed.error = errorText(result && result.error, result && result.errorDetail);
            renderEditorError();
            updateSaveState();
          }
        })
        .catch(function (err) {
          if (state.editor !== ed) return;
          ed.saving = false;
          ed.error = errorText("unexpected_error");
          renderEditorError();
          updateSaveState();
        });
    }

    // ── Catalogue ────────────────────────────────────────────────────────────
    var catalogPromise = null;
    function loadCatalog() {
      if (!api) return Promise.resolve();
      if (catalogPromise) return catalogPromise;
      var workflows = typeof api.loadWorkflows === "function"
        ? Promise.resolve(api.loadWorkflows()).catch(function () { return []; })
        : Promise.resolve([]);
      var skills = typeof api.loadSkills === "function"
        ? Promise.resolve(api.loadSkills()).catch(function () { return []; })
        : Promise.resolve([]);
      catalogPromise = Promise.all([workflows, skills]).then(function (result) {
        state.workflows = asArray(result[0]).map(normalizeWorkflow)
          .filter(function (w) { return w !== null; });
        state.skills = asArray(result[1]).map(normalizeSkill)
          .filter(function (s) { return s !== null; });
        state.catalogLoaded = true;
      }).catch(function () {
        state.catalogLoaded = true;
      }).then(function () {
        catalogPromise = null;
      });
      return catalogPromise;
    }
    function refreshEditorCatalogs() {
      if (!state.editor) return;
      var active = sh.activeElement;
      var fields = Array.prototype.slice.call(editorWrapEl.querySelectorAll("input, select, textarea"));
      var index = active ? fields.indexOf(active) : -1;
      var selStart = null;
      var selEnd = null;
      if (index >= 0 && typeof active.selectionStart === "number") {
        selStart = active.selectionStart;
        selEnd = active.selectionEnd;
      }
      buildEditorDom();
      render();
      if (index >= 0) {
        var next = editorWrapEl.querySelectorAll("input, select, textarea")[index];
        if (next) {
          try { next.focus({ preventScroll: true }); } catch (err) { /* gone */ }
          if (selStart !== null && typeof next.setSelectionRange === "function") {
            try { next.setSelectionRange(selStart, selEnd); } catch (err2) { /* not a text field */ }
          }
        }
      }
    }

    // ── Render dispatch ──────────────────────────────────────────────────────
    function paintEditorView() {
      jobsToolsEl.hidden = true;
      limitsLineEl.hidden = true;
      budgetBlockEl.hidden = true;
      trashBlockEl.hidden = true;
      jobsListEl.hidden = true;
      jobsEmptyEl.hidden = true;
      editorWrapEl.hidden = false;
    }
    function render() {
      if (state.closing) return;
      var runsView = state.view === "runs";
      paintChrome();
      paintApprovals();
      if (runsView) {
        runsViewEl.hidden = false;
        jobsViewEl.hidden = true;
        var selected = state.selectedKey ? runByKey(state.selectedKey) : null;
        if (state.selectedKey && !selected) state.selectedKey = "";
        if (selected) paintRunDetail(selected);
        else paintRunsList();
      } else {
        runsViewEl.hidden = true;
        jobsViewEl.hidden = false;
        if (state.editor) paintEditorView();
        else paintJobs();
      }
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
      reportHeight();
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
    function setView(view) {
      var next = view === "jobs" ? "jobs" : "runs";
      if (state.view === next) return;
      if (state.editor) {
        if (state.editor.dirty) {
          var copy = t();
          openAutomationConfirm({
            title: copy.discardTitle,
            body: copy.discardBody,
            confirm: copy.discard,
            cancel: copy.keepEditing,
            onConfirm: function () {
              closeEditor(false);
              setView(next);
            },
          });
          return;
        }
        closeEditor(false);
      }
      state.view = next;
      state.selectedKey = "";
      render();
      var target = next === "jobs" ? viewJobsBtn : viewRunsBtn;
      try { target.focus(); } catch (err) { focusPanel(); }
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function snapshotScroll() {
      var editorScroll = editorWrapEl.querySelector(".editor-scroll");
      return {
        list: listEl.scrollTop,
        live: liveListEl.scrollTop,
        detail: detailEl.scrollTop,
        jobs: jobsListEl.scrollTop,
        editor: editorScroll ? editorScroll.scrollTop : 0,
        approvals: approvalsListEl.scrollTop
      };
    }
    function restoreScroll(snap) {
      if (!snap) return;
      requestAnimationFrame(function () {
        if (state.closing) return;
        listEl.scrollTop = snap.list;
        liveListEl.scrollTop = snap.live;
        detailEl.scrollTop = snap.detail;
        jobsListEl.scrollTop = snap.jobs;
        approvalsListEl.scrollTop = snap.approvals;
        var editorScroll = editorWrapEl.querySelector(".editor-scroll");
        if (editorScroll) editorScroll.scrollTop = snap.editor;
      });
    }
    function reload(preserve) {
      if (state.closing || !api) {
        adoptJobs(null);
        adoptRuns(null);
        state.readFailed = true;
        state.loading = false;
        showStatus(t().readFailed, true);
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
        var jobsOk = adoptJobs(result[0]);
        var runsOk = adoptRuns(result[1]);
        state.readFailed = !jobsOk || !runsOk;
        if (state.readFailed) {
          showStatus(t().readFailed, true);
        } else if (state.statusText === t().readFailed) {
          clearStatus();
        }
        render();
        if (snap) restoreScroll(snap);
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        state.readFailed = true;
        showStatus(t().readFailed, true);
        render();
        if (snap) restoreScroll(snap);
      });
    }
    function scheduleReload() {
      if (state.closing) return;
      if (state.reloadTimer) clearTimeout(state.reloadTimer);
      state.reloadTimer = setTimeout(function () {
        state.reloadTimer = null;
        reload(true);
      }, 120);
    }

    // ── Height + focus ───────────────────────────────────────────────────────
    function shown(node) {
      return node && !node.hidden && node.getClientRects().length > 0;
    }
    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var hiddenByScroll = 0;
        var editorScroll = editorWrapEl.querySelector(".editor-scroll");
        var nodes = [listEl, detailEl, liveListEl, jobsListEl, editorScroll,
          approvalsListEl, trashBlockEl];
        for (var i = 0; i < nodes.length; i++) {
          var node = nodes[i];
          if (!shown(node)) continue;
          hiddenByScroll += Math.max(0, node.scrollHeight - node.clientHeight);
        }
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
      var node = target;
      while (node) {
        if (node === sh) break;
        if (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT" ||
          node.isContentEditable === true) return true;
        node = node.parentNode;
      }
      return false;
    }

    // ── Events ───────────────────────────────────────────────────────────────
    viewRunsBtn.addEventListener("click", function (event) {
      event.preventDefault();
      setView("runs");
    });
    viewJobsBtn.addEventListener("click", function (event) {
      event.preventDefault();
      setView("jobs");
    });
    newJobBtn.addEventListener("click", function (event) {
      event.preventDefault();
      openEditor(null);
    });
    trashToggleBtn.addEventListener("click", function (event) {
      event.preventDefault();
      toggleTrash();
    });
    pauseBtn.addEventListener("click", function (event) {
      event.preventDefault();
      togglePausedAll();
    });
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
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    liveListEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    jobsListEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    approvalsListEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    editorWrapEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    dialogLayer.addEventListener("click", function (event) {
      if (event.target === dialogLayer) closeAutomationDialog(true);
    });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      if (state.confirmDialog) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeAutomationDialog(true);
          return;
        }
        if (event.key === "Tab") {
          var focusables = Array.prototype.slice.call(
            dialogLayer.querySelectorAll("button:not([disabled])"),
          );
          if (focusables.length) {
            var at = focusables.indexOf(sh.activeElement);
            var nextFocus = event.shiftKey
              ? (at <= 0 ? focusables.length - 1 : at - 1)
              : (at < 0 || at >= focusables.length - 1 ? 0 : at + 1);
            event.preventDefault();
            event.stopPropagation();
            try { focusables[nextFocus].focus(); } catch (err) { /* gone */ }
          }
          return;
        }
        return;
      }

      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (state.editor) { requestCloseEditor(true); return; }
        if (state.view === "runs") {
          if (state.selectedKey) { goBackToList(); return; }
          if (state.query) {
            searchInput.value = "";
            selectFromSearch("");
            return;
          }
        } else if (state.budget.open) {
          state.budget.open = false;
          state.budget.draft = null;
          state.budget.error = "";
          paintBudget();
          return;
        }
        if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }

      if (isEditable(event.target)) return;

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && state.view === "runs") {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }

      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        var delta = event.key === "ArrowDown" ? 1 : -1;
        if (state.view === "runs") {
          if (!listEl.hidden) {
            var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
            if (!rows.length) return;
            var index = rows.indexOf(sh.activeElement);
            index = index < 0 ? 0 : (index + delta + rows.length) % rows.length;
            try { rows[index].focus(); } catch (err) { /* gone */ }
          } else if (!detailEl.hidden) {
            detailEl.scrollTop += delta * 48;
          }
        } else if (!state.editor) {
          var targets = Array.prototype.slice.call(
            jobsListEl.querySelectorAll(".job-main, .job-actions .mini, .trash-entry .mini"));
          if (!targets.length) return;
          var current = targets.indexOf(sh.activeElement);
          current = current < 0 ? 0 : (current + delta + targets.length) % targets.length;
          try { targets[current].focus(); } catch (err) { /* gone */ }
        }
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = sh.activeElement;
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
      if (state.editorPreviewTimer) {
        clearTimeout(state.editorPreviewTimer);
        state.editorPreviewTimer = null;
      }
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
      }
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var started = false;
    function start() {
      if (started) return;
      started = true;
      loadCatalog();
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
      destroy: destroy
    };
  }

  window.PetRunPanel = {
    available: true,
    mount: mount
  };
})();

