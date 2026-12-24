import fs from 'fs'
import path from 'path'
import { app } from 'electron'

/**
 * AIPA's own version.
 *
 * In a packaged build Electron resolves `app.getVersion()` from the app's
 * package.json. In a development run the app entry is `dist/main/index.js`,
 * which has no package.json beside it, so Electron falls back to its own
 * version (e.g. 39.x.y) and every caller — About, settings summary, backups —
 * reports the Electron version as if it were AIPA's. Read the repository's
 * package.json explicitly and use app.getVersion() only as a fallback.
 */
let cached: string | null = null

export function getAppVersion(): string {
  if (cached) return cached
  const candidates = [
    path.join(__dirname, '..', '..', '..', 'package.json'), // dist/main/utils → repo root
    path.join(__dirname, '..', '..', '..', '..', 'package.json'),
  ]
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf-8')
      const parsed = JSON.parse(raw) as { version?: unknown }
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        cached = parsed.version.trim()
        return cached
      }
    } catch {
      // try next candidate
    }
  }
  try {
    cached = app.getVersion()
  } catch {
    cached = 'unknown'
  }
  return cached
}
