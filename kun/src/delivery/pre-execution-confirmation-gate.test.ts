import { describe, expect, it } from 'vitest'
import {
  evaluatePreExecutionGate,
  verifyPreExecutionConfirmation
} from './pre-execution-confirmation-gate.js'

describe('pre-execution-confirmation-gate', () => {
  it('marks read-only single-agent plans as low impact with no blocking confirmation', () => {
    const gate = evaluatePreExecutionGate({
      planId: 'plan_ro_1',
      planRevision: 1,
      goal: '仅查询监测台账与规范限值',
      steps: [
        { id: 's1', title: '查询规范', tool: 'standard_query', risk: 'read' }
      ]
    })
    expect(gate.impactLevel).toBe('low')
    expect(gate.requiresConfirmation).toBe(false)
    expect(verifyPreExecutionConfirmation(gate, null)).toEqual({ ok: true })
  })

  it('requires digest-bound, non-expired confirmation for high-impact write/export/multi-agent plans', () => {
    const now = Date.parse('2027-01-01T12:00:00Z')
    const gate = evaluatePreExecutionGate(
      {
        planId: 'plan_hi_1',
        planRevision: 2,
        goal: '批量平差、生成趋势图并导出正式监测报告',
        batchScope: 'multi_agent_team',
        steps: [
          { id: 's1', title: '校核数据', tool: 'monitoring_data_first_check', risk: 'write' },
          { id: 's2', title: '生成趋势图', tool: 'chart_generator', risk: 'export', reversibility: 'reversible' },
          { id: 's3', title: '导出报告包', tool: 'report_export', risk: 'export', reversibility: 'partially_reversible' }
        ]
      },
      { nowMs: now, ttlMs: 300_000 }
    )

    expect(gate.impactLevel).toBe('high')
    expect(gate.requiresConfirmation).toBe(true)
    expect(gate.highImpactSteps).toHaveLength(3)

    // Missing receipt -> rejected
    expect(verifyPreExecutionConfirmation(gate, null, { nowMs: now + 10_000 })).toMatchObject({
      ok: false,
      code: 'confirmation_required'
    })

    // Mismatched digest -> rejected
    expect(
      verifyPreExecutionConfirmation(
        gate,
        {
          planId: gate.planId,
          planRevision: gate.planRevision,
          confirmationDigest: '0'.repeat(64),
          confirmedBy: 'engineer',
          confirmedAt: new Date(now + 10_000).toISOString()
        },
        { nowMs: now + 10_000 }
      )
    ).toMatchObject({ ok: false, code: 'confirmation_mismatch' })

    // Valid receipt -> accepted
    expect(
      verifyPreExecutionConfirmation(
        gate,
        {
          planId: gate.planId,
          planRevision: gate.planRevision,
          confirmationDigest: gate.confirmationDigest,
          confirmedBy: 'chief-engineer',
          confirmedAt: new Date(now + 10_000).toISOString()
        },
        { nowMs: now + 10_000 }
      )
    ).toEqual({ ok: true })

    // Expired receipt -> rejected
    expect(
      verifyPreExecutionConfirmation(
        gate,
        {
          planId: gate.planId,
          planRevision: gate.planRevision,
          confirmationDigest: gate.confirmationDigest,
          confirmedBy: 'chief-engineer',
          confirmedAt: new Date(now + 10_000).toISOString()
        },
        { nowMs: now + 400_000 }
      )
    ).toMatchObject({ ok: false, code: 'confirmation_expired' })
  })
})
