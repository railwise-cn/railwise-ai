import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Expand,
  FileImage,
  FilePlus2,
  FileText,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Pencil,
  RotateCcw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import {
  AUTHORITY_TIER_LABEL_ZH,
  type LocalKnowledgeChunk,
  type LocalKnowledgeDoc,
  type LocalKnowledgePageImageResult,
  type StandardAuthorityTier
} from '@shared/local-knowledge'
import { paletteForAuthorityTier } from './BookCoverCard'

const CITATION_DRAWER_WIDTH_KEY = 'railwise.kb.citationDrawerWidth.v1'
const DEFAULT_CITATION_DRAWER_WIDTH = 860
const MIN_CITATION_DRAWER_WIDTH = 540
const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2, 2.5] as const

const AUTHORITY_TIERS: readonly StandardAuthorityTier[] = [
  'district',
  'municipal',
  'provincial',
  'national',
  'internal'
]

const AUTHORITY_TIER_LABEL_EN: Record<StandardAuthorityTier, string> = {
  district: 'District Rule',
  municipal: 'Municipal Code',
  provincial: 'Provincial Std',
  national: 'National / Industry',
  internal: 'Internal Manual'
}

function readStoredDrawerWidth(): number {
  try {
    const raw = window.localStorage?.getItem(CITATION_DRAWER_WIDTH_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (Number.isFinite(parsed) && parsed >= MIN_CITATION_DRAWER_WIDTH && parsed <= 1600) {
      return Math.round(parsed)
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_CITATION_DRAWER_WIDTH
}

function writeStoredDrawerWidth(width: number): void {
  try {
    window.localStorage?.setItem(CITATION_DRAWER_WIDTH_KEY, String(Math.round(width)))
  } catch {
    // Ignore storage write errors
  }
}

function highlightChunkText(text: string, query: string): ReactElement | string {
  const cleaned = query.trim()
  if (!cleaned) return text
  const tokens = [
    ...new Set([
      cleaned,
      ...cleaned
        .split(/[\s,，、/]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
    ])
  ]
    .sort((a, b) => b.length - a.length)
    .slice(0, 6)
  if (tokens.length === 0) return text
  const regex = new RegExp(`(${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  const parts = text.split(regex)
  if (parts.length <= 1) return text
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            data-testid="citation-chunk-highlight"
            className="rounded bg-amber-300/60 px-0.5 font-semibold text-ds-ink dark:bg-amber-500/35 dark:text-amber-100"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </>
  )
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function CitationPageDrawer({
  doc,
  initialPage = 1,
  initialViewMode,
  highlightQuery = '',
  onClose,
  onDocUpdated,
  onDeleteDoc,
  onAsk,
  onInsertToWrite
}: {
  doc: LocalKnowledgeDoc
  initialPage?: number
  initialViewMode?: 'image' | 'text'
  highlightQuery?: string
  onClose: () => void
  onDocUpdated?: (updated: LocalKnowledgeDoc) => void
  onDeleteDoc?: (doc: LocalKnowledgeDoc) => Promise<void> | void
  onAsk?: (doc: LocalKnowledgeDoc, pageNumber: number, excerpt: string) => void
  onInsertToWrite?: (markdown: string, title: string) => void
}): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const isPdf = doc.format === 'pdf'
  const pageCount = Math.max(1, doc.pageCount)
  const clampedInitialPage = Math.max(1, Math.min(pageCount, Math.floor(initialPage || 1)))

  const [currentDoc, setCurrentDoc] = useState<LocalKnowledgeDoc>(doc)
  const [viewMode, setViewMode] = useState<'image' | 'text'>(
    initialViewMode ?? (isPdf ? 'image' : 'text')
  )
  const [pageNumber, setPageNumber] = useState<number>(clampedInitialPage)
  const [pageInput, setPageInput] = useState<string>(String(clampedInitialPage))
  const [scale, setScale] = useState<number>(1.5)
  const [showAllChunks, setShowAllChunks] = useState<boolean>(!isPdf)

  // Original page PNG state
  const [pageImage, setPageImage] = useState<LocalKnowledgePageImageResult | null>(null)
  const [imageLoading, setImageLoading] = useState<boolean>(false)

  // Extracted text chunks state
  const [chunks, setChunks] = useState<LocalKnowledgeChunk[]>([])
  const [chunksLoading, setChunksLoading] = useState<boolean>(false)

  // Inline metadata edit state
  const [editingMeta, setEditingMeta] = useState<boolean>(false)
  const [metaTier, setMetaTier] = useState<StandardAuthorityTier>(doc.authorityTier)
  const [metaRegion, setMetaRegion] = useState<string>(doc.regionTag ?? '')
  const [metaCode, setMetaCode] = useState<string>(doc.standardCode ?? '')
  const [savingMeta, setSavingMeta] = useState<boolean>(false)

  // Delete confirmation & feedback states
  const [confirmingDelete, setConfirmingDelete] = useState<boolean>(false)
  const [deleting, setDeleting] = useState<boolean>(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [insertedId, setInsertedId] = useState<string | null>(null)

  // Drawer resize state
  const [drawerWidth, setDrawerWidth] = useState<number>(() => readStoredDrawerWidth())
  const [draggingResize, setDraggingResize] = useState<boolean>(false)
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  // Native <dialog closedby="any"> lightbox state
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false)
  const lightboxRef = useRef<HTMLDialogElement>(null)

  // Sync if caller switches doc/page
  useEffect(() => {
    const nextPage = Math.max(1, Math.min(Math.max(1, doc.pageCount), Math.floor(initialPage || 1)))
    setCurrentDoc(doc)
    setPageNumber(nextPage)
    setPageInput(String(nextPage))
    setViewMode(initialViewMode ?? (doc.format === 'pdf' ? 'image' : 'text'))
    setShowAllChunks(doc.format !== 'pdf')
    setMetaTier(doc.authorityTier)
    setMetaRegion(doc.regionTag ?? '')
    setMetaCode(doc.standardCode ?? '')
    setEditingMeta(false)
    setConfirmingDelete(false)
  }, [doc, initialPage, initialViewMode])

  const computeMaxWidth = useCallback((): number => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    return Math.max(MIN_CITATION_DRAWER_WIDTH, Math.floor(vw * 0.94))
  }, [])

  const applyClampedWidth = useCallback((next: number): void => {
    const clamped = Math.max(MIN_CITATION_DRAWER_WIDTH, Math.min(computeMaxWidth(), Math.round(next)))
    setDrawerWidth(clamped)
    writeStoredDrawerWidth(clamped)
  }, [computeMaxWidth])

  useEffect(() => {
    const onResize = (): void => {
      const maxW = computeMaxWidth()
      setDrawerWidth((prev) => (prev > maxW ? maxW : prev))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [computeMaxWidth])

  // Keyboard shortcuts for drawer (Escape closes unless native lightbox handles it; arrow keys turn PDF pages)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (lightboxOpen) return
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'))
      if (event.key === 'Escape') {
        onClose()
      } else if (!typing && isPdf && event.key === 'ArrowLeft') {
        setPageNumber((p) => Math.max(1, p - 1))
      } else if (!typing && isPdf && event.key === 'ArrowRight') {
        setPageNumber((p) => Math.min(pageCount, p + 1))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [isPdf, lightboxOpen, onClose, pageCount])

  useEffect(() => {
    setPageInput(String(pageNumber))
  }, [pageNumber])

  // Load PDF page PNG when in image view
  useEffect(() => {
    if (!isPdf || viewMode !== 'image') return
    let active = true
    setImageLoading(true)
    void Promise.resolve()
      .then(() =>
        window.workwise?.getLocalKnowledgePageImage?.({
          docId: currentDoc.id,
          pageNumber,
          scale
        })
      )
      .then((res) => {
        if (!active) return
        if (res) {
          setPageImage(res)
        } else {
          setPageImage({
            ok: false,
            docId: currentDoc.id,
            pageNumber,
            pageCount,
            error: zh ? '当前运行环境不支持原页图片渲染。' : 'Page image renderer unavailable.'
          })
        }
      })
      .catch((error) => {
        if (!active) return
        setPageImage({
          ok: false,
          docId: currentDoc.id,
          pageNumber,
          pageCount,
          error: error instanceof Error ? error.message : String(error)
        })
      })
      .finally(() => {
        if (active) setImageLoading(false)
      })
    return () => {
      active = false
    }
  }, [currentDoc.id, isPdf, pageCount, pageNumber, scale, viewMode, zh])

  // Load extracted text chunks for current page (or full document)
  useEffect(() => {
    let active = true
    setChunksLoading(true)
    void Promise.resolve()
      .then(() =>
        window.workwise?.getLocalKnowledgeDocChunks?.({
          docId: currentDoc.id,
          ...(isPdf && !showAllChunks ? { pageNumber } : {}),
          limit: 80,
          offset: 0
        })
      )
      .then((res) => {
        if (!active) return
        setChunks(res?.chunks ?? [])
      })
      .catch(() => {
        if (active) setChunks([])
      })
      .finally(() => {
        if (active) setChunksLoading(false)
      })
    return () => {
      active = false
    }
  }, [currentDoc.id, isPdf, pageNumber, showAllChunks])

  // Native <dialog closedby="any"> lightbox lifecycle + progressive pointer-outside fallback
  useEffect(() => {
    const dialog = lightboxRef.current
    if (!dialog) return
    if (lightboxOpen) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [lightboxOpen])

  useEffect(() => {
    const dialog = lightboxRef.current
    if (!dialog || !lightboxOpen) return
    const onCloseEvent = (): void => {
      dialog.returnValue = ''
      setLightboxOpen(false)
    }
    dialog.addEventListener('close', onCloseEvent)

    // Progressive fallback for browsers lacking native `closedBy` support
    let removeFallback: (() => void) | undefined
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent): boolean => {
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      }
      let pressedOutside = false
      const onPointerDown = (e: PointerEvent): void => {
        pressedOutside = isOutside(e)
      }
      const onPointerUp = (e: PointerEvent): void => {
        if (pressedOutside && isOutside(e)) dialog.close()
      }
      dialog.addEventListener('pointerdown', onPointerDown)
      dialog.addEventListener('pointerup', onPointerUp)
      removeFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', onCloseEvent)
      removeFallback?.()
    }
  }, [lightboxOpen])

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragStartRef.current = { startX: event.clientX, startWidth: drawerWidth }
    setDraggingResize(true)
  }

  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current) return
    const delta = dragStartRef.current.startX - event.clientX
    applyClampedWidth(dragStartRef.current.startWidth + delta)
  }

  const handleResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStartRef.current) return
    dragStartRef.current = null
    setDraggingResize(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const isExpanded = drawerWidth >= Math.min(1120, computeMaxWidth() - 40)
  const toggleExpandWidth = (): void => {
    if (isExpanded) applyClampedWidth(Math.min(DEFAULT_CITATION_DRAWER_WIDTH, computeMaxWidth()))
    else applyClampedWidth(computeMaxWidth())
  }

  const zoomStep = (direction: -1 | 1): void => {
    const idx = ZOOM_STEPS.findIndex((z) => Math.abs(z - scale) < 0.05)
    const cur = idx >= 0 ? idx : 3
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, cur + direction))
    setScale(ZOOM_STEPS[nextIdx]!)
  }

  const commitPageInput = (): void => {
    const parsed = Number.parseInt(pageInput.trim(), 10)
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(1, Math.min(pageCount, parsed))
      setPageNumber(clamped)
      setPageInput(String(clamped))
    } else {
      setPageInput(String(pageNumber))
    }
  }

  const handleSaveMeta = async (): Promise<void> => {
    if (!window.workwise?.updateLocalKnowledgeDocMeta) return
    setSavingMeta(true)
    try {
      const updated = await window.workwise.updateLocalKnowledgeDocMeta({
        docId: currentDoc.id,
        authorityTier: metaTier,
        regionTag: metaRegion.trim() || null,
        standardCode: metaCode.trim() || null
      })
      if (updated) {
        setCurrentDoc(updated)
        onDocUpdated?.(updated)
      }
      setEditingMeta(false)
    } finally {
      setSavingMeta(false)
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!onDeleteDoc) return
    setDeleting(true)
    try {
      await onDeleteDoc(currentDoc)
      onClose()
    } finally {
      setDeleting(false)
    }
  }

  const activeExcerpt = useMemo(() => {
    const pageChunks = isPdf
      ? chunks.filter((c) => c.pageNumber === pageNumber)
      : chunks
    const list = pageChunks.length > 0 ? pageChunks : chunks
    return list
      .slice(0, 2)
      .map((c) => c.content.trim())
      .join('\n\n')
      .slice(0, 900)
  }, [chunks, isPdf, pageNumber])

  const canonicalCitation = useMemo(() => {
    const parts = [
      currentDoc.standardCode ? `${currentDoc.standardCode} ` : '',
      `《${currentDoc.title}》`,
      isPdf ? (zh ? `，第 ${pageNumber} 页` : `, p. ${pageNumber}`) : ''
    ]
    return parts.join('')
  }, [currentDoc.standardCode, currentDoc.title, isPdf, pageNumber, zh])

  const copyText = (id: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1_500)
    }).catch(() => undefined)
  }

  const triggerInsert = (id: string, markdown: string, title: string): void => {
    onInsertToWrite?.(markdown, title)
    setInsertedId(id)
    window.setTimeout(() => setInsertedId((cur) => (cur === id ? null : cur)), 1_500)
  }

  const buildPageMarkdown = (excerptOverride?: string): string => {
    const body = (excerptOverride ?? activeExcerpt).trim()
    const tierLabel = zh ? AUTHORITY_TIER_LABEL_ZH[currentDoc.authorityTier] : AUTHORITY_TIER_LABEL_EN[currentDoc.authorityTier]
    const metaLine = [
      tierLabel,
      currentDoc.regionTag,
      isPdf ? (zh ? `第 ${pageNumber} / ${pageCount} 页` : `Page ${pageNumber}/${pageCount}`) : currentDoc.format.toUpperCase()
    ]
      .filter(Boolean)
      .join(' · ')
    return `\n> **本地资料引用**：${canonicalCitation}（${metaLine}）\n\n${body ? `${body}\n` : ''}`
  }

  const palette = paletteForAuthorityTier(currentDoc.authorityTier)
  const tierLabel = zh
    ? AUTHORITY_TIER_LABEL_ZH[currentDoc.authorityTier]
    : AUTHORITY_TIER_LABEL_EN[currentDoc.authorityTier]
  const layerLabel =
    currentDoc.layer === 'local_project'
      ? (zh ? '项目库' : 'Project')
      : currentDoc.layer === 'org_pack'
        ? (zh ? '组织规范包' : 'Org Pack')
        : (zh ? '个人库' : 'Personal')

  return (
    <div
      data-testid="citation-page-drawer-overlay"
      className="ds-connector-overlay ds-no-drag fixed inset-0 z-50 bg-black/35"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={canonicalCitation}
        data-testid="citation-page-drawer"
        style={{ width: `${drawerWidth}px`, maxWidth: '95vw' }}
        className={`ds-opaque-work-surface ds-no-drag absolute inset-y-0 right-0 flex flex-col border-l border-ds-border bg-ds-card shadow-2xl ${draggingResize ? 'select-none' : ''}`}
      >
        {/* Left-edge drag resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={zh ? '拖拽调整溯源抽屉宽度' : 'Resize citation drawer width'}
          data-testid="citation-drawer-resize-handle"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          onDoubleClick={toggleExpandWidth}
          className="ds-no-drag group absolute inset-y-0 left-0 z-20 w-2 -translate-x-1 cursor-col-resize touch-none"
        >
          <div className={`mx-auto h-full w-[2px] transition-colors ${draggingResize ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60'}`} />
        </div>

        {/* Header */}
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-ds-border-muted px-6 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              aria-hidden="true"
              style={{ background: palette.coverBg }}
              className="relative flex h-14 w-11 shrink-0 overflow-hidden rounded-l-[3px] rounded-r-[7px] border border-white/20 shadow-md"
            >
              <div style={{ background: palette.spineBg }} className="h-full w-[5px] shrink-0 border-r border-white/20" />
              <div className="flex flex-1 flex-col justify-between p-1.5 text-[7.5px] font-bold leading-tight text-white/95">
                <span className="truncate font-mono uppercase">{currentDoc.format}</span>
                <span className="h-[1px] w-full bg-white/25" />
              </div>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  data-testid="citation-drawer-tier-badge"
                  className="rounded-md bg-accent/12 px-2 py-0.5 text-[11px] font-semibold text-accent"
                >
                  {tierLabel}
                </span>
                <span className="rounded-md bg-ds-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-ds-muted">
                  {layerLabel}
                </span>
                {currentDoc.standardCode ? (
                  <span className="rounded-md bg-emerald-600/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                    {currentDoc.standardCode}
                  </span>
                ) : null}
                {currentDoc.regionTag ? (
                  <span className="rounded-md bg-amber-600/12 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    {currentDoc.regionTag}
                  </span>
                ) : null}
              </div>
              <h2 className="mt-1 truncate text-[15.5px] font-semibold text-ds-ink" title={currentDoc.title}>
                {currentDoc.title}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-ds-muted">
                <span>{currentDoc.format.toUpperCase()}</span>
                <span>·</span>
                <span>{isPdf ? (zh ? `共 ${pageCount} 页` : `${pageCount} pages`) : `${currentDoc.chunkCount} ${zh ? '个切片' : 'chunks'}`}</span>
                <span>·</span>
                <span>{formatFileSize(currentDoc.fileSize)}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="citation-drawer-edit-meta-btn"
              onClick={() => setEditingMeta((v) => !v)}
              title={zh ? '修改规范层级与地区标签' : 'Edit authority tier & region'}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-medium transition ${
                editingMeta
                  ? 'border-accent/50 bg-accent/10 text-accent'
                  : 'border-ds-border bg-ds-main text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
              }`}
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
              <span>{zh ? '层级/地区' : 'Tier'}</span>
            </button>
            <button
              type="button"
              data-testid="citation-drawer-expand-btn"
              onClick={toggleExpandWidth}
              title={isExpanded ? (zh ? '还原阅读宽度' : 'Restore width') : (zh ? '宽屏阅读' : 'Widescreen')}
              aria-label={isExpanded ? (zh ? '还原阅读宽度' : 'Restore width') : (zh ? '宽屏阅读' : 'Widescreen')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {isExpanded ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
            <button
              ref={closeRef}
              type="button"
              data-testid="citation-page-drawer-close"
              onClick={onClose}
              aria-label={zh ? '关闭溯源阅读器' : 'Close citation drawer'}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Optional inline authority/region editor */}
        {editingMeta ? (
          <div
            data-testid="citation-drawer-meta-editor"
            className="flex shrink-0 flex-wrap items-end gap-2.5 border-b border-ds-border-muted bg-ds-subtle/60 px-6 py-3"
          >
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ds-muted">
              <span>{zh ? '规范效力层级（区县 > 市 > 省 > 国标 > 内部）' : 'Authority Tier'}</span>
              <select
                data-testid="citation-meta-tier-select"
                value={metaTier}
                onChange={(e) => setMetaTier(e.target.value as StandardAuthorityTier)}
                className="h-8 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
              >
                {AUTHORITY_TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {zh ? AUTHORITY_TIER_LABEL_ZH[tier] : AUTHORITY_TIER_LABEL_EN[tier]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-[140px] flex-1 flex-col gap-1 text-[11px] font-medium text-ds-muted">
              <span>{zh ? '适用地区（如 宁波市鄞州区）' : 'Region Tag'}</span>
              <input
                type="text"
                data-testid="citation-meta-region-input"
                value={metaRegion}
                onChange={(e) => setMetaRegion(e.target.value)}
                placeholder={zh ? '例如：宁波市鄞州区 / 上海市' : 'e.g. Shanghai'}
                className="h-8 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <label className="flex min-w-[140px] flex-1 flex-col gap-1 text-[11px] font-medium text-ds-muted">
              <span>{zh ? '规范编号（可选）' : 'Standard Code'}</span>
              <input
                type="text"
                data-testid="citation-meta-code-input"
                value={metaCode}
                onChange={(e) => setMetaCode(e.target.value)}
                placeholder={zh ? '例如：DG/TJ 08-61-2018' : 'e.g. GB 50911-2013'}
                className="h-8 rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="citation-meta-save-btn"
                disabled={savingMeta}
                onClick={() => void handleSaveMeta()}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
              >
                {savingMeta ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                <span>{zh ? '保存' : 'Save'}</span>
              </button>
              <button
                type="button"
                onClick={() => setEditingMeta(false)}
                className="inline-flex h-8 items-center rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
              >
                {zh ? '取消' : 'Cancel'}
              </button>
            </div>
          </div>
        ) : null}

        {/* Primary Action & View-Mode Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-main/70 px-6 py-2.5">
          {/* Dual View Toggle */}
          <div
            role="tablist"
            aria-label={zh ? '原文视图切换' : 'View mode'}
            className="flex h-8 items-center gap-0.5 rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5"
          >
            {isPdf ? (
              <button
                type="button"
                role="tab"
                data-testid="citation-mode-image"
                aria-selected={viewMode === 'image'}
                onClick={() => setViewMode('image')}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition ${
                  viewMode === 'image' ? 'bg-ds-card text-ds-ink shadow-xs' : 'text-ds-muted hover:text-ds-ink'
                }`}
              >
                <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{zh ? '原页视图 (PNG)' : 'Original Page'}</span>
              </button>
            ) : null}
            <button
              type="button"
              role="tab"
              data-testid="citation-mode-text"
              aria-selected={viewMode === 'text'}
              onClick={() => setViewMode('text')}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition ${
                viewMode === 'text' ? 'bg-ds-card text-ds-ink shadow-xs' : 'text-ds-muted hover:text-ds-ink'
              }`}
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{zh ? '文本切片视图' : 'Text Chunks'}</span>
            </button>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {onAsk ? (
              <button
                type="button"
                data-testid="citation-drawer-ask-btn"
                onClick={() => onAsk(currentDoc, pageNumber, activeExcerpt)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:brightness-105"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{zh ? '侧栏提问' : 'Ask Q&A'}</span>
              </button>
            ) : null}
            {onInsertToWrite ? (
              <button
                type="button"
                data-testid="citation-drawer-insert-btn"
                onClick={() => triggerInsert('page', buildPageMarkdown(), currentDoc.title)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
              >
                {insertedId === 'page' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <FilePlus2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                )}
                <span>{insertedId === 'page' ? (zh ? '已插入' : 'Inserted') : (zh ? '插入写作文档' : 'Insert to Write')}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="citation-drawer-copy-btn"
              onClick={() => copyText('cite', canonicalCitation)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              {copiedId === 'cite' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedId === 'cite' ? (zh ? '已复制' : 'Copied') : (zh ? '复制引用' : 'Copy citation')}</span>
            </button>

            {onDeleteDoc ? (
              confirmingDelete ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="citation-drawer-confirm-delete-btn"
                    disabled={deleting}
                    onClick={() => void handleConfirmDelete()}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-red-600 px-2.5 text-[12px] font-medium text-white transition hover:bg-red-700 disabled:opacity-50"
                  >
                    {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    <span>{zh ? '确认移出库' : 'Confirm remove'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(false)}
                    className="inline-flex h-8 items-center rounded-lg border border-ds-border bg-ds-card px-2 text-[12px] text-ds-muted hover:bg-ds-hover"
                  >
                    {zh ? '取消' : 'Cancel'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="citation-drawer-delete-btn"
                  onClick={() => setConfirmingDelete(true)}
                  title={zh ? '从本地知识库移除（不删除原文件）' : 'Remove from local KB (keeps original file)'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-ds-border bg-ds-card text-ds-muted transition hover:border-red-300 hover:bg-red-50 hover:text-red-600 dark:hover:border-red-500/40 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                  aria-label={zh ? '移出知识库' : 'Remove from KB'}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )
            ) : null}
          </div>
        </div>

        {/* PDF Page & Zoom Sub-Toolbar */}
        {isPdf ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-card px-6 py-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="citation-prev-page-btn"
                disabled={pageNumber <= 1}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                aria-label={zh ? '上一页' : 'Previous page'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-main text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <form
                className="flex items-center gap-1 text-[12px] text-ds-muted"
                onSubmit={(e) => {
                  e.preventDefault()
                  commitPageInput()
                }}
              >
                <span>{zh ? '第' : 'Page'}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  data-testid="citation-page-input"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={commitPageInput}
                  aria-label={zh ? '页码' : 'Page number'}
                  className="h-7 w-12 rounded-md border border-ds-border bg-ds-main text-center font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
                />
                <span>{zh ? `/ ${pageCount} 页` : `of ${pageCount}`}</span>
              </form>
              <button
                type="button"
                data-testid="citation-next-page-btn"
                disabled={pageNumber >= pageCount}
                onClick={() => setPageNumber((p) => Math.min(pageCount, p + 1))}
                aria-label={zh ? '下一页' : 'Next page'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-main text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {viewMode === 'image' ? (
              <div className="flex items-center gap-1.5">
                {pageImage?.ok ? (
                  <span className="hidden rounded bg-ds-subtle px-1.5 py-0.5 text-[10.5px] text-ds-muted sm:inline-block">
                    {pageImage.cached ? (zh ? '本地缓存命中' : 'Cached') : (zh ? '高清实时渲染' : 'Rendered')}
                  </span>
                ) : null}
                <button
                  type="button"
                  data-testid="citation-zoom-out-btn"
                  disabled={scale <= ZOOM_STEPS[0]}
                  onClick={() => zoomStep(-1)}
                  aria-label={zh ? '缩小' : 'Zoom out'}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-main text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                >
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <span data-testid="citation-zoom-label" className="min-w-[44px] text-center font-mono text-[11.5px] text-ds-muted">
                  {Math.round((scale / 1.5) * 100)}%
                </span>
                <button
                  type="button"
                  data-testid="citation-zoom-in-btn"
                  disabled={scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                  onClick={() => zoomStep(1)}
                  aria-label={zh ? '放大' : 'Zoom in'}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-main text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
                >
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setScale(1.5)}
                  title={zh ? '重置缩放' : 'Reset zoom'}
                  aria-label={zh ? '重置缩放' : 'Reset zoom'}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-main text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                </button>
                {pageImage?.ok && pageImage.dataUrl ? (
                  <button
                    type="button"
                    data-testid="citation-open-lightbox-btn"
                    onClick={() => setLightboxOpen(true)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                  >
                    <Expand className="h-3 w-3" aria-hidden="true" />
                    <span>{zh ? '全屏放大' : 'Lightbox'}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="citation-chunks-scope-toggle"
                  onClick={() => setShowAllChunks((v) => !v)}
                  className="inline-flex h-7 items-center rounded-md border border-ds-border bg-ds-main px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                >
                  {showAllChunks
                    ? (zh ? `切换到仅看第 ${pageNumber} 页` : `Filter to Page ${pageNumber}`)
                    : (zh ? '展开全文切片' : 'Show all pages')}
                </button>
              </div>
            )}
          </div>
        ) : null}

        {/* Main Scroll Body */}
        <div
          data-testid="citation-drawer-body"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-ds-main/60 px-6 py-5 [scrollbar-gutter:stable]"
        >
          {viewMode === 'image' && isPdf ? (
            <div className="flex flex-col items-center gap-4">
              {imageLoading ? (
                <div
                  data-testid="citation-page-image-loading"
                  className="flex h-[520px] w-full max-w-[680px] flex-col items-center justify-center gap-2.5 rounded-xl border border-ds-border-muted bg-ds-card text-[13px] text-ds-muted"
                >
                  <Loader2 className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
                  <span>{zh ? `正在渲染第 ${pageNumber} 页高清原图…` : `Rendering page ${pageNumber}…`}</span>
                </div>
              ) : pageImage?.ok && pageImage.dataUrl ? (
                <figure className="flex w-full flex-col items-center gap-2">
                  <button
                    type="button"
                    data-testid="citation-page-image-trigger"
                    onClick={() => setLightboxOpen(true)}
                    title={zh ? '点击全屏查看高清原页' : 'Click to inspect fullscreen'}
                    className="group relative max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-ds-border bg-white shadow-lg transition hover:border-accent/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <img
                      src={pageImage.dataUrl}
                      alt={zh ? `${currentDoc.title} 第 ${pageNumber} 页原图` : `${currentDoc.title} page ${pageNumber}`}
                      data-testid="citation-page-png"
                      className="block h-auto max-w-full select-none"
                    />
                  </button>
                  <figcaption className="text-[11.5px] text-ds-faint">
                    {zh
                      ? `第 ${pageNumber} / ${pageCount} 页 · ${pageImage.width ?? ''}×${pageImage.height ?? ''} px · 点击图片全屏查图核表`
                      : `Page ${pageNumber}/${pageCount} · Click image for fullscreen lightbox`}
                  </figcaption>
                </figure>
              ) : (
                <div
                  data-testid="citation-page-image-error"
                  className="flex w-full max-w-[620px] flex-col items-center gap-3 rounded-xl border border-amber-300/70 bg-amber-50/70 px-6 py-8 text-center text-[13px] text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
                >
                  <p>{pageImage?.error || (zh ? '无法渲染该页原图。' : 'Unable to render original page image.')}</p>
                  <button
                    type="button"
                    onClick={() => setViewMode('text')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:brightness-105"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{zh ? '切换到文本切片视图查阅正文' : 'Switch to Text Chunks'}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div data-testid="citation-text-chunks-view" className="mx-auto flex max-w-[780px] flex-col gap-3">
              {currentDoc.warnings.length > 0 ? (
                <div className="rounded-xl border border-amber-300/60 bg-amber-50/70 px-3.5 py-2 text-[12px] text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-200">
                  {currentDoc.warnings.join(' ')}
                </div>
              ) : null}

              {chunksLoading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-ds-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
                  <span>{zh ? '正在加载索引文本切片…' : 'Loading text chunks…'}</span>
                </div>
              ) : chunks.length === 0 ? (
                <div className="rounded-xl border border-ds-border-muted bg-ds-card px-5 py-8 text-center text-[13px] text-ds-muted">
                  {zh ? '当前页未提取到文本切片（可能为纯图/扫描页），请切换至「原页视图 (PNG)」直接核对图件与表格。' : 'No extracted text chunks on this page; switch to Original Page view.'}
                </div>
              ) : (
                chunks.map((chunk) => (
                  <article
                    key={chunk.id}
                    data-testid={`citation-chunk-${chunk.chunkIndex}`}
                    className="rounded-xl border border-ds-border-muted bg-ds-card p-4 shadow-2xs"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted/70 pb-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ds-muted">
                        {chunk.pageNumber ? (
                          <span className="rounded bg-accent/12 px-1.5 py-0.5 font-mono font-semibold text-accent">
                            {zh ? `第 ${chunk.pageNumber} 页` : `P.${chunk.pageNumber}`}
                          </span>
                        ) : null}
                        {(() => {
                          const pageLabel = chunk.pageNumber ? `第 ${chunk.pageNumber} 页` : ''
                          const filteredHeadings = chunk.headingPath.filter(
                            (h) => h.trim() && h.trim() !== pageLabel
                          )
                          return filteredHeadings.length > 0 ? (
                            <span className="truncate font-medium text-ds-ink">
                              {filteredHeadings.join(' / ')}
                            </span>
                          ) : (
                            <span>{zh ? `切片 #${chunk.chunkIndex + 1}` : `Chunk #${chunk.chunkIndex + 1}`}</span>
                          )
                        })()}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => copyText(chunk.id, chunk.content)}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-[11px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                        >
                          {copiedId === chunk.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedId === chunk.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
                        </button>
                        {onInsertToWrite ? (
                          <button
                            type="button"
                            onClick={() => triggerInsert(chunk.id, buildPageMarkdown(chunk.content), currentDoc.title)}
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-[11px] text-ds-ink transition hover:bg-ds-hover"
                          >
                            {insertedId === chunk.id ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <FilePlus2 className="h-3 w-3 text-accent" />
                            )}
                            <span>{insertedId === chunk.id ? (zh ? '已插入' : 'Inserted') : (zh ? '插入写作' : 'Insert')}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <p className="whitespace-pre-wrap text-[13px] leading-[1.7] text-ds-ink">
                      {highlightChunkText(chunk.content, highlightQuery)}
                    </p>
                  </article>
                ))
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Native <dialog closedby="any"> Fullscreen Original-Page Lightbox (Modern Web Guidance) */}
      <dialog
        ref={lightboxRef}
        data-testid="citation-lightbox-dialog"
        aria-labelledby="citation-lightbox-title"
        {...({ closedby: 'any' } as Record<string, string>)}
        className="kb-lightbox-dialog m-auto max-h-[94vh] max-w-[94vw] overflow-hidden rounded-2xl border border-white/15 bg-slate-950 p-0 text-white shadow-2xl"
      >
        <div className="flex max-h-[94vh] flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-white/12 px-4 py-2.5">
            <h1 id="citation-lightbox-title" className="truncate text-[13px] font-semibold text-white">
              {currentDoc.title} · {zh ? `第 ${pageNumber} / ${pageCount} 页` : `Page ${pageNumber}/${pageCount}`}
            </h1>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={pageNumber <= 1}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                aria-label={zh ? '上一页' : 'Previous page'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={pageNumber >= pageCount}
                onClick={() => setPageNumber((p) => Math.min(pageCount, p + 1))}
                aria-label={zh ? '下一页' : 'Next page'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={scale <= ZOOM_STEPS[0]}
                onClick={() => zoomStep(-1)}
                aria-label={zh ? '缩小' : 'Zoom out'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-35"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                onClick={() => zoomStep(1)}
                aria-label={zh ? '放大' : 'Zoom in'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-35"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <form method="dialog">
                <button
                  type="submit"
                  data-testid="citation-lightbox-close-btn"
                  aria-label={zh ? '关闭全屏原图' : 'Close fullscreen preview'}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/20 bg-white/10 text-white hover:bg-white/20"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-4 text-center">
            {pageImage?.ok && pageImage.dataUrl ? (
              <img
                src={pageImage.dataUrl}
                alt={zh ? `${currentDoc.title} 第 ${pageNumber} 页全屏原图` : `${currentDoc.title} page ${pageNumber} fullscreen`}
                className="mx-auto block h-auto max-w-none rounded bg-white shadow-xl"
              />
            ) : null}
          </div>
        </div>
      </dialog>
    </div>
  )
}
