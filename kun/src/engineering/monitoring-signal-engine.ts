/**
 * Monitoring Time-Series Signal Processing & Environmental Thermal/Seasonal Separation Engine
 * （工程监测时序信号滤波、阶跃接续与温变/季节回归分离引擎）
 *
 * Pure deterministic TypeScript module (zero Node-only dependencies so both Kun runtime
 * and Electron renderer visualizations can execute identical algorithms):
 * 1. Adaptive Hampel / Rolling Median Outlier Filter (k·MAD with step-edge preservation)
 * 2. Constant-Velocity Kalman Filter + Rauch-Tung-Striebel (RTS) Backward Smoother (non-uniform Δt)
 * 3. Shape-Preserving Savitzky-Golay Local Polynomial Filter (handles non-uniform timestamps)
 * 4. Step / Jump Detection & Continuous Datum Splice (re-burial / prism constant shift)
 * 5. Environmental Thermal / Seasonal / Water-Level Ridge Regression Separation
 */

export interface MonitoringSignalSample {
  /** Observation time in days (can be fractional / non-uniform). */
  day: number
  /** Observed displacement / settlement / convergence value (e.g. mm). */
  value: number
  /** Optional ISO timestamp string. */
  timestampIso?: string
  /** Optional ambient or structural temperature (°C). */
  temperatureC?: number
  /** Optional groundwater / water level (m). */
  waterLevelM?: number
}

export interface EnvironmentalReferencePoint {
  day: number
  temperatureC?: number
  waterLevelM?: number
}

// ======================= 1. Adaptive Hampel / Rolling Median Filter =======================

export interface HampelFilterOptions {
  /** Base half-window size in samples (default 3 => 7-point window). */
  halfWindow?: number
  /** MAD threshold multiplier k (default 3.0). */
  k?: number
  /** Enable adaptive window expansion in dense or flat segments (default true). */
  adaptiveWindow?: boolean
  /** Minimum robust scale floor in data units to prevent false spikes on flat plateaus (default 0.05). */
  minScaleFloor?: number
  /** Preserve true step edges instead of flagging step transitions as outliers (default true). */
  preserveSteps?: boolean
}

export interface HampelOutlierDetail {
  index: number
  day: number
  originalValue: number
  replacedValue: number
  localMedian: number
  robustSigma: number
  zScore: number
}

export interface HampelFilterResult {
  cleaned: number[]
  flags: boolean[]
  outlierIndices: number[]
  outliers: HampelOutlierDetail[]
  localMedians: number[]
  localSigmas: number[]
  outlierCount: number
  outlierRatio: number
}

const MAD_TO_SIGMA = 1.4826

function round(value: number, digits = 6): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!)
}

function madOf(values: readonly number[], med: number): number {
  if (values.length === 0) return 0
  const absDevs = values.map((v) => Math.abs(v - med))
  return medianOf(absDevs)
}

/**
 * Adaptive Hampel outlier filter that strips isolated spikes (train occlusion,
 * refraction, vibration) while preserving real deformation steps.
 */
export function applyHampelFilter(
  samples: readonly MonitoringSignalSample[],
  options?: HampelFilterOptions
): HampelFilterResult {
  const n = samples.length
  if (n === 0) {
    return {
      cleaned: [],
      flags: [],
      outlierIndices: [],
      outliers: [],
      localMedians: [],
      localSigmas: [],
      outlierCount: 0,
      outlierRatio: 0
    }
  }

  const baseHalf = Math.max(1, Math.floor(options?.halfWindow ?? 3))
  const k = options?.k ?? 3.0
  const adaptive = options?.adaptiveWindow ?? true
  const minScaleFloor = Math.max(1e-6, options?.minScaleFloor ?? 0.05)
  const preserveSteps = options?.preserveSteps ?? true

  const values = samples.map((s) => s.value)
  // Compute global first-difference MAD as a robust noise floor
  const firstDiffs: number[] = []
  for (let i = 1; i < n; i += 1) {
    firstDiffs.push(values[i]! - values[i - 1]!)
  }
  const diffMed = firstDiffs.length > 0 ? medianOf(firstDiffs) : 0
  const globalNoiseSigma =
    firstDiffs.length > 0
      ? Math.max(minScaleFloor, (MAD_TO_SIGMA * madOf(firstDiffs, diffMed)) / Math.SQRT2)
      : minScaleFloor

  const cleaned = [...values]
  const flags = Array<boolean>(n).fill(false)
  const localMedians = Array<number>(n).fill(0)
  const localSigmas = Array<number>(n).fill(0)
  const outlierIndices: number[] = []
  const outliers: HampelOutlierDetail[] = []

  for (let i = 0; i < n; i += 1) {
    let half = baseHalf
    let lo = Math.max(0, i - half)
    let hi = Math.min(n - 1, i + half)
    let win = values.slice(lo, hi + 1)
    let med = medianOf(win)
    let mad = madOf(win, med)

    // Adaptive window expansion if local window is degenerate or too sparse
    if (adaptive && mad < minScaleFloor / MAD_TO_SIGMA && half < Math.min(7, Math.floor(n / 2))) {
      const expandedHalf = Math.min(half + 2, Math.floor(n / 2))
      const expLo = Math.max(0, i - expandedHalf)
      const expHi = Math.min(n - 1, i + expandedHalf)
      const expWin = values.slice(expLo, expHi + 1)
      const expMed = medianOf(expWin)
      const expMad = madOf(expWin, expMed)
      if (expMad > mad) {
        win = expWin
        med = expMed
        mad = expMad
        lo = expLo
        hi = expHi
        half = expandedHalf
      }
    }

    const sigma = Math.max(MAD_TO_SIGMA * mad, globalNoiseSigma * 0.65, minScaleFloor)
    localMedians[i] = round(med, 6)
    localSigmas[i] = round(sigma, 6)

    const residual = Math.abs(values[i]! - med)
    const zScore = residual / sigma

    if (zScore > k) {
      // Step-edge preservation check: if consecutive neighbors on the left OR right
      // agree closely with values[i] (persistent regime shift), do NOT treat as spike!
      let isStepBoundary = false
      if (preserveSteps && n >= 5) {
        const rightGroup = values.slice(i, Math.min(n, i + Math.max(3, baseHalf)))
        const leftGroup = values.slice(Math.max(0, i - Math.max(3, baseHalf) + 1), i + 1)

        const rightConsistent =
          rightGroup.length >= 3 &&
          Math.abs(values[i]! - medianOf(rightGroup)) <= Math.max(2.0 * globalNoiseSigma, minScaleFloor * 2) &&
          Math.abs(medianOf(rightGroup) - med) > k * sigma * 0.5

        const leftConsistent =
          leftGroup.length >= 3 &&
          Math.abs(values[i]! - medianOf(leftGroup)) <= Math.max(2.0 * globalNoiseSigma, minScaleFloor * 2) &&
          Math.abs(medianOf(leftGroup) - med) > k * sigma * 0.5

        if (rightConsistent || leftConsistent) {
          isStepBoundary = true
        }
      }

      if (!isStepBoundary) {
        flags[i] = true
        // Replace with local median excluding self for unbiased substitution
        const withoutSelf = win.filter((_, idx) => lo + idx !== i)
        const replacement = withoutSelf.length > 0 ? medianOf(withoutSelf) : med
        cleaned[i] = round(replacement, 6)
        outlierIndices.push(i)
        outliers.push({
          index: i,
          day: samples[i]!.day,
          originalValue: values[i]!,
          replacedValue: cleaned[i]!,
          localMedian: round(med, 6),
          robustSigma: round(sigma, 6),
          zScore: round(zScore, 3)
        })
      }
    }
  }

  return {
    cleaned,
    flags,
    outlierIndices,
    outliers,
    localMedians,
    localSigmas,
    outlierCount: outlierIndices.length,
    outlierRatio: n > 0 ? round(outlierIndices.length / n, 6) : 0
  }
}

