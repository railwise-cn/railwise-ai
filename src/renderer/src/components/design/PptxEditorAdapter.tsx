import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { AlertTriangle, Download, Eye, FileSliders, ImagePlus, Layers3, LoaderCircle, PanelLeft, PanelRight, Save, ShieldAlert, Sparkles, StickyNote, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { createPptxViewer, exportSlideToSvg, loadPresentation, revokeBlobUrls, renderToCanvas, vermilionDarkTheme, vermilionLightTheme, type PptxElement, type PptxSlide, type PptxViewerInstance, type PptxViewerOptions, type ViewerTheme } from 'pptx-vanilla-viewer'
import 'pptx-vanilla-viewer/styles.css'
import { translationsZhCN } from 'pptx-vanilla-viewer/i18n/zh-CN'
import { PPTX_EDITOR_SOURCE } from '@shared/pptx-editor-adapter'
import type { DesignImportDiagnostic } from '@shared/design-document'
import type { DesignPptxRevisionMetadata } from '@shared/design-workspace'
import { NativePptxAssistant } from './NativePptxAssistant'
import { assertNativePptxRoundTrip, isProtectedNativeElement, nativeElementEntries, type NativePptxProposal, type NativePptxSnapshot } from './native-pptx-model'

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
const LIMITS = { maxInputBytes: 200 * 1024 * 1024, maxUncompressedBytes: 500 * 1024 * 1024, maxEntries: 20_000, maxSlides: 500, maxShapes: 30_000 }
type ViewerThemeMode = 'light' | 'dark'

function currentViewerThemeMode(): ViewerThemeMode {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function viewerThemeFor(mode: ViewerThemeMode): ViewerTheme {
  return mode === 'dark' ? vermilionDarkTheme : vermilionLightTheme
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

async function readViewerBytesForSave(viewer: PptxViewerInstance): Promise<{ bytes: Uint8Array; snapshotRevision?: number }> {
  if (typeof viewer.getSaveSnapshot === 'function') {
    const snapshot = await viewer.getSaveSnapshot()
    return { bytes: snapshot.content, snapshotRevision: snapshot.revision }
  }
  return { bytes: await viewer.save() }
}

export function PptxEditorAdapter(props: PptxEditorAdapterProps): ReactElement {
  const { documentName, documentId, workspaceRoot, expectedSourceSha256, slidesRailOpen, panelsOpen,
    onUseCanvas, onToggleSlides, onTogglePanels, diagnostics = [], reportStatus = 'partial',
    protectedObjectCount = 0, unsupportedObjectCount = 0 } = props
  const { t, i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language)
  const zhRef = useRef(zh)
  zhRef.current = zh
  const callbacks = useRef(props)
  callbacks.current = props
  const editorHost = useRef<HTMLDivElement>(null)
  const referenceHost = useRef<HTMLDivElement>(null)
  const editorRef = useRef<PptxViewerInstance | null>(null)
  const referenceRef = useRef<PptxViewerInstance | null>(null)
  const revisionRef = useRef<DesignPptxRevisionMetadata | null>(null)
  const revisionCounter = useRef(0)
  const loadToken = useRef(0)
  const saveStateRef = useRef<SaveState>('saved')
  const savePromise = useRef<Promise<boolean> | null>(null)
  const canvasSize = useRef({ width: 1280, height: 720 })
  const protectedBaselines = useRef<Map<string, string>>(new Map())
  const revertingProtectedEdit = useRef(false)
  const originalIndexes = useRef(new Map<string, number>())
  const viewerThemeRef = useRef<ViewerTheme>(viewerThemeFor(currentViewerThemeMode()))
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const aiImagePopoverRef = useRef<HTMLDivElement>(null)
  const [viewerThemeMode, setViewerThemeMode] = useState<ViewerThemeMode>(currentViewerThemeMode)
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

  const markSave = useCallback((state: SaveState): void => {
    saveStateRef.current = state
    setSaveState(state)
    callbacks.current.onDirtyChange?.(state !== 'saved')
  }, [])

  useEffect(() => {
    const root = document.documentElement
    const syncTheme = (): void => {
      const mode = currentViewerThemeMode()
      viewerThemeRef.current = viewerThemeFor(mode)
      setViewerThemeMode(mode)
    }
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const theme = viewerThemeRef.current
    editorRef.current?.setTheme(theme)
    referenceRef.current?.setTheme(theme)
  }, [viewerThemeMode])

  // Switch viewer locale in-place without destroying unsaved edits
  useEffect(() => {
    const nextLocale = zh ? 'zh-CN' : 'en'
    editorRef.current?.setLocale?.(nextLocale)
    referenceRef.current?.setLocale?.(nextLocale)
  }, [zh])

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
    return isProtectedNativeElement(element) || (callbacks.current.protectedSourceIds ?? []).some((item) =>
      item.id === element.shapeId && (item.sourcePart === identity || item.pageIndex === originalIndexes.current.get(identity)))
  }, [])

  const syncReference = useCallback((): void => {
    const viewer = editorRef.current
    const reference = referenceRef.current
    if (!viewer || !reference) return
    const slide = viewer.getActiveSlide?.()
    const identity = slide?.sourceSlideId || slide?.id
    const index = reference.getSlides().findIndex((item) => (item.sourceSlideId || item.id) === identity)
    if (index >= 0) { reference.goToSlide(index); setReferenceState('ready') } else setReferenceState('missing')
  }, [])

  const validateBytes = useCallback(async (bytes: Uint8Array): Promise<void> => {
    const expected = editorRef.current?.getSlides?.()
    if (!expected) throw new Error('Native PPTX model is unavailable.')
    const loaded = await loadPresentation(new Uint8Array(bytes).buffer, { limits: LIMITS, allowExternalImages: false })
    try { assertNativePptxRoundTrip(expected, loaded.slides) } finally { revokeBlobUrls(loaded.blobUrls); loaded.handler.dispose() }
  }, [])

  const persistBytes = useCallback(async (
    bytes: Uint8Array,
    editRevision = revisionCounter.current,
    snapshotRevision?: number
  ): Promise<void> => {
    const current = revisionRef.current
    if (!current) throw new Error(t('designPptxNativeSourceUnavailable'))
    markSave('saving')
    await validateBytes(bytes)
    const saved = await window.workwise.saveDesignPptxRevision({ workspaceRoot, documentId, expectedSha256: current.sha256, bytes })
    if (!saved.ok || !saved.revision) throw new Error(saved.message || t('designPptxNativeSaveFailed'))
    revisionRef.current = saved.revision
    if (snapshotRevision !== undefined) {
      editorRef.current?.acknowledgeSave?.(snapshotRevision)
    }
    markSave(revisionCounter.current === editRevision ? 'saved' : 'dirty')
  }, [documentId, markSave, t, validateBytes, workspaceRoot])

  useEffect(() => {
    const currentToken = ++loadToken.current
    let mounted = true
    revisionRef.current = null
    setNativeState('loading'); setMessage(null); markSave('saved')
    const api = window.workwise
    if (!workspaceRoot || typeof api?.readDesignPptxRevision !== 'function') {
      setNativeState('unavailable'); setMessage(t('designPptxNativeApiUnavailable')); return
    }
    void api.readDesignPptxRevision({ workspaceRoot, documentId }).then((result) => {
      if (!mounted || currentToken !== loadToken.current) return
      if (!result.ok || !result.revision || !result.bytes) throw new Error(result.message || t('designPptxNativeSourceUnavailable'))
      if (result.revision.kind === 'source' && expectedSourceSha256 && result.revision.sha256 !== expectedSourceSha256) throw new Error(t('designPptxNativeSourceMismatch'))
      revisionRef.current = result.revision
      const initialLocale = zhRef.current ? 'zh-CN' : 'en'
      const viewer = createPptxViewer(editorHost.current!, {
        source: new Uint8Array(result.bytes), fileName: documentName,
        theme: viewerThemeRef.current,
        locale: initialLocale, defaultLocale: initialLocale, messages: { 'zh-CN': translationsZhCN },
        editable: true, readOnly: false, showToolbar: true, showThumbnails: true, showInspector: true,
        inspectorInitiallyOpen: false, showCompatibilityToasts: true,
        allowExternalContent: false, googleFonts: false, autosave: false, limits: LIMITS,
        hiddenActions: ['file', 'export', 'share', 'broadcast', 'record'],
        customization: {
          hiddenPanels: ['titleBar', 'quickAccessToolbar'], disabledFeatures: ['ai', 'collaboration'],
          ribbon: { hiddenTabs: ['design', 'animations'], hiddenGroups: ['view.masterViews'] },
          // Keep speaker notes editing accessible!
          inspector: { hiddenCards: ['theme', 'themeOverride', 'templateBackground'] }
        },
        onHyperlinkClick: () => false,
        onLoad: (info) => { if (mounted && currentToken === loadToken.current) {
          canvasSize.current = info.canvasSize
          originalIndexes.current = new Map(editorRef.current?.getSlides?.().map((slide, index) => [slide.sourceSlideId || slide.id, index]) ?? [])
          protectedBaselines.current = new Map(editorRef.current?.getSlides?.().flatMap((slide) => nativeElementEntries(slide.elements).filter(({ element }) => protectedElement(element, slide)).map(({ element }) => [element.id, JSON.stringify(element)] as const)) ?? [])
          setNativeState('ready')
        } },
        onChange: () => {
          revisionCounter.current += 1
          if (revertingProtectedEdit.current || protectedBaselines.current.size === 0) return
          // Only inspect the active slide instead of JSON.stringify-ing the whole deck on every keystroke
          const viewer = editorRef.current
          const activeSlide = viewer?.getActiveSlide?.()
          if (!viewer || !activeSlide) return
          const changed = nativeElementEntries(activeSlide.elements).some(({ element }) => {
            const baseline = protectedBaselines.current.get(element.id)
            return baseline !== undefined && baseline !== JSON.stringify(element)
          })
          if (changed) {
            revertingProtectedEdit.current = true
            try { viewer.undo() } finally { revertingProtectedEdit.current = false }
            setMessage(zhRef.current ? '此高级对象受保护，修改已撤销。' : 'This advanced object is protected. The edit was undone.')
          }
        },
        onSelectionChange: () => {
          const viewer = editorRef.current
          const entries = nativeElementEntries(viewer?.getElements?.() ?? [])
          const selected = viewer?.getSelectedElementIds?.() ?? []
          const slide = viewer?.getActiveSlide()
          if (slide && entries.some(({ element, ancestors }) => selected.includes(element.id) &&
            (protectedElement(element, slide) || ancestors.some((parent) => protectedElement(parent, slide)) || (element.type === 'group' && nativeElementEntries(element.children).some((child) => protectedElement(child.element, slide)))))) {
            viewer?.clearSelection()
            setMessage(zhRef.current ? '暂不支持直接编辑此高级对象；原件及其 OOXML 会保留。' : 'Direct editing of this advanced object is unavailable. Its original OOXML is retained.')
          }
        },
        onSlideChange: (index) => { callbacks.current.onActiveSlideChange?.(index); syncReference() },
        onDirtyChange: (dirty) => {
          if (mounted && (dirty || (saveStateRef.current !== 'saving' && !savePromise.current))) markSave(dirty ? 'dirty' : 'saved')
        },
        onError: (error) => { if (mounted) { setMessage(error); markSave('error') } },
        storage: {
          save: async (bytes: Uint8Array) => {
            if (savePromise.current) {
              const ok = await savePromise.current
              if (!ok) throw new Error(t('designPptxNativeSaveFailed'))
              return
            }
            try { await persistBytes(bytes) } catch (error) { markSave('error'); throw error }
          }
        }
      } satisfies PptxViewerOptions)
      editorRef.current = viewer
    }).catch((error: unknown) => { if (mounted && currentToken === loadToken.current) { setNativeState('error'); setMessage(error instanceof Error ? error.message : String(error)) } })
    return () => {
      mounted = false; loadToken.current += 1
      callbacks.current.onControllerReady?.(null)
      editorRef.current?.destroy(); referenceRef.current?.destroy()
      editorRef.current = null; referenceRef.current = null
    }
  }, [documentId, documentName, expectedSourceSha256, markSave, persistBytes, protectedElement, syncReference, t, workspaceRoot])

  useEffect(() => {
    const viewer = editorRef.current
    if (nativeState !== 'ready' || !viewer) return
    viewer.setPanelVisible?.('slidesPane', slidesRailOpen)
    viewer.setPanelVisible?.('inspector', panelsOpen)
  }, [nativeState, panelsOpen, slidesRailOpen])

  useEffect(() => {
    if (displayMode === 'edit' || nativeState !== 'ready' || referenceRef.current) return
    let canceled = false
    const currentToken = loadToken.current
    setReferenceState('loading')
    void window.workwise.readDesignPptxRevision({ workspaceRoot, documentId, kind: 'source' }).then((result) => {
      if (canceled) return
      if (!result.ok || !result.bytes || result.revision?.kind !== 'source' || (expectedSourceSha256 && result.revision.sha256 !== expectedSourceSha256)) throw new Error('Original PPTX is unavailable.')
      referenceRef.current = createPptxViewer(referenceHost.current!, {
        source: new Uint8Array(result.bytes), fileName: documentName, theme: viewerThemeRef.current, locale: zhRef.current ? 'zh-CN' : 'en', messages: { 'zh-CN': translationsZhCN },
        editable: false, readOnly: true, showToolbar: false, showThumbnails: false, showInspector: false,
        allowExternalContent: false, googleFonts: false, autosave: false, limits: LIMITS,
        showCompatibilityToasts: false, onHyperlinkClick: () => false,
        onLoad: () => { if (currentToken === loadToken.current) { setReferenceState('ready'); syncReference() } },
        onError: () => { if (currentToken === loadToken.current) setReferenceState('missing') }
      })
    }).catch(() => { if (!canceled) setReferenceState('missing') })
    return () => { canceled = true }
  }, [displayMode, documentId, documentName, expectedSourceSha256, nativeState, syncReference, workspaceRoot])

  const save = useCallback(async (): Promise<boolean> => {
    if (savePromise.current) return savePromise.current
    const viewer = editorRef.current
    if (!viewer || nativeState !== 'ready') return false
    const editRevision = revisionCounter.current
    const pending = (async () => {
      try {
        setMessage(null); markSave('saving')
        const { bytes, snapshotRevision } = await readViewerBytesForSave(viewer)
        await persistBytes(bytes, editRevision, snapshotRevision)
        return saveStateRef.current === 'saved' && !viewer.isDirty()
      } catch (error) {
        markSave('error'); setMessage(error instanceof Error ? error.message : String(error)); return false
      } finally { savePromise.current = null }
    })()
    savePromise.current = pending
    return pending
  }, [markSave, nativeState, persistBytes])

  // Route Cmd/Ctrl+S directly to the serialized save queue so it never races autosave
  useEffect(() => {
    if (nativeState !== 'ready') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [nativeState, save])

  const captureImage = useCallback(async (format: 'png' | 'svg'): Promise<string> => {
    const viewer = editorRef.current
    const slide = viewer?.getActiveSlide()
    if (!slide) throw new Error('No active PPTX slide.')
    const { width, height } = canvasSize.current
    const svg = exportSlideToSvg(slide, width, height)
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    if (format === 'svg') return svgUrl
    const stage = editorHost.current?.querySelector<HTMLElement>('.pptxv-stage[aria-roledescription="slide"]')
    if (!stage) throw new Error('The current slide is not rendered yet.')
    const captureHost = document.createElement('div')
    Object.assign(captureHost.style, { position: 'fixed', left: '-100000px', top: '0', width: `${width}px`, height: `${height}px`, pointerEvents: 'none' })
    const clone = stage.cloneNode(true) as HTMLElement
    const computed = getComputedStyle(stage)
    for (const key of Array.from(computed)) if (key.startsWith('--')) clone.style.setProperty(key, computed.getPropertyValue(key))
    Object.assign(clone.style, { transform: 'none', width: `${width}px`, height: `${height}px`, margin: '0' })
    captureHost.append(clone); document.body.append(captureHost)
    try { return (await renderToCanvas(clone, { width, height, scale: 1, backgroundColor: null, useCORS: false, allowTaint: false })).toDataURL('image/png') } finally { captureHost.remove() }
  }, [])

  const exportImage = useCallback(async (format: 'png' | 'svg'): Promise<void> => {
    setExportMenuOpen(false)
    try {
      const url = await captureImage(format)
      const dataBase64 = format === 'png'
        ? url.split(',')[1]
        : encodeUtf8ToBase64(decodeURIComponent(url.split(',')[1]))
      const result = await window.workwise.saveWorkspaceFileAs({
        suggestedName: `${documentName.replace(/\.pptx$/i, '')}-${(editorRef.current?.getCurrentSlide() ?? 0) + 1}.${format}`,
        dataBase64,
        mimeType: `image/${format === 'svg' ? 'svg+xml' : 'png'}`
      })
      if (!result.ok && !result.canceled) throw new Error(result.message)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }, [captureImage, documentName])

  const exportPptx = useCallback(async (): Promise<void> => {
    setExportMenuOpen(false)
    const viewer = editorRef.current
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
      await validateBytes(bytes)
      const result = await window.workwise.exportDesignPptxBytes({
        workspaceRoot,
        documentId,
        name: suggestedName,
        expectedSlideCount: viewer.getSlideCount(),
        ...(outputPath ? { outputPath } : {}),
        bytes
      })
      if (!result.ok && !result.canceled) throw new Error(result.message || t('designPptxNativeExportFailed'))
    } catch (error) {
      // Export failure must never corrupt document saveState
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [documentId, documentName, nativeState, t, validateBytes, workspaceRoot])

  const exportPdf = useCallback(async (): Promise<void> => {
    setExportMenuOpen(false)
    const viewer = editorRef.current
    if (!viewer || nativeState !== 'ready' || exportingPdf) return
    if (typeof viewer.exportPdf !== 'function') {
      setMessage(zhRef.current ? '当前编辑器不支持 PDF 导出。' : 'PDF export is unavailable.')
      return
    }
    setExportingPdf(true)
    setMessage(null)
    try {
      await viewer.exportPdf()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setExportingPdf(false)
    }
  }, [exportingPdf, nativeState])

  const insertImage = useCallback((dataUrl: string, width = 480, height = 320): void => {
    const viewer = editorRef.current
    if (!viewer || typeof viewer.addElement !== 'function') return
    const { width: canvasW, height: canvasH } = canvasSize.current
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
      const result = await window.workwise.generateDesignImageAsset({
        workspaceRoot,
        prompt
      })
      if (!result.ok || !result.dataUrl) {
        throw new Error(result.message || (zhRef.current ? '图像生成失败' : 'Image generation failed'))
      }
      insertImage(result.dataUrl, result.width ?? 480, result.height ?? 320)
      setAiImagePrompt('')
      setAiImageOpen(false)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setAiImageBusy(false)
    }
  }, [aiImageBusy, aiImagePrompt, insertImage, workspaceRoot])

  useEffect(() => {
    const viewer = editorRef.current
    if (nativeState !== 'ready' || !viewer) return
    callbacks.current.onControllerReady?.({
      save, exportPptx, exportPdf, exportImage, captureImage, insertImage,
      getCurrentSlide: () => viewer.getCurrentSlide(), goToSlide: (index) => viewer.goToSlide(index),
      addSlide: () => viewer.addSlide(viewer.getCurrentSlide()), moveSlide: (from, to) => viewer.moveSlide(from, to),
      deleteCurrentSlide: () => viewer.deleteSlides([viewer.getCurrentSlide()]), undo: () => viewer.undo(), redo: () => viewer.redo(),
      isDirty: () => Boolean(savePromise.current) || saveStateRef.current !== 'saved' || viewer.isDirty()
    })
  }, [captureImage, exportImage, exportPdf, exportPptx, insertImage, nativeState, save])

  const getSnapshot = useCallback(async (): Promise<NativePptxSnapshot> => {
    const viewer = editorRef.current
    const slide = viewer?.getActiveSlide()
    if (!viewer || !slide) throw new Error('No active slide.')
    const detached = structuredClone(slide)
    for (const entry of nativeElementEntries(detached.elements)) if (protectedElement(entry.element, slide)) entry.element.railwiseProtected = true
    return { documentId, slideId: slide.id, slideIndex: viewer.getCurrentSlide(), revision: revisionCounter.current,
      selectedIds: viewer.getSelectedElementIds(), slide: detached, preview: await captureImage('png') }
  }, [captureImage, documentId, protectedElement])

  const applyProposal = useCallback(async (proposal: NativePptxProposal): Promise<void> => {
    const viewer = editorRef.current
    if (!viewer || proposal.snapshot.documentId !== documentId || viewer.getActiveSlide()?.id !== proposal.snapshot.slideId) {
      throw new Error(zhRef.current ? '文档或当前页已切换，请重新生成修改建议。' : 'The document or slide changed. Generate a new proposal.')
    }
    // Element-level conflict check: allow applying when unrelated clicks/edits occurred,
    // only block if a targeted element actually changed since snapshot!
    if (proposal.snapshot.revision !== revisionCounter.current && (proposal.updates.length > 0 || (proposal.deletions?.length ?? 0) > 0)) {
      const currentSlide = viewer.getActiveSlide()
      const currentById = new Map(nativeElementEntries(currentSlide?.elements ?? []).map((e) => [e.element.id, e.element]))
      const snapById = new Map(nativeElementEntries(proposal.snapshot.slide.elements).map((e) => [e.element.id, e.element]))
      const stripRuntimeFlags = (el: PptxElement): unknown => {
        const { railwiseProtected: _ignored, ...rest } = el as PptxElement & { railwiseProtected?: boolean }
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
        throw new Error(zhRef.current ? '目标元素已被修改，请重新生成修改建议。' : 'A target element changed. Generate a new proposal.')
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
        else if (op.kind === 'move' && typeof op.from === 'number' && typeof op.to === 'number') viewer.moveSlide(op.from, op.to)
      }
    }
  }, [documentId])

  const ready = nativeState === 'ready'
  const saveLabel = saveState === 'saving' ? t('designPptxNativeSaving') : saveState === 'dirty' ? t('designPptxNativeUnsaved') : saveState === 'error' ? t('designPptxNativeSaveFailed') : t('designPptxNativeSaved')
  const warningCount = diagnostics.filter((item) => item.severity !== 'info').length

  return <div className="flex min-h-0 flex-1 flex-col bg-ds-canvas" data-testid="pptx-editor-adapter">
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-ds-border bg-ds-card px-2 text-xs">
      <div className="flex rounded border border-ds-border" role="tablist" aria-label={t('designPptxDisplayMode')}>
        {(['edit', 'reference', 'compare'] as const).map((mode) => <button type="button" key={mode} role="tab" aria-selected={displayMode === mode} onClick={() => setDisplayMode(mode)} className={`flex min-h-7 items-center gap-1 px-2 ${displayMode === mode ? 'bg-accent/10 text-accent' : 'text-ds-ink'}`}>
          {mode === 'edit' ? <Layers3 className="h-3 w-3" /> : <Eye className="h-3 w-3" />}{t(mode === 'edit' ? 'designPptxEditMode' : mode === 'reference' ? 'designPptxReferenceMode' : 'designPptxCompareMode')}
        </button>)}
      </div>
      <button type="button" onClick={onToggleSlides} className="min-h-7 rounded px-1.5 text-ds-ink hover:bg-ds-hover" aria-pressed={slidesRailOpen} aria-label={t('designPptxToggleSlides')} title={t('designPptxToggleSlides')}><PanelLeft className="h-4 w-4" /></button>
      <button type="button" onClick={onTogglePanels} className="min-h-7 rounded px-1.5 text-ds-ink hover:bg-ds-hover" aria-pressed={panelsOpen} aria-label={t('designPptxTogglePanels')} title={t('designPptxTogglePanels')}><PanelRight className="h-4 w-4" /></button>
      <button type="button" disabled={!ready} onClick={() => {
        const v = editorRef.current as (PptxViewerInstance & { toggleNotes?: () => void }) | null
        if (!v) return
        if (typeof v.toggleNotes === 'function') v.toggleNotes()
        else v.setPanelVisible?.('notes', true)
      }} className="flex min-h-7 items-center gap-1 rounded px-2 text-ds-ink hover:bg-ds-hover disabled:opacity-45" title={t('designPptxNotes')}><StickyNote className="h-3.5 w-3.5" /><span className="hidden xl:inline">{t('designPptxNotes')}</span></button>
      <div className="relative" ref={aiImagePopoverRef}>
        <button type="button" disabled={!ready} onClick={() => setAiImageOpen((open) => !open)} className={`flex min-h-7 items-center gap-1 rounded px-2 hover:bg-ds-hover disabled:opacity-45 ${aiImageOpen ? 'bg-accent/12 text-accent' : 'text-ds-ink'}`}><ImagePlus className="h-3.5 w-3.5" /><span className="hidden lg:inline">{t('designAiImageGenerate')}</span></button>
        {aiImageOpen ? (
          <div className="absolute left-0 top-full z-40 mt-1 w-80 rounded-xl border border-ds-border bg-ds-card p-3 shadow-xl">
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
              <button type="button" onClick={() => setAiImageOpen(false)} className="rounded-lg px-2.5 py-1 text-[11.5px] text-ds-faint hover:bg-ds-hover">{t('cancel')}</button>
              <button type="button" disabled={aiImageBusy || !aiImagePrompt.trim()} onClick={() => void handleGenerateAiImage()} className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1 text-[11.5px] font-medium text-white disabled:opacity-45">
                {aiImageBusy ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                {aiImageBusy ? t('designAiImageGenerating') : t('designAiImageGenerate')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <button type="button" onClick={() => setAssistantOpen((open) => !open)} className={`flex min-h-7 items-center gap-1 rounded px-2 hover:bg-ds-hover ${assistantOpen ? 'bg-accent/12 text-accent' : 'text-ds-ink'}`} aria-pressed={assistantOpen}><Sparkles className="h-3.5 w-3.5" />AI</button>
      <button type="button" disabled={!ready || saveState === 'saving'} onClick={() => void save()} className="flex min-h-7 items-center gap-1 rounded border border-ds-border px-2 text-ds-ink hover:bg-ds-hover disabled:opacity-50"><Save className="h-3.5 w-3.5" />{t('designPptxNativeSave')}</button>
      <div className="relative" ref={exportMenuRef}>
        <button type="button" disabled={!ready} onClick={() => setExportMenuOpen((open) => !open)} className="flex min-h-7 items-center gap-1 rounded border border-ds-border px-2 text-ds-ink hover:bg-ds-hover disabled:opacity-50" aria-expanded={exportMenuOpen} aria-haspopup="menu">
          {exportingPdf ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {t('designExport')}
        </button>
        {exportMenuOpen ? (
          <div role="menu" className="absolute right-0 top-full z-40 mt-1 w-40 rounded-lg border border-ds-border bg-ds-card p-1 shadow-lg">
            <button type="button" role="menuitem" disabled={!ready} onClick={() => void exportPptx()} className="min-h-8 w-full rounded px-2.5 text-left text-ds-ink hover:bg-ds-hover">{t('designPptxNativeExport')}</button>
            <button type="button" role="menuitem" disabled={!ready || exportingPdf} onClick={() => void exportPdf()} className="min-h-8 w-full rounded px-2.5 text-left text-ds-ink hover:bg-ds-hover">{t('designExportPdf')}</button>
            {(['png', 'svg'] as const).map((format) => <button type="button" role="menuitem" key={format} disabled={!ready} onClick={() => void exportImage(format)} className="min-h-8 w-full rounded px-2.5 text-left text-ds-ink hover:bg-ds-hover">{format.toUpperCase()}</button>)}
          </div>
        ) : null}
      </div>
      <span className={`ml-auto text-[11px] ${saveState === 'error' ? 'text-red-600 dark:text-red-300' : 'text-ds-muted'}`} data-testid="pptx-native-save-state">{saveLabel}</span>
      <button type="button" onClick={() => setDiagnosticsOpen((open) => !open)} className="flex min-h-7 items-center gap-1 rounded px-2 text-ds-ink hover:bg-ds-hover" aria-expanded={diagnosticsOpen}><ShieldAlert className="h-3.5 w-3.5" />{t('designPptxDiagnostics', { count: warningCount })}</button>
      <button type="button" onClick={onUseCanvas} className="flex min-h-7 items-center gap-1 rounded border border-ds-border px-2 text-ds-ink hover:bg-ds-hover"><FileSliders className="h-3.5 w-3.5" /><span className="hidden lg:inline">{t('designNew')}</span></button>
    </div>
    {message ? (
      <div role="alert" className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950 dark:border-amber-800/50 dark:bg-amber-950/50 dark:text-amber-200">
        <span className="min-w-0 flex-1">{message}</span>
        <button type="button" onClick={() => setMessage(null)} className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100" aria-label={t('close')}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    ) : null}
    {diagnosticsOpen ? <div className="max-h-40 shrink-0 overflow-y-auto border-b border-ds-border bg-ds-card p-3 text-xs text-ds-ink" data-testid="pptx-adapter-diagnostics">
      <p>{reportStatus === 'complete' ? t('designPptxImportComplete') : reportStatus === 'blocked' ? t('designPptxImportBlocked') : t('designPptxImportPartial')} · {t('designPptxProtectedObjects', { count: protectedObjectCount + unsupportedObjectCount })}</p>
      <ul>{diagnostics.map((item, index) => <li key={index}>{item.pageNumber ? `${t('designPage')} ${item.pageNumber}: ` : ''}{item.message}</li>)}</ul>
    </div> : null}
    <div className="relative flex min-h-0 flex-1 overflow-hidden" data-testid="pptx-editor-display">
      <div className={`relative min-h-0 min-w-0 flex-1 ${displayMode === 'compare' ? 'grid grid-cols-1 lg:grid-cols-2' : ''}`}>
        <div className={displayMode === 'reference' ? 'pointer-events-none absolute inset-0 opacity-0' : 'relative min-h-0 min-w-0 h-full'} data-testid="pptx-native-editor">
          <div ref={editorHost} className="h-full min-h-0 min-w-0 bg-ds-canvas" data-testid="pptx-native-editor-host" />
          {!ready ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ds-main p-6 text-center text-sm text-ds-ink" data-testid={nativeState === 'loading' ? 'pptx-native-loading' : 'pptx-native-unavailable'}>
            {nativeState === 'loading' ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <AlertTriangle className="h-5 w-5 text-amber-600" />}
            {nativeState === 'loading' ? t('designPptxNativeLoading') : (message || t('designPptxNativeSourceUnavailable'))}
          </div> : null}
        </div>
        <div className={displayMode === 'edit' ? 'pointer-events-none absolute inset-0 opacity-0' : displayMode === 'compare' ? 'hidden min-h-0 border-l border-ds-border lg:block' : 'absolute inset-0'} data-pptx-display-mode="reference">
          <div className="relative flex h-full min-h-0 flex-col">
            <p className="shrink-0 border-b border-ds-border px-3 py-2 text-xs text-ds-muted">{zh ? '原始 PPTX · 同一渲染引擎只读参考，非 PowerPoint 像素级保真证明' : 'Original PPTX · read-only reference using the same renderer; PowerPoint pixel fidelity is not certified'}</p>
            <div ref={referenceHost} className="min-h-0 flex-1 bg-ds-canvas" />
            {referenceState !== 'ready' ? <p className="absolute inset-x-0 top-1/2 bg-ds-card p-3 text-center text-xs text-ds-ink">{referenceState === 'loading' ? t('designPptxNativeLoading') : (zh ? '此页面没有对应的原件参考，或原件无法加载。' : 'No corresponding original slide is available.')}</p> : null}
          </div>
        </div>
        {displayMode === 'compare' ? <p className="absolute bottom-0 left-0 right-0 bg-ds-card p-2 text-center text-xs text-ds-ink lg:hidden">{zh ? '窗口较窄，请切换“参考”查看原件。' : 'Use Reference to inspect the original in a narrow window.'}</p> : null}
      </div>
      {assistantOpen && ready ? <NativePptxAssistant key={documentId} documentId={documentId} documentName={documentName} workspaceRoot={workspaceRoot} getSnapshot={getSnapshot} applyProposal={applyProposal} onClose={() => setAssistantOpen(false)} /> : null}
    </div>
    <span className="sr-only" data-source={PPTX_EDITOR_SOURCE.name} data-license={PPTX_EDITOR_SOURCE.license} data-version={PPTX_EDITOR_SOURCE.version} />
  </div>
}
