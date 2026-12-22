/**
 * Domestic-Standard Dual-Network Geodetic Engine (平面控制网 + 高程控制网严密平差内核)
 *
 * Implements the complete 7-stage algorithmic pipeline benchmarked against
 * Wuhan University COSA (CODAPS / COSA_LEVEL), South PA2005, Tsinghua NASG,
 * and China Railway CPIII systems:
 *  1. Strict Chinese North-East (X=North, Y=East) coordinate system
 *  2. Geodetic distance two-reductions (height surface + Gauss-Krüger projection)
 *  3. Universal 2D & 1D approximate coordinate/elevation propagation (导线正反算、无定向导线、前/侧方交会、Tienstra 测角后交、多站刚体拼接、水准 BFS、对向三角高程)
 *  4. Pre-adjustment independent loop & attached route closure search with GB/TB tolerances
 *  5. Fixed, Minimal-Constraint (3-DOF plane / 1-DOF height), and Centroid Inner-Constraint Free-Network WLS
 *  6. Helmert 2-Group Variance Component Estimation (HVCE) & IGG-III Robust Estimation
 *  7. Baarda Data Snooping (w-test), Redundancy Numbers (r_i), MDB, Point & Adjacent Relative Error Ellipses, and Weakest Side Relative Precision (1:T)
 */

import {
  HEIGHT_GRADE_STANDARDS,
  PLANE_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'
import {
  computeRcmOrdering,
  computeSchurObservationCofactor,
  computeSchurOrientationCofactor,
  schurBackSubstituteOrientations,
  schurEliminateOrientations,
  solveKktBorderedDense,
  solveKktSparse,
  solveSparseSymmetricSystem,
  SparseSymmetricBuilder,
  type RcmOrderingResult,
  type SparseEntry,
  type SparsePlaneObservationRow
} from './survey-sparse-solver.js'
import {
  computeExactHvceStep,
  computeReliabilitySuite,
  computeRobustWeightUpdate,
  runIterativeBaardaDia,
  type BaardaBMethodParameters,
  type GlobalChi2TestResult,
  type IterativeBaardaDiaResult,
  type PopeTauCriticalResult
} from './survey-statistical-engine.js'

export const RHO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

export type EllipsoidId = 'CGCS2000' | 'XIAN80' | 'BEIJING54' | 'WGS84'

const ELLIPSOIDS: Readonly<Record<EllipsoidId, { a: number; invF: number }>> = {
  CGCS2000: { a: 6_378_137.0, invF: 298.257222101 },
  XIAN80: { a: 6_378_140.0, invF: 298.257 },
  BEIJING54: { a: 6_378_245.0, invF: 298.3 },
  WGS84: { a: 6_378_137.0, invF: 298.257223563 }
}

export type ProjectionReductionConfig = Readonly<{
  enabled: boolean
  ellipsoid: EllipsoidId
  meanLatitudeDeg?: number
  projectionSurfaceHeightM?: number
  defaultGroundHeightM?: number
  falseEastingM?: number
}>

export type PlaneKnownPoint = Readonly<{
  id: string
  x: number // Northing (m)
  y: number // Easting (m)
  height?: number
}>

export type PlaneObservationInput = Readonly<{
  id: string
  type: 'direction' | 'angle' | 'distance' | 'azimuth'
  station: string
  target: string
  /** For 'angle' (left-backsight, station, right-foresight clockwise). */
  backsight?: string
  /** Radians for direction/angle/azimuth; metres for horizontal distance. */
  value: number
  /** Optional per-observation prior sigma override (arcsec for angular, mm for distance). */
  sigmaOverride?: number
  meanHeightM?: number
  disabled?: boolean
  sourceFile?: string
  sourceLine?: number
}>

export type DistanceReductionRecord = Readonly<{
  observationId: string
  from: string
  to: string
  rawDistanceM: number
  heightCorrectionMm: number
  gaussCorrectionMm: number
  totalCorrectionMm: number
  reducedDistanceM: number
  scalePpm: number
}>

export type PlaneClosureEntry = Readonly<{
  id: string
  kind: 'attached-traverse' | 'closed-traverse' | 'distance-triangle'
  label: string
  pointChain: string[]
  angleCount: number
  totalLengthM: number
  angularClosureArcSec?: number
  angularLimitArcSec?: number
  fxMm?: number
  fyMm?: number
  fsMm?: number
  relativeClosureDenom?: number
  relativeLimitDenom?: number
  passed: boolean
}>

export type HvceIterationStep = Readonly<{
  iteration: number
  directionUnitVariance: number
  distanceUnitVariance: number
  distanceToDirectionRatio: number
  appliedDistanceSigmaScale: number
}>

export type PlanePointAdjusted = Readonly<{
  id: string
  role: 'known' | 'station' | 'unknown'
  isFixed: boolean
  approxX: number
  approxY: number
  x: number
  y: number
  dxMm: number
  dyMm: number
  mxMm: number
  myMm: number
  mpMm: number
  ellipseMajorMm: number
  ellipseMinorMm: number
  ellipseAzimuthDeg: number
}>

export type StationOrientationAdjusted = Readonly<{
  stationId: string
  orientationRad: number
  orientationDms: string
  sigmaArcSec: number
}>

export type PlaneObservationAdjusted = Readonly<{
  id: string
  type: 'direction' | 'angle' | 'distance' | 'azimuth'
  station: string
  target: string
  backsight?: string
  observedValue: number
  adjustedValue: number
  /** Arcsec for angular, mm for distance. */
  residual: number
  unit: 'arcsec' | 'mm'
  priorSigma: number
  redundancy: number
  residualSigma: number
  baardaW: number
  signedBaardaW?: number
  mdb: number
  bnr?: number
  tauStatistic?: number
  popeOutlier?: boolean
  estimatedBlunder?: number
  iggWeightFactor: number
  outlier: boolean
  /** Normative TB 10601 post-adjustment residual limit (arcsec or mm) when defined by grade standard. */
  residualLimit?: number
  residualCategory?: 'free' | 'constrained-tie' | 'constrained-internal'
  residualPassed?: boolean
}>

export type PlaneEdgeRelativePrecision = Readonly<{
  from: string
  to: string
  distanceM: number
  azimuthDeg: number
  azimuthDms: string
  mdxMm: number
  mdyMm: number
  mdpMm: number
  msMm: number
  /** Denominator T in 1 : T (S / m_S). */
  relativePrecisionDenom: number
  mAlphaArcSec: number
  relEllipseMajorMm: number
  relEllipseMinorMm: number
  relEllipseAzimuthDeg: number
}>

export type SurveyStatisticalTestsSummary = Readonly<{
  bMethod: BaardaBMethodParameters
  globalChi2: GlobalChi2TestResult
  popeTau: PopeTauCriticalResult
  meanRedundancy: number
  minRedundancy: number
  flaggedByBaarda: string[]
  flaggedByPope: string[]
}>

export type PlaneAdjustmentSolution = Readonly<{
  converged: boolean
  datumMode: 'fixed' | 'minimum-constraint' | 'free'
  coordinateOrder?: 'NE' | 'EN'
  solverUsed?: 'dense' | 'dense-kkt' | 'dense-free-pinv' | 'sparse-schur-ldlt' | 'sparse-kkt'
  datumDefect?: number
  nullspaceVerifiedMaxResidual?: number
  bandwidthStats?: {
    originalBandwidth: number
    reducedBandwidth: number
    solveTimeMs: number
  }
  gradePreset: PlaneGradePresetId
  hvceEnabled: boolean
  robustIgg3Enabled: boolean
  iterations: number
  observationCount: number
  unknownParameterCount: number
  unknownPointCount: number
  stationOrientationCount: number
  degreesOfFreedom: number
  pvv: number
  sigma0: number
  directionSigmaArcSecUsed: number
  distanceFixedMmUsed: number
  distancePpmUsed: number
  hvceHistory: HvceIterationStep[]
  hvceMultiGroup?: {
    converged: boolean
    iterations: number
    groupVariances: Record<string, number>
    groupStdDevs: Record<string, number>
    method: 'exact-helmert' | 'forstner-fallback'
  }
  distanceReductions: DistanceReductionRecord[]
  closures: PlaneClosureEntry[]
  points: PlanePointAdjusted[]
  stationOrientations: StationOrientationAdjusted[]
  observations: PlaneObservationAdjusted[]
  relativeEdges: PlaneEdgeRelativePrecision[]
  weakestPoint: { id: string; mpMm: number; limitMm: number; passed: boolean } | null
  weakestAdjacentPair: { from: string; to: string; mdpMm: number; limitMm: number; passed: boolean } | null
  weakestRelativeEdge: { from: string; to: string; denom: number; limitDenom: number; passed: boolean } | null
  outlierCount: number
  statisticalTests?: SurveyStatisticalTestsSummary
  tb10601ResidualCheck?: {
    passed: boolean
    exceededCount: number
    maxTieDirArcSec: number
    maxTieDistMm: number
    maxInternalDirArcSec: number
    maxInternalDistMm: number
  }
  freeComparison?: {
    freeSigma0: number
    freeDof: number
    freeMaxDirResidualArcSec: number
    freeMaxDistResidualMm: number
    sigma0RatioFixedToFree: number
    datumCompatible: boolean
  }
}>

export type HeightKnownBenchmark = Readonly<{
  id: string
  height: number // Elevation (m)
}>

export type HeightObservationInput = Readonly<{
  id: string
  from: string
  to: string
  /** Observed height difference h_from_to = H_to - H_from (m). */
  deltaHeightM: number
  /** Section route length in kilometres (km). */
  routeLengthKm?: number
  /** Number of setups / stations in this section. */
  stationCount?: number
  /** Optional trigonometric source info (slope distance, zenith, instrument/target heights). */
  mode?: 'leveling' | 'trigonometric'
  priorSigmaMm?: number
  disabled?: boolean
  sourceFile?: string
  sourceLine?: number
}>

export type HeightClosureEntry = Readonly<{
  id: string
  kind: 'round-trip' | 'attached-route' | 'closed-loop'
  label: string
  pointChain: string[]
  lengthKm: number
  stationCount: number
  closureMm: number
  limitMm: number
  passed: boolean
}>

export type HeightPointAdjusted = Readonly<{
  id: string
  isFixed: boolean
  approxH: number
  height: number
  dhMm: number
  mhMm: number
}>

export type HeightObservationAdjusted = Readonly<{
  id: string
  from: string
  to: string
  observedDhM: number
  adjustedDhM: number
  residualMm: number
  routeLengthKm: number
  stationCount: number
  weight: number
  redundancy: number
  baardaW: number
  signedBaardaW?: number
  mdbMm: number
  bnr?: number
  tauStatistic?: number
  popeOutlier?: boolean
  estimatedBlunderMm?: number
  adjustedDhSigmaMm: number
  iggWeightFactor: number
  outlier: boolean
}>

export type HeightAdjustmentSolution = Readonly<{
  datumMode: 'fixed' | 'minimum-constraint' | 'free'
  weightingMode: 'route-length-km' | 'station-count' | 'prior-sigma'
  gradePreset: HeightGradePresetId
  robustIgg3Enabled: boolean
  observationCount: number
  unknownPointCount: number
  degreesOfFreedom: number
  totalRouteLengthKm: number
  totalStationCount: number
  pvv: number
  /** Per-km full standard error mu (mm/sqrt(km)) or per-station (mm/sqrt(station)). */
  unitWeightMuMm: number
  unitWeightLabel: 'mm/√km' | 'mm/√站' | '无量纲'
  priorUnitWeightSigmaUsed?: number
  /** Per-km accidental standard error M_Delta from round-trip sections, if available. */
  accidentalPerKmMm: number | null
  closures: HeightClosureEntry[]
  points: HeightPointAdjusted[]
  observations: HeightObservationAdjusted[]
  weakestPoint: { id: string; mhMm: number; limitMm: number; passed: boolean } | null
  outlierCount: number
  statisticalTests?: SurveyStatisticalTestsSummary
  freeComparison?: {
    freeMuMm: number
    freeDof: number
    muRatioFixedToFree: number
    datumCompatible: boolean
  }
}>

export function wrapPositiveRad(rad: number): number {
  const twoPi = 2 * Math.PI
  const m = rad % twoPi
  return m < 0 ? m + twoPi : m
}

export function wrapSignedRad(rad: number): number {
  return Math.atan2(Math.sin(rad), Math.cos(rad))
}

export function radToDmsDisplay(rad: number, secDecimals = 2): string {
  const pos = wrapPositiveRad(rad)
  const totalSec = (pos * 180 * 3_600) / Math.PI
  const scale = 10 ** secDecimals
  const roundedTicks = Math.round(totalSec * scale)
  const fullCircleTicks = 360 * 3_600 * scale
  const normTicks = ((roundedTicks % fullCircleTicks) + fullCircleTicks) % fullCircleTicks
  const wholeSec = Math.floor(normTicks / scale)
  const frac = normTicks % scale
  const deg = Math.floor(wholeSec / 3_600)
  const min = Math.floor((wholeSec % 3_600) / 60)
  const secInt = wholeSec % 60
  const secStr =
    secDecimals > 0
      ? `${String(secInt).padStart(2, '0')}.${String(frac).padStart(secDecimals, '0')}`
      : String(secInt).padStart(2, '0')
  return `${deg}°${String(min).padStart(2, '0')}′${secStr}″`
}

/** North-East azimuth from A(X_A, Y_A) to B(X_B, Y_B). */
export function northEastAzimuth(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return wrapPositiveRad(Math.atan2(to.y - from.y, to.x - from.x))
}

/** Mean curvature radius R_m on reference ellipsoid at latitude B. */
export function meanEarthCurvatureRadiusM(ellipsoidId: EllipsoidId = 'CGCS2000', latitudeDeg = 30): number {
  const { a, invF } = ELLIPSOIDS[ellipsoidId]
  const f = 1 / invF
  const e2 = 2 * f - f * f
  const sinB = Math.sin((latitudeDeg * Math.PI) / 180)
  return (a * Math.sqrt(1 - e2)) / (1 - e2 * sinB * sinB)
}

/** Reduce electromagnetic slope distance + zenith angle to trigonometric height difference (m). */
export function reduceTrigonometricHeightDiff(params: Readonly<{
  slopeDistanceM: number
  zenithAngleRad: number
  instrumentHeightM?: number
  targetHeightM?: number
  refractionK?: number
  earthRadiusM?: number
}>): number {
  const R = params.earthRadiusM ?? 6_371_000
  const k = params.refractionK ?? 0.14
  const horiz = params.slopeDistanceM * Math.abs(Math.sin(params.zenithAngleRad))
  const vDiff = params.slopeDistanceM * Math.cos(params.zenithAngleRad)
  const curvatureRefraction = ((1 - k) / (2 * R)) * horiz * horiz
  return vDiff + curvatureRefraction + (params.instrumentHeightM ?? 0) - (params.targetHeightM ?? 0)
}

/** Stage 2: Height-surface & Gauss-Krüger projection distance two-reductions. */
export function applyGeodeticDistanceReductions(
  observations: ReadonlyArray<PlaneObservationInput>,
  coords: ReadonlyMap<string, { x: number; y: number; height?: number }>,
  config?: ProjectionReductionConfig
): { observations: PlaneObservationInput[]; records: DistanceReductionRecord[] } {
  if (!config?.enabled) {
    return { observations: [...observations], records: [] }
  }
  const R = meanEarthCurvatureRadiusM(config.ellipsoid, config.meanLatitudeDeg ?? 30)
  const H0 = config.projectionSurfaceHeightM ?? 0
  const defaultH = config.defaultGroundHeightM ?? 0
  const falseEasting = config.falseEastingM ?? 500_000
  const records: DistanceReductionRecord[] = []

  const reduced = observations.map((obs) => {
    if (obs.type !== 'distance' || obs.disabled) return obs
    const pA = coords.get(obs.station)
    const pB = coords.get(obs.target)
    const D0 = obs.value
    const hm =
      obs.meanHeightM ??
      (pA?.height !== undefined && pB?.height !== undefined
        ? 0.5 * (pA.height + pB.height)
        : pA?.height ?? pB?.height ?? defaultH)
    const dDhM = -D0 * ((hm - H0) / (R + hm))
    const D1 = D0 + dDhM

    let dDgM = 0
    if (pA && pB) {
      // Strip optional 2-digit Gauss zone prefix (e.g. 40_512_345 -> 512_345)
      const stripZone = (yVal: number): number => (Math.abs(yVal) >= 1_000_000 ? yVal % 1_000_000 : yVal)
      const yA = stripZone(pA.y) - falseEasting
      const yB = stripZone(pB.y) - falseEasting
      const ym = 0.5 * (yA + yB)
      const dy = yB - yA
      dDgM = D1 * ((ym * ym) / (2 * R * R) + (dy * dy) / (24 * R * R))
    }
    const Dg = D1 + dDgM
    const totalMm = (Dg - D0) * 1_000
    records.push({
      observationId: obs.id,
      from: obs.station,
      to: obs.target,
      rawDistanceM: D0,
      heightCorrectionMm: dDhM * 1_000,
      gaussCorrectionMm: dDgM * 1_000,
      totalCorrectionMm: totalMm,
      reducedDistanceM: Dg,
      scalePpm: D0 > 1e-6 ? (totalMm / D0) * 1_000 : 0
    })
    return { ...obs, value: Dg }
  })

  return { observations: reduced, records }
}

// ======================= Dense Matrix Helpers =======================

function invertSymmetricPositiveDefiniteOrSvd(mat: ReadonlyArray<ReadonlyArray<number>>): number[][] | null {
  const n = mat.length
  if (n === 0) return []
  // Gauss-Jordan with full symmetric diagonal / row pivoting + small ridge safety check
  const a = mat.map((row) => [...row])
  const inv = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 1 : 0)))
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxVal = Math.abs(a[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(a[r]![col]!)
      if (v > maxVal) {
        maxVal = v
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-12) {
      return null
    }
    if (pivotRow !== col) {
      ;[a[col], a[pivotRow]] = [a[pivotRow]!, a[col]!]
      ;[inv[col], inv[pivotRow]] = [inv[pivotRow]!, inv[col]!]
    }
    const diag = a[col]![col]!
    for (let j = 0; j < n; j += 1) {
      a[col]![j]! /= diag
      inv[col]![j]! /= diag
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = a[r]![col]!
      if (factor === 0) continue
      for (let j = 0; j < n; j += 1) {
        a[r]![j]! -= factor * a[col]![j]!
        inv[r]![j]! -= factor * inv[col]![j]!
      }
    }
  }
  return inv
}

