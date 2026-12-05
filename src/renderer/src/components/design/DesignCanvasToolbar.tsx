import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Circle,
  Copy,
  Download,
  Group,
  ImagePlus,
  Loader2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Shapes,
  Share2,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Ungroup,
  Upload
} from 'lucide-react'
import type { DesignPage } from '@shared/design-document'
import type { DesignTool } from '../../design/design-workspace-store'

const TOOL_BUTTONS: ReadonlyArray<{ tool: DesignTool; icon: typeof Square; labelKey: string }> = [
  { tool: 'select', icon: MousePointer2, labelKey: 'designToolSelect' },
  { tool: 'rect', icon: Square, labelKey: 'designToolRect' },
  { tool: 'ellipse', icon: Circle, labelKey: 'designToolEllipse' },
  { tool: 'line', icon: Minus, labelKey: 'designToolLine' },
  { tool: 'text', icon: Type, labelKey: 'designToolText' }
]

type Props = {
  activeTool: DesignTool
  activePage: DesignPage | undefined
  sidebarTab: 'assistant' | 'properties' | 'layers' | 'shapes'
  selectedElementCount: number
  hasGroupSelection: boolean
  historyUndoCount: number
  historyRedoCount: number
  importing: boolean
  importingImage: boolean
  aiImageOpen: boolean
  aiImageGenerating: boolean
  exporting: 'pptx' | 'png' | 'svg' | 'write' | null
  onToolClick: (tool: DesignTool) => void
  onImportImage: () => void
  onToggleAiImage: () => void
  onOpenShapes: () => void
  onGroup: () => void
  onUngroup: () => void
  onDuplicate: () => void
  onRemoveSelected: () => void
  onUndo: () => void
  onRedo: () => void
  onSetDisplayMode: (pageId: string, mode: 'editable' | 'fidelity') => void
  onImportPptx: () => void
  onExportPptx: () => void
  onExportImage: (format: 'png' | 'svg') => void
  onInsertIntoWrite: () => void
  onNewDocument: () => void
}

