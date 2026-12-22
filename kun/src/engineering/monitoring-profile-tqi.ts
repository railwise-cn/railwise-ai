/**
 * Longitudinal Profile, Peck Gaussian Settlement Trough, Multi-Template Tunnel
 * Cross-Section Clearance Envelopes (GB 50157 Metro A/B/C), and 200m Track Quality Index (TQI)
 * （纵断面沉降槽 Peck 拟合、多断面模板与地铁 A/B/C 型车限界侵限、时空热力图与 200m 轨道 TQI 引擎）
 *
 * Pure TypeScript deterministic module (shared by Kun runtime & Electron renderer).
 */

function round(value: number, digits = 4): number {
  if (!Number.isFinite(value)) return 0
  const f = 10 ** digits
  return Math.round((value + Number.EPSILON) * f) / f
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

// ======================= 1. Longitudinal Profile, Gradient, Curvature & Peck Trough =======================

export interface LongitudinalProfilePoint {
  pointId: string
  /** Mileage / chainage in meters (e.g. 12350.0 for K12+350). */
  mileageM: number
  /** Cumulative settlement (mm, negative = settlement, positive = heave). */
  settlementMm: number
  /** Optional lateral horizontal displacement (mm). */
  horizontalMm?: number
}

export interface LongitudinalProfileSegmentStat {
  fromPointId: string
  toPointId: string
  fromMileageM: number
  toMileageM: number
  distanceM: number
  differentialSettlementMm: number
  /** Longitudinal settlement gradient ΔS / ΔL in ‰ (mm/m). */
  gradientPermille: number
}

export interface LongitudinalCurvaturePoint {
  pointId: string
  mileageM: number
  settlementMm: number
  /** Approximate longitudinal curvature κ (1/m). */
  curvaturePerM: number
  /** Equivalent radius of curvature R_k = 1 / |κ| in meters (capped at 1e7 when flat). */
  curvatureRadiusM: number
}

export interface LongitudinalProfileAnalysisResult {
  pointCount: number
  totalLengthM: number
  points: LongitudinalProfilePoint[]
  segments: LongitudinalProfileSegmentStat[]
  curvatures: LongitudinalCurvaturePoint[]
  maxSettlementPoint: LongitudinalProfilePoint | null
  maxHeavePoint: LongitudinalProfilePoint | null
  maxAbsGradientPermille: number
  minCurvatureRadiusM: number
  summaryZh: string
}

export function analyzeLongitudinalProfile(
  inputPoints: readonly LongitudinalProfilePoint[]
): LongitudinalProfileAnalysisResult {
  const points = [...inputPoints]
    .filter((p) => Number.isFinite(p.mileageM) && Number.isFinite(p.settlementMm))
    .sort((a, b) => a.mileageM - b.mileageM)

  if (points.length === 0) {
    return {
      pointCount: 0,
      totalLengthM: 0,
      points: [],
      segments: [],
      curvatures: [],
      maxSettlementPoint: null,
      maxHeavePoint: null,
      maxAbsGradientPermille: 0,
      minCurvatureRadiusM: 1e7,
      summaryZh: '纵断面缺少有效里程测点数据。'
    }
  }

  const segments: LongitudinalProfileSegmentStat[] = []
  let maxAbsGradient = 0
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!
    const cur = points[i]!
    const dist = Math.max(1e-6, cur.mileageM - prev.mileageM)
    const diffMm = cur.settlementMm - prev.settlementMm
    const gradPermille = diffMm / dist // mm / m == ‰
    maxAbsGradient = Math.max(maxAbsGradient, Math.abs(gradPermille))
    segments.push({
      fromPointId: prev.pointId,
      toPointId: cur.pointId,
      fromMileageM: prev.mileageM,
      toMileageM: cur.mileageM,
      distanceM: round(dist, 3),
      differentialSettlementMm: round(diffMm, 3),
      gradientPermille: round(gradPermille, 4)
    })
  }

  // 3-point finite-difference curvature radius for interior points (converting mm -> m)
  const curvatures: LongitudinalCurvaturePoint[] = []
  let minRadiusM = 1e7
  for (let i = 1; i < points.length - 1; i += 1) {
    const p0 = points[i - 1]!
    const p1 = points[i]!
    const p2 = points[i + 1]!
    const h1 = Math.max(1e-4, p1.mileageM - p0.mileageM)
    const h2 = Math.max(1e-4, p2.mileageM - p1.mileageM)
    const y0 = p0.settlementMm / 1000
    const y1 = p1.settlementMm / 1000
    const y2 = p2.settlementMm / 1000

    const dyDx = (y2 - y0) / (h1 + h2)
    const d2yDx2 = (2 * ((y2 - y1) / h2 - (y1 - y0) / h1)) / (h1 + h2)
    const kappa = d2yDx2 / Math.pow(1 + dyDx * dyDx, 1.5)
    const absK = Math.abs(kappa)
    const radiusM = absK > 1e-7 ? Math.min(1e7, 1 / absK) : 1e7
    minRadiusM = Math.min(minRadiusM, radiusM)

    curvatures.push({
      pointId: p1.pointId,
      mileageM: p1.mileageM,
      settlementMm: p1.settlementMm,
      curvaturePerM: round(kappa, 8),
      curvatureRadiusM: round(radiusM, 1)
    })
  }

  let maxSettlementPoint = points[0]!
  let maxHeavePoint = points[0]!
  for (const p of points) {
    if (p.settlementMm < maxSettlementPoint.settlementMm) maxSettlementPoint = p
    if (p.settlementMm > maxHeavePoint.settlementMm) maxHeavePoint = p
  }

  const totalLengthM = round(points[points.length - 1]!.mileageM - points[0]!.mileageM, 3)

  return {
    pointCount: points.length,
    totalLengthM,
    points,
    segments,
    curvatures,
    maxSettlementPoint,
    maxHeavePoint,
    maxAbsGradientPermille: round(maxAbsGradient, 4),
    minCurvatureRadiusM: round(minRadiusM, 1),
    summaryZh: `纵断面共 ${points.length} 点（长度 ${totalLengthM.toFixed(1)}m）：最大下沉 ${maxSettlementPoint.pointId}(${maxSettlementPoint.settlementMm.toFixed(2)}mm)，最大隆起 ${maxHeavePoint.pointId}(+${maxHeavePoint.settlementMm.toFixed(2)}mm)，最大差异沉降坡度 ${maxAbsGradient.toFixed(3)}‰，最小曲率半径 ${minRadiusM >= 1e6 ? '>1,000,000' : minRadiusM.toFixed(0)}m。`
  }
}

export interface PeckTroughInput {
  /** Transverse or longitudinal profile samples (positionM = distance or mileage in m, settlementMm in mm). */
  samples: ReadonlyArray<{ positionM: number; settlementMm: number; pointId?: string }>
  /** Tunnel outer excavation diameter D in meters (default 6.2 m for standard metro shield). */
  tunnelDiameterM?: number
  /** Optional tunnel axis buried depth z0 in meters (to compute trough width parameter K = i / z0). */
  tunnelDepthZ0M?: number
}

