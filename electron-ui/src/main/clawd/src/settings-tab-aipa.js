"use strict";

/**
 * settings-tab-aipa.js — AIPA's four Settings pages, hosted inside the clawd
 * Settings window.
 *
 * The pages themselves are not reimplemented: `pet-settings-panel.js` (the
 * 550px pet surface) mounts unchanged into a host element inside our tab, and
 * reads its own `window.settingsPanelAPI` bridge from preload-pet-settings.js.
 * This module is only the host adapter:
 *
 *   - it maps one sidebar tab to one panel page (`general` / `pet` /
 *     `extensions` / `about`) and passes that as the mount directive;
 *   - it supplies the panel's host API (`mode`, `load`, `reportHeight`,
 *     `close`) from values the window already has;
 *   - it hides the panel's own rail and header, which the window's sidebar
 *     and title bar replace;
 *   - it shims the two page globals the panel probes (`petSurfaceAPI`), so
 *     panel actions that ask the surface router for a door still resolve from
 *     this window.
 *
 * The panel is mounted on every tab entry and destroyed on exit. That is
 * deliberate: the fork's Pet tab and our Appearance page write the same prefs
 * through different bridges, and a panel kept alive across tab switches would
 * show the snapshot it read last. A fresh mount re-reads everything.
 */
