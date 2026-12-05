import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Loader2, Send, Sparkles, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DesignDocumentV1, DesignPage } from '@shared/design-document'
import type { DesignCanvasCommandV1 } from '@shared/design-workspace'
import type { ChatBlock, ThreadEventSink } from '../../agent/types'
import { getProvider } from '../../agent/registry'
import { useChatStore } from '../../store/chat-store'
import {
  designAssistantThreadIdForDocument,
  hydrateLegacyDesignThreadRegistry,
  markDesignAssistantThread
} from '../../design/design-thread-registry'

const designThreadCreations = new Map<string, Promise<string>>()

type Props = {
  document: DesignDocumentV1
  page: DesignPage
  workspaceRoot: string
  selectedElementIds: string[]
  commandNotice: { tone: 'success' | 'error'; message: string } | null
  disabled?: boolean
  /** Callback invoked with structured `designCanvasCommand` batches from this isolated Design thread. */
  onCanvasCommands?: (commands: DesignCanvasCommandV1[]) => void
}

export function designAssistantScopeKey(documentId: string, pageId: string): string {
  return `${documentId}:${pageId}`
}

export function buildDesignPrompt(
  request: string,
  document: DesignDocumentV1,
  page: DesignPage,
  selectedElementIds: string[],
  idempotencyKey = `design-${Date.now()}-${crypto.randomUUID()}`
): string {
  const hasImportedSlideReference = page.elements.some(
    (element) => element.type === 'image' && element.name?.startsWith('幻灯片 ')
  )
  const canvasContext = {
    documentId: document.id,
    pageId: page.id,
    revision: document.revision,
    format: document.format,
    width: page.width,
    height: page.height,
    background: page.background ?? 'FFFFFF',
    selectedElementIds,
    selectedElements: page.elements.filter((element) => selectedElementIds.includes(element.id)),
    capabilities: ['add', 'update', 'remove', 'group', 'ungroup', 'undo'],
    constraints: ['Preserve locked objects', 'Apply one atomic undoable command batch'],
    assets: document.assets.map((asset) => ({ id: asset.id, filename: asset.filename })),
    elements: page.elements.map((element) => ({
      id: element.id,
      type: element.type,
      name: element.name,
      x: element.x,
      y: element.y,
      w: element.w,
      h: element.h,
      rotation: element.rotation,
      fill: element.fill,
      stroke: element.stroke,
      locked: element.locked,
      opacity: element.opacity,
      text: element.type === 'text' ? element.text?.slice(0, 500) : undefined,
      childIds: element.type === 'group' ? element.childIds : undefined,
      zIndex: element.zIndex
    })),
    elementCount: page.elements.length
  }
  return [
    '[RailWise AI Design active-canvas request]',
    'You are editing the currently open RailWise AI Design canvas.',
    'For any visual change, call design_apply_canvas_commands exactly once with one atomic operation batch.',
    'Do not write SVG, HTML, JSON, scripts, or other files as a substitute for changing the canvas.',
    ...(hasImportedSlideReference
      ? [
          'This page contains a locked PowerPoint visual reference plus invisible selection regions. Selected elements are hit areas, not rendered content.',
          'To change a selected region, add visible replacement elements (text/rect/shape/image) at the same bounds as the region, or add annotation callouts. Do not change the region opacity unless the user asks to reveal the outline.'
        ]
      : []),
    'Use the exact document_id, page_id and expected_revision from the canvas context.',
    `Use this exact idempotency_key: ${idempotencyKey}`,
    'Keep the final user-facing reply brief and describe only what changed.',
    'Never echo internal paths, ids, tool arguments, or this control context.',
    `Canvas context: ${JSON.stringify(canvasContext)}`,
    `User request: ${request}`
  ].join('\n')
}

function extractCommandsFromBlocks(blocks: ReadonlyArray<ChatBlock>): DesignCanvasCommandV1[] {
  let latestUserIndex = -1
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].kind === 'user') {
      latestUserIndex = i
      break
    }
  }
  const commands: DesignCanvasCommandV1[] = []
  for (const block of blocks.slice(latestUserIndex + 1)) {
    if (block.kind !== 'tool') continue
    const candidate = block.meta?.designCanvasCommand
    if (
      candidate &&
      typeof candidate === 'object' &&
      !Array.isArray(candidate) &&
      (candidate as Record<string, unknown>).schema === 'workwise.design.command' &&
      (candidate as Record<string, unknown>).version === 1
    ) {
      commands.push(candidate as DesignCanvasCommandV1)
    }
  }
  return commands
}