export function DesignCanvasToolbar({
  activeTool,
  activePage,
  sidebarTab,
  selectedElementCount,
  hasGroupSelection,
  historyUndoCount,
  historyRedoCount,
  importing,
  importingImage,
  aiImageOpen,
  aiImageGenerating,
  exporting,
  onToolClick,
  onImportImage,
  onToggleAiImage,
  onOpenShapes,
  onGroup,
  onUngroup,
  onDuplicate,
  onRemoveSelected,
  onUndo,
  onRedo,
  onSetDisplayMode,
  onImportPptx,
  onExportPptx,
  onExportImage,
  onInsertIntoWrite,
  onNewDocument
}: Props): ReactElement {
  const { t } = useTranslation('common')

  return (
    <div
      data-testid="free-canvas-toolbar"
      className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-ds-border-muted px-3"
    >
      {TOOL_BUTTONS.map(({ tool, icon: Icon, labelKey }) => (
        <button
          key={tool}
          type="button"
          onClick={() => onToolClick(tool)}
          className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
            activeTool === tool
              ? 'bg-accent/15 text-accent'
              : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
          }`}
          title={t(labelKey)}
          aria-label={t(labelKey)}
        >
          <Icon className="h-4 w-4" strokeWidth={1.85} />
        </button>
      ))}
      <button
        type="button"
        onClick={onImportImage}
        disabled={importingImage}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
        title={t('designImportImage')}
        aria-label={t('designImportImage')}
      >
        {importingImage ? (
          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.85} />
        ) : (
          <ImagePlus className="h-4 w-4" strokeWidth={1.85} />
        )}
      </button>
      <button
        type="button"
        onClick={onToggleAiImage}
        disabled={aiImageGenerating}
        className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] transition ${
          aiImageOpen
            ? 'bg-accent/15 text-accent'
            : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
        } disabled:cursor-not-allowed disabled:opacity-40`}
        title={t('designAiImageGenerate')}
        aria-label={t('designAiImageGenerate')}
      >
        {aiImageGenerating ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
        ) : (
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
        )}
        <span className="hidden xl:inline">{t('designAiImageGenerate')}</span>
      </button>
      <div className="mx-1 h-5 w-px bg-ds-border-muted" />
      <button
        type="button"
        onClick={onOpenShapes}
        className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
          sidebarTab === 'shapes'
            ? 'bg-accent/15 text-accent'
            : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
        }`}
        title={t('designPresetShapes')}
        aria-label={t('designPresetShapes')}
      >
        <Shapes className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        onClick={onGroup}
        disabled={selectedElementCount < 2}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designGroup')}
        aria-label={t('designGroup')}
      >
        <Group className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        onClick={onUngroup}
        disabled={!hasGroupSelection}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designUngroup')}
        aria-label={t('designUngroup')}
      >
        <Ungroup className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        onClick={onDuplicate}
        disabled={selectedElementCount === 0}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designDuplicateSelected')}
        aria-label={t('designDuplicateSelected')}
      >
        <Copy className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        onClick={onRemoveSelected}
        disabled={selectedElementCount === 0}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-red-500/10 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designDeleteSelected')}
        aria-label={t('designDeleteSelected')}
      >
        <Trash2 className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <div className="mx-1 h-5 w-px bg-ds-border-muted" />
      <button
        type="button"
        onClick={onUndo}
        disabled={historyUndoCount === 0}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designUndo')}
        aria-label={t('designUndo')}
      >
        <Undo2 className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        onClick={onRedo}
        disabled={historyRedoCount === 0}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
        title={t('designRedo')}
        aria-label={t('designRedo')}
      >
        <Redo2 className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <div className="ml-auto flex items-center gap-1">
        {activePage?.fidelityImageAssetId ? (
          <div
            className="flex h-7 items-center gap-0.5 rounded-lg border border-ds-border bg-ds-card p-0.5"
            title={t('designDisplayModeHint')}
          >
            <button
              type="button"
              onClick={() => onSetDisplayMode(activePage.id, 'editable')}
              className={`rounded-md px-2 py-0.5 text-[11.5px] transition ${
                activePage.displayMode !== 'fidelity'
                  ? 'bg-accent/15 font-medium text-accent'
                  : 'text-ds-faint hover:text-ds-ink'
              }`}
            >
              {t('designEditableMode')}
            </button>
            <button
              type="button"
              onClick={() => onSetDisplayMode(activePage.id, 'fidelity')}
              className={`rounded-md px-2 py-0.5 text-[11.5px] transition ${
                activePage.displayMode === 'fidelity'
                  ? 'bg-accent/15 font-medium text-accent'
                  : 'text-ds-faint hover:text-ds-ink'
              }`}
            >
              {t('designFidelityMode')}
            </button>
          </div>
        ) : null}
        <button
          type="button"
          onClick={onImportPptx}
          disabled={importing}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designImportPptx')}
          aria-label={t('designImportPptx')}
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
          ) : (
            <Upload className="h-3.5 w-3.5" strokeWidth={1.85} />
          )}
          <span className="text-[12px]">{t('designImportPptx')}</span>
        </button>
        <button
          type="button"
          onClick={onExportPptx}
          disabled={exporting !== null}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designExportPptx')}
          aria-label={t('designExportPptx')}
        >
          {exporting === 'pptx' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
          ) : (
            <Download className="h-3.5 w-3.5" strokeWidth={1.85} />
          )}
          <span className="text-[12px]">{t('designExportPptx')}</span>
        </button>
        <button
          type="button"
          onClick={() => onExportImage('png')}
          disabled={exporting !== null}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designExportPng')}
          aria-label={t('designExportPng')}
        >
          {exporting === 'png' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
          ) : (
            <Download className="h-3.5 w-3.5" strokeWidth={1.85} />
          )}
          <span className="text-[12px]">PNG</span>
        </button>
        <button
          type="button"
          onClick={() => onExportImage('svg')}
          disabled={exporting !== null}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designExportSvg')}
          aria-label={t('designExportSvg')}
        >
          {exporting === 'svg' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
          ) : (
            <Download className="h-3.5 w-3.5" strokeWidth={1.85} />
          )}
          <span className="text-[12px]">SVG</span>
        </button>
        <button
          type="button"
          onClick={onInsertIntoWrite}
          disabled={exporting !== null}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designInsertWrite')}
          aria-label={t('designInsertWrite')}
        >
          {exporting === 'write' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
          ) : (
            <Share2 className="h-3.5 w-3.5" strokeWidth={1.85} />
          )}
          <span className="text-[12px]">{t('designInsertWrite')}</span>
        </button>
        <button
          type="button"
          onClick={onNewDocument}
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          title={t('designNewDocument')}
          aria-label={t('designNewDocument')}
        >
          <Plus className="h-4 w-4" strokeWidth={1.85} />
          <span className="text-[12px]">{t('designNew')}</span>
        </button>
      </div>
    </div>
  )
}
