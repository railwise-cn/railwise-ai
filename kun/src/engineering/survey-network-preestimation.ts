/**
 * Observation-Free A-Priori Control Network Precision & Tunnel Breakthrough Error Prediction Engine
 * （无观测值控制网先验精度预演与隧道贯通误差预计内核）
 *
 * Strictly adheres to:
 * - Chinese surveying North-East coordinate convention: X = North (m), Y = East (m), azimuth α = atan2(ΔY, ΔX)
 * - Unit-weight prior σ₀ = 1, weight matrix P = diag(1 / σ_obs²), Q_xx = (A^T P A)^(-1)
 * - GB/T 50308-2017 《城市轨道交通工程测量规范》
 * - TB 10601-2022 《高速铁路工程测量规范》
 * - GB 50026-2020 《工程测量标准》
 * - GB/T 12897-2006 《国家一、二等水准测量规范》
 * - JTG/T 3360-01 《公路隧道勘测规程》
 */

import {
  HEIGHT_GRADE_STANDARDS,
  PLANE_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'

export const RHO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

export interface PlannedControlPoint {
  id: string
  /** Northing X (m) */
  x?: number
  /** Easting Y (m) */
  y?: number
  /** Elevation H (m) */
  height?: number
}

export type PlannedObservationType =
  | 'direction'
  | 'angle'
  | 'distance'
  | 'azimuth'
  | 'height-difference'

export interface PlannedObservation {
  id?: string
  type: PlannedObservationType
  /** Station point (or start benchmark for height-difference). */
  from: string
  /** Target point (for direction/distance/azimuth/height-difference), or backsight point for angle when target is provided. */
  to: string
  /** Foresight target point for 'angle' observations (angle at `from` from `to`/`backsight` to `target`). */
  target?: string
  /** Optional explicit backsight point alias for 'angle' observations. */
  backsight?: string
  /** Route length in km for 'height-difference' observations (falls back to planned horizontal distance if omitted). */
  lengthKm?: number
  /** Number of observation rounds (测回数), default 1. Prior sigma scales as σ_single / √rounds. */
  rounds?: number
  /** Optional direct prior standard error override (arcsec for angular, mm for distance/height-difference). */
  sigmaOverride?: number
}

export interface NetworkInstrumentSpec {
  /** Single-round horizontal angle / nominal instrument accuracy (″). */
  angleSigmaArcsec?: number
  /** Optional explicit single-round direction accuracy (″); defaults to angleSigmaArcsec. */
  directionSigmaArcsec?: number
  /** EDM fixed constant error a (mm). */
  distanceConstMm?: number
  /** EDM proportional error b (ppm = mm/km). */
  distancePpm?: number
  /** Leveling accidental/per-km standard error (mm/√km). */
  levelingSigmaMmPerKm?: number
  /** Gyro azimuth standard error (″). */
  azimuthGyroSigmaArcsec?: number
}

export interface PreestimateControlNetworkInput {
  networkKind?: 'plane' | 'leveling' | 'auto'
  knownPoints: readonly PlannedControlPoint[]
  unknownPoints: readonly PlannedControlPoint[]
  observations: readonly PlannedObservation[]
  instrumentSpec?: NetworkInstrumentSpec
  planeGradeId?: PlaneGradePresetId
  heightGradeId?: HeightGradePresetId
}

export interface ErrorEllipseMm {
  majorMm: number
  minorMm: number
  /** Azimuth of semi-major axis clockwise from North (+X toward +Y) in [0, 180) degrees. */
  azimuthDeg: number
}

export interface PointPreestimationResult {
  pointId: string
  x?: number
  y?: number
  height?: number
  mxMm?: number
  myMm?: number
  mpMm?: number
  mhMm?: number
  errorEllipse?: ErrorEllipseMm
}

export interface EdgePreestimationResult {
  from: string
  to: string
  distanceM?: number
  lengthKm?: number
  mdxMm?: number
  mdyMm?: number
  adjacentMpMm?: number
  msMm?: number
  /** Relative distance precision denominator T in 1 : T (S / m_S). */
  relativePrecisionDenominator?: number
  mAzimuthArcsec?: number
  adjacentMhMm?: number
}

export interface GradeComplianceMetric {
  metric: string
  actual: number
  limit: number
  unit: string
  passed: boolean
}

export interface GradeComplianceCheck {
  standardId: string
  standardLabelZh: string
  standardCode: string
  passed: boolean
  checks: GradeComplianceMetric[]
}

export interface PreestimateControlNetworkResult {
  valid: boolean
  rankDeficient: boolean
  networkKind: 'plane' | 'leveling'
  knownPointCount: number
  unknownPointCount: number
  observationCount: number
  parameterCount: number
  degreesOfFreedom: number
  unconstrainedPointIds: string[]
  diagnostics: string[]
  points: PointPreestimationResult[]
  edges: EdgePreestimationResult[]
  weakestPoint: {
    pointId: string
    mpMm?: number
    mhMm?: number
  } | null
  weakestEdge: {
    from: string
    to: string
    distanceM: number
    relativePrecisionDenominator: number
    adjacentMpMm?: number
    adjacentMhMm?: number
  } | null
  weakestAdjacentPair: {
    from: string
    to: string
    adjacentMpMm?: number
    adjacentMhMm?: number
  } | null
  gradeCompliance: GradeComplianceCheck | null
  recommendations: string[]
}

// ======================= Matrix Inversion & Rank Diagnostics =======================

interface ScaledInversionResult {
  inverse: number[][] | null
  deficientParamIndices: number[]
}

/**
 * Scale-invariant symmetric inversion via Jacobi diagonal normalization + Cholesky / pivoted Gauss-Jordan.
 * Identifies exact deficient parameter indices whenever the normal matrix N = A^T P A is singular or near-singular.
 */
function invertNormalMatrixWithDiagnostics(N: ReadonlyArray<ReadonlyArray<number>>): ScaledInversionResult {
  const n = N.length
  if (n === 0) return { inverse: [], deficientParamIndices: [] }

  const diag = new Array<number>(n)
  const zeroDiagIndices: number[] = []
  for (let i = 0; i < n; i += 1) {
    const d = N[i]![i]!
    diag[i] = d
    if (!Number.isFinite(d) || d <= 1e-14) {
      zeroDiagIndices.push(i)
    }
  }
  if (zeroDiagIndices.length > 0) {
    return { inverse: null, deficientParamIndices: zeroDiagIndices }
  }

  // Jacobi scaling: S_ij = N_ij / sqrt(N_ii * N_jj), so all diagonal entries become 1.0
  const invSqrtDiag = diag.map((d) => 1 / Math.sqrt(d))
  const scaled: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => N[i]![j]! * invSqrtDiag[i]! * invSqrtDiag[j]!)
  )

  // Fast check & solve using Cholesky LDL^T with diagonal threshold first
  const L: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  const cholDeficient: number[] = []
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = scaled[i]![j]!
      for (let k = 0; k < j; k += 1) {
        sum -= L[i]![k]! * L[j]![k]!
      }
      if (i === j) {
        if (!Number.isFinite(sum) || sum <= 1e-10) {
          cholDeficient.push(i)
          L[i]![i] = 0
        } else {
          L[i]![i] = Math.sqrt(sum)
        }
      } else {
        const ljj = L[j]![j]!
        L[i]![j] = ljj > 0 ? sum / ljj : 0
      }
    }
  }

  if (cholDeficient.length === 0) {
    // Invert lower-triangular L: L * Linv = I
    const Linv: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
    for (let i = 0; i < n; i += 1) {
      Linv[i]![i] = 1 / L[i]![i]!
      for (let j = 0; j < i; j += 1) {
        let sum = 0
        for (let k = j; k < i; k += 1) {
          sum += L[i]![k]! * Linv[k]![j]!
        }
        Linv[i]![j] = -sum / L[i]![i]!
      }
    }
    // scaled^(-1) = Linv^T * Linv, then unscale Q = D^(-1/2) * scaled^(-1) * D^(-1/2)
    const Q: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
    for (let i = 0; i < n; i += 1) {
      for (let j = i; j < n; j += 1) {
        let sum = 0
        for (let k = j; k < n; k += 1) {
          sum += Linv[k]![i]! * Linv[k]![j]!
        }
        const val = sum * invSqrtDiag[i]! * invSqrtDiag[j]!
        Q[i]![j] = val
        Q[j]![i] = val
      }
    }
    return { inverse: Q, deficientParamIndices: [] }
  }

  // Fallback pivoted Gauss-Jordan to accurately identify all deficient column indices
  const work = scaled.map((row) => [...row])
  const inv = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 1 : 0)))
  const deficient: number[] = []
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxVal = Math.abs(work[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(work[r]![col]!)
      if (v > maxVal) {
        maxVal = v
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxVal) || maxVal <= 1e-9) {
      deficient.push(col)
      continue
    }
    if (pivotRow !== col) {
      ;[work[col], work[pivotRow]] = [work[pivotRow]!, work[col]!]
      ;[inv[col], inv[pivotRow]] = [inv[pivotRow]!, inv[col]!]
    }
    const pivot = work[col]![col]!
    for (let j = 0; j < n; j += 1) {
      work[col]![j]! /= pivot
      inv[col]![j]! /= pivot
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = work[r]![col]!
      if (factor === 0) continue
      for (let j = 0; j < n; j += 1) {
        work[r]![j]! -= factor * work[col]![j]!
        inv[r]![j]! -= factor * inv[col]![j]!
      }
    }
  }
  if (deficient.length > 0) {
    return { inverse: null, deficientParamIndices: [...new Set([...cholDeficient, ...deficient])] }
  }
  const Q: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => 0.5 * (inv[i]![j]! + inv[j]![i]!) * invSqrtDiag[i]! * invSqrtDiag[j]!)
  )
  return { inverse: Q, deficientParamIndices: [] }
}