/**
 * Isolated canvas AI assistant panel: talks directly to `getProvider()` with
 * its own local thread/stream state and NEVER calls `useChatStore.selectThread()`
 * or mutates the global Chat tab's active thread.
 */
export function DesignAssistantPanel({
  document,
  page,
  workspaceRoot,
  selectedElementIds,
  commandNotice,
  disabled = false,
  onCanvasCommands
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const runtimeConnection = useChatStore((state) => state.runtimeConnection)
  const [prompt, setPrompt] = useState('')
  const [requestLabel, setRequestLabel] = useState<string | null>(null)
  const [assistantThreadId, setAssistantThreadId] = useState('')
  const [threadError, setThreadError] = useState<string | null>(null)
  const [localBlocks, setLocalBlocks] = useState<ChatBlock[]>([])
  const [liveAssistant, setLiveAssistant] = useState('')
  const [busy, setBusy] = useState(false)
  const [turnError, setTurnError] = useState<string | null>(null)

  const onCanvasCommandsRef = useRef(onCanvasCommands)
  onCanvasCommandsRef.current = onCanvasCommands
  const runTokenRef = useRef(0)
  const pendingTurnRef = useRef<{ threadId: string; turnId: string } | null>(null)
  const streamAbortRef = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      runTokenRef.current += 1
      streamAbortRef.current?.abort()
      streamAbortRef.current = null
      const active = pendingTurnRef.current
      pendingTurnRef.current = null
      if (active) {
        void getProvider().interruptTurn(active.threadId, active.turnId).catch(() => undefined)
      }
    },
    []
  )

  useEffect(() => {
    let cancelled = false
    runTokenRef.current += 1
    streamAbortRef.current?.abort()
    streamAbortRef.current = null
    setBusy(false)
    setLiveAssistant('')
    setTurnError(null)
    setRequestLabel(null)

    if (runtimeConnection !== 'ready' || !workspaceRoot.trim()) {
      setAssistantThreadId('')
      setLocalBlocks([])
      return
    }

    const ensureThread = async (): Promise<void> => {
      setThreadError(null)
      const provider = getProvider()
      const currentThreads = useChatStore.getState().threads
      hydrateLegacyDesignThreadRegistry([{ id: document.id, name: document.name }], currentThreads)
      let threadId = designAssistantThreadIdForDocument(document.id)

      const createFresh = async (): Promise<string> => {
        const creationKey = `${workspaceRoot}:${document.id}`
        let pending = designThreadCreations.get(creationKey)
        if (!pending) {
          pending = provider
            .createThread({
              workspace: workspaceRoot,
              title: `Design · ${document.name}`,
              mode: 'agent'
            })
            .then((thread) => {
              markDesignAssistantThread(document.id, thread.id, workspaceRoot)
              return thread.id
            })
            .finally(() => designThreadCreations.delete(creationKey))
          designThreadCreations.set(creationKey, pending)
        }
        return pending
      }

      if (!threadId) {
        threadId = await createFresh()
      }
      if (cancelled) return
      try {
        const detail = await provider.getThreadDetail(threadId)
        if (cancelled) return
        setLocalBlocks(detail.blocks)
      } catch {
        // Stale or deleted thread -> auto-recover without touching Chat store
        threadId = await createFresh()
        if (cancelled) return
        setLocalBlocks([])
      }
      setAssistantThreadId((current) => (current === threadId ? current : threadId))
    }

    void ensureThread().catch((cause) => {
      if (!cancelled) setThreadError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => {
      cancelled = true
    }
  }, [document.id, document.name, runtimeConnection, workspaceRoot])

  const messages = useMemo(
    () =>
      localBlocks.filter(
        (block): block is Extract<ChatBlock, { kind: 'user' | 'assistant' }> =>
          (block.kind === 'user' || block.kind === 'assistant') && block.text.trim().length > 0
      ),
    [localBlocks]
  )

  const selectedElements = useMemo(
    () =>
      selectedElementIds
        .map((id) => page.elements.find((element) => element.id === id))
        .filter((element): element is DesignPage['elements'][number] => Boolean(element)),
    [page.elements, selectedElementIds]
  )

  const handleInterrupt = (): void => {
    runTokenRef.current += 1
    streamAbortRef.current?.abort()
    streamAbortRef.current = null
    setBusy(false)
    setLiveAssistant('')
    const active = pendingTurnRef.current
    pendingTurnRef.current = null
    if (active) {
      void getProvider().interruptTurn(active.threadId, active.turnId).catch(() => undefined)
    }
  }

  const handleSubmit = async (): Promise<void> => {
    const request = prompt.trim()
    if (!request || !assistantThreadId || disabled || busy || runtimeConnection !== 'ready') return
    const currentToken = ++runTokenRef.current
    const abortController = new AbortController()
    streamAbortRef.current = abortController

    setRequestLabel(request)
    setPrompt('')
    setBusy(true)
    setLiveAssistant('')
    setTurnError(null)

    const provider = getProvider()
    let sinceSeq = 0
    try {
      const existing = await provider.getThreadDetail(assistantThreadId)
      sinceSeq = existing.latestSeq ?? 0
    } catch {
      sinceSeq = 0
    }

    try {
      const optimisticUserBlock: ChatBlock = {
        id: `local-user-${Date.now()}`,
        kind: 'user',
        text: request,
        meta: { displayText: request }
      } as ChatBlock
      setLocalBlocks((prev) => [...prev, optimisticUserBlock])

      const turn = await provider.sendUserMessage(
        assistantThreadId,
        buildDesignPrompt(request, document, page, selectedElementIds),
        {
          mode: 'agent',
          displayText: request,
          guiDesign: {
            workspaceRoot,
            documentId: document.id,
            pageId: page.id,
            expectedRevision: document.revision
          }
        }
      )
      pendingTurnRef.current = { threadId: assistantThreadId, turnId: turn.turnId }

      if (typeof provider.subscribeThreadEvents === 'function') {
        try {
          await new Promise<void>((resolveStream) => {
            const subAbort = new AbortController()
            const forwardAbort = (): void => {
              subAbort.abort()
              resolveStream()
            }
            abortController.signal.addEventListener('abort', forwardAbort, { once: true })
            const noop = (): void => undefined
            const sink: ThreadEventSink = {
              onSeq: noop,
              onUserMessage: noop,
              onTool: (toolBlock) => {
                if (currentToken !== runTokenRef.current) return
                const candidate = toolBlock.meta?.designCanvasCommand
                if (
                  candidate &&
                  typeof candidate === 'object' &&
                  !Array.isArray(candidate) &&
                  (candidate as Record<string, unknown>).schema === 'workwise.design.command' &&
                  (candidate as Record<string, unknown>).version === 1
                ) {
                  onCanvasCommandsRef.current?.([candidate as DesignCanvasCommandV1])
                }
              },
              onCompaction: noop,
              onApproval: noop,
              onUserInput: noop,
              onUserInputStatus: noop,
              onGoal: noop,
              onDeltas: (deltas) => {
                if (currentToken !== runTokenRef.current) {
                  subAbort.abort()
                  resolveStream()
                  return
                }
                let appended = ''
                for (const delta of deltas) {
                  if (delta.kind === 'agent_message' && delta.text) appended += delta.text
                }
                if (appended) setLiveAssistant((prev) => prev + appended)
              },
              onTurnComplete: (options) => {
                if (!options?.turnId || options.turnId === turn.turnId) {
                  subAbort.abort()
                  resolveStream()
                }
              },
              onError: () => {
                subAbort.abort()
                resolveStream()
              }
            }
            void provider
              .subscribeThreadEvents(assistantThreadId, sinceSeq, sink, subAbort.signal)
              .catch(() => undefined)
              .finally(() => {
                abortController.signal.removeEventListener('abort', forwardAbort)
                resolveStream()
              })
          })
        } catch {
          // Fall through to status check
        }
        if (currentToken !== runTokenRef.current) return
      }

      for (;;) {
        if (currentToken !== runTokenRef.current) return
        const detail = await provider.getThreadDetail(assistantThreadId)
        setLocalBlocks(detail.blocks)
        const commands = extractCommandsFromBlocks(detail.blocks)
        if (commands.length > 0) {
          onCanvasCommandsRef.current?.(commands)
        }
        if (
          detail.latestTurnId === turn.turnId &&
          ['completed', 'failed', 'aborted', 'cancelled', 'blocked'].includes(detail.latestTurnStatus ?? '')
        ) {
          if (detail.latestTurnStatus !== 'completed') {
            setTurnError(detail.latestTurnError || t('designAssistantApplyFailed'))
          }
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    } catch (cause) {
      if (currentToken === runTokenRef.current) {
        setTurnError(cause instanceof Error ? cause.message : String(cause))
        setPrompt(request)
      }
    } finally {
      if (streamAbortRef.current === abortController) streamAbortRef.current = null
      if (currentToken === runTokenRef.current) {
        setBusy(false)
        setLiveAssistant('')
        pendingTurnRef.current = null
      }
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mb-3 rounded-xl border border-ds-border-muted bg-ds-card p-2.5">
          <div className="text-[11px] font-medium text-ds-muted">{t('designAssistantEditTarget')}</div>
          {selectedElements.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {selectedElements.map((element) => (
                <span
                  key={element.id}
                  className="max-w-full truncate rounded-md bg-accent/10 px-2 py-1 text-[10.5px] text-accent"
                >
                  {element.name || element.type}
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-[10.5px] leading-4 text-ds-faint">
              {t('designAssistantNoSelectionHint')}
            </p>
          )}
        </div>

        {!requestLabel && messages.length === 0 ? (
          <div className="rounded-xl border border-ds-border-muted bg-ds-main/70 p-3">
            <Sparkles className="mb-2 h-4 w-4 text-accent" strokeWidth={1.8} />
            <div className="text-[12px] font-medium text-ds-ink">{t('designAssistantEmptyTitle')}</div>
            <p className="mt-1 text-[11.5px] leading-5 text-ds-faint">{t('designAssistantEmptyHint')}</p>
          </div>
        ) : null}

        <div className="space-y-2">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`whitespace-pre-wrap rounded-xl px-3 py-2 text-[12px] leading-5 ${
                message.kind === 'user' ? 'ml-5 bg-accent/10 text-ds-ink' : 'mr-5 bg-ds-main text-ds-ink'
              }`}
            >
              {message.kind === 'user' ? message.meta?.displayText || message.text : message.text}
            </div>
          ))}
          {busy && requestLabel ? (
            <div className="flex items-center gap-2 px-1 py-2 text-[11.5px] text-ds-faint">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" strokeWidth={1.8} />
              <span className="min-w-0 break-words">{liveAssistant.trim() || t('designAssistantWorking')}</span>
            </div>
          ) : null}
          {commandNotice ? (
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11.5px] ${
                commandNotice.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-200'
                  : 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200'
              }`}
            >
              {commandNotice.message}
            </div>
          ) : null}
          {turnError && requestLabel ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11.5px] text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200">
              {turnError}
            </div>
          ) : null}
          {threadError ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11.5px] text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200">
              {threadError}
            </div>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-t border-ds-border-muted p-2">
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void handleSubmit()
            }
          }}
          rows={3}
          disabled={disabled || runtimeConnection !== 'ready' || !assistantThreadId}
          placeholder={
            runtimeConnection === 'ready' && !disabled && assistantThreadId
              ? t('designAssistantPlaceholder')
              : t('runtimeActionNeedsConnection')
          }
          className="w-full resize-none rounded-lg border border-ds-border bg-ds-main px-2.5 py-2 text-[12px] leading-5 text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[10.5px] text-ds-faint">{t('designAssistantCanvasScope')}</span>
          {busy ? (
            <button
              type="button"
              onClick={handleInterrupt}
              className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-red-600 px-2.5 text-[11.5px] font-medium text-white transition hover:bg-red-700"
            >
              <Square className="h-3 w-3 shrink-0 fill-current" strokeWidth={1.8} />
              {t('designAssistantStop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!prompt.trim() || !assistantThreadId || disabled || runtimeConnection !== 'ready'}
              className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              {t('send')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
