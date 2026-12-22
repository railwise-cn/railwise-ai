import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AlarmLedgerStore,
  evaluateUnifiedMonitoringAlarm,
  fuseMultiIndicatorAlarms,
  verifyAlarmClearanceEligibility
} from './monitoring-alarm-lifecycle.js'

describe('monitoring-alarm-lifecycle (3-Color Dual-Control, Composite Fusion, Lifecycle State Machine & Auto-Clearance)', () => {
  it('evaluates 3-color dual-control thresholds (70%/85%/100%), 3-consecutive same-direction trend, and rate-spike trigger', () => {
    // 1) Normal cumulative but 3 consecutive same-direction negative increments => yellow trend trigger
    const trendEval = evaluateUnifiedMonitoringAlarm({
      projectId: 'P1',
      sectionId: 'K10+200',
      pointId: 'ZDC-01',
      monitoringItem: '道床沉降',
      thresholds: { controlCumulativeMm: 10, controlRateMmPerDay: 2.0 },
      epochs: [
        { timestampIso: '2026-06-01T00:00:00Z', cumulativeMm: -1.0, periodDeltaMm: -0.4, rateMmPerDay: -0.4 },
        { timestampIso: '2026-06-02T00:00:00Z', cumulativeMm: -1.6, periodDeltaMm: -0.6, rateMmPerDay: -0.6 },
        { timestampIso: '2026-06-03T00:00:00Z', cumulativeMm: -2.2, periodDeltaMm: -0.6, rateMmPerDay: -0.6 }
      ]
    })
    expect(trendEval.consecutiveSameDirectionTrend).toBe(true)
    expect(trendEval.trendDirection).toBe('negative')
    expect(trendEval.finalSeverity).toBe('yellow')

    // 2) Rate spike trigger: historical median rate = 0.25mm/d, sudden jump to -1.5mm/d (6x >= 3x & >= 50% yellow rate)
    const spikeEval = evaluateUnifiedMonitoringAlarm({
      projectId: 'P1',
      sectionId: 'K10+200',
      pointId: 'ZSL-01',
      monitoringItem: '净空收敛',
      thresholds: { controlCumulativeMm: 10, controlRateMmPerDay: 2.0 },
      epochs: [
        { timestampIso: '2026-06-01T00:00:00Z', cumulativeMm: -0.2, rateMmPerDay: -0.2 },
        { timestampIso: '2026-06-02T00:00:00Z', cumulativeMm: -0.45, rateMmPerDay: -0.25 },
        { timestampIso: '2026-06-03T00:00:00Z', cumulativeMm: -0.7, rateMmPerDay: -0.25 },
        { timestampIso: '2026-06-04T00:00:00Z', cumulativeMm: -2.2, rateMmPerDay: -1.5 } // yellow rate (1.5 >= 1.4) + spike => escalates to orange!
      ]
    })
    expect(spikeEval.rateSpikeTriggered).toBe(true)
    expect(spikeEval.finalSeverity).toBe('orange')

    // 3) Multi-indicator composite alarm fusion: ZDC-01 (yellow) + ZSL-01 (orange) in same section K10+200 => red composite alarm!
    const fused = fuseMultiIndicatorAlarms([trendEval, spikeEval])
    expect(fused).toHaveLength(1)
    expect(fused[0]!.fusionKind).toBe('multi-indicator-composite-alarm')
    expect(fused[0]!.fusedSeverity).toBe('red')
    expect(fused[0]!.activeIndicatorCount).toBe(2)
  })

  it('walks full lifecycle state machine (triggered -> persistent -> escalated -> downgraded -> clearance_pending -> cleared) and persists to disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'railwise-alarm-test-'))
    const dbPath = join(dir, 'alarms.sqlite')
    try {
      const store = new AlarmLedgerStore({ dbPath })
      const baseThresholds = { controlCumulativeMm: 10, controlRateMmPerDay: 2.0 }

      // Epoch 1: Yellow triggered (-7.2mm >= 7.0)
      const ev1 = evaluateUnifiedMonitoringAlarm({
        projectId: 'PRJ-M1',
        sectionId: 'K5+100',
        pointId: 'DB-01',
        monitoringItem: '沉降',
        thresholds: baseThresholds,
        epochs: [{ timestampIso: '2026-06-01T08:00:00Z', cumulativeMm: -7.2, rateMmPerDay: -0.8 }]
      })
      const r1 = await store.ingestEvaluation(ev1)
      expect(r1?.state).toBe('triggered')
      expect(r1?.currentSeverity).toBe('yellow')

      // Epoch 2: Same severity => persistent
      const ev2 = evaluateUnifiedMonitoringAlarm({
        projectId: 'PRJ-M1',
        sectionId: 'K5+100',
        pointId: 'DB-01',
        monitoringItem: '沉降',
        thresholds: baseThresholds,
        epochs: [{ timestampIso: '2026-06-02T08:00:00Z', cumulativeMm: -7.6, rateMmPerDay: -0.4 }]
      })
      const r2 = await store.ingestEvaluation(ev2)
      expect(r2?.state).toBe('persistent')

      // Epoch 3: Jumps to -10.5mm => escalated to red
      const ev3 = evaluateUnifiedMonitoringAlarm({
        projectId: 'PRJ-M1',
        sectionId: 'K5+100',
        pointId: 'DB-01',
        monitoringItem: '沉降',
        thresholds: baseThresholds,
        epochs: [{ timestampIso: '2026-06-03T08:00:00Z', cumulativeMm: -10.5, rateMmPerDay: -2.9 }]
      })
      const r3 = await store.ingestEvaluation(ev3)
      expect(r3?.state).toBe('escalated')
      expect(r3?.currentSeverity).toBe('red')
      expect(r3?.peakSeverity).toBe('red')

      // Acknowledge alarm
      const ack = await store.acknowledgeAlarm(r3!.alarmId, '张工', '已启动注浆与加密复测')
      expect(ack.acknowledgedBy).toBe('张工')

      // Epoch 4: Drops back to yellow (-7.5mm) => downgraded
      const ev4 = evaluateUnifiedMonitoringAlarm({
        projectId: 'PRJ-M1',
        sectionId: 'K5+100',
        pointId: 'DB-01',
        monitoringItem: '沉降',
        thresholds: baseThresholds,
        epochs: [{ timestampIso: '2026-06-04T08:00:00Z', cumulativeMm: -7.5, rateMmPerDay: -0.5 }]
      })
      const r4 = await store.ingestEvaluation(ev4)
      expect(r4?.state).toBe('downgraded')

      // Clearance verification fails on accelerating/high rates
      const badCheck = verifyAlarmClearanceEligibility({
        rateLimitMmPerDay: 1.4,
        recentEpochs: [
          { timestampIso: '2026-06-05T08:00:00Z', cumulativeMm: -7.8, rateMmPerDay: -0.4 },
          { timestampIso: '2026-06-06T08:00:00Z', cumulativeMm: -8.6, rateMmPerDay: -0.8 },
          { timestampIso: '2026-06-07T08:00:00Z', cumulativeMm: -9.8, rateMmPerDay: -1.2 }
        ]
      })
      expect(badCheck.eligible).toBe(false)
      expect(badCheck.nonAccelerating).toBe(false)

      // Clearance verification passes on >=3 consecutive stable non-accelerating epochs
      const goodCheck = verifyAlarmClearanceEligibility({
        rateLimitMmPerDay: 1.4,
        recentEpochs: [
          { timestampIso: '2026-06-08T08:00:00Z', cumulativeMm: -7.6, rateMmPerDay: -0.45 },
          { timestampIso: '2026-06-09T08:00:00Z', cumulativeMm: -7.8, rateMmPerDay: -0.25 },
          { timestampIso: '2026-06-10T08:00:00Z', cumulativeMm: -7.9, rateMmPerDay: -0.1 }
        ]
      })
      expect(goodCheck.eligible).toBe(true)
      expect(goodCheck.stableEpochCount).toBe(3)

      // Request clearance -> clearance_pending
      const pending = await store.requestClearance({
        alarmId: r3!.alarmId,
        verification: goodCheck,
        actor: '张工'
      })
      expect(pending.state).toBe('clearance_pending')

      // Confirm clearance -> cleared + 《监测预警消警申请/确认单》
      const { alarm: cleared, document } = await store.confirmClearance({
        alarmId: r3!.alarmId,
        operatorName: '张工',
        approverName: '李总工',
        note: '连续3日速率小于0.5mm/d，同意消警'
      })
      expect(cleared.state).toBe('cleared')
      expect(document.markdown).toContain('《监测预警消警申请/确认单》')
      expect(document.markdown).toContain('DB-01')
      expect(document.markdown).toContain('李总工')
      expect(document.json.alarmId).toBe(r3!.alarmId)
      await store.close()

      // Reload fresh store from disk to verify persistence (either SQLite or JSON fallback)
      const reloaded = new AlarmLedgerStore({ dbPath })
      const loadedAlarms = await reloaded.listAlarms({ projectId: 'PRJ-M1' })
      expect(loadedAlarms).toHaveLength(1)
      expect(loadedAlarms[0]!.state).toBe('cleared')
      expect(loadedAlarms[0]!.clearanceDocument?.documentId).toBe(document.documentId)
      await reloaded.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
