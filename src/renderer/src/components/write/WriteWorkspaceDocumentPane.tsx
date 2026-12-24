import { type MutableRefObject, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { WriteInlineCompletionSettingsV1 } from '@shared/app-settings'
import type { DocumentComment } from '@shared/write-document'
import type { WriteRenderSafety } from '../../write/write-render-safety'
import type { WriteRecentEdit } from '../../write/recent-edits'
import type { InlineDiffHunk } from '../../write/inline-diff-plugin'
import type { CitationMatch, CitationSourceMeta, StandardCitationAuditMeta } from '../../write/citation-pill-plugin'
import type { WriteEditorSelectionState, WriteRichEditorHandle } from './WriteMarkdownEditor'
import { WriteMarkdownEditor } from './WriteMarkdownEditor'
import { WriteMarkdownPreview } from './WriteMarkdownPreview'
import { WriteWorkspaceStart } from './WriteWorkspaceStart'
import { WriteImagePreview } from './WriteImagePreview'

type Props = {
  startingTask?: boolean
  recentDocuments?: Array<{ path: string; label: string }>
  onOpenRecent?: (path: string) => void
  activeFilePath: string | null
  activeFileIsImage: boolean
  activeFileIsText: boolean
  fileLoading: boolean
  fileContent: string
  imageDataUrl: string
  imageMimeType: string
  fileSize: number
  workspaceRoot: string
  workspaceName: string
  workspacePathLabel: string
  renderSafety: WriteRenderSafety
  fileGuardMessage: string
  fileGuardDetail: string
  editorVisible: boolean
  previewVisible: boolean
  editorWidth: string
  previewWidth: string
  editorAppearance: 'source' | 'live'
  richHandleRef: MutableRefObject<WriteRichEditorHandle | null>
  scrollToLine?: { line: number; token: number } | null
  comments?: DocumentComment[]
  activeCommentId?: string | null
  onSelectComment?: (commentId: string) => void
  inlineDiffHunks?: InlineDiffHunk[]
  onAcceptDiffHunk?: (hunk: InlineDiffHunk) => void
  onRejectDiffHunk?: (hunk: InlineDiffHunk) => void
  onRefineDiffHunk?: (hunk: InlineDiffHunk) => void
  citationSources?: Record<string, CitationSourceMeta>
  standardAudits?: Record<string, StandardCitationAuditMeta>
  onCitationClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta, anchorRect?: DOMRect) => void
  onActiveLineChange?: (line: number) => void
  citationPreview?: {
    title: string
    path: string
    locationLabel: string
    content: string
    drifted?: boolean
    onClose: () => void
    onOpenSource?: () => void
  } | null
  debouncedPreviewContent: string
  isMarkdown: boolean
  inlineCompletion: WriteInlineCompletionSettingsV1
  inlineCompletionApiReady: boolean
  recentEdits: WriteRecentEdit[]
  editorPaneRef: RefObject<HTMLDivElement | null>
  previewPaneRef: RefObject<HTMLDivElement | null>
  onAskAssistant: (prompt: string) => void
  onCreateDraft: (brief?: string) => void
  onCreatePresentation: (brief?: string) => void
  onImportDocument?: () => void
  onPickWorkspace: () => void
  onRefreshWorkspace: () => void
  onContentChange: (content: string) => void
  onDocumentEdit: (edits: WriteRecentEdit[]) => void
  onSelectionChange: (selection: WriteEditorSelectionState) => void
  onSaveShortcut: () => void
  onImagePasteSaved: () => void
  onImagePasteError: (message: string) => void
}

