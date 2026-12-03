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
      <div class="dialog" id="dialog" role="dialog" aria-modal="true"
           aria-labelledby="dialogTitle" tabindex="-1">
        <h4 class="dialog-title" id="dialogTitle"></h4>
        <p class="dialog-body" id="dialogBody"></p>
        <div class="dialog-fields" id="dialogFields"></div>
        <div class="dialog-error" id="dialogError" role="alert" hidden></div>
        <div class="dialog-actions">
          <button class="action" id="dialogCancel" type="button">Cancel</button>
          <button class="action danger" id="dialogConfirm" type="button">Confirm</button>
        </div>
      </div>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote" aria-live="polite"></span>
      <button class="ghost" id="openAipaBtn" type="button">More settings in AIPA</button>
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
      workingDir: "Working directory",
      path: "Path",
      appearanceLanguage: "Appearance & language",
      theme: "Theme",
      language: "Language",
      version: "Version",
      appVersion: "App version",
      missing: "—",
      moreNote: "Everything else lives in AIPA",
      openSettings: "More settings in AIPA",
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
      workingDir: "工作目录",
      path: "路径",
      appearanceLanguage: "外观与语言",
      theme: "主题",
      language: "语言",
      version: "版本",
      appVersion: "应用版本",
      missing: "—",
      moreNote: "其余设置请在 AIPA 中调整",
      openSettings: "更多设置请在 AIPA 中调整",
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
      workingDir: "작업 폴더",
      path: "경로",
      appearanceLanguage: "모양 및 언어",
      theme: "테마",
      language: "언어",
      version: "버전",
      appVersion: "앱 버전",
      missing: "—",
      moreNote: "나머지 설정은 AIPA에 있습니다",
      openSettings: "AIPA에서 더 많은 설정",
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
    },
  };

  // The same ids the app writes. Theme order mirrors THEMES in
  // settingsConstants.ts; language offers the two languages the app ships.
  var THEMES = ["system", "vscode", "light"];
  var LANGUAGES = ["en", "zh-CN"];
  // The ids SettingsAdvanced.tsx writes; anything else is shown as missing.
  var PERMISSION_MODES = [
    "default", "acceptEdits", "dontAsk", "plan", "bypassPermissions",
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
    sh.innerHTML = '<link rel="stylesheet" href="pet-settings-panel.css">' + TEMPLATE;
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
    var openAipaBtn = sh.getElementById("openAipaBtn");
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
      // One in-panel dialog at a time (no native prompt/confirm).
      dialog: null,
      dialogReturn: "",
    };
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
        fontSize: 0,
        permissionMode: "",
        notifySound: null,
        desktopNotifications: null,
        petSize: "",
        petSoundMuted: null,
        petDoNotDisturb: null,
        launchAtLogin: null,
      };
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
        engine: textValue(source.engine),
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
    // the surface page owns `load`/`openInMain`, while the write bridge is the
    // same one the menu exposes. A missing bridge degrades to a read-only
    // summary rather than throwing.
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
      openAipaBtn.textContent = copy.openSettings;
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

    function engineRow() {
      var copy = t();
      var made = makeRow(copy.engine);
      var value = state.summary.engine || copy.missing;
      made.control.appendChild(readOnlyValue(value, { missing: !state.summary.engine }));
      return made.row;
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
      return copy.eyebrow;
    }
    function dialogBodyFor(dlg) {
      var copy = t();
      if (dlg.kind === "delete-key") return fill(copy.deleteKeyBody, { label: dlg.label });
      if (dlg.kind === "remove-folder") return fill(copy.removeFolderBody, { path: dlg.dir });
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

    function renderDialog() {
      var copy = t();
      var dlg = state.dialog;
      if (!dlg) {
        scrimEl.hidden = true;
        return;
      }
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
      dialogCancelEl.textContent = copy.cancel;
      dialogConfirmEl.textContent = dlg.kind === "delete-key" ? copy.confirmDelete
        : dlg.kind === "remove-folder" ? copy.confirmRemove
          : dlg.kind === "edit-key" ? copy.save : copy.add;
      dialogConfirmEl.classList.toggle("is-danger",
        dlg.kind === "delete-key" || dlg.kind === "remove-folder");
      var writable = dlg.kind === "delete-key" || dlg.kind === "edit-key"
        ? canPoolWrite()
        : dlg.kind === "remove-folder" ? canFolderWrite() : canPermissionsWrite();
      dialogConfirmEl.disabled = !writable;
    }

    function openDialog(next, focusId) {
      var active = sh.activeElement;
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
      render();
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

    function render() {
      var copy = t();
      // A background repaint (models arriving) must not drop the control the
      // user is in. Capture its id before the subtree is replaced.
      var active = sh.activeElement;
      var activeId = active && active.id &&
        (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "BUTTON")
        ? active.id : "";
      sectionsEl.textContent = "";
      state.pathEl = null;

      appendSection(copy.engineModel, [engineRow(), modelRow(), keyRow()], 0);
      appendSection(copy.keyPool, [
        poolListRow(),
        poolAddRow(),
      ], 1);
      appendSection(copy.workingDir, [dirRow()], 2);
      appendSection(copy.behavior, [
        textSizeRow(),
        permissionRow(),
        boolSwitchRow(copy.completionSound, "notifySound", state.summary.notifySound,
          writeAppBool("notifySound", "notifySound", "notifySound"), canPrefWrite()),
        boolSwitchRow(copy.desktopNotifications, "desktopNotifications",
          state.summary.desktopNotifications,
          writeAppBool("desktopNotifications", "desktopNotifications", "desktopNotifications"),
          canPrefWrite()),
      ], 3);
      appendSection(copy.permissionsFolders, [
        cliModeRow(),
        ruleListRow(copy.allowRules, "allow", copy.addRule),
        ruleListRow(copy.denyRules, "deny", copy.addRule),
        ruleListRow(copy.askRules, "ask", copy.addRule),
        dirListRow(),
        allowedFoldersRow(),
      ], 4);
      appendSection(copy.pet, [
        petSizeRow(),
        petSoundRow(),
        dndRow(),
        boolSwitchRow(copy.launchAtLogin, "launchAtLogin", state.summary.launchAtLogin,
          writePetBool("openAtLogin", "launchAtLogin", "launchAtLogin"), canPetPrefWrite()),
        petSettingsRow(),
      ], 5);
      appendSection(copy.appearanceLanguage, [themeRow(), languageRow()], 6);
      appendSection(copy.shortcuts, [shortcutRow()], 7);
      appendSection(copy.version, [versionRow()], 8);

      renderDialog();
      paintChrome(9);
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
    openAipaBtn.addEventListener("click", function (event) {
      event.preventDefault();
      if (hostApi && typeof hostApi.openInMain === "function") hostApi.openInMain();
    });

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
