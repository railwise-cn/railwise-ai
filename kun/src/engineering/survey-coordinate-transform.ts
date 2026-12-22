import { surveyMatrix, weightedLeastSquares, type LinearAdjustmentResult, type WeightedEquation } from './survey-adjustment-core.js'

export type Similarity2dParameters = { tx: number; ty: number; scale: number; rotation: number }
export type Helmert7Parameters = { tx: number; ty: number; tz: number; scale: number; rx: number; ry: number; rz: number }
export type HeightPlaneParameters = { offset: number; slopeX: number; slopeY: number }

export type Similarity2dControl = { sourceX: number; sourceY: number; targetX: number; targetY: number; sigma: number }
export type Helmert7Control = { sourceX: number; sourceY: number; sourceZ: number; targetX: number; targetY: number; targetZ: number; sigma: number }
export type HeightControl = { x: number; y: number; sourceHeight: number; targetHeight: number; sigma: number }

export type FittedTransform<T> = { parameters: T; adjustment: LinearAdjustmentResult }

export function fitSimilarity2d(controls: Similarity2dControl[]): FittedTransform<Similarity2dParameters> | null {
  const rows: WeightedEquation[] = []
  for (const control of controls) {
    const weight = 1 / (control.sigma * control.sigma)
    rows.push({ coefficients: [1, 0, control.sourceX, -control.sourceY], misclosure: control.targetX, weight })
    rows.push({ coefficients: [0, 1, control.sourceY, control.sourceX], misclosure: control.targetY, weight })
  }
  const adjustment = weightedLeastSquares(rows)
  if (!adjustment) return null
  const [tx, ty, a, b] = adjustment.corrections
  return { parameters: { tx: tx!, ty: ty!, scale: Math.hypot(a!, b!), rotation: Math.atan2(b!, a!) }, adjustment }
}

export function applySimilarity2d(x: number, y: number, parameters: Similarity2dParameters): { x: number; y: number } {
  const cosine = Math.cos(parameters.rotation)
  const sine = Math.sin(parameters.rotation)
  return {
    x: parameters.tx + parameters.scale * (cosine * x - sine * y),
    y: parameters.ty + parameters.scale * (sine * x + cosine * y)
  }
}

/** Linearised position-vector Helmert model with centroid shifting to prevent large-coordinate ill-conditioning. */
export function fitHelmert7(controls: Helmert7Control[]): FittedTransform<Helmert7Parameters> | null {
  if (controls.length === 0) return null
  const cx = controls.reduce((sum, c) => sum + c.sourceX, 0) / controls.length
  const cy = controls.reduce((sum, c) => sum + c.sourceY, 0) / controls.length
  const cz = controls.reduce((sum, c) => sum + c.sourceZ, 0) / controls.length
  const rows: WeightedEquation[] = []
  for (const control of controls) {
    const weight = 1 / (control.sigma * control.sigma)
    const dx = control.sourceX - cx
    const dy = control.sourceY - cy
    const dz = control.sourceZ - cz
    rows.push({ coefficients: [1, 0, 0, dx, 0, dz, -dy], misclosure: control.targetX - control.sourceX, weight })
    rows.push({ coefficients: [0, 1, 0, dy, -dz, 0, dx], misclosure: control.targetY - control.sourceY, weight })
    rows.push({ coefficients: [0, 0, 1, dz, dy, -dx, 0], misclosure: control.targetZ - control.sourceZ, weight })
  }
  const adjustment = weightedLeastSquares(rows)
  if (!adjustment) return null
  const [txLocal, tyLocal, tzLocal, scaleDelta, rx, ry, rz] = adjustment.corrections
  const tx = txLocal! - scaleDelta! * cx + rz! * cy - ry! * cz
  const ty = tyLocal! - rz! * cx - scaleDelta! * cy + rx! * cz
  const tz = tzLocal! + ry! * cx - rx! * cy - scaleDelta! * cz
  return { parameters: { tx, ty, tz, scale: 1 + scaleDelta!, rx: rx!, ry: ry!, rz: rz! }, adjustment }
}

export function applyHelmert7(x: number, y: number, z: number, parameters: Helmert7Parameters): { x: number; y: number; z: number } {
  return {
    x: parameters.tx + parameters.scale * x - parameters.rz * y + parameters.ry * z,
    y: parameters.ty + parameters.rz * x + parameters.scale * y - parameters.rx * z,
    z: parameters.tz - parameters.ry * x + parameters.rx * y + parameters.scale * z
  }
}

export function fitHeightPlane(controls: HeightControl[]): FittedTransform<HeightPlaneParameters> | null {
  const rows = controls.map((control) => ({
    coefficients: [1, control.x, control.y],
    misclosure: control.targetHeight - control.sourceHeight,
    weight: 1 / (control.sigma * control.sigma)
  }))
  const adjustment = weightedLeastSquares(rows)
  if (!adjustment) return null
  return { parameters: { offset: adjustment.corrections[0]!, slopeX: adjustment.corrections[1]!, slopeY: adjustment.corrections[2]! }, adjustment }
}

export function applyHeightPlane(x: number, y: number, height: number, parameters: HeightPlaneParameters): number {
  return height + parameters.offset + parameters.slopeX * x + parameters.slopeY * y
}

type Ellipsoid = { a: number; f: number }

const ELLIPSOIDS: Record<string, Ellipsoid> = {
  CGCS2000: { a: 6378137, f: 1 / 298.257222101 },
  WGS84: { a: 6378137, f: 1 / 298.257223563 },
  Xian80: { a: 6378140, f: 1 / 298.257 },
  Beijing54: { a: 6378245, f: 1 / 298.3 }
}

export function resolveEllipsoid(name: string): Ellipsoid | null {
  const source = name.trim().toLowerCase()
  const normalized = source.replaceAll(/[^a-z0-9]/g, '')
  if (normalized === 'cgcs2000' || source.includes('2000国家大地')) return ELLIPSOIDS.CGCS2000!
  if (normalized === 'wgs84') return ELLIPSOIDS.WGS84!
  if (normalized === 'xian80' || source.includes('1980西安')) return ELLIPSOIDS.Xian80!
  if (normalized === 'beijing54' || source.includes('1954北京')) return ELLIPSOIDS.Beijing54!
  return null
}

function ellipsoidDerived(ellipsoid: Ellipsoid): { a: number; e2: number; ep2: number } {
  const b = ellipsoid.a * (1 - ellipsoid.f)
  return { a: ellipsoid.a, e2: (ellipsoid.a ** 2 - b ** 2) / ellipsoid.a ** 2, ep2: (ellipsoid.a ** 2 - b ** 2) / b ** 2 }
}

function meridianCoefficients(e2: number): { a0: number; a2: number; a4: number; a6: number } {
  return {
    a0: 1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256,
    a2: 3 / 8 * (e2 + e2 ** 2 / 4 + 15 * e2 ** 3 / 128),
    a4: 15 / 256 * (e2 ** 2 + 3 * e2 ** 3 / 4),
    a6: 35 * e2 ** 3 / 3072
  }
}

