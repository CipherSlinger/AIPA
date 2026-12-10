/**
 * pet-org-panel.js — the organisation surface, a large read-only chart.
 *
 * The org tree (company → department → team) lives in the main process
 * (`org-store.ts`, `org-chart.json`). This module is the pet's window onto that
 * document. The React main window is retired and the chart is now the whole
 * surface: no header, no search, no folders of controls, no editor.
 *
 * What this panel does:
 *   - reads the document once through `orgPanelAPI.load()` and paints the
 *     entire tree, expanded, as a classic org chart (boxes and elbow lines);
 *   - lets the window be sized to the chart. `reportHeight` now carries both
 *     the natural width and height, so main can size the window (up to a
 *     ceiling) instead of clipping the tree into a 550px plate;
 *   - scales the chart down to fit when the window is smaller than the tree,
 *     with a readable floor. Below that floor the chart scrolls;
 *   - shows a read-only popup card when a node is hovered or focused;
 *   - closes on Escape (the page shell owns it) or the page's faint ✕.
 *
 * It never writes: no save, no setActive, no organiser undo, no task opening.
 * The organiser runs in main (a daily pass plus a pass after N completions);
 * this window only reflects the tree it wrote.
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

  var TEMPLATE = `
  <div class="panel" id="panel" role="group" tabindex="-1">
    <div class="chart" id="chart" role="group"></div>
    <div class="empty" id="empty" hidden></div>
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
      morePositions: "+{n} more",
      teamOne: "{n} team",
      teamMany: "{n} teams",
      departmentOne: "{n} department",
      departmentMany: "{n} departments",
      positionOne: "{n} position",
      positionMany: "{n} positions",
      emptyTitle: "The org is empty",
      emptySub: "The AI organiser will shape it as work completes.",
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
      morePositions: "还有 {n} 个",
      teamOne: "{n} 个团队",
      teamMany: "{n} 个团队",
      departmentOne: "{n} 个部门",
      departmentMany: "{n} 个部门",
      positionOne: "{n} 个岗位",
      positionMany: "{n} 个岗位",
      emptyTitle: "组织结构还是空的",
      emptySub: "AI 会在任务完成后自动整理组织结构。",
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
      morePositions: "{n}개 더",
      teamOne: "팀 {n}개",
      teamMany: "팀 {n}개",
      departmentOne: "부서 {n}개",
      departmentMany: "부서 {n}개",
      positionOne: "직책 {n}개",
      positionMany: "직책 {n}개",
      emptyTitle: "조직이 비어 있습니다",
      emptySub: "작업이 완료되면 AI가 조직을 자동으로 정리합니다.",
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
    var popup = sh.getElementById("popup");

    var state = {
      rawDocument: { version: 1, departments: [], activeDepartmentId: null, sessionFilings: {} },
      nodes: [],
      byId: Object.create(null),
      roots: [],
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
    };

    var rootsEl = null;
    var scalerEl = null;
    var hideTimer = null;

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

    function adopt(payload) {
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
      state.selectedId = null;
      state.rovingId = null;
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
      var aria = kindLabel(node.kind) + ": " + nameText;
      if (node.id === state.activeId) aria += ", " + copy.active;
      box.setAttribute("aria-label", aria);
      box.title = nameText;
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
        showPopup(node, box);
      });
      box.addEventListener("blur", hidePopupSoon);
      box.addEventListener("mouseenter", function () { showPopup(node, box); });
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
      chartEl.textContent = "";
      emptyEl.textContent = "";
      rootsEl = null;
      scalerEl = null;
      chartEl.setAttribute("aria-label", t().chartLabel);
      panel.setAttribute("aria-label", t().chartLabel);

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
      return {
        w: Math.ceil(rootsEl.offsetWidth + pad.x),
        h: Math.ceil(rootsEl.offsetHeight + pad.y),
      };
    }

    function reportSize() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var natural = naturalSize();
        var w = natural ? natural.w : 640;
        var h = natural ? natural.h : 440;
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
      hidePopupNow();
      // Repaint only the selected outline, then put focus back on the box the
      // user chose. A full repaint would be simpler but would drop the hover
      // state and the focus ring for a moment.
      var wraps = chartEl.querySelectorAll(".chart-node");
      for (var i = 0; i < wraps.length; i++) {
        wraps[i].classList.toggle("is-selected", wraps[i].dataset.id === id);
      }
      if (changed) focusNodeById(id);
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
        state.popupFor = null;
        popup.hidden = true;
      }, 80);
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

    sh.addEventListener("keydown", function (event) {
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
    });

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing || !api || typeof api.load !== "function") {
        adopt(null);
        paint();
        return;
      }
      state.loading = true;
      Promise.resolve(api.load()).then(function (answer) {
        if (state.closing) return;
        state.loading = false;
        adopt(answer);
        paint();
      }).catch(function () {
        if (state.closing) return;
        state.loading = false;
        adopt(null);
        paint();
      });
    }

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      hidePopupNow();
      window.removeEventListener("resize", onResize);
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