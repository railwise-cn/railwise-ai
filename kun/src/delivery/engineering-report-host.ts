import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import {
  CreateEngineeringReportRequestV1,
  EngineeringReportStateV1,
  MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
  ReportFieldProvenanceV1,
  ReportReviewSummaryV1,
  ResolveReportConflictRequestV1,
  SubmitNarrativeRequestV1,
  type GuardrailReportV1,
  type ReportConflictRecordV1,
  type ReportReviewSummaryV1 as ReportReviewSummary
} from '../contracts/engineering-report-host.js'
import { evaluateNarrativeGuardrails } from './narrative-guardrails.js'
import {
  runIsolatedEngineeringReview,
  type IsolatedEngineeringReviewPacket,
  type RunIsolatedEngineeringReviewOptions
} from './isolated-engineering-reviewer.js'

export class EngineeringReportHostError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'revision_conflict'
      | 'invalid_transition'
      | 'validation_error',
    message: string
  ) {
    super(message)
    this.name = 'EngineeringReportHostError'
  }
}

export interface EngineeringReportHostOptions {
  /** Directory storing atomic per-report JSON files. Ignored when `inMemory` is true. */
  storageDir?: string
  inMemory?: boolean
  nowIso?: () => string
}

export interface SubmitNarrativeResult {
  accepted: boolean
  state: EngineeringReportStateV1
  guardrailReport: GuardrailReportV1
  openConflicts: ReportConflictRecordV1[]
}

const SAFE_REPORT_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/

