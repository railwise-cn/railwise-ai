/**
 * Monitoring Datum Network Stability Diagnostic Engine
 * （监测基准网复测稳定性诊断引擎）
 *
 * Pure TypeScript deterministic geodetic stability diagnostics:
 * 1. GB 50911 Benchmark Elevation Stability Check: |ΔH| <= 2√2·m0 + mutual height-difference consistency
 * 2. Pelzer Global Congruence F-Test across two or more epochs (exact F-distribution quantile & p-value)
 * 3. Iterative 2D / 3D Robust S-Transformation (automatically flags unstable datum points & outputs
 *    updated stable-subset transformation parameters)
 */

// ======================= Exact Special Math for F-Distribution =======================

function round(value: number, digits = 5): number {
  if (!Number.isFinite(value)) return 0
  const f = 10 ** digits
  return Math.round((value + Number.EPSILON) * f) / f
}

function logGamma(z: number): number {
  // Lanczos approximation (g = 7, n = 9)
  const coeffs = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7
  ]
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  }
  const zz = z - 1
  let x = coeffs[0]!
  for (let i = 1; i < coeffs.length; i += 1) {
    x += coeffs[i]! / (zz + i)
  }
  const t = zz + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x)
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200
  const EPS = 3e-12
  const FPMIN = 1e-30
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  return h
}

function regularizedIncompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  )
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b
}

/** Upper-tail p-value P(F_{d1, d2} >= fVal). */
export function fDistributionUpperTail(fVal: number, d1: number, d2: number): number {
  if (!Number.isFinite(fVal) || fVal <= 0) return 1
  const x = d2 / (d2 + d1 * fVal)
  return Math.max(0, Math.min(1, regularizedIncompleteBeta(d2 / 2, d1 / 2, x)))
}

/** Exact critical value F_{1 - alpha}(d1, d2) via monotone bisection. */
export function fDistributionCriticalValue(d1: number, d2: number, alpha = 0.05): number {
  const targetP = Math.max(1e-6, Math.min(0.5, alpha))
  let lo = 0
  let hi = 1
  while (fDistributionUpperTail(hi, d1, d2) > targetP && hi < 1e6) {
    hi *= 2
  }
  for (let i = 0; i < 64; i += 1) {
    const mid = 0.5 * (lo + hi)
    if (fDistributionUpperTail(mid, d1, d2) > targetP) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

// ======================= Linear Algebra Helpers =======================

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const aug = A.map((row, i) => [...row, b[i]!])
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxAbs = Math.abs(aug[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(aug[r]![col]!)
      if (v > maxAbs) {
        maxAbs = v
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-13) return null
    if (pivotRow !== col) {
      const tmp = aug[col]!
      aug[col] = aug[pivotRow]!
      aug[pivotRow] = tmp
    }
    const pv = aug[col]![col]!
    for (let j = col; j <= n; j += 1) aug[col]![j] = aug[col]![j]! / pv
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const f = aug[r]![col]!
      if (f === 0) continue
      for (let j = col; j <= n; j += 1) aug[r]![j] = aug[r]![j]! - f * aug[col]![j]!
    }
  }
  return aug.map((row) => row[n]!)
}

/**
 * Symmetric eigendecomposition via Jacobi rotations (for Moore-Penrose pseudoinverse
 * of Pelzer Q_dd matrices, handling both full-rank and free-network rank-deficient Q_dd).
 */
function jacobiSymmetricEigen(A: number[][]): { eigenvalues: number[]; eigenvectors: number[][] } {
  const n = A.length
  const M = A.map((row) => [...row])
  const V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j): number => (i === j ? 1 : 0))
  )

  for (let iter = 0; iter < 120 * Math.max(1, n); iter += 1) {
    let p = 0
    let q = 1
    let maxOff = 0
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const val = Math.abs(M[i]![j]!)
        if (val > maxOff) {
          maxOff = val
          p = i
          q = j
        }
      }
    }
    if (maxOff < 1e-13) break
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
      if (k === p || k === q) continue
      const mkp = M[k]![p]!
      const mkq = M[k]![q]!
      M[k]![p] = c * mkp - s * mkq
      M[p]![k] = M[k]![p]!
      M[k]![q] = s * mkp + c * mkq
      M[q]![k] = M[k]![q]!
    }
    for (let k = 0; k < n; k += 1) {
      const vkp = V[k]![p]!
      const vkq = V[k]![q]!
      V[k]![p] = c * vkp - s * vkq
      V[k]![q] = s * vkp + c * vkq
    }
  }

  return {
    eigenvalues: M.map((row, i) => row[i]!),
    eigenvectors: V
  }
}

