import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  RefreshCw,
  X
} from 'lucide-react'
import { createWriteMarkdownIt, renderAssistantMath } from '@shared/write-advanced-markdown'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { hydrateWriteAdvancedDiagrams } from '../../write/write-advanced-rendering'
import { highlightCodeHtml } from '../../lib/code-highlighting'

export interface PublicKbDocRequest {
  slug: string
  title?: string
  url?: string
  reviewStatus?: 'reviewed' | 'unreviewed' | 'rejected' | 'unknown'
}

type DocResponse = {
  ok: boolean
  slug: string
  url: string
  markdown?: string
  error?: string
}

const DOC_DRAWER_WIDTH_STORAGE_KEY = 'railwise.kb.docDrawerWidth.v1'
const DEFAULT_DOC_DRAWER_WIDTH = 820
const MIN_DOC_DRAWER_WIDTH = 520

function readStoredDocDrawerWidth(): number {
  try {
    const raw = window.localStorage?.getItem(DOC_DRAWER_WIDTH_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (Number.isFinite(parsed) && parsed >= MIN_DOC_DRAWER_WIDTH && parsed <= 1600) {
      return Math.round(parsed)
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_DOC_DRAWER_WIDTH
}

function writeStoredDocDrawerWidth(width: number): void {
  try {
    window.localStorage?.setItem(DOC_DRAWER_WIDTH_STORAGE_KEY, String(Math.round(width)))
  } catch {
    // Ignore storage write errors
  }
}

/** Convert Starlight/Docusaurus `:::caution Title ... :::` directives into clean Markdown callout blockquotes. */
function normalizeAdmonitions(markdown: string): string {
  const kindEmoji: Record<string, string> = {
    caution: '⚠️',
    warning: '⚠️',
    danger: '🚨',
    tip: '💡',
    note: '📌',
    info: 'ℹ️'
  }
  return markdown.replace(
    /^:::(caution|warning|danger|tip|note|info)(?:[ \t]+([^\n]*))?\r?\n([\s\S]*?)^:::[ \t]*$/gm,
    (_m, rawKind: string, rawTitle: string | undefined, rawBody: string) => {
      const kind = rawKind.toLowerCase()
      const badge = kindEmoji[kind] ?? '📌'
      const heading = (rawTitle ?? '').trim() || kind.toUpperCase()
      const quotedBody = rawBody
        .trim()
        .split(/\r?\n/)
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n')
      return `> **${badge} ${heading}**\n>\n${quotedBody}`
    }
  )
}

/** Rewrite root-relative Markdown links (`[label](/path/)`) to canonical `https://kb.railwise.cn/path/`. */
function resolveRelativeKbLinks(markdown: string): string {
  return markdown.replace(/\]\(\/([^)\s]+)\)/g, '](https://kb.railwise.cn/$1)')
}

/**
 * Clean `kb.railwise.cn` exported breadcrumb headings such as:
 * `### 《长标题》 / 三、核心章节` -> `## 三、核心章节`
 * `### 《长标题》 / 二、总章 / 2.1 子节` -> `### 2.1 子节`
 */
export function normalizeKbBreadcrumbHeadings(markdown: string, docTitle?: string): string {
  const normalizedTitle = (docTitle ?? '').trim()
  return markdown.replace(/^(#{1,4})[ \t]+([^\n]+)$/gm, (full, hashes: string, headingText: string) => {
    const parts = headingText.split(/\s+\/\s+/).map((p) => p.trim()).filter(Boolean)
    if (parts.length < 2) return full
    const first = parts[0]!
    const matchesTitle =
      (normalizedTitle && (first === normalizedTitle || normalizedTitle.includes(first) || first.includes(normalizedTitle))) ||
      first.length >= 16
    if (!matchesTitle) return full
    const sectionParts = parts.slice(1)
    const leaf = sectionParts[sectionParts.length - 1]!
    const targetLevel = sectionParts.length === 1 ? '##' : '###'
    return `${targetLevel} ${leaf}`
  })
}

function stripFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const cleanRaw = raw.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(cleanRaw)
  if (!match) {
    return {
      meta: {},
      body: normalizeKbBreadcrumbHeadings(resolveRelativeKbLinks(normalizeAdmonitions(cleanRaw.trim())))
    }
  }
  const meta: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    if (key && val) meta[key] = val
  }
  const body = normalizeKbBreadcrumbHeadings(
    resolveRelativeKbLinks(normalizeAdmonitions(match[2]!.trim())),
    meta.title
  )
  return { meta, body }
}

