// The desktop pet's notification history.
//
// Attention bubbles are transient by design: once the user dismisses one, the
// fact that it ever appeared is gone. That is fine for an approval (the
// request itself is retracted when answered), but not for everything the pet
// says — a scheduled run that finished while the user was away, a boot
// greeting, a context warning. This store is the pet's own memory of what it
// announced, kept beside the other main-process JSON stores rather than in
// renderer prefs because the pet and the attention queue both write it from
// main.
//
// The rules are deliberately boring:
//   - newest first, hard cap 50, no unbounded growth from a chatty night;
//   - a repeated identical notice within a few seconds refreshes one record
//     instead of stacking (the attention queue already coalesces its own
//     kinds; this catches the transient notices that go around it);
//   - records start unread and gain a `readAt` when the notice centre shows
//     them, so the pet menu can carry an unread badge without a second store;
//   - a corrupt file fails open to an empty history and is left on disk for
//     inspection — losing the pet's memory must never stop the pet.
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from './utils/logger'

const log = createLogger('clawd-notifications')

const STORE_VERSION = 1
export const MAX_CLAWD_NOTICES = 50
const MAX_TEXT = 600
/**
 * A notice body is not the same kind of text as its detail/meta. The bubble
 * clips the body to fit a card, but the log's Copy must return what the engine
 * said; the quick-command reply alone can run past the old 600. This is a
 * runaway guard for a 50-record file, not a display width.
 */
const MAX_MESSAGE_TEXT = 20_000
const DEDUPE_WINDOW_MS = 3_000

/**
 * Change listeners. The pet's notice lamp is drawn from this file, but it
 * lives in another module; this is the one signal every mutation (a notice
 * recorded, marked read, removed, cleared or restored) reaches, so the lamp
 * never has to re-derive the unread count from a list of callers.
 */
type ClawdNoticesListener = () => void
const noticesListeners = new Set<ClawdNoticesListener>()

export function onClawdNoticesChanged(listener: ClawdNoticesListener): () => void {
  if (typeof listener !== 'function') return () => {}
  noticesListeners.add(listener)
  return () => { noticesListeners.delete(listener) }
}

function notifyNoticesChanged(): void {
  for (const listener of noticesListeners) {
    try { listener() } catch (err) {
      // A listener is a convenience (the lamp); a bad one must not fail the
      // write that the history actually needed.
      log.warn('notice change listener failed:', err)
    }
  }
}

/**
 * One thing the pet announced. `kind` mirrors the bubble kind vocabulary —
 * what the card looked like. `sourceKind` remembers which attention kind
 * raised it, because several surfaces can share one bubble kind (the weekly
 * review and the evening wrap both look like `review`) and the log needs that
 * distinction to route a click back to the window the card mirrors.
 */
export interface ClawdNoticeRecord {
  id: string
  kind: string
  /** The attention kind that raised the card (`task-review`, `day-wrap`, …). */
  sourceKind?: string
  title: string
  message: string
  detail?: string
  /** Epoch ms when it was shown. */
  at: number
  /**
   * Epoch ms when the notice centre first showed it. Absent means unread; the
   * field is only ever added, never cleared, so "read" survives a refresh of a
   * deduped notice and cannot flicker back to unread.
   */
  readAt?: number
  /** Openable AIPA session id, when the notice is about a conversation. */
  sessionId?: string
  /** Plugin that owns the job, for plugin notices. */
  pluginId?: string
  /** Action id the user chose, when they chose one. */
  action?: string
  /**
   * False when the notice could not be displayed — an actionable card already
   * owned the bubble. The record still exists and counts as unread; absence
   * means it was spoken (or the field predates this marker).
   */
  spoken?: boolean
}

interface StoreShape {
  version: number
  notices: ClawdNoticeRecord[]
}

/**
 * Where the history lives, or null when Electron cannot answer yet (the
 * harnesses that load this module with a stub `app`, or a path failure).
 * A missing store must never break the bubble that was about to be shown.
 */
function storePath(): string | null {
  try {
    return path.join(app.getPath('userData'), 'clawd-notifications.json')
  } catch {
    return null
  }
}

