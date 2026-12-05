import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Palette, Share2, Upload, X } from 'lucide-react'
import type { DesignDocumentV1 } from '@shared/design-document'
import type { DesignDocumentSummaryV1 } from '@shared/design-workspace'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import type { DesignEditorMode } from './design-editor-mode'

type Props = {
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  document: DesignDocumentV1 | null
  editorMode: DesignEditorMode
  savedDocuments: DesignDocumentSummaryV1[]
  restoring: boolean
  saveState: 'idle' | 'saving' | 'saved' | 'error'
  saveError: string | null
  nativeDirty: boolean
  closingDocument: boolean
  importing: boolean
  onOpenSavedDocument: (documentId: string) => void
  onCloseDocument: () => void
  onImportPptx: () => void
  onInsertIntoWrite: () => void
  onOpenWriteAfterSave: () => void
}

/** Single-row 44px top header bar shared by native PPTX and free-canvas modes. */
export function DesignHeaderBar({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  document,
  editorMode,
  savedDocuments,
  restoring,
  saveState,
  saveError,
  nativeDirty,
  closingDocument,
  importing,
  onOpenSavedDocument,
  onCloseDocument,
  onImportPptx,
  onInsertIntoWrite,
  onOpenWriteAfterSave
}: Props): ReactElement {
  const { t } = useTranslation('common')

  return (
    <header className="ds-drag flex h-12 shrink-0 items-center gap-2 border-b border-ds-border-muted bg-ds-card px-3.5">
      <div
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
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <Palette className="h-3.5 w-3.5" strokeWidth={1.85} />
        </span>
        <span className="design-header-brand-label shrink-0 whitespace-nowrap text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
          {t('design')}
        </span>
        {document ? (
          <>
            <span className="h-3.5 w-px shrink-0 bg-ds-border-muted" aria-hidden="true" />
            {savedDocuments.length > 0 ? (
              <select
                value={document.id}
                onChange={(event) => onOpenSavedDocument(event.target.value)}
                disabled={restoring || saveState === 'saving'}
                aria-label={t('designOpenDocument')}
                title={t('designOpenDocument')}
                className="ds-no-drag h-8 min-w-0 max-w-[180px] flex-shrink rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent disabled:opacity-50"
              >
                {!savedDocuments.some((item) => item.id === document.id) ? (
                  <option value={document.id}>{document.name}</option>
                ) : null}
                {savedDocuments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {t('designPageCount', { count: item.pageCount })}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 truncate text-[13px] font-medium text-ds-muted">{document.name}</span>
            )}
          </>
        ) : null}
        {editorMode === 'pptx' ? (
          <span className="design-header-mode-badge shrink-0 whitespace-nowrap rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
            {t('designPptxModeActive')}
          </span>
        ) : null}
      </div>
      <div className="ds-no-drag ml-auto flex shrink-0 items-center gap-1.5">
        {editorMode === 'pptx' ? (
          <>
            <span className="design-header-native-dirty shrink-0 whitespace-nowrap text-[11.5px] text-ds-muted">
              {nativeDirty ? t('designPptxNativeUnsaved') : ''}
            </span>
            <button
              type="button"
              onClick={onImportPptx}
              disabled={importing}
              title={t('designImportPptx')}
              aria-label={t('designImportPptx')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
            >
              <Upload className="h-4 w-4 shrink-0" />
            </button>
            <button
              type="button"
              onClick={onInsertIntoWrite}
              title={t('designInsertWrite')}
              aria-label={t('designInsertWrite')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <Share2 className="h-4 w-4 shrink-0" />
            </button>
            <button
              type="button"
              onClick={onOpenWriteAfterSave}
              title={t('write')}
              aria-label={t('write')}
              className="h-8 shrink-0 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {t('write')}
            </button>
          </>
        ) : (
          <span
            className={`mr-1 shrink-0 whitespace-nowrap text-[11.5px] ${saveState === 'error' ? 'text-red-600 dark:text-red-400' : 'text-ds-faint'}`}
            title={saveError ?? undefined}
          >
            {restoring
              ? t('designRestoring')
              : saveState === 'saving'
                ? t('designSaving')
                : saveState === 'error'
                  ? t('designSaveFailed')
                  : saveState === 'saved'
                    ? t('designSaved')
                    : ''}
          </span>
        )}
        {document ? (
          <button
            type="button"
            onClick={onCloseDocument}
            disabled={closingDocument || restoring || saveState === 'saving'}
            title={t('designCloseDocument')}
            aria-label={t('designCloseDocument')}
            className="design-header-close-btn inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5 shrink-0" />
            <span className="design-header-close-label">{t('designCloseDocument')}</span>
          </button>
        ) : null}
      </div>
    </header>
  )
}
