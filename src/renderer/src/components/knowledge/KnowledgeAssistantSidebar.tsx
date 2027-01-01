import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import {
  ArrowUpRight,
  BookmarkCheck,
  BookmarkPlus,
  BookOpen,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  X
} from 'lucide-react'
import { useChatStore } from '../../store/chat-store'
import { MessageTimeline } from '../chat/MessageTimeline'
import { shouldSuppressRunawayKeyRepeat, type RunawayRepeatState } from '../chat/use-composer-draft'
import {
  forgetKnowledgeAssistantThread,
  listKnowledgeAssistantThreads,
  readKnowledgeThreadRegistry,
  setActiveKnowledgeThreadId,
  type KnowledgeThreadRecord
} from '../../knowledge/knowledge-thread-registry'

export type KnowledgeQaContext = {
  kind: 'standard' | 'clause' | 'wiki' | 'local'
  title: string
  subtitle?: string
  url?: string
  excerpt?: string
}

type Props = {
  context: KnowledgeQaContext | null
  draft: string
  onDraftChange: (value: string) => void
  onClearContext: () => void
  onClose: () => void
  onOpenInMainChat?: (threadId: string) => void
  onHistoryChange?: () => void
  focusNonce?: number
}

const QA_SIDEBAR_WIDTH_STORAGE_KEY = 'railwise.kb.qaSidebarWidth.v1'
const DEFAULT_QA_WIDTH = 468
const EXPANDED_QA_WIDTH = 680
const MIN_QA_WIDTH = 340

