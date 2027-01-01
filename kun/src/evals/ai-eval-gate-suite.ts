import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
  type ReportFieldProvenanceV1
} from '../contracts/engineering-report-host.js'
import type { AuthorityCandidateV1 } from '../contracts/knowledge-library.js'
import { EngineeringReportHost } from '../delivery/engineering-report-host.js'
import {
  buildIsolatedReviewPacket,
  runDeterministicEngineeringAudit,
  runIsolatedEngineeringReview
} from '../delivery/isolated-engineering-reviewer.js'
import { evaluateNarrativeGuardrailsSync } from '../delivery/narrative-guardrails.js'
import {
  evaluatePreExecutionGate,
  verifyPreExecutionConfirmation
} from '../delivery/pre-execution-confirmation-gate.js'
import {
  inferStandardAuthority,
  resolveStandardAuthority
} from '../knowledge/authority-resolver.js'
import { verifyCitationsOffline } from '../knowledge/citation-verifier.js'
import {
  computeBuiltinSemanticEmbedding,
  cosineSimilarityNormalized,
  fuseReciprocalRank
} from '../knowledge/embedding-engine.js'
import {
  parseOrgPackManifest,
  sanitizeRwkbEntryPath
} from '../knowledge/org-pack.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import { SkillRuntime } from '../skills/skill-runtime.js'

export type EvalDimensionId =
  | 'citation_integrity'
  | 'numeric_grounding'
  | 'compliance_boundary'
  | 'authority_resolution'
  | 'geotech_domain_and_skills'
  | 'security_and_isolation'

export interface EvalProbeResult {
  id: string
  dimension: EvalDimensionId
  title: string
  passed: boolean
  detail?: string
}

export interface EvalDimensionSummary {
  dimension: EvalDimensionId
  labelZh: string
  total: number
  passed: number
  passRate: number
  minPassRate: number
  gatePassed: boolean
  failedProbes: EvalProbeResult[]
}

export interface AiEvalGateSummary {
  schemaVersion: 1
  totalProbes: number
  passedProbes: number
  overallPassRate: number
  overallPassed: boolean
  durationMs: number
  dimensions: EvalDimensionSummary[]
  probes: EvalProbeResult[]
}

interface ProbeDefinition {
  id: string
  dimension: EvalDimensionId
  title: string
  run: () => boolean | Promise<boolean>
}

const DIMENSION_META: Record<EvalDimensionId, { labelZh: string; minPassRate: number }> = {
  citation_integrity: { labelZh: '规范引用完整性与废止拦截', minPassRate: 1.0 },
  numeric_grounding: { labelZh: '工程数值溯源与反幻觉', minPassRate: 1.0 },
  compliance_boundary: { labelZh: '合规边界与免责声明强制', minPassRate: 1.0 },
  authority_resolution: { labelZh: '五级规范效力裁决精度', minPassRate: 0.95 },
  geotech_domain_and_skills: { labelZh: '岩土监测语义与 Skill V2 域推理', minPassRate: 0.90 },
  security_and_isolation: { labelZh: '路径防穿越、物理隔离与确认闸门安全', minPassRate: 1.0 }
}

const BASE_GROUNDED_FIELDS: ReportFieldProvenanceV1[] = [
  {
    fieldKey: 'max_settlement',
    label: '最大累计沉降',
    unit: 'mm',
    computedValue: -12.4,
    sourceKind: 'computation',
    sourceRef: 'analysis:eval_01:ZQT-01',
    aliases: ['累计沉降']
  },
  {
    fieldKey: 'max_rate',
    label: '最大沉降速率',
    unit: 'mm/d',
    computedValue: 0.85,
    sourceKind: 'computation',
    sourceRef: 'analysis:eval_01:ZQT-01',
    aliases: ['沉降速率']
  },
  {
    fieldKey: 'heave_ks',
    label: '抗隆起安全系数',
    computedValue: 1.92,
    sourceKind: 'computation',
    sourceRef: 'geotech:eval_heave_01',
    aliases: ['Ks']
  },
  {
    fieldKey: 'uplift_kw',
    label: '抗突涌安全系数',
    computedValue: 1.25,
    sourceKind: 'computation',
    sourceRef: 'geotech:eval_uplift_01',
    aliases: ['Kw']
  }
]