export function gaussKrugerForward(latitudeDeg: number, longitudeDeg: number, centralMeridianDeg: number, ellipsoid: Ellipsoid): { x: number; y: number } {
  const { a, e2, ep2 } = ellipsoidDerived(ellipsoid)
  const latitude = latitudeDeg * Math.PI / 180
  const longitudeDifference = (longitudeDeg - centralMeridianDeg) * Math.PI / 180
  const sin = Math.sin(latitude); const cos = Math.cos(latitude); const tangent = Math.tan(latitude)
  const radius = a / Math.sqrt(1 - e2 * sin ** 2)
  const etaSquared = ep2 * cos ** 2
  const { a0, a2, a4, a6 } = meridianCoefficients(e2)
  const meridianArc = a * (a0 * latitude - a2 * Math.sin(2 * latitude) + a4 * Math.sin(4 * latitude) - a6 * Math.sin(6 * latitude))
  const dl2 = longitudeDifference ** 2; const dl4 = dl2 ** 2; const dl6 = dl4 * dl2
  const x = meridianArc
    + radius * sin * cos / 2 * dl2
    + radius * sin * cos ** 3 / 24 * (5 - tangent ** 2 + 9 * etaSquared + 4 * etaSquared ** 2) * dl4
    + radius * sin * cos ** 5 / 720 * (61 - 58 * tangent ** 2 + tangent ** 4) * dl6
  const y = radius * cos * longitudeDifference
    + radius * cos ** 3 / 6 * (1 - tangent ** 2 + etaSquared) * longitudeDifference ** 3
    + radius * cos ** 5 / 120 * (5 - 18 * tangent ** 2 + tangent ** 4 + 14 * etaSquared - 58 * etaSquared * tangent ** 2) * longitudeDifference ** 5
  return { x, y }
}

export function gaussKrugerInverse(x: number, y: number, centralMeridianDeg: number, ellipsoid: Ellipsoid): { latitude: number; longitude: number } {
  const { a, e2, ep2 } = ellipsoidDerived(ellipsoid)
  const { a0, a2, a4, a6 } = meridianCoefficients(e2)
  let footprint = x / (a * a0)
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const arc = a * (a0 * footprint - a2 * Math.sin(2 * footprint) + a4 * Math.sin(4 * footprint) - a6 * Math.sin(6 * footprint))
    footprint += (x - arc) / (a * a0)
  }
  const sin = Math.sin(footprint); const cos = Math.cos(footprint); const tangent = Math.tan(footprint)
  const primeVerticalRadius = a / Math.sqrt(1 - e2 * sin ** 2)
  const meridianRadius = a * (1 - e2) / (1 - e2 * sin ** 2) ** 1.5
  const etaSquared = ep2 * cos ** 2; const tangentSquared = tangent ** 2
  const y2 = y ** 2; const y4 = y2 ** 2; const y6 = y4 * y2
  const latitude = footprint
    - tangent / (2 * meridianRadius * primeVerticalRadius) * y2
    + tangent / (24 * meridianRadius * primeVerticalRadius ** 3) * (5 + 3 * tangentSquared + etaSquared - 9 * etaSquared * tangentSquared) * y4
    - tangent / (720 * meridianRadius * primeVerticalRadius ** 5) * (61 + 90 * tangentSquared + 45 * tangentSquared ** 2) * y6
  const longitudeDifference = y / (primeVerticalRadius * cos)
    - y ** 3 / (6 * primeVerticalRadius ** 3 * cos) * (1 + 2 * tangentSquared + etaSquared)
    + y ** 5 / (120 * primeVerticalRadius ** 5 * cos) * (5 + 28 * tangentSquared + 24 * tangentSquared ** 2 + 6 * etaSquared + 8 * etaSquared * tangentSquared)
  return { latitude: latitude * 180 / Math.PI, longitude: centralMeridianDeg + longitudeDifference * 180 / Math.PI }
}

// ============================================================================
// v0.7.0 Upgrade: Exact Nonlinear 7-Parameter (Bursa-Wolf & Molodensky-Badekas)
//                 with Levenberg-Marquardt + Horn Closed-Form Seed + IGG-III
// ============================================================================

export type RotationModel = 'euler-zyx' | 'rodrigues'
export type Helmert7ModelKind = 'bursa-wolf' | 'molodensky-badekas'

export interface RobustIgg3Options {
  enabled: boolean
  /** IGG-III first threshold k0 (default 1.5) */
  k0?: number
  /** IGG-III elimination threshold k1 (default 3.0) */
  k1?: number
  /** Maximum robust IRLS outer iterations (default 12) */
  maxRobustIterations?: number
}

export interface NonlinearHelmert7Control extends Helmert7Control {
  id?: string
}

export interface NonlinearHelmert7Parameters {
  model: Helmert7ModelKind
  rotationModel: RotationModel
  /** Translation (m): global origin for Bursa-Wolf, centroid-local for Molodensky-Badekas */
  tx: number
  ty: number
  tz: number
  /** Equivalent Bursa-Wolf origin translation (m) */
  bursaWolfTx: number
  bursaWolfTy: number
  bursaWolfTz: number
  /** Scale factor s = 1 + ppm * 1e-6 */
  scale: number
  /** Scale difference in ppm: (scale - 1) * 1e6 */
  scalePpm: number
  /** Rotation angles (radians) */
  rx: number
  ry: number
  rz: number
  /** Rotation angles (arcsec) */
  rxArcSec: number
  ryArcSec: number
  rzArcSec: number
  /** Rotation matrix 3x3 */
  rotationMatrix: [[number, number, number], [number, number, number], [number, number, number]]
  /** Source centroid X0 (zero vector for Bursa-Wolf; mean source coords for Molodensky-Badekas) */
  centroid: { x: number; y: number; z: number }
}

export interface Helmert7PointDiagnostic {
  id: string
  sourceX: number
  sourceY: number
  sourceZ: number
  targetX: number
  targetY: number
  targetZ: number
  predictedX: number
  predictedY: number
  predictedZ: number
  residualX: number
  residualY: number
  residualZ: number
  residual3d: number
  weightFactor: number
  standardizedResidual: number
  isOutlier: boolean
}

export interface NonlinearHelmert7FitResult {
  parameters: NonlinearHelmert7Parameters
  converged: boolean
  iterations: number
  robustIterations: number
  dof: number
  rmseX: number
  rmseY: number
  rmseZ: number
  rmse3d: number
  maxAbsResidual3d: number
  inlierCount: number
  outlierCount: number
  pointDiagnostics: Helmert7PointDiagnostic[]
  covariance: number[][]
}

type Mat3 = [[number, number, number], [number, number, number], [number, number, number]]
type Vec3 = [number, number, number]

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI

/** Exact Euler Z-Y-X position-vector rotation matrix R = Rz(rz) * Ry(ry) * Rx(rx). */
export function buildEulerRotationMatrix(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx); const sx = Math.sin(rx)
  const cy = Math.cos(ry); const sy = Math.sin(ry)
  const cz = Math.cos(rz); const sz = Math.sin(rz)
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx]
  ]
}

/** Exact Rodrigues rotation matrix R(r) = exp([r]_x), gimbal-lock-free for arbitrary 3D rotation angles. */
export function buildRodriguesRotationMatrix(rx: number, ry: number, rz: number): Mat3 {
  const theta = Math.hypot(rx, ry, rz)
  if (theta < 1e-12) {
    return [
      [1, -rz, ry],
      [rz, 1, -rx],
      [-ry, rx, 1]
    ]
  }
  const kx = rx / theta
  const ky = ry / theta
  const kz = rz / theta
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const v = 1 - c
  return [
    [c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s],
    [ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s],
    [kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v]
  ]
}

export function buildRotationMatrix3d(rx: number, ry: number, rz: number, model: RotationModel = 'euler-zyx'): Mat3 {
  return model === 'rodrigues' ? buildRodriguesRotationMatrix(rx, ry, rz) : buildEulerRotationMatrix(rx, ry, rz)
}

