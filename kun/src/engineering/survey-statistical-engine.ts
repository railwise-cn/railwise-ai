/**
 * Production Geodetic Statistical & Reliability Engine
 *
 * Clean-room pure TypeScript implementation of published geodetic adjustment
 * statistics and robust estimation theory:
 *  1. High-precision normal, chi-square, noncentral chi-square, Student-t, and F
 *     distributions & quantiles
 *  2. Baarda B-method (alpha_0, beta_0 -> k_0, delta_0, lambda_0, linked global chi^2),
 *     internal reliability redundancy numbers r_i = (Q_vv P)_ii, MDB, external
 *     reliability BNR, global chi^2 variance test, and Pope tau test
 *  3. Iterative Baarda DIA (Detection - Identification - Adaptation) blunder
 *     isolation loop with step-by-step trace and rank-safety guard
 *  4. MAD-scaled robust estimation (sigma_MAD = 1.4826 * median(|v_i|/(sigma_i * sqrt(r_i))))
 *     with Huber warm-start -> IGG-III refinement
 *  5. Exact Multi-Group Helmert Variance Component Estimation (HVCE) via full
 *     cross-group trace matrix S_ii = n_i - 2 tr(Q N_i) + tr((Q N_i)^2),
 *     S_ij = tr(Q N_i Q N_j), solving S * theta = W iteratively
 */

import { surveyMatrix, type Matrix } from './survey-adjustment-core.js'

// ======================= Special Functions & Distributions =======================

const SQRT_2 = Math.SQRT2
const SQRT_2PI = Math.sqrt(2 * Math.PI)

/** Lanczos approximation to ln(Gamma(z)), accurate to ~15 digits for z > 0. */
export function logGamma(z: number): number {
  if (!(z > 0) || !Number.isFinite(z)) return Number.NaN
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
  const g = 7
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  }
  const zm1 = z - 1
  let x = coeffs[0]!
  for (let i = 1; i < coeffs.length; i += 1) {
    x += coeffs[i]! / (zm1 + i)
  }
  const t = zm1 + g + 0.5
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x)
}

/** Error function erf(x) via Abramowitz & Stegun 7.1.26 / series+CF refinement to ~1e-15. */
export function erf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : x < 0 ? -1 : Number.NaN
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  if (ax === 0) return 0
  if (ax > 6) return sign
  return sign * regularizedGammaP(0.5, ax * ax)
}

/** Standard normal CDF Phi(z). */
export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : z < 0 ? 0 : Number.NaN
  if (z < -8.5) return 0
  if (z > 8.5) return 1
  return 0.5 * (1 + erf(z / SQRT_2))
}

/** Standard normal PDF phi(z). */
export function normalPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / SQRT_2PI
}

/**
 * Inverse standard normal CDF Phi^-1(p) via Acklam's rational approximation
 * followed by one Halley refinement step (~1e-15 precision).
 */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1) || !Number.isFinite(p)) {
    if (p === 0) return Number.NEGATIVE_INFINITY
    if (p === 1) return Number.POSITIVE_INFINITY
    return Number.NaN
  }
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239
  ]
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1
  ]
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783
  ]
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416
  ]
  const pLow = 0.02425
  const pHigh = 1 - pLow
  let x: number
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p))
    x = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  } else if (p <= pHigh) {
    const q = p - 0.5
    const r = q * q
    x = (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    x = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  }
  // Halley refinement to machine precision
  const err = normalCdf(x) - p
  const pdf = normalPdf(x)
  if (pdf > 1e-300) {
    const u = err / pdf
    x -= u / (1 + 0.5 * x * u)
  }
  return x
}

/** Lower regularized incomplete gamma function P(a, x). */
export function regularizedGammaP(a: number, x: number): number {
  if (!(a > 0) || x < 0 || !Number.isFinite(a) || !Number.isFinite(x)) return Number.NaN
  if (x === 0) return 0
  if (x < a + 1) {
    // Series representation
    let ap = a
    let sum = 1 / a
    let del = sum
    for (let n = 1; n <= 400; n += 1) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break
    }
    return Math.min(1, Math.max(0, sum * Math.exp(-x + a * Math.log(x) - logGamma(a))))
  }
  return Math.min(1, Math.max(0, 1 - regularizedGammaQ(a, x)))
}

/** Upper regularized incomplete gamma function Q(a, x) = 1 - P(a, x). */
export function regularizedGammaQ(a: number, x: number): number {
  if (!(a > 0) || x < 0 || !Number.isFinite(a) || !Number.isFinite(x)) return Number.NaN
  if (x === 0) return 1
  if (x < a + 1) {
    return Math.min(1, Math.max(0, 1 - regularizedGammaP(a, x)))
  }
  // Modified Lentz continued fraction
  const fpMin = 1e-300
  let b = x + 1 - a
  let c = 1 / fpMin
  let d = 1 / b
  let h = d
  for (let i = 1; i <= 400; i += 1) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < fpMin) d = fpMin
    c = b + an / c
    if (Math.abs(c) < fpMin) c = fpMin
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-15) break
  }
  return Math.min(1, Math.max(0, Math.exp(-x + a * Math.log(x) - logGamma(a)) * h))
}

/** Regularized incomplete beta function I_x(a, b) via Lentz continued fraction. */
export function regularizedBeta(x: number, a: number, b: number): number {
  if (!(a > 0 && b > 0) || x < 0 || x > 1 || !Number.isFinite(x)) return Number.NaN
  if (x === 0) return 0
  if (x === 1) return 1
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) {
    return Math.min(1, Math.max(0, (bt * betaContinuedFraction(x, a, b)) / a))
  }
  return Math.min(1, Math.max(0, 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b))
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const fpMin = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < fpMin) d = fpMin
  d = 1 / d
  let h = d
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < fpMin) d = fpMin
    c = 1 + aa / c
    if (Math.abs(c) < fpMin) c = fpMin
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < fpMin) d = fpMin
    c = 1 + aa / c
    if (Math.abs(c) < fpMin) c = fpMin
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-14) break
  }
  return h
}

/** Central chi-square CDF P(X <= x) with df degrees of freedom. */
export function chiSquareCdf(x: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(x)) return Number.NaN
  if (x <= 0) return 0
  return regularizedGammaP(df / 2, x / 2)
}

/** Central chi-square upper-tail probability P(X >= x). */
export function chiSquareUpperTail(x: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(x)) return Number.NaN
  if (x <= 0) return 1
  return regularizedGammaQ(df / 2, x / 2)
}

