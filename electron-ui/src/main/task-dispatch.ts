/**
 * task-dispatch — the window behind "New Task".
 *
 * The pet used to open its chat surface with `{ fresh: true }`: a blank
 * conversation is a fine place to think, but a poor place to hand over a
 * specific piece of work. This window is the hand-over form instead: a goal
 * and the files the job needs. The task is created under a provisional title
 * derived from the goal; the model's `Title:` line summarizes the real one.
 * It creates the task in AIPA's own
 * `~/AIPA/Tasks` root (the user names no folder), copies the attached files
 * into the task's `materials/`, starts one turn there, and returns the answer
 * to the pet as a notice whose click opens the task.
 *
 * The equipped skills, workflows and experts are all already in the assembled
 * system prefix (turn assembly loads the loadout), so the form asks for none
 * of them: the prompt tells the model to pick what fits and say which one it
 * used. Equipping stays the user's; selection is the model's. On success the
 * answer's `Used: <name>` line (when present) is lifted out of the result
 * material and led in the notice detail, so the user sees what was picked.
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
 * real conversation.
 */
import { BrowserWindow, dialog, ipcMain, nativeTheme, screen } from 'electron'
import fs from 'fs'
import path from 'path'
import { getPref } from './config/config-manager'
import { getAllowedFsRoots, isValidSessionId, safePath } from './utils/validate'
import {
  addMaterials,
  addTextMaterial,
  createTask,
  deleteTask,
  linkTaskSession,
  MAX_TASK_BRIEF_CHARS,
  refileTaskByExpertise,
  updateTask,
  type TaskMaterialSource,
  type TaskView,
} from './tasks/task-store'
import type { TaskAgent } from './org/task-agent'
import { resolveTaskAgentForTask, runtimeUiLocale } from './org/task-agent-runtime'
import { modelFamilyOf } from './engines/model-family'
import { getSelectedEngineId } from './engines/registry'
import { dispatchEngineTurn } from './engines/dispatch'
import { abortCliTurn } from './ipc/register/cli/register-cli-handlers'
import { answerInternalRequest, internalRequestsAllowed } from './ipc/register/cli/internal-request-answer'
import { broadcastToPetSurfaces } from './ipc/pet-surface-push'
import { refreshClawdTaskBadge } from './clawd-task-badge'
import { notifyClawdState } from './clawd-bridge'
import {
  getClawdLanguage,
  getClawdPetRect,
  getClawdWindow,
  openClawdTasksRoute,
  showClawdNotice,
  withExistingClawdMainWindow,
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

/** The dispatch title cap. The store accepts 200; a title is a title, not a brief. */
const TITLE_MAX = 120
/** The goal is the core of the prompt; the delegation block is a modifier. */
const GOAL_MAX = 6000
/**
 * The one instruction block that tells the model the equipped capabilities are
 * available and it should choose. Bounded well under the brief's 400-char cap.
 */
const DELEGATION_MAX = 360
const PROMPT_MAX = 12000
/** The form's own material caps; the store copies what survives these. */
const MAX_FILES = 10
/** The form's total attachment budget; no single file may exceed it either. */
const MAX_TOTAL_BYTES = 50 * 1024 * 1024
const MAX_FILES_IPC = 40
/** The result note is a summary material, not a transcript backup. */
const RESULT_NOTE_MAX = 8000
const NOTICE_MESSAGE_MAX = 240
const NOTICE_TTL_MS = 7000
/** Background title fallback: each input field and the turn's own bound. */
const TITLE_FALLBACK_INPUT_MAX = 400
const TITLE_FALLBACK_TIMEOUT_MS = 30_000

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

/**
 * Tell every surface that shows tasks that the store was written here.
 *
 * `setTaskStatus` calls `updateTask` directly (not through the `tasks:*` IPC
 * handler), so no `tasks:changed` broadcast happens on its own. The main
 * window, the pet's Tasks panel and the needs-you badge each need the bare
 * signal to re-read the store while the user watches a dispatched job.
 */
function notifyTaskChanged(): void {
  try {
    withExistingClawdMainWindow(win => {
      if (!win.webContents.isDestroyed()) win.webContents.send('tasks:changed')
    })
  } catch { /* no main window */ }
  try { broadcastToPetSurfaces('pet-menu-tasks-updated') } catch { /* no pet surface */ }
  try { refreshClawdTaskBadge() } catch { /* badge not started */ }
}

/**
 * Best-effort task status write for a dispatch. The task list is the surface
 * where the user watches a dispatched job, so it must show whether the job is
 * running and how it ended; a store failure is logged and never allowed to
 * abort a turn or skip its notice.
 */
function setTaskStatus(
  taskId: string,
  status: 'in_progress' | 'done' | 'needs_you' | 'inbox',
  note?: string,
): void {
  try {
    const result = updateTask(taskId, { status, ...(note ? { note } : {}) })
    if (!result.ok) {
      logWarn(`task dispatch status update (${status}) failed:`, result.error)
      return
    }
    notifyTaskChanged()
  } catch (err) {
    logWarn(`task dispatch status update (${status}) failed:`, cleanErrorText(err))
  }
}

// ── Strings ─────────────────────────────────────────────────────────────────
// The module's own copy, in the pet's three languages. Deliberately inline:
// the renderer's locale JSON and the pet's i18n table are owned elsewhere.

export interface TaskDispatchLabels {
  eyebrow: string
  badge: string
  scope: string
  goalLabel: string
  goalPlaceholder: string
  materialsLabel: string
  materialsHint: string
  materialsLimit: string
  removeFile: string
  filesDialogTitle: string
  materialsTooMany: string
  materialsTooLarge: string
  materialsUnreadable: string
  materialsFailed: string
  dispatch: string
  cancel: string
  close: string
  dispatching: string
  hint: string
  goalRequired: string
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
    scope: 'AIPA',
    goalLabel: 'Goal',
    goalPlaceholder: 'Describe the outcome, constraints, and what done looks like…',
    materialsLabel: 'Task materials',
    materialsHint: 'Drop files here, or click to choose',
    materialsLimit: 'Up to 10 files · 50 MB',
    removeFile: 'Remove',
    filesDialogTitle: 'Choose task materials',
    materialsTooMany: 'You can attach at most 10 files.',
    materialsTooLarge: 'Those files exceed the 50 MB limit.',
    materialsUnreadable: 'Those files cannot be attached.',
    materialsFailed: 'Some materials could not be added',
    dispatch: 'Dispatch',
    cancel: 'Cancel',
    close: 'Close',
    dispatching: 'Dispatching…',
    hint: 'Ctrl+Enter dispatches · Esc cancels',
    goalRequired: 'Describe what the task should achieve.',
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
    scope: 'AIPA',
    goalLabel: '目标',
    goalPlaceholder: '说明要达到的结果、限制条件，以及怎样算完成…',
    materialsLabel: '任务资料',
    materialsHint: '拖动文件到此处，或点击选择',
    materialsLimit: '最多 10 个文件 · 50 MB',
    removeFile: '移除',
    filesDialogTitle: '选择任务资料',
    materialsTooMany: '最多只能附加 10 个文件。',
    materialsTooLarge: '这些文件超过了 50 MB 限制。',
    materialsUnreadable: '无法附加这些文件。',
    materialsFailed: '部分资料无法添加',
    dispatch: '分派',
    cancel: '取消',
    close: '关闭',
    dispatching: '正在分派…',
    hint: 'Ctrl+Enter 分派 · Esc 取消',
    goalRequired: '请说明任务要达成的目标。',
    busy: '另一个任务仍在分派中，请等待它完成。',
    failed: '无法分派此任务',
    turnFailed: '本轮执行失败',
    doneTitle: '任务已分派',
    donePill: '完成',
    errorTitle: '分派失败',
    errorPill: '错误',
    noReply: '本轮已结束，但没有文字回复。',
  },
  'zh-TW': {
    eyebrow: '新任務',
    badge: '分派',
    scope: 'AIPA',
    goalLabel: '目標',
    goalPlaceholder: '說明要達成的結果、限制條件，以及怎樣算完成…',
    materialsLabel: '任務資料',
    materialsHint: '拖曳檔案到此處，或點擊選擇',
    materialsLimit: '最多 10 個檔案 · 50 MB',
    removeFile: '移除',
    filesDialogTitle: '選擇任務資料',
    materialsTooMany: '最多只能附加 10 個檔案。',
    materialsTooLarge: '這些檔案超過了 50 MB 限制。',
    materialsUnreadable: '無法附加這些檔案。',
    materialsFailed: '部分資料無法加入',
    dispatch: '分派',
    cancel: '取消',
    close: '關閉',
    dispatching: '正在分派…',
    hint: 'Ctrl+Enter 分派 · Esc 取消',
    goalRequired: '請說明任務要達成的目標。',
    busy: '另一個任務仍在分派中，請等待它完成。',
    failed: '無法分派此任務',
    turnFailed: '本輪執行失敗',
    doneTitle: '任務已分派',
    donePill: '完成',
    errorTitle: '分派失敗',
    errorPill: '錯誤',
    noReply: '本輪已結束，但沒有文字回覆。',
  },
  ko: {
    eyebrow: '새 작업',
    badge: '실행',
    scope: 'AIPA',
    goalLabel: '목표',
    goalPlaceholder: '원하는 결과, 제약 조건, 완료 기준을 설명하세요…',
    materialsLabel: '작업 자료',
    materialsHint: '파일을 여기로 끌어다 놓거나 클릭해 선택하세요',
    materialsLimit: '최대 10개 파일 · 50 MB',
    removeFile: '제거',
    filesDialogTitle: '작업 자료 선택',
    materialsTooMany: '파일은 최대 10개까지 첨부할 수 있습니다.',
    materialsTooLarge: '파일이 50 MB 제한을 넘습니다.',
    materialsUnreadable: '이 파일들은 첨부할 수 없습니다.',
    materialsFailed: '일부 자료를 추가하지 못했습니다',
    dispatch: '실행',
    cancel: '취소',
    close: '닫기',
    dispatching: '실행 중…',
    hint: 'Ctrl+Enter 실행 · Esc 취소',
    goalRequired: '작업이 달성해야 할 목표를 설명하세요.',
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
  // The form's own table is en/zh/ko; Traditional Chinese uses the zh copy as
  // its safe base rather than dropping to English.
  if (STRINGS[lang]) return STRINGS[lang]
  if (typeof lang === 'string' && lang.toLowerCase().startsWith('zh')) return STRINGS.zh
  return STRINGS.en
}

// ── Prompt composition ──────────────────────────────────────────────────────

function clip(value: string, max: number): string {
  const trimmed = value.trim()
  if (trimmed.length <= max) return trimmed
  return trimmed.slice(0, max).trimEnd()
}

/**
 * The instruction that hands capability selection to the model.
 *
 * Turn assembly already puts every equipped skill, workflow and expert in the
 * system prefix (see `turns/turn-context.ts`), so the form asks for none of
 * them. This block only says they are there and asks the model to choose; it
 * is deliberately small and is placed after the goal.
 */
const DELEGATION_BLOCK =
  'The equipped skills, workflows and experts are available in this turn. ' +
  'Use the ones that fit this task, without asking me to choose. ' +
  'Begin your reply with one line: Title: <short task title in the user\'s language, at most 30 characters>, then the answer. ' +
  'If you used a workflow or expert, end your answer with one line: Used: <name>.'
  .slice(0, DELEGATION_MAX)

/**
 * The turn's prompt: the goal, then the bounded delegation block. The budget is
 * spent in that order and the result never exceeds `PROMPT_MAX`, so a very long
 * goal cannot silently drop the instruction — it is clipped, and the goal is
 * returned whole only when it fits (the goal is clipped to `GOAL_MAX` first).
 */
export function buildTaskDispatchPrompt(goal: string): string {
  let budget = PROMPT_MAX
  const goalBlock = clip(goal, Math.min(GOAL_MAX, budget))
  if (!goalBlock) return ''
  budget -= goalBlock.length + 2
  const delegation = budget > 0 ? clip(DELEGATION_BLOCK, budget) : ''
  return (delegation ? goalBlock + '\n\n' + delegation : goalBlock).slice(0, PROMPT_MAX)
}

/** The single `Used: <name>` line, if the answer has one. */
export function extractUsedLine(text: string): string {
  const match = /^Used:\s*(\S.{0,80})$/m.exec(text || '')
  return match ? 'Used: ' + match[1].trim() : ''
}

// ── Department agent ────────────────────────────────────────────────────────

/**
 * The department agent and desk context for a dispatched task. Read from the
 * shared runtime resolver (main org store + persona catalogue); best-effort,
 * because organisation data must never block a dispatch. An unfiled task
 * resolves to an empty prefix and keeps the plain-assistant behaviour.
 */
function resolveDispatchAgent(task: Pick<TaskView, 'departmentId' | 'routingReason' | 'routedBy'>): TaskAgent {
  const agent = resolveTaskAgentForTask(task, { locale: runtimeUiLocale(), now: Date.now() })
  if (agent.missingPersonaId) {
    logWarn(`task dispatch department agent ${agent.missingPersonaId} is missing; running the desk without that persona`)
  }
  return agent
}

/**
 * Model precedence for a dispatch: the acting persona's preferred model wins
 * over the equipped model only when it belongs to the selected engine's family;
 * a preset Claude id must not be sent to Codex just because a desk chose it.
 */
function dispatchModel(agent: TaskAgent): string {
  const fallback = getPref('model')
  const preferred = agent.persona?.model
  if (!preferred) return fallback
  try {
    if (modelFamilyOf(preferred) === getSelectedEngineId()) return preferred
  } catch { /* keep the equipped model */ }
  return fallback
}

/**
 * Split the answer's `Used: …` line from the prose. The provenance goes to the
 * notice detail; the material keeps the answer without that one line.
 */
export function splitUsedLine(text: string): { text: string; used: string } {
  const used = extractUsedLine(text)
  if (!used) return { text, used: '' }
  const kept = (text || '').split(/\r?\n/).filter(line => !/^Used:\s*\S/.test(line))
  const trimmed = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
  return { text: trimmed, used }
}

/**
 * The model's own task-title line. The form no longer asks for a title; the
 * prompt asks the model to open its reply with `Title: <short title>`, in the
 * user's language. Accepts the three UI languages, optional markdown bold and
 * an optional leading `#`. Only the first non-empty line is considered so a
 * body that happens to mention "Title:" is left alone.
 */
const TITLE_LINE_RE =
  /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:Title|标题|제목)\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/i

