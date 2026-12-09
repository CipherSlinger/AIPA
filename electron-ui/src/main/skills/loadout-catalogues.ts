/**
 * The workflow and expert catalogues the equipment screen and the turn
 * assembler both read.
 *
 * Workflows and experts already live in `electron-store` (`prefs.workflows`
 * and `prefs.personas`). They are not duplicated into the loadout: the loadout
 * stores only equipped ids, and this module shapes the stored arrays into the
 * bounded records both consumers agree on. That keeps the two sides from
 * drifting — the panel paints the same rows the prompt builder resolves.
 *
 * The public view deliberately carries no `systemPrompt` or step prompt text:
 * the surface needs a cell (id, name, icon/emoji, one-line description, step
 * count, preset key), not the content. The internal record keeps the prompt
 * text for `turns/turn-context.ts`.
 *
 * Pure and Electron-free so the harness can exercise it directly.
 */

export interface WorkflowStepRecord {
  title: string
  prompt: string
}

export interface WorkflowRecord {
  id: string
  name: string
  icon: string
  description: string
  stepCount: number
  presetKey: string
  steps: WorkflowStepRecord[]
}

export interface ExpertRecord {
  id: string
  name: string
  emoji: string
  description: string
  presetKey: string
  systemPrompt: string
}

/** The subset the equipment screen needs. No prompt text leaves main. */
export interface WorkflowCatalogueEntry {
  id: string
  name: string
  icon: string
  description: string
  stepCount: number
  presetKey?: string
}

export interface ExpertCatalogueEntry {
  id: string
  name: string
  emoji: string
  description: string
  presetKey?: string
}

export const MAX_CATALOGUE_ENTRIES = 200
const MAX_ID = 200
const MAX_NAME = 120
const MAX_DESCRIPTION = 400
const MAX_ICON = 16
const MAX_PROMPT = 4000
const MAX_STEPS = 20

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function cleanId(value: unknown): string {
  const id = text(value, MAX_ID)
  if (!id) return ''
  if (/[\u0000-\u001F\u007F]/.test(id)) return ''
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return ''
  return id
}

function records(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  const out: Record<string, unknown>[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    out.push(row as Record<string, unknown>)
    if (out.length >= MAX_CATALOGUE_ENTRIES) break
  }
  return out
}

/** Shape the stored workflow array; malformed rows are skipped whole. */
export function workflowRecords(raw: unknown): WorkflowRecord[] {
  const out: WorkflowRecord[] = []
  const seen = new Set<string>()
  for (const row of records(raw)) {
    const id = cleanId(row.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const steps: WorkflowStepRecord[] = []
    if (Array.isArray(row.steps)) {
      for (const step of row.steps.slice(0, MAX_STEPS)) {
        if (!step || typeof step !== 'object' || Array.isArray(step)) continue
        const record = step as Record<string, unknown>
        const title = text(record.title, MAX_NAME)
        const prompt = text(record.prompt, MAX_PROMPT)
        if (!title && !prompt) continue
        steps.push({ title, prompt })
      }
    }
    out.push({
      id,
      name: text(row.name, MAX_NAME) || id,
      icon: text(row.icon, MAX_ICON),
      description: text(row.description, MAX_DESCRIPTION),
      stepCount: steps.length,
      presetKey: text(row.presetKey, MAX_NAME),
      steps,
    })
  }
  return out
}

/** Shape the stored expert array; the system prompt stays main-side. */
export function expertRecords(raw: unknown): ExpertRecord[] {
  const out: ExpertRecord[] = []
  const seen = new Set<string>()
  for (const row of records(raw)) {
    const id = cleanId(row.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const systemPrompt = text(row.systemPrompt, MAX_PROMPT)
    const description = text(row.description, MAX_DESCRIPTION)
      || text(systemPrompt.replace(/\s+/g, ' '), 200)
    out.push({
      id,
      name: text(row.name, MAX_NAME) || id,
      emoji: text(row.emoji, MAX_ICON),
      description,
      presetKey: text(row.presetKey, MAX_NAME),
      systemPrompt,
    })
  }
  return out
}

export function toWorkflowCatalogue(records: readonly WorkflowRecord[]): WorkflowCatalogueEntry[] {
  return records.map(record => ({
    id: record.id,
    name: record.name,
    icon: record.icon,
    description: record.description,
    stepCount: record.stepCount,
    ...(record.presetKey ? { presetKey: record.presetKey } : {}),
  }))
}

export function toExpertCatalogue(records: readonly ExpertRecord[]): ExpertCatalogueEntry[] {
  return records.map(record => ({
    id: record.id,
    name: record.name,
    emoji: record.emoji,
    description: record.description,
    ...(record.presetKey ? { presetKey: record.presetKey } : {}),
  }))
}

/** Resolve equipped ids in equip order, skipping ids no longer in the store. */
export function equippedWorkflows(
  records: readonly WorkflowRecord[],
  ids: readonly string[],
): WorkflowRecord[] {
  const byId = new Map(records.map(record => [record.id, record]))
  const out: WorkflowRecord[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    const record = byId.get(id)
    if (!record) continue
    seen.add(id)
    out.push(record)
  }
  return out
}

/** Resolve equipped expert ids in equip order. */
export function equippedExperts(
  records: readonly ExpertRecord[],
  ids: readonly string[],
): ExpertRecord[] {
  const byId = new Map(records.map(record => [record.id, record]))
  const out: ExpertRecord[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    const record = byId.get(id)
    if (!record) continue
    seen.add(id)
    out.push(record)
  }
  return out
}
