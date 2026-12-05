import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import {
  Circle,
  Download,
  Copy,
  ExternalLink,
  FolderOpen,
  Group,
  Search,
  ImagePlus,
  Loader2,
  Minus,
  Palette,
  Plus,
  MousePointer2,
  Redo2,
  Share2,
  Sparkles,
  Shapes,
  Square,
  Trash2,
  Type,
  Ungroup,
  Undo2,
  Upload,
  X
} from 'lucide-react'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { useDesignWorkspaceStore, type DesignTool } from '../../design/design-workspace-store'
import { selectActiveCanvasCommandsForLatestRequest } from '../../design/design-command-consumer'
import {
  designExportFileStem,
  designPageToPngBase64,
  designPageToSvg,
  encodeUtf8Base64
} from '../../design/design-export'
import { insertDesignMarkdownIntoWrite } from '../../design/design-write-insertion'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { parsePresetPathsFromSvg } from '@shared/design-svg-parser'
import { DesignCanvas } from './DesignCanvas'
import { DesignAssistantPanel, designAssistantScopeKey } from './DesignAssistantPanel'
import { DesignLayersPanel } from './DesignLayersPanel'
import { DesignNewDocumentDialog, type DesignNewDocumentOptions } from './DesignNewDocumentDialog'
import { DesignPropertiesPanel } from './DesignPropertiesPanel'
import { DesignShapeLibraryPanel } from './DesignShapeLibraryPanel'
import { PptxEditorAdapter, type NativePptxController } from './PptxEditorAdapter'
import type { DesignEditorMode } from './design-editor-mode'
import type { DesignCanvasFormat, DesignDocumentV1, DesignImportDiagnostic, DesignPage } from '@shared/design-document'
import type {
  DesignCanvasCommandV1,
  DesignDocumentLoadResult,
  DesignDocumentSummaryV1
} from '@shared/design-workspace'
import { useChatStore } from '../../store/chat-store'
import {
  activeDesignDocumentForWorkspace,
  consumeRequestedDesignDocument,
  forgetActiveDesignDocumentForWorkspace,
  rememberActiveDesignDocument
} from '../../design/design-thread-registry'
import {
  openGeneratedWorkspaceFile,
  revealGeneratedWorkspaceFile,
  saveGeneratedWorkspaceFileAs
} from '../../lib/generated-file-actions'
import { registerDesignSaveSession, trackDesignSave } from '../../design/design-workspace-safety'
import { surveyDraftSelection, clearSurveyDraftSelection } from '../../agent/survey-collaboration-client'
import { SurveyDraftEditorNotice } from '../engineering/SurveyDraftEditorNotice'

type Props = {
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  onOpenWrite: () => void
  workspaceRoot: string
}

const TOOL_BUTTONS: ReadonlyArray<{ tool: DesignTool; icon: typeof Square; labelKey: string }> = [
  { tool: 'select', icon: MousePointer2, labelKey: 'designToolSelect' },
  { tool: 'rect', icon: Square, labelKey: 'designToolRect' },
  { tool: 'ellipse', icon: Circle, labelKey: 'designToolEllipse' },
  { tool: 'line', icon: Minus, labelKey: 'designToolLine' },
  { tool: 'text', icon: Type, labelKey: 'designToolText' }
]

type DesignExportArtifact = {
  path: string
  name: string
  mimeType: string
}

function designArtifactActionFailureMessage(
  result: { ok: boolean; canceled?: boolean; message?: string },
  fallback: string
): string | null {
  if (result.ok || result.canceled) return null
  return result.message?.trim() || fallback
}

function canvasCommandFromMeta(meta: Record<string, unknown> | undefined): DesignCanvasCommandV1 | null {
  const candidate = meta?.designCanvasCommand
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    Array.isArray(candidate) ||
    (candidate as Record<string, unknown>).schema !== 'workwise.design.command' ||
    (candidate as Record<string, unknown>).version !== 1
  ) {
    return null
  }
  return candidate as DesignCanvasCommandV1
}

/**
 * Design 工作区主组件。
 *
 * Design 画布、属性、图层和导出工作台。
 * Design 工作台已接通持久化、单一运行时助手、Write、PPTX、PNG 与 SVG。
 *
 * 架构详见 docs/DESIGN_WORKSPACE_ARCHITECTURE.md。
 */
