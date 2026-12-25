import type { ReactElement, ReactNode, RefObject } from 'react'
import { BookOpenCheck, ChevronDown, Copy, Download, Eye, FileCode2, FileInput, FilePenLine, FolderOpen, ImagePlus, ListTree, Loader2, MoreHorizontal, Presentation, Save, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteExportFormat } from '@shared/write-export'
import type { WritePreviewMode, WriteSaveStatus } from '../../write/write-workspace-store'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import {
  WRITE_EXPORT_FORMATS,
  exportFormatLabel,
  toolbarIconButtonClass,
  toolbarMenuButtonClass,
  type WriteModeMenuItem
} from './write-workspace-view-utils'

type Props = {
  activeFileIsImage: boolean
  activeFileIsText: boolean
  activeFileLabel: string
  activeFileName: string
  activeFilePath: string
  activeFilePinned?: boolean
  assistantOpen: boolean
  exportInFlight: boolean
  exportMenuOpen: boolean
  exportMenuRef: RefObject<HTMLDivElement | null>
  moreMenuOpen: boolean
  moreMenuRef: RefObject<HTMLDivElement | null>
  leftSidebarCollapsed: boolean
  liveModeActive: boolean
  modeMenuItems?: WriteModeMenuItem[]
  modeMenuOpen?: boolean
  modeMenuRef?: RefObject<HTMLDivElement | null>
  onCloseFile?: () => void
  onCopyRichText: () => void
  onExportFile: (format: WriteExportFormat) => void
  onGenerateImage: () => void
  onGeneratePresentation: () => void
  onAskKnowledgeBase: () => void
  onImportDocument?: () => void
  importDocumentBusy?: boolean
  outlineOpen?: boolean
  onToggleOutline?: () => void
  onPickWorkspace: () => void
  onSave: () => void
  onToggleLeftSidebar: () => void
  previewMode: WritePreviewMode
  readOnly: boolean
  saveLabel: string
  saveStatus: WriteSaveStatus
  setAssistantOpen: (open: boolean) => void
  setExportMenuOpen: (open: boolean | ((open: boolean) => boolean)) => void
  setMoreMenuOpen: (open: boolean | ((open: boolean) => boolean)) => void
  setModeMenuOpen?: (open: boolean | ((open: boolean) => boolean)) => void
  setPreviewMode: (mode: WritePreviewMode) => void
  searchSlot?: ReactNode
}

