/**
 * desktop-widgets.ts — desktop widgets: the persisted state, the narrow IPC
 * surface, the native settings menu and the restore pass at boot.
 *
 * A widget is a nav plugin's own page in a small frameless floating window.
 * The window itself is created by `clawd/src/plugin-surface.js`, because that
 * manager already owns the plugin bridge: the `aipa-plugin:` iframe, the
 * per-plugin `plugin-surface:describe` identity, the manifest permission gate
 * and the `ai.generate` relay. This module never invents a second bridge and
 * never weakens the first one.
 *
 * Main is the source of truth. The renderer (the Plugin Center panel) can only
 * list, create, update, remove and restore — and this module validates every
 * field: the plugin id must be a valid entry from the nav-plugin scan, the drop
 * point is clamped to the display work area, opacity is clamped to 0.3–1, and
 * only the three settings keys exist. The JSON file is written atomically
 * (tmp + rename) and every entry is validated on read; a malformed entry is
 * dropped instead of being trusted.
 *
 * Persistence schema — `userData/desktop-widgets.json`:
 *
 *   {
 *     "version": 1,
 *     "widgets": [
 *       {
 *         "pluginId": "aipa-work-calendar",
 *         "x": 1200, "y": 140,
 *         "width": 420, "height": 520,
 *         "opacity": 0.8,
 *         "focusOnHover": true,
 *         "locked": false
 *       }
 *     ]
 *   }
 *
 * One widget per plugin. Asking to pin a plugin that already has one focuses
 * the existing window and returns `focused: true`; duplicates are never
 * created, and there is no "create another" gesture in the product.
 *
 * Removal rules:
 *   - the native menu's "Remove from desktop" removes the entry and the window;
 *   - Escape / Alt+F4 on the widget removes it too (a closed widget is gone);
 *   - quitting the app and a pet restart keep the entries, so the next launch
 *     restores the same desktop.
 */

import { app, BrowserWindow, Menu, ipcMain, screen } from 'electron'
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from './utils/logger'

const log = createLogger('desktop-widgets')

const STORE_FILE = 'desktop-widgets.json'
const STORE_VERSION = 1
const PLUGIN_ID_RE = /^[A-Za-z0-9._-]{1,120}$/

const DEFAULT_WIDTH = 420
const DEFAULT_HEIGHT = 520
const MIN_WIDTH = 220
const MIN_HEIGHT = 180
const MAX_WIDTH = 1600
const MAX_HEIGHT = 1400
const EDGE_MARGIN = 8
const OPACITY_MIN = 0.3
const OPACITY_MAX = 1
const OPACITY_LEVELS = [0.4, 0.6, 0.8, 1]

export interface DesktopWidgetState {
  pluginId: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
  focusOnHover: boolean
  locked: boolean
}

interface WidgetBounds {
  x: number
  y: number
  width: number
  height: number
}

interface WidgetOpenOptions extends WidgetBounds {
  opacity: number
  focusOnHover: boolean
  locked: boolean
  onMoved?: (bounds: WidgetBounds) => void
  onResized?: (bounds: WidgetBounds) => void
  onClosed?: () => void
  onMenu?: () => void
}

/**
 * The slice of `clawd/src/plugin-surface.js` this module uses. The manager is
 * looked up lazily: the pet may be disabled, or may not have booted yet.
 */
interface WidgetHost {
  openWidget(pluginId: string, options: WidgetOpenOptions): BrowserWindow | null
  closeWidget(pluginId: string): void
  focusWidget(pluginId: string): boolean
  applyWidgetConfig(
    pluginId: string,
    config: { opacity?: number; focusOnHover?: boolean; locked?: boolean },
  ): boolean
  isWidgetOpen(pluginId: string): boolean
  getWidgetWindow(pluginId: string): BrowserWindow | null
  reloadWidget(pluginId: string): boolean
}

type WidgetPatch = { opacity?: number; focusOnHover?: boolean; locked?: boolean }