function solve2dProcrustesRigid(
  localPts: ReadonlyArray<{ x: number; y: number }>,
  globalPts: ReadonlyArray<{ x: number; y: number }>
): { cos: number; sin: number; tx: number; ty: number } {
  const k = localPts.length
  let lx = 0
  let ly = 0
  let gx = 0
  let gy = 0
  for (let i = 0; i < k; i += 1) {
    lx += localPts[i]!.x
    ly += localPts[i]!.y
    gx += globalPts[i]!.x
    gy += globalPts[i]!.y
  }
  lx /= k
  ly /= k
  gx /= k
  gy /= k
  let dot = 0
  let cross = 0
  for (let i = 0; i < k; i += 1) {
    const dxL = localPts[i]!.x - lx
    const dyL = localPts[i]!.y - ly
    const dxG = globalPts[i]!.x - gx
    const dyG = globalPts[i]!.y - gy
    dot += dxL * dxG + dyL * dyG
    cross += dxL * dyG - dyL * dxG
  }
  const theta = Math.atan2(cross, dot)
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  return {
    cos,
    sin,
    tx: gx - (lx * cos - ly * sin),
    ty: gy - (lx * sin + ly * cos)
  }
}

/** Tienstra 3-point pure angular resection in North-East (X=North, Y=East) coordinates. */
function solveTienstraResection(
  A: { x: number; y: number },
  B: { x: number; y: number },
  C: { x: number; y: number },
  dirA: number,
  dirB: number,
  dirC: number
): { x: number; y: number } | null {
  // Ensure clockwise order A -> B -> C as seen from station P
  const pts = [
    { p: A, d: wrapPositiveRad(dirA) },
    { p: B, d: wrapPositiveRad(dirB) },
    { p: C, d: wrapPositiveRad(dirC) }
  ].sort((u, v) => u.d - v.d)

  const P1 = pts[0]!.p
  const P2 = pts[1]!.p
  const P3 = pts[2]!.p
  const alpha = wrapPositiveRad(pts[2]!.d - pts[1]!.d) // angle P2-P-P3 opposite P1
  const beta = wrapPositiveRad(pts[0]!.d - pts[2]!.d) // angle P3-P-P1 opposite P2
  const gamma = wrapPositiveRad(pts[1]!.d - pts[0]!.d) // angle P1-P-P2 opposite P3

  if (Math.abs(Math.sin(alpha)) < 1e-5 || Math.abs(Math.sin(beta)) < 1e-5 || Math.abs(Math.sin(gamma)) < 1e-5) {
    return null
  }
  const c2 = (P2.x - P3.x) ** 2 + (P2.y - P3.y) ** 2 // a^2 opposite P1
  const b2 = (P3.x - P1.x) ** 2 + (P3.y - P1.y) ** 2 // b^2 opposite P2
  const a2 = (P1.x - P2.x) ** 2 + (P1.y - P2.y) ** 2 // c^2 opposite P3
  const area2 = (P2.x - P1.x) * (P3.y - P1.y) - (P2.y - P1.y) * (P3.x - P1.x)
  if (Math.abs(area2) < 1e-5) return null
  // Signed area in North(X)-East(Y): clockwise triangle P1->P2->P3 has positive (X cross Y)?
  const triSign = area2 > 0 ? 1 : -1
  const twoArea = Math.abs(area2)
  const cotA = ((b2 + a2 - c2) / (2 * twoArea)) * triSign
  const cotB = ((c2 + a2 - b2) / (2 * twoArea)) * triSign
  const cotC = ((c2 + b2 - a2) / (2 * twoArea)) * triSign

  const d1 = cotA - 1 / Math.tan(alpha)
  const d2 = cotB - 1 / Math.tan(beta)
  const d3 = cotC - 1 / Math.tan(gamma)
  if (Math.abs(d1) < 1e-6 || Math.abs(d2) < 1e-6 || Math.abs(d3) < 1e-6) return null
  const k1 = 1 / d1
  const k2 = 1 / d2
  const k3 = 1 / d3
  const sumK = k1 + k2 + k3
  if (Math.abs(sumK) < 1e-6) return null
  return {
    x: (k1 * P1.x + k2 * P2.x + k3 * P3.x) / sumK,
    y: (k1 * P1.y + k2 * P2.y + k3 * P3.y) / sumK
  }
}

/**
 * Stage 3A: Universal 2D Approximate Coordinate Solver (坐标概算)
 * Combines polar bundle stitching, forward/reverse traverse, unoriented connecting traverse,
 * Tienstra 3-point angular resection, forward angular intersection, and trilateration intersection.
 */
export function computePlaneApproximateCoordinates(
  knownPoints: ReadonlyArray<PlaneKnownPoint>,
  observations: ReadonlyArray<PlaneObservationInput>,
  seedHints?: ReadonlyMap<string, { x: number; y: number }>
): Map<string, { x: number; y: number }> {
  const activeObs = observations.filter((o) => !o.disabled)
  const coords = new Map<string, { x: number; y: number }>()
  for (const kp of knownPoints) {
    coords.set(kp.id, { x: kp.x, y: kp.y })
  }
  if (seedHints) {
    for (const [id, pt] of seedHints) {
      if (!coords.has(id) && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        coords.set(id, { x: pt.x, y: pt.y })
      }
    }
  }

  // Index distances (undirected average) & station directions/angles/azimuths
  const distMap = new Map<string, Map<string, number>>()
  const addDist = (a: string, b: string, d: number): void => {
    if (!(d > 0)) return
    if (!distMap.has(a)) distMap.set(a, new Map())
    if (!distMap.has(b)) distMap.set(b, new Map())
    const prevAB = distMap.get(a)!.get(b)
    distMap.get(a)!.set(b, prevAB !== undefined ? 0.5 * (prevAB + d) : d)
    const prevBA = distMap.get(b)!.get(a)
    distMap.get(b)!.set(a, prevBA !== undefined ? 0.5 * (prevBA + d) : d)
  }
  const stationDirs = new Map<string, Map<string, number>>()
  const anglesAtStation = new Map<string, Array<{ backsight: string; target: string; angleRad: number }>>()
  const fixedAzimuths = new Map<string, Map<string, number>>()

  const allPointIds = new Set<string>(knownPoints.map((k) => k.id))
  for (const o of activeObs) {
    allPointIds.add(o.station)
    allPointIds.add(o.target)
    if (o.backsight) allPointIds.add(o.backsight)
    if (o.type === 'distance') {
      addDist(o.station, o.target, o.value)
    } else if (o.type === 'direction') {
      if (!stationDirs.has(o.station)) stationDirs.set(o.station, new Map())
      stationDirs.get(o.station)!.set(o.target, wrapPositiveRad(o.value))
    } else if (o.type === 'angle' && o.backsight) {
      if (!anglesAtStation.has(o.station)) anglesAtStation.set(o.station, [])
      anglesAtStation.get(o.station)!.push({
        backsight: o.backsight,
        target: o.target,
        angleRad: wrapPositiveRad(o.value)
      })
    } else if (o.type === 'azimuth') {
      if (!fixedAzimuths.has(o.station)) fixedAzimuths.set(o.station, new Map())
      fixedAzimuths.get(o.station)!.set(o.target, wrapPositiveRad(o.value))
    }
  }

  // Helper: Known bearing from A -> B
  const knownAzimuth = (a: string, b: string): number | undefined => {
    const fixed = fixedAzimuths.get(a)?.get(b)
    if (fixed !== undefined) return fixed
    const revFixed = fixedAzimuths.get(b)?.get(a)
    if (revFixed !== undefined) return wrapPositiveRad(revFixed + Math.PI)
    const pA = coords.get(a)
    const pB = coords.get(b)
    if (pA && pB && Math.hypot(pB.x - pA.x, pB.y - pA.y) > 1e-6) {
      return northEastAzimuth(pA, pB)
    }
    return undefined
  }

  // Helper: Compute station orientation omega_S if S is placed and >=1 sighted target is placed
  const stationOrientation = (st: string): number | undefined => {
    const dirs = stationDirs.get(st)
    if (!dirs || !coords.has(st)) return undefined
    let sinSum = 0
    let cosSum = 0
    let count = 0
    for (const [tgt, L] of dirs) {
      const az = knownAzimuth(st, tgt)
      if (az !== undefined) {
        const w = az - L
        sinSum += Math.sin(w)
        cosSum += Math.cos(w)
        count += 1
      }
    }
    return count > 0 ? wrapPositiveRad(Math.atan2(sinSum, cosSum)) : undefined
  }

  // Pass 0: If no known points at all (or fewer than 2), build local polar stitched frame first
  const buildPolarFrame = (): Map<string, { x: number; y: number }> => {
    const frame = new Map<string, { x: number; y: number }>()
    const bundles = new Map<string, Map<string, { x: number; y: number }>>()
    for (const [st, dirs] of stationDirs) {
      const b = new Map<string, { x: number; y: number }>()
      b.set(st, { x: 0, y: 0 })
      const dMap = distMap.get(st)
      if (dMap) {
        for (const [tgt, L] of dirs) {
          const d = dMap.get(tgt)
          if (d !== undefined && d > 0) {
            b.set(tgt, { x: d * Math.cos(L), y: d * Math.sin(L) })
          }
        }
      }
      if (b.size >= 2) bundles.set(st, b)
    }
    if (bundles.size === 0) return frame
    const placedStations = new Set<string>()
    const [firstSt, firstBundle] = bundles.entries().next().value as [string, Map<string, { x: number; y: number }>]
    for (const [id, p] of firstBundle) frame.set(id, { ...p })
    placedStations.add(firstSt)

    let changed = true
    while (changed && placedStations.size < bundles.size) {
      changed = false
      for (const [st, bundle] of bundles) {
        if (placedStations.has(st)) continue
        const shared = [...bundle.keys()].filter((id) => frame.has(id))
        if (shared.length >= 2) {
          const xf = solve2dProcrustesRigid(
            shared.map((id) => bundle.get(id)!),
            shared.map((id) => frame.get(id)!)
          )
          for (const [id, lp] of bundle) {
            if (!frame.has(id)) {
              frame.set(id, {
                x: lp.x * xf.cos - lp.y * xf.sin + xf.tx,
                y: lp.x * xf.sin + lp.y * xf.cos + xf.ty
              })
            }
          }
          placedStations.add(st)
          changed = true
        }
      }
    }
    return frame
  }

  // Iterative geometric propagation loop
  for (let round = 0; round < 64 && coords.size < allPointIds.size; round += 1) {
    let progress = false

    // 1. Free-station / resection via >=2 known targets with both direction & distance
    for (const [st, dirs] of stationDirs) {
      if (coords.has(st)) continue
      const dMap = distMap.get(st)
      const shared: Array<{ local: { x: number; y: number }; global: { x: number; y: number } }> = []
      if (dMap) {
        for (const [tgt, L] of dirs) {
          const d = dMap.get(tgt)
          const g = coords.get(tgt)
          if (d !== undefined && g) {
            shared.push({ local: { x: d * Math.cos(L), y: d * Math.sin(L) }, global: g })
          }
        }
      }
      if (shared.length >= 2) {
        const xf = solve2dProcrustesRigid(
          shared.map((s) => s.local),
          shared.map((s) => s.global)
        )
        coords.set(st, { x: xf.tx, y: xf.ty })
        progress = true
      } else if (dirs.size >= 3) {
        // Pure angular 3-point Tienstra resection!
        const knownTargets = [...dirs.entries()].filter(([tgt]) => coords.has(tgt))
        if (knownTargets.length >= 3) {
          const [t1, t2, t3] = knownTargets
          const resected = solveTienstraResection(
            coords.get(t1![0])!,
            coords.get(t2![0])!,
            coords.get(t3![0])!,
            t1![1],
            t2![1],
            t3![1]
          )
          if (resected && Number.isFinite(resected.x) && Number.isFinite(resected.y)) {
            coords.set(st, resected)
            progress = true
          }
        }
      }
    }

    // 2. Polar forward radiation & traverse propagation (directions + distances, fixed azimuths, included angles)
    for (const st of [...coords.keys()]) {
      const pS = coords.get(st)!
      const dMap = distMap.get(st)
      // 2a. Fixed azimuth + distance
      const azMap = fixedAzimuths.get(st)
      if (azMap && dMap) {
        for (const [tgt, az] of azMap) {
          if (coords.has(tgt)) continue
          const d = dMap.get(tgt)
          if (d !== undefined) {
            coords.set(tgt, { x: pS.x + d * Math.cos(az), y: pS.y + d * Math.sin(az) })
            progress = true
          }
        }
      }
      // 2b. Direction set + distance
      const omega = stationOrientation(st)
      const dirs = stationDirs.get(st)
      if (omega !== undefined && dirs && dMap) {
        for (const [tgt, L] of dirs) {
          if (coords.has(tgt)) continue
          const d = dMap.get(tgt)
          if (d !== undefined) {
            const az = omega + L
            coords.set(tgt, { x: pS.x + d * Math.cos(az), y: pS.y + d * Math.sin(az) })
            progress = true
          }
        }
      }
      // 2c. Included angles (J) + distance
      const angList = anglesAtStation.get(st)
      if (angList && dMap) {
        for (const ang of angList) {
          if (!coords.has(ang.target)) {
            const azBack = knownAzimuth(st, ang.backsight)
            const dFore = dMap.get(ang.target)
            if (azBack !== undefined && dFore !== undefined) {
              const azFore = azBack + ang.angleRad
              coords.set(ang.target, { x: pS.x + dFore * Math.cos(azFore), y: pS.y + dFore * Math.sin(azFore) })
              progress = true
            }
          } else if (!coords.has(ang.backsight)) {
            const azFore = knownAzimuth(st, ang.target)
            const dBack = dMap.get(ang.backsight)
            if (azFore !== undefined && dBack !== undefined) {
              const azBack = azFore - ang.angleRad
              coords.set(ang.backsight, { x: pS.x + dBack * Math.cos(azBack), y: pS.y + dBack * Math.sin(azBack) })
              progress = true
            }
          }
        }
      }
    }

    // 3. Forward Angular Intersection (前方测角交会: >=2 oriented stations sighting unknown target)
    const incomingBearings = new Map<string, Array<{ from: { x: number; y: number }; az: number }>>()
    for (const [st, dirs] of stationDirs) {
      if (!coords.has(st)) continue
      const omega = stationOrientation(st)
      if (omega === undefined) continue
      const pS = coords.get(st)!
      for (const [tgt, L] of dirs) {
        if (coords.has(tgt)) continue
        if (!incomingBearings.has(tgt)) incomingBearings.set(tgt, [])
        incomingBearings.get(tgt)!.push({ from: pS, az: wrapPositiveRad(omega + L) })
      }
    }
    for (const [tgt, rays] of incomingBearings) {
      if (coords.has(tgt) || rays.length < 2) continue
      const r1 = rays[0]!
      const r2 = rays[1]!
      const sinDiff = Math.sin(r2.az - r1.az)
      if (Math.abs(sinDiff) > 0.05) {
        const dx = r2.from.x - r1.from.x
        const dy = r2.from.y - r1.from.y
        const t = (dx * Math.sin(r2.az) - dy * Math.cos(r2.az)) / (-sinDiff)
        if (t > 0 && Number.isFinite(t)) {
          coords.set(tgt, {
            x: r1.from.x + t * Math.cos(r1.az),
            y: r1.from.y + t * Math.sin(r1.az)
          })
          progress = true
        }
      }
    }

    // 4. Trilateration 2-circle intersection when unknown point has distances to >=2 placed points
    if (!progress) {
      for (const [ptId, dNeighbors] of distMap) {
        if (coords.has(ptId)) continue
        const knownPeers = [...dNeighbors.entries()].filter(([peer]) => coords.has(peer))
        if (knownPeers.length >= 2) {
          const [k1, d1] = knownPeers[0]!
          const [k2, d2] = knownPeers[1]!
          const p1 = coords.get(k1)!
          const p2 = coords.get(k2)!
          const base = Math.hypot(p2.x - p1.x, p2.y - p1.y)
          if (base > 1e-6 && d1 + d2 > base && Math.abs(d1 - d2) < base) {
            const a = (d1 * d1 - d2 * d2 + base * base) / (2 * base)
            const h = Math.sqrt(Math.max(0, d1 * d1 - a * a))
            const ux = (p2.x - p1.x) / base
            const uy = (p2.y - p1.y) / base
            const candA = { x: p1.x + a * ux - h * uy, y: p1.y + a * uy + h * ux }
            const candB = { x: p1.x + a * ux + h * uy, y: p1.y + a * uy - h * ux }
            let chosen = candA
            if (knownPeers.length >= 3) {
              const [k3, d3] = knownPeers[2]!
              const p3 = coords.get(k3)!
              const errA = Math.abs(Math.hypot(candA.x - p3.x, candA.y - p3.y) - d3)
              const errB = Math.abs(Math.hypot(candB.x - p3.x, candB.y - p3.y) - d3)
              chosen = errB < errA ? candB : candA
            }
            coords.set(ptId, chosen)
            progress = true
          }
        }
      }
    }

    // 5. Unoriented multi-station / connecting traverse alignment fallback
    if (!progress && coords.size < allPointIds.size) {
      const localFrame = buildPolarFrame()
      if (localFrame.size >= 2) {
        const sharedKnown = [...localFrame.keys()].filter((id) => coords.has(id))
        if (sharedKnown.length >= 2) {
          const xf = solve2dProcrustesRigid(
            sharedKnown.map((id) => localFrame.get(id)!),
            sharedKnown.map((id) => coords.get(id)!)
          )
          for (const [id, lp] of localFrame) {
            if (!coords.has(id)) {
              coords.set(id, {
                x: lp.x * xf.cos - lp.y * xf.sin + xf.tx,
                y: lp.x * xf.sin + lp.y * xf.cos + xf.ty
              })
              progress = true
            }
          }
        } else if (coords.size === 0) {
          for (const [id, lp] of localFrame) {
            coords.set(id, { x: lp.x + 1_000, y: lp.y + 1_000 })
            progress = true
          }
        }
      }
    }

    // 6. Unoriented connecting angle/distance traverse between 2 known endpoints (无定向附合导线)
    if (!progress && coords.size >= 2 && coords.size < allPointIds.size) {
      for (const startKnown of knownPoints) {
        const dStart = distMap.get(startKnown.id)
        if (!dStart) continue
        for (const [nextId, firstLen] of dStart) {
          if (coords.has(nextId)) continue
          // Trace chain assuming initial azimuth 0 from startKnown -> nextId
          const temp = new Map<string, { x: number; y: number }>()
          temp.set(startKnown.id, { x: 0, y: 0 })
          temp.set(nextId, { x: firstLen, y: 0 })
          let prev = startKnown.id
          let curr = nextId
          let currAz = 0
          let endKnownId: string | null = null
          for (let step = 0; step < 64; step += 1) {
            const backAz = wrapPositiveRad(currAz + Math.PI)
            let nextHop: { id: string; az: number; dist: number } | null = null
            const angs = anglesAtStation.get(curr)?.filter((a) => a.backsight === prev) ?? []
            if (angs.length > 0) {
              const cand = angs[0]!
              const d = distMap.get(curr)?.get(cand.target)
              if (d !== undefined) nextHop = { id: cand.target, az: wrapPositiveRad(backAz + cand.angleRad), dist: d }
            } else {
              const dirs = stationDirs.get(curr)
              const backDir = dirs?.get(prev)
              if (dirs && backDir !== undefined) {
                for (const [tgt, fDir] of dirs) {
                  if (tgt === prev || (temp.has(tgt) && !coords.has(tgt))) continue
                  const d = distMap.get(curr)?.get(tgt)
                  if (d !== undefined) {
                    nextHop = { id: tgt, az: wrapPositiveRad(backAz + (fDir - backDir)), dist: d }
                    break
                  }
                }
              }
            }
            if (!nextHop) break
            const currPos = temp.get(curr)!
            temp.set(nextHop.id, {
              x: currPos.x + nextHop.dist * Math.cos(nextHop.az),
              y: currPos.y + nextHop.dist * Math.sin(nextHop.az)
            })
            if (coords.has(nextHop.id) && nextHop.id !== startKnown.id) {
              endKnownId = nextHop.id
              break
            }
            prev = curr
            curr = nextHop.id
            currAz = nextHop.az
          }
          if (endKnownId) {
            const xf = solve2dProcrustesRigid(
              [temp.get(startKnown.id)!, temp.get(endKnownId)!],
              [coords.get(startKnown.id)!, coords.get(endKnownId)!]
            )
            for (const [id, lp] of temp) {
              if (!coords.has(id)) {
                coords.set(id, {
                  x: lp.x * xf.cos - lp.y * xf.sin + xf.tx,
                  y: lp.x * xf.sin + lp.y * xf.cos + xf.ty
                })
                progress = true
              }
            }
          }
        }
      }
    }

    if (!progress) break
  }

  // Last-resort free traverse / unanchored single-station seed when 0 known points exist
  if (coords.size < allPointIds.size) {
    const firstId = [...allPointIds][0]
    if (firstId && !coords.has(firstId)) {
      coords.set(firstId, { x: 1_000, y: 1_000 })
      const dMap = distMap.get(firstId)
      const second = dMap?.entries().next().value as [string, number] | undefined
      if (second && !coords.has(second[0])) {
        coords.set(second[0], { x: 1_000 + second[1], y: 1_000 })
        return computePlaneApproximateCoordinates(
          [
            { id: firstId, x: 1_000, y: 1_000 },
            { id: second[0], x: 1_000 + second[1], y: 1_000 }
          ],
          activeObs
        )
      }
    }
  }

  return coords
}

