import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { getApiKey, getPref } from '../../config/config-manager'
import { isClawdRunning, launchClawd } from '../../clawd-bridge'
import {
  applyClawdPetPref,
  getClawdInitError,
  getClawdLanguage,
  isClawdDoNotDisturb,
  openClawdPetMenuPanel,
  openClawdSessionRoute,
  showClawdNotice,
  type ClawdBubbleKind,
} from '../../clawd-integration'
import { clearClawdNotices, listClawdNotices } from '../../clawd-notifications'
import { openClawdNoticeCenter } from '../../clawd-notice-center'
import { showClawdTestNotice } from '../../clawd-notice-sources'
import { readOrgStore } from '../../org/org-store'
import {
  getSelectedEngineId,
  listEngineStatuses,
} from '../../engines/registry'
import { createLogger } from '../../utils/logger'
import { getAppVersion } from '../../utils/app-version'
import { safeHandle } from './safe-handle'

const log = createLogger('ipc:clawd')

// Where the four panels live; see clawd/src/panels-in-menu.js for the rollback.
const { PANELS_IN_MENU } = require('../../clawd/src/panels-in-menu') as {
  PANELS_IN_MENU: boolean
}

const NOTICE_KINDS: ClawdBubbleKind[] = [
  'system', 'info', 'success', 'warning', 'error', 'quest', 'approval', 'clarification',
]

function cleanText(value: unknown, max = 600): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

const PERMISSION_MODES = [
  'default', 'acceptEdits', 'autoReview', 'dontAsk', 'plan', 'bypassPermissions',
] as const

/**
 * The pet's persisted preferences (`clawd-prefs.json`). The settings summary
 * uses it read-only: the surface bridge has no writes for these, so the full
 * pet Settings window remains their only editor. An unreadable file answers
 * with `{}`, which the caller treats as defaults.
 */
