"use strict";

const core = globalThis.ClawdSettingsCore;

// Icons resolve via settings-icons.js at render time (keyed by tab id),
// not as emoji/unicode glyphs \u2014 those rendered inconsistently across
// system fonts and didn't dark-mode well.
//
// One flat list, no group headings. Where AIPA's own pages and the fork's
// pages covered the same subject they are now one page: the page whose id is
// the entry renders first, and each `parts` entry after it is appended below a
// hairline divider. Pages that only existed on one side keep their single
// page. Every fork module is still initialised below \u2014 a module that is not
// initialised cannot render the part it contributes.
const SIDEBAR_TABS = [
  {
    id: "aipa-general",
    iconId: "permissions",
    sectionStart: true,
    parts: [
      { kind: "aipa", tab: "aipa-general" },
      { kind: "fork", tab: "permissions", sectionLabel: "sectionPermissions" },
    ],
  },
  {
    id: "aipa-appearance",
    iconId: "pet",
    parts: [
      { kind: "aipa", tab: "aipa-appearance" },
      { kind: "fork", tab: "general", sectionLabel: "sectionGeneral" },
      { kind: "fork", tab: "pet", sectionLabel: "sectionPet" },
    ],
  },
  { id: "aipa-extensions", iconId: "extensions" },
  { id: "notifications", iconId: "notifications" },
  { id: "agents", iconId: "agents" },
  {
    id: "theme",
    iconId: "theme",
    parts: [
      { kind: "fork", tab: "theme" },
      { kind: "fork", tab: "animOverrides", sectionLabel: "sectionAnimations" },
    ],
  },
  { id: "shortcuts", iconId: "shortcuts" },
  {
    id: "sessions",
    iconId: "sessions",
    parts: [
      { kind: "fork", tab: "sessions" },
      { kind: "fork", tab: "recap", sectionLabel: "sectionRecap" },
    ],
  },
  {
    id: "remote-ssh",
    iconId: "remote-ssh",
    parts: [
      { kind: "fork", tab: "remote-ssh" },
      { kind: "fork", tab: "discord-presence", sectionLabel: "sectionDiscord" },
      { kind: "mobile", sectionLabel: "sectionMobile" },
    ],
  },
  { id: "aipa-about", iconId: "about" },
];

// Route vocabulary: the ten page ids above are the only destinations. Every
// retired fork tab and every AIPA page name resolves to the fused page that now
// carries it, so a saved window state or an old `{ tab: "\u2026" }` route still
// opens something sensible.
const TAB_ALIASES = {
  aipa: "aipa-general",
  ai: "aipa-general",
  "ai-permissions": "aipa-general",
  permissions: "aipa-general",
  appearance: "aipa-appearance",
  behavior: "aipa-appearance",
  general: "aipa-appearance",
  pet: "aipa-appearance",
  extensions: "aipa-extensions",
  animOverrides: "theme",
  recap: "sessions",
  "discord-presence": "remote-ssh",
  mobile: "remote-ssh",
  connectivity: "remote-ssh",
  about: "aipa-about",
  "about-aipa": "aipa-about",
  version: "aipa-about",
};

const KNOWN_TAB_IDS = new Set(SIDEBAR_TABS.map((tab) => tab.id));

function resolveTabId(tabId) {
  if (typeof tabId !== "string" || !tabId) return null;
  const resolved = TAB_ALIASES[tabId] || tabId;
  return KNOWN_TAB_IDS.has(resolved) ? resolved : null;
}

// AIPA's labels live with the adapter (the panel's own table), so the sidebar
// and the panel never disagree about what a page is called.
function aipaTabLabel(tabId) {
  const api = globalThis.ClawdSettingsTabAipa;
  if (api && typeof api.label === "function") return api.label(tabId);
  return tabId;
}

function getTabIcon(tabId) {
  const icons = globalThis.ClawdSettingsIcons;
  if (icons && typeof icons.getIcon === "function") return icons.getIcon(tabId);
  return "";
}

let sidebarTabs = null;

