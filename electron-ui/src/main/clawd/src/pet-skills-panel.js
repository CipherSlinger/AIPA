/**
 * pet-skills-panel.js — the Skills equipment screen.
 *
 * The tab used to be a read-only catalogue. It is a paper-doll now: engine,
 * key and model slots across the top of a character plate, one skill list
 * beside it and one MCP list on the other side, with a classic game backpack
 * under the plate. Skills, workflows and experts are all equippable skills
 * now, so the skill list carries all three kinds (each row has a type badge).
 * The backpack is a grid of square cells switched by five tabs (Engine /
 * Model / Skill / Key / MCP); each tab holds every card of its category this
 * build can actually equip, and its label carries the match count. The Skill
 * tab merges skills, workflows and experts into one lane (skills, then
 * workflows, then experts); a card keeps its own badge, so the kind is still
 * visible without a tab of its own. The search field filters within the active
 * tab: the other tabs keep their counts, and when the active tab has no
 * matches the empty state names the tabs that do, so a search never looks like
 * it found nothing.
 *
 * Interaction contract:
 *   - drag a card to a matching slot (pointer or HTML5 drag);
 *   - double-click a card to equip/unequip, double-click a slot to unequip;
 *   - focus a card and press Enter to equip, Delete/Backspace to unequip;
 *   - arrow keys move geometrically between inventory cells and slots;
 *   - the tab row is a real tablist: click or use Left/Right/Home/End.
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
 * Three more slots join the list around the plate:
 *
 *   - Key. One API-key pool entry. The card carries only the pool id, label,
 *     endpoint host, enabled/exhausted state and the masked `••••abcd` preview;
 *     the key value never crosses the bridge. Equipping writes `activeApiKeyId`
 *     through the same preference the Settings pool reads. A disabled or
 *     exhausted entry is locked with its reason.
 *   - Skill list. One plate slot that renders every equipped skill, workflow
 *     and expert as a row (type badge, name, source). Each row has a × to
 *     unequip it; the list scrolls while the plate keeps its height. A card of
 *     any of the three kinds can be dragged onto the slot, or equipped from
 *     the backpack.
 *   - MCP list. One plate slot that renders every equipped configured server
 *     the same way. Equipping enables the server for the active engine and
 *     unequipping disables it; the card carries the transport and the
 *     env/header *key names*, never values. Codex and Claude read MCP
 *     configuration; the Gemini/Qwen/DeepSeek adapters do not, so the slot
 *     shows a plain hint under those engines instead of pretending the
 *     equipment has an effect.
 *
 * The backpack cells are square: the card art centred, one truncated name line
 * and a tiny state tag, with the configured-action gear in the corner. The
 * full description, requirements and install detail stay in the tooltip.
 *
 * Every inventory card and every slot explains itself in one game-style
 * hover/focus tooltip: an engine (description, strengths, lacks, status), a
 * model (family, status, the non-blocking mismatch hint), a skill
 * (description, source, availability, rarity), a key (masked tail, endpoint,
 * state) and an MCP server (transport, runtime, enabled state, env/header key
 * names, which engine reads it). A slot adds what it accepts, what is equipped
 * and how to change it. There is no fixed info bar under the doll: the plate
 * keeps its whole height for the figure and the slots. Clicking an engine
 * still selects it; a second click equips it.
 *
 * Everything here is inline en/zh/ko. The panel never imports i18n.js or a
 * locale JSON file, and it uses no external assets or fonts.
 */
