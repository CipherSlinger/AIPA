# AIPA

**A desktop AI personal assistant that lives on your desktop as a pet, not in another window.**

![AIPA's pet menu: the icon column with More open](docs/images/pet-menu.png)

*The pet's menu: Task List, Library, Skills, Plugins and Settings. A left click on the pet offers New Task or Quick Ask.*

## Why it exists

Most AI tools are destinations. You open a window, ask a question, read the answer and close it. The assistant is present only while you are looking at it, and everything it could do to your desktop waits behind a tab.

AIPA starts from the other direction. Launch it and no application window appears: a small desktop pet, Clawd, comes up with the tray and a handful of global chords. The pet shows when Codex is working, waiting for an answer or done. When you need more, a surface opens in its own window and closes without leaving a cockpit behind.

## What you can do

### Work desk

- **Tasks** carry a due day, repeat rule, materials and the conversations that produced them; the desk groups Needs you, In progress, Ready and Inbox. The task detail shows the department, its agent, materials, spend and history, with a **Continue adjusting** action in its header that reopens the latest conversation in the same context (or starts a fresh one when the old transcript is unavailable).
- **Brief** is the day's desk in one card, with a due chooser and Done/Undo in place; **Capture** turns a thought into a task from a global chord.
- **Library** keeps the written record in one window: **Conversations**, **Memory**, **Archive** and **Notes** are its four tabs.
- **Terminal** is a real PTY in its own window; **Work Calendar** plans multi-day work and tracks person-days.

### Talk and answer

- **Chat** streams a Codex turn with one-line tool calls and keeps fenced code verbatim. A Codex **progress card** follows the plan it reports: `2/5 · current step` on the task row, the full checklist in the task detail, and a live collapsible list above the pet composer.
- **Auto Review** joins the permission modes: Codex reviews low-risk actions itself (`approvalsReviewer: auto_review` + `on-request`, still `workspace-write`), while anything it escalates keeps the human approval card. If the engine rejects the field, the turn falls back to manual review with a one-time notice.
- **Engines and keys**: Codex, Claude Code, Gemini, Qwen and DeepSeek run under one selector, and the equipped model is independent of them — a rejected id is retried **once without a model** on its own default, with one line naming what was rejected. A relay entry stores a single base URL; AIPA derives each protocol's route from it (`/openai` for OpenAI turns, `/claude` for the Claude CLI) so one relay key serves either engine.
- It answers the three requests a turn can raise: a permission card, a question in its real shape, and a plan approval.
- **Ask** runs a quick question from anywhere into a HUD result card that renders the answer's Markdown — headings, lists, quotes, tables and labelled code wells — with a dependency-free renderer that never executes raw HTML or unsafe link schemes; the card stays open until Done, Enter or Escape. Enter sends and Shift+Enter starts a new line; the bar grows with the text to four lines and the pet dismisses it the moment the turn is accepted. The clipboard chord sends the clipboard to the pet owner.
- **Experts** (personas) store reusable voices, prompts, models and output styles; they live in **Skills** beside skills and workflows.

### Organisation and people

- **Organisation** is a task-based company: a working directory is **one task**, and a department holds many tasks with editable **expertise** tags and an **experience** log that grows as tasks finish. Filing is by expertise and history — manual assignment wins and folder paths never vote — and a main-process organiser splits a department or opens a sibling as the work accumulates, with a recorded rationale and Undo. Every department can be played by an **agent** (a persona from the Experts catalogue): dispatched tasks and task chats inherit that agent, its charter, handbook and experience as their prompt context, organiser-created desks inherit their source desks' agent, and under-used organiser-created siblings collapse back with Undo; the organisation panel shows and lets the user assign each desk's agent. The acting desk's context also lists a bounded network of peer desks (parent, siblings, children, others) for coordination; scheduled automation jobs filed under a desk run as its agent too, and each run records the acting persona.
- **Weekly Review** compares last week with the week before and lists what finished and what is still on the desk.
- **Department budgets** cap a department's daily automation spend; a job filed under it also inherits its handbook context.

### Automation

- Jobs run daily, weekly, monthly, on cron, on an interval or when watched files change.
- Run now, pause all, clone, delete and restore; a live next-run preview shows when the next run lands.
- A held approval can be approved or denied from the Automations surface, with the job, the exact ask and its age.
- Daily budgets cap spend; missed runs can run once on launch or be skipped; workflows and skills are available to jobs.
- **Skills are honest about requirements**: a `SKILL.md` can declare `requires` (bins, anyBins, env, config) and `os`; unavailable skills show a locked card with the missing pieces and cannot be equipped. The prompt carries a bounded catalogue of available skills and full bodies only for the equipped ones.
- **Standing intents** are event-conditioned reminders: “when the release candidate comes up, remind me to confirm the rollback owner.” They fire when the topic appears in a conversation, not on a schedule.

### Settings

- **Widgets** (组件中心) groups installed add-ons by what they are — **data source**, **widget**, **theme**, **tool** or **page** — using an SAO-style manifest: `title` and `description` are locale objects (`en`, `zh`, `zh_TW`, `ja`, `ko`) resolved for the current UI language, and `category` is declared or derived from the id (`com.example.data.*` → data source, `*.widget.*` → widget, `*.theme.*` → theme, else tool). A plugin card has no buttons: **click** it to open the plugin, **drag** it out of the window to keep it on the desktop as a widget (its right-click menu also lists Open, Open plugin folder and Pin for keyboard users). A pinned widget moves and resizes freely; its right-click menu's **Lock position & size** fixes both, and 40/60/80/100% opacity, hover focus, reload and remove sit in the same menu. Pinned widgets reopen on the next launch. The same window can **scaffold a new tool** from a single name (the folder id is derived, a valid `plugin.json` and a working starter page are written) and carries a **development guide** covering the manifest, the `aipa:invoke` bridge, the sandbox and reloads.
- **Settings** covers the working directory, permission mode, allowed folders, behaviour, pet, appearance, plugins and MCP. The engine, its key and the model are not duplicated here — they are equipped in **Skills**, and the API-key pool is edited there too inside the Key inventory (see **Skills** below). Each coding-agent integration is configured from its own engine card.
- Pet size, theme and language are edited in the same surface. Bundled themes include **Pikachu 3D**, **Squirtle 3D**, **Bulbasaur 3D**, **Charmander 3D** and **Clawd 3D** — rigged 3D renders baked into animated WebP states with dozens of idle animations and reactions. All share the same viewBox, layout and hitboxes, so switching themes never moves or resizes the pet.

- **Coding agents live in the engine card.** The old Settings → Agents page is gone; its whole card body is in the engine's Configure dialog, in the same order: **Approvals** (permission bubbles, Claude's subagent gate, Codex's auto/intercept routing and notification sound), **Alerts**, **Connection** (automatic hook management, start with Claude/Codex, Claude config folders with labels, Codex hook-health warning), **WSL** (scan, pair, unpair per distro), **Quota** (Claude usage collection), **Advanced**, **Info** (ids, event source, paths, hook health, each with a copy button), and a two-step **Disconnect**. The same dialog's **Install / discover** view installs any detected integration and edits custom discovery paths. Every write is validated in the pet's settings bridge before it reaches the main process.

- **Skills is real equipment**: an engine, a model, one **API key** from the pool, and three unlimited equipped lists — **skills**, **workflows** and **experts** — plus the **MCP servers**. The key slot sits between the engine and model slots; the inventory below is a classic game bag — square cells with tabs for Engine, Key, Model, Skill and MCP. Workflows and experts are equippable types: equipping one adds its steps or its system prompt to every turn, and their standalone windows are gone. An empty slot carries its own name. Key cards show only a label, masked tail and endpoint host — never the key itself — and equipping one sets the active pool entry. The pool is managed here: the Key tab's last cell is a **+** that opens an add form (label, key, base URL), and each key card's gear edits it, toggles it or deletes it behind a second confirmation. Equipping an MCP server enables it for the engine (and disables it again when removed); under Gemini/Qwen/DeepSeek the slot says plainly that the engine does not read MCP. The loadout is validated against the live pool and MCP config on every save and pruned on load.
- **Models are engine-independent**: any model card equips under any engine. A non-blocking hint says the selected engine may not serve it. If the engine rejects the id before the turn produces anything (its message names the model — "the selected model may not exist", `model_not_found`, …), AIPA retries that turn **once without a model** so the engine runs its own default, then says so in one line naming the engine and the rejected id. The retry is per-turn only: the equipped model is never rewritten, and a turn that already ran a tool or produced text is never replayed.
- **Every card explains itself on hover and keyboard focus**: engine, model, skill, key and MCP cards, plus each slot around the doll, open one floating game-style tooltip with what the item is, its state and how to equip it. There is no fixed info bar under the doll; the plate gives that height back to the figure. The figure mirrors the active 3D pet theme's standing image (hold and drag left/right to rotate it), falling back to the 2D Clawd sprite if no theme image is available.

## A closer look

| The Tasks surface | Widgets |
|---|---|
| ![Tasks grouped by state](docs/images/surface-tasks.png) | ![Widgets with installed add-ons](docs/images/plugin-center.png) |
| Grouped, searchable, with Done and due day in place. | Open an add-on, or drag it onto the desktop as a widget. |

| The Skills equipment screen | The pet-click chooser |
|---|---|
| ![Skills paper-doll with six equipment slots and a rarity inventory](docs/images/skills-equipment.png) | ![New Task or Quick Ask chooser above the pet](docs/images/pet-chooser.png) |
| Engine, model and four skills as draggable equipment. | A left click on the pet offers New Task or Quick Ask. |

| The Work Calendar plugin | A pinned desktop widget |
|---|---|
| ![Work Calendar month view](docs/images/work-calendar.png) | ![Work Calendar pinned at 60% opacity](docs/images/desktop-widget.png) |
| Month plan, reports and quarterly OKRs. | Any plugin can stay on the desktop: lock it, fade it, focus on hover. |

## From launch to a task

1. Launch AIPA. The tray, the global chords and Clawd appear.
2. Press `Ctrl+Shift+Alt+P`. The ring opens on the pet.
3. Choose **New Task**. The Chat surface opens with a fresh conversation.
4. Describe the work. Codex plans, reads files, runs commands and edits code, asking for an answer only when it is blocked.
5. When the turn ends, the result stays in History. The pet reports the finish if you have walked away.

## When you are not looking

The pet is the notification surface. An approval, a question, a failed turn, a spending hold, a finished plugin job or a finished automation becomes one attention bubble; when the pet cannot speak, the same decision falls back to a native notification. Silence and DND suppress both.

- **One decision per event.** Bubble, OS notification or nothing is chosen in one place, so a quiet hour cannot leak a native alert.
- **The desk stays current.** The brief and the Tasks surface read the same store; due reminders and the weekly review are generated from it.
- **Work continues.** Scheduled jobs run in main with approvals, budgets and a missed-run policy; the pet reports the result when it is done.
- **Closing surfaces is not quitting.** The pet, tray, chords and scheduler keep running when every surface is closed.

## Safety model

- **Keys.** API keys are masked in the pool and encrypted with Electron `safeStorage` when the OS supports it.
- **Plugins.** Each plugin is an isolated `aipa-plugin:` origin in a sandboxed iframe with no Node.js access.
- **Folders.** Reads are contained to granted roots, and a grant can only come from the system folder picker.
- **Sandbox.** Every Codex turn sets its sandbox explicitly (`workspace-write`, or `read-only` in plan mode) instead of inheriting a permissive `config.toml`.
- **Links.** External navigation is limited to `http`, `https` and `mailto`; other protocols are refused.

## How it works

```text
Pet and surface windows          static HTML + Shadow-DOM modules
        |                        narrow contextBridge APIs
        v
Electron preload  --- IPC ---  Main process (Node.js)
                                |- Codex app-server (JSON-RPC 2.0 / stdio)
                                |- node-pty terminal
                                |- tasks, automations, memory, organisation
                                '- plugins
```

- **Pet-only boot.** `app.whenReady` starts the tray, registers global chords and brings up the pet. `CREATE_MAIN_WINDOW_AT_LAUNCH` is `false`; no product route creates the React window, which survives only as a debug rollback.
- **Menu and windows.** The ring's column is Task List, Library, Skills, Plugins and Settings; there is no secondary ring and no footer band. Library is a grouped surface with four tabs and Skills carries five inventory tabs (Engine, Key, Model, Skill, MCP), and the Tasks window carries Tasks, Automations and Review as three tabs. A left click on the pet opens a two-choice popup: New Task (a dispatch form: title, goal, folder, expert, workflow) or Quick Ask. Notices light a lamp above the sprite; Capture, Brief, Silence and Recent keep their chords, tray rows or Library tabs.
- **Surfaces.** Panel surfaces open in a 550px window centred on the work area; later panels peek 26px so a stack stays distinguishable. Terminal and plugin surfaces take the extra width they need. One window per surface: reopening focuses it. Panels are **ordinary windows**: they open in front, but switching to another application covers them. Only the pet itself — its sprite, hit layer, bubbles, permission cards and the menus that pop out of it — stays in the always-on-top band; pinned desktop widgets stay floating because the user pinned them.
- **Language.** The pet, its menus and every open surface follow AIPA's language setting, including `system`. An open panel re-mounts when the language or skin changes instead of keeping the one it was opened with, and an org tree created before bilingual names existed is backfilled from the built-in templates at startup — a department the user renamed keeps their wording.
- **Engine.** Codex is the primary engine: the bridge spawns `codex app-server --stdio`, sends `initialize`, `thread/start` (or `thread/resume`) and `turn/start`, and reads newline-delimited JSON-RPC. Skills can switch to Claude Code (legacy CLI), Gemini CLI or Qwen Code (their non-interactive JSON modes, only when installed) or DeepSeek (OpenAI-compatible streaming API, key only). Each engine reports what it cannot do — approvals, Guardian, plan progress, native skills and resume degrade honestly.
- **IPC.** Channels are grouped as `pty:*`, `cli:*`, `session:*`, `config:*`, `prefs:*`, `fs:*` and `menu:*`, alongside task, automation, memory, organisation and plugin channels.
- **Plugins.** Bundled plugins live in `src/main/plugins/builtin/`; Work Calendar is copied to `~/.aipa/plugins` when its bundled version rises.
- **Startup parity.** Trash purges, presets, the onboarding flag and organisation handbook/budget snapshots run in main, so a pet-only launch reaches the same durable state as the old renderer startup.

### Where everything lives

| Surface | Entry points | What it is for |
|---|---|---|
| Chat | Pet click · New Task, summon | Streams a turn; answers permission, question and plan cards |
| Tasks | Ring | The grouped work desk, with Automations and Review as tabs |
| Brief | Chord, reminders | Today's on-desk view with due and done in place |
| Capture | Chord, tray | One-line task capture |
| Library | Ring | Conversations, Memory and Archive in one window with three tabs |
| Skills | Ring | Skills, Workflows and Experts in one window with three tabs |
| History | Library · Conversations | Conversation list with preview and row actions |
| Memory | Library · Memory | Create, edit and delete memory files; add "remind me when…" intents |
| Archive | Library · Archive | Archived conversations, read-only |
| Notes | Plugins | Create, edit, reorder and delete notes |
| Automations | Tasks · Automations | Jobs, run now, approvals, budgets, pause all |
| Skills | Skills · Skills | Equipment screen: six slots, engine/model/skill loadout |
| Workflows | Skills · Workflows | Step, condition and branch editor |
| Organisation | Settings | Task-based departments with expertise, experience and self-organising growth |
| Experts | Skills · Experts | Persona catalogue editor |
| Plugins | Ring | Installed add-ons and built-in pages; pin a plugin to the desktop |
| Work Calendar | Plugins | Plugin: month plan, reports and OKRs |
| Notices | Lamp above the pet | Notification log and unread count |
| Review | Tasks · Review | Weekly review and the desk left over |
| Settings | Ring | App, pet and integration preferences |

### Chords

Summon, menu, capture, brief and ask fall back to an alternative when the OS refuses the first chord. The clipboard and pet-visibility chords are fixed.

| Chord | Action |
|---|---|
| `Ctrl+Alt+Space` | Summon AIPA; open the pet's chat composer |
| `Ctrl+Shift+Alt+P` | Open the pet menu |
| `Ctrl+Shift+Alt+T` | Capture a task |
| `Ctrl+Shift+Alt+B` | Open the task brief |
| `Ctrl+Shift+Alt+Q` | Ask a quick question |
| `Ctrl+Shift+G` | Send the clipboard to AIPA |
| `Ctrl+Shift+Alt+C` | Show or hide the pet |

## Run it

From `electron-ui/`:

```bash
npm install
npm run build
node_modules/.bin/electron dist/main/index.js
```

`npm run build` compiles main and preload, builds the renderer, and copies the pet pages, bundled plugins and icons. Then:

```bash
npm run check        # TypeScript + ESLint
npm run dist:win     # Windows x64 installer, written to release/
npm run rebuild-pty  # rebuild node-pty for the current Electron
```

### Before the first run

The first-run tutorial includes **Test the assistant**, which runs one real, tool-free turn against the configured key, model and relay and reports the model and latency (or a readable auth/model/relay/timeout failure). AIPA needs a working Codex CLI and a way to authenticate it. The resolver finds the native binary shipped by `@openai/codex`; set `CODEX_CLI_PATH` to override it. Sign in through Codex, or save an OpenAI API key in Settings. The legacy Claude CLI is an optional fallback, not the default engine.

### Build notes

- `main`, `preload` and `renderer` are separate compilations; `npm run build` covers all three and copies the pet assets.
- A change under `src/main/plugins/builtin/` needs a `plugin.json` version bump, or the installed copy in `~/.aipa/plugins` is not replaced.
- There is no automated test suite. `npm run check` is the gate.

## Repository layout

- `electron-ui/` — the application. `src/main/` is the Electron main process (Codex bridge, pet, tasks, scheduler, memory, org, plugins); `src/preload/` exposes the typed IPC surface; `src/renderer/` is the React cockpit kept for development and rollback.
- `electron-ui/src/main/plugins/builtin/` — bundled plugins. Work Calendar is the reference implementation: static HTML, its own styles, and a narrow plugin bridge.
- `codex/` — sparse submodule used as protocol reference only; the runtime binary comes from the `@openai/codex` package.
- `package/` — legacy Claude Code CLI, shipped as `resources/cli` for the fallback engine.

## Data and state

- Codex conversations are rollout transcripts; AIPA reads them through `session:list` and `session:load` instead of keeping a second copy.
- Tasks, automation jobs, memory, notes, organisation and personas are local files; the pet surfaces edit those stores directly.
- Archive is a preference over the conversation list, not another transcript store.
- Deleted sessions, jobs and skills go to a holding area first; startup purges expired trash.
- Preference writes cross IPC as validated slices, so a surface cannot set an arbitrary key.
- Default personas and workflows are seeded when their stores are empty, so a fresh profile is usable.

## Scope

- Windows x64 is the packaged target; the main process also has macOS/Linux window paths.
- The React cockpit is debug rollback only; every product route opens a pet surface.
- The UI is local Electron; model traffic goes to the engine you configure.

## Design principles

- The desktop is home. A window is a tool you open, not the product.
- The agent may act, but the user can see it and stop it.
- Ask only when blocked; otherwise stay quiet.
- Local work is explicit: folder grants, permission modes, approvals and budgets.
- Every surface has one job and one narrow bridge.

## License

Distributed under the [MIT License](LICENSE).