/** Central chi-square quantile chi^2_{p, df} via Wilson-Hilferty seed + safeguarded Newton. */
export function chiSquareQuantile(p: number, df: number): number {
  if (!(df > 0) || !(p > 0 && p < 1)) return Number.NaN
  if (df === 1) {
    const z = normalQuantile(0.5 * (1 + p))
    return z * z
  }
  if (df === 2) {
    return -2 * Math.log(1 - p)
  }
  // Wilson-Hilferty initial approximation
  const z = normalQuantile(p)
  const term = 1 - 2 / (9 * df) + z * Math.sqrt(2 / (9 * df))
  let x = Math.max(1e-10, df * Math.pow(Math.max(0.05, term), 3))

  // Bracket and refine
  let lo = 0
  let hi = Math.max(x * 2, df + 10 * Math.sqrt(2 * df) + 20)
  while (chiSquareCdf(hi, df) < p) hi *= 2

  for (let iter = 0; iter < 60; iter += 1) {
    const cdf = chiSquareCdf(x, df)
    const err = cdf - p
    if (Math.abs(err) < 1e-13) break
    if (err < 0) lo = x
    else hi = x
    // PDF of chi^2(df)
    const logPdf = (df / 2 - 1) * Math.log(x) - x / 2 - (df / 2) * Math.log(2) - logGamma(df / 2)
    const pdf = Math.exp(logPdf)
    const cand = pdf > 1e-300 ? x - err / pdf : 0.5 * (lo + hi)
    if (cand > lo && cand < hi) x = cand
    else x = 0.5 * (lo + hi)
    if (hi - lo <= 1e-12 * Math.max(1, x)) break
  }
  return x
}

/** Noncentral chi-square CDF P(chi'^2(df, lambda) <= x) via Poisson mixture. */
export function nonCentralChiSquareCdf(x: number, df: number, lambda: number): number {
  if (!(df > 0) || lambda < 0 || !Number.isFinite(x)) return Number.NaN
  if (x <= 0) return 0
  if (lambda === 0) return chiSquareCdf(x, df)
  const halfLambda = 0.5 * lambda
  // Start around mode k0 = floor(lambda / 2) to prevent underflow for large lambda
  const k0 = Math.floor(halfLambda)
  const logW0 = -halfLambda + k0 * Math.log(halfLambda) - logGamma(k0 + 1)
  const w0 = Math.exp(logW0)

  let sum = w0 * chiSquareCdf(x, df + 2 * k0)
  let w = w0
  for (let k = k0 + 1; k <= k0 + 200; k += 1) {
    w *= halfLambda / k
    const term = w * chiSquareCdf(x, df + 2 * k)
    sum += term
    if (w < 1e-15 && term < 1e-15) break
  }
  w = w0
  for (let k = k0 - 1; k >= 0; k -= 1) {
    w *= (k + 1) / halfLambda
    const term = w * chiSquareCdf(x, df + 2 * k)
    sum += term
    if (w < 1e-15 && term < 1e-15) break
  }
  return Math.min(1, Math.max(0, sum))
}

/** Student-t CDF P(T <= t) with df degrees of freedom. */
export function studentTCdf(t: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(t)) return Number.NaN
  if (t === 0) return 0.5
  const x = df / (df + t * t)
  const ib = regularizedBeta(x, df / 2, 0.5)
  return t > 0 ? 1 - 0.5 * ib : 0.5 * ib
}

/** Student-t upper quantile t_{p, df} for p in (0.5, 1). */
export function studentTQuantile(p: number, df: number): number {
  if (!(df > 0) || !(p > 0 && p < 1)) return Number.NaN
  if (p === 0.5) return 0
  if (p < 0.5) return -studentTQuantile(1 - p, df)
  if (df === 1) return Math.tan(Math.PI * (p - 0.5))
  if (df > 1e5) return normalQuantile(p)

  let lo = 0
  let hi = Math.max(4, normalQuantile(p) * 1.5 + 2)
  while (studentTCdf(hi, df) < p && hi < 1e8) hi *= 2

  let x = 0.5 * (lo + hi)
  for (let iter = 0; iter < 80; iter += 1) {
    const cdf = studentTCdf(x, df)
    const err = cdf - p
    if (Math.abs(err) < 1e-13) break
    if (err < 0) lo = x
    else hi = x
    x = 0.5 * (lo + hi)
    if (hi - lo <= 1e-12 * Math.max(1, x)) break
  }
  return x
}

/** F-distribution upper-tail p-value P(F(df1, df2) >= fVal). */
export function fDistributionUpperTail(fVal: number, df1: number, df2: number): number {
  if (!(df1 > 0 && df2 > 0) || !Number.isFinite(fVal)) return Number.NaN
  if (fVal <= 0) return 1
  const x = df2 / (df2 + df1 * fVal)
  return regularizedBeta(x, df2 / 2, df1 / 2)
}

// ======================= Baarda B-Method, Global Chi2 & Pope Tau =======================

export type BaardaBMethodParameters = Readonly<{
  alpha0: number
  beta0: number
  /** Two-tailed normal critical value k_0 = Phi^-1(1 - alpha_0 / 2). */
  k0: number
  /** Non-centrality root delta_0 = k_0 + Phi^-1(beta_0). */
  delta0: number
  /** Non-centrality parameter lambda_0 = delta_0^2. */
  lambda0: number
  /** Linked B-method global chi-square critical value for dof. */
  globalChi2CriticalBMethod: number | null
  /** Linked B-method global significance level alpha = P(chi^2_dof > crit). */
  globalAlphaBMethod: number | null
}>

export function computeBaardaBMethod(options: Readonly<{
  alpha0?: number
  beta0?: number
  dof?: number
}> = {}): BaardaBMethodParameters {
  const alpha0 = options.alpha0 ?? 0.001
  const beta0 = options.beta0 ?? 0.80
  const k0 = normalQuantile(1 - alpha0 / 2)
  const delta0 = k0 + normalQuantile(beta0)
  const lambda0 = delta0 * delta0

  let globalChi2CriticalBMethod: number | null = null
  let globalAlphaBMethod: number | null = null
  const dof = options.dof ?? 0
  if (dof >= 1) {
    // Find c such that P(chi'^2(dof, lambda0) > c) = beta0  <=>  CDF(c) = 1 - beta0
    const targetCdf = 1 - beta0
    let lo = 0
    let hi = dof + lambda0 + 10 * Math.sqrt(2 * (dof + 2 * lambda0)) + 20
    while (nonCentralChiSquareCdf(hi, dof, lambda0) < targetCdf) hi *= 2
    for (let iter = 0; iter < 60; iter += 1) {
      const mid = 0.5 * (lo + hi)
      if (nonCentralChiSquareCdf(mid, dof, lambda0) < targetCdf) lo = mid
      else hi = mid
      if (hi - lo <= 1e-10 * Math.max(1, mid)) break
    }
    globalChi2CriticalBMethod = 0.5 * (lo + hi)
    globalAlphaBMethod = chiSquareUpperTail(globalChi2CriticalBMethod, dof)
  }

  return { alpha0, beta0, k0, delta0, lambda0, globalChi2CriticalBMethod, globalAlphaBMethod }
}

export type GlobalChi2TestResult = Readonly<{
  dof: number
  priorSigma0: number
  posteriorSigma0: number
  pvv: number
  chi2Statistic: number
  varianceRatio: number
  alpha: number
  lowerCritical: number
  upperCritical: number
  oneTailedUpperCritical: number
  pValueUpper: number
  upperTailPassed: boolean
  twoTailedPassed: boolean
}>

