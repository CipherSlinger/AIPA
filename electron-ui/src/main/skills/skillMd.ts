/**
 * Read, name and build the SKILL.md files AIPA shows and installs.
 *
 * `skills:list` sees files written by hand, by the marketplace and by two
 * different installers, so the reader stays lenient: an unknown key is ignored
 * rather than treated as an error, and nothing here rewrites the file, which is
 * what lets extra frontmatter keys survive untouched.
 *
 * This module is also the one place the create form and the installer agree on
 * a skill's folder name and on the bytes of a new file. It is deliberately free
 * of Electron and Node imports so the renderer can preview exactly what main
 * will do.
 *
 * The provenance keys (`source_conversation`, `source_title`, `created_at`) are
 * written only for conversation-derived skills from wave 64 on. Their absence
 * is normal and must keep an older skill listing exactly as it did before.
 */

/**
 * What a SKILL.md says it needs before it can honestly run.
 *
 * The shape mirrors OpenClaw's `metadata.openclaw.requires` block, but is read
 * leniently: both `metadata.openclaw.requires` and a top-level `requires` are
 * accepted, array values may be flow (`[a, b]`) or block (`- a`) style, and an
 * unknown key is ignored. Nothing here executes a binary or reads the
 * environment; availability is decided in `skills/skill-availability.ts`.
 */
export interface SkillRequires {
  /** Every one of these executables must be on PATH. */
  bins: string[]
  /** At least one of these executables must be on PATH. */
  anyBins: string[]
  /** Every one of these environment variables must be non-empty. */
  env: string[]
  /** Every one of these preference/config paths must be truthy. */
  config: string[]
}

export interface ParsedSkillMd {
  name?: string
  description?: string
  /** Absent for skills installed before wave 64 and for hand-written skills. */
  sourceConversation?: string
  sourceTitle?: string
  createdAt?: string
  /** Present only when the frontmatter declared at least one requirement. */
  requires?: SkillRequires
  /** Operating systems the skill supports, normalized later by availability. */
  os?: string[]
  /** A short human-readable installation suggestion, when one was declared. */
  installHint?: string
  body: string
}

/** The skills list is a list; a one-line summary that never ends is not one. */
export const SKILL_DESCRIPTION_MAX = 120

/**
 * The directory name `skills:install` creates for a skill.
 *
 * This is the authority for both sides of the install: the handler uses it to
 * choose the folder and the creator page uses it for the path it previews, so
 * the two cannot show different destinations. It lives here, in a module the
 * renderer already imports (`parseSkillMd`), rather than in the IPC handler,
 * because importing the handler would pull `electron` into the renderer.
 *
 * A title written entirely in a non-Latin script sanitizes to nothing usable
 * ("技能" -> "-"), which used to produce a folder of hyphens. A deterministic
 * hash of the original title is stable across the preview and the install, so
 * the two agree even though a readable transliteration is not something we can
 * honestly promise.
 *
 * An empty name returns `''` rather than a hash: there is no title to hash, and
 * the installer refuses it explicitly instead of inventing a folder.
 */
