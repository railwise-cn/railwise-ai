import {
  extractStandardCodesFromText,
  verifyStandardCitation,
  type VerifyStandardCitationResult
} from './survey-standards-catalog.js'

export type SurveyAxisOrder = 'NE' | 'EN'

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

export function normalizeAzimuthDeg(deg: number): number {
  const normalized = ((deg % 360) + 360) % 360
  return normalized >= 360 || Math.abs(normalized - 360) < 1e-12 ? 0 : normalized
}

export function wrapSigned180Deg(deg: number): number {
  let wrapped = ((deg + 180) % 360 + 360) % 360 - 180
  if (Math.abs(wrapped + 180) < 1e-12) wrapped = 180
  return wrapped
}

export function formatAngleDms(deg: number, secDecimals = 1): string {
  const normalized = normalizeAzimuthDeg(deg)
  const scale = 10 ** secDecimals
  const totalRoundedSec = Math.round(normalized * 3600 * scale)
  const fullCircleSec = 360 * 3600 * scale
  const wrappedSec = ((totalRoundedSec % fullCircleSec) + fullCircleSec) % fullCircleSec
  const d = Math.floor(wrappedSec / (3600 * scale))
  const remAfterD = wrappedSec - d * 3600 * scale
  const m = Math.floor(remAfterD / (60 * scale))
  const s = (remAfterD - m * 60 * scale) / scale
  const mStr = String(m).padStart(2, '0')
  const sStr = s.toFixed(secDecimals).padStart(secDecimals > 0 ? 3 + secDecimals : 2, '0')
  return `${d}°${mStr}′${sStr}″`
}

export function formatChainage(chainageM: number, prefix = 'K'): string {
  const negative = chainageM < 0
  const abs = Math.abs(chainageM)
  const km = Math.floor(abs / 1000)
  const rem = abs - km * 1000
  const formatted = `${prefix}${km}+${rem.toFixed(3).padStart(7, '0')}`
  return negative ? `-${formatted}` : formatted
}

function toNorthEastDelta(dx: number, dy: number, axisOrder: SurveyAxisOrder): { dN: number; dE: number } {
  return axisOrder === 'NE' ? { dN: dx, dE: dy } : { dN: dy, dE: dx }
}

/**
 * Compute azimuth clockwise from North in degrees [0, 360).
 * - `NE` (default Chinese surveying convention: X=North, Y=East): α = atan2(ΔY, ΔX)
 * - `EN` (Cartesian/GIS convention: X=East, Y=North): α = atan2(ΔX, ΔY)
 */
export function computeSurveyAzimuthDeg(dx: number, dy: number, axisOrder: SurveyAxisOrder = 'NE'): number {
  const { dN, dE } = toNorthEastDelta(dx, dy, axisOrder)
  return normalizeAzimuthDeg(Math.atan2(dE, dN) * RAD2DEG)
}

// ============================================================================
// 1. Polar Stakeout (极坐标放样计算)
// ============================================================================

export interface PolarStakeoutPoint {
  id: string
  x: number
  y: number
}

export interface PolarStakeoutTarget extends PolarStakeoutPoint {
  designElevationM?: number
}

export interface PolarStakeoutInput {
  axisOrder?: SurveyAxisOrder
  station: PolarStakeoutPoint
  backsight: PolarStakeoutPoint
  targets: readonly PolarStakeoutTarget[]
  stationElevationM?: number
  instrumentHeightM?: number
  prismHeightM?: number
}

export interface PolarStakeoutTargetResult {
  pointId: string
  designX: number
  designY: number
  azimuthDeg: number
  azimuthDms: string
  horizontalAngleDeg: number
  horizontalAngleDms: string
  horizontalDistanceM: number
  heightDiffM?: number
  sightHeightDiffM?: number
}

export interface PolarStakeoutResult {
  axisOrder: SurveyAxisOrder
  conventionNote: string
  station: PolarStakeoutPoint & { elevationM?: number }
  backsight: PolarStakeoutPoint & {
    azimuthDeg: number
    azimuthDms: string
    horizontalDistanceM: number
  }
  pointCount: number
  targets: PolarStakeoutTargetResult[]
}

export function computePolarStakeout(input: PolarStakeoutInput): PolarStakeoutResult {
  const axisOrder: SurveyAxisOrder = input.axisOrder ?? 'NE'
  if (input.targets.length === 0) {
    throw new Error('At least one target point is required for polar stakeout.')
  }
  const dxBack = input.backsight.x - input.station.x
  const dyBack = input.backsight.y - input.station.y
  const backDist = Math.hypot(dxBack, dyBack)
  if (backDist < 1e-9) {
    throw new Error(`Backsight point ${input.backsight.id} coincides with station ${input.station.id}.`)
  }
  const azBack = computeSurveyAzimuthDeg(dxBack, dyBack, axisOrder)
  const instrumentHeightM = input.instrumentHeightM ?? 0
  const prismHeightM = input.prismHeightM ?? 0

  const targets: PolarStakeoutTargetResult[] = input.targets.map((target) => {
    const dx = target.x - input.station.x
    const dy = target.y - input.station.y
    const dist = Math.hypot(dx, dy)
    const azTarget = dist < 1e-12 ? 0 : computeSurveyAzimuthDeg(dx, dy, axisOrder)
    const turnAngle = dist < 1e-12 ? 0 : normalizeAzimuthDeg(azTarget - azBack)
    const row: PolarStakeoutTargetResult = {
      pointId: target.id,
      designX: target.x,
      designY: target.y,
      azimuthDeg: round(azTarget, 6),
      azimuthDms: formatAngleDms(azTarget, 1),
      horizontalAngleDeg: round(turnAngle, 6),
      horizontalAngleDms: formatAngleDms(turnAngle, 1),
      horizontalDistanceM: round(dist, 4)
    }
    if (target.designElevationM !== undefined && input.stationElevationM !== undefined) {
      row.heightDiffM = round(target.designElevationM - input.stationElevationM, 4)
      row.sightHeightDiffM = round(
        target.designElevationM + prismHeightM - (input.stationElevationM + instrumentHeightM),
        4
      )
    }
    return row
  })

  return {
    axisOrder,
    conventionNote:
      axisOrder === 'NE'
        ? '采用中国工程测量平面坐标系约定（X=北向/N，Y=东向/E），方位角 α = atan2(ΔY, ΔX) 从北向顺时针起算。'
        : '采用显式 EN 平面坐标约定（X=东向/E，Y=北向/N），方位角 α = atan2(ΔX, ΔY) 从北向顺时针起算。',
    station: {
      ...input.station,
      ...(input.stationElevationM !== undefined ? { elevationM: input.stationElevationM } : {})
    },
    backsight: {
      ...input.backsight,
      azimuthDeg: round(azBack, 6),
      azimuthDms: formatAngleDms(azBack, 1),
      horizontalDistanceM: round(backDist, 4)
    },
    pointCount: targets.length,
    targets
  }
}

// ============================================================================
// 2. Chainage & Lateral Offset Projection (里程与偏距投影计算)
// ============================================================================

export interface AlignmentVertex {
  chainageM: number
  x: number
  y: number
}

export interface ChainageOffsetInput {
  axisOrder?: SurveyAxisOrder
  chainagePrefix?: string
  alignment: readonly AlignmentVertex[]
  targets: readonly PolarStakeoutPoint[]
}

export interface ChainageOffsetTargetResult {
  pointId: string
  chainageM: number
  chainageFormatted: string
  signedOffsetM: number
  absOffsetM: number
  side: 'left' | 'right' | 'center'
  projectedX: number
  projectedY: number
  segmentIndex: number
  segmentAzimuthDeg: number
  outOfRange: boolean
}

export interface ChainageOffsetResult {
  axisOrder: SurveyAxisOrder
  offsetConvention: string
  alignmentVertexCount: number
  chainageStartM: number
  chainageEndM: number
  results: ChainageOffsetTargetResult[]
}

