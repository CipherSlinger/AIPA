/**
 * pet-settings-panel.js — the editable Settings surface, hosted in its own
 * window (and still mountable from the menu's slot).
 *
 * The controls cover the settings people actually change day to day. Each one
 * reuses a channel the app already owns — no new IPC is registered:
 *
 *   API key      → config:setApiKey            (the renderer's key channel;
 *                  an active apiKeyPool entry is replaced in the preload, so
 *                  the pool keeps winning the way it already does)
 *   folder       → fs:showOpenDialog → prefs:set('workingDir')
 *   theme        → prefs:set('theme')          (the same three ids)
 *   language     → prefs:set('language')       (the same two choices)
 *   text size    → prefs:set('fontSize')       (stepper, 12–20)
 *   permission   → prefs:set('permissionMode') (segmented)
 *   alerts/sound → prefs:set('notifySound' | 'desktopNotifications')
 *   pet size     → clawd:setPrefs('size')      (segmented S/M/L)
 *   pet sound    → clawd:setPrefs('soundMuted')
 *   launch login → settings:update('openAtLogin')  (the OS login-item effect;
 *                  clawd:setPrefs only writes the file for this key)
 *
 * Embedded AIPA Settings window only (the fork's General/Pet parts are not
 * mounted on Appearance & behavior there), a few host rows ride the window's
 * own bridge instead:
 *
 *   startup/system → setPetPref → settings:update (lowPowerIdleMode,
 *                    keepAwakeWhileWorking, disableHardwareAcceleration,
 *                    showTray, showDock) via pet-settings:summary fields
 *   settings scale → settings:command('setTextScaleForDisplay')
 *   pet size       → settings:begin/preview/end-size-preview (P:<ratio>)
 *   GPU/topmost    → settings:get-startup-render-state + restartClawd
 *
 * Two security-critical sections were added when the main window was retired:
 *
 *   key pool      → prefs:get/set('apiKeyPool' | 'activeApiKeyId'), via the
 *                   preload's sanitized pool methods. Keys never cross the
 *                   bridge: the list shows a masked preview. Edits merge by id,
 *                   so a label change keeps the stored key.
 *   permissions   → config:readCLISettings / config:writeCLISettings, merged
 *                   in the preload into the existing document.
 *   restricted areas → folders:restricted / folders:restrict-dialog / folders:unrestrict;
 *                   answer to fs:showOpenDialog, and the list is re-read after
 *                   the dialog. No renderer channel adds a root.
 *   organisation  → pet-settings:summary (department count, active department);
 *                   "Open organisation" asks the surface router for `org`.
 *                   The tree editor stays in that surface, never here.
 *
 * DND is deliberately still a status row: the pet keeps it as module-level
 * runtime state (`doNotDisturb` in the pet's main loop), and its prefs schema
 * has no such key. Writing one here would only leave a stray file entry that
 * the pet never reads, so the row shows the live value instead.
 *
 * The preload whitelists every key and validates type/value before invoking;
 * `restrictedFolders` and key material have no path through this surface.
 *
 * The key is write-only here. `load()` adopts booleans, never key material;
 * the password field starts empty and is only ever filled with what the user
 * types. Every write returns a status object, never the stored value. The pool
 * follows the same rule, and every pool/permission answer is re-read from the
 * store rather than echoed from the request.
 *
 * The mount seam is unchanged — `{ focus, destroy }` — and the panel keeps
 * following the menu's tokens, `data-mode`, `api.reportHeight` and `api.close`.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <style>
    /* Size slider: the pet-size control the embedded settings window hosts
       (the fork slider's model, rendered in the panel's hairline material). */
    .slider-control { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }
    .aipa-range { flex: 1 1 auto; min-width: 90px; max-width: 240px; height: 16px; margin: 0; accent-color: var(--accent); cursor: pointer; }
    .aipa-range:focus-visible { outline: 1px solid var(--accent-ink); outline-offset: 3px; }
    .aipa-range:disabled { opacity: 0.45; cursor: default; }
    .aipa-range-readout { flex: none; min-width: 52px; padding: 0 8px; border: 1px solid var(--control-border); background: var(--control-bg); color: var(--text); font: inherit; font-size: 9.5px; line-height: 22px; text-align: center; font-variant-numeric: tabular-nums; cursor: pointer; }
    .aipa-range-readout:hover, .aipa-range-readout:focus-visible { color: var(--accent-ink); border-color: var(--accent-ink); }
    .aipa-range-readout:disabled { opacity: 0.45; cursor: default; }
  </style>
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Settings">
    <header class="head" id="head">
      <span class="eyebrow" id="eyebrow">SETTINGS</span>
      <span class="count" id="count" data-zero="false" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="tabs" id="tabs" role="tablist"></div>
    <div class="body" id="body">
      <div class="sections" id="sections" role="tabpanel" tabindex="-1"></div>
    </div>
    <div class="scrim" id="scrim" hidden>
      <div class="dialog sao-dialog" id="dialog" role="dialog" aria-modal="true"
           aria-labelledby="dialogTitle" tabindex="-1">
        <div class="sao-band sao-band-title">
          <h4 class="dialog-title sao-title" id="dialogTitle"></h4>
        </div>
        <div class="sao-band sao-band-body">
          <p class="dialog-body" id="dialogBody"></p>
          <div class="dialog-fields" id="dialogFields"></div>
          <div class="dialog-error" id="dialogError" role="alert" hidden></div>
        </div>
        <div class="sao-band sao-band-actions dialog-actions">
          <button class="action" id="dialogCancel" type="button">Cancel</button>
          <button class="action" id="dialogConfirm" type="button">Confirm</button>
        </div>
      </div>
    </div>
    <footer class="foot" id="foot">
      <span class="foot-note" id="footNote" aria-live="polite"></span>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SETTINGS",
      scope: "EDITABLE",
      apiKey: "API key",
      configured: "Configured",
      notConfigured: "Not configured",
      // Per-engine credentials live in the Skills equipment screen now (the
      // engine card's Configure action), and the model is equipped there too.
      // This surface keeps only the key pool.
      workingDir: "Working directory",
      workingDirHint: "New tasks run here, and the app may read and write files inside it. Folders in Restricted areas stay off-limits; automations and skill lookup use this folder as their root.",
      path: "Path",
      appearanceLanguage: "Appearance & language",
      theme: "Interface theme",
      language: "Language",
      version: "Version",
      appVersion: "App version",
      missing: "—",
      moreNote: "Changes save as you apply them",
      loadFailed: "Could not read settings.",
      saved: "Saved",
      save: "Save",
      saveFailed: "Could not save.",
      themeLight: "Light",
      themeDark: "Dark",
      themeSystem: "System",
      languageEnglish: "English",
      languageChinese: "Chinese",
      chooseFolder: "Choose folder",
      replaceKey: "Replace",
      keyPlaceholder: "Enter a new key",
      keyHidden: "The saved key is never shown here.",
      keyEmpty: "Enter a key first.",
      keyInvalid: "That does not look like an API key.",
      keyRejected: "The key was rejected.",
      keySaved: "Key replaced.",
      keyStatusLabel: "Key status",
      behavior: "Behavior",
      textSize: "Text size",
      permissionMode: "Permission mode",
      completionSound: "Reply completion chime",
      desktopNotifications: "Reply completion alert",
      on: "On",
      off: "Off",
      pet: "Pet",
      petSize: "Size",
      petSound: "Sound",
      soundMuted: "Muted",
      doNotDisturb: "Do not disturb",
      dndRuntimeHint: "Set from the pet menu; not saved.",
      launchAtLogin: "Launch at login",
      textSizeDown: "Smaller text",
      textSizeUp: "Larger text",
      shortcuts: "Shortcuts",
      briefShortcut: "Brief shortcut",
      aboutSectionTitle: "About AIPA",
      aboutApplication: "Application",
      aboutTagline: "AI Personal Assistant",
      aboutDescription: "A desktop AI assistant that works with your coding agents.",
      aboutRepository: "Repository",
      petSettings: "Pet settings",
      petSettingsHint: "Agents, notifications, sessions, shortcuts, themes, recap and about still live in the pet's own settings window.",
      open: "Open",
      sectionPetWindow: "Pet window",
      rowPetKeepSize: "Keep size across displays",
      rowPetKeepSizeHint: "Don't auto-resize when the pet moves to another monitor. Size still follows the control above on the display it is on.",
      rowPetGravity: "Gravity",
      rowPetGravityHint: "A pet released in mid-air falls to the floor of its display. While on, Free roam only moves sideways.",
      rowPetEdgePinning: "Allow pinning to screen edges",
      rowPetEdgePinningHint: "Top and bottom decorations (sparkles, buildings, bubbles…) may be clipped by the screen edge.",
      rowPetMiniMode: "Dock at screen edges",
      rowPetMiniModeHint: "Drag the pet to the top, bottom, left or right edge of the screen and release to dock it there. Turning this off exits dock mode right away and disables that menu item.",
      rowPetFullscreenAutoHide: "Auto-hide in fullscreen",
      rowPetFullscreenAutoHideHint: "Hide the pet while a fullscreen app (a game, a video) is in the foreground, and bring it back when fullscreen ends. Windows and macOS.",
      rowPetAlwaysOnTop: "Keep the pet on top of other windows",
      rowPetAlwaysOnTopHint: "The pet floats above normal windows. Turn off to let other windows cover it. Permission bubbles are not affected.",
      rowPetAlwaysOnTopMacNote: "Takes effect after the pet restarts.",
      rowPetEyeTracking: "Gaze follows the cursor",
      rowPetEyeTrackingHint: "While idle, the pet's gaze follows your cursor — 3D characters turn their head toward it. Turn off to keep facing forward.",
      rowPetTestReactions: "Test result reactions",
      rowPetTestReactionsHint: "Celebrate a recognized passing test with confetti; shake the pet on a failure.",
      rowPetIdleBehavior: "When idle",
      rowPetIdleBehaviorHint: "What the pet does when no agent is active.",
      idleBehaviorNone: "Stay put",
      idleBehaviorRoam: "Free roam",
      idleBehaviorActivities: "Idle activities",
      rowRoamStyle: "Movement style",
      rowRoamStyleHint: "How Free roam plots each walk.",
      roamNatural: "Natural",
      roamAxis: "Horizontal / vertical",
      rowIdleFrequency: "How often",
      rowIdleFrequencyHint: "How often an idle animation may play.",
      idleFreqLow: "Rarely",
      idleFreqMedium: "Sometimes",
      idleFreqHigh: "Often",
      // Embedded settings window extras: the fork's General rows that moved
      // into this panel when the fork part stopped rendering there.
      settingsScale: "Settings scale",
      settingsScaleHint: "Scale the text and controls of this settings window on the current display. Each display remembers its own value.",
      settingsScaleDown: "Smaller settings scale",
      settingsScaleUp: "Larger settings scale",
      sectionStartupSystem: "Startup & system",
      rowLowPowerIdle: "Low power idle",
      rowLowPowerIdleHint: "Pause idle SVG animation after AIPA has been still for a few seconds; activity resumes animation immediately.",
      rowKeepAwakeWhileWorking: "Block sleep while working",
      rowKeepAwakeWhileWorkingHint: "Prevent the computer from sleeping while an agent task is in progress; sleep is allowed again once tasks finish.",
      rowDisableHardwareAcceleration: "Disable hardware acceleration",
      rowDisableHardwareAccelerationHint: "Draw AIPA without the GPU. Turn this on if the pet shows as a black square near a screen edge. Uses a bit more CPU. Takes effect after you restart AIPA. Windows only.",
      rowDisableHardwareAccelerationPending: "Not applied yet. Restart AIPA to switch.",
      rowShowInMenuBar: "Show in menu bar",
      rowShowInMenuBarHint: "Keep a AIPA icon in the macOS menu bar. Either the menu bar or Dock must remain enabled.",
      rowShowInDock: "Show in Dock",
      rowShowInDockHint: "Show AIPA in the macOS Dock. Either the menu bar or Dock must remain enabled.",
      restartApp: "Restart AIPA",
      petSizeResetTitle: "Reset to default size",
      petSizeOverMaxHint: "The pet is larger than the slider's maximum. Dragging will bring it within range.",
      modeDefault: "Default",
      modeAcceptEdits: "Accept Edits",
      modeAutoReview: "Auto Review",
      modeDontAsk: "Don't Ask",
      modePlan: "Plan Only",
      modeBypass: "Bypass",
      modeAutoEdit: "Auto Edit",
      keyPool: "API key pool",
      keyPoolHint: "Edit a key to change its label, key or base URL. When a key is exhausted, the next enabled key in the pool is used.",
      keysLabel: "Keys",
      noPoolKeys: "No keys in the pool.",
      addKeyLabel: "Add key",
      keyLabelField: "Label",
      keyValueField: "Key",
      keyBaseUrlField: "Base URL",
      keyBaseUrlHint: "Optional. Leave empty for the official endpoint.",
      keyBaseUrlInvalid: "Base URL must start with http:// or https://.",
      add: "Add",
      activeKey: "Active",
      setActive: "Use",
      enabledLabel: "Enabled",
      disabledLabel: "Disabled",
      exhaustedLabel: "Exhausted",
      enable: "Enable",
      disable: "Disable",
      reset: "Reset",
      resetAll: "Reset all",
      edit: "Edit",
      delete: "Delete",
      keyAdded: "Key added.",
      keyDeleted: "Key removed.",
      keyUpdated: "Key updated.",
      deleteKeyTitle: "Delete this key?",
      deleteKeyBody: "Remove \"{label}\" from the pool? Other keys are untouched.",
      editKeyTitle: "Edit key",
      keyKeepHint: "Leave the key empty to keep the saved one.",
      keyMissing: "No stored key",
      poolInvalid: "The pool data is not valid.",
      poolLimit: "The pool is full.",
      poolMissing: "That key is no longer in the pool.",
      poolMalformed: "The saved pool could not be read safely; no change was made.",
      permissionsFolders: "Permissions & folders",
      extraDirectories: "Extra directories",
      addDirectory: "Add folder",
      dirPlaceholder: "Absolute path",
      dirInvalid: "Enter a folder path.",
      noDirs: "None",
      restrictedFolders: "Restricted areas",
      restrictedFoldersHint: "Folders AIPA may not access. Within them, shells, terminals, file tools, diffs and scheduled jobs are refused. Every other path is allowed by default.",
      restrictedFoldersEmpty: "No restricted areas.",
      chooseRestrictedFolder: "Restrict folder…",
      folderAdded: "Folder restricted.",
      folderNotAdded: "That folder was not added to the restricted areas.",
      folderNotRemoved: "That folder is not in the restricted list.",
      folderRemoved: "Restriction lifted.",
      removeFolderTitle: "Lift this restriction?",
      removeFolderBody: "AIPA will be able to access \"{path}\" again. Nothing on disk is changed.",
      removeFolderAria: "Lift restriction on {folder}",
      removeDirAria: "Remove directory {dir}",
      permissionsLoadFailed: "Could not read permission settings.",
      foldersLoadFailed: "Could not read the restricted areas.",
      permissionsHint: "Extra directories are written to the Claude CLI settings file; other settings there are left untouched. Standing rules are not edited here: choosing \"Always allow\" on a permission prompt remembers that tool or command for you.",
      confirmDelete: "Delete",
      confirmRemove: "Remove",
      tabsLabel: "Settings sections",
      tabGeneral: "AI & permissions",
      tabPet: "Appearance & behavior",
      tabExtensions: "Extensions",
      tabAbout: "About",
      navPool: "Keys",
      navFolder: "Folder",
      navBehavior: "Behavior",
      navPermissions: "Permissions",
      navPet: "Pet",
      navAppearance: "Look",
      navPlugins: "Widgets",
      navMcp: "MCP",
      navShortcuts: "Shortcuts",
      navVersion: "Version",
      navOrg: "Organisation",
      organisation: "Organisation",
      orgDepartments: "{n} departments",
      orgDepartmentOne: "{n} department",
      orgActive: "Active · {name}",
      orgNoActive: "No active department",
      openOrganisation: "Open organisation",
      orgHint: "Edit the chart, teams and roles in the organisation surface.",
      plugins: "Widgets",
      pluginsHint: "Installed widgets and the extra tools they add. Changes apply without restarting the pet.",
      pluginInstalled: "Installed",
      pluginNone: "No widgets installed.",
      pluginLoadFailed: "Could not read the widget list.",
      pluginSourceLocal: "Local",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "External",
      pluginUninstall: "Uninstall",
      pluginUninstallTitle: "Uninstall this plugin?",
      pluginUninstallBody: "Remove “{name}” from the plugin registry? Files it copied into the app are not deleted.",
      pluginUninstalled: "Plugin removed.",
      pluginUninstallFailed: "The plugin is still listed; nothing was removed.",
      pluginToggleFailed: "The plugin list did not confirm that change.",
      mcp: "MCP servers",
      mcpHint: "Servers the agent can call. Edits are written to the config file; Reload asks a running engine to re-read it.",
      mcpNone: "No MCP servers configured.",
      mcpLoadFailed: "Could not read the MCP configuration.",
      mcpConfigPath: "Config file",
      mcpServerName: "Server",
      mcpStatus: "Status",
      mcpStatusStarting: "starting",
      mcpStatusReady: "ready",
      mcpStatusFailed: "failed",
      mcpStatusCancelled: "cancelled",
      mcpEnvKeys: "Env keys: {keys}",
      mcpHeaderKeys: "Header keys: {keys}",
      mcpAdd: "Add server",
      mcpAddTitle: "Add an MCP server",
      mcpCancel: "Cancel",
      mcpNamePlaceholder: "server-name",
      mcpNameInvalid: "Use 1-64 letters, digits, dots, dashes or underscores.",
      mcpNameExists: "That name is already configured.",
      mcpCommandRequired: "A command is required for stdio.",
      mcpArgsHint: "Comma-separated",
      mcpUrlRequired: "The URL must start with http:// or https://.",
      mcpAddOk: "Server added.",
      mcpAddFailed: "The server was not added.",
      mcpRemoveTitle: "Remove this server?",
      mcpRemoveBody: "Remove “{name}” from the MCP configuration? No files are deleted.",
      mcpRemoved: "Server removed.",
      mcpRemoveFailed: "The server is still configured; nothing was removed.",
      mcpToggleFailed: "The MCP list did not confirm that change.",
      mcpReload: "Reload",
      mcpReloading: "Reloading…",
      mcpReloadOk: "The engine accepted the reload; statuses return as it reports them.",
      mcpReloadNoEngine: "No running engine to reload.",
      mcpReloadFailed: "The engine did not accept the reload.",
      mcpSecretsNote: "Credential values are never shown; only their key names are listed.",
    },
    zh: {
      eyebrow: "设置",
      scope: "可编辑",
      apiKey: "API 密钥",
      configured: "已配置",
      notConfigured: "未配置",
      workingDir: "工作目录",
      workingDirHint: "新任务默认在这里运行，应用可读写其中的文件（非授权区域除外）；定时任务与技能查找也以它为根。",
      path: "路径",
      appearanceLanguage: "外观与语言",
      theme: "界面主题",
      language: "语言",
      version: "版本",
      appVersion: "应用版本",
      missing: "—",
      moreNote: "应用后立即保存",
      loadFailed: "无法读取设置。",
      saved: "已保存",
      save: "保存",
      saveFailed: "保存失败。",
      themeLight: "浅色",
      themeDark: "深色",
      themeSystem: "跟随系统",
      languageEnglish: "英语",
      languageChinese: "中文",
      chooseFolder: "选择文件夹",
      replaceKey: "替换",
      keyPlaceholder: "输入新密钥",
      keyHidden: "此处永远不会显示已保存的密钥。",
      keyEmpty: "请先输入密钥。",
      keyInvalid: "这不像一个 API 密钥。",
      keyRejected: "密钥被拒绝。",
      keySaved: "密钥已替换。",
      keyStatusLabel: "密钥状态",
      behavior: "行为",
      textSize: "文字大小",
      permissionMode: "权限模式",
      completionSound: "回答完成提示音",
      desktopNotifications: "回答完成桌面通知",
      on: "开",
      off: "关",
      pet: "桌宠",
      petSize: "尺寸",
      petSound: "提示音",
      soundMuted: "静音",
      doNotDisturb: "勿扰模式",
      dndRuntimeHint: "在桌宠菜单中切换，不会被保存。",
      launchAtLogin: "开机启动",
      textSizeDown: "减小文字",
      textSizeUp: "增大文字",
      shortcuts: "快捷键",
      briefShortcut: "简报快捷键",
      aboutSectionTitle: "关于 AIPA",
      aboutApplication: "应用",
      aboutTagline: "AI 个人助理",
      aboutDescription: "与编码 Agent 协作的桌面 AI 个人助理。",
      aboutRepository: "代码仓库",
      petSettings: "桌宠设置",
      petSettingsHint: "代理、通知、会话、快捷键、主题、回顾和关于仍在桌宠自带的设置窗口中。",
      open: "打开",
      sectionPetWindow: "桌宠窗口",
      rowPetKeepSize: "跨显示器保持大小",
      rowPetKeepSizeHint: "桌宠移动到另一台显示器时不自动重新缩放。尺寸仍按上方控件在当前显示器上调整。",
      rowPetGravity: "重力",
      rowPetGravityHint: "在半空中松手时，桌宠会落到所在显示器的地面。开启后自由漫步只会横向移动。",
      rowPetEdgePinning: "允许贴靠屏幕边缘",
      rowPetEdgePinningHint: "贴边时，顶部和底部的装饰（花花、建筑、气泡等）可能被屏幕边缘裁掉。",
      rowPetMiniMode: "贴靠屏幕边缘自动挂靠",
      rowPetMiniModeHint: "把桌宠拖到屏幕的上、下、左、右任一边缘松手，它会挂靠在该边缘并收起。关闭后立即退出挂靠，并禁用菜单里的这一项。",
      rowPetFullscreenAutoHide: "全屏时自动隐藏",
      rowPetFullscreenAutoHideHint: "全屏应用（游戏、视频）在前台时隐藏桌宠，退出全屏后恢复。仅 Windows 与 macOS。",
      rowPetAlwaysOnTop: "桌宠保持在最前",
      rowPetAlwaysOnTopHint: "桌宠浮动在普通窗口之上。关闭后可被其他窗口遮挡。权限气泡不受影响。",
      rowPetAlwaysOnTopMacNote: "重启桌宠后生效。",
      rowPetEyeTracking: "视线跟随光标",
      rowPetEyeTrackingHint: "待机时桌宠的视线会跟随鼠标，3D 形象会随之转动头部。关闭后保持正视前方。",
      rowPetTestReactions: "测试结果动画",
      rowPetTestReactionsHint: "识别到测试通过时撒花，失败时让桌宠抖一抖。",
      rowPetIdleBehavior: "空闲时",
      rowPetIdleBehaviorHint: "没有 Agent 运行时桌宠做什么。",
      idleBehaviorNone: "原地待机",
      idleBehaviorRoam: "自由漫步",
      idleBehaviorActivities: "小动作",
      rowRoamStyle: "移动方式",
      rowRoamStyleHint: "自由漫步每段路线的移动方向。",
      roamNatural: "自然",
      roamAxis: "横向 / 纵向",
      rowIdleFrequency: "出现频率",
      rowIdleFrequencyHint: "空闲小动作出现的频率。",
      idleFreqLow: "很少",
      idleFreqMedium: "偶尔",
      idleFreqHigh: "经常",
      settingsScale: "设置页缩放",
      settingsScaleHint: "缩放本设置窗口在当前显示器上的文字与控件。每块屏幕分别记忆。",
      settingsScaleDown: "减小设置页缩放",
      settingsScaleUp: "增大设置页缩放",
      sectionStartupSystem: "启动与系统",
      rowLowPowerIdle: "低功耗 idle",
      rowLowPowerIdleHint: "AIPA 静止几秒后暂停 idle SVG 动画；有活动时会立即恢复动画。",
      rowKeepAwakeWhileWorking: "工作时阻止休眠",
      rowKeepAwakeWhileWorkingHint: "有任务进行中时阻止电脑休眠；任务完成后恢复允许休眠。",
      rowDisableHardwareAcceleration: "关闭硬件加速",
      rowDisableHardwareAccelerationHint: "不使用 GPU 绘制 AIPA。如果桌宠靠近屏幕边缘时变成黑色方块，请打开此项。会多占用一些 CPU。重启 AIPA 后生效。仅限 Windows。",
      rowDisableHardwareAccelerationPending: "尚未生效，重启 AIPA 后切换。",
      rowShowInMenuBar: "在菜单栏显示",
      rowShowInMenuBarHint: "在 macOS 菜单栏中保留 AIPA 图标。菜单栏或 Dock 至少需要保留一个入口。",
      rowShowInDock: "在 Dock 显示",
      rowShowInDockHint: "在 macOS Dock 中显示 AIPA。菜单栏或 Dock 至少需要保留一个入口。",
      restartApp: "重启 AIPA",
      petSizeResetTitle: "重置为默认大小",
      petSizeOverMaxHint: "当前比滑块上限还大，拖动后会缩到上限以内。",
      modeDefault: "默认",
      modeAcceptEdits: "接受编辑",
      modeAutoReview: "自动复核",
      modeDontAsk: "不再询问",
      modePlan: "仅计划",
      modeBypass: "跳过",
      modeAutoEdit: "自动编辑",
      keyPool: "API 密钥池",
      keyPoolHint: "编辑密钥即可修改其名称、密钥或 Base URL。密钥额度耗尽时，会依次使用池中下一个启用的密钥。",
      keysLabel: "密钥",
      noPoolKeys: "密钥池为空。",
      addKeyLabel: "添加密钥",
      keyLabelField: "标签",
      keyValueField: "密钥",
      keyBaseUrlField: "Base URL",
      keyBaseUrlHint: "可选。留空使用官方地址。",
      keyBaseUrlInvalid: "Base URL 必须以 http:// 或 https:// 开头。",
      add: "添加",
      activeKey: "当前",
      setActive: "使用",
      enabledLabel: "已启用",
      disabledLabel: "已停用",
      exhaustedLabel: "已耗尽",
      enable: "启用",
      disable: "停用",
      reset: "重置",
      resetAll: "全部重置",
      edit: "编辑",
      delete: "删除",
      keyAdded: "密钥已添加。",
      keyDeleted: "密钥已删除。",
      keyUpdated: "密钥已更新。",
      deleteKeyTitle: "删除此密钥？",
      deleteKeyBody: "从密钥池中移除“{label}”？其他密钥不受影响。",
      editKeyTitle: "编辑密钥",
      keyKeepHint: "密钥留空则保留已保存的密钥。",
      keyMissing: "没有已保存的密钥",
      poolInvalid: "密钥池数据无效。",
      poolLimit: "密钥池已满。",
      poolMissing: "该密钥已不在池中。",
      poolMalformed: "无法安全读取已保存的密钥池；未做任何更改。",
      permissionsFolders: "权限与文件夹",
      extraDirectories: "额外目录",
      addDirectory: "添加文件夹",
      dirPlaceholder: "绝对路径",
      dirInvalid: "请输入文件夹路径。",
      noDirs: "无",
      restrictedFolders: "非授权区域",
      restrictedFoldersHint: "AIPA 无法访问的文件夹。添加进来的文件夹及其子文件夹将禁止打开 shell 或终端，也无法读写文件、查看差异或用于定时任务。其他路径默认全部允许。",
      restrictedFoldersEmpty: "尚未设置非授权区域。",
      chooseRestrictedFolder: "添加非授权区域…",
      folderAdded: "已加入非授权区域。",
      folderNotAdded: "该文件夹未加入非授权区域。",
      folderNotRemoved: "该文件夹不在非授权区域列表中。",
      folderRemoved: "已解除限制。",
      removeFolderTitle: "解除此限制？",
      removeFolderBody: "解除后 AIPA 可以重新访问“{path}”。不会更改磁盘上的任何文件。",
      removeFolderAria: "解除文件夹 {folder} 的限制",
      removeDirAria: "移除目录 {dir}",
      permissionsLoadFailed: "无法读取权限设置。",
      foldersLoadFailed: "无法读取非授权区域列表。",
      permissionsHint: "额外目录会写入 Claude CLI 设置文件，其中其他设置保持不变。这里不再手动编辑规则：在授权提示中选择“始终允许”，系统会自动记住该工具或命令。",
      confirmDelete: "删除",
      confirmRemove: "移除",
      tabsLabel: "设置分区",
      tabGeneral: "AI 与权限",
      tabPet: "外观与行为",
      tabExtensions: "扩展",
      tabAbout: "关于",
      navPool: "密钥",
      navFolder: "文件夹",
      navBehavior: "行为",
      navPermissions: "权限",
      navPet: "桌宠",
      navAppearance: "外观",
      navPlugins: "组件",
      navMcp: "MCP",
      navShortcuts: "快捷键",
      navVersion: "版本",
      navOrg: "组织",
      organisation: "组织结构",
      orgDepartments: "{n} 个部门",
      orgDepartmentOne: "{n} 个部门",
      orgActive: "当前 · {name}",
      orgNoActive: "未设置当前部门",
      openOrganisation: "打开组织结构",
      orgHint: "在组织结构窗口中编辑层级、团队和角色。",
      plugins: "组件",
      pluginsHint: "已安装的组件及其附加工具。更改无需重启桌宠即可生效。",
      pluginInstalled: "已安装",
      pluginNone: "尚未安装组件。",
      pluginLoadFailed: "无法读取组件列表。",
      pluginSourceLocal: "本地",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "外部",
      pluginUninstall: "卸载",
      pluginUninstallTitle: "卸载此插件？",
      pluginUninstallBody: "从插件注册表中移除“{name}”？已复制到应用中的文件不会被删除。",
      pluginUninstalled: "插件已移除。",
      pluginUninstallFailed: "插件仍在列表中，未移除。",
      pluginToggleFailed: "插件列表未确认该更改。",
      mcp: "MCP 服务器",
      mcpHint: "代理可调用的服务器。更改写入配置文件；重新加载会请求运行中的引擎重新读取。",
      mcpNone: "尚未配置 MCP 服务器。",
      mcpLoadFailed: "无法读取 MCP 配置。",
      mcpConfigPath: "配置文件",
      mcpServerName: "服务器",
      mcpStatus: "状态",
      mcpStatusStarting: "启动中",
      mcpStatusReady: "就绪",
      mcpStatusFailed: "失败",
      mcpStatusCancelled: "已取消",
      mcpEnvKeys: "环境变量键：{keys}",
      mcpHeaderKeys: "请求头键：{keys}",
      mcpAdd: "添加服务器",
      mcpAddTitle: "添加 MCP 服务器",
      mcpCancel: "取消",
      mcpNamePlaceholder: "server-name",
      mcpNameInvalid: "请使用 1–64 个字母、数字、点、短横线或下划线。",
      mcpNameExists: "该名称已配置。",
      mcpCommandRequired: "stdio 需要命令。",
      mcpArgsHint: "以逗号分隔",
      mcpUrlRequired: "URL 必须以 http:// 或 https:// 开头。",
      mcpAddOk: "服务器已添加。",
      mcpAddFailed: "服务器未添加。",
      mcpRemoveTitle: "移除此服务器？",
      mcpRemoveBody: "从 MCP 配置中移除“{name}”？不会删除任何文件。",
      mcpRemoved: "服务器已移除。",
      mcpRemoveFailed: "服务器仍在配置中，未移除。",
      mcpToggleFailed: "MCP 列表未确认该更改。",
      mcpReload: "重新加载",
      mcpReloading: "正在重新加载…",
      mcpReloadOk: "引擎已接受重新加载；状态将随其报告显示。",
      mcpReloadNoEngine: "没有可重新加载的运行中引擎。",
      mcpReloadFailed: "引擎未接受重新加载。",
      mcpSecretsNote: "绝不显示凭据值，只列出键名。",
    },
    ko: {
      eyebrow: "설정",
      scope: "편집 가능",
      apiKey: "API 키",
      configured: "설정됨",
      notConfigured: "설정 안 됨",
      workingDir: "작업 폴더",
      workingDirHint: "새 작업은 기본적으로 이 폴더에서 실행되며, 앱은 이 폴더(비허용 영역 제외)의 파일을 읽고 쓸 수 있습니다. 자동화와 스킬 조회도 이 폴더를 기준으로 합니다.",
      path: "경로",
      appearanceLanguage: "모양 및 언어",
      theme: "인터페이스 테마",
      language: "언어",
      version: "버전",
      appVersion: "앱 버전",
      missing: "—",
      moreNote: "적용하면 바로 저장됩니다",
      loadFailed: "설정을 읽지 못했습니다.",
      saved: "저장됨",
      save: "저장",
      saveFailed: "저장하지 못했습니다.",
      themeLight: "라이트",
      themeDark: "다크",
      themeSystem: "시스템",
      languageEnglish: "영어",
      languageChinese: "중국어",
      chooseFolder: "폴더 선택",
      replaceKey: "교체",
      keyPlaceholder: "새 키 입력",
      keyHidden: "저장된 키는 여기에 표시되지 않습니다.",
      keyEmpty: "먼저 키를 입력하세요.",
      keyInvalid: "API 키 형식이 아닙니다.",
      keyRejected: "키가 거부되었습니다.",
      keySaved: "키를 교체했습니다.",
      keyStatusLabel: "키 상태",
      behavior: "동작",
      textSize: "글자 크기",
      permissionMode: "권한 모드",
      completionSound: "답변 완료 알림음",
      desktopNotifications: "답변 완료 데스크톱 알림",
      on: "켜짐",
      off: "꺼짐",
      pet: "펫",
      petSize: "크기",
      petSound: "소리",
      soundMuted: "음소거",
      doNotDisturb: "방해 금지",
      dndRuntimeHint: "펫 메뉴에서 전환되며 저장되지 않습니다.",
      launchAtLogin: "로그인 시 실행",
      textSizeDown: "글자 작게",
      textSizeUp: "글자 크게",
      shortcuts: "단축키",
      briefShortcut: "브리핑 단축키",
      aboutSectionTitle: "AIPA 정보",
      aboutApplication: "애플리케이션",
      aboutTagline: "AI 개인 비서",
      aboutDescription: "코딩 에이전트와 함께 일하는 데스크톱 AI 비서입니다.",
      aboutRepository: "저장소",
      petSettings: "펫 설정",
      petSettingsHint: "에이전트, 알림, 세션, 단축키, 테마, 리뷰, 정보는 펫 자체 설정 창에 있습니다.",
      open: "열기",
      sectionPetWindow: "펫 창",
      rowPetKeepSize: "디스플레이 간 크기 유지",
      rowPetKeepSizeHint: "펫이 다른 모니터로 이동해도 자동으로 크기를 바꾸지 않습니다. 크기는 현재 디스플레이에서 위 컨트롤을 따릅니다.",
      rowPetGravity: "중력",
      rowPetGravityHint: "공중에서 놓으면 펫이 디스플레이 바닥으로 떨어집니다. 켜져 있는 동안 자유 이동은 좌우로만 움직입니다.",
      rowPetEdgePinning: "화면 가장자리 고정 허용",
      rowPetEdgePinningHint: "가장자리에 붙을 때 위/아래 장식(반짝이, 건물, 말풍선 등)이 잘릴 수 있습니다.",
      rowPetMiniMode: "화면 가장자리에 자동 고정",
      rowPetMiniModeHint: "펫을 화면의 위, 아래, 왼쪽 또는 오른쪽 가장자리로 끌어다 놓으면 그 가장자리에 고정되어 접힙니다. 끄면 즉시 고정 모드가 해제되고 메뉴 항목도 비활성화됩니다.",
      rowPetFullscreenAutoHide: "전체 화면에서 자동 숨기기",
      rowPetFullscreenAutoHideHint: "전체 화면 앱(게임, 영상)이 앞에 있을 때 펫을 숨기고 끝나면 다시 표시합니다. Windows 및 macOS.",
      rowPetAlwaysOnTop: "펫을 다른 창 위에 유지",
      rowPetAlwaysOnTopHint: "펫이 일반 창 위에 떠 있습니다. 끄면 다른 창이 펫을 가릴 수 있습니다. 권한 말풍선은 영향받지 않습니다.",
      rowPetAlwaysOnTopMacNote: "펫을 다시 시작한 뒤 적용됩니다.",
      rowPetEyeTracking: "시선이 커서를 따라감",
      rowPetEyeTrackingHint: "대기 중 펫의 시선이 마우스를 따라가며, 3D 캐릭터는 고개를 돌립니다. 끄면 정면을 바라봅니다.",
      rowPetTestReactions: "테스트 결과 애니메이션",
      rowPetTestReactionsHint: "테스트 통과를 인식하면 축하하고, 실패하면 펫이 흔들립니다.",
      rowPetIdleBehavior: "대기 중",
      rowPetIdleBehaviorHint: "에이전트가 없을 때 펫이 하는 행동.",
      idleBehaviorNone: "그대로 있기",
      idleBehaviorRoam: "자유 이동",
      idleBehaviorActivities: "대기 동작",
      rowRoamStyle: "이동 방식",
      rowRoamStyleHint: "자유 이동이 각 걸음을 계획하는 방식.",
      roamNatural: "자연스럽게",
      roamAxis: "가로 / 세로",
      rowIdleFrequency: "빈도",
      rowIdleFrequencyHint: "대기 동작이 나타나는 빈도.",
      idleFreqLow: "드물게",
      idleFreqMedium: "가끔",
      idleFreqHigh: "자주",
      settingsScale: "설정 창 배율",
      settingsScaleHint: "이 설정 창의 텍스트와 컨트롤을 현재 디스플레이 기준으로 조절합니다. 디스플레이마다 따로 기억됩니다.",
      settingsScaleDown: "설정 창 배율 줄이기",
      settingsScaleUp: "설정 창 배율 키우기",
      sectionStartupSystem: "시작 및 시스템",
      rowLowPowerIdle: "저전력 idle",
      rowLowPowerIdleHint: "AIPA가 몇 초 동안 가만히 있으면 idle SVG 애니메이션을 일시 중지하고, 활동이 있으면 즉시 다시 재생합니다.",
      rowKeepAwakeWhileWorking: "작업 중 절전 차단",
      rowKeepAwakeWhileWorkingHint: "에이전트 작업이 진행 중일 때 컴퓨터가 절전 모드로 들어가지 않도록 막고, 작업이 끝나면 다시 절전을 허용합니다.",
      rowDisableHardwareAcceleration: "하드웨어 가속 끄기",
      rowDisableHardwareAccelerationHint: "GPU 없이 AIPA를 그립니다. 화면 가장자리에서 펫이 검은 사각형으로 보이면 켜세요. CPU를 조금 더 사용합니다. AIPA를 다시 시작하면 적용됩니다. Windows 전용.",
      rowDisableHardwareAccelerationPending: "아직 적용되지 않았습니다. AIPA를 다시 시작하면 바뀝니다.",
      rowShowInMenuBar: "메뉴바에 표시",
      rowShowInMenuBarHint: "macOS 메뉴바에 AIPA 아이콘을 유지합니다. 메뉴바 또는 Dock 중 하나는 반드시 켜져 있어야 합니다.",
      rowShowInDock: "Dock에 표시",
      rowShowInDockHint: "macOS Dock에 AIPA를 표시합니다. 메뉴바 또는 Dock 중 하나는 반드시 켜져 있어야 합니다.",
      restartApp: "AIPA 재시작",
      petSizeResetTitle: "기본 크기로 되돌리기",
      petSizeOverMaxHint: "펫이 슬라이더 최대치보다 큽니다. 끌어서 줄이면 범위 안으로 들어옵니다.",
      modeDefault: "기본",
      modeAcceptEdits: "편집 허용",
      modeAutoReview: "자동 검토",
      modeDontAsk: "묻지 않음",
      modePlan: "계획만",
      modeBypass: "권한 우회",
      modeAutoEdit: "자동 편집",
      keyPool: "API 키 풀",
      keyPoolHint: "키를 편집하면 이름, 키 또는 Base URL을 변경할 수 있습니다. 키가 소진되면 풀의 다음 활성 키를 사용합니다.",
      keysLabel: "키",
      noPoolKeys: "키 풀이 비어 있습니다.",
      addKeyLabel: "키 추가",
      keyLabelField: "라벨",
      keyValueField: "키",
      keyBaseUrlField: "Base URL",
      keyBaseUrlHint: "선택 사항. 비워 두면 공식 엔드포인트를 사용합니다.",
      keyBaseUrlInvalid: "Base URL은 http:// 또는 https://로 시작해야 합니다.",
      add: "추가",
      activeKey: "활성",
      setActive: "사용",
      enabledLabel: "사용 중",
      disabledLabel: "사용 안 함",
      exhaustedLabel: "소진됨",
      enable: "사용",
      disable: "사용 안 함",
      reset: "재설정",
      resetAll: "모두 재설정",
      edit: "편집",
      delete: "삭제",
      keyAdded: "키를 추가했습니다.",
      keyDeleted: "키를 삭제했습니다.",
      keyUpdated: "키를 업데이트했습니다.",
      deleteKeyTitle: "이 키를 삭제할까요?",
      deleteKeyBody: "풀에서 \"{label}\"을(를) 제거할까요? 다른 키는 그대로입니다.",
      editKeyTitle: "키 편집",
      keyKeepHint: "키를 비워 두면 저장된 키를 유지합니다.",
      keyMissing: "저장된 키 없음",
      poolInvalid: "키 풀 데이터가 올바르지 않습니다.",
      poolLimit: "키 풀이 가득 찼습니다.",
      poolMissing: "해당 키가 더 이상 풀에 없습니다.",
      poolMalformed: "저장된 키 풀을 안전하게 읽을 수 없어 변경하지 않았습니다.",
      permissionsFolders: "권한 및 폴더",
      extraDirectories: "추가 디렉터리",
      addDirectory: "폴더 추가",
      dirPlaceholder: "절대 경로",
      dirInvalid: "폴더 경로를 입력하세요.",
      noDirs: "없음",
      restrictedFolders: "비허용 영역",
      restrictedFoldersHint: "AIPA가 접근할 수 없는 폴더입니다. 여기에 추가된 폴더와 그 하위 폴더에서는 셸과 터미널, 파일 도구, diff, 예약 작업이 거부됩니다. 그 밖의 경로는 기본적으로 모두 허용됩니다.",
      restrictedFoldersEmpty: "비허용 영역이 없습니다.",
      chooseRestrictedFolder: "비허용 영역 추가…",
      folderAdded: "비허용 영역에 추가했습니다.",
      folderNotAdded: "해당 폴더가 비허용 영역에 추가되지 않았습니다.",
      folderNotRemoved: "해당 폴더가 비허용 영역 목록에 없습니다.",
      folderRemoved: "제한을 해제했습니다.",
      removeFolderTitle: "이 제한을 해제할까요?",
      removeFolderBody: "AIPA가 \"{path}\"에 다시 접근할 수 있게 됩니다. 디스크의 파일은 변경되지 않습니다.",
      removeFolderAria: "폴더 {folder} 제한 해제",
      removeDirAria: "디렉터리 {dir} 제거",
      permissionsLoadFailed: "권한 설정을 읽지 못했습니다.",
      foldersLoadFailed: "비허용 영역 목록을 읽지 못했습니다.",
      permissionsHint: "추가 디렉터리는 Claude CLI 설정 파일에 기록되며, 그 밖의 설정은 그대로 유지됩니다. 규칙은 여기서 편집하지 않습니다. 권한 요청에서 \"항상 허용\"을 선택하면 해당 도구/명령이 자동으로 기억됩니다.",
      confirmDelete: "삭제",
      confirmRemove: "제거",
      tabsLabel: "설정 섹션",
      tabGeneral: "AI 및 권한",
      tabPet: "모양 및 동작",
      tabExtensions: "확장",
      tabAbout: "정보",
      navPool: "키",
      navFolder: "폴더",
      navBehavior: "동작",
      navPermissions: "권한",
      navPet: "펫",
      navAppearance: "모양",
      navPlugins: "위젯",
      navMcp: "MCP",
      navShortcuts: "단축키",
      navVersion: "버전",
      navOrg: "조직",
      organisation: "조직",
      orgDepartments: "부서 {n}개",
      orgDepartmentOne: "부서 {n}개",
      orgActive: "활성 · {name}",
      orgNoActive: "활성 부서 없음",
      openOrganisation: "조직 열기",
      orgHint: "조직 창에서 구조, 팀, 역할을 편집하세요.",
      plugins: "위젯",
      pluginsHint: "설치된 위젯과 추가 도구입니다. 변경은 펫을 재시작하지 않고 적용됩니다.",
      pluginInstalled: "설치됨",
      pluginNone: "설치된 위젯이 없습니다.",
      pluginLoadFailed: "위젯 목록을 읽지 못했습니다.",
      pluginSourceLocal: "로컬",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "외부",
      pluginUninstall: "제거",
      pluginUninstallTitle: "이 플러그인을 제거할까요?",
      pluginUninstallBody: "플러그인 레지스트리에서 \"{name}\"을(를) 제거할까요? 앱에 복사된 파일은 삭제되지 않습니다.",
      pluginUninstalled: "플러그인을 제거했습니다.",
      pluginUninstallFailed: "플러그인이 아직 목록에 있어 제거되지 않았습니다.",
      pluginToggleFailed: "플러그인 목록이 변경을 확인하지 못했습니다.",
      mcp: "MCP 서버",
      mcpHint: "에이전트가 호출할 수 있는 서버입니다. 변경은 설정 파일에 기록되며, 다시 불러오기는 실행 중인 엔진에 재읽기를 요청합니다.",
      mcpNone: "구성된 MCP 서버가 없습니다.",
      mcpLoadFailed: "MCP 구성을 읽지 못했습니다.",
      mcpConfigPath: "설정 파일",
      mcpServerName: "서버",
      mcpStatus: "상태",
      mcpStatusStarting: "시작 중",
      mcpStatusReady: "준비됨",
      mcpStatusFailed: "실패",
      mcpStatusCancelled: "취소됨",
      mcpEnvKeys: "환경 키: {keys}",
      mcpHeaderKeys: "헤더 키: {keys}",
      mcpAdd: "서버 추가",
      mcpAddTitle: "MCP 서버 추가",
      mcpCancel: "취소",
      mcpNamePlaceholder: "server-name",
      mcpNameInvalid: "1-64자의 영문, 숫자, 점, 대시 또는 밑줄을 사용하세요.",
      mcpNameExists: "이미 구성된 이름입니다.",
      mcpCommandRequired: "stdio에는 명령이 필요합니다.",
      mcpArgsHint: "쉼표로 구분",
      mcpUrlRequired: "URL은 http:// 또는 https://로 시작해야 합니다.",
      mcpAddOk: "서버를 추가했습니다.",
      mcpAddFailed: "서버가 추가되지 않았습니다.",
      mcpRemoveTitle: "이 서버를 제거할까요?",
      mcpRemoveBody: "MCP 구성에서 \"{name}\"을(를) 제거할까요? 파일은 삭제되지 않습니다.",
      mcpRemoved: "서버를 제거했습니다.",
      mcpRemoveFailed: "서버가 아직 구성되어 있어 제거되지 않았습니다.",
      mcpToggleFailed: "MCP 목록이 변경을 확인하지 못했습니다.",
      mcpReload: "다시 불러오기",
      mcpReloading: "다시 불러오는 중…",
      mcpReloadOk: "엔진이 다시 불러오기를 수락했습니다. 상태는 엔진이 보고하는 대로 표시됩니다.",
      mcpReloadNoEngine: "다시 불러올 실행 중인 엔진이 없습니다.",
      mcpReloadFailed: "엔진이 다시 불러오기를 수락하지 않았습니다.",
      mcpSecretsNote: "자격 증명 값은 표시하지 않으며 키 이름만 나열합니다.",
    },
  };

  // The same ids the app writes. Theme order mirrors THEMES in
  // settingsConstants.ts; language offers the two languages the app ships.
  var THEMES = ["system", "vscode", "light"];
  var LANGUAGES = ["en", "zh-CN"];
  // The ids SettingsAdvanced.tsx writes; anything else is shown as missing.
  var PERMISSION_MODES = [
    "default", "acceptEdits", "autoReview", "dontAsk", "plan", "bypassPermissions",
  ];
  // `permissions.defaultMode` in the Claude CLI settings file uses the same six
  // ids PermissionsSettingsPanel.tsx offers. Kept apart from the AIPA pref above
  // because the two stores are different and main validates them separately.
  var CLI_PERMISSION_MODES = [
    "default", "acceptEdits", "autoEdit", "plan", "dontAsk", "bypassPermissions",
  ];
  // Same format the preload and main enforce; the form refuses earlier so the
  // Add button can say why.
  var PANEL_KEY_RE = /^(sk-ant-|sk-)[A-Za-z0-9_-]+$/;
  var PANEL_BASE_URL_RE = /^https?:\/\/[^\s]+$/i;
  // The same conservative spec the preload and main enforce; checked here only
  // so an invalid name never leaves the panel. The preload is the authority.
  var PANEL_MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var PANEL_MCP_TYPES = ["stdio", "http", "sse"];
  // The pet's mutually-exclusive idle behaviour and its frequency enum. Same
  // ids the pet's own settings tab and `setIdleBehavior` command use.
  var IDLE_BEHAVIORS = ["none", "roam", "activities"];
  var IDLE_FREQUENCIES = ["low", "medium", "high"];
  // The page is a sandboxed renderer with no `process`; the platform only
  // decides whether one hint says "Mac" and whether a Windows/macOS-only row
  // is disabled elsewhere.
  function isMacPlatform() {
    return /mac/i.test((navigator && navigator.platform) || "");
  }
  function isWinOrMac() {
    return isMacPlatform() || /win/i.test((navigator && navigator.platform) || "");
  }
  function isWinPlatform() {
    return /win/i.test((navigator && navigator.platform) || "");
  }
  // The merged Settings window's own bridge. Present when the panel is hosted
  // in settings.html (window.settingsAPI), absent in the 550px pet surface.
  // `isEmbedded` marks AIPA's host; standalone keeps the fork's General/Pet
  // pages, so the embedded-only rows (settings scale, startup/system, the
  // continuous size slider) are added to the panel only there.
  function settingsHost() {
    return window.settingsAPI && typeof window.settingsAPI === "object"
      ? window.settingsAPI : null;
  }
  function isEmbeddedSettings() {
    var host = settingsHost();
    return !!(host && host.isEmbedded === true);
  }

  // ── Pages ────────────────────────────────────────────────────────────────
  // The settings used to be one long scroll with a jump bar. They are five
  // pages now, each holding only its own sections; the rail switches pages
  // instead of scrolling to a row. The grouping is by what the user is doing:
  // what the assistant may use and where (keys, folder, permissions), how it
  // looks and interrupts, the installed add-ons, and the reference rows. The order of the keys
  // is the rail's order and also the section order inside each page.
  var TABS = ["general", "pet", "about"];
  var TAB_LABEL_KEY = {
    general: "tabGeneral",
    pet: "tabPet",
    extensions: "tabExtensions",
    about: "tabAbout",
  };
  // A section key -> the page that owns it. `focusTabFor` uses this to switch
  // to the right page before a directive or a row action asks for focus.
  var SECTION_TAB = {
    pool: "general",
    folder: "general",
    behavior: "pet",
    permissions: "general",
    pet: "pet",
    org: "pet",
    appearance: "pet",
    plugins: "extensions",
    mcp: "extensions",
    shortcuts: "about",
    version: "about",
  };
  // The nav keys the old jump bar used; kept so a directive that names one of
  // them still lands on the right page.
  var NAV_KEY_TAB = {
    navPool: "general",
    navFolder: "general",
    navBehavior: "pet",
    navPermissions: "general",
    navPet: "pet",
    navOrg: "pet",
    navAppearance: "pet",
    navPlugins: "extensions",
    navMcp: "extensions",
    navShortcuts: "about",
    navVersion: "about",
  };

  function fill(template, params) {
    var out = String(template || "");
    var source = params || {};
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) {
      out = out.split("{" + keys[i] + "}").join(String(source[keys[i]]));
    }
    return out;
  }

  function mount(host, api) {
    var hostApi = api || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-settings-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    var initialMode = hostApi.mode === "light" ? "light" : "dark";
    host.dataset.mode = initialMode;
    if (document.documentElement) document.documentElement.dataset.mode = initialMode;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var bodyEl = sh.getElementById("body");
    var headEl = sh.getElementById("head");
    var footEl = sh.getElementById("foot");
    var tabsEl = sh.getElementById("tabs");
    var sectionsEl = sh.getElementById("sections");
    var footNoteEl = sh.getElementById("footNote");
    var scrimEl = sh.getElementById("scrim");
    var dialogEl = sh.getElementById("dialog");
    var dialogTitleEl = sh.getElementById("dialogTitle");
    var dialogBodyEl = sh.getElementById("dialogBody");
    var dialogFieldsEl = sh.getElementById("dialogFields");
    var dialogErrorEl = sh.getElementById("dialogError");
    var dialogCancelEl = sh.getElementById("dialogCancel");
    var dialogConfirmEl = sh.getElementById("dialogConfirm");

    var state = {
      summary: emptySummary(),
      keyDraft: "",
      keyError: "",
      keyOk: "",
      note: "",
      noteTone: "",
      mode: initialMode,
      busy: "",
      // Which settings page is showing. Remembered across repaints within the
      // window's lifetime; a fresh window starts on General.
      settingsTab: "general",
      focusKey: "",
      pathEl: null,
      booted: false,
      closing: false,
      failed: false,
      heightFrame: null,
      fitFrame: null,
      // Host-side state read through window.settingsAPI in the embedded
      // Settings window (null until answered; harmless in other hosts).
      sizeContext: null,
      startup: null,
      sizeSlider: null,
      // Key pool (sanitized rows; no key material ever lands here).
      pool: [],
      poolActiveId: "",
      poolLoaded: false,
      poolError: "",
      newPoolLabel: "",
      newPoolKey: "",
      newPoolBaseUrl: "",
      addPoolError: "",
      // Claude CLI permissions view.
      permissions: emptyPermissions(),
      permissionsLoaded: false,
      permissionsError: "",
      // Folders the file-system gate may read; null = not read yet.
      folders: null,
      foldersLoaded: false,
      foldersError: "",
      // Plugins: the registry list, the sidebar scan, and the install form.
      plugins: [],
      pluginsLoaded: false,
      pluginsError: "",
      pluginPending: Object.create(null),
      // MCP: config servers (env key names only), runtime reports, add form.
      mcpServers: [],
      mcpLoaded: false,
      mcpError: "",
      mcpEngine: "",
      mcpPath: "",
      mcpRuntime: Object.create(null),
      mcpPending: Object.create(null),
      mcpAddOpen: false,
      mcpNewName: "",
      mcpNewType: "stdio",
      mcpNewCommand: "",
      mcpNewArgs: "",
      mcpNewUrl: "",
      mcpAddError: "",
      mcpReloading: false,
      mcpNote: "",
      mcpNoteTone: "",
      // One in-panel dialog at a time (no native prompt/confirm).
      dialog: null,
      dialogReturn: "",
    };
    var dialogCloseTimer = null;
    var dialogClosing = false;
    var dialogWasOpen = false;
    var observer = null;

    function lang() {
      var code = (document.documentElement.lang || "en").toLowerCase();
      if (code.indexOf("zh") === 0) return "zh";
      if (code.indexOf("ko") === 0) return "ko";
      return "en";
    }
    function t() { return STRINGS[lang()] || STRINGS.en; }

    function textValue(value) {
      if (typeof value === "string") {
        var trimmed = value.trim();
        return trimmed || "";
      }
      if (typeof value === "number" && isFinite(value)) return String(value);
      return "";
    }

    // ── Normalization ────────────────────────────────────────────────────────
    // `load()` is another process's data; only these fields are adopted. A key
    // or token in the payload has no field here to land in.
    function emptySummary() {
      return {
        workingDir: "",
        theme: "",
        language: "",
        hasApiKey: null,
        keyCount: 0,
        appVersion: "",
        engine: "",
        fontSize: 0,
        permissionMode: "",
        notifySound: null,
        desktopNotifications: null,
        petSize: "",
        petSoundMuted: null,
        petDoNotDisturb: null,
        launchAtLogin: null,
        // The old Pet tab's switches. `null` = not reported by this build.
        petKeepSizeAcrossDisplays: null,
        petGravity: null,
        petAllowEdgePinning: null,
        petDisableMiniMode: null,
        petFullscreenAutoHide: null,
        petAlwaysOnTop: null,
        petEyeTracking: null,
        petTestReactions: null,
        petRoamConstrainAxis: null,
        petIdleBehavior: "",
        petIdleActivityFrequency: "",
        // Startup & system rows (embedded Settings window).
        petLowPowerIdleMode: null,
        petKeepAwakeWhileWorking: null,
        petDisableHardwareAcceleration: null,
        petShowTray: null,
        petShowDock: null,
        // Settings-window zoom (per display, percent; 0 = not loaded).
        displayScale: 0,
        orgDepartmentCount: 0,
        orgActiveDepartment: "",
      };
    }
    var ENGINE_IDS = ["codex", "claude", "gemini", "qwen", "deepseek"];
    function booleanOrNull(value) {
      return typeof value === "boolean" ? value : null;
    }

    // Engine status from main is another process's data: only these fields,
    // coerced to primitives. A key has no field here to land in.
    function normalizeCapabilities(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var out = {};
      for (var key in source) {
        if (Object.prototype.hasOwnProperty.call(source, key) && typeof source[key] === "boolean") {
          out[key] = source[key];
        }
      }
      return out;
    }

    function normalize(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var rawSize = source.fontSize;
      return {
        workingDir: textValue(source.workingDir),
        theme: textValue(source.theme),
        language: textValue(source.language),
        hasApiKey: typeof source.hasApiKey === "boolean" ? source.hasApiKey : null,
        keyCount: typeof source.keyCount === "number" && source.keyCount > 0 ? source.keyCount : 0,
        appVersion: textValue(source.appVersion),
        engine: ENGINE_IDS.indexOf(textValue(source.engine)) !== -1
          ? textValue(source.engine) : "codex",
        fontSize: typeof rawSize === "number" && isFinite(rawSize) && rawSize > 0
          ? Math.max(10, Math.min(32, Math.round(rawSize))) : 0,
        permissionMode: PERMISSION_MODES.indexOf(textValue(source.permissionMode)) !== -1
          ? textValue(source.permissionMode) : "",
        notifySound: typeof source.notifySound === "boolean" ? source.notifySound : null,
        desktopNotifications: typeof source.desktopNotifications === "boolean"
          ? source.desktopNotifications : null,
        petSize: textValue(source.petSize),
        petSoundMuted: typeof source.petSoundMuted === "boolean" ? source.petSoundMuted : null,
        petDoNotDisturb: typeof source.petDoNotDisturb === "boolean"
          ? source.petDoNotDisturb : null,
        launchAtLogin: typeof source.launchAtLogin === "boolean" ? source.launchAtLogin : null,
        petKeepSizeAcrossDisplays: booleanOrNull(source.petKeepSizeAcrossDisplays),
        petGravity: booleanOrNull(source.petGravity),
        petAllowEdgePinning: booleanOrNull(source.petAllowEdgePinning),
        petDisableMiniMode: booleanOrNull(source.petDisableMiniMode),
        petFullscreenAutoHide: booleanOrNull(source.petFullscreenAutoHide),
        petAlwaysOnTop: booleanOrNull(source.petAlwaysOnTop),
        petEyeTracking: booleanOrNull(source.petEyeTracking),
        petTestReactions: booleanOrNull(source.petTestReactions),
        petRoamConstrainAxis: booleanOrNull(source.petRoamConstrainAxis),
        petIdleBehavior: IDLE_BEHAVIORS.indexOf(textValue(source.petIdleBehavior)) !== -1
          ? textValue(source.petIdleBehavior) : "",
        petIdleActivityFrequency:
          IDLE_FREQUENCIES.indexOf(textValue(source.petIdleActivityFrequency)) !== -1
            ? textValue(source.petIdleActivityFrequency) : "",
        petLowPowerIdleMode: booleanOrNull(source.petLowPowerIdleMode),
        petKeepAwakeWhileWorking: booleanOrNull(source.petKeepAwakeWhileWorking),
        petDisableHardwareAcceleration: booleanOrNull(source.petDisableHardwareAcceleration),
        petShowTray: booleanOrNull(source.petShowTray),
        petShowDock: booleanOrNull(source.petShowDock),
        displayScale: 0,
        orgDepartmentCount: typeof source.orgDepartmentCount === "number" &&
          isFinite(source.orgDepartmentCount) && source.orgDepartmentCount > 0
          ? Math.min(5000, Math.round(source.orgDepartmentCount)) : 0,
        orgActiveDepartment: textValue(source.orgActiveDepartment),
      };
    }
    function configured(summary) {
      return summary.hasApiKey === true || summary.keyCount > 0;
    }

    function emptyPermissions() {
      return {
        additionalDirectories: [],
        defaultMode: "default",
      };
    }

    // The preload already sanitizes; this is the panel's own boundary against
    // a bridge from another build. Only strings survive, bounded and deduped.
    function normalizeRuleList(rows) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(rows)) return out;
      for (var i = 0; i < rows.length; i++) {
        var rule = textValue(rows[i]);
        if (!rule || rule.length > 400 || seen[rule]) continue;
        seen[rule] = true;
        out.push(rule);
        if (out.length >= 200) break;
      }
      return out;
    }
    function normalizePermissions(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      var mode = textValue(source.defaultMode);
      return {
        additionalDirectories: normalizeRuleList(source.additionalDirectories),
        defaultMode: CLI_PERMISSION_MODES.indexOf(mode) !== -1 ? mode : "default",
      };
    }
    function normalizePool(raw) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var row = raw[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        var id = textValue(row.id);
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({
          id: id,
          label: textValue(row.label) || id,
          baseUrl: textValue(row.baseUrl),
          enabled: row.enabled === true,
          exhausted: row.exhausted === true,
          hasKey: row.hasKey === true,
          masked: textValue(row.masked),
        });
        if (out.length >= 50) break;
      }
      return out;
    }
    function normalizeFolderList(raw) {
      if (!Array.isArray(raw)) return null;
      var out = [];
      for (var i = 0; i < raw.length; i++) {
        var dir = textValue(raw[i]);
        if (!dir || dir.length > 1000 || dir.indexOf("\0") !== -1) continue;
        out.push(dir);
        if (out.length >= 100) break;
      }
      return out;
    }

    function normalizePlugins(raw) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var row = raw[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        var name = textValue(row.name);
        if (!name || seen[name] || /[\u0000-\u001F\u007F]/.test(name)) continue;
        seen[name] = true;
        out.push({
          name: name,
          version: textValue(row.version),
          source: textValue(row.source),
          enabled: row.enabled === true,
          description: textValue(row.description),
          mcpCount: typeof row.mcpCount === "number" && row.mcpCount > 0 ? row.mcpCount : 0,
          hooksCount: typeof row.hooksCount === "number" && row.hooksCount > 0 ? row.hooksCount : 0,
        });
        if (out.length >= 200) break;
      }
      return out;
    }

    function normalizeMcpServers(raw) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var row = raw[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        var name = textValue(row.name);
        if (!name || seen[name] || /[\u0000-\u001F\u007F]/.test(name)) continue;
        seen[name] = true;
        var args = [];
        if (Array.isArray(row.args)) {
          for (var j = 0; j < row.args.length && args.length < 32; j++) {
            var arg = textValue(row.args[j]);
            if (arg) args.push(arg);
          }
        }
        out.push({
          name: name,
          type: row.type === "http" || row.type === "sse" ? row.type : "stdio",
          command: textValue(row.command),
          args: args,
          url: textValue(row.url),
          disabled: row.disabled === true,
          envKeys: normalizeKeyNames(row.envKeys),
          headerKeys: normalizeKeyNames(row.headerKeys),
        });
        if (out.length >= 200) break;
      }
      return out;
    }

    // Environment and header *names* only. The bridge never sends values, and
    // this boundary would drop them if another build did.
    function normalizeKeyNames(raw) {
      var out = [];
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var key = textValue(raw[i]);
        if (!key || !/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(key)) continue;
        out.push(key);
        if (out.length >= 50) break;
      }
      return out;
    }

    function normalizeMcpRuntime(raw) {
      var out = Object.create(null);
      var rows = raw && typeof raw === "object" && Array.isArray(raw.startup) ? raw.startup : [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var name = textValue(row.serverName);
        var status = row.status;
        if (!name || out[name]) continue;
        if (status !== "starting" && status !== "ready" &&
          status !== "failed" && status !== "cancelled") continue;
        out[name] = {
          status: status,
          failureReason: textValue(row.failureReason),
        };
      }
      return out;
    }

    function themeLabel(id) {
      var copy = t();
      if (id === "light") return copy.themeLight;
      if (id === "vscode") return copy.themeDark;
      if (id === "system") return copy.themeSystem;
      return id;
    }
    function currentTheme(summary) {
      var raw = (summary.theme || "").toLowerCase();
      return THEMES.indexOf(raw) !== -1 ? raw : "system";
    }
    function currentLanguage(summary) {
      var raw = (summary.language || "").toLowerCase();
      if (raw.indexOf("zh") === 0) return "zh-CN";
      if (raw.indexOf("en") === 0) return "en";
      // "system" (the app's follow-the-OS sentinel) is shown as the language
      // the surface is painting right now; choosing one pins it.
      var shown = (document.documentElement.lang || "en").toLowerCase();
      return shown.indexOf("zh") === 0 ? "zh-CN" : "en";
    }
    function resolveMode(themeId) {
      if (themeId === "light") return "light";
      if (themeId === "vscode") return "dark";
      if (themeId === "system") {
        try {
          return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark" : "light";
        } catch (err) { /* fall through */ }
      }
      return state.mode || "dark";
    }

    // ── Bridge ───────────────────────────────────────────────────────────────
    // Writes live on the preload's `settingsPanelAPI`, not on the hosting page:
    // the surface page owns `load`, while the write bridge is the same one the
    // menu exposes. A missing bridge degrades to a read-only summary rather
    // than throwing.
    function bridge() {
      var candidate = window.settingsPanelAPI;
      return candidate && typeof candidate === "object" ? candidate : null;
    }
    function call(method, args) {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject[method] !== "function") {
        return Promise.reject(new Error("no bridge"));
      }
      try {
        return Promise.resolve(apiObject[method].apply(apiObject, args || []));
      } catch (err) {
        return Promise.reject(err);
      }
    }
    function canWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setModel === "function");
    }
    function canPrefWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setPref === "function");
    }
    function canPetPrefWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.setPetPref === "function");
    }
    function canPoolRead() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.getApiKeyPool === "function");
    }
    function canPoolWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.addApiKey === "function" &&
        typeof apiObject.updateApiKey === "function" &&
        typeof apiObject.setApiKeyEnabled === "function" &&
        typeof apiObject.deleteApiKey === "function" &&
        typeof apiObject.resetApiKeyExhausted === "function" &&
        typeof apiObject.setActiveApiKey === "function");
    }
    function canPermissionsWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.getPermissions === "function" &&
        typeof apiObject.savePermissions === "function");
    }
    function canFolderWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.getRestrictedFolders === "function" &&
        typeof apiObject.removeRestrictedFolder === "function" &&
        typeof apiObject.addRestrictedFolder === "function");
    }
    function canPluginRead() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.pluginList === "function");
    }
    function canPluginWrite() {
      var apiObject = bridge();
      return !!(canPluginRead() && typeof apiObject.pluginSetEnabled === "function" &&
        typeof apiObject.pluginUninstall === "function");
    }
    function canMcpRead() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.mcpList === "function");
    }
    function canMcpWrite() {
      var apiObject = bridge();
      return !!(canMcpRead() && typeof apiObject.mcpSetEnabled === "function" &&
        typeof apiObject.mcpAdd === "function" &&
        typeof apiObject.mcpRemove === "function");
    }
    function canMcpReload() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.mcpReload === "function");
    }

    function errorText(err) {
      var raw = err instanceof Error ? err.message : String(err || "");
      return raw
        .replace(/^Error invoking remote method '[^']+':\s*/, "")
        .replace(/^Error:\s*/, "")
        .slice(0, 200);
    }
    function keyErrorText(result) {
      var copy = t();
      var code = result && typeof result.code === "string" ? result.code : "";
      if (code === "empty") return copy.keyEmpty;
      if (code === "invalid") return copy.keyInvalid;
      if (code === "rejected") return copy.keyRejected;
      if (result && typeof result.error === "string" && result.error) return result.error.slice(0, 200);
      return copy.saveFailed;
    }
    function poolErrorText(result) {
      var copy = t();
      var code = result && typeof result.code === "string" ? result.code : "";
      if (code === "empty") return copy.keyEmpty;
      if (code === "invalid") return copy.poolInvalid;
      if (code === "limit") return copy.poolLimit;
      if (code === "missing") return copy.poolMissing;
      if (code === "malformed") return copy.poolMalformed;
      if (result && typeof result.error === "string" && result.error) return result.error.slice(0, 200);
      return copy.saveFailed;
    }
    function permissionsErrorText(result) {
      var copy = t();
      if (result && result.code === "invalid") return copy.poolInvalid;
      if (result && typeof result.error === "string" && result.error) return result.error.slice(0, 200);
      return copy.saveFailed;
    }

    // ── Serialized section writes ────────────────────────────────────────────
    // The pool, the permissions document and the folder grants each have one
    // writer. Work queued under the same key coalesces: a second click replaces
    // the pending request for that control instead of appending a stale one.
    // Different keys run in order. Every answer repaints from what the store
    // returned; a failure re-reads the section rather than leaving an optimistic
    // value standing.
    var opQueues = Object.create(null);

    function enqueueOp(section, key, run, onDone) {
      var queue = opQueues[section];
      if (!queue) queue = opQueues[section] = { running: false, order: [], ops: Object.create(null) };
      var existing = queue.ops[key];
      if (existing) {
        existing.run = run;
        existing.onDone = onDone;
      } else {
        queue.order.push(key);
        queue.ops[key] = { run: run, onDone: onDone };
      }
      if (!queue.running) drainQueue(section);
    }

    function drainQueue(section) {
      var queue = opQueues[section];
      if (!queue || queue.running) return;
      var key = queue.order.shift();
      if (key === undefined) return;
      var op = queue.ops[key];
      delete queue.ops[key];
      if (!op) { drainQueue(section); return; }
      queue.running = true;
      var pending;
      try {
        pending = Promise.resolve(op.run());
      } catch (err) {
        pending = Promise.reject(err);
      }
      pending.catch(function (err) {
        return { ok: false, code: "failed", error: errorText(err) };
      }).then(function (result) {
        queue.running = false;
        try {
          op.onDone(result);
        } catch (err) { /* a handler must not stop the queue */ }
        drainQueue(section);
      });
    }

    function setNote(message, tone) {
      state.note = message || "";
      state.noteTone = tone || "";
    }

    // ── Preference writes ────────────────────────────────────────────────────
    // One write in flight per control. A click while it runs replaces the
    // queued value instead of appending, so a rapid burst coalesces to the
    // user's last choice rather than replaying stale intermediates. Each change
    // paints optimistically, then settles on the value the write returns; a
    // failure restores the last confirmed value and reports via the footer note.
    var pendingWrites = Object.create(null);

    function writeThroughControl(controlId, requested, plan) {
      var slot = pendingWrites[controlId];
      if (!slot) {
        slot = pendingWrites[controlId] = { running: false, queued: null, confirmed: plan.read() };
      }
      // The confirmed value is what the store last agreed to — captured before
      // this optimistic paint so a failure has somewhere honest to return to.
      if (!slot.running) slot.confirmed = plan.read();
      plan.paint(requested);
      state.focusKey = typeof plan.focusId === "function"
        ? plan.focusId(requested) : plan.focusId;
      render();
      if (slot.running) {
        slot.queued = requested;
        return;
      }
      slot.running = true;
      settleWrite(slot, requested, plan);
    }

    function settleWrite(slot, requested, plan) {
      plan.invoke(requested).then(function (result) {
        var ok = !!result && result.ok === true;
        if (ok) slot.confirmed = result.value !== undefined ? result.value : requested;
        if (slot.queued !== null && slot.queued !== undefined) {
          var next = slot.queued;
          slot.queued = null;
          settleWrite(slot, next, plan);
          return;
        }
        slot.running = false;
        state.focusKey = typeof plan.focusId === "function"
          ? plan.focusId(requested) : plan.focusId;
        if (ok) {
          plan.paint(slot.confirmed);
          setNote(t().saved, "ok");
        } else {
          plan.paint(slot.confirmed);
          setNote(result && typeof result.error === "string" && result.error
            ? result.error.slice(0, 200) : t().saveFailed, "error");
        }
        render();
      }, function (err) {
        // A transport failure is not a rejected value: if the user already
        // picked something newer, run that; otherwise roll back.
        if (slot.queued !== null && slot.queued !== undefined) {
          var next = slot.queued;
          slot.queued = null;
          settleWrite(slot, next, plan);
          return;
        }
        slot.running = false;
        state.focusKey = typeof plan.focusId === "function"
          ? plan.focusId(requested) : plan.focusId;
        plan.paint(slot.confirmed);
        setNote(errorText(err) || t().saveFailed, "error");
        render();
      });
    }

    function writeFontSize(value) {
      var next = Math.max(12, Math.min(20, Math.round(value)));
      writeThroughControl("fontSize", next, {
        read: function () { return state.summary.fontSize; },
        paint: function (v) { state.summary.fontSize = v; },
        focusId: function () { return next <= 12 ? "fontSize-plus" : "fontSize-minus"; },
        invoke: function (v) { return call("setPref", ["fontSize", v]); },
      });
    }

    function writePermissionMode(value) {
      writeThroughControl("permissionMode", value, {
        read: function () { return state.summary.permissionMode; },
        paint: function (v) { state.summary.permissionMode = v; },
        focusId: function (v) { return "permission-" + v; },
        invoke: function (v) { return call("setPref", ["permissionMode", v]); },
      });
    }

    function writeAppBool(key, field, focusId) {
      return function (value) {
        writeThroughControl(focusId, value, {
          read: function () { return state.summary[field]; },
          paint: function (v) { state.summary[field] = v; },
          focusId: focusId,
          invoke: function (v) { return call("setPref", [key, v]); },
        });
      };
    }

    function writePetBool(key, field, focusId) {
      return function (value) {
        writeThroughControl(focusId, value, {
          read: function () { return state.summary[field]; },
          paint: function (v) { state.summary[field] = v; },
          focusId: focusId,
          invoke: function (v) { return call("setPetPref", [key, v]); },
        });
      };
    }

    function writePetSize(value) {
      writeThroughControl("petSize", value, {
        read: function () { return petSizeLabel(state.summary.petSize); },
        paint: function (v) { state.summary.petSize = v; },
        focusId: function (v) { return "petSize-" + v; },
        invoke: function (v) { return call("setPetPref", ["size", v]); },
      });
    }

    // The old Pet tab's switches. Every key is written as the switch's own
    // state, except mini mode, whose stored flag is the inverted "disable".
    function writePetSwitch(key, field, focusId) {
      return function (value) {
        writeThroughControl(focusId, value, {
          read: function () { return state.summary[field]; },
          paint: function (v) { state.summary[field] = v; },
          focusId: focusId,
          invoke: function (v) { return call("setPetPref", [key, v]); },
        });
      };
    }

    function writePetIdleBehavior(value) {
      writeThroughControl("petIdleBehavior", value, {
        read: function () { return state.summary.petIdleBehavior; },
        paint: function (v) { state.summary.petIdleBehavior = v; },
        focusId: function (v) { return "petIdleBehavior-" + v; },
        invoke: function (v) { return call("setPetIdleBehavior", [v]); },
      });
    }

    function writePetIdleFrequency(value) {
      writeThroughControl("petIdleActivityFrequency", value, {
        read: function () { return state.summary.petIdleActivityFrequency; },
        paint: function (v) { state.summary.petIdleActivityFrequency = v; },
        focusId: function (v) { return "petIdleFrequency-" + v; },
        invoke: function (v) { return call("setPetPref", ["idleActivityFrequency", v]); },
      });
    }

    // ── Embedded Settings host extras ────────────────────────────────────────
    // The rows the fork's General/Pet tabs used to contribute to Appearance &
    // behavior on the embedded Settings window are read/written through the
    // window's own bridge (window.settingsAPI): the settings-window zoom, the
    // continuous pet-size slider and the startup "restart pending" state.
    // They are only built when `isEmbeddedSettings()` is true; standalone
    // keeps its fork pages untouched.
    var SIZE_UI_MIN = 1;
    var SIZE_UI_MAX = 100;
    var SIZE_UI_DEFAULT = 30;
    var SIZE_PREFS_MAX = 30; // ratio percent at UI 100 (matches settings-size-slider.js)
    var SETTINGS_SCALE_MIN = 80;
    var SETTINGS_SCALE_MAX = 160;
    var SETTINGS_SCALE_STEP = 5;

    function clampSizeUi(ui) {
      var n = Math.round(Number(ui));
      if (!isFinite(n)) n = SIZE_UI_DEFAULT;
      return Math.max(SIZE_UI_MIN, Math.min(SIZE_UI_MAX, n));
    }
    function sizeKeyFromUi(ui) {
      var ratio = Math.round((clampSizeUi(ui) * SIZE_PREFS_MAX / SIZE_UI_MAX) * 10) / 10;
      return "P:" + ratio;
    }
    // Mirrors the prefsSizeToUi mapping the fork slider used; legacy S/M/L
    // values map to the presets the embedded factory migrates them to.
    function sizeUiFromSummary() {
      var raw = String(state.summary.petSize || "");
      var ratio = 0;
      if (raw.indexOf("P:") === 0) ratio = parseFloat(raw.slice(2));
      else if (raw === "S") ratio = 8;
      else if (raw === "M") ratio = 10;
      else if (raw === "L") ratio = 15;
      if (!isFinite(ratio) || ratio <= 0) ratio = 9;
      return clampSizeUi(Math.round(ratio * SIZE_UI_MAX / SIZE_PREFS_MAX));
    }
    function normalizeSizeContext(raw) {
      if (!raw || typeof raw !== "object") return null;
      var ui = Number(raw.ui);
      if (!isFinite(ui) || ui < SIZE_UI_MIN || ui > SIZE_UI_MAX) return null;
      return {
        ui: Math.round(ui),
        synced: raw.synced === true,
        overMax: raw.overMax === true,
      };
    }
    function loadHostExtras() {
      if (!isEmbeddedSettings()) return Promise.resolve(null);
      var host = settingsHost();
      if (!host) return Promise.resolve(null);
      var scalePromise = typeof host.getTextScaleContext === "function"
        ? Promise.resolve().then(function () { return host.getTextScaleContext(); }).catch(function () { return null; })
        : Promise.resolve(null);
      var sizePromise = typeof host.getSizeContext === "function"
        ? Promise.resolve().then(function () { return host.getSizeContext(); }).catch(function () { return null; })
        : Promise.resolve(null);
      var startupPromise = typeof host.getStartupRenderState === "function"
        ? Promise.resolve().then(function () { return host.getStartupRenderState(); }).catch(function () { return null; })
        : Promise.resolve(null);
      return Promise.all([scalePromise, sizePromise, startupPromise]).then(function (values) {
        return { scale: values[0], sizeContext: values[1], startup: values[2] };
      });
    }
    function applyHostExtras(extras) {
      if (!extras || typeof extras !== "object") return;
      if (extras.scale && isFinite(Number(extras.scale.percent))) {
        var pct = Math.round(Number(extras.scale.percent));
        if (pct > 0) {
          state.summary.displayScale = Math.max(SETTINGS_SCALE_MIN,
            Math.min(SETTINGS_SCALE_MAX, pct));
        }
      }
      var ctx = normalizeSizeContext(extras.sizeContext);
      if (ctx) state.sizeContext = ctx;
      if (extras.startup && typeof extras.startup === "object") {
        state.startup = {
          hardwareAccelerationDisabled:
            typeof extras.startup.hardwareAccelerationDisabled === "boolean"
              ? extras.startup.hardwareAccelerationDisabled : null,
          petAlwaysOnTop:
            typeof extras.startup.petAlwaysOnTop === "boolean"
              ? extras.startup.petAlwaysOnTop : null,
        };
      }
    }
    function refreshDisplayScale() {
      if (!isEmbeddedSettings()) return Promise.resolve(null);
      var host = settingsHost();
      if (!host || typeof host.getTextScaleContext !== "function") return Promise.resolve(null);
      return Promise.resolve().then(function () { return host.getTextScaleContext(); }).then(function (context) {
        if (state.closing || !context || !isFinite(Number(context.percent))) return null;
        var rawPct = Math.round(Number(context.percent));
        if (rawPct <= 0) return null;
        var pct = Math.max(SETTINGS_SCALE_MIN, Math.min(SETTINGS_SCALE_MAX, rawPct));
        if (state.summary.displayScale !== pct) {
          state.summary.displayScale = pct;
          var readout = sh.getElementById("settingsScale-value");
          if (readout) {
            readout.textContent = pct + "%";
          } else if (state.settingsTab === "pet") {
            render();
          }
        }
        return pct;
      }).catch(function () { return null; });
    }
    function refreshSizeContext() {
      if (!isEmbeddedSettings()) return Promise.resolve(null);
      var host = settingsHost();
      if (!host || typeof host.getSizeContext !== "function") return Promise.resolve(null);
      return Promise.resolve().then(function () { return host.getSizeContext(); }).then(function (raw) {
        if (state.closing) return null;
        var next = normalizeSizeContext(raw);
        if (!next) return null;
        state.sizeContext = next;
        var slider = state.sizeSlider;
        if (slider && slider.el && sh.contains(slider.el) && !slider.isDragging()) {
          slider.paint(next.ui, !next.synced && next.overMax);
        }
        return next;
      }).catch(function () { return null; });
    }
    function isRestartPending(startupValue, savedValue) {
      return typeof startupValue === "boolean"
        && typeof savedValue === "boolean"
        && startupValue !== savedValue;
    }
    function invokeRestartApp() {
      var host = settingsHost();
      if (!host || typeof host.command !== "function") return;
      Promise.resolve(host.command("restartClawd", { confirmed: true })).catch(function () {});
    }
    function writeDisplayScale(percent) {
      var next = Math.max(SETTINGS_SCALE_MIN, Math.min(SETTINGS_SCALE_MAX,
        Math.round(percent / SETTINGS_SCALE_STEP) * SETTINGS_SCALE_STEP));
      writeThroughControl("displayScale", next, {
        read: function () { return state.summary.displayScale; },
        paint: function (v) { state.summary.displayScale = v; },
        focusId: function () { return next >= SETTINGS_SCALE_MAX
          ? "settingsScale-minus" : "settingsScale-plus"; },
        invoke: function (v) {
          var host = settingsHost();
          if (!host || typeof host.command !== "function") {
            return Promise.resolve({ ok: false, error: t().saveFailed });
          }
          return Promise.resolve(host.command("setTextScaleForDisplay", { value: v / 100 }))
            .then(function (result) {
              if (result && result.status === "ok") return { ok: true, value: v };
              return { ok: false, error: (result && result.message) || t().saveFailed };
            }, function (err) {
              return { ok: false, error: errorText(err) || t().saveFailed };
            });
        },
      });
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function paintChrome(sectionCount) {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(sectionCount);
      countEl.setAttribute("data-zero", sectionCount === 0 ? "true" : "false");
      footNoteEl.textContent = state.failed
        ? copy.loadFailed
        : (state.note || copy.moreNote);
      footNoteEl.classList.toggle("is-error", state.failed || state.noteTone === "error");
      footNoteEl.classList.toggle("is-ok", !state.failed && state.noteTone === "ok");
    }

    function makeSection(title, index) {
      var el = document.createElement("section");
      el.className = "section";

      var heading = document.createElement("h3");
      heading.className = "section-title";
      heading.id = "settings-section-" + index;
      heading.textContent = title;
      el.setAttribute("aria-labelledby", heading.id);
      el.appendChild(heading);

      var fields = document.createElement("div");
      fields.className = "fields";
      el.appendChild(fields);
      return { el: el, fields: fields };
    }

    function makeRow(labelText) {
      var row = document.createElement("div");
      row.className = "field";
      var label = document.createElement("span");
      label.className = "field-label";
      label.textContent = labelText;
      var control = document.createElement("div");
      control.className = "field-control";
      row.appendChild(label);
      row.appendChild(control);
      return { row: row, control: control };
    }

    function readOnlyValue(text, options) {
      var value = document.createElement("span");
      value.className = "field-value";
      var opts = options || {};
      if (opts.missing) value.classList.add("is-missing");
      if (opts.path) value.classList.add("is-path");
      value.textContent = text;
      if (opts.title) value.title = opts.title;
      return value;
    }

    function noteNode(text, tone) {
      var note = document.createElement("span");
      note.className = "note";
      if (tone === "error") note.classList.add("is-error");
      if (tone === "ok") note.classList.add("is-ok");
      note.textContent = text;
      return note;
    }

    // Fallback for a profile with a saved single key but no pool entry: the
    // pool list below has nothing to edit, so this one-line row keeps key
    // entry possible. It is hidden whenever the pool has an entry — pool
    // keys are edited through the pool's own Edit action.
    function singleKeyRow() {
      var copy = t();
      var made = makeRow(copy.apiKey);

      var entry = document.createElement("div");
      entry.className = "key-entry";

      var status = document.createElement("span");
      status.className = "field-value key-status";
      status.setAttribute("aria-label", copy.keyStatusLabel);
      if (configured(state.summary)) {
        status.classList.add("is-ok");
        status.textContent = "✓ " + copy.configured;
      } else {
        status.classList.add("is-missing");
        status.textContent = copy.notConfigured;
      }
      entry.appendChild(status);

      var input = document.createElement("input");
      input.className = "control";
      input.id = "key-input";
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = copy.keyPlaceholder;
      input.title = copy.keyHidden;
      input.setAttribute("aria-label", copy.apiKey);
      input.value = state.keyDraft;
      input.disabled = !!state.busy || !canWrite();
      input.addEventListener("input", function () {
        state.keyDraft = input.value;
        state.keyError = "";
        state.keyOk = "";
      });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          writeKey();
        }
      });

      var replace = document.createElement("button");
      replace.className = "action";
      replace.id = "key-replace";
      replace.type = "button";
      replace.textContent = copy.replaceKey;
      replace.disabled = !!state.busy || !canWrite();
      replace.addEventListener("click", function (event) {
        event.preventDefault();
        writeKey();
      });

      entry.appendChild(input);
      entry.appendChild(replace);
      made.control.appendChild(entry);

      // The hint only appears when there is something to report; an untouched
      // fallback row stays one line.
      if (state.keyError || state.keyOk) {
        var note = noteNode(state.keyError || state.keyOk,
          state.keyError ? "error" : "ok");
        note.classList.add("key-note");
        made.control.appendChild(note);
      }
      return made.row;
    }

    // ── Key pool rows ────────────────────────────────────────────────────────
    function smallButton(id, label, className, onClick) {
      var button = document.createElement("button");
      button.className = "chip-action" + (className ? " " + className : "");
      button.id = id;
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", function (event) {
        event.preventDefault();
        onClick();
      });
      return button;
    }
    function safeDomId(value) {
      return String(value).replace(/[^A-Za-z0-9_-]/g, "_");
    }

    function poolStatusText(entry, active) {
      var copy = t();
      if (entry.exhausted) return copy.exhaustedLabel;
      // "Active" is the key the next turn would use. A disabled or exhausted
      // entry is skipped by the key selector, so it must not say Active.
      if (active && entry.enabled) return copy.activeKey;
      return entry.enabled ? copy.enabledLabel : copy.disabledLabel;
    }

    function poolEntryRow(entry) {
      var copy = t();
      var active = entry.id === state.poolActiveId;
      var enabled = canPoolWrite();
      var domId = safeDomId(entry.id);

      var row = document.createElement("div");
      row.className = "pool-row";
      if (active) row.classList.add("is-active");
      if (entry.exhausted) row.classList.add("is-exhausted");

      var dot = document.createElement("span");
      dot.className = "pool-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.setAttribute("data-state",
        entry.exhausted ? "exhausted" : (entry.enabled ? "enabled" : "off"));

      var main = document.createElement("div");
      main.className = "pool-main";
      var name = document.createElement("span");
      name.className = "pool-name";
      name.textContent = entry.label;
      var meta = document.createElement("span");
      meta.className = "pool-meta";
      var preview = document.createElement("span");
      preview.className = "pool-key";
      preview.textContent = entry.hasKey ? entry.masked : copy.keyMissing;
      if (!entry.hasKey) preview.classList.add("is-missing");
      meta.appendChild(preview);
      if (entry.baseUrl) {
        var endpoint = document.createElement("span");
        endpoint.className = "pool-baseurl";
        endpoint.textContent = entry.baseUrl;
        endpoint.title = entry.baseUrl;
        meta.appendChild(endpoint);
      }
      main.appendChild(name);
      main.appendChild(meta);

      var status = document.createElement("span");
      status.className = "pool-status";
      status.setAttribute("data-state", entry.exhausted ? "exhausted"
        : active && entry.enabled ? "active" : entry.enabled ? "enabled" : "off");
      status.textContent = poolStatusText(entry, active);

      var actions = document.createElement("div");
      actions.className = "pool-actions";
      if (!active && entry.enabled && !entry.exhausted) {
        var use = smallButton("pool-use-" + domId, copy.setActive, "", function () {
          poolAct("pool:active:" + entry.id,
            function () { return call("setActiveApiKey", [{ id: entry.id }]); },
            "pool-use-" + domId);
        });
        use.disabled = !enabled;
        actions.appendChild(use);
      }
      var toggle = smallButton("pool-toggle-" + domId,
        entry.enabled ? copy.disable : copy.enable, "", function () {
          poolAct("pool:toggle:" + entry.id,
            function () {
              return call("setApiKeyEnabled", [{ id: entry.id, enabled: !entry.enabled }]);
            }, "pool-toggle-" + domId);
        });
      toggle.disabled = !enabled;
      toggle.setAttribute("aria-pressed", entry.enabled ? "true" : "false");
      actions.appendChild(toggle);

      if (entry.exhausted) {
        var reset = smallButton("pool-reset-" + domId, copy.reset, "", function () {
          poolAct("pool:reset:" + entry.id,
            function () { return call("resetApiKeyExhausted", [{ id: entry.id }]); },
            "pool-reset-" + domId);
        });
        reset.disabled = !enabled;
        actions.appendChild(reset);
      }

      var edit = smallButton("pool-edit-" + domId, copy.edit, "", function () {
        openDialog({
          kind: "edit-key",
          id: entry.id,
          label: entry.label,
          baseUrl: entry.baseUrl,
          apiKey: "",
          error: "",
        }, "dialog-label");
      });
      edit.disabled = !enabled;
      actions.appendChild(edit);

      var remove = smallButton("pool-delete-" + domId, copy.delete, "is-danger", function () {
        openDialog({
          kind: "delete-key",
          id: entry.id,
          label: entry.label,
          error: "",
        }, "dialogConfirm");
      });
      remove.disabled = !enabled;
      actions.appendChild(remove);

      row.appendChild(dot);
      row.appendChild(main);
      row.appendChild(status);
      row.appendChild(actions);
      return row;
    }

    function poolListRow() {
      var copy = t();
      var made = makeRow(copy.keysLabel);
      if (!state.poolLoaded) {
        made.control.appendChild(readOnlyValue(
          state.poolError || copy.missing, { missing: true, title: state.poolError }));
        return made.row;
      }
      if (!state.pool.length) {
        made.control.appendChild(noteNode(copy.noPoolKeys, ""));
      } else {
        var list = document.createElement("div");
        list.className = "pool-list";
        var anyExhausted = false;
        for (var i = 0; i < state.pool.length; i++) {
          if (state.pool[i].exhausted) anyExhausted = true;
          list.appendChild(poolEntryRow(state.pool[i]));
        }
        made.control.appendChild(list);
        if (anyExhausted && canPoolWrite()) {
          var resetAll = smallButton("pool-reset-all", copy.resetAll, "", function () {
            poolAct("pool:reset:all",
              function () { return call("resetApiKeyExhausted", [{}]); },
              "pool-reset-all");
          });
          made.control.appendChild(resetAll);
        }
      }
      // Every pool key is edited through its own Edit action (label, key and
      // base URL); the pool is what rotates when a key is exhausted.
      made.control.appendChild(noteNode(copy.keyPoolHint, ""));
      if (state.poolError) made.control.appendChild(noteNode(state.poolError, "error"));
      return made.row;
    }

    function poolAddRow() {
      var copy = t();
      var made = makeRow(copy.addKeyLabel);
      var writable = canPoolWrite();
      var grid = document.createElement("div");
      grid.className = "form-grid";

      function field(labelText, input) {
        var wrap = document.createElement("label");
        wrap.className = "form-field";
        var caption = document.createElement("span");
        caption.className = "form-caption";
        caption.textContent = labelText;
        wrap.appendChild(caption);
        wrap.appendChild(input);
        return wrap;
      }

      var labelInput = document.createElement("input");
      labelInput.className = "control";
      labelInput.id = "pool-new-label";
      labelInput.type = "text";
      labelInput.spellcheck = false;
      labelInput.placeholder = copy.keyLabelField;
      labelInput.value = state.newPoolLabel;
      labelInput.disabled = !writable;
      labelInput.addEventListener("input", function () {
        state.newPoolLabel = labelInput.value;
      });

      var keyInput = document.createElement("input");
      keyInput.className = "control";
      keyInput.id = "pool-new-key";
      keyInput.type = "password";
      keyInput.autocomplete = "off";
      keyInput.spellcheck = false;
      keyInput.placeholder = copy.keyValueField;
      keyInput.value = state.newPoolKey;
      keyInput.disabled = !writable;
      keyInput.addEventListener("input", function () {
        state.newPoolKey = keyInput.value;
        state.addPoolError = "";
      });
      keyInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          addPoolKey();
        }
      });

      var urlInput = document.createElement("input");
      urlInput.className = "control";
      urlInput.id = "pool-new-baseurl";
      urlInput.type = "text";
      urlInput.spellcheck = false;
      urlInput.placeholder = copy.keyBaseUrlField;
      urlInput.value = state.newPoolBaseUrl;
      urlInput.disabled = !writable;
      urlInput.addEventListener("input", function () {
        state.newPoolBaseUrl = urlInput.value;
        state.addPoolError = "";
      });
      urlInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          addPoolKey();
        }
      });

      grid.appendChild(field(copy.keyLabelField, labelInput));
      grid.appendChild(field(copy.keyValueField, keyInput));
      grid.appendChild(field(copy.keyBaseUrlField, urlInput));
      made.control.appendChild(grid);

      var line = document.createElement("div");
      line.className = "inline-line";
      var add = document.createElement("button");
      add.className = "action";
      add.id = "pool-add";
      add.type = "button";
      add.textContent = copy.add;
      add.disabled = !writable;
      add.addEventListener("click", function (event) {
        event.preventDefault();
        addPoolKey();
      });
      line.appendChild(add);
      line.appendChild(noteNode(state.addPoolError || copy.keyBaseUrlHint,
        state.addPoolError ? "error" : ""));
      made.control.appendChild(line);
      return made.row;
    }

    // ── Permissions & folder rows ────────────────────────────────────────────
    function dirListRow() {
      var copy = t();
      var made = makeRow(copy.extraDirectories);
      if (!state.permissionsLoaded) {
        made.control.appendChild(readOnlyValue(
          state.permissionsError || copy.missing,
          { missing: true, title: state.permissionsError }));
        return made.row;
      }
      var list = state.permissions.additionalDirectories || [];
      var wrap = document.createElement("div");
      wrap.className = "rule-list";
      if (!list.length) {
        wrap.appendChild(noteNode(copy.noDirs, ""));
      } else {
        for (var i = 0; i < list.length; i++) {
          (function (index, dir) {
            var row = document.createElement("div");
            row.className = "rule-row";
            var text = document.createElement("span");
            text.className = "rule-text is-path";
            text.textContent = dir;
            text.title = dir;
            var remove = smallButton("dir-remove-" + index, "✕", "is-icon", function () {
              var next = Object.assign({}, state.permissions);
              var dirs = (state.permissions.additionalDirectories || []).slice();
              dirs.splice(index, 1);
              next.additionalDirectories = dirs;
              savePermissions(next, "dir-add");
            });
            remove.disabled = !canPermissionsWrite();
            remove.setAttribute("aria-label", fill(copy.removeDirAria, { dir: dir }));
            remove.title = fill(copy.removeDirAria, { dir: dir });
            row.appendChild(text);
            row.appendChild(remove);
            wrap.appendChild(row);
          })(i, list[i]);
        }
      }
      made.control.appendChild(wrap);
      var add = smallButton("dir-add", copy.addDirectory, "", function () {
        openDialog({ kind: "add-dir", value: "", error: "" }, "dialog-dir");
      });
      add.disabled = !canPermissionsWrite();
      made.control.appendChild(add);
      return made.row;
    }

    function restrictedFoldersRow() {
      var copy = t();
      var made = makeRow(copy.restrictedFolders);
      var wrap = document.createElement("div");
      wrap.className = "rule-list";
      if (!state.foldersLoaded) {
        wrap.appendChild(readOnlyValue(
          state.foldersError || copy.missing,
          { missing: true, title: state.foldersError }));
      } else if (state.foldersError && !state.folders) {
        wrap.appendChild(noteNode(copy.foldersLoadFailed, "error"));
      } else if (!state.folders || !state.folders.length) {
        wrap.appendChild(noteNode(copy.restrictedFoldersEmpty, ""));
      } else {
        for (var i = 0; i < state.folders.length; i++) {
          (function (dir) {
            var row = document.createElement("div");
            row.className = "rule-row is-folder";
            var text = document.createElement("span");
            text.className = "rule-text is-path";
            text.textContent = dir;
            text.title = dir;
            var remove = smallButton("folder-remove-" + safeDomId(dir), "✕", "is-icon", function () {
              openDialog({ kind: "remove-folder", dir: dir, error: "" }, "dialogConfirm");
            });
            remove.disabled = !canFolderWrite();
            remove.setAttribute("aria-label", fill(copy.removeFolderAria, { folder: dir }));
            remove.title = fill(copy.removeFolderAria, { folder: dir });
            row.appendChild(text);
            row.appendChild(remove);
            wrap.appendChild(row);
          })(state.folders[i]);
        }
      }
      made.control.appendChild(wrap);
      var add = smallButton("folder-add", copy.chooseRestrictedFolder, "", function () {
        restrictFolder();
      });
      add.disabled = !canFolderWrite();
      made.control.appendChild(add);
      made.control.appendChild(noteNode(copy.restrictedFoldersHint, ""));
      made.control.appendChild(noteNode(copy.permissionsHint, ""));
      return made.row;
    }

    function segmented(groupLabel, idPrefix, options, activeId, onPick, opts) {
      var config = opts || {};
      var writable = config.canWrite === undefined
        ? (!state.busy && canWrite()) : config.canWrite === true;
      var group = document.createElement("div");
      group.className = "seg-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", groupLabel);
      for (var i = 0; i < options.length; i++) {
        (function (option) {
          var button = document.createElement("button");
          button.className = "seg";
          button.id = idPrefix + "-" + option.id;
          button.type = "button";
          button.textContent = option.label;
          button.setAttribute("aria-pressed", option.id === activeId ? "true" : "false");
          button.disabled = !writable;
          button.addEventListener("click", function (event) {
            event.preventDefault();
            onPick(option.id);
          });
          group.appendChild(button);
        })(options[i]);
      }
      return group;
    }

    // A boolean control matching the segmented pickers' weight: a small track
    // and knob, amber when on, the state word beside it. It is a real button
    // with role=switch, so Space/Enter activate it like any other button.
    function switchControl(label, id, checked, onToggle, disabled, onText, offText) {
      var button = document.createElement("button");
      button.className = "switch";
      button.id = id;
      button.type = "button";
      button.setAttribute("role", "switch");
      button.setAttribute("aria-checked", checked === true ? "true" : "false");
      button.setAttribute("aria-label", label);
      button.disabled = !!disabled;

      var track = document.createElement("span");
      track.className = "switch-track";
      track.setAttribute("aria-hidden", "true");
      var knob = document.createElement("span");
      knob.className = "switch-knob";
      track.appendChild(knob);

      var text = document.createElement("span");
      text.className = "switch-text";
      text.setAttribute("aria-hidden", "true");
      text.textContent = checked === true
        ? (onText || t().on)
        : (offText || t().off);

      button.appendChild(track);
      button.appendChild(text);
      button.addEventListener("click", function (event) {
        event.preventDefault();
        if (button.disabled) return;
        onToggle(checked !== true);
      });
      return button;
    }

    function themeRow() {
      var copy = t();
      var made = makeRow(copy.theme);
      var options = [
        { id: "system", label: copy.themeSystem },
        { id: "vscode", label: copy.themeDark },
        { id: "light", label: copy.themeLight },
      ];
      made.control.appendChild(segmented(
        copy.theme, "theme", options, currentTheme(state.summary), writeTheme));
      return made.row;
    }

    function languageRow() {
      var copy = t();
      var made = makeRow(copy.language);
      var options = [
        { id: "en", label: copy.languageEnglish },
        { id: "zh-CN", label: copy.languageChinese },
      ];
      made.control.appendChild(segmented(
        copy.language, "lang", options, currentLanguage(state.summary), writeLanguage));
      return made.row;
    }

    function versionRow() {
      var copy = t();
      var made = makeRow(copy.appVersion);
      made.control.appendChild(readOnlyValue(state.summary.appVersion || copy.missing, {
        missing: !state.summary.appVersion,
      }));
      return made.row;
    }

    var ABOUT_REPO_URL = "https://github.com/CipherSlinger/AIPA";

    function openAboutLink(url) {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject.openExternal !== "function") return;
      try { apiObject.openExternal(url); } catch (err) { /* best-effort link */ }
    }

    function aboutBrandNode() {
      var copy = t();
      var brand = document.createElement("div");
      brand.className = "about-brand";
      var name = document.createElement("div");
      name.className = "about-brand-name";
      name.textContent = "AIPA";
      var tagline = document.createElement("div");
      tagline.className = "about-brand-tagline";
      tagline.textContent = copy.aboutTagline;
      var desc = document.createElement("div");
      desc.className = "about-brand-desc";
      desc.textContent = copy.aboutDescription;
      brand.appendChild(name);
      brand.appendChild(tagline);
      brand.appendChild(desc);
      return brand;
    }

    function aboutApplicationRow() {
      var copy = t();
      var made = makeRow(copy.aboutApplication);
      made.control.appendChild(readOnlyValue("AIPA · " + copy.aboutTagline));
      return made.row;
    }

    function aboutRepoRow() {
      var copy = t();
      var made = makeRow(copy.aboutRepository);
      var link = document.createElement("button");
      link.type = "button";
      link.className = "about-link";
      link.id = "about-repo-link";
      link.textContent = ABOUT_REPO_URL.replace(/^https?:\/\//, "");
      link.title = ABOUT_REPO_URL;
      link.addEventListener("click", function (event) {
        event.preventDefault();
        openAboutLink(ABOUT_REPO_URL);
      });
      made.control.appendChild(link);
      return made.row;
    }

    // ── Controls ────────────────────────────────────────────────────────────
    // Every row below writes through the whitelisted bridge. A null value is
    // shown as missing rather than guessed at; "On" uses the normal ink, "Off"
    // the muted one — state, not a new colour.
    function boolText(value) {
      var copy = t();
      if (value === true) return copy.on;
      if (value === false) return copy.off;
      return copy.missing;
    }
    function boolSwitchRow(label, id, value, onToggle, writable, onText, offText) {
      var made = makeRow(label);
      if (value !== true && value !== false) {
        made.control.appendChild(readOnlyValue(t().missing, { missing: true }));
        return made.row;
      }
      made.control.appendChild(switchControl(
        label, id, value, onToggle, !writable, onText, offText));
      return made.row;
    }
    function modeLabel(id) {
      var copy = t();
      if (id === "acceptEdits") return copy.modeAcceptEdits;
      if (id === "autoEdit") return copy.modeAutoEdit;
      if (id === "autoReview") return copy.modeAutoReview;
      if (id === "dontAsk") return copy.modeDontAsk;
      if (id === "plan") return copy.modePlan;
      if (id === "bypassPermissions") return copy.modeBypass;
      if (id === "default") return copy.modeDefault;
      return "";
    }
    function textSizeRow() {
      var copy = t();
      var made = makeRow(copy.textSize);
      var size = state.summary.fontSize;
      if (!size) {
        made.control.appendChild(readOnlyValue(copy.missing, { missing: true }));
        return made.row;
      }
      var writable = canPrefWrite();
      var stepper = document.createElement("div");
      stepper.className = "stepper";
      stepper.setAttribute("role", "group");
      stepper.setAttribute("aria-label", copy.textSize);

      function stepButton(glyph, id, delta, disabled, ariaLabel) {
        var button = document.createElement("button");
        button.className = "step";
        button.id = id;
        button.type = "button";
        button.textContent = glyph;
        button.setAttribute("aria-label", ariaLabel);
        button.disabled = disabled;
        button.addEventListener("click", function (event) {
          event.preventDefault();
          writeFontSize(size + delta);
        });
        return button;
      }

      var readout = document.createElement("span");
      readout.className = "step-value";
      readout.id = "fontSize-value";
      readout.textContent = size + " px";
      readout.setAttribute("aria-live", "polite");

      stepper.appendChild(stepButton("−", "fontSize-minus", -1,
        !writable || size <= 12, copy.textSizeDown));
      stepper.appendChild(readout);
      stepper.appendChild(stepButton("+", "fontSize-plus", 1,
        !writable || size >= 20, copy.textSizeUp));
      made.control.appendChild(stepper);
      return made.row;
    }
    function permissionRow() {
      var copy = t();
      var made = makeRow(copy.permissionMode);
      var options = [];
      for (var i = 0; i < PERMISSION_MODES.length; i++) {
        var id = PERMISSION_MODES[i];
        options.push({ id: id, label: modeLabel(id) || id });
      }
      made.control.appendChild(segmented(
        copy.permissionMode, "permission", options,
        state.summary.permissionMode, writePermissionMode,
        { canWrite: canPrefWrite() }));
      return made.row;
    }
    // Same mapping AIPA's Settings page uses: P:8 = S, P:10 = M, larger = L.
    // The pet's own default is P:9, which reads as M.
    function petSizeLabel(raw) {
      var text = String(raw || "");
      var value = text.indexOf("P:") === 0 ? Number(text.slice(2))
        : text === "S" ? 8 : text === "M" ? 10 : text === "L" ? 15 : 0;
      if (!isFinite(value) || value <= 0) return "";
      if (value <= 8) return "S";
      if (value <= 10) return "M";
      return "L";
    }
    // Settings-window zoom: the fork's General-tab text-scale slider now lives
    // in this panel for embedded AIPA. A stepper keeps the panel's material and
    // still commits the same per-display `setTextScaleForDisplay` command.
    function displayScaleRow() {
      var copy = t();
      var made = makeRow(copy.settingsScale);
      var percent = state.summary.displayScale;
      if (!percent) {
        made.control.appendChild(readOnlyValue(copy.missing, { missing: true }));
        return made.row;
      }
      var host = settingsHost();
      var writable = !!host && typeof host.command === "function";
      var stepper = document.createElement("div");
      stepper.className = "stepper";
      stepper.setAttribute("role", "group");
      stepper.setAttribute("aria-label", copy.settingsScale);
      function stepButton(glyph, id, delta, disabled, ariaLabel) {
        var button = document.createElement("button");
        button.className = "step";
        button.id = id;
        button.type = "button";
        button.textContent = glyph;
        button.setAttribute("aria-label", ariaLabel);
        button.disabled = disabled;
        button.addEventListener("click", function (event) {
          event.preventDefault();
          writeDisplayScale(percent + delta);
        });
        return button;
      }
      var readout = document.createElement("span");
      readout.className = "step-value";
      readout.id = "settingsScale-value";
      readout.textContent = percent + "%";
      readout.setAttribute("aria-live", "polite");
      stepper.appendChild(stepButton("−", "settingsScale-minus", -SETTINGS_SCALE_STEP,
        !writable || percent <= SETTINGS_SCALE_MIN, copy.settingsScaleDown));
      stepper.appendChild(readout);
      stepper.appendChild(stepButton("+", "settingsScale-plus", SETTINGS_SCALE_STEP,
        !writable || percent >= SETTINGS_SCALE_MAX, copy.settingsScaleUp));
      made.control.appendChild(stepper);
      made.control.appendChild(noteNode(copy.settingsScaleHint, ""));
      return made.row;
    }

    function petSizeSegmentedRow() {
      var copy = t();
      var made = makeRow(copy.petSize);
      var options = [
        { id: "S", label: "S" },
        { id: "M", label: "M" },
        { id: "L", label: "L" },
      ];
      made.control.appendChild(segmented(
        copy.petSize, "petSize", options, petSizeLabel(state.summary.petSize),
        writePetSize, { canWrite: canPetPrefWrite() }));
      return made.row;
    }

    // Continuous proportional size (P:<ratio>) with the same live preview the
    // fork Pet tab offered. Only the embedded Settings window has the preview
    // endpoints through window.settingsAPI; elsewhere the S/M/L presets stay.
    function petSizeSliderRow() {
      var copy = t();
      var made = makeRow(copy.petSize);
      var host = settingsHost();
      var context = state.sizeContext;
      var initialUi = context ? context.ui : sizeUiFromSummary();
      var initialOverMax = !!(context && !context.synced && context.overMax
        && initialUi === context.ui);
      var control = document.createElement("div");
      control.className = "slider-control";
      var slider = document.createElement("input");
      slider.type = "range";
      slider.className = "aipa-range";
      slider.id = "petSize-slider";
      slider.min = String(SIZE_UI_MIN);
      slider.max = String(SIZE_UI_MAX);
      slider.step = "1";
      slider.setAttribute("aria-label", copy.petSize);
      var readout = document.createElement("button");
      readout.type = "button";
      readout.className = "aipa-range-readout";
      readout.id = "petSize-readout";
      readout.title = copy.petSizeResetTitle;
      readout.setAttribute("aria-label", copy.petSizeResetTitle);
      control.appendChild(slider);
      control.appendChild(readout);
      made.control.appendChild(control);
      var warning = noteNode(copy.petSizeOverMaxHint, "");
      warning.hidden = true;
      made.control.appendChild(warning);

      var writable = !!host && typeof host.previewSize === "function"
        && typeof host.endSizePreview === "function";
      slider.disabled = !writable;
      readout.disabled = !writable;

      function paint(ui, overMax) {
        var next = clampSizeUi(ui);
        slider.value = String(next);
        readout.textContent = overMax ? "100%+" : next + "%";
        readout.classList.toggle("over-max", !!overMax);
        warning.hidden = !overMax;
      }
      paint(initialUi, initialOverMax);

      var dragging = false;
      // Previews run one at a time and the latest drag value coalesces, so a
      // slow preview can never land after the commit and resize the pet to a
      // stale size. `commit` waits for the queue to drain before ending.
      var previewQueued = null;
      var previewRunning = false;
      var previewChain = Promise.resolve();
      function drainPreview() {
        if (previewRunning) return previewChain;
        previewRunning = true;
        previewChain = (function loop() {
          if (previewQueued === null) {
            previewRunning = false;
            return Promise.resolve();
          }
          var ui = previewQueued;
          previewQueued = null;
          var begin = typeof host.beginSizePreview === "function"
            ? Promise.resolve().then(function () { return host.beginSizePreview(); }).catch(function () {})
            : Promise.resolve();
          return begin.then(function () {
            if (!host || typeof host.previewSize !== "function") return null;
            return host.previewSize(sizeKeyFromUi(ui));
          }).catch(function () {}).then(loop);
        })();
        return previewChain;
      }
      function sendPreview(ui) {
        if (!host || typeof host.previewSize !== "function") return;
        previewQueued = ui;
        drainPreview();
      }
      function stopPreviewQueue() {
        previewQueued = null;
        return previewChain ? previewChain.catch(function () {}) : Promise.resolve();
      }
      function refreshThenRepaint() {
        refreshSizeContext().then(function (ctx) {
          if (state.closing || !sh.contains(slider)) return;
          var nextUi = ctx ? ctx.ui : sizeUiFromSummary();
          var overMax = !!(ctx && !ctx.synced && ctx.overMax && nextUi === ctx.ui);
          paint(nextUi, overMax);
        });
      }
      function commit(ui) {
        if (!host || typeof host.endSizePreview !== "function") return;
        dragging = false;
        var key = sizeKeyFromUi(ui);
        stopPreviewQueue().then(function () {
          return host.endSizePreview(key);
        }).then(function (result) {
          if (state.closing) return;
          if (result && result.status && result.status !== "ok") {
            setNote((result && result.message) || copy.saveFailed, "error");
            refreshThenRepaint();
            return;
          }
          state.summary.petSize = key;
          setNote(copy.saved, "ok");
          refreshSizeContext().then(function () {
            if (state.closing) return;
            state.focusKey = "petSize-readout";
            render();
          });
        }).catch(function (err) {
          if (state.closing) return;
          setNote(errorText(err) || copy.saveFailed, "error");
          refreshThenRepaint();
        });
      }
      slider.addEventListener("input", function () {
        dragging = true;
        var ui = clampSizeUi(slider.value);
        paint(ui, false);
        sendPreview(ui);
      });
      slider.addEventListener("change", function () {
        commit(clampSizeUi(slider.value));
      });
      slider.addEventListener("blur", function () {
        if (!dragging) return;
        dragging = false;
        stopPreviewQueue().then(function () {
          if (host && typeof host.endSizePreview === "function") {
            return host.endSizePreview(null);
          }
          return null;
        }).catch(function () {});
        refreshThenRepaint();
      });
      readout.addEventListener("click", function (event) {
        event.preventDefault();
        paint(SIZE_UI_DEFAULT, false);
        commit(SIZE_UI_DEFAULT);
      });
      state.sizeSlider = {
        el: slider,
        paint: paint,
        isDragging: function () { return dragging; },
      };
      return made.row;
    }

    function petSizeRow() {
      var host = settingsHost();
      var canSlider = isEmbeddedSettings() && host
        && typeof host.getSizeContext === "function"
        && typeof host.previewSize === "function"
        && typeof host.endSizePreview === "function";
      return canSlider ? petSizeSliderRow() : petSizeSegmentedRow();
    }
    function petSoundRow() {
      var copy = t();
      // The switch means "sound on", the way a reader expects, so its
      // on-state is the inverse of the stored `soundMuted` flag.
      var muted = state.summary.petSoundMuted;
      var enabled = muted === true ? false : muted === false ? true : null;
      return boolSwitchRow(
        copy.petSound, "petSoundMuted", enabled,
        function (nextEnabled) {
          writePetBool("soundMuted", "petSoundMuted", "petSoundMuted")(nextEnabled !== true);
        },
        canPetPrefWrite(), copy.on, copy.soundMuted);
    }
    // ── Pet window (the old Pet tab) ────────────────────────────────────────
    // One switch row with an optional extra hint line. All of these write
    // through the pet's `settings:update` (see the preload), which persists
    // the pref and runs its live effect; a build that cannot report the value
    // paints "missing" rather than guessing. `opts` adds a locked switch
    // (`disabled`) and the restart-pending note + button the fork tab showed.
    function petWindowSwitchRow(label, id, value, onToggle, hint, extraHint, opts) {
      var made = makeRow(label);
      var options = opts || {};
      if (value !== true && value !== false) {
        made.control.appendChild(readOnlyValue(t().missing, { missing: true }));
        return made.row;
      }
      made.control.appendChild(switchControl(
        label, id, value, onToggle, !canPetPrefWrite() || !!options.disabled, t().on, t().off));
      if (hint) made.control.appendChild(noteNode(hint, ""));
      if (extraHint) made.control.appendChild(noteNode(extraHint, ""));
      if (options.pendingHint) {
        made.control.appendChild(noteNode(options.pendingHint, ""));
        if (typeof options.onRestart === "function") {
          var restart = document.createElement("button");
          restart.className = "action";
          restart.id = id + "-restart";
          restart.type = "button";
          restart.textContent = t().restartApp;
          restart.addEventListener("click", function (event) {
            event.preventDefault();
            options.onRestart();
          });
          made.control.appendChild(restart);
        }
      }
      return made.row;
    }

    function restartOptionsFor(startupValue, savedValue) {
      if (!isRestartPending(startupValue, savedValue)) return null;
      return { pendingHint: t().rowDisableHardwareAccelerationPending, onRestart: invokeRestartApp };
    }

    function petWindowRows(embedded) {
      var copy = t();
      var rows = [
        petWindowSwitchRow(copy.rowPetKeepSize, "petKeepSizeAcrossDisplays",
          state.summary.petKeepSizeAcrossDisplays,
          writePetSwitch("keepSizeAcrossDisplays", "petKeepSizeAcrossDisplays", "petKeepSizeAcrossDisplays"),
          copy.rowPetKeepSizeHint),
        petWindowSwitchRow(copy.rowPetGravity, "petGravity", state.summary.petGravity,
          writePetSwitch("gravity", "petGravity", "petGravity"), copy.rowPetGravityHint),
        petWindowSwitchRow(copy.rowPetEdgePinning, "petAllowEdgePinning",
          state.summary.petAllowEdgePinning,
          writePetSwitch("allowEdgePinning", "petAllowEdgePinning", "petAllowEdgePinning"),
          copy.rowPetEdgePinningHint),
        // The stored flag is the inverted "disable mini mode"; the switch reads
        // the way the clawd tab's did.
        petWindowSwitchRow(copy.rowPetMiniMode, "petMiniMode",
          state.summary.petDisableMiniMode === null ? null : !state.summary.petDisableMiniMode,
          function (nextEnabled) {
            writePetSwitch("disableMiniMode", "petDisableMiniMode", "petMiniMode")(nextEnabled !== true);
          },
          copy.rowPetMiniModeHint),
      ];
      // Auto-hide is a Windows/macOS feature. On other platforms it is shown
      // disabled with the same honest hint rather than hidden, so the row does
      // not appear and vanish across machines.
      var fsRow = petWindowSwitchRow(copy.rowPetFullscreenAutoHide,
        "petFullscreenAutoHide", state.summary.petFullscreenAutoHide,
        writePetSwitch("fullscreenAutoHide", "petFullscreenAutoHide", "petFullscreenAutoHide"),
        copy.rowPetFullscreenAutoHideHint);
      var fsSwitch = fsRow.querySelector(".switch");
      if (!isWinOrMac() && fsSwitch) fsSwitch.disabled = true;
      rows.push(fsRow);
      // macOS keeps the launch topmost level until restart; in the embedded
      // window the fork Pet part is gone, so carry its restart-pending note.
      var topOpts = null;
      if (embedded && isMacPlatform()) {
        topOpts = restartOptionsFor(
          state.startup && state.startup.petAlwaysOnTop,
          state.summary.petAlwaysOnTop);
      }
      rows.push(petWindowSwitchRow(copy.rowPetAlwaysOnTop, "petAlwaysOnTop",
        state.summary.petAlwaysOnTop,
        writePetSwitch("petAlwaysOnTop", "petAlwaysOnTop", "petAlwaysOnTop"),
        copy.rowPetAlwaysOnTopHint,
        isMacPlatform() && state.summary.petAlwaysOnTop !== null
          ? copy.rowPetAlwaysOnTopMacNote : "",
        topOpts));
      rows.push(petWindowSwitchRow(copy.rowPetEyeTracking, "petEyeTracking",
        state.summary.petEyeTracking,
        writePetSwitch("eyeTrackingEnabled", "petEyeTracking", "petEyeTracking"),
        copy.rowPetEyeTrackingHint));
      rows.push(petWindowSwitchRow(copy.rowPetTestReactions, "petTestReactions",
        state.summary.petTestReactions,
        writePetSwitch("testReactionsEnabled", "petTestReactions", "petTestReactions"),
        copy.rowPetTestReactionsHint));
      rows.push(petIdleBehaviorRow());
      rows.push(petRoamStyleRow());
      rows.push(petIdleFrequencyRow());
      return rows;
    }

    // Startup & system rows moved from the fork General tab (embedded only).
    function startupSystemRows() {
      var copy = t();
      var rows = [
        petWindowSwitchRow(copy.rowLowPowerIdle, "petLowPowerIdle",
          state.summary.petLowPowerIdleMode,
          writePetSwitch("lowPowerIdleMode", "petLowPowerIdleMode", "petLowPowerIdle"),
          copy.rowLowPowerIdleHint),
        petWindowSwitchRow(copy.rowKeepAwakeWhileWorking, "petKeepAwakeWhileWorking",
          state.summary.petKeepAwakeWhileWorking,
          writePetSwitch("keepAwakeWhileWorking", "petKeepAwakeWhileWorking", "petKeepAwakeWhileWorking"),
          copy.rowKeepAwakeWhileWorkingHint),
      ];
      // Windows-only, like the startup read it backs (AIPA reads it before
      // app.whenReady). The restart button appears once the saved value differs
      // from what this process launched with.
      if (isWinPlatform()) {
        rows.push(petWindowSwitchRow(copy.rowDisableHardwareAcceleration,
          "petDisableHardwareAcceleration", state.summary.petDisableHardwareAcceleration,
          writePetSwitch("disableHardwareAcceleration", "petDisableHardwareAcceleration",
            "petDisableHardwareAcceleration"),
          copy.rowDisableHardwareAccelerationHint,
          "", restartOptionsFor(
            state.startup && state.startup.hardwareAccelerationDisabled,
            state.summary.petDisableHardwareAcceleration)));
      }
      // macOS presence: one of the two must stay enabled (the settings
      // controller rejects a both-off write), so the other switch locks.
      if (isMacPlatform()) {
        var showTray = state.summary.petShowTray === true;
        var showDock = state.summary.petShowDock === true;
        rows.push(petWindowSwitchRow(copy.rowShowInMenuBar, "petShowTray",
          state.summary.petShowTray,
          writePetSwitch("showTray", "petShowTray", "petShowTray"),
          copy.rowShowInMenuBarHint, "", { disabled: showTray && !showDock }));
        rows.push(petWindowSwitchRow(copy.rowShowInDock, "petShowDock",
          state.summary.petShowDock,
          writePetSwitch("showDock", "petShowDock", "petShowDock"),
          copy.rowShowInDockHint, "", { disabled: showDock && !showTray }));
      }
      return rows;
    }

    function petIdleBehaviorRow() {
      var copy = t();
      var made = makeRow(copy.rowPetIdleBehavior);
      made.control.appendChild(segmented(
        copy.rowPetIdleBehavior, "petIdleBehavior", [
          { id: "none", label: copy.idleBehaviorNone },
          { id: "roam", label: copy.idleBehaviorRoam },
          { id: "activities", label: copy.idleBehaviorActivities },
        ],
        state.summary.petIdleBehavior, writePetIdleBehavior,
        { canWrite: canPetPrefWrite() }));
      made.control.appendChild(noteNode(copy.rowPetIdleBehaviorHint, ""));
      return made.row;
    }

    function petRoamStyleRow() {
      var copy = t();
      var made = makeRow(copy.rowRoamStyle);
      // Axis-constrained roam is a Free roam sub-option; it is meaningful only
      // while Free roam is the idle behaviour.
      if (state.summary.petIdleBehavior !== "roam") {
        made.row.hidden = true;
        made.row.setAttribute("aria-hidden", "true");
        return made.row;
      }
      var axis = state.summary.petRoamConstrainAxis === true ? "axis" : "natural";
      made.control.appendChild(segmented(
        copy.rowRoamStyle, "petRoamStyle", [
          { id: "natural", label: copy.roamNatural },
          { id: "axis", label: copy.roamAxis },
        ],
        state.summary.petRoamConstrainAxis === null ? "" : axis,
        function (value) {
          writePetSwitch("roamConstrainAxis", "petRoamConstrainAxis",
            "petRoamStyle-" + value)(value === "axis");
        },
        { canWrite: canPetPrefWrite() }));
      made.control.appendChild(noteNode(copy.rowRoamStyleHint, ""));
      return made.row;
    }

    function petIdleFrequencyRow() {
      var copy = t();
      var made = makeRow(copy.rowIdleFrequency);
      // The frequency is consulted only while idle activities are on.
      if (state.summary.petIdleBehavior !== "activities") {
        made.row.hidden = true;
        made.row.setAttribute("aria-hidden", "true");
        return made.row;
      }
      made.control.appendChild(segmented(
        copy.rowIdleFrequency, "petIdleFrequency", [
          { id: "low", label: copy.idleFreqLow },
          { id: "medium", label: copy.idleFreqMedium },
          { id: "high", label: copy.idleFreqHigh },
        ],
        state.summary.petIdleActivityFrequency, writePetIdleFrequency,
        { canWrite: canPetPrefWrite() }));
      made.control.appendChild(noteNode(copy.rowIdleFrequencyHint, ""));
      return made.row;
    }

    // DND has no persisted pet pref (the pet's schema carries no such key); the
    // live instance owns the state and its menu toggles it. Keep the row as a
    // status read so it never disagrees with what is running.
    function dndRow() {
      var copy = t();
      var made = makeRow(copy.doNotDisturb);
      var value = state.summary.petDoNotDisturb;
      made.control.appendChild(readOnlyValue(boolText(value), {
        missing: value !== true && value !== false,
      }));
      made.control.appendChild(noteNode(copy.dndRuntimeHint, ""));
      return made.row;
    }
    function shortcutRow() {
      var copy = t();
      var made = makeRow(copy.briefShortcut);
      var chord = hostApi && typeof hostApi.shortcut === "string"
        ? hostApi.shortcut.trim() : "";
      made.control.appendChild(readOnlyValue(chord || copy.missing, { missing: !chord }));
      return made.row;
    }
    /**
     * The Organisation section is a summary and one door, not a second tree
     * editor. The org surface owns the chart, its teams and its roles; this
     * row only says how many departments exist, which one is active, and asks
     * that surface to open (without closing Settings).
     */
    function organisationRow() {
      var copy = t();
      var made = makeRow(copy.organisation);
      var count = state.summary.orgDepartmentCount;
      var countText = count === 1
        ? fill(copy.orgDepartmentOne, { n: String(count) })
        : fill(copy.orgDepartments, { n: String(count) });
      made.control.appendChild(readOnlyValue(count > 0 ? countText : copy.missing, {
        missing: !(count > 0),
      }));
      var active = state.summary.orgActiveDepartment;
      made.control.appendChild(noteNode(
        active ? fill(copy.orgActive, { name: active }) : copy.orgNoActive, ""));
      var surface = window.petSurfaceAPI;
      if (surface && typeof surface.openSurface === "function") {
        var open = document.createElement("button");
        open.className = "action";
        open.id = "org-open";
        open.type = "button";
        open.textContent = copy.openOrganisation;
        open.setAttribute("aria-label", copy.openOrganisation);
        open.addEventListener("click", function (event) {
          event.preventDefault();
          // Opening a surface is not a hand-off: Settings stays open.
          surface.openSurface("org");
        });
        made.control.appendChild(open);
      }
      made.control.appendChild(noteNode(copy.orgHint, ""));
      return made.row;
    }

    function petSettingsRow() {
      var copy = t();
      var made = makeRow(copy.petSettings);
      var surface = window.petSurfaceAPI;
      if (surface && typeof surface.action === "function") {
        var open = document.createElement("button");
        open.className = "action";
        open.id = "pet-settings-open";
        open.type = "button";
        open.textContent = copy.open;
        open.setAttribute("aria-label", copy.petSettings);
        open.addEventListener("click", function (event) {
          event.preventDefault();
          // The surface manager closes this window first, then main routes the
          // action to the full pet Settings window.
          surface.action("pet-settings");
        });
        made.control.appendChild(open);
        made.control.appendChild(noteNode(copy.petSettingsHint, ""));
      } else {
        // Menu-hosted fallback (no surface action bridge): nothing to open.
        made.control.appendChild(readOnlyValue(copy.missing, { missing: true }));
      }
      return made.row;
    }

    // ── Plugins ──────────────────────────────────────────────────────────────
    function tagNode(text, tone) {
      var tag = document.createElement("span");
      tag.className = "tag";
      tag.setAttribute("data-tone", tone || "muted");
      tag.textContent = text;
      return tag;
    }

    function pluginTone(source) {
      if (source.indexOf("local:") === 0) return "ok";
      if (source.indexOf("npm:") === 0) return "accent";
      return "muted";
    }

    function pluginSourceLabel(source) {
      var copy = t();
      if (source.indexOf("local:") === 0) return copy.pluginSourceLocal + " · " + source.slice(6);
      if (source.indexOf("npm:") === 0) return copy.pluginSourceNpm + " · " + source.slice(4);
      return source || copy.pluginSourceExternal;
    }

    function pluginSourceTag(source) {
      var copy = t();
      if (source.indexOf("local:") === 0) return copy.pluginSourceLocal;
      if (source.indexOf("npm:") === 0) return copy.pluginSourceNpm;
      return copy.pluginSourceExternal;
    }

    function pluginRow(plugin) {
      var copy = t();
      var domId = safeDomId(plugin.name);
      var pendingToggle = !!state.pluginPending["toggle:" + plugin.name];
      var pendingDelete = !!state.pluginPending["delete:" + plugin.name];
      var row = document.createElement("div");
      row.className = "item-row";
      if (!plugin.enabled) row.classList.add("is-off");

      row.appendChild(switchControl(plugin.name,
        "plugin-toggle-" + domId, plugin.enabled,
        function (next) { togglePlugin(plugin.name, next); },
        !canPluginWrite() || pendingToggle || pendingDelete,
        copy.on, copy.off));

      var main = document.createElement("div");
      main.className = "item-main";
      var line = document.createElement("div");
      line.className = "item-line";
      var name = document.createElement("span");
      name.className = "item-name";
      name.textContent = plugin.name;
      line.appendChild(name);
      if (plugin.version) {
        var version = document.createElement("span");
        version.className = "item-version";
        version.textContent = plugin.version;
        line.appendChild(version);
      }
      line.appendChild(tagNode(pluginSourceTag(plugin.source), pluginTone(plugin.source)));
      main.appendChild(line);

      var meta = document.createElement("div");
      meta.className = "item-meta";
      meta.textContent = plugin.description || pluginSourceLabel(plugin.source);
      meta.title = pluginSourceLabel(plugin.source);
      main.appendChild(meta);
      if (plugin.mcpCount || plugin.hooksCount) {
        var counts = document.createElement("div");
        counts.className = "item-meta";
        var bits = [];
        if (plugin.mcpCount) bits.push("MCP " + plugin.mcpCount);
        if (plugin.hooksCount) bits.push("hooks " + plugin.hooksCount);
        counts.textContent = bits.join(" · ");
        main.appendChild(counts);
      }
      row.appendChild(main);

      var actions = document.createElement("div");
      actions.className = "item-actions";
      var remove = smallButton("plugin-remove-" + domId, copy.pluginUninstall, "is-danger", function () {
        openDialog({ kind: "delete-plugin", name: plugin.name, error: "" },
          "dialogConfirm");
      });
      remove.disabled = !canPluginWrite() || pendingDelete || pendingToggle;
      actions.appendChild(remove);
      row.appendChild(actions);
      return row;
    }

    function pluginListRow() {
      var copy = t();
      var made = makeRow(copy.pluginInstalled);
      if (!state.pluginsLoaded) {
        made.control.appendChild(readOnlyValue(
          state.pluginsError || copy.missing, { missing: true, title: state.pluginsError }));
        return made.row;
      }
      if (state.pluginsError && !state.plugins.length) {
        made.control.appendChild(noteNode(state.pluginsError, "error"));
      } else if (!state.plugins.length) {
        made.control.appendChild(noteNode(copy.pluginNone, ""));
      } else {
        var list = document.createElement("div");
        list.className = "item-list";
        for (var i = 0; i < state.plugins.length; i++) {
          list.appendChild(pluginRow(state.plugins[i]));
        }
        made.control.appendChild(list);
      }
      made.control.appendChild(noteNode(copy.pluginsHint, ""));
      return made.row;
    }

    // ── MCP ──────────────────────────────────────────────────────────────────
    function mcpSummary(server) {
      if (server.url) return server.url;
      var parts = [server.command].concat(server.args || []);
      var text = parts.join(" ").trim();
      return text.length > 80 ? text.slice(0, 77) + "…" : text;
    }

    function mcpStatusLabel(status) {
      var copy = t();
      if (status === "ready") return copy.mcpStatusReady;
      if (status === "failed") return copy.mcpStatusFailed;
      if (status === "cancelled") return copy.mcpStatusCancelled;
      return copy.mcpStatusStarting;
    }

    function mcpStatusTone(status) {
      if (status === "ready") return "ok";
      if (status === "failed") return "error";
      if (status === "starting") return "warn";
      return "muted";
    }

    function mcpServerRow(server) {
      var copy = t();
      var domId = safeDomId(server.name);
      var pendingToggle = !!state.mcpPending["toggle:" + server.name];
      var pendingRemove = !!state.mcpPending["remove:" + server.name];
      var runtime = state.mcpRuntime[server.name];
      var row = document.createElement("div");
      row.className = "item-row";
      if (server.disabled) row.classList.add("is-off");

      row.appendChild(switchControl(server.name,
        "mcp-toggle-" + domId, !server.disabled,
        function (next) { toggleMcp(server.name, next); },
        !canMcpWrite() || pendingToggle || pendingRemove,
        copy.on, copy.off));

      var main = document.createElement("div");
      main.className = "item-main";
      var line = document.createElement("div");
      line.className = "item-line";
      var name = document.createElement("span");
      name.className = "item-name";
      name.textContent = server.name;
      line.appendChild(name);
      line.appendChild(tagNode(server.type,
        server.type === "http" ? "warn" : server.type === "sse" ? "ok" : "accent"));
      // A disabled server is not started, so an older report would contradict
      // the switch. Silence is not success: no pill until the engine speaks.
      if (!server.disabled && runtime) {
        line.appendChild(tagNode(mcpStatusLabel(runtime.status), mcpStatusTone(runtime.status)));
      }
      main.appendChild(line);

      var meta = document.createElement("div");
      meta.className = "item-meta is-code";
      meta.textContent = mcpSummary(server) || copy.missing;
      meta.title = mcpSummary(server);
      main.appendChild(meta);

      if (server.envKeys.length) {
        var env = document.createElement("div");
        env.className = "item-meta";
        env.textContent = fill(copy.mcpEnvKeys, { keys: server.envKeys.join(", ") });
        main.appendChild(env);
      }
      if (server.headerKeys.length) {
        var headers = document.createElement("div");
        headers.className = "item-meta";
        headers.textContent = fill(copy.mcpHeaderKeys, { keys: server.headerKeys.join(", ") });
        main.appendChild(headers);
      }
      row.appendChild(main);

      var actions = document.createElement("div");
      actions.className = "item-actions";
      var remove = smallButton("mcp-remove-" + domId, copy.delete, "is-danger", function () {
        openDialog({ kind: "remove-mcp", name: server.name, error: "" }, "dialogConfirm");
      });
      remove.disabled = !canMcpWrite() || pendingRemove || pendingToggle;
      actions.appendChild(remove);
      row.appendChild(actions);
      return row;
    }

    function mcpListRow() {
      var copy = t();
      var made = makeRow(copy.mcpServerName);
      if (!state.mcpLoaded) {
        made.control.appendChild(readOnlyValue(
          state.mcpError || copy.missing, { missing: true, title: state.mcpError }));
        return made.row;
      }
      if (state.mcpError && !state.mcpServers.length) {
        made.control.appendChild(noteNode(state.mcpError, "error"));
      } else if (!state.mcpServers.length) {
        made.control.appendChild(noteNode(copy.mcpNone, ""));
      } else {
        var list = document.createElement("div");
        list.className = "item-list";
        for (var i = 0; i < state.mcpServers.length; i++) {
          list.appendChild(mcpServerRow(state.mcpServers[i]));
        }
        made.control.appendChild(list);
      }
      var add = smallButton("mcp-add-open", copy.mcpAdd, "", function () {
        state.mcpAddOpen = !state.mcpAddOpen;
        state.mcpAddError = "";
        state.focusKey = state.mcpAddOpen ? "mcp-new-name" : "mcp-add-open";
        render();
      });
      add.disabled = !canMcpWrite() || !state.mcpLoaded;
      made.control.appendChild(add);
      made.control.appendChild(noteNode(copy.mcpHint, ""));
      made.control.appendChild(noteNode(copy.mcpSecretsNote, ""));
      return made.row;
    }

    function mcpConfigRow() {
      var copy = t();
      var made = makeRow(copy.mcpConfigPath);
      made.control.appendChild(readOnlyValue(state.mcpPath || copy.missing, {
        missing: !state.mcpPath, path: true, title: state.mcpPath,
      }));
      if (state.mcpEngine) {
        made.control.appendChild(noteNode(state.mcpEngine, ""));
      }
      return made.row;
    }

    function mcpAddRow() {
      var copy = t();
      var made = makeRow(copy.mcpAddTitle);
      var writable = canMcpWrite() && !state.mcpPending.add;
      var grid = document.createElement("div");
      grid.className = "form-grid";

      function captionField(labelText, input) {
        var wrap = document.createElement("label");
        wrap.className = "form-field";
        var caption = document.createElement("span");
        caption.className = "form-caption";
        caption.textContent = labelText;
        wrap.appendChild(caption);
        wrap.appendChild(input);
        return wrap;
      }

      var nameInput = document.createElement("input");
      nameInput.className = "control";
      nameInput.id = "mcp-new-name";
      nameInput.type = "text";
      nameInput.spellcheck = false;
      nameInput.placeholder = copy.mcpNamePlaceholder;
      nameInput.value = state.mcpNewName;
      nameInput.disabled = !writable;
      nameInput.addEventListener("input", function () {
        state.mcpNewName = nameInput.value;
        state.mcpAddError = "";
      });
      nameInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          submitMcpAdd();
        }
      });
      grid.appendChild(captionField(copy.mcpNamePlaceholder, nameInput));

      grid.appendChild(segmented(
        copy.mcpAddTitle, "mcpType",
        [
          { id: "stdio", label: "stdio" },
          { id: "http", label: "http" },
          { id: "sse", label: "sse" },
        ],
        state.mcpNewType,
        function (type) {
          state.mcpNewType = PANEL_MCP_TYPES.indexOf(type) !== -1 ? type : "stdio";
          state.mcpAddError = "";
          state.focusKey = "mcpType-" + state.mcpNewType;
          render();
        },
        { canWrite: writable }));

      if (state.mcpNewType === "stdio") {
        var commandInput = document.createElement("input");
        commandInput.className = "control";
        commandInput.id = "mcp-new-command";
        commandInput.type = "text";
        commandInput.spellcheck = false;
        commandInput.placeholder = copy.mcpCommand;
        commandInput.value = state.mcpNewCommand;
        commandInput.disabled = !writable;
        commandInput.addEventListener("input", function () {
          state.mcpNewCommand = commandInput.value;
          state.mcpAddError = "";
        });
        commandInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            submitMcpAdd();
          }
        });
        grid.appendChild(captionField(copy.mcpCommand, commandInput));

        var argsInput = document.createElement("input");
        argsInput.className = "control";
        argsInput.id = "mcp-new-args";
        argsInput.type = "text";
        argsInput.spellcheck = false;
        argsInput.placeholder = copy.mcpArgsHint;
        argsInput.value = state.mcpNewArgs;
        argsInput.disabled = !writable;
        argsInput.addEventListener("input", function () {
          state.mcpNewArgs = argsInput.value;
          state.mcpAddError = "";
        });
        argsInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            submitMcpAdd();
          }
        });
        grid.appendChild(captionField(copy.mcpArgsHint, argsInput));
      } else {
        var urlInput = document.createElement("input");
        urlInput.className = "control";
        urlInput.id = "mcp-new-url";
        urlInput.type = "text";
        urlInput.spellcheck = false;
        urlInput.placeholder = "https://example.com/mcp";
        urlInput.value = state.mcpNewUrl;
        urlInput.disabled = !writable;
        urlInput.addEventListener("input", function () {
          state.mcpNewUrl = urlInput.value;
          state.mcpAddError = "";
        });
        urlInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            submitMcpAdd();
          }
        });
        grid.appendChild(captionField(copy.mcpUrlRequired, urlInput));
      }
      made.control.appendChild(grid);

      var line = document.createElement("div");
      line.className = "inline-line inline-line--actions";
      // The add form's commit + dismiss pair is SAO's compact disc pair, so
      // the row does not grow: 28px discs sit in the same line height.
      var add = document.createElement("button");
      add.className = "sao-circle sao-circle--ok is-compact";
      add.id = "mcp-add-submit";
      add.type = "button";
      add.textContent = "";
      add.setAttribute("aria-label", copy.mcpAdd);
      add.title = copy.mcpAdd;
      add.disabled = !writable;
      add.addEventListener("click", function (event) {
        event.preventDefault();
        submitMcpAdd();
      });
      var cancel = document.createElement("button");
      cancel.className = "sao-circle sao-circle--cancel is-compact";
      cancel.id = "mcp-add-cancel";
      cancel.type = "button";
      cancel.textContent = "";
      cancel.setAttribute("aria-label", copy.mcpCancel);
      cancel.title = copy.mcpCancel;
      cancel.disabled = !!state.mcpPending.add;
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        state.mcpAddOpen = false;
        state.mcpAddError = "";
        state.focusKey = "mcp-add-open";
        render();
      });
      line.appendChild(add);
      line.appendChild(cancel);
      made.control.appendChild(line);

      if (state.mcpAddError) {
        made.control.appendChild(noteNode(state.mcpAddError, "error"));
      }
      return made.row;
    }

    function mcpReloadRow() {
      var copy = t();
      var made = makeRow(copy.mcpReload);
      var line = document.createElement("div");
      line.className = "inline-line";
      var reload = document.createElement("button");
      reload.className = "action";
      reload.id = "mcp-reload";
      reload.type = "button";
      reload.textContent = state.mcpReloading ? copy.mcpReloading : copy.mcpReload;
      reload.disabled = !canMcpReload() || state.mcpReloading;
      reload.addEventListener("click", function (event) {
        event.preventDefault();
        reloadMcp();
      });
      line.appendChild(reload);
      line.appendChild(noteNode(state.mcpNote || copy.mcpReloadOk,
        state.mcpNote ? state.mcpNoteTone : ""));
      made.control.appendChild(line);
      return made.row;
    }

    function appendSection(title, rows, index) {
      var section = makeSection(title, index);
      for (var i = 0; i < rows.length; i++) section.fields.appendChild(rows[i]);
      sectionsEl.appendChild(section.el);
      return section.el;
    }

    // ── In-panel dialog ──────────────────────────────────────────────────────
    // Every confirmation and edit happens in this shadow-tree dialog; no
    // window.prompt/confirm exists on this surface. Escape closes only the
    // dialog, Enter submits from a field, focus moves in on open and back to
    // the control that opened it, and Tab stays inside.
    function dialogTitleFor(dlg) {
      var copy = t();
      if (dlg.kind === "edit-key") return copy.editKeyTitle;
      if (dlg.kind === "delete-key") return copy.deleteKeyTitle;
      if (dlg.kind === "remove-folder") return copy.removeFolderTitle;
      if (dlg.kind === "add-dir") return copy.addDirectory;
      if (dlg.kind === "delete-plugin") return copy.pluginUninstallTitle;
      if (dlg.kind === "remove-mcp") return copy.mcpRemoveTitle;
      return copy.eyebrow;
    }
    function dialogBodyFor(dlg) {
      var copy = t();
      if (dlg.kind === "delete-key") return fill(copy.deleteKeyBody, { label: dlg.label });
      if (dlg.kind === "remove-folder") return fill(copy.removeFolderBody, { path: dlg.dir });
      if (dlg.kind === "delete-plugin") return fill(copy.pluginUninstallBody, { name: dlg.name });
      if (dlg.kind === "remove-mcp") return fill(copy.mcpRemoveBody, { name: dlg.name });
      return "";
    }
    function dialogField(captionText, input, hint) {
      var wrap = document.createElement("label");
      wrap.className = "form-field";
      var caption = document.createElement("span");
      caption.className = "form-caption";
      caption.textContent = captionText;
      wrap.appendChild(caption);
      wrap.appendChild(input);
      if (hint) wrap.appendChild(noteNode(hint, ""));
      return wrap;
    }
    function dialogTextInput(id, value, placeholder, type, onInput) {
      var input = document.createElement("input");
      input.className = "control";
      input.id = id;
      input.type = type || "text";
      input.spellcheck = false;
      if (type === "password") input.autocomplete = "off";
      input.placeholder = placeholder || "";
      input.value = value || "";
      input.addEventListener("input", function () {
        onInput(input.value);
        if (state.dialog) {
          state.dialog.error = "";
          dialogErrorEl.hidden = true;
        }
      });
      return input;
    }

    function isSimpleConfirm(kind) {
      return kind === "delete-key" || kind === "remove-folder" ||
        kind === "delete-plugin" || kind === "remove-mcp";
    }

    function prefersReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch (err) {
        return false;
      }
    }

    function renderDialog() {
      var copy = t();
      var dlg = state.dialog;
      if (!dlg) {
        if (dialogClosing) {
          scrimEl.hidden = false;
          dialogEl.classList.add("is-closing");
          return;
        }
        if (dialogWasOpen && !scrimEl.hidden && !prefersReducedMotion()) {
          dialogWasOpen = false;
          dialogClosing = true;
          scrimEl.hidden = false;
          dialogEl.classList.add("is-closing");
          if (dialogCloseTimer) {
            clearTimeout(dialogCloseTimer);
          }
          dialogCloseTimer = setTimeout(function () {
            dialogCloseTimer = null;
            dialogClosing = false;
            render();
          }, 180);
          return;
        }
        dialogWasOpen = false;
        scrimEl.hidden = true;
        dialogEl.classList.remove("is-closing");
        return;
      }
      dialogWasOpen = true;
      dialogClosing = false;
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      dialogEl.classList.remove("is-closing");
      scrimEl.hidden = false;
      dialogTitleEl.textContent = dialogTitleFor(dlg);
      var body = dialogBodyFor(dlg);
      dialogBodyEl.textContent = body;
      dialogBodyEl.hidden = !body;
      dialogFieldsEl.textContent = "";

      if (dlg.kind === "edit-key") {
        dialogFieldsEl.appendChild(dialogField(copy.keyLabelField,
          dialogTextInput("dialog-label", dlg.label, copy.keyLabelField, "text",
            function (value) { dlg.label = value; })));
        dialogFieldsEl.appendChild(dialogField(copy.keyBaseUrlField,
          dialogTextInput("dialog-baseUrl", dlg.baseUrl, copy.keyBaseUrlField, "text",
            function (value) { dlg.baseUrl = value; })));
        dialogFieldsEl.appendChild(dialogField(copy.keyValueField,
          dialogTextInput("dialog-key", dlg.apiKey, copy.keyValueField, "password",
            function (value) { dlg.apiKey = value; }), copy.keyKeepHint));
      } else if (dlg.kind === "add-dir") {
        dialogFieldsEl.appendChild(dialogField(copy.extraDirectories,
          dialogTextInput("dialog-dir", dlg.value, copy.dirPlaceholder, "text",
            function (value) { dlg.value = value; })));
      }

      dialogErrorEl.textContent = dlg.error || "";
      dialogErrorEl.hidden = !dlg.error;
      var simple = isSimpleConfirm(dlg.kind);
      dialogEl.classList.toggle("is-confirm", simple);
      dialogEl.classList.toggle("is-form", !simple);
      var cancelLabel = copy.mcpCancel || "Cancel";
      var confirmLabel = dlg.kind === "delete-key"
        || dlg.kind === "delete-plugin" || dlg.kind === "remove-mcp" ? copy.confirmDelete
        : dlg.kind === "remove-folder" ? copy.confirmRemove
          : dlg.kind === "edit-key" ? copy.save : copy.add;
      // Every dialog kind uses the discs now; the confirmations centre them in
      // the band, the form dialogs centre the same pair through `.is-form`.
      dialogCancelEl.className = "sao-circle sao-circle--cancel";
      dialogCancelEl.textContent = "";
      dialogCancelEl.setAttribute("aria-label", cancelLabel);
      dialogCancelEl.title = cancelLabel;
      dialogConfirmEl.className = "sao-circle sao-circle--ok";
      dialogConfirmEl.textContent = "";
      dialogConfirmEl.setAttribute("aria-label", confirmLabel);
      dialogConfirmEl.title = confirmLabel;
      dialogConfirmEl.classList.toggle("is-danger",
        dlg.kind === "delete-key" || dlg.kind === "remove-folder" ||
        dlg.kind === "delete-plugin" || dlg.kind === "remove-mcp");
      var writable = dlg.kind === "delete-key" || dlg.kind === "edit-key"
        ? canPoolWrite()
        : dlg.kind === "remove-folder" ? canFolderWrite()
          : dlg.kind === "delete-plugin" ? canPluginWrite()
            : dlg.kind === "remove-mcp" ? canMcpWrite()
              : canPermissionsWrite();
      dialogConfirmEl.disabled = !writable;
    }

    function openDialog(next, focusId) {
      var active = sh.activeElement;
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      dialogClosing = false;
      state.dialogReturn = active && active.id &&
        (active.tagName === "INPUT" || active.tagName === "BUTTON") ? active.id : "";
      state.dialog = next;
      state.focusKey = focusId || "dialogConfirm";
      render();
    }

    function closeDialog() {
      if (!state.dialog) return;
      state.dialog = null;
      state.focusKey = state.dialogReturn || "panel";
      state.dialogReturn = "";
      if (dialogCloseTimer) {
        clearTimeout(dialogCloseTimer);
        dialogCloseTimer = null;
      }
      if (prefersReducedMotion()) {
        dialogClosing = false;
        dialogWasOpen = false;
        render();
        return;
      }
      dialogClosing = true;
      dialogWasOpen = false;
      render();
      dialogCloseTimer = setTimeout(function () {
        dialogCloseTimer = null;
        dialogClosing = false;
        render();
      }, 180);
    }

    function dialogFocusables() {
      var nodes = dialogEl.querySelectorAll("input, button");
      var out = [];
      for (var i = 0; i < nodes.length; i++) {
        if (!nodes[i].disabled) out.push(nodes[i]);
      }
      return out;
    }

    function trapDialogFocus(event) {
      var nodes = dialogFocusables();
      if (!nodes.length) return;
      var first = nodes[0];
      var last = nodes[nodes.length - 1];
      var active = sh.activeElement;
      if (event.shiftKey && (active === first || active === dialogEl)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function confirmDialog() {
      var dlg = state.dialog;
      if (!dlg) return;
      if (dlg.kind === "delete-key") confirmDeleteKey(dlg);
      else if (dlg.kind === "edit-key") confirmEditKey(dlg);
      else if (dlg.kind === "add-dir") confirmAddDir(dlg);
      else if (dlg.kind === "remove-folder") confirmRemoveFolder(dlg);
      else if (dlg.kind === "delete-plugin") confirmDeletePlugin(dlg);
      else if (dlg.kind === "remove-mcp") confirmRemoveMcp(dlg);
    }

    // ── Key pool actions ─────────────────────────────────────────────────────
    function applyPool(result) {
      state.pool = normalizePool(result.pool);
      state.poolActiveId = textValue(result.activeId);
      state.poolLoaded = true;
      state.poolError = "";
    }

    // Codes below mean the preload refused before any IPC, so the confirmed
    // list still stands. Anything else went to the store: re-read it.
    function poolFailureTouchedStore(result) {
      var code = result && typeof result.code === "string" ? result.code : "";
      return code !== "invalid" && code !== "limit" && code !== "empty" && code !== "missing";
    }

    function poolAct(opKey, run, focusId) {
      enqueueOp("pool", opKey, run, function (result) {
        if (result && result.ok === true) {
          applyPool(result);
          setNote(t().saved, "ok");
        } else {
          setNote(poolErrorText(result), "error");
          if (poolFailureTouchedStore(result)) loadPool();
        }
        state.focusKey = focusId || state.focusKey;
        render();
      });
    }

    function addPoolKey() {
      var copy = t();
      if (!canPoolWrite()) return;
      var key = state.newPoolKey.trim();
      var baseUrl = state.newPoolBaseUrl.trim();
      if (!key) {
        state.addPoolError = copy.keyEmpty;
        state.focusKey = "pool-new-key";
        render();
        return;
      }
      if (!PANEL_KEY_RE.test(key)) {
        state.addPoolError = copy.keyInvalid;
        state.focusKey = "pool-new-key";
        render();
        return;
      }
      if (baseUrl && !PANEL_BASE_URL_RE.test(baseUrl)) {
        state.addPoolError = copy.keyBaseUrlInvalid;
        state.focusKey = "pool-new-baseurl";
        render();
        return;
      }
      state.addPoolError = "";
      enqueueOp("pool", "pool:add", function () {
        return call("addApiKey", [{
          label: state.newPoolLabel.trim(),
          apiKey: key,
          baseUrl: baseUrl,
        }]);
      }, function (result) {
        if (result && result.ok === true) {
          applyPool(result);
          state.newPoolLabel = "";
          state.newPoolKey = "";
          state.newPoolBaseUrl = "";
          state.addPoolError = "";
          setNote(copy.keyAdded, "ok");
          state.focusKey = "pool-add";
        } else {
          state.addPoolError = poolErrorText(result);
          setNote(state.addPoolError, "error");
          state.focusKey = "pool-new-key";
          if (poolFailureTouchedStore(result)) loadPool();
        }
        render();
      });
    }

    function confirmDeleteKey(dlg) {
      var copy = t();
      enqueueOp("pool", "pool:delete:" + dlg.id, function () {
        return call("deleteApiKey", [{ id: dlg.id }]);
      }, function (result) {
        if (result && result.ok === true) {
          applyPool(result);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "pool-add";
            state.dialogReturn = "";
          }
          setNote(copy.keyDeleted, "ok");
        } else {
          dlg.error = poolErrorText(result);
          if (poolFailureTouchedStore(result)) loadPool();
        }
        render();
      });
    }

    function confirmEditKey(dlg) {
      var copy = t();
      var baseUrl = String(dlg.baseUrl || "").trim();
      if (baseUrl && !PANEL_BASE_URL_RE.test(baseUrl)) {
        dlg.error = copy.keyBaseUrlInvalid;
        render();
        return;
      }
      var apiKey = String(dlg.apiKey || "").trim();
      if (apiKey && !PANEL_KEY_RE.test(apiKey)) {
        dlg.error = copy.keyInvalid;
        render();
        return;
      }
      var record = { id: dlg.id, label: String(dlg.label || "").trim(), baseUrl: baseUrl };
      // The key is only sent when the user typed one; an empty box keeps the
      // stored key (the preload enforces the same rule).
      if (apiKey) record.apiKey = apiKey;
      enqueueOp("pool", "pool:edit:" + dlg.id, function () {
        return call("updateApiKey", [record]);
      }, function (result) {
        if (result && result.ok === true) {
          applyPool(result);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "pool-edit-" + safeDomId(dlg.id);
            state.dialogReturn = "";
          }
          setNote(copy.keyUpdated, "ok");
        } else {
          dlg.apiKey = "";
          dlg.error = poolErrorText(result);
          if (poolFailureTouchedStore(result)) loadPool();
        }
        render();
      });
    }

    // ── Permission actions ───────────────────────────────────────────────────
    function applyPermissions(result) {
      state.permissions = normalizePermissions(result.permissions);
      state.permissionsLoaded = true;
      state.permissionsError = "";
    }

    function savePermissions(next, focusId, onDone) {
      if (focusId) state.focusKey = focusId;
      // Optimistic paint: the new view is what the user just chose. A failure
      // re-reads the document in the preload's answer and repaints that.
      state.permissions = next;
      render();
      enqueueOp("perm", "perm", function () {
        return call("savePermissions", [next]);
      }, function (result) {
        if (result && result.ok === true) {
          applyPermissions(result);
          setNote(t().saved, "ok");
        } else {
          var message = permissionsErrorText(result);
          setNote(message, "error");
          if (onDone) onDone(result, message);
          loadPermissions();
        }
        if (result && result.ok === true && onDone) onDone(result, "");
        render();
      });
    }

    function confirmAddDir(dlg) {
      var copy = t();
      var dir = String(dlg.value || "").trim();
      if (!dir || dir.length > 400 || dir.indexOf("\0") !== -1) {
        dlg.error = copy.dirInvalid;
        render();
        return;
      }
      var dirs = state.permissions.additionalDirectories || [];
      if (dirs.indexOf(dir) !== -1) {
        dlg.error = copy.dirInvalid;
        render();
        return;
      }
      var next = Object.assign({}, state.permissions);
      next.additionalDirectories = dirs.concat([dir]);
      savePermissions(next, "dir-add", function (result) {
        if (result && result.ok === true) {
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "dir-add";
            state.dialogReturn = "";
          }
        } else {
          dlg.error = permissionsErrorText(result);
        }
      });
    }

    // ── Folder actions ───────────────────────────────────────────────────────
    function applyFolderAnswer(result) {
      var folders = normalizeFolderList(result.folders);
      state.folders = folders;
      state.foldersError = "";
      state.foldersLoaded = true;
    }

    function restrictFolder() {
      if (!canFolderWrite()) return;
      state.focusKey = "folder-add";
      enqueueOp("folder", "folder:restrict", function () {
        return call("addRestrictedFolder", []);
      }, function (result) {
        if (result && result.ok === true) {
          applyFolderAnswer(result);
          // The list main returned is the only evidence of a grant. A picked
          // path that is not in it was not added.
          if (result.cancelled) {
            setNote("", "");
          } else if (result.added) {
            setNote(t().folderAdded, "ok");
          } else {
            setNote(t().folderNotAdded, "error");
          }
        } else {
          setNote(result && result.error ? String(result.error).slice(0, 200) : t().foldersLoadFailed, "error");
          loadFolders();
        }
        render();
      });
    }

    function confirmRemoveFolder(dlg) {
      var copy = t();
      enqueueOp("folder", "folder:unrestrict:" + dlg.dir, function () {
        return call("removeRestrictedFolder", [dlg.dir]);
      }, function (result) {
        if (result && result.ok === true) {
          applyFolderAnswer(result);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "folder-add";
            state.dialogReturn = "";
          }
          setNote(result.removed ? copy.folderRemoved : copy.folderNotRemoved,
            result.removed ? "ok" : "error");
        } else {
          dlg.error = result && result.error ? String(result.error).slice(0, 200) : copy.saveFailed;
          loadFolders();
        }
        render();
      });
    }

    // ── Plugin actions ───────────────────────────────────────────────────────
    function pluginErrorText(result) {
      if (result && typeof result.error === "string" && result.error) {
        return result.error.slice(0, 200);
      }
      return t().saveFailed;
    }

    function applyPlugins(raw) {
      state.plugins = normalizePlugins(raw);
      state.pluginsLoaded = true;
      state.pluginsError = "";
    }

    function loadPlugins() {
      if (!canPluginRead()) return;
      call("pluginList", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applyPlugins(result.plugins);
        } else {
          state.plugins = [];
          state.pluginsLoaded = true;
          state.pluginsError = result && typeof result.error === "string" && result.error
            ? result.error.slice(0, 200) : t().pluginLoadFailed;
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.plugins = [];
        state.pluginsLoaded = true;
        state.pluginsError = errorText(err) || t().pluginLoadFailed;
        render();
      });
    }

    function togglePlugin(name, enabled) {
      var copy = t();
      if (!canPluginWrite() || state.pluginPending["toggle:" + name]) return;
      state.pluginPending["toggle:" + name] = true;
      state.focusKey = "plugin-toggle-" + safeDomId(name);
      enqueueOp("plugins", "plugins:toggle:" + name, function () {
        return call("pluginSetEnabled", [name, enabled]);
      }, function (result) {
        delete state.pluginPending["toggle:" + name];
        if (result && result.ok === true) {
          applyPlugins(result.plugins);
          // Success is the list's answer, not the request.
          setNote(result.confirmed ? t().saved : copy.pluginToggleFailed,
            result.confirmed ? "ok" : "error");
        } else {
          setNote(pluginErrorText(result), "error");
          if (result && Array.isArray(result.plugins)) applyPlugins(result.plugins);
          else loadPlugins();
        }
        render();
      });
      render();
    }

    function confirmDeletePlugin(dlg) {
      var copy = t();
      if (!canPluginWrite()) return;
      state.pluginPending["delete:" + dlg.name] = true;
      enqueueOp("plugins", "plugins:delete:" + dlg.name, function () {
        return call("pluginUninstall", [dlg.name]);
      }, function (result) {
        delete state.pluginPending["delete:" + dlg.name];
        if (result && result.ok === true && result.confirmed === true) {
          applyPlugins(result.plugins);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.dialogReturn = "";
          }
          setNote(copy.pluginUninstalled, "ok");
        } else if (result && result.ok === true) {
          applyPlugins(result.plugins);
          dlg.error = copy.pluginUninstallFailed;
          setNote(dlg.error, "error");
        } else {
          dlg.error = pluginErrorText(result);
          setNote(dlg.error, "error");
          if (result && Array.isArray(result.plugins)) applyPlugins(result.plugins);
          else loadPlugins();
        }
        render();
      });
      render();
    }

    // ── MCP actions ──────────────────────────────────────────────────────────
    function applyMcp(result) {
      state.mcpServers = normalizeMcpServers(result.servers);
      state.mcpLoaded = true;
      state.mcpError = "";
      if (typeof result.engine === "string") state.mcpEngine = result.engine;
      if (typeof result.path === "string") state.mcpPath = result.path;
    }

    function loadMcp() {
      if (!canMcpRead()) return;
      call("mcpList", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applyMcp(result);
        } else {
          state.mcpServers = [];
          state.mcpLoaded = true;
          state.mcpError = result && typeof result.error === "string" && result.error
            ? result.error.slice(0, 200) : t().mcpLoadFailed;
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.mcpServers = [];
        state.mcpLoaded = true;
        state.mcpError = errorText(err) || t().mcpLoadFailed;
        render();
      });
    }

    function loadMcpRuntime() {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject.mcpRuntimeStatus !== "function") return;
      call("mcpRuntimeStatus", []).then(function (result) {
        if (state.closing) return;
        state.mcpRuntime = result && result.ok === true
          ? normalizeMcpRuntime(result) : Object.create(null);
        render();
      }).catch(function () {
        // Status is supplementary: the server list still stands.
      });
    }

    function toggleMcp(name, enabled) {
      var copy = t();
      if (!canMcpWrite() || state.mcpPending["toggle:" + name]) return;
      state.mcpPending["toggle:" + name] = true;
      state.focusKey = "mcp-toggle-" + safeDomId(name);
      enqueueOp("mcp", "mcp:toggle:" + name, function () {
        return call("mcpSetEnabled", [name, enabled]);
      }, function (result) {
        delete state.mcpPending["toggle:" + name];
        if (result && result.ok === true) {
          if (Array.isArray(result.servers)) applyMcp(result);
          else loadMcp();
          if (result.confirmed) {
            setNote(t().saved, "ok");
          } else {
            setNote(result.error ? String(result.error).slice(0, 200) : copy.mcpToggleFailed,
              "error");
          }
        } else {
          setNote(result && result.error ? String(result.error).slice(0, 200) : copy.saveFailed, "error");
          if (result && Array.isArray(result.servers)) applyMcp(result);
          else loadMcp();
        }
        render();
      });
      render();
    }

    function submitMcpAdd() {
      var copy = t();
      if (!canMcpWrite() || state.mcpPending.add) return;
      var name = state.mcpNewName.trim();
      if (!PANEL_MCP_NAME_RE.test(name)) {
        state.mcpAddError = copy.mcpNameInvalid;
        state.focusKey = "mcp-new-name";
        render();
        return;
      }
      for (var i = 0; i < state.mcpServers.length; i++) {
        if (state.mcpServers[i].name === name) {
          state.mcpAddError = copy.mcpNameExists;
          state.focusKey = "mcp-new-name";
          render();
          return;
        }
      }
      var type = state.mcpNewType;
      if (PANEL_MCP_TYPES.indexOf(type) === -1) type = "stdio";
      var config;
      if (type === "stdio") {
        var command = state.mcpNewCommand.trim();
        if (!command) {
          state.mcpAddError = copy.mcpCommandRequired;
          state.focusKey = "mcp-new-command";
          render();
          return;
        }
        config = { type: "stdio", command: command };
        var args = [];
        var rawArgs = state.mcpNewArgs.split(",");
        for (var j = 0; j < rawArgs.length; j++) {
          var arg = rawArgs[j].trim();
          if (arg) args.push(arg);
        }
        if (args.length) config.args = args;
      } else {
        var url = state.mcpNewUrl.trim();
        if (!/^https?:\/\/[^\s]+$/i.test(url)) {
          state.mcpAddError = copy.mcpUrlRequired;
          state.focusKey = "mcp-new-url";
          render();
          return;
        }
        config = { type: type, url: url };
      }
      state.mcpPending.add = true;
      state.mcpAddError = "";
      enqueueOp("mcp", "mcp:add", function () {
        return call("mcpAdd", [name, type, config]);
      }, function (result) {
        delete state.mcpPending.add;
        if (result && result.ok === true && result.success === true && result.confirmed === true) {
          applyMcp(result);
          state.mcpAddOpen = false;
          state.mcpNewName = "";
          state.mcpNewCommand = "";
          state.mcpNewArgs = "";
          state.mcpNewUrl = "";
          state.mcpAddError = "";
          setNote(copy.mcpAddOk, "ok");
          state.focusKey = "mcp-add-open";
        } else {
          if (result && result.ok === true && Array.isArray(result.servers)) applyMcp(result);
          else if (!result || result.ok !== true) loadMcp();
          state.mcpAddError = result && result.error
            ? String(result.error).slice(0, 200)
            : copy.mcpAddFailed;
          setNote(state.mcpAddError, "error");
          state.focusKey = "mcp-add-submit";
        }
        render();
      });
      render();
    }

    function confirmRemoveMcp(dlg) {
      var copy = t();
      if (!canMcpWrite()) return;
      state.mcpPending["remove:" + dlg.name] = true;
      enqueueOp("mcp", "mcp:remove:" + dlg.name, function () {
        return call("mcpRemove", [dlg.name]);
      }, function (result) {
        delete state.mcpPending["remove:" + dlg.name];
        if (result && result.ok === true && result.confirmed === true) {
          applyMcp(result);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.dialogReturn = "";
          }
          setNote(copy.mcpRemoved, "ok");
        } else if (result && result.ok === true) {
          applyMcp(result);
          dlg.error = copy.mcpRemoveFailed;
          setNote(dlg.error, "error");
        } else {
          dlg.error = result && result.error ? String(result.error).slice(0, 200) : copy.saveFailed;
          setNote(dlg.error, "error");
          if (result && Array.isArray(result.servers)) applyMcp(result);
          else loadMcp();
        }
        render();
      });
      render();
    }

    function reloadMcp() {
      var copy = t();
      if (!canMcpReload() || state.mcpReloading) return;
      state.mcpReloading = true;
      state.mcpNote = "";
      state.focusKey = "mcp-reload";
      enqueueOp("mcp", "mcp:reload", function () {
        return call("mcpReload", []);
      }, function (result) {
        state.mcpReloading = false;
        if (result && result.ok === true) {
          state.mcpNote = copy.mcpReloadOk;
          state.mcpNoteTone = "ok";
          setNote(copy.mcpReloadOk, "ok");
          loadMcp();
          loadMcpRuntime();
        } else if (result && result.code === "no_engine") {
          state.mcpNote = copy.mcpReloadNoEngine;
          state.mcpNoteTone = "error";
          setNote(copy.mcpReloadNoEngine, "error");
        } else {
          state.mcpNote = result && result.error
            ? String(result.error).slice(0, 200) : copy.mcpReloadFailed;
          state.mcpNoteTone = "error";
          setNote(state.mcpNote, "error");
        }
        render();
      });
      render();
    }

    // ── Tabs ─────────────────────────────────────────────────────────────────
    // One page at a time. The rail is a real tablist: roving tabindex, Left /
    // Right / Home / End move between pages and keep focus on the tab, and a
    // click switches the page without scrolling. Only the active page's
    // sections are built, so a repaint of the pool or MCP list cannot touch
    // rows on another page.
    function tabForName(name) {
      if (!name) return "";
      if (TABS.indexOf(name) >= 0) return name;
      if (SECTION_TAB[name]) return SECTION_TAB[name];
      if (NAV_KEY_TAB[name]) return NAV_KEY_TAB[name];
      return "";
    }

    /**
     * Land a caller on the page that owns `key`. `key` is a tab id, a section
     * key or one of the old nav keys. Returns true when the page changed.
     * Directives and a pending `focusKey` both resolve through this, so an
     * action that finishes after the user moved to another page brings its row
     * into view before focus is restored.
     */
    function focusTabFor(key) {
      var next = tabForName(key);
      if (!next || next === state.settingsTab) return false;
      state.settingsTab = next;
      return true;
    }

    // Which page a focus target lives on. Only the ids the panel writes are
    // listed; anything unknown leaves the current page alone. Exact ids are
    // matched before prefixes so `dir-add` is not caught by `dir-choose`; the
    // two now live on the same page, but the ordering still matters for the
    // prefix table.
    var FOCUS_EXACT_TAB = {
      "dir-choose": "general",
      "dir-add": "general",
      "notifySound": "pet",
      "desktopNotifications": "pet",
      "petSoundMuted": "pet",
      "launchAtLogin": "pet",
      "pet-settings-open": "pet",
      "org-open": "pet",
      // The old Pet tab's controls live in the "pet" page (the same one the
      // Appearance page's pet section uses).
      "petKeepSizeAcrossDisplays": "pet",
      "petGravity": "pet",
      "petAllowEdgePinning": "pet",
      "petMiniMode": "pet",
      "petFullscreenAutoHide": "pet",
      "petAlwaysOnTop": "pet",
      "petEyeTracking": "pet",
      "petTestReactions": "pet",
      // Embedded Settings window: startup/system rows and the size slider.
      "petLowPowerIdle": "pet",
      "petKeepAwakeWhileWorking": "pet",
      "petDisableHardwareAcceleration": "pet",
      "petShowTray": "pet",
      "petShowDock": "pet",
      "petSize-slider": "pet",
      "petSize-readout": "pet",
    };
    var FOCUS_PREFIX_TAB = [
      ["pool-", "general"],
      ["key-", "general"],
      ["fontSize-", "pet"],
      ["permission-", "general"],
      ["dir-remove-", "general"],
      ["folder-", "general"],
      ["petSize-", "pet"],
      ["petIdleBehavior-", "pet"],
      ["petIdleFrequency-", "pet"],
      ["petRoamStyle-", "pet"],
      ["settingsScale-", "pet"],
      ["theme-", "pet"],
      ["lang-", "pet"],
      ["plugin-", "extensions"],
      ["nav-", "extensions"],
      ["mcp-", "extensions"],
    ];
    function tabForFocusKey(id) {
      if (!id) return "";
      if (FOCUS_EXACT_TAB[id]) return FOCUS_EXACT_TAB[id];
      for (var i = 0; i < FOCUS_PREFIX_TAB.length; i++) {
        if (id.indexOf(FOCUS_PREFIX_TAB[i][0]) === 0) return FOCUS_PREFIX_TAB[i][1];
      }
      return "";
    }

    function renderTabs() {
      var copy = t();
      tabsEl.setAttribute("aria-label", copy.tabsLabel);
      tabsEl.textContent = "";
      for (var i = 0; i < TABS.length; i++) {
        (function (id) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.id = "tab-" + id;
          btn.className = "seg";
          btn.setAttribute("role", "tab");
          btn.setAttribute("aria-controls", "sections");
          btn.setAttribute("aria-selected", id === state.settingsTab ? "true" : "false");
          btn.tabIndex = id === state.settingsTab ? 0 : -1;
          btn.textContent = copy[TAB_LABEL_KEY[id]] || id;
          btn.addEventListener("click", function (event) {
            event.preventDefault();
            activateTab(id);
          });
          tabsEl.appendChild(btn);
        })(TABS[i]);
      }
    }

    // Switch pages. The tab keeps focus: the repaint restores it by id, and
    // focus never moves into a row.
    function activateTab(id) {
      if (TABS.indexOf(id) < 0) return;
      if (id === state.settingsTab) {
        state.focusKey = "tab-" + id;
        restoreFocus();
        return;
      }
      state.settingsTab = id;
      state.focusKey = "tab-" + id;
      render();
    }

    // The sections that belong to one page, in reading order. Called only for
    // the active page, so no other page's row builders run.
    function sectionDefs(tab) {
      var copy = t();
      if (tab === "general") {
        return [
          // The working folder is no longer a setting: AIPA defaults to the
          // user's home folder (and per-task folders where recorded), with the
          // restricted areas below as the only folder control that matters.
          {
            // Permission mode, extra directories and allowed folders all
            // describe what the assistant may use and where it may work.
            // Standing rules are no longer edited here: the backend writes
            // one when the user picks "Always allow" on a permission prompt.
            key: "permissions", title: copy.permissionsFolders, rows: [
              permissionRow(),
              dirListRow(),
              restrictedFoldersRow(),
            ],
          },
        ];
      }
      if (tab === "pet") {
        // Embedded AIPA renders only this panel on Appearance & behavior (the
        // fork General/Pet parts are filtered out in settings-renderer.js), so
        // the panel carries their unique rows and drops the ones another tab
        // already owns: sound effects live in Notifications, and the full
        // pet-settings door opens the very window we are in.
        var embedded = isEmbeddedSettings();
        var appearanceRows = [themeRow(), languageRow()];
        if (embedded) appearanceRows.push(displayScaleRow());
        var petRows = [petSizeRow()];
        if (!embedded) petRows.push(petSoundRow());
        petRows.push(
          dndRow(),
          boolSwitchRow(copy.launchAtLogin, "launchAtLogin", state.summary.launchAtLogin,
            writePetBool("openAtLogin", "launchAtLogin", "launchAtLogin"), canPetPrefWrite()),
        );
        if (!embedded) petRows.push(petSettingsRow());
        var defs = [
          { key: "appearance", title: copy.appearanceLanguage, rows: appearanceRows },
          {
            // Appearance and behaviour are one decision: how the assistant
            // looks (text size, pet, theme) and how it interrupts (sound,
            // notifications). They share the page so the user does not have to
            // remember which of the two holds a switch.
            key: "behavior", title: copy.behavior, rows: [
              textSizeRow(),
              boolSwitchRow(copy.completionSound, "notifySound", state.summary.notifySound,
                writeAppBool("notifySound", "notifySound", "notifySound"), canPrefWrite()),
              boolSwitchRow(copy.desktopNotifications, "desktopNotifications",
                state.summary.desktopNotifications,
                writeAppBool("desktopNotifications", "desktopNotifications", "desktopNotifications"),
                canPrefWrite()),
            ],
          },
          { key: "pet", title: copy.pet, rows: petRows },
          {
            // The old Pet tab's window/movement/reaction switches. They were
            // the reason to open the clawd window at all; everything still
            // there is unrelated to the pet body.
            key: "petWindow", title: copy.sectionPetWindow, rows: petWindowRows(embedded),
          },
        ];
        if (embedded) {
          defs.push({
            key: "startup", title: copy.sectionStartupSystem, rows: startupSystemRows(),
          });
        }
        defs.push({ key: "org", title: copy.organisation, rows: [organisationRow()] });
        return defs;
      }
      return [
        {
          key: "about", title: copy.aboutSectionTitle, rows: [
            aboutApplicationRow(),
            aboutRepoRow(),
            versionRow(),
          ],
        },
      ];
    }

    function render() {
      // A background repaint (pool or permissions arriving) must not drop the
      // control the user is in. Capture its id before the subtree is replaced.
      var active = sh.activeElement;
      var activeId = active && active.id &&
        (active.tagName === "INPUT" || active.tagName === "SELECT" ||
          active.tagName === "BUTTON" || active.tagName === "TEXTAREA")
        ? active.id : "";
      // An action that finished after the user switched pages asks for focus
      // on a row that lives elsewhere; show that row's page so focus lands.
      if (state.focusKey) {
        var wantedTab = tabForFocusKey(state.focusKey);
        if (wantedTab) focusTabFor(wantedTab);
      }
      sectionsEl.textContent = "";
      state.pathEl = null;
      state.sizeSlider = null;

      renderTabs();
      sectionsEl.setAttribute("aria-labelledby", "tab-" + state.settingsTab);
      if (state.settingsTab === "about") sectionsEl.appendChild(aboutBrandNode());
      var defs = sectionDefs(state.settingsTab);
      for (var i = 0; i < defs.length; i++) {
        appendSection(defs[i].title, defs[i].rows, i);
      }

      renderDialog();
      paintChrome(defs.length);
      if (!state.focusKey && activeId) state.focusKey = activeId;
      restoreFocus();
      scheduleFit();
      reportHeight();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
        requestAnimationFrame(focusPanel);
      }
    }

    function restoreFocus() {
      if (!state.focusKey) return;
      var id = state.focusKey;
      state.focusKey = "";
      var el = sh.getElementById(id);
      if (!el) return;
      try { el.focus({ preventScroll: true }); } catch (err) {
        try { el.focus(); } catch (err2) { /* gone */ }
      }
    }

    // ── Path fitting ────────────────────────────────────────────────────────
    // A long path is cut in the middle, not the end, so the drive and the
    // filename both stay readable. The character budget is measured against
    // the row's real width rather than guessed, and the full value stays in
    // the tooltip.
    function middleTruncate(value, max) {
      var text = String(value);
      if (text.length <= max) return text;
      if (max <= 1) return "…";
      var keep = max - 1;
      var head = Math.ceil(keep / 2);
      var tail = keep - head;
      return text.slice(0, head) + "…" + (tail > 0 ? text.slice(text.length - tail) : "");
    }
    function fitPath() {
      var el = state.pathEl;
      var full = state.summary.workingDir;
      if (!el || !full) return;
      el.textContent = full;
      el.title = full;
      var available = el.clientWidth;
      if (!available) return;
      if (el.scrollWidth <= available) return;
      var low = 1;
      var high = full.length;
      var best = 0;
      while (low <= high) {
        var mid = (low + high) >> 1;
        el.textContent = middleTruncate(full, mid);
        if (el.scrollWidth <= available) {
          best = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      el.textContent = middleTruncate(full, best || 12);
    }
    function scheduleFit() {
      if (state.fitFrame) return;
      state.fitFrame = requestAnimationFrame(function () {
        state.fitFrame = null;
        fitPath();
      });
    }

    // ── Writes ───────────────────────────────────────────────────────────────
    function writeKey() {
      if (state.busy) return;
      if (!canWrite() || typeof (bridge() || {}).setApiKey !== "function") return;
      var draft = state.keyDraft;
      state.busy = "key";
      state.keyError = "";
      state.keyOk = "";
      setNote("", "");
      call("setApiKey", [draft]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          // A rejected secret is not kept in the field (or in state).
          state.keyDraft = "";
          state.keyError = keyErrorText(result);
          setNote(state.keyError, "error");
          state.focusKey = "key-input";
          render();
          return;
        }
        state.keyDraft = "";
        state.summary.hasApiKey = true;
        if (typeof result.keyCount === "number" && result.keyCount > 0) {
          state.summary.keyCount = result.keyCount;
        }
        state.keyOk = t().keySaved;
        setNote(t().keySaved, "ok");
        state.focusKey = "key-replace";
        render();
      }).catch(function (err) {
        state.busy = "";
        state.keyDraft = "";
        state.keyError = errorText(err) || t().saveFailed;
        setNote(state.keyError, "error");
        state.focusKey = "key-input";
        render();
      });
    }

    function chooseFolder() {
      if (state.busy || typeof (bridge() || {}).chooseFolder !== "function") return;
      state.busy = "folder";
      setNote("", "");
      call("chooseFolder", [state.summary.workingDir]).then(function (result) {
        state.busy = "";
        if (result && result.cancelled) {
          render();
          return;
        }
        if (!result || result.ok !== true || !textValue(result.path)) {
          setNote(result && result.error ? String(result.error).slice(0, 200) : t().saveFailed, "error");
          state.focusKey = "dir-choose";
          render();
          return;
        }
        state.summary.workingDir = textValue(result.path);
        setNote(t().saved, "ok");
        state.focusKey = "dir-choose";
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err) || t().saveFailed, "error");
        state.focusKey = "dir-choose";
        render();
      });
    }

    function applyTheme(themeId) {
      var mode = resolveMode(themeId);
      state.mode = mode;
      host.dataset.mode = mode;
      if (document.documentElement) document.documentElement.dataset.mode = mode;
    }

    function writeTheme(themeId) {
      if (state.busy || THEMES.indexOf(themeId) === -1) return;
      state.busy = "theme";
      setNote("", "");
      call("setTheme", [themeId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
          state.focusKey = "theme-" + currentTheme(state.summary);
          render();
          return;
        }
        state.summary.theme = textValue(result.theme) || themeId;
        applyTheme(state.summary.theme);
        setNote(t().saved, "ok");
        state.focusKey = "theme-" + currentTheme(state.summary);
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function applyLanguage(languageId) {
      if (document.documentElement) {
        document.documentElement.lang = languageId.indexOf("zh") === 0 ? "zh" : "en";
      }
    }

    function writeLanguage(languageId) {
      if (state.busy || LANGUAGES.indexOf(languageId) === -1) return;
      state.busy = "language";
      setNote("", "");
      call("setLanguage", [languageId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
          state.focusKey = "lang-" + currentLanguage(state.summary);
          render();
          return;
        }
        state.summary.language = textValue(result.language) || languageId;
        applyLanguage(state.summary.language);
        setNote(STRINGS[lang()].saved, "ok");
        state.focusKey = "lang-" + currentLanguage(state.summary);
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        state.focusKey = "lang-" + currentLanguage(state.summary);
        render();
      });
    }

    // ── Pool / permissions / folders ─────────────────────────────────────────
    function loadPool() {
      if (!canPoolRead()) return;
      call("getApiKeyPool", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applyPool(result);
        } else {
          state.pool = [];
          state.poolActiveId = "";
          state.poolLoaded = false;
          state.poolError = poolErrorText(result);
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.pool = [];
        state.poolLoaded = false;
        state.poolError = errorText(err) || t().saveFailed;
        render();
      });
    }

    function loadPermissions() {
      if (!canPermissionsWrite()) return;
      call("getPermissions", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applyPermissions(result);
        } else {
          state.permissionsLoaded = false;
          state.permissionsError = permissionsErrorText(result);
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.permissionsLoaded = false;
        state.permissionsError = errorText(err) || t().permissionsLoadFailed;
        render();
      });
    }

    function loadFolders() {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject.getRestrictedFolders !== "function") return;
      call("getRestrictedFolders", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applyFolderAnswer(result);
        } else {
          // A failed read is not "nothing granted": drop the old list so it
          // cannot stand in for an answer this read did not give.
          state.folders = null;
          state.foldersLoaded = true;
          state.foldersError = result && result.error ? String(result.error).slice(0, 200)
            : t().foldersLoadFailed;
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.folders = null;
        state.foldersLoaded = true;
        state.foldersError = errorText(err) || t().foldersLoadFailed;
        render();
      });
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    function reload() {
      if (state.closing) return;
      state.summary = emptySummary();
      state.keyDraft = "";
      state.keyError = "";
      state.keyOk = "";
      state.pool = [];
      state.poolActiveId = "";
      state.poolLoaded = false;
      state.poolError = "";
      state.newPoolLabel = "";
      state.newPoolKey = "";
      state.newPoolBaseUrl = "";
      state.addPoolError = "";
      state.permissions = emptyPermissions();
      state.permissionsLoaded = false;
      state.permissionsError = "";
      state.folders = null;
      state.foldersLoaded = false;
      state.foldersError = "";
      state.plugins = [];
      state.pluginsLoaded = false;
      state.pluginsError = "";
      state.pluginPending = Object.create(null);
      state.mcpServers = [];
      state.mcpLoaded = false;
      state.mcpError = "";
      state.mcpEngine = "";
      state.mcpPath = "";
      state.mcpRuntime = Object.create(null);
      state.mcpPending = Object.create(null);
      state.mcpAddOpen = false;
      state.mcpNewName = "";
      state.mcpNewType = "stdio";
      state.mcpNewCommand = "";
      state.mcpNewArgs = "";
      state.mcpNewUrl = "";
      state.mcpAddError = "";
      state.mcpReloading = false;
      state.mcpNote = "";
      state.mcpNoteTone = "";
      state.dialog = null;
      state.dialogReturn = "";
      state.sizeContext = null;
      state.startup = null;
      state.sizeSlider = null;
      // A reload (a fresh window, or a host re-show) starts on the page a
      // one-shot directive names, else General. Repaints never reset it.
      state.settingsTab = tabForName(hostApi.directive && hostApi.directive.tab) || "general";
      setNote("", "");
      state.failed = false;
      // A reload replaces the confirmed state; do not let an in-flight control
      // roll back to a value from the previous snapshot.
      pendingWrites = Object.create(null);
      render();

      var extrasPromise = loadHostExtras();
      var pending;
      if (hostApi && typeof hostApi.load === "function") {
        try {
          pending = hostApi.load();
        } catch (err) {
          state.failed = true;
          render();
          return;
        }
      } else {
        var apiObject = bridge();
        if (!apiObject || typeof apiObject.load !== "function") return;
        pending = apiObject.load();
      }

      Promise.resolve(pending).then(function (raw) {
        return Promise.resolve(extrasPromise).then(function (extras) {
          if (state.closing) return;
          state.summary = normalize(raw);
          applyHostExtras(extras);
          state.failed = false;
          render();
          loadPool();
          loadPermissions();
          loadFolders();
          // Widgets live in the Widgets center and MCP servers in the Skills
          // inventory now, so Settings no longer reads either list.
        });
      }).catch(function () {
        if (state.closing) return;
        state.summary = emptySummary();
        state.failed = true;
        render();
      });
    }

    // What the window needs for the ACTIVE page. The panel fills the window, so
    // its rect is the window's height; with tabs a shorter page has to shrink
    // it. The body is a flex lane (it can be taller than its rows), so its
    // client height says nothing about the page. The content is the sections
    // element plus the header / rail / footer bands and their paddings.
    function naturalPanelHeight() {
      var panelStyles = window.getComputedStyle(panel);
      var total = parseFloat(panelStyles.paddingTop) + parseFloat(panelStyles.paddingBottom);
      var chrome = [headEl, tabsEl, footEl];
      for (var i = 0; i < chrome.length; i++) {
        if (chrome[i]) total += chrome[i].getBoundingClientRect().height;
      }
      if (sectionsEl) total += sectionsEl.getBoundingClientRect().height;
      if (bodyEl) {
        // The content box excludes the lane's scrolling viewport; the padding
        // is layout and belongs to the window. A body whose rows overflow
        // still reports its natural height this way.
        var bodyStyles = window.getComputedStyle(bodyEl);
        total += parseFloat(bodyStyles.paddingTop);
        total += parseFloat(bodyStyles.paddingBottom);
      }
      return total;
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostApi.reportHeight !== "function") return;
        hostApi.reportHeight(Math.ceil(naturalPanelHeight()));
      });
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }

    function inControl(target) {
      var el = target;
      while (el && el !== sh) {
        var tag = el.tagName;
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return true;
        el = el.parentNode;
      }
      return false;
    }

    // ── Events ───────────────────────────────────────────────────────────────
    dialogCancelEl.addEventListener("click", function (event) {
      event.preventDefault();
      closeDialog();
    });
    dialogConfirmEl.addEventListener("click", function (event) {
      event.preventDefault();
      confirmDialog();
    });
    scrimEl.addEventListener("mousedown", function (event) {
      if (event.target === scrimEl) closeDialog();
    });
    tabsEl.addEventListener("keydown", onTabsKeydown);
    dialogEl.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      // Escape closes only the dialog; the surface stays open.
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
        return;
      }
      if (event.key === "Tab") {
        trapDialogFocus(event);
        return;
      }
      // Enter in a field submits; a focused button keeps its native click.
      if (event.key === "Enter" && event.target && event.target.tagName === "INPUT") {
        event.preventDefault();
        confirmDialog();
      }
    });

    // Left/Right/Home/End only mean "previous/next page" while the rail has
    // focus. The generic handler below must not steal them from the tablist.
    function onTabsKeydown(event) {
      if (event.isComposing || event.keyCode === 229) return;
      var key = event.key;
      if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return;
      event.preventDefault();
      event.stopPropagation();
      var current = TABS.indexOf(state.settingsTab);
      if (current < 0) current = 0;
      var next;
      if (key === "Home") next = 0;
      else if (key === "End") next = TABS.length - 1;
      else if (key === "ArrowRight") next = (current + 1) % TABS.length;
      else next = (current - 1 + TABS.length) % TABS.length;
      activateTab(TABS[next]);
    }

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (state.dialog) {
          closeDialog();
          return;
        }
        if (typeof hostApi.close === "function") hostApi.close();
        return;
      }

      // Let a focused field or select own its arrow keys; they are text
      // navigation there, not panel scrolling.
      if (inControl(event.target)) return;

      // Left/Right never escape the panel either; the menu's column is one
      // deliberate Escape away.
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        if (!bodyEl || bodyEl.scrollHeight <= bodyEl.clientHeight) return;
        event.preventDefault();
        event.stopPropagation();
        bodyEl.scrollTop += event.key === "ArrowDown" ? 40 : -40;
      }
    });

    function onWindowResize() {
      scheduleFit();
      reportHeight();
    }
    window.addEventListener("resize", onWindowResize);

    // The embedded Settings window re-resolves the settings-window scale when
    // it moves to another display or a commit lands, and the pet size can
    // change from the menu while this window is open. Repaint the two host
    // extras in place so focus is not lost.
    var unsubscribeTextScale = null;
    if (isEmbeddedSettings()) {
      var hostForEvents = settingsHost();
      if (hostForEvents && typeof hostForEvents.onTextScaleContextChanged === "function") {
        try {
          unsubscribeTextScale = hostForEvents.onTextScaleContextChanged(function () {
            refreshDisplayScale();
          });
        } catch (err) { unsubscribeTextScale = null; }
      }
    }
    function onWindowFocus() {
      if (state.closing || !isEmbeddedSettings()) return;
      refreshSizeContext();
      refreshDisplayScale();
    }
    window.addEventListener("focus", onWindowFocus);

    // ── Boot ─────────────────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () {
        scheduleFit();
        reportHeight();
      });
      observer.observe(panel);
    }

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      if (state.fitFrame) {
        cancelAnimationFrame(state.fitFrame);
        state.fitFrame = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("focus", onWindowFocus);
      if (typeof unsubscribeTextScale === "function") {
        try { unsubscribeTextScale(); } catch (err) { /* gone */ }
      }
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var started = false;
    function start() {
      if (started) return;
      started = true;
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
      // A re-open of an already-mounted Settings lands on the page its
      // directive names (`{ tab: "pet" }` or a section/nav key). The
      // page switch repaints; the tab keeps focus so the surface's own
      // re-focus cannot drop it into a row.
      applyDirective: function (directive) {
        if (!directive || typeof directive.tab !== "string") return;
        if (!focusTabFor(directive.tab)) return;
        state.focusKey = "tab-" + state.settingsTab;
        render();
      },
    };
  }

  window.PetSettingsPanel = {
    available: true,
    mount: mount,
  };
})();
