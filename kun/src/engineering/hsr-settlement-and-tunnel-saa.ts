/**
 * High-Speed Railway Subgrade/Bridge Settlement Curve Fitting & Track-Laying Assessment,
 * Tunnel SAA MEMS Chain Full-Section Reconstruction & DSMS Laser Convergence,
 * and Ballastless Slab Track Fine-Adjustment Smoothness QC Kernel
 *
 * Normative references:
 * - 《客运专线铁路无砟轨道铺设条件评估技术指南》（铁建设〔2006〕158号）
 * - 《高速铁路工程测量规范》（TB 10601）
 * - 《关于进一步明确软弱围岩及不良地质铁路隧道设计施工有关技术规定的通知》（工管办函〔2014〕75号）
 * - 铁道第三勘察设计院《高铁精密工程测量》（沉降预测模型 · TunMos_SAA · DSMS）
 */

// ======================= 1. Subgrade / Pier Settlement Curve Fitting & Assessment =======================

export type HsrStructureType = 'bridge-pier' | 'subgrade' | 'tunnel' | 'transition-zone'

export type SettlementStandardId = 'building-jgj8' | 'pit-gb50497' | 'highway-jtg' | 'hsr-tb10601'
export type TunnelStandardId = 'highway-jtg' | 'metro-gb50308' | 'railway-75'
export type TrackStandardId = 'hsr-tb10601' | 'metro-gb50308'

export type SettlementModelId =
  | 'load-time-exponential'
  | 'hyperbolic'
  | 'exponential'
  | 'hoshino'

export type SettlementEpochSample = Readonly<{
  day: number
  timestamp?: string
  /** Cumulative settlement in mm (accepts either negative e.g. -8.4 or positive magnitude 8.4; normalized internally to magnitude >= 0 while preserving sign convention). */
  settlementMm: number
  /** Fractional load ratio N_t / N_inf in (0, 1], default 1.0 during constant dead-load phase. */
  loadRatio?: number
}>

export type SettlementModelFitResult = Readonly<{
  modelId: SettlementModelId
  modelLabelZh: string
  formulaText: string
  finalSettlementMm: number
  postConstructionResidualMm: number
  correlationR: number
  rmseMm: number
  parameters: Record<string, number>
  curveSamples: Array<{ day: number; fittedSettlementMm: number }>
}>

export type SettlementSignConvention = 'auto' | 'negative-down' | 'positive-down'

export type PierSettlementPointEvaluation = Readonly<{
  pointId: string
  structureType: HsrStructureType
  standardId: SettlementStandardId
  standardLabelZh: string
  epochCount: number
  totalSpanDays: number
  constantLoadDays: number
  latestSettlementMm: number
  /** Dominant deformation direction without truncating heave (uplift) readings. */
  deformationDirection: 'settlement' | 'heave' | 'mixed' | 'stable'
  /** Signed latest cumulative deformation relative to epoch 0 (mm, negative = settlement when negative-down, positive = heave). */
  signedLatestMm: number
  /** Signed predicted asymptotic final deformation relative to epoch 0 (mm). */
  signedFinalMm: number
  /** Maximum positive uplift / heave excursion preserved without zero-clipping (mm >= 0). */
  maxHeaveMm: number
  /** Maximum downward settlement magnitude (mm >= 0). */
  maxSettlementMm: number
  recentMonthlyRateMm: number
  observedSamples: Array<{ day: number; settlementMm: number; signedDeformationMm?: number; loadRatio: number }>
  selectedModel: SettlementModelFitResult
  allModels: SettlementModelFitResult[]
  postSettlementLimitMm: number
  correlationLimitR: number
  correlationPassed: boolean
  durationPassed: boolean
  postSettlementPassed: boolean
  passed: boolean
  verdictZh: string
}>

export type AdjacentPierDifferentialRow = Readonly<{
  fromPointId: string
  toPointId: string
  fromPostSettlementMm: number
  toPostSettlementMm: number
  differentialPostSettlementMm: number
  limitMm: number
  passed: boolean
}>

export type SubgradeSettlementAssessmentReport = Readonly<{
  structureType: HsrStructureType
  settlementStandard: SettlementStandardId
  standardLabelZh: string
  preferredModel: SettlementModelId | 'auto-best'
  differentialLimitMm: number
  correlationLimitR: number
  pointEvaluations: PierSettlementPointEvaluation[]
  differentialRows: AdjacentPierDifferentialRow[]
  qualifiedPointCount: number
  exceededPointCount: number
  overallTrackLayingReady: boolean
  summaryMarkdown: string
}>

const STRUCTURE_POST_SETTLEMENT_LIMITS_MM: Readonly<Record<HsrStructureType, number>> = {
  'bridge-pier': 15.0,
  subgrade: 15.0,
  tunnel: 10.0,
  'transition-zone': 15.0
}

type SettlementStandardSpec = Readonly<{
  labelZh: string
  titleZh: string
  verdictTargetZh: string
  postLimitsMm: Readonly<Record<HsrStructureType, number>>
  differentialLimitMm: number
  minConstantLoadDays: number
  correlationLimitR: number
}>

const SETTLEMENT_STANDARD_SPECS: Readonly<Record<SettlementStandardId, SettlementStandardSpec>> = {
  'building-jgj8': {
    labelZh: '建筑变形测量规范 (JGJ 8-2016)',
    titleZh: '建筑与市政地基沉降回归预测与稳定评估摘要',
    verdictTargetZh: '地基沉降稳定控制条件',
    postLimitsMm: { 'bridge-pier': 20.0, subgrade: 20.0, tunnel: 15.0, 'transition-zone': 20.0 },
    differentialLimitMm: 10.0,
    minConstantLoadDays: 90,
    correlationLimitR: 0.9
  },
  'pit-gb50497': {
    labelZh: '建筑基坑工程监测技术标准 (GB 50497-2019)',
    titleZh: '深基坑与周边构筑物沉降回归预测评估摘要',
    verdictTargetZh: '基坑及周边建构筑物稳定控制条件',
    postLimitsMm: { 'bridge-pier': 30.0, subgrade: 30.0, tunnel: 20.0, 'transition-zone': 25.0 },
    differentialLimitMm: 10.0,
    minConstantLoadDays: 60,
    correlationLimitR: 0.9
  },
  'highway-jtg': {
    labelZh: '公路软土地基路堤设计与施工技术细则 (JTG/T D31-02)',
    titleZh: '公路路基与桥涵工后沉降预测评估摘要',
    verdictTargetZh: '公路工后沉降控制条件',
    postLimitsMm: { 'bridge-pier': 30.0, subgrade: 100.0, tunnel: 30.0, 'transition-zone': 50.0 },
    differentialLimitMm: 15.0,
    minConstantLoadDays: 120,
    correlationLimitR: 0.9
  },
  'hsr-tb10601': {
    labelZh: '高速铁路工程测量规范 (TB 10601 / 铁建设〔2006〕158号)',
    titleZh: '高铁线下工程沉降预测与无砟轨道铺设条件评估摘要',
    verdictTargetZh: '无砟轨道铺设条件',
    postLimitsMm: STRUCTURE_POST_SETTLEMENT_LIMITS_MM,
    differentialLimitMm: 5.0,
    minConstantLoadDays: 180,
    correlationLimitR: 0.92
  }
}

function computeCorrelationR(actual: readonly number[], predicted: readonly number[]): { r: number; rmse: number } {
  const n = actual.length
  if (n === 0) return { r: 0, rmse: 0 }
  const meanY = actual.reduce((s, v) => s + v, 0) / n
  let sse = 0
  let sst = 0
  for (let i = 0; i < n; i += 1) {
    const err = actual[i]! - predicted[i]!
    const dev = actual[i]! - meanY
    sse += err * err
    sst += dev * dev
  }
  const rmse = Math.sqrt(sse / n)
  if (sst < 1e-9) return { r: sse < 1e-9 ? 1 : 0, rmse }
  const r2 = Math.max(0, Math.min(1, 1 - sse / sst))
  return { r: Math.sqrt(r2), rmse }
}

