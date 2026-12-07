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
 * `availableModels` catalogue (or be the current `model` pref); an engine id
 * must be known to the multi-engine registry. The load answer carries the live
 * registry statuses and the install-package table so the surface can paint real
 * cards, ghost cards and the exact npm package a ghost would install.
 *
 * Equipping a model is not a visual-only change: a successful save applies the
 * id through `setPref('model')`, the same value the next pet turn's assembly
 * reads. Equipping an engine is the same: a non-null engine is applied through
 * `setSelectedEngineId`, the pref the turn dispatcher reads. A `null` engine
 * only empties the equipment slot; it never clears that pref (the last engine
 * stays selected). Equipped skills are read by `turns/turn-context.ts` and
 * injected into the system prefix.
 */
import { getPref, setPref } from '../../config/config-manager'
import { ENGINE_INSTALL_PACKAGES } from '../../engines/install'
import { modelFamilyOf, type ModelFamily } from '../../engines/model-family'
import {
  engineAvailability,
  getSelectedEngineId,
  isEngineId,
  listEngineStatuses,
  setSelectedEngineId,
} from '../../engines/registry'
import type { EngineId } from '../../engines/types'
import { listSkills } from '../skills-handlers'
import {
  MAX_EQUIPPED_SKILLS,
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
  /** The engine that must run this id; also the engine the card would switch to. */
  family: ModelFamily
}

interface SavePayload {
  engine?: unknown
  model?: unknown
  skills?: unknown
}

/** Stable refusal codes the panel can turn into a localized status line. */
export type SkillLoadoutSaveCode =
  | 'unknown_engine'
  | 'unknown_model'
  | 'invalid_skills'
  | 'invalid_skill'
  | 'unknown_skill'
  | 'engine_model_mismatch'
  | 'engine_unavailable'
  | 'pref_write_failed'
  | 'write_failed'

interface SaveResult {
  ok: boolean
  code?: SkillLoadoutSaveCode
  loadout?: SkillLoadout
  models?: SkillLoadoutModel[]
  engine?: string
}

/** The load answer the Skills surface paints from. */
export interface SkillLoadoutView {
  ok: boolean
  loadout: SkillLoadout
  models: SkillLoadoutModel[]
  engines: ReturnType<typeof listEngineStatuses>
  installPackages: typeof ENGINE_INSTALL_PACKAGES
  /** The persisted engine pref (independent of the equipment slot). */
  engine: string
  engineWritable: boolean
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
    out.push({ id: modelId, name: cleanText(name, 120) || modelId, family: modelFamilyOf(modelId) })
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
 * malformed payload cannot become a durable loadout or a pref change.
 *
 * `engine === undefined` keeps the current equipment; `null` empties it while
 * leaving the persisted preference alone; any other value must be a registry
 * id. An engine that is already equipped is not re-checked for availability:
 * it can lose its binary/key later, and a skill-only save must not fail
 * because the equipment is stale (the slot is painted as locked). A save that
 * *changes* the engine, or equips a model whose family names another engine,
 * is checked: an impossible pair is refused with a typed code.
 */
function validateSave(
  raw: SavePayload,
  current: SkillLoadout,
  modelIds: Set<string>,
  knownSkillIds: Set<string>,
): { ok: true; loadout: SkillLoadout } | { ok: false; code: SkillLoadoutSaveCode } {
  const currentEngine = current.engine
  let engine: SkillLoadout['engine']
  if (raw.engine === undefined) engine = currentEngine
  else if (raw.engine === null) engine = null
  else if (isEngineId(raw.engine)) engine = raw.engine
  else return { ok: false, code: 'unknown_engine' }

  let model: string | null = null
  if (raw.model !== undefined && raw.model !== null && raw.model !== '') {
    const candidate = cleanText(raw.model, MAX_MODEL_ID)
    if (!candidate || !modelIds.has(candidate)) return { ok: false, code: 'unknown_model' }
    model = candidate
  }

  // The engine slot and the model slot describe one pair. The dispatcher runs
  // `engine` (or the persisted pref when the slot is empty), so a model of
  // another family is refused rather than written: the UI is expected to have
  // switched the engine first, and a direct caller must not persist a pair
  // that would produce a filtered/dead turn.
  if (engine !== null && engine !== currentEngine && !engineAvailability(engine).available) {
    return { ok: false, code: 'engine_unavailable' }
  }
  if (model) {
    const family = modelFamilyOf(model)
    const effectiveEngine: EngineId = engine ?? getSelectedEngineId()
    if (family !== effectiveEngine) {
      // The family names the engine that could run this model. If that engine is
      // not usable there is nothing the caller can fix by switching; otherwise
      // the client should have sent the switched engine with the model.
      if (!engineAvailability(family).available) return { ok: false, code: 'engine_unavailable' }
      return { ok: false, code: 'engine_model_mismatch' }
    }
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
      engine,
      model,
      skills,
      updatedAt: Date.now(),
    }),
  }
}