export function computeChainageOffset(input: ChainageOffsetInput): ChainageOffsetResult {
  const axisOrder: SurveyAxisOrder = input.axisOrder ?? 'NE'
  const prefix = input.chainagePrefix ?? 'K'
  if (input.alignment.length < 2) {
    throw new Error('Alignment must contain at least 2 vertices.')
  }
  if (input.targets.length === 0) {
    throw new Error('At least one target point is required.')
  }

  const results: ChainageOffsetTargetResult[] = input.targets.map((target) => {
    let bestDist = Infinity
    let bestChainage = input.alignment[0]!.chainageM
    let bestSignedOffset = 0
    let bestProjX = input.alignment[0]!.x
    let bestProjY = input.alignment[0]!.y
    let bestSegIdx = 0
    let bestSegAz = 0
    let bestOutOfRange = false

    for (let i = 0; i < input.alignment.length - 1; i++) {
      const p1 = input.alignment[i]!
      const p2 = input.alignment[i + 1]!
      const sx = p2.x - p1.x
      const sy = p2.y - p1.y
      const segLenSq = sx * sx + sy * sy
      if (segLenSq < 1e-18) continue

      const tx = target.x - p1.x
      const ty = target.y - p1.y
      const rawProj = (tx * sx + ty * sy) / segLenSq
      const clamped = Math.max(0, Math.min(1, rawProj))
      const projX = p1.x + clamped * sx
      const projY = p1.y + clamped * sy
      const dist = Math.hypot(target.x - projX, target.y - projY)

      if (dist < bestDist - 1e-12) {
        bestDist = dist
        bestChainage = p1.chainageM + clamped * (p2.chainageM - p1.chainageM)
        bestProjX = projX
        bestProjY = projY
        bestSegIdx = i
        bestSegAz = computeSurveyAzimuthDeg(sx, sy, axisOrder)
        bestOutOfRange = (i === 0 && rawProj < 0) || (i === input.alignment.length - 2 && rawProj > 1)

        // Left negative, right positive along increasing chainage:
        // In NE (N=x, E=y): cross = sN * tE - sE * tN > 0 means RIGHT (+), < 0 means LEFT (-).
        const sNE = toNorthEastDelta(sx, sy, axisOrder)
        const tNE = toNorthEastDelta(tx, ty, axisOrder)
        const cross = sNE.dN * tNE.dE - sNE.dE * tNE.dN
        if (dist < 1e-9 || Math.abs(cross) < 1e-12) {
          bestSignedOffset = 0
        } else {
          bestSignedOffset = cross > 0 ? dist : -dist
        }
      }
    }

    const absOffset = Math.abs(bestSignedOffset)
    const side: 'left' | 'right' | 'center' =
      absOffset < 1e-6 ? 'center' : bestSignedOffset < 0 ? 'left' : 'right'

    return {
      pointId: target.id,
      chainageM: round(bestChainage, 3),
      chainageFormatted: formatChainage(bestChainage, prefix),
      signedOffsetM: round(bestSignedOffset, 4),
      absOffsetM: round(absOffset, 4),
      side,
      projectedX: round(bestProjX, 4),
      projectedY: round(bestProjY, 4),
      segmentIndex: bestSegIdx,
      segmentAzimuthDeg: round(bestSegAz, 6),
      outOfRange: bestOutOfRange
    }
  })

  return {
    axisOrder,
    offsetConvention: '沿里程递增方向：左负右正（左侧偏距为负，右侧偏距为正）。',
    alignmentVertexCount: input.alignment.length,
    chainageStartM: input.alignment[0]!.chainageM,
    chainageEndM: input.alignment[input.alignment.length - 1]!.chainageM,
    results
  }
}

// ============================================================================
// 3. Shield Tunneling Guidance Evaluation (盾构导向姿态评估)
// ============================================================================

export interface Point3D {
  x: number
  y: number
  z: number
}

export interface ShieldGuidanceInput {
  ringNumber: number
  chainage?: string
  axisOrder?: SurveyAxisOrder
  headPosition: Point3D
  tailPosition: Point3D
  designAxis: Point3D & {
    azimuthDeg: number
    gradePermille?: number
  }
  rollDeg?: number
  leftRollPoint?: Point3D
  rightRollPoint?: Point3D
  horizontalLimitMm?: number
  verticalLimitMm?: number
  rollLimitDeg?: number
  history?: ReadonlyArray<{
    ringNumber: number
    horizontalDevMm: number
    verticalDevMm: number
  }>
}

export type ShieldTrendDirection = 'diverging' | 'converging' | 'parallel'
export type EngineeringAlertLevel = 'normal' | 'attention' | 'warning' | 'alarm'

export interface ShieldGuidanceResult {
  ringNumber: number
  chainage?: string
  axisOrder: SurveyAxisOrder
  shieldLengthMeasuredM: number
  center: Point3D
  attitude: {
    azimuthDeg: number
    yawDeviationDeg: number
    pitchDeg: number
    pitchDeviationDeg: number
    gradePermille: number
    gradeDeviationPermille: number
    rollDeg: number | null
  }
  centerDeviation: {
    horizontalMm: number
    verticalMm: number
    horizontalSide: 'left' | 'right' | 'center'
    verticalSide: 'high' | 'low' | 'center'
  }
  headDeviation: { horizontalMm: number; verticalMm: number }
  tailDeviation: { horizontalMm: number; verticalMm: number }
  trend: {
    horizontal: ShieldTrendDirection
    vertical: ShieldTrendDirection
    trendWarning: boolean
    warningReasons: string[]
  }
  limits: {
    horizontalLimitMm: number
    verticalLimitMm: number
    rollLimitDeg: number
  }
  alerts: {
    horizontal: EngineeringAlertLevel
    vertical: EngineeringAlertLevel
    roll: EngineeringAlertLevel
    overall: EngineeringAlertLevel
  }
  historyForecast?: {
    ringsAnalyzed: number
    horizontalSlopeMmPerRing: number
    verticalSlopeMmPerRing: number
    ringsToHorizontalLimit: number | null
    ringsToVerticalLimit: number | null
  }
}

function classifyLimitLevel(absVal: number, limit: number): EngineeringAlertLevel {
  const ratio = absVal / limit
  if (ratio >= 1.0) return 'alarm'
  if (ratio >= 0.85) return 'warning'
  if (ratio >= 0.7) return 'attention'
  return 'normal'
}

const ALERT_RANK: Record<EngineeringAlertLevel, number> = {
  normal: 0,
  attention: 1,
  warning: 2,
  alarm: 3
}

function maxAlertLevel(...levels: EngineeringAlertLevel[]): EngineeringAlertLevel {
  return levels.reduce((best, cur) => (ALERT_RANK[cur] > ALERT_RANK[best] ? cur : best), 'normal')
}

function linearRegression(xs: readonly number[], ys: readonly number[]): { intercept: number; slope: number } {
  const n = xs.length
  const meanX = xs.reduce((a, b) => a + b, 0) / n
  const meanY = ys.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX
    sxy += dx * (ys[i]! - meanY)
    sxx += dx * dx
  }
  const slope = sxx > 1e-12 ? sxy / sxx : 0
  return { intercept: meanY - slope * meanX, slope }
}