function readStoredQaSidebarWidth(): number {
  try {
    const raw = window.localStorage?.getItem(QA_SIDEBAR_WIDTH_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (Number.isFinite(parsed) && parsed >= MIN_QA_WIDTH && parsed <= 1200) {
      return Math.round(parsed)
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_QA_WIDTH
}

function writeStoredQaSidebarWidth(width: number): void {
  try {
    window.localStorage?.setItem(QA_SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(width)))
  } catch {
    // Ignore storage write errors
  }
}

function formatShortTime(iso: string, zh: boolean): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return zh ? `${mm}/${dd} ${hh}:${mi}` : `${mm}-${dd} ${hh}:${mi}`
}

export function KnowledgeAssistantSidebar({
  context,
  draft,
  onDraftChange,
  onClearContext,
  onClose,
  onOpenInMainChat,
  onHistoryChange,
  focusNonce = 0
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const {
    activeThreadId,
    blocks,
    liveReasoning,
    liveAssistant,
    busy,
    runtimeConnection,
    error,
    createKnowledgeThread,
    promoteKnowledgeThreadToChat,
    selectThread,
    sendMessage,
    interrupt,
    deleteThread,
    probeRuntime,
    openSettings
  } = useChatStore(
    useShallow((s) => ({
      activeThreadId: s.activeThreadId,
      blocks: s.blocks,
      liveReasoning: s.liveReasoning,
      liveAssistant: s.liveAssistant,
      busy: s.busy,
      runtimeConnection: s.runtimeConnection,
      error: s.error,
      createKnowledgeThread: s.createKnowledgeThread,
      promoteKnowledgeThreadToChat: s.promoteKnowledgeThreadToChat,
      selectThread: s.selectThread,
      sendMessage: s.sendMessage,
      interrupt: s.interrupt,
      deleteThread: s.deleteThread,
      probeRuntime: s.probeRuntime,
      openSettings: s.openSettings
    }))
  )

  const [registryVersion, setRegistryVersion] = useState(0)
  const [selectedKbThreadId, setSelectedKbThreadId] = useState<string | null>(() => {
    const reg = readKnowledgeThreadRegistry()
    return reg.activeThreadId
  })
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [promoting, setPromoting] = useState(false)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredQaSidebarWidth())
  const [draggingResize, setDraggingResize] = useState(false)
  const asideRef = useRef<HTMLElement>(null)
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const repeatStateRef = useRef<RunawayRepeatState>({ key: '', count: 0 })
  const historyMenuRef = useRef<HTMLDivElement>(null)
  const timelineScrollRef = useRef<HTMLDivElement>(null)
  const lastFocusNonceRef = useRef<number>(focusNonce)

  const computeMaxQaWidth = useCallback((): number => {
    const parentWidth = asideRef.current?.parentElement?.clientWidth ?? window.innerWidth
    if (!Number.isFinite(parentWidth) || parentWidth <= 0) return 760
    return Math.max(440, Math.min(980, Math.floor(parentWidth * 0.72)))
  }, [])

  const applyClampedWidth = useCallback((next: number): void => {
    const maxWidth = computeMaxQaWidth()
    const clamped = Math.max(MIN_QA_WIDTH, Math.min(maxWidth, Math.round(next)))
    setSidebarWidth(clamped)
    writeStoredQaSidebarWidth(clamped)
  }, [computeMaxQaWidth])

  useEffect(() => {
    const onWindowResize = (): void => {
      const maxWidth = computeMaxQaWidth()
      setSidebarWidth((prev) => (prev > maxWidth ? maxWidth : prev))
    }
    window.addEventListener('resize', onWindowResize)
    return () => window.removeEventListener('resize', onWindowResize)
  }, [computeMaxQaWidth])

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragStartRef.current = { startX: event.clientX, startWidth: sidebarWidth }
    setDraggingResize(true)
  }

  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current) return
    const delta = dragStartRef.current.startX - event.clientX
    applyClampedWidth(dragStartRef.current.startWidth + delta)
  }

  const handleResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current) return
    dragStartRef.current = null
    setDraggingResize(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const isExpanded = sidebarWidth >= EXPANDED_QA_WIDTH - 40
  const handleToggleExpandWidth = (): void => {
    if (isExpanded) {
      applyClampedWidth(DEFAULT_QA_WIDTH)
    } else {
      applyClampedWidth(Math.min(EXPANDED_QA_WIDTH, computeMaxQaWidth()))
    }
  }

  const savedThreads = useMemo<KnowledgeThreadRecord[]>(() => {
    void registryVersion
    return listKnowledgeAssistantThreads(readKnowledgeThreadRegistry())
  }, [registryVersion])

  const activeRecord = useMemo(
    () => (selectedKbThreadId ? savedThreads.find((r) => r.threadId === selectedKbThreadId) ?? null : null),
    [savedThreads, selectedKbThreadId]
  )

  const showingActiveKbThread = Boolean(selectedKbThreadId && activeThreadId === selectedKbThreadId)
  const visibleBlocks = showingActiveKbThread ? blocks : []
  const visibleLiveReasoning = showingActiveKbThread ? liveReasoning : ''
  const visibleLiveAssistant = showingActiveKbThread ? liveAssistant : ''
  const hasTimeline =
    visibleBlocks.length > 0 || visibleLiveReasoning.trim().length > 0 || visibleLiveAssistant.trim().length > 0

  // Focus input when opened or triggered by clicking Ask on a card/doc.
  // If the user clicked Ask on a DIFFERENT standard/doc than the currently active KB session,
  // start a clean temporary Q&A session automatically (previous session stays safely saved in history).
  useEffect(() => {
    if (focusNonce > 0 && focusNonce !== lastFocusNonceRef.current) {
      lastFocusNonceRef.current = focusNonce
      if (context && selectedKbThreadId && activeRecord?.sourceTitle && activeRecord.sourceTitle !== context.title) {
        setSelectedKbThreadId(null)
        setActiveKnowledgeThreadId(null)
        setRegistryVersion((v) => v + 1)
      }
    }
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus()
    }, 40)
    return () => window.clearTimeout(timer)
  }, [activeRecord?.sourceTitle, context, focusNonce, selectedKbThreadId])

  // Keep selected KB thread loaded in store when reopening sidebar with an existing session
  useEffect(() => {
    if (!selectedKbThreadId || runtimeConnection !== 'ready') return
    if (activeThreadId !== selectedKbThreadId) {
      void selectThread(selectedKbThreadId)
    }
  }, [activeThreadId, runtimeConnection, selectThread, selectedKbThreadId])

  // Close history dropdown on outside click or Escape
  useEffect(() => {
    if (!historyOpen) return
    const onMouseDown = (event: MouseEvent): void => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(event.target as Node)) {
        setHistoryOpen(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setHistoryOpen(false)
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [historyOpen])

  // Auto-scroll timeline to latest reply while streaming
  useEffect(() => {
    const el = timelineScrollRef.current
    if (!el || !hasTimeline) return
    el.scrollTop = el.scrollHeight
  }, [hasTimeline, visibleBlocks.length, visibleLiveAssistant.length])

  const flashNotice = (msg: string): void => {
    setStatusNotice(msg)
    window.setTimeout(() => setStatusNotice((cur) => (cur === msg ? null : cur)), 3_000)
  }

  const handleStartFreshSession = (): void => {
    setSelectedKbThreadId(null)
    setActiveKnowledgeThreadId(null)
    setHistoryOpen(false)
    setRegistryVersion((v) => v + 1)
    textareaRef.current?.focus()
  }

  const handleSelectHistory = async (record: KnowledgeThreadRecord): Promise<void> => {
    setHistoryOpen(false)
    setSelectedKbThreadId(record.threadId)
    setActiveKnowledgeThreadId(record.threadId)
    setRegistryVersion((v) => v + 1)
    if (runtimeConnection === 'ready') {
      await selectThread(record.threadId)
    }
  }

  const handleDeleteHistory = async (record: KnowledgeThreadRecord): Promise<void> => {
    forgetKnowledgeAssistantThread(record.threadId)
    setRegistryVersion((v) => v + 1)
    onHistoryChange?.()
    if (selectedKbThreadId === record.threadId) {
      const remaining = listKnowledgeAssistantThreads(readKnowledgeThreadRegistry())
      const nextId = remaining[0]?.threadId ?? null
      setSelectedKbThreadId(nextId)
      if (nextId && runtimeConnection === 'ready') {
        await selectThread(nextId)
      }
    }
    if (runtimeConnection === 'ready') {
      await deleteThread(record.threadId).catch(() => undefined)
    }
  }

  const handlePromote = async (): Promise<void> => {
    if (!selectedKbThreadId || promoting) return
    setPromoting(true)
    try {
      await promoteKnowledgeThreadToChat(selectedKbThreadId)
      setRegistryVersion((v) => v + 1)
      onHistoryChange?.()
      flashNotice(zh ? '已转存到主「对话」会话列表，随时可继续协作。' : 'Saved to main Chat session list.')
    } finally {
      setPromoting(false)
    }
  }

  const submitText = async (rawText: string): Promise<void> => {
    const trimmed = rawText.trim()
    if (!trimmed || sending || busy) return
    if (runtimeConnection !== 'ready') {
      flashNotice(zh ? '本地服务尚未就绪，请先检查设置或模型配置。' : 'Local runtime is offline; check Settings.')
      return
    }
    setSending(true)
    try {
      let targetThreadId = selectedKbThreadId
      // Start a dedicated KB session when there is none yet
      if (!targetThreadId) {
        const topicTitle = context?.title || trimmed.slice(0, 28)
        targetThreadId = await createKnowledgeThread(topicTitle, {
          sourceTitle: context?.title,
          sourceUrl: context?.url
        })
        if (!targetThreadId) return
        setSelectedKbThreadId(targetThreadId)
        setRegistryVersion((v) => v + 1)
        onHistoryChange?.()
      } else if (activeThreadId !== targetThreadId) {
        await selectThread(targetThreadId)
      }
      onDraftChange('')
      await sendMessage(trimmed)
      setRegistryVersion((v) => v + 1)
      onHistoryChange?.()
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!event.nativeEvent.isComposing && shouldSuppressRunawayKeyRepeat(repeatStateRef.current, event)) {
      event.preventDefault()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submitText(draft)
    }
  }

  const quickPrompts = context
    ? (zh
        ? [
            `请提炼「${context.title}」中的核心控制指标与强制性条文要求。`,
            `请整理「${context.title}」可直接写入专项监测方案“编制依据”的标准引用格式。`,
            `针对「${context.title}」，实际工程实施中最容易踩坑的核查要点有哪些？`
          ]
        : [
            `Summarize key tolerances and mandatory clauses in ${context.title}.`,
            `Format a formal engineering basis citation for ${context.title}.`,
            `List critical field QA checks related to ${context.title}.`
          ])
    : (zh
        ? [
            '对比深基坑一级与二级支护结构抗隆起安全系数要求。',
            '帮我核查 GB 50026-2007 和 JGJ 120-99 的现行替代标准。',
            '地铁保护区第三方监测方案通常需要引用哪几部核心国标和地标？'
          ]
        : [
            'Compare foundation pit heave safety factors for Grade 1 vs Grade 2.',
            'Check current replacements for GB 50026-2007 and JGJ 120-99.',
            'Which core Chinese standards govern metro protection zone monitoring?'
          ])

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={zh ? '拖动调整知识问答侧栏宽度' : 'Drag to resize Knowledge Q&A sidebar'}
        aria-valuemin={MIN_QA_WIDTH}
        aria-valuemax={980}
        aria-valuenow={Math.round(sidebarWidth)}
        tabIndex={0}
        data-testid="kb-qa-resize-handle"
        title={zh ? '左右拖动调整宽度（双击还原默认）' : 'Drag to resize (double-click to reset)'}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onDoubleClick={() => applyClampedWidth(DEFAULT_QA_WIDTH)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            applyClampedWidth(sidebarWidth + 28)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            applyClampedWidth(sidebarWidth - 28)
          } else if (event.key === 'Home') {
            event.preventDefault()
            applyClampedWidth(DEFAULT_QA_WIDTH)
          }
        }}
        className={`ds-no-drag group/splitter relative z-20 flex w-[6px] shrink-0 cursor-col-resize select-none items-center justify-center border-l border-ds-border-muted bg-transparent transition-colors hover:bg-accent/15 focus-visible:bg-accent/20 ${
          draggingResize ? 'bg-accent/25' : ''
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-10 w-[3px] rounded-full transition-colors ${
            draggingResize
              ? 'bg-accent'
              : 'bg-ds-border group-hover/splitter:bg-accent/80'
          }`}
        />
      </div>

      <aside
        ref={asideRef}
        data-testid="knowledge-assistant-sidebar"
        aria-label={zh ? '知识库临时问答侧栏' : 'Knowledge Q&A sidebar'}
        style={{ width: `${sidebarWidth}px` }}
        className="ds-no-drag flex h-full min-h-0 min-w-[300px] max-w-[75%] shrink-0 flex-col bg-ds-card text-ds-ink"
      >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span className="shrink-0 whitespace-nowrap text-[13px] font-semibold text-ds-ink">
            {zh ? '知识问答' : 'Knowledge Q&A'}
          </span>
          <span
            data-testid="kb-qa-scope-badge"
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
              activeRecord?.promotedToChat
                ? 'bg-emerald-600/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                : 'bg-ds-subtle text-ds-muted'
            }`}
          >
            {activeRecord?.promotedToChat
              ? (zh ? '已存主对话' : 'Saved in Chat')
              : (zh ? '自动保存' : 'Auto-saved')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <div ref={historyMenuRef} className="relative">
            <button
              type="button"
              data-testid="kb-qa-history-btn"
              onClick={() => setHistoryOpen((prev) => !prev)}
              aria-expanded={historyOpen}
              aria-label={zh ? '知识库历史问答' : 'Knowledge Q&A history'}
              title={zh ? '历史问答' : 'Q&A history'}
              className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition ${
                historyOpen ? 'bg-accent/12 text-accent' : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
              }`}
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              {savedThreads.length > 0 ? <span className="tabular-nums">{savedThreads.length}</span> : null}
            </button>
            {historyOpen ? (
              <div
                data-testid="kb-qa-history-menu"
                className="ds-no-drag absolute right-0 top-full z-40 mt-1.5 w-[290px] overflow-hidden rounded-xl border border-ds-border bg-ds-card shadow-xl"
              >
                <div className="flex items-center justify-between border-b border-ds-border-muted px-3 py-2">
                  <span className="text-[11.5px] font-semibold text-ds-ink">
                    {zh ? '已保存的知识问答' : 'Saved Knowledge Q&A'}
                  </span>
                  <button
                    type="button"
                    onClick={handleStartFreshSession}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    {zh ? '新问答' : 'New'}
                  </button>
                </div>
                <div className="max-h-[280px] overflow-y-auto overscroll-contain p-1.5">
                  {savedThreads.length === 0 ? (
                    <div className="px-2.5 py-4 text-center text-[11.5px] text-ds-muted">
                      {zh ? '暂无历史问答，发起提问后会自动保存在此。' : 'No saved Q&A sessions yet.'}
                    </div>
                  ) : (
                    savedThreads.map((rec) => {
                      const active = rec.threadId === selectedKbThreadId
                      return (
                        <div
                          key={rec.threadId}
                          className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
                            active ? 'bg-accent/12 text-accent' : 'text-ds-ink hover:bg-ds-hover'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => void handleSelectHistory(rec)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate text-[12px] font-medium">{rec.title}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-ds-faint">
                              <span>{formatShortTime(rec.updatedAt, zh)}</span>
                              {rec.promotedToChat ? (
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  · {zh ? '已转存主对话' : 'In Chat'}
                                </span>
                              ) : null}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteHistory(rec)}
                            aria-label={zh ? `删除 ${rec.title}` : `Delete ${rec.title}`}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ds-faint opacity-0 transition hover:bg-rose-500/12 hover:text-rose-600 group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="kb-qa-new-btn"
            onClick={handleStartFreshSession}
            aria-label={zh ? '新建临时知识问答' : 'New temporary Q&A'}
            title={zh ? '新建临时问答' : 'New Q&A'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {selectedKbThreadId ? (
            activeRecord?.promotedToChat && onOpenInMainChat ? (
              <button
                type="button"
                data-testid="kb-qa-open-main-chat-btn"
                onClick={() => onOpenInMainChat(selectedKbThreadId)}
                title={zh ? '在主对话中打开' : 'Open in main Chat'}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-500/18 dark:text-emerald-300"
              >
                <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{zh ? '去主对话' : 'Chat'}</span>
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="kb-qa-promote-btn"
                disabled={promoting}
                onClick={() => void handlePromote()}
                title={zh ? '将本次知识问答转存到主「对话」列表' : 'Save this Q&A to main Chat list'}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                <BookmarkPlus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>{zh ? '存至主对话' : 'Save to Chat'}</span>
              </button>
            )
          ) : null}

          <button
            type="button"
            data-testid="kb-qa-expand-btn"
            onClick={handleToggleExpandWidth}
            aria-label={isExpanded ? (zh ? '还原侧栏宽度' : 'Restore sidebar width') : (zh ? '加宽侧栏便于阅读' : 'Expand sidebar width')}
            title={isExpanded ? (zh ? '还原默认宽度' : 'Restore width') : (zh ? '加宽侧栏阅读' : 'Widen sidebar')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          >
            {isExpanded ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>

          <button
            type="button"
            data-testid="kb-qa-close-btn"
            onClick={onClose}
            aria-label={zh ? '收起知识问答侧栏' : 'Close Knowledge Q&A sidebar'}
            title={zh ? '收起侧栏' : 'Collapse sidebar'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          >
            <PanelRightClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {context ? (
        <div
          data-testid="kb-qa-context-banner"
          className="flex shrink-0 items-start justify-between gap-2 border-b border-ds-border-muted bg-accent/[0.06] px-3.5 py-2 text-[11.5px]"
        >
          <div className="flex min-w-0 items-start gap-2">
            <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0">
              <div className="truncate font-medium text-ds-ink">{context.title}</div>
              {context.subtitle ? (
                <div className="truncate text-[10.5px] text-ds-muted">{context.subtitle}</div>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClearContext}
            aria-label={zh ? '移除关联资料' : 'Detach reference'}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {statusNotice ? (
        <div
          role="status"
          className="shrink-0 border-b border-emerald-500/25 bg-emerald-500/10 px-3.5 py-1.5 text-[11.5px] text-emerald-800 dark:text-emerald-200"
        >
          {statusNotice}
        </div>
      ) : null}

      {hasTimeline ? (
        <div
          ref={timelineScrollRef}
          data-testid="kb-qa-messages-scroll"
          className="ds-no-drag flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <MessageTimeline
            viewMode="concise"
            blocks={visibleBlocks}
            liveReasoning={visibleLiveReasoning}
            live={visibleLiveAssistant}
            activeThreadId={selectedKbThreadId}
            runtimeConnection={runtimeConnection}
            runtimeError={showingActiveKbThread ? error : null}
            onRetryConnection={() => void probeRuntime('user')}
            onOpenSettings={() => openSettings('providers')}
            onSelectSuggestion={(prompt) => {
              onDraftChange(prompt)
              textareaRef.current?.focus()
            }}
            onRequestCitationFix={(prompt) => void submitText(prompt)}
          />
        </div>
      ) : (
        <div
          ref={timelineScrollRef}
          data-testid="kb-qa-messages-scroll"
          className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3.5"
        >
          <div className="flex flex-col gap-3">
            <div className="rounded-xl border border-ds-border-muted bg-ds-subtle/60 p-3.5 text-[12px] leading-5 text-ds-muted">
              <div className="font-medium text-ds-ink">
                {zh ? '独立知识库问答（不打乱主会话列表）' : 'Isolated Knowledge Q&A'}
              </div>
              <p className="mt-1">
                {zh
                  ? '直接围绕当前规范或百科资料连续追问，记录自动保存在右上角「历史问答」中；如有需要可一键转存到主对话。'
                  : 'Ask follow-ups right beside your standards and Wiki docs. Sessions auto-save here without cluttering main Chat.'}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="px-0.5 text-[11px] font-medium text-ds-faint">
                {zh ? '推荐提问' : 'Suggested questions'}
              </div>
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    onDraftChange(prompt)
                    textareaRef.current?.focus()
                  }}
                  className="rounded-xl border border-ds-border-muted bg-ds-main px-3 py-2 text-left text-[12px] leading-5 text-ds-ink transition hover:border-accent/40 hover:bg-ds-hover"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
          {error && showingActiveKbThread ? (
            <div className="mt-2 rounded-lg border border-rose-300/70 bg-rose-50/80 px-3 py-2 text-[11.5px] text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-200">
              {error}
            </div>
          ) : null}
        </div>
      )}

      <div className="ds-no-drag shrink-0 border-t border-ds-border-muted bg-ds-card p-3">
        {runtimeConnection !== 'ready' ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-50/70 px-2.5 py-1.5 text-[11.5px] text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <span>{zh ? '请先配置模型 API Key 后发起提问' : 'Configure an AI model key to ask questions'}</span>
            <button
              type="button"
              onClick={() => openSettings('providers')}
              className="shrink-0 font-medium text-accent hover:underline"
            >
              {zh ? '去配置' : 'Settings'}
            </button>
          </div>
        ) : null}
        <div className="flex flex-col rounded-xl border border-ds-border bg-ds-main transition focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
          <textarea
            ref={textareaRef}
            data-testid="kb-qa-input"
            rows={3}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onKeyUp={() => {
              repeatStateRef.current.key = ''
              repeatStateRef.current.count = 0
            }}
            onBlur={() => {
              repeatStateRef.current.key = ''
              repeatStateRef.current.count = 0
            }}
            placeholder={
              zh
                ? '围绕当前资料提问（Enter 发送，Shift+Enter 换行）…'
                : 'Ask about this standard or document (Enter to send)…'
            }
            className="ds-no-drag max-h-36 min-h-[68px] w-full resize-none bg-transparent px-3 pt-2.5 text-[12.5px] leading-5 text-ds-ink outline-none placeholder:text-ds-faint"
          />
          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
            <span className="truncate text-[10.5px] text-ds-faint">
              {selectedKbThreadId
                ? (zh ? '当前问答已自动保存于知识库' : 'Auto-saved in Knowledge history')
                : (zh ? '发送后自动创建独立临时问答' : 'Creates an isolated Q&A on send')}
            </span>
            {busy && showingActiveKbThread ? (
              <button
                type="button"
                onClick={() => void interrupt()}
                aria-label={zh ? '停止生成' : 'Stop generating'}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[11.5px] font-medium text-white transition hover:brightness-105"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                <span>{zh ? '停止' : 'Stop'}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="kb-qa-send-btn"
                disabled={!draft.trim() || sending || runtimeConnection !== 'ready'}
                onClick={() => void submitText(draft)}
                aria-label={zh ? '发送知识库提问' : 'Send knowledge question'}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:brightness-105 disabled:opacity-45"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{zh ? '发送' : 'Send'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
    </>
  )
}