function mat3MulVec(R: Mat3, v: Vec3): Vec3 {
  return [
    R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
    R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
    R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2]
  ]
}

/** Extract Euler Z-Y-X angles (rx, ry, rz) from an orthogonal 3x3 rotation matrix R = Rz(rz) Ry(ry) Rx(rx). */
function rotationMatrixToEulerZyx(R: Mat3): Vec3 {
  const sy = Math.max(-1, Math.min(1, -R[2][0]))
  const ry = Math.asin(sy)
  if (Math.abs(Math.cos(ry)) > 1e-8) {
    const rx = Math.atan2(R[2][1], R[2][2])
    const rz = Math.atan2(R[1][0], R[0][0])
    return [rx, ry, rz]
  }
  const rx = Math.atan2(-R[1][2], R[1][1])
  return [rx, ry, 0]
}

/** Extract Rodrigues rotation vector (rx, ry, rz) from an orthogonal 3x3 rotation matrix. */
function rotationMatrixToRodrigues(R: Mat3): Vec3 {
  const trace = R[0][0] + R[1][1] + R[2][2]
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (trace - 1)))
  const theta = Math.acos(cosTheta)
  if (theta < 1e-10) {
    return [0.5 * (R[2][1] - R[1][2]), 0.5 * (R[0][2] - R[2][0]), 0.5 * (R[1][0] - R[0][1])]
  }
  const sinTheta = Math.sin(theta)
  if (Math.abs(sinTheta) > 1e-7) {
    const f = theta / (2 * sinTheta)
    return [f * (R[2][1] - R[1][2]), f * (R[0][2] - R[2][0]), f * (R[1][0] - R[0][1])]
  }
  // Near 180 degrees: extract axis from diagonal of (R + I) / 2
  const ax = Math.sqrt(Math.max(0, 0.5 * (R[0][0] + 1)))
  const ay = Math.sqrt(Math.max(0, 0.5 * (R[1][1] + 1))) * (R[0][1] >= 0 ? 1 : -1)
  const az = Math.sqrt(Math.max(0, 0.5 * (R[2][2] + 1))) * (R[0][2] >= 0 ? 1 : -1)
  const norm = Math.hypot(ax, ay, az) || 1
  return [(ax / norm) * theta, (ay / norm) * theta, (az / norm) * theta]
}

/** Jacobi symmetric eigensolver for small n x n matrices (used for 4x4 Horn quaternion closed-form 3D seed). */
function symmetricEigenMaxVector(A: number[][]): number[] {
  const n = A.length
  const M: number[][] = A.map((row) => [...row])
  const V: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 50; sweep += 1) {
    let maxVal = 0
    let p = 0
    let q = 1
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const v = Math.abs(M[i]![j]!)
        if (v > maxVal) {
          maxVal = v
          p = i
          q = j
        }
      }
    }
    if (maxVal < 1e-14) break
    const app = M[p]![p]!
    const aqq = M[q]![q]!
    const apq = M[p]![q]!
    const tau = (aqq - app) / (2 * apq)
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau))
    const c = 1 / Math.sqrt(1 + t * t)
    const s = t * c

    M[p]![p] = app - t * apq
    M[q]![q] = aqq + t * apq
    M[p]![q] = 0
    M[q]![p] = 0
    for (let k = 0; k < n; k += 1) {
      if (k !== p && k !== q) {
        const mkp = M[k]![p]!
        const mkq = M[k]![q]!
        M[k]![p] = c * mkp - s * mkq
        M[p]![k] = M[k]![p]!
        M[k]![q] = s * mkp + c * mkq
        M[q]![k] = M[k]![q]!
      }
      const vkp = V[k]![p]!
      const vkq = V[k]![q]!
      V[k]![p] = c * vkp - s * vkq
      V[k]![q] = s * vkp + c * vkq
    }
  }
  let bestCol = 0
  let bestEig = M[0]![0]!
  for (let i = 1; i < n; i += 1) {
    if (M[i]![i]! > bestEig) {
      bestEig = M[i]![i]!
      bestCol = i
    }
  }
  return V.map((row) => row[bestCol]!)
}

/**
 * Closed-form global 3D similarity initialization via Horn's unit quaternion method.
 * Guarantees Levenberg-Marquardt starts near the global optimum even for arbitrary large rotation angles (e.g. 90°/180°).
 */
function hornSimilaritySeed(
  controls: readonly NonlinearHelmert7Control[],
  weights: readonly number[],
  centroid: { x: number; y: number; z: number }
): { txLocal: number; tyLocal: number; tzLocal: number; scale: number; R: Mat3 } {
  const sumW = weights.reduce((a, b) => a + b, 0) || 1
  const sxMean = controls.reduce((s, c, i) => s + weights[i]! * c.sourceX, 0) / sumW
  const syMean = controls.reduce((s, c, i) => s + weights[i]! * c.sourceY, 0) / sumW
  const szMean = controls.reduce((s, c, i) => s + weights[i]! * c.sourceZ, 0) / sumW
  const txMean = controls.reduce((s, c, i) => s + weights[i]! * c.targetX, 0) / sumW
  const tyMean = controls.reduce((s, c, i) => s + weights[i]! * c.targetY, 0) / sumW
  const tzMean = controls.reduce((s, c, i) => s + weights[i]! * c.targetZ, 0) / sumW

  let Sxx = 0; let Sxy = 0; let Sxz = 0
  let Syx = 0; let Syy = 0; let Syz = 0
  let Szx = 0; let Szy = 0; let Szz = 0
  let srcNormSq = 0
  let tgtNormSq = 0

  for (let i = 0; i < controls.length; i += 1) {
    const c = controls[i]!
    const w = weights[i]!
    const px = c.sourceX - sxMean
    const py = c.sourceY - syMean
    const pz = c.sourceZ - szMean
    const qx = c.targetX - txMean
    const qy = c.targetY - tyMean
    const qz = c.targetZ - tzMean
    Sxx += w * px * qx; Sxy += w * px * qy; Sxz += w * px * qz
    Syx += w * py * qx; Syy += w * py * qy; Syz += w * py * qz
    Szx += w * pz * qx; Szy += w * pz * qy; Szz += w * pz * qz
    srcNormSq += w * (px * px + py * py + pz * pz)
    tgtNormSq += w * (qx * qx + qy * qy + qz * qz)
  }

  const N: number[][] = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz]
  ]

  const qVec = symmetricEigenMaxVector(N)
  const qNorm = Math.hypot(...qVec) || 1
  const qw = qVec[0]! / qNorm
  const qx = qVec[1]! / qNorm
  const qy = qVec[2]! / qNorm
  const qz = qVec[3]! / qNorm

  const R: Mat3 = [
    [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw)],
    [2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw)],
    [2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)]
  ]

  const scale = srcNormSq > 1e-18 ? Math.sqrt(tgtNormSq / srcNormSq) : 1
  // With model: Xt = X0 + tLocal + scale * R * (Xs - X0)
  // At weighted means: tMean = X0 + tLocal + scale * R * (sMean - X0)
  const rDelta = mat3MulVec(R, [sxMean - centroid.x, syMean - centroid.y, szMean - centroid.z])
  return {
    txLocal: txMean - centroid.x - scale * rDelta[0],
    tyLocal: tyMean - centroid.y - scale * rDelta[1],
    tzLocal: tzMean - centroid.z - scale * rDelta[2],
    scale,
    R
  }
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1]! + sorted[mid]!) : sorted[mid]!
}

