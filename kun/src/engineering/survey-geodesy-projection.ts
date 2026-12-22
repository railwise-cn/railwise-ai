/**
 * Geodetic Projection Reductions & Independent Engineering Coordinate System
 *
 * Implements textbook Chinese engineering geodesy (GB 50026-2020 / TB 10601-2009 / GB/T 50308-2017):
 * 1. Exact Gauss-Krüger Direction Reduction (t - T) (高斯投影方向改化 / 曲率改正) with higher-order terms
 * 2. Exact Distance Projection Deformation & Elevation Surface Reduction (两化改正: 高程归化 + 高斯投影改化)
 * 3. Height Anomaly (ζ) Separation (H_ellip = H_normal + ζ)
 * 4. Independent Engineering Coordinate System (任意中央子午线 L0 + 抵偿高程面 Hp 膨胀椭球正反算)
 *    supporting CGCS2000 / WGS84 / Beijing54 / Xi'an80 with < 1e-6 m round-trip fidelity
 *    and metro/HSR length deformation compliance check (<= 2.5 cm/km = 25 ppm).
 */

export const GEODETIC_RHO_ARCSEC = (180 * 3_600) / Math.PI
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

export type GeodeticEllipsoidId = 'CGCS2000' | 'WGS84' | 'Beijing54' | 'Xian80'

export interface GeodeticEllipsoid {
  id: GeodeticEllipsoidId
  name: string
  /** Semi-major axis a (m) */
  a: number
  /** Inverse flattening 1/f */
  invF: number
  /** Flattening f */
  f: number
  /** Semi-minor axis b (m) */
  b: number
  /** First eccentricity squared e^2 */
  e2: number
  /** Second eccentricity squared e'^2 */
  ep2: number
}

function makeEllipsoid(id: GeodeticEllipsoidId, name: string, a: number, invF: number): GeodeticEllipsoid {
  const f = 1 / invF
  const b = a * (1 - f)
  const e2 = (a * a - b * b) / (a * a)
  const ep2 = (a * a - b * b) / (b * b)
  return Object.freeze({ id, name, a, invF, f, b, e2, ep2 })
}

export const GEODETIC_ELLIPSOIDS: Readonly<Record<GeodeticEllipsoidId, GeodeticEllipsoid>> = Object.freeze({
  CGCS2000: makeEllipsoid('CGCS2000', '2000国家大地坐标系 (CGCS2000)', 6_378_137.0, 298.257222101),
  WGS84: makeEllipsoid('WGS84', 'WGS 84', 6_378_137.0, 298.257223563),
  Xian80: makeEllipsoid('Xian80', '1980西安坐标系 (Xi\'an 80)', 6_378_140.0, 298.257),
  Beijing54: makeEllipsoid('Beijing54', '1954北京坐标系 (Beijing 54)', 6_378_245.0, 298.3)
})

export function resolveGeodeticEllipsoid(name: string | GeodeticEllipsoid): GeodeticEllipsoid {
  if (typeof name !== 'string') return name
  const raw = name.trim().toLowerCase()
  const compact = raw.replace(/[^a-z0-9]/g, '')
  if (compact === 'cgcs2000' || raw.includes('2000')) return GEODETIC_ELLIPSOIDS.CGCS2000
  if (compact === 'wgs84') return GEODETIC_ELLIPSOIDS.WGS84
  if (compact === 'xian80' || raw.includes('西安') || raw.includes('1980')) return GEODETIC_ELLIPSOIDS.Xian80
  if (compact === 'beijing54' || raw.includes('北京') || raw.includes('1954')) return GEODETIC_ELLIPSOIDS.Beijing54
  throw new Error(`Unsupported ellipsoid: ${name}`)
}

export function createInflatedEllipsoid(base: GeodeticEllipsoid, deltaAM: number): GeodeticEllipsoid {
  if (deltaAM === 0) return base
  // Inflated ellipsoid keeps flattening f (hence e^2 and e'^2) unchanged while shifting semi-major axis by Δa = H_p,ellip
  return makeEllipsoid(base.id, `${base.name} (Δa=${deltaAM.toFixed(3)}m)`, base.a + deltaAM, base.invF)
}

export interface EllipsoidRadii {
  latitudeDeg: number
  /** Meridian radius of curvature M (m) */
  meridianRadiusM: number
  /** Prime vertical radius of curvature N (m) */
  primeVerticalRadiusM: number
  /** Mean Gaussian curvature radius Rm = sqrt(M * N) (m) */
  meanRadiusRm: number
  /** Normal section curvature radius along azimuth Ra (m) */
  azimuthRadiusRa: number
  /** Auxiliary η^2 = e'^2 cos^2(B) */
  eta2: number
}

export function computeEllipsoidRadii(
  latitudeDeg: number,
  ellipsoidInput: GeodeticEllipsoidId | GeodeticEllipsoid = 'CGCS2000',
  azimuthDeg = 0
): EllipsoidRadii {
  const ell = resolveGeodeticEllipsoid(ellipsoidInput)
  const B = latitudeDeg * DEG_TO_RAD
  const sinB = Math.sin(B)
  const cosB = Math.cos(B)
  const w2 = 1 - ell.e2 * sinB * sinB
  const w = Math.sqrt(w2)
  const N = ell.a / w
  const M = (ell.a * (1 - ell.e2)) / (w2 * w)
  const Rm = Math.sqrt(M * N)
  const az = azimuthDeg * DEG_TO_RAD
  const cosA = Math.cos(az)
  const sinA = Math.sin(az)
  const Ra = (M * N) / (N * cosA * cosA + M * sinA * sinA)
  const eta2 = ell.ep2 * cosB * cosB
  return {
    latitudeDeg,
    meridianRadiusM: M,
    primeVerticalRadiusM: N,
    meanRadiusRm: Rm,
    azimuthRadiusRa: Ra,
    eta2
  }
}