export function evaluateShieldGuidance(input: ShieldGuidanceInput): ShieldGuidanceResult {
  const axisOrder: SurveyAxisOrder = input.axisOrder ?? 'NE'
  const hLimit = input.horizontalLimitMm ?? 50
  const vLimit = input.verticalLimitMm ?? 50
  const rollLimit = input.rollLimitDeg ?? 1.5
  const designGradePermille = input.designAxis.gradePermille ?? 0
  const designGrade = designGradePermille / 1000

  const head = input.headPosition
  const tail = input.tailPosition
  const dx = head.x - tail.x
  const dy = head.y - tail.y
  const dz = head.z - tail.z
  const horizLen = Math.hypot(dx, dy)
  if (horizLen < 1e-6) {
    throw new Error('Shield head and tail horizontal projection cannot coincide.')
  }
  const measuredLength = Math.hypot(horizLen, dz)

  const center: Point3D = {
    x: (head.x + tail.x) / 2,
    y: (head.y + tail.y) / 2,
    z: (head.z + tail.z) / 2
  }

  const shieldAzimuthDeg = computeSurveyAzimuthDeg(dx, dy, axisOrder)
  const yawDeviationDeg = wrapSigned180Deg(shieldAzimuthDeg - input.designAxis.azimuthDeg)
  const pitchDeg = Math.atan2(dz, horizLen) * RAD2DEG
  const designPitchDeg = Math.atan(designGrade) * RAD2DEG
  const pitchDeviationDeg = pitchDeg - designPitchDeg
  const shieldGradePermille = (dz / horizLen) * 1000
  const gradeDeviationPermille = shieldGradePermille - designGradePermille

  let rollDeg: number | null = input.rollDeg ?? null
  if (rollDeg === null && input.leftRollPoint && input.rightRollPoint) {
    const spanH = Math.hypot(input.rightRollPoint.x - input.leftRollPoint.x, input.rightRollPoint.y - input.leftRollPoint.y)
    if (spanH > 1e-6) {
      // Positive roll = clockwise looking forward (left higher than right -> right drops)
      rollDeg = Math.atan2(input.leftRollPoint.z - input.rightRollPoint.z, spanH) * RAD2DEG
    }
  }

  const designAzRad = input.designAxis.azimuthDeg * DEG2RAD
  const uN = Math.cos(designAzRad)
  const uE = Math.sin(designAzRad)
  // Right-hand perpendicular unit vector in (N, E): (-sin α, cos α)
  const rN = -Math.sin(designAzRad)
  const rE = Math.cos(designAzRad)

  const projectPointDev = (pt: Point3D): { hMm: number; vMm: number } => {
    const { dN, dE } = toNorthEastDelta(pt.x - input.designAxis.x, pt.y - input.designAxis.y, axisOrder)
    const alongM = dN * uN + dE * uE
    const lateralM = dN * rN + dE * rE
    const designZAtStation = input.designAxis.z + alongM * designGrade
    return {
      hMm: lateralM * 1000,
      vMm: (pt.z - designZAtStation) * 1000
    }
  }

  const centerDev = projectPointDev(center)
  const headDev = projectPointDev(head)
  const tailDev = projectPointDev(tail)

  const hDiff = Math.abs(headDev.hMm) - Math.abs(tailDev.hMm)
  const vDiff = Math.abs(headDev.vMm) - Math.abs(tailDev.vMm)
  const hTrend: ShieldTrendDirection = hDiff > 0.5 ? 'diverging' : hDiff < -0.5 ? 'converging' : 'parallel'
  const vTrend: ShieldTrendDirection = vDiff > 0.5 ? 'diverging' : vDiff < -0.5 ? 'converging' : 'parallel'

  const maxAbsH = Math.max(Math.abs(centerDev.hMm), Math.abs(headDev.hMm))
  const maxAbsV = Math.max(Math.abs(centerDev.vMm), Math.abs(headDev.vMm))
  const hAlert = classifyLimitLevel(maxAbsH, hLimit)
  const vAlert = classifyLimitLevel(maxAbsV, vLimit)
  const rollAlert = rollDeg !== null ? classifyLimitLevel(Math.abs(rollDeg), rollLimit) : 'normal'

  const warningReasons: string[] = []
  if (hTrend === 'diverging' && maxAbsH >= hLimit * 0.5) {
    warningReasons.push(`水平偏差呈偏离趋势（盾头 ${round(headDev.hMm, 1)}mm，盾尾 ${round(tailDev.hMm, 1)}mm）`)
  }
  if (vTrend === 'diverging' && maxAbsV >= vLimit * 0.5) {
    warningReasons.push(`竖向偏差呈偏离趋势（盾头 ${round(headDev.vMm, 1)}mm，盾尾 ${round(tailDev.vMm, 1)}mm）`)
  }
  if (rollDeg !== null && Math.abs(rollDeg) >= rollLimit * 0.7) {
    warningReasons.push(`盾构滚转角偏大（${round(rollDeg, 2)}°，限值 ±${rollLimit}°）`)
  }

  let historyForecast: ShieldGuidanceResult['historyForecast']
  if (input.history && input.history.length >= 3) {
    const sorted = [...input.history].sort((a, b) => a.ringNumber - b.ringNumber)
    const rings = sorted.map((r) => r.ringNumber)
    const hReg = linearRegression(rings, sorted.map((r) => r.horizontalDevMm))
    const vReg = linearRegression(rings, sorted.map((r) => r.verticalDevMm))
    const lastRing = rings[rings.length - 1]!
    const ringsUntil = (reg: { intercept: number; slope: number }, limit: number): number | null => {
      if (Math.abs(reg.slope) < 1e-6) return null
      const target = reg.slope > 0 ? limit : -limit
      const r = Math.ceil((target - reg.intercept) / reg.slope) - lastRing
      return r > 0 && Number.isFinite(r) ? r : null
    }
    const ringsToH = ringsUntil(hReg, hLimit)
    const ringsToV = ringsUntil(vReg, vLimit)
    if (ringsToH !== null && ringsToH <= 10) {
      warningReasons.push(`按历史回归趋势预计 ${ringsToH} 环后水平偏差将超限`)
    }
    if (ringsToV !== null && ringsToV <= 10) {
      warningReasons.push(`按历史回归趋势预计 ${ringsToV} 环后竖向偏差将超限`)
    }
    historyForecast = {
      ringsAnalyzed: sorted.length,
      horizontalSlopeMmPerRing: round(hReg.slope, 3),
      verticalSlopeMmPerRing: round(vReg.slope, 3),
      ringsToHorizontalLimit: ringsToH,
      ringsToVerticalLimit: ringsToV
    }
  }

  return {
    ringNumber: input.ringNumber,
    ...(input.chainage ? { chainage: input.chainage } : {}),
    axisOrder,
    shieldLengthMeasuredM: round(measuredLength, 4),
    center: { x: round(center.x, 4), y: round(center.y, 4), z: round(center.z, 4) },
    attitude: {
      azimuthDeg: round(shieldAzimuthDeg, 6),
      yawDeviationDeg: round(yawDeviationDeg, 4),
      pitchDeg: round(pitchDeg, 4),
      pitchDeviationDeg: round(pitchDeviationDeg, 4),
      gradePermille: round(shieldGradePermille, 2),
      gradeDeviationPermille: round(gradeDeviationPermille, 2),
      rollDeg: rollDeg !== null ? round(rollDeg, 3) : null
    },
    centerDeviation: {
      horizontalMm: round(centerDev.hMm, 1),
      verticalMm: round(centerDev.vMm, 1),
      horizontalSide: Math.abs(centerDev.hMm) < 0.05 ? 'center' : centerDev.hMm > 0 ? 'right' : 'left',
      verticalSide: Math.abs(centerDev.vMm) < 0.05 ? 'center' : centerDev.vMm > 0 ? 'high' : 'low'
    },
    headDeviation: { horizontalMm: round(headDev.hMm, 1), verticalMm: round(headDev.vMm, 1) },
    tailDeviation: { horizontalMm: round(tailDev.hMm, 1), verticalMm: round(tailDev.vMm, 1) },
    trend: {
      horizontal: hTrend,
      vertical: vTrend,
      trendWarning: warningReasons.length > 0,
      warningReasons
    },
    limits: { horizontalLimitMm: hLimit, verticalLimitMm: vLimit, rollLimitDeg: rollLimit },
    alerts: {
      horizontal: hAlert,
      vertical: vAlert,
      roll: rollAlert,
      overall: maxAlertLevel(hAlert, vAlert, rollAlert, warningReasons.length > 0 ? 'warning' : 'normal')
    },
    ...(historyForecast ? { historyForecast } : {})
  }
}

// ============================================================================
// 4. Tunnel Cross-Section Overbreak / Underbreak & Clearance Check (超欠挖与限界)
// ============================================================================

export interface RadialProfilePoint {
  angleDeg: number
  radiusM: number
  pointId?: string
}

export interface CrossSectionOverbreakInput {
  sectionId: string
  chainage?: string
  designRadiusM?: number
  designProfile?: ReadonlyArray<{ angleDeg: number; radiusM: number }>
  clearanceRadiusM?: number
  clearanceProfile?: ReadonlyArray<{ angleDeg: number; minRadiusM: number }>
  measuredProfile: readonly RadialProfilePoint[]
  overbreakLimitMm?: number
  underbreakLimitMm?: number
  clearanceSafetyMarginMm?: number
}

export interface CrossSectionPointResult {
  angleDeg: number
  pointId?: string
  designRadiusM: number
  measuredRadiusM: number
  deviationMm: number
  classification: 'overbreak' | 'underbreak' | 'exact'
  overbreakStatus: 'pass' | 'overbreak_within_limit' | 'overbreak_exceeded' | 'underbreak_exceeded'
  clearanceMinRadiusM?: number
  clearanceMarginMm?: number
  clearanceStatus?: 'pass' | 'margin_warning' | 'encroachment'
}

