import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight, BookOpen, Check, Copy, ExternalLink, FilePlus2, FileText, Loader2, MessageSquarePlus, RefreshCw, X } from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { AssistantMarkdown } from '../chat/AssistantMarkdown'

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

function stripFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw)
  if (!match) return { meta: {}, body: resolveRelativeKbLinks(normalizeAdmonitions(raw.trim())) }
  const meta: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    if (key && val) meta[key] = val
  }
  return { meta, body: resolveRelativeKbLinks(normalizeAdmonitions(match[2]!.trim())) }
}

const NON_DOC_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|pdf|docx?|xlsx?|pptx?|zip|tar|gz|mp4|webm|mp3|wav|json|xml|css|js)$/i

export function slugFromPublicKbUrl(url: string): string | null {
  try {
    const trimmed = url.trim()
    if (!trimmed || trimmed.startsWith('#')) return null
    const parsed = trimmed.startsWith('/')
      ? new URL(trimmed, 'https://kb.railwise.cn')
      : new URL(trimmed)
    if (parsed.hostname !== 'kb.railwise.cn') return null
    const slug = parsed.pathname.replace(/^\/+|\/+$/g, '')
    if (!slug || slug.startsWith('api/') || NON_DOC_EXTENSION_RE.test(slug)) return null
    return slug
  } catch {
    return null
  }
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
  const [reloadNonce, setReloadNonce] = useState(0)
  const closeRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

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
        className="ds-no-drag absolute inset-y-0 right-0 flex w-full max-w-[720px] flex-col border-l border-ds-border bg-ds-card shadow-2xl"
      >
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
              {t('knowledgeDocAskChat', zh ? '带此资料提问' : 'Ask in Chat')}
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
              }}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
            >
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('knowledgeDocInsertWrite', zh ? '插入写作文档' : 'Insert into Write')}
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

        <div ref={bodyRef} data-testid="public-kb-doc-body" className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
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
            <article className="ds-markdown text-[13.5px] leading-6 text-ds-ink">
              <AssistantMarkdown text={content} streaming={false} onLinkClick={handleInAppLinkClick} />
            </article>
          )}
        </div>
      </aside>
    </div>
  )
}
