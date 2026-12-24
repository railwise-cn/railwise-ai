import { describe, expect, it, vi } from 'vitest'
import {
  extractCitationsFromText,
  mayContainStandardCitations,
  verifyCitationsInText,
  verifyCitationsOffline
} from './citation-verifier.js'
import { buildKnowledgeToolProviders } from '../adapters/tool/knowledge-tool-provider.js'

describe('citation-verifier', () => {
  it('fast-skips ordinary prose without standard references', () => {
    expect(mayContainStandardCitations('今天项目进度正常，已完成 12 个测点观测。')).toBe(false)
    expect(extractCitationsFromText('今天项目进度正常。')).toEqual([])
  })

  it('audits active, superseded, geotechnical, regional, and fabricated citations offline', () => {
    const text = [
      '本方案依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条、',
      '《岩土工程勘察规范》（GB 50021-2001(2009)）、',
      '《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）、',
      '《上海市基坑工程技术标准》（DG/TJ 08-2001-2016）编制；',
      '同时检查旧版《工程测量规范》（GB 50026-2007）、JGJ 120-99 与',
      '《城市地铁沉降人工智能预测规范》（GB 99999-2099）以及《虚构深基坑监测导则》。'
    ].join('')

    const report = verifyCitationsOffline(text)
    expect(report.total).toBe(8)
    expect(report.verifiedActive).toBe(4)
    expect(report.superseded).toBe(2)
    expect(report.unverifiedFabricated).toBe(2)
    expect(report.hasIssues).toBe(true)

    const byCode = new Map(report.items.map((item) => [item.normalizedCode ?? item.title, item]))
    expect(byCode.get('JGJ 120-2012')?.status).toBe('verified_active')
    expect(byCode.get('GB 50021-2001(2009)')?.status).toBe('verified_active')
    expect(byCode.get('DB33/T 1139-2017')?.status).toBe('verified_active')
    expect(byCode.get('DG/TJ 08-2001-2016')?.status).toBe('verified_active')
    expect(byCode.get('GB 50026-2007')).toMatchObject({
      status: 'superseded',
      replacementCode: 'GB 50026-2020'
    })
    expect(byCode.get('JGJ 120-99')).toMatchObject({
      status: 'superseded',
      replacementCode: 'JGJ 120-2012'
    })
    expect(byCode.get('GB 99999-2099')?.status).toBe('unverified_fabricated')
    expect(byCode.get('虚构深基坑监测导则')?.status).toBe('unverified_fabricated')
  })

  it('cross-verifies standards not in the offline catalog against public KB when enabled', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      total: 1,
      results: [{
        slug: 'standards/gb-50299-2018',
        title: 'GB/T 50299-2018 地下铁道工程施工质量验收标准',
        url: '/standards/gb-50299-2018/',
        scope: 'engineering',
        reviewStatus: 'reviewed',
        evidenceEligible: true,
        snippet: '地下铁道工程施工质量验收标准核心要点',
        scores: { rerank: 0.94 }
      }]
    }), { status: 200 }))

    const report = await verifyCitationsInText(
      '参照 GB/T 50299-2018 与 GB 88888-2099 执行。',
      { checkPublicKb: true, fetchImpl: fetchMock as unknown as typeof fetch }
    )

    expect(report.checkedPublicKb).toBe(true)
    expect(report.verifiedPublicKb).toBe(1)
    expect(report.unverifiedFabricated).toBe(1)
    const kbHit = report.items.find((i) => i.normalizedCode === 'GB/T 50299-2018')
    expect(kbHit).toMatchObject({
      status: 'verified_public_kb',
      publicUrl: 'https://kb.railwise.cn/standards/gb-50299-2018/',
      reviewStatus: 'reviewed'
    })
  })

  it('registers kb_search and kb_verify_citations tools in knowledge-tool-provider', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      total: 1,
      results: [{
        slug: 'scenarios/metro',
        title: '轨道交通保护区监测',
        url: '/scenarios/metro/',
        scope: 'engineering',
        reviewStatus: 'reviewed',
        evidenceEligible: true,
        snippet: '地保监测要点',
        scores: { rerank: 0.9 }
      }]
    }), { status: 200 }))

    const providers = buildKnowledgeToolProviders({ fetchImpl: fetchMock as unknown as typeof fetch })
    const tools = providers[0]!.tools
    expect(tools.map((t) => t.name)).toEqual([
      'kb_search',
      'kb_read_public_doc',
      'kb_verify_citations',
      'kb_list_offline_standards'
    ])

    const searchTool = tools.find((t) => t.name === 'kb_search')!
    const res = await searchTool.execute({ query: '基坑 抗隆起' }, { threadId: 't1', turnId: 'u1' } as never)
    const out = res.output as { publicKb: { results: unknown[] }; offlineStandards: { totalMatches: number } }
    expect(out.publicKb.results.length).toBe(1)
    expect(out.offlineStandards.totalMatches).toBeGreaterThan(0)
  })
})
