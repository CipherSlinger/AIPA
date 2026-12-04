/**
 * clawd-notice-lamp.ts — the unread-notice lamp drawn above the desktop pet.
 *
 * The lamp mirrors the needs-you badge's contract: main computes a count,
 * applies the "may I be seen?" gate, and pushes it to the hit window. The hit
 * renderer owns the page-local gates (DND and mini mode) because those change
 * with every pointer-state sync, while this module owns "silenced" and the
 * pet being hidden.
 *
 * Updates arrive from:
 *   - `onClawdNoticesChanged` in the notice store (a notice recorded, marked
 *     read, removed, cleared or restored), and
 *   - a slow poll as a safety net for state changes that bypass the store —
 *     chiefly a timed silence expiring on the clock.
 *
 * The module owns no windows and never imports the pet factory; the
 * integration supplies the push closure.
 */

import { createLogger } from './utils/logger'
import { getUnreadClawdNoticeCount } from './clawd-notifications'

const log = createLogger('clawd-notice-lamp')

/** Safety-net cadence. Real changes arrive through the store listener. */
const POLL_MS = 30_000

export interface ClawdNoticeLampOptions {
  /** Hand the count to the pet (0 hides the lamp). */
  push: (count: number) => void
  /** Whether the lamp may be shown at all right now (silence / hidden). */
  canShow: () => boolean
}

let options: ClawdNoticeLampOptions | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
/** Last pushed value; -1 forces the first push even when the count is 0. */
let lastPushed = -1

function desiredCount(): number {
  if (!options) return 0
  try {
    if (!options.canShow()) return 0
    return getUnreadClawdNoticeCount()
  } catch (err) {
    log.warn('notice lamp gate failed:', err)
    return 0
  }
}

/**
 * Recompute and push only when the number the user sees would change. Safe to
 * call before the module is started (no-op), which keeps the store listener
 * wiring unconditional.
 */
export function refreshClawdNoticeLamp(): void {
  if (!options) return
  const count = desiredCount()
  if (count === lastPushed) return
  lastPushed = count
  try {
    options.push(count)
  } catch (err) {
    log.warn('notice lamp push failed:', err)
  }
}

export function startClawdNoticeLamp(opts: ClawdNoticeLampOptions): void {
  stopClawdNoticeLamp()
  options = opts
  lastPushed = -1
  refreshClawdNoticeLamp()
  pollTimer = setInterval(refreshClawdNoticeLamp, POLL_MS)
  // A poll must never be the reason the process stays alive on quit.
  ;(pollTimer as { unref?: () => void }).unref?.()
}

export function stopClawdNoticeLamp(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  options = null
  lastPushed = -1
}