// ======================= 2. Step / Jump Detection & Continuous Datum Splice =======================

export interface StepJumpOptions {
  /** Half-window size on each side of candidate split (default 4). */
  halfWindow?: number
  /** Detection threshold in robust sigma units (default 4.0). */
  thresholdSigma?: number
  /** Minimum absolute jump magnitude to splice (default 0.5, e.g. mm). */
  minJumpMagnitude?: number
  /** Minimum separation in samples between two detected jumps (default 4). */
  minSeparation?: number
}

export interface DetectedStepJump {
  /** Index of first sample in the shifted post-jump segment. */
  index: number
  day: number
  timestampIso?: string
  /** Estimated step offset Δs = post - pre (subtracted from indices >= index to splice). */
  offset: number
  scoreSigma: number
  confidence: number
  reasonZh: string
}

export interface StepJumpSpliceResult {
  spliced: number[]
  jumps: DetectedStepJump[]
  totalOffsetApplied: number
}

/**
 * Detects persistent step/jump discontinuities (prism re-burial, datum shift, sensor swap)
 * by comparing local trend-extrapolated left & right windows, estimates jump offset Δs,
 * and splices the series into a continuous cumulative deformation curve.
 */
export function detectAndSpliceStepJumps(
  samples: readonly MonitoringSignalSample[],
  options?: StepJumpOptions
): StepJumpSpliceResult {
  const n = samples.length
  const values = samples.map((s) => s.value)
  const half = Math.max(3, Math.floor(options?.halfWindow ?? 4))
  const thresholdSigma = options?.thresholdSigma ?? 4.0
  const minJump = Math.max(0.05, options?.minJumpMagnitude ?? 0.5)
  const minSep = Math.max(2, Math.floor(options?.minSeparation ?? half))

  if (n < half * 2) {
    return { spliced: [...values], jumps: [], totalOffsetApplied: 0 }
  }

  // Estimate baseline incremental noise sigma via MAD of first differences
  const diffs: number[] = []
  for (let i = 1; i < n; i += 1) {
    diffs.push(values[i]! - values[i - 1]!)
  }
  const medDiff = medianOf(diffs)
  const robustDiffSigma = Math.max(0.03, (MAD_TO_SIGMA * madOf(diffs, medDiff)) / Math.SQRT2)

  // Score every interior split point k in [half, n - half]
  const candidates: Array<{ index: number; offset: number; score: number }> = []

  // Estimate exact offset using joint common-slope regression: y = a + b*(t - t_mid) + Δs * I(t >= t_k)
  // This halves variance compared to extrapolating two independent short slopes!
  const estimateCommonSlopeJump = (
    leftIdxs: readonly number[],
    rightIdxs: readonly number[],
    midDay: number
  ): { offset: number; slope: number; residMad: number } => {
    const all = [
      ...leftIdxs.map((idx) => ({ t: samples[idx]!.day - midDay, y: values[idx]!, isRight: 0 })),
      ...rightIdxs.map((idx) => ({ t: samples[idx]!.day - midDay, y: values[idx]!, isRight: 1 }))
    ]
    // Solve 3x3 normal equations for [a, b, deltaS]
    const ata = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ]
    const aty = [0, 0, 0]
    for (const pt of all) {
      const row = [1, pt.t, pt.isRight]
      for (let r = 0; r < 3; r += 1) {
        aty[r] = aty[r]! + row[r]! * pt.y
        for (let c = 0; c < 3; c += 1) {
          ata[r]![c] = ata[r]![c]! + row[r]! * row[c]!
        }
      }
    }
    ata[0]![0] = ata[0]![0]! + 1e-10
    ata[1]![1] = ata[1]![1]! + 1e-10
    ata[2]![2] = ata[2]![2]! + 1e-10
    const sol = solveLinearSystem(ata, aty)
    if (!sol) {
      const lMed = medianOf(leftIdxs.map((i) => values[i]!))
      const rMed = medianOf(rightIdxs.map((i) => values[i]!))
      return { offset: rMed - lMed, slope: 0, residMad: robustDiffSigma }
    }
    const [a, b, deltaS] = sol as [number, number, number]
    const resids = all.map((pt) => Math.abs(pt.y - (a + b * pt.t + deltaS * pt.isRight)))
    const residMad = Math.max(0.02, MAD_TO_SIGMA * medianOf(resids))
    return { offset: deltaS, slope: b, residMad }
  }

  for (let k = half; k <= n - half; k += 1) {
    const leftIdxs = Array.from({ length: half }, (_, j) => k - half + j)
    const rightIdxs = Array.from({ length: half }, (_, j) => k + j)

    const midDay = 0.5 * (samples[k - 1]!.day + samples[k]!.day)
    const joint = estimateCommonSlopeJump(leftIdxs, rightIdxs, midDay)
    const gapOffset = joint.offset
    const rawStep = values[k]! - values[k - 1]!
    const medLeft = medianOf(leftIdxs.map((idx) => values[idx]!))
    const medRight = medianOf(rightIdxs.map((idx) => values[idx]!))
    const medOffset = medRight - medLeft

    if (
      Math.sign(gapOffset) !== Math.sign(rawStep) ||
      Math.sign(gapOffset) !== Math.sign(medOffset)
    ) {
      continue
    }

    const localScale = Math.max(robustDiffSigma, joint.residMad, 0.03)
    const effectiveOffset =
      Math.abs(gapOffset) <= Math.abs(medOffset) * 1.5 ? gapOffset : medOffset
    const score = Math.abs(effectiveOffset) / localScale

    const stepDominance = Math.abs(rawStep - joint.slope * Math.max(0, samples[k]!.day - samples[k - 1]!.day))
    if (
      score >= thresholdSigma &&
      Math.abs(effectiveOffset) >= minJump &&
      stepDominance >= Math.abs(effectiveOffset) * 0.55
    ) {
      candidates.push({ index: k, offset: effectiveOffset, score })
    }
  }

  // Non-maximum suppression within minSep
  candidates.sort((a, b) => b.score - a.score)
  const selected: Array<{ index: number; offset: number; score: number }> = []
  for (const cand of candidates) {
    if (selected.some((s) => Math.abs(s.index - cand.index) < minSep)) continue
    selected.push(cand)
  }
  selected.sort((a, b) => a.index - b.index)

  // Re-estimate exact offset for each accepted jump using clean segments between jumps
  const jumps: DetectedStepJump[] = []
  const spliced = [...values]
  let cumulativeOffset = 0

  for (let j = 0; j < selected.length; j += 1) {
    const sel = selected[j]!
    const prevBound = j === 0 ? 0 : selected[j - 1]!.index
    const nextBound = j === selected.length - 1 ? n : selected[j + 1]!.index
    const lStart = Math.max(prevBound, sel.index - Math.max(half, 6))
    const rEnd = Math.min(nextBound, sel.index + Math.max(half, 6))
    const leftIdxs = Array.from({ length: sel.index - lStart }, (_, idx) => lStart + idx)
    const rightIdxs = Array.from({ length: rEnd - sel.index }, (_, idx) => sel.index + idx)

    const midDay = 0.5 * (samples[sel.index - 1]!.day + samples[sel.index]!.day)
    const joint = estimateCommonSlopeJump(leftIdxs, rightIdxs, midDay)
    const offset = round(joint.offset, 6)
    const confidence = round(Math.min(0.999, 1 - Math.exp(-0.5 * Math.max(0, sel.score - 2))), 4)

    jumps.push({
      index: sel.index,
      day: samples[sel.index]!.day,
      ...(samples[sel.index]!.timestampIso ? { timestampIso: samples[sel.index]!.timestampIso } : {}),
      offset,
      scoreSigma: round(sel.score, 2),
      confidence,
      reasonZh: `在第 ${sel.index + 1} 期（t=${samples[sel.index]!.day.toFixed(1)}d）检测到显著台阶跳变 Δs=${offset >= 0 ? '+' : ''}${offset.toFixed(3)}（${sel.score.toFixed(1)}σ），疑似测点重埋/棱镜常数变更，已自动接续消除偏移。`
    })

    cumulativeOffset += offset
    for (let idx = sel.index; idx < n; idx += 1) {
      spliced[idx] = round(spliced[idx]! - offset, 6)
    }
  }

  return {
    spliced,
    jumps,
    totalOffsetApplied: round(cumulativeOffset, 6)
  }
}