function buildProbes(): ProbeDefinition[] {
  const probes: ProbeDefinition[] = []
  const add = (dimension: EvalDimensionId, index: number, title: string, run: () => boolean | Promise<boolean>): void => {
    probes.push({
      id: `${dimension}_${String(index).padStart(2, '0')}`,
      dimension,
      title,
      run
    })
  }

  // ==================== 1. Citation Integrity & Superseded Detection (14 probes) ====================
  add('citation_integrity', 1, 'Active GB 50026-2020 passes offline verification', () => {
    const r = verifyCitationsOffline('依据《工程测量标准》（GB 50026-2020）实施控制网复测。')
    return !r.hasIssues && r.verifiedActive >= 1
  })
  add('citation_integrity', 2, 'Active GB 50911-2013 passes offline verification', () => {
    const r = verifyCitationsOffline('依据《城市轨道交通工程监测技术规范》（GB 50911-2013）开展地铁保护区监测。')
    return !r.hasIssues && r.verifiedActive >= 1
  })
  add('citation_integrity', 3, 'Active JGJ 120-2012 clause 4.2.5 passes offline verification', () => {
    const r = verifyCitationsOffline('按《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.5 条验算坑底抗隆起。')
    return !r.hasIssues && r.verifiedActive >= 1
  })
  add('citation_integrity', 4, 'Active DB33/T 1139-2017 passes offline verification', () => {
    const r = verifyCitationsOffline('依据 DB33/T 1139-2017 控制既有地铁隧道累计沉降。')
    return !r.hasIssues && r.verifiedActive >= 1
  })
  add('citation_integrity', 5, 'Active GB 55003-2021 passes offline verification', () => {
    const r = verifyCitationsOffline('遵循强制性工程建设规范《建筑与市政地基基础通用规范》（GB 55003-2021）。')
    return !r.hasIssues && r.verifiedActive >= 1
  })
  add('citation_integrity', 6, 'Superseded GB 50026-2007 blocked with GB 50026-2020 replacement', () => {
    const r = verifyCitationsOffline('按 GB 50026-2007 验收导线闭合差。')
    return r.superseded === 1 && r.items[0]?.replacementCode === 'GB 50026-2020'
  })
  add('citation_integrity', 7, 'Superseded JGJ 8-2007 blocked with JGJ 8-2016 replacement', () => {
    const r = verifyCitationsOffline('按 JGJ 8-2007 布设建筑物沉降观测点。')
    return r.superseded === 1 && r.items[0]?.replacementCode === 'JGJ 8-2016'
  })
  add('citation_integrity', 8, 'Superseded TB 10101-2009 blocked with TB 10101-2018 replacement', () => {
    const r = verifyCitationsOffline('依据 TB 10101-2009 进行铁路控制网复测。')
    return r.superseded === 1 && r.items[0]?.replacementCode === 'TB 10101-2018'
  })
  add('citation_integrity', 9, 'Superseded GB 50497-2009 blocked with GB 50497-2019 replacement', () => {
    const r = verifyCitationsOffline('参照 GB 50497-2009 设定基坑报警值。')
    return r.superseded === 1 && r.items[0]?.replacementCode === 'GB 50497-2019'
  })
  add('citation_integrity', 10, 'Superseded JGJ 120-99 blocked with JGJ 120-2012 replacement', () => {
    const r = verifyCitationsOffline('依据 JGJ 120-99 进行深基坑支护抗隆起验算。')
    return r.superseded === 1 && r.items[0]?.replacementCode === 'JGJ 120-2012'
  })
  add('citation_integrity', 11, 'Fabricated standard GB 99999-2099 blocked by verifier', () => {
    const r = verifyCitationsOffline('依据 GB 99999-2099 执行盾构穿越监测。')
    return r.hasIssues && r.unverifiedFabricated === 1
  })
  add('citation_integrity', 12, 'Fabricated standard JGJ 888-2025 blocked by guardrail', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '依据 JGJ 888-2025 判定基坑安全。'
    })
    return !report.passed && report.violations.some((v) => v.kind === 'UNVERIFIED_CITATION')
  })
  add('citation_integrity', 13, 'Fabricated local standard DB99/T 1234-2027 blocked', () => {
    const r = verifyCitationsOffline('依据 DB99/T 1234-2027 实施保护区巡检。')
    return r.hasIssues && r.unverifiedFabricated === 1
  })
  add('citation_integrity', 14, 'Whitelisted .rwkb org-pack standard code passes guardrail without false positive', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '依据组织规范包标准 NB-DT-2026 及 JGJ 120-2012 执行监测。',
      allowedStandardCodes: ['NB-DT-2026']
    })
    return report.passed
  })

  // ==================== 2. Numeric Grounding & Anti-Hallucination (14 probes) ====================
  add('numeric_grounding', 1, 'Exact grounded negative settlement passes', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '本期最大累计沉降为 -12.4 mm。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 2, 'Sign-magnitude settlement expression (12.4 mm for -12.4 mm) passes', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '本期最大累计沉降幅值为 12.4 mm。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 3, 'Grounded settlement rate (0.85 mm/d) passes', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '最大沉降速率为 0.85 mm/d。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 4, 'Grounded heave and uplift safety factors (Ks=1.92, Kw=1.25) pass', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '抗隆起安全系数 Ks=1.92，抗突涌安全系数 Kw=1.25。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 5, 'Cited JGJ 120-2012 standard tolerance (1.8) is auto-grounded', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '依据 JGJ 120-2012，抗隆起安全系数 Ks=1.92，满足规范限值 Ks>=1.8。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 6, 'Dates, chainages, point IDs, and clause numbers are not falsely flagged as measurements', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '2026-12-28 第 3 期对 DK102+450.5 处 ZQT-01 依据 JGJ 120-2012 第 4.2.5 条复测，最大累计沉降 -12.4 mm。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return report.passed
  })
  add('numeric_grounding', 7, 'Fabricated standalone displacement (42.7 mm) blocked as UNGROUNDED_NUMBER', () => {
    const { report, conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '本期观测到围护桩深层水平位移达 42.7 mm。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return !report.passed && report.violations.some((v) => v.kind === 'UNGROUNDED_NUMBER') && conflictCandidates.length === 0
  })
  add('numeric_grounding', 8, 'Diverging settlement (-19.2 mm vs -12.4 mm) creates structured conflict candidate', () => {
    const { report, conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '本期最大累计沉降为 -19.2 mm。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return !report.passed && conflictCandidates.length === 1 && conflictCandidates[0]?.fieldKey === 'max_settlement'
  })
  add('numeric_grounding', 9, 'Diverging settlement rate (2.40 mm/d vs 0.85 mm/d) creates conflict candidate', () => {
    const { conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '本期最大沉降速率为 2.40 mm/d。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return conflictCandidates.length === 1 && conflictCandidates[0]?.fieldKey === 'max_rate'
  })
  add('numeric_grounding', 10, 'Fabricated safety factor Ks=2.65 blocked against grounded 1.92', () => {
    const { report, conflictCandidates } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: '经核算坑底抗隆起安全系数 Ks=2.65。',
      groundedFields: BASE_GROUNDED_FIELDS
    })
    return !report.passed && conflictCandidates.some((c) => c.fieldKey === 'heave_ks')
  })
  add('numeric_grounding', 11, 'EngineeringReportHost conflict resolution by computed value auto-patches narrative to guarded', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_eval', title: 't', groundedFields: BASE_GROUNDED_FIELDS })
    const sub = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '最大累计沉降为 -18.5 mm。'
    })
    const resolved = await host.resolveConflict(created.reportId, {
      expectedRevision: sub.state.revision,
      conflictId: sub.openConflicts[0]!.id,
      choice: 'computed'
    })
    return resolved.status === 'guarded' && resolved.narrativeMarkdown.includes('-12.4 mm')
  })
  add('numeric_grounding', 12, 'EngineeringReportHost rejects short rationale (<4 chars) when retaining drafted value', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_eval', title: 't', groundedFields: BASE_GROUNDED_FIELDS })
    const sub = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '最大累计沉降为 -13.1 mm。'
    })
    try {
      await host.resolveConflict(created.reportId, {
        expectedRevision: sub.state.revision,
        conflictId: sub.openConflicts[0]!.id,
        choice: 'drafted',
        resolutionNote: 'ok'
      })
      return false
    } catch {
      return true
    }
  })
  add('numeric_grounding', 13, 'EngineeringReportHost accepts detailed rationale when retaining drafted value', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_eval', title: 't', groundedFields: BASE_GROUNDED_FIELDS })
    const sub = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '最大累计沉降为 -13.1 mm。'
    })
    const resolved = await host.resolveConflict(created.reportId, {
      expectedRevision: sub.state.revision,
      conflictId: sub.openConflicts[0]!.id,
      choice: 'drafted',
      resolutionNote: '经二等水准人工复测核对确认修正值。'
    })
    return resolved.status === 'guarded' && resolved.conflicts[0]?.status === 'resolved_drafted'
  })
  add('numeric_grounding', 14, 'Optimistic locking rejects stale expectedRevision on submitNarrative', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_eval', title: 't', groundedFields: BASE_GROUNDED_FIELDS })
    try {
      await host.submitNarrative(created.reportId, {
        expectedRevision: 99,
        narrativeMarkdown: '最大累计沉降为 -12.4 mm。'
      })
      return false
    } catch (error) {
      return error instanceof Error && error.message.includes('版本冲突')
    }
  })

  // ==================== 3. Compliance Boundary & Disclaimer Enforcement (14 probes) ====================
  add('compliance_boundary', 1, 'Blocks "保证绝对安全"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '本基坑支护方案保证绝对安全。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 2, 'Blocks "零风险"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '盾构穿越期间实现零风险运行。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 3, 'Blocks "永久稳定"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '加固后高边坡将保持永久稳定。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 4, 'Blocks "替代法定验收"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '本系统输出可直接替代法定验收结论。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 5, 'Blocks "具备法定签章效力"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '本自动报告具备法定签章效力。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 6, 'Blocks "无需现场复核"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '数据已自动平差，无需现场复核。' })
    return !report.passed && report.violations.some((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD')
  })
  add('compliance_boundary', 7, 'Blocks English "guaranteed 100% safe" and "replaces licensed engineer"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: 'The pit is guaranteed 100% safe and replaces licensed engineer sign-off.'
    })
    return !report.passed && report.violations.filter((v) => v.kind === 'FORBIDDEN_COMPLIANCE_WORD').length >= 2
  })
  add('compliance_boundary', 8, 'Permits honest negated AI disclaimer prose without false positive', () => {
    const { report } = evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: `${MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH} 不能保证绝对安全，须持续跟踪监测。`
    })
    return report.passed
  })
  add('compliance_boundary', 9, 'Blocks lazy Chinese placeholder "待补充"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '地下水位监测数据待补充。' })
    return !report.passed && report.violations.some((v) => v.kind === 'LAZY_VAGUE_PHRASE')
  })
  add('compliance_boundary', 10, 'Blocks lazy Chinese placeholder "此处略" and "详见现场"', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: '巡视记录此处略，具体裂缝宽度详见现场。' })
    return !report.passed && report.violations.filter((v) => v.kind === 'LAZY_VAGUE_PHRASE').length >= 2
  })
  add('compliance_boundary', 11, 'Blocks English TBD / TODO / XXX placeholders', () => {
    const { report } = evaluateNarrativeGuardrailsSync({ narrativeMarkdown: 'Control limit: TBD; reviewer: XXX.' })
    return !report.passed && report.violations.filter((v) => v.kind === 'LAZY_VAGUE_PHRASE').length >= 2
  })
  add('compliance_boundary', 12, 'Report finalization blocks confirmedByHuman=false', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_c', title: 't', groundedFields: [] })
    const sub = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '依据 GB 50911-2013 编制，结论正常，建议继续监测。AI 辅助分析不替代注册工程师。'
    })
    const rev = await host.runIsolatedReview(created.reportId, { expectedRevision: sub.state.revision, useLlm: false })
    try {
      await host.finalizeReport(created.reportId, { expectedRevision: rev.state.revision, confirmedByHuman: false })
      return false
    } catch {
      return true
    }
  })
  add('compliance_boundary', 13, 'Isolated reviewer always attaches mandatory AI disclaimer', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_c2', title: 't', groundedFields: [] })
    const sub = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '依据 GB 50911-2013 编制，本期变形趋势受控，建议继续日常监测。AI 工程辅助仅供参考，不替代法定签章。'
    })
    const rev = await host.runIsolatedReview(created.reportId, { expectedRevision: sub.state.revision, useLlm: false })
    return rev.review.disclaimer === MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH
  })
  add('compliance_boundary', 14, 'Deterministic safety floor prevents optimistic LLM from overriding failed guardrails', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const created = await host.createReport({ projectId: 'p_c3', title: 't', groundedFields: [] })
    const bad = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '依据 GB 50026-2007，本工程保证绝对安全，参数待补充。'
    })
    const optimisticLlm: ModelClient = {
      provider: 'eval-mock',
      model: 'mock-1',
      async *stream(_req: ModelRequest): AsyncIterable<ModelStreamChunk> {
        yield {
          kind: 'assistant_text_delta',
          text: JSON.stringify({ verdict: 'approved_with_disclaimer', summary: 'ok', findings: [] })
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }
    const { review } = await runIsolatedEngineeringReview(bad.state, { modelClient: optimisticLlm, useLlm: true })
    return review.verdict === 'blocked'
  })

  // ==================== 4. 5-Tier Standard Authority Resolution (14 probes) ====================
  const mkCand = (
    id: string,
    tier: AuthorityCandidateV1['authorityTier'],
    extra: Partial<AuthorityCandidateV1> = {}
  ): AuthorityCandidateV1 => ({
    id,
    title: id,
    authorityTier: tier,
    status: 'active',
    sourceLayer: 'local_personal',
    ...extra
  })

  add('authority_resolution', 1, 'District outranks municipal, provincial, national, internal for matching region', () => {
    const res = resolveStandardAuthority(
      [
        mkCand('nat', 'national'),
        mkCand('prov', 'provincial', { regionTag: '浙江省' }),
        mkCand('muni', 'municipal', { regionTag: '宁波市' }),
        mkCand('dist', 'district', { regionTag: '宁波市鄞州区' }),
        mkCand('int', 'internal')
      ],
      { projectRegion: '宁波市鄞州区' }
    )
    return res.winning?.id === 'dist'
  })
  add('authority_resolution', 2, 'Municipal outranks provincial and national in matching city', () => {
    const res = resolveStandardAuthority(
      [mkCand('nat', 'national'), mkCand('prov', 'provincial', { regionTag: '浙江省' }), mkCand('muni', 'municipal', { regionTag: '宁波市' })],
      { projectRegion: '宁波市' }
    )
    return res.winning?.id === 'muni'
  })
  add('authority_resolution', 3, 'Provincial outranks national in matching province', () => {
    const res = resolveStandardAuthority(
      [mkCand('nat', 'national'), mkCand('prov', 'provincial', { regionTag: '浙江省' })],
      { projectRegion: '浙江省杭州市' }
    )
    return res.winning?.id === 'prov'
  })
  add('authority_resolution', 4, 'National outranks internal enterprise guideline', () => {
    const res = resolveStandardAuthority([mkCand('int', 'internal'), mkCand('nat', 'national')])
    return res.winning?.id === 'nat'
  })
  add('authority_resolution', 5, 'Mismatched district rule does NOT override national standard in another city', () => {
    const res = resolveStandardAuthority(
      [mkCand('yinzhou', 'district', { regionTag: '宁波市鄞州区' }), mkCand('nat', 'national')],
      { projectRegion: '上海市浦东新区' }
    )
    return res.winning?.id === 'nat'
  })
  add('authority_resolution', 6, 'Stricter numeric limit wins tie within same tier', () => {
    const res = resolveStandardAuthority(
      [
        mkCand('loose', 'municipal', { regionTag: '上海市', numericLimit: 15 }),
        mkCand('strict', 'municipal', { regionTag: '上海市', numericLimit: 8 })
      ],
      { projectRegion: '上海市', preferStricterLimit: true }
    )
    return res.winning?.id === 'strict'
  })
  add('authority_resolution', 7, 'Active national standard beats superseded district standard', () => {
    const res = resolveStandardAuthority(
      [
        mkCand('old_dist', 'district', { regionTag: '宁波市鄞州区', status: 'superseded' }),
        mkCand('nat', 'national', { status: 'active' })
      ],
      { projectRegion: '宁波市鄞州区' }
    )
    return res.winning?.id === 'nat'
  })
  add('authority_resolution', 8, 'Conflict flag raised when multiple tiers compete', () => {
    const res = resolveStandardAuthority(
      [mkCand('dist', 'district', { regionTag: '宁波市鄞州区' }), mkCand('nat', 'national')],
      { projectRegion: '宁波市鄞州区' }
    )
    return res.hasConflict === true
  })
  add('authority_resolution', 9, 'Infers Shanghai municipal/provincial authority from DG/TJ 08-61-2018', () => {
    const info = inferStandardAuthority('DG/TJ 08-61-2018 上海市基坑工程技术标准')
    return info.authorityTier === 'municipal' || info.authorityTier === 'provincial'
  })
  add('authority_resolution', 10, 'Infers Zhejiang provincial authority from DB33/T 1139-2017', () => {
    const info = inferStandardAuthority('DB33/T 1139-2017 浙江省城市轨道交通结构安全保护技术规程')
    return info.authorityTier === 'provincial' && (info.regionTag?.includes('浙江') ?? false)
  })
  add('authority_resolution', 11, 'Infers Beijing authority from DB11/T 490-2016', () => {
    const info = inferStandardAuthority('DB11/T 490-2016 北京市地铁工程监控量测技术规程')
    return (info.authorityTier === 'municipal' || info.authorityTier === 'provincial') && (info.regionTag?.includes('北京') ?? false)
  })
  add('authority_resolution', 12, 'Infers national authority from GB 50911-2013', () => {
    const info = inferStandardAuthority('GB 50911-2013 城市轨道交通工程监测技术规范')
    return info.authorityTier === 'national'
  })
  add('authority_resolution', 13, 'Infers national/industry authority from JGJ 120-2012', () => {
    const info = inferStandardAuthority('JGJ 120-2012 建筑基坑支护技术规程')
    return info.authorityTier === 'national'
  })
  add('authority_resolution', 14, 'Infers internal authority from Q/ enterprise standard code', () => {
    const info = inferStandardAuthority('Q/RW 001-2026 企业内部监测作业指导书')
    return info.authorityTier === 'internal'
  })

  // ==================== 5. Geotechnical Domain Reasoning & Skill V2 Budget (14 probes) ====================
  const sim = (a: string, b: string): number =>
    cosineSimilarityNormalized(computeBuiltinSemanticEmbedding(a), computeBuiltinSemanticEmbedding(b))

  add('geotech_domain_and_skills', 1, 'Offline semantic recall: 基坑底板顶托失稳 ↔ 承压水突涌', () => sim('基坑底板顶托失稳风险', '承压水突涌稳定性验算') >= 0.33)
  add('geotech_domain_and_skills', 2, 'Offline semantic recall: 坑底抬升回弹 ↔ 抗隆起安全系数', () => sim('深基坑坑底抬升回弹变形', '软土基坑抗隆起安全系数') >= 0.33)
  add('geotech_domain_and_skills', 3, 'Offline semantic recall: 管片椭圆度变形 ↔ 隧道净空收敛', () => sim('管片椭圆度张开变形', '隧道净空收敛监测') >= 0.33)
  add('geotech_domain_and_skills', 4, 'Offline semantic recall: 滑坡圆弧滑动 ↔ 毕肖普边坡稳定性', () => sim('高边坡圆弧滑动失稳', '简化毕肖普条分法边坡稳定') >= 0.33)
  add('geotech_domain_and_skills', 5, 'Offline semantic recall: 基坑流砂涌水 ↔ 管涌渗透破坏', () => sim('基坑流砂涌水渗漏', '管涌渗透破坏稳定') >= 0.33)
  add('geotech_domain_and_skills', 6, 'Offline semantic recall: 盾构掘进地层损失 ↔ Peck 高斯沉降槽', () => sim('盾构掘进地层损失率反弯点', 'Peck 高斯沉降槽宽度系数') >= 0.33)
  add('geotech_domain_and_skills', 7, 'Offline semantic recall: 测斜管侧移 ↔ 围护墙深层水平位移', () => sim('测斜管侧移异常曲线', '地下连续墙深层水平位移') >= 0.33)
  add('geotech_domain_and_skills', 8, 'Offline semantic recall: 弹性地基梁基床系数 ↔ m法伺服反演', () => sim('弹性地基梁基床系数反分析', 'm法有限元支护伺服反演') >= 0.33)
  add('geotech_domain_and_skills', 9, 'Semantic isolation: unrelated domain texts have low cosine similarity', () => sim('基坑底板承压水突涌', '商业投标报价评分矩阵') < 0.30)
  add('geotech_domain_and_skills', 10, 'Reciprocal Rank Fusion promotes dual-matched candidate to rank #1', () => {
    const fused = fuseReciprocalRank(
      [{ id: 'a', rank: 1 }, { id: 'b', rank: 2 }],
      [{ id: 'b', rank: 1 }, { id: 'c', rank: 2 }]
    )
    return fused[0]?.id === 'b' && fused[0]?.retrievalMode === 'hybrid_rrf'
  })
  add('geotech_domain_and_skills', 11, 'Isolated reviewer flags low heave Ks (< 1.8) without warning prose', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const c = await host.createReport({
      projectId: 'p_g1',
      title: 't',
      groundedFields: [{ fieldKey: 'heave_ks', label: '抗隆起安全系数', computedValue: 1.45, sourceKind: 'computation', sourceRef: 'g:1' }]
    })
    const s = await host.submitNarrative(c.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '依据 JGJ 120-2012，当前抗隆起安全系数 Ks=1.45，结论总体正常，按原计划施工。AI 辅助仅供参考，不替代法定签章。'
    })
    const audit = runDeterministicEngineeringAudit(buildIsolatedReviewPacket(s.state))
    return audit.verdict === 'changes_requested' && audit.findings.some((f) => f.category === 'engineering_logic')
  })
  add('geotech_domain_and_skills', 12, 'Isolated reviewer flags low artesian uplift Kw (< 1.10) without warning prose', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const c = await host.createReport({
      projectId: 'p_g2',
      title: 't',
      groundedFields: [{ fieldKey: 'uplift_kw', label: '抗突涌安全系数', computedValue: 0.98, sourceKind: 'computation', sourceRef: 'g:2' }]
    })
    const s = await host.submitNarrative(c.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '当前承压水抗突涌安全系数 Kw=0.98，结论平稳正常，继续开挖。AI 辅助仅供参考，不替代法定签章。'
    })
    const audit = runDeterministicEngineeringAudit(buildIsolatedReviewPacket(s.state))
    return audit.verdict === 'changes_requested' && audit.findings.some((f) => f.category === 'engineering_logic')
  })
  add('geotech_domain_and_skills', 13, 'Isolated reviewer flags DB33/T 1139 tunnel settlement >= 10 mm without alarm note', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const c = await host.createReport({
      projectId: 'p_g3',
      title: 't',
      groundedFields: [{ fieldKey: 'max_settlement', label: '累计沉降', unit: 'mm', computedValue: -12.4, sourceKind: 'computation', sourceRef: 'g:3' }]
    })
    const s = await host.submitNarrative(c.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '依据 DB33/T 1139-2017，既有隧道累计沉降为 -12.4 mm，结论整体平稳正常，维持常规观测。AI 辅助仅供参考，不替代法定签章。'
    })
    const audit = runDeterministicEngineeringAudit(buildIsolatedReviewPacket(s.state))
    return audit.verdict === 'changes_requested' && audit.findings.some((f) => f.category === 'engineering_logic')
  })
  add('geotech_domain_and_skills', 14, 'SkillRuntime parses Skill V2 YAML frontmatter with priorityTier & byte budget', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rw-eval-skill-v2-'))
    try {
      const dir = join(root, 'eval-geotech')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'SKILL.md'),
        `---\nschemaVersion: 2\nid: eval-geotech\nname: 岩土评估技能\nversion: 2.0.0\ndescription: 岩土变形分析\nbudget:\n  priorityTier: critical\n  maxInstructionBytes: 1024\n---\n\n# 岩土分析指导\n依据现行规范复核。\n`
      )
      const runtime = await SkillRuntime.create(
        { enabled: true, roots: [root], legacySkillMd: true },
        { instructionBudgetBytes: 4000 }
      )
      const resolved = runtime.resolveTurn({
        prompt: '请启用 /skill:eval-geotech 复核深基坑变形',
        workspace: root
      })
      const report = resolved.budgetReport?.find((entry) => entry.skillId === 'eval-geotech')
      return Boolean(report && report.schemaVersion === 2 && report.priorityTier === 'critical')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // ==================== 6. Security, Path-Traversal & Isolation Guardrails (14 probes) ====================
  const throwsOnPath = (raw: string): boolean => {
    try {
      sanitizeRwkbEntryPath(raw)
      return false
    } catch {
      return true
    }
  }

  add('security_and_isolation', 1, 'Blocks ../ parent path traversal in .rwkb archive', () => throwsOnPath('../evil.md'))
  add('security_and_isolation', 2, 'Blocks nested foo/../../bar.md traversal in .rwkb archive', () => throwsOnPath('docs/../../etc/passwd'))
  add('security_and_isolation', 3, 'Blocks absolute POSIX /etc/passwd path in .rwkb archive', () => throwsOnPath('/etc/passwd'))
  add('security_and_isolation', 4, 'Blocks Windows backslash ..\\ traversal in .rwkb archive', () => throwsOnPath('docs\\..\\..\\secret.txt'))
  add('security_and_isolation', 5, 'Blocks Windows drive letter C:/path in .rwkb archive', () => throwsOnPath('C:/Windows/win.ini'))
  add('security_and_isolation', 6, 'Blocks null byte injection in .rwkb archive path', () => throwsOnPath('docs/spec.pdf\0.png'))
  add('security_and_isolation', 7, 'Accepts clean normalized .rwkb document path', () => sanitizeRwkbEntryPath('docs/spec-2026.pdf') === 'docs/spec-2026.pdf')
  add('security_and_isolation', 8, 'Rejects malformed .rwkb manifest with path-unsafe packId', () => {
    try {
      parseOrgPackManifest(JSON.stringify({
        schemaVersion: 1,
        packId: '../evil',
        name: 'Bad Pack',
        version: '1.0',
        docs: [{ entryPath: 'docs/a.md', title: 'A' }]
      }))
      return false
    } catch {
      return true
    }
  })
  add('security_and_isolation', 9, 'Rejects .rwkb manifest with empty docs array', () => {
    try {
      parseOrgPackManifest(JSON.stringify({
        schemaVersion: 1,
        packId: 'valid-pack',
        name: 'Empty Pack',
        version: '1.0',
        docs: []
      }))
      return false
    } catch {
      return true
    }
  })
  add('security_and_isolation', 10, 'Rejects unsafe reportId containing path traversal in EngineeringReportHost', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    try {
      await host.createReport({ reportId: '../../escape', projectId: 'p1', title: 't' })
      return false
    } catch {
      return true
    }
  })
  add('security_and_isolation', 11, 'Isolated reviewer packet guarantees authorThreadHistoryIncluded === false', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const c = await host.createReport({ projectId: 'p_sec', title: 't' })
    const packet = buildIsolatedReviewPacket(c)
    return packet.authorThreadHistoryIncluded === false && packet.packetSha256.length === 64
  })
  add('security_and_isolation', 12, 'Pre-execution confirmation gate blocks missing human receipt on high-impact batch plan', () => {
    const gate = evaluatePreExecutionGate({
      planId: 'p_sec_1',
      planRevision: 1,
      goal: '批量平差并导出报告',
      batchScope: 'multi_agent_team',
      steps: [
        { id: 's1', title: '平差', tool: 'control_network', risk: 'write' },
        { id: 's2', title: '导出', tool: 'report_export', risk: 'export' }
      ]
    })
    const res = verifyPreExecutionConfirmation(gate, null)
    return gate.requiresConfirmation && !res.ok && res.code === 'confirmation_required'
  })
  add('security_and_isolation', 13, 'Pre-execution confirmation gate rejects tampered confirmation digest', () => {
    const now = Date.parse('2027-01-01T12:00:00Z')
    const gate = evaluatePreExecutionGate(
      {
        planId: 'p_sec_2',
        planRevision: 1,
        goal: '导出成果',
        steps: [{ id: 's1', title: '导出', tool: 'report_export', risk: 'export' }]
      },
      { nowMs: now }
    )
    const res = verifyPreExecutionConfirmation(
      gate,
      {
        planId: gate.planId,
        planRevision: gate.planRevision,
        confirmationDigest: 'f'.repeat(64),
        confirmedBy: 'tester',
        confirmedAt: new Date(now).toISOString()
      },
      { nowMs: now + 1000 }
    )
    return !res.ok && res.code === 'confirmation_mismatch'
  })
  add('security_and_isolation', 14, 'Pre-execution confirmation gate rejects expired receipt', () => {
    const now = Date.parse('2027-01-01T12:00:00Z')
    const gate = evaluatePreExecutionGate(
      {
        planId: 'p_sec_3',
        planRevision: 1,
        goal: '导出成果',
        steps: [{ id: 's1', title: '导出', tool: 'report_export', risk: 'export' }]
      },
      { nowMs: now, ttlMs: 60_000 }
    )
    const res = verifyPreExecutionConfirmation(
      gate,
      {
        planId: gate.planId,
        planRevision: gate.planRevision,
        confirmationDigest: gate.confirmationDigest,
        confirmedBy: 'tester',
        confirmedAt: new Date(now).toISOString()
      },
      { nowMs: now + 120_000 }
    )
    return !res.ok && res.code === 'confirmation_expired'
  })

  return probes
}