/** Quote pairs that may wrap a whole title; stripping is matched-pair only. */
const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
]

/**
 * Strip one matched quote pair around the whole value. A one-sided quote is
 * left alone so an inner quoted phrase like `仅回复“任务完成”` keeps both marks.
 */
function stripPairedQuotes(value: string): string {
  for (const [open, close] of QUOTE_PAIRS) {
    if (value.startsWith(open) && value.endsWith(close) && value.length > open.length + close.length) {
      const inner = value.slice(open.length, value.length - close.length).trim()
      if (inner) return inner
    }
  }
  return value
}

function cleanTitleValue(raw: string): string {
  let value = raw.trim()
  // Strip markdown emphasis and a matched surrounding quote pair, possibly nested.
  for (let pass = 0; pass < 3; pass += 1) {
    const prev = value
    value = value.trim()
    value = value.replace(/^(\*\*|__|\*|_|`)+/, '').replace(/(\*\*|__|\*|_|`)+$/, '')
    value = stripPairedQuotes(value)
    if (value === prev) break
  }
  return normalizeTitle(value)
}

/** The reply's `Title: …` line as a clean title, or '' when there is none. */
export function extractTitleLine(text: string): string {
  const lines = (text || '').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    const match = TITLE_LINE_RE.exec(line)
    if (!match) return ''
    return cleanTitleValue(match[1] || '')
  }
  return ''
}