function fitLoadTimeExponential(
  samples: readonly { dt: number; y: number; loadRatio: number }[],
  horizonDays: readonly number[]
): SettlementModelFitResult {
  // S_t = S_inf * (N_t / N_inf) * (1 - exp(-alpha * dt))
  const latestY = samples[samples.length - 1]?.y ?? 0
  let bestAlpha = 0.02
  let bestSInf = Math.abs(latestY) > 1e-6 ? latestY : 0.1
  let bestSse = Number.POSITIVE_INFINITY

  // Two-stage logarithmic + fine grid search over alpha in [0.0005, 0.25] day^-1
  const alphas: number[] = []
  for (let i = 0; i <= 140; i += 1) {
    alphas.push(0.0005 * Math.pow(500, i / 140))
  }
  for (const alpha of alphas) {
    let num = 0
    let den = 0
    for (const s of samples) {
      const phi = s.loadRatio * (1 - Math.exp(-alpha * Math.max(0, s.dt)))
      num += phi * s.y
      den += phi * phi
    }
    if (den < 1e-12) continue
    const rawSInf = num / den
    // Preserve sign direction without clipping opposite-sign (heave/settlement) values to zero
    const sInf =
      latestY >= 0
        ? Math.max(latestY * 0.95, rawSInf)
        : Math.min(latestY * 0.95, rawSInf)
    let sse = 0
    for (const s of samples) {
      const pred = sInf * s.loadRatio * (1 - Math.exp(-alpha * Math.max(0, s.dt)))
      sse += (s.y - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestAlpha = alpha
      bestSInf = sInf
    }
  }

  const preds = samples.map(
    (s) => bestSInf * s.loadRatio * (1 - Math.exp(-bestAlpha * Math.max(0, s.dt)))
  )
  const { r, rmse } = computeCorrelationR(samples.map((s) => s.y), preds)

  return {
    modelId: 'load-time-exponential',
    modelLabelZh: '荷载-时间指数曲线法（铁三院课件标准模型）',
    formulaText: `S(t) = ${bestSInf.toFixed(2)} · (Nt/N∞) · (1 - e^(-${bestAlpha.toFixed(4)}·Δt))`,
    finalSettlementMm: bestSInf,
    postConstructionResidualMm: Math.abs(bestSInf - latestY),
    correlationR: r,
    rmseMm: rmse,
    parameters: { sInfMm: bestSInf, alphaPerDay: bestAlpha },
    curveSamples: horizonDays.map((dt) => ({
      day: dt,
      fittedSettlementMm: bestSInf * (1 - Math.exp(-bestAlpha * Math.max(0, dt)))
    }))
  }
}

function fitExponentialThreePoint(
  samples: readonly { dt: number; y: number }[],
  horizonDays: readonly number[]
): SettlementModelFitResult {
  // S_t = S_0 + dS * (1 - exp(-alpha * dt)), S_inf = S_0 + dS
  const s0Fixed = samples[0]?.y ?? 0
  const latestY = samples[samples.length - 1]?.y ?? 0
  let bestAlpha = 0.02
  let bestS0 = s0Fixed
  let bestDs = Math.max(0.1, latestY - s0Fixed)
  let bestSse = Number.POSITIVE_INFINITY

  for (let i = 0; i <= 140; i += 1) {
    const alpha = 0.0005 * Math.pow(500, i / 140)
    const n = samples.length
    let sx = 0
    let sy = 0
    let sxx = 0
    let sxy = 0
    for (const s of samples) {
      const x = 1 - Math.exp(-alpha * Math.max(0, s.dt))
      sx += x
      sy += s.y
      sxx += x * x
      sxy += x * s.y
    }
    const det = n * sxx - sx * sx
    let s0 = s0Fixed
    let ds = latestY - s0Fixed
    if (Math.abs(det) > 1e-10) {
      s0 = (sxx * sy - sx * sxy) / det
      ds = (n * sxy - sx * sy) / det
    }
    let sse = 0
    for (const s of samples) {
      const pred = s0 + ds * (1 - Math.exp(-alpha * Math.max(0, s.dt)))
      sse += (s.y - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestAlpha = alpha
      bestS0 = s0
      bestDs = ds
    }
  }

  const sInf = bestS0 + bestDs
  const preds = samples.map(
    (s) => bestS0 + bestDs * (1 - Math.exp(-bestAlpha * Math.max(0, s.dt)))
  )
  const { r, rmse } = computeCorrelationR(samples.map((s) => s.y), preds)

  return {
    modelId: 'exponential',
    modelLabelZh: '指数曲线法（三点法广义回归）',
    formulaText: `S(t) = ${bestS0.toFixed(2)} + ${bestDs.toFixed(2)} · (1 - e^(-${bestAlpha.toFixed(4)}·Δt))`,
    finalSettlementMm: sInf,
    postConstructionResidualMm: Math.abs(sInf - latestY),
    correlationR: r,
    rmseMm: rmse,
    parameters: { s0Mm: bestS0, deltaSMm: bestDs, alphaPerDay: bestAlpha },
    curveSamples: horizonDays.map((dt) => ({
      day: dt,
      fittedSettlementMm: bestS0 + bestDs * (1 - Math.exp(-bestAlpha * Math.max(0, dt)))
    }))
  }
}

function fitHyperbolic(
  samples: readonly { dt: number; y: number }[],
  horizonDays: readonly number[]
): SettlementModelFitResult {
  // S_t = S_0 + dt / (a + b * dt)  =>  S_inf = S_0 + 1/b
  // Re-parameterize with half-settlement time tau = a / b > 0 and asymptotic gain G = 1 / b > 0:
  // S_t = S_0 + G * dt / (tau + dt)
  const s0Base = samples[0]?.y ?? 0
  const latestY = samples[samples.length - 1]?.y ?? 0
  const maxDt = Math.max(10, samples[samples.length - 1]?.dt ?? 60)

  let bestTau = 30
  let bestS0 = s0Base
  let bestG = Math.max(0.1, latestY - s0Base)
  let bestSse = Number.POSITIVE_INFINITY

  for (let i = 0; i <= 150; i += 1) {
    const tau = 0.5 * Math.pow(maxDt * 12, i / 150)
    const n = samples.length
    let sx = 0
    let sy = 0
    let sxx = 0
    let sxy = 0
    for (const s of samples) {
      const x = s.dt <= 0 ? 0 : s.dt / (tau + s.dt)
      sx += x
      sy += s.y
      sxx += x * x
      sxy += x * s.y
    }
    const det = n * sxx - sx * sx
    let s0 = s0Base
    let G = latestY - s0Base
    if (Math.abs(det) > 1e-10) {
      s0 = (sxx * sy - sx * sxy) / det
      G = (n * sxy - sx * sy) / det
    }
    let sse = 0
    for (const s of samples) {
      const pred = s0 + (G * Math.max(0, s.dt)) / (tau + Math.max(0, s.dt))
      sse += (s.y - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestTau = tau
      bestS0 = s0
      bestG = G
    }
  }

  const signedGain = Math.abs(bestG) < 1e-6 ? (bestG < 0 ? -1e-6 : 1e-6) : bestG
  const bParam = 1 / signedGain
  const aParam = bestTau * bParam
  const sInf = bestS0 + bestG
  const preds = samples.map(
    (s) => bestS0 + (bestG * Math.max(0, s.dt)) / (bestTau + Math.max(0, s.dt))
  )
  const { r, rmse } = computeCorrelationR(samples.map((s) => s.y), preds)

  return {
    modelId: 'hyperbolic',
    modelLabelZh: '双曲线法（铁建设〔2006〕158号标准法）',
    formulaText: `S(t) = ${bestS0.toFixed(2)} + Δt / (${aParam.toFixed(3)} + ${bParam.toFixed(4)}·Δt)`,
    finalSettlementMm: sInf,
    postConstructionResidualMm: Math.abs(sInf - latestY),
    correlationR: r,
    rmseMm: rmse,
    parameters: { s0Mm: bestS0, a: aParam, b: bParam, halfTimeDays: bestTau },
    curveSamples: horizonDays.map((dt) => ({
      day: dt,
      fittedSettlementMm: bestS0 + (bestG * Math.max(0, dt)) / (bestTau + Math.max(0, dt))
    }))
  }
}

function fitHoshino(
  samples: readonly { dt: number; y: number }[],
  horizonDays: readonly number[]
): SettlementModelFitResult {
  // S_t = S_0 + G * sqrt(dt) / (c + sqrt(dt)), where S_inf = S_0 + G
  const s0Base = samples[0]?.y ?? 0
  const latestY = samples[samples.length - 1]?.y ?? 0
  const maxSqrt = Math.sqrt(Math.max(10, samples[samples.length - 1]?.dt ?? 60))

  let bestC = 4
  let bestS0 = s0Base
  let bestG = Math.max(0.1, latestY - s0Base)
  let bestSse = Number.POSITIVE_INFINITY

  for (let i = 0; i <= 140; i += 1) {
    const c = 0.2 * Math.pow(maxSqrt * 15, i / 140)
    const n = samples.length
    let sx = 0
    let sy = 0
    let sxx = 0
    let sxy = 0
    for (const s of samples) {
      const rt = Math.sqrt(Math.max(0, s.dt))
      const x = rt / (c + rt)
      sx += x
      sy += s.y
      sxx += x * x
      sxy += x * s.y
    }
    const det = n * sxx - sx * sx
    let s0 = s0Base
    let G = latestY - s0Base
    if (Math.abs(det) > 1e-10) {
      s0 = (sxx * sy - sx * sxy) / det
      G = (n * sxy - sx * sy) / det
    }
    let sse = 0
    for (const s of samples) {
      const rt = Math.sqrt(Math.max(0, s.dt))
      const pred = s0 + (G * rt) / (c + rt)
      sse += (s.y - pred) ** 2
    }
    if (sse < bestSse) {
      bestSse = sse
      bestC = c
      bestS0 = s0
      bestG = G
    }
  }

  const B = 1 / Math.max(1e-6, bestC)
  const A = bestG * B
  const sInf = bestS0 + bestG
  const preds = samples.map((s) => {
    const rt = Math.sqrt(Math.max(0, s.dt))
    return bestS0 + (bestG * rt) / (bestC + rt)
  })
  const { r, rmse } = computeCorrelationR(samples.map((s) => s.y), preds)

  return {
    modelId: 'hoshino',
    modelLabelZh: '星野法（√t 地基固结经验模型）',
    formulaText: `S(t) = ${bestS0.toFixed(2)} + ${A.toFixed(3)}√Δt / (1 + ${B.toFixed(3)}√Δt)`,
    finalSettlementMm: sInf,
    postConstructionResidualMm: Math.abs(sInf - latestY),
    correlationR: r,
    rmseMm: rmse,
    parameters: { s0Mm: bestS0, A, B },
    curveSamples: horizonDays.map((dt) => {
      const rt = Math.sqrt(Math.max(0, dt))
      return { day: dt, fittedSettlementMm: bestS0 + (bestG * rt) / (bestC + rt) }
    })
  }
}

export function evaluateSubgradeSettlementPrediction(params: Readonly<{
  structureType?: HsrStructureType
  settlementStandard?: SettlementStandardId
  preferredModel?: SettlementModelId | 'auto-best'
  /** Sign convention: 'negative-down' (negative=settlement, positive=heave), 'positive-down', or 'auto' (default). */
  signConvention?: SettlementSignConvention
  postSettlementLimitMm?: number
  differentialLimitMm?: number
  minConstantLoadDays?: number // TB 10601 / 铁建设158号: >= 180 days (6 months); varies by standard
  pointSeries: ReadonlyArray<{
    pointId: string
    samples: ReadonlyArray<SettlementEpochSample>
  }>
}>): SubgradeSettlementAssessmentReport {
  const structureType = params.structureType ?? 'bridge-pier'
  const settlementStandard: SettlementStandardId = params.settlementStandard ?? 'hsr-tb10601'
  const spec = SETTLEMENT_STANDARD_SPECS[settlementStandard]
  const preferredModel = params.preferredModel ?? 'auto-best'
  const signConvention: SettlementSignConvention = params.signConvention ?? 'auto'
  const postLimitMm =
    params.postSettlementLimitMm ?? spec.postLimitsMm[structureType]
  const diffLimitMm = params.differentialLimitMm ?? spec.differentialLimitMm
  const minConstDays = params.minConstantLoadDays ?? spec.minConstantLoadDays
  const correlationLimitR = spec.correlationLimitR

  const pointEvaluations: PierSettlementPointEvaluation[] = []

  for (const item of params.pointSeries) {
    if (item.samples.length < 3) continue
    const sorted = [...item.samples].sort((a, b) => a.day - b.day)
    const t0 = sorted[0]!.day
    const baseVal = sorted[0]!.settlementMm

    // Preserve bidirectional settlement & heave (隆起) without ANY Math.max(0, ...) zero-clipping!
    const signedDeltas = sorted.map((s) => s.settlementMm - baseVal)
    const lastSigned = signedDeltas[signedDeltas.length - 1] ?? 0
    const maxPos = Math.max(0, ...signedDeltas)
    const maxNegAbs = Math.max(0, ...signedDeltas.map((v) => -v))

    // Determine coordinate alignment sign:
    // - 'negative-down': standard geotechnical convention (- = settlement, + = heave)
    // - 'positive-down': legacy settlement magnitude convention (+ = settlement, - = heave)
    // - 'auto': keep native signed values for fitting when all positive (or align negative settlement
    //   magnitude when series is predominantly downward), NEVER clipping opposite-sign heave points to 0!
    let signFlip = 1
    let maxHeaveMm = 0
    let maxSettlementMm = 0
    let deformationDirection: PierSettlementPointEvaluation['deformationDirection'] = 'stable'

    if (signConvention === 'negative-down') {
      signFlip = 1 // Keep native signed values (+ heave, - settlement) directly in regression!
      maxHeaveMm = maxPos
      maxSettlementMm = maxNegAbs
      deformationDirection =
        maxHeaveMm > 0.1 && maxSettlementMm > 0.1
          ? 'mixed'
          : lastSigned > 0.05
            ? 'heave'
            : lastSigned < -0.05
              ? 'settlement'
              : 'stable'
    } else if (signConvention === 'positive-down') {
      signFlip = 1
      maxSettlementMm = maxPos
      maxHeaveMm = maxNegAbs
      deformationDirection =
        maxHeaveMm > 0.1 && maxSettlementMm > 0.1
          ? 'mixed'
          : lastSigned < -0.05
            ? 'heave'
            : lastSigned > 0.05
              ? 'settlement'
              : 'stable'
    } else {
      // Auto mode: backward-compatible magnitude alignment for purely negative settlement series,
      // while preserving exact sign (no clipping!) for mixed/heave excursions.
      signFlip = lastSigned < 0 && maxPos < 0.05 ? -1 : 1
      if (maxPos > 0.05 && maxNegAbs > 0.05) {
        maxHeaveMm = maxPos
        maxSettlementMm = maxNegAbs
        deformationDirection = 'mixed'
      } else if (lastSigned < -0.05) {
        maxSettlementMm = maxNegAbs
        maxHeaveMm = maxPos
        deformationDirection = 'settlement'
      } else if (lastSigned > 0.05) {
        // Purely positive series in auto mode: preserve backward-compatible positive settlement interpretation
        // while keeping signedLatestMm intact (explicit negative-down classifies positive as heave)
        maxSettlementMm = maxPos
        maxHeaveMm = 0
        deformationDirection = 'settlement'
      }
    }

    const normSamples = sorted.map((s, idx) => ({
      dt: Math.max(0, s.day - t0),
      y: signedDeltas[idx]! * signFlip,
      signedY: signedDeltas[idx]!,
      loadRatio: Math.max(0.1, Math.min(1, s.loadRatio ?? 1.0))
    }))

    const totalSpanDays = normSamples[normSamples.length - 1]!.dt
    const constStartSample = normSamples.find((s) => s.loadRatio >= 0.99)
    const constantLoadDays = constStartSample
      ? Math.max(0, totalSpanDays - constStartSample.dt)
      : totalSpanDays
    const latestSettlementMm = normSamples[normSamples.length - 1]!.y

    // Recent 30-day rate
    const cutoffDt = Math.max(0, totalSpanDays - 30)
    const recentRef =
      [...normSamples].reverse().find((s) => s.dt <= cutoffDt) ?? normSamples[0]!
    const dtRecent = Math.max(1, totalSpanDays - recentRef.dt)
    const recentMonthlyRateMm = ((latestSettlementMm - recentRef.y) / dtRecent) * 30

    const maxPlotDay = Math.max(totalSpanDays + 180, 240)
    const horizonDays: number[] = []
    for (let step = 0; step <= 48; step += 1) {
      horizonDays.push(Math.round((maxPlotDay * step) / 48))
    }

    const mLoadExp = fitLoadTimeExponential(normSamples, horizonDays)
    const mHyper = fitHyperbolic(normSamples, horizonDays)
    const mExp = fitExponentialThreePoint(normSamples, horizonDays)
    const mHoshino = fitHoshino(normSamples, horizonDays)
    const allModels = [mLoadExp, mHyper, mExp, mHoshino]

    const selectedModel =
      preferredModel === 'auto-best'
        ? [...allModels].sort((a, b) => b.correlationR - a.correlationR)[0]!
        : allModels.find((m) => m.modelId === preferredModel) ?? mLoadExp

    const signedFinalMm = selectedModel.finalSettlementMm * signFlip
    const correlationPassed = selectedModel.correlationR >= correlationLimitR
    const durationPassed = constantLoadDays >= minConstDays
    const postSettlementPassed = Math.abs(selectedModel.postConstructionResidualMm) <= postLimitMm
    const passed = correlationPassed && postSettlementPassed

    const dirTag = deformationDirection === 'heave' ? '隆起' : deformationDirection === 'mixed' ? '隆沉复合变形' : '沉降'
    const verdictZh = !postSettlementPassed
      ? `按${spec.labelZh}：预测工后剩余${dirTag} ${selectedModel.postConstructionResidualMm.toFixed(2)} mm > 限差 ${postLimitMm.toFixed(1)} mm，暂不满足${spec.verdictTargetZh}，需延长观测/预压期或采取加固处置。`
      : !correlationPassed
        ? `按${spec.labelZh}：预测工后${dirTag} ${selectedModel.postConstructionResidualMm.toFixed(2)} mm 达标，但回归相关系数 R=${selectedModel.correlationR.toFixed(3)} < ${correlationLimitR.toFixed(2)}，变形尚未进入稳定收敛段，需加密继续观测。`
        : !durationPassed
          ? `按${spec.labelZh}：拟合 R=${selectedModel.correlationR.toFixed(3)} 且预测工后${dirTag} ${selectedModel.postConstructionResidualMm.toFixed(2)} mm ≤ ${postLimitMm.toFixed(1)} mm（恒载期 ${constantLoadDays.toFixed(0)} 天，距规范 ${minConstDays} 天尚需继续跟踪确认）。`
          : `满足${spec.verdictTargetZh}（${spec.labelZh}：R=${selectedModel.correlationR.toFixed(3)} ≥ ${correlationLimitR.toFixed(2)}，工后剩余${dirTag} ΔS=${selectedModel.postConstructionResidualMm.toFixed(2)} mm ≤ ${postLimitMm.toFixed(1)} mm）。`

    pointEvaluations.push({
      pointId: item.pointId,
      structureType,
      standardId: settlementStandard,
      standardLabelZh: spec.labelZh,
      epochCount: sorted.length,
      totalSpanDays,
      constantLoadDays,
      latestSettlementMm,
      deformationDirection,
      signedLatestMm: lastSigned,
      signedFinalMm,
      maxHeaveMm,
      maxSettlementMm,
      recentMonthlyRateMm,
      observedSamples: normSamples.map((s) => ({
        day: s.dt,
        settlementMm: s.y,
        signedDeformationMm: s.signedY,
        loadRatio: s.loadRatio
      })),
      selectedModel,
      allModels,
      postSettlementLimitMm: postLimitMm,
      correlationLimitR,
      correlationPassed,
      durationPassed,
      postSettlementPassed,
      passed,
      verdictZh
    })
  }

  const differentialRows: AdjacentPierDifferentialRow[] = []
  for (let i = 1; i < pointEvaluations.length; i += 1) {
    const prev = pointEvaluations[i - 1]!
    const cur = pointEvaluations[i]!
    const diff = Math.abs(
      cur.selectedModel.postConstructionResidualMm -
        prev.selectedModel.postConstructionResidualMm
    )
    differentialRows.push({
      fromPointId: prev.pointId,
      toPointId: cur.pointId,
      fromPostSettlementMm: prev.selectedModel.postConstructionResidualMm,
      toPostSettlementMm: cur.selectedModel.postConstructionResidualMm,
      differentialPostSettlementMm: diff,
      limitMm: diffLimitMm,
      passed: diff <= diffLimitMm
    })
  }

  const qualifiedPointCount = pointEvaluations.filter((p) => p.passed).length
  const exceededPointCount = pointEvaluations.length - qualifiedPointCount
  const diffAllPassed = differentialRows.every((d) => d.passed)
  const overallTrackLayingReady =
    pointEvaluations.length > 0 && exceededPointCount === 0 && diffAllPassed

  const mdLines = [
    `### ${spec.titleZh}`,
    `- **执行行业规范**：${spec.labelZh}`,
    `- **评估结构类型**：${structureType === 'bridge-pier' ? '桥梁墩台/建构筑基础' : structureType === 'subgrade' ? '路基/场平断面' : structureType === 'tunnel' ? '隧道仰拱/底板' : '路桥/路隧过渡段'}（工后沉降限差 ≤ ${postLimitMm.toFixed(1)} mm，相邻差异限差 ≤ ${diffLimitMm.toFixed(1)} mm，相关系数 R ≥ ${correlationLimitR.toFixed(2)}）`,
    `- **参评测点数**：${pointEvaluations.length} 点 ｜ **达标点数**：${qualifiedPointCount} 点 ｜ **综合稳定性判定**：**${overallTrackLayingReady ? `满足${spec.verdictTargetZh}` : '待继续观测或工程处置'}**`,
    '',
    '| 测点/墩台号 | 观测天数 | 实测累计沉降(mm) | 最优拟合模型 | 相关系数 R | 预测最终 S∞(mm) | 预测工后 ΔS(mm) | 评估结论 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...pointEvaluations.map(
      (p) =>
        `| ${p.pointId} | ${p.totalSpanDays.toFixed(0)}d (${p.epochCount}期) | ${p.latestSettlementMm.toFixed(2)} | ${p.selectedModel.modelLabelZh.split('（')[0]} | ${p.selectedModel.correlationR.toFixed(4)} | ${p.selectedModel.finalSettlementMm.toFixed(2)} | ${p.selectedModel.postConstructionResidualMm.toFixed(2)} | ${p.passed ? '达标' : '待复核/超限'} |`
    )
  ]

  return {
    structureType,
    settlementStandard,
    standardLabelZh: spec.labelZh,
    preferredModel,
    differentialLimitMm: diffLimitMm,
    correlationLimitR,
    pointEvaluations,
    differentialRows,
    qualifiedPointCount,
    exceededPointCount,
    overallTrackLayingReady,
    summaryMarkdown: mdLines.join('\n')
  }
}

// ======================= 2. Tunnel SAA Full-Section Reconstruction & DSMS Laser Convergence =======================

export type TunnelSaaEpochInput = Readonly<{
  epochLabel: string
  /** Tilt angles in degrees measured from positive X horizontal axis for each 0.5m MEMS segment along the arch. */
  segmentAnglesDeg: ReadonlyArray<number>
}>

export type TunnelSaaNodePoint = Readonly<{
  nodeIndex: number
  designX: number
  designZ: number
  currentX: number
  currentZ: number
  dxMm: number
  dzMm: number
  radialInwardMm: number
}>

export type TunnelSaaAnchorPoint = Readonly<{
  nodeIndex: number
  /** Known or total-station-measured current (X, Z) in meters. */
  measuredX: number
  measuredZ: number
  label?: string
}>

export type TunnelSaaClosureDiagnostics = Readonly<{
  dualEndClosed: boolean
  rawEndClosureDxMm: number
  rawEndClosureDzMm: number
  rawEndClosureNormMm: number
  anchorCount: number
  preFusionAnchorRmseMm: number
  postFusionAnchorRmseMm: number
  anchorResiduals: Array<{
    nodeIndex: number
    label?: string
    preDxMm: number
    preDzMm: number
    postDxMm: number
    postDzMm: number
  }>
}>

export type TunnelSaaReconstructionResult = Readonly<{
  sectionName: string
  tunnelStandard: TunnelStandardId
  standardLabelZh: string
  segmentLengthM: number
  segmentCount: number
  epochLabel: string
  crownNodeIndex: number
  crownSettlementMm: number
  waistConvergenceMm: number
  maxRadialInwardMm: number
  nodes: TunnelSaaNodePoint[]
  alertLevel: 'normal' | 'warning-ii' | 'alarm-i'
  closureDiagnostics?: TunnelSaaClosureDiagnostics
  summaryZh: string
}>

const TUNNEL_STANDARD_SPECS: Readonly<
  Record<TunnelStandardId, Readonly<{ labelZh: string; warnRateMmPerDay: number; alarmRateMmPerDay: number }>>
> = {
  'highway-jtg': {
    labelZh: '公路/市政隧道规范 (JTG/T 3660 / GB 50026)',
    warnRateMmPerDay: 3.0,
    alarmRateMmPerDay: 8.0
  },
  'metro-gb50308': {
    labelZh: '城市轨道交通工程测量规范 (GB/T 50308)',
    warnRateMmPerDay: 1.5,
    alarmRateMmPerDay: 3.0
  },
  'railway-75': {
    labelZh: '工管办函〔2014〕75号（铁路隧道）',
    warnRateMmPerDay: 2.0,
    alarmRateMmPerDay: 5.0
  }
}

/**
 * Reconstruct full tunnel arch profile & deformation field from 0.5m MEMS Shape Accel Array (`TunMos_SAA` principle).
 */
export function reconstructTunnelSaaSection(params: Readonly<{
  sectionName: string
  tunnelStandard?: TunnelStandardId
  segmentLengthM?: number // default 0.5 m
  originX?: number
  originZ?: number
  baselineAnglesDeg: ReadonlyArray<number>
  currentEpoch: TunnelSaaEpochInput
  ultimateAllowanceMm?: number // U_0, default 60 mm for weak rock HSR tunnel
  /** Optional known right-end (terminal node) coordinates in meters for dual-end Bowditch closure adjustment. */
  rightEndAnchor?: Readonly<{ measuredX: number; measuredZ: number }>
  /** Optional total-station prism anchors along the SAA chain for piecewise residual fusion. */
  totalStationAnchors?: ReadonlyArray<TunnelSaaAnchorPoint>
}>): TunnelSaaReconstructionResult {
  const tunnelStandard: TunnelStandardId = params.tunnelStandard ?? 'railway-75'
  const stdSpec = TUNNEL_STANDARD_SPECS[tunnelStandard]
  const segLen = params.segmentLengthM ?? 0.5
  const ox = params.originX ?? -6.5
  const oz = params.originZ ?? 0
  const m = Math.min(params.baselineAnglesDeg.length, params.currentEpoch.segmentAnglesDeg.length)
  const u0 = params.ultimateAllowanceMm ?? 60.0

  const baseCoords: Array<{ x: number; z: number }> = [{ x: ox, z: oz }]
  const curCoords: Array<{ x: number; z: number }> = [{ x: ox, z: oz }]

  for (let i = 0; i < m; i += 1) {
    const bRad = (params.baselineAnglesDeg[i]! * Math.PI) / 180
    const cRad = (params.currentEpoch.segmentAnglesDeg[i]! * Math.PI) / 180
    const prevB = baseCoords[i]!
    const prevC = curCoords[i]!
    baseCoords.push({
      x: prevB.x + segLen * Math.cos(bRad),
      z: prevB.z + segLen * Math.sin(bRad)
    })
    curCoords.push({
      x: prevC.x + segLen * Math.cos(cRad),
      z: prevC.z + segLen * Math.sin(cRad)
    })
  }

  // Optional dual-end closure + total-station anchor point fusion
  let closureDiagnostics: TunnelSaaClosureDiagnostics | undefined
  const anchors: TunnelSaaAnchorPoint[] = [...(params.totalStationAnchors ?? [])]
  if (params.rightEndAnchor && m > 0) {
    if (!anchors.some((a) => a.nodeIndex === m)) {
      anchors.push({
        nodeIndex: m,
        measuredX: params.rightEndAnchor.measuredX,
        measuredZ: params.rightEndAnchor.measuredZ,
        label: 'Right-End Closure Anchor'
      })
    }
  }

  if (anchors.length > 0 && m > 0) {
    const validAnchors = anchors
      .filter((a) => Number.isInteger(a.nodeIndex) && a.nodeIndex >= 0 && a.nodeIndex <= m)
      .sort((a, b) => a.nodeIndex - b.nodeIndex)

    if (validAnchors.length > 0) {
      const preResMap = new Map<number, { dx: number; dz: number }>()
      let preSqSum = 0
      for (const a of validAnchors) {
        const cur = curCoords[a.nodeIndex]!
        const dx = a.measuredX - cur.x
        const dz = a.measuredZ - cur.z
        preResMap.set(a.nodeIndex, { dx, dz })
        preSqSum += (dx * 1000) ** 2 + (dz * 1000) ** 2
      }
      const rawEnd = params.rightEndAnchor
        ? {
            dxMm: (params.rightEndAnchor.measuredX - curCoords[m]!.x) * 1000,
            dzMm: (params.rightEndAnchor.measuredZ - curCoords[m]!.z) * 1000
          }
        : { dxMm: 0, dzMm: 0 }

      // Build piecewise-linear control knots including node 0 (fixed origin if not anchored)
      const knots: Array<{ idx: number; dx: number; dz: number }> = []
      if (validAnchors[0]!.nodeIndex > 0) {
        knots.push({ idx: 0, dx: 0, dz: 0 })
      }
      for (const a of validAnchors) {
        const d = preResMap.get(a.nodeIndex)!
        knots.push({ idx: a.nodeIndex, dx: d.dx, dz: d.dz })
      }
      if (knots[knots.length - 1]!.idx < m) {
        const lastK = knots[knots.length - 1]!
        knots.push({ idx: m, dx: lastK.dx, dz: lastK.dz })
      }

      // Apply piecewise arc-length-proportional correction (Bowditch / spline anchor fusion)
      for (let i = 0; i <= m; i += 1) {
        let seg = 0
        while (seg < knots.length - 2 && knots[seg + 1]!.idx < i) {
          seg += 1
        }
        const k0 = knots[seg]!
        const k1 = knots[Math.min(knots.length - 1, seg + 1)]!
        const span = k1.idx - k0.idx
        const t = span > 0 ? Math.max(0, Math.min(1, (i - k0.idx) / span)) : 0
        curCoords[i] = {
          x: curCoords[i]!.x + k0.dx * (1 - t) + k1.dx * t,
          z: curCoords[i]!.z + k0.dz * (1 - t) + k1.dz * t
        }
      }

      let postSqSum = 0
      const anchorResiduals = validAnchors.map((a) => {
        const pre = preResMap.get(a.nodeIndex)!
        const postDx = (a.measuredX - curCoords[a.nodeIndex]!.x) * 1000
        const postDz = (a.measuredZ - curCoords[a.nodeIndex]!.z) * 1000
        postSqSum += postDx * postDx + postDz * postDz
        return {
          nodeIndex: a.nodeIndex,
          ...(a.label ? { label: a.label } : {}),
          preDxMm: Math.round(pre.dx * 100000) / 100,
          preDzMm: Math.round(pre.dz * 100000) / 100,
          postDxMm: Math.round(postDx * 100) / 100,
          postDzMm: Math.round(postDz * 100) / 100
        }
      })

      closureDiagnostics = {
        dualEndClosed: Boolean(params.rightEndAnchor),
        rawEndClosureDxMm: Math.round(rawEnd.dxMm * 100) / 100,
        rawEndClosureDzMm: Math.round(rawEnd.dzMm * 100) / 100,
        rawEndClosureNormMm: Math.round(Math.hypot(rawEnd.dxMm, rawEnd.dzMm) * 100) / 100,
        anchorCount: validAnchors.length,
        preFusionAnchorRmseMm: Math.round(Math.sqrt(preSqSum / validAnchors.length) * 100) / 100,
        postFusionAnchorRmseMm: Math.round(Math.sqrt(postSqSum / validAnchors.length) * 100) / 100,
        anchorResiduals
      }
    }
  }

  // Center of arch curvature (approximate centroid at base Z)
  const centerX =
    baseCoords.reduce((s, p) => s + p.x, 0) / Math.max(1, baseCoords.length)
  const centerZ = oz + 1.5

  let crownIdx = 0
  let maxZ = Number.NEGATIVE_INFINITY
  baseCoords.forEach((p, idx) => {
    if (p.z > maxZ) {
      maxZ = p.z
      crownIdx = idx
    }
  })

  const nodes: TunnelSaaNodePoint[] = baseCoords.map((bp, idx) => {
    const cp = curCoords[idx]!
    const dxMm = (cp.x - bp.x) * 1_000
    const dzMm = (cp.z - bp.z) * 1_000
    // Inward unit vector pointing from arch boundary toward tunnel center
    const vx = centerX - bp.x
    const vz = centerZ - bp.z
    const vNorm = Math.max(1e-6, Math.hypot(vx, vz))
    const radialInwardMm = (dxMm * vx + dzMm * vz) / vNorm
    return {
      nodeIndex: idx,
      designX: bp.x,
      designZ: bp.z,
      currentX: cp.x,
      currentZ: cp.z,
      dxMm,
      dzMm,
      radialInwardMm
    }
  })

  const crownSettlementMm = -(nodes[crownIdx]?.dzMm ?? 0)
  // Waist nodes around 35%~45% height on left and right sides
  const leftWaistIdx = Math.max(1, Math.floor(crownIdx * 0.45))
  const rightWaistIdx = Math.min(
    nodes.length - 1,
    crownIdx + Math.max(1, Math.floor((nodes.length - 1 - crownIdx) * 0.55))
  )
  const baseSpanM =
    (nodes[rightWaistIdx]?.designX ?? 0) - (nodes[leftWaistIdx]?.designX ?? 0)
  const curSpanM =
    (nodes[rightWaistIdx]?.currentX ?? 0) - (nodes[leftWaistIdx]?.currentX ?? 0)
  const waistConvergenceMm = (baseSpanM - curSpanM) * 1_000
  const maxRadialInwardMm =
    nodes.length > 0 ? Math.max(...nodes.map((n) => Math.abs(n.radialInwardMm))) : 0

  const peakDef = Math.max(Math.abs(crownSettlementMm), Math.abs(waistConvergenceMm), maxRadialInwardMm)
  const alertLevel: TunnelSaaReconstructionResult['alertLevel'] =
    peakDef >= (2 * u0) / 3 ? 'alarm-i' : peakDef >= u0 / 3 ? 'warning-ii' : 'normal'

  return {
    sectionName: params.sectionName,
    tunnelStandard,
    standardLabelZh: stdSpec.labelZh,
    segmentLengthM: segLen,
    segmentCount: m,
    epochLabel: params.currentEpoch.epochLabel,
    crownNodeIndex: crownIdx,
    crownSettlementMm,
    waistConvergenceMm,
    maxRadialInwardMm,
    nodes,
    alertLevel,
    ...(closureDiagnostics ? { closureDiagnostics } : {}),
    summaryZh: `断面 ${params.sectionName}（${m} 节 × ${segLen}m SAA 传感器链${closureDiagnostics ? `，双端闭合/锚点融合 ${closureDiagnostics.anchorCount} 点，融合前残差 ${closureDiagnostics.preFusionAnchorRmseMm.toFixed(2)}mm → ${closureDiagnostics.postFusionAnchorRmseMm.toFixed(2)}mm` : ''}）：拱顶累计下沉 ${crownSettlementMm.toFixed(2)} mm，拱腰水平收敛 ${waistConvergenceMm.toFixed(2)} mm，最大径向净空变形 ${maxRadialInwardMm.toFixed(2)} mm，按${stdSpec.labelZh}判定为「${alertLevel === 'alarm-i' ? 'Ⅰ级红色报警（U ≥ 2U₀/3）' : alertLevel === 'warning-ii' ? 'Ⅱ级综合预警（U₀/3 ≤ U < 2U₀/3）' : 'Ⅲ级正常施工状态（U < U₀/3）'}」。`
  }
}

export type DsmsConvergenceCheckResult = Readonly<{
  chordName: string
  tunnelStandard: TunnelStandardId
  standardLabelZh: string
  cumulativeConvergenceMm: number
  dailyRateMmPerDay: number
  accelerationMmPerDay2: number
  ultimateAllowanceMm: number
  managementTier: 'III-正常' | 'II-加强支护' | 'I-停工加固'
  adviceZh: string
}>

export function evaluateTunnelDsmsConvergence(params: Readonly<{
  chordName: string
  tunnelStandard?: TunnelStandardId
  ultimateAllowanceMm?: number
  samples: ReadonlyArray<{ day: number; chordLengthM: number }>
}>): DsmsConvergenceCheckResult {
  const tunnelStandard: TunnelStandardId = params.tunnelStandard ?? 'railway-75'
  const stdSpec = TUNNEL_STANDARD_SPECS[tunnelStandard]
  const u0 = params.ultimateAllowanceMm ?? 60.0
  const sorted = [...params.samples].sort((a, b) => a.day - b.day)
  if (sorted.length < 2) {
    return {
      chordName: params.chordName,
      tunnelStandard,
      standardLabelZh: stdSpec.labelZh,
      cumulativeConvergenceMm: 0,
      dailyRateMmPerDay: 0,
      accelerationMmPerDay2: 0,
      ultimateAllowanceMm: u0,
      managementTier: 'III-正常',
      adviceZh: '样本不足2期，请继续采集自动化激光弦长数据。'
    }
  }
  const initialL = sorted[0]!.chordLengthM
  const last = sorted[sorted.length - 1]!
  const prev = sorted[sorted.length - 2]!
  const cumulativeConvergenceMm = (initialL - last.chordLengthM) * 1_000
  const dt1 = Math.max(0.1, last.day - prev.day)
  const dailyRateMmPerDay = ((prev.chordLengthM - last.chordLengthM) * 1_000) / dt1

  let accelerationMmPerDay2 = 0
  if (sorted.length >= 3) {
    const prev2 = sorted[sorted.length - 3]!
    const dt0 = Math.max(0.1, prev.day - prev2.day)
    const rate0 = ((prev2.chordLengthM - prev.chordLengthM) * 1_000) / dt0
    accelerationMmPerDay2 = (dailyRateMmPerDay - rate0) / (0.5 * (dt0 + dt1))
  }

  const absU = Math.abs(cumulativeConvergenceMm)
  const absV = Math.abs(dailyRateMmPerDay)
  const managementTier: DsmsConvergenceCheckResult['managementTier'] =
    absU >= (2 * u0) / 3 || absV >= stdSpec.alarmRateMmPerDay
      ? 'I-停工加固'
      : absU >= u0 / 3 || absV >= stdSpec.warnRateMmPerDay
        ? 'II-加强支护'
        : 'III-正常'

  const adviceZh =
    managementTier === 'I-停工加固'
      ? `按${stdSpec.labelZh}：累计收敛 ${cumulativeConvergenceMm.toFixed(2)} mm（速率 ${dailyRateMmPerDay.toFixed(2)} mm/d，报警限值 ${stdSpec.alarmRateMmPerDay} mm/d）已触发Ⅰ级变形管理阈值，应立即暂停掌子面掘进、复核初期支护并加密量测！`
      : managementTier === 'II-加强支护'
        ? `按${stdSpec.labelZh}：累计收敛 ${cumulativeConvergenceMm.toFixed(2)} mm（速率 ${dailyRateMmPerDay.toFixed(2)} mm/d，预警限值 ${stdSpec.warnRateMmPerDay} mm/d）进入Ⅱ级预警区间，建议加强锚喷支护并缩短二衬施作步距。`
        : `按${stdSpec.labelZh}：累计收敛 ${cumulativeConvergenceMm.toFixed(2)} mm，日速率 ${dailyRateMmPerDay.toFixed(2)} mm/d，围岩收敛趋于稳定，可正常组织施工。`

  return {
    chordName: params.chordName,
    tunnelStandard,
    standardLabelZh: stdSpec.labelZh,
    cumulativeConvergenceMm,
    dailyRateMmPerDay,
    accelerationMmPerDay2,
    ultimateAllowanceMm: u0,
    managementTier,
    adviceZh
  }
}

// ======================= 3. Ballastless Slab Track Fine-Adjustment Smoothness QC =======================

export type SlabTrackMeasurementRow = Readonly<{
  mileageM: number
  gaugeDevMm: number
  crossLevelDevMm: number
  profileDevMm: number // vertical rail elevation deviation from design
  alignmentDevMm: number // horizontal centerline/alignment deviation from design
}>

export type SlabTrackQcRow = Readonly<{
  mileageM: number
  gaugeDevMm: number
  crossLevelDevMm: number
  twist3mMm: number
  chord10mProfileMm?: number
  chord10mAlignMm?: number
  chord30mProfileMm?: number
  chord30mAlignMm?: number
  chord300mProfileMm?: number
  chord300mAlignMm?: number
  passed: boolean
}>

export type SlabTrackLimits = Readonly<{
  gaugeMm: number
  crossLevelMm: number
  twist3mMm: number
  chord10mMm: number
  chord30mMm: number
  chord300mMm: number
}>

const TRACK_STANDARD_SPECS: Readonly<
  Record<TrackStandardId, Readonly<{ labelZh: string; limits: SlabTrackLimits }>>
> = {
  'hsr-tb10601': {
    labelZh: '高速铁路无砟轨道静态精调验收标准 (TB 10601)',
    limits: {
      gaugeMm: 1.0,
      crossLevelMm: 1.0,
      twist3mMm: 1.5,
      chord10mMm: 1.5,
      chord30mMm: 2.0,
      chord300mMm: 10.0
    }
  },
  'metro-gb50308': {
    labelZh: '城市轨道交通整体道床轨道精调标准 (GB/T 50308)',
    limits: {
      gaugeMm: 2.0,
      crossLevelMm: 2.0,
      twist3mMm: 2.0,
      chord10mMm: 2.0,
      chord30mMm: 3.0,
      chord300mMm: 12.0
    }
  }
}

export type SlabTrackFineAdjustmentReport = Readonly<{
  trackStandard: TrackStandardId
  standardLabelZh: string
  limits: SlabTrackLimits
  sleeperCount: number
  totalLengthM: number
  maxAbsGaugeDevMm: number
  maxAbsCrossLevelDevMm: number
  maxAbsTwist3mMm: number
  maxChord10mProfileMm: number
  maxChord10mAlignMm: number
  maxChord30mProfileMm: number
  maxChord30mAlignMm: number
  maxChord300mProfileMm: number
  maxChord300mAlignMm: number
  exceededCount: number
  passed: boolean
  rows: SlabTrackQcRow[]
}>

function interpolateAtMileage(
  sorted: readonly SlabTrackMeasurementRow[],
  targetM: number,
  getter: (r: SlabTrackMeasurementRow) => number
): number | undefined {
  if (sorted.length === 0) return undefined
  if (targetM < sorted[0]!.mileageM - 0.05 || targetM > sorted[sorted.length - 1]!.mileageM + 0.05) {
    return undefined
  }
  let lo = 0
  let hi = sorted.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]!.mileageM <= targetM) lo = mid
    else hi = mid
  }
  const a = sorted[lo]!
  const b = sorted[hi]!
  const span = b.mileageM - a.mileageM
  if (Math.abs(span) < 1e-6) return getter(a)
  const t = Math.max(0, Math.min(1, (targetM - a.mileageM) / span))
  return getter(a) * (1 - t) + getter(b) * t
}