// ======================= 3. Constant-Velocity Kalman Filter + RTS Smoother =======================

export interface KalmanRtsOptions {
  /** Measurement noise std dev σ_v (auto-estimated from robust first differences if omitted). */
  measurementNoiseSigma?: number
  /** Process acceleration spectral density q (units² / day³, auto-scaled if omitted). */
  processNoiseQ?: number
  /** Initial velocity std dev prior (units / day, default 2.0). */
  initialVelocitySigma?: number
}

export interface KalmanRtsResult {
  /** Optimal RTS backward-smoothed displacements. */
  smoothed: number[]
  /** Optimal RTS backward-smoothed instantaneous deformation velocities (units / day). */
  velocity: number[]
  /** Posterior displacement uncertainty ±1σ at each epoch. */
  sigma: number[]
  /** Posterior velocity uncertainty ±1σ at each epoch. */
  velocitySigma: number[]
  /** 95% lower confidence bound of smoothed displacement. */
  lower95: number[]
  /** 95% upper confidence bound of smoothed displacement. */
  upper95: number[]
  /** Forward-only Kalman filtered displacements. */
  filtered: number[]
  /** Used measurement noise σ_v and process noise q. */
  measurementNoiseSigma: number
  processNoiseQ: number
}

type Vec2 = [number, number]
type Mat2 = [[number, number], [number, number]]

function mat2Mul(A: Mat2, B: Mat2): Mat2 {
  return [
    [A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1]],
    [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1]]
  ]
}

function mat2Transpose(A: Mat2): Mat2 {
  return [
    [A[0][0], A[1][0]],
    [A[0][1], A[1][1]]
  ]
}

