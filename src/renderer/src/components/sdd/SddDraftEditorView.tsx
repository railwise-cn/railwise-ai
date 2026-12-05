import { useEffect, useMemo, useRef, type ReactElement } from 'react'
import { ArrowRight, FileText, Loader2, Save, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { SDD_IMAGE_RELATIVE_DIR } from '@shared/sdd'
import { parseSddRequirementBlocks } from '@shared/sdd-trace'
import { useSddTrace } from '../../sdd/use-sdd-trace'
import { useSddDraftStore } from '../../sdd/sdd-draft-store'
import { saveActiveSddDraftToDisk, syncActiveSddDraftFromDisk } from '../../sdd/sdd-draft-actions'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { startWriteWorkspaceFileWatch } from '../../write/write-file-watch'
import { WriteMarkdownEditor } from '../write/WriteMarkdownEditor'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'

const SDD_AUTOSAVE_MS = 650

type Props = {
  leftSidebarCollapsed: boolean
  assistantOpen: boolean
  onToggleLeftSidebar: () => void
  onToggleAssistant: () => void
  onNext: () => void
  onClose: () => void
  nextDisabled: boolean
}

function SddRequirementProgress({ content }: { content: string }): ReactElement | null {
  const { t } = useTranslation('common')
  const blocks = useMemo(() => parseSddRequirementBlocks(content), [content])
  if (blocks.length === 0) return null

  const counts = { verified: 0, done: 0, building: 0, planned: 0 }
  for (const block of blocks) {
    if (block.status === 'verified') counts.verified += 1
    else if (block.status === 'done') counts.done += 1
    else if (block.status === 'building') counts.building += 1
    else if (block.status === 'planned') counts.planned += 1
  }
  const total = blocks.length
  const implemented = counts.verified + counts.done

  return (
    <div className="sdd-req-progress shrink-0 px-1 pb-1 pt-2">
      <span className="shrink-0 whitespace-nowrap text-[12px] font-semibold text-ds-muted">{t('sddReqProgressLabel')}</span>
      <div className="sdd-req-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={implemented}>
        {(['verified', 'done', 'building', 'planned'] as const).map((key) =>
          counts[key] > 0 ? (
            <span
              key={key}
              className={`sdd-req-progress-seg-${key}`}
              style={{ width: `${(counts[key] / total) * 100}%` }}
            />
          ) : null
        )}
      </div>
      <span className="shrink-0 whitespace-nowrap text-[12px] font-medium text-ds-faint">
        {t('sddReqProgressSummary', { done: implemented, total })}
      </span>
    </div>
  )
}

function statusKey(saveStatus: string, operationStatus: string): string {
  if (operationStatus === 'upgrading') return 'sddStatusUpgrading'
  if (operationStatus === 'error' || saveStatus === 'error') return 'sddStatusError'
  if (saveStatus === 'saving') return 'sddStatusSaving'
  if (saveStatus === 'dirty') return 'sddStatusDirty'
  return 'sddStatusSaved'
}

export function SddAssistantToggleButton({
  assistantOpen,
  onToggleAssistant,
  label
}: {
  assistantOpen: boolean
  onToggleAssistant: () => void
  label: string
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onToggleAssistant}
      className={`ds-sidebar-toggle-button shrink-0 ${
        assistantOpen ? 'border-ds-border-strong bg-white/70 text-ds-ink dark:bg-white/10' : ''
      }`}
      title={label}
      aria-label={label}
      aria-pressed={assistantOpen}
    >
      <Sparkles className="h-4 w-4" strokeWidth={1.85} />
    </button>
  )
}

