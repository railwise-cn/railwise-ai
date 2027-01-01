import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, MessageSquarePlus, ShieldCheck } from 'lucide-react'
import type { StandardAuthorityTier } from '@shared/local-knowledge'

export type StandardClauseDto = {
  id: string
  code: string
  title: string
  section: string
  summary: string
  tolerances?: Record<string, string | number>
  category: string
  mandatory: boolean
  keywords: string[]
}

export type ActiveStandardDto = {
  code: string
  baseCode: string
  title: string
  status: string
  category: string
  effectiveDate?: string
  replaces?: string[]
  clauseCount: number
  mandatoryClauseCount: number
  sections: string[]
  clauses?: StandardClauseDto[]
}

export type SupersededStandardDto = {
  code: string
  baseCode: string
  title: string
  supersededBy: string
  replacementTitle: string
  reason: string
}

export type StandardsCatalogResponse = {
  catalogVersion: string
  totalStandards: number
  totalClauses: number
  standards: ActiveStandardDto[]
  supersededStandards: SupersededStandardDto[]
}

export type BookPalette = {
  coverBg: string
  spineBg: string
  accentText: string
  badgeBg: string
  borderTone: string
  patternStroke: string
}

const STANDARD_PALETTES: Record<'geotech' | 'monitoring' | 'survey' | 'local', BookPalette> = {
  geotech: {
    coverBg: 'linear-gradient(155deg, #8b4730 0%, #6d3423 58%, #54271a 100%)',
    spineBg: 'linear-gradient(180deg, #5d2b1b 0%, #431d12 100%)',
    accentText: '#fde4d8',
    badgeBg: 'rgba(255, 237, 226, 0.16)',
    borderTone: 'rgba(255, 224, 206, 0.22)',
    patternStroke: 'rgba(255, 238, 226, 0.10)'
  },
  monitoring: {
    coverBg: 'linear-gradient(155deg, #1d3f66 0%, #163152 58%, #0f233c 100%)',
    spineBg: 'linear-gradient(180deg, #122843 0%, #0b1b2e 100%)',
    accentText: '#d9ecff',
    badgeBg: 'rgba(217, 236, 255, 0.16)',
    borderTone: 'rgba(196, 224, 255, 0.22)',
    patternStroke: 'rgba(217, 236, 255, 0.10)'
  },
  survey: {
    coverBg: 'linear-gradient(155deg, #1f5446 0%, #174036 58%, #102e27 100%)',
    spineBg: 'linear-gradient(180deg, #12342c 0%, #0c241e 100%)',
    accentText: '#d5f5eb',
    badgeBg: 'rgba(213, 245, 235, 0.16)',
    borderTone: 'rgba(191, 239, 224, 0.22)',
    patternStroke: 'rgba(213, 245, 235, 0.10)'
  },
  local: {
    coverBg: 'linear-gradient(155deg, #433770 0%, #342959 58%, #251d42 100%)',
    spineBg: 'linear-gradient(180deg, #2b214b 0%, #1d1635 100%)',
    accentText: '#e6e0ff',
    badgeBg: 'rgba(230, 224, 255, 0.16)',
    borderTone: 'rgba(216, 208, 255, 0.22)',
    patternStroke: 'rgba(230, 224, 255, 0.10)'
  }
}

