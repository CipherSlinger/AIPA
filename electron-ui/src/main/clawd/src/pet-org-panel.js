/**
 * pet-org-panel.js — the organisation surface, fully editable.
 *
 * The org tree (company → department → team) lives in the main process
 * (`org-store.ts`, `org-chart.json`). This module is the pet's window onto that
 * document and, with the React main window being retired, its editor.
 *
 * What can be edited here:
 *   - departments: create at the top level or under a node, rename, change the
 *     legacy directory, move under another node (cycles refused), delete
 *     (cascading exactly like the renderer's `removeDepartment`: the node and
 *     every descendant go; session filings stay; the active id is cleared when
 *     it was inside the deleted branch), and set the active department;
 *   - positions: add, edit title/brief, delete and reorder. Positions are an
 *     array, so order is the array order — no new field is invented;
 *   - teams: a team is a node with `kind: 'team'` under a department, so teams
 *     are created as a child of a department and renamed/deleted like any node.
 *     There is no second, parallel team structure.
 *
 * Saving is whole-document through the same `org:save` / `org:setActive`
 * channels the renderer uses. The panel serialises writes itself:
 *   - one save in flight at a time;
 *   - edits made while a save is in flight coalesce into one follow-up save of
 *     the latest snapshot;
 *   - a response is never adopted into local state, so a stale reply cannot
 *     overwrite newer local edits. The indicator only moves to "saved" when the
 *     revision that finished is still the newest one.
 *
 * A hand-edited file must not break the editor: a dangling parent is re-rooted,
 * a cycle is broken on read, duplicate ids are dropped, an empty tree is a quiet
 * empty state with a real "create" action, and a large tree scrolls inside the
 * 550px plate.
 *
 * The panel keeps its own STRINGS table (en/zh/ko) and never reads i18n.js.
 * Dialogs are in-panel, not native: no window.prompt/confirm. Escape cancels a
 * dialog, Enter commits a form, and focus returns to the control that opened it.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Organisation">
    <header class="head">
      <span class="eyebrow" id="eyebrow">ORG</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="save-state" id="saveState" data-state="idle" aria-live="polite" hidden></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tools" id="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search the organisation" placeholder="Search the organisation" title="Search the organisation" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
    </div>
    <div class="organiser-note" id="organiserNote" role="status" aria-live="polite" hidden></div>
    <div class="body" id="body">
      <div class="chart" id="chart" role="group" aria-label="Organisation chart"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote" aria-live="polite"></span>
      <button class="ghost" id="addBtn" type="button"></button>
    </footer>
    <div class="scrim" id="scrim" hidden>
      <div class="dialog sao-dialog" id="dialog" role="dialog" aria-modal="true"
           aria-labelledby="dialogTitle" tabindex="-1">
        <div class="sao-band sao-band-title dialog-head">
          <span class="dialog-title sao-title" id="dialogTitle"></span>
          <button class="dialog-x" id="dialogX" type="button">×</button>
        </div>
        <form class="dialog-form sao-form" id="dialogForm" novalidate>
          <div class="sao-band sao-band-body" id="dialogBody"></div>
          <div class="sao-band sao-band-actions dialog-actions" id="dialogActions"></div>
        </form>
      </div>
    </div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "ORG",
      scope: "COMPANY",
      searchPlaceholder: "Search the organisation",
      searchLabel: "Search the organisation",
      clearSearch: "Clear search",
      back: "Back",
      kindCompany: "COMPANY",
      kindDepartment: "DEPARTMENT",
      kindTeam: "TEAM",
      kindUnknown: "NODE",
      active: "ACTIVE",
      untitled: "Untitled",
      teamsTitle: "TEAMS",
      departmentsTitle: "DEPARTMENTS",
      positionsTitle: "POSITIONS",
      directoryLabel: "DIRECTORY",
      expertiseTitle: "EXPERTISE",
      noExpertise: "No project kinds yet. Add one so tasks can be filed here.",
      addExpertise: "Add expertise",
      addExpertiseAria: "Add expertise to {name}",
      addExpertiseTitle: "Add expertise",
      expertiseLabel: "Project kind",
      expertiseRequired: "A project kind is required.",
      expertiseDuplicate: "That kind is already listed.",
      removeExpertise: "Remove {name}",
      experienceTitle: "EXPERIENCE",
      noExperience: "No completed work yet.",
      experienceTask: "Open task",
      tasksTitle: "TASKS",
      noTasks: "No tasks filed here.",
      taskCountOne: "{n} task",
      taskCountMany: "{n} tasks",
      charterLabel: "Charter",
      organiserChanged: "The organiser changed the tree: {reason}",
      organiserUndo: "Undo",
      organiserUndoFailed: "The change could not be undone.",
      openTask: "Open {name}",
      noTeams: "No teams under this node.",
      noPositions: "No positions defined.",
      noBrief: "No brief.",
      emptyTitle: "The org is empty",
      emptySub: "Create the first department to get started.",
      createFirst: "Create the first department",
      noMatches: "No matching nodes",
      noMatchesSub: "Try a shorter search.",
      matchCount: "{n} of {m}",
      teamOne: "{n} team",
      teamMany: "{n} teams",
      departmentOne: "{n} department",
      departmentMany: "{n} departments",
      positionOne: "{n} position",
      positionMany: "{n} positions",
      expand: "Expand {name}",
      collapse: "Collapse {name}",
      chartLabel: "Organisation chart",
      moreHidden: "{n} more not shown",
      footHint: "Arrows move · Enter opens · / searches",
      saveSaving: "SAVING",
      saveSaved: "SAVED",
      saveFailed: "SAVE FAILED",
      errorInvalidDocument: "The organisation document was refused.",
      errorNoStorePath: "No store location is available.",
      errorWriteFailed: "The organisation could not be written to disk.",
      errorUnavailable: "Editing is not available in this window.",
      errorUnknown: "The organisation could not be saved.",
      errorWithCode: "The organisation could not be saved ({code}).",
      edit: "Edit",
      editNodeTitle: "Edit node",
      nameLabel: "Name",
      directoryFieldLabel: "Directory (optional)",
      setActive: "Set active",
      move: "Move",
      moveTitle: "Move node",
      parentLabel: "Under",
      topLevel: "Top level",
      invalidParent: "That parent no longer exists.",
      cycleRefused: "A node cannot move under itself or one of its descendants.",
      delete: "Delete",
      deleteTitle: "Delete node",
      addRoot: "+ New",
      createTitle: "New node",
      newDepartmentTitle: "New department",
      newTeamTitle: "New team",
      newCompanyTitle: "New company",
      addChildDepartment: "Add department",
      addChildTeam: "Add team",
      addChildAria: "Add under {name}",
      addPosition: "Add position",
      addPositionAria: "Add a position to {name}",
      positionNewTitle: "New position",
      positionEditTitle: "Edit position",
      kindLabel: "Kind",
      titleLabel: "Title",
      briefLabel: "Brief (one sentence)",
      create: "Create",
      save: "Save",
      cancel: "Cancel",
      confirmDelete: "Delete",
      deleteQuestion: "Delete “{name}” and everything under it?",
      deleteCascadeDepartments: "{d} departments and {t} teams will also be removed.",
      deleteCascadeDepartmentsOnly: "{d} departments will also be removed.",
      deleteCascadeTeams: "{t} teams will also be removed.",
      deleteCascadeNodes: "{n} nodes below will also be removed.",
      deleteKeeps: "Folders stay on disk.",
      nameRequired: "A name is required.",
      titleRequired: "A title is required.",
      positionUp: "Move {name} up",
      positionDown: "Move {name} down",
      editPosition: "Edit {name}",
      deletePosition: "Delete {name}",
      editChild: "Edit {name}",
      deleteChild: "Delete {name}",
    },
    zh: {
      eyebrow: "组织结构",
      scope: "公司",
      searchPlaceholder: "搜索组织结构",
      searchLabel: "搜索组织结构",
      clearSearch: "清除搜索",
      back: "返回",
      kindCompany: "公司",
      kindDepartment: "部门",
      kindTeam: "团队",
      kindUnknown: "节点",
      active: "当前",
      untitled: "未命名",
      teamsTitle: "团队",
      departmentsTitle: "部门",
      positionsTitle: "岗位",
      directoryLabel: "目录",
      expertiseTitle: "专长",
      noExpertise: "还没有项目类型。添加后任务才能归档到这里。",
      addExpertise: "添加专长",
      addExpertiseAria: "给 {name} 添加专长",
      addExpertiseTitle: "添加专长",
      expertiseLabel: "项目类型",
      expertiseRequired: "项目类型不能为空。",
      expertiseDuplicate: "这个类型已经在列表里了。",
      removeExpertise: "移除 {name}",
      experienceTitle: "经验",
      noExperience: "还没有完成的工作。",
      experienceTask: "打开任务",
      tasksTitle: "任务",
      noTasks: "这个部门还没有任务。",
      taskCountOne: "{n} 个任务",
      taskCountMany: "{n} 个任务",
      charterLabel: "职责说明",
      organiserChanged: "组织自动调整：{reason}",
      organiserUndo: "撤销",
      organiserUndoFailed: "无法撤销这次调整。",
      openTask: "打开 {name}",
      noTeams: "这个节点下没有团队。",
      noPositions: "还没有定义岗位。",
      noBrief: "没有简介。",
      emptyTitle: "组织结构还是空的",
      emptySub: "创建第一个部门开始。",
      createFirst: "创建第一个部门",
      noMatches: "没有匹配的节点",
      noMatchesSub: "换个更短的词试试。",
      matchCount: "{n} / {m}",
      teamOne: "{n} 个团队",
      teamMany: "{n} 个团队",
      departmentOne: "{n} 个部门",
      departmentMany: "{n} 个部门",
      positionOne: "{n} 个岗位",
      positionMany: "{n} 个岗位",
      expand: "展开 {name}",
      collapse: "收起 {name}",
      chartLabel: "组织结构图",
      moreHidden: "还有 {n} 个未显示",
      footHint: "方向键移动 · 回车打开 · / 搜索",
      saveSaving: "保存中",
      saveSaved: "已保存",
      saveFailed: "保存失败",
      errorInvalidDocument: "组织结构文档被拒绝。",
      errorNoStorePath: "找不到存储位置。",
      errorWriteFailed: "无法写入磁盘。",
      errorUnavailable: "这个窗口不能编辑。",
      errorUnknown: "组织结构保存失败。",
      errorWithCode: "组织结构保存失败（{code}）。",
      edit: "编辑",
      editNodeTitle: "编辑节点",
      nameLabel: "名称",
      directoryFieldLabel: "目录（可选）",
      setActive: "设为当前",
      move: "移动",
      moveTitle: "移动节点",
      parentLabel: "上级",
      topLevel: "顶层",
      invalidParent: "这个上级已经不存在了。",
      cycleRefused: "节点不能移动到自身或它的下级之下。",
      delete: "删除",
      deleteTitle: "删除节点",
      addRoot: "+ 新建",
      createTitle: "新建节点",
      newDepartmentTitle: "新建部门",
      newTeamTitle: "新建团队",
      newCompanyTitle: "新建公司",
      addChildDepartment: "添加部门",
      addChildTeam: "添加团队",
      addChildAria: "在 {name} 下添加",
      addPosition: "添加岗位",
      addPositionAria: "给 {name} 添加岗位",
      positionNewTitle: "新建岗位",
      positionEditTitle: "编辑岗位",
      kindLabel: "类型",
      titleLabel: "标题",
      briefLabel: "一句话简介",
      create: "创建",
      save: "保存",
      cancel: "取消",
      confirmDelete: "删除",
      deleteQuestion: "删除「{name}」及其下所有节点？",
      deleteCascadeDepartments: "同时移除 {d} 个部门和 {t} 个团队。",
      deleteCascadeDepartmentsOnly: "同时移除 {d} 个部门。",
      deleteCascadeTeams: "同时移除 {t} 个团队。",
      deleteCascadeNodes: "同时移除 {n} 个下级节点。",
      deleteKeeps: "磁盘上的文件夹会保留。",
      nameRequired: "名称不能为空。",
      titleRequired: "标题不能为空。",
      positionUp: "上移 {name}",
      positionDown: "下移 {name}",
      editPosition: "编辑 {name}",
      deletePosition: "删除 {name}",
      editChild: "编辑 {name}",
      deleteChild: "删除 {name}",
    },
    ko: {
      eyebrow: "조직",
      scope: "회사",
      searchPlaceholder: "조직 검색",
      searchLabel: "조직 검색",
      clearSearch: "검색 지우기",
      back: "뒤로",
      kindCompany: "회사",
      kindDepartment: "부서",
      kindTeam: "팀",
      kindUnknown: "노드",
      active: "활성",
      untitled: "이름 없음",
      teamsTitle: "팀",
      departmentsTitle: "부서",
      positionsTitle: "직책",
      directoryLabel: "디렉터리",
      expertiseTitle: "전문 분야",
      noExpertise: "아직 프로젝트 유형이 없습니다. 추가해야 작업이 이 부서로 분류됩니다.",
      addExpertise: "전문 분야 추가",
      addExpertiseAria: "{name}에 전문 분야 추가",
      addExpertiseTitle: "전문 분야 추가",
      expertiseLabel: "프로젝트 유형",
      expertiseRequired: "프로젝트 유형이 필요합니다.",
      expertiseDuplicate: "이미 목록에 있는 유형입니다.",
      removeExpertise: "{name} 제거",
      experienceTitle: "경험",
      noExperience: "아직 완료된 작업이 없습니다.",
      experienceTask: "작업 열기",
      tasksTitle: "작업",
      noTasks: "이 부서에 분류된 작업이 없습니다.",
      taskCountOne: "작업 {n}개",
      taskCountMany: "작업 {n}개",
      charterLabel: "역할 설명",
      organiserChanged: "조직이 자동 조정되었습니다: {reason}",
      organiserUndo: "실행 취소",
      organiserUndoFailed: "변경을 실행 취소하지 못했습니다.",
      openTask: "{name} 열기",
      noTeams: "이 노드 아래에 팀이 없습니다.",
      noPositions: "정의된 직책이 없습니다.",
      noBrief: "설명이 없습니다.",
      emptyTitle: "조직이 비어 있습니다",
      emptySub: "첫 부서를 만들어 시작하세요.",
      createFirst: "첫 부서 만들기",
      noMatches: "일치하는 노드가 없습니다",
      noMatchesSub: "더 짧은 검색어를 시도하세요.",
      matchCount: "{n} / {m}",
      teamOne: "팀 {n}개",
      teamMany: "팀 {n}개",
      departmentOne: "부서 {n}개",
      departmentMany: "부서 {n}개",
      positionOne: "직책 {n}개",
      positionMany: "직책 {n}개",
      expand: "{name} 펼치기",
      collapse: "{name} 접기",
      chartLabel: "조직도",
      moreHidden: "{n}개 더 숨김",
      footHint: "방향키 이동 · Enter 열기 · / 검색",
      saveSaving: "저장 중",
      saveSaved: "저장됨",
      saveFailed: "저장 실패",
      errorInvalidDocument: "조직 문서가 거부되었습니다.",
      errorNoStorePath: "저장 위치를 찾을 수 없습니다.",
      errorWriteFailed: "디스크에 쓸 수 없습니다.",
      errorUnavailable: "이 창에서는 편집할 수 없습니다.",
      errorUnknown: "조직을 저장하지 못했습니다.",
      errorWithCode: "조직을 저장하지 못했습니다 ({code}).",
      edit: "편집",
      editNodeTitle: "노드 편집",
      nameLabel: "이름",
      directoryFieldLabel: "디렉터리 (선택)",
      setActive: "활성으로 설정",
      move: "이동",
      moveTitle: "노드 이동",
      parentLabel: "상위",
      topLevel: "최상위",
      invalidParent: "상위 노드가 더 이상 없습니다.",
      cycleRefused: "노드를 자신이나 하위 노드 아래로 옮길 수 없습니다.",
      delete: "삭제",
      deleteTitle: "노드 삭제",
      addRoot: "+ 새로",
      createTitle: "새 노드",
      newDepartmentTitle: "새 부서",
      newTeamTitle: "새 팀",
      newCompanyTitle: "새 회사",
      addChildDepartment: "부서 추가",
      addChildTeam: "팀 추가",
      addChildAria: "{name} 아래에 추가",
      addPosition: "직책 추가",
      addPositionAria: "{name}에 직책 추가",
      positionNewTitle: "새 직책",
      positionEditTitle: "직책 편집",
      kindLabel: "종류",
      titleLabel: "제목",
      briefLabel: "한 줄 설명",
      create: "만들기",
      save: "저장",
      cancel: "취소",
      confirmDelete: "삭제",
      deleteQuestion: "“{name}” 및 그 아래 모든 노드를 삭제할까요?",
      deleteCascadeDepartments: "부서 {d}개와 팀 {t}개도 함께 삭제됩니다.",
      deleteCascadeDepartmentsOnly: "부서 {d}개도 함께 삭제됩니다.",
      deleteCascadeTeams: "팀 {t}개도 함께 삭제됩니다.",
      deleteCascadeNodes: "하위 노드 {n}개도 함께 삭제됩니다.",
      deleteKeeps: "폴더는 디스크에 남습니다.",
      nameRequired: "이름이 필요합니다.",
      titleRequired: "제목이 필요합니다.",
      positionUp: "{name} 위로 이동",
      positionDown: "{name} 아래로 이동",
      editPosition: "{name} 편집",
      deletePosition: "{name} 삭제",
      editChild: "{name} 편집",
      deleteChild: "{name} 삭제",
    },
  };

  // The kind is a stored role; anything unknown is read as a department, the
  // same default every other renderer path uses.
  function normalizeKind(value) {
    return value === "company" || value === "team" ? value : "department";
  }

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-org-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.orgPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var saveStateEl = sh.getElementById("saveState");
    var filterEl = sh.getElementById("filter");
    var organiserNoteEl = sh.getElementById("organiserNote");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var chartEl = sh.getElementById("chart");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var addBtn = sh.getElementById("addBtn");
    var scrim = sh.getElementById("scrim");
    var dialogEl = sh.getElementById("dialog");
    var dialogTitle = sh.getElementById("dialogTitle");
    var dialogForm = sh.getElementById("dialogForm");
    var dialogBody = sh.getElementById("dialogBody");
    var dialogActions = sh.getElementById("dialogActions");
    var dialogX = sh.getElementById("dialogX");

    var state = {
      rawDocument: { version: 1, departments: [], activeDepartmentId: null, sessionFilings: {} },
      nodes: [],
      byId: Object.create(null),
      roots: [],
      activeId: null,
      tasks: [],
      organiser: null,
      query: "",
      expanded: Object.create(null),
      // Which box is in the Tab order (roving tabindex). The chart is one
      // stop; arrow keys move inside it, and Tab lands on the same box the
      // user last touched.
      rovingId: null,
      overflowing: false,
      selectedId: null,
      booted: false,
      closing: false,
      loading: false,
      heightFrame: null,
      statusText: "",
      statusError: false,
      statusTimer: null,
    };

    // ── Save serialisation ──────────────────────────────────────────────────
    var save = {
      busy: false,
      dirty: false,
      pendingActive: undefined,
      revision: 0,
      status: "idle",
      error: "",
      timer: null,
    };

    var dialog = {
      spec: null,
      returnEl: null,
      errorEl: null,
    };
    var dialogCloseTimer = null;

    function prefersReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (err) {
        return false;
      }
    }

    var observer = null;

    // ── Localisation ────────────────────────────────────────────────────────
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
    function text(value) {
      return typeof value === "string" && value.trim() ? value.trim() : "";
    }
    function cloneJson(value) { return JSON.parse(JSON.stringify(value)); }

    // ── Normalization ────────────────────────────────────────────────────────
    // The store validates the document before it is read back, but this panel
    // still holds every field to the shape it paints: a second reader must not
    // trust a file the store never saw (a hand edit between reads, or a build
    // that ships without the store's validation).
    function prepare(rawNodes) {
      var nodes = [];
      var byId = Object.create(null);
      for (var i = 0; i < rawNodes.length; i++) {
        var raw = rawNodes[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        var id = text(raw.id);
        if (!id || byId[id]) continue;
        var positions = asArray(raw.positions)
          .map(function (position, index) {
            if (!position || typeof position !== "object" || Array.isArray(position)) return null;
            var title = typeof position.title === "string" ? position.title.trim() : "";
            if (!title) return null;
            return {
              id: text(position.id) || "pos-legacy-" + id + "-" + index,
              title: title,
              brief: typeof position.brief === "string" ? position.brief.trim() : "",
              // A template position keeps both languages; the panel paints
              // the one the interface is in. Renaming drops the preset, so a
              // user's own wording is never translated.
              presetTitle: position.presetTitle,
              presetBrief: position.presetBrief,
            };
          })
          .filter(function (position) { return position !== null; });
        var node = {
          id: id,
          name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "",
          // The same bilingual preset the renderer's `deptDisplayName` reads.
          presetName: raw.presetName,
          kind: normalizeKind(raw.kind),
          directory: text(raw.directory),
          charter: text(raw.charter),
          expertise: asArray(raw.expertise)
            .filter(function (label) { return typeof label === "string" && label.trim(); })
            .map(function (label) { return label.trim(); }),
          experience: asArray(raw.experience)
            .filter(function (entry) {
              return entry && typeof entry === "object" && typeof entry.summary === "string" && entry.summary.trim();
            })
            .map(function (entry) {
              return {
                id: text(entry.id),
                taskId: text(entry.taskId),
                taskTitle: text(entry.taskTitle),
                summary: entry.summary.trim(),
                lessons: text(entry.lessons),
                createdAt: typeof entry.createdAt === "number" && isFinite(entry.createdAt) ? entry.createdAt : 0,
              };
            })
            .sort(function (a, b) { return b.createdAt - a.createdAt; }),
          positions: positions,
          parentId: text(raw.parentId) || null,
          children: [],
          order: i,
        };
        nodes.push(node);
        byId[id] = node;
      }

      // A parent that is absent, the node itself, or not in this document is
      // not a parent. This mirrors the store's re-rooting; the renderer repeats
      // it so the panel's own invariants hold even if it is fed directly.
      for (var n = 0; n < nodes.length; n++) {
        var node = nodes[n];
        if (!node.parentId || node.parentId === node.id || !byId[node.parentId]) {
          node.parentId = null;
        }
      }

      // A hand-edited cycle would hide every member forever. Break it: a node
      // whose ancestor walk revisits itself becomes a top-level node instead.
      for (var c = 0; c < nodes.length; c++) {
        if (hasCycle(nodes[c], byId)) nodes[c].parentId = null;
      }

      for (var a = 0; a < nodes.length; a++) nodes[a].children = [];
      for (var b = 0; b < nodes.length; b++) {
        if (nodes[b].parentId) byId[nodes[b].parentId].children.push(nodes[b]);
      }

      var roots = nodes.filter(function (item) { return !item.parentId; });
      // Belt and braces: any node not reachable from the roots is re-rooted,
      // so a malformed document can never silently lose a department.
      var seen = Object.create(null);
      for (var r = 0; r < roots.length; r++) markReachable(roots[r], seen);
      for (var u = 0; u < nodes.length; u++) {
        if (!seen[nodes[u].id]) {
          nodes[u].parentId = null;
          roots.push(nodes[u]);
          markReachable(nodes[u], seen);
        }
      }

      return { nodes: nodes, byId: byId, roots: roots };
    }

    function hasCycle(node, byId) {
      var seen = Object.create(null);
      var cursor = node;
      while (cursor) {
        if (seen[cursor.id]) return true;
        seen[cursor.id] = true;
        cursor = cursor.parentId ? byId[cursor.parentId] : null;
      }
      return false;
    }

    function markReachable(node, seen) {
      if (!node || seen[node.id]) return;
      seen[node.id] = true;
      for (var i = 0; i < node.children.length; i++) markReachable(node.children[i], seen);
    }

    /**
     * Repair a loaded document into the editable working copy. Unknown fields
     * are preserved (handbook, colour, presets, createdAt, …) because a
     * whole-document save must not shed them; only the fields this panel owns
     * are normalised. Dangling parents are dropped and cycles are broken to
     * match what the panel paints, so the first edit persists a clean tree.
     */
    function repairDocument(input) {
      var source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
      var rawNodes = asArray(source.departments);
      var out = [];
      var ids = Object.create(null);
      for (var i = 0; i < rawNodes.length; i++) {
        var raw = rawNodes[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        var id = text(raw.id);
        if (!id || ids[id]) continue;
        ids[id] = true;
        var node = Object.assign({}, raw);
        node.id = id;
        node.kind = normalizeKind(raw.kind);
        if (typeof node.name !== "string") node.name = "";
        node.positions = asArray(raw.positions)
          .map(function (position, index) {
            if (!position || typeof position !== "object" || Array.isArray(position)) return null;
            if (typeof position.title !== "string") return null;
            var pos = Object.assign({}, position);
            pos.id = text(position.id) || "pos-legacy-" + id + "-" + index;
            pos.title = position.title;
            pos.brief = typeof position.brief === "string" ? position.brief : "";
            return pos;
          })
          .filter(function (position) { return position !== null; });
        if (text(node.directory)) node.directory = text(node.directory);
        else delete node.directory;
        out.push(node);
      }

      var present = Object.create(null);
      for (var p = 0; p < out.length; p++) present[out[p].id] = out[p];
      for (var q = 0; q < out.length; q++) {
        var current = out[q];
        if (current.parentId === undefined || current.parentId === null) continue;
        var pid = text(current.parentId);
        if (!pid || pid === current.id || !present[pid]) delete current.parentId;
        else current.parentId = pid;
      }
      // Same cycle rule as prepare(): a node whose ancestor chain revisits
      // itself becomes top-level.
      for (var r = 0; r < out.length; r++) {
        var seen = Object.create(null);
        var cursor = out[r];
        while (cursor) {
          if (seen[cursor.id]) { delete out[r].parentId; break; }
          seen[cursor.id] = true;
          cursor = cursor.parentId ? present[cursor.parentId] : null;
        }
      }

      var filings = source.sessionFilings;
      return {
        version: 1,
        departments: out,
        activeDepartmentId: text(source.activeDepartmentId) || null,
        sessionFilings: filings && typeof filings === "object" && !Array.isArray(filings)
          ? Object.assign({}, filings)
          : {},
      };
    }

    function adopt(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var documentValue = data.document && typeof data.document === "object"
        ? data.document
        : (data.departments ? data : {});
      state.rawDocument = repairDocument(documentValue);
      // Open the top two levels by default: a chart is read by shape, so the
      // company and its departments (the roots and their children) are shown
      // and anything deeper stays collapsed behind its +N marker. That keeps
      // the first paint a chart rather than a single box, without scrolling a
      // deep tree the user never asked for.
      state.expanded = Object.create(null);
      var prepared = prepare(state.rawDocument.departments);
      for (var r = 0; r < prepared.roots.length; r++) {
        if (prepared.roots[r].children.length) state.expanded[prepared.roots[r].id] = true;
      }
      state.selectedId = null;
      rebuildView();
    }

    function rebuildView() {
      var prepared = prepare(state.rawDocument.departments);
      state.nodes = prepared.nodes;
      state.byId = prepared.byId;
      state.roots = prepared.roots;
      state.activeId = text(state.rawDocument.activeDepartmentId) || null;
      if (state.selectedId && !state.byId[state.selectedId]) state.selectedId = null;
    }

    function rawById(documentValue, id) {
      var list = documentValue && asArray(documentValue.departments);
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === id) return list[i];
      }
      return null;
    }

    /** `id` plus every node reachable from it through parentId. */
    function descendantMap(list, id) {
      var doomed = Object.create(null);
      doomed[id] = true;
      var grew = true;
      while (grew) {
        grew = false;
        for (var i = 0; i < list.length; i++) {
          var node = list[i];
          if (!node || doomed[node.id]) continue;
          if (node.parentId && doomed[node.parentId]) {
            doomed[node.id] = true;
            grew = true;
          }
        }
      }
      return doomed;
    }

    /** True when `candidateId` sits at or below `ancestorId`. */
    function isDescendantOf(list, candidateId, ancestorId) {
      var byId = Object.create(null);
      for (var i = 0; i < list.length; i++) byId[list[i].id] = list[i];
      var seen = Object.create(null);
      var cursor = byId[candidateId];
      while (cursor) {
        if (cursor.id === ancestorId) return true;
        if (seen[cursor.id]) return false;
        seen[cursor.id] = true;
        cursor = cursor.parentId ? byId[cursor.parentId] : null;
      }
      return false;
    }

    function newDeptId() {
      return "dept-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    }
    function newPosId() {
      return "pos-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    }

    // ── Mutations ───────────────────────────────────────────────────────────
    /** Apply an edited document, repaint and queue a save. */
    function applyDocument(next) {
      state.rawDocument = next;
      rebuildView();
      render();
      requestSave();
    }

    function createNode(name, kind, parentId) {
      var doc = cloneJson(state.rawDocument);
      var node = {
        id: newDeptId(),
        name: name,
        createdAt: Date.now(),
        kind: normalizeKind(kind),
        positions: [],
      };
      if (parentId) node.parentId = parentId;
      doc.departments.push(node);
      if (parentId) state.expanded[parentId] = true;
      state.selectedId = null;
      applyDocument(doc);
      return node.id;
    }

    function renameNode(id, name) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      node.name = name;
      // The user's wording wins for good: once they rename a template node,
      // a later language switch must not overwrite it.
      delete node.presetName;
      applyDocument(doc);
      return true;
    }

    function updateDirectory(id, directory) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      if (directory) node.directory = directory;
      else delete node.directory;
      applyDocument(doc);
      return true;
    }

    function writeExpertise(id, labels) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      var clean = [];
      var seen = Object.create(null);
      for (var i = 0; i < labels.length; i++) {
        var label = text(labels[i]);
        if (!label) continue;
        var key = label.toLowerCase();
        if (seen[key]) continue;
        seen[key] = true;
        clean.push(label.slice(0, 40));
        if (clean.length >= 12) break;
      }
      if (clean.length) node.expertise = clean;
      else delete node.expertise;
      applyDocument(doc);
      return true;
    }

    function addExpertise(id, label) {
      var node = rawById(state.rawDocument, id);
      if (!node) return false;
      var labels = asArray(node.expertise).filter(function (item) { return typeof item === "string"; });
      return writeExpertise(id, labels.concat([label]));
    }

    function removeExpertise(id, label) {
      var node = rawById(state.rawDocument, id);
      if (!node) return false;
      var key = String(label || "").toLowerCase();
      var labels = asArray(node.expertise).filter(function (item) {
        return typeof item === "string" && item.toLowerCase() !== key;
      });
      return writeExpertise(id, labels);
    }

    function updateCharter(id, charter) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      if (charter) node.charter = charter.slice(0, 600);
      else delete node.charter;
      applyDocument(doc);
      return true;
    }

    /** Tasks filed under one node, newest first. */
    function tasksOf(nodeId) {
      return state.tasks
        .filter(function (task) { return task.departmentId === nodeId; })
        .sort(function (a, b) {
          return (typeof b.updatedAt === "number" ? b.updatedAt : 0)
            - (typeof a.updatedAt === "number" ? a.updatedAt : 0);
        });
    }

    function moveNode(id, parentId) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      if (parentId) node.parentId = parentId;
      else delete node.parentId;
      if (parentId) state.expanded[parentId] = true;
      applyDocument(doc);
      return true;
    }

    function deleteNode(id) {
      var doc = cloneJson(state.rawDocument);
      var doomed = descendantMap(doc.departments, id);
      doc.departments = doc.departments.filter(function (node) { return !doomed[node.id]; });
      // Filings are deliberately kept (they resolve to a node that no longer
      // exists); the active id is cleared when it was inside the branch.
      if (doc.activeDepartmentId && doomed[doc.activeDepartmentId]) {
        doc.activeDepartmentId = null;
      }
      applyDocument(doc);
    }

    function addPosition(deptId, title, brief) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, deptId);
      if (!node) return null;
      if (!Array.isArray(node.positions)) node.positions = [];
      var position = { id: newPosId(), title: title, brief: brief };
      node.positions.push(position);
      applyDocument(doc);
      return position.id;
    }

    function updatePosition(deptId, positionId, title, brief) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, deptId);
      if (!node || !Array.isArray(node.positions)) return false;
      for (var i = 0; i < node.positions.length; i++) {
        var position = node.positions[i];
        if (!position || position.id !== positionId) continue;
        if (position.title !== title) delete position.presetTitle;
        if (position.brief !== brief) delete position.presetBrief;
        position.title = title;
        position.brief = brief;
        applyDocument(doc);
        return true;
      }
      return false;
    }

    function removePosition(deptId, positionId) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, deptId);
      if (!node || !Array.isArray(node.positions)) return false;
      var next = node.positions.filter(function (position) {
        return !position || position.id !== positionId;
      });
      if (next.length === node.positions.length) return false;
      node.positions = next;
      applyDocument(doc);
      return true;
    }

    function movePosition(deptId, positionId, delta) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, deptId);
      if (!node || !Array.isArray(node.positions)) return false;
      var index = -1;
      for (var i = 0; i < node.positions.length; i++) {
        if (node.positions[i] && node.positions[i].id === positionId) { index = i; break; }
      }
      var target = index + delta;
      if (index < 0 || target < 0 || target >= node.positions.length) return false;
      var held = node.positions[index];
      node.positions[index] = node.positions[target];
      node.positions[target] = held;
      applyDocument(doc);
      return true;
    }

    function setActiveNode(id) {
      if (!id || state.activeId === id) return;
      state.rawDocument.activeDepartmentId = id;
      state.activeId = id;
      render();
      queueActive(id);
    }

    // ── Saving ──────────────────────────────────────────────────────────────
    // One in-flight write at a time. A document save and a narrow set-active
    // write share the same pump, so the store's read-modify-write for the
    // active id can never overtake a whole-document save that predates it.
    function errorText(code) {
      var copy = t();
      if (code === "invalid_document") return copy.errorInvalidDocument;
      if (code === "no_store_path") return copy.errorNoStorePath;
      if (code === "write_failed") return copy.errorWriteFailed;
      if (code === "unavailable") return copy.errorUnavailable;
      if (typeof code === "string" && code) return fmt(copy.errorWithCode, { code: code });
      return copy.errorUnknown;
    }

    function paintSaveState() {
      var copy = t();
      var label = "";
      if (save.status === "saving") label = copy.saveSaving;
      else if (save.status === "saved") label = copy.saveSaved;
      else if (save.status === "failed") label = copy.saveFailed;
      saveStateEl.textContent = label;
      saveStateEl.hidden = !label;
      saveStateEl.setAttribute("data-state", save.status);
      saveStateEl.title = save.status === "failed" ? errorText(save.error) : label;
    }

    function setSaveStatus(status) {
      if (save.status === status && !save.error) {
        paintSaveState();
        return;
      }
      save.status = status;
      if (status !== "failed") save.error = "";
      paintSaveState();
      if (status === "saved") {
        if (save.timer) clearTimeout(save.timer);
        save.timer = setTimeout(function () {
          save.timer = null;
          if (save.status === "saved") setSaveStatus("idle");
        }, 2600);
      }
    }

    function markFailed(error) {
      save.status = "failed";
      save.error = typeof error === "string" && error ? error : "unknown";
      paintSaveState();
      showStatus(errorText(save.error), true);
    }

    function requestSave() {
      save.revision += 1;
      save.dirty = true;
      setSaveStatus("saving");
      pump();
    }

    function queueActive(id) {
      save.pendingActive = id;
      setSaveStatus("saving");
      pump();
    }

    function pump() {
      if (state.closing || save.busy) return;

      if (save.pendingActive !== undefined) {
        var target = save.pendingActive;
        save.pendingActive = undefined;
        if (!api || typeof api.setActive !== "function") { markFailed("unavailable"); return; }
        save.busy = true;
        Promise.resolve(api.setActive(target)).then(function (result) {
          save.busy = false;
          if (!result || result.ok !== true) markFailed(result && result.error);
          else if (!save.dirty && save.status === "saving") setSaveStatus("saved");
          pump();
        }).catch(function (err) {
          save.busy = false;
          markFailed(err && err.message ? err.message : "unknown");
          pump();
        });
        return;
      }

      if (!save.dirty) return;
      save.dirty = false;
      var revision = save.revision;
      var snapshot = cloneJson(state.rawDocument);
      if (!api || typeof api.save !== "function") { markFailed("unavailable"); return; }
      save.busy = true;
      setSaveStatus("saving");
      Promise.resolve(api.save(snapshot)).then(function (result) {
        save.busy = false;
        if (result && result.ok === true) {
          // Never adopt result.document: local state is the newest copy. Only
          // call this revision saved when nothing newer is pending.
          if (!save.dirty && save.pendingActive === undefined && revision === save.revision) {
            setSaveStatus("saved");
          } else {
            setSaveStatus("saving");
          }
        } else {
          markFailed(result && result.error);
        }
        pump();
      }).catch(function (err) {
        save.busy = false;
        markFailed(err && err.message ? err.message : "unknown");
        pump();
      });
    }

    // ── Copy ────────────────────────────────────────────────────────────────
    function kindLabel(kind) {
      var copy = t();
      if (kind === "company") return copy.kindCompany;
      if (kind === "team") return copy.kindTeam;
      if (kind === "department") return copy.kindDepartment;
      return copy.kindUnknown;
    }
    /**
     * A template node stores its name in both languages (`presetName`), like
     * the renderer's `deptDisplayName`. The panel used to paint the stored
     * `name` only, so a tree created in English stayed English even after the
     * interface switched to Chinese. A node the user renamed has no preset
     * and keeps exactly the wording they typed.
     */
    function localizedPair(pair, fallback) {
      if (!pair || typeof pair !== "object" || Array.isArray(pair)) return fallback;
      var chosen = lang() === "zh" ? pair.zh : pair.en;
      return typeof chosen === "string" && chosen ? chosen : fallback;
    }
    function nodeName(node) {
      if (!node) return t().untitled;
      return localizedPair(node.presetName, node.name) || t().untitled;
    }
    function positionDisplayTitle(position) {
      return localizedPair(position.presetTitle, position.title) || t().untitled;
    }
    function positionDisplayBrief(position) {
      return localizedPair(position.presetBrief, position.brief);
    }
    function teamsText(count) {
      return count === 1 ? fmt(t().teamOne, { n: count }) : fmt(t().teamMany, { n: count });
    }
    // A company's direct children are departments, a department's are teams.
    // The count names the child kind so the tree never calls a department a
    // team just because it sits under a company.
    function childrenText(node) {
      var count = node.children.length;
      var department = node.kind === "company";
      if (department) {
        return count === 1
          ? fmt(t().departmentOne, { n: count })
          : fmt(t().departmentMany, { n: count });
      }
      return teamsText(count);
    }
    function childrenTitle(node) {
      return node.kind === "company" ? t().departmentsTitle : t().teamsTitle;
    }
    function positionsText(count) {
      return count === 1
        ? fmt(t().positionOne, { n: count })
        : fmt(t().positionMany, { n: count });
    }
    function childKind(node) {
      return node && node.kind === "company" ? "department" : "team";
    }

    // ── Status ──────────────────────────────────────────────────────────────
    function clearStatus() {
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
      }
      state.statusText = "";
      state.statusError = false;
    }
    function showStatus(message, isError) {
      state.statusText = message;
      state.statusError = isError === true;
      if (state.statusTimer) clearTimeout(state.statusTimer);
      state.statusTimer = setTimeout(function () {
        state.statusTimer = null;
        state.statusText = "";
        state.statusError = false;
        footNoteEl.textContent = t().footHint;
        footNoteEl.classList.remove("is-error");
        reportHeight();
      }, 6000);
      footNoteEl.textContent = message;
      footNoteEl.classList.toggle("is-error", state.statusError);
      reportHeight();
    }

    // ── Chrome ──────────────────────────────────────────────────────────────
    function paintChrome() {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      var total = state.nodes.length;
      var visible = matchCount();
      countEl.textContent = state.query && total
        ? fmt(copy.matchCount, { n: visible, m: total })
        : String(total);
      countEl.setAttribute("data-zero", total === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      addBtn.textContent = copy.addRoot;
      addBtn.setAttribute("aria-label", copy.createTitle);
      addBtn.title = copy.createTitle;
      dialogX.setAttribute("aria-label", copy.cancel);
      dialogX.title = copy.cancel;
      footNoteEl.textContent = state.statusText || copy.footHint;
      footNoteEl.classList.toggle("is-error", state.statusError);
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      paintOrganiser();
      paintSaveState();
    }

    function paintOrganiser() {
      var copy = t();
      var change = state.organiser && state.organiser.lastChange;
      organiserNoteEl.textContent = "";
      organiserNoteEl.hidden = !change;
      if (!change) return;
      var message = document.createElement("span");
      message.className = "organiser-text";
      message.textContent = fmt(copy.organiserChanged, {
        reason: typeof change.rationale === "string" ? change.rationale : "",
      });
      organiserNoteEl.appendChild(message);
      var undo = document.createElement("button");
      undo.type = "button";
      undo.className = "organiser-undo";
      undo.textContent = copy.organiserUndo;
      undo.addEventListener("click", function (event) {
        event.preventDefault();
        if (!api || typeof api.organiserUndo !== "function") return;
        undo.disabled = true;
        Promise.resolve(api.organiserUndo()).then(function (result) {
          if (result && result.ok === false) {
            showStatus(copy.organiserUndoFailed, true);
            undo.disabled = false;
            return;
          }
          state.organiser = null;
          reload();
        }).catch(function () {
          showStatus(copy.organiserUndoFailed, true);
          undo.disabled = false;
        });
      });
      organiserNoteEl.appendChild(undo);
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
      if (kind !== "search") {
        var action = document.createElement("button");
        action.type = "button";
        action.className = "empty-action";
        action.id = "emptyCreate";
        action.textContent = copy.createFirst;
        action.addEventListener("click", function (event) {
          event.preventDefault();
          openCreateDialog(null);
        });
        wrap.appendChild(action);
      }
      return wrap;
    }

    // ── Filtering ───────────────────────────────────────────────────────────
    // Search filters the chart by name and keeps the matched nodes' ancestors
    // visible (dimmed) so the chart keeps its shape. A kept ancestor's own
    // non-matching children are not shown — they collapse to a "+N" marker on
    // the ancestor, so a large tree does not lose its skeleton to one hit.
    function matchesQuery(node, query) {
      return nodeName(node).toLowerCase().indexOf(query) !== -1;
    }

    function matchCount() {
      if (!state.query) return state.nodes.length;
      var query = state.query.toLowerCase();
      var count = 0;
      for (var i = 0; i < state.nodes.length; i++) {
        if (matchesQuery(state.nodes[i], query)) count += 1;
      }
      return count;
    }

    // ── Chart ───────────────────────────────────────────────────────────────
    // A classic org chart: a row of boxes per level, an elbow connector from
    // each parent down to its children's shared horizontal bus. The tree is
    // laid out as nested flex columns; a subtree is a node box stacked over
    // its children's row, and the parent's box is centred over that row by
    // the column's own width. That gives a real chart without absolute pixel
    // positions, so it reflows with the boxes and scrolls with them.
    //
    // Connectors are the column/box pseudo-elements: a vertical stem hangs
    // under a parent box, a horizontal bus spans a children's row between its
    // first and last child's centre, and a short stem drops into each child.
    // All are 1px borders, so the elbows stay crisp at any scroll position.
    //
    // The search view reuses the same layout on the "kept" subtree: matched
    // nodes and their ancestors, with a +N marker on a kept node whose other
    // children were dropped.

    // The layout a chart is painted from: { node, children, expanded, kept }.
    // A node with `hasChildren` and not `expanded` renders a "+N" affordance.
    function chartLayout() {
      var query = state.query.toLowerCase();
      var keep = Object.create(null);
      var hasQuery = !!query;
      if (hasQuery) {
        for (var m = 0; m < state.nodes.length; m++) {
          var hit = state.nodes[m];
          if (!matchesQuery(hit, query)) continue;
          keep[hit.id] = true;
          var parent = hit.parentId;
          while (parent && state.byId[parent] && !keep[parent]) {
            keep[parent] = true;
            parent = state.byId[parent].parentId;
          }
        }
      }

      function build(node) {
        var keptHere = !hasQuery || !!keep[node.id];
        if (!keptHere) return null;
        var keptChildren = [];
        var hiddenChildren = 0;
        for (var i = 0; i < node.children.length; i++) {
          var child = build(node.children[i]);
          if (child) keptChildren.push(child);
          else hiddenChildren += 1;
        }
        var hasChildren = node.children.length > 0;
        // Under a query the kept children are shown even if the branch was
        // collapsed (the path to a hit is the point); otherwise expansion is
        // the user's own state.
        var expanded = hasChildren && (hasQuery ? keptChildren.length > 0 : !!state.expanded[node.id]);
        var dimmed = hasQuery && !matchesQuery(node, query);
        return {
          node: node,
          children: expanded ? keptChildren : [],
          expanded: expanded,
          hasChildren: hasChildren,
          // How many children this box hides: the dropped siblings under a
          // query, or (when the user collapsed it) every child.
          hiddenCount: hasQuery
            ? hiddenChildren + (keptChildren.length && !expanded ? keptChildren.length : 0)
            : (expanded ? 0 : node.children.length),
          dimmed: dimmed,
        };
      }

      var roots = [];
      for (var r = 0; r < state.roots.length; r++) {
        var entry = build(state.roots[r]);
        if (entry) roots.push(entry);
      }
      return roots;
    }

    function makeBox(entry, isFirst) {
      var node = entry.node;
      var copy = t();
      // A div wrapper holds the column (box + stem + children row); the box
      // itself is the button, so the accessible name is the node and the
      // connector pseudo-elements hang off the wrapper, never the button.
      var wrap = document.createElement("div");
      var wrapClass = "chart-node";
      if (node.id === state.selectedId) wrapClass += " is-selected";
      wrap.className = wrapClass;
      wrap.dataset.id = node.id;
      wrap.dataset.kind = node.kind;
      if (entry.children.length) wrap.classList.add("has-children", "is-open");
      else if (entry.hasChildren) wrap.classList.add("has-children", "is-closed");
      if (entry.dimmed) wrap.classList.add("is-dimmed");

      var box = document.createElement("button");
      box.type = "button";
      box.className = "box";
      box.dataset.id = node.id;
      box.dataset.kind = node.kind;
      // Roving tabindex: exactly one box is the chart's Tab stop. Until the
      // user touches a box that is the first painted one (the root).
      var isRoving = state.rovingId ? node.id === state.rovingId : isFirst;
      box.tabIndex = isRoving ? 0 : -1;
      var nameText = nodeName(node);
      var aria = kindLabel(node.kind) + ": " + nameText;
      if (node.id === state.activeId) aria += ", " + copy.active;
      box.setAttribute("aria-label", aria);
      box.title = nameText;
      // The active department keeps the amber accent; a selected box is
      // marked by the outline, not by overloading the accent.
      if (node.id === state.activeId) {
        box.classList.add("is-current");
        box.setAttribute("aria-current", "true");
      }
      if (entry.hasChildren) box.setAttribute("aria-expanded", entry.expanded ? "true" : "false");

      var head = document.createElement("span");
      head.className = "box-head";
      var dot = document.createElement("span");
      dot.className = "kind-dot";
      dot.dataset.kind = node.kind;
      dot.setAttribute("aria-hidden", "true");
      head.appendChild(dot);
      var kind = document.createElement("span");
      kind.className = "box-kind";
      kind.textContent = kindLabel(node.kind);
      head.appendChild(kind);
      if (node.id === state.activeId) {
        var active = document.createElement("span");
        active.className = "box-active";
        active.textContent = copy.active;
        head.appendChild(active);
      }
      // A query can keep this branch open but drop the children that did not
      // match. Say how many are hidden in the head, so the chart does not
      // silently lose rows and the meta line is not pushed into an ellipsis.
      if (entry.hiddenCount > 0) {
        var gap = document.createElement("span");
        gap.className = "box-gap";
        gap.textContent = "+" + entry.hiddenCount;
        gap.title = fmt(copy.moreHidden, { n: entry.hiddenCount });
        gap.setAttribute("aria-hidden", "true");
        head.appendChild(gap);
      }
      box.appendChild(head);

      var name = document.createElement("span");
      name.className = "box-name";
      name.textContent = nameText;
      box.appendChild(name);

      var facts = [];
      if (node.children.length) facts.push(childrenText(node));
      if (node.positions.length) facts.push(positionsText(node.positions.length));
      if (!facts.length) facts.push(kindLabel(node.kind).toLowerCase());
      var meta = document.createElement("span");
      meta.className = "box-meta";
      meta.textContent = facts.join(" · ");
      box.appendChild(meta);

      box.addEventListener("click", function (event) {
        event.preventDefault();
        // A mouse click focuses the button and the browser scrolls it into
        // view, which would pan the chart sideways on every selection. The
        // chart is already looking at the box that was clicked; keep its
        // scroll position by re-applying it after the render.
        var scrollLeft = chartEl.scrollLeft;
        var scrollTop = chartEl.scrollTop;
        selectNode(node.id);
        chartEl.scrollLeft = scrollLeft;
        chartEl.scrollTop = scrollTop;
      });
      // Keyboard is owned by the chart's keydown handler (spatial arrows), but
      // Enter/Space also land here when the box itself is the event target.
      box.addEventListener("focus", function () {
        if (state.rovingId === node.id) return;
        state.rovingId = node.id;
        // Keep exactly one box in the Tab order. Re-painting is not needed;
        // just drop the old tabIndex.
        var previous = chartEl.querySelectorAll('.box[tabindex="0"]');
        for (var i = 0; i < previous.length; i++) {
          if (previous[i] !== box) previous[i].tabIndex = -1;
        }
        box.tabIndex = 0;
      });
      box.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          selectNode(node.id);
        }
      });
      wrap.appendChild(box);

      // A collapsed branch still paints a stem and a small "+" disc below the
      // box so the tree reads as truncated, not leafed. The disc is a second
      // control with its own accessible name (expand).
      if (!entry.expanded && entry.hasChildren) {
        var expand = document.createElement("button");
        expand.type = "button";
        expand.className = "expand-pill";
        expand.tabIndex = -1;
        var expandLabel = fmt(copy.expand, { name: nameText });
        expand.setAttribute("aria-label", expandLabel);
        expand.title = expandLabel;
        // The marker carries the hidden count (dropped siblings under a
        // query, or every child when the user collapsed it).
        expand.textContent = "+" + (entry.hiddenCount || node.children.length);
        expand.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          // The row of boxes above the pill is about to grow by a level, so
          // the box the user clicked must not be scrolled away when the chart
          // reflows. Put the chart back where the box was, not where the
          // browser's click did.
          var boxRect = box.getBoundingClientRect();
          setExpanded(node.id, true);
          var nextBox = boxById(node.id);
          if (nextBox) {
            var evt = nextBox.getBoundingClientRect();
            chartEl.scrollTop += evt.top - boxRect.top;
            chartEl.scrollLeft += evt.left - boxRect.left;
          }
        });
        wrap.appendChild(expand);
      }

      return { wrap: wrap, entry: entry };
    }

    function makeColumn(entry, isFirst) {
      var made = makeBox(entry, isFirst);
      var column = document.createElement("div");
      column.className = "chart-column";
      column.appendChild(made.wrap);
      if (entry.expanded && entry.children.length) {
        var row = document.createElement("div");
        row.className = "chart-row";
        for (var i = 0; i < entry.children.length; i++) {
          row.appendChild(makeColumn(entry.children[i], false));
        }
        column.appendChild(row);
      }
      return column;
    }

    // Paint only the chart nodes (no empty/chrome handling). The full paint
    // and the detail's under-chart repaint both go through here so the two
    // never drift.
    function paintChartOnly() {
      chartEl.textContent = "";
      chartEl.setAttribute("aria-label", t().chartLabel);
      if (!state.nodes.length) return;
      var layout = chartLayout();
      if (!layout.length) return;
      var roots = document.createElement("div");
      roots.className = "chart-roots";
      for (var i = 0; i < layout.length; i++) roots.appendChild(makeColumn(layout[i], i === 0));
      chartEl.appendChild(roots);
      // If the roving box was dropped (filtered out, deleted, collapsed away),
      // the chart would have no Tab stop at all. Hand it back to the first box.
      if (!chartEl.querySelector('.box[tabindex="0"]')) {
        state.rovingId = null;
        var first = chartEl.querySelector(".box");
        if (first) first.tabIndex = 0;
      }
      settleChartScroll();
    }

    // A tree wider than the plate centres its root over the whole width, so
    // the company box sits in the middle of a clipped row. When overflow
    // begins (first paint, expansion, or resize) return the chart to its left
    // edge: the reading order starts at the top-left, the active department is
    // usually the first column, and horizontal panning reveals the outer
    // departments. The offset is set only on the transition into overflow,
    // never after, so a pan the user chose is kept.
    function settleChartScroll() {
      var overflow = chartEl.scrollWidth > chartEl.clientWidth + 1;
      if (overflow === (state.overflowing === true)) return;
      state.overflowing = overflow;
      if (!overflow) return;
      var frame = requestAnimationFrame(function () {
        try { chartEl.scrollLeft = 0; } catch (err) { /* gone */ }
      });
      frame && typeof frame.unref === "function" && frame.unref();
    }

    function paintChart() {
      paintChrome();
      chartEl.hidden = false;
      detailEl.hidden = true;
      detailEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      chartEl.textContent = "";

      if (!state.nodes.length) {
        chartEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty("empty"));
        reportHeight();
        return;
      }

      var layout = chartLayout();
      if (!layout.length) {
        chartEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty("search"));
        reportHeight();
        return;
      }

      paintChartOnly();
      reportHeight();
      settleChartScroll();
    }

    // ── Detail ──────────────────────────────────────────────────────────────
    function actionButton(id, label, variant) {
      var button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.className = "act" + (variant ? " " + variant : "");
      button.textContent = label;
      return button;
    }

    function miniButton(id, glyph, label, disabled) {
      var button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.className = "mini";
      button.textContent = glyph;
      button.setAttribute("aria-label", label);
      button.title = label;
      button.disabled = disabled === true;
      return button;
    }

    function sectionHead(title, count, addId, addLabel, addAria) {
      var head = document.createElement("div");
      head.className = "section-head";
      var heading = document.createElement("h3");
      heading.className = "section-title";
      heading.textContent = title;
      var badge = document.createElement("span");
      badge.className = "section-count";
      badge.textContent = String(count);
      heading.appendChild(badge);
      head.appendChild(heading);
      if (addId) {
        var add = miniButton(addId, "+", addAria || addLabel);
        add.classList.add("section-add");
        head.appendChild(add);
      }
      return head;
    }

    function paintDetail(node) {
      paintChrome();
      // The chart stays above; the detail is the section below it, so the
      // selection and the tree shape are never lost at 550px. The detail has
      // its own scroll region (the chart above is the spatial map; the detail
      // is the long document under it).
      chartEl.hidden = false;
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      paintChartOnly();
      detailEl.hidden = false;
      detailEl.textContent = "";

      var copy = t();
      var head = document.createElement("div");
      head.className = "detail-head";
      var back = document.createElement("button");
      back.type = "button";
      back.className = "back-btn";
      back.id = "backBtn";
      back.textContent = "‹ " + copy.back;
      back.addEventListener("click", function (event) {
        event.preventDefault();
        goBack();
      });
      head.appendChild(back);
      var badge = document.createElement("span");
      badge.className = "detail-badge";
      badge.dataset.kind = node.kind;
      badge.textContent = kindLabel(node.kind);
      head.appendChild(badge);
      if (node.id === state.activeId) {
        var active = document.createElement("span");
        active.className = "detail-active";
        active.textContent = copy.active;
        head.appendChild(active);
      }
      detailEl.appendChild(head);

      var title = document.createElement("h2");
      title.className = "detail-title";
      title.textContent = nodeName(node);
      detailEl.appendChild(title);

      var stats = document.createElement("div");
      stats.className = "detail-stats";
      stats.textContent = [childrenText(node), positionsText(node.positions.length)].join(" · ");
      detailEl.appendChild(stats);

      // Real actions. The old "Edit in AIPA" hand-off is gone: every field
      // this panel shows is editable here.
      var actions = document.createElement("div");
      actions.className = "action-row";

      var edit = actionButton("node-edit", copy.edit);
      edit.addEventListener("click", function () { openEditNodeDialog(node.id); });
      actions.appendChild(edit);

      var activeBtn = actionButton("node-active", copy.setActive, "primary");
      activeBtn.disabled = node.id === state.activeId;
      if (activeBtn.disabled) activeBtn.setAttribute("aria-disabled", "true");
      activeBtn.addEventListener("click", function () {
        setActiveNode(node.id);
        focusById("node-edit");
      });
      actions.appendChild(activeBtn);

      var move = actionButton("node-move", copy.move);
      move.addEventListener("click", function () { openMoveDialog(node.id); });
      actions.appendChild(move);

      var canAddChild = node.kind !== "team";
      if (canAddChild) {
        var addChild = actionButton(
          "node-add-child",
          node.kind === "company" ? copy.addChildDepartment : copy.addChildTeam,
        );
        addChild.addEventListener("click", function () { openCreateDialog(node.id); });
        actions.appendChild(addChild);
      }

      var del = actionButton("node-delete", copy.delete, "danger");
      del.addEventListener("click", function () { openDeleteNodeDialog(node.id); });
      actions.appendChild(del);

      detailEl.appendChild(actions);

      // ── Expertise: what this desk is for ───────────────────────────────────
      // The legacy working directory is deliberately not shown as the node's
      // definition. A department is a kind of work, not a folder.
      var expertiseSection = document.createElement("section");
      expertiseSection.className = "section";
      var expertiseHead = sectionHead(
        copy.expertiseTitle,
        node.expertise.length,
        "expertise-add",
        copy.addExpertise,
        fmt(copy.addExpertiseAria, { name: nodeName(node) }),
      );
      expertiseHead.querySelector("#expertise-add").addEventListener("click", function () {
        openExpertiseDialog(node.id);
      });
      expertiseSection.appendChild(expertiseHead);
      if (!node.expertise.length) {
        var noExpertise = document.createElement("p");
        noExpertise.className = "quiet";
        noExpertise.textContent = copy.noExpertise;
        expertiseSection.appendChild(noExpertise);
      } else {
        var chips = document.createElement("ul");
        chips.className = "expertise-chips";
        for (var x = 0; x < node.expertise.length; x++) {
          var label = node.expertise[x];
          var chip = document.createElement("li");
          chip.className = "expertise-chip";
          var chipText = document.createElement("span");
          chipText.className = "expertise-label";
          chipText.textContent = label;
          chip.appendChild(chipText);
          var chipRemove = miniButton(
            "expertise-del-" + x, "×",
            fmt(copy.removeExpertise, { name: label }),
          );
          chipRemove.addEventListener("click", function (value) {
            return function () { removeExpertise(node.id, value); };
          }(label));
          chip.appendChild(chipRemove);
          chips.appendChild(chip);
        }
        expertiseSection.appendChild(chips);
      }
      detailEl.appendChild(expertiseSection);

      // ── Tasks filed here ──────────────────────────────────────────────────
      var nodeTasks = tasksOf(node.id);
      var tasksSection = document.createElement("section");
      tasksSection.className = "section";
      tasksSection.appendChild(sectionHead(copy.tasksTitle, nodeTasks.length));
      if (!nodeTasks.length) {
        var noTasks = document.createElement("p");
        noTasks.className = "quiet";
        noTasks.textContent = copy.noTasks;
        tasksSection.appendChild(noTasks);
      } else {
        var taskList = document.createElement("ul");
        taskList.className = "dept-tasks";
        for (var ti = 0; ti < nodeTasks.length; ti++) {
          var task = nodeTasks[ti];
          var taskItem = document.createElement("li");
          taskItem.className = "dept-task";
          var taskOpen = document.createElement("button");
          taskOpen.type = "button";
          taskOpen.className = "dept-task-open";
          taskOpen.textContent = typeof task.title === "string" && task.title ? task.title : task.id;
          taskOpen.setAttribute("aria-label", fmt(copy.openTask, { name: taskOpen.textContent }));
          taskOpen.addEventListener("click", function (taskId) {
            return function () { openTask(taskId); };
          }(task.id));
          taskItem.appendChild(taskOpen);
          var taskStatus = document.createElement("span");
          taskStatus.className = "dept-task-status";
          taskStatus.textContent = typeof task.status === "string"
            ? task.status.replace(/_/g, " ").toUpperCase()
            : "";
          taskItem.appendChild(taskStatus);
          taskList.appendChild(taskItem);
        }
        tasksSection.appendChild(taskList);
      }
      detailEl.appendChild(tasksSection);

      // ── Experience: what this desk learned, newest first ──────────────────
      var experienceSection = document.createElement("section");
      experienceSection.className = "section";
      experienceSection.appendChild(sectionHead(copy.experienceTitle, node.experience.length));
      if (!node.experience.length) {
        var noExperience = document.createElement("p");
        noExperience.className = "quiet";
        noExperience.textContent = copy.noExperience;
        experienceSection.appendChild(noExperience);
      } else {
        var experienceList = document.createElement("ul");
        experienceList.className = "experience";
        for (var e = 0; e < node.experience.length; e++) {
          var entry = node.experience[e];
          var experienceItem = document.createElement("li");
          experienceItem.className = "experience-entry";
          var entryHead = document.createElement("div");
          entryHead.className = "experience-head";
          var entryTitle = document.createElement("span");
          entryTitle.className = "experience-title";
          entryTitle.textContent = entry.taskTitle || entry.taskId || copy.untitled;
          entryHead.appendChild(entryTitle);
          if (entry.taskId) {
            var entryOpen = document.createElement("button");
            entryOpen.type = "button";
            entryOpen.className = "experience-open";
            entryOpen.textContent = copy.experienceTask;
            entryOpen.setAttribute("aria-label", fmt(copy.openTask, { name: entryTitle.textContent }));
            entryOpen.addEventListener("click", function (taskId) {
              return function () { openTask(taskId); };
            }(entry.taskId));
            entryHead.appendChild(entryOpen);
          }
          experienceItem.appendChild(entryHead);
          var entrySummary = document.createElement("p");
          entrySummary.className = "experience-summary";
          entrySummary.textContent = entry.summary;
          experienceItem.appendChild(entrySummary);
          if (entry.lessons) {
            var entryLessons = document.createElement("p");
            entryLessons.className = "experience-lessons";
            entryLessons.textContent = entry.lessons;
            experienceItem.appendChild(entryLessons);
          }
          experienceList.appendChild(experienceItem);
        }
        experienceSection.appendChild(experienceList);
      }
      detailEl.appendChild(experienceSection);

      // ── Positions ─────────────────────────────────────────────────────────
      var positionsSection = document.createElement("section");
      positionsSection.className = "section";
      var positionsHead = sectionHead(
        copy.positionsTitle,
        node.positions.length,
        "pos-add",
        copy.addPosition,
        fmt(copy.addPositionAria, { name: nodeName(node) }),
      );
      positionsHead.querySelector("#pos-add").addEventListener("click", function () {
        openPositionDialog(node.id, null);
      });
      positionsSection.appendChild(positionsHead);

      if (!node.positions.length) {
        var noPositions = document.createElement("p");
        noPositions.className = "quiet";
        noPositions.textContent = copy.noPositions;
        positionsSection.appendChild(noPositions);
      } else {
        var positionsList = document.createElement("ul");
        positionsList.className = "positions";
        for (var p = 0; p < node.positions.length; p++) {
          var position = node.positions[p];
          var item = document.createElement("li");
          item.className = "position";
          item.dataset.positionId = position.id;

          var positionRow = document.createElement("div");
          positionRow.className = "position-row";
          var positionTitle = document.createElement("span");
          positionTitle.className = "position-title";
          positionTitle.textContent = positionDisplayTitle(position);
          positionRow.appendChild(positionTitle);

          var positionActions = document.createElement("span");
          positionActions.className = "pos-actions";
          var up = miniButton(
            "pos-up-" + position.id, "↑",
            fmt(copy.positionUp, { name: positionDisplayTitle(position) }), p === 0,
          );
          up.addEventListener("click", function (positionId) {
            return function () {
              movePosition(node.id, positionId, -1);
              focusById("pos-edit-" + positionId);
            };
          }(position.id));
          positionActions.appendChild(up);
          var down = miniButton(
            "pos-down-" + position.id, "↓",
            fmt(copy.positionDown, { name: positionDisplayTitle(position) }), p === node.positions.length - 1,
          );
          down.addEventListener("click", function (positionId) {
            return function () {
              movePosition(node.id, positionId, 1);
              focusById("pos-edit-" + positionId);
            };
          }(position.id));
          positionActions.appendChild(down);
          var editPosition = miniButton(
            "pos-edit-" + position.id, "✎",
            fmt(copy.editPosition, { name: positionDisplayTitle(position) }),
          );
          editPosition.addEventListener("click", function (positionId) {
            return function () { openPositionDialog(node.id, positionId); };
          }(position.id));
          positionActions.appendChild(editPosition);
          var delPosition = miniButton(
            "pos-del-" + position.id, "×",
            fmt(copy.deletePosition, { name: positionDisplayTitle(position) }),
          );
          delPosition.addEventListener("click", function (positionId) {
            return function () { openDeletePositionDialog(node.id, positionId); };
          }(position.id));
          positionActions.appendChild(delPosition);
          positionRow.appendChild(positionActions);
          item.appendChild(positionRow);

          var positionBrief = document.createElement("span");
          positionBrief.className = "position-brief";
          positionBrief.textContent = positionDisplayBrief(position) || copy.noBrief;
          item.appendChild(positionBrief);
          positionsList.appendChild(item);
        }
        positionsSection.appendChild(positionsList);
      }
      detailEl.appendChild(positionsSection);

      // ── Children (teams under a department, departments under a company) ──
      var childrenSection = document.createElement("section");
      childrenSection.className = "section";
      var childHead = sectionHead(
        childrenTitle(node),
        node.children.length,
        canAddChild ? "child-add" : null,
        canAddChild ? copy.addChild : "",
        fmt(copy.addChildAria, { name: nodeName(node) }),
      );
      if (canAddChild) {
        childHead.querySelector("#child-add").addEventListener("click", function () {
          openCreateDialog(node.id);
        });
      }
      childrenSection.appendChild(childHead);

      if (!node.children.length) {
        var noTeams = document.createElement("p");
        noTeams.className = "quiet";
        noTeams.textContent = copy.noTeams;
        childrenSection.appendChild(noTeams);
      } else {
        var childList = document.createElement("ul");
        childList.className = "teams";
        for (var c = 0; c < node.children.length; c++) {
          var child = node.children[c];
          var childItem = document.createElement("li");
          childItem.className = "team";
          var openChild = document.createElement("button");
          openChild.type = "button";
          openChild.className = "team-open";
          openChild.textContent = nodeName(child);
          openChild.addEventListener("click", function (childId) {
            return function () { selectNode(childId); };
          }(child.id));
          childItem.appendChild(openChild);

          var childKindTag = document.createElement("span");
          childKindTag.className = "team-kind";
          childKindTag.textContent = kindLabel(child.kind);
          childItem.appendChild(childKindTag);

          var childActions = document.createElement("span");
          childActions.className = "pos-actions";
          var childEdit = miniButton(
            "child-edit-" + child.id, "✎",
            fmt(copy.editChild, { name: nodeName(child) }),
          );
          childEdit.addEventListener("click", function (childId) {
            return function () { openEditNodeDialog(childId); };
          }(child.id));
          childActions.appendChild(childEdit);
          var childDel = miniButton(
            "child-del-" + child.id, "×",
            fmt(copy.deleteChild, { name: nodeName(child) }),
          );
          childDel.addEventListener("click", function (childId) {
            return function () { openDeleteChildDialog(childId); };
          }(child.id));
          childActions.appendChild(childDel);
          childItem.appendChild(childActions);

          childList.appendChild(childItem);
        }
        childrenSection.appendChild(childList);
      }
      detailEl.appendChild(childrenSection);
      reportHeight();
      settleChartScroll();
    }

    function render() {
      if (state.selectedId && !state.byId[state.selectedId]) state.selectedId = null;
      if (state.selectedId) paintDetail(state.byId[state.selectedId]);
      else paintChart();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    // ── Dialogs ─────────────────────────────────────────────────────────────
    // In-panel, never native. A dialog is a form: Enter submits, Escape
    // cancels, Tab cycles inside, and focus returns to the opener.
    function focusablesIn(root) {
      var list = root.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item.hidden || item.getClientRects().length === 0) continue;
        out.push(item);
      }
      return out;
    }

    function appendParagraph(className, value) {
      var p = document.createElement("p");
      p.className = className;
      p.textContent = value;
      dialogBody.appendChild(p);
      return p;
    }

    function addField(spec) {
      var wrap = document.createElement("label");
      wrap.className = "dialog-field";
      var label = document.createElement("span");
      label.className = "dialog-label";
      label.textContent = spec.label;
      var control;
      if (spec.options) {
        control = document.createElement("select");
        control.className = "dialog-select";
        for (var i = 0; i < spec.options.length; i++) {
          var option = document.createElement("option");
          option.value = spec.options[i].value;
          option.textContent = spec.options[i].label;
          control.appendChild(option);
        }
        control.disabled = spec.disabled === true;
      } else {
        control = document.createElement("input");
        control.type = "text";
        control.className = "dialog-input";
        control.autocomplete = "off";
        control.spellcheck = false;
        control.maxLength = spec.maxLength || 400;
        if (spec.placeholder) control.placeholder = spec.placeholder;
      }
      control.name = spec.name;
      control.id = "dlg-" + spec.name;
      control.value = spec.value == null ? "" : String(spec.value);
      wrap.appendChild(label);
      wrap.appendChild(control);
      dialogBody.appendChild(wrap);
      return control;
    }

    function setDialogError(message) {
      if (!dialog.errorEl) return;
      dialog.errorEl.textContent = message || "";
    }

    function openDialog(spec) {
      if (dialog.spec) closeDialog(null);
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      scrim.classList.remove("is-closing");
      dialogEl.classList.remove("is-closing");
      dialog.spec = spec;
      dialog.returnEl = sh.activeElement || null;
      var simple = spec.fields.length === 0;
      // Both dialog kinds use the circular pair: the confirmations put it in
      // the middle of the band, form dialogs keep the same pair with the same
      // centring (`.is-form`). The title-band X remains the form's own extra
      // dismiss; the cancel disc is the accessible one.
      dialogEl.classList.toggle("is-confirm", simple);
      dialogEl.classList.toggle("is-form", !simple);
      dialogX.hidden = simple;
      scrim.hidden = false;
      dialogTitle.textContent = spec.title;
      dialogBody.textContent = "";
      dialogActions.textContent = "";
      if (spec.message) appendParagraph("dialog-message", spec.message);
      if (spec.note) appendParagraph("dialog-note", spec.note);

      var firstControl = null;
      for (var i = 0; i < spec.fields.length; i++) {
        var control = addField(spec.fields[i]);
        if (!firstControl && !control.disabled) firstControl = control;
      }

      var error = document.createElement("div");
      error.className = "dialog-error";
      error.setAttribute("role", "alert");
      dialogBody.appendChild(error);
      dialog.errorEl = error;

      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.id = "dialogCancel";
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        closeDialog(null);
      });
      dialogActions.appendChild(cancel);

      var submit = document.createElement("button");
      submit.type = "submit";
      submit.id = "dialogSubmit";
      dialogActions.appendChild(submit);

      var cancelLabel = t().cancel;
      var submitLabel = spec.submitLabel || t().save;
      // The pair is circular in both dialog kinds; only the movement of the
      // open differs (confirmations centre it, forms centre it in `.is-form`).
      cancel.className = "sao-circle sao-circle--cancel";
      cancel.setAttribute("aria-label", cancelLabel);
      cancel.title = cancelLabel;
      submit.className = "sao-circle sao-circle--ok";
      submit.setAttribute("aria-label", submitLabel);
      submit.title = submitLabel;

      var focusTarget = spec.initialFocus === "submit"
        ? submit
        : (firstControl || submit);
      setTimeout(function () {
        if (scrim.hidden || dialog.spec !== spec) return;
        try { focusTarget.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        if (focusTarget.select && spec.selectText === true) {
          try { focusTarget.select(); } catch (err2) { /* not a text field */ }
        }
      }, 0);
      reportHeight();
    }

    function collectValues() {
      var values = {};
      var fields = dialogForm.querySelectorAll("[name]");
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i];
        if (field.disabled) continue;
        values[field.name] = field.value;
      }
      return values;
    }

    function submitDialog() {
      if (!dialog.spec) return;
      var result;
      try {
        result = dialog.spec.onSubmit(collectValues());
      } catch (err) {
        setDialogError(err && err.message ? err.message : t().errorUnknown);
        return;
      }
      if (typeof result === "string") {
        setDialogError(result);
        return;
      }
      if (result && result.error) {
        setDialogError(result.error);
        return;
      }
      closeDialog(result && typeof result === "object" ? result : null);
    }

    function finishDialogClose() {
      dialogCloseTimer = null;
      scrim.hidden = true;
      scrim.classList.remove("is-closing");
      dialogEl.classList.remove("is-closing");
      dialogBody.textContent = "";
      dialogActions.textContent = "";
      dialogTitle.textContent = "";
      dialog.errorEl = null;
      reportHeight();
    }

    function closeDialog(hint) {
      if (!dialog.spec) return;
      var returnEl = dialog.returnEl;
      dialog.spec = null;
      dialog.returnEl = null;
      dialog.errorEl = null;
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      if (prefersReducedMotion()) {
        finishDialogClose();
      } else {
        scrim.classList.add("is-closing");
        dialogEl.classList.add("is-closing");
        dialogCloseTimer = setTimeout(finishDialogClose, 180);
      }

      if (hint && hint.actionId && focusById(hint.actionId)) return;
      if (hint && hint.rowId && focusNodeById(hint.rowId)) return;
      if (hint && hint.panel) { focusPanel(); return; }
      if (returnEl && returnEl.isConnected !== false) {
        try { returnEl.focus({ preventScroll: true }); return; } catch (err) { /* gone */ }
      }
      fallbackFocus();
    }

    // ── Opener: create ───────────────────────────────────────────────────────
    function parentChoices(excluded) {
      var prepared = prepare(state.rawDocument.departments);
      var out = [];
      function walk(node, depth) {
        if (excluded && excluded[node.id]) return;
        var pad = "";
        for (var d = 0; d < depth; d++) pad += "· ";
        out.push({
          value: node.id,
          label: pad + nodeName(node) + " · " + kindLabel(node.kind).toLowerCase(),
        });
        for (var c = 0; c < node.children.length; c++) walk(node.children[c], depth + 1);
      }
      for (var r = 0; r < prepared.roots.length; r++) walk(prepared.roots[r], 0);
      return out;
    }

    function derivedKind(parentId) {
      if (!parentId) return "department";
      return childKind(rawById(state.rawDocument, parentId));
    }

    function openCreateDialog(parentId) {
      var copy = t();
      var parent = parentId ? rawById(state.rawDocument, parentId) : null;
      var kind = parent ? childKind(parent) : "department";
      var title = parent
        ? (kind === "team" ? copy.newTeamTitle : copy.newDepartmentTitle)
        : copy.createTitle;
      var parentOptions = [{ value: "", label: copy.topLevel }].concat(parentChoices(null));
      var fields = [
        { name: "name", label: copy.nameLabel, value: "", maxLength: 200 },
        { name: "parent", label: copy.parentLabel, options: parentOptions, value: parentId || "" },
        {
          name: "kind",
          label: copy.kindLabel,
          options: [
            { value: "company", label: copy.kindCompany.toLowerCase() },
            { value: "department", label: copy.kindDepartment.toLowerCase() },
            { value: "team", label: copy.kindTeam.toLowerCase() },
          ],
          value: kind,
          disabled: !!parent,
        },
      ];
      var parentSelect = null;
      var kindSelect = null;
      openDialog({
        title: title,
        fields: fields,
        submitLabel: copy.create,
        onSubmit: function (values) {
          var name = text(values.name);
          if (!name) return copy.nameRequired;
          var target = values.parent || "";
          if (target && !rawById(state.rawDocument, target)) return copy.invalidParent;
          var chosenKind = target
            ? derivedKind(target === parentId ? parentId : target)
            : (values.kind || "department");
          var id = createNode(name, chosenKind, target || null);
          return { rowId: id };
        },
      });
      // Wire the parent → kind coupling after the controls exist. The panel is
      // one dialog at a time, so querying the live form is safe here.
      parentSelect = dialogForm.querySelector('[name="parent"]');
      kindSelect = dialogForm.querySelector('[name="kind"]');
      if (parentSelect && kindSelect) {
        parentSelect.addEventListener("change", function () {
          if (parentSelect.value) {
            kindSelect.value = derivedKind(parentSelect.value);
            kindSelect.disabled = true;
          } else {
            kindSelect.disabled = false;
          }
        });
      }
    }

    // ── Opener: edit name + charter ──────────────────────────────────────────
    // The legacy directory is no longer editable here: a department is defined
    // by what it does, not by a folder.
    function editNodeFields(id, name, charter) {
      var doc = cloneJson(state.rawDocument);
      var node = rawById(doc, id);
      if (!node) return false;
      node.name = name;
      delete node.presetName;
      if (charter) node.charter = charter.slice(0, 600);
      else delete node.charter;
      applyDocument(doc);
      return true;
    }

    function openEditNodeDialog(id) {
      var node = state.byId[id];
      if (!node) return;
      var copy = t();
      openDialog({
        title: copy.editNodeTitle,
        fields: [
          { name: "name", label: copy.nameLabel, value: node.name, maxLength: 200 },
          {
            name: "charter",
            label: copy.charterLabel,
            value: node.charter,
            maxLength: 600,
            placeholder: copy.expertiseTitle.toLowerCase(),
          },
        ],
        submitLabel: copy.save,
        selectText: true,
        onSubmit: function (values) {
          var name = text(values.name);
          if (!name) return copy.nameRequired;
          if (!editNodeFields(id, name, text(values.charter))) return copy.invalidParent;
          return { actionId: "node-edit" };
        },
      });
    }

    // ── Opener: move (parent picker, cycles refused) ─────────────────────────
    function openMoveDialog(id) {
      var node = state.byId[id];
      if (!node) return;
      var copy = t();
      var excluded = descendantMap(state.rawDocument.departments, id);
      var options = [{ value: "", label: copy.topLevel }].concat(parentChoices(excluded));
      openDialog({
        title: copy.moveTitle,
        fields: [
          { name: "parent", label: copy.parentLabel, options: options, value: node.parentId || "" },
        ],
        submitLabel: copy.save,
        onSubmit: function (values) {
          var target = values.parent || "";
          if (target) {
            var doc = state.rawDocument;
            if (target === id || isDescendantOf(doc.departments, target, id)) return copy.cycleRefused;
            if (!rawById(doc, target)) return copy.invalidParent;
          }
          moveNode(id, target || null);
          return { actionId: "node-move" };
        },
      });
    }

    // ── Opener: delete node / child / position ───────────────────────────────
    function deleteCascadeText(id) {
      var copy = t();
      var doomed = descendantMap(state.rawDocument.departments, id);
      var below = state.rawDocument.departments.filter(function (node) {
        return node.id !== id && doomed[node.id];
      });
      if (!below.length) return "";
      var departments = 0;
      var teams = 0;
      for (var i = 0; i < below.length; i++) {
        var kind = normalizeKind(below[i].kind);
        if (kind === "team") teams += 1;
        else if (kind === "department") departments += 1;
      }
      if (departments && teams) {
        return fmt(copy.deleteCascadeDepartments, { d: departments, t: teams });
      }
      if (departments) return fmt(copy.deleteCascadeDepartmentsOnly, { d: departments });
      if (teams) return fmt(copy.deleteCascadeTeams, { t: teams });
      return fmt(copy.deleteCascadeNodes, { n: below.length });
    }

    function openDeleteNodeDialog(id) {
      var node = state.byId[id];
      if (!node) return;
      var copy = t();
      var parentId = node.parentId;
      openDialog({
        title: copy.deleteTitle,
        message: fmt(copy.deleteQuestion, { name: nodeName(node) }),
        note: [deleteCascadeText(id), copy.deleteKeeps].filter(Boolean).join(" "),
        fields: [],
        submitLabel: copy.confirmDelete,
        danger: true,
        initialFocus: "submit",
        onSubmit: function () {
          if (parentId) state.expanded[parentId] = true;
          deleteNode(id);
          if (parentId) return { rowId: parentId };
          return { panel: true };
        },
      });
    }

    function openDeleteChildDialog(id) {
      var node = state.byId[id];
      if (!node) return;
      var copy = t();
      var parentId = node.parentId;
      openDialog({
        title: copy.deleteTitle,
        message: fmt(copy.deleteQuestion, { name: nodeName(node) }),
        note: [deleteCascadeText(id), copy.deleteKeeps].filter(Boolean).join(" "),
        fields: [],
        submitLabel: copy.confirmDelete,
        danger: true,
        initialFocus: "submit",
        onSubmit: function () {
          deleteNode(id);
          if (state.selectedId && state.selectedId !== id) {
            return { actionId: state.byId[state.selectedId] && state.byId[state.selectedId].kind !== "team"
              ? "node-add-child"
              : "node-edit" };
          }
          if (parentId) return { rowId: parentId };
          return { panel: true };
        },
      });
    }

    function openTask(taskId) {
      if (!taskId) return;
      if (api && typeof api.openTask === "function") {
        api.openTask(taskId);
        return;
      }
      var tasksApi = window.tasksPanelAPI;
      if (tasksApi && typeof tasksApi.openInMain === "function") tasksApi.openInMain(taskId);
    }

    function openExpertiseDialog(deptId) {
      var node = state.byId[deptId];
      if (!node) return;
      var copy = t();
      openDialog({
        title: copy.addExpertiseTitle,
        fields: [
          {
            name: "label",
            label: copy.expertiseLabel,
            value: "",
            maxLength: 40,
            placeholder: "procurement",
          },
        ],
        submitLabel: copy.addExpertise,
        selectText: true,
        onSubmit: function (values) {
          var label = text(values.label).slice(0, 40);
          if (!label) return copy.expertiseRequired;
          var key = label.toLowerCase();
          for (var i = 0; i < node.expertise.length; i++) {
            if (node.expertise[i].toLowerCase() === key) return copy.expertiseDuplicate;
          }
          addExpertise(deptId, label);
          return { actionId: "expertise-add" };
        },
      });
    }

    function openPositionDialog(deptId, positionId) {
      var node = state.byId[deptId];
      if (!node) return;
      var copy = t();
      var position = null;
      if (positionId) {
        for (var i = 0; i < node.positions.length; i++) {
          if (node.positions[i].id === positionId) { position = node.positions[i]; break; }
        }
        if (!position) return;
      }
      openDialog({
        title: position ? copy.positionEditTitle : copy.positionNewTitle,
        fields: [
          { name: "title", label: copy.titleLabel, value: position ? positionDisplayTitle(position) : "", maxLength: 200 },
          {
            name: "brief",
            label: copy.briefLabel,
            value: position ? positionDisplayBrief(position) : "",
            maxLength: 400,
          },
        ],
        submitLabel: position ? copy.save : copy.create,
        selectText: !position,
        onSubmit: function (values) {
          var title = text(values.title);
          if (!title) return copy.titleRequired;
          var brief = text(values.brief);
          if (position) {
            updatePosition(deptId, position.id, title, brief);
            return { actionId: "pos-edit-" + position.id };
          }
          var newId = addPosition(deptId, title, brief);
          return { actionId: newId ? "pos-edit-" + newId : "pos-add" };
        },
      });
    }

    function openDeletePositionDialog(deptId, positionId) {
      var node = state.byId[deptId];
      if (!node) return;
      var copy = t();
      var position = null;
      for (var i = 0; i < node.positions.length; i++) {
        if (node.positions[i].id === positionId) { position = node.positions[i]; break; }
      }
      if (!position) return;
      openDialog({
        title: copy.deleteTitle,
        message: fmt(copy.deleteQuestion, { name: positionDisplayTitle(position) }),
        note: copy.deleteKeeps,
        fields: [],
        submitLabel: copy.confirmDelete,
        danger: true,
        initialFocus: "submit",
        onSubmit: function () {
          removePosition(deptId, positionId);
          return { actionId: "pos-add" };
        },
      });
    }

    // ── Navigation & focus ──────────────────────────────────────────────────
    function setExpanded(id, open) {
      if (!state.byId[id] || !state.byId[id].children.length) return;
      state.expanded[id] = open === true;
      render();
      focusNodeById(id);
    }
    function toggle(id) {
      setExpanded(id, !state.expanded[id]);
    }

    function cssEscape(value) {
      if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    function boxById(id) {
      if (!id) return null;
      return chartEl.querySelector('.box[data-id="' + cssEscape(id) + '"]');
    }

    // Scroll a focused box into view inside the chart's two-axis scroller,
    // leaving a little breathing room so the next box is visible too.
    function revealBox(box) {
      if (!box) return;
      try {
        var outer = chartEl.getBoundingClientRect();
        var rect = box.getBoundingClientRect();
        var pad = 12;
        if (rect.top < outer.top + pad) chartEl.scrollTop -= outer.top + pad - rect.top;
        else if (rect.bottom > outer.bottom - pad) chartEl.scrollTop += rect.bottom - (outer.bottom - pad);
        if (rect.left < outer.left + pad) chartEl.scrollLeft -= outer.left + pad - rect.left;
        else if (rect.right > outer.right - pad) chartEl.scrollLeft += rect.right - (outer.right - pad);
      } catch (err) { /* gone */ }
    }

    function focusNodeById(id) {
      var box = boxById(id);
      if (!box) return false;
      try { box.focus({ preventScroll: true }); } catch (err) { return false; }
      revealBox(box);
      return true;
    }

    // The chart's keydown listener lives on the shadow root, but Chromium's
// focus-follow retargets the arrow keys on the focused box; the sh listener
// still sees them. The handler below is the only arrow owner (the box's own
// keydown handles Enter/Space only).
    // The visible chart's own tree, for resolve-by-layout moves. It is rebuilt
    // from the same chartLayout() the paint used, so a node the query dropped
    // is not a legal target.
    function visibleLayout() {
      var byId = Object.create(null);
      function index(entry) {
        byId[entry.node.id] = entry;
        for (var i = 0; i < entry.children.length; i++) index(entry.children[i]);
      }
      var layout = chartLayout();
      for (var i = 0; i < layout.length; i++) index(layout[i]);
      return byId;
    }

    function isChartFocused(target) {
      var el = target;
      while (el) {
        if (el === sh) break;
        if (el === chartEl) return true;
        el = el.parentNode;
      }
      return false;
    }

    // Resolve one spatial arrow from the visible layout:
    //   left/right — the previous/next sibling, kept inside the chart's row
    //   up         — the parent (a root has none, so the box stays put)
    //   down       — the first visible child, or open a collapsed branch
    // A move that has no target is swallowed, so the arrows never jump out of
    // the chart or into the detail.
    function spatialTarget(id, key) {
      var byId = visibleLayout();
      var entry = byId[id];
      if (!entry) return null;
      var node = entry.node;
      var siblings = node.parentId && byId[node.parentId]
        ? byId[node.parentId].children
        : chartLayout();
      var index = -1;
      for (var i = 0; i < siblings.length; i++) {
        if (siblings[i].node.id === id) { index = i; break; }
      }
      if (key === "ArrowLeft") {
        if (index > 0) return siblings[index - 1].node.id;
        return null;
      }
      if (key === "ArrowRight") {
        if (index >= 0 && index < siblings.length - 1) return siblings[index + 1].node.id;
        return null;
      }
      if (key === "ArrowUp") {
        if (node.parentId && byId[node.parentId]) return node.parentId;
        return null;
      }
      if (key === "ArrowDown") {
        if (entry.expanded && entry.children.length) return entry.children[0].node.id;
        // A collapsed branch opens on the same press rather than doing
        // nothing: down means "go into this node" and there is a way in.
        if (entry.hasChildren && !entry.expanded) setExpanded(id, true);
        return null;
      }
      return null;
    }

    function focusById(id) {
      if (!id) return false;
      var el = sh.getElementById(id) || dialogForm.querySelector("#" + cssEscape(id));
      if (!el) return false;
      try { el.focus({ preventScroll: true }); return true; } catch (err) { return false; }
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }

    function fallbackFocus() {
      if (!detailEl.hidden) {
        if (focusById("backBtn")) return;
      }
      focusPanel();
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

    function setQuery(query) {
      state.query = query;
      state.selectedId = null;
      render();
    }

    function selectNode(id) {
      var node = state.byId[id];
      if (!node) return;
      state.selectedId = id;
      clearStatus();
      render();
      var back = detailEl.querySelector("#backBtn");
      if (back) {
        try { back.focus({ preventScroll: true }); } catch (err) { /* gone */ }
      }
    }

    function goBack() {
      var keep = state.selectedId;
      state.selectedId = null;
      render();
      if (keep) focusNodeById(keep);
      else focusPanel();
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    // One read, the same `org:load` the app's own renderer hydrates from. A
    // missing file (fresh install) and an empty document both paint the empty
    // state, which now offers a real create action.
    function loadTasks() {
      var tasksApi = window.tasksPanelAPI;
      if (!tasksApi || typeof tasksApi.load !== "function") {
        return Promise.resolve({ tasks: [] });
      }
      return Promise.resolve(tasksApi.load()).catch(function () { return { tasks: [] }; });
    }

    function loadOrganiser() {
      if (!api || typeof api.organiserStatus !== "function") return Promise.resolve(null);
      return Promise.resolve(api.organiserStatus()).catch(function () { return null; });
    }

    function reload() {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt(null);
        state.tasks = [];
        state.organiser = null;
        render();
        return;
      }
      state.loading = true;
      Promise.all([api.load(), loadTasks(), loadOrganiser()]).then(function (answers) {
        if (state.closing) return;
        state.loading = false;
        adopt(answers[0]);
        var taskAnswer = answers[1] && typeof answers[1] === "object" ? answers[1] : {};
        state.tasks = asArray(taskAnswer.tasks).filter(function (task) {
          return task && typeof task === "object" && typeof task.id === "string";
        });
        state.organiser = answers[2] && typeof answers[2] === "object" ? answers[2] : null;
        render();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adopt(null);
        state.tasks = [];
        state.organiser = null;
        render();
      });
    }

    // The surface is sized to its content, but the chart is a closed box: it
    // must never grow the window to fit a deep or wide tree (that would make a
    // tree-shaped window). The report is therefore the sum of the natural
    // parts, measured from the DOM rather than from the flex result:
    //   outside the body (header, tools, organiser, footer)
    // + the chart's own content height, capped
    // + the detail's content height when open, capped
    // The chart then flexes inside whatever the window gives it and scrolls.
    function contentHeight(el) {
      if (!el) return 0;
      var rect = el.getBoundingClientRect();
      return Math.ceil(rect.height);
    }

    // A scroll container's content height: the painted span of its children
    // plus the container's own padding, measured from the children so the
    // client box itself never leaks in (which would make the report grow every
    // time the window grew to match it).
    function scrollableContentHeight(el, fallback) {
      if (!el) return 0;
      var children = el.children;
      if (!children.length) return Math.min(contentHeight(el), fallback || 480);
      var first = children[0].getBoundingClientRect();
      var last = children[children.length - 1].getBoundingClientRect();
      var style;
      try { style = getComputedStyle(el); } catch (err) { style = null; }
      var padTop = style ? parseFloat(style.paddingTop) || 0 : 0;
      var padBottom = style ? parseFloat(style.paddingBottom) || 0 : 0;
      return Math.ceil(last.bottom - first.top + padTop + padBottom);
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var bodyEl = sh.getElementById("body");
        var outer = Math.max(0, contentHeight(panel) - contentHeight(bodyEl));
        var wanted;
        if (!chartEl.hidden) {
          var rootsEl = chartEl.querySelector(".chart-roots");
          var chartContent = (rootsEl ? rootsEl.getBoundingClientRect().height : 0) + 18;
          wanted = outer + Math.min(Math.max(chartContent, 170), 380);
          if (!detailEl.hidden) {
            wanted += Math.min(Math.max(scrollableContentHeight(detailEl, 160), 120), 280);
          }
        } else if (!detailEl.hidden) {
          wanted = outer + Math.min(Math.max(scrollableContentHeight(detailEl, 400), 120), 720);
        } else {
          wanted = contentHeight(panel);
        }
        // A dialog is an overlay, so its height is not in the panel's flow.
        // Ask the host for enough room for it; the surface clamps to the work
        // area and the dialog scrolls if even that is not enough.
        if (!scrim.hidden) {
          wanted = Math.max(wanted, dialogEl.scrollHeight + 40);
        }
        hostOptions.reportHeight(Math.ceil(wanted));
      });
    }

    // ── Events ──────────────────────────────────────────────────────────────
    searchInput.addEventListener("input", function () {
      setQuery(searchInput.value);
    });
    searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.query) {
        event.preventDefault();
        event.stopPropagation();
        searchInput.value = "";
        setQuery("");
      }
    });
    searchClear.addEventListener("click", function (event) {
      event.preventDefault();
      searchInput.value = "";
      setQuery("");
      focusSearch(false);
    });
    addBtn.addEventListener("click", function (event) {
      event.preventDefault();
      openCreateDialog(null);
    });
    // The chart scrolls on both axes; the reported height is the chart's own