function renderSidebar() {
  document.title = core.helpers.t("settingsWindowTitle");
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  const panels = sidebarTabs?.panels;
  if (sidebarTabs) sidebarTabs.dispose();
  sidebar.innerHTML = "";
  if (
    globalThis.ClawdSettingsDoctorModal
    && typeof globalThis.ClawdSettingsDoctorModal.renderSidebarIndicator === "function"
  ) {
    globalThis.ClawdSettingsDoctorModal.renderSidebarIndicator(sidebar, core);
  }
  sidebarTabs = core.helpers.buildTabs({
    id: "settings-navigation",
    ariaLabel: core.helpers.t("settingsWindowTitle"),
    orientation: "vertical",
    className: "settings-sidebar-tabs",
    buttonClassName: "sidebar-item",
    value: core.state.activeTab,
    panels,
    options: SIDEBAR_TABS.map((tab) => ({ ...tab, value: tab.id, disabled: tab.available === false })),
    onChange: (value) => core.ops.selectTab(value),
    renderLabel(item, tab) {
      // The group-start rule survives the flat list: it is still a property of
      // an entry, so a future band boundary can be expressed without headings.
      item.classList.toggle("sidebar-item-group-start", tab.sectionStart === true);
      // Icons come from the bundled settings-icons.js, never user input.
      const text = aipaTabLabel(tab.id);
      item.innerHTML =
        `<span class="sidebar-item-icon" aria-hidden="true">${getTabIcon(tab.iconId || tab.id)}</span>` +
        `<span class="sidebar-item-label">${core.helpers.escapeHtml(text)}</span>`;
    },
  });
  sidebar.appendChild(sidebarTabs.element);
}

function renderPlaceholder(parent) {
  const div = document.createElement("div");
  div.className = "placeholder";
  div.innerHTML =
    `<div class="placeholder-icon">${getTabIcon("placeholder")}</div>` +
    `<div class="placeholder-title">${core.helpers.escapeHtml(core.helpers.t("placeholderTitle"))}</div>` +
    `<div class="placeholder-desc">${core.helpers.escapeHtml(core.helpers.t("placeholderDesc"))}</div>`;
  parent.appendChild(div);
}

function renderContent() {
  const content = document.getElementById("content");
  if (!content) return;
  core.ops.clearMountedControls();
  content.innerHTML = "";
  if (!sidebarTabs) renderSidebar();
  sidebarTabs.setValue(core.state.activeTab);
  for (const panel of sidebarTabs.panels.values()) {
    panel.innerHTML = "";
    content.appendChild(panel);
  }
  const panel = sidebarTabs.panels.get(core.state.activeTab);
  // One page head for every page. The AIPA pages hid the panel's own header
  // when the window took over its chrome, and the fork pages each drew their
  // own h1 — so a fused page could start with a bare row and no name at all.
  // The window names the page once, here; the pages' own headings are hidden.
  const tabEntry = SIDEBAR_TABS.find((t) => t.id === core.state.activeTab);
  if (tabEntry && panel) {
    const head = document.createElement("header");
    head.className = "page-head";
    const title = document.createElement("h1");
    title.className = "page-head-title";
    const aipaApi = globalThis.ClawdSettingsTabAipa;
    const isAipa = aipaApi && typeof aipaApi.isAipaTab === "function"
      ? aipaApi.isAipaTab(tabEntry.id)
      : tabEntry.group === "aipa";
    title.textContent = (isAipa ? aipaTabLabel(tabEntry.id) : core.helpers.t(tabEntry.labelKey))
      || tabEntry.id;
    head.appendChild(title);
    panel.prepend(head);
  }
  const tab = core.tabs[core.state.activeTab];
  if (tab && typeof tab.render === "function") {
    tab.render(panel, core);
  } else {
    renderPlaceholder(panel);
  }
}

core.ops.installRenderHooks({
  sidebar: renderSidebar,
  content: renderContent,
});

