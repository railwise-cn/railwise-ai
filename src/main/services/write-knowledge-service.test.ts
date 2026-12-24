import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultWriteSettings } from '../../shared/app-settings'
import type { WriteInlineCompletionRequest } from '../../shared/write-inline-completion'
import {
  buildKnowledgeQuery,
  clearWriteKnowledgeCache,
  probeWriteKnowledgeBaseStatus,
  refreshWriteKnowledgeBase,
  retrieveWriteKnowledgeContext,
  searchWriteKnowledge
} from './write-knowledge-service'

function request(): WriteInlineCompletionRequest {
  return {
    prefix: '# 监测方案\n\n本项目沉降监测频率',
    suffix: '',
    currentFilePath: '/客户/秘密项目/方案.md',
    cursor: { line: 3, column: 10 },
    context: {
      language: 'markdown',
      currentLinePrefix: '本项目沉降监测频率',
      currentLineSuffix: '',
      previousLine: '# 监测方案',
      previousNonEmptyLine: '# 监测方案',
      nextLine: '',
      indentation: '',
      signals: {
        list: false, quote: false, heading: false, table: false, atLineEnd: true,
        endsWithSentencePunctuation: false, previousLineEndsWithSentencePunctuation: false,
        prefersNewLineCompletion: false, paragraphBreakOpportunity: false
      }
    },
    policy: { name: 'test', instruction: '', acceptanceCriteria: [], rejectionCriteria: [] },
    preview: { local: '请说明沉降监测频率', documentTail: '此处包含不应上传的完整正文' }
  }
}

let cachePath = ''

beforeEach(() => {
  cachePath = join(tmpdir(), `workwise-kb-${randomUUID()}.json`)
  vi.stubEnv('WORKWISE_KB_CACHE_PATH', cachePath)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  clearWriteKnowledgeCache()
  await rm(cachePath, { force: true })
})

describe('write-knowledge-service', () => {
  it('uses the live GET /api/v1/search contract on kb.railwise.cn, filters vibe-coding noise, and keeps paths out of the request', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      results: [
        {
          slug: 'vibe-coding/stack',
          title: 'Vibe Coding 技术栈',
          url: '/vibe-coding/stack/',
          scope: 'learning',
          docType: 'visual-glossary',
          reviewStatus: 'unreviewed',
          evidenceEligible: false,
          snippet: 'Vibe Coding 可视化图鉴',
          scores: { rerank: 0.99 }
        },
        {
          slug: 'monitoring/settlement',
          title: '沉降监测',
          url: '/monitoring/settlement/',
          scope: 'engineering',
          reviewStatus: 'reviewed',
          evidenceEligible: true,
          snippet: '监测频率应结合风险和工况确定。',
          scores: { rerank: 0.91 }
        }
      ]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await retrieveWriteKnowledgeContext(request(), defaultWriteSettings().knowledgeBase)

    expect(result.source).toBe('api')
    expect(result.snippets).toHaveLength(1)
    expect(result.snippets[0]).toMatchObject({
      title: '沉降监测',
      url: 'https://kb.railwise.cn/monitoring/settlement/',
      source: 'railwise-api'
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('https://kb.railwise.cn/api/v1/search?q=')
    expect(init.method).toBe('GET')
    expect(url).not.toContain(encodeURIComponent('/客户/秘密项目'))
    expect(url).not.toContain(encodeURIComponent('不应上传的完整正文'))
  })

  it('migrates legacy api.railwise.cn settings to kb.railwise.cn automatically', async () => {
    const fetchMock = vi.fn(async (_url: string | URL) => new Response(JSON.stringify({
      results: [{
        title: '沉降监测',
        url: '/monitoring/settlement/',
        scope: 'engineering',
        snippet: '监测频率要求。',
        scores: { rerank: 0.88 }
      }]
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const legacySettings = {
      ...defaultWriteSettings().knowledgeBase,
      apiBaseUrl: 'https://api.railwise.cn'
    }
    const result = await retrieveWriteKnowledgeContext(request(), legacySettings)
    expect(result.source).toBe('api')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('https://kb.railwise.cn/api/v1/search?q=')
  })

  it('falls back to the static index when the API response violates the contract', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/v1/search')) {
        return new Response(JSON.stringify({ results: [{ title: 'bad', url: 'https://evil.example/x' }] }), { status: 200 })
      }
      return new Response([
        '# RailWise',
        '- [沉降监测方法](https://kb.railwise.cn/monitoring/settlement) (工程监测) - 介绍沉降监测频率和复核要求。',
        '- [其他内容](https://kb.railwise.cn/other) (知识) - 与当前查询无关。'
      ].join('\n'), { status: 200, headers: { ETag: '"kb-v1"' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await retrieveWriteKnowledgeContext(request(), defaultWriteSettings().knowledgeBase)

    expect(result.source).toBe('static')
    expect(result.snippets[0]).toMatchObject({
      title: '沉降监测方法',
      source: 'railwise-static'
    })
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('https://kb.railwise.cn/api/v1/search?q=')
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('https://kb.railwise.cn/llms-full.txt')
  })

  it('builds a bounded keyword query without file metadata', () => {
    const keywords = buildKnowledgeQuery(request())
    expect(keywords.length).toBeLessThanOrEqual(12)
    expect(keywords.join(' ')).not.toContain('客户')
    expect(keywords.join(' ')).not.toContain('方案.md')
  })

  it('returns a clean directory summary without date-fragmented categories or excluded pages', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      '# RailWise Knowledge Base Full Index',
      '- [工程监测](https://kb.railwise.cn/monitoring) (engineering-method; searchable; 2026-07-09) - 工程监测知识。',
      '- [AI 工具](https://kb.railwise.cn/ai) (ai-guide; searchable; 2026-07-10) - AI 工具知识。',
      '- [工程知识地图](https://kb.railwise.cn/knowledge-map/) (landing; excluded; 2026-12-03) - 导航落地页。',
      '- [项目案例](https://kb.railwise.cn/case) (case-study; callable; 2026-07-11) - 案例知识。'
    ].join('\n'), { status: 200 })))

    const result = await searchWriteKnowledge('RailWise KB 中有哪些知识库？', defaultWriteSettings().knowledgeBase)

    expect(result.source).toBe('static')
    expect(result.totalEntries).toBe(3)
    expect(result.snippets).toHaveLength(3)
    expect(result.snippets.some((s) => s.url.includes('/knowledge-map'))).toBe(false)
    expect(result.categories).toEqual(expect.arrayContaining([
      { name: 'engineering-method', count: 1 },
      { name: 'ai-guide', count: 1 },
      { name: 'case-study', count: 1 }
    ]))
  })

  it('reports api status truthfully on probe and refresh when live /api/v1/search succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/v1/search')) {
        return new Response(JSON.stringify({
          results: [{
            title: 'GB 50911-2013',
            url: '/standards/gb50911/',
            scope: 'engineering',
            snippet: '城市轨道交通工程监测技术规范',
            scores: { rerank: 0.99 }
          }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('# Index\n- [GB 50911](https://kb.railwise.cn/standards/gb50911/) (standard-brief; searchable) - 规范。', { status: 200 })
    }))

    const probed = await probeWriteKnowledgeBaseStatus(defaultWriteSettings().knowledgeBase)
    expect(probed.state).toBe('api')

    const refreshed = await refreshWriteKnowledgeBase(defaultWriteSettings().knowledgeBase)
    expect(refreshed.state).toBe('api')
  })
})
