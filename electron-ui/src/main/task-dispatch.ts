/**
 * task-dispatch — the window behind "New Task".
 *
 * The pet used to open its chat surface with `{ fresh: true }`: a blank
 * conversation is a fine place to think, but a poor place to hand over a
 * specific piece of work. This window is the hand-over form instead. It asks
 * what the task is, what the outcome should be, where the work lives, and
 * which expert/workflow should shape the turn; then it creates a real task,
 * starts one turn in the task's own folder, and returns the answer to the pet
 * as a notice whose click opens the task.
 *
 * Shape follows `quick-command.ts` for the same reasons: the window is created
 * on demand and destroyed on close (a hidden BrowserWindow keeps a GPU surface
 * and keeps answering IPC), it anchors beside the pet and is clamped to that
 * display's work area, blur is click-away after a short arm, and the page
 * reports its own height so a short form does not open in a tall window.
 *
 * The turn is an internal bridge (`{ internal: true }`) because no chat surface
 * is open to answer approvals or elicitations. It is persisted
 * (`ephemeral: false`) and linked to the task so the finished notice can open a
 * real conversation. The equipped model runs; an expert's preferred model is
 * deliberately not applied (that is the Skills slot's job).
 */
import { BrowserWindow, dialog, ipcMain, nativeTheme, screen } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPref, getRawPref } from './config/config-manager'
import { getAllowedFsRoots, isValidSessionId, safePath } from './utils/validate'
import { registerAllowedRoot } from './utils/allowed-roots'
import {
  addTextMaterial,
  createTask,
  linkTaskSession,
  MAX_TASK_BRIEF_CHARS,
  type TaskView,
} from './tasks/task-store'
import { dispatchEngineTurn } from './engines/dispatch'
import { abortCliTurn } from './ipc/register/cli/register-cli-handlers'
import { notifyClawdState } from './clawd-bridge'
import {
  getClawdLanguage,
  getClawdPetRect,
  getClawdWindow,
  openClawdTasksRoute,
  showClawdNotice,
} from './clawd-integration'
import type { BridgeSink } from './ipc/register/types'
import type { IpcMainEvent, IpcMainInvokeEvent, Rectangle } from 'electron'

const WIDTH = 520
/** The form's own floor. The page measures itself and may grow above this. */
const MIN_HEIGHT = 260
const EDGE_MARGIN = 8
const PET_GAP = 10
/** A local page either loads or it does not; this guards the reveal handshake. */
const REVEAL_TIMEOUT_MS = 1200

/** The form's own title cap. The store accepts 200; a dispatch is a title, not a brief. */
const TITLE_MAX = 120
/** The goal is the core of the prompt; the expert/workflow blocks are modifiers. */
const GOAL_MAX = 6000
const BLOCK_MAX = 4000
const PROMPT_MAX = 12000
/** The result note is a summary material, not a transcript backup. */
const RESULT_NOTE_MAX = 8000
const NOTICE_MESSAGE_MAX = 240
const NOTICE_TTL_MS = 7000

const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'
const LINUX_WINDOW_TYPE = 'toolbar'

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function cleanErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.replace(/^[A-Za-z]*Error:\s*/, '').trim()
}

function logWarn(message: string, detail?: unknown): void {
  if (detail === undefined) console.warn(`Clawd: ${message}`)
  else console.warn(`Clawd: ${message}`, detail)
}

// ── Strings ─────────────────────────────────────────────────────────────────
// The module's own copy, in the pet's three languages. Deliberately inline:
// the renderer's locale JSON and the pet's i18n table are owned elsewhere.

export interface TaskDispatchLabels {
  eyebrow: string
  badge: string
  titleLabel: string
  titlePlaceholder: string
  goalLabel: string
  goalPlaceholder: string
  folderLabel: string
  choose: string
  folderDialogTitle: string
  expertLabel: string
  workflowLabel: string
  none: string
  dispatch: string
  cancel: string
  dispatching: string
  hint: string
  titleRequired: string
  goalRequired: string
  folderInvalid: string
  busy: string
  failed: string
  turnFailed: string
  doneTitle: string
  donePill: string
  errorTitle: string
  errorPill: string
  noReply: string
}

