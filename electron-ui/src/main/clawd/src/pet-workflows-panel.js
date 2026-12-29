/**
 * pet-workflows-panel.js — the Workflows page, hosted in the pet surface.
 *
 * The catalogue is the same list the AIPA Workflows page paints; the editor is
 * no longer a hand-off. It edits the same `prefs.workflows` document through
 * the narrow `workflowsPanelAPI` bridge (one fixed `prefs:set('workflows')` +
 * `prefs:set('trashedWorkflows')` pair, validated in the preload).
 *
 * What this module owns:
 *   - create, rename (preset names stay fixed, as in the renderer), duplicate,
 *     delete into the 30-day holding area, restore, permanent delete;
 *   - workflow order and step order;
 *   - each step's title, instruction prompt, node type, condition, branches and
 *     parallel prompts — the fields the real WorkflowStep model has;
 *   - read-modify-write that spreads every original object, so unknown fields
 *     (`canvasPos`, `groupId`, source metadata, future keys) survive a save.
 *
 * What it deliberately does not do: run a workflow. Execution, the canvas and
 * scheduling stay in AIPA; this surface is the editor for the records those
 * features consume.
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
    <div class="tools" id="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search workflows" placeholder="Search workflows" title="Search workflows" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="sortControl" role="group" aria-label="Sort">
        <button class="seg is-active" type="button" data-sort="updated" aria-pressed="true"></button>
        <button class="seg" type="button" data-sort="runs" aria-pressed="false"></button>
        <button class="seg" type="button" data-sort="order" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <div class="list" id="list"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
      <div class="editor" id="editor" hidden></div>
      <div class="trash" id="trash" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="undoBtn" type="button" hidden></button>
      <button class="ghost" id="trashBtn" type="button"></button>
      <button class="ghost ghost-primary" id="newBtn" type="button"></button>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "WORKFLOWS",
      scope: "WORKFLOWS",
      sortGroup: "Sort",
      sortUpdated: "Updated",
      sortRuns: "Most run",
      sortOrder: "Order",
      searchPlaceholder: "Search workflows",
      searchLabel: "Search workflows",
      clearSearch: "Clear search",
      loadFailed: "Couldn't load workflows",
      loadFailedSub: "Check the preferences store and try again.",
      retry: "Retry",
      copySuffix: " (copy)",
      readOnly: "Read-only bridge · open AIPA to edit",
      footIdle: "Editable here",
      back: "Back",
      cancel: "Cancel",
      confirm: "Confirm",
      detailBadge: "WORKFLOW",
      stepsTitle: "STEPS",
      emptyTitle: "No workflows yet",
      emptySub: "Create one here, or in AIPA.",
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
      newWorkflow: "New workflow",
      trashBtn: "Recently deleted ({n})",
      undo: "Undo",
      edit: "Edit",
      duplicate: "Duplicate",
      moveUp: "Move up",
      moveDown: "Move down",
      delete: "Delete",
      createTitle: "NEW WORKFLOW",
      editTitle: "EDIT WORKFLOW",
      presetBadge: "PRESET",
      nameLabel: "Name",
      namePlaceholder: "Workflow name",
      descLabel: "Description",
      descPlaceholder: "What this workflow does",
      iconLabel: "Icon",
      stepsLabel: "STEPS ({n}/20)",
      addStep: "Add step",
      removeStep: "Remove step",
      stepTitlePlaceholder: "Step title",
      typeLabel: "Type",
      typePrompt: "Prompt",
      typeNoteOption: "Note",
      promptLabel: "Instruction",
      promptPlaceholder: "Prompt sent for this step",
      conditionLabel: "Condition",
      conditionPlaceholder: "When should this branch be taken?",
      branchLabelPlaceholder: "Label",
      branchPromptPlaceholder: "Branch prompt",
      addBranch: "Add branch",
      removeBranch: "Remove branch",
      parallelLabel: "Prompts (one per line)",
      parallelPlaceholder: "One prompt per line",
      save: "Save",
      create: "Create",
      saving: "Saving…",
      saved: "Saved",
      saveFailed: "Save failed",
      invalidDocument: "The document was refused.",
      writeFailed: "Could not write preferences.",
      invalidName: "Name is required.",
      invalidSteps: "Add at least one step with an instruction or condition.",
      limitReached: "50 workflows is the limit.",
      created: "Workflow created",
      updated: "Workflow saved",
      duplicated: "Workflow duplicated",
      deletedTrash: "Moved to Recently deleted for 30 days",
      trashCapped: "Moved to trash; the oldest entry was removed.",
      restored: "Workflow restored",
      restoreLimit: "50 workflows is the limit; restore refused.",
      restoreNotFound: "That workflow is no longer in the trash.",
      trashRemoved: "Deleted forever",
      moved: "Order updated",
      presetLocked: "Preset names are fixed; edit the steps instead.",
      discardTitle: "Discard changes?",
      discardBody: "Your edits to this workflow will be lost.",
      discard: "Discard",
      keepEditing: "Keep editing",
      confirmDeleteTitle: "Delete workflow?",
      confirmDeleteBody: "“{name}” moves to Recently deleted for 30 days, where you can restore it.",
      confirmDeleteForeverTitle: "Delete forever?",
      confirmDeleteForeverBody: "“{name}” cannot be restored.",
      trashTitle: "RECENTLY DELETED",
      trashSub: "Deleted workflows are restorable for 30 days.",
      trashEmptyTitle: "Nothing in Recently deleted",
      trashEmptySub: "Deleted workflows rest here for 30 days.",
      restore: "Restore",
      deleteForever: "Delete forever",
      deletedAge: "Deleted {age}",
      removesIn: "removes in {n}d",
    },
    zh: {
      eyebrow: "工作流",
      scope: "工作流",
      sortGroup: "排序",
      sortUpdated: "最近更新",
      sortRuns: "运行最多",
      sortOrder: "顺序",
      searchPlaceholder: "搜索工作流",
      searchLabel: "搜索工作流",
      clearSearch: "清除搜索",
      loadFailed: "没能载入工作流",
      loadFailedSub: "检查偏好设置后重试。",
      retry: "重试",
      copySuffix: "（副本）",
      readOnly: "只读桥接 · 打开 AIPA 编辑",
      footIdle: "可在此编辑",
      back: "返回",
      cancel: "取消",
      confirm: "确认",
      detailBadge: "工作流",
      stepsTitle: "步骤",
      emptyTitle: "还没有工作流",
      emptySub: "可以在这里或 AIPA 中创建。",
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
      newWorkflow: "新建工作流",
      trashBtn: "最近删除 ({n})",
      undo: "撤销",
      edit: "编辑",
      duplicate: "复制",
      moveUp: "上移",
      moveDown: "下移",
      delete: "删除",
      createTitle: "新建工作流",
      editTitle: "编辑工作流",
      presetBadge: "预设",
      nameLabel: "名称",
      namePlaceholder: "工作流名称",
      descLabel: "描述",
      descPlaceholder: "这个工作流做什么",
      iconLabel: "图标",
      stepsLabel: "步骤 ({n}/20)",
      addStep: "添加步骤",
      removeStep: "删除步骤",
      stepTitlePlaceholder: "步骤标题",
      typeLabel: "类型",
      typePrompt: "提示",
      typeNoteOption: "备注",
      promptLabel: "指令",
      promptPlaceholder: "这一步发送的提示词",
      conditionLabel: "条件",
      conditionPlaceholder: "什么时候走这个分支？",
      branchLabelPlaceholder: "标签",
      branchPromptPlaceholder: "分支提示词",
      addBranch: "添加分支",
      removeBranch: "删除分支",
      parallelLabel: "提示词（每行一条）",
      parallelPlaceholder: "每行一条提示词",
      save: "保存",
      create: "创建",
      saving: "正在保存…",
      saved: "已保存",
      saveFailed: "保存失败",
      invalidDocument: "文档被拒绝。",
      writeFailed: "无法写入偏好设置。",
      invalidName: "名称不能为空。",
      invalidSteps: "至少添加一个含指令或条件的步骤。",
      limitReached: "最多 50 个工作流。",
      created: "工作流已创建",
      updated: "工作流已保存",
      duplicated: "工作流已复制",
      deletedTrash: "已移入最近删除，可保留 30 天",
      trashCapped: "已移入回收站；最旧的条目已被移除。",
      restored: "工作流已恢复",
      restoreLimit: "最多 50 个工作流，无法恢复。",
      restoreNotFound: "该工作流已不在回收站。",
      trashRemoved: "已永久删除",
      moved: "顺序已更新",
      presetLocked: "预设名称固定，请编辑步骤。",
      discardTitle: "放弃更改？",
      discardBody: "对这个工作流的编辑将丢失。",
      discard: "放弃",
      keepEditing: "继续编辑",
      confirmDeleteTitle: "删除工作流？",
      confirmDeleteBody: "“{name}”会移入最近删除，可在 30 天内恢复。",
      confirmDeleteForeverTitle: "永久删除？",
      confirmDeleteForeverBody: "“{name}”将无法恢复。",
      trashTitle: "最近删除",
      trashSub: "删除的工作流可恢复 30 天。",
      trashEmptyTitle: "最近删除为空",
      trashEmptySub: "删除的工作流会在这里保留 30 天。",
      restore: "恢复",
      deleteForever: "永久删除",
      deletedAge: "删除于 {age}",
      removesIn: "{n} 天后移除",
    },
    ko: {
      eyebrow: "워크플로",
      scope: "워크플로",
      sortGroup: "정렬",
      sortUpdated: "최근 업데이트",
      sortRuns: "많이 실행",
      sortOrder: "순서",
      searchPlaceholder: "워크플로 검색",
      searchLabel: "워크플로 검색",
      clearSearch: "검색 지우기",
      loadFailed: "워크플로를 불러오지 못했습니다",
      loadFailedSub: "환경설정을 확인한 뒤 다시 시도하세요.",
      retry: "다시 시도",
      copySuffix: " (사본)",
      readOnly: "읽기 전용 브리지 · AIPA에서 편집",
      footIdle: "여기서 편집 가능",
      back: "뒤로",
      cancel: "취소",
      confirm: "확인",
      detailBadge: "워크플로",
      stepsTitle: "단계",
      emptyTitle: "아직 워크플로가 없습니다",
      emptySub: "여기서 또는 AIPA에서 만드세요.",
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
      newWorkflow: "새 워크플로",
      trashBtn: "최근 삭제됨 ({n})",
      undo: "실행 취소",
      edit: "편집",
      duplicate: "복제",
      moveUp: "위로",
      moveDown: "아래로",
      delete: "삭제",
      createTitle: "새 워크플로",
      editTitle: "워크플로 편집",
      presetBadge: "프리셋",
      nameLabel: "이름",
      namePlaceholder: "워크플로 이름",
      descLabel: "설명",
      descPlaceholder: "이 워크플로가 하는 일",
      iconLabel: "아이콘",
      stepsLabel: "단계 ({n}/20)",
      addStep: "단계 추가",
      removeStep: "단계 삭제",
      stepTitlePlaceholder: "단계 제목",
      typeLabel: "유형",
      typePrompt: "프롬프트",
      typeNoteOption: "노트",
      promptLabel: "지시",
      promptPlaceholder: "이 단계에서 보낼 프롬프트",
      conditionLabel: "조건",
      conditionPlaceholder: "언제 이 분기를 사용하나요?",
      branchLabelPlaceholder: "레이블",
      branchPromptPlaceholder: "분기 프롬프트",
      addBranch: "분기 추가",
      removeBranch: "분기 삭제",
      parallelLabel: "프롬프트(한 줄에 하나)",
      parallelPlaceholder: "한 줄에 프롬프트 하나",
      save: "저장",
      create: "만들기",
      saving: "저장 중…",
      saved: "저장됨",
      saveFailed: "저장 실패",
      invalidDocument: "문서가 거부되었습니다.",
      writeFailed: "환경설정을 쓸 수 없습니다.",
      invalidName: "이름이 필요합니다.",
      invalidSteps: "지시나 조건이 있는 단계를 하나 이상 추가하세요.",
      limitReached: "워크플로는 50개까지입니다.",
      created: "워크플로가 생성되었습니다",
      updated: "워크플로가 저장되었습니다",
      duplicated: "워크플로가 복제되었습니다",
      deletedTrash: "최근 삭제됨으로 이동했습니다(30일 보관)",
      trashCapped: "휴지통으로 이동했습니다. 가장 오래된 항목이 삭제되었습니다.",
      restored: "워크플로가 복원되었습니다",
      restoreLimit: "워크플로는 50개까지입니다. 복원할 수 없습니다.",
      restoreNotFound: "해당 워크플로가 더 이상 휴지통에 없습니다.",
      trashRemoved: "영구 삭제했습니다",
      moved: "순서를 업데이트했습니다",
      presetLocked: "프리셋 이름은 고정입니다. 단계를 편집하세요.",
      discardTitle: "변경 사항을 버릴까요?",
      discardBody: "이 워크플로에 대한 편집 내용이 사라집니다.",
      discard: "버리기",
      keepEditing: "계속 편집",
      confirmDeleteTitle: "워크플로를 삭제할까요?",
      confirmDeleteBody: "“{name}”이(가) 최근 삭제됨으로 이동하며 30일 동안 복원할 수 있습니다.",
      confirmDeleteForeverTitle: "영구 삭제할까요?",
      confirmDeleteForeverBody: "“{name}”은(는) 복원할 수 없습니다.",
      trashTitle: "최근 삭제됨",
      trashSub: "삭제된 워크플로는 30일 동안 복원할 수 있습니다.",
      trashEmptyTitle: "최근 삭제됨이 비어 있습니다",
      trashEmptySub: "삭제된 워크플로가 여기에 30일 동안 보관됩니다.",
      restore: "복원",
      deleteForever: "영구 삭제",
      deletedAge: "{age}에 삭제됨",
      removesIn: "{n}일 후 제거",
    },
  };

  var WORKFLOW_EMOJIS = [
    "\u{1F4CB}", "\u{1F4CA}", "\u{1F4DD}", "✨", "\u{1F680}",
    "\u{1F9E0}", "\u{1F3AF}", "\u{1F50D}", "\u{1F4A1}", "\u{1F4E7}",
    "\u{1F30D}", "⚙️",
  ];
  var DEFAULT_ICON = "\u{1F4CB}";
  var MAX_WORKFLOWS = 50;
  var MAX_NAME = 50;
  var MAX_STEPS = 20;
  var MAX_TRASH = 20;
  var TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  var UNDO_MS = 8000;
  var STEP_INDEX_STRIDE = 100;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-workflows-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.workflowsPanelAPI || null;
    // The surface preload carries the validated write bridge. The menu's older
    // read-only preload does not; there the panel degrades to its catalogue and
    // says why instead of pretending an edit saved.
    var editable = !!(api && typeof api.save === "function");

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var toolsEl = sh.getElementById("tools");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var sortControl = sh.getElementById("sortControl");
    var sortButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg"));
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var editorEl = sh.getElementById("editor");
    var trashEl = sh.getElementById("trash");
    var footNoteEl = sh.getElementById("footNote");
    var undoBtn = sh.getElementById("undoBtn");
    var trashBtn = sh.getElementById("trashBtn");
    var newBtn = sh.getElementById("newBtn");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      workflows: [],
      trash: [],
      query: "",
      sort: "updated",
      view: "list",
      selectedId: null,
      draft: null,
      dialog: null,
      undo: null,
      notice: null,
      save: {
        inflight: false,
        pending: null,
        status: "idle",
        error: "",
        savedTimer: null,
      },
      loadToken: 0,
      loading: false,
      loaded: false,
      loadFailed: false,
      booted: false,
      closing: false,
      heightFrame: null,
      focusRequest: null,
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
    function asText(value) { return typeof value === "string" ? value.trim() : ""; }
    function ownKeys(obj) {
      return obj && typeof obj === "object" && !Array.isArray(obj) ? Object.keys(obj) : [];
    }
    function copyOwn(source, target) {
      var keys = ownKeys(source);
      for (var i = 0; i < keys.length; i++) target[keys[i]] = source[keys[i]];
      return target;
    }
    function genId(prefix) {
      return prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    }
    function pad2(n) { return n < 9 ? "0" + (n + 1) : String(n + 1); }
    function div(className) { var el = document.createElement("div"); el.className = className; return el; }
    function span(className, textValue) {
      var el = document.createElement("span");
      if (className) el.className = className;
      if (textValue !== undefined) el.textContent = textValue;
      return el;
    }
    function button(className, label, onClick) {
      var el = document.createElement("button");
      el.type = "button";
      el.className = className;
      el.textContent = label;
      el.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick(event);
      });
      return el;
    }
    function tryFocus(el) {
      if (!el) return false;
      try { el.focus({ preventScroll: true }); return true; } catch (err) { /* fall through */ }
      try { el.focus(); return true; } catch (err2) { return false; }
    }

    // ── Workflow model helpers ───────────────────────────────────────────────
    function workflowName(raw) { return asText(raw && raw.name); }
    function workflowDescription(raw) { return asText(raw && raw.description); }
    function workflowIcon(raw) { return asText(raw && raw.icon); }
    function workflowSteps(raw) { return asArray(raw && raw.steps); }
    function workflowUpdated(raw) {
      if (raw && typeof raw.updatedAt === "number" && isFinite(raw.updatedAt)) return raw.updatedAt;
      if (raw && typeof raw.createdAt === "number" && isFinite(raw.createdAt)) return raw.createdAt;
      return 0;
    }
    function workflowRuns(raw) {
      var value = raw && raw.runCount;
      return typeof value === "number" && isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }
    function stepTitle(step, index) {
      return asText(step && step.title) || fmt(t().stepLabel, { n: index + 1 });
    }
    function stepType(step) {
      var value = step && step.nodeType;
      return value === "condition" || value === "parallel" || value === "note" ? value : "prompt";
    }
    function stepHasContent(step) {
      if (!step || typeof step !== "object") return false;
      if (asText(step.prompt)) return true;
      if (asArray(step.parallelPrompts).some(function (entry) { return asText(entry); })) return true;
      if (asText(step.condition)) return true;
      return asArray(step.branches).some(function (branch) { return asText(branch && branch.prompt); });
    }
    function findWorkflow(id) {
      for (var i = 0; i < state.workflows.length; i++) {
        if (state.workflows[i] && state.workflows[i].id === id) return state.workflows[i];
      }
      return null;
    }
    function workflowIndex(id) {
      for (var i = 0; i < state.workflows.length; i++) {
        if (state.workflows[i] && state.workflows[i].id === id) return i;
      }
      return -1;
    }
    function trashIndex(id) {
      for (var i = 0; i < state.trash.length; i++) {
        if (state.trash[i] && state.trash[i].workflow && state.trash[i].workflow.id === id) return i;
      }
      return -1;
    }
    function cloneStep(step) {
      var out = copyOwn(step || {}, {});
      out.branches = asArray(step && step.branches).map(function (branch) {
        return copyOwn(branch || {}, {});
      });
      out.parallelPrompts = asArray(step && step.parallelPrompts).slice();
      if (step && step.canvasPos && typeof step.canvasPos === "object") {
        out.canvasPos = { x: step.canvasPos.x, y: step.canvasPos.y };
      }
      return out;
    }
    function newStep() {
      return { id: genId("step"), title: "", prompt: "" };
    }
    function cloneWorkflow(raw) {
      var out = copyOwn(raw || {}, {});
      out.steps = workflowSteps(raw).map(cloneStep);
      return out;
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
    function errorText(code) {
      if (code === "invalid_document") return t().invalidDocument;
      if (code === "write_failed") return t().writeFailed;
      return t().saveFailed;
    }

    // ── Filtering and sorting ────────────────────────────────────────────────
    function visibleRows() {
      var q = state.query.toLowerCase();
      var rows = state.workflows.filter(function (row) {
        if (!row || typeof row !== "object") return false;
        if (!q) return true;
        return workflowName(row).toLowerCase().indexOf(q) !== -1 ||
          workflowDescription(row).toLowerCase().indexOf(q) !== -1;
      });
      if (state.sort === "order") return rows;
      rows.sort(function (a, b) {
        if (state.sort === "runs" && workflowRuns(a) !== workflowRuns(b)) {
          return workflowRuns(b) - workflowRuns(a);
        }
        if (workflowUpdated(a) !== workflowUpdated(b)) return workflowUpdated(b) - workflowUpdated(a);
        var byName = workflowName(a).localeCompare(workflowName(b));
        if (byName !== 0) return byName;
        return workflowDescription(a).localeCompare(workflowDescription(b));
      });
      return rows;
    }

    // ── Status and saving ────────────────────────────────────────────────────
    function clearSavedTimer() {
      if (state.save.savedTimer) {
        clearTimeout(state.save.savedTimer);
        state.save.savedTimer = null;
      }
    }
    function setNotice(text, isError) {
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
      state.notice = { text: text, error: isError === true, timer: null };
      state.notice.timer = setTimeout(function () {
        if (!state.notice) return;
        state.notice = null;
        paintStatus();
      }, 5000);
      paintStatus();
    }
    function paintStatus() {
      var copy = t();
      var text = "";
      var isError = false;
      var isOk = false;
      if (state.loadFailed) {
        text = copy.loadFailed;
        isError = true;
      } else if (state.save.status === "failed" && !state.save.inflight && !state.save.pending) {
        text = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        isError = true;
      } else if (state.notice) {
        text = state.notice.text;
        isError = state.notice.error;
      } else if (state.save.inflight || state.save.pending) {
        text = copy.saving;
      } else if (state.save.status === "saved") {
        text = copy.saved;
        isOk = true;
      } else {
        text = editable ? copy.footIdle : copy.readOnly;
      }
      footNoteEl.textContent = text;
      footNoteEl.classList.toggle("is-error", isError);
      footNoteEl.classList.toggle("is-ok", isOk);

      var editorStatus = sh.getElementById("editorStatus");
      if (editorStatus && state.draft) {
        var message = state.draft.error || "";
        if (!message) {
          if (state.save.inflight || state.save.pending) message = copy.saving;
          else if (state.save.status === "saved") message = copy.saved;
          else if (state.save.status === "failed") message = copy.saveFailed + (state.save.error ? ": " + errorText(state.save.error) : "");
        }
        editorStatus.textContent = message;
        editorStatus.classList.toggle("is-error", !!state.draft.error || state.save.status === "failed");
        editorStatus.classList.toggle("is-ok", !state.draft.error && state.save.status === "saved");
      }
    }
    function scheduleSavedClear() {
      clearSavedTimer();
      state.save.savedTimer = setTimeout(function () {
        state.save.savedTimer = null;
        if (state.save.status === "saved" && !state.save.inflight && !state.save.pending) {
          state.save.status = "idle";
          paintStatus();
        }
      }, 3500);
    }
    function markDraftDirty() {
      if (!state.draft) return;
      state.draft.dirty = true;
      state.draft.rev = (state.draft.rev || 0) + 1;
      state.draft.error = "";
      clearSavedTimer();
      if (!state.save.inflight && !state.save.pending && state.save.status === "saved") {
        state.save.status = "idle";
      }
      paintStatus();
    }

    // One save in flight. A second request replaces the pending snapshot
    // instead of stacking: only the newest document is written after the first
    // answer returns. Responses are never applied over local state; the editor
    // is the newer authority, and a refusal only paints "failed".
    function enqueueSave(workflows, trash, exit, rev) {
      state.save.pending = {
        workflows: workflows,
        trash: trash,
        exit: typeof exit === "function" ? exit : null,
        rev: typeof rev === "number" ? rev : 0,
      };
      state.save.status = "saving";
      state.save.error = "";
      clearSavedTimer();
      paintStatus();
      if (!state.save.inflight) flushSave();
    }
    function flushSave() {
      if (state.save.inflight || !state.save.pending) return;
      var job = state.save.pending;
      state.save.pending = null;
      state.save.inflight = true;
      state.save.status = "saving";
      paintStatus();

      var finish = function (result) {
        state.save.inflight = false;
        if (result && result.ok) {
          var hasPending = !!state.save.pending;
          var draftUnchanged = !state.draft || state.draft.rev === job.rev;
          if (!hasPending) {
            if (job.exit && draftUnchanged && !(state.draft && state.draft.dirty)) {
              state.save.status = "saved";
              scheduleSavedClear();
              job.exit();
            } else if (state.draft && state.draft.dirty) {
              // The save answered, but the user typed after it left. Keep the
              // editor and say the newer local state still needs a save.
              state.save.status = "idle";
            } else {
              state.save.status = "saved";
              scheduleSavedClear();
            }
          }
        } else {
          state.save.status = "failed";
          state.save.error = result && result.error ? result.error : "write_failed";
          state.save.pending = null;
        }
        if (state.save.pending) flushSave();
        else paintStatus();
      };
      var fail = function () {
        state.save.inflight = false;
        state.save.status = "failed";
        state.save.error = "write_failed";
        state.save.pending = null;
        paintStatus();
      };

      if (!api || typeof api.save !== "function") {
        fail();
        return;
      }
      try {
        Promise.resolve(api.save({
          workflows: job.workflows,
          trashedWorkflows: job.trash,
        })).then(finish).catch(fail);
      } catch (err) {
        fail();
      }
    }

    // ── Rendering chrome ─────────────────────────────────────────────────────
    function paintChrome() {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      var rows = visibleRows();
      countEl.textContent = String(rows.length);
      countEl.setAttribute("data-zero", rows.length === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      sortControl.setAttribute("aria-label", copy.sortGroup);
      for (var i = 0; i < sortButtons.length; i++) {
        var btn = sortButtons[i];
        btn.textContent = btn.dataset.sort === "updated" ? copy.sortUpdated
          : (btn.dataset.sort === "runs" ? copy.sortRuns : copy.sortOrder);
        var active = btn.dataset.sort === state.sort;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      toolsEl.hidden = state.view === "editor" || state.view === "trash";

      undoBtn.textContent = copy.undo;
      undoBtn.hidden = !editable || !state.undo || state.view === "editor";
      if (!editable) {
        // A read-only host has nowhere to hand the create gesture: hide it
        // rather than offering a button that would do nothing.
        newBtn.hidden = true;
        newBtn.disabled = true;
        trashBtn.hidden = true;
      } else {
        newBtn.textContent = copy.newWorkflow;
        newBtn.hidden = state.view === "editor";
        newBtn.disabled = !state.loaded || state.workflows.length >= MAX_WORKFLOWS;
        newBtn.title = !state.loaded ? copy.loadFailed
          : (state.workflows.length >= MAX_WORKFLOWS ? copy.limitReached : copy.newWorkflow);
        trashBtn.textContent = fmt(copy.trashBtn, { n: state.trash.length });
        trashBtn.hidden = state.view === "editor";
        var trashActive = state.view === "trash";
        trashBtn.classList.toggle("is-active", trashActive);
        trashBtn.setAttribute("aria-pressed", trashActive ? "true" : "false");
      }
      paintStatus();
    }

    function makeEmpty(kind) {
      var copy = t();
      var wrap = div("empty-box");
      var title = span("empty-title");
      var sub = span("empty-sub");
      if (kind === "search") {
        title.textContent = copy.noMatches;
        sub.textContent = copy.noMatchesSub;
      } else if (kind === "failed") {
        title.textContent = copy.loadFailed;
        sub.textContent = copy.loadFailedSub;
        var retry = button("act", copy.retry, function () { reload(); });
        wrap.appendChild(title);
        wrap.appendChild(sub);
        wrap.appendChild(retry);
        return wrap;
      } else {
        title.textContent = copy.emptyTitle;
        sub.textContent = copy.emptySub;
      }
      wrap.appendChild(title);
      wrap.appendChild(sub);
      return wrap;
    }

    function appendSep(parent) {
      var sep = span("sep", "·");
      parent.appendChild(sep);
    }

    function hideAllViews() {
      listEl.hidden = true;
      emptyEl.hidden = true;
      detailEl.hidden = true;
      editorEl.hidden = true;
      trashEl.hidden = true;
      listEl.textContent = "";
      emptyEl.textContent = "";
      detailEl.textContent = "";
      editorEl.textContent = "";
      trashEl.textContent = "";
    }

    function makeRow(row, index) {
      var btn = button("row", "", function () { openDetail(row.id); });
      btn.dataset.index = String(index);
      btn.dataset.id = row.id;
      btn.setAttribute("aria-label", workflowName(row));

      var body = div("row-body");
      var titleLine = div("title-line");
      var icon = workflowIcon(row);
      if (icon) {
        var iconEl = span("row-icon", icon);
        iconEl.setAttribute("aria-hidden", "true");
        titleLine.appendChild(iconEl);
      }
      titleLine.appendChild(span("title", workflowName(row)));
      body.appendChild(titleLine);

      if (workflowDescription(row)) {
        body.appendChild(span("description", workflowDescription(row)));
      }

      var meta = div("meta");
      meta.appendChild(span("stat", stepsText(workflowSteps(row).length)));
      appendSep(meta);
      meta.appendChild(span("stat", runsText(workflowRuns(row))));
      var age = relativeAge(workflowUpdated(row));
      if (age) {
        appendSep(meta);
        meta.appendChild(span("stat age", age));
      }
      body.appendChild(meta);
      btn.appendChild(body);
      return btn;
    }

    function paintList() {
      hideAllViews();
      listEl.hidden = false;
      detailEl.hidden = true;
      paintChrome();
      var rows = visibleRows();
      if (!rows.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty(state.query ? "search" : (state.loadFailed ? "failed" : "empty")));
        reportHeight();
        return;
      }
      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i], i));
      reportHeight();
    }

    // ── Detail ───────────────────────────────────────────────────────────────
    function makeStep(step, index) {
      var copy = t();
      var li = document.createElement("li");
      li.className = "step";

      var head = div("step-head");
      head.appendChild(span("step-num", pad2(index)));
      head.appendChild(span("step-title", stepTitle(step, index)));
      var type = typeText(stepType(step));
      if (type) {
        var badge = span("step-type", type);
        badge.dataset.type = stepType(step);
        head.appendChild(badge);
      }
      li.appendChild(head);

      var hasBody = false;
      if (asText(step && step.prompt)) {
        li.appendChild(span("step-prompt", asText(step.prompt)));
        hasBody = true;
      }
      if (asText(step && step.condition)) {
        var condition = document.createElement("p");
        condition.className = "step-condition";
        condition.appendChild(span("step-condition-lead", copy.conditionLead + ": "));
        condition.appendChild(document.createTextNode(asText(step.condition)));
        li.appendChild(condition);
        hasBody = true;
      }
      var branches = asArray(step && step.branches).filter(function (branch) {
        return branch && (asText(branch.label) || asText(branch.prompt));
      });
      if (branches.length) {
        var branchList = document.createElement("ul");
        branchList.className = "step-branches";
        for (var b = 0; b < branches.length; b++) {
          var item = document.createElement("li");
          item.className = "step-branch";
          if (asText(branches[b].label)) item.appendChild(span("branch-label", asText(branches[b].label)));
          if (asText(branches[b].prompt)) item.appendChild(span("branch-prompt", asText(branches[b].prompt)));
          branchList.appendChild(item);
        }
        li.appendChild(branchList);
        hasBody = true;
      }
      var parallels = asArray(step && step.parallelPrompts).filter(function (entry) {
        return typeof entry === "string" && entry.trim();
      });
      if (parallels.length) {
        var parallelList = document.createElement("ul");
        parallelList.className = "step-parallels";
        for (var p = 0; p < parallels.length; p++) {
          var parallelItem = document.createElement("li");
          parallelItem.className = "step-parallel";
          parallelItem.textContent = parallels[p];
          parallelList.appendChild(parallelItem);
        }
        li.appendChild(parallelList);
        hasBody = true;
      }
      if (!hasBody) {
        li.appendChild(span("step-quiet", copy.noInstruction));
      }
      return li;
    }

    function paintDetail() {
      var copy = t();
      var raw = findWorkflow(state.selectedId);
      if (!raw) {
        state.selectedId = null;
        state.view = "list";
        paintList();
        return;
      }
      hideAllViews();
      detailEl.hidden = false;
      paintChrome();

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.back, function () { backToList(); });
      back.id = "backBtn";
      head.appendChild(back);
      head.appendChild(span("detail-badge", copy.detailBadge));
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      if (workflowIcon(raw)) {
        var icon = span("detail-icon", workflowIcon(raw));
        icon.setAttribute("aria-hidden", "true");
        title.appendChild(icon);
      }
      title.appendChild(document.createTextNode(workflowName(raw)));
      detailEl.appendChild(title);

      if (workflowDescription(raw)) {
        detailEl.appendChild(span("detail-meta", workflowDescription(raw)));
      }

      var stats = div("detail-stats");
      stats.appendChild(span("", stepsText(workflowSteps(raw).length)));
      appendSep(stats);
      stats.appendChild(span("", runsText(workflowRuns(raw))));
      var age = relativeAge(workflowUpdated(raw));
      if (age) {
        appendSep(stats);
        stats.appendChild(span("", age));
      }
      detailEl.appendChild(stats);

      if (raw.presetKey && editable) {
        detailEl.appendChild(span("detail-flag", copy.presetBadge));
      }

      if (editable) {
        var actions = div("detail-actions");
        actions.appendChild(button("act is-primary", copy.edit, function () { openEditor(raw.id); }));
        actions.appendChild(button("act", copy.duplicate, function () { duplicateWorkflow(raw.id); }));
        var index = workflowIndex(raw.id);
        var up = button("act", copy.moveUp, function () { moveWorkflow(raw.id, -1); });
        up.disabled = index <= 0;
        actions.appendChild(up);
        var down = button("act", copy.moveDown, function () { moveWorkflow(raw.id, 1); });
        down.disabled = index < 0 || index >= state.workflows.length - 1;
        actions.appendChild(down);
        actions.appendChild(button("act is-danger", copy.delete, function () { confirmDeleteWorkflow(raw.id); }));
        detailEl.appendChild(actions);
      }

      var section = document.createElement("section");
      section.className = "section";
      section.appendChild(span("section-title", copy.stepsTitle));
      var steps = workflowSteps(raw);
      if (!steps.length) {
        section.appendChild(span("no-steps", copy.noSteps));
      } else {
        var list = document.createElement("ol");
        list.className = "steps";
        for (var i = 0; i < steps.length; i++) list.appendChild(makeStep(steps[i], i));
        section.appendChild(list);
      }
      detailEl.appendChild(section);
      reportHeight();
    }

    // ── Editor ───────────────────────────────────────────────────────────────
    function makeInput(value, placeholder, maxLength) {
      var input = document.createElement("input");
      input.className = "field-input";
      input.type = "text";
      input.value = value || "";
      input.placeholder = placeholder || "";
      input.maxLength = maxLength || 500;
      input.autocomplete = "off";
      input.spellcheck = false;
      return input;
    }
    function makeTextarea(value, placeholder, maxLength, rows) {
      var area = document.createElement("textarea");
      area.className = "field-textarea";
      area.value = value || "";
      area.placeholder = placeholder || "";
      area.maxLength = maxLength || 4000;
      area.rows = rows || 3;
      area.spellcheck = false;
      return area;
    }
    function field(labelText, control, className) {
      var wrap = document.createElement("label");
      wrap.className = "field" + (className ? " " + className : "");
      wrap.appendChild(span("field-label", labelText));
      wrap.appendChild(control);
      return wrap;
    }
    function enterSaves(input) {
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commitDraft(true);
        }
      });
    }
    function ctrlEnterSaves(area) {
      area.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commitDraft(true);
        }
      });
    }
    function iconButton(glyph, label, onClick, disabled) {
      var el = button("icon-btn", glyph, onClick);
      el.setAttribute("aria-label", label);
      el.title = label;
      el.disabled = disabled === true;
      return el;
    }

    function makeStepCard(step, index) {
      var copy = t();
      var type = stepType(step);
      var card = div("step-card");
      card.dataset.stepIndex = String(index);

      var head = div("step-card-head");
      head.appendChild(span("step-badge", String(index + 1)));
      var titleInput = makeInput(step.title, copy.stepTitlePlaceholder, 50);
      titleInput.className += " step-title-input";
      titleInput.addEventListener("input", function () {
        step.title = titleInput.value;
        markDraftDirty();
      });
      enterSaves(titleInput);
      head.appendChild(titleInput);

      var tools = div("step-tools");
      tools.appendChild(iconButton("↑", copy.moveUp, function () { moveStep(index, -1); }, index === 0));
      tools.appendChild(iconButton("↓", copy.moveDown, function () { moveStep(index, 1); }, index >= state.draft.steps.length - 1));
      tools.appendChild(iconButton("×", copy.removeStep, function () { removeStep(index); }, state.draft.steps.length <= 1));
      head.appendChild(tools);
      card.appendChild(head);

      var typeRow = div("step-type-row");
      typeRow.appendChild(span("field-label", copy.typeLabel));
      var select = document.createElement("select");
      select.className = "field-select step-type-select";
      select.dataset.stepIndex = String(index);
      var options = [
        ["prompt", copy.typePrompt],
        ["condition", copy.typeCondition],
        ["parallel", copy.typeParallel],
        ["note", copy.typeNoteOption],
      ];
      for (var o = 0; o < options.length; o++) {
        var option = document.createElement("option");
        option.value = options[o][0];
        option.textContent = options[o][1];
        select.appendChild(option);
      }
      select.value = type;
      select.addEventListener("change", function () {
        step.nodeType = select.value;
        markDraftDirty();
        state.focusRequest = { selector: '.step-card[data-step-index="' + index + '"] .step-type-select' };
        render();
      });
      typeRow.appendChild(select);
      card.appendChild(typeRow);

      var prompt = makeTextarea(step.prompt, copy.promptPlaceholder, 2000, 3);
      prompt.addEventListener("input", function () {
        step.prompt = prompt.value;
        markDraftDirty();
      });
      ctrlEnterSaves(prompt);
      card.appendChild(field(copy.promptLabel, prompt));

      if (type === "condition") {
        var condition = makeInput(step.condition, copy.conditionPlaceholder, 2000);
        condition.addEventListener("input", function () {
          step.condition = condition.value;
          markDraftDirty();
        });
        enterSaves(condition);
        card.appendChild(field(copy.conditionLabel, condition));

        var branchWrap = div("branches");
        var branchHead = div("branch-head");
        branchHead.appendChild(span("field-label", copy.branchLabelPlaceholder));
        branchHead.appendChild(button("mini-add", copy.addBranch, function () { addBranch(step, index); }));
        branchWrap.appendChild(branchHead);
        var branches = asArray(step.branches);
        for (var b = 0; b < branches.length; b++) {
          branchWrap.appendChild(makeBranchRow(step, branches[b], index, b));
        }
        card.appendChild(branchWrap);
      } else if (type === "parallel") {
        var area = makeTextarea(asArray(step.parallelPrompts).join("\n"), copy.parallelPlaceholder, 40000, 4);
        area.addEventListener("input", function () {
          step.parallelPrompts = area.value.split(/\r?\n/);
          markDraftDirty();
        });
        ctrlEnterSaves(area);
        card.appendChild(field(copy.parallelLabel, area));
      }
      return card;
    }

    function makeBranchRow(step, branch, stepIndex, branchIndex) {
      var copy = t();
      var row = div("branch-row");
      row.dataset.branchIndex = String(branchIndex);
      var label = makeInput(branch.label, copy.branchLabelPlaceholder, 50);
      label.className += " branch-label-input";
      label.addEventListener("input", function () {
        branch.label = label.value;
        markDraftDirty();
      });
      enterSaves(label);
      var prompt = makeTextarea(branch.prompt, copy.branchPromptPlaceholder, 2000, 2);
      prompt.className += " branch-prompt-input";
      prompt.addEventListener("input", function () {
        branch.prompt = prompt.value;
        markDraftDirty();
      });
      ctrlEnterSaves(prompt);
      var remove = iconButton("×", copy.removeBranch, function () { removeBranch(step, stepIndex, branchIndex); }, false);
      row.appendChild(label);
      row.appendChild(prompt);
      row.appendChild(remove);
      return row;
    }

    function paintEditor() {
      var copy = t();
      var draft = state.draft;
      if (!draft) {
        state.view = state.selectedId ? "detail" : "list";
        render();
        return;
      }
      hideAllViews();
      editorEl.hidden = false;
      paintChrome();

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.cancel, function () { cancelEditor(); });
      back.id = "editorBack";
      head.appendChild(back);
      head.appendChild(span("detail-badge", draft.mode === "create" ? copy.createTitle : copy.editTitle));
      editorEl.appendChild(head);

      var h = document.createElement("h2");
      h.className = "detail-title editor-title";
      h.textContent = draft.mode === "create" ? copy.newWorkflow : (asText(draft.name) || copy.editTitle);
      editorEl.appendChild(h);

      var identity = div("identity");
      var iconPreview = div("icon-preview");
      iconPreview.textContent = asText(draft.icon) || DEFAULT_ICON;
      identity.appendChild(iconPreview);
      var nameWrap = div("identity-name");
      var nameInput = makeInput(draft.name, copy.namePlaceholder, 50);
      nameInput.id = "workflowNameInput";
      nameInput.disabled = !!draft.presetKey;
      nameInput.addEventListener("input", function () {
        draft.name = nameInput.value;
        markDraftDirty();
      });
      enterSaves(nameInput);
      nameWrap.appendChild(field(copy.nameLabel, nameInput));
      if (draft.presetKey) nameWrap.appendChild(span("field-note", copy.presetLocked));
      identity.appendChild(nameWrap);
      editorEl.appendChild(identity);

      var descInput = makeInput(draft.description, copy.descPlaceholder, 200);
      descInput.addEventListener("input", function () {
        draft.description = descInput.value;
        markDraftDirty();
      });
      enterSaves(descInput);
      editorEl.appendChild(field(copy.descLabel, descInput));

      var iconBlock = div("icon-block");
      iconBlock.appendChild(span("field-label", copy.iconLabel));
      var grid = div("icon-grid");
      var icons = WORKFLOW_EMOJIS.slice();
      if (asText(draft.icon) && icons.indexOf(asText(draft.icon)) === -1) icons.push(asText(draft.icon));
      for (var i = 0; i < icons.length; i++) {
        (function (emoji) {
          var choice = button("icon-choice", emoji, function () {
            draft.icon = emoji;
            markDraftDirty();
            state.focusRequest = { selector: '.icon-choice[data-active="true"]' };
            render();
          });
          if (asText(draft.icon) === emoji || (!asText(draft.icon) && emoji === DEFAULT_ICON)) {
            choice.classList.add("is-active");
            choice.dataset.active = "true";
          }
          grid.appendChild(choice);
        })(icons[i]);
      }
      iconBlock.appendChild(grid);
      editorEl.appendChild(iconBlock);

      var stepsHead = div("steps-head");
      stepsHead.appendChild(span("field-label", fmt(copy.stepsLabel, { n: draft.steps.length })));
      editorEl.appendChild(stepsHead);

      var stepsWrap = div("editor-steps");
      for (var s = 0; s < draft.steps.length; s++) {
        stepsWrap.appendChild(makeStepCard(draft.steps[s], s));
      }
      editorEl.appendChild(stepsWrap);
      var add = button("add-step", "+ " + copy.addStep, function () { addStep(); });
      add.disabled = draft.steps.length >= MAX_STEPS;
      editorEl.appendChild(add);

      var actions = div("editor-actions");
      // SAO's disc pair, compact so the editor row keeps its height. The
      // commit disc carries no text; its accessible name states the intent.
      var commitLabel = draft.mode === "create" ? copy.create : copy.save;
      var commit = button("sao-circle sao-circle--ok is-compact", "", function () { commitDraft(true); });
      commit.id = "editorCommit";
      commit.setAttribute("aria-label", commitLabel);
      commit.title = commitLabel;
      actions.appendChild(commit);
      var cancel = button("sao-circle sao-circle--cancel is-compact", "", function () { cancelEditor(); });
      cancel.id = "editorCancel";
      cancel.setAttribute("aria-label", copy.cancel);
      cancel.title = copy.cancel;
      actions.appendChild(cancel);
      editorEl.appendChild(actions);
      var status = span("save-status", "");
      status.id = "editorStatus";
      editorEl.appendChild(status);
      paintStatus();
      reportHeight();
    }

    function openEditor(id) {
      if (!editable || !state.loaded) return;
      var raw = id ? findWorkflow(id) : null;
      if (id && !raw) return;
      state.view = "editor";
      state.draft = raw ? {
        mode: "edit",
        base: raw,
        id: raw.id,
        name: asText(raw.name),
        description: asText(raw.description),
        icon: asText(raw.icon) || DEFAULT_ICON,
        presetKey: asText(raw.presetKey),
        steps: workflowSteps(raw).map(cloneStep),
        dirty: false,
        rev: 0,
        error: "",
      } : {
        mode: "create",
        base: null,
        id: genId("wf"),
        name: "",
        description: "",
        icon: DEFAULT_ICON,
        presetKey: "",
        steps: [newStep()],
        dirty: false,
        rev: 0,
        error: "",
      };
      state.save.status = "idle";
      state.save.error = "";
      clearSavedTimer();
      render();
      state.focusRequest = {
        selector: "#workflowNameInput:not([disabled])",
        fallback: "#editor .field-input:not([disabled])",
      };
      applyFocus();
    }

    function moveStep(index, delta) {
      if (!state.draft) return;
      var next = index + delta;
      if (next < 0 || next >= state.draft.steps.length) return;
      var steps = state.draft.steps.slice();
      var moved = steps.splice(index, 1)[0];
      steps.splice(next, 0, moved);
      state.draft.steps = steps;
      markDraftDirty();
      var sameDir = delta < 0 ? "first-child" : "nth-child(2)";
      var otherDir = delta < 0 ? "nth-child(2)" : "first-child";
      state.focusRequest = {
        selector: '.step-card[data-step-index="' + next + '"] .step-tools .icon-btn:' + sameDir + ":not([disabled])",
        fallback: [
          '.step-card[data-step-index="' + next + '"] .step-tools .icon-btn:' + otherDir + ":not([disabled])",
          '.step-card[data-step-index="' + next + '"] .step-title-input',
        ],
      };
      render();
    }
    function addStep() {
      if (!state.draft || state.draft.steps.length >= MAX_STEPS) return;
      state.draft.steps.push(newStep());
      markDraftDirty();
      var index = state.draft.steps.length - 1;
      state.focusRequest = { selector: '.step-card[data-step-index="' + index + '"] .step-title-input' };
      render();
    }
    function removeStep(index) {
      if (!state.draft || state.draft.steps.length <= 1) return;
      state.draft.steps.splice(index, 1);
      markDraftDirty();
      var focusIndex = Math.max(0, Math.min(index, state.draft.steps.length - 1));
      state.focusRequest = {
        selector: '.step-card[data-step-index="' + focusIndex + '"] .step-tools .icon-btn:nth-child(3):not([disabled])',
        fallback: '.step-card[data-step-index="' + focusIndex + '"] .step-title-input',
      };
      render();
    }
    function addBranch(step, stepIndex) {
      step.branches = asArray(step.branches).concat([{ label: "", prompt: "" }]);
      markDraftDirty();
      var branchIndex = step.branches.length - 1;
      state.focusRequest = {
        selector: '.step-card[data-step-index="' + stepIndex + '"] .branch-row[data-branch-index="' + branchIndex + '"] .field-input',
      };
      render();
    }
    function removeBranch(step, stepIndex, branchIndex) {
      var branches = asArray(step.branches).slice();
      branches.splice(branchIndex, 1);
      step.branches = branches;
      markDraftDirty();
      var focusIndex = Math.max(0, Math.min(branchIndex, branches.length - 1));
      state.focusRequest = branches.length
        ? { selector: '.step-card[data-step-index="' + stepIndex + '"] .branch-row[data-branch-index="' + focusIndex + '"] .icon-btn' }
        : { selector: '.step-card[data-step-index="' + stepIndex + '"] .mini-add' };
      render();
    }

    function buildWorkflow() {
      var copy = t();
      var draft = state.draft;
      var name = draft.presetKey && draft.base ? asText(draft.base.name) : asText(draft.name);
      if (!name) return { ok: false, error: copy.invalidName };

      var steps = [];
      for (var s = 0; s < draft.steps.length; s++) {
        var source = draft.steps[s];
        if (!stepHasContent(source)) continue;
        var step = copyOwn(source, {});
        step.title = asText(source.title) || fmt(copy.stepLabel, { n: steps.length + 1 });
        step.prompt = typeof source.prompt === "string" ? source.prompt.trim() : "";
        if (typeof source.condition === "string") step.condition = source.condition.trim();
        if (Array.isArray(source.branches)) {
          step.branches = source.branches.filter(function (branch) {
            return branch && (asText(branch.label) || asText(branch.prompt));
          }).map(function (branch) {
            var out = copyOwn(branch, {});
            out.label = asText(branch.label);
            out.prompt = typeof branch.prompt === "string" ? branch.prompt.trim() : "";
            return out;
          });
        }
        if (Array.isArray(source.parallelPrompts)) {
          step.parallelPrompts = source.parallelPrompts.filter(function (entry) {
            return typeof entry === "string" && entry.trim();
          }).map(function (entry) { return entry.trim(); });
        }
        if (step.nodeType === undefined) delete step.nodeType;
        steps.push(step);
      }
      if (!steps.length) return { ok: false, error: copy.invalidSteps };

      var workflow = Object.assign({}, draft.base || {}, {
        name: name,
        description: asText(draft.description).slice(0, 200),
        icon: asText(draft.icon) || DEFAULT_ICON,
        steps: steps,
        updatedAt: Date.now(),
      });
      if (draft.mode === "create") {
        workflow.id = draft.id;
        workflow.createdAt = Date.now();
        workflow.runCount = 0;
      } else {
        workflow.id = draft.base.id;
      }
      return { ok: true, workflow: workflow };
    }

    function commitDraft(exitAfter) {
      var draft = state.draft;
      if (!draft || !editable) return;
      var built = buildWorkflow();
      if (!built.ok) {
        draft.error = built.error;
        paintStatus();
        return;
      }
      draft.error = "";
      var workflow = built.workflow;
      var workflows;
      if (draft.mode === "create") {
        workflows = [workflow].concat(state.workflows);
      } else {
        workflows = state.workflows.map(function (entry) {
          return entry.id === draft.base.id ? workflow : entry;
        });
      }
      state.workflows = workflows;
      state.selectedId = workflow.id;
      // Keep editing against the object just saved, so a second save in the
      // same visit preserves the fields the first one wrote.
      draft.base = workflow;
      draft.id = workflow.id;
      draft.mode = "edit";
      draft.presetKey = asText(workflow.presetKey);
      draft.dirty = false;
      var rev = draft.rev || 0;
      enqueueSave(workflows, state.trash, exitAfter ? function () {
        exitEditorToDetail(workflow.id);
      } : null, rev);
    }

    function exitEditorToDetail(id) {
      state.draft = null;
      state.selectedId = id;
      state.view = "detail";
      focusListOrDetail();
      render();
    }
    function closeEditorNow() {
      var wasEdit = state.draft && state.draft.mode === "edit";
      var id = state.draft && state.draft.base ? state.draft.base.id : state.selectedId;
      state.draft = null;
      if (wasEdit && findWorkflow(id)) {
        state.selectedId = id;
        state.view = "detail";
        focusListOrDetail();
      } else {
        state.selectedId = null;
        state.view = "list";
        state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      }
      render();
    }
    function focusListOrDetail() {
      state.focusRequest = state.view === "detail" ? { selector: "#backBtn" } : { selector: ".row", fallback: "#newBtn" };
    }
    function cancelEditor() {
      if (!state.draft) { backToList(); return; }
      if (state.draft.dirty) {
        openDialog({
          title: t().discardTitle,
          body: t().discardBody,
          confirm: t().discard,
          cancel: t().keepEditing,
          danger: true,
          onConfirm: closeEditorNow,
        });
      } else {
        closeEditorNow();
      }
    }

    // ── Workflow actions ─────────────────────────────────────────────────────
    function openDetail(id) {
      if (!findWorkflow(id)) return;
      state.selectedId = id;
      state.view = "detail";
      state.notice = null;
      state.focusRequest = { selector: "#backBtn" };
      render();
    }
    function backToList() {
      var keep = state.selectedId;
      state.view = "list";
      state.selectedId = null;
      state.focusRequest = null;
      render();
      var rows = visibleRows();
      var index = -1;
      for (var i = 0; i < rows.length; i++) if (rows[i].id === keep) { index = i; break; }
      var row = index >= 0 ? listEl.querySelector('.row[data-index="' + index + '"]') : null;
      if (row) tryFocus(row);
      else focusPanel();
    }

    function confirmDeleteWorkflow(id) {
      var raw = findWorkflow(id);
      if (!raw) return;
      openDialog({
        title: t().confirmDeleteTitle,
        body: fmt(t().confirmDeleteBody, { name: workflowName(raw) }),
        confirm: t().delete,
        cancel: t().cancel,
        danger: true,
        onConfirm: function () { deleteWorkflow(id); },
      });
    }
    function deleteWorkflow(id) {
      var raw = findWorkflow(id);
      if (!raw) return;
      state.workflows = state.workflows.filter(function (entry) { return entry.id !== id; });
      var nextTrash = [{ workflow: raw, deletedAt: Date.now() }].concat(
        state.trash.filter(function (entry) { return !entry.workflow || entry.workflow.id !== id; }),
      );
      var dropped = nextTrash.length > MAX_TRASH;
      if (dropped) nextTrash = nextTrash.slice(0, MAX_TRASH);
      state.trash = nextTrash;
      if (state.selectedId === id) state.selectedId = null;
      state.view = "list";
      setUndo(id);
      enqueueSave(state.workflows, state.trash, null, 0);
      setNotice(dropped ? t().trashCapped : t().deletedTrash, false);
      state.focusRequest = { selector: ".row", fallback: "#newBtn" };
      render();
    }
    function setUndo(workflowId) {
      clearUndo();
      state.undo = {
        workflowId: workflowId,
        timer: setTimeout(function () {
          state.undo = null;
          paintChrome();
        }, UNDO_MS),
      };
      paintChrome();
    }
    function clearUndo() {
      if (state.undo && state.undo.timer) clearTimeout(state.undo.timer);
      state.undo = null;
    }
    function undoDelete() {
      if (!state.undo) return;
      var id = state.undo.workflowId;
      clearUndo();
      restoreTrash(id);
    }

    function duplicateWorkflow(id) {
      var raw = findWorkflow(id);
      if (!raw) return;
      if (state.workflows.length >= MAX_WORKFLOWS) {
        setNotice(t().limitReached, true);
        return;
      }
      var now = Date.now();
      var suffix = t().copySuffix;
      var baseName = workflowName(raw);
      var copyName = baseName.slice(0, Math.max(1, MAX_NAME - suffix.length)) + suffix;
      var copy = Object.assign({}, raw, {
        id: genId("wf"),
        name: copyName,
        createdAt: now,
        updatedAt: now,
        runCount: 0,
        steps: workflowSteps(raw).map(function (step) {
          var cloned = cloneStep(step);
          cloned.id = genId("step");
          return cloned;
        }),
      });
      state.workflows = [copy].concat(state.workflows);
      state.selectedId = copy.id;
      state.view = "detail";
      enqueueSave(state.workflows, state.trash, null, 0);
      setNotice(t().duplicated, false);
      state.focusRequest = { selector: "#backBtn" };
      render();
    }

    function moveWorkflow(id, delta) {
      var index = workflowIndex(id);
      var next = index + delta;
      if (index < 0 || next < 0 || next >= state.workflows.length) return;
      var workflows = state.workflows.slice();
      var moved = workflows.splice(index, 1)[0];
      workflows.splice(next, 0, moved);
      state.workflows = workflows;
      enqueueSave(state.workflows, state.trash, null, 0);
      setNotice(t().moved, false);
      var same = delta < 0 ? "nth-child(3)" : "nth-child(4)";
      var other = delta < 0 ? "nth-child(4)" : "nth-child(3)";
      state.focusRequest = {
        selector: ".detail-actions .act:" + same + ":not([disabled])",
        fallback: [".detail-actions .act:" + other + ":not([disabled])", "#backBtn"],
      };
      render();
    }

    // ── Trash ────────────────────────────────────────────────────────────────
    function normalizeTrash(value) {
      var entries = [];
      var list = asArray(value);
      for (var i = 0; i < list.length; i++) {
        var entry = list[i];
        if (!entry || typeof entry !== "object") continue;
        var workflow = entry.workflow;
        if (!workflow || typeof workflow !== "object") continue;
        if (typeof workflow.id !== "string" || !workflow.id) continue;
        if (typeof workflow.name !== "string") continue;
        if (!Array.isArray(workflow.steps)) continue;
        if (typeof entry.deletedAt !== "number" || !isFinite(entry.deletedAt)) continue;
        entries.push(entry);
      }
      entries.sort(function (a, b) { return b.deletedAt - a.deletedAt; });
      var now = Date.now();
      var kept = entries.filter(function (entry) {
        return entry.deletedAt + TRASH_RETENTION_MS >= now;
      });
      return { entries: kept, removed: entries.length - kept.length };
    }

    function openTrash() {
      if (!editable) return;
      var normalized = normalizeTrash(state.trash);
      if (normalized.removed > 0) {
        state.trash = normalized.entries;
        enqueueSave(state.workflows, state.trash, null, 0);
      }
      state.view = "trash";
      state.draft = null;
      state.selectedId = null;
      state.focusRequest = { selector: "#trashBack" };
      render();
    }
    function paintTrash() {
      var copy = t();
      hideAllViews();
      trashEl.hidden = false;
      paintChrome();

      var head = div("detail-head");
      var back = button("back-btn", "‹ " + copy.back, function () { backToList(); });
      back.id = "trashBack";
      head.appendChild(back);
      head.appendChild(span("detail-badge", copy.trashTitle));
      trashEl.appendChild(head);

      var intro = div("trash-intro");
      intro.appendChild(span("trash-sub", copy.trashSub));
      trashEl.appendChild(intro);

      if (!state.trash.length) {
        var empty = div("empty-box trash-empty");
        empty.appendChild(span("empty-title", copy.trashEmptyTitle));
        empty.appendChild(span("empty-sub", copy.trashEmptySub));
        trashEl.appendChild(empty);
        reportHeight();
        return;
      }

      var list = div("trash-list");
      for (var i = 0; i < state.trash.length; i++) {
        list.appendChild(makeTrashRow(state.trash[i]));
      }
      trashEl.appendChild(list);
      reportHeight();
    }
    function makeTrashRow(entry) {
      var copy = t();
      var workflow = entry.workflow;
      var row = div("trash-row");
      row.dataset.id = workflow.id;

      var body = div("trash-body");
      var titleLine = div("title-line");
      if (workflowIcon(workflow)) {
        var icon = span("row-icon", workflowIcon(workflow));
        icon.setAttribute("aria-hidden", "true");
        titleLine.appendChild(icon);
      }
      titleLine.appendChild(span("trash-name", workflowName(workflow)));
      body.appendChild(titleLine);
      var meta = div("trash-meta");
      meta.appendChild(span("", fmt(copy.deletedAge, { age: relativeAge(entry.deletedAt) })));
      appendSep(meta);
      var daysLeft = Math.max(0, Math.ceil((entry.deletedAt + TRASH_RETENTION_MS - Date.now()) / (24 * 60 * 60 * 1000)));
      meta.appendChild(span("", fmt(copy.removesIn, { n: daysLeft })));
      body.appendChild(meta);
      row.appendChild(body);

      var actions = div("trash-actions");
      actions.appendChild(button("act", copy.restore, function () { restoreTrash(workflow.id); }));
      actions.appendChild(button("act is-danger", copy.deleteForever, function () {
        confirmPermanentDelete(workflow.id);
      }));
      row.appendChild(actions);
      return row;
    }
    function restoreTrash(workflowId) {
      var index = trashIndex(workflowId);
      if (index < 0) {
        setNotice(t().restoreNotFound, true);
        return;
      }
      if (state.workflows.length >= MAX_WORKFLOWS) {
        setNotice(t().restoreLimit, true);
        return;
      }
      var entry = state.trash[index];
      var restored = entry.workflow;
      if (findWorkflow(restored.id)) {
        restored = Object.assign({}, restored, { id: genId("wf") });
      }
      state.workflows = [restored].concat(state.workflows);
      state.trash = state.trash.filter(function (_, i) { return i !== index; });
      state.selectedId = restored.id;
      enqueueSave(state.workflows, state.trash, null, 0);
      setNotice(t().restored, false);
      if (state.view === "trash") {
        state.focusRequest = { selector: ".trash-row .act", fallback: "#trashBack" };
        render();
      } else {
        state.view = "detail";
        focusListOrDetail();
        render();
      }
    }
    function confirmPermanentDelete(workflowId) {
      var index = trashIndex(workflowId);
      if (index < 0) return;
      var entry = state.trash[index];
      openDialog({
        title: t().confirmDeleteForeverTitle,
        body: fmt(t().confirmDeleteForeverBody, { name: workflowName(entry.workflow) }),
        confirm: t().deleteForever,
        cancel: t().cancel,
        danger: true,
        onConfirm: function () {
          state.trash = state.trash.filter(function (_, i) { return i !== index; });
          enqueueSave(state.workflows, state.trash, null, 0);
          setNotice(t().trashRemoved, false);
          state.focusRequest = { selector: ".trash-row .act", fallback: "#trashBack" };
          render();
        },
      });
    }

    // ── Dialogs ──────────────────────────────────────────────────────────────
    var dialogCloseTimer = null;

    function prefersReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (err) {
        return false;
      }
    }

    function openDialog(options) {
      if (state.dialog) closeDialog(false);
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      dialogLayer.classList.remove("is-closing");
      var opener = sh.activeElement || document.activeElement;
      state.dialog = {
        title: options.title || "",
        body: options.body || "",
        confirm: options.confirm || t().confirm,
        cancel: options.cancel || t().cancel,
        danger: options.danger === true,
        onConfirm: options.onConfirm,
        opener: opener && opener !== sh ? opener : null,
      };
      paintDialog();
    }
    function paintDialog() {
      var dialog = state.dialog;
      dialogLayer.textContent = "";
      if (!dialog) {
        dialogLayer.hidden = true;
        return;
      }
      dialogLayer.hidden = false;
      var box = div("dialog sao-dialog is-confirm");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.dataset.danger = dialog.danger ? "true" : "false";
      var titleBand = div("sao-band sao-band-title");
      var title = document.createElement("h2");
      title.className = "dialog-title sao-title";
      title.id = "dialogTitle";
      title.textContent = dialog.title;
      titleBand.appendChild(title);
      box.setAttribute("aria-labelledby", "dialogTitle");
      box.appendChild(titleBand);
      var bodyBand = div("sao-band sao-band-body");
      var body = document.createElement("p");
      body.className = "dialog-body";
      body.textContent = dialog.body;
      bodyBand.appendChild(body);
      box.appendChild(bodyBand);
      var actions = div("sao-band sao-band-actions dialog-actions");
      var cancel = button("sao-circle sao-circle--cancel", "", function () { closeDialog(true); });
      cancel.id = "dialogCancel";
      cancel.setAttribute("aria-label", dialog.cancel);
      cancel.title = dialog.cancel;
      var confirm = button("sao-circle sao-circle--ok", "", function () {
        confirmDialog();
      });
      confirm.id = "dialogConfirm";
      confirm.setAttribute("aria-label", dialog.confirm);
      confirm.title = dialog.confirm;
      actions.appendChild(cancel);
      actions.appendChild(confirm);
      box.appendChild(actions);
      dialogLayer.appendChild(box);
      tryFocus(confirm);
    }
    function confirmDialog() {
      if (!state.dialog) return;
      var action = state.dialog.onConfirm;
      closeDialog(false);
      if (typeof action === "function") action();
    }
    function closeDialog(restoreFocus) {
      var opener = state.dialog ? state.dialog.opener : null;
      state.dialog = null;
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
      if (restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
        tryFocus(opener);
      } else if (restoreFocus) {
        focusPanel();
      }
    }

    // ── Focus ────────────────────────────────────────────────────────────────
    function applyFocus() {
      var request = state.focusRequest;
      state.focusRequest = null;
      if (!request) return;
      if (typeof request === "string") request = { selector: request };
      function pick(selector) {
        if (!selector) return null;
        var candidates = Array.prototype.slice.call(sh.querySelectorAll(selector));
        for (var i = 0; i < candidates.length; i++) {
          if (!candidates[i].disabled) return candidates[i];
        }
        return null;
      }
      var el = pick(request.selector);
      if (!el && request.fallback) {
        var fallbacks = Array.isArray(request.fallback) ? request.fallback : [request.fallback];
        for (var f = 0; f < fallbacks.length && !el; f++) el = pick(fallbacks[f]);
      }
      if (el) tryFocus(el);
      else focusPanel();
    }
    function focusPanel() {
      tryFocus(panel);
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

    // ── Loading ──────────────────────────────────────────────────────────────
    function adopt(payload) {
      var incoming = payload && Array.isArray(payload.workflows) ? payload.workflows : [];
      var workflows = [];
      var seen = {};
      for (var i = 0; i < incoming.length; i++) {
        var row = incoming[i];
        if (!row || typeof row !== "object") continue;
        if (typeof row.id !== "string" || !row.id || seen[row.id]) continue;
        if (typeof row.name !== "string" || !row.name.trim() || !Array.isArray(row.steps)) continue;
        seen[row.id] = true;
        workflows.push(row);
      }
      var trash = payload && Array.isArray(payload.trashedWorkflows) ? payload.trashedWorkflows : [];
      state.workflows = workflows;
      var normalized = normalizeTrash(trash);
      state.trash = normalized.entries;
      return normalized.removed;
    }
    function reload() {
      if (state.closing) return;
      var token = ++state.loadToken;
      if (!api) {
        state.loading = false;
        state.loadFailed = true;
        state.loaded = false;
        state.workflows = [];
        state.trash = [];
        render();
        return;
      }
      state.loading = true;
      var request;
      if (typeof api.load === "function") {
        request = Promise.resolve(api.load());
      } else if (typeof api.list === "function") {
        request = Promise.resolve(api.list()).then(function (rows) {
          return { ok: true, workflows: Array.isArray(rows) ? rows : [], trashedWorkflows: [] };
        });
      } else {
        request = Promise.resolve({ ok: false, workflows: [], trashedWorkflows: [] });
      }
      request.then(function (payload) {
        if (state.closing || token !== state.loadToken) return;
        // A load that answers after the user started editing must not replace
        // the newer local state.
        if (state.save.inflight || state.save.pending || state.draft) {
          state.loading = false;
          return;
        }
        state.loading = false;
        if (!payload || payload.ok === false) {
          state.loadFailed = true;
          state.loaded = false;
          state.workflows = [];
          state.trash = [];
          render();
          return;
        }
        state.loadFailed = false;
        state.loaded = true;
        var removed = adopt(payload);
        if (removed > 0) enqueueSave(state.workflows, state.trash, null, 0);
        render();
      }).catch(function () {
        if (state.closing || token !== state.loadToken) return;
        state.loading = false;
        state.loadFailed = true;
        state.loaded = false;
        state.workflows = [];
        state.trash = [];
        render();
      });
    }

    // ── Height reporting ─────────────────────────────────────────────────────
    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var scroller = !listEl.hidden ? listEl
          : (!detailEl.hidden ? detailEl
            : (!editorEl.hidden ? editorEl
              : (!trashEl.hidden ? trashEl : null)));
        var hiddenByScroll = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
    }

    function render() {
      if (state.view === "editor" && !state.draft) state.view = state.selectedId ? "detail" : "list";
      if (state.view === "detail" && !findWorkflow(state.selectedId)) {
        state.view = "list";
        state.selectedId = null;
      }
      if (state.view === "trash") paintTrash();
      else if (state.view === "editor") paintEditor();
      else if (state.view === "detail") paintDetail();
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
      applyFocus();
      reportHeight();
    }

    function selectFromSearch(query) {
      state.query = query;
      if (state.view !== "list") {
        state.view = "list";
        state.selectedId = null;
        state.draft = null;
      }
      render();
    }
    function setSort(sort) {
      if (sort !== "updated" && sort !== "runs" && sort !== "order") return;
      if (sort === state.sort) return;
      state.sort = sort;
      render();
      var active = sortControl.querySelector('.seg[data-sort="' + state.sort + '"]');
      if (active) tryFocus(active);
      else focusPanel();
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
    newBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (!editable || !state.loaded) return;
      if (state.workflows.length >= MAX_WORKFLOWS) {
        setNotice(t().limitReached, true);
        return;
      }
      if (state.draft && state.draft.dirty) {
        openDialog({
          title: t().discardTitle,
          body: t().discardBody,
          confirm: t().discard,
          cancel: t().keepEditing,
          danger: true,
          onConfirm: function () { openEditor(null); },
        });
        return;
      }
      openEditor(null);
    });
    trashBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (!editable) return;
      if (state.view === "trash") backToList();
      else openTrash();
    });
    undoBtn.addEventListener("click", function (event) {
      event.preventDefault();
      undoDelete();
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    editorEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    trashEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    dialogLayer.addEventListener("click", function (event) {
      if (event.target === dialogLayer) closeDialog(true);
    });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // A dialog owns Escape and Enter. Escape cancels and returns focus to
      // the opener; Enter submits the in-panel action.
      if (state.dialog) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeDialog(true);
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          var active = sh.activeElement;
          if (active && active.id === "dialogCancel") closeDialog(true);
          else confirmDialog();
          return;
        }
        if (event.key === "Tab") {
          var focusables = Array.prototype.slice.call(
            dialogLayer.querySelectorAll("button:not([disabled])"),
          );
          if (focusables.length) {
            var at = focusables.indexOf(sh.activeElement);
            var next = event.shiftKey
              ? (at <= 0 ? focusables.length - 1 : at - 1)
              : (at < 0 || at >= focusables.length - 1 ? 0 : at + 1);
            event.preventDefault();
            event.stopPropagation();
            tryFocus(focusables[next]);
          }
          return;
        }
        return;
      }

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in a field those are text.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (state.view === "editor") {
          cancelEditor();
          return;
        }
        if (state.view === "detail") {
          backToList();
          return;
        }
        if (state.view === "trash") {
          backToList();
          return;
        }
        if (state.query) {
          searchInput.value = "";
          selectFromSearch("");
          return;
        }
        if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }

      if (isEditable(event.target)) return;

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && state.view === "list") {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }

      if ((event.key === "ArrowUp" || event.key === "ArrowDown") &&
          (state.view === "list" || state.view === "detail")) {
        event.preventDefault();
        event.stopPropagation();
        if (state.view === "list") {
          var rows = Array.prototype.slice.call(listEl.querySelectorAll(".row"));
          if (!rows.length) return;
          var index = rows.indexOf(sh.activeElement);
          index = index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          tryFocus(rows[index]);
        } else {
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
        var active = sh.activeElement;
        if (active && active.classList && active.classList.contains("row")) {
          event.preventDefault();
          event.stopPropagation();
          openDetail(active.dataset.id);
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
      if (state.notice && state.notice.timer) clearTimeout(state.notice.timer);
      clearUndo();
      clearSavedTimer();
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