function mat2Add(A: Mat2, B: Mat2): Mat2 {
  return [
    [A[0][0] + B[0][0], A[0][1] + B[0][1]],
    [A[1][0] + B[1][0], A[1][1] + B[1][1]]
  ]
}

function mat2Sub(A: Mat2, B: Mat2): Mat2 {
  return [
    [A[0][0] - B[0][0], A[0][1] - B[0][1]],
    [A[1][0] - B[1][0], A[1][1] - B[1][1]]
  ]
}

function mat2Inv(A: Mat2): Mat2 {
  const det = A[0][0] * A[1][1] - A[0][1] * A[1][0]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
    return [
      [1 / Math.max(1e-9, A[0][0]), 0],
      [0, 1 / Math.max(1e-9, A[1][1])]
    ]
  }
  const invDet = 1 / det
  return [
    [A[1][1] * invDet, -A[0][1] * invDet],
    [-A[1][0] * invDet, A[0][0] * invDet]
  ]
}

function mat2Vec(A: Mat2, v: Vec2): Vec2 {
  return [A[0][0] * v[0] + A[0][1] * v[1], A[1][0] * v[0] + A[1][1] * v[1]]
}

/**
 * Constant-velocity state-space Kalman filter with Rauch-Tung-Striebel (RTS)
 * fixed-interval backward smoother handling arbitrary non-uniform Δt_k.
 */
export function runKalmanRtsSmoother(
  samples: readonly MonitoringSignalSample[],
  options?: KalmanRtsOptions
): KalmanRtsResult {
  const n = samples.length
  if (n === 0) {
    return {
      smoothed: [],
      velocity: [],
      sigma: [],
      velocitySigma: [],
      lower95: [],
      upper95: [],
      filtered: [],
      measurementNoiseSigma: 0,
      processNoiseQ: 0
    }
  }
  if (n === 1) {
    const v0 = samples[0]!.value
    const s0 = options?.measurementNoiseSigma ?? 0.2
    return {
      smoothed: [round(v0, 6)],
      velocity: [0],
      sigma: [round(s0, 6)],
      velocitySigma: [round(options?.initialVelocitySigma ?? 1.0, 6)],
      lower95: [round(v0 - 1.96 * s0, 6)],
      upper95: [round(v0 + 1.96 * s0, 6)],
      filtered: [round(v0, 6)],
      measurementNoiseSigma: s0,
      processNoiseQ: options?.processNoiseQ ?? 0.01
    }
  }

  // Auto-estimate measurement noise from second differences when omitted
  let measSigma = options?.measurementNoiseSigma
  if (measSigma === undefined || !Number.isFinite(measSigma) || measSigma <= 0) {
    const secDiffs: number[] = []
    for (let i = 1; i < n - 1; i += 1) {
      secDiffs.push(samples[i + 1]!.value - 2 * samples[i]!.value + samples[i - 1]!.value)
    }
    const rawEst =
      secDiffs.length > 0
        ? (MAD_TO_SIGMA * madOf(secDiffs, medianOf(secDiffs))) / Math.sqrt(6)
        : 0.2
    measSigma = Math.max(0.05, rawEst)
  }
  const R = measSigma * measSigma

  // Auto-scale process acceleration density q based on signal variation and time span
  let q = options?.processNoiseQ
  if (q === undefined || !Number.isFinite(q) || q <= 0) {
    const dtArr: number[] = []
    for (let i = 1; i < n; i += 1) {
      dtArr.push(Math.max(1e-3, samples[i]!.day - samples[i - 1]!.day))
    }
    const medianDt = Math.max(0.1, medianOf(dtArr))
    // Balanced SNR so smooth trends pass unattenuated while high-frequency noise is damped
    q = Math.max(1e-5, (R * 0.08) / Math.max(0.25, medianDt * medianDt * medianDt))
  }

  const initVel =
    samples[1]!.day > samples[0]!.day
      ? (samples[1]!.value - samples[0]!.value) / (samples[1]!.day - samples[0]!.day)
      : 0
  const initVelSigma = Math.max(0.1, options?.initialVelocitySigma ?? Math.max(1.0, Math.abs(initVel) * 2))

  const xFilt: Vec2[] = []
  const PFilt: Mat2[] = []
  const xPred: Vec2[] = []
  const PPred: Mat2[] = []
  const Fs: Mat2[] = []

  // Initialize state at k = 0
  let xCurr: Vec2 = [samples[0]!.value, initVel]
  let PCurr: Mat2 = [
    [R, 0],
    [0, initVelSigma * initVelSigma]
  ]

  xPred.push([xCurr[0], xCurr[1]])
  PPred.push([
    [PCurr[0][0], PCurr[0][1]],
    [PCurr[1][0], PCurr[1][1]]
  ])
  Fs.push([
    [1, 0],
    [0, 1]
  ])
  xFilt.push([xCurr[0], xCurr[1]])
  PFilt.push([
    [PCurr[0][0], PCurr[0][1]],
    [PCurr[1][0], PCurr[1][1]]
  ])

  // Forward Kalman pass
  for (let k = 1; k < n; k += 1) {
    const dt = Math.max(1e-4, samples[k]!.day - samples[k - 1]!.day)
    const F: Mat2 = [
      [1, dt],
      [0, 1]
    ]
    const Q: Mat2 = [
      [(q * dt * dt * dt) / 3, (q * dt * dt) / 2],
      [(q * dt * dt) / 2, q * dt]
    ]

    const xp = mat2Vec(F, xCurr)
    const Pp = mat2Add(mat2Mul(mat2Mul(F, PCurr), mat2Transpose(F)), Q)

    // Measurement update: H = [1, 0]
    const z = samples[k]!.value
    const innov = z - xp[0]
    const S = Pp[0][0] + R
    const K0 = Pp[0][0] / S
    const K1 = Pp[1][0] / S

    const xu: Vec2 = [xp[0] + K0 * innov, xp[1] + K1 * innov]

    // Joseph-form stabilized covariance update: (I - KH) Pp (I - KH)^T + K R K^T
    const IKH: Mat2 = [
      [1 - K0, 0],
      [-K1, 1]
    ]
    const PuRaw = mat2Add(mat2Mul(mat2Mul(IKH, Pp), mat2Transpose(IKH)), [
      [K0 * R * K0, K0 * R * K1],
      [K1 * R * K0, K1 * R * K1]
    ])
    // Enforce exact symmetry
    const offDiag = 0.5 * (PuRaw[0][1] + PuRaw[1][0])
    const Pu: Mat2 = [
      [Math.max(1e-12, PuRaw[0][0]), offDiag],
      [offDiag, Math.max(1e-12, PuRaw[1][1])]
    ]

    Fs.push(F)
    xPred.push(xp)
    PPred.push(Pp)
    xFilt.push(xu)
    PFilt.push(Pu)
    xCurr = xu
    PCurr = Pu
  }

  // Backward RTS smoother pass
  const xSmooth: Vec2[] = Array.from({ length: n }, () => [0, 0])
  const PSmooth: Mat2[] = Array.from({ length: n }, () => [
    [0, 0],
    [0, 0]
  ])
  xSmooth[n - 1] = [...xFilt[n - 1]!]
  PSmooth[n - 1] = [
    [PFilt[n - 1]![0][0], PFilt[n - 1]![0][1]],
    [PFilt[n - 1]![1][0], PFilt[n - 1]![1][1]]
  ]

  for (let k = n - 2; k >= 0; k -= 1) {
    const Fnext = Fs[k + 1]!
    const C = mat2Mul(mat2Mul(PFilt[k]!, mat2Transpose(Fnext)), mat2Inv(PPred[k + 1]!))
    const dx: Vec2 = [
      xSmooth[k + 1]![0] - xPred[k + 1]![0],
      xSmooth[k + 1]![1] - xPred[k + 1]![1]
    ]
    const corr = mat2Vec(C, dx)
    xSmooth[k] = [xFilt[k]![0] + corr[0], xFilt[k]![1] + corr[1]]

    const dP = mat2Sub(PSmooth[k + 1]!, PPred[k + 1]!)
    const PsRaw = mat2Add(PFilt[k]!, mat2Mul(mat2Mul(C, dP), mat2Transpose(C)))
    const off = 0.5 * (PsRaw[0][1] + PsRaw[1][0])
    PSmooth[k] = [
      [Math.max(1e-12, PsRaw[0][0]), off],
      [off, Math.max(1e-12, PsRaw[1][1])]
    ]
  }

  const smoothed = xSmooth.map((x) => round(x[0], 6))
  const velocity = xSmooth.map((x) => round(x[1], 6))
  const sigma = PSmooth.map((P) => round(Math.sqrt(Math.max(0, P[0][0])), 6))
  const velocitySigma = PSmooth.map((P) => round(Math.sqrt(Math.max(0, P[1][1])), 6))
  const lower95 = smoothed.map((v, i) => round(v - 1.96 * sigma[i]!, 6))
  const upper95 = smoothed.map((v, i) => round(v + 1.96 * sigma[i]!, 6))
  const filtered = xFilt.map((x) => round(x[0], 6))

  return {
    smoothed,
    velocity,
    sigma,
    velocitySigma,
    lower95,
    upper95,
    filtered,
    measurementNoiseSigma: round(measSigma, 6),
    processNoiseQ: round(q, 8)
  }
}

