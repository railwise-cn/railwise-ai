import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, FilePlus2, Maximize2, MessageSquarePlus, Minimize2, ShieldCheck, X } from 'lucide-react'
import { paletteForStandard, type ActiveStandardDto } from './BookCoverCard'
import { formatToleranceLabel, formatToleranceValue } from './standard-tolerance-labels'

export { formatToleranceLabel, formatToleranceValue }

const STD_DRAWER_WIDTH_KEY = 'railwise.kb.standardDrawerWidth.v1'
const DEFAULT_STD_DRAWER_WIDTH = 760
const MIN_STD_DRAWER_WIDTH = 520

function readStoredStdDrawerWidth(): number {
  try {
    const raw = window.localStorage?.getItem(STD_DRAWER_WIDTH_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (Number.isFinite(parsed) && parsed >= MIN_STD_DRAWER_WIDTH && parsed <= 1600) {
      return Math.round(parsed)
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_STD_DRAWER_WIDTH
}

function writeStoredStdDrawerWidth(width: number): void {
  try {
    window.localStorage?.setItem(STD_DRAWER_WIDTH_KEY, String(Math.round(width)))
  } catch {
    // Ignore storage write errors
  }
}

export function StandardBookDrawer({
  standard,
  onClose,
  onAsk,
  onInsertToWrite
}: {
  standard: ActiveStandardDto
  onClose: () => void
  onAsk: (standard: ActiveStandardDto) => void
  onInsertToWrite: (markdown: string, title: string) => void
}): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [insertedId, setInsertedId] = useState<string | null>(null)
  const [drawerWidth, setDrawerWidth] = useState<number>(() => readStoredStdDrawerWidth())
  const [draggingResize, setDraggingResize] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const dragStartRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const palette = paletteForStandard(standard.category)
  const canonical = `《${standard.title}》（${standard.code}）`

  const computeMaxWidth = useCallback((): number => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    return Math.max(MIN_STD_DRAWER_WIDTH, Math.floor(vw * 0.94))
  }, [])

  const applyClampedWidth = useCallback((next: number): void => {
    const clamped = Math.max(MIN_STD_DRAWER_WIDTH, Math.min(computeMaxWidth(), Math.round(next)))
    setDrawerWidth(clamped)
    writeStoredStdDrawerWidth(clamped)
  }, [computeMaxWidth])

  useEffect(() => {
    const onResize = (): void => {
      const maxW = computeMaxWidth()
      setDrawerWidth((prev) => (prev > maxW ? maxW : prev))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [computeMaxWidth])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [onClose])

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

  const isExpanded = drawerWidth >= Math.min(1040, computeMaxWidth() - 40)
  const handleToggleExpand = (): void => {
    if (isExpanded) applyClampedWidth(DEFAULT_STD_DRAWER_WIDTH)
    else applyClampedWidth(computeMaxWidth())
  }

  const copyText = (id: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1_500)
    }).catch(() => undefined)
  }

  const triggerInsert = (id: string, markdown: string, title: string): void => {
    onInsertToWrite(markdown, title)
    setInsertedId(id)
    window.setTimeout(() => setInsertedId((cur) => (cur === id ? null : cur)), 1_500)
  }

  const buildStandardMarkdown = (): string => {
    const clauses = standard.clauses ?? []
    if (clauses.length === 0) {
      return `\n- 依据 **${canonical}** 执行。\n`
    }
    const lines = clauses.slice(0, 4).map((clause) => `- **第 ${clause.section} 条**：${clause.summary}`)
    return `\n### ${canonical}\n\n${lines.join('\n')}\n`
  }

  return (
    <div
      data-testid="standard-book-drawer-overlay"
      className="ds-connector-overlay ds-no-drag fixed inset-0 z-50 bg-black/35"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={canonical}
        data-testid="standard-book-drawer"
        style={{ width: `${drawerWidth}px`, maxWidth: '95vw' }}
        className={`ds-no-drag absolute inset-y-0 right-0 flex flex-col border-l border-ds-border bg-ds-card shadow-2xl ${draggingResize ? 'select-none' : ''}`}
      >
        {/* Left-edge pointer drag resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={zh ? '拖拽调整规范阅读宽度' : 'Resize standard reader width'}
          data-testid="kb-std-resize-handle"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          onDoubleClick={handleToggleExpand}
          className="ds-no-drag group absolute inset-y-0 left-0 z-20 w-2 -translate-x-1 cursor-col-resize touch-none"
        >
          <div className={`mx-auto h-full w-[2px] transition-colors ${draggingResize ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60'}`} />
        </div>

        {/* Book cover hero header */}
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-ds-border-muted px-6 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              aria-hidden="true"
              style={{ background: palette.coverBg }}
              className="relative flex h-14 w-11 shrink-0 overflow-hidden rounded-l-[3px] rounded-r-[7px] border border-white/20 shadow-md"
            >
              <div style={{ background: palette.spineBg }} className="h-full w-[5px] shrink-0 border-r border-white/20" />
              <div className="flex flex-1 flex-col justify-between p-1.5 text-[7px] font-bold leading-tight text-white/95">
                <span className="truncate font-mono">{standard.baseCode}</span>
                <span className="h-[1px] w-full bg-white/25" />
              </div>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-emerald-600/12 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                  {standard.code}
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  {zh ? '现行有效 · 离线可用' : 'Active · Offline'}
                </span>
                {standard.effectiveDate ? (
                  <span className="text-[11px] text-ds-faint">
                    {zh ? `实施日期 ${standard.effectiveDate}` : `Effective ${standard.effectiveDate}`}
                  </span>
                ) : null}
              </div>
              <h2 className="mt-1 truncate text-[16px] font-semibold text-ds-ink">
                《{standard.title}》
              </h2>
              <div className="mt-0.5 text-[11.5px] text-ds-muted">
                {zh
                  ? `已收录 ${standard.clauseCount} 条核心条文${standard.mandatoryClauseCount > 0 ? `（含 ${standard.mandatoryClauseCount} 条强条/红线条文）` : ''}`
                  : `${standard.clauseCount} core clauses indexed`}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="kb-std-expand-btn"
              onClick={handleToggleExpand}
              title={isExpanded ? (zh ? '还原阅读宽度' : 'Restore width') : (zh ? '宽屏阅读' : 'Widescreen reading')}
              aria-label={isExpanded ? (zh ? '还原阅读宽度' : 'Restore width') : (zh ? '宽屏阅读' : 'Widescreen reading')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {isExpanded ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
            <button
              ref={closeRef}
              type="button"
              data-testid="standard-book-drawer-close"
              onClick={onClose}
              aria-label={zh ? '关闭规范阅读器' : 'Close standard reader'}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Action bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ds-border-muted bg-ds-subtle/50 px-6 py-2.5">
          <button
            type="button"
            data-testid={`kb-standard-drawer-ask-${standard.code}`}
            onClick={() => onAsk(standard)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12px] font-medium text-white transition hover:brightness-105"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {zh ? '带此规范提问' : 'Ask about standard'}
          </button>
          <button
            type="button"
            data-testid={`kb-standard-insert-${standard.code}`}
            onClick={() => triggerInsert('standard', buildStandardMarkdown(), standard.title)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
          >
            {insertedId === 'standard' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />}
            {insertedId === 'standard' ? (zh ? '已插入写作' : 'Inserted') : (zh ? '插入写作文档' : 'Insert into Write')}
          </button>
          <button
            type="button"
            onClick={() => copyText('canonical', canonical)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
          >
            {copiedId === 'canonical' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            {copiedId === 'canonical' ? (zh ? '已复制' : 'Copied') : (zh ? '复制规范名称' : 'Copy citation')}
          </button>
        </div>

        {/* Scrollable clauses body */}
        <div
          data-testid="standard-book-drawer-body"
          className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 [scrollbar-gutter:stable]"
        >
          {!standard.clauses?.length ? (
            <div className="rounded-xl border border-ds-border-muted bg-ds-main/50 px-4 py-8 text-center text-[13px] text-ds-muted">
              {zh ? '本规范已纳入现行目录，可直接复制标准名称或打开知识问答检索详细条文。' : 'Standard indexed; open Q&A to explore details.'}
            </div>
          ) : (
            <ul className="space-y-3.5">
              {standard.clauses.map((clause) => {
                const clauseCitation = `${canonical}第 ${clause.section} 条：${clause.summary}`
                const toleranceEntries = clause.tolerances ? Object.entries(clause.tolerances) : []
                return (
                  <li
                    key={clause.id}
                    className="rounded-xl border border-ds-border bg-ds-main/55 p-4 transition hover:border-accent/35"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-ds-card px-2 py-0.5 font-mono text-[11.5px] font-semibold text-ds-ink ring-1 ring-ds-border-muted">
                          {zh ? `第 ${clause.section} 条` : `§ ${clause.section}`}
                        </span>
                        {clause.mandatory ? (
                          <span className="rounded-md bg-rose-600/12 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                            {zh ? '强制性 / 红线条文' : 'Mandatory'}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`kb-clause-copy-${clause.id}`}
                          onClick={() => copyText(`clause:${clause.id}`, clauseCitation)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 text-[11px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                        >
                          {copiedId === `clause:${clause.id}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                          {copiedId === `clause:${clause.id}` ? (zh ? '已复制' : 'Copied') : (zh ? '复制条文' : 'Copy')}
                        </button>
                        <button
                          type="button"
                          data-testid={`kb-clause-insert-${clause.id}`}
                          onClick={() =>
                            triggerInsert(
                              `clause:${clause.id}`,
                              `\n- 依据 **${canonical}** 第 ${clause.section} 条：${clause.summary}\n`,
                              `${standard.title}-第${clause.section}条`
                            )
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
                        >
                          {insertedId === `clause:${clause.id}` ? <Check className="h-3 w-3 text-emerald-600" /> : <FilePlus2 className="h-3 w-3" aria-hidden="true" />}
                          {insertedId === `clause:${clause.id}` ? (zh ? '已插入' : 'Inserted') : (zh ? '插入条文' : 'Insert')}
                        </button>
                      </div>
                    </div>

                    <p className="mt-2.5 text-[13px] leading-6 text-ds-ink">
                      {clause.summary}
                    </p>

                    {toleranceEntries.length > 0 ? (
                      <div
                        data-testid={`kb-clause-tolerances-${clause.id}`}
                        className="mt-3 grid grid-cols-1 gap-1.5 rounded-lg border border-ds-border-muted/80 bg-ds-card/85 p-2.5 sm:grid-cols-2"
                      >
                        {toleranceEntries.map(([k, v]) => {
                          const label = formatToleranceLabel(k, zh)
                          const formattedVal = formatToleranceValue(k, v, zh)
                          return (
                            <div
                              key={k}
                              title={`${label}: ${formattedVal}`}
                              className="flex items-center justify-between gap-2.5 rounded bg-ds-subtle/60 px-2.5 py-1.5 text-[11.5px]"
                            >
                              <span className="min-w-0 leading-snug text-ds-muted">{label}</span>
                              <span className="shrink-0 whitespace-nowrap font-mono font-semibold text-accent">
                                {formattedVal}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  )
}
