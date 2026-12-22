import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement
} from 'react'
import {
  createPptxViewer,
  exportSlideToSvg,
  renderToCanvas,
  vermilionDarkTheme,
  vermilionLightTheme,
  type PptxElement,
  type PptxSlide,
  type PptxViewerInstance,
  type PptxViewerOptions,
  type ViewerPanelId,
  type ViewerTheme
} from 'pptx-vanilla-viewer'
import { PDFDocument, rgb } from 'pdf-lib'
import 'pptx-vanilla-viewer/styles.css'
import { translationsZhCN } from 'pptx-vanilla-viewer/i18n/zh-CN'
import { nativeElementEntries } from './native-pptx-model'

export const PPTX_VIEWER_LIMITS = {
  maxInputBytes: 200 * 1024 * 1024,
  maxUncompressedBytes: 500 * 1024 * 1024,
  maxEntries: 20_000,
  maxSlides: 500,
  maxShapes: 30_000
} as const

export type ViewerThemeMode = 'light' | 'dark'

export function currentViewerThemeMode(): ViewerThemeMode {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

export function viewerThemeFor(mode: ViewerThemeMode): ViewerTheme {
  return mode === 'dark' ? vermilionDarkTheme : vermilionLightTheme
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

export async function readViewerBytesForSave(
  viewer: PptxViewerInstance
): Promise<{ bytes: Uint8Array; snapshotRevision?: number }> {
  if (typeof viewer.getSaveSnapshot === 'function') {
    const snapshot = await viewer.getSaveSnapshot()
    return { bytes: snapshot.content, snapshotRevision: snapshot.revision }
  }
  return { bytes: await viewer.save() }
}

/**
 * Shallow-compare a protected PptxElement against its baseline snapshot without
 * calling JSON.stringify on every keystroke/drag in hot onChange callbacks.
 */
function protectedElementChanged(baseline: PptxElement, current: PptxElement): boolean {
  if (baseline === current) return false
  if (
    baseline.type !== current.type ||
    baseline.x !== current.x ||
    baseline.y !== current.y ||
    baseline.width !== current.width ||
    baseline.height !== current.height ||
    baseline.rotation !== current.rotation ||
    baseline.opacity !== current.opacity ||
    baseline.shapeId !== current.shapeId
  ) {
    return true
  }
  const baseText = 'text' in baseline ? baseline.text : undefined
  const currText = 'text' in current ? current.text : undefined
  if (baseText !== currText) return true
  if (baseline.type === 'group' && current.type === 'group') {
    if (baseline.children.length !== current.children.length) return true
    for (let i = 0; i < baseline.children.length; i += 1) {
      if (protectedElementChanged(baseline.children[i], current.children[i])) return true
    }
  }
  return false
}

export async function captureSlideImageFromViewer(
  viewer: PptxViewerInstance,
  hostEl: HTMLElement | null,
  canvasSize: { width: number; height: number },
  format: 'png' | 'svg'
): Promise<string> {
  const slide = viewer.getActiveSlide?.()
  if (!slide) throw new Error('No active PPTX slide.')
  const { width, height } = canvasSize
  const svg = exportSlideToSvg(slide, width, height)
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  if (format === 'svg') return svgUrl
  const stage = hostEl?.querySelector<HTMLElement>('.pptxv-stage[aria-roledescription="slide"]')
  if (!stage) throw new Error('The current slide is not rendered yet.')
  const captureHost = document.createElement('div')
  Object.assign(captureHost.style, {
    position: 'fixed',
    left: '-100000px',
    top: '0',
    width: `${width}px`,
    height: `${height}px`,
    pointerEvents: 'none'
  })
  const clone = stage.cloneNode(true) as HTMLElement
  const computed = getComputedStyle(stage)
  for (const key of Array.from(computed)) {
    if (key.startsWith('--')) clone.style.setProperty(key, computed.getPropertyValue(key))
  }
  Object.assign(clone.style, {
    transform: 'none',
    width: `${width}px`,
    height: `${height}px`,
    margin: '0'
  })
  captureHost.append(clone)
  document.body.append(captureHost)
  try {
    return (
      await renderToCanvas(clone, {
        width,
        height,
        scale: 1,
        backgroundColor: null,
        useCORS: false,
        allowTaint: false
      })
    ).toDataURL('image/png')
  } finally {
    captureHost.remove()
  }
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

type PptxViewerPdfBytesCapable = PptxViewerInstance & {
  exportPdfBytes?: () => Promise<Uint8Array>
  exportPdfBlob?: () => Promise<Blob>
}

export type ExportViewerPdfOptions = {
  hostEl?: HTMLElement | null
  canvasSize?: { width: number; height: number }
  scale?: number
  includeHiddenSlides?: boolean
}

function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    return null
  }
  const base64 = dataUrl.slice('data:image/png;base64,'.length).trim()
  if (!base64) return null
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    if (bytes.byteLength < PNG_MAGIC.length) return null
    for (let i = 0; i < PNG_MAGIC.length; i += 1) {
      if (bytes[i] !== PNG_MAGIC[i]) return null
    }
    return bytes
  } catch {
    return null
  }
}

