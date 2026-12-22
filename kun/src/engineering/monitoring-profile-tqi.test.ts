import { describe, expect, it } from 'vitest'
import {
  analyzeLongitudinalProfile,
  buildDesignSectionPolygon,
  buildMetroClearanceEnvelopes,
  buildMileageTimeHeatmap,
  evaluateTrackTqi200m,
  evaluateTunnelClearanceEnvelope,
  fitPeckGaussianTrough
} from './monitoring-profile-tqi.js'

describe('monitoring-profile-tqi (Longitudinal Profile, Peck Trough, Multi-Template GB 50157 Clearance & 200m TQI)', () => {
  it('computes longitudinal settlement gradient, curvature radius, and mileage×time heatmap', () => {
    const profile = analyzeLongitudinalProfile([
      { pointId: 'Z1', mileageM: 100, settlementMm: -1.0 },
      { pointId: 'Z2', mileageM: 110, settlementMm: -4.0 },
      { pointId: 'Z3', mileageM: 120, settlementMm: -12.0 },
      { pointId: 'Z4', mileageM: 130, settlementMm: -5.0 },
      { pointId: 'Z5', mileageM: 140, settlementMm: -1.2 }
    ])

    expect(profile.totalLengthM).toBe(40)
    expect(profile.maxSettlementPoint?.pointId).toBe('Z3')
    expect(profile.maxAbsGradientPermille).toBeCloseTo(0.8, 3) // 8mm / 10m = 0.8 ‰
    expect(profile.curvatures).toHaveLength(3)
    expect(profile.minCurvatureRadiusM).toBeLessThan(15000)

    const heatmap = buildMileageTimeHeatmap([
      { mileageM: 100, timestamp: '2026-06-01', valueMm: -1.0 },
      { mileageM: 110, timestamp: '2026-06-01', valueMm: -3.0 },
      { mileageM: 100, timestamp: '2026-06-02', valueMm: -1.5 },
      { mileageM: 110, timestamp: '2026-06-02', valueMm: -6.2 }
    ])
    expect(heatmap.mileagesM).toEqual([100, 110])
    expect(heatmap.timestamps).toEqual(['2026-06-01', '2026-06-02'])
    expect(heatmap.matrix[1]![1]).toBe(-6.2)
    expect(heatmap.peakLocation?.valueMm).toBe(-6.2)
  })

  it('recovers exact Peck Gaussian trough parameters (Smax, i, x0) and ground volume loss Vl', () => {
    const trueSmax = -18.5
    const trueI = 6.4
    const trueX0 = 2.0
    const D = 6.2
    const samples = Array.from({ length: 17 }, (_, idx) => {
      const x = -14 + idx * 2
      return {
        positionM: x,
        settlementMm: trueSmax * Math.exp(-((x - trueX0) ** 2) / (2 * trueI * trueI))
      }
    })

    const fit = fitPeckGaussianTrough({ samples, tunnelDiameterM: D, tunnelDepthZ0M: 14.0 })
    expect(fit.sMaxMm).toBeCloseTo(trueSmax, 1)
    expect(fit.troughWidthIM).toBeCloseTo(trueI, 1)
    expect(fit.centerX0M).toBeCloseTo(trueX0, 1)
    expect(fit.rSquared).toBeGreaterThan(0.999)
    // Theoretical Vl = (sqrt(2π) * 6.4 * 0.0185) / (π * 6.2^2 / 4) * 100% ≈ 0.983%
    const expectedVl = ((Math.sqrt(2 * Math.PI) * trueI * 0.0185) / ((Math.PI * D * D) / 4)) * 100
    expect(fit.groundLossRatePct).toBeCloseTo(expectedVl, 2)
    expect(fit.troughWidthFactorK).toBeCloseTo(trueI / 14.0, 2)
    expect(fit.svg).toContain('<svg')
  })

  it('generates all 4 tunnel design templates and detects GB 50157 Metro A/B/C clearance encroachment with curve widening & cant', () => {
    for (const type of ['circular-shield', 'horseshoe', 'rectangular', 'double-arch'] as const) {
      const poly = buildDesignSectionPolygon({ type, radiusM: 2.8, widthM: 6.0, heightM: 5.4 })
      expect(poly.length).toBeGreaterThanOrEqual(8)
    }

    // Curve widening & cant sanity check for Metro Type A on R=350m curve with 90mm cant
    const envA = buildMetroClearanceEnvelopes({
      vehicleType: 'A',
      curveRadiusM: 350,
      cantMm: 90,
      railTopZM: -1.85
    })
    // W_in = 15.7^2 / (8 * 350) * 1000 ≈ 88.03 mm
    expect(envA.curveWideningInnerMm).toBeCloseTo(88.03, 1)
    // W_out = (22.8^2 - 15.7^2) / (8 * 350) * 1000 ≈ 97.63 mm
    expect(envA.curveWideningOuterMm).toBeCloseTo(97.63, 1)
    expect(envA.cantTiltDeg).toBeGreaterThan(3.0)

    // Multi-epoch circular shield: epoch 1 clean R=2.75m, epoch 2 has inward encroachment point inside equipment envelope
    const ringPts = Array.from({ length: 72 }, (_, i) => {
      const a = (i / 72) * Math.PI * 2
      return { xM: 2.75 * Math.cos(a), zM: 2.75 * Math.sin(a) }
    })
    const encroachedPts = ringPts.map((p, idx) =>
      idx === 12 ? { xM: 1.45, zM: 0.5 } : p // well inside Metro B equipment envelope!
    )

    const evalRes = evaluateTunnelClearanceEnvelope({
      sectionId: 'K8+400 环#312',
      template: { type: 'circular-shield', radiusM: 2.75, railTopZM: -1.85 },
      clearance: { vehicleType: 'B', curveRadiusM: 400, cantMm: 60, railTopZM: -1.85 },
      epochs: [
        { epochLabel: '初始期', points: ringPts },
        { epochLabel: '第12期', points: encroachedPts }
      ]
    })
    expect(evalRes.epochEvaluations[0]!.equipmentPassed).toBe(true)
    expect(evalRes.latestEvaluation.equipmentPassed).toBe(false)
    expect(evalRes.latestEvaluation.minEquipmentMarginMm).toBeLessThan(0)
    expect(evalRes.latestEvaluation.encroachmentPoints.length).toBeGreaterThanOrEqual(1)
    expect(evalRes.overallPassed).toBe(false)
    expect(evalRes.clearanceSvg).toContain('<svg')
  })

  it('computes 200m Track Quality Index (TQI = sum of 7 sigmas) accurately across multiple units', () => {
    // 400m track (two 200m units): unit 1 low variance (excellent), unit 2 high variance (exceeded)
    const samples = Array.from({ length: 400 }, (_, i) => {
      const m = i * 1.0
      const amp = m < 200 ? 0.5 : 2.8
      return {
        mileageM: m,
        leftProfileMm: amp * Math.sin(i * 0.31),
        rightProfileMm: amp * Math.cos(i * 0.29),
        leftAlignmentMm: amp * Math.sin(i * 0.23),
        rightAlignmentMm: amp * Math.cos(i * 0.27),
        gaugeMm: amp * 0.8 * Math.sin(i * 0.41),
        crossLevelMm: amp * 0.7 * Math.cos(i * 0.37),
        twistMm: amp * 0.6 * Math.sin(i * 0.53)
      }
    })

    const tqi = evaluateTrackTqi200m(samples, { lineClass: 'hsr-350', unitLengthM: 200 })
    expect(tqi.unitCount).toBe(2)
    expect(tqi.units[0]!.grade).toBe('excellent')
    expect(tqi.units[0]!.tqiMm).toBeLessThan(5.0)
    expect(tqi.units[1]!.tqiMm).toBeGreaterThan(11.0)
    expect(tqi.units[1]!.grade).toBe('urgent')
    expect(tqi.exceededUnitCount).toBe(1)
  })
})