/**
 * Independent quality check of ballastless / urban rail track fine-adjustment static smoothness.
 * - TB 10601 (HSR): gauge ±1mm, cross-level ±1mm, twist <=1.5mm, 10m chord <=1.5mm, 30m chord <=2.0mm, 300m chord <=10.0mm.
 * - GB/T 50308 (Metro): gauge ±2mm, cross-level ±2mm, twist <=2.0mm, 10m chord <=2.0mm, 30m chord <=3.0mm, 300m chord <=12.0mm.
 */
export function evaluateSlabTrackFineAdjustment(
  inputRows: ReadonlyArray<SlabTrackMeasurementRow>,
  options?: Readonly<{ trackStandard?: TrackStandardId }>
): SlabTrackFineAdjustmentReport {
  const trackStandard: TrackStandardId = options?.trackStandard ?? 'hsr-tb10601'
  const spec = TRACK_STANDARD_SPECS[trackStandard]
  const lim = spec.limits
  const sorted = [...inputRows].sort((a, b) => a.mileageM - b.mileageM)
  if (sorted.length === 0) {
    return {
      trackStandard,
      standardLabelZh: spec.labelZh,
      limits: lim,
      sleeperCount: 0,
      totalLengthM: 0,
      maxAbsGaugeDevMm: 0,
      maxAbsCrossLevelDevMm: 0,
      maxAbsTwist3mMm: 0,
      maxChord10mProfileMm: 0,
      maxChord10mAlignMm: 0,
      maxChord30mProfileMm: 0,
      maxChord30mAlignMm: 0,
      maxChord300mProfileMm: 0,
      maxChord300mAlignMm: 0,
      exceededCount: 0,
      passed: true,
      rows: []
    }
  }

  const computeMidChordVersine = (
    centerM: number,
    chordLenM: number,
    getter: (r: SlabTrackMeasurementRow) => number
  ): number | undefined => {
    const half = chordLenM * 0.5
    const vLeft = interpolateAtMileage(sorted, centerM - half, getter)
    const vMid = interpolateAtMileage(sorted, centerM, getter)
    const vRight = interpolateAtMileage(sorted, centerM + half, getter)
    if (vLeft === undefined || vMid === undefined || vRight === undefined) return undefined
    return vMid - 0.5 * (vLeft + vRight)
  }

  let maxAbsGaugeDevMm = 0
  let maxAbsCrossLevelDevMm = 0
  let maxAbsTwist3mMm = 0
  let maxChord10mProfileMm = 0
  let maxChord10mAlignMm = 0
  let maxChord30mProfileMm = 0
  let maxChord30mAlignMm = 0
  let maxChord300mProfileMm = 0
  let maxChord300mAlignMm = 0

  const rows: SlabTrackQcRow[] = sorted.map((r) => {
    const clBack = interpolateAtMileage(sorted, r.mileageM - 3.0, (x) => x.crossLevelDevMm)
    const twist3mMm = clBack !== undefined ? r.crossLevelDevMm - clBack : 0

    const c10P = computeMidChordVersine(r.mileageM, 10, (x) => x.profileDevMm)
    const c10A = computeMidChordVersine(r.mileageM, 10, (x) => x.alignmentDevMm)
    const c30P = computeMidChordVersine(r.mileageM, 30, (x) => x.profileDevMm)
    const c30A = computeMidChordVersine(r.mileageM, 30, (x) => x.alignmentDevMm)
    const c300P = computeMidChordVersine(r.mileageM, 300, (x) => x.profileDevMm)
    const c300A = computeMidChordVersine(r.mileageM, 300, (x) => x.alignmentDevMm)

    maxAbsGaugeDevMm = Math.max(maxAbsGaugeDevMm, Math.abs(r.gaugeDevMm))
    maxAbsCrossLevelDevMm = Math.max(maxAbsCrossLevelDevMm, Math.abs(r.crossLevelDevMm))
    maxAbsTwist3mMm = Math.max(maxAbsTwist3mMm, Math.abs(twist3mMm))
    if (c10P !== undefined) maxChord10mProfileMm = Math.max(maxChord10mProfileMm, Math.abs(c10P))
    if (c10A !== undefined) maxChord10mAlignMm = Math.max(maxChord10mAlignMm, Math.abs(c10A))
    if (c30P !== undefined) maxChord30mProfileMm = Math.max(maxChord30mProfileMm, Math.abs(c30P))
    if (c30A !== undefined) maxChord30mAlignMm = Math.max(maxChord30mAlignMm, Math.abs(c30A))
    if (c300P !== undefined) maxChord300mProfileMm = Math.max(maxChord300mProfileMm, Math.abs(c300P))
    if (c300A !== undefined) maxChord300mAlignMm = Math.max(maxChord300mAlignMm, Math.abs(c300A))

    const passed =
      Math.abs(r.gaugeDevMm) <= lim.gaugeMm &&
      Math.abs(r.crossLevelDevMm) <= lim.crossLevelMm &&
      Math.abs(twist3mMm) <= lim.twist3mMm &&
      (c10P === undefined || Math.abs(c10P) <= lim.chord10mMm) &&
      (c10A === undefined || Math.abs(c10A) <= lim.chord10mMm) &&
      (c30P === undefined || Math.abs(c30P) <= lim.chord30mMm) &&
      (c30A === undefined || Math.abs(c30A) <= lim.chord30mMm) &&
      (c300P === undefined || Math.abs(c300P) <= lim.chord300mMm) &&
      (c300A === undefined || Math.abs(c300A) <= lim.chord300mMm)

    return {
      mileageM: r.mileageM,
      gaugeDevMm: r.gaugeDevMm,
      crossLevelDevMm: r.crossLevelDevMm,
      twist3mMm,
      ...(c10P !== undefined ? { chord10mProfileMm: c10P } : {}),
      ...(c10A !== undefined ? { chord10mAlignMm: c10A } : {}),
      ...(c30P !== undefined ? { chord30mProfileMm: c30P } : {}),
      ...(c30A !== undefined ? { chord30mAlignMm: c30A } : {}),
      ...(c300P !== undefined ? { chord300mProfileMm: c300P } : {}),
      ...(c300A !== undefined ? { chord300mAlignMm: c300A } : {}),
      passed
    }
  })

  const exceededCount = rows.filter((r) => !r.passed).length
  const totalLengthM = sorted[sorted.length - 1]!.mileageM - sorted[0]!.mileageM

  return {
    trackStandard,
    standardLabelZh: spec.labelZh,
    limits: lim,
    sleeperCount: sorted.length,
    totalLengthM,
    maxAbsGaugeDevMm,
    maxAbsCrossLevelDevMm,
    maxAbsTwist3mMm,
    maxChord10mProfileMm,
    maxChord10mAlignMm,
    maxChord30mProfileMm,
    maxChord30mAlignMm,
    maxChord300mProfileMm,
    maxChord300mAlignMm,
    exceededCount,
    passed: exceededCount === 0,
    rows
  }
}

