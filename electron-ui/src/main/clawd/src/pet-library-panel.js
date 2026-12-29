/**
 * pet-library-panel.js — Library: one surface, four tabs.
 *
 * The product used to expose History, Memory and Archive as three rows in the
 * pet menu's former page ring. They are one surface now: a tab rail over the same modules
 * the menu and the surface page already host. Notes joined them when the
 * Plugin Center dropped its Built-in group: Notes is AIPA's own page, not an
 * installed add-on, so it belongs with the other own pages. This shell owns only the
 * rail, the child hosts and the height contract; it never rewrites a panel.
 *
 * Each child is mounted exactly once into its own host element and keeps its
 * own header, filters, scrolling and keyboard handling. Inactive hosts are
 * hidden with `display:none`; their scroll positions are captured before the
 * hide and restored after the show so a tab survives a round trip.
 *
 * Height contract: every child reports the content height it wants through
 * `reportHeight`. The shell records that per tab and forwards the ACTIVE tab's
 * height plus the tab rail through the outer `options.reportHeight`, so the
 * window resizes when a tab is chosen and when that tab's content loads.
 *
 * It follows the other guests: a shadow tree, the surface's tokens, `data-mode`
 * on every host for light/dark, and the outer `close` for Escape.
 */
(function () {
  "use strict";

  var TABS = [
    { id: "conversations", global: "PetHistoryPanel" },
    { id: "memory", global: "PetMemoryPanel" },
    { id: "archive", global: "PetArchivePanel" },
    { id: "notes", global: "PetNotesPanel" },
  ];

  // Inline, like the menu's HUD chrome: the tab labels are part of this shell,
  // not a panel string table, and the shell never imports i18n.js.
  var STRINGS = {
    en: {
      list: "Library sections",
      tabs: ["Conversations", "Memory", "Archive", "Notes"],
      unavailable: "This section is unavailable.",
    },
    zh: {
      list: "资料库分区",
      tabs: ["会话", "记忆", "归档", "笔记"],
      unavailable: "此分区不可用。",
    },
    ko: {
      list: "자료실 섹션",
      tabs: ["대화", "기억", "보관함", "노트"],
      unavailable: "이 섹션을 사용할 수 없습니다.",
    },
  };

  var TEMPLATE =
    '<div class="panel" id="panel">' +
      '<div class="tabs" id="tabs" role="tablist"></div>' +
      '<div class="panes" id="panes"></div>' +
    '</div>';

  // The last tab chosen in this window. The surface window is destroyed when
  // it closes, so this is the window's own lifetime; a fresh window starts on
  // the first tab again.
  var rememberedTab = 0;

  function langOf() {
    var code = (document.documentElement.lang || "en").toLowerCase();
    if (code.indexOf("zh") === 0) return "zh";
    if (code.indexOf("ko") === 0) return "ko";
    return "en";
  }

  function clampTab(index) {
    if (typeof index !== "number" || !isFinite(index)) return 0;
    return Math.max(0, Math.min(TABS.length - 1, Math.floor(index)));
  }

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-library-panel.css">' + TEMPLATE;

    var mode = hostOptions.mode === "light" ? "light" : "dark";
    host.dataset.mode = mode;

    var copy = STRINGS[langOf()] || STRINGS.en;
    var tabBar = sh.getElementById("tabs");
    var panesEl = sh.getElementById("panes");
    var buttons = [];
    var panes = [];
    var mounted = [];
    var heights = [];
    var scrollMemory = [];
    var active = clampTab(rememberedTab);
    // A directive may name the tab to open (`{ tab: "notes" }`), which is how
    // a route that used to open the notes surface lands on its new home.
    if (hostOptions.directive && typeof hostOptions.directive.tab === "string") {
      var wantedTab = -1;
      for (var d = 0; d < TABS.length; d++) {
        if (TABS[d].id === hostOptions.directive.tab) { wantedTab = d; break; }
      }
      if (wantedTab >= 0) active = wantedTab;
    }
    var destroyed = false;
    var resizeObserver = null;

    tabBar.setAttribute("aria-label", copy.list);

    function forwardHeight() {
      if (destroyed) return;
      if (typeof hostOptions.reportHeight !== "function") return;
      var bar = 0;
      try { bar = tabBar.getBoundingClientRect().height; } catch (err) { /* not laid out */ }
      hostOptions.reportHeight(Math.ceil(bar + (heights[active] || 0)));
    }

    /**
     * The pane's height is what the child lays itself out against. The window
     * can be shorter than the content (the small-screen clamp), in which case
     * the pane takes the available height and the child's own list scrolls;
     * otherwise it takes the content's natural height.
     */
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

    /**
     * Measure the active child at its natural height. The child's `.panel` is
     * `height:100%`; against an `auto` host that percentage resolves to auto,
     * so the read is the whole content rather than the window's current
     * height. That is what lets the window shrink when a shorter tab is chosen
     * (the constrained child alone would only ever report the stale height).
     */
    function measureActive(index, report) {
      if (destroyed) return;
      var pane = panes[index];
      if (!pane) return;
      pane.style.height = "auto";
      var natural = 0;
      try { natural = Math.ceil(pane.getBoundingClientRect().height); } catch (err) { /* hidden */ }
      if (natural > 0) {
        heights[index] = natural;
      }
      applyActiveHeight();
      if (report) forwardHeight();
    }

    var currentMeasureTimer = null;
    function scheduleMeasure(index, delay) {
      if (currentMeasureTimer) clearTimeout(currentMeasureTimer);
      currentMeasureTimer = setTimeout(function () {
        currentMeasureTimer = null;
        if (destroyed || active !== index) return;
        // A second natural measurement after the children's stylesheets have
        // landed. The first one may have seen unstyled content.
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
      index = clampTab(index);
      var changed = index !== active;
      if (changed) {
        captureScroll(active);
        active = index;
        rememberedTab = index;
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
        // A child whose data another tab can change (Archive's archived set is
        // written by Conversations' archive/unarchive) re-reads on activation so
        // the tab never shows a stale copy. It keeps its own filter and scroll.
        var child = mounted[index];
        if (child && typeof child.refresh === "function") {
          try {
            var pending = child.refresh();
            if (pending && typeof pending.then === "function") {
              pending.then(function () {
                if (destroyed || active !== index) return;
                restoreScroll(index);
                scheduleMeasure(index, 80);
              }, function () { /* the child keeps its current data */ });
            }
          } catch (err) { /* the child keeps its current data */ }
        }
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

    // ── Build the rail and the hosts ────────────────────────────────────────
    for (var t = 0; t < TABS.length; t++) {
      (function (index) {
        var meta = TABS[index];
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tab";
        btn.id = "tab-" + meta.id;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-controls", "pane-" + meta.id);
        btn.setAttribute("aria-selected", index === active ? "true" : "false");
        btn.tabIndex = index === active ? 0 : -1;
        btn.textContent = copy.tabs[index] || meta.id;
        tabBar.appendChild(btn);
        buttons.push(btn);

        var pane = document.createElement("div");
        pane.className = "pane";
        pane.id = "pane-" + meta.id;
        pane.setAttribute("role", "tabpanel");
        pane.setAttribute("aria-labelledby", "tab-" + meta.id);
        pane.dataset.mode = mode;
        if (index !== active) pane.hidden = true;
        panesEl.appendChild(pane);
        panes.push(pane);
        heights.push(0);
        scrollMemory.push(null);

        var module = window[meta.global];
        if (!module || typeof module.mount !== "function") {
          pane.classList.add("is-unavailable");
          pane.textContent = copy.unavailable;
          mounted.push(null);
          return;
        }
        var controller = null;
        var subOptions = {
          mode: mode,
          shortcut: typeof hostOptions.shortcut === "string" ? hostOptions.shortcut : "",
          // One-shot by construction: only the tab that opens with the surface
          // receives the open's directive.
          directive: index === active && hostOptions.directive &&
            typeof hostOptions.directive === "object" ? hostOptions.directive : null,
          reportHeight: makeReporter(index),
          close: typeof hostOptions.close === "function" ? hostOptions.close : function () {},
        };
        try {
          controller = module.mount(pane, subOptions);
        } catch (err) {
          console.warn("Clawd: Library tab failed to mount:", meta.id, err && err.message);
          controller = null;
        }
        mounted.push(controller || null);
      })(t);
    }

    // ── Events ──────────────────────────────────────────────────────────────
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
        if (destroyed) return;
        measureActive(active, true);
      });
      cssLink.addEventListener("error", function () {
        if (destroyed) return;
        measureActive(active, true);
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

    // First paint: the active pane is already visible and in flow. Measure it
    // and tell the window what the surface wants.
    measureActive(active, true);
    scheduleMeasure(active, 180);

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
      // A re-open of an already-mounted Library can name a tab (`{ tab }`), so
      // "開笔记" from a route lands on Notes instead of the last tab.
      applyDirective: function (directive) {
        if (destroyed || !directive || typeof directive.tab !== "string") return;
        for (var i = 0; i < TABS.length; i++) {
          if (TABS[i].id === directive.tab) { activate(i, true); return; }
        }
      },
    };
  }

  window.PetLibraryPanel = {
    available: true,
    mount: mount,
  };
})();
