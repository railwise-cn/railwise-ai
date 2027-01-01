import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  BookOpen,
  Compass,
  FileImage,
  FileText,
  FolderOpen,
  FolderUp,
  Globe,
  HardDrive,
  Layers,
  Loader2,
  Package,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import {
  AUTHORITY_TIER_LABEL_ZH,
  type LocalKnowledgeDoc,
  type LocalKnowledgeImportResult,
  type LocalKnowledgeLayer,
  type LocalKnowledgeSearchHit,
  type LocalKnowledgeSearchResult,
  type LocalKnowledgeStats,
  type OrgKnowledgePackRecord,
  type StandardAuthorityTier
} from '@shared/local-knowledge'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { PublicKbDocDrawer, type PublicKbDocRequest } from './PublicKbDocDrawer'
import { KnowledgeAssistantSidebar, type KnowledgeQaContext } from './KnowledgeAssistantSidebar'
import { CitationPageDrawer } from './CitationPageDrawer'
import {
  BookCoverCard,
  BookshelfRow,
  paletteForAuthorityTier,
  paletteForStandard,
  paletteForWikiCategory,
  standardBucketFor,
  type ActiveStandardDto,
  type StandardClauseDto,
  type StandardsCatalogResponse
} from './BookCoverCard'
import { StandardBookDrawer } from './StandardBookDrawer'
import {
  listKnowledgeAssistantThreads,
  readKnowledgeThreadRegistry
} from '../../knowledge/knowledge-thread-registry'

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

type PublicKbCatalogItem = {
  slug: string
  title: string
  url: string
  description: string
  category: string
  docType?: string
  reviewStatus: 'reviewed' | 'unreviewed' | 'rejected' | 'unknown'
  evidenceEligible: boolean
  sectionCount?: number
  sourceLabel?: string
}

