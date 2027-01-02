import { describe, expect, it } from 'vitest'
import {
  evaluatePitBaseStability,
  solveFoundationPitMMethod,
  solveShieldTunnelSettlement,
  solveSlopeStabilitySlices
} from './geotech-monitoring-mechanics.js'
import { MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH } from '../contracts/engineering-report-host.js'

describe('geotech-monitoring-mechanics (Wave A M6 deterministic geotechnical kernel)', () => {
  it('solves shield tunnel Loganathan-Poulos forward & inverse subsurface settlement accurately', () => {
    // 1. Forward prediction at ground surface (z=0) and buried utility depth (z=6m)
    const forwardSurface = solveShieldTunnelSettlement({
      tunnelDiameterM: 6.2,
      axisDepthM: 18,
      evalDepthM: 0,
      poissonRatio: 0.45,
      groundLossPct: 1.5,
      controlLimitMm: 30
    })
    expect(forwardSurface.mode).toBe('forward')
    expect(forwardSurface.maxSettlementMm).toBeGreaterThan(8)
    expect(forwardSurface.maxSettlementMm).toBeLessThan(35)
    expect(forwardSurface.svgChart).toContain('<svg')
    expect(forwardSurface.disclaimer).toBe(MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH)
    expect(forwardSurface.reportFields.length).toBeGreaterThanOrEqual(3)

    // Subsurface target closer to tunnel crown experiences larger settlement than ground surface
    const forwardSubsurface = solveShieldTunnelSettlement({
      tunnelDiameterM: 6.2,
      axisDepthM: 18,
      evalDepthM: 6,
      poissonRatio: 0.45,
      groundLossPct: 1.5
    })
    expect(forwardSubsurface.maxSettlementMm).toBeGreaterThan(forwardSurface.maxSettlementMm)

    // 2. Inverse back-analysis recovers synthetic true ground loss (1.5%) & center shift (0.8m)
    const trueSol = solveShieldTunnelSettlement({
      tunnelDiameterM: 6.2,
      axisDepthM: 18,
      evalDepthM: 0,
      poissonRatio: 0.45,
      groundLossPct: 1.5,
      centerOffsetM: 0.8
    })
    const syntheticObs = trueSol.profileCurve
      .filter((_, i) => i % 4 === 0)
      .map((p) => ({ offsetM: p.offsetM, settlementMm: p.loganathanMm }))

    const inverse = solveShieldTunnelSettlement({
      tunnelDiameterM: 6.2,
      axisDepthM: 18,
      evalDepthM: 0,
      poissonRatio: 0.45,
      observations: syntheticObs
    })
    expect(inverse.mode).toBe('inverse_fitted')
    expect(inverse.groundLossPct).toBeCloseTo(1.5, 1)
    expect(inverse.centerOffsetM).toBeCloseTo(0.8, 1)
    expect(inverse.fitMetrics?.rSquared).toBeGreaterThan(0.995)
    expect(inverse.fitMetrics?.rmseMm).toBeLessThan(0.2)
  })

  it('runs foundation pit m-method FEM forward & servo back-analysis calibrating m to measured inclinometer data', () => {
    const baseSpec = {
      excavationDepthM: 12,
      embedmentDepthM: 10,
      wallEiKnM2PerM: 1.2e6,
      soilUnitWeightKnM3: 18.5,
      cohesionKpa: 12,
      frictionAngleDeg: 18,
      surchargeKpa: 20,
      struts: [
        { depthM: 2.0, stiffnessKnPerM2: 45_000, prestressKnPerM: 80 },
        { depthM: 7.0, stiffnessKnPerM2: 65_000, prestressKnPerM: 120 }
      ]
    }

    // Generate synthetic ground-truth inclinometer measurements at true m = 4200 kN/m^4
    const truth = solveFoundationPitMMethod({
      ...baseSpec,
      initialMKnPerM4: 4200
    })
    expect(truth.mode).toBe('forward')
    expect(truth.maxDeflectionMm).toBeGreaterThan(1)
    expect(truth.strutResults).toHaveLength(2)

    const measuredInclinometer = truth.profile
      .filter((_, idx) => idx % 3 === 0)
      .map((n) => ({ depthM: n.depthM, deflectionMm: n.deflectionMm }))

    // Start back-analysis from wrong initial guess m = 1500 kN/m^4 -> must converge near 4200!
    const back = solveFoundationPitMMethod({
      ...baseSpec,
      initialMKnPerM4: 1500,
      measuredInclinometer
    })
    expect(back.mode).toBe('servo_back_analysis')
    expect(back.calibratedMKnPerM4).toBeGreaterThan(3800)
    expect(back.calibratedMKnPerM4).toBeLessThan(4600)
    expect(back.backAnalysisMetrics?.calibratedRmseMm).toBeLessThan(back.backAnalysisMetrics!.initialRmseMm)
    expect(back.backAnalysisMetrics?.rSquared).toBeGreaterThan(0.99)
    expect(back.svgChart).toContain('<svg')
  })

  it('evaluates JGJ 120 pit base heave (Kb), artesian uplift (Kw), and piping seepage (Kp) stability', () => {
    const safeCase = evaluatePitBaseStability({
      safetyGrade: 1,
      excavationDepthM: 10,
      embedmentDepthM: 12,
      unitWeightAboveKnM3: 18.5,
      unitWeightBelowKnM3: 19.0,
      cohesionKpa: 18,
      frictionAngleDeg: 18,
      surchargeKpa: 20,
      artesianUplift: {
        soilCoverThicknessM: 9.5,
        coverUnitWeightKnM3: 19.0,
        artesianHeadAboveAquiferTopM: 12.0
      },
      pipingSeepage: {
        headDifferenceM: 8.0,
        saturatedUnitWeightKnM3: 19.5,
        cutoffEmbedmentM: 12.0
      }
    })

    expect(safeCase.allPassed).toBe(true)
    expect(safeCase.heave.computedFactor).toBeGreaterThanOrEqual(1.8)
    expect(safeCase.artesianUplift?.computedFactor).toBeGreaterThanOrEqual(1.2)
    expect(safeCase.pipingSeepage?.computedFactor).toBeGreaterThanOrEqual(1.6)
    expect(safeCase.reportFields).toHaveLength(3)

    // High artesian head -> uplift fails (Kw < 1.20)
    const upliftFail = evaluatePitBaseStability({
      safetyGrade: 1,
      excavationDepthM: 14,
      embedmentDepthM: 8,
      unitWeightAboveKnM3: 18.5,
      unitWeightBelowKnM3: 18.5,
      cohesionKpa: 10,
      frictionAngleDeg: 12,
      artesianUplift: {
        soilCoverThicknessM: 5.0,
        coverUnitWeightKnM3: 18.5,
        artesianHeadAboveAquiferTopM: 11.0
      }
    })
    expect(upliftFail.allPassed).toBe(false)
    expect(upliftFail.artesianUplift?.passed).toBe(false)
    expect(upliftFail.artesianUplift?.computedFactor).toBeLessThan(1.0)
  })

  it('solves Swedish & Simplified Bishop slope stability with auto critical circle search per GB 50330', () => {
    const stableSlope = solveSlopeStabilitySlices({
      safetyGrade: 1,
      slopeHeightM: 10,
      slopeAngleDeg: 32,
      unitWeightKnM3: 19.5,
      cohesionKpa: 22,
      frictionAngleDeg: 24,
      porePressureRatioRu: 0.1
    })
    expect(stableSlope.bishopConverged).toBe(true)
    expect(stableSlope.criticalCircle.autoSearched).toBe(true)
    expect(stableSlope.bishopFs).toBeGreaterThanOrEqual(stableSlope.swedishFs * 0.98)
    expect(stableSlope.passed).toBe(true)
    expect(stableSlope.svgChart).toContain('<svg')

    // Higher pore-water pressure (r_u = 0.45) and steeper slope reduces Fs significantly
    const riskySlope = solveSlopeStabilitySlices({
      safetyGrade: 1,
      slopeHeightM: 15,
      slopeAngleDeg: 52,
      unitWeightKnM3: 19.5,
      cohesionKpa: 8,
      frictionAngleDeg: 18,
      porePressureRatioRu: 0.45
    })
    expect(riskySlope.bishopFs).toBeLessThan(stableSlope.bishopFs)
    expect(riskySlope.passed).toBe(false)

    // Ensure slip circle center dot NEVER overlaps the SVG title (y=22) across slope angles
    for (const angle of [20, 35, 50, 60]) {
      const res = solveSlopeStabilitySlices({
        safetyGrade: 1,
        slopeHeightM: 10,
        slopeAngleDeg: angle,
        unitWeightKnM3: 19.5,
        cohesionKpa: 18,
        frictionAngleDeg: 22,
        porePressureRatioRu: 0.15
      })
      const cyMatch = res.svgChart.match(/<circle[^>]*cy="([0-9.]+)"/)
      expect(cyMatch?.[1]).toBeTruthy()
      expect(Number(cyMatch![1])).toBeGreaterThanOrEqual(42)
    }
  })
})
