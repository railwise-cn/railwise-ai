import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesignDocumentV1 } from '@shared/design-document'
import type {
  DesignCanvasCommandV1,
  DesignDocumentLoadResult,
  DesignDocumentSummaryV1
} from '@shared/design-workspace'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import {
  hydrateCanvasCommandPresets,
  resolveChainedExpectedRevision,
  selectActiveCanvasCommandsForLatestRequest
} from '../../design/design-command-consumer'
import {
  activeDesignDocumentForWorkspace,
  consumeRequestedDesignDocument,
  forgetActiveDesignDocumentForWorkspace,
  rememberActiveDesignDocument
} from '../../design/design-thread-registry'
import { registerDesignSaveSession, trackDesignSave } from '../../design/design-workspace-safety'
import { clearSurveyDraftSelection, surveyDraftSelection } from '../../agent/survey-collaboration-client'
import { useChatStore } from '../../store/chat-store'
import type { NativePptxController } from './PptxEditorAdapter'
import type { DesignEditorMode } from './design-editor-mode'

export type DesignNotice = {
  tone: 'success' | 'warning' | 'error'
  message: string
}

export type DesignAssistantNotice = {
  tone: 'success' | 'error'
  message: string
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

export function useDesignPersistence(options: {
  workspaceRoot: string
  document: DesignDocumentV1 | null
  activePageId: string | null
  persistedRevision: number | null
  editorMode: DesignEditorMode
  nativeDirty: boolean
  nativeControllerRef: MutableRefObject<NativePptxController | null>
  pendingOperationRef: MutableRefObject<boolean>
  onOpenNewDialog: () => void
  onDocumentClosed: () => void
  onScopeChanged: () => void
  setOperationNotice: (notice: DesignNotice | null) => void
}) {
  const {
    workspaceRoot,
    document,
    activePageId,
    persistedRevision,
    editorMode,
    nativeDirty,
    nativeControllerRef,
    pendingOperationRef,
    onOpenNewDialog,
    onDocumentClosed,
    onScopeChanged,
    setOperationNotice
  } = options
  const { t } = useTranslation('common')
  const runtimeBlocks = useChatStore((state) => state.blocks)

  const closeDocument = useDesignWorkspaceStore((s) => s.closeDocument)
  const loadDocument = useDesignWorkspaceStore((s) => s.loadDocument)
  const setAssetDataUrl = useDesignWorkspaceStore((s) => s.setAssetDataUrl)
  const applyCanvasCommand = useDesignWorkspaceStore((s) => s.applyCanvasCommand)

  const [restoring, setRestoring] = useState(false)
  const [closingDocument, setClosingDocument] = useState(false)
  const [savedDocuments, setSavedDocuments] = useState<DesignDocumentSummaryV1[]>([])
  const [assistantCommandNotice, setAssistantCommandNotice] = useState<DesignAssistantNotice | null>(null)
  const [canvasCommandRetryGeneration, setCanvasCommandRetryGeneration] = useState(0)

  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true))
  const restoreGenerationRef = useRef(0)
  const processedCanvasCommandsRef = useRef(new Set<string>())
  const enqueuedCanvasCommandsRef = useRef(new Set<string>())
  const canvasCommandScopeRef = useRef(0)
  const canvasCommandSaveRetriesRef = useRef(new Map<string, number>())
  const canvasCommandQueueRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    canvasCommandScopeRef.current += 1
    setAssistantCommandNotice(null)
    onScopeChanged()
  }, [activePageId, document?.id, onScopeChanged, workspaceRoot])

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
  }, [setOperationNotice, t, workspaceRoot])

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
          state.persistedRevision === currentDocument.revision &&
          state.saveState !== 'error'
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
          return [summary, ...current.filter((item) => item.id !== summary.id)].sort(
            (left, right) => right.updatedAt - left.updatedAt
          )
        })
        window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
        const latest = useDesignWorkspaceStore.getState()
        return (
          latest.workspaceRoot === workspaceRoot &&
          latest.document?.id === currentDocument.id &&
          latest.document.revision === latest.persistedRevision &&
          latest.saveState === 'saved' &&
          !latest.nativeDirty &&
          !nativeControllerRef.current?.isDirty()
        )
      })
    saveQueueRef.current = operation
    return operation
  }), [nativeControllerRef, t, workspaceRoot])

  const handleCloseDocument = useCallback(async (): Promise<void> => {
    if (closingDocument) return
    setClosingDocument(true)
    try {
      const saved = workspaceRoot.trim()
        ? await flushDesignSave()
        : !nativeControllerRef.current?.isDirty()
      if (!saved) {
        setOperationNotice({ tone: 'error', message: t('designCloseSaveFailed') })
        return
      }
      canvasCommandScopeRef.current += 1
      restoreGenerationRef.current += 1
      forgetActiveDesignDocumentForWorkspace(workspaceRoot)
      closeDocument()
      onDocumentClosed()
      setOperationNotice(null)
    } finally {
      setClosingDocument(false)
    }
  }, [closeDocument, closingDocument, flushDesignSave, nativeControllerRef, onDocumentClosed, setOperationNotice, t, workspaceRoot])

  useEffect(
    () =>
      registerDesignSaveSession({
        flush: flushDesignSave,
        isNativeDirty: () => Boolean(nativeControllerRef.current?.isDirty()),
        isBusy: () => pendingOperationRef.current
      }),
    [flushDesignSave, nativeControllerRef, pendingOperationRef]
  )

  useEffect(() => {
    if (!nativeDirty) return
    const timer = window.setTimeout(() => void flushDesignSave(), 3000)
    return () => window.clearTimeout(timer)
  }, [nativeDirty, flushDesignSave])

  const restoreDesignDocument = useCallback(
    async (documentId?: string): Promise<DesignDocumentLoadResult | null> => {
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
          await Promise.all(
            result.document.assets.map(async (asset) => {
              const assetResult = await window.workwise.readDesignAsset({
                workspaceRoot,
                documentId: result.document!.id,
                asset
              })
              if (generation === restoreGenerationRef.current && assetResult.ok && assetResult.dataUrl) {
                setAssetDataUrl(asset.id, assetResult.dataUrl)
              }
            })
          )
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
    },
    [loadDocument, setAssetDataUrl, setOperationNotice, t, workspaceRoot]
  )

  useEffect(() => {
    canvasCommandScopeRef.current += 1
    setSavedDocuments([])
    processedCanvasCommandsRef.current.clear()
    enqueuedCanvasCommandsRef.current.clear()
    canvasCommandSaveRetriesRef.current.clear()
    const retained = useDesignWorkspaceStore.getState()
    if (retained.workspaceRoot === workspaceRoot && retained.document) {
      void refreshSavedDocuments().catch(() => undefined)
      return () => {
        restoreGenerationRef.current += 1
      }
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
    const rememberedDocumentId =
      pendingSurvey?.kind === 'design' && pendingSurvey.workspace === workspaceRoot
        ? pendingSurvey.documentId
        : activeDesignDocumentForWorkspace(workspaceRoot)
    if (pendingSurvey?.kind === 'design' && pendingSurvey.workspace === workspaceRoot) {
      clearSurveyDraftSelection()
    }
    void restoreDesignDocument(rememberedDocumentId || undefined).then((result) => {
      if (rememberedDocumentId && result?.code === 'not_found') void restoreDesignDocument()
    })
    return () => {
      restoreGenerationRef.current += 1
    }
  }, [closeDocument, refreshSavedDocuments, restoreDesignDocument, setOperationNotice, workspaceRoot])

  useEffect(() => {
    if (
      restoring ||
      !document ||
      !activePageId ||
      (persistedRevision !== null && persistedRevision === document.revision)
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      void flushDesignSave()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [activePageId, document, editorMode, flushDesignSave, persistedRevision, restoring])

  const enqueueCanvasCommands = useCallback(
    (incomingCommands: DesignCanvasCommandV1[]): void => {
      const currentState = useDesignWorkspaceStore.getState()
      const currentDoc = currentState.document
      const currentPageId = currentState.activePageId
      if (restoring || !currentDoc || !currentPageId || editorMode === 'pptx') return

      const selection = selectActiveCanvasCommandsForLatestRequest(incomingCommands, {
        workspaceRoot,
        documentId: currentDoc.id,
        pageId: currentPageId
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

      const batchTurnBaseRevision = pendingCommands[0].expectedRevision
      for (const command of pendingCommands) {
        enqueuedCanvasCommandsRef.current.add(command.idempotencyKey)
        const commandScope = canvasCommandScopeRef.current
        let markProcessed = false
        const queued = canvasCommandQueueRef.current
          .catch(() => undefined)
          .then(async () => {
            if (commandScope !== canvasCommandScopeRef.current) return
            const hydrated = await hydrateCanvasCommandPresets(command)
            if (commandScope !== canvasCommandScopeRef.current) return
            const liveDoc = useDesignWorkspaceStore.getState().document
            const effectiveExpectedRevision = liveDoc
              ? resolveChainedExpectedRevision(
                  hydrated.expectedRevision,
                  batchTurnBaseRevision,
                  liveDoc.revision
                )
              : hydrated.expectedRevision
            const ack = applyCanvasCommand(
              effectiveExpectedRevision === hydrated.expectedRevision
                ? hydrated
                : { ...hydrated, expectedRevision: effectiveExpectedRevision },
              workspaceRoot
            )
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
              const retryCount = (canvasCommandSaveRetriesRef.current.get(command.idempotencyKey) ?? 0) + 1
              canvasCommandSaveRetriesRef.current.set(command.idempotencyKey, retryCount)
              if (retryCount < 3) {
                window.setTimeout(() => {
                  if (commandScope === canvasCommandScopeRef.current) {
                    setCanvasCommandRetryGeneration((value) => value + 1)
                  }
                }, retryCount * 750)
              }
            }
            setAssistantCommandNotice(
              saved
                ? {
                    tone: 'success',
                    message: t('designAssistantApplied', { count: ack.appliedOperations })
                  }
                : {
                    tone: 'error',
                    message: t('designAssistantSaveFailed')
                  }
            )
          })
          .finally(() => {
            if (markProcessed && commandScope === canvasCommandScopeRef.current) {
              processedCanvasCommandsRef.current.add(command.idempotencyKey)
            }
            enqueuedCanvasCommandsRef.current.delete(command.idempotencyKey)
          })
        canvasCommandQueueRef.current = queued
      }
    },
    [applyCanvasCommand, editorMode, flushDesignSave, restoring, t, workspaceRoot]
  )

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
    if (commands.length > 0) {
      enqueueCanvasCommands(commands)
    }
  }, [activePageId, canvasCommandRetryGeneration, document, editorMode, enqueueCanvasCommands, restoring, runtimeBlocks])

  const handleOpenSavedDocument = useCallback(
    async (documentId: string): Promise<void> => {
      if (!documentId || documentId === document?.id || restoring) return
      if (!(await flushDesignSave())) {
        setOperationNotice({ tone: 'error', message: t('designSaveFailed') })
        return
      }
      await restoreDesignDocument(documentId)
    },
    [document?.id, flushDesignSave, restoreDesignDocument, restoring, setOperationNotice, t]
  )

  useEffect(() => {
    const openDocument = (event: Event): void => {
      const documentId = (event as CustomEvent<{ documentId?: string }>).detail?.documentId?.trim()
      if (documentId) void handleOpenSavedDocument(documentId)
    }
    const newDocument = (): void => onOpenNewDialog()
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
  }, [closeDocument, handleOpenSavedDocument, onOpenNewDialog, refreshSavedDocuments, restoreDesignDocument, workspaceRoot])

  useEffect(() => {
    const requestedDocumentId = consumeRequestedDesignDocument()
    if (requestedDocumentId) void handleOpenSavedDocument(requestedDocumentId)
  }, [handleOpenSavedDocument])

  return {
    restoring,
    closingDocument,
    savedDocuments,
    assistantCommandNotice,
    refreshSavedDocuments,
    flushDesignSave,
    handleCloseDocument,
    handleOpenSavedDocument,
    enqueueCanvasCommands
  }
}
