"use strict";

const core = globalThis.ClawdSettingsCore;

// Icons resolve via settings-icons.js at render time (keyed by tab id),
// not as emoji/unicode glyphs \u2014 those rendered inconsistently across
// system fonts and didn't dark-mode well.
//
// The first four are AIPA's own pages (settings-tab-aipa.js): the pet surface's
// Settings panel mounted whole, with the sidebar replacing its rail. The rest
// are the fork's original tabs, kept under a "Pet (advanced)" heading \u2014 this is
// the "\u5168\u91cf\u642c" the merged window is for: every page still renders, and the
// everyday ones are first.
const AIPA_TABS = [
  { id: "aipa-general", iconId: "permissions", available: true, group: "aipa", sectionStart: true },
  { id: "aipa-appearance", iconId: "theme", available: true, group: "aipa" },
  { id: "aipa-extensions", iconId: "remote-ssh", available: true, group: "aipa" },
  { id: "aipa-about", iconId: "about", available: true, group: "aipa" },
];

const FORK_TABS = [
  { id: "general", labelKey: "sidebarGeneral", available: true, group: "pet", sectionStart: true },
  { id: "pet", labelKey: "sidebarPet", available: true, group: "pet" },
  { id: "notifications", labelKey: "sidebarNotifications", available: true, group: "pet" },
  { id: "sessions", labelKey: "sidebarSessions", available: true, group: "pet" },
  { id: "permissions", labelKey: "sidebarPermissions", available: true, group: "pet" },
  { id: "agents", labelKey: "sidebarAgents", available: true, group: "pet" },
  { id: "remote-ssh", labelKey: "sidebarRemoteSsh", available: true, group: "pet" },
  { id: "discord-presence", labelKey: "sidebarDiscordPresence", available: true, group: "pet" },
  { id: "theme", labelKey: "sidebarTheme", available: true, group: "pet" },
  { id: "animOverrides", labelKey: "sidebarAnimOverrides", available: true, group: "pet" },
  { id: "shortcuts", labelKey: "sidebarShortcuts", available: true, group: "pet" },
  { id: "recap", labelKey: "sidebarRecap", available: true, group: "pet" },
];

const SIDEBAR_TABS = [...AIPA_TABS, ...FORK_TABS];

// Route vocabulary: AIPA's own ids and the panel's four page names both resolve
// to the adapter tab that hosts them, so `open({ tab: "pet" })` and an old
// saved "aipa-appearance" land on the same page.
const AIPA_TAB_IDS = {
  "aipa": "aipa-general",
  "ai-permissions": "aipa-general",
  "appearance": "aipa-appearance",
  "extensions": "aipa-extensions",
  // The fork's About page is gone; every old name for it lands on AIPA's own
  // About page (version, backup, diagnostics, runtime).
  "about": "aipa-about",
  "about-aipa": "aipa-about",
  "version": "aipa-about",
};

// AIPA's four page labels live with the adapter (the panel's own table), so the
// sidebar and the panel never disagree about what a page is called.
function aipaTabLabel(tab) {
  const api = globalThis.ClawdSettingsTabAipa;
  if (api && typeof api.label === "function") return api.label(tab.id);
  return tab.id;
}

// A group heading is drawn as a non-interactive row before the first tab of
// its group. The group itself is a property of the tab list, not a control.
const GROUP_HEADINGS = { aipa: "groupAipa", pet: "groupPet" };
const GROUP_TABLES = {
  en: { groupAipa: "AIPA", groupPet: "Pet (advanced)" },
  zh: { groupAipa: "AIPA", groupPet: "\u684c\u5ba0\uff08\u9ad8\u7ea7\uff09" },
  ko: { groupAipa: "AIPA", groupPet: "\ud3ab (\uace0\uae09)" },
  ja: { groupAipa: "AIPA", groupPet: "\u30da\u30c3\u30c8\uff08\u8a73\u7d30\uff09" },
  "pt-BR": { groupAipa: "AIPA", groupPet: "Pet (avan\u00e7ado)" },
  es: { groupAipa: "AIPA", groupPet: "Mascota (avanzado)" },
};

function groupHeadingText(groupId) {
  const lang = String((core.state && core.state.snapshot && core.state.snapshot.lang) || "en");
  const table = GROUP_TABLES[lang] || GROUP_TABLES[lang.split("-")[0]] || GROUP_TABLES.en;
  return table[GROUP_HEADINGS[groupId]] || "";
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
    options: SIDEBAR_TABS.map((tab) => ({ ...tab, value: tab.id, disabled: !tab.available })),
    onChange: (value) => core.ops.selectTab(value),
    renderLabel(item, tab) {
      item.classList.toggle("sidebar-item-group-start", tab.sectionStart === true);
      item.classList.toggle("sidebar-item-aipa", tab.group === "aipa");
      // Icons come from the bundled settings-icons.js, never user input.
      const text = tab.group === "aipa" ? aipaTabLabel(tab) : core.helpers.t(tab.labelKey);
      item.innerHTML =
        `<span class="sidebar-item-icon" aria-hidden="true">${getTabIcon(tab.iconId || tab.id)}</span>` +
        `<span class="sidebar-item-label">${core.helpers.escapeHtml(text)}</span>` +
        (tab.available ? "" : `<span class="sidebar-item-soon">${core.helpers.escapeHtml(core.helpers.t("sidebarSoon"))}</span>`);
    },
  });
  // Group headings sit between the two bands. They are decoration for the
  // list, not controls: each one is a plain row, `aria-hidden` because the tab
  // list already names every page.
  const heading = document.createElement("div");
  heading.className = "sidebar-group-heading";
  heading.setAttribute("aria-hidden", "true");
  heading.textContent = groupHeadingText("pet");
  const firstFork = sidebarTabs.element.querySelector('[data-value="general"]');
  if (firstFork) sidebarTabs.element.insertBefore(heading, firstFork);

  const aipaHeading = document.createElement("div");
  aipaHeading.className = "sidebar-group-heading sidebar-group-heading-first";
  aipaHeading.setAttribute("aria-hidden", "true");
  aipaHeading.textContent = groupHeadingText("aipa");
  sidebarTabs.element.insertBefore(aipaHeading, sidebarTabs.element.firstChild);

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
const KNOWN_TAB_IDS = new Set(SIDEBAR_TABS.map((tab) => tab.id));
function selectRequestedTab(tab) {
  // AIPA routes name either vocabulary: one of the adapter's four ids, a fork
  // tab (`sessions`, `recap`), or an alias (`ai`, `appearance`, `about-aipa`).
  // An unknown id is ignored and the restored tab stays.
  if (typeof tab !== "string" || !tab) return;
  const resolved = AIPA_TAB_IDS[tab] || tab;
  if (KNOWN_TAB_IDS.has(resolved)) {
    core.ops.selectTab(resolved, { persist: false });
  }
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