const MENU_LABELS = {
  en: {
    focusOnHover: 'Focus on hover',
    lock: 'Lock position & size',
    opacity: 'Opacity',
    reload: 'Reload',
    remove: 'Remove from desktop',
  },
  zh: {
    focusOnHover: '悬停时聚焦',
    lock: '锁定位置和大小',
    opacity: '不透明度',
    reload: '重新加载',
    remove: '从桌面移除',
  },
  ko: {
    focusOnHover: '호버 시 포커스',
    lock: '위치 및 크기 잠금',
    opacity: '불투명도',
    reload: '새로고침',
    remove: '바탕화면에서 제거',
  },
}

let states: DesktopWidgetState[] = []
let initialized = false
let loaded = false
let restoreAttempts = 0

function storePath(): string {
  return path.join(app.getPath('userData'), STORE_FILE)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isAppQuitting(): boolean {
  return (globalThis as Record<string, unknown>).__aipaIsQuitting === true
}

/** Only a pet surface may drive widgets; the preload is exposed there alone. */
function petSurfaceSender(event: IpcMainInvokeEvent): boolean {
  let url = ''
  try { url = event.sender.getURL() } catch { return false }
  return url.includes('/pet-surface.html')
}

/** The plugin entry the scanner currently reports, or null. */
function knownPlugin(pluginId: string): boolean {
  if (!PLUGIN_ID_RE.test(pluginId)) return false
  try {
    const plugins = require('./plugins/nav-plugin-manager') as {
      listNavPlugins?: () => Array<{ manifest?: { id?: string }; entryPath?: string; valid?: boolean }>
    }
    if (!plugins || typeof plugins.listNavPlugins !== 'function') return false
    const list = plugins.listNavPlugins()
    return list.some(plugin => plugin
      && plugin.manifest
      && plugin.manifest.id === pluginId
      && plugin.valid !== false
      && typeof plugin.entryPath === 'string')
  } catch {
    return false
  }
}

/** The plugin manager instance, or null while the pet is not up. */
function getHost(): WidgetHost | null {
  const globalHost = (globalThis as Record<string, unknown>).__aipaPluginSurface
  if (globalHost && typeof (globalHost as WidgetHost).openWidget === 'function') {
    return globalHost as WidgetHost
  }
  const read = (): WidgetHost | null => {
    try {
      const mod = require('./clawd/src/plugin-surface') as {
        getActive?: () => WidgetHost | null
      }
      const active = mod && typeof mod.getActive === 'function' ? mod.getActive() : null
      return active && typeof active.openWidget === 'function' ? active : null
    } catch {
      return null
    }
  }
  const existing = read()
  if (existing) return existing
  // The manager is created lazily when the first plugin page opens. Pinning a
  // plugin before that must not silently defer: build the manager now.
  try {
    const integration = require('./clawd-integration') as {
      ensureClawdPluginSurfaceHost?: () => boolean
      isClawdInitialized?: () => boolean
    }
    if (typeof integration.ensureClawdPluginSurfaceHost === 'function') {
      integration.ensureClawdPluginSurfaceHost()
    }
  } catch { /* pet not up yet; the restore pass retries */ }
  return read()
}

// ── Validation ──────────────────────────────────────────────────────────────

function validateState(raw: unknown): DesktopWidgetState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const pluginId = typeof row.pluginId === 'string' ? row.pluginId.trim() : ''
  if (!PLUGIN_ID_RE.test(pluginId)) return null
  return {
    pluginId,
    x: Math.round(finite(row.x, 0)),
    y: Math.round(finite(row.y, 0)),
    width: Math.round(clamp(finite(row.width, DEFAULT_WIDTH), MIN_WIDTH, MAX_WIDTH)),
    height: Math.round(clamp(finite(row.height, DEFAULT_HEIGHT), MIN_HEIGHT, MAX_HEIGHT)),
    opacity: clamp(finite(row.opacity, 1), OPACITY_MIN, OPACITY_MAX),
    focusOnHover: row.focusOnHover !== false,
    locked: row.locked === true,
  }
}

