import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, CheckCircle2, Loader2, RefreshCw, Replace, ShieldAlert, ShieldCheck } from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import type { CitationAuditItem, CitationAuditReport, CitationAuditStatus } from '../knowledge/CitationVerifyBadge'
import { PublicKbDocDrawer, slugFromPublicKbUrl, type PublicKbDocRequest } from '../knowledge/PublicKbDocDrawer'

const STATUS_ORDER: Record<CitationAuditStatus, number> = {
  superseded: 0,
  unverified_fabricated: 1,
  verified_standard_clause_unindexed: 2,
  verified_public_kb: 3,
  verified_active: 4
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildFlexibleCodeRegex(code: string): RegExp {
  // Match spacing/dash/fullwidth-paren variations of the standard code, e.g. GB 50026-2007 or GB50026—2007
  const parts = code
    .trim()
    .replace(/[—–−]/g, '-')
    .split(/\s+/)
    .map((segment) =>
      escapeRegExp(segment)
        .replace(/-/g, '[\\-—–−]')
        .replace(/\\\(/g, '[（(]')
        .replace(/\\\)/g, '[）)]')
    )
  return new RegExp(parts.join('\\s*'), 'gi')
}

/** Find 1-based line numbers where a citation appears in a Markdown document. */
export function findLineNumbersForCitation(content: string, item: Pick<CitationAuditItem, 'normalizedCode' | 'rawText' | 'title'>): number[] {
  const lines = content.split(/\r?\n/)
  const out: number[] = []
  const codePattern = item.normalizedCode ? buildFlexibleCodeRegex(item.normalizedCode) : null
  const titleNeedle = item.title?.trim() || ''
  const rawNeedle = item.rawText.trim()

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const matched = (codePattern ? codePattern.test(line) : false)
      || (titleNeedle.length >= 4 && line.includes(titleNeedle))
      || (rawNeedle.length >= 4 && line.includes(rawNeedle))
    if (codePattern) codePattern.lastIndex = 0
    if (matched) out.push(i + 1)
  }
  return out
}

/** Replace all occurrences of a superseded standard code (and paired obsolete title when present) inside Markdown. */
export function replaceSupersededStandardInMarkdown(
  content: string,
  item: Pick<CitationAuditItem, 'normalizedCode' | 'title' | 'replacementCode' | 'replacementTitle'>
): { updated: string; replacements: number } {
  if (!item.normalizedCode || !item.replacementCode) {
    return { updated: content, replacements: 0 }
  }
  let updated = content
  let replacements = 0

  // 1. If the superseded edition had an obsolete title (e.g. 《工程测量规范》（GB 50026-2007） -> 《工程测量标准》（GB 50026-2020）),
  // upgrade the paired book title + code atomically first.
  if (item.title && item.replacementTitle && item.title !== item.replacementTitle) {
    const codeSrc = buildFlexibleCodeRegex(item.normalizedCode).source
    const pairedRegex = new RegExp(
      `《${escapeRegExp(item.title)}》([*_\\x60]*\\s*[（(]\\s*[*_\\x60]*)${codeSrc}([*_\\x60]*\\s*[）)])`,
      'gi'
    )
    updated = updated.replace(pairedRegex, (_m, open: string, close: string) => {
      replacements += 1
      return `《${item.replacementTitle}》${open}${item.replacementCode}${close}`
    })
  }

  // 2. Replace any remaining standalone occurrences of the superseded code.
  const standaloneRegex = buildFlexibleCodeRegex(item.normalizedCode)
  updated = updated.replace(standaloneRegex, () => {
    replacements += 1
    return item.replacementCode!
  })

  return { updated, replacements }
}