export interface CrossSectionOverbreakResult {
  sectionId: string
  chainage?: string
  measuredCount: number
  overbreakCount: number
  underbreakCount: number
  overbreakExceededCount: number
  underbreakExceededCount: number
  clearanceEncroachmentCount: number
  clearanceWarningCount: number
  meanDeviationMm: number
  maxOverbreak: { angleDeg: number; deviationMm: number; pointId?: string } | null
  maxUnderbreak: { angleDeg: number; deviationMm: number; pointId?: string } | null
  minClearanceMargin: { angleDeg: number; marginMm: number; pointId?: string } | null
  overallStatus: 'pass' | 'warning' | 'fail'
  details: CrossSectionPointResult[]
}

function interpolateCircularProfile(
  profile: ReadonlyArray<{ angleDeg: number; value: number }>,
  angleDeg: number
): number {
  const sorted = [...profile]
    .map((p) => ({ angle: normalizeAzimuthDeg(p.angleDeg), value: p.value }))
    .sort((a, b) => a.angle - b.angle)
  if (sorted.length === 1) return sorted[0]!.value
  const target = normalizeAzimuthDeg(angleDeg)
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!
    const b = sorted[i + 1]!
    if (target >= a.angle && target <= b.angle) {
      const span = b.angle - a.angle
      if (span < 1e-9) return a.value
      return a.value + ((target - a.angle) / span) * (b.value - a.value)
    }
  }
  // Wrap-around segment from last point through 360°/0° to first point
  const last = sorted[sorted.length - 1]!
  const first = sorted[0]!
  const wrapSpan = first.angle + 360 - last.angle
  if (wrapSpan < 1e-9) return first.value
  const offset = target >= last.angle ? target - last.angle : target + 360 - last.angle
  return last.value + (offset / wrapSpan) * (first.value - last.value)
}

export function evaluateCrossSectionOverbreak(input: CrossSectionOverbreakInput): CrossSectionOverbreakResult {
  if (input.measuredProfile.length === 0) {
    throw new Error('At least one measured cross-section point is required.')
  }
  if (input.designRadiusM === undefined && (!input.designProfile || input.designProfile.length < 3)) {
    throw new Error('Provide either uniform designRadiusM or designProfile with at least 3 points.')
  }

  const overbreakLimit = input.overbreakLimitMm ?? 150
  const underbreakLimit = input.underbreakLimitMm ?? 0
  const safetyMargin = input.clearanceSafetyMarginMm ?? 50

  const designNodes = input.designProfile?.map((p) => ({ angleDeg: p.angleDeg, value: p.radiusM }))
  const clearanceNodes = input.clearanceProfile?.map((p) => ({ angleDeg: p.angleDeg, value: p.minRadiusM }))
  const hasClearance = input.clearanceRadiusM !== undefined || (clearanceNodes !== undefined && clearanceNodes.length >= 3)

  const details: CrossSectionPointResult[] = input.measuredProfile.map((pt) => {
    const designR = designNodes ? interpolateCircularProfile(designNodes, pt.angleDeg) : input.designRadiusM!
    const devMm = (pt.radiusM - designR) * 1000
    const classification: CrossSectionPointResult['classification'] =
      devMm > 0.05 ? 'overbreak' : devMm < -0.05 ? 'underbreak' : 'exact'

    let overbreakStatus: CrossSectionPointResult['overbreakStatus'] = 'pass'
    if (classification === 'overbreak') {
      overbreakStatus = devMm > overbreakLimit ? 'overbreak_exceeded' : 'overbreak_within_limit'
    } else if (classification === 'underbreak' && Math.abs(devMm) > underbreakLimit) {
      overbreakStatus = 'underbreak_exceeded'
    }

    const row: CrossSectionPointResult = {
      angleDeg: round(normalizeAzimuthDeg(pt.angleDeg), 3),
      ...(pt.pointId ? { pointId: pt.pointId } : {}),
      designRadiusM: round(designR, 4),
      measuredRadiusM: round(pt.radiusM, 4),
      deviationMm: round(devMm, 1),
      classification,
      overbreakStatus
    }

    if (hasClearance) {
      const minR = clearanceNodes ? interpolateCircularProfile(clearanceNodes, pt.angleDeg) : input.clearanceRadiusM!
      const marginMm = (pt.radiusM - minR) * 1000
      row.clearanceMinRadiusM = round(minR, 4)
      row.clearanceMarginMm = round(marginMm, 1)
      row.clearanceStatus =
        marginMm < 0 ? 'encroachment' : marginMm < safetyMargin ? 'margin_warning' : 'pass'
    }

    return row
  })

  const overbreaks = details.filter((d) => d.classification === 'overbreak')
  const underbreaks = details.filter((d) => d.classification === 'underbreak')
  const overbreakExceededCount = details.filter((d) => d.overbreakStatus === 'overbreak_exceeded').length
  const underbreakExceededCount = details.filter((d) => d.overbreakStatus === 'underbreak_exceeded').length
  const clearanceEncroachmentCount = details.filter((d) => d.clearanceStatus === 'encroachment').length
  const clearanceWarningCount = details.filter((d) => d.clearanceStatus === 'margin_warning').length

  const maxOverbreak = overbreaks.length
    ? overbreaks.reduce((best, cur) => (cur.deviationMm > best.deviationMm ? cur : best), overbreaks[0]!)
    : null
  const maxUnderbreak = underbreaks.length
    ? underbreaks.reduce((best, cur) => (cur.deviationMm < best.deviationMm ? cur : best), underbreaks[0]!)
    : null
  const clearanceRows = details.filter((d) => d.clearanceMarginMm !== undefined)
  const minClearanceRow = clearanceRows.length
    ? clearanceRows.reduce((best, cur) => (cur.clearanceMarginMm! < best.clearanceMarginMm! ? cur : best), clearanceRows[0]!)
    : null

  const meanDeviationMm = details.reduce((sum, d) => sum + d.deviationMm, 0) / details.length
  const overallStatus: 'pass' | 'warning' | 'fail' =
    clearanceEncroachmentCount > 0 || overbreakExceededCount > 0 || underbreakExceededCount > 0
      ? 'fail'
      : clearanceWarningCount > 0
        ? 'warning'
        : 'pass'

  return {
    sectionId: input.sectionId,
    ...(input.chainage ? { chainage: input.chainage } : {}),
    measuredCount: details.length,
    overbreakCount: overbreaks.length,
    underbreakCount: underbreaks.length,
    overbreakExceededCount,
    underbreakExceededCount,
    clearanceEncroachmentCount,
    clearanceWarningCount,
    meanDeviationMm: round(meanDeviationMm, 1),
    maxOverbreak: maxOverbreak
      ? { angleDeg: maxOverbreak.angleDeg, deviationMm: maxOverbreak.deviationMm, ...(maxOverbreak.pointId ? { pointId: maxOverbreak.pointId } : {}) }
      : null,
    maxUnderbreak: maxUnderbreak
      ? { angleDeg: maxUnderbreak.angleDeg, deviationMm: maxUnderbreak.deviationMm, ...(maxUnderbreak.pointId ? { pointId: maxUnderbreak.pointId } : {}) }
      : null,
    minClearanceMargin: minClearanceRow
      ? { angleDeg: minClearanceRow.angleDeg, marginMm: minClearanceRow.clearanceMarginMm!, ...(minClearanceRow.pointId ? { pointId: minClearanceRow.pointId } : {}) }
      : null,
    overallStatus,
    details
  }
}

// ============================================================================
// 5. Deep Inclinometer Profile & GB 50497 Check (基坑深层测斜分析)
// ============================================================================

export interface InclinometerRawReading {
  depthM: number
  aPlus: number
  aMinus: number
  bPlus?: number
  bMinus?: number
}

export interface InclinometerDirectPoint {
  depthM: number
  cumulativeMm: number
  previousCumulativeMm?: number
}