function computeErrorEllipseFromMm2(qxx: number, qxy: number, qyy: number): ErrorEllipseMm {
  const halfSum = 0.5 * (qxx + qyy)
  const halfDiff = 0.5 * (qxx - qyy)
  const rad = Math.hypot(halfDiff, qxy)
  const majorMm = Math.sqrt(Math.max(0, halfSum + rad))
  const minorMm = Math.sqrt(Math.max(0, halfSum - rad))
  let thetaRad = 0.5 * Math.atan2(2 * qxy, qxx - qyy)
  if (thetaRad < 0) thetaRad += Math.PI
  let azDeg = thetaRad * RAD_TO_DEG
  if (azDeg >= 180 - 1e-9) azDeg = 0
  return {
    majorMm: round(majorMm, 3),
    minorMm: round(minorMm, 3),
    azimuthDeg: round(azDeg, 2)
  }
}

// ======================= Control Network A-Priori Precision Engine =======================

export function preestimateControlNetwork(
  input: PreestimateControlNetworkInput
): PreestimateControlNetworkResult {
  const knownPoints = input.knownPoints ?? []
  const unknownPoints = input.unknownPoints ?? []
  const observations = input.observations ?? []

  const hasHeightObs = observations.some((o) => o.type === 'height-difference')
  const hasPlaneObs = observations.some((o) => o.type !== 'height-difference')
  const networkKind: 'plane' | 'leveling' =
    input.networkKind === 'leveling'
      ? 'leveling'
      : input.networkKind === 'plane'
        ? 'plane'
        : hasHeightObs && !hasPlaneObs
          ? 'leveling'
          : 'plane'

  if (networkKind === 'leveling') {
    return preestimateLevelingNetwork(input)
  }
  return preestimatePlaneNetwork(input)
}

function preestimateLevelingNetwork(
  input: PreestimateControlNetworkInput
): PreestimateControlNetworkResult {
  const knownPoints = input.knownPoints
  const unknownPoints = input.unknownPoints
  const observations = input.observations.filter((o) => o.type === 'height-difference')
  const gradeStd = input.heightGradeId ? HEIGHT_GRADE_STANDARDS[input.heightGradeId] : undefined
  const levelingSigma =
    input.instrumentSpec?.levelingSigmaMmPerKm ?? gradeStd?.maxAccidentalPerKmMm ?? 1.0

  const pointMap = new Map<string, PlannedControlPoint>()
  const knownSet = new Set<string>()
  for (const kp of knownPoints) {
    pointMap.set(kp.id, kp)
    knownSet.add(kp.id)
  }
  const effectiveUnknowns: PlannedControlPoint[] = []
  for (const up of unknownPoints) {
    if (knownSet.has(up.id)) continue
    pointMap.set(up.id, up)
    effectiveUnknowns.push(up)
  }

  const diagnostics: string[] = []
  const recommendations: string[] = []

  if (knownPoints.length === 0) {
    diagnostics.push('高程控制网缺少已知水准基准点，存在 1 维高程基准秩亏。')
    recommendations.push('请至少指定 1 个（规范建议不少于 2 个）已知高程基准点用于联测与检核。')
    return {
      valid: false,
      rankDeficient: true,
      networkKind: 'leveling',
      knownPointCount: 0,
      unknownPointCount: effectiveUnknowns.length,
      observationCount: observations.length,
      parameterCount: effectiveUnknowns.length,
      degreesOfFreedom: observations.length - effectiveUnknowns.length,
      unconstrainedPointIds: effectiveUnknowns.map((p) => p.id),
      diagnostics,
      points: [],
      edges: [],
      weakestPoint: null,
      weakestEdge: null,
      weakestAdjacentPair: null,
      gradeCompliance: null,
      recommendations
    }
  }

  // BFS connectivity check from known benchmarks
  const adj = new Map<string, Set<string>>()
  const ensureNode = (id: string): void => {
    if (!adj.has(id)) adj.set(id, new Set())
  }
  for (const kp of knownPoints) ensureNode(kp.id)
  for (const up of effectiveUnknowns) ensureNode(up.id)
  for (const obs of observations) {
    ensureNode(obs.from)
    ensureNode(obs.to)
    adj.get(obs.from)!.add(obs.to)
    adj.get(obs.to)!.add(obs.from)
  }

  const reachable = new Set<string>(knownSet)
  const queue = [...knownSet]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const nxt of adj.get(cur) ?? []) {
      if (!reachable.has(nxt)) {
        reachable.add(nxt)
        queue.push(nxt)
      }
    }
  }

  const disconnected = effectiveUnknowns.filter((p) => !reachable.has(p.id)).map((p) => p.id)
  if (disconnected.length > 0) {
    diagnostics.push(`水准网存在未与已知基准点连通的孤立待定点：${disconnected.join('、')}。`)
    recommendations.push(`请为待定点 ${disconnected.join('、')} 补充与已知水准点或主网连通的高差测段。`)
    return {
      valid: false,
      rankDeficient: true,
      networkKind: 'leveling',
      knownPointCount: knownPoints.length,
      unknownPointCount: effectiveUnknowns.length,
      observationCount: observations.length,
      parameterCount: effectiveUnknowns.length,
      degreesOfFreedom: observations.length - effectiveUnknowns.length,
      unconstrainedPointIds: disconnected,
      diagnostics,
      points: [],
      edges: [],
      weakestPoint: null,
      weakestEdge: null,
      weakestAdjacentPair: null,
      gradeCompliance: null,
      recommendations
    }
  }

  const u = effectiveUnknowns.length
  const ptIdx = new Map(effectiveUnknowns.map((p, idx) => [p.id, idx]))
  const N: number[][] = Array.from({ length: u }, () => new Array<number>(u).fill(0))

  const edgeLengths = new Map<string, { from: string; to: string; lengthKm: number }>()
  for (const obs of observations) {
    const pFrom = pointMap.get(obs.from)
    const pTo = pointMap.get(obs.to)
    let lenKm = obs.lengthKm
    if (lenKm === undefined) {
      if (
        pFrom?.x !== undefined &&
        pFrom?.y !== undefined &&
        pTo?.x !== undefined &&
        pTo?.y !== undefined
      ) {
        lenKm = Math.max(0.01, Math.hypot(pTo.x - pFrom.x, pTo.y - pFrom.y) / 1_000)
      } else {
        lenKm = 1.0
      }
    }
    const rounds = Math.max(1, obs.rounds ?? 1)
    const sigmaMm =
      obs.sigmaOverride !== undefined && obs.sigmaOverride > 0
        ? obs.sigmaOverride / Math.sqrt(rounds)
        : (levelingSigma * Math.sqrt(Math.max(1e-4, lenKm))) / Math.sqrt(rounds)
    const weight = 1 / (sigmaMm * sigmaMm)

    const iFrom = ptIdx.get(obs.from)
    const iTo = ptIdx.get(obs.to)
    if (iFrom !== undefined) N[iFrom]![iFrom]! += weight
    if (iTo !== undefined) N[iTo]![iTo]! += weight
    if (iFrom !== undefined && iTo !== undefined) {
      N[iFrom]![iTo]! -= weight
      N[iTo]![iFrom]! -= weight
    }

    const pairKey = obs.from < obs.to ? `${obs.from}::${obs.to}` : `${obs.to}::${obs.from}`
    if (!edgeLengths.has(pairKey)) {
      edgeLengths.set(pairKey, { from: obs.from, to: obs.to, lengthKm: lenKm })
    }
  }

  const invRes = invertNormalMatrixWithDiagnostics(N)
  if (!invRes.inverse) {
    const unconstrained = invRes.deficientParamIndices
      .map((idx) => effectiveUnknowns[idx]?.id)
      .filter((id): id is string => Boolean(id))
    diagnostics.push(`水准法方程 N = A^T P A 奇异，无法求逆。受影响待定点：${unconstrained.join('、') || '未知'}。`)
    recommendations.push('请检查高差测段连通性及已知基准点约束。')
    return {
      valid: false,
      rankDeficient: true,
      networkKind: 'leveling',
      knownPointCount: knownPoints.length,
      unknownPointCount: u,
      observationCount: observations.length,
      parameterCount: u,
      degreesOfFreedom: observations.length - u,
      unconstrainedPointIds: unconstrained,
      diagnostics,
      points: [],
      edges: [],
      weakestPoint: null,
      weakestEdge: null,
      weakestAdjacentPair: null,
      gradeCompliance: null,
      recommendations
    }
  }

  const Q = invRes.inverse
  const points: PointPreestimationResult[] = effectiveUnknowns.map((up, idx) => ({
    pointId: up.id,
    ...(up.x !== undefined ? { x: up.x } : {}),
    ...(up.y !== undefined ? { y: up.y } : {}),
    ...(up.height !== undefined ? { height: up.height } : {}),
    mhMm: round(Math.sqrt(Math.max(0, Q[idx]![idx]!)), 3)
  }))

  const edges: EdgePreestimationResult[] = []
  for (const edge of edgeLengths.values()) {
    const iA = ptIdx.get(edge.from)
    const iB = ptIdx.get(edge.to)
    if (iA === undefined && iB === undefined) continue
    const qAA = iA !== undefined ? Q[iA]![iA]! : 0
    const qBB = iB !== undefined ? Q[iB]![iB]! : 0
    const qAB = iA !== undefined && iB !== undefined ? Q[iA]![iB]! : 0
    const varDh = Math.max(0, qAA + qBB - 2 * qAB)
    const adjMh = Math.sqrt(varDh)
    const distM = edge.lengthKm * 1_000
    edges.push({
      from: edge.from,
      to: edge.to,
      distanceM: round(distM, 2),
      lengthKm: round(edge.lengthKm, 4),
      adjacentMhMm: round(adjMh, 3),
      relativePrecisionDenominator: adjMh > 1e-9 ? Math.round((distM * 1_000) / adjMh) : 999_999_999
    })
  }

  const weakestPt = points.reduce<PointPreestimationResult | null>(
    (best, cur) => (!best || (cur.mhMm ?? 0) > (best.mhMm ?? 0) ? cur : best),
    null
  )
  const weakestAdjacent = edges.reduce<EdgePreestimationResult | null>(
    (best, cur) => (!best || (cur.adjacentMhMm ?? 0) > (best.adjacentMhMm ?? 0) ? cur : best),
    null
  )

  let gradeCompliance: GradeComplianceCheck | null = null
  if (gradeStd) {
    const checks: GradeComplianceMetric[] = []
    if (weakestPt?.mhMm !== undefined) {
      checks.push({
        metric: '最弱点高程中误差 M_H',
        actual: weakestPt.mhMm,
        limit: gradeStd.maxPointElevationErrorMm,
        unit: 'mm',
        passed: weakestPt.mhMm <= gradeStd.maxPointElevationErrorMm
      })
    }
    checks.push({
      metric: '先验每千米高差中误差 M_Δ',
      actual: round(levelingSigma, 3),
      limit: gradeStd.maxFullPerKmMm,
      unit: 'mm/√km',
      passed: levelingSigma <= gradeStd.maxFullPerKmMm
    })
    const passed = checks.every((c) => c.passed)
    gradeCompliance = {
      standardId: gradeStd.id,
      standardLabelZh: gradeStd.labelZh,
      standardCode: gradeStd.standardCode,
      passed,
      checks
    }
    if (!passed && weakestPt?.mhMm !== undefined && weakestPt.mhMm > gradeStd.maxPointElevationErrorMm) {
      const ratio = weakestPt.mhMm / gradeStd.maxPointElevationErrorMm
      const reqRounds = Math.ceil(ratio * ratio)
      recommendations.push(
        `最弱点 ${weakestPt.pointId} 预计高程中误差 ${weakestPt.mhMm.toFixed(2)} mm 超过 ${gradeStd.standardCode} 限值 ${gradeStd.maxPointElevationErrorMm} mm；建议加密闭合环、增设中间水准基点，或升级至 DiNi03（0.3 mm/km）并增加往返测次（约 ${reqRounds} 组往返）。`
      )
    } else if (passed) {
      recommendations.push(
        `布网先验精度满足 ${gradeStd.standardCode}（${gradeStd.labelZh}）限差要求，最弱点 ${weakestPt?.pointId ?? '—'} 预计高程中误差 ${weakestPt?.mhMm?.toFixed(2) ?? '0'} mm。`
      )
    }
  }

  if (knownPoints.length === 1) {
    recommendations.push('当前仅联测 1 个已知水准基点，无法检核起算点自身稳定性；规范要求至少联测 2 个（CPIII 至少 3 个）已知水准基准点。')
  }
  if (observations.length <= u) {
    recommendations.push('当前水准网多余观测数 r ≤ 0（无闭合环或附合检核），建议增设闭合或附合路线形成检核条件。')
  }

  return {
    valid: true,
    rankDeficient: false,
    networkKind: 'leveling',
    knownPointCount: knownPoints.length,
    unknownPointCount: u,
    observationCount: observations.length,
    parameterCount: u,
    degreesOfFreedom: observations.length - u,
    unconstrainedPointIds: [],
    diagnostics,
    points,
    edges,
    weakestPoint: weakestPt ? { pointId: weakestPt.pointId, mhMm: weakestPt.mhMm } : null,
    weakestEdge: weakestAdjacent
      ? {
          from: weakestAdjacent.from,
          to: weakestAdjacent.to,
          distanceM: weakestAdjacent.distanceM ?? 0,
          relativePrecisionDenominator: weakestAdjacent.relativePrecisionDenominator ?? 0,
          adjacentMhMm: weakestAdjacent.adjacentMhMm
        }
      : null,
    weakestAdjacentPair: weakestAdjacent
      ? {
          from: weakestAdjacent.from,
          to: weakestAdjacent.to,
          adjacentMhMm: weakestAdjacent.adjacentMhMm
        }
      : null,
    gradeCompliance,
    recommendations
  }
}

