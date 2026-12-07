import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Shield, Plus, X, AlertTriangle, Info, CheckCircle2, XCircle, Clock } from 'lucide-react'
import { useT } from '../../i18n'
import { useChatStore } from '../../store/chatStore'
import { PermissionMessage } from '../../types/app.types'
import AllowedFoldersSection from './AllowedFoldersSection'

type PermissionDefaultMode = 'default' | 'acceptEdits' | 'autoEdit' | 'autoReview' | 'plan' | 'dontAsk' | 'bypassPermissions'

interface CLIPermissions {
  allow?: string[]
  deny?: string[]
  ask?: string[]
  defaultMode?: PermissionDefaultMode
  additionalDirectories?: string[]
}

export default function PermissionsSettingsPanel() {
  const t = useT()
  const [permissions, setPermissions] = useState<CLIPermissions>({ allow: [], deny: [], ask: [], defaultMode: 'default', additionalDirectories: [] })
  const [loading, setLoading] = useState(true)
  const [addingAllow, setAddingAllow] = useState(false)
  const [addingDeny, setAddingDeny] = useState(false)
  const [addingAsk, setAddingAsk] = useState(false)
  const [allowInput, setAllowInput] = useState('')
  const [denyInput, setDenyInput] = useState('')
  const [askInput, setAskInput] = useState('')
  const [toast, setToast] = useState<string | null>(null)

  // Mine permission messages from the current chat session
  const messages = useChatStore(s => s.messages)
  const permissionHistory = useMemo<PermissionMessage[]>(() => {
    const perms = messages.filter((m): m is PermissionMessage => m.role === 'permission')
    // Return up to 20 most recent, newest first
    return perms.slice(-20).reverse()
  }, [messages])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3000)
  }, [])

  const loadPermissions = useCallback(async () => {
    try {
      const settings = await window.electronAPI.configReadCLISettings()
      const perms = (settings.permissions || {}) as CLIPermissions
      // The Codex guardian mode lives in the app's own `permissionMode` pref,
      // not in the Claude CLI settings file. Reflect it here so the panel does
      // not show "Default" while the engine is running auto-review.
      let defaultMode = (perms.defaultMode as PermissionDefaultMode) || 'default'
      try {
        const appMode = await window.electronAPI.prefsGet('permissionMode')
        if (appMode === 'autoReview') defaultMode = 'autoReview'
      } catch { /* the CLI settings value remains authoritative */ }
      setPermissions({
        allow: Array.isArray(perms.allow) ? perms.allow : [],
        deny: Array.isArray(perms.deny) ? perms.deny : [],
        ask: Array.isArray(perms.ask) ? perms.ask : [],
        defaultMode,
        additionalDirectories: Array.isArray(perms.additionalDirectories) ? perms.additionalDirectories : [],
      })
    } catch {
      showToast(t('permissions.loadError'))
    } finally {
      setLoading(false)
    }
  }, [showToast, t])

  useEffect(() => { loadPermissions() }, [loadPermissions])

  const savePermissions = useCallback(async (updated: CLIPermissions) => {
    const result = await window.electronAPI.configWriteCLISettings({
      permissions: updated,
    })
    if (result.error) {
      showToast(t('permissions.saveFailed'))
    }
  }, [showToast, t])

  const addRule = useCallback(async (type: 'allow' | 'deny' | 'ask', rule: string) => {
    const trimmed = rule.trim()
    if (!trimmed) return

    const list = type === 'allow'
      ? (permissions.allow || [])
      : type === 'deny'
        ? (permissions.deny || [])
        : (permissions.ask || [])

    if (list.includes(trimmed)) {
      showToast(t('permissions.ruleExists'))
      return
    }

    const updated: CLIPermissions = {
      ...permissions,
      [type]: [...list, trimmed],
    }
    setPermissions(updated)
    await savePermissions(updated)
    showToast(t('permissions.ruleAdded', { rule: trimmed }))

    if (type === 'allow') {
      setAllowInput('')
      setAddingAllow(false)
    } else if (type === 'deny') {
      setDenyInput('')
      setAddingDeny(false)
    } else {
      setAskInput('')
      setAddingAsk(false)
    }
  }, [permissions, savePermissions, showToast, t])

  const removeRule = useCallback(async (type: 'allow' | 'deny' | 'ask', index: number) => {
    const list = type === 'allow'
      ? [...(permissions.allow || [])]
      : type === 'deny'
        ? [...(permissions.deny || [])]
        : [...(permissions.ask || [])]
    const removed = list.splice(index, 1)[0]
    const updated: CLIPermissions = { ...permissions, [type]: list }
    setPermissions(updated)
    await savePermissions(updated)
    showToast(t('permissions.ruleRemoved', { rule: removed }))
  }, [permissions, savePermissions, showToast, t])

  const hasConflict = useCallback((rule: string, type: 'allow' | 'deny') => {
    const otherList = type === 'allow' ? (permissions.deny || []) : (permissions.allow || [])
    return otherList.includes(rule)
  }, [permissions])

  const addDir = useCallback(async (dirPath: string) => {
    const trimmed = dirPath.trim()
    if (!trimmed) return
    const dirs = permissions.additionalDirectories || []
    if (dirs.includes(trimmed)) {
      showToast(t('permissions.dirExists'))
      return
    }
    const updated: CLIPermissions = { ...permissions, additionalDirectories: [...dirs, trimmed] }
    setPermissions(updated)
    await savePermissions(updated)
    showToast(t('permissions.dirAdded'))
  }, [permissions, savePermissions, showToast, t])

  const removeDir = useCallback(async (index: number) => {
    const dirs = [...(permissions.additionalDirectories || [])]
    dirs.splice(index, 1)
    const updated: CLIPermissions = { ...permissions, additionalDirectories: dirs }
    setPermissions(updated)
    await savePermissions(updated)
    showToast(t('permissions.dirRemoved'))
  }, [permissions, savePermissions, showToast, t])

  const saveDefaultMode = useCallback(async (mode: PermissionDefaultMode) => {
    const updated: CLIPermissions = { ...permissions, defaultMode: mode }
    setPermissions(updated)
    if (mode === 'autoReview') {
      // The guardian is an app pref, not a Claude CLI defaultMode. Writing it
      // into the CLI settings file would hand an unknown value to another
      // engine; the turn builder reads this pref instead.
      await window.electronAPI.prefsSet('permissionMode', 'autoReview')
    } else {
      await savePermissions(updated)
      // Switching away from the guardian has to reach the turn builder too, or
      // the pref would keep Codex in auto-review while the panel says Default.
      if (permissions.defaultMode === 'autoReview') {
        await window.electronAPI.prefsSet('permissionMode', mode)
      }
    }
    showToast(t('permissions.modeSaved'))
  }, [permissions, savePermissions, showToast, t])

  if (loading) {
    return (
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        gap: 8, padding: '36px 0',
      }}>
        <div style={{
          width: 24, height: 24, borderRadius: '50%',
          border: '2px solid rgba(99,102,241,0.25)',
          borderTopColor: 'rgba(99,102,241,0.8)',
          animation: 'spin 0.8s linear infinite',
        }} />
        <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>
          {t('common.loading')}
        </span>
      </div>
    )
  }

  const allowList = permissions.allow || []
  const denyList = permissions.deny || []
  const askList = permissions.ask || []
  const dirList = permissions.additionalDirectories || []
  const isEmpty = allowList.length === 0 && denyList.length === 0 && askList.length === 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Toast */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, left: '50%',
          transform: 'translateX(-50%)',
          background: 'var(--glass-bg-deep)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border: '1px solid var(--glass-border-md)',
          borderRadius: 8,
          padding: '9px 18px',
          fontSize: 12, color: 'var(--text-primary)', zIndex: 9999,
          boxShadow: 'var(--glass-shadow)',
          pointerEvents: 'none',
        }}>
          {toast}
        </div>
      )}

      {/* Folders the file-system gate in main may read. A different list from
          the Claude CLI rules below: those govern tool calls, this one decides
          whether AIPA can open the folder at all. */}
      <AllowedFoldersSection />

      {/* Default Mode Selector */}
      <DefaultModeSelector
        value={permissions.defaultMode || 'default'}
        onChange={saveDefaultMode}
        t={t}
      />

      {/* Empty state */}
      {isEmpty && !addingAllow && !addingDeny && !addingAsk && (
        <div style={{
          textAlign: 'center', padding: '32px 16px',
          background: 'var(--glass-bg-low)',
          border: '1px dashed var(--glass-border-md)',
          borderRadius: 12,
        }}>
          <Shield size={32} color="var(--text-muted)" style={{ marginBottom: 12 }} />
          <div style={{
            fontSize: 13, color: 'var(--text-faint)',
            fontWeight: 500, marginBottom: 4,
          }}>
            {t('permissions.emptyState')}
          </div>
        </div>
      )}

      {/* Allow Rules */}
      <RuleSection
        title={t('permissions.allowRules')}
        rules={allowList}
        type="allow"
        color="var(--success-text)"
        bgColor="rgba(74,222,128,0.10)"
        borderColor="rgba(74,222,128,0.20)"
        badgeBg="rgba(34,197,94,0.12)"
        badgeBorder="rgba(34,197,94,0.28)"
        adding={addingAllow}
        inputValue={allowInput}
        onInputChange={setAllowInput}
        onToggleAdd={() => setAddingAllow(v => !v)}
        onAdd={(rule) => addRule('allow', rule)}
        onRemove={(idx) => removeRule('allow', idx)}
        hasConflict={(rule) => hasConflict(rule, 'allow')}
        t={t}
      />

      {/* Deny Rules */}
      <RuleSection
        title={t('permissions.denyRules')}
        rules={denyList}
        type="deny"
        color="var(--danger-text)"
        bgColor="rgba(239,68,68,0.10)"
        borderColor="rgba(239,68,68,0.20)"
        badgeBg="rgba(239,68,68,0.12)"
        badgeBorder="rgba(239,68,68,0.25)"
        adding={addingDeny}
        inputValue={denyInput}
        onInputChange={setDenyInput}
        onToggleAdd={() => setAddingDeny(v => !v)}
        onAdd={(rule) => addRule('deny', rule)}
        onRemove={(idx) => removeRule('deny', idx)}
        hasConflict={(rule) => hasConflict(rule, 'deny')}
        t={t}
      />

      {/* Ask Rules */}
      <RuleSection
        title={t('permissions.askRules')}
        rules={askList}
        type="ask"
        color="var(--warning-text)"
        bgColor="rgba(251,191,36,0.10)"
        borderColor="rgba(251,191,36,0.22)"
        badgeBg="rgba(245,158,11,0.12)"
        badgeBorder="rgba(245,158,11,0.28)"
        adding={addingAsk}
        inputValue={askInput}
        onInputChange={setAskInput}
        onToggleAdd={() => setAddingAsk(v => !v)}
        onAdd={(rule) => addRule('ask', rule)}
        onRemove={(idx) => removeRule('ask', idx)}
        hasConflict={() => false}
        t={t}
      />

      {/* Additional Directories */}
      <AdditionalDirectoriesSection
        dirs={dirList}
        onAdd={addDir}
        onRemove={removeDir}
        t={t}
      />

      {/* Format help */}
      <div style={{
        display: 'flex', alignItems: 'flex-start', gap: 10,
        background: 'var(--glass-bg-low)',
        border: '1px solid var(--glass-border)',
        borderRadius: 12, padding: '12px 14px',
      }}>
        <Info size={13} color="var(--text-faint)" style={{ marginTop: 1, flexShrink: 0 }} />
        <div style={{ fontSize: 11, color: 'var(--text-faint)', lineHeight: 1.65 }}>
          {t('permissions.formatHelp')}
        </div>
      </div>

      {/* Session Permission History */}
      <SessionPermissionHistory permissionHistory={permissionHistory} />
    </div>
  )
}