export function WriteWorkspaceToolbar({
  activeFileIsImage,
  activeFileIsText,
  activeFileLabel,
  activeFileName,
  activeFilePath,
  activeFilePinned = false,
  assistantOpen,
  exportInFlight,
  exportMenuOpen,
  exportMenuRef,
  moreMenuOpen,
  moreMenuRef,
  leftSidebarCollapsed,
  liveModeActive,
  onCloseFile,
  onCopyRichText,
  onExportFile,
  onGenerateImage,
  onGeneratePresentation,
  onAskKnowledgeBase,
  onImportDocument,
  importDocumentBusy = false,
  outlineOpen = false,
  onToggleOutline,
  onPickWorkspace,
  onSave,
  onToggleLeftSidebar,
  previewMode,
  readOnly,
  saveLabel,
  saveStatus,
  setAssistantOpen,
  setExportMenuOpen,
  setMoreMenuOpen,
  setPreviewMode,
  searchSlot
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const generatePptLabel = t('writeGeneratePpt', {
    defaultValue: zh ? '生成 PPT' : 'Generate PPT'
  })
  const showParentSublabel = Boolean(activeFileLabel && activeFileLabel !== activeFileName && activeFileLabel.includes('/'))
  const isSourceView = activeFileIsText && previewMode === 'source'
  const closeDocumentLabel = zh ? '关闭当前文档' : 'Close document'
  const viewSourceLabel = zh ? '查看 Markdown 源码' : 'View Markdown source'
  const backToDocLabel = zh ? '返回文档视图' : 'Back to document view'
  const saveDotClass = readOnly
    ? 'bg-slate-400'
    : saveStatus === 'error'
      ? 'bg-red-500'
      : saveStatus === 'dirty'
        ? 'bg-amber-500'
        : saveStatus === 'saving'
          ? 'bg-sky-500 animate-pulse'
          : 'bg-emerald-500'
  return (
    <header className="ds-drag relative z-10 flex h-12 shrink-0 items-center border-b border-ds-border-muted bg-ds-card px-3.5">
      <div className="write-workspace-toolbar-grid grid w-full min-w-0 items-center gap-2">
        <div
          className={`write-workspace-toolbar-title flex min-w-0 items-center gap-2 ${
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
            <FilePenLine className="h-3.5 w-3.5" strokeWidth={1.9} />
          </span>
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink" title={activeFileLabel || activeFileName}>
                {activeFileName}
              </span>
              {activeFilePath ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium text-ds-faint" title={saveLabel}>
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${saveDotClass}`} aria-hidden="true" />
                  <span className="write-toolbar-save-label">{saveLabel}</span>
                </span>
              ) : null}
              {activeFilePath && onCloseFile && !activeFilePinned ? (
                <button
                  type="button"
                  data-testid="write-close-file-btn"
                  onClick={onCloseFile}
                  className="ml-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  title={`${closeDocumentLabel} (⌘W)`}
                  aria-label={closeDocumentLabel}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              ) : null}
            </div>
            {showParentSublabel ? (
              <div className="write-toolbar-sublabel truncate text-[11px] leading-tight text-ds-faint">
                {activeFileLabel}
              </div>
            ) : null}
          </div>
        </div>

        <div className="write-workspace-toolbar-actions flex min-w-0 items-center justify-end gap-1">
          {isSourceView && activeFilePath ? (
            <button
              type="button"
              data-testid="write-exit-source-btn"
              onClick={() => setPreviewMode('live')}
              className="mr-1 inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-accent/30 bg-accent/10 px-2.5 text-[11.5px] font-medium text-accent transition hover:bg-accent/15"
              title={backToDocLabel}
              aria-label={backToDocLabel}
            >
              <Eye className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
              <span>{backToDocLabel}</span>
            </button>
          ) : null}
          {searchSlot ? <div className="flex items-center">{searchSlot}</div> : null}
          {onToggleOutline && activeFilePath && activeFileIsText ? (
            <button
              type="button"
              data-testid="write-outline-toggle"
              onClick={onToggleOutline}
              aria-pressed={outlineOpen}
              className={toolbarIconButtonClass(outlineOpen)}
              title={zh ? '切换文档大纲' : 'Toggle document outline'}
              aria-label={zh ? '切换文档大纲' : 'Toggle document outline'}
            >
              <ListTree className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
          ) : null}
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((open) => !open)}
              disabled={!activeFilePath || !activeFileIsText || exportInFlight}
              className={`${toolbarMenuButtonClass(exportMenuOpen)} disabled:cursor-not-allowed disabled:opacity-40`}
              title={exportInFlight ? t('writeExporting') : t('writeExport')}
              aria-label={exportInFlight ? t('writeExporting') : t('writeExport')}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
            >
              {exportInFlight ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
              ) : (
                <Download className="h-3.5 w-3.5" strokeWidth={1.85} />
              )}
              <span className="write-toolbar-label-med">{t('writeExport')}</span>
              <ChevronDown className="h-3 w-3 opacity-65" strokeWidth={1.9} />
            </button>
            {exportMenuOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-full z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-ds-border bg-ds-card/98 p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.14)] backdrop-blur-xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={onCopyRichText}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"
                >
                  <span>{t('writeCopyRichText')}</span>
                  <Copy className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
                </button>
                <div className="my-1 h-px bg-ds-border-muted" />
                {WRITE_EXPORT_FORMATS.map((format) => (
                  <button
                    key={format}
                    type="button"
                    role="menuitem"
                    onClick={() => onExportFile(format)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"
                  >
                    <span>{exportFormatLabel(format, t)}</span>
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-ds-faint">
                      {format}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onSave}
            disabled={!activeFilePath || !activeFileIsText || readOnly}
            className={`${toolbarIconButtonClass()} disabled:cursor-not-allowed disabled:opacity-40`}
            title={activeFileIsImage ? t('writeImageSaveDisabled') : readOnly ? t('writeReadOnlySaveDisabled') : t('writeSaveFile')}
            aria-label={activeFileIsImage ? t('writeImageSaveDisabled') : readOnly ? t('writeReadOnlySaveDisabled') : t('writeSaveFile')}
          >
            <Save className="h-3.5 w-3.5" strokeWidth={1.85} />
          </button>
          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              data-testid="write-more-menu-btn"
              onClick={() => setMoreMenuOpen((open) => !open)}
              className={toolbarIconButtonClass(moreMenuOpen)}
              title={t('writeMoreActions')}
              aria-label={t('writeMoreActions')}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.9} />
            </button>
            {moreMenuOpen ? (
              <div role="menu" className="absolute right-0 top-full z-30 mt-1.5 w-60 overflow-hidden rounded-xl border border-ds-border bg-ds-card/98 p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.14)] backdrop-blur-xl">
                {activeFilePath && activeFileIsText ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="write-toggle-source-btn"
                    onClick={() => {
                      setMoreMenuOpen(false)
                      setPreviewMode(liveModeActive ? 'source' : 'live')
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"
                  >
                    {liveModeActive ? <FileCode2 className="h-3.5 w-3.5 text-ds-faint" /> : <Eye className="h-3.5 w-3.5 text-accent" />}
                    {liveModeActive ? viewSourceLabel : backToDocLabel}
                  </button>
                ) : null}
                {onImportDocument ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="write-import-document-btn"
                    disabled={importDocumentBusy}
                    onClick={() => { setMoreMenuOpen(false); onImportDocument() }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80 disabled:opacity-50"
                  >
                    {importDocumentBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" /> : <FileInput className="h-3.5 w-3.5 text-accent" />}
                    {zh ? '导入 Word / PDF 为 Markdown' : 'Import Word / PDF to Markdown'}
                  </button>
                ) : null}
                <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onGeneratePresentation() }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"><Presentation className="h-3.5 w-3.5 text-ds-faint" />{generatePptLabel}</button>
                <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onGenerateImage() }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"><ImagePlus className="h-3.5 w-3.5 text-ds-faint" />{t('writeAgnesImageGenerate')}</button>
                <button type="button" role="menuitem" data-testid="write-browse-kb-btn" onClick={() => { setMoreMenuOpen(false); onAskKnowledgeBase() }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"><BookOpenCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />{t('writeKnowledgeBaseMenuLabel', zh ? '查看官方知识库目录' : 'Browse official KB catalog')}</button>
                <div className="my-1 h-px bg-ds-border-muted" />
                {activeFilePath && onCloseFile && !activeFilePinned ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreMenuOpen(false); onCloseFile() }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"
                  >
                    <X className="h-3.5 w-3.5 text-ds-faint" />
                    {closeDocumentLabel}
                  </button>
                ) : null}
                <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onPickWorkspace() }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover/80"><FolderOpen className="h-3.5 w-3.5 text-ds-faint" />{t('changeWorkspace')}</button>
              </div>
            ) : null}
          </div>
          <div className="mx-0.5 h-4 w-px bg-ds-border-muted/80" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setAssistantOpen(!assistantOpen)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition ${
              assistantOpen
                ? 'bg-accent/12 text-accent'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
            title={t('writeToggleAssistant')}
            aria-label={t('writeToggleAssistant')}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
            <span className="write-toolbar-label-wide">{t('writeAssistant')}</span>
          </button>
        </div>
      </div>
    </header>
  )
}
