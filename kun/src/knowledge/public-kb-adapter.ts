import type {
  PublicKbCatalogCategoryV1,
  PublicKbCatalogItemV1,
  PublicKbCatalogResponseV1,
  PublicKbReviewStatusV1,
  PublicKbSearchItemV1,
  PublicKbSearchResponseV1,
  PublicKbSourceRefV1
} from '../contracts/knowledge-library.js'

export const DEFAULT_PUBLIC_KB_BASE_URL = 'https://kb.railwise.cn'
export const LEGACY_PUBLIC_KB_API_BASE_URL = 'https://api.railwise.cn'
const DEFAULT_TIMEOUT_MS = 4_000
const CATALOG_TIMEOUT_MS = 8_000
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1_000
const CATALOG_CACHE_TTL_MS = 10 * 60 * 1_000
const MAX_CACHE_ENTRIES = 128

export type PublicKbDomainFilter = 'engineering' | 'all'

export interface SearchPublicKbOptions {
  query: string
  limit?: number
  domain?: PublicKbDomainFilter
  onlyReviewed?: boolean
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  bypassCache?: boolean
}

export interface FetchPublicKbDocumentOptions {
  slug: string
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface PublicKbDocumentResult {
  ok: boolean
  slug: string
  url: string
  contentType?: string
  markdown?: string
  error?: string
}

type CacheEntry = {
  response: PublicKbSearchResponseV1
  storedAt: number
}

type CatalogCacheEntry = {
  totalAllDocs: number
  allItems: PublicKbCatalogItemV1[]
  engineeringItems: PublicKbCatalogItemV1[]
  filteredOutNoise: number
  storedAt: number
}

const searchCache = new Map<string, CacheEntry>()
const catalogCache = new Map<string, CatalogCacheEntry>()

export function clearPublicKbAdapterCache(): void {
  searchCache.clear()
  catalogCache.clear()
}

export interface FetchPublicKbCatalogOptions {
  category?: string
  onlyReviewed?: boolean
  domain?: PublicKbDomainFilter
  query?: string
  offset?: number
  limit?: number
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  bypassCache?: boolean
}

export function normalizePublicKbBaseUrl(raw?: string): string {
  const trimmed = raw?.trim().replace(/\/+$/, '') ?? ''
  if (!trimmed || trimmed.toLowerCase() === LEGACY_PUBLIC_KB_API_BASE_URL) {
    return DEFAULT_PUBLIC_KB_BASE_URL
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return DEFAULT_PUBLIC_KB_BASE_URL
    }
    return parsed.origin
  } catch {
    return DEFAULT_PUBLIC_KB_BASE_URL
  }
}

export function resolveSafePublicKbUrl(rawUrl: string, baseUrl: string): string | null {
  try {
    const base = new URL(baseUrl)
    const resolved = new URL(rawUrl, base)
    if (resolved.protocol !== base.protocol || resolved.origin !== base.origin) {
      return null
    }
    return resolved.toString()
  } catch {
    return null
  }
}

function normalizeReviewStatus(value: unknown): PublicKbReviewStatusV1 {
  if (value === 'reviewed' || value === 'unreviewed' || value === 'rejected') {
    return value
  }
  return 'unknown'
}

export function isNonEngineeringKbNoise(item: {
  slug?: string
  url?: string
  scope?: string
  docType?: string
  category?: string
  reviewStatus?: string
}): boolean {
  const slug = (item.slug ?? '').toLowerCase()
  const url = (item.url ?? '').toLowerCase()
  const scope = (item.scope ?? '').toLowerCase()
  const docType = (item.docType ?? '').toLowerCase()
  const category = (item.category ?? '').toLowerCase()
  const reviewStatus = (item.reviewStatus ?? '').toLowerCase()

  if (reviewStatus === 'rejected' || scope === 'excluded') return true
  if (scope === 'learning') return true
  if (docType === 'visual-glossary') return true
  if (slug === 'vibe-coding' || slug.startsWith('vibe-coding/')) return true
  if (url.includes('/vibe-coding')) return true
  if (category.includes('vibe coding')) return true
  return false
}