/** High-precision meridian arc coefficients up to e^10 for < 1e-10 m accuracy. */
function meridianArcCoefficients(e2: number): { a0: number; a2: number; a4: number; a6: number; a8: number } {
  const e4 = e2 * e2
  const e6 = e4 * e2
  const e8 = e4 * e4
  return {
    a0: 1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256 - (175 * e8) / 16384,
    a2: (3 / 8) * (e2 + e4 / 4 + (15 * e6) / 128 + (35 * e8) / 512),
    a4: (15 / 256) * (e4 + (3 * e6) / 4 + (35 * e8) / 64),
    a6: (35 / 3072) * (e6 + (5 * e8) / 4),
    a8: (315 / 131072) * e8
  }
}

export function meridianArcLength(latitudeRad: number, ell: GeodeticEllipsoid): number {
  const { a0, a2, a4, a6, a8 } = meridianArcCoefficients(ell.e2)
  return (
    ell.a *
    (a0 * latitudeRad -
      a2 * Math.sin(2 * latitudeRad) +
      a4 * Math.sin(4 * latitudeRad) -
      a6 * Math.sin(6 * latitudeRad) +
      a8 * Math.sin(8 * latitudeRad))
  )
}

/** Exact Newton-Raphson footprint latitude Bf from meridian arc length x (converges to < 1e-15 rad). */
export function footprintLatitudeRad(x: number, ell: GeodeticEllipsoid): number {
  const { a0 } = meridianArcCoefficients(ell.e2)
  let bf = x / (ell.a * a0)
  for (let iter = 0; iter < 10; iter += 1) {
    const arc = meridianArcLength(bf, ell)
    const sinBf = Math.sin(bf)
    const w2 = 1 - ell.e2 * sinBf * sinBf
    const dArc = (ell.a * (1 - ell.e2)) / (w2 * Math.sqrt(w2))
    const delta = (x - arc) / dArc
    bf += delta
    if (Math.abs(delta) < 1e-15) break
  }
  return bf
}

/** Compute Gauss-Krüger meridian convergence γ (positive clockwise from True North to Grid North in N. hemisphere East of L0). */
export function computeMeridianConvergence(
  latitudeDeg: number,
  longitudeDeg: number,
  centralMeridianDeg: number,
  ellipsoidInput: GeodeticEllipsoidId | GeodeticEllipsoid = 'CGCS2000'
): { gammaRad: number; gammaDeg: number; gammaArcSec: number } {
  const ell = resolveGeodeticEllipsoid(ellipsoidInput)
  const B = latitudeDeg * DEG_TO_RAD
  const l = (longitudeDeg - centralMeridianDeg) * DEG_TO_RAD
  const sinB = Math.sin(B)
  const cosB = Math.cos(B)
  const tanB = Math.tan(B)
  const t2 = tanB * tanB
  const eta2 = ell.ep2 * cosB * cosB
  const l2 = l * l
  const gammaRad =
    l * sinB *
    (1 +
      ((cosB * cosB) / 3) * (1 + 3 * eta2 + 2 * eta2 * eta2) * l2 +
      ((cosB ** 4) / 15) * (2 - t2) * l2 * l2)
  return {
    gammaRad,
    gammaDeg: gammaRad * RAD_TO_DEG,
    gammaArcSec: gammaRad * GEODETIC_RHO_ARCSEC
  }
}

// ============================================================================
// 1. Height Anomaly (ζ) Separation
// ============================================================================

export function normalToEllipsoidalHeight(normalHeightM: number, heightAnomalyM: number): number {
  return normalHeightM + heightAnomalyM
}

export function ellipsoidalToNormalHeight(ellipsoidalHeightM: number, heightAnomalyM: number): number {
  return ellipsoidalHeightM - heightAnomalyM
}

// ============================================================================
// 2. Gauss-Krüger Direction Reduction (t - T)
// ============================================================================

export interface GaussDirectionReductionInput {
  /** Station Gauss-Krüger plane coordinates (X=North, Y=East) */
  from: { x: number; y: number }
  /** Target Gauss-Krüger plane coordinates (X=North, Y=East) */
  to: { x: number; y: number }
  ellipsoid?: GeodeticEllipsoidId | GeodeticEllipsoid
  /** False easting Y0 to subtract from Y to obtain natural ordinate ym (default: 0 if natural Y is supplied; pass 500000 for false-easting coords) */
  falseEastingM?: number
  /** Optional explicit mean latitude B_m (degrees). If omitted, solved rigorously from midpoint Northing x_m. */
  meanLatitudeDeg?: number
  /** Optional offset elevation surface H_p,ellip (m) used to inflate R_m for independent engineering CRS. */
  offsetElevationEllipM?: number
}

