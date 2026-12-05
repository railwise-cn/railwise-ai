import { useEffect, useRef, useState, type ReactElement } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { PptxElement } from 'pptx-vanilla-viewer'
import { getProvider } from '../../agent/registry'
import type { ThreadEventSink } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { designAssistantThreadIdForDocument, markDesignAssistantThread } from '../../design/design-thread-registry'
import type { NativePptxProposal, NativePptxSnapshot } from './native-pptx-model'
import {
  extractStructuredPptxProposalJson,
  nativeElementEntries,
  nativePptxPrompt,
  parseNativePptxProposal
} from './native-pptx-model'

type Props = {
  documentId: string
  documentName: string
  workspaceRoot: string
  getSnapshot: () => Promise<NativePptxSnapshot>
  applyProposal: (proposal: NativePptxProposal) => Promise<void>
  onClose: () => void
}

function summarizePatchDiff(
  element: PptxElement | undefined,
  patch: Record<string, unknown>,
  t: TFunction<'common'>
): string[] {
  const lines: string[] = []
  if (typeof patch.text === 'string') {
    const before = element && 'text' in element && typeof element.text === 'string' ? element.text.trim() : ''
    const after = patch.text.trim()
    if (before !== after) {
      const clip = (s: string) =>
        s.length > 36 ? `${s.slice(0, 35)}…` : s || t('designPptxAiEmptyValue')
      lines.push(`${t('designPptxAiDiffText')}: "${clip(before)}" → "${clip(after)}"`)
    }
  }
  const geomKeys = ['x', 'y', 'width', 'height', 'rotation'] as const
  const geomChanges = geomKeys
    .filter((k) => typeof patch[k] === 'number')
    .map((k) => `${k}=${Math.round(patch[k] as number)}`)
  if (geomChanges.length > 0) {
    lines.push(`${t('designPptxAiDiffBounds')}: ${geomChanges.join(', ')}`)
  }
  if (patch.textStyle && typeof patch.textStyle === 'object') {
    const style = patch.textStyle as Record<string, unknown>
    const styleParts = Object.entries(style)
      .filter(([k]) => ['color', 'fontSize', 'fontFamily', 'bold', 'italic', 'align'].includes(k))
      .map(([k, v]) => `${k}:${String(v)}`)
    if (styleParts.length > 0) lines.push(`${t('designPptxAiDiffTypography')}: ${styleParts.join(', ')}`)
  }
  if (patch.shapeStyle && typeof patch.shapeStyle === 'object') {
    const shape = patch.shapeStyle as Record<string, unknown>
    const shapeParts = Object.entries(shape)
      .filter(([k]) => ['fillColor', 'strokeColor', 'strokeWidth', 'cornerRadius'].includes(k))
      .map(([k, v]) => `${k}:${String(v)}`)
    if (shapeParts.length > 0) lines.push(`${t('designPptxAiDiffShape')}: ${shapeParts.join(', ')}`)
  }
  if (typeof patch.opacity === 'number') {
    lines.push(`${t('designPptxAiDiffOpacity')}: ${Math.round(patch.opacity * 100)}%`)
  }
  if ('tableData' in patch) lines.push(t('designPptxAiDiffTable'))
  if ('chartData' in patch) lines.push(t('designPptxAiDiffChart'))
  if (lines.length === 0) {
    lines.push(Object.keys(patch).join(', '))
  }
  return lines
}