export interface PeckTroughFitResult {
  /** Fitted peak settlement S_max (mm, retains sign: negative = trough, positive = heave mound). */
  sMaxMm: number
  /** Settlement trough width parameter i (distance from center to inflection point, m). */
  troughWidthIM: number
  /** Fitted trough center coordinate x0 (m). */
  centerX0M: number
  /** Tunnel outer diameter D (m). */
  tunnelDiameterM: number
  /** Ground volume loss rate V_l = (sqrt(2π) * i * |S_max|) / (π * D^2 / 4) in percent (%). */
  groundLossRatePct: number
  /** Trough width factor K = i / z0 when z0 is supplied. */
  troughWidthFactorK: number | null
  rSquared: number
  rmseMm: number
  fittedCurve: Array<{ positionM: number; fittedMm: number }>
  svg: string
  summaryZh: string
}

function solve3x3(A: number[][], b: number[]): [number, number, number] | null {
  const aug = A.map((row, i) => [...row, b[i]!])
  for (let col = 0; col < 3; col += 1) {
    let pvRow = col
    for (let r = col + 1; r < 3; r += 1) {
      if (Math.abs(aug[r]![col]!) > Math.abs(aug[pvRow]![col]!)) pvRow = r
    }
    if (Math.abs(aug[pvRow]![col]!) < 1e-14) return null
    if (pvRow !== col) {
      const tmp = aug[col]!
      aug[col] = aug[pvRow]!
      aug[pvRow] = tmp
    }
    const pv = aug[col]![col]!
    for (let j = col; j <= 3; j += 1) aug[col]![j] = aug[col]![j]! / pv
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue
      const f = aug[r]![col]!
      for (let j = col; j <= 3; j += 1) aug[r]![j] = aug[r]![j]! - f * aug[col]![j]!
    }
  }
  return [aug[0]![3]!, aug[1]![3]!, aug[2]![3]!]
}

/**
 * Nonlinear Peck Gaussian Settlement Trough fit:
 *   S(x) = S_max * exp( -(x - x0)^2 / (2 * i^2) )
 * Solved via coarse multi-start grid + Levenberg-Marquardt damped Gauss-Newton refinement.
 */
export function fitPeckGaussianTrough(input: PeckTroughInput): PeckTroughFitResult {
  const sorted = [...input.samples]
    .filter((s) => Number.isFinite(s.positionM) && Number.isFinite(s.settlementMm))
    .sort((a, b) => a.positionM - b.positionM)

  if (sorted.length < 3) {
    throw new Error(`Peck 高斯沉降槽拟合至少需要 3 个有效剖面测点，当前仅 ${sorted.length} 个`)
  }

  const D = Math.max(0.5, input.tunnelDiameterM ?? 6.2)
  const xs = sorted.map((s) => s.positionM)
  const ys = sorted.map((s) => s.settlementMm)
  const minX = xs[0]!
  const maxX = xs[xs.length - 1]!
  const spanX = Math.max(2, maxX - minX)

  // Step 1: Coarse profile grid search over (x0, i) solving optimal linear S_max
  let bestSmax = ys[0]!
  let bestI = spanX * 0.25
  let bestX0 = 0.5 * (minX + maxX)
  let bestSse = Number.POSITIVE_INFINITY

  for (let xi = 0; xi <= 24; xi += 1) {
    const x0 = minX + (spanX * xi) / 24
    for (let ii = 0; ii <= 24; ii += 1) {
      const iVal = Math.max(0.5, spanX * 0.05 * Math.pow(20, ii / 24))
      const inv2i2 = 1 / (2 * iVal * iVal)
      let num = 0
      let den = 0
      for (let k = 0; k < xs.length; k += 1) {
        const g = Math.exp(-((xs[k]! - x0) ** 2) * inv2i2)
        num += g * ys[k]!
        den += g * g
      }
      if (den < 1e-12) continue
      const smax = num / den
      let sse = 0
      for (let k = 0; k < xs.length; k += 1) {
        const pred = smax * Math.exp(-((xs[k]! - x0) ** 2) * inv2i2)
        sse += (ys[k]! - pred) ** 2
      }
      if (sse < bestSse) {
        bestSse = sse
        bestSmax = smax
        bestI = iVal
        bestX0 = x0
      }
    }
  }

  // Step 2: Levenberg-Marquardt nonlinear refinement on [Smax, i, x0]
  let smax = bestSmax
  let iParam = bestI
  let x0 = bestX0
  let lambda = 1e-3

  const evalSse = (sM: number, iP: number, xC: number): number => {
    const inv2 = 1 / (2 * iP * iP)
    let sum = 0
    for (let k = 0; k < xs.length; k += 1) {
      const r = ys[k]! - sM * Math.exp(-((xs[k]! - xC) ** 2) * inv2)
      sum += r * r
    }
    return sum
  }

  let currSse = evalSse(smax, iParam, x0)
  for (let iter = 0; iter < 40; iter += 1) {
    const jtj = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ]
    const jtr = [0, 0, 0]
    const invI2 = 1 / (iParam * iParam)
    const invI3 = invI2 / iParam

    for (let k = 0; k < xs.length; k += 1) {
      const dx = xs[k]! - x0
      const g = Math.exp(-0.5 * dx * dx * invI2)
      const pred = smax * g
      const resid = ys[k]! - pred
      // Partial derivatives of pred w.r.t [smax, i, x0]
      const j0 = g
      const j1 = pred * dx * dx * invI3
      const j2 = pred * dx * invI2
      const row = [j0, j1, j2]
      for (let r = 0; r < 3; r += 1) {
        jtr[r] = jtr[r]! + row[r]! * resid
        for (let c = 0; c < 3; c += 1) {
          jtj[r]![c] = jtj[r]![c]! + row[r]! * row[c]!
        }
      }
    }
    const damped = jtj.map((row, r) => row.map((v, c) => (r === c ? v + lambda * (1 + Math.abs(v)) : v)))
    const step = solve3x3(damped, jtr)
    if (!step) {
      lambda *= 10
      continue
    }
    const candSmax = smax + step[0]
    const candI = Math.max(0.2, iParam + step[1])
    const candX0 = x0 + step[2]
    const candSse = evalSse(candSmax, candI, candX0)
    if (candSse < currSse) {
      smax = candSmax
      iParam = candI
      x0 = candX0
      const improvement = currSse - candSse
      currSse = candSse
      lambda = Math.max(1e-7, lambda * 0.3)
      if (improvement < 1e-10) break
    } else {
      lambda = Math.min(1e6, lambda * 5)
    }
  }

  const meanY = ys.reduce((s, v) => s + v, 0) / ys.length
  const sst = ys.reduce((s, v) => s + (v - meanY) ** 2, 0)
  const rmseMm = Math.sqrt(currSse / ys.length)
  const rSquared = sst > 1e-12 ? Math.max(0, Math.min(1, 1 - currSse / sst)) : 1

  // Volume loss V_l = (sqrt(2π) * i * |S_max|_m) / (π * D^2 / 4) * 100%
  const areaExcavation = (Math.PI * D * D) / 4
  const volumeLossM2 = Math.sqrt(2 * Math.PI) * iParam * (Math.abs(smax) / 1000)
  const groundLossRatePct = (volumeLossM2 / areaExcavation) * 100
  const troughWidthFactorK =
    input.tunnelDepthZ0M && input.tunnelDepthZ0M > 0
      ? round(iParam / input.tunnelDepthZ0M, 4)
      : null

  const pad = spanX * 0.15
  const curveSteps = 60
  const fittedCurve: Array<{ positionM: number; fittedMm: number }> = []
  for (let k = 0; k <= curveSteps; k += 1) {
    const pos = minX - pad + ((spanX + 2 * pad) * k) / curveSteps
    const val = smax * Math.exp(-((pos - x0) ** 2) / (2 * iParam * iParam))
    fittedCurve.push({ positionM: round(pos, 3), fittedMm: round(val, 4) })
  }

  const svg = buildPeckTroughSvg({
    samples: sorted,
    fittedCurve,
    sMaxMm: smax,
    troughWidthIM: iParam,
    centerX0M: x0,
    groundLossRatePct,
    rSquared
  })

  return {
    sMaxMm: round(smax, 4),
    troughWidthIM: round(iParam, 4),
    centerX0M: round(x0, 4),
    tunnelDiameterM: round(D, 3),
    groundLossRatePct: round(groundLossRatePct, 4),
    troughWidthFactorK,
    rSquared: round(rSquared, 4),
    rmseMm: round(rmseMm, 4),
    fittedCurve,
    svg,
    summaryZh: `Peck 高斯沉降槽非线性拟合（R²=${rSquared.toFixed(4)}，RMSE=${rmseMm.toFixed(2)}mm）：最大沉降 Smax=${smax.toFixed(2)}mm，沉降槽宽度系数 i=${iParam.toFixed(2)}m，槽心 x0=${x0.toFixed(2)}m，按管径 D=${D.toFixed(2)}m 计算地层损失率 Vl=${groundLossRatePct.toFixed(3)}%${troughWidthFactorK !== null ? `（K=i/z0=${troughWidthFactorK.toFixed(3)}）` : ''}。`
  }
}

