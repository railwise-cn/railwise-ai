import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PUBLIC_KB_BASE_URL,
  clearPublicKbAdapterCache,
  fetchPublicKbCatalog,
  fetchPublicKbDocument,
  isNonEngineeringKbNoise,
  normalizePublicKbBaseUrl,
  searchPublicKb
} from './public-kb-adapter.js'

afterEach(() => {
  clearPublicKbAdapterCache()
})

describe('public-kb-adapter', () => {
  it('migrates legacy api.railwise.cn to kb.railwise.cn while preserving custom origins', () => {
    expect(normalizePublicKbBaseUrl('https://api.railwise.cn')).toBe(DEFAULT_PUBLIC_KB_BASE_URL)
    expect(normalizePublicKbBaseUrl('https://api.railwise.cn/')).toBe(DEFAULT_PUBLIC_KB_BASE_URL)
    expect(normalizePublicKbBaseUrl('')).toBe(DEFAULT_PUBLIC_KB_BASE_URL)
    expect(normalizePublicKbBaseUrl('https://kb.internal.corp/subpath/')).toBe('https://kb.internal.corp')
  })

  it('calls GET /api/v1/search, resolves relative URLs, filters vibe-coding noise, and boosts reviewed results', async () => {
    const fetchMock = vi.fn(async (_url: string | URL) => new Response(JSON.stringify({
      queryId: 'q-1',
      indexVersion: 'dffb0f328232',
      releaseId: 'kb-dffb0f328232',
      total: 4,
      durationMs: 210,
      results: [
        {
          slug: 'vibe-coding/backend',
          title: '后端与数据',
          url: '/vibe-coding/backend/',
          category: 'Vibe Coding 可视化图鉴',
          docType: 'visual-glossary',
          scope: 'learning',
          reviewStatus: 'unreviewed',
          evidenceEligible: false,
          agentCallable: false,
          snippet: 'Vibe coding 术语图鉴',
          scores: { rerank: 0.99 }
        },
        {
          slug: 'scenarios/metro-protection-zone',
          title: '轨道交通保护区监测',
          url: '/scenarios/metro-protection-zone/',
          category: '工程场景',
          docType: 'scenario-guide',
          scope: 'engineering',
          reviewStatus: 'unreviewed',
          evidenceEligible: false,
          agentCallable: false,
          snippet: '城市轨道交通控制保护区监测方案要点',
          sources: [{ title: 'GB 50911-2013 城市轨道交通工程监测技术规范', type: 'standard' }],
          scores: { rerank: 0.92 }
        },
        {
          slug: 'standards/jgj-120-2012',
          title: 'JGJ 120-2012 建筑基坑支护技术规程',
          url: '/standards/jgj-120-2012/',
          category: '规范速查',
          docType: 'standard-brief',
          scope: 'engineering',
          reviewStatus: 'reviewed',
          evidenceEligible: true,
          agentCallable: true,
          snippet: '一级基坑抗隆起安全系数与弹性支点法',
          scores: { rerank: 0.85 }
        },
        {
          slug: 'evil-redirect',
          title: 'External spoof',
          url: 'https://evil.example/phish',
          scope: 'engineering',
          reviewStatus: 'reviewed',
          evidenceEligible: true,
          snippet: 'must be blocked',
          scores: { rerank: 1.0 }
        }
      ]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const response = await searchPublicKb({
      query: '基坑 保护区',
      limit: 5,
      domain: 'engineering',
      fetchImpl: fetchMock as unknown as typeof fetch
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const calledUrl = String(fetchMock.mock.calls[0]?.[0])
    expect(calledUrl).toContain('https://kb.railwise.cn/api/v1/search?q=')
    expect(response.source).toBe('api')
    expect(response.filteredOutNoise).toBe(1)
    expect(response.results).toHaveLength(2)
    // Reviewed + evidenceEligible (0.85 + 0.2 + 0.15 + 0.05 = 1.25) outranks unreviewed (0.92 + 0.05 = 0.97)
    expect(response.results[0]?.slug).toBe('standards/jgj-120-2012')
    expect(response.results[0]?.url).toBe('https://kb.railwise.cn/standards/jgj-120-2012/')
    expect(response.results[1]?.slug).toBe('scenarios/metro-protection-zone')
    expect(response.results.some((r) => r.url.includes('evil.example'))).toBe(false)
  })

  it('allows learning entries when domain=all and respects onlyReviewed=true', async () => {
    const fetchMock = vi.fn(async (_url: string | URL) => new Response(JSON.stringify({
      total: 2,
      results: [
        {
          slug: 'vibe-coding',
          title: 'Vibe Coding 图鉴',
          url: '/vibe-coding/',
          scope: 'learning',
          docType: 'visual-glossary',
          reviewStatus: 'unreviewed',
          evidenceEligible: false,
          snippet: '学习图鉴',
          scores: { rerank: 0.9 }
        },
        {
          slug: 'standards/gb-50911',
          title: 'GB 50911-2013',
          url: '/standards/gb-50911/',
          scope: 'engineering',
          reviewStatus: 'reviewed',
          evidenceEligible: true,
          snippet: '已复核规范',
          scores: { rerank: 0.8 }
        }
      ]
    }), { status: 200 }))

    const allRes = await searchPublicKb({
      query: 'vibe',
      domain: 'all',
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(allRes.results).toHaveLength(2)

    const reviewedOnly = await searchPublicKb({
      query: 'vibe',
      domain: 'all',
      onlyReviewed: true,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(reviewedOnly.results).toHaveLength(1)
    expect(reviewedOnly.results[0]?.reviewStatus).toBe('reviewed')
  })

  it('identifies non-engineering noise reliably and blocks path traversal in fetchPublicKbDocument', async () => {
    expect(isNonEngineeringKbNoise({ slug: 'vibe-coding/foo' })).toBe(true)
    expect(isNonEngineeringKbNoise({ scope: 'learning' })).toBe(true)
    expect(isNonEngineeringKbNoise({ reviewStatus: 'rejected' })).toBe(true)
    expect(isNonEngineeringKbNoise({ slug: 'scenarios/metro', scope: 'engineering', reviewStatus: 'unreviewed' })).toBe(false)

    const badDoc = await fetchPublicKbDocument({ slug: '../etc/passwd' })
    expect(badDoc.ok).toBe(false)

    const docFetch = vi.fn(async (url: string | URL) => new Response('# 地保监测\n正文', {
      status: 200,
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' }
    }))
    const goodDoc = await fetchPublicKbDocument({
      slug: 'scenarios/metro-protection-zone',
      fetchImpl: docFetch as unknown as typeof fetch
    })
    expect(goodDoc.ok).toBe(true)
    expect(String(docFetch.mock.calls[0]?.[0])).toBe('https://kb.railwise.cn/api/v1/doc/scenarios/metro-protection-zone?format=markdown')
    expect(goodDoc.url).toBe('https://kb.railwise.cn/scenarios/metro-protection-zone/')
    expect(goodDoc.markdown).toContain('# 地保监测')
  })

  it('fetches, caches, filters, categorizes, and paginates /agent/v1/catalog.json', async () => {
    const fetchMock = vi.fn(async (_url: string | URL) => new Response(JSON.stringify({
      schemaVersion: '1.0',
      documents: [
        {
          slug: 'vibe-coding/noise',
          title: 'Vibe Coding 图鉴',
          url: 'https://kb.railwise.cn/vibe-coding/noise/',
          category: 'Vibe Coding 可视化图鉴',
          docType: 'visual-glossary',
          reviewStatus: 'unreviewed',
          evidenceEligible: false
        },
        {
          slug: 'monitoring/doc-1',
          title: '自动化全站仪穿越监测指南',
          description: '介绍地铁保护区穿越监测布点与预警限值。',
          url: 'https://kb.railwise.cn/monitoring/doc-1/',
          category: '工程监测参考库',
          reviewStatus: 'reviewed',
          evidenceEligible: true
        },
        {
          slug: 'cases/doc-2',
          title: '深基坑紧邻地铁区间案例',
          description: '软土深基坑变形控制实例分析。',
          url: 'https://kb.railwise.cn/cases/doc-2/',
          category: '项目案例',
          reviewStatus: 'unreviewed',
          evidenceEligible: false
        },
        {
          slug: 'monitoring/doc-3',
          title: '静力水准沉降监测实施要点',
          description: '高精度静力水准安装与数据校准。',
          url: 'https://kb.railwise.cn/monitoring/doc-3/',
          category: '工程监测参考库',
          reviewStatus: 'reviewed',
          evidenceEligible: false
        }
      ]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const page1 = await fetchPublicKbCatalog({
      offset: 0,
      limit: 2,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(page1.source).toBe('catalog')
    expect(page1.totalAllDocs).toBe(4)
    expect(page1.filteredOutNoise).toBe(1)
    expect(page1.totalEngineering).toBe(3)
    expect(page1.total).toBe(3)
    expect(page1.hasMore).toBe(true)
    expect(page1.items).toHaveLength(2)
    expect(page1.items[0]?.slug).toBe('monitoring/doc-1')
    expect(page1.categories).toEqual([
      { name: '工程监测参考库', count: 2 },
      { name: '项目案例', count: 1 }
    ])

    // Page 2 is served from cache without refetching catalog.json
    const page2 = await fetchPublicKbCatalog({
      offset: 2,
      limit: 2,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(page2.items).toHaveLength(1)
    expect(page2.hasMore).toBe(false)

    // Category filter & onlyReviewed filter
    const filtered = await fetchPublicKbCatalog({
      category: '工程监测参考库',
      onlyReviewed: true,
      fetchImpl: fetchMock as unknown as typeof fetch
    })
    expect(filtered.total).toBe(2)
    expect(filtered.items.every((item) => item.category === '工程监测参考库' && item.reviewStatus === 'reviewed')).toBe(true)
  })
})
