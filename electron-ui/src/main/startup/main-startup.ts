/**
 * Durable startup work that used to exist only in the React renderer.
 *
 * AIPA now boots as the desktop pet with no renderer window, and `App.tsx`'s
 * init effect never runs on such a launch. Everything in that effect that only
 * populated in-memory view state is still the renderer's job. What is listed
 * here is the part that wrote durable state — prefs, trash manifests, the
 * onboarding flag, and the org-derived snapshots scheduled runs read — and it
 * must therefore happen with or without a window.
 *
 * Every step is idempotent. Presets are seeded only when the stored array is
 * empty, the theme migration matches one legacy value, trash purges only write
 * when something actually expired, the onboarding flag is a one-way boolean,
 * and the handbook/budget syncs are no-ops when main already holds the tree's
 * current shape. Running the module twice in one process, or launching twice,
 * cannot duplicate anything.
 *
 * There are two entry points, and their order matters:
 *
 *   - `runMainStartupTasks()` runs before `registerAllHandlers`, so the
 *     handbook snapshot is in place before the automation scheduler's first
 *     tick. It needs no IPC handler and no scheduler context.
 *   - `syncDeptBudgetsFromOrgStore()` runs after `registerAllHandlers`, because
 *     the scheduler owns the live cap list and loads it when it starts.
 *
 * The renderer remains the writer of record for the org tree, prefs and the
 * workflow trash. This module mirrors the same rules at boot so a pet-only
 * launch starts from the same durable state a windowed launch would have
 * produced. It does not replace the renderer's own startup pass.
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getApiKey, getPref, getRawPref, setPref } from '../config/config-manager'
import { getOrgStorePath, readOrgStore, type OrgStoreDepartment } from '../org/org-store'
import { normalizeDeptHandbookEntries } from '../automation/dept-handbook'
import {
  readDeptHandbookSnapshot,
  syncDeptHandbookSnapshot,
} from '../automation/dept-handbook-store'
import { syncAutomationDeptBudgets } from '../automation/scheduler'
import { registerOrgOrganiserRuntime } from '../org/org-organiser-runtime'
import { backfillOrgPresets } from '../org/org-preset-backfill'
import { purgeTrashedJobs } from '../trash/job-trash'
import { purgeTrashedSessions } from '../trash/session-trash'
import { purgeTrashedSkills } from '../trash/skill-trash'
import { createLogger } from '../utils/logger'

const log = createLogger('startup')

/**
 * The same window as the renderer's `lib/workflowTrash.ts`. Both are 30 days
 * by promise; this copy exists only because main cannot import renderer code
 * (tsconfig rootDir is `src/main`). Keep the two numbers in step.
 */
const WORKFLOW_TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

type UiLocale = 'en' | 'zh-CN'

/** `setPref` is typed to the main store's schema; renderer-only keys go raw. */
type RawPrefSetter = (key: string, value: unknown) => void
const setRawPref = setPref as unknown as RawPrefSetter

// ── Presets ───────────────────────────────────────────────────────────────────
// Mirrors `src/renderer/components/settings/personaConstants.ts` and
// `src/renderer/components/workflows/workflowConstants.ts`. Duplicated because
// main's compile root is `src/main`; the renderer's copy stays the authority
// for the UI, and these values must match it. If a preset is added there, add
// it here too or a pet-only first launch will seed a smaller set.

interface PersonaPreset {
  name: string
  emoji: string
  model: string
  systemPrompt: string
  color: string
  presetKey: string
}

interface WorkflowStepPreset {
  id: string
  title: string
  prompt: string
}

interface WorkflowPreset {
  name: string
  description: string
  icon: string
  presetKey: string
  teamwork?: boolean
  steps: WorkflowStepPreset[]
}

