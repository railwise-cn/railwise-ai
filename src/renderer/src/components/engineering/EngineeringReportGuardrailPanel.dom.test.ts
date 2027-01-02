// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineeringReportGuardrailPanel } from './EngineeringReportGuardrailPanel'
import {
  MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
  type EngineeringReportStateV1
} from '../../../../../kun/src/contracts/engineering-report-host'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  container?.remove()
})

describe('EngineeringReportGuardrailPanel', () => {
  it('displays open numeric conflict, resolves via deterministic computed value, and renders guardrail findings inside native details', async () => {
    const initialReport: EngineeringReportStateV1 = {
      schemaVersion: 1,
      reportId: 'rep_dom_01',
      projectId: 'proj_dom_01',
      title: '地铁保护区第12期监测报告',
      revision: 2,
      status: 'conflict_pending',
      groundedFields: [
        {
          fieldKey: 'max_settlement',
          label: '最大累计沉降',
          unit: 'mm',
          computedValue: -12.4,
          sourceKind: 'computation',
          sourceRef: 'analysis:ana_12:ZQT-01'
        }
      ],
      allowedStandardCodes: [],
      narrativeMarkdown: '本期最大累计沉降为 -16.8 mm。',
      lastGuardrailReport: {
        schemaVersion: 1,
        passed: false,
        blockingCount: 1,
        warningCount: 0,
        violations: [
          {
            id: 'num_1',
            kind: 'UNGROUNDED_NUMBER',
            severity: 'blocking',
            matchedText: '-16.8 mm',
            message: '字段「最大累计沉降」叙述值与计算值不一致。',
            lineNumber: 1,
            fieldKey: 'max_settlement',
            expectedValue: -12.4,
            actualValue: -16.8
          }
        ],
        checkedAt: '2027-01-01T12:00:00Z'
      },
      conflicts: [
        {
          id: 'cnf_2_1',
          fieldKey: 'max_settlement',
          label: '最大累计沉降',
          unit: 'mm',
          computedValue: -12.4,
          computedSourceRef: 'analysis:ana_12:ZQT-01',
          draftedValue: -16.8,
          draftedMatchedText: '-16.8 mm',
          draftedExcerpt: '本期最大累计沉降为 -16.8 mm。',
          lineNumber: 1,
          status: 'open'
        }
      ],
      reviewSummary: null,
      disclaimerText: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
      history: [
        { revision: 1, action: 'created', status: 'draft', actor: 'engineer', timestamp: '2027-01-01T12:00:00Z' }
      ],
      createdAt: '2027-01-01T12:00:00Z',
      updatedAt: '2027-01-01T12:00:00Z'
    }

    const resolvedReport: EngineeringReportStateV1 = {
      ...initialReport,
      revision: 3,
      status: 'guarded',
      narrativeMarkdown: '本期最大累计沉降为 -12.4 mm。',
      lastGuardrailReport: {
        schemaVersion: 1,
        passed: true,
        blockingCount: 0,
        warningCount: 0,
        violations: [],
        checkedAt: '2027-01-01T12:01:00Z'
      },
      conflicts: [{ ...initialReport.conflicts[0]!, status: 'resolved_computed' }]
    }

    const reviewedReport: EngineeringReportStateV1 = {
      ...resolvedReport,
      revision: 5,
      status: 'reviewed',
      reviewSummary: {
        reviewId: 'rev_dom_1',
        reviewerMode: 'isolated_ai',
        isolatedContextVerified: true,
        verdict: 'approved_with_disclaimer',
        summary: '独立复核通过，无数值及规范冲突。',
        disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
        findings: [],
        reviewedAt: '2027-01-01T12:02:00Z'
      }
    }

    const request = vi.fn(async (path: string, method?: string) => {
      if (method === 'GET' && path.startsWith('/v1/engineering/reports/host?projectId=')) {
        return { reports: [initialReport] }
      }
      if (method === 'POST' && path.endsWith('/conflicts/cnf_2_1/resolve')) {
        return { report: resolvedReport }
      }
      if (method === 'POST' && path.endsWith('/isolated-review')) {
        return { report: reviewedReport }
      }
      throw new Error(`unexpected ${method} ${path}`)
    }) as <T>(path: string, method?: string, body?: unknown) => Promise<T>

    const onStateChanged = vi.fn()

    await act(async () => {
      root.render(
        createElement(EngineeringReportGuardrailPanel, {
          projectId: 'proj_dom_01',
          runtimeReady: true,
          request,
          onStateChanged
        })
      )
    })

    expect(container.querySelector('[data-testid="report-host-status-badge"]')?.textContent).toContain('数值冲突待裁决')
    expect(container.querySelector('[data-testid="report-conflict-cnf_2_1"]')?.textContent).toContain('-12.4 mm')
    expect(container.querySelector('[data-testid="report-host-violations-disclosure"]')?.tagName).toBe('DETAILS')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="report-conflict-use-computed-cnf_2_1"]')?.click()
    })

    expect(onStateChanged).toHaveBeenCalledWith(expect.objectContaining({ status: 'guarded', revision: 3 }))
    expect(container.querySelector('[data-testid="report-host-status-badge"]')?.textContent).toContain('4 层硬护栏已通过')
    expect(container.querySelector('[data-testid="report-host-conflicts-list"]')).toBeNull()

    // Trigger isolated independent review ("编审分离") directly from guarded state
    const reviewBtn = container.querySelector<HTMLButtonElement>('[data-testid="report-host-isolated-review-btn"]')
    expect(reviewBtn).not.toBeNull()
    await act(async () => {
      reviewBtn?.click()
    })
    expect(container.querySelector('[data-testid="report-host-status-badge"]')?.textContent).toContain('已独立复核')
    expect(container.querySelector('[data-testid="report-host-review-summary"]')?.textContent).toContain('上下文物理隔离已验证')
  })

  it('renders cold-start create action when no guarded report exists and lets engineers submit narrative directly', async () => {
    const createdReport: EngineeringReportStateV1 = {
      schemaVersion: 1,
      reportId: 'rep_cold_01',
      projectId: 'proj_cold_01',
      title: '基坑监测 · 工程监测确定性护栏报告',
      revision: 1,
      status: 'draft',
      groundedFields: [],
      allowedStandardCodes: [],
      narrativeMarkdown: '',
      conflicts: [],
      lastGuardrailReport: null,
      reviewSummary: null,
      history: [],
      disclaimerText: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z'
    }
    const guardedReport: EngineeringReportStateV1 = {
      ...createdReport,
      revision: 2,
      status: 'guarded',
      narrativeMarkdown: '依据 JGJ 120-2012，监测数据稳定，建议继续观测。AI 工程辅助仅供参考，不替代法定签章。',
      lastGuardrailReport: {
        schemaVersion: 1,
        passed: true,
        blockingCount: 0,
        warningCount: 0,
        violations: [],
        checkedAt: '2026-12-27T00:01:00.000Z'
      }
    }

    const request = vi.fn(async (path: string, method?: string) => {
      if (method === 'GET' && path.includes('/v1/engineering/reports/host')) {
        return { reports: [] }
      }
      if (method === 'POST' && path === '/v1/engineering/reports/host') {
        return { report: createdReport }
      }
      if (method === 'POST' && path.includes('/submit-narrative')) {
        return { report: guardedReport }
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    }) as <T>(path: string, method?: string, body?: unknown) => Promise<T>

    await act(async () => {
      root.render(
        createElement(EngineeringReportGuardrailPanel, {
          projectId: 'proj_cold_01',
          projectName: '基坑监测',
          runtimeReady: true,
          request
        })
      )
    })

    expect(container.querySelector('[data-testid="report-host-empty-state"]')).not.toBeNull()
    const createBtn = container.querySelector<HTMLButtonElement>('[data-testid="report-host-create-btn"]')
    expect(createBtn).not.toBeNull()

    await act(async () => {
      createBtn?.click()
    })

    expect(container.querySelector('[data-testid="report-host-narrative-composer"]')).not.toBeNull()
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="report-host-narrative-input"]')
    expect(textarea).not.toBeNull()

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, '依据 JGJ 120-2012，监测数据稳定，建议继续观测。AI 工程辅助仅供参考，不替代法定签章。')
      textarea?.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="report-host-submit-narrative-btn"]')?.click()
    })

    expect(container.querySelector('[data-testid="report-host-status-badge"]')?.textContent).toContain('4 层硬护栏已通过')
  })
})