const NON_DOC_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|pdf|docx?|xlsx?|pptx?|csv|tsv|zip|tar|gz|mp4|webm|mp3|wav|json|xml|css|js)$/i

export function slugFromPublicKbUrl(url: string): string | null {
  try {
    const trimmed = url.trim()
    if (!trimmed || trimmed.startsWith('#')) return null
    const parsed = trimmed.startsWith('/')
      ? new URL(trimmed, 'https://kb.railwise.cn')
      : new URL(trimmed)
    if (parsed.hostname !== 'kb.railwise.cn') return null
    const slug = parsed.pathname.replace(/^\/+|\/+$/g, '')
    if (!slug || slug.startsWith('api/') || slug.startsWith('downloads/') || NON_DOC_EXTENSION_RE.test(slug)) return null
    return slug
  } catch {
    return null
  }
}

function isSafeArticleHref(rawHref: string): boolean {
  const trimmed = rawHref.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return true
  return /^(?:https?:|mailto:)/i.test(trimmed)
}

function createKbArticleMarkdownEngine() {
  const md = createWriteMarkdownIt()
  // Allow standard GFM `<br>` / `<br/>` line breaks (common inside official KB
  // Markdown tables) while keeping `html: false` so arbitrary HTML stays escaped.
  md.inline.ruler.before('html_inline', 'kb_safe_br', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x3c /* < */) return false
    const match = /^<br\s*\/?>/i.exec(state.src.slice(state.pos))
    if (!match) return false
    if (!silent) {
      state.push('hardbreak', 'br', 0)
    }
    state.pos += match[0].length
    return true
  })
  // Use tolerant offline KaTeX (`strict: 'ignore'`, `trust: false`) so all 493
  // official KB articles render cleanly even when formulas contain bare CJK or `±`/`°`.
  md.renderer.rules.math_inline = (tokens, idx) =>
    `<span class="write-math-inline" data-write-math="${encodeURIComponent(tokens[idx]!.content)}">${renderAssistantMath(tokens[idx]!.content, false)}</span>`
  md.renderer.rules.math_display_inline = (tokens, idx) =>
    `<span class="write-math-block write-math-block-inline" data-write-math="${encodeURIComponent(tokens[idx]!.content)}">${renderAssistantMath(tokens[idx]!.content, true)}</span>`
  md.renderer.rules.math_block = (tokens, idx) =>
    `<div class="write-math-block" data-write-math="${encodeURIComponent(tokens[idx]!.content)}">${renderAssistantMath(tokens[idx]!.content, true)}</div>\n`
  const defaultTableOpen = md.renderer.rules.table_open
  const defaultTableClose = md.renderer.rules.table_close
  const defaultLinkOpen = md.renderer.rules.link_open

  md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
    const open = defaultTableOpen ? defaultTableOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
    return `<div class="kb-table-wrap">${open}`
  }
  md.renderer.rules.table_close = (tokens, idx, options, env, self) => {
    const close = defaultTableClose ? defaultTableClose(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
    return `${close}</div>`
  }
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const href = token.attrGet('href') ?? ''
    if (!isSafeArticleHref(href)) {
      token.attrSet('href', '#')
    } else {
      token.attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen ? defaultLinkOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
  }
  return md
}

const kbArticleMd = createKbArticleMarkdownEngine()

export function renderKbArticleHtml(markdown: string): string {
  if (!markdown.trim()) return ''
  return kbArticleMd.render(markdown)
}