/** Uses the document's isolated assistant thread with structured `pptx_propose_operations` tool protocol. */
export function NativePptxAssistant({
  documentId,
  documentName,
  workspaceRoot,
  getSnapshot,
  applyProposal,
  onClose
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const [request, setRequest] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamStatus, setStreamStatus] = useState('')
  const [proposal, setProposal] = useState<NativePptxProposal | null>(null)
  const [notice, setNotice] = useState('')
  const [history, setHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([])
  const token = useRef(0)
  const pending = useRef<{ threadId: string; turnId: string } | null>(null)
  const streamAbortRef = useRef<AbortController | null>(null)
  const runtimeReady = useChatStore((state) => state.runtimeConnection === 'ready')

  useEffect(
    () => () => {
      token.current += 1
      streamAbortRef.current?.abort()
      streamAbortRef.current = null
      const turn = pending.current
      if (turn) void getProvider().interruptTurn(turn.threadId, turn.turnId).catch(() => undefined)
    },
    []
  )

  const generate = async (): Promise<void> => {
    if (!request.trim() || busy) return
    const currentToken = ++token.current
    const requestText = request.trim()
    setBusy(true)
    setStreamStatus(t('designPptxAiReadingContext'))
    setProposal(null)
    setNotice('')
    const abortController = new AbortController()
    streamAbortRef.current = abortController
    try {
      const snapshot = await getSnapshot()
      const provider = getProvider()
      let threadId = designAssistantThreadIdForDocument(documentId)
      let sinceSeq = 0
      const createFreshThread = async (): Promise<string> => {
        const thread = await provider.createThread({
          workspace: workspaceRoot,
          title: `Design · ${documentName}`,
          mode: 'agent'
        })
        markDesignAssistantThread(documentId, thread.id, workspaceRoot)
        return thread.id
      }
      if (!threadId) {
        threadId = await createFreshThread()
      } else {
        try {
          const existing = await provider.getThreadDetail(threadId)
          if (['running', 'queued', 'pending'].includes(existing.latestTurnStatus ?? '')) {
            throw new Error(t('designPptxAiBusyOtherRequest'))
          }
          sinceSeq = existing.latestSeq ?? 0
        } catch (detailError) {
          const msg = detailError instanceof Error ? detailError.message : String(detailError)
          if (msg === t('designPptxAiBusyOtherRequest')) throw detailError
          threadId = await createFreshThread()
          sinceSeq = 0
        }
      }
      const attachments: string[] = []
      if (snapshot.preview && provider.uploadAttachment) {
        const uploaded = await provider.uploadAttachment({
          name: `slide-${snapshot.slideIndex + 1}.png`,
          mimeType: 'image/png',
          dataBase64: snapshot.preview.split(',')[1],
          threadId,
          workspace: workspaceRoot
        })
        attachments.push(uploaded.id)
      }
      if (currentToken !== token.current) return
      setStreamStatus(t('designPptxAiAnalyzing'))
      const turn = await provider.sendUserMessage(threadId, nativePptxPrompt(requestText, snapshot), {
        mode: 'agent',
        displayText: requestText,
        attachmentIds: attachments,
        guiPptx: {
          workspaceRoot,
          documentId,
          slideId: snapshot.slideId,
          slideIndex: snapshot.slideIndex,
          revision: snapshot.revision
        }
      })
      pending.current = { threadId, turnId: turn.turnId }
      setHistory((items) => [...items, { role: 'user', text: requestText }])

      if (typeof provider.subscribeThreadEvents === 'function') {
        let streamedChars = 0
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
                if (currentToken !== token.current) return
                if (toolBlock.meta?.pptxProposal) {
                  setStreamStatus(t('designPptxAiToolPrepared'))
                }
              },
              onCompaction: noop,
              onApproval: noop,
              onUserInput: noop,
              onUserInputStatus: noop,
              onGoal: noop,
              onDeltas: (deltas) => {
                if (currentToken !== token.current) {
                  subAbort.abort()
                  resolveStream()
                  return
                }
                for (const delta of deltas) {
                  if (delta.kind === 'agent_message' && delta.text) {
                    streamedChars += delta.text.length
                  }
                }
                if (streamedChars > 0) {
                  setStreamStatus(t('designPptxAiDraftingChars', { count: streamedChars }))
                }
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
              .subscribeThreadEvents(threadId, sinceSeq, sink, subAbort.signal)
              .catch(() => undefined)
              .finally(() => {
                abortController.signal.removeEventListener('abort', forwardAbort)
                resolveStream()
              })
          })
        } catch {
          // Fall through to status check / fallback polling
        }
        if (currentToken !== token.current) return
      }

      for (;;) {
        if (currentToken !== token.current) return
        const detail = await provider.getThreadDetail(threadId)
        if (
          detail.latestTurnId === turn.turnId &&
          ['completed', 'failed', 'aborted', 'cancelled', 'blocked'].includes(detail.latestTurnStatus ?? '')
        ) {
          if (detail.latestTurnStatus !== 'completed') {
            throw new Error(detail.latestTurnError || t('designPptxAiRequestIncomplete'))
          }
          const userIndex = detail.blocks.map((block) => block.kind).lastIndexOf('user')
          const turnBlocks = detail.blocks.slice(userIndex + 1)
          const structuredJson = extractStructuredPptxProposalJson(
            turnBlocks as ReadonlyArray<{ kind: string; meta?: Record<string, unknown> }>,
            snapshot
          )
          const reply = turnBlocks
            .filter((block) => block.kind === 'assistant')
            .map((block) => ('text' in block ? block.text : ''))
            .join('\n')
          const next = parseNativePptxProposal(structuredJson ?? reply, snapshot)
          setProposal(next)
          setHistory((items) => [...items, { role: 'assistant', text: next.summary }])
          setRequest('')
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    } catch (error) {
      if (currentToken === token.current) setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      if (streamAbortRef.current === abortController) streamAbortRef.current = null
      if (currentToken === token.current) {
        setBusy(false)
        setStreamStatus('')
        pending.current = null
      }
    }
  }

  const cancel = (): void => {
    token.current += 1
    streamAbortRef.current?.abort()
    streamAbortRef.current = null
    setBusy(false)
    setStreamStatus('')
    const turn = pending.current
    pending.current = null
    if (turn) {
      void getProvider()
        .interruptTurn(turn.threadId, turn.turnId)
        .catch((error: unknown) => setNotice(String(error)))
    }
  }

  const proposalElementsById = proposal
    ? new Map(nativeElementEntries(proposal.snapshot.slide.elements).map((entry) => [entry.element.id, entry.element]))
    : null
  const totalChanges = proposal
    ? proposal.updates.length +
      (proposal.additions?.length ?? 0) +
      (proposal.deletions?.length ?? 0) +
      (proposal.slideOps?.length ?? 0)
    : 0

  return (
    <aside
      className="pptx-assistant-drawer absolute inset-y-0 right-0 z-30 flex w-80 max-w-full flex-col border-l border-ds-border-muted bg-ds-card shadow-xl"
      aria-label={t('designPptxAiAriaLabel')}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted px-3 py-2 text-sm font-medium text-ds-ink">
        <span className="min-w-0 truncate">{t('designPptxAiTitle')}</span>
        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          aria-label={t('designPptxAiClose')}
        >
          <X className="h-4 w-4 shrink-0" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs leading-5">
        <p className="text-ds-muted">{t('designPptxAiIntro')}</p>
        {history.map((item, index) => (
          <p
            key={index}
            className={`whitespace-pre-wrap rounded-lg p-2 text-ds-ink ${
              item.role === 'user' ? 'bg-accent/10' : 'bg-ds-main'
            }`}
          >
            {item.text}
          </p>
        ))}
        {busy && streamStatus ? (
          <div className="rounded-lg border border-ds-border bg-ds-main px-2.5 py-2 text-[11.5px] text-ds-muted">
            {streamStatus}
          </div>
        ) : null}
        {proposal ? (
          <div
            className="space-y-2 rounded-xl border border-accent/35 bg-accent/5 p-3"
            data-testid="pptx-ai-proposal"
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <strong className="min-w-0 truncate text-ds-ink">{t('designPptxAiPreviewTitle')}</strong>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                {t('designPptxAiPreviewBadge', {
                  slide: proposal.snapshot.slideIndex + 1,
                  count: totalChanges
                })}
              </span>
            </div>
            <p className="text-ds-ink">{proposal.summary}</p>
            {proposal.updates.length > 0 ? (
              <ul className="space-y-1.5">
                {proposal.updates.map((update, index) => {
                  const target = proposalElementsById?.get(update.elementId)
                  const diffs = summarizePatchDiff(target, update.patch as Record<string, unknown>, t)
                  return (
                    <li
                      key={index}
                      className="rounded-lg border border-ds-border/80 bg-ds-card px-2 py-1.5"
                    >
                      <div className="font-medium text-ds-ink">{target?.name || update.elementId}</div>
                      <div className="mt-0.5 space-y-0.5 text-[11px] text-ds-muted">
                        {diffs.map((line, i) => (
                          <div key={i} className="break-words">
                            {line}
                          </div>
                        ))}
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : null}
            {proposal.additions && proposal.additions.length > 0 ? (
              <div className="rounded-lg border border-emerald-300/70 bg-emerald-50/70 px-2 py-1.5 text-[11px] text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200">
                <div className="font-medium">
                  {t('designPptxAiAddSummary', { count: proposal.additions.length })}
                </div>
                {proposal.additions.map((el, i) => (
                  <div key={i} className="truncate">
                    · {String(el.name || el.type)}
                    {typeof el.text === 'string' && el.text ? `: ${el.text.slice(0, 32)}` : ''}
                  </div>
                ))}
              </div>
            ) : null}
            {proposal.deletions && proposal.deletions.length > 0 ? (
              <div className="rounded-lg border border-red-300/70 bg-red-50/70 px-2 py-1.5 text-[11px] text-red-900 dark:border-red-800/70 dark:bg-red-950/30 dark:text-red-200">
                <div className="font-medium">
                  {t('designPptxAiDeleteSummary', { count: proposal.deletions.length })}
                </div>
                {proposal.deletions.map((id) => (
                  <div key={id} className="truncate">
                    · {proposalElementsById?.get(id)?.name || id}
                  </div>
                ))}
              </div>
            ) : null}
            {proposal.slideOps && proposal.slideOps.length > 0 ? (
              <div className="rounded-lg border border-ds-border bg-ds-main px-2 py-1.5 text-[11px] text-ds-muted">
                <div className="font-medium text-ds-ink">
                  {t('designPptxAiSlideOpsSummary', { count: proposal.slideOps.length })}
                </div>
                {proposal.slideOps.map((op, i) => (
                  <div key={i}>
                    ·{' '}
                    {op.kind === 'add'
                      ? t('designPptxAiSlideOpAdd', {
                          slide: (op.afterIndex ?? proposal.snapshot.slideIndex) + 1
                        })
                      : op.kind === 'delete'
                        ? t('designPptxAiSlideOpDelete', { slide: op.index + 1 })
                        : t('designPptxAiSlideOpMove', { from: op.from + 1, to: op.to + 1 })}
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex gap-2 pt-0.5">
              <button
                type="button"
                className="min-h-8 min-w-0 flex-1 whitespace-nowrap rounded-lg bg-accent px-3 font-medium text-white hover:bg-accent/90"
                onClick={() => {
                  void applyProposal(proposal)
                    .then(() => {
                      setProposal(null)
                      setNotice(t('designPptxAiApplied'))
                    })
                    .catch((error: unknown) => setNotice(String(error)))
                }}
              >
                {t('designPptxAiApply')}
              </button>
              <button
                type="button"
                className="min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-ds-border px-3 text-ds-ink hover:bg-ds-hover"
                onClick={() => setProposal(null)}
              >
                {t('designPptxAiDiscard')}
              </button>
            </div>
          </div>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/40 dark:text-amber-200"
          >
            {notice}
          </p>
        ) : null}
      </div>
      <div className="shrink-0 space-y-2 border-t border-ds-border p-3">
        <textarea
          value={request}
          onChange={(event) => setRequest(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !busy && runtimeReady && request.trim()) {
              event.preventDefault()
              void generate()
            }
          }}
          className="min-h-24 w-full resize-y rounded-lg border border-ds-border bg-ds-main p-2 text-sm text-ds-ink outline-none focus:border-accent"
          aria-label={t('designPptxAiInputLabel')}
          placeholder={t('designPptxAiInputPlaceholder')}
          disabled={busy}
        />
        <button
          type="button"
          className="min-h-9 w-full whitespace-nowrap rounded-lg bg-accent px-3 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
          disabled={!busy && (!runtimeReady || !request.trim())}
          onClick={() => (busy ? cancel() : void generate())}
        >
          {busy ? t('designPptxAiStop') : t('designPptxAiPropose')}
        </button>
        {!runtimeReady ? <p className="text-xs text-ds-muted">{t('designPptxAiConnecting')}</p> : null}
      </div>
    </aside>
  )
}
