import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from '../utils/logger'
import type { NavPluginManifest } from './nav-plugin-types'

const log = createLogger('default-plugins')

/** Compare dotted versions numerically; missing/invalid parts count as 0. */
function compareVersions(a: string | undefined, b: string | undefined): number {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0)
  const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** The raw manifest fields this module needs; parsed without normalisation. */
type RawManifest = Pick<NavPluginManifest, 'id' | 'version'>

function readInstalledVersion(manifestPath: string): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as RawManifest).version
  } catch {
    return undefined
  }
}

function readInstalledManifest(manifestPath: string): RawManifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as RawManifest
  } catch {
    return undefined
  }
}

/**
 * Bundled plugins that have been retired from the app.
 *
 * `ensureBundledPlugins` only copies: deleting a folder from `builtin/` makes
 * it stop being installed, but an already-installed copy survives forever.
 * These records are the one-time counterpart. A copy is removed only when it
 * is still the pristine bundled one — its manifest id matches and its version
 * is exactly the last shipped version. A user who edited the plugin (bumped
 * the version to keep their changes, or rewrote the manifest) keeps it; the
 * prune never deletes user-modified work. There is no bundle left to compare
 * bytes against, so the recorded version is the fingerprint.
 *
 * `welcome-dashboard` was the old nested "Plugin Hub" page that the Plugin
 * Center replaced. It became a duplicate inside the centre's own list, so it
 * was removed from `builtin/` in the same change that added this record.
 */
const RETIRED_BUNDLED_PLUGINS: ReadonlyArray<{ id: string; lastVersion: string }> = [
  { id: 'welcome-dashboard', lastVersion: '2.0.1' },
]

/**
 * Remove pristine copies of retired bundled plugins. Best-effort: a locked
 * file or an odd manifest is logged and left alone rather than failing boot.
 */
function pruneRetiredBundledPlugins(globalDir: string): void {
  for (const retired of RETIRED_BUNDLED_PLUGINS) {
    try {
      const dir = path.join(globalDir, retired.id)
      if (!fs.existsSync(dir)) continue
      const manifest = readInstalledManifest(path.join(dir, 'plugin.json'))
      // A missing/odd manifest is not a pristine copy; keep it.
      if (!manifest || manifest.id !== retired.id || manifest.version !== retired.lastVersion) continue
      fs.rmSync(dir, { recursive: true, force: true })
      log.info(`Removed retired bundled plugin ${retired.id} v${manifest.version}`)
    } catch (err) {
      log.warn(`Failed to remove retired bundled plugin ${retired.id}:`, err)
    }
  }
}

/**
 * Multi-file plugins shipped with the app (src/main/plugins/builtin/<dir>,
 * copied to dist by `npm run build:plugins`). Installed when missing and
 * upgraded only when the bundled manifest version is newer, so local edits
 * to an up-to-date plugin are never clobbered. Plugin data lives in
 * ~/.aipa/plugin-data and survives upgrades.
 */
function ensureBundledPlugins(globalDir: string): void {
  const bundledRoot = path.join(__dirname, 'builtin')
  if (!fs.existsSync(bundledRoot)) return
  for (const entry of fs.readdirSync(bundledRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    try {
      const src = path.join(bundledRoot, entry.name)
      const bundledVersion = readInstalledVersion(path.join(src, 'plugin.json'))
      const dst = path.join(globalDir, entry.name)
      const installedVersion = readInstalledVersion(path.join(dst, 'plugin.json'))
      if (installedVersion && compareVersions(bundledVersion, installedVersion) <= 0) continue
      fs.cpSync(src, dst, { recursive: true })
      log.info(`Installed bundled plugin ${entry.name} v${bundledVersion} (was ${installedVersion ?? 'none'})`)
    } catch (err) {
      log.warn(`Failed to install bundled plugin ${entry.name}:`, err)
    }
  }
}

/**
 * Ensure bundled plugins (Notes, Work Calendar — all shipped under builtin/)
 * exist in ~/.aipa/plugins, upgrade them when the bundle is newer, and remove
 * pristine copies of retired bundles. Pruning runs after install so a folder
 * this build still ships is never touched.
 */
export function ensureDefaultPlugins(globalDir: string): void {
  try {
    ensureBundledPlugins(globalDir)
  } catch (err) {
    log.warn('ensureDefaultPlugins failed:', err)
  }
  try {
    pruneRetiredBundledPlugins(globalDir)
  } catch (err) {
    log.warn('ensureDefaultPlugins prune failed:', err)
  }
}