export function buildPeckTroughSvg(params: {
  samples: ReadonlyArray<{ positionM: number; settlementMm: number; pointId?: string }>
  fittedCurve: ReadonlyArray<{ positionM: number; fittedMm: number }>
  sMaxMm: number
  troughWidthIM: number
  centerX0M: number
  groundLossRatePct: number
  rSquared: number
}): string {
  const W = 680
  const H = 300
  const padL = 62
  const padR = 24
  const padT = 44
  const padB = 42
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const allX = [...params.samples.map((s) => s.positionM), ...params.fittedCurve.map((c) => c.positionM)]
  const allY = [0, ...params.samples.map((s) => s.settlementMm), ...params.fittedCurve.map((c) => c.fittedMm)]
  const minX = Math.min(...allX)
  const maxX = Math.max(...allX)
  const minY = Math.min(...allY)
  const maxY = Math.max(...allY)
  const spanX = Math.max(1e-3, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const yMin = minY - spanY * 0.14
  const yMax = maxY + spanY * 0.14

  const xOf = (x: number): number => padL + ((x - minX) / spanX) * plotW
  const yOf = (y: number): number => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH

  const polyPts = params.fittedCurve
    .map((c) => `${xOf(c.positionM).toFixed(1)},${yOf(c.fittedMm).toFixed(1)}`)
    .join(' ')
  const x0Px = xOf(params.centerX0M)
  const yZeroPx = yOf(0)
  const iLeftPx = xOf(params.centerX0M - params.troughWidthIM)
  const iRightPx = xOf(params.centerX0M + params.troughWidthIM)

  const sampleDots = params.samples
    .map(
      (s) =>
        `<circle cx="${xOf(s.positionM).toFixed(1)}" cy="${yOf(s.settlementMm).toFixed(1)}" r="3.6" fill="#0f172a" stroke="#ffffff" stroke-width="1.2" />`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Peck 高斯沉降槽拟合图">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="18" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#0f172a">Peck 高斯沉降槽非线性拟合曲线</text>`,
    `<text x="${W - 18}" y="24" text-anchor="end" font-family="ui-monospace, monospace" font-size="10.5" fill="#334155">Smax=${params.sMaxMm.toFixed(2)}mm · i=${params.troughWidthIM.toFixed(2)}m · Vl=${params.groundLossRatePct.toFixed(3)}% · R²=${params.rSquared.toFixed(3)}</text>`,
    `<line x1="${padL}" y1="${yZeroPx.toFixed(1)}" x2="${W - padR}" y2="${yZeroPx.toFixed(1)}" stroke="#94a3b8" stroke-dasharray="4 3" />`,
    `<line x1="${x0Px.toFixed(1)}" y1="${padT}" x2="${x0Px.toFixed(1)}" y2="${H - padB}" stroke="#2563eb" stroke-dasharray="4 3" stroke-opacity="0.7" />`,
    `<line x1="${iLeftPx.toFixed(1)}" y1="${padT}" x2="${iLeftPx.toFixed(1)}" y2="${H - padB}" stroke="#f59e0b" stroke-dasharray="3 3" stroke-opacity="0.65" />`,
    `<line x1="${iRightPx.toFixed(1)}" y1="${padT}" x2="${iRightPx.toFixed(1)}" y2="${H - padB}" stroke="#f59e0b" stroke-dasharray="3 3" stroke-opacity="0.65" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" />`,
    `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#64748b" />`,
    `<polyline points="${polyPts}" fill="none" stroke="#2563eb" stroke-width="2.2" />`,
    sampleDots,
    `<text x="${padL - 8}" y="${(padT + 8).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMax.toFixed(1)}</text>`,
    `<text x="${padL - 8}" y="${(H - padB).toFixed(1)}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMin.toFixed(1)}</text>`,
    `<text x="${padL}" y="${H - 16}" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${minX.toFixed(1)}m</text>`,
    `<text x="${x0Px.toFixed(1)}" y="${H - 16}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10" fill="#2563eb">x0=${params.centerX0M.toFixed(1)}m (±i)</text>`,
    `<text x="${W - padR}" y="${H - 16}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${maxX.toFixed(1)}m</text>`,
    `</svg>`
  ].join('')
}

// ======================= 2. Mileage × Time Spatiotemporal Heatmap Matrix =======================

export interface MileageTimeObservation {
  mileageM: number
  timestamp: string
  valueMm: number
  pointId?: string
}

export interface MileageTimeHeatmapResult {
  mileagesM: number[]
  timestamps: string[]
  /** matrix[timeIdx][mileageIdx] = valueMm or null when missing. */
  matrix: Array<Array<number | null>>
  minMm: number
  maxMm: number
  peakAbsMm: number
  peakLocation: { mileageM: number; timestamp: string; valueMm: number } | null
}

export function buildMileageTimeHeatmap(
  observations: readonly MileageTimeObservation[]
): MileageTimeHeatmapResult {
  const mileageSet = new Set<number>()
  const timeSet = new Set<string>()
  const lookup = new Map<string, number>()

  let minMm = Infinity
  let maxMm = -Infinity
  let peakAbsMm = 0
  let peakLocation: MileageTimeHeatmapResult['peakLocation'] = null

  for (const obs of observations) {
    if (!Number.isFinite(obs.mileageM) || !Number.isFinite(obs.valueMm) || !obs.timestamp) continue
    const m = round(obs.mileageM, 3)
    mileageSet.add(m)
    timeSet.add(obs.timestamp)
    lookup.set(`${obs.timestamp}::${m}`, round(obs.valueMm, 3))
    if (obs.valueMm < minMm) minMm = obs.valueMm
    if (obs.valueMm > maxMm) maxMm = obs.valueMm
    if (Math.abs(obs.valueMm) >= peakAbsMm) {
      peakAbsMm = Math.abs(obs.valueMm)
      peakLocation = { mileageM: m, timestamp: obs.timestamp, valueMm: round(obs.valueMm, 3) }
    }
  }

  const mileagesM = [...mileageSet].sort((a, b) => a - b)
  const timestamps = [...timeSet].sort((a, b) => a.localeCompare(b))
  const matrix = timestamps.map((ts) =>
    mileagesM.map((m) => {
      const val = lookup.get(`${ts}::${m}`)
      return val !== undefined ? val : null
    })
  )

  return {
    mileagesM,
    timestamps,
    matrix,
    minMm: Number.isFinite(minMm) ? round(minMm, 3) : 0,
    maxMm: Number.isFinite(maxMm) ? round(maxMm, 3) : 0,
    peakAbsMm: round(peakAbsMm, 3),
    peakLocation
  }
}

// ======================= 3. Multi-Template Tunnel Cross-Section & GB 50157 Clearance Envelopes =======================

export type TunnelSectionTemplateType =
  | 'circular-shield'
  | 'horseshoe'
  | 'rectangular'
  | 'double-arch'

export type MetroVehicleType = 'A' | 'B' | 'C'

export interface Point2D {
  xM: number
  zM: number
}

export interface TunnelDesignTemplateSpec {
  type: TunnelSectionTemplateType
  /** Circular radius R (m) for circular-shield / double-arch, or arch radius for horseshoe. */
  radiusM?: number
  /** Width W (m) for rectangular / horseshoe / double-arch span. */
  widthM?: number
  /** Total height H (m) for rectangular / horseshoe. */
  heightM?: number
  /** Side wall height (m) for horseshoe (default 2.6m). */
  sideWallHeightM?: number
  /** Center-to-center spacing (m) between twin arches for double-arch (default 1.5 * radius). */
  archCenterSpacingM?: number
  /** Rail top elevation relative to section coordinate origin Z=0 (m, default -1.85m for circular shield). */
  railTopZM?: number
}

export interface MetroClearanceEnvelopeOptions {
  vehicleType: MetroVehicleType
  /** Horizontal curve radius R in meters (undefined or >= 50000 = straight tangent). */
  curveRadiusM?: number
  /** Track cant / superelevation h in mm (positive tilts inward toward -X left curve, negative tilts +X). */
  cantMm?: number
  /** Rail top Z coordinate in section frame (m, default -1.85m). */
  railTopZM?: number
  /** Track horizontal centerline offset in section frame (m, default 0). */
  trackCenterXM?: number
}

export interface ClearanceEpochInput {
  epochLabel: string
  points: readonly Point2D[]
}

export interface EncroachmentPointRecord {
  epochLabel: string
  xM: number
  zM: number
  angleDeg: number
  /** Positive depth of encroachment inside clearance envelope (mm). */
  encroachmentMm: number
  zone: 'equipment' | 'construction'
}

export interface ClearanceEpochEvaluation {
  epochLabel: string
  pointCount: number
  /** Signed minimum margin to Equipment Clearance (positive = safe clearance, negative = encroachment, mm). */
  minEquipmentMarginMm: number
  /** Signed minimum margin to Construction Clearance (positive = safe clearance, negative = encroachment, mm). */
  minConstructionMarginMm: number
  /** Max radial deviation vs design section template (mm). */
  maxTemplateInwardMm: number
  equipmentPassed: boolean
  constructionPassed: boolean
  encroachmentPoints: EncroachmentPointRecord[]
}

export interface TunnelClearanceAnalysisResult {
  sectionId: string
  templateType: TunnelSectionTemplateType
  vehicleType: MetroVehicleType
  curveWideningInnerMm: number
  curveWideningOuterMm: number
  cantTiltDeg: number
  designTemplatePolygon: Point2D[]
  equipmentEnvelopePolygon: Point2D[]
  constructionEnvelopePolygon: Point2D[]
  epochEvaluations: ClearanceEpochEvaluation[]
  latestEvaluation: ClearanceEpochEvaluation
  /** Maximum point-wise convergence/drift between first and last epoch if >= 2 epochs (mm). */
  multiEpochMaxDriftMm: number
  overallPassed: boolean
  clearanceSvg: string
  summaryZh: string
}

interface MetroVehicleSpec {
  carWidthM: number
  carLengthM: number
  bogieCenterM: number
  /** Base straight-track equipment clearance half-width (m) and height above rail top (m). */
  equipHalfWidthM: number
  equipHeightM: number
  equipShoulderZM: number
  equipRoofHalfWidthM: number
  /** Base straight-track construction clearance half-width (m) and height above rail top (m). */
  constHalfWidthM: number
  constHeightM: number
  constShoulderZM: number
  constRoofHalfWidthM: number
}

// GB 50157-2013《地铁设计规范》A/B/C型车标准限界几何参数
const GB50157_SPECS: Readonly<Record<MetroVehicleType, MetroVehicleSpec>> = {
  A: {
    carWidthM: 3.0,
    carLengthM: 22.8,
    bogieCenterM: 15.7,
    equipHalfWidthM: 1.7,
    equipHeightM: 4.15,
    equipShoulderZM: 3.35,
    equipRoofHalfWidthM: 1.28,
    constHalfWidthM: 1.9,
    constHeightM: 4.4,
    constShoulderZM: 3.55,
    constRoofHalfWidthM: 1.48
  },
  B: {
    carWidthM: 2.8,
    carLengthM: 19.0,
    bogieCenterM: 12.6,
    equipHalfWidthM: 1.6,
    equipHeightM: 4.0,
    equipShoulderZM: 3.2,
    equipRoofHalfWidthM: 1.18,
    constHalfWidthM: 1.8,
    constHeightM: 4.25,
    constShoulderZM: 3.4,
    constRoofHalfWidthM: 1.38
  },
  C: {
    carWidthM: 2.6,
    carLengthM: 19.0,
    bogieCenterM: 12.6,
    equipHalfWidthM: 1.5,
    equipHeightM: 3.9,
    equipShoulderZM: 3.1,
    equipRoofHalfWidthM: 1.1,
    constHalfWidthM: 1.7,
    constHeightM: 4.15,
    constShoulderZM: 3.3,
    constRoofHalfWidthM: 1.28
  }
}

/**
 * Generates closed 2D design cross-section contour polygon for circular shield,
 * horseshoe (马蹄形), rectangular (矩形), or double-arch (双连拱) tunnels.
 */
export function buildDesignSectionPolygon(spec: TunnelDesignTemplateSpec): Point2D[] {
  const pts: Point2D[] = []
  if (spec.type === 'circular-shield') {
    const R = Math.max(1.0, spec.radiusM ?? 2.75)
    for (let i = 0; i < 72; i += 1) {
      const a = (i / 72) * Math.PI * 2
      pts.push({ xM: round(R * Math.cos(a), 5), zM: round(R * Math.sin(a), 5) })
    }
    return pts
  }

  if (spec.type === 'rectangular') {
    const hw = Math.max(1.0, (spec.widthM ?? 5.6) * 0.5)
    const hh = Math.max(1.0, (spec.heightM ?? 5.2) * 0.5)
    const ch = Math.min(0.4, hw * 0.15, hh * 0.15)
    return [
      { xM: -hw + ch, zM: -hh },
      { xM: hw - ch, zM: -hh },
      { xM: hw, zM: -hh + ch },
      { xM: hw, zM: hh - ch },
      { xM: hw - ch, zM: hh },
      { xM: -hw + ch, zM: hh },
      { xM: -hw, zM: hh - ch },
      { xM: -hw, zM: -hh + ch }
    ]
  }

  if (spec.type === 'horseshoe') {
    const R = Math.max(1.5, spec.radiusM ?? (spec.widthM ? spec.widthM * 0.5 : 3.2))
    const wallH = Math.max(0.5, spec.sideWallHeightM ?? 2.4)
    const invertDrop = R * 0.18
    // Top semicircular crown arch from 0° to 180° centered at z = 0.4
    const archCenterZ = wallH * 0.25
    for (let i = 0; i <= 36; i += 1) {
      const a = (i / 36) * Math.PI
      pts.push({
        xM: round(R * Math.cos(a), 5),
        zM: round(archCenterZ + R * Math.sin(a), 5)
      })
    }
    // Left side wall slightly tapered inward toward bottom
    pts.push({ xM: round(-R * 0.94, 5), zM: round(archCenterZ - wallH, 5) })
    // Shallow curved invert arch
    for (let i = 1; i <= 11; i += 1) {
      const u = -1 + (2 * i) / 12
      pts.push({
        xM: round(u * R * 0.94, 5),
        zM: round(archCenterZ - wallH - invertDrop * (1 - u * u), 5)
      })
    }
    // Right side wall back to springline
    pts.push({ xM: round(R * 0.94, 5), zM: round(archCenterZ - wallH, 5) })
    return pts
  }

  // double-arch (双连拱): twin circular/horseshoe barrels joined at central valley
  const R = Math.max(1.5, spec.radiusM ?? 3.0)
  const spacing = Math.max(R * 1.2, spec.archCenterSpacingM ?? R * 1.65)
  const halfS = spacing * 0.5
  const valleyAngle = Math.acos(Math.min(0.95, halfS / R))
  // Right arch outer sweep from -PI/2 up around right wall to crown and down to central valley
  for (let i = 0; i <= 24; i += 1) {
    const a = -Math.PI * 0.45 + ((Math.PI - valleyAngle + Math.PI * 0.45) * i) / 24
    pts.push({ xM: round(halfS + R * Math.cos(a), 5), zM: round(R * Math.sin(a), 5) })
  }
  // Left arch from central valley over left crown around left wall to bottom
  for (let i = 0; i <= 24; i += 1) {
    const a = valleyAngle + ((Math.PI * 1.45 - valleyAngle) * i) / 24
    pts.push({ xM: round(-halfS + R * Math.cos(a), 5), zM: round(R * Math.sin(a), 5) })
  }
  // Invert slab connecting bottoms
  pts.push({ xM: round(-halfS, 5), zM: round(-R * 0.98, 5) })
  pts.push({ xM: round(halfS, 5), zM: round(-R * 0.98, 5) })
  return pts
}

/**
 * Generates GB 50157 Metro A/B/C Equipment & Construction Clearance Envelopes
 * incorporating curve inner/outer widening and track cant superelevation tilt.
 */
export function buildMetroClearanceEnvelopes(options: MetroClearanceEnvelopeOptions): {
  equipmentPolygon: Point2D[]
  constructionPolygon: Point2D[]
  curveWideningInnerMm: number
  curveWideningOuterMm: number
  cantTiltDeg: number
} {
  const spec = GB50157_SPECS[options.vehicleType]
  const R = options.curveRadiusM
  const isCurved = R !== undefined && Number.isFinite(R) && R > 50 && R < 50000
  // Standard metro geometric curve widening (GB 50157):
  // W_in = l_b^2 / (8 R), W_out = (L_c^2 - l_b^2) / (8 R)
  const wInM = isCurved ? (spec.bogieCenterM * spec.bogieCenterM) / (8 * R!) : 0
  const wOutM = isCurved
    ? (spec.carLengthM * spec.carLengthM - spec.bogieCenterM * spec.bogieCenterM) / (8 * R!)
    : 0

  const cantMm = options.cantMm ?? 0
  const railSpacingMm = 1500 // standard 1435mm gauge rail-head center distance
  const tiltRad = Math.asin(Math.max(-0.2, Math.min(0.2, cantMm / railSpacingMm)))
  const cosT = Math.cos(tiltRad)
  const sinT = Math.sin(tiltRad)
  const railZ = options.railTopZM ?? -1.85
  const cx = options.trackCenterXM ?? 0

  const buildOctagonalClearance = (
    halfW: number,
    height: number,
    shoulderZ: number,
    roofHalfW: number
  ): Point2D[] => {
    // Inner curve side (-X) gets wInM, outer curve side (+X) gets wOutM
    const leftW = halfW + wInM
    const rightW = halfW + wOutM
    const leftRoofW = roofHalfW + wInM
    const rightRoofW = roofHalfW + wOutM

    const localPts: Array<[number, number]> = [
      [-leftW * 0.86, 0.0],
      [rightW * 0.86, 0.0],
      [rightW, 0.35],
      [rightW, shoulderZ],
      [rightRoofW, height],
      [-leftRoofW, height],
      [-leftW, shoulderZ],
      [-leftW, 0.35]
    ]

    // Rotate around rail top center (0, 0) by cant tilt angle (positive cant tilts roof toward -X)
    return localPts.map(([lx, lz]) => {
      const rx = lx * cosT - lz * sinT
      const rz = lx * sinT + lz * cosT
      return {
        xM: round(cx + rx, 5),
        zM: round(railZ + rz, 5)
      }
    })
  }

  return {
    equipmentPolygon: buildOctagonalClearance(
      spec.equipHalfWidthM,
      spec.equipHeightM,
      spec.equipShoulderZM,
      spec.equipRoofHalfWidthM
    ),
    constructionPolygon: buildOctagonalClearance(
      spec.constHalfWidthM,
      spec.constHeightM,
      spec.constShoulderZM,
      spec.constRoofHalfWidthM
    ),
    curveWideningInnerMm: round(wInM * 1000, 2),
    curveWideningOuterMm: round(wOutM * 1000, 2),
    cantTiltDeg: round((tiltRad * 180) / Math.PI, 3)
  }
}

function pointInPolygon(pt: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i]!.xM
    const zi = poly[i]!.zM
    const xj = poly[j]!.xM
    const zj = poly[j]!.zM
    const intersect =
      zi > pt.zM !== zj > pt.zM &&
      pt.xM < ((xj - xi) * (pt.zM - zi)) / (zj - zi + 1e-15) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function distancePointToSegment(pt: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.xM - a.xM
  const vz = b.zM - a.zM
  const wx = pt.xM - a.xM
  const wz = pt.zM - a.zM
  const lenSq = vx * vx + vz * vz
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq)) : 0
  return Math.hypot(pt.xM - (a.xM + t * vx), pt.zM - (a.zM + t * vz))
}