/**
 * Split the reply's leading `Title: …` line from the answer body. The title
 * goes to the task record; the body keeps the prose without that line.
 */
export function splitTitleLine(text: string): { text: string; title: string } {
  const raw = text || ''
  const lines = raw.split(/\r?\n/)
  let index = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue
    index = i
    break
  }
  if (index === -1) return { text: raw, title: '' }
  const match = TITLE_LINE_RE.exec(lines[index])
  if (!match) return { text: raw, title: '' }
  const title = cleanTitleValue(match[1] || '')
  const kept = lines.slice(0, index).concat(lines.slice(index + 1))
  const trimmed = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text: trimmed, title }
}

/** Fallback titles when a goal has no usable text for a provisional title. */
const DEFAULT_TASK_TITLES: Record<string, string> = {
  en: 'New task',
  zh: '新任务',
  'zh-TW': '新任務',
  ko: '새 작업',
}

const PROVISIONAL_TITLE_MAX = 40

/**
 * A provisional title from the goal's first line, used to create the task
 * before the model has summarized one. The folder slug is fixed at creation
 * and survives a later rename, so this should read like a title already.
 */
export function provisionalTitle(goal: string, lang: string): string {
  const line = (goal || '').split(/\r?\n/).map(entry => entry.trim()).find(Boolean) || ''
  let value = line.replace(/^[\s#>~*\-•+`_|]+/, '')
  value = value.replace(/^[\s"'“”‘’「」『』(\[（【.。,，!！?？:：;；、\-]+/, '')
  value = value.replace(/\s+/g, ' ').trim()
  if (value.length > PROVISIONAL_TITLE_MAX) {
    value = value.slice(0, PROVISIONAL_TITLE_MAX).trimEnd()
  }
  value = value.replace(/[\s.,;:!?，。；：！？、…\-—~*_`"'“”‘’「」『』]+$/, '').trim()
  if (value) return normalizeTitle(value)
  if (DEFAULT_TASK_TITLES[lang]) return DEFAULT_TASK_TITLES[lang]
  if (typeof lang === 'string' && lang.toLowerCase().startsWith('zh')) return DEFAULT_TASK_TITLES.zh
  return DEFAULT_TASK_TITLES.en
}

/**
 * Prompt for the background title fallback used when the dispatched reply has
 * no `Title:` line (for example, the user's goal forbade extra output). Kept
 * short: the goal and the reply are clipped, and the model is asked for the
 * title alone.
 */
export function buildTitleFallbackPrompt(goal: string, answer: string): string {
  const oneLine = (value: string): string => {
    const collapsed = (value || '').replace(/\s+/g, ' ').trim()
    return collapsed.length > TITLE_FALLBACK_INPUT_MAX
      ? collapsed.slice(0, TITLE_FALLBACK_INPUT_MAX).trimEnd()
      : collapsed
  }
  return [
    '请为下面这个任务起一个简洁标题，不超过 20 个字，与用户语言一致，只输出标题本身，不要引号、句号或解释。',
    `任务目标：${oneLine(goal)}`,
    `执行结果摘要：${oneLine(answer)}`,
  ].join('\n')
}

/**
 * Clean the fallback turn's reply into a task title: the first non-empty line
 * only, list/heading markers and an echoed `Title:` prefix removed, then the
 * same quote/markdown cleanup as a `Title:` line and the 120-char cap.
 */
export function cleanFallbackTitle(raw: string): string {
  const line = (raw || '').split(/\r?\n/).map(entry => entry.trim()).find(Boolean) || ''
  if (!line) return ''
  let value = line.replace(/^[\s#>~*\-•+`_|]+/, '')
  value = value.replace(/^\d{1,2}[.)、]\s+/, '')
  value = value.replace(/^(?:title|标题|제목)\s*[:：]\s*/i, '')
  value = cleanTitleValue(value)
  // Strip trailing punctuation that sits inside a quote wrapper (e.g.
  // `“任务完成。”`) and retry pair stripping; outer punctuation too.
  for (let pass = 0; pass < 3; pass += 1) {
    const prev = value
    value = cleanTitleValue(value.replace(/[。.!！?？,，;；:：]+$/, '').trim())
    if (value === prev) break
  }
  return value
}

// ── Runtime ─────────────────────────────────────────────────────────────────

interface InFlight {
  cancelled: boolean
  taskId: string
  taskTitle: string
  /** The user's goal; the title fallback summarizes it when no Title line came back. */
  goal: string
  /** The task folder, used as the fallback title turn's working directory. */
  directory: string
  /** Dispatch settings captured at submit so the fallback turn matches it. */
  model: string
  permissionMode: string
  /** At most one background title fallback is started per attempt. */
  titleFallbackStarted: boolean
  /** The pet animates under this id until the real bridge id is known. */
  petId: string
  bridgeId: string | null
  /** One session row per dispatch, even if both the sink and the promise see it. */
  linked: boolean
  purpose: 'dispatch' | 'followup'
  /** The department agent persona that played the dispatch, when one resolved. */
  personaId: string | null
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
/** Bridges owned by background title fallbacks, so shutdown can reap them. */
const titleFallbackBridges = new Set<string>()
let shuttingDown = false

function ensureIpc(): void {
  if (ipcReady) return
  ipcReady = true
  ipcMain.on('task-dispatch-ready', handleReady)
  ipcMain.on('task-dispatch-submit', handleSubmitEvent)
  ipcMain.on('task-dispatch-close', handleClose)
  ipcMain.on('task-dispatch-focus', handleFocus)
  ipcMain.on('task-dispatch-resize', handleResize)
  ipcMain.on('task-dispatch-open', handleOpenEvent)
  ipcMain.handle('task-dispatch-pick-files', handlePickFiles)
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

  const labels = labelsFor(getClawdLanguage())
  const lang = getClawdLanguage()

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
  // dropdown) must not throw the goal away. Escape and Cancel close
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
      lang,
      labels,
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

function showInlineError(
  message: string,
  kind: 'error' | 'empty' | 'busy' = 'error',
  field?: 'goal' | 'materials',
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
    const rawAnswer = replyText(attempt).trim()
    // The model opens with `Title: <short title>`; lift it out before the
    // body is split for `Used:` and written to the result material.
    const withTitle = rawAnswer ? splitTitleLine(rawAnswer) : { text: rawAnswer, title: '' }
    const aiTitle = withTitle.title
    if (aiTitle && aiTitle !== attempt.taskTitle) {
      try {
        const renamed = updateTask(attempt.taskId, { title: aiTitle })
        if (renamed.ok) {
          attempt.taskTitle = aiTitle
          notifyTaskChanged()
        } else {
          logWarn('task dispatch title update failed:', renamed.error)
        }
      } catch (err) {
        logWarn('task dispatch title update failed:', cleanErrorText(err))
      }
    }
    const answer = withTitle.text
    const { text, used } = answer ? splitUsedLine(answer) : { text: labels.noReply, used: '' }
    writeResultMaterial(attempt, text)
    // The `Used: …` provenance belongs in the notice detail, where the user
    // sees which skill was picked; the material keeps the answer itself. The
    // line leads so a long answer's 240-char clip cannot cut it away.
    const detail = used ? `${used} — ${text}` : text
    showResultNotice(attempt, 'done', labels.doneTitle, labels.donePill, detail, sessionId)
    // Also records department experience and notifies the organiser counter.
    setTaskStatus(attempt.taskId, 'done', 'Dispatched turn completed')
    // The model sometimes omits the `Title:` line (e.g. a goal that forbids
    // extra output). Summarize a title in a background turn after the result
    // flow above is complete; it never changes the status, notice or material.
    if (!aiTitle) startTitleFallback(attempt, rawAnswer)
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
    setTaskStatus(attempt.taskId, 'needs_you', message)
    return
  }
  // interrupted/unknown: no card. A stopped turn is not a failed task, but it
  // is not running either; put the row back in the inbox rather than leaving
  // it claiming in_progress forever. (App quit never reaches here: shutdown
  // cancels the attempt before the bridge can report a stop.)
  setTaskStatus(attempt.taskId, 'inbox', 'Dispatch stopped before finishing')
}

interface TitleFallbackState {
  texts: Map<string, string>
  lastTextItem: string
  resultText: string
  subtype: string
  turnError: string
  resultSeen: boolean
  settled: boolean
  bridgeId: string
}

function titleFallbackReply(state: TitleFallbackState): string {
  if (state.resultText.trim()) return state.resultText
  const last = state.lastTextItem ? state.texts.get(state.lastTextItem) || '' : ''
  if (last.trim()) return last
  let best = ''
  for (const value of state.texts.values()) {
    if (value.length > best.length) best = value
  }
  return best
}

function startTitleFallback(attempt: InFlight, answer: string): void {
  if (attempt.titleFallbackStarted) return
  attempt.titleFallbackStarted = true
  if (shuttingDown) return
  if (!attempt.goal.trim() && !answer.trim()) return
  void runTitleFallback(attempt, answer).catch(err => {
    logWarn('task dispatch title fallback failed:', cleanErrorText(err))
  })
}

/**
 * Background summarization for a dispatched task whose reply had no `Title:`
 * line. Runs after the dispatch result has already been reported; failures are
 * logged and never touch the task status, notice or material.
 */
async function runTitleFallback(attempt: InFlight, answer: string): Promise<void> {
  const state: TitleFallbackState = {
    texts: new Map(),
    lastTextItem: '',
    resultText: '',
    subtype: '',
    turnError: '',
    resultSeen: false,
    settled: false,
    bridgeId: '',
  }
  let settle: () => void = () => {}
  const finished = new Promise<void>(resolve => { settle = resolve })
  const finish = (reason: 'result' | 'exit', data?: Record<string, unknown>): void => {
    if (state.settled) return
    if (reason === 'exit' && state.resultSeen) return
    state.settled = true
    if (data) {
      const event = data.event && typeof data.event === 'object'
        ? data.event as Record<string, unknown>
        : null
      if (event && typeof event.result === 'string') state.resultText = event.result
      if (typeof data.subtype === 'string') state.subtype = data.subtype
    }
    settle()
  }
  const allowRequests = internalRequestsAllowed(attempt.permissionMode)
  const sink: BridgeSink = (channel, data) => {
    if (channel === 'cli:assistantText') {
      const itemId = typeof data.itemId === 'string' && data.itemId ? data.itemId : '__text'
      const text = typeof data.text === 'string' ? data.text : ''
      if (!text) return
      state.texts.set(itemId, (state.texts.get(itemId) || '') + text)
      state.lastTextItem = itemId
      return
    }
    if (channel === 'cli:toolUse') return
    if (channel === 'cli:turnError') {
      if (data.willRetry === true) return
      if (typeof data.message === 'string' && data.message) state.turnError = data.message
      return
    }
    if (channel === 'cli:error') {
      if (typeof data.error === 'string' && data.error) state.turnError = data.error
      return
    }
    if (channel === 'cli:result') {
      state.resultSeen = true
      finish('result', data)
      return
    }
    if (channel === 'cli:processExit') {
      finish('exit')
      return
    }
    if (
      channel === 'cli:permissionRequest' ||
      channel === 'cli:planApprovalRequest' ||
      channel === 'cli:elicitation' ||
      channel === 'cli:mcpElicitation' ||
      channel === 'cli:hookCallback'
    ) {
      answerInternalRequest(channel, data, allowRequests, state.bridgeId)
    }
  }

  let result: { success: boolean; sessionId?: string; error?: string; code?: string }
  try {
    result = await dispatchEngineTurn(
      {
        prompt: buildTitleFallbackPrompt(attempt.goal, answer),
        cwd: attempt.directory,
        ...(attempt.model ? { model: attempt.model } : {}),
        permissionMode: attempt.permissionMode,
        ephemeral: true,
        internalTag: 'task-title',
      },
      sink,
      { internal: true, requireAuth: true },
    )
  } catch (err) {
    logWarn('task dispatch title fallback failed:', cleanErrorText(err))
    return
  }

  const bridgeId = typeof result.sessionId === 'string' ? result.sessionId : ''
  if (bridgeId) {
    state.bridgeId = bridgeId
    if (shuttingDown) {
      try { abortCliTurn(bridgeId) } catch { /* already gone */ }
      return
    }
    titleFallbackBridges.add(bridgeId)
  }
  const release = (): void => {
    if (!bridgeId) return
    titleFallbackBridges.delete(bridgeId)
    reapBridge(bridgeId)
  }
  if (!result.success && !state.resultSeen) {
    logWarn(
      'task dispatch title fallback failed:',
      cleanErrorText(result.error) || 'engine refused the turn',
    )
    release()
    return
  }
  if (!state.resultSeen) {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), TITLE_FALLBACK_TIMEOUT_MS)
      timer.unref?.()
    })
    const outcome = await Promise.race([finished.then(() => 'done' as const), timeout])
    if (timer) clearTimeout(timer)
    if (outcome === 'timeout') {
      logWarn('task dispatch title fallback timed out')
      release()
      return
    }
  }

  try {
    if (state.subtype && state.subtype !== 'success') {
      logWarn('task dispatch title fallback failed:', state.turnError || state.subtype)
      return
    }
    const title = cleanFallbackTitle(titleFallbackReply(state))
    if (!title) {
      logWarn('task dispatch title fallback produced no title')
      return
    }
    if (title === attempt.taskTitle) return
    try {
      const renamed = updateTask(attempt.taskId, { title })
      if (renamed.ok) {
        attempt.taskTitle = title
        notifyTaskChanged()
      } else {
        logWarn('task dispatch title fallback update failed:', renamed.error)
      }
    } catch (err) {
      logWarn('task dispatch title fallback update failed:', cleanErrorText(err))
    }
  } finally {
    release()
  }
}

