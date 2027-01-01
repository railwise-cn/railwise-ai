import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { InMemoryApprovalGate } from '../adapters/in-memory-approval-gate.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { InMemoryUserInputGate } from '../adapters/in-memory-user-input-gate.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import type { TurnItem } from '../contracts/items.js'
import {
  MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
  ReportReviewFindingV1,
  ReportReviewSummaryV1,
  type EngineeringReportStateV1,
  type GuardrailReportV1,
  type ReportFieldProvenanceV1,
  type ReportReviewFindingV1 as ReportReviewFinding,
  type ReportReviewSummaryV1 as ReportReviewSummary,
  type ReportReviewVerdictV1
} from '../contracts/engineering-report-host.js'
import {
  SURVEY_STANDARD_CLAUSES,
  extractStandardCodesFromText,
  normalizeStandardCode
} from '../engineering/survey-standards-catalog.js'
import { AgentLoop } from '../loop/agent-loop.js'
import { ContextCompactor } from '../loop/context-compactor.js'
import { InflightTracker } from '../loop/inflight-tracker.js'
import { modelCapabilitiesForModel } from '../loop/model-context-profile.js'
import { SteeringQueue } from '../loop/steering-queue.js'
import { RandomIdGenerator } from '../ports/id-generator.js'
import type { ModelClient } from '../ports/model-client.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { ThreadService } from '../services/thread-service.js'
import { TurnService } from '../services/turn-service.js'
import { UsageService } from '../services/usage-service.js'
import { evaluateNarrativeGuardrailsSync } from './narrative-guardrails.js'

export interface IsolatedReviewStandardExcerpt {
  code: string
  title: string
  section: string
  summary: string
  tolerances?: Record<string, number | string>
}

/**
 * Physically isolated input packet for the independent engineering reviewer ("编审分离").
 * Contains ONLY grounded data provenance, submitted narrative, deterministic guardrail output,
 * and active cited standard excerpts — NEVER any authoring thread history or author prompts.
 */
export interface IsolatedEngineeringReviewPacket {
  schemaVersion: 1
  reportId: string
  projectId: string
  title: string
  revision: number
  authorThreadHistoryIncluded: false
  groundedFields: ReportFieldProvenanceV1[]
  narrativeMarkdown: string
  guardrailReport: GuardrailReportV1
  openConflictCount: number
  citedStandardExcerpts: IsolatedReviewStandardExcerpt[]
  packetSha256: string
}

export interface RunIsolatedEngineeringReviewOptions {
  /** Optional LLM client for independent AI review in a physically isolated in-memory runtime. */
  modelClient?: ModelClient
  model?: string
  providerId?: string
  /** Set false to force offline deterministic independent audit without calling the LLM. */
  useLlm?: boolean
  signal?: AbortSignal
  nowIso?: () => string
}

const ISOLATED_ENGINEERING_REVIEW_SYSTEM_PROMPT = [
  'You are an independent engineering technical reviewer (独立复核工程师) operating under strict authoring-review separation (编审分离).',
  'You have ZERO access to the author conversation history. You must audit ONLY the provided grounded provenance manifest, submitted narrative, deterministic guardrail report, and active standard excerpts.',
  'Never invent numbers or standards. Never override failed deterministic guardrails.',
  'Return STRICT JSON ONLY with this exact shape:',
  '{',
  '  "verdict": "approved_with_disclaimer" | "changes_requested" | "blocked",',
  '  "summary": "concise Chinese technical review summary",',
  '  "findings": [',
  '    {',
  '      "severity": "critical" | "major" | "minor" | "info",',
  '      "category": "numerical" | "compliance" | "citation" | "completeness" | "engineering_logic",',
  '      "title": "short Chinese finding title",',
  '      "detail": "specific technical detail",',
  '      "suggestion": "actionable engineering revision suggestion",',
  '      "lineNumber": 1',
  '    }',
  '  ]',
  '}'
].join('\n')

const llmReviewPayloadSchema = z.object({
  verdict: z.enum(['approved_with_disclaimer', 'changes_requested', 'blocked']),
  summary: z.string().trim().min(1).max(2_000),
  findings: z
    .array(
      z.object({
        severity: z.enum(['critical', 'major', 'minor', 'info']),
        category: z.enum(['numerical', 'compliance', 'citation', 'completeness', 'engineering_logic']),
        title: z.string().trim().min(1).max(240),
        detail: z.string().trim().min(1).max(2_000),
        suggestion: z.string().trim().max(1_000).optional(),
        lineNumber: z.number().int().positive().optional()
      })
    )
    .max(50)
    .default([])
})