(function () {
  "use strict";

  // Skills, workflows and experts share one equipped list; MCP servers share
  // another. The engine, model and key slots stay single. The count in the
  // header counts occupied *slots*, not items, so a long list still reads
  // "4/5" rather than overflowing its denominator.
  var TOTAL_SLOTS = 1 + 1 + 1 + 1 + 1;
  // Safety ceiling per equipped list, mirroring main. Capacity is otherwise
  // unlimited; this only stops a malformed payload growing without bound.
  var MAX_EQUIPPED_ITEMS = 200;
  // The main roster order (`src/main/engines/types.ts` `ENGINE_IDS`). This is
  // the card order and the filter: an id the registry reports but this list
  // does not know is dropped.
  var ENGINE_IDS = ["codex", "claude", "gemini", "qwen", "deepseek"];
  // Every engine with its own credential slot (all but Codex and Claude).
  // The backend's engineConfig map is the source of truth at paint time; this
  // list seeds the empty map and lets an older backend still light the card.
  var KEYED_ENGINE_IDS = ["gemini", "qwen", "deepseek"];
  // Only these engines' CLIs consume a user-set endpoint.
  var BASE_URL_ENGINE_IDS = {
    qwen: true,
    deepseek: true,
  };
  // Engines whose turn adapter reads MCP configuration. The others do not, so
  // the MCP slot says so instead of pretending the equipment changes anything.
  var MCP_ENGINES = { codex: true, claude: true };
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
      <span class="count" id="count" data-zero="true" aria-live="polite">0/9</span>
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
          <div class="figure" id="figure" aria-hidden="true">
            <span class="figure-grid"></span>
            <div class="figure-turn" id="figureTurn">
              <img class="figure-portrait" id="figurePortrait" src="../assets/svg/clawd-idle-follow.svg" alt="" draggable="false" aria-hidden="true">
            </div>
            <span class="figure-caption" id="figureCaption">CLAWD</span>
          </div>
          <button class="slot slot-engine" id="slotEngine" type="button" data-slot="engine" data-focus-key="slot:engine" data-accept="engine"></button>
          <button class="slot slot-model" id="slotModel" type="button" data-slot="model" data-focus-key="slot:model" data-accept="model"></button>
          <div class="slot slot-skill slot-list" id="slotSkill" data-slot="skill" data-focus-key="slot:skill" data-accept="skill" tabindex="0" role="group"></div>
          <button class="slot slot-key" id="slotKey" type="button" data-slot="key" data-focus-key="slot:key" data-accept="key"></button>
          <div class="slot slot-mcp slot-list" id="slotMcp" data-slot="mcp" data-focus-key="slot:mcp" data-accept="mcp" tabindex="0" role="group"></div>
        </div>
      </section>
      <section class="inventory" id="inventory">
        <div class="inv-head">
          <span class="inv-title" id="invTitle">INVENTORY</span>
          <span class="inv-count" id="invCount"></span>
        </div>
        <div class="segmented inv-tabs" id="invTabs" role="tablist" aria-label="Inventory">
          <button class="seg inv-tab is-active" type="button" role="tab" id="invTab-engine" data-kind="engine" aria-selected="true" aria-controls="invPanel"></button>
          <button class="seg inv-tab" type="button" role="tab" id="invTab-key" data-kind="key" aria-selected="false" aria-controls="invPanel"></button>
          <button class="seg inv-tab" type="button" role="tab" id="invTab-model" data-kind="model" aria-selected="false" aria-controls="invPanel"></button>
          <button class="seg inv-tab" type="button" role="tab" id="invTab-skill" data-kind="skill" aria-selected="false" aria-controls="invPanel"></button>
          <button class="seg inv-tab" type="button" role="tab" id="invTab-mcp" data-kind="mcp" aria-selected="false" aria-controls="invPanel"></button>
        </div>
        <p class="inv-capacity" id="invCapacity" role="status"></p>
        <div class="inv-group" id="invPanel" role="tabpanel" aria-label="Inventory"></div>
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
      figureHint: "Hold and drag left/right to rotate",
      filterGroup: "Scope",
      filterAll: "All",
      filterPersonal: "Personal",
      filterProject: "Project",
      engine: "ENGINE",
      model: "MODEL",
      skill: "SKILL",
      workflow: "WORKFLOW",
      expert: "EXPERT",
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
      addKeyBody: "{name} needs an API key before it can run. Enter it here; the same dialog has the Base URL and the default model.",
      openSettings: "Configure",
      // Engine configuration (moved from Settings → Engine)
      configTitle: "Configure {name}",
      configBody: "The key is stored encrypted and never shown again. Base URL and the default model are what the engine runs when the chat has no model of its own.",
      configBodyNoUrl: "The key is stored encrypted and never shown again. The default model is what the engine runs when the chat has no model of its own.",
      configKey: "API key",
      configKeyPlaceholder: "Paste the key",
      configKeyStatus: "Key saved",
      configKeyMissing: "No key saved",
      configBaseUrl: "Base URL",
      configModel: "Default model",
      configSave: "Save",
      configClearKey: "Clear key",
      configCancel: "Cancel",
      configSaved: "Engine configuration saved.",
      configSaveFailed: "Could not save the engine configuration.",
      configKeyInvalid: "That key cannot be used.",
      configKeyRequired: "Enter a key first.",
      configUrlInvalid: "Enter an http:// or https:// URL, or leave it empty.",
      configModelInvalid: "The model id may contain letters, digits, . _ : / + and -.",
      configKeyCleared: "Key cleared.",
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
      source: "SOURCE",
      rarityLabel: "RARITY",
      status: "STATUS",
      slotAccepts: "ACCEPTS",
      slotChange: "CHANGE",
      slotAcceptsEngine: "An engine card from the inventory. The equipped engine runs the next turn.",
      slotAcceptsModel: "A model card from the inventory. That model runs the next turn.",
      slotAcceptsSkill: "A skill, workflow or expert card from the inventory. All three share this list.",
      slotAcceptsKey: "An API-key card from the inventory. One key is active at a time.",
      slotAcceptsMcp: "An MCP server card from the inventory. The list holds every server you equip.",
      slotSwapHint: "Drag a matching card here, double-click a card to equip it, or press × on a row to remove it.",
      skillSlotHint: "Drop a skill, workflow or expert here.",
      mcpSlotHint: "Drop an MCP server here.",
      stepsOne: "{n} step",
      stepsMany: "{n} steps",
      presetSource: "PRESET",
      customSource: "CUSTOM",
      equipped: "Equipped",
      notEquipped: "Not equipped",
      personal: "PERSONAL",
      project: "PROJECT",
      unequipHint: "Double-click or press Delete to unequip.",
      emptySlotTitle: "Empty slot",
      wrongCategory: "That card does not fit this slot.",
      allSlotsFull: "The skill list is full — remove a row before equipping another.",
      capacity: "Equipped — {skills} skills · {mcp} servers",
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
      workflowSteps: "STEPS",
      expertPrompt: "PROMPT",
      // Shown on an empty tab while a search matches another tab.
      matchesInTabs: "Matches in: {tabs}",
      countLabel: "slots filled",
      // Key pool
      key: "KEY",
      keys: "API KEYS",
      keySlotEmpty: "EMPTY",
      keyDesc: "The API key the next turn runs on.",
      keyEquippedStatus: "Key equipped: {name}",
      keyRemovedStatus: "Key slot cleared.",
      keyEndpoint: "ENDPOINT",
      keyState: "STATE",
      keyOfficial: "Official endpoint",
      keyEnabled: "Enabled",
      keyDisabled: "Disabled",
      keyExhausted: "Exhausted",
      keyNoSecret: "No key value stored",
      keyLockedDisabled: "This key is disabled. Enable it from the key card's gear.",
      keyLockedExhausted: "This key is out of quota. Delete or replace it from the key card's gear.",
      keyLockedNoKey: "This key has no value. Replace it from the key card's gear.",
      keyHint: "Equipping a key makes it the active key for the next turn.",
      keySlotHint: "Only enabled, in-quota keys can be equipped.",
      noKeys: "No API keys in the pool yet.",
      addKeyCell: "Add API key",
      keyPoolAddTitle: "Add API key",
      keyPoolEditTitle: "Edit {name}",
      keyPoolAddBody: "The pool holds the keys this app can run. The key is stored and never shown again; only its label and masked preview stay on the card.",
      keyPoolEditBody: "Change the label, endpoint or key. Leave the key empty to keep the stored one.",
      keyPoolLabel: "Label",
      keyPoolLabelPlaceholder: "Optional name",
      keyPoolKey: "API key",
      keyPoolKeyPlaceholder: "Paste the key",
      keyPoolKeyStored: "Stored key: {masked}",
      keyPoolKeyKeep: "Leave empty to keep the stored key.",
      keyPoolBaseUrl: "Base URL",
      keyPoolBaseUrlPlaceholder: "Optional, https://…",
      keyPoolBaseUrlHint: "Leave empty for the official endpoint.",
      keyPoolEnabled: "Enabled",
      keyPoolOn: "On",
      keyPoolOff: "Off",
      keyPoolSave: "Save",
      keyPoolCancel: "Cancel",
      keyPoolDelete: "Delete",
      keyPoolDeleteConfirm: "Confirm delete",
      keyPoolDeleteHint: "Click Delete again to remove this key from the pool.",
      keyPoolAdded: "Key added.",
      keyPoolUpdated: "Key updated.",
      keyPoolDeleted: "Key deleted.",
      keyPoolErrorEmpty: "Enter an API key.",
      keyPoolErrorInvalid: "That key or base URL is not valid.",
      keyPoolErrorLimit: "The pool is full. Delete a key before adding another.",
      keyPoolErrorFailed: "Could not save the key.",
      keyPoolErrorMissing: "That key is no longer in the pool.",
      keyPoolEditAria: "Edit {name}",
      // Per-key quota lookup (official DeepSeek / Kimi endpoints only)
      keyQuotaTitle: "QUOTA",
      keyQuotaCheck: "Check quota",
      keyQuotaChecking: "Checking quota…",
      keyQuotaHint: "Uses the stored key to query the provider's official quota endpoint.",
      keyQuotaBalanceLine: "Balance {amount}",
      keyQuotaFiveHour: "5h used {percent}%",
      keyQuotaFiveHourReset: "5h used {percent}% (resets {time})",
      keyQuotaWeekly: "Weekly used {percent}%",
      keyQuotaWeeklyReset: "Weekly used {percent}% (resets {time})",
      keyQuotaUnsupported: "This provider does not support quota lookup.",
      keyQuotaErrInvalidKey: "That key cannot be used.",
      keyQuotaErrRejected: "The key was rejected. Check that it is valid for this provider.",
      keyQuotaErrPayment: "This account needs payment or an active membership.",
      keyQuotaErrRate: "Too many requests. Try again shortly.",
      keyQuotaErrForbidden: "The provider refused access (region or permissions).",
      keyQuotaErrTimeout: "The request timed out.",
      keyQuotaErrNetwork: "Network error. Check your connection.",
      keyQuotaErrMalformed: "The provider returned an unexpected response.",
      keyQuotaErrHttp: "Quota lookup failed.",
      keyQuotaNoKey: "This key has no value. Replace it from the card's gear.",
      keyQuotaMissing: "That key is no longer in the pool.",
      // MCP
      mcp: "MCP",
      mcps: "MCP SERVERS",
      toolset: "TOOLSET",
      mcpDesc: "An MCP server made available to the engine.",
      mcpEquippedStatus: "MCP server equipped: {name}",
      mcpRemovedStatus: "MCP server removed from the toolset.",
      mcpEnabled: "Enabled",
      mcpDisabled: "Disabled",
      mcpTransport: "TRANSPORT",
      mcpRuntime: "RUNTIME",
      mcpReadBy: "READ BY",
      mcpRuntimeStarting: "Starting",
      mcpRuntimeReady: "Ready",
      mcpRuntimeFailed: "Failed",
      mcpRuntimeCancelled: "Stopped",
      mcpRuntimeIdle: "Not reported",
      mcpFailureReason: "FAILURE REASON",
      mcpEnvKeys: "Env keys: {names}",
      mcpHeaderKeys: "Header keys: {names}",
      mcpNoSecrets: "No env or header values are shown.",
      mcpEquipHint: "Equipping a server enables it for the engine; removing it disables it.",
      mcpIgnoreHint: "{engine} does not read MCP configuration; this slot has no effect on its turns.",
      mcpEngineNote: "Read by {engine}.",
      mcpEngineCodex: "Codex",
      mcpEngineClaude: "Claude Code",
      mcpEngineGeneric: "the active engine",
      noMcp: "No MCP servers configured.",
      addMcpCell: "Add MCP server",
      mcpPoolAddTitle: "Add MCP server",
      mcpEditTitle: "Edit {name}",
      mcpPoolAddBody: "Add an MCP server for the engine to call. The server is saved enabled; credentials can be added in the engine's config file later.",
      mcpEditBody: "Change the transport, command or URL. Stored environment variables and headers are kept unchanged.",
      mcpName: "Name",
      mcpNamePlaceholder: "server-name",
      mcpType: "Transport",
      mcpCommand: "Command",
      mcpCommandPlaceholder: "npx",
      mcpArgs: "Arguments",
      mcpArgsPlaceholder: "Comma-separated",
      mcpUrl: "URL",
      mcpUrlPlaceholder: "https://example.com/mcp",
      mcpSave: "Save",
      mcpCancel: "Cancel",
      mcpDelete: "Delete",
      mcpDeleteConfirm: "Confirm delete",
      mcpDeleteHint: "Click Delete again to remove this server from the MCP configuration.",
      mcpAdded: "MCP server added.",
      mcpUpdated: "MCP server updated.",
      mcpDeleted: "MCP server deleted.",
      mcpReload: "Reload",
      mcpReloading: "Reloading…",
      mcpReloadOk: "The engine accepted the reload; statuses return as it reports them.",
      mcpReloadNoEngine: "No running engine to reload.",
      mcpReloadFailed: "The engine did not accept the reload.",
      mcpEditAria: "Edit {name}",
      mcpErrorInvalidName: "Use 1-64 letters, digits, dots, dashes or underscores.",
      mcpErrorExists: "That name is already configured.",
      mcpErrorMissing: "That server is no longer in the configuration.",
      mcpErrorCommand: "A command is required for stdio.",
      mcpErrorUrl: "The URL must start with http:// or https://.",
      mcpErrorFailed: "Could not save the MCP server.",
      engineReadsMcp: "reads MCP",
      engineIgnoresMcp: "does not read MCP",
      // Agent integration (moved from the Settings Agents page)
      configAgentBody: "This engine participates in AIPA as a coding agent. The switches below control that integration.",
      configClose: "Close",
      agentSection: "AGENT",
      agentChip: "AGENT",
      agentChipTitle: "This engine is also an agent integration; its switches are behind the gear.",
      configOpen: "Engine and agent settings",
      agentLoading: "Checking this engine's AIPA integration…",
      agentUnavailable: "Agent settings are unavailable in this build.",
      agentConnected: "Integration connected",
      agentNotConnected: "Integration not installed",
      agentUnknown: "Integration status unknown",
      agentCliFound: "CLI found",
      agentCliMissing: "CLI not found",
      agentHooksHealthy: "Hooks healthy",
      agentHooksAttention: "Hooks need attention",
      agentHooksUnknown: "Hook health unreported",
      agentRecheck: "Recheck",
      agentEnable: "Enable this integration",
      agentEnableDesc: "Off: AIPA stops reacting to this engine's sessions.",
      agentPermissions: "Permission prompts as AIPA bubbles",
      agentPermissionsDesc: "Off: approve in the engine's own terminal instead.",
      agentSubagentPermissions: "Bubbles for subagent requests too",
      agentSubagentPermissionsDesc: "Off: only the main thread's requests bubble.",
      agentHooksManaged: "Manage hooks automatically",
      agentHooksManagedDesc: "Checks at launch and restores the hooks if another tool overwrote them. Installed hooks stay until you uninstall.",
      agentApprovalRouting: "Codex approval routing",
      agentApprovalRoutingDesc: "Intercept: AIPA answers every approval first. Auto: Codex keeps what it can handle.",
      agentRoutingAuto: "Auto",
      agentRoutingIntercept: "Intercept",
      agentInstall: "Install integration",
      agentInstallDesc: "AIPA installs its managed hooks or plugins into this engine.",
      agentUninstall: "Uninstall integration",
      agentUninstallDesc: "Removes only the hooks, plugins or extensions AIPA manages.",
      agentUninstallConfirm: "Uninstall this AIPA-managed integration? Only AIPA-managed hooks, plugins, or extensions will be removed.",
      agentWorking: "Working…",
      agentInstalled: "Integration installed.",
      agentUninstalled: "Integration uninstalled.",
      agentWriteFailed: "Could not save this change.",
      agentOn: "On",
      agentOff: "Off",
      agentMoreHint: "These groups are the Settings Agents page, now inside the engine card. Sessions themselves stay in the engine's own CLI.",
      agentCopy: "Copy",
      agentCopied: "Copied.",
      agentGroupApprovals: "APPROVALS",
      agentGroupAlerts: "ALERTS",
      agentGroupConnection: "CONNECTION",
      agentGroupWsl: "WSL",
      agentGroupQuota: "QUOTA",
      agentGroupAdvanced: "ADVANCED",
      agentGroupInfo: "INFO",
      agentGroupNone: "Nothing to configure for this engine.",
      agentNativeSound: "Native notification sound",
      agentNativeSoundDesc: "Codex plays its own sound when a turn needs attention. Available in Auto routing only.",
      agentIdleAlerts: "Alert me when it waits for input",
      agentIdleAlertsDesc: "A desktop notification when this engine's turn is blocked on you.",
      agentStartWithClaude: "Start with Claude",
      agentStartWithClaudeDesc: "AIPA prepares the Claude integration when it launches.",
      agentStartWithClaudeDisabledDesc: "Turn on automatic hook management first; starting without it would not receive events.",
      agentStartWithCodex: "Start with Codex",
      agentStartWithCodexDesc: "AIPA prepares the Codex integration when it launches.",
      agentCodexHookNotify: "Warn when Codex hooks need attention",
      agentCodexHookNotifyDesc: "One notification when the official hook is disabled, needs review or goes inactive.",
      agentConfigDirs: "Claude config folders",
      agentConfigDirsDesc: "Extra Claude config folders whose sessions AIPA should watch. The primary folder is always included.",
      agentConfigDirsLoading: "Loading config folders…",
      agentConfigDirsEmpty: "No extra config folders.",
      agentConfigDirAdd: "Add folder",
      agentConfigDirPrimary: "Primary",
      agentConfigDirMissing: "Folder missing",
      agentConfigDirLabelPlaceholder: "Label",
      agentConfigDirLabelAria: "Label for {dir}",
      agentConfigDirRemove: "Remove",
      agentHooksOffTitle: "Turn off automatic hook management?",
      agentHooksOffDesc: "Installed Claude hooks stay in place unless you remove them now.",
      agentHooksOffDisableOnly: "Disable only",
      agentHooksOffRemove: "Disable and remove hooks",
      agentHooksRemoved: "Claude hooks removed.",
      agentWslTitle: "Windows Subsystem for Linux",
      agentWslDesc: "Pair this engine inside a distro so its sessions reach AIPA.",
      agentWslScan: "Scan WSL",
      agentWslScanning: "Scanning WSL…",
      agentWslOnlyWindows: "WSL pairing is available on Windows only.",
      agentWslNone: "No distro with this engine was found. Scan to look again.",
      agentWslPair: "Pair",
      agentWslUnpair: "Unpair",
      agentWslPaired: "WSL instance paired.",
      agentWslUnpaired: "WSL instance unpaired.",
      agentWslDeployed: "Hooks deployed",
      agentClaudeQuota: "Collect Claude quota",
      agentClaudeQuotaDesc: "Read the Claude usage windows so AIPA can draw the quota ring.",
      agentInterceptApprovals: "Intercept all approvals",
      agentInterceptApprovalsDesc: "Every approval goes to AIPA first. Same mode as Codex approval routing.",
      agentInfoEngine: "Engine id",
      agentInfoId: "Agent id",
      agentInfoEventSource: "Event source",
      agentInfoVersion: "Version",
      agentInfoConfigPath: "Config path",
      agentInfoExecutable: "Executable",
      agentInfoHookHealth: "Hook health",
      agentDiscover: "Install / discover",
      agentDiscoverBack: "Back to settings",
      agentDiscoverDesc: "Every coding-agent integration AIPA knows. Install one here; every engine this screen equips also gains its switches in the engine card.",
      agentDiscoverTitle: "AGENT INTEGRATIONS",
      agentDiscoverActiveTitle: "Installed or detected",
      agentDiscoverMoreTitle: "Other integrations",
      agentDiscoverFilterPlaceholder: "Filter by name or id",
      agentDiscoverFilterEmpty: "No integration matches that filter.",
      agentDiscoverStatusOnlyHook: "Status only — installs its hook so the pet can show activity.",
      agentDiscoverStatusOnlyPlugin: "Status only — installs its plugin so the pet can show activity.",
      agentDiscoverStatusOnlyExtension: "Status only — installs its extension so the pet can show activity.",
      agentDiscoverStatusOnlyLogPoll: "Status only — reads its logs so the pet can show activity.",
      agentDiscoverApprovalsHook: "Status and approvals — installs its hook so the pet can show activity and approval prompts.",
      agentDiscoverApprovalsPlugin: "Status and approvals — installs its plugin so the pet can show activity and approval prompts.",
      agentDiscoverApprovalsExtension: "Status and approvals — installs its extension so the pet can show activity and approval prompts.",
      agentDiscoverApprovalsLogPoll: "Status and approvals — reads its logs so the pet can show activity and approval prompts.",
      agentDiscoverInstalled: "Installed",
      agentDiscoverDetected: "Detected locally",
      agentDiscoverNotDetected: "Not found",
      agentDiscoverDetectedTitle: "Detected but not installed",
      agentDiscoverDetectedDesc: "Install the integrations the CLI scan found on this machine.",
      agentDiscoverInstallAll: "Install all detected ({n})",
      agentDiscoverPathsTitle: "CUSTOM DISCOVERY PATHS",
      agentDiscoverPathsDesc: "Folders the built-in scan does not know about. A recognized tool found here can be added as an agent.",
      agentDiscoverAddPathTitle: "Add a folder",
      agentDiscoverAddPathDesc: "Pick a folder to scan for coding tools.",
      agentDiscoverAddPath: "Add folder",
      agentDiscoverRemovePath: "Remove",
      agentDiscoverPathsEmpty: "No custom discovery paths.",
      // Provider usage (the old Agents page's Kimi / DeepSeek cards). One
      // status read when this view opens; every network request after that
      // starts from a click.
      agentUsageTitle: "USAGE PROVIDERS",
      agentUsageDesc: "Optional. Connect your own provider key to read that account's usage. The key is used only for this card.",
      agentUsageUnavailable: "Usage provider settings are unavailable in this build.",
      agentUsageLoading: "Checking local connection…",
      agentUsageError: "Status unavailable: {reason}",
      agentUsageFailed: "Could not reach the provider runtime.",
      agentUsageKeyRequired: "Paste an API key first.",
      agentUsageConnectFailed: "Could not connect this key.",
      agentUsageLinkFailed: "Could not open the link in your browser.",
      agentUsageAgentDisabledNote: "Enable the agent first; collection stays off until then.",
      agentUsageSecurity: "The key is stored encrypted by the OS and never leaves this machine except to the provider.",
      agentUsageConnect: "Connect",
      agentUsageReplace: "Replace key",
      agentUsageReconnect: "Reconnect",
      agentUsageDisconnect: "Disconnect",
      agentUsageForget: "Forget credential",
      agentUsageForgetConfirm: "Forget the local encrypted copy? This does not revoke the key at the provider.",
      kimiUsageTitle: "Kimi subscription quota",
      kimiUsageDesc: "A dedicated Kimi Code key; shows that account's 5-hour and weekly usage.",
      kimiUsageAgent: "Kimi Code",
      kimiUsagePlaceholder: "Paste a dedicated Kimi Code API key",
      kimiUsageConsole: "Open Kimi console",
      kimiUsageUnconfigured: "Not connected.",
      kimiUsageConfiguredDisabled: "Key saved; quota connection is off.",
      kimiUsageAgentDisabled: "Key saved; quota collection needs Kimi Code enabled.",
      kimiUsageStorageUnavailable: "The system credential vault is unavailable or the key cannot be read.",
      kimiUsageRefreshing: "Checking Kimi quota…",
      kimiUsageReady: "Connected.",
      kimiUsageFresh: "Quota updated {time}.",
      kimiUsageError: "Kimi quota: {reason}",
      deepseekUsageTitle: "DeepSeek prepaid balance",
      deepseekUsageDesc: "Your own DeepSeek key; checks that account's prepaid balance.",
      deepseekUsageAgent: "DeepSeek Harness",
      deepseekUsagePlaceholder: "Paste your DeepSeek API key",
      deepseekUsageConsole: "Open DeepSeek API keys",
      deepseekUsageUnconfigured: "Not connected.",
      deepseekUsageConfiguredDisabled: "Disconnected; key kept locally.",
      deepseekUsageAgentDisabled: "Key saved; balance checks need DeepSeek Harness enabled.",
      deepseekUsageRejected: "Key rejected. Replace the key or reconnect.",
      deepseekUsageStorageUnavailable: "The system credential vault is unavailable or the key cannot be read.",
      deepseekUsageRefreshing: "Checking balance…",
      deepseekUsageReady: "Ready to check balance.",
      deepseekUsageFresh: "Balance updated {time}. Checks every 5 minutes.",
      deepseekUsagePaused: "Balance checks paused during sleep.",
      deepseekUsageRateLimited: "Too many requests; AIPA retries at the next check.",
      deepseekUsagePaymentRequired: "The balance service requires payment; AIPA retries at the next check.",
      deepseekUsageTimeout: "The balance check timed out; AIPA retries at the next check.",
      deepseekUsageNetworkError: "Could not connect to DeepSeek; AIPA retries at the next check.",
      deepseekUsageServerError: "DeepSeek is temporarily unavailable; AIPA retries at the next check.",
      deepseekUsageMalformed: "DeepSeek returned an invalid balance response; AIPA retries at the next check.",
      deepseekUsageHttpError: "DeepSeek could not complete the balance check; AIPA retries at the next check.",
      deepseekUsageError: "Balance check failed: {reason}",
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
      figureHint: "长按左右拖动可旋转",
      filterGroup: "范围",
      filterAll: "全部",
      filterPersonal: "个人",
      filterProject: "项目",
      engine: "引擎",
      model: "模型",
      skill: "技能",
      workflow: "工作流",
      expert: "专家",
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
      addKeyBody: "{name} 需要 API 密钥才能运行。直接在这里填写；同一个对话框里还有基础 URL 和默认模型。",
      openSettings: "配置",
      configTitle: "配置 {name}",
      configBody: "密钥加密保存，之后不会再显示。基础 URL 和默认模型用于对话没有指定模型时该引擎实际运行的内容。",
      configBodyNoUrl: "密钥加密保存，之后不会再显示。默认模型用于对话没有指定模型时该引擎实际运行的内容。",
      configKey: "API 密钥",
      configKeyPlaceholder: "粘贴密钥",
      configKeyStatus: "密钥已保存",
      configKeyMissing: "尚未保存密钥",
      configBaseUrl: "基础 URL",
      configModel: "默认模型",
      configSave: "保存",
      configClearKey: "清除密钥",
      configCancel: "取消",
      configSaved: "引擎配置已保存。",
      configSaveFailed: "无法保存引擎配置。",
      configKeyInvalid: "该密钥不可用。",
      configKeyRequired: "请先填写密钥。",
      configUrlInvalid: "请填写 http:// 或 https:// 开头的地址，或留空。",
      configModelInvalid: "模型 id 只能包含字母、数字和 . _ : / + -。",
      configKeyCleared: "密钥已清除。",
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
      source: "来源",
      rarityLabel: "稀有度",
      status: "状态",
      slotAccepts: "可放入",
      slotChange: "更换方式",
      slotAcceptsEngine: "背包中的引擎卡片。装备的引擎运行下一轮。",
      slotAcceptsModel: "背包中的模型卡片。该模型运行下一轮。",
      slotAcceptsSkill: "背包中的技能、工作流或专家卡片。三者共用这个列表。",
      slotAcceptsKey: "背包中的 API 密钥卡片。同一时间只有一个密钥生效。",
      slotAcceptsMcp: "背包中的 MCP 服务器卡片。列表会保留你装备的每个服务器。",
      slotSwapHint: "把对应卡片拖到这里，双击卡片装备，或按行上的 × 移除。",
      skillSlotHint: "把技能、工作流或专家拖到这里。",
      mcpSlotHint: "把 MCP 服务器拖到这里。",
      stepsOne: "{n} 步",
      stepsMany: "{n} 步",
      presetSource: "预设",
      customSource: "自定义",
      equipped: "已装备",
      notEquipped: "未装备",
      personal: "个人",
      project: "项目",
      unequipHint: "双击或按 Delete 卸下。",
      emptySlotTitle: "空槽位",
      wrongCategory: "这张卡片不能放进这个槽位。",
      allSlotsFull: "技能列表已满——先移除一行再装备。",
      capacity: "已装备 {skills} 个技能 · {mcp} 个服务器",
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
      workflowSteps: "步骤",
      expertPrompt: "提示词",
      matchesInTabs: "其他分类匹配：{tabs}",
      countLabel: "个槽位已装备",
      // Key pool
      key: "密钥",
      keys: "API 密钥",
      keySlotEmpty: "空",
      keyDesc: "下一轮使用的 API 密钥。",
      keyEquippedStatus: "已装备密钥：{name}",
      keyRemovedStatus: "已清空密钥槽位。",
      keyEndpoint: "端点",
      keyState: "状态",
      keyOfficial: "官方端点",
      keyEnabled: "已启用",
      keyDisabled: "已停用",
      keyExhausted: "额度耗尽",
      keyNoSecret: "未存储密钥值",
      keyLockedDisabled: "该密钥已停用。请在密钥卡片的齿轮中启用。",
      keyLockedExhausted: "该密钥额度已耗尽。请在密钥卡片的齿轮中删除或替换。",
      keyLockedNoKey: "该密钥没有值。请在密钥卡片的齿轮中替换。",
      keyHint: "装备密钥后，下一轮将使用它。",
      keySlotHint: "只有已启用且未耗尽的密钥才能装备。",
      noKeys: "密钥池中还没有密钥。",
      addKeyCell: "添加 API 密钥",
      keyPoolAddTitle: "添加 API 密钥",
      keyPoolEditTitle: "编辑 {name}",
      keyPoolAddBody: "密钥池保存此应用可以使用的密钥。密钥会被存储且不再显示；卡片上只保留标签和掩码预览。",
      keyPoolEditBody: "修改标签、端点或密钥。留空密钥则保留已存储的密钥。",
      keyPoolLabel: "标签",
      keyPoolLabelPlaceholder: "可选名称",
      keyPoolKey: "API 密钥",
      keyPoolKeyPlaceholder: "粘贴密钥",
      keyPoolKeyStored: "已存储密钥：{masked}",
      keyPoolKeyKeep: "留空以保留已存储的密钥。",
      keyPoolBaseUrl: "基础 URL",
      keyPoolBaseUrlPlaceholder: "可选，https://…",
      keyPoolBaseUrlHint: "留空则使用官方端点。",
      keyPoolEnabled: "启用",
      keyPoolOn: "开",
      keyPoolOff: "关",
      keyPoolSave: "保存",
      keyPoolCancel: "取消",
      keyPoolDelete: "删除",
      keyPoolDeleteConfirm: "确认删除",
      keyPoolDeleteHint: "再次点击“删除”即可从密钥池中移除此密钥。",
      keyPoolAdded: "已添加密钥。",
      keyPoolUpdated: "已更新密钥。",
      keyPoolDeleted: "已删除密钥。",
      keyPoolErrorEmpty: "请输入 API 密钥。",
      keyPoolErrorInvalid: "该密钥或基础 URL 无效。",
      keyPoolErrorLimit: "密钥池已满。请先删除一个密钥。",
      keyPoolErrorFailed: "无法保存密钥。",
      keyPoolErrorMissing: "该密钥已不在密钥池中。",
      keyPoolEditAria: "编辑 {name}",
      // Per-key quota lookup (official DeepSeek / Kimi endpoints only)
      keyQuotaTitle: "额度",
      keyQuotaCheck: "查询额度",
      keyQuotaChecking: "正在查询额度…",
      keyQuotaHint: "使用已存储的密钥查询服务商的官方额度端点。",
      keyQuotaBalanceLine: "余额 {amount}",
      keyQuotaFiveHour: "5 小时已用 {percent}%",
      keyQuotaFiveHourReset: "5 小时已用 {percent}%（重置 {time}）",
      keyQuotaWeekly: "每周已用 {percent}%",
      keyQuotaWeeklyReset: "每周已用 {percent}%（重置 {time}）",
      keyQuotaUnsupported: "该服务商不支持查询额度。",
      keyQuotaErrInvalidKey: "该密钥无法使用。",
      keyQuotaErrRejected: "密钥被拒绝，请检查它是否适用于该服务商。",
      keyQuotaErrPayment: "该账户需要付费或有效的会员。",
      keyQuotaErrRate: "请求过于频繁，请稍后再试。",
      keyQuotaErrForbidden: "服务商拒绝访问（地区或权限限制）。",
      keyQuotaErrTimeout: "请求超时。",
      keyQuotaErrNetwork: "网络错误，请检查网络连接。",
      keyQuotaErrMalformed: "服务商返回了无法识别的响应。",
      keyQuotaErrHttp: "查询额度失败。",
      keyQuotaNoKey: "该密钥没有值。请在卡片齿轮中替换。",
      keyQuotaMissing: "该密钥已不在密钥池中。",
      // MCP
      mcp: "MCP",
      mcps: "MCP 服务器",
      toolset: "工具组",
      mcpDesc: "提供给引擎使用的 MCP 服务器。",
      mcpEquippedStatus: "已装备 MCP 服务器：{name}",
      mcpRemovedStatus: "已从工具组中移除 MCP 服务器。",
      mcpEnabled: "已启用",
      mcpDisabled: "已停用",
      mcpTransport: "传输",
      mcpRuntime: "运行状态",
      mcpReadBy: "读取方",
      mcpRuntimeStarting: "启动中",
      mcpRuntimeReady: "就绪",
      mcpRuntimeFailed: "失败",
      mcpRuntimeCancelled: "已停止",
      mcpRuntimeIdle: "未报告",
      mcpFailureReason: "失败原因",
      mcpEnvKeys: "环境变量：{names}",
      mcpHeaderKeys: "请求头：{names}",
      mcpNoSecrets: "不显示任何环境变量或请求头的值。",
      mcpEquipHint: "装备服务器会为引擎启用它；移除则会停用。",
      mcpIgnoreHint: "{engine} 不读取 MCP 配置，此槽位对其回合没有效果。",
      mcpEngineNote: "由 {engine} 读取。",
      mcpEngineCodex: "Codex",
      mcpEngineClaude: "Claude Code",
      mcpEngineGeneric: "当前引擎",
      noMcp: "还没有配置 MCP 服务器。",
      addMcpCell: "添加 MCP 服务器",
      mcpPoolAddTitle: "添加 MCP 服务器",
      mcpEditTitle: "编辑 {name}",
      mcpPoolAddBody: "添加一个供引擎调用的 MCP 服务器。服务器保存后默认启用；环境变量等凭据后续可在引擎配置文件中补充。",
      mcpEditBody: "修改传输方式、命令或 URL。已保存的环境变量和请求头保持不变。",
      mcpName: "名称",
      mcpNamePlaceholder: "server-name",
      mcpType: "传输方式",
      mcpCommand: "命令",
      mcpCommandPlaceholder: "npx",
      mcpArgs: "参数",
      mcpArgsPlaceholder: "以逗号分隔",
      mcpUrl: "URL",
      mcpUrlPlaceholder: "https://example.com/mcp",
      mcpSave: "保存",
      mcpCancel: "取消",
      mcpDelete: "删除",
      mcpDeleteConfirm: "确认删除",
      mcpDeleteHint: "再次点击“删除”即可从 MCP 配置中移除此服务器。",
      mcpAdded: "已添加 MCP 服务器。",
      mcpUpdated: "已更新 MCP 服务器。",
      mcpDeleted: "已删除 MCP 服务器。",
      mcpReload: "重新加载",
      mcpReloading: "正在重新加载…",
      mcpReloadOk: "引擎已接受重新加载；状态将随其报告显示。",
      mcpReloadNoEngine: "没有可重新加载的运行中引擎。",
      mcpReloadFailed: "引擎未接受重新加载。",
      mcpEditAria: "编辑 {name}",
      mcpErrorInvalidName: "请使用 1–64 个字母、数字、点、短横线或下划线。",
      mcpErrorExists: "该名称已配置。",
      mcpErrorMissing: "该服务器已不在配置中。",
      mcpErrorCommand: "stdio 需要命令。",
      mcpErrorUrl: "URL 必须以 http:// 或 https:// 开头。",
      mcpErrorFailed: "无法保存 MCP 服务器。",
      engineReadsMcp: "读取 MCP",
      engineIgnoresMcp: "不读取 MCP",
      // Agent integration (moved from the Settings Agents page)
      configAgentBody: "此引擎作为编程代理接入 AIPA，下面的开关控制这项集成。",
      configClose: "关闭",
      agentSection: "代理",
      agentChip: "代理",
      agentChipTitle: "这个引擎同时是一个代理集成，开关在齿轮里。",
      configOpen: "引擎与代理设置",
      agentLoading: "正在检查此引擎的 AIPA 集成…",
      agentUnavailable: "此版本暂不可用代理设置。",
      agentConnected: "集成已连接",
      agentNotConnected: "集成未安装",
      agentUnknown: "集成状态未知",
      agentCliFound: "已找到 CLI",
      agentCliMissing: "未找到 CLI",
      agentHooksHealthy: "Hooks 正常",
      agentHooksAttention: "Hooks 需要处理",
      agentHooksUnknown: "未报告 Hook 状态",
      agentRecheck: "重新检测",
      agentEnable: "启用此集成",
      agentEnableDesc: "关闭后，AIPA 不再响应该引擎的会话。",
      agentPermissions: "权限请求弹 AIPA 气泡",
      agentPermissionsDesc: "关了就回它自己的终端里批。",
      agentSubagentPermissions: "子 agent 的请求也弹气泡",
      agentSubagentPermissionsDesc: "关了就只弹主线程的。",
      agentHooksManaged: "自动管理 hooks",
      agentHooksManagedDesc: "启动时检查，settings 被别的工具覆盖了就自动补回。已装的 hooks 留着，除非你卸载。",
      agentApprovalRouting: "Codex 审批路由",
      agentApprovalRoutingDesc: "拦截：所有审批先交给 AIPA。自动：Codex 能自己处理的留给 Codex。",
      agentRoutingAuto: "自动",
      agentRoutingIntercept: "拦截",
      agentInstall: "安装集成",
      agentInstallDesc: "AIPA 会把它管理的 hooks 或插件安装到这个引擎。",
      agentUninstall: "卸载集成",
      agentUninstallDesc: "只移除 AIPA 管理的 hooks、插件或扩展。",
      agentUninstallConfirm: "要卸载这个由 AIPA 管理的集成吗？只会移除 AIPA 管理的 hooks、插件或扩展。",
      agentWorking: "处理中…",
      agentInstalled: "集成已安装。",
      agentUninstalled: "集成已卸载。",
      agentWriteFailed: "无法保存此更改。",
      agentOn: "开",
      agentOff: "关",
      agentMoreHint: "这些分组就是原来的设置代理页，现在放进了引擎卡片。会话本身仍在引擎自己的 CLI 里。",
      agentCopy: "复制",
      agentCopied: "已复制。",
      agentGroupApprovals: "审批",
      agentGroupAlerts: "提醒",
      agentGroupConnection: "连接",
      agentGroupWsl: "WSL",
      agentGroupQuota: "额度",
      agentGroupAdvanced: "高级",
      agentGroupInfo: "信息",
      agentGroupNone: "此引擎没有可配置项。",
      agentNativeSound: "原生通知音",
      agentNativeSoundDesc: "Codex 在回合需要你处理时播放自己的提示音。仅自动路由下可用。",
      agentIdleAlerts: "等待输入时提醒我",
      agentIdleAlertsDesc: "此引擎的回合卡在你身上时发一条桌面通知。",
      agentStartWithClaude: "随 Claude 启动",
      agentStartWithClaudeDesc: "AIPA 启动时一并准备 Claude 集成。",
      agentStartWithClaudeDisabledDesc: "请先开启自动管理 hooks；不管理就收不到事件。",
      agentStartWithCodex: "随 Codex 启动",
      agentStartWithCodexDesc: "AIPA 启动时一并准备 Codex 集成。",
      agentCodexHookNotify: "Codex hooks 异常时提醒",
      agentCodexHookNotifyDesc: "官方 hook 被关闭、需要检查或失效时只提醒一次。",
      agentConfigDirs: "Claude 配置文件夹",
      agentConfigDirsDesc: "AIPA 还需要监听的额外 Claude 配置文件夹。主文件夹始终包含。",
      agentConfigDirsLoading: "正在读取配置文件夹…",
      agentConfigDirsEmpty: "没有额外配置文件夹。",
      agentConfigDirAdd: "添加文件夹",
      agentConfigDirPrimary: "主文件夹",
      agentConfigDirMissing: "文件夹不存在",
      agentConfigDirLabelPlaceholder: "标签",
      agentConfigDirLabelAria: "{dir} 的标签",
      agentConfigDirRemove: "移除",
      agentHooksOffTitle: "关闭自动管理 hooks？",
      agentHooksOffDesc: "现在不移除的话，已装的 Claude hooks 会继续保留。",
      agentHooksOffDisableOnly: "只关闭自动管理",
      agentHooksOffRemove: "关闭并移除 hooks",
      agentHooksRemoved: "已移除 Claude hooks。",
      agentWslTitle: "适用于 Linux 的 Windows 子系统",
      agentWslDesc: "在某个发行版里配对此引擎，让它的会话进入 AIPA。",
      agentWslScan: "扫描 WSL",
      agentWslScanning: "正在扫描 WSL…",
      agentWslOnlyWindows: "WSL 配对仅在 Windows 上可用。",
      agentWslNone: "没有找到装了这个引擎的发行版。可以再扫描一次。",
      agentWslPair: "配对",
      agentWslUnpair: "取消配对",
      agentWslPaired: "WSL 实例已配对。",
      agentWslUnpaired: "WSL 实例已取消配对。",
      agentWslDeployed: "Hooks 已部署",
      agentClaudeQuota: "收集 Claude 额度",
      agentClaudeQuotaDesc: "读取 Claude 的用量窗口，AIPA 才能绘制额度环。",
      agentInterceptApprovals: "拦截所有审批",
      agentInterceptApprovalsDesc: "所有审批先交给 AIPA。与 Codex 审批路由是同一个模式。",
      agentInfoEngine: "引擎 ID",
      agentInfoId: "代理 ID",
      agentInfoEventSource: "事件来源",
      agentInfoVersion: "版本",
      agentInfoConfigPath: "配置路径",
      agentInfoExecutable: "可执行文件",
      agentInfoHookHealth: "Hook 状态",
      agentDiscover: "安装 / 发现",
      agentDiscoverBack: "返回设置",
      agentDiscoverDesc: "AIPA 已知的全部编程代理集成。在这里安装后，本界面装备的引擎还会在引擎卡片里显示开关。",
      agentDiscoverTitle: "代理集成",
      agentDiscoverActiveTitle: "已安装或已检测",
      agentDiscoverMoreTitle: "其他集成",
      agentDiscoverFilterPlaceholder: "按名称或 ID 筛选",
      agentDiscoverFilterEmpty: "没有符合筛选条件的集成。",
      agentDiscoverStatusOnlyHook: "仅状态——安装它的 hook，让桌宠显示活动。",
      agentDiscoverStatusOnlyPlugin: "仅状态——安装它的插件，让桌宠显示活动。",
      agentDiscoverStatusOnlyExtension: "仅状态——安装它的扩展，让桌宠显示活动。",
      agentDiscoverStatusOnlyLogPoll: "仅状态——读取它的日志，让桌宠显示活动。",
      agentDiscoverApprovalsHook: "状态与审批——安装它的 hook，让桌宠显示活动并弹出审批。",
      agentDiscoverApprovalsPlugin: "状态与审批——安装它的插件，让桌宠显示活动并弹出审批。",
      agentDiscoverApprovalsExtension: "状态与审批——安装它的扩展，让桌宠显示活动并弹出审批。",
      agentDiscoverApprovalsLogPoll: "状态与审批——读取它的日志，让桌宠显示活动并弹出审批。",
      agentDiscoverInstalled: "已安装",
      agentDiscoverDetected: "本机已检测到",
      agentDiscoverNotDetected: "未找到",
      agentDiscoverDetectedTitle: "已检测但未安装",
      agentDiscoverDetectedDesc: "安装本机扫描找到的集成。",
      agentDiscoverInstallAll: "全部安装（{n}）",
      agentDiscoverPathsTitle: "自定义发现路径",
      agentDiscoverPathsDesc: "内置扫描不认识的文件夹。在这里识别到的工具可以添加为代理。",
      agentDiscoverAddPathTitle: "添加文件夹",
      agentDiscoverAddPathDesc: "选择一个文件夹来扫描编程工具。",
      agentDiscoverAddPath: "添加文件夹",
      agentDiscoverRemovePath: "移除",
      agentDiscoverPathsEmpty: "没有自定义发现路径。",
      // 服务商用量（原设置代理页的 Kimi / DeepSeek 卡片）。打开此视图时只读取
      // 一次状态，其余网络请求都由点击发起。
      agentUsageTitle: "服务商用量",
      agentUsageDesc: "可选。连接自己的服务商 key 读取该账户的用量。key 只用于这张卡片。",
      agentUsageUnavailable: "此版本暂不可用服务商用量设置。",
      agentUsageLoading: "正在检查本机连接…",
      agentUsageError: "状态不可用：{reason}",
      agentUsageFailed: "无法连接服务商运行时。",
      agentUsageKeyRequired: "请先粘贴 API key。",
      agentUsageConnectFailed: "无法连接此 key。",
      agentUsageLinkFailed: "无法在浏览器中打开链接。",
      agentUsageAgentDisabledNote: "请先启用对应的代理，启用前不会收集。",
      agentUsageSecurity: "key 由系统凭据库加密保存，除服务商外不会离开本机。",
      agentUsageConnect: "连接",
      agentUsageReplace: "更换 key",
      agentUsageReconnect: "重新连接",
      agentUsageDisconnect: "断开",
      agentUsageForget: "忘记本机 key",
      agentUsageForgetConfirm: "忘记本机加密副本？这不会撤销服务商处的 key。",
      kimiUsageTitle: "Kimi 订阅额度",
      kimiUsageDesc: "专用的 Kimi Code key，显示该账户的 5 小时与每周用量。",
      kimiUsageAgent: "Kimi Code",
      kimiUsagePlaceholder: "粘贴专用的 Kimi Code API key",
      kimiUsageConsole: "打开 Kimi 控制台",
      kimiUsageUnconfigured: "尚未连接。",
      kimiUsageConfiguredDisabled: "key 已保存，额度连接已关闭。",
      kimiUsageAgentDisabled: "key 已保存；需要启用 Kimi Code 才能收集额度。",
      kimiUsageStorageUnavailable: "系统凭据库不可用，或 key 无法读取。",
      kimiUsageRefreshing: "正在查询 Kimi 额度…",
      kimiUsageReady: "已连接。",
      kimiUsageFresh: "额度已更新（{time}）。",
      kimiUsageError: "Kimi 额度：{reason}",
      deepseekUsageTitle: "DeepSeek 预付余额",
      deepseekUsageDesc: "自己的 DeepSeek key，查询该账户的预付余额。",
      deepseekUsageAgent: "DeepSeek Harness",
      deepseekUsagePlaceholder: "粘贴自己的 DeepSeek API key",
      deepseekUsageConsole: "打开 DeepSeek API keys",
      deepseekUsageUnconfigured: "尚未连接。",
      deepseekUsageConfiguredDisabled: "已断开，key 保留在本机。",
      deepseekUsageAgentDisabled: "key 已保存；需要启用 DeepSeek Harness 才能查询余额。",
      deepseekUsageRejected: "key 被拒。请更换 key 或重新连接。",
      deepseekUsageStorageUnavailable: "系统凭据库不可用，或 key 无法读取。",
      deepseekUsageRefreshing: "正在查询余额…",
      deepseekUsageReady: "可以查询余额。",
      deepseekUsageFresh: "余额已更新（{time}），每 5 分钟查询一次。",
      deepseekUsagePaused: "休眠期间暂停余额查询。",
      deepseekUsageRateLimited: "请求过于频繁，将在下次查询时自动重试。",
      deepseekUsagePaymentRequired: "余额服务要求付款，将在下次查询时自动重试。",
      deepseekUsageTimeout: "余额查询超时，将在下次查询时自动重试。",
      deepseekUsageNetworkError: "暂时无法连接 DeepSeek，将在下次查询时自动重试。",
      deepseekUsageServerError: "DeepSeek 服务暂时不可用，将在下次查询时自动重试。",
      deepseekUsageMalformed: "DeepSeek 返回的余额数据无效，将在下次查询时自动重试。",
      deepseekUsageHttpError: "DeepSeek 暂时未能完成余额查询，将在下次查询时自动重试。",
      deepseekUsageError: "余额查询失败：{reason}",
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
      figureHint: "길게 누른 채 좌우로 드래그해 회전",
      filterGroup: "범위",
      filterAll: "전체",
      filterPersonal: "개인",
      filterProject: "프로젝트",
      engine: "엔진",
      model: "모델",
      skill: "스킬",
      workflow: "워크플로",
      expert: "전문가",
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
      addKeyBody: "{name}을(를) 실행하려면 API 키가 필요합니다. 여기에 바로 입력하세요. 같은 대화상자에 기본 URL과 기본 모델도 있습니다.",
      openSettings: "구성",
      configTitle: "{name} 구성",
      configBody: "키는 암호화되어 저장되며 다시 표시되지 않습니다. 기본 URL과 기본 모델은 채팅이 자체 모델을 지정하지 않았을 때 이 엔진이 실행하는 값입니다.",
      configBodyNoUrl: "키는 암호화되어 저장되며 다시 표시되지 않습니다. 기본 모델은 채팅이 자체 모델을 지정하지 않았을 때 이 엔진이 실행하는 값입니다.",
      configKey: "API 키",
      configKeyPlaceholder: "키 붙여넣기",
      configKeyStatus: "키 저장됨",
      configKeyMissing: "저장된 키 없음",
      configBaseUrl: "기본 URL",
      configModel: "기본 모델",
      configSave: "저장",
      configClearKey: "키 지우기",
      configCancel: "취소",
      configSaved: "엔진 구성이 저장되었습니다.",
      configSaveFailed: "엔진 구성을 저장할 수 없습니다.",
      configKeyInvalid: "사용할 수 없는 키입니다.",
      configKeyRequired: "먼저 키를 입력하세요.",
      configUrlInvalid: "http:// 또는 https:// 주소를 입력하거나 비워 두세요.",
      configModelInvalid: "모델 id에는 문자, 숫자, . _ : / + - 만 사용할 수 있습니다.",
      configKeyCleared: "키가 지워졌습니다.",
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
      source: "출처",
      rarityLabel: "희귀도",
      status: "상태",
      slotAccepts: "받는 항목",
      slotChange: "바꾸는 방법",
      slotAcceptsEngine: "인벤토리의 엔진 카드입니다. 장착된 엔진이 다음 턴을 실행합니다.",
      slotAcceptsModel: "인벤토리의 모델 카드입니다. 그 모델이 다음 턴을 실행합니다.",
      slotAcceptsSkill: "인벤토리의 스킬·워크플로·전문가 카드입니다. 세 가지가 이 목록을 함께 씁니다.",
      slotAcceptsKey: "인벤토리의 API 키 카드입니다. 한 번에 키 하나만 사용합니다.",
      slotAcceptsMcp: "인벤토리의 MCP 서버 카드입니다. 장착한 모든 서버가 목록에 남습니다.",
      slotSwapHint: "맞는 카드를 여기로 끌거나, 카드를 더블클릭하거나, 행의 ×로 제거하세요.",
      skillSlotHint: "스킬, 워크플로 또는 전문가를 여기로 끌어오세요.",
      mcpSlotHint: "MCP 서버를 여기로 끌어오세요.",
      stepsOne: "{n}단계",
      stepsMany: "{n}단계",
      presetSource: "프리셋",
      customSource: "사용자 지정",
      equipped: "장착됨",
      notEquipped: "장착 안 됨",
      personal: "개인",
      project: "프로젝트",
      unequipHint: "더블클릭하거나 Delete로 해제하세요.",
      emptySlotTitle: "빈 슬롯",
      wrongCategory: "이 카드는 이 슬롯에 맞지 않습니다.",
      allSlotsFull: "스킬 목록이 가득 찼습니다. 행을 하나 제거한 뒤 장착하세요.",
      capacity: "장착한 스킬 {skills} · 서버 {mcp}",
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
      workflowSteps: "단계",
      expertPrompt: "프롬프트",
      matchesInTabs: "다른 탭에서 일치: {tabs}",
      countLabel: "슬롯 장착됨",
      // Key pool
      key: "키",
      keys: "API 키",
      keySlotEmpty: "비어 있음",
      keyDesc: "다음 턴이 사용하는 API 키입니다.",
      keyEquippedStatus: "키 장착: {name}",
      keyRemovedStatus: "키 슬롯을 비웠습니다.",
      keyEndpoint: "엔드포인트",
      keyState: "상태",
      keyOfficial: "공식 엔드포인트",
      keyEnabled: "사용 중",
      keyDisabled: "사용 안 함",
      keyExhausted: "할당량 소진",
      keyNoSecret: "저장된 키 값 없음",
      keyLockedDisabled: "이 키는 사용 안 함 상태입니다. 키 카드의 톱니에서 켜세요.",
      keyLockedExhausted: "이 키는 할당량이 소진되었습니다. 키 카드의 톱니에서 삭제하거나 교체하세요.",
      keyLockedNoKey: "이 키에 값이 없습니다. 키 카드의 톱니에서 교체하세요.",
      keyHint: "키를 장착하면 다음 턴부터 그 키를 사용합니다.",
      keySlotHint: "사용 중이며 할당량이 남은 키만 장착할 수 있습니다.",
      noKeys: "키 풀에 아직 키가 없습니다.",
      addKeyCell: "API 키 추가",
      keyPoolAddTitle: "API 키 추가",
      keyPoolEditTitle: "{name} 편집",
      keyPoolAddBody: "키 풀은 이 앱이 실행할 수 있는 키를 보관합니다. 키는 저장되며 다시 표시되지 않고, 카드에는 이름과 가림 처리된 미리보기만 남습니다.",
      keyPoolEditBody: "이름, 엔드포인트 또는 키를 바꿉니다. 키를 비워 두면 저장된 키를 유지합니다.",
      keyPoolLabel: "이름",
      keyPoolLabelPlaceholder: "선택 이름",
      keyPoolKey: "API 키",
      keyPoolKeyPlaceholder: "키를 붙여넣으세요",
      keyPoolKeyStored: "저장된 키: {masked}",
      keyPoolKeyKeep: "비워 두면 저장된 키를 유지합니다.",
      keyPoolBaseUrl: "기본 URL",
      keyPoolBaseUrlPlaceholder: "선택, https://…",
      keyPoolBaseUrlHint: "비워 두면 공식 엔드포인트를 사용합니다.",
      keyPoolEnabled: "사용",
      keyPoolOn: "켜짐",
      keyPoolOff: "꺼짐",
      keyPoolSave: "저장",
      keyPoolCancel: "취소",
      keyPoolDelete: "삭제",
      keyPoolDeleteConfirm: "삭제 확인",
      keyPoolDeleteHint: "삭제를 한 번 더 누르면 이 키를 키 풀에서 제거합니다.",
      keyPoolAdded: "키를 추가했습니다.",
      keyPoolUpdated: "키를 업데이트했습니다.",
      keyPoolDeleted: "키를 삭제했습니다.",
      keyPoolErrorEmpty: "API 키를 입력하세요.",
      keyPoolErrorInvalid: "키 또는 기본 URL이 올바르지 않습니다.",
      keyPoolErrorLimit: "키 풀이 가득 찼습니다. 먼저 키를 삭제하세요.",
      keyPoolErrorFailed: "키를 저장하지 못했습니다.",
      keyPoolErrorMissing: "해당 키가 더 이상 키 풀에 없습니다.",
      keyPoolEditAria: "{name} 편집",
      // Per-key quota lookup (official DeepSeek / Kimi endpoints only)
      keyQuotaTitle: "할당량",
      keyQuotaCheck: "할당량 확인",
      keyQuotaChecking: "할당량 확인 중…",
      keyQuotaHint: "저장된 키로 서비스 제공자의 공식 할당량 엔드포인트를 조회합니다.",
      keyQuotaBalanceLine: "잔액 {amount}",
      keyQuotaFiveHour: "5시간 사용량 {percent}%",
      keyQuotaFiveHourReset: "5시간 사용량 {percent}% ({time} 초기화)",
      keyQuotaWeekly: "주간 사용량 {percent}%",
      keyQuotaWeeklyReset: "주간 사용량 {percent}% ({time} 초기화)",
      keyQuotaUnsupported: "이 서비스 제공자는 할당량 조회를 지원하지 않습니다.",
      keyQuotaErrInvalidKey: "이 키는 사용할 수 없습니다.",
      keyQuotaErrRejected: "키가 거부되었습니다. 이 서비스 제공자에 유효한지 확인하세요.",
      keyQuotaErrPayment: "이 계정은 결제 또는 활성 멤버십이 필요합니다.",
      keyQuotaErrRate: "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
      keyQuotaErrForbidden: "서비스 제공자가 접근을 거부했습니다(지역 또는 권한).",
      keyQuotaErrTimeout: "요청 시간이 초과되었습니다.",
      keyQuotaErrNetwork: "네트워크 오류입니다. 연결을 확인하세요.",
      keyQuotaErrMalformed: "서비스 제공자가 예상치 못한 응답을 반환했습니다.",
      keyQuotaErrHttp: "할당량 조회에 실패했습니다.",
      keyQuotaNoKey: "이 키에 값이 없습니다. 카드의 톱니에서 교체하세요.",
      keyQuotaMissing: "해당 키가 더 이상 키 풀에 없습니다.",
      // MCP
      mcp: "MCP",
      mcps: "MCP 서버",
      toolset: "도구 세트",
      mcpDesc: "엔진에 제공되는 MCP 서버입니다.",
      mcpEquippedStatus: "MCP 서버 장착: {name}",
      mcpRemovedStatus: "도구 세트에서 MCP 서버를 제거했습니다.",
      mcpEnabled: "사용 중",
      mcpDisabled: "사용 안 함",
      mcpTransport: "전송",
      mcpRuntime: "실행 상태",
      mcpReadBy: "읽는 엔진",
      mcpRuntimeStarting: "시작 중",
      mcpRuntimeReady: "준비됨",
      mcpRuntimeFailed: "실패",
      mcpRuntimeCancelled: "중지됨",
      mcpRuntimeIdle: "보고 없음",
      mcpFailureReason: "실패 이유",
      mcpEnvKeys: "환경 변수: {names}",
      mcpHeaderKeys: "헤더: {names}",
      mcpNoSecrets: "환경 변수나 헤더의 값은 표시하지 않습니다.",
      mcpEquipHint: "서버를 장착하면 엔진에서 사용하도록 켭니다. 제거하면 끕니다.",
      mcpIgnoreHint: "{engine}은(는) MCP 구성을 읽지 않으므로 이 슬롯은 해당 턴에 효과가 없습니다.",
      mcpEngineNote: "{engine}이(가) 읽습니다.",
      mcpEngineCodex: "Codex",
      mcpEngineClaude: "Claude Code",
      mcpEngineGeneric: "현재 엔진",
      noMcp: "구성된 MCP 서버가 없습니다.",
      addMcpCell: "MCP 서버 추가",
      mcpPoolAddTitle: "MCP 서버 추가",
      mcpEditTitle: "{name} 편집",
      mcpPoolAddBody: "엔진이 호출할 MCP 서버를 추가합니다. 서버는 사용 상태로 저장되며, 자격 증명은 나중에 엔진 설정 파일에 추가할 수 있습니다.",
      mcpEditBody: "전송 방식, 명령 또는 URL을 바꿉니다. 저장된 환경 변수와 헤더는 그대로 유지됩니다.",
      mcpName: "이름",
      mcpNamePlaceholder: "server-name",
      mcpType: "전송 방식",
      mcpCommand: "명령",
      mcpCommandPlaceholder: "npx",
      mcpArgs: "인수",
      mcpArgsPlaceholder: "쉼표로 구분",
      mcpUrl: "URL",
      mcpUrlPlaceholder: "https://example.com/mcp",
      mcpSave: "저장",
      mcpCancel: "취소",
      mcpDelete: "삭제",
      mcpDeleteConfirm: "삭제 확인",
      mcpDeleteHint: "삭제를 한 번 더 누르면 MCP 구성에서 이 서버를 제거합니다.",
      mcpAdded: "MCP 서버를 추가했습니다.",
      mcpUpdated: "MCP 서버를 업데이트했습니다.",
      mcpDeleted: "MCP 서버를 삭제했습니다.",
      mcpReload: "다시 불러오기",
      mcpReloading: "다시 불러오는 중…",
      mcpReloadOk: "엔진이 다시 불러오기를 수락했습니다. 상태는 엔진이 보고하는 대로 표시됩니다.",
      mcpReloadNoEngine: "다시 불러올 실행 중인 엔진이 없습니다.",
      mcpReloadFailed: "엔진이 다시 불러오기를 수락하지 않았습니다.",
      mcpEditAria: "{name} 편집",
      mcpErrorInvalidName: "1–64자의 영문, 숫자, 점, 하이픈 또는 밑줄을 사용하세요.",
      mcpErrorExists: "이미 구성된 이름입니다.",
      mcpErrorMissing: "해당 서버가 더 이상 구성에 없습니다.",
      mcpErrorCommand: "stdio에는 명령이 필요합니다.",
      mcpErrorUrl: "URL은 http:// 또는 https://로 시작해야 합니다.",
      mcpErrorFailed: "MCP 서버를 저장하지 못했습니다.",
      engineReadsMcp: "MCP 사용",
      engineIgnoresMcp: "MCP 미사용",
      // Agent integration (moved from the Settings Agents page)
      configAgentBody: "이 엔진은 코딩 에이전트로 AIPA에 연결됩니다. 아래 스위치가 그 통합을 제어합니다.",
      configClose: "닫기",
      agentSection: "에이전트",
      agentChip: "에이전트",
      agentChipTitle: "이 엔진은 에이전트 통합이기도 합니다. 설정은 톱니바퀴 안에 있습니다.",
      configOpen: "엔진 및 에이전트 설정",
      agentLoading: "이 엔진의 AIPA 통합을 확인하는 중…",
      agentUnavailable: "이 빌드에서는 에이전트 설정을 사용할 수 없습니다.",
      agentConnected: "통합 연결됨",
      agentNotConnected: "통합 미설치",
      agentUnknown: "통합 상태 알 수 없음",
      agentCliFound: "CLI 찾음",
      agentCliMissing: "CLI 없음",
      agentHooksHealthy: "Hooks 정상",
      agentHooksAttention: "Hooks 확인 필요",
      agentHooksUnknown: "Hook 상태 보고 없음",
      agentRecheck: "다시 확인",
      agentEnable: "이 통합 사용",
      agentEnableDesc: "끄면 AIPA가 이 엔진의 세션에 반응하지 않습니다.",
      agentPermissions: "권한 요청을 AIPA 말풍선으로 표시",
      agentPermissionsDesc: "끄면 해당 엔진의 터미널에서 직접 승인합니다.",
      agentSubagentPermissions: "하위 에이전트 요청도 말풍선으로 표시",
      agentSubagentPermissionsDesc: "끄면 메인 스레드 요청만 말풍선으로 표시합니다.",
      agentHooksManaged: "hooks 자동 관리",
      agentHooksManagedDesc: "시작할 때 확인하고 다른 도구가 settings를 덮어쓰면 복원합니다. 설치된 hooks는 제거할 때까지 유지됩니다.",
      agentApprovalRouting: "Codex 승인 라우팅",
      agentApprovalRoutingDesc: "가로채기: 모든 승인을 AIPA가 먼저 처리합니다. 자동: Codex가 처리할 수 있는 것은 Codex에 맡깁니다.",
      agentRoutingAuto: "자동",
      agentRoutingIntercept: "가로채기",
      agentInstall: "통합 설치",
      agentInstallDesc: "AIPA가 관리하는 hooks 또는 플러그인을 이 엔진에 설치합니다.",
      agentUninstall: "통합 제거",
      agentUninstallDesc: "AIPA가 관리하는 hooks, 플러그인 또는 확장만 제거합니다.",
      agentUninstallConfirm: "이 AIPA 관리 통합을 제거할까요? AIPA가 관리하는 hooks, 플러그인 또는 확장만 제거됩니다.",
      agentWorking: "처리 중…",
      agentInstalled: "통합을 설치했습니다.",
      agentUninstalled: "통합을 제거했습니다.",
      agentWriteFailed: "변경 사항을 저장하지 못했습니다.",
      agentOn: "켜짐",
      agentOff: "꺼짐",
      agentMoreHint: "이 그룹들은 예전 설정 에이전트 페이지를 그대로 옮긴 것입니다. 세션 자체는 엔진의 CLI 안에 있습니다.",
      agentCopy: "복사",
      agentCopied: "복사했습니다.",
      agentGroupApprovals: "승인",
      agentGroupAlerts: "알림",
      agentGroupConnection: "연결",
      agentGroupWsl: "WSL",
      agentGroupQuota: "할당량",
      agentGroupAdvanced: "고급",
      agentGroupInfo: "정보",
      agentGroupNone: "이 엔진에 구성할 항목이 없습니다.",
      agentNativeSound: "기본 알림음",
      agentNativeSoundDesc: "Codex가 턴이 사용자를 기다릴 때 자체 소리를 냅니다. 자동 라우팅에서만 사용할 수 있습니다.",
      agentIdleAlerts: "입력 대기 시 알림",
      agentIdleAlertsDesc: "이 엔진의 턴이 사용자 응답을 기다릴 때 데스크톱 알림을 보냅니다.",
      agentStartWithClaude: "Claude와 함께 시작",
      agentStartWithClaudeDesc: "AIPA가 시작할 때 Claude 통합도 준비합니다.",
      agentStartWithClaudeDisabledDesc: "먼저 hooks 자동 관리를 켜세요. 없이는 이벤트를 받을 수 없습니다.",
      agentStartWithCodex: "Codex와 함께 시작",
      agentStartWithCodexDesc: "AIPA가 시작할 때 Codex 통합도 준비합니다.",
      agentCodexHookNotify: "Codex hooks 확인 필요 시 알림",
      agentCodexHookNotifyDesc: "공식 hook이 꺼지거나 검토가 필요하거나 비활성화되면 한 번 알립니다.",
      agentConfigDirs: "Claude 구성 폴더",
      agentConfigDirsDesc: "AIPA가 함께 지켜볼 추가 Claude 구성 폴더입니다. 기본 폴더는 항상 포함됩니다.",
      agentConfigDirsLoading: "구성 폴더를 불러오는 중…",
      agentConfigDirsEmpty: "추가 구성 폴더가 없습니다.",
      agentConfigDirAdd: "폴더 추가",
      agentConfigDirPrimary: "기본",
      agentConfigDirMissing: "폴더 없음",
      agentConfigDirLabelPlaceholder: "라벨",
      agentConfigDirLabelAria: "{dir} 라벨",
      agentConfigDirRemove: "제거",
      agentHooksOffTitle: "hooks 자동 관리를 끌까요?",
      agentHooksOffDesc: "지금 제거하지 않으면 설치된 Claude hooks는 그대로 남습니다.",
      agentHooksOffDisableOnly: "자동 관리만 끄기",
      agentHooksOffRemove: "끄고 hooks 제거",
      agentHooksRemoved: "Claude hooks를 제거했습니다.",
      agentWslTitle: "Linux용 Windows 하위 시스템",
      agentWslDesc: "배포판 안에서 이 엔진을 페어링하면 세션이 AIPA에 도착합니다.",
      agentWslScan: "WSL 검사",
      agentWslScanning: "WSL 검사 중…",
      agentWslOnlyWindows: "WSL 페어링은 Windows에서만 사용할 수 있습니다.",
      agentWslNone: "이 엔진이 설치된 배포판을 찾지 못했습니다. 다시 검사해 보세요.",
      agentWslPair: "페어링",
      agentWslUnpair: "페어링 해제",
      agentWslPaired: "WSL 인스턴스를 페어링했습니다.",
      agentWslUnpaired: "WSL 인스턴스 페어링을 해제했습니다.",
      agentWslDeployed: "Hooks 배포됨",
      agentClaudeQuota: "Claude 할당량 수집",
      agentClaudeQuotaDesc: "Claude 사용량 창을 읽어 AIPA가 할당량 링을 그릴 수 있게 합니다.",
      agentInterceptApprovals: "모든 승인 가로채기",
      agentInterceptApprovalsDesc: "모든 승인을 AIPA가 먼저 처리합니다. Codex 승인 라우팅과 같은 모드입니다.",
      agentInfoEngine: "엔진 ID",
      agentInfoId: "에이전트 ID",
      agentInfoEventSource: "이벤트 소스",
      agentInfoVersion: "버전",
      agentInfoConfigPath: "구성 경로",
      agentInfoExecutable: "실행 파일",
      agentInfoHookHealth: "Hook 상태",
      agentDiscover: "설치 / 찾기",
      agentDiscoverBack: "설정으로 돌아가기",
      agentDiscoverDesc: "AIPA가 아는 모든 코딩 에이전트 통합입니다. 여기서 설치하면 이 화면이 장착하는 모든 엔진에 엔진 카드 스위치도 나타납니다.",
      agentDiscoverTitle: "에이전트 통합",
      agentDiscoverActiveTitle: "설치됨 또는 감지됨",
      agentDiscoverMoreTitle: "기타 통합",
      agentDiscoverFilterPlaceholder: "이름 또는 ID로 필터",
      agentDiscoverFilterEmpty: "필터와 일치하는 통합이 없습니다.",
      agentDiscoverStatusOnlyHook: "상태 전용 — hook을 설치해 펫이 활동을 표시합니다.",
      agentDiscoverStatusOnlyPlugin: "상태 전용 — 플러그인을 설치해 펫이 활동을 표시합니다.",
      agentDiscoverStatusOnlyExtension: "상태 전용 — 확장을 설치해 펫이 활동을 표시합니다.",
      agentDiscoverStatusOnlyLogPoll: "상태 전용 — 로그를 읽어 펫이 활동을 표시합니다.",
      agentDiscoverApprovalsHook: "상태 및 승인 — hook을 설치해 펫이 활동과 승인 요청을 표시합니다.",
      agentDiscoverApprovalsPlugin: "상태 및 승인 — 플러그인을 설치해 펫이 활동과 승인 요청을 표시합니다.",
      agentDiscoverApprovalsExtension: "상태 및 승인 — 확장을 설치해 펫이 활동과 승인 요청을 표시합니다.",
      agentDiscoverApprovalsLogPoll: "상태 및 승인 — 로그를 읽어 펫이 활동과 승인 요청을 표시합니다.",
      agentDiscoverInstalled: "설치됨",
      agentDiscoverDetected: "로컬에서 감지됨",
      agentDiscoverNotDetected: "찾지 못함",
      agentDiscoverDetectedTitle: "감지되었지만 미설치",
      agentDiscoverDetectedDesc: "이 컴퓨터의 CLI 검사에서 찾은 통합을 설치합니다.",
      agentDiscoverInstallAll: "감지된 항목 모두 설치 ({n})",
      agentDiscoverPathsTitle: "사용자 검색 경로",
      agentDiscoverPathsDesc: "기본 검사가 모르는 폴더입니다. 여기서 인식된 도구를 에이전트로 추가할 수 있습니다.",
      agentDiscoverAddPathTitle: "폴더 추가",
      agentDiscoverAddPathDesc: "코딩 도구를 찾을 폴더를 선택하세요.",
      agentDiscoverAddPath: "폴더 추가",
      agentDiscoverRemovePath: "제거",
      agentDiscoverPathsEmpty: "사용자 검색 경로가 없습니다.",
      // 공급자 사용량(예전 설정 에이전트 페이지의 Kimi / DeepSeek 카드).
      // 이 보기를 열 때 상태를 한 번만 읽고, 나머지 네트워크 요청은 클릭으로
      // 시작합니다.
      agentUsageTitle: "공급자 사용량",
      agentUsageDesc: "선택 사항입니다. 자신의 공급자 키를 연결해 해당 계정의 사용량을 읽습니다. 키는 이 카드에만 쓰입니다.",
      agentUsageUnavailable: "이 빌드에서는 공급자 사용량 설정을 사용할 수 없습니다.",
      agentUsageLoading: "로컬 연결을 확인하는 중…",
      agentUsageError: "상태를 사용할 수 없음: {reason}",
      agentUsageFailed: "공급자 런타임에 연결하지 못했습니다.",
      agentUsageKeyRequired: "API 키를 먼저 붙여 넣으세요.",
      agentUsageConnectFailed: "이 키를 연결하지 못했습니다.",
      agentUsageLinkFailed: "브라우저에서 링크를 열지 못했습니다.",
      agentUsageAgentDisabledNote: "해당 에이전트를 먼저 켜세요. 켜기 전까지는 수집하지 않습니다.",
      agentUsageSecurity: "키는 OS 자격 증명 저장소로 암호화되며 공급자 외에는 이 컴퓨터를 떠나지 않습니다.",
      agentUsageConnect: "연결",
      agentUsageReplace: "키 교체",
      agentUsageReconnect: "다시 연결",
      agentUsageDisconnect: "연결 끊기",
      agentUsageForget: "자격 증명 삭제",
      agentUsageForgetConfirm: "로컬 암호화 사본을 삭제할까요? 공급자 쪽 키는 폐기되지 않습니다.",
      kimiUsageTitle: "Kimi 구독 할당량",
      kimiUsageDesc: "전용 Kimi Code 키로 해당 계정의 5시간 및 주간 사용량을 표시합니다.",
      kimiUsageAgent: "Kimi Code",
      kimiUsagePlaceholder: "전용 Kimi Code API 키 붙여넣기",
      kimiUsageConsole: "Kimi 콘솔 열기",
      kimiUsageUnconfigured: "연결되지 않았습니다.",
      kimiUsageConfiguredDisabled: "키는 저장됨, 할당량 연결은 꺼져 있습니다.",
      kimiUsageAgentDisabled: "키는 저장됨, 할당량 수집에는 Kimi Code 활성화가 필요합니다.",
      kimiUsageStorageUnavailable: "시스템 자격 증명 저장소를 사용할 수 없거나 키를 읽을 수 없습니다.",
      kimiUsageRefreshing: "Kimi 할당량 확인 중…",
      kimiUsageReady: "연결됨.",
      kimiUsageFresh: "할당량이 업데이트되었습니다({time}).",
      kimiUsageError: "Kimi 할당량: {reason}",
      deepseekUsageTitle: "DeepSeek 선불 잔액",
      deepseekUsageDesc: "자신의 DeepSeek 키로 해당 계정의 선불 잔액을 확인합니다.",
      deepseekUsageAgent: "DeepSeek Harness",
      deepseekUsagePlaceholder: "DeepSeek API 키 붙여넣기",
      deepseekUsageConsole: "DeepSeek API 키 열기",
      deepseekUsageUnconfigured: "연결되지 않았습니다.",
      deepseekUsageConfiguredDisabled: "연결 끊김, 키는 로컬에 보관됩니다.",
      deepseekUsageAgentDisabled: "키는 저장됨, 잔액 확인에는 DeepSeek Harness 활성화가 필요합니다.",
      deepseekUsageRejected: "키가 거부되었습니다. 키를 교체하거나 다시 연결하세요.",
      deepseekUsageStorageUnavailable: "시스템 자격 증명 저장소를 사용할 수 없거나 키를 읽을 수 없습니다.",
      deepseekUsageRefreshing: "잔액 확인 중…",
      deepseekUsageReady: "잔액을 확인할 준비가 되었습니다.",
      deepseekUsageFresh: "잔액이 업데이트되었습니다({time}). 5분마다 확인합니다.",
      deepseekUsagePaused: "절전 중에는 잔액 확인이 일시 중지됩니다.",
      deepseekUsageRateLimited: "요청이 너무 많습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsagePaymentRequired: "잔액 서비스에 결제가 필요합니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageTimeout: "잔액 확인 시간이 초과되었습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageNetworkError: "DeepSeek에 연결할 수 없습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageServerError: "DeepSeek을 일시적으로 사용할 수 없습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageMalformed: "DeepSeek이 잘못된 잔액 응답을 반환했습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageHttpError: "DeepSeek이 잔액 확인을 완료하지 못했습니다. 다음 확인 때 자동으로 재시도합니다.",
      deepseekUsageError: "잔액 확인 실패: {reason}",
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

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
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

  function normalizeWorkflowEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = typeof raw.id === "string" ? raw.id.trim().slice(0, 200) : "";
    if (!id) return null;
    var stepCount = typeof raw.stepCount === "number" && isFinite(raw.stepCount) && raw.stepCount > 0
      ? Math.floor(raw.stepCount) : 0;
    return {
      id: id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : id,
      icon: typeof raw.icon === "string" ? raw.icon.slice(0, 16) : "",
      description: typeof raw.description === "string" ? raw.description.trim().slice(0, 400) : "",
      stepCount: stepCount,
      presetKey: typeof raw.presetKey === "string" ? raw.presetKey : "",
    };
  }

  function normalizeExpertEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = typeof raw.id === "string" ? raw.id.trim().slice(0, 200) : "";
    if (!id) return null;
    return {
      id: id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : id,
      emoji: typeof raw.emoji === "string" ? raw.emoji.slice(0, 16) : "",
      description: typeof raw.description === "string" ? raw.description.trim().slice(0, 400) : "",
      presetKey: typeof raw.presetKey === "string" ? raw.presetKey : "",
    };
  }

  function emptyLoadout() {
    return {
      engine: "codex",
      model: null,
      equippedSkills: [],
      equippedWorkflows: [],
      equippedExperts: [],
      keyId: null,
      mcpServerIds: [],
    };
  }

  function idList(value) {
    var out = [];
    if (!Array.isArray(value)) return out;
    var seen = Object.create(null);
    for (var i = 0; i < value.length && out.length < MAX_EQUIPPED_ITEMS; i += 1) {
      var id = value[i];
      if (typeof id !== "string" || !id || seen[id]) continue;
      seen[id] = true;
      out.push(id);
    }
    return out;
  }

  function normalizeLoadout(raw) {
    var out = emptyLoadout();
    if (!raw || typeof raw !== "object") return out;
    if (raw.engine === null) out.engine = null;
    else if (typeof raw.engine === "string" && ENGINE_IDS.indexOf(raw.engine) !== -1) {
      out.engine = raw.engine;
    }
    if (typeof raw.model === "string" && raw.model) out.model = raw.model;
    // The load answer uses the wire names (`skills`, `workflows`, `experts`);
    // the durable v3 file uses `equipped*`. A v2 file (or an older main
    // process) sends `skills` with null holes: drop the holes and keep the
    // ids in the same equip order.
    out.equippedSkills = Array.isArray(raw.equippedSkills)
      ? idList(raw.equippedSkills)
      : idList(raw.skills);
    out.equippedWorkflows = Array.isArray(raw.equippedWorkflows)
      ? idList(raw.equippedWorkflows)
      : idList(raw.workflows);
    out.equippedExperts = Array.isArray(raw.equippedExperts)
      ? idList(raw.equippedExperts)
      : idList(raw.experts);
    if (typeof raw.keyId === "string" && raw.keyId) out.keyId = raw.keyId;
    out.mcpServerIds = idList(raw.mcpServerIds);
    return out;
  }

  function sameLoadout(a, b) {
    return a.engine === b.engine && a.model === b.model &&
      a.equippedSkills.join("\u0000") === b.equippedSkills.join("\u0000") &&
      a.equippedWorkflows.join("\u0000") === b.equippedWorkflows.join("\u0000") &&
      a.equippedExperts.join("\u0000") === b.equippedExperts.join("\u0000") &&
      a.keyId === b.keyId &&
      a.mcpServerIds.join("\u0000") === b.mcpServerIds.join("\u0000");
  }

  var KEY_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.2" cy="12" r="3.6"/><path d="M11.8 12h8.4M17.2 12v3.2M20.2 12v2.4"/></svg>';
  var MCP_MARK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.6" y="4.6" width="7" height="6.4" rx="1"/><rect x="13.4" y="4.6" width="7" height="6.4" rx="1"/><rect x="8.5" y="13.4" width="7" height="6.4" rx="1"/><path d="M7.1 11v2.4h9.8V11"/></svg>';

  function markFor(kind, id) {
    if (kind === "engine") return ENGINE_MARKS[id] || ANVIL_MARK;
    if (kind === "model") return MODEL_MARK;
    if (kind === "key") return KEY_MARK;
    if (kind === "mcp") return MCP_MARK;
    if (kind === "workflow") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="3.6" width="6" height="5" rx="1"/><rect x="14.6" y="9.5" width="6" height="5" rx="1"/><rect x="3.4" y="15.4" width="6" height="5" rx="1"/><path d="M9.4 6.1h2.6a2 2 0 0 1 2 2v3.4M9.4 17.9h2.6a2 2 0 0 0 2-2v-3.4"/></svg>';
    }
    if (kind === "expert") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="8.2" r="3.4"/><path d="M4.4 19.6a6.1 6.1 0 0 1 12.2 0"/><path d="M18.2 3.8l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
      SKILL_RUNES[hashId(id) % SKILL_RUNES.length] + "</svg>";
  }

  /** A workflow/expert emoji, when present, replaces the generic rune. */
  function markHtmlForCard(card) {
    if (card && (card.kind === "workflow" || card.kind === "expert") && card.emoji) {
      return '<span class="cell-emoji">' + escapeHtml(card.emoji) + "</span>";
    }
    return markFor(card ? card.kind : "", card ? card.id : "");
  }

  function categoryGlyph(kind) {
    if (kind === "engine") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8.6h14l-1.4 3.8h-4v2.2h3l1.2 4H6.2l1.2-4h3v-2.2h-4z"/></svg>';
    }
    if (kind === "model") {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6.6" y="6.6" width="10.8" height="10.8" rx="1"/><path d="M9.6 9.6h4.8v4.8H9.6z"/></svg>';
    }
    if (kind === "key") return KEY_MARK;
    if (kind === "mcp") return MCP_MARK;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.6l2 6.4 6.4 2-6.4 2-2 6.4-2-6.4-6.4-2 6.4-2z"/></svg>';
  }

  // Inverse of the preload skillMcpArgs comma split: an argument that would
  // otherwise be split, mis-quoted or mistaken for a JSON array is wrapped in
  // double quotes so the edit dialog round-trips args containing commas,
  // quotes, outer spaces or a leading bracket.
  function mcpArgsToInput(args) {
    var list = Array.isArray(args) ? args : [];
    var parts = [];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] !== "string") continue;
      var arg = list[i];
      if (arg.charAt(0) === "[" || /[,"'\\]/.test(arg) || arg.trim() !== arg) {
        parts.push('"' + arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"');
      } else {
        parts.push(arg);
      }
    }
    return parts.join(", ");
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
    // Only the scope filter buttons carry data-scope; the backpack tabs wear
    // the same `.seg` skin but are a separate tablist.
    var scopeButtons = Array.prototype.slice.call(sh.querySelectorAll(".seg[data-scope]"));
    var bodyEl = sh.getElementById("body");
    var dollEl = sh.getElementById("doll");
    var figureCaption = sh.getElementById("figureCaption");
    var figureTurn = sh.getElementById("figureTurn");
    var figurePortrait = sh.getElementById("figurePortrait");
    var inventoryEl = sh.getElementById("inventory");
    var invTitleEl = sh.getElementById("invTitle");
    var invCountEl = sh.getElementById("invCount");
    var invCapacityEl = sh.getElementById("invCapacity");
    var invTabsEl = sh.getElementById("invTabs");
    var invPanelEl = sh.getElementById("invPanel");
    var invTabEls = Array.prototype.slice.call(invTabsEl.querySelectorAll(".inv-tab"));
    var footNoteEl = sh.getElementById("footNote");
    var tipEl = sh.getElementById("engineTip");
    var dialogLayer = sh.getElementById("dialogLayer");
    var slotEls = [
      sh.getElementById("slotEngine"),
      sh.getElementById("slotModel"),
      sh.getElementById("slotSkill"),
      sh.getElementById("slotKey"),
      sh.getElementById("slotMcp"),
    ];

    // The empty per-engine config map, one row for every keyed engine. The
    // load answer fills it; until then `isKeyedEngine` still recognizes the
    // full keyed roster, so a slow (or failed) load does not strip the gear
    // from an engine card.
    function emptyEngineConfig() {
      var out = {};
      for (var i = 0; i < KEYED_ENGINE_IDS.length; i += 1) {
        var id = KEYED_ENGINE_IDS[i];
        out[id] = {
          keyConfigured: false,
          baseUrl: "",
          model: "",
          baseUrlSupported: BASE_URL_ENGINE_IDS[id] === true,
        };
      }
      return out;
    }

    var state = {
      rows: [],
      models: [],
      workflows: [],
      experts: [],
      keys: [],
      keyActiveId: "",
      // Per-key quota lookups, keyed by pool entry id. A record stores the
      // entry's baseUrl so an edited endpoint invalidates it, plus the last
      // sanitized answer from main. Never contains a key.
      keyQuota: Object.create(null),
      keyQuotaBusy: Object.create(null),
      keyQuotaSeq: Object.create(null),
      mcpServers: [],
      mcpEngine: "",
      mcpConfigPath: "",
      mcpFormat: "",
      engineReadsMcp: false,
      // The MCP section's page-level Reload action: busy flag plus the last
      // localized outcome note (ok / error) and an optional raw detail.
      mcpReloading: false,
      mcpReloadNote: "",
      mcpReloadNoteTone: "",
      mcpReloadNoteDetail: "",
      engines: [],
      installPackages: {},
      installs: {},
      loadout: emptyLoadout(),
      // The persisted engine preference. It is what runs a turn when the
      // engine slot is explicitly empty, so it participates in the pair checks.
      selectedEngine: "codex",
      query: "",
      scope: "all",
      // The active backpack tab. Engine is the default so the plate's primary
      // slot and the first inventory lane agree on open.
      invTab: "engine",
      // The figure mirrors the active pet theme's standing image. The name is
      // what the caption prints; `stage` tracks which URL the <img> is on so a
      // failed load falls back once and then to the 2D sprite.
      figureName: "CLAWD",
      figureStage: "default",
      figureFallbackSrc: "",
      // The engine card the last pointer click selected. Hover never sets it;
      // a click selects (and explains) a card, and only a click on the already
      // selected engine card equips it.
      selectedEngineCard: "",
            // Per-engine credentials and endpoint (presence only for the key). These
      // are the fields the Settings engine section used to own; the engine
      // card's "Configure" action edits them here.
      engineConfig: emptyEngineConfig(),
      // The card or slot whose tooltip is open (hover or focus) and the timer
      // that closes it after the pointer leaves. One tooltip at a time.
      tip: null,
      tipTimer: null,
      // Focusing a card scrolls it into view, and that scroll fires on `.body`.
      // A scroll this soon after a focus-open is the browser's, not the user's,
      // so the tooltip re-anchors instead of closing under the keyboard user.
      tipKeepOnScrollUntil: 0,
      clickEquip: null,
      drag: null,
      seal: null,
      pendingFocus: "",
      saveSeq: 0,
      saveChain: Promise.resolve(),
      dialog: null,
      dialogTimer: null,
      // The close handler of the open form dialog (engine config / key / MCP),
      // so the shared Escape layers can close it and restore focus.
      formDialogClose: null,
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

    // Whether the engine that will run the next turn reads MCP configuration.
    // Main answers this for the persisted pref; the panel also follows the
    // equipped slot when it differs (the engine card can be equipped before
    // any save lands).
    function engineReadsSelectedMcp() {
      var id = effectiveEngineId();
      if (MCP_ENGINES[id]) return true;
      // The fallback engineReadsMcp field describes the persisted pref only;
      // for a known id the table above is the truth.
      if (ENGINE_IDS.indexOf(id) !== -1) return false;
      return state.engineReadsMcp === true;
    }

    function mcpEngineLabel() {
      if (state.mcpEngine === "claude") return t().mcpEngineClaude;
      if (state.mcpEngine === "codex") return t().mcpEngineCodex;
      return t().mcpEngineGeneric;
    }

    function mcpEngineNote() {
      return engineReadsSelectedMcp()
        ? fmt(t().mcpEngineNote, { engine: familyLabel(effectiveEngineId()) })
        : fmt(t().mcpIgnoreHint, { engine: familyLabel(effectiveEngineId()) });
    }

    function mcpRuntimeLabel(card) {
      if (!card || !card.runtime) return t().mcpRuntimeIdle;
      if (card.runtime === "starting") return t().mcpRuntimeStarting;
      if (card.runtime === "ready") return t().mcpRuntimeReady;
      if (card.runtime === "failed") return t().mcpRuntimeFailed;
      if (card.runtime === "cancelled") return t().mcpRuntimeCancelled;
      return t().mcpRuntimeIdle;
    }

    // The Skills panel's copy of the Settings bridge's reload capability: the
    // preload method exists on current builds, so an older bridge disables
    // the button instead of invoking a missing channel.
    function canMcpReload() {
      return !!(api && typeof api.reloadMcpServers === "function");
    }

    function keyStateLine(card) {
      if (!card) return "";
      if (!card.enabled) return t().keyDisabled;
      if (card.exhausted) return t().keyExhausted;
      return t().keyEnabled;
    }

    // ── Per-key quota (DeepSeek balance / Kimi usage) ─────────────────────
    // The answer from `skills:keyQuota` is sanitized before it is painted, so
    // an older or malformed bridge cannot render junk. Only an amount, two
    // buckets and a reason code ever travel back; no key material is present.
    function normalizeKeyQuotaBucket(raw) {
      if (!raw || typeof raw !== "object") return null;
      var used = Number(raw.usedPercent);
      if (!isFinite(used)) return null;
      var resetAt = Number(raw.resetAt);
      var windowMinutes = Number(raw.windowMinutes);
      return {
        usedPercent: Math.max(0, Math.min(100, Math.round(used))),
        resetAt: isFinite(resetAt) && resetAt > 0 ? Math.round(resetAt) : null,
        windowMinutes: isFinite(windowMinutes) && windowMinutes > 0 ? Math.round(windowMinutes) : null,
      };
    }

    function normalizeKeyQuotaResult(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, code: "provider_error", reason: "unknown-error" };
      }
      if (raw.ok === true) {
        if (raw.supported !== true) return { ok: true, supported: false, provider: "unknown" };
        if (raw.provider === "deepseek") {
          var balance = raw.balance && typeof raw.balance === "object" ? raw.balance : {};
          var amount = Number(balance.amount);
          if (!isFinite(amount)) return { ok: false, code: "provider_error", reason: "malformed-response" };
          return {
            ok: true,
            supported: true,
            provider: "deepseek",
            capturedAt: Number(raw.capturedAt) || 0,
            balance: { amount: amount, currency: balance.currency === "USD" ? "USD" : "CNY" },
          };
        }
        if (raw.provider === "kimi") {
          var source = raw.buckets && typeof raw.buckets === "object" ? raw.buckets : {};
          var buckets = {
            fiveHour: normalizeKeyQuotaBucket(source.fiveHour),
            weekly: normalizeKeyQuotaBucket(source.weekly),
          };
          if (!buckets.fiveHour && !buckets.weekly) {
            return { ok: false, code: "provider_error", reason: "malformed-response" };
          }
          return {
            ok: true,
            supported: true,
            provider: "kimi",
            capturedAt: Number(raw.capturedAt) || 0,
            buckets: buckets,
          };
        }
        return { ok: true, supported: false, provider: "unknown" };
      }
      var code = raw.code === "invalid_key" || raw.code === "unknown_key" || raw.code === "no_key"
        ? raw.code
        : "provider_error";
      return {
        ok: false,
        code: code,
        reason: typeof raw.reason === "string" ? raw.reason.slice(0, 40) : "unknown-error",
      };
    }

    function keyQuotaEntry(id) {
      if (!id) return null;
      return Object.prototype.hasOwnProperty.call(state.keyQuota, id) ? state.keyQuota[id] : null;
    }

    function keyQuotaResult(id) {
      var entry = keyQuotaEntry(id);
      return entry ? entry.result : null;
    }

    function clearKeyQuota(id) {
      if (id) {
        if (Object.prototype.hasOwnProperty.call(state.keyQuota, id)) delete state.keyQuota[id];
        if (Object.prototype.hasOwnProperty.call(state.keyQuotaBusy, id)) delete state.keyQuotaBusy[id];
        state.keyQuotaSeq[id] = (state.keyQuotaSeq[id] || 0) + 1;
        return;
      }
      state.keyQuota = Object.create(null);
      state.keyQuotaBusy = Object.create(null);
      state.keyQuotaSeq = Object.create(null);
    }

    /** Drop quota records whose key is gone or whose endpoint changed. */
    function pruneKeyQuota(keys) {
      var live = Object.create(null);
      for (var i = 0; i < keys.length; i += 1) live[keys[i].id] = keys[i].baseUrl || "";
      var ids = Object.keys(state.keyQuota);
      for (var j = 0; j < ids.length; j += 1) {
        var id = ids[j];
        var entry = state.keyQuota[id];
        if (!Object.prototype.hasOwnProperty.call(live, id) || live[id] !== entry.baseUrl) {
          clearKeyQuota(id);
        }
      }
      var busyIds = Object.keys(state.keyQuotaBusy);
      for (var k = 0; k < busyIds.length; k += 1) {
        if (!Object.prototype.hasOwnProperty.call(live, busyIds[k])) clearKeyQuota(busyIds[k]);
      }
    }

    function keyQuotaMoney(balance) {
      if (!balance) return "";
      var amount = Number(balance.amount);
      if (!isFinite(amount)) return "";
      var symbol = balance.currency === "USD" ? "$" : "¥";
      return symbol + amount.toFixed(2);
    }

    function keyQuotaResetLabel(resetAt) {
      var ms = Number(resetAt);
      if (!isFinite(ms) || ms <= 0) return "";
      var date = new Date(ms);
      if (isNaN(date.getTime())) return "";
      function pad(n) { return (n < 10 ? "0" : "") + n; }
      var clock = pad(date.getHours()) + ":" + pad(date.getMinutes());
      var nowDate = new Date();
      var sameDay = date.getFullYear() === nowDate.getFullYear() &&
        date.getMonth() === nowDate.getMonth() &&
        date.getDate() === nowDate.getDate();
      return sameDay ? clock : pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + clock;
    }

    /**
     * One answer as display lines. `error` drives the red state; `supported`
     * is false for a relay/unknown provider (an honest neutral state, not an
     * error) and for a malformed supported answer.
     */
    function keyQuotaView(result) {
      var copy = t();
      if (!result) return { lines: [], error: false, supported: false };
      if (result.ok === true) {
        if (result.supported !== true) {
          return { lines: [copy.keyQuotaUnsupported], error: false, supported: false };
        }
        if (result.provider === "deepseek") {
          return {
            lines: [fmt(copy.keyQuotaBalanceLine, { amount: keyQuotaMoney(result.balance) })],
            error: false,
            supported: true,
          };
        }
        if (result.provider === "kimi") {
          var lines = [];
          var buckets = result.buckets || {};
          if (buckets.fiveHour) {
            var reset = keyQuotaResetLabel(buckets.fiveHour.resetAt);
            lines.push(reset
              ? fmt(copy.keyQuotaFiveHourReset, { percent: buckets.fiveHour.usedPercent, time: reset })
              : fmt(copy.keyQuotaFiveHour, { percent: buckets.fiveHour.usedPercent }));
          }
          if (buckets.weekly) {
            lines.push(fmt(copy.keyQuotaWeekly, { percent: buckets.weekly.usedPercent }));
          }
          if (!lines.length) return { lines: [copy.keyQuotaErrMalformed], error: true, supported: false };
          return { lines: lines, error: false, supported: true };
        }
        return { lines: [copy.keyQuotaUnsupported], error: false, supported: false };
      }
      return { lines: [keyQuotaErrorText(result)], error: true, supported: false };
    }

    function keyQuotaErrorText(result) {
      var copy = t();
      if (!result) return copy.keyQuotaErrHttp;
      if (result.code === "invalid_key") return copy.keyQuotaErrInvalidKey;
      if (result.code === "no_key") return copy.keyQuotaNoKey;
      if (result.code === "unknown_key") return copy.keyQuotaMissing;
      var reason = result.reason || "";
      if (reason === "credential-rejected") return copy.keyQuotaErrRejected;
      if (reason === "invalid-key") return copy.keyQuotaErrInvalidKey;
      if (reason === "payment-required") return copy.keyQuotaErrPayment;
      if (reason === "rate-limited") return copy.keyQuotaErrRate;
      if (reason === "forbidden") return copy.keyQuotaErrForbidden;
      if (reason === "timeout") return copy.keyQuotaErrTimeout;
      if (reason === "network-error") return copy.keyQuotaErrNetwork;
      if (reason === "malformed-response" || reason === "response-too-large") {
        return copy.keyQuotaErrMalformed;
      }
      return copy.keyQuotaErrHttp;
    }

    /** Compact badge for the square key card; '' when there is nothing honest to show. */
    function keyQuotaBadge(result) {
      if (!result || result.ok !== true || result.supported !== true) return "";
      if (result.provider === "deepseek") return keyQuotaMoney(result.balance);
      if (result.provider === "kimi" && result.buckets) {
        var parts = [];
        if (result.buckets.fiveHour) parts.push("5h " + result.buckets.fiveHour.usedPercent + "%");
        if (result.buckets.weekly) parts.push("7d " + result.buckets.weekly.usedPercent + "%");
        return parts.join(" · ");
      }
      return "";
    }

    // A key/MCP card's status line: the equipped flag plus its own state, so
    // one small row says whether the slot holds it and whether it can run.
    function cardMetaLine(card) {
      if (!card) return "";
      if (card.kind === "key") {
        var bits = [];
        if (isEquipped(card)) bits.push(t().equipped);
        bits.push(keyStateLine(card));
        return bits.join(" · ");
      }
      if (card.kind === "mcp") {
        var mbits = [];
        if (isEquipped(card)) mbits.push(t().equipped);
        mbits.push(card.disabled ? t().mcpDisabled : t().mcpEnabled);
        if (card.type) mbits.push(card.type);
        return mbits.join(" · ");
      }
      return "";
    }

    // Model cards are never locked now (a model is independent of the engine), so