function preestimatePlaneNetwork(
  input: PreestimateControlNetworkInput
): PreestimateControlNetworkResult {
  const knownPoints = input.knownPoints
  const unknownPoints = input.unknownPoints
  const observations = input.observations.filter((o) => o.type !== 'height-difference')
  const gradeStd = input.planeGradeId ? PLANE_GRADE_STANDARDS[input.planeGradeId] : undefined

  const angleSigma = input.instrumentSpec?.angleSigmaArcsec ?? gradeStd?.directionSigmaArcSec ?? 1.0
  const directionSigma = input.instrumentSpec?.directionSigmaArcsec ?? angleSigma
  const distConstMm = input.instrumentSpec?.distanceConstMm ?? gradeStd?.distanceFixedMm ?? 1.0
  const distPpm = input.instrumentSpec?.distancePpm ?? gradeStd?.distancePpm ?? 1.5
  const gyroSigma = input.instrumentSpec?.azimuthGyroSigmaArcsec ?? angleSigma

  const pointMap = new Map<string, { x: number; y: number }>()
  const knownSet = new Set<string>()
  const diagnostics: string[] = []
  const recommendations: string[] = []

  for (const kp of knownPoints) {
    if (kp.x === undefined || kp.y === undefined || !Number.isFinite(kp.x) || !Number.isFinite(kp.y)) {
      diagnostics.push(`已知控制点 ${kp.id} 缺少有效平面坐标 (x, y)。`)
      continue
    }
    pointMap.set(kp.id, { x: kp.x, y: kp.y })
    knownSet.add(kp.id)
  }

  const effectiveUnknowns: Array<{ id: string; x: number; y: number }> = []
  for (const up of unknownPoints) {
    if (knownSet.has(up.id)) continue
    if (up.x === undefined || up.y === undefined || !Number.isFinite(up.x) || !Number.isFinite(up.y)) {
      diagnostics.push(`待定点 ${up.id} 缺少概略平面坐标 (x, y)，无法构建设计矩阵。`)
      continue
    }
    pointMap.set(up.id, { x: up.x, y: up.y })
    effectiveUnknowns.push({ id: up.id, x: up.x, y: up.y })
  }

  if (knownSet.size === 0) {
    diagnostics.push('平面控制网缺少已知起算点（至少需要 2 个已知点，或 1 个已知点 + 1 条方位角边），存在平面基准秩亏。')
    recommendations.push('请至少配置 2 个分布合理的已知控制点，或在单已知点基础上增加已知方位角/陀螺定向边。')
    return {
      valid: false,
      rankDeficient: true,
      networkKind: 'plane',
      knownPointCount: 0,
      unknownPointCount: effectiveUnknowns.length,
      observationCount: observations.length,
      parameterCount: effectiveUnknowns.length * 2,
      degreesOfFreedom: observations.length - effectiveUnknowns.length * 2,
      unconstrainedPointIds: effectiveUnknowns.map((p) => p.id),
      diagnostics,
      points: [],
      edges: [],
      weakestPoint: null,
      weakestEdge: null,
      weakestAdjacentPair: null,
      gradeCompliance: null,
      recommendations
    }
  }

  // Determine direction stations (stations with >= 1 direction observation)
  const dirStationCounts = new Map<string, number>()
  for (const obs of observations) {
    if (obs.type === 'direction') {
      dirStationCounts.set(obs.from, (dirStationCounts.get(obs.from) ?? 0) + 1)
    }
  }
  const directionStations = [...dirStationCounts.keys()]
  for (const [st, cnt] of dirStationCounts) {
    if (cnt < 2) {
      diagnostics.push(`测站 ${st} 仅规划了 ${cnt} 条方向观测，无法消去测站定向角未知数 ω，建议至少观测 2 个方向。`)
    }
  }

  const ptIdx = new Map(effectiveUnknowns.map((p, idx) => [p.id, 2 * idx]))
  const oriIdx = new Map(directionStations.map((st, idx) => [st, 2 * effectiveUnknowns.length + idx]))
  const paramCount = 2 * effectiveUnknowns.length + directionStations.length

  const N: number[][] = Array.from({ length: paramCount }, () => new Array<number>(paramCount).fill(0))
  const edgePairs = new Map<string, { from: string; to: string; distM: number }>()

  const registerEdge = (a: string, b: string): void => {
    if (a === b) return
    const pA = pointMap.get(a)
    const pB = pointMap.get(b)
    if (!pA || !pB) return
    const key = a < b ? `${a}::${b}` : `${b}::${a}`
    if (!edgePairs.has(key)) {
      edgePairs.set(key, { from: a, to: b, distM: Math.hypot(pB.x - pA.x, pB.y - pA.y) })
    }
  }

  let validObsCount = 0
  for (const obs of observations) {
    const rowEntries = new Map<number, number>()
    const addCoeff = (col: number, val: number): void => {
      if (Math.abs(val) < 1e-18) return
      rowEntries.set(col, (rowEntries.get(col) ?? 0) + val)
    }
    const addPtCoeff = (id: string, cx: number, cy: number): void => {
      const base = ptIdx.get(id)
      if (base !== undefined) {
        addCoeff(base, cx)
        addCoeff(base + 1, cy)
      }
    }

    const rounds = Math.max(1, obs.rounds ?? 1)
    let sigma = 1

    if (obs.type === 'distance') {
      const pS = pointMap.get(obs.from)
      const pT = pointMap.get(obs.to)
      if (!pS || !pT) {
        diagnostics.push(`边长观测 ${obs.from}-${obs.to} 引用了未定义点位，已跳过。`)
        continue
      }
      const dx = pT.x - pS.x
      const dy = pT.y - pS.y
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-6) {
        diagnostics.push(`边长观测 ${obs.from}-${obs.to} 两端点重合，已跳过。`)
        continue
      }
      // dS(mm) = -cosα dX_S(mm) - sinα dY_S(mm) + cosα dX_T(mm) + sinα dY_T(mm)
      const cosA = dx / dist
      const sinA = dy / dist
      addPtCoeff(obs.from, -cosA, -sinA)
      addPtCoeff(obs.to, cosA, sinA)
      const singleSigma = Math.hypot(distConstMm, (distPpm * dist) / 1_000)
      sigma = (obs.sigmaOverride !== undefined && obs.sigmaOverride > 0 ? obs.sigmaOverride : singleSigma) / Math.sqrt(rounds)
      registerEdge(obs.from, obs.to)
    } else if (obs.type === 'direction' || obs.type === 'azimuth') {
      const pS = pointMap.get(obs.from)
      const pT = pointMap.get(obs.to)
      if (!pS || !pT) {
        diagnostics.push(`${obs.type === 'azimuth' ? '方位角' : '方向'}观测 ${obs.from}-${obs.to} 引用了未定义点位，已跳过。`)
        continue
      }
      const dx = pT.x - pS.x
      const dy = pT.y - pS.y
      const r2 = dx * dx + dy * dy
      if (r2 < 1e-12) {
        diagnostics.push(`观测 ${obs.from}-${obs.to} 两端点重合，已跳过。`)
        continue
      }
      // dα(″) w.r.t. mm coordinates: a_x = -ρ * ΔY / (1000 * S²), a_y = +ρ * ΔX / (1000 * S²)
      const axT = (-dy / r2) * (RHO_ARCSEC / 1_000)
      const ayT = (dx / r2) * (RHO_ARCSEC / 1_000)
      addPtCoeff(obs.from, -axT, -ayT)
      addPtCoeff(obs.to, axT, ayT)
      if (obs.type === 'direction') {
        const oCol = oriIdx.get(obs.from)
        if (oCol !== undefined) addCoeff(oCol, -1)
        sigma = (obs.sigmaOverride !== undefined && obs.sigmaOverride > 0 ? obs.sigmaOverride : directionSigma) / Math.sqrt(rounds)
      } else {
        sigma = (obs.sigmaOverride !== undefined && obs.sigmaOverride > 0 ? obs.sigmaOverride : gyroSigma) / Math.sqrt(rounds)
      }
      registerEdge(obs.from, obs.to)
    } else if (obs.type === 'angle') {
      const backId = obs.backsight ?? obs.to
      const foreId = obs.target ?? (obs.backsight ? obs.to : undefined)
      if (!foreId) {
        diagnostics.push(`水平角观测（测站 ${obs.from}）缺少前视目标 target，已跳过。`)
        continue
      }
      const pS = pointMap.get(obs.from)
      const pB = pointMap.get(backId)
      const pF = pointMap.get(foreId)
      if (!pS || !pB || !pF) {
        diagnostics.push(`水平角观测 ${backId}-${obs.from}-${foreId} 引用了未定义点位，已跳过。`)
        continue
      }
      const dxB = pB.x - pS.x
      const dyB = pB.y - pS.y
      const r2B = dxB * dxB + dyB * dyB
      const dxF = pF.x - pS.x
      const dyF = pF.y - pS.y
      const r2F = dxF * dxF + dyF * dyF
      if (r2B < 1e-12 || r2F < 1e-12) {
        diagnostics.push(`水平角观测 ${backId}-${obs.from}-${foreId} 视线长度为零，已跳过。`)
        continue
      }
      const axB = (-dyB / r2B) * (RHO_ARCSEC / 1_000)
      const ayB = (dxB / r2B) * (RHO_ARCSEC / 1_000)
      const axF = (-dyF / r2F) * (RHO_ARCSEC / 1_000)
      const ayF = (dxF / r2F) * (RHO_ARCSEC / 1_000)
      addPtCoeff(foreId, axF, ayF)
      addPtCoeff(backId, -axB, -ayB)
      addPtCoeff(obs.from, -(axF - axB), -(ayF - ayB))
      sigma = (obs.sigmaOverride !== undefined && obs.sigmaOverride > 0 ? obs.sigmaOverride : angleSigma) / Math.sqrt(rounds)
      registerEdge(obs.from, backId)
      registerEdge(obs.from, foreId)
    }

    const weight = 1 / (sigma * sigma)
    const entries = [...rowEntries.entries()]
    for (const [ci, vi] of entries) {
      const wvi = vi * weight
      for (const [cj, vj] of entries) {
        N[ci]![cj]! += wvi * vj
      }
    }
    validObsCount += 1
  }

  const invRes = invertNormalMatrixWithDiagnostics(N)
  if (!invRes.inverse) {
    const unconstrainedSet = new Set<string>()
    for (const col of invRes.deficientParamIndices) {
      if (col < 2 * effectiveUnknowns.length) {
        const pt = effectiveUnknowns[Math.floor(col / 2)]
        if (pt) unconstrainedSet.add(pt.id)
      } else {
        const st = directionStations[col - 2 * effectiveUnknowns.length]
        if (st) unconstrainedSet.add(st)
      }
    }
    const unconstrainedPointIds = [...unconstrainedSet]
    diagnostics.push(
      `平面网法方程 N = A^T P A 秩亏（几何图形约束不足），无约束/奇异点位：${unconstrainedPointIds.join('、') || '整体基准旋转或尺度缺失'}。`
    )
    if (knownSet.size === 1 && !observations.some((o) => o.type === 'azimuth')) {
      recommendations.push('当前仅 1 个已知控制点且无方位角观测，网形缺少旋转基准；请增加第 2 个已知点或加入陀螺方位角边。')
    } else {
      recommendations.push(
        `请为未充分约束点位（${unconstrainedPointIds.join('、') || '待定点'}）补充交会方向、角度或边长联测，确保每点具备 ≥2 个独立几何约束且不共线/不在危险圆上。`
      )
    }
    return {
      valid: false,
      rankDeficient: true,
      networkKind: 'plane',
      knownPointCount: knownSet.size,
      unknownPointCount: effectiveUnknowns.length,
      observationCount: validObsCount,
      parameterCount: paramCount,
      degreesOfFreedom: validObsCount - paramCount,
      unconstrainedPointIds,
      diagnostics,
      points: [],
      edges: [],
      weakestPoint: null,
      weakestEdge: null,
      weakestAdjacentPair: null,
      gradeCompliance: null,
      recommendations
    }
  }

  const Q = invRes.inverse
  const points: PointPreestimationResult[] = effectiveUnknowns.map((up, idx) => {
    const b = 2 * idx
    const qxx = Math.max(0, Q[b]![b]!)
    const qyy = Math.max(0, Q[b + 1]![b + 1]!)
    const qxy = Q[b]![b + 1]!
    const mxMm = Math.sqrt(qxx)
    const myMm = Math.sqrt(qyy)
    const mpMm = Math.hypot(mxMm, myMm)
    return {
      pointId: up.id,
      x: up.x,
      y: up.y,
      mxMm: round(mxMm, 3),
      myMm: round(myMm, 3),
      mpMm: round(mpMm, 3),
      errorEllipse: computeErrorEllipseFromMm2(qxx, qxy, qyy)
    }
  })

  const getCovBlock = (idA: string, idB: string): [number, number, number, number] => {
    const iA = ptIdx.get(idA)
    const iB = ptIdx.get(idB)
    if (iA === undefined || iB === undefined) return [0, 0, 0, 0]
    return [Q[iA]![iB]!, Q[iA]![iB + 1]!, Q[iA + 1]![iB]!, Q[iA + 1]![iB + 1]!]
  }

  const edges: EdgePreestimationResult[] = []
  for (const edge of edgePairs.values()) {
    const iA = ptIdx.get(edge.from)
    const iB = ptIdx.get(edge.to)
    if (iA === undefined && iB === undefined) continue
    const pA = pointMap.get(edge.from)!
    const pB = pointMap.get(edge.to)!
    const dx = pB.x - pA.x
    const dy = pB.y - pA.y
    const distM = Math.hypot(dx, dy)
    if (distM < 1e-6) continue
    const cosA = dx / distM
    const sinA = dy / distM

    const [a00, a01, , a11] = getCovBlock(edge.from, edge.from)
    const [b00, b01, , b11] = getCovBlock(edge.to, edge.to)
    const [ab00, ab01, ab10, ab11] = getCovBlock(edge.from, edge.to)

    // Q_delta = Q_A + Q_B - Q_AB - Q_BA
    const qdx = Math.max(0, a00 + b00 - 2 * ab00)
    const qdy = Math.max(0, a11 + b11 - 2 * ab11)
    const qdxy = a01 + b01 - ab01 - ab10

    const mdxMm = Math.sqrt(qdx)
    const mdyMm = Math.sqrt(qdy)
    const adjacentMpMm = Math.hypot(mdxMm, mdyMm)

    // Along-edge distance error variance: u^T Q_delta u, u = (cosA, sinA)
    const varS = Math.max(0, cosA * cosA * qdx + 2 * cosA * sinA * qdxy + sinA * sinA * qdy)
    const msMm = Math.sqrt(varS)
    const relDenom = msMm > 1e-9 ? Math.round((distM * 1_000) / msMm) : 999_999_999

    // Transverse error variance: v^T Q_delta v, v = (-sinA, cosA)
    const varT = Math.max(0, sinA * sinA * qdx - 2 * cosA * sinA * qdxy + cosA * cosA * qdy)
    const mAzimuthArcsec = (Math.sqrt(varT) / (distM * 1_000)) * RHO_ARCSEC

    edges.push({
      from: edge.from,
      to: edge.to,
      distanceM: round(distM, 3),
      mdxMm: round(mdxMm, 3),
      mdyMm: round(mdyMm, 3),
      adjacentMpMm: round(adjacentMpMm, 3),
      msMm: round(msMm, 3),
      relativePrecisionDenominator: relDenom,
      mAzimuthArcsec: round(mAzimuthArcsec, 2)
    })
  }

  const weakestPt = points.reduce<PointPreestimationResult | null>(
    (best, cur) => (!best || (cur.mpMm ?? 0) > (best.mpMm ?? 0) ? cur : best),
    null
  )
  const weakestRelEdge = edges.reduce<EdgePreestimationResult | null>(
    (best, cur) =>
      !best || (cur.relativePrecisionDenominator ?? Infinity) < (best.relativePrecisionDenominator ?? Infinity)
        ? cur
        : best,
    null
  )
  const weakestAdjPair = edges.reduce<EdgePreestimationResult | null>(
    (best, cur) => (!best || (cur.adjacentMpMm ?? 0) > (best.adjacentMpMm ?? 0) ? cur : best),
    null
  )

  let gradeCompliance: GradeComplianceCheck | null = null
  if (gradeStd) {
    const checks: GradeComplianceMetric[] = []
    if (weakestPt?.mpMm !== undefined) {
      checks.push({
        metric: '最弱点位中误差 Mp',
        actual: weakestPt.mpMm,
        limit: gradeStd.maxPointErrorMm,
        unit: 'mm',
        passed: weakestPt.mpMm <= gradeStd.maxPointErrorMm
      })
    }
    if (weakestAdjPair?.adjacentMpMm !== undefined) {
      checks.push({
        metric: '最弱相邻点相对点位中误差 M_ΔP',
        actual: weakestAdjPair.adjacentMpMm,
        limit: gradeStd.maxAdjacentRelativeErrorMm,
        unit: 'mm',
        passed: weakestAdjPair.adjacentMpMm <= gradeStd.maxAdjacentRelativeErrorMm
      })
    }
    const isCpiiiGrade = gradeStd.id === 'cpiii-05sec' || gradeStd.id === 'cpiii-1sec'
    const relPrecisionPool = isCpiiiGrade
      ? edges.filter((e) => (e.distanceM ?? 0) >= 100)
      : edges
    const weakestRelForGrade = relPrecisionPool.reduce<EdgePreestimationResult | null>(
      (best, cur) =>
        !best || (cur.relativePrecisionDenominator ?? Infinity) < (best.relativePrecisionDenominator ?? Infinity)
          ? cur
          : best,
      null
    )
    if (weakestRelForGrade?.relativePrecisionDenominator !== undefined) {
      checks.push({
        metric: isCpiiiGrade ? '长边（≥100m）相对中误差分母 T (1:T)' : '最弱边相对中误差分母 T (1:T)',
        actual: weakestRelForGrade.relativePrecisionDenominator,
        limit: gradeStd.minEdgeRelativePrecisionDenom,
        unit: '1:T',
        passed: weakestRelForGrade.relativePrecisionDenominator >= gradeStd.minEdgeRelativePrecisionDenom
      })
    }

    const passed = checks.every((c) => c.passed)
    gradeCompliance = {
      standardId: gradeStd.id,
      standardLabelZh: gradeStd.labelZh,
      standardCode: gradeStd.standardCode,
      passed,
      checks
    }

    if (!passed) {
      const failedMp = weakestPt?.mpMm !== undefined && weakestPt.mpMm > gradeStd.maxPointErrorMm
      const failedAdj =
        weakestAdjPair?.adjacentMpMm !== undefined &&
        weakestAdjPair.adjacentMpMm > gradeStd.maxAdjacentRelativeErrorMm
      const failedEdge =
        weakestRelEdge?.relativePrecisionDenominator !== undefined &&
        weakestRelEdge.relativePrecisionDenominator < gradeStd.minEdgeRelativePrecisionDenom

      if (failedMp && weakestPt?.mpMm) {
        const reqFactor = Math.ceil((weakestPt.mpMm / gradeStd.maxPointErrorMm) ** 2)
        recommendations.push(
          `最弱点 ${weakestPt.pointId} 预计点位中误差 Mp = ${weakestPt.mpMm.toFixed(2)} mm > 限值 ${gradeStd.maxPointErrorMm} mm；建议将测回数提高约 ${reqFactor} 倍，或在 ${weakestPt.pointId} 附近增设联络边/已知控制点。`
        )
      }
      if (failedAdj && weakestAdjPair?.adjacentMpMm) {
        recommendations.push(
          `相邻点对 ${weakestAdjPair.from}-${weakestAdjPair.to} 相对点位中误差 ${weakestAdjPair.adjacentMpMm.toFixed(2)} mm > 限值 ${gradeStd.maxAdjacentRelativeErrorMm} mm；建议升级至 0.5″/1″ 级全站仪（如 TM60/TS60）并增加对角联测边。`
        )
      }
      if (failedEdge && weakestRelEdge?.relativePrecisionDenominator) {
        recommendations.push(
          `最弱边 ${weakestRelEdge.from}-${weakestRelEdge.to} 相对中误差 1:${weakestRelEdge.relativePrecisionDenominator.toLocaleString()} 未达 1:${gradeStd.minEdgeRelativePrecisionDenom.toLocaleString()} 要求；建议采用 1mm+1ppm 测距仪往返多测回观测并优化短边几何。`
        )
      }
    } else {
      recommendations.push(
        `布网方案先验精度全面满足 ${gradeStd.standardCode}（${gradeStd.labelZh}）限差要求（最弱点 ${weakestPt?.pointId ?? '—'} Mp = ${weakestPt?.mpMm?.toFixed(2) ?? '0'} mm，最弱边 1:${weakestRelEdge?.relativePrecisionDenominator?.toLocaleString() ?? '—'}）。`
      )
    }
  }

  if (validObsCount <= paramCount) {
    recommendations.push('多余观测数 r ≤ 0，缺乏平差检核与粗差发现能力，建议增设闭合条件边或多余方向观测。')
  }

  return {
    valid: true,
    rankDeficient: false,
    networkKind: 'plane',
    knownPointCount: knownSet.size,
    unknownPointCount: effectiveUnknowns.length,
    observationCount: validObsCount,
    parameterCount: paramCount,
    degreesOfFreedom: validObsCount - paramCount,
    unconstrainedPointIds: [],
    diagnostics,
    points,
    edges,
    weakestPoint: weakestPt ? { pointId: weakestPt.pointId, mpMm: weakestPt.mpMm } : null,
    weakestEdge: weakestRelEdge
      ? {
          from: weakestRelEdge.from,
          to: weakestRelEdge.to,
          distanceM: weakestRelEdge.distanceM ?? 0,
          relativePrecisionDenominator: weakestRelEdge.relativePrecisionDenominator ?? 0,
          adjacentMpMm: weakestRelEdge.adjacentMpMm
        }
      : null,
    weakestAdjacentPair: weakestAdjPair
      ? {
          from: weakestAdjPair.from,
          to: weakestAdjPair.to,
          adjacentMpMm: weakestAdjPair.adjacentMpMm
        }
      : null,
    gradeCompliance,
    recommendations
  }
}