const ALARM_OR_EXCEEDANCE_WORDS = /预警|报警|超限|超出|不满足|风险|异常|加密监测|告警|停工|加固|处置|warning|alarm|exceed/iu
const DISCLAIMER_INDICATOR_WORDS = /不替代注册|不替代法定|仅供参考|AI\s*(?:工程)?辅助|人工复核|责任工程师复核/iu
const CONCLUSION_INDICATOR_WORDS = /结论|建议|措施|处置|综述|总结|评判|评价|趋势|受控/iu

export function buildIsolatedReviewPacket(
  state: EngineeringReportStateV1
): IsolatedEngineeringReviewPacket {
  const guardrailReport =
    state.lastGuardrailReport ??
    evaluateNarrativeGuardrailsSync({
      narrativeMarkdown: state.narrativeMarkdown,
      groundedFields: state.groundedFields,
      allowedStandardCodes: state.allowedStandardCodes
    }).report

  const citedCodes = new Set(
    extractStandardCodesFromText(state.narrativeMarkdown).map((c) => normalizeStandardCode(c))
  )
  for (const f of state.groundedFields) {
    if (f.standardCode) citedCodes.add(normalizeStandardCode(f.standardCode))
  }

  const citedStandardExcerpts: IsolatedReviewStandardExcerpt[] = []
  for (const clause of SURVEY_STANDARD_CLAUSES) {
    if (!citedCodes.has(normalizeStandardCode(clause.code))) continue
    citedStandardExcerpts.push({
      code: clause.code,
      title: clause.title,
      section: clause.section,
      summary: clause.summary,
      ...(clause.tolerances ? { tolerances: clause.tolerances } : {})
    })
    if (citedStandardExcerpts.length >= 16) break
  }

  const openConflictCount = state.conflicts.filter((c) => c.status === 'open').length
  const basePacket = {
    schemaVersion: 1 as const,
    reportId: state.reportId,
    projectId: state.projectId,
    title: state.title,
    revision: state.revision,
    authorThreadHistoryIncluded: false as const,
    groundedFields: state.groundedFields.map((f) => ({ ...f })),
    narrativeMarkdown: state.narrativeMarkdown,
    guardrailReport,
    openConflictCount,
    citedStandardExcerpts
  }

  const packetSha256 = createHash('sha256')
    .update(JSON.stringify(basePacket))
    .digest('hex')

  return {
    ...basePacket,
    packetSha256
  }
}

