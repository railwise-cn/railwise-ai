import type { WorkspacePreviewResultV1 } from '@shared/agent-workbench'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Lock, Minus, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import { harden } from 'rehype-harden'
import remarkGfm from 'remark-gfm'
import type { PluggableList } from 'unified'
import { GlobalWorkerOptions, PasswordResponses, TextLayer, getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const SAFE_RASTER_DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i

function blockUnsafeDataImages() {
  return (tree: unknown) => {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return
      const el = node as { type?: string; tagName?: string; properties?: Record<string, unknown>; children?: unknown[] }
      if (el.type === 'element' && el.tagName === 'img' && typeof el.properties?.src === 'string') {
        const src = el.properties.src.trim()
        if (src.startsWith('data:') && !SAFE_RASTER_DATA_IMAGE.test(src)) {
          delete el.properties.src
        }
      }
      if (Array.isArray(el.children)) {
        for (const child of el.children) walk(child)
      }
    }
    walk(tree)
  }
}

const markdownRehypePlugins = [
  blockUnsafeDataImages,
  [harden, {
    defaultOrigin: 'https://workwise.local',
    allowedLinkPrefixes: ['https://', 'http://'],
    allowedImagePrefixes: [],
    allowDataImages: true
  }]
] as unknown as PluggableList

export function WorkspaceRichPreview({ result, onRequestAccuratePdf }: {
  result: WorkspacePreviewResultV1
  onRequestAccuratePdf?: () => void
}): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
  if (result.kind === 'image') {
    return <div className="flex h-full items-center justify-center overflow-auto p-4"><img src={result.dataUrl} alt="" className="max-h-full max-w-full object-contain" /></div>
  }
  if (result.kind === 'svg') {
    return <div className="h-full overflow-auto p-4 [&>svg]:mx-auto [&>svg]:max-h-full [&>svg]:max-w-full" dangerouslySetInnerHTML={{ __html: result.sanitizedSvg }} />
  }
  if (result.kind === 'markdown') return <MarkdownPreview source={result.source} />
  if (result.kind === 'office') {
    const isDocx = result.format === 'docx'
    return (
      <div className={`h-full overflow-auto ${isDocx ? 'bg-ds-subtle/70 p-4 sm:p-6' : 'px-6 py-5'}`}>
        <div className={isDocx ? 'mx-auto max-w-[760px] rounded-xl border border-ds-border bg-ds-card px-7 py-6 shadow-sm' : ''}>
          <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-ds-border-muted pb-3 text-[11px] text-ds-muted">
            <span className="rounded bg-accent/10 px-2 py-0.5 font-semibold uppercase text-accent">{result.format}</span>
            {result.pageCount ? <span>{zh ? `${result.pageCount} 页` : `${result.pageCount} pages`}</span> : null}
            {result.sheetNames?.length ? <span>{zh ? `${result.sheetNames.length} 个工作表` : `${result.sheetNames.length} sheets`}</span> : null}
          </div>
          {result.warnings.map((warning) => <div key={warning} className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{warning}</div>)}
          <MarkdownBody source={result.markdown} />
        </div>
      </div>
    )
  }
  if (result.kind === 'pdf') return <PdfJsPreview result={result} onRequestAccuratePdf={onRequestAccuratePdf} />
  return <div className="flex h-full items-center justify-center px-6 text-center text-[12px] leading-6 text-ds-muted">{result.message}</div>
}

function MarkdownPreview({ source }: { source: string }): ReactElement {
  return <div className="h-full overflow-auto px-6 py-5"><MarkdownBody source={source} /></div>
}

function safeMarkdownUrlTransform(url: string, key: string): string {
  const trimmed = url.trim()
  if (key === 'src' && SAFE_RASTER_DATA_IMAGE.test(trimmed)) return trimmed
  return defaultUrlTransform(url)
}

function MarkdownBody({ source }: { source: string }): ReactElement {
  return (
    <div className="prose prose-sm max-w-none text-ds-ink dark:prose-invert">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={markdownRehypePlugins}
        urlTransform={safeMarkdownUrlTransform}
      >{source}</ReactMarkdown>
    </div>
  )
}

async function decodeDataUrlBytes(dataUrl: string): Promise<Uint8Array> {
  try {
    const res = await fetch(dataUrl)
    return new Uint8Array(await res.arrayBuffer())
  } catch {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
    const binary = atob(base64)
    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  }
}