// ======================= 4. Deep Inclinometer Checksum Drift, Spiral Correction & Collar Tie-In =======================

export interface InclinometerDepthReading {
  /** Depth below collar (m, positive downward, e.g. 0.5, 1.0, ..., 30.0). */
  depthM: number
  /** A0 (A+) reading in mm per step (or calibrated displacement increment). */
  aPlusMm: number
  /** A180 (A-) reading in mm per step. */
  aMinusMm: number
  /** Optional B0 (B+) reading in mm per step. */
  bPlusMm?: number
  /** Optional B180 (B-) reading in mm per step. */
  bMinusMm?: number
  /** Optional measured casing groove spiral twist azimuth at this depth (degrees). */
  spiralAngleDeg?: number
}

export interface InclinometerDeepAuditInput {
  holeId: string
  /** Optional baseline (initial epoch) readings for computing differential deformation vs initial casing shape. */
  baselineReadings?: ReadonlyArray<InclinometerDepthReading>
  /** Current epoch readings along depth. */
  currentReadings: ReadonlyArray<InclinometerDepthReading>
  /** Optional uniform casing spiral twist rate (deg/m) when per-depth spiralAngleDeg is not supplied. */
  spiralRateDegPerM?: number
  /** Maximum allowed |checksum - meanChecksum| drift in mm (default 0.35 mm). */
  checksumDriftLimitMm?: number
  /** Optional total-station-measured collar horizontal displacement (mm) for collar tie-in correction. */
  collarTieIn?: Readonly<{
    measuredCollarXMm: number
    measuredCollarYMm?: number
    /** 'shift-toe' shifts the entire bottom-integrated profile by the collar discrepancy (when toe moved); 'top-down' integrates directly downward from collar. Default 'shift-toe'. */
    mode?: 'shift-toe' | 'top-down'
  }>
}

