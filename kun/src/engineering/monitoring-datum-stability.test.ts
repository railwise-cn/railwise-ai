import { describe, expect, it } from 'vitest'
import {
  evaluateGb50911BenchmarkStability,
  fDistributionCriticalValue,
  runIterativeRobustSTransformation,
  runPelzerGlobalCongruenceTest
} from './monitoring-datum-stability.js'

describe('monitoring-datum-stability (GB 50911, Pelzer F-Test, 2D/3D Robust S-Transformation)', () => {
  it('checks GB 50911 |ΔH| <= 2√2·m0 and isolates a single settled benchmark', () => {
    // m0 = 0.5mm => 2√2·m0 ≈ 1.4142mm
    const res = evaluateGb50911BenchmarkStability({
      epoch1Label: '2026-01 初始网',
      epoch2Label: '2026-06 复测网',
      m0Mm: 0.5,
      epoch1: [
        { pointId: 'BM01', elevationM: 12.4500 },
        { pointId: 'BM02', elevationM: 14.1200 },
        { pointId: 'BM03', elevationM: 11.8800 },
        { pointId: 'BM04', elevationM: 13.0500 }
      ],
      epoch2: [
        { pointId: 'BM01', elevationM: 12.4502 }, // +0.2mm stable
        { pointId: 'BM02', elevationM: 14.1197 }, // -0.3mm stable
        { pointId: 'BM03', elevationM: 11.8768 }, // -3.2mm UNSTABLE!
        { pointId: 'BM04', elevationM: 13.0501 }  // +0.1mm stable
      ]
    })

    expect(res.globalLimitMm).toBeCloseTo(1.4142, 3)
    expect(res.allStable).toBe(false)
    expect(res.unstablePointIds).toEqual(['BM03'])
    expect(res.stablePointIds).toEqual(['BM01', 'BM02', 'BM04'])
  })

  it('computes accurate F critical values and Pelzer global congruence F-test across epochs', () => {
    // Textbook sanity check: F_{0.95}(5, 20) ≈ 2.7109
    expect(fDistributionCriticalValue(5, 20, 0.05)).toBeCloseTo(2.7109, 2)

    // Congruent case: small noise within sigma = 1.0mm
    const congruent = runPelzerGlobalCongruenceTest({
      alpha: 0.05,
      epochs: [
        { epochLabel: 'E0', coordinates: [0, 0, 100, 0, 100, 100], sigmas: [1, 1, 1, 1, 1, 1], s0: 1.0, degreesOfFreedom: 12 },
        { epochLabel: 'E1', coordinates: [0.3, -0.2, 100.4, 0.1, 99.8, 100.3], sigmas: [1, 1, 1, 1, 1, 1], s0: 1.0, degreesOfFreedom: 12 }
      ]
    })
    expect(congruent.overallCongruent).toBe(true)
    expect(congruent.primaryTest.fStatistic).toBeLessThan(congruent.primaryTest.fCritical)
    expect(congruent.primaryTest.pValue).toBeGreaterThan(0.05)

    // Deformed case: one point shifted by 8mm
    const nonCongruent = runPelzerGlobalCongruenceTest({
      alpha: 0.05,
      epochs: [
        { epochLabel: 'E0', coordinates: [0, 0, 100, 0, 100, 100], sigmas: [1, 1, 1, 1, 1, 1], s0: 1.0, degreesOfFreedom: 12 },
        { epochLabel: 'E1', coordinates: [0.2, -0.1, 108.0, 0.2, 99.9, 100.1], sigmas: [1, 1, 1, 1, 1, 1], s0: 1.0, degreesOfFreedom: 12 }
      ]
    })
    expect(nonCongruent.overallCongruent).toBe(false)
    expect(nonCongruent.primaryTest.fStatistic).toBeGreaterThan(nonCongruent.primaryTest.fCritical)
    expect(nonCongruent.primaryTest.pValue).toBeLessThan(0.01)
  })

  it('runs iterative 2D and 3D robust S-transformation to automatically isolate moved datum points and recover exact datum shift', () => {
    // 5 datum points in 3D: global rigid shift tx=+3mm, ty=-2mm, tz=+1.5mm; point CP-4 moved an extra (-12mm, +8mm, -5mm)
    const base3d = [
      { pointId: 'CP-1', xM: 0, yM: 0, zM: 10, sigmaMm: 0.8 },
      { pointId: 'CP-2', xM: 200, yM: 0, zM: 12, sigmaMm: 0.8 },
      { pointId: 'CP-3', xM: 200, yM: 150, zM: 11, sigmaMm: 0.8 },
      { pointId: 'CP-4', xM: 0, yM: 150, zM: 9, sigmaMm: 0.8 },
      { pointId: 'CP-5', xM: 100, yM: 75, zM: 14, sigmaMm: 0.8 }
    ]
    const epoch2 = base3d.map((p) => ({
      ...p,
      xM: p.xM + 0.003 + (p.pointId === 'CP-4' ? -0.012 : 0),
      yM: p.yM - 0.002 + (p.pointId === 'CP-4' ? 0.008 : 0),
      zM: p.zM + 0.0015 + (p.pointId === 'CP-4' ? -0.005 : 0)
    }))

    const res3d = runIterativeRobustSTransformation({
      dimension: '3d',
      epoch1: base3d,
      epoch2
    })
    expect(res3d.unstablePointIds).toEqual(['CP-4'])
    expect(res3d.stablePointIds).toEqual(['CP-1', 'CP-2', 'CP-3', 'CP-5'])
    expect(res3d.transformParameters.txMm).toBeCloseTo(3.0, 1)
    expect(res3d.transformParameters.tyMm).toBeCloseTo(-2.0, 1)
    expect(res3d.transformParameters.tzMm).toBeCloseTo(1.5, 1)
    expect(res3d.stableRmseMm).toBeLessThan(0.2)

    // 2D S-transformation check
    const res2d = runIterativeRobustSTransformation({
      dimension: '2d',
      epoch1: base3d,
      epoch2
    })
    expect(res2d.unstablePointIds).toEqual(['CP-4'])
    expect(res2d.stableRmseMm).toBeLessThan(0.2)
  })
})
