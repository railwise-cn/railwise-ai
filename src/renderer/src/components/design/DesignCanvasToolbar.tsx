import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Circle,
  Copy,
  Download,
  FileCode2,
  Grid3x3,
  Group,
  ImagePlus,
  Loader2,
  Minus,
  MoreHorizontal,
  MousePointer2,
  PanelRight,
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
import {
  ENGINEERING_SCALE_DENOMINATORS,
  type EngineeringScaleDenominator
} from '@shared/survey-design-symbols'
import type { DesignTool } from '../../design/design-workspace-store'
import {
  setDesignEngineeringGrid,
  toggleDesignEngineeringGrid,
  useDesignEngineeringGrid
} from './DesignCanvas'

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
  inspectorOpen?: boolean
  selectedElementCount: number
  hasGroupSelection: boolean
  historyUndoCount: number
  historyRedoCount: number
  importing: boolean
  importingImage: boolean
  aiImageOpen: boolean
  aiImageGenerating: boolean
  exporting: 'pptx' | 'png' | 'svg' | 'write' | null
  engineeringGridEnabled?: boolean
  engineeringScale?: EngineeringScaleDenominator
  onToggleEngineeringGrid?: () => void
  onChangeEngineeringScale?: (scale: EngineeringScaleDenominator) => void
  onToolClick: (tool: DesignTool) => void
  onImportImage: () => void
  onToggleAiImage: () => void
  onOpenShapes: () => void
  onToggleInspector?: () => void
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
  onInsertSvgIntoWrite?: () => void
  onNewDocument: () => void
}

