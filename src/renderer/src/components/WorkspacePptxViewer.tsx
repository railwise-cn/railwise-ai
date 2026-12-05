import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  ExternalLink,
  Layers3,
  Loader2,
  PanelLeft,
  PanelRight,
  Save
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  createPptxViewer,
  exportSlideToSvg,
  loadPresentation,
  renderToCanvas,
  revokeBlobUrls,
  vermilionDarkTheme,
  vermilionLightTheme,
  type PptxViewerInstance,
  type PptxViewerOptions,
  type ViewerTheme
} from 'pptx-vanilla-viewer'
import 'pptx-vanilla-viewer/styles.css'
import { translationsZhCN } from 'pptx-vanilla-viewer/i18n/zh-CN'

type Props = {
  workspaceRoot: string
  path: string
  displayName: string
  onOpenSystem?: () => void
  onOpenInDesign?: () => void | Promise<void>
}

const LIMITS = {
  maxInputBytes: 200 * 1024 * 1024,
  maxUncompressedBytes: 500 * 1024 * 1024,
  maxEntries: 20_000,
  maxSlides: 500,
  maxShapes: 30_000
}

type ViewerThemeMode = 'light' | 'dark'
function currentViewerThemeMode(): ViewerThemeMode {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}
function viewerThemeFor(mode: ViewerThemeMode): ViewerTheme {
  return mode === 'dark' ? vermilionDarkTheme : vermilionLightTheme
}

