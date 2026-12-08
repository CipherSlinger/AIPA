import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { shell } from 'electron'
import { createLogger } from '../utils/logger'
import type { NavPlugin, NavPluginCategory, NavPluginCategoryCounts } from './nav-plugin-types'
import { localizedManifest, normalizeManifest } from './nav-plugin-manifest'
import { ensureDefaultPlugins } from './default-plugins'

const log = createLogger('nav-plugin-manager')

/**
 * Plugin ids that no surface may list or open.
 *
 * `welcome-dashboard` was the old nested "Plugin Hub" page. The Plugin Center
 * replaces it, and an old copy still on disk showed up as a second hub inside
 * the centre. It is filtered here — in the single scan every surface shares —
 * rather than in one panel, so the left rail, the centre and the plugin router
 * all agree and `plugin:welcome-dashboard` cannot open a window. The installed
 * copy is also pruned at boot (see `default-plugins.ts`).
 */
const HIDDEN_PLUGIN_IDS = new Set(['welcome-dashboard'])

export function isHiddenPluginId(id: string | undefined): boolean {
  return !!id && HIDDEN_PLUGIN_IDS.has(id)
}

let cachedPlugins: NavPlugin[] = []
let watcherList: fs.FSWatcher[] = []
let updateCallback: ((plugins: NavPlugin[]) => void) | null = null
let debounceTimer: NodeJS.Timeout | null = null
// The working dir captured at init, so fallback rescans don't drop workspace plugins.
let currentWorkingDir: string | undefined
// UI language used to resolve `title` / `description` on each list call. A
// getter rather than a value: the pet's language can change without a rescan,
// and every read should see the current one.
let getCurrentLanguage: () => string = () => 'en'

/** Set (or replace) the language getter the list resolves display text with. */
export function setNavPluginLanguage(getter: () => string): void {
  getCurrentLanguage = typeof getter === 'function' ? getter : () => 'en'
}

/**
 * Resolve a scanned row for a language. Rows are cached per manifest, but the
 * display text is not: `titleAll` / `descriptionAll` make this cheap, and the
 * result is what every list consumer reads. Category is copied out of the
 * manifest too, so a flat row needs no nested access to group by it.
 */
function localizePlugin(plugin: NavPlugin, lang: string): NavPlugin {
  const resolved = localizedManifest(plugin.manifest, lang)
  const title = resolved.name || plugin.manifest.name
  return {
    ...plugin,
    category: plugin.manifest.category,
    title,
    description: resolved.description,
    titleAll: { ...plugin.manifest.titleAll },
    descriptionAll: { ...plugin.manifest.descriptionAll },
    lang,
  }
}

function localizePlugins(plugins: NavPlugin[], lang: string): NavPlugin[] {
  return plugins.map(plugin => localizePlugin(plugin, lang))
}

/**
 * Rows per category. Computed over the same list the panel paints — including
 * invalid rows, so the group header count always matches the rows under it.
 */
export function countNavPluginsByCategory(plugins: NavPlugin[]): NavPluginCategoryCounts {
  const counts: NavPluginCategoryCounts = { data: 0, widget: 0, theme: 0, tool: 0, page: 0, total: 0 }
  for (const plugin of plugins) {
    const category: NavPluginCategory = plugin.manifest?.category || plugin.category || 'tool'
    counts[category] += 1
    counts.total += 1
  }
  return counts
}

function getGlobalPluginsDir(): string {
  return path.join(os.homedir(), '.aipa', 'plugins')
}

function getWorkspacePluginsDir(workingDir?: string): string | null {
  if (!workingDir) return null
  return path.join(workingDir, '.aipa', 'plugins')
}

/**
 * Parse a manifest file, tolerating the two quirks real SAO packages have:
 * a UTF-8 BOM before the opening brace, and literal control characters inside
 * string values (JSON.parse rejects both). A manifest that is still invalid
 * throws to the caller, which records the row as unreadable.
 */