const STRINGS: Record<string, TaskDispatchLabels> = {
  en: {
    eyebrow: 'NEW TASK',
    badge: 'DISPATCH',
    titleLabel: 'Title',
    titlePlaceholder: 'What needs doing?',
    goalLabel: 'Goal',
    goalPlaceholder: 'Describe the outcome, constraints, and what done looks like…',
    folderLabel: 'Working folder',
    choose: 'Choose…',
    folderDialogTitle: 'Choose the working folder',
    expertLabel: 'Expert',
    workflowLabel: 'Workflow',
    none: 'None',
    dispatch: 'Dispatch',
    cancel: 'Cancel',
    dispatching: 'Dispatching…',
    hint: 'Ctrl+Enter dispatches · Esc cancels',
    titleRequired: 'Give the task a title.',
    goalRequired: 'Describe what the task should achieve.',
    folderInvalid: 'That folder cannot be used.',
    busy: 'Another dispatch is still running. Wait for it to finish.',
    failed: 'Could not dispatch this task',
    turnFailed: 'The turn failed',
    doneTitle: 'Task dispatched',
    donePill: 'DONE',
    errorTitle: 'Dispatch failed',
    errorPill: 'ERROR',
    noReply: 'The turn finished without a text reply.',
  },
  zh: {
    eyebrow: '新任务',
    badge: '分派',
    titleLabel: '标题',
    titlePlaceholder: '需要做什么？',
    goalLabel: '目标',
    goalPlaceholder: '说明要达到的结果、限制条件，以及怎样算完成…',
    folderLabel: '工作文件夹',
    choose: '选择…',
    folderDialogTitle: '选择工作文件夹',
    expertLabel: '专家',
    workflowLabel: '工作流',
    none: '无',
    dispatch: '分派',
    cancel: '取消',
    dispatching: '正在分派…',
    hint: 'Ctrl+Enter 分派 · Esc 取消',
    titleRequired: '请填写任务标题。',
    goalRequired: '请说明任务要达成的目标。',
    folderInvalid: '无法使用该文件夹。',
    busy: '另一个任务仍在分派中，请等待它完成。',
    failed: '无法分派此任务',
    turnFailed: '本轮执行失败',
    doneTitle: '任务已分派',
    donePill: '完成',
    errorTitle: '分派失败',
    errorPill: '错误',
    noReply: '本轮已结束，但没有文字回复。',
  },
  ko: {
    eyebrow: '새 작업',
    badge: '실행',
    titleLabel: '제목',
    titlePlaceholder: '무엇을 해야 하나요?',
    goalLabel: '목표',
    goalPlaceholder: '원하는 결과, 제약 조건, 완료 기준을 설명하세요…',
    folderLabel: '작업 폴더',
    choose: '선택…',
    folderDialogTitle: '작업 폴더 선택',
    expertLabel: '전문가',
    workflowLabel: '워크플로',
    none: '없음',
    dispatch: '실행',
    cancel: '취소',
    dispatching: '실행 중…',
    hint: 'Ctrl+Enter 실행 · Esc 취소',
    titleRequired: '작업 제목을 입력하세요.',
    goalRequired: '작업이 달성해야 할 목표를 설명하세요.',
    folderInvalid: '이 폴더를 사용할 수 없습니다.',
    busy: '다른 작업이 아직 실행 중입니다. 끝날 때까지 기다리세요.',
    failed: '이 작업을 실행할 수 없습니다',
    turnFailed: '실행이 실패했습니다',
    doneTitle: '작업 실행됨',
    donePill: '완료',
    errorTitle: '실행 실패',
    errorPill: '오류',
    noReply: '실행이 텍스트 답변 없이 끝났습니다.',
  },
}

function labelsFor(lang: string): TaskDispatchLabels {
  return STRINGS[lang] || STRINGS.en
}

// ── Prompt composition ──────────────────────────────────────────────────────

export interface DispatchPersona {
  id: string
  name: string
  emoji: string
  systemPrompt: string
}

export interface DispatchWorkflowStep {
  title: string
  prompt: string
  nodeType?: string
  parallelPrompts?: string[]
}

export interface DispatchWorkflow {
  id: string
  name: string
  icon: string
  steps: DispatchWorkflowStep[]
}

function nonEmpty(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

/** Read `prefs.personas` as the form needs it: id, name, emoji, prompt. */
export function readDispatchPersonas(): DispatchPersona[] {
  let raw: unknown
  try {
    raw = getRawPref('personas')
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const out: DispatchPersona[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = nonEmpty(record.id, 200)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: nonEmpty(record.name, 80) || id,
      emoji: nonEmpty(record.emoji, 16),
      systemPrompt: typeof record.systemPrompt === 'string' ? record.systemPrompt : '',
    })
    if (out.length >= 40) break
  }
  return out
}

