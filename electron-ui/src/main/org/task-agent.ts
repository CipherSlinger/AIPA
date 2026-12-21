/**
 * The agent that plays a task, and the desk context it inherits.
 *
 * A task is filed under a department — by the user, by an accepted suggestion,
 * or by the expertise matcher — but a filing is only attribution unless the
 * turn that runs the task actually behaves like that desk. The org tree already
 * stores what a desk knows: its charter, expertise, standing handbook, the
 * experience log its completions wrote, and the default persona (the agent the
 * desk is played by). This module resolves those inputs into a bounded prompt
 * prefix, in the same order a chat turn uses: the persona prompt and output
 * style first, then a `<department_context>` block naming the desk and the
 * filing reason, then a compact `<department_network>` block listing the other
 * desks in the tree (names and short expertise only, bounded and ordered from
 * parent/siblings/children outward), then the usual `<department_handbook>` /
 * `<department_experience>` blocks at the shared 8000-character envelope.
 *
 * Nothing is invented: an unfiled task, a deleted department, a deleted persona,
 * a single-desk tree and an empty handbook each contribute nothing rather than a
 * guess. The result can therefore be applied to every dispatch without changing
 * its failure mode.
 *
 * Pure and Electron-free so a plain Node harness can exercise every branch.
 */
import {
  resolveRunHandbook,
  type DeptExperienceEntry,
  type DeptHandbookSnapshot,
} from '../automation/dept-handbook'
import {
  buildPersonaPromptPrefix,
  resolveWorkflowPersona,
  type PersonaOutputStyle,
  type StoredPersona,
  type WorkflowPersonaBinding,
} from '../automation/persona-plan'
import type { UiLocale } from '../automation/workflow-plan'

/** Department fields this resolver reads; every field is narrowed before use. */
export interface TaskAgentDepartment {
  id: string
  name?: unknown
  presetName?: unknown
  kind?: unknown
  parentId?: unknown
  charter?: unknown
  expertise?: unknown
  handbook?: unknown
  defaultPersonaId?: unknown
  positions?: unknown
  experience?: unknown
}

/** A department's identity and acting agent, as a dispatch consumes them. */
export interface TaskAgent {
  department?: {
    id: string
    name: string
    charter?: string
    expertise: string[]
    /** The department agent persona id the node names, if it names one. */
    personaId?: string
  }
  persona?: {
    id: string
    name: string
    model?: string
    systemPrompt: string
    outputStyle?: PersonaOutputStyle
  }
  /** `<department_context>` plus network and handbook/experience blocks; '' when unfiled. */
  contextBlock: string
  /** Persona prompt + output style + context; '' when unfiled. */
  promptPrefix: string
  /** Preferred model named by the persona, when it names one. */
  model?: string
  /** Why the persona was or was not chosen; useful for logs and the harness. */
  reason: 'no-department' | 'department-unknown' | 'no-default-persona' | 'persona-missing' | 'persona'
  /** The persona id the node named when it could not be resolved. */
  missingPersonaId?: string
}

export interface ResolveTaskAgentInput {
  departmentId?: unknown
  routingReason?: unknown
  departments: readonly TaskAgentDepartment[]
  personas: readonly StoredPersona[]
  locale: UiLocale
  now?: number
}

export const MAX_DEPARTMENT_NAME_CHARS = 200
const MAX_AGENT_CONTEXT_HEADER_CHARS = 1600
const MAX_CHARTER_CHARS = 300
const MAX_EXPERTISE_ITEM_CHARS = 40
const MAX_EXPERTISE_ITEMS = 12
const MAX_ROUTING_REASON_CHARS = 300
const MAX_PERSONA_ID_CHARS = 200
const MAX_EXPERIENCE_ENTRIES = 20
const MAX_EXPERIENCE_SUMMARY_CHARS = 600
const MAX_EXPERIENCE_LESSONS_CHARS = 300