/** Stage 3B: Universal 1D Approximate Elevation BFS Propagation (高程自动概算). */
export function computeHeightApproximateElevations(
  benchmarks: ReadonlyArray<HeightKnownBenchmark>,
  observations: ReadonlyArray<HeightObservationInput>
): Map<string, number> {
  const active = observations.filter((o) => !o.disabled)
  const heights = new Map<string, number>()
  for (const bm of benchmarks) {
    heights.set(bm.id, bm.height)
  }
  const adj = new Map<string, Array<{ to: string; dh: number }>>()
  const allIds = new Set<string>(benchmarks.map((b) => b.id))
  for (const o of active) {
    allIds.add(o.from)
    allIds.add(o.to)
    if (!adj.has(o.from)) adj.set(o.from, [])
    if (!adj.has(o.to)) adj.set(o.to, [])
    adj.get(o.from)!.push({ to: o.to, dh: o.deltaHeightM })
    adj.get(o.to)!.push({ to: o.from, dh: -o.deltaHeightM })
  }
  if (heights.size === 0 && allIds.size > 0) {
    heights.set([...allIds][0]!, 100.0)
  }
  const queue = [...heights.keys()]
  while (queue.length > 0) {
    const u = queue.shift()!
    const hu = heights.get(u)!
    for (const edge of adj.get(u) ?? []) {
      if (!heights.has(edge.to)) {
        heights.set(edge.to, hu + edge.dh)
        queue.push(edge.to)
      }
    }
  }
  for (const id of allIds) {
    if (!heights.has(id)) heights.set(id, 0)
  }
  return heights
}

// ======================= Stage 4: Pre-Adjustment Closure Engines =======================

export function computePlaneClosures(
  knownPoints: ReadonlyArray<PlaneKnownPoint>,
  observations: ReadonlyArray<PlaneObservationInput>,
  gradePreset: PlaneGradePresetId
): PlaneClosureEntry[] {
  const std = PLANE_GRADE_STANDARDS[gradePreset]
  const active = observations.filter((o) => !o.disabled)
  const knownMap = new Map(knownPoints.map((k) => [k.id, k]))
  const distMap = new Map<string, Map<string, number>>()
  for (const o of active) {
    if (o.type !== 'distance') continue
    if (!distMap.has(o.station)) distMap.set(o.station, new Map())
    if (!distMap.has(o.target)) distMap.set(o.target, new Map())
    distMap.get(o.station)!.set(o.target, o.value)
    distMap.get(o.target)!.set(o.station, o.value)
  }
  const stationDirs = new Map<string, Map<string, number>>()
  const stationAngles = new Map<string, Array<{ backsight: string; target: string; angle: number }>>()
  for (const o of active) {
    if (o.type === 'direction') {
      if (!stationDirs.has(o.station)) stationDirs.set(o.station, new Map())
      stationDirs.get(o.station)!.set(o.target, wrapPositiveRad(o.value))
    } else if (o.type === 'angle' && o.backsight) {
      if (!stationAngles.has(o.station)) stationAngles.set(o.station, [])
      stationAngles.get(o.station)!.push({
        backsight: o.backsight,
        target: o.target,
        angle: wrapPositiveRad(o.value)
      })
    }
  }

  const getTurnAngle = (back: string, st: string, fore: string): number | undefined => {
    const explicit = stationAngles.get(st)?.find((a) => a.backsight === back && a.target === fore)
    if (explicit) return explicit.angle
    const dirs = stationDirs.get(st)
    const dBack = dirs?.get(back)
    const dFore = dirs?.get(fore)
    if (dBack !== undefined && dFore !== undefined) {
      return wrapPositiveRad(dFore - dBack)
    }
    return undefined
  }

  const closures: PlaneClosureEntry[] = []

  // 1. Check closed polygon traverse loops on unknown stations connected by distances + turn angles
  const unknownGraphNodes = [...distMap.keys()].filter((id) => !knownMap.has(id))
  if (unknownGraphNodes.length >= 3) {
    // Try simple cycle detection from start node
    const start = unknownGraphNodes[0]!
    const neighbors = [...(distMap.get(start)?.keys() ?? [])].filter((id) => !knownMap.has(id))
    if (neighbors.length >= 2) {
      const visited = new Set<string>([start])
      const chain = [start, neighbors[0]!]
      visited.add(neighbors[0]!)
      let closed = false
      while (chain.length <= 64) {
        const curr = chain[chain.length - 1]!
        const prev = chain[chain.length - 2]!
        const nextCandidates = [...(distMap.get(curr)?.keys() ?? [])].filter((n) => n !== prev && !knownMap.has(n))
        if (nextCandidates.includes(start) && chain.length >= 3) {
          closed = true
          break
        }
        const unvisited = nextCandidates.find((n) => !visited.has(n))
        if (!unvisited) break
        visited.add(unvisited)
        chain.push(unvisited)
      }
      if (closed) {
        const n = chain.length
        const angles: number[] = []
        let ok = true
        for (let i = 0; i < n; i += 1) {
          const back = chain[(i - 1 + n) % n]!
          const st = chain[i]!
          const fore = chain[(i + 1) % n]!
          const ang = getTurnAngle(back, st, fore)
          if (ang === undefined) {
            ok = false
            break
          }
          angles.push(ang)
        }
        if (ok) {
          const sumAng = angles.reduce((s, a) => s + a, 0)
          const idealInterior = (n - 2) * Math.PI
          const idealExterior = (n + 2) * Math.PI
          const diffInt = sumAng - idealInterior
          const diffExt = sumAng - idealExterior
          const fBetaRad = Math.abs(diffInt) <= Math.abs(diffExt) ? diffInt : diffExt
          const fBetaArcSec = fBetaRad * RHO_ARCSEC
          const limitArcSec = std.angularClosureCoeffArcSec * Math.sqrt(n)
          let az = 0
          const firstKnownPeer = [...(distMap.get(chain[0]!)?.keys() ?? [])].find((k) => knownMap.has(k))
          if (firstKnownPeer && knownMap.has(chain[0]!)) {
            az = northEastAzimuth(knownMap.get(chain[0]!)!, knownMap.get(firstKnownPeer)!)
          }
          let sumX = 0
          let sumY = 0
          let sumS = 0
          for (let i = 0; i < n; i += 1) {
            const u = chain[i]!
            const v = chain[(i + 1) % n]!
            const s = distMap.get(u)!.get(v)!
            sumS += s
            sumX += s * Math.cos(az)
            sumY += s * Math.sin(az)
            const nextTurn = angles[(i + 1) % n]! - fBetaRad / n
            az = wrapPositiveRad(az + Math.PI + nextTurn)
          }
          const fxMm = sumX * 1_000
          const fyMm = sumY * 1_000
          const fsMm = Math.hypot(fxMm, fyMm)
          const denom = fsMm > 1e-6 ? (sumS * 1_000) / fsMm : 999_999
          closures.push({
            id: 'closed-traverse-1',
            kind: 'closed-traverse',
            label: `闭合导线环 (${chain.join(' → ')} → ${chain[0]})`,
            pointChain: [...chain, chain[0]!],
            angleCount: n,
            totalLengthM: sumS,
            angularClosureArcSec: fBetaArcSec,
            angularLimitArcSec: limitArcSec,
            fxMm,
            fyMm,
            fsMm,
            relativeClosureDenom: denom,
            relativeLimitDenom: std.traverseRelativeClosureDenom,
            passed: Math.abs(fBetaArcSec) <= limitArcSec && denom >= std.traverseRelativeClosureDenom
          })
        }
      }
    }
  }

  // 2. Check attached traverse between pairs of known stations (附合导线: KnownBack -> KnownStart -> U1..Uk -> KnownEnd -> KnownFore)
  if (knownPoints.length >= 2) {
    const startStations = knownPoints.filter((kp) => {
      const dirs = stationDirs.get(kp.id)
      const angs = stationAngles.get(kp.id)
      const hasKnownBack =
        [...(dirs?.keys() ?? [])].some((t) => t !== kp.id && knownMap.has(t)) ||
        (angs ?? []).some((a) => knownMap.has(a.backsight))
      const hasUnknownDist = [...(distMap.get(kp.id)?.keys() ?? [])].some((t) => !knownMap.has(t))
      return hasKnownBack && hasUnknownDist
    })

    for (const startKp of startStations.slice(0, 3)) {
      const backKp = knownPoints.find(
        (k) =>
          k.id !== startKp.id &&
          (stationDirs.get(startKp.id)?.has(k.id) ||
            stationAngles.get(startKp.id)?.some((a) => a.backsight === k.id))
      )
      if (!backKp) continue
      // BFS shortest distance-connected path from startKp to another known point passing through >=1 unknown point
      const queue: string[][] = [[backKp.id, startKp.id]]
      let foundChain: string[] | null = null
      while (queue.length > 0 && !foundChain) {
        const path = queue.shift()!
        const curr = path[path.length - 1]!
        const prev = path[path.length - 2]!
        for (const nxt of distMap.get(curr)?.keys() ?? []) {
          if (nxt === prev || path.includes(nxt)) continue
          if (getTurnAngle(prev, curr, nxt) === undefined) continue
          const nextPath = [...path, nxt]
          if (knownMap.has(nxt) && nextPath.length >= 4) {
            // Look for an ending foresight known point from nxt if available
            const foreKp = knownPoints.find(
              (k) => k.id !== nxt && k.id !== curr && getTurnAngle(curr, nxt, k.id) !== undefined
            )
            foundChain = foreKp ? [...nextPath, foreKp.id] : nextPath
            break
          }
          if (!knownMap.has(nxt) && nextPath.length <= 32) {
            queue.push(nextPath)
          }
        }
      }

      if (foundChain && foundChain.length >= 4) {
        const hasEndBearing =
          knownMap.has(foundChain[foundChain.length - 1]!) && knownMap.has(foundChain[foundChain.length - 2]!)
        const stationSlice = hasEndBearing ? foundChain.slice(1, -1) : foundChain.slice(1)
        if (hasEndBearing && stationSlice.length >= 2) {
          const startAz = northEastAzimuth(knownMap.get(foundChain[0]!)!, knownMap.get(foundChain[1]!)!)
          const endAz = northEastAzimuth(
            knownMap.get(foundChain[foundChain.length - 2]!)!,
            knownMap.get(foundChain[foundChain.length - 1]!)!
          )
          const turns: number[] = []
          for (let i = 1; i < foundChain.length - 1; i += 1) {
            const ang = getTurnAngle(foundChain[i - 1]!, foundChain[i]!, foundChain[i + 1]!)
            if (ang !== undefined) turns.push(ang)
          }
          if (turns.length === foundChain.length - 2) {
            let propAz = startAz
            for (const ang of turns) {
              propAz = wrapPositiveRad(propAz + Math.PI + ang)
            }
            const fBetaRad = wrapSignedRad(propAz - endAz)
            const fBetaArcSec = fBetaRad * RHO_ARCSEC
            const limitArcSec = std.angularClosureCoeffArcSec * Math.sqrt(turns.length)

            // Propagate coordinates from foundChain[1] -> foundChain[length-2] with distributed angle closure
            let currAz = startAz
            let sumX = 0
            let sumY = 0
            let sumS = 0
            for (let i = 1; i < foundChain.length - 2; i += 1) {
              const turnAdj = turns[i - 1]! - fBetaRad / turns.length
              currAz = wrapPositiveRad(currAz + Math.PI + turnAdj)
              const d = distMap.get(foundChain[i]!)!.get(foundChain[i + 1]!)!
              sumS += d
              sumX += d * Math.cos(currAz)
              sumY += d * Math.sin(currAz)
            }
            const kpStart = knownMap.get(foundChain[1]!)!
            const kpEnd = knownMap.get(foundChain[foundChain.length - 2]!)!
            const fxMm = (sumX - (kpEnd.x - kpStart.x)) * 1_000
            const fyMm = (sumY - (kpEnd.y - kpStart.y)) * 1_000
            const fsMm = Math.hypot(fxMm, fyMm)
            const denom = fsMm > 1e-6 ? (sumS * 1_000) / fsMm : 999_999
            closures.push({
              id: `attached-traverse-${foundChain[1]}-${foundChain[foundChain.length - 2]}`,
              kind: 'attached-traverse',
              label: `附合导线 (${stationSlice.join(' → ')})`,
              pointChain: stationSlice,
              angleCount: turns.length,
              totalLengthM: sumS,
              angularClosureArcSec: fBetaArcSec,
              angularLimitArcSec: limitArcSec,
              fxMm,
              fyMm,
              fsMm,
              relativeClosureDenom: denom,
              relativeLimitDenom: std.traverseRelativeClosureDenom,
              passed: Math.abs(fBetaArcSec) <= limitArcSec && denom >= std.traverseRelativeClosureDenom
            })
          }
        }
      }
    }
  }

  return closures
}