/** Read `prefs.workflows` as the form needs it: id, name, icon, ordered steps. */
export function readDispatchWorkflows(): DispatchWorkflow[] {
  let raw: unknown
  try {
    raw = getRawPref('workflows')
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const out: DispatchWorkflow[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = nonEmpty(record.id, 200)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const stepsRaw = Array.isArray(record.steps) ? record.steps : []
    const steps: DispatchWorkflowStep[] = []
    for (const stepRaw of stepsRaw) {
      if (!stepRaw || typeof stepRaw !== 'object') continue
      const step = stepRaw as Record<string, unknown>
      const parallel = Array.isArray(step.parallelPrompts)
        ? step.parallelPrompts.filter((value): value is string => typeof value === 'string')
        : []
      steps.push({
        title: nonEmpty(step.title, 120),
        prompt: typeof step.prompt === 'string' ? step.prompt : '',
        ...(typeof step.nodeType === 'string' ? { nodeType: step.nodeType } : {}),
        ...(parallel.length ? { parallelPrompts: parallel } : {}),
      })
      if (steps.length >= 40) break
    }
    out.push({
      id,
      name: nonEmpty(record.name, 120) || id,
      icon: nonEmpty(record.icon, 16),
      steps,
    })
    if (out.length >= 40) break
  }
  return out
}

function clip(value: string, max: number): string {
  const trimmed = value.trim()
  if (trimmed.length <= max) return trimmed
  return trimmed.slice(0, max).trimEnd()
}

/** `1. <title>: <prompt>` rows, mirroring the workflow queue's prompt rules. */
function workflowStepRows(workflow: DispatchWorkflow): string[] {
  const rows: string[] = []
  let index = 0
  for (const step of workflow.steps) {
    if (!step || step.nodeType === 'note') continue
    const prompts = step.nodeType === 'parallel' && step.parallelPrompts?.length
      ? step.parallelPrompts
      : [step.prompt]
    for (const raw of prompts) {
      const prompt = typeof raw === 'string' ? raw.trim() : ''
      if (!prompt) continue
      index += 1
      const title = step.title.trim() || `Step ${index}`
      rows.push(`${index}. ${title}: ${prompt}`)
      if (rows.length >= 40) return rows
    }
  }
  return rows
}

/**
 * The turn's prompt. The goal stands alone; an expert adds a labelled prompt
 * block; a workflow adds its ordered steps. Each modifier block is bounded and
 * the whole string never exceeds `PROMPT_MAX` — a very long goal cannot crowd
 * the workflow out silently because the budget is spent in block order and the
 * total is computed from what was actually appended.
 */
export function buildTaskDispatchPrompt(
  goal: string,
  persona: DispatchPersona | null,
  workflow: DispatchWorkflow | null,
): string {
  let budget = PROMPT_MAX
  const parts: string[] = []
  const take = (text: string, max: number): string => {
    if (!text.trim() || budget <= 0) return ''
    const block = clip(text, Math.min(max, budget))
    budget -= block.length + 2
    return block
  }

  const goalBlock = take(goal, GOAL_MAX)
  if (goalBlock) parts.push(goalBlock)

  if (persona) {
    const system = clip(persona.systemPrompt, BLOCK_MAX)
    const expert = take([`Expert: ${persona.name}`, system].filter(Boolean).join('\n'), BLOCK_MAX)
    if (expert) parts.push(expert)
  }

  if (workflow) {
    const rows = workflowStepRows(workflow)
    const body = [`Workflow: ${workflow.name}`, ...rows].filter(Boolean).join('\n')
    const block = take(body, BLOCK_MAX)
    if (block) parts.push(block)
  }

  return parts.join('\n\n').slice(0, PROMPT_MAX)
}

// ── Runtime ─────────────────────────────────────────────────────────────────

interface InFlight {
  cancelled: boolean
  taskId: string
  taskTitle: string
  /** The pet animates under this id until the real bridge id is known. */
  petId: string
  bridgeId: string | null
  /** One session row per dispatch, even if both the sink and the promise see it. */
  linked: boolean
  purpose: 'dispatch' | 'followup'
  personaId?: string
  texts: Map<string, string>
  lastTextItem: string
  turnError: string
  done: boolean
  subtype: string
}

let dispatchWin: BrowserWindow | null = null
let previousFocus: BrowserWindow | null = null
let revealTimer: NodeJS.Timeout | null = null
let winHeight = MIN_HEIGHT
let loaded = false
let submitting = false
let inFlight: InFlight | null = null
let ipcReady = false

function ensureIpc(): void {
  if (ipcReady) return
  ipcReady = true
  ipcMain.on('task-dispatch-ready', handleReady)
  ipcMain.on('task-dispatch-submit', handleSubmitEvent)
  ipcMain.on('task-dispatch-close', handleClose)
  ipcMain.on('task-dispatch-focus', handleFocus)
  ipcMain.on('task-dispatch-resize', handleResize)
  ipcMain.on('task-dispatch-open', handleOpenEvent)
  ipcMain.handle('task-dispatch-pick-folder', handlePickFolder)
}

function isSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!dispatchWin || dispatchWin.isDestroyed()) return false
  return BrowserWindow.fromWebContents(event.sender) === dispatchWin
}

function send(channel: string, data: Record<string, unknown>): void {
  if (!dispatchWin || dispatchWin.isDestroyed()) return
  try {
    dispatchWin.webContents.send(channel, data)
  } catch {
    // The window went away between the guard and the send.
  }
}