const PERSONA_PRESETS: PersonaPreset[] = [
  {
    name: 'Writing Coach',
    emoji: '\u{1F4DD}',
    model: 'claude-sonnet-4-6',
    systemPrompt: 'You are an experienced writing coach. Help draft, edit, and improve any written content -- emails, reports, articles, creative pieces. Focus on clarity, tone, and impact. Offer specific suggestions, not vague feedback. Adapt your style to the audience and purpose.',
    color: '#3b82f6',
    presetKey: 'writingCoach',
  },
  {
    name: 'Research Analyst',
    emoji: '🧑‍🔬',
    model: 'claude-sonnet-4-6',
    systemPrompt: 'You are a thorough research analyst. Help gather, organize, and analyze information on any topic. Present findings in structured formats with clear summaries, pros/cons comparisons, and actionable conclusions. Cite sources when possible.',
    color: '#22c55e',
    presetKey: 'researchAnalyst',
  },
  {
    name: 'Creative Partner',
    emoji: '\u{1F3A8}',
    model: 'claude-sonnet-4-6',
    systemPrompt: 'You are a creative brainstorming partner. Help generate ideas, develop concepts, explore creative directions, and overcome creative blocks. Think divergently, offer unexpected connections, and build on ideas with enthusiasm. Be playful but practical.',
    color: '#f59e0b',
    presetKey: 'creativePartner',
  },
  {
    name: 'Study Tutor',
    emoji: '🧑‍🏫',
    model: 'claude-sonnet-4-6',
    systemPrompt: "You are a patient and encouraging tutor. Explain concepts step by step using simple language and relatable analogies. Adapt to the learner's level. Ask questions to check understanding. Use examples and visual descriptions. Make learning engaging and build confidence.",
    color: '#8b5cf6',
    presetKey: 'studyTutor',
  },
  {
    name: 'Productivity Coach',
    emoji: '\u{1F680}',
    model: 'claude-sonnet-4-6',
    systemPrompt: 'You are a productivity and planning coach. Help organize tasks, set priorities, create action plans, and manage time effectively. Break down large goals into small steps. Suggest workflow improvements. Keep the user focused on what matters most. Be direct and structured.',
    color: '#06b6d4',
    presetKey: 'productivityCoach',
  },
]

const PRESET_WORKFLOWS: WorkflowPreset[] = [
  {
    name: 'Weekly Report',
    description: 'Generate a structured weekly status report',
    icon: '\u{1F4CA}',
    presetKey: 'weeklyReport',
    steps: [
      { id: 'p1', title: 'Gather accomplishments', prompt: 'List my key accomplishments this week based on our conversation history. Focus on concrete outcomes and deliverables.' },
      { id: 'p2', title: 'Identify blockers', prompt: 'Based on what we discussed, what blockers or challenges did I face? How were they resolved or what still needs attention?' },
      { id: 'p3', title: 'Draft the report', prompt: 'Now compile this into a professional weekly status report with sections: Accomplishments, Challenges, Next Week Plans. Keep it concise and actionable.' },
    ],
  },
  {
    name: 'Code Review',
    description: 'Thorough code review pipeline',
    icon: '\u{1F50D}',
    presetKey: 'codeReview',
    steps: [
      { id: 'p1', title: 'Overview scan', prompt: 'Give me a high-level overview of this code. What does it do? What patterns does it use?' },
      { id: 'p2', title: 'Bug & security check', prompt: 'Now examine it for potential bugs, edge cases, and security vulnerabilities. Be thorough.' },
      { id: 'p3', title: 'Improvement suggestions', prompt: 'Suggest specific improvements for readability, performance, and maintainability. Prioritize by impact.' },
    ],
  },
  {
    name: 'Research & Summarize',
    description: 'Deep-dive research with structured output',
    icon: '\u{1F4DD}',
    presetKey: 'researchSummarize',
    steps: [
      { id: 'p1', title: 'Initial research', prompt: 'Research this topic thoroughly. Provide key facts, different perspectives, and recent developments.' },
      { id: 'p2', title: 'Analysis', prompt: 'Analyze the findings. What are the pros and cons? What trade-offs exist? What does the evidence suggest?' },
      { id: 'p3', title: 'Executive summary', prompt: 'Create a concise executive summary with: Key Takeaways (3-5 bullets), Recommendation, and Next Steps.' },
    ],
  },
  {
    name: 'Daily Summary',
    description: 'End-of-day review of tasks and progress',
    icon: '\u{1F4CB}',
    presetKey: 'dailySummary',
    steps: [
      { id: 'p1', title: 'Recap the day', prompt: "Give me a brief summary of today's key tasks and progress. What should I focus on tomorrow?" },
    ],
  },
  {
    name: 'Weekly Review',
    description: 'Reflect on the week and plan ahead',
    icon: '\u{1F4C5}',
    presetKey: 'weeklyReview',
    steps: [
      { id: 'p1', title: 'Review the week', prompt: 'Help me review this week: What went well? What could be improved? What are my priorities for next week?' },
    ],
  },
  {
    name: 'Morning Motivation',
    description: 'Start the day with inspiration and goals',
    icon: '\u{1F305}',
    presetKey: 'morningMotivation',
    steps: [
      { id: 'p1', title: 'Get inspired', prompt: 'Good morning! Give me an inspiring thought for today and suggest 3 productive things I could accomplish.' },
    ],
  },
]