// ======================= Tunnel Breakthrough Error Budget Engine =======================

export type ShaftTransferMethod =
  | 'two-shaft'
  | 'weisbach-triangle'
  | 'gyro-theodolite'
  | 'portal-direct'

export interface TunnelBreakthroughLegInput {
  lengthM: number
  /** Angle between leg and tunnel breakthrough axis in degrees (0 = parallel to breakthrough axis). */
  angleToBreakthroughAxisDeg?: number
}

export interface TunnelBreakthroughInput {
  tunnelLengthM: number
  /** 'single-heading' (one heading length L) or 'two-heading' (two symmetric headings meeting at midpoint, each L/2). */
  headingMode?: 'single-heading' | 'two-heading'
  /** Optional category preset for default lateral limit ('metro' -> 50 mm, 'long-rail' -> 100 mm). */
  tunnelCategory?: 'metro' | 'long-rail'
  /** Lateral breakthrough standard error limit (mm). Default 50 (metro) or 100 (long-rail). */
  breakthroughLimitLateralMm?: number
  /** Vertical breakthrough standard error limit (mm). Default 25 mm. */
  breakthroughLimitVerticalMm?: number
  /** Surface control network contribution to lateral breakthrough error (mm). Default 15 mm. */
  surfaceControlLateralMm?: number
  shaftTransferMethod?: ShaftTransferMethod
  /** Shaft orientation azimuth error (″). Defaults by method (portal: 0, two-shaft: 5, gyro: 8, weisbach: 12). */
  shaftAzimuthErrorArcsec?: number
  /** Shaft plumbing/centering transfer error (mm). Default 0 for portal-direct, 2.0 for vertical shafts. */
  shaftCenteringErrorMm?: number
  /** Intermediate gyro azimuth edge accuracy (″). Default 5.0″. */
  gyroAzimuthErrorArcsec?: number
  /** Explicit leg lengths (m) or leg objects with angle to breakthrough axis. */
  traverseLegs?: readonly (number | TunnelBreakthroughLegInput)[]
  /** Uniform leg count when traverseLegs is not supplied. */
  legCount?: number
  /** Uniform leg length (m) when traverseLegs is not supplied. */
  legLengthM?: number
  /** Optional horizontal curve radius (m) to estimate curved-tunnel lateral distance error when leg angles are not explicit. */
  curveRadiusM?: number
  /** Underground traverse angle error m_β (″). Default 2.5″. */
  angleErrorArcsec?: number
  /** Underground EDM constant error a (mm). Default 2.0 mm. */
  distanceConstMm?: number
  /** Underground EDM proportional error b (ppm). Default 2.0 ppm. */
  distancePpm?: number
  /** Number of intermediate gyro azimuth edges dividing the underground traverse into (gyroEdgeCount + 1) equal sub-sections. */
  gyroEdgeCount?: number
  /** Vertical breakthrough: surface leveling error contribution (mm). Default 10 mm. */
  surfaceLevelMm?: number
  /** Vertical breakthrough: shaft depth transfer error (mm). Default 0 for portal-direct, 4.0 mm for shaft methods. */
  shaftDepthTransferMm?: number
  /** Underground leveling standard error per km (mm/√km). Default 2.0 mm/√km. */
  undergroundLevelSigmaMmPerKm?: number
  /** Underground leveling total route length (km). Defaults to tunnelLengthM / 1000. */
  undergroundLevelLengthKm?: number
}