export function SddDraftEditorView({
  leftSidebarCollapsed,
  assistantOpen,
  onToggleLeftSidebar,
  onToggleAssistant,
  onNext,
  onClose,
  nextDisabled
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const saveTimerRef = useRef<number | null>(null)
  const {
    activeDraft,
    content,
    saveStatus,
    operationStatus,
    error,
    setContent,
    setOperationStatus
  } = useSddDraftStore(
    useShallow((s) => ({
      activeDraft: s.activeDraft,
      content: s.content,
      saveStatus: s.saveStatus,
      operationStatus: s.operationStatus,
      error: s.error,
      setContent: s.setContent,
      setOperationStatus: s.setOperationStatus
    }))
  )
  const {
    inlineCompletion,
    inlineCompletionApiReady,
    recentEdits,
    loadWriteSettings,
    setSelection,
    recordRecentEdits
  } = useWriteWorkspaceStore(
    useShallow((s) => ({
      inlineCompletion: s.inlineCompletion,
      inlineCompletionApiReady: s.inlineCompletionApiReady,
      recentEdits: s.recentEdits,
      loadWriteSettings: s.loadWriteSettings,
      setSelection: s.setSelection,
      recordRecentEdits: s.recordRecentEdits
    }))
  )

  useEffect(() => {
    void loadWriteSettings()
  }, [loadWriteSettings])

  // Trace loop: pull live build/plan progress back into requirement statuses.
  useSddTrace({
    workspaceRoot: activeDraft?.workspaceRoot ?? '',
    draftRelativePath: activeDraft?.relativePath ?? null
  })

  useEffect(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (!activeDraft || saveStatus !== 'dirty') return
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      void saveActiveSddDraftToDisk()
    }, SDD_AUTOSAVE_MS)
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
    }
  }, [activeDraft, content, saveStatus])

  useEffect(() => () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    void saveActiveSddDraftToDisk()
  }, [])

  const activeDraftId = activeDraft?.id
  const activeDraftWorkspaceRoot = activeDraft?.workspaceRoot
  const activeDraftRelativePath = activeDraft?.relativePath
  const activeDraftAbsolutePath = activeDraft?.absolutePath

  useEffect(() => {
    if (!activeDraftId || !activeDraftWorkspaceRoot || !activeDraftRelativePath) return
    if (
      typeof window.workwise?.watchWorkspaceFile !== 'function' ||
      typeof window.workwise?.unwatchWorkspaceFile !== 'function' ||
      typeof window.workwise?.onWorkspaceFileChanged !== 'function'
    ) {
      return
    }

    return startWriteWorkspaceFileWatch({
      api: window.workwise,
      workspaceRoot: activeDraftWorkspaceRoot,
      path: activeDraftAbsolutePath ?? activeDraftRelativePath,
      kind: 'text',
      onTextSnapshot: (snapshot) => {
        void syncActiveSddDraftFromDisk(snapshot)
      },
      onImageChanged: () => undefined,
      onError: (message) => {
        useSddDraftStore.getState().setSaveStatus('error', message)
      }
    })
  }, [activeDraftAbsolutePath, activeDraftId, activeDraftRelativePath, activeDraftWorkspaceRoot])

  if (!activeDraft) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-[14px] text-ds-muted">
        {t('sddNoActiveDraft')}
      </div>
    )
  }

  const upgrading = operationStatus === 'upgrading'
  const readOnly = upgrading
  const statusLabel = t(statusKey(saveStatus, operationStatus))

  return (
    <section className="sdd-draft-shell ds-no-drag flex min-h-0 min-w-0 flex-1 flex-col bg-ds-main">
      <header className="sdd-draft-topbar ds-drag flex h-12 shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-card px-3.5">
        <div
          title={activeDraft.relativePath}
          className={`flex min-w-0 flex-1 items-center gap-2 ${
            leftSidebarCollapsed ? 'ds-window-controls-safe-inset' : ''
          }`}
        >
          {leftSidebarCollapsed ? (
            <SidebarTitlebarToggleButton
              onClick={onToggleLeftSidebar}
              title={t('sidebarExpand')}
              ariaLabel={t('sidebarExpand')}
            />
          ) : null}
          <span className="sdd-draft-file-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
            <FileText className="h-3.5 w-3.5" strokeWidth={1.9} />
          </span>
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 whitespace-nowrap text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
                {t('sddDraftTitle')}
              </span>
              <span className="sdd-draft-path hidden min-w-0 flex-1 truncate text-[11.5px] text-ds-faint">
                {activeDraft.relativePath}
              </span>
            </div>
          </div>
        </div>

        <div className="ds-no-drag flex shrink-0 items-center justify-end gap-1.5">
          <span
            aria-live="polite"
            title={statusLabel}
            className={`sdd-status-pill inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[11.5px] font-semibold ${
              readOnly
                ? 'is-upgrading bg-sky-500/12 text-sky-700 dark:text-sky-300'
                : saveStatus === 'error'
                  ? 'bg-red-500/12 text-red-600 dark:text-red-300'
                  : saveStatus === 'dirty'
                    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {readOnly || saveStatus === 'saving' ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={2} />
            ) : (
              <Save className="h-3 w-3 shrink-0" strokeWidth={1.8} />
            )}
            <span className="sdd-status-label">{statusLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
              void saveActiveSddDraftToDisk()
            }}
            disabled={readOnly || saveStatus === 'saved'}
            className="ds-sidebar-toggle-button shrink-0 disabled:cursor-not-allowed disabled:opacity-45"
            title={t('writeSaveFile')}
            aria-label={t('writeSaveFile')}
          >
            <Save className="h-4 w-4" strokeWidth={1.85} />
          </button>
          <SddAssistantToggleButton
            assistantOpen={assistantOpen}
            onToggleAssistant={onToggleAssistant}
            label={t('sddAssistant')}
          />
          <button
            type="button"
            onClick={onNext}
            disabled={nextDisabled || readOnly}
            className="sdd-next-button inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {readOnly ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={2} />
            ) : (
              <ArrowRight className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            )}
            {t('sddNextStep')}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={readOnly}
            className="ds-sidebar-toggle-button shrink-0 disabled:cursor-not-allowed disabled:opacity-45"
            title={t('close')}
            aria-label={t('close')}
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col px-3 sm:px-4 md:px-6 lg:px-8">
        <SddRequirementProgress content={content} />

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden pb-3 pt-2">
          <div
            className={`sdd-editor-card ds-opaque-work-surface relative h-full min-h-0 overflow-hidden rounded-[18px] border border-ds-border bg-ds-card shadow-[0_20px_56px_rgba(15,23,42,0.06)] ${
              upgrading ? 'is-upgrading' : ''
            }`}
          >
          {upgrading ? <div className="sdd-editor-progress" /> : null}
          <WriteMarkdownEditor
            value={content}
            workspaceRoot={activeDraft.workspaceRoot}
            filePath={activeDraft.absolutePath ?? activeDraft.relativePath}
            imageDirectory={SDD_IMAGE_RELATIVE_DIR}
            appearance="live"
            livePreviewEnabled
            readOnly={readOnly}
            requirementBadges
            completionModel={inlineCompletion.model}
            completionEnabled={inlineCompletion.enabled && inlineCompletionApiReady}
            completionDebounceMs={inlineCompletion.debounceMs}
            completionMinAcceptScore={inlineCompletion.minAcceptScore}
            completionLongEnabled={inlineCompletion.longCompletionEnabled}
            completionLongDebounceMs={inlineCompletion.longDebounceMs}
            completionLongMinAcceptScore={inlineCompletion.longMinAcceptScore}
            recentEdits={recentEdits}
            onChange={setContent}
            onDocumentEdit={recordRecentEdits}
            onSelectionChange={setSelection}
            onSaveShortcut={() => {
              if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
              void saveActiveSddDraftToDisk()
            }}
            onImagePasteSaved={() => {
              setOperationStatus('idle')
            }}
            onImagePasteError={(message) => setOperationStatus('error', message)}
          />
          </div>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="sdd-error-toast fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-red-200/70 bg-red-50 px-4 py-2 text-[13px] text-red-700 shadow-[0_14px_32px_rgba(15,23,42,0.12)] dark:border-red-900/60 dark:bg-red-950 dark:text-red-200"
        >
          <span>{error}</span>
          <button
            type="button"
            aria-label={t('close', { defaultValue: '关闭' })}
            onClick={() => setOperationStatus('idle', null)}
            className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-red-200/50 dark:hover:bg-red-900/60"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </section>
  )
}