export function DesignCanvasToolbar({
  activeTool,
  activePage,
  sidebarTab,
  inspectorOpen = true,
  selectedElementCount,
  hasGroupSelection,
  historyUndoCount,
  historyRedoCount,
  importing,
  importingImage,
  aiImageOpen,
  aiImageGenerating,
  exporting,
  engineeringGridEnabled,
  engineeringScale,
  onToggleEngineeringGrid,
  onChangeEngineeringScale,
  onToolClick,
  onImportImage,
  onToggleAiImage,
  onOpenShapes,
  onToggleInspector,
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
  onInsertSvgIntoWrite,
  onNewDocument
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const sharedGrid = useDesignEngineeringGrid()
  const gridEnabled = engineeringGridEnabled ?? sharedGrid.enabled
  const gridScale = engineeringScale ?? sharedGrid.scale

  const handleToggleGrid = (): void => {
    if (onToggleEngineeringGrid) onToggleEngineeringGrid()
    else toggleDesignEngineeringGrid()
  }

  const handleChangeScale = (nextScale: EngineeringScaleDenominator): void => {
    if (onChangeEngineeringScale) onChangeEngineeringScale(nextScale)
    else setDesignEngineeringGrid({ enabled: true, scale: nextScale })
  }

  const handleInsertLinkedSvg = (): void => {
    if (onInsertSvgIntoWrite) {
      onInsertSvgIntoWrite()
      return
    }
    window.dispatchEvent(new CustomEvent('workwise:design-insert-write-svg'))
  }

  useEffect(() => {
    if (!moreMenuOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [moreMenuOpen])

  return (
    <div
      data-testid="free-canvas-toolbar"
      className="relative flex h-10 shrink-0 items-center gap-1 border-b border-ds-border-muted bg-ds-card px-3"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TOOL_BUTTONS.map(({ tool, icon: Icon, labelKey }) => (
          <button
            key={tool}
            type="button"
            data-testid={`design-tool-${tool}`}
            onClick={() => onToolClick(tool)}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
              activeTool === tool
                ? 'bg-accent/15 text-accent'
                : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
            }`}
            title={t(labelKey)}
            aria-label={t(labelKey)}
          >
            <Icon className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          </button>
        ))}
        <button
          type="button"
          data-testid="design-import-image-btn"
          onClick={onImportImage}
          disabled={importingImage}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designImportImage')}
          aria-label={t('designImportImage')}
        >
          {importingImage ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.85} />
          ) : (
            <ImagePlus className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          )}
        </button>
        <button
          type="button"
          data-testid="design-ai-image-btn"
          onClick={onToggleAiImage}
          disabled={aiImageGenerating}
          className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] transition ${
            aiImageOpen
              ? 'bg-accent/15 text-accent'
              : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
          } disabled:cursor-not-allowed disabled:opacity-40`}
          title={t('designAiImageGenerate')}
          aria-label={t('designAiImageGenerate')}
        >
          {aiImageGenerating ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.85} />
          ) : (
            <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
          )}
          <span className="design-toolbar-label">{t('designAiImageGenerate')}</span>
        </button>
        <div className="mx-1 h-5 w-px shrink-0 bg-ds-border-muted" />
        <button
          type="button"
          data-testid="design-open-shapes-btn"
          onClick={onOpenShapes}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
            sidebarTab === 'shapes'
              ? 'bg-accent/15 text-accent'
              : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
          }`}
          title={t('designPresetShapes')}
          aria-label={t('designPresetShapes')}
        >
          <Shapes className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <button
          type="button"
          data-testid="design-engineering-scale-toggle"
          onClick={handleToggleGrid}
          aria-pressed={gridEnabled}
          aria-label="工程比例尺网格"
          title="切换工程比例尺坐标网格与实景坐标读数"
          className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] transition ${
            gridEnabled
              ? 'bg-accent/15 font-medium text-accent'
              : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
          }`}
        >
          <Grid3x3 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
          <span className="design-toolbar-label">工程比例尺网格</span>
        </button>
        {gridEnabled ? (
          <select
            data-testid="design-engineering-scale-select"
            aria-label="工程比例尺"
            value={gridScale}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10) as EngineeringScaleDenominator
              if (ENGINEERING_SCALE_DENOMINATORS.includes(parsed)) {
                handleChangeScale(parsed)
              }
            }}
            className="h-7 shrink-0 rounded-md border border-ds-border bg-ds-main px-1.5 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
          >
            {ENGINEERING_SCALE_DENOMINATORS.map((denom) => (
              <option key={denom} value={denom}>
                1:{denom}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          data-testid="design-group-btn"
          onClick={onGroup}
          disabled={selectedElementCount < 2}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designGroup')}
          aria-label={t('designGroup')}
        >
          <Group className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <button
          type="button"
          data-testid="design-ungroup-btn"
          onClick={onUngroup}
          disabled={!hasGroupSelection}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designUngroup')}
          aria-label={t('designUngroup')}
        >
          <Ungroup className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <button
          type="button"
          data-testid="design-duplicate-btn"
          onClick={onDuplicate}
          disabled={selectedElementCount === 0}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designDuplicateSelected')}
          aria-label={t('designDuplicateSelected')}
        >
          <Copy className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <button
          type="button"
          data-testid="design-delete-btn"
          onClick={onRemoveSelected}
          disabled={selectedElementCount === 0}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-red-500/10 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designDeleteSelected')}
          aria-label={t('designDeleteSelected')}
        >
          <Trash2 className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <div className="mx-1 h-5 w-px shrink-0 bg-ds-border-muted" />
        <button
          type="button"
          data-testid="design-undo-btn"
          onClick={onUndo}
          disabled={historyUndoCount === 0}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designUndo')}
          aria-label={t('designUndo')}
        >
          <Undo2 className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        <button
          type="button"
          data-testid="design-redo-btn"
          onClick={onRedo}
          disabled={historyRedoCount === 0}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
          title={t('designRedo')}
          aria-label={t('designRedo')}
        >
          <Redo2 className="h-4 w-4 shrink-0" strokeWidth={1.85} />
        </button>
        {activePage?.fidelityImageAssetId ? (
          <div
            className="ml-1 flex h-7 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border bg-ds-card p-0.5"
            title={t('designDisplayModeHint')}
          >
            <button
              type="button"
              onClick={() => onSetDisplayMode(activePage.id, 'editable')}
              aria-label={t('designEditableMode')}
              className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] transition ${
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
              aria-label={t('designFidelityMode')}
              className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] transition ${
                activePage.displayMode === 'fidelity'
                  ? 'bg-accent/15 font-medium text-accent'
                  : 'text-ds-faint hover:text-ds-ink'
              }`}
            >
              {t('designFidelityMode')}
            </button>
          </div>
        ) : null}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
        <button
          type="button"
          data-testid="design-import-pptx-btn"
          onClick={onImportPptx}
          disabled={importing}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designImportPptx')}
          aria-label={t('designImportPptx')}
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.85} />
          ) : (
            <Upload className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
          )}
          <span className="design-toolbar-label text-[12px]">{t('designImportPptx')}</span>
        </button>
        <button
          type="button"
          data-testid="design-export-pptx-btn"
          onClick={onExportPptx}
          disabled={exporting !== null}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          title={t('designExportPptx')}
          aria-label={t('designExportPptx')}
        >
          {exporting === 'pptx' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.85} />
          ) : (
            <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
          )}
          <span className="design-toolbar-label text-[12px]">{t('designExportPptx')}</span>
        </button>
        <div className="relative shrink-0" ref={moreMenuRef}>
          <button
            type="button"
            data-testid="design-more-actions-btn"
            onClick={() => setMoreMenuOpen((open) => !open)}
            disabled={exporting !== null}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-40 ${
              moreMenuOpen
                ? 'bg-accent/15 text-accent'
                : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
            }`}
            title={t('writeMoreActions')}
            aria-label={t('writeMoreActions')}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
          >
            {exporting === 'png' || exporting === 'svg' || exporting === 'write' ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.85} />
            ) : (
              <MoreHorizontal className="h-4 w-4 shrink-0" strokeWidth={1.85} />
            )}
          </button>
          {moreMenuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-full z-40 mt-1 w-64 rounded-lg border border-ds-border bg-ds-card p-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                data-testid="design-export-png-btn"
                aria-label={t('designExportPng')}
                disabled={exporting !== null}
                onClick={() => {
                  setMoreMenuOpen(false)
                  onExportImage('png')
                }}
                className="flex min-h-8 w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                title={t('designExportPng')}
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.85} />
                <span>PNG</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="design-export-svg-btn"
                aria-label={t('designExportSvg')}
                disabled={exporting !== null}
                onClick={() => {
                  setMoreMenuOpen(false)
                  onExportImage('svg')
                }}
                className="flex min-h-8 w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                title={t('designExportSvg')}
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.85} />
                <span>SVG</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="design-insert-write-png"
                aria-label={t('designInsertWrite')}
                disabled={exporting !== null}
                onClick={() => {
                  setMoreMenuOpen(false)
                  onInsertIntoWrite()
                }}
                className="flex min-h-8 w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                title={t('designInsertWrite')}
              >
                <Share2 className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.85} />
                <span>{t('designInsertWrite')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="design-insert-write-svg"
                aria-label="以矢量 SVG 插入写作（支持联动更新）"
                disabled={exporting !== null}
                onClick={() => {
                  setMoreMenuOpen(false)
                  handleInsertLinkedSvg()
                }}
                className="flex min-h-8 w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                title="以矢量 SVG 插入写作（支持联动更新）"
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.85} />
                <span>以矢量 SVG 插入写作（支持联动更新）</span>
              </button>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          data-testid="design-new-document-btn"
          onClick={onNewDocument}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          title={t('designNewDocument')}
          aria-label={t('designNewDocument')}
        >
          <Plus className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          <span className="design-toolbar-label text-[12px]">{t('designNew')}</span>
        </button>
        {onToggleInspector ? (
          <button
            type="button"
            data-testid="design-toggle-inspector-btn"
            onClick={onToggleInspector}
            aria-pressed={inspectorOpen}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
              inspectorOpen
                ? 'bg-accent/15 text-accent'
                : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
            }`}
            title={t('designPptxTogglePanels')}
            aria-label={t('designPptxTogglePanels')}
          >
            <PanelRight className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          </button>
        ) : null}
      </div>
    </div>
  )
}