function igg3WeightFactor(u: number, k0: number, k1: number): number {
  const a = Math.abs(u)
  if (a <= k0) return 1
  if (a <= k1) {
    const ratio = (k1 - a) / (k1 - k0)
    return Math.max(1e-10, (k0 / a) * ratio * ratio)
  }
  return 1e-10
}

/**
 * Exact Nonlinear 7-Parameter Bursa-Wolf or Molodensky-Badekas Transformation Solver.
 *
 * Uses Horn's closed-form quaternion global seed + Levenberg-Marquardt nonlinear least squares
 * valid for arbitrary rotation angles, with optional IGG-III robust outlier rejection.
 */
export function fitNonlinearHelmert7(
  controls: readonly NonlinearHelmert7Control[],
  options?: {
    model?: Helmert7ModelKind
    rotationModel?: RotationModel
    robust?: RobustIgg3Options
    maxIterations?: number
    convergenceTol?: number
  }
): NonlinearHelmert7FitResult | null {
  if (controls.length < 3) return null
  const model: Helmert7ModelKind = options?.model ?? 'bursa-wolf'
  const rotationModel: RotationModel = options?.rotationModel ?? 'euler-zyx'
  const maxIter = options?.maxIterations ?? 80
  const tol = options?.convergenceTol ?? 1e-12
  const robustEnabled = options?.robust?.enabled ?? false
  const k0 = options?.robust?.k0 ?? 1.5
  const k1 = options?.robust?.k1 ?? 3.0
  const maxRobustIters = robustEnabled ? (options?.robust?.maxRobustIterations ?? 12) : 1

  // Always optimize in centroid-shifted frame internally for numerical perfection, then map back for Bursa-Wolf!
  const cx = controls.reduce((s, c) => s + c.sourceX, 0) / controls.length
  const cy = controls.reduce((s, c) => s + c.sourceY, 0) / controls.length
  const cz = controls.reduce((s, c) => s + c.sourceZ, 0) / controls.length
  const internalCentroid = { x: cx, y: cy, z: cz }

  const baseWeights = controls.map((c) => {
    const sig = c.sigma > 0 ? c.sigma : 1
    return 1 / (sig * sig)
  })
  let iggFactors = controls.map(() => 1)

  const seed = hornSimilaritySeed(controls, baseWeights, internalCentroid)
  const seedAngles =
    rotationModel === 'rodrigues' ? rotationMatrixToRodrigues(seed.R) : rotationMatrixToEulerZyx(seed.R)

  // State vector p = [txLocal, tyLocal, tzLocal, scale, rx, ry, rz]
  let p: number[] = [seed.txLocal, seed.tyLocal, seed.tzLocal, seed.scale, seedAngles[0], seedAngles[1], seedAngles[2]]

  const evalResiduals = (params: readonly number[]): Vec3[] => {
    const R = buildRotationMatrix3d(params[4]!, params[5]!, params[6]!, rotationModel)
    const s = params[3]!
    return controls.map((c) => {
      const rot = mat3MulVec(R, [c.sourceX - cx, c.sourceY - cy, c.sourceZ - cz])
      const px = cx + params[0]! + s * rot[0]
      const py = cy + params[1]! + s * rot[1]
      const pz = cz + params[2]! + s * rot[2]
      return [c.targetX - px, c.targetY - py, c.targetZ - pz]
    })
  }

  const evalObjective = (params: readonly number[], wEff: readonly number[]): number => {
    const res = evalResiduals(params)
    let total = 0
    for (let i = 0; i < res.length; i += 1) {
      const r = res[i]!
      total += wEff[i]! * (r[0] * r[0] + r[1] * r[1] + r[2] * r[2])
    }
    return total
  }

  // Numerical central-difference Jacobian of rotation matrix wrt (rx, ry, rz) -> accurate to 1e-12 for both Euler & Rodrigues
  const rotDerivs = (rx: number, ry: number, rz: number): [Mat3, Mat3, Mat3] => {
    const eps = 1e-7
    const diffMat = (A: Mat3, B: Mat3): Mat3 => [
      [(A[0][0] - B[0][0]) / (2 * eps), (A[0][1] - B[0][1]) / (2 * eps), (A[0][2] - B[0][2]) / (2 * eps)],
      [(A[1][0] - B[1][0]) / (2 * eps), (A[1][1] - B[1][1]) / (2 * eps), (A[1][2] - B[1][2]) / (2 * eps)],
      [(A[2][0] - B[2][0]) / (2 * eps), (A[2][1] - B[2][1]) / (2 * eps), (A[2][2] - B[2][2]) / (2 * eps)]
    ]
    const dRx = diffMat(
      buildRotationMatrix3d(rx + eps, ry, rz, rotationModel),
      buildRotationMatrix3d(rx - eps, ry, rz, rotationModel)
    )
    const dRy = diffMat(
      buildRotationMatrix3d(rx, ry + eps, rz, rotationModel),
      buildRotationMatrix3d(rx, ry - eps, rz, rotationModel)
    )
    const dRz = diffMat(
      buildRotationMatrix3d(rx, ry, rz + eps, rotationModel),
      buildRotationMatrix3d(rx, ry, rz - eps, rotationModel)
    )
    return [dRx, dRy, dRz]
  }

  let totalLmIters = 0
  let robustIterations = 0
  let converged = false
  let lastCov: number[][] = Array.from({ length: 7 }, () => Array.from({ length: 7 }, () => 0))

  for (let rIter = 1; rIter <= maxRobustIters; rIter += 1) {
    robustIterations = rIter
    const wEff = controls.map((_, i) => baseWeights[i]! * iggFactors[i]!)

    // Re-seed with weighted Horn on robust re-weighting if an outlier corrupted initial seed!
    if (rIter > 1) {
      const reSeed = hornSimilaritySeed(controls, wEff, internalCentroid)
      const reAng =
        rotationModel === 'rodrigues' ? rotationMatrixToRodrigues(reSeed.R) : rotationMatrixToEulerZyx(reSeed.R)
      const reParams = [reSeed.txLocal, reSeed.tyLocal, reSeed.tzLocal, reSeed.scale, reAng[0], reAng[1], reAng[2]]
      if (evalObjective(reParams, wEff) < evalObjective(p, wEff)) {
        p = reParams
      }
    }

    let lambda = 1e-6
    let curObj = evalObjective(p, wEff)
    converged = false

    for (let iter = 1; iter <= maxIter; iter += 1) {
      totalLmIters += 1
      const R = buildRotationMatrix3d(p[4]!, p[5]!, p[6]!, rotationModel)
      const [dRx, dRy, dRz] = rotDerivs(p[4]!, p[5]!, p[6]!)
      const s = p[3]!

      // Build 7x7 normal matrix J^T W J and 7x1 RHS J^T W r
      const Nmat = Array.from({ length: 7 }, () => Array.from({ length: 7 }, () => 0))
      const gVec = Array.from({ length: 7 }, () => 0)

      for (let i = 0; i < controls.length; i += 1) {
        const c = controls[i]!
        const w = wEff[i]!
        const d: Vec3 = [c.sourceX - cx, c.sourceY - cy, c.sourceZ - cz]
        const rVec = mat3MulVec(R, d)
        const d1 = mat3MulVec(dRx, d)
        const d2 = mat3MulVec(dRy, d)
        const d3 = mat3MulVec(dRz, d)

        const res: Vec3 = [
          c.targetX - (cx + p[0]! + s * rVec[0]),
          c.targetY - (cy + p[1]! + s * rVec[1]),
          c.targetZ - (cz + p[2]! + s * rVec[2])
        ]

        const J: [number[], number[], number[]] = [
          [1, 0, 0, rVec[0], s * d1[0], s * d2[0], s * d3[0]],
          [0, 1, 0, rVec[1], s * d1[1], s * d2[1], s * d3[1]],
          [0, 0, 1, rVec[2], s * d1[2], s * d2[2], s * d3[2]]
        ]

        for (let comp = 0; comp < 3; comp += 1) {
          const row = J[comp]!
          const rv = res[comp]!
          for (let a = 0; a < 7; a += 1) {
            const wa = w * row[a]!
            gVec[a]! += wa * rv
            for (let b = a; b < 7; b += 1) {
              Nmat[a]![b]! += wa * row[b]!
            }
          }
        }
      }
      for (let a = 0; a < 7; a += 1) {
        for (let b = 0; b < a; b += 1) Nmat[a]![b] = Nmat[b]![a]!
      }

      // Levenberg-Marquardt damped solve
      let acceptedStep = false
      let maxDelta = 0
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const damped = Nmat.map((row, r) =>
          row.map((val, c) => (r === c ? val + lambda * Math.max(1e-6, Math.abs(val)) : val))
        )
        const inv = surveyMatrix.invert(damped)
        if (!inv.inverse) {
          lambda *= 10
          continue
        }
        const delta = surveyMatrix.multiplyVector(inv.inverse, gVec)
        const trial = p.map((v, idx) => v + delta[idx]!)
        const trialObj = evalObjective(trial, wEff)
        if (Number.isFinite(trialObj) && trialObj <= curObj + 1e-18) {
          maxDelta = delta.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
          p = trial
          const improvement = curObj - trialObj
          curObj = trialObj
          lambda = Math.max(1e-12, lambda * 0.3)
          acceptedStep = true
          if (maxDelta < tol || (improvement >= 0 && improvement < 1e-22 && maxDelta < 1e-8)) {
            converged = true
          }
          break
        }
        lambda = Math.min(1e12, lambda * 10)
      }

      if (converged || !acceptedStep) {
        // Compute un-damped covariance at solution
        const invFinal = surveyMatrix.invert(Nmat)
        if (invFinal.inverse) lastCov = invFinal.inverse
        if (!acceptedStep && maxDelta < 1e-8) converged = true
        break
      }
    }

    if (!robustEnabled) break

    // Compute MAD scale and update IGG-III point weights
    const resNow = evalResiduals(p)
    const normRes = resNow.map((r, i) => {
      const sig = controls[i]!.sigma > 0 ? controls[i]!.sigma : 1
      return Math.hypot(r[0], r[1], r[2]) / (Math.sqrt(3) * sig)
    })
    const med = medianOf(normRes)
    const sigmaMad = Math.max(1e-6, 1.4826 * med)
    const nextFactors = normRes.map((nr) => igg3WeightFactor(nr / sigmaMad, k0, k1))
    const maxWChange = nextFactors.reduce((m, w, i) => Math.max(m, Math.abs(w - iggFactors[i]!)), 0)
    iggFactors = nextFactors
    if (maxWChange < 1e-4 && rIter >= 2) break
  }

  const Rfinal = buildRotationMatrix3d(p[4]!, p[5]!, p[6]!, rotationModel)
  const scale = p[3]!
  const rCentroid = mat3MulVec(Rfinal, [cx, cy, cz])
  const bursaWolfTx = p[0]! + cx - scale * rCentroid[0]
  const bursaWolfTy = p[1]! + cy - scale * rCentroid[1]
  const bursaWolfTz = p[2]! + cz - scale * rCentroid[2]

  const finalRes = evalResiduals(p)
  const normResFinal = finalRes.map((r, i) => {
    const sig = controls[i]!.sigma > 0 ? controls[i]!.sigma : 1
    return Math.hypot(r[0], r[1], r[2]) / (Math.sqrt(3) * sig)
  })
  const sigmaMadFinal = Math.max(1e-6, 1.4826 * medianOf(normResFinal))

  const pointDiagnostics: Helmert7PointDiagnostic[] = controls.map((c, i) => {
    const r = finalRes[i]!
    const res3d = Math.hypot(r[0], r[1], r[2])
    const stdRes = normResFinal[i]! / sigmaMadFinal
    const isOutlier = robustEnabled && (iggFactors[i]! < 0.05 || stdRes > k1)
    return {
      id: c.id ?? `CP${i + 1}`,
      sourceX: c.sourceX,
      sourceY: c.sourceY,
      sourceZ: c.sourceZ,
      targetX: c.targetX,
      targetY: c.targetY,
      targetZ: c.targetZ,
      predictedX: c.targetX - r[0],
      predictedY: c.targetY - r[1],
      predictedZ: c.targetZ - r[2],
      residualX: r[0],
      residualY: r[1],
      residualZ: r[2],
      residual3d: res3d,
      weightFactor: iggFactors[i]!,
      standardizedResidual: stdRes,
      isOutlier
    }
  })

  const inliers = pointDiagnostics.filter((d) => !d.isOutlier)
  const rmsePool = inliers.length >= 3 ? inliers : pointDiagnostics
  const rmseX = Math.sqrt(rmsePool.reduce((s, d) => s + d.residualX ** 2, 0) / rmsePool.length)
  const rmseY = Math.sqrt(rmsePool.reduce((s, d) => s + d.residualY ** 2, 0) / rmsePool.length)
  const rmseZ = Math.sqrt(rmsePool.reduce((s, d) => s + d.residualZ ** 2, 0) / rmsePool.length)
  const rmse3d = Math.sqrt(rmsePool.reduce((s, d) => s + d.residual3d ** 2, 0) / rmsePool.length)
  const maxAbsResidual3d = Math.max(...rmsePool.map((d) => d.residual3d))

  const parameters: NonlinearHelmert7Parameters = {
    model,
    rotationModel,
    tx: model === 'molodensky-badekas' ? p[0]! : bursaWolfTx,
    ty: model === 'molodensky-badekas' ? p[1]! : bursaWolfTy,
    tz: model === 'molodensky-badekas' ? p[2]! : bursaWolfTz,
    bursaWolfTx,
    bursaWolfTy,
    bursaWolfTz,
    scale,
    scalePpm: (scale - 1) * 1_000_000,
    rx: p[4]!,
    ry: p[5]!,
    rz: p[6]!,
    rxArcSec: p[4]! * RAD_TO_ARCSEC,
    ryArcSec: p[5]! * RAD_TO_ARCSEC,
    rzArcSec: p[6]! * RAD_TO_ARCSEC,
    rotationMatrix: Rfinal,
    centroid: model === 'molodensky-badekas' ? { x: cx, y: cy, z: cz } : { x: 0, y: 0, z: 0 }
  }

  return {
    parameters,
    converged,
    iterations: totalLmIters,
    robustIterations,
    dof: Math.max(0, 3 * inliers.length - 7),
    rmseX,
    rmseY,
    rmseZ,
    rmse3d,
    maxAbsResidual3d,
    inlierCount: inliers.length,
    outlierCount: pointDiagnostics.length - inliers.length,
    pointDiagnostics,
    covariance: lastCov
  }
}