export function evaluateGlobalChi2Test(
  pvv: number,
  dof: number,
  priorSigma0 = 1.0,
  alpha = 0.05
): GlobalChi2TestResult {
  const s0 = Math.max(1e-12, priorSigma0)
  if (dof <= 0) {
    return {
      dof: 0,
      priorSigma0: s0,
      posteriorSigma0: s0,
      pvv,
      chi2Statistic: 0,
      varianceRatio: 1,
      alpha,
      lowerCritical: 0,
      upperCritical: Number.POSITIVE_INFINITY,
      oneTailedUpperCritical: Number.POSITIVE_INFINITY,
      pValueUpper: 1,
      upperTailPassed: true,
      twoTailedPassed: true
    }
  }
  const posteriorSigma0 = Math.sqrt(Math.max(0, pvv) / dof)
  const chi2Statistic = Math.max(0, pvv) / (s0 * s0)
  const varianceRatio = (posteriorSigma0 * posteriorSigma0) / (s0 * s0)
  const lowerCritical = chiSquareQuantile(alpha / 2, dof)
  const upperCritical = chiSquareQuantile(1 - alpha / 2, dof)
  const oneTailedUpperCritical = chiSquareQuantile(1 - alpha, dof)
  const pValueUpper = chiSquareUpperTail(chi2Statistic, dof)
  return {
    dof,
    priorSigma0: s0,
    posteriorSigma0,
    pvv,
    chi2Statistic,
    varianceRatio,
    alpha,
    lowerCritical,
    upperCritical,
    oneTailedUpperCritical,
    pValueUpper,
    upperTailPassed: chi2Statistic <= oneTailedUpperCritical,
    twoTailedPassed: chi2Statistic >= lowerCritical && chi2Statistic <= upperCritical
  }
}

export type PopeTauCriticalResult = Readonly<{
  dof: number
  alpha: number
  effectiveAlphaPerObs: number
  tauCriticalPerTest: number
  tauCriticalSidak: number
}>

/** Pope (1976) tau critical value for studentized residual testing with unknown sigma0. */
export function computePopeTauCritical(
  dof: number,
  alpha = 0.05,
  observationCount = 1
): PopeTauCriticalResult {
  if (dof <= 1) {
    return {
      dof,
      alpha,
      effectiveAlphaPerObs: alpha,
      tauCriticalPerTest: Number.POSITIVE_INFINITY,
      tauCriticalSidak: Number.POSITIVE_INFINITY
    }
  }
  const tauFromAlpha = (a: number): number => {
    const tCrit = studentTQuantile(1 - a / 2, dof - 1)
    const t2 = tCrit * tCrit
    return Math.sqrt((dof * t2) / (dof - 1 + t2))
  }
  const n = Math.max(1, observationCount)
  const effAlpha = Math.max(1e-12, 1 - Math.pow(1 - alpha, 1 / n))
  return {
    dof,
    alpha,
    effectiveAlphaPerObs: effAlpha,
    tauCriticalPerTest: tauFromAlpha(alpha),
    tauCriticalSidak: tauFromAlpha(effAlpha)
  }
}

// ======================= Full Reliability Suite =======================

export type ObservationReliabilityMetric = Readonly<{
  id: string
  index: number
  residual: number
  priorSigma: number
  weight: number
  qvvDiag: number
  /** Internal reliability redundancy number r_i = (Q_vv P)_ii in [0, 1]. */
  redundancy: number
  /** Signed Baarda w-statistic v_i / (sigma_0 * sqrt(Q_vv_ii)). */
  wStatistic: number
  absW: number
  baardaFlagged: boolean
  /** Minimal Detectable Bias (same unit as observation / residual). */
  mdb: number
  /** External reliability Bias-to-Noise Ratio sqrt((1 - r_i) / r_i) * delta_0. */
  bnr: number
  /** External reliability squared parameter lambda_bar_0i = BNR^2. */
  externalReliabilityLambdaBar: number
  /** Estimated gross error magnitude -v_i / r_i (same unit as residual). */
  estimatedBlunder: number
  /** Pope tau-statistic |v_i| / (sigma0_hat * sqrt(Q_vv_ii)). */
  tauStatistic: number
  popeFlagged: boolean
}>

export type ReliabilitySuiteResult = Readonly<{
  bMethod: BaardaBMethodParameters
  globalChi2: GlobalChi2TestResult
  popeTau: PopeTauCriticalResult
  meanRedundancy: number
  minRedundancy: number
  maxAbsW: number
  maxAbsTau: number
  flaggedByBaarda: string[]
  flaggedByPope: string[]
  observations: ObservationReliabilityMetric[]
  /** Full Q_vv = P^-1 - A Q_xx A^T when dense A and Q_xx are provided. */
  qvvMatrix?: Matrix
}>