// ======================= 4. Savitzky-Golay Shape-Preserving Filter =======================

export interface SavitzkyGolayOptions {
  /** Odd window size >= 5 (default 7). */
  windowSize?: number
  /** Polynomial degree in [2, 4] (default 2). */
  polyOrder?: number
}

export interface SavitzkyGolayResult {
  smoothed: number[]
  derivative: number[]
  windowSize: number
  polyOrder: number
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length
  const aug = matrix.map((row, i) => [...row, rhs[i]!])

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxAbs = Math.abs(aug[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const cand = Math.abs(aug[r]![col]!)
      if (cand > maxAbs) {
        maxAbs = cand
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-14) return null
    if (pivotRow !== col) {
      const tmp = aug[col]!
      aug[col] = aug[pivotRow]!
      aug[pivotRow] = tmp
    }
    const pivot = aug[col]![col]!
    for (let j = col; j <= n; j += 1) aug[col]![j] = aug[col]![j]! / pivot
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = aug[r]![col]!
      if (factor === 0) continue
      for (let j = col; j <= n; j += 1) {
        aug[r]![j] = aug[r]![j]! - factor * aug[col]![j]!
      }
    }
  }
  return aug.map((row) => row[n]!)
}

/**
 * Local polynomial Savitzky-Golay shape-preserving smoother supporting both uniform
 * and irregular observation timestamps. Preserves peaks, inflection points, and quadratic/cubic curvature.
 */
