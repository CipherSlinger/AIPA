# Pet Settings backend — wiring the merged Settings window to AIPA

Status: implemented (see §7). This document is the inventory the user asked
for: every `settings:*` channel the merged Settings page calls, how it is
served now, and why anything still answers `unavailable`.

## 1. The problem, measured

The merged Settings window (`src/main/clawd/src/settings-*.js`, 17 tabs) is the
upstream pet's own window. Its preload `preload-settings.js` invokes **80**
`settings:*` channels (plus `doctor:*` and `remoteSsh:*` surfaces). AIPA's
embedded entry `clawd-factory.js` registered **15** of them. The module that
registers the rest — `settings-ipc.js:registerSettingsIpc()` — is wired only by
the standalone `main.js` (~line 5600), together with an agent monitor, an SSH
runtime, a LAN pairing server and a recap journal the embedded pet never builds.
Result: tabs rendered, and most buttons rejected with
`Error: No handler registered for 'settings:…'`.

The 15 the factory already served: `get-snapshot`, `update`, `command`,
`get-animation-overrides-data`, `open-theme-assets-dir`,
`preview-animation-override`, `list-themes`, `confirm-remove-theme`,
`list-agents`, `get-about-info`, `check-for-updates`, `clear-update-error`,
`open-pet-surface`, `confirm-disable-claude-hooks`,
`confirm-disconnect-claude-hooks` (last two are internal to the factory's own
panel, not preload channels).

## 2. What was built

Two new modules, both loaded from `clawd-factory.js` after the factory's own
handlers (so the factory keeps every channel it already owns):

| Module | Role |
| --- | --- |
| `src/main/clawd/src/clawd-settings-bridge.js` | `registerClawdSettingsBridge(deps)` — registers every remaining preload channel the embedded pet can answer. Optional subsystems are guarded at call time; registration never throws. Returns `{ dispose() }`. |
| `src/main/clawd/src/clawd-quota-embedded.js` | `createEmbeddedQuotaRuntimes(...)` — constructs the upstream Kimi and DeepSeek quota runtimes against AIPA's `userData`, plus the `state-account-quota` store their commits feed. |

`clawd-factory.js` supplies: settings controller, theme loader, pet window
getters, `screen`, the hook server (for Doctor), and closures for text-scale
zoom, size-slider context, live size preview and quota snapshot. All are
released on shutdown (the factory's `onQuit` hook disposes the bridge and the
quota runtimes).

Nothing in this change edits locale JSON, `i18n.js`, `settings-i18n.js`, the
built-in plugins, or any of the reserved `src/main/*` modules listed in the
task.

## 3. Classification

Class **A**: the upstream subsystem exists in the repo and was constructed (or
can be) from what the factory already owns.
Class **B**: the tab's intent maps onto an AIPA-native source; the bridge
serves it through a small adapter rather than the standalone runtime.
Class **C**: needs the standalone runtime (SSH transport, LAN bridge, monitor
plumbing); registered to a shaped `unavailable` answer so the tab renders its
own empty state.

### 3.1 Class A — upstream subsystem, now served

| Channel(s) | Served by |
| --- | --- |
| `settings:get-pet-tint-options`, `get-pet-accessory-options`, `get-pet-mouth-accessory-options` | `pet-customization-catalog.js` (pure tables) |
| `settings:get-preview-sound-url`, `preview-sound` | `themeLoader.getPreviewSoundUrl/getSoundUrl` → `sendToRenderer("play-sound")` |
| `settings:pick-sound-file`, `open-sound-overrides-dir` | `dialog.showOpenDialog` + `themeLoader.getSoundOverridesDir` + `command:setSoundOverride` |
| `settings:export-animation-overrides`, `import-animation-overrides` | `dialog` show-save/show-open over the `themeOverrides` snapshot + `command:importAnimationOverrides` |
| `settings:preview-reaction` | `sendToRenderer("play-click-reaction", …)` — same channel the pet renderer already listens on |
| `settings:begin-size-preview`, `preview-size`, `end-size-preview` | factory's `previewSize` closure (live pet resize) and `_menu.resizeWindow` on commit (physical resize + hit box + bubbles + prefs flush) |
| `settings:preview-text-scale`, `end-text-scale-preview`, `get-text-scale-context` | bridge's per-display scale resolver + factory `applyTextScale` (zoom on the Settings window) |
| `settings:get-size-context` | factory `getSettingsSizeContext` → `resolveSizeSliderContext` |
| `settings:detect-agent-installations` | `agent-installation-detector.js` (upstream detector, same file `settings-ipc.js` uses) |
| `settings:dsh-notices`, `dsh-notice-ack` | `hooks/dsh-install.js` (same functions `settings-ipc.js` uses) |
| `settings:claude-config-dirs`, `pick-claude-config-dir` | `hooks/claude-config-dirs.js` + dialog |
| `settings:pick-agent-discovery-path` | dialog |
| `settings:detect-agent-installations` refresh path | detector's `refreshWsl` |
| `settings:get-quota-source-count`, `get-quota-ring-providers` | `state-account-quota.js` store + `quota-ring-geometry.listQuotaRingProviders` |
| `settings:kimi-quota-status/connect/refresh/reconnect/disconnect/forget` | `kimi-quota-runtime.js` (constructed in `clawd-quota-embedded.js`) |
| `settings:deepseek-balance-status/connect/reconnect/disconnect/forget` | `deepseek-balance-runtime.js` (same) |
| `settings:enterShortcutRecording`, `exitShortcutRecording`, `getShortcutFailures` | Settings window `before-input-event` → `shortcut-record-key`; failures from a supplied registry (empty in the embedded pet) |
| `settings:copy-update-error`, `open-external`, `get-startup-render-state` | `clipboard`, `shell.openExternal` (http/https only), factory startup flags |
| `doctor:run-checks`, `doctor:get-report`, `doctor:test-connection`, `doctor:open-clawd-log`, `doctor:codex-hook-health`, `doctor:claude-hook-health` | `doctor-ipc.js` against the pet's own hook server; shaped verdicts when that registration is skipped |

