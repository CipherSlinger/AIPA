import { BrowserWindow } from 'electron'

/**
 * Push a bare "something changed, re-read it" signal to every pet surface — the
 * ring and each standalone surface window. A push that reached only the ring
 * would leave an open surface stale, so both are addressed by the same rule.
 *
 * Producers outside the IPC module (a task-brief save, for example) must use
 * this instead of sending straight to the main window, which is often closed in
 * a pet-only launch. Lives in its own module so the task brief can reach it
 * without importing the whole IPC registry (and the cycle that would create).
 */
export function broadcastToPetSurfaces(channel: string): boolean {
  let delivered = false
  try {
    for (const candidate of BrowserWindow.getAllWindows()) {
      if (candidate.isDestroyed()) continue
      let url = ''
      try { url = candidate.webContents.getURL() } catch { continue }
      if (!url.includes('/pet-menu.html') && !url.includes('/pet-surface.html')) continue
      candidate.webContents.send(channel)
      delivered = true
    }
  } catch { /* no pet window */ }
  return delivered
}