/** How many other desks one turn's `<department_network>` block may name. */
export const MAX_DEPARTMENT_NETWORK_PEERS = 8
/** One peer line: name, relation and a short expertise list, clipped. */
export const MAX_DEPARTMENT_NETWORK_LINE_CHARS = 140
const MAX_NETWORK_NAME_CHARS = 60
const MAX_NETWORK_EXPERTISE_ITEMS = 4
const MAX_NETWORK_EXPERTISE_CHARS = 100

function oneLine(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** The node's name in the interface language, like the renderer's deptDisplayName. */
export function taskAgentDepartmentName(
  node: Pick<TaskAgentDepartment, 'id' | 'name' | 'presetName'>,
  locale: UiLocale,
): string {
  const fallback = oneLine(node.name) || node.id
  const preset = node.presetName
  if (preset && typeof preset === 'object' && !Array.isArray(preset)) {
    const pair = preset as Record<string, unknown>
    const chosen = oneLine(locale === 'zh-CN' ? pair.zh : pair.en)
    if (chosen) return clip(chosen, MAX_DEPARTMENT_NAME_CHARS)
  }
  return clip(fallback, MAX_DEPARTMENT_NAME_CHARS)
}

/**
 * The persona assigned to a department: `defaultPersonaId` first, otherwise
 * the single persona its seats agree on. Mixed seats have no single answer, so
 * this returns nothing rather than guessing one of them.
 */
export function departmentAgentPersonaId(
  node: Pick<TaskAgentDepartment, 'defaultPersonaId' | 'positions'>,
): string | undefined {
  const direct = oneLine(node.defaultPersonaId)
  if (direct) return clip(direct, MAX_PERSONA_ID_CHARS)
  if (!Array.isArray(node.positions)) return undefined
  const ids = new Set<string>()
  for (const raw of node.positions) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const id = oneLine((raw as Record<string, unknown>).personaId)
    if (!id) continue
    ids.add(clip(id, MAX_PERSONA_ID_CHARS))
    if (ids.size > 1) return undefined
  }
  return ids.size === 1 ? [...ids][0] : undefined
}

function experienceFor(value: unknown): DeptExperienceEntry[] {
  if (!Array.isArray(value)) return []
  const out: DeptExperienceEntry[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const row = raw as Record<string, unknown>
    const summary = oneLine(row.summary)
    if (!summary) continue
    const id = oneLine(row.id)
    const taskId = oneLine(row.taskId)
    const taskTitle = oneLine(row.taskTitle)
    const lessons = oneLine(row.lessons)
    const createdAt = typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) && row.createdAt >= 0
      ? row.createdAt
      : undefined
    out.push({
      summary: clip(summary, MAX_EXPERIENCE_SUMMARY_CHARS),
      ...(id ? { id: clip(id, 200) } : {}),
      ...(taskId ? { taskId: clip(taskId, 200) } : {}),
      ...(taskTitle ? { taskTitle: clip(taskTitle, 200) } : {}),
      ...(lessons ? { lessons: clip(lessons, MAX_EXPERIENCE_LESSONS_CHARS) } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
    })
    if (out.length >= MAX_EXPERIENCE_ENTRIES) break
  }
  return out
}

type DepartmentRelation = 'parent' | 'sibling' | 'child' | 'peer'

interface DepartmentNetworkPeer {
  id: string
  name: string
  relation: DepartmentRelation
  expertise: string[]
}

function expertiseFor(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((label: unknown): label is string => typeof label === 'string' && !!label.trim())
    .map((label: string) => clip(oneLine(label), MAX_EXPERTISE_ITEM_CHARS))
    .filter(Boolean)
    .slice(0, maxItems)
}

function isCompanyNode(node: TaskAgentDepartment): boolean {
  return oneLine(node.kind) === 'company'
}

/**
 * The other desks worth naming in one turn's context: the parent (when it is a
 * desk, not a company container), siblings, children, then any remaining desk
 * in tree order. Only public labels (name + bounded expertise) are carried;
 * charters, handbooks, experience, personas and positions stay private to
 * their own desk. Bounded to `MAX_DEPARTMENT_NETWORK_PEERS`.
 */