export interface GyroWhatIfScenario {
  gyroEdgeCount: number
  sectionCount: number
  m_q_surface: number
  m_q_shaft: number
  m_q_underground_angle: number
  m_q_underground_dist: number
  m_q_total: number
  predictedLimitErrorLateralMm: number
  lateralPassed: boolean
}

export interface TunnelBreakthroughResult {
  tunnelLengthM: number
  headingMode: 'single-heading' | 'two-heading'
  shaftTransferMethod: ShaftTransferMethod
  legCount: number
  gyroEdgeCount: number
  m_q_surface: number
  m_q_shaft: number
  m_q_underground_angle: number
  m_q_underground_dist: number
  m_q_total: number
  m_l_underground_dist: number
  /** 2σ lateral limit error (2 × m_q_total, mm) per GB/T 50308 / TB 10601. */
  predictedLimitErrorLateralMm: number
  breakthroughLimitLateralMm: number
  lateralPassed: boolean
  m_h_surface: number
  m_h_shaft: number
  m_h_underground: number
  m_h_total: number
  /** 2σ vertical limit error (2 × m_h_total, mm). */
  predictedLimitErrorVerticalMm: number
  breakthroughLimitVerticalMm: number
  verticalPassed: boolean
  overallPassed: boolean
  whatIfGyroTable: GyroWhatIfScenario[]
  recommendedMinGyroEdges: number | null
  recommendations: string[]
}