function waitForSlideRepaint(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve())
      })
    })
  }
  return Promise.resolve()
}

function parseHexColorRgb(color: string | undefined): { r: number; g: number; b: number } | null {
  if (!color || typeof color !== 'string') return null
  const hex = color.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null
  return {
    r: Number.parseInt(hex.slice(0, 2), 16) / 255,
    g: Number.parseInt(hex.slice(2, 4), 16) / 255,
    b: Number.parseInt(hex.slice(4, 6), 16) / 255
  }
}

async function captureClonedStageToPngBytes(
  stage: HTMLElement,
  width: number,
  height: number,
  scale: number
): Promise<Uint8Array | null> {
  const captureHost = document.createElement('div')
  Object.assign(captureHost.style, {
    position: 'fixed',
    left: '-100000px',
    top: '0',
    width: `${width}px`,
    height: `${height}px`,
    pointerEvents: 'none'
  })
  const clone = stage.cloneNode(true) as HTMLElement
  if (typeof getComputedStyle === 'function') {
    const computed = getComputedStyle(stage)
    for (const key of Array.from(computed)) {
      if (key.startsWith('--')) clone.style.setProperty(key, computed.getPropertyValue(key))
    }
  }
  Object.assign(clone.style, {
    transform: 'none',
    width: `${width}px`,
    height: `${height}px`,
    margin: '0'
  })
  captureHost.append(clone)
  document.body.append(captureHost)
  try {
    if (typeof renderToCanvas !== 'function') return null
    const canvas = await renderToCanvas(clone, {
      width,
      height,
      scale,
      backgroundColor: '#ffffff',
      useCORS: false,
      allowTaint: false
    })
    return decodePngDataUrl(canvas.toDataURL('image/png'))
  } catch {
    return null
  } finally {
    captureHost.remove()
  }
}

async function rasterizeSvgMarkupToPngBytes(
  svgMarkup: string,
  width: number,
  height: number,
  scale: number
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image !== 'function') return null
  // Use a self-contained base64 data URI instead of URL.createObjectURL so no global URL APIs are touched.
  const svgDataUrl = `data:image/svg+xml;base64,${encodeUtf8ToBase64(svgMarkup)}`
  const img = new Image()
  img.decoding = 'sync'
  const loaded = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000)
    img.onload = () => {
      clearTimeout(timer)
      resolve(true)
    }
    img.onerror = () => {
      clearTimeout(timer)
      resolve(false)
    }
    img.src = svgDataUrl
  })
  if (!loaded) return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return decodePngDataUrl(canvas.toDataURL('image/png'))
  } catch {
    return null
  }
}

