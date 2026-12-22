import { useCallback, useEffect, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesignDocumentV1 } from '@shared/design-document'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import {
  designExportFileStem,
  designPageToPngBase64,
  designPageToSvg,
  encodeUtf8Base64
} from '../../design/design-export'
import {
  formatLinkedDesignFigureMarkdown,
  hasLinkedDesignFigure,
  insertDesignMarkdownIntoWrite,
  syncLinkedDesignFiguresInMarkdown
} from '../../design/design-write-insertion'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import {
  openGeneratedWorkspaceFile,
  revealGeneratedWorkspaceFile,
  saveGeneratedWorkspaceFileAs
} from '../../lib/generated-file-actions'
import type { NativePptxController } from './PptxEditorAdapter'
import type { DesignEditorMode } from './design-editor-mode'
import type { DesignNotice } from './useDesignPersistence'

export type DesignExportArtifact = {
  path: string
  name: string
  mimeType: string
}

export type DesignInsertToWriteOptions = {
  format?: 'png' | 'svg'
  caption?: string
}

function designArtifactActionFailureMessage(
  result: { ok: boolean; canceled?: boolean; message?: string },
  fallback: string
): string | null {
  if (result.ok || result.canceled) return null
  return result.message?.trim() || fallback
}

export function useDesignExport(options: {
  workspaceRoot: string
  document: DesignDocumentV1 | null
  editorMode: DesignEditorMode
  assetDataUrls: Record<string, string>
  nativeControllerRef: MutableRefObject<NativePptxController | null>
  flushDesignSave: () => Promise<boolean>
  onOpenWrite: () => void
  setOperationNotice: (notice: DesignNotice | null) => void
}) {
  const {
    workspaceRoot,
    document,
    editorMode,
    assetDataUrls,
    nativeControllerRef,
    flushDesignSave,
    onOpenWrite,
    setOperationNotice
  } = options
  const { t } = useTranslation('common')
  const loadDocument = useDesignWorkspaceStore((s) => s.loadDocument)
  const setAssetDataUrl = useDesignWorkspaceStore((s) => s.setAssetDataUrl)

  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState<'pptx' | 'png' | 'svg' | 'write' | null>(null)
  const [exportArtifact, setExportArtifact] = useState<DesignExportArtifact | null>(null)
  const [artifactAction, setArtifactAction] = useState<'open' | 'save' | 'reveal' | null>(null)
  const [artifactActionError, setArtifactActionError] = useState<string | null>(null)

  const resetExportState = useCallback(() => {
    setExportArtifact(null)
    setArtifactAction(null)
    setArtifactActionError(null)
  }, [])

  const handleImportPptx = useCallback(async (): Promise<void> => {
    if (importing) return
    if (typeof window.workwise?.importPptxToDesign !== 'function') return
    setImporting(true)
    try {
      if (!(await flushDesignSave())) {
        setOperationNotice({ tone: 'error', message: t('designSaveFailed') })
        return
      }
      const result = await window.workwise.importPptxToDesign({ workspaceRoot })
      if (result.ok && result.document) {
        loadDocument(result.document, {
          activePageId: result.activePageId,
          persistedRevision: result.persistedRevision ?? null
        })
        await Promise.all(
          result.document.assets.map(async (asset) => {
            const assetResult = await window.workwise.readDesignAsset({
              workspaceRoot,
              documentId: result.document!.id,
              asset
            })
            if (assetResult.ok && assetResult.dataUrl) {
              setAssetDataUrl(asset.id, assetResult.dataUrl)
            }
          })
        )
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
  }, [flushDesignSave, importing, loadDocument, setAssetDataUrl, setOperationNotice, t, workspaceRoot])

  const handleExportPptx = useCallback(async (): Promise<void> => {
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
  }, [document, editorMode, exporting, flushDesignSave, nativeControllerRef, setOperationNotice, t, workspaceRoot])

  const handleExportImage = useCallback(
    async (format: 'png' | 'svg'): Promise<void> => {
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
        const dataBase64 =
          format === 'svg'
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
    },
    [assetDataUrls, document, editorMode, exporting, flushDesignSave, nativeControllerRef, setOperationNotice, t]
  )

  const handleArtifactAction = useCallback(
    async (action: 'open' | 'save' | 'reveal'): Promise<void> => {
      const artifact = exportArtifact
      if (!artifact || artifactAction) return
      setArtifactAction(action)
      setArtifactActionError(null)
      try {
        const result =
          action === 'open'
            ? await openGeneratedWorkspaceFile({ path: artifact.path })
            : action === 'reveal'
              ? await revealGeneratedWorkspaceFile({ path: artifact.path })
              : await saveGeneratedWorkspaceFileAs({
                  sourcePath: artifact.path,
                  suggestedName: artifact.name,
                  mimeType: artifact.mimeType
                })
        const fallback =
          action === 'open'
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
    },
    [artifactAction, exportArtifact, t]
  )

  const handleInsertIntoWrite = useCallback(
    async (insertOptions?: DesignInsertToWriteOptions): Promise<void> => {
      if (!document || exporting !== null) return
      const format = insertOptions?.format ?? 'png'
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
          await window.workwise
            .deleteWorkspaceEntry({ workspaceRoot: writeSnapshot.workspaceRoot, path })
            .catch(() => undefined)
        }
        if (editorMode === 'pptx' && !nativeControllerRef.current) {
          setOperationNotice({ tone: 'error', message: t('designPptxNotReady') })
          return
        }

        const effectiveFormat: 'png' | 'svg' = editorMode === 'pptx' ? 'png' : format
        const dataBase64 =
          editorMode === 'pptx'
            ? (await nativeControllerRef.current!.captureImage('png')).replace(/^data:image\/png;base64,/, '')
            : effectiveFormat === 'svg'
              ? encodeUtf8Base64(designPageToSvg(page, assetDataUrls))
              : await designPageToPngBase64(page, assetDataUrls)
        const pageTag =
          editorMode === 'pptx'
            ? `slide-${(nativeControllerRef.current?.getCurrentSlide() ?? 0) + 1}`
            : designExportFileStem(page.name)
        const result = await window.workwise.saveDesignAssetToWrite({
          workspaceRoot: writeSnapshot.workspaceRoot,
          currentFilePath: writeSnapshot.activeFilePath,
          fileName: `${designExportFileStem(document.name)}-${pageTag}.${effectiveFormat}`,
          dataBase64,
          format: effectiveFormat,
          designDocumentId: document.id,
          designPageId: page.id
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

        let nextMarkdownContent: string
        let syncedExistingCount = 0
        if (effectiveFormat === 'svg') {
          const caption = insertOptions?.caption?.trim() || document.name || page.name
          if (hasLinkedDesignFigure(latest.fileContent, document.id, page.id)) {
            const synced = syncLinkedDesignFiguresInMarkdown(
              latest.fileContent,
              document.id,
              result.markdownPath,
              { page: page.id }
            )
            nextMarkdownContent = synced.content
            syncedExistingCount = synced.updatedCount
          } else {
            const linkedBlock = formatLinkedDesignFigureMarkdown({
              docId: document.id,
              page: page.id,
              caption,
              markdownPath: result.markdownPath
            })
            const blockWithManifest = result.figureMarker ? `${result.figureMarker}\n${linkedBlock}` : linkedBlock
            const insertion = insertDesignMarkdownIntoWrite(
              latest.fileContent,
              writeSnapshot.selection,
              blockWithManifest
            )
            if (!insertion.ok) {
              await cleanupAsset(result.path)
              setOperationNotice({ tone: 'error', message: t('designWriteDocumentChanged') })
              return
            }
            nextMarkdownContent = insertion.content
          }
        } else {
          const altText = (insertOptions?.caption?.trim() || page.name || document.name).replaceAll(']', '\\]')
          const reference = result.figureMarker
            ? `${result.figureMarker}\n![${altText}](${result.markdownPath})`
            : `![${altText}](${result.markdownPath})`
          const insertion = insertDesignMarkdownIntoWrite(latest.fileContent, writeSnapshot.selection, reference)
          if (!insertion.ok) {
            await cleanupAsset(result.path)
            setOperationNotice({ tone: 'error', message: t('designWriteDocumentChanged') })
            return
          }
          nextMarkdownContent = insertion.content
        }

        latest.setFileContent(nextMarkdownContent)
        const saved = await latest.flushSave(writeSnapshot.workspaceRoot)
        if (!saved) {
          latest.setFileContent(writeSnapshot.fileContent)
          latest.setFileError(null)
          await cleanupAsset(result.path)
          setOperationNotice({ tone: 'error', message: t('designWriteSaveFailed') })
          return
        }
        await latest.refreshWorkspace(writeSnapshot.workspaceRoot)
        setOperationNotice({
          tone: 'success',
          message:
            effectiveFormat === 'svg'
              ? syncedExistingCount > 0
                ? `已联动更新写作方案中的 ${syncedExistingCount} 处矢量 SVG 图件引用`
                : '已以矢量 SVG 联动插入写作方案'
              : t('designWriteInsertSuccess')
        })
        onOpenWrite()
      } catch (error) {
        setOperationNotice({
          tone: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
      } finally {
        setExporting(null)
      }
    },
    [assetDataUrls, document, editorMode, exporting, flushDesignSave, nativeControllerRef, onOpenWrite, setOperationNotice, t]
  )

  const handleInsertSvgIntoWrite = useCallback(
    (caption?: string): Promise<void> =>
      handleInsertIntoWrite({ format: 'svg', caption }),
    [handleInsertIntoWrite]
  )

  useEffect(() => {
    const onInsertSvgEvent = (event: Event): void => {
      const detail = (event as CustomEvent<{ caption?: string }> | undefined)?.detail
      void handleInsertSvgIntoWrite(detail?.caption)
    }
    window.addEventListener('workwise:design-insert-write-svg', onInsertSvgEvent)
    return () => {
      window.removeEventListener('workwise:design-insert-write-svg', onInsertSvgEvent)
    }
  }, [handleInsertSvgIntoWrite])

  return {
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
    handleInsertIntoWrite,
    handleInsertSvgIntoWrite
  }
}
