/**
 * pet-skills-panel.js — the Skills equipment screen.
 *
 * The tab used to be a read-only catalogue. It is a paper-doll now: an engine
 * slot, a model slot and four skill slots around a character plate, with an
 * inventory of every installed skill plus the engine/model cards this build
 * can actually equip.
 *
 * Interaction contract:
 *   - drag a card to a matching slot (pointer or HTML5 drag);
 *   - double-click a card to equip/unequip, double-click a slot to unequip;
 *   - focus a card and press Enter to equip, Delete/Backspace to unequip;
 *   - arrow keys move geometrically between inventory cards and slots.
 *
 * The loadout is durable main-process state (`userData/skill-loadout.json`,
 * `skills:loadout:load` / `skills:loadout:save`). Equipping a model applies it
 * through the `model` preference and equipping an engine applies it through the
 * `engine` preference, so the next turn uses both. Every registry engine is an
 * equipment card; an engine that is not installed (or has no key) is a
 * focusable ghost card. A ghost CLI card opens the shared SAO confirm dialog
 * and only an explicit confirm runs `engine:install` (npm, one known package
 * per engine). A DeepSeek ghost without a key opens Settings instead.
 *
 * Emptying the engine slot is equipment-only: it never clears the persisted
 * `engine` preference, so the last selected engine keeps running turns.
 *
 * A model is independent of the engine. Main computes each model id's engine
 * family (`engines/model-family.ts`) and the payload carries it, but the family
 * is only a display hint: any model card can be equipped under any engine, and
 * equipping one never switches the engine or asks for another engine's CLI/key.
 * When the equipped model's family differs from the engine, a non-blocking
 * one-line hint says the engine may not serve it; the engine's own error is what
 * the chat shows if it rejects the id. A model is never silently dropped or
 * rewritten on the way to the engine.
 *
 * Engine information lives in a game-style hover/focus tooltip anchored to the
 * engine card (name, description, strengths, lacks, status). The stat panel
 * under the doll is left for skills and models; clicking an engine still selects
 * it (a second click equips) but no longer paints strengths there.
 *
 * Everything here is inline en/zh/ko. The panel never imports i18n.js or a
 * locale JSON file, and it uses no external assets or fonts.
 */
