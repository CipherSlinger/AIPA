/**
 * Filing a task to a department without looking at a folder.
 *
 * The old model made a department's directory the routing key: a conversation
 * that ran in `…/procurement` joined Procurement. That is deliberately gone.
 * A task is now filed by what it is about:
 *
 *   1. an explicit user assignment wins and is never scored;
 *   2. otherwise the department whose `expertise` labels, existing task titles
 *      or name overlap the task's title/brief/labels best;
 *   3. otherwise the task stays unassigned (the inbox).
 *
 * The scorer is deterministic and offline. It is intentionally a small bag of
 * words rather than a model call: the same task and tree must always produce
 * the same filing, and a background pass must not spend tokens to guess.
 *
 * Weights: any expertise hit saturates (3), two existing-title hits saturate
 * (2), any name hit contributes 1. Score is the weighted average over 6, so
 * one expertise match is 0.5, one title match 0.333, a name-only match 0.167.
 * The threshold therefore admits expertise or task-history evidence, not a
 * department whose name merely shares a common word.
 */

export interface TaskFilingInput {
  title: string
  brief?: string
  labels?: readonly string[]
  materialNames?: readonly string[]
}

/** The fields of a department the scorer may read. */
export interface FilingDepartment {
  id: string
  name?: string
  expertise?: readonly string[]
  charter?: string
  handbook?: string
  [key: string]: unknown
}

/** The fields of another task that count as the department's history. */
export interface FilingHistoryTask {
  id: string
  departmentId?: string | null
  title?: string
  brief?: string
  labels?: readonly string[]
}

export interface DepartmentMatch {
  departmentId: string
  /** 0..1, rounded to three decimals for the record. */
  score: number
  /** Tokens that produced the score, strongest field first. */
  matched: string[]
  /** One bounded line naming the evidence, for the task record and the UI. */
  reason: string
}

export const FILING_THRESHOLD = 0.25
/** How many of the newest task titles one department's history contributes. */
export const FILING_HISTORY_TASKS = 20
const MAX_MATCHED_REPORTED = 4

const CJK_RE = /[㐀-鿿豈-﫿]+/g
const LATIN_RE = /[a-z0-9]+/g
const MIN_LATIN_LENGTH = 2

/**
 * File-level nouns that name a format, not the subject of the work. They are
 * stripped only from material file names: a material called
 * `supplier-contract-final-v2.pdf` is Supplier work, not evidence for a desk
 * whose expertise happens to read "final", "v2" or "pdf".
 */
const MATERIAL_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'text', 'rtf',
  'pdf', 'doc', 'docx', 'odt',
  'xls', 'xlsx', 'ods', 'csv', 'tsv',
  'ppt', 'pptx', 'odp',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff', 'heic', 'heif', 'ico',
])
const MATERIAL_FILLER_WORDS = new Set([
  'draft', 'drafts', 'final', 'finals', 'copy', 'copies', 'version', 'versions',
])
/**
 * Chinese material names carry the same status words. CJK runs are tokenised
 * into bigrams, so these are removed from the stem before tokenising rather
 * than filtered per token (a removed bigram could otherwise survive inside a
 * longer word). Mirrored by the renderer's suggestion scorer.
 */
export const CJK_MATERIAL_FILLER_TERMS = ['草案', '最终版', '副本'] as const

function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function latinKey(word: string): string {
  return word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word
}

export interface FilingToken {
  key: string
  text: string
}

/**
 * The one tokeniser both filing and self-organisation use. Latin words keep a
 * plural-stripped key; a CJK run becomes overlapping bigrams so a Chinese title
 * matches without spaces. Exported so the organiser cannot drift into a second,
 * subtly different vocabulary.
 */
export function filingTokens(text: string): FilingToken[] {
  const out: FilingToken[] = []
  const seen = new Set<string>()
  const normalized = normalizeText(text)
  for (const match of normalized.match(LATIN_RE) ?? []) {
    if (match.length < MIN_LATIN_LENGTH) continue
    const key = latinKey(match)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, text: match })
  }
  for (const run of normalized.match(CJK_RE) ?? []) {
    if (run.length === 1) {
      if (seen.has(run)) continue
      seen.add(run)
      out.push({ key: run, text: run })
      continue
    }
    for (let i = 0; i < run.length - 1; i++) {
      const gram = run.slice(i, i + 2)
      if (seen.has(gram)) continue
      seen.add(gram)
      out.push({ key: gram, text: gram })
    }
  }
  return out
}

function stripMaterialExtension(name: string): string {
  const trimmed = name.trim()
  const dot = trimmed.lastIndexOf('.')
  if (dot < 0 || dot === trimmed.length - 1) return trimmed
  const ext = trimmed.slice(dot + 1).toLowerCase()
  return MATERIAL_EXTENSIONS.has(ext) ? trimmed.slice(0, dot) : trimmed
}

function isMaterialFiller(token: FilingToken): boolean {
  return MATERIAL_FILLER_WORDS.has(token.key)
    || MATERIAL_FILLER_WORDS.has(token.text)
    || /^v\d+$/.test(token.text)
}

/**
 * Strip the filler words from a material stem. Latin filler words are removed
 * as tokens after tokenising (so `supplier-contract-final-v2` keeps supplier
 * and contract); CJK filler terms are removed from the text first because a
 * CJK run is split into bigrams and a whole term is not a token.
 */
function stripMaterialFillers(stem: string): string {
  let out = stem
  for (const term of CJK_MATERIAL_FILLER_TERMS) out = out.split(term).join(' ')
  return out
}