/** Clamp a widget into the work area of the display nearest its top-left. */
function clampToWorkArea(state: DesktopWidgetState): DesktopWidgetState {
  const width = Math.round(clamp(state.width, MIN_WIDTH, MAX_WIDTH))
  const height = Math.round(clamp(state.height, MIN_HEIGHT, MAX_HEIGHT))
  let area = { x: 0, y: 0, width: 1280, height: 800 }
  try {
    const display = screen.getDisplayMatching({
      x: state.x,
      y: state.y,
      width,
      height,
    })
    if (display && display.workArea && display.workArea.width > 0) area = display.workArea
  } catch { /* the display layer may not be ready in a headless harness */ }

  const minX = area.x + EDGE_MARGIN
  const minY = area.y + EDGE_MARGIN
  const maxX = Math.max(minX, area.x + area.width - width - EDGE_MARGIN)
  const maxY = Math.max(minY, area.y + area.height - height - EDGE_MARGIN)
  return {
    ...state,
    width,
    height,
    x: Math.round(clamp(state.x, minX, maxX)),
    y: Math.round(clamp(state.y, minY, maxY)),
  }
}

function defaultPosition(): { x: number; y: number } {
  try {
    const area = screen.getPrimaryDisplay().workArea
    return {
      x: Math.round(area.x + area.width - DEFAULT_WIDTH - 32),
      y: Math.round(area.y + 72),
    }
  } catch {
    return { x: 100, y: 100 }
  }
}

// ── Persistence ─────────────────────────────────────────────────────────────

