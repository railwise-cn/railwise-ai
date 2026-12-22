import { describe, expect, it } from 'vitest'
import {
  buildAlignment3dModel,
  computeAlignment3dInverse,
  continuousSToDisplayStation,
  displayStationToContinuousS,
  evaluateAlignment3dForward,
  exportAlignmentToLandXml12,
  importAlignmentFromLandXml12
} from './survey-alignment-3d.js'

describe('survey-alignment-3d', () => {
  it('builds a Multi-JD alignment with asymmetric spirals, reverse curves, cant/widening ramps, and vertical curves', () => {
    const model = buildAlignment3dModel({
      name: 'MetroLine-18-Test',
      stationPrefix: 'DK',
      jdChain: {
        start: { n: 0, e: 0, stationM: 1000 },
        jds: [
          // Right turn with asymmetric spirals Ls1=60m, Ls2=80m, R=500m, cant=90mm, widening=15mm
          { id: 'JD1', n: 400, e: 0, radiusM: 500, spiralInLengthM: 60, spiralOutLengthM: 80, cantMm: 90, wideningMm: 15, transitionType: 'cosine' },
          // Reverse (left) turn with symmetric spirals Ls=70m, R=450m, cant=100mm
          { id: 'JD2', n: 750, e: 300, radiusM: 450, spiralInLengthM: 70, spiralOutLengthM: 70, cantMm: 100, wideningMm: 20, transitionType: 'linear' }
        ],
        end: { n: 1200, e: 250 }
      },
      verticalVpis: [
        { id: 'VPI1', stationM: 1000, elevationM: 10.0 },
        { id: 'VPI2', stationM: 1500, elevationM: 20.0, curveRadiusM: 5000, curveType: 'parabolic' },
        { id: 'VPI3', stationM: 2000, elevationM: 12.5, curveRadiusM: 4000, curveType: 'circular' },
        { id: 'VPI4', stationM: 2600, elevationM: 18.5 }
      ]
    })

    // Expect Straight -> SpiralIn -> Arc -> SpiralOut -> Straight -> SpiralIn -> Arc -> SpiralOut -> Straight
    expect(model.elements.length).toBe(9)
    expect(model.elements.map((e) => e.type)).toEqual([
      'line', 'spiral', 'arc', 'spiral', 'line', 'spiral', 'arc', 'spiral', 'line'
    ])
    // Verify C1 continuity across every element boundary (position < 1e-12 m, azimuth < 1e-12 rad)
    for (let i = 0; i < model.elements.length - 1; i += 1) {
      const a = model.elements[i]!
      const b = model.elements[i + 1]!
      expect(Math.hypot(b.startN - a.endN, b.startE - a.endE)).toBeLessThan(1e-12)
      expect(Math.abs(b.startAzimuthRad - a.endAzimuthRad)).toBeLessThan(1e-12)
    }

    // Verify cosine cant ramp midpoint on JD1 entry spiral equals exactly 50% of cantMm = 45mm
    const sp1 = model.elements[1]!
    const midSp1 = evaluateAlignment3dForward(model, 0.5 * (sp1.startContinuousS + sp1.endContinuousS))
    expect(midSp1.cantMm).toBeCloseTo(45, 8)
    expect(midSp1.wideningMm).toBeCloseTo(7.5, 8)

    // Verify circular curve full cant = 90mm
    const arc1 = model.elements[2]!
    const midArc1 = evaluateAlignment3dForward(model, 0.5 * (arc1.startContinuousS + arc1.endContinuousS))
    expect(midArc1.cantMm).toBeCloseTo(90, 8)
    expect(midArc1.radiusM).toBeCloseTo(500, 6)

    // Verify parabolic & circular vertical curves continuity at BVC/EVC and midpoint elevation
    expect(model.verticalCurves).toHaveLength(2)
    const vcPara = model.verticalCurves[0]!
    const bvcPara = evaluateAlignment3dForward(model, vcPara.bvcStationM)
    expect(bvcPara.gradePermille).toBeCloseTo(20, 6) // +20‰ incoming grade
    const midPara = evaluateAlignment3dForward(model, vcPara.vpiStationM)
    // Parabolic crest drop at VPI = ω*L/8: i1=+0.02, i2=-0.015, ω=-0.035, L=5000*0.035=175m -> Z = 20 - 0.035*175/8 = 19.234375m
    expect(midPara.railElevationM).toBeCloseTo(19.234375, 6)

    const vcCirc = model.verticalCurves[1]!
    const bvcCirc = evaluateAlignment3dForward(model, vcCirc.bvcStationM)
    const evcCirc = evaluateAlignment3dForward(model, vcCirc.evcStationM)
    expect(bvcCirc.gradePermille).toBeCloseTo(-15, 5)
    expect(evcCirc.gradePermille).toBeCloseTo(10, 5)
  })

  it('supports egg-shaped curves (卵形曲线), compound curves (复曲线), and broken chainages (断链)', () => {
    // Egg-shaped curve: R1=800m -> clothoid spiral (R1=800 to R2=350, Ls=90m) -> R2=350m -> compound arc R3=600m
    const model = buildAlignment3dModel({
      name: 'Egg-Compound-Broken',
      stationPrefix: 'DK',
      startStationM: 1000,
      elements: [
        { type: 'line', lengthM: 100, startN: 1000, startE: 500, startAzimuthDeg: 30 },
        { type: 'arc', lengthM: 150, radiusM: 800, turnDirection: 'right', startCantMm: 45, endCantMm: 45 },
        { type: 'spiral', lengthM: 90, startRadiusM: 800, endRadiusM: 350, turnDirection: 'right', startCantMm: 45, endCantMm: 105 },
        { type: 'arc', lengthM: 140, radiusM: 350, turnDirection: 'right', startCantMm: 105, endCantMm: 105 },
        { type: 'arc', lengthM: 120, radiusM: 600, turnDirection: 'right', startCantMm: 60, endCantMm: 60 }
      ],
      stationEquations: [
        // Short chainage: DK1+200 = DK1+235 (-35m jump forward in display label)
        { backStationM: 1200, aheadStationM: 1235, label: 'ShortChainage1' },
        // Long chainage: DK1+450 = DK1+430 (+20m overlap)
        { backStationM: 1450, aheadStationM: 1430, label: 'LongChainage2' }
      ]
    })

    // Egg-shaped spiral parameter A = sqrt(Ls / |1/350 - 1/800|)
    const eggSpiral = model.elements[2]!
    const expectedA = Math.sqrt(90 / Math.abs(1 / 350 - 1 / 800))
    expect(eggSpiral.spiralParameterA).toBeCloseTo(expectedA, 6)

    // Verify broken chainage zone conversions
    const stBefore = continuousSToDisplayStation(model, 1190)
    expect(stBefore.formatted).toBe('DK1+190.000')
    expect(stBefore.zoneIndex).toBe(0)

    const stAfterShort = continuousSToDisplayStation(model, 1210) // 10m past break at 1200 -> 1235 + 10 = 1245
    expect(stAfterShort.displayStationM).toBeCloseTo(1245, 9)
    expect(stAfterShort.formatted).toBe('DK1+245.000')
    expect(displayStationToContinuousS(model, 1245, 1)).toBeCloseTo(1210, 9)

    // Analytic Newton inverse on the egg-shaped spiral with lateral offset -8.5m (left)
    const testS = 1000 + 100 + 150 + 42.345 // inside egg-shaped spiral!
    const fwd = evaluateAlignment3dForward(model, testS, { lateralOffsetM: -8.5 })
    const inv = computeAlignment3dInverse(model, { n: fwd.n, e: fwd.e })

    expect(inv.elementType).toBe('spiral')
    expect(Math.abs(inv.continuousS - testS)).toBeLessThan(1e-5)
    expect(Math.abs(inv.signedOffsetM - -8.5)).toBeLessThan(1e-5)
    expect(inv.side).toBe('left')
    expect(inv.convergenceErrorM).toBeLessThan(1e-8)
  })

  it('converges curved-segment analytic Newton-Raphson inverse to < 1e-5 m (< 0.01 mm) across straight, spiral, and arc segments', () => {
    const model = buildAlignment3dModel({
      name: 'HSR-Inverse-Precision',
      jdChain: {
        start: { n: 3320000, e: 500000, stationM: 0 },
        jds: [
          { id: 'JD1', n: 3320600, e: 500000, radiusM: 600, spiralInLengthM: 120, spiralOutLengthM: 100, cantMm: 120 },
          { id: 'JD2', n: 3321350, e: 500750, radiusM: 800, spiralInLengthM: 140, spiralOutLengthM: 140, cantMm: 95 }
        ],
        end: { n: 3322300, e: 500700 }
      },
      verticalVpis: [
        { stationM: 0, elevationM: 50 },
        { stationM: 800, elevationM: 62, curveRadiusM: 10000 },
        { stationM: 1800, elevationM: 52 }
      ]
    })

    const offsets = [-18.5, -3.25, 0, 4.75, 15.0]
    let maxStationErrM = 0
    let maxOffsetErrM = 0
    let maxElevErrM = 0

    // Sample interior points of EVERY element (lines, entry spirals, arcs, exit spirals)
    for (const el of model.elements) {
      for (const frac of [0.15, 0.5, 0.85]) {
        const trueS = el.startContinuousS + frac * el.lengthM
        for (const offset of offsets) {
          const fwd = evaluateAlignment3dForward(model, trueS, { lateralOffsetM: offset })
          const inv = computeAlignment3dInverse(model, { n: fwd.n, e: fwd.e })

          const sErr = Math.abs(inv.continuousS - trueS)
          const oErr = Math.abs(inv.signedOffsetM - offset)
          const zErr = Math.abs((inv.railElevationM ?? 0) - (fwd.railElevationM ?? 0))

          maxStationErrM = Math.max(maxStationErrM, sErr)
          maxOffsetErrM = Math.max(maxOffsetErrM, oErr)
          maxElevErrM = Math.max(maxElevErrM, zErr)

          expect(sErr).toBeLessThan(1e-5)
          expect(oErr).toBeLessThan(1e-5)
          expect(inv.convergenceErrorM).toBeLessThan(1e-5)
        }
      }
    }

    expect(maxStationErrM).toBeLessThan(1e-6)
    expect(maxOffsetErrM).toBeLessThan(1e-6)
    expect(maxElevErrM).toBeLessThan(1e-6)
  })

  it('round-trips LandXML 1.2 Alignment (Line, Curve, Spiral, Egg-Spiral, StaEquation, ParaCurve, CircCurve) with < 0.1 mm fidelity', () => {
    const original = buildAlignment3dModel({
      name: 'LandXML-RoundTrip-Test',
      startStationM: 500,
      elements: [
        { type: 'line', lengthM: 180, startN: 3100000.123, startE: 480000.456, startAzimuthDeg: 25.5 },
        { type: 'spiral', lengthM: 80, startRadiusM: Infinity, endRadiusM: 500, turnDirection: 'right' },
        { type: 'arc', lengthM: 210, radiusM: 500, turnDirection: 'right' },
        { type: 'spiral', lengthM: 65, startRadiusM: 500, endRadiusM: 900, turnDirection: 'right' },
        { type: 'arc', lengthM: 140, radiusM: 900, turnDirection: 'right' },
        { type: 'spiral', lengthM: 75, startRadiusM: 900, endRadiusM: Infinity, turnDirection: 'right' },
        { type: 'line', lengthM: 150 }
      ],
      verticalVpis: [
        { stationM: 500, elevationM: 12.0 },
        { stationM: 850, elevationM: 19.0, curveLengthM: 140, curveType: 'parabolic' },
        { stationM: 1150, elevationM: 14.5, curveRadiusM: 3500, curveType: 'circular' },
        { stationM: 1400, elevationM: 18.25 }
      ],
      stationEquations: [{ backStationM: 800, aheadStationM: 825, label: 'EQ1' }]
    })

    const xml = exportAlignmentToLandXml12(original)
    expect(xml).toContain('<LandXML')
    expect(xml).toContain('<CoordGeom>')
    expect(xml).toContain('<Spiral')
    expect(xml).toContain('<Curve')
    expect(xml).toContain('<StaEquation')
    expect(xml).toContain('<ParaCurve')
    expect(xml).toContain('<CircCurve')

    const reimported = importAlignmentFromLandXml12(xml)
    expect(reimported.name).toBe(original.name)
    expect(reimported.elements.length).toBe(original.elements.length)
    expect(reimported.stationEquations).toHaveLength(1)
    expect(reimported.verticalVpis).toHaveLength(4)

    let maxPosDiffM = 0
    let maxElevDiffM = 0
    for (let s = original.startContinuousS; s <= original.endContinuousS; s += 15) {
      const a = evaluateAlignment3dForward(original, s)
      const b = evaluateAlignment3dForward(reimported, s)
      maxPosDiffM = Math.max(maxPosDiffM, Math.hypot(a.n - b.n, a.e - b.e))
      maxElevDiffM = Math.max(maxElevDiffM, Math.abs((a.railElevationM ?? 0) - (b.railElevationM ?? 0)))
    }

    // Strict < 0.1 mm (< 1e-4 m) round-trip fidelity!
    expect(maxPosDiffM).toBeLessThan(1e-4)
    expect(maxElevDiffM).toBeLessThan(1e-4)
  })
})