export interface InclinometerProfileInput {
  pointId: string
  gaugeLengthM?: number
  sensitivityFactor?: number
  initialReadings?: readonly InclinometerRawReading[]
  currentReadings?: readonly InclinometerRawReading[]
  previousReadings?: readonly InclinometerRawReading[]
  directProfile?: readonly InclinometerDirectPoint[]
  elapsedDays?: number
  excavationDepthM?: number
  pitSafetyGrade?: 1 | 2 | 3
  alertThresholdMm?: number
  rateLimitMmPerDay?: number
}

export interface InclinometerProfileRow {
  depthM: number
  incrementalAMm?: number
  incrementalBMm?: number | null
  cumulativeAMm: number
  cumulativeBMm: number | null
  resultantMm: number
  dailyRateMmPerDay: number | null
  status: EngineeringAlertLevel
}

export interface InclinometerProfileResult {
  pointId: string
  measurementCount: number
  baseDepthM: number
  maxDisplacement: {
    depthM: number
    valueMm: number
    signedAMm: number
  }
  maxDailyRate: {
    depthM: number
    rateMmPerDay: number
  } | null
  gb50497Check: {
    standardRef: 'GB 50497-2019'
    pitSafetyGrade: 1 | 2 | 3
    excavationDepthM: number | null
    limit03PctHMm: number | null
    limit06PctHMm: number | null
    applicableLimitMm: number | null
    rateLimitMmPerDay: number
    ratioToExcavationDepthPct: number | null
    status: EngineeringAlertLevel
  }
  profile: InclinometerProfileRow[]
}

export function evaluateInclinometerProfile(input: InclinometerProfileInput): InclinometerProfileResult {
  const grade = input.pitSafetyGrade ?? 1
  const rateLimit = input.rateLimitMmPerDay ?? (grade === 1 ? 3.0 : grade === 2 ? 4.0 : 5.0)
  const limit03 = input.excavationDepthM !== undefined ? round(input.excavationDepthM * 3, 2) : null
  const limit06 = input.excavationDepthM !== undefined ? round(input.excavationDepthM * 6, 2) : null
  const gradeLimitFromH =
    input.excavationDepthM !== undefined
      ? round(input.excavationDepthM * (grade === 1 ? 3 : grade === 2 ? 6 : 8), 2)
      : null
  const applicableLimitMm = input.alertThresholdMm ?? gradeLimitFromH

  const rows: InclinometerProfileRow[] = []

  if (input.directProfile && input.directProfile.length > 0) {
    const sorted = [...input.directProfile].sort((a, b) => a.depthM - b.depthM)
    for (const pt of sorted) {
      const mag = Math.abs(pt.cumulativeMm)
      const rate =
        pt.previousCumulativeMm !== undefined && input.elapsedDays && input.elapsedDays > 0
          ? (pt.cumulativeMm - pt.previousCumulativeMm) / input.elapsedDays
          : null
      const dispLevel = applicableLimitMm ? classifyLimitLevel(mag, applicableLimitMm) : 'normal'
      const rateLevel = rate !== null ? classifyLimitLevel(Math.abs(rate), rateLimit) : 'normal'
      rows.push({
        depthM: pt.depthM,
        cumulativeAMm: round(pt.cumulativeMm, 3),
        cumulativeBMm: null,
        resultantMm: round(mag, 3),
        dailyRateMmPerDay: rate !== null ? round(rate, 3) : null,
        status: maxAlertLevel(dispLevel, rateLevel)
      })
    }
  } else if (input.initialReadings && input.currentReadings) {
    const gaugeLengthM = input.gaugeLengthM ?? 0.5
    const sensitivityFactor = input.sensitivityFactor ?? 50_000
    const initMap = new Map(input.initialReadings.map((r) => [r.depthM, r]))
    const currMap = new Map(input.currentReadings.map((r) => [r.depthM, r]))
    const prevMap = new Map((input.previousReadings ?? []).map((r) => [r.depthM, r]))
    const depthsDesc = [...new Set([...initMap.keys(), ...currMap.keys()])]
      .filter((d) => initMap.has(d) && currMap.has(d))
      .sort((a, b) => b - a)

    if (depthsDesc.length < 2) {
      throw new Error('At least 2 matching depth readings are required for inclinometer calculation.')
    }

    let cumA = 0
    let cumB = 0
    let prevCumA = 0
    let prevCumB = 0
    const bottomUp: InclinometerProfileRow[] = []

    for (const d of depthsDesc) {
      const init = initMap.get(d)!
      const curr = currMap.get(d)!
      const prev = prevMap.get(d)

      const deltaA = (((curr.aPlus - curr.aMinus) - (init.aPlus - init.aMinus)) / sensitivityFactor) * gaugeLengthM * 1000
      let deltaB: number | null = null
      if (init.bPlus !== undefined && init.bMinus !== undefined && curr.bPlus !== undefined && curr.bMinus !== undefined) {
        deltaB = (((curr.bPlus - curr.bMinus) - (init.bPlus - init.bMinus)) / sensitivityFactor) * gaugeLengthM * 1000
      }

      cumA += deltaA
      if (deltaB !== null) cumB += deltaB
      const resultant = deltaB !== null ? Math.hypot(cumA, cumB) : Math.abs(cumA)

      let rate: number | null = null
      if (prev && input.elapsedDays && input.elapsedDays > 0) {
        const prevDeltaA = (((prev.aPlus - prev.aMinus) - (init.aPlus - init.aMinus)) / sensitivityFactor) * gaugeLengthM * 1000
        prevCumA += prevDeltaA
        if (deltaB !== null && prev.bPlus !== undefined && prev.bMinus !== undefined) {
          const prevDeltaB = (((prev.bPlus - prev.bMinus) - (init.bPlus! - init.bMinus!)) / sensitivityFactor) * gaugeLengthM * 1000
          prevCumB += prevDeltaB
          rate = (resultant - Math.hypot(prevCumA, prevCumB)) / input.elapsedDays
        } else {
          rate = (cumA - prevCumA) / input.elapsedDays
        }
      }

      const dispLevel = applicableLimitMm ? classifyLimitLevel(resultant, applicableLimitMm) : 'normal'
      const rateLevel = rate !== null ? classifyLimitLevel(Math.abs(rate), rateLimit) : 'normal'
      bottomUp.push({
        depthM: d,
        incrementalAMm: round(deltaA, 3),
        incrementalBMm: deltaB !== null ? round(deltaB, 3) : null,
        cumulativeAMm: round(cumA, 3),
        cumulativeBMm: deltaB !== null ? round(cumB, 3) : null,
        resultantMm: round(resultant, 3),
        dailyRateMmPerDay: rate !== null ? round(rate, 3) : null,
        status: maxAlertLevel(dispLevel, rateLevel)
      })
    }

    bottomUp.reverse()
    rows.push(...bottomUp)
  } else {
    throw new Error('Provide either (initialReadings & currentReadings) or directProfile.')
  }

  const maxRow = rows.reduce((best, cur) => (cur.resultantMm > best.resultantMm ? cur : best), rows[0]!)
  const rateRows = rows.filter((r) => r.dailyRateMmPerDay !== null)
  const maxRateRow = rateRows.length
    ? rateRows.reduce(
        (best, cur) => (Math.abs(cur.dailyRateMmPerDay!) > Math.abs(best.dailyRateMmPerDay!) ? cur : best),
        rateRows[0]!
      )
    : null

  const overallDispLevel = applicableLimitMm ? classifyLimitLevel(maxRow.resultantMm, applicableLimitMm) : 'normal'
  const overallRateLevel = maxRateRow ? classifyLimitLevel(Math.abs(maxRateRow.dailyRateMmPerDay!), rateLimit) : 'normal'

  return {
    pointId: input.pointId,
    measurementCount: rows.length,
    baseDepthM: rows[rows.length - 1]!.depthM,
    maxDisplacement: {
      depthM: maxRow.depthM,
      valueMm: maxRow.resultantMm,
      signedAMm: maxRow.cumulativeAMm
    },
    maxDailyRate: maxRateRow
      ? { depthM: maxRateRow.depthM, rateMmPerDay: maxRateRow.dailyRateMmPerDay! }
      : null,
    gb50497Check: {
      standardRef: 'GB 50497-2019',
      pitSafetyGrade: grade,
      excavationDepthM: input.excavationDepthM ?? null,
      limit03PctHMm: limit03,
      limit06PctHMm: limit06,
      applicableLimitMm,
      rateLimitMmPerDay: rateLimit,
      ratioToExcavationDepthPct:
        input.excavationDepthM && input.excavationDepthM > 0
          ? round((maxRow.resultantMm / (input.excavationDepthM * 1000)) * 100, 4)
          : null,
      status: maxAlertLevel(overallDispLevel, overallRateLevel)
    },
    profile: rows
  }
}

