// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { cleanWikiSnippet, KnowledgeHubView, resetKnowledgeHubCacheForTests } from './KnowledgeHubView'
import { normalizeKbBreadcrumbHeadings, renderKbArticleHtml, slugFromPublicKbUrl } from './PublicKbDocDrawer'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  resetKnowledgeHubCacheForTests()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear()
  })
  await i18n.changeLanguage('zh')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (root) await act(async () => root.unmount())
  container?.remove()
})

function clickBookCover(selector: string): void {
  const card = container.querySelector(selector)
  const trigger = card?.querySelector<HTMLElement>('[role="button"]')
  trigger?.click()
}

describe('KnowledgeHubView (Editorial Bookshelf Library)', () => {
  it('renders bookshelves without superseded ledger, opens book readers, supports resizable Q&A sidebar, and inserts into Write', async () => {
    const onAskInChat = vi.fn((_prompt: string) => undefined)
    const onInsertToWrite = vi.fn((_markdown: string, _title?: string) => true)

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            catalogVersion: '2026.2',
            totalStandards: 24,
            totalClauses: 82,
            standards: [
              {
                code: 'JGJ 120-2012',
                baseCode: 'JGJ 120',
                title: '建筑基坑支护技术规程',
                status: 'active',
                category: 'foundation-pit',
                effectiveDate: '2012-10-01',
                clauseCount: 4,
                mandatoryClauseCount: 1,
                sections: ['3.1.1', '4.2.5'],
                clauses: [
                  {
                    id: 'jgj120-4.2.5',
                    code: 'JGJ 120-2012',
                    title: '建筑基坑支护技术规程',
                    section: '4.2.5',
                    summary: '软土基坑坑底抗隆起稳定安全系数一级基坑不应小于 1.8。',
                    tolerances: { grade1HeaveSafetyFactorMin: 1.8 },
                    category: 'foundation-pit',
                    mandatory: false,
                    keywords: ['抗隆起']
                  }
                ]
              },
              {
                code: 'DB33/T 1139-2017',
                baseCode: 'DB33/T 1139',
                title: '城市轨道交通结构安全保护技术规程',
                status: 'active',
                category: 'local-regulation',
                effectiveDate: '2018-01-01',
                clauseCount: 3,
                mandatoryClauseCount: 0,
                sections: ['6.2.1'],
                clauses: [
                  {
                    id: 'db33-1139-6.2.1',
                    code: 'DB33/T 1139-2017',
                    title: '城市轨道交通结构安全保护技术规程',
                    section: '6.2.1',
                    summary: '既有地下隧道累计沉降控制值一般为 10mm。',
                    tolerances: { tunnelSettlementLimitMm: 10 },
                    category: 'local-regulation',
                    mandatory: false,
                    keywords: ['浙江', '地保']
                  }
                ]
              }
            ],
            supersededStandards: [
              {
                code: 'GB 50026-2007',
                baseCode: 'GB 50026',
                title: '工程测量规范',
                supersededBy: 'GB 50026-2020',
                replacementTitle: '工程测量标准',
                reason: '已由 2020 版替代'
              }
            ]
          })
        }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        const url = new URL(`http://localhost${path}`)
        const offset = Number(url.searchParams.get('offset') ?? '0')
        const category = url.searchParams.get('category') ?? ''
        const page1Items = [
          {
            slug: 'monitoring/metro-pit-heave',
            title: '软土深基坑抗隆起验算与地铁保护监测要点',
            url: 'https://kb.railwise.cn/monitoring/metro-pit-heave/',
            description: '介绍软土基坑坑底抗隆起安全系数与既有隧道沉降联动控制。',
            category: '工程监测参考库',
            reviewStatus: 'reviewed',
            evidenceEligible: true
          },
          {
            slug: 'cases/shanghai-pit',
            title: '上海软土深基坑紧邻地铁保护案例',
            url: 'https://kb.railwise.cn/cases/shanghai-pit/',
            description: '软土区深基坑变形控制与应急处置实例。',
            category: '项目案例',
            reviewStatus: 'reviewed',
            evidenceEligible: true
          }
        ]
        const page2Items = [
          {
            slug: 'monitoring/shield-crossing',
            title: '盾构近距离穿越既有隧道自动化监测方案',
            url: 'https://kb.railwise.cn/monitoring/shield-crossing/',
            description: '盾构穿越期间 15 分钟加密监测与静力水准联测。',
            category: '工程监测参考库',
            reviewStatus: 'reviewed',
            evidenceEligible: true
          }
        ]
        const filtered = category ? page1Items.filter((i) => i.category === category) : (offset === 0 ? page1Items : page2Items)
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            source: 'catalog',
            totalAllDocs: 703,
            totalEngineering: 493,
            filteredOutNoise: 210,
            total: category ? filtered.length : 3,
            offset,
            limit: 24,
            hasMore: !category && offset === 0,
            categories: [
              { name: '工程监测参考库', count: 43 },
              { name: '项目案例', count: 30 }
            ],
            items: filtered
          })
        }
      }
      if (path.startsWith('/v1/knowledge/doc?slug=')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'monitoring/metro-pit-heave',
            url: 'https://kb.railwise.cn/monitoring/metro-pit-heave/',
            markdown: '---\ntitle: 软土深基坑抗隆起验算与地铁保护监测要点\nreviewStatus: reviewed\n---\n\n## 关键控制值\n\n坑底抗隆起安全系数 Ks >= 1.8，既有隧道沉降 <= 10mm。'
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(
        createElement(KnowledgeHubView, {
          onAskInChat,
          onInsertToWrite
        })
      )
    })

    const hubView = container.querySelector('[data-testid="knowledge-hub-view"]')
    const scrollArea = container.querySelector('[data-testid="knowledge-hub-scroll-area"]')
    expect(hubView).not.toBeNull()
    expect(hubView?.classList.contains('ds-no-drag')).toBe(true)
    expect(scrollArea?.classList.contains('ds-no-drag')).toBe(true)
    // No "联邦", no "已废止标准与现行替代对照表", no "废止对照" tab
    expect(container.textContent).not.toContain('联邦')
    expect(container.textContent).not.toContain('已废止标准与现行替代对照表')
    expect(container.querySelector('[data-testid="knowledge-tab-superseded"]')).toBeNull()
    expect(container.querySelector('[data-testid="knowledge-superseded-section"]')).toBeNull()

    expect(container.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-standard-card-DB33/T 1139-2017"]')).not.toBeNull()

    // Filter Offline Standards shelf to Geotech & Pits -> only JGJ 120-2012 remains
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="knowledge-cat-geotech"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-standard-card-DB33/T 1139-2017"]')).toBeNull()

    // Click Standard book cover -> opens StandardBookDrawer with clauses & tolerances
    await act(async () => {
      clickBookCover('[data-testid="kb-standard-card-JGJ 120-2012"]')
    })
    const stdDrawer = container.querySelector('[data-testid="standard-book-drawer"]')
    expect(stdDrawer).not.toBeNull()
    expect(stdDrawer?.textContent).toContain('第 4.2.5 条')
    expect(stdDrawer?.textContent).toContain('一级抗隆起安全系数')

    // Click per-clause Insert inside StandardBookDrawer -> invokes onInsertToWrite with markdown + title
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-clause-insert-jgj120-4.2.5"]')?.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledTimes(1)
    expect(onInsertToWrite.mock.calls[0]?.[0]).toContain('第 4.2.5 条')
    expect(onInsertToWrite.mock.calls[0]?.[1]).toContain('建筑基坑支护技术规程')
    expect(container.querySelector('[data-testid="standard-book-drawer"]')).toBeNull()

    // Click Wiki book cover -> opens PublicKbDocDrawer
    await act(async () => {
      clickBookCover('[data-testid="kb-wiki-card-monitoring/metro-pit-heave"]')
    })
    const docDrawer = container.querySelector('[data-testid="public-kb-doc-drawer"]')
    expect(docDrawer).not.toBeNull()
    expect(docDrawer?.textContent).toContain('坑底抗隆起安全系数 Ks >= 1.8')

    // Click Insert into Write -> closes drawer & invokes onInsertToWrite with title
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-insert-write"]')?.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledTimes(2)
    expect(onInsertToWrite.mock.calls[1]?.[0]).toContain('软土深基坑抗隆起验算与地铁保护监测要点')
    expect(onInsertToWrite.mock.calls[1]?.[1]).toContain('软土深基坑抗隆起验算与地铁保护监测要点')

    // Open docked Q&A sidebar via cover Ask button & verify resize handle + expand button work
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-ask-monitoring/metro-pit-heave"]')?.click()
    })
    expect(onAskInChat).not.toHaveBeenCalled()
    const qaSidebar = container.querySelector<HTMLElement>('[data-testid="knowledge-assistant-sidebar"]')
    const resizeHandle = container.querySelector<HTMLElement>('[data-testid="kb-qa-resize-handle"]')
    expect(qaSidebar).not.toBeNull()
    expect(resizeHandle).not.toBeNull()
    const initialWidth = parseInt(qaSidebar?.style.width || '0', 10)
    expect(initialWidth).toBe(468)

    // Keyboard ArrowLeft widens the right sidebar & persists width
    await act(async () => {
      resizeHandle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    const widerWidth = parseInt(qaSidebar?.style.width || '0', 10)
    expect(widerWidth).toBeGreaterThan(initialWidth)
    expect(localStorage.getItem('railwise.kb.qaSidebarWidth.v1')).toBe(String(widerWidth))

    // 1-click Expand button widens further and toggles back
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-qa-expand-btn"]')?.click()
    })
    const expandedWidth = parseInt(qaSidebar?.style.width || '0', 10)
    expect(expandedWidth).toBeGreaterThanOrEqual(440)

    // Open expanded Official Wiki shelf -> has Back button, Category filter, and Load More pagination
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="knowledge-tab-wiki"]')?.click()
    })
    const backBtn = container.querySelector<HTMLButtonElement>('[data-testid="kb-back-to-shelves-btn"]')
    const loadMoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-load-more-btn"]')
    expect(backBtn).not.toBeNull()
    expect(loadMoreBtn).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-wiki-card-monitoring/shield-crossing"]')).toBeNull()

    // Click Load More -> appends page 2 book!
    await act(async () => {
      loadMoreBtn?.click()
    })
    expect(container.querySelector('[data-testid="kb-wiki-card-monitoring/shield-crossing"]')).not.toBeNull()

    // Click Back to Shelves -> returns cleanly to overview
    await act(async () => {
      backBtn?.click()
    })
    expect(container.querySelector('[data-testid="knowledge-tab-all"]')?.getAttribute('aria-selected')).toBe('true')
  })

  it('renders fixed-height book skeletons on cold load and serves cached content instantaneously on remount without layout shift', async () => {
    let resolveWiki!: (value: { ok: boolean; status: number; body: string }) => void
    const wikiPromise = new Promise<{ ok: boolean; status: number; body: string }>((resolve) => {
      resolveWiki = resolve
    })
    const reqSpy = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            catalogVersion: '2026.2',
            totalStandards: 1,
            totalClauses: 1,
            standards: [{
              code: 'JGJ 120-2012',
              baseCode: 'JGJ 120',
              title: '建筑基坑支护技术规程',
              status: 'active',
              category: 'foundation-pit',
              clauseCount: 1,
              mandatoryClauseCount: 0,
              sections: ['4.2.5'],
              clauses: []
            }],
            supersededStandards: []
          })
        }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        return wikiPromise
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { onInsertToWrite: vi.fn(() => true) }))
    })
    expect(container.querySelector('[data-testid="knowledge-wiki-skeleton"]')).not.toBeNull()

    await act(async () => {
      resolveWiki({
        ok: true,
        status: 200,
        body: JSON.stringify({
          source: 'catalog',
          totalAllDocs: 703,
          totalEngineering: 493,
          filteredOutNoise: 210,
          total: 1,
          offset: 0,
          limit: 24,
          hasMore: false,
          categories: [],
          items: [{
            slug: 'monitoring/cached-doc',
            title: '缓存命中零跳动验证',
            url: 'https://kb.railwise.cn/monitoring/cached-doc/',
            description: '二次进入即时渲染，无布局跳动。',
            category: '工程监测参考库',
            reviewStatus: 'reviewed',
            evidenceEligible: true
          }]
        })
      })
    })
    expect(container.querySelector('[data-testid="knowledge-wiki-skeleton"]')).toBeNull()
    expect(container.querySelector('[data-testid="kb-wiki-card-monitoring/cached-doc"]')).not.toBeNull()

    const callsAfterFirstMount = reqSpy.mock.calls.length
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(KnowledgeHubView, { onInsertToWrite: vi.fn(() => true) }))
    })
    expect(container.querySelector('[data-testid="knowledge-wiki-skeleton"]')).toBeNull()
    expect(container.querySelector('[data-testid="kb-wiki-card-monitoring/cached-doc"]')).not.toBeNull()
    expect(reqSpy.mock.calls.length).toBe(callsAfterFirstMount)
  })

  it('recovers from transient 502 error in PublicKbDocDrawer via Retry and supports in-app link navigation stack', async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('workwise', { openExternal })
    let docCalls = 0
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 0, totalClauses: 0, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            source: 'catalog',
            totalAllDocs: 1,
            totalEngineering: 1,
            filteredOutNoise: 0,
            total: 1,
            offset: 0,
            limit: 24,
            hasMore: false,
            categories: [],
            items: [{
              slug: 'monitoring/root-doc',
              title: '地铁保护区监测总览',
              url: 'https://kb.railwise.cn/monitoring/root-doc/',
              description: '含站内互链文档',
              category: '工程监测参考库',
              reviewStatus: 'reviewed',
              evidenceEligible: true
            }]
          })
        }
      }
      if (path === '/v1/knowledge/doc?slug=monitoring%2Froot-doc') {
        docCalls += 1
        if (docCalls === 1) {
          return { ok: false, status: 502, body: JSON.stringify({ ok: false, error: 'Upstream timeout' }) }
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'monitoring/root-doc',
            url: 'https://kb.railwise.cn/monitoring/root-doc/',
            markdown: '---\ntitle: 地铁保护区监测总览\nreviewStatus: reviewed\n---\n\n请继续参阅 [GB 50911-2013 要点](/standards/gb-50911/)，监测间距 5~10 m。'
          })
        }
      }
      if (path === '/v1/knowledge/doc?slug=standards%2Fgb-50911') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'standards/gb-50911',
            url: 'https://kb.railwise.cn/standards/gb-50911/',
            markdown: '---\ntitle: GB 50911-2013 核心要点\nreviewStatus: reviewed\n---\n\n本文档详述一级保护区控制值。'
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { onAskInChat: vi.fn(), onInsertToWrite: vi.fn(() => true) }))
    })
    await act(async () => {
      clickBookCover('[data-testid="kb-wiki-card-monitoring/root-doc"]')
    })
    expect(container.querySelector('[data-testid="public-kb-doc-error"]')).not.toBeNull()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="public-kb-doc-retry"]')?.click()
    })
    expect(docCalls).toBe(2)
    expect(container.querySelector('[data-testid="public-kb-doc-body"]')?.textContent).toContain('监测间距 5~10 m')

    await vi.waitFor(() => {
      expect(container.querySelector<HTMLAnchorElement>('[data-testid="public-kb-doc-body"] a')).not.toBeNull()
    })
    const internalLink = container.querySelector<HTMLAnchorElement>('[data-testid="public-kb-doc-body"] a')
    await act(async () => {
      internalLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(openExternal).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('standards/gb-50911')
    expect(container.querySelector('[data-testid="kb-doc-history-depth"]')?.textContent).toBe('2/2')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-back-btn"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('monitoring/root-doc')
  })

  it('cleans raw Markdown/ASCII box noise from Wiki snippets and highlights matched query terms in search', async () => {
    expect(cleanWikiSnippet('> **本文为** 深基坑方案 --- ···←─── 保护范围 ───→ ○──○ 地表沉降监测点（间距5~10m）')).toBe(
      '本文为 深基坑方案 地表沉降监测点（间距5~10m）'
    )
    expect(cleanWikiSnippet('···5.3.51、5.7.5、本次读取 GB 55018-2021 公告')).toBe(
      '5.3.51、5.7.5、本次读取 GB 55018-2021 公告'
    )

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 0, totalClauses: 0, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        return { ok: false, status: 404, body: '' }
      }
      if (path.startsWith('/v1/knowledge/search')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            query: '基坑抗隆起',
            publicKb: {
              source: 'api',
              total: 1,
              filteredOutNoise: 0,
              results: [{
                slug: 'monitoring/heave-clean',
                title: '深基坑抗隆起核查指南',
                url: 'https://kb.railwise.cn/monitoring/heave-clean/',
                snippet: '> 本文系统梳理基坑抗隆起验算与一级控制指标 --- 附参数表。',
                category: '工程场景',
                reviewStatus: 'reviewed',
                evidenceEligible: true,
                sources: [],
                score: 0.96
              }]
            },
            offlineStandards: { totalMatches: 0, matches: [] }
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { onAskInChat: vi.fn(), onInsertToWrite: vi.fn(() => true) }))
    })
    await act(async () => {
      const topicBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === '基坑抗隆起'
      )
      topicBtn?.click()
    })
    const card = container.querySelector('[data-testid="kb-wiki-card-monitoring/heave-clean"]')
    expect(card).not.toBeNull()
    const marks = container.querySelectorAll('[data-testid="kb-snippet-highlight"]')
    expect(marks.length).toBeGreaterThanOrEqual(1)
    expect(marks[0]?.textContent).toContain('基坑抗隆起')
  })

  it('renders KaTeX equations, scrollable tables, cleaned breadcrumb headings, and excludes CSV downloads from in-app doc slugs', () => {
    const cleaned = normalizeKbBreadcrumbHeadings(
      '### 《测绘地理信息技术服务成本要素》系列 9 项团体标准解析与成本测算指南 / 三、重点专业参考成本基数精萃',
      '《测绘地理信息技术服务成本要素》系列 9 项团体标准解析与成本测算指南'
    )
    expect(cleaned).toBe('## 三、重点专业参考成本基数精萃')

    const html = renderKbArticleHtml([
      '$$\\text{总成本} = \\text{成本基数} \\times \\text{工作量}$$',
      '',
      '1. 人工费：$C_{\\text{人工费}} = \\dfrac{C_{\\text{年}}}{D_{\\text{工作日}}} \\times \\dfrac{1}{L}$',
      '2. 直接成本与成本基数：',
      '   $$C_{\\text{直接}} = C_{\\text{人工费}} + C_{\\text{其他}}$$',
      '',
      '| 序号 | 标准编号 | 标准名称 |',
      '| :---: | --- | --- |',
      '| 1 | `T/CAGIS 20-2026` | 《通则》<br>第一行<br/>第二行<script>alert(1)</script> |'
    ].join('\n'))
    expect(html.match(/class="katex"/g)).toHaveLength(3)
    expect(html).not.toContain('$$')
    expect(html).not.toContain('write-math-error')
    expect(html).toContain('<div class="kb-table-wrap"><table>')
    expect(html).toContain('<br>')
    expect(html).not.toContain('&lt;br&gt;')
    expect(html).not.toContain('&lt;br/&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(slugFromPublicKbUrl('https://kb.railwise.cn/downloads/kb-templates/cost.csv')).toBeNull()
    expect(slugFromPublicKbUrl('https://kb.railwise.cn/reference/engineering-survey/gb-55018-2021/')).toBe('reference/engineering-survey/gb-55018-2021')
  })

  it('renders local bookshelf, imports files, displays 5-tier authority resolution on search, and opens CitationPageDrawer on Page X Image click', async () => {
    const sampleDoc = {
      id: 'lk_yinzhou_01',
      sha256: 'deadbeef1234',
      layer: 'local_personal' as const,
      title: '宁波市鄞州区基坑监测细则',
      sourcePath: '/tmp/yinzhou.pdf',
      format: 'pdf' as const,
      authorityTier: 'district' as const,
      standardCode: 'YZ-2026',
      regionTag: '宁波市鄞州区',
      pageCount: 4,
      chunkCount: 8,
      fileSize: 1_200_000,
      indexedAt: '2026-12-29T10:00:00Z',
      updatedAt: '2026-12-29T10:00:00Z',
      warnings: []
    }

    const listLocalKnowledgeDocs = vi.fn(async () => ({
      docs: [sampleDoc],
      stats: { totalDocs: 1, personalDocs: 1, projectDocs: 0, totalChunks: 8, totalPages: 4 }
    }))

    const pickAndImportLocalKnowledge = vi.fn(async () => ({
      imported: [sampleDoc],
      deduplicated: [],
      skipped: [],
      errors: [],
      stats: { totalDocs: 1, personalDocs: 1, projectDocs: 0, totalChunks: 8, totalPages: 4 }
    }))

    const searchLocalKnowledge = vi.fn(async () => ({
      query: '基坑抗隆起',
      hits: [
        {
          docId: sampleDoc.id,
          chunkId: 'chk_p2',
          docTitle: sampleDoc.title,
          sourcePath: sampleDoc.sourcePath,
          format: 'pdf' as const,
          layer: 'local_personal' as const,
          authorityTier: 'district' as const,
          authorityRank: 1,
          standardCode: sampleDoc.standardCode,
          regionTag: sampleDoc.regionTag,
          pageNumber: 2,
          headingPath: ['第2章'],
          snippet: '基坑抗隆起与累计沉降控制值按 8 mm 严格执行。',
          score: 12,
          pageImageAvailable: true
        }
      ],
      authorityResolution: {
        winning: {
          id: sampleDoc.id,
          title: sampleDoc.title,
          standardCode: sampleDoc.standardCode,
          authorityTier: 'district' as const,
          authorityRank: 1,
          regionTag: sampleDoc.regionTag,
          status: 'active' as const,
          sourceLayer: 'local_personal' as const,
          regionMatch: 'matched' as const,
          selected: true,
          reason: '区县级细则效力高于国标'
        },
        ranked: [
          {
            id: sampleDoc.id,
            title: sampleDoc.title,
            authorityTier: 'district' as const,
            authorityRank: 1,
            status: 'active' as const,
            sourceLayer: 'local_personal' as const,
            regionMatch: 'matched' as const,
            selected: true,
            reason: '最高优先级'
          },
          {
            id: 'nat_1',
            title: '建筑基坑工程监测技术标准',
            authorityTier: 'national' as const,
            authorityRank: 4,
            status: 'active' as const,
            sourceLayer: 'org_pack' as const,
            regionMatch: 'national' as const,
            selected: false,
            reason: '国标作为基线参考'
          }
        ],
        hasConflict: true,
        explanation: '区县细则高于国标基线，优先采用 8 mm 控制值。'
      }
    }))

    const getLocalKnowledgePageImage = vi.fn(async ({ pageNumber }: { docId: string; pageNumber: number }) => ({
      ok: true,
      docId: sampleDoc.id,
      pageNumber,
      pageCount: 4,
      width: 892,
      height: 1263,
      scale: 1.5,
      cached: false,
      dataUrl: `data:image/png;base64,LOCAL_PAGE_${pageNumber}`
    }))

    const getLocalKnowledgeDocChunks = vi.fn(async () => ({
      doc: sampleDoc,
      chunks: [{ id: 'chk_p2', docId: sampleDoc.id, chunkIndex: 1, pageNumber: 2, headingPath: [], content: '基坑抗隆起控制值 8 mm。', charOffset: 0 }]
    }))

    vi.stubGlobal('workwise', {
      listLocalKnowledgeDocs,
      pickAndImportLocalKnowledge,
      searchLocalKnowledge,
      getLocalKnowledgePageImage,
      getLocalKnowledgeDocChunks
    })

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 24, totalClauses: 82, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        return { ok: true, status: 200, body: JSON.stringify({ source: 'catalog', totalAllDocs: 703, totalEngineering: 493, filteredOutNoise: 210, total: 0, offset: 0, limit: 24, hasMore: false, categories: [], items: [] }) }
      }
      if (path.startsWith('/v1/knowledge/search')) {
        return { ok: true, status: 200, body: JSON.stringify({ query: '基坑抗隆起', publicKb: { source: 'catalog', total: 0, filteredOutNoise: 0, results: [] }, offlineStandards: { totalMatches: 0, matches: [] } }) }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { activeProjectId: '/tmp/proj-a', onInsertToWrite: vi.fn(() => true) }))
    })

    // Local bookshelf displays imported book card and no "联邦" wording
    expect(container.textContent).not.toContain('联邦')
    expect(container.querySelector('[data-testid="kb-local-card-lk_yinzhou_01"]')).not.toBeNull()

    // Click Import Files button -> invokes pickAndImportLocalKnowledge
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-local-import-files-btn"]')?.click()
    })
    expect(pickAndImportLocalKnowledge).toHaveBeenCalledWith(expect.objectContaining({ layer: 'local_personal', allowFolders: false }))

    // Trigger quick topic search -> shows authority resolution banner & local hit card
    await act(async () => {
      const topicBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === '基坑抗隆起'
      )
      topicBtn?.click()
    })
    expect(searchLocalKnowledge).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="kb-authority-resolution-banner"]')?.textContent).toContain('优先采纳')
    const openPageBtn = container.querySelector<HTMLButtonElement>('[data-testid="kb-local-hit-open-page-lk_yinzhou_01-2"]')
    expect(openPageBtn).not.toBeNull()
    expect(openPageBtn?.textContent).toContain('第 2 页原图')

    // Click "第 2 页原图" -> opens CitationPageDrawer directly to page 2 PNG!
    await act(async () => {
      openPageBtn?.click()
    })
    const drawer = container.querySelector('[data-testid="citation-page-drawer"]')
    expect(drawer).not.toBeNull()
    expect(getLocalKnowledgePageImage).toHaveBeenCalledWith(expect.objectContaining({ docId: 'lk_yinzhou_01', pageNumber: 2 }))
    expect(container.querySelector<HTMLImageElement>('[data-testid="citation-page-png"]')?.src).toContain('LOCAL_PAGE_2')
  })

  it('renders .rwkb org packs strip, toggles enable/disable, triggers .rwkb import, and displays Hybrid RRF badge on semantic hits', async () => {
    const orgPackDoc = {
      id: 'lk_org_ningbo_01',
      sha256: 'cafebabe5678',
      layer: 'org_pack' as const,
      packId: 'ningbo-metro-2026',
      title: '宁波地铁保护区承压水突涌控制规定',
      sourcePath: '/tmp/org-packs/ningbo-metro-2026/rules.md',
      format: 'md' as const,
      authorityTier: 'municipal' as const,
      standardCode: 'NB-DT-2026',
      regionTag: '宁波市',
      pageCount: 1,
      chunkCount: 4,
      fileSize: 12_400,
      indexedAt: '2026-12-30T08:00:00Z',
      updatedAt: '2026-12-30T08:00:00Z',
      warnings: []
    }
    let packEnabled = true
    const buildPack = () => ({
      packId: 'ningbo-metro-2026',
      name: '宁波轨交地保规范包',
      version: '2026.2',
      organization: '宁波轨交工务中心',
      regionTag: '宁波市',
      defaultAuthorityTier: 'municipal' as const,
      docCount: 1,
      enabled: packEnabled,
      installedAt: '2026-12-30T08:00:00Z',
      updatedAt: '2026-12-30T08:00:00Z'
    })
    const stats = {
      totalDocs: 1,
      personalDocs: 0,
      projectDocs: 0,
      orgPackDocs: 1,
      orgPackCount: 1,
      totalChunks: 4,
      vectorIndexedChunks: 4,
      totalPages: 1
    }

    const listLocalKnowledgeDocs = vi.fn(async () => ({ docs: [orgPackDoc], stats }))
    const listOrgKnowledgePacks = vi.fn(async () => ({ packs: [buildPack()], stats }))
    const pickAndImportOrgKnowledgePack = vi.fn(async () => ({
      cancelled: false,
      replaced: true,
      pack: { ...buildPack(), version: '2026.3' },
      importedDocs: 1,
      warnings: [],
      stats
    }))
    const toggleOrgKnowledgePack = vi.fn(async ({ enabled }: { packId: string; enabled: boolean }) => {
      packEnabled = enabled
      return { pack: buildPack(), stats }
    })
    const deleteOrgKnowledgePack = vi.fn(async () => ({ deleted: true, stats: { ...stats, totalDocs: 0, orgPackDocs: 0, orgPackCount: 0 } }))
    const searchLocalKnowledge = vi.fn(async () => ({
      query: '基坑底板顶托失稳',
      hits: [
        {
          docId: orgPackDoc.id,
          chunkId: 'chk_org_1',
          docTitle: orgPackDoc.title,
          sourcePath: orgPackDoc.sourcePath,
          format: 'md' as const,
          layer: 'org_pack' as const,
          packId: 'ningbo-metro-2026',
          authorityTier: 'municipal' as const,
          authorityRank: 2,
          standardCode: 'NB-DT-2026',
          regionTag: '宁波市',
          pageNumber: 1,
          headingPath: ['承压水突涌验算'],
          snippet: '坑底承压水抗突涌安全系数不应小于 1.10。',
          score: 0.032,
          retrievalMode: 'hybrid_rrf' as const,
          ftsRank: 1,
          vectorRank: 1,
          cosineSimilarity: 0.81,
          pageImageAvailable: false
        }
      ],
      authorityResolution: {
        winning: null,
        ranked: [],
        hasConflict: false,
        explanation: ''
      }
    }))

    vi.stubGlobal('workwise', {
      listLocalKnowledgeDocs,
      listOrgKnowledgePacks,
      pickAndImportOrgKnowledgePack,
      toggleOrgKnowledgePack,
      deleteOrgKnowledgePack,
      searchLocalKnowledge
    })

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 24, totalClauses: 82, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/catalog')) {
        return { ok: true, status: 200, body: JSON.stringify({ source: 'catalog', totalAllDocs: 703, totalEngineering: 493, filteredOutNoise: 210, total: 0, offset: 0, limit: 24, hasMore: false, categories: [], items: [] }) }
      }
      if (path.startsWith('/v1/knowledge/search')) {
        return { ok: true, status: 200, body: JSON.stringify({ query: '基坑底板顶托失稳', publicKb: { source: 'catalog', total: 0, filteredOutNoise: 0, results: [] }, offlineStandards: { totalMatches: 0, matches: [] } }) }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { activeProjectId: '/tmp/proj-nb', onInsertToWrite: vi.fn(() => true) }))
    })

    // Switch to Local Bookshelf view where the .rwkb org pack bar is rendered
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="knowledge-tab-local"]')?.click()
    })

    const packsBar = container.querySelector('[data-testid="kb-org-packs-bar"]')
    expect(packsBar).not.toBeNull()
    expect(packsBar?.textContent).toContain('宁波轨交地保规范包')
    expect(packsBar?.textContent).toContain('v2026.2')

    // Click toggle button -> disables org pack
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-org-pack-toggle-ningbo-metro-2026"]')?.click()
    })
    expect(toggleOrgKnowledgePack).toHaveBeenCalledWith({
      packId: 'ningbo-metro-2026',
      enabled: false,
      projectId: '/tmp/proj-nb'
    })
    expect(container.querySelector('[data-testid="kb-org-pack-toggle-ningbo-metro-2026"]')?.textContent).toContain('已停用')

    // Click import .rwkb button -> triggers hot-swap import
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-local-import-rwkb-btn"]')?.click()
    })
    expect(pickAndImportOrgKnowledgePack).toHaveBeenCalledWith({ projectId: '/tmp/proj-nb' })

    // Run search -> Hybrid RRF badge is rendered on the org pack hit
    await act(async () => {
      const topicBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === '基坑抗隆起'
      )
      topicBtn?.click()
    })
    expect(searchLocalKnowledge).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="kb-local-hit-semantic-badge"]')?.textContent).toContain('混合语义 RRF')
  })
})
