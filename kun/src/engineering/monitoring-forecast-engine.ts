/**
 * Bidirectional Multi-Model Settlement / Heave Trend Forecasting Engine
 * （沉降/隆起双向多模型时序预测、留尾交叉验证择优与触警倒计时引擎）
 *
 * Implements 7 parallel forecasting models with bidirectional support (both negative
 * settlement AND positive heave / uplift without any zero-clipping):
 * 1. Grey Model GM(1,1) — with step-ratio check λ_k ∈ (e^(-2/(n+1)), e^(2/(n+1))),
 *    posterior variance ratio C, small-error probability P, and 4-tier accuracy grade
 *    (好 / 合格 / 勉强 / 不合格)
 * 2. Grey Verhulst (S-curve / saturation)
 * 3. Asaoka Method (浅冈法 — equal-interval resampling + S_k = β0 + β1·S_{k-1})
 * 4. Hyperbolic Model (bidirectional asymptotic)
 * 5. Exponential / Three-Point Model (bidirectional asymptotic)
 * 6. Logistic / Gompertz S-Curve Model
 * 7. Damped Holt-Winters Linear Trend Extrapolation
 *
 * Outputs 7/15/30-day (or custom horizon) forecast curves, 95% confidence bands,
 * holdout cross-validation model selection table (RMSE / R² / AIC), and estimated
 * countdown days until yellow / orange / red alarm thresholds.
 */

export type ForecastModelId =
  | 'gm11'
  | 'grey-verhulst'
  | 'asaoka'
  | 'hyperbolic'
  | 'exponential'
  | 'logistic-gompertz'
  | 'damped-holt-winters'

export type GreyAccuracyGradeZh = '好' | '合格' | '勉强' | '不合格'

export interface ForecastSample {
  day: number
  /** Signed cumulative deformation in mm (negative = settlement, positive = heave, or any convention). */
  value: number
  timestampIso?: string
}

export interface ForecastAlarmThresholds {
  /** Yellow warning threshold magnitude (mm, positive number). */
  yellow?: number
  /** Orange warning threshold magnitude (mm, positive number). */
  orange?: number
  /** Red alarm threshold magnitude (mm, positive number). */
  red?: number
}

export interface ForecastPoint {
  day: number
  horizonDays: number
  predicted: number
  lower95: number
  upper95: number
}

export interface GreyModelDiagnostics {
  developmentCoeffA: number
  greyActionB: number
  shiftOffset: number
  stepRatioMin: number
  stepRatioMax: number
  stepRatioLowerBound: number
  stepRatioUpperBound: number
  stepRatioPassed: boolean
  posteriorVarianceRatioC: number
  smallErrorProbabilityP: number
  accuracyGradeZh: GreyAccuracyGradeZh
}

export interface SingleModelForecastResult {
  modelId: ForecastModelId
  modelLabelZh: string
  modelLabelEn: string
  formulaText: string
  converged: boolean
  parameterCount: number
  parameters: Record<string, number>
  fittedValues: number[]
  trainRmse: number
  holdoutRmse: number
  rSquared: number
  aic: number
  residualSigma: number
  asymptoticLimitMm: number | null
  horizonForecasts: ForecastPoint[]
  dailyCurve: ForecastPoint[]
  greyDiagnostics?: GreyModelDiagnostics
  subtype?: string
}

export interface ThresholdCountdownItem {
  level: 'yellow' | 'orange' | 'red'
  thresholdMm: number
  alreadyExceeded: boolean
  /** Estimated days from latest observation until mean forecast hits threshold, or null if not reached within scan horizon. */
  daysUntilHit: number | null
  /** Conservative earliest days until 95% outer bound hits threshold, or null. */
  conservativeDaysUntilHit: number | null
  predictedDayOfHit: number | null
}

export interface MultiModelForecastInput {
  pointId?: string
  samples: readonly ForecastSample[]
  /** Forecast horizons in days from last sample (default [7, 15, 30]). */
  horizonsDays?: readonly number[]
  /** Number of tail samples reserved for holdout cross-validation (auto if omitted). */
  holdoutCount?: number
  /** Optional alarm thresholds for countdown estimation. */
  thresholds?: ForecastAlarmThresholds
  /** Maximum scan horizon in days for alarm threshold countdown (default 365). */
  maxCountdownDays?: number
  /** Preferred model or 'auto-best' (default 'auto-best'). */
  preferredModel?: ForecastModelId | 'auto-best'
}

export interface MultiModelForecastResult {
  pointId: string
  sampleCount: number
  holdoutCount: number
  latestDay: number
  latestValue: number
  /** Detected dominant deformation direction without clipping opposite signs. */
  direction: 'settlement' | 'heave' | 'stable'
  selectedModelId: ForecastModelId
  selectedModel: SingleModelForecastResult
  models: SingleModelForecastResult[]
  horizonSummary: Array<{
    horizonDays: number
    day: number
    predicted: number
    lower95: number
    upper95: number
  }>
  thresholdCountdown: ThresholdCountdownItem[]
  summaryZh: string
}

function round(value: number, digits = 5): number {
  if (!Number.isFinite(value)) return 0
  const f = 10 ** digits
  return Math.round((value + Number.EPSILON) * f) / f
}