export function computeHeightClosures(
  benchmarks: ReadonlyArray<HeightKnownBenchmark>,
  observations: ReadonlyArray<HeightObservationInput>,
  gradePreset: HeightGradePresetId,
  weightingMode: 'route-length-km' | 'station-count' | 'prior-sigma' = 'route-length-km'
): { closures: HeightClosureEntry[]; accidentalPerKmMm: number | null } {
  const std = HEIGHT_GRADE_STANDARDS[gradePreset]
  const active = observations.filter((o) => !o.disabled)
  const bmMap = new Map(benchmarks.map((b) => [b.id, b.height]))
  const closures: HeightClosureEntry[] = []

  const calcLimitMm = (lengthKm: number, stations: number): number => {
    if (weightingMode === 'station-count' && stations > 0) {
      return std.closurePerSqrtStationMm * Math.sqrt(stations)
    }
    if (lengthKm > 0) {
      return std.closurePerSqrtKmMm * Math.sqrt(lengthKm)
    }
    return std.closurePerSqrtStationMm * Math.sqrt(Math.max(1, stations))
  }

  // 1. Detect paired forward/backward round-trip sections (A->B and B->A)
  const byPair = new Map<string, HeightObservationInput[]>()
  for (const o of active) {
    const key = o.from < o.to ? `${o.from}::${o.to}` : `${o.to}::${o.from}`
    if (!byPair.has(key)) byPair.set(key, [])
    byPair.get(key)!.push(o)
  }
  let sumDelta2OverR = 0
  let roundTripCount = 0
  for (const [key, list] of byPair) {
    if (list.length < 2) continue
    const [a, b] = key.split('::') as [string, string]
    const fwd = list.find((o) => o.from === a && o.to === b)
    const bwd = list.find((o) => o.from === b && o.to === a)
    if (fwd && bwd) {
      const discMm = (fwd.deltaHeightM + bwd.deltaHeightM) * 1_000
      const rKm = 0.5 * ((fwd.routeLengthKm ?? 0.1) + (bwd.routeLengthKm ?? 0.1))
      const stCount = (fwd.stationCount ?? 1) + (bwd.stationCount ?? 1)
      const limitMm = std.roundTripPerSqrtKmMm * Math.sqrt(Math.max(0.01, rKm))
      if (rKm > 0) {
        sumDelta2OverR += (discMm * discMm) / rKm
        roundTripCount += 1
      }
      closures.push({
        id: `rt-${a}-${b}`,
        kind: 'round-trip',
        label: `往返测段 (${a} ⇄ ${b})`,
        pointChain: [a, b, a],
        lengthKm: rKm,
        stationCount: stCount,
        closureMm: discMm,
        limitMm,
        passed: Math.abs(discMm) <= limitMm
      })
    }
  }
  const accidentalPerKmMm = roundTripCount > 0 ? Math.sqrt(sumDelta2OverR / (4 * roundTripCount)) : null

  // Collapse parallel sections into unique undirected edges for shortest-cycle & attached-route graph search
  type GraphEdge = { id: string; u: string; v: string; dhUV: number; lenKm: number; stations: number }
  const uniqueEdges: GraphEdge[] = []
  for (const [key, list] of byPair) {
    const [u, v] = key.split('::') as [string, string]
    let sumDh = 0
    let sumLen = 0
    let sumSt = 0
    for (const item of list) {
      sumDh += item.from === u ? item.deltaHeightM : -item.deltaHeightM
      sumLen += item.routeLengthKm ?? 0.05
      sumSt += item.stationCount ?? 1
    }
    uniqueEdges.push({
      id: key,
      u,
      v,
      dhUV: sumDh / list.length,
      lenKm: sumLen / list.length,
      stations: Math.max(1, Math.round(sumSt / list.length))
    })
  }

  // Shortest-path helper excluding one edge -> gives minimal-length elementary closed loop!
  const adj = new Map<string, GraphEdge[]>()
  for (const e of uniqueEdges) {
    if (!adj.has(e.u)) adj.set(e.u, [])
    if (!adj.has(e.v)) adj.set(e.v, [])
    adj.get(e.u)!.push(e)
    adj.get(e.v)!.push(e)
  }

  const shortestPath = (start: string, goal: string, skipEdgeId?: string): GraphEdge[] | null => {
    const dist = new Map<string, number>([[start, 0]])
    const prev = new Map<string, { node: string; edge: GraphEdge }>()
    const unvisited = new Set<string>(adj.keys())
    while (unvisited.size > 0) {
      let bestNode: string | null = null
      let bestDist = Number.POSITIVE_INFINITY
      for (const n of unvisited) {
        const d = dist.get(n) ?? Number.POSITIVE_INFINITY
        if (d < bestDist) {
          bestDist = d
          bestNode = n
        }
      }
      if (!bestNode || !Number.isFinite(bestDist)) break
      if (bestNode === goal) break
      unvisited.delete(bestNode)
      for (const e of adj.get(bestNode) ?? []) {
        if (e.id === skipEdgeId) continue
        const nxt = e.u === bestNode ? e.v : e.u
        if (!unvisited.has(nxt)) continue
        const nd = bestDist + Math.max(1e-4, e.lenKm)
        if (nd < (dist.get(nxt) ?? Number.POSITIVE_INFINITY)) {
          dist.set(nxt, nd)
          prev.set(nxt, { node: bestNode, edge: e })
        }
      }
    }
    if (!prev.has(goal)) return null
    const pathEdges: GraphEdge[] = []
    let cur = goal
    while (cur !== start) {
      const p = prev.get(cur)!
      pathEdges.unshift(p.edge)
      cur = p.node
    }
    return pathEdges
  }

  // 2. Attached routes between pairs of known benchmarks
  if (benchmarks.length >= 2) {
    for (let i = 0; i < Math.min(benchmarks.length - 1, 6); i += 1) {
      const bmA = benchmarks[i]!
      const bmB = benchmarks[i + 1]!
      const routeEdges = shortestPath(bmA.id, bmB.id)
      if (!routeEdges || routeEdges.length === 0) continue
      const chain = [bmA.id]
      let cur = bmA.id
      let sumDh = 0
      let sumLen = 0
      let sumSt = 0
      for (const e of routeEdges) {
        const nxt = e.u === cur ? e.v : e.u
        sumDh += e.u === cur ? e.dhUV : -e.dhUV
        sumLen += e.lenKm
        sumSt += e.stations
        chain.push(nxt)
        cur = nxt
      }
      const fhMm = (sumDh - (bmB.height - bmA.height)) * 1_000
      const limitMm = calcLimitMm(sumLen, sumSt)
      closures.push({
        id: `attached-${bmA.id}-${bmB.id}`,
        kind: 'attached-route',
        label: `附合水准路线 (${bmA.id} → ${bmB.id})`,
        pointChain: chain,
        lengthKm: sumLen,
        stationCount: sumSt,
        closureMm: fhMm,
        limitMm,
        passed: Math.abs(fhMm) <= limitMm
      })
    }
  }

  // 3. Independent elementary closed loops (deduplicated by sorted edge-id signature)
  const seenLoopSigs = new Set<string>()
  for (const chord of uniqueEdges) {
    const pathBack = shortestPath(chord.v, chord.u, chord.id)
    if (!pathBack || pathBack.length < 2) continue
    const loopEdges = [chord, ...pathBack]
    const sig = loopEdges.map((e) => e.id).sort().join('|')
    if (seenLoopSigs.has(sig)) continue
    seenLoopSigs.add(sig)

    const chain = [chord.u, chord.v]
    let cur = chord.v
    let sumDh = chord.dhUV
    let sumLen = chord.lenKm
    let sumSt = chord.stations
    for (const e of pathBack) {
      const nxt = e.u === cur ? e.v : e.u
      sumDh += e.u === cur ? e.dhUV : -e.dhUV
      sumLen += e.lenKm
      sumSt += e.stations
      chain.push(nxt)
      cur = nxt
    }
    const fhMm = sumDh * 1_000
    const limitMm = calcLimitMm(sumLen, sumSt)
    closures.push({
      id: `loop-${seenLoopSigs.size}`,
      kind: 'closed-loop',
      label: `闭合水准环 #${seenLoopSigs.size} (${chain.join(' → ')})`,
      pointChain: chain,
      lengthKm: sumLen,
      stationCount: sumSt,
      closureMm: fhMm,
      limitMm,
      passed: Math.abs(fhMm) <= limitMm
    })
  }

  return { closures, accidentalPerKmMm }
}

// ======================= Stage 5 & 6: Rigorous 2D Plane Network Solver =======================

function computeEllipseFrom2x2Mm(sxxM2: number, sxyM2: number, syyM2: number): {
  majorMm: number
  minorMm: number
  azimuthDeg: number
} {
  const halfSum = 0.5 * (sxxM2 + syyM2)
  const halfDiff = 0.5 * (sxxM2 - syyM2)
  const rad = Math.sqrt(Math.max(0, halfDiff * halfDiff + sxyM2 * sxyM2))
  const majorM = Math.sqrt(Math.max(0, halfSum + rad))
  const minorM = Math.sqrt(Math.max(0, halfSum - rad))
  // Since X=North and Y=East, angle from +X(North) clockwise toward +Y(East) is 0.5 * atan2(2*sxy, sxx - syy)
  let thetaRad = 0.5 * Math.atan2(2 * sxyM2, sxxM2 - syyM2)
  if (thetaRad < 0) thetaRad += Math.PI
  return {
    majorMm: majorM * 1_000,
    minorMm: minorM * 1_000,
    azimuthDeg: thetaRad * RAD_TO_DEG
  }
}

export type PlaneAdjustmentOptions = Readonly<{
  knownPoints: ReadonlyArray<PlaneKnownPoint>
  observations: ReadonlyArray<PlaneObservationInput>
  seedCoordinates?: ReadonlyMap<string, { x: number; y: number }>
  datumMode?: 'fixed' | 'minimum-constraint' | 'free'
  /** Canonical Chinese NE (X=North, Y=East, default) or legacy EN (X=East, Y=North). */
  coordinateOrder?: 'NE' | 'EN'
  gradePreset?: PlaneGradePresetId
  directionSigmaArcSec?: number
  distanceFixedMm?: number
  distancePpm?: number
  enableHvce?: boolean
  /** Exact multi-group Helmert VCE (default) or legacy 2-group ratio. */
  hvceMode?: 'exact-multi-group' | 'legacy-2group'
  enableRobustIgg3?: boolean
  /** Robust M-estimator schedule when enableRobustIgg3 is true (default Huber warm-start -> MAD-IGG3). */
  robustMode?: 'huber-igg3' | 'mad-igg3'
  /** Solver backend: 'auto' chooses sparse Schur+RCM+LDL^T above 120 unknowns. */
  solverMode?: 'auto' | 'dense' | 'sparse'
  maxIterations?: number
  convergenceTolerance?: number
  alpha0?: number
  beta0?: number
  globalAlpha?: number
  projectionReduction?: ProjectionReductionConfig
  skipFreeComparison?: boolean
}>

function orthonormalizeColumns(vectors: number[][]): number[][] {
  const basis: number[][] = []
  for (const raw of vectors) {
    const v = [...raw]
    for (const q of basis) {
      let dot = 0
      for (let i = 0; i < v.length; i += 1) dot += v[i]! * q[i]!
      for (let i = 0; i < v.length; i += 1) v[i]! -= dot * q[i]!
    }
    let norm2 = 0
    for (let i = 0; i < v.length; i += 1) norm2 += v[i]! * v[i]!
    const norm = Math.sqrt(norm2)
    if (norm > 1e-12) {
      basis.push(v.map((val) => val / norm))
    }
  }
  return basis
}

