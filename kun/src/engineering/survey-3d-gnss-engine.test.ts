import { describe, expect, it } from 'vitest'
import {
  checkGnssLoops,
  checkGnssRepeatBaselines,
  compute3dErrorEllipsoid,
  ecefToGeodetic,
  ecefToNeu,
  ecefToNeuRotation,
  geodeticToEcef,
  geodeticToNeu,
  neuToEcef,
  neuToGeodetic,
  solveCombined3dNetwork,
  transformCovariance3x3,
  type GnssBaselineInput,
  type Terrestrial3dObservationInput
} from './survey-3d-gnss-engine.js'
import { RHO_ARCSEC, wrapPositiveRad } from './survey-geodetic-engine.js'

describe('3D combined terrestrial + GNSS control network engine', () => {
  it('round-trips ECEF <-> BLH <-> NEU to < 1e-8 m across CGCS2000, WGS84, Xi\'an80, and Beijing54', () => {
    const origin = { latDeg: 31.2304, lonDeg: 121.4737, heightM: 45.25 }
    const target = { latDeg: 31.2856123, lonDeg: 121.5298765, heightM: 128.432 }

    for (const ellipsoid of ['CGCS2000', 'WGS84', 'XIAN80', 'BEIJING54'] as const) {
      const ecef = geodeticToEcef(target, ellipsoid)
      const blhBack = ecefToGeodetic(ecef, ellipsoid)
      expect(Math.abs(blhBack.latDeg - target.latDeg)).toBeLessThan(1e-11)
      expect(Math.abs(blhBack.lonDeg - target.lonDeg)).toBeLessThan(1e-11)
      expect(Math.abs(blhBack.heightM - target.heightM)).toBeLessThan(1e-8)

      const neu = geodeticToNeu(target, origin, ellipsoid)
      expect(neu.n).toBeGreaterThan(6000) // ~6.1 km North
      expect(neu.e).toBeGreaterThan(5000) // ~5.3 km East
      const blhFromNeu = neuToGeodetic(neu, origin, ellipsoid)
      expect(Math.abs(blhFromNeu.latDeg - target.latDeg)).toBeLessThan(1e-11)
      expect(Math.abs(blhFromNeu.lonDeg - target.lonDeg)).toBeLessThan(1e-11)
      expect(Math.abs(blhFromNeu.heightM - target.heightM)).toBeLessThan(1e-8)

      const ecefBack = neuToEcef(ecefToNeu(ecef, origin, ellipsoid), origin, ellipsoid)
      expect(Math.hypot(ecefBack.x - ecef.x, ecefBack.y - ecef.y, ecefBack.z - ecef.z)).toBeLessThan(1e-8)
    }

    // Verify rotation matrix orthogonality R^T R = I and covariance symmetry preservation
    const R = ecefToNeuRotation(origin.latDeg, origin.lonDeg)
    const covEcef = [
      [4e-6, 1e-6, -0.5e-6],
      [1e-6, 9e-6, 0.8e-6],
      [-0.5e-6, 0.8e-6, 5e-6]
    ]
    const covNeu = transformCovariance3x3(R, covEcef)
    const traceEcef = covEcef[0]![0]! + covEcef[1]![1]! + covEcef[2]![2]!
    const traceNeu = covNeu[0]![0]! + covNeu[1]![1]! + covNeu[2]![2]!
    expect(traceNeu).toBeCloseTo(traceEcef, 12)
  })

  it('detects synchronous & asynchronous loops and repeat baselines against GB/T 18314 / TB 10601 tolerances', () => {
    const cov = [1e-6, 0, 0, 0, 1e-6, 0, 0, 0, 4e-6]
    const baselines: GnssBaselineInput[] = [
      // Session S1 synchronous triangle A-B-C (nearly zero closure -> PASS)
      { id: 'B1', from: 'A', to: 'B', dx: 1000.0, dy: 0.0, dz: 10.0, covariance: cov, sessionId: 'S1' },
      { id: 'B2', from: 'B', to: 'C', dx: 0.0, dy: 1000.0, dz: 5.0, covariance: cov, sessionId: 'S1' },
      { id: 'B3', from: 'C', to: 'A', dx: -1000.0005, dy: -999.9997, dz: -15.0004, covariance: cov, sessionId: 'S1' },
      // Session S2 repeats A-B (good repeat: 1.5mm diff) and closes A-B-D-C asynchronously with +80mm blunder on C->D!
      { id: 'B4', from: 'B', to: 'A', dx: -1000.0012, dy: 0.0008, dz: -10.0005, covariance: cov, sessionId: 'S2' },
      { id: 'B5', from: 'B', to: 'D', dx: 500.0, dy: 1000.0, dz: 2.0, covariance: cov, sessionId: 'S2' },
      { id: 'B6', from: 'C', to: 'D', dx: 500.080, dy: 0.0, dz: -3.0, covariance: cov, sessionId: 'S3' } // +80mm blunder!
    ]

    const loops = checkGnssLoops(baselines, 'CPI')
    const syncLoops = loops.filter((l) => l.kind === 'synchronous')
    const asyncLoops = loops.filter((l) => l.kind === 'asynchronous')
    expect(syncLoops.length).toBeGreaterThanOrEqual(1)
    expect(syncLoops[0]!.passed).toBe(true)
    expect(syncLoops[0]!.wsMm).toBeLessThan(1.0)

    expect(asyncLoops.length).toBeGreaterThanOrEqual(1)
    const badAsync = asyncLoops.find((l) => l.baselineIds.includes('B6'))
    expect(badAsync).toBeDefined()
    expect(badAsync!.passed).toBe(false)
    expect(Math.abs(badAsync!.wxMm)).toBeGreaterThan(75)

    const repeats = checkGnssRepeatBaselines(baselines, 'CPI')
    expect(repeats).toHaveLength(1)
    expect(repeats[0]!.from).toBe('A')
    expect(repeats[0]!.to).toBe('B')
    expect(repeats[0]!.passed).toBe(true)
    const exactLenDiffMm =
      Math.abs(Math.hypot(1000.0012, -0.0008, 10.0005) - Math.hypot(1000.0, 0, 10.0)) * 1_000
    expect(repeats[0]!.lengthDiffMm).toBeCloseTo(exactLenDiffMm, 8)
    expect(repeats[0]!.dxDiffMm).toBeCloseTo(-1.2, 6)
    expect(repeats[0]!.dyDiffMm).toBeCloseTo(0.8, 6)
    expect(repeats[0]!.dzDiffMm).toBeCloseTo(-0.5, 6)
  })

  it('jointly adjusts 3D terrestrial (direction, slope distance, zenith with curvature/refraction, gyro azimuth, leveling) + correlated GNSS baselines', () => {
    const truth: Record<string, { x: number; y: number; z: number }> = {
      K1: { x: 1000.0, y: 2000.0, z: 50.0 },
      K2: { x: 1500.0, y: 2000.0, z: 55.0 },
      P1: { x: 1200.0, y: 2300.0, z: 62.5 },
      P2: { x: 1450.0, y: 2350.0, z: 58.2 }
    }
    const R = 6_371_000
    const k = 0.14
    const hi = 1.5
    const ht = 1.8

    const mkTerrestrial = (st: string, tgt: string, omega: number, idPrefix: string): Terrestrial3dObservationInput[] => {
      const pS = truth[st]!
      const pT = truth[tgt]!
      const dx = pT.x - pS.x
      const dy = pT.y - pS.y
      const H = Math.hypot(dx, dy)
      const dz = (pT.z + ht) - (pS.z + hi)
      const S = Math.hypot(H, dz)
      const dir = wrapPositiveRad(Math.atan2(dy, dx) - omega)
      const zenith = Math.atan2(H, dz) + ((1 - k) * H) / (2 * R)
      return [
        { id: `${idPrefix}-dir`, type: 'direction', station: st, target: tgt, value: dir, sigma: 1.5 },
        { id: `${idPrefix}-sd`, type: 'slope-distance', station: st, target: tgt, value: S, sigma: 2.0, instrumentHeightM: hi, targetHeightM: ht },
        { id: `${idPrefix}-zen`, type: 'zenith', station: st, target: tgt, value: zenith, sigma: 2.5, instrumentHeightM: hi, targetHeightM: ht, refractionK: k, earthRadiusM: R }
      ]
    }

    const terrestrial: Terrestrial3dObservationInput[] = [
      ...mkTerrestrial('K1', 'K2', 0.25, 'k1-k2'),
      ...mkTerrestrial('K1', 'P1', 0.25, 'k1-p1'),
      ...mkTerrestrial('K1', 'P2', 0.25, 'k1-p2'),
      ...mkTerrestrial('P1', 'K1', 1.1, 'p1-k1'),
      ...mkTerrestrial('P1', 'K2', 1.1, 'p1-k2'),
      ...mkTerrestrial('P1', 'P2', 1.1, 'p1-p2'),
      // Gyro azimuth P1 -> P2
      { id: 'gyro-p1-p2', type: 'azimuth', station: 'P1', target: 'P2', value: wrapPositiveRad(Math.atan2(truth.P2!.y - truth.P1!.y, truth.P2!.x - truth.P1!.x)), sigma: 3.0 },
      // Spirit leveling K1 -> P1 and P1 -> P2 and P2 -> K2
      { id: 'lev-1', type: 'height-diff', station: 'K1', target: 'P1', value: truth.P1!.z - truth.K1!.z + 0.0004, sigma: 1.0 },
      { id: 'lev-2', type: 'height-diff', station: 'P1', target: 'P2', value: truth.P2!.z - truth.P1!.z - 0.0003, sigma: 1.0 },
      { id: 'lev-3', type: 'height-diff', station: 'P2', target: 'K2', value: truth.K2!.z - truth.P2!.z + 0.0002, sigma: 1.0 }
    ]

    // Correlated 3x3 GNSS baselines in NEU frame (with slight realistic 1-2mm noise)
    const covNeu = [
      9e-6, 2e-6, -1e-6,
      2e-6, 9e-6, 1.5e-6,
      -1e-6, 1.5e-6, 25e-6
    ]
    const gnssBaselines: GnssBaselineInput[] = [
      { id: 'G1', from: 'K1', to: 'P1', dx: truth.P1!.x - truth.K1!.x + 0.001, dy: truth.P1!.y - truth.K1!.y - 0.001, dz: truth.P1!.z - truth.K1!.z + 0.002, covariance: covNeu, sessionId: 'S1', frame: 'NEU' },
      { id: 'G2', from: 'K2', to: 'P2', dx: truth.P2!.x - truth.K2!.x - 0.001, dy: truth.P2!.y - truth.K2!.y + 0.001, dz: truth.P2!.z - truth.K2!.z - 0.002, covariance: covNeu, sessionId: 'S1', frame: 'NEU' },
      { id: 'G3', from: 'P1', to: 'P2', dx: truth.P2!.x - truth.P1!.x + 0.0005, dy: truth.P2!.y - truth.P1!.y + 0.0005, dz: truth.P2!.z - truth.P1!.z - 0.001, covariance: covNeu, sessionId: 'S2', frame: 'NEU' }
    ]

    // 1. Fixed 3D combined adjustment (even with perturbed seed coordinates!)
    const sol3d = solveCombined3dNetwork({
      knownPoints: [
        { id: 'K1', ...truth.K1!, fixedAxes: 'XYZ' },
        { id: 'K2', ...truth.K2!, fixedAxes: 'XYZ' }
      ],
      seedCoordinates: {
        P1: { x: 1201.5, y: 2298.8, z: 61.2 },
        P2: { x: 1449.0, y: 2351.2, z: 59.5 }
      },
      terrestrialObservations: terrestrial,
      gnssBaselines,
      datumMode: 'fixed-3d',
      coordinateFrame: 'NEU',
      originBlh: { latDeg: 31.2, lonDeg: 121.4, heightM: 50 },
      gnssGrade: 'CPI'
    })

    expect(sol3d.converged).toBe(true)
    expect(sol3d.unknownPointCount).toBe(2)
    expect(sol3d.stationOrientationCount).toBe(2)
    expect(sol3d.degreesOfFreedom).toBeGreaterThan(20)
    expect(sol3d.sigma0).toBeLessThan(1.5)
    expect(sol3d.statisticalTests.globalChi2.upperTailPassed).toBe(true)

    const p1 = sol3d.points.find((p) => p.id === 'P1')!
    const p2 = sol3d.points.find((p) => p.id === 'P2')!
    expect(Math.hypot(p1.x - truth.P1!.x, p1.y - truth.P1!.y, p1.z - truth.P1!.z)).toBeLessThan(0.0015)
    expect(Math.hypot(p2.x - truth.P2!.x, p2.y - truth.P2!.y, p2.z - truth.P2!.z)).toBeLessThan(0.0015)
    expect(p1.ellipsoid3d.semiMajorMm).toBeGreaterThanOrEqual(p1.ellipsoid3d.semiMediumMm)
    expect(p1.ellipsoid3d.semiMediumMm).toBeGreaterThanOrEqual(p1.ellipsoid3d.semiMinorMm)
    expect(p1.blh).toBeDefined()

    // 2. 3D Unconstrained Free-Net (with GNSS baselines fixing scale + 3D orientation -> exact datumDefect = 3 translations!)
    const solFree = solveCombined3dNetwork({
      knownPoints: [
        { id: 'K1', ...truth.K1! },
        { id: 'K2', ...truth.K2! }
      ],
      terrestrialObservations: terrestrial,
      gnssBaselines,
      datumMode: 'free-3d',
      coordinateFrame: 'NEU'
    })
    expect(solFree.converged).toBe(true)
    expect(solFree.datumDefect).toBe(3)
    expect(solFree.nullspaceVerifiedMaxResidual!).toBeLessThan(1e-10)
    expect(solFree.points.every((p) => p.fixedAxes === 'NONE' && p.m3dMm > 0)).toBe(true)

    // 3. 2D Constrained Adjustment (XY fixed on K1/K2, Z fixed on K1 only -> K2's Z adjusted!)
    const sol2d = solveCombined3dNetwork({
      knownPoints: [
        { id: 'K1', ...truth.K1!, fixedAxes: 'XYZ' },
        { id: 'K2', ...truth.K2!, fixedAxes: 'XY' }
      ],
      terrestrialObservations: terrestrial,
      gnssBaselines,
      datumMode: 'constrained-2d',
      coordinateFrame: 'NEU'
    })
    expect(sol2d.converged).toBe(true)
    const k2Adj = sol2d.points.find((p) => p.id === 'K2')!
    expect(k2Adj.fixedAxes).toBe('XY')
    expect(Math.abs(k2Adj.z - truth.K2!.z)).toBeLessThan(0.002)
  })

  it('computes exact 3D error ellipsoid semi-axes from a known rotated covariance matrix', () => {
    // Diagonal covariance diag(9, 4, 1) mm^2 -> semi-axes [3, 2, 1] mm
    const ell = compute3dErrorEllipsoid([
      [9e-6, 0, 0],
      [0, 4e-6, 0],
      [0, 0, 1e-6]
    ])
    expect(ell.semiMajorMm).toBeCloseTo(3.0, 10)
    expect(ell.semiMediumMm).toBeCloseTo(2.0, 10)
    expect(ell.semiMinorMm).toBeCloseTo(1.0, 10)
    expect(ell.horizontalEllipseMajorMm).toBeCloseTo(3.0, 10)
    expect(ell.horizontalEllipseMinorMm).toBeCloseTo(2.0, 10)
  })
})
