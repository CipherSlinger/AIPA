"use strict";

/**
 * clawd-settings-bridge.js — serve the merged Settings window's remaining IPC
 * channels from the embedded pet, instead of leaving them to the standalone
 * runtime that AIPA never constructs.
 *
 * Background: the Settings page is the upstream pet's own window. Its preload
 * (`preload-settings.js`) calls ~90 `settings:*` channels, but the standalone
 * registration lives in `settings-ipc.js`, wired only by the standalone
 * `main.js` together with an agent monitor, an SSH runtime, a LAN pairing
 * server and a recap journal the factory does not build. AIPA's embedded entry
 * (`clawd-factory.js`) registered 15 of them, so most tabs rendered and every
 * button answered "No handler registered".
 *
 * This module is the factory-side adapter, not a re-implementation. Each group
 * either constructs the upstream subsystem against what the factory already
 * has (theme loader, settings controller, pet window), or registers a small,
 * honest handler for an AIPA-native intent. Anything that cannot work without
 * the standalone runtime is registered to a shaped `{ status: "unavailable" }`
 * result so the tab shows a readable state rather than an uncaught IPC error.
 *
 * Registration never throws: a missing optional dependency skips only the
 * channels that depend on it (each handler re-checks at call time).
 */

const fs = require("fs");
const path = require("path");

// ── Quota ring providers ────────────────────────────────────────────────────
// The ring's provider list is the shared geometry helper's `accountQuota`
// view: only providers that actually carry a bucket (and any the user chose
// to show) are listed, so the Settings row never offers a checkbox for a
// provider that is not connected. AIPA's pet owns no Claude/Codex hook sink,
// so those buckets stay absent — which is what the row already renders as
// "no data" rather than a false positive.
const { listQuotaRingProviders } = require("./quota-ring-geometry");

function listQuotaRingProvidersFromSnapshot(accountQuota) {
  return listQuotaRingProviders({ accountQuota }, [], []);
}

// ── Text scale ──────────────────────────────────────────────────────────────
// Per-display scale lives in prefs; the Settings window sits on one display,
// so the slider tunes that one. The factory already applies zoom to the pet,
// its bubbles and the settings window itself through `applyTextScaleNow`.
function createTextScaleHelpers({ screen, getSettingsWindow, settingsController, clampTextScale }) {
  let preview = null; // { key, value } — transient, never persisted

  function getDisplayKeyForBounds(bounds) {
    if (!bounds) return null;
    try {
      const display = screen.getDisplayMatching(bounds);
      return display && display.id != null ? String(display.id) : null;
    } catch {
      return null;
    }
  }

  function getSettingsDisplayKey() {
    const win = getSettingsWindow();
    const fromWindow = win && !win.isDestroyed()
      ? getDisplayKeyForBounds(win.getBounds())
      : null;
    return fromWindow || (screen.getPrimaryDisplay ? String(screen.getPrimaryDisplay().id) : null);
  }

  function resolve(key) {
    if (preview && key && preview.key === key) return clampTextScale(preview.value);
    const byDisplay = (settingsController.get("textScaleByDisplay") || {})[key] || null;
    const fallback = Number(settingsController.get("textScale")) || 1;
    return clampTextScale(byDisplay == null ? fallback : byDisplay);
  }

  return {
    getSettingsDisplayKey,
    resolve,
    setPreview(value) {
      const n = Number(value);
      const key = getSettingsDisplayKey();
      preview = Number.isFinite(n) && key ? { key, value: clampTextScale(n) } : null;
    },
    clearPreview() {
      preview = null;
    },
    getTextScaleContext() {
      const key = getSettingsDisplayKey();
      return { percent: Math.round(resolve(key) * 100) };
    },
  };
}