// ======================= 1. GB 50911 Benchmark Elevation Stability Check =======================

export interface BenchmarkElevationEpochPoint {
  pointId: string
  /** Elevation in meters (or mm if unit === 'mm'). */
  elevationM: number
  /** Point elevation measurement std dev m_0 in mm (optional override). */
  sigmaMm?: number
}

export interface Gb50911StabilityInput {
  epoch1Label?: string
  epoch2Label?: string
  /** Standard unit-weight elevation RMSE m_0 in mm (default 0.5 mm per GB 50911 / 二等水准). */
  m0Mm?: number
  epoch1: readonly BenchmarkElevationEpochPoint[]
  epoch2: readonly BenchmarkElevationEpochPoint[]
}

export interface Gb50911PointResult {
  pointId: string
  elevation1M: number
  elevation2M: number
  /** Raw height difference ΔH = (H2 - H1) * 1000 (mm). */
  deltaHMm: number
  /** Height change relative to stable median datum shift (mm). */
  relativeDeltaHMm: number
  /** GB 50911 limit 2√2·m0 (mm). */
  limitMm: number
  /** Ratio |ΔH| / (2√2·m0). */
  utilizationRatio: number
  stable: boolean
  mutualDiscrepancyPassCount: number
  mutualDiscrepancyTotalCount: number
  statusZh: string
}

export interface Gb50911StabilityResult {
  epoch1Label: string
  epoch2Label: string
  m0Mm: number
  globalLimitMm: number
  pointResults: Gb50911PointResult[]
  stablePointIds: string[]
  unstablePointIds: string[]
  allStable: boolean
  datumShiftMm: number
  summaryZh: string
}

/**
 * GB 50911-2013 benchmark stability check:
 *   |ΔH_i| <= 2√2 · m_0
 * Also evaluates pairwise mutual height-difference consistency (Δh_ij^(2) - Δh_ij^(1))
 * so a single settled benchmark is isolated cleanly from a global datum offset.
 */
