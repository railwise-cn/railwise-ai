import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  AlertTriangle,
  Download,
  Eye,
  FileSliders,
  ImagePlus,
  Layers3,
  Loader2,
  PanelLeft,
  PanelRight,
  Save,
  ShieldAlert,
  Sparkles,
  StickyNote,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  createPptxViewer,
  loadPresentation,
  revokeBlobUrls,
  type PptxElement,
  type PptxSlide,
  type PptxViewerInstance
} from 'pptx-vanilla-viewer'
import { translationsZhCN } from 'pptx-vanilla-viewer/i18n/zh-CN'
import { PPTX_EDITOR_SOURCE } from '@shared/pptx-editor-adapter'
import type { DesignImportDiagnostic } from '@shared/design-document'
import type { DesignPptxRevisionMetadata } from '@shared/design-workspace'
import { NativePptxAssistant } from './NativePptxAssistant'
import {
  assertNativePptxRoundTrip,
  isProtectedNativeElement,
  nativeElementEntries,
  type NativePptxProposal,
  type NativePptxSnapshot
} from './native-pptx-model'
import {
  PPTX_VIEWER_LIMITS,
  PptxDeckHost,
  currentViewerThemeMode,
  encodeUtf8ToBase64,
  readViewerBytesForSave,
  viewerThemeFor,
  type PptxDeckHostHandle,
  type PptxDeckPersistInput
} from './PptxDeckHost'

type NativeEditorState = 'loading' | 'ready' | 'unavailable' | 'error'
type SaveState = 'saved' | 'dirty' | 'saving' | 'error'

export type NativePptxController = {
  save: () => Promise<boolean>
  exportPptx: () => Promise<void>
  exportPdf: () => Promise<void>
  exportImage: (format: 'png' | 'svg') => Promise<void>
  captureImage: (format: 'png' | 'svg') => Promise<string>
  insertImage: (dataUrl: string, width?: number, height?: number) => void
  getCurrentSlide: () => number
  goToSlide: (index: number) => void
  addSlide: () => void
  moveSlide: (from: number, to: number) => void
  deleteCurrentSlide: () => void
  undo: () => void
  redo: () => void
  isDirty: () => boolean
}

export type PptxEditorAdapterProps = {
  documentName: string
  documentId: string
  workspaceRoot: string
  expectedSourceSha256?: string
  slidesRailOpen: boolean
  panelsOpen: boolean
  onUseCanvas: () => void
  onToggleSlides: () => void
  onTogglePanels: () => void
  onControllerReady?: (controller: NativePptxController | null) => void
  onActiveSlideChange?: (index: number) => void
  onDirtyChange?: (dirty: boolean) => void
  children?: ReactNode
  reportStatus?: 'complete' | 'partial' | 'blocked'
  protectedObjectCount?: number
  unsupportedObjectCount?: number
  diagnostics?: DesignImportDiagnostic[]
  protectedSourceIds?: Array<{ pageIndex: number; id: string; sourcePart?: string; reason?: string }>
  referencePreview?: string
}

const HIDDEN_INSPECTOR_CARDS = ['theme', 'themeOverride', 'templateBackground'] as const