export function computeReliabilitySuite(input: Readonly<{
  observationIds: ReadonlyArray<string>
  residuals: ReadonlyArray<number>
  /** Prior observation sigmas (same unit as residuals), so p_i = 1 / sigma_i^2. */
  priorSigmas: ReadonlyArray<number>
  /** Either pass precomputed redundancy numbers r_i (fast sparse mode) OR designMatrix + Qxx (exact Q_vv). */
  redundancies?: ReadonlyArray<number>
  designMatrix?: ReadonlyArray<ReadonlyArray<number>>
  qxx?: ReadonlyArray<ReadonlyArray<number>>
  dof: number
  /** A-priori unit-weight std dev sigma_0 (default 1.0 when priorSigmas already carry physical units). */
  priorSigma0?: number
  alpha0?: number
  beta0?: number
  globalAlpha?: number
  popeAlpha?: number
  useSidakForPope?: boolean
  includeQvvMatrix?: boolean
}>): ReliabilitySuiteResult {
  const n = input.observationIds.length
  const priorSigma0 = input.priorSigma0 ?? 1.0
  const bMethod = computeBaardaBMethod({
    alpha0: input.alpha0 ?? 0.001,
    beta0: input.beta0 ?? 0.80,
    dof: input.dof
  })

  const weights = input.priorSigmas.map((s) => 1 / Math.max(1e-24, s * s))
  let qvvMatrix: Matrix | undefined
  const qvvDiag = new Array<number>(n).fill(0)
  const rVec = new Array<number>(n).fill(0)

  if (input.designMatrix && input.qxx && input.qxx.length > 0) {
    const A = input.designMatrix
    const Q = input.qxx
    const u = Q.length
    if (input.includeQvvMatrix) {
      qvvMatrix = Array.from({ length: n }, () => new Array<number>(n).fill(0))
      // Compute AQ first in O(n * u^2)
      const AQ = Array.from({ length: n }, (_, i) => {
        const rowA = A[i]!
        const out = new Array<number>(u).fill(0)
        for (let k = 0; k < u; k += 1) {
          const aik = rowA[k]!
          if (aik === 0) continue
          const qk = Q[k]!
          for (let j = 0; j < u; j += 1) {
            out[j]! += aik * qk[j]!
          }
        }
        return out
      })
      for (let i = 0; i < n; i += 1) {
        const aqI = AQ[i]!
        for (let j = i; j < n; j += 1) {
          const aJ = A[j]!
          let aQa = 0
          for (let k = 0; k < u; k += 1) {
            const ajk = aJ[k]!
            if (ajk !== 0) aQa += aqI[k]! * ajk
          }
          const val = (i === j ? 1 / weights[i]! : 0) - aQa
          qvvMatrix[i]![j] = val
          qvvMatrix[j]![i] = val
        }
        qvvDiag[i] = Math.max(0, qvvMatrix[i]![i]!)
        rVec[i] = Math.max(0, Math.min(1, qvvDiag[i]! * weights[i]!))
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const rowA = A[i]!
        const nz: number[] = []
        for (let k = 0; k < u; k += 1) {
          if (rowA[k] !== 0) nz.push(k)
        }
        let aQa = 0
        for (let a = 0; a < nz.length; a += 1) {
          const ia = nz[a]!
          const ca = rowA[ia]!
          aQa += ca * ca * Q[ia]![ia]!
          for (let b = a + 1; b < nz.length; b += 1) {
            const ib = nz[b]!
            aQa += 2 * ca * rowA[ib]! * Q[ia]![ib]!
          }
        }
        const qii = Math.max(0, 1 / weights[i]! - aQa)
        qvvDiag[i] = qii
        rVec[i] = Math.max(0, Math.min(1, qii * weights[i]!))
      }
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const r = Math.max(0, Math.min(1, input.redundancies?.[i] ?? 0))
      rVec[i] = r
      qvvDiag[i] = r / weights[i]!
    }
  }

  let pvv = 0
  for (let i = 0; i < n; i += 1) {
    const v = input.residuals[i] ?? 0
    pvv += v * v * weights[i]!
  }
  const globalChi2 = evaluateGlobalChi2Test(pvv, input.dof, priorSigma0, input.globalAlpha ?? 0.05)
  const popeTau = computePopeTauCritical(input.dof, input.popeAlpha ?? 0.05, n)
  const popeCrit = (input.useSidakForPope ?? true) ? popeTau.tauCriticalSidak : popeTau.tauCriticalPerTest

  const observations: ObservationReliabilityMetric[] = []
  const flaggedByBaarda: string[] = []
  const flaggedByPope: string[] = []
  let sumR = 0
  let minR = n > 0 ? 1 : 0
  let maxAbsW = 0
  let maxAbsTau = 0

  for (let i = 0; i < n; i += 1) {
    const id = input.observationIds[i]!
    const v = input.residuals[i] ?? 0
    const sig = input.priorSigmas[i]!
    const p = weights[i]!
    const qii = qvvDiag[i]!
    const r = rVec[i]!
    sumR += r
    if (r < minR) minR = r

    const testable = r > 1e-4 && qii > 1e-24 && input.dof > 0
    const denomW = priorSigma0 * Math.sqrt(Math.max(1e-24, qii))
    const wStat = testable ? v / denomW : 0
    const absW = Math.abs(wStat)
    const baardaFlagged = testable && absW > bMethod.k0

    const mdb = r > 1e-4 ? priorSigma0 * Math.sqrt(bMethod.lambda0 / (p * r)) : Number.POSITIVE_INFINITY
    const bnr = r > 1e-4 ? Math.sqrt((1 - r) / r) * bMethod.delta0 : Number.POSITIVE_INFINITY
    const extLambdaBar = Number.isFinite(bnr) ? bnr * bnr : Number.POSITIVE_INFINITY
    const estimatedBlunder = r > 1e-4 ? -v / r : 0

    const postDenom = globalChi2.posteriorSigma0 * Math.sqrt(Math.max(1e-24, qii))
    const tauStat = testable && postDenom > 1e-18 && input.dof > 1 ? Math.abs(v) / postDenom : 0
    const popeFlagged = testable && input.dof > 1 && tauStat > popeCrit

    if (absW > maxAbsW) maxAbsW = absW
    if (tauStat > maxAbsTau) maxAbsTau = tauStat
    if (baardaFlagged) flaggedByBaarda.push(id)
    if (popeFlagged) flaggedByPope.push(id)

    observations.push({
      id,
      index: i,
      residual: v,
      priorSigma: sig,
      weight: p,
      qvvDiag: qii,
      redundancy: r,
      wStatistic: wStat,
      absW,
      baardaFlagged,
      mdb,
      bnr,
      externalReliabilityLambdaBar: extLambdaBar,
      estimatedBlunder,
      tauStatistic: tauStat,
      popeFlagged
    })
  }

  return {
    bMethod,
    globalChi2,
    popeTau,
    meanRedundancy: n > 0 ? sumR / n : 0,
    minRedundancy: minR,
    maxAbsW,
    maxAbsTau,
    flaggedByBaarda,
    flaggedByPope,
    observations,
    ...(qvvMatrix ? { qvvMatrix } : {})
  }
}

// ======================= Iterative Baarda DIA =======================

export type DiaStepSnapshot<TSolution = unknown> = Readonly<{
  observationIds: ReadonlyArray<string>
  residuals: ReadonlyArray<number>
  priorSigmas: ReadonlyArray<number>
  redundancies?: ReadonlyArray<number>
  designMatrix?: ReadonlyArray<ReadonlyArray<number>>
  qxx?: ReadonlyArray<ReadonlyArray<number>>
  dof: number
  priorSigma0?: number
  converged?: boolean
  solution: TSolution
}>

export type DiaTraceEntry = Readonly<{
  step: number
  activeObservationCount: number
  dof: number
  pvv: number
  sigma0: number
  globalChi2Passed: boolean
  maxAbsW: number
  criticalK0: number
  suspectObservationId: string | null
  suspectW: number | null
  suspectRedundancy: number | null
  suspectResidual: number | null
  estimatedBlunder: number | null
  action: 'isolated' | 'stopped-clean' | 'stopped-rank-risk' | 'stopped-max-removals' | 'stopped-low-dof'
}>

export type IterativeBaardaDiaResult<TSolution = unknown> = Readonly<{
  convergedClean: boolean
  isolatedObservationIds: string[]
  estimatedBlunders: Array<{
    observationId: string
    step: number
    wStatistic: number
    redundancy: number
    residual: number
    estimatedBlunder: number
  }>
  trace: DiaTraceEntry[]
  finalReliability: ReliabilitySuiteResult | null
  finalSolution: TSolution | null
}>

/**
 * Iterative Baarda DIA (Detection - Identification - Adaptation):
 * Repeatedly detects max |w_i| > k_0(alpha_0), verifies that removing the
 * suspect observation keeps the network nonsingular, isolates it, and
 * re-adjusts until all remaining observations pass the B-method w-test.
 */