function makeSink(attempt: InFlight, allowRequests: boolean): BridgeSink {
  return (channel, data) => {
    if (attempt.cancelled || attempt.done) return
    // No renderer can see this turn's approval/elicitation cards, so the sink
    // answers them itself; an unanswered control request blocks the engine
    // forever (the dispatched task used to hang on the first Bash approval).
    if (answerInternalRequest(channel, data, allowRequests, attempt.bridgeId)) return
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

interface SubmittedMaterial {
  path: string
  source: TaskMaterialSource
}

function readSubmittedMaterials(raw: unknown): SubmittedMaterial[] {
  if (!Array.isArray(raw)) return []
  const out: SubmittedMaterial[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const filePath = typeof record.path === 'string' ? record.path.trim() : ''
    if (!filePath || !path.isAbsolute(filePath)) continue
    const key = filePath.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ path: filePath, source: record.source === 'drop' ? 'drop' : 'picker' })
    if (out.length >= MAX_FILES_IPC) break
  }
  return out
}

/**
 * Pre-flight the attachments before a task exists. Every refusal is a sentence
 * the user can act on, and nothing has been created yet, so a retry is clean.
 * The store's own gate runs again in `addMaterials`; this pass exists so the
 * common failure (a path outside the app's roots, an over-limit file) is
 * reported before a task folder is made.
 */
