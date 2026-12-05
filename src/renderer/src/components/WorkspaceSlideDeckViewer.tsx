import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  PanelLeft,
  Presentation,
  RefreshCw
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { slideDeckProjectDir } from '../lib/session-deliverables'

type Props = {
  workspaceRoot: string
  deckPath: string
  onSelectPptx?: (pptxRelativePath: string) => void
}

type SlideEntry = {
  name: string
  path: string
  relativePath: string
  url: string
  size: number
}

const POLL_INTERVAL_MS = 2800

function normalizeSlash(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '')
}

function relativeFromRoot(fullPath: string, workspaceRoot: string): string {
  const normPath = normalizeSlash(fullPath)
  const normRoot = normalizeSlash(workspaceRoot)
  if (normRoot && normPath.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return normPath.slice(normRoot.length + 1)
  }
  return normPath
}

function createSvgBlobUrl(svgContent: string): string {
  const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' })
  return URL.createObjectURL(blob)
}

export function WorkspaceSlideDeckViewer({
  workspaceRoot,
  deckPath,
  onSelectPptx
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
  const label = useCallback((cn: string, en: string) => (zh ? cn : en), [zh])

  const projectDir = useMemo(() => slideDeckProjectDir(deckPath), [deckPath])
  const [slides, setSlides] = useState<SlideEntry[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [thumbnailsOpen, setThumbnailsOpen] = useState(true)
  const [notesOpen, setNotesOpen] = useState(false)
  const [notesContent, setNotesContent] = useState('')
  const [siblingPptx, setSiblingPptx] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  const cacheRef = useRef(new Map<string, { size: number; url: string }>())

  const revokeAllCached = useCallback((): void => {
    for (const item of cacheRef.current.values()) {
      URL.revokeObjectURL(item.url)
    }
    cacheRef.current.clear()
  }, [])

  useEffect(() => revokeAllCached, [revokeAllCached])

  const loadSlides = useCallback(async (background = false): Promise<void> => {
    const listDir = window.workwise?.listWorkspaceDirectory
    const readFile = window.workwise?.readWorkspaceFile
    if (!workspaceRoot || typeof listDir !== 'function' || typeof readFile !== 'function') {
      setLoading(false)
      setError(label('幻灯片预览服务暂不可用。', 'Slide deck preview service is unavailable.'))
      return
    }
    if (!background) setRefreshing(true)
    try {
      const [svgDirResult, parentDirResult] = await Promise.all([
        listDir({ workspaceRoot, path: deckPath }),
        listDir({ workspaceRoot, path: projectDir || undefined }).catch(() => ({ ok: false as const, message: '' }))
      ])

      if (parentDirResult.ok) {
        const pptxEntry = parentDirResult.entries.find(
          (entry) => entry.type === 'file' && /\.pptx$/i.test(entry.name)
        )
        setSiblingPptx(pptxEntry ? relativeFromRoot(pptxEntry.path, workspaceRoot) : null)
      }

      if (!svgDirResult.ok) {
        if (!background) setError(svgDirResult.message)
        return
      }

      const svgFiles = svgDirResult.entries
        .filter((entry) => entry.type === 'file' && /\.svg$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))

      const nextSlides: SlideEntry[] = []
      const livePaths = new Set<string>()
      for (const entry of svgFiles) {
        livePaths.add(entry.path)
        const rel = relativeFromRoot(entry.path, workspaceRoot)
        const read = await readFile({ workspaceRoot, path: rel })
        if (!read.ok) continue
        const cached = cacheRef.current.get(entry.path)
        if (cached && cached.size === read.size) {
          nextSlides.push({ name: entry.name, path: entry.path, relativePath: rel, url: cached.url, size: read.size })
          continue
        }
        if (cached) URL.revokeObjectURL(cached.url)
        const url = createSvgBlobUrl(read.content)
        cacheRef.current.set(entry.path, { size: read.size, url })
        nextSlides.push({ name: entry.name, path: entry.path, relativePath: rel, url, size: read.size })
      }

      for (const [cachedPath, cached] of cacheRef.current.entries()) {
        if (!livePaths.has(cachedPath)) {
          URL.revokeObjectURL(cached.url)
          cacheRef.current.delete(cachedPath)
        }
      }

      setError('')
      setSlides(nextSlides)
      setActiveIndex((current) => Math.min(current, Math.max(0, nextSlides.length - 1)))
    } catch (err) {
      if (!background) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [deckPath, label, projectDir, workspaceRoot])

  useEffect(() => {
    setLoading(true)
    setActiveIndex(0)
    void loadSlides(false)
    const timer = window.setInterval(() => {
      void loadSlides(true)
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [loadSlides])

  const activeSlide = slides[activeIndex] ?? null

  useEffect(() => {
    if (!notesOpen || !activeSlide || typeof window.workwise?.readWorkspaceFile !== 'function') {
      setNotesContent('')
      return
    }
    let alive = true
    const stem = activeSlide.name.replace(/\.svg$/i, '')
    const notesPath = projectDir ? `${projectDir}/notes/${stem}.md` : `notes/${stem}.md`
    void window.workwise
      .readWorkspaceFile({ workspaceRoot, path: notesPath })
      .then((res) => {
        if (!alive) return
        setNotesContent(res.ok ? res.content.trim() : '')
      })
      .catch(() => {
        if (alive) setNotesContent('')
      })
    return () => { alive = false }
  }, [activeSlide, notesOpen, projectDir, workspaceRoot])

  const goTo = useCallback((index: number): void => {
    if (slides.length === 0) return
    setActiveIndex(Math.max(0, Math.min(slides.length - 1, index)))
  }, [slides.length])

  const btnClass =
    'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-45'

  return (
    <section
      className="slide-deck-viewer ds-no-drag flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-main outline-none"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault()
          goTo(activeIndex - 1)
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault()
          goTo(activeIndex + 1)
        }
      }}
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            aria-pressed={thumbnailsOpen}
            onClick={() => setThumbnailsOpen((open) => !open)}
            title={thumbnailsOpen ? label('收起页面缩略图', 'Hide thumbnails') : label('展开页面缩略图', 'Show thumbnails')}
            aria-label={thumbnailsOpen ? label('收起页面缩略图', 'Hide thumbnails') : label('展开页面缩略图', 'Show thumbnails')}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={activeIndex <= 0}
            onClick={() => goTo(activeIndex - 1)}
            title={label('上一页', 'Previous slide')}
            aria-label={label('上一页', 'Previous slide')}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[46px] shrink-0 whitespace-nowrap text-center font-mono text-[11px] text-ds-muted">
            {slides.length > 0 ? `${activeIndex + 1} / ${slides.length}` : '—'}
          </span>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={activeIndex >= slides.length - 1}
            onClick={() => goTo(activeIndex + 1)}
            title={label('下一页', 'Next slide')}
            aria-label={label('下一页', 'Next slide')}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
          {label(`实时预览 · ${slides.length} 页`, `Live preview · ${slides.length} slides`)}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {siblingPptx && onSelectPptx ? (
            <button
              type="button"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-accent px-2.5 text-[12px] font-medium text-white transition hover:brightness-105"
              onClick={() => onSelectPptx(siblingPptx)}
            >
              <Presentation className="h-3.5 w-3.5" />
              {label('查看成品 PPTX', 'Open PPTX')}
            </button>
          ) : null}
          <button
            type="button"
            className={btnClass}
            aria-pressed={notesOpen}
            onClick={() => setNotesOpen((open) => !open)}
          >
            <FileText className="h-3.5 w-3.5" />
            {label('演讲备注', 'Notes')}
          </button>
          <button
            type="button"
            className="ds-code-sidebar-icon-button"
            disabled={refreshing}
            onClick={() => void loadSlides(false)}
            title={label('刷新页面列表', 'Refresh slides')}
            aria-label={label('刷新页面列表', 'Refresh slides')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading && slides.length === 0 ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ds-muted">
          <Loader2 className="h-4 w-4 animate-spin" />
          {label('正在加载幻灯片页面…', 'Loading slide pages…')}
        </div>
      ) : error && slides.length === 0 ? (
        <div role="alert" className="flex flex-1 items-center justify-center px-6 text-center text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : slides.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-ds-muted">
          {label('幻灯片页面生成中，完成后将自动展示。', 'Slides are being generated and will appear here automatically.')}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {thumbnailsOpen ? (
            <div
              className="slide-deck-thumbnails w-[116px] shrink-0 overflow-y-auto border-r border-ds-border-muted bg-ds-sidebar/70 p-2"
              aria-label={label('幻灯片缩略图列表', 'Slide thumbnails')}
            >
              <div className="flex flex-col gap-2">
                {slides.map((slide, index) => {
                  const selected = index === activeIndex
                  return (
                    <button
                      key={slide.path}
                      type="button"
                      onClick={() => setActiveIndex(index)}
                      className={`group flex flex-col gap-1 rounded-md border p-1 text-left transition ${
                        selected
                          ? 'border-accent bg-accent/10 shadow-xs'
                          : 'border-ds-border-muted bg-ds-card hover:border-ds-border'
                      }`}
                    >
                      <div className="relative aspect-[16/9] w-full overflow-hidden rounded-sm bg-white">
                        <img
                          src={slide.url}
                          alt={slide.name}
                          className="h-full w-full object-contain"
                          draggable={false}
                        />
                      </div>
                      <span
                        className={`px-0.5 font-mono text-[11px] ${
                          selected ? 'font-semibold text-accent' : 'text-ds-faint'
                        }`}
                      >
                        {String(index + 1).padStart(2, '0')}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ds-subtle/60">
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
              {activeSlide ? (
                <div className="flex max-h-full w-full max-w-[960px] flex-col items-center gap-2">
                  <div className="w-full overflow-hidden rounded-lg border border-ds-border bg-white shadow-md">
                    <img
                      src={activeSlide.url}
                      alt={activeSlide.name}
                      className="block h-auto max-h-[calc(100vh-240px)] w-full object-contain"
                      draggable={false}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {notesOpen ? (
              <div className="max-h-40 shrink-0 overflow-y-auto border-t border-ds-border-muted bg-ds-card px-4 py-3 text-xs leading-5 text-ds-ink">
                <div className="mb-1 text-[11px] font-semibold text-ds-muted">
                  {label(`第 ${activeIndex + 1} 页演讲备注`, `Slide ${activeIndex + 1} notes`)}
                </div>
                {notesContent ? (
                  <p className="whitespace-pre-wrap break-words text-ds-ink">{notesContent}</p>
                ) : (
                  <p className="text-ds-faint">{label('当前页暂无演讲备注。', 'No speaker notes for this slide yet.')}</p>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  )
}