export interface InclinometerDepthAuditRow {
  depthM: number
  checksumAMm: number
  checksumADriftMm: number
  checksumAPassed: boolean
  checksumBMm?: number
  checksumBDriftMm?: number
  checksumBPassed?: boolean
  spiralAngleDeg: number
  rawIncAMm: number
  rawIncBMm: number
  correctedIncXMm: number
  correctedIncYMm: number
  /** Cumulative displacement X assuming fixed toe before collar tie-in (mm). */
  bottomFixedCumXMm: number
  bottomFixedCumYMm: number
  /** Final cumulative displacement X after spiral correction & collar tie-in (mm). */
  finalCumXMm: number
  finalCumYMm: number
}

export interface InclinometerDeepAuditResult {
  holeId: string
  depthCount: number
  maxDepthM: number
  meanChecksumAMm: number
  stdChecksumAMm: number
  maxChecksumADriftMm: number
  checksumDriftLimitMm: number
  checksumPassed: boolean
  failedChecksumDepthsM: number[]
  spiralCorrectionApplied: boolean
  collarTieInApplied: boolean
  collarDiscrepancyXMm: number
  collarDiscrepancyYMm: number
  maxAbsDisplacementXMm: number
  maxDisplacementDepthM: number
  rows: InclinometerDepthAuditRow[]
  summaryZh: string
}