function clearRevealTimer(): void {
  if (!revealTimer) return
  clearTimeout(revealTimer)
  revealTimer = null
}

function resolveMode(): 'light' | 'dark' {
  let theme = ''
  try {
    theme = String(getPref('theme') || '')
  } catch { /* defaults below */ }
  if (theme === 'light') return 'light'
  if (theme === 'vscode') return 'dark'
  try {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  } catch {
    return 'dark'
  }
}

function defaultFolder(): string {
  try {
    const workingDir = getPref('workingDir')
    if (typeof workingDir === 'string' && workingDir.trim()) return workingDir.trim()
  } catch { /* home below */ }
  return os.homedir()
}

/**
 * Above the pet when it fits, below it when it does not, centred otherwise.
 * Without a pet (hidden or gone) the form opens in the middle of the primary
 * display. The result always stays inside the display's work area.
 */
function computeBounds(height: number): Rectangle | null {
  let display: Electron.Display
  const pet = (() => {
    try { return getClawdPetRect() ?? null } catch { return null }
  })()
  try {
    display = pet
      ? screen.getDisplayNearestPoint({
          x: Math.round(pet.x + pet.width / 2),
          y: Math.round(pet.y + pet.height / 2),
        })
      : screen.getPrimaryDisplay()
  } catch {
    return null
  }
  const area = display.workArea
  const width = Math.min(WIDTH, Math.max(320, area.width - EDGE_MARGIN * 2))
  const boundedHeight = Math.min(
    Math.max(MIN_HEIGHT, Math.round(height)),
    Math.max(MIN_HEIGHT, area.height - EDGE_MARGIN * 2),
  )
  let x: number
  let y: number

  if (!pet) {
    x = area.x + Math.round((area.width - width) / 2)
    y = area.y + Math.round((area.height - boundedHeight) / 2)
  } else {
    const centerX = Math.round(pet.x + pet.width / 2)
    x = clamp(
      Math.round(centerX - width / 2),
      area.x + EDGE_MARGIN,
      area.x + area.width - width - EDGE_MARGIN,
    )
    const above = Math.round(pet.y - boundedHeight - PET_GAP)
    const below = Math.round(pet.y + pet.height + PET_GAP)
    if (above >= area.y + EDGE_MARGIN) {
      y = above
    } else if (below + boundedHeight <= area.y + area.height - EDGE_MARGIN) {
      y = below
    } else {
      y = area.y + Math.round((area.height - boundedHeight) / 2)
    }
  }

  return {
    x: Math.round(clamp(x, area.x + EDGE_MARGIN, area.x + area.width - width - EDGE_MARGIN)),
    y: Math.round(clamp(y, area.y + EDGE_MARGIN, area.y + area.height - boundedHeight - EDGE_MARGIN)),
    width,
    height: boundedHeight,
  }
}

function reveal(): void {
  if (!dispatchWin || dispatchWin.isDestroyed() || dispatchWin.isVisible()) return
  clearRevealTimer()
  const focused = BrowserWindow.getFocusedWindow()
  previousFocus = focused && focused !== dispatchWin ? focused : null
  // Applied before the first show: on Windows a transparent, focusable window
  // otherwise gets a taskbar button for the fraction of a second it is up.
  try { dispatchWin.setSkipTaskbar(true) } catch { /* platform does not support it */ }
  dispatchWin.show()
  dispatchWin.focus()
}

/**
 * Destroy the form. `restoreFocus` hands the keyboard back to whatever owned
 * it when the window opened (the brief, the chat), and only when that is gone
 * to the pet. An in-flight turn is never cancelled here: once Dispatch has
 * been accepted the window is disposable and the turn owns the work.
 */
function close(restoreFocus = true): void {
  clearRevealTimer()
  loaded = false
  winHeight = MIN_HEIGHT
  const win = dispatchWin
  dispatchWin = null
  if (win && !win.isDestroyed()) {
    try { win.destroy() } catch (err) {
      logWarn('task dispatch destroy failed:', cleanErrorText(err))
    }
  }
  const restore = previousFocus
  previousFocus = null
  if (!restoreFocus) return
  const target = restore && !restore.isDestroyed() && restore.isVisible()
    ? restore
    : (() => {
        try { return getClawdWindow() } catch { return null }
      })()
  if (target && !target.isDestroyed()) {
    try { target.focus() } catch { /* window may be on its way out */ }
  }
}

