/**
 * The stored `prefs.personas` rows, narrowed defensively for main-process
 * consumers (desk auto-staffing, organiser creation, task agents).
 *
 * Never throws: a missing pref, a corrupt value or an unavailable store reads
 * as an empty catalogue, which callers treat as "nothing to match".
 */
import { getRawPref } from '../config/config-manager'
import type { StoredPersona } from '../automation/persona-plan'

export function readStoredPersonas(): StoredPersona[] {
  try {
    const raw = getRawPref('personas')
    return Array.isArray(raw)
      ? raw.filter((item): item is StoredPersona => !!item && typeof item === 'object' && !Array.isArray(item))
      : []
  } catch {
    return []
  }
}