// height when it fits, and the window keeps the chart in its own scroll
// region when it does not instead of asking for an unbounded surface.
    chartEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    dialogForm.addEventListener("submit", function (event) {
      event.preventDefault();
      submitDialog();
    });
    dialogX.addEventListener("click", function (event) {
      event.preventDefault();
      closeDialog(null);
    });
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim) closeDialog(null);
    });
    scrim.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog(null);
        return;
      }
      if (event.key !== "Tab") return;
      var items = focusablesIn(dialogEl);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      var active = sh.activeElement;
      var index = items.indexOf(active);
      var next;
      if (event.shiftKey) next = index <= 0 ? items[items.length - 1] : items[index - 1];
      else next = index < 0 || index === items.length - 1 ? items[0] : items[index + 1];
      event.preventDefault();
      try { next.focus(); } catch (err) { /* gone */ }
    });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (!scrim.hidden) return;

      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (state.query) {
          searchInput.value = "";
          setQuery("");
          return;
        }
        if (state.selectedId) {
          goBack();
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

      // Spatial navigation across the chart. A focused box knows its own id; the
    // move is resolved from the layout, not from paint order, so left/right
    // walk siblings, up climbs to the parent and down drops to the first
    // child. When the chart is not the focused region (the detail is), the
    // arrows scroll the detail instead.
    if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
        event.key === "ArrowLeft" || event.key === "ArrowRight") {
      var activeBox = sh.activeElement && sh.activeElement.classList &&
        sh.activeElement.classList.contains("box") ? sh.activeElement : null;
      if (activeBox) {
        event.preventDefault();
        event.stopPropagation();
        var target = spatialTarget(activeBox.dataset.id, event.key);
        if (target) focusNodeById(target);
        return;
      }
      if (!chartEl.hidden && isChartFocused(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        var first = chartEl.querySelector(".box");
        if (first) focusNodeById(first.dataset.id);
        return;
      }
      if (!detailEl.hidden) {
        event.preventDefault();
        event.stopPropagation();
        detailEl.scrollTop += event.key === "ArrowDown" ? 48 : -48;
      }
      return;
    }

    // Enter/Space on a box selects it; the box's own handler covers a box
    // focused directly. This fallback covers focus on the panel after a
    // selection, where the detail's back button is the natural target.
    if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
      var active = sh.activeElement;
      if (active && active.classList && active.classList.contains("box")) {
        event.preventDefault();
        event.stopPropagation();
        selectNode(active.dataset.id);
      }
    }
  });

    // ── Boot ────────────────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    var lastChartWidth = 0;
    window.addEventListener("resize", function () {
      // Only a width change can start or stop the chart overflowing; a
      // height-only nudge (a panel growing, or a capture harness refreshing
      // the frame) must leave the user's horizontal pan alone.
      var width = chartEl.clientWidth;
      var widthChanged = width !== lastChartWidth;
      lastChartWidth = width;
      if (widthChanged && !chartEl.hidden) {
        state.overflowing = false;
        settleChartScroll();
      }
      reportHeight();
    });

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
      if (save.timer) {
        clearTimeout(save.timer);
        save.timer = null;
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

  window.PetOrgPanel = {
    available: true,
    mount: mount,
  };
})();