/** Open the form, or bring the live one back without discarding a draft. */
export function openTaskDispatch(): boolean {
  ensureIpc()
  if (dispatchWin && !dispatchWin.isDestroyed()) {
    if (!dispatchWin.isVisible()) reveal()
    else dispatchWin.focus()
    send('task-dispatch-focus', {})
    return true
  }

  const initialHeight = MIN_HEIGHT
  const bounds = computeBounds(initialHeight)
  if (!bounds) return false

  let personas: DispatchPersona[] = []
  let workflows: DispatchWorkflow[] = []
  try { personas = readDispatchPersonas() } catch { /* form opens without them */ }
  try { workflows = readDispatchWorkflows() } catch { /* form opens without them */ }
  const labels = labelsFor(getClawdLanguage())

  try {
    dispatchWin = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      // A page-level form, not part of the pet. It opens in front via
      // show()+focus(), then behaves like a normal window behind other apps.
      alwaysOnTop: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      ...(isLinux ? { type: LINUX_WINDOW_TYPE } : {}),
      ...(isMac ? { type: 'panel', roundedCorners: false } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'clawd', 'src', 'preload-task-dispatch.js'),
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    })
  } catch (err) {
    dispatchWin = null
    logWarn('task dispatch window creation failed:', cleanErrorText(err))
    return false
  }

  winHeight = dispatchWin.getBounds().height
  if (isLinux) dispatchWin.setSkipTaskbar(true)

  // A typed form is a draft, not a HUD: a click-away (or a native select
  // dropdown) must not throw the title and goal away. Escape and Cancel close
  // it; the reveal timeout still closes a page that never painted.
  dispatchWin.on('closed', () => {
    clearRevealTimer()
    dispatchWin = null
    loaded = false
    previousFocus = null
    winHeight = MIN_HEIGHT
  })
  dispatchWin.webContents.once('did-finish-load', () => {
    if (!dispatchWin || dispatchWin.isDestroyed()) return
    send('task-dispatch-show', {
      mode: resolveMode(),
      labels,
      defaultFolder: defaultFolder(),
      personas: personas.map(persona => ({
        id: persona.id,
        name: persona.name,
        emoji: persona.emoji,
      })),
      workflows: workflows.map(workflow => ({
        id: workflow.id,
        name: workflow.name,
        icon: workflow.icon,
      })),
    })
    loaded = true
  })
  dispatchWin.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
    if (isMainFrame === false) return
    close()
  })
  dispatchWin.webContents.on('render-process-gone', () => close())

  dispatchWin.loadFile(path.join(__dirname, 'clawd', 'src', 'task-dispatch.html'))

  // If the page never reports that it painted, showing it would leave an
  // invisible window that still swallows clicks and the keyboard.
  revealTimer = setTimeout(() => close(false), REVEAL_TIMEOUT_MS)
  revealTimer.unref?.()
  return true
}

export function isTaskDispatchOpen(): boolean {
  return !!(dispatchWin && !dispatchWin.isDestroyed() && dispatchWin.isVisible())
}

// ── Submit ──────────────────────────────────────────────────────────────────

function normalizeTitle(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  return collapsed.length > TITLE_MAX ? collapsed.slice(0, TITLE_MAX).trimEnd() : collapsed
}

function normalizeGoal(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, GOAL_MAX)
}

function resolvePersona(id: unknown): DispatchPersona | null {
  if (typeof id !== 'string' || !id) return null
  return readDispatchPersonas().find(persona => persona.id === id) ?? null
}

function resolveWorkflow(id: unknown): DispatchWorkflow | null {
  if (typeof id !== 'string' || !id) return null
  return readDispatchWorkflows().find(workflow => workflow.id === id) ?? null
}

/**
 * The gate the quick-ask/capture paths use: the folder must be absolute and
 * inside a root the app was given. The dialog path registers the pick first,
 * so a folder the user just chose resolves here without widening anything.
 */
function resolveFolder(raw: unknown): string {
  const fallback = defaultFolder()
  const requested = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback
  if (!path.isAbsolute(requested)) throw new Error('Path must be an absolute path')
  const stat = fs.statSync(requested)
  if (!stat.isDirectory()) throw new Error('That path is not a folder')
  let prefWorkingDir: string | undefined
  try {
    const value = getPref('workingDir')
    if (typeof value === 'string' && value.trim()) prefWorkingDir = value
  } catch { /* home/.claude/grants still apply */ }
  return safePath(requested, getAllowedFsRoots(prefWorkingDir || fallback))
}

function showInlineError(
  message: string,
  kind: 'error' | 'empty' | 'busy' = 'error',
  field?: 'title' | 'goal' | 'folder',
): void {
  send('task-dispatch-error', {
    message,
    kind,
    ...(field ? { field } : {}),
  })
}

function petState(state: 'thinking' | 'idle', id: string): void {
  try { notifyClawdState(state, id) } catch { /* pet may be absent */ }
}

function idlePet(attempt: InFlight): void {
  petState('idle', attempt.petId)
  if (attempt.bridgeId && attempt.bridgeId !== attempt.petId) {
    petState('idle', attempt.bridgeId)
  }
}

function reapBridge(bridgeId: string | null): void {
  if (!bridgeId) return
  setImmediate(() => {
    try { abortCliTurn(bridgeId) } catch { /* already gone */ }
  })
}