const DEFAULT_SHAFT_AZIMUTH_ARCSEC: Record<ShaftTransferMethod, number> = {
  'portal-direct': 0,
  'two-shaft': 5.0,
  'gyro-theodolite': 8.0,
  'weisbach-triangle': 12.0
}

function buildHeadingLegs(
  totalLengthM: number,
  explicitLegs: readonly (number | TunnelBreakthroughLegInput)[] | undefined,
  legCountInput: number | undefined,
  legLengthMInput: number | undefined,
  curveRadiusM: number | undefined
): Array<{ lengthM: number; angleDeg: number }> {
  let rawLegs: Array<{ lengthM: number; angleDeg?: number }>
  if (explicitLegs && explicitLegs.length > 0) {
    rawLegs = explicitLegs.map((item) =>
      typeof item === 'number'
        ? { lengthM: Math.max(1, item) }
        : { lengthM: Math.max(1, item.lengthM), angleDeg: item.angleToBreakthroughAxisDeg }
    )
  } else {
    let count: number
    let len: number
    if (legCountInput !== undefined && legCountInput >= 1) {
      count = Math.round(legCountInput)
      len = legLengthMInput !== undefined && legLengthMInput > 0 ? legLengthMInput : totalLengthM / count
    } else if (legLengthMInput !== undefined && legLengthMInput > 0) {
      count = Math.max(1, Math.round(totalLengthM / legLengthMInput))
      len = totalLengthM / count
    } else {
      count = Math.max(1, Math.round(totalLengthM / 150))
      len = totalLengthM / count
    }
    rawLegs = Array.from({ length: count }, () => ({ lengthM: len }))
  }

  const totalArc = rawLegs.reduce((s, l) => s + l.lengthM, 0)
  const hasCurve = curveRadiusM !== undefined && curveRadiusM > 1
  const totalDeflectionRad = hasCurve ? totalArc / curveRadiusM : 0
  let cumulativeArc = 0

  return rawLegs.map((leg) => {
    let angleDeg = leg.angleDeg ?? 0
    if (leg.angleDeg === undefined && hasCurve) {
      const midArc = cumulativeArc + 0.5 * leg.lengthM
      // Angle relative to chord connecting start and breakthrough face: centered in [-Δ/2, +Δ/2]
      const angleRad = -0.5 * totalDeflectionRad + midArc / curveRadiusM!
      angleDeg = angleRad * RAD_TO_DEG
    }
    cumulativeArc += leg.lengthM
    return { lengthM: leg.lengthM, angleDeg }
  })
}