function cleanText(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function optionalText(value: unknown, max = MAX_TEXT): string | undefined {
  const text = cleanText(value, max)
  return text ? text : undefined
}

function normalizeRecord(value: unknown): ClawdNoticeRecord | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = cleanText(raw.id, 80)
  const title = cleanText(raw.title, 200)
  if (!id || !title) return null
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0
  if (at <= 0) return null
  // Only a positive timestamp counts. Anything else (a hand-edited file, an
  // older version) leaves the notice unread, which is the safe default.
  const readAt = typeof raw.readAt === 'number' && Number.isFinite(raw.readAt) && raw.readAt > 0
    ? raw.readAt
    : undefined
  const detail = optionalText(raw.detail)
  const sessionId = optionalText(raw.sessionId, 200)
  const pluginId = optionalText(raw.pluginId, 200)
  const action = optionalText(raw.action, 40)
  const sourceKind = optionalText(raw.sourceKind, 40)
  return {
    id,
    kind: cleanText(raw.kind, 40) || 'system',
    ...(sourceKind ? { sourceKind } : {}),
    title,
    message: cleanText(raw.message, MAX_MESSAGE_TEXT),
    at,
    ...(readAt ? { readAt } : {}),
    ...(detail ? { detail } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(pluginId ? { pluginId } : {}),
    ...(action ? { action } : {}),
    ...(raw.spoken === false ? { spoken: false } : {}),
  }
}

function readStore(file: string): StoreShape {
  if (!fs.existsSync(file)) return { version: STORE_VERSION, notices: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>
    const list = Array.isArray(parsed.notices) ? parsed.notices : []
    return {
      version: STORE_VERSION,
      notices: list
        .map(normalizeRecord)
        .filter((record): record is ClawdNoticeRecord => record !== null)
        .slice(0, MAX_CLAWD_NOTICES),
    }
  } catch (err) {
    log.warn('Could not read clawd-notifications.json:', err)
    return { version: STORE_VERSION, notices: [] }
  }
}

function writeStore(store: StoreShape, file: string): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: STORE_VERSION, notices: store.notices.slice(0, MAX_CLAWD_NOTICES) }, null, 2),
      'utf-8',
    )
    fs.renameSync(tmp, file)
    return true
  } catch (err) {
    log.warn('Could not write clawd-notifications.json:', err)
    return false
  }
}

export interface ClawdNoticeInput {
  kind?: string
  sourceKind?: string
  title: string
  message?: string
  detail?: string
  sessionId?: string | null
  pluginId?: string | null
  /** False records a notice the bubble could not show (an actionable card was up). */
  spoken?: boolean
  at?: number
}

/**
 * Append one notice, newest first. An identical notice that is still the most
 * recent one and younger than the dedupe window refreshes its timestamp.
 * Returns the stored record (or null when the input has no usable title).
 */
