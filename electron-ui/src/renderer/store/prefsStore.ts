// Preferences store — extracted from store/index.ts so other renderer stores
// (the org chart's auto-staffing) can read `prefs.personas` without importing
// the barrel that re-exports them.
import { create } from 'zustand'
import { AppPrefs, PermissionMode } from '../types/app.types'

export interface PrefsState {
  prefs: AppPrefs
  loaded: boolean
  setPrefs: (p: Partial<AppPrefs>) => void
  setLoaded: (v: boolean) => void
  setPermissionMode: (mode: PermissionMode) => void
  // Runtime state from CLI system.init event
  activeModel: string
  setActiveModel: (model: string) => void
  activeMcpServers: Record<string, unknown>[]
  setActiveMcpServers: (servers: Record<string, unknown>[]) => void
  // MCP server tools: serverName -> list of tool names (populated from system.init)
  mcpServerTools: Record<string, string[]>
  setMcpServerTools: (tools: Record<string, string[]>) => void
}

const DEFAULT_PREFS: AppPrefs = {
  apiKey: '',
  model: 'o4-mini',
  workingDir: '',
  sidebarWidth: 240,
  terminalWidth: 400,
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'Fira Code', Consolas, monospace",
  skipPermissions: false,
  permissionMode: 'default',
  verbose: false,
  theme: 'light',
  thinkingLevel: 'off',
  systemPrompt: '',
  maxTurns: undefined,
  maxBudgetUsd: undefined,
  notifySound: true,
  compactMode: false,
  desktopNotifications: true,
  resumeLastSession: false,
  quickReplies: [
    { label: 'Summarize', prompt: 'Please summarize the above concisely:' },
    { label: 'Translate', prompt: 'Please translate the following text. If it is in Chinese, translate to English; if it is in English, translate to Chinese:' },
    { label: 'Draft email', prompt: 'Please draft a professional email based on the following points:' },
    { label: 'Brainstorm ideas', prompt: 'Please brainstorm creative ideas about:' },
  ],
  effortLevel: 'auto',
  preventSleep: true,
  appendSystemPrompt: '',
  disallowedTools: [],
  clawdEnabled: true,
  petAttentionAlerts: true,
  petBubbleTheme: 'sao' as const,
  petBootGreeting: true,
  petTurnNotices: true,
  petActivityStrip: true,
}

export const usePrefsStore = create<PrefsState>((set) => ({
  prefs: DEFAULT_PREFS,
  loaded: false,
  setPrefs: (p) => set((s) => ({ prefs: { ...s.prefs, ...p } })),
  setLoaded: (v) => set({ loaded: v }),
  setPermissionMode: (mode) => set((s) => ({
    prefs: {
      ...s.prefs,
      permissionMode: mode,
      skipPermissions: mode === 'bypassPermissions',
    },
  })),
  activeModel: '',
  setActiveModel: (model) => set({ activeModel: model }),
  activeMcpServers: [],
  setActiveMcpServers: (servers) => set({ activeMcpServers: servers }),
  mcpServerTools: {},
  setMcpServerTools: (tools) => set({ mcpServerTools: tools }),
}))
