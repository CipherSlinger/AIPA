/**
 * pet-org-panel.js — the read-only organisation view, a pet surface.
 *
 * The org tree (company → department → team) now lives in the main process
 * (`org-store.ts`, `org-chart.json`). This module is the pet's read-only window
 * onto that document. It exposes a tree with counts, a search that keeps
 * matched nodes' ancestors visible, and a detail view for one node (kind,
 * name, directory, positions, teams).
 *
 * It cannot write. The preload bridge exposes `org:load` (and the page's
 * `open-aipa` hand-off) only: `org:save` and `org:setActive` are deliberately
 * absent, because a whole-document save from a second writer would clobber the
 * renderer's edits. There is no add, rename, delete, hire, reorder or drag in
 * this panel. The footer says where editing lives: "在 AIPA 中编辑组织结构".
 *
 * A hand-edited file must not be able to break the view: a dangling parent is
 * re-rooted (the store already does this), a cycle is broken at the renderer
 * too, duplicate names stay two distinct rows keyed by id, an empty tree is a
 * quiet empty state, and a large tree scrolls inside the plate's width.
 *
 * It follows the other guests: a shadow tree, the surface tokens, `data-mode`
 * for light/dark, `hostOptions.reportHeight` for the window, and
 * `hostOptions.close` (Escape / the row's close) to leave.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Organisation">
    <header class="head">
      <span class="eyebrow" id="eyebrow">ORG</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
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
    <div class="body" id="body">
      <div class="list" id="list" role="tree" aria-label="Organisation tree"></div>
      <div class="empty" id="empty" hidden></div>
      <div class="detail" id="detail" hidden></div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote"></span>
      <button class="ghost" id="editBtn" type="button">Edit org in AIPA</button>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "ORG",
      scope: "COMPANY",
      searchPlaceholder: "Search the organisation",
      searchLabel: "Search the organisation",
      clearSearch: "Clear search",
      readOnly: "Read-only \u00b7 edit in AIPA",
      edit: "Edit org in AIPA",
      back: "Back",
      kindCompany: "COMPANY",
      kindDepartment: "DEPARTMENT",
      kindTeam: "TEAM",
      active: "ACTIVE",
      untitled: "Untitled",
      teamsTitle: "TEAMS",
      departmentsTitle: "DEPARTMENTS",
      positionsTitle: "POSITIONS",
      directoryLabel: "DIRECTORY",
      noTeams: "No teams under this node.",
      noPositions: "No positions defined.",
      noBrief: "No brief.",
      emptyTitle: "The org is empty",
      emptySub: "Open AIPA to build the org.",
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
      editFailed: "Could not open AIPA. Try again.",
      kindUnknown: "NODE",
    },
    zh: {
      eyebrow: "组织结构",
      scope: "公司",
      searchPlaceholder: "搜索组织结构",
      searchLabel: "搜索组织结构",
      clearSearch: "清除搜索",
      readOnly: "只读 \u00b7 在 AIPA 中编辑",
      edit: "在 AIPA 中编辑组织结构",
      back: "返回",
      kindCompany: "公司",
      kindDepartment: "部门",
      kindTeam: "团队",
      active: "当前",
      untitled: "未命名",
      teamsTitle: "团队",
      departmentsTitle: "部门",
      positionsTitle: "岗位",
      directoryLabel: "目录",
      noTeams: "这个节点下没有团队。",
      noPositions: "还没有定义岗位。",
      noBrief: "没有简介。",
      emptyTitle: "组织结构还是空的",
      emptySub: "打开 AIPA 来构建组织结构。",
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
      editFailed: "无法打开 AIPA，请重试。",
      kindUnknown: "节点",
    },
    ko: {
      eyebrow: "조직",
      scope: "회사",
      searchPlaceholder: "조직 검색",
      searchLabel: "조직 검색",
      clearSearch: "검색 지우기",
      readOnly: "읽기 전용 \u00b7 AIPA에서 편집",
      edit: "AIPA에서 조직 편집",
      back: "뒤로",
      kindCompany: "회사",
      kindDepartment: "부서",
      kindTeam: "팀",
      active: "활성",
      untitled: "이름 없음",
      teamsTitle: "팀",
      departmentsTitle: "부서",
      positionsTitle: "직책",
      directoryLabel: "디렉터리",
      noTeams: "이 노드 아래에 팀이 없습니다.",
      noPositions: "정의된 직책이 없습니다.",
      noBrief: "설명이 없습니다.",
      emptyTitle: "조직이 비어 있습니다",
      emptySub: "AIPA를 열어 조직을 구성하세요.",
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
      editFailed: "AIPA를 열지 못했습니다. 다시 시도하세요.",
      kindUnknown: "노드",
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
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var listEl = sh.getElementById("list");
    var emptyEl = sh.getElementById("empty");
    var detailEl = sh.getElementById("detail");
    var footNoteEl = sh.getElementById("footNote");
    var editBtn = sh.getElementById("editBtn");

    var state = {
      nodes: [],
      byId: Object.create(null),
      roots: [],
      activeId: null,
      query: "",
      expanded: Object.create(null),
      selectedId: null,
      booted: false,
      closing: false,
      loading: false,
      heightFrame: null,
      statusText: "",
      statusError: false,
      statusTimer: null,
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
    function text(value) {
      return typeof value === "string" && value.trim() ? value.trim() : "";
    }

    // ── Normalization ────────────────────────────────────────────────────────
    // The store validates the document before it is read back, but this panel
    // still holds every field to the shape it paints: a second reader must not
    // trust a file the store never saw (a hand edit between reads, or a build
    // that ships without the store's validation).
    function normalizePosition(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      var title = typeof raw.title === "string" ? raw.title.trim() : "";
      if (!title) return null;
      return {
        title: title,
        brief: typeof raw.brief === "string" ? raw.brief.trim() : "",
      };
    }

    function prepare(rawNodes) {
      var nodes = [];
      var byId = Object.create(null);
      for (var i = 0; i < rawNodes.length; i++) {
        var raw = rawNodes[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        var id = text(raw.id);
        if (!id || byId[id]) continue;
        var positions = asArray(raw.positions)
          .map(normalizePosition)
          .filter(function (position) { return position !== null; });
        var node = {
          id: id,
          name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "",
          kind: normalizeKind(raw.kind),
          directory: text(raw.directory),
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

    function adopt(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var documentValue = data.document && typeof data.document === "object"
        ? data.document
        : (data.departments ? data : {});
      var prepared = prepare(asArray(documentValue.departments));
      state.nodes = prepared.nodes;
      state.byId = prepared.byId;
      state.roots = prepared.roots;
      state.activeId = text(documentValue.activeDepartmentId) || null;
      // Collapsed by default beyond the top level: only the roots are listed
      // on first paint. The user opens a branch; a hand-edited document never
      // forces the window to scroll through a tree they have not asked for.
      state.expanded = Object.create(null);
    }

    // ── Copy ────────────────────────────────────────────────────────────────
    function kindLabel(kind) {
      var copy = t();
      if (kind === "company") return copy.kindCompany;
      if (kind === "team") return copy.kindTeam;
      if (kind === "department") return copy.kindDepartment;
      return copy.kindUnknown;
    }
    function nodeName(node) { return node.name || t().untitled; }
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

    // ── Filtering ───────────────────────────────────────────────────────────
    // Search filters the tree by name and keeps the matched nodes' ancestors
    // visible. It does not expand unrelated siblings; the ancestors alone make
    // the path readable.
    function matchesQuery(node, query) {
      return nodeName(node).toLowerCase().indexOf(query) !== -1;
    }

    function visibleRows() {
      var rows = [];
      var query = state.query.toLowerCase();
      var keep = Object.create(null);

      function walk(node, depth) {
        var open = !!state.expanded[node.id] && node.children.length > 0;
        rows.push({ node: node, depth: depth, expanded: open });
        if (!open) return;
        for (var i = 0; i < node.children.length; i++) walk(node.children[i], depth + 1);
      }
      function walkKept(node, depth) {
        if (!keep[node.id]) return;
        // Under a query every kept node is on a path to a match, so its kept
        // children are shown even if the user had collapsed it before.
        var keptChildren = node.children.some(function (child) { return !!keep[child.id]; });
        rows.push({ node: node, depth: depth, expanded: keptChildren });
        for (var i = 0; i < node.children.length; i++) walkKept(node.children[i], depth + 1);
      }

      if (!query) {
        for (var r = 0; r < state.roots.length; r++) walk(state.roots[r], 0);
        return rows;
      }

      // Every match and every ancestor of a match. Two duplicate names are two
      // matches because the keep set is keyed by id, not by name.
      for (var m = 0; m < state.nodes.length; m++) {
        if (!matchesQuery(state.nodes[m], query)) continue;
        keep[state.nodes[m].id] = true;
        var parent = state.nodes[m].parentId;
        while (parent && state.byId[parent] && !keep[parent]) {
          keep[parent] = true;
          parent = state.byId[parent].parentId;
        }
      }
      for (var q = 0; q < state.roots.length; q++) walkKept(state.roots[q], 0);
      return rows;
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

    // ── Status ───────────────────────────────���──────────────────────────────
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
        reportHeight();
      }, 5000);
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

    function chevron() {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
    }

    function makeRow(entry) {
      var node = entry.node;
      var row = document.createElement("div");
      row.className = "row";
      row.dataset.id = node.id;
      row.dataset.kind = node.kind;
      row.dataset.depth = String(entry.depth);
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(entry.depth + 1));
      row.style.setProperty("--depth", String(Math.min(entry.depth, 10)));
      row.tabIndex = -1;
      if (node.id === state.activeId) {
        row.classList.add("is-active");
        row.setAttribute("aria-current", "true");
      }
      if (node.children.length) row.setAttribute("aria-expanded", entry.expanded ? "true" : "false");

      var twist = document.createElement("button");
      twist.type = "button";
      twist.className = "twist";
      twist.tabIndex = -1;
      if (node.children.length) {
        twist.innerHTML = chevron();
        twist.classList.toggle("is-open", entry.expanded);
        var action = entry.expanded ? t().collapse : t().expand;
        twist.setAttribute("aria-label", fmt(action, { name: nodeName(node) }));
        twist.title = fmt(action, { name: nodeName(node) });
        twist.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          toggle(node.id);
        });
      } else {
        twist.classList.add("is-leaf");
        twist.setAttribute("aria-hidden", "true");
      }
      row.appendChild(twist);

      var dot = document.createElement("span");
      dot.className = "kind-dot";
      dot.dataset.kind = node.kind;
      dot.setAttribute("aria-hidden", "true");
      row.appendChild(dot);

      var main = document.createElement("span");
      main.className = "row-main";
      var name = document.createElement("span");
      name.className = "name";
      name.textContent = nodeName(node);
      main.appendChild(name);

      var meta = document.createElement("span");
      meta.className = "meta";
      var facts = [];
      if (node.children.length) facts.push(childrenText(node));
      if (node.positions.length) facts.push(positionsText(node.positions.length));
      if (!facts.length) facts.push(kindLabel(node.kind).toLowerCase());
      meta.textContent = facts.join(" \u00b7 ");
      main.appendChild(meta);
      row.appendChild(main);

      var kindTag = document.createElement("span");
      kindTag.className = "kind-tag";
      kindTag.dataset.kind = node.kind;
      kindTag.textContent = kindLabel(node.kind);
      row.appendChild(kindTag);

      row.addEventListener("click", function (event) {
        if (event.target && event.target.closest && event.target.closest(".twist")) return;
        selectNode(node.id);
      });
      row.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          selectNode(node.id);
        } else if (event.key === "ArrowRight" && node.children.length) {
          event.preventDefault();
          event.stopPropagation();
          setExpanded(node.id, true);
        } else if (event.key === "ArrowLeft" && node.children.length) {
          event.preventDefault();
          event.stopPropagation();
          setExpanded(node.id, false);
        }
      });
      return row;
    }

    function paintList() {
      paintChrome();
      listEl.hidden = false;
      detailEl.hidden = true;
      detailEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      listEl.textContent = "";

      if (!state.nodes.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty("empty"));
        reportHeight();
        return;
      }

      var rows = visibleRows();
      if (!rows.length) {
        listEl.hidden = true;
        emptyEl.hidden = false;
        emptyEl.appendChild(makeEmpty("search"));
        reportHeight();
        return;
      }

      for (var i = 0; i < rows.length; i++) listEl.appendChild(makeRow(rows[i]));
      reportHeight();
    }

    function appendField(parent, labelKey, value, extraClass) {
      var field = document.createElement("div");
      field.className = "field" + (extraClass ? " " + extraClass : "");
      var label = document.createElement("span");
      label.className = "field-label";
      label.textContent = t()[labelKey];
      var body = document.createElement("span");
      body.className = "field-value";
      body.textContent = value;
      field.appendChild(label);
      field.appendChild(body);
      parent.appendChild(field);
      return field;
    }

    function paintDetail(node) {
      paintChrome();
      listEl.hidden = true;
      listEl.textContent = "";
      emptyEl.hidden = true;
      emptyEl.textContent = "";
      detailEl.hidden = false;
      detailEl.textContent = "";

      var copy = t();
      var head = document.createElement("div");
      head.className = "detail-head";
      var back = document.createElement("button");
      back.type = "button";
      back.className = "back-btn";
      back.id = "backBtn";
      back.textContent = "\u2039 " + copy.back;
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
      var facts = [childrenText(node), positionsText(node.positions.length)];
      stats.textContent = facts.join(" \u00b7 ");
      detailEl.appendChild(stats);

      if (node.directory) {
        var dir = document.createElement("div");
        dir.className = "detail-dir";
        var dirLabel = document.createElement("span");
        dirLabel.className = "field-label";
        dirLabel.textContent = copy.directoryLabel;
        var dirValue = document.createElement("code");
        dirValue.className = "dir-value";
        dirValue.textContent = node.directory;
        dir.appendChild(dirLabel);
        dir.appendChild(dirValue);
        detailEl.appendChild(dir);
      }

      var positionsSection = document.createElement("section");
      positionsSection.className = "section";
      var positionsHead = document.createElement("h3");
      positionsHead.className = "section-title";
      positionsHead.textContent = copy.positionsTitle;
      var positionsCount = document.createElement("span");
      positionsCount.className = "section-count";
      positionsCount.textContent = String(node.positions.length);
      positionsHead.appendChild(positionsCount);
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
          var positionTitle = document.createElement("span");
          positionTitle.className = "position-title";
          positionTitle.textContent = position.title;
          item.appendChild(positionTitle);
          var positionBrief = document.createElement("span");
          positionBrief.className = "position-brief";
          positionBrief.textContent = position.brief || copy.noBrief;
          item.appendChild(positionBrief);
          positionsList.appendChild(item);
        }
        positionsSection.appendChild(positionsList);
      }
      detailEl.appendChild(positionsSection);

      var teamsSection = document.createElement("section");
      teamsSection.className = "section";
      var teamsHead = document.createElement("h3");
      teamsHead.className = "section-title";
      teamsHead.textContent = childrenTitle(node);
      var teamsCount = document.createElement("span");
      teamsCount.className = "section-count";
      teamsCount.textContent = String(node.children.length);
      teamsHead.appendChild(teamsCount);
      teamsSection.appendChild(teamsHead);

      if (!node.children.length) {
        var noTeams = document.createElement("p");
        noTeams.className = "quiet";
        noTeams.textContent = copy.noTeams;
        teamsSection.appendChild(noTeams);
      } else {
        var teamsList = document.createElement("ul");
        teamsList.className = "teams";
        for (var c = 0; c < node.children.length; c++) {
          var child = node.children[c];
          var teamItem = document.createElement("li");
          teamItem.className = "team";
          var teamName = document.createElement("span");
          teamName.className = "team-name";
          teamName.textContent = nodeName(child);
          teamItem.appendChild(teamName);
          var teamKind = document.createElement("span");
          teamKind.className = "team-kind";
          teamKind.textContent = kindLabel(child.kind);
          teamItem.appendChild(teamKind);
          teamsList.appendChild(teamItem);
        }
        teamsSection.appendChild(teamsList);
      }
      detailEl.appendChild(teamsSection);
      reportHeight();
    }

    function render() {
      if (state.selectedId && !state.byId[state.selectedId]) state.selectedId = null;
      if (state.selectedId) paintDetail(state.byId[state.selectedId]);
      else paintList();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    // ── Navigation ──────────────────────────────────────────────────────────
    function setExpanded(id, open) {
      if (!state.byId[id] || !state.byId[id].children.length) return;
      state.expanded[id] = open === true;
      render();
      var row = listEl.querySelector('.row[data-id="' + cssEscape(id) + '"]');
      if (row) focusRow(row);
    }
    function toggle(id) {
      setExpanded(id, !state.expanded[id]);
    }

    function cssEscape(value) {
      if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
      return String(value).replace(/["\\]/g, "\\$&");
    }

    function focusRow(row) {
      try { row.focus({ preventScroll: true }); } catch (err) { /* gone */ }
      try {
        var listRect = listEl.getBoundingClientRect();
        var rowRect = row.getBoundingClientRect();
        if (rowRect.top < listRect.top) listEl.scrollTop -= listRect.top - rowRect.top;
        else if (rowRect.bottom > listRect.bottom) listEl.scrollTop += rowRect.bottom - listRect.bottom;
      } catch (err2) { /* gone */ }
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
      var row = keep ? listEl.querySelector('.row[data-id="' + cssEscape(keep) + '"]') : null;
      if (row) focusRow(row);
      else focusPanel();
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    // One read, the same `org:load` the app's own renderer hydrates from. A
    // missing file (fresh install) and an empty document both paint the empty
    // state: editing is in AIPA, and there is nothing here to invent.
    function reload() {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt(null);
        render();
        return;
      }
      state.loading = true;
      Promise.resolve(api.load()).then(function (payload) {
        if (state.closing) return;
        state.loading = false;
        adopt(payload);
        render();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adopt(null);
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
    function setQuery(query) {
      state.query = query;
      state.selectedId = null;
      render();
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
    editBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (api && typeof api.openInMain === "function") {
        api.openInMain();
        return;
      }
      if (window.petSurfaceAPI && typeof window.petSurfaceAPI.action === "function") {
        window.petSurfaceAPI.action("open-aipa");
        return;
      }
      if (window.petMenuAPI && typeof window.petMenuAPI.choose === "function") {
        window.petMenuAPI.choose("open-aipa");
        return;
      }
      showStatus(t().editFailed, true);
    });
    listEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });
    detailEl.addEventListener("scroll", function () { reportHeight(); }, { passive: true });

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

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
          index = index < 0
            ? 0
            : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          focusRow(rows[index]);
        } else if (!detailEl.hidden) {
          detailEl.scrollTop += event.key === "ArrowDown" ? 48 : -48;
        }
        return;
      }

      // Enter/Space on a row selects it; the row's own handler covers rows
      // focused directly. This is the fallback when focus is on the panel.
      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        var active = document.activeElement;
        if (active && active.classList && active.classList.contains("row")) {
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

  window.PetOrgPanel = {
    available: true,
    mount: mount,
  };
})();
