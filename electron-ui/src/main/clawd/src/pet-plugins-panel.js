/**
 * pet-plugins-panel.js — the Plugin Center, hosted in its own pet surface.
 *
 * One group: every valid entry from `plugin:nav:list`. Each row names the
 * plugin in the panel's language, prints its version and source, and offers
 * the gestures the centre exists for: open it in its own window, pin it to the
 * desktop as a widget, or reveal its folder. A retired plugin id
 * (`welcome-dashboard`, the old nested hub) is filtered in main, so it can
 * never appear here even if an old copy is still on disk.
 *
 * Below the installed list live the two actions the centre is for:
 *
 *   New tool   Scaffolds `~/.aipa/plugins/<id>/` with a plugin.json, a starter
 *              index.html that already speaks the `aipa:invoke` bridge, and a
 *              README. The id is validated here for immediate feedback and
 *              again in main, which is the authority on uniqueness and on
 *              never overwriting an existing folder. A successful create
 *              returns the fresh list; the panel adopts it and opens the new
 *              plugin.
 *   Guide      A collapsible reference read out of the code: folder layout and
 *              manifest fields, the `aipa:invoke` method table and its
 *              permission gate, the `aipa-plugin:` sandbox and its CSP, the
 *              theme handshake, how to reload, and how updates work. Notes is
 *              the smallest example, Work Calendar the larger one.
 *
 * Both live in this window — the guide is not a second surface. The panel is a
 * 550px lane, so the guide is a stack of short sections, not a wide table.
 *
 * The list is refreshed on the `pet-plugin-nav-updated` push (main broadcasts
 * it after a rescan) and every time the window regains focus. An invalid
 * plugin is shown with its error and no actions — an unreadable manifest is
 * still worth naming. An empty directory says so and says where plugins go.
 *
 * Dragging a row out of the window is the pointer gesture: `dragstart` records
 * the plugin, `dragend` carries the screen point of the drop, and main clamps
 * it to the work area before creating the widget. The Pin button is the
 * keyboard/accessible path to the same action. A plugin that already has a
 * widget is never duplicated: `widgets:create` focuses the existing one and
 * says so.
 *
 * The bridge is narrow: `pluginsCenterAPI` can only list, reload, open,
 * create, and reveal a plugin's folder; `widgetsAPI` can only list, create,
 * update, remove and restore the widgets main already validates.
 */