/**
 * Signed distance from scan point to clearance polygon in meters:
 * > 0 means safely outside envelope (clearance margin), < 0 means inside envelope (encroachment / 侵限!).
 */
function signedClearanceDistanceM(pt: Point2D, poly: readonly Point2D[]): number {
  let minDist = Infinity
  for (let i = 0; i < poly.length; i += 1) {
    const d = distancePointToSegment(pt, poly[i]!, poly[(i + 1) % poly.length]!)
    if (d < minDist) minDist = d
  }
  return pointInPolygon(pt, poly) ? -minDist : minDist
}

/**
 * Evaluates multi-epoch tunnel cross-sections against a multi-template design geometry
 * AND GB 50157 Metro A/B/C Equipment & Construction Clearance Envelopes.
 */
export function evaluateTunnelClearanceEnvelope(params: {
  sectionId: string
  template: TunnelDesignTemplateSpec
  clearance: MetroClearanceEnvelopeOptions
  epochs: readonly ClearanceEpochInput[]
}): TunnelClearanceAnalysisResult {
  if (params.epochs.length === 0) {
    throw new Error('断面限界侵限分析至少需要 1 期扫描断面数据')
  }

  const designPoly = buildDesignSectionPolygon(params.template)
  const env = buildMetroClearanceEnvelopes({
    ...params.clearance,
    railTopZM: params.clearance.railTopZM ?? params.template.railTopZM ?? -1.85
  })

  const epochEvaluations: ClearanceEpochEvaluation[] = params.epochs.map((ep) => {
    let minEquipMm = Infinity
    let minConstMm = Infinity
    let maxTemplateInwardMm = 0
    const encroachments: EncroachmentPointRecord[] = []

    for (const pt of ep.points) {
      const equipMm = signedClearanceDistanceM(pt, env.equipmentPolygon) * 1000
      const constMm = signedClearanceDistanceM(pt, env.constructionPolygon) * 1000
      const tmplDistMm = signedClearanceDistanceM(pt, designPoly) * 1000
      if (equipMm < minEquipMm) minEquipMm = equipMm
      if (constMm < minConstMm) minConstMm = constMm
      if (tmplDistMm < 0 && -tmplDistMm > maxTemplateInwardMm) {
        maxTemplateInwardMm = -tmplDistMm
      }

      if (equipMm < 0 || constMm < 0) {
        let ang = (Math.atan2(pt.zM, pt.xM) * 180) / Math.PI
        if (ang < 0) ang += 360
        encroachments.push({
          epochLabel: ep.epochLabel,
          xM: round(pt.xM, 4),
          zM: round(pt.zM, 4),
          angleDeg: round(ang, 1),
          encroachmentMm: round(Math.max(equipMm < 0 ? -equipMm : 0, constMm < 0 ? -constMm : 0), 2),
          zone: equipMm < 0 ? 'equipment' : 'construction'
        })
      }
    }

    const safeEquip = Number.isFinite(minEquipMm) ? round(minEquipMm, 2) : 0
    const safeConst = Number.isFinite(minConstMm) ? round(minConstMm, 2) : 0

    return {
      epochLabel: ep.epochLabel,
      pointCount: ep.points.length,
      minEquipmentMarginMm: safeEquip,
      minConstructionMarginMm: safeConst,
      maxTemplateInwardMm: round(maxTemplateInwardMm, 2),
      equipmentPassed: safeEquip >= 0,
      constructionPassed: safeConst >= 0,
      encroachmentPoints: encroachments
    }
  })

  // Estimate multi-epoch radial drift between first and last epoch by matching angular bins
  let multiEpochMaxDriftMm = 0
  if (params.epochs.length >= 2) {
    const firstBins = new Map<number, number[]>()
    const lastBins = new Map<number, number[]>()
    const fillBins = (pts: readonly Point2D[], map: Map<number, number[]>): void => {
      for (const p of pts) {
        let deg = (Math.atan2(p.zM, p.xM) * 180) / Math.PI
        if (deg < 0) deg += 360
        const bin = Math.floor(deg / 5)
        const arr = map.get(bin) ?? []
        arr.push(Math.hypot(p.xM, p.zM))
        map.set(bin, arr)
      }
    }
    fillBins(params.epochs[0]!.points, firstBins)
    fillBins(params.epochs[params.epochs.length - 1]!.points, lastBins)
    for (const [bin, r1Arr] of firstBins) {
      const r2Arr = lastBins.get(bin)
      if (!r2Arr) continue
      const m1 = r1Arr.reduce((s, v) => s + v, 0) / r1Arr.length
      const m2 = r2Arr.reduce((s, v) => s + v, 0) / r2Arr.length
      multiEpochMaxDriftMm = Math.max(multiEpochMaxDriftMm, Math.abs(m2 - m1) * 1000)
    }
  }

  const latest = epochEvaluations[epochEvaluations.length - 1]!
  const overallPassed = latest.equipmentPassed && latest.constructionPassed

  const clearanceSvg = buildClearanceEnvelopeSvg({
    sectionId: params.sectionId,
    templateType: params.template.type,
    vehicleType: params.clearance.vehicleType,
    designPoly,
    equipmentPoly: env.equipmentPolygon,
    constructionPoly: env.constructionPolygon,
    epochs: params.epochs,
    latestEvaluation: latest
  })

  const templateLabelZh: Record<TunnelSectionTemplateType, string> = {
    'circular-shield': '圆形盾构断面',
    horseshoe: '马蹄形矿山法断面',
    rectangular: '矩形明挖/箱涵断面',
    'double-arch': '双连拱断面'
  }

  return {
    sectionId: params.sectionId,
    templateType: params.template.type,
    vehicleType: params.clearance.vehicleType,
    curveWideningInnerMm: env.curveWideningInnerMm,
    curveWideningOuterMm: env.curveWideningOuterMm,
    cantTiltDeg: env.cantTiltDeg,
    designTemplatePolygon: designPoly,
    equipmentEnvelopePolygon: env.equipmentPolygon,
    constructionEnvelopePolygon: env.constructionPolygon,
    epochEvaluations,
    latestEvaluation: latest,
    multiEpochMaxDriftMm: round(multiEpochMaxDriftMm, 2),
    overallPassed,
    clearanceSvg,
    summaryZh: `断面 ${params.sectionId}（${templateLabelZh[params.template.type]} · GB 50157 地铁 ${params.clearance.vehicleType} 型车限界，曲线内/外加宽 ${env.curveWideningInnerMm.toFixed(1)}/${env.curveWideningOuterMm.toFixed(1)}mm，超高倾角 ${env.cantTiltDeg.toFixed(2)}°）：建筑限界最小净空余量 ${latest.minConstructionMarginMm.toFixed(1)}mm，设备限界最小余量 ${latest.minEquipmentMarginMm.toFixed(1)}mm，${overallPassed ? '未侵限（安全）' : `发现 ${latest.encroachmentPoints.length} 处侵限红区点！`}`
  }
}