function preflightMaterials(items: SubmittedMaterial[], labels: TaskDispatchLabels): string {
  if (!items.length) return ''
  if (items.length > MAX_FILES) return labels.materialsTooMany
  let workingDir: string | undefined
  try {
    const value = getPref('workingDir')
    if (typeof value === 'string' && value.trim()) workingDir = value
  } catch { /* home/.claude/grants still apply */ }
  const roots = getAllowedFsRoots(workingDir)
  let total = 0
  for (const item of items) {
    try {
      const safe = safePath(item.path, roots)
      const stat = fs.statSync(safe)
      if (!stat.isFile()) throw new Error('Not a file')
      if (stat.size > MAX_TOTAL_BYTES) return `${labels.materialsTooLarge} (${path.basename(item.path)})`
      total += stat.size
      if (total > MAX_TOTAL_BYTES) return labels.materialsTooLarge
    } catch (err) {
      const detail = cleanErrorText(err)
      const name = path.basename(item.path) || item.path
      return detail ? `${labels.materialsFailed}: ${name} — ${detail}` : `${labels.materialsFailed}: ${name}`
    }
  }
  return ''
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

  const lang = getClawdLanguage()
  const labels = labelsFor(lang)
  const payload = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const goal = normalizeGoal(payload.goal)
  if (!goal) {
    showInlineError(labels.goalRequired, 'empty', 'goal')
    return
  }
  // No title field in the form: create the task under a provisional title
  // derived from the goal, and let the model's `Title:` line rename it.
  // Any legacy `title` in the payload is ignored.
  const title = provisionalTitle(goal, lang)

  const materials = readSubmittedMaterials(payload.materials)
  const materialError = preflightMaterials(materials, labels)
  if (materialError) {
    showInlineError(materialError, 'error', 'materials')
    return
  }

  submitting = true
  send('task-dispatch-state', { state: 'dispatching' })

  // No parentDirectory: the task is created under AIPA's own `~/AIPA/Tasks`
  // root, the same default every title-only capture uses.
  let created: ReturnType<typeof createTask>
  try {
    created = createTask({
      title,
      brief: goal.slice(0, MAX_TASK_BRIEF_CHARS),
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

  let task: TaskView = created.task

  // Copy the attachments before the turn: a file that cannot be copied must be
  // named where the user wrote the job, not silently dropped. A failed copy
  // aborts the dispatch and removes the just-made task, so a retry starts from
  // a clean slate (the originals are untouched; the copy was the failure).
  if (materials.length) {
    const failures: string[] = []
    // One call per source keeps the provenance honest without a second field
    // on the store; there are only two user-driven sources. When a submit
    // carries both, intermediate batches skip refiling and the task is scored
    // once from all of its materials, never given a transient
    // routed → reassigned history pair. A single batch lets `addMaterials`
    // refile in its own write, so the common case stays one write.
    const batches = (['picker', 'drop'] as const)
      .map(source => ({
        source,
        paths: materials.filter(item => item.source === source).map(item => item.path),
      }))
      .filter(batch => batch.paths.length > 0)
    const deferRefile = batches.length > 1
    for (const batch of batches) {
      try {
        const result = addMaterials(task.id, batch.paths, batch.source, { refile: !deferRefile })
        if (!result.ok) {
          const named = result.errors?.map(entry => `${path.basename(entry.path) || entry.path} — ${entry.error}`) ?? []
          failures.push(...(named.length ? named : [result.error]))
        } else {
          task = result.task
          failures.push(...result.errors.map(entry => `${path.basename(entry.path) || entry.path} — ${entry.error}`))
        }
      } catch (err) {
        failures.push(cleanErrorText(err))
      }
    }
    if (failures.length) {
      submitting = false
      send('task-dispatch-state', { state: 'idle' })
      const first = failures[0] || labels.failed
      showInlineError(`${labels.materialsFailed}: ${first}`, 'error', 'materials')
      try { deleteTask(task.id, { deleteFiles: true }) } catch (err) {
        logWarn('task dispatch could not discard an unusable task:', cleanErrorText(err))
      }
      return
    }
    // The attachments are now part of the task record, and their filenames are
    // filing evidence too. Multi-batch copies are re-scored once from all
    // copied materials in one final write; the updated record is the one the
    // department agent is resolved from below.
    if (deferRefile) {
      try {
        const refiled = refileTaskByExpertise(task.id)
        if (refiled.ok) task = refiled.task
        else logWarn('task dispatch material refile failed:', refiled.error)
      } catch (err) {
        logWarn('task dispatch material refile failed:', cleanErrorText(err))
      }
    }
  }

  const agent = resolveDispatchAgent(task)
  const basePrompt = buildTaskDispatchPrompt(goal)
  const prompt = agent.promptPrefix ? agent.promptPrefix + basePrompt : basePrompt
  // A dispatched task allows tool use even though no renderer can show an
  // approval card; `plan` mode stays read-only and denies writes instead.
  const permissionMode = getPref('permissionMode')
  const allowRequests = internalRequestsAllowed(permissionMode)
  const model = dispatchModel(agent)

  const attempt: InFlight = {
    cancelled: false,
    taskId: task.id,
    taskTitle: task.title,
    goal,
    directory: task.directory,
    model,
    permissionMode,
    titleFallbackStarted: false,
    petId: `task-dispatch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    bridgeId: null,
    linked: false,
    purpose: 'dispatch',
    personaId: agent.persona?.id ?? null,
    texts: new Map(),
    lastTextItem: '',
    turnError: '',
    done: false,
    subtype: '',
  }
  inFlight = attempt
  petState('thinking', attempt.petId)
  // Mark the row running before the engine starts so the task list shows a
  // dispatched job as in progress instead of sitting in the inbox. Best-effort:
  // a store failure must never stop the dispatch.
  setTaskStatus(task.id, 'in_progress', 'Dispatch started')

  let result: { success: boolean; sessionId?: string; error?: string; code?: string }
  try {
    result = await dispatchEngineTurn(
      {
        prompt,
        ...(agent.promptPrefix ? { systemPrefix: agent.promptPrefix } : {}),
        cwd: task.directory,
        model,
        permissionMode,
        // Persist the thread: the finished notice opens a real conversation.
        ephemeral: false,
        internalTag: 'task-dispatch',
      },
      makeSink(attempt, allowRequests),
      // No renderer-facing stream; the sink answers the engine's approval and
      // elicitation requests itself (see makeSink).
      {
        internal: true,
        requireAuth: true,
        ...(agent.promptPrefix ? { systemPrefix: agent.promptPrefix } : {}),
      },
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
    // Cancelled is app quit: shutdownTaskDispatch already put the row back in
    // the inbox; never write the store again from here while tearing down.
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
    // The turn never started (refused handshake, missing auth, …): the row must
    // not stay in_progress with nothing running.
    setTaskStatus(attempt.taskId, 'needs_you', detail)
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

interface PickedFile {
  path: string
  name: string
  size: number
  source: 'picker'
}

/**
 * The material picker's IPC. The system dialog is main's, so the grant it
 * creates is main's too: every picked file's folder becomes readable (the user
 * answered an OS dialog naming it), exactly as the old folder picker did. The
 * sizes come back with the paths so the page can show chips before dispatch.
 */
async function handlePickFiles(event: IpcMainInvokeEvent): Promise<PickedFile[]> {
  if (!isSender(event) || !dispatchWin || dispatchWin.isDestroyed()) return []
  const labels = labelsFor(getClawdLanguage())
  try {
    const result = await dialog.showOpenDialog(dispatchWin, {
      properties: ['openFile', 'multiSelections'],
      title: labels.filesDialogTitle,
    })
    if (result.canceled) return []
    const out: PickedFile[] = []
    for (const picked of result.filePaths) {
      if (out.length >= MAX_FILES_IPC) break
      try {
        const stat = fs.statSync(picked)
        if (!stat.isFile()) continue
        out.push({
          path: picked,
          name: path.basename(picked),
          size: stat.size,
          source: 'picker',
        })
      } catch { /* the file vanished between the dialog and the stat */ }
    }
    return out
  } catch (err) {
    logWarn('task dispatch file picker failed:', cleanErrorText(err))
    return []
  }
}

/** Register the module's channels. Safe to call more than once. */
export function initTaskDispatch(): void {
  shuttingDown = false
  ensureIpc()
}

/** Close the form and stop its channels; an in-flight turn is aborted. */
export function shutdownTaskDispatch(): void {
  shuttingDown = true
  close(false)
  if (inFlight) {
    const attempt = inFlight
    attempt.cancelled = true
    if (attempt.bridgeId) {
      try { abortCliTurn(attempt.bridgeId) } catch { /* already gone */ }
    }
    inFlight = null
    // The app is quitting, not the task failing. Put the row back in the inbox
    // so the next launch does not show a job "in progress" that nobody is
    // running. updateTask writes synchronously and is best-effort, so it
    // either lands intact before quit or is dropped harmlessly.
    if (!attempt.done) setTaskStatus(attempt.taskId, 'inbox', 'Dispatch stopped: app quit')
  }
  for (const bridgeId of Array.from(titleFallbackBridges)) {
    try { abortCliTurn(bridgeId) } catch { /* already gone */ }
  }
  titleFallbackBridges.clear()
  if (!ipcReady) return
  ipcReady = false
  ipcMain.removeListener('task-dispatch-ready', handleReady)
  ipcMain.removeListener('task-dispatch-submit', handleSubmitEvent)
  ipcMain.removeListener('task-dispatch-close', handleClose)
  ipcMain.removeListener('task-dispatch-focus', handleFocus)
  ipcMain.removeListener('task-dispatch-resize', handleResize)
  ipcMain.removeListener('task-dispatch-open', handleOpenEvent)
  ipcMain.removeHandler('task-dispatch-pick-files')
}

/**
 * Scratch-harness seam: drives a synthetic dispatch attempt's private sink and
 * status writes without a real engine. Not used by the app.
 */
export const __test = Object.freeze({
  createAttempt(taskId: string, taskTitle: string): InFlight {
    return {
      cancelled: false,
      taskId,
      taskTitle,
      goal: '',
      directory: '',
      model: '',
      permissionMode: 'default',
      titleFallbackStarted: false,
      petId: `task-dispatch-test-${Date.now().toString(36)}`,
      bridgeId: null,
      linked: false,
      purpose: 'dispatch',
      personaId: null,
      texts: new Map(),
      lastTextItem: '',
      turnError: '',
      done: false,
      subtype: '',
    }
  },
  makeSink,
  finishTurn,
  setTaskStatus,
})
