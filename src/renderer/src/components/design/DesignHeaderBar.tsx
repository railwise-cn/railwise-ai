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
    <header className="ds-drag flex h-11 shrink-0 items-center gap-2 border-b border-ds-border-muted px-3">
      {leftSidebarCollapsed ? (
        <SidebarTitlebarToggleButton
          onClick={onToggleLeftSidebar}
          title={t('sidebarExpand')}
          ariaLabel={t('sidebarExpand')}
        />
      ) : null}
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/12 text-accent">
        <Palette className="h-[17px] w-[17px]" strokeWidth={1.85} />
      </span>
      <span className="truncate text-[14px] font-semibold text-ds-ink">{t('design')}</span>
      {document ? <span className="ml-1 truncate text-[12.5px] text-ds-faint">{document.name}</span> : null}
      {editorMode === 'pptx' ? (
        <span className="rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
          {t('designPptxModeActive')}
        </span>
      ) : null}
      {document && savedDocuments.length > 0 ? (
        <select
          value={document.id}
          onChange={(event) => onOpenSavedDocument(event.target.value)}
          disabled={restoring || saveState === 'saving'}
          aria-label={t('designOpenDocument')}
          title={t('designOpenDocument')}
          className="ml-1 max-w-56 rounded-md border border-ds-border bg-ds-card px-2 py-1 text-[11px] text-ds-faint outline-none focus:border-accent disabled:opacity-50"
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
      ) : null}
      {document ? (
        <button
          type="button"
          onClick={onCloseDocument}
          disabled={closingDocument || restoring || saveState === 'saving'}
          title={t('designCloseDocument')}
          aria-label={t('designCloseDocument')}
          className="ml-1 flex min-h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.85} />
          <span className="hidden sm:inline">{t('designCloseDocument')}</span>
        </button>
      ) : null}
      {editorMode === 'pptx' ? (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <span className="hidden text-[11px] text-ds-muted lg:inline">
            {nativeDirty ? t('designPptxNativeUnsaved') : ''}
          </span>
          <button
            type="button"
            onClick={onImportPptx}
            disabled={importing}
            title={t('designImportPptx')}
            aria-label={t('designImportPptx')}
            className="flex min-h-7 min-w-7 items-center justify-center rounded-md px-2 text-ds-faint hover:bg-ds-hover"
          >
            <Upload className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onInsertIntoWrite}
            title={t('designInsertWrite')}
            aria-label={t('designInsertWrite')}
            className="flex min-h-7 min-w-7 items-center justify-center rounded-md px-2 text-ds-faint hover:bg-ds-hover"
          >
            <Share2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenWriteAfterSave}
            title={t('write')}
            aria-label={t('write')}
            className="min-h-7 rounded-md px-2 text-[11px] text-ds-faint hover:bg-ds-hover"
          >
            {t('write')}
          </button>
        </div>
      ) : (
        <span
          className={`ml-auto text-[11px] ${saveState === 'error' ? 'text-red-600 dark:text-red-400' : 'text-ds-faint'}`}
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
    </header>
  )
}