function computeStats(actual: readonly number[], predicted: readonly number[], kParams: number): {
  rmse: number
  r2: number
  aic: number
  sigma: number
} {
  const n = Math.min(actual.length, predicted.length)
  if (n === 0) return { rmse: 0, r2: 0, aic: 0, sigma: 0 }
  const meanY = actual.reduce((s, v) => s + v, 0) / n
  let sse = 0
  let sst = 0
  for (let i = 0; i < n; i += 1) {
    const err = actual[i]! - predicted[i]!
    sse += err * err
    sst += (actual[i]! - meanY) ** 2
  }
  const mse = sse / n
  const rmse = Math.sqrt(mse)
  const r2 = sst > 1e-12 ? Math.max(-1, Math.min(1, 1 - sse / sst)) : sse < 1e-12 ? 1 : 0
  const safeMse = Math.max(mse, 1e-12)
  const aic = n * Math.log(safeMse) + 2 * kParams
  const dof = Math.max(1, n - kParams)
  const sigma = Math.sqrt(sse / dof)
  return {
    rmse: round(rmse, 5),
    r2: round(r2, 5),
    aic: round(aic, 4),
    sigma: round(sigma, 5)
  }
}

function resampleEqualInterval(
  samples: readonly ForecastSample[],
  targetCount?: number
): { days: number[]; values: number[]; dt: number; t0: number } {
  const n = samples.length
  const t0 = samples[0]!.day
  const tEnd = samples[n - 1]!.day
  const m = Math.max(4, targetCount ?? n)
  const dt = Math.max(1e-6, (tEnd - t0) / (m - 1))
  const days: number[] = []
  const values: number[] = []

  let cursor = 0
  for (let i = 0; i < m; i += 1) {
    const t = i === m - 1 ? tEnd : t0 + i * dt
    while (cursor < n - 2 && samples[cursor + 1]!.day < t) {
      cursor += 1
    }
    const a = samples[cursor]!
    const b = samples[Math.min(n - 1, cursor + 1)]!
    const span = b.day - a.day
    const val = span > 1e-9 ? a.value + ((t - a.day) / span) * (b.value - a.value) : a.value
    days.push(t)
    values.push(val)
  }
  return { days, values, dt, t0 }
}

function solve2x2(
  a11: number,
  a12: number,
  a21: number,
  a22: number,
  b1: number,
  b2: number
): [number, number] | null {
  const det = a11 * a22 - a12 * a21
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null
  return [(a22 * b1 - a12 * b2) / det, (-a21 * b1 + a11 * b2) / det]
}

function solveOls2(xs: readonly number[], ys: readonly number[]): { b0: number; b1: number } | null {
  const n = xs.length
  if (n < 2) return null
  let sx = 0
  let sy = 0
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i += 1) {
    sx += xs[i]!
    sy += ys[i]!
    sxx += xs[i]! * xs[i]!
    sxy += xs[i]! * ys[i]!
  }
  const sol = solve2x2(n, sx, sx, sxx, sy, sxy)
  if (!sol) return null
  return { b0: sol[0], b1: sol[1] }
}

interface InternalModelFit {
  modelId: ForecastModelId
  modelLabelZh: string
  modelLabelEn: string
  formulaText: string
  converged: boolean
  parameterCount: number
  parameters: Record<string, number>
  asymptoticLimitMm: number | null
  predictAtDay: (day: number) => number
  greyDiagnostics?: GreyModelDiagnostics
  subtype?: string
}

// ======================= Model 1: Grey Model GM(1,1) =======================