const WIKI_PALETTES: readonly BookPalette[] = [
  {
    // Prussian Teal — 工程监测参考库 / 核心场景
    coverBg: 'linear-gradient(155deg, #1b4d63 0%, #143c4f 58%, #0e2c3b 100%)',
    spineBg: 'linear-gradient(180deg, #103242 0%, #0a222d 100%)',
    accentText: '#d6f1fc',
    badgeBg: 'rgba(214, 241, 252, 0.16)',
    borderTone: 'rgba(198, 234, 249, 0.22)',
    patternStroke: 'rgba(214, 241, 252, 0.10)'
  },
  {
    // Architectural Slate — 专项技术方案样板 / 工程方法
    coverBg: 'linear-gradient(155deg, #334358 0%, #273446 58%, #1c2635 100%)',
    spineBg: 'linear-gradient(180deg, #212c3c 0%, #161e2a 100%)',
    accentText: '#e2ecf7',
    badgeBg: 'rgba(226, 236, 247, 0.15)',
    borderTone: 'rgba(212, 225, 240, 0.20)',
    patternStroke: 'rgba(226, 236, 247, 0.09)'
  },
  {
    // Warm Bronze Ochre — 项目案例 / 城市更新
    coverBg: 'linear-gradient(155deg, #6e5230 0%, #563f24 58%, #412f1a 100%)',
    spineBg: 'linear-gradient(180deg, #4a351e 0%, #342514 100%)',
    accentText: '#f9ebd2',
    badgeBg: 'rgba(249, 235, 210, 0.16)',
    borderTone: 'rgba(245, 226, 192, 0.22)',
    patternStroke: 'rgba(249, 235, 210, 0.10)'
  },
  {
    // Botanical Sage — 盾构隧道 / 工程计算工具
    coverBg: 'linear-gradient(155deg, #2d5a4a 0%, #22463a 58%, #18342b 100%)',
    spineBg: 'linear-gradient(180deg, #1c3b31 0%, #122921 100%)',
    accentText: '#daf4ea',
    badgeBg: 'rgba(218, 244, 234, 0.16)',
    borderTone: 'rgba(197, 238, 222, 0.22)',
    patternStroke: 'rgba(218, 244, 234, 0.10)'
  },
  {
    // Deep Cobalt — 工程任务包 / 场景方案
    coverBg: 'linear-gradient(155deg, #264170 0%, #1c3259 58%, #142442 100%)',
    spineBg: 'linear-gradient(180deg, #172a4b 0%, #0f1d36 100%)',
    accentText: '#dce9ff',
    badgeBg: 'rgba(220, 233, 255, 0.16)',
    borderTone: 'rgba(202, 221, 255, 0.22)',
    patternStroke: 'rgba(220, 233, 255, 0.10)'
  }
] as const

export function standardBucketFor(category: string): 'geotech' | 'monitoring' | 'survey' | 'local' {
  if (category === 'geotechnical' || category === 'foundation-pit') return 'geotech'
  if (category === 'metro-monitoring' || category === 'metro-protection' || category === 'deformation') return 'monitoring'
  if (category === 'local-regulation') return 'local'
  return 'survey'
}

const LOCAL_AUTHORITY_PALETTES: Record<StandardAuthorityTier, BookPalette> = {
  district: {
    coverBg: 'linear-gradient(155deg, #7c2d3d 0%, #61212f 58%, #471622 100%)',
    spineBg: 'linear-gradient(180deg, #521a26 0%, #3a111a 100%)',
    accentText: '#fde2e7',
    badgeBg: 'rgba(253, 226, 231, 0.18)',
    borderTone: 'rgba(251, 207, 216, 0.24)',
    patternStroke: 'rgba(253, 226, 231, 0.10)'
  },
  municipal: {
    coverBg: 'linear-gradient(155deg, #3c3474 0%, #2d265a 58%, #201a42 100%)',
    spineBg: 'linear-gradient(180deg, #26204c 0%, #191536 100%)',
    accentText: '#e6e1ff',
    badgeBg: 'rgba(230, 225, 255, 0.18)',
    borderTone: 'rgba(217, 209, 255, 0.24)',
    patternStroke: 'rgba(230, 225, 255, 0.10)'
  },
  provincial: {
    coverBg: 'linear-gradient(155deg, #1d574c 0%, #15433b 58%, #0e302a 100%)',
    spineBg: 'linear-gradient(180deg, #113831 0%, #0b2621 100%)',
    accentText: '#d4f6ee',
    badgeBg: 'rgba(212, 246, 238, 0.17)',
    borderTone: 'rgba(191, 240, 228, 0.24)',
    patternStroke: 'rgba(212, 246, 238, 0.10)'
  },
  national: {
    coverBg: 'linear-gradient(155deg, #1e4169 0%, #163252 58%, #0f233b 100%)',
    spineBg: 'linear-gradient(180deg, #122944 0%, #0b1b2e 100%)',
    accentText: '#d9ecff',
    badgeBg: 'rgba(217, 236, 255, 0.16)',
    borderTone: 'rgba(196, 224, 255, 0.22)',
    patternStroke: 'rgba(217, 236, 255, 0.10)'
  },
  internal: {
    coverBg: 'linear-gradient(155deg, #4b4640 0%, #3a3631 58%, #2a2723 100%)',
    spineBg: 'linear-gradient(180deg, #322f2b 0%, #23201d 100%)',
    accentText: '#efe9e1',
    badgeBg: 'rgba(239, 233, 225, 0.16)',
    borderTone: 'rgba(229, 220, 208, 0.22)',
    patternStroke: 'rgba(239, 233, 225, 0.10)'
  }
}

export function paletteForAuthorityTier(tier: StandardAuthorityTier): BookPalette {
  return LOCAL_AUTHORITY_PALETTES[tier] ?? LOCAL_AUTHORITY_PALETTES.internal
}