function buildClearanceEnvelopeSvg(params: {
  sectionId: string
  templateType: TunnelSectionTemplateType
  vehicleType: MetroVehicleType
  designPoly: readonly Point2D[]
  equipmentPoly: readonly Point2D[]
  constructionPoly: readonly Point2D[]
  epochs: readonly ClearanceEpochInput[]
  latestEvaluation: ClearanceEpochEvaluation
}): string {
  const W = 620
  const H = 460
  const allPts: Point2D[] = [
    ...params.designPoly,
    ...params.equipmentPoly,
    ...params.constructionPoly,
    ...params.epochs.flatMap((e) => e.points)
  ]
  const maxExt = Math.max(
    3.2,
    ...allPts.map((p) => Math.max(Math.abs(p.xM), Math.abs(p.zM)))
  )
  const cx = W * 0.5
  const cy = H * 0.52
  const scale = 165 / maxExt

  const toSvg = (p: Point2D): string =>
    `${(cx + p.xM * scale).toFixed(1)},${(cy - p.zM * scale).toFixed(1)}`

  const epochColors = ['#64748b', '#0284c7', '#2563eb']
  const epochPolylines = params.epochs
    .map((ep, idx) => {
      const sortedPts = [...ep.points].sort(
        (a, b) => Math.atan2(a.zM, a.xM) - Math.atan2(b.zM, b.xM)
      )
      const str = sortedPts.map(toSvg).join(' ')
      const color = epochColors[idx % epochColors.length]!
      const isLast = idx === params.epochs.length - 1
      return `<polygon points="${str}" fill="none" stroke="${color}" stroke-width="${isLast ? 2 : 1.2}" stroke-opacity="${isLast ? 0.95 : 0.55}" />`
    })
    .join('')

  const redZoneDots = params.latestEvaluation.encroachmentPoints
    .slice(0, 120)
    .map(
      (p) =>
        `<circle cx="${(cx + p.xM * scale).toFixed(1)}" cy="${(cy - p.zM * scale).toFixed(1)}" r="4" fill="#e11d48" fill-opacity="0.88" stroke="#ffffff" stroke-width="0.9" />`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(params.sectionId)} 隧道断面限界侵限图">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#f8fafc" stroke="#cbd5e1" />`,
    `<text x="18" y="26" font-family="system-ui, sans-serif" font-size="13.5" font-weight="700" fill="#0f172a">${escapeXml(params.sectionId)} · GB 50157 地铁 ${params.vehicleType} 型车限界包络与断面叠合图</text>`,
    `<text x="18" y="44" font-family="ui-monospace, monospace" font-size="10.5" fill="#475569">建筑限界余量: ${params.latestEvaluation.minConstructionMarginMm.toFixed(1)}mm · 设备限界余量: ${params.latestEvaluation.minEquipmentMarginMm.toFixed(1)}mm · 侵限点: ${params.latestEvaluation.encroachmentPoints.length}</text>`,
    `<polygon points="${params.designPoly.map(toSvg).join(' ')}" fill="#ffffff" fill-opacity="0.7" stroke="#334155" stroke-width="1.5" stroke-dasharray="6 4" />`,
    `<polygon points="${params.constructionPoly.map(toSvg).join(' ')}" fill="#fef3c7" fill-opacity="0.35" stroke="#d97706" stroke-width="1.6" stroke-dasharray="4 3" />`,
    `<polygon points="${params.equipmentPoly.map(toSvg).join(' ')}" fill="#fee2e2" fill-opacity="0.35" stroke="#dc2626" stroke-width="1.6" />`,
    epochPolylines,
    redZoneDots,
    `<text x="18" y="${H - 14}" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">虚线灰: 设计断面 | 橙框: 建筑限界 | 红框: 设备限界 | 蓝线: 最新实测断面 | 红点: 侵限红区</text>`,
    `</svg>`
  ].join('')
}