type PptxStageModule = {
  renderSlideStage?: (options: Record<string, unknown>) => HTMLElement
  disposePptxRenderStage?: (stage: Element) => void
  createTranslator?: () => (key: string) => string
}

async function captureSlideOffscreenViaRenderStage(
  viewer: PptxViewerInstance,
  slide: PptxSlide,
  canvasSize: { width: number; height: number },
  scale: number
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof viewer.getRegistry !== 'function') return null
  try {
    const mod = (await import('pptx-vanilla-viewer')) as unknown as PptxStageModule
    if (typeof mod.renderSlideStage !== 'function' || typeof mod.createTranslator !== 'function') {
      return null
    }
    const registry = viewer.getRegistry()
    if (!registry) return null
    const stage = mod.renderSlideStage({
      document,
      slide,
      canvasSize,
      mediaDataUrls: new Map(),
      registry,
      t: mod.createTranslator(),
      scale: 1,
      linkedContent: false,
      presenting: false,
      exposeElementIds: false
    })
    const offscreenHost = document.createElement('div')
    Object.assign(offscreenHost.style, {
      position: 'fixed',
      left: '-100000px',
      top: '0',
      width: `${canvasSize.width}px`,
      height: `${canvasSize.height}px`,
      pointerEvents: 'none'
    })
    offscreenHost.append(stage)
    document.body.append(offscreenHost)
    try {
      if (typeof renderToCanvas !== 'function') return null
      const canvas = await renderToCanvas(stage, {
        width: canvasSize.width,
        height: canvasSize.height,
        scale,
        backgroundColor: '#ffffff',
        useCORS: false,
        allowTaint: false
      })
      return decodePngDataUrl(canvas.toDataURL('image/png'))
    } finally {
      if (typeof mod.disposePptxRenderStage === 'function') {
        mod.disposePptxRenderStage(stage)
      }
      offscreenHost.remove()
    }
  } catch {
    return null
  }
}

/**
 * Generate a multi-page PDF byte array from a live PptxViewerInstance without
 * mutating any global browser prototypes (such as URL.createObjectURL or
 * HTMLAnchorElement.prototype.click).
 */
