import { useMemo, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  FileDiff,
  FileText,
  ListTodo,
  MessageSquareQuote,
  PanelRightClose,
  Plus,
  Sparkles,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { RuntimeConnectionStatus, ChatBlock, AttachmentReference } from '../../agent/types'
import type { QueuedUserMessage } from '../../store/chat-store-types'
import type { ModelProviderModelGroup } from '@shared/workwise-api'
import {
  useWriteWorkspaceStore,
  writeRelativeToWorkspace
} from '../../write/write-workspace-store'
import { MessageTimeline } from '../chat/MessageTimeline'
import { activeConversationControls } from '../chat/conversation-visibility'
import { FloatingComposer } from '../chat/FloatingComposer'
import type { ComposerReasoningEffort } from '../chat/FloatingComposerModelPicker'
import { PptMasterConfirmPanel } from './PptMasterConfirmPanel'
import { PptMasterDeliveryVerification } from './PptMasterDeliveryVerification'

type Props = {
  input: string
  setInput: (value: string) => void
  mode: 'plan' | 'agent'
  setMode: (value: 'plan' | 'agent') => void
  busy: boolean
  runtimeConnection: RuntimeConnectionStatus
  activeThreadId: string | null
  blocks: ChatBlock[]
  liveReasoning: string
  liveAssistant: string
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ModelProviderModelGroup[]
  composerReasoningEffort: ComposerReasoningEffort
  setComposerModel: (modelId: string, providerId?: string) => void
  setComposerReasoningEffort: (effort: ComposerReasoningEffort) => void
  queuedMessages: QueuedUserMessage[]
  removeQueuedMessage: (id: string) => void
  attachments: AttachmentReference[]
  attachmentUploadEnabled: boolean
  attachmentUploadBusy: boolean
  attachmentUploadError: string | null
  onPickAttachments: (files: File[]) => void
  onPasteClipboardImage: (options?: { silentNoImage?: boolean }) => void | Promise<void>
  onRemoveAttachment: (id: string) => void
  onRetryAttachment: (id: string) => void
  onSend: () => void
  onSubmitPrompt?: (value: string) => void | Promise<void>
  onInterrupt: (options?: { discard?: boolean }) => void
  onRetryConnection: () => void
  onOpenSettings: () => void
  onNewConversation: () => void
  onCollapse: () => void
  className?: string
}

export function WriteAssistantPanel({
  input,
  setInput,
  mode,
  setMode,
  busy,
  runtimeConnection,
  activeThreadId,
  blocks,
  liveReasoning,
  liveAssistant,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups = [],
  composerReasoningEffort,
  setComposerModel,
  setComposerReasoningEffort,
  queuedMessages,
  removeQueuedMessage,
  attachments,
  attachmentUploadEnabled,
  attachmentUploadBusy,
  attachmentUploadError,
  onPickAttachments,
  onPasteClipboardImage,
  onRemoveAttachment,
  onRetryAttachment,
  onSend,
  onSubmitPrompt,
  onInterrupt,
  onRetryConnection,
  onOpenSettings,
  onNewConversation,
  onCollapse,
  className = ''
}: Props): ReactElement {
  const { t } = useTranslation('common')
  // Field-level subscription: keeps the assistant panel from re-rendering on
  // fileContent updates emitted for every keystroke in the editor.
  const {
    workspaceRoot,
    activeFilePath,
    selection,
    quotedSelections,
    quoteCurrentSelection,
    removeQuotedSelection
  } = useWriteWorkspaceStore(
    useShallow((s) => ({
      workspaceRoot: s.workspaceRoot,
      activeFilePath: s.activeFilePath,
      selection: s.selection,
      quotedSelections: s.quotedSelections,
      quoteCurrentSelection: s.quoteCurrentSelection,
      removeQuotedSelection: s.removeQuotedSelection
    }))
  )
  const activeFileLabel = activeFilePath
    ? writeRelativeToWorkspace(workspaceRoot, activeFilePath)
    : t('writeNoFileOpen')
  const canCreateConversation = runtimeConnection === 'ready' && !busy
  const hasTimeline =
    blocks.length > 0 || liveReasoning.trim().length > 0 || liveAssistant.trim().length > 0

  // Surface latest `propose_document` candidate produced by AI in this writing session
  // so the engineer can review it inline with word-level Track Changes without clobbering disk files.
  const latestCandidate = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i] as Record<string, unknown>
      if (block?.kind === 'tool_result' && block.toolName === 'propose_document' && !block.isError) {
        const output = block.output as Record<string, unknown> | undefined
        if (output && output.status === 'candidate' && typeof output.path === 'string') {
          return {
            candidatePath: output.path,
            targetPath: typeof output.targetPath === 'string' ? output.targetPath : undefined,
            candidateHash: typeof output.candidateHash === 'string' ? output.candidateHash : undefined,
            sourceCount: Array.isArray(output.sources) ? output.sources.length : 0
          }
        }
      }
    }
    return null
  }, [blocks])

  const setAssistantPrompt = (prompt: string): void => {
    setInput(input.trim() ? `${input.trim()}\n\n${prompt}` : prompt)
  }

  const quoteSelectionForAssistant = (): void => {
    if (!workspaceRoot.trim()) return
    quoteCurrentSelection(workspaceRoot)
    if (!input.trim()) setInput(t('writeAssistantPolishSelectionPrompt'))
  }

  return (
    <aside
      className={`write-assistant-panel ds-no-drag flex min-h-0 w-full min-w-0 flex-col border-l border-ds-border-muted bg-ds-card ${className}`}
    >
      <div className="shrink-0 border-b border-ds-border-muted bg-ds-card">
        <div className="flex h-12 min-w-0 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onCollapse}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('rightPanelCollapse')}
              title={t('rightPanelCollapse')}
            >
              <PanelRightClose className="h-4 w-4" strokeWidth={1.8} />
            </button>
            <Sparkles className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.85} />
            <span className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
              {t('writeAssistant')}
            </span>
          </div>
          <button
            type="button"
            onClick={onNewConversation}
            disabled={!canCreateConversation}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45"
            aria-label={t('writeAssistantNewConversation')}
            title={t('writeAssistantNewConversation')}
          >
            <Plus className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>
        {activeFilePath ? (
          <div className="flex min-w-0 items-center gap-1.5 border-t border-ds-border-muted/50 bg-ds-main/35 px-3.5 py-1.5 text-[11.5px] text-ds-faint">
            <FileText className="h-3 w-3 shrink-0" strokeWidth={1.85} />
            <span className="min-w-0 truncate" title={activeFileLabel}>{activeFileLabel}</span>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-ds-main/45 dark:bg-transparent">
        {hasTimeline ? (
          <MessageTimeline
            blocks={blocks}
            activeControls={activeConversationControls(blocks)}
            liveReasoning={liveReasoning}
            live={liveAssistant}
            activeThreadId={activeThreadId}
            runtimeConnection={runtimeConnection}
            onRetryConnection={onRetryConnection}
            onOpenSettings={onOpenSettings}
            onSelectSuggestion={(text) => setInput(text)}
            onRequestCitationFix={onSubmitPrompt}
          />
        ) : (
          <div className="flex min-h-full min-w-0 flex-col justify-end gap-3 px-4 py-4">
            <div className="min-w-0 rounded-2xl border border-ds-border bg-ds-card p-4 shadow-sm">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent">
                <Sparkles className="h-4.5 w-4.5" strokeWidth={1.9} />
              </div>
              <h3 className="mt-3.5 text-[16px] font-semibold tracking-[-0.025em] text-ds-ink">
                {t('writeAssistantEmptyTitle')}
              </h3>
              <p className="mt-1.5 text-[12.5px] leading-5 text-ds-muted">
                {t('writeAssistantEmptySub')}
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <button
                type="button"
                onClick={() => setAssistantPrompt(t('writeAssistantTenderPrompt'))}
                className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-ds-border bg-ds-card px-3 py-2.5 text-left transition hover:border-accent/25 hover:bg-ds-hover"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/10 text-violet-600 dark:text-violet-300">
                  <FileText className="h-4 w-4" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ds-ink">{t('writeAssistantTender')}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-ds-faint">{t('writeAssistantTenderSub')}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setAssistantPrompt(t('writeAssistantSummarizePrompt', { file: activeFileLabel }))}
                className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-ds-border bg-ds-card px-3 py-2.5 text-left transition hover:border-accent/25 hover:bg-ds-hover"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-300">
                  <FileText className="h-4 w-4" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ds-ink">{t('writeAssistantSummarize')}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-ds-faint">{t('writeAssistantSummarizeSub')}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setAssistantPrompt(t('writeAssistantOutlinePrompt', { file: activeFileLabel }))}
                className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-ds-border bg-ds-card px-3 py-2.5 text-left transition hover:border-accent/25 hover:bg-ds-hover"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-300">
                  <ListTodo className="h-4 w-4" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ds-ink">{t('writeAssistantOutline')}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-ds-faint">{t('writeAssistantOutlineSub')}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selection.charCount > 0) {
                    quoteSelectionForAssistant()
                  } else {
                    setAssistantPrompt(t('writeAssistantPolishSelectionPrompt'))
                  }
                }}
                className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-ds-border bg-ds-card px-3 py-2.5 text-left transition hover:border-accent/25 hover:bg-ds-hover"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-300">
                  <MessageSquareQuote className="h-4 w-4" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ds-ink">{t('writeAssistantPolishSelection')}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-ds-faint">{t('writeAssistantPolishSelectionSub')}</span>
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      <PptMasterConfirmPanel workspaceRoot={workspaceRoot} />
      <PptMasterDeliveryVerification workspaceRoot={workspaceRoot} />

      {latestCandidate ? (
        <div
          data-testid="write-assistant-candidate-banner"
          className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[12px]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <FileDiff className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" />
            <div className="min-w-0">
              <div className="truncate font-semibold text-ds-ink">
                AI 候选修订已生成（{latestCandidate.sourceCount} 条溯源）
              </div>
              <div className="truncate text-[10.5px] text-ds-muted">
                {latestCandidate.targetPath || latestCandidate.candidatePath}
              </div>
            </div>
          </div>
          <button
            type="button"
            data-testid="write-assistant-review-candidate-btn"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent('workwise:write-open-candidate', {
                  detail: {
                    workspaceRoot,
                    candidatePath: latestCandidate.candidatePath,
                    targetPath: latestCandidate.targetPath
                  }
                })
              )
            }}
            className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-emerald-700"
          >
            内联审阅
          </button>
        </div>
      ) : null}

      <div className="shrink-0 border-t border-ds-border-muted bg-ds-card p-3">
        {quotedSelections.length > 0 ? (
          <div className="mb-3 flex flex-col gap-1.5">
            {quotedSelections.map((quote) => (
              <div
                key={quote.id}
                className="flex min-w-0 items-center gap-2 rounded-xl border border-accent/20 bg-accent/10 px-3 py-2 text-[12px] text-ds-muted"
              >
                <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.9} />
                <span className="min-w-0 flex-1 truncate">
                  {quote.sourceTitle}
                  {quote.lineStart != null && quote.lineEnd != null ? ` · ${quote.lineStart}-${quote.lineEnd}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => removeQuotedSelection(quote.id)}
                  className="rounded-md p-1 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                  title={t('writeRemoveQuote')}
                  aria-label={t('writeRemoveQuote')}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <FloatingComposer
          variant="compact"
          composerMinHeight={120}
          composerMaxHeight={260}
          forceToolbarRow
          workspaceRootOverride={workspaceRoot}
          input={input}
          setInput={setInput}
          mode={mode}
          setMode={setMode}
          busy={busy}
          runtimeReady={runtimeConnection === 'ready'}
          hasActiveThread={Boolean(activeThreadId)}
          composerModel={composerModel}
          composerProviderId={composerProviderId}
          composerPickList={composerPickList}
          composerModelGroups={composerModelGroups}
          composerReasoningEffort={composerReasoningEffort}
          onComposerModelChange={setComposerModel}
          onComposerReasoningEffortChange={setComposerReasoningEffort}
          modelPickerMode="combobox"
          queuedMessages={queuedMessages}
          onRemoveQueuedMessage={removeQueuedMessage}
          attachments={attachments}
          attachmentUploadEnabled={attachmentUploadEnabled}
          attachmentUploadBusy={attachmentUploadBusy}
          attachmentUploadError={attachmentUploadError}
          onPickAttachments={onPickAttachments}
          onPasteClipboardImage={onPasteClipboardImage}
          onRemoveAttachment={onRemoveAttachment}
          onRetryAttachment={onRetryAttachment}
          onSend={onSend}
          onInterrupt={onInterrupt}
        />
      </div>
    </aside>
  )
}
