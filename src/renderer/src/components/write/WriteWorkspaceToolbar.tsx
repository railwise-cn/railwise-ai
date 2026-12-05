import type { ReactElement, ReactNode, RefObject } from 'react'
import { BookOpenCheck, ChevronDown, Copy, Download, FileCode2, FilePenLine, FolderOpen, ImagePlus, Loader2, MoreHorizontal, Presentation, Save, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteExportFormat } from '@shared/write-export'
import type { WritePreviewMode, WriteSaveStatus } from '../../write/write-workspace-store'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import {
  WRITE_EXPORT_FORMATS,
  exportFormatLabel,
  modeButtonClass,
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
  assistantOpen: boolean
  exportInFlight: boolean
  exportMenuOpen: boolean
  exportMenuRef: RefObject<HTMLDivElement | null>
  moreMenuOpen: boolean
  moreMenuRef: RefObject<HTMLDivElement | null>
  leftSidebarCollapsed: boolean
  liveModeActive: boolean
  modeMenuItems: WriteModeMenuItem[]
  modeMenuOpen: boolean
  modeMenuRef: RefObject<HTMLDivElement | null>
  onCopyRichText: () => void
  onExportFile: (format: WriteExportFormat) => void
  onGenerateImage: () => void
  onGeneratePresentation: () => void
  onAskKnowledgeBase: () => void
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
  setModeMenuOpen: (open: boolean | ((open: boolean) => boolean)) => void
  setPreviewMode: (mode: WritePreviewMode) => void
  searchSlot?: ReactNode
}

export function WriteWorkspaceToolbar({
  activeFileIsImage,
  activeFileIsText,
  activeFileLabel,
  activeFileName,
  activeFilePath,
  assistantOpen,
  exportInFlight,
  exportMenuOpen,
  exportMenuRef,
  moreMenuOpen,
  moreMenuRef,
  leftSidebarCollapsed,
  liveModeActive,
  modeMenuItems,
  modeMenuOpen,
  modeMenuRef,
  onCopyRichText,
  onExportFile,
  onGenerateImage,
  onGeneratePresentation,
  onAskKnowledgeBase,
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
  setModeMenuOpen,
  setPreviewMode,
  searchSlot
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const generatePptLabel = t('writeGeneratePpt', {
    defaultValue: i18n.language.startsWith('zh') ? '生成 PPT' : 'Generate PPT'
  })
  return (
    <div className="ds-stage-inset -mx-3 shrink-0 sm:-mx-4 md:-mx-6 lg:-mx-8">
      <header className="ds-topbar-surface relative z-10 mt-2 flex min-h-[44px] w-full items-stretch overflow-visible rounded-[14px]">
        <div className="write-workspace-toolbar-grid grid w-full min-w-0 items-center gap-2 px-3 py-1 sm:px-3.5 md:pl-4 md:pr-2 lg:gap-3">
          <div
            className={`flex min-w-0 items-center gap-2.5 ${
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
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <FilePenLine className="h-4 w-4" strokeWidth={1.9} />
            </span>
            <div className="min-w-0 flex-1 leading-none">
              <div className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">
                {activeFileName}
              </div>
              <div className="mt-1.5 truncate text-[12px] text-ds-faint">
                {activeFileLabel}
              </div>
            </div>
          </div>

          <div
            ref={modeMenuRef}
            className="write-workspace-toolbar-modes relative flex min-w-0 items-center justify-start gap-0.5 rounded-xl border border-ds-border-muted bg-white/68 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.72)] dark:bg-white/[0.06] dark:shadow-none"
          >
            {modeMenuItems.map((item) => (
              <button
                key={item.mode}
                type="button"
                onClick={() => {
                  setPreviewMode(item.mode)
                  setModeMenuOpen(false)
                }}
                disabled={!activeFileIsText}
                aria-pressed={item.active}
                className={`${modeButtonClass(item.active)} gap-1.5 ${!activeFileIsText ? 'cursor-not-allowed opacity-45' : ''}`}
                title={item.label}
                aria-label={item.label}
              >
                {item.icon}
                <span className="hidden text-[12px] font-semibold sm:inline">{item.shortLabel}</span>
              </button>
            ))}
          </div>

          <div className="write-workspace-toolbar-actions flex min-w-0 items-center justify-start gap-1.5">
            {searchSlot ? <div className="mr-0.5 flex items-center">{searchSlot}</div> : null}
            <button
              type="button"
              onClick={() => setAssistantOpen(!assistantOpen)}
              className={toolbarIconButtonClass(assistantOpen)}
              title={t('writeToggleAssistant')}
              aria-label={t('writeToggleAssistant')}
            >
              <Sparkles className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={onGeneratePresentation}
              className={toolbarIconButtonClass()}
              title={generatePptLabel}
              aria-label={generatePptLabel}
            >
              <Presentation className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <div ref={moreMenuRef} className="relative">
              <button
                type="button"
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
                <div role="menu" className="absolute right-0 top-full z-30 mt-2 w-56 overflow-hidden rounded-2xl border border-ds-border bg-ds-card/95 p-1.5 shadow-[0_22px_48px_rgba(15,23,42,0.16)] backdrop-blur-xl">
                  <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onPickWorkspace() }} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover/80"><FolderOpen className="h-3.5 w-3.5 text-ds-faint" />{t('changeWorkspace')}</button>
                  <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onGenerateImage() }} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover/80"><ImagePlus className="h-3.5 w-3.5 text-ds-faint" />{t('writeAgnesImageGenerate')}</button>
                  <button type="button" role="menuitem" onClick={() => { setMoreMenuOpen(false); onAskKnowledgeBase() }} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover/80"><BookOpenCheck className="h-3.5 w-3.5 text-emerald-600" />{t('writeKnowledgeBaseAskPrompt')}</button>
                </div>
              ) : null}
            </div>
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
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.85} />
                ) : (
                  <Download className="h-4 w-4" strokeWidth={1.85} />
                )}
                <span className="hidden lg:inline">{t('writeExport')}</span>
                <ChevronDown className="h-3.5 w-3.5 opacity-70" strokeWidth={1.9} />
              </button>
              {exportMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-30 mt-2 w-52 overflow-hidden rounded-2xl border border-ds-border bg-ds-card/95 p-1.5 shadow-[0_22px_48px_rgba(15,23,42,0.16)] backdrop-blur-xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={onCopyRichText}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover/80"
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
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover/80"
                    >
                      <span>{exportFormatLabel(format, t)}</span>
                      <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-ds-faint">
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
              <Save className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <span className={`ml-1 inline-flex min-w-[64px] justify-center rounded-lg px-2.5 py-1 text-[11.5px] font-semibold ${
              readOnly
                ? 'bg-slate-500/12 text-slate-700 dark:text-slate-300'
                : saveStatus === 'error'
                ? 'bg-red-500/12 text-red-600 dark:text-red-300'
                : saveStatus === 'dirty'
                  ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                  : saveStatus === 'saving'
                    ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                    : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
            }`}>
              {saveLabel}
            </span>
          </div>
        </div>
      </header>
    </div>
  )
}
