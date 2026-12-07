/**
 * pet-settings-panel.js — the editable Settings surface, hosted in its own
 * window (and still mountable from the menu's slot).
 *
 * The controls cover the settings people actually change day to day. Each one
 * reuses a channel the app already owns — no new IPC is registered:
 *
 *   model        → prefs:set('model')          (the model picker's own key)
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
 * Two security-critical sections were added when the main window was retired:
 *
 *   key pool      → prefs:get/set('apiKeyPool' | 'activeApiKeyId'), via the
 *                   preload's sanitized pool methods. Keys never cross the
 *                   bridge: the list shows a masked preview. Edits merge by id,
 *                   so a label change keeps the stored key.
 *   permissions   → config:readCLISettings / config:writeCLISettings, merged
 *                   in the preload into the existing document.
 *   allowed dirs  → folders:allowed / folders:forget; a grant is only ever the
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
 * `allowedFolders` and key material have no path through this surface.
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
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Settings">
    <header class="head">
      <span class="eyebrow" id="eyebrow">SETTINGS</span>
      <span class="count" id="count" data-zero="false" aria-live="polite">0</span>
      <span class="spacer"></span>
      <span class="scope" id="scope"></span>
    </header>
    <div class="body" id="body">
      <div class="sections" id="sections"></div>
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
    <footer class="foot">
      <span class="foot-note" id="footNote" aria-live="polite"></span>
    </footer>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SETTINGS",
      scope: "EDITABLE",
      engineModel: "Engine & model",
      engine: "Engine",
      model: "Model",
      apiKey: "API key",
      configured: "Configured",
      notConfigured: "Not configured",
      engineAvailable: "Available",
      engineNotInstalled: "Not installed",
      engineKeyMissing: "Key missing",
      engineInstall: "Install",
      engineNote: "Note",
      engineDeepseekKey: "DeepSeek API key",
      engineGeminiKey: "Gemini API key (optional)",
      engineQwenKey: "Qwen API key (optional)",
      engineBaseUrl: "Base URL",
      engineModel: "Model",
      engineSave: "Save",
      engineClear: "Clear",
      engineSaved: "Engine saved.",
      engineKeySaved: "Key saved.",
      engineKeyCleared: "Key cleared.",
      engineKeyRequired: "Enter a key first.",
      engineConfigInvalid: "Check the base URL and model.",
      engineUsesMainKey: "This engine uses the main API key above.",
      engineSelected: "Selected engine",
      modelMismatchHint: "The {engine} engine may not serve {model}; its own error will be shown if it rejects the model.",
      workingDir: "Working directory",
      path: "Path",
      appearanceLanguage: "Appearance & language",
      theme: "Theme",
      language: "Language",
      version: "Version",
      appVersion: "App version",
      missing: "—",
      moreNote: "Changes save as you apply them",
      loadFailed: "Could not read settings.",
      saved: "Saved",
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
      modelsFailed: "Showing the saved model list.",
      currentModel: "Current",
      noModels: "No models available.",
      behavior: "Behavior",
      textSize: "Text size",
      permissionMode: "Permission mode",
      completionSound: "Completion sound",
      desktopNotifications: "Desktop alerts",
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
      petSettings: "Pet settings",
      petSettingsHint: "Opens the pet's full settings window.",
      open: "Open",
      modeDefault: "Default",
      modeAcceptEdits: "Accept Edits",
      modeAutoReview: "Auto Review",
      modeDontAsk: "Don't Ask",
      modePlan: "Plan Only",
      modeBypass: "Bypass",
      modeAutoEdit: "Auto Edit",
      keyPool: "API key pool",
      keyPoolHint: "The Replace row above updates the active pool key (or the single saved key). When a key is exhausted, the next enabled key in the pool is used.",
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
      cliDefaultMode: "Default mode",
      allowRules: "Allow rules",
      denyRules: "Deny rules",
      askRules: "Ask rules",
      noRules: "None",
      addRule: "Add rule",
      rulePlaceholder: "e.g. Bash(git status)",
      ruleExists: "That rule is already listed.",
      ruleInvalid: "Enter a rule.",
      ruleTitleAllow: "Add allow rule",
      ruleTitleDeny: "Add deny rule",
      ruleTitleAsk: "Add ask rule",
      extraDirectories: "Extra directories",
      addDirectory: "Add folder",
      dirPlaceholder: "Absolute path",
      dirInvalid: "Enter a folder path.",
      noDirs: "None",
      allowedFolders: "Allowed folders",
      allowedFoldersHint: "Folders AIPA may read. Grants only through the system folder picker.",
      allowedFoldersEmpty: "No folders granted.",
      chooseFolderGrant: "Choose folder…",
      folderAdded: "Folder added.",
      folderNotAdded: "The folder is not in the allowed list; it was not added.",
      folderNotRemoved: "That folder is not in the allowed list.",
      folderRemoved: "Folder removed.",
      removeFolderTitle: "Remove this folder?",
      removeFolderBody: "AIPA will no longer read \"{path}\". No files are deleted.",
      removeRuleAria: "Remove rule {rule}",
      removeFolderAria: "Remove folder {folder}",
      removeDirAria: "Remove directory {dir}",
      permissionsLoadFailed: "Could not read permission settings.",
      foldersLoadFailed: "Could not read the allowed folders.",
      permissionsHint: "These rules and the default mode are written to the Claude CLI settings file; other settings there are left untouched.",
      confirmDelete: "Delete",
      confirmRemove: "Remove",
      sectionIndex: "Jump to",
      navEngine: "Engine",
      navPool: "Keys",
      navFolder: "Folder",
      navBehavior: "Behavior",
      navPermissions: "Rules",
      navPet: "Pet",
      navAppearance: "Look",
      navPlugins: "Plugins",
      navMcp: "MCP",
      navSnippets: "Snippets",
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
      plugins: "Plugins",
      pluginsHint: "Installed plugins and the extra tools they add. Changes apply without restarting the pet.",
      pluginInstalled: "Installed",
      pluginNone: "No plugins installed.",
      pluginLoadFailed: "Could not read the plugin list.",
      pluginSourceLocal: "Local",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "External",
      pluginUninstall: "Uninstall",
      pluginUninstallTitle: "Uninstall this plugin?",
      pluginUninstallBody: "Remove “{name}” from the plugin registry? Files it copied into the app are not deleted.",
      pluginUninstalled: "Plugin removed.",
      pluginUninstallFailed: "The plugin is still listed; nothing was removed.",
      pluginToggleFailed: "The plugin list did not confirm that change.",
      pluginInstall: "Install",
      pluginInstallLocal: "Local folder",
      pluginInstallNpm: "npm package",
      pluginLocalHint: "Only the system folder picker can grant a path.",
      pluginChooseFolder: "Choose folder…",
      pluginLocalCancelled: "No folder chosen.",
      pluginLocalOk: "Plugin registered.",
      pluginLocalFailed: "The folder was not registered as a plugin.",
      pluginNpmHint: "Downloads the package from the npm registry and installs it with npm. The package's install scripts can run code on this machine.",
      pluginNpmPlaceholder: "package or @scope/package",
      pluginNpmInvalid: "Not a valid npm package name.",
      pluginNpmOk: "Installed {name}.",
      pluginNpmRefused: "Install refused: {reason}.",
      pluginNpmFailed: "Install failed.",
      pluginNpmReasonNpm: "npm was not found",
      pluginNpmReasonManifest: "the package has no plugin manifest",
      pluginNpmReasonFailed: "npm reported a failure",
      pluginNav: "Sidebar plugins",
      pluginNavHint: "Reloads the plugin scan for the sidebar.",
      pluginNavReload: "Reload",
      pluginNavNone: "No sidebar plugins found.",
      pluginNavUnchanged: "Sidebar unchanged ({count}).",
      pluginNavChanged: "Sidebar reloaded; {changed} changed of {count}.",
      pluginNavFailed: "Could not reload sidebar plugins.",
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
      snippets: "Text snippets",
      snippetsHint: "Type ::keyword in a message to insert its text.",
      snippetsCount: "{count} / {max}",
      snippetsNone: "No snippets yet.",
      snippetsSearch: "Search snippets",
      snippetsAdd: "Add snippet",
      snippetsEdit: "Edit snippet",
      snippetsKeyword: "Keyword",
      snippetsKeywordPlaceholder: "signature",
      snippetsContent: "Text",
      snippetsContentPlaceholder: "Text inserted for the keyword",
      snippetsTrigger: "Trigger",
      snippetsSave: "Save",
      snippetsCancel: "Cancel",
      snippetsLoadFailed: "Could not read the snippets.",
      snippetsMalformed: "The saved snippets could not be read safely; no change was made.",
      snippetsEmptyKeyword: "Enter a keyword.",
      snippetsKeywordTooLong: "Keyword is too long (max {max}).",
      snippetsKeywordInvalid: "Use letters, digits and underscores only.",
      snippetsKeywordDuplicate: "That keyword is already used.",
      snippetsContentEmpty: "Enter the text.",
      snippetsContentTooLong: "Text is too long (max {max}).",
      snippetsLimit: "The list is full (max {max}).",
      snippetsAdded: "Snippet added.",
      snippetsUpdated: "Snippet saved.",
      snippetsDeleted: "Snippet deleted.",
      snippetsSaveFailed: "The snippet list did not confirm the change.",
      snippetsDeleteTitle: "Delete this snippet?",
      snippetsDeleteBody: "Remove ::{keyword}? Its text is deleted with it.",
      snippetsNoMatches: "No snippets match.",
      snippetsContentCounter: "{count} / {max}",
    },
    zh: {
      eyebrow: "设置",
      scope: "可编辑",
      engineModel: "引擎与模型",
      engine: "引擎",
      model: "模型",
      apiKey: "API 密钥",
      configured: "已配置",
      notConfigured: "未配置",
      engineAvailable: "可用",
      engineNotInstalled: "未安装",
      engineKeyMissing: "缺少密钥",
      engineInstall: "安装",
      engineNote: "说明",
      engineDeepseekKey: "DeepSeek API 密钥",
      engineGeminiKey: "Gemini API 密钥（可选）",
      engineQwenKey: "Qwen API 密钥（可选）",
      engineBaseUrl: "基础 URL",
      engineModel: "模型",
      engineSave: "保存",
      engineClear: "清除",
      engineSaved: "引擎已保存。",
      engineKeySaved: "密钥已保存。",
      engineKeyCleared: "密钥已清除。",
      engineKeyRequired: "请先输入密钥。",
      engineConfigInvalid: "请检查基础 URL 和模型。",
      engineUsesMainKey: "此引擎使用上方的全局 API 密钥。",
      engineSelected: "所选引擎",
      modelMismatchHint: "{engine} 引擎可能不支持 {model}；若被拒绝，会显示引擎自身的错误。",
      workingDir: "工作目录",
      path: "路径",
      appearanceLanguage: "外观与语言",
      theme: "主题",
      language: "语言",
      version: "版本",
      appVersion: "应用版本",
      missing: "—",
      moreNote: "应用后立即保存",
      loadFailed: "无法读取设置。",
      saved: "已保存",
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
      modelsFailed: "显示已保存的模型列表。",
      currentModel: "当前",
      noModels: "没有可用模型。",
      behavior: "行为",
      textSize: "文字大小",
      permissionMode: "权限模式",
      completionSound: "完成提示音",
      desktopNotifications: "桌面通知",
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
      petSettings: "桌宠设置",
      petSettingsHint: "打开桌宠的完整设置窗口。",
      open: "打开",
      modeDefault: "默认",
      modeAcceptEdits: "接受编辑",
      modeAutoReview: "自动复核",
      modeDontAsk: "不再询问",
      modePlan: "仅计划",
      modeBypass: "跳过",
      modeAutoEdit: "自动编辑",
      keyPool: "API 密钥池",
      keyPoolHint: "上方的“替换”会更新当前激活的密钥池条目（或单条已保存密钥）。密钥额度耗尽时，会依次使用池中下一个启用的密钥。",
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
      cliDefaultMode: "默认模式",
      allowRules: "允许规则",
      denyRules: "拒绝规则",
      askRules: "询问规则",
      noRules: "无",
      addRule: "添加规则",
      rulePlaceholder: "例如 Bash(git status)",
      ruleExists: "该规则已存在。",
      ruleInvalid: "请输入规则。",
      ruleTitleAllow: "添加允许规则",
      ruleTitleDeny: "添加拒绝规则",
      ruleTitleAsk: "添加询问规则",
      extraDirectories: "额外目录",
      addDirectory: "添加文件夹",
      dirPlaceholder: "绝对路径",
      dirInvalid: "请输入文件夹路径。",
      noDirs: "无",
      allowedFolders: "已授权文件夹",
      allowedFoldersHint: "AIPA 可读取的文件夹。仅能通过系统文件夹选择器授权。",
      allowedFoldersEmpty: "尚未授权任何文件夹。",
      chooseFolderGrant: "选择文件夹…",
      folderAdded: "文件夹已添加。",
      folderNotAdded: "该文件夹不在授权列表中，未添加。",
      folderNotRemoved: "该文件夹不在授权列表中。",
      folderRemoved: "文件夹已移除。",
      removeFolderTitle: "移除此文件夹？",
      removeFolderBody: "AIPA 将不再读取“{path}”。不会删除任何文件。",
      removeRuleAria: "移除规则 {rule}",
      removeFolderAria: "移除文件夹 {folder}",
      removeDirAria: "移除目录 {dir}",
      permissionsLoadFailed: "无法读取权限设置。",
      foldersLoadFailed: "无法读取已授权文件夹。",
      permissionsHint: "这些规则和默认模式会写入 Claude CLI 设置文件，其中其他设置保持不变。",
      confirmDelete: "删除",
      confirmRemove: "移除",
      sectionIndex: "跳转",
      navEngine: "引擎",
      navPool: "密钥",
      navFolder: "文件夹",
      navBehavior: "行为",
      navPermissions: "规则",
      navPet: "桌宠",
      navAppearance: "外观",
      navPlugins: "插件",
      navMcp: "MCP",
      navSnippets: "片段",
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
      plugins: "插件",
      pluginsHint: "已安装的插件及其附加工具。更改无需重启桌宠即可生效。",
      pluginInstalled: "已安装",
      pluginNone: "尚未安装插件。",
      pluginLoadFailed: "无法读取插件列表。",
      pluginSourceLocal: "本地",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "外部",
      pluginUninstall: "卸载",
      pluginUninstallTitle: "卸载此插件？",
      pluginUninstallBody: "从插件注册表中移除“{name}”？已复制到应用中的文件不会被删除。",
      pluginUninstalled: "插件已移除。",
      pluginUninstallFailed: "插件仍在列表中，未移除。",
      pluginToggleFailed: "插件列表未确认该更改。",
      pluginInstall: "安装",
      pluginInstallLocal: "本地文件夹",
      pluginInstallNpm: "npm 包",
      pluginLocalHint: "只有系统文件夹选择器可以授予路径。",
      pluginChooseFolder: "选择文件夹…",
      pluginLocalCancelled: "未选择文件夹。",
      pluginLocalOk: "插件已注册。",
      pluginLocalFailed: "该文件夹未被注册为插件。",
      pluginNpmHint: "从 npm 源下载包并用 npm 安装。包的安装脚本可能在本机执行代码。",
      pluginNpmPlaceholder: "package 或 @scope/package",
      pluginNpmInvalid: "不是有效的 npm 包名。",
      pluginNpmOk: "已安装 {name}。",
      pluginNpmRefused: "安装被拒绝：{reason}。",
      pluginNpmFailed: "安装失败。",
      pluginNpmReasonNpm: "未找到 npm",
      pluginNpmReasonManifest: "包中没有插件清单",
      pluginNpmReasonFailed: "npm 报告失败",
      pluginNav: "侧边栏插件",
      pluginNavHint: "重新扫描侧边栏插件。",
      pluginNavReload: "重新加载",
      pluginNavNone: "未发现侧边栏插件。",
      pluginNavUnchanged: "侧边栏无变化（{count}）。",
      pluginNavChanged: "侧边栏已重新加载；{count} 个中 {changed} 个有变化。",
      pluginNavFailed: "无法重新加载侧边栏插件。",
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
      snippets: "文本片段",
      snippetsHint: "在消息中输入 ::关键词 即可插入对应文本。",
      snippetsCount: "{count} / {max}",
      snippetsNone: "尚无片段。",
      snippetsSearch: "搜索片段",
      snippetsAdd: "添加片段",
      snippetsEdit: "编辑片段",
      snippetsKeyword: "关键词",
      snippetsKeywordPlaceholder: "signature",
      snippetsContent: "文本",
      snippetsContentPlaceholder: "关键词对应的插入文本",
      snippetsTrigger: "触发",
      snippetsSave: "保存",
      snippetsCancel: "取消",
      snippetsLoadFailed: "无法读取片段。",
      snippetsMalformed: "无法安全读取已保存的片段；未做任何更改。",
      snippetsEmptyKeyword: "请输入关键词。",
      snippetsKeywordTooLong: "关键词过长（最多 {max}）。",
      snippetsKeywordInvalid: "只能使用字母、数字和下划线。",
      snippetsKeywordDuplicate: "该关键词已被使用。",
      snippetsContentEmpty: "请输入文本。",
      snippetsContentTooLong: "文本过长（最多 {max}）。",
      snippetsLimit: "片段列表已满（最多 {max}）。",
      snippetsAdded: "片段已添加。",
      snippetsUpdated: "片段已保存。",
      snippetsDeleted: "片段已删除。",
      snippetsSaveFailed: "片段列表未确认该更改。",
      snippetsDeleteTitle: "删除此片段？",
      snippetsDeleteBody: "移除 ::{keyword}？文本也会一并删除。",
      snippetsNoMatches: "没有匹配的片段。",
      snippetsContentCounter: "{count} / {max}",
    },
    ko: {
      eyebrow: "설정",
      scope: "편집 가능",
      engineModel: "엔진 및 모델",
      engine: "엔진",
      model: "모델",
      apiKey: "API 키",
      configured: "설정됨",
      notConfigured: "설정 안 됨",
      engineAvailable: "사용 가능",
      engineNotInstalled: "설치되지 않음",
      engineKeyMissing: "키 없음",
      engineInstall: "설치",
      engineNote: "안내",
      engineDeepseekKey: "DeepSeek API 키",
      engineGeminiKey: "Gemini API 키(선택)",
      engineQwenKey: "Qwen API 키(선택)",
      engineBaseUrl: "기본 URL",
      engineModel: "모델",
      engineSave: "저장",
      engineClear: "지우기",
      engineSaved: "엔진이 저장되었습니다.",
      engineKeySaved: "키가 저장되었습니다.",
      engineKeyCleared: "키가 지워졌습니다.",
      engineKeyRequired: "먼저 키를 입력하세요.",
      engineConfigInvalid: "기본 URL과 모델을 확인하세요.",
      engineUsesMainKey: "이 엔진은 위의 기본 API 키를 사용합니다.",
      engineSelected: "선택된 엔진",
      modelMismatchHint: "{engine} 엔진이 {model} 모델을 지원하지 않을 수 있습니다. 거부되면 엔진의 오류가 표시됩니다.",
      workingDir: "작업 폴더",
      path: "경로",
      appearanceLanguage: "모양 및 언어",
      theme: "테마",
      language: "언어",
      version: "버전",
      appVersion: "앱 버전",
      missing: "—",
      moreNote: "적용하면 바로 저장됩니다",
      loadFailed: "설정을 읽지 못했습니다.",
      saved: "저장됨",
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
      modelsFailed: "저장된 모델 목록을 표시합니다.",
      currentModel: "현재",
      noModels: "사용 가능한 모델이 없습니다.",
      behavior: "동작",
      textSize: "글자 크기",
      permissionMode: "권한 모드",
      completionSound: "완료 알림음",
      desktopNotifications: "데스크톱 알림",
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
      petSettings: "펫 설정",
      petSettingsHint: "펫의 전체 설정 창을 엽니다.",
      open: "열기",
      modeDefault: "기본",
      modeAcceptEdits: "편집 허용",
      modeAutoReview: "자동 검토",
      modeDontAsk: "묻지 않음",
      modePlan: "계획만",
      modeBypass: "권한 우회",
      modeAutoEdit: "자동 편집",
      keyPool: "API 키 풀",
      keyPoolHint: "위의 교체 행은 현재 활성 키(또는 단일 저장 키)를 업데이트합니다. 키가 소진되면 풀의 다음 활성 키를 사용합니다.",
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
      cliDefaultMode: "기본 모드",
      allowRules: "허용 규칙",
      denyRules: "거부 규칙",
      askRules: "질문 규칙",
      noRules: "없음",
      addRule: "규칙 추가",
      rulePlaceholder: "예: Bash(git status)",
      ruleExists: "이미 있는 규칙입니다.",
      ruleInvalid: "규칙을 입력하세요.",
      ruleTitleAllow: "허용 규칙 추가",
      ruleTitleDeny: "거부 규칙 추가",
      ruleTitleAsk: "질문 규칙 추가",
      extraDirectories: "추가 디렉터리",
      addDirectory: "폴더 추가",
      dirPlaceholder: "절대 경로",
      dirInvalid: "폴더 경로를 입력하세요.",
      noDirs: "없음",
      allowedFolders: "허용된 폴더",
      allowedFoldersHint: "AIPA가 읽을 수 있는 폴더입니다. 시스템 폴더 선택기로만 허용할 수 있습니다.",
      allowedFoldersEmpty: "허용된 폴더가 없습니다.",
      chooseFolderGrant: "폴더 선택…",
      folderAdded: "폴더를 추가했습니다.",
      folderNotAdded: "해당 폴더가 허용 목록에 없어 추가되지 않았습니다.",
      folderNotRemoved: "해당 폴더가 허용 목록에 없습니다.",
      folderRemoved: "폴더를 제거했습니다.",
      removeFolderTitle: "이 폴더를 제거할까요?",
      removeFolderBody: "AIPA가 \"{path}\"을(를) 더 이상 읽지 않습니다. 파일은 삭제되지 않습니다.",
      removeRuleAria: "규칙 {rule} 제거",
      removeFolderAria: "폴더 {folder} 제거",
      removeDirAria: "디렉터리 {dir} 제거",
      permissionsLoadFailed: "권한 설정을 읽지 못했습니다.",
      foldersLoadFailed: "허용된 폴더를 읽지 못했습니다.",
      permissionsHint: "이 규칙과 기본 모드는 Claude CLI 설정 파일에 기록되며, 그 밖의 설정은 그대로 유지됩니다.",
      confirmDelete: "삭제",
      confirmRemove: "제거",
      sectionIndex: "이동",
      navEngine: "엔진",
      navPool: "키",
      navFolder: "폴더",
      navBehavior: "동작",
      navPermissions: "규칙",
      navPet: "펫",
      navAppearance: "모양",
      navPlugins: "플러그인",
      navMcp: "MCP",
      navSnippets: "스니펫",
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
      plugins: "플러그인",
      pluginsHint: "설치된 플러그인과 추가 도구입니다. 변경은 펫을 재시작하지 않고 적용됩니다.",
      pluginInstalled: "설치됨",
      pluginNone: "설치된 플러그인이 없습니다.",
      pluginLoadFailed: "플러그인 목록을 읽지 못했습니다.",
      pluginSourceLocal: "로컬",
      pluginSourceNpm: "npm",
      pluginSourceExternal: "외부",
      pluginUninstall: "제거",
      pluginUninstallTitle: "이 플러그인을 제거할까요?",
      pluginUninstallBody: "플러그인 레지스트리에서 \"{name}\"을(를) 제거할까요? 앱에 복사된 파일은 삭제되지 않습니다.",
      pluginUninstalled: "플러그인을 제거했습니다.",
      pluginUninstallFailed: "플러그인이 아직 목록에 있어 제거되지 않았습니다.",
      pluginToggleFailed: "플러그인 목록이 변경을 확인하지 못했습니다.",
      pluginInstall: "설치",
      pluginInstallLocal: "로컬 폴더",
      pluginInstallNpm: "npm 패키지",
      pluginLocalHint: "시스템 폴더 선택기만 경로를 허용할 수 있습니다.",
      pluginChooseFolder: "폴더 선택…",
      pluginLocalCancelled: "선택한 폴더가 없습니다.",
      pluginLocalOk: "플러그인을 등록했습니다.",
      pluginLocalFailed: "폴더가 플러그인으로 등록되지 않았습니다.",
      pluginNpmHint: "npm 레지스트리에서 패키지를 내려받아 npm으로 설치합니다. 패키지의 설치 스크립트가 이 컴퓨터에서 코드를 실행할 수 있습니다.",
      pluginNpmPlaceholder: "package 또는 @scope/package",
      pluginNpmInvalid: "올바른 npm 패키지 이름이 아닙니다.",
      pluginNpmOk: "{name}을(를) 설치했습니다.",
      pluginNpmRefused: "설치 거부: {reason}.",
      pluginNpmFailed: "설치하지 못했습니다.",
      pluginNpmReasonNpm: "npm을 찾을 수 없음",
      pluginNpmReasonManifest: "패키지에 플러그인 매니페스트가 없음",
      pluginNpmReasonFailed: "npm이 실패를 보고함",
      pluginNav: "사이드바 플러그인",
      pluginNavHint: "사이드바용 플러그인 스캔을 다시 불러옵니다.",
      pluginNavReload: "다시 불러오기",
      pluginNavNone: "사이드바 플러그인이 없습니다.",
      pluginNavUnchanged: "사이드바 변경 없음 ({count}).",
      pluginNavChanged: "사이드바를 다시 불러왔습니다. {count}개 중 {changed}개 변경.",
      pluginNavFailed: "사이드바 플러그인을 다시 불러오지 못했습니다.",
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
      snippets: "텍스트 스니펫",
      snippetsHint: "메시지에서 ::키워드를 입력하면 해당 텍스트가 삽입됩니다.",
      snippetsCount: "{count} / {max}",
      snippetsNone: "스니펫이 없습니다.",
      snippetsSearch: "스니펫 검색",
      snippetsAdd: "스니펫 추가",
      snippetsEdit: "스니펫 편집",
      snippetsKeyword: "키워드",
      snippetsKeywordPlaceholder: "signature",
      snippetsContent: "텍스트",
      snippetsContentPlaceholder: "키워드에 삽입할 텍스트",
      snippetsTrigger: "트리거",
      snippetsSave: "저장",
      snippetsCancel: "취소",
      snippetsLoadFailed: "스니펫을 읽지 못했습니다.",
      snippetsMalformed: "저장된 스니펫을 안전하게 읽을 수 없어 변경하지 않았습니다.",
      snippetsEmptyKeyword: "키워드를 입력하세요.",
      snippetsKeywordTooLong: "키워드가 너무 깁니다 (최대 {max}).",
      snippetsKeywordInvalid: "영문, 숫자, 밑줄만 사용할 수 있습니다.",
      snippetsKeywordDuplicate: "이미 사용 중인 키워드입니다.",
      snippetsContentEmpty: "텍스트를 입력하세요.",
      snippetsContentTooLong: "텍스트가 너무 깁니다 (최대 {max}).",
      snippetsLimit: "목록이 가득 찼습니다 (최대 {max}).",
      snippetsAdded: "스니펫을 추가했습니다.",
      snippetsUpdated: "스니펫을 저장했습니다.",
      snippetsDeleted: "스니펫을 삭제했습니다.",
      snippetsSaveFailed: "스니펫 목록이 변경을 확인하지 못했습니다.",
      snippetsDeleteTitle: "이 스니펫을 삭제할까요?",
      snippetsDeleteBody: "::{keyword}을(를) 삭제할까요? 텍스트도 함께 삭제됩니다.",
      snippetsNoMatches: "일치하는 스니펫이 없습니다.",
      snippetsContentCounter: "{count} / {max}",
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
  var PANEL_NPM_SPEC_RE = /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
  var PANEL_NPM_ALLOWED_RE = /^[@A-Za-z0-9._\/-]+$/;
  var PANEL_MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var PANEL_MCP_TYPES = ["stdio", "http", "sse"];
  var PANEL_SNIPPET_LIMIT = 50;
  var PANEL_SNIPPET_KEYWORD_MAX = 32;
  var PANEL_SNIPPET_CONTENT_MAX = 4000;
  var PANEL_SNIPPET_KEYWORD_RE = /^[A-Za-z0-9_]{1,32}$/;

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
      models: [],
      modelsNote: "",
      keyDraft: "",
      keyError: "",
      keyOk: "",
      // Engine selector + per-engine key/config drafts (write-only keys).
      engineKeyDraft: "",
      engineBaseUrlDraft: "",
      engineModelDraft: "",
      engineDraftFor: "",
      note: "",
      noteTone: "",
      mode: initialMode,
      busy: "",
      focusKey: "",
      pathEl: null,
      booted: false,
      closing: false,
      failed: false,
      heightFrame: null,
      fitFrame: null,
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
      pluginInstallMode: "local",
      pluginNpmSpec: "",
      pluginInstallError: "",
      navPlugins: [],
      navNote: "",
      navNoteTone: "",
      navBusy: false,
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
      // Text snippets: the stored list and the inline editor.
      snippets: [],
      snippetsLoaded: false,
      snippetsError: "",
      snippetFormOpen: false,
      snippetEditId: "",
      snippetKeyword: "",
      snippetContent: "",
      snippetQuery: "",
      snippetPending: false,
      // The latest intended whole document and a one-slot coalescer: a burst
      // of edits becomes at most one extra write after the one in flight.
      snippetWriteDoc: null,
      snippetWriting: false,
      snippetQueued: null,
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
        model: "",
        workingDir: "",
        theme: "",
        language: "",
        hasApiKey: null,
        keyCount: 0,
        appVersion: "",
        engine: "",
        engineStatus: [],
        engineKeys: { deepseek: false, gemini: false, qwen: false },
        engineConfig: {
          deepseek: { baseUrl: "", model: "" },
          gemini: { baseUrl: "", model: "" },
          qwen: { baseUrl: "", model: "" },
        },
        engineCapabilities: {},
        engineNotice: "",
        fontSize: 0,
        permissionMode: "",
        notifySound: null,
        desktopNotifications: null,
        petSize: "",
        petSoundMuted: null,
        petDoNotDisturb: null,
        launchAtLogin: null,
        orgDepartmentCount: 0,
        orgActiveDepartment: "",
      };
    }
    var ENGINE_IDS = ["codex", "claude", "gemini", "qwen", "deepseek"];

    // Engine status from main is another process's data: only these fields,
    // coerced to primitives. A key has no field here to land in.
    function normalizeEngineStatus(rows) {
      var out = [];
      if (!Array.isArray(rows)) return out;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var id = textValue(row.id);
        if (ENGINE_IDS.indexOf(id) === -1) continue;
        out.push({
          id: id,
          label: textValue(row.label) || id,
          available: row.available === true,
          reason: textValue(row.reason) || "ok",
          installHint: textValue(row.installHint),
          hasKey: row.hasKey === true,
          requiresKey: row.requiresKey === true,
        });
      }
      return out;
    }

    function normalizeEngineConfig(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      function one(id) {
        var row = source[id] && typeof source[id] === "object" ? source[id] : {};
        return { baseUrl: textValue(row.baseUrl), model: textValue(row.model) };
      }
      return { deepseek: one("deepseek"), gemini: one("gemini"), qwen: one("qwen") };
    }

    function normalizeEngineKeys(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      return {
        deepseek: source.deepseek === true,
        gemini: source.gemini === true,
        qwen: source.qwen === true,
      };
    }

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
        model: textValue(source.model),
        workingDir: textValue(source.workingDir),
        theme: textValue(source.theme),
        language: textValue(source.language),
        hasApiKey: typeof source.hasApiKey === "boolean" ? source.hasApiKey : null,
        keyCount: typeof source.keyCount === "number" && source.keyCount > 0 ? source.keyCount : 0,
        appVersion: textValue(source.appVersion),
        engine: ENGINE_IDS.indexOf(textValue(source.engine)) !== -1
          ? textValue(source.engine) : "codex",
        engineStatus: normalizeEngineStatus(source.engineStatus),
        engineKeys: normalizeEngineKeys(source.engineKeys),
        engineConfig: normalizeEngineConfig(source.engineConfig),
        engineCapabilities: normalizeCapabilities(source.engineCapabilities),
        engineNotice: textValue(source.engineNotice),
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
        allow: [],
        deny: [],
        ask: [],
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
        allow: normalizeRuleList(source.allow),
        deny: normalizeRuleList(source.deny),
        ask: normalizeRuleList(source.ask),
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

    function normalizeNavPlugins(raw) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var row = raw[i];
        if (!row || typeof row !== "object") continue;
        var id = textValue(row.id);
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, dirPath: textValue(row.dirPath) });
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

    function normalizeSnippets(raw) {
      var out = [];
      var seenIds = Object.create(null);
      var seenKeywords = Object.create(null);
      if (!Array.isArray(raw)) return out;
      for (var i = 0; i < raw.length; i++) {
        var row = raw[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        var id = textValue(row.id);
        var keyword = snippetKeyword(row.keyword);
        var content = typeof row.content === "string" ? row.content.trim() : "";
        if (!id || seenIds[id] || !keyword || !content) continue;
        if (!PANEL_SNIPPET_KEYWORD_RE.test(keyword)) continue;
        var lower = keyword.toLowerCase();
        if (seenKeywords[lower]) continue;
        if (content.length > PANEL_SNIPPET_CONTENT_MAX) continue;
        seenIds[id] = true;
        seenKeywords[lower] = true;
        // Unknown fields survive an edit: they are copied back verbatim.
        var next = {};
        var keys = Object.keys(row);
        for (var j = 0; j < keys.length; j++) {
          if (keys[j] === "id" || keys[j] === "keyword" || keys[j] === "content") continue;
          if (keys[j] === "__proto__" || keys[j] === "constructor" || keys[j] === "prototype") continue;
          next[keys[j]] = row[keys[j]];
        }
        next.id = id;
        next.keyword = keyword;
        next.content = content;
        out.push(next);
        if (out.length >= PANEL_SNIPPET_LIMIT) break;
      }
      return out;
    }

    function normalizeModels(rows) {
      var out = [];
      var seen = Object.create(null);
      if (!Array.isArray(rows)) return out;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row !== "object") continue;
        var id = textValue(row.id);
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, label: textValue(row.label) || textValue(row.name) || id });
        if (out.length >= 200) break;
      }
      return out;
    }

    function modelOptions(summary, models) {
      var out = [];
      var seen = Object.create(null);
      for (var i = 0; i < models.length; i++) {
        if (seen[models[i].id]) continue;
        seen[models[i].id] = true;
        out.push(models[i]);
      }
      if (summary.model && !seen[summary.model]) {
        out.unshift({ id: summary.model, label: summary.model });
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
      return !!(apiObject && typeof apiObject.getAllowedFolders === "function" &&
        typeof apiObject.forgetAllowedFolder === "function" &&
        typeof apiObject.grantAllowedFolder === "function");
    }
    function canPluginRead() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.pluginList === "function");
    }
    function canPluginWrite() {
      var apiObject = bridge();
      return !!(canPluginRead() && typeof apiObject.pluginSetEnabled === "function" &&
        typeof apiObject.pluginUninstall === "function" &&
        typeof apiObject.pluginInstallNpm === "function" &&
        typeof apiObject.pluginInstallLocal === "function");
    }
    function canNavWrite() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.pluginNavList === "function" &&
        typeof apiObject.pluginNavReload === "function");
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
    function canSnippetRead() {
      var apiObject = bridge();
      return !!(apiObject && typeof apiObject.loadSnippets === "function");
    }
    function canSnippetWrite() {
      var apiObject = bridge();
      return !!(canSnippetRead() && typeof apiObject.saveSnippets === "function");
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

    function engineEntry(id) {
      var rows = state.summary.engineStatus || [];
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].id === id) return rows[i];
      }
      return null;
    }

    function engineStatusLabel(entry, copy) {
      if (!entry) return copy.missing;
      if (entry.available) return "✓ " + copy.engineAvailable;
      if (entry.reason === "not_installed") return copy.engineNotInstalled;
      if (entry.reason === "key_missing") return copy.engineKeyMissing;
      return entry.reason || copy.missing;
    }

    /**
     * The engine selector. Status, install hint and the one-line capability
     * notice are drawn beside it so an unavailable engine is never a silent
     * selection that fails on the next send.
     */
    function engineRow() {
      var copy = t();
      var made = makeRow(copy.engine);
      var select = document.createElement("select");
      select.className = "control select";
      select.id = "engine-select";
      select.setAttribute("aria-label", copy.engineSelected);
      select.disabled = !!state.busy || !canWrite();
      var selected = state.summary.engine || "codex";
      var rows = state.summary.engineStatus || [];
      if (!rows.length) {
        for (var i = 0; i < ENGINE_IDS.length; i++) {
          var bare = document.createElement("option");
          bare.value = ENGINE_IDS[i];
          bare.textContent = ENGINE_IDS[i];
          select.appendChild(bare);
        }
      } else {
        for (var j = 0; j < rows.length; j++) {
          var option = document.createElement("option");
          option.value = rows[j].id;
          option.textContent = rows[j].label || rows[j].id;
          select.appendChild(option);
        }
      }
      select.value = selected;
      select.addEventListener("change", function () {
        writeEngine(select.value);
      });
      var wrap = document.createElement("div");
      wrap.className = "select-wrap";
      wrap.appendChild(select);
      made.control.appendChild(wrap);

      var entry = engineEntry(selected);
      var status = document.createElement("span");
      status.className = "field-value key-status";
      if (entry && entry.available) status.classList.add("is-ok");
      else status.classList.add("is-missing");
      status.textContent = engineStatusLabel(entry, copy);
      made.control.appendChild(status);

      if (entry && !entry.available && entry.installHint) {
        made.control.appendChild(noteNode(copy.engineInstall + ": " + entry.installHint, ""));
      }
      if (selected !== "codex" && state.summary.engineNotice) {
        made.control.appendChild(noteNode(copy.engineNote + ": " + state.summary.engineNotice, ""));
      }
      if (selected === "codex" || selected === "claude") {
        made.control.appendChild(noteNode(copy.engineUsesMainKey, ""));
      }
      // A model is independent of the engine: if the current model's family
      // differs from the selected engine, say so in one non-blocking line. It
      // never blocks a turn and never rewrites the model — the engine's own
      // rejection is what the chat shows if it cannot serve the id.
      var mismatch = modelEngineMismatch(selected);
      if (mismatch) made.control.appendChild(noteNode(mismatch, ""));
      return made.row;
    }

    /**
     * The one-line "this engine may not serve that model" hint, or "". The
     * family prefix is the same rule the loadout validator uses; here it is a
     * hint only, never a gate. Empty when no model is stored or the families
     * match.
     */
    function modelEngineMismatch(engineId) {
      var model = textValue(state.summary.model);
      if (!model || !engineId) return "";
      var family = "codex";
      var lower = model.toLowerCase();
      if (lower.indexOf("claude") === 0) family = "claude";
      else if (lower.indexOf("gemini") === 0) family = "gemini";
      else if (lower.indexOf("qwen") === 0) family = "qwen";
      else if (lower.indexOf("deepseek") === 0) family = "deepseek";
      if (family === engineId) return "";
      var template = t().modelMismatchHint || "";
      return template.split("{engine}").join(engineId).split("{model}").join(model);
    }

    function ensureEngineDrafts(id) {
      if (state.engineDraftFor === id) return;
      state.engineDraftFor = id;
      state.engineKeyDraft = "";
      var cfg = (state.summary.engineConfig || {})[id] || { baseUrl: "", model: "" };
      state.engineBaseUrlDraft = cfg.baseUrl || "";
      state.engineModelDraft = cfg.model || "";
    }

    function textFieldRow(labelText, id, value, placeholder, onInput) {
      var made = makeRow(labelText);
      var input = document.createElement("input");
      input.className = "control";
      input.id = id;
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = placeholder || "";
      input.value = value || "";
      input.disabled = !!state.busy || !canWrite();
      input.addEventListener("input", function () {
        onInput(input.value);
        state.note = "";
      });
      made.control.appendChild(input);
      return made.row;
    }

    /**
     * Per-engine credentials. Keys are write-only: the status is a boolean from
     * the summary, and the input is cleared after a successful save.
     */
    function engineKeyRow(id, label) {
      var copy = t();
      var made = makeRow(label);
      var hasKey = !!(state.summary.engineKeys && state.summary.engineKeys[id]);
      var status = document.createElement("span");
      status.className = "field-value key-status";
      if (hasKey) { status.classList.add("is-ok"); status.textContent = "✓ " + copy.configured; }
      else { status.classList.add("is-missing"); status.textContent = copy.notConfigured; }
      made.control.appendChild(status);

      var entry = document.createElement("div");
      entry.className = "key-entry";
      var input = document.createElement("input");
      input.className = "control";
      input.id = "engine-key-" + id;
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = copy.keyPlaceholder;
      input.setAttribute("aria-label", label);
      input.value = state.engineKeyDraft;
      input.disabled = !!state.busy || !canWrite();
      input.addEventListener("input", function () {
        state.engineKeyDraft = input.value;
        state.note = "";
      });
      entry.appendChild(input);

      var save = document.createElement("button");
      save.className = "action";
      save.id = "engine-key-save-" + id;
      save.textContent = copy.engineSave;
      save.disabled = !!state.busy || !canWrite();
      save.addEventListener("click", function () { writeEngineKey(id); });
      entry.appendChild(save);

      var clear = document.createElement("button");
      clear.className = "action";
      clear.id = "engine-key-clear-" + id;
      clear.textContent = copy.engineClear;
      clear.disabled = !!state.busy || !canWrite() || !hasKey;
      clear.addEventListener("click", function () { writeEngineKey(id, true); });
      entry.appendChild(clear);
      made.control.appendChild(entry);
      return made.row;
    }

    function engineConfigSaveRow(id) {
      var copy = t();
      var made = makeRow("");
      var save = document.createElement("button");
      save.className = "action";
      save.id = "engine-config-save-" + id;
      save.textContent = copy.engineSave;
      save.disabled = !!state.busy || !canWrite();
      save.addEventListener("click", function () { writeEngineConfig(id); });
      made.control.appendChild(save);
      return made.row;
    }

    function engineConfigRows() {
      var id = state.summary.engine || "codex";
      if (id !== "deepseek" && id !== "gemini" && id !== "qwen") return [];
      ensureEngineDrafts(id);
      var copy = t();
      var rows = [];
      var keyLabel = id === "deepseek" ? copy.engineDeepseekKey
        : id === "gemini" ? copy.engineGeminiKey : copy.engineQwenKey;
      rows.push(engineKeyRow(id, keyLabel));
      if (id !== "gemini") {
        rows.push(textFieldRow(copy.engineBaseUrl, "engine-base-url",
          state.engineBaseUrlDraft, id === "deepseek" ? "https://api.deepseek.com" : "",
          function (value) { state.engineBaseUrlDraft = value; }));
      }
      rows.push(textFieldRow(copy.engineModel, "engine-model",
        state.engineModelDraft,
        id === "deepseek" ? "deepseek-chat" : (id === "gemini" ? "gemini-2.5-pro" : "qwen3-coder-plus"),
        function (value) { state.engineModelDraft = value; }));
      rows.push(engineConfigSaveRow(id));
      return rows;
    }

    function modelRow() {
      var copy = t();
      var made = makeRow(copy.model);
      var select = document.createElement("select");
      select.className = "control select";
      select.id = "model-select";
      select.setAttribute("aria-label", copy.model);
      select.disabled = !!state.busy || !canWrite();

      var options = modelOptions(state.summary, state.models);
      if (!options.length) {
        var empty = document.createElement("option");
        empty.value = "";
        empty.textContent = copy.noModels;
        empty.disabled = true;
        empty.selected = true;
        select.appendChild(empty);
      } else {
        for (var i = 0; i < options.length; i++) {
          var option = document.createElement("option");
          option.value = options[i].id;
          option.textContent = options[i].label;
          if (options[i].id === state.summary.model) option.selected = true;
          select.appendChild(option);
        }
      }
      select.addEventListener("change", function () {
        var next = select.value;
        if (next) writeModel(next);
      });
      var wrap = document.createElement("div");
      wrap.className = "select-wrap";
      wrap.appendChild(select);
      made.control.appendChild(wrap);
      if (state.modelsNote) {
        made.control.appendChild(noteNode(state.modelsNote, ""));
      }
      // The same non-blocking hint as the engine row, next to the picker the
      // user would change: the model is a free choice, not bound to the engine.
      var mismatch = modelEngineMismatch(state.summary.engine || "codex");
      if (mismatch) made.control.appendChild(noteNode(mismatch, ""));
      return made.row;
    }

    function noteNode(text, tone) {
      var note = document.createElement("span");
      note.className = "note";
      if (tone === "error") note.classList.add("is-error");
      if (tone === "ok") note.classList.add("is-ok");
      note.textContent = text;
      return note;
    }

    function keyRow() {
      var copy = t();
      var made = makeRow(copy.apiKey);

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
      made.control.appendChild(status);

      var entry = document.createElement("div");
      entry.className = "key-entry";

      var input = document.createElement("input");
      input.className = "control";
      input.id = "key-input";
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = copy.keyPlaceholder;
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

      var message = state.keyError || state.keyOk || copy.keyHidden;
      var tone = state.keyError ? "error" : (state.keyOk ? "ok" : "");
      var note = noteNode(message, tone);
      note.classList.add("key-note");
      made.control.appendChild(note);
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
      // The single-key Replace row above and this pool are one system: Replace
      // updates the active pool key (or the single saved key); the pool is what
      // rotates when a key is exhausted.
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
    function ruleRow(type, rule, index) {
      var copy = t();
      var row = document.createElement("div");
      row.className = "rule-row";
      var text = document.createElement("span");
      text.className = "rule-text";
      text.textContent = rule;
      var remove = smallButton("rule-" + type + "-" + index, "✕", "is-icon", function () {
        var next = Object.assign({}, state.permissions);
        var list = (state.permissions[type] || []).slice();
        list.splice(index, 1);
        next[type] = list;
        savePermissions(next, "rule-" + type + "-add");
      });
      remove.disabled = !canPermissionsWrite();
      remove.setAttribute("aria-label",
        fill(copy.removeRuleAria, { rule: rule }));
      remove.title = fill(copy.removeRuleAria, { rule: rule });
      row.appendChild(text);
      row.appendChild(remove);
      return row;
    }

    function ruleListRow(title, type, addLabel) {
      var copy = t();
      var made = makeRow(title);
      if (!state.permissionsLoaded) {
        made.control.appendChild(readOnlyValue(
          state.permissionsError || copy.missing,
          { missing: true, title: state.permissionsError }));
        return made.row;
      }
      var list = state.permissions[type] || [];
      var wrap = document.createElement("div");
      wrap.className = "rule-list";
      if (!list.length) {
        wrap.appendChild(noteNode(copy.noRules, ""));
      } else {
        for (var i = 0; i < list.length; i++) {
          wrap.appendChild(ruleRow(type, list[i], i));
        }
      }
      made.control.appendChild(wrap);
      var add = smallButton("rule-" + type + "-add", addLabel, "", function () {
        openDialog({
          kind: "add-rule",
          type: type,
          value: "",
          error: "",
        }, "dialog-rule");
      });
      add.disabled = !canPermissionsWrite();
      made.control.appendChild(add);
      return made.row;
    }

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

    function cliModeRow() {
      var copy = t();
      var made = makeRow(copy.cliDefaultMode);
      if (!state.permissionsLoaded) {
        made.control.appendChild(readOnlyValue(
          state.permissionsError || copy.missing,
          { missing: true, title: state.permissionsError }));
        return made.row;
      }
      var options = [];
      for (var i = 0; i < CLI_PERMISSION_MODES.length; i++) {
        var id = CLI_PERMISSION_MODES[i];
        options.push({ id: id, label: modeLabel(id) || id });
      }
      made.control.appendChild(segmented(
        copy.cliDefaultMode, "cliMode", options,
        state.permissions.defaultMode, writeDefaultMode,
        { canWrite: canPermissionsWrite() }));
      return made.row;
    }

    function allowedFoldersRow() {
      var copy = t();
      var made = makeRow(copy.allowedFolders);
      var wrap = document.createElement("div");
      wrap.className = "rule-list";
      if (!state.foldersLoaded) {
        wrap.appendChild(readOnlyValue(
          state.foldersError || copy.missing,
          { missing: true, title: state.foldersError }));
      } else if (state.foldersError && !state.folders) {
        wrap.appendChild(noteNode(copy.foldersLoadFailed, "error"));
      } else if (!state.folders || !state.folders.length) {
        wrap.appendChild(noteNode(copy.allowedFoldersEmpty, ""));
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
      var add = smallButton("folder-add", copy.chooseFolderGrant, "", function () {
        grantFolder();
      });
      add.disabled = !canFolderWrite();
      made.control.appendChild(add);
      made.control.appendChild(noteNode(copy.allowedFoldersHint, ""));
      made.control.appendChild(noteNode(copy.permissionsHint, ""));
      return made.row;
    }

    function dirRow() {
      var copy = t();
      var made = makeRow(copy.path);
      var line = document.createElement("div");
      line.className = "dir-line";

      var value = readOnlyValue(state.summary.workingDir || copy.missing, {
        missing: !state.summary.workingDir,
        path: true,
        title: state.summary.workingDir,
      });
      state.pathEl = value;

      var choose = document.createElement("button");
      choose.className = "action";
      choose.id = "dir-choose";
      choose.type = "button";
      choose.textContent = copy.chooseFolder;
      choose.disabled = !!state.busy || !canWrite() ||
        typeof (bridge() || {}).chooseFolder !== "function";
      choose.addEventListener("click", function (event) {
        event.preventDefault();
        chooseFolder();
      });

      line.appendChild(value);
      line.appendChild(choose);
      made.control.appendChild(line);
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
    function petSizeRow() {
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

    function pluginInstallRow() {
      var copy = t();
      var made = makeRow(copy.pluginInstall);
      var writable = canPluginWrite();
      var pending = !!state.pluginPending.install;

      made.control.appendChild(segmented(
        copy.pluginInstall, "pluginMode",
        [
          { id: "local", label: copy.pluginInstallLocal },
          { id: "npm", label: copy.pluginInstallNpm },
        ],
        state.pluginInstallMode,
        function (mode) {
          state.pluginInstallMode = mode === "npm" ? "npm" : "local";
          state.pluginInstallError = "";
          state.focusKey = "plugin-mode-" + state.pluginInstallMode;
          render();
        },
        { canWrite: writable && !pending }));

      if (state.pluginInstallMode === "local") {
        var line = document.createElement("div");
        line.className = "inline-line";
        var choose = document.createElement("button");
        choose.className = "action";
        choose.id = "plugin-install-local";
        choose.type = "button";
        choose.textContent = copy.pluginChooseFolder;
        choose.disabled = !writable || pending;
        choose.addEventListener("click", function (event) {
          event.preventDefault();
          installPluginLocal();
        });
        line.appendChild(choose);
        line.appendChild(noteNode(copy.pluginLocalHint, ""));
        made.control.appendChild(line);
      } else {
        var grid = document.createElement("div");
        grid.className = "form-grid";
        var field = document.createElement("label");
        field.className = "form-field";
        var caption = document.createElement("span");
        caption.className = "form-caption";
        caption.textContent = copy.pluginInstallNpm;
        var input = document.createElement("input");
        input.className = "control";
        input.id = "plugin-npm-spec";
        input.type = "text";
        input.spellcheck = false;
        input.autocomplete = "off";
        input.placeholder = copy.pluginNpmPlaceholder;
        input.value = state.pluginNpmSpec;
        input.disabled = !writable || pending;
        input.addEventListener("input", function () {
          state.pluginNpmSpec = input.value;
          state.pluginInstallError = "";
        });
        input.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            installPluginNpm();
          }
        });
        field.appendChild(caption);
        field.appendChild(input);
        grid.appendChild(field);
        made.control.appendChild(grid);

        var npmLine = document.createElement("div");
        npmLine.className = "inline-line";
        var install = document.createElement("button");
        install.className = "action";
        install.id = "plugin-install-npm";
        install.type = "button";
        install.textContent = copy.pluginInstall;
        install.disabled = !writable || pending;
        install.addEventListener("click", function (event) {
          event.preventDefault();
          installPluginNpm();
        });
        npmLine.appendChild(install);
        npmLine.appendChild(noteNode(copy.pluginNpmHint, ""));
        made.control.appendChild(npmLine);
      }
      if (state.pluginInstallError) {
        made.control.appendChild(noteNode(state.pluginInstallError, "error"));
      }
      return made.row;
    }

    function pluginNavRow() {
      var copy = t();
      var made = makeRow(copy.pluginNav);
      var line = document.createElement("div");
      line.className = "inline-line";
      var reload = document.createElement("button");
      reload.className = "action";
      reload.id = "plugin-nav-reload";
      reload.type = "button";
      reload.textContent = copy.pluginNavReload;
      reload.disabled = !canNavWrite() || state.navBusy;
      reload.addEventListener("click", function (event) {
        event.preventDefault();
        queueNavReload();
      });
      line.appendChild(reload);
      line.appendChild(noteNode(state.navNote || copy.pluginNavHint,
        state.navNote ? state.navNoteTone : ""));
      made.control.appendChild(line);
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

    // ── Snippets ─────────────────────────────────────────────────────────────
    function snippetKeyword(value) {
      return typeof value === "string" ? value.replace(/\s+/g, "").trim() : "";
    }

    function snippetPreview(content) {
      return String(content || "").replace(/\s+/g, " ").trim();
    }

    function snippetRefusalText(code, detail) {
      var copy = t();
      if (code === "keyword_empty") return copy.snippetsEmptyKeyword;
      if (code === "keyword_too_long") {
        return fill(copy.snippetsKeywordTooLong, { max: PANEL_SNIPPET_KEYWORD_MAX });
      }
      if (code === "keyword_invalid") return copy.snippetsKeywordInvalid;
      if (code === "keyword_duplicate") return copy.snippetsKeywordDuplicate;
      if (code === "content_empty") return copy.snippetsContentEmpty;
      if (code === "content_too_long") {
        return fill(copy.snippetsContentTooLong, { max: PANEL_SNIPPET_CONTENT_MAX });
      }
      if (code === "limit") return fill(copy.snippetsLimit, { max: PANEL_SNIPPET_LIMIT });
      if (code === "malformed") return copy.snippetsMalformed;
      if (code === "unconfirmed") return copy.snippetsSaveFailed;
      if (detail) return String(detail).slice(0, 200);
      return copy.saveFailed;
    }

    function snippetDraft() {
      var keyword = snippetKeyword(state.snippetKeyword);
      var content = state.snippetContent.trim();
      if (!keyword) return { ok: false, code: "keyword_empty" };
      if (keyword.length > PANEL_SNIPPET_KEYWORD_MAX) {
        return { ok: false, code: "keyword_too_long" };
      }
      if (!PANEL_SNIPPET_KEYWORD_RE.test(keyword)) {
        return { ok: false, code: "keyword_invalid" };
      }
      var existing = snippetBaseList();
      var lower = keyword.toLowerCase();
      for (var i = 0; i < existing.length; i++) {
        var row = existing[i];
        if (row.id === state.snippetEditId) continue;
        if (String(row.keyword).toLowerCase() === lower) {
          return { ok: false, code: "keyword_duplicate" };
        }
      }
      if (!state.snippetEditId && existing.length >= PANEL_SNIPPET_LIMIT) {
        return { ok: false, code: "limit" };
      }
      if (!content) return { ok: false, code: "content_empty" };
      if (content.length > PANEL_SNIPPET_CONTENT_MAX) {
        return { ok: false, code: "content_too_long" };
      }
      return { ok: true, keyword: keyword, content: content };
    }

    function newSnippetId() {
      return "snip-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    }

    function snippetRow(snippet) {
      var copy = t();
      var domId = safeDomId(snippet.id);
      var row = document.createElement("div");
      row.className = "item-row";
      var main = document.createElement("div");
      main.className = "item-main";
      var keyword = document.createElement("div");
      keyword.className = "snippet-keyword";
      keyword.textContent = "::" + snippet.keyword;
      main.appendChild(keyword);
      var preview = document.createElement("div");
      preview.className = "item-meta";
      preview.textContent = snippetPreview(snippet.content);
      preview.title = snippetPreview(snippet.content);
      main.appendChild(preview);
      row.appendChild(main);

      var actions = document.createElement("div");
      actions.className = "item-actions";
      var edit = smallButton("snippet-edit-" + domId, copy.edit, "", function () {
        state.snippetEditId = snippet.id;
        state.snippetKeyword = snippet.keyword;
        state.snippetContent = snippet.content;
        state.snippetFormOpen = false;
        state.focusKey = "snippet-keyword";
        render();
      });
      edit.disabled = !canSnippetWrite();
      actions.appendChild(edit);
      var remove = smallButton("snippet-delete-" + domId, copy.delete, "is-danger", function () {
        openDialog({ kind: "delete-snippet", id: snippet.id, keyword: snippet.keyword, error: "" },
          "dialogConfirm");
      });
      remove.disabled = !canSnippetWrite();
      actions.appendChild(remove);
      row.appendChild(actions);
      return row;
    }

    function snippetFormRow() {
      var copy = t();
      var editing = !!state.snippetEditId;
      var made = makeRow(editing ? copy.snippetsEdit : copy.snippetsAdd);
      // Editable while a save is in flight: the next submit replaces the queued
      // document instead of appending a second write.
      var writable = canSnippetWrite();
      var draft = snippetDraft();
      var typed = state.snippetKeyword.trim().length > 0 || state.snippetContent.trim().length > 0;
      var refusal = !draft.ok && typed ? draft : null;

      var grid = document.createElement("div");
      grid.className = "form-grid";

      var keywordField = document.createElement("label");
      keywordField.className = "form-field";
      var keywordCaption = document.createElement("span");
      keywordCaption.className = "form-caption";
      keywordCaption.textContent = copy.snippetsKeyword;
      var keywordInput = document.createElement("input");
      keywordInput.className = "control";
      keywordInput.id = "snippet-keyword";
      keywordInput.type = "text";
      keywordInput.spellcheck = false;
      keywordInput.autocomplete = "off";
      keywordInput.placeholder = copy.snippetsKeywordPlaceholder;
      keywordInput.value = state.snippetKeyword;
      keywordInput.disabled = !writable;
      keywordInput.addEventListener("input", function () {
        state.snippetKeyword = keywordInput.value;
        state.snippetFormOpen = true;
        // The trigger preview, counter and Save gate are derived from this
        // value, so the row repaints while it is typed.
        state.focusKey = "snippet-keyword";
        render();
      });
      keywordInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          submitSnippet();
        }
      });
      keywordField.appendChild(keywordCaption);
      keywordField.appendChild(keywordInput);
      grid.appendChild(keywordField);

      var trigger = document.createElement("div");
      trigger.className = "trigger-preview";
      trigger.appendChild(noteNode(copy.snippetsTrigger, ""));
      var chip = document.createElement("code");
      var normalized = snippetKeyword(state.snippetKeyword);
      chip.textContent = normalized ? "::" + normalized : "::";
      trigger.appendChild(chip);
      grid.appendChild(trigger);

      var contentField = document.createElement("label");
      contentField.className = "form-field";
      var contentCaption = document.createElement("span");
      contentCaption.className = "form-caption";
      contentCaption.textContent = copy.snippetsContent;
      var contentInput = document.createElement("textarea");
      contentInput.className = "control textarea";
      contentInput.id = "snippet-content";
      contentInput.rows = 3;
      contentInput.spellcheck = false;
      contentInput.placeholder = copy.snippetsContentPlaceholder;
      contentInput.value = state.snippetContent;
      contentInput.disabled = !writable;
      contentInput.addEventListener("input", function () {
        state.snippetContent = contentInput.value;
        state.snippetFormOpen = true;
        state.focusKey = "snippet-content";
        render();
      });
      contentField.appendChild(contentCaption);
      contentField.appendChild(contentInput);
      grid.appendChild(contentField);

      var counter = document.createElement("div");
      counter.className = "form-counter";
      counter.textContent = fill(copy.snippetsContentCounter, {
        count: String(state.snippetContent.trim().length),
        max: String(PANEL_SNIPPET_CONTENT_MAX),
      });
      grid.appendChild(counter);
      made.control.appendChild(grid);

      if (refusal) {
        made.control.appendChild(noteNode(snippetRefusalText(refusal.code), "error"));
      }

      var line = document.createElement("div");
      line.className = "inline-line inline-line--actions";
      // The snippet form's commit + dismiss pair is SAO's compact disc pair.
      var save = document.createElement("button");
      save.className = "sao-circle sao-circle--ok is-compact";
      save.id = "snippet-save";
      save.type = "button";
      save.textContent = "";
      save.setAttribute("aria-label", copy.snippetsSave);
      save.disabled = !writable || !draft.ok;
      // The accessible name stays the verb; the reason a save is refused
      // rides on the title only when there is one.
      save.title = draft.ok ? copy.snippetsSave : copy.snippetsSave + " — " + snippetRefusalText(draft.code);
      save.addEventListener("click", function (event) {
        event.preventDefault();
        submitSnippet();
      });
      var cancel = document.createElement("button");
      cancel.className = "sao-circle sao-circle--cancel is-compact";
      cancel.id = "snippet-cancel";
      cancel.type = "button";
      cancel.textContent = "";
      cancel.setAttribute("aria-label", copy.snippetsCancel);
      cancel.title = copy.snippetsCancel;
      cancel.disabled = !!state.snippetWriting;
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        closeSnippetForm();
      });
      line.appendChild(save);
      line.appendChild(cancel);
      made.control.appendChild(line);
      return made.row;
    }

    function snippetListRow() {
      var copy = t();
      var made = makeRow(copy.snippets);
      if (!state.snippetsLoaded) {
        made.control.appendChild(readOnlyValue(
          state.snippetsError || copy.missing, { missing: true, title: state.snippetsError }));
        return made.row;
      }
      if (state.snippetsError && !state.snippets.length) {
        made.control.appendChild(noteNode(state.snippetsError, "error"));
      }
      var head = document.createElement("div");
      head.className = "snippet-head";
      head.appendChild(noteNode(copy.snippetsHint, ""));
      var count = document.createElement("span");
      count.className = "snippet-count";
      count.textContent = fill(copy.snippetsCount, {
        count: String(state.snippets.length),
        max: String(PANEL_SNIPPET_LIMIT),
      });
      head.appendChild(count);
      made.control.appendChild(head);

      if (state.snippets.length > 6) {
        var search = document.createElement("input");
        search.className = "control";
        search.id = "snippet-search";
        search.type = "text";
        search.spellcheck = false;
        search.placeholder = copy.snippetsSearch;
        search.setAttribute("aria-label", copy.snippetsSearch);
        search.value = state.snippetQuery;
        search.addEventListener("input", function () {
          state.snippetQuery = search.value;
          state.focusKey = "snippet-search";
          render();
        });
        search.addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            state.focusKey = "snippet-search";
            render();
          }
        });
        made.control.appendChild(search);
      }

      var query = state.snippetQuery.trim().toLowerCase();
      var visible = [];
      for (var i = 0; i < state.snippets.length; i++) {
        var row = state.snippets[i];
        if (row.id === state.snippetEditId) continue;
        if (query &&
          String(row.keyword).toLowerCase().indexOf(query) === -1 &&
          String(row.content).toLowerCase().indexOf(query) === -1) continue;
        visible.push(row);
      }

      if (state.snippets.length && !visible.length) {
        made.control.appendChild(noteNode(copy.snippetsNoMatches, ""));
      } else if (!state.snippets.length) {
        made.control.appendChild(noteNode(copy.snippetsNone, ""));
      } else {
        var list = document.createElement("div");
        list.className = "item-list";
        for (var j = 0; j < visible.length; j++) list.appendChild(snippetRow(visible[j]));
        made.control.appendChild(list);
      }

      if (!state.snippetFormOpen && !state.snippetEditId) {
        var add = smallButton("snippet-add", copy.snippetsAdd, "", function () {
          state.snippetFormOpen = true;
          state.snippetEditId = "";
          state.snippetKeyword = "";
          state.snippetContent = "";
          state.focusKey = "snippet-keyword";
          render();
        });
        add.disabled = !canSnippetWrite() ||
          state.snippets.length >= PANEL_SNIPPET_LIMIT;
        made.control.appendChild(add);
      }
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
      if (dlg.kind === "add-rule") {
        if (dlg.type === "deny") return copy.ruleTitleDeny;
        if (dlg.type === "ask") return copy.ruleTitleAsk;
        return copy.ruleTitleAllow;
      }
      if (dlg.kind === "add-dir") return copy.addDirectory;
      if (dlg.kind === "delete-plugin") return copy.pluginUninstallTitle;
      if (dlg.kind === "remove-mcp") return copy.mcpRemoveTitle;
      if (dlg.kind === "delete-snippet") return copy.snippetsDeleteTitle;
      return copy.eyebrow;
    }
    function dialogBodyFor(dlg) {
      var copy = t();
      if (dlg.kind === "delete-key") return fill(copy.deleteKeyBody, { label: dlg.label });
      if (dlg.kind === "remove-folder") return fill(copy.removeFolderBody, { path: dlg.dir });
      if (dlg.kind === "delete-plugin") return fill(copy.pluginUninstallBody, { name: dlg.name });
      if (dlg.kind === "remove-mcp") return fill(copy.mcpRemoveBody, { name: dlg.name });
      if (dlg.kind === "delete-snippet") return fill(copy.snippetsDeleteBody, { keyword: dlg.keyword });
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
        kind === "delete-plugin" || kind === "remove-mcp" ||
        kind === "delete-snippet";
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
      } else if (dlg.kind === "add-rule") {
        dialogFieldsEl.appendChild(dialogField(copy.addRule,
          dialogTextInput("dialog-rule", dlg.value, copy.rulePlaceholder, "text",
            function (value) { dlg.value = value; })));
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
      var cancelLabel = copy.cancel || copy.mcpCancel || copy.snippetsCancel || "Cancel";
      var confirmLabel = dlg.kind === "delete-key"
        || dlg.kind === "delete-plugin" || dlg.kind === "remove-mcp"
        || dlg.kind === "delete-snippet" ? copy.confirmDelete
        : dlg.kind === "remove-folder" ? copy.confirmRemove
          : dlg.kind === "edit-key" ? copy.snippetsSave : copy.add;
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
        dlg.kind === "delete-plugin" || dlg.kind === "remove-mcp" ||
        dlg.kind === "delete-snippet");
      var writable = dlg.kind === "delete-key" || dlg.kind === "edit-key"
        ? canPoolWrite()
        : dlg.kind === "remove-folder" ? canFolderWrite()
          : dlg.kind === "delete-plugin" ? canPluginWrite()
            : dlg.kind === "remove-mcp" ? canMcpWrite()
              : dlg.kind === "delete-snippet" ? canSnippetWrite()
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
      else if (dlg.kind === "add-rule") confirmAddRule(dlg);
      else if (dlg.kind === "add-dir") confirmAddDir(dlg);
      else if (dlg.kind === "remove-folder") confirmRemoveFolder(dlg);
      else if (dlg.kind === "delete-plugin") confirmDeletePlugin(dlg);
      else if (dlg.kind === "remove-mcp") confirmRemoveMcp(dlg);
      else if (dlg.kind === "delete-snippet") confirmDeleteSnippet(dlg);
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

    function writeDefaultMode(mode) {
      if (CLI_PERMISSION_MODES.indexOf(mode) === -1 || !canPermissionsWrite()) return;
      var next = Object.assign({}, state.permissions);
      next.defaultMode = mode;
      savePermissions(next, "cliMode-" + mode);
    }

    function confirmAddRule(dlg) {
      var copy = t();
      var rule = String(dlg.value || "").trim();
      if (!rule) {
        dlg.error = copy.ruleInvalid;
        render();
        return;
      }
      if (rule.length > 400 || /[\u0000-\u001F\u007F]/.test(rule)) {
        dlg.error = copy.ruleInvalid;
        render();
        return;
      }
      var list = state.permissions[dlg.type] || [];
      if (list.indexOf(rule) !== -1) {
        dlg.error = copy.ruleExists;
        render();
        return;
      }
      var next = Object.assign({}, state.permissions);
      next[dlg.type] = list.concat([rule]);
      savePermissions(next, "rule-" + dlg.type + "-add", function (result) {
        if (result && result.ok === true) {
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "rule-" + dlg.type + "-add";
            state.dialogReturn = "";
          }
        } else {
          dlg.error = permissionsErrorText(result);
        }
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

    function grantFolder() {
      if (!canFolderWrite()) return;
      state.focusKey = "folder-add";
      enqueueOp("folder", "folder:grant", function () {
        return call("grantAllowedFolder", []);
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
      enqueueOp("folder", "folder:forget:" + dlg.dir, function () {
        return call("forgetAllowedFolder", [dlg.dir]);
      }, function (result) {
        if (result && result.ok === true) {
          applyFolderAnswer(result);
          if (state.dialog === dlg) {
            state.dialog = null;
            state.focusKey = "folder-add";
            state.dialogReturn = "";
          }
          setNote(result.forgotten ? copy.folderRemoved : copy.folderNotRemoved,
            result.forgotten ? "ok" : "error");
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

    function panelNpmSpecOk(spec) {
      if (!spec || spec.length > 214) return false;
      if (/^[A-Za-z]:[\\/]/.test(spec) || /^(?:\\\\|\/\/)/.test(spec) ||
        spec.charAt(0) === "/" || spec.charAt(0) === "~") return false;
      if (spec.charAt(0) === "-" || spec.indexOf("..") !== -1 || /\s/.test(spec)) return false;
      if (!PANEL_NPM_ALLOWED_RE.test(spec)) return false;
      return PANEL_NPM_SPEC_RE.test(spec);
    }

    function npmReasonText(result) {
      var copy = t();
      if (result && result.reason === "invalid_package_name") return copy.pluginNpmInvalid;
      if (result && result.reason === "npm_not_found") return copy.pluginNpmReasonNpm;
      if (result && result.reason === "manifest_missing") return copy.pluginNpmReasonManifest;
      if (result && result.reason === "install_failed") return copy.pluginNpmReasonFailed;
      return result && result.detail ? String(result.detail).slice(0, 200) : copy.pluginNpmFailed;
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

    function installPluginNpm() {
      var copy = t();
      if (!canPluginWrite() || state.pluginPending.install) return;
      var spec = state.pluginNpmSpec.trim();
      if (!panelNpmSpecOk(spec)) {
        state.pluginInstallError = copy.pluginNpmInvalid;
        state.focusKey = "plugin-npm-spec";
        render();
        return;
      }
      state.pluginPending.install = true;
      state.pluginInstallError = "";
      enqueueOp("plugins", "plugins:install:npm", function () {
        return call("pluginInstallNpm", [spec]);
      }, function (result) {
        delete state.pluginPending.install;
        if (result && result.ok === true && result.result && result.result.ok) {
          applyPlugins(result.plugins);
          if (result.confirmed) {
            state.pluginNpmSpec = "";
            state.pluginInstallError = "";
            setNote(fill(copy.pluginNpmOk, { name: result.result.pluginName }), "ok");
            queueNavReload();
          } else {
            state.pluginInstallError = copy.pluginNpmFailed;
            setNote(copy.pluginNpmFailed, "error");
          }
        } else if (result && result.ok === true) {
          applyPlugins(result.plugins);
          state.pluginInstallError = fill(copy.pluginNpmRefused, {
            reason: npmReasonText(result.result),
          });
          setNote(state.pluginInstallError, "error");
        } else {
          state.pluginInstallError = pluginErrorText(result);
          setNote(state.pluginInstallError, "error");
          if (result && Array.isArray(result.plugins)) applyPlugins(result.plugins);
          else loadPlugins();
        }
        state.focusKey = "plugin-install-npm";
        render();
      });
      render();
    }

    function installPluginLocal() {
      var copy = t();
      if (!canPluginWrite() || state.pluginPending.install) return;
      state.pluginPending.install = true;
      state.pluginInstallError = "";
      enqueueOp("plugins", "plugins:install:local", function () {
        return call("pluginInstallLocal", []);
      }, function (result) {
        delete state.pluginPending.install;
        if (result && result.ok === true && result.cancelled === true) {
          state.pluginInstallError = copy.pluginLocalCancelled;
          setNote("", "");
        } else if (result && result.ok === true && result.confirmed === true) {
          applyPlugins(result.plugins);
          state.pluginInstallError = "";
          setNote(copy.pluginLocalOk, "ok");
          queueNavReload();
        } else {
          state.pluginInstallError = result && typeof result.error === "string" && result.error
            ? result.error.slice(0, 200) : copy.pluginLocalFailed;
          setNote(state.pluginInstallError, "error");
          if (result && Array.isArray(result.plugins)) applyPlugins(result.plugins);
          else loadPlugins();
        }
        state.focusKey = "plugin-install-local";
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
          queueNavReload();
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

    function navChangedCount(before, after) {
      var beforeMap = Object.create(null);
      var afterMap = Object.create(null);
      var i;
      for (i = 0; i < before.length; i++) beforeMap[before[i].id] = before[i].dirPath;
      for (i = 0; i < after.length; i++) afterMap[after[i].id] = after[i].dirPath;
      var changed = 0;
      for (i = 0; i < after.length; i++) {
        var id = after[i].id;
        if (!(id in beforeMap)) changed++;
        else if (after[i].dirPath && beforeMap[id] && after[i].dirPath !== beforeMap[id]) changed++;
      }
      for (var key in beforeMap) {
        if (!(key in afterMap)) changed++;
      }
      return changed;
    }

    function queueNavReload() {
      var copy = t();
      if (!canNavWrite() || state.navBusy) return;
      state.navBusy = true;
      enqueueOp("plugins", "plugins:nav", function () {
        return call("pluginNavList", []).then(function (beforeAnswer) {
          var before = beforeAnswer && beforeAnswer.ok === true
            ? normalizeNavPlugins(beforeAnswer.plugins) : [];
          return call("pluginNavReload", []).then(function (afterAnswer) {
            return { before: before, afterAnswer: afterAnswer };
          });
        });
      }, function (result) {
        state.navBusy = false;
        if (result && result.afterAnswer && result.afterAnswer.ok === true) {
          var after = normalizeNavPlugins(result.afterAnswer.plugins);
          state.navPlugins = after;
          if (!after.length) {
            state.navNote = copy.pluginNavNone;
            state.navNoteTone = "";
          } else {
            var changed = navChangedCount(result.before, after);
            state.navNote = changed
              ? fill(copy.pluginNavChanged, { changed: changed, count: after.length })
              : fill(copy.pluginNavUnchanged, { count: after.length });
            state.navNoteTone = changed ? "ok" : "";
          }
        } else {
          state.navNote = copy.pluginNavFailed;
          state.navNoteTone = "error";
        }
        state.focusKey = "plugin-nav-reload";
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

    // ── Snippet actions ──────────────────────────────────────────────────────
    function applySnippets(raw) {
      state.snippets = normalizeSnippets(raw);
      state.snippetsLoaded = true;
      state.snippetsError = "";
    }

    function loadSnippetsList() {
      if (!canSnippetRead()) return;
      call("loadSnippets", []).then(function (result) {
        if (state.closing) return;
        if (result && result.ok === true) {
          applySnippets(result.snippets);
        } else {
          state.snippets = [];
          state.snippetsLoaded = true;
          state.snippetsError = result && result.code === "malformed"
            ? t().snippetsMalformed
            : (result && result.error ? String(result.error).slice(0, 200) : t().snippetsLoadFailed);
        }
        render();
      }).catch(function (err) {
        if (state.closing) return;
        state.snippets = [];
        state.snippetsLoaded = true;
        state.snippetsError = errorText(err) || t().snippetsLoadFailed;
        render();
      });
    }

    function resetSnippetForm() {
      state.snippetFormOpen = false;
      state.snippetEditId = "";
      state.snippetKeyword = "";
      state.snippetContent = "";
    }

    function closeSnippetForm() {
      resetSnippetForm();
      state.focusKey = "snippet-add";
      render();
    }

    // The latest intended document: while a write is in flight, later edits
    // build on the queued intent rather than on the not-yet-confirmed store.
    function snippetBaseList() {
      return Array.isArray(state.snippetWriteDoc) ? state.snippetWriteDoc : state.snippets;
    }

    function finishSnippetAction(action, dlg) {
      var copy = t();
      if (dlg) {
        if (state.dialog === dlg) {
          state.dialog = null;
          state.dialogReturn = "";
        }
        state.focusKey = "snippet-add";
      } else {
        resetSnippetForm();
        state.focusKey = "snippet-add";
      }
      setNote(action === "added" ? copy.snippetsAdded
        : action === "updated" ? copy.snippetsUpdated : copy.snippetsDeleted, "ok");
    }

    function startSnippetWrite(next, action, dlg) {
      state.snippetWriting = true;
      state.snippetQueued = null;
      enqueueOp("snippets", "snippets:save", function () {
        return call("saveSnippets", [next]);
      }, function (result) {
        state.snippetWriting = false;
        var ok = result && result.ok === true && Array.isArray(result.snippets);
        if (ok) {
          applySnippets(result.snippets);
        } else {
          var message = snippetRefusalText(result && result.code ? result.code : "",
            result && result.error);
          setNote(message, "error");
          if (dlg) dlg.error = message;
          if (result && Array.isArray(result.snippets)) applySnippets(result.snippets);
          else loadSnippetsList();
        }
        // A burst becomes at most one extra write: the last queued document
        // replaces every intermediate one.
        var queued = state.snippetQueued;
        state.snippetQueued = null;
        if (queued) {
          startSnippetWrite(queued.list, queued.action, queued.dlg);
          return;
        }
        state.snippetPending = false;
        state.snippetWriteDoc = null;
        if (ok) finishSnippetAction(action, dlg);
        render();
      });
      render();
    }

    function saveSnippetList(next, action, dlg) {
      if (!canSnippetWrite()) return;
      state.snippetWriteDoc = next;
      state.snippetPending = true;
      if (state.snippetWriting) {
        state.snippetQueued = { list: next, action: action, dlg: dlg };
        render();
        return;
      }
      startSnippetWrite(next, action, dlg);
    }

    function submitSnippet() {
      if (!canSnippetWrite()) return;
      var draft = snippetDraft();
      if (!draft.ok) {
        setNote(snippetRefusalText(draft.code), "error");
        state.focusKey = "snippet-keyword";
        render();
        return;
      }
      var base = snippetBaseList();
      var editingId = state.snippetEditId;
      if (editingId) {
        var found = false;
        var next = [];
        for (var i = 0; i < base.length; i++) {
          var row = base[i];
          if (row.id === editingId) {
            found = true;
            next.push(Object.assign({}, row, {
              keyword: draft.keyword,
              content: draft.content,
            }));
          } else {
            next.push(row);
          }
        }
        // The row can vanish only through an outside write; closing is more
        // honest than reporting a save into nothing.
        if (!found) {
          resetSnippetForm();
          state.snippetWriteDoc = null;
          render();
          return;
        }
        saveSnippetList(next, "updated", null);
      } else {
        saveSnippetList(base.concat([{
          id: newSnippetId(),
          keyword: draft.keyword,
          content: draft.content,
        }]), "added", null);
      }
    }

    function confirmDeleteSnippet(dlg) {
      var copy = t();
      if (!canSnippetWrite()) return;
      var base = snippetBaseList();
      var next = [];
      for (var i = 0; i < base.length; i++) {
        if (base[i].id !== dlg.id) next.push(base[i]);
      }
      if (next.length === base.length) {
        dlg.error = copy.snippetsSaveFailed;
        render();
        return;
      }
      saveSnippetList(next, "deleted", dlg);
    }

    // A compact index for a panel that has outgrown one screen. It is part of
    // the body, sticky at the top of the scroll lane, so the header and footer
    // stay fixed and the rows still scroll beneath it.
    function jumpBar(defs) {
      var copy = t();
      var bar = document.createElement("div");
      bar.className = "jump";
      bar.setAttribute("role", "navigation");
      bar.setAttribute("aria-label", copy.sectionIndex);
      for (var i = 0; i < defs.length; i++) {
        (function (index) {
          var chip = document.createElement("button");
          chip.className = "jump-chip";
          chip.id = "jump-" + index;
          chip.type = "button";
          chip.textContent = copy[defs[index].navKey] || String(index + 1);
          chip.addEventListener("click", function (event) {
            event.preventDefault();
            jumpTo(index);
          });
          bar.appendChild(chip);
        })(i);
      }
      return bar;
    }

    function jumpTo(index) {
      var el = sh.getElementById("settings-section-" + index);
      if (!el || !bodyEl) return;
      var bar = sh.querySelector(".jump");
      var pad = bar ? bar.getBoundingClientRect().height + 6 : 0;
      var top = el.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top +
        bodyEl.scrollTop - pad;
      bodyEl.scrollTop = Math.max(0, top);
      state.focusKey = "jump-" + index;
      restoreFocus();
    }

    function render() {
      var copy = t();
      // A background repaint (models arriving) must not drop the control the
      // user is in. Capture its id before the subtree is replaced.
      var active = sh.activeElement;
      var activeId = active && active.id &&
        (active.tagName === "INPUT" || active.tagName === "SELECT" ||
          active.tagName === "BUTTON" || active.tagName === "TEXTAREA")
        ? active.id : "";
      sectionsEl.textContent = "";
      state.pathEl = null;

      var defs = [
        {
          navKey: "navEngine", title: copy.engineModel,
          rows: [engineRow()].concat(engineConfigRows(), [modelRow(), keyRow()]),
        },
        { navKey: "navPool", title: copy.keyPool, rows: [poolListRow(), poolAddRow()] },
        { navKey: "navFolder", title: copy.workingDir, rows: [dirRow()] },
        {
          navKey: "navBehavior", title: copy.behavior, rows: [
            textSizeRow(),
            permissionRow(),
            boolSwitchRow(copy.completionSound, "notifySound", state.summary.notifySound,
              writeAppBool("notifySound", "notifySound", "notifySound"), canPrefWrite()),
            boolSwitchRow(copy.desktopNotifications, "desktopNotifications",
              state.summary.desktopNotifications,
              writeAppBool("desktopNotifications", "desktopNotifications", "desktopNotifications"),
              canPrefWrite()),
          ],
        },
        {
          navKey: "navPermissions", title: copy.permissionsFolders, rows: [
            cliModeRow(),
            ruleListRow(copy.allowRules, "allow", copy.addRule),
            ruleListRow(copy.denyRules, "deny", copy.addRule),
            ruleListRow(copy.askRules, "ask", copy.addRule),
            dirListRow(),
            allowedFoldersRow(),
          ],
        },
        {
          navKey: "navPet", title: copy.pet, rows: [
            petSizeRow(),
            petSoundRow(),
            dndRow(),
            boolSwitchRow(copy.launchAtLogin, "launchAtLogin", state.summary.launchAtLogin,
              writePetBool("openAtLogin", "launchAtLogin", "launchAtLogin"), canPetPrefWrite()),
            petSettingsRow(),
          ],
        },
        { navKey: "navOrg", title: copy.organisation, rows: [organisationRow()] },
        { navKey: "navAppearance", title: copy.appearanceLanguage, rows: [themeRow(), languageRow()] },
        {
          navKey: "navPlugins", title: copy.plugins,
          rows: [pluginListRow(), pluginInstallRow(), pluginNavRow()],
        },
        {
          navKey: "navMcp", title: copy.mcp,
          rows: state.mcpAddOpen
            ? [mcpConfigRow(), mcpListRow(), mcpAddRow(), mcpReloadRow()]
            : [mcpConfigRow(), mcpListRow(), mcpReloadRow()],
        },
        {
          navKey: "navSnippets", title: copy.snippets,
          rows: state.snippetFormOpen || state.snippetEditId
            ? [snippetFormRow(), snippetListRow()]
            : [snippetListRow()],
        },
        { navKey: "navShortcuts", title: copy.shortcuts, rows: [shortcutRow()] },
        { navKey: "navVersion", title: copy.version, rows: [versionRow()] },
      ];

      sectionsEl.appendChild(jumpBar(defs));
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
    function writeEngine(id) {
      if (state.busy || ENGINE_IDS.indexOf(id) === -1 || !canWrite()) return;
      state.busy = "engine";
      setNote("", "");
      call("setEngine", [id]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
        } else {
          state.summary.engine = id;
          state.engineDraftFor = "";
          state.focusKey = "engine-select";
          setNote(t().engineSaved, "ok");
        }
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function writeEngineKey(id, clear) {
      if (state.busy || !canWrite()) return;
      var copy = t();
      var draft = clear === true ? "" : state.engineKeyDraft;
      if (clear !== true && !String(draft || "").trim()) {
        setNote(copy.engineKeyRequired, "error");
        return;
      }
      state.busy = "engine-key";
      setNote("", "");
      call("setEngineKey", [id, draft]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(result && result.code === "invalid_key"
            ? copy.keyInvalid : copy.saveFailed, "error");
        } else {
          if (!state.summary.engineKeys) state.summary.engineKeys = {};
          state.summary.engineKeys[id] = result.hasKey === true;
          state.engineKeyDraft = "";
          state.focusKey = "engine-key-" + id;
          setNote(clear === true ? copy.engineKeyCleared : copy.engineKeySaved, "ok");
        }
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function writeEngineConfig(id) {
      if (state.busy || !canWrite()) return;
      var copy = t();
      state.busy = "engine-config";
      setNote("", "");
      call("setEngineConfig", [id, state.engineBaseUrlDraft, state.engineModelDraft]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(copy.engineConfigInvalid, "error");
        } else {
          if (!state.summary.engineConfig) state.summary.engineConfig = {};
          state.summary.engineConfig[id] = {
            baseUrl: result.baseUrl || "",
            model: result.model || "",
          };
          state.focusKey = "engine-config-save-" + id;
          setNote(copy.engineSaved, "ok");
        }
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

    function writeModel(modelId) {
      if (state.busy || !modelId) return;
      state.busy = "model";
      setNote("", "");
      call("setModel", [modelId]).then(function (result) {
        state.busy = "";
        if (!result || result.ok !== true) {
          setNote(t().saveFailed, "error");
        } else {
          state.summary.model = textValue(result.model) || modelId;
          setNote(t().saved, "ok");
        }
        state.focusKey = "model-select";
        render();
      }).catch(function (err) {
        state.busy = "";
        setNote(errorText(err), "error");
        render();
      });
    }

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

    // ── Model list ───────────────────────────────────────────────────────────
    function loadModels() {
      var apiObject = bridge();
      if (!apiObject || typeof apiObject.listModels !== "function") return;
      state.modelsNote = "";
      var cwd = state.summary.workingDir || "";
      call("listModels", [cwd]).then(function (rows) {
        if (state.closing) return;
        state.models = normalizeModels(rows);
        if (!state.models.length) state.modelsNote = t().modelsFailed;
        render();
      }).catch(function () {
        if (state.closing) return;
        state.models = [];
        state.modelsNote = t().modelsFailed;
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
      if (!apiObject || typeof apiObject.getAllowedFolders !== "function") return;
      call("getAllowedFolders", []).then(function (result) {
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
      state.models = [];
      state.modelsNote = "";
      state.keyDraft = "";
      state.keyError = "";
      state.keyOk = "";
      state.engineKeyDraft = "";
      state.engineBaseUrlDraft = "";
      state.engineModelDraft = "";
      state.engineDraftFor = "";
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
      state.pluginInstallMode = "local";
      state.pluginNpmSpec = "";
      state.pluginInstallError = "";
      state.navPlugins = [];
      state.navNote = "";
      state.navNoteTone = "";
      state.navBusy = false;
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
      state.snippets = [];
      state.snippetsLoaded = false;
      state.snippetsError = "";
      state.snippetFormOpen = false;
      state.snippetEditId = "";
      state.snippetKeyword = "";
      state.snippetContent = "";
      state.snippetQuery = "";
      state.snippetPending = false;
      state.snippetWriteDoc = null;
      state.snippetWriting = false;
      state.snippetQueued = null;
      state.dialog = null;
      state.dialogReturn = "";
      setNote("", "");
      state.failed = false;
      // A reload replaces the confirmed state; do not let an in-flight control
      // roll back to a value from the previous snapshot.
      pendingWrites = Object.create(null);
      render();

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
        if (state.closing) return;
        state.summary = normalize(raw);
        state.failed = false;
        render();
        loadModels();
        loadPool();
        loadPermissions();
        loadFolders();
        loadPlugins();
        loadMcp();
        loadMcpRuntime();
        loadSnippetsList();
      }).catch(function () {
        if (state.closing) return;
        state.summary = emptySummary();
        state.failed = true;
        render();
      });
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostApi.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var hidden = bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0;
        hostApi.reportHeight(Math.ceil(rect.height + hidden));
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
    };
  }

  window.PetSettingsPanel = {
    available: true,
    mount: mount,
  };
})();