export function applyNonlinearHelmert7(
  x: number,
  y: number,
  z: number,
  parameters: NonlinearHelmert7Parameters
): { x: number; y: number; z: number } {
  const cx = parameters.centroid.x
  const cy = parameters.centroid.y
  const cz = parameters.centroid.z
  const R = parameters.rotationMatrix
  const rot = mat3MulVec(R, [x - cx, y - cy, z - cz])
  return {
    x: cx + parameters.tx + parameters.scale * rot[0],
    y: cy + parameters.ty + parameters.scale * rot[1],
    z: cz + parameters.tz + parameters.scale * rot[2]
  }
}

// ============================================================================
// v0.7.0 Upgrade: 2D Similarity with Robust IGG-III & Diagnostics
// ============================================================================

export interface Similarity2dRobustControl extends Similarity2dControl {
  id?: string
}

export interface Similarity2dDiagnosticResult {
  parameters: Similarity2dParameters & { scalePpm: number; rotationArcSec: number }
  rmseX: number
  rmseY: number
  rmse2d: number
  inlierCount: number
  outlierCount: number
  pointDiagnostics: Array<{
    id: string
    sourceX: number
    sourceY: number
    targetX: number
    targetY: number
    predictedX: number
    predictedY: number
    residualX: number
    residualY: number
    residual2d: number
    weightFactor: number
    standardizedResidual: number
    isOutlier: boolean
  }>
}

