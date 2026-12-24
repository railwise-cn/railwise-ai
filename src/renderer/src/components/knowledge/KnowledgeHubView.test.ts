// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { KnowledgeHubView } from './KnowledgeHubView'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await act(async () => root.unmount())
  container.remove()
})

describe('KnowledgeHubView', () => {
  it('loads offline standards & public Wiki, supports category filter, in-app doc reader, Ask in Chat, and Insert to Write', async () => {
    const onAskInChat = vi.fn((_prompt: string) => undefined)
    const onInsertToWrite = vi.fn((_markdown: string) => true)

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            catalogVersion: '2026.2',
            totalStandards: 23,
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
      if (path.startsWith('/v1/knowledge/search')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            query: '基坑',
            publicKb: {
              source: 'https://kb.railwise.cn',
              total: 1,
              filteredOutNoise: 0,
              results: [
                {
                  slug: 'monitoring/metro-pit-heave',
                  title: '软土深基坑抗隆起验算与地铁保护监测要点',
                  url: 'https://kb.railwise.cn/monitoring/metro-pit-heave',
                  snippet: '介绍软土基坑坑底抗隆起安全系数与既有隧道沉降联动控制。',
                  category: '监测实务',
                  reviewStatus: 'reviewed',
                  evidenceEligible: true,
                  sources: [],
                  score: 0.95
                }
              ]
            },
            offlineStandards: {
              totalMatches: 1,
              supersededWarning: path.includes('50026-2007')
                ? {
                    queriedCode: 'GB 50026-2007',
                    supersededBy: 'GB 50026-2020',
                    replacementTitle: '工程测量标准',
                    message: 'GB 50026-2007 已废止。'
                  }
                : undefined,
              matches: []
            }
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
            url: 'https://kb.railwise.cn/monitoring/metro-pit-heave',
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

    expect(container.querySelector('[data-testid="knowledge-hub-view"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-standard-card-DB33/T 1139-2017"]')).not.toBeNull()

    // Filter to Geotech & Pits -> only JGJ 120-2012 remains visible
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="knowledge-cat-geotech"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="kb-standard-card-DB33/T 1139-2017"]')).toBeNull()

    // Open in-app Markdown reader drawer for public Wiki card
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-read-monitoring/metro-pit-heave"]')?.click()
    })
    const drawer = container.querySelector('[data-testid="public-kb-doc-drawer"]')
    expect(drawer).not.toBeNull()
    expect(drawer?.textContent).toContain('坑底抗隆起安全系数 Ks >= 1.8')
    expect(drawer?.textContent).not.toContain('---')

    // Click Insert into Write doc -> closes drawer & invokes onInsertToWrite
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-insert-write"]')?.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledTimes(1)
    expect(onInsertToWrite.mock.calls[0]?.[0]).toContain('软土深基坑抗隆起验算与地铁保护监测要点')
    expect(container.querySelector('[data-testid="public-kb-doc-drawer"]')).toBeNull()

    // Reopen drawer and click Ask in Chat
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-read-monitoring/metro-pit-heave"]')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-ask-chat"]')?.click()
    })
    expect(onAskInChat).toHaveBeenCalledTimes(1)
    expect(onAskInChat.mock.calls[0]?.[0]).toContain('https://kb.railwise.cn/monitoring/metro-pit-heave')

    // Per-clause insert inserts the exact clause summary
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-clause-insert-jgj120-4.2.5"]')?.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledTimes(2)
    expect(onInsertToWrite.mock.calls[1]?.[0]).toContain('第 4.2.5 条')
  })

  it('recovers from transient 502 error in PublicKbDocDrawer via Retry and rewrites relative KB links', async () => {
    let docCalls = 0
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 0, totalClauses: 0, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/search')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            query: 'test',
            publicKb: {
              source: 'api',
              total: 1,
              filteredOutNoise: 0,
              results: [{
                slug: 'standards/retry-doc',
                title: '弱网重试验证文档',
                url: 'https://kb.railwise.cn/standards/retry-doc/',
                snippet: '验证弱网重试与相对链接改写',
                reviewStatus: 'reviewed',
                evidenceEligible: true,
                sources: [],
                score: 0.9
              }]
            },
            offlineStandards: { totalMatches: 0, matches: [] }
          })
        }
      }
      if (path.startsWith('/v1/knowledge/doc?slug=')) {
        docCalls += 1
        if (docCalls === 1) {
          return { ok: false, status: 502, body: JSON.stringify({ ok: false, error: 'Upstream timeout' }) }
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'standards/retry-doc',
            url: 'https://kb.railwise.cn/standards/retry-doc/',
            markdown: '详见 [关联规范](/standards/gb-50911/)，监测间距 5~10 m（核心区 3~5 m）。'
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(KnowledgeHubView, { onAskInChat: vi.fn(), onInsertToWrite: vi.fn(() => true) }))
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-read-standards/retry-doc"]')?.click()
    })
    expect(container.querySelector('[data-testid="public-kb-doc-error"]')).not.toBeNull()
    const retryBtn = container.querySelector<HTMLButtonElement>('[data-testid="public-kb-doc-retry"]')
    expect(retryBtn).not.toBeNull()

    await act(async () => {
      retryBtn?.click()
    })
    expect(docCalls).toBe(2)
    expect(container.querySelector('[data-testid="public-kb-doc-error"]')).toBeNull()
    expect(container.querySelector('[data-testid="public-kb-doc-body"]')?.textContent).toContain('监测间距 5~10 m')
    const link = container.querySelector<HTMLAnchorElement>('[data-testid="public-kb-doc-body"] a')
    if (link) {
      expect(link.getAttribute('href')).toBe('https://kb.railwise.cn/standards/gb-50911/')
    }
  })

  it('intercepts internal kb.railwise.cn links in-app with Back/Forward history stack without calling openExternal', async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('workwise', { openExternal })

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/standards') {
        return { ok: true, status: 200, body: JSON.stringify({ catalogVersion: '2026.2', totalStandards: 0, totalClauses: 0, standards: [], supersededStandards: [] }) }
      }
      if (path.startsWith('/v1/knowledge/search')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            query: 'test',
            publicKb: {
              source: 'api',
              total: 1,
              filteredOutNoise: 0,
              results: [{
                slug: 'monitoring/root-doc',
                title: '地铁保护区监测总览',
                url: 'https://kb.railwise.cn/monitoring/root-doc/',
                snippet: '含站内互链文档',
                reviewStatus: 'reviewed',
                evidenceEligible: true,
                sources: [],
                score: 0.95
              }]
            },
            offlineStandards: { totalMatches: 0, matches: [] }
          })
        }
      }
      if (path === '/v1/knowledge/doc?slug=monitoring%2Froot-doc') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'monitoring/root-doc',
            url: 'https://kb.railwise.cn/monitoring/root-doc/',
            markdown: '---\ntitle: 地铁保护区监测总览\nreviewStatus: reviewed\n---\n\n请继续参阅 [GB 50911-2013 要点](/standards/gb-50911/)。'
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
      container.querySelector<HTMLButtonElement>('[data-testid="kb-wiki-read-monitoring/root-doc"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('monitoring/root-doc')

    // Wait for lazy StreamdownAssistant chunk to mount the rendered <a> link
    await vi.waitFor(() => {
      expect(container.querySelector<HTMLAnchorElement>('[data-testid="public-kb-doc-body"] a')).not.toBeNull()
    })
    const internalLink = container.querySelector<HTMLAnchorElement>('[data-testid="public-kb-doc-body"] a')
    expect(internalLink).not.toBeNull()
    await act(async () => {
      internalLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(openExternal).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('standards/gb-50911')
    expect(container.querySelector('[data-testid="kb-doc-history-depth"]')?.textContent).toBe('2/2')
    expect(container.querySelector('[data-testid="public-kb-doc-body"]')?.textContent).toContain('一级保护区控制值')

    // Click Back -> returns to root-doc with Forward button enabled
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-back-btn"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('monitoring/root-doc')
    expect(container.querySelector('[data-testid="kb-doc-history-depth"]')?.textContent).toBe('1/2')

    // Click Forward -> returns to gb-50911
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="kb-doc-forward-btn"]')?.click()
    })
    expect(container.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent).toBe('standards/gb-50911')
    vi.unstubAllGlobals()
  })
})
