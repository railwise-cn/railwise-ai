import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PUBLIC_KB_BASE_URL,
  clearPublicKbAdapterCache,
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
})