/**
 * Tokens from a material file name: the format extension and neutral copy /
 * status words are removed before tokenising. Title, brief and label tokens
 * deliberately do not pass through this filter.
 */
export function materialFilingTokens(name: string): FilingToken[] {
  return filingTokens(stripMaterialFillers(stripMaterialExtension(name)))
    .filter(token => !isMaterialFiller(token))
}

/** The task's own words, strongest first. Duplicate tokens are dropped. */
function queryTokens(input: TaskFilingInput): { tokens: Set<string>; ordered: string[] } {
  const ordered: string[] = []
  const tokens = new Set<string>()
  const addTokens = (source: FilingToken[]) => {
    for (const token of source) {
      if (tokens.has(token.key)) continue
      tokens.add(token.key)
      ordered.push(token.text)
    }
  }
  addTokens(filingTokens(input.title ?? ''))
  addTokens(filingTokens(input.brief ?? ''))
  for (const label of input.labels ?? []) addTokens(filingTokens(label))
  for (const name of input.materialNames ?? []) addTokens(materialFilingTokens(name))
  return { tokens, ordered }
}

function displayName(department: FilingDepartment): string {
  return typeof department.name === 'string' && department.name.trim()
    ? department.name.trim()
    : department.id
}

function historyFor(
  departmentId: string,
  tasks: readonly FilingHistoryTask[] | undefined,
): FilingHistoryTask[] {
  if (!Array.isArray(tasks)) return []
  const owned = tasks.filter(task => task && task.departmentId === departmentId)
  // The caller's task list is already newest-first in practice; a stable slice
  // keeps a deterministic score even when it is not.
  return owned.slice(0, FILING_HISTORY_TASKS)
}

/**
 * Score one department. Missing/empty fields contribute zero, never a guess.
 */
function scoreDepartment(
  department: FilingDepartment,
  query: ReadonlySet<string>,
  history: readonly FilingHistoryTask[],
): { score: number; expertiseHits: string[]; titleHits: string[]; nameHits: string[] } {
  const expertiseHits: string[] = []
  for (const label of department.expertise ?? []) {
    for (const token of filingTokens(label)) {
      if (query.has(token.key) && !expertiseHits.includes(token.text)) {
        expertiseHits.push(token.text)
      }
    }
  }

  const titleHits: string[] = []
  for (const task of history) {
    const source = [task.title ?? '', task.brief ?? '', ...(task.labels ?? [])].join(' ')
    for (const token of filingTokens(source)) {
      if (query.has(token.key) && !titleHits.includes(token.text)) {
        titleHits.push(token.text)
      }
    }
  }

  const nameHits: string[] = []
  for (const token of filingTokens(displayName(department))) {
    if (query.has(token.key) && !nameHits.includes(token.text)) nameHits.push(token.text)
  }

  // Any expertise hit is strong evidence (1); two history hits saturate (1);
  // any name hit is the weakest single signal (1), as weighted below.
  const expertiseScore = expertiseHits.length > 0 ? 1 : 0
  const titleScore = Math.min(1, titleHits.length / 2)
  const nameScore = nameHits.length > 0 ? 1 : 0
  const score = (3 * expertiseScore + 2 * titleScore + nameScore) / 6
  return { score, expertiseHits, titleHits, nameHits }
}

function reasonFor(
  department: FilingDepartment,
  score: number,
  expertiseHits: string[],
  titleHits: string[],
  nameHits: string[],
): string {
  const terms = [...expertiseHits, ...titleHits, ...nameHits].slice(0, MAX_MATCHED_REPORTED)
  const evidence = terms.length ? terms.join(' / ') : 'no shared terms'
  return `Matched ${displayName(department)} (${evidence}; score ${score.toFixed(3)})`
}

/**
 * The best department, or null below the threshold. Deterministic tie-breaks:
 * higher score, then more expertise hits, then more task-history hits, then the
 * lexicographically smaller id. A tree edit cannot change the order of an
 * equally good pair.
 */
export function matchTaskToDepartment(
  input: TaskFilingInput,
  departments: readonly FilingDepartment[],
  tasks?: readonly FilingHistoryTask[],
): DepartmentMatch | null {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title || !Array.isArray(departments) || departments.length === 0) return null
  const { tokens } = queryTokens(input)
  if (tokens.size === 0) return null

  let best: {
    department: FilingDepartment
    score: number
    expertiseHits: string[]
    titleHits: string[]
    nameHits: string[]
  } | null = null

  for (const department of departments) {
    if (!department || typeof department.id !== 'string' || !department.id) continue
    const history = historyFor(department.id, tasks)
    const scored = scoreDepartment(department, tokens, history)
    if (scored.score < FILING_THRESHOLD) continue
    if (
      !best
      || scored.score > best.score
      || (scored.score === best.score && scored.expertiseHits.length > best.expertiseHits.length)
      || (scored.score === best.score && scored.expertiseHits.length === best.expertiseHits.length
        && scored.titleHits.length > best.titleHits.length)
      || (scored.score === best.score && scored.expertiseHits.length === best.expertiseHits.length
        && scored.titleHits.length === best.titleHits.length && department.id < best.department.id)
    ) {
      best = { department, ...scored }
    }
  }

  if (!best) return null
  const matched = [
    ...best.expertiseHits,
    ...best.titleHits,
    ...best.nameHits,
  ]
  return {
    departmentId: best.department.id,
    score: Math.round(best.score * 1000) / 1000,
    matched,
    reason: reasonFor(best.department, best.score, best.expertiseHits, best.titleHits, best.nameHits),
  }
}