(function initSettingsTabAipa(root) {
  const PAGES = {
    "aipa-general": "general",
    "aipa-appearance": "pet",
    "aipa-about": "about",
  };

  // The sidebar's labels live here, next to the adapter, so the window never
  // duplicates them. The nine entries are AIPA's own pages, the fork pages that
  // kept their own page, and the fused pages that carry both sides; the
  // `section*` keys are the micro-titles used between a fused page's parts.
  // The fork's other languages fall back to English, which is the same
  // fallback the panel uses.
  const LABELS = {
    en: {
      "aipa-general": "AI & permissions",
      "aipa-appearance": "Appearance & behavior",
      notifications: "Notifications",
      theme: "Theme & animation",
      shortcuts: "Shortcuts",
      sessions: "Sessions & footprints",
      "remote-ssh": "Remote & connections",
      "aipa-about": "About",
      sectionPermissions: "Permissions",
      sectionGeneral: "General",
      sectionPet: "Pet",
      sectionTheme: "Pet theme",
      sectionAnimations: "Animation & sound",
      sectionNotifications: "Notifications",
      sectionRecap: "Footprints data",
      sectionMobile: "Phone pairing",
    },
    zh: {
      "aipa-general": "AI 与权限",
      "aipa-appearance": "外观与行为",
      notifications: "通知",
      theme: "主题与动画",
      shortcuts: "快捷键",
      sessions: "会话与足迹",
      "remote-ssh": "远程与联动",
      "aipa-about": "关于",
      sectionPermissions: "权限",
      sectionGeneral: "通用",
      sectionPet: "桌宠",
      sectionTheme: "桌宠主题",
      sectionAnimations: "动画与声音",
      sectionNotifications: "通知",
      sectionRecap: "足迹数据",
      sectionMobile: "手机配对",
    },
    ko: {
      "aipa-general": "AI 및 권한",
      "aipa-appearance": "모양 및 동작",
      notifications: "알림",
      theme: "테마 및 애니메이션",
      shortcuts: "단축키",
      sessions: "세션 및 발자취",
      "remote-ssh": "원격 및 연결",
      "aipa-about": "정보",
      sectionPermissions: "권한",
      sectionGeneral: "일반",
      sectionPet: "펫",
      sectionTheme: "펫 테마",
      sectionAnimations: "애니메이션 및 소리",
      sectionNotifications: "알림",
      sectionRecap: "발자취 데이터",
      sectionMobile: "휴대폰 페어링",
    },
  };

  // The sidebar labels follow the snapshot's language, the same value the
  // fork's own `core.helpers.t` reads. `document.documentElement.lang` only
  // mirrors it for the panel's shadow tree, and it is set when a panel page
  // renders — too late for a window that opens on a fork-only page.
  function languageCode() {
    const snapshotLang = coreRef && coreRef.state && coreRef.state.snapshot
      ? coreRef.state.snapshot.lang
      : "";
    const lang = String(snapshotLang
      || (document.documentElement && document.documentElement.lang)
      || "en").toLowerCase();
    if (lang.indexOf("zh") === 0) return "zh";
    if (lang.indexOf("ko") === 0) return "ko";
    return "en";
  }

  function label(tabId) {
    const dict = LABELS[languageCode()] || LABELS.en;
    return dict[tabId] || LABELS.en[tabId] || tabId;
  }

  let mounted = null;

  /**
   * AIPA theme / OS switched while a panel tab is open. The panel keys its
   * palette on its host's `data-mode`; the fork's pages key theirs on the
   * document. Both are set from the same resolved value.
   */
  function applyMode(mode) {
    const next = mode === "light" ? "light" : "dark";
    if (document.documentElement.dataset.mode !== next) {
      document.documentElement.dataset.mode = next;
    }
    if (mounted && mounted.hostEl) mounted.hostEl.dataset.mode = next;
  }

  /** The two globals the panel probes. Only the surface opener is shimmed. */
  function installPanelGlobals() {
    if (!window.petSurfaceAPI) {
      window.petSurfaceAPI = {
        openSurface: function (id) {
          try {
            if (window.settingsAPI && typeof window.settingsAPI.openPetSurface === "function") {
              window.settingsAPI.openPetSurface(id);
            }
          } catch (err) { /* the surface router is main's business */ }
        },
        // The panel's "full settings" row opens this same window; the adapter
        // hides that row, but the probe must still see the bridge so the row
        // is not rendered as a dead "—" value.
        action: function () {},
      };
    }
    // The panel's own pet-scope reads live on the panel bridge, not this page.
    // When the bridge is missing the panel degrades to a read-only summary;
    // say so once in the console rather than fail the tab.
    if (!window.settingsPanelAPI) {
      console.warn("AIPA settings: settingsPanelAPI bridge is missing; panel is read-only.");
    }
  }

  function injectPanelStyles(hostEl) {
    const sh = hostEl.shadowRoot;
    if (!sh) return;
    const style = document.createElement("style");
    // The window's sidebar replaces the panel's rail, and the window's native
    // title bar replaces its eyebrow header. The foot note stays: it is the
    // panel's save-status line. The "pet settings" row would open this very
    // window, so it is hidden rather than left as a duplicate door.
    style.textContent = [
      ".head, .tabs { display: none; }",
      ".panel { padding: 0; }",
      ".field:has(#pet-settings-open) { display: none; }",
      // The panel's row grammar is a fixed label column and a value column;
      // a short status ("Configured") must wrap as one word, not break mid-
      // glyph. The panel's base rule sets overflow-wrap:anywhere for paths.
      ".key-status { overflow-wrap: normal; }",
      ".seg:focus-visible, .action:focus-visible, .switch:focus-visible {",
      "  outline-color: var(--accent-ink);",
      "}",
      // ── One type scale with the fork pages ──────────────────────────────────
      // The window supplies the page frame; the panel supplies the rows. In an
      // unfused AIPA page the content pane has no padding, so the panel's body
      // carries the page inset. In a fused page the content pane already owns
      // that inset and the block must sit flush inside it.
      ".panel { display: flex; flex-direction: column; height: 100%; }",
      ".body { padding: 0; background: transparent; }",
      ":host-context(.aipa-page:not(.aipa-page-fused)) .body { padding: 0 30px 16px; }",
      ".foot { padding: 8px 0 2px; border-top: 1px solid var(--hairline); background: transparent; }",
      ":host-context(.aipa-page:not(.aipa-page-fused)) .foot { padding: 8px 30px 4px; }",
      ".sections { gap: 0; }",
      ".section { margin-top: 18px; }",
      ".section:first-child { margin-top: 0; }",
      ".section-title { display: flex; align-items: center; gap: 6px; margin: 0 0 7px; font-size: 9.5px; font-weight: 700; line-height: 12px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted); text-shadow: none; }",
      ".section-title::before { content: ''; flex: none; width: 5px; height: 5px; transform: rotate(45deg); background: var(--accent); }",
      ".fields { border-top: 1px solid var(--hairline); }",
      ".field { align-items: center; gap: 12px; min-height: 36px; padding: 6px 2px; border-bottom: 1px solid var(--hairline); }",
      ".field:hover { background: color-mix(in srgb, var(--text) 2.5%, transparent); }",
      ".fields .field:last-child { border-bottom: 1px solid var(--hairline); }",
      ".field-label { flex: 0 0 34%; width: auto; min-width: 150px; padding-top: 0; font-size: 11.5px; font-weight: 500; line-height: 1.35; letter-spacing: 0; text-transform: none; color: var(--text); }",
      ".field-control { flex: 1 1 auto; gap: 4px; }",
      ".field-value { padding-top: 0; font-size: 11.5px; line-height: 1.45; letter-spacing: 0; color: var(--text); text-align: right; font-variant-numeric: tabular-nums; }",
      ".field-value.is-missing, .field-value.is-ok { color: var(--muted); }",
      ".field-value.is-ok { color: var(--ok); }",
      ".note { font-size: 10.5px; line-height: 1.45; text-align: left; }",
      ".key-entry { flex-wrap: wrap; }",
      ".key-status { white-space: nowrap; flex: none; }",
      ".control { padding: 4px 8px; border-radius: 0; font-size: 10.5px; line-height: 1.35; }",
      ".action { padding: 4px 9px; border-radius: 0; font-size: 9.5px; line-height: 1.2; }",
      // Segmented pickers: one hairline on the group, amber state on the
      // segment. The panel renders a group of individually bordered buttons,
      // so the shared edge replaces the per-button box.
      // A hairline grid: the group's background shows through the 1px gaps, so
      // a six-option picker wraps to two tidy rows at 640px instead of
      // squeezing every label into a 30px cell.
      ".seg-group { display: flex; flex-wrap: wrap; gap: 0; padding: 0; border: 1px solid var(--control-border); background: transparent; }",
      ".seg { flex: 1 1 auto; min-width: 48px; padding: 5px 6px; border: 0; border-left: 1px solid var(--control-border); border-radius: 0; background: transparent; font-size: 9.5px; font-weight: 700; line-height: 1.2; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }",
      ".seg:first-child { border-left: 0; }",
      ".seg:hover, .seg:focus-visible { background: color-mix(in srgb, var(--text) 5%, transparent); }",
      ".seg[aria-pressed='true'] { color: var(--accent-ink); background: color-mix(in srgb, var(--accent) 10%, transparent); box-shadow: inset 0 0 0 1px var(--accent-ink); }",
      ".switch { align-self: flex-end; font-size: 10.5px; }",
      ".switch-track { width: 32px; height: 16px; border-radius: 8px; }",
      ".switch-knob { top: 2px; left: 2px; width: 12px; height: 12px; }",
      ".switch[aria-checked='true'] .switch-knob { left: 18px; }",
      ".field-control > .action { align-self: flex-end; }",
      ".stepper { align-self: flex-end; border-radius: 0; }",
      ".step { width: 22px; font-size: 12px; line-height: 22px; }",
      ".step-value { min-width: 46px; font-size: 11px; line-height: 22px; }",
      // Every remaining micro label is raised to the 9.5px floor.
      ".scope, .count, .pool-key, .pool-baseurl, .pool-status, .chip-action, .form-caption, .item-version, .item-meta, .tag, .dialog-title, .dialog-error, .foot-note, .ghost { font-size: 9.5px; }",
      ".pool-name, .item-name { font-size: 10.5px; }",
      ".rule-text { font-size: 10.5px; line-height: 1.45; }",
      ".dialog-body { font-size: 10.5px; line-height: 1.45; }",
      ".pool-status { border-radius: 0; }",
      ".pool-actions { gap: 4px; }",
      ".item-row, .pool-row { border-radius: 0; }",
      ".dialog { border-radius: 0; }",
      // ── SAO list/action polish ──────────────────────────────────────────────
      // The panel's chip actions were bare transparent text, which vanished on
      // the settings plate. Give them the ring's compact hairline button
      // material so "Add folder" / "Restrict folder…" read as real actions.
      ".chip-action { padding: 3px 9px; border: 1px solid var(--control-border); border-radius: 0; background: var(--control-bg); color: var(--text); font-weight: 700; letter-spacing: 0.08em; }",
      ".chip-action:hover, .chip-action:focus-visible { color: var(--accent-ink); border-color: var(--accent-ink); background: color-mix(in srgb, var(--accent) 8%, transparent); }",
      ".chip-action:disabled { color: var(--muted); border-color: var(--hairline); background: transparent; }",
      ".field-control > .chip-action { align-self: flex-end; }",
      ".rule-list { gap: 4px; width: 100%; }",
      ".rule-row { align-items: center; min-height: 28px; padding: 3px 8px; border: 1px solid var(--hairline); background: color-mix(in srgb, var(--text) 2.5%, transparent); }",
      ".rule-row.is-folder .rule-text { font-family: var(--ui-font); }",
      ".rule-row .chip-action.is-icon { padding: 1px 6px; border-color: transparent; background: transparent; color: var(--muted); }",
      ".rule-row .chip-action.is-icon:hover, .rule-row .chip-action.is-icon:focus-visible { color: var(--error); border-color: color-mix(in srgb, var(--error) 55%, transparent); background: transparent; }",
      ".rule-list > .note { padding: 2px 2px 0; }",
      ".field:has(.rule-list) { align-items: flex-start; padding-top: 10px; padding-bottom: 10px; }",
      ".field:has(.rule-list) .field-label { padding-top: 3px; }",
      ".field:has(.rule-list) .field-control { align-items: flex-end; gap: 6px; }",
      // Foot note reads as the instrument's status line, not loose text.
      ".foot-note { font-size: 9.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }",
      ".foot-note::before { content: '\\25C6'; display: inline-block; margin-right: 6px; font-size: 7px; color: var(--accent); vertical-align: 1px; }",
      ".foot-note.is-ok { color: var(--ok); }",
      ".foot-note.is-error { color: var(--error); }",
      // The continuous size slider: let the track shrink inside a narrow
      // control column instead of pushing the readout past the row edge.
      ".aipa-range { min-width: 60px; }",
      ".aipa-range-readout { min-width: 46px; padding: 0 6px; }",
      // The About repo link is one long token; at the 640px minimum window
      // width it must wrap inside the value column, not clip at the edge.
      ".about-link { max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: right; }",

    ].join("\n");
    sh.appendChild(style);
  }

  function mountPanel(parent, page) {
    if (!root.PetSettingsPanel || typeof root.PetSettingsPanel.mount !== "function") {
      const missing = document.createElement("p");
      missing.className = "aipa-panel-missing";
      missing.textContent = "Settings panel module is not available in this build.";
      parent.appendChild(missing);
      return;
    }
    installPanelGlobals();

    const hostEl = document.createElement("div");
    hostEl.className = "aipa-panel-host";
    parent.appendChild(hostEl);

    const api = {
      mode: document.documentElement.dataset.mode === "light" ? "light" : "dark",
      // The About page's Brief shortcut row reads hostApi.shortcut. Main owns
      // the claimed ring chord (the standalone surface passes briefShortcut).
      shortcut: (function () {
        try {
          return window.settingsAPI && typeof window.settingsAPI.getPetMenuShortcut === "function"
            ? String(window.settingsAPI.getPetMenuShortcut() || "")
            : "";
        } catch {
          return "";
        }
      })(),
      directive: { tab: page },
      // The window owns the viewport; the panel must not resize it. The hook
      // still fires after every panel repaint, which is when a pending pane
      // scroll (from a broadcast re-render) can finally land: the rows only
      // get their real height once the async summary has rendered.
      reportHeight: function () {
        try {
          if (coreRef && coreRef.ops && typeof coreRef.ops.applyPendingContentScroll === "function") {
            coreRef.ops.applyPendingContentScroll();
          }
        } catch (err) { /* the window is closing */ }
      },
      // Escape is the window's own key: no close callback means the panel
      // leaves it alone.
      load: function () {
        if (!window.settingsPanelAPI || typeof window.settingsPanelAPI.load !== "function") {
          return Promise.resolve({});
        }
        return window.settingsPanelAPI.load();
      },
    };

    let panel = null;
    try {
      panel = root.PetSettingsPanel.mount(hostEl, api);
    } catch (err) {
      console.warn("AIPA settings: panel mount failed:", err && err.message);
    }
    if (!panel) {
      const failed = document.createElement("p");
      failed.className = "aipa-panel-missing";
      failed.textContent = "The settings panel could not be mounted.";
      parent.appendChild(failed);
      return;
    }
    injectPanelStyles(hostEl);
    // The panel sets its own host's `data-mode` from the api; keep ours in
    // step so a later theme switch updates the same attribute the panel reads.
    hostEl.dataset.mode = document.documentElement.dataset.mode === "light" ? "light" : "dark";
    mounted = { hostEl, panel };
    if (typeof panel.focus === "function") {
      try { panel.focus(); } catch (err) { /* the panel may still be painting */ }
    }
  }

  function destroyPanel() {
    if (!mounted) return;
    try { mounted.panel.destroy(); } catch (err) { /* already gone */ }
    try { mounted.hostEl.remove(); } catch (err) { /* already gone */ }
    mounted = null;
  }

  let coreRef = null;

  /**
   * The panel reads its string table from `document.documentElement.lang`.
   * This window never set that (the fork's tabs read `snapshot.lang`), so the
   * adapter mirrors the same preference onto the document before the panel
   * mounts. The panel speaks en / zh / ko; any other AIPA locale falls back to
   * English exactly as the pet's own surfaces do.
   */
  function syncDocumentLanguage() {
    const raw = String((coreRef && coreRef.state && coreRef.state.snapshot
      && coreRef.state.snapshot.lang) || "en").toLowerCase().replace(/_/g, "-");
    let code = "en";
    if (raw === "zh-tw" || raw === "zh-hk" || raw === "zh-mo" || raw.indexOf("zh-hant") === 0) code = "zh-TW";
    else if (raw.indexOf("zh") === 0) code = "zh";
    else if (raw.indexOf("ko") === 0) code = "ko";
    if (document.documentElement.lang !== code) {
      document.documentElement.lang = code;
      // The fork's sidebar labels are snapshots of the same preference; a
      // language written from our Appearance page re-renders them too. This is
      // the one place the adapter repaints shared chrome, and it is deferred so
      // it never re-enters the content render that called it.
      if (coreRef && coreRef.ops && typeof coreRef.ops.requestRender === "function") {
        setTimeout(function () {
          try { coreRef.ops.requestRender({ sidebar: true }); } catch (err) { /* gone */ }
        }, 0);
      }
    }
  }

  function makeRender(tabId) {
    return function render(parent) {
      destroyPanel();
      syncDocumentLanguage();
      parent.classList.add("aipa-page");
      parent.dataset.aipaPage = PAGES[tabId] || "general";
      mountPanel(parent, PAGES[tabId] || "general");
    };
  }

  function init(core) {
    coreRef = core;
    for (const tabId of Object.keys(PAGES)) {
      core.tabs[tabId] = {
        render: makeRender(tabId),
        onExit: function () { destroyPanel(); },
      };
    }
  }

  // The live appearance can change while a tab is open (AIPA theme or
  // language switched elsewhere). The panel reads `data-mode` on its host at
  // mount; remounting on the next tab entry is enough, and switching now would
  // drop the user's focus mid-edit. Existing rows update through the panel's
  // own CSS (it reads the inherited tokens live).
  root.ClawdSettingsTabAipa = {
    init,
    label,
    applyMode,
    isAipaTab: (tabId) => Object.prototype.hasOwnProperty.call(PAGES, tabId),
  };
})(globalThis);