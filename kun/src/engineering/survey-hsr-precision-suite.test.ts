import { describe, expect, it } from 'vitest'
import { HEIGHT_GRADE_STANDARDS, PLANE_GRADE_STANDARDS } from './survey-grade-standards.js'
import { auditHsrCpiiiLayoutAndTieRules, parseHsrPointCode } from './survey-hsr-network-rules.js'
import {
  applyMeteorologicalCorrectionsToPlaneObservations,
  checkCpiiiLevelingLoopDiscrepancies,
  checkCpiiiThirdSideCosineDiscrepancy,
  checkReciprocalDistances,
  computeAtmosphericPpm,
  mergeSplitGroupStationDirections,
  solveBridgeTrigElevationTransfer
} from './survey-hsr-precheck-and-trig.js'
import {
  solveRigorousPlaneNetwork,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'
import {
  buildRemeasurementHomogeneousUpdatePlan,
  evaluateIndependentProjectionDeformation,
  evaluateSectionOverlapAndBuildTieConstraints,
  solveDualProjectionZoneCoordinates
} from './survey-section-overlap-and-zone.js'
import { evaluateCoordinateComparison } from './survey-report-templates.js'
import { renderRelativePrecisionChartPng } from './survey-network-png.js'

function buildSyntheticCpiiiObservations(params: {
  pairCount: number
  stationCount: number
  injectBlunder?: { stationId: string; targetId: string; distBiasMm: number }
}) {
  const trueCoords = new Map<string, { x: number; y: number; role: 'known' | 'station' | 'unknown' }>()
  // Standard 7-digit CPIII points: 0125301..01253NN (longitudinal spacing 60 m, transverse ±4.2 m)
  for (let p = 0; p < params.pairCount; p += 1) {
    const x = p * 60.0
    const leftId = `01253${String(p * 2 + 1).padStart(2, '0')}`
    const rightId = `01253${String(p * 2 + 2).padStart(2, '0')}`
    trueCoords.set(leftId, { x, y: -4.2, role: 'unknown' })
    trueCoords.set(rightId, { x: x + 0.4, y: 4.2, role: 'unknown' }) // 0.4m <= 3.0m pair offset
  }
  // Upper-order CPII known points near ends
  trueCoords.set('CPII01', { x: -20, y: 18.0, role: 'known' })
  trueCoords.set('CPII02', { x: (params.pairCount - 1) * 60 + 20, y: -18.0, role: 'known' })

  const observations: PlaneObservationInput[] = []
  for (let s = 0; s < params.stationCount; s += 1) {
    const stId = `Z0125${String(s + 1).padStart(2, '0')}`
    const sx = s * 60.0 + 30.0
    const sy = 0.0
    trueCoords.set(stId, { x: sx, y: sy, role: 'station' })
    const oriOffset = 0.35 + s * 0.11

    // Sight nearby CPIII pairs within 140m + nearby CPII
    const visibleTargets: string[] = []
    for (const [tid, tc] of trueCoords) {
      if (tc.role === 'station') continue
      const d = Math.hypot(tc.x - sx, tc.y - sy)
      if ((tc.role === 'unknown' && d <= 135) || (tc.role === 'known' && d <= 180)) {
        visibleTargets.push(tid)
      }
    }
    visibleTargets.sort()
    if (visibleTargets.length === 0) continue
    const zeroTarget = trueCoords.get(visibleTargets[0]!)!
    const zeroAz = Math.atan2(zeroTarget.y - sy, zeroTarget.x - sx)

    for (const tid of visibleTargets) {
      const tc = trueCoords.get(tid)!
      const dx = tc.x - sx
      const dy = tc.y - sy
      const az = Math.atan2(dy, dx)
      const rawDir = ((az - zeroAz + oriOffset - oriOffset) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
      let dist = Math.hypot(dx, dy)
      if (
        params.injectBlunder &&
        params.injectBlunder.stationId === stId &&
        params.injectBlunder.targetId === tid
      ) {
        dist += params.injectBlunder.distBiasMm / 1_000
      }
      observations.push({
        id: `${stId}-dir-${tid}`,
        type: 'direction',
        station: stId,
        target: tid,
        value: rawDir
      })
      observations.push({
        id: `${stId}-dist-${tid}`,
        type: 'distance',
        station: stId,
        target: tid,
        value: dist
      })
    }
  }

  return { trueCoords, observations }
}

describe('HSR Precision Surveying Full Suite (TB 10601 & Four Design Institutes)', () => {
  it('includes CP0, CPI, CPII, CPII Long-Tunnel Grade-2, and HSR CPIII Precision Leveling standards', () => {
    expect(PLANE_GRADE_STANDARDS['hsr-cp0-gps'].maxAdjacentRelativeErrorMm).toBe(20)
    expect(PLANE_GRADE_STANDARDS['hsr-cpi-gps'].maxAdjacentRelativeErrorMm).toBe(10)
    expect(PLANE_GRADE_STANDARDS['hsr-cpii-traverse'].traverseRelativeClosureDenom).toBe(55_000)
    expect(PLANE_GRADE_STANDARDS['hsr-cpii-tunnel-grade2'].traverseRelativeClosureDenom).toBe(80_000)
    expect(PLANE_GRADE_STANDARDS['cpiii-1sec'].freeDirResidualLimitArcSec).toBe(3.0)
    expect(PLANE_GRADE_STANDARDS['cpiii-1sec'].constrainedTieDirResidualLimitArcSec).toBe(4.0)

    const hsrLvl = HEIGHT_GRADE_STANDARDS['hsr-cpiii-precision-leveling']
    expect(hsrLvl.closurePerSqrtKmMm).toBe(8.0)
    expect(hsrLvl.leftRightRoutePerSqrtKmMm).toBe(6.0)
    expect(hsrLvl.maxAccidentalPerKmMm).toBe(2.0)
    expect(hsrLvl.maxFullPerKmMm).toBe(4.0)
    expect(hsrLvl.minBenchmarkCount).toBe(3)
  })

  it('parses national 7-digit CPIII point & station codes and audits layout/tie compliance', () => {
    const pLeft = parseHsrPointCode('0125301')
    const pRight = parseHsrPointCode('0125302')
    const st = parseHsrPointCode('Z012503')
    expect(pLeft.codeStandard).toBe('tb10601-7digit')
    expect(pLeft.railSide).toBe('left')
    expect(pRight.railSide).toBe('right')
    expect(st.inferredRole).toBe('free-station')

    const { trueCoords, observations } = buildSyntheticCpiiiObservations({ pairCount: 8, stationCount: 7 })
    const points = [...trueCoords.entries()].map(([id, c]) => ({
      id,
      x: c.x,
      y: c.y,
      role: c.role
    }))
    const audit = auditHsrCpiiiLayoutAndTieRules({
      points,
      planeKnownPoints: [
        { id: 'CPII01', x: -20, y: 18 },
        { id: 'CPII02', x: 440, y: -18 }
      ],
      planeObservations: observations
    })
    expect(audit.pairCount).toBe(8)
    expect(audit.maxPairMileageDiffM).toBeLessThanOrEqual(3.0)
    expect(audit.maxCpiiiSightDistanceM).toBeLessThanOrEqual(180)
    expect(audit.minInteriorStationRedundancy).toBeGreaterThanOrEqual(3)
    expect(audit.overallPassed).toBe(true)
  })

  it('pinpoints single-station prism-seating blunder via CPIII Third-Side Cosine Check', () => {
    const clean = buildSyntheticCpiiiObservations({ pairCount: 7, stationCount: 6 })
    const cleanCheck = checkCpiiiThirdSideCosineDiscrepancy({ observations: clean.observations })
    expect(cleanCheck.passed).toBe(true)
    expect(cleanCheck.maxSpreadMm).toBeLessThan(0.05)

    const blundered = buildSyntheticCpiiiObservations({
      pairCount: 7,
      stationCount: 6,
      injectBlunder: { stationId: 'Z012503', targetId: '0125305', distBiasMm: 4.5 }
    })
    const blunderCheck = checkCpiiiThirdSideCosineDiscrepancy({ observations: blundered.observations })
    expect(blunderCheck.passed).toBe(false)
    expect(blunderCheck.exceededPairCount).toBeGreaterThan(0)
    expect(blunderCheck.suspectBlunders[0]?.stationId).toBe('Z012503')
    expect(blunderCheck.suspectBlunders[0]?.suspectTargetId).toBe('0125305')
  })

  it('computes atmospheric ppm, merges split-group directions, checks reciprocal distances & bridge trig height', () => {
    // At Leica standard 12°C, 1013.25 hPa, 60% RH -> ~0 ppm; at 32°C, 980 hPa -> positive ppm
    const stdPpm = computeAtmosphericPpm({ temperatureC: 12, pressureHpa: 1013.25, humidityPct: 60 })
    const hotPpm = computeAtmosphericPpm({ temperatureC: 32, pressureHpa: 980, humidityPct: 60 })
    expect(Math.abs(stdPpm)).toBeLessThan(1.0)
    expect(hotPpm).toBeGreaterThan(25)

    const meteoApplied = applyMeteorologicalCorrectionsToPlaneObservations({
      observations: [{ id: 'd1', type: 'distance', station: 'S1', target: 'P1', value: 100.0 }],
      stationMeteo: [{ stationId: 'S1', temperatureC: 32, pressureHpa: 980 }]
    })
    expect(meteoApplied.correctedObservations[0]!.value).toBeGreaterThan(100.0025)

    const merged = mergeSplitGroupStationDirections(
      {
        groupId: 'G1',
        stationId: 'Z01',
        zeroTargetId: 'P1',
        observations: [
          { id: '1', type: 'direction', station: 'Z01', target: 'P1', value: 0 },
          { id: '2', type: 'direction', station: 'Z01', target: 'P2', value: 1.0 },
          { id: '3', type: 'distance', station: 'Z01', target: 'P2', value: 60.0 }
        ]
      },
      {
        groupId: 'G2',
        stationId: 'Z01',
        zeroTargetId: 'P1',
        observations: [
          { id: '4', type: 'direction', station: 'Z01', target: 'P1', value: 0 },
          { id: '5', type: 'direction', station: 'Z01', target: 'P2', value: 1.000004 },
          { id: '6', type: 'direction', station: 'Z01', target: 'P3', value: 2.1 }
        ]
      }
    )
    expect(merged.passed).toBe(true)
    expect(merged.mergedObservations.some((o) => o.target === 'P3')).toBe(true)

    const recip = checkReciprocalDistances({
      observations: [
        { id: 'f', type: 'distance', station: 'A', target: 'B', value: 500.0 },
        { id: 'b', type: 'distance', station: 'B', target: 'A', value: 500.0012 }
      ],
      gradePreset: 'hsr-cpii-traverse'
    })
    expect(recip.passed).toBe(true)

    const bridgeTrig = solveBridgeTrigElevationTransfer({
      fromId: 'BM_PIER',
      toId: 'CPII_DECK',
      rounds: [
        {
          roundNo: 1,
          backsightSlopeDistM: 60.0,
          backsightZenithDeg: 95.0,
          backsightPrismHeightM: 1.3,
          foresightSlopeDistM: 60.0,
          foresightZenithDeg: 75.0,
          foresightPrismHeightM: 1.3
        },
        {
          roundNo: 2,
          backsightSlopeDistM: 60.0004,
          backsightZenithDeg: 95.0001,
          backsightPrismHeightM: 1.3,
          foresightSlopeDistM: 59.9998,
          foresightZenithDeg: 75.0,
          foresightPrismHeightM: 1.3
        }
      ]
    })
    expect(bridgeTrig.passed).toBe(true)
    expect(bridgeTrig.meanDeltaHeightM).toBeGreaterThan(20.5)
    expect(bridgeTrig.interRoundSpreadMm).toBeLessThanOrEqual(2.0)

    const lvlLoop = checkCpiiiLevelingLoopDiscrepancies({
      observations: [
        { id: 'r1', from: '0125301', to: '0125302', deltaHeightM: 0.0100, routeLengthKm: 0.01 },
        { id: 'l', from: '0125301', to: '0125303', deltaHeightM: 0.1200, routeLengthKm: 0.06 },
        { id: 'r', from: '0125302', to: '0125304', deltaHeightM: 0.1204, routeLengthKm: 0.06 },
        { id: 'r2', from: '0125303', to: '0125304', deltaHeightM: 0.0106, routeLengthKm: 0.01 }
      ]
    })
    expect(lvlLoop.leftRightSegmentCount).toBe(1)
    expect(lvlLoop.passed).toBe(true)
  })

  it('verifies >=6-pair section overlap, dual-projection-zone coordinates, TB 10601 remeasurement & TSDI PNG chart', () => {
    const { trueCoords, observations } = buildSyntheticCpiiiObservations({ pairCount: 15, stationCount: 14 })
    const knownPoints = [
      { id: 'CPII01', x: -20, y: 18 },
      { id: 'CPII02', x: 860, y: -18 }
    ]
    const sol = solveRigorousPlaneNetwork({
      knownPoints,
      observations,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      enableHvce: true
    })
    expect(sol.converged).toBe(true)
    expect(sol.tb10601ResidualCheck?.passed).toBe(true)

    // Adjacent section overlap check (12 points = 6 pairs with sub-mm difference)
    const prevSectionPts = sol.points
      .filter((p) => p.role === 'unknown')
      .slice(0, 12)
      .map((p, idx) => ({
        id: p.id,
        x: p.x + (idx % 2 === 0 ? 0.0008 : -0.0007),
        y: p.y + 0.0006
      }))
    const overlap = evaluateSectionOverlapAndBuildTieConstraints({
      previousSectionPoints: prevSectionPts,
      planeSolution: sol,
      tiePairCount: 2
    })
    expect(overlap).not.toBeNull()
    expect(overlap!.countPassed).toBe(true)
    expect(overlap!.diffPassed).toBe(true)
    expect(overlap!.recommendedPlanarTiePoints).toHaveLength(4)

    // Dual projection zone (>800 m span)
    const dualZone = solveDualProjectionZoneCoordinates({
      zone1: { zoneLabel: '第一投影带(114°E)', knownPoints },
      zone2: {
        zoneLabel: '第二投影带(114°30′E)',
        knownPoints: knownPoints.map((k) => ({ id: k.id, x: k.x + 12.345, y: k.y + 500_000 }))
      },
      observations
    })
    expect(dualZone.overlapLengthPassed).toBe(true)
    expect(dualZone.commonPointCount).toBe(32)

    const projDef = evaluateIndependentProjectionDeformation({
      meanEastingYM: 518_000,
      falseEastingM: 500_000,
      meanGroundHeightM: 45,
      projectionSurfaceHeightM: 40
    })
    expect(projDef.passed).toBe(true)

    // Re-measurement exceeded segment & homogeneous interpolation update
    const refWithLocalShift = sol.points
      .filter((p) => p.role === 'unknown')
      .map((p, idx) => ({
        id: p.id,
        x: idx >= 12 && idx <= 15 ? p.x + 0.0045 : p.x + 0.0003, // 4.5mm > 3.0mm TB10601 limit!
        y: p.y
      }))
    const cmp = evaluateCoordinateComparison({
      referencePoints: refWithLocalShift,
      planeSolution: sol,
      mode: 're-measurement',
      tolerancePreset: 'cpiii-tb10601'
    })
    expect(cmp).not.toBeNull()
    expect(cmp!.planarPointLimitMm).toBe(3.0)
    expect(cmp!.passed).toBe(false)

    const homoPlan = buildRemeasurementHomogeneousUpdatePlan({
      comparisonSummary: cmp!,
      referencePoints: refWithLocalShift,
      planeObservations: observations
    })
    expect(homoPlan).not.toBeNull()
    expect(homoPlan!.exceededPointIds).toHaveLength(4)
    expect(homoPlan!.updatedPlaneSolution?.converged).toBe(true)

    // TSDI Relative Precision Chart PNG
    const pngChart = renderRelativePrecisionChartPng({
      samples: sol.relativeEdges.slice(0, 12).map((e) => ({
        label: `${e.from}-${e.to}`,
        mdpMm: e.mdpMm,
        mdxMm: e.mdxMm,
        mdyMm: e.mdyMm
      })),
      limitMm: 1.0
    })
    expect(pngChart.pngBytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(pngChart.passed).toBe(true)
    void trueCoords
  })
})
