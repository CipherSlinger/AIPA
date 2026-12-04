// Wire the deterministic org organiser to the renderer stores.
//
// The pass is intentionally lazy: it waits until the first task load has
// settled and then waits another moment, so a fresh window paints the org
// chart before anything can appear in it. The daily gate inside `runOrgPass`
// is what keeps the hourly re-check from doing work more than once a day.

import { useEffect } from 'react'
import { useDepartmentStore, usePrefsStore, useTaskStore, useUiStore } from '../store'
import { getT } from '../i18n'
import {
  createEmptyOrgState,
  readOrgOrganiserState,
  runOrgPass,
  writeOrgOrganiserState,
  type OrgRunDeps,
  type OrgRunResult,
  type OrgUndoResult,
} from '../lib/orgOrganiser'

/** Past the first paint, before the user can be mid-drag on a card. */
const FIRST_CHECK_MS = 1500
/** If the task load is still running, look again rather than spend the day's pass on an empty list. */
const RETRY_WHILE_LOADING_MS = 1200
/** The app can stay open for days; the daily gate needs a wake-up. */
const RECHECK_MS = 30 * 60 * 1000

function productionDeps(force: boolean): OrgRunDeps {
  return {
    force,
    t: getT(),
    tasks: useTaskStore.getState().tasks,
    departments: useDepartmentStore.getState().departments,
    addDepartment: data => useDepartmentStore.getState().addDepartment(data),
    removeDepartment: id => useDepartmentStore.getState().removeDepartment(id),
    routeTask: async (taskId, departmentId, routedBy) => {
      const result = await useTaskStore.getState().routeTask(taskId, departmentId, routedBy)
      return { ok: result.ok, error: result.error }
    },
    toast: (type, message, duration, action) => {
      useUiStore.getState().addToast(type, message, duration, action)
    },
    notifyPet: payload => {
      // Same gate as the other renderer→pet whispers: the pet is optional and
      // the user can switch its alerts off.
      const prefs = usePrefsStore.getState().prefs
      if (prefs.petAttentionAlerts === false || prefs.clawdEnabled === false) return
      try {
        void window.electronAPI?.clawdNotify?.(payload)
      } catch {
        // A missing pet must never be the reason the organiser fails.
      }
    },
    readState: readOrgOrganiserState,
    writeState: writeOrgOrganiserState,
  }
}

/**
 * Retired in favour of the main-side organiser. These exports stay because the
 * org chart still asks for an undo record; the empty state makes the affordance
 * disappear and no renderer pass ever runs.
 */
const EMPTY_RETIRED_STATE = createEmptyOrgState()

/** The renderer organiser no longer runs structural passes. */
export async function runAutoOrgNow(): Promise<OrgRunResult> {
  return { status: 'disabled', state: EMPTY_RETIRED_STATE }
}

/** Nothing was created by the renderer organiser, so there is nothing to undo. */
export async function undoAutoOrgCreation(): Promise<OrgUndoResult | null> {
  return null
}

/** The retired organiser's state: always empty, with a stable identity. */
export function useOrgOrganiserSnapshot() {
  return EMPTY_RETIRED_STATE
}

/**
 * Mount once (App). Never blocks: the pass is async, failures are swallowed by
 * `runOrgPass`, and the timer only fires after the task list has settled.
 */
export function useOrgOrganiser(): void {
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const fire = () => {
      timer = null
      if (cancelled) return
      if (useTaskStore.getState().loading) {
        timer = setTimeout(fire, RETRY_WHILE_LOADING_MS)
        return
      }
      void runOrgPass(productionDeps(false))
    }

    const schedule = () => {
      if (cancelled || !useTaskStore.getState().loaded) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(fire, FIRST_CHECK_MS)
    }

    const unsubscribe = useTaskStore.subscribe((state) => {
      if (state.loaded && !state.loading) schedule()
    })
    schedule()

    const interval = setInterval(() => {
      const taskState = useTaskStore.getState()
      if (!cancelled && taskState.loaded && !taskState.loading) {
        void runOrgPass(productionDeps(false))
      }
    }, RECHECK_MS)

    return () => {
      cancelled = true
      unsubscribe()
      if (timer) clearTimeout(timer)
      clearInterval(interval)
    }
  }, [])
}