function fitGm11Internal(samples: readonly ForecastSample[]): InternalModelFit {
  const eq = resampleEqualInterval(samples, Math.max(5, samples.length))
  const n = eq.values.length
  const lowerBound = Math.exp(-2 / (n + 1))
  const upperBound = Math.exp(2 / (n + 1))

  // Find minimal translation shift c so shifted series x0' = x0 + c is strictly positive
  // AND satisfies Deng Julong step-ratio admissibility λ_k ∈ (e^(-2/(n+1)), e^(2/(n+1)))
  const minVal = Math.min(...eq.values)
  const maxVal = Math.max(...eq.values)
  const spanVal = Math.max(1, maxVal - minVal)
  let shift = Math.max(0, -minVal) + spanVal * 0.25 + 1.0

  const evalStepRatios = (c: number): { minL: number; maxL: number; ok: boolean } => {
    let minL = Number.POSITIVE_INFINITY
    let maxL = Number.NEGATIVE_INFINITY
    for (let k = 1; k < n; k += 1) {
      const prev = eq.values[k - 1]! + c
      const curr = eq.values[k]! + c
      if (prev <= 1e-9 || curr <= 1e-9) return { minL: 0, maxL: Infinity, ok: false }
      const lam = prev / curr
      if (lam < minL) minL = lam
      if (lam > maxL) maxL = lam
    }
    return { minL, maxL, ok: minL > lowerBound && maxL < upperBound }
  }

  let sr = evalStepRatios(shift)
  if (!sr.ok) {
    // Increase shift gradually until step-ratio admissibility is satisfied
    for (let iter = 0; iter < 40 && !sr.ok; iter += 1) {
      shift += spanVal * (0.5 * 1.35 ** iter)
      sr = evalStepRatios(shift)
    }
  }

  const x0 = eq.values.map((v) => v + shift)
  const x1: number[] = []
  let acc = 0
  for (let k = 0; k < n; k += 1) {
    acc += x0[k]!
    x1.push(acc)
  }

  // Construct B = [-z1_k, 1], Y = [x0_k] for k = 1..n-1
  let b11 = 0
  let b12 = 0
  let b22 = 0
  let y1 = 0
  let y2 = 0
  for (let k = 1; k < n; k += 1) {
    const z1 = 0.5 * (x1[k]! + x1[k - 1]!)
    const col0 = -z1
    const col1 = 1
    b11 += col0 * col0
    b12 += col0 * col1
    b22 += col1 * col1
    y1 += col0 * x0[k]!
    y2 += col1 * x0[k]!
  }

  const sol = solve2x2(b11, b12, b12, b22, y1, y2)
  const a = sol ? Math.max(-0.5, Math.min(0.5, sol[0])) : 0
  const b = sol ? sol[1] : x0[0]!

  const predictStepIndex = (u: number): number => {
    if (u <= 0) return x0[0]! - shift
    if (Math.abs(a) < 1e-7) {
      return b - shift
    }
    const x1At = (k: number): number => (x0[0]! - b / a) * Math.exp(-a * k) + b / a
    return x1At(u) - x1At(u - 1) - shift
  }

  const predictAtDay = (day: number): number => {
    const u = (day - eq.t0) / eq.dt
    return predictStepIndex(u)
  }

  // Posterior variance ratio C and small-error probability P on observed samples
  const residuals = samples.map((s) => s.value - predictAtDay(s.day))
  const meanY = samples.reduce((s, p) => s + p.value, 0) / samples.length
  const meanE = residuals.reduce((s, e) => s + e, 0) / residuals.length
  const s1 = Math.sqrt(
    samples.reduce((s, p) => s + (p.value - meanY) ** 2, 0) / Math.max(1, samples.length)
  )
  const s2 = Math.sqrt(
    residuals.reduce((s, e) => s + (e - meanE) ** 2, 0) / Math.max(1, residuals.length)
  )
  const C = s1 > 1e-9 ? s2 / s1 : s2 < 1e-9 ? 0 : 1
  const thresholdP = 0.6745 * s1
  const smallErrCount = residuals.filter((e) => Math.abs(e - meanE) < Math.max(1e-9, thresholdP)).length
  const P = smallErrCount / Math.max(1, residuals.length)

  const accuracyGradeZh: GreyAccuracyGradeZh =
    P >= 0.95 && C <= 0.35
      ? '好'
      : P >= 0.8 && C <= 0.5
        ? '合格'
        : P >= 0.7 && C <= 0.65
          ? '勉强'
          : '不合格'

  return {
    modelId: 'gm11',
    modelLabelZh: '灰色模型 GM(1,1)',
    modelLabelEn: 'Grey Model GM(1,1)',
    formulaText: `x̂(1)(k+1) = ${(x0[0]! - (Math.abs(a) > 1e-7 ? b / a : 0)).toFixed(2)}·e^(${(-a).toFixed(4)}k) + ${(Math.abs(a) > 1e-7 ? b / a : b).toFixed(2)} (平移量 c=${shift.toFixed(2)})`,
    converged: Boolean(sol),
    parameterCount: 2,
    parameters: { a: round(a, 6), b: round(b, 5), shift: round(shift, 4), dt: round(eq.dt, 4) },
    asymptoticLimitMm: null,
    predictAtDay,
    greyDiagnostics: {
      developmentCoeffA: round(a, 6),
      greyActionB: round(b, 5),
      shiftOffset: round(shift, 4),
      stepRatioMin: round(sr.minL, 5),
      stepRatioMax: round(sr.maxL, 5),
      stepRatioLowerBound: round(lowerBound, 5),
      stepRatioUpperBound: round(upperBound, 5),
      stepRatioPassed: sr.ok,
      posteriorVarianceRatioC: round(C, 4),
      smallErrorProbabilityP: round(P, 4),
      accuracyGradeZh
    }
  }
}

// ======================= Model 2: Grey Verhulst (S-curve / Saturation) =======================