export function DesignWorkspaceView({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onOpenWrite,
  workspaceRoot
}: Props): ReactElement {
  const { t } = useTranslation('common')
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
    markSaving,
    markSaved,
    markSaveError,
    closeDocument,
    loadDocument,
    assetDataUrls,
    setAssetDataUrl,
    addImageAsset,
    groupSelectedElements,
    ungroupSelectedElements,
    duplicateSelectedElements,
    selectAll,
    clearSelection,
    updateSelectedElements,
    applyCanvasCommand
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
      markSaving: s.markSaving,
      markSaved: s.markSaved,
      markSaveError: s.markSaveError,
      closeDocument: s.closeDocument,
      loadDocument: s.loadDocument,
      assetDataUrls: s.assetDataUrls,
      setAssetDataUrl: s.setAssetDataUrl,
      addImageAsset: s.addImageAsset,
      groupSelectedElements: s.groupSelectedElements,
      ungroupSelectedElements: s.ungroupSelectedElements,
      duplicateSelectedElements: s.duplicateSelectedElements,
      selectAll: s.selectAll,
      clearSelection: s.clearSelection,
      updateSelectedElements: s.updateSelectedElements,
      applyCanvasCommand: s.applyCanvasCommand
    }))
  )
  const runtimeBlocks = useChatStore((state) => state.blocks)

  const activePage = useMemo<DesignPage | undefined>(
    () => (document && activePageId
      ? document.pages.find((page) => page.id === activePageId)
      : undefined),
    [activePageId, document]
  )
  const hasGroupSelection = useMemo(
    () => selectedElementIds.some(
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

  const handleToolClick = (tool: DesignTool): void => {
    if (tool === 'select') {
      setActiveTool('select')
    } else {
      // 点击元素工具直接添加该类型元素（简化交互，A5 改为画布拖拽创建）
      addDefaultElement(tool)
      setActiveTool('select')
    }
  }

  const [newDocDialogOpen, setNewDocDialogOpen] = useState(false)
  const [exporting, setExporting] = useState<'pptx' | 'png' | 'svg' | 'write' | null>(null)
  const [importing, setImporting] = useState(false)
  const [importingImage, setImportingImage] = useState(false)
  const [aiImageOpen, setAiImageOpen] = useState(false)
  const [aiImagePrompt, setAiImagePrompt] = useState('')
  const [aiImageGenerating, setAiImageGenerating] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [savedDocuments, setSavedDocuments] = useState<DesignDocumentSummaryV1[]>([])
  const [presetShapes, setPresetShapes] = useState<string[]>([])
  const [renderingPreset, setRenderingPreset] = useState(false)
  const [operationNotice, setOperationNotice] = useState<{
    tone: 'success' | 'warning' | 'error'
    message: string
  } | null>(null)
  const [exportArtifact, setExportArtifact] = useState<DesignExportArtifact | null>(null)
  const [artifactAction, setArtifactAction] = useState<'open' | 'save' | 'reveal' | null>(null)
  const [artifactActionError, setArtifactActionError] = useState<string | null>(null)
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true))
  const restoreGenerationRef = useRef(0)
  const processedCanvasCommandsRef = useRef(new Set<string>())
  const enqueuedCanvasCommandsRef = useRef(new Set<string>())
  const canvasCommandScopeRef = useRef(0)
  const canvasCommandSaveRetriesRef = useRef(new Map<string, number>())
  const canvasCommandQueueRef = useRef<Promise<void>>(Promise.resolve())
  const [canvasCommandRetryGeneration, setCanvasCommandRetryGeneration] = useState(0)
  const [assistantCommandNotice, setAssistantCommandNotice] = useState<{
    tone: 'success' | 'error'
    message: string
  } | null>(null)
  const editorMode: DesignEditorMode = document?.documentKind === 'pptx' || document?.pptx ? 'pptx' : 'canvas'
  const nativeControllerRef = useRef<NativePptxController | null>(null)
  const [nativeDirty, setNativeDirty] = useState(false)
  const [closingDocument, setClosingDocument] = useState(false)
  const pendingOperationRef = useRef(false)
  pendingOperationRef.current = restoring || importing || importingImage || closingDocument || exporting !== null
  const nativeDiagnostics = useMemo<DesignImportDiagnostic[]>(() => {
    const report = document?.pptx?.importReport
    if (!report) return document?.importReport?.diagnostics ?? []
    return [
      ...report.errors.map((message) => ({ code: 'native-error', severity: 'error' as const, message })),
      ...report.warnings.map((message) => ({ code: 'native-warning', severity: 'warning' as const, message })),
      ...report.pages.flatMap((page) => page.warnings.map((message) => ({ code: 'native-page', severity: 'warning' as const, pageNumber: page.pageIndex + 1, message }))),
      ...report.objects.filter((object) => object.reason).map((object) => ({
        code: 'native-object', severity: object.support === 'failed' ? 'error' as const : 'warning' as const,
        pageNumber: object.pageIndex + 1, elementId: object.id, message: `${object.id}: ${object.reason}`
      }))
    ]
  }, [document?.pptx?.importReport, document?.importReport?.diagnostics])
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

  useEffect(() => {
    canvasCommandScopeRef.current += 1
    setAssistantCommandNotice(null)
    setOperationNotice(null)
    setExportArtifact(null)
    setArtifactAction(null)
    setArtifactActionError(null)
  }, [activePageId, document?.id, workspaceRoot])

  const refreshSavedDocuments = useCallback(async (): Promise<void> => {
    if (!workspaceRoot || typeof window.workwise?.listDesignDocuments !== 'function') {
      setSavedDocuments([])
      return
    }
    const result = await window.workwise.listDesignDocuments({ workspaceRoot })
    if (!result.ok) {
      throw new Error(result.message || t('designDocumentListFailed'))
    }
    setSavedDocuments(result.documents)
    if (result.corruptDocumentIds?.length) {
      setOperationNotice({
        tone: 'warning',
        message: t('designCorruptDocuments', { count: result.corruptDocumentIds.length })
      })
    }
  }, [t, workspaceRoot])

  const flushDesignSave = useCallback((): Promise<boolean> => trackDesignSave(() => {
    const operation = saveQueueRef.current
      .catch(() => false)
      .then(async () => {
        const native = nativeControllerRef.current
        if (native?.isDirty() && !(await native.save())) return false
        if (native?.isDirty()) return false
        const state = useDesignWorkspaceStore.getState()
        if (state.nativeDirty) return false
        const currentDocument = state.document
        const currentPageId = state.activePageId
        if (!currentDocument) return true
        if (!workspaceRoot || state.workspaceRoot !== workspaceRoot || !currentPageId) return false
        if (
          state.persistedRevision !== null &&
          state.persistedRevision === currentDocument.revision && state.saveState !== 'error'
        ) {
          return true
        }
        if (typeof window.workwise?.saveDesignDocument !== 'function') {
          state.markSaveError(t('designSaveUnavailable'))
          return false
        }
        state.markSaving()
        const result = await window.workwise.saveDesignDocument({
          workspaceRoot,
          document: currentDocument,
          activePageId: currentPageId,
          expectedRevision: state.persistedRevision
        })
        if (!result.ok || !result.document) {
          state.markSaveError(result.message || t('designSaveFailed'))
          return false
        }
        state.markSaved(result.document)
        setSavedDocuments((current) => {
          const summary: DesignDocumentSummaryV1 = {
            id: result.document!.id,
            name: result.document!.name,
            revision: result.document!.revision,
            pageCount: result.document!.pages.length,
            updatedAt: result.document!.updatedAt
          }
          return [
            summary,
            ...current.filter((item) => item.id !== summary.id)
          ].sort((left, right) => right.updatedAt - left.updatedAt)
        })
        window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
        const latest = useDesignWorkspaceStore.getState()
        return latest.workspaceRoot === workspaceRoot && latest.document?.id === currentDocument.id &&
          latest.document.revision === latest.persistedRevision && latest.saveState === 'saved' &&
          !latest.nativeDirty && !nativeControllerRef.current?.isDirty()
      })
    saveQueueRef.current = operation
    return operation
  }), [t, workspaceRoot])

  const handleCloseDocument = useCallback(async (): Promise<void> => {
    if (closingDocument) return
    setClosingDocument(true)
    try {
      const saved = await flushDesignSave()
      if (!saved) {
        setOperationNotice({ tone: 'error', message: t('designCloseSaveFailed') })
        return
      }
      canvasCommandScopeRef.current += 1
      restoreGenerationRef.current += 1
      forgetActiveDesignDocumentForWorkspace(workspaceRoot)
      closeDocument()
      setNativeDirty(false)
      setOperationNotice(null)
    } finally {
      setClosingDocument(false)
    }
  }, [closeDocument, closingDocument, flushDesignSave, t, workspaceRoot])

  useEffect(() => registerDesignSaveSession({
    flush: flushDesignSave,
    isNativeDirty: () => Boolean(nativeControllerRef.current?.isDirty()),
    isBusy: () => pendingOperationRef.current
  }), [flushDesignSave])

  useEffect(() => {
    if (!nativeDirty) return
    const timer = window.setTimeout(() => void flushDesignSave(), 3000)
    return () => window.clearTimeout(timer)
  }, [nativeDirty, flushDesignSave])

  const restoreDesignDocument = useCallback(async (
    documentId?: string
  ): Promise<DesignDocumentLoadResult | null> => {
    if (!workspaceRoot || typeof window.workwise?.loadDesignDocument !== 'function') return null
    const generation = ++restoreGenerationRef.current
    setRestoring(true)
    try {
      const result = await window.workwise.loadDesignDocument({ workspaceRoot, documentId })
      if (generation !== restoreGenerationRef.current) return null
      if (result.ok && result.document) {
        loadDocument(result.document, {
          activePageId: result.activePageId,
          persistedRevision: result.revision ?? result.document.revision
        })
        if (result.sourceStatus?.state === 'missing') {
          setOperationNotice({ tone: 'warning', message: t('designPptxSourceMissing') })
        } else if (result.sourceStatus?.state === 'corrupt') {
          setOperationNotice({ tone: 'warning', message: t('designPptxSourceCorrupt') })
        } else if (result.sourceStatus?.state === 'metadata_missing') {
          setOperationNotice({ tone: 'warning', message: t('designPptxSourceMetadataMissing') })
        }
        rememberActiveDesignDocument(workspaceRoot, result.document.id)
        await Promise.all(result.document.assets.map(async (asset) => {
          const assetResult = await window.workwise.readDesignAsset({
            workspaceRoot,
            documentId: result.document!.id,
            asset
          })
          if (
            generation === restoreGenerationRef.current &&
            assetResult.ok &&
            assetResult.dataUrl
          ) {
            setAssetDataUrl(asset.id, assetResult.dataUrl)
          }
        }))
      } else if (result.code !== 'not_found') {
        setOperationNotice({
          tone: 'error',
          message: result.message || t('designRestoreFailed')
        })
      }
      return result
    } catch (error) {
      if (generation === restoreGenerationRef.current) {
        setOperationNotice({
          tone: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
      }
      return null
    } finally {
      if (generation === restoreGenerationRef.current) setRestoring(false)
    }
  }, [loadDocument, setAssetDataUrl, t, workspaceRoot])

  useEffect(() => {
    canvasCommandScopeRef.current += 1
    setSavedDocuments([])
    processedCanvasCommandsRef.current.clear()
    enqueuedCanvasCommandsRef.current.clear()
    canvasCommandSaveRetriesRef.current.clear()
    const retained = useDesignWorkspaceStore.getState()
    if (retained.workspaceRoot === workspaceRoot && retained.document) {
      void refreshSavedDocuments().catch(() => undefined)
      return () => { restoreGenerationRef.current += 1 }
    }
    useDesignWorkspaceStore.setState({ workspaceRoot })
    closeDocument()
    if (!workspaceRoot) return
    void refreshSavedDocuments().catch((error) => {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    })
    const pendingSurvey = surveyDraftSelection()
    const rememberedDocumentId = pendingSurvey?.kind === 'design' && pendingSurvey.workspace === workspaceRoot ? pendingSurvey.documentId : activeDesignDocumentForWorkspace(workspaceRoot)
    if (pendingSurvey?.kind === 'design' && pendingSurvey.workspace === workspaceRoot) clearSurveyDraftSelection()
    void restoreDesignDocument(rememberedDocumentId || undefined).then((result) => {
      if (rememberedDocumentId && result?.code === 'not_found') void restoreDesignDocument()
    })
    return () => {
      restoreGenerationRef.current += 1
    }
  }, [closeDocument, refreshSavedDocuments, restoreDesignDocument, workspaceRoot])

  useEffect(() => {
    if (
      restoring ||
      !document ||
      !activePageId ||
      (persistedRevision !== null && persistedRevision === document.revision)
    ) return
    const timer = window.setTimeout(() => {
      void flushDesignSave()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [
    activePageId,
    document,
    editorMode,
    flushDesignSave,
    persistedRevision,
    restoring
  ])

  useEffect(() => {
    if (restoring || !document || !activePageId || editorMode === 'pptx') return
    let latestUserBlockIndex = -1
    for (let index = runtimeBlocks.length - 1; index >= 0; index -= 1) {
      if (runtimeBlocks[index].kind === 'user') {
        latestUserBlockIndex = index
        break
      }
    }
    const commands = runtimeBlocks
      .slice(latestUserBlockIndex + 1)
      .filter((block) => block.kind === 'tool')
      .map((block) => canvasCommandFromMeta(block.meta))
      .filter((command): command is DesignCanvasCommandV1 => command !== null)
      .slice(-64)

    const selection = selectActiveCanvasCommandsForLatestRequest(commands, {
      workspaceRoot,
      documentId: document.id,
      pageId: activePageId
    })
    for (const ignoredCommandId of selection.ignoredCommandIds) {
      processedCanvasCommandsRef.current.add(ignoredCommandId)
    }
    const pendingCommands = selection.commands.filter(
      (cmd) =>
        !processedCanvasCommandsRef.current.has(cmd.idempotencyKey) &&
        !enqueuedCanvasCommandsRef.current.has(cmd.idempotencyKey)
    )
    if (pendingCommands.length === 0) return
    for (const command of pendingCommands) {
      enqueuedCanvasCommandsRef.current.add(command.idempotencyKey)
      const commandScope = canvasCommandScopeRef.current
      let markProcessed = false
      const queued = canvasCommandQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          if (commandScope !== canvasCommandScopeRef.current) return
          const ack = applyCanvasCommand(command, workspaceRoot)
          if (!ack.ok) {
            markProcessed = true
            setAssistantCommandNotice({
              tone: 'error',
              message: t('designAssistantApplyFailed')
            })
            return
          }
          const saved = await flushDesignSave()
          if (commandScope !== canvasCommandScopeRef.current) return
          if (saved) {
            markProcessed = true
            canvasCommandSaveRetriesRef.current.delete(command.idempotencyKey)
          } else {
            const retryCount =
              (canvasCommandSaveRetriesRef.current.get(command.idempotencyKey) ?? 0) + 1
            canvasCommandSaveRetriesRef.current.set(command.idempotencyKey, retryCount)
            if (retryCount < 3) {
              window.setTimeout(() => {
                if (commandScope === canvasCommandScopeRef.current) {
                  setCanvasCommandRetryGeneration((value) => value + 1)
                }
              }, retryCount * 750)
            }
          }
          setAssistantCommandNotice(saved
            ? {
                tone: 'success',
                message: t('designAssistantApplied', { count: ack.appliedOperations })
              }
            : {
                tone: 'error',
                message: t('designAssistantSaveFailed')
              })
        })
        .finally(() => {
          if (markProcessed && commandScope === canvasCommandScopeRef.current) {
            processedCanvasCommandsRef.current.add(command.idempotencyKey)
          }
          enqueuedCanvasCommandsRef.current.delete(command.idempotencyKey)
        })
      canvasCommandQueueRef.current = queued
    }
  }, [
    activePageId,
    applyCanvasCommand,
    canvasCommandRetryGeneration,
    document,
    editorMode,
    flushDesignSave,
    restoring,
    runtimeBlocks,
    t,
    workspaceRoot
  ])

  const handleOpenSavedDocument = useCallback(async (documentId: string): Promise<void> => {
    if (!documentId || documentId === document?.id || restoring) return
    if (!(await flushDesignSave())) {
      setOperationNotice({ tone: 'error', message: t('designSaveFailed') })
      return
    }
    await restoreDesignDocument(documentId)
  }, [document?.id, flushDesignSave, restoreDesignDocument, restoring, t])

  useEffect(() => {
    const openDocument = (event: Event): void => {
      const documentId = (event as CustomEvent<{ documentId?: string }>).detail?.documentId?.trim()
      if (documentId) void handleOpenSavedDocument(documentId)
    }
    const newDocument = (): void => setNewDocDialogOpen(true)
    const handleDeleted = (event: Event): void => {
      const detail = (event as CustomEvent<{ documentId?: string; nextActiveDocumentId?: string }>).detail
      const deletedId = detail?.documentId?.trim()
      if (!deletedId) return
      void refreshSavedDocuments().catch(() => undefined)
      if (useDesignWorkspaceStore.getState().document?.id === deletedId) {
        forgetActiveDesignDocumentForWorkspace(workspaceRoot)
        closeDocument()
        if (detail?.nextActiveDocumentId) {
          void restoreDesignDocument(detail.nextActiveDocumentId)
        }
      }
    }
    const handleRenamed = (event: Event): void => {
      const detail = (event as CustomEvent<{ documentId?: string; name?: string }>).detail
      if (!detail?.documentId || !detail.name) return
      void refreshSavedDocuments().catch(() => undefined)
      const current = useDesignWorkspaceStore.getState().document
      if (current?.id === detail.documentId) {
        useDesignWorkspaceStore.setState({ document: { ...current, name: detail.name } })
      }
    }
    window.addEventListener('workwise:design-open-document', openDocument)
    window.addEventListener('workwise:design-new-document', newDocument)
    window.addEventListener('workwise:design-document-deleted', handleDeleted)
    window.addEventListener('workwise:design-document-renamed', handleRenamed)
    return () => {
      window.removeEventListener('workwise:design-open-document', openDocument)
      window.removeEventListener('workwise:design-new-document', newDocument)
      window.removeEventListener('workwise:design-document-deleted', handleDeleted)
      window.removeEventListener('workwise:design-document-renamed', handleRenamed)
    }
  }, [closeDocument, handleOpenSavedDocument, refreshSavedDocuments, restoreDesignDocument, workspaceRoot])

  useEffect(() => {
    const requestedDocumentId = consumeRequestedDesignDocument()
    if (requestedDocumentId) void handleOpenSavedDocument(requestedDocumentId)
  }, [handleOpenSavedDocument])

  const handleImportImage = async (): Promise<void> => {
    const currentDocument = useDesignWorkspaceStore.getState().document
    if (
      importingImage ||
      !workspaceRoot ||
      !currentDocument ||
      typeof window.workwise?.importDesignImageAsset !== 'function'
    ) return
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
    ) return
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

  // 加载预设形状列表（首次打开面板时）
  const loadPresetShapes = async (): Promise<void> => {
    if (presetShapes.length > 0) return
    if (typeof window.workwise?.listPresetShapes !== 'function') return
    const shapes = await window.workwise.listPresetShapes()
    setPresetShapes(shapes)
  }

  // 插入预设形状到画布中心（单步原子插入，支持后续修改填充色）
  const handleInsertPreset = async (presetName: string): Promise<void> => {
    if (renderingPreset) return
    if (typeof window.workwise?.renderPresetShape !== 'function') return
    setRenderingPreset(true)
    try {
      const page = useDesignWorkspaceStore.getState().getActivePage()
      const cx = page ? Math.round(page.width / 2 - 100) : 540
      const cy = page ? Math.round(page.height / 2 - 75) : 285
      const result = await window.workwise.renderPresetShape({
        presetName,
        x: 0, y: 0, w: 200, h: 150,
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

  // 导入 PPTX
  const handleImportPptx = async (): Promise<void> => {
    if (importing) return
    if (typeof window.workwise?.importPptxToDesign !== 'function') return
    setImporting(true)
    try {
      if (!(await flushDesignSave())) {
        setOperationNotice({
          tone: 'error',
          message: t('designSaveFailed')
        })
        return
      }
      const result = await window.workwise.importPptxToDesign({ workspaceRoot })
      if (result.ok && result.document) {
        loadDocument(result.document, {
          activePageId: result.activePageId,
          persistedRevision: null
        })
        await Promise.all(result.document.assets.map(async (asset) => {
          const assetResult = await window.workwise.readDesignAsset({
            workspaceRoot,
            documentId: result.document!.id,
            asset
          })
          if (assetResult.ok && assetResult.dataUrl) {
            setAssetDataUrl(asset.id, assetResult.dataUrl)
          }
        }))
        const hasVectorElements = result.document.pages.some((page) =>
          page.elements.some((element) => {
            if (element.type === 'text') return Boolean(element.text?.trim())
            if (element.type === 'path') return Boolean(element.pathData)
            if (element.type === 'ellipse' || element.type === 'line') return true
            if (element.type === 'rect') {
              return (element.opacity ?? 1) > 0 && Boolean(element.fill || element.stroke)
            }
            return false
          })
        )
        if (result.document.documentKind === 'pptx') {
          setOperationNotice({ tone: 'warning', message: t('designPptxNativeImportNotice') })
        } else if (hasVectorElements) {
          setOperationNotice({
            tone: 'success',
            message: result.warnings?.length
              ? `${t('designImportEditableOk')} ${t('designImportWarnings', { count: result.warnings.length })}`
              : t('designImportEditableOk')
          })
        } else if (result.warnings?.length) {
          setOperationNotice({
            tone: 'warning',
            message: `${t('designImportEditableApproximation')} ${t('designImportWarnings', { count: result.warnings.length })}`
          })
        } else {
          setOperationNotice({
            tone: 'warning',
            message: t('designImportEditableApproximation')
          })
        }
      } else if (!result.canceled) {
        setOperationNotice({
          tone: 'error',
          message: result.message || t('designImportFailed')
        })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setImporting(false)
    }
  }

  // 导出 PPTX
  const handleExportPptx = async (): Promise<void> => {
    if (!document || exporting !== null) return
    if (editorMode === 'pptx') {
      await nativeControllerRef.current?.exportPptx()
      return
    }
    if (typeof window.workwise?.exportDesignToPptx !== 'function') return
    setExporting('pptx')
    try {
      if (!(await flushDesignSave())) return
      const result = await window.workwise.exportDesignToPptx({
        name: document.name,
        workspaceRoot,
        document: document as unknown as Record<string, unknown>
      })
      if (!result.ok) {
        // 用户取消或失败（静默处理取消）
        if (!result.message?.includes('cancel')) {
          setOperationNotice({
            tone: 'error',
            message: result.message || t('designExportFailed')
          })
        }
      } else if (result.path) {
        const path = result.path
        setExportArtifact({
          path,
          name: path.split(/[\\/]/).pop() || `${designExportFileStem(document.name)}.pptx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        })
        setArtifactActionError(null)
        setOperationNotice({ tone: 'success', message: t('designExportPptxSuccess') })
      } else {
        setOperationNotice({ tone: 'error', message: t('designExportFailed') })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setExporting(null)
    }
  }

  const handleExportImage = async (format: 'png' | 'svg'): Promise<void> => {
    if (!document || exporting !== null) return
    if (editorMode === 'pptx') {
      await nativeControllerRef.current?.exportImage(format)
      return
    }
    const page = useDesignWorkspaceStore.getState().getActivePage()
    if (!page) return
    setExporting(format)
    try {
      if (!(await flushDesignSave())) return
      const dataBase64 = format === 'svg'
        ? encodeUtf8Base64(designPageToSvg(page, assetDataUrls))
        : await designPageToPngBase64(page, assetDataUrls)
      const pageIndex = Math.max(0, document.pages.findIndex((item) => item.id === page.id))
      const suggestedName = `${designExportFileStem(document.name)}-${pageIndex + 1}.${format}`
      const result = await window.workwise.saveWorkspaceFileAs({
        suggestedName,
        dataBase64,
        mimeType: format === 'svg' ? 'image/svg+xml' : 'image/png'
      })
      if (result.ok) {
        const path = result.path
        setExportArtifact({
          path,
          name: path.split(/[\\/]/).pop() || suggestedName,
          mimeType: format === 'svg' ? 'image/svg+xml' : 'image/png'
        })
        setArtifactActionError(null)
        setOperationNotice({
          tone: 'success',
          message: t('designExportImageSuccess', { format: format.toUpperCase() })
        })
      } else if (!result.canceled) {
        setOperationNotice({ tone: 'error', message: result.message })
      }
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setExporting(null)
    }
  }

  const handleArtifactAction = async (
    action: 'open' | 'save' | 'reveal'
  ): Promise<void> => {
    const artifact = exportArtifact
    if (!artifact || artifactAction) return
    setArtifactAction(action)
    setArtifactActionError(null)
    try {
      const result = action === 'open'
        ? await openGeneratedWorkspaceFile({ path: artifact.path })
        : action === 'reveal'
          ? await revealGeneratedWorkspaceFile({ path: artifact.path })
          : await saveGeneratedWorkspaceFileAs({
              sourcePath: artifact.path,
              suggestedName: artifact.name,
              mimeType: artifact.mimeType
            })
      const fallback = action === 'open'
        ? t('generatedFileOpenFailed')
        : action === 'reveal'
          ? t('generatedFileRevealFailed')
          : t('generatedFileSaveFailed')
      const message = designArtifactActionFailureMessage(result, fallback)
      if (message) setArtifactActionError(message)
    } catch (error) {
      setArtifactActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setArtifactAction(null)
    }
  }

  const handleInsertIntoWrite = async (): Promise<void> => {
    if (!document || exporting !== null) return
    const page = useDesignWorkspaceStore.getState().getActivePage()
    const writeSnapshot = useWriteWorkspaceStore.getState()
    if (
      !page ||
      !writeSnapshot.workspaceRoot ||
      !writeSnapshot.activeFilePath ||
      writeSnapshot.activeFileKind !== 'text' ||
      writeSnapshot.fileTruncated
    ) {
      setOperationNotice({ tone: 'error', message: t('designWriteDocumentRequired') })
      return
    }

    setExporting('write')
    try {
      if (!(await flushDesignSave())) return
      const cleanupAsset = async (path: string): Promise<void> => {
        await window.workwise.deleteWorkspaceEntry({
          workspaceRoot: writeSnapshot.workspaceRoot,
          path
        }).catch(() => undefined)
      }
      if (editorMode === 'pptx' && !nativeControllerRef.current) {
        setOperationNotice({ tone: 'error', message: t('designPptxNotReady') })
        return
      }
      const dataBase64 = editorMode === 'pptx'
        ? (await nativeControllerRef.current!.captureImage('png')).replace(/^data:image\/png;base64,/, '')
        : await designPageToPngBase64(page, assetDataUrls)
      const result = await window.workwise.saveDesignAssetToWrite({
        workspaceRoot: writeSnapshot.workspaceRoot,
        currentFilePath: writeSnapshot.activeFilePath,
        fileName: `${designExportFileStem(document.name)}-${editorMode === 'pptx' ? `slide-${(nativeControllerRef.current?.getCurrentSlide() ?? 0) + 1}` : designExportFileStem(page.name)}.png`,
        dataBase64
      })
      if (!result.ok) {
        setOperationNotice({ tone: 'error', message: result.message })
        return
      }

      const latest = useWriteWorkspaceStore.getState()
      if (
        latest.workspaceRoot !== writeSnapshot.workspaceRoot ||
        latest.activeFilePath !== writeSnapshot.activeFilePath ||
        latest.activeFileKind !== 'text' ||
        latest.fileContent !== writeSnapshot.fileContent
      ) {
        await cleanupAsset(result.path)
        setOperationNotice({ tone: 'error', message: t('designWriteDocumentChanged') })
        return
      }
      const altText = (page.name || document.name).replaceAll(']', '\\]')
      const reference = `![${altText}](${result.markdownPath})`
      const insertion = insertDesignMarkdownIntoWrite(
        latest.fileContent,
        writeSnapshot.selection,
        reference
      )
      if (!insertion.ok) {
        await cleanupAsset(result.path)
        setOperationNotice({ tone: 'error', message: t('designWriteDocumentChanged') })
        return
      }
      latest.setFileContent(insertion.content)
      const saved = await latest.flushSave(writeSnapshot.workspaceRoot)
      if (!saved) {
        latest.setFileContent(writeSnapshot.fileContent)
        latest.setFileError(null)
        await cleanupAsset(result.path)
        setOperationNotice({ tone: 'error', message: t('designWriteSaveFailed') })
        return
      }
      await latest.refreshWorkspace(writeSnapshot.workspaceRoot)
      setOperationNotice({ tone: 'success', message: t('designWriteInsertSuccess') })
      onOpenWrite()
    } catch (error) {
      setOperationNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setExporting(null)
    }
  }

  // 自由画布完整快捷键：Undo/Redo, Delete/Backspace, Cmd+D/G/Shift+G/A/S, Esc, Arrow nudge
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
  }, [clearSelection, document, duplicateSelectedElements, editorMode, flushDesignSave, groupSelectedElements, redo, removeSelectedElements, selectAll, undo, ungroupSelectedElements, updateSelectedElements])
  const [sidebarTab, setSidebarTab] = useState<'assistant' | 'properties' | 'layers' | 'shapes'>('assistant')
  const [pptxSlidesRailOpen, setPptxSlidesRailOpen] = useState(() => window.innerWidth >= 900)
  const [pptxPanelsOpen, setPptxPanelsOpen] = useState(false)

  return (
    <div className="ds-opaque-work-surface ds-no-drag flex h-full min-h-0 flex-col bg-ds-main">
      <SurveyDraftEditorNotice workspace={workspaceRoot} documentId={document?.id} save={flushDesignSave} />
      {/* 顶栏（精简 44px 单行） */}
      <header className="ds-drag flex h-11 shrink-0 items-center gap-2 border-b border-ds-border-muted px-3">
        {leftSidebarCollapsed ? (
          <SidebarTitlebarToggleButton
            onClick={onToggleLeftSidebar}
            title={t('sidebarExpand')}
            ariaLabel={t('sidebarExpand')}
          />
        ) : null}
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/12 text-accent">
          <Palette className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
        <span className="truncate text-[15px] font-semibold text-ds-ink">{t('design')}</span>
        {document ? (
          <span className="ml-2 truncate text-[13px] text-ds-faint">{document.name}</span>
        ) : null}
        {editorMode === 'pptx' ? (
          <span className="rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-[11px] font-medium text-accent">{t('designPptxModeActive')}</span>
        ) : null}
        {document && (savedDocuments.length > 0) ? (
          <select
            value={document.id}
            onChange={(event) => void handleOpenSavedDocument(event.target.value)}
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
            onClick={() => void handleCloseDocument()}
            disabled={closingDocument || restoring || saveState === 'saving'}
            title={t('designCloseDocument')}
            aria-label={t('designCloseDocument')}
            className="ml-1 flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span className="hidden sm:inline">{t('designCloseDocument')}</span>
          </button>
        ) : null}
        {editorMode === 'pptx' ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <span className="hidden text-[11px] text-ds-muted lg:inline">{nativeDirty ? t('designPptxNativeUnsaved') : ''}</span>
            <button type="button" onClick={() => void handleImportPptx()} disabled={importing} title={t('designImportPptx')} aria-label={t('designImportPptx')} className="flex min-h-8 min-w-8 items-center justify-center rounded-md px-2 text-ds-faint hover:bg-ds-hover"><Upload className="h-4 w-4" /></button>
            <button type="button" onClick={() => void handleInsertIntoWrite()} title={t('designInsertWrite')} aria-label={t('designInsertWrite')} className="flex min-h-8 min-w-8 items-center justify-center rounded-md px-2 text-ds-faint hover:bg-ds-hover"><Share2 className="h-4 w-4" /></button>
            <button type="button" onClick={() => void flushDesignSave().then((saved) => { if (saved) onOpenWrite() })} title={t('write')} aria-label={t('write')} className="min-h-8 rounded-md px-2 text-[11px] text-ds-faint hover:bg-ds-hover">{t('write')}</button>
          </div>
        ) : <span
          className={`ml-auto text-[11px] ${
            saveState === 'error' ? 'text-red-600' : 'text-ds-faint'
          }`}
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
        </span>}
      </header>

      {!document && restoring ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-ds-faint">
          <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
        </div>
      ) : !document ? (
        /* 无文档：新建引导 */
        <div className="flex min-h-0 flex-1 items-center justify-center p-8">
          <div className="max-w-md text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
              <Palette className="h-8 w-8 text-accent" strokeWidth={1.6} />
            </div>
            <h2 className="mb-2 text-lg font-semibold text-ds-ink">{t('designEmptyTitle')}</h2>
            <p className="mb-6 text-[13px] leading-relaxed text-ds-faint">{t('designEmptyHint')}</p>
            <button
              type="button"
              onClick={() => setNewDocDialogOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-accent/90"
            >
              <Plus className="h-4 w-4" strokeWidth={1.9} />
              {t('designNewDocument')}
            </button>
            <button type="button" onClick={() => void handleImportPptx()} disabled={importing} className="ml-2 inline-flex min-h-10 items-center gap-2 rounded-lg border border-ds-border px-4 py-2 text-[13px] text-ds-ink hover:bg-ds-hover">
              <Upload className="h-4 w-4" />{importing ? t('designImporting') : t('designImportPptx')}
            </button>
          </div>
        </div>
      ) : (
        /* 有文档：工具栏 + 画布 */
        <>
          {editorMode === 'canvas' ? <div data-testid="free-canvas-toolbar" className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-ds-border-muted px-3">
            {TOOL_BUTTONS.map(({ tool, icon: Icon, labelKey }) => (
              <button
                key={tool}
                type="button"
                onClick={() => handleToolClick(tool)}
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
              onClick={() => void handleImportImage()}
              disabled={importingImage}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
              title={t('designImportImage')}
              aria-label={t('designImportImage')}
            >
              {importingImage
                ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.85} />
                : <ImagePlus className="h-4 w-4" strokeWidth={1.85} />}
            </button>
            <button
              type="button"
              onClick={() => setAiImageOpen((v) => !v)}
              disabled={aiImageGenerating}
              className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] transition ${
                aiImageOpen
                  ? 'bg-accent/15 text-accent'
                  : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
              } disabled:cursor-not-allowed disabled:opacity-40`}
              title={t('designAiImageGenerate')}
              aria-label={t('designAiImageGenerate')}
            >
              {aiImageGenerating
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} />
                : <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />}
              <span className="hidden xl:inline">{t('designAiImageGenerate')}</span>
            </button>
            <div className="mx-1 h-5 w-px bg-ds-border-muted" />
            <button
              type="button"
              onClick={() => { void loadPresetShapes(); setSidebarTab('shapes') }}
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                sidebarTab === 'shapes' ? 'bg-accent/15 text-accent' : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
              }`}
              title={t('designPresetShapes')}
              aria-label={t('designPresetShapes')}
            >
              <Shapes className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={groupSelectedElements}
              disabled={selectedElementIds.length < 2}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
              title={t('designGroup')}
              aria-label={t('designGroup')}
            >
              <Group className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={ungroupSelectedElements}
              disabled={!hasGroupSelection}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
              title={t('designUngroup')}
              aria-label={t('designUngroup')}
            >
              <Ungroup className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={duplicateSelectedElements}
              disabled={selectedElementIds.length === 0}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
              title={t('designDuplicateSelected')}
              aria-label={t('designDuplicateSelected')}
            >
              <Copy className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={() => void removeSelectedElements()}
              disabled={selectedElementIds.length === 0}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-red-500/10 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30"
              title={t('designDeleteSelected')}
              aria-label={t('designDeleteSelected')}
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <div className="mx-1 h-5 w-px bg-ds-border-muted" />
            <button
              type="button"
              onClick={undo}
              disabled={historyUndoCount === 0}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-30"
              title={t('designUndo')}
              aria-label={t('designUndo')}
            >
              <Undo2 className="h-4 w-4" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={redo}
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
                    onClick={() => setPageDisplayMode(activePage.id, 'editable')}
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
                    onClick={() => setPageDisplayMode(activePage.id, 'fidelity')}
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
                onClick={() => void handleImportPptx()}
                disabled={importing}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-40"
                title={t('designImportPptx')}
                aria-label={t('designImportPptx')}
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} /> : <Upload className="h-3.5 w-3.5" strokeWidth={1.85} />}
                <span className="text-[12px]">{t('designImportPptx')}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportPptx()}
                disabled={exporting !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                title={t('designExportPptx')}
                aria-label={t('designExportPptx')}
              >
                {exporting === 'pptx' ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} /> : <Download className="h-3.5 w-3.5" strokeWidth={1.85} />}
                <span className="text-[12px]">{t('designExportPptx')}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportImage('png')}
                disabled={exporting !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                title={t('designExportPng')}
                aria-label={t('designExportPng')}
              >
                {exporting === 'png' ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} /> : <Download className="h-3.5 w-3.5" strokeWidth={1.85} />}
                <span className="text-[12px]">PNG</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportImage('svg')}
                disabled={exporting !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                title={t('designExportSvg')}
                aria-label={t('designExportSvg')}
              >
                {exporting === 'svg' ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} /> : <Download className="h-3.5 w-3.5" strokeWidth={1.85} />}
                <span className="text-[12px]">SVG</span>
              </button>
              <button
                type="button"
                onClick={() => void handleInsertIntoWrite()}
                disabled={exporting !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                title={t('designInsertWrite')}
                aria-label={t('designInsertWrite')}
              >
                {exporting === 'write' ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.85} /> : <Share2 className="h-3.5 w-3.5" strokeWidth={1.85} />}
                <span className="text-[12px]">{t('designInsertWrite')}</span>
              </button>
              <button
                type="button"
                onClick={() => setNewDocDialogOpen(true)}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
                title={t('designNewDocument')}
                aria-label={t('designNewDocument')}
              >
                <Plus className="h-4 w-4" strokeWidth={1.85} />
                <span className="text-[12px]">{t('designNew')}</span>
              </button>
            </div>
          </div> : null}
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
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : document.importReport.summary.warningCount > 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
              }`}
              data-testid="pptx-import-report"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
                <span>{t('designPptxImportReportTitle')}</span>
                <span>{t('designPptxImportReportSlides', { count: document.importReport.convertedSlideCount })}</span>
                <span>{t('designPptxImportReportElements', { count: document.importReport.summary.elementCount })}</span>
                {document.importReport.summary.warningCount > 0 ? (
                  <span>{t('designPptxImportReportWarnings', { count: document.importReport.summary.warningCount })}</span>
                ) : null}
              </div>
              {document.importReport.diagnostics.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px]">
                  {document.importReport.diagnostics.slice(0, 3).map((diagnostic, index) => (
                    <li key={`${diagnostic.code}-${diagnostic.pageNumber ?? 'all'}-${index}`}>
                      {diagnostic.pageNumber ? `${t('designPage')} ${diagnostic.pageNumber}: ` : ''}{diagnostic.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {exportArtifact ? (
            <div className="flex min-h-11 shrink-0 items-center gap-3 border-b border-ds-border-muted bg-ds-card px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px] text-ds-faint">{t('generatedFilesTitle')}</div>
                <div className="truncate text-[12px] font-medium text-ds-ink">
                  {exportArtifact.name}
                </div>
                {artifactActionError ? (
                  <div role="alert" className="mt-1 text-[11px] text-red-600">
                    {artifactActionError}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => void handleArtifactAction('open')}
                disabled={artifactAction !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('generatedFileOpen')}
              </button>
              <button
                type="button"
                onClick={() => void handleArtifactAction('save')}
                disabled={artifactAction !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
              >
                {artifactAction === 'save'
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                  : <Download className="h-3.5 w-3.5" strokeWidth={1.8} />}
                {t('generatedFileDownload')}
              </button>
              <button
                type="button"
                onClick={() => void handleArtifactAction('reveal')}
                disabled={artifactAction !== null}
                className="flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-40"
              >
                <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('generatedFileReveal')}
              </button>
            </div>
          ) : null}
          {/* AI 生图快捷栏（自由画布） */}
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-45"
              >
                {aiImageGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {aiImageGenerating ? t('designAiImageGenerating') : t('designAiImageGenerate')}
              </button>
              <button
                type="button"
                onClick={() => setAiImageOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
                aria-label={t('close')}
              >
                <X className="h-3.5 w-3.5" />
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
          {/* 画布 + 右侧面板（属性/图层） */}
          <div className="flex min-h-0 flex-1">
            {editorMode === 'pptx' && persistedRevision === null ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-sm text-ds-muted"><Loader2 className="h-4 w-4 animate-spin" />{saveState === 'error' ? saveError : t('designPptxNativeLoading')}</div>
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
                protectedObjectCount={document.pptx?.importReport?.objects.filter((item) => item.support === 'protected').length ?? 0}
                protectedSourceIds={document.pptx?.importReport?.objects.filter((item) => item.support === 'protected').map((item) => ({ pageIndex: item.pageIndex, id: item.id, sourcePart: item.sourcePart, reason: item.reason })) ?? []}
                unsupportedObjectCount={document.pptx?.importReport?.objects.filter((item) => item.support === 'unsupported' || item.support === 'failed').length ?? 0}
                onToggleSlides={() => setPptxSlidesRailOpen((value) => !value)}
                onTogglePanels={() => setPptxPanelsOpen((value) => !value)}
                referencePreview={activePage?.fidelityImageAssetId ? assetDataUrls[activePage.fidelityImageAssetId] : undefined}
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
            {editorMode !== 'pptx' ? (
              <div className="flex w-72 shrink-0 flex-col border-l border-ds-border-muted bg-ds-card/95">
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
                />
              </div>
            ) : null}
          </div>
          {/* 底部页面导航条 */}
          {editorMode === 'canvas' ? <DesignPageBar
            document={document}
            activePageId={activePageId}
            assetDataUrls={assetDataUrls}
            onAddPage={addPage}
            onSelectPage={setActivePage}
            onMovePage={movePage}
            onRemovePage={() => activePageId && removePage(activePageId)}
          /> : null}
        </>
      )}

      <DesignNewDocumentDialog
        open={newDocDialogOpen}
        defaultKind={typeof window.workwise?.createDesignPptxDocument === 'function' ? 'pptx' : 'free-canvas'}
        onClose={() => setNewDocDialogOpen(false)}
        onCreate={(options: DesignNewDocumentOptions) => {
          void (async () => {
            if (!(await flushDesignSave())) {
              setOperationNotice({
                tone: 'error',
                message: t('designSaveFailed')
              })
              return
            }
            if (options.kind === 'pptx' && typeof window.workwise?.createDesignPptxDocument === 'function') {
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

/**
 * 右侧面板：助手 / 属性 / 图层 / 形状库。
 *
 * 模块级组件：避免在 DesignWorkspaceView 每次渲染时重建组件类型，
 * 否则子树的卸载/重建会让 Design 助手会话在状态更新时反复重连，
 * 最终触发 React error #185（maximum update depth exceeded）。
 */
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
  onInsertPreset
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
}): ReactElement {
  const { t } = useTranslation('common')
  const activePage = useDesignWorkspaceStore((s): DesignPage | undefined =>
    s.document && s.activePageId
      ? s.document.pages.find((item) => item.id === s.activePageId)
      : undefined
  )
  return (
    <>
      <div className="flex shrink-0 border-b border-ds-border-muted">
        <button
          type="button"
          onClick={() => onTabChange('assistant')}
          className={`flex flex-1 items-center justify-center gap-1 py-2 text-[12px] font-medium transition ${
            sidebarTab === 'assistant'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('designAssistant')}
        </button>
        <button
          type="button"
          onClick={() => onTabChange('properties')}
          className={`flex-1 py-2 text-[12px] font-medium transition ${
            sidebarTab === 'properties'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          {t('designProperties')}
        </button>
        <button
          type="button"
          onClick={() => onTabChange('layers')}
          className={`flex-1 py-2 text-[12px] font-medium transition ${
            sidebarTab === 'layers'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          {t('designLayers')}
        </button>
        <button
          type="button"
          onClick={() => {
            void onLoadPresets()
            onTabChange('shapes')
          }}
          className={`flex-1 py-2 text-[12px] font-medium transition ${
            sidebarTab === 'shapes'
              ? 'border-b-2 border-accent text-accent'
              : 'text-ds-faint hover:text-ds-ink'
          }`}
        >
          {t('designShapeLibraryTab')}
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {sidebarTab === 'assistant'
          ? document && activePage
            ? (
                <DesignAssistantPanel
                  key={designAssistantScopeKey(document.id, activePage.id)}
                  document={document}
                  page={activePage}
                  workspaceRoot={workspaceRoot}
                  selectedElementIds={selectedElementIds}
                  commandNotice={assistantCommandNotice}
                  disabled={restoring}
                />
              )
            : null
          : sidebarTab === 'properties'
          ? <DesignPropertiesPanel />
          : sidebarTab === 'layers'
            ? <DesignLayersPanel />
            : <DesignShapeLibraryPanel presetShapes={presetShapes} onInsertPreset={onInsertPreset} />}
      </div>
    </>
  )
}

/** 底部页面导航条：显示页面缩略条 + 增删。模块级组件，避免每次渲染重建类型。 */
function DesignPageBar({
  document,
  activePageId,
  assetDataUrls,
  onAddPage,
  onSelectPage,
  onMovePage,
  onRemovePage
}: {
  document: DesignDocumentV1 | null
  activePageId: string | null
  assetDataUrls: Record<string, string>
  onAddPage: () => void
  onSelectPage: (id: string) => void
  onMovePage: (fromIndex: number, toIndex: number) => void
  onRemovePage: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const allPages = document?.pages ?? []
  const [query, setQuery] = useState('')
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const visiblePages = allPages.filter((page, index) => {
    if (!query.trim()) return true
    const term = query.trim().toLowerCase()
    return page.name.toLowerCase().includes(term) || String(index + 1).includes(term)
  })
  return (
    <div className="flex h-14 shrink-0 items-center gap-1 border-t border-ds-border-muted bg-ds-card/95 px-2">
      <button
        type="button"
        onClick={onAddPage}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
        title={t('designAddPage')}
        aria-label={t('designAddPage')}
      >
        <Plus className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <label className="flex h-7 w-28 shrink-0 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-ds-faint">
        <Search className="h-3.5 w-3.5" strokeWidth={1.8} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('designPageSearch')}
          aria-label={t('designPageSearch')}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-ds-ink outline-none placeholder:text-ds-faint"
        />
      </label>
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
        {visiblePages.map((page) => {
          const index = allPages.findIndex((item) => item.id === page.id)
          const reference = page.fidelityImageAssetId ? assetDataUrls[page.fidelityImageAssetId] : undefined
          return (
          <button
            key={page.id}
            type="button"
            onClick={() => onSelectPage(page.id)}
            draggable={allPages.length > 1 && !query}
            onDragStart={() => setDraggedIndex(index)}
            onDragEnd={() => setDraggedIndex(null)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => {
              if (draggedIndex !== null && draggedIndex !== index) onMovePage(draggedIndex, index)
              setDraggedIndex(null)
            }}
            className={`flex h-11 min-w-[74px] shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] transition ${
              page.id === activePageId
                ? 'border-accent/50 bg-accent/10 text-accent'
                : 'border-transparent text-ds-faint hover:border-ds-border hover:bg-ds-hover/50 hover:text-ds-ink'
            }`}
            title={page.name}
          >
            <span className="flex h-8 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-ds-border-muted bg-white">
              {reference ? (
                <img src={reference} alt="" className="h-full w-full object-contain" draggable={false} />
              ) : (
                <span className="h-full w-full" style={{ background: `linear-gradient(135deg, #${page.background ?? 'FFFFFF'} 0%, #E8EDF3 100%)` }} />
              )}
            </span>
            <span className="min-w-0 text-left"><span className="block font-mono opacity-60">{index + 1}</span><span className="block max-w-[54px] truncate">{page.name}</span></span>
          </button>
          )
        })}
      </div>
      {allPages.length > 1 ? (
        <button
          type="button"
          onClick={onRemovePage}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-red-500/10 hover:text-red-600"
          title={t('designRemovePage')}
          aria-label={t('designRemovePage')}
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.85} />
        </button>
      ) : null}
    </div>
  )
}
