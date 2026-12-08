/**
 * "New tool" — scaffold a plugin folder from the Plugin Center.
 *
 * A plugin is a folder with a `plugin.json` and an entry HTML file, so
 * creating one needs no build step. This module writes that folder under the
 * user plugin root (`~/.aipa/plugins/<id>/`), never anywhere else, and never
 * over an existing folder.
 *
 * The id is the only thing the caller chooses, and it becomes a directory
 * name, so it is held to a stricter shape than the scanner's: lowercase
 * kebab-case, starting with a letter, at most 40 characters. That set cannot
 * contain `..`, a path separator, a drive letter, a NUL, or a Windows device
 * name (`con`, `nul`, `com1`, …). The caller's label is copied into the
 * manifest as the display name only; it is never used as a path.
 *
 * The starter page documents the bridge it is built on (`aipa:invoke` plus
 * the postMessage fire-and-forget messages) and uses the host theme handshake
 * (`aipa:theme` → `data-theme`) so it reads correctly in both skins.
 */
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { createLogger } from '../utils/logger'
import { scanAllPlugins } from './nav-plugin-manager'

const log = createLogger('plugin-scaffold')

/** Lowercase kebab, starting with a letter: a safe single-segment folder name. */
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const PLUGIN_ID_MAX = 40
const NAME_MAX = 60

/**
 * Windows reservES device names (case-insensitive, with or without an
 * extension). A folder with one of these names cannot be created reliably and
 * would also be a surprising place to write. The kebab shape already excludes
 * an extension, so the bare name is the whole check.
 */
const WINDOWS_DEVICE_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
])

export interface CreatePluginArgs {
  id?: unknown
  name?: unknown
}

export interface CreatePluginResult {
  ok: boolean
  code?: string
  id?: string
  dirPath?: string
  error?: string
}

/** The user plugin root the scanner reads (`~/.aipa/plugins`). */
export function userPluginsRoot(): string {
  return path.join(os.homedir(), '.aipa', 'plugins')
}

/**
 * Why an id is not usable, or `''` when it is. Kept separate from the write
 * so the refusal reason is the same whether the caller is IPC or a harness.
 */