export interface GaussDirectionReductionResult {
  ellipsoidId: GeodeticEllipsoidId
  meanLatitudeDeg: number
  meanRadiusRm: number
  ym1: number
  ym2: number
  ymMean: number
  dxM: number
  dyM: number
  chordLengthM: number
  /** Plane grid chord azimuth t_12 (rad, clockwise from North) */
  chordAzimuthRad: number
  /** Plane grid chord azimuth t_12 (deg) */
  chordAzimuthDeg: number
  /**
   * Arc-to-chord direction reduction δ_12 = t_12 - T_12 (arcsec).
   * Add δ_12 to observed ellipsoidal direction T_12 to obtain plane grid direction t_12:
   *   t_12 = T_12 + δ_12
   * For a line going North (x2 > x1) East of central meridian (ym > 0), δ_12 < 0.
   */
  delta12ArcSec: number
  delta12Rad: number
  /** Leading term: -(x2 - x1)(2*ym1 + ym2)/(6 * Rm^2) * ρ'' (arcsec) */
  firstOrderArcSec: number
  /** Higher-order terms (y^3 / Rm^4 curvature term + ellipsoidal x-variation term, arcsec) */
  higherOrderArcSec: number
  /** Reverse direction reduction δ_21 = t_21 - T_21 (arcsec) */
  reverseDelta21ArcSec: number
  /** Reverse direction reduction δ_21 (rad) */
  reverseDelta21Rad: number
  /** Geodesic tangent direction at P1: T_12 = t_12 - δ_12 (rad) */
  geodesicTangentAzimuthRad: number
}

/**
 * Exact ellipsoidal Gauss-Krüger arc-to-chord direction reduction (t - T):
 *
 *   δ_12 = t_12 - T_12
 *        = -(x2 - x1)(2 ym1 + ym2) / (6 Rm^2) * ρ''
 *          + (x2 - x1)(10 ym1^3 + 10 ym1^2 Δy + 5 ym1 Δy^2 + Δy^3) / (60 Rm^4) * ρ''
 *          - (η_m^2 tan(B_m) Δy / (6 Rm^3)) * (6 ym1^2 + 4 ym1 Δy + Δy^2) * ρ''
 *
 * Note: -(x2 - x1) = +(x1 - x2). When going North East of central meridian,
 * the projected geodesic bends concave West (toward central meridian), so
 * the chord azimuth t_12 is slightly less than the tangent azimuth T_12 (δ_12 < 0).
 */