function roundInc(val: number, digits = 3): number {
  if (!Number.isFinite(val)) return 0
  const f = 10 ** digits
  return Math.round((val + Number.EPSILON) * f) / f
}

/**
 * Deep inclinometer quality audit & profile calculation:
 * 1. A+ + A- (and B+ + B-) checksum zero-drift audit across all depths
 * 2. Casing spiral azimuth correction rotating (A, B) increments into true engineering (X, Y)
 * 3. Collar total-station horizontal displacement tie-in eliminating floating-toe bias
 */
export function auditInclinometerDeepProfile(
  input: InclinometerDeepAuditInput
): InclinometerDeepAuditResult {
  const holeId = input.holeId?.trim() || 'CX-01'
  const sorted = [...input.currentReadings].sort((a, b) => a.depthM - b.depthM)
  const limitMm = Math.max(0.05, input.checksumDriftLimitMm ?? 0.35)
  const spiralRate = input.spiralRateDegPerM ?? 0

  if (sorted.length === 0) {
    return {
      holeId,
      depthCount: 0,
      maxDepthM: 0,
      meanChecksumAMm: 0,
      stdChecksumAMm: 0,
      maxChecksumADriftMm: 0,
      checksumDriftLimitMm: limitMm,
      checksumPassed: true,
      failedChecksumDepthsM: [],
      spiralCorrectionApplied: false,
      collarTieInApplied: false,
      collarDiscrepancyXMm: 0,
      collarDiscrepancyYMm: 0,
      maxAbsDisplacementXMm: 0,
      maxDisplacementDepthM: 0,
      rows: [],
      summaryZh: `测斜孔 ${holeId} 无有效深度读数。`
    }
  }

  const baseMap = new Map<number, InclinometerDepthReading>()
  for (const b of input.baselineReadings ?? []) {
    baseMap.set(Math.round(b.depthM * 1000), b)
  }

  const checksumsA = sorted.map((r) => r.aPlusMm + r.aMinusMm)
  const meanChecksumA = checksumsA.reduce((s, v) => s + v, 0) / checksumsA.length
  const stdChecksumA = Math.sqrt(
    checksumsA.reduce((s, v) => s + (v - meanChecksumA) ** 2, 0) / checksumsA.length
  )

  const hasB = sorted.every((r) => r.bPlusMm !== undefined && r.bMinusMm !== undefined)
  const checksumsB = hasB ? sorted.map((r) => r.bPlusMm! + r.bMinusMm!) : []
  const meanChecksumB = hasB
    ? checksumsB.reduce((s, v) => s + v, 0) / checksumsB.length
    : 0

  const spiralCorrectionApplied =
    Math.abs(spiralRate) > 1e-6 ||
    sorted.some((r) => r.spiralAngleDeg !== undefined && Math.abs(r.spiralAngleDeg) > 1e-6)

  // Step 1: Compute per-depth checksum drift and spiral-corrected incremental displacements
  const perDepth = sorted.map((r, idx) => {
    const base = baseMap.get(Math.round(r.depthM * 1000))
    const curIncA = 0.5 * (r.aPlusMm - r.aMinusMm)
    const baseIncA = base ? 0.5 * (base.aPlusMm - base.aMinusMm) : 0
    const rawIncA = curIncA - baseIncA

    const curIncB = hasB ? 0.5 * (r.bPlusMm! - r.bMinusMm!) : 0
    const baseIncB =
      hasB && base && base.bPlusMm !== undefined && base.bMinusMm !== undefined
        ? 0.5 * (base.bPlusMm - base.bMinusMm)
        : 0
    const rawIncB = curIncB - baseIncB

    const spiralAngleDeg = r.spiralAngleDeg ?? r.depthM * spiralRate
    const rad = (spiralAngleDeg * Math.PI) / 180
    const cosT = Math.cos(rad)
    const sinT = Math.sin(rad)

    const correctedIncX = rawIncA * cosT - rawIncB * sinT
    const correctedIncY = rawIncA * sinT + rawIncB * cosT

    const cA = checksumsA[idx]!
    const driftA = cA - meanChecksumA
    const cAPass = Math.abs(driftA) <= limitMm

    const cB = hasB ? checksumsB[idx]! : undefined
    const driftB = cB !== undefined ? cB - meanChecksumB : undefined
    const cBPass = driftB !== undefined ? Math.abs(driftB) <= limitMm : undefined

    return {
      depthM: r.depthM,
      cA,
      driftA,
      cAPass,
      cB,
      driftB,
      cBPass,
      spiralAngleDeg,
      rawIncA,
      rawIncB,
      correctedIncX,
      correctedIncY
    }
  })

  // Step 2: Integrate from bottom (fixed toe at deepest reading) upward to collar
  const n = perDepth.length
  const bottomFixedX = Array<number>(n).fill(0)
  const bottomFixedY = Array<number>(n).fill(0)
  let accX = 0
  let accY = 0
  for (let i = n - 1; i >= 0; i -= 1) {
    accX += perDepth[i]!.correctedIncX
    accY += perDepth[i]!.correctedIncY
    bottomFixedX[i] = accX
    bottomFixedY[i] = accY
  }

  // Step 3: Collar total-station tie-in correction
  let collarTieInApplied = false
  let collarDiscrepancyX = 0
  let collarDiscrepancyY = 0
  const finalX = [...bottomFixedX]
  const finalY = [...bottomFixedY]

  if (input.collarTieIn) {
    collarTieInApplied = true
    const collarTargetX = input.collarTieIn.measuredCollarXMm
    const collarTargetY = input.collarTieIn.measuredCollarYMm ?? bottomFixedY[0]!
    collarDiscrepancyX = collarTargetX - bottomFixedX[0]!
    collarDiscrepancyY = collarTargetY - bottomFixedY[0]!
    const mode = input.collarTieIn.mode ?? 'shift-toe'
    if (mode === 'top-down') {
      // Top-down integration starting from exact total-station collar coordinate
      let curX = collarTargetX
      let curY = collarTargetY
      for (let i = 0; i < n; i += 1) {
        finalX[i] = curX
        finalY[i] = curY
        curX -= perDepth[i]!.correctedIncX
        curY -= perDepth[i]!.correctedIncY
      }
    } else {
      // Rigid shift (floating toe assumption): shift entire profile so collar matches TS exactly
      for (let i = 0; i < n; i += 1) {
        finalX[i] = bottomFixedX[i]! + collarDiscrepancyX
        finalY[i] = bottomFixedY[i]! + collarDiscrepancyY
      }
    }
  }

  let maxChecksumADrift = 0
  const failedDepths: number[] = []
  let maxAbsDispX = 0
  let maxDispDepthM = sorted[0]!.depthM

  const rows: InclinometerDepthAuditRow[] = perDepth.map((d, idx) => {
    const absDrift = Math.abs(d.driftA)
    if (absDrift > maxChecksumADrift) maxChecksumADrift = absDrift
    if (!d.cAPass || d.cBPass === false) failedDepths.push(d.depthM)
    if (Math.abs(finalX[idx]!) > maxAbsDispX) {
      maxAbsDispX = Math.abs(finalX[idx]!)
      maxDispDepthM = d.depthM
    }
    return {
      depthM: d.depthM,
      checksumAMm: roundInc(d.cA, 4),
      checksumADriftMm: roundInc(d.driftA, 4),
      checksumAPassed: d.cAPass,
      ...(d.cB !== undefined ? { checksumBMm: roundInc(d.cB, 4) } : {}),
      ...(d.driftB !== undefined ? { checksumBDriftMm: roundInc(d.driftB, 4) } : {}),
      ...(d.cBPass !== undefined ? { checksumBPassed: d.cBPass } : {}),
      spiralAngleDeg: roundInc(d.spiralAngleDeg, 3),
      rawIncAMm: roundInc(d.rawIncA, 4),
      rawIncBMm: roundInc(d.rawIncB, 4),
      correctedIncXMm: roundInc(d.correctedIncX, 4),
      correctedIncYMm: roundInc(d.correctedIncY, 4),
      bottomFixedCumXMm: roundInc(bottomFixedX[idx]!, 3),
      bottomFixedCumYMm: roundInc(bottomFixedY[idx]!, 3),
      finalCumXMm: roundInc(finalX[idx]!, 3),
      finalCumYMm: roundInc(finalY[idx]!, 3)
    }
  })

  const checksumPassed = failedDepths.length === 0
  const maxDepthM = sorted[sorted.length - 1]!.depthM

  return {
    holeId,
    depthCount: n,
    maxDepthM,
    meanChecksumAMm: roundInc(meanChecksumA, 4),
    stdChecksumAMm: roundInc(stdChecksumA, 4),
    maxChecksumADriftMm: roundInc(maxChecksumADrift, 4),
    checksumDriftLimitMm: limitMm,
    checksumPassed,
    failedChecksumDepthsM: failedDepths,
    spiralCorrectionApplied,
    collarTieInApplied,
    collarDiscrepancyXMm: roundInc(collarDiscrepancyX, 3),
    collarDiscrepancyYMm: roundInc(collarDiscrepancyY, 3),
    maxAbsDisplacementXMm: roundInc(maxAbsDispX, 3),
    maxDisplacementDepthM: maxDispDepthM,
    rows,
    summaryZh: [
      `测斜孔 ${holeId}（最大孔深 ${maxDepthM.toFixed(1)}m，${n} 个深度点）`,
      `A++A- 校验和审计${checksumPassed ? '通过' : `发现 ${failedDepths.length} 处漂移超限`}（均值 ${meanChecksumA.toFixed(3)}mm，最大漂移 ${maxChecksumADrift.toFixed(3)}mm / 限值 ${limitMm.toFixed(2)}mm）`,
      spiralCorrectionApplied ? '已应用套管螺旋角修正' : '无套管螺旋角输入',
      collarTieInApplied
        ? `已联测管口全站仪水平位移（管口较差 ΔX=${collarDiscrepancyX >= 0 ? '+' : ''}${collarDiscrepancyX.toFixed(2)}mm）`
        : '按孔底固定端积分',
      `最大水平位移 ${maxAbsDispX.toFixed(2)}mm（位于深度 ${maxDispDepthM.toFixed(1)}m）`
    ].join('；')
  }
}
