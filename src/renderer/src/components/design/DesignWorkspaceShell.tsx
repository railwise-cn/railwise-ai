import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import {
  Download,
  ExternalLink,
  FolderOpen,
  Layers,
  Loader2,
  Palette,
  Plus,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X
} from 'lucide-react'
import { parsePresetPathsFromSvg } from '@shared/design-svg-parser'
import type {
  DesignCanvasFormat,
  DesignDocumentV1,
  DesignImportDiagnostic,
  DesignPage
} from '@shared/design-document'
import type { DesignCanvasCommandV1 } from '@shared/design-workspace'
import { useDesignWorkspaceStore, type DesignTool } from '../../design/design-workspace-store'
import { rememberActiveDesignDocument } from '../../design/design-thread-registry'
import { SurveyDraftEditorNotice } from '../engineering/SurveyDraftEditorNotice'
import { DesignCanvas } from './DesignCanvas'
import { DesignAssistantPanel, designAssistantScopeKey } from './DesignAssistantPanel'
import { DesignCanvasToolbar } from './DesignCanvasToolbar'
import { DesignHeaderBar } from './DesignHeaderBar'
import { DesignLayersPanel } from './DesignLayersPanel'
import { DesignNewDocumentDialog, type DesignNewDocumentOptions } from './DesignNewDocumentDialog'
import { DesignPageBar } from './DesignPageBar'
import { DesignPropertiesPanel } from './DesignPropertiesPanel'
import { DesignShapeLibraryPanel } from './DesignShapeLibraryPanel'
import {
  buildDesignStarterDocument,
  DESIGN_STARTER_TEMPLATES,
  type DesignStarterTemplateId
} from './design-starter-templates'
import { PptxEditorAdapter, type NativePptxController } from './PptxEditorAdapter'
import type { DesignEditorMode } from './design-editor-mode'
import { useDesignExport } from './useDesignExport'
import { useDesignPersistence, type DesignNotice } from './useDesignPersistence'

export type DesignWorkspaceViewProps = {
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  onOpenWrite: () => void
  workspaceRoot: string
}

/**
 * Design 工作区主壳组件（由 6 个专注子模块协作组成）。
 */