// ======================= 4. 200m Track Quality Index (TQI) =======================

export type TrackTqiLineClass = 'hsr-350' | 'hsr-250' | 'metro-100' | 'conventional'

export interface TrackGeometrySample {
  /** Mileage in meters (e.g. spaced every 0.25m, 0.5m, or 1.0m). */
  mileageM: number
  /** Left rail vertical profile deviation (左高低, mm). */
  leftProfileMm: number
  /** Right rail vertical profile deviation (右高低, mm). */
  rightProfileMm: number
  /** Left rail horizontal alignment deviation (左轨向, mm). */
  leftAlignmentMm: number
  /** Right rail horizontal alignment deviation (右轨向, mm). */
  rightAlignmentMm: number
  /** Track gauge deviation (轨距, mm). */
  gaugeMm: number
  /** Cross-level / superelevation deviation (水平, mm). */
  crossLevelMm: number
  /** Track twist deviation (三角坑, mm). */
  twistMm: number
}

export type TrackTqiGrade = 'excellent' | 'good' | 'maintenance' | 'urgent'

export interface TrackTqiUnitResult {
  unitIndex: number
  startMileageM: number
  endMileageM: number
  sampleCount: number
  sigmaLeftProfileMm: number
  sigmaRightProfileMm: number
  sigmaLeftAlignmentMm: number
  sigmaRightAlignmentMm: number
  sigmaGaugeMm: number
  sigmaCrossLevelMm: number
  sigmaTwistMm: number
  /** Standard 200m TQI = sum of all 7 standard deviations (mm). */
  tqiMm: number
  grade: TrackTqiGrade
  gradeLabelZh: string
  dominantItemZh: string
}