export async function buildViewerPdfBytes(
  viewer: PptxViewerInstance,
  suggestedName: string,
  options: ExportViewerPdfOptions = {}
): Promise<Uint8Array> {
  const bytesCapable = viewer as PptxViewerPdfBytesCapable
  if (typeof bytesCapable.exportPdfBytes === 'function') {
    return new Uint8Array(await bytesCapable.exportPdfBytes())
  }
  if (typeof bytesCapable.exportPdfBlob === 'function') {
    const blob = await bytesCapable.exportPdfBlob()
    return new Uint8Array(await blob.arrayBuffer())
  }

  const allSlides = viewer.getSlides?.() ?? (viewer.getActiveSlide?.() ? [viewer.getActiveSlide()!] : [])
  const indexedSlides = allSlides.map((slide, index) => ({ slide, index }))
  const visibleSlides = options.includeHiddenSlides
    ? indexedSlides
    : indexedSlides.filter(({ slide }) => !slide.hidden)
  const targetSlides = visibleSlides.length > 0 ? visibleSlides : indexedSlides
  if (targetSlides.length === 0) {
    return new Uint8Array()
  }

  const width = Math.max(1, Math.round(options.canvasSize?.width ?? 1280))
  const height = Math.max(1, Math.round(options.canvasSize?.height ?? 720))
  const scale = Math.min(2, Math.max(1, options.scale ?? 1.5))
  const pageWidthPt = (width * 72) / 96
  const pageHeightPt = (height * 72) / 96

  const pdfDoc = await PDFDocument.create()
  pdfDoc.setTitle(suggestedName.replace(/\.(?:pptx|pdf)$/i, '') || 'Presentation')
  pdfDoc.setCreator('RailWise AI')

  const hostEl = options.hostEl ?? null
  const canUseLiveStage = Boolean(
    hostEl?.querySelector<HTMLElement>('.pptxv-stage[aria-roledescription="slide"]')
  )
  const initialSlideIndex = viewer.getCurrentSlide?.() ?? 0
  let currentIndex = initialSlideIndex
  let navigated = false

  try {
    for (const { slide, index } of targetSlides) {
      let pngBytes: Uint8Array | null = null

      if (canUseLiveStage && hostEl) {
        if (index !== currentIndex && typeof viewer.goToSlide === 'function') {
          viewer.goToSlide(index)
          currentIndex = index
          navigated = true
          await waitForSlideRepaint()
        }
        const liveStage = hostEl.querySelector<HTMLElement>('.pptxv-stage[aria-roledescription="slide"]')
        if (liveStage) {
          pngBytes = await captureClonedStageToPngBytes(liveStage, width, height, scale)
        }
      }

      if (!pngBytes) {
        pngBytes = await captureSlideOffscreenViaRenderStage(viewer, slide, { width, height }, scale)
      }

      if (!pngBytes && typeof exportSlideToSvg === 'function') {
        try {
          const svgMarkup = exportSlideToSvg(slide, width, height)
          if (svgMarkup) {
            pngBytes = await rasterizeSvgMarkupToPngBytes(svgMarkup, width, height, scale)
          }
        } catch {
          pngBytes = null
        }
      }

      const page = pdfDoc.addPage([pageWidthPt, pageHeightPt])
      if (pngBytes) {
        const embedded = await pdfDoc.embedPng(pngBytes)
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: pageWidthPt,
          height: pageHeightPt
        })
      } else {
        const bgColor = parseHexColorRgb(slide.backgroundColor) ?? { r: 1, g: 1, b: 1 }
        page.drawRectangle({
          x: 0,
          y: 0,
          width: pageWidthPt,
          height: pageHeightPt,
          color: rgb(bgColor.r, bgColor.g, bgColor.b)
        })
      }
    }
  } finally {
    if (navigated && typeof viewer.goToSlide === 'function') {
      viewer.goToSlide(initialSlideIndex)
    }
  }

  return new Uint8Array(await pdfDoc.save())
}

/**
 * Export PDF via the Electron main-process save dialog when available:
 * 1. Pick destination path BEFORE rendering/generating the PDF.
 * 2. Build PDF bytes cleanly via native bytes API or slide-by-slide pdf-lib
 *    synthesis with zero global URL/anchor prototype mutation.
 * 3. Persist the PDF bytes via window.workwise.exportDesignPdfBytes.
 */
export async function exportViewerPdfViaBridge(
  viewer: PptxViewerInstance,
  suggestedName: string,
  options: ExportViewerPdfOptions = {}
): Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }> {
  const pdfFileName = suggestedName.toLowerCase().endsWith('.pdf')
    ? suggestedName
    : `${suggestedName.replace(/\.pptx$/i, '')}.pdf`
  const api = window.workwise
  const hasNativeBridge = typeof api?.exportDesignPdfBytes === 'function'
  if (!hasNativeBridge) {
    if (typeof viewer.exportPdf !== 'function') {
      return { ok: false, message: 'PDF export is unavailable.' }
    }
    await viewer.exportPdf()
    return { ok: true }
  }

  let outputPath: string | undefined
  if (typeof api.pickDesignExportPath === 'function') {
    const picked = await api.pickDesignExportPath({ name: pdfFileName, format: 'pdf' })
    if (!picked.ok || picked.canceled || !picked.path) {
      return { ok: false, canceled: Boolean(picked.canceled), message: picked.message }
    }
    outputPath = picked.path
  }

  const bytes = await buildViewerPdfBytes(viewer, pdfFileName, options)
  if (bytes.byteLength === 0) {
    return { ok: false, message: 'Generated PDF was empty.' }
  }
  return api.exportDesignPdfBytes({
    name: pdfFileName,
    ...(outputPath ? { outputPath } : {}),
    bytes
  })
}