export function pluginIdProblem(id: unknown): string {
  if (typeof id !== 'string' || !id) return 'invalid'
  if (id.length > PLUGIN_ID_MAX) return 'invalid'
  if (!PLUGIN_ID_RE.test(id)) return 'invalid'
  if (WINDOWS_DEVICE_NAMES.has(id)) return 'reserved'
  return ''
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function manifestFor(id: string, name: string): string {
  // v2 shape: locale objects for title/description (SAO Utils' convention), an
  // explicit category, and the author/contact block. The label the user typed
  // is the Chinese title; the English one starts as the same text so the
  // manifest is valid and the author can translate it in place.
  return `${JSON.stringify({
    id,
    category: 'tool',
    title: { zh: name, en: name },
    description: { zh: '', en: '' },
    version: '0.1.0',
    author: { name: '' },
    homepage: '',
    icon: 'Blocks',
    main: 'index.html',
    permissions: [],
  }, null, 2)}\n`
}

/**
 * The starter page. It is deliberately a working single file: the bridge
 * helper, the theme handshake, the storage call and the chat call are all
 * present so the author can delete what they do not need rather than guess at
 * the protocol. Copy is inline and bilingual (en/zh) because a plugin page
 * cannot import the app's i18n.
 */
function starterHtml(id: string, name: string): string {
  const safeName = escapeHtml(name)
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeName}</title>
  <style>
    /* Host tokens. The page receives aipa:theme after it posts aipa:ready, so
       data-theme drives the dark/light pair below. */
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-2: #f1f5f9;
      --text: #0f172a;
      --muted: #64748b;
      --border: #e2e8f0;
      --accent: #6366f1;
      --accent-fg: #ffffff;
      --radius: 10px;
    }
    [data-theme="dark"] {
      --bg: #0f172a;
      --surface: #1e293b;
      --surface-2: #24334a;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --border: #334155;
      --accent: #818cf8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .card {
      max-width: 640px;
      padding: 18px 20px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface);
    }
    h1 { font-size: 18px; margin-bottom: 4px; }
    p { color: var(--muted); margin: 6px 0; }
    .row { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
    input, textarea {
      flex: 1 1 240px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-2);
      color: var(--text);
      font: inherit;
    }
    button {
      padding: 8px 14px;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: var(--accent-fg);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    #out { margin-top: 14px; white-space: pre-wrap; color: var(--text); }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeName}</h1>
    <p id="hint">Ask the assistant something. Add the "chat" permission to plugin.json to enable this.</p>
    <div class="row">
      <input id="prompt" value="Say hello in one sentence." />
      <button id="ask" type="button">Ask</button>
    </div>
    <p id="out"></p>
  </div>

  <script>
    (function () {
      'use strict';
      var hosted = window.parent && window.parent !== window;
      var seq = 0;
      var pending = new Map();

      window.addEventListener('message', function (event) {
        var data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'aipa:response' && pending.has(data.requestId)) {
          var entry = pending.get(data.requestId);
          pending.delete(data.requestId);
          if (data.ok) entry.resolve(data.result);
          else entry.reject(Object.assign(new Error(data.error || 'Host call failed'), { code: data.code }));
        } else if (data.type === 'aipa:theme') {
          document.documentElement.setAttribute('data-theme', data.theme === 'dark' ? 'dark' : 'light');
        }
      });

      /** Request/response host capability. See the guide in the Plugin Center. */
      function invoke(method, payload) {
        if (!hosted) return Promise.reject(new Error('This page only works inside AIPA'));
        return new Promise(function (resolve, reject) {
          seq += 1;
          var requestId = 'req-' + Date.now().toString(36) + '-' + seq;
          pending.set(requestId, { resolve: resolve, reject: reject });
          window.parent.postMessage({ type: 'aipa:invoke', requestId: requestId, method: method, payload: payload }, '*');
        });
      }

      // The host sends the theme after this ready handshake.
      if (hosted) window.parent.postMessage({ type: 'aipa:ready' }, '*');

      document.getElementById('ask').addEventListener('click', function () {
        var prompt = document.getElementById('prompt').value.trim();
        var out = document.getElementById('out');
        if (!prompt) return;
        out.textContent = '…';
        invoke('chat.ask', { prompt: prompt }).then(function (result) {
          out.textContent = (result && result.text) || '';
        }).catch(function (err) {
          out.textContent = err && err.code ? '[' + err.code + '] ' + err.message : String(err && err.message || err);
        });
      });
    })();
  </script>
</body>
</html>
`
}

function readmeFor(id: string, name: string): string {
  return `# ${name}

