// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import {
  buildCitationFixPrompt,
  CitationVerifyBadge,
  clearCitationAuditUiCache,
  textMayContainStandardCitations
} from './CitationVerifyBadge'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  clearCitationAuditUiCache()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await act(async () => root.unmount())
  container.remove()
})

describe('CitationVerifyBadge', () => {
  it('fast-skips ordinary prose without calling the runtime', async () => {
    const spy = vi.spyOn(rendererRuntimeClient, 'runtimeRequest')
    expect(textMayContainStandardCitations('今天项目进度一切正常。')).toBe(false)
    await act(async () => {
      root.render(createElement(CitationVerifyBadge, { text: '今天项目进度一切正常。' }))
    })
    expect(spy).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="citation-verify-badge"]')).toBeNull()
  })

  it('auto-expands red warning capsule for superseded and fabricated citations', async () => {
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        schemaVersion: 1,
        catalogVersion: '2026.2',
        checkedPublicKb: true,
        total: 3,
        verifiedActive: 1,
        verifiedPublicKb: 0,
        superseded: 1,
        unverifiedFabricated: 1,
        hasIssues: true,
        items: [
          {
            rawText: 'JGJ 120-2012',
            kind: 'standard_code',
            normalizedCode: 'JGJ 120-2012',
            canonicalCitation: '《建筑基坑支护技术规程》（JGJ 120-2012）',
            status: 'verified_active',
            message: '已核验现行有效规范。'
          },
          {
            rawText: 'GB 50026-2007',
            kind: 'standard_code',
            normalizedCode: 'GB 50026-2007',
            status: 'superseded',
            replacementCode: 'GB 50026-2020',
            replacementTitle: '工程测量标准',
            message: 'GB 50026-2007 已废止。'
          },
          {
            rawText: 'GB 99999-2099',
            kind: 'standard_code',
            normalizedCode: 'GB 99999-2099',
            status: 'unverified_fabricated',
            message: '离线目录与官网知识库均未查到该标准。'
          }
        ]
      })
    })

    await act(async () => {
      root.render(createElement(CitationVerifyBadge, { text: '依据 JGJ 120-2012、GB 50026-2007 和 GB 99999-2099 编制。' }))
    })

    const badge = container.querySelector('[data-testid="citation-verify-badge"]')
    expect(badge?.getAttribute('data-status')).toBe('warning')
    expect(badge?.getAttribute('data-issue-count')).toBe('2')
    expect(container.querySelector('[data-testid="citation-verify-list"]')).not.toBeNull()
    // Warning items render first; clean verified items are neatly folded behind toggle
    const initialItems = [...container.querySelectorAll('[data-testid="citation-verify-list"] li')]
    expect(initialItems).toHaveLength(2)
    expect(initialItems[0]?.getAttribute('data-testid')).toBe('citation-verify-item-superseded')
    expect(initialItems[1]?.getAttribute('data-testid')).toBe('citation-verify-item-unverified_fabricated')
    // Superseded item has replacement copy button; unverified/fabricated item MUST NOT offer copy
    expect(initialItems[0]?.querySelector('[data-testid^="citation-copy-"]')).not.toBeNull()
    expect(initialItems[1]?.querySelector('[data-testid^="citation-copy-"]')).toBeNull()
    expect(container.textContent).toContain('GB 50026-2020')
    expect(container.textContent).toContain('已废止')
    expect(container.textContent).toContain('未核验')
    // Clicking "展开其余 1 项现行有效规范" reveals clean items too
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-toggle-clean-items"]')?.click()
    })
    expect(container.querySelectorAll('[data-testid="citation-verify-list"] li')).toHaveLength(3)
    expect(container.querySelector('[data-testid="citation-verify-item-verified_active"]')).not.toBeNull()
  })

  it('renders collapsed green pill when all citations are verified active', async () => {
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        schemaVersion: 1,
        catalogVersion: '2026.2',
        checkedPublicKb: true,
        total: 1,
        verifiedActive: 1,
        verifiedPublicKb: 0,
        superseded: 0,
        unverifiedFabricated: 0,
        hasIssues: false,
        items: [
          {
            rawText: 'JGJ 120-2012',
            kind: 'standard_code',
            normalizedCode: 'JGJ 120-2012',
            canonicalCitation: '《建筑基坑支护技术规程》（JGJ 120-2012）',
            status: 'verified_active',
            message: '已核验现行有效规范。'
          }
        ]
      })
    })

    await act(async () => {
      root.render(createElement(CitationVerifyBadge, { text: '依据 JGJ 120-2012 执行。' }))
    })

    const badge = container.querySelector('[data-testid="citation-verify-badge"]')
    expect(badge?.getAttribute('data-status')).toBe('verified')
    expect(container.querySelector('[data-testid="citation-verify-list"]')).toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-verify-toggle"]')?.click()
    })
    expect(container.querySelector('[data-testid="citation-verify-list"]')).not.toBeNull()
    expect(container.textContent).toContain('建筑基坑支护技术规程')
  })

  it('keeps unindexed clauses on verified active standards calm (non-warning) and supports one-click copy', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        schemaVersion: 1,
        catalogVersion: '2026.2',
        checkedPublicKb: true,
        total: 1,
        verifiedActive: 0,
        clauseUnindexed: 1,
        verifiedPublicKb: 0,
        superseded: 0,
        unverifiedFabricated: 0,
        hasIssues: false,
        items: [
          {
            rawText: 'GB 50026-2020 第 5.3.1 条',
            kind: 'standard_code',
            normalizedCode: 'GB 50026-2020',
            section: '5.3.1',
            canonicalCitation: '《工程测量标准》（GB 50026-2020）第5.3.1条',
            status: 'verified_standard_clause_unindexed',
            message: '现行规范《工程测量标准》（GB 50026-2020）有效；离线核心条文库暂未收录第 5.3.1 条，请核对规范原文。'
          }
        ]
      })
    })

    await act(async () => {
      root.render(createElement(CitationVerifyBadge, { text: '参照 GB 50026-2020 第 5.3.1 条。' }))
    })

    const badge = container.querySelector('[data-testid="citation-verify-badge"]')
    expect(badge?.getAttribute('data-status')).toBe('verified')
    expect(badge?.getAttribute('data-clause-unindexed-count')).toBe('1')
    expect(container.querySelector('[data-testid="citation-verify-list"]')).toBeNull()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-verify-toggle"]')?.click()
    })
    expect(container.querySelector('[data-testid="citation-verify-item-verified_standard_clause_unindexed"]')).not.toBeNull()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-copy-0"]')?.click()
    })
    expect(writeText).toHaveBeenCalledWith('《工程测量标准》（GB 50026-2020）第5.3.1条')
  })

  it('dispatches one-click citation fix prompt via chat store and opens kb.railwise.cn docs in-app', async () => {
    const sendMessage = vi.fn(async (_text: string, _mode?: string, _overrides?: { threadId?: string }) => true)
    const openExternal = vi.fn(async () => undefined)
    vi.stubGlobal('workwise', { openExternal })
    useChatStore.setState({ busy: false, activeThreadId: 'thread-fix-1', sendMessage })

    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (path) => {
      if (path === '/v1/knowledge/verify-citations') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            schemaVersion: 1,
            catalogVersion: '2026.2',
            checkedPublicKb: true,
            total: 2,
            verifiedActive: 0,
            verifiedPublicKb: 1,
            superseded: 1,
            unverifiedFabricated: 0,
            hasIssues: true,
            items: [
              {
                rawText: 'GB 50026-2007',
                kind: 'standard_code',
                normalizedCode: 'GB 50026-2007',
                status: 'superseded',
                replacementCode: 'GB 50026-2020',
                replacementTitle: '工程测量标准',
                message: 'GB 50026-2007 已废止。'
              },
              {
                rawText: 'CJJ/T 202-2013',
                kind: 'standard_code',
                normalizedCode: 'CJJ/T 202-2013',
                status: 'verified_public_kb',
                publicUrl: 'https://kb.railwise.cn/standards/cjjt-202-2013',
                publicTitle: '城市轨道交通结构安全保护技术规范要点',
                reviewStatus: 'reviewed',
                message: '已在官网知识库命中。'
              }
            ]
          })
        }
      }
      if (path.startsWith('/v1/knowledge/doc?slug=')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            slug: 'standards/cjjt-202-2013',
            url: 'https://kb.railwise.cn/standards/cjjt-202-2013',
            markdown: '---\ntitle: 城市轨道交通结构安全保护技术规范要点\nreviewStatus: reviewed\n---\n\n# 控制保护区范围\n\n地下车站与隧道结构外边线外侧 50m 内。'
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    await act(async () => {
      root.render(createElement(CitationVerifyBadge, { text: '依据 GB 50026-2007 与 CJJ/T 202-2013。' }))
    })

    const fixBtn = container.querySelector<HTMLButtonElement>('[data-testid="citation-fix-all-btn"]')
    expect(fixBtn).not.toBeNull()
    await act(async () => {
      fixBtn?.click()
    })
    expect(sendMessage).toHaveBeenCalledTimes(1)
    const [promptArg, , overrides] = sendMessage.mock.calls[0]!
    expect(promptArg).toContain('GB 50026-2007')
    expect(promptArg).toContain('GB 50026-2020')
    expect(overrides).toEqual({ threadId: 'thread-fix-1' })

    // Expand clean items and click "查看知识库" -> should open in-app drawer, NOT external browser
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-toggle-clean-items"]')?.click()
    })
    const openKbBtn = container.querySelector<HTMLButtonElement>('[data-testid="citation-open-kb-1"]')
    expect(openKbBtn).not.toBeNull()
    await act(async () => {
      openKbBtn?.click()
    })
    expect(openExternal).not.toHaveBeenCalled()
    const drawer = container.querySelector('[data-testid="public-kb-doc-drawer"]')
    expect(drawer).not.toBeNull()
    expect(drawer?.textContent).toContain('地下车站与隧道结构外边线外侧 50m 内')
    expect(buildCitationFixPrompt({
      schemaVersion: 1,
      catalogVersion: '2026.2',
      checkedPublicKb: true,
      total: 1,
      verifiedActive: 0,
      verifiedPublicKb: 0,
      superseded: 1,
      unverifiedFabricated: 0,
      hasIssues: true,
      items: [{
        rawText: 'JGJ 120-99',
        kind: 'standard_code',
        normalizedCode: 'JGJ 120-99',
        status: 'superseded',
        replacementCode: 'JGJ 120-2012',
        replacementTitle: '建筑基坑支护技术规程',
        message: '已废止'
      }]
    }, false)).toContain('JGJ 120-2012')
    vi.unstubAllGlobals()
  })

  it('routes one-click citation fix through custom onRequestFix handler when provided (Write Assistant / Survey AI context)', async () => {
    const storeSendMessage = vi.fn().mockResolvedValue(true)
    const customRequestFix = vi.fn().mockResolvedValue(undefined)
    useChatStore.setState({ busy: false, activeThreadId: 'main-chat-thread', sendMessage: storeSendMessage as never })
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        schemaVersion: 1,
        catalogVersion: '2026.2',
        checkedPublicKb: true,
        total: 1,
        verifiedActive: 0,
        verifiedPublicKb: 0,
        superseded: 1,
        unverifiedFabricated: 0,
        hasIssues: true,
        items: [{
          rawText: 'JGJ 120-99',
          kind: 'standard_code',
          normalizedCode: 'JGJ 120-99',
          status: 'superseded',
          replacementCode: 'JGJ 120-2012',
          replacementTitle: '建筑基坑支护技术规程',
          message: 'JGJ 120-99 已废止。'
        }]
      })
    })

    await act(async () => {
      root.render(createElement(CitationVerifyBadge, {
        text: '支护设计参照 JGJ 120-99 编制。',
        onRequestFix: customRequestFix
      }))
    })

    const fixBtn = container.querySelector<HTMLButtonElement>('[data-testid="citation-fix-all-btn"]')
    expect(fixBtn).not.toBeNull()
    await act(async () => {
      fixBtn?.click()
    })

    expect(customRequestFix).toHaveBeenCalledTimes(1)
    expect(customRequestFix.mock.calls[0]?.[0]).toContain('JGJ 120-99')
    expect(customRequestFix.mock.calls[0]?.[0]).toContain('JGJ 120-2012')
    expect(storeSendMessage).not.toHaveBeenCalled()
  })
})
