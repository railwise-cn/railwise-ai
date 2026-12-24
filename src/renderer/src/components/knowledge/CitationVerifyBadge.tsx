import { memo, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Check, ChevronDown, ChevronUp, Copy, ExternalLink, ShieldAlert, ShieldCheck, Wand2 } from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import { PublicKbDocDrawer, slugFromPublicKbUrl, type PublicKbDocRequest } from './PublicKbDocDrawer'

export type CitationAuditStatus =
  | 'verified_active'
  | 'verified_standard_clause_unindexed'
  | 'verified_public_kb'
  | 'superseded'
  | 'unverified_fabricated'

export type CitationAuditItem = {
  rawText: string
  kind: 'standard_code' | 'book_title'
  normalizedCode?: string
  title?: string
  section?: string
  status: CitationAuditStatus
  canonicalCitation?: string
  replacementCode?: string
  replacementTitle?: string
  replacementSuggestion?: string
  publicUrl?: string
  publicTitle?: string
  reviewStatus?: 'reviewed' | 'unreviewed' | 'rejected' | 'unknown'
  message: string
}

export type CitationAuditReport = {
  schemaVersion: 1
  catalogVersion: string
  checkedPublicKb: boolean
  total: number
  verifiedActive: number
  clauseUnindexed?: number
  verifiedPublicKb: number
  superseded: number
  unverifiedFabricated: number
  hasIssues: boolean
  items: CitationAuditItem[]
}

const MAX_CACHE_ENTRIES = 120
const auditCache = new Map<string, CitationAuditReport>()
const expandedPrefCache = new Map<string, boolean>()

export function clearCitationAuditUiCache(): void {
  auditCache.clear()
  expandedPrefCache.clear()
}

const STATUS_SORT_ORDER: Record<CitationAuditStatus, number> = {
  superseded: 0,
  unverified_fabricated: 1,
  verified_standard_clause_unindexed: 2,
  verified_public_kb: 3,
  verified_active: 4
}

function isIssueStatus(status: CitationAuditStatus): boolean {
  return status === 'superseded' || status === 'unverified_fabricated'
}

/** Fast client-side pre-filter so normal answers never trigger runtime RPCs. */
export function textMayContainStandardCitations(text: string): boolean {
  if (!text || text.length < 4) return false
  if (/(?:T\/CECS|CECS|GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JGJ\/T|JGJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|SL\/T|SL|CH\/T|CH|DB\d{2}|DG\/TJ)\s*\d/i.test(text)) {
    return true
  }
  return /《[^《》\n]{3,48}?(?:规范|标准|规程|导则|指南|规定)/u.test(text)
}

function fnv1aHash(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function cacheKeyFor(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= 256) return trimmed
  return `${trimmed.length}:${fnv1aHash(trimmed)}`
}

function copyTextForItem(item: CitationAuditItem): string | null {
  if (item.status === 'unverified_fabricated') return null
  if (item.status === 'superseded') {
    if (!item.replacementCode) return null
    return item.replacementTitle
      ? `《${item.replacementTitle}》（${item.replacementCode}）`
      : item.replacementCode
  }
  if (item.canonicalCitation) return item.canonicalCitation
  if (item.normalizedCode) return item.normalizedCode
  return null
}

export function buildCitationFixPrompt(report: CitationAuditReport, zh: boolean): string {
  const supersededLines = report.items
    .filter((i) => i.status === 'superseded')
    .map((i) =>
      zh
        ? `- 将已废止规范 ${i.normalizedCode ?? i.rawText} 替换为现行有效版本 ${i.replacementCode ? `《${i.replacementTitle ?? ''}》（${i.replacementCode}）` : '现行标准'}`
        : `- Replace superseded standard ${i.normalizedCode ?? i.rawText} with ${i.replacementCode ?? 'current edition'}`
    )
  const unverifiedLines = report.items
    .filter((i) => i.status === 'unverified_fabricated')
    .map((i) =>
      zh
        ? `- 核实或删除未收录/疑编造标准「${i.normalizedCode ?? i.rawText}」（严禁凭记忆编造编号或条文）`
        : `- Verify or remove unverified standard "${i.normalizedCode ?? i.rawText}" (do not fabricate clauses)`
    )
  const items = [...supersededLines, ...unverifiedLines].join('\n')
  return zh
    ? `请按现行有效工程规范修订上一条回答中的不合规引用，并直接输出修正后的合规正文：\n${items}`
    : `Please revise the previous answer to fix the flagged standard citations and output the corrected compliant text:\n${items}`
}