export function PptxEditorAdapter(props: PptxEditorAdapterProps): ReactElement {
  const {
    documentName,
    documentId,
    workspaceRoot,
    expectedSourceSha256,
    slidesRailOpen,
    panelsOpen,
    onUseCanvas,
    onToggleSlides,
    onTogglePanels,
    diagnostics = [],
    reportStatus = 'partial',
    protectedObjectCount = 0,
    unsupportedObjectCount = 0
  } = props
  const { t, i18n } = useTranslation('common')
  const locale: 'zh-CN' | 'en' = /^zh/i.test(i18n.resolvedLanguage || i18n.language) ? 'zh-CN' : 'en'
  const callbacks = useRef(props)
  callbacks.current = props

  const deckHostRef = useRef<PptxDeckHostHandle>(null)
  const referenceHost = useRef<HTMLDivElement>(null)
  const referenceRef = useRef<PptxViewerInstance | null>(null)
  const revisionRef = useRef<DesignPptxRevisionMetadata | null>(null)
  const loadToken = useRef(0)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const aiImagePopoverRef = useRef<HTMLDivElement>(null)

  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null)
  const [sourceVersion, setSourceVersion] = useState(0)
  const [nativeState, setNativeState] = useState<NativeEditorState>('loading')
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [message, setMessage] = useState<string | null>(null)
  const [displayMode, setDisplayMode] = useState<'edit' | 'reference' | 'compare'>('edit')
  const [referenceState, setReferenceState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [aiImageOpen, setAiImageOpen] = useState(false)
  const [aiImagePrompt, setAiImagePrompt] = useState('')
  const [aiImageBusy, setAiImageBusy] = useState(false)

  // Keep reference viewer synchronized with theme & locale
  useEffect(() => {
    const syncTheme = (): void => {
      referenceRef.current?.setTheme(viewerThemeFor(currentViewerThemeMode()))
    }
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    referenceRef.current?.setLocale?.(locale)
  }, [locale])

  useEffect(() => {
    if (!exportMenuOpen && !aiImageOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (exportMenuOpen && exportMenuRef.current && target && !exportMenuRef.current.contains(target)) {
        setExportMenuOpen(false)
      }
      if (aiImageOpen && aiImagePopoverRef.current && target && !aiImagePopoverRef.current.contains(target)) {
        setAiImageOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setExportMenuOpen(false)
        setAiImageOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [aiImageOpen, exportMenuOpen])

  const protectedElement = useCallback((element: PptxElement, slide: PptxSlide): boolean => {
    const identity = slide.sourceSlideId || slide.id
    const originalIndexes = deckHostRef.current?.getOriginalSlideIndexes()
    return (
      isProtectedNativeElement(element) ||
      (callbacks.current.protectedSourceIds ?? []).some(
        (item) =>
          item.id === element.shapeId &&
          (item.sourcePart === identity || item.pageIndex === originalIndexes?.get(identity))
      )
    )
  }, [])

  const syncReference = useCallback((): void => {
    const viewer = deckHostRef.current?.getViewer()
    const reference = referenceRef.current
    if (!viewer || !reference) return
    const slide = viewer.getActiveSlide?.()
    const identity = slide?.sourceSlideId || slide?.id
    const index = reference.getSlides().findIndex((item) => (item.sourceSlideId || item.id) === identity)
    if (index >= 0) {
      reference.goToSlide(index)
      setReferenceState('ready')
    } else {
      setReferenceState('missing')
    }
  }, [])

  const validateRoundTrip = useCallback(async (bytes: Uint8Array, viewer: PptxViewerInstance): Promise<void> => {
    const expected = viewer.getSlides?.()
    if (!expected) throw new Error('Native PPTX model is unavailable.')
    const loaded = await loadPresentation(new Uint8Array(bytes).buffer, {
      limits: PPTX_VIEWER_LIMITS,
      allowExternalImages: false
    })
    try {
      assertNativePptxRoundTrip(expected, loaded.slides)
    } finally {
      revokeBlobUrls(loaded.blobUrls)
      loaded.handler.dispose()
    }
  }, [])

  const handlePersistBytes = useCallback(
    async ({ bytes, viewer }: PptxDeckPersistInput): Promise<boolean> => {
      const current = revisionRef.current
      if (!current) throw new Error(t('designPptxNativeSourceUnavailable'))
      await validateRoundTrip(bytes, viewer)
      const saved = await window.workwise.saveDesignPptxRevision({
        workspaceRoot,
        documentId,
        expectedSha256: current.sha256,
        bytes
      })
      if (!saved.ok || !saved.revision) {
        throw new Error(saved.message || t('designPptxNativeSaveFailed'))
      }
      revisionRef.current = saved.revision
      if (saved.writeBackWarning) {
        setMessage(saved.writeBackWarning)
      }
      return true
    },
    [documentId, t, validateRoundTrip, workspaceRoot]
  )

  // Load initial active PPTX revision bytes from main process
  useEffect(() => {
    const currentToken = ++loadToken.current
    let mounted = true
    revisionRef.current = null
    setSourceBytes(null)
    setNativeState('loading')
    setSaveState('saved')
    setMessage(null)
    callbacks.current.onDirtyChange?.(false)
    referenceRef.current?.destroy()
    referenceRef.current = null

    const api = window.workwise
    if (!workspaceRoot || typeof api?.readDesignPptxRevision !== 'function') {
      setNativeState('unavailable')
      setMessage(t('designPptxNativeApiUnavailable'))
      return
    }
    void api
      .readDesignPptxRevision({ workspaceRoot, documentId })
      .then((result) => {
        if (!mounted || currentToken !== loadToken.current) return
        if (!result.ok || !result.revision || !result.bytes) {
          throw new Error(result.message || t('designPptxNativeSourceUnavailable'))
        }
        if (
          result.revision.kind === 'source' &&
          expectedSourceSha256 &&
          result.revision.sha256 !== expectedSourceSha256
        ) {
          throw new Error(t('designPptxNativeSourceMismatch'))
        }
        revisionRef.current = result.revision
        setSourceBytes(new Uint8Array(result.bytes))
        setSourceVersion((v) => v + 1)
      })
      .catch((error: unknown) => {
        if (mounted && currentToken === loadToken.current) {
          setNativeState('error')
          setMessage(error instanceof Error ? error.message : String(error))
        }
      })

    return () => {
      mounted = false
      loadToken.current += 1
      callbacks.current.onControllerReady?.(null)
      referenceRef.current?.destroy()
      referenceRef.current = null
    }
  }, [documentId, expectedSourceSha256, t, workspaceRoot])

  // Lazy readonly reference viewer for Original / Compare mode
  useEffect(() => {
    if (displayMode === 'edit' || nativeState !== 'ready' || referenceRef.current) return
    let canceled = false
    const currentToken = loadToken.current
    setReferenceState('loading')
    void window.workwise
      .readDesignPptxRevision({ workspaceRoot, documentId, kind: 'source' })
      .then((result) => {
        if (canceled) return
        if (
          !result.ok ||
          !result.bytes ||
          result.revision?.kind !== 'source' ||
          (expectedSourceSha256 && result.revision.sha256 !== expectedSourceSha256)
        ) {
          throw new Error('Original PPTX is unavailable.')
        }
        referenceRef.current = createPptxViewer(referenceHost.current!, {
          source: new Uint8Array(result.bytes),
          fileName: documentName,
          theme: viewerThemeFor(currentViewerThemeMode()),
          locale,
          messages: { 'zh-CN': translationsZhCN },
          editable: false,
          readOnly: true,
          showToolbar: false,
          showThumbnails: false,
          showInspector: false,
          allowExternalContent: false,
          googleFonts: false,
          autosave: false,
          limits: PPTX_VIEWER_LIMITS,
          showCompatibilityToasts: false,
          onHyperlinkClick: () => false,
          onLoad: () => {
            if (currentToken === loadToken.current) {
              setReferenceState('ready')
              syncReference()
            }
          },
          onError: () => {
            if (currentToken === loadToken.current) setReferenceState('missing')
          }
        })
      })
      .catch(() => {
        if (!canceled) setReferenceState('missing')
      })
    return () => {
      canceled = true
    }
  }, [displayMode, documentId, documentName, expectedSourceSha256, locale, nativeState, syncReference, workspaceRoot])

  const save = useCallback(async (): Promise<boolean> => {
    setMessage(null)
    return (await deckHostRef.current?.save()) ?? false
  }, [])

  const captureImage = useCallback(async (format: 'png' | 'svg'): Promise<string> => {
    if (!deckHostRef.current) throw new Error('PPTX viewer is unavailable.')
    return deckHostRef.current.captureImage(format)
  }, [])

  const exportImage = useCallback(
    async (format: 'png' | 'svg'): Promise<void> => {
      setExportMenuOpen(false)
      try {
        const url = await captureImage(format)
        const dataBase64 =
          format === 'png'
            ? url.split(',')[1]
            : encodeUtf8ToBase64(decodeURIComponent(url.split(',')[1]))
        const currentSlide = deckHostRef.current?.getViewer()?.getCurrentSlide?.() ?? 0
        const result = await window.workwise.saveWorkspaceFileAs({
          suggestedName: `${documentName.replace(/\.pptx$/i, '')}-${currentSlide + 1}.${format}`,
          dataBase64,
          mimeType: `image/${format === 'svg' ? 'svg+xml' : 'png'}`
        })
        if (!result.ok && !result.canceled) throw new Error(result.message)
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    },
    [captureImage, documentName]
  )

  const exportPptx = useCallback(async (): Promise<void> => {
    setExportMenuOpen(false)
    const viewer = deckHostRef.current?.getViewer()
    if (!viewer || nativeState !== 'ready') return
    try {
      setMessage(null)
      const suggestedName = `${documentName.replace(/\.pptx$/i, '')}-edited.pptx`
      let outputPath: string | undefined
      if (typeof window.workwise.pickDesignExportPath === 'function') {
        const picked = await window.workwise.pickDesignExportPath({ name: suggestedName, format: 'pptx' })
        if (!picked.ok || picked.canceled || !picked.path) return
        outputPath = picked.path
      }
      const { bytes } = await readViewerBytesForSave(viewer)
      await validateRoundTrip(bytes, viewer)
      const result = await window.workwise.exportDesignPptxBytes({
        workspaceRoot,
        documentId,
        name: suggestedName,
        expectedSlideCount: viewer.getSlideCount(),
        ...(outputPath ? { outputPath } : {}),
        bytes
      })
      if (!result.ok && !result.canceled) {
        throw new Error(result.message || t('designPptxNativeExportFailed'))
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [documentId, documentName, nativeState, t, validateRoundTrip, workspaceRoot])

  const exportPdf = useCallback(async (): Promise<void> => {
    setExportMenuOpen(false)
    if (!deckHostRef.current || nativeState !== 'ready' || exportingPdf) return
    setExportingPdf(true)
    setMessage(null)
    try {
      const result = await deckHostRef.current.exportPdf(documentName)
      if (!result.ok && !result.canceled) {
        throw new Error(result.message || t('designPptxPdfExportUnavailable'))
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setExportingPdf(false)
    }
  }, [documentName, exportingPdf, nativeState, t])

  const insertImage = useCallback((dataUrl: string, width = 480, height = 320): void => {
    const viewer = deckHostRef.current?.getViewer()
    if (!viewer || typeof viewer.addElement !== 'function') return
    const { width: canvasW, height: canvasH } = deckHostRef.current?.getCanvasSize() ?? {
      width: 1280,
      height: 720
    }
    const scale = Math.min(1, (canvasW * 0.55) / Math.max(1, width), (canvasH * 0.55) / Math.max(1, height))
    const w = Math.max(80, Math.round(width * scale))
    const h = Math.max(60, Math.round(height * scale))
    viewer.addElement({
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: 'image',
      src: dataUrl,
      x: Math.round((canvasW - w) / 2),
      y: Math.round((canvasH - h) / 2),
      width: w,
      height: h,
      rotation: 0
    } as unknown as PptxElement)
  }, [])

  const handleGenerateAiImage = useCallback(async (): Promise<void> => {
    const prompt = aiImagePrompt.trim()
    if (!prompt || aiImageBusy || typeof window.workwise?.generateDesignImageAsset !== 'function') return
    setAiImageBusy(true)
    setMessage(null)
    try {
      const result = await window.workwise.generateDesignImageAsset({ workspaceRoot, prompt })
      if (!result.ok || !result.dataUrl) {
        throw new Error(result.message || t('designAiImageFailed'))
      }
      insertImage(result.dataUrl, result.width ?? 480, result.height ?? 320)
      setAiImagePrompt('')
      setAiImageOpen(false)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setAiImageBusy(false)
    }
  }, [aiImageBusy, aiImagePrompt, insertImage, t, workspaceRoot])

  useEffect(() => {
    const viewer = deckHostRef.current?.getViewer()
    if (nativeState !== 'ready' || !viewer) return
    callbacks.current.onControllerReady?.({
      save,
      exportPptx,
      exportPdf,
      exportImage,
      captureImage,
      insertImage,
      getCurrentSlide: () => viewer.getCurrentSlide(),
      goToSlide: (index) => viewer.goToSlide(index),
      addSlide: () => viewer.addSlide(viewer.getCurrentSlide()),
      moveSlide: (from, to) => viewer.moveSlide(from, to),
      deleteCurrentSlide: () => viewer.deleteSlides([viewer.getCurrentSlide()]),
      undo: () => viewer.undo(),
      redo: () => viewer.redo(),
      isDirty: () => Boolean(deckHostRef.current?.isDirty())
    })
  }, [captureImage, exportImage, exportPdf, exportPptx, insertImage, nativeState, save])

  const getSnapshot = useCallback(async (): Promise<NativePptxSnapshot> => {
    const host = deckHostRef.current
    const viewer = host?.getViewer()
    const slide = viewer?.getActiveSlide()
    if (!host || !viewer || !slide) throw new Error('No active slide.')
    const detached = structuredClone(slide)
    for (const entry of nativeElementEntries(detached.elements)) {
      if (protectedElement(entry.element, slide)) entry.element.railwiseProtected = true
    }
    return {
      documentId,
      slideId: slide.id,
      slideIndex: viewer.getCurrentSlide(),
      revision: host.getEditRevision(),
      selectedIds: viewer.getSelectedElementIds(),
      slide: detached,
      preview: await captureImage('png')
    }
  }, [captureImage, documentId, protectedElement])

  const applyProposal = useCallback(
    async (proposal: NativePptxProposal): Promise<void> => {
      const host = deckHostRef.current
      const viewer = host?.getViewer()
      if (
        !host ||
        !viewer ||
        proposal.snapshot.documentId !== documentId ||
        viewer.getActiveSlide()?.id !== proposal.snapshot.slideId
      ) {
        throw new Error(t('designPptxProposalSlideChanged'))
      }
      if (
        proposal.snapshot.revision !== host.getEditRevision() &&
        (proposal.updates.length > 0 || (proposal.deletions?.length ?? 0) > 0)
      ) {
        const currentSlide = viewer.getActiveSlide()
        const currentById = new Map(
          nativeElementEntries(currentSlide?.elements ?? []).map((e) => [e.element.id, e.element])
        )
        const snapById = new Map(
          nativeElementEntries(proposal.snapshot.slide.elements).map((e) => [e.element.id, e.element])
        )
        const stripRuntimeFlags = (el: PptxElement): unknown => {
          const { railwiseProtected: _ignored, ...rest } = el as PptxElement & {
            railwiseProtected?: boolean
          }
          return rest
        }
        const targetIds = new Set<string>([
          ...proposal.updates.map((upd) => upd.elementId),
          ...(proposal.deletions ?? [])
        ])
        const conflicted = [...targetIds].some((id) => {
          const snapEl = snapById.get(id)
          const currEl = currentById.get(id)
          if (!snapEl || !currEl) return true
          return JSON.stringify(stripRuntimeFlags(snapEl)) !== JSON.stringify(stripRuntimeFlags(currEl))
        })
        if (conflicted) {
          throw new Error(t('designPptxProposalElementConflict'))
        }
      }
      if (proposal.updates.length > 0) {
        await viewer.updateElements(proposal.updates, { label: proposal.summary })
      }
      if (proposal.additions?.length && typeof viewer.addElement === 'function') {
        for (const el of proposal.additions) {
          viewer.addElement(el as unknown as PptxElement)
        }
      }
      if (proposal.deletions?.length && typeof viewer.deleteElements === 'function') {
        viewer.deleteElements(proposal.deletions)
      }
      if (proposal.slideOps?.length) {
        for (const op of proposal.slideOps) {
          if (op.kind === 'add') viewer.addSlide(op.afterIndex ?? viewer.getCurrentSlide())
          else if (op.kind === 'delete' && typeof op.index === 'number') viewer.deleteSlides([op.index])
          else if (op.kind === 'move' && typeof op.from === 'number' && typeof op.to === 'number') {
            viewer.moveSlide(op.from, op.to)
          }
        }
      }
    },
    [documentId, t]
  )

  const handleHostLoad = useCallback(() => {
    setNativeState('ready')
  }, [])

  const handleHostSlideChange = useCallback(
    (index: number) => {
      callbacks.current.onActiveSlideChange?.(index)
      syncReference()
    },
    [syncReference]
  )

  const handleHostDirtyChange = useCallback((dirty: boolean) => {
    callbacks.current.onDirtyChange?.(dirty)
  }, [])

  const handleHostError = useCallback((errorMsg: string) => {
    setMessage(errorMsg)
  }, [])

  const handleProtectedEditBlocked = useCallback(() => {
    setMessage(t('designPptxProtectedEditUndone'))
  }, [t])

  const handleProtectedSelectionBlocked = useCallback(() => {
    setMessage(t('designPptxProtectedSelectionBlocked'))
  }, [t])

  const ready = nativeState === 'ready'
  const saveLabel =
    saveState === 'saving'
      ? t('designPptxNativeSaving')
      : saveState === 'dirty'
        ? t('designPptxNativeUnsaved')
        : saveState === 'error'
          ? t('designPptxNativeSaveFailed')
          : t('designPptxNativeSaved')
  const warningCount = useMemo(
    () => diagnostics.filter((item) => item.severity !== 'info').length,
    [diagnostics]
  )

  return (
    <div className="pptx-editor-adapter flex min-h-0 flex-1 flex-col bg-ds-canvas" data-testid="pptx-editor-adapter">
      <div className="relative flex h-10 shrink-0 items-center gap-1 border-b border-ds-border-muted bg-ds-card px-3 text-xs">
        <div
          className="flex h-7 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border bg-ds-card p-0.5"
          role="tablist"
          aria-label={t('designPptxDisplayMode')}
        >
          {(['edit', 'reference', 'compare'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              role="tab"
              aria-selected={displayMode === mode}
              onClick={() => setDisplayMode(mode)}
              className={`flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] transition ${
                displayMode === mode ? 'bg-accent/15 font-medium text-accent' : 'text-ds-faint hover:text-ds-ink'
              }`}
            >
              {mode === 'edit' ? <Layers3 className="h-3 w-3 shrink-0" /> : <Eye className="h-3 w-3 shrink-0" />}
              {t(
                mode === 'edit'
                  ? 'designPptxEditMode'
                  : mode === 'reference'
                    ? 'designPptxReferenceMode'
                    : 'designPptxCompareMode'
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onToggleSlides}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          aria-pressed={slidesRailOpen}
          aria-label={t('designPptxToggleSlides')}
          title={t('designPptxToggleSlides')}
        >
          <PanelLeft className="h-4 w-4 shrink-0" />
        </button>
        <button
          type="button"
          onClick={onTogglePanels}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          aria-pressed={panelsOpen}
          aria-label={t('designPptxTogglePanels')}
          title={t('designPptxTogglePanels')}
        >
          <PanelRight className="h-4 w-4 shrink-0" />
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            const v = deckHostRef.current?.getViewer() as
              | (PptxViewerInstance & { toggleNotes?: () => void })
              | null
            if (!v) return
            if (typeof v.toggleNotes === 'function') v.toggleNotes()
            else v.setPanelVisible?.('notes', true)
          }}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink disabled:opacity-45"
          title={t('designPptxNotes')}
          aria-label={t('designPptxNotes')}
        >
          <StickyNote className="h-3.5 w-3.5 shrink-0" />
          <span className="pptx-toolbar-label-secondary">{t('designPptxNotes')}</span>
        </button>
        <div className="shrink-0" ref={aiImagePopoverRef}>
          <button
            type="button"
            disabled={!ready}
            onClick={() => setAiImageOpen((open) => !open)}
            title={t('designAiImageGenerate')}
            aria-label={t('designAiImageGenerate')}
            className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 transition disabled:opacity-45 ${
              aiImageOpen ? 'bg-accent/15 text-accent' : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
            }`}
          >
            <ImagePlus className="h-3.5 w-3.5 shrink-0" />
            <span className="pptx-toolbar-label-secondary">{t('designAiImageGenerate')}</span>
          </button>
          {aiImageOpen ? (
            <div className="absolute right-0 top-full z-40 mt-1 w-80 max-w-[calc(100%-24px)] rounded-xl border border-ds-border bg-ds-card p-3 shadow-xl">
              <div className="mb-1.5 text-[12px] font-medium text-ds-ink">{t('designAiImageGenerate')}</div>
              <textarea
                value={aiImagePrompt}
                onChange={(event) => setAiImagePrompt(event.target.value)}
                placeholder={t('designAiImagePromptPlaceholder')}
                rows={3}
                disabled={aiImageBusy}
                className="w-full resize-none rounded-lg border border-ds-border bg-ds-main px-2.5 py-2 text-[12px] text-ds-ink outline-none focus:border-accent"
              />
              <div className="mt-2 flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setAiImageOpen(false)}
                  className="shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11.5px] text-ds-faint hover:bg-ds-hover"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={aiImageBusy || !aiImagePrompt.trim()}
                  onClick={() => void handleGenerateAiImage()}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 py-1 text-[11.5px] font-medium text-white disabled:opacity-45"
                >
                  {aiImageBusy ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3 shrink-0" />
                  )}
                  {aiImageBusy ? t('designAiImageGenerating') : t('designAiImageGenerate')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setAssistantOpen((open) => !open)}
          className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 transition ${
            assistantOpen ? 'bg-accent/15 text-accent' : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
          }`}
          aria-pressed={assistantOpen}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          AI
        </button>
        <button
          type="button"
          disabled={!ready || saveState === 'saving'}
          onClick={() => void save()}
          title={t('designPptxNativeSave')}
          aria-label={t('designPptxNativeSave')}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border px-2 text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5 shrink-0" />
          <span className="pptx-toolbar-label-primary">{t('designPptxNativeSave')}</span>
        </button>
        <div className="relative shrink-0" ref={exportMenuRef}>
          <button
            type="button"
            disabled={!ready}
            onClick={() => setExportMenuOpen((open) => !open)}
            title={t('designExport')}
            aria-label={t('designExport')}
            className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border px-2 text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
            aria-expanded={exportMenuOpen}
            aria-haspopup="menu"
          >
            {exportingPdf ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="pptx-toolbar-label-primary">{t('designExport')}</span>
          </button>
          {exportMenuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-full z-40 mt-1 w-40 rounded-lg border border-ds-border bg-ds-card p-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                disabled={!ready}
                onClick={() => void exportPptx()}
                className="min-h-8 w-full whitespace-nowrap rounded-md px-2.5 text-left text-ds-ink hover:bg-ds-hover"
              >
                {t('designPptxNativeExport')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!ready || exportingPdf}
                onClick={() => void exportPdf()}
                className="min-h-8 w-full whitespace-nowrap rounded-md px-2.5 text-left text-ds-ink hover:bg-ds-hover"
              >
                {t('designExportPdf')}
              </button>
              {(['png', 'svg'] as const).map((format) => (
                <button
                  type="button"
                  role="menuitem"
                  key={format}
                  disabled={!ready}
                  onClick={() => void exportImage(format)}
                  className="min-h-8 w-full whitespace-nowrap rounded-md px-2.5 text-left text-ds-ink hover:bg-ds-hover"
                >
                  {format.toUpperCase()}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <span
          className={`ml-auto shrink-0 whitespace-nowrap text-[11px] ${
            saveState === 'error' ? 'text-red-600 dark:text-red-300' : 'text-ds-muted'
          }`}
          data-testid="pptx-native-save-state"
        >
          {saveLabel}
        </span>
        <button
          type="button"
          onClick={() => setDiagnosticsOpen((open) => !open)}
          title={t('designPptxDiagnostics', { count: warningCount })}
          aria-label={t('designPptxDiagnostics', { count: warningCount })}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          aria-expanded={diagnosticsOpen}
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span className="pptx-toolbar-label-secondary">{t('designPptxDiagnostics', { count: warningCount })}</span>
        </button>
        <button
          type="button"
          onClick={onUseCanvas}
          title={t('designNew')}
          aria-label={t('designNew')}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border px-2 text-ds-ink transition hover:bg-ds-hover"
        >
          <FileSliders className="h-3.5 w-3.5 shrink-0" />
          <span className="pptx-toolbar-label-secondary">{t('designNew')}</span>
        </button>
      </div>
      {message ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950 dark:border-amber-800/50 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <span className="min-w-0 flex-1">{message}</span>
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label={t('close')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      {diagnosticsOpen ? (
        <div
          className="max-h-40 shrink-0 overflow-y-auto border-b border-ds-border bg-ds-card p-3 text-xs text-ds-ink"
          data-testid="pptx-adapter-diagnostics"
        >
          <p>
            {reportStatus === 'complete'
              ? t('designPptxImportComplete')
              : reportStatus === 'blocked'
                ? t('designPptxImportBlocked')
                : t('designPptxImportPartial')}{' '}
            · {t('designPptxProtectedObjects', { count: protectedObjectCount + unsupportedObjectCount })}
          </p>
          <ul>
            {diagnostics.map((item, index) => (
              <li key={index}>
                {item.pageNumber ? `${t('designPage')} ${item.pageNumber}: ` : ''}
                {item.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 overflow-hidden" data-testid="pptx-editor-display">
        <div
          className={`relative min-h-0 min-w-0 flex-1 ${
            displayMode === 'compare' ? 'pptx-compare-grid' : ''
          }`}
        >
          <div
            className={
              displayMode === 'reference'
                ? 'pointer-events-none absolute inset-0 opacity-0'
                : 'relative h-full min-h-0 min-w-0'
            }
            data-testid="pptx-native-editor"
          >
            <PptxDeckHost
              ref={deckHostRef}
              sourceBytes={sourceBytes}
              sourceVersion={sourceVersion}
              fileName={documentName}
              locale={locale}
              editable
              showToolbar
              showThumbnails
              showInspector
              showCompatibilityToasts
              slidesPaneOpen={slidesRailOpen}
              inspectorOpen={panelsOpen}
              hiddenCards={HIDDEN_INSPECTOR_CARDS}
              enableCmdSave
              isProtectedElement={protectedElement}
              onProtectedEditBlocked={handleProtectedEditBlocked}
              onProtectedSelectionBlocked={handleProtectedSelectionBlocked}
              onLoad={handleHostLoad}
              onSlideChange={handleHostSlideChange}
              onDirtyChange={handleHostDirtyChange}
              onSaveStateChange={setSaveState}
              onError={handleHostError}
              onPersistBytes={handlePersistBytes}
              testId="pptx-native-editor-host"
            />
            {!ready ? (
              <div
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ds-main p-6 text-center text-sm text-ds-ink"
                data-testid={nativeState === 'loading' ? 'pptx-native-loading' : 'pptx-native-unavailable'}
              >
                {nativeState === 'loading' ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-amber-600" />
                )}
                {nativeState === 'loading'
                  ? t('designPptxNativeLoading')
                  : message || t('designPptxNativeSourceUnavailable')}
              </div>
            ) : null}
          </div>
          <div
            className={
              displayMode === 'edit'
                ? 'pointer-events-none absolute inset-0 opacity-0'
                : displayMode === 'compare'
                  ? 'pptx-compare-reference min-h-0 border-l border-ds-border'
                  : 'absolute inset-0'
            }
            data-pptx-display-mode="reference"
          >
            <div className="relative flex h-full min-h-0 flex-col">
              <p className="shrink-0 border-b border-ds-border px-3 py-2 text-xs text-ds-muted">
                {t('designPptxReferenceBanner')}
              </p>
              <div ref={referenceHost} className="min-h-0 flex-1 bg-ds-canvas" />
              {referenceState !== 'ready' ? (
                <p className="absolute inset-x-0 top-1/2 bg-ds-card p-3 text-center text-xs text-ds-ink">
                  {referenceState === 'loading'
                    ? t('designPptxNativeLoading')
                    : t('designPptxReferenceMissing')}
                </p>
              ) : null}
            </div>
          </div>
          {displayMode === 'compare' ? (
            <p className="pptx-compare-narrow-hint absolute bottom-0 left-0 right-0 bg-ds-card p-2 text-center text-xs text-ds-ink">
              {t('designPptxCompareNarrowHint')}
            </p>
          ) : null}
        </div>
        {assistantOpen && ready ? (
          <NativePptxAssistant
            key={documentId}
            documentId={documentId}
            documentName={documentName}
            workspaceRoot={workspaceRoot}
            getSnapshot={getSnapshot}
            applyProposal={applyProposal}
            onClose={() => setAssistantOpen(false)}
          />
        ) : null}
      </div>
      <span
        className="sr-only"
        data-source={PPTX_EDITOR_SOURCE.name}
        data-license={PPTX_EDITOR_SOURCE.license}
        data-version={PPTX_EDITOR_SOURCE.version}
      />
    </div>
  )
}
