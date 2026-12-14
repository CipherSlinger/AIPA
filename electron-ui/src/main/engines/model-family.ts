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
 *   kimi- / k2 / moonshot prefixes -> kimi
 *   grok prefix -> grok
 *   minimax- / abab prefixes -> minimax
 *   glm- / zai prefixes -> zcode
 *   anything else -> codex
 *
 * The family is an engine id, so a model of another family names the engine
 * that must run it and the equipment screen can switch to it. Only families
 * whose prefix is unambiguous are listed; a new engine not listed here keeps
 * the codex default as before.
 */
import type { EngineId } from './types'

export type ModelFamily = EngineId

const FAMILY_PREFIXES: ReadonlyArray<readonly [string, ModelFamily]> = [
  ['claude', 'claude'],
  ['gemini', 'gemini'],
  ['qwen', 'qwen'],
  ['deepseek', 'deepseek'],
  ['kimi', 'kimi'],
  ['k2', 'kimi'],
  ['moonshot', 'kimi'],
  ['grok', 'grok'],
  ['minimax', 'minimax'],
  ['abab', 'minimax'],
  ['glm', 'zcode'],
  ['zai', 'zcode'],
]

export function modelFamilyOf(model: unknown): ModelFamily {
  if (typeof model !== 'string') return 'codex'
  const id = model.trim().toLowerCase()
  for (const [prefix, family] of FAMILY_PREFIXES) {
    if (id.startsWith(prefix)) return family
  }
  return 'codex'
}