(function () {
  "use strict";

  var SLOT_COUNT = 4;
  var ENGINE_IDS = ["codex", "claude", "gemini", "qwen", "deepseek"];
  var ENGINE_NAME_KEY = {
    codex: "engineCodex",
    claude: "engineClaude",
    gemini: "engineGemini",
    qwen: "engineQwen",
    deepseek: "engineDeepseek",
  };
  var ENGINE_DESC_KEY = {
    codex: "engineCodexDesc",
    claude: "engineClaudeDesc",
    gemini: "engineGeminiDesc",
    qwen: "engineQwenDesc",
    deepseek: "engineDeepseekDesc",
  };
  // The engine tooltip explains an engine: what it is best at, and the one
  // thing it does not do. Both are per-engine copy, not registry fields.
  var ENGINE_STRENGTHS_KEY = {
    codex: "engineCodexStrengths",
    claude: "engineClaudeStrengths",
    gemini: "engineGeminiStrengths",
    qwen: "engineQwenStrengths",
    deepseek: "engineDeepseekStrengths",
  };
  var ENGINE_LACKS_KEY = {
    codex: "engineCodexLacks",
    claude: "engineClaudeLacks",
    gemini: "engineGeminiLacks",
    qwen: "engineQwenLacks",
    deepseek: "engineDeepseekLacks",
  };
  // Fixed grades: an engine's identity should not change its border between
  // launches. Skills keep the deterministic hash.
  var ENGINE_RARITY = {
    codex: "legendary",
    claude: "epic",
    gemini: "rare",
    qwen: "uncommon",
    deepseek: "rare",
  };

  var TEMPLATE = `
  <div class="panel" id="panel" role="dialog" tabindex="-1" aria-label="Skills">
    <header class="head">
      <span class="eyebrow" id="eyebrow">SKILLS</span>
      <span class="count" id="count" data-zero="true" aria-live="polite">0/6</span>
      <span class="spacer"></span>
      <span class="scope" id="scope">LOADOUT</span>
    </header>
    <div class="tools">
      <div class="filter" id="filter" role="search">
        <span class="filter-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.4" cy="10.4" r="6.4"/><path d="m15.4 15.4 5.1 5.1"/></svg></span>
        <input class="filter-input" id="searchInput" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Search inventory" placeholder="Search inventory" title="Search inventory" />
        <button class="filter-clear" id="searchClear" type="button" aria-label="Clear search" title="Clear search">×</button>
        <span class="filter-hint" aria-hidden="true">/</span>
      </div>
      <div class="segmented" id="scopeFilter" role="group" aria-label="Scope">
        <button class="seg is-active" type="button" data-scope="all" aria-pressed="true"></button>
        <button class="seg" type="button" data-scope="personal" aria-pressed="false"></button>
        <button class="seg" type="button" data-scope="project" aria-pressed="false"></button>
      </div>
    </div>
    <div class="body" id="body">
      <section class="doll-wrap" id="dollWrap">
        <div class="doll" id="doll" aria-label="Equipment slots">
          <div class="figure" aria-hidden="true">
            <span class="figure-grid"></span>
            <img class="figure-portrait" src="../assets/svg/clawd-idle-follow.svg" alt="" draggable="false" aria-hidden="true">
            <span class="figure-caption" id="figureCaption">CLAWD</span>
          </div>
          <button class="slot slot-engine" id="slotEngine" type="button" data-slot="engine" data-focus-key="slot:engine" data-accept="engine"></button>
          <button class="slot slot-model" id="slotModel" type="button" data-slot="model" data-focus-key="slot:model" data-accept="model"></button>
          <button class="slot slot-skill" id="slotSkill0" type="button" data-slot="skill" data-index="0" data-focus-key="slot:skill:0" data-accept="skill"></button>
          <button class="slot slot-skill" id="slotSkill1" type="button" data-slot="skill" data-index="1" data-focus-key="slot:skill:1" data-accept="skill"></button>
          <button class="slot slot-skill" id="slotSkill2" type="button" data-slot="skill" data-index="2" data-focus-key="slot:skill:2" data-accept="skill"></button>
          <button class="slot slot-skill" id="slotSkill3" type="button" data-slot="skill" data-index="3" data-focus-key="slot:skill:3" data-accept="skill"></button>
        </div>
        <div class="stat" id="stat" aria-live="polite"></div>
      </section>
      <section class="inventory" id="inventory">
        <div class="inv-head">
          <span class="inv-title" id="invTitle">INVENTORY</span>
          <span class="inv-count" id="invCount"></span>
        </div>
        <div class="inv-group" id="engineGroup"></div>
        <div class="inv-group" id="modelGroup"></div>
        <div class="inv-group" id="skillGroup"></div>
      </section>
    </div>
    <footer class="foot">
      <span class="foot-note" id="footNote" role="status" aria-live="polite"></span>
    </footer>
    <div class="engine-tip" id="engineTip" role="tooltip" hidden></div>
    <div class="dialog-layer" id="dialogLayer" hidden></div>
  </div>`;

  var STRINGS = {
    en: {
      eyebrow: "SKILLS",
      scope: "LOADOUT",
      inventory: "INVENTORY",
      engines: "ENGINES",
      models: "MODELS",
      skills: "SKILLS",
      searchPlaceholder: "Search inventory",
      searchLabel: "Search inventory",
      clearSearch: "Clear search",
      filterGroup: "Scope",
      filterAll: "All",
      filterPersonal: "Personal",
      filterProject: "Project",
      engine: "ENGINE",
      model: "MODEL",
      skill: "SKILL",
      slotEmpty: "EMPTY",
      engineCodex: "Codex",
      engineCodexDesc: "Primary engine. Runs each turn through the Codex app-server.",
      engineClaude: "Claude Code",
      engineClaudeDesc: "Claude Code CLI. Runs each turn through the legacy CLI bridge.",
      engineGemini: "Gemini CLI",
      engineGeminiDesc: "Gemini CLI. Streams text and tools over its headless stream-json mode.",
      engineQwen: "Qwen Code",
      engineQwenDesc: "Qwen Code CLI. Streams text and tools over its headless stream-json mode.",
      engineDeepseek: "DeepSeek",
      engineDeepseekDesc: "DeepSeek API. Text-only turns over an OpenAI-compatible endpoint.",
      engineCodexStrengths: "Fastest at code edits and tool calls; strong approvals and sandbox controls; runs on your OpenAI key.",
      engineCodexLacks: "Paid API key required; no local or offline mode.",
      engineClaudeStrengths: "Long context and careful multi-file edits; mature tools, hooks and approval flow.",
      engineClaudeLacks: "Needs an Anthropic key or plan; heavier startup than Codex.",
      engineGeminiStrengths: "Very large context for reading a whole repo; free tier and fast streaming.",
      engineGeminiLacks: "Needs the Gemini CLI installed; approval controls are simpler than Codex.",
      engineQwenStrengths: "Strong Chinese input and output; cheap tokens; long context for coding.",
      engineQwenLacks: "Needs the Qwen Code CLI installed; smaller tool ecosystem.",
      engineDeepseekStrengths: "Cheapest per token; good Chinese reasoning; text turns over an OpenAI-compatible endpoint.",
      engineDeepseekLacks: "Text only: no local file tools or approvals in this build.",
      strengthsLabel: "STRENGTHS",
      lacksLabel: "LACKS",
      equipLabel: "EQUIP",
      modelMismatchHint: "The {engine} engine may not serve {model}; its own error will be shown if it rejects the model.",
      engineInstalled: "Installed",
      engineNeedsInstall: "Needs install",
      engineNeedsKey: "Needs key",
      engineAvailable: "Available",
      engineNotInstalled: "Not installed",
      engineKeyMissing: "Key missing",
      engineUnsupported: "Unsupported",
      engineTag: "ENGINE",
      ghostTag: "GHOST",
      clickToInstall: "click to install",
      installLine: "Not installed · click to install",
      keyLine: "Key missing · click to add a key",
      installingLine: "Installing {pkg}…",
      installFailedLine: "Install failed · {error}",
      addKey: "Add key",
      addKeyTitle: "Add a {name} key",
      addKeyBody: "{name} needs an API key before it can run. Settings → Engine has the key field and the Base URL.",
      openSettings: "Open Settings",
      openingSettings: "Opening Settings → Engine…",
      installTitle: "Install {name}",
      installBody: "This runs npm install -g {pkg}. The package installs globally for your user and downloads from the network.",
      installConfirm: "Install",
      installCancel: "Cancel",
      installingStatus: "Installing {pkg}…",
      installedStatus: "Installed {name}. The card is ready to equip.",
      installFailedStatus: "Install failed: {error}",
      installNotDetected: "{name} was installed but the CLI was not found on PATH. Restart AIPA or check your PATH.",
      npmMissing: "npm was not found. Install Node.js (which includes npm), then try again.",
      engineRemoved: "Engine removed from the loadout. The last selected engine is still in use.",
      engineHint: "Equipping an engine also selects it for the next turn.",
      family: "ENGINE FAMILY",
      saveEngineUnavailable: "That engine is not available.",
      legacy: "LEGACY",
      fixed: "FIXED",
      modelDesc: "Runs the next turn on this model.",
      modelFamilyLine: "Engine family: {family}.",
      noDescription: "No description.",
      rarityCommon: "COMMON",
      rarityUncommon: "UNCOMMON",
      rarityRare: "RARE",
      rarityEpic: "EPIC",
      rarityLegendary: "LEGENDARY",
      hint: "Drag to a slot · double-click to equip · Enter equips · Delete unequips",
      inspectHint: "Click or focus a card to inspect it.",
      source: "SOURCE",
      skillId: "SKILL ID",
      modelId: "MODEL ID",
      engineId: "ENGINE ID",
      status: "STATUS",
      equipped: "Equipped",
      notEquipped: "Not equipped",
      personal: "PERSONAL",
      project: "PROJECT",
      unequipHint: "Double-click or press Delete to unequip.",
      emptySlotTitle: "Empty slot",
      emptySlotBody: "Drag a matching card here, or focus a card and press Enter.",
      wrongCategory: "That card does not fit this slot.",
      allSlotsFull: "All four skill slots are full.",
      legacyHint: "Claude Code is a legacy engine; this build cannot equip it.",
      engineFixed: "Codex is the fixed engine in this build.",
      alreadyEquipped: "Already equipped.",
      locked: "LOCKED",
      requires: "Requires {missing}",
      requiresLabel: "REQUIRES",
      installLabel: "INSTALL",
      unknownRequirement: "missing requirements",
      unavailableStatus: "Unavailable: requires {missing}. Replace it with another skill.",
      replaceHint: "Drop another skill on its slot to replace it.",
      equippedStatus: "Equipped: {name}",
      unequippedStatus: "Removed from loadout.",
      saved: "Loadout saved.",
      saveFailed: "Could not save the loadout.",
      noModels: "No models available.",
      noSkills: "No skills installed yet.",
      noMatches: "No matching cards.",
      countLabel: "slots filled",
    },
    zh: {
      eyebrow: "技能",
      scope: "装备",
      inventory: "背包",
      engines: "引擎",
      models: "模型",
      skills: "技能",
      searchPlaceholder: "搜索背包",
      searchLabel: "搜索背包",
      clearSearch: "清除搜索",
      filterGroup: "范围",
      filterAll: "全部",
      filterPersonal: "个人",
      filterProject: "项目",
      engine: "引擎",
      model: "模型",
      skill: "技能",
      slotEmpty: "空",
      engineCodex: "Codex",
      engineCodexDesc: "主引擎，每一轮通过 Codex app-server 运行。",
      engineClaude: "Claude Code",
      engineClaudeDesc: "Claude Code CLI，每一轮通过旧版 CLI 桥运行。",
      engineGemini: "Gemini CLI",
      engineGeminiDesc: "Gemini CLI，通过无头 stream-json 模式输出文本与工具调用。",
      engineQwen: "Qwen Code",
      engineQwenDesc: "Qwen Code CLI，通过无头 stream-json 模式输出文本与工具调用。",
      engineDeepseek: "DeepSeek",
      engineDeepseekDesc: "DeepSeek API，通过 OpenAI 兼容端点进行纯文本回合。",
      engineCodexStrengths: "改代码与工具调用最快；审批与沙箱控制完善；使用你的 OpenAI 密钥。",
      engineCodexLacks: "需要付费 API 密钥；没有本地或离线模式。",
      engineClaudeStrengths: "长上下文，擅长多文件精细修改；工具、钩子与审批流程成熟。",
      engineClaudeLacks: "需要 Anthropic 密钥或订阅；启动比 Codex 重。",
      engineGeminiStrengths: "超长上下文，适合整库阅读；有免费额度，输出速度快。",
      engineGeminiLacks: "需要安装 Gemini CLI；审批控制比 Codex 简单。",
      engineQwenStrengths: "中文理解与生成强；token 便宜；长上下文适合写代码。",
      engineQwenLacks: "需要安装 Qwen Code CLI；工具生态较小。",
      engineDeepseekStrengths: "每 token 最便宜；中文推理好；通过 OpenAI 兼容端点进行纯文本回合。",
      engineDeepseekLacks: "纯文本：此版本没有本地文件工具与审批。",
      strengthsLabel: "优势",
      lacksLabel: "短板",
      equipLabel: "装备",
      modelMismatchHint: "{engine} 引擎可能不支持 {model}；若被拒绝，会显示引擎自身的错误。",
      engineInstalled: "已安装",
      engineNeedsInstall: "需要安装",
      engineNeedsKey: "需要密钥",
      engineAvailable: "可用",
      engineNotInstalled: "未安装",
      engineKeyMissing: "缺少密钥",
      engineUnsupported: "不支持",
      engineTag: "引擎",
      ghostTag: "待安装",
      clickToInstall: "点击安装",
      installLine: "未安装 · 点击安装",
      keyLine: "缺少密钥 · 点击添加",
      installingLine: "正在安装 {pkg}…",
      installFailedLine: "安装失败 · {error}",
      addKey: "添加密钥",
      addKeyTitle: "添加 {name} 密钥",
      addKeyBody: "{name} 需要 API 密钥才能运行。设置 → 引擎 中有密钥与 Base URL 输入框。",
      openSettings: "打开设置",
      openingSettings: "正在打开 设置 → 引擎…",
      installTitle: "安装 {name}",
      installBody: "将执行 npm install -g {pkg}。该包会全局安装到你的用户目录，并从网络下载。",
      installConfirm: "安装",
      installCancel: "取消",
      installingStatus: "正在安装 {pkg}…",
      installedStatus: "已安装 {name}，卡片可以装备了。",
      installFailedStatus: "安装失败：{error}",
      installNotDetected: "{name} 已安装，但在 PATH 中找不到该 CLI。请重启 AIPA 或检查 PATH。",
      npmMissing: "找不到 npm。请先安装 Node.js（包含 npm）后重试。",
      engineRemoved: "已从装备中卸下引擎。最后选择的引擎仍在使用。",
      engineHint: "装备引擎同时会把它设为下一轮使用的引擎。",
      family: "引擎家族",
      saveEngineUnavailable: "该引擎当前不可用。",
      legacy: "旧版",
      fixed: "固定",
      modelDesc: "下一轮使用此模型运行。",
      modelFamilyLine: "引擎家族：{family}。",
      noDescription: "没有描述。",
      rarityCommon: "普通",
      rarityUncommon: "精良",
      rarityRare: "稀有",
      rarityEpic: "史诗",
      rarityLegendary: "传说",
      hint: "拖到槽位 · 双击装备 · Enter 装备 · Delete 卸下",
      inspectHint: "点击或聚焦卡片查看详情。",
      source: "来源",
      skillId: "技能 ID",
      modelId: "模型 ID",
      engineId: "引擎 ID",
      status: "状态",
      equipped: "已装备",
      notEquipped: "未装备",
      personal: "个人",
      project: "项目",
      unequipHint: "双击或按 Delete 卸下。",
      emptySlotTitle: "空槽位",
      emptySlotBody: "把对应类别的卡片拖到这里，或聚焦卡片后按 Enter。",
      wrongCategory: "这张卡片不能放进这个槽位。",
      allSlotsFull: "四个技能槽位都已装满。",
      legacyHint: "Claude Code 是旧版引擎，此版本无法装备。",
      engineFixed: "此版本固定使用 Codex 引擎。",
      alreadyEquipped: "已经装备。",
      locked: "不可用",
      requires: "需要 {missing}",
      requiresLabel: "需要",
      installLabel: "安装",
      unknownRequirement: "缺少依赖",
      unavailableStatus: "不可用：需要 {missing}。请用其他技能替换。",
      replaceHint: "将其他技能拖到该槽位即可替换。",
      equippedStatus: "已装备：{name}",
      unequippedStatus: "已从装备中卸下。",
      saved: "装备已保存。",
      saveFailed: "无法保存装备。",
      noModels: "没有可用模型。",
      noSkills: "还没有安装技能。",
      noMatches: "没有匹配的卡片。",
      countLabel: "个槽位已装备",
    },
    ko: {
      eyebrow: "스킬",
      scope: "장비",
      inventory: "인벤토리",
      engines: "엔진",
      models: "모델",
      skills: "스킬",
      searchPlaceholder: "인벤토리 검색",
      searchLabel: "인벤토리 검색",
      clearSearch: "검색 지우기",
      filterGroup: "범위",
      filterAll: "전체",
      filterPersonal: "개인",
      filterProject: "프로젝트",
      engine: "엔진",
      model: "모델",
      skill: "스킬",
      slotEmpty: "비어 있음",
      engineCodex: "Codex",
      engineCodexDesc: "기본 엔진입니다. 각 턴을 Codex app-server로 실행합니다.",
      engineClaude: "Claude Code",
      engineClaudeDesc: "Claude Code CLI입니다. 각 턴을 레거시 CLI 브리지로 실행합니다.",
      engineGemini: "Gemini CLI",
      engineGeminiDesc: "Gemini CLI입니다. 헤드리스 stream-json 모드로 텍스트와 도구 호출을 출력합니다.",
      engineQwen: "Qwen Code",
      engineQwenDesc: "Qwen Code CLI입니다. 헤드리스 stream-json 모드로 텍스트와 도구 호출을 출력합니다.",
      engineDeepseek: "DeepSeek",
      engineDeepseekDesc: "DeepSeek API입니다. OpenAI 호환 엔드포인트로 텍스트 전용 턴을 실행합니다.",
      engineCodexStrengths: "코드 수정과 도구 호출이 가장 빠르고, 승인·샌드박스 제어가 탄탄합니다. OpenAI 키로 실행합니다.",
      engineCodexLacks: "유료 API 키 필요, 로컬·오프라인 모드 없음.",
      engineClaudeStrengths: "긴 컨텍스트로 여러 파일을 꼼꼼히 수정하고, 도구·훅·승인 흐름이 성숙합니다.",
      engineClaudeLacks: "Anthropic 키나 플랜 필요, Codex보다 시작이 무겁습니다.",
      engineGeminiStrengths: "초장문 컨텍스트로 저장소 전체를 읽기 좋고, 무료 한도와 빠른 출력이 있습니다.",
      engineGeminiLacks: "Gemini CLI 설치 필요, 승인 제어는 Codex보다 단순합니다.",
      engineQwenStrengths: "중국어 이해·생성에 강하고 토큰이 저렴하며, 긴 컨텍스트로 코딩에 적합합니다.",
      engineQwenLacks: "Qwen Code CLI 설치 필요, 도구 생태계가 작습니다.",
      engineDeepseekStrengths: "토큰당 가장 저렴하고 중국어 추론이 좋으며, OpenAI 호환 엔드포인트로 텍스트 턴을 실행합니다.",
      engineDeepseekLacks: "텍스트 전용: 이 빌드에는 로컬 파일 도구와 승인이 없습니다.",
      strengthsLabel: "강점",
      lacksLabel: "아쉬운 점",
      equipLabel: "장착",
      modelMismatchHint: "{engine} 엔진이 {model} 모델을 지원하지 않을 수 있습니다. 거부되면 엔진의 오류가 표시됩니다.",
      engineInstalled: "설치됨",
      engineNeedsInstall: "설치 필요",
      engineNeedsKey: "키 필요",
      engineAvailable: "사용 가능",
      engineNotInstalled: "설치되지 않음",
      engineKeyMissing: "키 없음",
      engineUnsupported: "지원되지 않음",
      engineTag: "엔진",
      ghostTag: "설치 대기",
      clickToInstall: "클릭하여 설치",
      installLine: "설치되지 않음 · 클릭하여 설치",
      keyLine: "키 없음 · 클릭하여 추가",
      installingLine: "{pkg} 설치 중…",
      installFailedLine: "설치 실패 · {error}",
      addKey: "키 추가",
      addKeyTitle: "{name} 키 추가",
      addKeyBody: "{name}을(를) 실행하려면 API 키가 필요합니다. 설정 → 엔진에 키와 Base URL 입력란이 있습니다.",
      openSettings: "설정 열기",
      openingSettings: "설정 → 엔진 여는 중…",
      installTitle: "{name} 설치",
      installBody: "npm install -g {pkg}를 실행합니다. 패키지는 사용자 전역에 설치되며 네트워크에서 다운로드됩니다.",
      installConfirm: "설치",
      installCancel: "취소",
      installingStatus: "{pkg} 설치 중…",
      installedStatus: "{name} 설치 완료. 카드를 장착할 수 있습니다.",
      installFailedStatus: "설치 실패: {error}",
      installNotDetected: "{name}이(가) 설치되었지만 PATH에서 CLI를 찾지 못했습니다. AIPA를 재시작하거나 PATH를 확인하세요.",
      npmMissing: "npm을 찾지 못했습니다. Node.js(npm 포함)를 설치한 뒤 다시 시도하세요.",
      engineRemoved: "장비에서 엔진을 해제했습니다. 마지막으로 선택한 엔진은 계속 사용됩니다.",
      engineHint: "엔진을 장착하면 다음 턴의 엔진으로도 선택됩니다.",
      family: "엔진 계열",
      saveEngineUnavailable: "해당 엔진을 사용할 수 없습니다.",
      legacy: "레거시",
      fixed: "고정",
      modelDesc: "다음 턴을 이 모델로 실행합니다.",
      modelFamilyLine: "엔진 계열: {family}.",
      noDescription: "설명이 없습니다.",
      rarityCommon: "일반",
      rarityUncommon: "고급",
      rarityRare: "희귀",
      rarityEpic: "영웅",
      rarityLegendary: "전설",
      hint: "슬롯으로 끌기 · 더블클릭 장착 · Enter 장착 · Delete 해제",
      inspectHint: "카드를 클릭하거나 포커스해 확인하세요.",
      source: "출처",
      skillId: "스킬 ID",
      modelId: "모델 ID",
      engineId: "엔진 ID",
      status: "상태",
      equipped: "장착됨",
      notEquipped: "장착 안 됨",
      personal: "개인",
      project: "프로젝트",
      unequipHint: "더블클릭하거나 Delete로 해제하세요.",
      emptySlotTitle: "빈 슬롯",
      emptySlotBody: "맞는 카드를 여기로 끌거나 카드에 포커스한 뒤 Enter를 누르세요.",
      wrongCategory: "이 카드는 이 슬롯에 맞지 않습니다.",
      allSlotsFull: "네 개의 스킬 슬롯이 모두 찼습니다.",
      legacyHint: "Claude Code는 레거시 엔진이라 이 빌드에서는 장착할 수 없습니다.",
      engineFixed: "이 빌드는 Codex 엔진을 고정으로 사용합니다.",
      alreadyEquipped: "이미 장착되어 있습니다.",
      locked: "잠김",
      requires: "{missing} 필요",
      requiresLabel: "필요",
      installLabel: "설치",
      unknownRequirement: "필요 사항 누락",
      unavailableStatus: "사용 불가: {missing} 필요. 다른 스킬로 교체하세요.",
      replaceHint: "슬롯에 다른 스킬을 놓아 교체하세요.",
      equippedStatus: "장착: {name}",
      unequippedStatus: "장비에서 해제했습니다.",
      saved: "장비를 저장했습니다.",
      saveFailed: "장비를 저장하지 못했습니다.",
      noModels: "사용 가능한 모델이 없습니다.",
      noSkills: "아직 설치된 스킬이 없습니다.",
      noMatches: "일치하는 카드가 없습니다.",
      countLabel: "슬롯 장착됨",
    },
  };

  var RARITY_LABEL = {
    common: "rarityCommon",
    uncommon: "rarityUncommon",
    rare: "rarityRare",
    epic: "rarityEpic",
    legendary: "rarityLegendary",
  };

  // Stroke-only marks. The panel never loads an asset; a skill's mark is
  // picked by the same hash that picks its rarity, so the same id always looks
  // the same and no icon field is required from `skills:list`.
  var SKILL_RUNES = [
    '<path d="M12 3.4 20.6 12 12 20.6 3.4 12z"/><path d="M12 7.2v9.6M7.2 12h9.6"/>',
    '<path d="M12 3.2v17.6M4.4 7.4l15.2 9.2M19.6 7.4 4.4 16.6"/>',
    '<path d="M12 3.2 14.2 9.8 20.8 12l-6.6 2.2L12 20.8 9.8 14.2 3.2 12l6.6-2.2z"/>',
    '<path d="M5.2 19.2 12 4.4l6.8 14.8z"/><path d="M8.4 14.2h7.2"/>',
    '<path d="M4.4 12a7.6 7.6 0 1 0 15.2 0 7.6 7.6 0 0 0-15.2 0z"/><path d="M12 7.4v9.2M7.4 12h9.2"/>',
    '<path d="M12 3.4 5.4 6.2v5.1c0 4 2.7 7 6.6 9.1 3.9-2.1 6.6-5.1 6.6-9.1V6.2z"/><path d="M9 9.3l6 5.4M15 9.3l-6 5.4"/>',
  ];

  var ANVIL_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 8.4h15.6l-1.6 4.2h-4.4v2.4h3.4l1.4 4.4H5.4l1.4-4.4h3.4v-2.4H5.8z"/><path d="M12 2.8v2.2M9.6 3.8l1.5 1.5M14.4 3.8l-1.5 1.5"/></svg>';
  var MODEL_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6.2" y="6.2" width="11.6" height="11.6" rx="1.2"/><path d="M9.4 9.4h5.2v5.2H9.4z"/><path d="M9 3.4v2.8M15 3.4v2.8M9 17.8v2.8M15 17.8v2.8M3.4 9h2.8M17.8 9h2.8M3.4 15h2.8M17.8 15h2.8"/></svg>';
  var CLAUDE_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.8" y="4.6" width="16.4" height="14.8" rx="1.4"/><path d="M7.4 9.2l3 2.8-3 2.8M12.6 14.8h4"/></svg>';
  var GEMINI_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2 14.2 9.8 20.8 12l-6.6 2.2L12 20.8 9.8 14.2 3.2 12l6.6-2.2z"/></svg>';
  var QWEN_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7.6"/><path d="M12 4.4v15.2M4.4 12h15.2"/><path d="M7.4 7.4l9.2 9.2"/></svg>';
  var DEEPSEEK_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 12c2.4-4.4 5.3-6.6 8.6-6.6s6.2 2.2 8.6 6.6c-2.4 4.4-5.3 6.6-8.6 6.6S5.8 16.4 3.4 12z"/><circle cx="12" cy="12" r="2.4"/></svg>';
  var ENGINE_MARKS = {
    codex: ANVIL_MARK,
    claude: CLAUDE_MARK,
    gemini: GEMINI_MARK,
    qwen: QWEN_MARK,
    deepseek: DEEPSEEK_MARK,
  };

  function langOf() {
    var code = (document.documentElement.lang || "en").toLowerCase();
    if (code.indexOf("zh") === 0) return "zh";
    if (code.indexOf("ko") === 0) return "ko";
    return "en";
  }

  function fold(value) {
    return String(value == null ? "" : value).toLowerCase();
  }

  function hashId(value) {
    var hash = 0x811c9dc5;
    var text = String(value == null ? "" : value);
    for (var i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  function rarityOf(seed) {
    var bucket = hashId(seed) % 100;
    if (bucket < 50) return "common";
    if (bucket < 75) return "uncommon";
    if (bucket < 90) return "rare";
    if (bucket < 97) return "epic";
    return "legendary";
  }

  function baseName(value) {
    var text = typeof value === "string" ? value : "";
    var parts = text.split(/[\\/]/);
    return parts.length ? parts[parts.length - 1] : "";
  }

  function skillIdOf(row) {
    return row.source + ":" + row.skillDir;
  }

  function normalizeSkillRow(raw) {
    if (!raw || typeof raw !== "object") return null;
    var dirPath = typeof raw.dirPath === "string" ? raw.dirPath : "";
    if (!dirPath) return null;
    var fileName = typeof raw.fileName === "string" && raw.fileName
      ? raw.fileName
      : baseName(dirPath);
    var name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fileName;
    if (!name) return null;
    var source = raw.source === "project" ? "project" : "personal";
    var skillDir = typeof raw.skillDir === "string" ? raw.skillDir : fileName;
    // Older main processes have no `available` field; treat the skill as usable
    // so an upgraded renderer does not lock every card before main is rebuilt.
    var available = raw.available !== false;
    var missing = Array.isArray(raw.missing)
      ? raw.missing.filter(function (entry) {
        return typeof entry === "string" && entry.length > 0;
      })
      : [];
    return {
      kind: "skill",
      id: source + ":" + skillDir,
      name: name,
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      source: source,
      dirPath: dirPath,
      fileName: fileName,
      skillDir: skillDir,
      sourceConversation: typeof raw.sourceConversation === "string" ? raw.sourceConversation : "",
      sourceTitle: typeof raw.sourceTitle === "string" ? raw.sourceTitle : "",
      installHint: typeof raw.installHint === "string" ? raw.installHint.trim() : "",
      available: available,
      missing: missing,
      locked: !available,
      selectable: true,
    };
  }

  function normalizeModelCard(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = typeof raw.id === "string" ? raw.id.trim().slice(0, 200) : "";
    if (!id) return null;
    // The family is computed once in main (`engines/model-family.ts`) and
    // travels with every catalogue row; the panel never re-guesses a prefix.
    var family = typeof raw.family === "string" && ENGINE_IDS.indexOf(raw.family) !== -1
      ? raw.family
      : "";
    return {
      kind: "model",
      id: id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
      family: family,
      selectable: true,
    };
  }

  function emptyLoadout() {
    return { engine: "codex", model: null, skills: [null, null, null, null] };
  }

  function normalizeLoadout(raw) {
    var out = emptyLoadout();
    if (!raw || typeof raw !== "object") return out;
    if (raw.engine === null) out.engine = null;
    else if (typeof raw.engine === "string" && ENGINE_IDS.indexOf(raw.engine) !== -1) {
      out.engine = raw.engine;
    }
    if (typeof raw.model === "string" && raw.model) out.model = raw.model;
    var seen = Object.create(null);
    if (Array.isArray(raw.skills)) {
      for (var i = 0; i < SLOT_COUNT; i += 1) {
        var id = raw.skills[i];
        if (typeof id === "string" && id && !seen[id]) {
          out.skills[i] = id;
          seen[id] = true;
        }
      }
    }
    return out;
  }

  function sameLoadout(a, b) {
    return a.engine === b.engine && a.model === b.model &&
      a.skills.join("\u0000") === b.skills.join("\u0000");
  }

  function clampSlot(index) {
    var value = Number(index);
    return isFinite(value) && value >= 0 && value < SLOT_COUNT ? Math.floor(value) : -1;
  }

  function markFor(kind, id) {
    if (kind === "engine") return ENGINE_MARKS[id] || ANVIL_MARK;
    if (kind === "model") return MODEL_MARK;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
      SKILL_RUNES[hashId(id) % SKILL_RUNES.length] + "</svg>";
  }

  function categoryGlyph(kind) {
    if (kind === "engine") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8.6h14l-1.4 3.8h-4v2.2h3l1.2 4H6.2l1.2-4h3v-2.2h-4z"/></svg>';
    }
    if (kind === "model") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6.6" y="6.6" width="10.8" height="10.8" rx="1"/><path d="M9.6 9.6h4.8v4.8H9.6z"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6l2 6.4 6.4 2-6.4 2-2 6.4-2-6.4-6.4-2 6.4-2z"/></svg>';
  }

  function mount(host, options) {
    var hostOptions = options || {};
    var sh = host.attachShadow({ mode: "open" });
    sh.innerHTML = '<link rel="stylesheet" href="pet-skills-panel.css">' +
      '<link rel="stylesheet" href="sao-dialog.css">' + TEMPLATE;
    if (hostOptions.mode) host.dataset.mode = hostOptions.mode;

    var api = window.skillsPanelAPI || null;

    var panel = sh.getElementById("panel");
    var eyebrowEl = sh.getElementById("eyebrow");
    var countEl = sh.getElementById("count");
    var scopeEl = sh.getElementById("scope");
    var filterEl = sh.getElementById("filter");
    var searchInput = sh.getElementById("searchInput");
    var searchClear = sh.getElementById("searchClear");
    var scopeFilter = sh.getElementById("scopeFilter");
    var scopeButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg"));
    var bodyEl = sh.getElementById("body");
    var dollEl = sh.getElementById("doll");
    var figureCaption = sh.getElementById("figureCaption");
    var statEl = sh.getElementById("stat");
    var inventoryEl = sh.getElementById("inventory");
    var invTitleEl = sh.getElementById("invTitle");
    var invCountEl = sh.getElementById("invCount");
    var engineGroup = sh.getElementById("engineGroup");
    var modelGroup = sh.getElementById("modelGroup");
    var skillGroup = sh.getElementById("skillGroup");
    var footNoteEl = sh.getElementById("footNote");
    var tipEl = sh.getElementById("engineTip");
    var dialogLayer = sh.getElementById("dialogLayer");
    var slotEls = [
      sh.getElementById("slotEngine"),
      sh.getElementById("slotModel"),
      sh.getElementById("slotSkill0"),
      sh.getElementById("slotSkill1"),
      sh.getElementById("slotSkill2"),
      sh.getElementById("slotSkill3"),
    ];

    var state = {
      rows: [],
      models: [],
      engines: [],
      installPackages: {},
      installs: {},
      loadout: emptyLoadout(),
      // The persisted engine preference. It is what runs a turn when the
      // engine slot is explicitly empty, so it participates in the pair checks.
      selectedEngine: "codex",
      query: "",
      scope: "all",
      inspect: null,
      // The engine card the last pointer click selected. Hover never sets it;
      // a click selects (and explains) a card, and only a click on the already
      // selected engine card equips it.
      selectedEngineCard: "",
      // The engine card whose tooltip is open (hover or focus) and the timer
      // that closes it after the pointer leaves. One tooltip at a time.
      tipCard: "",
      tipTimer: null,
      clickEquip: null,
      drag: null,
      seal: null,
      pendingFocus: "",
      saveSeq: 0,
      saveChain: Promise.resolve(),
      dialog: null,
      dialogTimer: null,
      closing: false,
      booted: false,
      heightFrame: null,
      statusTimer: null,
      statusText: "",
      statusError: false,
      sealTimer: null,
      unsubscribeInstall: null,
    };
    var observer = null;

    if (api && typeof api.onInstallProgress === "function") {
      try { state.unsubscribeInstall = api.onInstallProgress(onInstallProgress); } catch (err) {
        state.unsubscribeInstall = null;
      }
    }

    function t() { return STRINGS[langOf()] || STRINGS.en; }

    function fmt(template, values) {
      var out = String(template || "");
      for (var key in values) {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
          out = out.split("{" + key + "}").join(String(values[key]));
        }
      }
      return out;
    }

    function rarityText(rarity) {
      return t()[RARITY_LABEL[rarity] || "rarityCommon"];
    }

    function missingText(card) {
      return card && card.missing && card.missing.length
        ? card.missing.join(", ")
        : t().unknownRequirement;
    }

    function unavailableText(card) {
      return fmt(t().unavailableStatus, { missing: missingText(card) });
    }

    function engineStatusById(id) {
      for (var i = 0; i < state.engines.length; i += 1) {
        if (state.engines[i] && state.engines[i].id === id) return state.engines[i];
      }
      return null;
    }

    function fallbackEngineStatus(id) {
      // Before the first load (or against an older main process) paint the
      // registry vocabulary, with only the bundled engines usable.
      var available = id === "codex" || id === "claude";
      return {
        id: id,
        available: available,
        reason: available ? "ok" : "not_installed",
        installHint: "",
        hasKey: available,
      };
    }

    function engineStatusFor(id) {
      return engineStatusById(id) || (id ? fallbackEngineStatus(id) : null);
    }

    // The engine the next turn will actually run: the equipped slot when there
    // is one, otherwise the persisted preference (removing the engine card is
    // equipment-only and never clears that preference).
    function effectiveEngineId() {
      return state.loadout.engine || state.selectedEngine || "codex";
    }

    function familyLabel(family) {
      return t()[ENGINE_NAME_KEY[family]] || family || t().model;
    }

    // Model cards are never locked now (a model is independent of the engine), so
// only skills carry a real lock reason. Kept for the skill slot/card paths.
    function cardLockText(card) {
      if (!card) return "";
      if (card.kind === "model") return card.lockText || "";
      return unavailableText(card);
    }

    function engineReasonText(status) {
      var reason = status && status.reason;
      if (reason === "not_installed") return t().engineNotInstalled;
      if (reason === "key_missing" || reason === "not_authenticated") return t().engineKeyMissing;
      if (reason === "unsupported") return t().engineUnsupported;
      return t().engineAvailable;
    }

    // The stat panel states an engine's availability in plain terms so the
    // copy and the registry can never drift apart: installed, needs install,
    // needs key, or unsupported.
    function engineStatusLabel(card) {
      if (!card || card.available) return t().engineInstalled;
      if (card.reason === "not_installed") return t().engineNeedsInstall;
      if (card.reason === "key_missing" || card.reason === "not_authenticated") return t().engineNeedsKey;
      if (card.reason === "unsupported") return t().engineUnsupported;
      return t().engineNeedsInstall;
    }

    function engineCards() {
      var copy = t();
      var out = [];
      var seen = Object.create(null);
      for (var i = 0; i < state.engines.length; i += 1) {
        var status = state.engines[i];
        if (!status || typeof status.id !== "string" || seen[status.id]) continue;
        if (ENGINE_IDS.indexOf(status.id) === -1) continue;
        seen[status.id] = true;
        out.push(engineCard(status));
      }
      if (!out.length) {
        for (var j = 0; j < ENGINE_IDS.length; j += 1) out.push(engineCard(fallbackEngineStatus(ENGINE_IDS[j])));
      }
      out.sort(function (a, b) {
        return ENGINE_IDS.indexOf(a.id) - ENGINE_IDS.indexOf(b.id);
      });
      return out;
    }

    function engineCard(status) {
      var copy = t();
      var id = status.id;
      var available = status.available === true;
      var pkg = state.installPackages[id] || "";
      var action = "";
      if (!available) {
        if (status.reason === "not_installed" && pkg) action = "install";
        else if (status.reason === "key_missing" || status.reason === "not_authenticated") action = "add-key";
        else action = "hint";
      }
      return {
        kind: "engine",
        id: id,
        name: copy[ENGINE_NAME_KEY[id]] || status.label || id,
        description: copy[ENGINE_DESC_KEY[id]] || status.degradedNotice || t().noDescription,
        // The stat panel's strengths/lacks copy is per fix engine id, not a
        // registry field: the registry knows availability, not what an engine
        // is good at. Missing copy falls back to the one-line description.
        strengths: copy[ENGINE_STRENGTHS_KEY[id]] || "",
        lacks: copy[ENGINE_LACKS_KEY[id]] || "",
        available: available,
        ghost: !available,
        reason: status.reason || (available ? "ok" : "not_installed"),
        installPackage: pkg,
        installHint: typeof status.installHint === "string" ? status.installHint : "",
        action: action,
        hasKey: status.hasKey === true,
        // Ghost cards stay selectable so they are real buttons: focusable,
        // clickable and inspectable. `ghost` is what forbids drag/equip.
        selectable: true,
        rarity: ENGINE_RARITY[id] || rarityOf("engine:" + id),
      };
    }

    function installStateOf(id) {
      return state.installs[id] || null;
    }

    function ghostLineText(card) {
      if (!card || !card.ghost) return "";
      var install = installStateOf(card.id);
      if (install && install.phase === "installing") {
        return fmt(t().installingLine, { pkg: install.pkg || card.installPackage || card.name });
      }
      if (install && install.phase === "failed") {
        return fmt(t().installFailedLine, { error: install.error || t().engineNotInstalled });
      }
      if (card.action === "install") return t().installLine;
      if (card.action === "add-key") return t().keyLine;
      if (card.reason === "not_installed") return t().engineNotInstalled;
      return engineReasonText(card) + (card.installHint ? " · " + card.installHint : "");
    }

    function ghostActionLabel(card) {
      var install = installStateOf(card.id);
      if (install && install.phase === "installing") {
        var status = fmt(t().installingLine, { pkg: install.pkg || card.installPackage || card.name });
        return install.detail ? status + " " + install.detail : status;
      }
      if (install && install.phase === "failed") {
        return fmt(t().installFailedLine, { error: install.error || t().engineNotInstalled });
      }
      if (card.action === "install") {
        return t().installLine + (card.installPackage ? " (" + card.installPackage + ")" : "");
      }
      if (card.action === "add-key") return t().keyLine;
      return ghostLineText(card);
    }

    function skillCards() {
      return state.rows.map(function (row) {
        var card = {
          kind: "skill",
          id: row.id,
          name: row.name,
          description: row.description || t().noDescription,
          // A locked card is still selectable: it must be focusable to explain
          // why it cannot be equipped, and an equipped-then-locked slot must
          // remain visible until the user replaces or clears it.
          selectable: true,
          locked: row.available === false,
          missing: row.missing,
          installHint: row.installHint,
          rarity: rarityOf("skill:" + row.id),
          row: row,
        };
        return card;
      });
    }

    function modelCards() {
      return state.models.map(function (model) {
        // A model is independent of the engine: every card is equippable under
        // every engine, available or not, same family or not. The family is a
        // display hint (the card's tag) and feeds the non-blocking mismatch
        // line; it never locks the card or switches the engine.
        var description = t().modelDesc;
        if (model.family && model.family !== effectiveEngineId()) {
          description += " " + fmt(t().modelFamilyLine, { family: familyLabel(model.family) });
        }
        return {
          kind: "model",
          id: model.id,
          name: model.name,
          family: model.family,
          description: description,
          selectable: true,
          locked: false,
          lockText: "",
          rarity: rarityOf("model:" + model.id),
        };
      });
    }

    // The equipped model's family, when it differs from the engine that will
    // run it. Drives the one-line, non-blocking hint in the stat panel and
    // engine tooltip; it never blocks a turn.
    function mismatchModel() {
      var modelId = state.loadout.model;
      if (!modelId) return null;
      var model = cardByKey("model", modelId);
      var family = model && model.family ? model.family : "";
      return family && family !== effectiveEngineId() ? model : null;
    }

    function mismatchHintText() {
      var model = mismatchModel();
      if (!model) return "";
      return fmt(t().modelMismatchHint, {
        engine: familyLabel(effectiveEngineId()),
        model: model.name || model.id,
      });
    }

    function allCards() {
      return engineCards().concat(modelCards(), skillCards());
    }

    function cardByKey(kind, id) {
      var cards = allCards();
      for (var i = 0; i < cards.length; i += 1) {
        if (cards[i].kind === kind && cards[i].id === id) return cards[i];
      }
      return null;
    }

    function equippedSlotFor(kind, id) {
      if (kind === "engine") return state.loadout.engine === id ? "engine" : "";
      if (kind === "model") return state.loadout.model === id ? "model" : "";
      var index = state.loadout.skills.indexOf(id);
      return index >= 0 ? "skill:" + index : "";
    }

    function isEquipped(card) {
      return equippedSlotFor(card.kind, card.id) !== "";
    }

    function equippedCount() {
      var count = state.loadout.engine ? 1 : 0;
      if (state.loadout.model) count += 1;
      for (var i = 0; i < SLOT_COUNT; i += 1) {
        if (state.loadout.skills[i]) count += 1;
      }
      return count;
    }

    function matchedSkills() {
      var query = fold(state.query);
      return skillCards().filter(function (card) {
        var row = card.row;
        if (state.scope === "personal" || state.scope === "project") {
          if (row.source !== state.scope) return false;
        }
        if (!query) return true;
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.description).indexOf(query) !== -1;
      });
    }

    function matchedModels() {
      var query = fold(state.query);
      if (!query) return modelCards();
      return modelCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 || fold(card.id).indexOf(query) !== -1;
      });
    }

    function matchedEngines() {
      var query = fold(state.query);
      if (!query) return engineCards();
      return engineCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.description).indexOf(query) !== -1;
      });
    }

    // ── Status / height ────────────────────────────────────────────────────
    function clearStatusTimer() {
      if (state.statusTimer) {
        clearTimeout(state.statusTimer);
        state.statusTimer = null;
      }
    }

    function showStatus(text, isError) {
      clearStatusTimer();
      state.statusText = text || "";
      state.statusError = isError === true;
      paintFoot();
      state.statusTimer = setTimeout(function () {
        state.statusTimer = null;
        state.statusText = "";
        state.statusError = false;
        paintFoot();
      }, 3200);
    }

    function paintFoot() {
      footNoteEl.textContent = state.statusText || t().hint;
      footNoteEl.classList.toggle("is-error", state.statusError);
    }

    function reportHeight() {
      if (state.closing) return;
      if (state.heightFrame) return;
      state.heightFrame = requestAnimationFrame(function () {
        state.heightFrame = null;
        if (typeof hostOptions.reportHeight !== "function") return;
        var rect = panel.getBoundingClientRect();
        var hiddenByScroll = Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight);
        hostOptions.reportHeight(Math.ceil(rect.height + hiddenByScroll));
      });
    }

    // ── Chrome ─────────────────────────────────────────────────────────────
    function paintChrome() {
      var copy = t();
      eyebrowEl.textContent = copy.eyebrow;
      panel.setAttribute("aria-label", copy.eyebrow);
      scopeEl.textContent = copy.scope;
      countEl.textContent = String(equippedCount()) + "/6";
      countEl.setAttribute("data-zero", equippedCount() === 0 ? "true" : "false");
      searchInput.placeholder = copy.searchPlaceholder;
      searchInput.setAttribute("aria-label", copy.searchLabel);
      searchClear.setAttribute("aria-label", copy.clearSearch);
      searchClear.title = copy.clearSearch;
      scopeFilter.setAttribute("aria-label", copy.filterGroup);
      for (var i = 0; i < scopeButtons.length; i += 1) {
        var btn = scopeButtons[i];
        var scope = btn.dataset.scope;
        btn.textContent = scope === "personal" ? copy.filterPersonal
          : scope === "project" ? copy.filterProject : copy.filterAll;
        var active = scope === state.scope;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      filterEl.classList.toggle("has-query", state.query.length > 0);
      if (searchInput.value !== state.query) searchInput.value = state.query;
      invTitleEl.textContent = copy.inventory;
      figureCaption.textContent = "CLAWD";
      paintFoot();
    }

    // ── Doll and slots ────────────────────────────────────────────────────
    function slotKind(el) {
      var kind = el.dataset.slot;
      return kind === "engine" || kind === "model" ? kind : "skill";
    }

    function slotIndex(el) {
      return slotKind(el) === "skill" ? clampSlot(el.dataset.index) : -1;
    }

    function slotId(el) {
      var kind = slotKind(el);
      if (kind === "engine") return state.loadout.engine;
      if (kind === "model") return state.loadout.model;
      var index = slotIndex(el);
      return index >= 0 ? state.loadout.skills[index] : null;
    }

    function slotLabel(el) {
      var kind = slotKind(el);
      if (kind === "skill") return t().skill + " " + (slotIndex(el) + 1);
      return kind === "engine" ? t().engine : t().model;
    }

    function paintSlots() {
      for (var i = 0; i < slotEls.length; i += 1) {
        var el = slotEls[i];
        var kind = slotKind(el);
        var id = slotId(el);
        var card = id ? cardByKey(kind, id) : null;
        var label = slotLabel(el);
        el.textContent = "";
        var cardLocked = !!card && (card.locked === true || card.ghost === true);
        el.classList.remove("is-sealing", "is-drop-ok", "is-drop-bad", "is-locked");
        el.setAttribute("aria-label", card
          ? label + ": " + card.name + ". " + (cardLocked
            ? (card.ghost
              ? ghostLineText(card)
              : card.kind === "model" ? cardLockText(card)
                : unavailableText(card) + " " + t().replaceHint)
            : t().unequipHint)
          : t().emptySlotTitle + " — " + label);
        if (card) {
          el.dataset.occupied = "true";
          el.dataset.rarity = card.rarity;
          el.dataset.locked = cardLocked ? "true" : "false";
          if (cardLocked) el.classList.add("is-locked");
          var mark = document.createElement("span");
          mark.className = "slot-mark";
          mark.innerHTML = markFor(card.kind, card.id);
          var body = document.createElement("span");
          body.className = "slot-body";
          var name = document.createElement("span");
          name.className = "slot-name";
          name.textContent = card.name;
          var meta = document.createElement("span");
          meta.className = "slot-meta";
          meta.textContent = card.locked
            ? fmt(t().requires, { missing: missingText(card) })
            : card.ghost
              ? engineReasonText(card)
              : card.kind === "skill" && card.row.source === "project"
                ? t().project : rarityText(card.rarity);
          body.appendChild(name);
          body.appendChild(meta);
          el.appendChild(mark);
          el.appendChild(body);
          if (state.seal && state.seal.kind === kind &&
              (kind !== "skill" || state.seal.index === slotIndex(el))) {
            el.classList.add("is-sealing");
          }
        } else {
          el.dataset.occupied = "false";
          el.dataset.locked = "false";
          delete el.dataset.rarity;
          var glyph = document.createElement("span");
          glyph.className = "slot-empty-glyph";
          glyph.innerHTML = categoryGlyph(kind);
          var emptyLabel = document.createElement("span");
          emptyLabel.className = "slot-empty-label";
          emptyLabel.textContent = kind === "skill"
            ? label : t().slotEmpty;
          el.appendChild(glyph);
          el.appendChild(emptyLabel);
        }
      }
    }

    function scheduleSealClear() {
      if (state.sealTimer) clearTimeout(state.sealTimer);
      state.sealTimer = setTimeout(function () {
        state.sealTimer = null;
        state.seal = null;
        for (var i = 0; i < slotEls.length; i += 1) slotEls[i].classList.remove("is-sealing");
      }, 680);
    }

    // ── Stat panel ────────────────────────────────────────────────────────
    function statRow(label, value) {
      var row = document.createElement("div");
      row.className = "stat-row";
      var key = document.createElement("span");
      key.className = "stat-key";
      key.textContent = label;
      var val = document.createElement("span");
      val.className = "stat-value";
      val.textContent = value;
      row.appendChild(key);
      row.appendChild(val);
      return row;
    }

    function paintStatForCard(card) {
      statEl.textContent = "";
      // Engine information lives only in the hover/focus tooltip, never here.
      // Selecting or focusing an engine leaves the stat panel on its idle hint;
      // skills and models keep their existing stat-panel behaviour.
      if (!card || card.kind === "engine") {
        statEl.classList.add("is-empty");
        statEl.textContent = t().inspectHint;
        return;
      }
      statEl.classList.remove("is-empty");
      var head = document.createElement("div");
      head.className = "stat-head";
      var mark = document.createElement("span");
      mark.className = "stat-mark";
      mark.innerHTML = markFor(card.kind, card.id);
      var titleWrap = document.createElement("span");
      titleWrap.className = "stat-title-wrap";
      var title = document.createElement("span");
      title.className = "stat-title";
      title.textContent = card.name;
      var rarity = document.createElement("span");
      rarity.className = "stat-rarity";
      rarity.dataset.rarity = card.rarity;
      rarity.textContent = rarityText(card.rarity);
      titleWrap.appendChild(title);
      titleWrap.appendChild(rarity);
      head.appendChild(mark);
      head.appendChild(titleWrap);
      statEl.appendChild(head);

      var desc = document.createElement("div");
      desc.className = "stat-desc";
      desc.textContent = card.description;
      statEl.appendChild(desc);

      // Engine info (strengths, lacks, status) lives only in the hover/focus
      // tooltip now; the stat panel under the doll never paints it. Skills keep
      // their description and lock notes below; models show a non-blocking
      // mismatch hint when their family differs from the running engine.
      if (card.ghost && card.kind !== "engine") {
        var ghostNote = document.createElement("div");
        ghostNote.className = "stat-note is-locked";
        ghostNote.textContent = ghostLineText(card);
        statEl.appendChild(ghostNote);
      } else if (card.locked) {
        var lockNote = document.createElement("div");
        lockNote.className = "stat-note is-locked";
        lockNote.textContent = unavailableText(card) + " " + t().replaceHint;
        statEl.appendChild(lockNote);
      }

      if (card.kind === "model") {
        var mismatch = mismatchModel();
        if (mismatch && mismatch.id === card.id) {
          var hint = document.createElement("div");
          hint.className = "stat-note is-mismatch";
          hint.textContent = mismatchHintText();
          statEl.appendChild(hint);
        }
      }

      var meta = document.createElement("div");
      meta.className = "stat-meta";
      if (card.kind === "skill") {
        meta.appendChild(statRow(t().source,
          card.row.source === "project" ? t().project : t().personal));
        meta.appendChild(statRow(t().skillId, card.id));
        if (card.locked) {
          meta.appendChild(statRow(t().requiresLabel, missingText(card)));
        }
        if (card.installHint) {
          meta.appendChild(statRow(t().installLabel, card.installHint));
        }
      } else if (card.kind === "model") {
        meta.appendChild(statRow(t().modelId, card.id));
        meta.appendChild(statRow(t().family, familyLabel(card.family)));
        if (card.locked) {
          meta.appendChild(statRow(t().requiresLabel, cardLockText(card)));
        }
      } else {
        // Unreachable for engines (engine cards return to the idle hint above);
        // kept so any future card kind still gets a neutral status row.
        meta.appendChild(statRow(t().status, isEquipped(card) ? t().equipped : t().notEquipped));
      }
      if (card.kind !== "engine") {
        meta.appendChild(statRow(t().status, card.ghost
          ? engineReasonText(card)
          : isEquipped(card) ? t().equipped : t().notEquipped));
      }
      statEl.appendChild(meta);
    }

    function paintStatForSlot(el) {
      statEl.textContent = "";
      var kind = slotKind(el);
      var id = slotId(el);
      if (id) {
        var card = cardByKey(kind, id);
        if (card) {
          paintStatForCard(card);
          return;
        }
      }
      statEl.classList.add("is-empty");
      var head = document.createElement("div");
      head.className = "stat-head is-empty";
      var title = document.createElement("span");
      title.className = "stat-title";
      title.textContent = t().emptySlotTitle;
      head.appendChild(title);
      var label = document.createElement("span");
      label.className = "stat-rarity";
      label.textContent = slotLabel(el);
      head.appendChild(label);
      statEl.appendChild(head);
      var body = document.createElement("div");
      body.className = "stat-desc";
      body.textContent = t().emptySlotBody;
      statEl.appendChild(body);
    }

    function paintInspect() {
      if (state.inspect && state.inspect.card) {
        paintStatForCard(cardByKey(state.inspect.card.kind, state.inspect.card.id));
        return;
      }
      if (state.inspect && state.inspect.slot) {
        paintStatForSlot(state.inspect.slot);
        return;
      }
      paintStatForCard(null);
    }

    // The engine card the user last clicked wears a quiet marker, so the stat
    // panel and the card it describes stay legibly paired.
    function markSelectedEngine() {
      var cards = sh.querySelectorAll(".card[data-kind='engine']");
      for (var i = 0; i < cards.length; i += 1) {
        var on = cards[i].dataset.id === state.selectedEngineCard;
        cards[i].dataset.selected = on ? "true" : "false";
        cards[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    }

    // ── Engine tooltip ─────────────────────────────────────────────────────
    // A game-item tooltip: name, one-line description, STRENGTHS, a one-line
    // LACKS and the availability status. It is absolutely positioned in the
    // panel (never in the body scroll flow), so it cannot push layout or
    // overlap the doll plate. It is clamped inside the 550px plate and flips
    // above the card when there is no room below. Keyboard focus opens the
    // same tooltip; mouseleave, blur, scroll and Escape close it.
    function clearTipTimer() {
      if (state.tipTimer) {
        clearTimeout(state.tipTimer);
        state.tipTimer = null;
      }
    }

    function hideEngineTooltip() {
      clearTipTimer();
      state.tipCard = "";
      if (!tipEl) return;
      tipEl.hidden = true;
      tipEl.textContent = "";
      // The stat panel still fills an idle hint for engines (they never occupy
      // it themselves); the tooltip's content is not echoed there.
    }

    // Re-render the open tooltip from the current model/engine pair. The
    // equipped model can change while an engine tooltip is open (drag, click,
    // unequip), and the mismatch line must follow it.
    function refreshEngineTooltip() {
      if (!state.tipCard || !tipEl || tipEl.hidden) return;
      var card = cardByKey("engine", state.tipCard);
      if (!card) {
        hideEngineTooltip();
        return;
      }
      buildEngineTooltip(card);
    }

    // Close after the pointer leaves, unless focus is still on the card (so a
    // keyboard user who tabs onto the card is not robbed of the tooltip).
    function scheduleHideEngineTooltip() {
      clearTipTimer();
      state.tipTimer = setTimeout(function () {
        state.tipTimer = null;
        var active = sh.activeElement;
        if (active && active.classList && active.classList.contains("card") &&
            active.dataset.kind === "engine" && active.dataset.id === state.tipCard) {
          return;
        }
        hideEngineTooltip();
      }, 90);
    }

    function buildEngineTooltip(card) {
      tipEl.textContent = "";
      var head = makeEl("div", "tip-head");
      var mark = makeEl("span", "tip-mark");
      mark.innerHTML = markFor("engine", card.id);
      var title = makeEl("span", "tip-title");
      title.textContent = card.name;
      var status = makeEl("span", "tip-status");
      status.dataset.state = card.available ? "ok" : card.reason === "unsupported" ? "bad" : "warn";
      status.textContent = engineStatusLabel(card);
      head.appendChild(mark);
      head.appendChild(title);
      head.appendChild(status);
      tipEl.appendChild(head);

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description;
      tipEl.appendChild(desc);

      function note(labelText, bodyText, modifier) {
        if (!bodyText) return;
        var row = makeEl("div", "tip-note" + (modifier ? " " + modifier : ""));
        var label = makeEl("span", "tip-note-label");
        label.textContent = labelText;
        var body = makeEl("span", "tip-note-body");
        body.textContent = bodyText;
        row.appendChild(label);
        row.appendChild(body);
        tipEl.appendChild(row);
      }
      note(t().strengthsLabel, card.strengths, "is-good");
      note(t().lacksLabel, card.lacks, "is-lacks");

      // A model paired with an engine of another family: a one-line,
      // non-blocking note; the engine's own error is what the chat shows.
      var mismatch = mismatchHintText();
      if (mismatch) {
        var hint = makeEl("div", "tip-note is-mismatch");
        hint.textContent = mismatch;
        tipEl.appendChild(hint);
      }

      if (card.ghost) {
        var ghost = makeEl("div", "tip-note is-locked");
        ghost.textContent = ghostLineText(card);
        tipEl.appendChild(ghost);
      }
    }

    function showEngineTooltip(card, anchorEl) {
      if (!tipEl || state.closing || !card) return;
      clearTipTimer();
      state.tipCard = card.id;
      buildEngineTooltip(card);
      tipEl.hidden = false;
      // Measure the real content before choosing a side, so the flip decision
      // uses the tooltip's true height rather than a guess.
      tipEl.style.left = "0px";
      tipEl.style.top = "0px";
      tipEl.dataset.side = "below";
      positionTooltip(anchorEl);
    }

    function overlaps(a, b) {
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }

    function positionTooltip(anchorEl) {
      if (!tipEl || tipEl.hidden || !anchorEl) return;
      var panelRect = panel.getBoundingClientRect();
      var cardRect = anchorEl.getBoundingClientRect();
      var tipRect = tipEl.getBoundingClientRect();
      var dollRect = dollEl ? dollEl.getBoundingClientRect() : null;
      var margin = 8;
      var gap = 6;

      var minLeft = panelRect.left + margin;
      var maxLeft = panelRect.right - margin - tipRect.width;
      if (maxLeft < minLeft) maxLeft = minLeft;
      var minTop = panelRect.top + margin;
      var maxTop = panelRect.bottom - margin - tipRect.height;
      if (maxTop < minTop) maxTop = minTop;

      function rectOf(left, top) {
        return { left: left, top: top, right: left + tipRect.width, bottom: top + tipRect.height };
      }

      // Candidate anchors, best first. The tooltip is a floating layer, so the
      // only hard rule is: inside the plate and not over the doll plate. Below
      // the card is preferred; above it when there is no room; then beside it
      // (to whichever side has more space) when neither vertical slot clears
      // the doll.
      var candidates = [
        { side: "below", left: cardRect.left, top: cardRect.bottom + gap },
        { side: "above", left: cardRect.left, top: cardRect.top - gap - tipRect.height },
        { side: "right", left: cardRect.right + gap, top: cardRect.top },
        { side: "left", left: cardRect.left - gap - tipRect.width, top: cardRect.top },
      ];
      var chosen = null;
      for (var i = 0; i < candidates.length; i += 1) {
        var c = candidates[i];
        var left = Math.max(minLeft, Math.min(c.left, maxLeft));
        var top = Math.max(minTop, Math.min(c.top, maxTop));
        var rect = rectOf(left, top);
        var inside = rect.left >= panelRect.left && rect.right <= panelRect.right &&
          rect.top >= panelRect.top && rect.bottom <= panelRect.bottom;
        if (!inside) continue;
        if (dollRect && overlaps(rect, dollRect)) continue;
        chosen = { side: c.side, left: left, top: top };
        break;
      }
      if (!chosen) {
        // Nothing clears the doll (a very short panel): fall back to the
        // below/above slot, clamped inside the plate, as before.
        var fallbackTop = tipRect.height > (panelRect.bottom - cardRect.bottom - gap - margin) &&
          (cardRect.top - panelRect.top) > (panelRect.bottom - cardRect.bottom)
          ? cardRect.top - gap - tipRect.height
          : cardRect.bottom + gap;
        chosen = {
          side: fallbackTop < cardRect.top ? "above" : "below",
          left: Math.max(minLeft, Math.min(cardRect.left, maxLeft)),
          top: Math.max(minTop, Math.min(fallbackTop, maxTop)),
        };
      }
      tipEl.dataset.side = chosen.side;

      tipEl.style.left = Math.round(chosen.left - panelRect.left) + "px";
      tipEl.style.top = Math.round(chosen.top - panelRect.top) + "px";
      // Aim the pointer at the card. For a left/right placement the arrow is
      // drawn on the vertical edge by the stylesheet, so the anchor is the
      // card's vertical midpoint instead.
      var anchorX = cardRect.left - panelRect.left + Math.min(24, cardRect.width / 2);
      tipEl.style.setProperty("--tip-anchor-x", Math.round(anchorX) + "px");
      tipEl.style.setProperty("--tip-anchor-y",
        Math.round(cardRect.top - panelRect.top + Math.min(18, cardRect.height / 2)) + "px");
    }

    // ── Inventory ──────────────────────────────────────────────────────────
    function makeCardElement(card) {
      var install = installStateOf(card.id);
      var installing = !!install && install.phase === "installing";
      var el = document.createElement("button");
      el.type = "button";
      el.className = "card";
      el.dataset.kind = card.kind;
      el.dataset.id = card.id;
      el.dataset.rarity = card.rarity;
      el.dataset.focusKey = "card:" + card.kind + ":" + card.id;
      el.dataset.equipped = isEquipped(card) ? "true" : "false";
      el.dataset.locked = card.locked ? "true" : "false";
      el.dataset.ghost = card.ghost ? "true" : "false";
      if (card.kind === "engine") {
        var selected = state.selectedEngineCard === card.id;
        el.dataset.selected = selected ? "true" : "false";
        el.setAttribute("aria-pressed", selected ? "true" : "false");
      }
      if (card.ghost) el.dataset.action = card.action || "hint";
      if (installing) {
        el.classList.add("is-installing");
        el.setAttribute("aria-busy", "true");
      }
      if (card.ghost) {
        // A ghost is a real button — focusable, clickable and announced — but
        // it can never be dragged or equipped. Its click opens the consent
        // dialog; the install itself only starts from that dialog's confirm.
        el.classList.add("is-ghost", "is-locked");
        el.draggable = false;
        el.setAttribute("aria-label",
          card.kind + " " + card.name + ". " + ghostActionLabel(card));
      } else if (card.locked) {
        // Locked is not the same as disabled: the card stays focusable so
        // Enter and double-click can explain the missing requirement, but it
        // cannot be dragged to a slot.
        el.classList.add("is-locked");
        el.draggable = false;
        el.setAttribute("aria-label",
          card.kind + " " + card.name + ". " + cardLockText(card) + " " + t().replaceHint);
      } else {
        el.draggable = true;
        el.setAttribute("aria-label",
          card.kind + " " + card.name + ". " + (isEquipped(card) ? t().equipped : t().notEquipped));
      }

      var mark = document.createElement("span");
      mark.className = "card-mark";
      mark.innerHTML = markFor(card.kind, card.id);
      var body = document.createElement("span");
      body.className = "card-body";
      var titleLine = document.createElement("span");
      titleLine.className = "card-title-line";
      var title = document.createElement("span");
      title.className = "card-name";
      title.textContent = card.name;
      titleLine.appendChild(title);
      var tag = document.createElement("span");
      tag.className = "card-tag"
        + (card.ghost ? " is-lock-tag" : "")
        + (card.locked ? " is-lock-tag" : "");
      tag.textContent = card.ghost
        ? t().ghostTag
        : card.kind === "engine"
          ? t().engineTag
          : card.kind === "model"
            ? familyLabel(card.family)
            : (t()[card.kind] || card.kind);
      titleLine.appendChild(tag);
      var desc = document.createElement("span");
      desc.className = "card-desc";
      desc.textContent = card.description;
      var meta = document.createElement("span");
      meta.className = "card-meta";
      meta.textContent = rarityText(card.rarity);
      body.appendChild(titleLine);
      body.appendChild(desc);
      if (card.ghost) {
        var ghostLine = document.createElement("span");
        ghostLine.className = "card-ghost-line"
          + (install && install.phase === "failed" ? " is-error" : "")
          + (installing ? " is-busy" : "");
        ghostLine.textContent = ghostLineText(card);
        body.appendChild(ghostLine);
      } else if (card.locked) {
        var requires = document.createElement("span");
        requires.className = "card-requires";
        requires.textContent = fmt(t().requires, { missing: missingText(card) });
        body.appendChild(requires);
        if (card.installHint) {
          var hint = document.createElement("span");
          hint.className = "card-install";
          hint.textContent = card.installHint;
          body.appendChild(hint);
        }
      }
      body.appendChild(meta);
      el.appendChild(mark);
      el.appendChild(body);

      el.addEventListener("click", function (event) {
        event.preventDefault();
        // An engine's explanation lives in its tooltip; the click only selects
        // (and equips on the second click). It never paints engine info into
        // the stat panel. A ghost's click still opens its install/key path —
        // that dialog is the only consent boundary.
        var wasSelected = card.kind === "engine" && state.selectedEngineCard === card.id;
        if (card.kind === "engine") {
          state.selectedEngineCard = card.id;
          markSelectedEngine();
          if (card.ghost) {
            openGhostAction(card);
            return;
          }
          if (wasSelected && !isEquipped(card)) {
            // A double-click delivers click, click, dblclick and a touch tap
            // has no hover, so the tooltip is opened here too; the dblclick
            // handler below sees the clickEquip marker and stays out of the
            // way instead of toggling the fresh equip away.
            state.clickEquip = { id: card.id, at: Date.now() };
            equip(card.kind, card.id);
            showEngineTooltip(card, el);
          }
          return;
        }
        state.inspect = { card: { kind: card.kind, id: card.id } };
        paintInspect();
        if (card.ghost) openGhostAction(card);
      });
      el.addEventListener("focus", function () {
        // Keyboard focus shows the same engine tooltip as hover, so the
        // explanation is not hover-only. Other cards fill the stat panel.
        if (card.kind === "engine") {
          showEngineTooltip(card, el);
          return;
        }
        state.inspect = { card: { kind: card.kind, id: card.id } };
        paintInspect();
      });
      el.addEventListener("blur", function () {
        if (card.kind === "engine") hideEngineTooltip();
      });
      if (card.kind === "engine") {
        el.addEventListener("mouseenter", function () {
          showEngineTooltip(card, el);
        });
        el.addEventListener("mouseleave", function () {
          hideEngineTooltip();
        });
      } else {
        el.addEventListener("mouseenter", function () {
          state.inspect = { card: { kind: card.kind, id: card.id } };
          paintInspect();
        });
      }
      el.addEventListener("dblclick", function (event) {
        event.preventDefault();
        // A ghost never starts anything from a double-click: the first click
        // already opened the dialog (or the key path), and installs require
        // that dialog's explicit confirm.
        if (card.ghost) {
          if (card.kind === "engine") showEngineTooltip(card, el);
          else {
            state.inspect = { card: { kind: card.kind, id: card.id } };
            paintInspect();
          }
          return;
        }
        if (card.kind === "engine" && state.clickEquip &&
            state.clickEquip.id === card.id &&
            Date.now() - state.clickEquip.at < 700) {
          state.clickEquip = null;
          return;
        }
        toggleCard(card);
      });
      el.addEventListener("dragstart", function (event) {
        if (card.ghost || card.locked) {
          event.preventDefault();
          return;
        }
        state.drag = { kind: card.kind, id: card.id };
        state.inspect = { card: { kind: card.kind, id: card.id } };
        paintInspect();
        el.classList.add("is-dragging");
        if (event.dataTransfer) {
          try {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", card.kind + ":" + card.id);
          } catch (err) { /* a synthetic drag may have no store */ }
        }
      });
      el.addEventListener("dragend", function () {
        state.drag = null;
        el.classList.remove("is-dragging");
        clearDropClasses();
      });
      return el;
    }

    function makeGroup(title, cards, emptyText, groupEl) {
      groupEl.textContent = "";
      var head = document.createElement("div");
      head.className = "group-head";
      var label = document.createElement("span");
      label.className = "group-title";
      label.textContent = title;
      var count = document.createElement("span");
      count.className = "group-count";
      count.textContent = String(cards.length);
      head.appendChild(label);
      head.appendChild(count);
      groupEl.appendChild(head);
      if (!cards.length) {
        var empty = document.createElement("div");
        empty.className = "group-empty";
        empty.textContent = emptyText;
        groupEl.appendChild(empty);
        return;
      }
      var grid = document.createElement("div");
      grid.className = "cards";
      for (var i = 0; i < cards.length; i += 1) grid.appendChild(makeCardElement(cards[i]));
      groupEl.appendChild(grid);
    }

    function paintInventory() {
      var engines = matchedEngines();
      var models = matchedModels();
      var skills = matchedSkills();
      makeGroup(t().engines, engines, t().noMatches, engineGroup);
      makeGroup(t().models, models, state.models.length ? t().noMatches : t().noModels, modelGroup);
      makeGroup(t().skills, skills, state.rows.length ? t().noMatches : t().noSkills, skillGroup);

      invCountEl.textContent = String(engines.length + models.length + skills.length);
      inventoryEl.classList.toggle("has-no-matches",
        engines.length + models.length + skills.length === 0);
    }

    // ── Loadout mutations ──────────────────────────────────────────────────
    function persist() {
      if (!api || typeof api.saveLoadout !== "function") return;
      state.saveSeq += 1;
      var seq = state.saveSeq;
      var payload = {
        engine: state.loadout.engine,
        model: state.loadout.model,
        skills: state.loadout.skills.slice(),
      };
      state.saveChain = state.saveChain.catch(function () {}).then(function () {
        return api.saveLoadout(payload);
      }).then(function (result) {
        if (state.closing) return;
        if (!result || result.ok !== true) {
          var code = result && result.code;
          var failure = code === "engine_unavailable" ? t().saveEngineUnavailable
            : t().saveFailed + (code ? " (" + code + ")" : "");
          showStatus(failure, true);
          return;
        }
        if (result.engine && ENGINE_IDS.indexOf(result.engine) !== -1) {
          state.selectedEngine = result.engine;
        }
        var canonical = normalizeLoadout(result.loadout);
        if (!sameLoadout(canonical, state.loadout)) {
          state.loadout = canonical;
          render();
        }
        showStatus(t().saved, false);
      }).catch(function () {
        if (!state.closing) showStatus(t().saveFailed, true);
      });
    }

    function sealSlot(kind, index) {
      state.seal = { kind: kind, index: typeof index === "number" ? index : 0 };
      scheduleSealClear();
    }

    function equip(kind, id, slotIndex) {
      var card = cardByKey(kind, id);
      if (!card) return;
      if (card.ghost) {
        // A ghost is never equip-able. A drop or a programmatic equip explains
        // the state instead of silently installing anything.
        showStatus(ghostActionLabel(card), true);
        return;
      }
      if (card.locked) {
        showStatus(cardLockText(card), true);
        return;
      }
      var changed = false;
      var statusNote = "";
      if (kind === "engine") {
        if (state.loadout.engine === id) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        // Switching the engine never touches the model slot: a model is
        // independent of the engine, so a pair that differs is valid equipment
        // and the mismatch is only a hint.
        state.loadout.engine = id;
        state.selectedEngine = id;
        state.pendingFocus = "slot:engine";
        sealSlot("engine", 0);
        statusNote = " " + t().engineHint;
        changed = true;
      } else if (kind === "model") {
        if (state.loadout.model === id) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        // Equipping a model only fills the model slot. It never switches the
        // engine and never asks for another engine's CLI/key; if the engine
        // cannot serve this id, its own error is what the chat shows.
        state.loadout.model = id;
        state.pendingFocus = "slot:model";
        sealSlot("model", 0);
        changed = true;
      } else {
        var target = clampSlot(slotIndex);
        var existing = state.loadout.skills.indexOf(id);
        if (target < 0) {
          if (existing >= 0) {
            showStatus(t().alreadyEquipped, false);
            return;
          }
          target = state.loadout.skills.indexOf(null);
          if (target < 0) {
            showStatus(t().allSlotsFull, true);
            return;
          }
        }
        if (existing === target) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        var displaced = state.loadout.skills[target];
        if (existing >= 0) state.loadout.skills[existing] = displaced || null;
        state.loadout.skills[target] = id;
        state.pendingFocus = "slot:skill:" + target;
        sealSlot("skill", target);
        changed = true;
      }
      if (!changed) return;
      render();
      persist();
      showStatus(fmt(t().equippedStatus, { name: card.name }) + statusNote, false);
    }

    function unequip(kind, index) {
      var removedId = "";
      if (kind === "engine") {
        if (!state.loadout.engine) return;
        removedId = state.loadout.engine;
        // Equipment only: the persisted `engine` pref keeps the last engine,
        // so removing the card never changes which engine runs the next turn.
        state.loadout.engine = null;
        state.pendingFocus = "card:engine:" + removedId;
        render();
        persist();
        showStatus(t().engineRemoved, false);
        return;
      }
      if (kind === "model") {
        if (!state.loadout.model) return;
        removedId = state.loadout.model;
        state.loadout.model = null;
        state.pendingFocus = "card:model:" + removedId;
      } else {
        var slot = clampSlot(index);
        if (slot < 0 || !state.loadout.skills[slot]) return;
        removedId = state.loadout.skills[slot];
        state.loadout.skills[slot] = null;
        state.pendingFocus = "card:skill:" + removedId;
      }
      render();
      persist();
      showStatus(t().unequippedStatus, false);
    }

    function toggleCard(card) {
      if (!card) return;
      if (card.ghost) {
        // Double-click on a ghost only inspects it (the click handler already
        // opened the consent path). It never starts an install by itself.
        showStatus(ghostActionLabel(card), false);
        return;
      }
      if (card.locked) {
        // Applies even when it is already equipped: the slot keeps that entry
        // until the user replaces or clears it, and the refusal says how.
        showStatus(cardLockText(card), true);
        return;
      }
      if (card.kind === "skill") {
        var index = state.loadout.skills.indexOf(card.id);
        if (index >= 0) unequip("skill", index);
        else equip("skill", card.id);
        return;
      }
      if (card.kind === "model") {
        if (state.loadout.model === card.id) unequip("model");
        else equip("model", card.id);
        return;
      }
      if (state.loadout.engine === card.id) unequip("engine");
      else equip("engine", card.id);
    }

    // ── Engine ghosts: consent dialog and install ──────────────────────────
    function makeEl(tag, className) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      return node;
    }

    function openDialog(options) {
      if (state.dialogTimer) {
        clearTimeout(state.dialogTimer);
        state.dialogTimer = null;
      }
      var opener = sh.activeElement || document.activeElement;
      state.dialog = {
        title: options.title || "",
        body: options.body || "",
        note: options.note || "",
        confirm: options.confirm || t().installConfirm,
        cancel: options.cancel || t().installCancel,
        onConfirm: options.onConfirm,
        opener: opener && opener !== sh ? opener : null,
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
      dialogLayer.classList.remove("is-closing");

      var box = makeEl("div", "dialog sao-dialog is-confirm");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.setAttribute("aria-labelledby", "skillDialogTitle");

      var titleBand = makeEl("div", "sao-band sao-band-title");
      var title = makeEl("h2", "dialog-title sao-title");
      title.id = "skillDialogTitle";
      title.textContent = dialog.title;
      titleBand.appendChild(title);
      box.appendChild(titleBand);

      var bodyBand = makeEl("div", "sao-band sao-band-body");
      var body = makeEl("p", "dialog-body");
      body.textContent = dialog.body;
      bodyBand.appendChild(body);
      if (dialog.note) {
        var note = makeEl("p", "dialog-note");
        note.textContent = dialog.note;
        bodyBand.appendChild(note);
      }
      box.appendChild(bodyBand);

      var actions = makeEl("div", "sao-band sao-band-actions dialog-actions");
      var cancel = makeEl("button", "btn");
      cancel.type = "button";
      cancel.id = "skillDialogCancel";
      cancel.textContent = dialog.cancel;
      cancel.setAttribute("aria-label", dialog.cancel);
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        closeDialog(true);
      });
      var confirm = makeEl("button", "btn primary");
      confirm.type = "button";
      confirm.id = "skillDialogConfirm";
      confirm.textContent = dialog.confirm;
      confirm.setAttribute("aria-label", dialog.confirm);
      confirm.addEventListener("click", function (event) {
        event.preventDefault();
        confirmDialog();
      });
      actions.appendChild(cancel);
      actions.appendChild(confirm);
      box.appendChild(actions);

      dialogLayer.appendChild(box);
      try {
        confirm.focus({ preventScroll: true });
      } catch (err) {
        try { confirm.focus(); } catch (err2) { /* gone */ }
      }
    }

    function confirmDialog() {
      var action = state.dialog ? state.dialog.onConfirm : null;
      closeDialog(false);
      if (typeof action === "function") action();
    }

    function closeDialog(restoreFocus) {
      var opener = state.dialog ? state.dialog.opener : null;
      state.dialog = null;
      var box = dialogLayer.querySelector(".sao-dialog");
      var reduced = false;
      try { reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (err) { reduced = false; }
      if (!reduced && box) {
        box.classList.add("is-closing");
        dialogLayer.classList.add("is-closing");
        state.dialogTimer = setTimeout(function () {
          state.dialogTimer = null;
          dialogLayer.hidden = true;
          dialogLayer.textContent = "";
          dialogLayer.classList.remove("is-closing");
        }, 180);
      } else {
        dialogLayer.hidden = true;
        dialogLayer.textContent = "";
      }
      if (restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
        try { opener.focus({ preventScroll: true }); } catch (err) { /* gone */ }
      } else if (restoreFocus) {
        focusPanel();
      }
    }

    function dialogButtons() {
      var nodes = dialogLayer.querySelectorAll(".btn");
      return Array.prototype.slice.call(nodes);
    }

    function onDialogKeydown(event) {
      if (!state.dialog) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog(true);
        return;
      }
      if (event.key !== "Tab") return;
      var buttons = dialogButtons();
      if (!buttons.length) return;
      var current = sh.activeElement;
      var index = buttons.indexOf(current);
      var next = event.shiftKey
        ? (index <= 0 ? buttons.length - 1 : index - 1)
        : (index < 0 || index === buttons.length - 1 ? 0 : index + 1);
      event.preventDefault();
      event.stopPropagation();
      try { buttons[next].focus({ preventScroll: true }); } catch (err) { /* gone */ }
    }
    dialogLayer.addEventListener("keydown", onDialogKeydown);

    function openSettingsPanel(name) {
      showStatus(t().openingSettings, false);
      var surface = window.petSurfaceAPI;
      if (surface && typeof surface.openSurface === "function") {
        surface.openSurface("settings");
      } else {
        showStatus(t().addKeyBody.replace("{name}", name), true);
      }
    }

    function openGhostAction(card) {
      if (!card || !card.ghost) return;
      var install = installStateOf(card.id);
      if (install && install.phase === "installing") {
        showStatus(fmt(t().installingStatus, { pkg: install.pkg || card.installPackage }), false);
        return;
      }
      if (card.action === "install") {
        openInstallDialog(card);
        return;
      }
      if (card.action === "add-key") {
        openDialog({
          title: fmt(t().addKeyTitle, { name: card.name }),
          body: fmt(t().addKeyBody, { name: card.name }),
          confirm: t().openSettings,
          cancel: t().installCancel,
          onConfirm: function () { openSettingsPanel(card.name); },
        });
        return;
      }
      showStatus(ghostLineText(card) || t().engineNotInstalled, true);
    }

    function openInstallDialog(card) {
      if (!card.installPackage) {
        showStatus(ghostLineText(card) || t().engineNotInstalled, true);
        return;
      }
      openDialog({
        title: fmt(t().installTitle, { name: card.name }),
        body: fmt(t().installBody, { pkg: card.installPackage }),
        confirm: t().installConfirm,
        cancel: t().installCancel,
        // The dialog is the consent boundary. Nothing before this callback
        // spawns npm; a drag, double-click or Escape can never reach it.
        onConfirm: function () { startInstall(card); },
      });
    }

    function adoptEngineStatuses(list) {
      if (!Array.isArray(list) || !list.length) return;
      state.engines = list.filter(function (row) {
        return row && typeof row === "object" && typeof row.id === "string";
      });
    }

    function installErrorMessage(result, name) {
      if (result && result.code === "npm_missing") return t().npmMissing;
      if (result && result.code === "not_detected") {
        return fmt(t().installNotDetected, { name: name });
      }
      return (result && typeof result.error === "string" && result.error) ||
        t().installFailedStatus.replace("{error}", "");
    }

    function startInstall(card) {
      if (!api || typeof api.installEngine !== "function") {
        showStatus(t().saveFailed, true);
        return;
      }
      var id = card.id;
      var pkg = card.installPackage;
      state.installs[id] = { phase: "installing", pkg: pkg, error: "" };
      state.inspect = { card: { kind: "engine", id: id } };
      // Return focus to the card so its accessible name announces the new
      // installing / failed state after the dialog closes.
      state.pendingFocus = "card:engine:" + id;
      render();
      showStatus(fmt(t().installingStatus, { pkg: pkg }), false);
      api.installEngine(id).then(function (result) {
        if (state.closing) return;
        adoptEngineStatuses(result && result.engines);
        if (result && result.ok === true && result.installed !== false) {
          delete state.installs[id];
          state.pendingFocus = "card:engine:" + id;
          render();
          showStatus(fmt(t().installedStatus, { name: card.name }), false);
          return;
        }
        var name = card.name;
        var message = installErrorMessage(result, name);
        var availability = result && result.availability;
        if (result && result.code === "not_detected" && availability && availability.label) {
          message = fmt(t().installNotDetected, { name: name });
        }
        state.installs[id] = { phase: "failed", pkg: pkg, error: message };
        state.pendingFocus = "card:engine:" + id;
        render();
        showStatus(fmt(t().installFailedStatus, { error: message }), true);
      }).catch(function () {
        if (state.closing) return;
        state.installs[id] = { phase: "failed", pkg: pkg, error: t().installFailedStatus };
        render();
        showStatus(t().installFailedStatus.replace("{error}", ""), true);
      });
    }

    function onInstallProgress(event) {
      if (!event || typeof event.engine !== "string") return;
      if (event.phase === "installing") {
        var current = state.installs[event.engine];
        var detail = typeof event.tail === "string" ? event.tail.trim().slice(0, 120) : "";
        state.installs[event.engine] = {
          phase: "installing",
          pkg: (current && current.pkg) || state.installPackages[event.engine] || "",
          error: "",
          detail: detail || (current && current.detail) || "",
        };
        // Only the engine cards need repainting; the full render keeps focus
        // and the stat panel on the card the user is watching.
        paintInventory();
        paintInspect();
        if (detail) {
          showStatus(fmt(t().installingStatus, {
            pkg: state.installs[event.engine].pkg || t().installConfirm,
          }) + " · " + detail, false);
        }
      }
    }

    // ── Drag and drop ────────────────────────────────────────────────────────
    function clearDropClasses() {
      for (var i = 0; i < slotEls.length; i += 1) {
        slotEls[i].classList.remove("is-drop-ok", "is-drop-bad");
      }
    }

    function dragoverKind(event) {
      if (state.drag && state.drag.kind) return state.drag.kind;
      try {
        var text = event.dataTransfer && event.dataTransfer.getData("text/plain");
        if (typeof text === "string" && text.indexOf(":") > 0) return text.slice(0, text.indexOf(":"));
      } catch (err) { /* no data store */ }
      return "";
    }

    function onSlotDragover(event, el) {
      var kind = dragoverKind(event);
      if (!kind) return;
      event.preventDefault();
      if (event.dataTransfer) {
        try { event.dataTransfer.dropEffect = kind === slotKind(el) ? "move" : "none"; } catch (err) { /* ignore */ }
      }
      el.classList.toggle("is-drop-ok", kind === slotKind(el));
      el.classList.toggle("is-drop-bad", kind !== slotKind(el));
    }

    function onSlotDrop(event, el) {
      event.preventDefault();
      var kind = dragoverKind(event);
      var id = state.drag && state.drag.id ? state.drag.id : "";
      clearDropClasses();
      if (!kind || !id) return;
      if (kind !== slotKind(el)) {
        showStatus(t().wrongCategory, true);
        el.classList.add("is-drop-bad");
        setTimeout(function () { el.classList.remove("is-drop-bad"); }, 420);
        return;
      }
      equip(kind, id, slotKind(el) === "skill" ? slotIndex(el) : undefined);
    }

    function wireSlot(el) {
      el.addEventListener("focus", function () {
        state.inspect = { slot: el };
        paintStatForSlot(el);
      });
      el.addEventListener("click", function (event) {
        event.preventDefault();
        state.inspect = { slot: el };
        paintStatForSlot(el);
      });
      el.addEventListener("mouseenter", function () {
        state.inspect = { slot: el };
        paintStatForSlot(el);
      });
      el.addEventListener("dblclick", function (event) {
        event.preventDefault();
        var kind = slotKind(el);
        if (kind === "engine") {
          if (state.loadout.engine) unequip("engine");
          return;
        }
        if (kind === "model") {
          if (state.loadout.model) unequip("model");
          return;
        }
        var index = slotIndex(el);
        if (state.loadout.skills[index]) unequip("skill", index);
      });
      el.addEventListener("dragover", function (event) { onSlotDragover(event, el); });
      el.addEventListener("dragleave", function () {
        el.classList.remove("is-drop-ok", "is-drop-bad");
      });
      el.addEventListener("drop", function (event) { onSlotDrop(event, el); });
    }

    for (var s = 0; s < slotEls.length; s += 1) wireSlot(slotEls[s]);

    // ── Focus / keyboard ──────────────────────────────────────────────────
    function focusables() {
      var nodes = [];
      var cards = sh.querySelectorAll(".card:not([aria-disabled='true'])");
      for (var i = 0; i < cards.length; i += 1) nodes.push(cards[i]);
      for (var j = 0; j < slotEls.length; j += 1) nodes.push(slotEls[j]);
      return nodes;
    }

    function centerOf(el) {
      var rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }

    function navigateSpatial(from, key) {
      var horizontal = key === "ArrowLeft" || key === "ArrowRight";
      var sign = (key === "ArrowLeft" || key === "ArrowUp") ? -1 : 1;
      var origin = centerOf(from);
      var nodes = focusables();
      var best = null;
      var bestScore = Infinity;
      for (var i = 0; i < nodes.length; i += 1) {
        var node = nodes[i];
        if (node === from) continue;
        var point = centerOf(node);
        var primary = horizontal ? (point.x - origin.x) * sign : (point.y - origin.y) * sign;
        if (primary <= 2) continue;
        var secondary = horizontal ? Math.abs(point.y - origin.y) : Math.abs(point.x - origin.x);
        // Prefer the same row/column, but allow a diagonal step when the grid
        // and the doll are not aligned (the inventory sits under the plate).
        var score = primary + secondary * 1.7;
        if (score < bestScore) {
          bestScore = score;
          best = node;
        }
      }
      if (best) {
        try { best.focus({ preventScroll: true }); } catch (err) { try { best.focus(); } catch (err2) { /* gone */ } }
        if (best.classList.contains("slot")) {
          state.inspect = { slot: best };
          paintStatForSlot(best);
        } else if (best.dataset.kind === "engine") {
          // The engine's explanation is its tooltip, opened by the focus
          // handler; the stat panel keeps its idle hint.
          state.inspect = null;
        } else {
          state.inspect = {
            card: { kind: best.dataset.kind, id: best.dataset.id },
          };
          paintInspect();
        }
      }
    }

    function activeCard(el) {
      if (!el || !el.classList || !el.classList.contains("card")) return null;
      if (el.getAttribute("aria-disabled") === "true") return null;
      return cardByKey(el.dataset.kind, el.dataset.id);
    }

    function activeSlot(el) {
      if (!el || !el.classList || !el.classList.contains("slot")) return null;
      return el;
    }

    function focusByKey(key) {
      if (!key) return false;
      var nodes = sh.querySelectorAll("[data-focus-key]");
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].dataset.focusKey === key) {
          try { nodes[i].focus({ preventScroll: true }); return true; } catch (err) {
            try { nodes[i].focus(); return true; } catch (err2) { /* gone */ }
          }
        }
      }
      return false;
    }

    function applyPendingFocus() {
      var key = state.pendingFocus;
      if (!key) return;
      state.pendingFocus = "";
      requestAnimationFrame(function () {
        if (state.closing) return;
        if (!focusByKey(key)) focusPanel();
      });
    }

    function focusPanel() {
      try { panel.focus({ preventScroll: true }); } catch (err) {
        try { panel.focus(); } catch (err2) { /* gone */ }
      }
    }

    function focusSearch(selectAll) {
      try {
        searchInput.focus({ preventScroll: true });
        if (selectAll) searchInput.select();
      } catch (err) { /* gone */ }
    }

    function isEditable(target) {
      var el = target;
      while (el) {
        if (el === sh) break;
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ||
            el.isContentEditable === true) return true;
        el = el.parentNode;
      }
      return false;
    }

    sh.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;

      // The dialog owns the keyboard while it is open. Escape cancels before
      // any install starts; the dialog layer handles Tab trapping itself.
      if (state.dialog) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeDialog(true);
        }
        return;
      }

      // The menu's document handler steps back on 0/Backspace before it
      // consults the editable target; in the search field those are text.
      if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
        event.stopPropagation();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // Escape closes an open tooltip first; a second press closes the panel.
        if (state.tipCard) {
          hideEngineTooltip();
          return;
        }
        if (typeof hostOptions.close === "function") hostOptions.close();
        return;
      }

      if (isEditable(event.target)) return;

      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        focusSearch(false);
        return;
      }

      // `event.target` is the focused card in the normal path. A synthetic
      // key event (a harness, a screen reader proxy) can arrive with the
      // shadow root as its target, so the focused element is the fallback.
      var focusNode = event.target;
      if (!focusNode || !focusNode.classList ||
          (!focusNode.classList.contains("card") && !focusNode.classList.contains("slot"))) {
        focusNode = sh.activeElement;
      }
      var cardEl = activeCard(focusNode);
      var slotEl = activeSlot(focusNode);

      if (event.key === "Enter" || event.key === " ") {
        if (cardEl) {
          event.preventDefault();
          event.stopPropagation();
          if (cardEl.ghost) openGhostAction(cardEl);
          else if (cardEl.locked) showStatus(cardLockText(cardEl), true);
          else if (isEquipped(cardEl)) showStatus(t().alreadyEquipped, false);
          else equip(cardEl.kind, cardEl.id);
          if (cardEl.kind === "engine") {
            state.selectedEngineCard = cardEl.id;
            markSelectedEngine();
            // The engine's explanation is the tooltip, not the stat panel.
            state.inspect = null;
          }
          return;
        }
        if (slotEl) {
          event.preventDefault();
          event.stopPropagation();
          var kind = slotKind(slotEl);
          if (kind === "engine") {
            if (state.loadout.engine) unequip("engine");
          } else if (kind === "model" && state.loadout.model) unequip("model");
          else if (kind === "skill" && state.loadout.skills[slotIndex(slotEl)]) {
            unequip("skill", slotIndex(slotEl));
          }
          return;
        }
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        if (cardEl) {
          event.preventDefault();
          event.stopPropagation();
          var at = cardEl.kind === "skill" ? state.loadout.skills.indexOf(cardEl.id)
            : cardEl.kind === "model" && state.loadout.model === cardEl.id ? 0 : -1;
          if (cardEl.kind === "skill" && at >= 0) unequip("skill", at);
          else if (cardEl.kind === "model" && at >= 0) unequip("model");
          else if (cardEl.kind === "engine" && state.loadout.engine === cardEl.id) unequip("engine");
          return;
        }
        if (slotEl) {
          event.preventDefault();
          event.stopPropagation();
          var slotKindValue = slotKind(slotEl);
          if (slotKindValue === "engine" && state.loadout.engine) unequip("engine");
          else if (slotKindValue === "model" && state.loadout.model) unequip("model");
          else if (slotKindValue === "skill" && state.loadout.skills[slotIndex(slotEl)]) {
            unequip("skill", slotIndex(slotEl));
          }
          return;
        }
      }

      if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
          event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (cardEl || slotEl) {
          event.preventDefault();
          event.stopPropagation();
          navigateSpatial(focusNode, event.key);
          return;
        }
        // The shell's column is one deliberate Escape away; arrows never
        // escape the panel from a non-card target.
        event.preventDefault();
        event.stopPropagation();
      }
    });

    // ── Search / scope ─────────────────────────────────────────────────────
    searchInput.addEventListener("input", function () {
      state.query = searchInput.value;
      paintChrome();
      paintInventory();
      reportHeight();
    });
    searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.query) {
        event.preventDefault();
        event.stopPropagation();
        searchInput.value = "";
        state.query = "";
        paintChrome();
        paintInventory();
        reportHeight();
      }
    });
    searchClear.addEventListener("click", function (event) {
      event.preventDefault();
      searchInput.value = "";
      state.query = "";
      paintChrome();
      paintInventory();
      reportHeight();
      focusSearch(false);
    });
    for (var b = 0; b < scopeButtons.length; b += 1) {
      (function (btn) {
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          state.scope = btn.dataset.scope;
          paintChrome();
          paintInventory();
          reportHeight();
        });
      })(scopeButtons[b]);
    }

    bodyEl.addEventListener("scroll", function () {
      // A tooltip is anchored to a card's viewport rect; scrolling would leave
      // it pointing at the wrong place, so it closes instead of drifting.
      if (state.tipCard) hideEngineTooltip();
      reportHeight();
    }, { passive: true });
    window.addEventListener("resize", function () {
      if (state.tipCard) hideEngineTooltip();
    });

    // ── Render ─────────────────────────────────────────────────────────────
    function render() {
      paintChrome();
      paintSlots();
      paintInventory();
      paintInspect();
      refreshEngineTooltip();
      reportHeight();
      applyPendingFocus();
      if (!state.booted) {
        state.booted = true;
        panel.classList.add("visible");
      }
    }

    // ── Loading ────────────────────────────────────────────────────────────
    function adoptSkills(rows) {
      var out = [];
      var seen = Object.create(null);
      var list = Array.isArray(rows) ? rows : [];
      for (var i = 0; i < list.length; i += 1) {
        var row = normalizeSkillRow(list[i]);
        if (!row || seen[row.id]) continue;
        seen[row.id] = true;
        out.push(row);
      }
      out.sort(function (a, b) {
        if (a.source !== b.source) return a.source === "personal" ? -1 : 1;
        var byName = a.name.localeCompare(b.name);
        return byName !== 0 ? byName : a.dirPath.localeCompare(b.dirPath);
      });
      state.rows = out;
    }

    function adoptModels(rows) {
      var out = [];
      var seen = Object.create(null);
      var list = Array.isArray(rows) ? rows : [];
      for (var i = 0; i < list.length; i += 1) {
        var card = normalizeModelCard(list[i]);
        if (!card || seen[card.id]) continue;
        seen[card.id] = true;
        out.push(card);
      }
      state.models = out;
    }

    function reload() {
      if (state.closing) return;
      var skillsPromise = api && typeof api.list === "function"
        ? Promise.resolve(api.list()).catch(function () { return []; })
        : Promise.resolve([]);
      var loadoutPromise = api && typeof api.loadLoadout === "function"
        ? Promise.resolve(api.loadLoadout()).catch(function () { return null; })
        : Promise.resolve(null);
      Promise.all([skillsPromise, loadoutPromise]).then(function (pair) {
        if (state.closing) return;
        adoptSkills(pair[0]);
        var answer = pair[1];
        if (answer && answer.ok === true) {
          adoptModels(answer.models);
          adoptEngineStatuses(answer.engines);
          state.installPackages = answer.installPackages && typeof answer.installPackages === "object"
            ? answer.installPackages
            : {};
          state.selectedEngine = typeof answer.engine === "string" &&
            ENGINE_IDS.indexOf(answer.engine) !== -1 ? answer.engine : "codex";
          state.loadout = normalizeLoadout(answer.loadout);
        } else {
          adoptModels([]);
          adoptEngineStatuses([]);
          state.installPackages = {};
          state.selectedEngine = "codex";
          state.loadout = emptyLoadout();
        }
        render();
        focusPanel();
      }).catch(function () {
        if (state.closing) return;
        adoptSkills([]);
        adoptModels([]);
        adoptEngineStatuses([]);
        state.installPackages = {};
        state.selectedEngine = "codex";
        state.loadout = emptyLoadout();
        render();
        focusPanel();
      });
    }

    // ── Boot / teardown ─────────────────────────────────────────────────────
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(function () { reportHeight(); });
      observer.observe(panel);
    }
    window.addEventListener("resize", reportHeight);

    function destroy() {
      state.closing = true;
      if (state.heightFrame) {
        cancelAnimationFrame(state.heightFrame);
        state.heightFrame = null;
      }
      clearStatusTimer();
      clearTipTimer();
      if (state.sealTimer) {
        clearTimeout(state.sealTimer);
        state.sealTimer = null;
      }
      if (state.dialogTimer) {
        clearTimeout(state.dialogTimer);
        state.dialogTimer = null;
      }
      if (typeof state.unsubscribeInstall === "function") {
        try { state.unsubscribeInstall(); } catch (err) { /* gone */ }
        state.unsubscribeInstall = null;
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

  window.PetSkillsPanel = {
    available: true,
    mount: mount,
  };
})();