// ============================================================================
// 6. Strut Axial Force Evaluation (基坑支撑轴力 60%/70%/80% 预警评估)
// ============================================================================

export type AxialForceAlertTier = 'normal' | 'attention_60' | 'warning_70' | 'alarm_80' | 'exceed_design_100'

export interface AxialForceReadingInput {
  timestamp: string
  value: number
  valueType?: 'force' | 'stress' | 'frequency'
}

export interface AxialForceInput {
  pointId: string
  strutType: 'steel' | 'concrete'
  designForceKn: number
  crossSectionAreaM2?: number
  elasticModulusGpa?: number
  attentionRatio?: number
  warningRatio?: number
  alarmRatio?: number
  readings: readonly AxialForceReadingInput[]
  frequencyCalibration?: { k: number; f0: number }
  temperatureCompensation?: { currentC: number; referenceC: number; coefficientKnPerC: number }
}

export interface AxialForceReadingResult {
  timestamp: string
  forceKn: number
  stressMpa: number | null
  designRatioPct: number
  alertTier: AxialForceAlertTier
}

export interface AxialForceResult {
  pointId: string
  strutType: 'steel' | 'concrete'
  designForceKn: number
  thresholdsKn: {
    attention60Kn: number
    warning70Kn: number
    alarm80Kn: number
  }
  temperatureCorrectionKn: number
  maxForce: {
    timestamp: string
    forceKn: number
    designRatioPct: number
    alertTier: AxialForceAlertTier
  }
  overallAlertTier: AxialForceAlertTier
  safetyFactor: number | null
  readings: AxialForceReadingResult[]
  ratesKnPerDay: Array<{ period: string; rateKnPerDay: number }>
}

function classifyAxialForceTier(
  ratio: number,
  attentionRatio: number,
  warningRatio: number,
  alarmRatio: number
): AxialForceAlertTier {
  if (ratio >= 1.0) return 'exceed_design_100'
  if (ratio >= alarmRatio) return 'alarm_80'
  if (ratio >= warningRatio) return 'warning_70'
  if (ratio >= attentionRatio) return 'attention_60'
  return 'normal'
}

export function evaluateAxialForce(input: AxialForceInput): AxialForceResult {
  if (input.readings.length === 0) {
    throw new Error('At least one axial force reading is required.')
  }
  const attentionRatio = input.attentionRatio ?? 0.6
  const warningRatio = input.warningRatio ?? 0.7
  const alarmRatio = input.alarmRatio ?? 0.8
  const area = input.crossSectionAreaM2
  const tempCorr = input.temperatureCompensation
    ? input.temperatureCompensation.coefficientKnPerC *
      (input.temperatureCompensation.currentC - input.temperatureCompensation.referenceC)
    : 0

  const readings: AxialForceReadingResult[] = input.readings.map((r) => {
    const mode = r.valueType ?? 'force'
    let force: number
    if (mode === 'force') {
      force = r.value
    } else if (mode === 'stress') {
      if (!area || area <= 0) throw new Error('crossSectionAreaM2 is required for stress readings.')
      force = r.value * area * 1000
    } else {
      if (!input.frequencyCalibration) throw new Error('frequencyCalibration is required for frequency readings.')
      force = input.frequencyCalibration.k * (r.value * r.value - input.frequencyCalibration.f0 * input.frequencyCalibration.f0)
    }
    force += tempCorr
    const stressMpa = area && area > 0 ? force / (area * 1000) : null
    const ratio = force / input.designForceKn
    return {
      timestamp: r.timestamp,
      forceKn: round(force, 2),
      stressMpa: stressMpa !== null ? round(stressMpa, 3) : null,
      designRatioPct: round(ratio * 100, 2),
      alertTier: classifyAxialForceTier(ratio, attentionRatio, warningRatio, alarmRatio)
    }
  })

  const maxEntry = readings.reduce((best, cur) => (cur.forceKn > best.forceKn ? cur : best), readings[0]!)
  const ratesKnPerDay: Array<{ period: string; rateKnPerDay: number }> = []
  for (let i = 1; i < readings.length; i++) {
    const dt = (Date.parse(readings[i]!.timestamp) - Date.parse(readings[i - 1]!.timestamp)) / 86_400_000
    if (Number.isFinite(dt) && dt > 0) {
      ratesKnPerDay.push({
        period: `${readings[i - 1]!.timestamp} -> ${readings[i]!.timestamp}`,
        rateKnPerDay: round((readings[i]!.forceKn - readings[i - 1]!.forceKn) / dt, 2)
      })
    }
  }

  let safetyFactor: number | null = null
  if (maxEntry.stressMpa !== null && maxEntry.stressMpa > 0) {
    const allowableMpa = input.strutType === 'steel' ? 215 : 14.3
    safetyFactor = round(allowableMpa / maxEntry.stressMpa, 2)
  } else if (maxEntry.forceKn > 0) {
    safetyFactor = round(input.designForceKn / maxEntry.forceKn, 2)
  }

  return {
    pointId: input.pointId,
    strutType: input.strutType,
    designForceKn: input.designForceKn,
    thresholdsKn: {
      attention60Kn: round(input.designForceKn * attentionRatio, 2),
      warning70Kn: round(input.designForceKn * warningRatio, 2),
      alarm80Kn: round(input.designForceKn * alarmRatio, 2)
    },
    temperatureCorrectionKn: round(tempCorr, 2),
    maxForce: {
      timestamp: maxEntry.timestamp,
      forceKn: maxEntry.forceKn,
      designRatioPct: maxEntry.designRatioPct,
      alertTier: maxEntry.alertTier
    },
    overallAlertTier: maxEntry.alertTier,
    safetyFactor,
    readings,
    ratesKnPerDay
  }
}

// ============================================================================
// 7. Groundwater Level Evaluation (基坑地下水位变化与速率预警)
// ============================================================================

export interface WaterLevelInput {
  wellId: string
  wellType?: 'observation' | 'pumping' | 'recharge'
  groundElevationM: number
  initialLevelM: number
  levelType?: 'elevation' | 'depth'
  records: ReadonlyArray<{ timestamp: string; levelM: number }>
  drawdownCumulativeAlertM?: number
  drawdownRateAlertMPerDay?: number
  riseAlertM?: number
  targetLevelM?: number
  excavationBottomElevationM?: number
}

export interface WaterLevelRecordResult {
  timestamp: string
  elevationM: number
  depthM: number
  changeFromInitialM: number
  drawdownM: number
  rateMPerDay: number | null
  headAboveExcavationM: number | null
  status: EngineeringAlertLevel
}

export interface WaterLevelResult {
  wellId: string
  wellType: 'observation' | 'pumping' | 'recharge'
  standardRef: 'GB 50497-2019'
  initialElevationM: number
  latest: WaterLevelRecordResult
  maxDrawdownM: number
  maxAbsRateMPerDay: number | null
  amplitudeM: number
  limits: {
    drawdownCumulativeAlertM: number
    drawdownRateAlertMPerDay: number
    riseAlertM: number | null
  }
  overallStatus: EngineeringAlertLevel
  dewateringCompliant: boolean | null
  upliftRisk: boolean | null
  records: WaterLevelRecordResult[]
}