export function fitSimilarity2dRobust(
  controls: readonly Similarity2dRobustControl[],
  robust?: RobustIgg3Options
): Similarity2dDiagnosticResult | null {
  if (controls.length < 2) return null
  const robustEnabled = robust?.enabled ?? false
  const k0 = robust?.k0 ?? 1.5
  const k1 = robust?.k1 ?? 3.0
  const maxIters = robustEnabled ? (robust?.maxRobustIterations ?? 10) : 1

  const cx = controls.reduce((s, c) => s + c.sourceX, 0) / controls.length
  const cy = controls.reduce((s, c) => s + c.sourceY, 0) / controls.length

  let iggFactors = controls.map(() => 1)
  let params: Similarity2dParameters = { tx: 0, ty: 0, scale: 1, rotation: 0 }

  for (let iter = 0; iter < maxIters; iter += 1) {
    const rows: WeightedEquation[] = []
    for (let i = 0; i < controls.length; i += 1) {
      const c = controls[i]!
      const sig = c.sigma > 0 ? c.sigma : 1
      const w = (1 / (sig * sig)) * iggFactors[i]!
      const dx = c.sourceX - cx
      const dy = c.sourceY - cy
      rows.push({ coefficients: [1, 0, dx, -dy], misclosure: c.targetX, weight: w })
      rows.push({ coefficients: [0, 1, dy, dx], misclosure: c.targetY, weight: w })
    }
    const adj = weightedLeastSquares(rows)
    if (!adj) return null
    const [txLocal, tyLocal, a, b] = adj.corrections
    const scale = Math.hypot(a!, b!)
    const rotation = Math.atan2(b!, a!)
    const tx = txLocal! - (a! * cx - b! * cy)
    const ty = tyLocal! - (b! * cx + a! * cy)
    params = { tx, ty, scale, rotation }

    if (!robustEnabled) break
    const normRes = controls.map((c) => {
      const pred = applySimilarity2d(c.sourceX, c.sourceY, params)
      const sig = c.sigma > 0 ? c.sigma : 1
      return Math.hypot(c.targetX - pred.x, c.targetY - pred.y) / (Math.SQRT2 * sig)
    })
    const sigmaMad = Math.max(1e-6, 1.4826 * medianOf(normRes))
    const nextFactors = normRes.map((nr) => igg3WeightFactor(nr / sigmaMad, k0, k1))
    const diff = nextFactors.reduce((m, w, i) => Math.max(m, Math.abs(w - iggFactors[i]!)), 0)
    iggFactors = nextFactors
    if (diff < 1e-4 && iter >= 1) break
  }

  const normResFinal = controls.map((c) => {
    const pred = applySimilarity2d(c.sourceX, c.sourceY, params)
    const sig = c.sigma > 0 ? c.sigma : 1
    return Math.hypot(c.targetX - pred.x, c.targetY - pred.y) / (Math.SQRT2 * sig)
  })
  const sigmaMadFinal = Math.max(1e-6, 1.4826 * medianOf(normResFinal))

  const pointDiagnostics = controls.map((c, i) => {
    const pred = applySimilarity2d(c.sourceX, c.sourceY, params)
    const rx = c.targetX - pred.x
    const ry = c.targetY - pred.y
    const r2d = Math.hypot(rx, ry)
    const stdRes = normResFinal[i]! / sigmaMadFinal
    const isOutlier = robustEnabled && (iggFactors[i]! < 0.05 || stdRes > k1)
    return {
      id: c.id ?? `CP${i + 1}`,
      sourceX: c.sourceX,
      sourceY: c.sourceY,
      targetX: c.targetX,
      targetY: c.targetY,
      predictedX: pred.x,
      predictedY: pred.y,
      residualX: rx,
      residualY: ry,
      residual2d: r2d,
      weightFactor: iggFactors[i]!,
      standardizedResidual: stdRes,
      isOutlier
    }
  })

  const inliers = pointDiagnostics.filter((d) => !d.isOutlier)
  const pool = inliers.length >= 2 ? inliers : pointDiagnostics
  const rmseX = Math.sqrt(pool.reduce((s, d) => s + d.residualX ** 2, 0) / pool.length)
  const rmseY = Math.sqrt(pool.reduce((s, d) => s + d.residualY ** 2, 0) / pool.length)
  const rmse2d = Math.sqrt(pool.reduce((s, d) => s + d.residual2d ** 2, 0) / pool.length)

  return {
    parameters: {
      ...params,
      scalePpm: (params.scale - 1) * 1_000_000,
      rotationArcSec: params.rotation * RAD_TO_ARCSEC
    },
    rmseX,
    rmseY,
    rmse2d,
    inlierCount: inliers.length,
    outlierCount: pointDiagnostics.length - inliers.length,
    pointDiagnostics
  }
}

// ============================================================================
// v0.7.0 Upgrade: Multi-Model Height Fitting (高程拟合) with LOOCV Auto-Selection
// ============================================================================

export type HeightFittingModelKind = 'plane' | 'quadratic' | 'cubic' | 'moving-quadratic'

export interface MultiModelHeightControl extends HeightControl {
  id?: string
}

export interface HeightPointDiagnostic {
  id: string
  x: number
  y: number
  sourceHeight: number
  targetHeight: number
  observedDiffM: number
  fittedDiffM: number
  residualM: number
  loocvResidualM: number | null
}

export interface HeightModelFitSummary {
  model: HeightFittingModelKind
  labelZh: string
  parameterCount: number
  eligible: boolean
  ineligibleReason?: string
  /** Coefficients in normalized coordinates (u = (x - cx)/scaleL, v = (y - cy)/scaleL) for global polynomial models */
  coefficients: number[]
  inSampleRmseM: number | null
  maxAbsResidualM: number | null
  loocvRmseM: number | null
  loocvMaxAbsM: number | null
  rSquared: number | null
  pointDiagnostics: HeightPointDiagnostic[]
}

export interface MultiModelHeightFitResult {
  bestModel: HeightFittingModelKind
  selectedModel: HeightFittingModelKind
  normalization: { cx: number; cy: number; scaleL: number }
  movingPower: number
  movingEpsilonM: number
  controls: Array<{ id: string; x: number; y: number; sourceHeight: number; targetHeight: number; sigma: number }>
  models: Record<HeightFittingModelKind, HeightModelFitSummary>
  ranking: Array<{ model: HeightFittingModelKind; loocvRmseM: number | null; inSampleRmseM: number | null }>
}