type PublicKbCatalogResponse = {
  source: 'catalog' | 'stale-cache' | 'unavailable'
  totalAllDocs: number
  totalEngineering: number
  filteredOutNoise: number
  total: number
  offset: number
  limit: number
  hasMore: boolean
  categories: Array<{ name: string; count: number }>
  items: PublicKbCatalogItem[]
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

type HubTab = 'all' | 'local' | 'standards' | 'wiki'
type CategoryBucket = 'all' | 'geotech' | 'monitoring' | 'survey' | 'local'
type LocalLayerFilter = 'all' | LocalKnowledgeLayer
type LocalTierFilter = 'all' | StandardAuthorityTier

type ActiveCitationRequest = {
  doc: LocalKnowledgeDoc
  initialPage?: number
  initialViewMode?: 'image' | 'text'
  highlightQuery?: string
}

const AUTHORITY_TIER_LABEL_EN: Record<StandardAuthorityTier, string> = {
  district: 'District Rule',
  municipal: 'Municipal Code',
  provincial: 'Provincial Std',
  national: 'National / Industry',
  internal: 'Internal Manual'
}

const EMPTY_LOCAL_STATS: LocalKnowledgeStats = {
  totalDocs: 0,
  personalDocs: 0,
  projectDocs: 0,
  orgPackDocs: 0,
  orgPackCount: 0,
  totalChunks: 0,
  vectorIndexedChunks: 0,
  totalPages: 0
}

const QUICK_TOPICS_ZH = ['基坑抗隆起', '地保监测控制值', 'CPIII 精测网', '盾构穿越快报', '边坡毕肖普', '上海软土基坑'] as const
const QUICK_TOPICS_EN = ['Foundation pit heave', 'Metro protection monitoring', 'CPIII control network', 'Shield crossing', 'Slope Bishop', 'Shanghai soft clay'] as const
const WIKI_PAGE_SIZE = 24
const FEATURED_SHELF_TOPICS = ['专项技术方案样板', '项目案例', '城市更新测量监测专题', '核心场景指南', '工程监测参考库', '盾构隧道监测'] as const

/** Strip raw Markdown/ASCII box-drawing noise from public KB snippets for editorial scannability. */
export function cleanWikiSnippet(raw: string): string {
  if (!raw) return ''
  let text = raw
    .replace(/[·.…]*\s*←[─━═-]+[^→\n]{0,24}[─━═-]+→/g, ' ')
    .replace(/[○●□■◇△▽](?:\s*[─━═-]+\s*[○●□■◇△▽])+/g, ' ')
    .replace(/(?:\s*[\u2500-\u257F○●◎◇◆□■△▲▽▼←→↑↓↔↕]+\s*)+/g, ' · ')
    .replace(/:::(?:caution|warning|danger|tip|note|info)[^\n]*/gi, ' ')
    .replace(/:::/g, ' ')
    .replace(/(^|\s)>+\s*/g, '$1')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)---+(?=\s|$)/g, ' ')
    .replace(/[*_`]+/g, '')
    .replace(/\s*\|\s*/g, ' · ')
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
  return [...new Set([cleaned, ...parts])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 6)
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
            className="rounded bg-white/25 px-0.5 font-semibold text-white"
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

function toCatalogItemFromSearch(item: PublicKbSearchItem): PublicKbCatalogItem {
  return {
    slug: item.slug,
    title: item.title,
    url: item.url,
    description: cleanWikiSnippet(item.snippet),
    category: item.category || '官方百科',
    reviewStatus: item.reviewStatus,
    evidenceEligible: item.evidenceEligible
  }
}

// Module-level session cache eliminates cold reload flashes & layout jumps on route switch.
let cachedStandardsCatalog: StandardsCatalogResponse | null = null
let cachedFeaturedWiki: PublicKbCatalogItem[] | null = null
let cachedWikiCatalogMeta: {
  source: PublicKbCatalogResponse['source']
  totalEngineering: number
  total: number
  categories: Array<{ name: string; count: number }>
  firstPage: PublicKbCatalogItem[]
  hasMore: boolean
} | null = null

export function resetKnowledgeHubCacheForTests(): void {
  cachedStandardsCatalog = null
  cachedFeaturedWiki = null
  cachedWikiCatalogMeta = null
}

function BookSkeletonCard({ className = 'w-[176px]' }: { className?: string }): ReactElement {
  return (
    <div className={`shrink-0 ${className}`}>
      <div className="flex h-[218px] w-full overflow-hidden rounded-l-[5px] rounded-r-[12px] border border-ds-border-muted bg-ds-card shadow-xs">
        <div className="h-full w-[13px] shrink-0 bg-ds-subtle" />
        <div className="flex flex-1 flex-col justify-between p-3.5">
          <div className="h-4 w-20 animate-pulse rounded bg-ds-subtle" />
          <div className="space-y-2">
            <div className="h-4 w-full animate-pulse rounded bg-ds-subtle" />
            <div className="h-4 w-4/5 animate-pulse rounded bg-ds-subtle" />
            <div className="h-3 w-3/4 animate-pulse rounded bg-ds-subtle/70" />
          </div>
          <div className="h-3 w-1/2 animate-pulse rounded bg-ds-subtle/80" />
        </div>
      </div>
    </div>
  )
}

export function KnowledgeHubView({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  activeProjectId,
  onAskInChat,
  onOpenChatThread,
  onInsertToWrite
}: {
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  activeProjectId?: string
  onAskInChat?: (prompt: string) => void
  onOpenChatThread?: (threadId: string) => void
  onInsertToWrite: (markdown: string, title?: string) => boolean | Promise<boolean>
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
  const [localSearchResult, setLocalSearchResult] = useState<LocalKnowledgeSearchResult | null>(null)
  const [searching, setSearching] = useState(false)

  // Local private SQLite knowledge base & .rwkb org pack state
  const [localDocs, setLocalDocs] = useState<LocalKnowledgeDoc[]>([])
  const [orgPacks, setOrgPacks] = useState<OrgKnowledgePackRecord[]>([])
  const [localStats, setLocalStats] = useState<LocalKnowledgeStats>(EMPTY_LOCAL_STATS)
  const [localLoading, setLocalLoading] = useState(false)
  const [localImporting, setLocalImporting] = useState(false)
  const [localLayerFilter, setLocalLayerFilter] = useState<LocalLayerFilter>('all')
  const [localTierFilter, setLocalTierFilter] = useState<LocalTierFilter>('all')
  const [dragOverLocal, setDragOverLocal] = useState(false)
  const [activeCitation, setActiveCitation] = useState<ActiveCitationRequest | null>(null)

  // Official Wiki catalog & pagination state
  const [featuredWiki, setFeaturedWiki] = useState<PublicKbCatalogItem[]>(() => cachedFeaturedWiki ?? [])
  const [featuredWikiLoading, setFeaturedWikiLoading] = useState(() => cachedFeaturedWiki === null)
  const [wikiCategories, setWikiCategories] = useState<Array<{ name: string; count: number }>>(
    () => cachedWikiCatalogMeta?.categories ?? []
  )
  const [wikiTotalEngineering, setWikiTotalEngineering] = useState<number>(
    () => cachedWikiCatalogMeta?.totalEngineering ?? 0
  )
  const [wikiSelectedCategory, setWikiSelectedCategory] = useState<string>('all')
  const [wikiItems, setWikiItems] = useState<PublicKbCatalogItem[]>(
    () => cachedWikiCatalogMeta?.firstPage ?? []
  )
  const [wikiTotal, setWikiTotal] = useState<number>(() => cachedWikiCatalogMeta?.total ?? 0)
  const [wikiHasMore, setWikiHasMore] = useState<boolean>(() => cachedWikiCatalogMeta?.hasMore ?? false)
  const [wikiSource, setWikiSource] = useState<PublicKbCatalogResponse['source']>(
    () => cachedWikiCatalogMeta?.source ?? 'catalog'
  )
  const [wikiLoading, setWikiLoading] = useState(false)
  const [wikiLoadingMore, setWikiLoadingMore] = useState(false)

  // Shelf 3 specialty preview category on overview
  const [topicShelfCategory, setTopicShelfCategory] = useState<string>(FEATURED_SHELF_TOPICS[0])
  const [topicShelfItems, setTopicShelfItems] = useState<PublicKbCatalogItem[]>([])
  const [topicShelfLoading, setTopicShelfLoading] = useState(false)

  // Drawers & docked Q&A sidebar
  const [activeDoc, setActiveDoc] = useState<PublicKbDocRequest | null>(null)
  const [activeStandard, setActiveStandard] = useState<ActiveStandardDto | null>(null)
  const [qaOpen, setQaOpen] = useState(false)
  const [qaContext, setQaContext] = useState<KnowledgeQaContext | null>(null)
  const [qaDraft, setQaDraft] = useState('')
  const [qaFocusNonce, setQaFocusNonce] = useState(0)
  const [qaRegistryTick, setQaRegistryTick] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)

  const searchInputRef = useRef<HTMLInputElement>(null)
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const searchNonceRef = useRef(0)
  const wikiCatalogNonceRef = useRef(0)
  const wikiLoadedKeyRef = useRef<string | null>(cachedWikiCatalogMeta ? 'all:false' : null)
  const topicShelfNonceRef = useRef(0)

  const savedQaCount = useMemo(() => {
    void qaRegistryTick
    return listKnowledgeAssistantThreads(readKnowledgeThreadRegistry()).length
  }, [qaRegistryTick])

  const openKnowledgeQa = useCallback((ctx: KnowledgeQaContext | null, initialPrompt: string) => {
    setActiveDoc(null)
    setActiveStandard(null)
    setActiveCitation(null)
    setQaContext(ctx)
    setQaDraft(initialPrompt)
    setQaOpen(true)
    setQaFocusNonce((n) => n + 1)
  }, [])

  const refreshLocalDocs = useCallback(async () => {
    if (!window.workwise?.listLocalKnowledgeDocs) return
    setLocalLoading(true)
    try {
      const [docsRes, packsRes] = await Promise.all([
        window.workwise.listLocalKnowledgeDocs({
          layer: 'all',
          projectId: activeProjectId
        }),
        window.workwise.listOrgKnowledgePacks
          ? window.workwise.listOrgKnowledgePacks({ projectId: activeProjectId })
          : Promise.resolve(null)
      ])
      setLocalDocs(docsRes.docs)
      setLocalStats(docsRes.stats)
      if (packsRes) setOrgPacks(packsRes.packs)
    } catch {
      // Keep previous list on transient error
    } finally {
      setLocalLoading(false)
    }
  }, [activeProjectId])

  useEffect(() => {
    void refreshLocalDocs()
  }, [refreshLocalDocs])

  const scrollToTop = useCallback(() => {
    scrollAreaRef.current?.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const switchTab = useCallback((nextTab: HubTab, options?: { wikiCategory?: string }) => {
    if (options?.wikiCategory !== undefined) {
      setWikiSelectedCategory(options.wikiCategory)
    }
    setTab(nextTab)
    scrollToTop()
  }, [scrollToTop])

  const returnToShelves = useCallback(() => {
    setQuery('')
    setSearchResult(null)
    setLocalSearchResult(null)
    setWikiSelectedCategory('all')
    setTab('all')
    scrollToTop()
  }, [scrollToTop])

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

  // Load offline authoritative standards catalog (24 active standards)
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

  // Load featured Wiki shelf + initial catalog metadata (with search fallback if catalog route absent)
  useEffect(() => {
    if (cachedFeaturedWiki !== null && cachedWikiCatalogMeta !== null) return
    let active = true
    setFeaturedWikiLoading(true)
    void (async () => {
      try {
        const catRes = await rendererRuntimeClient.runtimeRequest(
          `/v1/knowledge/catalog?limit=${WIKI_PAGE_SIZE}&offset=0&domain=engineering`,
          'GET'
        )
        if (!active) return
        if (catRes.ok) {
          const parsed = JSON.parse(catRes.body) as PublicKbCatalogResponse
          if (Array.isArray(parsed.items) && parsed.items.length > 0) {
            const featured = parsed.items.slice(0, 12)
            cachedFeaturedWiki = featured
            cachedWikiCatalogMeta = {
              source: parsed.source,
              totalEngineering: parsed.totalEngineering || parsed.total,
              total: parsed.total,
              categories: parsed.categories ?? [],
              firstPage: parsed.items,
              hasMore: parsed.hasMore
            }
            setFeaturedWiki(featured)
            setWikiCategories(parsed.categories ?? [])
            setWikiTotalEngineering(parsed.totalEngineering || parsed.total)
            setWikiItems(parsed.items)
            setWikiTotal(parsed.total)
            setWikiHasMore(parsed.hasMore)
            setWikiSource(parsed.source)
            wikiLoadedKeyRef.current = 'all:false'
            return
          }
          setWikiSource(parsed.source)
        }
      } catch {
        // Fall through to search endpoint fallback
      }

      // Fallback to /v1/knowledge/search when catalog route is unavailable or mocked in legacy tests
      try {
        const res = await rendererRuntimeClient.runtimeRequest(
          `/v1/knowledge/search?q=${encodeURIComponent('轨道交通保护区 基坑 监测')}&limit=12&domain=engineering`,
          'GET'
        )
        if (!active || !res.ok) return
        const data = JSON.parse(res.body) as KnowledgeSearchResponse
        const mapped = (data.publicKb?.results ?? []).map(toCatalogItemFromSearch)
        cachedFeaturedWiki = mapped
        cachedWikiCatalogMeta = {
          source: data.publicKb?.source === 'unavailable' ? 'unavailable' : 'catalog',
          totalEngineering: mapped.length,
          total: mapped.length,
          categories: [],
          firstPage: mapped,
          hasMore: false
        }
        setFeaturedWiki(mapped)
        setWikiItems(mapped)
        setWikiTotal(mapped.length)
        setWikiHasMore(false)
        wikiLoadedKeyRef.current = 'all:false'
      } catch {
        // Offline mode preserves local 24 standards
      }
    })().finally(() => {
      if (active) setFeaturedWikiLoading(false)
    })
    return () => {
      active = false
    }
  }, [])

  // Fetch paginated Official Wiki catalog when browsing the expanded Wiki shelf
  const fetchWikiCatalogPage = useCallback(async (opts: {
    category: string
    reviewedOnly: boolean
    offset: number
    append: boolean
  }) => {
    const nonce = ++wikiCatalogNonceRef.current
    if (opts.append) setWikiLoadingMore(true)
    else setWikiLoading(true)
    try {
      const params = new URLSearchParams({
        domain: 'engineering',
        offset: String(opts.offset),
        limit: String(WIKI_PAGE_SIZE)
      })
      if (opts.category && opts.category !== 'all') params.set('category', opts.category)
      if (opts.reviewedOnly) params.set('onlyReviewed', 'true')
      const res = await rendererRuntimeClient.runtimeRequest(`/v1/knowledge/catalog?${params.toString()}`, 'GET')
      if (nonce !== wikiCatalogNonceRef.current || !res.ok) return
      const parsed = JSON.parse(res.body) as PublicKbCatalogResponse
      setWikiSource(parsed.source)
      if (parsed.categories?.length) setWikiCategories(parsed.categories)
      if (parsed.totalEngineering > 0) setWikiTotalEngineering(parsed.totalEngineering)
      setWikiTotal(parsed.total)
      setWikiHasMore(parsed.hasMore)
      wikiLoadedKeyRef.current = `${opts.category}:${opts.reviewedOnly}`
      setWikiItems((prev) => {
        if (!opts.append) return parsed.items
        const seen = new Set(prev.map((item) => item.slug))
        const next = [...prev]
        for (const item of parsed.items) {
          if (!seen.has(item.slug)) {
            seen.add(item.slug)
            next.push(item)
          }
        }
        return next
      })
    } catch {
      // Keep previously loaded items intact on transient failure
    } finally {
      if (nonce === wikiCatalogNonceRef.current) {
        setWikiLoading(false)
        setWikiLoadingMore(false)
      }
    }
  }, [])

  useEffect(() => {
    if (tab !== 'wiki') return
    const targetKey = `${wikiSelectedCategory}:${onlyReviewed}`
    if (wikiLoadedKeyRef.current === targetKey) return
    if (targetKey === 'all:false' && cachedWikiCatalogMeta && cachedWikiCatalogMeta.firstPage.length > 0) {
      setWikiItems(cachedWikiCatalogMeta.firstPage)
      setWikiTotal(cachedWikiCatalogMeta.total)
      setWikiHasMore(cachedWikiCatalogMeta.hasMore)
      setWikiSource(cachedWikiCatalogMeta.source)
      wikiLoadedKeyRef.current = targetKey
      return
    }
    void fetchWikiCatalogPage({
      category: wikiSelectedCategory,
      reviewedOnly: onlyReviewed,
      offset: 0,
      append: false
    })
  }, [fetchWikiCatalogPage, onlyReviewed, tab, wikiSelectedCategory])

  // Load Shelf 3 specialty books on overview when category pills are available
  const availableTopicShelfTabs = useMemo(() => {
    if (wikiCategories.length === 0) return []
    const preferred = FEATURED_SHELF_TOPICS.filter((name) =>
      wikiCategories.some((c) => c.name === name && c.count > 0)
    )
    if (preferred.length > 0) return preferred
    return wikiCategories
      .filter((c) => c.name !== '综合资料' && c.count > 0)
      .slice(0, 6)
      .map((c) => c.name)
  }, [wikiCategories])

  useEffect(() => {
    if (availableTopicShelfTabs.length === 0) return
    if (!availableTopicShelfTabs.includes(topicShelfCategory)) {
      setTopicShelfCategory(availableTopicShelfTabs[0]!)
    }
  }, [availableTopicShelfTabs, topicShelfCategory])

  useEffect(() => {
    if (tab !== 'all' || query.trim() || availableTopicShelfTabs.length === 0) return
    const activeCat = availableTopicShelfTabs.includes(topicShelfCategory)
      ? topicShelfCategory
      : availableTopicShelfTabs[0]!
    const nonce = ++topicShelfNonceRef.current
    setTopicShelfLoading(true)
    void rendererRuntimeClient
      .runtimeRequest(
        `/v1/knowledge/catalog?domain=engineering&category=${encodeURIComponent(activeCat)}&limit=10&offset=0${onlyReviewed ? '&onlyReviewed=true' : ''}`,
        'GET'
      )
      .then((res) => {
        if (nonce !== topicShelfNonceRef.current || !res.ok) return
        const parsed = JSON.parse(res.body) as PublicKbCatalogResponse
        setTopicShelfItems(parsed.items ?? [])
      })
      .catch(() => undefined)
      .finally(() => {
        if (nonce === topicShelfNonceRef.current) setTopicShelfLoading(false)
      })
  }, [availableTopicShelfTabs, onlyReviewed, query, tab, topicShelfCategory])

  const runSearch = useCallback(async (q: string, reviewedOnly: boolean) => {
    const trimmed = q.trim()
    const nonce = ++searchNonceRef.current
    if (!trimmed) {
      setSearchResult(null)
      setLocalSearchResult(null)
      setSearching(false)
      return
    }
    setSearching(true)
    try {
      const path = `/v1/knowledge/search?q=${encodeURIComponent(trimmed)}&limit=16&domain=engineering${reviewedOnly ? '&onlyReviewed=true' : ''}`
      const [remoteRes, localRes] = await Promise.allSettled([
        rendererRuntimeClient.runtimeRequest(path, 'GET'),
        window.workwise?.searchLocalKnowledge
          ? window.workwise.searchLocalKnowledge({
              query: trimmed,
              layer: 'all',
              projectId: activeProjectId,
              limit: 12
            })
          : Promise.resolve(null)
      ])
      if (nonce !== searchNonceRef.current) return
      if (remoteRes.status === 'fulfilled' && remoteRes.value.ok) {
        setSearchResult(JSON.parse(remoteRes.value.body) as KnowledgeSearchResponse)
      }
      if (localRes.status === 'fulfilled' && localRes.value) {
        setLocalSearchResult(localRes.value)
      } else {
        setLocalSearchResult(null)
      }
    } catch {
      // Offline mode still preserves local standards browsing
    } finally {
      if (nonce === searchNonceRef.current) setSearching(false)
    }
  }, [activeProjectId])

  // Debounced live search
  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setSearchResult(null)
      setLocalSearchResult(null)
      setSearching(false)
      return
    }
    const timer = window.setTimeout(() => {
      void runSearch(trimmed, onlyReviewed)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [onlyReviewed, query, runSearch])

  const showNotice = useCallback((msg: string): void => {
    setNotice(msg)
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3_500)
  }, [])

  const targetImportLayer: LocalKnowledgeLayer =
    localLayerFilter === 'local_project' && activeProjectId ? 'local_project' : 'local_personal'

  const reportImportOutcome = useCallback((res: LocalKnowledgeImportResult): void => {
    if (res.cancelled) return
    const parts: string[] = []
    if (res.imported.length > 0) {
      parts.push(zh ? `已导入 ${res.imported.length} 份资料` : `Imported ${res.imported.length} doc(s)`)
    }
    if (res.deduplicated.length > 0) {
      parts.push(zh ? `跳过 ${res.deduplicated.length} 份重复文件` : `${res.deduplicated.length} duplicate(s) skipped`)
    }
    if (res.errors.length > 0) {
      parts.push(zh ? `${res.errors.length} 份导入失败` : `${res.errors.length} failed`)
    }
    if (parts.length > 0) {
      showNotice(parts.join(' · '))
    } else if (res.skipped.length > 0) {
      showNotice(zh ? '所选文件不包含支持的格式（PDF / MD / TXT / DOCX）。' : 'No supported files found (PDF/MD/TXT/DOCX).')
    }
  }, [showNotice, zh])

  const handlePickImportLocal = useCallback(async (allowFolders: boolean): Promise<void> => {
    if (!window.workwise?.pickAndImportLocalKnowledge) {
      showNotice(zh ? '当前环境不支持本地文件导入。' : 'Local file import is unavailable in this environment.')
      return
    }
    setLocalImporting(true)
    try {
      const res = await window.workwise.pickAndImportLocalKnowledge({
        layer: targetImportLayer,
        projectId: targetImportLayer === 'local_project' ? activeProjectId : undefined,
        allowFolders
      })
      reportImportOutcome(res)
      if (!res.cancelled) {
        setLocalStats(res.stats)
        await refreshLocalDocs()
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : (zh ? '导入本地资料失败。' : 'Failed to import local documents.'))
    } finally {
      setLocalImporting(false)
    }
  }, [activeProjectId, refreshLocalDocs, reportImportOutcome, showNotice, targetImportLayer, zh])

  const handleDropLocalFiles = useCallback(async (event: ReactDragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault()
    setDragOverLocal(false)
    if (!window.workwise?.importLocalKnowledgeFiles) return
    const droppedFiles = Array.from(event.dataTransfer?.files ?? [])
    const paths = droppedFiles
      .map((file) => {
        try {
          return window.workwise?.getPathForFile?.(file) || ''
        } catch {
          return ''
        }
      })
      .filter((p) => p.length > 0)
    if (paths.length === 0) return
    setLocalImporting(true)
    try {
      const res = await window.workwise.importLocalKnowledgeFiles({
        paths,
        layer: targetImportLayer,
        projectId: targetImportLayer === 'local_project' ? activeProjectId : undefined
      })
      reportImportOutcome(res)
      setLocalStats(res.stats)
      await refreshLocalDocs()
    } catch (error) {
      showNotice(error instanceof Error ? error.message : (zh ? '拖拽导入失败。' : 'Drag-and-drop import failed.'))
    } finally {
      setLocalImporting(false)
    }
  }, [activeProjectId, refreshLocalDocs, reportImportOutcome, showNotice, targetImportLayer, zh])

  const handleDeleteLocalDoc = useCallback(async (doc: LocalKnowledgeDoc): Promise<void> => {
    if (!window.workwise?.deleteLocalKnowledgeDoc) return
    const res = await window.workwise.deleteLocalKnowledgeDoc({
      docId: doc.id,
      projectId: activeProjectId
    })
    if (res.deleted) {
      setLocalDocs((prev) => prev.filter((item) => item.id !== doc.id))
      setLocalStats(res.stats)
      showNotice(zh ? `已从本地知识库移出《${doc.title}》（原文件未删除）。` : `Removed "${doc.title}" from local KB.`)
    }
  }, [activeProjectId, showNotice, zh])

  const handlePickImportOrgPack = useCallback(async (): Promise<void> => {
    if (!window.workwise?.pickAndImportOrgKnowledgePack) {
      showNotice(zh ? '当前环境不支持 .rwkb 组织规范包导入。' : '.rwkb org pack import unavailable.')
      return
    }
    setLocalImporting(true)
    try {
      const res = await window.workwise.pickAndImportOrgKnowledgePack({ projectId: activeProjectId })
      if (!res.cancelled && res.pack) {
        setLocalStats(res.stats)
        await refreshLocalDocs()
        showNotice(
          res.replaced
            ? (zh ? `已热更新组织规范包「${res.pack.name}」至 v${res.pack.version}（${res.pack.docCount} 份资料）` : `Hot-swapped org pack "${res.pack.name}" to v${res.pack.version}`)
            : (zh ? `已导入组织规范包「${res.pack.name}」v${res.pack.version}（${res.pack.docCount} 份资料）` : `Imported org pack "${res.pack.name}" v${res.pack.version}`)
        )
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : (zh ? '导入 .rwkb 组织规范包失败。' : 'Failed to import .rwkb org pack.'))
    } finally {
      setLocalImporting(false)
    }
  }, [activeProjectId, refreshLocalDocs, showNotice, zh])

  const handleToggleOrgPack = useCallback(async (pack: OrgKnowledgePackRecord): Promise<void> => {
    if (!window.workwise?.toggleOrgKnowledgePack) return
    const res = await window.workwise.toggleOrgKnowledgePack({
      packId: pack.packId,
      enabled: !pack.enabled,
      projectId: activeProjectId
    })
    if (res.pack) {
      setLocalStats(res.stats)
      await refreshLocalDocs()
      showNotice(
        res.pack.enabled
          ? (zh ? `已启用组织规范包「${pack.name}」` : `Enabled org pack "${pack.name}"`)
          : (zh ? `已停用组织规范包「${pack.name}」（检索时跳过，资料保留）` : `Disabled org pack "${pack.name}"`)
      )
    }
  }, [activeProjectId, refreshLocalDocs, showNotice, zh])

  const handleDeleteOrgPack = useCallback(async (pack: OrgKnowledgePackRecord): Promise<void> => {
    if (!window.workwise?.deleteOrgKnowledgePack) return
    const res = await window.workwise.deleteOrgKnowledgePack({
      packId: pack.packId,
      projectId: activeProjectId
    })
    if (res.deleted) {
      setLocalStats(res.stats)
      await refreshLocalDocs()
      showNotice(zh ? `已移除组织规范包「${pack.name}」及其内置索引。` : `Removed org pack "${pack.name}".`)
    }
  }, [activeProjectId, refreshLocalDocs, showNotice, zh])

  const filteredLocalDocs = useMemo(() => {
    return localDocs.filter((doc) => {
      if (localLayerFilter !== 'all' && doc.layer !== localLayerFilter) return false
      if (localTierFilter !== 'all' && doc.authorityTier !== localTierFilter) return false
      return true
    })
  }, [localDocs, localLayerFilter, localTierFilter])

  const localSearchHits = useMemo(() => localSearchResult?.hits ?? [], [localSearchResult])

  const askAboutLocalDoc = useCallback((doc: LocalKnowledgeDoc, pageNumber?: number, excerpt?: string): void => {
    const tierText = zh ? AUTHORITY_TIER_LABEL_ZH[doc.authorityTier] : AUTHORITY_TIER_LABEL_EN[doc.authorityTier]
    const pageLabel = doc.format === 'pdf' && pageNumber ? (zh ? `第 ${pageNumber} 页` : `p. ${pageNumber}`) : doc.format.toUpperCase()
    openKnowledgeQa(
      {
        kind: 'local',
        title: doc.title,
        subtitle: [tierText, doc.regionTag, doc.standardCode, pageLabel].filter(Boolean).join(' · '),
        excerpt: excerpt?.slice(0, 800)
      },
      zh
        ? `请结合我本地知识库中的《${doc.title}》（${[tierText, doc.standardCode, pageLabel].filter(Boolean).join('，')}），解析其中的关键控制指标与工程应用要点。`
        : `Please analyze the key technical controls from my local document "${doc.title}" (${pageLabel}).`
    )
  }, [openKnowledgeQa, zh])

  const openCitationFromHit = useCallback((hit: LocalKnowledgeSearchHit): void => {
    const existing = localDocs.find((d) => d.id === hit.docId)
    const fallbackDoc: LocalKnowledgeDoc = existing ?? {
      id: hit.docId,
      sha256: '',
      layer: hit.layer,
      projectId: hit.projectId,
      title: hit.docTitle,
      sourcePath: hit.sourcePath,
      format: hit.format,
      authorityTier: hit.authorityTier,
      standardCode: hit.standardCode,
      regionTag: hit.regionTag,
      pageCount: Math.max(1, hit.pageNumber ?? 1),
      chunkCount: 1,
      fileSize: 0,
      indexedAt: '',
      updatedAt: '',
      warnings: []
    }
    setActiveCitation({
      doc: fallbackDoc,
      initialPage: hit.pageNumber ?? 1,
      initialViewMode: hit.pageImageAvailable ? 'image' : 'text',
      highlightQuery: query.trim()
    })
  }, [localDocs, query])

  const handleInsertMarkdown = (markdown: string, title?: string): void => {
    void Promise.resolve(onInsertToWrite(markdown, title)).then((inserted) => {
      showNotice(
        inserted
          ? t('knowledgeInsertedIntoWrite', zh ? '已插入写作文档并跳转至编辑区。' : 'Inserted into Write document.')
          : t('knowledgeOpenedWriteHint', zh ? '已切换至写作工作台，内容已就绪。' : 'Switched to Write workspace.')
      )
    })
  }

  const filteredStandards = useMemo(() => {
    const all = catalog?.standards ?? []
    const needle = query.trim().toLowerCase()
    const replacedTarget = searchResult?.offlineStandards.supersededWarning?.supersededBy?.toLowerCase()
    return all.filter((std) => {
      if (categoryFilter !== 'all' && standardBucketFor(std.category) !== categoryFilter) return false
      if (!needle) return true
      if (replacedTarget && std.code.toLowerCase() === replacedTarget) return true
      const haystack = [
        std.code,
        std.title,
        ...(std.clauses ?? []).flatMap((c) => [c.section, c.summary, ...c.keywords])
      ].join(' ').toLowerCase()
      return haystack.includes(needle)
    })
  }, [catalog, categoryFilter, query, searchResult?.offlineStandards.supersededWarning?.supersededBy])

  const visibleFeaturedWiki = useMemo(() => {
    return onlyReviewed ? featuredWiki.filter((item) => item.reviewStatus === 'reviewed') : featuredWiki
  }, [featuredWiki, onlyReviewed])

  const searchWikiItems = useMemo(() => {
    const raw = searchResult?.publicKb?.results ?? []
    return onlyReviewed ? raw.filter((item) => item.reviewStatus === 'reviewed') : raw
  }, [onlyReviewed, searchResult])

  const quickTopics = zh ? QUICK_TOPICS_ZH : QUICK_TOPICS_EN
  const categoryPills: Array<{ id: CategoryBucket; label: string }> = [
    { id: 'all', label: t('knowledgeCatAll', zh ? '全部专业' : 'All domains') },
    { id: 'geotech', label: t('knowledgeCatGeotech', zh ? '岩土与基坑' : 'Geotech & Pits') },
    { id: 'monitoring', label: t('knowledgeCatMonitoring', zh ? '轨交与变形监测' : 'Rail & Monitoring') },
    { id: 'survey', label: t('knowledgeCatSurvey', zh ? '控制网与测绘' : 'Surveying') },
    { id: 'local', label: t('knowledgeCatLocal', zh ? '地方规程' : 'Regional Codes') }
  ]

  const askAboutStandard = (std: ActiveStandardDto): void => {
    const canonical = `《${std.title}》（${std.code}）`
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

  const askAboutWiki = (item: { title: string; url: string; category?: string; slug: string; snippet?: string; description?: string }): void => {
    openKnowledgeQa(
      {
        kind: 'wiki',
        title: item.title,
        subtitle: item.category || item.slug,
        url: item.url,
        excerpt: cleanWikiSnippet(item.snippet || item.description || '')
      },
      zh
        ? `请结合 RailWise 官方知识库条目《${item.title}》（${item.url}），为我详细解读其中的关键技术要求与现场应用要点。`
        : `Please explain the key engineering requirements from RailWise KB doc "${item.title}" (${item.url}).`
    )
  }

  const renderLocalBook = (doc: LocalKnowledgeDoc, sizeClass = 'w-[176px]'): ReactElement => {
    const tierLabel = zh ? AUTHORITY_TIER_LABEL_ZH[doc.authorityTier] : AUTHORITY_TIER_LABEL_EN[doc.authorityTier]
    const layerShort =
      doc.layer === 'local_project'
        ? (zh ? '项目库' : 'Project')
        : doc.layer === 'org_pack'
          ? (zh ? '组织包' : 'Org Pack')
          : (zh ? '个人库' : 'Personal')
    const layerLong =
      doc.layer === 'local_project'
        ? (zh ? '当前项目库' : 'Project KB')
        : doc.layer === 'org_pack'
          ? (zh ? '组织规范包' : 'Org Pack')
          : (zh ? '个人本地库' : 'Personal KB')
    const kicker = doc.standardCode || `${doc.format.toUpperCase()} · ${layerShort}`
    const subtitleParts = [
      doc.regionTag,
      layerLong,
      doc.format === 'pdf' ? (zh ? `${doc.pageCount} 页 · 支持原页原图` : `${doc.pageCount} pp · PNG view`) : `${doc.chunkCount} ${zh ? '个切片' : 'chunks'}`
    ].filter(Boolean)
    return (
      <BookCoverCard
        key={doc.id}
        testId={`kb-local-card-${doc.id}`}
        palette={paletteForAuthorityTier(doc.authorityTier)}
        kicker={kicker}
        title={doc.title}
        subtitle={subtitleParts.join(' · ')}
        footerLeft={tierLabel}
        footerBadge={doc.format === 'pdf' ? `P.${doc.pageCount}` : doc.format.toUpperCase()}
        askLabel={zh ? '提问' : 'Ask'}
        onOpen={() => setActiveCitation({ doc, initialPage: 1, initialViewMode: doc.format === 'pdf' ? 'image' : 'text' })}
        onAsk={() => askAboutLocalDoc(doc, 1)}
        askTestId={`kb-local-ask-${doc.id}`}
        askAriaLabel={`${zh ? '带此本地资料提问' : 'Ask about local doc'}: ${doc.title}`}
        className={sizeClass}
      />
    )
  }

  const renderStandardBook = (std: ActiveStandardDto, sizeClass = 'w-[176px]'): ReactElement => {
    const canonical = `《${std.title}》（${std.code}）`
    const year = std.effectiveDate?.slice(0, 4) || std.code.match(/(?:19|20)\d{2}/)?.[0] || ''
    return (
      <BookCoverCard
        key={std.code}
        testId={`kb-standard-card-${std.code}`}
        palette={paletteForStandard(std.category)}
        kicker={std.code}
        title={std.title}
        subtitle={std.clauses?.[0]?.summary}
        footerLeft={zh ? `${std.clauseCount} 条核心条文` : `${std.clauseCount} clauses`}
        footerBadge={year || undefined}
        offlineBadge
        offlineLabel={zh ? '离线' : 'Offline'}
        askLabel={zh ? '提问' : 'Ask'}
        onOpen={() => setActiveStandard(std)}
        onAsk={() => askAboutStandard(std)}
        askTestId={`kb-standard-ask-${std.code}`}
        askAriaLabel={`${zh ? '带此规范提问' : 'Ask about standard'}: ${canonical}`}
        className={sizeClass}
      />
    )
  }

  const renderWikiBook = (
    item: {
      slug: string
      title: string
      url: string
      category?: string
      description?: string
      snippet?: string
      reviewStatus: 'reviewed' | 'unreviewed' | 'rejected' | 'unknown'
    },
    sizeClass = 'w-[176px]',
    highlightQuery = ''
  ): ReactElement => {
    const cleanedDesc = cleanWikiSnippet(item.snippet || item.description || '')
    return (
      <BookCoverCard
        key={item.slug}
        testId={`kb-wiki-card-${item.slug}`}
        palette={paletteForWikiCategory(item.category, item.slug)}
        kicker={item.category || (zh ? '官方百科' : 'Wiki')}
        title={item.title}
        subtitle={cleanedDesc ? renderHighlightedSnippet(cleanedDesc, highlightQuery) : undefined}
        footerLeft={zh ? '官方工程百科' : 'Public Wiki'}
        reviewedBadge={item.reviewStatus === 'reviewed'}
        reviewedLabel={zh ? '已复核' : 'Reviewed'}
        askLabel={zh ? '提问' : 'Ask'}
        onOpen={() => setActiveDoc({ slug: item.slug, title: item.title, url: item.url, reviewStatus: item.reviewStatus })}
        onAsk={() => askAboutWiki(item)}
        askTestId={`kb-wiki-ask-${item.slug}`}
        askAriaLabel={`${zh ? '带此资料提问' : 'Ask about doc'}: ${item.title}`}
        className={sizeClass}
      />
    )
  }

  const isSearchingMode = query.trim().length > 0
  const wikiCountBadge = wikiTotalEngineering > 0 ? `${wikiTotalEngineering}` : '490+'
  const remainingWikiCount = Math.max(0, wikiTotal - wikiItems.length)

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
                ? `${localStats.totalDocs > 0 ? `${localStats.totalDocs} 份本地 · ` : ''}${catalog?.totalStandards ?? 24} 部离线规范 · ${wikiCountBadge} 篇工程百科`
                : `${localStats.totalDocs > 0 ? `${localStats.totalDocs} Local · ` : ''}${catalog?.totalStandards ?? 24} Offline Standards · ${wikiCountBadge} Wiki Docs`}
            </span>
          </div>

          <div className="ds-no-drag flex shrink-0 items-center gap-2">
            <div
              role="tablist"
              aria-label={t('knowledgeTabsAria', zh ? '知识库视图切换' : 'Knowledge base sections')}
              className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5"
            >
              {([
                ['all', zh ? '书架总览' : 'Bookshelves'],
                ['local', zh ? `本地资料 (${localStats.totalDocs})` : `Local (${localStats.totalDocs})`],
                ['standards', zh ? `离线规范 (${catalog?.totalStandards ?? 24})` : `Standards (${catalog?.totalStandards ?? 24})`],
                ['wiki', zh ? `官方百科 (${wikiCountBadge})` : `Public Wiki (${wikiCountBadge})`]
              ] as Array<[HubTab, string]>).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  data-testid={`knowledge-tab-${id}`}
                  aria-selected={tab === id}
                  onClick={() => switchTab(id)}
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

        <div className="ds-no-drag border-b border-ds-border-muted bg-ds-card/85 px-4 py-2.5 md:px-6">
          <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-2">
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
                    zh ? '搜索规范号、条文限值或工程专题，如：JGJ 120 抗隆起、DB33/T 1139、盾构穿越…' : 'Search standard code, tolerance, or topic…'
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
        <div role="status" className="ds-no-drag mx-auto mt-2.5 w-full max-w-[1260px] px-4 md:px-6">
          <div className="flex items-center justify-between rounded-xl border border-emerald-300/70 bg-emerald-50/85 px-3.5 py-2 text-[12.5px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/35 dark:text-emerald-200">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label={t('close', zh ? '关闭提示' : 'Dismiss')}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      <div className="ds-no-drag flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollAreaRef}
          data-testid="knowledge-hub-scroll-area"
          className="ds-no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 [scrollbar-gutter:stable] md:px-6"
        >
          <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-8">
            {isSearchingMode ? (
              /* Search Results View */
              <div className="flex flex-col gap-6">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted pb-3">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      data-testid="kb-back-to-shelves-btn"
                      onClick={returnToShelves}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{zh ? '返回书架' : 'Back to shelves'}</span>
                    </button>
                    <h2 className="text-[14.5px] font-semibold text-ds-ink">
                      {zh ? `「${query.trim()}」检索结果` : `Results for "${query.trim()}"`}
                    </h2>
                    {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" /> : null}
                  </div>
                  {searchResult?.publicKb.source === 'unavailable' ? (
                    <span data-testid="knowledge-wiki-offline-pill" className="rounded-md bg-amber-600/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                      {zh ? '官网百科离线 · 已为您检索本地 24 部规范' : 'Public Wiki offline · showing offline standards'}
                    </span>
                  ) : null}
                </div>

                {searchResult?.offlineStandards.supersededWarning ? (() => {
                  const warn = searchResult.offlineStandards.supersededWarning!
                  const activeStd = catalog?.standards.find((s) => s.code === warn.supersededBy)
                  return (
                    <div
                      data-testid="knowledge-superseded-search-alert"
                      role="status"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300/70 bg-emerald-50/75 px-4 py-2.5 text-[12.5px] text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-100"
                    >
                      <span>
                        {zh
                          ? `您检索的 ${warn.queriedCode} 已被替代，已自动为您定位至现行版：${warn.supersededBy}《${warn.replacementTitle}》`
                          : `${warn.queriedCode} has been replaced by active edition ${warn.supersededBy} (${warn.replacementTitle}).`}
                      </span>
                      {activeStd ? (
                        <button
                          type="button"
                          onClick={() => setActiveStandard(activeStd)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-700 px-2.5 text-[11.5px] font-medium text-white transition hover:brightness-105"
                        >
                          <BookOpen className="h-3 w-3" aria-hidden="true" />
                          {zh ? '打开现行规范' : 'Open active standard'}
                        </button>
                      ) : null}
                    </div>
                  )
                })() : null}

                {/* 5-Tier Authority Resolution Banner across Local + Offline Standards */}
                {(() => {
                  const winning = localSearchResult?.authorityResolution?.winning
                  if (!winning) return null
                  const localMulti =
                    Boolean(localSearchResult?.authorityResolution?.hasConflict) ||
                    (localSearchResult?.authorityResolution?.ranked.length ?? 0) >= 2
                  const outranksOffline =
                    filteredStandards.length > 0 &&
                    (winning.authorityTier === 'district' ||
                      winning.authorityTier === 'municipal' ||
                      winning.authorityTier === 'provincial')
                  if (!localMulti && !outranksOffline) return null
                  const detailText = localMulti
                    ? localSearchResult?.authorityResolution?.explanation
                    : zh
                      ? `本条本地${AUTHORITY_TIER_LABEL_ZH[winning.authorityTier]}效力高于同步命中的 ${filteredStandards.length} 部离线国标/行标，工程取值优先按此执行。`
                      : `This local ${AUTHORITY_TIER_LABEL_EN[winning.authorityTier]} takes precedence over ${filteredStandards.length} matched offline national/regional baseline standard(s).`
                  return (
                    <div
                      data-testid="kb-authority-resolution-banner"
                      role="status"
                      className="flex flex-wrap items-start justify-between gap-2.5 rounded-xl border border-indigo-300/70 bg-indigo-50/80 px-4 py-2.5 text-[12.5px] text-indigo-950 dark:border-indigo-500/35 dark:bg-indigo-950/35 dark:text-indigo-100"
                    >
                      <div className="flex min-w-0 items-start gap-2">
                        <Scale className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-300" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="font-semibold">
                            {zh
                              ? `规范效力裁决（区县 > 市 > 省 > 国标 > 内部）：优先采纳【${AUTHORITY_TIER_LABEL_ZH[winning.authorityTier]}】${winning.title}`
                              : `Authority Priority Winner: [${AUTHORITY_TIER_LABEL_EN[winning.authorityTier]}] ${winning.title}`}
                          </div>
                          {detailText ? (
                            <p className="mt-0.5 text-[11.5px] opacity-85">
                              {detailText}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  )
                })()}

                {/* Matched Local Private Documents (with 1-click Original Page PNG Citation!) */}
                {localDocs.length > 0 || localSearchHits.length > 0 ? (
                  <section data-testid="knowledge-local-search-section" className="flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                      <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
                      <h3 className="text-[14px] font-semibold text-ds-ink">
                        {zh ? `匹配本地私有资料（${localSearchHits.length} 条）` : `Matching Local Documents (${localSearchHits.length})`}
                      </h3>
                    </div>
                    {localSearchHits.length === 0 ? (
                      <div className="rounded-xl border border-ds-border-muted bg-ds-card px-4 py-4 text-[12.5px] text-ds-muted">
                        {zh ? '本地资料库暂无直接命中片段。' : 'No direct matches in local private documents.'}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {localSearchHits.map((hit) => {
                          const tierLabel = zh ? AUTHORITY_TIER_LABEL_ZH[hit.authorityTier] : AUTHORITY_TIER_LABEL_EN[hit.authorityTier]
                          const pageNum = hit.pageNumber ?? 1
                          return (
                            <article
                              key={hit.chunkId}
                              data-testid={`kb-local-hit-${hit.chunkId}`}
                              className="flex flex-col justify-between gap-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-3.5 shadow-2xs transition hover:border-accent/45"
                            >
                              <div className="flex flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-accent/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-accent">
                                    {tierLabel}
                                  </span>
                                  <span className="rounded bg-ds-subtle px-1.5 py-0.5 text-[10.5px] text-ds-muted">
                                    {hit.layer === 'local_project'
                                      ? (zh ? '项目库' : 'Project')
                                      : hit.layer === 'org_pack'
                                        ? (zh ? '组织规范包' : 'Org Pack')
                                        : (zh ? '个人库' : 'Personal')}
                                  </span>
                                  {hit.retrievalMode === 'hybrid_rrf' || hit.retrievalMode === 'vector_only' ? (
                                    <span
                                      data-testid="kb-local-hit-semantic-badge"
                                      className="rounded bg-violet-600/12 px-1.5 py-0.5 text-[10.5px] font-medium text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                                    >
                                      {hit.retrievalMode === 'hybrid_rrf'
                                        ? (zh ? '混合语义 RRF' : 'Hybrid RRF')
                                        : (zh ? '语义召回' : 'Semantic')}
                                    </span>
                                  ) : null}
                                  {hit.standardCode ? (
                                    <span className="rounded bg-emerald-600/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                                      {hit.standardCode}
                                    </span>
                                  ) : null}
                                  {hit.regionTag ? (
                                    <span className="rounded bg-amber-600/12 px-1.5 py-0.5 text-[10.5px] text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                      {hit.regionTag}
                                    </span>
                                  ) : null}
                                  {hit.pageNumber ? (
                                    <span className="ml-auto font-mono text-[11px] font-medium text-ds-faint">
                                      {zh ? `第 ${hit.pageNumber} 页` : `P.${hit.pageNumber}`}
                                    </span>
                                  ) : null}
                                </div>
                                <h4 className="line-clamp-1 text-[13.5px] font-semibold text-ds-ink">
                                  {hit.docTitle}
                                </h4>
                                <p className="line-clamp-3 text-[12px] leading-relaxed text-ds-muted">
                                  {hit.snippet}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ds-border-muted/70 pt-2">
                                <button
                                  type="button"
                                  data-testid={`kb-local-hit-open-page-${hit.docId}-${pageNum}`}
                                  onClick={() => openCitationFromHit(hit)}
                                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:brightness-105"
                                >
                                  {hit.pageImageAvailable ? (
                                    <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>
                                    {hit.pageImageAvailable
                                      ? (zh ? `第 ${pageNum} 页原图` : `Page ${pageNum} Image`)
                                      : (zh ? '查看原文切片' : 'View Text Slice')}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const target = localDocs.find((d) => d.id === hit.docId)
                                    if (target) askAboutLocalDoc(target, pageNum, hit.snippet)
                                  }}
                                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-main px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                                >
                                  <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
                                  <span>{zh ? '侧栏提问' : 'Ask'}</span>
                                </button>
                              </div>
                            </article>
                          )
                        })}
                      </div>
                    )}
                  </section>
                ) : null}

                {/* Matched Offline Standards */}
                <section data-testid="knowledge-standards-section" className="flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <h3 className="text-[14px] font-semibold text-ds-ink">
                      {zh ? `匹配离线权威规范（${filteredStandards.length} 部）` : `Matching Offline Standards (${filteredStandards.length})`}
                    </h3>
                  </div>
                  {filteredStandards.length === 0 ? (
                    <div className="rounded-xl border border-ds-border-muted bg-ds-card px-4 py-5 text-[12.5px] text-ds-muted">
                      {zh ? '离线规范书架暂无直接匹配项。' : 'No matching offline standards.'}
                    </div>
                  ) : (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                      {filteredStandards.map((std) => renderStandardBook(std, 'w-full'))}
                    </div>
                  )}
                </section>

                {/* Matched Public Wiki Books */}
                <section data-testid="knowledge-wiki-section" className="flex flex-col gap-3">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                    <h3 className="text-[14px] font-semibold text-ds-ink">
                      {zh ? `匹配官方工程百科（${searchWikiItems.length} 篇）` : `Matching Public Wiki (${searchWikiItems.length})`}
                    </h3>
                  </div>
                  {searchWikiItems.length === 0 ? (
                    <div className="rounded-xl border border-ds-border-muted bg-ds-card px-4 py-5 text-[12.5px] text-ds-muted">
                      {searching
                        ? (zh ? '正在检索官方工程百科…' : 'Searching public engineering wiki…')
                        : (zh ? '暂未命中官方百科条目。' : 'No matching public wiki documents.')}
                    </div>
                  ) : (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                      {searchWikiItems.map((item) => renderWikiBook(item, 'w-full', query))}
                    </div>
                  )}
                </section>
              </div>
            ) : tab === 'all' ? (
              /* Editorial Bookshelf Overview */
              <>
                {/* Bookshelf 0: Local Private Engineering Documents */}
                <section
                  data-testid="knowledge-local-section"
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOverLocal(true)
                  }}
                  onDragLeave={() => setDragOverLocal(false)}
                  onDrop={(e) => void handleDropLocalFiles(e)}
                  className={`flex flex-col gap-3 rounded-2xl transition ${
                    dragOverLocal ? 'ring-2 ring-accent ring-offset-2 ring-offset-ds-main' : ''
                  }`}
                >
                  {localDocs.length > 0 ? (
                    <BookshelfRow
                      testId="knowledge-local-bookshelf-row"
                      icon={<HardDrive className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
                      title={zh ? '本地资料书架' : 'Local Engineering Bookshelf'}
                      countLabel={zh
                        ? `${localStats.totalDocs} 份 · 个人 ${localStats.personalDocs} / 项目 ${localStats.projectDocs}`
                        : `${localStats.totalDocs} docs`}
                      headerExtra={
                        <div className="flex flex-wrap items-center gap-1.5">
                          {([
                            ['all', zh ? '全部' : 'All'],
                            ['local_personal', zh ? '个人库' : 'Personal'],
                            ['local_project', zh ? '当前项目库' : 'Project']
                          ] as Array<[LocalLayerFilter, string]>).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              data-testid={`kb-local-layer-${id}`}
                              onClick={() => setLocalLayerFilter(id)}
                              className={`h-7 rounded-lg px-2 text-[11.5px] font-medium transition ${
                                localLayerFilter === id
                                  ? 'bg-accent text-white'
                                  : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                          <button
                            type="button"
                            data-testid="kb-local-import-files-btn"
                            disabled={localImporting}
                            onClick={() => void handlePickImportLocal(false)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
                          >
                            {localImporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
                            <span>{zh ? '导入 PDF / 文档' : 'Import Files'}</span>
                          </button>
                          <button
                            type="button"
                            data-testid="kb-local-import-folder-btn"
                            disabled={localImporting}
                            onClick={() => void handlePickImportLocal(true)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                          >
                            <FolderUp className="h-3 w-3 text-accent" />
                            <span>{zh ? '导入文件夹' : 'Folder'}</span>
                          </button>
                        </div>
                      }
                      viewAllLabel={zh ? '管理本地资料' : 'Manage local'}
                      viewAllTestId="kb-shelf-local-view-all"
                      onViewAll={() => switchTab('local')}
                    >
                      {filteredLocalDocs.length === 0 ? (
                        <div className="flex h-[218px] w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-ds-border bg-ds-card px-6 text-center text-[12.5px] text-ds-muted">
                          <span>
                            {localLayerFilter === 'local_project' && !activeProjectId
                              ? (zh ? '请先在左侧选择或打开工程工作区，以按项目隔离存放专属规范与勘察报告。' : 'Open a workspace to isolate project-specific documents.')
                              : (zh ? '当前筛选下暂无本地资料，可点击右上角导入 PDF/MD/TXT/DOCX。' : 'No local documents in this filter yet.')}
                          </span>
                        </div>
                      ) : (
                        filteredLocalDocs.map((doc) => renderLocalBook(doc, 'w-[176px]'))
                      )}
                    </BookshelfRow>
                  ) : (
                    <div
                      data-testid="kb-local-dropzone"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-ds-border bg-ds-card px-5 py-3.5 shadow-2xs"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
                          <HardDrive className="h-4.5 w-4.5" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h2 className="text-[14px] font-semibold text-ds-ink">
                              {zh ? '本地资料书架' : 'Local Engineering Bookshelf'}
                            </h2>
                            <span className="rounded-full bg-ds-subtle px-2 py-0.5 text-[10.5px] font-medium text-ds-muted">
                              {zh ? '断网检索 · 原页 PNG 溯源 · 五级规范优先' : 'Offline SQLite · Page PNG · 5-Tier Priority'}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12px] text-ds-muted">
                            {zh
                              ? '拖入或导入 PDF 规范、岩土勘察报告、项目实施细则（PDF / MD / TXT / DOCX），自动按区县 > 市 > 省 > 国标 > 内部识别效力层级。'
                              : 'Drop or import PDF standards, geotech reports, or project manuals (PDF/MD/TXT/DOCX) for offline search and page-level PNG verification.'}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="kb-local-import-files-btn"
                          disabled={localImporting}
                          onClick={() => void handlePickImportLocal(false)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
                        >
                          {localImporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                          <span>{zh ? '导入 PDF / 文档' : 'Import Files'}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="kb-local-import-folder-btn"
                          disabled={localImporting}
                          onClick={() => void handlePickImportLocal(true)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-main px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                        >
                          <FolderUp className="h-3.5 w-3.5 text-accent" />
                          <span>{zh ? '导入文件夹' : 'Import Folder'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* Bookshelf 1: Featured Engineering Wiki */}
                <BookshelfRow
                  testId="knowledge-wiki-section"
                  icon={<Globe className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />}
                  title={zh ? '精选工程百科书架' : 'Featured Engineering Wiki'}
                  countLabel={zh ? `kb.railwise.cn · ${wikiCountBadge} 篇` : `${wikiCountBadge} docs`}
                  viewAllLabel={zh ? '查看全部官方百科' : 'Browse all Wiki'}
                  viewAllTestId="kb-shelf-wiki-view-all"
                  onViewAll={() => switchTab('wiki', { wikiCategory: 'all' })}
                >
                  {featuredWikiLoading && visibleFeaturedWiki.length === 0 ? (
                    <div data-testid="knowledge-wiki-skeleton" aria-busy="true" className="flex gap-4">
                      {[0, 1, 2, 3, 4, 5].map((idx) => (
                        <BookSkeletonCard key={idx} />
                      ))}
                    </div>
                  ) : visibleFeaturedWiki.length === 0 ? (
                    <div className="flex h-[218px] w-full items-center justify-center rounded-xl border border-ds-border-muted bg-ds-card px-6 text-[12.5px] text-ds-muted">
                      {zh ? '官网百科暂不可达，下方 24 部离线权威规范随时可用。' : 'Public Wiki currently offline; 24 offline standards remain ready below.'}
                    </div>
                  ) : (
                    visibleFeaturedWiki.map((item) => renderWikiBook(item, 'w-[176px]'))
                  )}
                </BookshelfRow>

                {/* Bookshelf 2: Offline Authoritative Standards */}
                <BookshelfRow
                  testId="knowledge-standards-section"
                  icon={<ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
                  title={zh ? '离线权威规范书架' : 'Offline Authoritative Standards'}
                  countLabel={zh ? `${filteredStandards.length} 部 · 断网可用` : `${filteredStandards.length} offline`}
                  headerExtra={
                    <div className="flex flex-wrap items-center gap-1">
                      {categoryPills.map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          data-testid={`knowledge-cat-${pill.id}`}
                          onClick={() => setCategoryFilter(pill.id)}
                          className={`h-7 rounded-lg px-2 text-[11.5px] font-medium transition ${
                            categoryFilter === pill.id
                              ? 'bg-accent text-white'
                              : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>
                  }
                  viewAllLabel={zh ? '查看全部规范' : 'View all standards'}
                  viewAllTestId="kb-shelf-standards-view-all"
                  onViewAll={() => switchTab('standards')}
                >
                  {catalogLoading ? (
                    <div className="flex gap-4">
                      {[0, 1, 2, 3, 4, 5].map((idx) => (
                        <BookSkeletonCard key={idx} />
                      ))}
                    </div>
                  ) : (
                    filteredStandards.map((std) => renderStandardBook(std, 'w-[176px]'))
                  )}
                </BookshelfRow>

                {/* Bookshelf 3: Specialty Practice Shelf */}
                {availableTopicShelfTabs.length > 0 ? (
                  <BookshelfRow
                    testId="knowledge-topic-shelf-section"
                    icon={<Compass className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />}
                    title={zh ? '工程专题书架' : 'Engineering Practice Shelves'}
                    headerExtra={
                      <div className="flex flex-wrap items-center gap-1">
                        {availableTopicShelfTabs.map((catName) => (
                          <button
                            key={catName}
                            type="button"
                            data-testid={`kb-topic-shelf-${catName}`}
                            onClick={() => setTopicShelfCategory(catName)}
                            className={`h-7 rounded-lg px-2 text-[11.5px] font-medium transition ${
                              topicShelfCategory === catName
                                ? 'bg-accent text-white'
                                : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                            }`}
                          >
                            {catName}
                          </button>
                        ))}
                      </div>
                    }
                    viewAllLabel={zh ? '进入该专题' : 'Explore category'}
                    viewAllTestId="kb-shelf-topic-view-all"
                    onViewAll={() => switchTab('wiki', { wikiCategory: topicShelfCategory })}
                  >
                    {topicShelfLoading && topicShelfItems.length === 0 ? (
                      <div className="flex gap-4">
                        {[0, 1, 2, 3, 4, 5].map((idx) => (
                          <BookSkeletonCard key={idx} />
                        ))}
                      </div>
                    ) : topicShelfItems.length === 0 ? (
                      <div className="flex h-[218px] w-full items-center justify-center rounded-xl border border-ds-border-muted bg-ds-card px-6 text-[12.5px] text-ds-muted">
                        {zh ? '该专题暂无已复核条目，可关闭「仅看已复核」查看全部资料。' : 'No reviewed items in this shelf yet.'}
                      </div>
                    ) : (
                      topicShelfItems.map((item) => renderWikiBook(item, 'w-[176px]'))
                    )}
                  </BookshelfRow>
                ) : null}
              </>
            ) : tab === 'local' ? (
              /* Expanded Local Private Knowledge Base Shelf View */
              <section
                data-testid="knowledge-local-section"
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOverLocal(true)
                }}
                onDragLeave={() => setDragOverLocal(false)}
                onDrop={(e) => void handleDropLocalFiles(e)}
                className={`flex flex-col gap-5 rounded-2xl transition ${
                  dragOverLocal ? 'ring-2 ring-accent ring-offset-2 ring-offset-ds-main' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted pb-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      data-testid="kb-back-to-shelves-btn"
                      onClick={returnToShelves}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{zh ? '返回书架' : 'Back to shelves'}</span>
                    </button>
                    <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-ds-ink">
                      {zh ? `本地私有资料书架（${filteredLocalDocs.length} 份）` : `Local Engineering Library (${filteredLocalDocs.length})`}
                    </h2>
                    <span className="rounded-full bg-ds-subtle px-2.5 py-0.5 text-[11px] font-medium text-ds-muted">
                      {zh
                        ? `${localStats.totalPages} 页 · ${localStats.totalChunks} 个全文切片`
                        : `${localStats.totalPages} pages · ${localStats.totalChunks} chunks`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="kb-local-import-files-btn"
                      disabled={localImporting}
                      onClick={() => void handlePickImportLocal(false)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
                    >
                      {localImporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                      <span>{zh ? '导入 PDF / 文档' : 'Import Files'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="kb-local-import-folder-btn"
                      disabled={localImporting}
                      onClick={() => void handlePickImportLocal(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-accent" />
                      <span>{zh ? '导入文件夹' : 'Import Folder'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="kb-local-import-rwkb-btn"
                      disabled={localImporting}
                      onClick={() => void handlePickImportOrgPack()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                    >
                      <Package className="h-3.5 w-3.5 text-violet-500" />
                      <span>{zh ? '导入 .rwkb 组织包' : 'Import .rwkb Pack'}</span>
                    </button>
                  </div>
                </div>

                {/* Installed .rwkb Organization Standard Packs (hot-swap & enable/disable strip) */}
                {orgPacks.length > 0 ? (
                  <div
                    data-testid="kb-org-packs-bar"
                    className="flex flex-col gap-2 rounded-xl border border-ds-border-muted bg-ds-card p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-ds-ink">
                        <Package className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                        <span>{zh ? `已安装 .rwkb 组织规范包（${orgPacks.length} 个 · 支持同名热替换）` : `Installed .rwkb Org Packs (${orgPacks.length})`}</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {orgPacks.map((pack) => (
                        <div
                          key={pack.packId}
                          data-testid={`kb-org-pack-row-${pack.packId}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-main/70 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-[12.5px] font-semibold text-ds-ink">{pack.name}</span>
                              <span className="rounded bg-violet-600/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
                                v{pack.version}
                              </span>
                              {pack.regionTag ? (
                                <span className="rounded bg-amber-600/12 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                                  {pack.regionTag}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-ds-muted">
                              {[pack.organization, zh ? `${pack.docCount} 份文档` : `${pack.docCount} docs`].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`kb-org-pack-toggle-${pack.packId}`}
                              onClick={() => void handleToggleOrgPack(pack)}
                              className={`h-7 rounded-md px-2 text-[11px] font-medium transition ${
                                pack.enabled
                                  ? 'bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/25 dark:bg-emerald-500/20 dark:text-emerald-300'
                                  : 'border border-ds-border bg-ds-card text-ds-muted hover:text-ds-ink'
                              }`}
                            >
                              {pack.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '已停用' : 'Disabled')}
                            </button>
                            <button
                              type="button"
                              data-testid={`kb-org-pack-delete-${pack.packId}`}
                              onClick={() => void handleDeleteOrgPack(pack)}
                              aria-label={zh ? `移除组织规范包 ${pack.name}` : `Remove ${pack.name}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border bg-ds-card text-ds-muted transition hover:border-red-300 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Layer & Authority Tier Filter Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      ['all', zh ? `全部本地 (${localStats.totalDocs})` : `All (${localStats.totalDocs})`],
                      ['local_personal', zh ? `个人库 (${localStats.personalDocs})` : `Personal (${localStats.personalDocs})`],
                      ['local_project', zh ? `当前项目库 (${localStats.projectDocs})` : `Project (${localStats.projectDocs})`],
                      ['org_pack', zh ? `组织规范包 (${localStats.orgPackDocs ?? 0})` : `Org Packs (${localStats.orgPackDocs ?? 0})`]
                    ] as Array<[LocalLayerFilter, string]>).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`kb-local-layer-${id}`}
                        onClick={() => setLocalLayerFilter(id)}
                        className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition ${
                          localLayerFilter === id
                            ? 'bg-accent text-white'
                            : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {([
                      ['all', zh ? '全部层级' : 'All Tiers'],
                      ['district', zh ? AUTHORITY_TIER_LABEL_ZH.district : AUTHORITY_TIER_LABEL_EN.district],
                      ['municipal', zh ? AUTHORITY_TIER_LABEL_ZH.municipal : AUTHORITY_TIER_LABEL_EN.municipal],
                      ['provincial', zh ? AUTHORITY_TIER_LABEL_ZH.provincial : AUTHORITY_TIER_LABEL_EN.provincial],
                      ['national', zh ? AUTHORITY_TIER_LABEL_ZH.national : AUTHORITY_TIER_LABEL_EN.national],
                      ['internal', zh ? AUTHORITY_TIER_LABEL_ZH.internal : AUTHORITY_TIER_LABEL_EN.internal]
                    ] as Array<[LocalTierFilter, string]>).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`kb-local-tier-${id}`}
                        onClick={() => setLocalTierFilter(id)}
                        className={`h-7 rounded-lg px-2 text-[11px] font-medium transition ${
                          localTierFilter === id
                            ? 'bg-ds-ink text-ds-card'
                            : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {localLoading && localDocs.length === 0 ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                    {[0, 1, 2, 3, 4, 5].map((idx) => (
                      <BookSkeletonCard key={idx} className="w-full" />
                    ))}
                  </div>
                ) : filteredLocalDocs.length === 0 ? (
                  <div
                    data-testid="kb-local-dropzone"
                    className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-ds-border bg-ds-card px-6 py-12 text-center"
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent">
                      <Upload className="h-6 w-6" aria-hidden="true" />
                    </span>
                    <div className="max-w-[460px]">
                      <h3 className="text-[14.5px] font-semibold text-ds-ink">
                        {localLayerFilter === 'local_project' && !activeProjectId
                          ? (zh ? '请先在左侧选择或打开工程工作区' : 'Open a workspace for project documents')
                          : (zh ? '将本地 PDF 规范、地勘报告或 Markdown 资料拖放到此处' : 'Drag & drop local PDF, Markdown, TXT, or DOCX files here')}
                      </h3>
                      <p className="mt-1 text-[12px] leading-relaxed text-ds-muted">
                        {zh
                          ? '资料完全保存在本机 SQLite 索引中（~/.workwise/knowledge），支持断网检索、PDF 原页 PNG 核对与五级规范冲突裁决。'
                          : 'Indexed locally in SQLite with zero cloud upload. Supports offline full-text search, PDF original-page PNG viewing, and 5-tier authority resolution.'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4 pb-6">
                    {filteredLocalDocs.map((doc) => renderLocalBook(doc, 'w-full'))}
                  </div>
                )}
              </section>
            ) : tab === 'standards' ? (
              /* Expanded Offline Standards Shelf View */
              <section data-testid="knowledge-standards-section" className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted pb-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      data-testid="kb-back-to-shelves-btn"
                      onClick={returnToShelves}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{zh ? '返回书架' : 'Back to shelves'}</span>
                    </button>
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-ds-ink">
                      {zh ? `离线权威规范书架（${filteredStandards.length} 部）` : `Offline Authoritative Standards (${filteredStandards.length})`}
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
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => (
                      <BookSkeletonCard key={idx} className="w-full" />
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4 pb-6">
                    {filteredStandards.map((std) => renderStandardBook(std, 'w-full'))}
                  </div>
                )}
              </section>
            ) : (
              /* Expanded Official Public Wiki Shelf View (Back button + Category Filter + Paginated Load More) */
              <section data-testid="knowledge-wiki-section" className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted pb-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      data-testid="kb-back-to-shelves-btn"
                      onClick={returnToShelves}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{zh ? '返回书架' : 'Back to shelves'}</span>
                    </button>
                    <Globe className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-ds-ink">
                      {wikiSelectedCategory === 'all'
                        ? (zh ? '官方工程知识库书架' : 'Official Engineering Wiki')
                        : `${zh ? '官方百科 · ' : 'Wiki · '}${wikiSelectedCategory}`}
                    </h2>
                    <span data-testid="kb-wiki-count-label" className="rounded-full bg-ds-subtle px-2.5 py-0.5 text-[11.5px] font-medium text-ds-muted">
                      {zh
                        ? `已显示 ${wikiItems.length} / 共 ${wikiTotal || wikiItems.length} 篇`
                        : `Showing ${wikiItems.length} of ${wikiTotal || wikiItems.length}`}
                    </span>
                  </div>

                  {wikiSource === 'unavailable' ? (
                    <span data-testid="knowledge-wiki-offline-pill" className="rounded-md bg-amber-600/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                      {zh ? '官网百科离线 · 可返回查看本地 24 部规范' : 'Public Wiki offline'}
                    </span>
                  ) : null}
                </div>

                {/* Category filter chips */}
                {wikiCategories.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Layers className="mr-0.5 h-3.5 w-3.5 text-ds-faint" aria-hidden="true" />
                    <button
                      type="button"
                      data-testid="kb-wiki-category-all"
                      onClick={() => setWikiSelectedCategory('all')}
                      className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition ${
                        wikiSelectedCategory === 'all'
                          ? 'bg-accent text-white'
                          : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                      }`}
                    >
                      {zh ? `全部分类 (${wikiTotalEngineering || wikiTotal})` : `All (${wikiTotalEngineering || wikiTotal})`}
                    </button>
                    {wikiCategories.slice(0, 12).map((cat) => (
                      <button
                        key={cat.name}
                        type="button"
                        data-testid={`kb-wiki-category-${cat.name}`}
                        onClick={() => setWikiSelectedCategory(cat.name)}
                        className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition ${
                          wikiSelectedCategory === cat.name
                            ? 'bg-accent text-white'
                            : 'border border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                        }`}
                      >
                        {cat.name} ({cat.count})
                      </button>
                    ))}
                  </div>
                ) : null}

                {wikiLoading && wikiItems.length === 0 ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((idx) => (
                      <BookSkeletonCard key={idx} className="w-full" />
                    ))}
                  </div>
                ) : wikiItems.length === 0 ? (
                  <div className="rounded-xl border border-ds-border-muted bg-ds-card px-6 py-10 text-center text-[13px] text-ds-muted">
                    {zh ? '当前筛选条件下暂无官方百科条目，可切换分类或返回书架。' : 'No Wiki documents match this filter.'}
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-4">
                      {wikiItems.map((item) => renderWikiBook(item, 'w-full'))}
                    </div>

                    <div className="flex flex-col items-center gap-2 pb-8 pt-2">
                      {wikiHasMore ? (
                        <button
                          type="button"
                          data-testid="kb-wiki-load-more-btn"
                          disabled={wikiLoadingMore}
                          onClick={() =>
                            void fetchWikiCatalogPage({
                              category: wikiSelectedCategory,
                              reviewedOnly: onlyReviewed,
                              offset: wikiItems.length,
                              append: true
                            })
                          }
                          className="inline-flex h-10 items-center gap-2 rounded-xl border border-ds-border bg-ds-card px-5 text-[13px] font-medium text-ds-ink shadow-xs transition hover:border-accent/45 hover:bg-ds-hover disabled:opacity-50"
                        >
                          {wikiLoadingMore ? (
                            <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
                          ) : null}
                          <span>
                            {wikiLoadingMore
                              ? (zh ? '正在加载更多书籍…' : 'Loading more…')
                              : (zh ? `显示更多（还有 ${remainingWikiCount} 篇）` : `Load more (${remainingWikiCount} remaining)`)}
                          </span>
                        </button>
                      ) : (
                        <span className="text-[12px] text-ds-faint">
                          {zh ? `已展示当前分类全部 ${wikiItems.length} 篇工程资料` : `All ${wikiItems.length} documents loaded`}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}
          </div>
        </div>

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

      {activeCitation ? (
        <CitationPageDrawer
          doc={activeCitation.doc}
          initialPage={activeCitation.initialPage}
          initialViewMode={activeCitation.initialViewMode}
          highlightQuery={activeCitation.highlightQuery}
          onClose={() => setActiveCitation(null)}
          onDocUpdated={(updated) => {
            setLocalDocs((prev) => prev.map((d) => (d.id === updated.id ? updated : d)))
            setActiveCitation((cur) => (cur && cur.doc.id === updated.id ? { ...cur, doc: updated } : cur))
          }}
          onDeleteDoc={handleDeleteLocalDoc}
          onAsk={(doc, pageNum, excerpt) => askAboutLocalDoc(doc, pageNum, excerpt)}
          onInsertToWrite={(md, title) => {
            setActiveCitation(null)
            handleInsertMarkdown(md, title)
          }}
        />
      ) : null}

      {activeStandard ? (
        <StandardBookDrawer
          standard={activeStandard}
          onClose={() => setActiveStandard(null)}
          onAsk={(std) => askAboutStandard(std)}
          onInsertToWrite={(md, title) => {
            setActiveStandard(null)
            handleInsertMarkdown(md, title)
          }}
        />
      ) : null}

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
          onInsertToWrite={(md, title) => {
            setActiveDoc(null)
            handleInsertMarkdown(md, title)
          }}
        />
      ) : null}
    </div>
  )
}