function fitGreyVerhulstInternal(samples: readonly ForecastSample[]): InternalModelFit {
  const eq = resampleEqualInterval(samples, Math.max(6, samples.length))
  const n = eq.values.length
  const y0 = eq.values[0]!
  const yEnd = eq.values[n - 1]!
  const sign = yEnd - y0 < 0 ? -1 : 1

  // Map cumulative series onto strictly positive monotone direction with small positive floor eps
  const aligned = eq.values.map((v) => (v - y0) * sign)
  const minA = Math.min(...aligned)
  const eps = Math.max(0.2, -minA + 0.2)
  const x = aligned.map((v) => v + eps)

  // Continuous-time Grey Verhulst ODE: dx/dt + a*x = b*x^2
  // Discretized: (x_k - x_{k-1})/dt = -a * z_k + b * z_k^2, where z_k = 0.5*(x_k + x_{k-1})
  let m11 = 0
  let m12 = 0
  let m22 = 0
  let r1 = 0
  let r2 = 0
  for (let k = 1; k < n; k += 1) {
    const dxDt = (x[k]! - x[k - 1]!) / eq.dt
    const z = 0.5 * (x[k]! + x[k - 1]!)
    const f1 = -z
    const f2 = z * z
    m11 += f1 * f1
    m12 += f1 * f2
    m22 += f2 * f2
    r1 += f1 * dxDt
    r2 += f2 * dxDt
  }

  // Add tiny Tikhonov damping if near-singular
  const sol = solve2x2(m11 + 1e-10, m12, m12, m22 + 1e-10, r1, r2)
  let a = sol ? sol[0] : -0.05
  let b = sol ? sol[1] : -0.002

  // Ensure valid logistic saturation regime: a < 0 and b < 0 so K = a/b > 0
  let converged = Boolean(sol) && a < -1e-6 && b < -1e-9
  let K = converged ? a / b : Math.max(x[n - 1]! * 1.15, eps + 1)

  if (!converged || K < x[n - 1]! * 0.85 || K > x[n - 1]! * 8) {
    // Profile refinement over carrying capacity K and growth rate r = -a
    let bestSse = Number.POSITIVE_INFINITY
    let bestA = -0.05
    let bestK = Math.max(x[n - 1]! * 1.15, eps + 1)
    const maxVal = Math.max(...x)
    const spanT = Math.max(1, eq.days[n - 1]! - eq.t0)

    for (let ki = 0; ki <= 24; ki += 1) {
      const candK = maxVal * (1.02 + 0.14 * ki)
      for (let ri = 0; ri <= 30; ri += 1) {
        const rate = (0.2 / spanT) * Math.pow(80, ri / 30)
        const candA = -rate
        const candB = candA / candK
        let sse = 0
        for (let i = 0; i < n; i += 1) {
          const dt = eq.days[i]! - eq.t0
          const denom = candB * x[0]! + (candA - candB * x[0]!) * Math.exp(candA * dt)
          const pred = Math.abs(denom) > 1e-12 ? (candA * x[0]!) / denom : candK
          sse += (x[i]! - pred) ** 2
        }
        if (sse < bestSse) {
          bestSse = sse
          bestA = candA
          bestK = candK
        }
      }
    }
    a = bestA
    K = bestK
    b = a / K
    converged = true
  }

  const predictAtDay = (day: number): number => {
    const dt = Math.max(0, day - eq.t0)
    const denom = b * x[0]! + (a - b * x[0]!) * Math.exp(a * dt)
    const xHat = Math.abs(denom) > 1e-12 ? (a * x[0]!) / denom : K
    return y0 + sign * (xHat - eps)
  }

  const asymptoticLimitMm = round(y0 + sign * (K - eps), 4)

  return {
    modelId: 'grey-verhulst',
    modelLabelZh: '灰色 Verhulst 模型（S型饱和曲线）',
    modelLabelEn: 'Grey Verhulst S-Curve',
    formulaText: `S(t) = ${y0.toFixed(2)} ${sign >= 0 ? '+' : '-'} [${(K - eps).toFixed(2)} / (1 + (${((K / x[0]!) - 1).toFixed(2)})·e^(${a.toFixed(4)}·Δt))]`,
    converged,
    parameterCount: 2,
    parameters: { a: round(a, 6), b: round(b, 7), saturationMm: asymptoticLimitMm },
    asymptoticLimitMm,
    predictAtDay
  }
}

// ======================= Model 3: Asaoka Method (浅冈法) =======================

function fitAsaokaInternal(samples: readonly ForecastSample[]): InternalModelFit {
  const m = Math.max(6, Math.min(30, samples.length))
  const eq = resampleEqualInterval(samples, m)
  const xs = eq.values.slice(0, m - 1)
  const ys = eq.values.slice(1, m)
  const reg = solveOls2(xs, ys)

  const y0 = eq.values[0]!
  const yLast = eq.values[m - 1]!
  let beta0 = reg?.b0 ?? 0
  let beta1 = reg?.b1 ?? 0.85

  // Asaoka convergence requires 0 < beta1 < 1
  const converged = Boolean(reg) && beta1 > 0.02 && beta1 < 0.995
  if (!converged) {
    beta1 = Math.max(0.1, Math.min(0.98, Number.isFinite(beta1) ? beta1 : 0.85))
    // Re-solve beta0 for clamped beta1
    beta0 = ys.reduce((s, y, idx) => s + (y - beta1 * xs[idx]!), 0) / ys.length
  }

  const sInf = beta0 / (1 - beta1)
  const alpha = -Math.log(beta1) / eq.dt

  // Anchor curve optimally to observed points (minimize SSE over anchor sStart)
  let num = 0
  let den = 0
  for (const s of samples) {
    const phi = Math.exp(-alpha * Math.max(0, s.day - eq.t0))
    num += phi * (s.value - sInf)
    den += phi * phi
  }
  const cInit = den > 1e-12 ? num / den : y0 - sInf

  const predictAtDay = (day: number): number => {
    const dt = Math.max(0, day - eq.t0)
    return sInf + cInit * Math.exp(-alpha * dt)
  }

  // Guard unrealistic divergence in asymptotic limit
  const realisticLimit =
    Math.abs(sInf - yLast) <= Math.max(50, Math.abs(yLast - y0) * 10) ? round(sInf, 4) : null

  return {
    modelId: 'asaoka',
    modelLabelZh: '浅冈法（Asaoka 等间隔自回归）',
    modelLabelEn: 'Asaoka Method',
    formulaText: `S_k = ${beta0.toFixed(4)} + ${beta1.toFixed(4)}·S_{k-1} ⇒ S∞ = ${sInf.toFixed(2)} mm`,
    converged,
    parameterCount: 2,
    parameters: {
      beta0: round(beta0, 5),
      beta1: round(beta1, 5),
      alphaPerDay: round(alpha, 6),
      dtDays: round(eq.dt, 4),
      sInfMm: round(sInf, 4)
    },
    asymptoticLimitMm: realisticLimit,
    predictAtDay
  }
}

// ======================= Model 4: Bidirectional Hyperbolic =======================