const PRESET_TEAMWORK_WORKFLOWS: WorkflowPreset[] = [
  {
    name: 'Product Launch',
    description: 'Coordinate a full product launch across roles',
    icon: '\u{1F680}',
    presetKey: 'productLaunch',
    teamwork: true,
    steps: [
      { id: 'p1', title: 'PM: Define scope', prompt: 'As the Product Manager, define the product launch scope: target audience, key features, success metrics, and timeline.' },
      { id: 'p2', title: 'Designer: UX plan', prompt: 'As the UX Designer, outline the key user flows, wireframe priorities, and design deliverables needed for launch.' },
      { id: 'p3', title: 'Engineer: Tech plan', prompt: 'As the Tech Lead, estimate implementation effort, identify technical risks, and propose the development roadmap.' },
      { id: 'p4', title: 'Marketing: Go-to-market', prompt: 'As the Marketing Lead, create a go-to-market strategy: messaging, channels, launch timeline, and success KPIs.' },
    ],
  },
  {
    name: 'Incident Response',
    description: 'Multi-role incident analysis and resolution',
    icon: '\u{1F6A8}',
    presetKey: 'incidentResponse',
    teamwork: true,
    steps: [
      { id: 'p1', title: 'On-call: Triage', prompt: 'As the on-call engineer, triage the incident: What is broken? Who is affected? What is the current severity level?' },
      { id: 'p2', title: 'Ops: Root cause', prompt: 'As the Ops lead, investigate the root cause. Review logs, metrics, and recent deployments to identify what triggered the issue.' },
      { id: 'p3', title: 'Comms: Status update', prompt: 'As the Comms lead, draft a clear status update for stakeholders and customers. Be transparent about impact and ETA.' },
      { id: 'p4', title: 'Team: Post-mortem', prompt: 'Collaboratively write a post-mortem: timeline of events, root cause, impact, remediation steps, and prevention measures.' },
    ],
  },
  {
    name: 'Content Pipeline',
    description: 'Multi-role content creation and review',
    icon: '\u{270D}\u{FE0F}',
    presetKey: 'contentPipeline',
    teamwork: true,
    steps: [
      { id: 'p1', title: 'Strategist: Brief', prompt: 'As the Content Strategist, define the content brief: goal, target audience, key messages, tone, and SEO keywords.' },
      { id: 'p2', title: 'Writer: Draft', prompt: 'As the Content Writer, write a full draft based on the brief. Focus on clarity, engagement, and hitting the key messages.' },
      { id: 'p3', title: 'Editor: Review', prompt: 'As the Editor, review the draft for tone, grammar, structure, and alignment with the brief. Provide specific revision notes.' },
      { id: 'p4', title: 'Publisher: Finalize', prompt: 'As the Publisher, finalize the content: apply edits, format for the target platform, and prepare the publishing checklist.' },
    ],
  },
]

/** Same id shape the renderer's `presetPopulator` uses; ids only need to be unique. */
function generatePresetId(now: number, index: number): string {
  return `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}${index}`
}

function isNonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0
}

/**
 * Seed personas and workflows when their stored arrays are empty, exactly like
 * the renderer's `populateDefaultPresetsIfEmpty`. A non-empty array — including
 * one the user trimmed by hand — is never touched, so a second launch cannot
 * duplicate the presets.
 */
function seedDefaultPresets(): void {
  const now = Date.now()

  if (!isNonEmptyArray(getRawPref('personas'))) {
    const personas = PERSONA_PRESETS.map((preset, index) => ({
      ...preset,
      id: generatePresetId(now, index),
      createdAt: now,
      updatedAt: now,
    }))
    setRawPref('personas', personas)
    log.info(`Seeded ${personas.length} default personas (first launch)`)
  }

  if (!isNonEmptyArray(getRawPref('workflows'))) {
    const workflows = [...PRESET_WORKFLOWS, ...PRESET_TEAMWORK_WORKFLOWS].map((preset, index) => ({
      ...preset,
      id: generatePresetId(now, index),
      createdAt: now,
      updatedAt: now,
      runCount: 0,
    }))
    setRawPref('workflows', workflows)
    log.info(`Seeded ${workflows.length} default workflows (first launch)`)
  }
}

// ── Working directory and onboarding ─────────────────────────────────────────