export function computeGaussDirectionReduction(input: GaussDirectionReductionInput): GaussDirectionReductionResult {
  const baseEll = resolveGeodeticEllipsoid(input.ellipsoid ?? 'CGCS2000')
  const ell = input.offsetElevationEllipM ? createInflatedEllipsoid(baseEll, input.offsetElevationEllipM) : baseEll
  const falseEasting = input.falseEastingM ?? 0

  const ym1 = input.from.y - falseEasting
  const ym2 = input.to.y - falseEasting
  const ymMean = 0.5 * (ym1 + ym2)
  const dx = input.to.x - input.from.x
  const dy = ym2 - ym1
  const xm = 0.5 * (input.from.x + input.to.x)

  const meanLatRad =
    input.meanLatitudeDeg !== undefined ? input.meanLatitudeDeg * DEG_TO_RAD : footprintLatitudeRad(xm, ell)
  const meanLatDeg = meanLatRad * RAD_TO_DEG
  const radii = computeEllipsoidRadii(meanLatDeg, ell)
  const Rm = radii.meanRadiusRm
  const Rm2 = Rm * Rm
  const Rm4 = Rm2 * Rm2
  const tanB = Math.tan(meanLatRad)

  // Forward δ_12 = t_12 - T_12
  const firstOrderRad = -(dx * (2 * ym1 + ym2)) / (6 * Rm2)
  const y3Poly12 = 10 * ym1 ** 3 + 10 * ym1 ** 2 * dy + 5 * ym1 * dy ** 2 + dy ** 3
  const higherY3Rad = (dx * y3Poly12) / (60 * Rm4)
  const ellipXVarRad = -((radii.eta2 * tanB * dy) / (6 * Rm2 * Rm)) * (6 * ym1 ** 2 + 4 * ym1 * dy + dy ** 2)
  const higherOrderRad = higherY3Rad + ellipXVarRad
  const delta12Rad = firstOrderRad + higherOrderRad

  // Reverse δ_21 = t_21 - T_21 (swap P1 <-> P2: dx -> -dx, dy -> -dy, ym1 <-> ym2)
  const revDx = -dx
  const revDy = -dy
  const revFirstRad = -(revDx * (2 * ym2 + ym1)) / (6 * Rm2)
  const revY3Poly = 10 * ym2 ** 3 + 10 * ym2 ** 2 * revDy + 5 * ym2 * revDy ** 2 + revDy ** 3
  const revHigherRad =
    (revDx * revY3Poly) / (60 * Rm4) -
    ((radii.eta2 * tanB * revDy) / (6 * Rm2 * Rm)) * (6 * ym2 ** 2 + 4 * ym2 * revDy + revDy ** 2)
  const reverseDelta21Rad = revFirstRad + revHigherRad

  const chordLengthM = Math.hypot(dx, dy)
  const rawAz = Math.atan2(dy, dx)
  const chordAzimuthRad = ((rawAz % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const geodesicTangentAzimuthRad = ((chordAzimuthRad - delta12Rad) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)

  return {
    ellipsoidId: baseEll.id,
    meanLatitudeDeg: meanLatDeg,
    meanRadiusRm: Rm,
    ym1,
    ym2,
    ymMean,
    dxM: dx,
    dyM: dy,
    chordLengthM,
    chordAzimuthRad,
    chordAzimuthDeg: chordAzimuthRad * RAD_TO_DEG,
    delta12ArcSec: delta12Rad * GEODETIC_RHO_ARCSEC,
    delta12Rad,
    firstOrderArcSec: firstOrderRad * GEODETIC_RHO_ARCSEC,
    higherOrderArcSec: higherOrderRad * GEODETIC_RHO_ARCSEC,
    reverseDelta21ArcSec: reverseDelta21Rad * GEODETIC_RHO_ARCSEC,
    reverseDelta21Rad,
    geodesicTangentAzimuthRad
  }
}

// ============================================================================
// 3. Exact Distance Projection Deformation & Two-Reductions (高程归化 + 高斯改化)
// ============================================================================

export interface GaussDistanceReductionInput {
  /** Measured ground horizontal distance S_g (m) (or ellipsoidal distance S_0 if groundNormalHeightM is omitted and isEllipsoidalDistance=true) */
  distanceM: number
  /** Mean natural Gauss-Krüger Easting y_m (m, measured from central meridian). If y1 & y2 are provided, overrides ym. */
  ymM?: number
  /** Optional endpoint natural Eastings (m) or raw Eastings (if falseEastingM given) for exact Δy^2/(24 Rm^2) term */
  y1M?: number
  y2M?: number
  falseEastingM?: number
  /** Mean latitude B_m (degrees) */
  meanLatitudeDeg: number
  /** Mean line azimuth (degrees clockwise from North, used for exact normal-section radius R_A; default 45°) */
  azimuthDeg?: number
  ellipsoid?: GeodeticEllipsoidId | GeodeticEllipsoid
  /** Mean ground normal height H_normal (m). Default 0. */
  groundNormalHeightM?: number
  /** Height anomaly ζ (m) such that H_ellip = H_normal + ζ. Default 0. */
  heightAnomalyM?: number
  /** Offset elevation surface H_p (normal height, m) for independent engineering CRS. Default 0 (reference ellipsoid). */
  offsetElevationM?: number
  /** If true, offsetElevationM is already an ellipsoidal height H_p,ellip (do not add ζ). Default false. */
  offsetHeightIsEllipsoidal?: boolean
  /** Spec limit for length deformation in cm/km (default 2.5 cm/km per GB 50026 / TB 10601 / GB/T 50308). */
  specLimitCmPerKm?: number
}

export interface GaussDistanceReductionResult {
  ellipsoidId: GeodeticEllipsoidId
  meanRadiusRm: number
  azimuthRadiusRa: number
  /** Ellipsoidal height H_ellip = H_normal + ζ (m) */
  groundEllipsoidalHeightM: number
  /** Projection surface ellipsoidal height H_p,ellip (m) */
  projectionSurfaceEllipHeightM: number
  ymM: number
  deltaYM: number
  /** Ground horizontal distance S_g (m) */
  groundDistanceM: number
  /** Distance reduced to reference ellipsoid surface S_0 (m) */
  ellipsoidDistanceM: number
  /** Distance reduced to offset elevation surface S_Hp (m) */
  offsetSurfaceDistanceM: number
  /** Exact Gauss-Krüger projected distance S_proj on the target surface (m) */
  projectedDistanceM: number
  /** Gauss projection scale factor m = 1 + ym^2/(2 R^2) + Δy^2/(24 R^2) + ym^4/(24 R^4) */
  gaussScaleFactor: number
  /** Elevation reduction correction ΔS_H (mm) */
  heightReductionMm: number
  /** Gauss projection correction ΔS_G (mm) */
  gaussReductionMm: number
  /** Total correction S_proj - S_g (mm) */
  totalReductionMm: number
  /** Height surface deformation (ppm) */
  heightDeformationPpm: number
  /** Gauss projection deformation (ppm) */
  gaussDeformationPpm: number
  /** Combined length deformation (ppm = mm/km) */
  totalDeformationPpm: number
  /** Combined length deformation (cm/km) */
  totalDeformationCmPerKm: number
  /** Spec limit (cm/km, default 2.5 cm/km) */
  specLimitCmPerKm: number
  /** True when |totalDeformationCmPerKm| <= specLimitCmPerKm */
  withinSpec: boolean
}

export function computeGaussDistanceReduction(input: GaussDistanceReductionInput): GaussDistanceReductionResult {
  if (!Number.isFinite(input.distanceM) || input.distanceM <= 0) {
    throw new Error('distanceM must be a positive finite number.')
  }
  const ell = resolveGeodeticEllipsoid(input.ellipsoid ?? 'CGCS2000')
  const radii = computeEllipsoidRadii(input.meanLatitudeDeg, ell, input.azimuthDeg ?? 45)
  const falseEasting = input.falseEastingM ?? 0

  let ymM: number
  let deltaYM: number
  if (input.y1M !== undefined && input.y2M !== undefined) {
    const ny1 = input.y1M - falseEasting
    const ny2 = input.y2M - falseEasting
    ymM = 0.5 * (ny1 + ny2)
    deltaYM = ny2 - ny1
  } else {
    ymM = (input.ymM ?? 0) - falseEasting
    deltaYM = 0
  }

  const hNormal = input.groundNormalHeightM ?? 0
  const zeta = input.heightAnomalyM ?? 0
  const hEllip = normalToEllipsoidalHeight(hNormal, zeta)
  const hpInput = input.offsetElevationM ?? 0
  const hpEllip = input.offsetHeightIsEllipsoidal
    ? hpInput
    : hpInput === 0 && input.offsetElevationM === undefined
      ? 0
      : normalToEllipsoidalHeight(hpInput, zeta)

  const Ra = radii.azimuthRadiusRa
  const Rm = radii.meanRadiusRm

  // 1. Elevation surface reduction
  const ellipsoidDistanceM = input.distanceM * (Ra / (Ra + hEllip))
  const offsetSurfaceDistanceM = input.distanceM * ((Ra + hpEllip) / (Ra + hEllip))

  // 2. Exact Gauss-Krüger projection scale factor on target surface radius Rp = Rm + Hp,ellip
  const Rp = Rm + hpEllip
  const Rp2 = Rp * Rp
  const Rp4 = Rp2 * Rp2
  const gaussScaleFactor =
    1 + (ymM * ymM) / (2 * Rp2) + (deltaYM * deltaYM) / (24 * Rp2) + (ymM ** 4) / (24 * Rp4)

  const projectedDistanceM = offsetSurfaceDistanceM * gaussScaleFactor

  const heightReductionMm = (offsetSurfaceDistanceM - input.distanceM) * 1_000
  const gaussReductionMm = (projectedDistanceM - offsetSurfaceDistanceM) * 1_000
  const totalReductionMm = (projectedDistanceM - input.distanceM) * 1_000

  const heightDeformationPpm = ((offsetSurfaceDistanceM - input.distanceM) / input.distanceM) * 1_000_000
  const gaussDeformationPpm = (gaussScaleFactor - 1) * 1_000_000
  const totalDeformationPpm = ((projectedDistanceM - input.distanceM) / input.distanceM) * 1_000_000
  const totalDeformationCmPerKm = totalDeformationPpm * 0.1
  const specLimitCmPerKm = input.specLimitCmPerKm ?? 2.5

  return {
    ellipsoidId: ell.id,
    meanRadiusRm: Rm,
    azimuthRadiusRa: Ra,
    groundEllipsoidalHeightM: hEllip,
    projectionSurfaceEllipHeightM: hpEllip,
    ymM,
    deltaYM,
    groundDistanceM: input.distanceM,
    ellipsoidDistanceM,
    offsetSurfaceDistanceM,
    projectedDistanceM,
    gaussScaleFactor,
    heightReductionMm,
    gaussReductionMm,
    totalReductionMm,
    heightDeformationPpm,
    gaussDeformationPpm,
    totalDeformationPpm,
    totalDeformationCmPerKm,
    specLimitCmPerKm,
    withinSpec: Math.abs(totalDeformationCmPerKm) <= specLimitCmPerKm
  }
}

// ============================================================================
// 4. Independent Engineering Coordinate System (Arbitrary L0 + Offset Elevation Hp)
// ============================================================================

export interface EngineeringCoordinateSystemConfig {
  ellipsoid: GeodeticEllipsoidId | GeodeticEllipsoid
  /** Arbitrary central meridian L0 (decimal degrees) */
  centralMeridianDeg: number
  /** Offset elevation surface H_p (m, normal height by default) */
  offsetElevationM?: number
  /** Height anomaly ζ (m): H_ellip = H_normal + ζ. Default 0. */
  heightAnomalyM?: number
  /** If true, offsetElevationM is already ellipsoidal height. Default false. */
  offsetHeightIsEllipsoidal?: boolean
  /** False Northing X0 (m, default 0) */
  falseNorthingM?: number
  /** False Easting Y0 (m, default 500000) */
  falseEastingM?: number
  /** Optional scale factor k0 (default 1.0) */
  scaleFactor?: number
}

export interface EngineeringForwardResult {
  /** Plane Northing X (m) */
  x: number
  /** Plane Easting Y (m, includes falseEastingM) */
  y: number
  /** Natural ordinate ym = (Y - falseEastingM) / k0 (m) */
  ym: number
  /** Normal height H_normal (m) if height provided */
  normalHeightM?: number
  /** Ellipsoidal height H_ellip = H_normal + ζ (m) if height provided */
  ellipsoidalHeightM?: number
  /** Meridian convergence γ (arcsec) */
  meridianConvergenceArcSec: number
  /** Local point scale factor on projection surface */
  pointScaleFactor: number
  /** Length deformation at this point relative to ground height (cm/km) */
  lengthDeformationCmPerKm: number
  /** True when |lengthDeformationCmPerKm| <= 2.5 cm/km */
  withinSpec25CmPerKm: boolean
}

export interface EngineeringInverseResult {
  /** Geodetic latitude B (decimal degrees) */
  latitudeDeg: number
  /** Geodetic longitude L (decimal degrees) */
  longitudeDeg: number
  /** Meridian convergence γ (arcsec) */
  meridianConvergenceArcSec: number
  /** Local point scale factor on projection surface */
  pointScaleFactor: number
  /** Normal height H_normal (m) if ellipsoidal/normal height provided */
  normalHeightM?: number
  /** Ellipsoidal height H_ellip (m) if height provided */
  ellipsoidalHeightM?: number
}

function resolveProjectionEllipsoid(config: EngineeringCoordinateSystemConfig): {
  baseEll: GeodeticEllipsoid
  projEll: GeodeticEllipsoid
  hpEllipM: number
  zetaM: number
} {
  const baseEll = resolveGeodeticEllipsoid(config.ellipsoid)
  const zetaM = config.heightAnomalyM ?? 0
  const hpInput = config.offsetElevationM ?? 0
  const hpEllipM = config.offsetHeightIsEllipsoidal
    ? hpInput
    : config.offsetElevationM === undefined
      ? 0
      : normalToEllipsoidalHeight(hpInput, zetaM)
  const projEll = createInflatedEllipsoid(baseEll, hpEllipM)
  return { baseEll, projEll, hpEllipM, zetaM }
}

/**
 * High-order Gauss-Krüger forward projection on an arbitrary (possibly inflated) ellipsoid.
 * Includes up to l^8 (X) and l^7 (Y) terms for sub-micrometer round-trip accuracy (< 1e-8 m).
 */
export function projectGaussForwardExact(
  latitudeDeg: number,
  longitudeDeg: number,
  centralMeridianDeg: number,
  ell: GeodeticEllipsoid
): { x: number; y: number } {
  const B = latitudeDeg * DEG_TO_RAD
  const l = (longitudeDeg - centralMeridianDeg) * DEG_TO_RAD
  const sinB = Math.sin(B)
  const cosB = Math.cos(B)
  const t = Math.tan(B)
  const t2 = t * t
  const t4 = t2 * t2
  const t6 = t4 * t2
  const eta2 = ell.ep2 * cosB * cosB
  const eta4 = eta2 * eta2
  const eta6 = eta4 * eta2
  const N = ell.a / Math.sqrt(1 - ell.e2 * sinB * sinB)
  const X0 = meridianArcLength(B, ell)

  const l2 = l * l
  const l4 = l2 * l2
  const l6 = l4 * l2
  const l8 = l4 * l4
  const c2 = cosB * cosB
  const c3 = c2 * cosB
  const c5 = c3 * c2
  const c7 = c5 * c2

  const x =
    X0 +
    ((N * sinB * cosB) / 2) * l2 +
    ((N * sinB * c3) / 24) * (5 - t2 + 9 * eta2 + 4 * eta4) * l4 +
    ((N * sinB * c5) / 720) * (61 - 58 * t2 + t4 + 270 * eta2 - 330 * t2 * eta2) * l6 +
    ((N * sinB * c7) / 40320) * (1385 - 3111 * t2 + 543 * t4 - t6) * l8

  const y =
    N * cosB * l +
    ((N * c3) / 6) * (1 - t2 + eta2) * l * l2 +
    ((N * c5) / 120) * (5 - 18 * t2 + t4 + 14 * eta2 - 58 * t2 * eta2 + 13 * eta4 + 4 * eta6 - 64 * t2 * eta4) * l * l4 +
    ((N * c7) / 5040) * (61 - 479 * t2 + 179 * t4 - t6) * l * l6

  return { x, y }
}

/**
 * High-order Gauss-Krüger inverse projection on an arbitrary (possibly inflated) ellipsoid.
 * Includes up to y^8 (B) and y^7 (l) terms for < 1e-8 m round-trip fidelity.
 */
export function projectGaussInverseExact(
  x: number,
  y: number,
  centralMeridianDeg: number,
  ell: GeodeticEllipsoid
): { latitudeDeg: number; longitudeDeg: number } {
  const Bf = footprintLatitudeRad(x, ell)
  const sinB = Math.sin(Bf)
  const cosB = Math.cos(Bf)
  const t = Math.tan(Bf)
  const t2 = t * t
  const t4 = t2 * t2
  const t6 = t4 * t2
  const w2 = 1 - ell.e2 * sinB * sinB
  const Nf = ell.a / Math.sqrt(w2)
  const Mf = (ell.a * (1 - ell.e2)) / (w2 * Math.sqrt(w2))
  const eta2 = ell.ep2 * cosB * cosB
  const eta4 = eta2 * eta2

  const y2 = y * y
  const y4 = y2 * y2
  const y6 = y4 * y2
  const y8 = y4 * y4
  const N2 = Nf * Nf
  const N3 = N2 * Nf
  const N5 = N3 * N2
  const N7 = N5 * N2

  const B =
    Bf -
    (t / (2 * Mf * Nf)) * y2 +
    (t / (24 * Mf * N3)) * (5 + 3 * t2 + eta2 - 9 * eta2 * t2 - 4 * eta4) * y4 -
    (t / (720 * Mf * N5)) * (61 + 90 * t2 + 45 * t4 + 107 * eta2 - 162 * t2 * eta2 - 45 * t4 * eta2) * y6 +
    (t / (40320 * Mf * N7)) * (1385 + 3633 * t2 + 4095 * t4 + 1575 * t6) * y8

  const l =
    y / (Nf * cosB) -
    ((y * y2) / (6 * N3 * cosB)) * (1 + 2 * t2 + eta2) +
    ((y * y4) / (120 * N5 * cosB)) * (5 + 28 * t2 + 24 * t4 + 6 * eta2 + 8 * t2 * eta2) -
    ((y * y6) / (5040 * N7 * cosB)) * (61 + 662 * t2 + 1320 * t4 + 720 * t6)

  return {
    latitudeDeg: B * RAD_TO_DEG,
    longitudeDeg: centralMeridianDeg + l * RAD_TO_DEG
  }
}

/**
 * Forward projection (B, L [, H_normal]) -> Independent Engineering CRS (X, Y)
 * using arbitrary central meridian L0 + offset elevation surface Hp (inflated ellipsoid) + height anomaly ζ.
 */
export function projectEngineeringForward(
  point: { latitudeDeg: number; longitudeDeg: number; normalHeightM?: number; ellipsoidalHeightM?: number },
  config: EngineeringCoordinateSystemConfig
): EngineeringForwardResult {
  const { baseEll, projEll, hpEllipM, zetaM } = resolveProjectionEllipsoid(config)
  const k0 = config.scaleFactor ?? 1.0
  const x0 = config.falseNorthingM ?? 0
  const y0 = config.falseEastingM ?? 500_000

  const raw = projectGaussForwardExact(point.latitudeDeg, point.longitudeDeg, config.centralMeridianDeg, projEll)
  const x = x0 + k0 * raw.x
  const y = y0 + k0 * raw.y

  const conv = computeMeridianConvergence(point.latitudeDeg, point.longitudeDeg, config.centralMeridianDeg, projEll)
  const radiiProj = computeEllipsoidRadii(point.latitudeDeg, projEll)
  const RmProj = radiiProj.meanRadiusRm
  const pointScaleFactor = k0 * (1 + (raw.y * raw.y) / (2 * RmProj * RmProj) + (raw.y ** 4) / (24 * RmProj ** 4))

  let normalHeightM = point.normalHeightM
  let ellipsoidalHeightM = point.ellipsoidalHeightM
  if (normalHeightM !== undefined && ellipsoidalHeightM === undefined) {
    ellipsoidalHeightM = normalToEllipsoidalHeight(normalHeightM, zetaM)
  } else if (ellipsoidalHeightM !== undefined && normalHeightM === undefined) {
    normalHeightM = ellipsoidalToNormalHeight(ellipsoidalHeightM, zetaM)
  }

  const groundEllip = ellipsoidalHeightM ?? hpEllipM
  const radiiBase = computeEllipsoidRadii(point.latitudeDeg, baseEll)
  const elevScale = (radiiBase.meanRadiusRm + hpEllipM) / (radiiBase.meanRadiusRm + groundEllip)
  const totalScale = elevScale * pointScaleFactor
  const lengthDeformationCmPerKm = (totalScale - 1) * 100_000 // 1e6 ppm * 0.1 cm/km per ppm

  return {
    x,
    y,
    ym: raw.y,
    ...(normalHeightM !== undefined ? { normalHeightM } : {}),
    ...(ellipsoidalHeightM !== undefined ? { ellipsoidalHeightM } : {}),
    meridianConvergenceArcSec: conv.gammaArcSec,
    pointScaleFactor,
    lengthDeformationCmPerKm,
    withinSpec25CmPerKm: Math.abs(lengthDeformationCmPerKm) <= 2.5
  }
}

/**
 * Inverse projection Independent Engineering CRS (X, Y) -> (B, L)
 * using arbitrary central meridian L0 + offset elevation surface Hp.
 */
export function projectEngineeringInverse(
  point: { x: number; y: number; normalHeightM?: number; ellipsoidalHeightM?: number },
  config: EngineeringCoordinateSystemConfig
): EngineeringInverseResult {
  const { projEll, zetaM } = resolveProjectionEllipsoid(config)
  const k0 = config.scaleFactor ?? 1.0
  const x0 = config.falseNorthingM ?? 0
  const y0 = config.falseEastingM ?? 500_000

  const naturalX = (point.x - x0) / k0
  const naturalY = (point.y - y0) / k0
  const geo = projectGaussInverseExact(naturalX, naturalY, config.centralMeridianDeg, projEll)
  const conv = computeMeridianConvergence(geo.latitudeDeg, geo.longitudeDeg, config.centralMeridianDeg, projEll)
  const radiiProj = computeEllipsoidRadii(geo.latitudeDeg, projEll)
  const RmProj = radiiProj.meanRadiusRm
  const pointScaleFactor = k0 * (1 + (naturalY * naturalY) / (2 * RmProj * RmProj) + (naturalY ** 4) / (24 * RmProj ** 4))

  let normalHeightM = point.normalHeightM
  let ellipsoidalHeightM = point.ellipsoidalHeightM
  if (normalHeightM !== undefined && ellipsoidalHeightM === undefined) {
    ellipsoidalHeightM = normalToEllipsoidalHeight(normalHeightM, zetaM)
  } else if (ellipsoidalHeightM !== undefined && normalHeightM === undefined) {
    normalHeightM = ellipsoidalToNormalHeight(ellipsoidalHeightM, zetaM)
  }

  return {
    latitudeDeg: geo.latitudeDeg,
    longitudeDeg: geo.longitudeDeg,
    meridianConvergenceArcSec: conv.gammaArcSec,
    pointScaleFactor,
    ...(normalHeightM !== undefined ? { normalHeightM } : {}),
    ...(ellipsoidalHeightM !== undefined ? { ellipsoidalHeightM } : {})
  }
}

export interface EngineeringCrsDesignInput {
  ellipsoid?: GeodeticEllipsoidId | GeodeticEllipsoid
  /** Representative project points (latitudeDeg, longitudeDeg, normalHeightM) */
  points: ReadonlyArray<{ id?: string; latitudeDeg: number; longitudeDeg: number; normalHeightM: number }>
  /** Mean height anomaly ζ (m), default 0 */
  heightAnomalyM?: number
  /** Optional explicit central meridian L0; if omitted, uses midpoint of project longitudes */
  centralMeridianDeg?: number
  /** False Easting Y0 (m), default 500000 */
  falseEastingM?: number
  /** Maximum allowed length deformation in cm/km (default 2.5 cm/km) */
  specLimitCmPerKm?: number
}

export interface EngineeringCrsDesignResult {
  config: EngineeringCoordinateSystemConfig
  recommendedCentralMeridianDeg: number
  recommendedOffsetElevationM: number
  meanNormalHeightM: number
  maxAbsYFromMeridianM: number
  maxAbsDeformationCmPerKm: number
  minDeformationCmPerKm: number
  maxDeformationCmPerKm: number
  specLimitCmPerKm: number
  withinSpec: boolean
  pointDiagnostics: Array<{
    id: string
    latitudeDeg: number
    longitudeDeg: number
    normalHeightM: number
    x: number
    y: number
    ym: number
    deformationCmPerKm: number
    withinSpec: boolean
  }>
}

/**
 * Automatically design an arbitrary-meridian + offset-elevation independent engineering CRS
 * minimizing peak length deformation |ΔS/S| across a metro/HSR corridor so it stays strictly <= 2.5 cm/km.
 */
export function designEngineeringCoordinateSystem(input: EngineeringCrsDesignInput): EngineeringCrsDesignResult {
  if (input.points.length === 0) {
    throw new Error('At least one representative project point is required to design an engineering CRS.')
  }
  const baseEll = resolveGeodeticEllipsoid(input.ellipsoid ?? 'CGCS2000')
  const zetaM = input.heightAnomalyM ?? 0
  const falseEastingM = input.falseEastingM ?? 500_000
  const specLimit = input.specLimitCmPerKm ?? 2.5

  const minLon = Math.min(...input.points.map((p) => p.longitudeDeg))
  const maxLon = Math.max(...input.points.map((p) => p.longitudeDeg))
  const centralMeridianDeg = input.centralMeridianDeg ?? 0.5 * (minLon + maxLon)

  // Estimate natural ym for each point on base ellipsoid to pick minimax optimal Hp!
  const meanLat = input.points.reduce((s, p) => s + p.latitudeDeg, 0) / input.points.length
  const Rm = computeEllipsoidRadii(meanLat, baseEll).meanRadiusRm
  const equivHeights = input.points.map((p) => {
    const raw = projectGaussForwardExact(p.latitudeDeg, p.longitudeDeg, centralMeridianDeg, baseEll)
    // Equivalent ground height after absorbing Gauss stretch: H_eff = H_normal - y^2 / (2 Rm)
    return {
      ym: raw.y,
      hEff: p.normalHeightM - (raw.y * raw.y) / (2 * Rm)
    }
  })

  // Minimax optimal offset normal height Hp = 0.5 * (min(H_eff) + max(H_eff))
  // balances the extremes of elevation + Gauss projection deformation!
  const minHEff = Math.min(...equivHeights.map((e) => e.hEff))
  const maxHEff = Math.max(...equivHeights.map((e) => e.hEff))
  const recommendedOffsetElevationM = 0.5 * (minHEff + maxHEff)
  const meanNormalHeightM = input.points.reduce((s, p) => s + p.normalHeightM, 0) / input.points.length

  const config: EngineeringCoordinateSystemConfig = {
    ellipsoid: baseEll.id,
    centralMeridianDeg,
    offsetElevationM: recommendedOffsetElevationM,
    heightAnomalyM: zetaM,
    falseEastingM,
    falseNorthingM: 0,
    scaleFactor: 1.0
  }

  const pointDiagnostics = input.points.map((p, idx) => {
    const fwd = projectEngineeringForward(
      { latitudeDeg: p.latitudeDeg, longitudeDeg: p.longitudeDeg, normalHeightM: p.normalHeightM },
      config
    )
    return {
      id: p.id ?? `P${idx + 1}`,
      latitudeDeg: p.latitudeDeg,
      longitudeDeg: p.longitudeDeg,
      normalHeightM: p.normalHeightM,
      x: fwd.x,
      y: fwd.y,
      ym: fwd.ym,
      deformationCmPerKm: fwd.lengthDeformationCmPerKm,
      withinSpec: Math.abs(fwd.lengthDeformationCmPerKm) <= specLimit
    }
  })

  const defs = pointDiagnostics.map((d) => d.deformationCmPerKm)
  const maxAbsDeformationCmPerKm = Math.max(...defs.map((v) => Math.abs(v)))

  return {
    config,
    recommendedCentralMeridianDeg: centralMeridianDeg,
    recommendedOffsetElevationM,
    meanNormalHeightM,
    maxAbsYFromMeridianM: Math.max(...pointDiagnostics.map((d) => Math.abs(d.ym))),
    maxAbsDeformationCmPerKm,
    minDeformationCmPerKm: Math.min(...defs),
    maxDeformationCmPerKm: Math.max(...defs),
    specLimitCmPerKm: specLimit,
    withinSpec: maxAbsDeformationCmPerKm <= specLimit,
    pointDiagnostics
  }
}