function evaluateLateralBudgetForGyroCount(params: {
  legs: ReadonlyArray<{ lengthM: number; angleDeg: number }>
  headingMode: 'single-heading' | 'two-heading'
  surfaceControlLateralMm: number
  shaftAzimuthErrorArcsec: number
  shaftCenteringErrorMm: number
  gyroAzimuthErrorArcsec: number
  angleErrorArcsec: number
  distanceConstMm: number
  distancePpm: number
  gyroEdgeCount: number
  breakthroughLimitLateralMm: number
}): GyroWhatIfScenario & { m_l_underground_dist: number } {
  const {
    legs,
    headingMode,
    surfaceControlLateralMm,
    shaftAzimuthErrorArcsec,
    shaftCenteringErrorMm,
    gyroAzimuthErrorArcsec,
    angleErrorArcsec,
    distanceConstMm,
    distancePpm,
    gyroEdgeCount,
    breakthroughLimitLateralMm
  } = params

  const kGyro = Math.max(0, Math.floor(gyroEdgeCount))
  const evalSingleHeading = (
    headingLegs: ReadonlyArray<{ lengthM: number; angleDeg: number }>,
    gyroEdgesInHeading: number
  ): { varShaft: number; varAngle: number; varDistQ: number; varDistL: number } => {
    const sections = gyroEdgesInHeading + 1
    const totalHeadingProjectedX = headingLegs.reduce(
      (sum, l) => sum + l.lengthM * Math.cos(l.angleDeg * DEG_TO_RAD),
      0
    )

    // Partition legs into `sections` contiguous sub-sections as evenly by length as possible.
    // When uniform legs are divisible by sections, split cleanly; otherwise subdivide continuously
    // so what-if scaling is strictly monotonic even when legCount is not a multiple of sections.
    let varOrientMm2 = shaftCenteringErrorMm * shaftCenteringErrorMm
    let varAngleMm2 = 0
    let varDistQMm2 = 0
    let varDistLMm2 = 0

    // Distance error accumulates along every leg independently of gyro azimuth edges
    for (const leg of headingLegs) {
      const sigmaSMm = Math.hypot(distanceConstMm, (distancePpm * leg.lengthM) / 1_000)
      const sinT = Math.sin(leg.angleDeg * DEG_TO_RAD)
      const cosT = Math.cos(leg.angleDeg * DEG_TO_RAD)
      varDistQMm2 += (sigmaSMm * sinT) ** 2
      varDistLMm2 += (sigmaSMm * cosT) ** 2
    }

    const totalLen = headingLegs.reduce((s, l) => s + l.lengthM, 0)
    const sectionTargetLen = totalLen / sections

    // Split legs continuously into equal-length sub-sections (preserving exact leg vertices inside each sub-section)
    const subSections: Array<Array<{ lengthM: number; angleDeg: number }>> = Array.from(
      { length: sections },
      () => []
    )
    let secIdx = 0
    let secAccum = 0
    for (const leg of headingLegs) {
      let rem = leg.lengthM
      while (rem > 1e-9) {
        const capacity = secIdx < sections - 1 ? Math.max(0, sectionTargetLen - secAccum) : rem
        const take = secIdx < sections - 1 ? Math.min(rem, capacity) : rem
        if (take > 1e-9) {
          subSections[secIdx]!.push({ lengthM: take, angleDeg: leg.angleDeg })
          secAccum += take
          rem -= take
        }
        if (secIdx < sections - 1 && secAccum >= sectionTargetLen - 1e-9) {
          secIdx += 1
          secAccum = 0
        }
      }
    }

    const betaRad = angleErrorArcsec / RHO_ARCSEC
    const shaftAzRad = shaftAzimuthErrorArcsec / RHO_ARCSEC
    const gyroAzRad = gyroAzimuthErrorArcsec / RHO_ARCSEC

    for (let sIdx = 0; sIdx < subSections.length; sIdx += 1) {
      const subLegs = subSections[sIdx]!
      const subProjX = subLegs.reduce((sum, l) => sum + l.lengthM * Math.cos(l.angleDeg * DEG_TO_RAD), 0)

      // Orientation contribution for this sub-section:
      // First sub-section is oriented by the shaft/portal; subsequent sub-sections by independent gyro edges.
      const azRad = sIdx === 0 ? shaftAzRad : gyroAzRad
      const orientMm = azRad * subProjX * 1_000
      varOrientMm2 += orientMm * orientMm

      // Angle error propagation inside this sub-section:
      // Each vertex i = 0 .. m-1 has lever arm R_x,i = projected distance from vertex i to end of sub-section.
      let remProjX = subProjX
      for (let i = 0; i < subLegs.length; i += 1) {
        const leverMm = remProjX * 1_000
        varAngleMm2 += (betaRad * leverMm) ** 2
        remProjX -= subLegs[i]!.lengthM * Math.cos(subLegs[i]!.angleDeg * DEG_TO_RAD)
      }
    }

    // Keep totalHeadingProjectedX referenced cleanly for zero-length guards
    if (totalHeadingProjectedX <= 0) {
      return { varShaft: 0, varAngle: 0, varDistQ: 0, varDistL: 0 }
    }
    return {
      varShaft: varOrientMm2,
      varAngle: varAngleMm2,
      varDistQ: varDistQMm2,
      varDistL: varDistLMm2
    }
  }

  let varShaftTotal = 0
  let varAngleTotal = 0
  let varDistQTotal = 0
  let varDistLTotal = 0

  if (headingMode === 'two-heading') {
    // Split total legs into two independent headings meeting at midpoint
    const totalLen = legs.reduce((s, l) => s + l.lengthM, 0)
    const halfLen = 0.5 * totalLen
    const leftLegs: Array<{ lengthM: number; angleDeg: number }> = []
    const rightLegs: Array<{ lengthM: number; angleDeg: number }> = []
    let acc = 0
    for (const leg of legs) {
      if (acc + leg.lengthM <= halfLen + 1e-9) {
        leftLegs.push(leg)
      } else if (acc >= halfLen - 1e-9) {
        rightLegs.push(leg)
      } else {
        const partL = halfLen - acc
        const partR = leg.lengthM - partL
        if (partL > 1e-9) leftLegs.push({ lengthM: partL, angleDeg: leg.angleDeg })
        if (partR > 1e-9) rightLegs.push({ lengthM: partR, angleDeg: leg.angleDeg })
      }
      acc += leg.lengthM
    }
    const gyroLeft = Math.floor(kGyro / 2)
    const gyroRight = kGyro - gyroLeft
    const leftRes = evalSingleHeading(leftLegs, gyroLeft)
    const rightRes = evalSingleHeading(rightLegs, gyroRight)
    varShaftTotal = leftRes.varShaft + rightRes.varShaft
    varAngleTotal = leftRes.varAngle + rightRes.varAngle
    varDistQTotal = leftRes.varDistQ + rightRes.varDistQ
    varDistLTotal = leftRes.varDistL + rightRes.varDistL
  } else {
    const res = evalSingleHeading(legs, kGyro)
    varShaftTotal = res.varShaft
    varAngleTotal = res.varAngle
    varDistQTotal = res.varDistQ
    varDistLTotal = res.varDistL
  }

  const m_q_surface = surfaceControlLateralMm
  const m_q_shaft = Math.sqrt(Math.max(0, varShaftTotal))
  const m_q_underground_angle = Math.sqrt(Math.max(0, varAngleTotal))
  const m_q_underground_dist = Math.sqrt(Math.max(0, varDistQTotal))
  const m_l_underground_dist = Math.sqrt(Math.max(0, varDistLTotal))
  const m_q_total = Math.sqrt(
    m_q_surface * m_q_surface +
      varShaftTotal +
      varAngleTotal +
      varDistQTotal
  )

  return {
    gyroEdgeCount: kGyro,
    sectionCount: headingMode === 'two-heading' ? kGyro + 2 : kGyro + 1,
    m_q_surface: round(m_q_surface, 2),
    m_q_shaft: round(m_q_shaft, 2),
    m_q_underground_angle: round(m_q_underground_angle, 2),
    m_q_underground_dist: round(m_q_underground_dist, 2),
    m_q_total: round(m_q_total, 2),
    m_l_underground_dist: round(m_l_underground_dist, 2),
    predictedLimitErrorLateralMm: round(2 * m_q_total, 2),
    lateralPassed: m_q_total <= breakthroughLimitLateralMm
  }
}

export function predictTunnelBreakthroughError(
  input: TunnelBreakthroughInput
): TunnelBreakthroughResult {
  if (!(input.tunnelLengthM > 0) || !Number.isFinite(input.tunnelLengthM)) {
    throw new Error('tunnelLengthM must be a positive finite number.')
  }

  const headingMode = input.headingMode ?? 'single-heading'
  const shaftMethod: ShaftTransferMethod = input.shaftTransferMethod ?? 'gyro-theodolite'
  const defaultLateralLimit = input.tunnelCategory === 'long-rail' ? 100 : 50
  const breakthroughLimitLateralMm = input.breakthroughLimitLateralMm ?? defaultLateralLimit
  const breakthroughLimitVerticalMm = input.breakthroughLimitVerticalMm ?? 25

  const surfaceControlLateralMm = input.surfaceControlLateralMm ?? 15
  const shaftAzimuthErrorArcsec =
    input.shaftAzimuthErrorArcsec ?? DEFAULT_SHAFT_AZIMUTH_ARCSEC[shaftMethod]
  const shaftCenteringErrorMm =
    input.shaftCenteringErrorMm ?? (shaftMethod === 'portal-direct' ? 0 : 2.0)
  const gyroAzimuthErrorArcsec = input.gyroAzimuthErrorArcsec ?? 5.0
  const angleErrorArcsec = input.angleErrorArcsec ?? 2.5
  const distanceConstMm = input.distanceConstMm ?? 2.0
  const distancePpm = input.distancePpm ?? 2.0
  const gyroEdgeCount = Math.max(0, Math.floor(input.gyroEdgeCount ?? 0))

  const legs = buildHeadingLegs(
    input.tunnelLengthM,
    input.traverseLegs,
    input.legCount,
    input.legLengthM,
    input.curveRadiusM
  )
  const effectiveLengthM = legs.reduce((s, l) => s + l.lengthM, 0)

  const commonParams = {
    legs,
    headingMode,
    surfaceControlLateralMm,
    shaftAzimuthErrorArcsec,
    shaftCenteringErrorMm,
    gyroAzimuthErrorArcsec,
    angleErrorArcsec,
    distanceConstMm,
    distancePpm,
    breakthroughLimitLateralMm
  }

  const primary = evaluateLateralBudgetForGyroCount({
    ...commonParams,
    gyroEdgeCount
  })

  // Automatic what-if sensitivity table for gyroEdgeCount = 0, 1, 2, 3
  const whatIfGyroTable: GyroWhatIfScenario[] = [0, 1, 2, 3].map((k) => {
    const res = evaluateLateralBudgetForGyroCount({ ...commonParams, gyroEdgeCount: k })
    return {
      gyroEdgeCount: res.gyroEdgeCount,
      sectionCount: res.sectionCount,
      m_q_surface: res.m_q_surface,
      m_q_shaft: res.m_q_shaft,
      m_q_underground_angle: res.m_q_underground_angle,
      m_q_underground_dist: res.m_q_underground_dist,
      m_q_total: res.m_q_total,
      predictedLimitErrorLateralMm: res.predictedLimitErrorLateralMm,
      lateralPassed: res.lateralPassed
    }
  })

  // Vertical breakthrough budget: m_h_total = sqrt(m_h_surface^2 + m_h_shaft^2 + m_h_underground^2)
  const m_h_surface = input.surfaceLevelMm ?? 10
  const m_h_shaft = input.shaftDepthTransferMm ?? (shaftMethod === 'portal-direct' ? 0 : 4.0)
  const undergroundLevelLengthKm = input.undergroundLevelLengthKm ?? effectiveLengthM / 1_000
  const undergroundLevelSigma = input.undergroundLevelSigmaMmPerKm ?? 2.0
  const m_h_underground = undergroundLevelSigma * Math.sqrt(Math.max(0, undergroundLevelLengthKm))
  const m_h_total = Math.sqrt(
    m_h_surface * m_h_surface +
      m_h_shaft * m_h_shaft +
      m_h_underground * m_h_underground
  )
  const verticalPassed = m_h_total <= breakthroughLimitVerticalMm
  const overallPassed = primary.lateralPassed && verticalPassed

  const passingScenario = whatIfGyroTable.find((row) => row.lateralPassed)
  const recommendedMinGyroEdges = passingScenario ? passingScenario.gyroEdgeCount : null

  const recommendations: string[] = []
  if (!primary.lateralPassed) {
    if (recommendedMinGyroEdges !== null) {
      const targetRow = whatIfGyroTable.find((r) => r.gyroEdgeCount === recommendedMinGyroEdges)!
      recommendations.push(
        `当前横向贯通预计中误差 ${primary.m_q_total.toFixed(1)} mm 超过限值 ±${breakthroughLimitLateralMm} mm；建议洞内加测 ${recommendedMinGyroEdges} 条陀螺方位角边，预计横向中误差可降至 ${targetRow.m_q_total.toFixed(1)} mm（满足规范要求）。`
      )
    } else {
      recommendations.push(
        `即使加测 3 条陀螺边仍超出 ±${breakthroughLimitLateralMm} mm 限值，建议同时优化洞内测角精度（升级 1″/0.5″ 全站仪、增加测回数）、增长平均导线边长并提升地面控制网与竖井定向精度。`
      )
    }
  } else {
    recommendations.push(
      `横向贯通预计中误差 ±${primary.m_q_total.toFixed(1)} mm（2σ 极限误差 ±${primary.predictedLimitErrorLateralMm.toFixed(1)} mm），满足 ±${breakthroughLimitLateralMm} mm 规范要求。`
    )
  }

  if (!verticalPassed) {
    recommendations.push(
      `竖向贯通预计中误差 ±${m_h_total.toFixed(1)} mm 超过限值 ±${breakthroughLimitVerticalMm} mm；建议将洞内水准升级为二等精密水准（M_Δ ≤ 1.0 mm/√km）并采用钢尺/光电测距双独立法导入高程。`
    )
  } else {
    recommendations.push(
      `竖向贯通预计中误差 ±${m_h_total.toFixed(1)} mm（2σ 极限误差 ±${round(2 * m_h_total, 2)} mm），满足 ±${breakthroughLimitVerticalMm} mm 规范要求。`
    )
  }

  return {
    tunnelLengthM: round(effectiveLengthM, 2),
    headingMode,
    shaftTransferMethod: shaftMethod,
    legCount: legs.length,
    gyroEdgeCount,
    m_q_surface: primary.m_q_surface,
    m_q_shaft: primary.m_q_shaft,
    m_q_underground_angle: primary.m_q_underground_angle,
    m_q_underground_dist: primary.m_q_underground_dist,
    m_q_total: primary.m_q_total,
    m_l_underground_dist: primary.m_l_underground_dist,
    predictedLimitErrorLateralMm: primary.predictedLimitErrorLateralMm,
    breakthroughLimitLateralMm,
    lateralPassed: primary.lateralPassed,
    m_h_surface: round(m_h_surface, 2),
    m_h_shaft: round(m_h_shaft, 2),
    m_h_underground: round(m_h_underground, 2),
    m_h_total: round(m_h_total, 2),
    predictedLimitErrorVerticalMm: round(2 * m_h_total, 2),
    breakthroughLimitVerticalMm,
    verticalPassed,
    overallPassed,
    whatIfGyroTable,
    recommendedMinGyroEdges,
    recommendations
  }
}