### 3.2 Class B — AIPA-native intent

| Channel(s) | AIPA source / adapter | Notes |
| --- | --- | --- |
| `settings:get-quota-source-count` | AIPA's account-quota store (written by the quota runtimes) | The count is per reporting source; AIPA is single-machine, so it reads 0 until a key is connected. |
| `settings:open-dashboard` | preload uses `ipcRenderer.send` (fire-and-forget) | AIPA mounts no pet dashboard; the bridge installs a one-shot log listener so the click is diagnosable instead of silent. |
| `settings:show-tutorial`, `quota-test-notification` | — | Deliberately unavailable: AIPA owns its onboarding and has no tray balloon owner. See §3.3. |
| Sessions tab data | the tab reads `settings:get-snapshot` (AIPA prefs) and AIPA's own session/task route via the pet menu | No further glue was needed; the region renders from the snapshot the factory already serves. |
| AIPA's own four pages (`aipa-general`/`appearance`/`extensions`/`about`) | `pet-settings-panel.js` + `preload-pet-settings.js` | Pre-existing, untouched. |

### 3.3 Class C — needs the standalone runtime

| Channel(s) | Why not | Shape returned |
| --- | --- | --- |
| `settings:mobile-connection-info`, `refresh-mobile-pair-code`, `revoke-mobile-device`, `revoke-mobile-legacy`, `reset-mobile-access`, `mobile-devices` | LAN WebSocket pairing server (`main.js` `_lanWss`) does not exist in AIPA | `{ status: "error", message: "LAN bridge not available in AIPA" }`; `mobile-devices` returns `{ status: "ok", devices: [], legacyActive: false }` so the list renders empty |
| `remoteSsh:list-statuses/status/connect/disconnect/cleanup/deploy/set-runtime-mode/force-revoke/authenticate/open-terminal` | Remote SSH transport + agent deployment runtime | `list-statuses` → `{ status: "ok", statuses: [] }`; everything else → `{ status: "unavailable", reason: "ssh-runtime-not-available-in-aipa" }`; profile CRUD still works through `settings:command` |
| `settings:list-official-themes`, `install-official-theme`, `cancel-official-theme-install`, `confirm-uninstall-official-theme` | `official-theme-main.js` needs `theme-runtime` (reload/select) and a GitHub catalog fetch | Shaped catalog result (`catalogStatus: "invalid"`, empty list) — the tab shows "official themes can't be loaded"; local theme management still works |
| `refresh-codex-pets`, `open-codex-pets-dir`, `import-codex-pet-zip`, `remove-codex-pet` | `codex-pet-main.js` needs `reloadActiveTheme` via theme-runtime | `{ status: "unavailable" }` |
| `settings:recap-query`, `recap-clear` | AIPA never constructs `recap-runtime`; there is no journal to read | `{ status: "unavailable", reason: "recap-runtime-not-started" }` → the Footprints tab renders its own "unavailable" empty state (screenshot below) |
| `settings:get-roam-fence`, `select-roam-fence`, `clear-roam-fence` | The embedded pet has no roam fence (`roamFence: null` in its context) | `{ status: "unavailable", fence: null, reason: "roam-fence-not-supported" }` |
| `settings:show-tutorial` | no in-app tutorial surface | `{ status: "error", message: "tutorial-not-available-in-aipa" }` |
| `settings:quota-test-notification` | no tray balloon owner in the embedded pet | `{ ok: false, code: "NOTIFICATIONS_UNAVAILABLE" }` |

## 4. Overlap and duplicate-handler risk

`ipcMain.handle` is single-handler per channel and throws on a second
registration. The bridge runs after the factory's own handlers and after
`clawd-quota-embedded` registration; the overlap set is checked mechanically:

* factory-owned channels: `get-snapshot`, `update`, `command`,
  `get-animation-overrides-data`, `open-theme-assets-dir`,
  `preview-animation-override`, `list-themes`, `confirm-remove-theme`,
  `list-agents`, `get-about-info`, `check-for-updates`, `clear-update-error`,
  `open-pet-surface` — the bridge does **not** register them.
* The bridge's `handle()` catches a duplicate and logs it (no silent override).