// ── Skin ──────────────────────────────────────────────────────────────────
// The window is created in the ring's two-value mode and the whole page keys
// its palette on `<html data-mode>`. main re-sends the mode when AIPA's theme
// or the OS changes while the window is open.
function applyWindowMode(mode) {
  const next = mode === "light" ? "light" : "dark";
  document.documentElement.dataset.mode = next;
  if (globalThis.ClawdSettingsTabAipa && typeof globalThis.ClawdSettingsTabAipa.applyMode === "function") {
    globalThis.ClawdSettingsTabAipa.applyMode(next);
  }
}

applyWindowMode(window.settingsAPI && window.settingsAPI.initialMode);
if (window.settingsAPI && typeof window.settingsAPI.onModeChanged === "function") {
  window.settingsAPI.onModeChanged(applyWindowMode);
}

// AIPA's four pages come first: they wrap the pet surface's Settings panel,
// which this window hosts unchanged (see settings-tab-aipa.js).
if (globalThis.ClawdSettingsTabAipa) globalThis.ClawdSettingsTabAipa.init(core);
globalThis.ClawdSettingsTabGeneral.init(core);
globalThis.ClawdSettingsTabPet.init(core);
globalThis.ClawdSettingsTabNotifications.init(core);
globalThis.ClawdSettingsTabSessions.init(core);
globalThis.ClawdSettingsTabPermissions.init(core);
globalThis.ClawdSettingsTabAgents.init(core);
globalThis.ClawdSettingsTabTheme.init(core);
// Not a top-level tab anymore — it provides the "on / off" subtab that
// ClawdSettingsTabAnimOverrides renders. init() just wires up the core refs.
globalThis.ClawdSettingsTabAnimMap.init(core);
globalThis.ClawdSettingsTabAnimOverrides.init(core);
globalThis.ClawdSettingsTabShortcuts.init(core);
if (globalThis.ClawdSettingsTabTelegramApproval) globalThis.ClawdSettingsTabTelegramApproval.init(core);
if (globalThis.ClawdSettingsTabDiscordPresence) globalThis.ClawdSettingsTabDiscordPresence.init(core);
if (globalThis.ClawdSettingsTabRecap) globalThis.ClawdSettingsTabRecap.init(core);
// The fork's About tab is no longer mounted: AIPA's own About page (aipa-about)
// is the only one, and every old route resolves there.
if (globalThis.ClawdSettingsTabRemoteSsh) globalThis.ClawdSettingsTabRemoteSsh.init(core);
if (globalThis.ClawdSettingsTabMobile) globalThis.ClawdSettingsTabMobile.init(core);

// ── Fused pages ────────────────────────────────────────────────────────────
// A fused page is not a rewrite of either side: each part renders into its own
// block inside the page, in order, separated by a hairline and the part's
// micro-title. The blocks are auto-height columns inside the `.content`
// scroller, so the AIPA panel's rows and the fork's sections both paint and the
// pane scrolls the whole page exactly once.
function fusedPartSource(part) {
  if (part.kind === "mobile") {
    // The mobile pairing body has no standalone tab; it is exported by
    // settings-tab-mobile.js as a card body.
    const mobile = globalThis.ClawdSettingsTabMobile;
    if (!mobile || typeof mobile.renderChannelBody !== "function") return null;
    return {
      render(parent) { mobile.renderChannelBody(parent); },
    };
  }
  const tab = core.tabs[part.tab];
  return tab && typeof tab.render === "function" ? tab : null;
}

