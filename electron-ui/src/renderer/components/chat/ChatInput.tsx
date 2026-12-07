// ChatInput — thin orchestrator after Iteration 432 decomposition (further decomposed Iteration 455)
// Sub-modules: ChatInputAttachments, ChatInputPasteChips, ChatInputComposeStatus,
//              ChatInputSendButton, useChatInputKeyboard, ContextUsageMeter,
//              SnippetPopup, GhostTextOverlay, CharWordCounter

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { Sparkles } from 'lucide-react'
import { useChatStore, usePrefsStore, useUiStore } from '../../store'
import AtMentionPopup from './AtMentionPopup'
import NotePopup from './NotePopup'
import SlashCommandPopup from './SlashCommandPopup'
import QuickReplyChips from './QuickReplyChips'
import InputToolbar from './InputToolbar'
import PlanModeBanner from './PlanModeBanner'
import RateLimitChip from './RateLimitChip'
import ChatInputAttachments from './ChatInputAttachments'
import ChatInputPasteChips from './ChatInputPasteChips'
import ChatInputComposeStatus from './ChatInputComposeStatus'
import ChatInputSendButton from './ChatInputSendButton'
import ContextUsageMeter from './ContextUsageMeter'
import SnippetPopup from './SnippetPopup'
import GhostTextOverlay from './GhostTextOverlay'
import CharWordCounter from './CharWordCounter'
import { PLACEHOLDER_KEYS } from './chatInputConstants'
import { decideSend, engineFromActiveEngine } from './steerDecision'
import { useImagePaste, ImageAttachment, FileAttachment } from '../../hooks/useImagePaste'
import { useChatInputDraft } from '../../hooks/useChatInputDraft'
import { useChatInputHistory } from '../../hooks/useChatInputHistory'
import { useSpeechRecognition } from '../../hooks/useSpeechRecognition'
import { useTypingWpm } from './useTypingWpm'
import { useInputPopups } from './useInputPopups'
import { useInputCompletion } from './useInputCompletion'
import { usePasteDetection } from './usePasteDetection'
import { usePromptSuggestion } from '../../hooks/usePromptSuggestion'
import { useChatInputKeyboard } from './useChatInputKeyboard'
import { useT } from '../../i18n'
import { estimateToolBreakdown } from '../../utils/tokenUtils'
import { StandardChatMessage } from '../../types/app.types'
import { matchesKeepGoingKeyword, matchesNegativeKeyword } from '../../hooks/usePromptKeywords'
import { useDoublePress } from '../../hooks/useDoublePress'
import { normalizeFullWidthDigits, normalizeFullWidthSpace } from '../../utils/stringUtils'
import { useVimMode } from '../../hooks/useVimMode'

interface ChatInputProps {
  isStreaming: boolean
  sessionId: string | null
  onSend: (text: string, attachments?: ImageAttachment[], fileAttachments?: FileAttachment[]) => Promise<void>
  /** Send into the live turn instead of starting one (Codex only). */
  onSteer: (text: string) => Promise<unknown>
  onAbort: () => void
  onNewConversation: () => void
}

