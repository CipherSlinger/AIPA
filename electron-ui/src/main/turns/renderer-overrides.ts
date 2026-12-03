/**
 * The per-conversation choices the chat renderer persists in localStorage.
 *
 * Persona, model and effort are deliberately *conversation* state, not global
 * preferences: `useStreamJson` reads the store fields at send time and the chat
 * store mirrors them to `aipa:session-persona|model|effort:<id>`. Main cannot
 * import the renderer's store, but every `file://` page in this app shares the
 * same storage partition (verified by `.scratch/wave55/parity/fileorigin-probe.js`),
 * so asking the pet panel's own page for these keys is the narrowest way to
 * send a turn with the values the renderer would use — without copying the
 * renderer's state into a second main-side store.
 *
 * Reads are best-effort: a surface whose origin cannot see the renderer's
 * storage (a dev `localhost` renderer) yields no overrides, and the turn falls
 * back to global prefs exactly as it did before.
 *
 * Electron-free by construction; the caller passes any object with the two
 * WebContents members used here, so a plain Node harness can drive it.
 */
import { validateModelName } from '../utils/validate'
import type { TurnOverrides } from './turn-assembly'

/** The only slice of `WebContents` this reader needs. */
export interface OverrideSource {
  isDestroyed(): boolean
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

const EFFORT_VALUES = new Set(['low', 'medium', 'high', 'max'])

/** Values from the panel payload or the persisted records, untrusted. */
export function sanitizeTurnOverrides(raw: Record<string, unknown>): TurnOverrides {
  const overrides: TurnOverrides = {}
  if (typeof raw.personaId === 'string') {
    const personaId = raw.personaId.trim()
    if (personaId && personaId.length <= 200) overrides.personaId = personaId
  }
  if (typeof raw.modelOverride === 'string') {
    const model = raw.modelOverride.trim()
    if (model && model.length <= 128) {
      try {
        validateModelName(model)
        overrides.modelOverride = model
      } catch { /* an invalid stored id is dropped, not turned into a failed send */ }
    }
  }
  if (typeof raw.effortOverride === 'string' && EFFORT_VALUES.has(raw.effortOverride)) {
    overrides.effortOverride = raw.effortOverride
  }
  return overrides
}

/**
 * Read the renderer-written records for `sessionId` from the panel's storage.
 * The script is static and the session id is JSON-encoded, never interpolated
 * as code.
 */
export async function readRendererTurnOverrides(
  sender: OverrideSource,
  sessionId: string | null,
): Promise<TurnOverrides> {
  if (!sessionId || sender.isDestroyed()) return {}
  const keys = {
    personaId: `aipa:session-persona:${sessionId}`,
    modelOverride: `aipa:session-model:${sessionId}`,
    effortOverride: `aipa:session-effort:${sessionId}`,
  }
  const script = `(() => { try {
    const read = (key) => { try { return localStorage.getItem(key) } catch (e) { return null } };
    return {
      personaId: read(${JSON.stringify(keys.personaId)}),
      modelOverride: read(${JSON.stringify(keys.modelOverride)}),
      effortOverride: read(${JSON.stringify(keys.effortOverride)}),
    };
  } catch (e) { return null } })()`
  try {
    const raw = await sender.executeJavaScript(script, true)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return sanitizeTurnOverrides(raw as Record<string, unknown>)
  } catch {
    return {}
  }
}
