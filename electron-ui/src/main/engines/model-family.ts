/**
 * Which engine a model id belongs to.
 *
 * The app keeps one `model` preference, but the engines do not share a model
 * catalogue: sending a Claude id to Codex is rejected at `thread/start` and the
 * turn dies. One prefix rule, used by the turn dispatcher, the loadout
 * validator and the Skills payload, keeps every consumer agreeing.
 *
 *   claude* -> claude
 *   gemini* -> gemini
 *   qwen*   -> qwen
 *   deepseek* -> deepseek
 *   anything else -> codex
 *
 * The family is an engine id, so a model of another family names the engine
 * that must run it and the equipment screen can switch to it.
 */
import type { EngineId } from './types'

export type ModelFamily = EngineId

const FAMILY_PREFIXES: ReadonlyArray<readonly [string, ModelFamily]> = [
  ['claude', 'claude'],
  ['gemini', 'gemini'],
  ['qwen', 'qwen'],
  ['deepseek', 'deepseek'],
]

export function modelFamilyOf(model: unknown): ModelFamily {
  if (typeof model !== 'string') return 'codex'
  const id = model.trim().toLowerCase()
  for (const [prefix, family] of FAMILY_PREFIXES) {
    if (id.startsWith(prefix)) return family
  }
  return 'codex'
}