function polynomialBasis(model: 'plane' | 'quadratic' | 'cubic', u: number, v: number): number[] {
  if (model === 'plane') return [1, u, v]
  if (model === 'quadratic') return [1, u, v, u * u, u * v, v * v]
  return [1, u, v, u * u, u * v, v * v, u * u * u, u * u * v, u * v * v, v * v * v]
}

function fitPolynomialModel(
  model: 'plane' | 'quadratic' | 'cubic',
  pts: ReadonlyArray<{ u: number; v: number; dz: number; weight: number }>
): number[] | null {
  const rows: WeightedEquation[] = pts.map((pt) => ({
    coefficients: polynomialBasis(model, pt.u, pt.v),
    misclosure: pt.dz,
    weight: pt.weight
  }))
  const solved = weightedLeastSquares(rows)
  return solved ? solved.corrections : null
}

function evalPolynomial(model: 'plane' | 'quadratic' | 'cubic', coeffs: readonly number[], u: number, v: number): number {
  const b = polynomialBasis(model, u, v)
  let sum = 0
  for (let i = 0; i < b.length; i += 1) sum += b[i]! * (coeffs[i] ?? 0)
  return sum
}

function predictMovingQuadratic(
  qx: number,
  qy: number,
  controls: ReadonlyArray<{ x: number; y: number; dz: number; weight: number }>,
  scaleL: number,
  power: number,
  epsilonM: number,
  excludeIndex = -1
): number | null {
  const neighbors: Array<{ u: number; v: number; dz: number; w: number }> = []
  for (let i = 0; i < controls.length; i += 1) {
    if (i === excludeIndex) continue
    const c = controls[i]!
    const dx = c.x - qx
    const dy = c.y - qy
    const distSq = dx * dx + dy * dy
    const idw = 1 / Math.pow(distSq + epsilonM * epsilonM, power / 2)
    neighbors.push({ u: dx / scaleL, v: dy / scaleL, dz: c.dz, w: c.weight * idw })
  }
  if (neighbors.length === 0) return null

  // Prefer local weighted quadratic if >= 6 neighbors; fall back to local plane if >= 3, else weighted mean
  const trySolve = (kind: 'quadratic' | 'plane'): number | null => {
    const rows: WeightedEquation[] = neighbors.map((nb) => ({
      coefficients: polynomialBasis(kind, nb.u, nb.v),
      misclosure: nb.dz,
      weight: nb.w
    }))
    const res = weightedLeastSquares(rows)
    // Evaluated at query point (u=0, v=0), the prediction is simply the constant term a_0!
    return res ? res.corrections[0]! : null
  }

  if (neighbors.length >= 6) {
    const qVal = trySolve('quadratic')
    if (qVal !== null && Number.isFinite(qVal)) return qVal
  }
  if (neighbors.length >= 3) {
    const pVal = trySolve('plane')
    if (pVal !== null && Number.isFinite(pVal)) return pVal
  }
  const sumW = neighbors.reduce((s, nb) => s + nb.w, 0)
  return sumW > 0 ? neighbors.reduce((s, nb) => s + nb.w * nb.dz, 0) / sumW : null
}

/**
 * Multi-Model Height Fitting (高程拟合):
 * Evaluates Plane (3p), Quadratic (6p), Cubic (10p), and Moving-Surface IDW Quadratic,
 * performs Leave-One-Out Cross-Validation (LOOCV), and automatically selects the best model.
 */
