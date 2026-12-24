// Restricted areas the user has declared off-limits to AIPA.
//
// The file-system gate used to be an allow-list: home, `~/.claude` and folders
// the user granted through an OS dialog. That made every project on another
// drive an explicit exception, and a folder picked once stayed readable even if
// the user later wanted it protected. The model is inverted here: **every path
// is allowed by default**, and only the folders the user explicitly adds to the
// restricted list — together with their subfolders — are refused.
//
// A restricted root blocks the same operations the allow-list did: the file
// gate (`safePath` / `getAllowedFsRoots`), shells and terminals (`shell:exec`,
// `pty:create`), engine/chat/task working directories, git status and diffs,
// file watching, task materials, plugin folder scans and the rest of the
// main-process path consumers.
//
// The list is recorded where the consent happened: the main process, when the
// user answers an OS folder dialog. The renderer cannot add a restricted root
// by asking; it can only withdraw one. Kept free of electron-store so the gate's
// call sites stay loadable in pure harnesses: `configureRestrictedRoots` is
// called once at startup with the persisted list and a callback that writes it
// back.
//
// Normalization is deliberately simple and predictable:
//   - paths are resolved and trailing separators dropped (a drive root keeps
//     its separator: `C:\`, never `C:`);
//   - Windows folds case; other platforms do not;
//   - a folder already covered by a restricted root is skipped;
//   - adding a parent of existing entries replaces those entries with the
//     parent, so the stored list never holds a redundant child.

import path from 'path'

/** Restricted roots, in the order they were added. */
let restricted: string[] = []

/** How a new/changed list reaches disk. Set once, at startup. */
let persist: ((roots: string[]) => void) | null = null

/** Listeners told when the list changed, so live watchers can let go. */
const changeListeners = new Set<() => void>()

/**
 * Resolve and fold a folder for comparison.
 *
 * Windows paths are case-insensitive, so they fold to lower case; other
 * platforms do not, and folding there would merge two real folders. Trailing
 * separators are dropped so `D:\work` and `D:\work\` are one area. A drive root
 * keeps its separator, because `C:` resolves to the current directory on that
 * drive rather than the root.
 */