A Node-side probe (fake `electron` module, no app launch) confirms **0**
duplicates. The bridge alone registers 82 handlers (66 `settings:*` plus 6
`doctor:*` and 10 `remoteSsh:*`); the factory supplies the 13 overlapping
`settings:*` channels it already owned, and `settings:open-dashboard` is an
`ipcMain.on` listener (the preload uses `ipcRenderer.send`). Together they
cover every preload invoke; the only channels the bridge does not register are
exactly the factory's own 13.

## 5. Startup order

1. `clawd-factory.js` module load: the factory registers its 15 handlers at
   ~line 2477, then constructs the quota runtimes and registers the bridge at
   the bottom of the file (after `settingsWindow`, `lang`, `activeTheme`,
   `_server` are declared).
2. `createClawdIntegration` runs at AIPA boot; the bridge is already
   registered, so the first Settings window open finds every handler.
3. `openSettingsWindow` creates the window lazily; nothing in the bridge
   captures the window at registration time — every accessor is a closure.
4. Shutdown: the factory's `onQuit` callback disposes the bridge (removes
   its handlers and the `open-dashboard` listener) and the quota runtimes.

Risk: if a future upstream merge adds a channel to `preload-settings.js` and a
factory handler for it, the bridge's duplicate guard logs but does not fail
boot. Keep the two lists disjoint.

## 6. Remaining gaps and proposals

These are honest holes, left as proposals because each needs >30 lines of glue
or a design decision:

1. **Recap / Footprints (class C).** AIPA has its own task/session store, so a
   real Footprints tab could query AIPA activity instead of the pet's journal.
   Proposal: register `settings:recap-query` against a new adapter over
   `src/main/tasks/*` and `usage-store.ts`; the tab already renders a per-period
   aggregate shape.
2. **Official theme catalog.** `official-theme-main.js` is constructible if a
   `reloadActiveTheme`/`waitForThemeReloadSettled` pair is synthesised over the
   factory's `activateTheme`. That flips the Theme tab's official section from
   "can't reach GitHub" to a real catalog. Proposal, not implemented: the
   catalog download is a network path AIPA has not vetted.
3. **Codex pets.** Same shape; `codex-pet-main.js` needs `getActiveTheme` and
   `reloadActiveTheme`, both available. Slightly cheaper than (2).
4. **Mobile / SSH.** These are entire subsystems, not tab glue. Leave the
   shaped "unavailable" answers.
5. **Text-scale per-display commit.** The Settings slider writes through
   `settings:command('setTextScaleForDisplay')`. The command's resolver
   (`deps.resolveTextScaleDisplayKey`) is injected in the standalone build; the
   embedded controller does not receive it, so the command falls back to the
   global `textScale` key. Proposal: pass the resolver into the factory's
   `injectedDeps` (one line at controller construction) so the per-display map
   is written. Not done in this change because it changes the prefs the pet
   itself reads — needs a decision on which key is authoritative.

## 7. Verification

Baseline before: `npm run check` 0 errors / 103 warnings; `npm run build` OK.
After: same (`0 errors, 103 warnings`; build exit 0).

`npm run check` last lines:

```
✖ 103 problems (0 errors, 103 warnings)
  0 errors and 5 warnings potentially fixable with the `--fix` option.
```

`npm run build` last lines:

```
[32m✓ built in 16.10s[39m
```

### 7.1 Isolated harness

Two probes were run in `.scratch/settings-bridge-window` (own userData, deleted
afterwards); neither launched AIPA or touched the real profile.

**Before** (factory's 15 only): 19 distinct channels rejected with
`No handler registered`, 23 rejection lines. The Theme import, Footprints
query, quota rows and agent scan all failed.

**After** (factory + bridge): all 17 tabs visited, **0** console errors, and:

```
THEME_ZIP_IMPORT {"status":"ok","themeId":"probe-theme","name":"Probe Theme","path":"...\\themes\\probe-theme"}
THEMES_DIR probe-theme
OVERRIDE_IMPORT {"status":"ok","path":"...\\probe-overrides.json","themeCount":1}
OVERRIDE_PREF {"sounds":{"confirm":{"file":"confirm.mp3"}}}
TABS_VISITED 17
CONSOLE_ERRORS 0
```

This is the end-to-end proof: the Theme tab's previously-dead **Import Clawd
theme package (.zip)** button opened the OS picker, the importer validated and
wrote the theme, and a second dead control (**Import animation overrides**)
persisted `themeOverrides` through the controller.

Screenshots of previously-empty tabs (Footprints, Sessions, Theme, Animation &
Sound, AI Coding Tools) were captured during the probe; the Findings tab now
renders its own "Footprint data is unavailable" state with a Try again button
instead of an uncaught rejection, and the Theme tab renders built-in themes
with an explicit "official themes can't be loaded" row.

## 8. Files changed

* `src/main/clawd/src/clawd-settings-bridge.js` — new.
* `src/main/clawd/src/clawd-quota-embedded.js` — new.
* `src/main/clawd/src/clawd-factory.js` — bridge + quota runtime construction,
  shutdown disposal.
* `docs/pet-settings-backend.md` — this document.