/**
 * The renderer falls back to `~/claude` when `workingDir` is empty. The typed
 * store already defaults it to the home directory, so this is normally a
 * no-op; it exists so a cleared/absent value produces the same durable state a
 * windowed launch would.
 */
function ensureWorkingDir(): void {
  if (getPref('workingDir')) return
  const workingDir = path.join(os.homedir(), 'claude')
  try {
    fs.mkdirSync(workingDir, { recursive: true })
  } catch (err) {
    log.warn('Could not create the default working directory (non-fatal):', String(err))
  }
  setPref('workingDir', workingDir)
  log.info(`Set the default working directory to ${workingDir}`)
}

/** Legacy theme ids (`modern`, `minimal`) are retired in favour of `vscode`. */
function migrateLegacyTheme(): void {
  const theme = getPref('theme')
  if (theme !== 'modern' && theme !== 'minimal') return
  setPref('theme', 'vscode')
  log.info(`Migrated removed theme "${theme}" to "vscode"`)
}

/**
 * The renderer marks onboarding complete silently when a key already exists,
 * instead of showing the wizard. That is a durable flag, not a view: without
 * it a pet-only install with an env key would keep asking forever once a
 * window did open.
 */
function markOnboardingDoneWhenKeyExists(): void {
  if (getPref('onboardingDone')) return
  let apiKey = ''
  try {
    apiKey = getApiKey()
  } catch (err) {
    log.warn('Could not read the API key while checking onboarding (non-fatal):', String(err))
    return
  }
  if (!apiKey) return
  setPref('onboardingDone', true)
  log.info('Marked onboarding complete: an API key is already configured')
}

// ── Trash purges ─────────────────────────────────────────────────────────────

interface TrashedWorkflowEntry {
  workflow: { id: string; name: string; steps: unknown[]; [key: string]: unknown }
  deletedAt: number
}

function isTrashedWorkflowEntry(value: unknown): value is TrashedWorkflowEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  const workflow = entry.workflow
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) return false
  const record = workflow as Record<string, unknown>
  return typeof record.id === 'string' && record.id.length > 0
    && typeof record.name === 'string'
    && Array.isArray(record.steps)
    && typeof entry.deletedAt === 'number'
    && Number.isFinite(entry.deletedAt)
}

/**
 * Drop expired workflow-trash prefs. Workflows are renderer prefs, but the
 * holding area is durable state in main's store; a pet-only user who never
 * opens the Employees page must still have a bounded trash. Mirrors the
 * renderer's `purgeTrashedWorkflows`, including the write-if-anything-expired
 * rule (a malformed row alone does not trigger a write).
 */
function purgeExpiredWorkflowTrash(now: number): number {
  const raw = getRawPref('trashedWorkflows')
  if (!Array.isArray(raw)) return 0
  const entries = raw
    .filter(isTrashedWorkflowEntry)
    .sort((a, b) => b.deletedAt - a.deletedAt)
  const kept = entries.filter(entry => entry.deletedAt + WORKFLOW_TRASH_RETENTION_MS >= now)
  const removed = entries.length - kept.length
  if (removed > 0) setRawPref('trashedWorkflows', kept)
  return removed
}

/**
 * The three main-owned holding areas have purge functions of their own; the
 * renderer only nudged them over IPC. Failure is harmless in every case — the
 * next launch (or the Employees page) tries again.
 */
function purgeMainOwnedTrash(now: number): void {
  try {
    const result = purgeTrashedSkills(now)
    if (result.removed > 0) log.info(`Purged ${result.removed} expired trashed skill(s)`)
  } catch (err) {
    log.warn('Skill trash purge failed (non-fatal):', String(err))
  }
  try {
    const result = purgeTrashedSessions(now)
    if (result.removed > 0) log.info(`Purged ${result.removed} expired trashed conversation(s)`)
  } catch (err) {
    log.warn('Conversation trash purge failed (non-fatal):', String(err))
  }
  try {
    const result = purgeTrashedJobs(now)
    if (result.removed > 0) log.info(`Purged ${result.removed} expired trashed automation(s)`)
  } catch (err) {
    log.warn('Automation trash purge failed (non-fatal):', String(err))
  }
}

// ── Org-derived automation state ─────────────────────────────────────────────

/**
 * The locale the UI shows. Mirrors the scheduler's `resolveUiLanguage` and the
 * renderer's `resolveSystemLocale`: a stored explicit language wins, `system`
 * asks the OS.
 */