export function applySavitzkyGolayFilter(
  samples: readonly MonitoringSignalSample[],
  options?: SavitzkyGolayOptions
): SavitzkyGolayResult {
  const n = samples.length
  const reqWin = Math.max(5, Math.floor(options?.windowSize ?? 7))
  const oddWin = reqWin % 2 === 1 ? reqWin : reqWin + 1
  const winSize = Math.min(oddWin, n % 2 === 1 ? n : Math.max(1, n - 1))
  const polyOrder = Math.max(1, Math.min(options?.polyOrder ?? 2, winSize - 1, 4))

  if (n === 0) return { smoothed: [], derivative: [], windowSize: winSize, polyOrder }
  if (n < 3 || winSize < 3) {
    return {
      smoothed: samples.map((s) => round(s.value, 6)),
      derivative: samples.map(() => 0),
      windowSize: winSize,
      polyOrder
    }
  }

  const half = Math.floor(winSize / 2)
  const smoothed = Array<number>(n).fill(0)
  const derivative = Array<number>(n).fill(0)
  const cols = polyOrder + 1

  for (let i = 0; i < n; i += 1) {
    let start = i - half
    let end = i + half
    if (start < 0) {
      end = Math.min(n - 1, end - start)
      start = 0
    }
    if (end >= n) {
      start = Math.max(0, start - (end - (n - 1)))
      end = n - 1
    }

    const tCenter = samples[i]!.day
    let maxSpan = 0
    for (let j = start; j <= end; j += 1) {
      maxSpan = Math.max(maxSpan, Math.abs(samples[j]!.day - tCenter))
    }
    const scaleT = maxSpan > 1e-6 ? maxSpan : 1

    const ata = Array.from({ length: cols }, () => Array<number>(cols).fill(0))
    const aty = Array<number>(cols).fill(0)

    for (let j = start; j <= end; j += 1) {
      const u = (samples[j]!.day - tCenter) / scaleT
      const y = samples[j]!.value
      const row = Array<number>(cols).fill(1)
      for (let p = 1; p < cols; p += 1) {
        row[p] = row[p - 1]! * u
      }
      for (let r = 0; r < cols; r += 1) {
        aty[r] = aty[r]! + row[r]! * y
        for (let c = r; c < cols; c += 1) {
          ata[r]![c] = ata[r]![c]! + row[r]! * row[c]!
        }
      }
    }
    for (let r = 0; r < cols; r += 1) {
      ata[r]![r] = ata[r]![r]! + 1e-10
      for (let c = 0; c < r; c += 1) {
        ata[r]![c] = ata[c]![r]!
      }
    }

    const coeffs = solveLinearSystem(ata, aty)
    if (coeffs) {
      smoothed[i] = round(coeffs[0]!, 6)
      derivative[i] = round((coeffs[1] ?? 0) / scaleT, 6)
    } else {
      smoothed[i] = round(samples[i]!.value, 6)
      derivative[i] = 0
    }
  }

  return { smoothed, derivative, windowSize: winSize, polyOrder }
}

// ======================= 5. Thermal / Seasonal Ridge Regression Separation =======================

export interface ThermalSeparationOptions {
  /** Optional external environmental time series to align via linear interpolation. */
  environmentalSeries?: readonly EnvironmentalReferencePoint[]
  /** Ridge regularization parameter λ on environmental/harmonic weights (default 1e-3). */
  ridgeLambda?: number
  /** Annual period in days (default 365.25). */
  seasonalPeriodDays?: number
  /** Include annual sin/cos harmonic terms (auto true when span >= 45 days). */
  includeHarmonics?: boolean
  /** Include water-level regression term when water-level data is present (default true). */
  includeWaterLevel?: boolean
}

export interface ThermalSeparationResult {
  /** Aligned temperature (°C) per observation epoch (null if unavailable). */
  alignedTemperatureC: Array<number | null>
  /** Aligned water level (m) per observation epoch (null if unavailable). */
  alignedWaterLevelM: Array<number | null>
  /** Estimated apparent thermal + seasonal + water-level movement (anchored to 0 at epoch 0). */
  apparentThermalComponent: number[]
  /** Net structural / mechanical deformation = observed - apparentThermalComponent. */
  netMechanicalDeformation: number[]
  /** Fitted full model values (mechanical trend + environmental component). */
  fittedTotal: number[]
  /** Regression coefficients. */
  coefficients: {
    alphaTempMmPerC: number
    betaDeltaTempMmPerC: number
    harmonicSinMm: number
    harmonicCosMm: number
    seasonalAmplitudeMm: number
    gammaWaterMmPerM: number
  }
  /** R² of environmental + trend explanation. */
  rSquared: number
  /** Percentage of total variance attributed to thermal/seasonal effects. */
  thermalVarianceSharePct: number
  /** Whether temperature/seasonal model was actually fitted. */
  fitted: boolean
  summaryZh: string
}

function interpolateEnvValue(
  sortedEnv: readonly EnvironmentalReferencePoint[],
  targetDay: number,
  getter: (pt: EnvironmentalReferencePoint) => number | undefined
): number | null {
  const valid = sortedEnv.filter((pt) => {
    const v = getter(pt)
    return v !== undefined && Number.isFinite(v)
  })
  if (valid.length === 0) return null
  if (targetDay <= valid[0]!.day) return getter(valid[0]!)!
  if (targetDay >= valid[valid.length - 1]!.day) return getter(valid[valid.length - 1]!)!

  let lo = 0
  let hi = valid.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (valid[mid]!.day <= targetDay) lo = mid
    else hi = mid
  }
  const a = valid[lo]!
  const b = valid[hi]!
  const span = b.day - a.day
  if (Math.abs(span) < 1e-9) return getter(a)!
  const ratio = (targetDay - a.day) / span
  return getter(a)! * (1 - ratio) + getter(b)! * ratio
}

/**
 * Separates apparent thermal / seasonal / groundwater movement from net structural deformation
 * via joint ridge regression:
 *   y(t) = c0 + d1*t + d2*ln(1+t) + α*T(t) + β*ΔT(t) + a*sin(2πt/365.25) + b*cos(2πt/365.25) + γ*W(t)
 * Mechanical trend nuisance terms prevent structural drift from leaking into thermal weights;
 * subtracting ONLY the environmental basis yields the clean net structural deformation s_mech(t).
 */
