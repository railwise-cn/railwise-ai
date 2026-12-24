// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import {
  findLineNumbersForCitation,
  replaceSupersededStandardInMarkdown,
  WriteCitationAuditPanel
} from './WriteCitationAuditPanel'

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

describe('WriteCitationAuditPanel helpers', () => {
  it('finds exact 1-based line numbers across spacing and dash variants', () => {
    const md = [
      '# 地铁基坑监测方案',
      '1. 控制网测量执行《工程测量规范》（GB 50026-2007）。',
      '2. 支护监测参照 JGJ 120—99。',
      '3. 复测核验仍见 GB50026-2007 第 3.2 条。'
    ].join('\n')

    expect(findLineNumbersForCitation(md, { rawText: 'GB 50026-2007', normalizedCode: 'GB 50026-2007' })).toEqual([2, 4])
    expect(findLineNumbersForCitation(md, { rawText: 'JGJ 120-99', normalizedCode: 'JGJ 120-99' })).toEqual([3])
  })

  it('upgrades paired obsolete title + code and standalone superseded codes cleanly', () => {
    const md = '1. 依据《工程测量规范》（GB 50026-2007）开展导线测量。\n2. 另参见 GB 50026-2007 与 JGJ 120-99。'
    const first = replaceSupersededStandardInMarkdown(md, {
      normalizedCode: 'GB 50026-2007',
      title: '工程测量规范',
      replacementCode: 'GB 50026-2020',
      replacementTitle: '工程测量标准'
    })
    expect(first.replacements).toBe(2)
    expect(first.updated).toContain('《工程测量标准》（GB 50026-2020）')
    expect(first.updated).toContain('另参见 GB 50026-2020')
    expect(first.updated).not.toContain('GB 50026-2007')

    const second = replaceSupersededStandardInMarkdown(first.updated, {
      normalizedCode: 'JGJ 120-99',
      title: '建筑基坑支护技术规程',
      replacementCode: 'JGJ 120-2012',
      replacementTitle: '建筑基坑支护技术规程'
    })
    expect(second.replacements).toBe(1)
    expect(second.updated).toContain('JGJ 120-2012')
  })
})

describe('WriteCitationAuditPanel component', () => {
  it('renders full-doc audit with line jumps and executes one-click replace-all', async () => {
    const initialMd = [
      '# 保护区监测方案',
      '依据《工程测量规范》（GB 50026-2007）及 JGJ 120-99 编制。',
      '控制值参照 GB 50911-2013。'
    ].join('\n')

    const onChange = vi.fn()
    const onJumpToLine = vi.fn()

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
        superseded: 2,
        unverifiedFabricated: 0,
        hasIssues: true,
        items: [
          {
            rawText: 'GB 50026-2007',
            kind: 'standard_code',
            normalizedCode: 'GB 50026-2007',
            title: '工程测量规范',
            status: 'superseded',
            replacementCode: 'GB 50026-2020',
            replacementTitle: '工程测量标准',
            message: '已由 GB 50026-2020 替代。'
          },
          {
            rawText: 'JGJ 120-99',
            kind: 'standard_code',
            normalizedCode: 'JGJ 120-99',
            title: '建筑基坑支护技术规程',
            status: 'superseded',
            replacementCode: 'JGJ 120-2012',
            replacementTitle: '建筑基坑支护技术规程',
            message: '已由 JGJ 120-2012 替代。'
          },
          {
            rawText: 'GB 50911-2013',
            kind: 'standard_code',
            normalizedCode: 'GB 50911-2013',
            canonicalCitation: '《城市轨道交通工程监测技术规范》（GB 50911-2013）',
            status: 'verified_active',
            message: '现行有效。'
          }
        ]
      })
    })

    await act(async () => {
      root.render(
        createElement(WriteCitationAuditPanel, {
          content: initialMd,
          readOnly: false,
          onChange,
          onJumpToLine
        })
      )
    })

    const panel = container.querySelector('[data-testid="write-citation-audit-panel"]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('GB 50026-2007')
    expect(panel?.textContent).toContain('JGJ 120-99')

    // Click line jump chip for line 2
    const lineChip = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('第 2 行'))
    expect(lineChip).toBeDefined()
    await act(async () => {
      lineChip?.click()
    })
    expect(onJumpToLine).toHaveBeenCalledWith(2)

    // Click replace-all button
    const replaceAllBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-citation-replace-all-btn"]')
    expect(replaceAllBtn).not.toBeNull()
    await act(async () => {
      replaceAllBtn?.click()
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    const updatedText = onChange.mock.calls[0]?.[0] as string
    expect(updatedText).toContain('《工程测量标准》（GB 50026-2020）')
    expect(updatedText).toContain('JGJ 120-2012')
    expect(updatedText).not.toContain('GB 50026-2007')
    expect(updatedText).not.toContain('JGJ 120-99')
  })

  it('debounces rapid consecutive edits and drops stale out-of-order responses', async () => {
    vi.useFakeTimers()
    try {
      const resolvers: Array<(value: { ok: boolean; status: number; body: string }) => void> = []
      const runtimeSpy = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(
        () => new Promise((resolve) => { resolvers.push(resolve) })
      )

      await act(async () => {
        root.render(createElement(WriteCitationAuditPanel, { content: '初稿 GB 50026-2007', readOnly: false, onChange: vi.fn() }))
      })
      // Initial mount triggers 1 immediate request
      expect(runtimeSpy).toHaveBeenCalledTimes(1)

      // Rapidly edit 4 times within 100ms -> should coalesce into ONE debounced request
      for (const draft of ['改1 GB 50026-2007', '改2 GB 50026-2020', '改3 GB 50026-2020', '终稿 GB 50026-2020']) {
        await act(async () => {
          root.render(createElement(WriteCitationAuditPanel, { content: draft, readOnly: false, onChange: vi.fn() }))
        })
      }
      expect(runtimeSpy).toHaveBeenCalledTimes(1)

      await act(async () => {
        vi.advanceTimersByTime(350)
      })
      expect(runtimeSpy).toHaveBeenCalledTimes(2)

      // Resolve NEWER request (#2) FIRST, then resolve STALE older request (#1) AFTER -> stale MUST be ignored!
      await act(async () => {
        resolvers[1]!({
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
            items: [{ rawText: 'GB 50026-2020', kind: 'standard_code', normalizedCode: 'GB 50026-2020', status: 'verified_active', message: '现行有效' }]
          })
        })
      })
      expect(container.querySelector('[data-testid="write-citation-audit-summary"]')?.getAttribute('data-status')).toBe('verified')

      await act(async () => {
        resolvers[0]!({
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
            items: [{ rawText: 'GB 50026-2007', kind: 'standard_code', normalizedCode: 'GB 50026-2007', status: 'superseded', message: '已废止' }]
          })
        })
      })
      // Still verified — stale request #1 was safely ignored!
      expect(container.querySelector('[data-testid="write-citation-audit-summary"]')?.getAttribute('data-status')).toBe('verified')
    } finally {
      vi.useRealTimers()
    }
  })
})
