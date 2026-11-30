import { describe, expect, it } from 'vitest'
import {
  evaluateSlabTrackFineAdjustment,
  evaluateSubgradeSettlementPrediction,
  evaluateTunnelDsmsConvergence,
  reconstructTunnelSaaSection
} from './hsr-settlement-and-tunnel-saa.js'

describe('HSR Subgrade Settlement Fitting, Tunnel SAA/DSMS & Slab Track QC Kernel', () => {
  it('fits all 4 settlement prediction models (R >= 0.92) and evaluates track-laying readiness', () => {
    // True asymptotic settlement S_inf = 12.0 mm, alpha = 0.015 / day
    const sInfTrue = 12.0
    const alphaTrue = 0.015
    const days = [0, 15, 35, 60, 90, 125, 160, 200, 240]
    const samples = days.map((d) => ({
      day: d,
      settlementMm: sInfTrue * (1 - Math.exp(-alphaTrue * d)),
      loadRatio: 1.0
    }))

    const report = evaluateSubgradeSettlementPrediction({
      structureType: 'bridge-pier',
      preferredModel: 'auto-best',
      pointSeries: [
        { pointId: 'PIER-01', samples },
        {
          pointId: 'PIER-02',
          samples: samples.map((s) => ({ ...s, settlementMm: s.settlementMm * 1.12 }))
        }
      ]
    })

    expect(report.pointEvaluations).toHaveLength(2)
    const p1 = report.pointEvaluations[0]!
    expect(p1.allModels).toHaveLength(4)
    expect(p1.selectedModel.correlationR).toBeGreaterThan(0.99)
    expect(Math.abs(p1.selectedModel.finalSettlementMm - sInfTrue)).toBeLessThan(0.6)
    expect(p1.postSettlementPassed).toBe(true)
    expect(report.differentialRows[0]!.passed).toBe(true)
    expect(report.overallTrackLayingReady).toBe(true)
  })

  it('reconstructs tunnel full arch section from 0.5m SAA MEMS tilt chain and evaluates DSMS convergence tiers', () => {
    const baseline = Array.from({ length: 24 }, (_, i) => 85 - (i / 23) * 170)
    const deformed = baseline.map((ang, i) => {
      const t = i / 23
      return ang + (t < 0.5 ? -0.25 : 0.25) * Math.sin(Math.PI * t)
    })

    const saa = reconstructTunnelSaaSection({
      sectionName: 'DK88+120',
      segmentLengthM: 0.5,
      baselineAnglesDeg: baseline,
      currentEpoch: { epochLabel: 'Epoch-12', segmentAnglesDeg: deformed },
      ultimateAllowanceMm: 60
    })

    expect(saa.nodes).toHaveLength(25)
    expect(saa.crownSettlementMm).toBeGreaterThan(5)
    expect(saa.alertLevel).toBe('normal')

    const dsmsAlarm = evaluateTunnelDsmsConvergence({
      chordName: 'DK88+120 拱腰收敛',
      ultimateAllowanceMm: 60,
      samples: [
        { day: 0, chordLengthM: 12.500 },
        { day: 4, chordLengthM: 12.475 },
        { day: 6, chordLengthM: 12.452 } // 48 mm >= 2*60/3 (40 mm) and rate > 5 mm/d!
      ]
    })
    expect(dsmsAlarm.managementTier).toBe('I-停工加固')
  })

  it('evaluates ballastless slab track 10m, 30m, and 300m mid-chord versine smoothness', () => {
    const rows = Array.from({ length: 70 }, (_, i) => ({
      mileageM: i * 5.0,
      gaugeDevMm: 0.25,
      crossLevelDevMm: 0.3,
      profileDevMm: 0.6 * Math.sin(i * 0.2),
      alignmentDevMm: 0.5 * Math.cos(i * 0.2)
    }))
    const qc = evaluateSlabTrackFineAdjustment(rows)
    expect(qc.sleeperCount).toBe(70)
    expect(qc.totalLengthM).toBe(345)
    expect(qc.maxChord10mProfileMm).toBeLessThanOrEqual(1.5)
    expect(qc.maxChord30mProfileMm).toBeLessThanOrEqual(2.0)
    expect(qc.maxChord300mProfileMm).toBeLessThanOrEqual(10.0)
    expect(qc.passed).toBe(true)
  })
})