function applyPdfTextLayerHighlights(container: HTMLElement, rawQuery: string): void {
  const normalized = rawQuery.trim().toLowerCase()
  const spans = container.querySelectorAll<HTMLElement>('span')
  for (const span of spans) {
    if (!normalized) {
      span.style.backgroundColor = ''
      span.style.borderRadius = ''
      span.removeAttribute('data-pdf-match')
      continue
    }
    const text = (span.textContent ?? '').toLowerCase()
    if (text && text.includes(normalized)) {
      span.style.backgroundColor = 'rgba(250, 204, 21, 0.45)'
      span.style.borderRadius = '2px'
      span.setAttribute('data-pdf-match', 'true')
    } else {
      span.style.backgroundColor = ''
      span.style.borderRadius = ''
      span.removeAttribute('data-pdf-match')
    }
  }
}

function PdfJsPreview({ result, onRequestAccuratePdf }: {
  result: Extract<WorkspacePreviewResultV1, { kind: 'pdf' }>
  onRequestAccuratePdf?: () => void
}): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const documentRef = useRef<PDFDocumentProxy | null>(null)
  const queryRef = useRef('')
  const [pageNumber, setPageNumber] = useState(1)
  const [totalPages, setTotalPages] = useState(result.pageCount)
  const [scale, setScale] = useState(1.15)
  const [query, setQuery] = useState('')
  const [matchCursor, setMatchCursor] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(Boolean(result.dataUrl))
  const [needsPassword, setNeedsPassword] = useState(Boolean(result.passwordProtected))
  const [passwordDraft, setPasswordDraft] = useState('')
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>(undefined)
  const [passwordError, setPasswordError] = useState('')
  const [extractedPageTexts, setExtractedPageTexts] = useState<Array<{ page: number; text: string }>>([])

  useEffect(() => {
    setPageNumber(1)
    setTotalPages(result.pageCount)
    setMatchCursor(0)
    setError('')
    setNeedsPassword(Boolean(result.passwordProtected))
    setPasswordDraft('')
    setSubmittedPassword(undefined)
    setPasswordError('')
    setExtractedPageTexts([])
  }, [result.dataUrl, result.pageCount, result.passwordProtected])

  const effectivePageTexts = result.pageTexts.length > 0 ? result.pageTexts : extractedPageTexts

  const matchingPages = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return []
    return effectivePageTexts.filter((page) => page.text.toLowerCase().includes(normalized)).map((page) => page.page)
  }, [query, effectivePageTexts])

  useEffect(() => {
    setMatchCursor(0)
  }, [query])

  const effectivePageCount = Math.max(totalPages, result.pageCount)
  const referencePages = useMemo(
    () => [...new Set(result.document?.references.map((reference) => reference.page) ?? [])]
      .filter((page) => page >= 1 && page <= effectivePageCount)
      .slice(0, 12),
    [result.document?.references, effectivePageCount]
  )
  const headingPages = useMemo(
    () => (result.document?.headings ?? [])
      .filter((heading): heading is typeof heading & { page: number } => (
        typeof heading.page === 'number' && heading.page >= 1 && heading.page <= effectivePageCount
      ))
      .slice(0, 24),
    [result.document?.headings, effectivePageCount]
  )
  const switchReasons = [...new Set([
    ...(result.document?.route.switchReason ?? []),
    ...(result.retryReasons ?? []),
    ...(result.document?.quality.reasons ?? [])
  ])]

  useEffect(() => {
    if (!result.dataUrl) return
    if (result.passwordProtected && submittedPassword === undefined) {
      setLoading(false)
      setNeedsPassword(true)
      return
    }
    let cancelled = false
    let activeTask: ReturnType<typeof getDocument> | null = null
    setLoading(true)
    setError('')
    void decodeDataUrlBytes(result.dataUrl).then((bytes) => {
      if (cancelled) return undefined
      const task = getDocument({
        data: bytes,
        ...(submittedPassword !== undefined ? { password: submittedPassword } : {}),
        useWasm: false,
        maxImageSize: 20_000_000
      })
      activeTask = task
      return task.promise.then((document) => {
        if (cancelled) return undefined
        documentRef.current = document
        setTotalPages(document.numPages)
        setNeedsPassword(false)
        setPasswordError('')
        setLoading(false)
        // Extract page text lazily after unlocking encrypted PDFs so search works.
        if (result.pageTexts.length === 0 && document.numPages > 0) {
          void (async () => {
            const pages: Array<{ page: number; text: string }> = []
            const maxPages = Math.min(document.numPages, 200)
            for (let p = 1; p <= maxPages; p += 1) {
              if (cancelled) return
              try {
                const page = await document.getPage(p)
                const content = await page.getTextContent()
                const text = content.items
                  .map((item) => ('str' in item && typeof item.str === 'string' ? item.str : ''))
                  .join(' ')
                pages.push({ page: p, text })
                page.cleanup()
              } catch {
                // Skip unreadable page
              }
            }
            if (!cancelled) setExtractedPageTexts(pages)
          })()
        }
        return undefined
      })
    }).catch((reason) => {
      if (cancelled) return
      const err = reason as { name?: string; code?: number; message?: string } | null
      if (err?.name === 'PasswordException') {
        setNeedsPassword(true)
        setPasswordError(
          err.code === PasswordResponses.INCORRECT_PASSWORD
            ? (zh ? '密码不正确，请重新输入。' : 'Incorrect password. Please try again.')
            : ''
        )
        setLoading(false)
        return
      }
      setError(reason instanceof Error ? reason.message : String(reason))
      setLoading(false)
    })
    return () => {
      cancelled = true
      documentRef.current = null
      if (activeTask) void activeTask.destroy()
    }
  }, [result.dataUrl, result.pageTexts.length, result.passwordProtected, submittedPassword, zh])

  useEffect(() => {
    const document = documentRef.current
    const canvas = canvasRef.current
    if (!document || !canvas || loading || needsPassword) return
    let cancelled = false
    let cancelRender: (() => void) | undefined
    let cancelTextLayer: (() => void) | undefined
    void document.getPage(pageNumber).then(async (page) => {
      if (cancelled) return
      const viewport = page.getViewport({ scale })
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) throw new Error('Canvas is unavailable.')
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3)
      canvas.width = Math.ceil(viewport.width * dpr)
      canvas.height = Math.ceil(viewport.height * dpr)
      canvas.style.width = `${Math.ceil(viewport.width)}px`
      canvas.style.height = `${Math.ceil(viewport.height)}px`
      const renderTask = page.render({
        canvas,
        canvasContext: context,
        viewport,
        ...(dpr !== 1 ? { transform: [dpr, 0, 0, dpr, 0, 0] } : {})
      })
      cancelRender = () => renderTask.cancel()
      await renderTask.promise
      if (cancelled) {
        page.cleanup()
        return
      }
      const textContainer = textLayerRef.current
      if (textContainer) {
        textContainer.innerHTML = ''
        textContainer.style.width = `${Math.ceil(viewport.width)}px`
        textContainer.style.height = `${Math.ceil(viewport.height)}px`
        textContainer.style.setProperty('--scale-factor', String(scale))
        try {
          const textContent = await page.getTextContent()
          if (!cancelled && textLayerRef.current === textContainer) {
            const layer = new TextLayer({
              textContentSource: textContent,
              container: textContainer,
              viewport
            })
            cancelTextLayer = () => layer.cancel()
            await layer.render()
            applyPdfTextLayerHighlights(textContainer, queryRef.current)
          }
        } catch {
          // Canvas preview remains usable even if text layer rendering is cancelled.
        }
      }
      page.cleanup()
    }).catch((reason) => {
      if (!cancelled && reason?.name !== 'RenderingCancelledException') {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    })
    return () => {
      cancelled = true
      cancelRender?.()
      cancelTextLayer?.()
    }
  }, [loading, needsPassword, pageNumber, scale])

  useEffect(() => {
    queryRef.current = query
    if (textLayerRef.current) {
      applyPdfTextLayerHighlights(textLayerRef.current, query)
    }
  }, [query])

  const jumpToMatch = (direction: 1 | -1): void => {
    if (matchingPages.length === 0) return
    const nextIdx = (matchCursor + direction + matchingPages.length) % matchingPages.length
    setMatchCursor(nextIdx)
    setPageNumber(matchingPages[nextIdx]!)
  }

  const search = (reverse = false): void => {
    if (matchingPages.length === 0) return
    if (!matchingPages.includes(pageNumber)) {
      setMatchCursor(0)
      setPageNumber(matchingPages[0]!)
      return
    }
    jumpToMatch(reverse ? -1 : 1)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px] text-ds-muted">
        <button type="button" className="ds-code-sidebar-icon-button" disabled={pageNumber <= 1} onClick={() => setPageNumber((page) => Math.max(1, page - 1))}><ChevronLeft className="h-3.5 w-3.5" /></button>
        <span className="shrink-0 whitespace-nowrap font-mono text-[11px]">{effectivePageCount > 0 ? `${pageNumber} / ${effectivePageCount}` : '0 / 0'}</span>
        <button type="button" className="ds-code-sidebar-icon-button" disabled={pageNumber >= effectivePageCount} onClick={() => setPageNumber((page) => Math.min(effectivePageCount, page + 1))}><ChevronRight className="h-3.5 w-3.5" /></button>
        <button type="button" className="ds-code-sidebar-icon-button" onClick={() => setScale((value) => Math.max(0.6, value - 0.15))}><Minus className="h-3.5 w-3.5" /></button>
        <span className="shrink-0 whitespace-nowrap font-mono text-[11px]">{Math.round(scale * 100)}%</span>
        <button type="button" className="ds-code-sidebar-icon-button" onClick={() => setScale((value) => Math.min(2.5, value + 0.15))}><Plus className="h-3.5 w-3.5" /></button>
        <div className="ml-auto flex h-7 max-w-full min-w-[120px] flex-1 items-center gap-1 rounded-md border border-ds-border bg-ds-card px-2 text-[12px]">
          <Search className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
          <input
            className="min-w-0 flex-1 bg-transparent px-1 text-ds-ink outline-none placeholder:text-ds-faint"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') search(event.shiftKey) }}
            placeholder={zh ? '搜索 PDF' : 'Search PDF'}
          />
          {query ? (
            <>
              <span className="shrink-0 text-[11px] tabular-nums">{matchingPages.length > 0 ? `${Math.min(matchCursor + 1, matchingPages.length)}/${matchingPages.length}` : '0'}</span>
              {matchingPages.length > 1 ? (
                <>
                  <button type="button" className="rounded p-0.5 hover:bg-ds-hover" aria-label={zh ? '上一匹配页' : 'Previous match'} onClick={() => jumpToMatch(-1)}><ChevronUp className="h-3 w-3" /></button>
                  <button type="button" className="rounded p-0.5 hover:bg-ds-hover" aria-label={zh ? '下一匹配页' : 'Next match'} onClick={() => jumpToMatch(1)}><ChevronDown className="h-3 w-3" /></button>
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[11.5px] text-ds-muted">
        {result.document ? <>
          <span>{zh ? '当前引擎：' : 'Engine: '}{result.document.engine} {result.document.engineVersion}</span>
          <span>{zh ? '质量：' : 'Quality: '}{result.document.quality.status}</span>
          <span>{zh ? '解析模式：' : 'Mode: '}{documentParsingModeLabel(result.document.route.requestedMode, zh)}</span>
          {result.document.route.fallbackFrom ? <span>{zh ? '降级来源：' : 'Fallback from: '}{result.document.route.fallbackFrom}</span> : null}
          {headingPages.length > 0 ? (
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              {zh ? '标题页：' : 'Headings: '}
              {headingPages.map((heading, index) => (
                <button
                  key={`${heading.page}:${heading.text}:${index}`}
                  type="button"
                  onClick={() => setPageNumber(heading.page)}
                  className="h-6 max-w-[220px] shrink-0 truncate whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-left text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
                  title={zh ? `转到第 ${heading.page} 页：${heading.text}` : `Go to page ${heading.page}: ${heading.text}`}
                >
                  {heading.text} · {heading.page}
                </button>
              ))}
            </span>
          ) : null}
          {referencePages.length > 0 ? <span className="flex flex-wrap items-center gap-1">{zh ? '引用页：' : 'References: '}{referencePages.map((page) => <button key={page} type="button" onClick={() => setPageNumber(page)} className="h-6 shrink-0 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] text-ds-ink transition hover:bg-ds-hover" title={zh ? `转到第 ${page} 页` : `Go to page ${page}`}>{page}</button>)}</span> : null}
        </> : result.documentError ? (
          <span className="text-red-600 dark:text-red-300">
            {zh ? '解析失败' : 'Parse failed'} [{result.documentError.code}]: {result.documentError.message}
          </span>
        ) : <span>{zh ? '解析元数据暂不可用，仍可使用 PDF 阅读和搜索。' : 'Parsing metadata unavailable; PDF reading and search remain usable.'}</span>}
        {switchReasons.length > 0 ? (
          <span>{zh ? '切换原因：' : 'Reasons: '}{switchReasons.map((r) => documentQualityReasonLabel(r, zh)).join(zh ? '、' : ', ')}</span>
        ) : null}
        {onRequestAccuratePdf && (!result.document || result.document.route.requestedMode !== 'accurate') ? (
          <button type="button" className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover" onClick={onRequestAccuratePdf}>
            <RefreshCw className="h-3 w-3" /> {zh ? '使用高精度解析' : 'Use high-accuracy parse'}
          </button>
        ) : null}
      </div>
      {result.warnings.map((warning) => <div key={warning} className="shrink-0 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{warning}</div>)}
      <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-4 dark:bg-slate-950">
        {!result.dataUrl ? <div className="py-12 text-center text-[12px] text-ds-muted">{zh ? 'PDF 超过内嵌预览上限，请使用顶部“打开”按钮在系统阅读器中查看。' : 'PDF exceeds inline preview limit. Use Open in the top bar to view externally.'}</div> : needsPassword ? (
          <form
            className="mx-auto mt-10 max-w-sm rounded-xl border border-ds-border bg-ds-card p-5 text-[12px] shadow-sm"
            onSubmit={(event) => {
              event.preventDefault()
              setSubmittedPassword(passwordDraft)
            }}
          >
            <div className="flex items-center gap-2 font-semibold text-ds-ink">
              <Lock className="h-4 w-4 text-accent" />
              <span>{zh ? '此 PDF 受密码保护' : 'This PDF is password protected'}</span>
            </div>
            <p className="mt-1.5 text-ds-muted">{zh ? '输入打开密码后即可在应用内解锁并复制文本内容。' : 'Enter the password to unlock and search this PDF in-app.'}</p>
            <div className="mt-3 flex gap-2">
              <input
                type="password"
                aria-label={zh ? 'PDF 密码' : 'PDF password'}
                value={passwordDraft}
                onChange={(event) => setPasswordDraft(event.target.value)}
                placeholder={zh ? '请输入 PDF 密码' : 'Enter PDF password'}
                className="min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 text-ds-ink outline-none focus:border-accent"
              />
              <button
                type="submit"
                className="rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:brightness-110"
              >
                {zh ? '解锁' : 'Unlock'}
              </button>
            </div>
            {passwordError ? <p className="mt-2 text-[11px] text-red-600 dark:text-red-400">{passwordError}</p> : null}
          </form>
        ) : <>
          {loading ? <div className="py-12 text-center text-[12px] text-ds-muted">{zh ? '正在加载 PDF…' : 'Loading PDF…'}</div> : null}
          {error ? <div className="py-12 text-center text-[12px] text-red-600">{error}</div> : null}
          <div className="relative mx-auto w-fit bg-white shadow">
            <canvas ref={canvasRef} className="block" />
            <div
              ref={textLayerRef}
              className="pointer-events-auto absolute inset-0 overflow-hidden select-text leading-none [&_span]:absolute [&_span]:origin-top-left [&_span]:whitespace-pre [&_span]:text-transparent [&_span]:selection:bg-accent/30"
            />
          </div>
        </>}
      </div>
    </div>
  )
}

function documentParsingModeLabel(mode: 'auto' | 'fast' | 'accurate', zh: boolean): string {
  if (mode === 'fast') return zh ? '快解析' : 'Fast'
  if (mode === 'accurate') return zh ? '高精度解析' : 'Accurate'
  return zh ? '自动' : 'Auto'
}

function documentQualityReasonLabel(reason: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    low_text_density: ['文本密度过低', 'Low text density'],
    weak_text_layer: ['PDF 文本层较弱', 'Weak PDF text layer'],
    scanned_document: ['扫描件或 OCR 需求', 'Scanned document / OCR needed'],
    scanned_or_sparse_pages: ['扫描或稀疏页面', 'Scanned or sparse pages'],
    garbled_text: ['文本存在乱码', 'Garbled text detected'],
    formula_dense: ['公式密集', 'Formula-dense'],
    table_dense: ['表格或跨页表格密集', 'Table-dense'],
    complex_layout: ['复杂或多栏版式', 'Complex / multi-column layout'],
    engine_fallback: ['高精度引擎失败后已降级', 'Fallback from accurate engine']
  }
  const pair = labels[reason]
  return pair ? (zh ? pair[0] : pair[1]) : reason
}
