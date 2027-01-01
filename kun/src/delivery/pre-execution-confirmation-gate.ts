import { createHash } from 'node:crypto'
import { z } from 'zod'

export const PreExecutionStepDescriptorV1 = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  tool: z.string().min(1),
  risk: z.enum(['read', 'write', 'export', 'external', 'destructive']),
  reversibility: z.enum(['reversible', 'partially_reversible', 'irreversible']).optional(),
  expectedOutputs: z.array(z.string()).optional()
}).strict()
export type PreExecutionStepDescriptorV1 = z.infer<typeof PreExecutionStepDescriptorV1>

export const PreExecutionGateRequestV1 = z.object({
  planId: z.string().min(1),
  planRevision: z.number().int().positive(),
  goal: z.string().min(1),
  steps: z.array(PreExecutionStepDescriptorV1).min(1).max(64),
  batchScope: z.enum(['single_agent', 'multi_agent_team', 'batch_pipeline']).default('single_agent')
}).strict()
export type PreExecutionGateRequestV1 = z.infer<typeof PreExecutionGateRequestV1>

export const PreExecutionGateEvaluationV1 = z.object({
  schemaVersion: z.literal(1),
  planId: z.string().min(1),
  planRevision: z.number().int().positive(),
  impactLevel: z.enum(['low', 'elevated', 'high']),
  requiresConfirmation: z.boolean(),
  confirmationDigest: z.string().min(16),
  totalSteps: z.number().int().positive(),
  readOnlyStepCount: z.number().int().nonnegative(),
  writeStepCount: z.number().int().nonnegative(),
  exportStepCount: z.number().int().nonnegative(),
  externalOrDestructiveStepCount: z.number().int().nonnegative(),
  highImpactSteps: z.array(PreExecutionStepDescriptorV1),
  reasons: z.array(z.string()),
  disclaimer: z.string().min(1),
  expiresAt: z.string().min(1)
}).strict()
export type PreExecutionGateEvaluationV1 = z.infer<typeof PreExecutionGateEvaluationV1>

export const PreExecutionConfirmationReceiptV1 = z.object({
  planId: z.string().min(1),
  planRevision: z.number().int().positive(),
  confirmationDigest: z.string().min(16),
  confirmedBy: z.string().trim().min(1).max(120),
  confirmedAt: z.string().min(1)
}).strict()
export type PreExecutionConfirmationReceiptV1 = z.infer<typeof PreExecutionConfirmationReceiptV1>

const GATE_DISCLAIMER_ZH =
  '高影响批量/多代理工程执行将写入或导出成果文件；AI 执行结果仍须由责任工程师核验，不替代法定签章。'

export function computePreExecutionDigest(input: {
  planId: string
  planRevision: number
  steps: readonly PreExecutionStepDescriptorV1[]
  batchScope: string
}): string {
  const payload = {
    planId: input.planId,
    planRevision: input.planRevision,
    batchScope: input.batchScope,
    steps: input.steps.map((s) => ({
      id: s.id,
      tool: s.tool,
      risk: s.risk,
      reversibility: s.reversibility ?? 'reversible'
    }))
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

/**
 * Deterministic pre-execution confirmation gate for engineering & multi-agent batch plans.
 * Requires explicit human confirmation whenever a plan contains write/export/external/destructive
 * operations or orchestrates a multi-agent team / batch pipeline.
 */
export function evaluatePreExecutionGate(
  rawInput: unknown,
  options: { nowMs?: number; ttlMs?: number } = {}
): PreExecutionGateEvaluationV1 {
  const input = PreExecutionGateRequestV1.parse(rawInput)
  const nowMs = options.nowMs ?? Date.now()
  const ttlMs = Math.max(60_000, options.ttlMs ?? 15 * 60_000)

  const readOnlyStepCount = input.steps.filter((s) => s.risk === 'read').length
  const writeStepCount = input.steps.filter((s) => s.risk === 'write').length
  const exportStepCount = input.steps.filter((s) => s.risk === 'export').length
  const externalOrDestructiveStepCount = input.steps.filter(
    (s) => s.risk === 'external' || s.risk === 'destructive'
  ).length

  const highImpactSteps = input.steps.filter(
    (s) => s.risk !== 'read' || s.reversibility === 'irreversible'
  )

  const reasons: string[] = []
  if (externalOrDestructiveStepCount > 0) {
    reasons.push(`包含 ${externalOrDestructiveStepCount} 个外部副作用或破坏性步骤`)
  }
  if (exportStepCount > 0) {
    reasons.push(`将生成/导出 ${exportStepCount} 项工程交付物或图表`)
  }
  if (writeStepCount > 0) {
    reasons.push(`将修改项目状态或计算成果（${writeStepCount} 个写入步骤）`)
  }
  if (input.batchScope !== 'single_agent') {
    reasons.push(`属于 ${input.batchScope === 'multi_agent_team' ? '多代理协同团队执行' : '批量流水线执行'}，需先确认执行边界`)
  }

  const impactLevel: PreExecutionGateEvaluationV1['impactLevel'] =
    externalOrDestructiveStepCount > 0 || input.batchScope === 'multi_agent_team' || highImpactSteps.length >= 2
      ? 'high'
      : highImpactSteps.length > 0
        ? 'elevated'
        : 'low'

  const requiresConfirmation = impactLevel !== 'low'
  const confirmationDigest = computePreExecutionDigest(input)

  return PreExecutionGateEvaluationV1.parse({
    schemaVersion: 1,
    planId: input.planId,
    planRevision: input.planRevision,
    impactLevel,
    requiresConfirmation,
    confirmationDigest,
    totalSteps: input.steps.length,
    readOnlyStepCount,
    writeStepCount,
    exportStepCount,
    externalOrDestructiveStepCount,
    highImpactSteps,
    reasons,
    disclaimer: GATE_DISCLAIMER_ZH,
    expiresAt: new Date(nowMs + ttlMs).toISOString()
  })
}

export function verifyPreExecutionConfirmation(
  evaluation: PreExecutionGateEvaluationV1,
  receipt: PreExecutionConfirmationReceiptV1 | null | undefined,
  options: { nowMs?: number } = {}
): { ok: true } | { ok: false; code: 'confirmation_required' | 'confirmation_expired' | 'confirmation_mismatch'; message: string } {
  if (!evaluation.requiresConfirmation) {
    return { ok: true }
  }
  if (!receipt) {
    return {
      ok: false,
      code: 'confirmation_required',
      message: '当前计划包含写入/导出或批量团队步骤，执行前必须经过人工确认闸门。'
    }
  }
  const nowMs = options.nowMs ?? Date.now()
  if (Date.parse(evaluation.expiresAt) <= nowMs) {
    return {
      ok: false,
      code: 'confirmation_expired',
      message: '执行确认凭证已过期，请重新核对执行清单并确认。'
    }
  }
  if (
    receipt.planId !== evaluation.planId ||
    receipt.planRevision !== evaluation.planRevision ||
    receipt.confirmationDigest !== evaluation.confirmationDigest
  ) {
    return {
      ok: false,
      code: 'confirmation_mismatch',
      message: '执行计划版本或步骤摘要已变化，旧确认凭证已失效，请重新确认。'
    }
  }
  return { ok: true }
}
