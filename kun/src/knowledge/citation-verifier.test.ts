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
      'kb_read_local_page',
      'kb_resolve_authority',
      'kb_verify_citations',
      'kb_list_offline_standards'
    ])

    const searchTool = tools.find((t) => t.name === 'kb_search')!
    const res = await searchTool.execute({ query: '基坑 抗隆起' }, { threadId: 't1', turnId: 'u1' } as never)
    const out = res.output as { publicKb: { results: unknown[] }; offlineStandards: { totalMatches: number }; authorityResolution?: { winning: { standardCode?: string } | null } }
    expect(out.publicKb.results.length).toBe(1)
    expect(out.offlineStandards.totalMatches).toBeGreaterThan(0)
    expect(out.authorityResolution?.winning).toBeTruthy()

    const resolveTool = tools.find((t) => t.name === 'kb_resolve_authority')!
    const resolved = await resolveTool.execute(
      {
        projectRegion: '浙江',
        candidates: [
          { id: 'nat', title: '建筑基坑工程监测技术标准', standardCode: 'GB 50497-2019', authorityTier: 'national', regionTag: '全国', status: 'active', sourceLayer: 'public_kb', numericLimit: 20, unit: 'mm' },
          { id: 'prov', title: '浙江省轨交保护监测规程', standardCode: 'DB33/T 1139-2017', authorityTier: 'provincial', regionTag: '浙江', status: 'active', sourceLayer: 'local_personal', numericLimit: 10, unit: 'mm' }
        ]
      },
      { threadId: 't1', turnId: 'u1' } as never
    )
    expect((resolved.output as { winning: { id: string } }).winning.id).toBe('prov')
  })

  it('marks unindexed clauses on verified active standards softly instead of false-positive fabricated alarms', () => {
    const report = verifyCitationsOffline(
      '依据《工程测量标准》（GB 50026-2020）第 5.3.1 条及《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条执行。'
    )
    expect(report.hasIssues).toBe(false)
    expect(report.unverifiedFabricated).toBe(0)
    expect(report.verifiedActive).toBe(1)
    expect(report.clauseUnindexed).toBe(1)
    const clauseItem = report.items.find((i) => i.normalizedCode === 'GB 50026-2020')
    expect(clauseItem?.status).toBe('verified_standard_clause_unindexed')
    expect(clauseItem?.canonicalCitation).toBe('《工程测量标准》（GB 50026-2020）第5.3.1条')
  })

  it('handles markdown formatting, revision editions, deduplication, and avoids false positives on engineering IDs', () => {
    const messy = [
      '本次复核对比了 **`GB 50026-2007`**、**《岩土工程勘察规范》**（GB 50021-2001（2009年版））以及 `JGJ 120-99`。',
      '同时提及《城市轨道交通工程监测技术规范》与 GB 50911-2013（不应重复计数），以及团体标准 T/CECS 99999-2099。',
      '普通字段：2026-12-24、钻孔 ZK12-03、环号 R320-R335、测点 DB1-1、里程 K12+345、内存 16GB 或 GB 64 不得误判。'
    ].join('\n')

    const report = verifyCitationsOffline(messy)
    const codes = report.items.map((i) => i.normalizedCode)
    expect(codes.filter((c) => c === 'GB 50911-2013')).toHaveLength(1)
    expect(codes).toContain('GB 50026-2007')
    expect(codes).toContain('GB 50021-2001(2009)')
    expect(codes).toContain('JGJ 120-99')
    expect(codes).toContain('T/CECS 99999-2099')
    expect(codes).not.toContain('GB 64')
    expect(codes).not.toContain('DB1-1')
  })

  it('extracts clauses following inline code/bold wrappers and English clause/section labels', () => {
    const report = verifyCitationsOffline(
      'Follow `JGJ 120-2012` clause 4.1.1 and `GB 50026-2020` 第 5.3.1 条 as well as **GB 50911-2013** section 7.2.1.'
    )
    const jgj = report.items.find((i) => i.normalizedCode === 'JGJ 120-2012')
    const gb26 = report.items.find((i) => i.normalizedCode === 'GB 50026-2020')
    const gb11 = report.items.find((i) => i.normalizedCode === 'GB 50911-2013')
    expect(jgj).toMatchObject({ section: '4.1.1', status: 'verified_active' })
    expect(gb26).toMatchObject({ section: '5.3.1', status: 'verified_standard_clause_unindexed' })
    expect(gb11?.section).toBe('7.2.1')
    expect(report.hasIssues).toBe(false)
  })

  it('runs multiple public KB lookups in parallel and degrades gracefully on HTTP 502 outage', async () => {
    let activeInFlight = 0
    let maxInFlight = 0
    const parallelFetch = vi.fn(async (url: string | URL) => {
      activeInFlight += 1
      maxInFlight = Math.max(maxInFlight, activeInFlight)
      await new Promise((r) => setTimeout(r, 40))
      activeInFlight -= 1
      if (String(url).includes('55018')) {
        return new Response(JSON.stringify({
          total: 1,
          results: [{
            slug: 'standards/gb-55018',
            title: 'GB 55018-2021 工程测量通用规范',
            url: '/standards/gb-55018/',
            scope: 'engineering',
            reviewStatus: 'reviewed',
            evidenceEligible: true,
            snippet: 'GB 55018-2021 强制规范',
            scores: { rerank: 0.9 }
          }]
        }), { status: 200 })
      }
      return new Response('Bad Gateway', { status: 502 })
    })

    const report = await verifyCitationsInText(
      '涉及 GB 55018-2021、GB 55033-2022、GB 99991-2099、GB 99992-2099、GB 99993-2099 与 GB 50026-2020。',
      { checkPublicKb: true, maxPublicLookups: 5, fetchImpl: parallelFetch as unknown as typeof fetch }
    )
    expect(maxInFlight).toBeGreaterThanOrEqual(3)
    expect(report.verifiedActive).toBe(1)
    expect(report.verifiedPublicKb).toBe(1)
    expect(report.unverifiedFabricated).toBe(4)
  })
})