export function normalizeRestrictedRoot(dir: string): string {
  const resolved = path.resolve(dir)
  const root = path.parse(resolved).root
  let trimmed = resolved
  while (trimmed.length > root.length && /[\\/]$/.test(trimmed)) {
    trimmed = trimmed.slice(0, -1)
  }
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/** Is `target` equal to or inside `root`? Both must already be normalized. */
function isWithinNormalized(root: string, target: string): boolean {
  if (target === root) return true
  if (root.endsWith(path.sep)) return target.startsWith(root)
  return target.startsWith(root + path.sep)
}

/** True when `dir` is covered by an existing restricted entry. */
function isCoveredByList(list: readonly string[], dir: string): boolean {
  const key = normalizeRestrictedRoot(dir)
  return list.some(entry => isWithinNormalized(normalizeRestrictedRoot(entry), key))
}

/**
 * Deduplicate and fold an initial list, dropping blank/non-string entries and
 * children already covered by a parent. Order of the surviving entries is kept.
 */
function normalizeInitialList(initial: readonly unknown[] | null | undefined): string[] {
  const cleaned: string[] = []
  for (const entry of Array.isArray(initial) ? initial : []) {
    if (typeof entry !== 'string' || !entry.trim() || !path.isAbsolute(entry.trim())) continue
    const resolved = path.resolve(entry.trim())
    const key = normalizeRestrictedRoot(resolved)
    if (isCoveredByList(cleaned, resolved)) continue
    // A new entry may be a parent of entries already collected; replace those.
    for (let i = cleaned.length - 1; i >= 0; i -= 1) {
      if (isWithinNormalized(key, normalizeRestrictedRoot(cleaned[i]))) cleaned.splice(i, 1)
    }
    cleaned.push(resolved)
  }
  return cleaned
}

function notifyChanged(): void {
  for (const listener of [...changeListeners]) {
    try {
      listener()
    } catch {
      // A listener is a live-watcher refresh; one failing must not undo a change.
    }
  }
}

/**
 * Subscribe to list changes. Returns an unsubscribe function.
 */
export function onRestrictedRootsChanged(listener: () => void): () => void {
  if (typeof listener !== 'function') return () => {}
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}

/**
 * Wire the persisted list in. Called once, from IPC registration, before any
 * handler can consult the gate. Replacing the callback keeps a second call
 * (a test harness, a reload) from stacking writers.
 */
export function configureRestrictedRoots(
  initial: readonly string[] | null | undefined,
  persistRoots: ((roots: string[]) => void) | null,
): void {
  restricted = normalizeInitialList(initial)
  persist = typeof persistRoots === 'function' ? persistRoots : null
  notifyChanged()
}

/** Every restricted folder, in add order. A copy: callers cannot edit the list. */
export function getRestrictedRoots(): string[] {
  return restricted.slice()
}

/**
 * True when `p` is a restricted root itself or lies inside one.
 *
 * Purely lexical, like `safePath`: `path.resolve` folds `..` and relative
 * segments first, and containment is separator-aware so `C:\foo` blocks
 * `C:\foo\bar` but not the sibling `C:\foobar`.
 */
export function isRestrictedPath(p: string): boolean {
  if (typeof p !== 'string' || !p.trim()) return false
  let key: string
  try {
    key = normalizeRestrictedRoot(p)
  } catch {
    return false
  }
  return restricted.some(entry => isWithinNormalized(normalizeRestrictedRoot(entry), key))
}

/**
 * Record a folder the user chose to restrict.
 *
 * Returns `{ added, replaced }`: `added` is true when the list changed (the
 * folder became a new root, or its parent replaced one or more existing
 * entries); `replaced` names the child entries a parent swallowed. A folder
 * already covered by an existing root is skipped. A path that is not absolute
 * is refused: `path.resolve` would silently anchor it to the process's cwd,
 * which is not a folder the user picked.
 */
export function addRestrictedRoot(dir: string): { added: boolean; replaced: string[] } {
  if (typeof dir !== 'string' || !dir.trim() || !path.isAbsolute(dir.trim())) {
    return { added: false, replaced: [] }
  }
  const resolved = path.resolve(dir.trim())
  const key = normalizeRestrictedRoot(resolved)
  if (isCoveredByList(restricted, resolved)) {
    return { added: false, replaced: [] }
  }
  const replaced: string[] = []
  const next: string[] = []
  for (const entry of restricted) {
    if (isWithinNormalized(key, normalizeRestrictedRoot(entry))) {
      replaced.push(entry)
    } else {
      next.push(entry)
    }
  }
  next.push(resolved)
  restricted = next
  try {
    persist?.(restricted.slice())
  } catch {
    // A failed write must not undo the restriction in this session: the folder
    // is still one the user picked, and the next startup is the only thing that
    // loses it. Callers are not told, because nothing about this turn is wrong.
  }
  notifyChanged()
  return { added: true, replaced }
}

/**
 * Drop a restricted folder, matching its normalized spelling. Returns true only
 * when an entry was actually removed. A child path covered by a parent is not
 * an entry of its own, so removing it returns false rather than silently
 * lifting the parent's restriction.
 */
export function forgetRestrictedRoot(dir: string): boolean {
  if (typeof dir !== 'string' || !dir.trim()) return false
  let key: string
  try {
    key = normalizeRestrictedRoot(dir)
  } catch {
    return false
  }
  const next = restricted.filter(entry => normalizeRestrictedRoot(entry) !== key)
  if (next.length === restricted.length) return false
  restricted = next
  try {
    persist?.(restricted.slice())
  } catch {
    // As above: the session's gate is already changed, which is the direction
    // the user asked for.
  }
  notifyChanged()
  return true
}

/**
 * Clear every restricted root at once, for "reset preferences".
 *
 * Clearing the stored pref alone would not be enough: the in-memory list is
 * what the gate reads, and the next add/remove would write that list straight
 * back over the cleared file.
 */
export function clearRestrictedRoots(): number {
  const count = restricted.length
  if (count === 0) return 0
  restricted = []
  try {
    persist?.([])
  } catch {
    // The session is already changed; a failed write leaves the file stale.
  }
  notifyChanged()
  return count
}