export function runDeterministicEngineeringAudit(
  packet: IsolatedEngineeringReviewPacket,
  nowIso = new Date().toISOString()
): ReportReviewSummary {
  const findings: ReportReviewFinding[] = []
  let seq = 0
  const nextId = (prefix: string): string => `${prefix}_${++seq}`

  // 1. Deterministic guardrail & open conflict hard gate
  if (!packet.guardrailReport.passed || packet.guardrailReport.blockingCount > 0) {
    findings.push({
      id: nextId('rev'),
      severity: 'critical',
      category: 'compliance',
      title: `存在 ${packet.guardrailReport.blockingCount} 项未清零的 4 层硬护栏阻断告警`,
      detail: packet.guardrailReport.violations
        .slice(0, 4)
        .map((v) => `[${v.kind}] ${v.message}`)
        .join('；'),
      suggestion: '必须先逐项修正数值溯源、规范引用、合规承诺或待填占位，重新通过护栏后再提审。'
    })
  }

  if (packet.openConflictCount > 0) {
    findings.push({
      id: nextId('rev'),
      severity: 'critical',
      category: 'numerical',
      title: `仍有 ${packet.openConflictCount} 项数值冲突未完成裁决`,
      detail: '草稿叙述中的工程数值与确定性计算台账存在分歧且尚未由工程师确认取舍。',
      suggestion: '请在冲突裁决面板采纳计算值或填写人工复测修订依据。'
    })
  }

  // 2. Engineering logic cross-check: safety factor / settlement exceedance must not claim normal compliance
  for (const field of packet.groundedFields) {
    const lowerKey = `${field.fieldKey} ${field.label}`.toLowerCase()
    const isHeave = /heave|抗隆起|ks\b/.test(lowerKey)
    const isUplift = /uplift|抗突涌|kw\b/.test(lowerKey)
    const isSlope = /slope|边坡|fs\b/.test(lowerKey)
    const isSettlement = /settlement|沉降/.test(lowerKey) && field.unit?.toLowerCase() === 'mm'

    if (isHeave && field.computedValue < 1.8 && !ALARM_OR_EXCEEDANCE_WORDS.test(packet.narrativeMarkdown)) {
      findings.push({
        id: nextId('rev'),
        severity: 'major',
        category: 'engineering_logic',
        title: `抗隆起安全系数偏低（${field.computedValue} < 1.8）但正文未给出风险/预警提示`,
        detail: `溯源字段「${field.label}」计算值为 ${field.computedValue}，低于一级基坑常规抗隆起安全系数 1.8（JGJ 120），但报告正文未见预警或处置建议。`,
        suggestion: '请结合基坑安全等级核对限值要求，并在结论中补充预警说明与加固/加密监测建议。'
      })
    }
    if (isUplift && field.computedValue < 1.1 && !ALARM_OR_EXCEEDANCE_WORDS.test(packet.narrativeMarkdown)) {
      findings.push({
        id: nextId('rev'),
        severity: 'major',
        category: 'engineering_logic',
        title: `承压水抗突涌安全系数偏低（${field.computedValue} < 1.10）但正文未警示`,
        detail: `溯源字段「${field.label}」计算值为 ${field.computedValue}，低于 1.10 控制底线，存在承压水顶托突涌风险。`,
        suggestion: '请明确写入承压水降压/泄压措施及加密水位与坑底回弹监测要求。'
      })
    }
    if (isSlope && field.computedValue < 1.25 && !ALARM_OR_EXCEEDANCE_WORDS.test(packet.narrativeMarkdown)) {
      findings.push({
        id: nextId('rev'),
        severity: 'major',
        category: 'engineering_logic',
        title: `边坡稳定安全系数偏低（${field.computedValue} < 1.25）但正文未警示`,
        detail: `溯源字段「${field.label}」计算值为 ${field.computedValue}，建议核查边坡工况与支护方案。`,
        suggestion: '请核对 GB 50330 边坡等级要求并在结论中明确风险等级与处置建议。'
      })
    }
    if (
      isSettlement &&
      Math.abs(field.computedValue) >= 10 &&
      packet.citedStandardExcerpts.some((s) => s.code.startsWith('DB33/T 1139')) &&
      !ALARM_OR_EXCEEDANCE_WORDS.test(packet.narrativeMarkdown)
    ) {
      findings.push({
        id: nextId('rev'),
        severity: 'major',
        category: 'engineering_logic',
        title: `累计沉降达 ${field.computedValue} mm 且引用 DB33/T 1139，正文缺少超限/预警说明`,
        detail: '既有地铁隧道累计沉降一般控制值为 10 mm，当前数值已达到或超过阈值，但正文未见报警/处置表述。',
        suggestion: '请核对设计控制指标并在报告结论中注明预警级别及现场处置措施。'
      })
    }
  }

  // 3. Structural completeness & disclaimer audit
  if (packet.narrativeMarkdown.trim().length < 40) {
    findings.push({
      id: nextId('rev'),
      severity: 'major',
      category: 'completeness',
      title: '报告叙述正文过短，缺少完整工程工况与结论说明',
      detail: `当前正文仅 ${packet.narrativeMarkdown.trim().length} 字，不足以支撑工程复核。`,
      suggestion: '请补充监测依据、核心变形数据分析、趋势评判与现场建议。'
    })
  } else if (!CONCLUSION_INDICATOR_WORDS.test(packet.narrativeMarkdown)) {
    findings.push({
      id: nextId('rev'),
      severity: 'minor',
      category: 'completeness',
      title: '建议补充明确的工程状态评价结论与后续监测建议',
      detail: '独立复核未在正文中识别到「结论/建议/趋势/措施」等收束段落。',
      suggestion: '建议在文末增加工况受控状态评判及下一周期监测频次建议。'
    })
  }

  if (!DISCLAIMER_INDICATOR_WORDS.test(packet.narrativeMarkdown)) {
    findings.push({
      id: nextId('rev'),
      severity: 'minor',
      category: 'compliance',
      title: '建议在正文末尾显式附注 AI 工程辅助免责声明',
      detail: '正文暂未包含「AI 辅助分析不替代注册工程师/法定签章」边界说明，宿主已在成果元数据中强制附加该声明。',
      suggestion: `建议在文末注明：${MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH}`
    })
  }

  const hasCritical = findings.some((f) => f.severity === 'critical')
  const hasMajor = findings.some((f) => f.severity === 'major')
  const verdict: ReportReviewVerdictV1 = hasCritical
    ? 'blocked'
    : hasMajor
      ? 'changes_requested'
      : 'approved_with_disclaimer'

  const summary =
    verdict === 'approved_with_disclaimer'
      ? `独立复核通过（物理隔离上下文 SHA-256: ${packet.packetSha256.slice(0, 10)}）：${packet.groundedFields.length} 项溯源字段与规范引用逻辑一致，${findings.length > 0 ? `附 ${findings.length} 项改进建议。` : '未发现阻断性或重大工程缺陷。'}`
      : verdict === 'changes_requested'
        ? `独立复核建议修订（物理隔离上下文）：发现 ${findings.filter((f) => f.severity === 'major').length} 项重大工程逻辑/完整性问题，请修订后复审。`
        : `独立复核拦截（物理隔离上下文）：存在 ${findings.filter((f) => f.severity === 'critical').length} 项阻断性缺陷，禁止进入定稿阶段。`

  return ReportReviewSummaryV1.parse({
    reviewId: `rev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    reviewerMode: 'deterministic_audit',
    isolatedContextVerified: true,
    verdict,
    summary,
    disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
    findings,
    reviewedAt: nowIso
  })
}

function parseIsolatedLlmReviewJson(rawText: string): z.infer<typeof llmReviewPayloadSchema> | null {
  const trimmed = rawText.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced?.[1] ?? trimmed).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1))
    const checked = llmReviewPayloadSchema.safeParse(parsed)
    return checked.success ? checked.data : null
  } catch {
    return null
  }
}

async function runIsolatedLlmTurn(
  packet: IsolatedEngineeringReviewPacket,
  options: {
    modelClient: ModelClient
    model: string
    providerId?: string
    signal?: AbortSignal
    nowIso: () => string
  }
): Promise<string> {
  const eventBus = new InMemoryEventBus()
  const sessionStore = new InMemorySessionStore()
  const threadStore = new InMemoryThreadStore()
  const usage = new UsageService()
  const ids = new RandomIdGenerator()
  const inflight = new InflightTracker()
  const steering = new SteeringQueue()
  const compactor = new ContextCompactor({})
  const events = new RuntimeEventRecorder({
    eventBus,
    sessionStore,
    allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
    nowIso: options.nowIso
  })
  const turns = new TurnService({
    threadStore,
    sessionStore,
    events,
    inflight,
    steering,
    compactor,
    ids,
    nowIso: options.nowIso
  })
  const threads = new ThreadService({
    threadStore,
    sessionStore,
    events,
    ids,
    nowIso: options.nowIso
  })

  // Zero-tool, physically isolated single-purpose reviewer loop
  const loop = new AgentLoop({
    threadStore,
    sessionStore,
    approvalGate: new InMemoryApprovalGate(),
    userInputGate: new InMemoryUserInputGate(),
    model: options.modelClient,
    toolHost: new LocalToolHost({ tools: [], readTracker: false }),
    usage,
    events,
    turns,
    inflight,
    steering,
    compactor,
    prefix: createImmutablePrefix({
      systemPrompt: ISOLATED_ENGINEERING_REVIEW_SYSTEM_PROMPT,
      pinnedConstraints: [
        'system: isolated engineering review context — zero author conversation history',
        'system: output strict JSON only; never claim licensed or statutory sign-off'
      ]
    }),
    ids,
    nowIso: options.nowIso,
    modelCapabilities: (model) => modelCapabilitiesForModel(model)
  })

  const isolatedThread = await threads.create({
    title: `Isolated Engineering Review · ${packet.reportId}`,
    workspace: '~',
    model: options.model,
    mode: 'agent',
    approvalPolicy: 'auto'
  })

  const userPrompt = [
    '请对以下物理隔离的工程报告核查数据包执行独立复核（编审分离），仅依据数据包内的溯源字段、正文、护栏结果与现行规范条文输出严格 JSON：',
    '```json',
    JSON.stringify(packet, null, 2),
    '```'
  ].join('\n')

  const started = await turns.startTurn({
    threadId: isolatedThread.id,
    request: {
      prompt: userPrompt,
      model: options.model,
      providerId: options.providerId,
      mode: 'agent'
    }
  })

  const abortIsolated = (): void => {
    void turns.interruptTurn({ threadId: isolatedThread.id, turnId: started.turnId }).catch(() => undefined)
  }
  if (options.signal?.aborted) abortIsolated()
  else options.signal?.addEventListener('abort', abortIsolated, { once: true })

  try {
    const status = await loop.runTurn(isolatedThread.id, started.turnId)
    const items = await sessionStore.loadItems(isolatedThread.id)
    const text = items
      .filter(
        (item): item is Extract<TurnItem, { kind: 'assistant_text' }> =>
          item.turnId === started.turnId && item.kind === 'assistant_text' && item.text.trim().length > 0
      )
      .map((item) => item.text.trim())
      .join('\n\n')
    if (status !== 'completed') {
      throw new Error(text || `isolated engineering reviewer ${status}`)
    }
    return text
  } finally {
    options.signal?.removeEventListener('abort', abortIsolated)
  }
}

function strictestVerdict(
  a: ReportReviewVerdictV1,
  b: ReportReviewVerdictV1
): ReportReviewVerdictV1 {
  const rank: Record<ReportReviewVerdictV1, number> = {
    approved_with_disclaimer: 0,
    changes_requested: 1,
    blocked: 2
  }
  return rank[a] >= rank[b] ? a : b
}

/**
 * Execute an independent engineering review ("编审分离"):
 * 1. Constructs a physically isolated review packet (zero authoring thread history).
 * 2. Runs the deterministic engineering audit as an immutable safety floor.
 * 3. When a ModelClient is available and `useLlm !== false`, invokes an isolated
 *    in-memory reviewer turn and merges findings while NEVER letting the LLM weaken
 *    a deterministic `blocked` or `changes_requested` verdict.
 */
export async function runIsolatedEngineeringReview(
  state: EngineeringReportStateV1,
  options: RunIsolatedEngineeringReviewOptions = {}
): Promise<{ packet: IsolatedEngineeringReviewPacket; review: ReportReviewSummary }> {
  const nowIso = options.nowIso ?? (() => new Date().toISOString())
  const packet = buildIsolatedReviewPacket(state)
  const deterministic = runDeterministicEngineeringAudit(packet, nowIso())

  if (!options.modelClient || options.useLlm === false) {
    return { packet, review: deterministic }
  }

  try {
    const rawLlmText = await runIsolatedLlmTurn(packet, {
      modelClient: options.modelClient,
      model: options.model ?? 'default',
      providerId: options.providerId,
      signal: options.signal,
      nowIso
    })
    const parsed = parseIsolatedLlmReviewJson(rawLlmText)
    if (!parsed) {
      return { packet, review: deterministic }
    }

    const llmFindings: ReportReviewFinding[] = parsed.findings.map((f, idx) =>
      ReportReviewFindingV1.parse({
        id: `ai_rev_${idx + 1}`,
        severity: f.severity,
        category: f.category,
        title: f.title,
        detail: f.detail,
        ...(f.suggestion ? { suggestion: f.suggestion } : {}),
        ...(f.lineNumber ? { lineNumber: f.lineNumber } : {})
      })
    )

    const mergedFindings = [...deterministic.findings, ...llmFindings]
    const finalVerdict = strictestVerdict(deterministic.verdict, parsed.verdict)

    const review = ReportReviewSummaryV1.parse({
      reviewId: `rev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      reviewerMode: 'isolated_ai',
      isolatedContextVerified: true,
      verdict: finalVerdict,
      summary: parsed.summary,
      disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
      findings: mergedFindings,
      reviewedAt: nowIso()
    })
    return { packet, review }
  } catch {
    // Graceful degradation to deterministic isolated audit on model/network failure
    return { packet, review: deterministic }
  }
}