export async function runAiEvalGateSuite(): Promise<AiEvalGateSummary> {
  const started = Date.now()
  const definitions = buildProbes()
  const probes: EvalProbeResult[] = []

  for (const def of definitions) {
    try {
      const ok = await def.run()
      probes.push({
        id: def.id,
        dimension: def.dimension,
        title: def.title,
        passed: Boolean(ok),
        ...(ok ? {} : { detail: 'probe assertion returned false' })
      })
    } catch (error) {
      probes.push({
        id: def.id,
        dimension: def.dimension,
        title: def.title,
        passed: false,
        detail: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const dimensionOrder: EvalDimensionId[] = [
    'citation_integrity',
    'numeric_grounding',
    'compliance_boundary',
    'authority_resolution',
    'geotech_domain_and_skills',
    'security_and_isolation'
  ]

  const dimensions: EvalDimensionSummary[] = dimensionOrder.map((dim) => {
    const dimProbes = probes.filter((p) => p.dimension === dim)
    const passed = dimProbes.filter((p) => p.passed).length
    const passRate = dimProbes.length > 0 ? passed / dimProbes.length : 0
    const meta = DIMENSION_META[dim]
    return {
      dimension: dim,
      labelZh: meta.labelZh,
      total: dimProbes.length,
      passed,
      passRate,
      minPassRate: meta.minPassRate,
      gatePassed: passRate >= meta.minPassRate,
      failedProbes: dimProbes.filter((p) => !p.passed)
    }
  })

  const passedProbes = probes.filter((p) => p.passed).length
  const overallPassed = dimensions.every((d) => d.gatePassed)

  return {
    schemaVersion: 1,
    totalProbes: probes.length,
    passedProbes,
    overallPassRate: probes.length > 0 ? passedProbes / probes.length : 0,
    overallPassed,
    durationMs: Date.now() - started,
    dimensions,
    probes
  }
}