function linkAttempt(attempt: InFlight, sessionId: string): void {
  if (attempt.linked || !isValidSessionId(sessionId)) return
  attempt.linked = true
  try {
    const result = linkTaskSession(attempt.taskId, {
      sessionId,
      purpose: attempt.purpose,
      ...(attempt.personaId ? { personaId: attempt.personaId } : {}),
    })
    if (!result.ok) logWarn(`task dispatch could not link session ${sessionId}:`, result.error)
  } catch (err) {
    logWarn('task dispatch session link failed:', cleanErrorText(err))
  }
}

function replyText(attempt: InFlight): string {
  const last = attempt.lastTextItem ? attempt.texts.get(attempt.lastTextItem) || '' : ''
  if (last.trim()) return last
  let best = ''
  for (const value of attempt.texts.values()) {
    if (value.length > best.length) best = value
  }
  return best
}

function clipNotice(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > NOTICE_MESSAGE_MAX
    ? `${oneLine.slice(0, NOTICE_MESSAGE_MAX).trimEnd()}…`
    : oneLine
}

function writeResultMaterial(attempt: InFlight, text: string): void {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const body = text.length > RESULT_NOTE_MAX ? text.slice(0, RESULT_NOTE_MAX) : text
    const result = addTextMaterial(attempt.taskId, {
      name: `dispatch-result-${stamp}.md`,
      text: `# ${attempt.taskTitle}\n\n${body}\n`,
      source: 'unknown',
    })
    if (!result.ok) logWarn('task dispatch result note failed:', result.error)
  } catch (err) {
    // The note is a courtesy; the turn's answer still reaches the notice.
    logWarn('task dispatch result note failed:', cleanErrorText(err))
  }
}

function showResultNotice(
  attempt: InFlight,
  mode: 'done' | 'error',
  title: string,
  pill: string,
  message: string,
  sessionId: string,
): void {
  try {
    showClawdNotice(
      {
        kind: mode === 'error' ? 'warning' : 'success',
        title,
        message: clipNotice(`${attempt.taskTitle} — ${message}`) || message,
        pill,
        mode: mode === 'error' ? 'error' : 'done',
        lang: getClawdLanguage(),
        clickAction: 'open',
        typed: true,
        ...(sessionId ? { sessionId } : {}),
      },
      NOTICE_TTL_MS,
      action => {
        if (action) {
          try { openClawdTasksRoute(attempt.taskId) } catch (err) {
            logWarn('task dispatch could not open the task:', cleanErrorText(err))
          }
        }
      },
      { userInitiated: true },
    )
  } catch (err) {
    logWarn('task dispatch notice failed:', cleanErrorText(err))
  }
}

function finishTurn(attempt: InFlight, data: Record<string, unknown>): void {
  if (attempt.done) return
  attempt.done = true
  if (inFlight === attempt) inFlight = null
  idlePet(attempt)
  reapBridge(attempt.bridgeId)

  const labels = labelsFor(getClawdLanguage())
  const sessionRaw = data.claudeSessionId ?? data.codexThreadId ?? attempt.bridgeId
  const sessionId = typeof sessionRaw === 'string' && isValidSessionId(sessionRaw)
    ? sessionRaw
    : (typeof attempt.bridgeId === 'string' && isValidSessionId(attempt.bridgeId) ? attempt.bridgeId : '')
  if (sessionId) linkAttempt(attempt, sessionId)

  const subtype = typeof data.subtype === 'string' ? data.subtype : 'unknown'
  attempt.subtype = subtype

  if (subtype === 'success') {
    const text = replyText(attempt).trim() || labels.noReply
    writeResultMaterial(attempt, text)
    showResultNotice(attempt, 'done', labels.doneTitle, labels.donePill, text, sessionId)
    return
  }

  if (subtype === 'error') {
    const event = data.event && typeof data.event === 'object'
      ? data.event as Record<string, unknown>
      : null
    const turn = event && event.turn && typeof event.turn === 'object'
      ? event.turn as Record<string, unknown>
      : null
    const engineError = turn && turn.error && typeof turn.error === 'object'
      ? String((turn.error as Record<string, unknown>).message || '')
      : ''
    const message = cleanErrorText(attempt.turnError || engineError || labels.turnFailed) || labels.turnFailed
    // If the form is still on screen the user can read the failure where they
    // wrote the job. Once it is gone the pet's notice is the honest surface.
    if (dispatchWin && !dispatchWin.isDestroyed() && loaded) {
      send('task-dispatch-state', { state: 'idle' })
      showInlineError(message)
    } else {
      showResultNotice(attempt, 'error', labels.errorTitle, labels.errorPill, message, sessionId)
    }
  }
  // interrupted/unknown: no card. A stopped turn is not a failed task.
}