export interface TrackTqiEvaluationResult {
  lineClass: TrackTqiLineClass
  unitLengthM: number
  limits: { excellentMaxMm: number; goodMaxMm: number; maintenanceMaxMm: number }
  unitCount: number
  meanTqiMm: number
  maxTqiMm: number
  worstUnit: TrackTqiUnitResult | null
  exceededUnitCount: number
  units: TrackTqiUnitResult[]
  summaryZh: string
}

const TQI_LIMITS: Readonly<
  Record<TrackTqiLineClass, { labelZh: string; excellentMaxMm: number; goodMaxMm: number; maintenanceMaxMm: number }>
> = {
  'hsr-350': { labelZh: '高铁 300~350km/h 无砟轨道', excellentMaxMm: 5.0, goodMaxMm: 8.0, maintenanceMaxMm: 11.0 },
  'hsr-250': { labelZh: '高铁 200~250km/h', excellentMaxMm: 6.0, goodMaxMm: 9.0, maintenanceMaxMm: 12.0 },
  'metro-100': { labelZh: '城市轨道交通（地铁 80~120km/h）', excellentMaxMm: 6.0, goodMaxMm: 10.0, maintenanceMaxMm: 14.0 },
  conventional: { labelZh: '普速铁路（≤160km/h）', excellentMaxMm: 8.0, goodMaxMm: 12.0, maintenanceMaxMm: 16.0 }
}