export function evaluateWaterLevel(input: WaterLevelInput): WaterLevelResult {
  if (input.records.length === 0) {
    throw new Error('At least one water level record is required.')
  }
  const wellType = input.wellType ?? 'observation'
  const levelType = input.levelType ?? 'elevation'
  const toElevation = (v: number): number => (levelType === 'elevation' ? v : input.groundElevationM - v)
  const initElev = toElevation(input.initialLevelM)
  const cumAlert = input.drawdownCumulativeAlertM ?? 1.0
  const rateAlert = input.drawdownRateAlertMPerDay ?? 0.5
  const riseAlert = input.riseAlertM ?? null

  const analyzed: WaterLevelRecordResult[] = []
  for (let i = 0; i < input.records.length; i++) {
    const rec = input.records[i]!
    const elev = toElevation(rec.levelM)
    const depth = input.groundElevationM - elev
    const change = elev - initElev
    const drawdown = -change
    let rateMPerDay: number | null = null
    if (i > 0) {
      const prev = analyzed[i - 1]!
      const dt = (Date.parse(rec.timestamp) - Date.parse(prev.timestamp)) / 86_400_000
      if (Number.isFinite(dt) && dt > 0) {
        rateMPerDay = (elev - prev.elevationM) / dt
      }
    }
    const headAbove =
      input.excavationBottomElevationM !== undefined ? elev - input.excavationBottomElevationM : null

    const cumLevel = drawdown > 0 ? classifyLimitLevel(drawdown, cumAlert) : 'normal'
    const rateLevel = rateMPerDay !== null ? classifyLimitLevel(Math.abs(rateMPerDay), rateAlert) : 'normal'
    const riseLevel = riseAlert !== null && change > 0 ? classifyLimitLevel(change, riseAlert) : 'normal'

    analyzed.push({
      timestamp: rec.timestamp,
      elevationM: round(elev, 3),
      depthM: round(depth, 3),
      changeFromInitialM: round(change, 3),
      drawdownM: round(drawdown, 3),
      rateMPerDay: rateMPerDay !== null ? round(rateMPerDay, 4) : null,
      headAboveExcavationM: headAbove !== null ? round(headAbove, 3) : null,
      status: maxAlertLevel(cumLevel, rateLevel, riseLevel)
    })
  }

  const latest = analyzed[analyzed.length - 1]!
  const lowestElev = Math.min(...analyzed.map((r) => r.elevationM))
  const highestElev = Math.max(...analyzed.map((r) => r.elevationM))
  const maxDrawdownM = Math.max(0, ...analyzed.map((r) => r.drawdownM))
  const rates = analyzed.map((r) => r.rateMPerDay).filter((v): v is number => v !== null)
  const maxAbsRateMPerDay = rates.length ? Math.max(...rates.map((r) => Math.abs(r))) : null
  const overallStatus = maxAlertLevel(...analyzed.map((r) => r.status))

  const dewateringCompliant =
    input.targetLevelM !== undefined ? latest.elevationM <= toElevation(input.targetLevelM) : null
  const upliftRisk =
    latest.headAboveExcavationM !== null ? latest.headAboveExcavationM > 0 : null

  return {
    wellId: input.wellId,
    wellType,
    standardRef: 'GB 50497-2019',
    initialElevationM: round(initElev, 3),
    latest,
    maxDrawdownM: round(maxDrawdownM, 3),
    maxAbsRateMPerDay: maxAbsRateMPerDay !== null ? round(maxAbsRateMPerDay, 4) : null,
    amplitudeM: round(highestElev - lowestElev, 3),
    limits: {
      drawdownCumulativeAlertM: cumAlert,
      drawdownRateAlertMPerDay: rateAlert,
      riseAlertM: riseAlert
    },
    overallStatus,
    dewateringCompliant,
    upliftRisk,
    records: analyzed
  }
}

// ============================================================================
// 8. Scheme Cross-Table Consistency Auditor (监测/测量方案跨表一致性核查)
// ============================================================================

export interface SchemeWorkloadRow {
  item: string
  pointCount: number
  pointIdPrefix?: string
  unit?: string
}

export interface SchemeLayoutRow {
  item: string
  pointIds?: readonly string[]
  pointCount?: number
  pointIdPrefix?: string
}

export interface SchemeThresholdRow {
  item: string
  warningValue?: number
  alarmValue?: number
  controlValue?: number
  rateWarning?: number
  rateAlarm?: number
  unit?: string
}

export interface SchemeFrequencyRow {
  item: string
  stage?: string
  frequencyPerDay?: number
  frequencyLabel?: string
}

export interface SchemeCrossTableConsistencyInput {
  documentText?: string
  citedStandards?: readonly string[]
  workloadTable?: readonly SchemeWorkloadRow[]
  layoutTable?: readonly SchemeLayoutRow[]
  thresholdTable?: readonly SchemeThresholdRow[]
  frequencyTable?: readonly SchemeFrequencyRow[]
  projectType?: 'metro-protection' | 'foundation-pit' | 'operational-monitoring' | 'hsr-control' | 'general'
}

export interface SchemeConsistencyFinding {
  code: string
  severity: 'error' | 'warning' | 'info'
  category: 'standards' | 'point_count' | 'point_prefix' | 'thresholds' | 'frequency'
  item?: string
  message: string
  suggestion?: string
}

export interface SchemeCrossTableConsistencyResult {
  passed: boolean
  summary: {
    errorCount: number
    warningCount: number
    infoCount: number
    checkedItems: number
    checkedStandards: number
  }
  findings: SchemeConsistencyFinding[]
  standardAudit: VerifyStandardCitationResult[]
}

function normalizeItemKey(item: string): string {
  return item.normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
}

