import { describe, expect, it } from 'vitest'
import {
  auditInclinometerDeepProfile,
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

  it('preserves positive heave (隆起) and mixed heave+settlement series without Math.max(0) clipping', () => {
    // Heave series in negative-down convention (+ = heave/uplift, - = settlement)
    const heaveReport = evaluateSubgradeSettlementPrediction({
      structureType: 'tunnel',
      signConvention: 'negative-down',
      pointSeries: [
        {
          pointId: 'HEAVE-01',
          samples: [
            { day: 0, settlementMm: 0 },
            { day: 10, settlementMm: 2.8 },
            { day: 25, settlementMm: 5.5 },
            { day: 45, settlementMm: 7.4 },
            { day: 75, settlementMm: 8.6 },
            { day: 110, settlementMm: 9.2 }
          ]
        },
        {
          pointId: 'MIXED-02',
          samples: [
            { day: 0, settlementMm: 0 },
            { day: 10, settlementMm: 3.2 }, // early grouting heave! Must NOT be zeroed!
            { day: 25, settlementMm: 1.4 },
            { day: 45, settlementMm: -2.0 },
            { day: 75, settlementMm: -5.2 },
            { day: 110, settlementMm: -7.1 }
          ]
        }
      ]
    })

    const heavePt = heaveReport.pointEvaluations[0]!
    expect(heavePt.deformationDirection).toBe('heave')
    expect(heavePt.signedLatestMm).toBeCloseTo(9.2, 2)
    expect(heavePt.maxHeaveMm).toBeCloseTo(9.2, 2)
    expect(heavePt.signedFinalMm).toBeGreaterThan(9.0)

    const mixedPt = heaveReport.pointEvaluations[1]!
    expect(mixedPt.deformationDirection).toBe('mixed')
    expect(mixedPt.maxHeaveMm).toBeCloseTo(3.2, 2)
    expect(mixedPt.maxSettlementMm).toBeCloseTo(7.1, 2)
    // Early heave sample (+3.2 mm) must remain preserved and NOT truncated to 0
    expect(mixedPt.observedSamples[1]!.signedDeformationMm).toBeCloseTo(3.2, 2)
    expect(mixedPt.observedSamples[1]!.settlementMm).toBeCloseTo(3.2, 2)
  })

  it('performs deep inclinometer A++A- checksum drift audit, casing spiral correction, and collar tie-in', () => {
    const res = auditInclinometerDeepProfile({
      holeId: 'CX-12',
      spiralRateDegPerM: 1.5, // 1.5 deg/m spiral twist
      checksumDriftLimitMm: 0.35,
      collarTieIn: { measuredCollarXMm: 14.0, measuredCollarYMm: 1.2, mode: 'shift-toe' },
      currentReadings: [
        { depthM: 1, aPlusMm: 1.2, aMinusMm: -1.1, bPlusMm: 0.2, bMinusMm: -0.2 },
        { depthM: 2, aPlusMm: 2.4, aMinusMm: -2.3, bPlusMm: 0.4, bMinusMm: -0.4 },
        { depthM: 3, aPlusMm: 3.5, aMinusMm: -2.8, bPlusMm: 0.3, bMinusMm: -0.3 }, // checksum A = +0.7 vs mean ~0.2 -> drift!
        { depthM: 4, aPlusMm: 1.8, aMinusMm: -1.7, bPlusMm: 0.1, bMinusMm: -0.1 },
        { depthM: 5, aPlusMm: 0.4, aMinusMm: -0.3, bPlusMm: 0.0, bMinusMm: 0.0 }
      ]
    })

    expect(res.checksumPassed).toBe(false)
    expect(res.failedChecksumDepthsM).toContain(3)
    expect(res.spiralCorrectionApplied).toBe(true)
    expect(res.collarTieInApplied).toBe(true)
    // Collar final displacement must tie exactly to total-station measured 14.0 mm
    expect(res.rows[0]!.finalCumXMm).toBeCloseTo(14.0, 2)
    expect(res.rows[0]!.bottomFixedCumXMm).not.toBeCloseTo(14.0, 1)
  })

  it('performs SAA dual-end Bowditch closure and total-station anchor point fusion', () => {
    const baseline = Array.from({ length: 20 }, (_, i) => 85 - (i / 19) * 170)
    const drifted = baseline.map((ang) => ang + 0.4) // systematic gyro/tilt drift causing right-end misclosure
    const raw = reconstructTunnelSaaSection({
      sectionName: 'DK90+500',
      segmentLengthM: 0.5,
      baselineAnglesDeg: baseline,
      currentEpoch: { epochLabel: 'E05', segmentAnglesDeg: drifted }
    })
    const rightBase = raw.nodes[raw.nodes.length - 1]!
    const fused = reconstructTunnelSaaSection({
      sectionName: 'DK90+500',
      segmentLengthM: 0.5,
      baselineAnglesDeg: baseline,
      currentEpoch: { epochLabel: 'E05', segmentAnglesDeg: drifted },
      rightEndAnchor: { measuredX: rightBase.designX, measuredZ: rightBase.designZ },
      totalStationAnchors: [
        { nodeIndex: raw.crownNodeIndex, measuredX: raw.nodes[raw.crownNodeIndex]!.designX, measuredZ: raw.nodes[raw.crownNodeIndex]!.designZ - 0.012, label: '拱顶棱镜' }
      ]
    })

    expect(fused.closureDiagnostics).toBeDefined()
    expect(fused.closureDiagnostics!.dualEndClosed).toBe(true)
    expect(fused.closureDiagnostics!.preFusionAnchorRmseMm).toBeGreaterThan(1)
    expect(fused.closureDiagnostics!.postFusionAnchorRmseMm).toBeLessThan(0.05)
    expect(fused.crownSettlementMm).toBeCloseTo(12.0, 1)
  })
})