// only skills carry a real lock reason. Kept for the skill slot/card paths.
    function cardLockText(card) {
      if (!card) return "";
      if (card.kind === "model" || card.kind === "key") return card.lockText || "";
      return unavailableText(card);
    }

    function engineReasonText(status) {
      var reason = status && status.reason;
      if (reason === "not_installed") return t().engineNotInstalled;
      if (reason === "key_missing" || reason === "not_authenticated") return t().engineKeyMissing;
      if (reason === "unsupported") return t().engineUnsupported;
      return t().engineAvailable;
    }

    // An engine's availability in plain terms, so the copy and the registry
    // can never drift apart: installed, needs install, needs key, unsupported.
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
      var keyed = isKeyedEngine(id);
      var config = keyed ? engineConfigFor(id) : null;
      // A keyed engine (DeepSeek / Gemini / Qwen) is configured here, beside
      // the card: its key, base URL and default model. The four coding-agent
      // engines (Codex / Claude / Gemini / Qwen) also carry their AIPA agent
      // integration here, so they get the same Configure action even when they
      // have no key of their own. `hasKey` is the registry's presence boolean;
      // the config view is the same truth and is available before the registry
      // probe finishes.
      var configurable = keyed || !!agentIntegrationId(id);
      var configured = keyed ? config.keyConfigured : status.hasKey === true;
      var available = status.available === true;
      var pkg = state.installPackages[id] || "";
      var action = "";
      if (!available) {
        // A missing CLI is installed first: the consent dialog is the only
        // path that runs `engine:install`. Gemini and Qwen are also keyed
        // engines with a Configure gear, so an unavailable one must not be
        // labelled "key missing" while its CLI is what is actually absent.
        // A keyed engine with no CLI to install (DeepSeek) goes straight to
        // the configure path.
        if (status.reason === "not_installed" && pkg) action = "install";
        else if (status.reason === "unsupported") action = "hint";
        else if (configurable) action = "add-key";
        else if (status.reason === "key_missing" || status.reason === "not_authenticated") action = "add-key";
        else action = "hint";
      }
      return {
        kind: "engine",
        id: id,
        name: copy[ENGINE_NAME_KEY[id]] || status.label || id,
        description: copy[ENGINE_DESC_KEY[id]] || status.degradedNotice || t().noDescription,
        // The tooltip's strengths/lacks copy is per fixed engine id, not a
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
        hasKey: configured,
        configurable: configurable,
        engineConfig: config,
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

    function stepsText(count) {
      var n = typeof count === "number" && isFinite(count) && count > 0 ? Math.floor(count) : 0;
      return fmt(n === 1 ? t().stepsOne : t().stepsMany, { n: n });
    }

    function presetSourceText(card) {
      return card && card.presetKey ? t().presetSource : t().customSource;
    }

    /** One source line for a list row: where the equipped item came from. */
    function sourceOfCard(card) {
      if (!card) return "";
      if (card.kind === "skill") {
        return card.row && card.row.source === "project" ? t().project : t().personal;
      }
      if (card.kind === "workflow") return presetSourceText(card) + " · " + stepsText(card.stepCount);
      if (card.kind === "expert") return presetSourceText(card);
      if (card.kind === "mcp") return card.type || t().mcp;
      return "";
    }

    function workflowCards() {
      return state.workflows.map(function (workflow) {
        return {
          kind: "workflow",
          id: workflow.id,
          name: workflow.name,
          emoji: workflow.icon || "▤",
          description: workflow.description || stepsText(workflow.stepCount),
          stepCount: workflow.stepCount,
          presetKey: workflow.presetKey,
          selectable: true,
          locked: false,
          rarity: rarityOf("workflow:" + workflow.id),
        };
      });
    }

    function expertCards() {
      return state.experts.map(function (expert) {
        return {
          kind: "expert",
          id: expert.id,
          name: expert.name,
          emoji: expert.emoji || "✦",
          description: expert.description || t().noDescription,
          presetKey: expert.presetKey,
          selectable: true,
          locked: false,
          rarity: rarityOf("expert:" + expert.id),
        };
      });
    }

    // The equipped model's family, when it differs from the engine that will
    // run it. Drives the one-line, non-blocking hint in the engine and model
    // tooltips; it never blocks a turn.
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
      return engineCards().concat(
        modelCards(), skillCards(), workflowCards(), expertCards(), keyCards(), mcpCards(),
      );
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
      if (kind === "key") return state.loadout.keyId === id ? "key" : "";
      if (kind === "mcp") {
        return state.loadout.mcpServerIds.indexOf(id) >= 0 ? "mcp" : "";
      }
      if (kind === "workflow") {
        return state.loadout.equippedWorkflows.indexOf(id) >= 0 ? "skill" : "";
      }
      if (kind === "expert") {
        return state.loadout.equippedExperts.indexOf(id) >= 0 ? "skill" : "";
      }
      return state.loadout.equippedSkills.indexOf(id) >= 0 ? "skill" : "";
    }

    function isEquipped(card) {
      return equippedSlotFor(card.kind, card.id) !== "";
    }

    /** Occupied plate slots, not equipped items: the header stays "n/5". */
    function equippedCount() {
      var count = state.loadout.engine ? 1 : 0;
      if (state.loadout.model) count += 1;
      if (skillSlotEntries().length) count += 1;
      if (state.loadout.keyId) count += 1;
      if (state.loadout.mcpServerIds.length) count += 1;
      return count;
    }

    /**
     * The equipped skill-list rows, in equip order: skills first, then
     * workflows, then experts. A stale id still paints a row so the user can
     * remove it, even when the catalogue no longer has a card for it.
     */
    function skillSlotEntries() {
      var out = [];
      var groups = [
        ["skill", state.loadout.equippedSkills],
        ["workflow", state.loadout.equippedWorkflows],
        ["expert", state.loadout.equippedExperts],
      ];
      for (var g = 0; g < groups.length; g += 1) {
        var kind = groups[g][0];
        var ids = groups[g][1];
        for (var i = 0; i < ids.length; i += 1) {
          var card = cardByKey(kind, ids[i]);
          out.push(card || { kind: kind, id: ids[i], name: ids[i], stale: true });
        }
      }
      return out;
    }

    /** The index of a card in its equipped list, or -1. */
    function equippedIndex(kind, id) {
      if (kind === "skill") return state.loadout.equippedSkills.indexOf(id);
      if (kind === "workflow") return state.loadout.equippedWorkflows.indexOf(id);
      if (kind === "expert") return state.loadout.equippedExperts.indexOf(id);
      if (kind === "mcp") return state.loadout.mcpServerIds.indexOf(id);
      return -1;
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

    function matchedWorkflows() {
      var query = fold(state.query);
      if (!query) return workflowCards();
      return workflowCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.description).indexOf(query) !== -1 ||
          fold(card.id).indexOf(query) !== -1;
      });
    }

    function matchedExperts() {
      var query = fold(state.query);
      if (!query) return expertCards();
      return expertCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.description).indexOf(query) !== -1 ||
          fold(card.id).indexOf(query) !== -1;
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

    /**
     * Key cards from the load answer. A pool entry is a real card; the ones a
     * turn cannot use (disabled, exhausted, or stored with no value) are
     * `locked` with the reason, so a drag/Enter is refused rather than
     * flipping `activeApiKeyId` to a credential the next turn will not use.
     * The card carries the masked preview and host only — never a key.
     */
    function keyCards() {
      return state.keys.map(function (key) {
        var lockText = "";
        if (!key.enabled) lockText = t().keyLockedDisabled;
        else if (key.exhausted) lockText = t().keyLockedExhausted;
        else if (!key.hasKey) lockText = t().keyLockedNoKey;
        var quota = keyQuotaResult(key.id);
        var quotaView = quota ? keyQuotaView(quota) : null;
        return {
          kind: "key",
          id: key.id,
          name: key.label,
          description: key.description || t().keyDesc,
          masked: key.masked,
          host: key.host || t().keyOfficial,
          baseUrl: key.baseUrl,
          enabled: key.enabled,
          exhausted: key.exhausted,
          hasKey: key.hasKey,
          usable: key.usable,
          selectable: true,
          locked: !!lockText,
          lockText: lockText,
          rarity: rarityOf("key:" + key.id),
          quota: quota,
          quotaView: quotaView,
          quotaBadge: keyQuotaBadge(quota),
          quotaBusy: state.keyQuotaBusy[key.id] === true,
        };
      });
    }

    /** MCP cards from the load answer. Equipping one enables it for the engine. */
    function mcpCards() {
      return state.mcpServers.map(function (server) {
        return {
          kind: "mcp",
          id: server.name,
          name: server.name,
          description: t().mcpDesc,
          type: server.type,
          endpoint: server.endpoint,
          command: typeof server.command === "string" ? server.command : "",
          args: Array.isArray(server.args) ? server.args.slice(0, 32) : [],
          url: typeof server.url === "string" ? server.url : "",
          disabled: server.disabled,
          envKeys: server.envKeys,
          headerKeys: server.headerKeys,
          runtime: server.runtime,
          failureReason: server.failureReason,
          selectable: true,
          locked: false,
          rarity: rarityOf("mcp:" + server.name),
        };
      });
    }

    function matchedKeys() {
      var query = fold(state.query);
      if (!query) return keyCards();
      return keyCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.id).indexOf(query) !== -1 ||
          fold(card.host).indexOf(query) !== -1;
      });
    }

    function matchedMcp() {
      var query = fold(state.query);
      if (!query) return mcpCards();
      return mcpCards().filter(function (card) {
        return fold(card.name).indexOf(query) !== -1 ||
          fold(card.endpoint).indexOf(query) !== -1 ||
          fold(card.type).indexOf(query) !== -1;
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
      countEl.textContent = String(equippedCount()) + "/" + TOTAL_SLOTS;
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
      invTabsEl.setAttribute("aria-label", copy.inventory);
      figureCaption.textContent = state.figureName || "CLAWD";
      if (figureTurn) figureTurn.title = copy.figureHint;
      paintFoot();
    }

    // ── Figure: active pet theme ───────────────────────────────────────────
    // The portrait mirrors the active theme's standing image (states.idle[0]
    // via the theme list) instead of a fixed 2D sprite. Framing comes from the
    // theme's own layout geometry; when anything is missing or fails to load,
    // the panel stays on the 2D Clawd fallback.
    var DEFAULT_FIGURE_SRC = "../assets/svg/clawd-idle-follow.svg";
    var FIGURE_TARGET_CONTENT_PX = 104;

    function resetFigure() {
      state.figureName = "CLAWD";
      state.figureStage = "default";
      state.figureFallbackSrc = "";
      if (figureCaption) figureCaption.textContent = state.figureName;
      if (!figurePortrait) return;
      figurePortrait.classList.remove("is-theme-figure");
      figurePortrait.style.removeProperty("--figure-width");
      figurePortrait.style.removeProperty("--figure-offset-x");
      figurePortrait.style.removeProperty("--figure-offset-y");
      if (figurePortrait.getAttribute("src") !== DEFAULT_FIGURE_SRC) {
        figurePortrait.src = DEFAULT_FIGURE_SRC;
      }
    }

    function applyPetFigure(fig) {
      if (!fig || typeof fig !== "object" || !figurePortrait) return;
      var src = typeof fig.src === "string" ? fig.src : "";
      if (!src) return;
      var fallback = typeof fig.fallbackSrc === "string" ? fig.fallbackSrc : "";
      var name = typeof fig.name === "string" ? fig.name.trim() : "";
      state.figureName = name || "CLAWD";
      state.figureFallbackSrc = fallback && fallback !== src ? fallback : "";
      state.figureStage = "primary";
      if (figureCaption) figureCaption.textContent = state.figureName;
      var ratio = Number(fig.contentRatio);
      var width = Number.isFinite(ratio) && ratio > 0
        ? Math.max(96, Math.min(320, FIGURE_TARGET_CONTENT_PX / ratio))
        : 0;
      if (width) figurePortrait.style.setProperty("--figure-width", width.toFixed(1) + "px");
      else figurePortrait.style.removeProperty("--figure-width");
      var offset = fig.contentOffsetPct;
      if (offset && Number.isFinite(offset.x) && Number.isFinite(offset.y)) {
        figurePortrait.style.setProperty("--figure-offset-x", offset.x.toFixed(2) + "%");
        figurePortrait.style.setProperty("--figure-offset-y", offset.y.toFixed(2) + "%");
      } else {
        figurePortrait.style.removeProperty("--figure-offset-x");
        figurePortrait.style.removeProperty("--figure-offset-y");
      }
      figurePortrait.classList.add("is-theme-figure");
      figurePortrait.src = src;
    }

    function loadPetFigure() {
      if (!api || typeof api.getPetFigure !== "function") return;
      var pending;
      try { pending = api.getPetFigure(); } catch (err) { return; }
      Promise.resolve(pending).then(function (fig) {
        if (state.closing) return;
        if (fig) applyPetFigure(fig);
      }).catch(function () { /* keep the 2D fallback */ });
    }

    if (figurePortrait) {
      figurePortrait.addEventListener("error", function () {
        if (state.figureStage === "primary" && state.figureFallbackSrc) {
          state.figureStage = "fallback";
          figurePortrait.src = state.figureFallbackSrc;
          return;
        }
        if (state.figureStage === "default") return;
        resetFigure();
      });
      figurePortrait.addEventListener("dragstart", function (event) { event.preventDefault(); });
    }

    // ── Figure rotation ────────────────────────────────────────────────────
    // Long-press arms rotation; dragging left/right then turns the standing
    // figure around its vertical axis with CSS 3D. A click, a short move or a
    // vertical scroll never arms it, and releasing eases back to the front.
    var FIGURE_HOLD_MS = 240;
    var FIGURE_SLOP_PX = 6;
    var FIGURE_DEG_PER_PX = 0.8;
    var figureDrag = {
      pointerId: null,
      timer: null,
      startX: 0,
      startY: 0,
      lastX: 0,
      angle: 0,
      active: false,
    };

    function clearFigureHold() {
      if (figureDrag.timer) {
        clearTimeout(figureDrag.timer);
        figureDrag.timer = null;
      }
    }

    function setFigureAngle(deg) {
      if (!figureTurn) return;
      figureTurn.style.setProperty("--figure-angle", deg.toFixed(2) + "deg");
    }

    function armFigureRotation() {
      figureDrag.timer = null;
      if (figureDrag.pointerId === null || !figureTurn) return;
      figureDrag.active = true;
      figureTurn.classList.add("is-rotating");
    }

    function releaseFigureRotation(pointerId) {
      clearFigureHold();
      if (figureDrag.pointerId === null) return;
      if (pointerId !== undefined && pointerId !== figureDrag.pointerId) return;
      var pid = figureDrag.pointerId;
      var wasActive = figureDrag.active;
      figureDrag.pointerId = null;
      figureDrag.active = false;
      figureDrag.angle = 0;
      if (figureTurn && figureTurn.hasPointerCapture && figureTurn.hasPointerCapture(pid)) {
        try { figureTurn.releasePointerCapture(pid); } catch (err) { /* already released */ }
      }
      if (figureTurn && wasActive) {
        figureTurn.classList.remove("is-rotating");
        // Flush the restored transition before snapping so the return animates.
        var turnWidth = figureTurn.offsetWidth;
        if (turnWidth >= 0) setFigureAngle(0);
      }
    }

    if (figureTurn) {
      figureTurn.addEventListener("pointerdown", function (event) {
        if (figureDrag.pointerId !== null) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if (event.isPrimary === false) return;
        figureDrag.pointerId = event.pointerId;
        figureDrag.startX = event.clientX;
        figureDrag.startY = event.clientY;
        figureDrag.lastX = event.clientX;
        figureDrag.angle = 0;
        figureDrag.active = false;
        setFigureAngle(0);
        try { figureTurn.setPointerCapture(event.pointerId); } catch (err) { /* synthetic pointer */ }
        clearFigureHold();
        figureDrag.timer = setTimeout(armFigureRotation, FIGURE_HOLD_MS);
      });
      figureTurn.addEventListener("pointermove", function (event) {
        if (figureDrag.pointerId !== event.pointerId) return;
        if (!figureDrag.active) {
          var movedX = event.clientX - figureDrag.startX;
          var movedY = event.clientY - figureDrag.startY;
          if (Math.abs(movedX) > FIGURE_SLOP_PX || Math.abs(movedY) > FIGURE_SLOP_PX) {
            releaseFigureRotation(event.pointerId);
            return;
          }
          figureDrag.lastX = event.clientX;
          return;
        }
        var dx = event.clientX - figureDrag.lastX;
        figureDrag.lastX = event.clientX;
        figureDrag.angle += dx * FIGURE_DEG_PER_PX;
        setFigureAngle(figureDrag.angle);
        if (event.cancelable) event.preventDefault();
      });
      figureTurn.addEventListener("pointerup", function (event) {
        releaseFigureRotation(event.pointerId);
      });
      figureTurn.addEventListener("pointercancel", function (event) {
        releaseFigureRotation(event.pointerId);
      });
      figureTurn.addEventListener("lostpointercapture", function (event) {
        if (figureDrag.pointerId === event.pointerId) releaseFigureRotation(event.pointerId);
      });
      figureTurn.addEventListener("dragstart", function (event) { event.preventDefault(); });
      figureTurn.addEventListener("selectstart", function (event) { event.preventDefault(); });
    }

    // ── Doll and slots ────────────────────────────────────────────────────
    function slotKind(el) {
      var kind = el.dataset.slot;
      if (kind === "engine" || kind === "model" || kind === "key" || kind === "mcp") return kind;
      return "skill";
    }

    function slotId(el) {
      var kind = slotKind(el);
      // The skill and MCP slots hold a list, not one id.
      if (kind === "skill" || kind === "mcp") return null;
      if (kind === "engine") return state.loadout.engine;
      if (kind === "model") return state.loadout.model;
      return state.loadout.keyId;
    }

    function slotLabel(el) {
      var kind = slotKind(el);
      if (kind === "skill") return t().skill;
      if (kind === "key") return t().key;
      if (kind === "mcp") return t().mcp;
      return kind === "engine" ? t().engine : t().model;
    }

    /** One equipped row: type badge, name, source, and a × to remove it. */
    function makeEquippedRow(kind, card) {
      var row = document.createElement("button");
      row.type = "button";
      row.className = "slot-row";
      row.dataset.kind = kind;
      row.dataset.id = card.id;
      row.dataset.focusKey = "row:" + kind + ":" + card.id;
      if (card.rarity) row.dataset.rarity = card.rarity;
      row.setAttribute("aria-label",
        card.name + ". " + (t()[kind] || kind) + ". " + t().unequipHint);

      var badge = document.createElement("span");
      badge.className = "slot-row-badge";
      badge.dataset.kind = kind;
      badge.textContent = t()[kind] || kind;
      var body = document.createElement("span");
      body.className = "slot-row-body";
      var name = document.createElement("span");
      name.className = "slot-row-name";
      name.textContent = card.name;
      var source = document.createElement("span");
      source.className = "slot-row-source";
      source.textContent = sourceOfCard(card);
      body.appendChild(name);
      body.appendChild(source);

      var remove = document.createElement("span");
      remove.className = "slot-row-remove";
      remove.setAttribute("aria-hidden", "true");
      remove.title = t().unequipHint;
      remove.textContent = "×";
      remove.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        var index = equippedIndex(kind, card.id);
        if (index >= 0) unequip(kind, index);
      });

      row.appendChild(badge);
      row.appendChild(body);
      row.appendChild(remove);

      row.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (card.stale) return;
        showCardTooltip(card, row);
      });
      row.addEventListener("focus", function () {
        if (!card.stale) showCardTooltip(card, row);
        focusOpenedTooltip();
      });
      row.addEventListener("blur", function () { scheduleHideTooltip(); });
      row.addEventListener("mouseenter", function () {
        if (!card.stale) showCardTooltip(card, row);
      });
      row.addEventListener("mouseleave", function () { scheduleHideTooltip(); });
      return row;
    }

    function paintListSlot(el, kind) {
      var entries = kind === "skill"
        ? skillSlotEntries()
        : state.loadout.mcpServerIds.map(function (id) {
          return cardByKey("mcp", id) || { kind: "mcp", id: id, name: id, stale: true };
        });
      var label = slotLabel(el);
      el.textContent = "";
      el.classList.remove("is-sealing", "is-drop-ok", "is-drop-bad", "is-locked");
      el.dataset.occupied = entries.length ? "true" : "false";
      el.dataset.locked = "false";
      delete el.dataset.rarity;
      el.setAttribute("aria-label", entries.length
        ? label + ": " + entries.length + " · " + t().unequipHint
        // An empty list still names itself: "SKILL · EMPTY".
        : label + " · " + t().slotEmpty);

      var head = document.createElement("div");
      head.className = "slot-list-head";
      var title = document.createElement("span");
      title.className = "slot-list-title";
      title.textContent = label;
      var count = document.createElement("span");
      count.className = "slot-list-count";
      count.textContent = String(entries.length);
      head.appendChild(title);
      head.appendChild(count);
      el.appendChild(head);

      if (!entries.length) {
        var empty = document.createElement("div");
        empty.className = "slot-list-empty";
        var glyph = document.createElement("span");
        glyph.className = "slot-empty-glyph";
        glyph.innerHTML = categoryGlyph(kind);
        var hint = document.createElement("span");
        hint.className = "slot-list-hint";
        hint.textContent = kind === "skill" ? t().skillSlotHint : t().mcpSlotHint;
        empty.appendChild(glyph);
        empty.appendChild(hint);
        el.appendChild(empty);
      } else {
        var rows = document.createElement("div");
        rows.className = "slot-list-rows";
        for (var i = 0; i < entries.length; i += 1) {
          rows.appendChild(makeEquippedRow(entries[i].kind || kind, entries[i]));
        }
        el.appendChild(rows);
      }

      if (state.seal && state.seal.kind === kind) el.classList.add("is-sealing");
    }

    function paintSlots() {
      for (var i = 0; i < slotEls.length; i += 1) {
        var el = slotEls[i];
        var kind = slotKind(el);
        if (kind === "skill" || kind === "mcp") {
          paintListSlot(el, kind);
          continue;
        }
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
          // An empty slot still names itself: "ENGINE · EMPTY", never "EMPTY".
          : label + " · " + t().slotEmpty);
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
          if (card.kind === "key") meta.textContent = card.masked || t().keyEnabled;
          else {
            meta.textContent = card.locked
              ? fmt(t().requires, { missing: missingText(card) })
              : card.ghost
                ? engineReasonText(card)
                : rarityText(card.rarity);
          }
          body.appendChild(name);
          body.appendChild(meta);
          el.appendChild(mark);
          el.appendChild(body);
          if (state.seal && state.seal.kind === kind) el.classList.add("is-sealing");
        } else {
          el.dataset.occupied = "false";
          el.dataset.locked = "false";
          delete el.dataset.rarity;
          var glyph = document.createElement("span");
          glyph.className = "slot-empty-glyph";
          glyph.innerHTML = categoryGlyph(kind);
          var emptyLabel = document.createElement("span");
          emptyLabel.className = "slot-empty-label";
          // Every empty slot shows its own name; the glyph carries the kind.
          emptyLabel.textContent = label;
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

    // The engine card the user last clicked wears a quiet marker, so the card
    // it describes stays legibly paired with its tooltip.
    function markSelectedEngine() {
      var cards = sh.querySelectorAll(".card[data-kind='engine']");
      for (var i = 0; i < cards.length; i += 1) {
        var on = cards[i].dataset.id === state.selectedEngineCard;
        cards[i].dataset.selected = on ? "true" : "false";
        cards[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    }

    // ── Item tooltip ───────────────────────────────────────────────────────
    // One floating tooltip explains everything the plate can hold: an engine,
    // model, skill, key or MCP card, and every slot around the doll. It is
    // absolutely positioned in the panel (never in the body scroll flow), so it
    // cannot push layout or overlap the doll plate. It is clamped inside the
    // 550px plate and flips above/beside the anchor when there is no room
    // below. Hover and keyboard focus open the same tooltip; mouseleave, blur,
    // scroll, resize and Escape close it, with a 90ms grace after the pointer
    // leaves so a short gap between card and tooltip does not flicker.
    function clearTipTimer() {
      if (state.tipTimer) {
        clearTimeout(state.tipTimer);
        state.tipTimer = null;
      }
    }

    function hideTooltip() {
      clearTipTimer();
      state.tip = null;
      if (!tipEl) return;
      tipEl.hidden = true;
      tipEl.textContent = "";
      delete tipEl.dataset.detached;
    }

    // Rebuild the open tooltip from the current cards. Equipment can change
    // while a tooltip is open (drag, click, unequip), and every line must
    // follow it. A card repainted by render() is a fresh element, so the
    // position is only re-measured while the original anchor is still in the
    // document.
    function refreshTooltip() {
      if (!state.tip || !tipEl || tipEl.hidden) return;
      if (state.tip.type === "slot") {
        if (!state.tip.el || !state.tip.el.isConnected) {
          hideTooltip();
          return;
        }
        buildSlotTooltip(state.tip.el);
        positionTooltip(state.tip.el);
        return;
      }
      var card = cardByKey(state.tip.kind, state.tip.id);
      if (!card) {
        hideTooltip();
        return;
      }
      buildCardTooltip(card);
      // A repaint replaces the card element, so re-anchor the tooltip to the
      // card that now carries the same kind and id.
      var fresh = cardElementFor(card.kind, card.id) || rowElementFor(card.kind, card.id);
      if (!fresh) {
        hideTooltip();
        return;
      }
      state.tip.el = fresh;
      positionTooltip(fresh);
    }

    function cardElementFor(kind, id) {
      var cards = sh.querySelectorAll(".card");
      for (var i = 0; i < cards.length; i += 1) {
        if (cards[i].dataset.kind === kind && cards[i].dataset.id === id) return cards[i];
      }
      return null;
    }

    function rowElementFor(kind, id) {
      var rows = sh.querySelectorAll(".slot-row");
      for (var i = 0; i < rows.length; i += 1) {
        if (rows[i].dataset.kind === kind && rows[i].dataset.id === id) return rows[i];
      }
      return null;
    }

    // Close shortly after the pointer leaves or the anchor blurs, so a brief
    // gap between two adjacent cards does not flicker. The next hover/focus
    // clears the timer and repaints.
    function scheduleHideTooltip() {
      clearTipTimer();
      state.tipTimer = setTimeout(function () {
        state.tipTimer = null;
        hideTooltip();
      }, 90);
    }

    function note(labelText, bodyText, modifier) {
      if (!bodyText || !tipEl) return;
      var row = makeEl("div", "tip-note" + (modifier ? " " + modifier : ""));
      var label = makeEl("span", "tip-note-label");
      label.textContent = labelText;
      var body = makeEl("span", "tip-note-body");
      body.textContent = bodyText;
      row.appendChild(label);
      row.appendChild(body);
      tipEl.appendChild(row);
    }

    function buildTipHead(markHtml, titleText, statusText, stateName) {
      var head = makeEl("div", "tip-head");
      var mark = makeEl("span", "tip-mark");
      mark.innerHTML = markHtml;
      var title = makeEl("span", "tip-title");
      title.textContent = titleText;
      var status = makeEl("span", "tip-status");
      status.dataset.state = stateName || "ok";
      status.textContent = statusText;
      head.appendChild(mark);
      head.appendChild(title);
      head.appendChild(status);
      tipEl.appendChild(head);
      return head;
    }

    function buildCardTooltip(card) {
      if (card.kind === "engine") buildEngineTooltip(card);
      else if (card.kind === "model") buildModelTooltip(card);
      else if (card.kind === "skill") buildSkillTooltip(card);
      else if (card.kind === "workflow") buildWorkflowTooltip(card);
      else if (card.kind === "expert") buildExpertTooltip(card);
      else if (card.kind === "key") buildKeyTooltip(card);
      else buildMcpTooltip(card);
    }

    function buildEngineTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markFor(card.kind, card.id), card.name, engineStatusLabel(card),
        card.available ? "ok" : card.reason === "unsupported" ? "bad" : "warn");

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description;
      tipEl.appendChild(desc);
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

    function buildModelTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markFor(card.kind, card.id), card.name,
        isEquipped(card) ? t().equipped : t().notEquipped,
        isEquipped(card) ? "ok" : "warn");

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description;
      tipEl.appendChild(desc);
      if (card.family) note(t().family, familyLabel(card.family));
      note(t().status, isEquipped(card) ? t().equipped : t().notEquipped);

      // The family is a hint, never a lock: say the engine may not serve this
      // model, and that the engine's own error is what the chat shows.
      if (card.family && card.family !== effectiveEngineId()) {
        var hint = makeEl("div", "tip-note is-mismatch");
        hint.textContent = fmt(t().modelMismatchHint, {
          engine: familyLabel(effectiveEngineId()),
          model: card.name || card.id,
        });
        tipEl.appendChild(hint);
      }
    }

    function buildWorkflowTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markHtmlForCard(card), card.name,
        isEquipped(card) ? t().equipped : t().notEquipped,
        isEquipped(card) ? "ok" : "warn");
      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description || t().noDescription;
      tipEl.appendChild(desc);
      note(t().workflowSteps, stepsText(card.stepCount));
      note(t().source, presetSourceText(card));
      note(t().status, isEquipped(card) ? t().equipped : t().notEquipped);
    }

    function buildExpertTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markHtmlForCard(card), card.name,
        isEquipped(card) ? t().equipped : t().notEquipped,
        isEquipped(card) ? "ok" : "warn");
      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description || t().noDescription;
      tipEl.appendChild(desc);
      note(t().source, presetSourceText(card));
      note(t().status, isEquipped(card) ? t().equipped : t().notEquipped);
    }

    function buildSkillTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markFor(card.kind, card.id), card.name,
        card.locked ? t().locked : isEquipped(card) ? t().equipped : t().notEquipped,
        card.locked ? "bad" : isEquipped(card) ? "ok" : "warn");

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description || t().noDescription;
      tipEl.appendChild(desc);
      note(t().source, card.row.source === "project" ? t().project : t().personal);
      note(t().rarityLabel, rarityText(card.rarity));

      if (card.locked) {
        note(t().requiresLabel, missingText(card), "is-locked");
        if (card.installHint) note(t().installLabel, card.installHint);
        var lock = makeEl("div", "tip-note is-locked");
        lock.textContent = unavailableText(card) + " " + t().replaceHint;
        tipEl.appendChild(lock);
      } else if (card.installHint) {
        note(t().installLabel, card.installHint);
      }
    }

    function buildKeyTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markFor(card.kind, card.id), card.name,
        card.locked ? t().locked : keyStateLine(card),
        card.locked ? "bad" : card.enabled && !card.exhausted ? "ok" : "warn");

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description;
      tipEl.appendChild(desc);
      // The masked preview and the endpoint host are the whole point of this
      // card; the key itself is never in the payload and never painted.
      note(t().key, card.masked || t().keyNoSecret);
      note(t().keyEndpoint, card.host || t().keyOfficial);
      // STATE, not the "Enabled" label: the value is the state itself.
      note(t().keyState, keyStateLine(card));
      note(t().status, isEquipped(card) ? t().equipped : t().notEquipped);
      if (card.quotaBusy) {
        note(t().keyQuotaTitle, t().keyQuotaChecking);
      } else if (card.quotaView && card.quotaView.lines.length) {
        note(t().keyQuotaTitle, card.quotaView.lines.join(" · "),
          card.quotaView.error ? "is-locked" : card.quotaView.supported ? "is-good" : "");
      }
      if (card.locked) {
        var lock = makeEl("div", "tip-note is-locked");
        lock.textContent = cardLockText(card);
        tipEl.appendChild(lock);
      }
    }

    function buildMcpTooltip(card) {
      tipEl.textContent = "";
      buildTipHead(markFor(card.kind, card.id), card.name,
        card.disabled ? t().mcpDisabled : t().mcpEnabled,
        card.disabled ? "warn" : "ok");

      var desc = makeEl("div", "tip-desc");
      desc.textContent = card.description;
      tipEl.appendChild(desc);
      note(t().mcpTransport, card.type + (card.endpoint ? " · " + card.endpoint : ""));
      note(t().keyState, card.disabled ? t().mcpDisabled : t().mcpEnabled);
      note(t().mcpRuntime, mcpRuntimeLabel(card));
      if (card.runtime === "failed" && card.failureReason) {
        note(t().mcpFailureReason, card.failureReason, "is-locked");
      }
      note(t().status, isEquipped(card) ? t().equipped : t().notEquipped);
      note(t().mcpReadBy, mcpEngineNote(),
        engineReadsSelectedMcp() ? "is-good" : "is-mismatch");
      // Labels only: the "Env keys: {names}" line is split at the colon so the
      // names render as the body. The zh/ko copy uses a full-width colon, so
      // both spellings end the label.
      if (card.envKeys && card.envKeys.length) {
        note(t().mcpEnvKeys.split(/[:：]/)[0], card.envKeys.join(", "));
      }
      if (card.headerKeys && card.headerKeys.length) {
        note(t().mcpHeaderKeys.split(/[:：]/)[0], card.headerKeys.join(", "));
      }
      var safe = makeEl("div", "tip-note is-lacks");
      safe.textContent = t().mcpNoSecrets;
      tipEl.appendChild(safe);
    }

    // What a slot accepts, in one plain sentence. The key and MCP slots say
    // what equipment an entry becomes; the engine/model/skill slots name their
    // inventory group.
    function slotAcceptsText(kind) {
      if (kind === "engine") return t().slotAcceptsEngine;
      if (kind === "model") return t().slotAcceptsModel;
      if (kind === "key") return t().slotAcceptsKey;
      if (kind === "mcp") return t().slotAcceptsMcp;
      return t().slotAcceptsSkill;
    }

    function slotOneLine(card, kind) {
      if (kind === "key") {
        return (card.masked || t().keyEnabled) + " · " + (card.host || t().keyOfficial);
      }
      if (kind === "mcp") {
        return card.type + " · " + (card.disabled ? t().mcpDisabled : t().mcpEnabled);
      }
      if (card.ghost) return ghostLineText(card);
      return card.description || t().noDescription;
    }

    function buildListSlotTooltip(kind, label) {
      tipEl.textContent = "";
      var entries = kind === "skill"
        ? skillSlotEntries()
        : state.loadout.mcpServerIds.map(function (id) {
          return cardByKey("mcp", id) || { kind: "mcp", id: id, name: id };
        });
      buildTipHead(categoryGlyph(kind), label,
        entries.length ? String(entries.length) : t().slotEmpty,
        entries.length ? "ok" : "warn");
      var desc = makeEl("div", "tip-desc");
      desc.textContent = slotAcceptsText(kind);
      tipEl.appendChild(desc);
      note(t().equipped, entries.length
        ? entries.map(function (card) { return card.name; }).join(", ")
        : t().slotEmpty);
      note(t().slotChange, t().slotSwapHint);
      if (kind === "mcp") {
        note(t().mcpReadBy, mcpEngineNote(), engineReadsSelectedMcp() ? "is-good" : "is-mismatch");
      }
    }

    function buildSlotTooltip(el) {
      tipEl.textContent = "";
      var kind = slotKind(el);
      var label = slotLabel(el);
      if (kind === "skill" || kind === "mcp") {
        buildListSlotTooltip(kind, label);
        return;
      }
      var id = slotId(el);
      var card = id ? cardByKey(kind, id) : null;
      if (card) {
        buildTipHead(markFor(card.kind, card.id), label + " · " + card.name,
          card.locked || card.ghost ? t().locked : t().equipped,
          card.locked || card.ghost ? "bad" : "ok");
        var desc = makeEl("div", "tip-desc");
        desc.textContent = slotOneLine(card, kind);
        tipEl.appendChild(desc);
        note(t().slotAccepts, slotAcceptsText(kind));
        note(t().slotChange, t().slotSwapHint);
        if (card.ghost) {
          var ghost = makeEl("div", "tip-note is-locked");
          ghost.textContent = ghostLineText(card);
          tipEl.appendChild(ghost);
        } else if (card.locked) {
          var lock = makeEl("div", "tip-note is-locked");
          lock.textContent = card.kind === "key" ? card.lockText
            : unavailableText(card) + " " + t().replaceHint;
          tipEl.appendChild(lock);
        }
      } else {
        // The head names the slot ("ENGINE") with the empty chip beside it;
        // it never reads "EMPTY · EMPTY".
        buildTipHead(categoryGlyph(kind), label, t().slotEmpty, "warn");
        note(t().slotAccepts, slotAcceptsText(kind));
        note(t().slotChange, t().slotSwapHint);
      }
    }

    function revealTip(anchorEl) {
      if (!tipEl || state.closing || !anchorEl) return;
      tipEl.hidden = false;
      // Measure the real content before choosing a side, so the flip decision
      // uses the tooltip's true height rather than a guess.
      tipEl.style.left = "0px";
      tipEl.style.top = "0px";
      tipEl.dataset.side = "below";
      delete tipEl.dataset.detached;
      positionTooltip(anchorEl);
    }

    function showCardTooltip(card, anchorEl) {
      if (!tipEl || state.closing || !card) return;
      clearTipTimer();
      state.tip = { type: "card", kind: card.kind, id: card.id, el: anchorEl };
      buildCardTooltip(card);
      revealTip(anchorEl);
    }

    function showSlotTooltip(el) {
      if (!tipEl || state.closing || !el) return;
      clearTipTimer();
      state.tip = { type: "slot", kind: slotKind(el), id: slotId(el) || "", el: el };
      buildSlotTooltip(el);
      revealTip(el);
    }

    // Keyboard focus may bring the card into view, which scrolls `.body`. That
    // scroll must not close the tooltip the focus just opened.
    function focusOpenedTooltip() {
      state.tipKeepOnScrollUntil = Date.now() + 180;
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
      // only hard rules are: inside the plate, not over the doll plate, and
      // never over the item it explains. Side placements come first — the
      // explanation pops out of the item's left or right edge — so opening a
      // tooltip does not paint a panel on top of the cell (or the row under
      // it) the user is pointing at. Below/above follow for the narrow lanes
      // where neither side fits. The side with more room beside the card is
      // tried first.
      var roomRight = panelRect.right - margin - (cardRect.right + gap);
      var roomLeft = (cardRect.left - gap) - (panelRect.left + margin);
      var firstSide = roomRight >= roomLeft ? "right" : "left";
      var secondSide = firstSide === "right" ? "left" : "right";
      var sideCandidate = function (side) {
        return side === "right"
          ? { side: "right", left: cardRect.right + gap, top: cardRect.top }
          : { side: "left", left: cardRect.left - gap - tipRect.width, top: cardRect.top };
      };
      var candidates = [
        sideCandidate(firstSide),
        sideCandidate(secondSide),
        { side: "below", left: cardRect.left, top: cardRect.bottom + gap },
        { side: "above", left: cardRect.left, top: cardRect.top - gap - tipRect.height },
      ];
      if (dollRect && overlaps(cardRect, dollRect)) {
        // A slot sits inside the doll plate. Its tooltip goes to the header lane
        // above the plate or the inventory lane below it, never beside the slot.
        candidates.unshift(
          { side: "below", left: cardRect.left, top: dollRect.bottom + gap, detached: true },
          { side: "above", left: cardRect.left, top: dollRect.top - gap - tipRect.height, detached: true }
        );
      } else if (dollRect && cardRect.top >= dollRect.bottom) {
        // An inventory card below the plate: when neither above nor below the
        // card can clear the doll, use the inventory lane under the doll rather
        // than fall through to a placement that covers it.
        candidates.splice(2, 0,
          { side: "below", left: cardRect.left, top: dollRect.bottom + gap, detached: true });
      } else if (dollRect && cardRect.bottom <= dollRect.top) {
        // The header lane: a card in the top strip uses the space above the
        // doll when there is no room beside it.
        candidates.splice(2, 0,
          { side: "above", left: cardRect.left, top: dollRect.top - gap - tipRect.height, detached: true });
      }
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
        // The explanation must never sit on top of the item it explains; a
        // placement that does is worse than one that covers a neighbour.
        if (overlaps(rect, cardRect)) continue;
        chosen = { side: c.side, left: left, top: top, detached: c.detached === true };
        break;
      }
      if (!chosen && dollRect) {
        // Still nothing cleared the doll. Prefer the inventory lane under the
        // plate, then the header lane above it, before ever letting the tip
        // cover the figure.
        var lanes = [
          { side: "below", top: dollRect.bottom + gap, detached: true },
          { side: "above", top: dollRect.top - gap - tipRect.height, detached: true },
        ];
        for (var l = 0; l < lanes.length; l += 1) {
          var laneTop = lanes[l].top;
          if (laneTop < minTop || laneTop > maxTop) continue;
          var laneLeft = Math.max(minLeft, Math.min(cardRect.left, maxLeft));
          // The lane may run straight through the anchor (an inventory card
          // sitting just under the plate); that would cover the item, so try
          // the next lane instead.
          if (overlaps(rectOf(laneLeft, laneTop), cardRect)) continue;
          chosen = {
            side: lanes[l].side,
            left: laneLeft,
            top: laneTop,
            detached: lanes[l].detached,
          };
          break;
        }
      }
      if (!chosen) {
        // The plate is too short for any clear placement: put the tip on the
        // side of the card with the most room, clamped inside the plate.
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
      if (chosen.detached) tipEl.dataset.detached = "true";
      else delete tipEl.dataset.detached;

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
      // Only engine cards carry an install lifecycle; key/MCP ids can never
      // collide with an engine id, but this keeps the lookup honest.
      var install = card.kind === "engine" ? installStateOf(card.id) : null;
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
        var cardLabel = card.kind + " " + card.name + ". " + (isEquipped(card) ? t().equipped : t().notEquipped);
        if (card.kind === "mcp" && card.runtime) {
          cardLabel += ". " + mcpRuntimeLabel(card);
          if (card.runtime === "failed" && card.failureReason) {
            cardLabel += ": " + card.failureReason;
          }
        }
        el.setAttribute("aria-label", cardLabel);
      }
      if (card.kind === "mcp" && card.runtime) el.dataset.runtime = card.runtime;

      var mark = document.createElement("span");
      mark.className = "card-mark";
      mark.innerHTML = markHtmlForCard(card);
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
        : card.locked
          // The square cell hides the long "requires …" line, so the tag is
          // where a locked card says why it cannot be equipped.
          ? t().locked
          : card.kind === "engine"
            ? t().engineTag
            : card.kind === "model"
              ? familyLabel(card.family)
              : (t()[card.kind] || card.kind);
      titleLine.appendChild(tag);
      // An engine that is also a coding-agent integration says so on the card.
      // Its switches live behind the gear, and without a mark the card looked
      // exactly as it did before they existed.
      if (card.kind === "engine" && agentIntegrationId(card.id)) {
        var agentChip = document.createElement("span");
        agentChip.className = "card-agent";
        agentChip.textContent = t().agentChip;
        agentChip.title = t().agentChipTitle;
        titleLine.appendChild(agentChip);
      }
      // Keyed engines (DeepSeek / Gemini / Qwen) carry their configuration
      // here: this button opens the key/base-URL/default-model dialog. The
      // card body still selects and equips; the click is stopped before it.
      if (card.kind === "engine" && card.configurable) {
        var configBtn = document.createElement("button");
        configBtn.type = "button";
        configBtn.className = "card-config";
        // The square cell has no room for the word; the gear keeps the action
        // and the localized label stays on the title/aria-label.
        configBtn.textContent = "⚙";
        configBtn.title = t().configOpen;
        configBtn.setAttribute("aria-label", fmt(t().configTitle, { name: card.name }));
        configBtn.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          openEngineConfig(card);
        });
        // Pin the gear to the card itself, not to the title line: the title
        // line is positioned and sits at the cell's centre, so an absolute
        // button inside it landed on top of the name at 83px cells. The card
        // is the containing block the stylesheet's top-left corner means.
        el.appendChild(configBtn);
      }
      // A key card's gear opens the same edit/delete dialog the Settings pool
      // used to own. The card body stays the equip target; the gear's click is
      // stopped before the card's handler.
      if (card.kind === "key") {
        var keyConfigBtn = document.createElement("button");
        keyConfigBtn.type = "button";
        keyConfigBtn.className = "card-config";
        keyConfigBtn.textContent = "⚙";
        keyConfigBtn.title = fmt(t().keyPoolEditAria, { name: card.name });
        keyConfigBtn.setAttribute("aria-label", fmt(t().keyPoolEditAria, { name: card.name }));
        keyConfigBtn.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          openEditKeyDialog(card);
        });
        el.appendChild(keyConfigBtn);
        // A tiny quota badge on the cell, when an answer is cached for this
        // key. The square cell clips it safely; the full text is in `title`
        // and the hover tooltip. An unsupported/unknown provider shows none.
        if (card.quotaBadge) {
          var quotaBadge = document.createElement("span");
          quotaBadge.className = "card-quota";
          quotaBadge.textContent = card.quotaBadge;
          quotaBadge.title = card.quotaView ? card.quotaView.lines.join(" · ") : card.quotaBadge;
          quotaBadge.setAttribute("aria-hidden", "true");
          el.appendChild(quotaBadge);
        }
      }
      if (card.kind === "mcp") {
        var mcpConfigBtn = document.createElement("button");
        mcpConfigBtn.type = "button";
        mcpConfigBtn.className = "card-config";
        mcpConfigBtn.textContent = "⚙";
        mcpConfigBtn.title = fmt(t().mcpEditAria, { name: card.name });
        mcpConfigBtn.setAttribute("aria-label", fmt(t().mcpEditAria, { name: card.name }));
        mcpConfigBtn.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          openEditMcpDialog(card);
        });
        el.appendChild(mcpConfigBtn);
      }
      var desc = document.createElement("span");
      desc.className = "card-desc";
      if (card.kind === "key") {
        desc.textContent = card.masked + " · " + card.host;
      } else {
        desc.textContent = card.description;
      }
      var meta = document.createElement("span");
      meta.className = "card-meta";
      if (card.kind === "key" || card.kind === "mcp") {
        meta.textContent = cardMetaLine(card);
      } else {
        meta.textContent = rarityText(card.rarity);
      }
      body.appendChild(titleLine);
      body.appendChild(desc);
      if (card.kind === "mcp") {
        // Transport + enabled state and the key *names* only. The endpoint is
        // a command/URL, never an env/header value.
        var transport = document.createElement("span");
        transport.className = "card-requires";
        transport.textContent = card.type + (card.endpoint ? " · " + card.endpoint : "");
        body.appendChild(transport);
        if (!engineReadsSelectedMcp()) {
          var ignore = document.createElement("span");
          ignore.className = "card-install";
          ignore.textContent = fmt(t().mcpIgnoreHint, { engine: familyLabel(effectiveEngineId()) });
          body.appendChild(ignore);
        } else if (card.envKeys.length || card.headerKeys.length) {
          var secretNames = document.createElement("span");
          secretNames.className = "card-install";
          secretNames.textContent = (card.envKeys.length ? card.envKeys.join(", ") : "") +
            (card.envKeys.length && card.headerKeys.length ? " · " : "") +
            (card.headerKeys.length ? card.headerKeys.join(", ") : "");
          body.appendChild(secretNames);
        }
        // A failed runtime report shows its reason on the cell face in place
        // of the type tag: one clipped line (full text in the tooltip and
        // aria-label), so a long path or message never widens the card or
        // overflows the grid.
        if (card.runtime === "failed" && card.failureReason) {
          var reason = document.createElement("span");
          reason.className = "card-reason";
          reason.textContent = card.failureReason;
          reason.title = card.failureReason;
          titleLine.appendChild(reason);
        }
      } else if (card.kind === "key") {
        // Locked keys already show their lock reason above; an unlocked one
        // says which endpoint a turn would actually use.
        var endpoint = document.createElement("span");
        endpoint.className = "card-install";
        endpoint.textContent = card.host || t().keyOfficial;
        body.appendChild(endpoint);
      }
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
        requires.textContent = card.kind === "key" ? card.lockText
          : fmt(t().requires, { missing: missingText(card) });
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
        // An engine's click selects it (and equips it on the second click);
        // its explanation lives in the hover/focus tooltip. A ghost's click
        // still opens its install/key path — that dialog is the only consent
        // boundary.
        var wasSelected = card.kind === "engine" && state.selectedEngineCard === card.id;
        if (card.kind === "engine") {
          state.selectedEngineCard = card.id;
          markSelectedEngine();
          if (card.ghost) {
            // A keyed engine's ghost is its key+endpoint dialog; the CLI
            // engines keep the install/key flow they had.
            if (card.action === "add-key" && card.configurable) openEngineConfig(card);
            else openGhostAction(card);
            return;
          }
          if (wasSelected && !isEquipped(card)) {
            // A double-click delivers click, click, dblclick and a touch tap
            // has no hover, so the tooltip is opened here too; the dblclick
            // handler below sees the clickEquip marker and stays out of the
            // way instead of toggling the fresh equip away.
            state.clickEquip = { id: card.id, at: Date.now() };
            equip(card.kind, card.id);
            showCardTooltip(card, el);
          }
          return;
        }
        showCardTooltip(card, el);
        if (card.ghost) openGhostAction(card);
      });
      el.addEventListener("focus", function () {
        // Keyboard focus shows the same tooltip as hover, so the explanation
        // is not hover-only.
        showCardTooltip(card, el);
        focusOpenedTooltip();
      });
      el.addEventListener("blur", function () {
        scheduleHideTooltip();
      });
      // Hover and focus share one tooltip. Leaving closes it after the 90ms
      // grace, unless focus moved onto the card itself.
      el.addEventListener("mouseenter", function () {
        showCardTooltip(card, el);
      });
      el.addEventListener("mouseleave", function () {
        scheduleHideTooltip();
      });
      el.addEventListener("dblclick", function (event) {
        event.preventDefault();
        // A ghost never starts anything from a double-click: the first click
        // already opened the dialog (or the key path), and installs require
        // that dialog's explicit confirm.
        if (card.ghost) {
          showCardTooltip(card, el);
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
        showCardTooltip(card, el);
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

    // The backpack's five lanes, in the order the tabs show them. Workflows
    // and experts have no lane of their own: they are equipped skills now, so
    // they share the Skill lane and keep only their card badge and row badge.
    var INVENTORY_TABS = ["engine", "key", "model", "skill", "mcp"];
    // Must match the pool bound in the surface preload; the local check only
    // saves a round trip and the bridge still enforces it.
    var KEY_POOL_MAX = 50;
    // Kinds that live in the merged Skill lane. A card of any of these kinds is
    // reached through the one Skill tab.
    var SKILL_LANE_KINDS = { skill: true, workflow: true, expert: true };

    /** The inventory tab a card kind appears under, or null if unknown. */
    function inventoryTabOf(kind) {
      if (INVENTORY_TABS.indexOf(kind) !== -1) return kind;
      return SKILL_LANE_KINDS[kind] ? "skill" : null;
    }

    /** The Skill lane: skills, then workflows, then experts. */
    function skillLaneCards() {
      return matchedSkills().concat(matchedWorkflows(), matchedExperts());
    }

    function tabCards(kind) {
      if (kind === "engine") return matchedEngines();
      if (kind === "model") return matchedModels();
      if (kind === "skill") return skillLaneCards();
      if (kind === "key") return matchedKeys();
      return matchedMcp();
    }

    function tabEmptyText(kind) {
      if (kind === "model") return state.models.length ? t().noMatches : t().noModels;
      if (kind === "skill") {
        var any = state.rows.length || state.workflows.length || state.experts.length;
        return any ? t().noMatches : t().noSkills;
      }
      if (kind === "key") return state.keys.length ? t().noMatches : t().noKeys;
      if (kind === "mcp") return state.mcpServers.length ? t().noMatches : t().noMcp;
      return t().noMatches;
    }

    function paintInvTabs(counts) {
      var active = state.invTab;
      for (var i = 0; i < INVENTORY_TABS.length; i += 1) {
        var kind = INVENTORY_TABS[i];
        var tab = invTabEls[i];
        if (!tab) continue;
        tab.textContent = "";
        var label = document.createElement("span");
        label.className = "inv-tab-label";
        label.textContent = t()[kind];
        var count = document.createElement("span");
        count.className = "inv-tab-count";
        count.textContent = String(counts[kind]);
        tab.appendChild(label);
        tab.appendChild(count);
        var on = kind === active;
        tab.classList.toggle("is-active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.dataset.zero = counts[kind] === 0 ? "true" : "false";
        // Roving tabindex: Tab reaches the active tab, Left/Right switches.
        tab.tabIndex = on ? 0 : -1;
      }
    }

    /**
     * The Key tab's trailing cell. It is a real button in the card grid but
     * not a pool entry: it has no kind/id, so cardByKey never finds it, the
     * equip and drag paths never see it, and it cannot be dropped on a slot.
     * Enter and Space activate it the way any native button does.
     */
    function makeAddCell(kind, label, onPick) {
      var add = document.createElement("button");
      add.type = "button";
      add.className = "card card-add";
      add.dataset.focusKey = "card-add:" + kind;
      add.dataset.add = "true";
      add.draggable = false;
      add.setAttribute("aria-label", label);
      add.title = label;
      var glyph = document.createElement("span");
      glyph.className = "card-add-glyph";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "+";
      add.appendChild(glyph);
      add.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        onPick();
      });
      return add;
    }

    function makeAddKeyCell() {
      return makeAddCell("key", t().addKeyCell, openAddKeyDialog);
    }

    function makeAddMcpCell() {
      return makeAddCell("mcp", t().addMcpCell, openAddMcpDialog);
    }

    // The MCP section's page-level Reload: one button above the grid asks the
    // running engine to re-read the whole MCP configuration. The outcome is
    // kept as a localized note in the section so it stays visible after the
    // repaint, and focus returns to the button when the call settles.
    function makeMcpToolbar() {
      var copy = t();
      var bar = makeEl("div", "mcp-toolbar");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mcp-reload";
      btn.id = "mcpReload";
      btn.dataset.focusKey = "mcp:reload";
      btn.textContent = state.mcpReloading ? copy.mcpReloading : copy.mcpReload;
      btn.title = state.mcpReloading ? copy.mcpReloading : copy.mcpReload;
      btn.disabled = !canMcpReload() || state.mcpReloading;
      if (state.mcpReloading) btn.setAttribute("aria-busy", "true");
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        reloadMcp();
      });
      bar.appendChild(btn);
      var note = makeEl("span", "mcp-reload-note");
      note.id = "mcpReloadNote";
      note.setAttribute("role", "status");
      note.setAttribute("aria-live", "polite");
      if (state.mcpReloadNote) {
        note.textContent = state.mcpReloadNote;
        if (state.mcpReloadNoteDetail) note.title = state.mcpReloadNoteDetail;
        note.classList.toggle("is-error", state.mcpReloadNoteTone === "error");
        note.classList.toggle("is-ok", state.mcpReloadNoteTone === "ok");
      }
      bar.appendChild(note);
      return bar;
    }

    function setMcpReloadNote(text, tone, detail) {
      state.mcpReloadNote = text || "";
      state.mcpReloadNoteTone = tone || "";
      state.mcpReloadNoteDetail = detail || "";
    }

    function reloadMcp() {
      if (state.mcpReloading || !canMcpReload()) return;
      var copy = t();
      state.mcpReloading = true;
      setMcpReloadNote("", "", "");
      // Update the existing control in place while the call is pending so the
      // busy label and disabled state show without a repaint that would drop
      // focus mid-click.
      var btn = sh.getElementById("mcpReload");
      var note = sh.getElementById("mcpReloadNote");
      if (btn) {
        btn.disabled = true;
        btn.textContent = copy.mcpReloading;
        btn.setAttribute("aria-busy", "true");
      }
      if (note) {
        note.textContent = "";
        note.className = "mcp-reload-note";
        note.removeAttribute("title");
      }
      Promise.resolve(api.reloadMcpServers()).then(function (result) {
        if (state.closing) return;
        var ok = !!(result && (result.ok === true || result.success === true));
        var code = result && result.code;
        var detail = result && typeof result.error === "string" ? result.error.slice(0, 200) : "";
        state.mcpReloading = false;
        if (ok) {
          setMcpReloadNote(copy.mcpReloadOk, "ok", "");
        } else if (code === "no_engine") {
          setMcpReloadNote(copy.mcpReloadNoEngine, "error", "");
        } else {
          setMcpReloadNote(copy.mcpReloadFailed, "error", detail);
        }
        if (state.invTab === "mcp") state.pendingFocus = "mcp:reload";
        if (ok) {
          // A successful reload clears the engine's runtime reports in main;
          // re-read the load answer so stale statuses do not stay on cards.
          Promise.resolve(refreshEquipment()).then(function (applied) {
            if (state.closing) return;
            if (!applied) render();
            if (state.invTab === "mcp") focusByKey("mcp:reload");
          });
        } else {
          render();
          if (state.invTab === "mcp") focusByKey("mcp:reload");
        }
      }, function () {
        if (state.closing) return;
        state.mcpReloading = false;
        setMcpReloadNote(copy.mcpReloadFailed, "error", "");
        if (state.invTab === "mcp") state.pendingFocus = "mcp:reload";
        render();
        if (state.invTab === "mcp") focusByKey("mcp:reload");
      });
    }

    function paintTabPanel(cards, emptyText, otherMatches, kind) {
      invPanelEl.textContent = "";
      invPanelEl.setAttribute("aria-label", t()[state.invTab]);
      if (kind === "mcp") invPanelEl.appendChild(makeMcpToolbar());
      if (!cards.length) {
        var empty = document.createElement("div");
        empty.className = "group-empty";
        empty.textContent = emptyText;
        invPanelEl.appendChild(empty);
        if (otherMatches) {
          var other = document.createElement("div");
          other.className = "group-empty-other";
          other.textContent = otherMatches;
          invPanelEl.appendChild(other);
        }
        // The Key tab is never a dead end: its add cell is the only way to
        // create the first key, so it stays beside the empty line.
        if (kind !== "key" && kind !== "mcp") return;
      }
      var grid = document.createElement("div");
      grid.className = "cards";
      for (var i = 0; i < cards.length; i += 1) grid.appendChild(makeCardElement(cards[i]));
      if (kind === "key") grid.appendChild(makeAddKeyCell());
      if (kind === "mcp") grid.appendChild(makeAddMcpCell());
      invPanelEl.appendChild(grid);
    }

    function paintInventory() {
      if (INVENTORY_TABS.indexOf(state.invTab) === -1) state.invTab = "engine";
      var lists = {};
      var counts = {};
      var total = 0;
      var others = [];
      for (var i = 0; i < INVENTORY_TABS.length; i += 1) {
        var kind = INVENTORY_TABS[i];
        lists[kind] = tabCards(kind);
        counts[kind] = lists[kind].length;
        total += counts[kind];
        if (kind !== state.invTab && counts[kind] > 0) {
          others.push(t()[kind] + " (" + counts[kind] + ")");
        }
      }
      paintInvTabs(counts);
      // Capacity is a layout fact, not a decoration: the lists have no fixed
      // slots now, so the line says how many skills (all three kinds share the
      // list) and servers are equipped; the rest stay in the backpack.
      invCapacityEl.textContent = fmt(t().capacity, {
        skills: state.loadout.equippedSkills.length +
          state.loadout.equippedWorkflows.length +
          state.loadout.equippedExperts.length,
        mcp: state.loadout.mcpServerIds.length,
      });
      // A filtered tab can be empty while another tab holds the matches. Keep
      // the user's tab and say where the hits are instead of switching under
      // them; the tab labels already carry each lane's count.
      var cards = lists[state.invTab];
      var otherMatches = state.query && !cards.length && others.length
        ? fmt(t().matchesInTabs, { tabs: others.join(" · ") })
        : "";
      paintTabPanel(cards, tabEmptyText(state.invTab), otherMatches, state.invTab);
      invCountEl.textContent = String(total);
      inventoryEl.classList.toggle("has-no-matches", total === 0);
    }

    // ── Loadout mutations ──────────────────────────────────────────────────
    function loadoutPayload() {
      return {
        engine: state.loadout.engine,
        model: state.loadout.model,
        skills: state.loadout.equippedSkills.slice(),
        workflows: state.loadout.equippedWorkflows.slice(),
        experts: state.loadout.equippedExperts.slice(),
        keyId: state.loadout.keyId,
        mcpServerIds: state.loadout.mcpServerIds.slice(),
      };
    }

    /** Queue one loadout save on the shared chain (keeps saves ordered). */
    function queueLoadoutSave(payload) {
      if (!api || typeof api.saveLoadout !== "function") return Promise.resolve({ ok: false });
      state.saveSeq += 1;
      state.saveChain = state.saveChain.catch(function () {}).then(function () {
        return api.saveLoadout(payload);
      });
      return state.saveChain;
    }

    function persist() {
      if (!api || typeof api.saveLoadout !== "function") return;
      queueLoadoutSave(loadoutPayload()).then(function (result) {
        if (state.closing) return;
        if (!result || result.ok !== true) {
          var code = result && result.code;
          var failure = code === "engine_unavailable" ? t().saveEngineUnavailable
            : code === "key_locked" ? t().keySlotHint
              : code === "unknown_key" ? t().keyRemovedStatus
                : code === "unknown_mcp" ? t().mcpRemovedStatus
                  : code === "mcp_apply_failed" ? t().mcpErrorFailed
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
        // An MCP save flips `disabled` in the config, and the key slot can
        // change the active id: re-read the load answer so cards never show a
        // state the file no longer has.
        refreshEquipment();
        showStatus(t().saved, false);
      }).catch(function () {
        if (!state.closing) showStatus(t().saveFailed, true);
      });
    }

    /**
     * Re-read only the equipment summary (key pool + MCP config) after a save,
     * without repainting the whole screen or stealing focus. Best-effort: a
     * failed re-read leaves the last painted cards in place.
     */
    var refreshSeq = 0;
    function refreshEquipment() {
      if (!api || typeof api.loadLoadout !== "function") return Promise.resolve(false);
      refreshSeq += 1;
      var seq = refreshSeq;
      return Promise.resolve(api.loadLoadout()).then(function (answer) {
        if (state.closing || seq !== refreshSeq) return true;
        if (!answer || answer.ok !== true) return false;
        adoptEquipment(answer);
        paintChrome();
        paintSlots();
        paintInventory();
        applyPendingFocus();
        refreshTooltip();
        reportHeight();
        return true;
      }).catch(function () { return false; /* the last painted cards stand */ });
    }

    /**
     * Query one pool entry's quota through the narrow bridge. Only `{ id }`
     * travels; the answer is sanitized and cached against the entry's current
     * baseUrl so a later edit invalidates it. Returns the normalized answer
     * (or null when the bridge is missing), never throws.
     */
    function checkKeyQuota(id) {
      if (!id) return Promise.resolve(null);
      var key = null;
      for (var i = 0; i < state.keys.length; i += 1) {
        if (state.keys[i].id === id) { key = state.keys[i]; break; }
      }
      var api = window.skillsPanelAPI || null;
      if (!api || typeof api.checkKeyQuota !== "function") {
        var unavailable = { ok: false, code: "provider_error", reason: "unknown-error" };
        state.keyQuota[id] = { baseUrl: key ? (key.baseUrl || "") : "", result: unavailable };
        return Promise.resolve(unavailable);
      }
      state.keyQuotaSeq[id] = (state.keyQuotaSeq[id] || 0) + 1;
      var seq = state.keyQuotaSeq[id];
      state.keyQuotaBusy[id] = true;
      paintInventory();
      refreshTooltip();
      return Promise.resolve(api.checkKeyQuota({ id: id })).then(function (raw) {
        var result = normalizeKeyQuotaResult(raw);
        if (state.closing || state.keyQuotaSeq[id] !== seq) return result;
        delete state.keyQuotaBusy[id];
        state.keyQuota[id] = { baseUrl: key ? (key.baseUrl || "") : "", result: result };
        paintInventory();
        refreshTooltip();
        reportHeight();
        return result;
      }, function () {
        var failed = { ok: false, code: "provider_error", reason: "network-error" };
        if (state.closing || state.keyQuotaSeq[id] !== seq) return failed;
        delete state.keyQuotaBusy[id];
        state.keyQuota[id] = { baseUrl: key ? (key.baseUrl || "") : "", result: failed };
        paintInventory();
        refreshTooltip();
        reportHeight();
        return failed;
      });
    }

    function sealSlot(kind, index) {
      state.seal = { kind: kind, index: typeof index === "number" ? index : 0 };
      scheduleSealClear();
    }

    function equip(kind, id) {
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
      } else if (kind === "key") {
        if (state.loadout.keyId === id) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        // One key slot: a different key replaces the active one. The save
        // writes `activeApiKeyId`; the key itself never travels.
        state.loadout.keyId = id;
        state.pendingFocus = "slot:key";
        sealSlot("key", 0);
        statusNote = " " + t().keyHint;
        changed = true;
      } else if (kind === "mcp") {
        if (state.loadout.mcpServerIds.indexOf(id) >= 0) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        if (state.loadout.mcpServerIds.length >= MAX_EQUIPPED_ITEMS) {
          showStatus(t().allSlotsFull, true);
          return;
        }
        state.loadout.mcpServerIds.push(id);
        state.pendingFocus = "slot:mcp";
        sealSlot("mcp", 0);
        statusNote = " " + t().mcpEquipHint;
        changed = true;
      } else {
        var list = kind === "workflow" ? state.loadout.equippedWorkflows
          : kind === "expert" ? state.loadout.equippedExperts
            : state.loadout.equippedSkills;
        if (list.indexOf(id) >= 0) {
          showStatus(t().alreadyEquipped, false);
          return;
        }
        if (list.length >= MAX_EQUIPPED_ITEMS) {
          showStatus(t().allSlotsFull, true);
          return;
        }
        // Skills, workflows and experts share the one equipped list; equip
        // order is the order the turn assembler receives them in.
        list.push(id);
        state.pendingFocus = "slot:skill";
        sealSlot("skill", 0);
        changed = true;
      }
      if (!changed) return;
      render();
      persist();
      if (kind === "key") showStatus(fmt(t().keyEquippedStatus, { name: card.name }) + statusNote, false);
      else if (kind === "mcp") showStatus(fmt(t().mcpEquippedStatus, { name: card.name }) + statusNote, false);
      else showStatus(fmt(t().equippedStatus, { name: card.name }) + statusNote, false);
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
      if (kind === "key") {
        if (!state.loadout.keyId) return;
        removedId = state.loadout.keyId;
        // Equipment only, like the engine slot: the save stops naming a key,
        // and main keeps the pool's active id unless this slot set it.
        state.loadout.keyId = null;
        state.pendingFocus = "card:key:" + removedId;
        render();
        persist();
        showStatus(t().keyRemovedStatus, false);
        return;
      }
      if (kind === "mcp") {
        if (index < 0 || index >= state.loadout.mcpServerIds.length) return;
        removedId = state.loadout.mcpServerIds[index];
        state.loadout.mcpServerIds.splice(index, 1);
        state.pendingFocus = "card:mcp:" + removedId;
        render();
        persist();
        showStatus(t().mcpRemovedStatus, false);
        return;
      }
      if (kind === "model") {
        if (!state.loadout.model) return;
        removedId = state.loadout.model;
        state.loadout.model = null;
        state.pendingFocus = "card:model:" + removedId;
      } else {
        var list = kind === "workflow" ? state.loadout.equippedWorkflows
          : kind === "expert" ? state.loadout.equippedExperts
            : state.loadout.equippedSkills;
        if (index < 0 || index >= list.length) return;
        removedId = list[index];
        list.splice(index, 1);
        state.pendingFocus = "card:" + kind + ":" + removedId;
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
      if (card.kind === "skill" || card.kind === "workflow" || card.kind === "expert") {
        var index = equippedIndex(card.kind, card.id);
        if (index >= 0) unequip(card.kind, index);
        else equip(card.kind, card.id);
        return;
      }
      if (card.kind === "model") {
        if (state.loadout.model === card.id) unequip("model");
        else equip("model", card.id);
        return;
      }
      if (card.kind === "key") {
        if (state.loadout.keyId === card.id) unequip("key");
        else equip("key", card.id);
        return;
      }
      if (card.kind === "mcp") {
        var mcpIndex = state.loadout.mcpServerIds.indexOf(card.id);
        if (mcpIndex >= 0) unequip("mcp", mcpIndex);
        else equip("mcp", card.id);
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
    // The engine-configuration form is its own dialog: Escape closes it even
    // though the yes/no handler above only knows `state.dialog`.
    dialogLayer.addEventListener("keydown", function (event) {
      if (dialogLayer.hidden || state.dialog) return;
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof state.formDialogClose === "function") state.formDialogClose(true);
      else {
        dialogLayer.hidden = true;
        dialogLayer.textContent = "";
      }
    });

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
        // The key field lives in this panel now (the Settings engine section
        // was removed), so the consent dialog opens the configure dialog
        // rather than routing to another window.
        openDialog({
          title: fmt(t().addKeyTitle, { name: card.name }),
          body: fmt(t().addKeyBody, { name: card.name }),
          confirm: t().openSettings,
          cancel: t().installCancel,
          onConfirm: function () { openEngineConfig(card); },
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

    function adoptEngineConfigFromLoad(answer) {
      // The load answer carries the per-engine view; an older main process
      // omits it and the panel keeps the empty (never guessed) default.
      if (answer && answer.engineConfig && typeof answer.engineConfig === "object") {
        adoptEngineConfig(answer.engineConfig);
      }
    }

    // ── Per-engine configuration ───────────────────────────────────────────
    // The engine card is where the engine is equipped, so its key, base URL
    // and default model live in a dialog opened from the same card. This is
    // the Settings → Engine section moved here; the key stays write-only.
    // The Skills engine ids and the coding-agent registry ids are not the same
    // vocabulary: the CLI integrations are named after the tool, not the card.
    var AGENT_ENGINE_IDS = {
      codex: "codex",
      claude: "claude-code",
      gemini: "gemini-cli",
      qwen: "qwen-code",
    };

    // The backend's engineConfig map lists every keyed engine; that map is
    // the source of truth. The seeded map (`emptyEngineConfig`) keeps the full
    // keyed roster recognized before the first load lands.
    function isKeyedEngine(id) {
      return typeof id === "string" && !!state.engineConfig &&
        Object.prototype.hasOwnProperty.call(state.engineConfig, id);
    }

    function agentIntegrationId(engineId) {
      return Object.prototype.hasOwnProperty.call(AGENT_ENGINE_IDS, engineId)
        ? AGENT_ENGINE_IDS[engineId] : "";
    }

    /** True when `agentId` is one of the four registry agents the Skills
     *  screen equips as an engine. Those rows have their switches in the
     *  settings view; every other row is status-only for this screen. */
    function isEquippedEngineAgent(agentId) {
      for (var engineId in AGENT_ENGINE_IDS) {
        if (Object.prototype.hasOwnProperty.call(AGENT_ENGINE_IDS, engineId) &&
          AGENT_ENGINE_IDS[engineId] === agentId) return true;
      }
      return false;
    }

    function engineConfigFor(id) {
      var row = state.engineConfig && state.engineConfig[id];
      if (!row || typeof row !== "object") {
        return {
          keyConfigured: false,
          baseUrl: "",
          model: "",
          baseUrlSupported: BASE_URL_ENGINE_IDS[id] === true,
        };
      }
      return {
        keyConfigured: row.keyConfigured === true,
        baseUrl: row.baseUrl || "",
        model: row.model || "",
        baseUrlSupported: typeof row.baseUrlSupported === "boolean"
          ? row.baseUrlSupported
          : BASE_URL_ENGINE_IDS[id] === true,
      };
    }

    function adoptEngineConfig(raw) {
      var source = raw && typeof raw === "object" ? raw : {};
      for (var i = 0; i < KEYED_ENGINE_IDS.length; i += 1) {
        var id = KEYED_ENGINE_IDS[i];
        var row = source[id] && typeof source[id] === "object" ? source[id] : {};
        state.engineConfig[id] = {
          keyConfigured: row.keyConfigured === true,
          baseUrl: typeof row.baseUrl === "string" ? row.baseUrl.slice(0, 300) : "",
          model: typeof row.model === "string" ? row.model.slice(0, 120) : "",
          baseUrlSupported: typeof row.baseUrlSupported === "boolean"
            ? row.baseUrlSupported
            : BASE_URL_ENGINE_IDS[id] === true,
        };
      }
    }

    function wantsEngineConfig(card) {
      return !!card && card.kind === "engine" &&
        (isKeyedEngine(card.id) || !!agentIntegrationId(card.id));
    }

    // ── AIPA agent integration in the engine dialog ────────────────────────
    // The Settings window's Agents page is gone. The same switches now live
    // here, scoped to one engine, and write through the settingsPanelAPI
    // bridge (preload-pet-settings.js). A stale preload without that bridge
    // paints one quiet line instead of throwing.
    function agentBridge() {
      var bridge = typeof window !== "undefined" ? window.settingsPanelAPI : null;
      if (!bridge || typeof bridge.listAgents !== "function" ||
        typeof bridge.command !== "function") {
        return null;
      }
      return bridge;
    }

    function agentRowById(list, id) {
      if (!Array.isArray(list)) return null;
      for (var i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].id === id) return list[i];
      }
      return null;
    }

    function agentDetectionById(result, id) {
      if (!result || !Array.isArray(result.agents)) return null;
      for (var i = 0; i < result.agents.length; i += 1) {
        if (result.agents[i] && result.agents[i].agentId === id) return result.agents[i];
      }
      return null;
    }

    function agentInstalled(meta, detection) {
      if (meta && typeof meta.integrationInstalled === "boolean") {
        return meta.integrationInstalled;
      }
      if (detection && detection.clawdIntegration &&
        typeof detection.clawdIntegration.detected === "boolean") {
        return detection.clawdIntegration.detected;
      }
      return null;
    }

    function agentStatusText(meta, detection, health, copy) {
      var installed = agentInstalled(meta, detection);
      var parts = [
        installed === true ? copy.agentConnected
          : installed === false ? copy.agentNotConnected : copy.agentUnknown,
      ];
      if (detection && detection.detectedInstalled === true) parts.push(copy.agentCliFound);
      else if (detection && detection.detectedInstalled === false) parts.push(copy.agentCliMissing);
      var version = (meta && meta.version) || (detection && detection.version) || "";
      if (version) parts.push("v" + version);
      if (health) {
        parts.push(health.available === true && health.healthy === true
          ? copy.agentHooksHealthy
          : health.available === true && health.healthy === false
            ? copy.agentHooksAttention
            : copy.agentHooksUnknown);
      }
      return parts.join(" · ");
    }

    function setAgentStatus(statusEl, text, kind) {
      statusEl.textContent = "";
      statusEl.classList.remove("is-warn", "is-quiet");
      if (kind) statusEl.classList.add(kind);
      var span = makeEl("span", "agent-status-text");
      span.textContent = text;
      statusEl.appendChild(span);
    }

    function paintAgentStatus(statusEl, copy, meta, detection, health, onRecheck) {
      statusEl.textContent = "";
      statusEl.classList.remove("is-warn", "is-quiet");
      var text = makeEl("span", "agent-status-text");
      text.textContent = agentStatusText(meta, detection, health, copy);
      statusEl.appendChild(text);
      if (health && health.available === true && health.healthy === false) {
        statusEl.classList.add("is-warn");
      }
      var recheck = makeEl("button", "agent-link");
      recheck.type = "button";
      recheck.textContent = copy.agentRecheck;
      recheck.addEventListener("click", function (event) {
        event.preventDefault();
        onRecheck();
      });
      statusEl.appendChild(recheck);
    }

    function agentTextRow(labelText, descText) {
      var row = makeEl("div", "agent-row");
      var text = makeEl("div", "agent-row-text");
      var label = makeEl("span", "agent-row-label");
      label.textContent = labelText;
      text.appendChild(label);
      if (descText) {
        var desc = makeEl("span", "agent-row-desc");
        desc.textContent = descText;
        text.appendChild(desc);
      }
      row.appendChild(text);
      return { row: row, text: text };
    }

    function agentSwitchRow(rowsEl, copy, options) {
      var made = agentTextRow(options.label, options.desc);
      var button = makeEl("button", "switch");
      button.type = "button";
      button.setAttribute("role", "switch");
      var checked = options.checked === true;
      var track = makeEl("span", "switch-track");
      track.setAttribute("aria-hidden", "true");
      track.appendChild(makeEl("span", "switch-knob"));
      var word = makeEl("span", "switch-text");
      word.setAttribute("aria-hidden", "true");
      button.appendChild(track);
      button.appendChild(word);
      function sync() {
        button.setAttribute("aria-checked", checked ? "true" : "false");
        word.textContent = checked ? copy.agentOn : copy.agentOff;
        button.disabled = options.disabled === true;
      }
      sync();
      button.addEventListener("click", function (event) {
        event.preventDefault();
        if (button.disabled) return;
        var next = !checked;
        button.disabled = true;
        Promise.resolve(options.onToggle(next)).then(function (ok) {
          if (!ok) sync();
        });
      });
      made.row.appendChild(button);
      rowsEl.appendChild(made.row);
      return made;
    }

    function agentSegmentedRow(rowsEl, options) {
      var made = agentTextRow(options.label, options.desc);
      var group = makeEl("div", "segmented agent-seg");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", options.label);
      var buttons = [];
      for (var i = 0; i < options.options.length; i += 1) {
        (function (option) {
          var active = options.value === option.id;
          var button = makeEl("button", "seg" + (active ? " is-active" : ""));
          button.type = "button";
          button.textContent = option.label;
          button.setAttribute("aria-pressed", active ? "true" : "false");
          button.addEventListener("click", function (event) {
            event.preventDefault();
            if (button.disabled || options.value === option.id) return;
            for (var j = 0; j < buttons.length; j += 1) buttons[j].disabled = true;
            Promise.resolve(options.onPick(option.id)).then(function (ok) {
              if (ok) return;
              for (var k = 0; k < buttons.length; k += 1) buttons[k].disabled = false;
            });
          });
          buttons.push(button);
          group.appendChild(button);
        })(options.options[i]);
      }
      made.row.appendChild(group);
      rowsEl.appendChild(made.row);
      return made;
    }

    function agentActionRow(rowsEl, options) {
      var made = agentTextRow(options.label, options.desc);
      var actions = makeEl("div", "agent-actions");
      var button = makeEl("button", "agent-action" + (options.danger ? " is-danger" : ""));
      button.type = "button";
      button.textContent = options.action;
      button.addEventListener("click", function (event) {
        event.preventDefault();
        if (button.disabled) return;
        options.onRun(button, made, actions);
      });
      actions.appendChild(button);
      made.row.appendChild(actions);
      rowsEl.appendChild(made.row);
      return { row: made.row, actions: actions, button: button };
    }

    function runAgentWrite(api, action, payload, copy, statusEl) {
      return Promise.resolve().then(function () {
        return api.command(action, payload);
      }).then(function (result) {
        if (result && result.status === "ok") return true;
        setAgentStatus(statusEl, copy.agentWriteFailed +
          (result && result.message ? " · " + result.message : ""), "is-warn");
        return false;
      }, function (err) {
        setAgentStatus(statusEl, copy.agentWriteFailed +
          (err && err.message ? " · " + err.message : ""), "is-warn");
        return false;
      });
    }

    // ── Agent card body: the old Agents page, inside the engine dialog ──────
    // One labelled column per group, in the old page's order. Every group is
    // painted for every engine; a group with no control for this engine says
    // so in one quiet line rather than disappearing, so the dialog never looks
    // like a setting was dropped.
    // The Discover view lists the whole registry via `listAllAgents`; the four
    // ids `AGENT_ENGINE_IDS` above still decide which cards the screen equips.

    function agentGroup(rowsEl, title) {
      var group = makeEl("div", "agent-group");
      var heading = makeEl("div", "agent-group-title");
      heading.textContent = title;
      group.appendChild(heading);
      var body = makeEl("div", "agent-group-rows");
      group.appendChild(body);
      rowsEl.appendChild(group);
      return body;
    }

    function agentQuiet(rowsEl, text) {
      var line = makeEl("p", "agent-quiet");
      line.textContent = text;
      rowsEl.appendChild(line);
      return line;
    }

    function agentTag(rowsEl, label, text) {
      var row = agentTextRow(label, text).row;
      row.classList.add("agent-tag-row");
      rowsEl.appendChild(row);
      return row;
    }

    function agentInfoRow(ctx, rowsEl, label, value) {
      if (!value) return null;
      var made = agentTextRow(label, value);
      made.row.classList.add("agent-info-row");
      made.text.classList.add("agent-info-text");
      var actions = makeEl("div", "agent-actions");
      var copyButton = makeEl("button", "agent-action agent-copy");
      copyButton.type = "button";
      copyButton.textContent = ctx.copy.agentCopy;
      copyButton.setAttribute("aria-label", ctx.copy.agentCopy + ": " + label);
      copyButton.addEventListener("click", function (event) {
        event.preventDefault();
        agentCopyText(ctx, value);
      });
      actions.appendChild(copyButton);
      made.row.appendChild(actions);
      rowsEl.appendChild(made.row);
      return made.row;
    }

    function agentCopyText(ctx, value) {
      var text = typeof value === "string" ? value : "";
      if (!text) return;
      function fallback() {
        if (ctx.api && typeof ctx.api.copyText === "function") {
          Promise.resolve(ctx.api.copyText(text)).then(function (result) {
            showStatus(result && result.ok ? ctx.copy.agentCopied : ctx.copy.agentWriteFailed,
              !(result && result.ok));
          });
          return;
        }
        showStatus(ctx.copy.agentWriteFailed, true);
      }
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          Promise.resolve(navigator.clipboard.writeText(text)).then(function () {
            showStatus(ctx.copy.agentCopied, false);
          }, fallback);
          return;
        }
      } catch (err) { /* fall through to the main-process clipboard */ }
      fallback();
    }

    function agentHooksManagedRow(ctx, rowsEl, write) {
      agentSwitchRow(rowsEl, ctx.copy, {
        label: ctx.copy.agentHooksManaged,
        desc: ctx.copy.agentHooksManagedDesc,
        checked: ctx.meta.hooksManagedAutomatically !== false,
        onToggle: function (next) {
          if (next) {
            ctx.hooksOffPending = false;
            return write("manageClaudeHooksAutomatically",
              { agentId: ctx.agentId, value: true }).then(function (ok) {
              if (ok) { ctx.meta.hooksManagedAutomatically = true; ctx.render(); }
              return ok;
            });
          }
          // Turning management off has two outcomes on the old page: keep the
          // installed hooks, or remove them now. Ask here, in the plate.
          ctx.hooksOffPending = true;
          ctx.render();
          return Promise.resolve(false);
        },
      });
      if (!ctx.hooksOffPending) return;
      var row = makeEl("div", "agent-row agent-confirm-row");
      var text = makeEl("div", "agent-row-text");
      var label = makeEl("span", "agent-row-label");
      label.textContent = ctx.copy.agentHooksOffTitle;
      var desc = makeEl("span", "agent-row-desc");
      desc.textContent = ctx.copy.agentHooksOffDesc;
      text.appendChild(label);
      text.appendChild(desc);
      row.appendChild(text);
      var actions = makeEl("div", "agent-actions");
      var disableOnly = makeEl("button", "agent-action");
      disableOnly.type = "button";
      disableOnly.textContent = ctx.copy.agentHooksOffDisableOnly;
      var remove = makeEl("button", "agent-action is-danger");
      remove.type = "button";
      remove.textContent = ctx.copy.agentHooksOffRemove;
      var cancel = makeEl("button", "agent-action");
      cancel.type = "button";
      cancel.textContent = ctx.copy.configCancel;
      disableOnly.addEventListener("click", function (event) {
        event.preventDefault();
        disableOnly.disabled = true;
        remove.disabled = true;
        write("manageClaudeHooksAutomatically", { agentId: ctx.agentId, value: false })
          .then(function (ok) {
            if (!ok) { disableOnly.disabled = false; remove.disabled = false; return; }
            ctx.hooksOffPending = false;
            ctx.meta.hooksManagedAutomatically = false;
            ctx.render();
          });
      });
      remove.addEventListener("click", function (event) {
        event.preventDefault();
        disableOnly.disabled = true;
        remove.disabled = true;
        write("uninstallClaudeHooks", { agentId: ctx.agentId }).then(function (ok) {
          if (!ok) { disableOnly.disabled = false; remove.disabled = false; return; }
          ctx.hooksOffPending = false;
          ctx.meta.hooksManagedAutomatically = false;
          showStatus(ctx.copy.agentHooksRemoved, false);
          ctx.reload();
        });
      });
      cancel.addEventListener("click", function (event) {
        event.preventDefault();
        ctx.hooksOffPending = false;
        ctx.render();
      });
      actions.appendChild(disableOnly);
      actions.appendChild(remove);
      actions.appendChild(cancel);
      row.appendChild(actions);
      rowsEl.appendChild(row);
    }

    function agentClaudeConfigRows(ctx, rowsEl) {
      var copy = ctx.copy;
      var dirs = Array.isArray(ctx.configDirs) ? ctx.configDirs : [];
      var header = agentTextRow(copy.agentConfigDirs, copy.agentConfigDirsDesc).row;
      var headerActions = makeEl("div", "agent-actions");
      var add = makeEl("button", "agent-action");
      add.type = "button";
      add.textContent = copy.agentConfigDirAdd;
      add.disabled = ctx.configDirsPending === true;
      add.addEventListener("click", function (event) {
        event.preventDefault();
        if (add.disabled || typeof ctx.api.pickClaudeConfigDir !== "function") return;
        add.disabled = true;
        Promise.resolve(ctx.api.pickClaudeConfigDir()).then(function (picked) {
          if (!picked || picked.status === "cancel") { add.disabled = false; return null; }
          if (picked.status !== "ok" || !picked.path) {
            add.disabled = false;
            showStatus(copy.agentWriteFailed + (picked && picked.message ? " · " + picked.message : ""), true);
            return null;
          }
          return runAgentWrite(ctx.api, "addClaudeConfigDir", { dir: picked.path },
            copy, ctx.statusEl).then(function (ok) {
            if (!ok) { add.disabled = false; return; }
            ctx.reload();
          });
        }).catch(function () {
          add.disabled = false;
          showStatus(copy.agentWriteFailed, true);
        });
      });
      headerActions.appendChild(add);
      header.appendChild(headerActions);
      rowsEl.appendChild(header);
      if (ctx.configDirsPending === true) {
        agentQuiet(rowsEl, copy.agentConfigDirsLoading);
        return;
      }
      if (!dirs.length) {
        agentQuiet(rowsEl, copy.agentConfigDirsEmpty);
        return;
      }
      for (var i = 0; i < dirs.length; i += 1) {
        (function (entry) {
          var notes = [];
          if (entry.primary) notes.push(copy.agentConfigDirPrimary);
          if (entry.exists === false) notes.push(copy.agentConfigDirMissing);
          var row = agentTextRow(entry.dir, notes.join(" · ")).row;
          row.classList.add("agent-config-dir-row");
          var textEl = row.querySelector(".agent-row-text");
          if (textEl) textEl.classList.add("agent-info-text");
          var actions = makeEl("div", "agent-actions");
          var labelInput = makeEl("input", "agent-input agent-config-dir-label");
          labelInput.type = "text";
          labelInput.maxLength = 24;
          labelInput.value = entry.label || "";
          labelInput.placeholder = copy.agentConfigDirLabelPlaceholder;
          labelInput.setAttribute("aria-label",
            copy.agentConfigDirLabelAria.replace("{dir}", entry.dir));
          labelInput.addEventListener("click", function (event) { event.stopPropagation(); });
          labelInput.addEventListener("change", function () {
            if (labelInput.disabled) return;
            labelInput.disabled = true;
            runAgentWrite(ctx.api, "setClaudeConfigDirLabel",
              { dir: entry.dir, label: labelInput.value }, copy, ctx.statusEl
            ).then(function (ok) {
              if (ok) ctx.reload();
              else labelInput.disabled = false;
            });
          });
          actions.appendChild(labelInput);
          if (!entry.primary) {
            var remove = makeEl("button", "agent-action is-danger");
            remove.type = "button";
            remove.textContent = copy.agentConfigDirRemove;
            remove.addEventListener("click", function (event) {
              event.preventDefault();
              if (remove.disabled) return;
              remove.disabled = true;
              runAgentWrite(ctx.api, "removeClaudeConfigDir", { dir: entry.dir },
                copy, ctx.statusEl).then(function (ok) {
                if (ok) ctx.reload();
                else remove.disabled = false;
              });
            });
            actions.appendChild(remove);
          }
          row.appendChild(actions);
          rowsEl.appendChild(row);
        })(dirs[i]);
      }
    }

    function renderAgentSettings(ctx) {
      var copy = ctx.copy;
      var meta = ctx.meta;
      var detection = ctx.detection;
      var caps = meta.capabilities && typeof meta.capabilities === "object" ? meta.capabilities : {};
      var agentId = ctx.agentId;
      var enabled = meta.enabled !== false;
      var installed = agentInstalled(meta, detection);

      function write(action, payload) {
        return runAgentWrite(ctx.api, action, payload, copy, ctx.statusEl);
      }
      function setFlag(flag, next) {
        return write("setAgentFlag", { agentId: agentId, flag: flag, value: next })
          .then(function (ok) {
            if (ok) { meta[flag] = next; ctx.render(); }
            return ok;
          });
      }
      function setPref(key, next) {
        return write("setAgentPref", { agentId: agentId, key: key, value: next })
          .then(function (ok) {
            if (ok) { meta[key] = next; ctx.render(); }
            return ok;
          });
      }
      function setPermissionMode(mode) {
        return write("setAgentPermissionMode", { agentId: agentId, mode: mode })
          .then(function (ok) {
            if (ok) { meta.permissionMode = mode; ctx.render(); }
            return ok;
          });
      }

      ctx.rowsEl.textContent = "";

      // The old card header's master switch stays at the top, above the groups.
      agentSwitchRow(ctx.rowsEl, copy, {
        label: copy.agentEnable,
        desc: copy.agentEnableDesc,
        checked: enabled,
        onToggle: function (next) { return setFlag("enabled", next); },
      });

      // ── APPROVALS ─────────────────────────────────────────────────────────
      var approvals = agentGroup(ctx.rowsEl, copy.agentGroupApprovals);
      var approvalRows = 0;
      if (caps.permissionApproval || caps.interactiveBubble || caps.approvalReminder) {
        approvalRows += 1;
        agentSwitchRow(approvals, copy, {
          label: copy.agentPermissions,
          desc: copy.agentPermissionsDesc,
          checked: meta.permissionsEnabled !== false,
          disabled: !enabled,
          onToggle: function (next) { return setFlag("permissionsEnabled", next); },
        });
        // #451: only Claude Code marks subagent-origin requests.
        if (agentId === "claude-code") {
          approvalRows += 1;
          agentSwitchRow(approvals, copy, {
            label: copy.agentSubagentPermissions,
            desc: copy.agentSubagentPermissionsDesc,
            checked: meta.subagentPermissionsEnabled !== false,
            disabled: !enabled || meta.permissionsEnabled === false,
            onToggle: function (next) { return setFlag("subagentPermissionsEnabled", next); },
          });
        }
      }
      if (agentId === "codex") {
        approvalRows += 1;
        agentSegmentedRow(approvals, {
          label: copy.agentApprovalRouting,
          desc: copy.agentApprovalRoutingDesc,
          value: meta.permissionMode === "intercept" ? "intercept" : "auto",
          options: [
            { id: "auto", label: copy.agentRoutingAuto },
            { id: "intercept", label: copy.agentRoutingIntercept },
          ],
          onPick: function (mode) { return setPermissionMode(mode); },
        });
        approvalRows += 1;
        agentSwitchRow(approvals, copy, {
          label: copy.agentNativeSound,
          desc: copy.agentNativeSoundDesc,
          checked: meta.nativeNotificationSoundEnabled === true,
          disabled: !enabled || meta.permissionMode === "intercept",
          onToggle: function (next) { return setFlag("nativeNotificationSoundEnabled", next); },
        });
      }
      if (!approvalRows) agentQuiet(approvals, copy.agentGroupNone);

      // ── ALERTS ────────────────────────────────────────────────────────────
      var alerts = agentGroup(ctx.rowsEl, copy.agentGroupAlerts);
      if (caps.notificationHook) {
        agentSwitchRow(alerts, copy, {
          label: copy.agentIdleAlerts,
          desc: copy.agentIdleAlertsDesc,
          checked: meta.notificationHookEnabled !== false,
          disabled: !enabled,
          onToggle: function (next) { return setFlag("notificationHookEnabled", next); },
        });
      } else {
        agentQuiet(alerts, copy.agentGroupNone);
      }

      // ── CONNECTION ────────────────────────────────────────────────────────
      var connection = agentGroup(ctx.rowsEl, copy.agentGroupConnection);
      var connectionRows = 0;
      if (agentId === "claude-code") {
        connectionRows += 1;
        agentHooksManagedRow(ctx, connection, write);
        connectionRows += 1;
        agentSwitchRow(connection, copy, {
          label: copy.agentStartWithClaude,
          desc: meta.hooksManagedAutomatically === false
            ? copy.agentStartWithClaudeDisabledDesc : copy.agentStartWithClaudeDesc,
          checked: meta.autoStartWithClaude === true,
          disabled: meta.hooksManagedAutomatically === false,
          onToggle: function (next) { return setPref("autoStartWithClaude", next); },
        });
        connectionRows += 1;
        agentClaudeConfigRows(ctx, connection);
      }
      if (agentId === "codex") {
        connectionRows += 1;
        agentSwitchRow(connection, copy, {
          label: copy.agentStartWithCodex,
          desc: copy.agentStartWithCodexDesc,
          checked: meta.autoStartWithCodex === true,
          onToggle: function (next) { return setPref("autoStartWithCodex", next); },
        });
        connectionRows += 1;
        agentSwitchRow(connection, copy, {
          label: copy.agentCodexHookNotify,
          desc: copy.agentCodexHookNotifyDesc,
          checked: meta.codexHookHealthNotifyEnabled !== false,
          onToggle: function (next) { return setPref("codexHookHealthNotifyEnabled", next); },
        });
      }
      if (!connectionRows) agentQuiet(connection, copy.agentGroupNone);

      // ── WSL ───────────────────────────────────────────────────────────────
      var wsl = agentGroup(ctx.rowsEl, copy.agentGroupWsl);
      var wslSupported = !!(detection && detection.wslSupported);
      if (!wslSupported) {
        agentQuiet(wsl, copy.agentWslOnlyWindows);
      } else {
        agentActionRow(wsl, {
          label: copy.agentWslTitle,
          desc: copy.agentWslDesc,
          action: copy.agentWslScan,
          onRun: function (button) {
            if (typeof ctx.api.scanWsl !== "function") return;
            button.disabled = true;
            button.textContent = copy.agentWslScanning;
            showStatus(copy.agentWslScanning, false);
            Promise.resolve(ctx.api.scanWsl()).then(function (result) {
              if (result && result.ok !== true) {
                button.disabled = false;
                button.textContent = copy.agentWslScan;
                setAgentStatus(ctx.statusEl, copy.agentWriteFailed +
                  (result && result.error ? " · " + result.error : ""), "is-warn");
                return;
              }
              ctx.reload();
            }).catch(function () {
              button.disabled = false;
              button.textContent = copy.agentWslScan;
              setAgentStatus(ctx.statusEl, copy.agentWriteFailed, "is-warn");
            });
          },
        });
        if (detection.wslPending) agentQuiet(wsl, copy.agentWslScanning);
        var instances = [];
        var wslRows = detection && Array.isArray(detection.wslAgents) ? detection.wslAgents : [];
        for (var w = 0; w < wslRows.length; w += 1) {
          if (wslRows[w] && wslRows[w].agentId === agentId && wslRows[w].detectedInstalled === true) {
            instances.push(wslRows[w]);
          }
        }
        if (!instances.length) agentQuiet(wsl, copy.agentWslNone);
        for (var wi = 0; wi < instances.length; wi += 1) {
          (function (entry) {
            var notes = [entry.parentDir || ""];
            if (entry.hooksDeployed) notes.push(copy.agentWslDeployed);
            var row = agentTextRow("WSL: " + entry.distro, notes.filter(Boolean).join(" · ")).row;
            var actions = makeEl("div", "agent-actions");
            var pair = makeEl("button", "agent-action");
            pair.type = "button";
            pair.textContent = copy.agentWslPair;
            pair.addEventListener("click", function (event) {
              event.preventDefault();
              if (pair.disabled) return;
              pair.disabled = true;
              runAgentWrite(ctx.api, "deployToWsl", { agentId: agentId, distro: entry.distro },
                copy, ctx.statusEl).then(function (ok) {
                if (ok) {
                  showStatus(copy.agentWslPaired, false);
                  ctx.reload();
                } else {
                  pair.disabled = false;
                }
              });
            });
            actions.appendChild(pair);
            var canUnpair = entry.integrationFilesPresent === true
              || (entry.integrationFilesPresent === null && entry.hooksFilesPresent === true);
            if (canUnpair) {
              var unpair = makeEl("button", "agent-action");
              unpair.type = "button";
              unpair.textContent = copy.agentWslUnpair;
              unpair.addEventListener("click", function (event) {
                event.preventDefault();
                if (unpair.disabled) return;
                unpair.disabled = true;
                runAgentWrite(ctx.api, "removeFromWsl", { agentId: agentId, distro: entry.distro },
                  copy, ctx.statusEl).then(function (ok) {
                  if (ok) {
                    showStatus(copy.agentWslUnpaired, false);
                    ctx.reload();
                  } else {
                    unpair.disabled = false;
                  }
                });
              });
              actions.appendChild(unpair);
            }
            row.appendChild(actions);
            wsl.appendChild(row);
          })(instances[wi]);
        }
      }

      // ── QUOTA ─────────────────────────────────────────────────────────────
      var quota = agentGroup(ctx.rowsEl, copy.agentGroupQuota);
      if (agentId === "claude-code") {
        // Collection belongs to the provider, not to the ring that draws it.
        agentSwitchRow(quota, copy, {
          label: copy.agentClaudeQuota,
          desc: copy.agentClaudeQuotaDesc,
          checked: meta.claudeQuotaCollectionEnabled === true,
          onToggle: function (next) { return setPref("claudeQuotaCollectionEnabled", next); },
        });
      } else {
        agentQuiet(quota, copy.agentGroupNone);
      }

      // ── ADVANCED ──────────────────────────────────────────────────────────
      var advanced = agentGroup(ctx.rowsEl, copy.agentGroupAdvanced);
      if (agentId === "codex") {
        // The same mode as the routing control above; the old page exposed both
        // readings, so both stay and always agree.
        agentSwitchRow(advanced, copy, {
          label: copy.agentInterceptApprovals,
          desc: copy.agentInterceptApprovalsDesc,
          checked: meta.permissionMode === "intercept",
          onToggle: function (next) {
            return setPermissionMode(next ? "intercept" : "auto");
          },
        });
      } else {
        agentQuiet(advanced, copy.agentGroupNone);
      }

      // ── INFO ──────────────────────────────────────────────────────────────
      var info = agentGroup(ctx.rowsEl, copy.agentGroupInfo);
      var detected = detection || {};
      agentInfoRow(ctx, info, copy.agentInfoEngine, ctx.engineId);
      agentInfoRow(ctx, info, copy.agentInfoId, agentId);
      agentInfoRow(ctx, info, copy.agentInfoEventSource, meta.eventSource || "");
      var version = meta.version || detected.version || "";
      if (version) agentInfoRow(ctx, info, copy.agentInfoVersion, version);
      if (detected.configPath) agentInfoRow(ctx, info, copy.agentInfoConfigPath, detected.configPath);
      if (Array.isArray(detected.executablePaths) && detected.executablePaths.length) {
        agentInfoRow(ctx, info, copy.agentInfoExecutable, detected.executablePaths[0]);
      }
      var healthText = !ctx.health || ctx.health.available !== true || ctx.health.healthy === null
        ? copy.agentHooksUnknown
        : ctx.health.healthy ? copy.agentHooksHealthy : copy.agentHooksAttention;
      agentTag(info, copy.agentInfoHookHealth, healthText);
      if (detected.detail) agentQuiet(info, detected.detail);

      // ── DISCONNECT ────────────────────────────────────────────────────────
      if (installed === true) {
        agentActionRow(ctx.rowsEl, {
          label: copy.agentUninstall,
          desc: copy.agentUninstallDesc,
          action: copy.agentUninstall,
          danger: true,
          onRun: function (button, made, actions) {
            // The same two-step confirmation the old tab used. It stays inside
            // the plate instead of replacing it with a second dialog.
            button.disabled = true;
            var confirmText = makeEl("span", "agent-confirm-text");
            confirmText.textContent = copy.agentUninstallConfirm;
            made.text.appendChild(confirmText);
            actions.textContent = "";
            var yes = makeEl("button", "agent-action is-danger");
            yes.type = "button";
            yes.textContent = copy.agentUninstall;
            var no = makeEl("button", "agent-action");
            no.type = "button";
            no.textContent = copy.configCancel;
            yes.addEventListener("click", function (event) {
              event.preventDefault();
              yes.disabled = true;
              no.disabled = true;
              runAgentWrite(ctx.api, "uninstallAgentIntegration",
                { agentId: agentId }, copy, ctx.statusEl
              ).then(function (ok) {
                if (!ok) { yes.disabled = false; no.disabled = false; return; }
                showStatus(copy.agentUninstalled, false);
                ctx.reload();
              });
            });
            no.addEventListener("click", function (event) {
              event.preventDefault();
              ctx.reload();
            });
            actions.appendChild(yes);
            actions.appendChild(no);
          },
        });
      } else if (installed === false) {
        agentActionRow(ctx.rowsEl, {
          label: copy.agentInstall,
          desc: copy.agentInstallDesc,
          action: copy.agentInstall,
          onRun: function (button) {
            button.disabled = true;
            runAgentWrite(ctx.api, "installAgentIntegration", { agentId: agentId },
              copy, ctx.statusEl).then(function (ok) {
              if (!ok) { button.disabled = false; return; }
              showStatus(copy.agentInstalled, false);
              ctx.reload();
            });
          },
        });
      }

      var hint = makeEl("p", "agent-hint");
      hint.textContent = copy.agentMoreHint;
      ctx.rowsEl.appendChild(hint);
    }

    // ── Provider usage (old Agents page's Kimi / DeepSeek cards) ────────────
    // Both cards gate collection on their own agent entry, so they are shown
    // beside the integrations rather than pretending to be one. A status read
    // happens when the Discover view paints; every other request starts from a
    // click. Keys are write-only: nothing here ever renders one back.
    var USAGE_PROVIDERS = [
      {
        key: "kimi",
        title: "kimiUsageTitle",
        desc: "kimiUsageDesc",
        placeholder: "kimiUsagePlaceholder",
        consoleLabel: "kimiUsageConsole",
        consoleUrl: "https://www.kimi.com/code/console",
        agentLabel: "kimiUsageAgent",
        refreshing: "kimiUsageRefreshing",
        statusMethod: "getKimiQuotaStatus",
        connectMethod: "connectKimiQuota",
        reconnectMethod: "reconnectKimiQuota",
        disconnectMethod: "disconnectKimiQuota",
        forgetMethod: "forgetKimiQuotaCredential",
        text: kimiUsageStatusText,
      },
      {
        key: "deepseek",
        title: "deepseekUsageTitle",
        desc: "deepseekUsageDesc",
        placeholder: "deepseekUsagePlaceholder",
        consoleLabel: "deepseekUsageConsole",
        consoleUrl: "https://platform.deepseek.com/api_keys",
        agentLabel: "deepseekUsageAgent",
        refreshing: "deepseekUsageRefreshing",
        statusMethod: "getDeepseekBalanceStatus",
        connectMethod: "connectDeepseekBalance",
        reconnectMethod: "reconnectDeepseekBalance",
        disconnectMethod: "disconnectDeepseekBalance",
        forgetMethod: "forgetDeepseekBalanceCredential",
        text: deepseekUsageStatusText,
      },
    ];

    function isFiniteNumber(value) {
      return typeof value === "number" && isFinite(value);
    }

    // The old page's state-name map, provider by provider. An unknown state
    // and a bridge-level failure both land on the same "Status unavailable:
    // {reason}" line, so a runtime that is not there never looks connected.
    // Nothing here reads a key: the status answers carry presence booleans only.
    function kimiUsageStatusText(copy, status) {
      if (!status || typeof status !== "object") return copy.agentUsageLoading;
      var state = typeof status.state === "string" ? status.state : "";
      if (state === "unconfigured") return copy.kimiUsageUnconfigured;
      if (state === "configured-disabled") return copy.kimiUsageConfiguredDisabled;
      if (state === "agent-disabled") return copy.kimiUsageAgentDisabled;
      if (state === "secure-storage-unavailable" || state === "credential-unreadable") {
        return copy.kimiUsageStorageUnavailable;
      }
      if (state === "refreshing") return copy.kimiUsageRefreshing;
      if (state === "fresh") {
        return isFiniteNumber(status.lastQuotaCapturedAt)
          ? fmt(copy.kimiUsageFresh, { time: new Date(status.lastQuotaCapturedAt).toLocaleString() })
          : copy.kimiUsageReady;
      }
      if (state === "ready") return copy.kimiUsageReady;
      var reason = typeof status.reason === "string" && status.reason ? status.reason : state;
      return fmt(copy.kimiUsageError, { reason: reason || "runtime-unavailable" });
    }

    function deepseekUsageStatusText(copy, status) {
      if (!status || typeof status !== "object") return copy.agentUsageLoading;
      var state = typeof status.state === "string" ? status.state : "";
      if (state === "unconfigured") return copy.deepseekUsageUnconfigured;
      if (state === "configured-disabled") return copy.deepseekUsageConfiguredDisabled;
      if (state === "agent-disabled") return copy.deepseekUsageAgentDisabled;
      if (state === "credential-rejected") return copy.deepseekUsageRejected;
      if (state === "secure-storage-unavailable" || state === "credential-unreadable") {
        return copy.deepseekUsageStorageUnavailable;
      }
      if (state === "rate-limited") return copy.deepseekUsageRateLimited;
      if (state === "payment-required") return copy.deepseekUsagePaymentRequired;
      if (state === "timeout") return copy.deepseekUsageTimeout;
      if (state === "network-error") return copy.deepseekUsageNetworkError;
      if (state === "server-error") return copy.deepseekUsageServerError;
      if (state === "malformed-response" || state === "response-too-large") {
        return copy.deepseekUsageMalformed;
      }
      if (state === "http-error") return copy.deepseekUsageHttpError;
      if (state === "refreshing") return copy.deepseekUsageRefreshing;
      if (state === "fresh") {
        return isFiniteNumber(status.lastQuotaCapturedAt)
          ? fmt(copy.deepseekUsageFresh, { time: new Date(status.lastQuotaCapturedAt).toLocaleString() })
          : copy.deepseekUsageReady;
      }
      if (state === "ready") return copy.deepseekUsageReady;
      if (state === "paused") return copy.deepseekUsagePaused;
      var reason = typeof status.reason === "string" && status.reason ? status.reason : state;
      return fmt(copy.deepseekUsageError, { reason: reason || "runtime-unavailable" });
    }

    function usageBridge(api) {
      for (var i = 0; i < USAGE_PROVIDERS.length; i += 1) {
        var spec = USAGE_PROVIDERS[i];
        var methods = [spec.statusMethod, spec.connectMethod, spec.reconnectMethod,
          spec.disconnectMethod, spec.forgetMethod];
        for (var j = 0; j < methods.length; j += 1) {
          if (!api || typeof api[methods[j]] !== "function") return false;
        }
      }
      return true;
    }

    function usageEntry(ctx, key) {
      if (!ctx.usage || typeof ctx.usage !== "object") ctx.usage = {};
      if (!ctx.usage[key]) {
        ctx.usage[key] = {
          status: null,
          loaded: false,
          loading: false,
          busy: false,
          feedback: "",
          revision: 0,
        };
      }
      return ctx.usage[key];
    }

    // One status read per plate, and one more after an action. A read that
    // lands after a newer one (or after the dialog closed) is dropped, so a
    // stale answer can never repaint a newer state.
    function loadUsageStatus(ctx, spec, entry) {
      if (entry.loading || entry.loaded) return;
      var revision = entry.revision + 1;
      entry.revision = revision;
      entry.loading = true;
      Promise.resolve().then(function () {
        return ctx.api[spec.statusMethod]();
      }).catch(function () {
        return { status: "error", reason: "runtime-unavailable" };
      }).then(function (answer) {
        if (revision !== entry.revision || !ctx.section || !ctx.section.isConnected) return;
        entry.loading = false;
        entry.loaded = true;
        entry.status = answer && typeof answer === "object" ? answer
          : { status: "error", reason: "runtime-unavailable" };
        ctx.render();
      });
    }

    // An action is user-initiated only. Busy repaints the plate with its
    // controls disabled; the reload afterwards is the one status read that
    // belongs to this click. The key itself is never put into `feedback`.
    function runUsageAction(ctx, spec, entry, invoke, onSuccess) {
      if (entry.busy) return;
      entry.busy = true;
      entry.feedback = "";
      ctx.render();
      Promise.resolve().then(invoke).catch(function () {
        return { status: "error", reason: "runtime-unavailable" };
      }).then(function (result) {
        if (!ctx.section || !ctx.section.isConnected) return;
        entry.busy = false;
        if (result && result.status === "ok") {
          entry.feedback = "";
          // Clearing the live field before the repaint means the submitted
          // key is out of the DOM even if the runtime's answer is slow to be
          // followed by this card's own status read.
          if (typeof onSuccess === "function") onSuccess(result);
        } else {
          var reason = result && (result.reason || result.message)
            ? String(result.reason || result.message) : "runtime-unavailable";
          entry.feedback = spec.text(ctx.copy, { state: result && result.reason, reason: reason }) ||
            fmt(ctx.copy.agentUsageError, { reason: reason });
        }
        entry.loaded = false;
        ctx.render();
      });
    }

    function renderUsageProvider(ctx, rowsEl, spec) {
      var copy = ctx.copy;
      var entry = usageEntry(ctx, spec.key);
      var status = entry.status && typeof entry.status === "object" ? entry.status : null;
      var configured = !!(status && status.configured === true);
      var decryptable = !!(status && status.decryptable === true);
      var collectionEnabled = !!(status && status.collectionEnabled === true);
      var busy = entry.busy === true;

      // Header: provider name and its one-line description.
      var header = agentTextRow(copy[spec.title], copy[spec.desc]).row;
      header.classList.add("agent-usage-header");
      rowsEl.appendChild(header);

      // Status line. A bridge answer with no mapped state still says why,
      // rather than showing the last happy state.
      var statusRow = makeEl("div", "agent-row agent-usage-status-row");
      var statusText = makeEl("div", "agent-row-text");
      var statusLine = makeEl("span", "agent-row-desc agent-usage-status" +
        (entry.feedback ? " is-warn" : ""));
      statusLine.textContent = entry.feedback || (busy
        ? copy[spec.refreshing]
        : spec.text(copy, status));
      statusText.appendChild(statusLine);
      if (status && status.state === "agent-disabled") {
        var agentNote = makeEl("span", "agent-row-desc agent-usage-agent-note");
        agentNote.textContent = copy.agentUsageAgentDisabledNote + " · " + copy[spec.agentLabel];
        statusText.appendChild(agentNote);
      }
      statusRow.appendChild(statusText);
      rowsEl.appendChild(statusRow);

      // Key input + Connect / Replace. A validation miss never reaches the
      // bridge; once sent, the key is cleared immediately (see submitKey).
      var keyRow = makeEl("div", "agent-row agent-usage-key-row");
      var keyActions = makeEl("div", "agent-actions");
      var input = makeEl("input", "agent-input agent-usage-key-input");
      input.type = "password";
      input.autocomplete = "new-password";
      input.spellcheck = false;
      input.maxLength = 512;
      input.placeholder = copy[spec.placeholder];
      input.setAttribute("aria-label", copy[spec.placeholder]);
      input.disabled = busy || !status;
      var connect = makeEl("button", "agent-action agent-usage-connect");
      connect.type = "button";
      connect.textContent = configured ? copy.agentUsageReplace : copy.agentUsageConnect;
      connect.disabled = busy || !status;
      function submitKey() {
        if (busy || !status) return;
        var key = input.value.trim();
        if (!key) {
          entry.feedback = copy.agentUsageKeyRequired;
          statusLine.textContent = entry.feedback;
          statusLine.classList.add("is-warn");
          try { input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
          return;
        }
        // Validated first, then cleared the moment the key is handed to the
        // bridge: a submitted key is never left sitting in the DOM, and the
        // repaint afterwards starts from an empty field. This clears even when
        // the connect fails — the old page did the same.
        input.value = "";
        runUsageAction(ctx, spec, entry, function () {
          return ctx.api[spec.connectMethod](key);
        });
      }
      connect.addEventListener("click", function (event) {
        event.preventDefault();
        submitKey();
      });
      input.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" || event.repeat || event.isComposing) return;
        event.preventDefault();
        submitKey();
      });
      keyActions.appendChild(input);
      keyActions.appendChild(connect);
      keyRow.appendChild(keyActions);
      rowsEl.appendChild(keyRow);

      // Reconnect / Disconnect / Forget. Visibility follows the old card:
      // Reconnect once configured (disabled when the key cannot be read),
      // Disconnect while collection runs, Forget once configured but disabled
      // until disconnected.
      if (configured) {
        var actionRow = makeEl("div", "agent-row agent-usage-actions-row");
        var buttons = makeEl("div", "agent-actions");
        var reconnect = makeEl("button", "agent-action agent-usage-reconnect");
        reconnect.type = "button";
        reconnect.textContent = copy.agentUsageReconnect;
        reconnect.disabled = busy || !decryptable;
        reconnect.addEventListener("click", function (event) {
          event.preventDefault();
          runUsageAction(ctx, spec, entry, function () {
            return ctx.api[spec.reconnectMethod]();
          });
        });
        buttons.appendChild(reconnect);
        // Both old cards offered Disconnect only while collection was running;
        // it is hidden, not merely greyed, outside that state.
        if (collectionEnabled) {
          var disconnect = makeEl("button", "agent-action agent-usage-disconnect");
          disconnect.type = "button";
          disconnect.textContent = copy.agentUsageDisconnect;
          disconnect.disabled = busy;
          disconnect.addEventListener("click", function (event) {
            event.preventDefault();
            runUsageAction(ctx, spec, entry, function () {
              return ctx.api[spec.disconnectMethod]();
            });
          });
          buttons.appendChild(disconnect);
        }
        var forget = makeEl("button", "agent-action is-danger agent-usage-forget");
        forget.type = "button";
        forget.textContent = copy.agentUsageForget;
        forget.disabled = busy || collectionEnabled;
        forget.addEventListener("click", function (event) {
          event.preventDefault();
          if (forget.disabled || rowsEl.querySelector(".agent-usage-forget-confirm")) return;
          // Two-step confirmation inside the plate, never window.confirm.
          var confirmRow = makeEl("div", "agent-row agent-confirm-row agent-usage-forget-confirm");
          var confirmText = makeEl("div", "agent-row-text");
          var confirmLabel = makeEl("span", "agent-row-label");
          confirmLabel.textContent = copy.agentUsageForget;
          var confirmDesc = makeEl("span", "agent-row-desc");
          confirmDesc.textContent = copy.agentUsageForgetConfirm;
          confirmText.appendChild(confirmLabel);
          confirmText.appendChild(confirmDesc);
          confirmRow.appendChild(confirmText);
          var confirmActions = makeEl("div", "agent-actions");
          var yes = makeEl("button", "agent-action is-danger");
          yes.type = "button";
          yes.textContent = copy.agentUsageForget;
          var no = makeEl("button", "agent-action");
          no.type = "button";
          no.textContent = copy.configCancel;
          yes.addEventListener("click", function (yesEvent) {
            yesEvent.preventDefault();
            yes.disabled = true;
            no.disabled = true;
            runUsageAction(ctx, spec, entry, function () {
              return ctx.api[spec.forgetMethod]();
            });
          });
          no.addEventListener("click", function (noEvent) {
            noEvent.preventDefault();
            confirmRow.parentNode && confirmRow.parentNode.removeChild(confirmRow);
          });
          confirmActions.appendChild(yes);
          confirmActions.appendChild(no);
          confirmRow.appendChild(confirmActions);
          actionRow.parentNode.insertBefore(confirmRow, actionRow.nextSibling);
        });
        buttons.appendChild(forget);
        actionRow.appendChild(buttons);
        rowsEl.appendChild(actionRow);
      }

      // Security note and the provider console link, in one quiet row.
      var noteRow = makeEl("div", "agent-row agent-usage-note-row");
      var noteText = makeEl("div", "agent-row-text");
      var note = makeEl("span", "agent-row-desc agent-usage-security");
      note.textContent = copy.agentUsageSecurity;
      noteText.appendChild(note);
      noteRow.appendChild(noteText);
      if (typeof ctx.api.openExternal === "function") {
        var noteActions = makeEl("div", "agent-actions");
        var link = makeEl("button", "agent-link agent-usage-console");
        link.type = "button";
        link.textContent = copy[spec.consoleLabel];
        link.addEventListener("click", function (event) {
          event.preventDefault();
          Promise.resolve(ctx.api.openExternal(spec.consoleUrl)).then(function (answer) {
            if (answer && answer.ok === true) return;
            entry.feedback = copy.agentUsageLinkFailed;
            statusLine.textContent = entry.feedback;
            statusLine.classList.add("is-warn");
          }, function () {
            entry.feedback = copy.agentUsageLinkFailed;
            statusLine.textContent = entry.feedback;
            statusLine.classList.add("is-warn");
          });
        });
        noteActions.appendChild(link);
        noteRow.appendChild(noteActions);
      }
      rowsEl.appendChild(noteRow);

      // A busy repaint is not a reason to read status: the action's own
      // follow-up read is the one that belongs to that click.
      if (!entry.loaded && !entry.loading && !entry.busy) loadUsageStatus(ctx, spec, entry);
    }

    function renderAgentUsage(ctx, rowsEl) {
      var copy = ctx.copy;
      var group = agentGroup(rowsEl, copy.agentUsageTitle);
      // The whole group is one quiet line when the preload predates these
      // methods; there is nothing honest to offer until it is rebuilt.
      if (!usageBridge(ctx.api)) {
        agentQuiet(group, copy.agentUsageUnavailable);
        return;
      }
      agentQuiet(group, copy.agentUsageDesc);
      for (var i = 0; i < USAGE_PROVIDERS.length; i += 1) {
        renderUsageProvider(ctx, group, USAGE_PROVIDERS[i]);
      }
    }

    // The Discover half of the old page: the whole registry, grouped the way
    // the old Agents page grouped it (installed/detected first, the rest
    // below), with a small filter because the registry is too long to scan by eye.
    // Every row the Skills screen does not equip as an engine says what it is
    // (a hook / plugin / extension integration, status-only or with approvals)
    // via the `capabilities` and `eventSource` the bridge sends. The custom
    // discovery-path list and the usage providers follow, unchanged.
    function renderAgentDiscover(ctx) {
      var copy = ctx.copy;
      var api = ctx.api;
      var rowsEl = ctx.rowsEl;
      rowsEl.textContent = "";
      agentQuiet(rowsEl, copy.agentDiscoverDesc);

      var group = agentGroup(rowsEl, copy.agentDiscoverTitle);
      var all = Array.isArray(ctx.allAgents) ? ctx.allAgents : [];
      // Every row comes from this list; the bridge also refuses an unknown id
      // before IPC, so a stale id cannot be sent.
      var active = [];
      var rest = [];
      var detectedIds = [];
      var total = all.length;
      function rowState(meta) {
        var id = meta.id;
        var entry = agentDetectionById(ctx.detection, id);
        var installed = agentInstalled(meta, entry) === true;
        var found = !!(entry && entry.detectedInstalled === true);
        if (!installed && found) detectedIds.push(id);
        return { id: id, entry: entry, installed: installed, found: found };
      }
      // What a row is, for the agents this screen does not equip as an engine
      // (the four above keep their switches in the settings view). The note
      // names the integration's mechanism — hook, plugin, extension, log poll —
      // and whether it also carries approval prompts. Engine rows get no note;
      // the headings above the list already scope them.
      function integrationNote(meta) {
        var caps = meta && meta.capabilities && typeof meta.capabilities === "object"
          ? meta.capabilities : {};
        var approvals = !!(caps.permissionApproval || caps.interactiveBubble || caps.approvalReminder);
        var source = typeof meta.eventSource === "string" ? meta.eventSource : "";
        var kind = source === "plugin-event" ? "Plugin"
          : source === "extension" ? "Extension"
            : source === "log-poll" || source === "hook+log-poll" ? "LogPoll"
              : "Hook";
        return copy[(approvals ? "agentDiscoverApprovals" : "agentDiscoverStatusOnly") + kind];
      }
      function buildRow(meta) {
        var state = rowState(meta);
        var notes = [];
        notes.push(state.installed ? copy.agentDiscoverInstalled
          : state.found ? copy.agentDiscoverDetected : copy.agentDiscoverNotDetected);
        var version = (meta && meta.version) || (state.entry && state.entry.version) || "";
        if (version) notes.push("v" + version);
        var note = isEquippedEngineAgent(meta.id) ? "" : integrationNote(meta);
        var made = agentTextRow((meta && meta.name) || state.id, notes.join(" · "));
        if (note) {
          var extra = makeEl("span", "agent-row-desc agent-discover-note");
          extra.textContent = note;
          made.text.appendChild(extra);
        }
        var row = made.row;
        row.dataset.agentId = state.id;
        row.dataset.agentSearch = String((meta && meta.name) || "") + " " + state.id;
        row.dataset.agentActive = (state.installed || state.found) ? "true" : "false";
        var actions = makeEl("div", "agent-actions");
        if (state.installed) {
          var tag = makeEl("span", "agent-status-tag");
          tag.textContent = copy.agentDiscoverInstalled;
          actions.appendChild(tag);
        } else {
          var install = makeEl("button", "agent-action");
          install.type = "button";
          install.textContent = copy.agentInstall;
          install.addEventListener("click", function (event) {
            event.preventDefault();
            if (install.disabled) return;
            install.disabled = true;
            runAgentWrite(api, "installAgentIntegration", { agentId: state.id },
              copy, ctx.statusEl).then(function (ok) {
              if (!ok) { install.disabled = false; return; }
              showStatus(copy.agentInstalled, false);
              ctx.reload();
            });
          });
          actions.appendChild(install);
        }
        row.appendChild(actions);
        if (state.installed || state.found) active.push(row);
        else rest.push(row);
      }
      // The list is painted once; the filter only toggles `hidden`, so typing
      // never rebuilds the rows or loses an in-flight install's state.
      for (var i = 0; i < all.length; i += 1) {
        if (!all[i] || typeof all[i].id !== "string") continue;
        buildRow(all[i]);
      }

      if (detectedIds.length >= 2) {
        var bulkLabel = copy.agentDiscoverInstallAll.replace("{n}", String(detectedIds.length));
        agentActionRow(group, {
          label: copy.agentDiscoverDetectedTitle,
          desc: copy.agentDiscoverDetectedDesc,
          action: bulkLabel,
          onRun: function (button) {
            button.disabled = true;
            var chain = Promise.resolve(true);
            for (var j = 0; j < detectedIds.length; j += 1) {
              (function (agentIdToInstall) {
                chain = chain.then(function (ok) {
                  if (!ok) return false;
                  return runAgentWrite(api, "installAgentIntegration",
                    { agentId: agentIdToInstall }, copy, ctx.statusEl);
                });
              })(detectedIds[j]);
            }
            chain.then(function (ok) {
              if (ok) showStatus(copy.agentInstalled, false);
              ctx.reload();
            });
          },
        });
      }

      // Installed/detected first, then the rest — the old page's split, kept
      // as section labels rather than two more clickable panels.
      function sectionLabel(text) {
        var label = makeEl("div", "agent-group-subtitle");
        label.textContent = text;
        group.appendChild(label);
        return label;
      }
      var activeLabel = sectionLabel(copy.agentDiscoverActiveTitle);
      for (var a = 0; a < active.length; a += 1) group.appendChild(active[a]);
      var restLabel = sectionLabel(copy.agentDiscoverMoreTitle);
      for (var r = 0; r < rest.length; r += 1) group.appendChild(rest[r]);
      // With nothing installed or detected the "installed or detected" heading
      // would label an empty space; drop it instead of showing a dead header.
      if (!active.length) activeLabel.hidden = true;

      // The filter sits above every row (inserted into the group's top) and
      // only toggles `hidden` — typing never rebuilds the list or loses an
      // in-flight install's button state.
      var filterRow = makeEl("div", "agent-filter-row");
      var filterInput = makeEl("input", "agent-input agent-discover-filter");
      filterInput.type = "search";
      filterInput.placeholder = copy.agentDiscoverFilterPlaceholder;
      filterInput.setAttribute("aria-label", copy.agentDiscoverFilterPlaceholder);
      filterInput.value = ctx.discoverFilter || "";
      filterInput.addEventListener("click", function (event) { event.stopPropagation(); });
      filterInput.addEventListener("input", function () {
        ctx.discoverFilter = filterInput.value;
        applyFilter();
      });
      filterRow.appendChild(filterInput);
      group.insertBefore(filterRow, group.children[0] || null);
      // The count sits under the filter; the empty line replaces the rows
      // when the filter matches nothing. Both are hidden until relevant.
      var countLine = agentQuiet(group, "");
      countLine.classList.add("agent-discover-count");
      countLine.hidden = total === 0;
      group.insertBefore(countLine, filterRow.nextSibling);
      var emptyLine = agentQuiet(group, copy.agentDiscoverFilterEmpty);
      emptyLine.classList.add("agent-discover-filter-empty");
      emptyLine.hidden = true;
      group.insertBefore(emptyLine, countLine.nextSibling);

      function applyRowFilter(row, needle) {
        row.hidden = !!needle && String(row.dataset.agentSearch || "").toLowerCase().indexOf(needle) === -1;
      }
      function countShown(list) {
        var shown = 0;
        for (var s = 0; s < list.length; s += 1) if (!list[s].hidden) shown += 1;
        return shown;
      }
      function applyFilter() {
        var needle = String(ctx.discoverFilter || "").trim().toLowerCase();
        for (var k = 0; k < active.length; k += 1) applyRowFilter(active[k], needle);
        for (var n = 0; n < rest.length; n += 1) applyRowFilter(rest[n], needle);
        var activeShown = countShown(active);
        var restShown = countShown(rest);
        // A heading over an empty section reads as a bug; hide it instead.
        activeLabel.hidden = activeShown === 0;
        restLabel.hidden = restShown === 0;
        emptyLine.hidden = !(needle && activeShown + restShown === 0);
        var shown = activeShown + restShown;
        countLine.textContent = shown === total
          ? copy.agentDiscoverTitle + " · " + String(total)
          : String(shown) + " / " + String(total);
      }
      applyFilter();

      // Provider usage follows the integration list (and its bulk install):
      // these two cards are optional usage readers, not integrations.
      renderAgentUsage(ctx, rowsEl);

      // Custom discovery paths: the old page's manual fallback for a tool the
      // built-in scan cannot see. The path is picked by the OS dialog and the
      // list is replaced as a whole, exactly like the old editor.
      var pathsGroup = agentGroup(rowsEl, copy.agentDiscoverPathsTitle);
      agentQuiet(pathsGroup, copy.agentDiscoverPathsDesc);
      var paths = Array.isArray(ctx.discoveryPaths) ? ctx.discoveryPaths.slice() : [];
      function savePaths(next, onFail) {
        return runAgentWrite(api, "setAgentCustomDiscoveryPaths",
          { agentId: "custom", value: next }, copy, ctx.statusEl
        ).then(function (ok) {
          if (ok) ctx.reload();
          else if (typeof onFail === "function") onFail();
          return ok;
        });
      }
      agentActionRow(pathsGroup, {
        label: copy.agentDiscoverAddPathTitle,
        desc: copy.agentDiscoverAddPathDesc,
        action: copy.agentDiscoverAddPath,
        onRun: function (button) {
          if (typeof api.pickAgentDiscoveryPath !== "function") return;
          button.disabled = true;
          Promise.resolve(api.pickAgentDiscoveryPath("directory")).then(function (picked) {
            if (!picked || picked.status === "cancel") { button.disabled = false; return null; }
            if (picked.status !== "ok" || !picked.path) {
              button.disabled = false;
              showStatus(copy.agentWriteFailed +
                (picked && picked.message ? " · " + picked.message : ""), true);
              return null;
            }
            var next = paths.slice();
            if (next.indexOf(picked.path) === -1) next.push(picked.path);
            return savePaths(next, function () { button.disabled = false; });
          }).catch(function () {
            button.disabled = false;
            showStatus(copy.agentWriteFailed, true);
          });
        },
      });
      if (!paths.length) agentQuiet(pathsGroup, copy.agentDiscoverPathsEmpty);
      for (var p = 0; p < paths.length; p += 1) {
        (function (pathValue) {
          var row = agentTextRow(pathValue, "").row;
          row.classList.add("agent-info-row");
          var textEl = row.querySelector(".agent-row-text");
          if (textEl) textEl.classList.add("agent-info-text");
          var actions = makeEl("div", "agent-actions");
          var remove = makeEl("button", "agent-action is-danger");
          remove.type = "button";
          remove.textContent = copy.agentDiscoverRemovePath;
          remove.addEventListener("click", function (event) {
            event.preventDefault();
            if (remove.disabled) return;
            remove.disabled = true;
            var next = paths.filter(function (item) { return item !== pathValue; });
            savePaths(next, function () { remove.disabled = false; });
          });
          actions.appendChild(remove);
          row.appendChild(actions);
          pathsGroup.appendChild(row);
        })(paths[p]);
      }
    }

    function renderAgentContent(ctx) {
      if (!ctx || !ctx.rowsEl) return;
      if (ctx.view === "discover") renderAgentDiscover(ctx);
      else renderAgentSettings(ctx);
    }

    /** Append the agent block to the engine dialog's scrolling body band. */
    function appendAgentSection(host, card, copy) {
      var agentId = agentIntegrationId(card.id);
      if (!agentId) return null;
      var section = makeEl("div", "agent-section");
      section.id = "skillEngineAgent";
      var head = makeEl("div", "agent-head");
      var title = makeEl("span", "agent-title");
      title.textContent = copy.agentSection;
      var idEl = makeEl("span", "agent-id");
      idEl.textContent = agentId;
      head.appendChild(title);
      head.appendChild(idEl);
      section.appendChild(head);

      var statusEl = makeEl("div", "agent-status");
      statusEl.id = "skillEngineAgentStatus";
      statusEl.setAttribute("role", "status");
      setAgentStatus(statusEl, copy.agentLoading);
      section.appendChild(statusEl);

      var toolbar = makeEl("div", "agent-toolbar");
      var viewBtn = makeEl("button", "agent-link agent-view-link");
      viewBtn.type = "button";
      viewBtn.textContent = copy.agentDiscover;
      toolbar.appendChild(viewBtn);
      section.appendChild(toolbar);

      var rowsEl = makeEl("div", "agent-rows");
      section.appendChild(rowsEl);
      host.appendChild(section);

      var api = agentBridge();
      if (!api) {
        // A stale preload is a quiet, non-throwing state: the key fields (if
        // any) keep working and the agent block says why it is empty.
        setAgentStatus(statusEl, copy.agentUnavailable, "is-quiet");
        viewBtn.hidden = true;
        return section;
      }

      var ctx = {
        api: api,
        engineId: card.id,
        agentId: agentId,
        copy: copy,
        section: section,
        statusEl: statusEl,
        rowsEl: rowsEl,
        meta: { id: agentId, capabilities: {} },
        detection: null,
        health: null,
        allAgents: [],
        configDirs: [],
        configDirsPending: false,
        discoveryPaths: [],
        // Per-provider usage state (Kimi / DeepSeek), keyed by provider. The
        // status read is per painting of the Discover view; see renderAgentUsage.
        usage: {},
        // The Discover catalogue's filter text; survives a reload repaint.
        discoverFilter: "",
        view: "settings",
        hooksOffPending: false,
      };

      function render() {
        if (!section.isConnected) return;
        viewBtn.textContent = ctx.view === "discover" ? copy.agentDiscoverBack : copy.agentDiscover;
        renderAgentContent(ctx);
      }
      ctx.render = render;

      ctx.reload = function () {
        if (!section.isConnected) return;
        setAgentStatus(statusEl, copy.agentLoading);
        rowsEl.textContent = "";
        var healthPromise = agentId === "codex" && typeof api.codexHookHealth === "function"
          ? Promise.resolve(api.codexHookHealth()).catch(function () { return null; })
          : agentId === "claude-code" && typeof api.claudeHookHealth === "function"
            ? Promise.resolve(api.claudeHookHealth()).catch(function () { return null; })
            : Promise.resolve(null);
        // The Configure dialog's own card body reads the four engines; the
        // Discover view reads the whole registry. A stale preload without the
        // full-registry methods falls back to the four-id answer, so the view
        // paints something rather than emptying.
        var metadata = Promise.resolve(
          typeof api.listAllAgents === "function" ? api.listAllAgents() : api.listAgents()
        ).catch(function () { return []; });
        var detection = typeof api.detectAllAgentInstallations === "function"
          ? Promise.resolve(api.detectAllAgentInstallations({ refreshWsl: false }))
            .catch(function () { return null; })
          : typeof api.detectAgentInstallations === "function"
            ? Promise.resolve(api.detectAgentInstallations({ refreshWsl: false }))
              .catch(function () { return null; })
            : Promise.resolve(null);
        ctx.configDirsPending = agentId === "claude-code" && typeof api.claudeConfigDirs === "function";
        var configDirs = ctx.configDirsPending
          ? Promise.resolve(api.claudeConfigDirs()).catch(function () { return null; })
          : Promise.resolve(null);
        var discovery = typeof api.discoveryPaths === "function"
          ? Promise.resolve(api.discoveryPaths()).catch(function () { return null; })
          : Promise.resolve(null);
        Promise.all([metadata, detection, healthPromise, configDirs, discovery]).then(function (results) {
          if (!section.isConnected) return;
          var list = Array.isArray(results[0]) ? results[0] : [];
          ctx.allAgents = list;
          ctx.meta = agentRowById(list, agentId) || { id: agentId, capabilities: {} };
          ctx.detection = results[1] || null;
          ctx.health = results[2] || null;
          ctx.configDirsPending = false;
          var dirsResult = results[3];
          ctx.configDirs = dirsResult && dirsResult.ok && Array.isArray(dirsResult.dirs)
            ? dirsResult.dirs : [];
          var pathsResult = results[4];
          ctx.discoveryPaths = pathsResult && pathsResult.ok && Array.isArray(pathsResult.paths)
            ? pathsResult.paths : [];
          paintAgentStatus(statusEl, copy, ctx.meta,
            ctx.detection ? agentDetectionById(ctx.detection, agentId) : null,
            ctx.health, ctx.reload);
          render();
        }, function () {
          if (!section.isConnected) return;
          setAgentStatus(statusEl, copy.agentUnavailable, "is-quiet");
        });
      };

      viewBtn.addEventListener("click", function (event) {
        event.preventDefault();
        ctx.view = ctx.view === "discover" ? "settings" : "discover";
        render();
      });

      // The dialog is attached to the layer after this returns; start the
      // first read on the next microtask so the section is connected and a
      // closed-while-loading dialog can still be detected.
      Promise.resolve().then(ctx.reload);
      return section;
    }

    /** The configure dialog. Write-only key; base URL hidden for Gemini. */
    function openEngineConfig(card) {
      if (!wantsEngineConfig(card)) return;
      var copy = t();
      var keyed = isKeyedEngine(card.id);
      // Agent-only engines (Codex / Claude) have no key or model fields of
      // their own; the dialog is then just the AIPA integration section.
      var config = keyed
        ? engineConfigFor(card.id)
        : { keyConfigured: false, baseUrl: "", model: "", baseUrlSupported: false };
      var layer = sh.getElementById("dialogLayer");
      var opener = sh.activeElement || null;
      var dialog = makeEl("div", "dialog sao-dialog is-engine-config");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "skillEngineConfigTitle");

      // The SAO plate is three bands: title, body, actions. A bare title at the