export function runIterativeBaardaDia<TSolution>(params: Readonly<{
  solve: (disabledIds: ReadonlySet<string>) => DiaStepSnapshot<TSolution> | null
  initialDisabledIds?: ReadonlyArray<string>
  alpha0?: number
  beta0?: number
  globalAlpha?: number
  popeAlpha?: number
  maxRemovals?: number
  minRedundancy?: number
  minDof?: number
}>): IterativeBaardaDiaResult<TSolution> {
  const alpha0 = params.alpha0 ?? 0.001
  const beta0 = params.beta0 ?? 0.80
  const maxRemovals = params.maxRemovals ?? 10
  const minRedundancy = params.minRedundancy ?? 0.05
  const minDof = params.minDof ?? 1

  const disabled = new Set<string>(params.initialDisabledIds ?? [])
  const isolatedObservationIds: string[] = []
  const estimatedBlunders: IterativeBaardaDiaResult<TSolution>['estimatedBlunders'] = []
  const trace: DiaTraceEntry[] = []

  let currentSnap = params.solve(disabled)
  if (!currentSnap) {
    return {
      convergedClean: false,
      isolatedObservationIds,
      estimatedBlunders,
      trace,
      finalReliability: null,
      finalSolution: null
    }
  }

  let finalReliability: ReliabilitySuiteResult | null = null

  for (let step = 1; step <= maxRemovals + 1; step += 1) {
    const reliability = computeReliabilitySuite({
      observationIds: currentSnap.observationIds,
      residuals: currentSnap.residuals,
      priorSigmas: currentSnap.priorSigmas,
      redundancies: currentSnap.redundancies,
      designMatrix: currentSnap.designMatrix,
      qxx: currentSnap.qxx,
      dof: currentSnap.dof,
      priorSigma0: currentSnap.priorSigma0,
      alpha0,
      beta0,
      globalAlpha: params.globalAlpha,
      popeAlpha: params.popeAlpha
    })
    finalReliability = reliability

    const candidates = reliability.observations
      .filter((o) => o.redundancy >= minRedundancy && o.baardaFlagged)
      .sort((a, b) => b.absW - a.absW)

    const top = candidates[0] ?? null
    if (!top) {
      trace.push({
        step,
        activeObservationCount: currentSnap.observationIds.length,
        dof: currentSnap.dof,
        pvv: reliability.globalChi2.pvv,
        sigma0: reliability.globalChi2.posteriorSigma0,
        globalChi2Passed: reliability.globalChi2.upperTailPassed,
        maxAbsW: reliability.maxAbsW,
        criticalK0: reliability.bMethod.k0,
        suspectObservationId: null,
        suspectW: null,
        suspectRedundancy: null,
        suspectResidual: null,
        estimatedBlunder: null,
        action: 'stopped-clean'
      })
      return {
        convergedClean: true,
        isolatedObservationIds,
        estimatedBlunders,
        trace,
        finalReliability,
        finalSolution: currentSnap.solution
      }
    }

    if (isolatedObservationIds.length >= maxRemovals) {
      trace.push({
        step,
        activeObservationCount: currentSnap.observationIds.length,
        dof: currentSnap.dof,
        pvv: reliability.globalChi2.pvv,
        sigma0: reliability.globalChi2.posteriorSigma0,
        globalChi2Passed: reliability.globalChi2.upperTailPassed,
        maxAbsW: top.absW,
        criticalK0: reliability.bMethod.k0,
        suspectObservationId: top.id,
        suspectW: top.wStatistic,
        suspectRedundancy: top.redundancy,
        suspectResidual: top.residual,
        estimatedBlunder: top.estimatedBlunder,
        action: 'stopped-max-removals'
      })
      break
    }

    if (currentSnap.dof <= minDof) {
      trace.push({
        step,
        activeObservationCount: currentSnap.observationIds.length,
        dof: currentSnap.dof,
        pvv: reliability.globalChi2.pvv,
        sigma0: reliability.globalChi2.posteriorSigma0,
        globalChi2Passed: reliability.globalChi2.upperTailPassed,
        maxAbsW: top.absW,
        criticalK0: reliability.bMethod.k0,
        suspectObservationId: top.id,
        suspectW: top.wStatistic,
        suspectRedundancy: top.redundancy,
        suspectResidual: top.residual,
        estimatedBlunder: top.estimatedBlunder,
        action: 'stopped-low-dof'
      })
      break
    }

    // Verify rank safety: removing top suspect must keep the network solvable
    const trialDisabled = new Set(disabled)
    trialDisabled.add(top.id)
    const nextSnap = params.solve(trialDisabled)
    if (!nextSnap || nextSnap.converged === false) {
      trace.push({
        step,
        activeObservationCount: currentSnap.observationIds.length,
        dof: currentSnap.dof,
        pvv: reliability.globalChi2.pvv,
        sigma0: reliability.globalChi2.posteriorSigma0,
        globalChi2Passed: reliability.globalChi2.upperTailPassed,
        maxAbsW: top.absW,
        criticalK0: reliability.bMethod.k0,
        suspectObservationId: top.id,
        suspectW: top.wStatistic,
        suspectRedundancy: top.redundancy,
        suspectResidual: top.residual,
        estimatedBlunder: top.estimatedBlunder,
        action: 'stopped-rank-risk'
      })
      break
    }

    disabled.add(top.id)
    isolatedObservationIds.push(top.id)
    estimatedBlunders.push({
      observationId: top.id,
      step,
      wStatistic: top.wStatistic,
      redundancy: top.redundancy,
      residual: top.residual,
      estimatedBlunder: top.estimatedBlunder
    })
    trace.push({
      step,
      activeObservationCount: currentSnap.observationIds.length,
      dof: currentSnap.dof,
      pvv: reliability.globalChi2.pvv,
      sigma0: reliability.globalChi2.posteriorSigma0,
      globalChi2Passed: reliability.globalChi2.upperTailPassed,
      maxAbsW: top.absW,
      criticalK0: reliability.bMethod.k0,
      suspectObservationId: top.id,
      suspectW: top.wStatistic,
      suspectRedundancy: top.redundancy,
      suspectResidual: top.residual,
      estimatedBlunder: top.estimatedBlunder,
      action: 'isolated'
    })
    currentSnap = nextSnap
  }

  return {
    convergedClean: false,
    isolatedObservationIds,
    estimatedBlunders,
    trace,
    finalReliability,
    finalSolution: currentSnap.solution
  }
}

// ======================= MAD-Scaled Huber Warm-Start -> IGG-III =======================

export const MAD_CONSISTENCY_CONSTANT = 1.4826

export type MadScaleResult = Readonly<{
  sigmaMad: number
  rawMad: number
  validCount: number
}>

/**
 * Compute robust scale estimate:
 *   sigma_MAD = 1.4826 * median_i( |v_i| / (sigma_i * sqrt(r_i)) )
 * over observations with redundancy r_i >= minRedundancy.
 * Resistant to up to 50% gross errors, preventing first-iteration blunder masking.
 */
export function computeMadSigmaScale(
  residuals: ReadonlyArray<number>,
  priorSigmas: ReadonlyArray<number>,
  redundancies: ReadonlyArray<number>,
  options: Readonly<{ minRedundancy?: number; minScale?: number }> = {}
): MadScaleResult {
  const minR = options.minRedundancy ?? 0.05
  const minScale = options.minScale ?? 1e-6
  const normalized: number[] = []
  for (let i = 0; i < residuals.length; i += 1) {
    const r = redundancies[i] ?? 0
    const sig = priorSigmas[i] ?? 1
    if (r >= minR && sig > 0 && Number.isFinite(residuals[i]!)) {
      normalized.push(Math.abs(residuals[i]!) / (sig * Math.sqrt(r)))
    }
  }
  if (normalized.length === 0) {
    // Fallback to all finite observations if none satisfy minRedundancy
    for (let i = 0; i < residuals.length; i += 1) {
      const sig = priorSigmas[i] ?? 1
      if (sig > 0 && Number.isFinite(residuals[i]!)) {
        normalized.push(Math.abs(residuals[i]!) / (sig * Math.sqrt(Math.max(0.05, redundancies[i] ?? 0.5))))
      }
    }
  }
  if (normalized.length === 0) {
    return { sigmaMad: Math.max(minScale, 1), rawMad: 0, validCount: 0 }
  }
  normalized.sort((a, b) => a - b)
  const mid = Math.floor(normalized.length / 2)
  const median =
    normalized.length % 2 === 1
      ? normalized[mid]!
      : 0.5 * (normalized[mid - 1]! + normalized[mid]!)
  const rawMad = MAD_CONSISTENCY_CONSTANT * median
  return {
    sigmaMad: Math.max(minScale, rawMad),
    rawMad,
    validCount: normalized.length
  }
}

