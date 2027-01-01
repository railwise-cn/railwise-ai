import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EngineeringReportHost,
  EngineeringReportHostError
} from './engineering-report-host.js'
import { MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH } from '../contracts/engineering-report-host.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('EngineeringReportHost deterministic state machine', () => {
  it('enforces draft -> conflict_pending -> guarded -> review_pending -> reviewed -> finalized with atomic disk persistence', async () => {
    const storageDir = mkdtempSync(join(tmpdir(), 'rw-report-host-'))
    tempDirs.push(storageDir)

    const host = new EngineeringReportHost({ storageDir })
    const created = await host.createReport({
      projectId: 'proj_metro_01',
      title: '轨道交通保护区第12期监测报告',
      groundedFields: [
        {
          fieldKey: 'max_settlement',
          label: '最大累计沉降',
          unit: 'mm',
          computedValue: -12.4,
          sourceKind: 'computation',
          sourceRef: 'analysis:ana_12:ZQT-01'
        },
        {
          fieldKey: 'heave_ks',
          label: '抗隆起安全系数',
          computedValue: 1.92,
          sourceKind: 'computation',
          sourceRef: 'geotech:heave_12'
        }
      ]
    })
    expect(created.status).toBe('draft')
    expect(created.revision).toBe(1)

    // Optimistic locking rejects stale revision
    await expect(
      host.submitNarrative(created.reportId, {
        expectedRevision: 99,
        narrativeMarkdown: '最大累计沉降为 -12.4 mm。'
      })
    ).rejects.toMatchObject({ code: 'revision_conflict' } satisfies Partial<EngineeringReportHostError>)

    // Submit narrative with numeric conflict (-16.8 mm vs computed -12.4 mm)
    const conflicted = await host.submitNarrative(created.reportId, {
      expectedRevision: 1,
      narrativeMarkdown:
        '依据 JGJ 120-2012，本期最大累计沉降为 -16.8 mm，抗隆起安全系数 Ks=1.92。'
    })
    expect(conflicted.accepted).toBe(false)
    expect(conflicted.state.status).toBe('conflict_pending')
    expect(conflicted.state.revision).toBe(2)
    expect(conflicted.openConflicts).toHaveLength(1)

    // Cannot request review while conflict is open
    await expect(
      host.requestReview(created.reportId, { expectedRevision: 2 })
    ).rejects.toMatchObject({ code: 'invalid_transition' })

    // Resolve conflict by adopting deterministic computed value -> auto-patches narrative & transitions to guarded
    const resolved = await host.resolveConflict(created.reportId, {
      expectedRevision: 2,
      conflictId: conflicted.openConflicts[0]!.id,
      choice: 'computed'
    })
    expect(resolved.status).toBe('guarded')
    expect(resolved.revision).toBe(3)
    expect(resolved.narrativeMarkdown).toContain('-12.4 mm')
    expect(resolved.lastGuardrailReport?.passed).toBe(true)

    // Request review -> review_pending
    const pendingReview = await host.requestReview(created.reportId, { expectedRevision: 3 })
    expect(pendingReview.status).toBe('review_pending')
    expect(pendingReview.revision).toBe(4)

    // Record isolated review -> reviewed
    const reviewed = await host.recordReview(created.reportId, {
      expectedRevision: 4,
      review: {
        reviewId: 'rev_001',
        reviewerMode: 'isolated_ai',
        isolatedContextVerified: true,
        verdict: 'approved_with_disclaimer',
        summary: '独立复核未发现数值与规范冲突。',
        disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
        findings: [],
        reviewedAt: new Date().toISOString()
      }
    })
    expect(reviewed.status).toBe('reviewed')
    expect(reviewed.revision).toBe(5)

    // Finalize requires explicit human confirmation
    await expect(
      host.finalizeReport(created.reportId, { expectedRevision: 5, confirmedByHuman: false })
    ).rejects.toMatchObject({ code: 'validation_error' })

    const finalized = await host.finalizeReport(created.reportId, {
      expectedRevision: 5,
      confirmedByHuman: true,
      actor: 'chief-engineer'
    })
    expect(finalized.status).toBe('finalized')
    expect(finalized.revision).toBe(6)

    // Reload from disk in a brand new host instance to prove atomic persistence
    const reloadedHost = new EngineeringReportHost({ storageDir })
    const persisted = reloadedHost.getReport(created.reportId)
    expect(persisted?.status).toBe('finalized')
    expect(persisted?.revision).toBe(6)
    expect(persisted?.history).toHaveLength(6)
  })

  it('requires an engineering rationale when choosing drafted value during conflict resolution', async () => {
    const host = new EngineeringReportHost({ inMemory: true })
    const report = await host.createReport({
      projectId: 'proj_02',
      title: '人工复核修约测试',
      groundedFields: [
        {
          fieldKey: 'max_settlement',
          label: '最大累计沉降',
          unit: 'mm',
          computedValue: -10.0,
          sourceKind: 'computation',
          sourceRef: 'analysis:ana_02'
        }
      ]
    })

    const submitted = await host.submitNarrative(report.reportId, {
      expectedRevision: 1,
      narrativeMarkdown: '经人工剔除异常扰动后，最大累计沉降为 -10.8 mm。'
    })
    expect(submitted.state.status).toBe('conflict_pending')
    const conflictId = submitted.openConflicts[0]!.id

    await expect(
      host.resolveConflict(report.reportId, {
        expectedRevision: 2,
        conflictId,
        choice: 'drafted',
        resolutionNote: 'ok'
      })
    ).rejects.toMatchObject({ code: 'validation_error' })

    const resolved = await host.resolveConflict(report.reportId, {
      expectedRevision: 2,
      conflictId,
      choice: 'drafted',
      resolutionNote: '现场核实 12 月 29 日棱镜受扰，已按二等水准复测值 -10.8 mm 修正。',
      actor: 'wang-geotech'
    })
    expect(resolved.status).toBe('guarded')
    expect(resolved.conflicts[0]?.status).toBe('resolved_drafted')
    expect(resolved.conflicts[0]?.resolvedBy).toBe('wang-geotech')
  })
})