export function WorkspacePptxViewer({
  workspaceRoot,
  path,
  displayName,
  onOpenSystem,
  onOpenInDesign
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
  const zhRef = useRef(zh)
  zhRef.current = zh
  const label = useCallback((cn: string, en: string) => (zh ? cn : en), [zh])

  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PptxViewerInstance | null>(null)
  const bytesRef = useRef<Uint8Array | null>(null)
  const sha256Ref = useRef<string | null>(null)
  const activeSlideRef = useRef(0)
  const canvasSizeRef = useRef({ width: 1280, height: 720 })
  const exportMenuRef = useRef<HTMLDivElement>(null)

  const [mode, setMode] = useState<'preview' | 'edit'>('preview')
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [slidesPaneOpen, setSlidesPaneOpen] = useState(true)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [viewerThemeMode, setViewerThemeMode] = useState<ViewerThemeMode>(currentViewerThemeMode)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [openingDesign, setOpeningDesign] = useState(false)
  const [slideIndex, setSlideIndex] = useState(0)
  const [slideCount, setSlideCount] = useState(0)
  const [bytesVersion, setBytesVersion] = useState(0)

  useEffect(() => {
    const syncTheme = (): void => setViewerThemeMode(currentViewerThemeMode())
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    viewerRef.current?.setTheme(viewerThemeFor(viewerThemeMode))
  }, [viewerThemeMode])

  useEffect(() => {
    viewerRef.current?.setLocale?.(zh ? 'zh-CN' : 'en')
  }, [zh])

  useEffect(() => {
    if (!exportMenuOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      if (exportMenuRef.current && event.target instanceof Node && !exportMenuRef.current.contains(event.target)) {
        setExportMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExportMenuOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [exportMenuOpen])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || loading) return
    viewer.setPanelVisible?.('slidesPane', slidesPaneOpen)
    viewer.setPanelVisible?.('inspector', mode === 'edit' && inspectorOpen)
  }, [inspectorOpen, loading, mode, slidesPaneOpen])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setStatus('')
    setDirty(false)
    setSlideIndex(0)
    setSlideCount(0)
    activeSlideRef.current = 0
    bytesRef.current = null
    sha256Ref.current = null
    const readPptx = window.workwise?.readWorkspacePptx
    if (!workspaceRoot || typeof readPptx !== 'function') {
      setLoading(false)
      setError(label('PPTX 内置读取服务暂不可用。', 'Built-in PPTX reader is unavailable.'))
      return
    }
    void readPptx({ workspaceRoot, path }).then((result) => {
      if (!alive) return
      if (!result.ok) {
        setError(result.message)
        setLoading(false)
        return
      }
      bytesRef.current = new Uint8Array(result.bytes)
      sha256Ref.current = result.sha256
      setBytesVersion((v) => v + 1)
    }).catch((err) => {
      if (!alive) return
      setError(err instanceof Error ? err.message : String(err))
      setLoading(false)
    })
    return () => { alive = false }
  }, [label, workspaceRoot, path])

  const persistEditedBytes = useCallback(async (nextBytes: Uint8Array, snapshotRevision?: number): Promise<boolean> => {
    const expectedSha256 = sha256Ref.current
    if (!expectedSha256 || typeof window.workwise?.saveWorkspacePptx !== 'function') {
      setStatus(label('PPTX 保存服务暂不可用。', 'PPTX save bridge is unavailable.'))
      return false
    }
    setSaving(true)
    setStatus('')
    try {
      const check = await loadPresentation(new Uint8Array(nextBytes).buffer, { limits: LIMITS, allowExternalImages: false })
      try {
        if (!check.slides.length) throw new Error(label('保存校验失败：幻灯片为空。', 'Validation failed: empty deck.'))
      } finally {
        revokeBlobUrls(check.blobUrls)
        check.handler.dispose()
      }
      const saved = await window.workwise.saveWorkspacePptx({
        workspaceRoot,
        path,
        bytes: nextBytes,
        expectedSha256
      })
      if (!saved.ok) {
        setStatus(saved.message)
        return false
      }
      sha256Ref.current = saved.sha256
      bytesRef.current = new Uint8Array(nextBytes)
      if (snapshotRevision !== undefined) {
        viewerRef.current?.acknowledgeSave?.(snapshotRevision)
      }
      setDirty(false)
      setStatus(label('已保存幻灯片修改', 'Saved slide changes'))
      return true
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }, [label, path, workspaceRoot])

  useEffect(() => {
    const host = hostRef.current
    const bytes = bytesRef.current
    if (!host || !bytes || bytesVersion === 0) return
    let mounted = true
    setLoading(true)
    setError('')
    const isEdit = mode === 'edit'
    const initialLocale = zhRef.current ? 'zh-CN' : 'en'
    const viewer = createPptxViewer(host, {
      source: new Uint8Array(bytes),
      fileName: displayName,
      theme: viewerThemeFor(currentViewerThemeMode()),
      locale: initialLocale,
      defaultLocale: initialLocale,
      messages: { 'zh-CN': translationsZhCN },
      editable: isEdit,
      readOnly: !isEdit,
      showToolbar: isEdit,
      showThumbnails: true,
      showInspector: isEdit,
      inspectorInitiallyOpen: false,
      showCompatibilityToasts: false,
      allowExternalContent: false,
      googleFonts: false,
      autosave: false,
      limits: LIMITS,
      hiddenActions: ['file', 'export', 'share', 'broadcast', 'record'],
      customization: {
        hiddenPanels: ['titleBar', 'quickAccessToolbar'],
        disabledFeatures: ['ai', 'collaboration'],
        ribbon: { hiddenTabs: ['design', 'animations'], hiddenGroups: ['view.masterViews'] }
      },
      onHyperlinkClick: () => false,
      onLoad: (info) => {
        if (!mounted) return
        if (info.canvasSize) canvasSizeRef.current = info.canvasSize
        const total = info.slideCount ?? viewer.getSlideCount?.() ?? 0
        setSlideCount(total)
        const targetIndex = Math.min(activeSlideRef.current, Math.max(0, total - 1))
        if (targetIndex > 0) viewer.goToSlide(targetIndex)
        setSlideIndex(targetIndex)
        setLoading(false)
      },
      onSlideChange: (index) => {
        if (!mounted) return
        activeSlideRef.current = index
        setSlideIndex(index)
      },
      onDirtyChange: (isDirty) => {
        if (mounted) setDirty(isDirty)
      },
      onError: (msg) => {
        if (mounted) {
          setError(msg)
          setLoading(false)
        }
      },
      ...(isEdit ? {
        storage: {
          save: async (outBytes: Uint8Array) => {
            const ok = await persistEditedBytes(outBytes)
            if (!ok) throw new Error('Save failed')
          }
        }
      } : {})
    } satisfies PptxViewerOptions)
    viewerRef.current = viewer
    return () => {
      mounted = false
      viewerRef.current = null
      viewer.destroy()
    }
  }, [bytesVersion, displayName, mode, persistEditedBytes])

  const goToSlide = useCallback((index: number): void => {
    if (slideCount <= 0) return
    const clamped = Math.max(0, Math.min(slideCount - 1, index))
    viewerRef.current?.goToSlide(clamped)
  }, [slideCount])

  const handleSave = async (): Promise<void> => {
    const viewer = viewerRef.current
    if (!viewer || saving) return
    if (typeof viewer.getSaveSnapshot === 'function') {
      const snapshot = await viewer.getSaveSnapshot()
      await persistEditedBytes(snapshot.content, snapshot.revision)
    } else {
      await persistEditedBytes(await viewer.save())
    }
  }

  const toggleMode = async (): Promise<void> => {
    if (mode === 'edit' && dirty && viewerRef.current) {
      const viewer = viewerRef.current
      const ok = typeof viewer.getSaveSnapshot === 'function'
        ? await (async () => {
            const snap = await viewer.getSaveSnapshot()
            return persistEditedBytes(snap.content, snap.revision)
          })()
        : await persistEditedBytes(await viewer.save())
      if (!ok) return
    }
    setMode((prev) => (prev === 'preview' ? 'edit' : 'preview'))
  }

  const exportPdf = async (): Promise<void> => {
    setExportMenuOpen(false)
    const viewer = viewerRef.current
    if (!viewer || typeof viewer.exportPdf !== 'function') return
    try {
      setStatus('')
      await viewer.exportPdf()
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const exportCurrentSlide = async (format: 'png' | 'svg'): Promise<void> => {
    const viewer = viewerRef.current
    const slide = viewer?.getActiveSlide?.()
    if (!viewer || !slide || typeof window.workwise?.saveWorkspaceFileAs !== 'function') return
    try {
      setStatus('')
      const { width, height } = canvasSizeRef.current
      let dataBase64 = ''
      if (format === 'svg') {
        const svg = exportSlideToSvg(slide, width, height)
        const bytes = new TextEncoder().encode(svg)
        const chunkSize = 0x8000
        let binary = ''
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
        }
        dataBase64 = btoa(binary)
      } else {
        const stage = hostRef.current?.querySelector<HTMLElement>('.pptxv-stage[aria-roledescription="slide"]')
        if (!stage) throw new Error(label('当前页面尚未渲染完成。', 'Current slide is not rendered yet.'))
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
        Object.assign(clone.style, { transform: 'none', width: `${width}px`, height: `${height}px`, margin: '0' })
        captureHost.append(clone)
        document.body.append(captureHost)
        try {
          const canvas = await renderToCanvas(clone, {
            width,
            height,
            scale: 1,
            backgroundColor: null,
            useCORS: false,
            allowTaint: false
          })
          dataBase64 = canvas.toDataURL('image/png').split(',')[1] ?? ''
        } finally {
          captureHost.remove()
        }
      }
      const result = await window.workwise.saveWorkspaceFileAs({
        suggestedName: `${displayName.replace(/\.pptx$/i, '')}-slide-${slideIndex + 1}.${format}`,
        dataBase64,
        mimeType: format === 'svg' ? 'image/svg+xml' : 'image/png'
      })
      if (!result.ok && !result.canceled) {
        setStatus(result.message)
      } else if (result.ok) {
        setStatus(label(`已导出当前页为 ${format.toUpperCase()}`, `Exported slide as ${format.toUpperCase()}`))
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const handleOpenInDesign = async (): Promise<void> => {
    if (!onOpenInDesign || openingDesign) return
    setOpeningDesign(true)
    setStatus('')
    try {
      await onOpenInDesign()
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setOpeningDesign(false)
    }
  }

  const btnClass = 'inline-flex items-center gap-1 rounded-md border border-ds-border bg-ds-card px-2 py-1 text-xs font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-45'

  return (
    <section
      className="ds-no-drag flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-main outline-none"
      tabIndex={0}
      onKeyDown={(event) => {
        if (mode !== 'preview') return
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault()
          goToSlide(slideIndex - 1)
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault()
          goToSlide(slideIndex + 1)
        }
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border-muted bg-ds-sidebar px-3 py-2 text-xs">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || Boolean(error)}
            aria-pressed={slidesPaneOpen}
            onClick={() => setSlidesPaneOpen((open) => !open)}
            title={slidesPaneOpen ? label('收起缩略图栏', 'Hide thumbnails') : label('展开缩略图栏', 'Show thumbnails')}
            aria-label={slidesPaneOpen ? label('收起缩略图栏', 'Hide thumbnails') : label('展开缩略图栏', 'Show thumbnails')}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || slideIndex <= 0}
            onClick={() => goToSlide(slideIndex - 1)}
            title={label('上一页', 'Previous slide')}
            aria-label={label('上一页', 'Previous slide')}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[44px] text-center font-mono text-[11px] text-ds-muted">
            {slideCount > 0 ? `${slideIndex + 1} / ${slideCount}` : '—'}
          </span>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || slideIndex >= slideCount - 1}
            onClick={() => goToSlide(slideIndex + 1)}
            title={label('下一页', 'Next slide')}
            aria-label={label('下一页', 'Next slide')}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {mode === 'edit' ? (
            <button
              type="button"
              className="ds-code-sidebar-icon-button"
              disabled={loading || Boolean(error)}
              aria-pressed={inspectorOpen}
              onClick={() => setInspectorOpen((open) => !open)}
              title={inspectorOpen ? label('收起属性面板', 'Hide inspector') : label('展开属性面板', 'Show inspector')}
              aria-label={inspectorOpen ? label('收起属性面板', 'Hide inspector') : label('展开属性面板', 'Show inspector')}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button type="button" className={btnClass} disabled={loading || Boolean(error)} onClick={() => void toggleMode()}>
            {mode === 'preview' ? (
              <><Edit3 className="h-3.5 w-3.5" />{label('编辑幻灯片', 'Edit slides')}</>
            ) : (
              <><Eye className="h-3.5 w-3.5" />{label('完成编辑', 'Preview mode')}</>
            )}
          </button>
          {mode === 'edit' ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-45"
              disabled={saving || !dirty}
              onClick={() => void handleSave()}
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? label('保存中…', 'Saving…') : label('保存', 'Save')}
            </button>
          ) : null}
          {!loading && !error ? (
            <div className="relative" ref={exportMenuRef}>
              <button
                type="button"
                className={btnClass}
                onClick={() => setExportMenuOpen((open) => !open)}
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
              >
                <Download className="h-3.5 w-3.5" />
                {label('导出', 'Export')}
              </button>
              {exportMenuOpen ? (
                <div role="menu" className="absolute right-0 z-30 mt-1 w-32 rounded-md border border-ds-border bg-ds-card p-1 shadow-lg">
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded px-2 py-1 text-left text-xs text-ds-ink hover:bg-ds-hover"
                    onClick={() => void exportPdf()}
                  >
                    PDF
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded px-2 py-1 text-left text-xs text-ds-ink hover:bg-ds-hover"
                    onClick={() => { setExportMenuOpen(false); void exportCurrentSlide('png') }}
                  >
                    PNG
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded px-2 py-1 text-left text-xs text-ds-ink hover:bg-ds-hover"
                    onClick={() => { setExportMenuOpen(false); void exportCurrentSlide('svg') }}
                  >
                    SVG
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          {onOpenInDesign ? (
            <button
              type="button"
              className={btnClass}
              disabled={loading || Boolean(error) || openingDesign}
              onClick={() => void handleOpenInDesign()}
              title={label('在设计工作台全屏精修此 PPT', 'Open this PPTX in full Design workspace')}
            >
              {openingDesign ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers3 className="h-3.5 w-3.5" />}
              {label('在设计中打开', 'Open in Design')}
            </button>
          ) : null}
          {onOpenSystem ? (
            <button type="button" className={btnClass} onClick={onOpenSystem}>
              <ExternalLink className="h-3.5 w-3.5" />
              {label('系统打开', 'System app')}
            </button>
          ) : null}
        </div>
      </div>

      {status ? (
        <div role="status" className="shrink-0 border-b border-ds-border-muted bg-ds-subtle px-3 py-1.5 text-[11.5px] text-ds-muted">
          {status}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs text-ds-muted">
          <p className="text-red-700 dark:text-red-300">{error}</p>
          {onOpenSystem ? (
            <button type="button" className={btnClass} onClick={onOpenSystem}>
              <ExternalLink className="h-3.5 w-3.5" />
              {label('使用系统 PowerPoint / Keynote 打开', 'Open in system app')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-ds-main/85 text-xs text-ds-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              {label('正在渲染幻灯片…', 'Rendering slides…')}
            </div>
          ) : null}
          <div ref={hostRef} className="h-full w-full bg-ds-canvas" />
        </div>
      )}
    </section>
  )
}
