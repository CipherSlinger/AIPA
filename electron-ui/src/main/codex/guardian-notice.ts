/**
 * Turn a Codex `guardianWarning` into the one card the desktop pet can speak.
 *
 * The engine's guardian is the reviewer that runs when `approvalsReviewer` is
 * `auto_review`. Its warning is the only user-facing sentence it emits about an
 * approval it took on itself, so the pet repeats that sentence — it never
 * invents a verdict, a path or a reason. An empty/absent message yields `null`,
 * which is what keeps a silent engine from producing a phantom card.
 *
 * Dependency-free on purpose: the wave harness imports this module directly,
 * and the IPC wiring only has to spread the result into `showClawdNotice`.
 */

export interface GuardianPetNotice {
  kind: 'warning'
  title: string
  message: string
  pill: string
  mode: 'done'
  lang: string
  clickAction: 'open'
  typed: true
}

const TITLES: Record<string, string> = {
  en: 'Codex auto-review',
  zh: 'Codex 自动复核',
  'zh-TW': 'Codex 自動複核',
  ko: 'Codex 자동 검토',
}

const PILLS: Record<string, string> = {
  en: 'auto-review',
  zh: '自动复核',
  'zh-TW': '自動複核',
  ko: '자동 검토',
}

/**
 * Build the pet card for a guardian warning, or `null` when the payload is not
 * a guardian warning or carries no message. `lang` is the pet's UI language
 * ("en" | "zh" | "zh-TW" | "ko"); anything else falls back to English.
 */
export function buildGuardianPetNotice(
  warning: { kind?: unknown; message?: unknown } | null | undefined,
  lang: string | undefined,
): GuardianPetNotice | null {
  if (!warning || warning.kind !== 'guardianWarning') return null
  const message = typeof warning.message === 'string' ? warning.message.trim() : ''
  if (!message) return null
  const language = lang === 'zh' || lang === 'zh-TW' || lang === 'ko' ? lang : 'en'
  return {
    kind: 'warning',
    title: TITLES[language],
    // The engine's own sentence, verbatim. Rewording it could claim a
    // decision it did not make.
    message,
    pill: PILLS[language],
    mode: 'done',
    lang: language,
    clickAction: 'open',
    typed: true,
  }
}