export function defaultEngineeringReportHostDir(workspaceRoot: string): string {
  return resolve(workspaceRoot, '.workwise', 'engineering-reports')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function patchDraftedValueInNarrative(
  narrative: string,
  conflict: ReportConflictRecordV1
): string {
  const replacement = conflict.unit
    ? conflict.draftedMatchedText.replace(
        /[+-]?\d+(?:\.\d+)?/,
        String(conflict.computedValue)
      )
    : conflict.draftedMatchedText.replace(
        /[+-]?\d+(?:\.\d+)?(?=\s*$)/,
        String(conflict.computedValue)
      )
  if (!conflict.lineNumber) {
    return narrative.replace(conflict.draftedMatchedText, replacement)
  }
  const lines = narrative.split(/\r?\n/)
  const idx = conflict.lineNumber - 1
  if (idx >= 0 && idx < lines.length && lines[idx]!.includes(conflict.draftedMatchedText)) {
    lines[idx] = lines[idx]!.replace(conflict.draftedMatchedText, replacement)
    return lines.join('\n')
  }
  return narrative.replace(new RegExp(escapeRegExp(conflict.draftedMatchedText)), replacement)
}

/**
 * Deterministic host state machine for engineering reports:
 *   draft -> conflict_pending (when grounded numeric discrepancies exist)
 *   draft | conflict_pending -> guarded (0 blocking guardrails & 0 open conflicts)
 *   guarded -> review_pending -> reviewed -> finalized
 *
 * Uses strict optimistic concurrency (`expectedRevision`) and atomic disk persistence.
 */
export class EngineeringReportHost {
  private readonly reports = new Map<string, EngineeringReportStateV1>()
  private readonly storageDir: string | null
  private readonly nowIso: () => string

  constructor(options: EngineeringReportHostOptions = {}) {
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    if (options.inMemory || !options.storageDir) {
      this.storageDir = null
    } else {
      this.storageDir = resolve(options.storageDir)
      mkdirSync(this.storageDir, { recursive: true })
      this.loadAllFromDisk()
    }
  }

  private loadAllFromDisk(): void {
    if (!this.storageDir || !existsSync(this.storageDir)) return
    for (const file of readdirSync(this.storageDir)) {
      if (!file.endsWith('.json')) continue
      try {
        const raw = readFileSync(join(this.storageDir, file), 'utf8')
        const parsed = EngineeringReportStateV1.parse(JSON.parse(raw))
        this.reports.set(parsed.reportId, parsed)
      } catch {
        // Ignore malformed/unrelated files inside directory
      }
    }
  }

  private async persist(state: EngineeringReportStateV1): Promise<void> {
    this.reports.set(state.reportId, state)
    if (!this.storageDir) return
    const filePath = join(this.storageDir, `${state.reportId}.json`)
    await atomicWriteFile(filePath, JSON.stringify(state, null, 2))
  }

  private requireReport(reportId: string): EngineeringReportStateV1 {
    const report = this.reports.get(reportId)
    if (!report) {
      throw new EngineeringReportHostError('not_found', `工程报告宿主不存在：${reportId}`)
    }
    return report
  }

  private assertRevision(report: EngineeringReportStateV1, expectedRevision: number): void {
    if (report.revision !== expectedRevision) {
      throw new EngineeringReportHostError(
        'revision_conflict',
        `报告版本冲突：期望修订号 ${expectedRevision}，当前实际为 ${report.revision}，请刷新后重试。`
      )
    }
  }

  listReports(projectId?: string): EngineeringReportStateV1[] {
    const all = [...this.reports.values()]
    const filtered = projectId ? all.filter((r) => r.projectId === projectId) : all
    return filtered.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }

  getReport(reportId: string): EngineeringReportStateV1 | null {
    return this.reports.get(reportId) ?? null
  }

  async createReport(rawInput: unknown): Promise<EngineeringReportStateV1> {
    const input = CreateEngineeringReportRequestV1.parse(rawInput)
    const reportId = input.reportId ?? `rep_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    if (!SAFE_REPORT_ID_PATTERN.test(reportId)) {
      throw new EngineeringReportHostError('validation_error', `非法的报告 ID：${reportId}`)
    }
    if (this.reports.has(reportId)) {
      throw new EngineeringReportHostError('validation_error', `报告 ID 已存在：${reportId}`)
    }
    const now = this.nowIso()
    const actor = input.actor ?? 'engineer'
    const groundedFields = input.groundedFields.map((field) => ({
      ...field,
      updatedAt: field.updatedAt ?? now
    }))
    const state = EngineeringReportStateV1.parse({
      schemaVersion: 1,
      reportId,
      projectId: input.projectId,
      title: input.title,
      revision: 1,
      status: 'draft',
      groundedFields,
      allowedStandardCodes: input.allowedStandardCodes ?? [],
      narrativeMarkdown: input.narrativeMarkdown ?? '',
      lastGuardrailReport: null,
      conflicts: [],
      reviewSummary: null,
      disclaimerText: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
      history: [
        {
          revision: 1,
          action: 'created',
          status: 'draft',
          actor,
          note: `初始化确定性工程报告宿主（已登记 ${groundedFields.length} 项溯源字段）`,
          timestamp: now
        }
      ],
      createdAt: now,
      updatedAt: now
    })
    await this.persist(state)
    return state
  }

  async updateGroundedFields(
    reportId: string,
    input: {
      expectedRevision: number
      groundedFields: unknown[]
      allowedStandardCodes?: string[]
      actor?: string
    }
  ): Promise<EngineeringReportStateV1> {
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status === 'finalized') {
      throw new EngineeringReportHostError('invalid_transition', '已封版定稿的报告不可修改溯源计算字段。')
    }
    const now = this.nowIso()
    const parsedFields = input.groundedFields.map((f) =>
      ReportFieldProvenanceV1.parse({
        ...(typeof f === 'object' && f ? f : {}),
        updatedAt: now
      })
    )
    const nextRevision = current.revision + 1
    const nextStatus = current.status === 'draft' ? 'draft' : 'draft'
    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: nextStatus,
      groundedFields: parsedFields,
      ...(input.allowedStandardCodes ? { allowedStandardCodes: input.allowedStandardCodes } : {}),
      reviewSummary: null,
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: 'grounded_fields_updated',
          status: nextStatus,
          actor: input.actor ?? 'system',
          note: `更新 ${parsedFields.length} 项确定性溯源字段，需重新提交叙述校验`,
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return next
  }

  async submitNarrative(
    reportId: string,
    rawInput: unknown
  ): Promise<SubmitNarrativeResult> {
    const input = SubmitNarrativeRequestV1.parse(rawInput)
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status === 'finalized') {
      throw new EngineeringReportHostError('invalid_transition', '报告已定稿，不可覆写正文叙述。')
    }

    const now = this.nowIso()
    const actor = input.actor ?? 'agent'
    const evaluation = await evaluateNarrativeGuardrails({
      narrativeMarkdown: input.narrativeMarkdown,
      groundedFields: current.groundedFields,
      allowedStandardCodes: current.allowedStandardCodes,
      nowIso: now,
      checkPublicKb: input.checkPublicKb === true
    })

    const conflicts: ReportConflictRecordV1[] = evaluation.conflictCandidates.map((cand, index) => ({
      id: `cnf_${current.revision + 1}_${index + 1}`,
      fieldKey: cand.fieldKey,
      label: cand.label,
      ...(cand.unit ? { unit: cand.unit } : {}),
      computedValue: cand.computedValue,
      computedSourceRef: cand.computedSourceRef,
      draftedValue: cand.draftedValue,
      draftedMatchedText: cand.draftedMatchedText,
      draftedExcerpt: cand.draftedExcerpt,
      lineNumber: cand.lineNumber,
      status: 'open'
    }))

    const nextRevision = current.revision + 1
    let nextStatus: EngineeringReportStateV1['status']
    let accepted = false
    if (conflicts.length > 0) {
      nextStatus = 'conflict_pending'
    } else if (!evaluation.report.passed) {
      nextStatus = 'draft'
    } else {
      accepted = true
      nextStatus = input.requestReview ? 'review_pending' : 'guarded'
    }

    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: nextStatus,
      narrativeMarkdown: input.narrativeMarkdown,
      lastGuardrailReport: evaluation.report,
      conflicts,
      reviewSummary: null,
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: 'submit_narrative',
          status: nextStatus,
          actor,
          note: accepted
            ? '4 层硬护栏全部通过'
            : `拦截 ${evaluation.report.blockingCount} 项硬护栏告警，其中 ${conflicts.length} 项数值冲突待裁决`,
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return {
      accepted,
      state: next,
      guardrailReport: evaluation.report,
      openConflicts: conflicts
    }
  }

  async resolveConflict(
    reportId: string,
    rawInput: unknown
  ): Promise<EngineeringReportStateV1> {
    const input = ResolveReportConflictRequestV1.parse(rawInput)
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status === 'finalized') {
      throw new EngineeringReportHostError('invalid_transition', '已定稿报告不可再变更冲突裁决。')
    }
    const target = current.conflicts.find((c) => c.id === input.conflictId)
    if (!target) {
      throw new EngineeringReportHostError('not_found', `未找到冲突记录：${input.conflictId}`)
    }
    if (target.status !== 'open') {
      throw new EngineeringReportHostError('invalid_transition', `冲突 ${input.conflictId} 已裁决，不可重复操作。`)
    }
    if (input.choice === 'drafted' && (!input.resolutionNote || input.resolutionNote.trim().length < 4)) {
      throw new EngineeringReportHostError(
        'validation_error',
        '保留草稿数值必须填写至少 4 字的人工工程复核说明（resolutionNote）。'
      )
    }

    const now = this.nowIso()
    const actor = input.actor ?? 'engineer'
    const updatedConflicts: ReportConflictRecordV1[] = current.conflicts.map((conflict) =>
      conflict.id === target.id
        ? {
            ...conflict,
            status: input.choice === 'computed' ? 'resolved_computed' : 'resolved_drafted',
            resolvedBy: actor,
            resolutionNote:
              input.resolutionNote?.trim() ||
              `采纳确定性计算值 ${conflict.computedValue}${conflict.unit ? ` ${conflict.unit}` : ''}`,
            resolvedAt: now
          }
        : conflict
    )

    let nextNarrative = current.narrativeMarkdown
    if (input.choice === 'computed' && input.applyToNarrative !== false) {
      nextNarrative = patchDraftedValueInNarrative(current.narrativeMarkdown, target)
    }

    // Explicitly accepted drafted overrides enter allowedNumbers for re-check
    const acceptedDraftNumbers = updatedConflicts
      .filter((c) => c.status === 'resolved_drafted')
      .map((c) => c.draftedValue)
    const reEval = await evaluateNarrativeGuardrails({
      narrativeMarkdown: nextNarrative,
      groundedFields: current.groundedFields.map((field) => {
        const draftedOverride = updatedConflicts.find(
          (c) => c.fieldKey === field.fieldKey && c.status === 'resolved_drafted'
        )
        return draftedOverride
          ? { ...field, computedValue: draftedOverride.draftedValue, sourceKind: 'user', sourceRef: `人工裁决(${actor}): ${draftedOverride.resolutionNote ?? ''}` }
          : field
      }),
      allowedNumbers: acceptedDraftNumbers,
      allowedStandardCodes: current.allowedStandardCodes,
      nowIso: now
    })

    const remainingOpen = updatedConflicts.filter((c) => c.status === 'open')
    const nextStatus: EngineeringReportStateV1['status'] =
      remainingOpen.length > 0
        ? 'conflict_pending'
        : reEval.report.passed
          ? 'guarded'
          : 'draft'

    const nextRevision = current.revision + 1
    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: nextStatus,
      narrativeMarkdown: nextNarrative,
      lastGuardrailReport: reEval.report,
      conflicts: updatedConflicts,
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: `resolve_conflict:${input.choice}`,
          status: nextStatus,
          actor,
          note: `${target.label} 裁决为${input.choice === 'computed' ? '计算值' : '人工修订草稿值'}`,
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return next
  }

  async requestReview(
    reportId: string,
    input: { expectedRevision: number; actor?: string }
  ): Promise<EngineeringReportStateV1> {
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status !== 'guarded' && current.status !== 'reviewed') {
      throw new EngineeringReportHostError(
        'invalid_transition',
        `当前状态为 ${current.status}，必须先通过 4 层硬护栏且无未决冲突（guarded）才可提交独立复核。`
      )
    }
    const now = this.nowIso()
    const nextRevision = current.revision + 1
    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: 'review_pending',
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: 'request_review',
          status: 'review_pending',
          actor: input.actor ?? 'engineer',
          note: '进入独立复核阶段（编审分离）',
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return next
  }

  async recordReview(
    reportId: string,
    input: {
      expectedRevision: number
      review: ReportReviewSummary
      actor?: string
    }
  ): Promise<EngineeringReportStateV1> {
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status !== 'review_pending' && current.status !== 'guarded') {
      throw new EngineeringReportHostError(
        'invalid_transition',
        `当前状态为 ${current.status}，无法写入独立复核结论。`
      )
    }
    const parsedReview = ReportReviewSummaryV1.parse(input.review)
    const now = this.nowIso()
    const nextRevision = current.revision + 1
    const nextStatus: EngineeringReportStateV1['status'] =
      parsedReview.verdict === 'blocked' ? 'draft' : 'reviewed'
    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: nextStatus,
      reviewSummary: parsedReview,
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: `review_recorded:${parsedReview.verdict}`,
          status: nextStatus,
          actor: input.actor ?? parsedReview.reviewerMode,
          note: parsedReview.summary.slice(0, 180),
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return next
  }

  /**
   * Run physically isolated independent review ("编审分离") directly on a guarded or review_pending report.
   * Automatically advances guarded -> review_pending -> reviewed (or draft if blocked).
   */
  async runIsolatedReview(
    reportId: string,
    input: {
      expectedRevision: number
      actor?: string
    } & RunIsolatedEngineeringReviewOptions
  ): Promise<{ state: EngineeringReportStateV1; packet: IsolatedEngineeringReviewPacket; review: ReportReviewSummary }> {
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (current.status === 'finalized') {
      throw new EngineeringReportHostError('invalid_transition', '已定稿报告无需重复复核。')
    }
    if (current.conflicts.some((c) => c.status === 'open')) {
      throw new EngineeringReportHostError('invalid_transition', '存在未裁决数值冲突，请先裁决后再发起独立复核。')
    }
    let working = current
    if (working.status === 'guarded') {
      working = await this.requestReview(reportId, {
        expectedRevision: working.revision,
        actor: input.actor ?? 'engineer'
      })
    } else if (working.status !== 'review_pending') {
      throw new EngineeringReportHostError(
        'invalid_transition',
        `当前状态为 ${working.status}，必须先通过 4 层硬护栏（guarded）后才可发起独立复核。`
      )
    }

    const { packet, review } = await runIsolatedEngineeringReview(working, {
      modelClient: input.modelClient,
      model: input.model,
      providerId: input.providerId,
      useLlm: input.useLlm,
      signal: input.signal,
      nowIso: this.nowIso
    })
    const updated = await this.recordReview(reportId, {
      expectedRevision: working.revision,
      review,
      actor: input.actor ?? review.reviewerMode
    })
    return { state: updated, packet, review }
  }

  async finalizeReport(
    reportId: string,
    input: {
      expectedRevision: number
      confirmedByHuman: boolean
      actor?: string
      allowWithoutReview?: boolean
    }
  ): Promise<EngineeringReportStateV1> {
    const current = this.requireReport(reportId)
    this.assertRevision(current, input.expectedRevision)
    if (!input.confirmedByHuman) {
      throw new EngineeringReportHostError(
        'validation_error',
        '工程报告最终定稿必须由责任人显式确认（confirmedByHuman: true）。'
      )
    }
    if (current.conflicts.some((c) => c.status === 'open')) {
      throw new EngineeringReportHostError('invalid_transition', '存在未裁决的数值冲突，禁止定稿。')
    }
    if (!current.lastGuardrailReport?.passed) {
      throw new EngineeringReportHostError('invalid_transition', '4 层硬护栏未通过，禁止定稿。')
    }
    if (current.status !== 'reviewed' && !(input.allowWithoutReview && current.status === 'guarded')) {
      throw new EngineeringReportHostError(
        'invalid_transition',
        `当前状态为 ${current.status}，必须完成独立复核（reviewed）后方可定稿。`
      )
    }
    const now = this.nowIso()
    const nextRevision = current.revision + 1
    const next = EngineeringReportStateV1.parse({
      ...current,
      revision: nextRevision,
      status: 'finalized',
      history: [
        ...current.history,
        {
          revision: nextRevision,
          action: 'finalized',
          status: 'finalized',
          actor: input.actor ?? 'engineer',
          note: '责任人确认定稿（含 AI 工程辅助免责声明）',
          timestamp: now
        }
      ],
      updatedAt: now
    })
    await this.persist(next)
    return next
  }
}