// plate's top has no fill of its own, so it goes in the title band like the
// consent dialogs.
      var titleBand = makeEl("div", "sao-band sao-band-title");
      var title = makeEl("h2", "dialog-title sao-title");
      title.id = "skillEngineConfigTitle";
      title.textContent = fmt(copy.configTitle, { name: card.name });
      titleBand.appendChild(title);
      dialog.appendChild(titleBand);

      var bodyBand = makeEl("div", "sao-band sao-band-body");
      var body = makeEl("p", "dialog-body");
      body.textContent = keyed
        ? (config.baseUrlSupported ? copy.configBody : copy.configBodyNoUrl)
        : copy.configAgentBody;
      bodyBand.appendChild(body);
      // The keyed fields go above the agent section on a keyed engine card,
      // inside the same scrolling band: the plate's actions must stay reachable
      // no matter how tall the agent section grew.
      var fieldsHost = makeEl("div", "config-fields");
      bodyBand.appendChild(fieldsHost);
      var note = makeEl("p", "dialog-note");
      note.id = "skillEngineConfigNote";
      note.setAttribute("role", "status");
      bodyBand.appendChild(note);
      // The agent block lives in the scrolling band so a tall integration
      // section can never push the action band off a short window.
      if (agentIntegrationId(card.id)) appendAgentSection(bodyBand, card, copy);
      dialog.appendChild(bodyBand);

      function fieldRow(labelText, id, type, value, placeholder) {
        var row = makeEl("label", "config-field");
        var label = makeEl("span", "config-label");
        label.textContent = labelText;
        var input = makeEl("input", "config-input");
        input.id = id;
        input.type = type;
        input.autocomplete = "off";
        input.spellcheck = false;
        input.value = value || "";
        input.placeholder = placeholder || "";
        row.appendChild(label);
        row.appendChild(input);
        return { row: row, input: input };
      }

      var keyStatus = null;
      var keyField = null;
      var urlField = null;
      var modelField = null;
      if (keyed) {
        keyStatus = makeEl("span", "config-status" + (config.keyConfigured ? " is-ok" : ""));
        keyStatus.textContent = config.keyConfigured ? copy.configKeyStatus : copy.configKeyMissing;
        keyField = fieldRow(copy.configKey, "skillEngineConfigKey", "password", "", copy.configKeyPlaceholder);
        keyField.row.insertBefore(keyStatus, keyField.input);

        // `baseUrlSupported` comes from main's engineConfig view: only the
        // CLIs whose provider reads an endpoint get the row. Gemini hides it
        // rather than showing a field that is ignored.
        urlField = config.baseUrlSupported
          ? fieldRow(copy.configBaseUrl, "skillEngineConfigUrl", "text", config.baseUrl,
            card.id === "deepseek" ? "https://api.deepseek.com" : "")
          : null;
        modelField = fieldRow(copy.configModel, "skillEngineConfigModel", "text", config.model,
          card.id === "deepseek" ? "deepseek-chat" : (card.id === "gemini" ? "gemini-2.5-pro" : "qwen3-coder-plus"));

        fieldsHost.appendChild(keyField.row);
        if (urlField) fieldsHost.appendChild(urlField.row);
        fieldsHost.appendChild(modelField.row);
      }

      var actions = makeEl("div", "sao-band sao-band-actions dialog-actions");
      function actionButton(id, label, className, onClick) {
        var btn = makeEl("button", "btn" + (className ? " " + className : ""));
        btn.type = "button";
        btn.id = id;
        btn.textContent = label;
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          onClick();
        });
        actions.appendChild(btn);
        return btn;
      }
      function close(restoreFocus) {
        layer.hidden = true;
        layer.textContent = "";
        layer.classList.remove("is-closing");
        if (state.formDialogClose === close) state.formDialogClose = null;
        // The inventory repaints while the dialog is open (clear key, save), so
        // the opener gear may have been replaced; fall back to the panel if it
        // is gone rather than dropping focus on the document body.
        if (restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
          try { opener.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        } else if (restoreFocus) {
          focusPanel();
        }
      }
      state.formDialogClose = close;
      function focusInput(input) {
        if (!input) return;
        try { input.focus({ preventScroll: true }); } catch (err) {
          try { input.focus(); } catch (err2) { /* gone */ }
        }
      }
      function showError(message) {
        note.textContent = message;
        note.classList.add("is-error");
      }
      // Editing any field clears the previous error line, so a fixed value is
      // not still flagged in red while the user re-checks it.
      if (keyed) {
        [keyField, urlField, modelField].forEach(function (field) {
          if (!field) return;
          field.input.addEventListener("input", function () {
            if (note.classList.contains("is-error")) {
              note.textContent = "";
              note.classList.remove("is-error");
            }
          });
        });
      }
      if (keyed) {
        actionButton("skillEngineConfigClear", copy.configClearKey, "", function () {
          if (!api || typeof api.saveEngineConfig !== "function") return;
          api.saveEngineConfig(card.id, { key: "" }).then(function (result) {
            if (!result || result.ok !== true) { showError(copy.configSaveFailed); return; }
            if (result.engineConfig) adoptEngineConfig(result.engineConfig);
            if (result.engines) adoptEngineStatuses(result.engines);
            keyStatus.classList.remove("is-ok");
            keyStatus.textContent = copy.configKeyMissing;
            render();
            // The dialog stays open so a replacement key can be typed; the
            // repaint replaced the opener gear, so point Cancel/Escape at the
            // card's new gear instead of the detached one.
            var nextGear = sh.querySelector('.card[data-kind="engine"][data-id="' + card.id + '"] .card-config');
            if (nextGear) opener = nextGear;
            showStatus(copy.configKeyCleared, false);
          }).catch(function () { showError(copy.configSaveFailed); });
        });
        actionButton("skillEngineConfigCancel", copy.configCancel, "", function () { close(true); });
        actionButton("skillEngineConfigSave", copy.configSave, "primary", function () {
          if (!api || typeof api.saveEngineConfig !== "function") {
            showError(copy.configSaveFailed);
            return;
          }
          var values = { model: modelField.input.value.trim() };
          if (urlField) values.baseUrl = urlField.input.value.trim();
          var key = keyField.input.value.trim();
          if (key) values.key = key;
          // Local shape checks first: the dialog can say what is wrong without a
          // round trip, and main still validates every field.
          if (!key && !config.keyConfigured) { showError(copy.configKeyRequired); focusInput(keyField.input); return; }
          if (values.baseUrl && !/^https?:\/\/\S+$/.test(values.baseUrl)) {
            showError(copy.configUrlInvalid);
            focusInput(urlField.input);
            return;
          }
          if (values.model && !/^[A-Za-z0-9._:/+-]{1,120}$/.test(values.model)) {
            showError(copy.configModelInvalid);
            focusInput(modelField.input);
            return;
          }
          api.saveEngineConfig(card.id, values).then(function (result) {
            if (!result || result.ok !== true) {
              var code = result && result.code;
              showError(code === "invalid_key" ? copy.configKeyInvalid
                : code === "invalid_base_url" ? copy.configUrlInvalid
                  : code === "invalid_model" ? copy.configModelInvalid
                    : copy.configSaveFailed);
              if (code === "invalid_key") focusInput(keyField.input);
              else if (code === "invalid_base_url") focusInput(urlField && urlField.input);
              else if (code === "invalid_model") focusInput(modelField.input);
              return;
            }
            if (result.engineConfig) adoptEngineConfig(result.engineConfig);
            if (result.engines) adoptEngineStatuses(result.engines);
            // Saving can change the card's availability (ghost -> usable), so
            // the repaint replaces the opener gear: land focus on the card.
            state.pendingFocus = "card:engine:" + card.id;
            render();
            close(true);
            showStatus(copy.configSaved, false);
          }).catch(function () { showError(copy.configSaveFailed); });
        });
      } else {
        // Agent-only dialog: every switch writes immediately, so there is
        // nothing to save and only one way out.
        actionButton("skillEngineConfigCancel", copy.configClose, "", function () { close(true); });
      }
      dialog.appendChild(actions);
      // Enter from a text field submits the form, matching the key and MCP
      // dialogs; a button keeps its native Enter activation.
      dialog.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Tab") {
          var nodes = Array.prototype.slice.call(dialog.querySelectorAll("input, select, button"))
            .filter(function (node) { return !node.disabled && node.getClientRects().length > 0; });
          if (!nodes.length) return;
          var current = sh.activeElement;
          var index = nodes.indexOf(current);
          var next = event.shiftKey
            ? (index <= 0 ? nodes.length - 1 : index - 1)
            : (index < 0 || index === nodes.length - 1 ? 0 : index + 1);
          event.preventDefault();
          event.stopPropagation();
          try { nodes[next].focus({ preventScroll: true }); } catch (err) { /* gone */ }
          return;
        }
        if (event.key !== "Enter" || !event.target || event.target.tagName !== "INPUT") return;
        var primary = dialog.querySelector(".btn.primary");
        if (primary && !primary.disabled) {
          event.preventDefault();
          event.stopPropagation();
          primary.click();
        }
      });

      layer.textContent = "";
      layer.hidden = false;
      layer.appendChild(dialog);
      if (keyed && keyField) {
        try { keyField.input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
      } else {
        // An agent-only dialog has no key field: focus its first control so
        // the modal takes keyboard focus and the Tab trap engages at once.
        var initial = Array.prototype.slice.call(dialog.querySelectorAll("input, select, button"))
          .filter(function (node) { return !node.disabled && node.getClientRects().length > 0; })
          .shift();
        if (initial) focusInput(initial);
      }
    }

    // ── API key pool: add / edit dialogs ──────────────────────────────────
    // The Settings pool is gone; the Key inventory owns the same actions. The
    // dialogs reuse the SAO plate and the engine-config field grammar, and the
    // key is write-only: it is read from a password input, sent once, and the
    // layer is emptied on close so no value survives in the DOM.
    // Provider-agnostic, mirroring the bridge: only whitespace/control
    // characters and overlong values are refused, so a relay or a gateway key
    // without an `sk-` prefix is still a valid pool entry.
    var KEY_POOL_KEY_RE = /^[^\s\u0000-\u001F\u007F]{1,512}$/;
    var KEY_POOL_URL_RE = /^https?:\/\/\S+$/i;

    function keyPoolErrorFor(result) {
      var code = result && result.code;
      if (code === "empty") return t().keyPoolErrorEmpty;
      if (code === "limit") return t().keyPoolErrorLimit;
      if (code === "missing") return t().keyPoolErrorMissing;
      if (code === "invalid") return t().keyPoolErrorInvalid;
      return t().keyPoolErrorFailed;
    }

    /** The three SAO bands plus the field host, shared by both key dialogs. */
    function keyDialogFrame(titleText, bodyText) {
      var layer = sh.getElementById("dialogLayer");
      var opener = sh.activeElement || null;
      var dialog = makeEl("div", "dialog sao-dialog is-engine-config is-key-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "skillKeyDialogTitle");

      var titleBand = makeEl("div", "sao-band sao-band-title");
      var title = makeEl("h2", "dialog-title sao-title");
      title.id = "skillKeyDialogTitle";
      title.textContent = titleText;
      titleBand.appendChild(title);
      dialog.appendChild(titleBand);

      var bodyBand = makeEl("div", "sao-band sao-band-body");
      var body = makeEl("p", "dialog-body");
      body.textContent = bodyText;
      bodyBand.appendChild(body);
      var fieldsHost = makeEl("div", "config-fields");
      bodyBand.appendChild(fieldsHost);
      var note = makeEl("p", "dialog-note");
      note.id = "skillKeyDialogNote";
      note.setAttribute("role", "status");
      bodyBand.appendChild(note);
      dialog.appendChild(bodyBand);

      var actions = makeEl("div", "sao-band sao-band-actions dialog-actions");
      dialog.appendChild(actions);

      function addButton(id, label, className, onClick) {
        var btn = makeEl("button", "btn" + (className ? " " + className : ""));
        btn.type = "button";
        btn.id = id;
        btn.textContent = label;
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          onClick();
        });
        actions.appendChild(btn);
        return btn;
      }

      function close(restoreFocus) {
        layer.hidden = true;
        layer.textContent = "";
        layer.classList.remove("is-closing");
        if (state.formDialogClose === close) state.formDialogClose = null;
        if (!restoreFocus) return;
        if (opener && opener.isConnected && typeof opener.focus === "function") {
          try { opener.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        } else {
          focusPanel();
        }
      }
      state.formDialogClose = close;

      function setNote(text, isError) {
        note.textContent = text || "";
        note.classList.toggle("is-error", isError === true);
      }
      // Editing clears a stale validation line until the next submit.
      fieldsHost.addEventListener("input", function () {
        if (note.classList.contains("is-error")) setNote("", false);
      });
      fieldsHost.addEventListener("change", function () {
        if (note.classList.contains("is-error")) setNote("", false);
      });

      function dialogFocusables() {
        var nodes = dialog.querySelectorAll("input, button");
        return Array.prototype.slice.call(nodes).filter(function (node) {
          return !node.disabled && node.getClientRects().length > 0;
        });
      }

      dialog.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        if (event.key === "Tab") {
          var nodes = dialogFocusables();
          if (!nodes.length) return;
          var current = sh.activeElement;
          var index = nodes.indexOf(current);
          var next = event.shiftKey
            ? (index <= 0 ? nodes.length - 1 : index - 1)
            : (index < 0 || index === nodes.length - 1 ? 0 : index + 1);
          event.preventDefault();
          event.stopPropagation();
          try { nodes[next].focus({ preventScroll: true }); } catch (err) { /* gone */ }
          return;
        }
        // Enter from a text field submits, matching the panel's other forms.
        // A button keeps its native Enter activation.
        if (event.key === "Enter" && event.target && event.target.tagName === "INPUT") {
          var primary = dialog.querySelector(".btn.primary");
          if (primary && !primary.disabled) {
            event.preventDefault();
            event.stopPropagation();
            primary.click();
          }
        }
      });

      layer.textContent = "";
      layer.hidden = false;
      layer.classList.remove("is-closing");
      layer.appendChild(dialog);
      return {
        dialog: dialog,
        fieldsHost: fieldsHost,
        setNote: setNote,
        addButton: addButton,
        close: close,
      };
    }

    function keyDialogField(host, labelText, id, type, value, placeholder) {
      var row = makeEl("label", "config-field");
      var label = makeEl("span", "config-label");
      label.textContent = labelText;
      var input = makeEl("input", "config-input");
      input.id = id;
      input.type = type;
      input.autocomplete = "off";
      input.autocapitalize = "off";
      input.autocorrect = "off";
      input.spellcheck = false;
      input.value = value || "";
      input.placeholder = placeholder || "";
      row.appendChild(label);
      row.appendChild(input);
      host.appendChild(row);
      return { row: row, input: input };
    }

    function keyDialogSwitch(host, labelText, checked) {
      var row = makeEl("div", "config-field key-toggle-row");
      var label = makeEl("span", "config-label");
      label.textContent = labelText;
      var button = makeEl("button", "switch");
      button.type = "button";
      button.setAttribute("role", "switch");
      var track = makeEl("span", "switch-track");
      track.setAttribute("aria-hidden", "true");
      track.appendChild(makeEl("span", "switch-knob"));
      var word = makeEl("span", "switch-text");
      word.setAttribute("aria-hidden", "true");
      button.appendChild(track);
      button.appendChild(word);
      var state = checked === true;
      function sync() {
        button.setAttribute("aria-checked", state ? "true" : "false");
        word.textContent = state ? t().keyPoolOn : t().keyPoolOff;
      }
      sync();
      button.addEventListener("click", function (event) {
        event.preventDefault();
        state = !state;
        sync();
      });
      row.appendChild(label);
      row.appendChild(button);
      host.appendChild(row);
      return {
        button: button,
        get: function () { return state; },
      };
    }

    function openAddKeyDialog() {
      var copy = t();
      var frame = keyDialogFrame(copy.keyPoolAddTitle, copy.keyPoolAddBody);
      var labelField = keyDialogField(frame.fieldsHost, copy.keyPoolLabel,
        "skillKeyPoolLabel", "text", "", copy.keyPoolLabelPlaceholder);
      var keyField = keyDialogField(frame.fieldsHost, copy.keyPoolKey,
        "skillKeyPoolKey", "password", "", copy.keyPoolKeyPlaceholder);
      var urlField = keyDialogField(frame.fieldsHost, copy.keyPoolBaseUrl,
        "skillKeyPoolUrl", "text", "", copy.keyPoolBaseUrlPlaceholder);
      var hint = makeEl("span", "config-status");
      hint.textContent = copy.keyPoolBaseUrlHint;
      urlField.row.appendChild(hint);

      var saving = false;
      var save = frame.addButton("skillKeyDialogSave", copy.keyPoolSave, "primary", submit);
      frame.addButton("skillKeyDialogCancel", copy.keyPoolCancel, "", function () {
        frame.close(true);
      });

      function fail(message, target) {
        frame.setNote(message, true);
        if (target) {
          try { target.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        }
      }

      function submit() {
        if (saving) return;
        var api = window.skillsPanelAPI || null;
        var apiKey = keyField.input.value.trim();
        var baseUrl = urlField.input.value.trim();
        var label = labelField.input.value.trim();
        if (!apiKey) { fail(copy.keyPoolErrorEmpty, keyField.input); return; }
        if (!KEY_POOL_KEY_RE.test(apiKey)) { fail(copy.keyPoolErrorInvalid, keyField.input); return; }
        if (baseUrl && !KEY_POOL_URL_RE.test(baseUrl)) { fail(copy.keyPoolErrorInvalid, urlField.input); return; }
        if (state.keys.length >= KEY_POOL_MAX) { fail(copy.keyPoolErrorLimit); return; }
        if (!api || typeof api.addApiKey !== "function") { fail(copy.keyPoolErrorFailed); return; }
        saving = true;
        save.disabled = true;
        var payload = { apiKey: apiKey };
        if (label) payload.label = label;
        if (baseUrl) payload.baseUrl = baseUrl;
        Promise.resolve(api.addApiKey(payload)).then(function (result) {
          if (state.closing) return;
          saving = false;
          save.disabled = false;
          if (!result || result.ok !== true) { fail(keyPoolErrorFor(result), keyField.input); return; }
          // The layer is emptied before the reload, so the secret never stays
          // in a detached input. The reload paints the new card and the pending
          // focus lands on it.
          frame.close(true);
          state.pendingFocus = typeof result.addedId === "string" && result.addedId
            ? "card:key:" + result.addedId
            : "card-add:key";
          if (typeof result.addedId === "string" && result.addedId) clearKeyQuota(result.addedId);
          refreshEquipment();
          showStatus(copy.keyPoolAdded, false);
        }, function () {
          if (state.closing) return;
          saving = false;
          save.disabled = false;
          fail(copy.keyPoolErrorFailed, keyField.input);
        });
      }

      try { keyField.input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
    }

    function openEditKeyDialog(card) {
      if (!card || card.kind !== "key") return;
      var copy = t();
      var frame = keyDialogFrame(fmt(copy.keyPoolEditTitle, { name: card.name }), copy.keyPoolEditBody);
      var labelField = keyDialogField(frame.fieldsHost, copy.keyPoolLabel,
        "skillKeyPoolEditLabel", "text", card.name, copy.keyPoolLabelPlaceholder);
      var keyField = keyDialogField(frame.fieldsHost, copy.keyPoolKey,
        "skillKeyPoolEditKey", "password", "", copy.keyPoolKeyPlaceholder);
      var keyStatus = makeEl("span", "config-status" + (card.hasKey ? " is-ok" : ""));
      keyStatus.textContent = fmt(copy.keyPoolKeyStored, {
        masked: card.masked || copy.keyNoSecret,
      });
      keyField.row.insertBefore(keyStatus, keyField.input);
      var keyHint = makeEl("span", "config-status");
      keyHint.textContent = copy.keyPoolKeyKeep;
      keyField.row.appendChild(keyHint);
      var urlField = keyDialogField(frame.fieldsHost, copy.keyPoolBaseUrl,
        "skillKeyPoolEditUrl", "text", card.baseUrl || "", copy.keyPoolBaseUrlPlaceholder);
      var urlHint = makeEl("span", "config-status");
      urlHint.textContent = copy.keyPoolBaseUrlHint;
      urlField.row.appendChild(urlHint);
      var enabled = keyDialogSwitch(frame.fieldsHost, copy.keyPoolEnabled, card.enabled);

      // Per-key quota lookup: a button beside the fields that calls the narrow
      // bridge with `{ id }` and paints loading / result / unsupported / error.
      // The key is never displayed; the stored masked preview stays above.
      var quotaRow = makeEl("div", "config-field key-quota-row");
      var quotaLabel = makeEl("span", "config-label");
      quotaLabel.textContent = copy.keyQuotaTitle;
      var quotaLine = makeEl("span", "config-status key-quota-status");
      quotaLine.id = "skillKeyPoolQuotaStatus";
      quotaLine.setAttribute("role", "status");
      quotaLine.setAttribute("aria-live", "polite");
      var quotaBtn = makeEl("button", "btn key-quota-check");
      quotaBtn.type = "button";
      quotaBtn.id = "skillKeyDialogQuota";
      quotaBtn.textContent = copy.keyQuotaCheck;
      quotaRow.appendChild(quotaLabel);
      quotaRow.appendChild(quotaLine);
      quotaRow.appendChild(quotaBtn);
      frame.fieldsHost.appendChild(quotaRow);
      var quotaHint = makeEl("span", "config-status");
      quotaHint.textContent = copy.keyQuotaHint;
      quotaRow.appendChild(quotaHint);

      var quotaSeq = 0;
      function paintQuota(result, busyState) {
        quotaLine.classList.remove("is-ok", "is-error");
        if (busyState) {
          quotaLine.textContent = copy.keyQuotaChecking;
          quotaBtn.disabled = true;
          return;
        }
        quotaBtn.disabled = false;
        if (!result) {
          quotaLine.textContent = "";
          return;
        }
        var view = keyQuotaView(result);
        quotaLine.textContent = view.lines.join(" · ");
        if (view.error) quotaLine.classList.add("is-error");
        else if (view.supported) quotaLine.classList.add("is-ok");
      }

      function onCheckQuota() {
        quotaSeq += 1;
        var seq = quotaSeq;
        paintQuota(null, true);
        checkKeyQuota(card.id).then(function (result) {
          if (state.closing || seq !== quotaSeq) return;
          paintQuota(result, false);
        });
      }
      quotaBtn.addEventListener("click", function (event) {
        event.preventDefault();
        onCheckQuota();
      });
      var existingQuota = keyQuotaResult(card.id);
      if (existingQuota) paintQuota(existingQuota, false);

      var busy = false;
      var deleteArmed = false;
      var del = frame.addButton("skillKeyDialogDelete", copy.keyPoolDelete, "danger", onDelete);
      var save = frame.addButton("skillKeyDialogSave", copy.keyPoolSave, "primary", submit);
      frame.addButton("skillKeyDialogCancel", copy.keyPoolCancel, "", function () {
        frame.close(true);
      });

      function fail(message, target) {
        frame.setNote(message, true);
        if (target) {
          try { target.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        }
      }

      function onDelete() {
        if (busy) return;
        // Two steps, inline: the first click only arms the action so a stray
        // click cannot erase a credential.
        if (!deleteArmed) {
          deleteArmed = true;
          del.textContent = copy.keyPoolDeleteConfirm;
          frame.setNote(copy.keyPoolDeleteHint, true);
          return;
        }
        var api = window.skillsPanelAPI || null;
        if (!api || typeof api.deleteApiKey !== "function") { fail(copy.keyPoolErrorFailed); return; }
        busy = true;
        del.disabled = true;
        save.disabled = true;
        Promise.resolve(api.deleteApiKey({ id: card.id })).then(function (result) {
          if (state.closing) return;
          if (!result || result.ok !== true) {
            busy = false;
            deleteArmed = false;
            del.disabled = false;
            del.textContent = copy.keyPoolDelete;
            save.disabled = false;
            fail(keyPoolErrorFor(result), del);
            return;
          }
          frame.close(true);
          state.pendingFocus = "card-add:key";
          // Deleting the equipped key empties the slot here too: the reload
          // prunes the stale id, so the slot, the header count and the next
          // save must agree with the pool at once instead of waiting for a
          // save to fail with unknown_key.
          if (state.loadout.keyId === card.id) state.loadout.keyId = null;
          clearKeyQuota(card.id);
          refreshEquipment();
          showStatus(copy.keyPoolDeleted, false);
        }, function () {
          if (state.closing) return;
          busy = false;
          deleteArmed = false;
          del.disabled = false;
          del.textContent = copy.keyPoolDelete;
          save.disabled = false;
          fail(copy.keyPoolErrorFailed, del);
        });
      }

      function submit() {
        if (busy) return;
        var api = window.skillsPanelAPI || null;
        var label = labelField.input.value.trim();
        var apiKey = keyField.input.value.trim();
        var baseUrl = urlField.input.value.trim();
        if (apiKey && !KEY_POOL_KEY_RE.test(apiKey)) { fail(copy.keyPoolErrorInvalid, keyField.input); return; }
        if (baseUrl && !KEY_POOL_URL_RE.test(baseUrl)) { fail(copy.keyPoolErrorInvalid, urlField.input); return; }
        // Only changed fields travel: an unchanged label/endpoint is not sent,
        // and an empty key field means "keep the stored key".
        var patch = { id: card.id };
        var changed = false;
        if (label && label !== card.name) { patch.label = label; changed = true; }
        if (baseUrl !== (card.baseUrl || "")) { patch.baseUrl = baseUrl; changed = true; }
        if (apiKey) { patch.apiKey = apiKey; changed = true; }
        var enabledChanged = enabled.get() !== card.enabled;
        if (!changed && !enabledChanged) {
          frame.close(true);
          return;
        }
        if (!api ||
            (changed && typeof api.updateApiKey !== "function") ||
            (enabledChanged && typeof api.setApiKeyEnabled !== "function")) {
          fail(copy.keyPoolErrorFailed);
          return;
        }
        busy = true;
        save.disabled = true;
        var chain = Promise.resolve({ ok: true });
        if (changed) {
          chain = chain.then(function () { return api.updateApiKey(patch); });
        }
        if (enabledChanged) {
          chain = chain.then(function (result) {
            if (!result || result.ok !== true) return result;
            return api.setApiKeyEnabled({ id: card.id, enabled: enabled.get() });
          });
        }
        chain.then(function (result) {
          if (state.closing) return;
          busy = false;
          save.disabled = false;
          if (!result || result.ok !== true) { fail(keyPoolErrorFor(result)); return; }
          frame.close(true);
          state.pendingFocus = "card:key:" + card.id;
          clearKeyQuota(card.id);
          refreshEquipment();
          showStatus(copy.keyPoolUpdated, false);
        }, function () {
          if (state.closing) return;
          busy = false;
          save.disabled = false;
          fail(copy.keyPoolErrorFailed);
        });
      }

      try { labelField.input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
    }

    // ── MCP servers: add / edit / remove dialogs ──────────────────────────
    // Same plate and field grammar as the key dialogs. No credential fields:
    // env/headers already stored on a server survive an edit untouched in main.
    function mcpDialogField(host, labelText, id, value, placeholder) {
      var row = makeEl("label", "config-field");
      var label = makeEl("span", "config-label");
      label.textContent = labelText;
      var input = makeEl("input", "config-input");
      input.id = id;
      input.type = "text";
      input.autocomplete = "off";
      input.autocapitalize = "off";
      input.autocorrect = "off";
      input.spellcheck = false;
      input.value = value || "";
      input.placeholder = placeholder || "";
      row.appendChild(label);
      row.appendChild(input);
      host.appendChild(row);
      return { row: row, input: input };
    }

    function mcpDialogTypeSelect(host, labelText, value) {
      var row = makeEl("label", "config-field");
      var label = makeEl("span", "config-label");
      label.textContent = labelText;
      var select = makeEl("select", "config-input");
      select.id = "skillMcpType";
      var types = ["stdio", "http", "sse"];
      for (var i = 0; i < types.length; i += 1) {
        var opt = document.createElement("option");
        opt.value = types[i];
        opt.textContent = types[i];
        select.appendChild(opt);
      }
      select.value = types.indexOf(value) !== -1 ? value : "stdio";
      row.appendChild(label);
      row.appendChild(select);
      host.appendChild(row);
      return { row: row, select: select };
    }

    // Main's mcp-config.ts answers with stable English validation texts. Match
    // the ones that have a localized dialog message; anything unknown stays
    // raw (bounded) so the user still sees what main said.
    function mcpMainErrorCode(error) {
      var text = typeof error === "string" ? error.trim() : "";
      if (!text) return "";
      if (text === "Invalid server name (letters, digits, dot, dash, underscore; max 64)" ||
          text === "Invalid server name") return "invalid_name";
      if (text === "stdio servers need a command") return "command_required";
      if (text === "http/sse servers need an http(s) URL") return "url_invalid";
      if (text.indexOf("No MCP server named ") === 0) return "missing";
      return "";
    }

    function mcpErrorText(code, error) {
      var copy = t();
      var resolved = code || mcpMainErrorCode(error);
      if (resolved === "invalid_name") return copy.mcpErrorInvalidName;
      if (resolved === "command_required") return copy.mcpErrorCommand;
      if (resolved === "url_invalid") return copy.mcpErrorUrl;
      if (resolved === "exists") return copy.mcpErrorExists;
      if (resolved === "missing" || resolved === "not_found") return copy.mcpErrorMissing;
      return error ? String(error).replace(/\s+/g, " ").trim().slice(0, 200) : copy.mcpErrorFailed;
    }

    /** Shared add/edit form. `card` null means add. */
    function openMcpServerDialog(card) {
      var copy = t();
      var editing = !!card;
      var layer = sh.getElementById("dialogLayer");
      var opener = sh.activeElement || null;
      var dialog = makeEl("div", "dialog sao-dialog is-engine-config is-key-dialog is-mcp-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "skillMcpDialogTitle");

      var titleBand = makeEl("div", "sao-band sao-band-title");
      var title = makeEl("h2", "dialog-title sao-title");
      title.id = "skillMcpDialogTitle";
      title.textContent = editing ? fmt(copy.mcpEditTitle, { name: card.name }) : copy.mcpPoolAddTitle;
      titleBand.appendChild(title);
      dialog.appendChild(titleBand);

      var bodyBand = makeEl("div", "sao-band sao-band-body");
      var body = makeEl("p", "dialog-body");
      body.textContent = editing ? copy.mcpEditBody : copy.mcpPoolAddBody;
      bodyBand.appendChild(body);
      var fieldsHost = makeEl("div", "config-fields");
      bodyBand.appendChild(fieldsHost);
      var note = makeEl("p", "dialog-note");
      note.id = "skillMcpDialogNote";
      note.setAttribute("role", "status");
      bodyBand.appendChild(note);
      dialog.appendChild(bodyBand);

      var actions = makeEl("div", "sao-band sao-band-actions dialog-actions");
      dialog.appendChild(actions);

      var nameField = mcpDialogField(fieldsHost, copy.mcpName, "skillMcpName",
        editing ? card.name : "", copy.mcpNamePlaceholder);
      if (editing) nameField.input.readOnly = true;
      var typeField = mcpDialogTypeSelect(fieldsHost, copy.mcpType, editing ? card.type : "stdio");
      var commandField = mcpDialogField(fieldsHost, copy.mcpCommand, "skillMcpCommand",
        editing ? (card.command || "") : "", copy.mcpCommandPlaceholder);
      var argsField = mcpDialogField(fieldsHost, copy.mcpArgs, "skillMcpArgs",
        editing ? mcpArgsToInput(card.args) : "", copy.mcpArgsPlaceholder);
      var urlField = mcpDialogField(fieldsHost, copy.mcpUrl, "skillMcpUrl",
        editing ? (card.url || "") : "", copy.mcpUrlPlaceholder);

      function syncTypeFields() {
        var stdio = typeField.select.value === "stdio";
        commandField.row.hidden = !stdio;
        argsField.row.hidden = !stdio;
        urlField.row.hidden = stdio;
      }
      typeField.select.addEventListener("change", syncTypeFields);
      syncTypeFields();

      function addButton(id, label, className, onClick) {
        var btn = makeEl("button", "btn" + (className ? " " + className : ""));
        btn.type = "button";
        btn.id = id;
        btn.textContent = label;
        btn.addEventListener("click", function (event) {
          event.preventDefault();
          onClick();
        });
        actions.appendChild(btn);
        return btn;
      }

      function close(restoreFocus) {
        layer.hidden = true;
        layer.textContent = "";
        layer.classList.remove("is-closing");
        if (state.formDialogClose === close) state.formDialogClose = null;
        if (!restoreFocus) return;
        if (opener && opener.isConnected && typeof opener.focus === "function") {
          try { opener.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        } else {
          focusPanel();
        }
      }
      state.formDialogClose = close;
      fieldsHost.addEventListener("input", function () {
        if (note.classList.contains("is-error")) {
          note.textContent = "";
          note.classList.remove("is-error");
        }
      });
      fieldsHost.addEventListener("change", function () {
        if (note.classList.contains("is-error")) {
          note.textContent = "";
          note.classList.remove("is-error");
        }
      });

      function fail(message, target) {
        note.textContent = message || "";
        note.classList.toggle("is-error", true);
        if (target) {
          try { target.focus({ preventScroll: true }); } catch (err) { /* gone */ }
        }
      }

      function dialogFocusables() {
        var nodes = dialog.querySelectorAll("input, select, button");
        return Array.prototype.slice.call(nodes).filter(function (node) {
          return !node.disabled && !node.hidden && node.getClientRects().length > 0;
        });
      }

      dialog.addEventListener("keydown", function (event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        if (event.key === "Tab") {
          var nodes = dialogFocusables();
          if (!nodes.length) return;
          var current = sh.activeElement;
          var index = nodes.indexOf(current);
          var next = event.shiftKey
            ? (index <= 0 ? nodes.length - 1 : index - 1)
            : (index < 0 || index === nodes.length - 1 ? 0 : index + 1);
          event.preventDefault();
          event.stopPropagation();
          try { nodes[next].focus({ preventScroll: true }); } catch (err) { /* gone */ }
          return;
        }
        if (event.key === "Enter" && event.target && (event.target.tagName === "INPUT" || event.target.tagName === "SELECT")) {
          var primary = dialog.querySelector(".btn.primary");
          if (primary && !primary.disabled) {
            event.preventDefault();
            event.stopPropagation();
            primary.click();
          }
        }
      });

      var busy = false;
      var deleteArmed = false;
      var del = null;
      if (editing) {
        del = addButton("skillMcpDialogDelete", copy.mcpDelete, "danger", onDelete);
      }
      var save = addButton("skillMcpDialogSave", copy.mcpSave, "primary", submit);
      addButton("skillMcpDialogCancel", copy.mcpCancel, "", function () { close(true); });

      function payload() {
        var type = typeField.select.value;
        return {
          name: nameField.input.value.trim(),
          type: type,
          command: commandField.input.value.trim(),
          args: argsField.input.value.trim(),
          url: urlField.input.value.trim()
        };
      }

      function onDelete() {
        if (busy || !editing) return;
        if (!deleteArmed) {
          deleteArmed = true;
          del.textContent = copy.mcpDeleteConfirm;
          note.textContent = copy.mcpDeleteHint;
          note.classList.add("is-error");
          return;
        }
        var api = window.skillsPanelAPI || null;
        if (!api || typeof api.removeMcpServer !== "function") {
          fail(copy.mcpErrorFailed);
          return;
        }
        busy = true;
        del.disabled = true;
        save.disabled = true;
        function restoreControls() {
          busy = false;
          deleteArmed = false;
          del.disabled = false;
          del.textContent = copy.mcpDelete;
          save.disabled = false;
        }
        // Main applies the slot diff against the MCP config before it writes
        // the loadout. If an equipped server is removed from the config first,
        // the diff tries to disable a server that no longer exists and refuses
        // the save (`mcp_apply_failed`), which would also block every later
        // loadout save. Unequip and save first, then delete the config entry.
        var remaining = state.loadout.mcpServerIds.filter(function (id) { return id !== card.id; });
        var wasEquipped = remaining.length !== state.loadout.mcpServerIds.length;
        var preSave = Promise.resolve({ ok: true });
        if (wasEquipped && typeof api.saveLoadout === "function") {
          var payload = loadoutPayload();
          payload.mcpServerIds = remaining;
          preSave = queueLoadoutSave(payload);
        }
        Promise.resolve(preSave).catch(function () { return { ok: false }; }).then(function (saved) {
          if (state.closing) return;
          if (!saved || saved.ok !== true) {
            restoreControls();
            fail(copy.mcpErrorFailed, del);
            return;
          }
          if (wasEquipped) {
            if (saved.engine && ENGINE_IDS.indexOf(saved.engine) !== -1) {
              state.selectedEngine = saved.engine;
            }
            if (saved.loadout) {
              var canonical = normalizeLoadout(saved.loadout);
              canonical.mcpServerIds = remaining.slice();
              state.loadout = canonical;
            } else {
              state.loadout.mcpServerIds = remaining.slice();
            }
            render();
            var nextGear = sh.querySelector('.card[data-kind="mcp"][data-id="' + card.id + '"] .card-config');
            if (nextGear) opener = nextGear;
          }
          return Promise.resolve(api.removeMcpServer(card.id)).then(function (result) {
            if (state.closing) return;
            if (!result || result.ok !== true || result.removed !== true) {
              restoreControls();
              refreshEquipment();
              fail(mcpErrorText(result && result.code, result && result.error), del);
              return;
            }
            frameDone();
            render();
            // Focus the add cell after the equipment re-read paints the grid
            // (the pre-refresh render's add cell is replaced by that paint).
            var addKey = "card-add:mcp";
            state.pendingFocus = addKey;
            var refreshed = refreshEquipment();
            Promise.resolve(refreshed).then(function (ok) {
              if (state.closing || ok) return;
              if (state.pendingFocus === addKey) applyPendingFocus();
            });
            showStatus(copy.mcpDeleted, false);
          }, function () {
            if (state.closing) return;
            restoreControls();
            refreshEquipment();
            fail(copy.mcpErrorFailed, del);
          });
        });
      }

      function frameDone() {
        close(false);
      }

      function submit() {
        if (busy) return;
        var api = window.skillsPanelAPI || null;
        var values = payload();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(values.name)) {
          fail(copy.mcpErrorInvalidName, nameField.input);
          return;
        }
        if (!editing && state.mcpServers.some(function (srv) { return srv.name === values.name; })) {
          fail(copy.mcpErrorExists, nameField.input);
          return;
        }
        if (values.type === "stdio") {
          if (!values.command) { fail(copy.mcpErrorCommand, commandField.input); return; }
        } else if (!/^https?:\/\/[^\s]+$/i.test(values.url)) {
          fail(copy.mcpErrorUrl, urlField.input);
          return;
        }
        if (!api || typeof (editing ? api.updateMcpServer : api.addMcpServer) !== "function") {
          fail(copy.mcpErrorFailed);
          return;
        }
        busy = true;
        save.disabled = true;
        var task = editing ? api.updateMcpServer(values) : api.addMcpServer(values);
        Promise.resolve(task).then(function (result) {
          if (state.closing) return;
          busy = false;
          save.disabled = false;
          if (!result || result.ok !== true || result.confirmed !== true) {
            fail(mcpErrorText(result && result.code, result && result.error),
              editing ? (values.type === "stdio" ? commandField.input : urlField.input) : nameField.input);
            return;
          }
          frameDone();
          render();
          // A new server only exists after the equipment re-read paints it.
          // Queue the focus for that paint instead of the pre-refresh render,
          // whose rAF would otherwise fall back to the panel first.
          var focusKey = "card:mcp:" + values.name;
          state.pendingFocus = focusKey;
          var refreshed = refreshEquipment();
          Promise.resolve(refreshed).then(function (ok) {
            if (state.closing || ok) return;
            if (state.pendingFocus === focusKey) applyPendingFocus();
          });
          showStatus(editing ? copy.mcpUpdated : copy.mcpAdded, false);
        }, function () {
          if (state.closing) return;
          busy = false;
          save.disabled = false;
          fail(copy.mcpErrorFailed);
        });
      }

      layer.textContent = "";
      layer.hidden = false;
      layer.classList.remove("is-closing");
      layer.appendChild(dialog);
      // Editing a URL server hides the command field, so focus must land on
      // the URL input instead; focusing a hidden input would leave focus
      // behind the modal and the Tab trap would never engage.
      var focusField = editing
        ? (typeField.select.value === "stdio" ? commandField : urlField)
        : nameField;
      try { focusField.input.focus({ preventScroll: true }); } catch (err) { /* gone */ }
    }

    function openAddMcpDialog() {
      openMcpServerDialog(null);
    }

    function openEditMcpDialog(card) {
      if (!card || card.kind !== "mcp") return;
      openMcpServerDialog(card);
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
        // Only the engine cards need repainting; an open tooltip follows the
        // card the user is watching rather than closing under the pointer.
        paintInventory();
        refreshTooltip();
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

    /** Skills, workflows and experts all fit the one skill list. */
    function slotAcceptsKind(el, kind) {
      var slot = slotKind(el);
      if (slot === "skill") return kind === "skill" || kind === "workflow" || kind === "expert";
      return kind === slot;
    }

    function onSlotDragover(event, el) {
      var kind = dragoverKind(event);
      if (!kind) return;
      event.preventDefault();
      var accepts = slotAcceptsKind(el, kind);
      if (event.dataTransfer) {
        try { event.dataTransfer.dropEffect = accepts ? "move" : "none"; } catch (err) { /* ignore */ }
      }
      el.classList.toggle("is-drop-ok", accepts);
      el.classList.toggle("is-drop-bad", !accepts);
    }

    function onSlotDrop(event, el) {
      event.preventDefault();
      var kind = dragoverKind(event);
      var id = state.drag && state.drag.id ? state.drag.id : "";
      clearDropClasses();
      if (!kind || !id) return;
      if (!slotAcceptsKind(el, kind)) {
        showStatus(t().wrongCategory, true);
        el.classList.add("is-drop-bad");
        setTimeout(function () { el.classList.remove("is-drop-bad"); }, 420);
        return;
      }
      equip(kind, id);
    }

    function slotIsOccupied(el) {
      var kind = slotKind(el);
      if (kind === "engine") return !!state.loadout.engine;
      if (kind === "model") return !!state.loadout.model;
      if (kind === "key") return !!state.loadout.keyId;
      if (kind === "mcp") return state.loadout.mcpServerIds.length > 0;
      return skillSlotEntries().length > 0;
    }

    // Empty the single slot that has keyboard focus. The two list slots are
    // cleared row by row (the × on each row), never wholesale: a stray Enter
    // on the list must not unequip everything the user built up.
    function unequipSlot(el) {
      var kind = slotKind(el);
      if (kind === "skill" || kind === "mcp") return;
      if (!slotIsOccupied(el)) return;
      if (kind === "engine") unequip("engine");
      else if (kind === "model") unequip("model");
      else unequip("key");
    }

    function wireSlot(el) {
      el.addEventListener("focus", function () {
        showSlotTooltip(el);
        focusOpenedTooltip();
      });
      el.addEventListener("click", function (event) {
        event.preventDefault();
        showSlotTooltip(el);
      });
      el.addEventListener("mouseenter", function () {
        showSlotTooltip(el);
      });
      el.addEventListener("mouseleave", function () {
        scheduleHideTooltip();
      });
      el.addEventListener("blur", function () {
        scheduleHideTooltip();
      });
      el.addEventListener("dblclick", function (event) {
        event.preventDefault();
        unequipSlot(el);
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
      var rows = sh.querySelectorAll(".slot-row");
      for (var r = 0; r < rows.length; r += 1) nodes.push(rows[r]);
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
        // The focus handlers open the matching tooltip; arrow navigation just
        // moves focus.
        try { best.focus({ preventScroll: true }); } catch (err) { try { best.focus(); } catch (err2) { /* gone */ } }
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

    function activeRow(el) {
      if (!el || !el.classList || !el.classList.contains("slot-row")) return null;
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
      // A pending card may live in another backpack tab (an install can finish
      // while the user browses elsewhere). Open that tab before focusing. A
      // workflow or expert card lives in the merged Skill lane.
      var match = /^card:([^:]+):/.exec(key);
      var tab = match ? inventoryTabOf(match[1]) : null;
      if (tab && state.invTab !== tab) {
        state.invTab = tab;
        paintInventory();
        reportHeight();
      }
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

      // The engine-configuration dialog is a form, not a yes/no box: Escape
      // closes it and the panel stays open. Text fields inside it still own
      // "0" and Backspace, exactly like the search field above, so the shell's
      // back shortcuts never fire while a key or URL is being typed.
      if (!dialogLayer.hidden) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (typeof state.formDialogClose === "function") state.formDialogClose(true);
          else {
            dialogLayer.hidden = true;
            dialogLayer.textContent = "";
          }
        } else if (isEditable(event.target) && (event.key === "Backspace" || event.key === "0")) {
          event.stopPropagation();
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
        if (state.tip) {
          hideTooltip();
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
          (!focusNode.classList.contains("card") &&
            !focusNode.classList.contains("slot") &&
            !focusNode.classList.contains("slot-row"))) {
        focusNode = sh.activeElement;
      }
      var cardEl = activeCard(focusNode);
      var slotEl = activeSlot(focusNode);
      var rowEl = activeRow(focusNode);
      // The Key tab's add cell is a card-shaped button, not a pool entry. It
      // has no kind/id for the equip paths, but arrow navigation must still
      // work from it (Tab and Enter/Space are the native button's).
      var addEl = focusNode && focusNode.classList &&
        focusNode.classList.contains("card-add") ? focusNode : null;

      if (event.key === "Enter" || event.key === " ") {
        if (rowEl) {
          event.preventDefault();
          event.stopPropagation();
          var rowIndex = equippedIndex(rowEl.dataset.kind, rowEl.dataset.id);
          if (rowIndex >= 0) unequip(rowEl.dataset.kind, rowIndex);
          return;
        }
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
          }
          return;
        }
        if (slotEl) {
          event.preventDefault();
          event.stopPropagation();
          if (slotIsOccupied(slotEl)) unequipSlot(slotEl);
          return;
        }
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        if (rowEl) {
          event.preventDefault();
          event.stopPropagation();
          var deleteRowIndex = equippedIndex(rowEl.dataset.kind, rowEl.dataset.id);
          if (deleteRowIndex >= 0) unequip(rowEl.dataset.kind, deleteRowIndex);
          return;
        }
        if (cardEl) {
          event.preventDefault();
          event.stopPropagation();
          var at = equippedIndex(cardEl.kind, cardEl.id);
          if (at >= 0) unequip(cardEl.kind, at);
          else if (cardEl.kind === "model" && state.loadout.model === cardEl.id) unequip("model");
          else if (cardEl.kind === "key" && state.loadout.keyId === cardEl.id) unequip("key");
          else if (cardEl.kind === "engine" && state.loadout.engine === cardEl.id) unequip("engine");
          return;
        }
        if (slotEl) {
          event.preventDefault();
          event.stopPropagation();
          unequipSlot(slotEl);
          return;
        }
      }

      if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
          event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (cardEl || slotEl || rowEl || addEl) {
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

    // ── Backpack tabs ──────────────────────────────────────────────────────
    function selectInvTab(kind) {
      var tab = inventoryTabOf(kind);
      if (!tab || state.invTab === tab) return;
      state.invTab = tab;
      // The open tooltip points at a card that is about to leave the DOM.
      hideTooltip();
      paintInventory();
      reportHeight();
    }

    for (var tIdx = 0; tIdx < invTabEls.length; tIdx += 1) {
      (function (tab) {
        tab.addEventListener("click", function (event) {
          event.preventDefault();
          selectInvTab(tab.dataset.kind);
        });
      })(invTabEls[tIdx]);
    }
    // A real tablist: Left/Right wrap, Home/End jump. Stopping propagation here
    // keeps the panel-level arrow handler from swallowing the key first.
    invTabsEl.addEventListener("keydown", function (event) {
      var key = event.key;
      if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
      event.preventDefault();
      event.stopPropagation();
      var at = INVENTORY_TABS.indexOf(state.invTab);
      if (at < 0) at = 0;
      var next = key === "Home" ? 0
        : key === "End" ? INVENTORY_TABS.length - 1
          : key === "ArrowLeft" ? (at === 0 ? INVENTORY_TABS.length - 1 : at - 1)
            : (at === INVENTORY_TABS.length - 1 ? 0 : at + 1);
      selectInvTab(INVENTORY_TABS[next]);
      var target = invTabEls[next];
      if (target) {
        try { target.focus({ preventScroll: true }); } catch (err) {
          try { target.focus(); } catch (err2) { /* gone */ }
        }
      }
    });

    bodyEl.addEventListener("scroll", function () {
      // A tooltip is anchored to a card's viewport rect; scrolling would leave
      // it pointing at the wrong place, so it closes instead of drifting. The
      // one exception is the scroll the browser itself performs to reveal a
      // card that keyboard focus just moved to: re-anchor instead.
      if (state.tip) {
        if (Date.now() < state.tipKeepOnScrollUntil && state.tip.el && state.tip.el.isConnected) {
          // A browser reveal can scroll again on the next frame; scrollIntoView
          // with instant behaviour here makes the card's rect final this tick.
          try { state.tip.el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* none */ }
          positionTooltip(state.tip.el);
        } else {
          hideTooltip();
        }
      }
      reportHeight();
    }, { passive: true });
    function onWindowResize() {
      if (state.tip) hideTooltip();
    }
    window.addEventListener("resize", onWindowResize);

    // ── Render ─────────────────────────────────────────────────────────────
    function render() {
      paintChrome();
      paintSlots();
      paintInventory();
      refreshTooltip();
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

    /**
     * Adopt the key pool and MCP summary from a load answer. Every field is
     * coerced here so a malformed/older payload paints nothing rather than a
     * half-card; `null` clears the inventory.
     */
    function adoptEquipment(answer) {
      var keys = [];
      var keyActiveId = "";
      var mcps = [];
      var workflows = [];
      var experts = [];
      var mcpEngine = "";
      var mcpConfigPath = "";
      var mcpFormat = "";
      var readsMcp = false;
      if (answer && typeof answer === "object") {
        if (Array.isArray(answer.keys)) {
          for (var i = 0; i < answer.keys.length && keys.length < 50; i += 1) {
            var row = answer.keys[i];
            if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id) continue;
            keys.push({
              id: row.id.slice(0, 200),
              label: typeof row.label === "string" ? row.label.slice(0, 80) : row.id,
              baseUrl: typeof row.baseUrl === "string" ? row.baseUrl.slice(0, 300) : "",
              host: typeof row.host === "string" ? row.host.slice(0, 120) : "",
              enabled: row.enabled === true,
              exhausted: row.exhausted === true,
              hasKey: row.hasKey === true,
              masked: typeof row.masked === "string" ? row.masked.slice(0, 16) : "",
              usable: row.usable === true,
            });
          }
        }
        keyActiveId = typeof answer.keyActiveId === "string" ? answer.keyActiveId : "";
        if (Array.isArray(answer.mcpServers)) {
          for (var m = 0; m < answer.mcpServers.length && mcps.length < 200; m += 1) {
            var srv = answer.mcpServers[m];
            if (!srv || typeof srv !== "object" || typeof srv.name !== "string" || !srv.name) continue;
            mcps.push({
              name: srv.name.slice(0, 200),
              type: srv.type === "http" || srv.type === "sse" ? srv.type : "stdio",
              endpoint: typeof srv.endpoint === "string" ? srv.endpoint.slice(0, 200) : "",
              command: typeof srv.command === "string" ? srv.command.slice(0, 500) : "",
              args: Array.isArray(srv.args)
                ? srv.args.filter(function (a) { return typeof a === "string"; }).slice(0, 32) : [],
              url: typeof srv.url === "string" ? srv.url.slice(0, 2000) : "",
              disabled: srv.disabled === true,
              envKeys: Array.isArray(srv.envKeys)
                ? srv.envKeys.filter(function (k) { return typeof k === "string"; }).slice(0, 50) : [],
              headerKeys: Array.isArray(srv.headerKeys)
                ? srv.headerKeys.filter(function (k) { return typeof k === "string"; }).slice(0, 50) : [],
              runtime: srv.runtime === "starting" || srv.runtime === "ready" ||
                srv.runtime === "failed" || srv.runtime === "cancelled" ? srv.runtime : "",
              failureReason: typeof srv.failureReason === "string" ? srv.failureReason.slice(0, 120) : "",
            });
          }
        }
        if (Array.isArray(answer.workflows)) {
          var workflowSeen = Object.create(null);
          for (var w = 0; w < answer.workflows.length && workflows.length < MAX_EQUIPPED_ITEMS; w += 1) {
            var workflow = normalizeWorkflowEntry(answer.workflows[w]);
            if (!workflow || workflowSeen[workflow.id]) continue;
            workflowSeen[workflow.id] = true;
            workflows.push(workflow);
          }
        }
        if (Array.isArray(answer.experts)) {
          var expertSeen = Object.create(null);
          for (var e = 0; e < answer.experts.length && experts.length < MAX_EQUIPPED_ITEMS; e += 1) {
            var expert = normalizeExpertEntry(answer.experts[e]);
            if (!expert || expertSeen[expert.id]) continue;
            expertSeen[expert.id] = true;
            experts.push(expert);
          }
        }
        mcpEngine = typeof answer.mcpEngine === "string" ? answer.mcpEngine : "";
        mcpConfigPath = typeof answer.mcpConfigPath === "string" ? answer.mcpConfigPath : "";
        mcpFormat = typeof answer.mcpFormat === "string" ? answer.mcpFormat : "";
        readsMcp = answer.engineReadsMcp === true;
      }
      state.keys = keys;
      pruneKeyQuota(keys);
      state.keyActiveId = keyActiveId;
      state.mcpServers = mcps;
      state.workflows = workflows;
      state.experts = experts;
      state.mcpEngine = mcpEngine;
      state.mcpConfigPath = mcpConfigPath;
      state.mcpFormat = mcpFormat;
      state.engineReadsMcp = readsMcp;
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
          adoptEquipment(answer);
          adoptEngineConfigFromLoad(answer);
          state.installPackages = answer.installPackages && typeof answer.installPackages === "object"
            ? answer.installPackages
            : {};
          state.selectedEngine = typeof answer.engine === "string" &&
            ENGINE_IDS.indexOf(answer.engine) !== -1 ? answer.engine : "codex";
          state.loadout = normalizeLoadout(answer.loadout);
        } else {
          adoptModels([]);
          adoptEngineStatuses([]);
          adoptEquipment(null);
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
        adoptEquipment(null);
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
      window.removeEventListener("resize", onWindowResize);
      try { sh.innerHTML = ""; } catch (err) { /* gone */ }
    }

    var cssReady = false;
    function start() {
      if (cssReady) return;
      cssReady = true;
      loadPetFigure();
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