export function paletteForStandard(category: string): BookPalette {
  return STANDARD_PALETTES[standardBucketFor(category)]
}

export function paletteForWikiCategory(category?: string, slug?: string): BookPalette {
  const c = (category ?? '').toLowerCase()
  if (/监测|参考|场景指南/.test(c)) return WIKI_PALETTES[0]!
  if (/样板|方案|方法|规范/.test(c)) return WIKI_PALETTES[1]!
  if (/案例|城市更新/.test(c)) return WIKI_PALETTES[2]!
  if (/盾构|计算|工具/.test(c)) return WIKI_PALETTES[3]!
  if (/任务包|场景/.test(c)) return WIKI_PALETTES[4]!
  let hash = 0
  const seed = `${category ?? ''}:${slug ?? ''}`
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return WIKI_PALETTES[hash % WIKI_PALETTES.length]!
}

export function BookCoverCard({
  testId,
  palette,
  kicker,
  title,
  subtitle,
  footerLeft,
  footerBadge,
  offlineBadge,
  reviewedBadge,
  offlineLabel = '离线',
  reviewedLabel = '已复核',
  askLabel = '提问',
  onOpen,
  onAsk,
  askTestId,
  askAriaLabel,
  className = ''
}: {
  testId: string
  palette: BookPalette
  kicker: string
  title: string
  subtitle?: ReactNode
  footerLeft: string
  footerBadge?: string
  offlineBadge?: boolean
  reviewedBadge?: boolean
  offlineLabel?: string
  reviewedLabel?: string
  askLabel?: string
  onOpen: () => void
  onAsk?: () => void
  askTestId?: string
  askAriaLabel?: string
  className?: string
}): ReactElement {
  return (
    <article
      data-testid={testId}
      className={`group relative flex shrink-0 flex-col ${className}`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpen()
          }
        }}
        style={{
          background: palette.coverBg,
          borderColor: palette.borderTone
        }}
        className="relative flex h-[218px] w-full cursor-pointer select-none overflow-hidden rounded-l-[5px] rounded-r-[12px] border text-left text-white shadow-[0_8px_18px_-10px_rgba(15,23,42,0.55),3px_3px_0_0_rgba(15,23,42,0.12)] transition duration-200 ease-out hover:-translate-y-1.5 hover:shadow-[0_16px_28px_-12px_rgba(15,23,42,0.62),4px_4px_0_0_rgba(15,23,42,0.14)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {/* Left hardcover spine + binding groove */}
        <div
          aria-hidden="true"
          style={{ background: palette.spineBg }}
          className="relative h-full w-[13px] shrink-0 border-r border-white/18 shadow-[inset_-2px_0_4px_rgba(0,0,0,0.28)]"
        >
          <span className="absolute inset-y-0 right-0 w-[1px] bg-white/15" />
        </div>

        {/* Subtle architectural blueprint contour decoration */}
        <svg
          aria-hidden="true"
          viewBox="0 0 160 220"
          fill="none"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-90"
        >
          <circle cx="142" cy="186" r="56" stroke={palette.patternStroke} strokeWidth="1" />
          <circle cx="142" cy="186" r="36" stroke={palette.patternStroke} strokeWidth="1" />
          <line x1="22" y1="54" x2="146" y2="54" stroke={palette.patternStroke} strokeWidth="0.75" />
        </svg>

        {/* Right-edge subtle paper stack highlight */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-[5px] right-0 w-[3px] rounded-r bg-gradient-to-b from-white/30 via-white/15 to-white/25 opacity-60"
        />

        {/* Cover content */}
        <div className="relative z-10 flex min-w-0 flex-1 flex-col justify-between px-3.5 py-3.5">
          {/* Top foil header: full-width so standard codes like GB/T 50308-2017 display without truncation */}
          <div className="flex items-center justify-between gap-1.5">
            <span
              style={{
                backgroundColor: palette.badgeBg,
                color: palette.accentText
              }}
              className="max-w-full truncate rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tracking-tight"
            >
              {kicker}
            </span>
          </div>

          {/* Middle hero title */}
          <div className="my-auto py-2">
            <h3 className="line-clamp-3 break-words [overflow-wrap:anywhere] text-[13.5px] font-semibold leading-[1.42] tracking-[-0.01em] text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.22)]">
              {title}
            </h3>
            {subtitle ? (
              <p
                style={{ color: palette.accentText }}
                className="mt-1.5 line-clamp-2 text-[11px] leading-[1.45] opacity-80"
              >
                {subtitle}
              </p>
            ) : null}
          </div>

          {/* Bottom monograph footer */}
          <div className="flex items-center justify-between gap-1.5 border-t border-white/15 pt-2">
            <span
              style={{ color: palette.accentText }}
              className="truncate text-[10.5px] opacity-85"
            >
              {footerLeft}
            </span>
            {offlineBadge ? (
              <span
                title={offlineLabel}
                className={`inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-400/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-100 transition-opacity duration-150 ${onAsk ? 'group-hover:opacity-0 group-focus-within:opacity-0' : ''}`}
              >
                <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                {offlineLabel}
              </span>
            ) : reviewedBadge ? (
              <span className={`shrink-0 rounded bg-emerald-400/22 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-100 transition-opacity duration-150 ${onAsk ? 'group-hover:opacity-0 group-focus-within:opacity-0' : ''}`}>
                {reviewedLabel}
              </span>
            ) : footerBadge ? (
              <span className={`shrink-0 rounded bg-white/12 px-1.5 py-0.5 text-[9.5px] font-medium text-white/90 transition-opacity duration-150 ${onAsk ? 'group-hover:opacity-0 group-focus-within:opacity-0' : ''}`}>
                {footerBadge}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Tactile hover quick-ask button anchored on bottom-right corner without blocking cover open */}
      {onAsk ? (
        <button
          type="button"
          data-testid={askTestId}
          aria-label={askAriaLabel}
          title={askAriaLabel}
          onClick={(event) => {
            event.stopPropagation()
            onAsk()
          }}
          className="absolute bottom-2 right-2.5 z-20 inline-flex h-6 items-center gap-1 rounded-full border border-white/25 bg-slate-950/85 px-2.5 text-[10.5px] font-medium text-white opacity-0 shadow-md backdrop-blur-xs transition duration-150 hover:bg-accent focus-visible:opacity-100 group-hover:opacity-100"
        >
          <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
          <span>{askLabel}</span>
        </button>
      ) : null}
    </article>
  )
}