function installFusedTabs() {
  for (const tab of SIDEBAR_TABS) {
    if (!Array.isArray(tab.parts) || tab.parts.length < 2) continue;
    const sources = tab.parts.map(fusedPartSource);
    if (sources.some((source) => !source)) continue;
    const fused = {};
    // Keep tab-level hooks (patchInPlace, refreshRuntimeStatus, …); the first
    // part that exposes one owns it. Hooks the fused page does not provide fall
    // through to a full content render, which re-renders every part.
    for (const source of sources) {
      for (const key of Object.keys(source)) {
        if (key === "render" || key === "onExit" || key in fused) continue;
        fused[key] = source[key];
      }
    }
    fused.render = function renderFused(parent) {
      for (let i = 0; i < tab.parts.length; i += 1) {
        const part = tab.parts[i];
        if (i > 0) {
          const divider = document.createElement("div");
          divider.className = "settings-fused-divider";
          // The part's own <h1> is hidden by CSS; the divider keeps the
          // section in the document outline for screen readers.
          divider.setAttribute("role", "heading");
          divider.setAttribute("aria-level", "2");
          divider.textContent = aipaTabLabel(part.sectionLabel);
          parent.appendChild(divider);
        }
        const body = document.createElement("div");
        body.className = "settings-fused-part" + (i > 0 ? " is-continued" : "");
        if (part.kind === "aipa") body.classList.add("aipa-page-fused");
        parent.appendChild(body);
        sources[i].render(body, core);
      }
    };
    fused.onExit = function onFusedExit(coreApi) {
      for (const source of sources) {
        if (typeof source.onExit === "function") source.onExit(coreApi);
      }
    };
    core.tabs[tab.id] = fused;
  }
}

installFusedTabs();

// The window's title strip (frameless — see settings-window.js). The name is
// the window title in the current language; the close is the same quiet ✕ the
// 550px pet surfaces carry, and it is the window's only chrome control.
(function initSurfaceRow() {
  const nameEl = document.getElementById("settingsSurfaceName");
  const closeEl = document.getElementById("settingsSurfaceClose");
  if (nameEl) nameEl.textContent = core.helpers.t("settingsWindowTitle");
  if (closeEl) {
    closeEl.addEventListener("click", () => { window.close(); });
  }
})();

core.ops.restoreNavigationState();
// A saved state may name a retired fork tab (the old `general`, `permissions`,
// `recap`, …) or the untouched initial id. Normalize it to the fused page that
// now carries that content; an unknown id falls back to the first page.
(function normalizeRestoredTab() {
  const resolved = resolveTabId(core.state.activeTab) || "aipa-general";
  core.state.activeTab = resolved;
  if (core.runtime) core.runtime.persistedSettingsTab = resolved;
})();