function parseSourceRefs(value: unknown): PublicKbSourceRefV1[] {
  if (!Array.isArray(value)) return []
  const out: PublicKbSourceRefV1[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const obj = raw as Record<string, unknown>
    if (typeof obj.title !== 'string' || !obj.title.trim()) continue
    out.push({
      title: obj.title.trim(),
      ...(typeof obj.type === 'string' && obj.type.trim() ? { type: obj.type.trim() } : {}),
      ...(typeof obj.sourceStatus === 'string' && obj.sourceStatus.trim() ? { sourceStatus: obj.sourceStatus.trim() } : {}),
      ...(typeof obj.applicability === 'string' && obj.applicability.trim() ? { applicability: obj.applicability.trim() } : {})
    })
  }
  return out
}

function extractRawScore(row: Record<string, unknown>): number {
  if (typeof row.score === 'number' && Number.isFinite(row.score)) return row.score
  const scores = row.scores
  if (scores && typeof scores === 'object') {
    const s = scores as Record<string, unknown>
    if (typeof s.rerank === 'number' && Number.isFinite(s.rerank)) return s.rerank
    if (typeof s.fused === 'number' && Number.isFinite(s.fused)) return s.fused
    if (typeof s.keyword === 'number' && Number.isFinite(s.keyword)) return s.keyword
    if (typeof s.vector === 'number' && Number.isFinite(s.vector)) return s.vector
  }
  return 0.5
}

export function computeWeightedKbScore(
  rawScore: number,
  reviewStatus: PublicKbReviewStatusV1,
  evidenceEligible: boolean,
  scope?: string
): number {
  let weighted = rawScore
  if (reviewStatus === 'reviewed') weighted += 0.2
  if (evidenceEligible) weighted += 0.15
  if (scope === 'engineering') weighted += 0.05
  return Number(weighted.toFixed(4))
}

function parseRawResults(
  payload: unknown,
  baseUrl: string,
  domain: PublicKbDomainFilter,
  onlyReviewed: boolean,
  limit: number
): {
  items: PublicKbSearchItemV1[]
  filteredOutNoise: number
  total: number
  indexVersion?: string
  releaseId?: string
  durationMs?: number
} | null {
  if (!payload || typeof payload !== 'object') return null
  const obj = payload as Record<string, unknown>
  const rows = Array.isArray(obj.results) ? obj.results : null
  if (!rows) return null

  const items: PublicKbSearchItemV1[] = []
  let filteredOutNoise = 0

  for (const entry of rows) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    const rawUrl = typeof row.url === 'string' ? row.url.trim() : ''
    const snippet = typeof row.snippet === 'string'
      ? row.snippet.trim()
      : typeof row.description === 'string'
        ? row.description.trim()
        : ''
    if (!title || !rawUrl) continue
    const url = resolveSafePublicKbUrl(rawUrl, baseUrl)
    if (!url) continue

    const slug = typeof row.slug === 'string' && row.slug.trim()
      ? row.slug.trim()
      : new URL(url).pathname.replace(/^\/+|\/+$/g, '')
    const scope = typeof row.scope === 'string' ? row.scope.trim() : undefined
    const docType = typeof row.docType === 'string' ? row.docType.trim() : undefined
    const category = typeof row.category === 'string' ? row.category.trim() : undefined
    const reviewStatus = normalizeReviewStatus(row.reviewStatus)
    const evidenceEligible = row.evidenceEligible === true
    const agentCallable = row.agentCallable === true

    if (reviewStatus === 'rejected') {
      filteredOutNoise += 1
      continue
    }
    if (domain === 'engineering' && isNonEngineeringKbNoise({ slug, url, scope, docType, category, reviewStatus })) {
      filteredOutNoise += 1
      continue
    }
    if (onlyReviewed && reviewStatus !== 'reviewed') {
      continue
    }

    const rawScore = extractRawScore(row)
    const score = computeWeightedKbScore(rawScore, reviewStatus, evidenceEligible, scope)
    const headingPath = Array.isArray(row.headingPath)
      ? row.headingPath.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
      : []

    items.push({
      layer: 'public_kb',
      slug,
      title,
      url,
      ...(typeof row.description === 'string' && row.description.trim() ? { description: row.description.trim() } : {}),
      snippet: snippet.slice(0, 1_800),
      ...(category ? { category } : {}),
      ...(docType ? { docType } : {}),
      ...(scope ? { scope } : {}),
      headingPath,
      reviewStatus,
      evidenceEligible,
      agentCallable,
      ...(typeof row.standardStatus === 'string' && row.standardStatus.trim() ? { standardStatus: row.standardStatus.trim() } : {}),
      ...(typeof row.sourceLabel === 'string' && row.sourceLabel.trim() ? { sourceLabel: row.sourceLabel.trim() } : {}),
      sources: parseSourceRefs(row.sources),
      score,
      rawScore: Number(rawScore.toFixed(4))
    })
  }

  items.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
  const sliced = items.slice(0, limit)
  const totalFromApi = typeof obj.total === 'number' && Number.isFinite(obj.total) && obj.total >= 0
    ? Math.max(sliced.length, Math.floor(obj.total) - filteredOutNoise)
    : sliced.length

  return {
    items: sliced,
    filteredOutNoise,
    total: totalFromApi,
    ...(typeof obj.indexVersion === 'string' ? { indexVersion: obj.indexVersion } : {}),
    ...(typeof obj.releaseId === 'string' ? { releaseId: obj.releaseId } : {}),
    ...(typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) ? { durationMs: obj.durationMs } : {})
  }
}

