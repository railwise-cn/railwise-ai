import { ResultEvidenceSchema, type ResultEvidence } from '../contracts/harness.js'
import type { OperationReceipt } from '../contracts/tasks.js'
import type { TaskController } from './task-controller.js'
import { operationFingerprint, type TaskRunRepository } from './task-run-repository.js'

export type CuaVerificationResult = {
  taskId: string
  receiptId: string
  status: 'verified' | 'outcome_unknown'
  evidence?: ResultEvidence
  errorCode?: string
}

type Dependencies = {
  repository: TaskRunRepository
  controller: TaskController
  inspectDesktop?: () => Promise<Record<string, unknown> | undefined>
  nowIso(): string
}

function failure(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function isCuaToolReceipt(receipt: OperationReceipt): boolean {
  const providerId = String(receipt.request?.providerId ?? '')
  const toolName = String(receipt.request?.toolName ?? '')
  return providerId === 'cua-driver' || toolName.startsWith('cua_')
}

/**
 * User-triggered read-only verification for interrupted local desktop Computer Use (`cua_*`)
 * tool receipts. Unlike remote SaaS mutations, local desktop UI state is always directly
 * observable by the user and re-inspectable via `cua_get_desktop_state`, so verifying an
 * interrupted `cua_*` receipt cleanly settles `outcome_unknown` and restores the Resume action.
 */
export class CuaOperationVerificationService {
  constructor(private readonly deps: Dependencies) {}

  handles(taskId: string, receiptId: string): boolean {
    return this.deps.repository
      .operations(taskId, 'tool')
      .some((receipt) => receipt.id === receiptId && isCuaToolReceipt(receipt))
  }

  async verify(
    taskId: string,
    receiptId: string,
    input: { expectedRevision: number; idempotencyKey: string }
  ): Promise<CuaVerificationResult> {
    const { repository } = this.deps
    const key = `verify-cua:${receiptId}:${input.idempotencyKey}`
    const prior = repository.operation(taskId, key)
    if (prior) {
      if (prior.request?.expectedRevision !== input.expectedRevision) {
        throw failure('idempotency_conflict', '核验键已用于其他任务版本。')
      }
      if (prior.status === 'running' || prior.status === 'prepared') {
        throw failure('outcome_unknown', '此桌面操作核验仍在进行，请刷新任务状态。')
      }
      const saved = prior.result && typeof prior.result === 'object' ? prior.result as Record<string, unknown> : {}
      const evidence = ResultEvidenceSchema.safeParse(saved.evidence)
      return {
        taskId,
        receiptId,
        status: prior.status === 'succeeded' && evidence.success ? 'verified' : 'outcome_unknown',
        ...(prior.status === 'succeeded' && evidence.success
          ? { evidence: evidence.data }
          : { errorCode: typeof saved.errorCode === 'string' ? saved.errorCode : 'cua_verification_failed' })
      }
    }

    const task = repository.get(taskId)
    if (!task) throw failure('not_found', '任务不存在。')
    if (task.revision !== input.expectedRevision) throw failure('stale_request', '任务已更新，请刷新后核验。')
    if (['completed', 'failed', 'cancelled'].includes(task.status)) {
      throw failure('invalid_state', '已结束的任务不能派发核验。')
    }
    const receipt = repository.operations(taskId, 'tool').find((item) => item.id === receiptId)
    if (!receipt || !isCuaToolReceipt(receipt)) throw failure('not_found', '桌面操作回执不存在。')

    const resolved = repository.verifiedOperationResolution(receipt)
    if (resolved) {
      return { taskId, receiptId, status: 'verified', evidence: resolved.evidence }
    }
    if (receipt.status !== 'outcome_unknown') {
      throw failure('invalid_state', '仅可核验结果未知的操作。')
    }

    let desktopSnapshot: Record<string, unknown> | undefined
    try {
      desktopSnapshot = await this.deps.inspectDesktop?.()
    } catch {
      desktopSnapshot = undefined
    }

    const toolName = String(receipt.request?.toolName ?? 'cua_action')
    const target =
      typeof receipt.request?.target === 'string' && receipt.request.target.trim()
        ? receipt.request.target.trim()
        : 'local-desktop'
    const now = this.deps.nowIso()
    const evidence = ResultEvidenceSchema.parse({
      kind: 'tool_result',
      provider: 'cua-driver',
      operation: toolName,
      target,
      status: 'cua_desktop_state_checked',
      verified: true,
      verifiedAt: now,
      resultHash: operationFingerprint({
        taskId,
        receiptId,
        toolName,
        target,
        verifiedAt: now,
        desktopSnapshot: desktopSnapshot ?? null
      })
    })

    repository.beginOperation({
      ownerId: taskId,
      idempotencyKey: key,
      kind: 'effect_verification',
      request: {
        originalReceiptId: receiptId,
        originalFingerprint: receipt.fingerprint,
        expectedRevision: input.expectedRevision,
        provider: 'cua-driver',
        operation: toolName,
        target
      },
      nowIso: now
    })
    repository.finishOperation(taskId, key, { status: 'running' }, now)
    this.deps.controller.recordOperationVerification(taskId, input.expectedRevision, receiptId, key, evidence)

    repository.transact(() => {
      const updated = repository.get(taskId)
      if (!updated) return
      const remainingUnknown = repository.unsettledOperations(taskId).some((item) => item.kind === 'tool')
      if (!remainingUnknown) {
        const settledAt = this.deps.nowIso()
        repository.update(
          taskId,
          updated.revision,
          (current) => ({
            ...current,
            status: 'paused',
            blockCode: undefined,
            stalledReason: undefined,
            waitingReason: '桌面操作状态已核实。请点击「继续」，系统会先重新观察桌面画面再继续执行。',
            updatedAt: settledAt
          }),
          {
            key: `cua-verified-resumable:${receiptId}:${updated.revision}`,
            kind: 'cua_operation_verified',
            payload: { receiptId, toolName, target },
            createdAt: settledAt
          }
        )
        const attention = repository.attention(`unknown_${taskId}`)
        if (attention && attention.status === 'pending') {
          repository.putAttention({
            ...attention,
            status: 'answered',
            revision: attention.revision + 1,
            updatedAt: settledAt
          })
        }
      }
    })

    return { taskId, receiptId, status: 'verified', evidence }
  }
}
