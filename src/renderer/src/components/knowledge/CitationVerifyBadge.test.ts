// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import {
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
})