function fitHyperbolicBidirectional(samples: readonly ForecastSample[]): InternalModelFit {
  const t0 = samples[0]!.day
  const maxDt = Math.max(5, samples[samples.length - 1]!.day - t0)
  let bestTau = maxDt * 0.5
  let bestS0 = samples[0]!.value
  let bestG = samples[samples.length - 1]!.value - bestS0
  let bestSse = Number.POSITIVE_INFINITY

  for (let i = 0; i <= 140; i += 1) {
    const tau = 0.5 * Math.pow(maxDt * 14, i / 140)
    const xs = samples.map((s) => {
      const dt = Math.max(0, s.day - t0)
      return dt / (tau + dt)
    })
    const ys = samples.map((s) => s.value)
    const reg = solveOls2(xs, ys)
    if (!reg) continue
    let sse = 0
    for (let k = 0; k < samples.length; k += 1) {
      const pred = reg.b0 + reg.b1 * xs[k]!
      sse += (ys[k]! - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestTau = tau
      bestS0 = reg.b0
      bestG = reg.b1
    }
  }

  const sInf = bestS0 + bestG
  const predictAtDay = (day: number): number => {
    const dt = Math.max(0, day - t0)
    return bestS0 + (bestG * dt) / (bestTau + dt)
  }

  return {
    modelId: 'hyperbolic',
    modelLabelZh: '双曲线法（沉降/隆起双向）',
    modelLabelEn: 'Bidirectional Hyperbolic',
    formulaText: `S(t) = ${bestS0.toFixed(2)} ${bestG >= 0 ? '+' : '-'} ${Math.abs(bestG).toFixed(2)}·Δt / (${bestTau.toFixed(2)} + Δt)`,
    converged: Number.isFinite(bestSse),
    parameterCount: 3,
    parameters: {
      s0Mm: round(bestS0, 4),
      asymptoticGainMm: round(bestG, 4),
      halfTimeDays: round(bestTau, 4),
      sInfMm: round(sInf, 4)
    },
    asymptoticLimitMm: round(sInf, 4),
    predictAtDay
  }
}

// ======================= Model 5: Bidirectional Exponential / Three-Point =======================

function fitExponentialBidirectional(samples: readonly ForecastSample[]): InternalModelFit {
  const t0 = samples[0]!.day
  let bestAlpha = 0.02
  let bestS0 = samples[0]!.value
  let bestDs = samples[samples.length - 1]!.value - bestS0
  let bestSse = Number.POSITIVE_INFINITY

  for (let i = 0; i <= 140; i += 1) {
    const alpha = 0.0004 * Math.pow(750, i / 140)
    const xs = samples.map((s) => 1 - Math.exp(-alpha * Math.max(0, s.day - t0)))
    const ys = samples.map((s) => s.value)
    const reg = solveOls2(xs, ys)
    if (!reg) continue
    let sse = 0
    for (let k = 0; k < samples.length; k += 1) {
      const pred = reg.b0 + reg.b1 * xs[k]!
      sse += (ys[k]! - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestAlpha = alpha
      bestS0 = reg.b0
      bestDs = reg.b1
    }
  }

  const sInf = bestS0 + bestDs
  const predictAtDay = (day: number): number =>
    bestS0 + bestDs * (1 - Math.exp(-bestAlpha * Math.max(0, day - t0)))

  return {
    modelId: 'exponential',
    modelLabelZh: '指数曲线法（三点法双向回归）',
    modelLabelEn: 'Bidirectional Exponential',
    formulaText: `S(t) = ${bestS0.toFixed(2)} ${bestDs >= 0 ? '+' : '-'} ${Math.abs(bestDs).toFixed(2)}·(1 - e^(-${bestAlpha.toFixed(4)}·Δt))`,
    converged: Number.isFinite(bestSse),
    parameterCount: 3,
    parameters: {
      s0Mm: round(bestS0, 4),
      deltaSMm: round(bestDs, 4),
      alphaPerDay: round(bestAlpha, 6),
      sInfMm: round(sInf, 4)
    },
    asymptoticLimitMm: round(sInf, 4),
    predictAtDay
  }
}

// ======================= Model 6: Logistic / Gompertz S-Curve =======================

function fitLogisticGompertzInternal(samples: readonly ForecastSample[]): InternalModelFit {
  const t0 = samples[0]!.day
  const tEnd = samples[samples.length - 1]!.day
  const span = Math.max(5, tEnd - t0)
  const ys = samples.map((s) => s.value)

  let bestKind: 'logistic' | 'gompertz' = 'logistic'
  let bestK = 0.05
  let bestTm = t0 + span * 0.4
  let bestBase = ys[0]!
  let bestGain = ys[ys.length - 1]! - bestBase
  let bestSse = Number.POSITIVE_INFINITY

  const evalBasis = (kind: 'logistic' | 'gompertz', day: number, k: number, tm: number): number => {
    const z = Math.max(-40, Math.min(40, k * (day - tm)))
    return kind === 'logistic' ? 1 / (1 + Math.exp(-z)) : Math.exp(-Math.exp(-z))
  }

  for (const kind of ['logistic', 'gompertz'] as const) {
    for (let ki = 0; ki <= 24; ki += 1) {
      const k = (0.3 / span) * Math.pow(60, ki / 24)
      for (let ti = 0; ti <= 20; ti += 1) {
        const tm = t0 + span * (-0.1 + 1.3 * (ti / 20))
        const xs = samples.map((s) => evalBasis(kind, s.day, k, tm))
        const reg = solveOls2(xs, ys)
        if (!reg) continue
        // Avoid extreme ill-conditioned extrapolation amplitudes
        const dataSpan = Math.max(1, Math.max(...ys) - Math.min(...ys))
        if (Math.abs(reg.b1) > dataSpan * 8) continue
        let sse = 0
        for (let i = 0; i < samples.length; i += 1) {
          const pred = reg.b0 + reg.b1 * xs[i]!
          sse += (ys[i]! - pred) ** 2
        }
        if (sse < bestSse) {
          bestSse = sse
          bestKind = kind
          bestK = k
          bestTm = tm
          bestBase = reg.b0
          bestGain = reg.b1
        }
      }
    }
  }

  const sInf = bestBase + bestGain
  const predictAtDay = (day: number): number =>
    bestBase + bestGain * evalBasis(bestKind, day, bestK, bestTm)

  return {
    modelId: 'logistic-gompertz',
    modelLabelZh: bestKind === 'logistic' ? 'Logistic S型生长曲线' : 'Gompertz S型生长曲线',
    modelLabelEn: bestKind === 'logistic' ? 'Logistic S-Curve' : 'Gompertz S-Curve',
    formulaText:
      bestKind === 'logistic'
        ? `S(t) = ${bestBase.toFixed(2)} ${bestGain >= 0 ? '+' : '-'} ${Math.abs(bestGain).toFixed(2)} / (1 + e^(-${bestK.toFixed(4)}·(t - ${bestTm.toFixed(1)})))`
        : `S(t) = ${bestBase.toFixed(2)} ${bestGain >= 0 ? '+' : '-'} ${Math.abs(bestGain).toFixed(2)}·exp(-e^(-${bestK.toFixed(4)}·(t - ${bestTm.toFixed(1)})))`,
    converged: Number.isFinite(bestSse),
    parameterCount: 4,
    parameters: {
      baseMm: round(bestBase, 4),
      gainMm: round(bestGain, 4),
      growthRateK: round(bestK, 6),
      inflectionDay: round(bestTm, 3),
      sInfMm: round(sInf, 4)
    },
    asymptoticLimitMm: round(sInf, 4),
    predictAtDay,
    subtype: bestKind
  }
}

// ======================= Model 7: Damped Holt-Winters Extrapolation =======================

function fitDampedHoltInternal(samples: readonly ForecastSample[]): InternalModelFit {
  const eq = resampleEqualInterval(samples, Math.max(5, samples.length))
  const n = eq.values.length
  const vals = eq.values

  let bestAlpha = 0.5
  let bestBeta = 0.25
  let bestPhi = 0.9
  let bestSse = Number.POSITIVE_INFINITY
  let bestLevel = vals[n - 1]!
  let bestTrend = 0

  const alphas = [0.2, 0.35, 0.5, 0.65, 0.8, 0.92]
  const betas = [0.05, 0.15, 0.3, 0.5, 0.7]
  const phis = [0.8, 0.86, 0.91, 0.95, 0.98]

  for (const alpha of alphas) {
    for (const beta of betas) {
      for (const phi of phis) {
        let level = vals[0]!
        let trend = n >= 2 ? vals[1]! - vals[0]! : 0
        let sse = 0
        for (let t = 1; t < n; t += 1) {
          const pred = level + phi * trend
          const err = vals[t]! - pred
          sse += err * err
          const nextLevel = alpha * vals[t]! + (1 - alpha) * pred
          const nextTrend = beta * (nextLevel - level) + (1 - beta) * phi * trend
          level = nextLevel
          trend = nextTrend
        }
        if (sse < bestSse) {
          bestSse = sse
          bestAlpha = alpha
          bestBeta = beta
          bestPhi = phi
          bestLevel = level
          bestTrend = trend
        }
      }
    }
  }

  // Recompute in-sample fitted curve at equal-interval points
  const eqFitted: number[] = [vals[0]!]
  let level = vals[0]!
  let trend = n >= 2 ? vals[1]! - vals[0]! : 0
  for (let t = 1; t < n; t += 1) {
    const pred = level + bestPhi * trend
    eqFitted.push(pred)
    const nextLevel = bestAlpha * vals[t]! + (1 - bestAlpha) * pred
    const nextTrend = bestBeta * (nextLevel - level) + (1 - bestBeta) * bestPhi * trend
    level = nextLevel
    trend = nextTrend
  }
  bestLevel = level
  bestTrend = trend
  const lastDay = eq.days[n - 1]!

  const dampedFactor = (hSteps: number): number => {
    if (hSteps <= 0) return 0
    if (Math.abs(1 - bestPhi) < 1e-6) return hSteps
    return (bestPhi * (1 - Math.pow(bestPhi, hSteps))) / (1 - bestPhi)
  }

  const predictAtDay = (day: number): number => {
    if (day <= lastDay) {
      const idxFloat = Math.max(0, Math.min(n - 1, (day - eq.t0) / eq.dt))
      const i0 = Math.floor(idxFloat)
      const i1 = Math.min(n - 1, i0 + 1)
      const frac = idxFloat - i0
      return eqFitted[i0]! * (1 - frac) + eqFitted[i1]! * frac
    }
    const hSteps = (day - lastDay) / eq.dt
    return bestLevel + dampedFactor(hSteps) * bestTrend
  }

  const asymptoticLimitMm =
    bestPhi < 0.999 ? round(bestLevel + (bestPhi / (1 - bestPhi)) * bestTrend, 4) : null

  return {
    modelId: 'damped-holt-winters',
    modelLabelZh: 'Holt-Winters 阻尼趋势外推',
    modelLabelEn: 'Damped Holt-Winters',
    formulaText: `ŷ(T+h) = ${bestLevel.toFixed(2)} + (Σφ^j)·(${bestTrend.toFixed(3)}) [α=${bestAlpha}, β=${bestBeta}, φ=${bestPhi}]`,
    converged: true,
    parameterCount: 3,
    parameters: {
      alpha: bestAlpha,
      beta: bestBeta,
      phi: bestPhi,
      terminalLevelMm: round(bestLevel, 4),
      terminalStepTrendMm: round(bestTrend, 5),
      dtDays: round(eq.dt, 4)
    },
    asymptoticLimitMm,
    predictAtDay
  }
}

// ======================= Multi-Model Orchestrator & Countdown =======================

const MODEL_FITTERS: ReadonlyArray<(samples: readonly ForecastSample[]) => InternalModelFit> = [
  fitGm11Internal,
  fitGreyVerhulstInternal,
  fitAsaokaInternal,
  fitHyperbolicBidirectional,
  fitExponentialBidirectional,
  fitLogisticGompertzInternal,
  fitDampedHoltInternal
]

function buildPredictionPoint(
  latestDay: number,
  spanDays: number,
  day: number,
  predicted: number,
  residualSigma: number
): ForecastPoint {
  const horizonDays = round(Math.max(0, day - latestDay), 4)
  // Standard forecast prediction interval widens with horizon sqrt(1 + h/span)
  const se = Math.max(0.05, residualSigma) * Math.sqrt(1 + horizonDays / Math.max(7, spanDays))
  const margin = 1.96 * se
  return {
    day: round(day, 4),
    horizonDays,
    predicted: round(predicted, 4),
    lower95: round(predicted - margin, 4),
    upper95: round(predicted + margin, 4)
  }
}

function computeThresholdCountdown(
  latestDay: number,
  latestValue: number,
  spanDays: number,
  fit: InternalModelFit,
  residualSigma: number,
  thresholds: ForecastAlarmThresholds | undefined,
  maxCountdownDays: number
): ThresholdCountdownItem[] {
  if (!thresholds) return []
  const entries: Array<['yellow' | 'orange' | 'red', number]> = []
  if (thresholds.yellow !== undefined && thresholds.yellow > 0) entries.push(['yellow', thresholds.yellow])
  if (thresholds.orange !== undefined && thresholds.orange > 0) entries.push(['orange', thresholds.orange])
  if (thresholds.red !== undefined && thresholds.red > 0) entries.push(['red', thresholds.red])

  const maxScan = Math.max(30, Math.min(1825, Math.floor(maxCountdownDays)))

  return entries.map(([level, limitMm]) => {
    const alreadyExceeded = Math.abs(latestValue) >= limitMm
    if (alreadyExceeded) {
      return {
        level,
        thresholdMm: limitMm,
        alreadyExceeded: true,
        daysUntilHit: 0,
        conservativeDaysUntilHit: 0,
        predictedDayOfHit: round(latestDay, 2)
      }
    }

    let daysUntilHit: number | null = null
    let conservativeDaysUntilHit: number | null = null

    for (let h = 1; h <= maxScan; h += 1) {
      const targetDay = latestDay + h
      const pt = buildPredictionPoint(latestDay, spanDays, targetDay, fit.predictAtDay(targetDay), residualSigma)
      const absMean = Math.abs(pt.predicted)
      const absOuter = Math.max(Math.abs(pt.lower95), Math.abs(pt.upper95))

      if (conservativeDaysUntilHit === null && absOuter >= limitMm) {
        conservativeDaysUntilHit = h
      }
      if (daysUntilHit === null && absMean >= limitMm) {
        daysUntilHit = h
        break
      }
    }

    return {
      level,
      thresholdMm: limitMm,
      alreadyExceeded: false,
      daysUntilHit,
      conservativeDaysUntilHit,
      predictedDayOfHit: daysUntilHit !== null ? round(latestDay + daysUntilHit, 2) : null
    }
  })
}

export function runMultiModelForecast(input: MultiModelForecastInput): MultiModelForecastResult {
  const sorted = [...input.samples]
    .filter((s) => Number.isFinite(s.day) && Number.isFinite(s.value))
    .sort((a, b) => a.day - b.day)

  if (sorted.length < 4) {
    throw new Error(`多模型趋势预测至少需要 4 期有效观测数据，当前仅收到 ${sorted.length} 期`)
  }

  const pointId = input.pointId?.trim() || 'P-01'
  const n = sorted.length
  const latestDay = sorted[n - 1]!.day
  const latestValue = sorted[n - 1]!.value
  const firstValue = sorted[0]!.value
  const spanDays = Math.max(1, latestDay - sorted[0]!.day)
  const netDelta = latestValue - firstValue
  const direction: MultiModelForecastResult['direction'] =
    Math.abs(netDelta) < 0.05 ? 'stable' : netDelta < 0 ? 'settlement' : 'heave'

  const horizons = [...(input.horizonsDays ?? [7, 15, 30])].filter((h) => Number.isFinite(h) && h > 0).sort((a, b) => a - b)
  const maxHorizon = Math.max(30, ...(horizons.length > 0 ? horizons : [30]))
  const holdoutCount =
    input.holdoutCount !== undefined
      ? Math.max(0, Math.min(Math.floor(n / 2), Math.floor(input.holdoutCount)))
      : n >= 6
        ? Math.max(1, Math.min(4, Math.floor(n * 0.25)))
        : 0

  const trainSlice = holdoutCount > 0 ? sorted.slice(0, n - holdoutCount) : sorted
  const holdoutSlice = holdoutCount > 0 ? sorted.slice(n - holdoutCount) : []

  const models: SingleModelForecastResult[] = []

  for (const fitter of MODEL_FITTERS) {
    // 1. Cross-validation fit on training prefix -> evaluate holdout RMSE
    const cvFit = holdoutCount > 0 && trainSlice.length >= 4 ? fitter(trainSlice) : null
    const fullFit = fitter(sorted)

    const fullFitted = sorted.map((s) => round(fullFit.predictAtDay(s.day), 5))
    const fullStats = computeStats(
      sorted.map((s) => s.value),
      fullFitted,
      fullFit.parameterCount
    )

    let holdoutRmse = fullStats.rmse
    if (cvFit && holdoutSlice.length > 0) {
      const holdoutPreds = holdoutSlice.map((s) => cvFit.predictAtDay(s.day))
      const holdoutStats = computeStats(
        holdoutSlice.map((s) => s.value),
        holdoutPreds,
        cvFit.parameterCount
      )
      holdoutRmse = Number.isFinite(holdoutStats.rmse) ? holdoutStats.rmse : fullStats.rmse * 2
    }

    const horizonForecasts = horizons.map((h) =>
      buildPredictionPoint(latestDay, spanDays, latestDay + h, fullFit.predictAtDay(latestDay + h), fullStats.sigma)
    )

    const dailyCurve: ForecastPoint[] = []
    const step = maxHorizon <= 45 ? 1 : Math.max(1, Math.round(maxHorizon / 45))
    for (let h = 0; h <= maxHorizon; h += step) {
      dailyCurve.push(
        buildPredictionPoint(latestDay, spanDays, latestDay + h, fullFit.predictAtDay(latestDay + h), fullStats.sigma)
      )
    }

    models.push({
      modelId: fullFit.modelId,
      modelLabelZh: fullFit.modelLabelZh,
      modelLabelEn: fullFit.modelLabelEn,
      formulaText: fullFit.formulaText,
      converged: fullFit.converged,
      parameterCount: fullFit.parameterCount,
      parameters: fullFit.parameters,
      fittedValues: fullFitted,
      trainRmse: fullStats.rmse,
      holdoutRmse: round(holdoutRmse, 5),
      rSquared: fullStats.r2,
      aic: fullStats.aic,
      residualSigma: fullStats.sigma,
      asymptoticLimitMm: fullFit.asymptoticLimitMm,
      horizonForecasts,
      dailyCurve,
      ...(fullFit.greyDiagnostics ? { greyDiagnostics: fullFit.greyDiagnostics } : {}),
      ...(fullFit.subtype ? { subtype: fullFit.subtype } : {})
    })
  }

  // Auto-select best model via holdout RMSE (with mild penalty for non-convergence or explosion)
  const ranked = [...models].sort((a, b) => {
    const penaltyA = a.converged ? 0 : 10
    const penaltyB = b.converged ? 0 : 10
    const scoreA = a.holdoutRmse + penaltyA + a.trainRmse * 0.25
    const scoreB = b.holdoutRmse + penaltyB + b.trainRmse * 0.25
    if (Math.abs(scoreA - scoreB) > 1e-6) return scoreA - scoreB
    return a.aic - b.aic
  })

  const preferred = input.preferredModel ?? 'auto-best'
  const selectedModel =
    preferred === 'auto-best'
      ? ranked[0]!
      : models.find((m) => m.modelId === preferred) ?? ranked[0]!

  // Re-run fitter for selected model to scan exact daily threshold countdown
  const selectedFitter = MODEL_FITTERS[models.findIndex((m) => m.modelId === selectedModel.modelId)]!
  const selectedInternal = selectedFitter(sorted)
  const thresholdCountdown = computeThresholdCountdown(
    latestDay,
    latestValue,
    spanDays,
    selectedInternal,
    selectedModel.residualSigma,
    input.thresholds,
    input.maxCountdownDays ?? 365
  )

  const horizonSummary = selectedModel.horizonForecasts.map((pt) => ({
    horizonDays: pt.horizonDays,
    day: pt.day,
    predicted: pt.predicted,
    lower95: pt.lower95,
    upper95: pt.upper95
  }))

  const dirLabelZh = direction === 'settlement' ? '下沉' : direction === 'heave' ? '隆起' : '稳定'
  const h30 = horizonSummary.find((h) => h.horizonDays === 30) ?? horizonSummary[horizonSummary.length - 1]
  const countdownSummary = thresholdCountdown
    .map((c) => {
      const lbl = c.level === 'red' ? '红警' : c.level === 'orange' ? '橙警' : '黄警'
      if (c.alreadyExceeded) return `${lbl}已触警`
      return c.daysUntilHit !== null ? `预计 ${c.daysUntilHit}d 触${lbl}` : `${lbl}安全`
    })
    .join(' / ')

  const summaryZh = [
    `测点 ${pointId}（${n}期，变形方向：${dirLabelZh}，最新 ${latestValue >= 0 ? '+' : ''}${latestValue.toFixed(2)}mm）`,
    `留尾交叉验证择优模型：${selectedModel.modelLabelZh}（留尾 RMSE=${selectedModel.holdoutRmse.toFixed(3)}mm，R²=${selectedModel.rSquared.toFixed(4)}，AIC=${selectedModel.aic.toFixed(1)}）`,
    h30
      ? `未来 ${h30.horizonDays}d 预测值 ${h30.predicted >= 0 ? '+' : ''}${h30.predicted.toFixed(2)}mm（95%CI [${h30.lower95.toFixed(2)}, ${h30.upper95.toFixed(2)}]）`
      : '',
    countdownSummary ? `触警倒计时：${countdownSummary}` : ''
  ]
    .filter(Boolean)
    .join('；')

  return {
    pointId,
    sampleCount: n,
    holdoutCount,
    latestDay,
    latestValue: round(latestValue, 4),
    direction,
    selectedModelId: selectedModel.modelId,
    selectedModel,
    models,
    horizonSummary,
    thresholdCountdown,
    summaryZh
  }
}
