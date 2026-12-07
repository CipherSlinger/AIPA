/**
 * The two bounded skill sections one turn may carry.
 *
 * Before this module, every equipped skill's full body was injected with no
 * catalogue: the model could not see a skill it had not equipped, and a skill
 * that could not run here was still paid for. The envelope is now:
 *
 *   <skill_catalog>   every *available* installed skill: name, one-line
 *                     description and the SKILL.md path to read on demand;
 *   <equipped_skills> the full bodies of at most the four equipped skills that
 *                     are available, in loadout order.
 *
 * Both sections are deterministic strings with fixed ceilings, so the same
 * catalogue always renders the same bytes and a huge skill directory cannot
 * inflate a prompt. Pure and Electron-free: the caller supplies the rows.
 */

/** The most skills one catalogue may list. */
export const SKILL_CATALOG_MAX_SKILLS = 30

/** The most characters the catalogue wrapper and all entries may occupy. */
export const SKILL_CATALOG_MAX_CHARS = 4096

/** The most equipped bodies the second section may carry (the loadout ceiling). */
export const EQUIPPED_SKILLS_MAX = 4

export interface SkillCatalogEntry {
  /** The display name from SKILL.md. */
  name: string
  /** The one-line description, already flattened by the parser. */
  description: string
  /** Absolute path to the SKILL.md the model should read. */
  path: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function oneLine(value: unknown, maxChars: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

/**
 * Render the bounded available-skill catalogue.
 *
 * The intro explains the path; each entry is a single line so a model can scan
 * the list without it competing with the equipped instructions. Entries are
 * added in caller order until either ceiling is reached; a truncation note is
 * appended only when it fits inside the same character budget.
 */
export function buildSkillCatalogBlock(
  entries: readonly SkillCatalogEntry[],
): string {
  const available = entries.filter(entry =>
    entry && typeof entry.name === 'string' && entry.name.trim()
      && typeof entry.path === 'string' && entry.path.trim(),
  )
  if (available.length === 0) return ''

  const header = [
    '<skill_catalog>',
    'Installed skills available on this machine. When a task matches a description, read that skill\'s SKILL.md at the path shown before acting.',
  ].join('\n')
  const footer = '</skill_catalog>'
  const lines: string[] = []
  const capped = available.slice(0, SKILL_CATALOG_MAX_SKILLS)

  for (const entry of capped) {
    const line = `- ${escapeXml(oneLine(entry.name, 120))} — ${escapeXml(oneLine(entry.description, 220) || 'No description.')} (path: ${escapeXml(entry.path)})`
    const body = [...lines, line].join('\n')
    if (`${header}\n${body}\n${footer}`.length > SKILL_CATALOG_MAX_CHARS) break
    lines.push(line)
  }
  if (lines.length === 0) return ''

  const truncated = lines.length < available.length
  let body = lines.join('\n')
  if (truncated) {
    const note = `(catalogue truncated: showing ${lines.length} of ${available.length} skills)`
    if (`${header}\n${body}\n${note}\n${footer}`.length <= SKILL_CATALOG_MAX_CHARS) {
      body = `${body}\n${note}`
    }
  }
  return `${header}\n${body}\n${footer}`
}

/**
 * Wrap the equipped bodies. Each body is already a `<skill_instructions>` block
 * from `readSkillPrompt` (which also applies the existing 8,000-character
 * ceiling); the four-body limit is enforced here as a second guard.
 */
export function buildEquippedSkillsBlock(bodies: readonly string[]): string {
  const blocks = bodies
    .slice(0, EQUIPPED_SKILLS_MAX)
    .map(body => String(body ?? '').trim())
    .filter(Boolean)
  if (blocks.length === 0) return ''
  return `<equipped_skills>\n${blocks.join('\n\n')}\n</equipped_skills>`
}

/**
 * The single system-prompt part that carries both skill sections, in order.
 *
 * `composeSystemPromptParts` places this part after memory/standing intents and
 * before the department handbook. Returning one string keeps the existing
 * renderer parity surface unchanged (the renderer passes no skills at all).
 */
export function composeSkillInstructions(
  catalog: readonly SkillCatalogEntry[],
  bodies: readonly string[],
): string {
  return [
    buildSkillCatalogBlock(catalog),
    buildEquippedSkillsBlock(bodies),
  ].filter(Boolean).join('\n\n')
}