function departmentNetworkPeers(
  self: TaskAgentDepartment,
  departments: readonly TaskAgentDepartment[],
  locale: UiLocale,
): DepartmentNetworkPeer[] {
  const selfId = self.id
  const parentId = oneLine(self.parentId)
  const desks = departments.filter((item): item is TaskAgentDepartment =>
    !!item && typeof item === 'object' && typeof item.id === 'string'
    && item.id !== selfId && !isCompanyNode(item))
  const byId = new Map<string, TaskAgentDepartment>()
  for (const item of desks) {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  const ordered: Array<{ node: TaskAgentDepartment; relation: DepartmentRelation }> = []
  const seen = new Set<string>()
  const add = (node: TaskAgentDepartment | undefined, relation: DepartmentRelation): void => {
    if (!node || node.id === selfId || seen.has(node.id) || isCompanyNode(node)) return
    seen.add(node.id)
    ordered.push({ node, relation })
  }
  if (parentId) add(byId.get(parentId), 'parent')
  if (parentId) {
    for (const item of desks) {
      if (oneLine(item.parentId) === parentId) add(item, 'sibling')
    }
  }
  for (const item of desks) {
    if (oneLine(item.parentId) === selfId) add(item, 'child')
  }
  for (const item of desks) add(item, 'peer')
  return ordered.slice(0, MAX_DEPARTMENT_NETWORK_PEERS).map(({ node, relation }) => ({
    id: node.id,
    name: clip(taskAgentDepartmentName(node, locale), MAX_NETWORK_NAME_CHARS),
    relation,
    expertise: expertiseFor(node.expertise, MAX_NETWORK_EXPERTISE_ITEMS),
  }))
}

function departmentNetworkBlock(peers: readonly DepartmentNetworkPeer[]): string {
  if (peers.length === 0) return ''
  const lines = peers.map(peer => {
    const expertise = clip(peer.expertise.join(', '), MAX_NETWORK_EXPERTISE_CHARS)
    const line = `- ${peer.name} (${peer.relation})${expertise ? `: ${expertise}` : ''}`
    return clip(line, MAX_DEPARTMENT_NETWORK_LINE_CHARS)
  })
  return `<department_network>\n${lines.join('\n')}\n</department_network>`
}

function departmentContextBlock(input: {
  departmentName: string
  charter?: string
  expertise?: string[]
  routingReason?: string
  hasPeers?: boolean
}): string {
  const lines = [`Department: ${input.departmentName}`]
  if (input.charter) lines.push(`Charter: ${input.charter}`)
  if (input.expertise?.length) lines.push(`Expertise: ${input.expertise.join(', ')}`)
  if (input.routingReason) lines.push(`Routed because: ${input.routingReason}`)
  lines.push("Act as this department's agent for the task below.")
  if (input.hasPeers) {
    lines.push("You may reference or coordinate with the peer desks in the department network below, but this task remains your desk's responsibility.")
  }
  const body = clip(lines.join('\n'), MAX_AGENT_CONTEXT_HEADER_CHARS)
  return `<department_context>\n${body}\n</department_context>`
}

/**
 * Resolve the department agent and desk context for one task. Never throws for
 * malformed input: unknown fields are dropped and the result degrades to an
 * empty prefix, so the caller can always send the turn.
 */
export function resolveTaskAgent(input: ResolveTaskAgentInput): TaskAgent {
  const departmentId = oneLine(input.departmentId)
  const empty = (reason: TaskAgent['reason']): TaskAgent => ({
    contextBlock: '',
    promptPrefix: '',
    reason,
  })
  if (!departmentId) return empty('no-department')
  const departments = Array.isArray(input.departments) ? input.departments : []
  const node = departments.find(item => item && typeof item === 'object' && item.id === departmentId)
  if (!node) return empty('department-unknown')

  const departmentName = taskAgentDepartmentName(node, input.locale)
  const charter = clip(oneLine(node.charter), MAX_CHARTER_CHARS)
  const expertise = expertiseFor(node.expertise, MAX_EXPERTISE_ITEMS)
  const routingReason = clip(oneLine(input.routingReason), MAX_ROUTING_REASON_CHARS)
  const now = typeof input.now === 'number' && Number.isFinite(input.now) && input.now >= 0
    ? input.now
    : Date.now()

  const handbookRaw = typeof node.handbook === 'string' ? node.handbook : ''
  const experience = experienceFor(node.experience)
  const snapshot: DeptHandbookSnapshot = {
    updatedAt: now,
    departments: [{
      id: departmentId,
      name: departmentName,
      handbook: handbookRaw,
      ...(experience.length ? { experience } : {}),
    }],
  }
  const handbook = resolveRunHandbook({ snapshot, departmentId, now })
  const peers = departmentNetworkPeers(node, departments, input.locale)
  const network = departmentNetworkBlock(peers)

  const header = departmentContextBlock({
    departmentName,
    ...(charter ? { charter } : {}),
    ...(expertise.length ? { expertise } : {}),
    ...(routingReason ? { routingReason } : {}),
    ...(network ? { hasPeers: true } : {}),
  })
  const contextBlock = [header, network, handbook.text].filter(Boolean).join('\n\n')

  const personaId = departmentAgentPersonaId(node)
  let persona: WorkflowPersonaBinding | null = null
  let reason: TaskAgent['reason'] = 'no-default-persona'
  let missingPersonaId: string | undefined
  if (personaId) {
    persona = resolveWorkflowPersona(personaId, input.personas, input.locale)
    if (persona) {
      reason = 'persona'
    } else {
      reason = 'persona-missing'
      missingPersonaId = personaId
    }
  }

  const personaPrefix = persona
    ? buildPersonaPromptPrefix(persona.systemPrompt, persona.outputStyle).trim()
    : ''
  const promptPrefix = `${[personaPrefix, contextBlock].filter(Boolean).join('\n\n')}\n\n`
  const personaModel = persona && typeof persona.model === 'string' && persona.model.trim()
    ? persona.model.trim()
    : undefined

  return {
    department: {
      id: departmentId,
      name: departmentName,
      ...(charter ? { charter } : {}),
      expertise,
      ...(personaId ? { personaId } : {}),
    },
    ...(persona ? {
      persona: {
        id: persona.id,
        name: persona.name,
        ...(personaModel ? { model: personaModel } : {}),
        systemPrompt: persona.systemPrompt,
        ...(persona.outputStyle ? { outputStyle: persona.outputStyle } : {}),
      },
    } : {}),
    contextBlock,
    promptPrefix,
    ...(personaModel ? { model: personaModel } : {}),
    reason,
    ...(missingPersonaId ? { missingPersonaId } : {}),
  }
}

/**
 * The agent persona a department the organiser creates should act through.
 *
 * A sub-department split from a parent inherits the parent's agent, so the new
 * desk is staffed from its first task. A sibling only inherits when every
 * department it pulls work from names the same persona — mixed desks have no
 * single answer and keep none.
 */
export function inheritedDepartmentPersonaId(input: {
  kind: 'sub' | 'sibling'
  parentId?: string | null
  involvedIds: readonly string[]
  departments: readonly TaskAgentDepartment[]
}): string | undefined {
  const byId = new Map<string, TaskAgentDepartment>()
  for (const node of input.departments) {
    if (node && typeof node === 'object' && typeof node.id === 'string' && node.id) byId.set(node.id, node)
  }
  if (input.kind === 'sub') {
    const parentId = typeof input.parentId === 'string' ? input.parentId : ''
    const parent = parentId ? byId.get(parentId) : undefined
    return parent ? departmentAgentPersonaId(parent) : undefined
  }
  let shared: string | undefined
  for (const id of input.involvedIds) {
    if (typeof id !== 'string' || !id) continue
    const node = byId.get(id)
    const personaId = node ? departmentAgentPersonaId(node) : undefined
    if (!personaId) return undefined
    if (shared === undefined) shared = personaId
    else if (shared !== personaId) return undefined
  }
  return shared
}