export async function searchPublicKb(options: SearchPublicKbOptions): Promise<PublicKbSearchResponseV1> {
  const query = options.query.trim().slice(0, 240)
  const limit = Math.max(1, Math.min(20, Math.round(options.limit ?? 6)))
  const domain: PublicKbDomainFilter = options.domain === 'all' ? 'all' : 'engineering'
  const onlyReviewed = options.onlyReviewed === true
  const baseUrl = normalizePublicKbBaseUrl(options.baseUrl)
  const timeoutMs = Math.max(500, Math.min(15_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const fetchFn = options.fetchImpl ?? fetch

  if (!query) {
    return {
      source: 'unavailable',
      query: '',
      domain,
      onlyReviewed,
      baseUrl,
      filteredOutNoise: 0,
      total: 0,
      results: []
    }
  }

  const cacheKey = `${baseUrl}|${domain}|${onlyReviewed}|${limit}|${query.toLowerCase()}`
  const now = Date.now()
  if (!options.bypassCache) {
    const cached = searchCache.get(cacheKey)
    if (cached && now - cached.storedAt < SEARCH_CACHE_TTL_MS) {
      return cached.response
    }
  }

  // Over-fetch slightly when filtering out non-engineering noise or unreviewed entries.
  const requestLimit = Math.min(20, domain === 'engineering' || onlyReviewed ? Math.max(limit * 2, limit + 4) : limit)
  const searchUrl = new URL('/api/v1/search', baseUrl)
  searchUrl.searchParams.set('q', query)
  searchUrl.searchParams.set('limit', String(requestLimit))

  try {
    const response = await fetchFn(searchUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      throw new Error(`Public KB search returned HTTP ${response.status}`)
    }
    const parsed = parseRawResults(await response.json(), baseUrl, domain, onlyReviewed, limit)
    if (!parsed) {
      throw new Error('Public KB search returned invalid JSON payload')
    }
    const result: PublicKbSearchResponseV1 = {
      source: 'api',
      query,
      domain,
      onlyReviewed,
      baseUrl,
      ...(parsed.indexVersion ? { indexVersion: parsed.indexVersion } : {}),
      ...(parsed.releaseId ? { releaseId: parsed.releaseId } : {}),
      ...(parsed.durationMs !== undefined ? { durationMs: parsed.durationMs } : {}),
      filteredOutNoise: parsed.filteredOutNoise,
      total: parsed.total,
      results: parsed.items
    }
    if (searchCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = searchCache.keys().next().value
      if (oldestKey) searchCache.delete(oldestKey)
    }
    searchCache.set(cacheKey, { response: result, storedAt: now })
    return result
  } catch {
    const stale = searchCache.get(cacheKey)
    if (stale) {
      return { ...stale.response, source: 'stale-cache' }
    }
    return {
      source: 'unavailable',
      query,
      domain,
      onlyReviewed,
      baseUrl,
      filteredOutNoise: 0,
      total: 0,
      results: []
    }
  }
}

export async function fetchPublicKbDocument(options: FetchPublicKbDocumentOptions): Promise<PublicKbDocumentResult> {
  const slug = options.slug.trim().replace(/^\/+|\/+$/g, '')
  const baseUrl = normalizePublicKbBaseUrl(options.baseUrl)
  const timeoutMs = Math.max(500, Math.min(15_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const fetchFn = options.fetchImpl ?? fetch

  if (!slug || slug.includes('..')) {
    return { ok: false, slug, url: baseUrl, error: 'Invalid knowledge document slug.' }
  }

  const docUrl = resolveSafePublicKbUrl(`/api/v1/doc/${encodeURI(slug)}?format=markdown`, baseUrl)
  const canonicalFallbackUrl = resolveSafePublicKbUrl(`/${encodeURI(slug)}/`, baseUrl) ?? baseUrl
  if (!docUrl) {
    return { ok: false, slug, url: baseUrl, error: 'Blocked unsafe knowledge document URL.' }
  }

  const resolveCanonicalFromMarkdown = (md: string): string => {
    const match = md.match(/^---[\s\S]*?^canonicalUrl:\s*['"]?([^\s'"]+)['"]?[\s\S]*?^---/m)
    if (match?.[1]) {
      const safe = resolveSafePublicKbUrl(match[1], baseUrl)
      if (safe) return safe
    }
    return canonicalFallbackUrl
  }

  try {
    const response = await fetchFn(docUrl, {
      method: 'GET',
      headers: { Accept: 'text/markdown, text/plain;q=0.9, application/json;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      return { ok: false, slug, url: canonicalFallbackUrl, error: `HTTP ${response.status}` }
    }
    const contentType = response.headers.get('content-type') ?? ''
    const raw = await response.text()
    if (contentType.includes('application/json')) {
      try {
        const json = JSON.parse(raw) as Record<string, unknown>
        const markdown = typeof json.markdown === 'string'
          ? json.markdown
          : typeof json.content === 'string'
            ? json.content
            : raw
        const canonical = typeof json.canonicalUrl === 'string'
          ? (resolveSafePublicKbUrl(json.canonicalUrl, baseUrl) ?? resolveCanonicalFromMarkdown(markdown))
          : resolveCanonicalFromMarkdown(markdown)
        return { ok: true, slug, url: canonical, contentType, markdown: markdown.slice(0, 64_000) }
      } catch {
        return { ok: true, slug, url: resolveCanonicalFromMarkdown(raw), contentType, markdown: raw.slice(0, 64_000) }
      }
    }
    return { ok: true, slug, url: resolveCanonicalFromMarkdown(raw), contentType, markdown: raw.slice(0, 64_000) }
  } catch (error) {
    return {
      ok: false,
      slug,
      url: canonicalFallbackUrl,
      error: error instanceof Error ? error.message : 'Failed to fetch public KB document'
    }
  }
}

const PRIORITY_CATALOG_CATEGORIES = [
  '工程监测参考库',
  '专项技术方案样板',
  '核心场景指南',
  '项目案例',
  '城市更新测量监测专题',
  '工程任务包',
  '盾构隧道监测',
  '场景方案',
  '工程计算工具',
  '工程方法'
] as const

function parseCatalogDocuments(
  payload: unknown,
  baseUrl: string
): {
  totalAllDocs: number
  allItems: PublicKbCatalogItemV1[]
  engineeringItems: PublicKbCatalogItemV1[]
  filteredOutNoise: number
} | null {
  if (!payload || typeof payload !== 'object') return null
  const obj = payload as Record<string, unknown>
  const rows = Array.isArray(obj.documents)
    ? obj.documents
    : Array.isArray(obj.items)
      ? obj.items
      : null
  if (!rows) return null

  const allItems: PublicKbCatalogItemV1[] = []
  const engineeringItems: PublicKbCatalogItemV1[] = []
  let filteredOutNoise = 0

  for (const entry of rows) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    const rawSlug = typeof row.slug === 'string' ? row.slug.trim().replace(/^\/+|\/+$/g, '') : ''
    const rawUrl = typeof row.url === 'string' && row.url.trim()
      ? row.url.trim()
      : rawSlug
        ? `/${encodeURI(rawSlug)}/`
        : ''
    if (!title || !rawUrl) continue
    const url = resolveSafePublicKbUrl(rawUrl, baseUrl)
    if (!url) continue
    const slug = rawSlug || new URL(url).pathname.replace(/^\/+|\/+$/g, '')
    if (!slug) continue

    const scope = typeof row.scope === 'string' ? row.scope.trim() : undefined
    const docType = typeof row.docType === 'string' ? row.docType.trim() : undefined
    const category = typeof row.category === 'string' && row.category.trim() ? row.category.trim() : '综合资料'
    const reviewStatus = normalizeReviewStatus(row.reviewStatus)
    const evidenceEligible = row.evidenceEligible === true
    const agentCallable = row.agentCallable === true
    const description = typeof row.description === 'string' ? row.description.trim().slice(0, 600) : ''
    const sectionCount = typeof row.sectionCount === 'number' && Number.isFinite(row.sectionCount) && row.sectionCount >= 0
      ? Math.floor(row.sectionCount)
      : undefined
    const sourceLabel = typeof row.sourceLabel === 'string' && row.sourceLabel.trim() ? row.sourceLabel.trim() : undefined

    const item: PublicKbCatalogItemV1 = {
      layer: 'public_kb',
      slug,
      title,
      url,
      description,
      category,
      ...(docType ? { docType } : {}),
      reviewStatus,
      evidenceEligible,
      agentCallable,
      ...(sectionCount !== undefined ? { sectionCount } : {}),
      ...(sourceLabel ? { sourceLabel } : {})
    }
    allItems.push(item)

    if (reviewStatus === 'rejected' || isNonEngineeringKbNoise({ slug, url, scope, docType, category, reviewStatus })) {
      filteredOutNoise += 1
      continue
    }
    engineeringItems.push(item)
  }

  const rankItem = (item: PublicKbCatalogItemV1): number => {
    let score = 0
    if (item.reviewStatus === 'reviewed') score += 40
    if (item.evidenceEligible) score += 20
    if (item.agentCallable) score += 10
    const catIdx = PRIORITY_CATALOG_CATEGORIES.indexOf(item.category as (typeof PRIORITY_CATALOG_CATEGORIES)[number])
    if (catIdx >= 0) score += 18 - catIdx
    if (item.description.length > 24) score += 4
    return score
  }

  const compareItems = (a: PublicKbCatalogItemV1, b: PublicKbCatalogItemV1): number =>
    rankItem(b) - rankItem(a) || a.title.localeCompare(b.title, 'zh-Hans-CN')

  allItems.sort(compareItems)
  engineeringItems.sort(compareItems)

  return {
    totalAllDocs: rows.length,
    allItems,
    engineeringItems,
    filteredOutNoise
  }
}

function buildCatalogCategories(items: PublicKbCatalogItemV1[]): PublicKbCatalogCategoryV1[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = item.category || '综合资料'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => {
      const aPrio = PRIORITY_CATALOG_CATEGORIES.indexOf(a.name as (typeof PRIORITY_CATALOG_CATEGORIES)[number])
      const bPrio = PRIORITY_CATALOG_CATEGORIES.indexOf(b.name as (typeof PRIORITY_CATALOG_CATEGORIES)[number])
      if (aPrio >= 0 && bPrio >= 0) return aPrio - bPrio
      if (aPrio >= 0) return -1
      if (bPrio >= 0) return 1
      if (a.name === '综合资料') return 1
      if (b.name === '综合资料') return -1
      return b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN')
    })
}

function sliceCatalogResponse(
  entry: CatalogCacheEntry,
  source: PublicKbCatalogResponseV1['source'],
  options: {
    baseUrl: string
    domain: PublicKbDomainFilter
    category?: string
    onlyReviewed: boolean
    query?: string
    offset: number
    limit: number
  }
): PublicKbCatalogResponseV1 {
  const pool = options.domain === 'all' ? entry.allItems : entry.engineeringItems
  const reviewedPool = options.onlyReviewed ? pool.filter((item) => item.reviewStatus === 'reviewed') : pool
  const categories = buildCatalogCategories(reviewedPool)
  const category = options.category?.trim() || undefined
  const needle = options.query?.trim().toLowerCase() || ''

  const filtered = reviewedPool.filter((item) => {
    if (category && item.category !== category) return false
    if (!needle) return true
    return `${item.title} ${item.description} ${item.category} ${item.slug}`.toLowerCase().includes(needle)
  })

  const total = filtered.length
  const offset = Math.max(0, Math.min(options.offset, total))
  const items = filtered.slice(offset, offset + options.limit)

  return {
    source,
    baseUrl: options.baseUrl,
    domain: options.domain,
    ...(category ? { category } : {}),
    onlyReviewed: options.onlyReviewed,
    totalAllDocs: entry.totalAllDocs,
    totalEngineering: entry.engineeringItems.length,
    filteredOutNoise: entry.filteredOutNoise,
    total,
    offset,
    limit: options.limit,
    hasMore: offset + items.length < total,
    categories,
    items
  }
}

export async function fetchPublicKbCatalog(options: FetchPublicKbCatalogOptions = {}): Promise<PublicKbCatalogResponseV1> {
  const baseUrl = normalizePublicKbBaseUrl(options.baseUrl)
  const domain: PublicKbDomainFilter = options.domain === 'all' ? 'all' : 'engineering'
  const onlyReviewed = options.onlyReviewed === true
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset ?? 0)) : 0
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(60, Math.floor(options.limit ?? 24))) : 24
  const timeoutMs = Math.max(500, Math.min(20_000, options.timeoutMs ?? CATALOG_TIMEOUT_MS))
  const fetchFn = options.fetchImpl ?? fetch
  const now = Date.now()

  if (!options.bypassCache) {
    const cached = catalogCache.get(baseUrl)
    if (cached && now - cached.storedAt < CATALOG_CACHE_TTL_MS) {
      return sliceCatalogResponse(cached, 'catalog', {
        baseUrl,
        domain,
        category: options.category,
        onlyReviewed,
        query: options.query,
        offset,
        limit
      })
    }
  }

  const catalogUrl = resolveSafePublicKbUrl('/agent/v1/catalog.json', baseUrl)
  if (!catalogUrl) {
    return {
      source: 'unavailable',
      baseUrl,
      domain,
      ...(options.category?.trim() ? { category: options.category.trim() } : {}),
      onlyReviewed,
      totalAllDocs: 0,
      totalEngineering: 0,
      filteredOutNoise: 0,
      total: 0,
      offset,
      limit,
      hasMore: false,
      categories: [],
      items: []
    }
  }

  try {
    const response = await fetchFn(catalogUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      throw new Error(`Public KB catalog returned HTTP ${response.status}`)
    }
    const parsed = parseCatalogDocuments(await response.json(), baseUrl)
    if (!parsed) {
      throw new Error('Public KB catalog returned invalid JSON payload')
    }
    const entry: CatalogCacheEntry = { ...parsed, storedAt: now }
    catalogCache.set(baseUrl, entry)
    return sliceCatalogResponse(entry, 'catalog', {
      baseUrl,
      domain,
      category: options.category,
      onlyReviewed,
      query: options.query,
      offset,
      limit
    })
  } catch {
    const stale = catalogCache.get(baseUrl)
    if (stale) {
      return sliceCatalogResponse(stale, 'stale-cache', {
        baseUrl,
        domain,
        category: options.category,
        onlyReviewed,
        query: options.query,
        offset,
        limit
      })
    }
    return {
      source: 'unavailable',
      baseUrl,
      domain,
      ...(options.category?.trim() ? { category: options.category.trim() } : {}),
      onlyReviewed,
      totalAllDocs: 0,
      totalEngineering: 0,
      filteredOutNoise: 0,
      total: 0,
      offset,
      limit,
      hasMore: false,
      categories: [],
      items: []
    }
  }
}