/** Huber M-estimator equivalent weight factor (convex, globally convergent). */
export function huberWeightFactor(absStandardized: number, k0 = 1.345): number {
  if (!Number.isFinite(absStandardized) || absStandardized <= k0) return 1.0
  return k0 / absStandardized
}

/** Yang's IGG-III redescending M-estimator equivalent weight factor. */
export function igg3WeightFactor(
  absStandardized: number,
  k0 = 1.5,
  k1 = 3.0,
  minWeight = 1e-6
): number {
  if (!Number.isFinite(absStandardized) || absStandardized <= k0) return 1.0
  if (absStandardized >= k1) return minWeight
  const ratio = (k1 - absStandardized) / Math.max(1e-9, k1 - k0)
  return Math.max(minWeight, (k0 / absStandardized) * ratio * ratio)
}

export type RobustWeightUpdateResult = Readonly<{
  weights: number[]
  sigmaMad: number
  rawMad: number
  maxWeightDelta: number
  downweightedCount: number
  eliminatedCount: number
  stage: 'huber' | 'igg3'
}>

/**
 * Single IRLS robust weight update using MAD scale + Huber or IGG-III scheme.
 * Designed to be plugged directly into nonlinear plane/height/3D Gauss-Newton loops.
 */
export function computeRobustWeightUpdate(params: Readonly<{
  residuals: ReadonlyArray<number>
  priorSigmas: ReadonlyArray<number>
  redundancies: ReadonlyArray<number>
  previousWeights: ReadonlyArray<number>
  stage: 'huber' | 'igg3'
  k0?: number
  k1?: number
  huberC?: number
  minWeight?: number
  minScale?: number
  minRedundancy?: number
}>): RobustWeightUpdateResult {
  const k0 = params.k0 ?? 1.5
  const k1 = params.k1 ?? 3.0
  const huberC = params.huberC ?? 1.345
  const minWeight = params.minWeight ?? 1e-6
  const minR = params.minRedundancy ?? 0.05

  const mad = computeMadSigmaScale(params.residuals, params.priorSigmas, params.redundancies, {
    minRedundancy: minR,
    minScale: params.minScale ?? 0.5
  })

  const weights = new Array<number>(params.residuals.length).fill(1.0)
  let maxWeightDelta = 0
  let downweightedCount = 0
  let eliminatedCount = 0

  for (let i = 0; i < params.residuals.length; i += 1) {
    const r = Math.max(minR, params.redundancies[i] ?? 0)
    const sig = Math.max(1e-12, params.priorSigmas[i] ?? 1)
    const absStd = Math.abs(params.residuals[i] ?? 0) / Math.max(1e-12, mad.sigmaMad * sig * Math.sqrt(r))
    const nextW =
      params.stage === 'huber'
        ? huberWeightFactor(absStd, huberC)
        : igg3WeightFactor(absStd, k0, k1, minWeight)
    weights[i] = nextW
    const delta = Math.abs(nextW - (params.previousWeights[i] ?? 1))
    if (delta > maxWeightDelta) maxWeightDelta = delta
    if (nextW < 0.999) downweightedCount += 1
    if (nextW <= minWeight * 1.01) eliminatedCount += 1
  }

  return {
    weights,
    sigmaMad: mad.sigmaMad,
    rawMad: mad.rawMad,
    maxWeightDelta,
    downweightedCount,
    eliminatedCount,
    stage: params.stage
  }
}

export type RobustLinearIrlsResult = Readonly<{
  converged: boolean
  parameters: number[]
  residuals: number[]
  redundancies: number[]
  weightFactors: number[]
  covariance: Matrix
  sigmaMad: number
  sigma0Posterior: number
  dof: number
  iterations: number
  huberWarmStartPasses: number
  igg3RefinementPasses: number
}>

/**
 * Production linear robust estimation: Huber warm-start -> MAD-scaled IGG-III refinement.
 */
export function runRobustLinearIrls(params: Readonly<{
  designMatrix: ReadonlyArray<ReadonlyArray<number>>
  observations: ReadonlyArray<number>
  priorSigmas: ReadonlyArray<number>
  huberPasses?: number
  igg3Passes?: number
  k0?: number
  k1?: number
  huberC?: number
  minWeight?: number
  minScale?: number
  tolerance?: number
}>): RobustLinearIrlsResult | null {
  const n = params.observations.length
  const u = params.designMatrix[0]?.length ?? 0
  if (n === 0 || u === 0) return null

  const huberPasses = params.huberPasses ?? 3
  const igg3Passes = params.igg3Passes ?? 8
  const tol = params.tolerance ?? 1e-4
  const minWeight = params.minWeight ?? 1e-6
  let factors = new Array<number>(n).fill(1.0)
  let parameters = new Array<number>(u).fill(0)
  let residuals = new Array<number>(n).fill(0)
  let redundancies = new Array<number>(n).fill(0)
  let covariance: Matrix = []
  let lastSigmaMad = 1.0
  let totalIters = 0
  let huberCount = 0
  let igg3Count = 0
  let converged = false

  const solvePass = (wFactors: readonly number[]): boolean => {
    const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
    const rhs = new Array<number>(u).fill(0)
    const effW = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      const s = params.priorSigmas[i]!
      const w = Math.max(minWeight, wFactors[i]!) / (s * s)
      effW[i] = w
      const row = params.designMatrix[i]!
      const li = params.observations[i]!
      for (let a = 0; a < u; a += 1) {
        const ra = row[a]!
        if (ra === 0) continue
        rhs[a]! += ra * w * li
        for (let b = 0; b < u; b += 1) {
          const rb = row[b]!
          if (rb !== 0) N[a]![b]! += ra * w * rb
        }
      }
    }
    const inv = surveyMatrix.invert(N).inverse
    if (!inv) return false
    covariance = inv
    parameters = surveyMatrix.multiplyVector(inv, rhs)
    residuals = new Array<number>(n).fill(0)
    redundancies = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i += 1) {
      const row = params.designMatrix[i]!
      let ax = 0
      let aQa = 0
      for (let a = 0; a < u; a += 1) {
        const ra = row[a]!
        if (ra === 0) continue
        ax += ra * parameters[a]!
        for (let b = 0; b < u; b += 1) {
          const rb = row[b]!
          if (rb !== 0) aQa += ra * inv[a]![b]! * rb
        }
      }
      residuals[i] = ax - params.observations[i]!
      redundancies[i] = Math.max(0, Math.min(1, 1 - effW[i]! * aQa))
    }
    return true
  }

  // Initial OLS/WLS pass
  if (!solvePass(factors)) return null
  totalIters += 1

  // Stage 1: Huber warm-start (convex, safe against leverage masking)
  for (let pass = 0; pass < huberPasses; pass += 1) {
    const upd = computeRobustWeightUpdate({
      residuals,
      priorSigmas: params.priorSigmas,
      redundancies,
      previousWeights: factors,
      stage: 'huber',
      huberC: params.huberC ?? 1.345,
      minScale: params.minScale ?? 1e-6
    })
    lastSigmaMad = upd.sigmaMad
    factors = upd.weights
    if (!solvePass(factors)) break
    totalIters += 1
    huberCount += 1
    if (upd.maxWeightDelta < tol) break
  }

  // Stage 2: MAD-scaled IGG-III refinement (redescending gross-error rejection)
  for (let pass = 0; pass < igg3Passes; pass += 1) {
    const upd = computeRobustWeightUpdate({
      residuals,
      priorSigmas: params.priorSigmas,
      redundancies,
      previousWeights: factors,
      stage: 'igg3',
      k0: params.k0 ?? 1.5,
      k1: params.k1 ?? 3.0,
      minWeight,
      minScale: params.minScale ?? 1e-6
    })
    lastSigmaMad = upd.sigmaMad
    factors = upd.weights
    if (!solvePass(factors)) break
    totalIters += 1
    igg3Count += 1
    if (upd.maxWeightDelta < tol) {
      converged = true
      break
    }
  }

  const activeCount = factors.filter((w) => w > minWeight * 10).length
  const dof = Math.max(0, activeCount - u)
  let pvv = 0
  for (let i = 0; i < n; i += 1) {
    const s = params.priorSigmas[i]!
    pvv += (Math.max(minWeight, factors[i]!) * residuals[i]! * residuals[i]!) / (s * s)
  }
  const sigma0Posterior = dof > 0 ? Math.sqrt(pvv / dof) : lastSigmaMad

  return {
    converged,
    parameters,
    residuals,
    redundancies,
    weightFactors: factors,
    covariance,
    sigmaMad: lastSigmaMad,
    sigma0Posterior,
    dof,
    iterations: totalIters,
    huberWarmStartPasses: huberCount,
    igg3RefinementPasses: igg3Count
  }
}