export function recordClawdNotice(input: ClawdNoticeInput): ClawdNoticeRecord | null {
  const title = cleanText(input?.title, 200)
  if (!title) return null
  const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
  const kind = cleanText(input.kind, 40) || 'system'
  const sourceKind = cleanText(input.sourceKind, 40)
  const message = cleanText(input.message, MAX_MESSAGE_TEXT)
  const spoken = input.spoken === false ? false : undefined

  const file = storePath()
  if (!file) return null
  const store = readStore(file)
  const newest = store.notices[0]
  if (
    newest &&
    newest.kind === kind &&
    newest.title === title &&
    newest.message === message &&
    at - newest.at <= DEDUPE_WINDOW_MS
  ) {
    newest.at = at
    // The latest raise decides whether anyone saw it: a blocked repeat stays
    // marked, and a repeat that was actually shown stops claiming it was not.
    if (spoken === false) newest.spoken = false
    else delete newest.spoken
    writeStore(store, file)
    notifyNoticesChanged()
    return newest
  }

  const detail = optionalText(input.detail)
  const sessionId = optionalText(input.sessionId, 200)
  const pluginId = optionalText(input.pluginId, 200)
  const record: ClawdNoticeRecord = {
    id: `notice-${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    ...(sourceKind ? { sourceKind } : {}),
    title,
    message,
    at,
    ...(detail ? { detail } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(pluginId ? { pluginId } : {}),
    ...(spoken === false ? { spoken: false } : {}),
  }
  store.notices = [record, ...store.notices].slice(0, MAX_CLAWD_NOTICES)
  writeStore(store, file)
  notifyNoticesChanged()
  return record
}

/** Newest-first history. Always a fresh array; callers may not mutate the store. */
export function listClawdNotices(file?: string): ClawdNoticeRecord[] {
  const target = file ?? storePath()
  return target ? readStore(target).notices : []
}

/**
 * Mark notices read. With no argument every unread record is marked; with an
 * id list only those records are touched. Already-read records keep their
 * original timestamp, so opening the centre twice does not rewrite the file or
 * make the "read" moment move. Fail-open: a missing store is a no-op.
 */
export function markClawdNoticesRead(ids?: string[]): void {
  const file = storePath()
  if (!file) return
  // An explicit empty list is "mark nothing", not "mark everything" — the
  // distinction matters for an 'open' action that arrives without an id.
  const wanted = Array.isArray(ids) ? new Set(ids.map(id => cleanText(id, 80)).filter(Boolean)) : null
  if (wanted && wanted.size === 0) return

  const store = readStore(file)
  const now = Date.now()
  let changed = false
  for (const notice of store.notices) {
    if (notice.readAt) continue
    if (wanted && !wanted.has(notice.id)) continue
    notice.readAt = now
    changed = true
  }
  if (changed) {
    writeStore(store, file)
    notifyNoticesChanged()
  }
}

/**
 * Mark notices spoken: the pet's bubble (or another surface) has now told the
 * user, so a deferred replay must not say it again. The stored model has no
 * positive marker — absence of `spoken` is what "spoken" looks like — so this
 * removes the `spoken: false` marker rather than adding a new field. Unknown
 * ids are ignored; returns how many records actually changed.
 *
 * This is the store's one-way "already said" signal, used by the replay path
 * for the notice that was finally shown and for the older blocked notices it
 * passes over. A record stays in the log either way: the marker changes, the
 * row does not.
 */
export function markClawdNoticesSpoken(ids: string[]): number {
  const wanted = new Set(
    (Array.isArray(ids) ? ids : []).map(id => cleanText(id, 80)).filter(Boolean),
  )
  if (wanted.size === 0) return 0
  const file = storePath()
  if (!file) return 0
  const store = readStore(file)
  let changed = 0
  for (const notice of store.notices) {
    if (notice.spoken !== false || !wanted.has(notice.id)) continue
    delete notice.spoken
    changed += 1
  }
  if (changed > 0) writeStore(store, file)
  return changed
}

/** How many records the user has not opened yet. */
export function getUnreadClawdNoticeCount(): number {
  const file = storePath()
  if (!file) return 0
  return readStore(file).notices.reduce((count, notice) => count + (notice.readAt ? 0 : 1), 0)
}

/**
 * Forget one record by id. Used by the notice centre's per-row dismiss control,
 * which removes a row rather than merely marking it read. Returns false when
 * the id is unknown so the caller can skip a redundant repaint.
 */
export function removeClawdNotice(id: string): boolean {
  const target = cleanText(id, 80)
  if (!target) return false
  const file = storePath()
  if (!file) return false
  const store = readStore(file)
  const notices = store.notices.filter(notice => notice.id !== target)
  if (notices.length === store.notices.length) return false
  writeStore({ version: STORE_VERSION, notices }, file)
  notifyNoticesChanged()
  return true
}

/** Remove every record. The file is rewritten empty rather than deleted so a
 *  concurrent reader never sees a half-written or missing store. */
export function clearClawdNotices(file?: string): void {
  const target = file ?? storePath()
  if (!target) return
  writeStore({ version: STORE_VERSION, notices: [] }, target)
  notifyNoticesChanged()
}

export interface ClawdNoticeRestoreResult {
  /** False only when the store could not be written; the caller may retry. */
  ok: boolean
  /** How many records were merged in before the 50-record cap was applied. */
  restored: number
}

/**
 * Put notices removed by Clear all back into the store. This is deliberately
 * not `recordClawdNotice` in a loop: restored records must keep their original
 * ids and `at` values, so the page restores the same rows rather than a fresh
 * copy. Merging and slicing match the store's ordinary newest-first rule, so a
 * log that filled up in the meantime keeps its newest 50 and the oldest lose.
 * Records already present (an id a page somehow re-sent) are skipped instead of
 * duplicated.
 */
export function restoreClawdNotices(records: ClawdNoticeRecord[]): ClawdNoticeRestoreResult {
  const file = storePath()
  if (!file) return { ok: false, restored: 0 }
  const store = readStore(file)
  const seen = new Set(store.notices.map(notice => notice.id))
  const restored: ClawdNoticeRecord[] = []
  for (const value of Array.isArray(records) ? records : []) {
    const record = normalizeRecord(value)
    if (!record || seen.has(record.id)) continue
    seen.add(record.id)
    restored.push(record)
  }
  if (restored.length === 0) return { ok: true, restored: 0 }
  const merged = [...store.notices, ...restored]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_CLAWD_NOTICES)
  const ok = writeStore({ version: STORE_VERSION, notices: merged }, file)
  if (ok) notifyNoticesChanged()
  return { ok, restored: ok ? restored.length : 0 }
}