export default function ChatInput({
  isStreaming,
  sessionId,
  onSend,
  onSteer,
  onAbort,
  onNewConversation,
}: ChatInputProps) {
  const t = useT()
  const prefs = usePrefsStore(s => s.prefs)
  const addToast = useUiStore(s => s.addToast)
  const addToQueue = useChatStore(s => s.addToQueue)
  const lastContextUsage = useChatStore(s => s.lastContextUsage)
  const messages = useChatStore(s => s.messages)
  // PERF: estimateToolBreakdown walks every tool use; only recompute when messages change.
  const toolBreakdown = useMemo(
    () => estimateToolBreakdown(messages as StandardChatMessage[]),
    [messages],
  )
  const isPlanMode = useChatStore(s => s.isPlanMode)
  const setPlanMode = useChatStore(s => s.setPlanMode)
  // The turn currently on the other side of the bridge. Its engine outranks
  // the credential probe: the probe answers "what would run next", while
  // steering has to address what is already running.
  const liveTurn = useChatStore(s => s.liveTurn)

  // Plan Mode toggle: local UI state only — does NOT send any message to AI (Iteration 535)
  const handleTogglePlanMode = useCallback(() => {
    if (isStreaming) return
    const next = !isPlanMode
    setPlanMode(next)
    addToast('info', t(next ? 'plan.enabled' : 'plan.disabled'))
  }, [isPlanMode, isStreaming, setPlanMode, addToast, t])

  // Draft persistence (per-session)
  const { input, setInput, clearDraft } = useChatInputDraft({
    sessionId,
    onDraftRestored: () => addToast('info', t('chat.draftRestored')),
  })

  // Input history navigation
  const { inputHistoryRef, addToHistory, navigateUp, navigateDown } = useChatInputHistory()

  // Speech recognition (with auto-stop callback)
  const handleAutoStop = useCallback(() => {
    addToast('info', t('voice.autoStopped'))
  }, [addToast, t])

  const { listening, recordingSeconds, toggleSpeech, supported: speechSupported } = useSpeechRecognition((transcript) => {
    setInput(prev => prev + transcript)
  }, handleAutoStop)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const inputWrapRef = useRef<HTMLDivElement>(null)

  // Multi-line mode: Enter adds newline, Ctrl+Enter sends (Iteration 418)
  const [multiLineMode, setMultiLineMode] = useState(() => {
    try { return localStorage.getItem('aipa:multi-line-mode') === 'true' } catch { return false }
  })
  const toggleMultiLine = useCallback(() => {
    setMultiLineMode(prev => {
      const next = !prev
      try { localStorage.setItem('aipa:multi-line-mode', String(next)) } catch { /* ignore */ }
      addToast('info', next ? t('input.multiLineOn') : t('input.multiLineOff'))
      return next
    })
  }, [addToast, t])

  // Text drag-and-drop state (Iteration 431)
  const [textDragOver, setTextDragOver] = useState(false)

  // Typing WPM tracking
  const { typingWpm, keystrokeTimestamps } = useTypingWpm()

  // Image attachments are a Codex-only capability. Ask the same engine probe
  // the model picker uses; never infer it from the model id or a setting here.
  // The same answer decides whether a send during streaming can steer the
  // running turn, so keep the kind rather than only the boolean.
  const [activeEngineKind, setActiveEngineKind] =
    useState<'codex' | 'claude' | 'gemini' | 'qwen' | 'deepseek' | 'none' | null>(null)
  const imagesEnabled = activeEngineKind === 'codex'
  useEffect(() => {
    let cancelled = false
    const probe = () => {
      window.electronAPI.engineGetActive()
        .then(engine => { if (!cancelled) setActiveEngineKind(engine.kind) })
        .catch(() => { if (!cancelled) setActiveEngineKind(null) })
    }
    probe()
    // Credentials can change while the composer stays mounted (Settings).
    // Re-probe when the window regains focus and when the key selection moves.
    window.addEventListener('focus', probe)
    return () => {
      cancelled = true
      window.removeEventListener('focus', probe)
    }
  }, [prefs.apiKey, prefs.activeApiKeyId])

  // The live turn's own engine wins over the probe: a credential switch while
  // a turn is running must not make an in-flight Claude turn look steerable
  // (or hide steerability from a Codex turn that is still running).
  const steerEngine = liveTurn
    ? (liveTurn.engine === 'codex' ? 'codex' as const : 'other' as const)
    : engineFromActiveEngine(activeEngineKind)
  const canSteer = isStreaming && steerEngine === 'codex'

  // Image/file attachments
  const { attachments, fileAttachments, isSavingImages, hasPendingImageSaves, handlePaste, addFiles, addFileAttachments, addImagePaths, addImageAttachment, removeAttachment, removeFileAttachment, clearAttachments } = useImagePaste({ enabled: imagesEnabled })

  // Input popups (@mention, /slash, ::snippet)
  const popups = useInputPopups({
    input,
    setInput,
    textareaRef,
    onSend,
    onNewConversation,
  })

  // Ghost text autocomplete + inline calculator
  const { suggestion, dismissSuggestion } = usePromptSuggestion(input, isStreaming)
  const { ghostText, calcResult } = useInputCompletion(input, popups.slashQuery, popups.atQuery ?? popups.noteQuery, suggestion)

  // Paste detection (URL, long text, quote)
  const paste = usePasteDetection({
    setInput,
    textareaRef,
    handleImagePaste: handlePaste,
  })

  // Screenshot capture. The data URL is decoded and written to disk before the
  // chip appears, so the success toast can never describe a file that failed.
  const handleScreenshot = useCallback(async () => {
    try {
      const dataUrl = await window.electronAPI.windowCaptureScreen()
      if (!dataUrl) {
        addToast('warning', t('toolbar.screenshotFailed'))
        return
      }
      const saved = await addImageAttachment(`screenshot-${Date.now()}.png`, dataUrl, 'image/png')
      if (saved) addToast('success', t('toolbar.screenshotAdded'))
      else addToast('warning', t('toolbar.screenshotFailed'))
      textareaRef.current?.focus()
    } catch {
      addToast('warning', t('toolbar.screenshotFailed'))
    }
  }, [addImageAttachment, addToast, t])

  // Image picker: the dialog returns paths; the main process copies the bytes
  // into the app attachments directory and re-validates format and size.
  const handleAttachImages = useCallback(async () => {
    const paths = await window.electronAPI.fsShowOpenFileDialog(
      [{ name: t('chat.imageAttachment.pickerName'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
      true,
    )
    if (paths && paths.length > 0) await addImagePaths(paths)
    textareaRef.current?.focus()
  }, [addImagePaths, t])

  // Rotating placeholder
  const [placeholderIdx, setPlaceholderIdx] = useState(0)
  useEffect(() => {
    if (input.length > 0) return
    const id = setInterval(() => {
      setPlaceholderIdx(i => (i + 1) % PLACEHOLDER_KEYS.length)
    }, 4000)
    return () => clearInterval(id)
  }, [input])

  // Expose addFiles and setInput via window events so parent drag-and-drop can use them
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail.imageFiles && detail.imageFiles.length > 0) {
        addFiles(detail.imageFiles)
      }
      if (detail.atPaths) {
        setInput(prev => {
          const sep = prev.length > 0 && !prev.endsWith(' ') ? ' ' : ''
          return prev + sep + detail.atPaths
        })
        setTimeout(() => textareaRef.current?.focus(), 0)
      }
    }
    window.addEventListener('aipa:dropFiles', handler)
    return () => window.removeEventListener('aipa:dropFiles', handler)
  }, [addFiles])

  // Textarea auto-resize
  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'
  }, [])

  useEffect(() => { resizeTextarea() }, [input, resizeTextarea])

  // Focus the composer with the caret after the last character. Returning
  // whether the textarea was there lets the pending-request effect below leave
  // the flag for a later mount instead of consuming a request it could not serve.
  const focusComposer = useCallback(() => {
    const ta = textareaRef.current
    if (!ta) return false
    ta.focus()
    const end = ta.value.length
    ta.setSelectionRange(end, end)
    return true
  }, [])

  // Focus input on mount
  useEffect(() => { focusComposer() }, [focusComposer])

  // Listen for focus requests from in-chat callers (post-response focus,
  // clipboard quick action). Cross-view Ctrl+L goes through the store flag.
  useEffect(() => {
    const handler = () => { focusComposer() }
    window.addEventListener('aipa:focusInput', handler)
    return () => window.removeEventListener('aipa:focusInput', handler)
  }, [focusComposer])

  // Ctrl+L from another view: useAppShortcuts switches to chat and parks the
  // request here, because this component did not exist when the key was pressed.
  // ChatPanel mounts in the same commit as the view switch, so focus after the
  // frame rather than during the effect.
  const focusInputPending = useUiStore(s => s.focusInputPending)
  const consumeInputFocus = useUiStore(s => s.consumeInputFocus)
  useEffect(() => {
    if (!focusInputPending) return
    const id = requestAnimationFrame(() => {
      if (focusComposer()) consumeInputFocus()
    })
    return () => cancelAnimationFrame(id)
  }, [focusInputPending, focusComposer, consumeInputFocus])

  // A message prepared elsewhere arrives as a store channel rather than a DOM
  // event: the chat view (and this composer) may not have been mounted when the
  // user pressed a button in Settings or in the status bar. This effect is
  // declared after useChatInputDraft so that, when the same click both starts a
  // new conversation and prefills it, the prefill lands after the draft hook
  // has restored the new (empty) session's draft. The channel is cleared in the
  // same commit so a later remount cannot resurrect the question.
  const composerPrefill = useUiStore(s => s.composerPrefill)
  const consumeComposerPrefill = useUiStore(s => s.consumeComposerPrefill)
  useEffect(() => {
    if (!composerPrefill) return
    setInput(composerPrefill.text)
    consumeComposerPrefill()
    // The textarea still shows the previous value until this state commits, so
    // focus and the caret go to the end of it after the frame.
    const id = requestAnimationFrame(() => {
      focusComposer()
      resizeTextarea()
    })
    return () => cancelAnimationFrame(id)
  }, [composerPrefill, setInput, consumeComposerPrefill, focusComposer, resizeTextarea])

  // Listen for text insertion requests (e.g., from file browser @mention)
  useEffect(() => {
    const handler = (e: Event) => {
      const text = (e as CustomEvent).detail as string
      if (text) {
        setInput(prev => prev + text)
        textareaRef.current?.focus()
      }
    }
    window.addEventListener('aipa:insertText', handler)
    return () => window.removeEventListener('aipa:insertText', handler)
  }, [])

  // Keyboard shortcut: Ctrl+Shift+Q to add to queue
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'Q') {
        e.preventDefault()
        const currentInput = input.trim()
        if (currentInput) {
          addToQueue(currentInput)
          setInput('')
          resizeTextarea()
          clearDraft()
          textareaRef.current?.focus()
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [input, addToQueue, resizeTextarea])

  // --- Core handlers ---

  const handleSend = async () => {
    const text = input.trim()
    const hasAnyInput = !!text || attachments.length > 0 || fileAttachments.length > 0
    if (!hasAnyInput) return
    // Typing is never blocked, but sending is: a file still being written is
    // not in `attachments` yet, so sending now would omit it without a word.
    if (isSavingImages || hasPendingImageSaves()) {
      addToast('info', t('chat.imageAttachment.saving'))
      return
    }
    // While a turn is running, the engine decides whether these words join
    // that turn (Codex steer), start a new one (the turn already ended), or
    // stay in the box (an engine with no steering channel). An image-only
    // send still has content; the placeholder is what the engine would get.
    const decision = decideSend({
      engine: steerEngine,
      isStreaming,
      turnId: liveTurn?.turnId ?? null,
      text: text || t('chat.describeImage'),
    })
    if (decision.action === 'blocked') {
      // The draft is kept. Blocking is a refusal to send, never a send that
      // quietly dropped the user's words.
      return
    }
    if (decision.action === 'steer' && attachments.length > 0) {
      // Steering carries text only. Saying nothing here would let the row's
      // thumbnails imply the model saw pictures it never received.
      addToast('info', t('chat.steer.imagesNotSent'))
      return
    }
    let finalText = text || (attachments.length > 0 ? t('chat.describeImage') : t('chat.analyzeFiles'))
    if (paste.pendingQuote) {
      const quotedLines = paste.pendingQuote.split('\n').map((l: string) => `> ${l}`).join('\n')
      finalText = quotedLines + '\n\n' + finalText
      paste.setPendingQuote(null)
    }
    // Inject file contents as context into the prompt
    if (fileAttachments.length > 0) {
      const fileContextParts: string[] = []
      for (const file of fileAttachments) {
        if (file.content) {
          const truncated = file.content.length > 50000 ? file.content.slice(0, 50000) + '\n... (truncated)' : file.content
          fileContextParts.push(`<file path="${file.path}" name="${file.name}">\n${truncated}\n</file>`)
        } else {
          fileContextParts.push(`<file path="${file.path}" name="${file.name}">(binary file, content not shown)</file>`)
        }
      }
      finalText = fileContextParts.join('\n\n') + '\n\n' + finalText
    }
    if (text) addToHistory(text)
    setInput('')
    popups.setAtQuery(null)
    popups.setNoteQuery(null)
    paste.setPastedUrl(null)
    paste.setPastedLongText(false)
    clearAttachments()
    resizeTextarea()
    clearDraft()
    if (decision.action === 'steer') {
      // No second turn: the turn owner writes the guidance row and talks to
      // the running turn. It must not re-run sendMessage's turn-boundary work.
      await onSteer(finalText)
      return
    }
    await onSend(finalText, attachments.length > 0 ? attachments : undefined, fileAttachments.length > 0 ? fileAttachments : undefined)
  }

  // Keyboard handler (extracted to useChatInputKeyboard hook)
  const handleKeyDown = useChatInputKeyboard({
    input, setInput, textareaRef, popups, paste,
    ghostText, calcResult, dismissSuggestion,
    multiLineMode, navigateUp, navigateDown,
    handleSend, resizeTextarea,
  })

  // Vim modal editing (Iteration 532)
  const vimEnabled = !!(prefs as any).vimMode
  const vim = useVimMode({ enabled: vimEnabled, textareaRef, setInput })

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    // Normalize full-width CJK digits/spaces to ASCII equivalents (sourcemap stringUtils)
    let val = normalizeFullWidthDigits(e.target.value)
    val = normalizeFullWidthSpace(val)
    // Track keystrokes for WPM calculation
    if (val.length > input.length) {
      const now = Date.now()
      for (let i = 0; i < val.length - input.length; i++) {
        keystrokeTimestamps.current.push(now)
      }
    }
    setInput(val)
    const cursor = e.target.selectionStart
    popups.parsePopupTriggers(val, cursor)
  }

  // Active persona indicator (per-session, Iteration 407)
  const personas = prefs.personas || []
  const sessionPersonaId = useChatStore(s => s.sessionPersonaId)
  const effectivePersonaId = sessionPersonaId || prefs.activePersonaId
  const activePersona = effectivePersonaId ? personas.find(p => p.id === effectivePersonaId) : undefined

  const hasContent = !!input.trim() || attachments.length > 0 || fileAttachments.length > 0
  // A steer needs the engine's own turn id. Until `turn/started` announces it
  // the guidance button waits rather than racing a second turn into the thread.
  const steerReady = canSteer && !!liveTurn?.turnId

  // Keep-going detection (Iteration 490): detect "continue/继续/keep going" input
  const isKeepGoing = !isStreaming && input.trim().length > 0 && matchesKeepGoingKeyword(input)

  // Double-Escape on empty input = start new conversation (Iteration 493)
  const [escPending, setEscPending] = React.useState(false)
  const handleDoubleEscape = useDoublePress(
    setEscPending,
    () => { if (!input.trim() && !isStreaming) onNewConversation() },
  )

  // Negative keyword detection (Iteration 490): show friendly toast once per frustration event
  const negativeShownRef = React.useRef(false)
  React.useEffect(() => {
    if (!input.trim() || isStreaming) {
      negativeShownRef.current = false
      return
    }
    if (!negativeShownRef.current && matchesNegativeKeyword(input)) {
      negativeShownRef.current = true
      setTimeout(() => {
        addToast('info', t('input.negativeHint'))
      }, 800)
    }
  }, [input, isStreaming])

  return (
    <div className="chat-composer chat-column" style={{ margin: '0 auto 12px', background: 'var(--popup-bg)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', border: '1px solid var(--border)', borderRadius: 12, boxShadow: 'var(--popup-shadow)', flexShrink: 0, transition: 'border-color 0.15s ease, box-shadow 0.15s ease' }}>
      {/* Toolbar row */}
      <div style={{ borderBottom: '1px solid var(--border)', padding: '6px 10px' }}>
      <InputToolbar
        listening={listening}
        recordingSeconds={recordingSeconds}
        toggleSpeech={toggleSpeech}
        speechSupported={speechSupported}
        onAtClick={() => { setInput(prev => prev + '@'); popups.setAtQuery(''); textareaRef.current?.focus() }}
        onSlashClick={() => { setInput('/'); popups.setSlashQuery(''); popups.setSlashIndex(0); textareaRef.current?.focus() }}
        onQueueClick={() => {
          const text = input.trim()
          if (!text) return
          addToQueue(text)
          setInput('')
          resizeTextarea()
          clearDraft()
          textareaRef.current?.focus()
        }}
        onSend={onSend}
        onAttachFiles={async () => {
          const paths = await window.electronAPI.fsShowOpenFileDialog(
            [{ name: t('toolbar.allFiles'), extensions: ['*'] }],
            true
          )
          if (paths && paths.length > 0) {
            await addFileAttachments(paths)
          }
          textareaRef.current?.focus()
        }}
        onAttachImages={handleAttachImages}
        imagesEnabled={imagesEnabled}
        imageAttachmentCount={attachments.length}
        onScreenshot={handleScreenshot}
        fileAttachmentCount={fileAttachments.length}
        hasInput={!!input.trim()}
        inputText={input}
        multiLineMode={multiLineMode}
        onToggleMultiLine={toggleMultiLine}
        isPlanMode={isPlanMode}
        onTogglePlanMode={handleTogglePlanMode}
        isStreaming={isStreaming}
        sessionId={sessionId}
      />
      </div>
      <RateLimitChip sessionId={sessionId} />
      {/* Context usage meter with compact button */}
      {lastContextUsage && lastContextUsage.total > 0 && (
        <ContextUsageMeter
          used={lastContextUsage.used}
          total={lastContextUsage.total}
          isStreaming={isStreaming}
          onCompact={() => onSend('/compact')}
          toolBreakdown={toolBreakdown}
        />
      )}
      {/* Quick reply chips */}
      <QuickReplyChips onInsert={(prompt) => {
        setInput(prev => {
          const sep = prev.trim() ? '\n' : ''
          return prev + sep + prompt
        })
        setTimeout(() => {
          textareaRef.current?.focus()
          const ta = textareaRef.current
          if (ta) { ta.selectionStart = ta.value.length; ta.selectionEnd = ta.value.length }
        }, 0)
      }} />
      {/* Input row */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', padding: '8px 10px 8px' }}>
        <div
          ref={inputWrapRef}
          style={{
            flex: 1, position: 'relative', display: 'flex', flexDirection: 'column', gap: 0,
            background: 'var(--bg-hover)', borderRadius: 8, padding: '0',
            border: isPlanMode ? '1px solid var(--color-violet)' : '1px solid var(--border)', transition: 'border-color 0.15s ease',
          }}
        >
          {/* Plan Mode banner (Iteration 520; Iteration 540: approve/reject) */}
          {isPlanMode && (
            <PlanModeBanner onExit={handleTogglePlanMode} onSend={onSend} />
          )}
          {/* Active persona indicator */}
          {activePersona && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', marginBottom: 4, fontSize: 11, color: activePersona.color, opacity: 0.8 }}>
              <Sparkles size={10} />
              <span style={{ fontWeight: 500 }}>{activePersona.emoji} {activePersona.name}</span>
            </div>
          )}
          {/* Attachments (images + files) */}
          {(attachments.length > 0 || fileAttachments.length > 0) && (
            <div style={{ padding: '6px 10px 0', borderBottom: '1px solid var(--border)' }}>
              <ChatInputAttachments
                attachments={attachments}
                fileAttachments={fileAttachments}
                onRemoveImage={removeAttachment}
                onRemoveFile={removeFileAttachment}
              />
            </div>
          )}
          {/* Paste action chips + quote preview */}
          <ChatInputPasteChips paste={{ ...paste, onWrapAsBlock: input.length > 500 ? () => { setInput(prev => '```\n' + prev + '\n```'); paste.setPastedLongText(false) } : undefined }} inputLength={input.length} />
          {/* Keep-going banner (Iteration 490) */}
          {isKeepGoing && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 6px', marginBottom: 4, fontSize: 11, color: 'var(--accent-muted)', background: 'var(--accent-bg)', borderRadius: 6 }}>
              <span style={{ flex: 1, opacity: 0.85 }}>{t('input.keepGoingHint')}</span>
              <button
                onClick={() => { handleSend() }}
                style={{ padding: '2px 8px', fontSize: 11, fontWeight: 500, background: 'linear-gradient(135deg, rgba(99,102,241,0.88), rgba(139,92,246,0.88))', color: 'rgba(255,255,255,0.95)', border: 'none', borderRadius: 6, cursor: 'pointer', transition: 'all 0.15s ease' }}
              >
                {t('input.keepGoingSend')}
              </button>
            </div>
          )}
          {/* Double-Escape hint: press Esc again to start new chat (Iteration 493) */}
          {escPending && !input.trim() && !isStreaming && (
            <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '2px 6px', marginBottom: 4, opacity: 0.8 }}>
              {t('input.escAgainNewChat')}
            </div>
          )}
          {/* Popups */}
          {popups.atQuery !== null && <AtMentionPopup query={popups.atQuery} onSelect={popups.handleAtSelect} onDismiss={() => popups.setAtQuery(null)} anchorRef={inputWrapRef as React.RefObject<HTMLElement>} />}
          {popups.noteQuery !== null && <NotePopup query={popups.noteQuery} notes={popups.filteredNotes} categories={popups.noteCategories} selectedIndex={popups.noteIndex} onSelect={popups.handleNoteSelect} onDismiss={() => popups.setNoteQuery(null)} onHover={popups.setNoteIndex} />}
          {popups.slashQuery !== null && <SlashCommandPopup query={popups.slashQuery} onSelect={popups.handleSlashSelect} onDismiss={() => popups.setSlashQuery(null)} selectedIndex={popups.slashIndex} onHover={popups.setSlashIndex} extraCommands={popups.customCommands} />}
          {/* Text snippet popup */}
          {popups.snippetQuery !== null && (
            <SnippetPopup
              snippets={popups.filteredSnippets}
              totalCount={popups.snippetCount}
              selectedIndex={popups.snippetIndex}
              onSelect={popups.handleSnippetSelect}
              onHover={popups.setSnippetIndex}
              onDismiss={() => popups.setSnippetQuery(null)}
            />
          )}
          {/* Textarea */}
          <div style={{ position: 'relative', flex: 1 }}>
            {/* Text drop zone indicator (Iteration 431) */}
            {textDragOver && (
              <div style={{
                position: 'absolute', inset: 0, zIndex: 10,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'var(--accent-bg)', border: '2px dashed var(--accent-border)',
                borderRadius: 8, pointerEvents: 'none',
              }}>
                <span style={{ fontSize: 12, color: 'var(--accent-muted)', fontWeight: 500 }}>
                  {t('input.dropTextHere')}
                </span>
              </div>
            )}
            <textarea
              ref={textareaRef}
              className="chat-textarea"
              value={input}
              onChange={handleInputChange}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !input.trim() && !vimEnabled) handleDoubleEscape()
                vim.wrapKeyDown(e, handleKeyDown)
              }}
              onPaste={paste.handleTextPaste}
              onDragOver={(e) => {
                e.preventDefault()
                if (e.dataTransfer.types.includes('text/plain')) {
                  setTextDragOver(true)
                }
              }}
              onDragLeave={() => setTextDragOver(false)}
              onDrop={(e) => {
                setTextDragOver(false)
                const droppedText = e.dataTransfer.getData('text/plain')
                if (droppedText && droppedText.trim()) {
                  e.preventDefault()
                  const trimmed = droppedText.trim()
                  setInput(prev => {
                    const sep = prev.length > 0 && !prev.endsWith('\n') ? '\n' : ''
                    return prev + sep + trimmed
                  })
                  if (trimmed.length > 500) {
                    setTimeout(() => { paste.setPastedLongText(true) }, 50)
                  }
                  setTimeout(() => textareaRef.current?.focus(), 0)
                }
              }}
              onFocus={() => { if (inputWrapRef.current) inputWrapRef.current.style.borderColor = isPlanMode ? 'var(--color-violet)' : 'var(--accent-border)' }}
              onBlur={() => { setTextDragOver(false); if (inputWrapRef.current) inputWrapRef.current.style.borderColor = isPlanMode ? 'var(--color-violet)' : 'var(--border)' }}
              placeholder={t(PLACEHOLDER_KEYS[placeholderIdx])}
              aria-label={t('chat.placeholder')}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              rows={1}
              style={{ flex: 1, width: '100%', background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', resize: 'none', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.6, minHeight: 20, maxHeight: 160, overflow: 'auto', padding: '8px 14px 0' }}
            />
            {/* Ghost text autocomplete overlay */}
            <GhostTextOverlay input={input} ghostText={ghostText} />
          </div>
          {/* Separator between compose area and status row */}
          <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, marginBottom: 2 }} />
          {/* Character & word counter */}
          <CharWordCounter input={input} />
          {/* Vim mode indicator */}
          {vimEnabled && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 2 }}>
              <span style={{
                fontSize: 9,
                fontWeight: 700,
                letterSpacing: 0.8,
                padding: '1px 6px',
                borderRadius: 6,
                background: vim.mode === 'normal' ? 'linear-gradient(135deg, rgba(99,102,241,0.88), rgba(139,92,246,0.88))' : 'var(--bg-active)',
                color: vim.mode === 'normal' ? 'rgba(255,255,255,0.95)' : 'var(--text-muted)',
                textTransform: 'uppercase',
                transition: 'background 0.15s ease, color 0.15s ease',
                userSelect: 'none',
              }}>
                {vim.mode === 'normal' ? 'NORMAL' : 'INSERT'}
              </span>
            </div>
          )}
        </div>
        {/* Send / Stop button with progress ring. While a Codex turn runs the
            stop button stays exactly where it was; the send button returns
            beside it with a different meaning (guidance into that turn). */}
        <ChatInputSendButton
          isStreaming={isStreaming}
          inputLength={input.length}
          hasContent={hasContent}
          canSteer={canSteer}
          steerReady={steerReady}
          onSend={handleSend}
          onAbort={onAbort}
        />
      </div>
      {/* Compose status + calculator + history hint */}
      <ChatInputComposeStatus
        input={input}
        typingWpm={typingWpm}
        calcResult={calcResult}
        hasInputHistory={inputHistoryRef.current.length > 0}
        steerHint={canSteer && hasContent}
      />
    </div>
  )
}