export function WriteCitationAuditPanel({
  content,
  readOnly,
  onChange,
  onJumpToLine,
  onReportChange
}: {
  content: string
  readOnly: boolean
  onChange: (nextContent: string) => void
  onJumpToLine?: (line: number) => void
  onReportChange?: (report: CitationAuditReport | null) => void
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [loading, setLoading] = useState(false)
  const [report, setReport] = useState<CitationAuditReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [activeDoc, setActiveDoc] = useState<PublicKbDocRequest | null>(null)
  const requestEpochRef = useRef(0)
  const hasAuditedOnceRef = useRef(false)

  const runAudit = useCallback(async (sourceText: string) => {
    const epoch = ++requestEpochRef.current
    if (!sourceText.trim()) {
      setReport(null)
      onReportChange?.(null)
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        '/v1/knowledge/verify-citations',
        'POST',
        JSON.stringify({ text: sourceText.slice(0, 58_000), checkPublicKb: true })
      )
      if (epoch !== requestEpochRef.current) return
      if (!response.ok) {
        setError(zh ? `规范体检接口不可用（HTTP ${response.status}）。` : `Citation audit failed (HTTP ${response.status}).`)
        return
      }
      const parsed = JSON.parse(response.body) as CitationAuditReport
      setReport(parsed)
      onReportChange?.(parsed)
    } catch (cause) {
      if (epoch !== requestEpochRef.current) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (epoch === requestEpochRef.current) setLoading(false)
    }
  }, [onReportChange, zh])

  useEffect(() => {
    if (!hasAuditedOnceRef.current) {
      hasAuditedOnceRef.current = true
      void runAudit(content)
      return
    }
    const timer = window.setTimeout(() => {
      void runAudit(content)
    }, 320)
    return () => {
      window.clearTimeout(timer)
    }
  }, [content, runAudit])

  const sortedItems = report
    ? [...report.items].sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9))
    : []
  const replaceableSuperseded = sortedItems.filter((item) => item.status === 'superseded' && item.replacementCode)

  const handleReplaceSingle = (item: CitationAuditItem): void => {
    if (readOnly) return
    const { updated, replacements } = replaceSupersededStandardInMarkdown(content, item)
    if (replacements > 0 && updated !== content) {
      onChange(updated)
      setStatusNotice(
        zh
          ? `已将文档中 ${replacements} 处 ${item.normalizedCode} 替换为现行 ${item.replacementCode}。`
          : `Replaced ${replacements} occurrence(s) of ${item.normalizedCode} with ${item.replacementCode}.`
      )
    }
  }

  const handleReplaceAll = (): void => {
    if (readOnly || replaceableSuperseded.length === 0) return
    let next = content
    let totalReplacements = 0
    for (const item of replaceableSuperseded) {
      const res = replaceSupersededStandardInMarkdown(next, item)
      next = res.updated
      totalReplacements += res.replacements
    }
    if (totalReplacements > 0 && next !== content) {
      onChange(next)
      setStatusNotice(
        zh
          ? `已一键升级全文 ${totalReplacements} 处已废止规范为现行有效版本。`
          : `Upgraded ${totalReplacements} superseded standard reference(s) to current editions.`
      )
    }
  }

  return (
    <div data-testid="write-citation-audit-panel" className="space-y-3 text-[12px]">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11.5px] leading-5 text-ds-muted">
          {zh
            ? '自动扫描当前文档全部国标/岩土/地标引用，定位行号并支持已废止规范一键替换为现行版。'
            : 'Scans all standard citations in this document, locates line numbers, and replaces superseded editions in place.'}
        </p>
        <button
          type="button"
          data-testid="write-citation-audit-refresh"
          disabled={loading}
          onClick={() => void runAudit(content)}
          aria-label={zh ? '重新执行全文规范体检' : 'Re-run full document citation audit'}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-ds-border text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {statusNotice ? (
        <div role="status" className="rounded-lg border border-emerald-300/70 bg-emerald-50/80 px-2.5 py-2 text-[11.5px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/35 dark:text-emerald-200">
          {statusNotice}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-rose-300/70 bg-rose-50/80 px-2.5 py-2 text-[11.5px] text-rose-900 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-200">
          {error}
        </div>
      ) : null}

      {loading && !report ? (
        <div className="flex items-center gap-2 py-6 text-ds-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
          <span>{zh ? '正在体检全文规范引用…' : 'Auditing document citations…'}</span>
        </div>
      ) : !report || report.total === 0 ? (
        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-5 text-center text-ds-faint">
          {zh ? '当前文档暂未检测到规范编号或书名号规程引用。' : 'No standard citations detected in this document yet.'}
        </div>
      ) : (
        <>
          <div
            data-testid="write-citation-audit-summary"
            data-status={report.hasIssues ? 'warning' : 'verified'}
            className={`rounded-xl border p-3 ${
              report.hasIssues
                ? 'border-rose-300 bg-rose-50/90 text-rose-950 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100'
                : 'border-emerald-300/80 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/25 dark:text-emerald-100'
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              {report.hasIssues ? (
                <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              )}
              <span>
                {report.hasIssues
                  ? (() => {
                      const parts = [
                        report.superseded > 0
                          ? (zh ? `${report.superseded} 项已废止` : `${report.superseded} superseded`)
                          : '',
                        report.unverifiedFabricated > 0
                          ? (zh ? `${report.unverifiedFabricated} 项未核验` : `${report.unverifiedFabricated} unverified`)
                          : ''
                      ].filter(Boolean)
                      return zh ? `发现 ${parts.join(' · ')}` : parts.join(' · ')
                    })()
                  : (zh
                      ? `全文规范体检通过（共 ${report.total} 项现行有效）`
                      : `All ${report.total} cited standard(s) verified active`)}
              </span>
            </div>
            {replaceableSuperseded.length > 0 && !readOnly ? (
              <button
                type="button"
                data-testid="write-citation-replace-all-btn"
                onClick={handleReplaceAll}
                className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
              >
                <Replace className="h-3.5 w-3.5" aria-hidden="true" />
                {zh
                  ? `一键全部替换为现行标准（${replaceableSuperseded.length} 项）`
                  : `Replace all ${replaceableSuperseded.length} superseded standard(s)`}
              </button>
            ) : null}
          </div>

          <ul className="space-y-2">
            {sortedItems.map((item, idx) => {
              const lines = findLineNumbersForCitation(content, item)
              const isSuperseded = item.status === 'superseded'
              const isUnverified = item.status === 'unverified_fabricated'
              const isClauseUnindexed = item.status === 'verified_standard_clause_unindexed'
              const isKb = item.status === 'verified_public_kb'
              const statusLabel = isSuperseded
                ? t('citationAuditStatusSuperseded', zh ? '已废止' : 'Superseded')
                : isUnverified
                  ? t('citationAuditStatusUnverified', zh ? '未核验' : 'Unverified')
                  : isClauseUnindexed
                    ? t('citationAuditStatusClauseUnindexed', zh ? '标准有效·条款待核对' : 'Active · verify clause')
                    : isKb
                      ? t('citationAuditStatusPublicKb', zh ? '公开库匹配' : 'Public KB')
                      : t('citationAuditStatusActive', zh ? '现行有效' : 'Active')
              const badgeClass = isSuperseded || isUnverified
                ? 'bg-rose-600/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                : isClauseUnindexed
                  ? 'bg-amber-600/12 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  : isKb
                    ? 'bg-sky-600/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
                    : 'bg-emerald-600/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              const kbSlug = item.publicUrl ? slugFromPublicKbUrl(item.publicUrl) : null

              return (
                <li
                  key={`${item.normalizedCode ?? item.rawText}:${idx}`}
                  data-testid={`write-citation-item-${item.status}`}
                  className="rounded-xl border border-ds-border-muted bg-ds-main/40 p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass}`}>
                      {statusLabel}
                    </span>
                    <span className="font-medium text-ds-ink">
                      {item.canonicalCitation ?? item.rawText}
                    </span>
                  </div>

                  {lines.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      {lines.slice(0, 6).map((line) => (
                        <button
                          key={line}
                          type="button"
                          data-testid={`write-citation-line-${line}`}
                          onClick={() => onJumpToLine?.(line)}
                          className="rounded bg-ds-card px-1.5 py-0.5 font-mono text-[10.5px] text-accent ring-1 ring-ds-border-muted transition hover:bg-accent/10"
                        >
                          {zh ? `第 ${line} 行` : `L${line}`}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <p className="mt-1.5 text-[11px] leading-4 text-ds-muted">{item.message}</p>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {isSuperseded && item.replacementCode && !readOnly ? (
                      <button
                        type="button"
                        data-testid={`write-citation-replace-${item.normalizedCode}`}
                        onClick={() => handleReplaceSingle(item)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-600/10 px-2 text-[11px] font-medium text-emerald-800 transition hover:bg-emerald-600/20 dark:text-emerald-300"
                      >
                        <Replace className="h-3 w-3" aria-hidden="true" />
                        {zh ? `替换为 ${item.replacementCode}` : `Replace with ${item.replacementCode}`}
                      </button>
                    ) : null}
                    {kbSlug ? (
                      <button
                        type="button"
                        onClick={() => setActiveDoc({ slug: kbSlug, title: item.publicTitle ?? item.rawText, url: item.publicUrl, reviewStatus: item.reviewStatus })}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border px-2 text-[11px] text-accent hover:bg-ds-hover"
                      >
                        <BookOpen className="h-3 w-3" aria-hidden="true" />
                        {zh ? '应用内阅读' : 'Read in app'}
                      </button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {activeDoc ? (
        <PublicKbDocDrawer doc={activeDoc} onClose={() => setActiveDoc(null)} />
      ) : null}
    </div>
  )
}

export { ShieldCheck }