export function PublicKbDocDrawer({
  doc,
  onClose,
  onAskInChat,
  onInsertToWrite
}: {
  doc: PublicKbDocRequest
  onClose: () => void
  onAskInChat?: (title: string, url: string, excerpt: string) => void
  onInsertToWrite?: (markdown: string, title?: string) => void | boolean | Promise<void | boolean>
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [history, setHistory] = useState<PublicKbDocRequest[]>(() => [doc])
  const [historyIndex, setHistoryIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [meta, setMeta] = useState<Record<string, string>>({})
  const [copied, setCopied] = useState(false)
  const [copiedMarkdown, setCopiedMarkdown] = useState(false)
  const [insertedWrite, setInsertedWrite] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [drawerWidth, setDrawerWidth] = useState<number>(() => readStoredDocDrawerWidth())
  const [draggingResize, setDraggingResize] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const articleRef = useRef<HTMLElement>(null)
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null)

  const computeMaxWidth = useCallback((): number => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    return Math.max(MIN_DOC_DRAWER_WIDTH, Math.floor(vw * 0.94))
  }, [])

  const applyClampedWidth = useCallback((next: number): void => {
    const clamped = Math.max(MIN_DOC_DRAWER_WIDTH, Math.min(computeMaxWidth(), Math.round(next)))
    setDrawerWidth(clamped)
    writeStoredDocDrawerWidth(clamped)
  }, [computeMaxWidth])

  useEffect(() => {
    const onResize = (): void => {
      const maxW = computeMaxWidth()
      setDrawerWidth((prev) => (prev > maxW ? maxW : prev))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [computeMaxWidth])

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

  const isExpanded = drawerWidth >= Math.min(1080, computeMaxWidth() - 40)
  const toggleExpandWidth = (): void => {
    if (isExpanded) {
      applyClampedWidth(Math.min(DEFAULT_DOC_DRAWER_WIDTH, computeMaxWidth()))
    } else {
      applyClampedWidth(computeMaxWidth())
    }
  }

  // Reset in-drawer navigation stack whenever the caller opens a different root document.
  useEffect(() => {
    setHistory([{
      slug: doc.slug,
      title: doc.title,
      url: doc.url,
      reviewStatus: doc.reviewStatus
    }])
    setHistoryIndex(0)
  }, [doc.slug, doc.title, doc.url, doc.reviewStatus])

  const activeDoc = history[historyIndex] ?? doc
  const canGoBack = historyIndex > 0
  const canGoForward = historyIndex < history.length - 1

  const navigateBack = useCallback((): void => {
    setHistoryIndex((idx) => (idx > 0 ? idx - 1 : idx))
  }, [])

  const navigateForward = useCallback((): void => {
    setHistoryIndex((idx) => (idx < history.length - 1 ? idx + 1 : idx))
  }, [history.length])

  const handleInAppLinkClick = useCallback((href: string): boolean => {
    const targetSlug = slugFromPublicKbUrl(href)
    if (!targetSlug) return false
    if (targetSlug === activeDoc.slug) return true
    const canonical = `https://kb.railwise.cn/${targetSlug}/`
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIndex + 1)
      return [...sliced, { slug: targetSlug, url: canonical }]
    })
    setHistoryIndex((idx) => idx + 1)
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    return true
  }, [activeDoc.slug, historyIndex])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      } else if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault()
        navigateBack()
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault()
        navigateForward()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [onClose, navigateBack, navigateForward])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setContent('')
    setMeta({})
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    void Promise.resolve()
      .then(() =>
        rendererRuntimeClient.runtimeRequest(
          `/v1/knowledge/doc?slug=${encodeURIComponent(activeDoc.slug)}`,
          'GET'
        )
      )
      .then((response) => {
        if (!active) return
        if (!response.ok) {
          setError(zh ? `无法读取知识库正文（HTTP ${response.status}），可点击右上角在浏览器查看。` : `Failed to load KB document (HTTP ${response.status}).`)
          return
        }
        const parsed = JSON.parse(response.body) as DocResponse
        if (!parsed.ok || !parsed.markdown) {
          setError(parsed.error || (zh ? '知识库正文为空或暂不可用。' : 'Document body unavailable.'))
          return
        }
        const stripped = stripFrontmatter(parsed.markdown)
        setMeta(stripped.meta)
        setContent(stripped.body)
      })
      .catch((cause) => {
        if (!active) return
        setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [activeDoc.slug, reloadNonce, zh])

  const renderedHtml = useMemo(() => renderKbArticleHtml(content), [content])

  // Hydrate offline Mermaid diagrams and Shiki syntax-highlighted code blocks after HTML mounts.
  useEffect(() => {
    const el = articleRef.current
    if (!el || !renderedHtml) return
    let cancelled = false
    void hydrateWriteAdvancedDiagrams(el).catch(() => undefined)
    for (const code of el.querySelectorAll<HTMLElement>('pre > code')) {
      const language = code.className.match(/language-(\S+)/)?.[1] ?? ''
      const source = code.textContent ?? ''
      void highlightCodeHtml(source.replace(/\n$/, ''), language).then((highlighted) => {
        if (cancelled || !el.contains(code)) return
        const wrapper = document.createElement('div')
        wrapper.className = 'ds-code-block'
        const header = document.createElement('div')
        header.className = 'ds-code-block-header'
        const label = document.createElement('span')
        label.className = 'ds-code-block-language'
        label.textContent = language || 'text'
        const copy = document.createElement('button')
        copy.type = 'button'
        copy.className = 'ds-code-block-action kb-code-copy-btn'
        copy.textContent = zh ? '复制' : 'Copy'
        copy.addEventListener('click', () => {
          void navigator.clipboard?.writeText(source).then(() => {
            copy.textContent = zh ? '已复制' : 'Copied'
            window.setTimeout(() => { copy.textContent = zh ? '复制' : 'Copy' }, 1_500)
          }).catch(() => undefined)
        })
        header.append(label, copy)
        const rendered = document.createElement('div')
        rendered.className = 'ds-code-block-html'
        rendered.innerHTML = highlighted
        wrapper.append(header, rendered)
        code.parentElement?.replaceWith(wrapper)
      }).catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [renderedHtml, zh])

  const displayTitle = meta.title || activeDoc.title || activeDoc.slug
  const canonicalUrl = meta.canonicalUrl || activeDoc.url || `https://kb.railwise.cn/${activeDoc.slug}/`
  const effectiveReviewStatus = (meta.reviewStatus as PublicKbDocRequest['reviewStatus']) || activeDoc.reviewStatus || 'unknown'

  const handleCopyLink = (): void => {
    void navigator.clipboard?.writeText(`[${displayTitle}](${canonicalUrl})`).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1_600)
    }).catch(() => undefined)
  }

  const handleCopyMarkdown = (): void => {
    if (!content) return
    void navigator.clipboard?.writeText(`# ${displayTitle}\n\n> 来源：${canonicalUrl}\n\n${content}`).then(() => {
      setCopiedMarkdown(true)
      window.setTimeout(() => setCopiedMarkdown(false), 1_600)
    }).catch(() => undefined)
  }

  const handleArticleClick = (event: ReactMouseEvent<HTMLElement>): void => {
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a')
    if (!link) return
    const href = link.getAttribute('href') ?? ''
    if (!href) return
    if (href.startsWith('#')) {
      event.preventDefault()
      try {
        const targetId = decodeURIComponent(href.slice(1))
        if (targetId) articleRef.current?.querySelector(`[id="${CSS.escape(targetId)}"]`)?.scrollIntoView({ behavior: 'smooth' })
      } catch {
        // Ignore invalid anchors
      }
      return
    }
    event.preventDefault()
    if (handleInAppLinkClick(href)) return
    if (/^(?:https?:|mailto:)/i.test(href)) {
      void window.workwise?.openExternal?.(href)?.catch(() => undefined)
    }
  }

  return (
    <div
      data-testid="public-kb-doc-drawer-overlay"
      className="ds-connector-overlay ds-no-drag fixed inset-0 z-50 bg-black/35"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={displayTitle}
        data-testid="public-kb-doc-drawer"
        style={{ width: `${drawerWidth}px` }}
        className="ds-no-drag absolute inset-y-0 right-0 flex max-w-[95vw] min-w-[360px] flex-row border-l border-ds-border bg-ds-card shadow-2xl"
      >
        {/* Left-edge pointer-draggable resize splitter */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={zh ? '拖动调整阅读器宽度' : 'Drag to resize reader width'}
          aria-valuemin={MIN_DOC_DRAWER_WIDTH}
          aria-valuemax={1600}
          aria-valuenow={Math.round(drawerWidth)}
          tabIndex={0}
          data-testid="kb-doc-resize-handle"
          title={zh ? '左右拖动调整宽度（双击还原默认）' : 'Drag to resize (double-click to reset)'}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          onDoubleClick={() => applyClampedWidth(DEFAULT_DOC_DRAWER_WIDTH)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault()
              applyClampedWidth(drawerWidth + 36)
            } else if (event.key === 'ArrowRight') {
              event.preventDefault()
              applyClampedWidth(drawerWidth - 36)
            }
          }}
          className={`ds-no-drag group/docsplit relative z-20 flex w-[6px] shrink-0 cursor-col-resize select-none items-center justify-center bg-transparent transition-colors hover:bg-accent/15 ${
            draggingResize ? 'bg-accent/25' : ''
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-12 w-[3px] rounded-full transition-colors ${
              draggingResize ? 'bg-accent' : 'bg-ds-border group-hover/docsplit:bg-accent/80'
            }`}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-ds-border-muted px-5 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              {history.length > 1 ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="kb-doc-back-btn"
                    disabled={!canGoBack}
                    onClick={navigateBack}
                    aria-label={zh ? '返回上一篇资料' : 'Back to previous document'}
                    title={zh ? '返回上一篇 (Alt+←)' : 'Back (Alt+←)'}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{zh ? '返回' : 'Back'}</span>
                  </button>
                  {canGoForward ? (
                    <button
                      type="button"
                      data-testid="kb-doc-forward-btn"
                      onClick={navigateForward}
                      aria-label={zh ? '前进到下一篇资料' : 'Forward to next document'}
                      title={zh ? '前进 (Alt+→)' : 'Forward (Alt+→)'}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-ds-border bg-ds-subtle text-ds-ink transition hover:bg-ds-hover"
                    >
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                </span>
              )}
              <div className="min-w-0">
                <h2 className="truncate text-[14.5px] font-semibold text-ds-ink">{displayTitle}</h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ds-muted">
                  <span data-testid="kb-doc-current-slug" className="truncate font-mono">{activeDoc.slug}</span>
                  {history.length > 1 ? (
                    <span data-testid="kb-doc-history-depth" className="rounded bg-ds-subtle px-1.5 py-0.5 font-mono text-[10px] text-ds-muted">
                      {historyIndex + 1}/{history.length}
                    </span>
                  ) : null}
                  {effectiveReviewStatus === 'reviewed' ? (
                    <span className="rounded bg-emerald-600/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                      {t('knowledgeReviewReviewed', zh ? '已复核' : 'Reviewed')}
                    </span>
                  ) : effectiveReviewStatus === 'unreviewed' ? (
                    <span className="rounded bg-amber-600/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                      {t('knowledgeReviewUnreviewed', zh ? '待专业复核' : 'Unreviewed')}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="kb-doc-expand-btn"
                onClick={toggleExpandWidth}
                aria-label={isExpanded ? (zh ? '还原阅读器宽度' : 'Restore reader width') : (zh ? '宽屏阅读' : 'Widen reader')}
                title={isExpanded ? (zh ? '还原默认宽度' : 'Restore width') : (zh ? '宽屏阅读' : 'Widen reader')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              >
                {isExpanded ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
              </button>
              <button
                ref={closeRef}
                type="button"
                data-testid="public-kb-doc-drawer-close"
                onClick={onClose}
                aria-label={t('knowledgeDocClose', zh ? '关闭知识库原文阅读器' : 'Close knowledge document reader')}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ds-border-muted bg-ds-subtle/50 px-5 py-2">
            {onAskInChat ? (
              <button
                type="button"
                data-testid="kb-doc-ask-chat"
                disabled={loading}
                onClick={() => onAskInChat(displayTitle, canonicalUrl, content.slice(0, 600))}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                {t('knowledgeDocAskChat', zh ? '侧栏提问' : 'Ask in sidebar')}
              </button>
            ) : null}
            {onInsertToWrite ? (
              <button
                type="button"
                data-testid="kb-doc-insert-write"
                disabled={loading || !content}
                onClick={() => {
                  const snippet = content.slice(0, 1_200).trim()
                  onInsertToWrite(
                    `\n> **参考资料**：[${displayTitle}](${canonicalUrl})\n>\n> ${snippet.split('\n').slice(0, 6).join('\n> ')}\n`,
                    displayTitle
                  )
                  setInsertedWrite(true)
                  window.setTimeout(() => setInsertedWrite(false), 1_600)
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                {insertedWrite ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />}
                {insertedWrite ? (zh ? '已插入写作' : 'Inserted') : t('knowledgeDocInsertWrite', zh ? '插入写作文档' : 'Insert into Write')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleCopyLink}
              aria-label={t('knowledgeDocCopyCitation', zh ? '复制资料链接' : 'Copy reference link')}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              {copied ? t('citationAuditCopied', zh ? '已复制' : 'Copied') : t('knowledgeDocCopyCitation', zh ? '复制引用链接' : 'Copy link')}
            </button>
            <button
              type="button"
              data-testid="kb-doc-copy-markdown"
              disabled={loading || !content}
              onClick={handleCopyMarkdown}
              aria-label={zh ? '复制全文 Markdown' : 'Copy full Markdown'}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
            >
              {copiedMarkdown ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5" aria-hidden="true" />}
              {copiedMarkdown ? t('citationAuditCopied', zh ? '已复制' : 'Copied') : (zh ? '复制正文' : 'Copy text')}
            </button>
            <button
              type="button"
              onClick={() => void window.workwise?.openExternal?.(canonicalUrl)?.catch(() => undefined)}
              aria-label={t('knowledgeDocOpenExternal', zh ? '在外部浏览器打开原文' : 'Open original in browser')}
              className="ml-auto inline-flex h-7 items-center gap-1 text-[12px] text-accent hover:underline"
            >
              {t('knowledgeDocOpenExternalShort', zh ? '浏览器打开' : 'Open in browser')}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div
            ref={bodyRef}
            data-testid="public-kb-doc-body"
            className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-6 [scrollbar-gutter:stable] md:px-9"
          >
            {loading ? (
              <div className="flex items-center gap-2 py-12 text-[13px] text-ds-muted">
                <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
                <span>{t('knowledgeDocLoading', zh ? '正在从 kb.railwise.cn 加载洁净正文…' : 'Loading clean Markdown from kb.railwise.cn…')}</span>
              </div>
            ) : error ? (
              <div role="alert" data-testid="public-kb-doc-error" className="flex flex-col gap-3 rounded-xl border border-rose-300/70 bg-rose-50/70 p-4 text-[13px] text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-200">
                <span>{error}</span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="public-kb-doc-retry"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-300 bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover dark:border-rose-500/40"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    {zh ? '重新加载' : 'Retry'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.workwise?.openExternal?.(canonicalUrl)?.catch(() => undefined)}
                    className="inline-flex h-7 items-center gap-1 text-[12px] font-medium text-accent hover:underline"
                  >
                    {zh ? '在外部浏览器打开原文' : 'Open in browser'}
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-[780px]">
                {/* Full non-truncated editorial article hero header */}
                <div className="mb-6 border-b border-ds-border-muted pb-4">
                  <h1 className="text-[19px] font-bold leading-[1.42] tracking-[-0.015em] text-ds-ink">
                    {displayTitle}
                  </h1>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-ds-muted">
                    <span>{zh ? '来源：RailWise 官方工程知识库' : 'Source: RailWise Engineering KB'}</span>
                    <span>·</span>
                    <span className="font-mono text-[11px]">{activeDoc.slug}</span>
                  </div>
                </div>

                <article
                  ref={articleRef}
                  onClick={handleArticleClick}
                  className="ds-markdown kb-article-prose"
                  dangerouslySetInnerHTML={{ __html: renderedHtml }}
                />
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  )
}