export type PptxDeckPersistInput = {
  bytes: Uint8Array
  editRevision: number
  snapshotRevision?: number
  viewer: PptxViewerInstance
}

export type PptxDeckHostHandle = {
  getViewer: () => PptxViewerInstance | null
  getHostElement: () => HTMLDivElement | null
  getCanvasSize: () => { width: number; height: number }
  getEditRevision: () => number
  getOriginalSlideIndexes: () => Map<string, number>
  isDirty: () => boolean
  save: () => Promise<boolean>
  captureImage: (format: 'png' | 'svg') => Promise<string>
  exportPdf: (suggestedName: string) => Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }>
}

export type PptxDeckHostProps = {
  /** Monotonic key or bytes instance triggering viewer recreation when changed. */
  sourceBytes: Uint8Array | null
  sourceVersion: number
  fileName: string
  locale: 'zh-CN' | 'en'
  editable: boolean
  showToolbar?: boolean
  showThumbnails?: boolean
  showInspector?: boolean
  showCompatibilityToasts?: boolean
  slidesPaneOpen?: boolean
  inspectorOpen?: boolean
  hiddenCards?: NonNullable<NonNullable<PptxViewerOptions['customization']>['inspector']>['hiddenCards']
  enableCmdSave?: boolean
  isProtectedElement?: (element: PptxElement, slide: PptxSlide) => boolean
  onProtectedEditBlocked?: () => void
  onProtectedSelectionBlocked?: () => void
  onLoad?: (info: { slideCount: number; canvasSize: { width: number; height: number } }) => void
  onSlideChange?: (index: number) => void
  onDirtyChange?: (dirty: boolean) => void
  onSaveStateChange?: (state: 'saved' | 'dirty' | 'saving' | 'error') => void
  onError?: (message: string) => void
  /** Persist serialized bytes; return true on success, or throw on error. */
  onPersistBytes?: (input: PptxDeckPersistInput) => Promise<boolean>
  className?: string
  testId?: string
}

