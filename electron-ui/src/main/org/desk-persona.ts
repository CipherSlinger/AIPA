/**
 * Auto-staff a brand-new department with the persona that fits its desk.
 *
 * A department is a desk, and every desk should be played by an agent even
 * before the user picks one by hand. This helper is deliberately conservative:
 *
 *   * it only answers for a node that has no explicit `defaultPersonaId`;
 *   * a `company` container is not a desk and never gets an agent;
 *   * a pinned desk (Undo restored an organiser-created node) is left alone;
 *   * only a clear match counts — one persona with the highest score, never a
 *     tie or a vague word;
 *   * no match returns nothing rather than guessing an unrelated persona.
 *
 * Two signals can match, in either language:
 *
 *   1. identity — a distinctive word shared by the persona's `presetKey`, id
 *      or name and the department's `kind`, `name` or bilingual `presetName`
 *      (so a custom "Finance Agent" persona meets the Finance desk);
 *   2. a small built-in map from the known persona preset keys to the desk
 *      words that clearly name that kind of work (Writing -> writingCoach,
 *      Research -> researchAnalyst, Design -> creativePartner, Study ->
 *      studyTutor, Productivity -> productivityCoach).
 *
 * Pure and Electron-free so the renderer and plain Node harnesses can reuse
 * the exact same matching rules as main.
 */
import { filingTokens } from './task-filing'

export interface DeskPersonaCandidate {
  id?: unknown
  name?: unknown
  presetKey?: unknown
}

export interface DeskPersonaDepartment {
  name?: unknown
  /** The bilingual template name; both languages are signals. */
  presetName?: unknown
  kind?: unknown
  /** An explicit choice is never overridden. */
  defaultPersonaId?: unknown
  /** An undo-restored desk is pinned and must stay untouched. */
  organiser?: unknown
}

export interface DeskPersonaMatch {
  personaId: string
  /** How the match was found: a shared identity word, the preset map, or both. */
  source: 'identity' | 'preset' | 'both'
  /** The distinctive token(s) / keyword(s) that matched. */
  matched: string[]
}

const MAX_PERSONA_ID_CHARS = 200
const IDENTITY_TOKEN_SCORE = 10
const PRESET_MATCH_SCORE = 5

/**
 * Desk words for the built-in persona presets, English and Chinese. Kept
 * narrow on purpose: generic work words ("product", "operations") are omitted
 * so an unrelated desk is never staffed by a preset it only vaguely resembles.
 */
const PRESET_DESK_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  writingCoach: [
    'writing', 'writer', 'copywriting', 'editorial', 'copy editing', 'content',
    '写作', '论文', '文案', '编辑', '内容',
  ],
  researchAnalyst: [
    'research', 'analyst', 'analysis', 'analytics', 'data analysis',
    '研究', '调研', '分析',
  ],
  creativePartner: [
    'creative', 'design', 'designer', 'brainstorm', 'ideation', 'visual design',
    '创意', '设计', '头脑风暴',
  ],
  studyTutor: [
    'study', 'study design', 'tutor', 'teaching', 'learning', 'education', 'training',
    '学习', '教学', '教育', '培训',
  ],
  productivityCoach: [
    'productivity', 'planning', 'project management', 'workflow', 'scheduling',
    '效率', '规划', '项目管理', '工作流',
  ],
}

/**
 * Role and container words. Dropped from both sides before comparing identity
 * tokens, so "Shared Expert" does not match "Expert Desk" and "Alpha Team"
 * does not match "Team Lead".
 */
const GENERIC_TOKENS = new Set([
  'agent', 'assistant', 'expert', 'specialist', 'coach', 'partner', 'analyst',
  'tutor', 'advisor', 'manager', 'lead', 'helper', 'persona', 'person', 'bot',
  'ai', 'pro',
  'department', 'dept', 'team', 'group', 'studio', 'company', 'office', 'desk',
  'unit', 'division', 'section', 'hub', 'center', 'centre', 'branch', 'works',
  'corp', 'inc', 'ltd', 'the', 'and', 'of', 'for', 'co',
  '部门', '团队', '公司', '小组', '中心', '教练', '专家', '助手', '顾问', '经理', '主管',
])

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** `researchAnalyst` tokenises as research + analyst rather than one word. */
function splitCamel(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

function departmentSignals(node: DeskPersonaDepartment): string[] {
  const signals: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) signals.push(normalize(value))
  }
  add(node.name)
  const preset = node.presetName
  if (typeof preset === 'string') add(preset)
  else if (preset && typeof preset === 'object' && !Array.isArray(preset)) {
    const pair = preset as Record<string, unknown>
    add(pair.en)
    add(pair.zh)
  }
  add(node.kind)
  return signals
}