export function BookshelfRow({
  testId,
  icon,
  title,
  countLabel,
  headerExtra,
  viewAllLabel,
  onViewAll,
  viewAllTestId,
  children
}: {
  testId: string
  icon: ReactNode
  title: string
  countLabel?: string
  headerExtra?: ReactNode
  viewAllLabel?: string
  onViewAll?: () => void
  viewAllTestId?: string
  children: ReactNode
}): ReactElement {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  const syncScrollState = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    setCanScrollLeft(el.scrollLeft > 6)
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 6)
  }, [])

  useEffect(() => {
    syncScrollState()
    const el = scrollerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncScrollState())
    ro.observe(el)
    return () => ro.disconnect()
  }, [children, syncScrollState])

  const nudge = (delta: number): void => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' })
  }

  return (
    <section data-testid={testId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h2 className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ds-ink">
            {title}
          </h2>
          {countLabel ? (
            <span className="shrink-0 rounded-full bg-ds-subtle px-2 py-0.5 text-[11px] font-medium text-ds-muted">
              {countLabel}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {headerExtra}
          {onViewAll && viewAllLabel ? (
            <button
              type="button"
              data-testid={viewAllTestId}
              onClick={onViewAll}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-accent transition hover:bg-accent/10"
            >
              <span>{viewAllLabel}</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Bookshelf track + subtle left/right desktop scroll arrows + physical shelf ledge */}
      <div className="relative">
        {canScrollLeft ? (
          <button
            type="button"
            onClick={() => nudge(-540)}
            aria-label="向左滑动书架"
            className="absolute left-1 top-[92px] z-30 inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border bg-ds-card/95 text-ds-ink shadow-md transition hover:scale-105 hover:bg-ds-card"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}

        {canScrollRight ? (
          <button
            type="button"
            onClick={() => nudge(540)}
            aria-label="向右滑动书架"
            className="absolute right-1 top-[92px] z-30 inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border bg-ds-card/95 text-ds-ink shadow-md transition hover:scale-105 hover:bg-ds-card"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}

        <div
          ref={scrollerRef}
          onScroll={syncScrollState}
          className="ds-no-drag flex gap-4 overflow-x-auto px-1 pb-3 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {children}
        </div>

        {/* Minimalist architectural shelf ledge */}
        <div
          aria-hidden="true"
          className="h-[8px] w-full rounded-full bg-gradient-to-b from-ds-border/75 via-ds-subtle to-transparent shadow-[0_3px_10px_-3px_rgba(15,23,42,0.18)] dark:from-white/12 dark:via-white/[0.04]"
        />
      </div>
    </section>
  )
}