export function solveRigorousPlaneNetwork(params: PlaneAdjustmentOptions): PlaneAdjustmentSolution {
  const tStart = performance.now()
  const coordinateOrder = params.coordinateOrder ?? 'NE'
  // If caller uses EN convention (X=East, Y=North), swap X<->Y at boundary so all
  // internal geodetic geometry, Tienstra, closures, and nullspaces run in canonical NE.
  const swapPt = <T extends { x: number; y: number }>(pt: T): T =>
    coordinateOrder === 'EN' ? { ...pt, x: pt.y, y: pt.x } : pt
  const effectiveKnownInputs: PlaneKnownPoint[] =
    coordinateOrder === 'EN' ? params.knownPoints.map((kp) => swapPt(kp)) : [...params.knownPoints]
  const effectiveSeedInputs: Map<string, { x: number; y: number }> | undefined =
    params.seedCoordinates
      ? new Map([...params.seedCoordinates.entries()].map(([id, pt]) => [id, swapPt(pt)]))
      : undefined

  const gradePreset = params.gradePreset ?? 'cpiii-1sec'
  const std = PLANE_GRADE_STANDARDS[gradePreset]
  const baseDirSigma = params.directionSigmaArcSec ?? std.directionSigmaArcSec
  const distFixedMm = params.distanceFixedMm ?? std.distanceFixedMm
  const distPpm = params.distancePpm ?? std.distancePpm
  const requestedDatum = params.datumMode ?? (effectiveKnownInputs.length >= 2 ? 'fixed' : 'minimum-constraint')
  const maxIterations = params.maxIterations ?? 30
  const convTol = params.convergenceTolerance ?? 1e-8
  const alpha0 = params.alpha0 ?? 0.001
  const beta0 = params.beta0 ?? 0.80
  const globalAlpha = params.globalAlpha ?? 0.05

  // Step 1: Approximate coordinates
  const rawActiveObs = params.observations.filter((o) => !o.disabled)
  const approxMap = computePlaneApproximateCoordinates(effectiveKnownInputs, rawActiveObs, effectiveSeedInputs)

  // Step 2: Optional Geodetic Distance Two-Reductions
  const coordWithH = new Map<string, { x: number; y: number; height?: number }>()
  for (const [id, xy] of approxMap) coordWithH.set(id, { ...xy })
  for (const kp of effectiveKnownInputs) coordWithH.set(kp.id, { x: kp.x, y: kp.y, height: kp.height })
  const { observations: reducedObs, records: distanceReductions } = applyGeodeticDistanceReductions(
    rawActiveObs,
    coordWithH,
    params.projectionReduction
  )

  // Step 3: Pre-adjustment closures (skip on huge sparse networks > 300 obs unless needed)
  const closures = reducedObs.length <= 600 ? computePlaneClosures(effectiveKnownInputs, reducedObs, gradePreset) : []

  // Step 4: Determine fixed points vs minimal-constraint vs free inner-constraint
  const hasDistanceObs = reducedObs.some((o) => o.type === 'distance')
  const hasAzimuthObs = reducedObs.some((o) => o.type === 'azimuth')
  const effectiveKnownMap = new Map<string, PlaneKnownPoint>()
  let minimalAzimuthPair: { from: string; to: string; azimuthRad: number; distanceM: number } | null = null
  let effectiveDatumMode: 'fixed' | 'minimum-constraint' | 'free' = requestedDatum

  if (requestedDatum === 'fixed' && effectiveKnownInputs.length >= 2) {
    for (const kp of effectiveKnownInputs) effectiveKnownMap.set(kp.id, kp)
  } else if (requestedDatum === 'free') {
    effectiveDatumMode = 'free'
  } else {
    // True 3-DOF minimal constraint (or 4-DOF for pure triangulation without distances):
    // fix 1 point (X, Y) + 1 azimuth (+ 1 scale distance only when no distance obs exist)
    effectiveDatumMode = 'minimum-constraint'
    const anchor = effectiveKnownInputs[0] ?? (() => {
      const firstId = [...approxMap.keys()][0]!
      const pt = approxMap.get(firstId)!
      return { id: firstId, x: pt.x, y: pt.y }
    })()
    effectiveKnownMap.set(anchor.id, anchor)
    const peerId =
      effectiveKnownInputs[1]?.id ??
      (() => {
        const aPt = approxMap.get(anchor.id)
        if (!aPt) return [...approxMap.keys()].find((id) => id !== anchor.id)
        let farthestId: string | undefined
        let maxDist = -1
        for (const [cid, cpt] of approxMap) {
          if (cid === anchor.id) continue
          const d = Math.hypot(cpt.x - aPt.x, cpt.y - aPt.y)
          if (d > maxDist) {
            maxDist = d
            farthestId = cid
          }
        }
        return farthestId
      })()
    if (peerId && approxMap.has(anchor.id) && approxMap.has(peerId)) {
      const pA = approxMap.get(anchor.id)!
      const pB = approxMap.get(peerId)!
      minimalAzimuthPair = {
        from: anchor.id,
        to: peerId,
        azimuthRad: northEastAzimuth(pA, pB),
        distanceM: Math.hypot(pB.x - pA.x, pB.y - pA.y)
      }
    }
  }

  // Collect all participating point IDs & direction stations
  const allIds: string[] = []
  const seenIds = new Set<string>()
  const registerId = (id: string): void => {
    if (!seenIds.has(id)) {
      seenIds.add(id)
      allIds.push(id)
    }
  }
  for (const kp of effectiveKnownInputs) registerId(kp.id)
  for (const o of reducedObs) {
    registerId(o.station)
    registerId(o.target)
    if (o.backsight) registerId(o.backsight)
  }

  const directionStations = [...new Set(reducedObs.filter((o) => o.type === 'direction').map((o) => o.station))]
  const stationSet = new Set(reducedObs.map((o) => o.station))
  const unknownPointIds = allIds.filter((id) => !effectiveKnownMap.has(id))
  const coordUnknownCount = 2 * unknownPointIds.length
  const oriUnknownCount = directionStations.length
  const ptIdx = new Map(unknownPointIds.map((id, i) => [id, 2 * i]))
  const oriIdx = new Map(directionStations.map((st, i) => [st, coordUnknownCount + i]))
  const oriLocalIdx = new Map(directionStations.map((st, i) => [st, i]))
  const u = coordUnknownCount + oriUnknownCount

  const useSparse =
    effectiveDatumMode !== 'free' &&
    u > 0 &&
    (params.solverMode === 'sparse' || (params.solverMode !== 'dense' && u > 120))

  // Initialize parameter vector x = [X_1, Y_1, ..., omega_1 (rad), ...]
  const x = new Array<number>(u).fill(0)
  for (const [id, base] of ptIdx) {
    const seed = approxMap.get(id) ?? { x: 1_000, y: 1_000 }
    x[base] = seed.x
    x[base + 1] = seed.y
  }
  const getCoord = (id: string, vec: readonly number[]): { x: number; y: number } => {
    const idx = ptIdx.get(id)
    if (idx !== undefined) return { x: vec[idx]!, y: vec[idx + 1]! }
    const kp = effectiveKnownMap.get(id)
    if (kp) return { x: kp.x, y: kp.y }
    return approxMap.get(id) ?? { x: 0, y: 0 }
  }
  for (const st of directionStations) {
    const oIdx = oriIdx.get(st)!
    const firstDir = reducedObs.find((o) => o.type === 'direction' && o.station === st)
    if (firstDir) {
      const pS = getCoord(st, x)
      const pT = getCoord(firstDir.target, x)
      x[oIdx] = wrapPositiveRad(northEastAzimuth(pS, pT) - firstDir.value)
    }
  }

  // Prior sigmas (angular in arcsec, linear in mm -> Jacobian rows scaled to arcsec and mm!)
  const isAngularObs = reducedObs.map((o) => o.type !== 'distance')
  const isDistanceObs = reducedObs.map((o) => o.type === 'distance')
  const isAzimuthObs = reducedObs.map((o) => o.type === 'azimuth')
  const baseSigmas = reducedObs.map((o) => {
    if (o.sigmaOverride !== undefined && o.sigmaOverride > 0) return o.sigmaOverride
    if (o.type === 'distance') {
      return Math.hypot(distFixedMm, (distPpm * o.value) / 1_000)
    }
    if (o.type === 'angle') {
      return baseDirSigma * Math.SQRT2
    }
    return baseDirSigma
  })

  // Sparse observation linearization helper (shared by both dense and sparse solvers)
  const buildSparseLinearization = (
    vec: readonly number[],
    effSigmas: readonly number[]
  ): { rows: SparsePlaneObservationRow[]; lVec: number[]; valid: boolean } => {
    const rows: SparsePlaneObservationRow[] = new Array(reducedObs.length)
    const lVec = new Array<number>(reducedObs.length).fill(0)
    let valid = true

    for (let row = 0; row < reducedObs.length; row += 1) {
      const obs = reducedObs[row]!
      const coordMap = new Map<number, number>()
      const addPt = (id: string, cx: number, cy: number): void => {
        const idx = ptIdx.get(id)
        if (idx !== undefined) {
          coordMap.set(idx, (coordMap.get(idx) ?? 0) + cx)
          coordMap.set(idx + 1, (coordMap.get(idx + 1) ?? 0) + cy)
        }
      }

      let orientationIndex: number | undefined
      let orientationCoeff: number | undefined

      if (obs.type === 'direction' || obs.type === 'azimuth') {
        const pS = getCoord(obs.station, vec)
        const pT = getCoord(obs.target, vec)
        const dx = pT.x - pS.x
        const dy = pT.y - pS.y
        const r2 = dx * dx + dy * dy
        if (!(r2 > 1e-12)) {
          valid = false
          rows[row] = { coordEntries: [], misclosure: Number.NaN, weight: 0 }
          lVec[row] = Number.NaN
          continue
        }
        const az = Math.atan2(dy, dx)
        const omega = obs.type === 'direction' ? vec[oriIdx.get(obs.station)!]! : 0
        const pred = az - omega
        lVec[row] = wrapSignedRad(obs.value - pred) * RHO_ARCSEC
        const dXTarget = (-dy / r2) * RHO_ARCSEC
        const dYTarget = (dx / r2) * RHO_ARCSEC
        addPt(obs.station, -dXTarget, -dYTarget)
        addPt(obs.target, dXTarget, dYTarget)
        if (obs.type === 'direction') {
          orientationIndex = oriLocalIdx.get(obs.station)!
          orientationCoeff = -RHO_ARCSEC
        }
      } else if (obs.type === 'angle' && obs.backsight) {
        const pS = getCoord(obs.station, vec)
        const pB = getCoord(obs.backsight, vec)
        const pF = getCoord(obs.target, vec)
        const dxB = pB.x - pS.x
        const dyB = pB.y - pS.y
        const r2B = dxB * dxB + dyB * dyB
        const dxF = pF.x - pS.x
        const dyF = pF.y - pS.y
        const r2F = dxF * dxF + dyF * dyF
        if (!(r2B > 1e-12) || !(r2F > 1e-12)) {
          valid = false
          rows[row] = { coordEntries: [], misclosure: Number.NaN, weight: 0 }
          lVec[row] = Number.NaN
          continue
        }
        const pred = Math.atan2(dyF, dxF) - Math.atan2(dyB, dxB)
        lVec[row] = wrapSignedRad(obs.value - pred) * RHO_ARCSEC
        const dXF = (-dyF / r2F) * RHO_ARCSEC
        const dYF = (dxF / r2F) * RHO_ARCSEC
        const dXB = (-dyB / r2B) * RHO_ARCSEC
        const dYB = (dxB / r2B) * RHO_ARCSEC
        addPt(obs.target, dXF, dYF)
        addPt(obs.backsight, -dXB, -dYB)
        addPt(obs.station, -(dXF - dXB), -(dYF - dYB))
      } else if (obs.type === 'distance') {
        const pS = getCoord(obs.station, vec)
        const pT = getCoord(obs.target, vec)
        const dx = pT.x - pS.x
        const dy = pT.y - pS.y
        const dist = Math.hypot(dx, dy)
        if (!(dist > 1e-9)) {
          valid = false
          rows[row] = { coordEntries: [], misclosure: Number.NaN, weight: 0 }
          lVec[row] = Number.NaN
          continue
        }
        lVec[row] = (obs.value - dist) * 1_000
        const cx = (dx / dist) * 1_000
        const cy = (dy / dist) * 1_000
        addPt(obs.station, -cx, -cy)
        addPt(obs.target, cx, cy)
      }

      const coordEntries: SparseEntry[] = []
      for (const [index, value] of coordMap) {
        if (value !== 0) coordEntries.push({ index, value })
      }
      const sig = effSigmas[row]!
      const weight = 1 / (sig * sig)
      rows[row] = {
        coordEntries,
        ...(orientationIndex !== undefined ? { orientationIndex, orientationCoeff } : {}),
        misclosure: lVec[row]!,
        weight
      }
    }

    return { rows, lVec, valid }
  }

  // Exact nonlinear weighted residual sum of squares J(x) = v(x)^T P v(x)
  const evalPlaneObjective = (vec: readonly number[], effSigmas: readonly number[]): number => {
    let sum = 0
    for (let row = 0; row < reducedObs.length; row += 1) {
      const obs = reducedObs[row]!
      let misclosure = 0
      if (obs.type === 'direction' || obs.type === 'azimuth') {
        const pS = getCoord(obs.station, vec)
        const pT = getCoord(obs.target, vec)
        const dx = pT.x - pS.x
        const dy = pT.y - pS.y
        if (!(dx * dx + dy * dy > 1e-12)) return Number.POSITIVE_INFINITY
        const omega = obs.type === 'direction' ? vec[oriIdx.get(obs.station)!]! : 0
        misclosure = wrapSignedRad(obs.value - (Math.atan2(dy, dx) - omega)) * RHO_ARCSEC
      } else if (obs.type === 'angle' && obs.backsight) {
        const pS = getCoord(obs.station, vec)
        const pB = getCoord(obs.backsight, vec)
        const pF = getCoord(obs.target, vec)
        const dxB = pB.x - pS.x
        const dyB = pB.y - pS.y
        const dxF = pF.x - pS.x
        const dyF = pF.y - pS.y
        if (!(dxB * dxB + dyB * dyB > 1e-12) || !(dxF * dxF + dyF * dyF > 1e-12)) return Number.POSITIVE_INFINITY
        misclosure = wrapSignedRad(obs.value - (Math.atan2(dyF, dxF) - Math.atan2(dyB, dxB))) * RHO_ARCSEC
      } else if (obs.type === 'distance') {
        const pS = getCoord(obs.station, vec)
        const pT = getCoord(obs.target, vec)
        const dist = Math.hypot(pT.x - pS.x, pT.y - pS.y)
        if (!(dist > 1e-9)) return Number.POSITIVE_INFINITY
        misclosure = (obs.value - dist) * 1_000
      }
      if (!Number.isFinite(misclosure)) return Number.POSITIVE_INFINITY
      const scaled = misclosure / effSigmas[row]!
      sum += scaled * scaled
    }
    return sum
  }

  // Helper to build minimal-constraint KKT rows C * dx = w
  const buildMinimalConstraintKkt = (vec: readonly number[]): Array<{ entries: SparseEntry[]; rhs: number }> => {
    if (effectiveDatumMode !== 'minimum-constraint' || !minimalAzimuthPair) return []
    const idxB = ptIdx.get(minimalAzimuthPair.to)
    if (idxB === undefined) return []
    const pA = getCoord(minimalAzimuthPair.from, vec)
    const pB = getCoord(minimalAzimuthPair.to, vec)
    const dx = pB.x - pA.x
    const dy = pB.y - pA.y
    const r2 = Math.max(1e-9, dx * dx + dy * dy)
    const r = Math.sqrt(r2)
    const rows: Array<{ entries: SparseEntry[]; rhs: number }> = [
      {
        entries: [
          { index: idxB, value: (-dy / r2) * RHO_ARCSEC },
          { index: idxB + 1, value: (dx / r2) * RHO_ARCSEC }
        ],
        rhs: wrapSignedRad(minimalAzimuthPair.azimuthRad - Math.atan2(dy, dx)) * RHO_ARCSEC
      }
    ]
    // For pure triangulation (no distances) in minimum-constraint mode, fix anchor->peer distance too
    if (!hasDistanceObs && minimalAzimuthPair.distanceM > 1e-6) {
      rows.push({
        entries: [
          { index: idxB, value: (dx / r) * 1_000 },
          { index: idxB + 1, value: (dy / r) * 1_000 }
        ],
        rhs: (minimalAzimuthPair.distanceM - r) * 1_000
      })
    }
    return rows
  }

  // Helper to build exact free-network nullspace basis G spanning ker(N)
  const buildFreeNullspaceBasis = (vec: readonly number[]): number[][] => {
    if (effectiveDatumMode !== 'free' || unknownPointIds.length < 2) return []
    let cx = 0
    let cy = 0
    for (const id of unknownPointIds) {
      const c = getCoord(id, vec)
      cx += c.x
      cy += c.y
    }
    cx /= unknownPointIds.length
    cy /= unknownPointIds.length

    const g0 = new Array<number>(u).fill(0)
    const g1 = new Array<number>(u).fill(0)
    const g2 = new Array<number>(u).fill(0)
    const g3 = new Array<number>(u).fill(0)
    for (const id of unknownPointIds) {
      const idx = ptIdx.get(id)!
      const c = getCoord(id, vec)
      g0[idx] = 1
      g1[idx + 1] = 1
      g2[idx] = -(c.y - cy)
      g2[idx + 1] = c.x - cx
      g3[idx] = c.x - cx
      g3[idx + 1] = c.y - cy
    }
    // Crucial: populate station orientation unknown entries delta_omega_j = +1 in g2
    // so that A * g2 = 0 and N * g2 = 0 identically!
    for (const st of directionStations) {
      g2[oriIdx.get(st)!] = 1
    }

    const rawBasis: number[][] = [g0, g1]
    if (!hasAzimuthObs) rawBasis.push(g2)
    // Pure triangulation (no distance observations) has an additional scale rank deficiency
    if (!hasDistanceObs) rawBasis.push(g3)
    return orthonormalizeColumns(rawBasis)
  }

  let distSigmaScale = 1.0
  let azSigmaScale = 1.0
  const iggFactors = new Array<number>(reducedObs.length).fill(1.0)
  const hvceHistory: HvceIterationStep[] = []
  let hvceMultiGroupSummary: PlaneAdjustmentSolution['hvceMultiGroup']
  let totalGaussNewtonIters = 0
  let converged = false

  let finalV: number[] = new Array<number>(reducedObs.length).fill(0)
  let finalEffSigmas: number[] = [...baseSigmas]
  let finalQxx: number[][] = []
  let finalSparseGetQ: ((i: number, j: number) => number) | null = null
  let finalOrientationCofactors: number[] = new Array<number>(oriUnknownCount).fill(0)
  let finalRedundancies: number[] = new Array<number>(reducedObs.length).fill(0)
  let finalDatumDefect = 0
  let finalNullspaceResidual: number | undefined
  let finalSolverUsed: PlaneAdjustmentSolution['solverUsed'] = useSparse
    ? effectiveDatumMode === 'minimum-constraint'
      ? 'sparse-kkt'
      : 'sparse-schur-ldlt'
    : effectiveDatumMode === 'free'
      ? 'dense-free-pinv'
      : effectiveDatumMode === 'minimum-constraint'
        ? 'dense-kkt'
        : 'dense'
  let cachedRcm: RcmOrderingResult | undefined
  let finalDenseA: number[][] = []

  const hasBothGroups = isAngularObs.some(Boolean) && isDistanceObs.some(Boolean)
  const hasSeparateAzimuth = isAzimuthObs.some(Boolean) && reducedObs.some((o) => o.type === 'direction' || o.type === 'angle')
  const outerLoops = params.enableHvce && hasBothGroups ? 10 : 1

  for (let outer = 0; outer < outerLoops; outer += 1) {
    const robustSchedule: Array<'none' | 'huber' | 'igg3'> = !params.enableRobustIgg3
      ? ['none']
      : params.robustMode === 'mad-igg3'
        ? ['none', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3']
        : ['none', 'huber', 'huber', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3']

    for (let rPass = 0; rPass < robustSchedule.length; rPass += 1) {
      const effSigmas = baseSigmas.map((s, i) => {
        const groupScale = isDistanceObs[i]
          ? distSigmaScale
          : isAzimuthObs[i] && hasSeparateAzimuth
            ? azSigmaScale
            : 1.0
        const iggW = Math.max(1e-4, iggFactors[i]!)
        return (s * groupScale) / Math.sqrt(iggW)
      })

      let innerConverged = u === 0
      let solvedAtFinal = u === 0
      let lmLambda = 0
      const initialObj = evalPlaneObjective(x, effSigmas)
      let currentObj = initialObj

      // Helper to solve linearized system at (rows, vec) with optional LM damping lambda
      const solveLinearStep = (
        rows: ReadonlyArray<SparsePlaneObservationRow>,
        vec: readonly number[],
        lambda: number,
        needCovariance: boolean
      ): {
        ok: boolean
        step: number[]
        qxxDense?: number[][]
        getSparseQ?: (i: number, j: number) => number
        oriCofactors?: number[]
        redundancies?: number[]
        datumDefect: number
        nullspaceRes?: number
        denseA?: number[][]
      } => {
        if (u === 0) {
          return { ok: true, step: [], qxxDense: [], redundancies: new Array(reducedObs.length).fill(1), datumDefect: 0 }
        }

        if (useSparse) {
          const schur = schurEliminateOrientations(coordUnknownCount, oriUnknownCount, rows)
          if (schur.singularOrientations.length > 0 && lambda === 0) {
            return { ok: false, step: [], datumDefect: 0 }
          }
          if (!cachedRcm) {
            cachedRcm = computeRcmOrdering(schur.reducedMatrix)
          }

          if (effectiveDatumMode === 'minimum-constraint') {
            const kktRows = buildMinimalConstraintKkt(vec)
            const kktSolved = solveKktSparse(schur.reducedMatrix, schur.reducedRhs, kktRows, {
              ordering: cachedRcm,
              computeSelectedInverse: needCovariance,
              lmLambda: lambda
            })
            if (!kktSolved.ok) return { ok: false, step: [], datumDefect: kktRows.length }
            const omegaStep = schurBackSubstituteOrientations(schur, kktSolved.solution)
            const fullStep = new Array<number>(u)
            for (let i = 0; i < coordUnknownCount; i += 1) fullStep[i] = kktSolved.solution[i]!
            for (let j = 0; j < oriUnknownCount; j += 1) fullStep[coordUnknownCount + j] = omegaStep[j]!
            let getSparseQ: ((i: number, j: number) => number) | undefined
            let oriCofactors: number[] | undefined
            let redundancies: number[] | undefined
            if (needCovariance) {
              getSparseQ = (i: number, j: number) => kktSolved.getInverseEntry(i, j) ?? 0
              oriCofactors = new Array<number>(oriUnknownCount)
              for (let j = 0; j < oriUnknownCount; j += 1) {
                oriCofactors[j] = computeSchurOrientationCofactor(schur, j, getSparseQ)
              }
              redundancies = rows.map((obs) => {
                const qObs = computeSchurObservationCofactor(schur, obs, getSparseQ!)
                return Math.max(0, Math.min(1, 1 - obs.weight * qObs))
              })
            }
            return {
              ok: true,
              step: fullStep,
              getSparseQ,
              oriCofactors,
              redundancies,
              datumDefect: kktRows.length
            }
          }

          // Sparse fixed mode: Schur + RCM + Skyline LDL^T + Takahashi inverse
          const sparseRes = solveSparseSymmetricSystem(schur.reducedMatrix, schur.reducedRhs, {
            ordering: cachedRcm,
            computeSelectedInverse: needCovariance,
            lmLambda: lambda
          })
          if (!sparseRes.ok) return { ok: false, step: [], datumDefect: 0 }
          const omegaStep = schurBackSubstituteOrientations(schur, sparseRes.solution)
          const fullStep = new Array<number>(u)
          for (let i = 0; i < coordUnknownCount; i += 1) fullStep[i] = sparseRes.solution[i]!
          for (let j = 0; j < oriUnknownCount; j += 1) fullStep[coordUnknownCount + j] = omegaStep[j]!
          let getSparseQ: ((i: number, j: number) => number) | undefined
          let oriCofactors: number[] | undefined
          let redundancies: number[] | undefined
          if (needCovariance) {
            getSparseQ = (i: number, j: number) => sparseRes.getInverseEntry(i, j) ?? 0
            oriCofactors = new Array<number>(oriUnknownCount)
            for (let j = 0; j < oriUnknownCount; j += 1) {
              oriCofactors[j] = computeSchurOrientationCofactor(schur, j, getSparseQ)
            }
            redundancies = rows.map((obs) => {
              const qObs = computeSchurObservationCofactor(schur, obs, getSparseQ!)
              return Math.max(0, Math.min(1, 1 - obs.weight * qObs))
            })
          }
          return {
            ok: true,
            step: fullStep,
            getSparseQ,
            oriCofactors,
            redundancies,
            datumDefect: 0
          }
        }

        // Dense path (supports exact fixed, exact KKT minimum-constraint, and exact Moore-Penrose free-net!)
        const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
        const rhs = new Array<number>(u).fill(0)
        const denseA = needCovariance
          ? Array.from({ length: rows.length }, () => new Array<number>(u).fill(0))
          : undefined

        for (let r = 0; r < rows.length; r += 1) {
          const obs = rows[r]!
          const w = obs.weight
          const lr = obs.misclosure
          const nz: SparseEntry[] = [...obs.coordEntries]
          if (obs.orientationIndex !== undefined && obs.orientationCoeff !== undefined) {
            nz.push({ index: coordUnknownCount + obs.orientationIndex, value: obs.orientationCoeff })
          }
          if (denseA) {
            const rowA = denseA[r]!
            for (const e of nz) rowA[e.index] = (rowA[e.index] ?? 0) + e.value
          }
          for (let a = 0; a < nz.length; a += 1) {
            const ea = nz[a]!
            const aiw = ea.value * w
            rhs[ea.index]! += aiw * lr
            for (let b = a; b < nz.length; b += 1) {
              const eb = nz[b]!
              const val = aiw * eb.value
              N[ea.index]![eb.index]! += val
              if (ea.index !== eb.index) N[eb.index]![ea.index]! += val
            }
          }
        }

        if (effectiveDatumMode === 'free' && unknownPointIds.length >= 2) {
          const GNorm = buildFreeNullspaceBasis(vec)
          let nullspaceRes = 0
          if (needCovariance && GNorm.length > 0) {
            let maxN = 0
            for (let i = 0; i < u; i += 1) {
              for (let j = 0; j < u; j += 1) {
                const av = Math.abs(N[i]![j]!)
                if (av > maxN) maxN = av
              }
            }
            let maxNg = 0
            for (const g of GNorm) {
              for (let i = 0; i < u; i += 1) {
                let s = 0
                for (let j = 0; j < u; j += 1) s += N[i]![j]! * g[j]!
                if (Math.abs(s) > maxNg) maxNg = Math.abs(s)
              }
            }
            nullspaceRes = maxN > 0 ? maxNg / maxN : 0
          }

          // Condition-matched penalty gamma for exact Moore-Penrose pseudoinverse:
          // (N + gamma * G G^T)^-1 = N^+ + (1/gamma) * G G^T
          const posDiags: number[] = []
          for (let i = 0; i < u; i += 1) {
            if (N[i]![i]! > 0) posDiags.push(N[i]![i]!)
          }
          posDiags.sort((a, b) => a - b)
          const gamma = posDiags.length > 0 ? Math.max(1, posDiags[Math.floor(posDiags.length / 2)]!) : 1

          const Naug = N.map((row) => [...row])
          if (lambda > 0) {
            for (let i = 0; i < u; i += 1) {
              Naug[i]![i]! += lambda * Math.max(1e-6, Math.abs(N[i]![i]!))
            }
          }
          for (const gn of GNorm) {
            for (let i = 0; i < u; i += 1) {
              for (let j = 0; j < u; j += 1) {
                Naug[i]![j]! += gamma * gn[i]! * gn[j]!
              }
            }
          }

          const Qaug = invertSymmetricPositiveDefiniteOrSvd(Naug)
          if (!Qaug) return { ok: false, step: [], datumDefect: GNorm.length }

          const step = new Array<number>(u).fill(0)
          for (let i = 0; i < u; i += 1) {
            let s = 0
            for (let j = 0; j < u; j += 1) s += Qaug[i]![j]! * rhs[j]!
            step[i] = s
          }
          // Project step orthogonally out of ker(N) (exact zero datum drift even when damped)
          for (const gn of GNorm) {
            let dot = 0
            for (let i = 0; i < u; i += 1) dot += gn[i]! * step[i]!
            for (let i = 0; i < u; i += 1) step[i]! -= dot * gn[i]!
          }

          let qxxDense: number[][] | undefined
          let oriCofactors: number[] | undefined
          let redundancies: number[] | undefined
          if (needCovariance) {
            const invGamma = 1 / gamma
            qxxDense = Qaug.map((row) => [...row])
            for (const gn of GNorm) {
              for (let i = 0; i < u; i += 1) {
                for (let j = 0; j < u; j += 1) {
                  qxxDense[i]![j]! -= invGamma * gn[i]! * gn[j]!
                }
              }
            }
            // Symmetrize Qxx
            for (let i = 0; i < u; i += 1) {
              for (let j = i + 1; j < u; j += 1) {
                const sym = 0.5 * (qxxDense[i]![j]! + qxxDense[j]![i]!)
                qxxDense[i]![j] = sym
                qxxDense[j]![i] = sym
              }
            }
            oriCofactors = Array.from({ length: oriUnknownCount }, (_, j) => qxxDense![coordUnknownCount + j]![coordUnknownCount + j]!)
            redundancies = computeDenseRedundancies(rows, qxxDense, coordUnknownCount)
          }
          return {
            ok: true,
            step,
            qxxDense,
            oriCofactors,
            redundancies,
            datumDefect: GNorm.length,
            nullspaceRes,
            denseA
          }
        }

        if (effectiveDatumMode === 'minimum-constraint') {
          const kktRows = buildMinimalConstraintKkt(vec)
          if (lambda > 0) {
            for (let i = 0; i < u; i += 1) {
              N[i]![i]! += lambda * Math.max(1e-6, Math.abs(N[i]![i]!))
            }
          }
          const C = kktRows.map((kr) => {
            const row = new Array<number>(u).fill(0)
            for (const e of kr.entries) row[e.index] = e.value
            return row
          })
          const wVec = kktRows.map((kr) => kr.rhs)
          const kkt = solveKktBorderedDense(N, rhs, C, wVec)
          if (!kkt.ok) return { ok: false, step: [], datumDefect: kktRows.length }
          const oriCofactors = needCovariance
            ? Array.from({ length: oriUnknownCount }, (_, j) => kkt.covariance[coordUnknownCount + j]![coordUnknownCount + j]!)
            : undefined
          const redundancies = needCovariance
            ? computeDenseRedundancies(rows, kkt.covariance, coordUnknownCount)
            : undefined
          return {
            ok: true,
            step: kkt.solution,
            qxxDense: needCovariance ? kkt.covariance : undefined,
            oriCofactors,
            redundancies,
            datumDefect: kktRows.length,
            denseA
          }
        }

        // Dense fixed mode
        if (lambda > 0) {
          for (let i = 0; i < u; i += 1) {
            N[i]![i]! += lambda * Math.max(1e-6, Math.abs(N[i]![i]!))
          }
        }
        const Qinv = invertSymmetricPositiveDefiniteOrSvd(N)
        if (!Qinv) return { ok: false, step: [], datumDefect: 0 }
        const step = new Array<number>(u).fill(0)
        for (let i = 0; i < u; i += 1) {
          let s = 0
          for (let j = 0; j < u; j += 1) s += Qinv[i]![j]! * rhs[j]!
          step[i] = s
        }
        const oriCofactors = needCovariance
          ? Array.from({ length: oriUnknownCount }, (_, j) => Qinv[coordUnknownCount + j]![coordUnknownCount + j]!)
          : undefined
        const redundancies = needCovariance ? computeDenseRedundancies(rows, Qinv, coordUnknownCount) : undefined
        return {
          ok: true,
          step,
          qxxDense: needCovariance ? Qinv : undefined,
          oriCofactors,
          redundancies,
          datumDefect: 0,
          denseA
        }
      }

      // Inner Damped Gauss-Newton / Levenberg-Marquardt loop
      for (let iter = 0; iter < maxIterations && u > 0; iter += 1) {
        totalGaussNewtonIters += 1
        const lin = buildSparseLinearization(x, effSigmas)
        if (!lin.valid) {
          innerConverged = false
          break
        }

        const attempt = solveLinearStep(lin.rows, x, lmLambda, false)
        let accepted = false
        let acceptedStep: number[] = []
        let maxAbs = Number.POSITIVE_INFINITY

        if (attempt.ok) {
          maxAbs = attempt.step.reduce((m, val) => Math.max(m, Math.abs(val)), 0)
          if (maxAbs < convTol && lmLambda === 0) {
            for (let i = 0; i < u; i += 1) x[i]! += attempt.step[i]!
            currentObj = evalPlaneObjective(x, effSigmas)
            innerConverged = Number.isFinite(currentObj)
            accepted = true
            break
          }

          // Try full step first, then deterministic backtracking line search
          let stepScale = 1.0
          for (let bt = 0; bt <= 10; bt += 1) {
            const candidate = x.map((val, i) => val + stepScale * attempt.step[i]!)
            const trialObj = evalPlaneObjective(candidate, effSigmas)
            if (Number.isFinite(trialObj) && trialObj <= currentObj + 1e-11 * Math.max(1, currentObj)) {
              for (let i = 0; i < u; i += 1) x[i] = candidate[i]!
              currentObj = trialObj
              accepted = true
              acceptedStep = attempt.step
              if (stepScale === 1.0) {
                if (maxAbs < convTol && lmLambda > 0) {
                  // Drop damping to force an undamped verification step on next iteration
                  lmLambda = 0
                } else {
                  lmLambda = lmLambda > 1e-9 ? lmLambda * 0.2 : 0
                }
              }
              break
            }
            stepScale *= 0.5
          }
        }

        // Adaptive Levenberg-Marquardt damping if full/backtracked step did not reduce objective or N failed
        if (!accepted) {
          let trialLambda = lmLambda > 0 ? Math.max(1e-6, lmLambda * 10) : 1e-6
          for (let lmTry = 0; lmTry < 11; lmTry += 1) {
            const damped = solveLinearStep(lin.rows, x, trialLambda, false)
            if (damped.ok) {
              const candidate = x.map((val, i) => val + damped.step[i]!)
              const trialObj = evalPlaneObjective(candidate, effSigmas)
              if (Number.isFinite(trialObj) && trialObj < currentObj) {
                for (let i = 0; i < u; i += 1) x[i] = candidate[i]!
                currentObj = trialObj
                lmLambda = trialLambda
                accepted = true
                acceptedStep = damped.step
                maxAbs = damped.step.reduce((m, val) => Math.max(m, Math.abs(val)), 0)
                break
              }
            }
            trialLambda *= 10
          }
        }

        if (!accepted) {
          innerConverged = false
          break
        }
        void acceptedStep
      }

      // Compute final undamped covariance, residuals, and redundancies at converged x
      const finalLin = buildSparseLinearization(x, effSigmas)
      const finalSolve = finalLin.valid ? solveLinearStep(finalLin.rows, x, 0, true) : { ok: false, step: [], datumDefect: 0 }
      solvedAtFinal = finalSolve.ok
      if (!solvedAtFinal) {
        converged = false
        break
      }

      const finalObj = evalPlaneObjective(x, effSigmas)
      // Strict convergence: requires innerConverged AND finite non-divergent objective (NEVER || totalGaussNewtonIters > 0!)
      converged =
        innerConverged &&
        Number.isFinite(finalObj) &&
        (!Number.isFinite(initialObj) || finalObj <= initialObj + 1e-6 * Math.max(1, initialObj))

      // Exact residuals at final x: v = A * dx - l (at convergence dx ~ 0, so v_i = A_i dx - l_i)
      const vVec = new Array<number>(reducedObs.length).fill(0)
      for (let row = 0; row < reducedObs.length; row += 1) {
        const obsRow = finalLin.rows[row]!
        let ax = 0
        for (const e of obsRow.coordEntries) ax += e.value * (finalSolve.step[e.index] ?? 0)
        if (obsRow.orientationIndex !== undefined && obsRow.orientationCoeff !== undefined) {
          ax += obsRow.orientationCoeff * (finalSolve.step[coordUnknownCount + obsRow.orientationIndex] ?? 0)
        }
        vVec[row] = ax - finalLin.lVec[row]!
      }

      finalV = vVec
      finalEffSigmas = effSigmas
      finalQxx = finalSolve.qxxDense ?? []
      finalSparseGetQ = finalSolve.getSparseQ ?? null
      finalOrientationCofactors = finalSolve.oriCofactors ?? new Array<number>(oriUnknownCount).fill(0)
      finalRedundancies = finalSolve.redundancies ?? new Array<number>(reducedObs.length).fill(0)
      finalDatumDefect = finalSolve.datumDefect
      finalNullspaceResidual = finalSolve.nullspaceRes
      finalDenseA = finalSolve.denseA ?? []

      // MAD-scaled Huber warm-start -> IGG-III robust weight update
      const nextStage = robustSchedule[rPass + 1]
      if (params.enableRobustIgg3 && nextStage && nextStage !== 'none') {
        const groupScaledSigmas = baseSigmas.map((s, i) =>
          s * (isDistanceObs[i] ? distSigmaScale : isAzimuthObs[i] && hasSeparateAzimuth ? azSigmaScale : 1.0)
        )
        const robustUpd = computeRobustWeightUpdate({
          residuals: vVec,
          priorSigmas: groupScaledSigmas,
          redundancies: finalRedundancies,
          previousWeights: iggFactors,
          stage: nextStage,
          k0: 1.5,
          k1: 3.0,
          huberC: 1.345,
          minWeight: 1e-4,
          minScale: 0.5
        })
        for (let i = 0; i < reducedObs.length; i += 1) iggFactors[i] = robustUpd.weights[i]!
        // Only stop early during final IGG-III stage (never skip IGG-III after Huber!)
        if (nextStage === 'igg3' && rPass >= 3 && robustUpd.maxWeightDelta < 1e-3) break
      }
    }

    if (finalQxx.length === 0 && !finalSparseGetQ && u > 0) break

    // Exact Multi-Group Helmert Variance Component Estimation (HVCE)
    if (params.enableHvce && hasBothGroups) {
      const angIndices: number[] = []
      const distIndices: number[] = []
      const azIndices: number[] = []
      for (let i = 0; i < reducedObs.length; i += 1) {
        if (isDistanceObs[i]) distIndices.push(i)
        else if (isAzimuthObs[i] && hasSeparateAzimuth) azIndices.push(i)
        else angIndices.push(i)
      }

      const hvceGroups = [
        { id: 'direction', observationIndices: angIndices },
        { id: 'distance', observationIndices: distIndices },
        ...(azIndices.length > 0 ? [{ id: 'azimuth', observationIndices: azIndices }] : [])
      ]

      let varDir = 1
      let varDist = 1
      let varAz = 1
      let hvceMethod: 'exact-helmert' | 'forstner-fallback' = 'exact-helmert'
      let canUpdate = false

      if (params.hvceMode !== 'legacy-2group' && finalDenseA.length === reducedObs.length && finalQxx.length === u) {
        const effWeights = finalEffSigmas.map((s) => 1 / (s * s))
        const step = computeExactHvceStep({
          groups: hvceGroups,
          designMatrix: finalDenseA,
          weights: effWeights,
          residuals: finalV,
          qxx: finalQxx
        })
        hvceMethod = step.method
        if (step.groupRedundancies[0]! > 0.1 && step.groupRedundancies[1]! > 0.1) {
          varDir = step.varianceFactors[0]!
          varDist = step.varianceFactors[1]!
          varAz = step.varianceFactors[2] ?? 1
          canUpdate = true
        }
      } else {
        // Sparse / fallback group redundancy formula using exact Takahashi redundancies r_i
        let sumPvvDir = 0
        let sumRDir = 0
        let sumPvvDist = 0
        let sumRDist = 0
        let sumPvvAz = 0
        let sumRAz = 0
        for (let i = 0; i < reducedObs.length; i += 1) {
          const wv2 = (finalV[i]! / finalEffSigmas[i]!) ** 2
          if (isDistanceObs[i]) {
            sumPvvDist += wv2
            sumRDist += finalRedundancies[i]!
          } else if (isAzimuthObs[i] && hasSeparateAzimuth) {
            sumPvvAz += wv2
            sumRAz += finalRedundancies[i]!
          } else {
            sumPvvDir += wv2
            sumRDir += finalRedundancies[i]!
          }
        }
        hvceMethod = 'forstner-fallback'
        if (sumRDir > 0.1 && sumRDist > 0.1) {
          varDir = sumPvvDir / sumRDir
          varDist = sumPvvDist / sumRDist
          varAz = sumRAz > 0.1 ? sumPvvAz / sumRAz : 1
          canUpdate = true
        }
      }

      if (canUpdate) {
        const ratio = varDir > 1e-9 ? varDist / varDir : 1
        const azRatio = varDir > 1e-9 ? varAz / varDir : 1
        hvceHistory.push({
          iteration: outer + 1,
          directionUnitVariance: varDir,
          distanceUnitVariance: varDist,
          distanceToDirectionRatio: ratio,
          appliedDistanceSigmaScale: distSigmaScale
        })
        const maxDiff = Math.max(Math.abs(ratio - 1), azIndices.length > 0 ? Math.abs(azRatio - 1) : 0)
        hvceMultiGroupSummary = {
          converged: maxDiff < 0.01,
          iterations: outer + 1,
          groupVariances: {
            direction: varDir,
            distance: varDist * distSigmaScale * distSigmaScale,
            ...(azIndices.length > 0 ? { azimuth: varAz * azSigmaScale * azSigmaScale } : {})
          },
          groupStdDevs: {
            direction: Math.sqrt(Math.max(0, varDir)),
            distance: Math.sqrt(Math.max(0, varDist)) * distSigmaScale,
            ...(azIndices.length > 0 ? { azimuth: Math.sqrt(Math.max(0, varAz)) * azSigmaScale } : {})
          },
          method: hvceMethod
        }
        if (maxDiff < 0.01) break
        distSigmaScale *= Math.sqrt(Math.max(0.05, Math.min(20, ratio)))
        if (azIndices.length > 0) {
          azSigmaScale *= Math.sqrt(Math.max(0.05, Math.min(20, azRatio)))
        }
      } else {
        break
      }
    }
  }

  const getCoordCofactor = (i: number, j: number): number => {
    if (finalSparseGetQ) return finalSparseGetQ(i, j)
    return finalQxx[i]?.[j] ?? 0
  }

  const dof = Math.max(0, reducedObs.length - (u - finalDatumDefect))
  let pvv = 0
  for (let i = 0; i < reducedObs.length; i += 1) {
    const sig = finalEffSigmas[i] ?? baseSigmas[i]!
    pvv += ((finalV[i] ?? 0) / sig) ** 2
  }
  const sigma0 = dof > 0 ? Math.sqrt(pvv / dof) : 1.0
  const varianceFactor = sigma0 * sigma0

  // Full Baarda B-method + Global Chi2 + Pope Tau reliability suite
  const priorSigmasForStats = reducedObs.map((_, i) =>
    (baseSigmas[i] ?? 1) * (isDistanceObs[i] ? distSigmaScale : isAzimuthObs[i] && hasSeparateAzimuth ? azSigmaScale : 1)
  )
  const relSuite = computeReliabilitySuite({
    observationIds: reducedObs.map((o) => o.id),
    residuals: finalV,
    priorSigmas: priorSigmasForStats,
    redundancies: finalRedundancies,
    dof,
    priorSigma0: 1.0,
    alpha0,
    beta0,
    globalAlpha
  })

  // Assemble adjusted points + error ellipses (swapping back to EN if requested)
  const hasCov = finalQxx.length === u || Boolean(finalSparseGetQ) || u === 0
  const pointsOut: PlanePointAdjusted[] = allIds.map((id) => {
    const isFixed = effectiveKnownMap.has(id)
    const role: 'known' | 'station' | 'unknown' = effectiveKnownInputs.some((k) => k.id === id)
      ? 'known'
      : stationSet.has(id)
        ? 'station'
        : 'unknown'
    const approx = approxMap.get(id) ?? effectiveKnownMap.get(id) ?? { x: 0, y: 0 }
    if (isFixed || !hasCov) {
      const kp = effectiveKnownMap.get(id) ?? approx
      return {
        id,
        role,
        isFixed: true,
        approxX: coordinateOrder === 'EN' ? approx.y : approx.x,
        approxY: coordinateOrder === 'EN' ? approx.x : approx.y,
        x: coordinateOrder === 'EN' ? kp.y : kp.x,
        y: coordinateOrder === 'EN' ? kp.x : kp.y,
        dxMm: 0,
        dyMm: 0,
        mxMm: 0,
        myMm: 0,
        mpMm: 0,
        ellipseMajorMm: 0,
        ellipseMinorMm: 0,
        ellipseAzimuthDeg: 0
      }
    }
    const idx = ptIdx.get(id)!
    const solvedX = x[idx]!
    const solvedY = x[idx + 1]!
    const sxxM2 = Math.max(0, getCoordCofactor(idx, idx) * varianceFactor)
    const syyM2 = Math.max(0, getCoordCofactor(idx + 1, idx + 1) * varianceFactor)
    const sxyM2 = getCoordCofactor(idx, idx + 1) * varianceFactor
    const mxMm = Math.sqrt(sxxM2) * 1_000
    const myMm = Math.sqrt(syyM2) * 1_000
    const mpMm = Math.hypot(mxMm, myMm)
    const ell = computeEllipseFrom2x2Mm(sxxM2, sxyM2, syyM2)
    const dxMm = (solvedX - approx.x) * 1_000
    const dyMm = (solvedY - approx.y) * 1_000
    return {
      id,
      role,
      isFixed: false,
      approxX: coordinateOrder === 'EN' ? approx.y : approx.x,
      approxY: coordinateOrder === 'EN' ? approx.x : approx.y,
      x: coordinateOrder === 'EN' ? solvedY : solvedX,
      y: coordinateOrder === 'EN' ? solvedX : solvedY,
      dxMm: coordinateOrder === 'EN' ? dyMm : dxMm,
      dyMm: coordinateOrder === 'EN' ? dxMm : dyMm,
      mxMm: coordinateOrder === 'EN' ? myMm : mxMm,
      myMm: coordinateOrder === 'EN' ? mxMm : myMm,
      mpMm,
      ellipseMajorMm: ell.majorMm,
      ellipseMinorMm: ell.minorMm,
      ellipseAzimuthDeg: ell.azimuthDeg
    }
  })

  const stationOrientations: StationOrientationAdjusted[] = directionStations.map((st, localIdx) => {
    const idx = oriIdx.get(st)!
    const omegaRad = wrapPositiveRad(x[idx] ?? 0)
    const q = Math.max(0, (finalOrientationCofactors[localIdx] ?? 0) * varianceFactor)
    return {
      stationId: st,
      orientationRad: omegaRad,
      orientationDms: radToDmsDisplay(omegaRad, 2),
      sigmaArcSec: Math.sqrt(q) * RHO_ARCSEC
    }
  })

  // Assemble observation residuals + Baarda w + MDB + BNR + Pope tau + TB 10601 limits
  let maxTieDirArcSec = 0
  let maxTieDistMm = 0
  let maxInternalDirArcSec = 0
  let maxInternalDistMm = 0
  let tb10601ResidualExceeded = 0
  const hasTb10601ResidualSpec = std.freeDirResidualLimitArcSec !== undefined

  const observationsOut: PlaneObservationAdjusted[] = reducedObs.map((obs, i) => {
    const v = finalV[i] ?? 0
    const priorSig = priorSigmasForStats[i] ?? 1
    const r = finalRedundancies[i] ?? 0
    const resSig = sigma0 * priorSig * Math.sqrt(Math.max(1e-6, r))
    const metric = relSuite.observations[i]!
    const baardaW = metric.absW
    const mdb = Number.isFinite(metric.mdb) ? metric.mdb : 0
    const unit: 'arcsec' | 'mm' = obs.type === 'distance' ? 'mm' : 'arcsec'
    const adjustedVal =
      obs.type === 'distance' ? obs.value + v / 1_000 : wrapPositiveRad(obs.value + v / RHO_ARCSEC)

    let residualCategory: 'free' | 'constrained-tie' | 'constrained-internal' | undefined
    let residualLimit: number | undefined
    let residualPassed: boolean | undefined
    if (hasTb10601ResidualSpec) {
      if (effectiveDatumMode !== 'fixed') {
        residualCategory = 'free'
        residualLimit = unit === 'mm' ? std.freeDistResidualLimitMm : std.freeDirResidualLimitArcSec
        if (unit === 'mm') maxInternalDistMm = Math.max(maxInternalDistMm, Math.abs(v))
        else maxInternalDirArcSec = Math.max(maxInternalDirArcSec, Math.abs(v))
      } else if (effectiveKnownMap.has(obs.target) || effectiveKnownMap.has(obs.station)) {
        residualCategory = 'constrained-tie'
        residualLimit =
          unit === 'mm'
            ? std.constrainedTieDistResidualLimitMm
            : std.constrainedTieDirResidualLimitArcSec
        if (unit === 'mm') maxTieDistMm = Math.max(maxTieDistMm, Math.abs(v))
        else maxTieDirArcSec = Math.max(maxTieDirArcSec, Math.abs(v))
      } else {
        residualCategory = 'constrained-internal'
        residualLimit =
          unit === 'mm'
            ? std.constrainedInternalDistResidualLimitMm
            : std.constrainedInternalDirResidualLimitArcSec
        if (unit === 'mm') maxInternalDistMm = Math.max(maxInternalDistMm, Math.abs(v))
        else maxInternalDirArcSec = Math.max(maxInternalDirArcSec, Math.abs(v))
      }
      if (residualLimit !== undefined) {
        residualPassed = Math.abs(v) <= residualLimit
        if (!residualPassed) tb10601ResidualExceeded += 1
      }
    }

    return {
      id: obs.id,
      type: obs.type,
      station: obs.station,
      target: obs.target,
      ...(obs.backsight ? { backsight: obs.backsight } : {}),
      observedValue: obs.value,
      adjustedValue: adjustedVal,
      residual: v,
      unit,
      priorSigma: priorSig,
      redundancy: r,
      residualSigma: resSig,
      baardaW,
      signedBaardaW: metric.wStatistic,
      mdb,
      ...(Number.isFinite(metric.bnr) ? { bnr: metric.bnr } : {}),
      tauStatistic: metric.tauStatistic,
      popeOutlier: metric.popeFlagged,
      estimatedBlunder: metric.estimatedBlunder,
      iggWeightFactor: iggFactors[i] ?? 1,
      outlier: metric.baardaFlagged,
      ...(residualLimit !== undefined ? { residualLimit } : {}),
      ...(residualCategory !== undefined ? { residualCategory } : {}),
      ...(residualPassed !== undefined ? { residualPassed } : {})
    }
  })

  // Assemble Adjacent / Connected Edge Relative Precision from full C_Delta = sigma0^2 * (Q_ii + Q_jj - Q_ij - Q_ji)
  const ptNeById = new Map<string, { x: number; y: number; isFixed: boolean }>()
  for (const id of allIds) {
    const isFixed = effectiveKnownMap.has(id)
    const idx = ptIdx.get(id)
    const pos = isFixed || idx === undefined
      ? (effectiveKnownMap.get(id) ?? approxMap.get(id) ?? { x: 0, y: 0 })
      : { x: x[idx]!, y: x[idx + 1]! }
    ptNeById.set(id, { x: pos.x, y: pos.y, isFixed })
  }

  const edgePairsSeen = new Set<string>()
  const relativeEdges: PlaneEdgeRelativePrecision[] = []

  const addRelativePair = (a: string, b: string): void => {
    if (a === b) return
    const key = a < b ? `${a}::${b}` : `${b}::${a}`
    if (edgePairsSeen.has(key)) return
    edgePairsSeen.add(key)
    const pA = ptNeById.get(a)
    const pB = ptNeById.get(b)
    if (!pA || !pB) return
    if (pA.isFixed && pB.isFixed) return
    const dx = pB.x - pA.x
    const dy = pB.y - pA.y
    const S = Math.hypot(dx, dy)
    if (!(S > 1e-4)) return

    const idxA = ptIdx.get(a)
    const idxB = ptIdx.get(b)
    const qBlock = (iBase: number | undefined, jBase: number | undefined, rOff: number, cOff: number): number => {
      if (iBase === undefined || jBase === undefined || !hasCov) return 0
      return getCoordCofactor(iBase + rOff, jBase + cOff) * varianceFactor
    }
    const cxx = qBlock(idxA, idxA, 0, 0) + qBlock(idxB, idxB, 0, 0) - 2 * qBlock(idxA, idxB, 0, 0)
    const cyy = qBlock(idxA, idxA, 1, 1) + qBlock(idxB, idxB, 1, 1) - 2 * qBlock(idxA, idxB, 1, 1)
    const cxy = qBlock(idxA, idxA, 0, 1) + qBlock(idxB, idxB, 0, 1) - qBlock(idxA, idxB, 0, 1) - qBlock(idxB, idxA, 0, 1)

    const mdxMm = Math.sqrt(Math.max(0, cxx)) * 1_000
    const mdyMm = Math.sqrt(Math.max(0, cyy)) * 1_000
    const mdpMm = Math.hypot(mdxMm, mdyMm)

    const ux = dx / S
    const uy = dy / S
    const varS = Math.max(0, ux * ux * cxx + 2 * ux * uy * cxy + uy * uy * cyy)
    const msMm = Math.sqrt(varS) * 1_000
    const denom = msMm > 1e-6 ? Math.round((S * 1_000) / msMm) : 999_999

    const ax = -dy / (S * S)
    const ay = dx / (S * S)
    const varAlpha = Math.max(0, ax * ax * cxx + 2 * ax * ay * cxy + ay * ay * cyy)
    const mAlphaArcSec = Math.sqrt(varAlpha) * RHO_ARCSEC
    const relEll = computeEllipseFrom2x2Mm(Math.max(0, cxx), cxy, Math.max(0, cyy))
    const azRad = northEastAzimuth(pA, pB)

    relativeEdges.push({
      from: a,
      to: b,
      distanceM: S,
      azimuthDeg: azRad * RAD_TO_DEG,
      azimuthDms: radToDmsDisplay(azRad, 1),
      mdxMm: coordinateOrder === 'EN' ? mdyMm : mdxMm,
      mdyMm: coordinateOrder === 'EN' ? mdxMm : mdyMm,
      mdpMm,
      msMm,
      relativePrecisionDenom: denom,
      mAlphaArcSec,
      relEllipseMajorMm: relEll.majorMm,
      relEllipseMinorMm: relEll.minorMm,
      relEllipseAzimuthDeg: relEll.azimuthDeg
    })
  }

  for (const o of reducedObs) {
    addRelativePair(o.station, o.target)
  }
  const nonStationTargets = pointsOut.filter((p) => p.role === 'unknown')
  for (let i = 0; i < nonStationTargets.length - 1; i += 1) {
    const a = nonStationTargets[i]!
    const b = nonStationTargets[i + 1]!
    if (Math.hypot(b.x - a.x, b.y - a.y) <= 90) {
      addRelativePair(a.id, b.id)
    }
  }

  const movablePoints = pointsOut.filter((p) => !p.isFixed)
  const weakestPtObj =
    movablePoints.length > 0
      ? movablePoints.reduce((worst, cur) => (cur.mpMm > worst.mpMm ? cur : worst))
      : null
  const weakestAdjObj =
    relativeEdges.length > 0
      ? relativeEdges.reduce((worst, cur) => (cur.mdpMm > worst.mdpMm ? cur : worst))
      : null
  const weakestEdgeObj =
    relativeEdges.length > 0
      ? relativeEdges.reduce((worst, cur) =>
          cur.relativePrecisionDenom < worst.relativePrecisionDenom ? cur : worst
        )
      : null

  // Optional Free-vs-Fixed datum compatibility comparison (skipped automatically on very large sparse networks unless requested)
  let freeComparison: PlaneAdjustmentSolution['freeComparison']
  const shouldSkipFree = params.skipFreeComparison ?? u > 200
  if (!shouldSkipFree && effectiveDatumMode === 'fixed' && effectiveKnownInputs.length >= 2) {
    const freeSol = solveRigorousPlaneNetwork({
      ...params,
      datumMode: 'free',
      skipFreeComparison: true
    })
    if (freeSol.converged && freeSol.degreesOfFreedom > 0) {
      const dirRes = freeSol.observations.filter((o) => o.unit === 'arcsec').map((o) => Math.abs(o.residual))
      const distRes = freeSol.observations.filter((o) => o.unit === 'mm').map((o) => Math.abs(o.residual))
      const ratio = freeSol.sigma0 > 1e-6 ? sigma0 / freeSol.sigma0 : 1
      freeComparison = {
        freeSigma0: freeSol.sigma0,
        freeDof: freeSol.degreesOfFreedom,
        freeMaxDirResidualArcSec: dirRes.length ? Math.max(...dirRes) : 0,
        freeMaxDistResidualMm: distRes.length ? Math.max(...distRes) : 0,
        sigma0RatioFixedToFree: ratio,
        datumCompatible: ratio <= 1.8
      }
    }
  }

  const elapsedMs = performance.now() - tStart

  return {
    converged: converged && hasCov,
    datumMode: effectiveDatumMode,
    coordinateOrder,
    solverUsed: finalSolverUsed,
    datumDefect: finalDatumDefect,
    ...(finalNullspaceResidual !== undefined ? { nullspaceVerifiedMaxResidual: finalNullspaceResidual } : {}),
    ...(cachedRcm
      ? {
          bandwidthStats: {
            originalBandwidth: cachedRcm.originalBandwidth,
            reducedBandwidth: cachedRcm.reducedBandwidth,
            solveTimeMs: elapsedMs
          }
        }
      : {}),
    gradePreset,
    hvceEnabled: Boolean(params.enableHvce),
    robustIgg3Enabled: Boolean(params.enableRobustIgg3),
    iterations: totalGaussNewtonIters,
    observationCount: reducedObs.length,
    unknownParameterCount: u,
    unknownPointCount: unknownPointIds.length,
    stationOrientationCount: directionStations.length,
    degreesOfFreedom: dof,
    pvv,
    sigma0,
    directionSigmaArcSecUsed: baseDirSigma,
    distanceFixedMmUsed: distFixedMm * distSigmaScale,
    distancePpmUsed: distPpm * distSigmaScale,
    hvceHistory,
    ...(hvceMultiGroupSummary ? { hvceMultiGroup: hvceMultiGroupSummary } : {}),
    distanceReductions,
    closures,
    points: pointsOut,
    stationOrientations,
    observations: observationsOut,
    relativeEdges,
    weakestPoint: weakestPtObj
      ? {
          id: weakestPtObj.id,
          mpMm: weakestPtObj.mpMm,
          limitMm: std.maxPointErrorMm,
          passed: weakestPtObj.mpMm <= std.maxPointErrorMm
        }
      : null,
    weakestAdjacentPair: weakestAdjObj
      ? {
          from: weakestAdjObj.from,
          to: weakestAdjObj.to,
          mdpMm: weakestAdjObj.mdpMm,
          limitMm: std.maxAdjacentRelativeErrorMm,
          passed: weakestAdjObj.mdpMm <= std.maxAdjacentRelativeErrorMm
        }
      : null,
    weakestRelativeEdge: weakestEdgeObj
      ? {
          from: weakestEdgeObj.from,
          to: weakestEdgeObj.to,
          denom: weakestEdgeObj.relativePrecisionDenom,
          limitDenom: std.minEdgeRelativePrecisionDenom,
          passed: weakestEdgeObj.relativePrecisionDenom >= std.minEdgeRelativePrecisionDenom
        }
      : null,
    outlierCount: observationsOut.filter((o) => o.outlier).length,
    statisticalTests: {
      bMethod: relSuite.bMethod,
      globalChi2: relSuite.globalChi2,
      popeTau: relSuite.popeTau,
      meanRedundancy: relSuite.meanRedundancy,
      minRedundancy: relSuite.minRedundancy,
      flaggedByBaarda: relSuite.flaggedByBaarda,
      flaggedByPope: relSuite.flaggedByPope
    },
    ...(hasTb10601ResidualSpec
      ? {
          tb10601ResidualCheck: {
            passed: tb10601ResidualExceeded === 0,
            exceededCount: tb10601ResidualExceeded,
            maxTieDirArcSec,
            maxTieDistMm,
            maxInternalDirArcSec,
            maxInternalDistMm
          }
        }
      : {}),
    ...(freeComparison ? { freeComparison } : {})
  }
}

function computeDenseRedundancies(
  rows: ReadonlyArray<SparsePlaneObservationRow>,
  Qxx: ReadonlyArray<ReadonlyArray<number>>,
  coordUnknownCount: number
): number[] {
  return rows.map((obs) => {
    const nz: SparseEntry[] = [...obs.coordEntries]
    if (obs.orientationIndex !== undefined && obs.orientationCoeff !== undefined) {
      nz.push({ index: coordUnknownCount + obs.orientationIndex, value: obs.orientationCoeff })
    }
    let aQa = 0
    for (let a = 0; a < nz.length; a += 1) {
      const ea = nz[a]!
      aQa += ea.value * ea.value * (Qxx[ea.index]?.[ea.index] ?? 0)
      for (let b = a + 1; b < nz.length; b += 1) {
        const eb = nz[b]!
        aQa += 2 * ea.value * eb.value * (Qxx[ea.index]?.[eb.index] ?? 0)
      }
    }
    return Math.max(0, Math.min(1, 1 - obs.weight * aQa))
  })
}

/**
 * Iterative Baarda DIA blunder-isolation wrapper for 2D plane control networks.
 */
export function runPlaneNetworkBaardaDia(
  params: PlaneAdjustmentOptions & Readonly<{ maxRemovals?: number; minRedundancy?: number }>
): IterativeBaardaDiaResult<PlaneAdjustmentSolution> {
  return runIterativeBaardaDia<PlaneAdjustmentSolution>({
    alpha0: params.alpha0 ?? 0.001,
    beta0: params.beta0 ?? 0.80,
    globalAlpha: params.globalAlpha ?? 0.05,
    maxRemovals: params.maxRemovals ?? 10,
    minRedundancy: params.minRedundancy ?? 0.05,
    solve: (disabledIds) => {
      const filteredObs = params.observations.map((o) =>
        disabledIds.has(o.id) ? { ...o, disabled: true } : o
      )
      const sol = solveRigorousPlaneNetwork({
        ...params,
        observations: filteredObs,
        enableRobustIgg3: false,
        skipFreeComparison: true
      })
      if (!sol.converged) return null
      return {
        observationIds: sol.observations.map((o) => o.id),
        residuals: sol.observations.map((o) => o.residual),
        priorSigmas: sol.observations.map((o) => o.priorSigma),
        redundancies: sol.observations.map((o) => o.redundancy),
        dof: sol.degreesOfFreedom,
        priorSigma0: 1.0,
        converged: sol.converged,
        solution: sol
      }
    }
  })
}

// ======================= Stage 5 & 6: Rigorous 1D Height / Leveling Solver =======================

export type HeightAdjustmentOptions = Readonly<{
  benchmarks: ReadonlyArray<HeightKnownBenchmark>
  observations: ReadonlyArray<HeightObservationInput>
  datumMode?: 'fixed' | 'minimum-constraint' | 'free'
  weightingMode?: 'route-length-km' | 'station-count' | 'prior-sigma'
  gradePreset?: HeightGradePresetId
  /** Optional explicit a-priori unit-weight sigma override (mm/sqrt(km), mm/sqrt(station), or dimensionless). */
  priorUnitWeightSigma?: number
  enableRobustIgg3?: boolean
  robustMode?: 'huber-igg3' | 'mad-igg3'
  alpha0?: number
  beta0?: number
  globalAlpha?: number
  skipFreeComparison?: boolean
}>

export function solveRigorousHeightNetwork(params: HeightAdjustmentOptions): HeightAdjustmentSolution {
  const gradePreset = params.gradePreset ?? 'leveling-grade-2'
  const std = HEIGHT_GRADE_STANDARDS[gradePreset]
  const activeObs = params.observations.filter((o) => !o.disabled)
  const alpha0 = params.alpha0 ?? 0.001
  const beta0 = params.beta0 ?? 0.80
  const globalAlpha = params.globalAlpha ?? 0.05

  const weightingMode =
    params.weightingMode ??
    (activeObs.every((o) => o.priorSigmaMm !== undefined && o.priorSigmaMm > 0)
      ? 'prior-sigma'
      : activeObs.some((o) => o.routeLengthKm !== undefined && o.routeLengthKm > 0)
        ? 'route-length-km'
        : 'station-count')

  const requestedDatum = params.datumMode ?? (params.benchmarks.length >= 1 ? 'fixed' : 'minimum-constraint')

  // Step 1: Propagate approximate heights H^0 from benchmarks
  const approxH = computeHeightApproximateElevations(params.benchmarks, activeObs)

  // Step 2: Pre-adjustment route & loop closures
  const { closures, accidentalPerKmMm } = computeHeightClosures(
    params.benchmarks,
    activeObs,
    gradePreset,
    weightingMode
  )

  // Step 3: Effective fixed benchmarks
  const fixedBm = new Map<string, number>()
  let effectiveDatum: 'fixed' | 'minimum-constraint' | 'free' = requestedDatum
  if (requestedDatum === 'fixed' && params.benchmarks.length >= 1) {
    for (const bm of params.benchmarks) fixedBm.set(bm.id, bm.height)
  } else if (requestedDatum === 'free') {
    effectiveDatum = 'free'
  } else {
    effectiveDatum = 'minimum-constraint'
    const first = params.benchmarks[0] ?? {
      id: [...approxH.keys()][0] ?? 'BM0',
      height: approxH.values().next().value ?? 100.0
    }
    fixedBm.set(first.id, first.height)
  }

  const allIds: string[] = []
  const seen = new Set<string>()
  const addId = (id: string): void => {
    if (!seen.has(id)) {
      seen.add(id)
      allIds.push(id)
    }
  }
  for (const bm of params.benchmarks) addId(bm.id)
  for (const o of activeObs) {
    addId(o.from)
    addId(o.to)
  }

  const unknownIds = allIds.filter((id) => !fixedBm.has(id))
  const uIdx = new Map(unknownIds.map((id, i) => [id, i]))
  const u = unknownIds.length

  // Base weights:
  // - route-length-km: P_i = 1 / L_km (unit weight sigma_0 is mm / sqrt(km))
  // - station-count:   P_i = 1 / n_stations (unit weight sigma_0 is mm / sqrt(station))
  // - prior-sigma:     P_i = 1 / sigma_mm^2 (unit weight sigma_0 is dimensionless = 1.0)
  const baseWeights = activeObs.map((o) => {
    if (weightingMode === 'prior-sigma') {
      const s = Math.max(0.05, o.priorSigmaMm ?? 1.0)
      return 1 / (s * s)
    }
    if (weightingMode === 'station-count') {
      return 1 / Math.max(1, o.stationCount ?? 1)
    }
    return 1 / Math.max(0.005, o.routeLengthKm ?? 0.05)
  })

  // Exact weighting-mode-matched a-priori unit-weight sigma baseline (fixes station-count / prior-sigma w-test bug!):
  // - prior-sigma:     P_i = 1 / sigma_i^2  => sigma_0 = 1.0 (dimensionless!)
  // - station-count:   P_i = 1 / n_i        => sigma_0 = closurePerSqrtStationMm / 2 (mm / sqrt(station))
  // - route-length-km: P_i = 1 / L_km       => sigma_0 = maxAccidentalPerKmMm (mm / sqrt(km))
  const refMuMm =
    params.priorUnitWeightSigma !== undefined && params.priorUnitWeightSigma > 0
      ? params.priorUnitWeightSigma
      : weightingMode === 'prior-sigma'
        ? 1.0
        : weightingMode === 'station-count'
          ? Math.max(0.05, std.closurePerSqrtStationMm / 2)
          : Math.max(0.2, std.maxAccidentalPerKmMm)

  const iggFactors = new Array<number>(activeObs.length).fill(1.0)
  const robustSchedule: Array<'none' | 'huber' | 'igg3'> = !params.enableRobustIgg3
    ? ['none']
    : params.robustMode === 'mad-igg3'
      ? ['none', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3']
      : ['none', 'huber', 'huber', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3', 'igg3']

  let dHVec = new Array<number>(u).fill(0)
  let Qhh: number[][] = []
  let sparseGetQ: ((i: number, j: number) => number) | null = null
  let vMmVec = new Array<number>(activeObs.length).fill(0)
  let rVec = new Array<number>(activeObs.length).fill(0)
  const useSparseHeight = effectiveDatum !== 'free' && u > 150

  for (let pass = 0; pass < robustSchedule.length; pass += 1) {
    const effWeights = baseWeights.map((w, i) => w * Math.max(1e-4, iggFactors[i]!))
    const lMm = new Array<number>(activeObs.length).fill(0)

    if (useSparseHeight) {
      const builder = new SparseSymmetricBuilder(u)
      const rhs = new Float64Array(u)
      for (let row = 0; row < activeObs.length; row += 1) {
        const o = activeObs[row]!
        const hFrom = fixedBm.get(o.from) ?? approxH.get(o.from) ?? 0
        const hTo = fixedBm.get(o.to) ?? approxH.get(o.to) ?? 0
        const misclosureMm = (o.deltaHeightM - (hTo - hFrom)) * 1_000
        lMm[row] = misclosureMm
        const w = effWeights[row]!
        const idxFrom = uIdx.get(o.from)
        const idxTo = uIdx.get(o.to)
        const entries: SparseEntry[] = []
        if (idxFrom !== undefined) {
          entries.push({ index: idxFrom, value: -1 })
          rhs[idxFrom]! -= w * misclosureMm
        }
        if (idxTo !== undefined) {
          entries.push({ index: idxTo, value: 1 })
          rhs[idxTo]! += w * misclosureMm
        }
        builder.addRank1(entries, w)
      }
      const solved = solveSparseSymmetricSystem(builder, rhs, { computeSelectedInverse: true })
      if (!solved.ok) break
      dHVec = Array.from(solved.solution)
      Qhh = []
      sparseGetQ = (i: number, j: number) => solved.getInverseEntry(i, j) ?? 0
    } else {
      const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
      const rhs = new Array<number>(u).fill(0) // in mm * weight!

      for (let row = 0; row < activeObs.length; row += 1) {
        const o = activeObs[row]!
        const hFrom = fixedBm.get(o.from) ?? approxH.get(o.from) ?? 0
        const hTo = fixedBm.get(o.to) ?? approxH.get(o.to) ?? 0
        const misclosureMm = (o.deltaHeightM - (hTo - hFrom)) * 1_000
        lMm[row] = misclosureMm
        const w = effWeights[row]!
        const idxFrom = uIdx.get(o.from)
        const idxTo = uIdx.get(o.to)
        if (idxFrom !== undefined) {
          N[idxFrom]![idxFrom]! += w
          rhs[idxFrom]! -= w * misclosureMm
        }
        if (idxTo !== undefined) {
          N[idxTo]![idxTo]! += w
          rhs[idxTo]! += w * misclosureMm
        }
        if (idxFrom !== undefined && idxTo !== undefined) {
          N[idxFrom]![idxTo]! -= w
          N[idxTo]![idxFrom]! -= w
        }
      }

      let gFree: number[] | null = null
      let freeGamma = 1
      if (effectiveDatum === 'free' && u > 0) {
        const invSqrtU = 1 / Math.sqrt(u)
        gFree = new Array<number>(u).fill(invSqrtU)
        let diagSum = 0
        for (let i = 0; i < u; i += 1) diagSum += Math.abs(N[i]![i]!)
        freeGamma = Math.max(1, diagSum / u)
        for (let i = 0; i < u; i += 1) {
          for (let j = 0; j < u; j += 1) {
            N[i]![j]! += freeGamma * gFree[i]! * gFree[j]!
          }
        }
      }

      const Qinv = u > 0 ? invertSymmetricPositiveDefiniteOrSvd(N) : []
      if (!Qinv) break

      dHVec = new Array<number>(u).fill(0)
      for (let i = 0; i < u; i += 1) {
        let s = 0
        for (let j = 0; j < u; j += 1) s += Qinv[i]![j]! * rhs[j]!
        dHVec[i] = s
      }

      Qhh = Qinv.map((r) => [...r])
      if (gFree) {
        const invG = 1 / freeGamma
        for (let i = 0; i < u; i += 1) {
          for (let j = 0; j < u; j += 1) {
            Qhh[i]![j]! -= invG * gFree[i]! * gFree[j]!
          }
        }
      }
      sparseGetQ = null
    }

    const getQ = (i: number, j: number): number => (sparseGetQ ? sparseGetQ(i, j) : Qhh[i]?.[j] ?? 0)

    for (let row = 0; row < activeObs.length; row += 1) {
      const o = activeObs[row]!
      const idxFrom = uIdx.get(o.from)
      const idxTo = uIdx.get(o.to)
      const corrDiffMm = (idxTo !== undefined ? dHVec[idxTo]! : 0) - (idxFrom !== undefined ? dHVec[idxFrom]! : 0)
      vMmVec[row] = corrDiffMm - lMm[row]!
      const qDiff =
        (idxFrom !== undefined ? getQ(idxFrom, idxFrom) : 0) +
        (idxTo !== undefined ? getQ(idxTo, idxTo) : 0) -
        2 * (idxFrom !== undefined && idxTo !== undefined ? getQ(idxFrom, idxTo) : 0)
      rVec[row] = Math.max(0, Math.min(1, 1 - effWeights[row]! * qDiff))
    }

    const nextStage = robustSchedule[pass + 1]
    if (params.enableRobustIgg3 && nextStage && nextStage !== 'none') {
      const obsPriorSigmasMm = baseWeights.map((w) => refMuMm / Math.sqrt(w))
      const upd = computeRobustWeightUpdate({
        residuals: vMmVec,
        priorSigmas: obsPriorSigmasMm,
        redundancies: rVec,
        previousWeights: iggFactors,
        stage: nextStage,
        k0: 1.5,
        k1: 3.0,
        huberC: 1.345,
        minWeight: 1e-4,
        minScale: 0.25
      })
      for (let i = 0; i < activeObs.length; i += 1) iggFactors[i] = upd.weights[i]!
      if (nextStage === 'igg3' && pass >= 3 && upd.maxWeightDelta < 1e-3) break
    }
  }

  const getQFinal = (i: number, j: number): number => (sparseGetQ ? sparseGetQ(i, j) : Qhh[i]?.[j] ?? 0)
  const hasCov = Qhh.length === u || Boolean(sparseGetQ) || u === 0
  const dof = Math.max(0, activeObs.length - (u - (effectiveDatum === 'free' && u > 0 ? 1 : 0)))
  let pvv = 0
  for (let i = 0; i < activeObs.length; i += 1) {
    pvv += baseWeights[i]! * Math.max(1e-4, iggFactors[i]!) * vMmVec[i]! * vMmVec[i]!
  }
  const muMm = dof > 0 ? Math.sqrt(pvv / dof) : 0
  const muVar = muMm * muMm

  // Full Baarda B-method + Global Chi2 + Pope Tau reliability suite (using properly calibrated refMuMm!)
  const priorObsSigmasMm = baseWeights.map((w) => refMuMm / Math.sqrt(w))
  const relSuite = computeReliabilitySuite({
    observationIds: activeObs.map((o) => o.id),
    residuals: vMmVec,
    priorSigmas: priorObsSigmasMm,
    redundancies: rVec,
    dof,
    priorSigma0: 1.0,
    alpha0,
    beta0,
    globalAlpha
  })

  const pointsOut: HeightPointAdjusted[] = allIds.map((id) => {
    const fixedVal = fixedBm.get(id)
    const approx = approxH.get(id) ?? fixedVal ?? 0
    if (fixedVal !== undefined) {
      return { id, isFixed: true, approxH: fixedVal, height: fixedVal, dhMm: 0, mhMm: 0 }
    }
    const idx = uIdx.get(id)!
    const dhMm = dHVec[idx] ?? 0
    const height = approx + dhMm / 1_000
    const mhMm = dof > 0 && hasCov ? Math.sqrt(Math.max(0, getQFinal(idx, idx) * muVar)) : 0
    return { id, isFixed: false, approxH: approx, height, dhMm, mhMm }
  })

  const observationsOut: HeightObservationAdjusted[] = activeObs.map((o, i) => {
    const vMm = vMmVec[i] ?? 0
    const w = baseWeights[i]!
    const r = rVec[i] ?? 0
    const metric = relSuite.observations[i]!
    const idxFrom = uIdx.get(o.from)
    const idxTo = uIdx.get(o.to)
    const qDiff = hasCov
      ? (idxFrom !== undefined ? getQFinal(idxFrom, idxFrom) : 0) +
        (idxTo !== undefined ? getQFinal(idxTo, idxTo) : 0) -
        2 * (idxFrom !== undefined && idxTo !== undefined ? getQFinal(idxFrom, idxTo) : 0)
      : 0
    return {
      id: o.id,
      from: o.from,
      to: o.to,
      observedDhM: o.deltaHeightM,
      adjustedDhM: o.deltaHeightM + vMm / 1_000,
      residualMm: vMm,
      routeLengthKm: o.routeLengthKm ?? 0,
      stationCount: o.stationCount ?? 1,
      weight: w,
      redundancy: r,
      baardaW: metric.absW,
      signedBaardaW: metric.wStatistic,
      mdbMm: Number.isFinite(metric.mdb) ? metric.mdb : 0,
      ...(Number.isFinite(metric.bnr) ? { bnr: metric.bnr } : {}),
      tauStatistic: metric.tauStatistic,
      popeOutlier: metric.popeFlagged,
      estimatedBlunderMm: metric.estimatedBlunder,
      adjustedDhSigmaMm: Math.sqrt(Math.max(0, qDiff * muVar)),
      iggWeightFactor: iggFactors[i] ?? 1,
      outlier: metric.baardaFlagged
    }
  })

  const movable = pointsOut.filter((p) => !p.isFixed)
  const weakest =
    movable.length > 0 ? movable.reduce((worst, cur) => (cur.mhMm > worst.mhMm ? cur : worst)) : null

  let freeComparison: HeightAdjustmentSolution['freeComparison']
  if (!params.skipFreeComparison && effectiveDatum === 'fixed' && params.benchmarks.length >= 2) {
    const freeSol = solveRigorousHeightNetwork({
      ...params,
      datumMode: 'free',
      skipFreeComparison: true
    })
    if (freeSol.degreesOfFreedom > 0) {
      const ratio = freeSol.unitWeightMuMm > 1e-6 ? muMm / freeSol.unitWeightMuMm : 1
      freeComparison = {
        freeMuMm: freeSol.unitWeightMuMm,
        freeDof: freeSol.degreesOfFreedom,
        muRatioFixedToFree: ratio,
        datumCompatible: ratio <= 1.8
      }
    }
  }

  return {
    datumMode: effectiveDatum,
    weightingMode,
    gradePreset,
    robustIgg3Enabled: Boolean(params.enableRobustIgg3),
    observationCount: activeObs.length,
    unknownPointCount: unknownIds.length,
    degreesOfFreedom: dof,
    totalRouteLengthKm: activeObs.reduce((s, o) => s + (o.routeLengthKm ?? 0), 0),
    totalStationCount: activeObs.reduce((s, o) => s + (o.stationCount ?? 1), 0),
    pvv,
    unitWeightMuMm: muMm,
    unitWeightLabel:
      weightingMode === 'route-length-km' ? 'mm/√km' : weightingMode === 'station-count' ? 'mm/√站' : '无量纲',
    priorUnitWeightSigmaUsed: refMuMm,
    accidentalPerKmMm,
    closures,
    points: pointsOut,
    observations: observationsOut,
    weakestPoint: weakest
      ? {
          id: weakest.id,
          mhMm: weakest.mhMm,
          limitMm: std.maxPointElevationErrorMm,
          passed: weakest.mhMm <= std.maxPointElevationErrorMm
        }
      : null,
    outlierCount: observationsOut.filter((o) => o.outlier).length,
    statisticalTests: {
      bMethod: relSuite.bMethod,
      globalChi2: relSuite.globalChi2,
      popeTau: relSuite.popeTau,
      meanRedundancy: relSuite.meanRedundancy,
      minRedundancy: relSuite.minRedundancy,
      flaggedByBaarda: relSuite.flaggedByBaarda,
      flaggedByPope: relSuite.flaggedByPope
    },
    ...(freeComparison ? { freeComparison } : {})
  }
}

/**
 * Iterative Baarda DIA blunder-isolation wrapper for 1D height / leveling networks.
 */
export function runHeightNetworkBaardaDia(
  params: HeightAdjustmentOptions & Readonly<{ maxRemovals?: number; minRedundancy?: number }>
): IterativeBaardaDiaResult<HeightAdjustmentSolution> {
  return runIterativeBaardaDia<HeightAdjustmentSolution>({
    alpha0: params.alpha0 ?? 0.001,
    beta0: params.beta0 ?? 0.80,
    globalAlpha: params.globalAlpha ?? 0.05,
    maxRemovals: params.maxRemovals ?? 10,
    minRedundancy: params.minRedundancy ?? 0.05,
    solve: (disabledIds) => {
      const filteredObs = params.observations.map((o) =>
        disabledIds.has(o.id) ? { ...o, disabled: true } : o
      )
      const sol = solveRigorousHeightNetwork({
        ...params,
        observations: filteredObs,
        enableRobustIgg3: false,
        skipFreeComparison: true
      })
      const refMu = sol.priorUnitWeightSigmaUsed ?? 1.0
      return {
        observationIds: sol.observations.map((o) => o.id),
        residuals: sol.observations.map((o) => o.residualMm),
        priorSigmas: sol.observations.map((o) => refMu / Math.sqrt(Math.max(1e-12, o.weight))),
        redundancies: sol.observations.map((o) => o.redundancy),
        dof: sol.degreesOfFreedom,
        priorSigma0: 1.0,
        converged: true,
        solution: sol
      }
    }
  })
}