function identityTokens(texts: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const text of texts) {
    for (const token of filingTokens(text)) {
      if (token.key.length < 2) continue
      if (GENERIC_TOKENS.has(token.key) || GENERIC_TOKENS.has(token.text)) continue
      out.add(token.key)
    }
  }
  return out
}

/** All tokens, including role words, for matching preset keywords like "analyst". */
function allTokens(texts: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const text of texts) {
    for (const token of filingTokens(text)) {
      if (token.key.length < 2) continue
      out.add(token.key)
    }
  }
  return out
}

function personaIdentityTokens(persona: DeskPersonaCandidate): Set<string> {
  const texts: string[] = []
  const presetKey = nonEmptyString(persona.presetKey)
  if (presetKey) texts.push(splitCamel(presetKey))
  const name = nonEmptyString(persona.name)
  if (name) texts.push(name)
  const id = nonEmptyString(persona.id)
  if (id) texts.push(splitCamel(id))
  return identityTokens(texts)
}

function keywordMatches(
  signals: readonly string[],
  deptTokens: ReadonlySet<string>,
  keyword: string,
): boolean {
  const norm = normalize(keyword)
  if (!norm) return false
  if (/^[a-z0-9]+$/.test(norm)) {
    for (const token of filingTokens(norm)) {
      if (deptTokens.has(token.key)) return true
    }
    return false
  }
  if (/^[a-z0-9 ]+$/.test(norm)) {
    const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`)
    return signals.some(signal => pattern.test(signal))
  }
  return signals.some(signal => signal.includes(norm))
}

/**
 * Match a brand-new desk against the persona catalogue. Returns undefined when
 * the node already names a persona, is pinned or a company, matches no persona,
 * or two personas tie for the best score.
 */
export function matchDeskPersona(
  node: DeskPersonaDepartment,
  personas: readonly DeskPersonaCandidate[],
): DeskPersonaMatch | undefined {
  if (!node || typeof node !== 'object') return undefined
  if (nonEmptyString(node.defaultPersonaId)) return undefined
  const organiser = node.organiser
  if (
    organiser && typeof organiser === 'object' && !Array.isArray(organiser)
    && (organiser as Record<string, unknown>).pinned === true
  ) return undefined
  if (nonEmptyString(node.kind) === 'company') return undefined

  const signals = departmentSignals(node)
  if (signals.length === 0) return undefined
  if (!Array.isArray(personas) || personas.length === 0) return undefined
  const deptTokens = identityTokens(signals)
  const keywordTokens = allTokens(signals)

  interface Scored {
    match: DeskPersonaMatch
    score: number
    order: number
  }
  const scored: Scored[] = []
  const seenIds = new Set<string>()

  for (let index = 0; index < personas.length; index++) {
    const persona = personas[index]
    if (!persona || typeof persona !== 'object' || Array.isArray(persona)) continue
    const personaId = nonEmptyString(persona.id)
    if (!personaId || personaId.length > MAX_PERSONA_ID_CHARS || seenIds.has(personaId)) continue
    seenIds.add(personaId)

    const matched: string[] = []
    let identityScore = 0
    if (deptTokens.size > 0) {
      for (const token of personaIdentityTokens(persona)) {
        if (!deptTokens.has(token)) continue
        matched.push(token)
        identityScore += IDENTITY_TOKEN_SCORE
      }
    }

    let presetScore = 0
    const presetKey = nonEmptyString(persona.presetKey)
    const keywords = presetKey ? PRESET_DESK_KEYWORDS[presetKey] : undefined
    if (keywords) {
      let best: string | undefined
      for (const keyword of keywords) {
        if (!keywordMatches(signals, keywordTokens, keyword)) continue
        const norm = normalize(keyword)
        if (!best || norm.length > normalize(best).length) best = norm
      }
      if (best) {
        presetScore = PRESET_MATCH_SCORE
        matched.push(best)
      }
    }

    const score = identityScore + presetScore
    if (score <= 0 || matched.length === 0) continue
    const source: DeskPersonaMatch['source'] = identityScore > 0 && presetScore > 0
      ? 'both'
      : identityScore > 0 ? 'identity' : 'preset'
    scored.push({
      match: { personaId, source, matched: [...new Set(matched)] },
      score,
      order: index,
    })
  }

  if (scored.length === 0) return undefined
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  // A tie between two different personas is ambiguous; leave the desk unstaffed
  // rather than pick one arbitrarily.
  if (scored.length > 1 && scored[0].score === scored[1].score) return undefined
  return scored[0].match
}

/** The persona id a brand-new desk should be played by, or undefined. */
export function pickDeskPersona(
  node: DeskPersonaDepartment,
  personas: readonly DeskPersonaCandidate[],
): string | undefined {
  return matchDeskPersona(node, personas)?.personaId
}
