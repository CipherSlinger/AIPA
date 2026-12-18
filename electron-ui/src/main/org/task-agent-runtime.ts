/**
 * Main-process wiring for the task department agent.
 *
 * `task-agent.ts` is pure: the caller hands it the org tree, the persona
 * catalogue and the interface locale. This module is the one place that reads
 * those three from the app's stores, so every dispatch surface — the pet's
 * task dispatch form, the pet chat task conversation, the task brief and the
 * organiser — resolves the same agent with the same fallback rules.
 *
 * Best-effort by design: organisation data must never block a turn. A read
 * failure degrades to the same empty prefix an unfiled task gets.
 */
import { app } from 'electron'
import { getRawPref } from '../config/config-manager'
import { resolveUiLocale } from '../turns/turn-assembly'
import { readOrgStore } from './org-store'
import { resolveTaskAgent, type TaskAgent } from './task-agent'
import type { StoredPersona } from '../automation/persona-plan'
import type { UiLocale } from '../automation/workflow-plan'

export interface TaskAgentTarget {
  departmentId?: string | null
  routingReason?: string
  routedBy?: string | null
}

/** The interface locale the renderer is showing, matching `currentUiLocale`. */
export function runtimeUiLocale(): UiLocale {
  let systemLocale = ''
  try { systemLocale = app.getLocale() } catch { /* app not ready */ }
  return resolveUiLocale(getRawPref('language'), systemLocale)
}

/** The stored persona catalogue, narrowed to objects the resolver can read. */
export function readPersonaCatalogue(): StoredPersona[] {
  const raw = getRawPref('personas')
  return Array.isArray(raw)
    ? raw.filter((item): item is StoredPersona => !!item && typeof item === 'object' && !Array.isArray(item))
    : []
}

/**
 * Resolve the department agent for one task from the live org store and
 * preferences. Never throws; malformed state resolves to an empty prefix.
 */
export function resolveTaskAgentForTask(
  task: TaskAgentTarget,
  options: { locale?: UiLocale; now?: number } = {},
): TaskAgent {
  const locale = options.locale ?? runtimeUiLocale()
  try {
    return resolveTaskAgent({
      departmentId: task?.departmentId,
      routingReason: task?.routingReason,
      departments: readOrgStore().document.departments,
      personas: readPersonaCatalogue(),
      locale,
      now: options.now,
    })
  } catch {
    return resolveTaskAgent({ departments: [], personas: [], locale })
  }
}