/**
 * Exported body of `skills:loadout:load` so the engine harness can prove the
 * registry statuses, the install table and the engine slot agree without
 * standing up an ipcRenderer.
 */
export function buildSkillLoadoutView(): SkillLoadoutView {
  const loadout = readSkillLoadout()
  const known = liveSkillIds()

  // A skill deleted since the last launch is dropped from its slot rather
  // than painted as a ghost or handed to a turn that cannot read it. The
  // pruned list is written back so the next read agrees.
  let needsWrite = false
  for (let i = 0; i < loadout.skills.length; i += 1) {
    const id = loadout.skills[i]
    if (id !== null && !known.has(id)) {
      loadout.skills[i] = null
      needsWrite = true
    }
  }

  const models = modelCatalogue()
  const modelIds = new Set(models.map(model => model.id))
  if (loadout.model && !modelIds.has(loadout.model)) {
    // The model card is gone (key removed, catalogue replaced). Keep the slot
    // honest: no card is equipped; the stored `model` pref is left untouched.
    loadout.model = null
    needsWrite = true
  }

  const selected = getSelectedEngineId()
  // The pref is what the dispatcher actually runs, so the slot follows it when
  // the file and the pref disagree (an old fixed-Codex loadout, or Settings
  // changed the engine). An explicit unequip (`engine: null`) is equipment-only
  // and is left untouched: the last pref still runs turns.
  if (loadout.engine !== null && isEngineId(selected)) loadout.engine = selected

  // One loadout, one engine/model pair. A file hand-edited (or written before
  // this rule existed) can claim, say, a DeepSeek model on the Codex engine.
  // Keep the engine (the durable equipment choice, reconciled above) and clear
  // the foreign model slot; the stored `model` pref is left untouched. With an
  // explicit unequip the persisted engine is still what runs, so the model is
  // checked against that too. The corrected file is written back so the next
  // read agrees.
  const effectiveEngine = loadout.engine ?? selected
  if (loadout.model && modelFamilyOf(loadout.model) !== effectiveEngine) {
    loadout.model = null
    needsWrite = true
  }
  if (needsWrite) writeSkillLoadout(loadout)

  return {
    ok: true,
    loadout,
    models,
    engines: listEngineStatuses(),
    installPackages: ENGINE_INSTALL_PACKAGES,
    engine: selected,
    engineWritable: true,
  }
}

/**
 * Exported body of `skills:loadout:save`. Applies the model pref and then the
 * engine pref (when the slot is non-null) before the durable loadout write.
 */
export function applySkillLoadoutSave(raw: SavePayload): SaveResult {
  const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const models = modelCatalogue()
  const modelIds = new Set(models.map(model => model.id))
  const checked = validateSave(payload, readSkillLoadout(), modelIds, liveSkillIds())
  if (!checked.ok) return { ok: false, code: checked.code }

  // Apply the preferences first: if a store write fails, the loadout file must
  // not claim an engine/model the next turn will not use. A null engine is an
  // equipment-only change and never clears the last selected engine.
  try {
    if (checked.loadout.model) setPref('model', checked.loadout.model)
    if (checked.loadout.engine) setSelectedEngineId(checked.loadout.engine)
  } catch {
    return { ok: false, code: 'pref_write_failed' }
  }

  if (!writeSkillLoadout(checked.loadout)) {
    return { ok: false, code: 'write_failed' }
  }
  return {
    ok: true,
    loadout: checked.loadout,
    models,
    engine: getSelectedEngineId(),
  }
}

export function registerSkillLoadoutHandlers(): void {
  safeHandle('skills:loadout:load', () => buildSkillLoadoutView())
  safeHandle('skills:loadout:save', (_event, raw: SavePayload): SaveResult => {
    return applySkillLoadoutSave(raw)
  })
}