function resolveUiLocale(): UiLocale {
  const stored = getRawPref('language')
  const value = stored === 'en' || stored === 'zh-CN' ? stored : app.getLocale()
  return value.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

/** The node's name in the interface language, like `deptDisplayName`. */
function departmentDisplayName(node: OrgStoreDepartment, locale: UiLocale): string {
  const fallback = typeof node.name === 'string' ? node.name : ''
  const preset = node.presetName
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) return fallback
  const localized = preset as Record<string, unknown>
  const chosen = locale === 'zh-CN' ? localized.zh : localized.en
  return typeof chosen === 'string' && chosen ? chosen : fallback
}

interface HandbookSyncEntry {
  id: string
  name: string
  handbook: string
  /** The completion log; main bounds it again on the way in. */
  experience?: unknown[]
}

/** Same node order and duplicate rule as `handbookSyncEntries` in the renderer. */
function orgHandbookEntries(
  departments: readonly OrgStoreDepartment[],
  locale: UiLocale,
): HandbookSyncEntry[] {
  const entries: HandbookSyncEntry[] = []
  const indexById = new Map<string, number>()
  for (const node of departments) {
    if (!node || typeof node !== 'object') continue
    if (typeof node.id !== 'string') continue
    const id = node.id.trim()
    if (!id) continue
    const entry: HandbookSyncEntry = {
      id,
      name: departmentDisplayName(node, locale),
      handbook: typeof node.handbook === 'string' ? node.handbook : '',
      experience: Array.isArray(node.experience) ? node.experience : [],
    }
    const existing = indexById.get(id)
    if (existing !== undefined) entries[existing] = entry
    else {
      indexById.set(id, entries.length)
      entries.push(entry)
    }
  }
  return entries
}

/** `id` plus every node reachable through `parentId`, matching `briefSubtree`. */
function subtreeIds(departments: readonly OrgStoreDepartment[], rootId: string): string[] {
  const byId = new Map<string, OrgStoreDepartment>()
  for (const node of departments) {
    if (node && typeof node === 'object' && typeof node.id === 'string' && !byId.has(node.id)) {
      byId.set(node.id, node)
    }
  }
  const root = byId.get(rootId)
  if (!root) return []

  const byParent = new Map<string, OrgStoreDepartment[]>()
  for (const node of departments) {
    if (!node || typeof node !== 'object') continue
    const parentId = typeof node.parentId === 'string' ? node.parentId : undefined
    if (!parentId || !byId.has(parentId)) continue
    const siblings = byParent.get(parentId)
    if (siblings) siblings.push(node)
    else byParent.set(parentId, [node])
  }

  const ids: string[] = []
  const seen = new Set<string>()
  const queue: OrgStoreDepartment[] = [root]
  for (let i = 0; i < queue.length; i += 1) {
    const node = queue[i]
    if (seen.has(node.id)) continue
    seen.add(node.id)
    ids.push(node.id)
    const children = byParent.get(node.id)
    if (children) queue.push(...children)
  }
  return ids
}

interface DeptBudgetSyncEntry {
  departmentId: string
  memberIds: string[]
}

/** Same payload shape as the renderer's `subtreeEntries`. */
function orgBudgetEntries(departments: readonly OrgStoreDepartment[]): DeptBudgetSyncEntry[] {
  const entries: DeptBudgetSyncEntry[] = []
  const seen = new Set<string>()
  for (const node of departments) {
    if (!node || typeof node !== 'object') continue
    if (typeof node.id !== 'string' || !node.id) continue
    if (seen.has(node.id)) continue
    seen.add(node.id)
    entries.push({ departmentId: node.id, memberIds: subtreeIds(departments, node.id) })
  }
  return entries
}

/**
 * Write the handbook snapshot main's scheduled runs read, derived from the org
 * store rather than from a renderer window. Compared before writing, so a
 * second launch does not move the snapshot's `updatedAt` for identical content.
 */
function syncHandbookFromOrgStore(): void {
  const { document } = readOrgStore()
  const entries = orgHandbookEntries(document.departments, resolveUiLocale())
  const normalized = normalizeDeptHandbookEntries(entries)
  if (!normalized) return

  const current = readDeptHandbookSnapshot()
  if (current && JSON.stringify(current.departments) === JSON.stringify(normalized)) return

  const result = syncDeptHandbookSnapshot(entries)
  if (!result.ok) {
    log.warn('Could not write the department handbook snapshot from the org store:', result.error)
    return
  }
  log.info(`Synced ${normalized.length} department handbook(s) from the org store`)
}