(function () {
  "use strict";

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1">
    <header class="head">
      <span class="eyebrow" id="eyebrow">PLUGIN CENTER</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0</span>
      <span class="spacer"></span>
      <button class="refresh" id="refreshBtn" type="button">Refresh</button>
    </header>
    <div class="body" id="body">
      <section class="group" id="pluginsGroup">
        <div class="group-head">
          <span class="group-title" id="pluginsTitle">Plugins</span>
          <span class="group-count" id="pluginsCount"></span>
        </div>
        <p class="group-copy" id="pluginsCopy"></p>
        <div class="rows" id="pluginRows"></div>
        <div class="empty" id="pluginsEmpty" hidden></div>
      </section>

      <section class="group actions-group" id="newToolGroup">
        <div class="group-head">
          <span class="group-title" id="newToolTitle">New tool</span>
        </div>
        <p class="group-copy" id="newToolCopy"></p>
        <div class="new-tool" id="newToolForm">
          <label class="field">
            <span class="field-label" id="newToolIdLabel">Folder id</span>
            <input class="input" id="newToolId" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="40" placeholder="my-tool" />
          </label>
          <label class="field">
            <span class="field-label" id="newToolNameLabel">Display name</span>
            <input class="input" id="newToolName" type="text" autocomplete="off" maxlength="60" placeholder="My tool" />
          </label>
          <button class="act primary" id="createBtn" type="button">Create</button>
        </div>
        <p class="field-hint" id="newToolHint"></p>
      </section>

      <section class="group guide-group" id="guideGroup">
        <button class="guide-toggle" id="guideToggle" type="button" aria-expanded="false" aria-controls="guideBody">
          <span class="group-title" id="guideTitle">Development guide</span>
          <span class="guide-chevron" aria-hidden="true">▸</span>
        </button>
        <div class="guide-body" id="guideBody" hidden></div>
      </section>
    </div>
    <footer class="foot">
      <span class="foot-note" id="notice" aria-live="polite"></span>
      <span class="foot-hint" id="footHint"></span>
    </footer>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "PLUGIN CENTER",
      refresh: "Refresh",
      pluginsTitle: "Plugins",
      pluginsCopy: "Installed add-ons. Open one in its own window, pin it to the desktop, or reveal its folder to edit the source.",
      open: "Open",
      folder: "Folder",
      pin: "Pin to desktop",
      pinned: "On desktop",
      invalid: "Invalid",
      sourceGlobal: "Global",
      sourceWorkspace: "Workspace",
      version: "v{version}",
      noVersion: "No version",
      emptyTitle: "No plugins installed",
      emptyHint: "Create one here, or put a plugin folder with a plugin.json in ~/.aipa/plugins, then press Refresh.",
      loadFailed: "Could not read the plugin list",
      retry: "Retry",
      pinnedNow: "Pinned to the desktop.",
      pinnedExisting: "Already on the desktop — brought it to the front.",
      pinnedDefault: "Pinned at the default position (the drop point was outside the window).",
      pinFailed: "Could not pin {name}.",
      openedFailed: "Could not open {name}.",
      folderFailed: "Could not open the folder for {name}.",
      countOne: "{n} plugin",
      countMany: "{n} plugins",
      invalidNote: "Fix the manifest or remove the folder, then Refresh.",
      footHint: "Drag a row out, or use Pin · Esc closes",
      widgetList: "{n} on desktop",
      notBridge: "This surface is missing its bridge.",
      // New tool
      newToolTitle: "New tool",
      newToolCopy: "Make your own tool. This creates ~/.aipa/plugins/<id>/ with a plugin.json, a starter index.html that already talks to AIPA, and a README.",
      newToolIdLabel: "Folder id",
      newToolNameLabel: "Display name",
      create: "Create",
      creating: "Creating…",
      createHint: "Lowercase letters, digits and single dashes; starts with a letter. The id is also the folder name and cannot be changed later.",
      created: "Created {name}.",
      createInvalid: "Use lowercase letters, digits and single dashes, starting with a letter.",
      createReserved: "That name is reserved by the operating system.",
      createExists: "A plugin with that id already exists.",
      createFailed: "Could not create the plugin.",
      dialogTitle: "Create a new tool",
      dialogBody: "This will create the folder ~/.aipa/plugins/{id}/ with plugin.json, index.html and README.md.",
      dialogCancel: "Cancel",
      dialogConfirm: "Create",
      // Guide
      guideTitle: "Development guide",
      guideIntro: "A plugin is a folder of plain HTML, CSS and JavaScript. There is no build step — save the files and press Refresh.",
      guideLayoutTitle: "Folder layout",
      guideLayout: "plugin.json is the manifest. main points at the entry page (index.html). Any other file is served from the same folder, so a plugin can split into CSS and JS files.",
      guideManifestTitle: "plugin.json",
      guideManifest: "id is the plugin's stable identity: it names the folder, the storage origin and the URL host. Its shape also derives a category unless one is declared (tool by default; a .data. / .widget. / .theme. id picks that group). title and description are locale maps ({ zh, en, … }); the legacy name / nameEn and description / descriptionEn strings are still read. version is what an update compares. icon is a Lucide name such as Blocks or NotebookPen. main is the entry file. permissions is the allow-list the host enforces.",
      guideBridgeTitle: "The aipa:invoke bridge",
      guideBridge: "The page runs in an iframe and reaches the host only through postMessage. Send { type: 'aipa:invoke', requestId, method, payload }; the host answers { type: 'aipa:response', requestId, ok, result } or { ok: false, error, code }. Twenty methods are available, each gated by a permission: data.get / data.set (storage), chat.ask (chat), ai.generate / ai.abort / ai.models / ai.model.get / ai.model.set (ai), fs.scanFolder / fs.pickFolder (fs), github.commits (network), automation.create / automation.list / automation.delete (schedule). A method the manifest does not declare is refused before it leaves the frame, and main re-checks the same permission.",
      guideFireTitle: "Fire-and-forget messages",
      guideFire: "aipa:ready asks the host for the theme; it answers aipa:theme { theme: 'dark' | 'light' }. aipa:toast { type, message } shows a desktop toast. aipa:sendPrompt { prompt } puts text in AIPA's chat. aipa:storage:get / aipa:storage:set persist through the host's localStorage pair.",
      guideSandboxTitle: "Sandbox and CSP",
      guideSandbox: "Each plugin is served from its own origin, aipa-plugin://p-<slug>-<hash>/, so two plugins cannot read each other's storage and a plugin cannot reach the app's own pages. The document's policy is default-src 'self', script-src 'self' 'unsafe-inline', style-src 'self' 'unsafe-inline', img-src 'self' data: blob:, connect-src 'none'. Network access is unavailable: use the github.commits or ai methods instead of fetch, and load no external scripts or fonts.",
      guideThemeTitle: "Theme",
      guideTheme: "After aipa:ready the host sends aipa:theme. Set document.documentElement.dataset.theme to dark or light and define a :root / [data-theme=\"dark\"] pair of variables. Use the same names the built-in plugins use — --bg, --surface, --text, --muted, --border, --accent — so the page reads correctly in both skins. The host's own font stack is -apple-system, Segoe UI, PingFang SC, Microsoft YaHei.",
      guideTestTitle: "Test and reload",
      guideTest: "Save the files and press Refresh here (the host also watches ~/.aipa/plugins). Reopening the plugin reloads the page. The AI edit drawer in AIPA's main window can rewrite the plugin with you, with the plugin folder as its working directory.",
      guideUpdateTitle: "Updates",
      guideUpdate: "Raise version in plugin.json for every change you want to keep. A bundled plugin is copied into ~/.aipa/plugins only when its bundled version is strictly newer, so bumping the version is what ships a change. A plugin you created is yours; the app never overwrites it.",
      guideExamplesTitle: "Examples",
      guideExamples: "Notes (aipa-notes) is the smallest example: one index.html with the bridge and a theme pair. Work Calendar (aipa-work-calendar) is the larger one: several JS files, storage, AI generation, chat and automations. Open either from the list above, then use Folder to read its source.",
    },
    zh: {
      eyebrow: "插件中心",
      refresh: "刷新",
      pluginsTitle: "插件",
      pluginsCopy: "已安装的扩展。可以在独立窗口中打开，固定到桌面，或打开插件文件夹直接改源码。",
      open: "打开",
      folder: "文件夹",
      pin: "固定到桌面",
      pinned: "已在桌面",
      invalid: "无效",
      sourceGlobal: "全局",
      sourceWorkspace: "工作区",
      version: "v{version}",
      noVersion: "无版本号",
      emptyTitle: "还没有安装插件",
      emptyHint: "可以在这里新建，或把带 plugin.json 的插件文件夹放进 ~/.aipa/plugins，然后点「刷新」。",
      loadFailed: "无法读取插件列表",
      retry: "重试",
      pinnedNow: "已固定到桌面。",
      pinnedExisting: "已经在桌面上——已把它带到最前面。",
      pinnedDefault: "已固定在默认位置（拖放点不在窗口外）。",
      pinFailed: "无法固定 {name}。",
      openedFailed: "无法打开 {name}。",
      folderFailed: "无法打开 {name} 的文件夹。",
      countOne: "{n} 个插件",
      countMany: "{n} 个插件",
      invalidNote: "修好清单或移除该文件夹，然后刷新。",
      footHint: "拖出卡片，或使用「固定」· Esc 关闭",
      widgetList: "桌面 {n} 个",
      notBridge: "此界面缺少桥接。",
      newToolTitle: "新建专属工具",
      newToolCopy: "做一个自己的工具。会在 ~/.aipa/plugins/<id>/ 下生成 plugin.json、一个已经能和 AIPA 通信的 index.html 起始页，以及一份 README。",
      newToolIdLabel: "文件夹 id",
      newToolNameLabel: "显示名称",
      create: "创建",
      creating: "创建中…",
      createHint: "只用小写字母、数字和单个短横线，并以字母开头。id 同时是文件夹名，之后不能再改。",
      created: "已创建 {name}。",
      createInvalid: "请使用小写字母、数字和单个短横线，并以字母开头。",
      createReserved: "这个名字被操作系统保留，不能使用。",
      createExists: "该 id 的插件已经存在。",
      createFailed: "创建插件失败。",
      dialogTitle: "新建专属工具",
      dialogBody: "将在 ~/.aipa/plugins/{id}/ 下创建 plugin.json、index.html 和 README.md。",
      dialogCancel: "取消",
      dialogConfirm: "创建",
      guideTitle: "开发指南",
      guideIntro: "插件就是一个放着纯 HTML、CSS 和 JavaScript 的文件夹，没有构建步骤——保存文件后点「刷新」即可。",
      guideLayoutTitle: "文件夹结构",
      guideLayout: "plugin.json 是清单；main 指向入口页面（index.html）。同目录下的其他文件也会被这个插件读取，因此可以把样式和脚本拆成单独的 CSS / JS 文件。",
      guideManifestTitle: "plugin.json",
      guideManifest: "id 是插件的稳定标识：它同时决定文件夹名、存储来源和 URL 主机；未声明分类时也会由它的形状推导（默认 tool，id 中含 .data. / .widget. / .theme. 则归入对应分组）。title 和 description 是语言映射（{ zh, en, … }）；旧的 name / nameEn 与 description / descriptionEn 字符串仍然兼容。version 是更新比较的依据。icon 用 Lucide 图标名，如 Blocks、NotebookPen。main 是入口文件。permissions 是宿主会执行的权限白名单。",
      guideBridgeTitle: "aipa:invoke 桥",
      guideBridge: "页面运行在 iframe 里，只能通过 postMessage 与宿主通信。发送 { type: 'aipa:invoke', requestId, method, payload }，宿主返回 { type: 'aipa:response', requestId, ok, result } 或 { ok: false, error, code }。可用的方法共二十个，各需对应权限：data.get / data.set（storage）、chat.ask（chat）、ai.generate / ai.abort / ai.models / ai.model.get / ai.model.set（ai）、fs.scanFolder / fs.pickFolder（fs）、github.commits（network）、automation.create / automation.list / automation.delete（schedule）。清单未声明的方法在离开 iframe 前就会被拒绝，主进程还会再校验一次同样的权限。",
      guideFireTitle: "单向消息",
      guideFire: "aipa:ready 向宿主索取主题，宿主回 aipa:theme { theme: 'dark' | 'light' }。aipa:toast { type, message } 弹桌面轻提示。aipa:sendPrompt { prompt } 把文字送到 AIPA 对话。aipa:storage:get / aipa:storage:set 通过宿主的 localStorage 对持久化。",
      guideSandboxTitle: "沙箱与 CSP",
      guideSandbox: "每个插件有自己的来源 aipa-plugin://p-<slug>-<hash>/，所以两个插件读不到彼此的存储，插件也够不到应用自己的页面。页面的策略是 default-src 'self'、script-src 'self' 'unsafe-inline'、style-src 'self' 'unsafe-inline'、img-src 'self' data: blob:、connect-src 'none'。没有网络访问：需要网络时用 github.commits 或 ai 方法，而不是 fetch；也不要加载外部脚本或字体。",
      guideThemeTitle: "主题",
      guideTheme: "aipa:ready 之后宿主会发来 aipa:theme。把 document.documentElement.dataset.theme 设为 dark 或 light，并定义一组 :root / [data-theme=\"dark\"] 变量。变量名与内置插件保持一致——--bg、--surface、--text、--muted、--border、--accent——两种皮肤下都能正确阅读。宿主使用的字体栈是 -apple-system、Segoe UI、PingFang SC、Microsoft YaHei。",
      guideTestTitle: "测试与刷新",
      guideTest: "保存文件后点这里的「刷新」（宿主也会监视 ~/.aipa/plugins）。重新打开插件会重新加载页面。AIPA 主窗口里的 AI 编辑抽屉可以和你一起改写插件，工作目录就是插件文件夹。",
      guideUpdateTitle: "更新",
      guideUpdate: "每次想保留的改动都请提高 plugin.json 里的 version。内置插件只在版本号严格更高时才会被复制进 ~/.aipa/plugins，所以升级版本号就是发布改动的方式。你自己创建的插件归你所有，应用不会覆盖它。",
      guideExamplesTitle: "示例",
      guideExamples: "笔记（aipa-notes）是最小的例子：一个 index.html，含桥接和主题变量。工作日历（aipa-work-calendar）是更大的例子：多个 JS 文件，用到存储、AI 生成、对话和定时任务。在上面的列表里打开任一个，再用「文件夹」看它的源码。",
    },
    ko: {
      eyebrow: "플러그인",
      refresh: "새로고침",
      pluginsTitle: "플러그인",
      pluginsCopy: "설치된 확장 기능입니다. 자체 창에서 열거나, 바탕화면에 고정하거나, 플러그인 폴더를 열어 소스를 편집할 수 있습니다.",
      open: "열기",
      folder: "폴더",
      pin: "바탕화면에 고정",
      pinned: "바탕화면에 있음",
      invalid: "잘못됨",
      sourceGlobal: "전역",
      sourceWorkspace: "작업 공간",
      version: "v{version}",
      noVersion: "버전 없음",
      emptyTitle: "설치된 플러그인이 없습니다",
      emptyHint: "여기서 새로 만들거나, plugin.json이 있는 플러그인 폴더를 ~/.aipa/plugins에 넣고 '새로고침'을 누르세요.",
      loadFailed: "플러그인 목록을 읽을 수 없습니다",
      retry: "다시 시도",
      pinnedNow: "바탕화면에 고정했습니다.",
      pinnedExisting: "이미 바탕화면에 있습니다. 맨 앞으로 가져왔습니다.",
      pinnedDefault: "기본 위치에 고정했습니다(놓은 지점이 창 밖이 아니었습니다).",
      pinFailed: "{name}을(를) 고정할 수 없습니다.",
      openedFailed: "{name}을(를) 열 수 없습니다.",
      folderFailed: "{name}의 폴더를 열 수 없습니다.",
      countOne: "플러그인 {n}개",
      countMany: "플러그인 {n}개",
      invalidNote: "매니페스트를 고치거나 폴더를 제거한 뒤 새로고침하세요.",
      footHint: "카드를 밖으로 끌거나 '고정' 사용 · Esc 닫기",
      widgetList: "바탕화면 {n}개",
      notBridge: "이 화면에 브리지가 없습니다.",
      newToolTitle: "새 도구",
      newToolCopy: "나만의 도구를 만듭니다. ~/.aipa/plugins/<id>/ 아래에 plugin.json, AIPA와 바로 통신하는 index.html 시작 페이지, README를 생성합니다.",
      newToolIdLabel: "폴더 id",
      newToolNameLabel: "표시 이름",
      create: "만들기",
      creating: "만드는 중…",
      createHint: "소문자, 숫자, 단일 하이픈만 사용하며 문자로 시작해야 합니다. id는 폴더 이름이기도 하며 나중에 바꿀 수 없습니다.",
      created: "{name}을(를) 만들었습니다.",
      createInvalid: "소문자, 숫자, 단일 하이픈을 사용하고 문자로 시작하세요.",
      createReserved: "운영체제가 예약한 이름입니다.",
      createExists: "해당 id의 플러그인이 이미 있습니다.",
      createFailed: "플러그인을 만들 수 없습니다.",
      dialogTitle: "새 도구 만들기",
      dialogBody: "~/.aipa/plugins/{id}/ 아래에 plugin.json, index.html, README.md를 만듭니다.",
      dialogCancel: "취소",
      dialogConfirm: "만들기",
      guideTitle: "개발 가이드",
      guideIntro: "플러그인은 순수 HTML, CSS, JavaScript 폴더입니다. 빌드 단계가 없으며, 파일을 저장하고 '새로고침'을 누르면 됩니다.",
      guideLayoutTitle: "폴더 구조",
      guideLayout: "plugin.json은 매니페스트입니다. main이 진입 페이지(index.html)를 가리킵니다. 같은 폴더의 다른 파일도 이 플러그인에서 제공되므로 CSS와 JS를 따로 나눌 수 있습니다.",
      guideManifestTitle: "plugin.json",
      guideManifest: "id는 플러그인의 고정 식별자입니다. 폴더 이름, 저장소 출처, URL 호스트를 결정하고, 분류를 선언하지 않으면 id 모양에서 분류를 유도합니다(기본 tool, id에 .data. / .widget. / .theme.이 있으면 해당 그룹). title과 description은 언어 맵({ zh, en, … })이고, 기존 name / nameEn과 description / descriptionEn 문자열도 계속 읽습니다. version은 업데이트 비교 기준입니다. icon은 Blocks, NotebookPen 같은 Lucide 이름입니다. main은 진입 파일입니다. permissions는 호스트가 강제하는 허용 목록입니다.",
      guideBridgeTitle: "aipa:invoke 브리지",
      guideBridge: "페이지는 iframe에서 실행되며 postMessage로만 호스트와 통신합니다. { type: 'aipa:invoke', requestId, method, payload }를 보내면 호스트가 { type: 'aipa:response', requestId, ok, result } 또는 { ok: false, error, code }로 답합니다. 스무 개의 메서드가 있고 각각 권한이 필요합니다: data.get / data.set(storage), chat.ask(chat), ai.generate / ai.abort / ai.models / ai.model.get / ai.model.set(ai), fs.scanFolder / fs.pickFolder(fs), github.commits(network), automation.create / automation.list / automation.delete(schedule). 매니페스트에 없는 메서드는 프레임을 떠나기 전에 거부되고, 메인 프로세스가 같은 권한을 다시 확인합니다.",
      guideFireTitle: "단방향 메시지",
      guideFire: "aipa:ready는 호스트에 테마를 요청하고, 호스트는 aipa:theme { theme: 'dark' | 'light' }로 답합니다. aipa:toast { type, message }는 데스크톱 알림입니다. aipa:sendPrompt { prompt }는 AIPA 채팅에 텍스트를 넣습니다. aipa:storage:get / aipa:storage:set은 호스트의 localStorage 쌍으로 저장합니다.",
      guideSandboxTitle: "샌드박스와 CSP",
      guideSandbox: "각 플러그인은 aipa-plugin://p-<slug>-<hash>/라는 고유 출처에서 제공됩니다. 두 플러그인이 서로의 저장소를 읽을 수 없고, 플러그인이 앱 페이지에 접근할 수도 없습니다. 문서 정책은 default-src 'self', script-src 'self' 'unsafe-inline', style-src 'self' 'unsafe-inline', img-src 'self' data: blob:, connect-src 'none'입니다. 네트워크 접근은 없습니다. 네트워크가 필요하면 fetch 대신 github.commits 또는 ai 메서드를 사용하고 외부 스크립트나 글꼴을 불러오지 마세요.",
      guideThemeTitle: "테마",
      guideTheme: "aipa:ready 이후 호스트가 aipa:theme을 보냅니다. document.documentElement.dataset.theme을 dark 또는 light로 설정하고 :root / [data-theme=\"dark\"] 변수 쌍을 정의하세요. 내장 플러그인과 같은 이름(--bg, --surface, --text, --muted, --border, --accent)을 쓰면 두 스킨에서 모두 올바르게 읽힙니다. 호스트의 글꼴 스택은 -apple-system, Segoe UI, PingFang SC, Microsoft YaHei입니다.",
      guideTestTitle: "테스트와 새로고침",
      guideTest: "파일을 저장하고 여기서 '새로고침'을 누르세요(호스트도 ~/.aipa/plugins를 감시합니다). 플러그인을 다시 열면 페이지가 다시 로드됩니다. AIPA 메인 창의 AI 편집 드로어는 플러그인 폴더를 작업 디렉터리로 삼아 함께 수정할 수 있습니다.",
      guideUpdateTitle: "업데이트",
      guideUpdate: "유지하려는 모든 변경마다 plugin.json의 version을 올리세요. 내장 플러그인은 번들 버전이 엄격히 더 높을 때만 ~/.aipa/plugins로 복사되므로, 버전을 올리는 것이 변경을 배포하는 방법입니다. 직접 만든 플러그인은 당신의 것이며 앱이 덮어쓰지 않습니다.",
      guideExamplesTitle: "예제",
      guideExamples: "노트(aipa-notes)는 가장 작은 예제입니다: 브리지와 테마 쌍이 있는 index.html 하나. 워크 캘린더(aipa-work-calendar)는 더 큰 예제입니다: 여러 JS 파일과 저장소, AI 생성, 채팅, 자동화를 사용합니다. 위 목록에서 열고 '폴더'로 소스를 보세요.",
    },
  };

  var PLUGIN_GLYPH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4.4h4v2.2a2.1 2.1 0 0 0 4.2 0V4.4h1.4v5h-2.2a2.1 2.1 0 0 0 0 4.2h2.2v5h-5v-2.2a2.1 2.1 0 0 0-4.2 0v2.2h-5v-5h2.2a2.1 2.1 0 0 0 0-4.2H4.4v-5h5z"/></svg>';

  /** Lowercase kebab starting with a letter — mirrors the preload/main rule. */
  var CREATE_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-plugins-panel.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var pluginsApi = window.pluginsCenterAPI || null;
    var widgetsApi = window.widgetsAPI || null;

    var panel = sh.getElementById("panel");
    var bodyEl = sh.getElementById("body");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var refreshBtn = sh.getElementById("refreshBtn");
    var pluginsTitle = sh.getElementById("pluginsTitle");
    var pluginsCopy = sh.getElementById("pluginsCopy");
    var pluginsCount = sh.getElementById("pluginsCount");
    var pluginRows = sh.getElementById("pluginRows");
    var pluginsEmpty = sh.getElementById("pluginsEmpty");
    var newToolTitle = sh.getElementById("newToolTitle");
    var newToolCopy = sh.getElementById("newToolCopy");
    var newToolIdLabel = sh.getElementById("newToolIdLabel");
    var newToolNameLabel = sh.getElementById("newToolNameLabel");
    var newToolId = sh.getElementById("newToolId");
    var newToolName = sh.getElementById("newToolName");
    var createBtn = sh.getElementById("createBtn");
    var newToolHint = sh.getElementById("newToolHint");
    var guideTitle = sh.getElementById("guideTitle");
    var guideToggle = sh.getElementById("guideToggle");
    var guideBody = sh.getElementById("guideBody");
    var noticeEl = sh.getElementById("notice");
    var footHint = sh.getElementById("footHint");
    var dialogLayer = sh.getElementById("dialogLayer");

    var state = {
      plugins: [],
      widgets: [],
      loading: true,
      failed: false,
      notice: "",
      noticeTimer: null,
      dragId: "",
      closing: false,
      loadToken: 0,
      heightFrame: null,
      creating: false,
      guideOpen: false,
      dialog: null,
    };
    var observer = null;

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
    function el(tag, className, textValue) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (textValue !== undefined) node.textContent = textValue;
      return node;
    }
    function pluginName(row) {
      var manifest = row && typeof row === "object" ? row : {};
      var useZh = lang() === "zh";
      // v2 row: `titleAll` is the full locale map, `title` the resolved one.
      // Legacy rows carry only name / nameEn; both paths end in an id.
      var all = manifest.titleAll && typeof manifest.titleAll === "object" ? manifest.titleAll : {};
      var fromAll = useZh ? (all.zh || all["zh-CN"]) : all.en;
      var primary = useZh ? manifest.name : manifest.nameEn;
      return fromAll || manifest.title || primary || manifest.name || manifest.id || "";
    }
    function pluginDescription(row) {
      var manifest = row && typeof row === "object" ? row : {};
      var useZh = lang() === "zh";
      var all = manifest.descriptionAll && typeof manifest.descriptionAll === "object" ? manifest.descriptionAll : {};
      var fromAll = useZh ? (all.zh || all["zh-CN"]) : all.en;
      return fromAll || manifest.description || manifest.descriptionEn || "";
    }
    function knownWidget(pluginId) {
      for (var i = 0; i < state.widgets.length; i++) {
        if (state.widgets[i] && state.widgets[i].pluginId === pluginId) return true;
      }
      return false;
    }

    function setNotice(text) {
      state.notice = text || "";
      noticeEl.textContent = state.notice;
      if (state.noticeTimer) clearTimeout(state.noticeTimer);
      state.noticeTimer = null;
      if (!state.notice) return;
      state.noticeTimer = setTimeout(function () {
        state.notice = "";
        noticeEl.textContent = "";
      }, 4200);
    }

    // ── Paint ───────────────────────────────────────────────────────────────
    function paintChrome() {
      var strings = t();
      eyebrowEl.textContent = strings.eyebrow;
      pluginsTitle.textContent = strings.pluginsTitle;
      pluginsCopy.textContent = strings.pluginsCopy;
      newToolTitle.textContent = strings.newToolTitle;
      newToolCopy.textContent = strings.newToolCopy;
      newToolIdLabel.textContent = strings.newToolIdLabel;
      newToolNameLabel.textContent = strings.newToolNameLabel;
      newToolId.placeholder = "my-tool";
      createBtn.textContent = state.creating ? strings.creating : strings.create;
      createBtn.disabled = state.creating;
      newToolHint.textContent = strings.createHint;
      refreshBtn.textContent = strings.refresh;
      refreshBtn.title = strings.refresh;
      footHint.textContent = strings.footHint;
      guideTitle.textContent = strings.guideTitle;
      guideToggle.setAttribute("aria-expanded", state.guideOpen ? "true" : "false");
      panel.setAttribute("aria-label", strings.eyebrow);
    }

    function actionButton(label, className, onClick) {
      var btn = el("button", "act " + (className || ""), label);
      btn.type = "button";
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return btn;
    }

    function makePluginRow(row) {
      var strings = t();
      var valid = row && row.valid !== false;
      var id = row && typeof row.id === "string" ? row.id : "";
      var card = el("div", "card" + (valid ? "" : " is-invalid"));
      card.dataset.id = id;
      if (valid) {
        card.draggable = true;
        card.title = strings.footHint;
      }

      var mark = el("span", "card-mark");
      mark.innerHTML = PLUGIN_GLYPH;
      card.appendChild(mark);

      var main = el("div", "card-main");
      main.appendChild(el("span", "card-name", pluginName(row)));
      var meta = el("span", "card-meta");
      var version = row && typeof row.version === "string" && row.version
        ? fmt(strings.version, { version: row.version })
        : strings.noVersion;
      var source = row && row.source === "workspace" ? strings.sourceWorkspace : strings.sourceGlobal;
      meta.textContent = valid
        ? version + " · " + source
        : strings.invalid + (row && row.error ? " · " + String(row.error) : "");
      main.appendChild(meta);
      var description = pluginDescription(row);
      if (description) main.appendChild(el("span", "card-desc", description));
      card.appendChild(main);

      var actions = el("div", "card-actions");
      if (valid) {
        actions.appendChild(actionButton(strings.open, "open", function () { openPlugin(id); }));
        var pinned = knownWidget(id);
        actions.appendChild(actionButton(
          pinned ? strings.pinned : strings.pin,
          "pin" + (pinned ? " is-pinned" : ""),
          function () { pinPlugin(id, null); }
        ));
        actions.appendChild(actionButton(strings.folder, "folder", function () { openFolder(id); }));
      } else {
        actions.appendChild(el("span", "card-note", strings.invalidNote));
      }
      card.appendChild(actions);

      if (valid) {
        card.addEventListener("dragstart", function (event) {
          if (!widgetsApi) {
            event.preventDefault();
            return;
          }
          state.dragId = id;
          card.classList.add("is-dragging");
          try {
            event.dataTransfer.setData("text/plain", "aipa-plugin:" + id);
            event.dataTransfer.effectAllowed = "copy";
          } catch (err) { /* a restricted drag data store is not fatal */ }
        });
        card.addEventListener("dragend", function (event) {
          card.classList.remove("is-dragging");
          var dragged = state.dragId;
          state.dragId = "";
          if (!dragged) return;
          var x = typeof event.screenX === "number" && isFinite(event.screenX) ? Math.round(event.screenX) : 0;
          var y = typeof event.screenY === "number" && isFinite(event.screenY) ? Math.round(event.screenY) : 0;
          if (x === 0 && y === 0) {
            // Chromium sometimes reports 0,0 when the drag leaves the window.
            // The pin still happens, at the default spot, and the notice says
            // which position was used rather than pretending the point was used.
            pinPlugin(dragged, null, true);
            return;
          }
          if (!pointOutsideWindow(x, y)) return;
          pinPlugin(dragged, { x: x, y: y });
        });
      }
      return card;
    }

    function render() {
      var strings = t();
      paintChrome();

      pluginRows.textContent = "";
      var valid = 0;
      for (var i = 0; i < state.plugins.length; i++) {
        var row = state.plugins[i];
        if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id) continue;
        pluginRows.appendChild(makePluginRow(row));
        if (row.valid !== false) valid += 1;
      }
      pluginsCount.textContent = state.plugins.length
        ? fmt(state.plugins.length === 1 ? strings.countOne : strings.countMany, { n: state.plugins.length })
        : "";
      countEl.textContent = String(valid);
      countEl.dataset.zero = valid ? "false" : "true";

      pluginsEmpty.hidden = state.plugins.length > 0 || state.loading;
      if (!pluginsEmpty.hidden) {
        pluginsEmpty.textContent = "";
        if (state.failed) {
          pluginsEmpty.appendChild(el("div", "empty-title", strings.loadFailed));
          var retry = actionButton(strings.retry, "open", function () { load(true); });
          pluginsEmpty.appendChild(retry);
        } else if (!state.loading) {
          pluginsEmpty.appendChild(el("div", "empty-title", strings.emptyTitle));
          pluginsEmpty.appendChild(el("div", "empty-hint", strings.emptyHint));
        }
      }

      if (state.widgets.length) {
        pluginsCount.textContent = (pluginsCount.textContent ? pluginsCount.textContent + " · " : "") +
          fmt(strings.widgetList, { n: state.widgets.length });
      }
      paintGuide();
      scheduleHeight();
    }

    // ── Guide ───────────────────────────────────────────────────────────────
    // Built fresh each time the guide is opened or the language changes; the
    // copy is short enough that caching would only add a consumption bug.
    // Sections are plain blocks because the panel is a 550px lane: a
    // two-column table would wrap into noise.
    function guideSections(strings) {
      return [
        { title: strings.guideLayoutTitle, body: strings.guideLayout, code: "my-tool/\n  plugin.json\n  index.html\n  README.md" },
        { title: strings.guideManifestTitle, body: strings.guideManifest, code: '{\n  \"id\": \"my-tool\",\n  \"category\": \"tool\",\n  \"title\": { \"zh\": \"我的工具\", \"en\": \"My Tool\" },\n  \"description\": { \"zh\": \"\", \"en\": \"\" },\n  \"version\": \"0.1.0\",\n  \"icon\": \"Blocks\",\n  \"main\": \"index.html\",\n  \"permissions\": [\"storage\", \"chat\"]\n}' },
        { title: strings.guideBridgeTitle, body: strings.guideBridge, code: "window.parent.postMessage({\n  type: 'aipa:invoke',\n  requestId: 'r1',\n  method: 'data.get',\n  payload: { key: 'todos' }\n}, '*');" },
        { title: strings.guideFireTitle, body: strings.guideFire, code: null },
        { title: strings.guideSandboxTitle, body: strings.guideSandbox, code: null },
        { title: strings.guideThemeTitle, body: strings.guideTheme, code: ':root { --bg: #f8fafc; --text: #0f172a; --accent: #6366f1; }\n[data-theme="dark"] { --bg: #0f172a; --text: #f1f5f9; --accent: #818cf8; }' },
        { title: strings.guideTestTitle, body: strings.guideTest, code: null },
        { title: strings.guideUpdateTitle, body: strings.guideUpdate, code: null },
        { title: strings.guideExamplesTitle, body: strings.guideExamples, code: null },
      ];
    }

    /** A complete, detached guide container for the current language. */
    function buildGuide() {
      var strings = t();
      var wrap = el("div", "guide");
      wrap.appendChild(el("p", "guide-intro", strings.guideIntro));
      var sections = guideSections(strings);
      for (var i = 0; i < sections.length; i++) {
        var section = el("div", "guide-section");
        section.appendChild(el("div", "guide-section-title", sections[i].title));
        section.appendChild(el("p", "guide-section-body", sections[i].body));
        if (sections[i].code) {
          var pre = el("pre", "guide-code");
          pre.textContent = sections[i].code;
          section.appendChild(pre);
        }
        wrap.appendChild(section);
      }
      return wrap;
    }

    function paintGuide() {
      if (!state.guideOpen) {
        guideBody.hidden = true;
        return;
      }
      guideBody.hidden = false;
      if (guideBody.dataset.lang === lang()) return;
      guideBody.textContent = "";
      guideBody.appendChild(buildGuide());
      guideBody.dataset.lang = lang();
    }

    // ── Actions ─────────────────────────────────────────────────────────────
    function pointOutsideWindow(x, y) {
      var left = window.screenX;
      var top = window.screenY;
      if (typeof left !== "number" || typeof top !== "number") return true;
      var right = left + (window.outerWidth || window.innerWidth || 0);
      var bottom = top + (window.outerHeight || window.innerHeight || 0);
      return x < left || y < top || x > right || y > bottom;
    }

    function openPlugin(id) {
      if (!pluginsApi || typeof pluginsApi.openPlugin !== "function") {
        setNotice(t().notBridge);
        return;
      }
      var ok = false;
      try { ok = pluginsApi.openPlugin(id) !== false; } catch (err) { ok = false; }
      if (!ok) setNotice(fmt(t().openedFailed, { name: id }));
    }

    function openFolder(id) {
      if (!pluginsApi || typeof pluginsApi.openFolder !== "function") {
        setNotice(t().notBridge);
        return;
      }
      Promise.resolve(pluginsApi.openFolder(id)).then(function (ok) {
        if (state.closing) return;
        if (!ok) setNotice(fmt(t().folderFailed, { name: id }));
      }).catch(function () {
        if (!state.closing) setNotice(fmt(t().folderFailed, { name: id }));
      });
    }

    function pinPlugin(id, point, coordinateFallback) {
      if (!widgetsApi || typeof widgetsApi.create !== "function") {
        setNotice(t().notBridge);
        return;
      }
      var answer = null;
      try {
        answer = widgetsApi.create(id, point || undefined);
      } catch (err) {
        answer = null;
      }
      Promise.resolve(answer).then(function (result) {
        if (state.closing) return;
        if (!result || result.ok !== true) {
          setNotice(fmt(t().pinFailed, { name: id }));
          return;
        }
        if (result.focused === true) setNotice(t().pinnedExisting);
        else if (coordinateFallback) setNotice(t().pinnedDefault);
        else setNotice(t().pinnedNow);
        load(false);
      }).catch(function () {
        if (!state.closing) setNotice(fmt(t().pinFailed, { name: id }));
      });
    }

    // ── Create tool ─────────────────────────────────────────────────────────
    function createCodeMessage(code) {
      var strings = t();
      if (code === "invalid_id") return strings.createInvalid;
      if (code === "reserved_id") return strings.createReserved;
      if (code === "exists") return strings.createExists;
      return strings.createFailed;
    }

    function requestCreate() {
      if (state.creating) return;
      var id = String(newToolId.value || "").trim();
      var name = String(newToolName.value || "").trim();
      if (!CREATE_ID_RE.test(id) || id.length > 40) {
        newToolHint.textContent = t().createInvalid;
        newToolHint.classList.add("is-error");
        try { newToolId.focus(); } catch (err) { /* gone */ }
        return;
      }
      openDialog({
        title: t().dialogTitle,
        body: fmt(t().dialogBody, { id: id }),
        confirm: t().dialogConfirm,
        cancel: t().dialogCancel,
        onConfirm: function () { runCreate(id, name); },
      });
    }

    function runCreate(id, name) {
      if (state.creating) return;
      if (!pluginsApi || typeof pluginsApi.create !== "function") {
        setNotice(t().notBridge);
        return;
      }
      state.creating = true;
      newToolHint.textContent = t().creating;
      newToolHint.classList.remove("is-error");
      paintChrome();
      Promise.resolve(pluginsApi.create(id, name)).then(function (result) {
        if (state.closing) return;
        state.creating = false;
        if (!result || result.ok !== true) {
          newToolHint.textContent = createCodeMessage(result && result.code);
          newToolHint.classList.add("is-error");
          paintChrome();
          return;
        }
        // The answer already carries the reloaded list; adopt it rather than
        // waiting for the push, then open the plugin the user just made.
        adoptPlugins({ ok: true, rows: Array.isArray(result.plugins) ? result.plugins : [] });
        state.loading = false;
        newToolId.value = "";
        newToolName.value = "";
        newToolHint.textContent = t().createHint;
        newToolHint.classList.remove("is-error");
        render();
        setNotice(fmt(t().created, { name: name || id }));
        openPlugin(id);
      }).catch(function () {
        if (state.closing) return;
        state.creating = false;
        newToolHint.textContent = t().createFailed;
        newToolHint.classList.add("is-error");
        paintChrome();
      });
    }

    // ── Dialog ──────────────────────────────────────────────────────────────
    // The create action is a write, so it confirms first. The dialog is a
    // single-confirm box in the panel's own grammar; Escape cancels.
    function openDialog(options) {
      state.dialog = {
        title: options.title || "",
        body: options.body || "",
        confirm: options.confirm || "OK",
        cancel: options.cancel || "Cancel",
        onConfirm: options.onConfirm,
      };
      paintDialog();
    }

    function paintDialog() {
      dialogLayer.textContent = "";
      var dialog = state.dialog;
      if (!dialog) {
        dialogLayer.hidden = true;
        return;
      }
      dialogLayer.hidden = false;
      var box = el("div", "dialog");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.setAttribute("aria-labelledby", "pluginCenterDialogTitle");
      var title = el("h2", "dialog-title", dialog.title);
      title.id = "pluginCenterDialogTitle";
      box.appendChild(title);
      box.appendChild(el("p", "dialog-body", dialog.body));
      var actions = el("div", "dialog-actions");
      var cancel = el("button", "act dialog-cancel", dialog.cancel);
      cancel.type = "button";
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        closeDialog();
      });
      var confirm = el("button", "act primary dialog-confirm", dialog.confirm);
      confirm.type = "button";
      confirm.addEventListener("click", function (event) {
        event.preventDefault();
        var action = state.dialog ? state.dialog.onConfirm : null;
        closeDialog();
        if (typeof action === "function") action();
      });
      actions.appendChild(cancel);
      actions.appendChild(confirm);
      box.appendChild(actions);
      dialogLayer.appendChild(box);
      try { confirm.focus({ preventScroll: true }); } catch (err) { /* gone */ }
    }

    function closeDialog() {
      state.dialog = null;
      paintDialog();
    }

    // ── Data ────────────────────────────────────────────────────────────────
    function adoptPlugins(answer) {
      if (!answer || answer.ok !== true || !Array.isArray(answer.rows)) {
        state.failed = true;
        state.plugins = [];
        return;
      }
      state.failed = false;
      state.plugins = answer.rows;
    }

    function load(showLoading) {
      if (state.closing) return;
      if (showLoading) {
        state.loading = true;
        render();
      }
      state.loadToken += 1;
      var token = state.loadToken;
      var listPromise = pluginsApi && typeof pluginsApi.list === "function"
        ? Promise.resolve(pluginsApi.list()).catch(function () { return { ok: false, rows: [] }; })
        : Promise.resolve({ ok: false, rows: [] });
      var widgetPromise = widgetsApi && typeof widgetsApi.list === "function"
        ? Promise.resolve(widgetsApi.list()).catch(function () { return []; })
        : Promise.resolve([]);
      Promise.all([listPromise, widgetPromise]).then(function (results) {
        if (state.closing || token !== state.loadToken) return;
        adoptPlugins(results[0]);
        state.widgets = Array.isArray(results[1]) ? results[1] : [];
        state.loading = false;
        render();
      });
    }

    function reloadFromDisk() {
      if (state.closing || state.dragId) return;
      if (!pluginsApi || typeof pluginsApi.reload !== "function") {
        load(false);
        return;
      }
      Promise.resolve(pluginsApi.reload()).then(function (answer) {
        if (state.closing) return;
        adoptPlugins(answer);
        state.loading = false;
        render();
      }).catch(function () {
        if (!state.closing) load(false);
      });
    }

    // ── Height ──────────────────────────────────────────────────────────────
    function scheduleHeight() {
      if (state.heightFrame) return;
      state.heightFrame = window.requestAnimationFrame(function () {
        state.heightFrame = null;
        reportHeight();
      });
    }

    function reportHeight() {
      if (state.closing || typeof hostOptions.reportHeight !== "function") return;
      var head = sh.querySelector(".head");
      var foot = sh.querySelector(".foot");
      // The guide scrolls inside the body, so its collapsed/expanded state is
      // reflected by bodyEl's scrollHeight. The surface clamps to the screen,
      // and the body scrolls the rest.
      var content = (head ? head.offsetHeight : 0) +
        (bodyEl ? bodyEl.scrollHeight : 0) +
        (foot ? foot.offsetHeight : 0) + 24;
      hostOptions.reportHeight(Math.ceil(content));
    }

    // ── Events ──────────────────────────────────────────────────────────────
    refreshBtn.addEventListener("click", function (event) {
      event.preventDefault();
      reloadFromDisk();
    });

    createBtn.addEventListener("click", function (event) {
      event.preventDefault();
      requestCreate();
    });
    newToolId.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        requestCreate();
      }
    });
    newToolName.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        requestCreate();
      }
    });
    newToolId.addEventListener("input", function () {
      newToolHint.textContent = t().createHint;
      newToolHint.classList.remove("is-error");
    });

    guideToggle.addEventListener("click", function (event) {
      event.preventDefault();
      state.guideOpen = !state.guideOpen;
      render();
    });

    if (pluginsApi && typeof pluginsApi.onUpdate === "function") {
      pluginsApi.onUpdate(function () { load(false); });
    }

    window.addEventListener("focus", function () {
      if (!state.closing) load(false);
    });

    window.addEventListener("resize", reportHeight);

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || event.repeat || event.isComposing || event.keyCode === 229) return;
      // A confirm box owns Escape first; the page's own Escape closes the
      // surface only when no dialog is up.
      if (state.dialog) {
        event.preventDefault();
        closeDialog();
        return;
      }
      if (typeof hostOptions.close === "function") hostOptions.close();
    });

    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { scheduleHeight(); });
      observer.observe(bodyEl);
    }

    function focusPanel() {
      var first = pluginRows.querySelector("button") || createBtn || refreshBtn;
      try { first.focus({ preventScroll: true }); } catch (err) { /* not focusable yet */ }
    }

    function destroy() {
      state.closing = true;
      state.loadToken += 1;
      if (state.noticeTimer) clearTimeout(state.noticeTimer);
      if (state.heightFrame) {
        try { window.cancelAnimationFrame(state.heightFrame); } catch (err) { /* gone */ }
        state.heightFrame = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (err) { /* gone */ }
        observer = null;
      }
      window.removeEventListener("resize", reportHeight);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      panel.classList.add("visible");
      load(true);
    }
    var cssLink = sh.querySelector("link");
    if (cssLink) {
      cssLink.addEventListener("load", start);
      cssLink.addEventListener("error", start);
    }
    setTimeout(start, 150);

    return { focus: focusPanel, destroy: destroy };
  }

  window.PetPluginsPanel = { available: true, mount: mount };
})();