function selectRequestedTab(tab) {
  // Routes name the fused id, the retired fork tab, or an AIPA page name. An
  // unknown id is ignored and the restored tab stays.
  const resolved = resolveTabId(tab);
  if (resolved) core.ops.selectTab(resolved, { persist: false });
}
if (window.settingsAPI && typeof window.settingsAPI.onRequestedTab === "function") {
  window.settingsAPI.onRequestedTab(selectRequestedTab);
}
if (window.settingsAPI && typeof window.settingsAPI.consumeRequestedTab === "function") {
  selectRequestedTab(window.settingsAPI.consumeRequestedTab());
}
if (typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => {
    core.ops.persistNavigationState();
    if (sidebarTabs) sidebarTabs.dispose();
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onChanged === "function") {
  window.settingsAPI.onChanged((payload) => core.ops.applyChanges(payload));
}

if (window.settingsAPI && typeof window.settingsAPI.onQuotaRingProvidersChanged === "function") {
  window.settingsAPI.onQuotaRingProvidersChanged((providers) => {
    const tab = core.tabs.sessions;
    if (tab && typeof tab.applyQuotaRingProviders === "function") tab.applyQuotaRingProviders(providers);
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onDeepseekBalanceStatusChanged === "function") {
  window.settingsAPI.onDeepseekBalanceStatusChanged((status) => {
    const tab = core.tabs.agents;
    if (tab && typeof tab.applyDeepseekBalanceStatus === "function") tab.applyDeepseekBalanceStatus(status);
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onAgentActivity === "function") {
  window.settingsAPI.onAgentActivity((payload) => {
    const tab = core.tabs.agents;
    if (tab && typeof tab.applyAgentActivity === "function") tab.applyAgentActivity(payload);
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onRecapChanged === "function") {
  window.settingsAPI.onRecapChanged(() => {
    const tab = core.tabs.recap;
    if (tab && typeof tab.applyDataChanged === "function") tab.applyDataChanged();
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onAnimationPreviewPosterReady === "function") {
  window.settingsAPI.onAnimationPreviewPosterReady((payload) => core.ops.applyAnimationPreviewPoster(payload));
}

if (window.settingsAPI && typeof window.settingsAPI.onShortcutRecordKey === "function") {
  window.settingsAPI.onShortcutRecordKey((payload) => core.ops.handleShortcutRecordKey(payload));
}

if (window.settingsAPI && typeof window.settingsAPI.onShortcutFailuresChanged === "function") {
  window.settingsAPI.onShortcutFailuresChanged((failures) => core.ops.applyShortcutFailures(failures));
}

if (window.settingsAPI && typeof window.settingsAPI.onRemoteApprovalStatusChanged === "function") {
  window.settingsAPI.onRemoteApprovalStatusChanged((payload) => {
    const tab = core.tabs[core.state.activeTab];
    if (tab && typeof tab.refreshRuntimeStatus === "function") {
      tab.refreshRuntimeStatus(payload);
    }
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onUpdateCheckStatus === "function") {
  window.settingsAPI.onUpdateCheckStatus((snapshot) => {
    // AIPA's About page does not consume the fork's update snapshot; keep the
    // value for anyone that reads it, but never require a `core.tabs.about`.
    if (core.runtime && core.runtime.about) {
      core.runtime.about.updateCheckSnapshot = snapshot || { state: "idle" };
    }
    const tab = core.tabs && core.tabs.about;
    if (tab && typeof tab.applyUpdateCheckStatus === "function") {
      tab.applyUpdateCheckStatus(snapshot || { state: "idle" });
    }
  });
}

if (window.settingsAPI && typeof window.settingsAPI.onOfficialThemeProgress === "function") {
  window.settingsAPI.onOfficialThemeProgress((progress) => core.ops.applyOfficialThemeProgress(progress));
}

if (window.settingsAPI && typeof window.settingsAPI.getShortcutFailures === "function") {
  window.settingsAPI.getShortcutFailures().then((failures) => {
    core.ops.applyShortcutFailures(failures);
  }).catch((err) => {
    console.warn("settings: getShortcutFailures failed", err);
  });
}

if (window.settingsAPI && typeof window.settingsAPI.getSnapshot === "function") {
  const tintOptionsPromise =
    typeof window.settingsAPI.getPetTintOptions === "function"
      ? window.settingsAPI.getPetTintOptions().catch((err) => {
        console.warn("settings: getPetTintOptions failed", err);
        return [];
      })
      : Promise.resolve([]);
  const accessoryOptionsPromise =
    typeof window.settingsAPI.getPetAccessoryOptions === "function"
      ? window.settingsAPI.getPetAccessoryOptions().catch((err) => {
        console.warn("settings: getPetAccessoryOptions failed", err);
        return [];
      })
      : Promise.resolve([]);
  const mouthAccessoryOptionsPromise =
    typeof window.settingsAPI.getPetMouthAccessoryOptions === "function"
      ? window.settingsAPI.getPetMouthAccessoryOptions().catch((err) => {
        console.warn("settings: getPetMouthAccessoryOptions failed", err);
        return [];
      })
      : Promise.resolve([]);
  Promise.all([
    window.settingsAPI.getSnapshot(),
    tintOptionsPromise,
    accessoryOptionsPromise,
    mouthAccessoryOptionsPromise,
  ]).then(([snapshot, petTintOptions, petAccessoryOptions, petMouthAccessoryOptions]) => {
    core.runtime.petTintOptions = Array.isArray(petTintOptions) ? petTintOptions : [];
    core.runtime.petAccessoryOptions = Array.isArray(petAccessoryOptions)
      ? petAccessoryOptions
      : [];
    core.runtime.petMouthAccessoryOptions = Array.isArray(petMouthAccessoryOptions)
      ? petMouthAccessoryOptions
      : [];
    core.ops.applyBootstrap(snapshot);
  });
}

if (window.settingsAPI && typeof window.settingsAPI.listAgents === "function") {
  window.settingsAPI.listAgents().then((list) => {
    core.ops.applyAgentMetadata(list);
  }).catch((err) => {
    console.warn("settings: listAgents failed", err);
    core.ops.applyAgentMetadata([]);
  });
}