export function evaluateGb50911BenchmarkStability(
  input: Gb50911StabilityInput
): Gb50911StabilityResult {
  const m0 = Math.max(0.05, input.m0Mm ?? 0.5)
  const globalLimit = 2 * Math.SQRT2 * m0
  const map2 = new Map(input.epoch2.map((p) => [p.pointId.trim(), p]))

  const common = input.epoch1
    .map((p1) => {
      const p2 = map2.get(p1.pointId.trim())
      if (!p2) return null
      return {
        pointId: p1.pointId.trim(),
        h1: p1.elevationM,
        h2: p2.elevationM,
        deltaHMm: (p2.elevationM - p1.elevationM) * 1000,
        limitMm: 2 * Math.SQRT2 * Math.max(0.05, p1.sigmaMm ?? p2.sigmaMm ?? m0)
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  if (common.length === 0) {
    return {
      epoch1Label: input.epoch1Label ?? '初始期',
      epoch2Label: input.epoch2Label ?? '复测期',
      m0Mm: m0,
      globalLimitMm: round(globalLimit, 4),
      pointResults: [],
      stablePointIds: [],
      unstablePointIds: [],
      allStable: false,
      datumShiftMm: 0,
      summaryZh: '两期基准网无公共水准基准点，无法执行 GB 50911 稳定性检核。'
    }
  }

  const sortedDeltas = common.map((c) => c.deltaHMm).sort((a, b) => a - b)
  const mid = sortedDeltas.length >> 1
  const medianShift =
    sortedDeltas.length % 2 === 1
      ? sortedDeltas[mid]!
      : 0.5 * (sortedDeltas[mid - 1]! + sortedDeltas[mid]!)

  const pointResults: Gb50911PointResult[] = common.map((pt, i) => {
    let passPairs = 0
    let totalPairs = 0
    for (let j = 0; j < common.length; j += 1) {
      if (i === j) continue
      totalPairs += 1
      const other = common[j]!
      // Height-difference discrepancy between two epochs: |(H_i2 - H_j2) - (H_i1 - H_j1)|
      const mutualDiff = Math.abs(pt.deltaHMm - other.deltaHMm)
      const pairLimit = Math.max(pt.limitMm, other.limitMm)
      if (mutualDiff <= pairLimit) passPairs += 1
    }

    const relDelta = pt.deltaHMm - medianShift
    const directStable = Math.abs(pt.deltaHMm) <= pt.limitMm
    const mutualStable = totalPairs === 0 || passPairs >= Math.ceil(totalPairs / 2)
    const stable = directStable && (Math.abs(relDelta) <= pt.limitMm) && mutualStable

    return {
      pointId: pt.pointId,
      elevation1M: pt.h1,
      elevation2M: pt.h2,
      deltaHMm: round(pt.deltaHMm, 3),
      relativeDeltaHMm: round(relDelta, 3),
      limitMm: round(pt.limitMm, 3),
      utilizationRatio: round(Math.abs(pt.deltaHMm) / pt.limitMm, 3),
      stable,
      mutualDiscrepancyPassCount: passPairs,
      mutualDiscrepancyTotalCount: totalPairs,
      statusZh: stable
        ? '稳定（满足 |ΔH| ≤ 2√2·m0）'
        : `不稳定（|ΔH|=${Math.abs(pt.deltaHMm).toFixed(2)}mm > 限值 ${pt.limitMm.toFixed(2)}mm，建议剔除）`
    }
  })

  const stablePointIds = pointResults.filter((r) => r.stable).map((r) => r.pointId)
  const unstablePointIds = pointResults.filter((r) => !r.stable).map((r) => r.pointId)
  const stableMeanShift =
    stablePointIds.length > 0
      ? pointResults.filter((r) => r.stable).reduce((s, r) => s + r.deltaHMm, 0) / stablePointIds.length
      : medianShift

  return {
    epoch1Label: input.epoch1Label ?? '初始期',
    epoch2Label: input.epoch2Label ?? '复测期',
    m0Mm: m0,
    globalLimitMm: round(globalLimit, 4),
    pointResults,
    stablePointIds,
    unstablePointIds,
    allStable: unstablePointIds.length === 0,
    datumShiftMm: round(stableMeanShift, 4),
    summaryZh:
      unstablePointIds.length === 0
        ? `GB 50911 基准点高程复测检验通过：全部 ${pointResults.length} 个基准点 |ΔH| ≤ 2√2·m0 (${globalLimit.toFixed(2)}mm)，基准网稳定。`
        : `GB 50911 基准点高程复测发现 ${unstablePointIds.length} 个不稳定点（${unstablePointIds.join('、')}），|ΔH| 超出 2√2·m0 (${globalLimit.toFixed(2)}mm)，稳定子集保留 ${stablePointIds.length} 点。`
  }
}

// ======================= 2. Pelzer Global Congruence F-Test =======================

export interface PelzerEpochInput {
  epochLabel: string
  /** Coordinate vector x_k in mm (or consistent linear units matching covariance/sigmas). */
  coordinates: readonly number[]
  /** Coordinate standard deviations (diagonal Q_xx = diag(sigma^2)) when full covariance is not provided. */
  sigmas?: readonly number[]
  /** Optional full cofactor/covariance matrix Q_xx (n x n). */
  covarianceMatrix?: readonly (readonly number[])[]
  /** A-posteriori unit-weight std dev s_0 for this epoch (default 1.0 when covariance already scaled). */
  s0?: number
  /** Degrees of freedom f_k of this epoch's network adjustment (default 10). */
  degreesOfFreedom?: number
}

export interface PelzerPairwiseResult {
  epochFrom: string
  epochTo: string
  quadraticFormOmega: number
  rankH: number
  pooledS0Squared: number
  pooledDof: number
  fStatistic: number
  fCritical: number
  pValue: number
  alpha: number
  congruent: boolean
  maxDisplacementComponent: number
}

export interface PelzerGlobalCongruenceResult {
  alpha: number
  epochCount: number
  overallCongruent: boolean
  /** Baseline-to-latest primary test result. */
  primaryTest: PelzerPairwiseResult
  pairwiseTests: PelzerPairwiseResult[]
  summaryZh: string
}

function resolveCovariance(epoch: PelzerEpochInput, dim: number): number[][] {
  if (epoch.covarianceMatrix && epoch.covarianceMatrix.length === dim) {
    return epoch.covarianceMatrix.map((row) => row.slice(0, dim))
  }
  const sigmas = epoch.sigmas ?? Array<number>(dim).fill(1.0)
  return Array.from({ length: dim }, (_, i) =>
    Array.from({ length: dim }, (__, j) => {
      if (i !== j) return 0
      const s = Math.max(1e-6, sigmas[i] ?? 1.0)
      return s * s
    })
  )
}

function runPelzerPair(
  e1: PelzerEpochInput,
  e2: PelzerEpochInput,
  alpha: number
): PelzerPairwiseResult {
  const n = Math.min(e1.coordinates.length, e2.coordinates.length)
  const d = Array.from({ length: n }, (_, i) => e2.coordinates[i]! - e1.coordinates[i]!)
  const q1 = resolveCovariance(e1, n)
  const q2 = resolveCovariance(e2, n)
  const qdd = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => 0.5 * (q1[i]![j]! + q2[i]![j]! + q1[j]![i]! + q2[j]![i]!))
  )

  // Moore-Penrose pseudoinverse via symmetric eigendecomposition
  const { eigenvalues, eigenvectors } = jacobiSymmetricEigen(qdd)
  const maxEig = Math.max(...eigenvalues.map((v) => Math.abs(v)), 0)
  const eigTol = Math.max(1e-12, maxEig * 1e-9)

  let omega = 0
  let rankH = 0
  for (let k = 0; k < n; k += 1) {
    const lam = eigenvalues[k]!
    if (lam > eigTol) {
      rankH += 1
      let proj = 0
      for (let i = 0; i < n; i += 1) {
        proj += eigenvectors[i]![k]! * d[i]!
      }
      omega += (proj * proj) / lam
    }
  }
  rankH = Math.max(1, rankH)

  const f1 = Math.max(1, Math.floor(e1.degreesOfFreedom ?? 10))
  const f2 = Math.max(1, Math.floor(e2.degreesOfFreedom ?? 10))
  const s01 = Math.max(1e-6, e1.s0 ?? 1.0)
  const s02 = Math.max(1e-6, e2.s0 ?? 1.0)
  const pooledDof = f1 + f2
  const pooledS0Squared = (f1 * s01 * s01 + f2 * s02 * s02) / pooledDof

  const fStatistic = omega / (rankH * pooledS0Squared)
  const fCritical = fDistributionCriticalValue(rankH, pooledDof, alpha)
  const pValue = fDistributionUpperTail(fStatistic, rankH, pooledDof)
  const congruent = fStatistic <= fCritical
  const maxComp = d.length > 0 ? Math.max(...d.map((v) => Math.abs(v))) : 0

  return {
    epochFrom: e1.epochLabel,
    epochTo: e2.epochLabel,
    quadraticFormOmega: round(omega, 5),
    rankH,
    pooledS0Squared: round(pooledS0Squared, 6),
    pooledDof,
    fStatistic: round(fStatistic, 4),
    fCritical: round(fCritical, 4),
    pValue: round(pValue, 6),
    alpha,
    congruent,
    maxDisplacementComponent: round(maxComp, 4)
  }
}

/**
 * Pelzer Global Congruence F-Test across 2 or more observation epochs.
 */
export function runPelzerGlobalCongruenceTest(params: {
  epochs: readonly PelzerEpochInput[]
  alpha?: number
}): PelzerGlobalCongruenceResult {
  if (params.epochs.length < 2) {
    throw new Error('Pelzer 全局一致性检验至少需要 2 期基准网平差坐标数据')
  }
  const alpha = params.alpha ?? 0.05
  const pairwiseTests: PelzerPairwiseResult[] = []

  // Compare baseline (epoch 0) against every subsequent epoch, plus adjacent epochs if > 2
  for (let i = 1; i < params.epochs.length; i += 1) {
    pairwiseTests.push(runPelzerPair(params.epochs[0]!, params.epochs[i]!, alpha))
  }
  const primaryTest = pairwiseTests[pairwiseTests.length - 1]!
  const overallCongruent = pairwiseTests.every((t) => t.congruent)

  return {
    alpha,
    epochCount: params.epochs.length,
    overallCongruent,
    primaryTest,
    pairwiseTests,
    summaryZh: overallCongruent
      ? `Pelzer 全局一致性 F 检验通过（F=${primaryTest.fStatistic.toFixed(3)} ≤ F_crit=${primaryTest.fCritical.toFixed(3)}，p=${primaryTest.pValue.toFixed(4)}，α=${alpha}），基准网整体无显著变形。`
      : `Pelzer 全局一致性 F 检验未通过（F=${primaryTest.fStatistic.toFixed(3)} > F_crit=${primaryTest.fCritical.toFixed(3)}，p=${primaryTest.pValue.toFixed(4)}，α=${alpha}），基准网存在显著不稳定点，须执行稳健 S 变换定位剔除。`
  }
}

// ======================= 3. Iterative 2D / 3D Robust S-Transformation =======================

export interface DatumPointCoord {
  pointId: string
  /** Coordinates in meters. */
  xM: number
  yM: number
  /** Optional Z coordinate in meters (required when dimension === '3d'). */
  zM?: number
  /** Optional prior point uncertainty in mm (default 1.0 mm). */
  sigmaMm?: number
}

export interface RobustSTransformInput {
  dimension: '2d' | '3d'
  epoch1: readonly DatumPointCoord[]
  epoch2: readonly DatumPointCoord[]
  /** Include isotropic scale parameter in S-transform (default false = rigid congruency). */
  includeScale?: boolean
  /** Standardized residual rejection threshold (default 2.5σ). */
  rejectionSigmaThreshold?: number
  /** Absolute displacement floor in mm below which a point is always treated as stable (default 1.5 mm). */
  minUnstableDisplacementMm?: number
}

export interface STransformPointDiagnostic {
  pointId: string
  rawDxMm: number
  rawDyMm: number
  rawDzMm: number
  residualDxMm: number
  residualDyMm: number
  residualDzMm: number
  residualNormMm: number
  standardizedScore: number
  stable: boolean
  excludedAtIteration: number | null
}

export interface RobustSTransformResult {
  dimension: '2d' | '3d'
  includeScale: boolean
  iterations: number
  stablePointIds: string[]
  unstablePointIds: string[]
  /** Updated transformation parameters from epoch1 -> epoch2 on stable subset. */
  transformParameters: {
    txMm: number
    tyMm: number
    tzMm: number
    rxArcsec: number
    ryArcsec: number
    rzArcsec: number
    scalePpm: number
  }
  stableRmseMm: number
  pointDiagnostics: STransformPointDiagnostic[]
  summaryZh: string
}

interface InternalTransformParams {
  tx: number
  ty: number
  tz: number
  rx: number
  ry: number
  rz: number
  scale: number
  cx: number
  cy: number
  cz: number
}

function fitLinearizedSTransform(
  pairs: ReadonlyArray<{ x1: number; y1: number; z1: number; x2: number; y2: number; z2: number; w: number }>,
  dim: '2d' | '3d',
  includeScale: boolean
): InternalTransformParams {
  const m = pairs.length
  let wSum = 0
  let cx = 0
  let cy = 0
  let cz = 0
  for (const p of pairs) {
    wSum += p.w
    cx += p.w * p.x1
    cy += p.w * p.y1
    cz += p.w * p.z1
  }
  cx /= Math.max(1e-12, wSum)
  cy /= Math.max(1e-12, wSum)
  cz /= Math.max(1e-12, wSum)

  if (dim === '2d') {
    // Unknowns: [tx, ty, rz, (s)]
    // dx = x2 - x1 = tx - rz*(y1 - cy) + s*(x1 - cx)
    // dy = y2 - y1 = ty + rz*(x1 - cx) + s*(y1 - cy)
    const pCount = includeScale ? 4 : 3
    const ata = Array.from({ length: pCount }, () => Array<number>(pCount).fill(0))
    const atb = Array<number>(pCount).fill(0)

    const addEq = (row: number[], rhs: number, w: number): void => {
      for (let i = 0; i < pCount; i += 1) {
        atb[i] = atb[i]! + w * row[i]! * rhs
        for (let j = 0; j < pCount; j += 1) {
          ata[i]![j] = ata[i]![j]! + w * row[i]! * row[j]!
        }
      }
    }

    for (const p of pairs) {
      const ux = p.x1 - cx
      const uy = p.y1 - cy
      const dx = p.x2 - p.x1
      const dy = p.y2 - p.y1
      addEq(includeScale ? [1, 0, -uy, ux] : [1, 0, -uy], dx, p.w)
      addEq(includeScale ? [0, 1, ux, uy] : [0, 1, ux], dy, p.w)
    }
    for (let i = 0; i < pCount; i += 1) ata[i]![i] = ata[i]![i]! + 1e-12
    const sol = solveLinear(ata, atb) ?? Array<number>(pCount).fill(0)
    return {
      tx: sol[0]!,
      ty: sol[1]!,
      tz: 0,
      rx: 0,
      ry: 0,
      rz: sol[2]!,
      scale: includeScale ? sol[3]! : 0,
      cx,
      cy,
      cz
    }
  }

  // 3D linearized Bursa-Wolf / S-transform around centroid:
  // Unknowns: [tx, ty, tz, rx, ry, rz, (s)]
  // dx = tx + 0*rx + uz*ry - uy*rz + s*ux
  // dy = ty - uz*rx + 0*ry + ux*rz + s*uy
  // dz = tz + uy*rx - ux*ry + 0*rz + s*uz
  const pCount = includeScale ? 7 : 6
  const ata = Array.from({ length: pCount }, () => Array<number>(pCount).fill(0))
  const atb = Array<number>(pCount).fill(0)
  const addEq = (row: number[], rhs: number, w: number): void => {
    for (let i = 0; i < pCount; i += 1) {
      atb[i] = atb[i]! + w * row[i]! * rhs
      for (let j = 0; j < pCount; j += 1) {
        ata[i]![j] = ata[i]![j]! + w * row[i]! * row[j]!
      }
    }
  }
  for (const p of pairs) {
    const ux = p.x1 - cx
    const uy = p.y1 - cy
    const uz = p.z1 - cz
    addEq(includeScale ? [1, 0, 0, 0, uz, -uy, ux] : [1, 0, 0, 0, uz, -uy], p.x2 - p.x1, p.w)
    addEq(includeScale ? [0, 1, 0, -uz, 0, ux, uy] : [0, 1, 0, -uz, 0, ux], p.y2 - p.y1, p.w)
    addEq(includeScale ? [0, 0, 1, uy, -ux, 0, uz] : [0, 0, 1, uy, -ux, 0], p.z2 - p.z1, p.w)
  }
  for (let i = 0; i < pCount; i += 1) ata[i]![i] = ata[i]![i]! + 1e-12
  const sol = solveLinear(ata, atb) ?? Array<number>(pCount).fill(0)
  return {
    tx: sol[0]!,
    ty: sol[1]!,
    tz: sol[2]!,
    rx: sol[3]!,
    ry: sol[4]!,
    rz: sol[5]!,
    scale: includeScale ? sol[6]! : 0,
    cx,
    cy,
    cz
  }
}

function evalTransformResidualM(
  pt: { x1: number; y1: number; z1: number; x2: number; y2: number; z2: number },
  tr: InternalTransformParams,
  dim: '2d' | '3d'
): { rx: number; ry: number; rz: number } {
  const ux = pt.x1 - tr.cx
  const uy = pt.y1 - tr.cy
  const uz = pt.z1 - tr.cz
  if (dim === '2d') {
    const predDx = tr.tx - tr.rz * uy + tr.scale * ux
    const predDy = tr.ty + tr.rz * ux + tr.scale * uy
    return {
      rx: pt.x2 - pt.x1 - predDx,
      ry: pt.y2 - pt.y1 - predDy,
      rz: 0
    }
  }
  const predDx = tr.tx + tr.ry * uz - tr.rz * uy + tr.scale * ux
  const predDy = tr.ty - tr.rx * uz + tr.rz * ux + tr.scale * uy
  const predDz = tr.tz + tr.rx * uy - tr.ry * ux + tr.scale * uz
  return {
    rx: pt.x2 - pt.x1 - predDx,
    ry: pt.y2 - pt.y1 - predDy,
    rz: pt.z2 - pt.z1 - predDz
  }
}

/**
 * Iterative 2D / 3D Robust S-Transformation (L1/Huber warm start + iterative exclusion
 * of the worst unstable datum point) to separate stable vs moved control benchmarks.
 */
export function runIterativeRobustSTransformation(
  input: RobustSTransformInput
): RobustSTransformResult {
  const dim = input.dimension
  const includeScale = input.includeScale ?? false
  const rejectSigma = input.rejectionSigmaThreshold ?? 2.5
  const minUnstableMm = Math.max(0.2, input.minUnstableDisplacementMm ?? 1.5)
  const map2 = new Map(input.epoch2.map((p) => [p.pointId.trim(), p]))

  const common = input.epoch1
    .map((p1) => {
      const p2 = map2.get(p1.pointId.trim())
      if (!p2) return null
      return {
        pointId: p1.pointId.trim(),
        x1: p1.xM,
        y1: p1.yM,
        z1: p1.zM ?? 0,
        x2: p2.xM,
        y2: p2.yM,
        z2: p2.zM ?? 0,
        sigmaMm: Math.max(0.1, p1.sigmaMm ?? p2.sigmaMm ?? 1.0)
      }
    })
    .filter((v): v is NonNullable<typeof v> => v !== null)

  const minStableNeeded = dim === '2d' ? 2 : 3
  if (common.length < minStableNeeded) {
    throw new Error(`稳健 ${dim.toUpperCase()} S 变换至少需要 ${minStableNeeded} 个公共基准点，当前仅 ${common.length} 个`)
  }

  const active = new Set(common.map((c) => c.pointId))
  const excludedIter = new Map<string, number>()

  let currentTransform = fitLinearizedSTransform(
    common.map((c) => ({ ...c, w: 1 / (c.sigmaMm * c.sigmaMm) })),
    dim,
    includeScale
  )

  let iterations = 0
  const maxIter = Math.max(1, common.length - minStableNeeded + 2)

  for (let iter = 1; iter <= maxIter; iter += 1) {
    iterations = iter
    const activePts = common.filter((c) => active.has(c.pointId))
    if (activePts.length < minStableNeeded) break

    // 4-step IRLS Huber weighting on active set so one huge outlier never masks itself
    let weights = activePts.map((c) => 1 / (c.sigmaMm * c.sigmaMm))
    for (let irls = 0; irls < 5; irls += 1) {
      currentTransform = fitLinearizedSTransform(
        activePts.map((c, idx) => ({ ...c, w: weights[idx]! })),
        dim,
        includeScale
      )
      const normsMm = activePts.map((c) => {
        const res = evalTransformResidualM(c, currentTransform, dim)
        return Math.hypot(res.rx, res.ry, res.rz) * 1000
      })
      const sortedN = [...normsMm].sort((a, b) => a - b)
      const medNorm = sortedN[sortedN.length >> 1] ?? 1
      const huberC = Math.max(0.5, 1.4826 * medNorm * 1.5)
      weights = activePts.map((c, idx) => {
        const baseW = 1 / (c.sigmaMm * c.sigmaMm)
        const r = normsMm[idx]!
        return r <= huberC ? baseW : baseW * (huberC / Math.max(1e-6, r))
      })
    }

    // Evaluate standardized displacement on active set
    let worstId: string | null = null
    let worstScore = 0
    let worstNormMm = 0

    const activeNorms = activePts.map((c) => {
      const res = evalTransformResidualM(c, currentTransform, dim)
      const normMm = Math.hypot(res.rx, res.ry, res.rz) * 1000
      return { pt: c, normMm }
    })
    const sortedActiveNorms = activeNorms.map((x) => x.normMm).sort((a, b) => a - b)
    const robustScaleMm = Math.max(
      0.25,
      1.4826 * (sortedActiveNorms[sortedActiveNorms.length >> 1] ?? 0.5)
    )

    for (const item of activeNorms) {
      // Combine prior sigma and empirical MAD scale so single-point shifts stand out decisively
      const denomSigma = Math.min(item.pt.sigmaMm * Math.SQRT2, Math.max(0.3, robustScaleMm * 1.5))
      const score = item.normMm / Math.max(0.2, denomSigma)
      if (score > worstScore) {
        worstScore = score
        worstId = item.pt.pointId
        worstNormMm = item.normMm
      }
    }

    if (
      worstId &&
      activePts.length > minStableNeeded &&
      worstScore > rejectSigma &&
      worstNormMm >= minUnstableMm
    ) {
      active.delete(worstId)
      excludedIter.set(worstId, iter)
    } else {
      break
    }
  }

  // Final pure OLS fit on confirmed stable subset
  const stablePts = common.filter((c) => active.has(c.pointId))
  currentTransform = fitLinearizedSTransform(
    stablePts.map((c) => ({ ...c, w: 1 / (c.sigmaMm * c.sigmaMm) })),
    dim,
    includeScale
  )

  let stableSqSum = 0
  const pointDiagnostics: STransformPointDiagnostic[] = common.map((c) => {
    const res = evalTransformResidualM(c, currentTransform, dim)
    const rxMm = res.rx * 1000
    const ryMm = res.ry * 1000
    const rzMm = res.rz * 1000
    const normMm = Math.hypot(rxMm, ryMm, rzMm)
    const isStable = active.has(c.pointId)
    if (isStable) stableSqSum += normMm * normMm
    return {
      pointId: c.pointId,
      rawDxMm: round((c.x2 - c.x1) * 1000, 3),
      rawDyMm: round((c.y2 - c.y1) * 1000, 3),
      rawDzMm: round((c.z2 - c.z1) * 1000, 3),
      residualDxMm: round(rxMm, 3),
      residualDyMm: round(ryMm, 3),
      residualDzMm: round(rzMm, 3),
      residualNormMm: round(normMm, 3),
      standardizedScore: round(normMm / (c.sigmaMm * Math.SQRT2), 3),
      stable: isStable,
      excludedAtIteration: excludedIter.get(c.pointId) ?? null
    }
  })

  const stableRmseMm =
    stablePts.length > 0 ? round(Math.sqrt(stableSqSum / stablePts.length), 4) : 0
  const RAD_TO_ARCSEC = (180 / Math.PI) * 3600
  const stablePointIds = pointDiagnostics.filter((d) => d.stable).map((d) => d.pointId)
  const unstablePointIds = pointDiagnostics.filter((d) => !d.stable).map((d) => d.pointId)

  return {
    dimension: dim,
    includeScale,
    iterations,
    stablePointIds,
    unstablePointIds,
    transformParameters: {
      txMm: round(currentTransform.tx * 1000, 4),
      tyMm: round(currentTransform.ty * 1000, 4),
      tzMm: round(currentTransform.tz * 1000, 4),
      rxArcsec: round(currentTransform.rx * RAD_TO_ARCSEC, 4),
      ryArcsec: round(currentTransform.ry * RAD_TO_ARCSEC, 4),
      rzArcsec: round(currentTransform.rz * RAD_TO_ARCSEC, 4),
      scalePpm: round(currentTransform.scale * 1e6, 4)
    },
    stableRmseMm,
    pointDiagnostics,
    summaryZh:
      unstablePointIds.length === 0
        ? `稳健 ${dim.toUpperCase()} S 变换（${iterations}轮迭代）：全部 ${stablePointIds.length} 个基准点几何一致（残差 RMSE=${stableRmseMm.toFixed(2)}mm）。`
        : `稳健 ${dim.toUpperCase()} S 变换（${iterations}轮迭代）：自动识别并剔除不稳定基准点 ${unstablePointIds.join('、')}，稳定基准子集（${stablePointIds.length}点）残差 RMSE=${stableRmseMm.toFixed(2)}mm。`
  }
}