export function checkSchemeCrossTableConsistency(
  input: SchemeCrossTableConsistencyInput
): SchemeCrossTableConsistencyResult {
  const findings: SchemeConsistencyFinding[] = []

  // 1. Standards audit (extract from documentText + explicit citedStandards)
  const extracted = input.documentText ? extractStandardCodesFromText(input.documentText) : []
  const allCodes = [...new Set([...(input.citedStandards ?? []), ...extracted])]
  const standardAudit: VerifyStandardCitationResult[] = allCodes.map((code) => verifyStandardCitation({ code }))

  for (const audit of standardAudit) {
    if (audit.status === 'superseded') {
      findings.push({
        code: 'superseded_standard_cited',
        severity: 'error',
        category: 'standards',
        message: `方案引用了已废止规范 ${audit.normalizedCode}（应替换为 ${audit.supersededBy}）。`,
        suggestion: audit.replacementSuggestion
      })
    } else if (audit.status === 'not_found') {
      findings.push({
        code: 'unverified_standard_code',
        severity: 'info',
        category: 'standards',
        message: `规范编号 ${audit.normalizedCode} 不在内置轨交/测绘离线标准库中，请人工确认其现行有效性。`
      })
    }
  }

  if (input.documentText && /\bDJ[126]\b/.test(input.documentText)) {
    findings.push({
      code: 'legacy_instrument_designation',
      severity: 'warning',
      category: 'standards',
      message: '正文存在旧版光学经纬仪代号（DJ1/DJ2/DJ6），现行《工程测量标准》（GB 50026-2020）已改为按测角中误差等级（如 0.5″/1″/2″/6″）表述。',
      suggestion: '请替换为对应测角中误差与测距精度指标（例如全站仪 1″ / 1mm+1ppm）。'
    })
  }

  const workloadMap = new Map<string, SchemeWorkloadRow>()
  for (const row of input.workloadTable ?? []) {
    const key = normalizeItemKey(row.item)
    if (row.pointCount < 0 || !Number.isInteger(row.pointCount)) {
      findings.push({
        code: 'invalid_workload_point_count',
        severity: 'error',
        category: 'point_count',
        item: row.item,
        message: `工作量表中“${row.item}”的点数 (${row.pointCount}) 非法。`
      })
    }
    workloadMap.set(key, row)
  }

  const layoutMap = new Map<string, SchemeLayoutRow>()
  const globalPointIds = new Map<string, string>()
  for (const row of input.layoutTable ?? []) {
    const key = normalizeItemKey(row.item)
    layoutMap.set(key, row)

    if (row.pointIds) {
      if (row.pointCount !== undefined && row.pointCount !== row.pointIds.length) {
        findings.push({
          code: 'layout_self_count_mismatch',
          severity: 'error',
          category: 'point_count',
          item: row.item,
          message: `布设表中“${row.item}”声明点数 ${row.pointCount} 与点号列表长度 ${row.pointIds.length} 不一致。`
        })
      }
      const expectedPrefix = row.pointIdPrefix ?? workloadMap.get(key)?.pointIdPrefix
      for (const id of row.pointIds) {
        const trimmed = id.trim()
        const existingOwner = globalPointIds.get(trimmed)
        if (existingOwner) {
          findings.push({
            code: 'duplicate_point_id',
            severity: 'error',
            category: 'point_prefix',
            item: row.item,
            message: `测点编号“${trimmed}”重复出现（同时存在于“${existingOwner}”与“${row.item}”）。`
          })
        } else {
          globalPointIds.set(trimmed, row.item)
        }
        if (expectedPrefix && !trimmed.toUpperCase().startsWith(expectedPrefix.trim().toUpperCase())) {
          findings.push({
            code: 'point_id_prefix_mismatch',
            severity: 'error',
            category: 'point_prefix',
            item: row.item,
            message: `测点“${trimmed}”不符合约定前缀“${expectedPrefix}”。`,
            suggestion: `统一将“${row.item}”测点前缀调整为 ${expectedPrefix} 或修正表头前缀定义。`
          })
        }
      }
    }
  }

  // 2. Cross-check workload vs layout
  if (input.workloadTable && input.layoutTable) {
    for (const [key, wRow] of workloadMap) {
      const lRow = layoutMap.get(key)
      if (!lRow) {
        findings.push({
          code: 'missing_layout_entry',
          severity: 'error',
          category: 'point_count',
          item: wRow.item,
          message: `工作量表包含监测项“${wRow.item}”（${wRow.pointCount} 点），但测点布设表中缺失该项。`
        })
        continue
      }
      const layoutCount = lRow.pointIds ? lRow.pointIds.length : lRow.pointCount
      if (layoutCount !== undefined && layoutCount !== wRow.pointCount) {
        findings.push({
          code: 'cross_table_point_count_mismatch',
          severity: 'error',
          category: 'point_count',
          item: wRow.item,
          message: `跨表点数不一致：“${wRow.item}”在工作量表中为 ${wRow.pointCount} 点，在测点布设表中为 ${layoutCount} 点。`,
          suggestion: '请以测点布置图与点号台账为准核对两表数量。'
        })
      }
      if (wRow.pointIdPrefix && lRow.pointIdPrefix && wRow.pointIdPrefix.trim().toUpperCase() !== lRow.pointIdPrefix.trim().toUpperCase()) {
        findings.push({
          code: 'cross_table_prefix_mismatch',
          severity: 'error',
          category: 'point_prefix',
          item: wRow.item,
          message: `跨表点号前缀不一致：“${wRow.item}”在工作量表中为“${wRow.pointIdPrefix}”，在布设表中为“${lRow.pointIdPrefix}”。`
        })
      }
    }
    for (const [key, lRow] of layoutMap) {
      if (!workloadMap.has(key)) {
        findings.push({
          code: 'missing_workload_entry',
          severity: 'error',
          category: 'point_count',
          item: lRow.item,
          message: `测点布设表包含监测项“${lRow.item}”，但工作量汇总表中缺失该项。`
        })
      }
    }
  }

  // 3. Threshold table audit
  const thresholdKeys = new Set<string>()
  for (const row of input.thresholdTable ?? []) {
    const key = normalizeItemKey(row.item)
    thresholdKeys.add(key)
    const vals = [row.warningValue, row.alarmValue, row.controlValue, row.rateWarning, row.rateAlarm].filter(
      (v): v is number => v !== undefined
    )
    if (vals.some((v) => !Number.isFinite(v) || v <= 0)) {
      findings.push({
        code: 'non_positive_threshold',
        severity: 'error',
        category: 'thresholds',
        item: row.item,
        message: `“${row.item}”控制标准表存在非正阈值（请使用正值幅值表示 ±限值）。`
      })
    }
    if (row.warningValue !== undefined && row.alarmValue !== undefined && row.warningValue >= row.alarmValue) {
      findings.push({
        code: 'threshold_order_invalid',
        severity: 'error',
        category: 'thresholds',
        item: row.item,
        message: `“${row.item}”预警值 (${row.warningValue}) 大于等于报警值 (${row.alarmValue})，违背分级递增原则。`
      })
    }
    if (row.alarmValue !== undefined && row.controlValue !== undefined && row.alarmValue > row.controlValue) {
      findings.push({
        code: 'alarm_exceeds_control',
        severity: 'error',
        category: 'thresholds',
        item: row.item,
        message: `“${row.item}”报警值 (${row.alarmValue}) 大于控制值 (${row.controlValue})。`
      })
    }
    if (row.warningValue !== undefined && row.controlValue !== undefined && row.warningValue >= row.controlValue) {
      findings.push({
        code: 'warning_exceeds_control',
        severity: 'error',
        category: 'thresholds',
        item: row.item,
        message: `“${row.item}”预警值 (${row.warningValue}) 大于等于控制值 (${row.controlValue})。`
      })
    }
    if (row.rateWarning !== undefined && row.rateAlarm !== undefined && row.rateWarning >= row.rateAlarm) {
      findings.push({
        code: 'rate_threshold_order_invalid',
        severity: 'error',
        category: 'thresholds',
        item: row.item,
        message: `“${row.item}”速率预警值 (${row.rateWarning}) 大于等于速率报警值 (${row.rateAlarm})。`
      })
    }
  }

  if (input.workloadTable && input.thresholdTable) {
    for (const [key, wRow] of workloadMap) {
      if (!thresholdKeys.has(key)) {
        findings.push({
          code: 'missing_threshold_for_item',
          severity: 'warning',
          category: 'thresholds',
          item: wRow.item,
          message: `监测项“${wRow.item}”在控制标准/报警值表中缺少对应条目。`
        })
      }
    }
  }

  // 4. Frequency table audit
  const freqByItem = new Map<string, SchemeFrequencyRow[]>()
  for (const row of input.frequencyTable ?? []) {
    const key = normalizeItemKey(row.item)
    const list = freqByItem.get(key) ?? []
    list.push(row)
    freqByItem.set(key, list)

    if (row.frequencyPerDay !== undefined && row.frequencyPerDay <= 0) {
      findings.push({
        code: 'invalid_frequency_value',
        severity: 'error',
        category: 'frequency',
        item: row.item,
        message: `“${row.item}”监测频率 (${row.frequencyPerDay} 次/天) 必须为正数。`
      })
    }

    const isKeyStage = Boolean(row.stage && /(施工|开挖|穿越|关键|报警|预警)/.test(row.stage))
    if (
      (input.projectType === 'metro-protection' || input.projectType === 'foundation-pit') &&
      isKeyStage &&
      row.frequencyPerDay !== undefined &&
      row.frequencyPerDay < 1
    ) {
      findings.push({
        code: 'key_stage_frequency_below_norm',
        severity: 'error',
        category: 'frequency',
        item: row.item,
        message: `“${row.item}”在${row.stage}阶段频率为 ${row.frequencyPerDay} 次/天，低于规范最低要求（GB 50911-2013 第5.4.1条 / GB 50497-2019 第7.0.3条：不少于 1 次/天）。`
      })
    }
  }

  for (const [key, rows] of freqByItem) {
    const normalStage = rows.find((r) => r.stage && /(正常|常规|一般|施工)/.test(r.stage) && r.frequencyPerDay !== undefined)
    const alertStage = rows.find((r) => r.stage && /(预警|报警|加密|应急)/.test(r.stage) && r.frequencyPerDay !== undefined)
    if (normalStage && alertStage && alertStage.frequencyPerDay! < normalStage.frequencyPerDay!) {
      findings.push({
        code: 'alert_frequency_lower_than_normal',
        severity: 'error',
        category: 'frequency',
        item: alertStage.item,
        message: `“${alertStage.item}”在${alertStage.stage}阶段频率 (${alertStage.frequencyPerDay} 次/天) 低于${normalStage.stage}阶段 (${normalStage.frequencyPerDay} 次/天)。`
      })
    }
    void key
  }

  if (input.workloadTable && input.frequencyTable) {
    for (const [key, wRow] of workloadMap) {
      if (!freqByItem.has(key)) {
        findings.push({
          code: 'missing_frequency_for_item',
          severity: 'warning',
          category: 'frequency',
          item: wRow.item,
          message: `监测项“${wRow.item}”在监测频率表中缺少对应条目。`
        })
      }
    }
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length
  const infoCount = findings.filter((f) => f.severity === 'info').length
  const checkedItems = new Set([
    ...workloadMap.keys(),
    ...layoutMap.keys(),
    ...thresholdKeys,
    ...freqByItem.keys()
  ]).size

  return {
    passed: errorCount === 0,
    summary: {
      errorCount,
      warningCount,
      infoCount,
      checkedItems,
      checkedStandards: standardAudit.length
    },
    findings,
    standardAudit
  }
}