export function parseManifestJson(text: string): unknown {
  const source = String(text || '').replace(/^﻿/, '')
  try {
    return JSON.parse(source)
  } catch {
    // Only control characters *inside strings* are repaired; the structure
    // still has to parse, so this cannot turn arbitrary text into a manifest.
    const repaired = source.replace(
      /"(?:[^"\\]|\\.)*"/g,
      (literal) => literal.replace(/[\u0000-\u001F]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`),
    )
    return JSON.parse(repaired)
  }
}

/**
 * Scan a single plugins directory and return discovered plugins.
 */
function scanDirectory(dir: string, source: 'global' | 'workspace'): NavPlugin[] {
  if (!fs.existsSync(dir)) return []

  const results: NavPlugin[] = []
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const pluginDir = path.join(dir, entry.name)

      // Look for plugin.json or manifest.json
      let manifestPath = path.join(pluginDir, 'plugin.json')
      if (!fs.existsSync(manifestPath)) {
        manifestPath = path.join(pluginDir, 'manifest.json')
      }
      if (!fs.existsSync(manifestPath)) continue

      try {
        const raw = fs.readFileSync(manifestPath, 'utf-8')
        // v2 accepts SAO's `title` / `description` locale maps and an absent
        // `id`; the folder name stands in for the latter, which is also the
        // plugin's storage origin and URL hash input.
        const { manifest, error: manifestError } = normalizeManifest(parseManifestJson(raw), entry.name)

        if (manifestError) {
          results.push(localizePlugin({
            manifest,
            dirPath: pluginDir,
            entryPath: path.join(pluginDir, manifest.main || 'index.html'),
            source,
            valid: false,
            error: manifestError,
          } as NavPlugin, getCurrentLanguage()))
          continue
        }

        const mainFile = manifest.main || 'index.html'
        const entryPath = path.join(pluginDir, mainFile)
        const valid = fs.existsSync(entryPath)

        results.push(localizePlugin({
          manifest,
          dirPath: pluginDir,
          entryPath,
          source,
          valid,
          error: valid ? undefined : `Main entry file not found: ${mainFile}`,
        } as NavPlugin, getCurrentLanguage()))
      } catch (e) {
        log.warn(`Failed to parse manifest at ${manifestPath}:`, e)
      }
    }
  } catch (err) {
    log.warn(`Failed to scan plugins dir ${dir}:`, err)
  }

  return results
}

/**
 * Rescan all plugin directories and return sorted list.
 */
export function scanAllPlugins(workingDir?: string): NavPlugin[] {
  const globalDir = getGlobalPluginsDir()
  const globalPlugins = scanDirectory(globalDir, 'global')
  const workspaceDir = getWorkspacePluginsDir(workingDir)
  const workspacePlugins = workspaceDir ? scanDirectory(workspaceDir, 'workspace') : []

  // Combine and deduplicate by plugin id (workspace overrides global). Retired
  // ids are dropped before dedup so a workspace copy cannot reintroduce one.
  const map = new Map<string, NavPlugin>()
  for (const p of globalPlugins) {
    if (isHiddenPluginId(p.manifest.id)) continue
    map.set(p.manifest.id, p)
  }
  for (const p of workspacePlugins) {
    if (isHiddenPluginId(p.manifest.id)) continue
    map.set(p.manifest.id, p)
  }

  const list = Array.from(map.values())
  // Sort by order ascending, then name
  list.sort((a, b) => {
    const orderA = a.manifest.order ?? 100
    const orderB = b.manifest.order ?? 100
    if (orderA !== orderB) return orderA - orderB
    return a.manifest.name.localeCompare(b.manifest.name)
  })

  cachedPlugins = list
  return list
}

/**
 * Setup directory watchers for hot-plugging.
 */
function setupWatchers(workingDir?: string): void {
  // Clear existing watchers
  for (const w of watcherList) {
    try {
      w.close()
    } catch {}
  }
  watcherList = []

  const dirsToWatch = [getGlobalPluginsDir()]
  const wsDir = getWorkspacePluginsDir(workingDir)
  if (wsDir && fs.existsSync(wsDir)) {
    dirsToWatch.push(wsDir)
  }

  for (const dir of dirsToWatch) {
    if (!fs.existsSync(dir)) continue
    try {
      const watcher = fs.watch(dir, { recursive: true }, () => {
        // Debounce rescans (300ms)
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          log.info('Detected plugin directory change, rescanning...')
          const updated = localizePlugins(scanAllPlugins(workingDir), getCurrentLanguage())
          if (updateCallback) {
            updateCallback(updated)
          }
        }, 300)
      })
      watcherList.push(watcher)
    } catch (err) {
      log.warn(`Failed to watch plugin directory ${dir}:`, err)
    }
  }
}

/**
 * Initialize NavPluginManager with working directory and update callback.
 */
export function initNavPluginManager(
  getWorkingDir: () => string,
  onUpdate: (plugins: NavPlugin[]) => void
): NavPlugin[] {
  updateCallback = onUpdate
  // Install/upgrade default plugins once per process; rescans stay read-only
  // so a user-deleted default plugin is not reinstalled on every file change.
  const globalDir = getGlobalPluginsDir()
  try {
    fs.mkdirSync(globalDir, { recursive: true })
  } catch {}
  ensureDefaultPlugins(globalDir)
  const workingDir = getWorkingDir()
  currentWorkingDir = workingDir
  const initial = localizePlugins(scanAllPlugins(workingDir), getCurrentLanguage())
  setupWatchers(workingDir)
  return initial
}

/**
 * Return currently cached plugins.
 */
export function listNavPlugins(): NavPlugin[] {
  const plugins = cachedPlugins.length > 0 ? cachedPlugins : scanAllPlugins()
  // The scan already stamped display text with the language current at scan
  // time; re-resolve so a language change between scans still shows through.
  return localizePlugins(plugins, getCurrentLanguage())
}

/**
 * Force manual rescan.
 */
export function reloadNavPlugins(workingDir?: string): NavPlugin[] {
  const plugins = scanAllPlugins(workingDir)
  const rows = localizePlugins(plugins, getCurrentLanguage())
  if (updateCallback) {
    updateCallback(rows)
  }
  return rows
}

/**
 * Open plugin folder in OS file explorer.
 */
export function openPluginFolder(pluginId?: string): boolean {
  if (pluginId) {
    // Only open a directory the scanner actually discovered. Never join the
    // caller-supplied id onto a base directory: shell.openPath() launches
    // executables on Windows, so a traversal id would be arbitrary code execution.
    const plugin = cachedPlugins.find(p => p.manifest.id === pluginId || path.basename(p.dirPath) === pluginId)
    if (plugin && fs.existsSync(plugin.dirPath)) {
      shell.openPath(plugin.dirPath)
      return true
    }
    // Fall back to a rescan so a just-installed plugin is still found.
    const rescanned = scanAllPlugins(currentWorkingDir)
    const found = rescanned.find(p => p.manifest.id === pluginId || path.basename(p.dirPath) === pluginId)
    if (found && fs.existsSync(found.dirPath)) {
      shell.openPath(found.dirPath)
      return true
    }
  }
  // If not found, open the global plugins folder
  const globalDir = getGlobalPluginsDir()
  if (fs.existsSync(globalDir)) {
    shell.openPath(globalDir)
    return true
  }
  return false
}
