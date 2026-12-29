/**
 * pet-org-panel.js — the organisation surface, a large chart with agent editing.
 *
 * The org tree (company → department → team) lives in the main process
 * (`org-store.ts`, `org-chart.json`). This module is the pet's window onto that
 * document. The React main window is retired and the chart is now the whole
 * surface: no header, no search, no folders of controls.
 *
 * What this panel does:
 *   - reads the document once through `orgPanelAPI.load()` and paints the
 *     entire tree, expanded, as a classic org chart (boxes and elbow lines);
 *   - shows each node's acting agent (its persona name, resolved from
 *     `defaultPersonaId` or its seats' shared persona) and the role/seat it
 *     plays, on the node box and in the node's popup card;
 *   - lets the user assign or clear that node's `defaultPersonaId` from the
 *     popup's persona picker, writing the whole document back through the
 *     existing `org:save` path (one write in flight, coalesced follow-ups) and
 *     refreshing the chart in place;
 *   - lets the window be sized to the chart. `reportHeight` now carries both
 *     the natural width and height, so main can size the window (up to a
 *     ceiling) instead of clipping the tree into a 550px plate;
 *   - scales the chart down to fit when the window is smaller than the tree,
 *     with a readable floor. Below that floor the chart scrolls;
 *   - shows a popup card when a node is hovered or focused;
 *   - surfaces the AI organiser's last adaptive change (what it split, created
 *     or collapsed, its rationale, when, and any collapse-restored expertise)
 *     with the one Undo action offered by `orgPanelAPI.organiserUndo()`, a
 *     compact list of recent changes from the bounded history (Undo sits on
 *     the newest undoable row; older rows are static), and a manual "Run
 *     organiser now" button wired to `orgPanelAPI.organiserRun()`, reloading
 *     the tree after either action;
 *   - closes on Escape (the page shell owns it) or the page's faint ✕.
 *
 * It never edits the tree structure itself: the organiser's Undo is the one
 * structural action and main remains the only writer. The organiser runs in
 * main (a daily pass, a pass after N completions, or the manual run button);
 * this window reflects the tree it wrote, plus one narrow field edit and Undo.
 *
 * The panel keeps its own STRINGS table (en/zh/ko) and never reads i18n.js.
 */