export const PptxDeckHost = forwardRef<PptxDeckHostHandle, PptxDeckHostProps>(function PptxDeckHost(
  props,
  ref
): ReactElement {
  const {
    sourceBytes,
    sourceVersion,
    fileName,
    locale,
    editable,
    showToolbar = editable,
    showThumbnails = true,
    showInspector = editable,
    showCompatibilityToasts = false,
    slidesPaneOpen = true,
    inspectorOpen = false,
    hiddenCards,
    enableCmdSave = editable,
    className = 'h-full min-h-0 min-w-0 bg-ds-canvas',
    testId
  } = props

  const propsRef = useRef(props)
  propsRef.current = props

  const hostRef = useRef<HTMLDivElement>(null)
  const sourceBytesRef = useRef<Uint8Array | null>(sourceBytes)
  sourceBytesRef.current = sourceBytes
  const viewerRef = useRef<PptxViewerInstance | null>(null)
  const canvasSizeRef = useRef({ width: 1280, height: 720 })
  const revisionCounterRef = useRef(0)
  const originalIndexesRef = useRef<Map<string, number>>(new Map())
  const protectedBaselinesRef = useRef<Map<string, PptxElement>>(new Map())
  const revertingProtectedRef = useRef(false)
  const savePromiseRef = useRef<Promise<boolean> | null>(null)
  const saveStateRef = useRef<'saved' | 'dirty' | 'saving' | 'error'>('saved')
  const readyRef = useRef(false)
  const themeRef = useRef<ViewerTheme>(viewerThemeFor(currentViewerThemeMode()))
  const appliedEditableRef = useRef<boolean | null>(null)
  const appliedShowToolbarRef = useRef<boolean | null>(null)
  const [themeMode, setThemeMode] = useState<ViewerThemeMode>(currentViewerThemeMode)
  const [ready, setReady] = useState(false)
  const hiddenCardsKey = hiddenCards?.join(',') ?? ''

  const setSaveState = useCallback((next: 'saved' | 'dirty' | 'saving' | 'error'): void => {
    saveStateRef.current = next
    propsRef.current.onSaveStateChange?.(next)
    propsRef.current.onDirtyChange?.(next !== 'saved')
  }, [])

  // Sync light/dark theme via MutationObserver without rebuilding viewer
  useEffect(() => {
    const syncTheme = (): void => {
      const mode = currentViewerThemeMode()
      themeRef.current = viewerThemeFor(mode)
      setThemeMode(mode)
    }
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    viewerRef.current?.setTheme(themeRef.current)
  }, [themeMode])

  // Switch viewer locale in-place without destroying unsaved edits
  useEffect(() => {
    viewerRef.current?.setLocale?.(locale)
  }, [locale])

  // Toggle editability / read-only in-place without tearing down the live viewer instance
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (appliedEditableRef.current === editable) return
    appliedEditableRef.current = editable
    viewer.setEditable?.(editable)
    viewer.setReadOnly?.(!editable)
  }, [editable, ready])

  // Toggle toolbar chrome in-place without reloading the deck
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (appliedShowToolbarRef.current === showToolbar) return
    appliedShowToolbarRef.current = showToolbar
    viewer.setShowToolbar?.(showToolbar)
  }, [ready, showToolbar])

  // Panel visibility delegation (live updates without recreating viewer)
  useEffect(() => {
    const viewer = viewerRef.current
    if (!ready || !viewer) return
    viewer.setPanelVisible?.('slidesPane', showThumbnails && slidesPaneOpen)
    viewer.setPanelVisible?.('inspector', showInspector && editable && inspectorOpen)
  }, [editable, inspectorOpen, ready, showInspector, showThumbnails, slidesPaneOpen])

  const executeSerializedSave = useCallback(async (providedBytes?: Uint8Array): Promise<boolean> => {
    if (savePromiseRef.current) return savePromiseRef.current
    const viewer = viewerRef.current
    const persist = propsRef.current.onPersistBytes
    if (!viewer || !readyRef.current || !persist || !propsRef.current.editable) return false

    const editRevision = revisionCounterRef.current
    const pending = (async () => {
      try {
        setSaveState('saving')
        let bytes: Uint8Array
        let snapshotRevision: number | undefined
        if (providedBytes) {
          bytes = providedBytes
        } else {
          const snap = await readViewerBytesForSave(viewer)
          bytes = snap.bytes
          snapshotRevision = snap.snapshotRevision
        }
        const ok = await persist({ bytes, editRevision, snapshotRevision, viewer })
        if (!ok) {
          setSaveState('error')
          return false
        }
        if (snapshotRevision !== undefined) {
          viewer.acknowledgeSave?.(snapshotRevision)
        }
        const clean = revisionCounterRef.current === editRevision
        setSaveState(clean ? 'saved' : 'dirty')
        return clean && !viewer.isDirty()
      } catch (error) {
        setSaveState('error')
        propsRef.current.onError?.(error instanceof Error ? error.message : String(error))
        return false
      } finally {
        savePromiseRef.current = null
      }
    })()

    savePromiseRef.current = pending
    return pending
  }, [setSaveState])

  // Mount & lifecycle of pptx-vanilla-viewer (preserves instance across preview <-> edit mode switches)
  useEffect(() => {
    const host = hostRef.current
    const initialBytes = sourceBytesRef.current
    if (!host || !initialBytes || sourceVersion === 0) return
    let mounted = true
    readyRef.current = false
    setReady(false)
    revisionCounterRef.current = 0
    originalIndexesRef.current = new Map()
    protectedBaselinesRef.current = new Map()
    setSaveState('saved')

    const initialProps = propsRef.current
    const initialLocale = initialProps.locale
    const initialEditable = initialProps.editable
    const initialShowToolbar = initialProps.showToolbar ?? initialEditable
    const initialShowThumbnails = initialProps.showThumbnails ?? true
    const initialShowInspector = initialProps.showInspector ?? initialEditable
    const initialSlidesPaneOpen = initialProps.slidesPaneOpen ?? true
    const initialInspectorOpen = initialProps.inspectorOpen ?? false
    const initialHiddenCards = initialProps.hiddenCards
    appliedEditableRef.current = initialEditable
    appliedShowToolbarRef.current = initialShowToolbar

    const initialHiddenPanels: ViewerPanelId[] = [
      'titleBar',
      'quickAccessToolbar'
    ]
    if (!(initialShowThumbnails && initialSlidesPaneOpen)) {
      initialHiddenPanels.push('slidesPane')
    }
    if (!(initialShowInspector && initialEditable && initialInspectorOpen)) {
      initialHiddenPanels.push('inspector')
    }

    const viewer = createPptxViewer(host, {
      source: new Uint8Array(initialBytes),
      fileName,
      theme: themeRef.current,
      locale: initialLocale,
      defaultLocale: initialLocale,
      messages: { 'zh-CN': translationsZhCN },
      editable: initialEditable,
      readOnly: !initialEditable,
      showToolbar: initialShowToolbar,
      // Always enable panel capabilities so setPanelVisible can toggle slidesPane/inspector at runtime
      // when switching between preview and edit mode without recreating the viewer.
      showThumbnails: true,
      showInspector: true,
      inspectorInitiallyOpen: false,
      showCompatibilityToasts,
      allowExternalContent: false,
      googleFonts: false,
      autosave: false,
      limits: PPTX_VIEWER_LIMITS,
      hiddenActions: ['file', 'export', 'share', 'broadcast', 'record'],
      customization: {
        hiddenPanels: initialHiddenPanels,
        disabledFeatures: ['ai', 'collaboration'],
        ribbon: { hiddenTabs: ['design', 'animations'], hiddenGroups: ['view.masterViews'] },
        ...(initialHiddenCards?.length ? { inspector: { hiddenCards: initialHiddenCards } } : {})
      },
      onHyperlinkClick: () => false,
      onLoad: (info) => {
        if (!mounted) return
        if (info.canvasSize) canvasSizeRef.current = info.canvasSize
        const slides = viewerRef.current?.getSlides?.() ?? []
        originalIndexesRef.current = new Map(
          slides.map((slide, index) => [slide.sourceSlideId || slide.id, index])
        )
        const isProtected = propsRef.current.isProtectedElement
        if (isProtected) {
          const baselines = new Map<string, PptxElement>()
          for (const slide of slides) {
            for (const { element } of nativeElementEntries(slide.elements)) {
              if (isProtected(element, slide)) {
                baselines.set(element.id, element)
              }
            }
          }
          protectedBaselinesRef.current = baselines
        }
        readyRef.current = true
        setReady(true)
        propsRef.current.onLoad?.({
          slideCount: info.slideCount ?? slides.length,
          canvasSize: info.canvasSize ?? canvasSizeRef.current
        })
      },
      onChange: () => {
        revisionCounterRef.current += 1
        if (revertingProtectedRef.current || protectedBaselinesRef.current.size === 0) return
        const activeSlide = viewerRef.current?.getActiveSlide?.()
        if (!viewerRef.current || !activeSlide) return
        const changed = nativeElementEntries(activeSlide.elements).some(({ element }) => {
          const baseline = protectedBaselinesRef.current.get(element.id)
          return baseline !== undefined && protectedElementChanged(baseline, element)
        })
        if (changed) {
          revertingProtectedRef.current = true
          try {
            viewerRef.current.undo()
          } finally {
            revertingProtectedRef.current = false
          }
          propsRef.current.onProtectedEditBlocked?.()
        }
      },
      onSelectionChange: () => {
        const isProtected = propsRef.current.isProtectedElement
        if (!isProtected) return
        const currentViewer = viewerRef.current
        const slide = currentViewer?.getActiveSlide?.()
        if (!currentViewer || !slide) return
        const entries = nativeElementEntries(currentViewer.getElements?.() ?? [])
        const selected = currentViewer.getSelectedElementIds?.() ?? []
        const hitsProtected = entries.some(
          ({ element, ancestors }) =>
            selected.includes(element.id) &&
            (isProtected(element, slide) ||
              ancestors.some((parent) => isProtected(parent, slide)) ||
              (element.type === 'group' &&
                nativeElementEntries(element.children).some((child) => isProtected(child.element, slide))))
        )
        if (hitsProtected) {
          currentViewer.clearSelection()
          propsRef.current.onProtectedSelectionBlocked?.()
        }
      },
      onSlideChange: (index) => {
        if (mounted) propsRef.current.onSlideChange?.(index)
      },
      onDirtyChange: (dirty) => {
        if (!mounted) return
        if (dirty || (saveStateRef.current !== 'saving' && !savePromiseRef.current)) {
          setSaveState(dirty ? 'dirty' : 'saved')
        }
      },
      onError: (error) => {
        if (!mounted) return
        setSaveState('error')
        propsRef.current.onError?.(error)
      },
      ...(initialProps.onPersistBytes
        ? {
            storage: {
              save: async (outBytes: Uint8Array) => {
                if (!propsRef.current.editable || !propsRef.current.onPersistBytes) return
                const ok = await executeSerializedSave(outBytes)
                if (!ok) throw new Error('PPTX save failed')
              }
            }
          }
        : {})
    } satisfies PptxViewerOptions)

    viewerRef.current = viewer

    return () => {
      mounted = false
      readyRef.current = false
      appliedEditableRef.current = null
      appliedShowToolbarRef.current = null
      setReady(false)
      viewerRef.current = null
      viewer.destroy()
    }
  }, [
    executeSerializedSave,
    fileName,
    hiddenCardsKey,
    setSaveState,
    showCompatibilityToasts,
    sourceVersion
  ])

  // Route Cmd/Ctrl+S into the single serialized save queue
  useEffect(() => {
    if (!editable || !enableCmdSave || !ready) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void executeSerializedSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editable, enableCmdSave, executeSerializedSave, ready])

  // Unsaved-edits guard on window unload
  useEffect(() => {
    if (!editable) return
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      const dirty =
        Boolean(savePromiseRef.current) ||
        saveStateRef.current !== 'saved' ||
        Boolean(viewerRef.current?.isDirty?.())
      if (!dirty) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [editable])

  const captureImage = useCallback(async (format: 'png' | 'svg'): Promise<string> => {
    const viewer = viewerRef.current
    if (!viewer) throw new Error('PPTX viewer is not ready.')
    return captureSlideImageFromViewer(viewer, hostRef.current, canvasSizeRef.current, format)
  }, [])

  const exportPdf = useCallback(async (suggestedName: string) => {
    const viewer = viewerRef.current
    if (!viewer || !readyRef.current) return { ok: false, message: 'PPTX viewer is not ready.' }
    return exportViewerPdfViaBridge(viewer, suggestedName, {
      hostEl: hostRef.current,
      canvasSize: canvasSizeRef.current
    })
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      getViewer: () => viewerRef.current,
      getHostElement: () => hostRef.current,
      getCanvasSize: () => canvasSizeRef.current,
      getEditRevision: () => revisionCounterRef.current,
      getOriginalSlideIndexes: () => originalIndexesRef.current,
      isDirty: () =>
        Boolean(savePromiseRef.current) ||
        saveStateRef.current !== 'saved' ||
        Boolean(viewerRef.current?.isDirty?.()),
      save: () => executeSerializedSave(),
      captureImage,
      exportPdf
    }),
    [captureImage, executeSerializedSave, exportPdf]
  )

  return <div ref={hostRef} className={className} data-testid={testId} />
})