export const CitationVerifyBadge = memo(function CitationVerifyBadge({
  text,
  onRequestFix
}: {
  text: string
  /** Optional surface-aware fix handler (e.g. Write Assistant or Survey AI thread submit). */
  onRequestFix?: (prompt: string) => void | Promise<void>
}): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const chatBusy = useChatStore((s) => s.busy)
  const sendMessage = useChatStore((s) => s.sendMessage)
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const candidate = textMayContainStandardCitations(text)
  const key = candidate ? cacheKeyFor(text) : ''
  const [report, setReport] = useState<CitationAuditReport | null>(() =>
    key ? (auditCache.get(key) ?? null) : null
  )
  const [expanded, setExpanded] = useState<boolean>(() => {
    if (key && expandedPrefCache.has(key)) return expandedPrefCache.get(key)!
    return Boolean(report?.hasIssues)
  })
  const [showCleanInWarning, setShowCleanInWarning] = useState(false)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const [previewDoc, setPreviewDoc] = useState<PublicKbDocRequest | null>(null)

  useEffect(() => {
    if (!candidate || !key) {
      setReport(null)
      return
    }
    const cached = auditCache.get(key)
    if (cached) {
      setReport(cached)
      setExpanded(expandedPrefCache.has(key) ? expandedPrefCache.get(key)! : cached.hasIssues)
      return
    }
    let active = true
    void Promise.resolve()
      .then(() =>
        rendererRuntimeClient.runtimeRequest(
          '/v1/knowledge/verify-citations',
          'POST',
          JSON.stringify({ text: text.slice(0, 40_000), checkPublicKb: true })
        )
      )
      .then((response) => {
        if (!active || !response.ok) return
        const parsed = JSON.parse(response.body) as CitationAuditReport
        if (!parsed || typeof parsed.total !== 'number' || !Array.isArray(parsed.items)) return
        if (auditCache.size >= MAX_CACHE_ENTRIES) {
          const oldest = auditCache.keys().next().value
          if (oldest) auditCache.delete(oldest)
        }
        auditCache.set(key, parsed)
        setReport(parsed)
        setExpanded(expandedPrefCache.has(key) ? expandedPrefCache.get(key)! : parsed.hasIssues)
      })
      .catch(() => {
        // Citation verification is strictly additive and must never disturb chat rendering.
      })
    return () => {
      active = false
    }
  }, [candidate, key, text])

  if (!report || report.total === 0) return null

  const sortedItems = [...report.items].sort(
    (a, b) => (STATUS_SORT_ORDER[a.status] ?? 9) - (STATUS_SORT_ORDER[b.status] ?? 9)
  )
  const issueItems = sortedItems.filter((item) => isIssueStatus(item.status))
  const cleanItems = sortedItems.filter((item) => !isIssueStatus(item.status))
  const visibleItems = report.hasIssues && !showCleanInWarning && cleanItems.length > 0
    ? issueItems
    : sortedItems

  const issueCount = report.superseded + report.unverifiedFabricated
  const clauseUnindexedCount = report.clauseUnindexed ?? report.items.filter((i) => i.status === 'verified_standard_clause_unindexed').length
  const verifiedCount = report.verifiedActive + report.verifiedPublicKb
  const warningParts = [
    report.superseded > 0
      ? t('citationAuditSupersededCount', { count: report.superseded, defaultValue: `${report.superseded} 项已废止` })
      : '',
    report.unverifiedFabricated > 0
      ? t('citationAuditUnverifiedCount', { count: report.unverifiedFabricated, defaultValue: `${report.unverifiedFabricated} 项未核验/疑编造` })
      : ''
  ].filter(Boolean)
  const summaryLabel = report.hasIssues
    ? t('citationAuditWarningSummary', {
        details: warningParts.join(' · '),
        defaultValue: `规范引用核验警示：${warningParts.join(' · ')}`
      })
    : clauseUnindexedCount > 0
      ? t('citationAuditVerifiedWithUnindexedSummary', {
          verified: verifiedCount + clauseUnindexedCount,
          unindexed: clauseUnindexedCount,
          defaultValue: `规范现行有效（${verifiedCount + clauseUnindexedCount} 项，其中 ${clauseUnindexedCount} 项条款待核对原文）`
        })
      : t('citationAuditVerifiedSummary', {
          count: verifiedCount,
          defaultValue: `规范引用已核验（${verifiedCount} 项）`
        })

  const openPublicLink = (item: CitationAuditItem): void => {
    if (!item.publicUrl) return
    const slug = slugFromPublicKbUrl(item.publicUrl)
    if (slug) {
      setPreviewDoc({
        slug,
        title: item.publicTitle ?? item.rawText,
        url: item.publicUrl,
        reviewStatus: item.reviewStatus
      })
      return
    }
    void window.workwise?.openExternal?.(item.publicUrl)?.catch(() => undefined)
  }

  const handleRequestFix = (): void => {
    if (chatBusy || !report?.hasIssues) return
    const fixPrompt = buildCitationFixPrompt(report, zh)
    if (onRequestFix) {
      void Promise.resolve(onRequestFix(fixPrompt)).catch(() => undefined)
      return
    }
    void sendMessage(
      fixPrompt,
      undefined,
      activeThreadId ? { threadId: activeThreadId } : undefined
    )
  }

  const copyCitation = (value: string, index: number): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedIndex(index)
      window.setTimeout(() => {
        setCopiedIndex((prev) => (prev === index ? null : prev))
      }, 1_600)
    }).catch(() => undefined)
  }

  const toggleExpanded = (): void => {
    setExpanded((prev) => {
      const next = !prev
      if (key) {
        if (expandedPrefCache.size >= MAX_CACHE_ENTRIES) {
          const oldest = expandedPrefCache.keys().next().value
          if (oldest) expandedPrefCache.delete(oldest)
        }
        expandedPrefCache.set(key, next)
      }
      return next
    })
  }

  return (
    <div
      data-testid="citation-verify-badge"
      data-status={report.hasIssues ? 'warning' : 'verified'}
      data-issue-count={issueCount}
      data-clause-unindexed-count={clauseUnindexedCount}
      className={`mt-2.5 overflow-hidden rounded-xl border text-[12px] ${
        report.hasIssues
          ? 'border-rose-300 bg-rose-50/90 text-rose-950 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100'
          : 'border-emerald-300/80 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/25 dark:text-emerald-100'
      }`}
    >
      <div className="flex w-full items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          data-testid="citation-verify-toggle"
          aria-expanded={expanded}
          aria-label={summaryLabel}
          onClick={toggleExpanded}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
        >
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {report.hasIssues ? (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            )}
            <span className="truncate">{summaryLabel}</span>
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
          )}
        </button>
        {report.hasIssues ? (
          <button
            type="button"
            data-testid="citation-fix-all-btn"
            disabled={chatBusy}
            onClick={handleRequestFix}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-rose-600 px-2 text-[11px] font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50 dark:bg-rose-500 dark:hover:bg-rose-400"
          >
            <Wand2 className="h-3 w-3" aria-hidden="true" />
            {t('citationAuditFixNow', zh ? '一键按现行规范修正' : 'Fix citations')}
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="border-t border-current/10 bg-ds-card text-ds-ink">
          <ul
            data-testid="citation-verify-list"
            className="max-h-72 divide-y divide-ds-border-muted/60 overflow-y-auto px-3 py-1"
          >
            {visibleItems.map((item, index) => {
              const isSuperseded = item.status === 'superseded'
              const isUnverified = item.status === 'unverified_fabricated'
              const isClauseUnindexed = item.status === 'verified_standard_clause_unindexed'
              const isKb = item.status === 'verified_public_kb'
              const statusText = isSuperseded
                ? t('citationAuditStatusSuperseded', '已废止')
                : isUnverified
                  ? t('citationAuditStatusUnverified', '未核验')
                  : isClauseUnindexed
                    ? t('citationAuditStatusClauseUnindexed', '标准有效·条款待核对')
                    : isKb
                      ? t('citationAuditStatusPublicKb', '公开库匹配')
                      : t('citationAuditStatusActive', '现行有效')
              const tagClass = isSuperseded || isUnverified
                ? 'bg-rose-600/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                : isClauseUnindexed
                  ? 'bg-amber-600/12 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  : isKb
                    ? 'bg-sky-600/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
                    : 'bg-emerald-600/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              const copyValue = copyTextForItem(item)
              const copyActionLabel = isSuperseded && item.replacementCode
                ? t('citationAuditCopyReplacement', '复制替代标准')
                : t('citationAuditCopyCanonical', '复制标准写法')

              return (
                <li
                  key={`${item.normalizedCode ?? item.rawText}:${item.section ?? ''}:${index}`}
                  data-testid={`citation-verify-item-${item.status}`}
                  className="flex flex-col gap-1 py-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${tagClass}`}>
                      {statusText}
                    </span>
                    <span
                      className={`font-medium ${
                        isSuperseded || isUnverified
                          ? 'text-rose-700 underline decoration-rose-500/60 decoration-wavy underline-offset-2 dark:text-rose-300'
                          : 'text-ds-ink'
                      }`}
                    >
                      {item.canonicalCitation ?? item.rawText}
                    </span>
                    {item.replacementCode ? (
                      <span className="inline-flex items-center rounded bg-emerald-600/12 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                        {t('citationAuditReplaceWith', {
                          code: item.replacementCode,
                          title: item.replacementTitle ?? '',
                          defaultValue: `建议替换：${item.replacementCode}${item.replacementTitle ? `《${item.replacementTitle}》` : ''}`
                        })}
                      </span>
                    ) : null}
                    {copyValue ? (
                      <button
                        type="button"
                        data-testid={`citation-copy-${index}`}
                        onClick={() => copyCitation(copyValue, index)}
                        aria-label={`${copyActionLabel}：${copyValue}`}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        {copiedIndex === index ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                            <span>{t('citationAuditCopied', '已复制')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" aria-hidden="true" />
                            <span>{copyActionLabel}</span>
                          </>
                        )}
                      </button>
                    ) : null}
                    {item.publicUrl ? (
                      <button
                        type="button"
                        data-testid={`citation-open-kb-${index}`}
                        onClick={() => openPublicLink(item)}
                        aria-label={t('citationAuditOpenPublicKb', {
                          title: item.publicTitle ?? item.rawText,
                          defaultValue: `查看官网知识库：${item.publicTitle ?? item.rawText}`
                        })}
                        className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                      >
                        {slugFromPublicKbUrl(item.publicUrl) ? (
                          <BookOpen className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        )}
                        {t('citationAuditViewKb', '查看知识库')}
                      </button>
                    ) : null}
                  </div>
                  <p className="text-[11.5px] leading-5 text-ds-muted">{item.message}</p>
                </li>
              )
            })}
          </ul>
          {report.hasIssues && cleanItems.length > 0 ? (
            <button
              type="button"
              data-testid="citation-toggle-clean-items"
              onClick={() => setShowCleanInWarning((prev) => !prev)}
              className="flex w-full items-center justify-center gap-1 border-t border-ds-border-muted/60 px-3 py-1.5 text-[11px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {showCleanInWarning
                ? t('citationAuditHideCleanItems', { count: cleanItems.length, defaultValue: `收起其余 ${cleanItems.length} 项现行有效规范` })
                : t('citationAuditShowCleanItems', { count: cleanItems.length, defaultValue: `展开其余 ${cleanItems.length} 项现行有效规范` })}
            </button>
          ) : null}
        </div>
      ) : null}
      {previewDoc ? (
        <PublicKbDocDrawer doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      ) : null}
    </div>
  )
})