export function fitMultiModelHeight(
  controls: readonly MultiModelHeightControl[],
  options?: {
    preferredModel?: HeightFittingModelKind | 'auto'
    movingPower?: number
    movingEpsilonM?: number
  }
): MultiModelHeightFitResult {
  if (controls.length < 3) {
    throw new Error('At least 3 height control points are required for multi-model height fitting.')
  }

  const normalizedControls = controls.map((c, idx) => ({
    id: c.id ?? `BM${idx + 1}`,
    x: c.x,
    y: c.y,
    sourceHeight: c.sourceHeight,
    targetHeight: c.targetHeight,
    sigma: c.sigma > 0 ? c.sigma : 0.005
  }))

  const n = normalizedControls.length
  const cx = normalizedControls.reduce((s, c) => s + c.x, 0) / n
  const cy = normalizedControls.reduce((s, c) => s + c.y, 0) / n
  const rmsRadius = Math.sqrt(
    normalizedControls.reduce((s, c) => s + (c.x - cx) ** 2 + (c.y - cy) ** 2, 0) / n
  )
  const scaleL = Math.max(1, rmsRadius)
  const movingPower = options?.movingPower ?? 2
  const movingEpsilonM = options?.movingEpsilonM ?? Math.max(1e-3, scaleL * 0.02)

  const working = normalizedControls.map((c) => ({
    id: c.id,
    x: c.x,
    y: c.y,
    u: (c.x - cx) / scaleL,
    v: (c.y - cy) / scaleL,
    dz: c.targetHeight - c.sourceHeight,
    weight: 1 / (c.sigma * c.sigma)
  }))

  const meanDz = working.reduce((s, w) => s + w.dz, 0) / n
  const ssTot = working.reduce((s, w) => s + (w.dz - meanDz) ** 2, 0)

  const evaluatePolyModel = (
    kind: 'plane' | 'quadratic' | 'cubic',
    labelZh: string,
    paramCount: number
  ): HeightModelFitSummary => {
    if (n < paramCount) {
      return {
        model: kind,
        labelZh,
        parameterCount: paramCount,
        eligible: false,
        ineligibleReason: `至少需要 ${paramCount} 个高程公共点（当前 ${n} 个）`,
        coefficients: [],
        inSampleRmseM: null,
        maxAbsResidualM: null,
        loocvRmseM: null,
        loocvMaxAbsM: null,
        rSquared: null,
        pointDiagnostics: []
      }
    }
    const coeffs = fitPolynomialModel(kind, working)
    if (!coeffs) {
      return {
        model: kind,
        labelZh,
        parameterCount: paramCount,
        eligible: false,
        ineligibleReason: '控制点几何分布退化（矩阵秩亏）',
        coefficients: [],
        inSampleRmseM: null,
        maxAbsResidualM: null,
        loocvRmseM: null,
        loocvMaxAbsM: null,
        rSquared: null,
        pointDiagnostics: []
      }
    }

    const canLoocv = n >= paramCount + 1
    const loocvErrors: number[] = []
    const diagnostics: HeightPointDiagnostic[] = working.map((pt, idx) => {
      const fitted = evalPolynomial(kind, coeffs, pt.u, pt.v)
      const res = pt.dz - fitted
      let looRes: number | null = null
      if (canLoocv) {
        const subset = working.filter((_, j) => j !== idx)
        const subCoeffs = fitPolynomialModel(kind, subset)
        if (subCoeffs) {
          const pred = evalPolynomial(kind, subCoeffs, pt.u, pt.v)
          looRes = pt.dz - pred
          loocvErrors.push(looRes)
        }
      }
      const orig = normalizedControls[idx]!
      return {
        id: pt.id,
        x: pt.x,
        y: pt.y,
        sourceHeight: orig.sourceHeight,
        targetHeight: orig.targetHeight,
        observedDiffM: pt.dz,
        fittedDiffM: fitted,
        residualM: res,
        loocvResidualM: looRes
      }
    })

    const ssRes = diagnostics.reduce((s, d) => s + d.residualM ** 2, 0)
    const inSampleRmseM = Math.sqrt(ssRes / n)
    const maxAbsResidualM = Math.max(...diagnostics.map((d) => Math.abs(d.residualM)))
    const loocvValid = loocvErrors.length === n
    const loocvRmseM = loocvValid ? Math.sqrt(loocvErrors.reduce((s, e) => s + e * e, 0) / n) : null
    const loocvMaxAbsM = loocvValid ? Math.max(...loocvErrors.map((e) => Math.abs(e))) : null
    const rSquared = ssTot > 1e-18 ? 1 - ssRes / ssTot : 1

    return {
      model: kind,
      labelZh,
      parameterCount: paramCount,
      eligible: true,
      coefficients: coeffs,
      inSampleRmseM,
      maxAbsResidualM,
      loocvRmseM,
      loocvMaxAbsM,
      rSquared,
      pointDiagnostics: diagnostics
    }
  }

  const evaluateMovingQuadratic = (): HeightModelFitSummary => {
    const minPts = 7
    if (n < minPts) {
      return {
        model: 'moving-quadratic',
        labelZh: '移动二次曲面 (IDW 局部拟合)',
        parameterCount: 6,
        eligible: false,
        ineligibleReason: `移动二次曲面 LOOCV 至少需要 ${minPts} 个公共点（当前 ${n} 个）`,
        coefficients: [],
        inSampleRmseM: null,
        maxAbsResidualM: null,
        loocvRmseM: null,
        loocvMaxAbsM: null,
        rSquared: null,
        pointDiagnostics: []
      }
    }
    const loocvErrors: number[] = []
    const diagnostics: HeightPointDiagnostic[] = []
    for (let i = 0; i < n; i += 1) {
      const pt = working[i]!
      const orig = normalizedControls[i]!
      const fitted = predictMovingQuadratic(pt.x, pt.y, working, scaleL, movingPower, movingEpsilonM, -1)
      const looPred = predictMovingQuadratic(pt.x, pt.y, working, scaleL, movingPower, movingEpsilonM, i)
      if (fitted === null || looPred === null) {
        return {
          model: 'moving-quadratic',
          labelZh: '移动二次曲面 (IDW 局部拟合)',
          parameterCount: 6,
          eligible: false,
          ineligibleReason: '局部邻域矩阵奇异，无法完成移动曲面拟合',
          coefficients: [],
          inSampleRmseM: null,
          maxAbsResidualM: null,
          loocvRmseM: null,
          loocvMaxAbsM: null,
          rSquared: null,
          pointDiagnostics: []
        }
      }
      const res = pt.dz - fitted
      const looRes = pt.dz - looPred
      loocvErrors.push(looRes)
      diagnostics.push({
        id: pt.id,
        x: pt.x,
        y: pt.y,
        sourceHeight: orig.sourceHeight,
        targetHeight: orig.targetHeight,
        observedDiffM: pt.dz,
        fittedDiffM: fitted,
        residualM: res,
        loocvResidualM: looRes
      })
    }

    const ssRes = diagnostics.reduce((s, d) => s + d.residualM ** 2, 0)
    const inSampleRmseM = Math.sqrt(ssRes / n)
    const maxAbsResidualM = Math.max(...diagnostics.map((d) => Math.abs(d.residualM)))
    const loocvRmseM = Math.sqrt(loocvErrors.reduce((s, e) => s + e * e, 0) / n)
    const loocvMaxAbsM = Math.max(...loocvErrors.map((e) => Math.abs(e)))
    const rSquared = ssTot > 1e-18 ? 1 - ssRes / ssTot : 1

    return {
      model: 'moving-quadratic',
      labelZh: '移动二次曲面 (IDW 局部拟合)',
      parameterCount: 6,
      eligible: true,
      coefficients: [],
      inSampleRmseM,
      maxAbsResidualM,
      loocvRmseM,
      loocvMaxAbsM,
      rSquared,
      pointDiagnostics: diagnostics
    }
  }

  const models: Record<HeightFittingModelKind, HeightModelFitSummary> = {
    plane: evaluatePolyModel('plane', '平面拟合 (3参数)', 3),
    quadratic: evaluatePolyModel('quadratic', '二次曲面拟合 (6参数)', 6),
    cubic: evaluatePolyModel('cubic', '三次多项式曲面 (10参数)', 10),
    'moving-quadratic': evaluateMovingQuadratic()
  }

  const eligibleModels = (Object.values(models) as HeightModelFitSummary[]).filter((m) => m.eligible)
  if (eligibleModels.length === 0) {
    throw new Error('All height fitting models failed (control points may be collinear or degenerate).')
  }

  // Rank eligible models primarily by LOOCV RMSE (tie-break by simpler parameter count when within 1e-9 m!)
  const ranked = [...eligibleModels].sort((a, b) => {
    const aLoo = a.loocvRmseM ?? Number.POSITIVE_INFINITY
    const bLoo = b.loocvRmseM ?? Number.POSITIVE_INFINITY
    if (Number.isFinite(aLoo) && Number.isFinite(bLoo)) {
      if (Math.abs(aLoo - bLoo) > 1e-7) return aLoo - bLoo
      return a.parameterCount - b.parameterCount
    }
    if (Number.isFinite(aLoo) !== Number.isFinite(bLoo)) return Number.isFinite(aLoo) ? -1 : 1
    const aIn = a.inSampleRmseM ?? Number.POSITIVE_INFINITY
    const bIn = b.inSampleRmseM ?? Number.POSITIVE_INFINITY
    if (Math.abs(aIn - bIn) > 1e-7) return aIn - bIn
    return a.parameterCount - b.parameterCount
  })

  const bestModel = ranked[0]!.model
  const preferred = options?.preferredModel
  const selectedModel: HeightFittingModelKind =
    preferred && preferred !== 'auto' && models[preferred].eligible ? preferred : bestModel

  return {
    bestModel,
    selectedModel,
    normalization: { cx, cy, scaleL },
    movingPower,
    movingEpsilonM,
    controls: normalizedControls,
    models,
    ranking: ranked.map((m) => ({ model: m.model, loocvRmseM: m.loocvRmseM, inSampleRmseM: m.inSampleRmseM }))
  }
}

export function applyMultiModelHeight(
  x: number,
  y: number,
  sourceHeight: number,
  fit: MultiModelHeightFitResult,
  modelOverride?: HeightFittingModelKind
): { targetHeight: number; heightAnomalyM: number; modelUsed: HeightFittingModelKind } {
  const model = modelOverride && fit.models[modelOverride].eligible ? modelOverride : fit.selectedModel
  const summary = fit.models[model]
  const { cx, cy, scaleL } = fit.normalization

  let diffM = 0
  if (model === 'moving-quadratic') {
    const working = fit.controls.map((c) => ({
      x: c.x,
      y: c.y,
      dz: c.targetHeight - c.sourceHeight,
      weight: 1 / (c.sigma * c.sigma)
    }))
    const val = predictMovingQuadratic(x, y, working, scaleL, fit.movingPower, fit.movingEpsilonM, -1)
    if (val === null) throw new Error('Moving quadratic evaluation failed at target point.')
    diffM = val
  } else {
    const u = (x - cx) / scaleL
    const v = (y - cy) / scaleL
    diffM = evalPolynomial(model, summary.coefficients, u, v)
  }

  return {
    targetHeight: sourceHeight + diffM,
    heightAnomalyM: diffM,
    modelUsed: model
  }
}