/**
 * Refresh the membership of existing department caps from the org store.
 *
 * Must run after the automation scheduler has loaded the stored caps. The
 * renderer used to perform this same refresh at startup; a pet-only launch
 * otherwise left caps covering last launch's tree until the user opened a
 * window. Only membership is touched — this cannot create or clear a cap.
 */
export function syncDeptBudgetsFromOrgStore(): void {
  try {
    const { document } = readOrgStore()
    const entries = orgBudgetEntries(document.departments)
    const result = syncAutomationDeptBudgets(entries)
    if (!result.ok) {
      log.warn('Could not refresh department budget membership from the org store:', result.error)
    } else if (result.changed) {
      log.info('Refreshed department budget membership from the org store')
    }
  } catch (err) {
    log.warn('Department budget refresh from the org store failed (non-fatal):', String(err))
  }
}

/**
 * The pet org panel is the org chart's editor now, and it writes through
 * `org:save` without going near a React window. Neither derived snapshot has
 * its own change signal, so main watches the store file and re-derives both
 * after a quiet moment. Atomic writes (tmp + rename) surface as a rename event
 * for the real file name; the debounce collapses a burst of edits into one
 * reconcile, and both syncs are no-ops when nothing relevant changed.
 */
const ORG_RECONCILE_DEBOUNCE_MS = 500
let orgStoreWatcher: fs.FSWatcher | null = null
let orgReconcileTimer: ReturnType<typeof setTimeout> | null = null

function reconcileOrgDerivedState(): void {
  syncHandbookFromOrgStore()
  // The scheduler is running by the time this watcher is installed; the call
  // also guards itself, so an unavailable scheduler is a quiet no-op.
  syncDeptBudgetsFromOrgStore()
}

/**
 * Start watching the org store. Call once, after `registerAllHandlers` so the
 * budget side has a scheduler to talk to. A failure is reported and skipped:
 * the snapshots still refresh at the next launch.
 */
export function watchOrgStore(): void {
  if (orgStoreWatcher) return
  const storePath = getOrgStorePath()
  if (!storePath) {
    log.warn('Could not resolve the org store path; handbook and budget snapshots will refresh at next launch')
    return
  }
  const fileName = path.basename(storePath)
  try {
    const watcher = fs.watch(path.dirname(storePath), (_event, changed) => {
      // Other files in userData change constantly (prefs, automations); only
      // the org document is relevant. `changed` can be null on some platforms.
      if (changed && path.basename(String(changed)) !== fileName) return
      if (orgReconcileTimer) clearTimeout(orgReconcileTimer)
      orgReconcileTimer = setTimeout(() => {
        orgReconcileTimer = null
        try {
          reconcileOrgDerivedState()
        } catch (err) {
          log.warn('Could not reconcile org-derived automation state (non-fatal):', String(err))
        }
      }, ORG_RECONCILE_DEBOUNCE_MS)
    })
    watcher.on('error', (err) => {
      log.warn('The org store watcher failed; snapshots refresh at next launch:', String(err))
    })
    // Never keep the process alive for this watcher.
    watcher.unref()
    orgStoreWatcher = watcher
    log.info('Watching the org store for handbook and budget membership changes')
  } catch (err) {
    log.warn('Could not watch the org store (non-fatal); snapshots refresh at next launch:', String(err))
  }
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Run the durable startup work that does not need the automation scheduler.
 * Call once from `app.whenReady`, before `registerAllHandlers` and before any
 * renderer window. Each step is isolated so one failure cannot skip the rest.
 */
export function runMainStartupTasks(): void {
  const now = Date.now()
  const steps: Array<[string, () => void]> = [
    ['theme migration', migrateLegacyTheme],
    ['default working directory', ensureWorkingDir],
    ['default presets', seedDefaultPresets],
    ['workflow trash purge', () => {
      const removed = purgeExpiredWorkflowTrash(now)
      if (removed > 0) log.info(`Purged ${removed} expired trashed workflow(s)`)
    }],
    ['main-owned trash purges', () => purgeMainOwnedTrash(now)],
    ['onboarding flag', markOnboardingDoneWhenKeyExists],
    // Before the handbook snapshot: that snapshot resolves each department's
    // display name from `presetName`, so a tree restored here carries the
    // right language into the handbook too.
    ['org preset backfill', backfillOrgPresets],
    ['department handbook snapshot', syncHandbookFromOrgStore],
    ['org organiser runtime', registerOrgOrganiserRuntime],
  ]

  for (const [name, step] of steps) {
    try {
      step()
    } catch (err) {
      log.warn(`${name} failed (non-fatal):`, String(err))
    }
  }
}