function sampleStdDev(values: readonly number[]): number {
  const n = values.length
  if (n < 2) return 0
  const mean = values.reduce((s, v) => s + v, 0) / n
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / n
  return Math.sqrt(variance)
}

/**
 * Evaluates standard 200m Track Quality Index (TQI = sum of 7 geometric standard deviations:
 * left/right profile, left/right alignment, gauge, cross-level, twist) and assigns grade tiers.
 */
export function evaluateTrackTqi200m(
  samples: readonly TrackGeometrySample[],
  options?: {
    lineClass?: TrackTqiLineClass
    unitLengthM?: number
  }
): TrackTqiEvaluationResult {
  const lineClass = options?.lineClass ?? 'metro-100'
  const unitLen = Math.max(20, options?.unitLengthM ?? 200)
  const spec = TQI_LIMITS[lineClass]
  const sorted = [...samples]
    .filter((s) => Number.isFinite(s.mileageM))
    .sort((a, b) => a.mileageM - b.mileageM)

  if (sorted.length < 2) {
    return {
      lineClass,
      unitLengthM: unitLen,
      limits: {
        excellentMaxMm: spec.excellentMaxMm,
        goodMaxMm: spec.goodMaxMm,
        maintenanceMaxMm: spec.maintenanceMaxMm
      },
      unitCount: 0,
      meanTqiMm: 0,
      maxTqiMm: 0,
      worstUnit: null,
      exceededUnitCount: 0,
      units: [],
      summaryZh: '轨道几何测点不足，无法计算 200m 单元 TQI。'
    }
  }

  const startM = sorted[0]!.mileageM
  const endM = sorted[sorted.length - 1]!.mileageM
  const numUnits = Math.max(1, Math.ceil((endM - startM) / unitLen))
  const units: TrackTqiUnitResult[] = []

  for (let u = 0; u < numUnits; u += 1) {
    const segStart = startM + u * unitLen
    const segEnd = segStart + unitLen
    const bucket = sorted.filter(
      (s) => s.mileageM >= segStart - 1e-6 && (u === numUnits - 1 ? s.mileageM <= segEnd + 1e-6 : s.mileageM < segEnd)
    )
    if (bucket.length < 2) continue

    const sLP = sampleStdDev(bucket.map((b) => b.leftProfileMm))
    const sRP = sampleStdDev(bucket.map((b) => b.rightProfileMm))
    const sLA = sampleStdDev(bucket.map((b) => b.leftAlignmentMm))
    const sRA = sampleStdDev(bucket.map((b) => b.rightAlignmentMm))
    const sG = sampleStdDev(bucket.map((b) => b.gaugeMm))
    const sCL = sampleStdDev(bucket.map((b) => b.crossLevelMm))
    const sTw = sampleStdDev(bucket.map((b) => b.twistMm))

    const tqi = sLP + sRP + sLA + sRA + sG + sCL + sTw
    const grade: TrackTqiGrade =
      tqi <= spec.excellentMaxMm
        ? 'excellent'
        : tqi <= spec.goodMaxMm
          ? 'good'
          : tqi <= spec.maintenanceMaxMm
            ? 'maintenance'
            : 'urgent'

    const gradeLabelZh: Record<TrackTqiGrade, string> = {
      excellent: '优良',
      good: '合格',
      maintenance: '超限（计划维修）',
      urgent: '严重超限（临时补修）'
    }

    const components: Array<[string, number]> = [
      ['左高低', sLP],
      ['右高低', sRP],
      ['左轨向', sLA],
      ['右轨向', sRA],
      ['轨距', sG],
      ['水平', sCL],
      ['三角坑', sTw]
    ]
    components.sort((a, b) => b[1] - a[1])

    units.push({
      unitIndex: u + 1,
      startMileageM: round(segStart, 1),
      endMileageM: round(Math.min(endM, segEnd), 1),
      sampleCount: bucket.length,
      sigmaLeftProfileMm: round(sLP, 3),
      sigmaRightProfileMm: round(sRP, 3),
      sigmaLeftAlignmentMm: round(sLA, 3),
      sigmaRightAlignmentMm: round(sRA, 3),
      sigmaGaugeMm: round(sG, 3),
      sigmaCrossLevelMm: round(sCL, 3),
      sigmaTwistMm: round(sTw, 3),
      tqiMm: round(tqi, 3),
      grade,
      gradeLabelZh: gradeLabelZh[grade],
      dominantItemZh: `${components[0]![0]} (σ=${components[0]![1].toFixed(2)}mm)`
    })
  }

  const meanTqi = units.length > 0 ? units.reduce((s, u) => s + u.tqiMm, 0) / units.length : 0
  const worstUnit =
    units.length > 0 ? [...units].sort((a, b) => b.tqiMm - a.tqiMm)[0]! : null
  const exceededUnitCount = units.filter((u) => u.grade === 'maintenance' || u.grade === 'urgent').length

  return {
    lineClass,
    unitLengthM: unitLen,
    limits: {
      excellentMaxMm: spec.excellentMaxMm,
      goodMaxMm: spec.goodMaxMm,
      maintenanceMaxMm: spec.maintenanceMaxMm
    },
    unitCount: units.length,
    meanTqiMm: round(meanTqi, 3),
    maxTqiMm: worstUnit ? worstUnit.tqiMm : 0,
    worstUnit,
    exceededUnitCount,
    units,
    summaryZh: `${spec.labelZh} ${unitLen}m 单元 TQI 评定（共 ${units.length} 个区段）：均值 ${meanTqi.toFixed(2)}mm，最大 ${worstUnit ? `${worstUnit.tqiMm.toFixed(2)}mm（${worstUnit.startMileageM}~${worstUnit.endMileageM}m，${worstUnit.gradeLabelZh}，主控项 ${worstUnit.dominantItemZh}）` : '0mm'}，超限区段 ${exceededUnitCount} 处。`
  }
}
