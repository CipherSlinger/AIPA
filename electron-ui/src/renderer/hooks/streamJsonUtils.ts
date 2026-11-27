import { usePrefsStore } from '../store'
import type { ApiKeyEntry } from '../types/app.types'

export function sendCompletionNotification(title: string, summary: string, sessionId?: string) {
  // A finished turn is worth saying out loud even when the user is looking at
  // the window: the pet's card is the announcement, and main decides whether it
  // speaks or a native notification does. Main also knows whether the window is
  // focused, so the "don't toast someone who is already watching" decision is
  // made there rather than by silently dropping the event here.
  if (usePrefsStore.getState().prefs.desktopNotifications === false) return

  const focused = document.hasFocus()
  // Use Electron native notification (click-to-focus) instead of Web Notification API
  try {
    // The session id lets the main process suppress this only when the pet is
    // already alerting about *this* session — without it, one failure would
    // mute every unrelated completion for the next few seconds.
    window.electronAPI.windowShowNotification({
      title,
      body: summary.slice(0, 100),
      sessionId,
    })
    // Only flash the taskbar when the user is elsewhere; flashing a window that
    // already has focus is just a distraction.
    if (!focused) window.electronAPI.windowFlashFrame(true)
  } catch {
    // Fallback to Web Notification API if IPC fails
    if (!('Notification' in window)) return
    if (Notification.permission === 'granted') {
      new Notification(title, { body: summary.slice(0, 100) })
    } else if (Notification.permission === 'default') {
      Notification.requestPermission().then(perm => {
        if (perm === 'granted') {
          new Notification(title, { body: summary.slice(0, 100) })
        }
      })
    }
  }
}

/** Play a subtle completion chime using Web Audio API */
export function playCompletionSound() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)

    // Two-tone chime: C5 then E5
    osc.type = 'sine'
    osc.frequency.setValueAtTime(523.25, ctx.currentTime)       // C5
    osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.12) // E5
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35)

    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.35)
    osc.onended = () => ctx.close()
  } catch {
    // Audio not available (e.g., no audio output device)
  }
}

/**
 * The pool entry the next turn will use, if any.
 *
 * Exactly the entry `getActiveApiKey` reads its key from: the entry named by
 * `activeApiKeyId` when it is still enabled and has quota left, otherwise the
 * first enabled entry. `undefined` means no pool entry is usable, and the
 * single-key `prefs.apiKey` takes over.
 */
export function getActiveKeyEntry(): ApiKeyEntry | undefined {
  const prefs = usePrefsStore.getState().prefs
  const pool = prefs.apiKeyPool || []
  const enabledKeys = pool.filter(k => k.enabled && !k.exhausted)
  if (enabledKeys.length === 0) return undefined
  const active = prefs.activeApiKeyId ? enabledKeys.find(k => k.id === prefs.activeApiKeyId) : undefined
  return active ?? enabledKeys[0]
}

/** Get the currently active API key from pool or fallback to single key */
export function getActiveApiKey(): string {
  // Pool key first; the single key is the fallback when no pool entry is
  // usable. Same precedence as before, now derived from one entry lookup.
  return getActiveKeyEntry()?.apiKey || usePrefsStore.getState().prefs.apiKey || ''
}

/** Mark current active pool key as exhausted and switch to next */
export function rotateApiKey(): boolean {
  const prefs = usePrefsStore.getState().prefs
  const pool = prefs.apiKeyPool || []
  if (pool.length === 0) return false
  const enabledKeys = pool.filter(k => k.enabled && !k.exhausted)
  const currentId = prefs.activeApiKeyId
  const currentIdx = currentId ? enabledKeys.findIndex(k => k.id === currentId) : 0
  // Mark current as exhausted
  const updatedPool = pool.map(k =>
    k.id === (currentId ?? enabledKeys[0]?.id) ? { ...k, exhausted: true } : k
  )
  const remaining = updatedPool.filter(k => k.enabled && !k.exhausted)
  if (remaining.length === 0) {
    usePrefsStore.getState().setPrefs({ apiKeyPool: updatedPool, activeApiKeyId: undefined })
    window.electronAPI.prefsSet('apiKeyPool', updatedPool)
    return false
  }
  const nextKey = remaining[currentIdx < remaining.length ? currentIdx : 0]
  usePrefsStore.getState().setPrefs({ apiKeyPool: updatedPool, activeApiKeyId: nextKey.id })
  window.electronAPI.prefsSet('apiKeyPool', updatedPool)
  window.electronAPI.prefsSet('activeApiKeyId', nextKey.id)
  return true
}