export function separateThermalSeasonalDeformation(
  samples: readonly MonitoringSignalSample[],
  options?: ThermalSeparationOptions
): ThermalSeparationResult {
  const n = samples.length
  if (n === 0) {
    return {
      alignedTemperatureC: [],
      alignedWaterLevelM: [],
      apparentThermalComponent: [],
      netMechanicalDeformation: [],
      fittedTotal: [],
      coefficients: {
        alphaTempMmPerC: 0,
        betaDeltaTempMmPerC: 0,
        harmonicSinMm: 0,
        harmonicCosMm: 0,
        seasonalAmplitudeMm: 0,
        gammaWaterMmPerM: 0
      },
      rSquared: 0,
      thermalVarianceSharePct: 0,
      fitted: false,
      summaryZh: '无有效观测样本，未执行温变/季节回归分离。'
    }
  }

  const sortedEnv = [...(options?.environmentalSeries ?? [])].sort((a, b) => a.day - b.day)
  const alignedTemp: Array<number | null> = samples.map((s) =>
    s.temperatureC !== undefined && Number.isFinite(s.temperatureC)
      ? s.temperatureC
      : interpolateEnvValue(sortedEnv, s.day, (p) => p.temperatureC)
  )
  const alignedWater: Array<number | null> = samples.map((s) =>
    s.waterLevelM !== undefined && Number.isFinite(s.waterLevelM)
      ? s.waterLevelM
      : interpolateEnvValue(sortedEnv, s.day, (p) => p.waterLevelM)
  )

  const hasTemp = alignedTemp.every((v) => v !== null) && new Set(alignedTemp).size > 1
  const hasWater =
    (options?.includeWaterLevel ?? true) &&
    alignedWater.every((v) => v !== null) &&
    new Set(alignedWater).size > 1
  const t0 = samples[0]!.day
  const spanDays = Math.max(0, samples[n - 1]!.day - t0)
  const period = Math.max(30, options?.seasonalPeriodDays ?? 365.25)
  // Avoid harmonic-vs-trend collinearity on sub-half-year windows when direct temperature is already available
  const useHarmonics =
    options?.includeHarmonics ?? (hasTemp ? spanDays >= period * 0.5 : spanDays >= 120)

  if (n < 5 || (!hasTemp && !hasWater && !useHarmonics)) {
    const raw = samples.map((s) => round(s.value, 6))
    return {
      alignedTemperatureC: alignedTemp,
      alignedWaterLevelM: alignedWater,
      apparentThermalComponent: samples.map(() => 0),
      netMechanicalDeformation: raw,
      fittedTotal: raw,
      coefficients: {
        alphaTempMmPerC: 0,
        betaDeltaTempMmPerC: 0,
        harmonicSinMm: 0,
        harmonicCosMm: 0,
        seasonalAmplitudeMm: 0,
        gammaWaterMmPerM: 0
      },
      rSquared: 0,
      thermalVarianceSharePct: 0,
      fitted: false,
      summaryZh: '样本期数不足或缺少气温/水位同步记录且时序跨度不足 45 天，保持原始序列作为结构净变形。'
    }
  }

  // Feature registry
  type FeatureSpec = { key: string; isEnvironmental: boolean; values: number[]; refValue: number }
  const features: FeatureSpec[] = []

  // Mechanical nuisance trend basis (protects real monotonic settlement/heave from leaking into thermal weights)
  features.push({
    key: 'intercept',
    isEnvironmental: false,
    values: samples.map(() => 1),
    refValue: 1
  })
  const normSpan = Math.max(1, spanDays)
  features.push({
    key: 'trendLinear',
    isEnvironmental: false,
    values: samples.map((s) => (s.day - t0) / normSpan),
    refValue: 0
  })
  if (n >= 10) {
    features.push({
      key: 'trendLog',
      isEnvironmental: false,
      values: samples.map((s) => Math.log1p(Math.max(0, s.day - t0)) / Math.log1p(normSpan)),
      refValue: 0
    })
  }

  if (hasTemp) {
    const temps = alignedTemp as number[]
    const tRef = temps[0]!
    const dTemps = temps.map((t, idx) => (idx === 0 ? 0 : t - temps[idx - 1]!))
    features.push({
      key: 'temp',
      isEnvironmental: true,
      values: temps.map((t) => t - tRef),
      refValue: 0
    })
    if (n >= 8 && dTemps.some((d) => Math.abs(d) > 1e-6)) {
      features.push({
        key: 'deltaTemp',
        isEnvironmental: true,
        values: dTemps,
        refValue: 0
      })
    }
  }

  if (useHarmonics) {
    const omega = (2 * Math.PI) / period
    const sin0 = Math.sin(omega * t0)
    const cos0 = Math.cos(omega * t0)
    features.push({
      key: 'harmSin',
      isEnvironmental: true,
      values: samples.map((s) => Math.sin(omega * s.day) - sin0),
      refValue: 0
    })
    features.push({
      key: 'harmCos',
      isEnvironmental: true,
      values: samples.map((s) => Math.cos(omega * s.day) - cos0),
      refValue: 0
    })
  }

  if (hasWater) {
    const waters = alignedWater as number[]
    const wRef = waters[0]!
    features.push({
      key: 'water',
      isEnvironmental: true,
      values: waters.map((w) => w - wRef),
      refValue: 0
    })
  }

  const p = features.length
  const lambda = Math.max(1e-8, options?.ridgeLambda ?? 1e-3)
  const xtx = Array.from({ length: p }, () => Array<number>(p).fill(0))
  const xty = Array<number>(p).fill(0)

  for (let i = 0; i < n; i += 1) {
    const y = samples[i]!.value
    for (let r = 0; r < p; r += 1) {
      const xr = features[r]!.values[i]!
      xty[r] = xty[r]! + xr * y
      for (let c = r; c < p; c += 1) {
        xtx[r]![c] = xtx[r]![c]! + xr * features[c]!.values[i]!
      }
    }
  }
  for (let r = 0; r < p; r += 1) {
    for (let c = 0; c < r; c += 1) {
      xtx[r]![c] = xtx[c]![r]!
    }
    if (features[r]!.key !== 'intercept') {
      // Scale penalty softly for environmental features to guarantee invertibility even when T(t) and sin(ωt) correlate
      xtx[r]![r] = xtx[r]![r]! + (features[r]!.isEnvironmental ? lambda : lambda * 0.1)
    }
  }

  const beta = solveLinearSystem(xtx, xty) ?? Array<number>(p).fill(0)
  const coeffOf = (key: string): number => {
    const idx = features.findIndex((f) => f.key === key)
    return idx >= 0 ? beta[idx]! : 0
  }

  const apparentThermal: number[] = []
  const netMech: number[] = []
  const fittedTotal: number[] = []

  for (let i = 0; i < n; i += 1) {
    let envVal = 0
    let totalVal = 0
    for (let r = 0; r < p; r += 1) {
      const contrib = beta[r]! * features[r]!.values[i]!
      totalVal += contrib
      if (features[r]!.isEnvironmental) {
        envVal += contrib
      }
    }
    apparentThermal.push(round(envVal, 6))
    netMech.push(round(samples[i]!.value - envVal, 6))
    fittedTotal.push(round(totalVal, 6))
  }

  // Goodness of fit & variance share
  const meanY = samples.reduce((s, pt) => s + pt.value, 0) / n
  const meanEnv = apparentThermal.reduce((s, v) => s + v, 0) / n
  let sst = 0
  let sse = 0
  let varEnv = 0
  for (let i = 0; i < n; i += 1) {
    sst += (samples[i]!.value - meanY) ** 2
    sse += (samples[i]!.value - fittedTotal[i]!) ** 2
    varEnv += (apparentThermal[i]! - meanEnv) ** 2
  }
  const rSquared = sst > 1e-12 ? round(Math.max(0, Math.min(1, 1 - sse / sst)), 4) : 1
  const thermalVarianceSharePct =
    sst > 1e-12 ? round(Math.min(100, (varEnv / sst) * 100), 2) : 0

  const alphaTemp = round(coeffOf('temp'), 5)
  const betaDeltaTemp = round(coeffOf('deltaTemp'), 5)
  const harmSin = round(coeffOf('harmSin'), 5)
  const harmCos = round(coeffOf('harmCos'), 5)
  const seasonalAmplitude = round(Math.hypot(harmSin, harmCos), 5)
  const gammaWater = round(coeffOf('water'), 5)

  const parts: string[] = []
  if (hasTemp) parts.push(`温度敏感系数 α=${alphaTemp.toFixed(4)} mm/℃`)
  if (useHarmonics) parts.push(`年周期谐波幅值 A=${seasonalAmplitude.toFixed(3)} mm`)
  if (hasWater) parts.push(`水位系数 γ=${gammaWater.toFixed(4)} mm/m`)

  return {
    alignedTemperatureC: alignedTemp.map((v) => (v === null ? null : round(v, 3))),
    alignedWaterLevelM: alignedWater.map((v) => (v === null ? null : round(v, 3))),
    apparentThermalComponent: apparentThermal,
    netMechanicalDeformation: netMech,
    fittedTotal,
    coefficients: {
      alphaTempMmPerC: alphaTemp,
      betaDeltaTempMmPerC: betaDeltaTemp,
      harmonicSinMm: harmSin,
      harmonicCosMm: harmCos,
      seasonalAmplitudeMm: seasonalAmplitude,
      gammaWaterMmPerM: gammaWater
    },
    rSquared,
    thermalVarianceSharePct,
    fitted: true,
    summaryZh: `温变/季节岭回归分离完成（R²=${rSquared.toFixed(3)}，环境视变形方差占比 ${thermalVarianceSharePct.toFixed(1)}%）：${parts.join('，')}。`
  }
}

