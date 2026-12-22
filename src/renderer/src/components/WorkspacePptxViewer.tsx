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
  PptxDeckHost,
  encodeUtf8ToBase64,
  type PptxDeckHostHandle,
  type PptxDeckPersistInput
} from './design/PptxDeckHost'

type Props = {
  workspaceRoot: string
  path: string
  displayName: string
  onOpenSystem?: () => void
  onOpenInDesign?: () => void | Promise<void>
}

export function WorkspacePptxViewer({
  workspaceRoot,
  path,
  displayName,
  onOpenSystem,
  onOpenInDesign
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale: 'zh-CN' | 'en' = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
    ? 'zh-CN'
    : 'en'

  const deckHostRef = useRef<PptxDeckHostHandle>(null)
  const sha256Ref = useRef<string | null>(null)
  const activeSlideRef = useRef(0)
  const exportMenuRef = useRef<HTMLDivElement>(null)

  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null)
  const [sourceVersion, setSourceVersion] = useState(0)
  const [mode, setMode] = useState<'preview' | 'edit'>('preview')
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [slidesPaneOpen, setSlidesPaneOpen] = useState(true)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [openingDesign, setOpeningDesign] = useState(false)
  const [slideIndex, setSlideIndex] = useState(0)
  const [slideCount, setSlideCount] = useState(0)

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
    let alive = true
    setLoading(true)
    setError('')
    setStatus('')
    setDirty(false)
    setSlideIndex(0)
    setSlideCount(0)
    activeSlideRef.current = 0
    setSourceBytes(null)
    sha256Ref.current = null
    const readPptx = window.workwise?.readWorkspacePptx
    if (!workspaceRoot || typeof readPptx !== 'function') {
      setLoading(false)
      setError(t('workspacePptxReaderUnavailable'))
      return
    }
    void readPptx({ workspaceRoot, path })
      .then((result) => {
        if (!alive) return
        if (!result.ok) {
          setError(result.message)
          setLoading(false)
          return
        }
        sha256Ref.current = result.sha256
        setSourceBytes(new Uint8Array(result.bytes))
        setSourceVersion((v) => v + 1)
      })
      .catch((err) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [path, t, workspaceRoot])

  // Main process performs full OOXML ZIP validation; skip redundant renderer loadPresentation() parse
  const handlePersistBytes = useCallback(
    async ({ bytes, viewer }: PptxDeckPersistInput): Promise<boolean> => {
      const expectedSha256 = sha256Ref.current
      if (!expectedSha256 || typeof window.workwise?.saveWorkspacePptx !== 'function') {
        setStatus(t('workspacePptxSaveBridgeUnavailable'))
        return false
      }
      setSaving(true)
      setStatus('')
      try {
        if ((viewer.getSlideCount?.() ?? 0) <= 0) {
          throw new Error(t('workspacePptxEmptyDeck'))
        }
        const saved = await window.workwise.saveWorkspacePptx({
          workspaceRoot,
          path,
          bytes,
          expectedSha256
        })
        if (!saved.ok) {
          setStatus(saved.message)
          return false
        }
        sha256Ref.current = saved.sha256
        setSourceBytes(new Uint8Array(bytes))
        setStatus(t('workspacePptxSaved'))
        return true
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setSaving(false)
      }
    },
    [path, t, workspaceRoot]
  )

  const handleHostLoad = useCallback((info: { slideCount: number }) => {
    const total = info.slideCount
    setSlideCount(total)
    const targetIndex = Math.min(activeSlideRef.current, Math.max(0, total - 1))
    if (targetIndex > 0) deckHostRef.current?.getViewer()?.goToSlide(targetIndex)
    setSlideIndex(targetIndex)
    setLoading(false)
  }, [])

  const handleHostSlideChange = useCallback((index: number) => {
    activeSlideRef.current = index
    setSlideIndex(index)
  }, [])

  const handleHostError = useCallback((msg: string) => {
    setError(msg)
    setLoading(false)
  }, [])

  const goToSlide = useCallback(
    (index: number): void => {
      if (slideCount <= 0) return
      const clamped = Math.max(0, Math.min(slideCount - 1, index))
      deckHostRef.current?.getViewer()?.goToSlide(clamped)
    },
    [slideCount]
  )

  const handleSave = async (): Promise<void> => {
    if (saving) return
    await deckHostRef.current?.save()
  }

  const toggleMode = async (): Promise<void> => {
    if (mode === 'edit' && dirty && deckHostRef.current) {
      const ok = await deckHostRef.current.save()
      if (!ok) return
    }
    // Preserve the live PptxViewerInstance across preview <-> edit mode switches
    // (no loading overlay flash, no OOXML re-parse, zoom & slide position retained).
    setMode((prev) => {
      const next = prev === 'preview' ? 'edit' : 'preview'
      if (next === 'preview') setInspectorOpen(false)
      return next
    })
  }

  const exportPdf = async (): Promise<void> => {
    setExportMenuOpen(false)
    if (!deckHostRef.current) return
    try {
      setStatus('')
      const result = await deckHostRef.current.exportPdf(displayName)
      if (!result.ok && !result.canceled && result.message) {
        setStatus(result.message)
      } else if (result.ok) {
        setStatus(t('workspacePptxExported', { format: 'PDF' }))
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  const exportCurrentSlide = async (format: 'png' | 'svg'): Promise<void> => {
    if (!deckHostRef.current || typeof window.workwise?.saveWorkspaceFileAs !== 'function') return
    try {
      setStatus('')
      const url = await deckHostRef.current.captureImage(format)
      const dataBase64 =
        format === 'png'
          ? url.split(',')[1] ?? ''
          : encodeUtf8ToBase64(decodeURIComponent(url.split(',')[1] ?? ''))
      const result = await window.workwise.saveWorkspaceFileAs({
        suggestedName: `${displayName.replace(/\.pptx$/i, '')}-slide-${slideIndex + 1}.${format}`,
        dataBase64,
        mimeType: format === 'svg' ? 'image/svg+xml' : 'image/png'
      })
      if (!result.ok && !result.canceled) {
        setStatus(result.message)
      } else if (result.ok) {
        setStatus(t('workspacePptxExported', { format: format.toUpperCase() }))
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

  const btnClass =
    'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-45'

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
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || Boolean(error)}
            aria-pressed={slidesPaneOpen}
            onClick={() => setSlidesPaneOpen((open) => !open)}
            title={slidesPaneOpen ? t('workspacePptxHideThumbnails') : t('workspacePptxShowThumbnails')}
            aria-label={slidesPaneOpen ? t('workspacePptxHideThumbnails') : t('workspacePptxShowThumbnails')}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || slideIndex <= 0}
            onClick={() => goToSlide(slideIndex - 1)}
            title={t('workspacePptxPrevSlide')}
            aria-label={t('workspacePptxPrevSlide')}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[44px] shrink-0 whitespace-nowrap text-center font-mono text-[11px] text-ds-muted">
            {slideCount > 0 ? `${slideIndex + 1} / ${slideCount}` : '—'}
          </span>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={loading || slideIndex >= slideCount - 1}
            onClick={() => goToSlide(slideIndex + 1)}
            title={t('workspacePptxNextSlide')}
            aria-label={t('workspacePptxNextSlide')}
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
              title={inspectorOpen ? t('workspacePptxHideInspector') : t('workspacePptxShowInspector')}
              aria-label={inspectorOpen ? t('workspacePptxHideInspector') : t('workspacePptxShowInspector')}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            className={btnClass}
            disabled={loading || Boolean(error)}
            onClick={() => void toggleMode()}
          >
            {mode === 'preview' ? (
              <>
                <Edit3 className="h-3.5 w-3.5" />
                {t('workspacePptxEditSlides')}
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" />
                {t('workspacePptxDoneEditing')}
              </>
            )}
          </button>
          {mode === 'edit' ? (
            <button
              type="button"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-accent px-2.5 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-45"
              disabled={saving || !dirty}
              onClick={() => void handleSave()}
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? t('designPptxNativeSaving') : t('designPptxNativeSave')}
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
                {t('designExport')}
              </button>
              {exportMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 z-30 mt-1 w-32 rounded-md border border-ds-border bg-ds-card p-1 shadow-lg"
                >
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
                    onClick={() => {
                      setExportMenuOpen(false)
                      void exportCurrentSlide('png')
                    }}
                  >
                    PNG
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full rounded px-2 py-1 text-left text-xs text-ds-ink hover:bg-ds-hover"
                    onClick={() => {
                      setExportMenuOpen(false)
                      void exportCurrentSlide('svg')
                    }}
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
              title={t('workspacePptxOpenInDesignTitle')}
            >
              {openingDesign ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Layers3 className="h-3.5 w-3.5" />
              )}
              {t('workspacePptxOpenInDesign')}
            </button>
          ) : null}
          {onOpenSystem ? (
            <button type="button" className={btnClass} onClick={onOpenSystem}>
              <ExternalLink className="h-3.5 w-3.5" />
              {t('workspacePptxOpenSystem')}
            </button>
          ) : null}
        </div>
      </div>

      {status ? (
        <div
          role="status"
          className="shrink-0 border-b border-ds-border-muted bg-ds-subtle px-3 py-1.5 text-[11.5px] text-ds-muted"
        >
          {status}
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs text-ds-muted"
        >
          <p className="text-red-700 dark:text-red-300">{error}</p>
          {onOpenSystem ? (
            <button type="button" className={btnClass} onClick={onOpenSystem}>
              <ExternalLink className="h-3.5 w-3.5" />
              {t('workspacePptxOpenSystemFull')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-ds-main/85 text-xs text-ds-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('workspacePptxRendering')}
            </div>
          ) : null}
          <PptxDeckHost
            ref={deckHostRef}
            sourceBytes={sourceBytes}
            sourceVersion={sourceVersion}
            fileName={displayName}
            locale={locale}
            editable={mode === 'edit'}
            showToolbar={mode === 'edit'}
            showThumbnails
            showInspector={mode === 'edit'}
            showCompatibilityToasts={false}
            slidesPaneOpen={slidesPaneOpen}
            inspectorOpen={inspectorOpen}
            enableCmdSave={mode === 'edit'}
            onLoad={handleHostLoad}
            onSlideChange={handleHostSlideChange}
            onDirtyChange={setDirty}
            onError={handleHostError}
            onPersistBytes={handlePersistBytes}
            className="h-full w-full bg-ds-canvas"
          />
        </div>
      )}
    </section>
  )
}
