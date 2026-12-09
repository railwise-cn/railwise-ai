import { describe, expect, it } from 'vitest'
import {
  buildPresetControlNetwork,
  predictTunnelBreakthroughError,
  preestimateControlNetwork,
  RHO_ARCSEC
} from './survey-network-preestimation.js'

describe('survey-network-preestimation', () => {
  it('matches exact closed-form analytical solution for single equilateral angular forward intersection', () => {
    const S = 500 // metres
    const mBeta = 2.0 // arcsec
    const res = preestimateControlNetwork({
      knownPoints: [
        { id: 'A', x: 0, y: 0 },
        { id: 'B', x: 0, y: S }
      ],
      unknownPoints: [{ id: 'P', x: (Math.sqrt(3) / 2) * S, y: 0.5 * S }],
      observations: [
        { type: 'angle', from: 'A', to: 'B', target: 'P', rounds: 1 },
        { type: 'angle', from: 'B', to: 'A', target: 'P', rounds: 1 }
      ],
      instrumentSpec: {
        angleSigmaArcsec: mBeta,
        distanceConstMm: 1,
        distancePpm: 1
      }
    })

    expect(res.valid).toBe(true)
    expect(res.rankDeficient).toBe(false)
    expect(res.points).toHaveLength(1)

    const unitMm = (mBeta / RHO_ARCSEC) * S * 1_000
    const expectedMx = Math.SQRT2 * unitMm
    const expectedMy = Math.sqrt(2 / 3) * unitMm
    const expectedMp = Math.sqrt(8 / 3) * unitMm

    const pt = res.points[0]!
    expect(pt.pointId).toBe('P')
    expect(pt.mxMm).toBeCloseTo(expectedMx, 2)
    expect(pt.myMm).toBeCloseTo(expectedMy, 2)
    expect(pt.mpMm).toBeCloseTo(expectedMp, 2)
    expect(pt.errorEllipse?.majorMm).toBeCloseTo(expectedMx, 2)
    expect(pt.errorEllipse?.minorMm).toBeCloseTo(expectedMy, 2)
    expect(pt.errorEllipse?.azimuthDeg).toBeCloseTo(0, 1)

    // 4 rounds must reduce standard errors by exactly sqrt(4) = 2x
    const res4 = preestimateControlNetwork({
      knownPoints: [
        { id: 'A', x: 0, y: 0 },
        { id: 'B', x: 0, y: S }
      ],
      unknownPoints: [{ id: 'P', x: (Math.sqrt(3) / 2) * S, y: 0.5 * S }],
      observations: [
        { type: 'angle', from: 'A', to: 'B', target: 'P', rounds: 4 },
        { type: 'angle', from: 'B', to: 'A', target: 'P', rounds: 4 }
      ],
      instrumentSpec: { angleSigmaArcsec: mBeta }
    })
    expect(res4.points[0]!.mpMm).toBeCloseTo(expectedMp / 2, 2)
  })

  it('matches exact closed-form straight cantilevered traverse longitudinal and lateral errors', () => {
    const n = 4
    const d = 250
    const L = n * d
    const mBeta = 2.0
    const distConstMm = 2.0

    const res = preestimateControlNetwork({
      knownPoints: [
        { id: 'BS', x: -d, y: 0 },
        { id: 'P0', x: 0, y: 0 }
      ],
      unknownPoints: [
        { id: 'P1', x: d, y: 0 },
        { id: 'P2', x: 2 * d, y: 0 },
        { id: 'P3', x: 3 * d, y: 0 },
        { id: 'P4', x: 4 * d, y: 0 }
      ],
      observations: [
        { type: 'angle', from: 'P0', to: 'BS', target: 'P1', rounds: 1 },
        { type: 'angle', from: 'P1', to: 'P0', target: 'P2', rounds: 1 },
        { type: 'angle', from: 'P2', to: 'P1', target: 'P3', rounds: 1 },
        { type: 'angle', from: 'P3', to: 'P2', target: 'P4', rounds: 1 },
        { type: 'distance', from: 'P0', to: 'P1', rounds: 1 },
        { type: 'distance', from: 'P1', to: 'P2', rounds: 1 },
        { type: 'distance', from: 'P2', to: 'P3', rounds: 1 },
        { type: 'distance', from: 'P3', to: 'P4', rounds: 1 }
      ],
      instrumentSpec: {
        angleSigmaArcsec: mBeta,
        distanceConstMm: distConstMm,
        distancePpm: 0
      }
    })

    expect(res.valid).toBe(true)
    const p4 = res.points.find((p) => p.pointId === 'P4')!
    const expectedMx = Math.sqrt(n) * distConstMm
    const expectedMy = (mBeta / RHO_ARCSEC) * L * 1_000 * Math.sqrt(((n + 1) * (2 * n + 1)) / (6 * n))

    expect(p4.mxMm).toBeCloseTo(expectedMx, 2)
    expect(p4.myMm).toBeCloseTo(expectedMy, 2)
    expect(res.weakestPoint?.pointId).toBe('P4')
  })

  it('matches exact closed-form two-heading tunnel lateral error m_q = (m_β/ρ)*L*√((n+1)(n+2)/(12n))', () => {
    const L = 2_000
    const n = 10
    const mBeta = 2.0

    const res = predictTunnelBreakthroughError({
      tunnelLengthM: L,
      headingMode: 'two-heading',
      legCount: n,
      angleErrorArcsec: mBeta,
      surfaceControlLateralMm: 0,
      shaftTransferMethod: 'portal-direct',
      shaftAzimuthErrorArcsec: 0,
      shaftCenteringErrorMm: 0,
      distanceConstMm: 2,
      distancePpm: 2,
      gyroEdgeCount: 0
    })

    const expectedMq = (mBeta / RHO_ARCSEC) * L * 1_000 * Math.sqrt(((n + 1) * (n + 2)) / (12 * n))
    expect(res.m_q_underground_angle).toBeCloseTo(expectedMq, 2)
    expect(res.m_q_underground_dist).toBe(0)
    expect(res.m_q_total).toBeCloseTo(expectedMq, 2)
  })

  it('matches exact closed-form 1D leveling precision on symmetric attached route', () => {
    const res = preestimateControlNetwork({
      networkKind: 'leveling',
      knownPoints: [
        { id: 'BM1', height: 10.0 },
        { id: 'BM2', height: 10.5 }
      ],
      unknownPoints: [{ id: 'P1', height: 10.25 }],
      observations: [
        { type: 'height-difference', from: 'BM1', to: 'P1', lengthKm: 1.0, rounds: 1 },
        { type: 'height-difference', from: 'P1', to: 'BM2', lengthKm: 1.0, rounds: 1 }
      ],
      instrumentSpec: { levelingSigmaMmPerKm: 1.0 },
      heightGradeId: 'leveling-grade-2'
    })

    expect(res.valid).toBe(true)
    expect(res.networkKind).toBe('leveling')
    expect(res.degreesOfFreedom).toBe(1)
    expect(res.points[0]!.mhMm).toBeCloseTo(Math.SQRT1_2, 3)
    expect(res.gradeCompliance?.passed).toBe(true)
  })

  it('cleanly detects rank-deficient geometry and identifies unconstrained points', () => {
    // 2D plane with an unconstrained point P_ISO
    const planeDeficient = preestimateControlNetwork({
      knownPoints: [
        { id: 'K1', x: 0, y: 0 },
        { id: 'K2', x: 100, y: 0 }
      ],
      unknownPoints: [
        { id: 'P1', x: 50, y: 80 },
        { id: 'P_ISO', x: 200, y: 200 }
      ],
      observations: [
        { type: 'distance', from: 'K1', to: 'P1' },
        { type: 'distance', from: 'K2', to: 'P1' }
      ],
      instrumentSpec: { angleSigmaArcsec: 1, distanceConstMm: 1, distancePpm: 1 }
    })

    expect(planeDeficient.valid).toBe(false)
    expect(planeDeficient.rankDeficient).toBe(true)
    expect(planeDeficient.unconstrainedPointIds).toContain('P_ISO')
    expect(planeDeficient.diagnostics.length).toBeGreaterThan(0)

    // 1D leveling with disconnected point
    const levelDeficient = preestimateControlNetwork({
      networkKind: 'leveling',
      knownPoints: [{ id: 'BM1', height: 20 }],
      unknownPoints: [
        { id: 'H1', height: 21 },
        { id: 'H_ISO', height: 22 }
      ],
      observations: [{ type: 'height-difference', from: 'BM1', to: 'H1', lengthKm: 0.5 }],
      instrumentSpec: { levelingSigmaMmPerKm: 1.0 }
    })

    expect(levelDeficient.valid).toBe(false)
    expect(levelDeficient.rankDeficient).toBe(true)
    expect(levelDeficient.unconstrainedPointIds).toEqual(['H_ISO'])
  })

  it('validates built-in metro, HSR CPIII, and grade-2 leveling presets and flags degraded specs', () => {
    const metro = preestimateControlNetwork(buildPresetControlNetwork('metro-traverse').input)
    expect(metro.valid).toBe(true)
    expect(metro.gradeCompliance?.passed).toBe(true)
    expect(metro.weakestPoint?.mpMm).toBeLessThan(15)

    const cpiii = preestimateControlNetwork(buildPresetControlNetwork('hsr-cpiii').input)
    expect(cpiii.valid).toBe(true)
    expect(cpiii.gradeCompliance?.passed).toBe(true)
    expect(cpiii.weakestAdjacentPair?.adjacentMpMm).toBeLessThanOrEqual(1.0)

    const level2 = preestimateControlNetwork(buildPresetControlNetwork('grade2-leveling').input)
    expect(level2.valid).toBe(true)
    expect(level2.gradeCompliance?.passed).toBe(true)

    // Degrade CPIII instrument to 5" & 10mm so compliance fails with actionable recommendations
    const degradedCpiiiInput = buildPresetControlNetwork('hsr-cpiii').input
    const degraded = preestimateControlNetwork({
      ...degradedCpiiiInput,
      instrumentSpec: {
        angleSigmaArcsec: 5.0,
        directionSigmaArcsec: 5.0,
        distanceConstMm: 10.0,
        distancePpm: 5.0
      }
    })
    expect(degraded.valid).toBe(true)
    expect(degraded.gradeCompliance?.passed).toBe(false)
    expect(degraded.recommendations.length).toBeGreaterThan(0)
  })

  it('computes tunnel breakthrough error budget, gyro what-if sensitivity table, and curved-tunnel distance impact', () => {
    const res = predictTunnelBreakthroughError({
      tunnelLengthM: 2_000,
      headingMode: 'single-heading',
      breakthroughLimitLateralMm: 50,
      breakthroughLimitVerticalMm: 25,
      surfaceControlLateralMm: 15,
      shaftTransferMethod: 'gyro-theodolite',
      shaftAzimuthErrorArcsec: 8,
      gyroAzimuthErrorArcsec: 5,
      legCount: 10,
      angleErrorArcsec: 2.5,
      distanceConstMm: 2,
      distancePpm: 2,
      gyroEdgeCount: 0,
      surfaceLevelMm: 10,
      shaftDepthTransferMm: 4,
      undergroundLevelSigmaMmPerKm: 2.0,
      undergroundLevelLengthKm: 2.0
    })

    // Exact sum-of-squares checks
    const expectedMq = Math.hypot(
      res.m_q_surface,
      res.m_q_shaft,
      res.m_q_underground_angle,
      res.m_q_underground_dist
    )
    expect(res.m_q_total).toBeCloseTo(expectedMq, 1)

    const expectedMhUnder = 2.0 * Math.sqrt(2.0)
    const expectedMh = Math.hypot(10, 4, expectedMhUnder)
    expect(res.m_h_underground).toBeCloseTo(expectedMhUnder, 2)
    expect(res.m_h_total).toBeCloseTo(expectedMh, 2)
    expect(res.verticalPassed).toBe(true)

    // At 0 gyro edges, 2000 m metro tunnel with 8" shaft fails 50 mm limit
    expect(res.lateralPassed).toBe(false)
    expect(res.whatIfGyroTable).toHaveLength(4)
    expect(res.whatIfGyroTable.map((r) => r.gyroEdgeCount)).toEqual([0, 1, 2, 3])
    // Strictly decreasing lateral error as gyro edges increase
    for (let i = 1; i < res.whatIfGyroTable.length; i += 1) {
      expect(res.whatIfGyroTable[i]!.m_q_total).toBeLessThan(res.whatIfGyroTable[i - 1]!.m_q_total)
    }
    expect(res.recommendedMinGyroEdges).toBe(2)
    expect(res.whatIfGyroTable[2]!.lateralPassed).toBe(true)

    // Curved tunnel must produce non-zero lateral distance error m_q_underground_dist
    const curved = predictTunnelBreakthroughError({
      tunnelLengthM: 1_200,
      curveRadiusM: 350,
      legCount: 8,
      distanceConstMm: 2,
      distancePpm: 2
    })
    expect(curved.m_q_underground_dist).toBeGreaterThan(0)
  })
})
