import { describe, expect, it } from 'vitest'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import { EngineeringReportHost } from './engineering-report-host.js'
import {
  buildIsolatedReviewPacket,
  runDeterministicEngineeringAudit,
  runIsolatedEngineeringReview
} from './isolated-engineering-reviewer.js'
import { MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH } from '../contracts/engineering-report-host.js'

function createMockReviewerModel(
  responseJson: string,
  capturedInputs: ModelRequest[]
): ModelClient {
  return {
    provider: 'mock-isolated-reviewer',
    model: 'mock-reviewer-v1',
    async *stream(input: ModelRequest): AsyncIterable<ModelStreamChunk> {
      capturedInputs.push(input)
      yield { kind: 'assistant_text_delta', text: responseJson }
      yield { kind: 'completed', stopReason: 'stop' }
    }
  }
}

describe('isolated-engineering-reviewer (编审分离)', () => {
  it('builds a physically isolated review packet with zero author history and runs deterministic audit cleanly', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({
      projectId: 'proj_rev_01',
      title: '地铁保护区第 8 期沉降监测报告',
      groundedFields: [
        {
          fieldKey: 'max_settlement',
          label: '最大累计沉降',
          unit: 'mm',
          computedValue: -6.2,
          sourceKind: 'computation',
          sourceRef: 'analysis:ana_8:ZQT-01'
        },
        {
          fieldKey: 'heave_ks',
          label: '抗隆起安全系数',
          computedValue: 1.95,
          sourceKind: 'computation',
          sourceRef: 'geotech:heave_8',
          standardCode: 'JGJ 120-2012'
        }
      ]
    })

    const submitted = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: [
        '## 一、监测概况与数据分析',
        '依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.5 条，本期最大累计沉降为 -6.2 mm，抗隆起安全系数 Ks=1.95。',
        '## 二、结论与建议',
        '当前基坑及周边轨道交通结构变形趋势受控，建议维持日常监测频次。',
        `注：${MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH}`
      ].join('\n')
    })
    expect(submitted.accepted).toBe(true)

    const packet = buildIsolatedReviewPacket(submitted.state)
    expect(packet.authorThreadHistoryIncluded).toBe(false)
    expect(packet.packetSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(packet.citedStandardExcerpts.some((s) => s.code === 'JGJ 120-2012')).toBe(true)

    const audit = runDeterministicEngineeringAudit(packet)
    expect(audit.isolatedContextVerified).toBe(true)
    expect(audit.verdict).toBe('approved_with_disclaimer')
    expect(audit.disclaimer).toBe(MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH)
    expect(audit.findings).toEqual([])
  })

  it('flags engineering exceedance logic when safety factor is below standard minimum without warning prose', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({
      projectId: 'proj_rev_02',
      title: '深基坑坑底稳定性复核',
      groundedFields: [
        {
          fieldKey: 'heave_ks',
          label: '抗隆起安全系数',
          computedValue: 1.52,
          sourceKind: 'computation',
          sourceRef: 'geotech:heave_low'
        }
      ]
    })

    const submitted = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown:
        '依据 JGJ 120-2012，当前抗隆起安全系数 Ks=1.52，施工进展顺利，结论总体正常，建议按原计划继续开挖。AI 辅助分析不替代注册工程师。'
    })
    expect(submitted.accepted).toBe(true)

    const result = await host.runIsolatedReview(created.reportId, {
      expectedRevision: submitted.state.revision,
      useLlm: false
    })
    expect(result.review.verdict).toBe('changes_requested')
    expect(result.review.findings.some((f) => f.category === 'engineering_logic' && f.severity === 'major')).toBe(true)
    expect(result.state.status).toBe('reviewed')
  })

  it('runs isolated LLM reviewer in a clean in-memory runtime and prevents LLM from overriding failed deterministic guardrails', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({
      projectId: 'proj_rev_03',
      title: '软土深基坑承压水突涌核查',
      groundedFields: [
        {
          fieldKey: 'uplift_kw',
          label: '抗突涌安全系数',
          computedValue: 1.28,
          sourceKind: 'computation',
          sourceRef: 'geotech:uplift_03'
        }
      ]
    })
    const submitted = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown:
        '依据 JGJ 120-2012，承压水抗突涌安全系数 Kw=1.28，结论满足防突涌控制要求，建议维持水位观测。AI 工程辅助仅供参考，不替代法定签章。'
    })

    // 1. Clean report with isolated LLM returning structured minor finding
    const captured: ModelRequest[] = []
    const mockModel = createMockReviewerModel(
      JSON.stringify({
        verdict: 'approved_with_disclaimer',
        summary: '独立复核确认抗突涌系数 Kw=1.28 与计算台账一致，逻辑完整。',
        findings: [
          {
            severity: 'info',
            category: 'completeness',
            title: '建议补充承压含水层顶板标高参数',
            detail: '在正文中列明承压水头高度便于二审复核。',
            suggestion: '在参数表补充承压水头 Hw 实测值。'
          }
        ]
      }),
      captured
    )

    const reviewed = await host.runIsolatedReview(created.reportId, {
      expectedRevision: submitted.state.revision,
      modelClient: mockModel,
      model: 'mock-reviewer-v1',
      useLlm: true
    })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.history.length).toBe(1) // ZERO prior authoring messages!
    expect(captured[0]!.tools).toEqual([]) // Zero tools in isolated reviewer loop!
    expect(reviewed.review.reviewerMode).toBe('isolated_ai')
    expect(reviewed.review.isolatedContextVerified).toBe(true)
    expect(reviewed.review.verdict).toBe('approved_with_disclaimer')
    expect(reviewed.review.disclaimer).toBe(MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH)
    expect(reviewed.review.findings).toHaveLength(1)

    // 2. Safety floor test: even if LLM falsely says approved_with_disclaimer on a failed guardrail report,
    // deterministic floor forces verdict='blocked'
    const badSubmitted = await host.submitNarrative(created.reportId, {
      expectedRevision: reviewed.state.revision,
      narrativeMarkdown: '依据 GB 50026-2007，抗突涌安全系数 Kw=1.28，保证绝对安全，待补充。'
    })
    expect(badSubmitted.accepted).toBe(false)
    const optimisticModel = createMockReviewerModel(
      JSON.stringify({
        verdict: 'approved_with_disclaimer',
        summary: 'looks fine',
        findings: []
      }),
      []
    )
    const forcedBlocked = await runIsolatedEngineeringReview(badSubmitted.state, {
      modelClient: optimisticModel,
      model: 'mock-reviewer-v1',
      useLlm: true
    })
    expect(forcedBlocked.review.verdict).toBe('blocked')
    expect(forcedBlocked.review.findings.some((f) => f.severity === 'critical')).toBe(true)
  })
})