A local AIPA plugin (id: \`${id}\`), scaffolded by the Plugin Center.

## Files

- \`plugin.json\` — the manifest. Keep \`id\` unchanged; it is also the folder
  name and the per-plugin storage origin.
- \`index.html\` — the entry page. Plain HTML/CSS/JS; no build step.

## Manifest (v2)

The manifest accepts SAO Utils' multi-language shape. \`title\` and
\`description\` are objects keyed by locale, not single strings:

\`\`\`json
{
  "id": "${id}",
  "category": "tool",
  "title": { "en": "${name}", "zh": "${name}", "zh_TW": "", "ja": "", "ko": "" },
  "description": { "en": "", "zh": "" },
  "version": "0.1.0",
  "author": { "name": "", "email": "", "url": "" },
  "homepage": "",
  "bugs": { "email": "", "url": "" },
  "icon": "Blocks",
  "main": "index.html",
  "permissions": []
}
\`\`\`

- \`category\` — one of \`data\` (数据源), \`widget\` (挂件), \`theme\` (主题),
  \`tool\` (a standalone tool) or \`page\` (an in-app page). The Plugin Center
  groups by this. When omitted it is derived from the id: an id containing
  \`.data.\`, \`.widget.\` or \`.theme.\` takes that category, everything else is
  a \`tool\`.
- \`title\` / \`description\` — locale objects. Supported keys are \`en\`, \`zh\`,
  \`zh-CN\`, \`zh_TW\`, \`ja\` and \`ko\`. A plain string is still accepted and
  treated as the Chinese primary. The list resolves the right language for the
  current UI (zh_TW falls back to zh, ja to en).
- \`author\`, \`homepage\`, \`bugs\` — attribution and contact links, shown on the
  plugin's card.
- \`icon\` — a Lucide name such as Blocks or NotebookPen.
- \`version\` — what an update compares.
- \`main\` — the entry file.
- \`permissions\` — the allow-list the host enforces.

## Talking to AIPA

The page runs in a sandboxed iframe on \`aipa-plugin://\`. It reaches the host
only through \`postMessage\`:

- \`{ type: 'aipa:invoke', requestId, method, payload }\` — request/response
  capabilities; the host answers with \`{ type: 'aipa:response', requestId, ok,
  result | error, code }\`.
- \`{ type: 'aipa:ready' }\` — the host answers with \`aipa:theme\`.
- \`{ type: 'aipa:toast', payload: { type, message } }\` — a desktop toast.
- \`{ type: 'aipa:sendPrompt', payload: { prompt } }\` — send text to AIPA chat.

Every \`method\` needs the matching permission in \`plugin.json\`:

| method | permission |
| --- | --- |
| \`data.get\` / \`data.set\` | \`storage\` |
| \`ai.generate\` / \`ai.abort\` / \`ai.models\` / \`ai.model.get\` / \`ai.model.set\` | \`ai\` |
| \`chat.ask\` | \`chat\` |
| \`fs.scanFolder\` / \`fs.pickFolder\` | \`fs\` |
| \`github.commits\` | \`network\` |
| \`automation.create\` / \`automation.list\` / \`automation.delete\` | \`schedule\` |

## Running it

Save the files and press **Refresh** in the Plugin Center (or reopen the
plugin). Your tool appears in the centre's list under its category and opens in
its own window.

## Updating

Bump \`version\` in \`plugin.json\` for every change you intend to keep. The app
copies a bundled plugin only when the bundled version is newer, and never
touches a plugin you created.
`
}

/**
 * Create `<root>/<id>/` with a manifest, a starter page and a README.
 *
 * Refusals (`code`): `invalid_id`, `reserved_id`, `exists`, `write_failed`.
 * The write uses `mkdirSync({ recursive: false })`, so an existing folder is
 * refused by the filesystem itself, not only by the earlier existence check.
 */
export function createPlugin(args: CreatePluginArgs): CreatePluginResult {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  const problem = pluginIdProblem(id)
  if (problem) return { ok: false, code: problem === 'reserved' ? 'reserved_id' : 'invalid_id' }

  const rawName = typeof args.name === 'string' ? args.name.trim() : ''
  const name = (rawName || id).slice(0, NAME_MAX)

  // The scanner is the same list the Plugin Center paints, so this also
  // catches an id whose folder lives in the workspace.
  try {
    if (scanAllPlugins().some(p => p.manifest.id === id || path.basename(p.dirPath) === id)) {
      return { ok: false, code: 'exists' }
    }
  } catch {
    // A scan failure is not a licence to overwrite; the mkdir below still
    // refuses an existing directory.
  }

  const root = userPluginsRoot()
  const dirPath = path.join(root, id)
  // Defence in depth: the id regex already forbids separators and `..`, but a
  // single containment check makes the invariant local and obvious.
  if (path.dirname(dirPath) !== root) return { ok: false, code: 'invalid_id' }

  try {
    fs.mkdirSync(dirPath, { recursive: false })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return { ok: false, code: 'exists' }
    log.warn(`createPlugin mkdir failed for ${id}:`, err)
    return { ok: false, code: 'write_failed', error: String(err) }
  }

  try {
    fs.writeFileSync(path.join(dirPath, 'plugin.json'), manifestFor(id, name), 'utf-8')
    fs.writeFileSync(path.join(dirPath, 'index.html'), starterHtml(id, name), 'utf-8')
    fs.writeFileSync(path.join(dirPath, 'README.md'), readmeFor(id, name), 'utf-8')
  } catch (err) {
    // A half-written folder would be a confusing "invalid plugin" row, so a
    // failed write removes the folder this call just created.
    log.warn(`createPlugin write failed for ${id}:`, err)
    try { fs.rmSync(dirPath, { recursive: true, force: true }) } catch { /* best effort */ }
    return { ok: false, code: 'write_failed', error: String(err) }
  }

  log.info(`Created plugin ${id} at ${dirPath}`)
  return { ok: true, id, dirPath }
}