// ======================= Exact Multi-Group Helmert VCE =======================

export type HvceObservationGroup = Readonly<{
  id: string
  /** Indices of scalar observations belonging to this group (in designMatrix / residuals / weights). */
  observationIndices: ReadonlyArray<number>
}>

export type HvceStepResult = Readonly<{
  groupIds: string[]
  /** Exact K x K Helmert cross-group trace matrix S. */
  sMatrix: Matrix
  /** K-element weighted residual squared sums W_i = v_i^T P_i v_i. */
  wVector: number[]
  /** Group redundancies r_i = n_i - tr(Q_xx N_i). */
  groupRedundancies: number[]
  /** Multiplicative variance component update factors theta_hat (solving S * theta = W). */
  varianceFactors: number[]
  method: 'exact-helmert' | 'forstner-fallback'
}>

/**
 * Compute one exact Multi-Group Helmert Variance Component Estimation step:
 *   S_ii = n_i - 2 * tr(Q_xx N_i) + tr((Q_xx N_i)^2)
 *   S_ij = tr(Q_xx N_i Q_xx N_j)   (i != j)
 *   W_i  = v_i^T P_i v_i
 *   S * gamma = W
 *
 * Works with fixed-datum Q_xx = N^-1, exact KKT minimal-constraint Q_xx, and
 * free-network Moore-Penrose pseudoinverse Q_xx = N^+.
 */
export function computeExactHvceStep(input: Readonly<{
  groups: ReadonlyArray<HvceObservationGroup>
  designMatrix: ReadonlyArray<ReadonlyArray<number>>
  /** Current effective observation weights P_i (already scaled by previous variance factors). */
  weights: ReadonlyArray<number>
  residuals: ReadonlyArray<number>
  qxx: ReadonlyArray<ReadonlyArray<number>>
}>): HvceStepResult {
  const K = input.groups.length
  const u = input.qxx.length
  const groupIds = input.groups.map((g) => g.id)

  // Build N_k = A_k^T P_k A_k and M_k = Q_xx N_k for each group k
  const mMatrices: Matrix[] = []
  const traces = new Array<number>(K).fill(0)
  const wVector = new Array<number>(K).fill(0)
  const groupRedundancies = new Array<number>(K).fill(0)

  for (let k = 0; k < K; k += 1) {
    const grp = input.groups[k]!
    const Nk = Array.from({ length: u }, () => new Array<number>(u).fill(0))
    let wk = 0
    for (const rowIdx of grp.observationIndices) {
      const w = input.weights[rowIdx]!
      const v = input.residuals[rowIdx]!
      wk += w * v * v
      const rowA = input.designMatrix[rowIdx]!
      const nz: number[] = []
      for (let j = 0; j < u; j += 1) {
        if (rowA[j] !== 0) nz.push(j)
      }
      for (let a = 0; a < nz.length; a += 1) {
        const ia = nz[a]!
        const aw = rowA[ia]! * w
        for (let b = a; b < nz.length; b += 1) {
          const ib = nz[b]!
          const val = aw * rowA[ib]!
          Nk[ia]![ib]! += val
          if (ia !== ib) Nk[ib]![ia]! += val
        }
      }
    }
    wVector[k] = wk

    // M_k = Q_xx * N_k
    const Mk = Array.from({ length: u }, () => new Array<number>(u).fill(0))
    let trk = 0
    for (let i = 0; i < u; i += 1) {
      const qi = input.qxx[i]!
      const mi = Mk[i]!
      for (let j = 0; j < u; j += 1) {
        let sum = 0
        for (let r = 0; r < u; r += 1) {
          const nrj = Nk[r]![j]!
          if (nrj !== 0) sum += qi[r]! * nrj
        }
        mi[j] = sum
      }
      trk += mi[i]!
    }
    mMatrices.push(Mk)
    traces[k] = trk
    groupRedundancies[k] = grp.observationIndices.length - trk
  }

  // Construct exact K x K trace matrix S
  const sMatrix = Array.from({ length: K }, () => new Array<number>(K).fill(0))
  for (let i = 0; i < K; i += 1) {
    const Mi = mMatrices[i]!
    for (let j = i; j < K; j += 1) {
      const Mj = mMatrices[j]!
      // tr(M_i * M_j) = sum_{a, b} (M_i)_{ab} * (M_j)_{ba}
      let trProd = 0
      for (let a = 0; a < u; a += 1) {
        const mia = Mi[a]!
        for (let b = 0; b < u; b += 1) {
          trProd += mia[b]! * Mj[b]![a]!
        }
      }
      if (i === j) {
        sMatrix[i]![i] = input.groups[i]!.observationIndices.length - 2 * traces[i]! + trProd
      } else {
        sMatrix[i]![j] = trProd
        sMatrix[j]![i] = trProd
      }
    }
  }

  const sInv = surveyMatrix.invert(sMatrix).inverse
  let method: 'exact-helmert' | 'forstner-fallback' = 'exact-helmert'
  let varianceFactors: number[]

  if (sInv) {
    varianceFactors = surveyMatrix.multiplyVector(sInv, wVector)
    const invalid = varianceFactors.some((v) => !Number.isFinite(v) || v <= 1e-9)
    if (invalid) {
      method = 'forstner-fallback'
      varianceFactors = wVector.map((w, k) => {
        const rk = groupRedundancies[k]!
        return rk > 1e-4 ? Math.max(1e-6, w / rk) : 1.0
      })
    }
  } else {
    method = 'forstner-fallback'
    varianceFactors = wVector.map((w, k) => {
      const rk = groupRedundancies[k]!
      return rk > 1e-4 ? Math.max(1e-6, w / rk) : 1.0
    })
  }

  return {
    groupIds,
    sMatrix,
    wVector,
    groupRedundancies,
    varianceFactors,
    method
  }
}

