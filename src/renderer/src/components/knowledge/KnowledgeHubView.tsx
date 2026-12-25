import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus2,
  Globe,
  Loader2,
  MessageSquarePlus,
  Search,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { PublicKbDocDrawer, type PublicKbDocRequest } from './PublicKbDocDrawer'
import { KnowledgeAssistantSidebar, type KnowledgeQaContext } from './KnowledgeAssistantSidebar'
import {
  listKnowledgeAssistantThreads,
  readKnowledgeThreadRegistry
} from '../../knowledge/knowledge-thread-registry'

type StandardClauseDto = {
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

type ActiveStandardDto = {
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

type SupersededStandardDto = {
  code: string
  baseCode: string
  title: string
  supersededBy: string
  replacementTitle: string
  reason: string
}

type StandardsCatalogResponse = {
  catalogVersion: string
  totalStandards: number
  totalClauses: number
  standards: ActiveStandardDto[]
  supersededStandards: SupersededStandardDto[]
}

type PublicKbSearchItem = {
  slug: string
  title: string
  url: string
  snippet: string
  category?: string
  reviewStatus: 'reviewed' | 'unreviewed' | 'rejected' | 'unknown'
  evidenceEligible: boolean
  sources: Array<{ title: string }>
  score: number
}

type KnowledgeSearchResponse = {
  query: string
  publicKb: {
    source: string
    total: number
    filteredOutNoise: number
    results: PublicKbSearchItem[]
  }
  offlineStandards: {
    totalMatches: number
    supersededWarning?: {
      queriedCode: string
      supersededBy: string
      replacementTitle: string
      message: string
    }
    matches: Array<StandardClauseDto & { canonicalCitation: string; relevanceScore: number }>
  }
}

type HubTab = 'all' | 'standards' | 'wiki' | 'superseded'
type CategoryBucket = 'all' | 'geotech' | 'monitoring' | 'survey' | 'local'

const QUICK_TOPICS_ZH = ['基坑抗隆起', '地保监测控制值', 'CPIII 精测网', '盾构穿越快报', '边坡毕肖普', '上海软土基坑'] as const
const QUICK_TOPICS_EN = ['Foundation pit heave', 'Metro protection monitoring', 'CPIII control network', 'Shield crossing', 'Slope Bishop', 'Shanghai soft clay'] as const

function categoryBucketFor(category: string): Exclude<CategoryBucket, 'all'> {
  if (category === 'geotechnical' || category === 'foundation-pit') return 'geotech'
  if (category === 'metro-monitoring' || category === 'metro-protection' || category === 'deformation') return 'monitoring'
  if (category === 'local-regulation') return 'local'
  return 'survey'
}

const TOLERANCE_LABELS_ZH: Record<string, string> = {
  grade1Gamma0: '一级重要性系数 γ₀',
  grade2Gamma0: '二级重要性系数 γ₀',
  grade3Gamma0: '三级重要性系数 γ₀',
  embedmentKeGrade1: '一级嵌固安全系数 Ke',
  overallSlideKsGrade1: '一级整体滑移 Ks',
  overallSlideKsGrade2: '二级整体滑移 Ks',
  heaveKbGrade1: '一级抗隆起 Kb',
  heaveKbGrade2: '二级抗隆起 Kb',
  burstSafetyMin: '抗突涌安全系数',
  seepageGrade1: '一级渗透稳定系数',
  cutoffCurtainEmbedM: '截水帷幕插入深度',
  grade1SlopeFsMin: '一级边坡安全系数 Fs',
  grade2SlopeFsMin: '二级边坡安全系数 Fs',
  grade3SlopeFsMin: '三级边坡安全系数 Fs',
  wallDeflectionMaxMm: '围护墙最大侧移',
  wallDeflectionRatio: '围护墙侧移比',
  wallLateralMaxRatio: '地下墙最大侧移比',
  groundSettlementMaxRatio: '地表最大沉降比',
  warningPct: '预警比例',
  alarmPct: '报警比例',
  tunnelDispControlMm: '隧道位移控制值',
  tunnelRateControlMmPerDay: '隧道变形速率控制',
  crossingAutoFreq: '穿越加密频率',
  tunnelSectionSpacingM: '隧道监测断面间距',
  crossingCoreSpacingM: '穿越核心区间距',
  benchmarkMinDistanceM: '基准点距影响区',
  unbracedExposureMaxHr: '无支撑暴露限时',
  outsideWaterRateMaxMmPerDay: '坑外水位速率限值',
  outsideWaterDrawdownMaxMm: '坑外水位累计降深',
  pileTopLateralMaxRatio: '桩顶水平位移比',
  pileTopLateralMaxMm: '桩顶水平位移限值',
  nearMetroStrictMaxMm: '临近地铁从严限值',
  anchorForceLossWarnPct: '锚杆轴力损失预警',
  pileTopRateWarnMmPerDay: '桩顶速率预警',
  grade1HeaveSafetyFactorMin: '一级抗隆起安全系数',
  grade2HeaveSafetyFactorMin: '二级抗隆起安全系数',
  pipingSafetyFactorMin: '抗突涌安全系数',
  excavationFreqMin: '开挖期监测频率',
  deepPitThresholdM: '深基坑判定深度',
  edgeNoSurchargeZoneM: '坑边禁堆载范围',
  typicalGroundSurchargeMaxKpa: '地面超载限值',
  consecutiveWarnDays: '连续预警触发天数',
  alarmRatioPct: '报警触发比例',
  intensifiedFreqPerDay: '加密观测频率'
}

function formatToleranceLabel(key: string, zh: boolean): string {
  if (zh && TOLERANCE_LABELS_ZH[key]) return TOLERANCE_LABELS_ZH[key]
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\bMm\b/g, '(mm)')
    .replace(/\bPct\b/g, '(%)')
    .replace(/\bM\b/g, '(m)')
}

function categoryDotClass(category?: string): string {
  const c = (category ?? '').toLowerCase()
  if (/标准|规范|强条|standard/.test(c)) return 'bg-emerald-500'
  if (/样板|方案|模板|scheme|tender/.test(c)) return 'bg-violet-500'
  if (/案例|项目|case/.test(c)) return 'bg-amber-500'
  if (/场景|监测|scenario|monitoring/.test(c)) return 'bg-sky-500'
  return 'bg-ds-faint'
}

/** Strip raw Markdown/ASCII box-drawing noise from public KB snippets for editorial scannability. */
export function cleanWikiSnippet(raw: string): string {
  if (!raw) return ''
  let text = raw
    // Drop decorative ASCII diagram banners like `···←─── 保护范围 ───→` and circle-line chains like `○──○──○`
    .replace(/[·.…]*\s*←[─━═-]+[^→\n]{0,24}[─━═-]+→/g, ' ')
    .replace(/[○●□■◇△▽](?:\s*[─━═-]+\s*[○●□■◇△▽])+/g, ' ')
    // Replace Unicode box-drawing / diagram pipe clusters (`│ │ │`, `┌──┐`, `○ ○`, `◇`) with a clean separator
    .replace(/(?:\s*[\u2500-\u257F○●◎◇◆□■△▲▽▼←→↑↓↔↕]+\s*)+/g, ' · ')
    // Strip Starlight admonition fences, headings, blockquote prefixes, horizontal rules, markdown emphasis
    .replace(/:::(?:caution|warning|danger|tip|note|info)[^\n]*/gi, ' ')
    .replace(/:::/g, ' ')
    .replace(/(^|\s)>+\s*/g, '$1')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)---+(?=\s|$)/g, ' ')
    .replace(/[*_`]+/g, '')
    // Strip pipe separators from flattened markdown tables
    .replace(/\s*\|\s*/g, ' · ')
    // Clean colon-followed-by-dot artifacts (`分类如下： · 数据`) and dangling ellipsis/clause shards
    .replace(/([：:])\s*·\s*/g, '$1 ')
    .replace(/^[…·.\-\s]+(?=(?:\d+(?:\.\d+)*[、,，.\s]|[\u4e00-\u9fffA-Za-z]))/, '')
    .replace(/\s*·\s*(?:·\s*)+/g, ' · ')
    .replace(/\s*·\s*([….]*)\s*$/, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.startsWith('· ')) text = text.slice(2).trim()
  return text || raw.trim()
}

export function extractHighlightTerms(query: string): string[] {
  const cleaned = query.trim()
  if (!cleaned) return []
  const parts = cleaned
    .split(/[\s,，、/]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
  const unique = [...new Set([cleaned, ...parts])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 6)
  return unique
}

function renderHighlightedSnippet(text: string, query: string): ReactElement | string {
  const terms = extractHighlightTerms(query)
  if (terms.length === 0) return text
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi')
  const segments = text.split(regex)
  if (segments.length <= 1) return text
  return (
    <>
      {segments.map((seg, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            data-testid="kb-snippet-highlight"
            className="rounded bg-accent/15 px-0.5 font-medium text-ds-ink dark:bg-accent/28 dark:text-sky-100"
          >
            {seg}
          </mark>
        ) : (
          <span key={idx}>{seg}</span>
        )
      )}
    </>
  )
}

// Module-level session cache eliminates the cold reload flash & vertical layout jump
// when navigating back to Knowledge Hub.
let cachedStandardsCatalog: StandardsCatalogResponse | null = null
let cachedFeaturedWiki: PublicKbSearchItem[] | null = null

export function resetKnowledgeHubCacheForTests(): void {
  cachedStandardsCatalog = null
  cachedFeaturedWiki = null
}

export function KnowledgeHubView({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onAskInChat,
  onOpenChatThread,
  onInsertToWrite
}: {
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  onAskInChat?: (prompt: string) => void
  onOpenChatThread?: (threadId: string) => void
  onInsertToWrite: (markdown: string) => boolean
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [tab, setTab] = useState<HubTab>('all')
  const [categoryFilter, setCategoryFilter] = useState<CategoryBucket>('all')
  const [onlyReviewed, setOnlyReviewed] = useState(false)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<StandardsCatalogResponse | null>(() => cachedStandardsCatalog)
  const [catalogLoading, setCatalogLoading] = useState(() => cachedStandardsCatalog === null)
  const [searchResult, setSearchResult] = useState<KnowledgeSearchResponse | null>(null)
  const [searching, setSearching] = useState(false)
  const [expandedCodes, setExpandedCodes] = useState<Record<string, boolean>>({
    'JGJ 120-2012': true,
    'DB33/T 1139-2017': true
  })
  const [activeDoc, setActiveDoc] = useState<PublicKbDocRequest | null>(null)
  const [qaOpen, setQaOpen] = useState(false)
  const [qaContext, setQaContext] = useState<KnowledgeQaContext | null>(null)
  const [qaDraft, setQaDraft] = useState('')
  const [qaFocusNonce, setQaFocusNonce] = useState(0)
  const [qaRegistryTick, setQaRegistryTick] = useState(0)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchNonceRef = useRef(0)

  const savedQaCount = useMemo(() => {
    void qaRegistryTick
    return listKnowledgeAssistantThreads(readKnowledgeThreadRegistry()).length
  }, [qaRegistryTick])

  const openKnowledgeQa = useCallback((ctx: KnowledgeQaContext | null, initialPrompt: string) => {
    setActiveDoc(null)
    setQaContext(ctx)
    setQaDraft(initialPrompt)
    setQaOpen(true)
    setQaFocusNonce((n) => n + 1)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (!typing && event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (cachedStandardsCatalog) return
    let active = true
    setCatalogLoading(true)
    void Promise.resolve()
      .then(() => rendererRuntimeClient.runtimeRequest('/v1/knowledge/standards', 'GET'))
      .then((res) => {
        if (!active || !res.ok) return
        const parsed = JSON.parse(res.body) as StandardsCatalogResponse
        cachedStandardsCatalog = parsed
        setCatalog(parsed)
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setCatalogLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const runSearch = useCallback(async (q: string, reviewedOnly: boolean) => {
    const trimmed = q.trim()
    const nonce = ++searchNonceRef.current
    if (!trimmed) {
      setSearchResult(null)
      setSearching(false)
      return
    }
    setSearching(true)
    try {
      const path = `/v1/knowledge/search?q=${encodeURIComponent(trimmed)}&limit=10&domain=engineering${reviewedOnly ? '&onlyReviewed=true' : ''}`
      const res = await rendererRuntimeClient.runtimeRequest(path, 'GET')
      if (nonce !== searchNonceRef.current) return
      if (res.ok) {
        setSearchResult(JSON.parse(res.body) as KnowledgeSearchResponse)
      }
    } catch {
      // Offline mode still preserves local standards browsing
    } finally {
      if (nonce === searchNonceRef.current) setSearching(false)
    }
  }, [])

  // Debounced live search when typing so Wiki + Standards filter smoothly without requiring Enter
  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setSearchResult(null)
      setSearching(false)
      return
    }
    const timer = window.setTimeout(() => {
      void runSearch(trimmed, onlyReviewed)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [onlyReviewed, query, runSearch])

  // Preload featured engineering wiki entries with session cache + fixed-height skeleton so initial load never jumps
  const [featuredWiki, setFeaturedWiki] = useState<PublicKbSearchItem[]>(() => cachedFeaturedWiki ?? [])
  const [featuredWikiLoading, setFeaturedWikiLoading] = useState(() => cachedFeaturedWiki === null)
  useEffect(() => {
    if (cachedFeaturedWiki !== null) return
    let active = true
    setFeaturedWikiLoading(true)
    void Promise.resolve()
      .then(() =>
        rendererRuntimeClient.runtimeRequest(
          `/v1/knowledge/search?q=${encodeURIComponent('轨道交通保护区 基坑 监测')}&limit=8&domain=engineering`,
          'GET'
        )
      )
      .then((res) => {
        if (!active || !res.ok) return
        const data = JSON.parse(res.body) as KnowledgeSearchResponse
        const items = data.publicKb?.results ?? []
        cachedFeaturedWiki = items
        setFeaturedWiki(items)
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setFeaturedWikiLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const showNotice = (msg: string): void => {
    setNotice(msg)
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3_000)
  }

  const handleCopy = (id: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1_500)
    }).catch(() => undefined)
  }

  const handleInsertMarkdown = (markdown: string): void => {
    const inserted = onInsertToWrite(markdown)
    showNotice(
      inserted
        ? t('knowledgeInsertedIntoWrite', zh ? '已插入当前写作文档，可继续编辑。' : 'Inserted into active Write document.')
        : t('knowledgeOpenedWriteHint', zh ? '已切换至写作工作台，请先打开或新建文档后再插入。' : 'Switched to Write workspace; open or create a document to insert.')
    )
  }

  const filteredStandards = useMemo(() => {
    const all = catalog?.standards ?? []
    const needle = query.trim().toLowerCase()
    return all.filter((std) => {
      if (categoryFilter !== 'all' && categoryBucketFor(std.category) !== categoryFilter) return false
      if (!needle) return true
      const haystack = [
        std.code,
        std.title,
        ...(std.clauses ?? []).flatMap((c) => [c.section, c.summary, ...c.keywords])
      ].join(' ').toLowerCase()
      return haystack.includes(needle)
    })
  }, [catalog, categoryFilter, query])

  const filteredSuperseded = useMemo(() => {
    const all = catalog?.supersededStandards ?? []
    const needle = query.trim().toLowerCase()
    if (!needle) return all
    return all.filter((item) =>
      `${item.code} ${item.title} ${item.supersededBy} ${item.replacementTitle} ${item.reason}`.toLowerCase().includes(needle)
    )
  }, [catalog, query])

  const wikiList = useMemo(() => {
    const raw = query.trim() ? (searchResult?.publicKb?.results ?? []) : featuredWiki
    return onlyReviewed ? raw.filter((item) => item.reviewStatus === 'reviewed') : raw
  }, [featuredWiki, onlyReviewed, query, searchResult])

  const quickTopics = zh ? QUICK_TOPICS_ZH : QUICK_TOPICS_EN
  const categoryPills: Array<{ id: CategoryBucket; label: string }> = [
    { id: 'all', label: t('knowledgeCatAll', zh ? '全部专业' : 'All domains') },
    { id: 'geotech', label: t('knowledgeCatGeotech', zh ? '岩土与基坑' : 'Geotech & Pits') },
    { id: 'monitoring', label: t('knowledgeCatMonitoring', zh ? '轨交与变形监测' : 'Rail & Monitoring') },
    { id: 'survey', label: t('knowledgeCatSurvey', zh ? '控制网与测绘' : 'Surveying') },
    { id: 'local', label: t('knowledgeCatLocal', zh ? '地方规程' : 'Regional Codes') }
  ]

  const visibleWikiCards = useMemo(() => {
    if (tab === 'all' && !query.trim()) return wikiList.slice(0, 6)
    return wikiList
  }, [query, tab, wikiList])

  return (
    <div
      data-testid="knowledge-hub-view"
      className="ds-opaque-work-surface ds-no-drag flex h-full min-h-0 flex-1 flex-col bg-ds-main text-ds-ink"
    >
      <header className="shrink-0 bg-ds-card">
        <div className="ds-drag flex h-12 flex-nowrap items-center justify-between gap-3 border-b border-ds-border-muted px-4 md:px-6">
          <div
            className={`flex min-w-0 items-center gap-2.5 ${
              leftSidebarCollapsed && onToggleLeftSidebar ? 'ds-window-controls-safe-inset' : ''
            }`}
          >
            {leftSidebarCollapsed && onToggleLeftSidebar ? (
              <SidebarTitlebarToggleButton
                onClick={onToggleLeftSidebar}
                title={t('sidebarExpand')}
                ariaLabel={t('sidebarExpand')}
              />
            ) : null}
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h1 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
              {t('knowledgeHubTitle', zh ? '工程知识库 · 睿典' : 'Engineering Knowledge Base')}
            </h1>
            <span className="hidden shrink-0 rounded-md bg-emerald-600/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 lg:inline-flex">
              {zh
                ? `${catalog?.totalStandards ?? 24} 部规范 · ${catalog?.totalClauses ?? 80} 条文 · 703+ 百科`
                : `${catalog?.totalStandards ?? 24} Standards · ${catalog?.totalClauses ?? 80} Clauses · 703+ Docs`}
            </span>
          </div>

          <div className="ds-no-drag flex shrink-0 items-center gap-2">
            <div
              role="tablist"
              aria-label={t('knowledgeTabsAria', zh ? '知识库视图切换' : 'Knowledge base sections')}
              className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5"
            >
              {([
                ['all', t('knowledgeTabAll', zh ? '全部' : 'All')],
                ['standards', t('knowledgeTabStandards', { count: catalog?.totalStandards ?? 24, defaultValue: `权威规范 (${catalog?.totalStandards ?? 24})` })],
                ['wiki', t('knowledgeTabWiki', zh ? '官方百科 (703+)' : 'Public Wiki (703+)')],
                ['superseded', t('knowledgeTabSuperseded', { count: catalog?.supersededStandards.length ?? 12, defaultValue: `废止对照 (${catalog?.supersededStandards.length ?? 12})` })]
              ] as Array<[HubTab, string]>).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  data-testid={`knowledge-tab-${id}`}
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={`h-7 whitespace-nowrap rounded-md px-2.5 text-[12px] font-medium transition ${
                    tab === id
                      ? 'bg-ds-card text-ds-ink shadow-xs'
                      : 'text-ds-muted hover:text-ds-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              data-testid="knowledge-qa-toggle-btn"
              aria-pressed={qaOpen}
              onClick={() => setQaOpen((prev) => !prev)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-medium transition ${
                qaOpen
                  ? 'border-accent/45 bg-accent/12 text-accent'
                  : 'border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{zh ? '知识问答' : 'Q&A'}</span>
              {savedQaCount > 0 ? (
                <span className="rounded bg-accent/15 px-1.5 py-0.2 text-[10.5px] font-semibold tabular-nums text-accent">
                  {savedQaCount}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="ds-no-drag border-b border-ds-border-muted bg-ds-card/80 px-4 py-2.5 md:px-6">
          <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2">
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void runSearch(query, onlyReviewed)
              }}
            >
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  role="searchbox"
                  data-testid="knowledge-hub-search-input"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={t('knowledgeSearchAria', zh ? '检索规范编号、条款限值或官网工程知识库' : 'Search standards, clauses, or public engineering KB')}
                  placeholder={t(
                    'knowledgeSearchPlaceholder',
                    zh ? '搜索规范号、条款限值或工程关键词，如：JGJ 120 抗隆起、DB33/T 1139、CPIII 限差…' : 'Search standard code, tolerance, or topic (e.g. JGJ 120 heave, DB33/T 1139, CPIII)…'
                  )}
                  className="h-9 w-full rounded-xl border border-ds-border bg-ds-main pl-9 pr-9 text-[13px] text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent focus:ring-2 focus:ring-accent/15"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('')
                      setSearchResult(null)
                    }}
                    aria-label={t('knowledgeClearSearch', zh ? '清空检索词' : 'Clear search')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <button
                type="submit"
                data-testid="knowledge-hub-search-submit"
                disabled={searching || !query.trim()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[12.5px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
                {t('knowledgeSearchBtn', zh ? '搜索' : 'Search')}
              </button>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-ds-border bg-ds-main px-3 text-[12px] text-ds-muted">
                <input
                  type="checkbox"
                  checked={onlyReviewed}
                  onChange={(event) => {
                    const next = event.target.checked
                    setOnlyReviewed(next)
                    if (query.trim()) void runSearch(query, next)
                  }}
                />
                <span>{t('knowledgeOnlyReviewed', zh ? '仅看已复核' : 'Reviewed only')}</span>
              </label>
            </form>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-ds-faint">{zh ? '常用主题：' : 'Topics:'}</span>
              {quickTopics.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => {
                    setQuery(topic)
                    void runSearch(topic, onlyReviewed)
                  }}
                  className="rounded-full border border-ds-border-muted bg-ds-subtle px-2.5 py-0.5 text-[11px] text-ds-muted transition hover:border-accent/40 hover:text-accent"
                >
                  {topic}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      {notice ? (
        <div role="status" className="ds-no-drag mx-auto mt-2.5 w-full max-w-[1200px] px-4 md:px-6">
          <div className="flex items-center justify-between rounded-xl border border-emerald-300/70 bg-emerald-50/85 px-3.5 py-2 text-[12.5px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/35 dark:text-emerald-200">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label={t('close', zh ? '关闭提示' : 'Dismiss')}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      <div className="ds-no-drag flex min-h-0 flex-1 overflow-hidden">
        <main
          data-testid="knowledge-hub-scroll-area"
          className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 md:px-6"
        >
          <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6">
          {searchResult?.offlineStandards.supersededWarning ? (
            <div
              data-testid="knowledge-superseded-search-alert"
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50/90 px-4 py-3 text-[12.5px] text-rose-950 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                <div>
                  <div className="font-semibold">
                    {zh
                      ? `已废止标准预警：${searchResult.offlineStandards.supersededWarning.queriedCode} → 现行替代：${searchResult.offlineStandards.supersededWarning.supersededBy}《${searchResult.offlineStandards.supersededWarning.replacementTitle}》`
                      : `Superseded standard: ${searchResult.offlineStandards.supersededWarning.queriedCode} → ${searchResult.offlineStandards.supersededWarning.supersededBy}`}
                  </div>
                  <p className="mt-0.5 text-[12px] opacity-90">{searchResult.offlineStandards.supersededWarning.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    'superseded-banner',
                    `《${searchResult.offlineStandards.supersededWarning!.replacementTitle}》（${searchResult.offlineStandards.supersededWarning!.supersededBy}）`
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-300 bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover dark:border-rose-500/40"
              >
                {copiedId === 'superseded-banner' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedId === 'superseded-banner' ? t('citationAuditCopied', zh ? '已复制' : 'Copied') : t('citationAuditCopyReplacement', zh ? '复制替代标准' : 'Copy replacement')}
              </button>
            </div>
          ) : null}

          {/* Official Public Wiki (703+ docs) Section */}
          {(tab === 'all' || tab === 'wiki') ? (
            <section data-testid="knowledge-wiki-section" className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                  <h2 className="text-[14px] font-semibold text-ds-ink">
                    {query.trim()
                      ? (zh ? `官方工程知识库检索结果（${wikiList.length} 篇）` : `Public Engineering Wiki Matches (${wikiList.length})`)
                      : (zh ? '官方工程知识库精选（kb.railwise.cn · 703+ 篇）' : 'Featured Engineering Wiki (kb.railwise.cn · 703+ docs)')}
                  </h2>
                </div>
                {searchResult?.publicKb.source === 'unavailable' ? (
                  <span data-testid="knowledge-wiki-offline-pill" className="rounded bg-amber-600/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    {zh ? '官网百科离线 · 已降级为本地 24 部权威规范' : 'Public Wiki offline · offline standards ready'}
                  </span>
                ) : searchResult?.publicKb.source === 'stale-cache' ? (
                  <span data-testid="knowledge-wiki-offline-pill" className="rounded bg-amber-600/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    {zh ? '弱网缓存命中' : 'Cached offline snapshot'}
                  </span>
                ) : searchResult?.publicKb.filteredOutNoise ? (
                  <span className="text-[11px] text-ds-faint">
                    {zh ? `已自动过滤 ${searchResult.publicKb.filteredOutNoise} 条非工程噪声` : `Filtered ${searchResult.publicKb.filteredOutNoise} non-engineering hits`}
                  </span>
                ) : null}
              </div>

              {featuredWikiLoading && !query.trim() && visibleWikiCards.length === 0 ? (
                <div
                  data-testid="knowledge-wiki-skeleton"
                  aria-busy="true"
                  className="grid grid-cols-1 gap-3 md:grid-cols-2"
                >
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <div
                      key={idx}
                      className="flex min-h-[146px] flex-col justify-between rounded-xl border border-ds-border-muted bg-ds-card p-4"
                    >
                      <div className="space-y-2">
                        <div className="h-4 w-3/4 animate-pulse rounded bg-ds-subtle" />
                        <div className="h-3 w-full animate-pulse rounded bg-ds-subtle/80" />
                        <div className="h-3 w-5/6 animate-pulse rounded bg-ds-subtle/80" />
                      </div>
                      <div className="flex items-center justify-between border-t border-ds-border-muted/50 pt-2.5">
                        <div className="h-3 w-24 animate-pulse rounded bg-ds-subtle" />
                        <div className="h-6 w-28 animate-pulse rounded bg-ds-subtle" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : visibleWikiCards.length === 0 ? (
                <div className="rounded-xl border border-ds-border-muted bg-ds-card px-4 py-6 text-center text-[12.5px] text-ds-muted">
                  {searching
                    ? (zh ? '正在检索 kb.railwise.cn…' : 'Searching kb.railwise.cn…')
                    : (zh ? '未命中官方百科条目（离线时可继续浏览下方 24 部离线权威规范）。' : 'No public Wiki hits (offline standards remain available below).')}
                </div>
              ) : (
                <>
                  <div className={`grid grid-cols-1 gap-3 ${qaOpen ? 'xl:grid-cols-2' : 'md:grid-cols-2'}`}>
                    {visibleWikiCards.map((item) => (
                      <article
                        key={item.slug}
                        data-testid={`kb-wiki-card-${item.slug}`}
                        className="flex min-h-[146px] flex-col justify-between rounded-xl border border-ds-border bg-ds-card p-4 transition hover:border-accent/45"
                      >
                        <div
                          onClick={() => setActiveDoc({ slug: item.slug, title: item.title, url: item.url, reviewStatus: item.reviewStatus })}
                          className="cursor-pointer"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setActiveDoc({ slug: item.slug, title: item.title, url: item.url, reviewStatus: item.reviewStatus })
                              }}
                              className="text-left text-[13.5px] font-semibold text-ds-ink hover:text-accent"
                            >
                              {item.title}
                            </button>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                                item.reviewStatus === 'reviewed'
                                  ? 'bg-emerald-600/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                  : 'bg-amber-600/12 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                              }`}
                            >
                              {item.reviewStatus === 'reviewed'
                                ? (zh ? '已复核' : 'Reviewed')
                                : (zh ? '待复核' : 'Unreviewed')}
                            </span>
                          </div>
                          <p data-testid={`kb-wiki-snippet-${item.slug}`} className="mt-1.5 line-clamp-3 text-[12px] leading-5 text-ds-muted">
                            {renderHighlightedSnippet(cleanWikiSnippet(item.snippet), query)}
                          </p>
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-ds-border-muted/60 pt-2.5">
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] text-ds-faint">
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${categoryDotClass(item.category)}`} aria-hidden="true" />
                            <span className="truncate">{item.category || item.slug}</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`kb-wiki-read-${item.slug}`}
                              onClick={() => setActiveDoc({ slug: item.slug, title: item.title, url: item.url, reviewStatus: item.reviewStatus })}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                            >
                              <BookOpen className="h-3 w-3" aria-hidden="true" />
                              {zh ? '应用内阅读' : 'Read in app'}
                            </button>
                            <button
                              type="button"
                              data-testid={`kb-wiki-ask-${item.slug}`}
                              onClick={() =>
                                openKnowledgeQa(
                                  {
                                    kind: 'wiki',
                                    title: item.title,
                                    subtitle: item.category || item.slug,
                                    url: item.url,
                                    excerpt: cleanWikiSnippet(item.snippet)
                                  },
                                  zh
                                    ? `请结合 RailWise 官方知识库条目《${item.title}》（${item.url}），为我详细解读其中的关键技术要求与现场应用要点。`
                                    : `Please explain the key engineering requirements from RailWise KB doc "${item.title}" (${item.url}).`
                                )
                              }
                              aria-label={`${zh ? '带此资料提问' : 'Ask about doc'}: ${item.title}`}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-accent/35 bg-accent/8 px-2.5 text-[11.5px] font-medium text-accent transition hover:bg-accent/15"
                            >
                              <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
                              {zh ? '提问' : 'Ask'}
                            </button>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                  {tab === 'all' && !query.trim() && wikiList.length > 6 ? (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setTab('wiki')}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
                      >
                        {zh ? '查看全部官方百科（703+ 篇）' : 'Browse all Public Wiki docs (703+)'}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          {/* Offline Authoritative Standards (23 Active + Quantitative Tolerances) */}
          {(tab === 'all' || tab === 'standards') ? (
            <section data-testid="knowledge-standards-section" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <h2 className="text-[14px] font-semibold text-ds-ink">
                    {zh
                      ? `离线权威规范与定量限值库（${filteredStandards.length} 部 · 断网可用）`
                      : `Offline Authoritative Standards & Tolerances (${filteredStandards.length})`}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {categoryPills.map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      data-testid={`knowledge-cat-${pill.id}`}
                      onClick={() => setCategoryFilter(pill.id)}
                      className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition ${
                        categoryFilter === pill.id
                          ? 'bg-accent text-white'
                          : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {catalogLoading ? (
                <div className="flex items-center gap-2 py-8 text-[13px] text-ds-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
                  <span>{zh ? '正在加载离线规范目录…' : 'Loading offline standards catalog…'}</span>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {filteredStandards.map((std) => {
                    const isOpen = Boolean(expandedCodes[std.code] || query.trim())
                    const canonical = `《${std.title}》（${std.code}）`
                    return (
                      <article
                        key={std.code}
                        data-testid={`kb-standard-card-${std.code}`}
                        className="overflow-hidden rounded-xl border border-ds-border bg-ds-card"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setExpandedCodes((prev) => ({ ...prev, [std.code]: !isOpen }))}
                            aria-expanded={isOpen}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {isOpen ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-ds-muted" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-ds-muted" aria-hidden="true" />
                            )}
                            <span className="shrink-0 rounded-md bg-emerald-600/12 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                              {std.code}
                            </span>
                            <span className="truncate text-[13.5px] font-semibold text-ds-ink">《{std.title}》</span>
                            <span className="shrink-0 text-[11px] text-ds-faint">
                              {zh ? `${std.clauseCount} 条核心条文` : `${std.clauseCount} clauses`}
                              {std.effectiveDate ? ` · ${std.effectiveDate}` : ''}
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleCopy(std.code, canonical)}
                              aria-label={`${zh ? '复制规范名称' : 'Copy standard'}: ${canonical}`}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border px-2 text-[11.5px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                            >
                              {copiedId === std.code ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                              {copiedId === std.code ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
                            </button>
                            <button
                              type="button"
                              data-testid={`kb-standard-insert-${std.code}`}
                              onClick={() => {
                                const topClause = std.clauses?.[0]
                                handleInsertMarkdown(
                                  topClause
                                    ? `\n- 依据 **${canonical}** 第 ${topClause.section} 条：${topClause.summary}\n`
                                    : `\n- 依据 **${canonical}** 执行。\n`
                                )
                              }}
                              aria-label={`${zh ? '插入当前写作文档' : 'Insert into Write'}: ${canonical}`}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border px-2 text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
                            >
                              <FilePlus2 className="h-3 w-3" aria-hidden="true" />
                              {zh ? '插入文档' : 'Insert'}
                            </button>
                            <button
                              type="button"
                              data-testid={`kb-standard-ask-${std.code}`}
                              onClick={() =>
                                openKnowledgeQa(
                                  {
                                    kind: 'standard',
                                    title: canonical,
                                    subtitle: std.effectiveDate ? `${std.clauseCount} 条核心条文 · ${std.effectiveDate}` : `${std.clauseCount} 条核心条文`
                                  },
                                  zh
                                    ? `请依据现行规范 ${canonical}，梳理本规范在工程监测与基坑支护中的核心控制指标与实操核查要点。`
                                    : `Summarize the key quantitative tolerances and engineering checkpoints in ${canonical}.`
                                )
                              }
                              aria-label={`${zh ? '带此规范提问' : 'Ask about standard'}: ${canonical}`}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-accent/35 bg-accent/8 px-2.5 text-[11.5px] font-medium text-accent transition hover:bg-accent/15"
                            >
                              <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
                              {zh ? '提问' : 'Ask'}
                            </button>
                          </div>
                        </div>

                        {isOpen && std.clauses?.length ? (
                          <ul className="divide-y divide-ds-border-muted/60 border-t border-ds-border-muted bg-ds-main/40 px-4 py-1">
                            {std.clauses.map((clause) => {
                              const clauseCitation = `《${std.title}》（${std.code}）第 ${clause.section} 条：${clause.summary}`
                              return (
                                <li key={clause.id} className="group flex flex-col gap-1.5 py-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="rounded bg-ds-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ds-ink ring-1 ring-ds-border-muted">
                                        {zh ? `第 ${clause.section} 条` : `§ ${clause.section}`}
                                      </span>
                                      {clause.mandatory ? (
                                        <span className="rounded bg-rose-600/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                                          {zh ? '强制性 / 红线条文' : 'Mandatory'}
                                        </span>
                                      ) : null}
                                      {clause.tolerances ? (
                                        <div className="flex flex-wrap items-center gap-1">
                                          {Object.entries(clause.tolerances).map(([k, v]) => (
                                            <span
                                              key={k}
                                              className="rounded bg-sky-600/10 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-800 dark:bg-sky-500/20 dark:text-sky-200"
                                            >
                                              {formatToleranceLabel(k, zh)}：<span className="font-mono">{String(v)}</span>
                                            </span>
                                          ))}
                                        </div>
                                      ) : null}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1 opacity-85 transition group-hover:opacity-100">
                                      <button
                                        type="button"
                                        data-testid={`kb-clause-copy-${clause.id}`}
                                        onClick={() => handleCopy(`clause:${clause.id}`, clauseCitation)}
                                        aria-label={`${zh ? '复制该条文' : 'Copy clause'}: ${std.code} ${clause.section}`}
                                        className="inline-flex h-6 items-center gap-1 rounded border border-ds-border bg-ds-card px-1.5 text-[10.5px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                                      >
                                        {copiedId === `clause:${clause.id}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                                        {copiedId === `clause:${clause.id}` ? (zh ? '已复制' : 'Copied') : (zh ? '复制条文' : 'Copy')}
                                      </button>
                                      <button
                                        type="button"
                                        data-testid={`kb-clause-insert-${clause.id}`}
                                        onClick={() => handleInsertMarkdown(`\n- 依据 **${canonical}** 第 ${clause.section} 条：${clause.summary}\n`)}
                                        aria-label={`${zh ? '插入该条文到当前写作文档' : 'Insert clause into Write'}: ${std.code} ${clause.section}`}
                                        className="inline-flex h-6 items-center gap-1 rounded border border-ds-border bg-ds-card px-1.5 text-[10.5px] text-ds-ink transition hover:bg-ds-hover"
                                      >
                                        <FilePlus2 className="h-3 w-3" aria-hidden="true" />
                                        {zh ? '插入条文' : 'Insert clause'}
                                      </button>
                                    </div>
                                  </div>
                                  <p className="text-[12.5px] leading-5 text-ds-muted">{clause.summary}</p>
                                </li>
                              )
                            })}
                          </ul>
                        ) : null}
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          ) : null}

          {/* Superseded Standards Replacement Ledger (12 mappings) */}
          {(tab === 'all' || tab === 'superseded') ? (
            <section data-testid="knowledge-superseded-section" className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-ds-ink">
                  {zh
                    ? `已废止标准与现行替代对照表（${filteredSuperseded.length} 项）`
                    : `Superseded Standards Replacement Ledger (${filteredSuperseded.length})`}
                </h2>
              </div>
              <div className={`grid grid-cols-1 gap-2.5 ${qaOpen ? 'xl:grid-cols-2' : 'md:grid-cols-2'}`}>
                {filteredSuperseded.map((item) => {
                  const replacementText = `《${item.replacementTitle}》（${item.supersededBy}）`
                  return (
                    <article
                      key={item.code}
                      className="flex flex-col justify-between gap-2 rounded-xl border border-rose-300/60 bg-ds-card p-3.5 dark:border-rose-500/35"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                          <span className="rounded bg-rose-600/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                            {zh ? '已废止' : 'Superseded'}
                          </span>
                          <span className="font-mono font-semibold text-rose-700 line-through dark:text-rose-300">{item.code}</span>
                          <span className="text-ds-faint">→</span>
                          <span className="rounded bg-emerald-600/12 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                            {item.supersededBy}
                          </span>
                        </div>
                        <div className="mt-1 text-[12.5px] font-medium text-ds-ink">《{item.replacementTitle}》</div>
                        <p className="mt-1 text-[11.5px] leading-5 text-ds-muted">{item.reason}</p>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleCopy(`sup:${item.code}`, replacementText)}
                          aria-label={`${zh ? '复制替代标准' : 'Copy replacement'}: ${replacementText}`}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                        >
                          {copiedId === `sup:${item.code}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                          {copiedId === `sup:${item.code}` ? (zh ? '已复制' : 'Copied') : (zh ? '复制现行标准' : 'Copy active edition')}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          ) : null}
          </div>
        </main>

        {qaOpen ? (
          <KnowledgeAssistantSidebar
            context={qaContext}
            draft={qaDraft}
            onDraftChange={setQaDraft}
            onClearContext={() => setQaContext(null)}
            onClose={() => setQaOpen(false)}
            onOpenInMainChat={onOpenChatThread}
            onHistoryChange={() => setQaRegistryTick((n) => n + 1)}
            focusNonce={qaFocusNonce}
          />
        ) : null}
      </div>

      {activeDoc ? (
        <PublicKbDocDrawer
          doc={activeDoc}
          onClose={() => setActiveDoc(null)}
          onAskInChat={(title, url, excerpt) => {
            const prompt = zh
              ? `请结合 RailWise 官方知识库《${title}》（${url}），总结其中可直接用于当前工程方案的要点与控制指标。`
              : `Summarize actionable requirements and control limits from RailWise KB "${title}" (${url}).`
            openKnowledgeQa(
              {
                kind: 'wiki',
                title,
                url,
                excerpt
              },
              prompt
            )
            void onAskInChat
          }}
          onInsertToWrite={(md) => {
            setActiveDoc(null)
            handleInsertMarkdown(md)
          }}
        />
      ) : null}
    </div>
  )
}