function makeSink(attempt: InFlight): BridgeSink {
  return (channel, data) => {
    if (attempt.cancelled || attempt.done) return
    if (channel === 'cli:assistantText') {
      const itemId = typeof data.itemId === 'string' && data.itemId ? data.itemId : '__text'
      const text = typeof data.text === 'string' ? data.text : ''
      if (!text) return
      attempt.texts.set(itemId, (attempt.texts.get(itemId) || '') + text)
      attempt.lastTextItem = itemId
      return
    }
    if (channel === 'cli:toolUse') return
    if (channel === 'cli:turnError') {
      if (data.willRetry === true) return
      if (typeof data.message === 'string' && data.message) attempt.turnError = data.message
      return
    }
    if (channel === 'cli:error') {
      if (typeof data.error === 'string' && data.error) attempt.turnError = data.error
      return
    }
    if (channel === 'cli:result') {
      finishTurn(attempt, data)
      return
    }
    if (channel === 'cli:processExit') {
      if (!attempt.done) finishTurn(attempt, { subtype: 'error' })
    }
  }
}

async function handleSubmit(raw: unknown): Promise<void> {
  // Check the durable in-flight turn before the per-window submit flag: after
  // a successful dispatch the form is gone and `submitting` is false, so a
  // second window's submit is the one that must be refused. During this
  // window's own submit both are true; busy is the more informative answer.
  if (inFlight) {
    showInlineError(labelsFor(getClawdLanguage()).busy, 'busy')
    return
  }
  if (submitting) return

  const labels = labelsFor(getClawdLanguage())
  const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const title = normalizeTitle(payload.title)
  if (!title) {
    showInlineError(labels.titleRequired, 'empty', 'title')
    return
  }
  const goal = normalizeGoal(payload.goal)
  if (!goal) {
    showInlineError(labels.goalRequired, 'empty', 'goal')
    return
  }

  let folder: string
  try {
    folder = resolveFolder(payload.folder)
  } catch (err) {
    const detail = cleanErrorText(err)
    showInlineError(detail ? `${labels.folderInvalid} ${detail}` : labels.folderInvalid, 'error', 'folder')
    return
  }

  const persona = resolvePersona(payload.personaId)
  const workflow = resolveWorkflow(payload.workflowId)
  const prompt = buildTaskDispatchPrompt(goal, persona, workflow)

  submitting = true
  send('task-dispatch-state', { state: 'dispatching' })

  let created: ReturnType<typeof createTask>
  try {
    created = createTask({
      title,
      brief: goal.slice(0, MAX_TASK_BRIEF_CHARS),
      parentDirectory: folder,
    })
  } catch (err) {
    submitting = false
    send('task-dispatch-state', { state: 'idle' })
    const detail = cleanErrorText(err)
    showInlineError(detail ? `${labels.failed}: ${detail}` : labels.failed, 'error')
    return
  }
  if (!created.ok) {
    submitting = false
    send('task-dispatch-state', { state: 'idle' })
    const detail = created.error.trim()
    showInlineError(detail ? `${labels.failed}: ${detail}` : labels.failed, 'error')
    return
  }

  const task: TaskView = created.task
  const attempt: InFlight = {
    cancelled: false,
    taskId: task.id,
    taskTitle: task.title,
    petId: `task-dispatch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    bridgeId: null,
    linked: false,
    purpose: created.reused === true ? 'followup' : 'dispatch',
    ...(persona ? { personaId: persona.id } : {}),
    texts: new Map(),
    lastTextItem: '',
    turnError: '',
    done: false,
    subtype: '',
  }
  inFlight = attempt
  petState('thinking', attempt.petId)

  let result: { success: boolean; sessionId?: string; error?: string; code?: string }
  try {
    result = await dispatchEngineTurn(
      {
        prompt,
        cwd: task.directory,
        model: getPref('model'),
        permissionMode: getPref('permissionMode'),
        // Persist the thread: the finished notice opens a real conversation.
        ephemeral: false,
        internalTag: 'task-dispatch',
      },
      makeSink(attempt),
      // No renderer-facing stream and no approval surface that cannot answer.
      { internal: true, requireAuth: true },
    )
  } catch (err) {
    result = { success: false, error: cleanErrorText(err) }
  }

  submitting = false

  if (attempt.cancelled) {
    if (inFlight === attempt) inFlight = null
    idlePet(attempt)
    if (result.success && result.sessionId) {
      try { abortCliTurn(result.sessionId) } catch { /* bridge already gone */ }
    }
    return
  }

  if (!result.success) {
    if (attempt.done) {
      // The sink already finalized the turn (a start that failed after the
      // bridge reported it). Its card or inline error is the honest surface.
      return
    }
    if (inFlight === attempt) inFlight = null
    idlePet(attempt)
    const detail = cleanErrorText(result.error) || labels.turnFailed
    if (dispatchWin && !dispatchWin.isDestroyed() && loaded) {
      send('task-dispatch-state', { state: 'idle' })
      showInlineError(detail)
    } else {
      showResultNotice(attempt, 'error', labels.errorTitle, labels.errorPill, detail, '')
    }
    return
  }

  // The turn was accepted. Link the conversation to the task now, while the
  // id is in hand; the sink also links if the result arrives before this line.
  const sessionId = typeof result.sessionId === 'string' ? result.sessionId : ''
  if (sessionId) linkAttempt(attempt, sessionId)
  attempt.bridgeId = sessionId || null
  if (attempt.bridgeId && attempt.bridgeId !== attempt.petId) {
    if (!attempt.done) petState('thinking', attempt.bridgeId)
    petState('idle', attempt.petId)
    attempt.petId = attempt.bridgeId
  }
  if (attempt.done) {
    // The result beat the dispatch promise (common with a fast engine), so
    // finishTurn reaped before the bridge id was known. Reap it here.
    reapBridge(attempt.bridgeId)
  }

  // Accepted: the form has done its job. The turn continues into the pet's
  // notice; a later turn failure is reported there, not into a closed window.
  if (attempt.subtype !== 'error') {
    if (dispatchWin && !dispatchWin.isDestroyed()) close(true)
  }
}

// ── IPC ─────────────────────────────────────────────────────────────────────

function handleReady(event: IpcMainEvent): void {
  if (!isSender(event)) return
  reveal()
}

function handleSubmitEvent(event: IpcMainEvent, raw: unknown): void {
  if (!isSender(event)) return
  void handleSubmit(raw)
}

function handleClose(event: IpcMainEvent): void {
  if (!isSender(event)) return
  close()
}

function handleFocus(event: IpcMainEvent): void {
  if (!isSender(event)) return
  if (dispatchWin && !dispatchWin.isDestroyed()) dispatchWin.focus()
}

function handleOpenEvent(event: IpcMainEvent): void {
  // A pet surface's own "New task" button. The caller is a trusted page, but
  // opening the form does not depend on which page asked.
  void event
  openTaskDispatch()
}

function handleResize(event: IpcMainEvent, raw: unknown): void {
  if (!isSender(event) || !dispatchWin || dispatchWin.isDestroyed()) return
  const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const requested = typeof payload.height === 'number' && Number.isFinite(payload.height)
    ? Math.round(payload.height)
    : MIN_HEIGHT
  const bounds = computeBounds(Math.max(MIN_HEIGHT, requested))
  if (!bounds) return
  if (bounds.height === winHeight) return
  winHeight = bounds.height
  try {
    dispatchWin.setBounds(bounds)
  } catch (err) {
    logWarn('task dispatch resize failed:', cleanErrorText(err))
  }
}

async function handlePickFolder(event: IpcMainInvokeEvent, raw: unknown): Promise<string | null> {
  if (!isSender(event) || !dispatchWin || dispatchWin.isDestroyed()) return null
  const labels = labelsFor(getClawdLanguage())
  const seed = typeof raw === 'string' && raw.trim() ? raw.trim() : defaultFolder()
  try {
    const result = await dialog.showOpenDialog(dispatchWin, {
      properties: ['openDirectory'],
      title: labels.folderDialogTitle,
      ...(path.isAbsolute(seed) && fs.existsSync(seed) ? { defaultPath: seed } : {}),
    })
    if (result.canceled || !result.filePaths[0]) return null
    const picked = result.filePaths[0]
    // The one place a folder becomes readable: the user answered an OS dialog.
    try { registerAllowedRoot(picked) } catch { /* session grant still applies */ }
    return picked
  } catch (err) {
    logWarn('task dispatch folder picker failed:', cleanErrorText(err))
    return null
  }
}

/** Register the module's channels. Safe to call more than once. */
export function initTaskDispatch(): void {
  ensureIpc()
}

/** Close the form and stop its channels; an in-flight turn is aborted. */
export function shutdownTaskDispatch(): void {
  close(false)
  if (inFlight) {
    inFlight.cancelled = true
    if (inFlight.bridgeId) {
      try { abortCliTurn(inFlight.bridgeId) } catch { /* already gone */ }
    }
    inFlight = null
  }
  if (!ipcReady) return
  ipcReady = false
  ipcMain.removeListener('task-dispatch-ready', handleReady)
  ipcMain.removeListener('task-dispatch-submit', handleSubmitEvent)
  ipcMain.removeListener('task-dispatch-close', handleClose)
  ipcMain.removeListener('task-dispatch-focus', handleFocus)
  ipcMain.removeListener('task-dispatch-resize', handleResize)
  ipcMain.removeListener('task-dispatch-open', handleOpenEvent)
  ipcMain.removeHandler('task-dispatch-pick-folder')
}