export type MultiGroupHvceIterationRecord = Readonly<{
  iteration: number
  groupVariances: Record<string, number>
  groupStdDevs: Record<string, number>
  stepFactors: Record<string, number>
  groupRedundancies: Record<string, number>
  maxRelativeChange: number
  method: 'exact-helmert' | 'forstner-fallback'
}>

export type MultiGroupHvceResult = Readonly<{
  converged: boolean
  iterations: number
  groupVariances: Record<string, number>
  groupStdDevs: Record<string, number>
  parameters: number[]
  residuals: number[]
  covariance: Matrix
  history: MultiGroupHvceIterationRecord[]
}>

/**
 * Iterative exact Multi-Group Helmert VCE for linear WLS systems with K >= 2 groups
 * (e.g. direction, distance, azimuth, leveling, GNSS).
 */
export function runExactMultiGroupHvce(params: Readonly<{
  designMatrix: ReadonlyArray<ReadonlyArray<number>>
  observations: ReadonlyArray<number>
  baseWeights: ReadonlyArray<number>
  groups: ReadonlyArray<HvceObservationGroup>
  initialVariances?: Readonly<Record<string, number>>
  maxIterations?: number
  tolerance?: number
}>): MultiGroupHvceResult | null {
  const n = params.observations.length
  const u = params.designMatrix[0]?.length ?? 0
  const K = params.groups.length
  if (n === 0 || u === 0 || K === 0) return null

  const maxIter = params.maxIterations ?? 20
  const tol = params.tolerance ?? 1e-3

  const obsGroup = new Int32Array(n).fill(-1)
  for (let k = 0; k < K; k += 1) {
    for (const idx of params.groups[k]!.observationIndices) {
      obsGroup[idx] = k
    }
  }

  const theta = params.groups.map((g) => Math.max(1e-9, params.initialVariances?.[g.id] ?? 1.0))
  const history: MultiGroupHvceIterationRecord[] = []
  let parameters = new Array<number>(u).fill(0)
  let residuals = new Array<number>(n).fill(0)
  let covariance: Matrix = []
  let converged = false

  for (let iter = 1; iter <= maxIter; iter += 1) {
    const effWeights = new Array<number>(n).fill(0)
    const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
    const rhs = new Array<number>(u).fill(0)

    for (let i = 0; i < n; i += 1) {
      const gk = obsGroup[i]!
      const scale = gk >= 0 ? theta[gk]! : 1.0
      const w = params.baseWeights[i]! / scale
      effWeights[i] = w
      const rowA = params.designMatrix[i]!
      const li = params.observations[i]!
      for (let a = 0; a < u; a += 1) {
        const ra = rowA[a]!
        if (ra === 0) continue
        rhs[a]! += ra * w * li
        for (let b = 0; b < u; b += 1) {
          const rb = rowA[b]!
          if (rb !== 0) N[a]![b]! += ra * w * rb
        }
      }
    }

    const qxx = surveyMatrix.invert(N).inverse
    if (!qxx) return null
    covariance = qxx
    parameters = surveyMatrix.multiplyVector(qxx, rhs)
    residuals = params.designMatrix.map(
      (row, i) => row.reduce((s, v, j) => s + v * parameters[j]!, 0) - params.observations[i]!
    )

    const step = computeExactHvceStep({
      groups: params.groups,
      designMatrix: params.designMatrix,
      weights: effWeights,
      residuals,
      qxx
    })

    let maxRelChange = 0
    const nextTheta = [...theta]
    for (let k = 0; k < K; k += 1) {
      const factor = Math.max(0.02, Math.min(50, step.varianceFactors[k]!))
      nextTheta[k] = theta[k]! * factor
      const rel = Math.abs(factor - 1)
      if (rel > maxRelChange) maxRelChange = rel
    }

    const groupVariances = Object.fromEntries(params.groups.map((g, k) => [g.id, nextTheta[k]!]))
    const groupStdDevs = Object.fromEntries(params.groups.map((g, k) => [g.id, Math.sqrt(nextTheta[k]!)]))
    const stepFactors = Object.fromEntries(params.groups.map((g, k) => [g.id, step.varianceFactors[k]!]))
    const groupRedundancies = Object.fromEntries(params.groups.map((g, k) => [g.id, step.groupRedundancies[k]!]))

    history.push({
      iteration: iter,
      groupVariances,
      groupStdDevs,
      stepFactors,
      groupRedundancies,
      maxRelativeChange: maxRelChange,
      method: step.method
    })

    for (let k = 0; k < K; k += 1) theta[k] = nextTheta[k]!
    if (maxRelChange < tol) {
      converged = true
      break
    }
  }

  // Final WLS evaluation at the converged variance components so parameters,
  // residuals, and covariance are 100% consistent with groupVariances.
  {
    const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
    const rhs = new Array<number>(u).fill(0)
    for (let i = 0; i < n; i += 1) {
      const gk = obsGroup[i]!
      const scale = gk >= 0 ? theta[gk]! : 1.0
      const w = params.baseWeights[i]! / scale
      const rowA = params.designMatrix[i]!
      const li = params.observations[i]!
      for (let a = 0; a < u; a += 1) {
        const ra = rowA[a]!
        if (ra === 0) continue
        rhs[a]! += ra * w * li
        for (let b = 0; b < u; b += 1) {
          const rb = rowA[b]!
          if (rb !== 0) N[a]![b]! += ra * w * rb
        }
      }
    }
    const qxxFinal = surveyMatrix.invert(N).inverse
    if (qxxFinal) {
      covariance = qxxFinal
      parameters = surveyMatrix.multiplyVector(qxxFinal, rhs)
      residuals = params.designMatrix.map(
        (row, i) => row.reduce((s, v, j) => s + v * parameters[j]!, 0) - params.observations[i]!
      )
    }
  }

  return {
    converged,
    iterations: history.length,
    groupVariances: Object.fromEntries(params.groups.map((g, k) => [g.id, theta[k]!])),
    groupStdDevs: Object.fromEntries(params.groups.map((g, k) => [g.id, Math.sqrt(theta[k]!)])),
    parameters,
    residuals,
    covariance,
    history
  }
}