// ======================= Preset Network Templates for Pre-Design UI =======================

export type PreestimationPresetId = 'metro-traverse' | 'hsr-cpiii' | 'grade2-leveling'

export interface PreestimationNetworkPreset {
  id: PreestimationPresetId
  labelZh: string
  descriptionZh: string
  input: PreestimateControlNetworkInput
}

export function buildPresetControlNetwork(
  presetId: PreestimationPresetId
): PreestimationNetworkPreset {
  if (presetId === 'hsr-cpiii') {
    // 6-pair CPIII free-station resection strip (60 m longitudinal spacing, 12 m corridor width)
    // Free stations positioned midway between pairs (TB 10601 minimum sight distance >= 30 m),
    // constrained by 4 CPII known points flanking the strip at >= 110 m tie distance.
    const knownPoints: PlannedControlPoint[] = [
      { id: 'CPII-01', x: -80, y: -55 },
      { id: 'CPII-02', x: -80, y: 67 },
      { id: 'CPII-03', x: 380, y: -55 },
      { id: 'CPII-04', x: 380, y: 67 }
    ]
    const unknownPoints: PlannedControlPoint[] = []
    for (let i = 0; i < 6; i += 1) {
      const x = i * 60
      unknownPoints.push({ id: `1010${i + 1}01`, x, y: 0 })
      unknownPoints.push({ id: `1010${i + 1}02`, x, y: 12 })
    }
    const stations: PlannedControlPoint[] = [
      { id: 'FS-1', x: 30, y: 6 },
      { id: 'FS-2', x: 90, y: 6 },
      { id: 'FS-3', x: 150, y: 6 },
      { id: 'FS-4', x: 210, y: 6 },
      { id: 'FS-5', x: 270, y: 6 }
    ]
    unknownPoints.push(...stations)

    const observations: PlannedObservation[] = []
    const addDirDist = (st: string, tgt: string, rounds = 4): void => {
      observations.push({ type: 'direction', from: st, to: tgt, rounds })
      observations.push({ type: 'distance', from: st, to: tgt, rounds })
    }
    // Each free station observes 4 nearby CPIII pairs (8 targets), plus end stations tie to CPII
    const stationRanges: Array<[string, number, number, string[]]> = [
      ['FS-1', 0, 3, ['CPII-01', 'CPII-02']],
      ['FS-2', 0, 3, ['CPII-01', 'CPII-02']],
      ['FS-3', 1, 4, []],
      ['FS-4', 2, 5, ['CPII-03', 'CPII-04']],
      ['FS-5', 2, 5, ['CPII-03', 'CPII-04']]
    ]
    for (const [st, startPair, endPair, ties] of stationRanges) {
      for (let p = startPair; p <= endPair; p += 1) {
        addDirDist(st, `1010${p + 1}01`, 4)
        addDirDist(st, `1010${p + 1}02`, 4)
      }
      for (const tie of ties) {
        addDirDist(st, tie, 4)
      }
    }
    return {
      id: 'hsr-cpiii',
      labelZh: '高铁 CPIII 自由设站网（TB 10601 · 0.5″）',
      descriptionZh: '6 对 60m 间距 CPIII 棱镜点 + 5 居中自由测站 + 首尾 CPII 联测，4 测回先验精度预演',
      input: {
        networkKind: 'plane',
        knownPoints,
        unknownPoints,
        observations,
        instrumentSpec: {
          angleSigmaArcsec: 0.5,
          directionSigmaArcsec: 0.5,
          distanceConstMm: 0.6,
          distancePpm: 1.0
        },
        planeGradeId: 'cpiii-05sec'
      }
    }
  }

  if (presetId === 'grade2-leveling') {
    const knownPoints: PlannedControlPoint[] = [
      { id: 'BM-01', x: 0, y: 0, height: 15.2 },
      { id: 'BM-02', x: 1800, y: 0, height: 16.05 }
    ]
    const unknownPoints: PlannedControlPoint[] = [
      { id: 'SZ-01', x: 450, y: 0, height: 15.4 },
      { id: 'SZ-02', x: 900, y: 0, height: 15.6 },
      { id: 'SZ-03', x: 1350, y: 0, height: 15.85 },
      { id: 'SZ-04', x: 900, y: 350, height: 15.72 }
    ]
    const observations: PlannedObservation[] = [
      { type: 'height-difference', from: 'BM-01', to: 'SZ-01', lengthKm: 0.45, rounds: 2 },
      { type: 'height-difference', from: 'SZ-01', to: 'SZ-02', lengthKm: 0.45, rounds: 2 },
      { type: 'height-difference', from: 'SZ-02', to: 'SZ-03', lengthKm: 0.45, rounds: 2 },
      { type: 'height-difference', from: 'SZ-03', to: 'BM-02', lengthKm: 0.45, rounds: 2 },
      { type: 'height-difference', from: 'SZ-01', to: 'SZ-04', lengthKm: 0.58, rounds: 2 },
      { type: 'height-difference', from: 'SZ-02', to: 'SZ-04', lengthKm: 0.35, rounds: 2 },
      { type: 'height-difference', from: 'SZ-04', to: 'SZ-03', lengthKm: 0.58, rounds: 2 }
    ]
    return {
      id: 'grade2-leveling',
      labelZh: '二等精密水准网（GB/T 12897 · 1.0mm/√km）',
      descriptionZh: '1.8 km 双水准基点附合 + 中部闭合环往返联测先验高程精度预演',
      input: {
        networkKind: 'leveling',
        knownPoints,
        unknownPoints,
        observations,
        instrumentSpec: {
          levelingSigmaMmPerKm: 1.0
        },
        heightGradeId: 'leveling-grade-2'
      }
    }
  }

  // Default: metro-traverse (attached precision traverse with 4 known points at ends + 4 intermediate points)
  const knownPoints: PlannedControlPoint[] = [
    { id: 'GPS-01', x: 0, y: 0 },
    { id: 'GPS-02', x: 250, y: 0 },
    { id: 'GPS-03', x: 1450, y: 60 },
    { id: 'GPS-04', x: 1700, y: 60 }
  ]
  const unknownPoints: PlannedControlPoint[] = [
    { id: 'DX-01', x: 500, y: 15 },
    { id: 'DX-02', x: 750, y: 30 },
    { id: 'DX-03', x: 1000, y: 45 },
    { id: 'DX-04', x: 1220, y: 55 }
  ]
  const chain = ['GPS-01', 'GPS-02', 'DX-01', 'DX-02', 'DX-03', 'DX-04', 'GPS-03', 'GPS-04']
  const observations: PlannedObservation[] = []
  for (let i = 1; i < chain.length - 1; i += 1) {
    observations.push({
      type: 'angle',
      from: chain[i]!,
      to: chain[i - 1]!,
      target: chain[i + 1]!,
      rounds: 4
    })
  }
  for (let i = 1; i < chain.length - 2; i += 1) {
    observations.push({
      type: 'distance',
      from: chain[i]!,
      to: chain[i + 1]!,
      rounds: 4
    })
  }
  return {
    id: 'metro-traverse',
    labelZh: '地铁精密导线网（GB/T 50308 · 精密导线）',
    descriptionZh: '1.2 km 附合精密导线（4 个待定导线点 + 首尾双已知定向边），4 测回先验精度预演',
    input: {
      networkKind: 'plane',
      knownPoints,
      unknownPoints,
      observations,
      instrumentSpec: {
        angleSigmaArcsec: 1.8,
        distanceConstMm: 1.5,
        distancePpm: 1.5
      },
      planeGradeId: 'metro-precision'
    }
  }
}