export function DesignWorkspaceShell({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onOpenWrite,
  workspaceRoot
}: DesignWorkspaceViewProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const {
    document,
    activeTool,
    createNewDocument,
    addDefaultElement,
    addPresetElement,
    removeSelectedElements,
    setActiveTool,
    selectedElementIds,
    undo,
    redo,
    historyUndoCount,
    historyRedoCount,
    activePageId,
    addPage,
    movePage,
    removePage,
    setActivePage,
    setPageDisplayMode,
    persistedRevision,
    saveState,
    saveError,
    loadDocument,
    assetDataUrls,
    addImageAsset,
    groupSelectedElements,
    ungroupSelectedElements,
    duplicateSelectedElements,
    copySelectedElements,
    pasteClipboardElements,
    selectAll,
    clearSelection,
    updateSelectedElements
  } = useDesignWorkspaceStore(
    useShallow((s) => ({
      document: s.document,
      activeTool: s.activeTool,
      createNewDocument: s.createNewDocument,
      addDefaultElement: s.addDefaultElement,
      addPresetElement: s.addPresetElement,
      removeSelectedElements: s.removeSelectedElements,
      setActiveTool: s.setActiveTool,
      selectedElementIds: s.selectedElementIds,
      undo: s.undo,
      redo: s.redo,
      historyUndoCount: s.history.undoStack.length,
      historyRedoCount: s.history.redoStack.length,
      activePageId: s.activePageId,
      addPage: s.addPage,
      movePage: s.movePage,
      removePage: s.removePage,
      setActivePage: s.setActivePage,
      setPageDisplayMode: s.setPageDisplayMode,
      persistedRevision: s.persistedRevision,
      saveState: s.saveState,
      saveError: s.saveError,
      loadDocument: s.loadDocument,
      assetDataUrls: s.assetDataUrls,
      addImageAsset: s.addImageAsset,
      groupSelectedElements: s.groupSelectedElements,
      ungroupSelectedElements: s.ungroupSelectedElements,
      duplicateSelectedElements: s.duplicateSelectedElements,
      copySelectedElements: s.copySelectedElements,
      pasteClipboardElements: s.pasteClipboardElements,
      selectAll: s.selectAll,
      clearSelection: s.clearSelection,
      updateSelectedElements: s.updateSelectedElements
    }))
  )

  const editorMode: DesignEditorMode = document?.documentKind === 'pptx' || document?.pptx ? 'pptx' : 'canvas'
  const nativeControllerRef = useRef<NativePptxController | null>(null)
  const pendingOperationRef = useRef(false)

  const [newDocDialogOpen, setNewDocDialogOpen] = useState(false)
  const [importingImage, setImportingImage] = useState(false)
  const [aiImageOpen, setAiImageOpen] = useState(false)
  const [aiImagePrompt, setAiImagePrompt] = useState('')
  const [aiImageGenerating, setAiImageGenerating] = useState(false)
  const [presetShapes, setPresetShapes] = useState<string[]>([])
  const [renderingPreset, setRenderingPreset] = useState(false)
  const [operationNotice, setOperationNotice] = useState<DesignNotice | null>(null)
  const [nativeDirty, setNativeDirty] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'assistant' | 'properties' | 'layers' | 'shapes'>('assistant')
  const [canvasInspectorOpen, setCanvasInspectorOpen] = useState(() => window.innerWidth >= 900)
  const [pptxSlidesRailOpen, setPptxSlidesRailOpen] = useState(() => window.innerWidth >= 900)
  const [pptxPanelsOpen, setPptxPanelsOpen] = useState(false)

  const handleNativeController = useCallback((controller: NativePptxController | null) => {
    nativeControllerRef.current = controller
  }, [])

  const handleNativeDirty = useCallback((dirty: boolean) => {
    useDesignWorkspaceStore.setState({ nativeDirty: dirty })
    setNativeDirty(dirty)
  }, [])

  useEffect(() => {
    setNativeDirty(false)
  }, [document?.id])

  const resetExportRef = useRef<() => void>(() => undefined)
  const handleScopeChanged = useCallback(() => {
    setOperationNotice(null)
    resetExportRef.current()
  }, [])

  const handleOpenNewDialog = useCallback(() => setNewDocDialogOpen(true), [])
  const handleDocumentClosed = useCallback(() => setNativeDirty(false), [])

  const {
    restoring,
    closingDocument,
    savedDocuments,
    assistantCommandNotice,
    refreshSavedDocuments,
    flushDesignSave,
    handleCloseDocument,
    handleOpenSavedDocument,
    enqueueCanvasCommands
  } = useDesignPersistence({
    workspaceRoot,
    document,
    activePageId,
    persistedRevision,
    editorMode,
    nativeDirty,
    nativeControllerRef,
    pendingOperationRef,
    onOpenNewDialog: handleOpenNewDialog,
    onDocumentClosed: handleDocumentClosed,
    onScopeChanged: handleScopeChanged,
    setOperationNotice
  })

  const {
    importing,
    exporting,
    exportArtifact,
    artifactAction,
    artifactActionError,
    resetExportState,
    handleImportPptx,
    handleExportPptx,
    handleExportImage,
    handleArtifactAction,
    handleInsertIntoWrite
  } = useDesignExport({
    workspaceRoot,
    document,
    editorMode,
    assetDataUrls,
    nativeControllerRef,
    flushDesignSave,
    onOpenWrite,
    setOperationNotice
  })
  resetExportRef.current = resetExportState

  pendingOperationRef.current =
    restoring || importing || importingImage || closingDocument || exporting !== null

  const activePage = useMemo<DesignPage | undefined>(
    () => (document && activePageId ? document.pages.find((page) => page.id === activePageId) : undefined),
    [activePageId, document]
  )
  const hasGroupSelection = useMemo(
    () =>
      selectedElementIds.some(
        (id) => activePage?.elements.find((element) => element.id === id)?.type === 'group'
      ),
    [activePage, selectedElementIds]
  )
  const isFlatImagePage = useMemo(() => {
    if (!activePage || activePage.elements.length === 0) return false
    const hasFullPageImage = activePage.elements.some(
      (element) =>
        element.type === 'image' &&
        element.w >= activePage.width * 0.9 &&
        element.h >= activePage.height * 0.9
    )
    const hasVisibleVector = activePage.elements.some((element) => {
      if (element.type === 'text') return Boolean(element.text?.trim())
      if (element.type === 'path') return Boolean(element.pathData)
      if (element.type === 'ellipse' || element.type === 'line') return true
      if (element.type === 'rect') {
        return (element.opacity ?? 1) > 0 && Boolean(element.fill || element.stroke)
      }
      return false
    })
    return hasFullPageImage && !hasVisibleVector
  }, [activePage])

  const nativeDiagnostics = useMemo<DesignImportDiagnostic[]>(() => {
    const report = document?.pptx?.importReport
    if (!report) return document?.importReport?.diagnostics ?? []
    return [
      ...report.errors.map((message) => ({ code: 'native-error', severity: 'error' as const, message })),
      ...report.warnings.map((message) => ({ code: 'native-warning', severity: 'warning' as const, message })),
      ...report.pages.flatMap((page) =>
        page.warnings.map((message) => ({
          code: 'native-page',
          severity: 'warning' as const,
          pageNumber: page.pageIndex + 1,
          message
        }))
      ),
      ...report.objects
        .filter((object) => object.reason)
        .map((object) => ({
          code: 'native-object',
          severity: object.support === 'failed' ? ('error' as const) : ('warning' as const),
          pageNumber: object.pageIndex + 1,
          elementId: object.id,
          message: `${object.id}: ${object.reason}`
        }))
    ]
  }, [document?.pptx?.importReport, document?.importReport?.diagnostics])

  const handleToolClick = (tool: DesignTool): void => {
    if (tool === 'select') {
      setActiveTool('select')
    } else {
      addDefaultElement(tool)
      setActiveTool('select')
    }
  }

  const handleImportImage = async (): Promise<void> => {
    const currentDocument = useDesignWorkspaceStore.getState().document
    if (
      importingImage ||
      !workspaceRoot ||
      !currentDocument ||
      typeof window.workwise?.importDesignImageAsset !== 'function'
    ) {
      return
    }
    setImportingImage(true)
    try {
      const result = await window.workwise.importDesignImageAsset({
        workspaceRoot,
        documentId: currentDocument.id
      })
      if (result.ok && result.asset && result.dataUrl) {
        addImageAsset(result.asset, result.dataUrl)
      } else if (!result.canceled) {
        setOperationNotice({
          tone: 'error',
          message: result.message || t('designImageImportFailed')
        })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setImportingImage(false)
    }
  }

  const handleGenerateCanvasAiImage = async (): Promise<void> => {
    const currentDocument = useDesignWorkspaceStore.getState().document
    const prompt = aiImagePrompt.trim()
    if (
      aiImageGenerating ||
      !prompt ||
      !workspaceRoot ||
      !currentDocument ||
      typeof window.workwise?.generateDesignImageAsset !== 'function'
    ) {
      return
    }
    setAiImageGenerating(true)
    try {
      const result = await window.workwise.generateDesignImageAsset({
        workspaceRoot,
        documentId: currentDocument.id,
        prompt
      })
      if (result.ok && result.asset && result.dataUrl) {
        addImageAsset(result.asset, result.dataUrl)
        setAiImagePrompt('')
        setAiImageOpen(false)
      } else {
        setOperationNotice({
          tone: 'error',
          message: result.message || t('designImageImportFailed')
        })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setAiImageGenerating(false)
    }
  }

  const loadPresetShapes = async (): Promise<void> => {
    if (presetShapes.length > 0) return
    if (typeof window.workwise?.listPresetShapes !== 'function') return
    const shapes = await window.workwise.listPresetShapes()
    setPresetShapes(shapes)
  }

  const handleInsertPreset = async (presetName: string): Promise<void> => {
    if (renderingPreset || typeof window.workwise?.renderPresetShape !== 'function') return
    setRenderingPreset(true)
    try {
      const page = useDesignWorkspaceStore.getState().getActivePage()
      const cx = page ? Math.round(page.width / 2 - 100) : 540
      const cy = page ? Math.round(page.height / 2 - 75) : 285
      const result = await window.workwise.renderPresetShape({
        presetName,
        x: 0,
        y: 0,
        w: 200,
        h: 150,
        fill: '#1E3A5F'
      })
      if (result.ok && result.svg) {
        const presetPaths = parsePresetPathsFromSvg(result.svg)
        const pathData = presetPaths[0]?.d ?? ''
        if (presetPaths.length === 0) {
          setOperationNotice({ tone: 'error', message: t('designPresetInsertFailed') })
          return
        }
        addPresetElement({
          presetName,
          pathData,
          presetPaths,
          x: cx,
          y: cy,
          w: 200,
          h: 150,
          fill: '1E3A5F'
        })
      } else {
        setOperationNotice({
          tone: 'error',
          message: result.message || t('designPresetInsertFailed')
        })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setRenderingPreset(false)
    }
  }

  // Free-canvas keyboard shortcuts: Undo/Redo, Copy/Paste, Delete, Cmd+D/G/Shift+G/A/S, Esc, Arrow nudge
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!document || editorMode === 'pptx') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (mod && !event.shiftKey && key === 'z') {
        event.preventDefault()
        undo()
      } else if ((mod && event.shiftKey && key === 'z') || (mod && !event.shiftKey && key === 'y')) {
        event.preventDefault()
        redo()
      } else if (mod && !event.shiftKey && key === 's') {
        event.preventDefault()
        void flushDesignSave()
      } else if (mod && !event.shiftKey && key === 'c') {
        if (useDesignWorkspaceStore.getState().selectedElementIds.length > 0) {
          event.preventDefault()
          copySelectedElements()
        }
      } else if (mod && !event.shiftKey && key === 'v') {
        if (useDesignWorkspaceStore.getState().clipboardElements.length > 0) {
          event.preventDefault()
          pasteClipboardElements()
        }
      } else if (mod && !event.shiftKey && key === 'd') {
        event.preventDefault()
        duplicateSelectedElements()
      } else if (mod && !event.shiftKey && key === 'a') {
        event.preventDefault()
        selectAll()
      } else if (mod && !event.shiftKey && key === 'g') {
        event.preventDefault()
        groupSelectedElements()
      } else if (mod && event.shiftKey && key === 'g') {
        event.preventDefault()
        ungroupSelectedElements()
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (useDesignWorkspaceStore.getState().selectedElementIds.length > 0) {
          event.preventDefault()
          removeSelectedElements()
        }
      } else if (event.key === 'Escape') {
        clearSelection()
      } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        const state = useDesignWorkspaceStore.getState()
        const page = state.getActivePage()
        if (!page || state.selectedElementIds.length === 0) return
        event.preventDefault()
        const step = event.shiftKey ? 10 : 1
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        for (const id of state.selectedElementIds) {
          const el = page.elements.find((item) => item.id === id)
          if (el && !el.locked) {
            state.updateElement(id, { x: el.x + dx, y: el.y + dy })
          }
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    clearSelection,
    copySelectedElements,
    document,
    duplicateSelectedElements,
    editorMode,
    flushDesignSave,
    groupSelectedElements,
    pasteClipboardElements,
    redo,
    removeSelectedElements,
    selectAll,
    undo,
    ungroupSelectedElements,
    updateSelectedElements
  ])

  return (
    <div className="design-workspace-shell ds-opaque-work-surface ds-no-drag relative flex h-full min-h-0 flex-col bg-ds-main">
      <SurveyDraftEditorNotice workspace={workspaceRoot} documentId={document?.id} save={flushDesignSave} />
      <DesignHeaderBar
        leftSidebarCollapsed={leftSidebarCollapsed}
        onToggleLeftSidebar={onToggleLeftSidebar}
        document={document}
        editorMode={editorMode}
        savedDocuments={savedDocuments}
        restoring={restoring}
        saveState={saveState}
        saveError={saveError}
        nativeDirty={nativeDirty}
        closingDocument={closingDocument}
        importing={importing}
        onOpenSavedDocument={(id) => void handleOpenSavedDocument(id)}
        onCloseDocument={() => void handleCloseDocument()}
        onImportPptx={() => void handleImportPptx()}
        onInsertIntoWrite={() => void handleInsertIntoWrite()}
        onOpenWriteAfterSave={() =>
          void flushDesignSave().then((saved) => {
            if (saved) onOpenWrite()
          })
        }
      />

      {!document && restoring ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-ds-faint">
          <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
        </div>
      ) : !document ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6 md:p-8">
          <div className="w-full max-w-[820px] text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10">
              <Palette className="h-7 w-7 text-accent" strokeWidth={1.6} />
            </div>
            <h2 className="mb-2 text-lg font-semibold text-ds-ink">{t('designEmptyTitle')}</h2>
            <p className="mx-auto mb-5 max-w-md text-[13px] leading-relaxed text-ds-faint">{t('designEmptyHint')}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setNewDocDialogOpen(true)}
                className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-[13px] font-semibold text-white transition hover:brightness-105"
              >
                <Plus className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                {t('designNewDocument')}
              </button>
              <button
                type="button"
                onClick={() => void handleImportPptx()}
                disabled={importing}
                className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-4 text-[13px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                <Upload className="h-4 w-4 shrink-0" />
                {importing ? t('designImporting') : t('designImportPptx')}
              </button>
            </div>

            <div className="mt-8 text-left">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[12px] font-semibold tracking-wide text-ds-muted">
                  {t('designStarterTemplatesHeading')}
                </span>
                <span className="text-[11px] text-ds-faint">{t('designStarterTemplatesHint')}</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {DESIGN_STARTER_TEMPLATES.map((tpl) => {
                  const handlePickTemplate = (): void => {
                    const starterDoc = buildDesignStarterDocument(tpl.id as DesignStarterTemplateId, isZh)
                    loadDocument(starterDoc, { persistedRevision: null })
                    if (workspaceRoot.trim()) {
                      rememberActiveDesignDocument(workspaceRoot, starterDoc.id)
                    }
                    window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
                  }
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      data-testid={`design-starter-${tpl.id}`}
                      onClick={handlePickTemplate}
                      className="group flex flex-col overflow-hidden rounded-xl border border-ds-border bg-ds-card text-left transition hover:border-accent/45 hover:shadow-sm"
                    >
                      <div className="relative flex h-24 w-full items-center justify-center border-b border-ds-border-muted bg-ds-subtle/70 px-4">
                        {tpl.id === 'monitoring-layout' ? (
                          <svg viewBox="0 0 180 86" className="h-20 w-full" aria-hidden="true">
                            <rect x="6" y="24" width="168" height="54" rx="4" fill="#E2E8F0" opacity="0.55" />
                            <line x1="6" y1="24" x2="174" y2="24" stroke="#475569" strokeWidth="2" />
                            <circle cx="62" cy="54" r="18" fill="#E0F2FE" stroke="#0284C7" strokeWidth="2.5" />
                            <line x1="48" y1="54" x2="76" y2="54" stroke="#DC2626" strokeWidth="1.8" />
                            <rect x="114" y="24" width="46" height="30" fill="#FEF3C7" stroke="#D97706" strokeWidth="1.5" strokeDasharray="3 2" />
                            <circle cx="32" cy="24" r="3" fill="#EF4444" />
                            <circle cx="62" cy="24" r="3" fill="#EF4444" />
                            <circle cx="94" cy="24" r="3" fill="#EF4444" />
                          </svg>
                        ) : tpl.id === 'monitoring-workflow' ? (
                          <svg viewBox="0 0 180 86" className="h-20 w-full" aria-hidden="true">
                            <rect x="8" y="22" width="32" height="40" rx="5" fill="#EFF6FF" stroke="#2563EB" strokeWidth="1.5" />
                            <rect x="52" y="22" width="32" height="40" rx="5" fill="#ECFEFF" stroke="#0891B2" strokeWidth="1.5" />
                            <rect x="96" y="22" width="32" height="40" rx="5" fill="#FFFBEB" stroke="#D97706" strokeWidth="1.5" />
                            <rect x="140" y="22" width="32" height="40" rx="5" fill="#ECFDF5" stroke="#059669" strokeWidth="1.5" />
                            <line x1="41" y1="42" x2="50" y2="42" stroke="#64748B" strokeWidth="1.5" />
                            <line x1="85" y1="42" x2="94" y2="42" stroke="#64748B" strokeWidth="1.5" />
                            <line x1="129" y1="42" x2="138" y2="42" stroke="#64748B" strokeWidth="1.5" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 180 86" className="h-20 w-full" aria-hidden="true">
                            <rect x="10" y="8" width="160" height="70" rx="6" fill="#0F172A" />
                            <rect x="122" y="8" width="48" height="70" rx="0" fill="#1E293B" />
                            <rect x="22" y="22" width="22" height="3" rx="1.5" fill="#0088FF" />
                            <rect x="22" y="32" width="76" height="8" rx="2" fill="#FFFFFF" opacity="0.92" />
                            <rect x="22" y="45" width="58" height="5" rx="1.5" fill="#94A3B8" opacity="0.7" />
                            <circle cx="146" cy="43" r="16" fill="none" stroke="#38BDF8" strokeWidth="2" />
                          </svg>
                        )}
                      </div>
                      <div className="flex flex-1 flex-col p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold text-ds-ink group-hover:text-accent">
                            {t(tpl.titleKey)}
                          </span>
                          <span className="shrink-0 rounded-md bg-ds-subtle px-1.5 py-0.5 text-[10px] font-medium text-ds-muted">
                            {t(tpl.badgeKey)}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11.5px] leading-5 text-ds-muted">
                          {t(tpl.descKey)}
                        </p>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {editorMode === 'canvas' ? (
            <DesignCanvasToolbar
              activeTool={activeTool}
              activePage={activePage}
              sidebarTab={sidebarTab}
              inspectorOpen={canvasInspectorOpen}
              selectedElementCount={selectedElementIds.length}
              hasGroupSelection={hasGroupSelection}
              historyUndoCount={historyUndoCount}
              historyRedoCount={historyRedoCount}
              importing={importing}
              importingImage={importingImage}
              aiImageOpen={aiImageOpen}
              aiImageGenerating={aiImageGenerating}
              exporting={exporting}
              onToolClick={handleToolClick}
              onImportImage={() => void handleImportImage()}
              onToggleAiImage={() => setAiImageOpen((v) => !v)}
              onOpenShapes={() => {
                void loadPresetShapes()
                setSidebarTab('shapes')
                setCanvasInspectorOpen(true)
              }}
              onToggleInspector={() => setCanvasInspectorOpen((open) => !open)}
              onGroup={groupSelectedElements}
              onUngroup={ungroupSelectedElements}
              onDuplicate={duplicateSelectedElements}
              onRemoveSelected={() => void removeSelectedElements()}
              onUndo={undo}
              onRedo={redo}
              onSetDisplayMode={setPageDisplayMode}
              onImportPptx={() => void handleImportPptx()}
              onExportPptx={() => void handleExportPptx()}
              onExportImage={(format) => void handleExportImage(format)}
              onInsertIntoWrite={() => void handleInsertIntoWrite()}
              onNewDocument={() => setNewDocDialogOpen(true)}
            />
          ) : null}

          {operationNotice ? (
            <div
              role={operationNotice.tone === 'error' ? 'alert' : 'status'}
              className={`flex min-h-8 shrink-0 items-center justify-between border-b px-3 text-[12px] ${
                operationNotice.tone === 'error'
                  ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/50 dark:bg-red-950/50 dark:text-red-200'
                  : operationNotice.tone === 'warning'
                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/50 dark:text-amber-200'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/50 dark:bg-emerald-950/50 dark:text-emerald-200'
              }`}
            >
              <span className="truncate">{operationNotice.message}</span>
              <button
                type="button"
                onClick={() => setOperationNotice(null)}
                className="ml-3 shrink-0 font-medium opacity-70 hover:opacity-100"
              >
                {t('close')}
              </button>
            </div>
          ) : null}

          {editorMode === 'canvas' && document?.importReport ? (
            <div
              className={`mx-3 mt-2 shrink-0 rounded-xl border px-3 py-2 text-[12px] leading-5 ${
                document.importReport.summary.errorCount > 0
                  ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-800/60 dark:bg-red-950/35 dark:text-red-200'
                  : document.importReport.summary.warningCount > 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/35 dark:text-emerald-200'
              }`}
              data-testid="pptx-import-report"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
                <span>{t('designPptxImportReportTitle')}</span>
                <span>{t('designPptxImportReportSlides', { count: document.importReport.convertedSlideCount })}</span>
                <span>{t('designPptxImportReportElements', { count: document.importReport.summary.elementCount })}</span>
                {document.importReport.summary.warningCount > 0 ? (
                  <span>
                    {t('designPptxImportReportWarnings', { count: document.importReport.summary.warningCount })}
                  </span>
                ) : null}
              </div>
              {document.importReport.diagnostics.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px]">
                  {document.importReport.diagnostics.slice(0, 3).map((diagnostic, index) => (
                    <li key={`${diagnostic.code}-${diagnostic.pageNumber ?? 'all'}-${index}`}>
                      {diagnostic.pageNumber ? `${t('designPage')} ${diagnostic.pageNumber}: ` : ''}
                      {diagnostic.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {exportArtifact ? (
            <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-ds-border-muted bg-ds-card px-3 py-2">
              <div className="min-w-[160px] flex-1">
                <div className="text-[10.5px] text-ds-faint">{t('generatedFilesTitle')}</div>
                <div className="truncate text-[12px] font-medium text-ds-ink">{exportArtifact.name}</div>
                {artifactActionError ? (
                  <div role="alert" className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                    {artifactActionError}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleArtifactAction('open')}
                  disabled={artifactAction !== null}
                  className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                  {t('generatedFileOpen')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleArtifactAction('save')}
                  disabled={artifactAction !== null}
                  className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
                >
                  {artifactAction === 'save' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.8} />
                  ) : (
                    <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                  )}
                  {t('generatedFileDownload')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleArtifactAction('reveal')}
                  disabled={artifactAction !== null}
                  className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                  {t('generatedFileReveal')}
                </button>
              </div>
            </div>
          ) : null}

          {editorMode === 'canvas' && aiImageOpen ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-ds-border-muted bg-ds-card px-3 py-2">
              <input
                type="text"
                value={aiImagePrompt}
                onChange={(e) => setAiImagePrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleGenerateCanvasAiImage()
                  if (e.key === 'Escape') setAiImageOpen(false)
                }}
                placeholder={t('designAiImagePromptPlaceholder')}
                disabled={aiImageGenerating}
                className="min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 text-[12px] text-ds-ink outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={aiImageGenerating || !aiImagePrompt.trim()}
                onClick={() => void handleGenerateCanvasAiImage()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-45"
              >
                {aiImageGenerating ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                )}
                {aiImageGenerating ? t('designAiImageGenerating') : t('designAiImageGenerate')}
              </button>
              <button
                type="button"
                onClick={() => setAiImageOpen(false)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
                aria-label={t('close')}
              >
                <X className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          ) : null}

          {editorMode === 'canvas' && isFlatImagePage ? (
            <div className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] leading-5 text-amber-800 dark:border-amber-800/40 dark:bg-amber-950/30 dark:text-amber-200">
              <span className="min-w-0 flex-1">{t('designFlatImagePageNotice')}</span>
              <button
                type="button"
                onClick={() => void handleImportPptx()}
                disabled={importing}
                className="shrink-0 rounded-lg border border-amber-300/70 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-900 transition hover:bg-amber-100/80 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-100"
              >
                {importing ? t('designImporting') : t('designReimportPptxAsEditable')}
              </button>
            </div>
          ) : null}

          {editorMode === 'canvas' && activePage?.displayMode === 'fidelity' ? (
            <div className="mx-3 mt-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-[12px] leading-5 text-blue-800 dark:border-blue-800/40 dark:bg-blue-950/30 dark:text-blue-200">
              {t('designFidelityModeNotice')}
            </div>
          ) : null}

          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {editorMode === 'pptx' && persistedRevision === null ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-sm text-ds-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                {saveState === 'error' ? saveError : t('designPptxNativeLoading')}
              </div>
            ) : editorMode === 'pptx' && document ? (
              <PptxEditorAdapter
                documentName={document.name}
                documentId={document.id}
                workspaceRoot={workspaceRoot}
                expectedSourceSha256={document.pptx?.source?.sha256}
                slidesRailOpen={pptxSlidesRailOpen}
                panelsOpen={pptxPanelsOpen}
                reportStatus={document.pptx?.importReport?.status ?? 'partial'}
                diagnostics={nativeDiagnostics}
                protectedObjectCount={
                  document.pptx?.importReport?.objects.filter((item) => item.support === 'protected').length ?? 0
                }
                protectedSourceIds={
                  document.pptx?.importReport?.objects
                    .filter((item) => item.support === 'protected')
                    .map((item) => ({
                      pageIndex: item.pageIndex,
                      id: item.id,
                      sourcePart: item.sourcePart,
                      reason: item.reason
                    })) ?? []
                }
                unsupportedObjectCount={
                  document.pptx?.importReport?.objects.filter(
                    (item) => item.support === 'unsupported' || item.support === 'failed'
                  ).length ?? 0
                }
                onToggleSlides={() => setPptxSlidesRailOpen((value) => !value)}
                onTogglePanels={() => setPptxPanelsOpen((value) => !value)}
                referencePreview={
                  activePage?.fidelityImageAssetId ? assetDataUrls[activePage.fidelityImageAssetId] : undefined
                }
                onUseCanvas={() => setNewDocDialogOpen(true)}
                onControllerReady={handleNativeController}
                onDirtyChange={handleNativeDirty}
              >
                <div className="flex h-full items-center justify-center p-6 text-sm text-ds-muted">
                  {t('designPptxNativeFallbackNotice')}
                </div>
              </PptxEditorAdapter>
            ) : (
              <DesignCanvas />
            )}
            {editorMode !== 'pptx' && canvasInspectorOpen ? (
              <div className="design-canvas-inspector flex w-72 shrink-0 flex-col border-l border-ds-border-muted bg-ds-card">
                <DesignSidebarTabs
                  sidebarTab={sidebarTab}
                  onTabChange={setSidebarTab}
                  document={document}
                  workspaceRoot={workspaceRoot}
                  selectedElementIds={selectedElementIds}
                  assistantCommandNotice={assistantCommandNotice}
                  restoring={restoring}
                  presetShapes={presetShapes}
                  onLoadPresets={loadPresetShapes}
                  onInsertPreset={handleInsertPreset}
                  onCanvasCommands={enqueueCanvasCommands}
                />
              </div>
            ) : null}
          </div>

          {editorMode === 'canvas' ? (
            <DesignPageBar
              document={document}
              activePageId={activePageId}
              assetDataUrls={assetDataUrls}
              onAddPage={addPage}
              onSelectPage={setActivePage}
              onMovePage={movePage}
              onRemovePage={() => activePageId && removePage(activePageId)}
            />
          ) : null}
        </>
      )}

      <DesignNewDocumentDialog
        open={newDocDialogOpen}
        defaultKind={typeof window.workwise?.createDesignPptxDocument === 'function' ? 'pptx' : 'free-canvas'}
        onClose={() => setNewDocDialogOpen(false)}
        onCreate={(options: DesignNewDocumentOptions) => {
          void (async () => {
            if (workspaceRoot.trim() && !(await flushDesignSave())) {
              setOperationNotice({ tone: 'error', message: t('designSaveFailed') })
              return
            }
            if (options.kind === 'pptx' && typeof window.workwise?.createDesignPptxDocument === 'function') {
              if (!workspaceRoot.trim()) {
                setOperationNotice({
                  tone: 'error',
                  message: t('selectWorkspacePrompt', { defaultValue: '请先选择工作目录后再创建演示文稿。' })
                })
                return
              }
              const created = await window.workwise.createDesignPptxDocument({
                workspaceRoot,
                name: options.name,
                format: options.format === 'ppt43' ? 'ppt43' : 'ppt169'
              })
              if (!created.ok || !created.document) {
                setOperationNotice({
                  tone: 'error',
                  message: created.message || t('designSaveFailed')
                })
                return
              }
              loadDocument(created.document, {
                activePageId: created.activePageId,
                persistedRevision: created.document.revision
              })
              rememberActiveDesignDocument(workspaceRoot, created.document.id)
              void refreshSavedDocuments().catch(() => undefined)
              window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
              setNewDocDialogOpen(false)
              return
            }
            createNewDocument({
              name: options.name,
              format: options.format as DesignCanvasFormat,
              customSize: options.customSize
            })
            window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
            setNewDocDialogOpen(false)
          })()
        }}
      />
    </div>
  )
}

function DesignSidebarTabs({
  sidebarTab,
  onTabChange,
  document,
  workspaceRoot,
  selectedElementIds,
  assistantCommandNotice,
  restoring,
  presetShapes,
  onLoadPresets,
  onInsertPreset,
  onCanvasCommands
}: {
  sidebarTab: 'assistant' | 'properties' | 'layers' | 'shapes'
  onTabChange: (tab: 'assistant' | 'properties' | 'layers' | 'shapes') => void
  document: DesignDocumentV1 | null
  workspaceRoot: string
  selectedElementIds: string[]
  assistantCommandNotice: { tone: 'success' | 'error'; message: string } | null
  restoring: boolean
  presetShapes: string[]
  onLoadPresets: () => Promise<void>
  onInsertPreset: (name: string) => Promise<void>
  onCanvasCommands: (commands: DesignCanvasCommandV1[]) => void
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const activePage = useDesignWorkspaceStore((s): DesignPage | undefined =>
    s.document && s.activePageId ? s.document.pages.find((item) => item.id === s.activePageId) : undefined
  )
  return (
    <>
      <div className="flex shrink-0 border-b border-ds-border-muted">
        <button
          type="button"
          onClick={() => onTabChange('assistant')}
          title={t('designAssistant')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap px-1.5 py-2 text-[11.5px] font-medium transition ${
            sidebarTab === 'assistant'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{t('designAssistant')}</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('properties')}
          title={t('designProperties')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap px-1.5 py-2 text-[11.5px] font-medium transition ${
            sidebarTab === 'properties'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{t('designProperties')}</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('layers')}
          title={t('designLayers')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap px-1.5 py-2 text-[11.5px] font-medium transition ${
            sidebarTab === 'layers'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          <Layers className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{t('designLayers')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void onLoadPresets()
            onTabChange('shapes')
          }}
          title={t('designShapeLibraryTab')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap px-1.5 py-2 text-[11.5px] font-medium transition ${
            sidebarTab === 'shapes'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          <Shapes className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{t('designShapeLibraryTab')}</span>
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {sidebarTab === 'assistant' ? (
          document && activePage ? (
            <DesignAssistantPanel
              key={designAssistantScopeKey(document.id, activePage.id)}
              document={document}
              page={activePage}
              workspaceRoot={workspaceRoot}
              selectedElementIds={selectedElementIds}
              commandNotice={assistantCommandNotice}
              disabled={restoring}
              onCanvasCommands={onCanvasCommands}
            />
          ) : null
        ) : sidebarTab === 'properties' ? (
          <DesignPropertiesPanel />
        ) : sidebarTab === 'layers' ? (
          <DesignLayersPanel />
        ) : (
          <DesignShapeLibraryPanel presetShapes={presetShapes} onInsertPreset={onInsertPreset} />
        )}
      </div>
    </>
  )
}
