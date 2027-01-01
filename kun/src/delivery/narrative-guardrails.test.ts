import { describe, expect, it } from 'vitest'
import {
  evaluateNarrativeGuardrails,
  evaluateNarrativeGuardrailsSync
} from './narrative-guardrails.js'
import type { ReportFieldProvenanceV1 } from '../contracts/engineering-report-host.js'

const GROUNDED_FIELDS: ReportFieldProvenanceV1[] = [
  {
    fieldKey: 'max_settlement',
    label: '最大累计沉降',
    unit: 'mm',
    computedValue: -12.4,
    sourceKind: 'computation',
    sourceRef: 'analysis:ana_001:DB-01',
    aliases: ['累计沉降', '沉降最大值']
  },
  {
    fieldKey: 'max_rate',
    label: '最大沉降速率',
    unit: 'mm/d',
    computedValue: 0.85,
    sourceKind: 'computation',
    sourceRef: 'analysis:ana_001:DB-01',
    aliases: ['变化速率', '日沉降速率']
  },
  {
    fieldKey: 'heave_ks',
    label: '抗隆起安全系数',
    computedValue: 1.92,
    sourceKind: 'computation',
    sourceRef: 'geotech:heave_01',
    aliases: ['Ks']
  }
]

describe('narrative-guardrails (4-layer deterministic hard guardrails)', () => {
  it('passes a fully grounded, compliant, complete engineering narrative citing active standards', () => {
    const markdown = [
      '## 一、监测成果概述',
      '依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.5 条及《城市轨道交通工程监测技术规范》（GB 50911-2013），',
      '本期 DB-01 测点最大累计沉降为 -12.4 mm（幅值 12.4 mm），最大沉降速率为 0.85 mm/d。',
      '坑底抗隆起安全系数 Ks=1.92，满足一级基坑限值 1.8 的要求。',
      '注：本报告为 AI 工程辅助分析结果，不替代注册岩土/测绘工程师与法定签章验收，不能保证绝对安全，须持续跟踪监测。'
    ].join('\n')

    const { report, conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: markdown,
      groundedFields: GROUNDED_FIELDS
    })

    expect(report.passed).toBe(true)
    expect(report.blockingCount).toBe(0)
    expect(report.violations).toEqual([])
    expect(conflictCandidates).toEqual([])
  })

  it('blocks UNGROUNDED_NUMBER and extracts conflict candidates when narrative diverges from grounded computations', () => {
    const markdown = [
      '## 变形汇总',
      '本期最大累计沉降为 -18.9 mm，最大沉降速率为 0.85 mm/d，另观测到支护桩水平位移达 42.7 mm。'
    ].join('\n')

    const { report, conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: markdown,
      groundedFields: GROUNDED_FIELDS
    })

    expect(report.passed).toBe(false)
    const numericViolations = report.violations.filter((v) => v.kind === 'UNGROUNDED_NUMBER')
    expect(numericViolations).toHaveLength(2)
    expect(conflictCandidates).toHaveLength(1)
    expect(conflictCandidates[0]).toMatchObject({
      fieldKey: 'max_settlement',
      computedValue: -12.4,
      draftedValue: -18.9,
      unit: 'mm'
    })
  })

  it('blocks FORBIDDEN_COMPLIANCE_WORD while permitting honest negated disclaimers', () => {
    const markdown = [
      '本基坑当前状态保证绝对安全，零风险，且本报告可直接替代法定验收签章，无需现场复核。',
      '另注：AI 分析不替代注册岩土工程师验收。'
    ].join('\n')

    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: markdown,
      groundedFields: []
    })

    expect(report.passed).toBe(false)
    const compliance = report.violations.filter((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
    expect(compliance.length).toBeGreaterThanOrEqual(4)
    // Honest negated disclaimer must not be flagged
    expect(compliance.some((v) => v.lineNumber === 2)).toBe(false)
  })

  it('blocks LAZY_VAGUE_PHRASE placeholders across Chinese and English markers', () => {
    const markdown = [
      '## 二、巡视与建议',
      '现场巡视情况待补充，支护参数详见现场，其余内容（略），收敛数据 TBD，签字栏 ____。'
    ].join('\n')

    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: markdown,
      groundedFields: []
    })

    expect(report.passed).toBe(false)
    const lazy = report.violations.filter((v) => v.kind === 'LAZY_VAGUE_PHRASE')
    expect(lazy.length).toBeGreaterThanOrEqual(5)
  })

  it('blocks UNVERIFIED_CITATION for superseded and fabricated standards while allowing whitelisted org-pack standards', async () => {
    const markdown = [
      '依据 GB 50026-2007、GB 99999-2099 及地方包标准 NB-DT-2026 执行本次控制网复测。'
    ].join('\n')

    const { report } = await evaluateNarrativeGuardrails({
      narrativeMarkdown: markdown,
      groundedFields: [],
      allowedStandardCodes: ['NB-DT-2026']
    })

    expect(report.passed).toBe(false)
    const citeViolations = report.violations.filter((v) => v.kind === 'UNVERIFIED_CITATION')
    expect(citeViolations).toHaveLength(2)
    expect(citeViolations.some((v) => v.standardCode === 'GB 50026-2007' && v.replacementCode === 'GB 50026-2020')).toBe(true)
    expect(citeViolations.some((v) => v.standardCode === 'GB 99999-2099')).toBe(true)
    expect(citeViolations.some((v) => v.standardCode === 'NB-DT-2026')).toBe(false)
  })
})
