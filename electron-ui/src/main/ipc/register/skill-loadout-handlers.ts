/**
 * IPC for the Skills equipment screen.
 *
 * Two channels, both narrow:
 *
 *   skills:loadout:load  read the loadout plus the catalogues the surface needs
 *                        (models and whether the engine slot is writable).
 *   skills:loadout:save  validate a whole loadout and write it atomically.
 *
 * The surface never sends a path or a preference key. A skill id must name a
 * row the live catalogue still has; a model id must be in the persisted
 * `availableModels` catalogue (or be the current `model` pref). The engine has
 * no writable preference in this build (`config/engine.ts` derives it from
 * credentials), so `codex` is the only accepted value and the bridge reports
 * the slot as fixed.
 *
 * Equipping a model is not a visual-only change: a successful save applies the
 * id through `setPref('model')`, the same value the next pet turn's assembly
 * reads. Equipped skills are read by `turns/turn-context.ts` and injected into
 * the system prefix.
 */
import { getPref, setPref } from '../../config/config-manager'
import { listSkills } from '../skills-handlers'
import {
  MAX_EQUIPPED_SKILLS,
  SKILL_ENGINE_CODEX,
  makeSkillId,
  normalizeSkillLoadout,
  parseSkillId,
  readSkillLoadout,
  writeSkillLoadout,
  type SkillLoadout,
  type SkillLoadoutSkills,
} from '../../skills/skill-loadout'
import { safeHandle } from './safe-handle'

export interface SkillLoadoutModel {
  id: string
  name: string
}

interface SavePayload {
  engine?: unknown
  model?: unknown
  skills?: unknown
}

interface SaveResult {
  ok: boolean
  code?: string
  loadout?: SkillLoadout
  models?: SkillLoadoutModel[]
}

const MAX_MODEL_ID = 200

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * The models this build can actually apply.
 *
 * `availableModels` is the catalogue the Settings key flow persists; the
 * current `model` pref is always included so a store that predates the list
 * still has one usable card. The live `codex:modelList` probe is deliberately
 * not consulted here: save-time validation must agree with the list the card
 * was painted from, and a probe that times out between paint and drop would
 * reject a card the user can see. The Settings page keeps using the live probe
 * for its own picker.
 */
function modelCatalogue(): SkillLoadoutModel[] {
  const out: SkillLoadoutModel[] = []
  const seen = new Set<string>()
  const add = (id: unknown, name: unknown): void => {
    const modelId = cleanText(id, MAX_MODEL_ID)
    if (!modelId || seen.has(modelId) || out.length >= 100) return
    seen.add(modelId)
    out.push({ id: modelId, name: cleanText(name, 120) || modelId })
  }

  const stored = getPref('availableModels')
  if (Array.isArray(stored)) {
    for (const row of stored) {
      if (!row || typeof row !== 'object') continue
      const entry = row as Record<string, unknown>
      add(entry.id, entry.name)
    }
  }
  add(getPref('model'), getPref('model'))
  return out
}

function liveSkillIds(): Set<string> {
  const ids = new Set<string>()
  for (const row of listSkills()) {
    ids.add(makeSkillId(row.source, row.skillDir))
  }
  return ids
}

/**
 * Validate and shape one save request. A refusal happens before any write, so a
 * malformed payload cannot become a durable loadout or a model-pref change.
 */
function validateSave(raw: SavePayload, modelIds: Set<string>, knownSkillIds: Set<string>):
  { ok: true; loadout: SkillLoadout } | { ok: false; code: string } {
  // The engine is fixed in this build. Refuse rather than silently rewriting an
  // unknown id: a future multi-engine build should make the surface offer the
  // real choice, not inherit a dead control.
  if (raw.engine !== undefined && raw.engine !== SKILL_ENGINE_CODEX) {
    return { ok: false, code: 'unknown_engine' }
  }

  let model: string | null = null
  if (raw.model !== undefined && raw.model !== null && raw.model !== '') {
    const candidate = cleanText(raw.model, MAX_MODEL_ID)
    if (!candidate || !modelIds.has(candidate)) return { ok: false, code: 'unknown_model' }
    model = candidate
  }

  const skills: SkillLoadoutSkills = [null, null, null, null]
  const seen = new Set<string>()
  if (raw.skills !== undefined) {
    if (!Array.isArray(raw.skills) || raw.skills.length > MAX_EQUIPPED_SKILLS) {
      return { ok: false, code: 'invalid_skills' }
    }
    for (let i = 0; i < raw.skills.length; i += 1) {
      const parts = parseSkillId(raw.skills[i])
      if (!parts) {
        // `null`/`undefined` are empty slots; any other value must be a real id.
        if (raw.skills[i] === null || raw.skills[i] === undefined) continue
        return { ok: false, code: 'invalid_skill' }
      }
      const id = makeSkillId(parts.source, parts.dir)
      if (!knownSkillIds.has(id)) return { ok: false, code: 'unknown_skill' }
      if (seen.has(id)) continue
      seen.add(id)
      skills[i] = id
    }
  }

  return {
    ok: true,
    loadout: normalizeSkillLoadout({
      version: 1,
      engine: SKILL_ENGINE_CODEX,
      model,
      skills,
      updatedAt: Date.now(),
    }),
  }
}

export function registerSkillLoadoutHandlers(): void {
  safeHandle('skills:loadout:load', () => {
    const loadout = readSkillLoadout()
    const known = liveSkillIds()

    // A skill deleted since the last launch is dropped from its slot rather
    // than painted as a ghost or handed to a turn that cannot read it. The
    // pruned list is written back so the next read agrees.
    let pruned = false
    for (let i = 0; i < loadout.skills.length; i += 1) {
      const id = loadout.skills[i]
      if (id !== null && !known.has(id)) {
        loadout.skills[i] = null
        pruned = true
      }
    }
    if (pruned) writeSkillLoadout(loadout)

    const models = modelCatalogue()
    const modelIds = new Set(models.map(model => model.id))
    if (loadout.model && !modelIds.has(loadout.model)) {
      // The model card is gone (key removed, catalogue replaced). Keep the slot
      // honest: no card is equipped; the stored `model` pref is left untouched.
      loadout.model = null
      writeSkillLoadout(loadout)
    }

    return {
      ok: true,
      loadout,
      models,
      engine: SKILL_ENGINE_CODEX,
      engineWritable: false,
    }
  })

  safeHandle('skills:loadout:save', (_event, raw: SavePayload): SaveResult => {
    const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const models = modelCatalogue()
    const modelIds = new Set(models.map(model => model.id))
    const checked = validateSave(payload, modelIds, liveSkillIds())
    if (!checked.ok) return { ok: false, code: checked.code }

    // Apply the model first: if the store write fails, the loadout file must
    // not claim a model the next turn will not use. The write below is the
    // durable record either way; a successful save answers only after both.
    try {
      if (checked.loadout.model) setPref('model', checked.loadout.model)
    } catch {
      return { ok: false, code: 'model_write_failed' }
    }

    if (!writeSkillLoadout(checked.loadout)) {
      return { ok: false, code: 'write_failed' }
    }
    return { ok: true, loadout: checked.loadout, models }
  })
}