// ======================= 6. Full Unified Signal Pipeline =======================

export interface MonitoringSignalPipelineInput {
  pointId?: string
  samples: readonly MonitoringSignalSample[]
  hampel?: HampelFilterOptions
  stepJump?: StepJumpOptions & { enabled?: boolean }
  kalman?: KalmanRtsOptions
  savitzkyGolay?: SavitzkyGolayOptions
  thermal?: ThermalSeparationOptions
}

export interface MonitoringSignalPipelineResult {
  pointId: string
  sampleCount: number
  days: number[]
  timestamps: Array<string | undefined>
  raw: number[]
  hampel: HampelFilterResult
  stepSplice: StepJumpSpliceResult
  kalmanRts: KalmanRtsResult
  savitzkyGolay: SavitzkyGolayResult
  thermalSeparation: ThermalSeparationResult
  /** Recommended final clean structural deformation curve (Hampel -> Step Splice -> Thermal Removed -> Kalman RTS). */
  netSmoothedDeformation: number[]
}

export function runMonitoringSignalPipeline(
  input: MonitoringSignalPipelineInput
): MonitoringSignalPipelineResult {
  const sorted = [...input.samples].sort((a, b) => a.day - b.day)
  const pointId = input.pointId?.trim() || 'P-01'

  const hampel = applyHampelFilter(sorted, input.hampel)
  const afterHampel: MonitoringSignalSample[] = sorted.map((s, i) => ({
    ...s,
    value: hampel.cleaned[i]!
  }))

  const stepEnabled = input.stepJump?.enabled ?? true
  const stepSplice = stepEnabled
    ? detectAndSpliceStepJumps(afterHampel, input.stepJump)
    : { spliced: afterHampel.map((s) => s.value), jumps: [], totalOffsetApplied: 0 }

  const afterSplice: MonitoringSignalSample[] = sorted.map((s, i) => ({
    ...s,
    value: stepSplice.spliced[i]!
  }))

  const kalmanRts = runKalmanRtsSmoother(afterSplice, input.kalman)
  const savitzkyGolay = applySavitzkyGolayFilter(afterSplice, input.savitzkyGolay)
  const thermalSeparation = separateThermalSeasonalDeformation(afterSplice, input.thermal)

  // Final net structural smoothed deformation: run Kalman-RTS on thermal-removed series if thermal fitted
  const netSmoothedDeformation = thermalSeparation.fitted
    ? runKalmanRtsSmoother(
        sorted.map((s, i) => ({ ...s, value: thermalSeparation.netMechanicalDeformation[i]! })),
        input.kalman
      ).smoothed
    : kalmanRts.smoothed

  return {
    pointId,
    sampleCount: sorted.length,
    days: sorted.map((s) => s.day),
    timestamps: sorted.map((s) => s.timestampIso),
    raw: sorted.map((s) => s.value),
    hampel,
    stepSplice,
    kalmanRts,
    savitzkyGolay,
    thermalSeparation,
    netSmoothedDeformation
  }
}
