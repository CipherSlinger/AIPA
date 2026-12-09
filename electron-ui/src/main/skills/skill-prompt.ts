/**
 * The capability sections one turn may carry: skills, then workflows, then
 * experts.
 *
 * Before this module, every equipped skill's full body was injected with no
 * catalogue: the model could not see a skill it had not equipped, and a skill
 * that could not run here was still paid for. The envelope is now:
 *
 *   <skill_catalog>     every *available* installed skill: name, one-line
 *                       description and the SKILL.md path to read on demand;
 *   <equipped_skills>   the full bodies of the equipped skills that are
 *                       available, in equip order;
 *   <equipped_workflows> each equipped workflow as `Workflow: <name>` plus its
 *                       ordered steps (`1. <title>: <prompt>`);
 *   <equipped_experts>  each equipped expert as `Expert: <name>` plus its
 *                       system prompt.
 *
 * Every section is a deterministic string with a fixed ceiling, so the same
 * catalogue always renders the same bytes and a huge skill/workflow/expert
 * cannot inflate a prompt. Pure and Electron-free: the caller supplies the
 * rows.
 */

/** The most skills one catalogue may list. */
export const SKILL_CATALOG_MAX_SKILLS = 30

/** The most characters the catalogue wrapper and all entries may occupy. */
export const SKILL_CATALOG_MAX_CHARS = 4096

/**
 * The most equipped bodies the second section may carry. The loadout list is
 * unbounded (safety ceiling 200), so this matches it; the character budget
 * below is what actually keeps a prompt bounded.
 */
export const EQUIPPED_SKILLS_MAX = 200

/**
 * The total body characters the equipped-skills section may carry. This is the
 * old ceiling in character terms (four bodies × the existing 8,000-character
 * per-body limit), so raising the slot count does not raise the worst-case
 * prompt size.
 */
export const EQUIPPED_SKILLS_MAX_CHARS = 32000

/** One workflow's block is bounded so its steps cannot crowd out the rest. */
export const WORKFLOW_MAX_CHARS = 4000
/** All equipped workflow blocks together are bounded. */
export const EQUIPPED_WORKFLOWS_MAX_CHARS = 12000
/** One expert's block is bounded (name plus system prompt). */
export const EXPERT_MAX_CHARS = 4000
/** All equipped expert blocks together are bounded. */
export const EQUIPPED_EXPERTS_MAX_CHARS = 12000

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
 * ceiling). The count and total-character guards are applied here as a second
 * bound; bodies keep their equip order and the first one that would cross the
 * budget is omitted whole.
 */
export function buildEquippedSkillsBlock(bodies: readonly string[]): string {
  const blocks: string[] = []
  let chars = 0
  for (const body of bodies) {
    if (blocks.length >= EQUIPPED_SKILLS_MAX) break
    const block = String(body ?? '').trim()
    if (!block) continue
    if (chars + block.length > EQUIPPED_SKILLS_MAX_CHARS) break
    blocks.push(block)
    chars += block.length
  }
  if (blocks.length === 0) return ''
  return `<equipped_skills>\n${blocks.join('\n\n')}\n</equipped_skills>`
}

export interface WorkflowPromptStep {
  title: string
  prompt: string
}

export interface WorkflowPromptEntry {
  name: string
  steps: readonly WorkflowPromptStep[]
}

export interface ExpertPromptEntry {
  name: string
  systemPrompt: string
}

/**
 * Fit `lines` under `max` characters after `header`. A line that would cross
 * the ceiling is truncated with an ellipsis rather than dropped, so the model
 * still sees that more was intended; remaining lines are omitted.
 */
function fitLines(header: string, lines: readonly string[], max: number): string {
  let out = header.length > max ? `${header.slice(0, Math.max(0, max - 1)).trimEnd()}…` : header
  for (const line of lines) {
    const candidate = `${out}\n${line}`
    if (candidate.length <= max) {
      out = candidate
      continue
    }
    const room = max - out.length - 2
    if (room > 8) out = `${out}\n${`${line.slice(0, room).trimEnd()}…`}`
    break
  }
  return out
}

/** One `Workflow: <name>` block, bounded by `WORKFLOW_MAX_CHARS`. */
export function buildWorkflowBlock(entry: WorkflowPromptEntry): string {
  const name = oneLine(entry?.name, 120) || 'Untitled workflow'
  const header = `Workflow: ${name}`
  const steps = Array.isArray(entry?.steps) ? entry.steps : []
  const lines = steps.map((step, index) => {
    const title = oneLine(step?.title, 120) || `Step ${index + 1}`
    const prompt = oneLine(step?.prompt, 4000)
    return prompt ? `${index + 1}. ${title}: ${prompt}` : `${index + 1}. ${title}`
  })
  return fitLines(header, lines, WORKFLOW_MAX_CHARS)
}

/** All equipped workflows, in equip order, under the total ceiling. */
export function buildEquippedWorkflowsBlock(entries: readonly WorkflowPromptEntry[]): string {
  if (!entries.length) return ''
  const open = '<equipped_workflows>'
  const close = '</equipped_workflows>'
  const blocks: string[] = []
  let body = ''
  for (const entry of entries) {
    const block = buildWorkflowBlock(entry).trim()
    if (!block) continue
    const candidate = body ? `${body}\n\n${block}` : block
    if (`${open}\n${candidate}\n${close}`.length > EQUIPPED_WORKFLOWS_MAX_CHARS) break
    body = candidate
    blocks.push(block)
  }
  if (!blocks.length) return ''
  return `${open}\n${body}\n${close}`
}

/** One `Expert: <name>` block, bounded by `EXPERT_MAX_CHARS`. */
export function buildExpertBlock(entry: ExpertPromptEntry): string {
  const name = oneLine(entry?.name, 120) || 'Untitled expert'
  return fitLines(`Expert: ${name}`, [String(entry?.systemPrompt ?? '').trim()], EXPERT_MAX_CHARS)
}

/** All equipped experts, in equip order, under the total ceiling. */
export function buildEquippedExpertsBlock(entries: readonly ExpertPromptEntry[]): string {
  if (!entries.length) return ''
  const open = '<equipped_experts>'
  const close = '</equipped_experts>'
  const blocks: string[] = []
  let body = ''
  for (const entry of entries) {
    const block = buildExpertBlock(entry).trim()
    if (!block) continue
    const candidate = body ? `${body}\n\n${block}` : block
    if (`${open}\n${candidate}\n${close}`.length > EQUIPPED_EXPERTS_MAX_CHARS) break
    body = candidate
    blocks.push(block)
  }
  if (!blocks.length) return ''
  return `${open}\n${body}\n${close}`
}

/**
 * The one system-prompt part that carries every equipped capability section,
 * in order. `composeSystemPromptParts` places it after memory/standing intents
 * and before the department handbook. The caller passes only the sections it
 * wants; the renderer passes none, which keeps renderer/main parity identical.
 */
export function composeCapabilityInstructions(input: {
  catalog?: readonly SkillCatalogEntry[]
  bodies?: readonly string[]
  workflows?: readonly WorkflowPromptEntry[]
  experts?: readonly ExpertPromptEntry[]
}): string {
  return [
    input.catalog ? buildSkillCatalogBlock(input.catalog) : '',
    input.bodies ? buildEquippedSkillsBlock(input.bodies) : '',
    input.workflows ? buildEquippedWorkflowsBlock(input.workflows) : '',
    input.experts ? buildEquippedExpertsBlock(input.experts) : '',
  ].filter(Boolean).join('\n\n')
}
