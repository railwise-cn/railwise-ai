import { describe, expect, it } from 'vitest'
import {
  GEODETIC_ELLIPSOIDS,
  GEODETIC_RHO_ARCSEC,
  computeEllipsoidRadii,
  computeGaussDirectionReduction,
  computeGaussDistanceReduction,
  computeMeridianConvergence,
  designEngineeringCoordinateSystem,
  ellipsoidalToNormalHeight,
  meridianArcLength,
  normalToEllipsoidalHeight,
  projectEngineeringForward,
  projectEngineeringInverse,
  projectGaussForwardExact,
  resolveGeodeticEllipsoid,
  type GeodeticEllipsoidId
} from './survey-geodesy-projection.js'

describe('survey-geodesy-projection', () => {
  it('verifies Gauss-Krüger direction reduction (t - T) against exact ellipsoidal meridian geodesic to < 0.005 arcsec', () => {
    // Along a constant meridian L = L0 + 1.5° (y ~ 144 km East of central meridian),
    // the geodesic IS the meridian itself! Its exact plane tangent azimuth at P1 is T_12 = -γ(B1),
    // and the Gauss plane chord azimuth is t_12 = atan2(y2 - y1, x2 - x1).
    const ell = GEODETIC_ELLIPSOIDS.CGCS2000
    const L0 = 120
    const L = 121.5
    const B1 = 30.0
    const B2 = 30.25 // ~27.7 km North

    const p1 = projectGaussForwardExact(B1, L, L0, ell)
    const p2 = projectGaussForwardExact(B2, L, L0, ell)
    const gamma1 = computeMeridianConvergence(B1, L, L0, ell).gammaRad
    const gamma2 = computeMeridianConvergence(B2, L, L0, ell).gammaRad

    const exactChord12 = Math.atan2(p2.y - p1.y, p2.x - p1.x)
    const exactTangent12 = -gamma1
    const exactDelta12ArcSec = (exactChord12 - exactTangent12) * GEODETIC_RHO_ARCSEC

    // Reverse P2 -> P1: tangent along meridian going South is π - γ(B2)
    const exactChord21 = Math.atan2(p1.y - p2.y, p1.x - p2.x)
    const exactTangent21 = Math.PI - gamma2
    let revDiff = exactChord21 - exactTangent21
    while (revDiff > Math.PI) revDiff -= 2 * Math.PI
    while (revDiff < -Math.PI) revDiff += 2 * Math.PI
    const exactDelta21ArcSec = revDiff * GEODETIC_RHO_ARCSEC

    const reduced = computeGaussDirectionReduction({
      from: p1,
      to: p2,
      ellipsoid: 'CGCS2000',
      falseEastingM: 0
    })

    // Going North East of L0 -> t_12 - T_12 < 0
    expect(reduced.delta12ArcSec).toBeLessThan(0)
    expect(reduced.reverseDelta21ArcSec).toBeGreaterThan(0)
    expect(Math.abs(reduced.delta12ArcSec - exactDelta12ArcSec)).toBeLessThan(0.005)
    expect(Math.abs(reduced.reverseDelta21ArcSec - exactDelta21ArcSec)).toBeLessThan(0.005)
    // Higher-order term is physically meaningful (~0.01" at 144 km from L0)
    expect(Math.abs(reduced.higherOrderArcSec)).toBeGreaterThan(0.0005)
  })

  it('verifies exact Gauss distance projection deformation S_proj = S_0(1 + ym^2/2Rm^2 + dy^2/24Rm^2 + ym^4/24Rm^4)', () => {
    const ell = GEODETIC_ELLIPSOIDS.CGCS2000
    const L0 = 120
    const L = 121.5
    const B1 = 30.0
    const B2 = 30.1 // ~11.08 km along meridian

    const p1 = projectGaussForwardExact(B1, L, L0, ell)
    const p2 = projectGaussForwardExact(B2, L, L0, ell)
    const exactEllipsoidDist =
      meridianArcLength((B2 * Math.PI) / 180, ell) - meridianArcLength((B1 * Math.PI) / 180, ell)
    const exactProjectedChord = Math.hypot(p2.x - p1.x, p2.y - p1.y)

    const res = computeGaussDistanceReduction({
      distanceM: exactEllipsoidDist,
      y1M: p1.y,
      y2M: p2.y,
      meanLatitudeDeg: 0.5 * (B1 + B2),
      azimuthDeg: 0,
      ellipsoid: 'CGCS2000',
      groundNormalHeightM: 0,
      heightAnomalyM: 0,
      offsetElevationM: 0
    })

    // Projected distance matches exact Gauss plane chord to sub-millimeter over 11 km at 144 km from L0!
    expect(Math.abs(res.projectedDistanceM - exactProjectedChord)).toBeLessThan(0.001)
    // At ~144 km off central meridian, Gauss stretch is ~255 ppm (~25.5 cm/km >> 2.5 cm/km spec!)
    expect(res.totalDeformationCmPerKm).toBeGreaterThan(20)
    expect(res.withinSpec).toBe(false)
  })

  it('handles height anomaly ζ separation and arbitrary L0 + offset elevation surface round-trip < 1e-6 m across all 4 ellipsoids', () => {
    const ellipsoids: GeodeticEllipsoidId[] = ['CGCS2000', 'WGS84', 'Beijing54', 'Xian80']
    expect(normalToEllipsoidalHeight(1890.5, -24.3)).toBeCloseTo(1866.2, 10)
    expect(ellipsoidalToNormalHeight(1866.2, -24.3)).toBeCloseTo(1890.5, 10)

    for (const ellipsoid of ellipsoids) {
      expect(resolveGeodeticEllipsoid(ellipsoid).id).toBe(ellipsoid)
      const config = {
        ellipsoid,
        centralMeridianDeg: 102.75,
        offsetElevationM: 1890.0, // Plateau metro (e.g. Kunming) offset elevation surface
        heightAnomalyM: -24.5,
        falseEastingM: 500_000,
        falseNorthingM: 0
      }

      const samples = [
        { latitudeDeg: 25.042312, longitudeDeg: 102.712345, normalHeightM: 1892.3 },
        { latitudeDeg: 25.185678, longitudeDeg: 102.985432, normalHeightM: 1915.0 },
        { latitudeDeg: 31.230416, longitudeDeg: 103.521004, normalHeightM: 1875.5 }
      ]

      for (const sample of samples) {
        const fwd = projectEngineeringForward(sample, config)
        const inv = projectEngineeringInverse(
          { x: fwd.x, y: fwd.y, normalHeightM: fwd.normalHeightM },
          config
        )
        const fwd2 = projectEngineeringForward(
          { latitudeDeg: inv.latitudeDeg, longitudeDeg: inv.longitudeDeg, normalHeightM: inv.normalHeightM },
          config
        )
        const roundTripErrM = Math.hypot(fwd2.x - fwd.x, fwd2.y - fwd.y)
        expect(roundTripErrM).toBeLessThan(1e-6)
        expect(Math.abs(inv.latitudeDeg - sample.latitudeDeg)).toBeLessThan(1e-10)
        expect(Math.abs(inv.longitudeDeg - sample.longitudeDeg)).toBeLessThan(1e-10)
        expect(inv.ellipsoidalHeightM).toBeCloseTo(sample.normalHeightM - 24.5, 10)
      }
    }
  })

  it('designs an independent plateau metro engineering CRS reducing deformation from >29 cm/km to strictly < 2.5 cm/km', () => {
    // Plateau rail corridor around H = 1900m, spanning ~25 km East-West
    const corridorPoints = [
      { id: 'S01', latitudeDeg: 25.01, longitudeDeg: 102.60, normalHeightM: 1885 },
      { id: 'S02', latitudeDeg: 25.04, longitudeDeg: 102.72, normalHeightM: 1900 },
      { id: 'S03', latitudeDeg: 25.08, longitudeDeg: 102.85, normalHeightM: 1925 }
    ]

    // Baseline on standard CGCS2000 3-deg zone (L0 = 102°, Hp = 0): huge height deformation (-29.8 cm/km)
    const baseline = projectEngineeringForward(corridorPoints[1]!, {
      ellipsoid: 'CGCS2000',
      centralMeridianDeg: 102,
      offsetElevationM: 0,
      heightAnomalyM: -24.0
    })
    expect(Math.abs(baseline.lengthDeformationCmPerKm)).toBeGreaterThan(20)
    expect(baseline.withinSpec25CmPerKm).toBe(false)

    // Optimized independent engineering CRS (arbitrary L0 + minimax offset elevation surface Hp)
    const designed = designEngineeringCoordinateSystem({
      ellipsoid: 'CGCS2000',
      heightAnomalyM: -24.0,
      points: corridorPoints
    })

    expect(designed.withinSpec).toBe(true)
    expect(designed.maxAbsDeformationCmPerKm).toBeLessThan(2.5)
    expect(designed.maxAbsDeformationCmPerKm).toBeLessThan(0.5)
    expect(designed.pointDiagnostics.every((p) => p.withinSpec)).toBe(true)

    // Verify radii helper returns physically consistent M < Rm < N
    const r = computeEllipsoidRadii(25.04, 'CGCS2000', 45)
    expect(r.meridianRadiusM).toBeLessThan(r.meanRadiusRm)
    expect(r.meanRadiusRm).toBeLessThan(r.primeVerticalRadiusM)
  })
})