export function WriteWorkspaceDocumentPane({
  startingTask,
  recentDocuments,
  onOpenRecent,
  activeFilePath,
  activeFileIsImage,
  activeFileIsText,
  fileLoading,
  fileContent,
  imageDataUrl,
  imageMimeType,
  fileSize,
  workspaceRoot,
  workspaceName,
  workspacePathLabel,
  renderSafety,
  fileGuardMessage,
  fileGuardDetail,
  editorVisible,
  previewVisible,
  editorWidth,
  previewWidth,
  editorAppearance,
  richHandleRef,
  scrollToLine = null,
  comments = [],
  activeCommentId = null,
  onSelectComment,
  inlineDiffHunks = [],
  onAcceptDiffHunk,
  onRejectDiffHunk,
  onRefineDiffHunk,
  citationSources = {},
  standardAudits = {},
  onCitationClick,
  onActiveLineChange,
  citationPreview = null,
  debouncedPreviewContent,
  isMarkdown,
  inlineCompletion,
  inlineCompletionApiReady,
  recentEdits,
  editorPaneRef,
  previewPaneRef,
  onAskAssistant,
  onCreateDraft,
  onCreatePresentation,
  onImportDocument,
  onPickWorkspace,
  onRefreshWorkspace,
  onContentChange,
  onDocumentEdit,
  onSelectionChange,
  onSaveShortcut,
  onImagePasteSaved,
  onImagePasteError
}: Props): ReactElement {
  const { t } = useTranslation('common')

  if (!activeFilePath) {
    return (
      <WriteWorkspaceStart
        busy={startingTask}
        recentDocuments={recentDocuments}
        onOpenRecent={onOpenRecent}
        workspaceName={workspaceName}
        workspacePathLabel={workspacePathLabel}
        onAskAssistant={onAskAssistant}
        onCreateDraft={onCreateDraft}
        onCreatePresentation={onCreatePresentation}
        onImportDocument={onImportDocument}
        onPickWorkspace={onPickWorkspace}
        onRefreshWorkspace={onRefreshWorkspace}
      />
    )
  }

  if (fileLoading) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center text-[14px] text-ds-muted">
        {t('filePreviewLoading')}
      </div>
    )
  }

  if (activeFileIsImage) {
    return (
      <WriteImagePreview
        src={imageDataUrl}
        filePath={activeFilePath}
        mimeType={imageMimeType}
        size={fileSize}
        workspaceRoot={workspaceRoot}
      />
    )
  }

  if (!activeFileIsText) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center text-[14px] text-ds-muted">
        {t('writeUnsupportedFileType')}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {renderSafety.notice !== 'none' ? (
        <div className="shrink-0 border-b border-amber-200/80 bg-amber-50/90 px-5 py-3 text-[12.5px] leading-5 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-100 sm:px-6">
          <div className="font-semibold">{fileGuardMessage}</div>
          {fileGuardDetail ? (
            <div className="mt-1 text-amber-800/90 dark:text-amber-100/90">{fileGuardDetail}</div>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        {editorVisible ? (
          <div ref={editorPaneRef} className={`${editorWidth} min-h-0 overflow-hidden`}>
            <WriteMarkdownEditor
              value={fileContent}
              workspaceRoot={workspaceRoot}
              filePath={activeFilePath}
              appearance={editorAppearance}
              livePreviewEnabled={renderSafety.livePreviewEnabled}
              readOnly={renderSafety.readOnly}
              completionModel={inlineCompletion.model}
              completionEnabled={inlineCompletion.enabled && inlineCompletionApiReady}
              completionDebounceMs={inlineCompletion.debounceMs}
              completionMinAcceptScore={inlineCompletion.minAcceptScore}
              completionLongEnabled={inlineCompletion.longCompletionEnabled}
              completionLongDebounceMs={inlineCompletion.longDebounceMs}
              completionLongMinAcceptScore={inlineCompletion.longMinAcceptScore}
              recentEdits={recentEdits}
              onChange={onContentChange}
              onDocumentEdit={onDocumentEdit}
              onSelectionChange={onSelectionChange}
              onSaveShortcut={onSaveShortcut}
              onImagePasteSaved={onImagePasteSaved}
              onImagePasteError={onImagePasteError}
              scrollToLine={scrollToLine}
              handleRef={richHandleRef}
              comments={comments}
              activeCommentId={activeCommentId}
              onSelectComment={onSelectComment}
              inlineDiffHunks={inlineDiffHunks}
              onAcceptDiffHunk={onAcceptDiffHunk}
              onRejectDiffHunk={onRejectDiffHunk}
              onRefineDiffHunk={onRefineDiffHunk}
              citationSources={citationSources}
              standardAudits={standardAudits}
              onCitationClick={onCitationClick}
              onActiveLineChange={onActiveLineChange}
            />
          </div>
        ) : null}

        {citationPreview ? (
          <aside
            data-testid="write-citation-split-preview"
            className="flex min-h-0 min-w-[260px] max-w-[44%] flex-1 flex-col border-l border-ds-border-muted bg-ds-card"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted px-3 py-2 text-[12px]">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-semibold text-ds-ink">
                  <span className="truncate">{citationPreview.title}</span>
                  <span className="shrink-0 rounded bg-accent/12 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    {citationPreview.locationLabel}
                  </span>
                  {citationPreview.drifted ? (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      来源已变更
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-[10.5px] text-ds-faint">{citationPreview.path}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {citationPreview.onOpenSource ? (
                  <button
                    type="button"
                    onClick={citationPreview.onOpenSource}
                    className="rounded-md border border-ds-border px-2 py-0.5 text-[11px] font-medium text-ds-ink hover:bg-ds-hover"
                  >
                    打开源文件
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={citationPreview.onClose}
                  className="rounded-md px-2 py-0.5 text-[11px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  关闭
                </button>
              </div>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11.5px] leading-6 text-ds-ink">
              {citationPreview.content}
            </pre>
          </aside>
        ) : null}

        {previewVisible ? (
          <div ref={previewPaneRef} className={`${previewWidth} min-h-0 overflow-y-auto overflow-x-hidden`}>
            <WriteMarkdownPreview
              content={debouncedPreviewContent}
              isMarkdown={isMarkdown && renderSafety.markdownPreviewEnabled}
              filePath={activeFilePath}
              workspaceRoot={workspaceRoot}
              onOpenDocument={(path) => void import('../../write/write-workspace-store').then(({ useWriteWorkspaceStore }) => useWriteWorkspaceStore.getState().openFile(workspaceRoot, path))}
              previewErrorMessage={t('writePreviewErrorFallback')}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