/** Atomic write: a crash can leave a `.tmp`, never a half-written store. */
function persist(): void {
  const file = storePath()
  const tmp = `${file}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify({ version: STORE_VERSION, widgets: states }, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (err) {
    log.warn('Could not write the desktop widget store:', String(err))
  }
}

/**
 * Read and validate the store. A malformed file is treated as empty; a
 * malformed entry is dropped; an entry whose plugin is no longer installed is
 * dropped too, because a widget without a valid manifest has no page to host.
 */
function loadStates(): void {
  if (loaded) return
  loaded = true
  const file = storePath()
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    states = []
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    log.warn('The desktop widget store is not valid JSON; starting with no widgets')
    states = []
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    states = []
    return
  }
  const rows = (parsed as { widgets?: unknown }).widgets
  if (!Array.isArray(rows)) {
    states = []
    return
  }
  const out: DesktopWidgetState[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const state = validateState(row)
    if (!state) continue
    if (seen.has(state.pluginId)) continue
    if (!knownPlugin(state.pluginId)) {
      log.warn(`Dropping desktop widget for a plugin that is no longer installed: ${state.pluginId}`)
      continue
    }
    seen.add(state.pluginId)
    out.push(state)
  }
  states = out
}

function publicList(): DesktopWidgetState[] {
  loadStates()
  return states.map(state => ({ ...state }))
}

// ── Windows ─────────────────────────────────────────────────────────────────

function openFor(state: DesktopWidgetState): boolean {
  const host = getHost()
  if (!host) return false
  if (!knownPlugin(state.pluginId)) return false
  const clamped = clampToWorkArea(state)
  Object.assign(state, clamped)
  const win = host.openWidget(state.pluginId, {
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    opacity: state.opacity,
    focusOnHover: state.focusOnHover,
    locked: state.locked,
    onMoved: (bounds) => updateBounds(state.pluginId, bounds),
    onResized: (bounds) => updateBounds(state.pluginId, bounds),
    onClosed: () => handleWindowClosed(state.pluginId),
    onMenu: () => showMenu(state.pluginId),
  })
  return !!win
}

function updateBounds(pluginId: string, bounds: WidgetBounds): void {
  const state = states.find(item => item.pluginId === pluginId)
  if (!state) return
  state.x = Math.round(finite(bounds.x, state.x))
  state.y = Math.round(finite(bounds.y, state.y))
  state.width = Math.round(clamp(finite(bounds.width, state.width), MIN_WIDTH, MAX_WIDTH))
  state.height = Math.round(clamp(finite(bounds.height, state.height), MIN_HEIGHT, MAX_HEIGHT))
  persist()
}

function forget(pluginId: string): boolean {
  const index = states.findIndex(item => item.pluginId === pluginId)
  if (index < 0) return false
  states.splice(index, 1)
  persist()
  return true
}

/**
 * A widget window went away. On app quit the entry must survive so the next
 * launch restores the same desktop; a user close (Escape, Alt+F4, the menu's
 * Remove) is a removal and is persisted as such.
 */
function handleWindowClosed(pluginId: string): void {
  if (isAppQuitting()) return
  forget(pluginId)
}

// ── Operations ──────────────────────────────────────────────────────────────

function createWidget(pluginId: string, x?: number, y?: number): Record<string, unknown> {
  loadStates()
  if (!PLUGIN_ID_RE.test(pluginId)) return { ok: false, code: 'invalid_plugin' }
  if (!knownPlugin(pluginId)) return { ok: false, code: 'unknown_plugin' }

  const existing = states.find(item => item.pluginId === pluginId)
  if (existing) {
    const host = getHost()
    const focused = host ? host.focusWidget(pluginId) : false
    if (!focused) openFor(existing)
    return { ok: true, focused: true, pluginId, widget: { ...existing } }
  }

  const base = typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? { x: Math.round(x), y: Math.round(y) }
    : defaultPosition()
  const state = clampToWorkArea({
    pluginId,
    x: base.x,
    y: base.y,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    opacity: 1,
    focusOnHover: true,
    locked: false,
  })
  states.push(state)
  persist()
  const opened = openFor(state)
  return {
    ok: true,
    focused: false,
    created: true,
    deferred: !opened,
    pluginId,
    widget: { ...state },
  }
}

function updateWidget(pluginId: string, patch: WidgetPatch): Record<string, unknown> {
  loadStates()
  const state = states.find(item => item.pluginId === pluginId)
  if (!state) return { ok: false, code: 'missing' }
  let changed = false
  if (typeof patch.opacity === 'number' && Number.isFinite(patch.opacity)) {
    state.opacity = clamp(patch.opacity, OPACITY_MIN, OPACITY_MAX)
    changed = true
  }
  if (typeof patch.focusOnHover === 'boolean') {
    state.focusOnHover = patch.focusOnHover
    changed = true
  }
  if (typeof patch.locked === 'boolean') {
    state.locked = patch.locked
    changed = true
  }
  if (!changed) return { ok: false, code: 'invalid_patch' }
  persist()
  const host = getHost()
  if (host) {
    host.applyWidgetConfig(pluginId, {
      opacity: state.opacity,
      focusOnHover: state.focusOnHover,
      locked: state.locked,
    })
  }
  return { ok: true, pluginId, widget: { ...state } }
}

function removeWidget(pluginId: string): Record<string, unknown> {
  loadStates()
  const existed = forget(pluginId)
  const host = getHost()
  if (host) host.closeWidget(pluginId)
  return { ok: true, removed: existed, pluginId }
}

/**
 * Re-open every persisted widget. Called after the pet boots; if the plugin
 * manager is not up yet, retry briefly rather than losing the desktop.
 */
export function restoreDesktopWidgets(): void {
  loadStates()
  if (!getHost()) {
    if (restoreAttempts < 20) {
      restoreAttempts += 1
      const timer = setTimeout(restoreDesktopWidgets, 500)
      timer.unref?.()
    } else {
      log.warn('Widget host never appeared; widgets will restore on the next launch')
    }
    return
  }
  restoreAttempts = 0
  for (const state of states.slice()) {
    try {
      if (!openFor(state)) log.warn(`Could not restore desktop widget ${state.pluginId}`)
    } catch (err) {
      log.warn(`Restoring desktop widget ${state.pluginId} failed:`, String(err))
    }
  }
}

// ── Native menu ─────────────────────────────────────────────────────────────

function menuLabels(): typeof MENU_LABELS.en {
  let lang = 'en'
  try {
    const integration = require('./clawd-integration') as { getClawdLanguage?: () => string }
    if (integration && typeof integration.getClawdLanguage === 'function') {
      lang = integration.getClawdLanguage() || 'en'
    }
  } catch { /* the pet may be shutting down */ }
  const code = String(lang).toLowerCase()
  if (code.indexOf('zh') === 0) return MENU_LABELS.zh
  if (code.indexOf('ko') === 0) return MENU_LABELS.ko
  return MENU_LABELS.en
}

function showMenu(pluginId: string): void {
  const host = getHost()
  const win = host ? host.getWidgetWindow(pluginId) : null
  if (!host || !win || win.isDestroyed()) return
  const state = states.find(item => item.pluginId === pluginId)
  if (!state) return
  const labels = menuLabels()
  const template: MenuItemConstructorOptions[] = [
    {
      label: labels.focusOnHover,
      type: 'checkbox',
      checked: state.focusOnHover,
      click: (item) => updateWidget(pluginId, { focusOnHover: item.checked }),
    },
    {
      // "Fixed completely": one check turns off both dragging and resizing.
      label: labels.lock,
      type: 'checkbox',
      checked: state.locked,
      click: (item) => updateWidget(pluginId, { locked: item.checked }),
    },
    {
      label: labels.opacity,
      submenu: OPACITY_LEVELS.map(value => ({
        label: `${Math.round(value * 100)}%`,
        type: 'radio' as const,
        checked: Math.abs(state.opacity - value) < 0.02,
        click: () => updateWidget(pluginId, { opacity: value }),
      })),
    },
    { type: 'separator' },
    {
      label: labels.reload,
      click: () => { host.reloadWidget(pluginId) },
    },
    {
      label: labels.remove,
      click: () => removeWidget(pluginId),
    },
  ]
  Menu.buildFromTemplate(template).popup({ window: win })
}

// ── IPC ─────────────────────────────────────────────────────────────────────

function payloadRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}
}

function patchFrom(payload: unknown): WidgetPatch {
  const record = payloadRecord(payload)
  const patch: WidgetPatch = {}
  if (typeof record.opacity === 'number' && Number.isFinite(record.opacity)) {
    patch.opacity = clamp(record.opacity, OPACITY_MIN, OPACITY_MAX)
  }
  if (typeof record.focusOnHover === 'boolean') patch.focusOnHover = record.focusOnHover
  if (typeof record.locked === 'boolean') patch.locked = record.locked
  return patch
}

/**
 * Register the widget IPC. Idempotent: `registerAllHandlers` can run again
 * when a main window appears, and a second registration would throw.
 */
export function initDesktopWidgets(): void {
  if (initialized) return
  initialized = true
  loadStates()

  ipcMain.handle('widgets:list', (event) => {
    if (!petSurfaceSender(event)) return []
    return publicList()
  })

  ipcMain.handle('widgets:create', (event, payload?: unknown) => {
    if (!petSurfaceSender(event)) return { ok: false, code: 'forbidden' }
    const record = payloadRecord(payload)
    const pluginId = typeof record.pluginId === 'string' ? record.pluginId : ''
    const x = typeof record.x === 'number' && Number.isFinite(record.x) ? record.x : undefined
    const y = typeof record.y === 'number' && Number.isFinite(record.y) ? record.y : undefined
    return createWidget(pluginId, x, y)
  })

  ipcMain.handle('widgets:update', (event, payload?: unknown) => {
    if (!petSurfaceSender(event)) return { ok: false, code: 'forbidden' }
    const record = payloadRecord(payload)
    const pluginId = typeof record.pluginId === 'string' ? record.pluginId : ''
    const patch = patchFrom(record.patch)
    if (!Object.keys(patch).length) return { ok: false, code: 'invalid_patch' }
    return updateWidget(pluginId, patch)
  })

  ipcMain.handle('widgets:remove', (event, payload?: unknown) => {
    if (!petSurfaceSender(event)) return { ok: false, code: 'forbidden' }
    const record = payloadRecord(payload)
    const pluginId = typeof record.pluginId === 'string' ? record.pluginId : ''
    if (!PLUGIN_ID_RE.test(pluginId)) return { ok: false, code: 'invalid_plugin' }
    return removeWidget(pluginId)
  })

  ipcMain.handle('widgets:restore', (event) => {
    if (!petSurfaceSender(event)) return { ok: false, code: 'forbidden' }
    restoreDesktopWidgets()
    return { ok: true, widgets: publicList() }
  })
}

/**
 * The widget state is process-wide; the menu and the restore pass read it
 * directly. This export exists for the harness and for a future settings page:
 * it is not reachable from a renderer.
 */
export function listDesktopWidgets(): DesktopWidgetState[] {
  return publicList()
}