function registerClawdSettingsBridge(deps = {}) {
  const ipcMain = deps.ipcMain;
  const app = deps.app;
  const dialog = deps.dialog;
  const shell = deps.shell;
  const BrowserWindow = deps.BrowserWindow;
  const settingsController = deps.settingsController;
  if (!ipcMain || !settingsController) return { dispose() {} };

  const getSettingsWindow = deps.getSettingsWindow || (() => null);
  const getActiveTheme = deps.getActiveTheme || (() => null);
  const getLang = deps.getLang || (() => "en");
  const getPetWindowBounds = deps.getPetWindowBounds || (() => null);
  const sendToRenderer = deps.sendToRenderer || (() => {});
  const themeLoader = deps.themeLoader || null;
  const rebuildAllMenus = deps.rebuildAllMenus || (() => {});
  const logWarn = deps.logWarn || ((...args) => console.warn(...args));

  // Every handler is wrapped so a thrown error becomes a shaped result rather
  // than an unhandled rejection in the renderer. Channels that need a
  // subsystem answer `{ status: "unavailable", reason }` when it is absent.
  const registered = [];
  const handlers = new Map(); // channel -> listener, for overlap checks and dispose
  function handle(channel, fn) {
    const listener = async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (err) {
        logWarn(`Clawd: ${channel} failed:`, err && err.message);
        return { status: "error", message: (err && err.message) || String(err) };
      }
    };
    try {
      ipcMain.handle(channel, listener);
      handlers.set(channel, listener);
      registered.push(channel);
    } catch (err) {
      // A duplicate registration is an ordering bug we want loud, not silent.
      logWarn(`Clawd: ${channel} already registered — leaving the existing handler:`, err && err.message);
    }
  }
  function unavailable(status = "unavailable", reason = "not-available-in-aipa") {
    return { status, reason };
  }

  // ── Snapshot / write paths the factory already owns ───────────────────────
  // These overlap handlers in clawd-factory.js; whoever registers first owns
  // them (Node's IPC registry is single-handler per channel and throws on the
  // second). The factory wins for the overlapping set, so nothing here fights
  // it — the guard above logs and skips.

  // ── Theme assets, sound, and the animation override family ────────────────
  // The factory already answers get-animation-overrides-data,
  // open-theme-assets-dir and preview-animation-override. The remaining two
  // are real file dialogs over the same override export format.
  const ANIMATION_EXPORT_STRINGS = {
    en: { saveTitle: "Export Animation Overrides", openTitle: "Import Animation Overrides",
      defaultName: (ts) => `clawd-animation-overrides-${ts}.json`, filter: "Clawd Animation Overrides" },
    zh: { saveTitle: "导出动画覆盖", openTitle: "导入动画覆盖",
      defaultName: (ts) => `clawd-animation-overrides-${ts}.json`, filter: "Clawd 动画覆盖" },
    ko: { saveTitle: "애니메이션 덮어쓰기 내보내기", openTitle: "애니메이션 덮어쓰기 가져오기",
      defaultName: (ts) => `clawd-animation-overrides-${ts}.json`, filter: "Clawd 애니메이션 덮어쓰기" },
  };
  function animationStrings() {
    return ANIMATION_EXPORT_STRINGS[getLang()] || ANIMATION_EXPORT_STRINGS.en;
  }
  function dialogParent(event) {
    try {
      return BrowserWindow.fromWebContents(event.sender) || getSettingsWindow() || null;
    } catch {
      return getSettingsWindow() || null;
    }
  }

  handle("settings:export-animation-overrides", async (event) => {
    if (!dialog || !dialog.showSaveDialog) return unavailable();
    const s = animationStrings();
    const snapshot = settingsController.getSnapshot() || {};
    const overrides = snapshot.themeOverrides || {};
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const result = await dialog.showSaveDialog(dialogParent(event), {
      title: s.saveTitle,
      defaultPath: s.defaultName(stamp),
      filters: [{ name: s.filter, extensions: ["json"] }],
    });
    if (!result || result.canceled || !result.filePath) return { status: "cancel" };
    const payload = {
      clawdAnimationOverrides: 1,
      version: 1,
      exportedAt: new Date().toISOString(),
      clawdVersion: app ? app.getVersion() : "0.0.0",
      themes: overrides,
    };
    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), "utf8");
    return { status: "ok", path: result.filePath, themeCount: Object.keys(overrides).length };
  });

  handle("settings:import-animation-overrides", async (event) => {
    if (!dialog || !dialog.showOpenDialog) return unavailable();
    const s = animationStrings();
    const picked = await dialog.showOpenDialog(dialogParent(event), {
      title: s.openTitle,
      properties: ["openFile"],
      filters: [{ name: s.filter, extensions: ["json"] }],
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { status: "cancel" };
    }
    const text = fs.readFileSync(picked.filePaths[0], "utf8");
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || typeof parsed.clawdAnimationOverrides !== "number") {
      return { status: "error", message: "file is not a Clawd animation overrides export" };
    }
    const result = await settingsController.applyCommand("importAnimationOverrides", {
      version: parsed.version || parsed.clawdAnimationOverrides,
      themes: parsed.themes,
      mode: "merge",
    });
    if (result && result.status === "ok") {
      return { status: "ok", path: picked.filePaths[0], themeCount: result.importedThemeCount || 0 };
    }
    return result || { status: "error", message: "import failed" };
  });

  // Reactions are played by the pet renderer. Absent a renderer, saying so is
  // honest; the tab's preview button then does nothing visible.
  handle("settings:preview-reaction", (_event, payload) => {
    const file = payload && typeof payload === "object" ? payload.file : null;
    if (typeof file !== "string" || !file) {
      return { status: "error", message: "previewReaction.file must be a non-empty string" };
    }
    const durationMs = Number(payload.durationMs);
    sendToRenderer(
      "play-click-reaction",
      file,
      Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1600,
      { settingsPreview: true },
    );
    return { status: "ok" };
  });

  // ── Sound: preview and overrides ─────────────────────────────────────────
  const SOUND_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"]);
  const SOUND_DIALOG_STRINGS = {
    en: { title: "Choose a sound file", filter: "Audio" },
    zh: { title: "选择音效文件", filter: "音频" },
    ko: { title: "음향 파일 선택", filter: "오디오" },
  };
  function soundStrings() {
    return SOUND_DIALOG_STRINGS[getLang()] || SOUND_DIALOG_STRINGS.en;
  }

  handle("settings:get-preview-sound-url", () => {
    try {
      return themeLoader && typeof themeLoader.getPreviewSoundUrl === "function"
        ? themeLoader.getPreviewSoundUrl()
        : null;
    } catch {
      return null;
    }
  });

  handle("settings:pick-sound-file", async (event, payload) => {
    if (!themeLoader || !dialog) return unavailable();
    const soundName = payload && payload.soundName;
    if (typeof soundName !== "string" || !/^[a-zA-Z0-9_-]+$/.test(soundName)) {
      return { status: "error", message: "pickSoundFile.soundName must be a plain name" };
    }
    const theme = getActiveTheme();
    if (!theme) return { status: "error", message: "no active theme" };
    if (!theme.sounds || !theme.sounds[soundName]) {
      return { status: "error", message: `sound "${soundName}" not declared by the active theme` };
    }
    const overridesDir = themeLoader.getSoundOverridesDir(theme._id);
    if (!overridesDir) return { status: "error", message: "sound overrides directory unavailable" };
    const s = soundStrings();
    const picked = await dialog.showOpenDialog(dialogParent(event), {
      title: s.title,
      filters: [{ name: s.filter, extensions: [...SOUND_EXTS].map((ext) => ext.slice(1)) }],
      properties: ["openFile"],
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { status: "cancel" };
    }
    const sourcePath = picked.filePaths[0];
    const ext = path.extname(sourcePath).toLowerCase();
    if (!SOUND_EXTS.has(ext)) return { status: "error", message: `unsupported audio extension: ${ext}` };
    fs.mkdirSync(overridesDir, { recursive: true });
    const destFilename = `${soundName}${ext}`;
    fs.copyFileSync(sourcePath, path.join(overridesDir, destFilename));
    const result = await settingsController.applyCommand("setSoundOverride", {
      themeId: theme._id,
      soundName,
      file: destFilename,
      originalName: path.basename(sourcePath),
    });
    if (!result || result.status !== "ok") {
      return result || { status: "error", message: "setSoundOverride failed" };
    }
    return { status: "ok", file: destFilename };
  });

  handle("settings:preview-sound", (_event, payload) => {
    if (!themeLoader) return unavailable();
    const soundName = payload && payload.soundName;
    if (typeof soundName !== "string" || !soundName) {
      return { status: "error", message: "previewSound.soundName must be a non-empty string" };
    }
    const url = themeLoader.getSoundUrl(soundName);
    if (!url) return { status: "error", message: "sound unavailable" };
    sendToRenderer("play-sound", { url, volume: 1 });
    return { status: "ok" };
  });

  handle("settings:open-sound-overrides-dir", async () => {
    if (!themeLoader || !shell) return unavailable();
    const theme = getActiveTheme();
    if (!theme) return { status: "error", message: "no active theme" };
    const dir = themeLoader.getSoundOverridesDir(theme._id);
    if (!dir) return { status: "error", message: "sound overrides directory unavailable" };
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* already there */ }
    const failure = await shell.openPath(dir);
    return failure ? { status: "error", message: failure } : { status: "ok", path: dir };
  });

  // ── Size and text-scale preview ──────────────────────────────────────────
  const SIZE_KEY_RE = /^P:\d+(?:\.\d+)?$/;
  const isValidSizeKey = (value) => typeof value === "string" && SIZE_KEY_RE.test(value);
  const clampTextScale = (value) => Math.min(2, Math.max(0.5, Number(value) || 1));
  const textScale = createTextScaleHelpers({
    screen: deps.screen,
    getSettingsWindow,
    settingsController,
    clampTextScale,
  });

  handle("settings:begin-size-preview", () => {
    // Nothing to protect: the embedded factory resizes the pet on commit only.
    return { status: "ok", noop: true };
  });
  handle("settings:preview-size", (_event, value) => {
    if (!isValidSizeKey(value)) {
      return { status: "error", message: `invalid preview size "${value}"` };
    }
    if (typeof deps.previewSize === "function") deps.previewSize(value);
    return { status: "ok" };
  });
  handle("settings:end-size-preview", async (_event, value) => {
    if (value !== null && value !== undefined && !isValidSizeKey(value)) {
      return { status: "error", message: `invalid preview size "${value}"` };
    }
    if (!value) return { status: "ok", noop: true };
    // The standalone build routes the commit through `command:resizePet`,
    // whose `deps.resizePet` is the menu's `resizeWindow` (physical resize,
    // hit box, bubble reposition, prefs flush). The embedded controller has
    // no such dep, so take the same closure directly when the factory offers
    // it and fall back to the command otherwise.
    if (typeof deps.resizePet === "function") {
      try {
        deps.resizePet(value);
        return { status: "ok" };
      } catch (err) {
        return { status: "error", message: (err && err.message) || String(err) };
      }
    }
    return settingsController.applyCommand("resizePet", value);
  });
  handle("settings:preview-text-scale", (_event, value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return { status: "error", message: `invalid text scale "${value}"` };
    textScale.setPreview(n);
    if (typeof deps.applyTextScale === "function") deps.applyTextScale();
    return { status: "ok" };
  });
  handle("settings:end-text-scale-preview", () => {
    textScale.clearPreview();
    if (typeof deps.applyTextScale === "function") deps.applyTextScale();
    return { status: "ok" };
  });
  handle("settings:get-text-scale-context", () => textScale.getTextScaleContext());
  handle("settings:get-size-context", () => {
    return typeof deps.getSizeContext === "function" ? deps.getSizeContext() : null;
  });

  // ── Recaps (Footprints) ─────────────────────────────────────────────────
  // AIPA's embedded pet never constructed the recap journal, so there is
  // nothing recorded and nothing to clear. Answer in the shape the tab
  // understands: "unavailable" renders the tab's own empty state, while a
  // per-period empty aggregate would claim "zero activity" it cannot know.
  handle("settings:recap-query", async (_event, period) => {
    if (!["today", "week", "month", "year"].includes(period)) {
      return { status: "error", reason: "invalid-period" };
    }
    if (typeof deps.queryRecap === "function") return deps.queryRecap(period);
    return unavailable("unavailable", "recap-runtime-not-started");
  });
  handle("settings:recap-clear", () => {
    if (typeof deps.clearRecap === "function") return deps.clearRecap();
    return unavailable("unavailable", "recap-runtime-not-started");
  });

  // ── Roam fence ──────────────────────────────────────────────────────────
  // The embedded pet has no roam fence (see the `roamFence: null` context in
  // the factory); roam stays inside the clamp region.
  handle("settings:get-roam-fence", () => {
    if (deps.roamFenceSettings) return deps.roamFenceSettings.getStatus();
    return { status: "unavailable", fence: null, reason: "roam-fence-not-supported" };
  });
  handle("settings:select-roam-fence", async () => {
    if (!deps.roamFenceSettings || !deps.roamFencePicker) return unavailable();
    const picked = await deps.roamFencePicker.selectArea({ lang: getLang() });
    if (!picked || picked.status !== "ok") return picked || { status: "cancel" };
    return deps.roamFenceSettings.saveFence(picked.fence);
  });
  handle("settings:clear-roam-fence", () => {
    if (deps.roamFenceSettings) return deps.roamFenceSettings.clearFence();
    return { status: "unavailable", reason: "roam-fence-not-supported" };
  });

  // ── Quota providers ─────────────────────────────────────────────────────
  // `deps.getQuotaRingProviders` is the single source when present (the
  // factory passes the same geometry helper the ring uses). The snapshot
  // fallback exists for tests and for a future account-quota journal.
  handle("settings:get-quota-source-count", () => {
    try {
      return typeof deps.getQuotaSourceCount === "function" ? deps.getQuotaSourceCount() : 0;
    } catch {
      return 0;
    }
  });
  handle("settings:get-quota-ring-providers", () => {
    try {
      if (typeof deps.getQuotaRingProviders === "function") return deps.getQuotaRingProviders();
      return listQuotaRingProvidersFromSnapshot(
        typeof deps.getAccountQuotaSnapshot === "function" ? deps.getAccountQuotaSnapshot() : [],
      );
    } catch {
      return [];
    }
  });
  handle("settings:quota-test-notification", () => {
    // The embedded build has no tray balloon owner; a notification still
    // proves the switch and the copy. Refuse cleanly when Notification is
    // unavailable rather than pretending one was shown.
    if (typeof deps.testQuotaNotification === "function") return deps.testQuotaNotification();
    return { ok: false, code: "NOTIFICATIONS_UNAVAILABLE" };
  });

  // ── Kimi / DeepSeek quota ───────────────────────────────────────────────
  handle("settings:kimi-quota-status", () => {
    const runtime = deps.kimiQuotaRuntime;
    return runtime && typeof runtime.getStatus === "function"
      ? runtime.getStatus()
      : unavailable("error", "runtime-unavailable");
  });
  handle("settings:kimi-quota-connect", async (_event, payload) => {
    const runtime = deps.kimiQuotaRuntime;
    if (!runtime || typeof runtime.connect !== "function") return unavailable("error", "runtime-unavailable");
    if (!payload || typeof payload.apiKey !== "string") {
      return { status: "error", reason: "invalid-credential-input" };
    }
    return runtime.connect(payload.apiKey);
  });
  handle("settings:kimi-quota-refresh", () => {
    const runtime = deps.kimiQuotaRuntime;
    return runtime && typeof runtime.refresh === "function" ? runtime.refresh() : unavailable("error", "runtime-unavailable");
  });
  handle("settings:kimi-quota-reconnect", () => {
    const runtime = deps.kimiQuotaRuntime;
    return runtime && typeof runtime.reconnect === "function" ? runtime.reconnect() : unavailable("error", "runtime-unavailable");
  });
  handle("settings:kimi-quota-disconnect", () => {
    const runtime = deps.kimiQuotaRuntime;
    return runtime && typeof runtime.disconnect === "function" ? runtime.disconnect() : unavailable("error", "runtime-unavailable");
  });
  handle("settings:kimi-quota-forget", () => {
    const runtime = deps.kimiQuotaRuntime;
    return runtime && typeof runtime.forget === "function" ? runtime.forget() : unavailable("error", "runtime-unavailable");
  });

  handle("settings:deepseek-balance-status", () => {
    const runtime = deps.deepseekBalanceRuntime;
    return runtime && typeof runtime.getStatus === "function"
      ? runtime.getStatus()
      : unavailable("error", "runtime-unavailable");
  });
  handle("settings:deepseek-balance-connect", async (_event, payload) => {
    const runtime = deps.deepseekBalanceRuntime;
    if (!runtime || typeof runtime.connect !== "function") return unavailable("error", "runtime-unavailable");
    if (!payload || typeof payload.apiKey !== "string") {
      return { status: "error", reason: "invalid-credential-input" };
    }
    return runtime.connect(payload.apiKey);
  });
  handle("settings:deepseek-balance-reconnect", () => {
    const runtime = deps.deepseekBalanceRuntime;
    return runtime && typeof runtime.reconnect === "function" ? runtime.reconnect() : unavailable("error", "runtime-unavailable");
  });
  handle("settings:deepseek-balance-disconnect", () => {
    const runtime = deps.deepseekBalanceRuntime;
    return runtime && typeof runtime.disconnect === "function" ? runtime.disconnect() : unavailable("error", "runtime-unavailable");
  });
  handle("settings:deepseek-balance-forget", () => {
    const runtime = deps.deepseekBalanceRuntime;
    return runtime && typeof runtime.forget === "function" ? runtime.forget() : unavailable("error", "runtime-unavailable");
  });

  // ── Themes: official catalog, user zip, Codex pets ──────────────────────
  // These delegate to the managers the factory may already own. When it does
  // not, the shaped answer is what the tab's empty state expects.
  handle("settings:list-official-themes", async () => {
    const manager = deps.officialThemeMain;
    if (!manager || typeof manager.listOfficialThemes !== "function") {
      return { status: "error", catalogStatus: "invalid", catalogVersion: null,
        checkedAt: null, themes: [], message: "official themes are unavailable" };
    }
    try {
      if (typeof manager.refreshCatalog === "function") await manager.refreshCatalog();
      return await manager.listOfficialThemes({ catalogReady: true });
    } catch (err) {
      return { status: "error", catalogStatus: "offline", catalogVersion: null,
        checkedAt: null, themes: [], message: (err && err.message) || String(err) };
    }
  });
  handle("settings:install-official-theme", async (_event, themeId) => {
    const manager = deps.officialThemeMain;
    if (!manager || typeof manager.installTheme !== "function") return unavailable("error", "official-themes-unavailable");
    if (typeof themeId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(themeId)) {
      return { status: "error", message: "invalid official theme id" };
    }
    return manager.installTheme(themeId);
  });
  handle("settings:cancel-official-theme-install", () => {
    const manager = deps.officialThemeMain;
    return manager && typeof manager.cancelInstall === "function"
      ? manager.cancelInstall()
      : unavailable("error", "official-themes-unavailable");
  });
  handle("settings:uninstall-official-theme", async (_event, themeId) => {
    if (typeof themeId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(themeId)) {
      return { status: "error", message: "invalid official theme id" };
    }
    return settingsController.applyCommand("officialTheme.uninstall", { themeId });
  });
  handle("settings:confirm-uninstall-official-theme", async (event, themeId) => {
    if (!dialog || typeof themeId !== "string" || !themeId) return { confirmed: false };
    try {
      const { response } = await dialog.showMessageBox(dialogParent(event), {
        type: "warning", buttons: ["Uninstall", "Cancel"], defaultId: 1, cancelId: 1,
        message: `Uninstall theme "${themeId}"?`,
        detail: "The theme's files will be removed from disk.",
        noLink: true,
      });
      return { confirmed: response === 0 };
    } catch {
      return { confirmed: false };
    }
  });

  handle("settings:open-user-themes-dir", async () => {
    if (!themeLoader || typeof themeLoader.ensureUserThemesDir !== "function" || !shell) {
      return unavailable();
    }
    const dir = themeLoader.ensureUserThemesDir();
    if (!dir) return { status: "error", message: "user themes directory unavailable" };
    const failure = await shell.openPath(dir);
    return failure ? { status: "error", message: failure } : { status: "ok", path: dir };
  });
  handle("settings:import-user-theme-zip", async (event) => {
    if (!themeLoader || !dialog) return unavailable();
    const picked = await dialog.showOpenDialog(dialogParent(event), {
      properties: ["openFile"],
      filters: [{ name: "Clawd theme zip", extensions: ["zip"] }],
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { status: "cancel" };
    }
    try {
      const importer = require("./settings-theme-importer");
      const userThemesDir = themeLoader.ensureUserThemesDir();
      return importer.importUserThemeZip(picked.filePaths[0], { fs, path, userThemesDir });
    } catch (err) {
      return { status: "error", message: (err && err.message) || String(err) };
    }
  });

  const codexPets = () => deps.codexPetMain || null;
  handle("settings:refresh-codex-pets", () => {
    const manager = codexPets();
    return manager && typeof manager.refreshFromSettings === "function"
      ? manager.refreshFromSettings()
      : unavailable();
  });
  handle("settings:open-codex-pets-dir", () => {
    const manager = codexPets();
    return manager && typeof manager.openCodexPetsDir === "function"
      ? manager.openCodexPetsDir()
      : unavailable();
  });
  handle("settings:import-codex-pet-zip", (event) => {
    const manager = codexPets();
    return manager && typeof manager.importCodexPetZip === "function"
      ? manager.importCodexPetZip(event)
      : unavailable();
  });
  handle("settings:remove-codex-pet", (_event, themeId) => {
    const manager = codexPets();
    return manager && typeof manager.removeCodexPet === "function"
      ? manager.removeCodexPet(themeId)
      : unavailable();
  });

  // ── Pet customization catalogs ──────────────────────────────────────────
  // Pure tables; the module exists in the repo and carries no runtime state.
  let catalog = null;
  try { catalog = require("./pet-customization-catalog"); } catch { catalog = null; }
  handle("settings:get-pet-tint-options", () => (catalog ? catalog.listPetTintOptions() : []));
  handle("settings:get-pet-accessory-options", () => (catalog ? catalog.listPetAccessoryOptions() : []));
  handle("settings:get-pet-mouth-accessory-options", () =>
    (catalog ? catalog.listPetMouthAccessoryOptions() : []));

  // ── Updater, tutorial, external links, about ────────────────────────────
  // The factory owns check-for-updates / clear-update-error / get-about-info.
  handle("settings:copy-update-error", async (_event, copyText) => {
    const { clipboard } = require("electron");
    const text = String(copyText == null ? "" : copyText).slice(0, 8 * 1024);
    if (!text) return { status: "error", message: "empty update error report" };
    clipboard.writeText(text);
    return { status: "ok" };
  });
  handle("settings:get-startup-render-state", () => ({
    hardwareAccelerationDisabled: deps.getHardwareAccelerationDisabledAtStartup === true,
    petAlwaysOnTop: deps.getPetAlwaysOnTopAtStartup !== false,
  }));
  handle("settings:show-tutorial", () => unavailable("error", "tutorial-not-available-in-aipa"));
  handle("settings:open-external", async (_event, url) => {
    if (!shell) return unavailable();
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return { status: "error", message: "Invalid URL" };
    }
    await shell.openExternal(url);
    return { status: "ok" };
  });

  // ── Agents were already registered by the factory; these are the holes ──
  handle("settings:pick-agent-discovery-path", async (event, payload) => {
    if (!dialog) return unavailable();
    const kind = payload && payload.kind;
    if (kind !== "file" && kind !== "directory") {
      return { status: "error", message: "pickAgentDiscoveryPath.kind must be file or directory" };
    }
    const picked = await dialog.showOpenDialog(dialogParent(event), {
      properties: [kind === "file" ? "openFile" : "openDirectory"],
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { status: "cancel" };
    }
    return { status: "ok", path: picked.filePaths[0] };
  });
  handle("settings:claude-config-dirs", () => {
    try {
      const { effectiveClaudeConfigDirs } = require("../hooks/claude-config-dirs");
      const snapshot = settingsController.getSnapshot() || {};
      const claude = snapshot.agents && snapshot.agents["claude-code"];
      const entries = claude && Array.isArray(claude.configDirs) ? claude.configDirs : [];
      return {
        status: "ok",
        dirs: effectiveClaudeConfigDirs(entries).map((entry) => ({
          ...entry,
          exists: fs.existsSync(entry.dir),
        })),
      };
    } catch (err) {
      return { status: "error", message: `claude config dirs failed: ${err && err.message}` };
    }
  });
  handle("settings:pick-claude-config-dir", async (event) => {
    if (!dialog) return unavailable();
    const picked = await dialog.showOpenDialog(dialogParent(event), {
      properties: ["openDirectory", "showHiddenFiles", "createDirectory"],
    });
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { status: "cancel" };
    }
    return { status: "ok", path: picked.filePaths[0] };
  });
  handle("settings:detect-agent-installations", async (_event, opts) => {
    try {
      const { detectAgentInstallations } = require("./agent-installation-detector");
      return detectAgentInstallations({
        fs, path, now: Date.now, snapshot: settingsController.getSnapshot(),
        refreshWsl: !!(opts && opts.refreshWsl),
      });
    } catch (err) {
      logWarn("Clawd: settings:detect-agent-installations failed:", err && err.message);
      return { checkedAt: Date.now(), agents: [], customAgents: [], customTools: [],
        skippedAgentIds: [], wslAgents: [], wslDistros: [],
        wslSupported: process.platform === "win32", error: (err && err.message) || String(err) };
    }
  });
  handle("settings:dsh-notices", async () => {
    try {
      const { readDeepSeekHarnessNotices } = require("../hooks/dsh-install");
      const state = await readDeepSeekHarnessNotices({});
      const notices = [];
      for (const profile of ["web", "desktop"]) {
        for (const notice of (state && state[profile]) || []) {
          if (notice && !notice.acknowledged) {
            notices.push({ id: notice.id, profile: notice.profile, kind: notice.kind });
          }
        }
      }
      return { notices };
    } catch {
      return { notices: [] };
    }
  });
  handle("settings:dsh-notice-ack", async (_event, payload) => {
    const request = payload && typeof payload === "object" ? payload : {};
    if (request.profile !== "web" && request.profile !== "desktop") {
      return { status: "error", message: "invalid DeepSeek Harness notice profile" };
    }
    if (typeof request.id !== "string" || !request.id || request.id.length > 200) {
      return { status: "error", message: "invalid DeepSeek Harness notice id" };
    }
    try {
      const { acknowledgeDeepSeekHarnessNotice } = require("../hooks/dsh-install");
      const result = await acknowledgeDeepSeekHarnessNotice({}, { profile: request.profile, id: request.id });
      if (result && result.error) return { status: "error", message: result.error };
      return { status: "ok", found: !!(result && result.found === true) };
    } catch (err) {
      return { status: "error", message: (err && err.message) || String(err) };
    }
  });

  // ── Shortcuts: recording + failure list ─────────────────────────────────
  // `registerShortcut` writes go through settings:command; the recording
  // affordance is the Settings window's before-input-event, forwarded to the
  // page's own key parser. Failures come from the factory's global-shortcut
  // registry when one is supplied (the embedded pet keeps its chords private,
  // so the map is empty there — the page then shows the saved accelerators
  // without a conflict badge).
  const getShortcutFailures = typeof deps.getShortcutFailures === "function"
    ? deps.getShortcutFailures
    : () => ({});
  let recording = null;
  function stopRecording() {
    const win = getSettingsWindow();
    if (!recording || !win || win.isDestroyed()) { recording = null; return; }
    try { win.webContents.removeListener("before-input-event", recording.listener); } catch { /* gone */ }
    recording = null;
  }
  handle("settings:getShortcutFailures", () => {
    try {
      return getShortcutFailures() || {};
    } catch {
      return {};
    }
  });
  handle("settings:enterShortcutRecording", (_event, actionId) => {
    const win = getSettingsWindow();
    if (!win || win.isDestroyed()) return { status: "error", message: "settings window unavailable" };
    if (typeof actionId !== "string" || !actionId) {
      return { status: "error", message: "unknown shortcut action" };
    }
    stopRecording();
    const listener = (eventValue, input) => {
      if (!input || input.type !== "keyDown") return;
      eventValue.preventDefault();
      try {
        win.webContents.send("shortcut-record-key", {
          actionId,
          key: input.key,
          code: input.code,
          altKey: !!input.alt,
          ctrlKey: !!input.control,
          metaKey: !!input.meta,
          shiftKey: !!input.shift,
        });
      } catch { /* window closing */ }
    };
    win.webContents.on("before-input-event", listener);
    recording = { actionId, listener };
    return { status: "ok" };
  });
  handle("settings:exitShortcutRecording", () => {
    stopRecording();
    return { status: "ok" };
  });

  // ── Mobile pairing, remote SSH, Feishu, LAN: not present here ───────────
  // These need the standalone LAN bridge / SSH runtime. Register shaped
  // answers so the tabs' own `status !== "ok"` branches render a readable
  // empty state instead of an uncaught "No handler registered".
  handle("settings:mobile-connection-info", () =>
    ({ status: "error", message: "LAN bridge not available in AIPA" }));
  handle("settings:mobile-devices", () =>
    ({ status: "ok", devices: [], legacyActive: false }));
  handle("settings:refresh-mobile-pair-code", () =>
    ({ status: "error", message: "LAN bridge not available in AIPA" }));
  handle("settings:revoke-mobile-device", () => ({ status: "error", message: "LAN bridge not available in AIPA" }));
  handle("settings:revoke-mobile-legacy", () => ({ status: "error", message: "LAN bridge not available in AIPA" }));
  handle("settings:reset-mobile-access", () => ({ status: "error", message: "LAN bridge not available in AIPA" }));

  // Remote SSH: the preload exposes a whole `window.remoteSsh` surface. AIPA
  // has no SSH runtime, so every call answers "unavailable" with the shape the
  // tab's list handler already checks (`status === "ok"` gates the rows), and
  // the profile list from prefs still renders so the tab is not blank.
  const remoteSshChannels = {
    "remoteSsh:list-statuses": () => ({ status: "ok", statuses: [] }),
    "remoteSsh:status": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:connect": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:disconnect": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:cleanup": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:deploy": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:set-runtime-mode": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:force-revoke": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:authenticate": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
    "remoteSsh:open-terminal": () => ({ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }),
  };
  for (const [channel, fn] of Object.entries(remoteSshChannels)) handle(channel, fn);

  // ── Doctor (the header pill and the Agents-tab badges) ──────────────────
  // The preload exposes `window.doctor`, and the window header calls it on
  // boot. The standalone build registers these through doctor-ipc.js, which
  // needs the hook server; the factory does own that server, so pass it when
  // available and otherwise answer with a shaped verdict (the pill reads
  // "Unknown", which is the truthful state when nothing can be checked).
  const server = deps.server || null;
  let doctorIpc = null;
  try {
    if (deps.enableDoctorIpc !== false && server) {
      const { registerDoctorIpc } = require("./doctor-ipc");
      doctorIpc = { dispose() {} };
      registerDoctorIpc({
        ipcMain, app, shell, server,
        getPrefsSnapshot: () => settingsController.getSnapshot(),
        getPrefsReadFailure: () => settingsController.hasReadFailure
          ? settingsController.hasReadFailure() === true : false,
        getPrefsRecovered: () => false,
        getPrefsRecoveryBackupFailed: () => false,
        getFeishuApprovalSecrets: () => ({}),
        getDoNotDisturb: () => false,
        getLocale: () => getLang(),
        resolveAgentDisplayName: (id) => id,
        getRemoteSshStatuses: () => [],
        platform: process.platform,
      });
      registered.push("doctor:run-checks", "doctor:get-report", "doctor:codex-hook-health",
        "doctor:claude-hook-health", "doctor:test-connection", "doctor:open-clawd-log");
      doctorIpc.dispose = () => {
        for (const channel of ["doctor:run-checks", "doctor:get-report", "doctor:codex-hook-health",
          "doctor:claude-hook-health", "doctor:test-connection", "doctor:open-clawd-log"]) {
          try { ipcMain.removeHandler(channel); } catch { /* gone */ }
        }
      };
    }
  } catch (err) {
    logWarn("Clawd: doctor IPC not registered:", err && err.message);
    doctorIpc = null;
  }
  if (!doctorIpc) {
    const shaped = {
      "doctor:run-checks": () => ({ generatedAt: new Date().toISOString(), checks: [], items: [],
        summary: { ok: 0, warn: 0, error: 0, unknown: 1 } }),
      "doctor:get-report": () => ({ text: "Doctor is unavailable in this build.", items: [] }),
      "doctor:test-connection": () => ({ status: "unavailable" }),
      "doctor:open-clawd-log": () => ({ status: "unavailable" }),
      "doctor:codex-hook-health": () => ({ available: false, healthy: null, status: "unknown" }),
      "doctor:claude-hook-health": () => ({ available: false, healthy: null, status: "unknown" }),
    };
    for (const [channel, fn] of Object.entries(shaped)) handle(channel, fn);
  }

  // ── Dashboard (a fire-and-forget send in the preload) ──────────────────
  // The pet dashboard is a standalone surface AIPA does not mount. The
  // preload sends `settings:open-dashboard` without an answer, so there is
  // nothing to return; a listener that logs once keeps the missing surface
  // diagnosable from the main log instead of vanishing silently.
  let dashboardRequestedLogged = false;
  function onOpenDashboard() {
    if (dashboardRequestedLogged) return;
    dashboardRequestedLogged = true;
    logWarn("Clawd: Settings asked for the pet dashboard, which AIPA does not mount");
  }
  try {
    ipcMain.on("settings:open-dashboard", onOpenDashboard);
    registered.push("settings:open-dashboard");
  } catch (err) {
    logWarn("Clawd: settings:open-dashboard listener failed:", err && err.message);
  }

  return {
    dispose() {
      stopRecording();
      try { ipcMain.removeListener("settings:open-dashboard", onOpenDashboard); } catch { /* gone */ }
      for (const channel of registered.splice(0)) {
        if (channel === "settings:open-dashboard") continue;
        try { ipcMain.removeHandler(channel); } catch { /* already replaced */ }
      }
    },
  };
}

module.exports = {
  registerClawdSettingsBridge,
  listQuotaRingProvidersFromSnapshot,
  __test: { createTextScaleHelpers },
};