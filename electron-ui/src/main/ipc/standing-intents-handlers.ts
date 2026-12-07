/**
 * IPC for standing intents — event-conditioned reminders.
 *
 * These channels are deliberately narrow:
 *
 *   intents:list    read the validated store (newest first).
 *   intents:create  validate one reminder and write it atomically.
 *   intents:delete  remove one reminder by its generated id.
 *   intents:match   match a raw user prompt, record the fire atomically, and
 *                   return the bounded prompt block plus what matched.
 *
 * `intents:match` is what lets the React chat surface and the pet chat surface
 * use one matcher and one fire budget. It never accepts a caller-supplied
 * clock: cooldown and expiry are judged by main, so a renderer cannot re-fire a
 * reminder by sending a future timestamp.
 */
import {
  buildStandingIntentsBlock,
  createStandingIntent,
  deleteStandingIntent,
  listStandingIntents,
  matchStandingIntents,
} from '../memory/standing-intents'
import { safeHandle } from './register/safe-handle'

/** A prompt longer than this cannot contribute more matchable text. */
const MAX_MATCH_PROMPT_CHARS = 200_000

export function registerStandingIntentHandlers(): void {
  safeHandle('intents:list', () => listStandingIntents())

  safeHandle('intents:create', (_event, raw?: unknown) => createStandingIntent(raw))

  safeHandle('intents:delete', (_event, args: { id?: unknown } = {}) =>
    deleteStandingIntent(args?.id))

  safeHandle('intents:match', (_event, args: { prompt?: unknown } = {}) => {
    const prompt = typeof args?.prompt === 'string'
      ? args.prompt.slice(0, MAX_MATCH_PROMPT_CHARS)
      : ''
    try {
      const matched = matchStandingIntents(prompt)
      return {
        text: buildStandingIntentsBlock(matched),
        matched: matched.map((intent) => ({
          id: intent.id,
          text: intent.text,
          fires: intent.fires,
          maxFires: intent.maxFires,
        })),
      }
    } catch {
      // A failed read/write is no reminder, never a blocked turn.
      return { text: '', matched: [] }
    }
  })
}