export function sanitizeSkillDirName(raw: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  if (/[a-z0-9]/.test(slug)) return slug.slice(0, 48)

  let hash = 0x811c9dc5
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `session-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function escapeFrontmatter(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s*\n\s*/g, ' ')
}

/** Flatten and cap a description exactly the way `buildSkillFile` does. */
function capDescription(value: string): string {
  return value.replace(/\s*\n\s*/g, ' ').trim().slice(0, SKILL_DESCRIPTION_MAX)
}

/** The keys the edit form owns. Everything else in the frontmatter is preserved. */
const OWNED_FRONTMATTER_KEYS = new Set(['name', 'description'])

export type SkillRewriteRefusal =
  | 'no_frontmatter'
  | 'unterminated_frontmatter'
  | 'duplicate_key'
  | 'block_scalar'

export interface SkillRewriteFields {
  /** Kept as written by the form; the update never renames the skill. */
  name: string
  description: string
  /** The body of the file — what the assistant follows. */
  body: string
}

export type SkillRewriteResult =
  | { ok: true; content: string }
  | { ok: false; reason: SkillRewriteRefusal }

/**
 * Rewrite an existing SKILL.md while leaving everything the editor does not
 * own exactly as it was.
 *
 * A SKILL.md may carry frontmatter keys AIPA knows nothing about
 * (`allowed-tools`, `license`, `metadata`, …), inline comments and list
 * blocks. Rebuilding the file from `buildSkillFile` would silently delete all
 * of that, so this function edits line by line instead:
 *
 *   - only a top-level `name:` or `description:` line is replaced, in place;
 *   - every other line (unknown keys, comments, blank lines, indented
 *     continuations) is emitted verbatim and in its original order;
 *   - a missing owned key is appended after the existing ones;
 *   - the body is replaced wholesale, in the same shape `buildSkillFile`
 *     produces, so a newly created file and an edited one look alike.
 *
 * It refuses rather than guesses when the frontmatter is not something it can
 * read line by line: no opening delimiter, no closing delimiter, a duplicated
 * owned key, or an owned key written as a block scalar (`description: |`). A
 * half-understood file is not safe to save over — YAML block scalars would
 * need their continuation lines removed, and a duplicate key has no single
 * value to replace. This is the authority for `skills:update`; `buildSkillFile`
 * remains the authority for *new* files only.
 *
 * Line endings are normalised to the file's dominant style (CRLF when the file
 * already contains a CRLF), because the delimiters and the owned lines are
 * re-emitted. Every other line keeps its text; a pathologically mixed-ending
 * file would have those line terminators normalised too.
 */
export function rewriteSkillMd(source: string, fields: SkillRewriteFields): SkillRewriteResult {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { ok: false, reason: 'no_frontmatter' }
  }

  let close = -1
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed === '---' || trimmed === '...') {
      close = i
      break
    }
  }
  if (close === -1) return { ok: false, reason: 'unterminated_frontmatter' }

  const frontmatter = lines.slice(1, close)
  const seen = new Set<string>()
  const emitted: string[] = []
  for (const line of frontmatter) {
    const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line)
    const key = match?.[1]
    if (!key || !OWNED_FRONTMATTER_KEYS.has(key)) {
      // Unknown key, comment, blank line or indented continuation: keep it.
      emitted.push(line)
      continue
    }
    if (seen.has(key)) return { ok: false, reason: 'duplicate_key' }
    seen.add(key)
    if (/^\s*[|>][+-]?\s*(#.*)?$/.test(match[2])) {
      return { ok: false, reason: 'block_scalar' }
    }
    const value = key === 'name'
      ? fields.name.trim()
      : capDescription(fields.description)
    emitted.push(`${key}: "${escapeFrontmatter(value)}"`)
  }
  if (!seen.has('name')) emitted.push(`name: "${escapeFrontmatter(fields.name.trim())}"`)
  if (!seen.has('description')) {
    emitted.push(`description: "${escapeFrontmatter(capDescription(fields.description))}"`)
  }

  const body = fields.body.replace(/\r\n?/g, '\n').trim()
  return {
    ok: true,
    content: ['---', ...emitted, '---', '', body, ''].join(eol),
  }
}

export interface SkillFileInput {
  name: string
  description: string
  /**
   * The body of SKILL.md — what the assistant is told to do. Deliberately a
   * separate field from `description`: repeating a one-line summary as the
   * instructions produces a file that tells the model nothing.
   */
  instructions: string
}

export interface BuiltSkillFile {
  content: string
  /** The one-line description actually written, after trimming and the cap. */
  description: string
  /** True when the user's description was longer than `SKILL_DESCRIPTION_MAX`. */
  descriptionTruncated: boolean
  /** True when there is no body; the installer/form should refuse this. */
  instructionsEmpty: boolean
}

/**
 * Build the exact SKILL.md the create-skill form writes.
 *
 * Pure so both the form's preview and the installer write the same bytes, and
 * so a harness can exercise it without a DOM. `description` is frontmatter
 * metadata only; `instructions` is the body.
 */
export function buildSkillFile({ name, description, instructions }: SkillFileInput): BuiltSkillFile {
  const flatDescription = description.replace(/\s*\n\s*/g, ' ').trim()
  const cappedDescription = flatDescription.slice(0, SKILL_DESCRIPTION_MAX)
  const body = instructions.trim()
  const content = [
    '---',
    `name: "${escapeFrontmatter(name.trim())}"`,
    `description: "${escapeFrontmatter(cappedDescription)}"`,
    '---',
    '',
    body,
    '',
  ].join('\n')
  return {
    content,
    description: cappedDescription,
    descriptionTruncated: flatDescription.length > SKILL_DESCRIPTION_MAX,
    instructionsEmpty: body.length === 0,
  }
}

// ── Requirement frontmatter ─────────────────────────────────────────────────
//
// SKILL.md frontmatter is YAML, but this module stays free of a YAML dependency
// (it is imported by the renderer). The requirement block is a small, well
// known subset: nested mappings, block or flow sequences and scalars. A purpose
// built reader for exactly that subset keeps the renderer bundle untouched and
// cannot silently reinterpret keys the rest of this module does not own.

type FrontmatterValue = string | FrontmatterValue[] | { [key: string]: FrontmatterValue }

interface FrontmatterLine {
  indent: number
  text: string
}

/** Remove a trailing YAML comment that is not inside a quoted scalar. */
function stripYamlComment(value: string): string {
  let single = false
  let double = false
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === "'" && !double) single = !single
    else if (ch === '"' && !single) double = !double
    else if (ch === '#' && !single && !double && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i)
    }
  }
  return value
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

/** The first `:` that is not inside a quoted scalar, or -1. */
function findYamlColon(value: string): number {
  let single = false
  let double = false
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === "'" && !double) single = !single
    else if (ch === '"' && !single) double = !double
    else if (ch === ':' && !single && !double) return i
  }
  return -1
}

/** Split a flow sequence/mapping body on commas outside quotes and brackets. */
function splitYamlFlow(value: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let single = false
  let double = false
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === "'" && !double) single = !single
    else if (ch === '"' && !single) double = !double
    else if (!single && !double && (ch === '[' || ch === '{')) depth += 1
    else if (!single && !double && (ch === ']' || ch === '}')) depth = Math.max(0, depth - 1)
    else if (ch === ',' && !single && !double && depth === 0) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts.map(part => part.trim()).filter(Boolean)
}

function parseYamlInline(raw: string): FrontmatterValue {
  const value = stripYamlComment(raw).trim()
  if (!value) return ''
  if (value.startsWith('[')) {
    const inner = value.endsWith(']') ? value.slice(1, -1) : value.slice(1)
    return splitYamlFlow(inner).map(parseYamlInline)
  }
  if (value.startsWith('{')) {
    const inner = value.endsWith('}') ? value.slice(1, -1) : value.slice(1)
    const record: { [key: string]: FrontmatterValue } = {}
    for (const part of splitYamlFlow(inner)) {
      const colon = findYamlColon(part)
      if (colon <= 0) continue
      const key = unquoteYamlScalar(part.slice(0, colon))
      if (!key) continue
      record[key] = parseYamlInline(part.slice(colon + 1))
    }
    return record
  }
  if (value === 'true') return 'true'
  if (value === 'false') return 'false'
  return unquoteYamlScalar(value)
}

function readFrontmatterLines(frontmatter: string): FrontmatterLine[] {
  const lines: FrontmatterLine[] = []
  for (const raw of frontmatter.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    let indent = 0
    let cursor = 0
    while (cursor < line.length && (line[cursor] === ' ' || line[cursor] === '\t')) {
      indent += line[cursor] === '\t' ? 2 : 1
      cursor += 1
    }
    lines.push({ indent, text: stripYamlComment(line.slice(cursor)).trimEnd() })
  }
  return lines
}

function parseYamlMapping(
  lines: FrontmatterLine[],
  start: number,
  indent: number,
): [FrontmatterValue, number] {
  const record: { [key: string]: FrontmatterValue } = {}
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    if (line.indent < indent) break
    if (line.indent > indent) { i += 1; continue }
    if (line.text.startsWith('- ') || line.text === '-') break
    const colon = findYamlColon(line.text)
    if (colon <= 0) { i += 1; continue }
    const key = unquoteYamlScalar(line.text.slice(0, colon))
    if (!key) { i += 1; continue }
    const rest = line.text.slice(colon + 1)
    if (rest.trim()) {
      record[key] = parseYamlInline(rest)
      i += 1
      continue
    }
    i += 1
    // A nested block may be indented under the key, or a sequence may sit at
    // the key's own column (both are legal YAML).
    if (i < lines.length
      && (lines[i].indent > indent || (lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')))) {
      const [child, next] = parseYamlBlock(lines, i, lines[i].indent)
      record[key] = child
      i = next
    } else {
      record[key] = ''
    }
  }
  return [record, i]
}

function parseYamlSequence(
  lines: FrontmatterLine[],
  start: number,
  indent: number,
): [FrontmatterValue, number] {
  const items: FrontmatterValue[] = []
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    if (line.indent !== indent) break
    if (!line.text.startsWith('-') || (line.text.length > 1 && line.text[1] !== ' ')) break
    const restRaw = line.text.slice(1)
    const rest = restRaw.trim()
    i += 1

    // Continuation lines belong to this item; the next `- ` at the same
    // indent starts a new one.
    const contStart = i
    while (i < lines.length && lines[i].indent > indent) i += 1
    const continuation = lines.slice(contStart, i)

    if (!rest) {
      if (continuation.length > 0) {
        const [child] = parseYamlBlock(continuation, 0, continuation[0].indent)
        items.push(child)
      } else {
        items.push('')
      }
      continue
    }
    if (findYamlColon(rest) > 0) {
      // `- kind: brew` opens a mapping item; its remaining keys are indented
      // past the dash. Rebase both onto a virtual first line.
      const itemIndent = indent + 1 + (restRaw.length - restRaw.trimStart().length)
      const virtual: FrontmatterLine[] = [{ indent: itemIndent, text: rest }, ...continuation]
      const [child] = parseYamlMapping(virtual, 0, itemIndent)
      items.push(child)
      continue
    }
    items.push(parseYamlInline(rest))
  }
  return [items, i]
}

function parseYamlBlock(
  lines: FrontmatterLine[],
  start: number,
  indent: number,
): [FrontmatterValue, number] {
  if (start >= lines.length) return ['', start]
  if (lines[start].text.startsWith('- ') || lines[start].text === '-') {
    return parseYamlSequence(lines, start, indent)
  }
  return parseYamlMapping(lines, start, indent)
}

function parseYamlDocument(frontmatter: string): { [key: string]: FrontmatterValue } {
  const lines = readFrontmatterLines(frontmatter)
  if (lines.length === 0) return {}
  try {
    const [value] = parseYamlBlock(lines, 0, lines[0].indent)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function asYamlRecord(value: FrontmatterValue | undefined): { [key: string]: FrontmatterValue } | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function asYamlStringList(value: FrontmatterValue | undefined): string[] {
  const out: string[] = []
  const push = (entry: string): void => {
    const text = entry.trim()
    if (text && !out.includes(text)) out.push(text)
  }
  if (typeof value === 'string') {
    // A loose scalar may still be a comma-separated list.
    for (const part of value.split(',')) push(part)
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') push(entry)
    }
  }
  return out
}

function asYamlString(value: FrontmatterValue | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

function mergeRequires(
  primary: { [key: string]: FrontmatterValue } | undefined,
  secondary: { [key: string]: FrontmatterValue } | undefined,
): SkillRequires | undefined {
  if (!primary && !secondary) return undefined
  const collect = (key: string): string[] => {
    const out = asYamlStringList(primary?.[key])
    for (const entry of asYamlStringList(secondary?.[key])) {
      if (!out.includes(entry)) out.push(entry)
    }
    return out
  }
  const requires: SkillRequires = {
    bins: collect('bins'),
    anyBins: collect('anyBins'),
    env: collect('env'),
    config: collect('config'),
  }
  return requires.bins.length || requires.anyBins.length || requires.env.length || requires.config.length
    ? requires
    : undefined
}

function installSpecHint(spec: FrontmatterValue | undefined): string {
  if (typeof spec === 'string') return spec.trim()
  const record = asYamlRecord(spec)
  if (!record) return ''
  const kind = asYamlString(record.kind).toLowerCase()
  const target = asYamlString(record.formula)
    || asYamlString(record.package)
    || asYamlString(record.module)
    || asYamlString(record.url)
    || asYamlString(record.label)
  if (!target) return kind
  switch (kind) {
    case 'brew': return `brew install ${target}`
    case 'node': return `npm install -g ${target}`
    case 'uv': return `uv tool install ${target}`
    case 'go': return `go install ${target}`
    case 'download': return `Download ${target}`
    default: return target
  }
}

function installHintOf(value: FrontmatterValue | undefined): string {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hint = installSpecHint(entry)
      if (hint) return hint.slice(0, 200)
    }
    return ''
  }
  return installSpecHint(value).slice(0, 200)
}

function parseSkillRequirements(
  frontmatter: string,
): Pick<ParsedSkillMd, 'requires' | 'os' | 'installHint'> {
  const doc = parseYamlDocument(frontmatter)
  const metadata = asYamlRecord(doc.metadata)
  // Some writers quote the nested key (`metadata: { "openclaw": … }`); the
  // reader unquotes keys, so both spellings resolve to the same property.
  const openclaw = asYamlRecord(metadata?.openclaw)
  const topRequires = asYamlRecord(doc.requires)
  const metaRequires = asYamlRecord(openclaw?.requires)
  const requires = mergeRequires(metaRequires, topRequires)

  const openclawOs = asYamlStringList(openclaw?.os)
  const os = openclawOs.length > 0 ? openclawOs : asYamlStringList(doc.os)

  const installHint = installHintOf(openclaw?.install)
    || installHintOf(doc.install)
    || installHintOf(doc.install_hint)

  return {
    ...(requires ? { requires } : {}),
    ...(os.length > 0 ? { os } : {}),
    ...(installHint ? { installHint } : {}),
  }
}

/**
 * Unwrap a quoted scalar and undo `assembleSkillContent`'s escaping.
 *
 * A title may contain a colon, an em dash or escaped quotes; none of those may
 * break the read. An unquoted value is returned as written, so a hand-edited
 * frontmatter line is still usable instead of throwing.
 */
function unquoteValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseSkillMd(content: string): ParsedSkillMd {
  // Parse YAML frontmatter from SKILL.md
  const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/)
  if (!fmMatch) {
    const firstLine = content.split('\n').find(l => l.trim()) || ''
    return { body: content, description: firstLine.replace(/^#+\s*/, '').slice(0, 120) }
  }
  const frontmatter = fmMatch[1]
  const body = fmMatch[2]
  let name: string | undefined
  let description: string | undefined
  let sourceConversation: string | undefined
  let sourceTitle: string | undefined
  let createdAt: string | undefined
  for (const line of frontmatter.split('\n')) {
    // `unquoteValue` is what the provenance keys already use: it unwraps the
    // quotes and undoes the escaping the writers apply. Applying it here too
    // means a description containing a quote reads back the way it was typed;
    // an unquoted, hand-edited line still comes back unchanged.
    const nameMatch = line.match(/^name:\s*(.+)/)
    if (nameMatch) name = unquoteValue(nameMatch[1])
    const descMatch = line.match(/^description:\s*(.+)/)
    if (descMatch) description = unquoteValue(descMatch[1])

    const sourceMatch = line.match(/^source_conversation:\s*(.+)/)
    if (sourceMatch) {
      const value = unquoteValue(sourceMatch[1])
      if (value) sourceConversation = value
    }
    const titleMatch = line.match(/^source_title:\s*(.+)/)
    if (titleMatch) {
      const value = unquoteValue(titleMatch[1])
      if (value) sourceTitle = value
    }
    const createdMatch = line.match(/^created_at:\s*(.+)/)
    if (createdMatch) {
      const value = unquoteValue(createdMatch[1])
      if (value) createdAt = value
    }
  }
  if (!description) {
    const firstLine = body.split('\n').find(l => l.trim()) || ''
    description = firstLine.replace(/^#+\s*/, '').slice(0, 120)
  }
  return {
    name,
    description,
    sourceConversation,
    sourceTitle,
    createdAt,
    ...parseSkillRequirements(frontmatter),
    body,
  }
}