function readPetPrefsFile(): Record<string, unknown> {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(app.getPath('userData'), 'clawd-prefs.json'), 'utf8'),
    )
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function booleanPref(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Open what a renderer-sent notice is about: its conversation in the pet's
 * chat surface, or the notice log when the notice carries no session. A pet
 * that cannot open either is a warning — never a reason to summon the AIPA
 * window the notice was sent from.
 */
function openNoticeTarget(sessionId: string | null): void {
  if (sessionId && openClawdSessionRoute(sessionId)) return
  if (!openClawdPetMenuPanel('notices')) {
    log.warn('clawd:notify click: no pet surface could open')
  }
}

// ----------------------------------------
// Clawd desktop pet handlers (Iteration 615)
// ----------------------------------------
export function registerClawdHandlers(): void {
  safeHandle('clawd:launch', async () => {
    try {
      const running = await isClawdRunning()
      if (!running) {
        launchClawd()
      }
      return { success: true, alreadyRunning: running }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  safeHandle('clawd:isRunning', async () => {
    try {
      return { running: await isClawdRunning() }
    } catch {
      return { running: false }
    }
  })

  safeHandle('clawd:getInitError', async () => {
    return { error: getClawdInitError() }
  })

  /**
   * Visible strings for the pet rows in Settings. The app's locale JSON is
   * owned by the shared translation surface; the pet's own table already
   * carries these sentences in en/zh/ko, so the page asks for exactly the six
   * it needs in the app's resolved language instead of duplicating them. The
   * keys stay a fixed, named set — this is not a general translation channel.
   */
  safeHandle('clawd:getStrings', async (_e, lang: unknown) => {
    const { i18n } = require('../../clawd/src/i18n') as {
      i18n: Record<string, Record<string, string>>
    }
    const raw = typeof lang === 'string' ? lang.trim().toLowerCase().replace(/_/g, '-') : ''
    const code = raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-mo' || raw.startsWith('zh-hant')
      ? 'zh-TW'
      : (raw === 'zh' || raw.startsWith('zh-') ? 'zh' : raw === 'ko' || raw.startsWith('ko-') ? 'ko' : 'en')
    const dict = i18n[code] || i18n[code === 'zh-TW' ? 'zh' : 'en'] || i18n.en
    const pick = (key: string) => dict[key] || i18n.en[key] || ''
    return {
      strings: {
        needsYouBadge: pick('settingsPetNeedsYouBadge'),
        needsYouBadgeHint: pick('settingsPetNeedsYouBadgeHint'),
        morningBrief: pick('settingsPetMorningBrief'),
        morningBriefHint: pick('settingsPetMorningBriefHint'),
        eveningWrap: pick('settingsPetEveningWrap'),
        eveningWrapHint: pick('settingsPetEveningWrapHint'),
      },
    }
  })

  /**
   * The summary the pet's Settings panel shows. Deliberately narrow: a reader
   * wants to confirm "what engine, which model, which folder, is a key set,
   * which version" without opening the settings window. No key material ever
   * crosses this channel — only whether one exists.
   *
   * The read-only status fields below exist so the panel can show the settings
   * it cannot write (its preload exposes only model/key/folder/theme/language).
   * They are values, never controls: the full AIPA / pet Settings windows own
   * every write. All fields are coerced here so a malformed store cannot hand
   * the surface anything but the expected primitives.
   */
  safeHandle('pet-settings:summary', () => {
    let hasApiKey = false
    let keyCount = 0
    try {
      hasApiKey = Boolean(getApiKey())
      const pool = getPref('apiKeyPool' as any)
      keyCount = Array.isArray(pool) ? pool.length : (hasApiKey ? 1 : 0)
    } catch {
      hasApiKey = false
      keyCount = 0
    }

    // The Organisation section is a two-line summary: how many departments the
    // chart holds and which one is active. The tree itself is edited in the
    // org surface; Settings never duplicates it.
    let orgDepartmentCount = 0
    let orgActiveDepartment = ''
    try {
      const { document } = readOrgStore()
      const nodes = Array.isArray(document.departments) ? document.departments : []
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue
        // The store normalises a missing kind to 'department'.
        if (node.kind === 'department') orgDepartmentCount += 1
      }
      const activeId = document.activeDepartmentId
      if (activeId) {
        const active = nodes.find(node => node && node.id === activeId)
        orgActiveDepartment = active ? cleanText(active.name, 120) : ''
      }
    } catch {
      orgDepartmentCount = 0
      orgActiveDepartment = ''
    }

    const petPrefs = readPetPrefsFile()
    const rawFontSize = getPref('fontSize' as any)
    const fontSize = typeof rawFontSize === 'number' && Number.isFinite(rawFontSize)
      ? Math.max(10, Math.min(32, Math.round(rawFontSize)))
      : 14
    const storedMode = cleanText(getPref('permissionMode' as any), 40)
    const permissionMode = (PERMISSION_MODES as readonly string[]).includes(storedMode)
      ? storedMode
      : (getPref('skipPermissions' as any) === true ? 'bypassPermissions' : 'default')

    // The selected engine, for the model picker. Presence booleans only; no
    // key material. Keys and per-engine endpoints are edited in Skills.
    let engine = 'codex'
    let engineStatus: Array<Record<string, unknown>> = []
    try {
      engine = getSelectedEngineId()
      engineStatus = listEngineStatuses().map(status => ({
        id: status.id,
        label: status.label,
        transport: status.transport,
        available: status.available,
        reason: status.reason,
        installHint: status.installHint,
        hasKey: status.hasKey,
        requiresKey: status.requiresKey,
      }))
    } catch {
      engineStatus = []
    }
    return {
      model: cleanText(getPref('model' as any), 120),
      workingDir: cleanText(getPref('workingDir' as any), 400),
      theme: cleanText(getPref('theme' as any), 40),
      language: cleanText(getPref('language' as any), 40),
      hasApiKey,
      keyCount,
      appVersion: getAppVersion(),
      engine,
      engineStatus,
      // AIPA prefs (read-only here; edited in AIPA Settings).
      fontSize,
      permissionMode,
      notifySound: booleanPref(getPref('notifySound' as any), true),
      desktopNotifications: booleanPref(getPref('desktopNotifications' as any), true),
      // Pet prefs. Size/sound are edited here and in the full pet window;
      // the behaviour switches below were the old Pet tab and are edited here
      // now. Defaults mirror `clawd/src/prefs.js` so a missing key and an
      // explicit default paint the same control state.
      petSize: cleanText(petPrefs.size, 20) || 'P:9',
      petSoundMuted: booleanPref(petPrefs.soundMuted, false),
      petKeepSizeAcrossDisplays: booleanPref(petPrefs.keepSizeAcrossDisplays, false),
      petGravity: booleanPref(petPrefs.gravity, false),
      petAllowEdgePinning: booleanPref(petPrefs.allowEdgePinning, false),
      // The stored key is the inverted "disable" flag; the panel paints a
      // "Mini mode" switch, so the raw flag ships and the panel decides.
      petDisableMiniMode: booleanPref(petPrefs.disableMiniMode, false),
      petFullscreenAutoHide: booleanPref(petPrefs.fullscreenAutoHide, false),
      petAlwaysOnTop: booleanPref(petPrefs.petAlwaysOnTop, true),
      petEyeTracking: booleanPref(petPrefs.eyeTrackingEnabled, true),
      petTestReactions: booleanPref(petPrefs.testReactionsEnabled, false),
      petRoamConstrainAxis: booleanPref(petPrefs.roamConstrainAxis, false),
      // The idle mode is derived from the two mutually-exclusive flags; the
      // frequency is only meaningful when idleActivities is on.
      petIdleBehavior: petPrefs.freeRoam === true ? 'roam'
        : petPrefs.idleActivities === true ? 'activities' : 'none',
      petIdleActivityFrequency:
        petPrefs.idleActivityFrequency === 'low' || petPrefs.idleActivityFrequency === 'high'
          ? petPrefs.idleActivityFrequency
          : 'medium',
      // Startup & system rows moved from the fork's General part into the
      // panel for the embedded window (the fork part is no longer mounted on
      // Appearance & behavior there). Defaults mirror `clawd/src/prefs.js`.
      petLowPowerIdleMode: booleanPref(petPrefs.lowPowerIdleMode, false),
      petKeepAwakeWhileWorking: booleanPref(petPrefs.keepAwakeWhileWorking, false),
      petDisableHardwareAcceleration: booleanPref(petPrefs.disableHardwareAcceleration, false),
      petShowTray: booleanPref(petPrefs.showTray, true),
      // A pre-showDock file is migrated to true in prefs.js; a fresh install
      // writes an explicit false, so treating a missing key as true matches it.
      petShowDock: booleanPref(petPrefs.showDock, true),
      // DND is runtime state, not a persisted pref: the live pet is the truth.
      petDoNotDisturb: isClawdDoNotDisturb(),
      launchAtLogin: booleanPref(petPrefs.openAtLogin, false),
      // Read-only org summary. The org surface owns the tree.
      orgDepartmentCount,
      orgActiveDepartment,
    }
  })

  // Read/write clawd prefs from the embedded pet's prefs file
  safeHandle('clawd:getPrefs', async () => {
    try {
      const prefsPath = path.join(app.getPath('userData'), 'clawd-prefs.json')
      const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8'))
      return { prefs: raw }
    } catch {
      return { prefs: {} }
    }
  })

  safeHandle('clawd:setPrefs', async (_e, key: string, value: unknown) => {
    try {
      const prefsPath = path.join(app.getPath('userData'), 'clawd-prefs.json')
      let prefs: Record<string, unknown> = {}
      try { prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) } catch {}
      prefs[key] = value
      fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2))

      // Apply to the running pet in-process. Writing the file alone was not
      // enough: the live instance keeps its own copy and never re-reads it.
      applyClawdPetPref(key, value)

      return { success: true }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  /**
   * Ask the pet to say something passive. Used by the renderer for events it
   * already knows about (context running low, a background task finished) and
   * by Settings to preview a notice. Returns `{ shown: false }` when the pet
   * cannot speak right now — the caller keeps its own fallback.
   */
  safeHandle('clawd:notify', async (_e, input: {
    kind?: string
    title?: string
    message?: string
    detail?: string
    pill?: string
    ttlMs?: number
    sessionId?: string
    meta?: Array<{ label?: string; value?: string }>
  }) => {
    const title = cleanText(input?.title, 200)
    const message = cleanText(input?.message)
    if (!title) return { shown: false }
    const kind = (NOTICE_KINDS as string[]).includes(String(input?.kind))
      ? input?.kind as ClawdBubbleKind
      : 'info'
    const sessionId = cleanText(input?.sessionId, 200) || null
    const meta = Array.isArray(input?.meta)
      ? input.meta
          .map(row => ({
            label: cleanText(row?.label, 40),
            value: cleanText(row?.value, 120),
          }))
          .filter(row => row.label && row.value)
          .slice(0, 4)
      : []
    const ttlMs = typeof input?.ttlMs === 'number' && Number.isFinite(input.ttlMs)
      ? input.ttlMs
      : 7000
    const shown = showClawdNotice({
      kind,
      title,
      message,
      pill: cleanText(input?.pill, 24),
      mode: 'done',
      lang: getClawdLanguage(),
      clickAction: 'open',
      typed: true,
      ...(meta.length ? { meta } : {}),
      countdownMs: ttlMs,
    }, ttlMs, () => openNoticeTarget(sessionId))
    return { shown }
  })

  /** Preview the HUD card from Settings, with a progress bar and meta rows. */
  safeHandle('clawd:testNotice', async () => ({ shown: showClawdTestNotice() }))

  /** Newest-first history of everything the pet announced. */
  safeHandle('clawd:notices', async () => {
    try {
      return { notices: listClawdNotices() }
    } catch {
      return { notices: [] }
    }
  })

  /**
   * Open the browsable notice log centre-right of the primary display. Unlike
   * the pet's own menu it takes no anchor, because Settings is not next to the
   * pet. `opened:false` means the window could not be created at all; a page
   * that fails to load later closes itself.
   */
  safeHandle('clawd:openNoticeCenter', async () => {
    // Hosted by default: the pet menu opens with the notice panel. The
    // standalone centre is the rollback path, kept reachable below.
    try {
      if (openClawdPetMenuPanel('notices')) return { opened: true }
      if (PANELS_IN_MENU) return { opened: false }
      return { opened: openClawdNoticeCenter() }
    } catch {
      return { opened: false }
    }
  })

  safeHandle('clawd:clearNotices', async () => {
    try {
      clearClawdNotices()
      return { success: true }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })
}