// -- DefaultModeSelector sub-component --

const DEFAULT_MODES: {
  value: PermissionDefaultMode
  labelKey?: string
  /** Inline English label for a mode with no locale key yet. */
  label?: string
  dangerous?: boolean
}[] = [
  { value: 'default', labelKey: 'permissions.modeDefault' },
  { value: 'acceptEdits', labelKey: 'permissions.modeAcceptEdits' },
  { value: 'autoEdit', labelKey: 'permissions.modeAutoEdit' },
  // Codex guardian preset. Stored in the app's `permissionMode` pref (see
  // `saveDefaultMode`), not in the Claude CLI settings file.
  { value: 'autoReview', label: 'Auto Review' },
  { value: 'plan', labelKey: 'permissions.modePlan' },
  { value: 'dontAsk', labelKey: 'permissions.modeDontAsk' },
  { value: 'bypassPermissions', labelKey: 'permissions.modeBypassPermissions', dangerous: true },
]

interface DefaultModeSelectorProps {
  value: PermissionDefaultMode
  onChange: (mode: PermissionDefaultMode) => void
  t: (key: string, params?: Record<string, string>) => string
}

function DefaultModeSelector({ value, onChange, t }: DefaultModeSelectorProps) {
  return (
    <div style={{
      background: 'var(--glass-bg-low)',
      border: '1px solid var(--glass-border)',
      borderRadius: 12,
      padding: '14px 16px',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <Shield size={13} color="var(--text-faint)" style={{ flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
          {t('permissions.defaultMode')}
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {DEFAULT_MODES.map(({ value: modeValue, labelKey, label, dangerous }) => {
          const isActive = value === modeValue
          return (
            <button
              key={modeValue}
              onClick={() => onChange(modeValue)}
              style={{
                padding: '5px 14px',
                fontSize: 12,
                fontWeight: isActive ? 600 : 400,
                borderRadius: 20,
                border: isActive
                  ? dangerous
                    ? '1px solid rgba(239,68,68,0.55)'
                    : '1px solid rgba(99,102,241,0.45)'
                  : '1px solid var(--glass-border-md)',
                background: isActive
                  ? dangerous
                    ? 'linear-gradient(135deg, rgba(239,68,68,0.18), rgba(220,38,38,0.15))'
                    : 'linear-gradient(135deg, rgba(99,102,241,0.18), rgba(139,92,246,0.15))'
                  : 'var(--bg-input)',
                color: isActive
                  ? dangerous
                    ? 'rgba(252,165,165,0.95)'
                    : 'rgba(139,102,255,0.95)'
                  : 'var(--text-secondary)',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              onMouseEnter={e => {
                if (!isActive) {
                  e.currentTarget.style.background = 'var(--glass-border-md)'
                  e.currentTarget.style.color = 'var(--text-primary)'
                }
              }}
              onMouseLeave={e => {
                if (!isActive) {
                  e.currentTarget.style.background = 'var(--bg-input)'
                  e.currentTarget.style.color = 'var(--text-secondary)'
                }
              }}
            >
              {dangerous && (
                <span style={{ fontSize: 11, lineHeight: 1 }}>⚠</span>
              )}
              {label ?? (labelKey ? t(labelKey) : modeValue)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// -- SessionPermissionHistory sub-component --

interface SessionPermissionHistoryProps {
  permissionHistory: PermissionMessage[]
}

function SessionPermissionHistory({ permissionHistory }: SessionPermissionHistoryProps) {
  const t = useT()
  const formatTime = (ts: number) => {
    const d = new Date(ts)
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }

  const decisionIcon = (decision: PermissionMessage['decision']) => {
    if (decision === 'allowed') return <CheckCircle2 size={12} color="var(--success-text)" style={{ flexShrink: 0 }} />
    if (decision === 'denied') return <XCircle size={12} color="var(--danger-text)" style={{ flexShrink: 0 }} />
    return <Clock size={12} color="var(--text-faint)" style={{ flexShrink: 0 }} />
  }

  const decisionBadge = (decision: PermissionMessage['decision']): { text: string; color: string } => {
    if (decision === 'allowed') return { text: t('permissions.decisionAllowed'), color: 'var(--success-text)' }
    if (decision === 'denied') return { text: t('permissions.decisionDenied'), color: 'var(--danger-text)' }
    // Requests Codex settled itself or the bridge timed out never got a user
    // decision — they are not pending any more either.
    if (decision === 'resolved') return { text: t('codex.request.resolvedShort'), color: 'var(--text-secondary)' }
    if (decision === 'expired') return { text: t('codex.request.expiredShort'), color: 'var(--text-muted)' }
    return { text: t('permissions.decisionPending'), color: 'var(--text-faint)' }
  }

  return (
    <div style={{
      background: 'var(--glass-bg-low)',
      border: '1px solid var(--border)',
      borderRadius: 12,
      padding: '14px 16px',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <Shield size={13} color="var(--text-faint)" style={{ flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
          {t('permissions.historyTitle')}
        </span>
        {permissionHistory.length > 0 && (
          <span style={{
            background: 'rgba(99,102,241,0.12)',
            border: '1px solid rgba(99,102,241,0.25)',
            color: 'var(--accent-text)',
            borderRadius: 20, padding: '1px 8px',
            fontSize: 10, fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}>
            {permissionHistory.length}
          </span>
        )}
      </div>

      {permissionHistory.length === 0 ? (
        <div style={{
          fontSize: 11, color: 'var(--text-faint)',
          fontStyle: 'italic', padding: '4px 0',
          textAlign: 'center',
        }}>
          {t('permissions.historyEmpty')}
        </div>
      ) : (
        <div style={{
          maxHeight: 200,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}>
          {permissionHistory.map((perm) => {
            const badge = decisionBadge(perm.decision)
            return (
              <div
                key={perm.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 8px',
                  background: 'var(--glass-bg-deep)',
                  border: '1px solid var(--glass-border)',
                  borderRadius: 7,
                }}
              >
                {decisionIcon(perm.decision)}
                <span style={{
                  fontSize: 11, fontWeight: 600,
                  fontFamily: 'monospace',
                  color: 'var(--text-primary)',
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {perm.toolName}
                </span>
                <span style={{
                  fontSize: 10, fontWeight: 600,
                  color: badge.color,
                  flexShrink: 0,
                }}>
                  {badge.text}
                </span>
                <span style={{
                  fontSize: 10, color: 'var(--text-faint)',
                  fontVariantNumeric: 'tabular-nums',
                  flexShrink: 0,
                }}>
                  {formatTime(perm.timestamp)}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// -- RuleSection sub-component --

interface RuleSectionProps {
  title: string
  rules: string[]
  type: 'allow' | 'deny' | 'ask'
  color: string
  bgColor: string
  borderColor: string
  badgeBg: string
  badgeBorder: string
  adding: boolean
  inputValue: string
  onInputChange: (v: string) => void
  onToggleAdd: () => void
  onAdd: (rule: string) => void
  onRemove: (index: number) => void
  hasConflict: (rule: string) => boolean
  t: (key: string, params?: Record<string, string>) => string
}

function RuleSection({
  title, rules, type, color, bgColor, borderColor, badgeBg, badgeBorder,
  adding, inputValue, onInputChange,
  onToggleAdd, onAdd, onRemove, hasConflict, t,
}: RuleSectionProps) {
  return (
    <div style={{
      background: 'var(--glass-bg-low)',
      border: '1px solid var(--glass-border)',
      borderRadius: 12,
      padding: '14px 16px',
    }}>
      <div style={{
        display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', marginBottom: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
            {title}
          </span>
          <span style={{
            background: badgeBg,
            border: `1px solid ${badgeBorder}`,
            color,
            borderRadius: 20, padding: '1px 8px',
            fontSize: 10, fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}>
            {rules.length}
          </span>
        </div>
        <button
          onClick={onToggleAdd}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            background: adding ? 'var(--glass-border-md)' : 'var(--bg-input)',
            border: '1px solid var(--glass-border-md)',
            borderRadius: 6, padding: '4px 10px',
            cursor: 'pointer', fontSize: 11, fontWeight: 500,
            color: 'var(--text-secondary)',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={e => {
            e.currentTarget.style.background = 'var(--glass-border-md)'
            e.currentTarget.style.color = 'var(--text-primary)'
            e.currentTarget.style.borderColor = 'var(--glass-border-md)'
          }}
          onMouseLeave={e => {
            e.currentTarget.style.background = adding ? 'var(--glass-border-md)' : 'var(--bg-input)'
            e.currentTarget.style.color = 'var(--text-secondary)'
            e.currentTarget.style.borderColor = 'var(--glass-border-md)'
          }}
          aria-label={t('permissions.addRule')}
        >
          <Plus size={12} /> {t('permissions.addRule')}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minHeight: 28 }}>
        {rules.map((rule, idx) => (
          <span
            key={`${type}-${idx}`}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: bgColor, color,
              border: `1px solid ${borderColor}`,
              borderRadius: 6, padding: '4px 10px',
              fontSize: 12, fontWeight: 500, fontFamily: 'monospace',
            }}
          >
            {hasConflict(rule) && (
              <span title={t('permissions.conflictHint')} style={{ display: 'inline-flex' }}>
                <AlertTriangle size={11} color="var(--warning-text)" />
              </span>
            )}
            {rule}
            <button
              onClick={() => onRemove(idx)}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                padding: 0, display: 'inline-flex',
                color: 'inherit', opacity: 0.55,
                transition: 'opacity 0.15s ease',
              }}
              onMouseEnter={e => { e.currentTarget.style.opacity = '1' }}
              onMouseLeave={e => { e.currentTarget.style.opacity = '0.55' }}
              aria-label={t('common.remove')}
            >
              <X size={11} />
            </button>
          </span>
        ))}
        {rules.length === 0 && !adding && (
          <span style={{
            fontSize: 11, color: 'var(--text-faint)',
            fontStyle: 'italic', padding: '4px 0',
          }}>
            {t('permissions.noRules')}
          </span>
        )}
      </div>

      {adding && (
        <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
          <input
            autoFocus
            value={inputValue}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onAdd(inputValue)
              if (e.key === 'Escape') onToggleAdd()
            }}
            placeholder={t('permissions.rulePlaceholder')}
            style={{
              flex: 1, padding: '7px 10px', fontSize: 13,
              background: 'var(--bg-input)',
              border: '1px solid var(--glass-border-md)',
              borderRadius: 7, color: 'var(--text-primary)',
              fontFamily: 'monospace', outline: 'none',
              transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
            }}
            onFocus={e => { e.currentTarget.style.borderColor = 'rgba(99,102,241,0.40)'; e.currentTarget.style.boxShadow = '0 0 0 3px rgba(99,102,241,0.10)' }}
            onBlur={e => { e.currentTarget.style.borderColor = 'var(--glass-border-md)'; e.currentTarget.style.boxShadow = 'none' }}
          />
          <button
            onClick={() => onAdd(inputValue)}
            disabled={!inputValue.trim()}
            style={{
              padding: '7px 14px', fontSize: 12, fontWeight: 600,
              background: inputValue.trim()
                ? 'linear-gradient(135deg, rgba(99,102,241,0.88), rgba(139,92,246,0.88))'
                : 'var(--bg-input)',
              border: inputValue.trim() ? 'none' : '1px solid var(--glass-border-md)',
              borderRadius: 7,
              color: inputValue.trim() ? 'var(--text-bright)' : 'var(--text-faint)',
              cursor: inputValue.trim() ? 'pointer' : 'not-allowed',
              transition: 'all 0.15s ease',
            }}
          >
            {t('common.add')}
          </button>
        </div>
      )}
    </div>
  )
}

// ── AdditionalDirectoriesSection sub-component ──────────────────────────

interface AdditionalDirectoriesSectionProps {
  dirs: string[]
  onAdd: (path: string) => void
  onRemove: (index: number) => void
  t: (key: string, params?: Record<string, string>) => string
}

function AdditionalDirectoriesSection({ dirs, onAdd, onRemove, t }: AdditionalDirectoriesSectionProps) {
  const [manualInput, setManualInput] = useState('')
  const [showInput, setShowInput] = useState(false)

  const handleBrowse = async () => {
    const selected = await window.electronAPI.fsShowOpenDialog()
    if (selected) {
      onAdd(selected)
    }
  }

  const handleManualAdd = () => {
    if (manualInput.trim()) {
      onAdd(manualInput.trim())
      setManualInput('')
      setShowInput(false)
    }
  }

  return (
    <div style={{
      background: 'var(--glass-bg-low)',
      border: '1px solid var(--glass-border)',
      borderRadius: 12,
      padding: '14px 16px',
    }}>
      {/* Section header */}
      <div style={{
        display: 'flex', alignItems: 'flex-start',
        justifyContent: 'space-between', marginBottom: 10, gap: 12,
      }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 2 }}>
            {t('permissions.additionalDirs')}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-faint)', lineHeight: 1.5 }}>
            {t('permissions.additionalDirsDesc')}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            onClick={handleBrowse}
            style={{
              display: 'flex', alignItems: 'center', gap: 4,
              background: 'var(--bg-input)',
              border: '1px solid var(--glass-border-md)',
              borderRadius: 6, padding: '4px 10px',
              cursor: 'pointer', fontSize: 11, fontWeight: 500,
              color: 'var(--text-secondary)',
              transition: 'all 0.15s ease',
              whiteSpace: 'nowrap',
            }}
            onMouseEnter={e => {
              e.currentTarget.style.background = 'var(--glass-border-md)'
              e.currentTarget.style.color = 'var(--text-primary)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.background = 'var(--bg-input)'
              e.currentTarget.style.color = 'var(--text-secondary)'
            }}
            aria-label={t('permissions.addDirectory')}
          >
            <Plus size={12} /> {t('permissions.addDirectory')}
          </button>
          <button
            onClick={() => setShowInput(v => !v)}
            title={t('permissions.manualPath')}
            style={{
              display: 'flex', alignItems: 'center',
              background: showInput ? 'var(--glass-border-md)' : 'var(--bg-input)',
              border: '1px solid var(--glass-border-md)',
              borderRadius: 6, padding: '4px 8px',
              cursor: 'pointer', fontSize: 12,
              color: 'var(--text-secondary)',
              transition: 'all 0.15s ease',
            }}
            onMouseEnter={e => {
              e.currentTarget.style.background = 'var(--glass-border-md)'
              e.currentTarget.style.color = 'var(--text-primary)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.background = showInput ? 'var(--glass-border-md)' : 'var(--bg-input)'
              e.currentTarget.style.color = 'var(--text-secondary)'
            }}
            aria-label={t('permissions.manualPath')}
          >
            ···
          </button>
        </div>
      </div>

      {/* Directory list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minHeight: 28 }}>
        {dirs.length === 0 && !showInput && (
          <span style={{
            fontSize: 11, color: 'var(--text-faint)',
            fontStyle: 'italic', padding: '4px 0',
          }}>
            {t('permissions.noAdditionalDirs')}
          </span>
        )}
        {dirs.map((dir, idx) => (
          <div
            key={`dir-${idx}`}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              background: 'rgba(99,102,241,0.07)',
              border: '1px solid rgba(99,102,241,0.18)',
              borderRadius: 6, padding: '5px 10px',
            }}
          >
            <span style={{
              fontSize: 12, fontFamily: 'monospace',
              color: 'var(--text-primary)', flex: 1,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>
              {dir}
            </span>
            <button
              onClick={() => onRemove(idx)}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                padding: 0, display: 'inline-flex', flexShrink: 0,
                color: 'var(--text-faint)', opacity: 0.6,
                transition: 'opacity 0.15s ease',
              }}
              onMouseEnter={e => { e.currentTarget.style.opacity = '1' }}
              onMouseLeave={e => { e.currentTarget.style.opacity = '0.6' }}
              aria-label={t('common.remove')}
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>

      {/* Manual path input */}
      {showInput && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <input
            autoFocus
            value={manualInput}
            onChange={e => setManualInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') handleManualAdd()
              if (e.key === 'Escape') { setShowInput(false); setManualInput('') }
            }}
            placeholder="/path/to/directory"
            style={{
              flex: 1, padding: '7px 10px', fontSize: 13,
              background: 'var(--bg-input)',
              border: '1px solid var(--glass-border-md)',
              borderRadius: 7, color: 'var(--text-primary)',
              fontFamily: 'monospace', outline: 'none',
              transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
            }}
            onFocus={e => { e.currentTarget.style.borderColor = 'rgba(99,102,241,0.40)'; e.currentTarget.style.boxShadow = '0 0 0 3px rgba(99,102,241,0.10)' }}
            onBlur={e => { e.currentTarget.style.borderColor = 'var(--glass-border-md)'; e.currentTarget.style.boxShadow = 'none' }}
          />
          <button
            onClick={handleManualAdd}
            disabled={!manualInput.trim()}
            style={{
              padding: '7px 14px', fontSize: 12, fontWeight: 600,
              background: manualInput.trim()
                ? 'linear-gradient(135deg, rgba(99,102,241,0.88), rgba(139,92,246,0.88))'
                : 'var(--bg-input)',
              border: manualInput.trim() ? 'none' : '1px solid var(--glass-border-md)',
              borderRadius: 7,
              color: manualInput.trim() ? 'var(--text-bright)' : 'var(--text-faint)',
              cursor: manualInput.trim() ? 'pointer' : 'not-allowed',
              transition: 'all 0.15s ease',
            }}
          >
            {t('common.add')}
          </button>
        </div>
      )}
    </div>
  )
}