(function () {
  "use strict";

  // A tree wider or taller than the window is scaled to fit until it would go
  // below this. Under the floor the text stops being readable, so the chart
  // scrolls instead of shrinking further.
  var MIN_SCALE = 0.7;
  // How many position titles the popup lists before it rolls up the rest.
  var MAX_POSITIONS = 6;
  // Grace period for moving the pointer from a node into its popup (which is
  // now interactive so its agent picker can be used).
  var POPUP_HIDE_DELAY = 140;

  var TEMPLATE = `
  <div class="panel" id="panel" role="group" tabindex="-1">
    <div class="chart" id="chart" role="group"></div>
    <div class="empty" id="empty" hidden></div>
    <div class="organiser" id="organiser" tabindex="-1" hidden></div>
    <div class="org-popup" id="popup" role="tooltip" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      chartLabel: "Organisation chart",
      kindCompany: "COMPANY",
      kindDepartment: "DEPARTMENT",
      kindTeam: "TEAM",
      kindUnknown: "NODE",
      active: "ACTIVE",
      untitled: "Untitled",
      positionsTitle: "POSITIONS",
      expertiseTitle: "EXPERTISE",
      agentTitle: "AGENT",
      roleTitle: "ROLE",
      agentNone: "No agent",
      agentMixed: "Mixed seats",
      agentMissing: "Missing agent: {id}",
      agentDefault: "Desk agent",
      agentSeat: "Seat agent",
      agentInherit: "No desk agent (use seats)",
      agentAssign: "Assign agent",
      agentSaveFailed: "Could not save the agent assignment.",
      morePositions: "+{n} more",
      teamOne: "{n} team",
      teamMany: "{n} teams",
      departmentOne: "{n} department",
      departmentMany: "{n} departments",
      positionOne: "{n} position",
      positionMany: "{n} positions",
      emptyTitle: "The org is empty",
      emptySub: "The AI organiser will shape it as work completes.",
      organiserTitle: "AI organiser",
      organiserKindSub: "Split",
      organiserKindSibling: "Sibling desk",
      organiserKindCollapse: "Collapsed",
      organiserSummarySub: "Created {names} · {n} task(s) moved",
      organiserSummarySibling: "Created {names} · {n} task(s) moved",
      organiserSummaryCollapse: "Removed {names} · {n} task(s) returned",
      organiserUndo: "Undo",
      organiserUndoing: "Undoing…",
      organiserUndoFailed: "Could not undo the last organiser change.",
      organiserWhenNow: "just now",
      organiserMinutesAgo: "{n}m ago",
      organiserHoursAgo: "{n}h ago",
      organiserDaysAgo: "{n}d ago",
      organiserRun: "Run organiser now",
      organiserRunning: "Running…",
      organiserRunFailed: "Could not run the organiser.",
      organiserRunNoChange: "Nothing to change right now.",
      organiserHistoryTitle: "Recent changes",
      organiserHistoryUndone: "Undone",
      organiserHistoryStatic: "Only the latest change can be undone",
      organiserRestoredExpertise: "Restored expertise: {items}",
    },
    zh: {
      chartLabel: "组织结构图",
      kindCompany: "公司",
      kindDepartment: "部门",
      kindTeam: "团队",
      kindUnknown: "节点",
      active: "当前",
      untitled: "未命名",
      positionsTitle: "岗位",
      expertiseTitle: "专长",
      agentTitle: "智能体",
      roleTitle: "角色",
      agentNone: "未指定智能体",
      agentMixed: "岗位各不相同",
      agentMissing: "智能体缺失：{id}",
      agentDefault: "部门智能体",
      agentSeat: "岗位智能体",
      agentInherit: "未指定部门智能体（沿用岗位）",
      agentAssign: "指定智能体",
      agentSaveFailed: "无法保存智能体指定。",
      morePositions: "还有 {n} 个",
      teamOne: "{n} 个团队",
      teamMany: "{n} 个团队",
      departmentOne: "{n} 个部门",
      departmentMany: "{n} 个部门",
      positionOne: "{n} 个岗位",
      positionMany: "{n} 个岗位",
      emptyTitle: "组织结构还是空的",
      emptySub: "AI 会在任务完成后自动整理组织结构。",
      organiserTitle: "AI 整理",
      organiserKindSub: "拆分",
      organiserKindSibling: "新建同级部门",
      organiserKindCollapse: "合并取消",
      organiserSummarySub: "创建 {names} · 移动 {n} 个任务",
      organiserSummarySibling: "创建 {names} · 移动 {n} 个任务",
      organiserSummaryCollapse: "移除 {names} · 归还 {n} 个任务",
      organiserUndo: "撤销",
      organiserUndoing: "正在撤销…",
      organiserUndoFailed: "未能撤销上一次整理。",
      organiserWhenNow: "刚刚",
      organiserMinutesAgo: "{n} 分钟前",
      organiserHoursAgo: "{n} 小时前",
      organiserDaysAgo: "{n} 天前",
      organiserRun: "立即整理",
      organiserRunning: "正在整理…",
      organiserRunFailed: "未能运行整理。",
      organiserRunNoChange: "目前没有需要调整的地方。",
      organiserHistoryTitle: "最近变更",
      organiserHistoryUndone: "已撤销",
      organiserHistoryStatic: "仅可撤销最近一次变更",
      organiserRestoredExpertise: "已恢复专长：{items}",
    },
    ko: {
      chartLabel: "조직도",
      kindCompany: "회사",
      kindDepartment: "부서",
      kindTeam: "팀",
      kindUnknown: "노드",
      active: "활성",
      untitled: "이름 없음",
      positionsTitle: "직책",
      expertiseTitle: "전문 분야",
      agentTitle: "에이전트",
      roleTitle: "역할",
      agentNone: "에이전트 없음",
      agentMixed: "좌석마다 다름",
      agentMissing: "없는 에이전트: {id}",
      agentDefault: "부서 에이전트",
      agentSeat: "좌석 에이전트",
      agentInherit: "부서 에이전트 없음 (좌석 설정 따름)",
      agentAssign: "에이전트 지정",
      agentSaveFailed: "에이전트 지정을 저장하지 못했습니다.",
      morePositions: "{n}개 더",
      teamOne: "팀 {n}개",
      teamMany: "팀 {n}개",
      departmentOne: "부서 {n}개",
      departmentMany: "부서 {n}개",
      positionOne: "직책 {n}개",
      positionMany: "직책 {n}개",
      emptyTitle: "조직이 비어 있습니다",
      emptySub: "작업이 완료되면 AI가 조직을 자동으로 정리합니다.",
      organiserTitle: "AI 정리",
      organiserKindSub: "분할",
      organiserKindSibling: "형제 부서",
      organiserKindCollapse: "통합 해제",
      organiserSummarySub: "{names} 생성 · 작업 {n}개 이동",
      organiserSummarySibling: "{names} 생성 · 작업 {n}개 이동",
      organiserSummaryCollapse: "{names} 제거 · 작업 {n}개 반환",
      organiserUndo: "실행 취소",
      organiserUndoing: "취소 중…",
      organiserUndoFailed: "마지막 정리 작업을 취소하지 못했습니다.",
      organiserWhenNow: "방금",
      organiserMinutesAgo: "{n}분 전",
      organiserHoursAgo: "{n}시간 전",
      organiserDaysAgo: "{n}일 전",
      organiserRun: "지금 정리 실행",
      organiserRunning: "정리 중…",
      organiserRunFailed: "정리를 실행하지 못했습니다.",
      organiserRunNoChange: "지금은 변경할 내용이 없습니다.",
      organiserHistoryTitle: "최근 변경",
      organiserHistoryUndone: "취소됨",
      organiserHistoryStatic: "최신 변경만 실행 취소할 수 있습니다",
      organiserRestoredExpertise: "전문 분야 복원: {items}",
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
    sh.innerHTML = '<link rel="stylesheet" href="pet-org-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.orgPanelAPI || null;

    var panel = sh.getElementById("panel");
    var chartEl = sh.getElementById("chart");
    var emptyEl = sh.getElementById("empty");
    var organiserEl = sh.getElementById("organiser");
    var popup = sh.getElementById("popup");

    var state = {
      rawDocument: { version: 1, departments: [], activeDepartmentId: null, sessionFilings: {} },
      nodes: [],
      byId: Object.create(null),
      roots: [],
      personas: [],
      activeId: null,
      selectedId: null,
      rovingId: null,
      overflowing: false,
      booted: false,
      closing: false,
      loading: false,
      heightFrame: null,
      reportedW: 0,
      reportedH: 0,
      scale: 1,
      popupFor: null,
      // The last failed agent edit shown in the popup, keyed by node.
      agentNote: null,
      // The organiser's newest adaptive change (rationale, kind, when), the
      // bounded recent-change history, and the Undo/run request state for its
      // strip below the chart.
      organiser: null,
      organiserHistory: [],
      organiserBusy: false,
      organiserRunning: false,
      organiserError: "",
      organiserNote: "",
    };

    var rootsEl = null;
    var scalerEl = null;
    var hideTimer = null;
    // The node whose popup Escape dismissed: focusing that same box again must
    // not reopen the card until focus leaves it or the pointer enters again.
    var dismissedPopupId = null;
    // Which organiser control the last click came from ("run" / "undo"), so a
    // rebuild that replaces the pressed button can hand focus back to its twin.
    var organiserFocus = null;
    // One org:save in flight; a second pick waits and replaces it as the
    // latest intent, matching the preload's serialised-write contract.
    var savingAgent = false;
    var pendingAgentWrite = null;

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

    // ── Normalization ────────────────────────────────────────────────────────
    // The store validates the document before it is read back, but this panel
    // still holds every field to the shape it paints: a second reader must not
    // trust a file the store never saw.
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
              presetTitle: position.presetTitle,
              personaId: text(position.personaId),
            };
          })
          .filter(function (position) { return position !== null; });
        var node = {
          id: id,
          name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "",
          // The same bilingual preset the renderer's `deptDisplayName` reads.
          presetName: raw.presetName,
          kind: normalizeKind(raw.kind),
          charter: text(raw.charter),
          defaultPersonaId: text(raw.defaultPersonaId),
          expertise: asArray(raw.expertise)
            .filter(function (label) { return typeof label === "string" && label.trim(); })
            .map(function (label) { return label.trim(); }),
          positions: positions,
          parentId: text(raw.parentId) || null,
          children: [],
          order: i,
        };
        nodes.push(node);
        byId[id] = node;
      }

      // A parent that is absent, the node itself, or not in this document is
      // not a parent. This mirrors the store's re-rooting.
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

    function adopt(payload, options) {
      var preserve = !!(options && options.preserve === true);
      var previousSelected = preserve ? state.selectedId : null;
      var previousRoving = preserve ? state.rovingId : null;
      var data = payload && typeof payload === "object" ? payload : {};
      var documentValue = data.document && typeof data.document === "object"
        ? data.document
        : (data.departments ? data : {});
      var departments = asArray(documentValue.departments);
      var prepared = prepare(departments);
      state.rawDocument = documentValue;
      state.nodes = prepared.nodes;
      state.byId = prepared.byId;
      state.roots = prepared.roots;
      state.activeId = text(documentValue.activeDepartmentId) || null;
      state.selectedId = previousSelected && prepared.byId[previousSelected] ? previousSelected : null;
      state.rovingId = previousRoving && prepared.byId[previousRoving] ? previousRoving : null;
      if (!preserve) state.agentNote = null;
    }

    // ── Copy ────────────────────────────────────────────────────────────────
    function kindLabel(kind) {
      var copy = t();
      if (kind === "company") return copy.kindCompany;
      if (kind === "team") return copy.kindTeam;
      if (kind === "department") return copy.kindDepartment;
      return copy.kindUnknown;
    }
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
    function childrenText(node) {
      var count = node.children.length;
      var copy = t();
      if (node.kind === "company") {
        return count === 1
          ? fmt(copy.departmentOne, { n: count })
          : fmt(copy.departmentMany, { n: count });
      }
      return count === 1 ? fmt(copy.teamOne, { n: count }) : fmt(copy.teamMany, { n: count });
    }
    function positionsText(count) {
      return count === 1 ? fmt(t().positionOne, { n: count }) : fmt(t().positionMany, { n: count });
    }

    // ── Agent (persona) resolution ──────────────────────────────────────────
    // Mirrors `departmentAgentPersonaId` in task-agent.ts: the desk's explicit
    // agent first, otherwise the single persona its seats agree on. A mixed
    // roster has no one agent, and no roster resolves to none.
    function findPersona(id) {
      if (!id) return null;
      for (var i = 0; i < state.personas.length; i++) {
        var persona = state.personas[i];
        if (persona && persona.id === id) return persona;
      }
      return null;
    }
    function personaLabel(persona, fallbackId) {
      if (!persona) return fallbackId || "";
      return text(persona.name) || text(persona.presetKey) || text(persona.id) || fallbackId || "";
    }
    function seatPersonaIds(node) {
      var ids = [];
      for (var i = 0; i < node.positions.length; i++) {
        var id = text(node.positions[i].personaId);
        if (id && ids.indexOf(id) === -1) ids.push(id);
      }
      return ids;
    }
    function seatsFor(node, personaId, includeUnbound) {
      var titles = [];
      for (var i = 0; i < node.positions.length; i++) {
        var position = node.positions[i];
        var bound = text(position.personaId);
        if (bound ? bound !== personaId : !includeUnbound) continue;
        titles.push(positionDisplayTitle(position));
      }
      return titles;
    }
    function nodeAgent(node) {
      var direct = text(node.defaultPersonaId);
      var seatIds = seatPersonaIds(node);
      if (direct) {
        var persona = findPersona(direct);
        return {
          source: "default",
          personaId: direct,
          persona: persona,
          missing: !persona,
          seats: seatsFor(node, direct, true),
        };
      }
      if (seatIds.length === 1) {
        var shared = findPersona(seatIds[0]);
        return {
          source: "seat",
          personaId: seatIds[0],
          persona: shared,
          missing: !shared,
          seats: seatsFor(node, seatIds[0], false),
        };
      }
      if (seatIds.length > 1) {
        return { source: "mixed", personaId: "", persona: null, missing: false, seats: [] };
      }
      return { source: "none", personaId: "", persona: null, missing: false, seats: [] };
    }
    function agentNameText(node, agent) {
      if (agent.persona) return personaLabel(agent.persona, agent.personaId);
      if (agent.source === "default" || agent.source === "seat") {
        return fmt(t().agentMissing, { id: agent.personaId });
      }
      if (agent.source === "mixed") return t().agentMixed;
      return t().agentNone;
    }
    function agentRoleText(node, agent) {
      if (agent.seats.length) return agent.seats.join(", ");
      return kindLabel(node.kind);
    }
    function agentSourceText(agent) {
      if (agent.source === "default") return t().agentDefault;
      if (agent.source === "seat") return t().agentSeat;
      return "";
    }
    function agentBoxText(node) {
      var agent = nodeAgent(node);
      if (agent.persona) {
        var role = agent.seats.length
          ? agent.seats[0] + (agent.seats.length > 1 ? " +" + (agent.seats.length - 1) : "")
          : "";
        var name = personaLabel(agent.persona, agent.personaId);
        return role ? name + " · " + role : name;
      }
      return agentNameText(node, agent);
    }

    // ── AI organiser strip ──────────────────────────────────────────────────
    // Main is the only structural writer. Its last adaptive change comes back
    // from `orgPanelAPI.organiserStatus()`; this panel shows the rationale,
    // what was created/removed and when, and offers the one Undo. Every field
    // is shape-checked before it is painted: the strip must never throw on a
    // stale or partial answer.
    function prepareOrganiserRestore(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      var out = {};
      var keys = Object.keys(raw);
      var count = 0;
      for (var i = 0; i < keys.length && count < 50; i++) {
        var deptId = text(keys[i]);
        if (!deptId || deptId.length > 200 || !Array.isArray(raw[keys[i]])) continue;
        var labels = [];
        var seen = {};
        var list = raw[keys[i]];
        for (var j = 0; j < list.length && labels.length < 12; j++) {
          var label = text(list[j]);
          if (!label) continue;
          label = label.slice(0, 40);
          var key = label.toLowerCase();
          if (seen[key]) continue;
          seen[key] = true;
          labels.push(label);
        }
        out[deptId] = labels;
        count += 1;
      }
      return count ? out : null;
    }

    function prepareOrganiserChange(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      var id = text(raw.id).slice(0, 200);
      var kind = raw.kind === "sub" || raw.kind === "sibling" || raw.kind === "collapse" ? raw.kind : "";
      var rationale = text(raw.rationale);
      if (!kind || !rationale) return null;
      if (rationale.length > 600) rationale = rationale.slice(0, 600);
      var createdAt = typeof raw.createdAt === "number" && isFinite(raw.createdAt) && raw.createdAt >= 0
        ? raw.createdAt
        : 0;
      var createdIds = asArray(raw.createdIds)
        .filter(function (id) { return typeof id === "string" && !!id.trim(); })
        .map(function (id) { return id.trim(); })
        .slice(0, 20);
      var removed = asArray(raw.removed)
        .map(function (item) {
          if (!item || typeof item !== "object" || Array.isArray(item)) return null;
          var id = text(item.id);
          if (!id) return null;
          return { id: id, name: text(item.name) || id };
        })
        .filter(function (item) { return item !== null; })
        .slice(0, 20);
      var taskCount = 0;
      if (raw.before && typeof raw.before === "object" && !Array.isArray(raw.before) &&
          Array.isArray(raw.before.tasks)) {
        taskCount = raw.before.tasks.length;
      }
      return {
        id: id,
        kind: kind,
        rationale: rationale,
        createdAt: createdAt,
        createdIds: createdIds,
        removed: removed,
        taskCount: Math.max(0, Math.min(200, taskCount)),
        expertiseRestore: prepareOrganiserRestore(raw.expertiseRestore),
      };
    }

    function prepareOrganiserHistoryEntry(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      var id = text(raw.id).slice(0, 200);
      var kind = raw.kind === "sub" || raw.kind === "sibling" || raw.kind === "collapse" ? raw.kind : "";
      var rationale = text(raw.rationale);
      if (!kind || !rationale) return null;
      if (rationale.length > 600) rationale = rationale.slice(0, 600);
      var createdAt = typeof raw.createdAt === "number" && isFinite(raw.createdAt) && raw.createdAt >= 0
        ? raw.createdAt
        : 0;
      var names = asArray(raw.names)
        .filter(function (name) { return typeof name === "string" && !!name.trim(); })
        .map(function (name) { return name.trim().slice(0, 200); })
        .filter(function (name, index, list) { return list.indexOf(name) === index; })
        .slice(0, 20);
      var taskCount = typeof raw.taskCount === "number" && isFinite(raw.taskCount) && raw.taskCount >= 0
        ? Math.floor(raw.taskCount)
        : 0;
      return {
        id: id,
        kind: kind,
        rationale: rationale,
        createdAt: createdAt,
        names: names,
        taskCount: Math.max(0, Math.min(200, taskCount)),
        expertiseRestore: prepareOrganiserRestore(raw.expertiseRestore),
        undone: raw.undone === true,
      };
    }

    function prepareOrganiser(payload) {
      var data = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
      if (!data) return null;
      var lastChange = prepareOrganiserChange(data.lastChange);
      var rawHistory = data.history;
      if (!Array.isArray(rawHistory) && data.state && typeof data.state === "object" &&
          !Array.isArray(data.state) && Array.isArray(data.state.history)) {
        rawHistory = data.state.history;
      }
      var history = [];
      var list = asArray(rawHistory);
      for (var i = 0; i < list.length && history.length < 5; i++) {
        var entry = prepareOrganiserHistoryEntry(list[i]);
        if (entry) history.push(entry);
      }
      if (!lastChange && history.length === 0) return null;
      return { lastChange: lastChange, history: history };
    }

    function organiserKindText(kind) {
      var copy = t();
      if (kind === "sub") return copy.organiserKindSub;
      if (kind === "sibling") return copy.organiserKindSibling;
      if (kind === "collapse") return copy.organiserKindCollapse;
      return "";
    }

    function organiserWhenText(createdAt) {
      if (!createdAt) return "";
      var diff = Math.max(0, Date.now() - createdAt);
      var copy = t();
      if (diff < 60 * 1000) return copy.organiserWhenNow;
      if (diff < 60 * 60 * 1000) {
        return fmt(copy.organiserMinutesAgo, { n: Math.floor(diff / (60 * 1000)) });
      }
      if (diff < 24 * 60 * 60 * 1000) {
        return fmt(copy.organiserHoursAgo, { n: Math.floor(diff / (60 * 60 * 1000)) });
      }
      if (diff < 7 * 24 * 60 * 60 * 1000) {
        return fmt(copy.organiserDaysAgo, { n: Math.floor(diff / (24 * 60 * 60 * 1000)) });
      }
      try {
        var locale = lang() === "zh" ? "zh-CN" : lang() === "ko" ? "ko-KR" : "en-US";
        return new Date(createdAt).toLocaleDateString(locale, { month: "short", day: "numeric" });
      } catch (err) {
        return "";
      }
    }

    function organiserDetailText(entry) {
      var copy = t();
      var names = [];
      if (Array.isArray(entry.names) && entry.names.length) {
        names = entry.names.slice();
      } else if (entry.kind === "collapse") {
        var removed = asArray(entry.removed);
        for (var i = 0; i < removed.length; i++) names.push(removed[i].name);
      } else {
        var createdIds = asArray(entry.createdIds);
        for (var j = 0; j < createdIds.length; j++) {
          var node = state.byId[createdIds[j]];
          names.push(node ? nodeName(node) : createdIds[j]);
        }
      }
      names = names.filter(function (name, index, list) {
        return !!name && list.indexOf(name) === index;
      });
      if (!names.length) return "";
      if (names.length > 4) {
        names = names.slice(0, 4).concat("+" + (names.length - 4));
      }
      var shown = names.join(", ");
      if (entry.kind === "collapse") {
        return fmt(copy.organiserSummaryCollapse, { names: shown, n: entry.taskCount });
      }
      if (entry.kind === "sibling") {
        return fmt(copy.organiserSummarySibling, { names: shown, n: entry.taskCount });
      }
      return fmt(copy.organiserSummarySub, { names: shown, n: entry.taskCount });
    }

    // Collapse audit: the per-desk expertise returned to surviving origins.
    // Bounded to four desk entries and four labels each, with a +n tail.
    function organiserRestoreText(restore) {
      if (!restore || typeof restore !== "object" || Array.isArray(restore)) return "";
      var ids = Object.keys(restore);
      var parts = [];
      var total = 0;
      for (var i = 0; i < ids.length; i++) {
        var labels = asArray(restore[ids[i]])
          .filter(function (label) { return typeof label === "string" && !!label.trim(); });
        if (!labels.length) continue;
        total += 1;
        if (parts.length >= 4) continue;
        var node = state.byId[ids[i]];
        var name = node ? nodeName(node) : ids[i];
        var shown = labels.slice(0, 4).join(", ");
        if (labels.length > 4) shown += " +" + (labels.length - 4);
        parts.push(name + ": " + shown);
      }
      if (!parts.length) return "";
      if (total > parts.length) parts.push("+" + (total - parts.length));
      return fmt(t().organiserRestoredExpertise, { items: parts.join("; ") });
    }

    function paintOrganiser() {
      if (!organiserEl) return;
      organiserEl.textContent = "";
      var entry = state.organiser;
      var history = state.organiserHistory || [];
      var canRun = !!api && typeof api.organiserRun === "function";
      if (!entry && history.length === 0 && !canRun) {
        organiserEl.hidden = true;
        organiserEl.removeAttribute("aria-label");
        return;
      }
      var copy = t();
      organiserEl.hidden = false;
      organiserEl.setAttribute("aria-label", copy.organiserTitle);

      var body = el("div", "organiser-body");
      var line = el("div", "organiser-line");
      var title = el("span", "organiser-title");
      title.textContent = copy.organiserTitle;
      line.appendChild(title);
      if (entry) {
        var kind = el("span", "organiser-kind");
        kind.dataset.kind = entry.kind;
        kind.textContent = organiserKindText(entry.kind);
        line.appendChild(kind);
        var when = el("span", "organiser-when");
        when.textContent = organiserWhenText(entry.createdAt);
        line.appendChild(when);
      }
      body.appendChild(line);

      if (entry) {
        var rationale = el("div", "organiser-rationale");
        rationale.textContent = entry.rationale;
        body.appendChild(rationale);

        var detail = el("div", "organiser-detail");
        detail.textContent = organiserDetailText(entry);
        body.appendChild(detail);

        var restored = organiserRestoreText(entry.expertiseRestore);
        if (restored) {
          var restoredEl = el("div", "organiser-detail organiser-restored");
          restoredEl.textContent = restored;
          body.appendChild(restoredEl);
        }
      }

      if (state.organiserError) {
        var status = el("div", "organiser-status is-error");
        status.textContent = state.organiserError;
        body.appendChild(status);
      }
      if (state.organiserNote) {
        var note = el("div", "organiser-status");
        note.textContent = state.organiserNote;
        body.appendChild(note);
      }

      // Only the newest structural change has a full Undo record in main, so
      // only its history row is undoable. When that row is in the list the
      // Undo lives on the row itself; older rows are plain, non-interactive
      // log lines (with a hint) and never pretend to be clickable.
      var canUndo = !!entry && !!api && typeof api.organiserUndo === "function";
      var undoableRowId = "";
      if (canUndo && entry.id) {
        for (var u = 0; u < history.length; u++) {
          if (history[u].id === entry.id && !history[u].undone) {
            undoableRowId = entry.id;
            break;
          }
        }
      }

      if (history.length) {
        var historyEl = el("div", "organiser-history");
        var historyTitle = el("div", "organiser-history-title");
        historyTitle.textContent = copy.organiserHistoryTitle;
        historyEl.appendChild(historyTitle);
        for (var i = 0; i < history.length; i++) {
          var item = history[i];
          var isUndoable = !!undoableRowId && item.id === undoableRowId;
          var row = el(
            "div",
            "organiser-history-item" + (item.undone ? " is-undone" : "") +
              (isUndoable ? " is-undoable" : " is-static"),
          );
          if (!isUndoable && !item.undone) row.title = copy.organiserHistoryStatic;
          var rowLine = el("div", "organiser-history-line");
          var itemKind = el("span", "organiser-kind");
          itemKind.dataset.kind = item.kind;
          itemKind.textContent = organiserKindText(item.kind);
          rowLine.appendChild(itemKind);
          if (item.undone) {
            var undone = el("span", "organiser-history-undone");
            undone.textContent = copy.organiserHistoryUndone;
            rowLine.appendChild(undone);
          }
          var itemWhen = el("span", "organiser-when");
          itemWhen.textContent = organiserWhenText(item.createdAt);
          rowLine.appendChild(itemWhen);
          if (isUndoable) {
            var rowUndo = document.createElement("button");
            rowUndo.type = "button";
            rowUndo.className = "organiser-undo organiser-history-undo";
            rowUndo.textContent = state.organiserBusy ? copy.organiserUndoing : copy.organiserUndo;
            rowUndo.title = copy.organiserUndo;
            rowUndo.setAttribute("aria-label", copy.organiserUndo + ": " + item.rationale);
            rowUndo.disabled = state.organiserBusy || state.organiserRunning;
            rowUndo.addEventListener("click", function (event) {
              event.preventDefault();
              event.stopPropagation();
              requestOrganiserUndo();
            });
            rowLine.appendChild(rowUndo);
          }
          row.appendChild(rowLine);
          var itemRationale = el("div", "organiser-history-rationale");
          itemRationale.textContent = item.rationale;
          row.appendChild(itemRationale);
          var itemDetail = organiserDetailText(item);
          if (itemDetail) {
            var itemDetailEl = el("div", "organiser-history-detail");
            itemDetailEl.textContent = itemDetail;
            row.appendChild(itemDetailEl);
          }
          var itemRestored = organiserRestoreText(item.expertiseRestore);
          if (itemRestored) {
            var itemRestoredEl = el("div", "organiser-history-detail organiser-restored");
            itemRestoredEl.textContent = itemRestored;
            row.appendChild(itemRestoredEl);
          }
          historyEl.appendChild(row);
        }
        body.appendChild(historyEl);
      }
      organiserEl.appendChild(body);

      var actions = el("div", "organiser-actions");
      if (entry && !undoableRowId) {
        var undo = document.createElement("button");
        undo.type = "button";
        undo.className = "organiser-undo";
        undo.textContent = state.organiserBusy ? copy.organiserUndoing : copy.organiserUndo;
        undo.title = copy.organiserUndo;
        undo.setAttribute("aria-label", copy.organiserUndo + ": " + entry.rationale);
        undo.disabled = state.organiserBusy || state.organiserRunning || !canUndo;
        undo.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          requestOrganiserUndo();
        });
        actions.appendChild(undo);
      }
      if (canRun) {
        var run = document.createElement("button");
        run.type = "button";
        run.className = "organiser-run";
        run.textContent = state.organiserRunning ? copy.organiserRunning : copy.organiserRun;
        run.title = copy.organiserRun;
        run.setAttribute("aria-label", copy.organiserRun);
        run.disabled = state.organiserRunning || state.organiserBusy;
        run.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          requestOrganiserRun();
        });
        actions.appendChild(run);
      }
      if (actions.children.length) organiserEl.appendChild(actions);
      restoreOrganiserFocus();
    }

    // Keep the keyboard on the organiser strip across the rebuilds an action
    // causes (busy paint, result paint, reloaded tree). While a request is in
    // flight both buttons are disabled, so focus rests on the strip itself; once
    // the answer lands, focus returns to the twin of the pressed control, or to
    // the remaining Run action when an Undo removed its own button.
    function restoreOrganiserFocus() {
      if (!organiserFocus || state.closing) return;
      if (state.organiserBusy || state.organiserRunning) {
        try { organiserEl.focus({ preventScroll: true }); } catch (err) {
          try { organiserEl.focus(); } catch (err2) { /* gone */ }
        }
        return;
      }
      var want = organiserFocus;
      organiserFocus = null;
      var target = null;
      if (want === "run") {
        target = organiserEl.querySelector(".organiser-run");
      } else {
        target = organiserEl.querySelector(".organiser-history-undo") ||
          organiserEl.querySelector(".organiser-actions .organiser-undo");
        if (!target || target.disabled) target = organiserEl.querySelector(".organiser-run");
      }
      if (target && target.disabled) target = null;
      if (target) {
        try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); }
        return;
      }
      try { organiserEl.focus({ preventScroll: true }); } catch (err) {
        try { organiserEl.focus(); } catch (err2) { /* gone */ }
      }
    }

    function requestOrganiserUndo() {
      if (state.organiserBusy || state.organiserRunning || !state.organiser) return;
      if (!api || typeof api.organiserUndo !== "function") return;
      organiserFocus = "undo";
      state.organiserBusy = true;
      state.organiserError = "";
      state.organiserNote = "";
      paintOrganiser();
      reportSize();
      var pending;
      try {
        pending = api.organiserUndo();
      } catch (err) {
        pending = Promise.reject(err);
      }
      Promise.resolve(pending).then(function (result) {
        state.organiserBusy = false;
        if (state.closing) return;
        if (!result || result.ok !== true) {
          state.organiserError = t().organiserUndoFailed;
          paintOrganiser();
          reportSize();
          return;
        }
        state.organiserError = "";
        reload();
      }).catch(function () {
        state.organiserBusy = false;
        if (state.closing) return;
        state.organiserError = t().organiserUndoFailed;
        paintOrganiser();
        reportSize();
      });
    }

    function requestOrganiserRun() {
      if (state.organiserRunning || state.organiserBusy) return;
      if (!api || typeof api.organiserRun !== "function") return;
      organiserFocus = "run";
      state.organiserRunning = true;
      state.organiserError = "";
      state.organiserNote = "";
      paintOrganiser();
      reportSize();
      var pending;
      try {
        pending = api.organiserRun();
      } catch (err) {
        pending = Promise.reject(err);
      }
      Promise.resolve(pending).then(function (result) {
        state.organiserRunning = false;
        if (state.closing) return;
        if (!result || typeof result !== "object" || result.status === "write-failed") {
          state.organiserError = t().organiserRunFailed;
          paintOrganiser();
          reportSize();
          return;
        }
        if (result.status === "nothing" || result.status === "daily-skip") {
          state.organiserNote = t().organiserRunNoChange;
        } else {
          state.organiserNote = "";
        }
        // Repaint the tree and the organiser strip from what main wrote.
        reload();
      }).catch(function () {
        state.organiserRunning = false;
        if (state.closing) return;
        state.organiserError = t().organiserRunFailed;
        paintOrganiser();
        reportSize();
      });
    }

    // ── Chart ───────────────────────────────────────────────────────────────
    // A classic org chart: a row of boxes per level, an elbow connector from
    // each parent down to its children's shared horizontal bus. The tree is
    // laid out as nested flex columns; a subtree is a node box stacked over
    // its children's row, and the parent's box is centred over that row by
    // the column's own width. That gives a real chart without absolute pixel
    // positions, so it reflows with the boxes.
    //
    // Every node is painted expanded: the surface's job is to show the whole
    // tree at once, not to be a browser.
    function makeBox(node, isFirst) {
      var copy = t();
      var wrap = document.createElement("div");
      wrap.className = "chart-node";
      wrap.dataset.id = node.id;
      wrap.dataset.kind = node.kind;
      if (node.children.length) wrap.classList.add("has-children", "is-open");
      if (node.id === state.selectedId) wrap.classList.add("is-selected");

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
      var boxAgent = nodeAgent(node);
      var agentText = agentBoxText(node);
      var aria = kindLabel(node.kind) + ": " + nameText + ", " + copy.agentTitle + ": " + agentText;
      if (node.id === state.activeId) aria += ", " + copy.active;
      box.setAttribute("aria-label", aria);
      box.title = nameText + " — " + agentText;
      if (node.id === state.activeId) {
        box.classList.add("is-current");
        box.setAttribute("aria-current", "true");
      }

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

      var agentEl = document.createElement("span");
      agentEl.className = "box-agent" + (boxAgent.persona ? "" : " is-empty");
      agentEl.textContent = agentText;
      box.appendChild(agentEl);

      box.addEventListener("click", function (event) {
        event.preventDefault();
        selectNode(node.id);
      });
      box.addEventListener("focus", function () {
        if (state.rovingId !== node.id) {
          state.rovingId = node.id;
          var previous = chartEl.querySelectorAll('.box[tabindex="0"]');
          for (var i = 0; i < previous.length; i++) {
            if (previous[i] !== box) previous[i].tabIndex = -1;
          }
          box.tabIndex = 0;
        }
        // Escape dismisses the card for this node until focus leaves it; any
        // other node's focus clears the dismissal and shows its own card.
        if (dismissedPopupId === node.id) return;
        dismissedPopupId = null;
        showPopup(node, box);
      });
      box.addEventListener("blur", function () {
        if (dismissedPopupId === node.id) dismissedPopupId = null;
        hidePopupSoon();
      });
      box.addEventListener("mouseenter", function () {
        dismissedPopupId = null;
        showPopup(node, box);
      });
      box.addEventListener("mouseleave", hidePopupSoon);
      box.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          selectNode(node.id);
        }
      });
      wrap.appendChild(box);

      return wrap;
    }

    function makeColumn(node, isFirst) {
      var column = document.createElement("div");
      column.className = "chart-column";
      column.appendChild(makeBox(node, isFirst));
      if (node.children.length) {
        var row = document.createElement("div");
        row.className = "chart-row";
        for (var i = 0; i < node.children.length; i++) {
          row.appendChild(makeColumn(node.children[i], false));
        }
        column.appendChild(row);
      }
      return column;
    }

    function paint() {
      hidePopupNow();
      dismissedPopupId = null;
      chartEl.textContent = "";
      emptyEl.textContent = "";
      rootsEl = null;
      scalerEl = null;
      chartEl.setAttribute("aria-label", t().chartLabel);
      panel.setAttribute("aria-label", t().chartLabel);
      paintOrganiser();

      if (!state.nodes.length) {
        chartEl.hidden = true;
        emptyEl.hidden = false;
        var title = document.createElement("span");
        title.className = "empty-title";
        title.textContent = t().emptyTitle;
        var sub = document.createElement("span");
        sub.className = "empty-sub";
        sub.textContent = t().emptySub;
        emptyEl.appendChild(title);
        emptyEl.appendChild(sub);
        finishPaint();
        return;
      }

      chartEl.hidden = false;
      emptyEl.hidden = true;
      var roots = document.createElement("div");
      roots.className = "chart-roots";
      for (var i = 0; i < state.roots.length; i++) {
        roots.appendChild(makeColumn(state.roots[i], i === 0));
      }
      scalerEl = document.createElement("div");
      scalerEl.className = "chart-scale";
      scalerEl.appendChild(roots);
      chartEl.appendChild(scalerEl);
      rootsEl = roots;

      if (!chartEl.querySelector('.box[tabindex="0"]')) {
        state.rovingId = null;
        var first = chartEl.querySelector(".box");
        if (first) first.tabIndex = 0;
      }

      finishPaint();
    }

    function finishPaint() {
      fitChart();
      // Measured after the first frame so the browser has laid the tree out;
      // a synchronously measured report would include the pre-font box widths.
      // The page reveals the window on that report, so this is also the reveal.
      requestAnimationFrame(function () {
        reportSize();
        if (!state.booted) {
          state.booted = true;
          panel.classList.add("visible");
          focusPanel();
        }
      });
    }

    // Scale the natural chart into the chart viewport. The window is sized to
    // the natural size first (reportSize), so this second pass only matters
    // when the tree exceeds the window ceiling or the window was clamped.
    function fitChart() {
      if (!rootsEl || !scalerEl) return;
      var pad = paddingOf(chartEl);
      var natW = rootsEl.offsetWidth;
      var natH = rootsEl.offsetHeight;
      if (!natW || !natH) return;
      var availW = Math.max(1, chartEl.clientWidth - pad.x);
      var availH = Math.max(1, chartEl.clientHeight - pad.y);
      var scale = Math.min(1, availW / natW, availH / natH);
      if (scale < MIN_SCALE) scale = MIN_SCALE;
      scale = Math.round(scale * 1000) / 1000;
      state.scale = scale;
      rootsEl.style.transform = scale < 0.999 ? "scale(" + scale + ")" : "";
      scalerEl.style.width = Math.round(natW * scale) + "px";
      scalerEl.style.height = Math.round(natH * scale) + "px";
      // The scale floor was reached and the tree is still too big for the
      // window: fall back to scrolling. On the transition into overflow,
      // centre on the root rather than opening at the top-left corner, where
      // a wide tree's company box would be far off-screen.
      var overflow = chartEl.scrollWidth > chartEl.clientWidth + 1 ||
        chartEl.scrollHeight > chartEl.clientHeight + 1;
      if (overflow && !state.overflowing) {
        requestAnimationFrame(function () {
          chartEl.scrollLeft = Math.max(0, Math.round((chartEl.scrollWidth - chartEl.clientWidth) / 2));
          chartEl.scrollTop = Math.max(0, Math.round((chartEl.scrollHeight - chartEl.clientHeight) / 2));
        });
      }
      state.overflowing = overflow;
    }

    function paddingOf(el) {
      var style;
      try { style = getComputedStyle(el); } catch (err) { style = null; }
      if (!style) return { x: 0, y: 0 };
      return {
        x: (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0),
        y: (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0),
      };
    }

    // The natural size the window should take: the full tree plus the chart's
    // own breathing room. Measured from the painted roots, not the clipped
    // viewport, so a shrunken window does not shrink the request.
    function naturalSize() {
      if (!rootsEl) return null;
      var pad = paddingOf(chartEl);
      var organiserHeight = organiserEl && !organiserEl.hidden ? organiserEl.offsetHeight : 0;
      return {
        w: Math.ceil(rootsEl.offsetWidth + pad.x),
        h: Math.ceil(rootsEl.offsetHeight + pad.y + organiserHeight),
      };
    }

    function reportSize() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var natural = naturalSize();
        var organiserHeight = organiserEl && !organiserEl.hidden ? organiserEl.offsetHeight : 0;
        var w = natural ? natural.w : 640;
        var h = natural ? natural.h : 440 + organiserHeight;
        if (w === state.reportedW && h === state.reportedH) return;
        state.reportedW = w;
        state.reportedH = h;
        // The page's reportHeight takes (height, width) and adds the shell's
        // chrome only for surfaces that have any. The org surface has none.
        hostOptions.reportHeight(h, w);
      });
    }

    // ── Selection & focus ───────────────────────────────────────────────────
    function cssEscape(value) {
      if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    function boxById(id) {
      if (!id) return null;
      return chartEl.querySelector('.box[data-id="' + cssEscape(id) + '"]');
    }

    function focusNodeById(id) {
      var box = boxById(id);
      if (!box) return false;
      try { box.focus({ preventScroll: true }); } catch (err) { return false; }
      return true;
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }

    function selectNode(id) {
      if (!state.byId[id]) return;
      var changed = state.selectedId !== id;
      state.selectedId = id;
      dismissedPopupId = null;
      // Repaint only the selected outline, then put focus back on the box the
      // user chose. A full repaint would be simpler but would drop the hover
      // state and the focus ring for a moment.
      var wraps = chartEl.querySelectorAll(".chart-node");
      for (var i = 0; i < wraps.length; i++) {
        wraps[i].classList.toggle("is-selected", wraps[i].dataset.id === id);
      }
      if (changed) focusNodeById(id);
      // Selecting a node is not a reason to lose its card: the popup carries
      // the agent picker, and a click (or Enter) on an already-focused box does
      // not fire focus again, so show it here rather than relying on the event.
      var node = state.byId[id];
      var box = boxById(id);
      if (node && box) showPopup(node, box);
    }

    // ── Hover popup ─────────────────────────────────────────────────────────
    // A read-only card near the node. It is pointer-events:none, so the pointer
    // never needs to travel into it; leaving the node starts a short grace
    // timer so slipping from one box to its neighbour does not flicker.
    function el(tagName, className) {
      var node = document.createElement(tagName);
      if (className) node.className = className;
      return node;
    }

    function clearHideTimer() {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    }

    function hidePopupNow() {
      clearHideTimer();
      state.popupFor = null;
      if (popup) popup.hidden = true;
    }

    function hidePopupSoon() {
      clearHideTimer();
      hideTimer = setTimeout(function () {
        hideTimer = null;
        // The popup carries a persona picker, so the pointer or keyboard focus
        // may be inside it: that is a visit, not a leave.
        if (popup && !popup.hidden) {
          var hovered = false;
          try { hovered = popup.matches(":hover"); } catch (err) { hovered = false; }
          var activeEl = sh.activeElement;
          if (hovered || (activeEl && popup.contains(activeEl))) return;
        }
        state.popupFor = null;
        popup.hidden = true;
      }, POPUP_HIDE_DELAY);
    }

    function appendOption(select, value, label) {
      var option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }

    // ── Agent assignment (narrow org:save write) ────────────────────────────
    // Only the target node's `defaultPersonaId` changes; every other field
    // (unknown fields included) is passed through untouched and the main-side
    // store validates the whole document before it reaches disk.
    function cloneDocumentWithAgent(nodeId, personaId) {
      var source = state.rawDocument;
      if (!source || typeof source !== "object" || Array.isArray(source)) return null;
      var clone = {};
      for (var key in source) {
        if (Object.prototype.hasOwnProperty.call(source, key)) clone[key] = source[key];
      }
      var changed = false;
      var departments = asArray(source.departments).map(function (raw) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.id !== nodeId) return raw;
        var next = {};
        for (var field in raw) {
          if (Object.prototype.hasOwnProperty.call(raw, field)) next[field] = raw[field];
        }
        if (personaId) next.defaultPersonaId = personaId;
        else delete next.defaultPersonaId;
        changed = true;
        return next;
      });
      if (!changed) return null;
      clone.departments = departments;
      return clone;
    }

    function requestAgentAssign(nodeId, personaId) {
      if (!api || typeof api.save !== "function") return;
      var cleanId = typeof personaId === "string" ? personaId.trim() : "";
      // Only clearing or a persona from the loaded catalogue may be persisted.
      if (cleanId && !findPersona(cleanId)) return;
      pendingAgentWrite = { nodeId: nodeId, personaId: cleanId };
      flushAgentWrite();
    }

    function showAgentFailure(nodeId, message) {
      state.agentNote = { nodeId: nodeId, error: true, text: message };
      var node = state.byId[nodeId];
      if (node && state.popupFor === nodeId && popup && !popup.hidden) {
        fillPopup(node);
        var box = boxById(nodeId);
        if (box) showPopup(node, box);
        // Rebuilding the card replaced the focused picker; hand focus back to
        // the control the user just changed so keyboard flow stays anchored.
        var select = popup.querySelector(".popup-agent-select");
        if (select) {
          try { select.focus({ preventScroll: true }); } catch (err) { select.focus(); }
        }
      }
    }

    function flushAgentWrite() {
      if (savingAgent || !pendingAgentWrite || state.closing) return;
      var job = pendingAgentWrite;
      pendingAgentWrite = null;
      var node = state.byId[job.nodeId];
      if (!node) {
        if (pendingAgentWrite) flushAgentWrite();
        return;
      }
      var currentDefault = text(node.defaultPersonaId);
      if (job.personaId === currentDefault || (job.personaId && !findPersona(job.personaId))) {
        if (pendingAgentWrite) flushAgentWrite();
        return;
      }
      var next = cloneDocumentWithAgent(job.nodeId, job.personaId);
      if (!next) {
        if (pendingAgentWrite) flushAgentWrite();
        return;
      }
      savingAgent = true;
      state.agentNote = null;
      var request;
      try {
        request = api.save(next);
      } catch (err) {
        request = Promise.reject(err);
      }
      Promise.resolve(request).then(function (result) {
        savingAgent = false;
        if (state.closing) return;
        if (!result || result.ok !== true) {
          showAgentFailure(job.nodeId, t().agentSaveFailed);
        } else {
          state.agentNote = null;
          state.selectedId = job.nodeId;
          adopt({ document: result.document || next }, { preserve: true });
          paint();
          var box = boxById(job.nodeId);
          if (box) {
            focusNodeById(job.nodeId);
            var updated = state.byId[job.nodeId];
            if (updated) showPopup(updated, box);
          }
        }
        if (pendingAgentWrite) flushAgentWrite();
      }).catch(function () {
        savingAgent = false;
        if (state.closing) return;
        showAgentFailure(job.nodeId, t().agentSaveFailed);
        if (pendingAgentWrite) flushAgentWrite();
      });
    }

    function fillPopup(node) {
      var copy = t();
      popup.textContent = "";

      var head = el("div", "popup-head");
      var dot = el("span", "kind-dot");
      dot.dataset.kind = node.kind;
      dot.setAttribute("aria-hidden", "true");
      head.appendChild(dot);
      var kind = el("span", "popup-kind");
      kind.textContent = kindLabel(node.kind);
      head.appendChild(kind);
      if (node.id === state.activeId) {
        var active = el("span", "popup-active");
        active.textContent = copy.active;
        head.appendChild(active);
      }
      popup.appendChild(head);

      var name = el("div", "popup-name");
      name.textContent = nodeName(node);
      popup.appendChild(name);

      var stats = el("div", "popup-stats");
      stats.textContent = [childrenText(node), positionsText(node.positions.length)].join(" · ");
      popup.appendChild(stats);

      var agent = nodeAgent(node);
      var agentHead = el("div", "popup-label");
      agentHead.textContent = copy.agentTitle;
      popup.appendChild(agentHead);
      var agentName = el("div", "popup-agent" + (agent.persona ? "" : " is-empty"));
      agentName.textContent = agent.persona
        ? personaLabel(agent.persona, agent.personaId)
        : agentNameText(node, agent);
      popup.appendChild(agentName);
      var agentRole = el("div", "popup-agent-role");
      var roleParts = [];
      var sourceText = agentSourceText(agent);
      if (sourceText) roleParts.push(sourceText);
      roleParts.push(copy.roleTitle + ": " + agentRoleText(node, agent));
      agentRole.textContent = roleParts.join(" · ");
      popup.appendChild(agentRole);

      if (api && typeof api.save === "function") {
        var select = document.createElement("select");
        select.className = "popup-agent-select";
        select.setAttribute("aria-label", copy.agentAssign + ": " + nodeName(node));
        select.title = copy.agentAssign;
        appendOption(select, "", copy.agentInherit);
        var seenPersona = Object.create(null);
        for (var pi = 0; pi < state.personas.length; pi++) {
          var persona = state.personas[pi];
          if (!persona || seenPersona[persona.id]) continue;
          seenPersona[persona.id] = true;
          appendOption(select, persona.id, personaLabel(persona, persona.id));
        }
        var currentDefault = text(node.defaultPersonaId);
        if (currentDefault && !seenPersona[currentDefault]) {
          appendOption(select, currentDefault, fmt(copy.agentMissing, { id: currentDefault }));
        }
        select.value = currentDefault || "";
        select.addEventListener("change", function (event) {
          event.stopPropagation();
          requestAgentAssign(node.id, select.value);
        });
        popup.appendChild(select);
        if (state.agentNote && state.agentNote.nodeId === node.id) {
          var status = el("div", "popup-status" + (state.agentNote.error ? " is-error" : ""));
          status.textContent = state.agentNote.text;
          popup.appendChild(status);
        }
      }

      if (node.charter) {
        var charter = el("p", "popup-charter");
        charter.textContent = node.charter;
        popup.appendChild(charter);
      }

      if (node.expertise.length) {
        var expertiseHead = el("div", "popup-label");
        expertiseHead.textContent = copy.expertiseTitle;
        popup.appendChild(expertiseHead);
        var chips = el("ul", "popup-chips");
        for (var x = 0; x < node.expertise.length; x++) {
          var chip = el("li", "popup-chip");
          chip.textContent = node.expertise[x];
          chips.appendChild(chip);
        }
        popup.appendChild(chips);
      }

      if (node.positions.length) {
        var positionsHead = el("div", "popup-label");
        positionsHead.textContent = copy.positionsTitle;
        popup.appendChild(positionsHead);
        var list = el("ul", "popup-positions");
        var shown = Math.min(node.positions.length, MAX_POSITIONS);
        for (var p = 0; p < shown; p++) {
          var item = el("li", "popup-position");
          item.textContent = positionDisplayTitle(node.positions[p]);
          list.appendChild(item);
        }
        popup.appendChild(list);
        if (node.positions.length > shown) {
          var more = el("div", "popup-more");
          more.textContent = fmt(copy.morePositions, { n: node.positions.length - shown });
          popup.appendChild(more);
        }
      }
    }

    function showPopup(node, box) {
      clearHideTimer();
      if (state.popupFor !== node.id || popup.hidden) fillPopup(node);
      state.popupFor = node.id;
      popup.hidden = false;
      // Measure hidden-but-rendered, then place. The card prefers to hang
      // below its node; when there is no room it flips above, and it is always
      // clamped inside the panel so it can never hang off the window.
      popup.style.visibility = "hidden";
      var panelRect = panel.getBoundingClientRect();
      var boxRect = box.getBoundingClientRect();
      var pw = popup.offsetWidth;
      var ph = popup.offsetHeight;
      var margin = 10;
      var gap = 9;
      var x = boxRect.left + boxRect.width / 2 - pw / 2 - panelRect.left;
      x = clamp(x, margin, Math.max(margin, panelRect.width - pw - margin));
      var y = boxRect.bottom - panelRect.top + gap;
      if (y + ph > panelRect.height - margin) {
        y = boxRect.top - panelRect.top - gap - ph;
      }
      y = clamp(y, margin, Math.max(margin, panelRect.height - ph - margin));
      popup.style.left = Math.round(x) + "px";
      popup.style.top = Math.round(y) + "px";
      popup.style.visibility = "";
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value));
    }

    // ── Keyboard navigation ─────────────────────────────────────────────────
    // Arrows move spatially across the fully painted tree: left/right walk
    // siblings, up climbs to the parent, down drops to the first child. The
    // chart has no detail view to fall into.
    function siblingsOf(node) {
      if (node.parentId && state.byId[node.parentId]) {
        return state.byId[node.parentId].children;
      }
      return state.roots;
    }

    function spatialTarget(node, key) {
      if (key === "ArrowUp") {
        return node.parentId && state.byId[node.parentId] ? node.parentId : null;
      }
      if (key === "ArrowDown") {
        return node.children.length ? node.children[0].id : null;
      }
      var siblings = siblingsOf(node);
      var index = siblings.indexOf(node);
      if (key === "ArrowLeft") return index > 0 ? siblings[index - 1].id : null;
      if (key === "ArrowRight") return index >= 0 && index < siblings.length - 1
        ? siblings[index + 1].id
        : null;
      return null;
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

    function onShadowKeyDown(event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (isEditable(event.target)) return;
      if (event.key === "Escape") return; // the page shell closes the window

      if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
          event.key === "ArrowLeft" || event.key === "ArrowRight") {
        var active = sh.activeElement && sh.activeElement.classList &&
          sh.activeElement.classList.contains("box") ? sh.activeElement : null;
        if (!active) return;
        var node = state.byId[active.dataset.id];
        if (!node) return;
        event.preventDefault();
        event.stopPropagation();
        var target = spatialTarget(node, event.key);
        if (target) focusNodeById(target);
        return;
      }

      if ((event.key === "Enter" || event.key === " ") &&
          !event.ctrlKey && !event.metaKey && !event.altKey) {
        var focused = sh.activeElement;
        if (focused && focused.classList && focused.classList.contains("box")) {
          event.preventDefault();
          event.stopPropagation();
          selectNode(focused.dataset.id);
        }
      }
    }
    sh.addEventListener("keydown", onShadowKeyDown);

    // ── Loading ──────────────────────────────────────────────────────────────
    function normalizePersonas(rows) {
      var out = [];
      var seen = Object.create(null);
      var list = asArray(rows);
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        var id = text(row.id);
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, name: text(row.name), presetKey: text(row.presetKey) });
      }
      return out;
    }

    function loadPersonas() {
      if (!api || typeof api.personas !== "function") return Promise.resolve([]);
      var pending;
      try { pending = api.personas(); } catch (err) { pending = Promise.resolve([]); }
      return Promise.resolve(pending).then(normalizePersonas).catch(function () { return []; });
    }

    function loadOrganiser() {
      if (!api || typeof api.organiserStatus !== "function") return Promise.resolve(null);
      var pending;
      try { pending = api.organiserStatus(); } catch (err) { pending = Promise.resolve(null); }
      return Promise.resolve(pending)
        .then(function (answer) { return prepareOrganiser(answer); })
        .catch(function () { return null; });
    }

    function reload() {
      if (state.closing) return;
      if (!api || typeof api.load !== "function") {
        state.personas = [];
        state.organiser = null;
        state.organiserHistory = [];
        state.organiserError = "";
        state.organiserNote = "";
        adopt(null);
        paint();
        return;
      }
      state.loading = true;
      var loadDocument;
      try { loadDocument = Promise.resolve(api.load()); } catch (err) { loadDocument = Promise.reject(err); }
      Promise.all([loadDocument, loadPersonas(), loadOrganiser()]).then(function (answers) {
        if (state.closing) return;
        state.loading = false;
        state.personas = answers[1] || [];
        var organiser = answers[2] || null;
        state.organiser = organiser ? organiser.lastChange : null;
        state.organiserHistory = organiser ? organiser.history : [];
        adopt(answers[0]);
        paint();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        state.personas = [];
        state.organiser = null;
        state.organiserHistory = [];
        adopt(null);
        paint();
      });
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
      organiserFocus = null;
      dismissedPopupId = null;
      pendingAgentWrite = null;
      hidePopupNow();
      window.removeEventListener("resize", onResize);
      try { sh.removeEventListener("keydown", onShadowKeyDown); } catch (err) { /* gone */ }
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    // ── Resize ───────────────────────────────────────────────────────────────
    function onResize() {
      fitChart();
      reportSize();
    }
    window.addEventListener("resize", onResize);

    // Any scroll (the scaled-down fallback) hides the popup: it is anchored to
    // a node that has just moved out from under it.
    chartEl.addEventListener("scroll", hidePopupNow, { passive: true });

    // The popup is interactive (its agent picker lives there): keep it open
    // while the pointer or keyboard focus is inside it, and let Escape close
    // only the card instead of the whole surface.
    popup.addEventListener("mouseenter", clearHideTimer);
    popup.addEventListener("mouseleave", hidePopupSoon);
    popup.addEventListener("focusin", clearHideTimer);
    popup.addEventListener("focusout", function (event) {
      if (!event.relatedTarget || !popup.contains(event.relatedTarget)) hidePopupSoon();
    });
    popup.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      var nodeId = state.popupFor;
      // Remember the node before returning focus to it: focusing the box fires
      // its focus handler, which must not reopen the card Escape just closed.
      dismissedPopupId = nodeId;
      hidePopupNow();
      if (nodeId) focusNodeById(nodeId);
    });

    // ── Boot ────────────────────────────────────────────────────────────────
    var startTimer = null;
    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      reload();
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

  window.PetOrgPanel = {
    available: true,
    mount: mount,
  };
})();