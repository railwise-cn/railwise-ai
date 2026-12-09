/**
 * Deterministic Field Survey Guidance Engine (外业测绘指导确定性引擎)
 *
 * Covers the full field-to-office surveying quality loop:
 * 1. Instrument calibration (Digital Level Frey i-angle + daily drift, Total Station 2C /
 *    vertical index / EDM additive constant / prism repeatability & interchangeability)
 *    and calibration certificate expiry ledger.
 * 2. Single-station / single-section rapid field QC from raw .gsi / .m5 / .dat / .suc
 *    fieldbooks or structured station readings, producing radio/IM-ready operator instructions.
 * 3. Monitoring point burial acceptance, 3-round initial-value repeatability check, and
 *    damaged-point replacement alias cumulative continuity.
 * 4. Actionable 《外业复测任务单》 generation and return-observation closure verification.
 */

import {
  CPIII_TOLERANCE_PRESETS,
  isCpiiiMultiRoundSuc,
  parseCpiiiSucStation,
  type CpiiiStationCheckResult,
  type CpiiiTolerancePresetId
} from './survey-cpiii-suc.js'
import {
  HEIGHT_GRADE_STANDARDS,
  PLANE_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'
import {
  isLeicaGsiText,
  isTrimbleDiniText,
  parseUniversalLeicaGsi,
  parseUniversalTrimbleDini,
  type DigitalLevelStationCheck,
  type LevelingFileQcSummary
} from './survey-universal-import.js'

export const ARCSEC_PER_RADIAN = 206_264.806

// ==================== 1. Instrument Calibration & Certificates ====================

export type LevelingIAngleGrade =
  | 'grade-1'
  | 'grade-2'
  | 'monitoring-2'
  | 'grade-3'
  | 'grade-4'
  | 'monitoring-3'
  | HeightGradePresetId

export type LevelingIAngleInput = Readonly<{
  /** Near-midpoint backsight reading a1 (mm). */
  a1Mm: number
  /** Near-midpoint foresight reading b1 (mm). */
  b1Mm: number
  /** Offset-station backsight reading a2 (mm). */
  a2Mm: number
  /** Offset-station foresight reading b2 (mm). */
  b2Mm: number
  /** Distance D between staves A and B (m). */
  distanceM: number
  /** Leveling / monitoring precision grade. */
  grade: LevelingIAngleGrade
  /** Optional previous day / prior i-angle (arcsec) to check daily drift (< 3"). */
  previousIAngleArcsec?: number
}>

export type LevelingIAngleResult = Readonly<{
  deltaH1Mm: number
  deltaH2Mm: number
  discrepancyMm: number
  distanceM: number
  iAngleArcsec: number
  absIAngleArcsec: number
  limitArcsec: number
  iAnglePassed: boolean
  previousIAngleArcsec?: number
  dailyDriftArcsec?: number
  driftLimitArcsec: number
  driftPassed: boolean
  passed: boolean
  status: 'PASS' | 'WARN' | 'FAIL'
  standardRef: string
  recommendationZh: string
}>

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function assertFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new Error(`${name} 必须为有效有限数值`)
  }
}

function resolveIAngleLimitArcsec(grade: LevelingIAngleGrade): { limitArcsec: number; standardRef: string } {
  switch (grade) {
    case 'grade-1':
    case 'grade-2':
    case 'monitoring-2':
    case 'leveling-grade-1':
    case 'leveling-grade-2':
    case 'hsr-cpiii-precision-leveling':
    case 'metro-precision-leveling':
    case 'monitoring-grade-2':
      return {
        limitArcsec: 15,
        standardRef: 'GB/T 12897-2006 / GB/T 50308-2017（一、二等及监测Ⅱ级水准 |i| ≤ 15″，日漂移 < 3″）'
      }
    default:
      return {
        limitArcsec: 20,
        standardRef: 'GB/T 12898-2009 / GB 50026-2020（三、四等水准 |i| ≤ 20″，日漂移 < 3″）'
      }
  }
}

/**
 * Compute digital/optical level i-angle using the Frey / A-B-B-A two-station method.
 *
 * Δh1 = a1 - b1 (true height difference from midpoint)
 * Δh2 = a2 - b2 (height difference from offset station)
 * i = ((Δh1 - Δh2) / (D * 1000)) * 206264.806 (arcsec)
 */
export function computeLevelingIAngle(input: LevelingIAngleInput): LevelingIAngleResult {
  assertFiniteNumber(input.a1Mm, 'a1Mm')
  assertFiniteNumber(input.b1Mm, 'b1Mm')
  assertFiniteNumber(input.a2Mm, 'a2Mm')
  assertFiniteNumber(input.b2Mm, 'b2Mm')
  assertFiniteNumber(input.distanceM, 'distanceM')
  if (input.distanceM <= 0) {
    throw new Error('尺间距 distanceM 必须大于 0 m')
  }
  if (input.previousIAngleArcsec !== undefined) {
    assertFiniteNumber(input.previousIAngleArcsec, 'previousIAngleArcsec')
  }

  const deltaH1Mm = roundTo(input.a1Mm - input.b1Mm, 4)
  const deltaH2Mm = roundTo(input.a2Mm - input.b2Mm, 4)
  const discrepancyMm = roundTo(deltaH1Mm - deltaH2Mm, 4)
  const rawIAngle = ((deltaH1Mm - deltaH2Mm) / (input.distanceM * 1000)) * ARCSEC_PER_RADIAN
  const iAngleArcsec = roundTo(rawIAngle, 2)
  const absIAngleArcsec = roundTo(Math.abs(rawIAngle), 2)
  const { limitArcsec, standardRef } = resolveIAngleLimitArcsec(input.grade)
  const iAnglePassed = Math.abs(rawIAngle) <= limitArcsec

  const driftLimitArcsec = 3
  const dailyDriftArcsec =
    input.previousIAngleArcsec !== undefined
      ? roundTo(Math.abs(rawIAngle - input.previousIAngleArcsec), 2)
      : undefined
  const driftPassed = dailyDriftArcsec === undefined ? true : Math.abs(rawIAngle - input.previousIAngleArcsec!) < driftLimitArcsec
  const passed = iAnglePassed && driftPassed

  const nearLimit =
    passed &&
    (absIAngleArcsec >= limitArcsec * 0.8 ||
      (dailyDriftArcsec !== undefined && dailyDriftArcsec >= driftLimitArcsec * 0.8))
  const status: 'PASS' | 'WARN' | 'FAIL' = !passed ? 'FAIL' : nearLimit ? 'WARN' : 'PASS'

  let recommendationZh: string
  if (!iAnglePassed && !driftPassed) {
    recommendationZh = `水准仪 i 角 ${iAngleArcsec.toFixed(2)}″ 超限（限差 ±${limitArcsec}″），且较上次漂移 ${dailyDriftArcsec!.toFixed(2)}″（限差 < ${driftLimitArcsec}″），严禁直接外业观测，请立即执行仪器 i 角校正并复检！`
  } else if (!iAnglePassed) {
    recommendationZh = `水准仪 i 角 ${iAngleArcsec.toFixed(2)}″ 超限（限差 ±${limitArcsec}″），请立即在现场或检定场执行电子/光学 i 角校正后重新检验。`
  } else if (!driftPassed) {
    recommendationZh = `i 角虽在 ±${limitArcsec}″ 内，但单日漂移 ${dailyDriftArcsec!.toFixed(2)}″ ≥ ${driftLimitArcsec}″，请排查脚架、温差或补偿器稳定性并复测一组 i 角。`
  } else if (status === 'WARN') {
    recommendationZh = `i 角 ${iAngleArcsec.toFixed(2)}″ 合格但接近限差（±${limitArcsec}″），作业中须严格控制前后视距差并缩短检校周期。`
  } else {
    recommendationZh = `水准仪 i 角 ${iAngleArcsec.toFixed(2)}″ 合格（限差 ±${limitArcsec}″${dailyDriftArcsec !== undefined ? `，较上次变化 ${dailyDriftArcsec.toFixed(2)}″ < 3″` : ''}），可投入正常观测。`
  }

  return {
    deltaH1Mm,
    deltaH2Mm,
    discrepancyMm,
    distanceM: input.distanceM,
    iAngleArcsec,
    absIAngleArcsec,
    limitArcsec,
    iAnglePassed,
    ...(input.previousIAngleArcsec !== undefined ? { previousIAngleArcsec: input.previousIAngleArcsec } : {}),
    ...(dailyDriftArcsec !== undefined ? { dailyDriftArcsec } : {}),
    driftLimitArcsec,
    driftPassed,
    passed,
    status,
    standardRef,
    recommendationZh
  }
}

export type TotalStationCalibrationGrade =
  | '0.5sec'
  | '1sec'
  | '2sec'
  | 'cpiii-05sec'
  | 'cpiii-1sec'
  | 'metro-precision'

export type TotalStationCalibrationInput = Readonly<{
  /** Horizontal collimation 2C values across rounds/targets (arcsec). */
  rounds2cArcsec: readonly number[]
  /** Vertical circle index error values across rounds/targets (arcsec). */
  verticalIndexArcsec: readonly number[]
  /** EDM measured baseline distance (m). */
  edmMeasuredM?: number
  /** Known calibrated baseline distance (m). */
  edmBaselineM?: number
  /** Expected nominal prism constant (mm), defaults to 0 when already applied in EDM. */
  nominalPrismConstantMm?: number
  /** Allowable EDM constant residual tolerance (mm), defaults to 2.0 mm. */
  edmToleranceMm?: number
  /** Repeated distance readings on the same prism for repeatability check (mm, limit ≤ 0.3 mm). */
  prismReadingsMm?: readonly number[]
  /** Distance readings across swapped prisms for interchangeability check (mm, limit ≤ 0.5 mm). */
  prismInterchangeReadingsMm?: readonly number[]
  grade: TotalStationCalibrationGrade
}>

export type TotalStationCalibrationCheckItem = Readonly<{
  id: 'two-c' | 'vertical-index' | 'edm-constant' | 'prism-repeatability' | 'prism-interchangeability'
  labelZh: string
  measured: number
  limit: number
  unit: string
  passed: boolean
}>

export type TotalStationCalibrationResult = Readonly<{
  twoCSpreadArcsec: number
  twoCLimitArcsec: number
  twoCPassed: boolean
  verticalIndexSpreadArcsec: number
  verticalIndexLimitArcsec: number
  verticalIndexPassed: boolean
  edmAdditiveConstantMm?: number
  edmDeviationMm?: number
  edmToleranceMm?: number
  edmPassed?: boolean
  prismRepeatabilityMm?: number
  prismRepeatabilityLimitMm: number
  prismRepeatabilityPassed?: boolean
  prismInterchangeabilityMm?: number
  prismInterchangeabilityLimitMm: number
  prismInterchangeabilityPassed?: boolean
  checks: TotalStationCalibrationCheckItem[]
  failedChecks: string[]
  passed: boolean
  verdict: FieldQcVerdict
  standardRef: string
  recommendationZh: string
}>

function resolveTotalStationLimits(grade: TotalStationCalibrationGrade): {
  twoCLimitArcsec: number
  verticalIndexLimitArcsec: number
  standardRef: string
} {
  switch (grade) {
    case '0.5sec':
    case 'cpiii-05sec':
      return {
        twoCLimitArcsec: 6,
        verticalIndexLimitArcsec: 6,
        standardRef: 'TB 10601-2022 / GB/T 50308-2017（0.5″级全站仪：2C 互差 ≤ 6″，指标差互差 ≤ 6″）'
      }
    case '1sec':
    case 'cpiii-1sec':
      return {
        twoCLimitArcsec: 9,
        verticalIndexLimitArcsec: 9,
        standardRef: 'TB 10601-2022 / GB/T 50308-2017（1″级全站仪：2C 互差 ≤ 9″，指标差互差 ≤ 9″）'
      }
    case '2sec':
    case 'metro-precision':
    default:
      return {
        twoCLimitArcsec: 13,
        verticalIndexLimitArcsec: 13,
        standardRef: 'GB 50026-2020 / GB/T 50308-2017（2″级及常规精密导线全站仪：2C 互差 ≤ 13″，指标差互差 ≤ 13″）'
      }
  }
}

function numericSpread(values: readonly number[], label: string): number {
  if (values.length === 0) return 0
  for (const v of values) assertFiniteNumber(v, label)
  return Math.max(...values) - Math.min(...values)
}

/**
 * Evaluate total station 2C spread, vertical index spread, EDM additive constant K,
 * prism centering/reading repeatability (≤ 0.3 mm), and prism interchangeability (≤ 0.5 mm).
 */
export function evaluateTotalStationCalibration(
  input: TotalStationCalibrationInput
): TotalStationCalibrationResult {
  const { twoCLimitArcsec, verticalIndexLimitArcsec, standardRef } = resolveTotalStationLimits(input.grade)
  const checks: TotalStationCalibrationCheckItem[] = []
  const failedChecks: string[] = []

  const twoCSpreadArcsec = roundTo(numericSpread(input.rounds2cArcsec, 'rounds2cArcsec'), 2)
  const twoCPassed = twoCSpreadArcsec <= twoCLimitArcsec
  checks.push({
    id: 'two-c',
    labelZh: '一测回 2C 互差',
    measured: twoCSpreadArcsec,
    limit: twoCLimitArcsec,
    unit: '″',
    passed: twoCPassed
  })
  if (!twoCPassed) {
    failedChecks.push(`2C 互差 ${twoCSpreadArcsec.toFixed(2)}″ 超限（限差 ${twoCLimitArcsec}″）`)
  }

  const verticalIndexSpreadArcsec = roundTo(
    numericSpread(input.verticalIndexArcsec, 'verticalIndexArcsec'),
    2
  )
  const verticalIndexPassed = verticalIndexSpreadArcsec <= verticalIndexLimitArcsec
  checks.push({
    id: 'vertical-index',
    labelZh: '竖盘指标差互差',
    measured: verticalIndexSpreadArcsec,
    limit: verticalIndexLimitArcsec,
    unit: '″',
    passed: verticalIndexPassed
  })
  if (!verticalIndexPassed) {
    failedChecks.push(
      `竖盘指标差互差 ${verticalIndexSpreadArcsec.toFixed(2)}″ 超限（限差 ${verticalIndexLimitArcsec}″）`
    )
  }

  let edmAdditiveConstantMm: number | undefined
  let edmDeviationMm: number | undefined
  let edmToleranceMm: number | undefined
  let edmPassed: boolean | undefined
  if (input.edmMeasuredM !== undefined && input.edmBaselineM !== undefined) {
    assertFiniteNumber(input.edmMeasuredM, 'edmMeasuredM')
    assertFiniteNumber(input.edmBaselineM, 'edmBaselineM')
    const nominal = input.nominalPrismConstantMm ?? 0
    assertFiniteNumber(nominal, 'nominalPrismConstantMm')
    edmToleranceMm = input.edmToleranceMm ?? 2.0
    assertFiniteNumber(edmToleranceMm, 'edmToleranceMm')
    edmAdditiveConstantMm = roundTo((input.edmBaselineM - input.edmMeasuredM) * 1000, 2)
    edmDeviationMm = roundTo(edmAdditiveConstantMm - nominal, 2)
    edmPassed = Math.abs(edmDeviationMm) <= edmToleranceMm
    checks.push({
      id: 'edm-constant',
      labelZh: '测距加常数偏差',
      measured: roundTo(Math.abs(edmDeviationMm), 2),
      limit: edmToleranceMm,
      unit: 'mm',
      passed: edmPassed
    })
    if (!edmPassed) {
      failedChecks.push(
        `测距加常数 K=${edmAdditiveConstantMm.toFixed(2)} mm（偏差 ${edmDeviationMm.toFixed(2)} mm）超限（限差 ±${edmToleranceMm.toFixed(1)} mm）`
      )
    }
  }

  const prismRepeatabilityLimitMm = 0.3
  let prismRepeatabilityMm: number | undefined
  let prismRepeatabilityPassed: boolean | undefined
  if (input.prismReadingsMm && input.prismReadingsMm.length > 0) {
    prismRepeatabilityMm = roundTo(numericSpread(input.prismReadingsMm, 'prismReadingsMm'), 3)
    prismRepeatabilityPassed = prismRepeatabilityMm <= prismRepeatabilityLimitMm
    checks.push({
      id: 'prism-repeatability',
      labelZh: '棱镜重复性检验',
      measured: prismRepeatabilityMm,
      limit: prismRepeatabilityLimitMm,
      unit: 'mm',
      passed: prismRepeatabilityPassed
    })
    if (!prismRepeatabilityPassed) {
      failedChecks.push(
        `棱镜重复性互差 ${prismRepeatabilityMm.toFixed(2)} mm 超限（限差 ${prismRepeatabilityLimitMm.toFixed(1)} mm）`
      )
    }
  }

  const prismInterchangeabilityLimitMm = 0.5
  let prismInterchangeabilityMm: number | undefined
  let prismInterchangeabilityPassed: boolean | undefined
  if (input.prismInterchangeReadingsMm && input.prismInterchangeReadingsMm.length > 0) {
    prismInterchangeabilityMm = roundTo(
      numericSpread(input.prismInterchangeReadingsMm, 'prismInterchangeReadingsMm'),
      3
    )
    prismInterchangeabilityPassed = prismInterchangeabilityMm <= prismInterchangeabilityLimitMm
    checks.push({
      id: 'prism-interchangeability',
      labelZh: '棱镜互换性检验',
      measured: prismInterchangeabilityMm,
      limit: prismInterchangeabilityLimitMm,
      unit: 'mm',
      passed: prismInterchangeabilityPassed
    })
    if (!prismInterchangeabilityPassed) {
      failedChecks.push(
        `棱镜互换性偏差 ${prismInterchangeabilityMm.toFixed(2)} mm 超限（限差 ${prismInterchangeabilityLimitMm.toFixed(1)} mm）`
      )
    }
  }

  const passed = failedChecks.length === 0
  const hasWarn = passed && checks.some((c) => c.limit > 0 && c.measured >= c.limit * 0.8)
  const verdict: FieldQcVerdict = !passed ? 'REMEASURE' : hasWarn ? 'WARN' : 'PASS'
  const recommendationZh = !passed
    ? `全站仪检校存在 ${failedChecks.length} 项超限（${failedChecks.join('；')}），请执行全站仪机内校准或更换合格棱镜后复检，未通过前不得用于正式外业！`
    : hasWarn
      ? '全站仪各项检校合格，但部分指标接近限差 80%，建议作业中加密盘左盘右自检。'
      : '全站仪 2C、竖盘指标差、测距加常数及棱镜检验全部合格，可投入外业观测。'

  return {
    twoCSpreadArcsec,
    twoCLimitArcsec,
    twoCPassed,
    verticalIndexSpreadArcsec,
    verticalIndexLimitArcsec,
    verticalIndexPassed,
    ...(edmAdditiveConstantMm !== undefined ? { edmAdditiveConstantMm } : {}),
    ...(edmDeviationMm !== undefined ? { edmDeviationMm } : {}),
    ...(edmToleranceMm !== undefined ? { edmToleranceMm } : {}),
    ...(edmPassed !== undefined ? { edmPassed } : {}),
    ...(prismRepeatabilityMm !== undefined ? { prismRepeatabilityMm } : {}),
    prismRepeatabilityLimitMm,
    ...(prismRepeatabilityPassed !== undefined ? { prismRepeatabilityPassed } : {}),
    ...(prismInterchangeabilityMm !== undefined ? { prismInterchangeabilityMm } : {}),
    prismInterchangeabilityLimitMm,
    ...(prismInterchangeabilityPassed !== undefined ? { prismInterchangeabilityPassed } : {}),
    checks,
    failedChecks,
    passed,
    verdict,
    standardRef,
    recommendationZh
  }
}

export type InstrumentCertificateEntry = Readonly<{
  instrumentId: string
  instrumentName: string
  instrumentType?: 'level' | 'total-station' | 'gnss' | 'static-level' | 'prism' | 'other'
  model?: string
  serialNumber?: string
  certificateNo?: string
  calibrationOrg?: string
  calibratedAtIso?: string
  validUntilIso: string
  grade?: string
}>

export type InstrumentCertificateStatus = 'valid' | 'expiring-soon' | 'urgent' | 'expired'

export type EvaluatedInstrumentCertificate = Readonly<{
  certificate: InstrumentCertificateEntry
  daysRemaining: number
  status: InstrumentCertificateStatus
  blocking: boolean
  messageZh: string
}>

export type InstrumentCertificateLedgerReport = Readonly<{
  referenceDateIso: string
  items: EvaluatedInstrumentCertificate[]
  hasBlockingExpired: boolean
  expiredInstrumentIds: string[]
  urgentInstrumentIds: string[]
  expiringSoonInstrumentIds: string[]
  counts: Readonly<{
    total: number
    valid: number
    expiringSoon: number
    urgent: number
    expired: number
  }>
  summaryZh: string
}>

function parseCalendarDayUtcMs(iso: string): number {
  const trimmed = iso.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed)
  if (match) {
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  }
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed)) {
    throw new Error(`无效日期格式: ${iso}`)
  }
  const d = new Date(parsed)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * Evaluate instrument calibration certificate validity ledger:
 * - expired (< 0 days): blocking!
 * - urgent (0..7 days): immediate renewal required
 * - expiring-soon (8..30 days): schedule calibration renewal
 * - valid (> 30 days)
 */
export function evaluateInstrumentCertificates(
  certificates: readonly InstrumentCertificateEntry[],
  referenceDateIso: string = new Date().toISOString().slice(0, 10)
): InstrumentCertificateLedgerReport {
  const refDayMs = parseCalendarDayUtcMs(referenceDateIso)
  const items: EvaluatedInstrumentCertificate[] = []
  const expiredInstrumentIds: string[] = []
  const urgentInstrumentIds: string[] = []
  const expiringSoonInstrumentIds: string[] = []
  let validCount = 0

  for (const cert of certificates) {
    const validUntilMs = parseCalendarDayUtcMs(cert.validUntilIso)
    const daysRemaining = Math.floor((validUntilMs - refDayMs) / 86_400_000)

    let status: InstrumentCertificateStatus
    let blocking = false
    let messageZh: string

    if (daysRemaining < 0) {
      status = 'expired'
      blocking = true
      expiredInstrumentIds.push(cert.instrumentId)
      messageZh = `检定证书已过期 ${Math.abs(daysRemaining)} 天（有效期至 ${cert.validUntilIso.slice(0, 10)}），严禁用于监测外业及成果出具！`
    } else if (daysRemaining <= 7) {
      status = 'urgent'
      urgentInstrumentIds.push(cert.instrumentId)
      messageZh =
        daysRemaining === 0
          ? `检定证书今日到期（${cert.validUntilIso.slice(0, 10)}），请立即安排送检换证！`
          : `检定证书仅剩 ${daysRemaining} 天到期（${cert.validUntilIso.slice(0, 10)}），请紧急安排送检！`
    } else if (daysRemaining <= 30) {
      status = 'expiring-soon'
      expiringSoonInstrumentIds.push(cert.instrumentId)
      messageZh = `检定证书将在 ${daysRemaining} 天后到期（${cert.validUntilIso.slice(0, 10)}），建议提前预约计量检定。`
    } else {
      status = 'valid'
      validCount += 1
      messageZh = `证书有效，剩余 ${daysRemaining} 天（至 ${cert.validUntilIso.slice(0, 10)}）。`
    }

    items.push({
      certificate: cert,
      daysRemaining,
      status,
      blocking,
      messageZh
    })
  }

  const hasBlockingExpired = expiredInstrumentIds.length > 0
  const counts = {
    total: items.length,
    valid: validCount,
    expiringSoon: expiringSoonInstrumentIds.length,
    urgent: urgentInstrumentIds.length,
    expired: expiredInstrumentIds.length
  }

  const summaryZh = hasBlockingExpired
    ? `共核查 ${counts.total} 台仪器：${counts.expired} 台证书已过期（阻断外业），${counts.urgent} 台 7 天内紧急到期，${counts.expiringSoon} 台 30 天内即将到期。`
    : counts.urgent > 0
      ? `共核查 ${counts.total} 台仪器：无过期阻断，但有 ${counts.urgent} 台在 7 天内到期，请立即安排送检。`
      : counts.expiringSoon > 0
        ? `共核查 ${counts.total} 台仪器：全部在有效期内，其中 ${counts.expiringSoon} 台将在 30 天内到期。`
        : `共核查 ${counts.total} 台仪器，检定证书全部有效。`

  return {
    referenceDateIso,
    items,
    hasBlockingExpired,
    expiredInstrumentIds,
    urgentInstrumentIds,
    expiringSoonInstrumentIds,
    counts,
    summaryZh
  }
}

// ==================== 2. Single-Station Rapid Field QC ====================

export type FieldQcVerdict = 'PASS' | 'WARN' | 'REMEASURE'

export type RapidTpsStationInput = Readonly<{
  kind: 'tps'
  stationId: string
  roundNumber?: number
  grade?: CpiiiTolerancePresetId | PlaneGradePresetId
  twoCSpreadArcsec?: number
  verticalIndexSpreadArcsec?: number
  halfRoundZeroClosureArcsec?: number
  directionSpreadArcsec?: number
  faceDistanceDiffMm?: number
  distanceSpreadMm?: number
}>

export type RapidLevelingStationInput = Readonly<{
  kind: 'leveling'
  stationIndex?: number
  backsightId?: string
  foresightId?: string
  grade?: HeightGradePresetId
  backsightDistM?: number
  foresightDistM?: number
  cumulativeImbalanceM?: number
  backsightReadingDiffMm?: number
  foresightReadingDiffMm?: number
  heightDiffDiscrepancyMm?: number
}>

export type RapidFieldStationCheckInput = Readonly<{
  /** Raw single-station or single-section .gsi / .m5 / .dat / .suc text. */
  rawText?: string
  fileName?: string
  planePreset?: PlaneGradePresetId
  heightPreset?: HeightGradePresetId
  tpsPreset?: CpiiiTolerancePresetId
  /** Structured station metrics alternative to raw fieldbook text. */
  station?: RapidTpsStationInput | RapidLevelingStationInput
}>

export type RapidFieldStationCheckMetric = Readonly<{
  id: string
  labelZh: string
  measured: number | string
  limit: number | string
  unit: string
  status: 'PASS' | 'WARN' | 'FAIL'
}>

export type RapidFieldStationQcResult = Readonly<{
  verdict: FieldQcVerdict
  sourceKind: 'tps' | 'leveling' | 'unknown'
  detectedFormat: string
  stationLabel: string
  stationCount: number
  checks: RapidFieldStationCheckMetric[]
  failedChecks: string[]
  warningChecks: string[]
  operatorInstructionZh: string
  tpsStationChecks?: CpiiiStationCheckResult[]
  levelingSummary?: LevelingFileQcSummary
}>

function evaluateTpsToleranceSpec(grade?: CpiiiTolerancePresetId | PlaneGradePresetId): {
  maxTwoC: number
  maxIndex: number
  maxZeroClosure: number
  maxDirSpread: number
  maxFaceDistDiff: number
  maxDistSpread: number
} {
  if (grade && grade in CPIII_TOLERANCE_PRESETS) {
    const spec = CPIII_TOLERANCE_PRESETS[grade as CpiiiTolerancePresetId]
    return {
      maxTwoC: spec.maxTwoCSpreadArcSec,
      maxIndex: spec.maxIndexSpreadArcSec,
      maxZeroClosure: spec.maxHalfRoundZeroClosureArcSec,
      maxDirSpread: spec.maxDirectionSpreadArcSec,
      maxFaceDistDiff: spec.maxFaceDistanceDiffMm,
      maxDistSpread: spec.maxDistanceSpreadMm
    }
  }
  if (grade && grade in PLANE_GRADE_STANDARDS) {
    const std = PLANE_GRADE_STANDARDS[grade as PlaneGradePresetId]
    return {
      maxTwoC: std.twoCSpreadArcSec,
      maxIndex: std.indexSpreadArcSec,
      maxZeroClosure: std.halfRoundZeroClosureArcSec,
      maxDirSpread: std.interRoundDirectionSpreadArcSec,
      maxFaceDistDiff: std.interRoundDistanceSpreadMm,
      maxDistSpread: std.interRoundDistanceSpreadMm
    }
  }
  const spec = CPIII_TOLERANCE_PRESETS['metro-precision']
  return {
    maxTwoC: spec.maxTwoCSpreadArcSec,
    maxIndex: spec.maxIndexSpreadArcSec,
    maxZeroClosure: spec.maxHalfRoundZeroClosureArcSec,
    maxDirSpread: spec.maxDirectionSpreadArcSec,
    maxFaceDistDiff: spec.maxFaceDistanceDiffMm,
    maxDistSpread: spec.maxDistanceSpreadMm
  }
}

function classifyMetric(measured: number, limit: number): 'PASS' | 'WARN' | 'FAIL' {
  if (measured > limit) return 'FAIL'
  if (limit > 0 && measured >= limit * 0.8) return 'WARN'
  return 'PASS'
}

function summarizeTpsStationChecks(
  stationChecks: readonly CpiiiStationCheckResult[],
  detectedFormat: string
): RapidFieldStationQcResult {
  const checks: RapidFieldStationCheckMetric[] = []
  const failedChecks: string[] = []
  const warningChecks: string[] = []
  const instructions: string[] = []

  for (const st of stationChecks) {
    const spec = CPIII_TOLERANCE_PRESETS[st.tolerancePreset]
    for (const r of st.rounds) {
      const twoCStatus = classifyMetric(r.twoCSpreadArcSec, spec.maxTwoCSpreadArcSec)
      checks.push({
        id: `${st.stationId}:r${r.roundNumber}:2c`,
        labelZh: `${st.stationId} 第 ${r.roundNumber} 测回 2C 互差`,
        measured: roundTo(r.twoCSpreadArcSec, 2),
        limit: spec.maxTwoCSpreadArcSec,
        unit: '″',
        status: twoCStatus
      })
      if (twoCStatus === 'FAIL') {
        const msg = `${st.stationId} 第 ${r.roundNumber} 测回 2C 互差 ${r.twoCSpreadArcSec.toFixed(1)}″ 超限（限差 ${spec.maxTwoCSpreadArcSec}″）`
        failedChecks.push(msg)
        instructions.push(`${msg}，请保持仪架不动，立即补测第 ${r.roundNumber} 测回！`)
      } else if (twoCStatus === 'WARN') {
        warningChecks.push(`${st.stationId} 第 ${r.roundNumber} 测回 2C 互差 ${r.twoCSpreadArcSec.toFixed(1)}″ 接近限差`)
      }

      const idxStatus = classifyMetric(r.indexSpreadArcSec, spec.maxIndexSpreadArcSec)
      checks.push({
        id: `${st.stationId}:r${r.roundNumber}:index`,
        labelZh: `${st.stationId} 第 ${r.roundNumber} 测回指标差互差`,
        measured: roundTo(r.indexSpreadArcSec, 2),
        limit: spec.maxIndexSpreadArcSec,
        unit: '″',
        status: idxStatus
      })
      if (idxStatus === 'FAIL') {
        const msg = `${st.stationId} 第 ${r.roundNumber} 测回指标差互差 ${r.indexSpreadArcSec.toFixed(1)}″ 超限（限差 ${spec.maxIndexSpreadArcSec}″）`
        failedChecks.push(msg)
        instructions.push(`${msg}，请复核整平气泡并补测第 ${r.roundNumber} 测回！`)
      } else if (idxStatus === 'WARN') {
        warningChecks.push(`${st.stationId} 第 ${r.roundNumber} 测回指标差互差接近限差`)
      }

      const maxZero = Math.max(
        Math.abs(r.faceIZeroClosureArcSec ?? 0),
        Math.abs(r.faceIIZeroClosureArcSec ?? 0)
      )
      if (r.faceIZeroClosureArcSec !== null || r.faceIIZeroClosureArcSec !== null) {
        const zeroStatus = classifyMetric(maxZero, spec.maxHalfRoundZeroClosureArcSec)
        checks.push({
          id: `${st.stationId}:r${r.roundNumber}:zero`,
          labelZh: `${st.stationId} 第 ${r.roundNumber} 测回半测回归零差`,
          measured: roundTo(maxZero, 2),
          limit: spec.maxHalfRoundZeroClosureArcSec,
          unit: '″',
          status: zeroStatus
        })
        if (zeroStatus === 'FAIL') {
          const msg = `${st.stationId} 第 ${r.roundNumber} 测回半测回归零差 ${maxZero.toFixed(1)}″ 超限（限差 ${spec.maxHalfRoundZeroClosureArcSec}″）`
          failedChecks.push(msg)
          instructions.push(`${msg}，请检查脚架稳定性并立即重测第 ${r.roundNumber} 测回！`)
        }
      }

      if (r.maxFaceDistanceDiffMm > 0) {
        const distStatus = classifyMetric(r.maxFaceDistanceDiffMm, spec.maxFaceDistanceDiffMm)
        checks.push({
          id: `${st.stationId}:r${r.roundNumber}:dist`,
          labelZh: `${st.stationId} 第 ${r.roundNumber} 测回盘左盘右距差`,
          measured: roundTo(r.maxFaceDistanceDiffMm, 2),
          limit: spec.maxFaceDistanceDiffMm,
          unit: 'mm',
          status: distStatus
        })
        if (distStatus === 'FAIL') {
          const msg = `${st.stationId} 第 ${r.roundNumber} 测回盘左盘右距差 ${r.maxFaceDistanceDiffMm.toFixed(2)} mm 超限（限差 ${spec.maxFaceDistanceDiffMm} mm）`
          failedChecks.push(msg)
          instructions.push(`${msg}，请检查目标棱镜照准与棱镜常数设置后补测！`)
        }
      }
    }

    if (st.observedRounds >= 2) {
      const dirStatus = classifyMetric(st.maxDirectionSpreadArcSec, spec.maxDirectionSpreadArcSec)
      checks.push({
        id: `${st.stationId}:inter-round-dir`,
        labelZh: `${st.stationId} 测回间同方向值互差`,
        measured: roundTo(st.maxDirectionSpreadArcSec, 2),
        limit: spec.maxDirectionSpreadArcSec,
        unit: '″',
        status: dirStatus
      })
      if (dirStatus === 'FAIL') {
        const msg = `${st.stationId} 测回间同方向值互差 ${st.maxDirectionSpreadArcSec.toFixed(1)}″ 超限（限差 ${spec.maxDirectionSpreadArcSec}″）`
        failedChecks.push(msg)
        instructions.push(`${msg}，请保持仪架不动，立即补测超限方向！`)
      } else if (dirStatus === 'WARN') {
        warningChecks.push(`${st.stationId} 测回间同方向值互差接近限差`)
      }

      if (st.maxDistanceSpreadMm > 0) {
        const dSpreadStatus = classifyMetric(st.maxDistanceSpreadMm, spec.maxDistanceSpreadMm)
        checks.push({
          id: `${st.stationId}:inter-round-dist`,
          labelZh: `${st.stationId} 测回间距离互差`,
          measured: roundTo(st.maxDistanceSpreadMm, 2),
          limit: spec.maxDistanceSpreadMm,
          unit: 'mm',
          status: dSpreadStatus
        })
        if (dSpreadStatus === 'FAIL') {
          const msg = `${st.stationId} 测回间距离互差 ${st.maxDistanceSpreadMm.toFixed(2)} mm 超限（限差 ${spec.maxDistanceSpreadMm} mm）`
          failedChecks.push(msg)
          instructions.push(`${msg}，请核查气象改正及目标照准后补测距离！`)
        }
      }
    }

    for (const ex of st.exceededChecks) {
      if (!failedChecks.some((f) => f.includes(ex))) {
        failedChecks.push(`${st.stationId}: ${ex}`)
      }
    }
  }

  const stationLabel = stationChecks.map((s) => s.stationId).join(', ') || '单测站'
  const verdict: FieldQcVerdict =
    failedChecks.length > 0 ? 'REMEASURE' : warningChecks.length > 0 ? 'WARN' : 'PASS'
  const operatorInstructionZh =
    verdict === 'REMEASURE'
      ? instructions[0] ?? `${stationLabel} 存在 ${failedChecks.length} 项限差超限（${failedChecks[0]}），请保持仪架不动立即补测！`
      : verdict === 'WARN'
        ? `${stationLabel} 全部检验通过，但有指标接近限差 80%（${warningChecks[0]}），建议复查整平与照准后再迁站。`
        : `${stationLabel} 共 ${stationChecks.length} 个测站检验全部合格，可正常迁站继续观测。`

  return {
    verdict,
    sourceKind: 'tps',
    detectedFormat,
    stationLabel,
    stationCount: stationChecks.length,
    checks,
    failedChecks,
    warningChecks,
    operatorInstructionZh,
    tpsStationChecks: [...stationChecks]
  }
}

function summarizeLevelingQc(
  qc: LevelingFileQcSummary,
  gradePreset: HeightGradePresetId,
  detectedFormat: string
): RapidFieldStationQcResult {
  const std = HEIGHT_GRADE_STANDARDS[gradePreset]
  const checks: RapidFieldStationCheckMetric[] = []
  const failedChecks: string[] = []
  const warningChecks: string[] = []
  const instructions: string[] = []

  for (const st of qc.stations) {
    const label = `第 ${st.stationIndex} 测站 (${st.backsightId}→${st.foresightId})`
    const maxSight = Math.max(st.backsightDistM, st.foresightDistM)
    const sightStatus = classifyMetric(maxSight, std.maxSightLengthM)
    checks.push({
      id: `lvl:st${st.stationIndex}:sight`,
      labelZh: `${label} 最大视线长度`,
      measured: roundTo(maxSight, 2),
      limit: std.maxSightLengthM,
      unit: 'm',
      status: sightStatus
    })
    if (sightStatus === 'FAIL') {
      const msg = `${label} 视线长 ${maxSight.toFixed(2)} m 超限（限差 ${std.maxSightLengthM} m）`
      failedChecks.push(msg)
      instructions.push(`${msg}，请缩短测站间距后重测本站！`)
    } else if (sightStatus === 'WARN') {
      warningChecks.push(`${label} 视线长 ${maxSight.toFixed(2)} m 接近限差`)
    }

    const absImb = Math.abs(st.sightImbalanceM)
    const imbStatus = classifyMetric(absImb, std.maxSightImbalanceM)
    checks.push({
      id: `lvl:st${st.stationIndex}:imb`,
      labelZh: `${label} 前后视距差`,
      measured: roundTo(absImb, 2),
      limit: std.maxSightImbalanceM,
      unit: 'm',
      status: imbStatus
    })
    if (imbStatus === 'FAIL') {
      const msg = `${label} 前后视距差 ${absImb.toFixed(2)} m 超限（限差 ${std.maxSightImbalanceM} m）`
      failedChecks.push(msg)
      instructions.push(`${msg}，请微调测站位置平衡前后视距后重测本站！`)
    } else if (imbStatus === 'WARN') {
      warningChecks.push(`${label} 前后视距差接近限差`)
    }

    const absCumImb = Math.abs(st.cumulativeImbalanceM)
    const cumStatus = classifyMetric(absCumImb, std.maxCumulativeImbalanceM)
    checks.push({
      id: `lvl:st${st.stationIndex}:cum-imb`,
      labelZh: `${label} 累积视距差`,
      measured: roundTo(absCumImb, 2),
      limit: std.maxCumulativeImbalanceM,
      unit: 'm',
      status: cumStatus
    })
    if (cumStatus === 'FAIL') {
      const msg = `${label} 累积视距差 ${absCumImb.toFixed(2)} m 超限（限差 ${std.maxCumulativeImbalanceM} m）`
      failedChecks.push(msg)
      instructions.push(`${msg}，请在本站及下站反向补偿视距差并复测！`)
    }

    if (st.heightDiffDiscrepancyMm !== undefined) {
      const absDh = Math.abs(st.heightDiffDiscrepancyMm)
      const dhStatus = classifyMetric(absDh, std.maxStationHeightDiffDiscrepancyMm)
      checks.push({
        id: `lvl:st${st.stationIndex}:dh-diff`,
        labelZh: `${label} 基辅/两次高差之差`,
        measured: roundTo(absDh, 2),
        limit: std.maxStationHeightDiffDiscrepancyMm,
        unit: 'mm',
        status: dhStatus
      })
      if (dhStatus === 'FAIL') {
        const msg = `${label} 两次观测高差之差 ${absDh.toFixed(2)} mm 超限（限差 ${std.maxStationHeightDiffDiscrepancyMm} mm）`
        failedChecks.push(msg)
        instructions.push(`${msg}，请保持尺垫不动立即重测本站！`)
      } else if (dhStatus === 'WARN') {
        warningChecks.push(`${label} 两次高差之差接近限差`)
      }
    }

    for (const ex of st.exceededChecks) {
      if (!failedChecks.some((f) => f.includes(ex))) {
        failedChecks.push(`${label} ${ex}`)
      }
    }
  }

  const verdict: FieldQcVerdict =
    qc.stationCount === 0
      ? 'REMEASURE'
      : failedChecks.length > 0 || !qc.passed
        ? 'REMEASURE'
        : warningChecks.length > 0
          ? 'WARN'
          : 'PASS'

  const stationLabel =
    qc.stations.length === 1
      ? `第 ${qc.stations[0]!.stationIndex} 测站 (${qc.stations[0]!.backsightId}→${qc.stations[0]!.foresightId})`
      : `${qc.fileName} (${qc.stationCount} 站)`

  const operatorInstructionZh =
    qc.stationCount === 0
      ? '未从上传文本中识别到有效水准测站观测记录，请核对手簿导出格式（Trimble M5 / Leica GSI）后重新上传！'
      : verdict === 'REMEASURE'
        ? instructions[0] ?? `${stationLabel} 存在 ${failedChecks.length} 项超限（${failedChecks[0]}），请保持前后尺垫不动立即重测！`
        : verdict === 'WARN'
          ? `${stationLabel} 测站全部合格，但存在接近限差指标（${warningChecks[0]}），下站注意控制视距平衡。`
          : `${stationLabel} 共 ${qc.stationCount} 站水准限差全部合格，总测段长 ${qc.totalRouteLengthKm.toFixed(3)} km，可继续迁站推进。`

  return {
    verdict,
    sourceKind: 'leveling',
    detectedFormat,
    stationLabel,
    stationCount: qc.stationCount,
    checks,
    failedChecks,
    warningChecks,
    operatorInstructionZh,
    levelingSummary: qc
  }
}

/**
 * Run instant deterministic QC on either a raw single-station / single-section
 * surveying fieldbook snippet (.gsi / .m5 / .dat / .suc) or structured station readings.
 */
export function runRapidFieldStationCheck(
  input: RapidFieldStationCheckInput
): RapidFieldStationQcResult {
  const planePreset: PlaneGradePresetId = input.planePreset ?? 'metro-precision'
  const heightPreset: HeightGradePresetId = input.heightPreset ?? 'leveling-grade-2'
  const tpsPreset: CpiiiTolerancePresetId =
    input.tpsPreset ??
    (planePreset === 'cpiii-05sec'
      ? 'cpiii-05sec'
      : planePreset === 'cpiii-1sec'
        ? 'cpiii-1sec'
        : 'metro-precision')

  if (input.station) {
    if (input.station.kind === 'tps') {
      const st = input.station
      const lim = evaluateTpsToleranceSpec(st.grade ?? tpsPreset)
      const checks: RapidFieldStationCheckMetric[] = []
      const failedChecks: string[] = []
      const warningChecks: string[] = []
      const roundTag = st.roundNumber !== undefined ? `第 ${st.roundNumber} 测回` : '当前测回'
      const prefix = `${st.stationId} 测站`

      const pushCheck = (
        id: string,
        labelZh: string,
        val: number | undefined,
        limit: number,
        unit: string,
        failAction: string
      ): void => {
        if (val === undefined) return
        assertFiniteNumber(val, id)
        const absVal = roundTo(Math.abs(val), 2)
        const status = classifyMetric(absVal, limit)
        checks.push({ id, labelZh, measured: absVal, limit, unit, status })
        if (status === 'FAIL') {
          failedChecks.push(`${prefix} ${labelZh} ${absVal}${unit} 超限（限差 ${limit}${unit}）`)
          if (instructions.length === 0) {
            instructions.push(failAction)
          }
        } else if (status === 'WARN') {
          warningChecks.push(`${prefix} ${labelZh} ${absVal}${unit} 接近限差 ${limit}${unit}`)
        }
      }

      const instructions: string[] = []
      pushCheck(
        'two-c',
        '2C 互差',
        st.twoCSpreadArcsec,
        lim.maxTwoC,
        '″',
        `${prefix} 2C 互差 ${Math.abs(st.twoCSpreadArcsec ?? 0).toFixed(1)}″ 超限（限差 ${lim.maxTwoC}″），请保持仪架不动，立即补测${roundTag}！`
      )
      pushCheck(
        'vertical-index',
        '竖盘指标差互差',
        st.verticalIndexSpreadArcsec,
        lim.maxIndex,
        '″',
        `${prefix} 竖盘指标差互差 ${Math.abs(st.verticalIndexSpreadArcsec ?? 0).toFixed(1)}″ 超限（限差 ${lim.maxIndex}″），请复查仪器整平后立即补测${roundTag}！`
      )
      pushCheck(
        'zero-closure',
        '半测回归零差',
        st.halfRoundZeroClosureArcsec,
        lim.maxZeroClosure,
        '″',
        `${prefix} 半测回归零差 ${Math.abs(st.halfRoundZeroClosureArcsec ?? 0).toFixed(1)}″ 超限（限差 ${lim.maxZeroClosure}″），请检查三脚架稳固性并重测${roundTag}！`
      )
      pushCheck(
        'direction-spread',
        '各测回同方向值互差',
        st.directionSpreadArcsec,
        lim.maxDirSpread,
        '″',
        `${prefix} 同方向值各测回互差 ${Math.abs(st.directionSpreadArcsec ?? 0).toFixed(1)}″ 超限（限差 ${lim.maxDirSpread}″），请保持仪架不动补测超限方向！`
      )
      pushCheck(
        'face-distance-diff',
        '盘左盘右距差',
        st.faceDistanceDiffMm,
        lim.maxFaceDistDiff,
        'mm',
        `${prefix} 盘左盘右距差 ${Math.abs(st.faceDistanceDiffMm ?? 0).toFixed(2)} mm 超限（限差 ${lim.maxFaceDistDiff} mm），请核对目标棱镜并重测！`
      )
      pushCheck(
        'distance-spread',
        '测回间距离互差',
        st.distanceSpreadMm,
        lim.maxDistSpread,
        'mm',
        `${prefix} 测回间距离互差 ${Math.abs(st.distanceSpreadMm ?? 0).toFixed(2)} mm 超限（限差 ${lim.maxDistSpread} mm），请补测距离！`
      )

      const verdict: FieldQcVerdict =
        failedChecks.length > 0 ? 'REMEASURE' : warningChecks.length > 0 ? 'WARN' : 'PASS'
      const operatorInstructionZh =
        verdict === 'REMEASURE'
          ? instructions[0]!
          : verdict === 'WARN'
            ? `${prefix} 检验合格，但 ${warningChecks[0]}，建议复核照准后再迁站。`
            : `${prefix} 全站仪测站各项限差合格，可迁站继续观测。`

      return {
        verdict,
        sourceKind: 'tps',
        detectedFormat: '结构化全站仪单站读数',
        stationLabel: st.stationId,
        stationCount: 1,
        checks,
        failedChecks,
        warningChecks,
        operatorInstructionZh
      }
    }

    // Structured leveling station
    const st = input.station
    const preset = st.grade ?? heightPreset
    const std = HEIGHT_GRADE_STANDARDS[preset]
    const bsDist = st.backsightDistM ?? 0
    const fsDist = st.foresightDistM ?? 0
    const imbalance = roundTo(bsDist - fsDist, 3)
    const cumImb = st.cumulativeImbalanceM ?? imbalance
    const stationIdx = st.stationIndex ?? 1
    const bsId = st.backsightId ?? 'BS'
    const fsId = st.foresightId ?? 'FS'

    const exceededChecks: string[] = []
    if (Math.max(bsDist, fsDist) > std.maxSightLengthM) {
      exceededChecks.push(`视线超长 (${Math.max(bsDist, fsDist).toFixed(2)}m > ${std.maxSightLengthM}m)`)
    }
    if (Math.abs(imbalance) > std.maxSightImbalanceM) {
      exceededChecks.push(`前后视距差超限 (${Math.abs(imbalance).toFixed(2)}m > ${std.maxSightImbalanceM}m)`)
    }
    if (Math.abs(cumImb) > std.maxCumulativeImbalanceM) {
      exceededChecks.push(`累积视距差超限 (${Math.abs(cumImb).toFixed(2)}m > ${std.maxCumulativeImbalanceM}m)`)
    }
    if (
      st.heightDiffDiscrepancyMm !== undefined &&
      Math.abs(st.heightDiffDiscrepancyMm) > std.maxStationHeightDiffDiscrepancyMm
    ) {
      exceededChecks.push(
        `两次高差之差超限 (${Math.abs(st.heightDiffDiscrepancyMm).toFixed(2)}mm > ${std.maxStationHeightDiffDiscrepancyMm}mm)`
      )
    }

    const stationObj: DigitalLevelStationCheck = {
      stationIndex: stationIdx,
      backsightId: bsId,
      foresightId: fsId,
      mode: st.heightDiffDiscrepancyMm !== undefined ? 'aBFFB' : 'BF',
      backsightDistM: bsDist,
      foresightDistM: fsDist,
      sightImbalanceM: imbalance,
      cumulativeImbalanceM: cumImb,
      ...(st.backsightReadingDiffMm !== undefined ? { backsightReadingDiffMm: st.backsightReadingDiffMm } : {}),
      ...(st.foresightReadingDiffMm !== undefined ? { foresightReadingDiffMm: st.foresightReadingDiffMm } : {}),
      ...(st.heightDiffDiscrepancyMm !== undefined ? { heightDiffDiscrepancyMm: st.heightDiffDiscrepancyMm } : {}),
      meanDeltaHeightM: 0,
      passed: exceededChecks.length === 0,
      exceededChecks
    }

    const summary: LevelingFileQcSummary = {
      fileName: 'manual-leveling-station',
      instrumentType: '电子/光学水准仪',
      stationCount: 1,
      passedStationCount: stationObj.passed ? 1 : 0,
      totalRouteLengthKm: roundTo((bsDist + fsDist) / 1000, 4),
      maxSightLengthM: Math.max(bsDist, fsDist),
      maxSightImbalanceM: Math.abs(imbalance),
      maxCumulativeImbalanceM: Math.abs(cumImb),
      maxHeightDiffDiscrepancyMm: Math.abs(st.heightDiffDiscrepancyMm ?? 0),
      passed: stationObj.passed,
      stations: [stationObj]
    }
    return summarizeLevelingQc(summary, preset, '结构化水准单站读数')
  }

  const rawText = (input.rawText ?? '').trim()
  const fileName = input.fileName?.trim() || 'field-station.txt'
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''

  if (!rawText) {
    return {
      verdict: 'REMEASURE',
      sourceKind: 'unknown',
      detectedFormat: '空内容',
      stationLabel: fileName,
      stationCount: 0,
      checks: [],
      failedChecks: ['未输入手簿原文或测站读数'],
      warningChecks: [],
      operatorInstructionZh: '请粘贴单站 .gsi / .m5 / .dat / .suc 手簿片段或填写结构化读数后再执行外业快检。'
    }
  }

  // 1. Leica / TPS Multi-Round .suc
  if (ext === 'suc' || isCpiiiMultiRoundSuc(rawText)) {
    if (isCpiiiMultiRoundSuc(rawText)) {
      const stCheck = parseCpiiiSucStation(fileName, rawText, tpsPreset)
      return summarizeTpsStationChecks([stCheck], '全站仪多测回手簿 (.suc)')
    }
  }

  // 2. Trimble DiNi03 (.m5 / .dat)
  if (ext === 'm5' || isTrimbleDiniText(rawText)) {
    const parsed = parseUniversalTrimbleDini(fileName, rawText, heightPreset)
    return summarizeLevelingQc(parsed.qc, heightPreset, 'Trimble DiNi03 电子水准手簿 (.m5/.dat)')
  }

  // 3. Leica GSI-8 / GSI-16 (.gsi)
  if (ext === 'gsi' || isLeicaGsiText(rawText)) {
    const parsed = parseUniversalLeicaGsi(fileName, rawText, planePreset, heightPreset)
    if (parsed.kind === 'leveling' && parsed.levelingQc) {
      return summarizeLevelingQc(parsed.levelingQc, heightPreset, 'Leica DNA03/LS15 数字水准手簿 (.gsi)')
    }
    if (parsed.tpsStationChecks.length > 0) {
      return summarizeTpsStationChecks(parsed.tpsStationChecks, 'Leica 全站仪手簿 (.gsi)')
    }
    return {
      verdict: parsed.planeObservations.length > 0 || parsed.heightObservations.length > 0 ? 'PASS' : 'REMEASURE',
      sourceKind: parsed.kind,
      detectedFormat: parsed.kind === 'leveling' ? 'Leica 数字水准 (.gsi)' : 'Leica 全站仪 (.gsi)',
      stationLabel: fileName,
      stationCount: Math.max(1, parsed.tpsStationChecks.length),
      checks: [],
      failedChecks:
        parsed.planeObservations.length === 0 && parsed.heightObservations.length === 0
          ? ['GSI 片段未解析出完整测站观测量']
          : [],
      warningChecks: [],
      operatorInstructionZh:
        parsed.planeObservations.length > 0 || parsed.heightObservations.length > 0
          ? `已成功解析 ${parsed.planeObservations.length} 条平面观测、${parsed.heightObservations.length} 条高程观测，未发现限差超限。`
          : '未能从 GSI 文本解析出有效观测量，请核对仪器 GSI-8/16 输出字段。'
    }
  }

  return {
    verdict: 'REMEASURE',
    sourceKind: 'unknown',
    detectedFormat: '未识别格式',
    stationLabel: fileName,
    stationCount: 0,
    checks: [],
    failedChecks: ['无法识别手簿格式，支持 Leica .gsi、Trimble DiNi .m5/.dat 及全站仪 .suc 多测回手簿'],
    warningChecks: [],
    operatorInstructionZh: '暂未识别该手簿格式，请确认文件为 Leica .gsi、Trimble .m5/.dat 或全站仪 .suc 格式后重新上传。'
  }
}

// ==================== 3. Point Burial, Initial-Value Repeatability & Alias Continuity ====================

export type InitialValueRepeatabilityInput = Readonly<{
  pointId: string
  /** Independent initial-value round measurements (mm). Standard requires >= 3 rounds. */
  measurementsMm: readonly number[]
  /** Maximum allowable range (max - min) in mm. Defaults to 1.0 mm. */
  maxRangeMm?: number
  /** Minimum independent rounds required. Defaults to 3. */
  minRounds?: number
}>

export type InitialValueRepeatabilityResult = Readonly<{
  pointId: string
  roundCount: number
  minRounds: number
  measurementsMm: number[]
  minMm: number
  maxMm: number
  rangeMm: number
  maxRangeMm: number
  meanInitialValueMm: number
  stdDevMm: number
  outlierIndices: number[]
  outlierValuesMm: number[]
  trimmedMeanMm?: number
  passed: boolean
  status: 'PASS' | 'FAIL'
  recommendationZh: string
}>

/**
 * Verify 3+ independent initial-value rounds satisfy max - min <= maxRangeMm (default 1.0 mm),
 * compute mean initial value, and flag outlier rounds when range exceeds tolerance.
 */
export function evaluateInitialValueRepeatability(
  input: InitialValueRepeatabilityInput
): InitialValueRepeatabilityResult {
  const maxRangeMm = input.maxRangeMm ?? 1.0
  const minRounds = input.minRounds ?? 3
  assertFiniteNumber(maxRangeMm, 'maxRangeMm')
  if (maxRangeMm <= 0) throw new Error('maxRangeMm 必须大于 0')

  const vals = input.measurementsMm.map((v, i) => {
    assertFiniteNumber(v, `measurementsMm[${i}]`)
    return v
  })

  if (vals.length === 0) {
    throw new Error('measurementsMm 不能为空')
  }

  const minMm = Math.min(...vals)
  const maxMm = Math.max(...vals)
  const rangeMm = roundTo(maxMm - minMm, 4)
  const meanRaw = vals.reduce((acc, v) => acc + v, 0) / vals.length
  const meanInitialValueMm = roundTo(meanRaw, 3)
  const variance =
    vals.length > 1
      ? vals.reduce((acc, v) => acc + (v - meanRaw) ** 2, 0) / (vals.length - 1)
      : 0
  const stdDevMm = roundTo(Math.sqrt(variance), 4)

  const sorted = [...vals].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2

  const outlierIndices: number[] = []
  const outlierValuesMm: number[] = []
  let trimmedMeanMm: number | undefined

  if (rangeMm > maxRangeMm && vals.length >= 2) {
    // Flag any reading diverging from median by > maxRangeMm/2; if symmetric, flag farthest from median.
    const halfLimit = maxRangeMm / 2
    vals.forEach((v, idx) => {
      if (Math.abs(v - median) > halfLimit) {
        outlierIndices.push(idx)
        outlierValuesMm.push(v)
      }
    })
    if (outlierIndices.length === 0) {
      let worstIdx = 0
      let worstDev = -1
      vals.forEach((v, idx) => {
        const dev = Math.abs(v - median)
        if (dev > worstDev) {
          worstDev = dev
          worstIdx = idx
        }
      })
      outlierIndices.push(worstIdx)
      outlierValuesMm.push(vals[worstIdx]!)
    }
    const kept = vals.filter((_, idx) => !outlierIndices.includes(idx))
    if (kept.length > 0) {
      trimmedMeanMm = roundTo(kept.reduce((a, b) => a + b, 0) / kept.length, 3)
    }
  }

  const enoughRounds = vals.length >= minRounds
  const rangePassed = rangeMm <= maxRangeMm
  const passed = enoughRounds && rangePassed

  let recommendationZh: string
  if (!enoughRounds) {
    recommendationZh = `测点 ${input.pointId} 当前仅采集 ${vals.length} 次初值（规范要求至少 ${minRounds} 次独立采集），请补采至 ${minRounds} 次后再定初值！`
  } else if (!rangePassed) {
    const badRounds = outlierIndices.map((i) => `第 ${i + 1} 次 (${vals[i]!.toFixed(2)} mm)`).join('、')
    recommendationZh = `测点 ${input.pointId} 初值极差 ${rangeMm.toFixed(2)} mm 超限（限差 ${maxRangeMm.toFixed(1)} mm），疑似异常读数：${badRounds}，请剔除异常后至少补测 1 次独立初值复核！`
  } else {
    recommendationZh = `测点 ${input.pointId} ${vals.length} 次独立初值极差 ${rangeMm.toFixed(2)} mm ≤ ${maxRangeMm.toFixed(1)} mm，初值均值 ${meanInitialValueMm.toFixed(3)} mm 合格，可正式锁定初始值。`
  }

  return {
    pointId: input.pointId,
    roundCount: vals.length,
    minRounds,
    measurementsMm: vals,
    minMm,
    maxMm,
    rangeMm,
    maxRangeMm,
    meanInitialValueMm,
    stdDevMm,
    outlierIndices,
    outlierValuesMm,
    ...(trimmedMeanMm !== undefined ? { trimmedMeanMm } : {}),
    passed,
    status: passed ? 'PASS' : 'FAIL',
    recommendationZh
  }
}

export type PointReplacementAliasInput = Readonly<{
  originalPointId: string
  replacementPointId: string
  /** Last verified cumulative displacement before original point was damaged (mm). */
  lastCumulativeMm: number
  /** Verified initial reading of the newly installed replacement point (mm). */
  newInitialReadingMm: number
  /** Latest reading on the replacement point (mm). */
  newCurrentReadingMm: number
  replacedAtIso?: string
  reason?: string
}>

export type PointReplacementAliasResult = Readonly<{
  originalPointId: string
  replacementPointId: string
  aliasChain: string
  lastCumulativeMm: number
  newInitialReadingMm: number
  newCurrentReadingMm: number
  postReplacementDeltaMm: number
  continuousCumulativeMm: number
  replacedAtIso?: string
  reason?: string
  continuityFormulaZh: string
  auditNoteZh: string
}>

/**
 * Preserve cumulative displacement continuity when a monitoring point is damaged and replaced:
 * cumulative = lastCumulativeMm + (newCurrentReadingMm - newInitialReadingMm)
 */
export function applyPointReplacementAlias(
  input: PointReplacementAliasInput
): PointReplacementAliasResult {
  const originalPointId = input.originalPointId.trim()
  const replacementPointId = input.replacementPointId.trim()
  if (!originalPointId || !replacementPointId) {
    throw new Error('原测点号与替代新点号均不能为空')
  }
  assertFiniteNumber(input.lastCumulativeMm, 'lastCumulativeMm')
  assertFiniteNumber(input.newInitialReadingMm, 'newInitialReadingMm')
  assertFiniteNumber(input.newCurrentReadingMm, 'newCurrentReadingMm')

  const postReplacementDeltaMm = roundTo(input.newCurrentReadingMm - input.newInitialReadingMm, 3)
  const continuousCumulativeMm = roundTo(input.lastCumulativeMm + postReplacementDeltaMm, 3)
  const aliasChain = `${originalPointId} -> ${replacementPointId}`
  const continuityFormulaZh = `${input.lastCumulativeMm.toFixed(3)} + (${input.newCurrentReadingMm.toFixed(3)} - ${input.newInitialReadingMm.toFixed(3)}) = ${continuousCumulativeMm.toFixed(3)} mm`
  const auditNoteZh = `测点 ${originalPointId} 损坏换点为 ${replacementPointId}${input.reason ? `（原因：${input.reason}）` : ''}，已按换点衔接公式保留历史累计变形 ${input.lastCumulativeMm.toFixed(3)} mm，当前连续累计变化量 ${continuousCumulativeMm.toFixed(3)} mm。`

  return {
    originalPointId,
    replacementPointId,
    aliasChain,
    lastCumulativeMm: input.lastCumulativeMm,
    newInitialReadingMm: input.newInitialReadingMm,
    newCurrentReadingMm: input.newCurrentReadingMm,
    postReplacementDeltaMm,
    continuousCumulativeMm,
    ...(input.replacedAtIso ? { replacedAtIso: input.replacedAtIso } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    continuityFormulaZh,
    auditNoteZh
  }
}

// ==================== 4. Actionable Field Re-Measurement Work Order ====================

export type WorkOrderPriority = 'P0-紧急' | 'P1-高' | 'P2-常规'

export type RemeasurementTargetItem = Readonly<{
  stationId: string
  backsightIds?: readonly string[]
  targetIds?: readonly string[]
  reasonZh: string
  failedMetric?: string
  measuredValue?: string | number
  requiredTolerance: string
  priority?: WorkOrderPriority
  recommendedActionZh?: string
}>

export type BuildRemeasurementWorkOrderInput = Readonly<{
  workOrderId?: string
  projectName?: string
  issuedAtIso?: string
  issuer?: string
  items: readonly RemeasurementTargetItem[]
  safetyChecklist?: readonly string[]
  customNotes?: string
}>

export type FieldRemeasurementWorkOrder = Readonly<{
  workOrderId: string
  projectName: string
  issuedAtIso: string
  issuer: string
  priority: WorkOrderPriority
  stations: string[]
  backsights: string[]
  targets: string[]
  reason: string
  requiredTolerance: string
  items: RemeasurementTargetItem[]
  safetyChecklist: string[]
  markdownText: string
  imCardSummary: string
}>

const DEFAULT_FIELD_SAFETY_CHECKLIST: readonly string[] = [
  '核查作业班组请销点/轨行区或保护区进场许可，穿戴反光背心及安全帽。',
  '开测前确认仪器检定证书在有效期内，完成水准仪 i 角或全站仪 2C/指标差自检。',
  '检查三脚架脚尖踩实与强制对中基座锁紧状态，严禁仪器在未确认快检通过前迁站。',
  '复测原始手簿（.gsi / .m5 / .suc）及现场标志点照片须当场回传内业复核闭环。'
]

function priorityRank(p: WorkOrderPriority): number {
  return p === 'P0-紧急' ? 0 : p === 'P1-高' ? 1 : 2
}

/**
 * Generate a standardized, actionable 《外业复测任务单》 with Markdown & IM card summary.
 */
export function buildRemeasurementWorkOrder(
  input: BuildRemeasurementWorkOrderInput
): FieldRemeasurementWorkOrder {
  if (input.items.length === 0) {
    throw new Error('复测任务单至少需要包含 1 条待复测测站/测点记录')
  }

  const issuedAtIso = input.issuedAtIso ?? new Date().toISOString()
  const compactDate = issuedAtIso.slice(0, 10).replace(/-/g, '')
  const workOrderId =
    input.workOrderId?.trim() ||
    `RWO-${compactDate}-${String(input.items.length).padStart(2, '0')}`
  const projectName = input.projectName?.trim() || '轨道交通工程监测项目'
  const issuer = input.issuer?.trim() || '内业质量复核岗（AI 辅助草稿，待签发）'

  let highestPriority: WorkOrderPriority = 'P2-常规'
  const stationsSet = new Set<string>()
  const backsightsSet = new Set<string>()
  const targetsSet = new Set<string>()
  const reasons: string[] = []
  const tolerances = new Set<string>()

  for (const item of input.items) {
    stationsSet.add(item.stationId.trim())
    for (const bs of item.backsightIds ?? []) {
      if (bs.trim()) backsightsSet.add(bs.trim())
    }
    for (const tgt of item.targetIds ?? []) {
      if (tgt.trim()) targetsSet.add(tgt.trim())
    }
    reasons.push(`${item.stationId}: ${item.reasonZh}`)
    if (item.requiredTolerance.trim()) tolerances.add(item.requiredTolerance.trim())
    const p = item.priority ?? 'P1-高'
    if (priorityRank(p) < priorityRank(highestPriority)) {
      highestPriority = p
    }
  }

  const stations = [...stationsSet]
  const backsights = [...backsightsSet]
  const targets = [...targetsSet]
  const reason = reasons.join('；')
  const requiredTolerance = [...tolerances].join('；') || '按对应规范限差执行'
  const safetyChecklist =
    input.safetyChecklist && input.safetyChecklist.length > 0
      ? [...input.safetyChecklist]
      : [...DEFAULT_FIELD_SAFETY_CHECKLIST]

  const itemLines = input.items.map((item, idx) => {
    const bs = item.backsightIds?.length ? item.backsightIds.join('、') : '—'
    const tg = item.targetIds?.length ? item.targetIds.join('、') : '—'
    const action = item.recommendedActionZh?.trim() || '保持仪架/尺垫不动，按规定测回或往返测复测并当场快检。'
    const metric =
      item.failedMetric && item.measuredValue !== undefined
        ? `${item.failedMetric}=${item.measuredValue}`
        : item.failedMetric || '限差/粗差复核'
    return `| ${idx + 1} | ${item.stationId} | ${bs} | ${tg} | ${metric} | ${item.requiredTolerance} | ${item.reasonZh} | ${action} |`
  })

  const markdownLines = [
    `# 外业复测任务单（${workOrderId}）`,
    '',
    `- **项目名称**：${projectName}`,
    `- **优先级**：${highestPriority}`,
    `- **签发时间**：${issuedAtIso}`,
    `- **编制/签发**：${issuer}`,
    `- **涉及测站**：${stations.join('、')}`,
    ...(backsights.length ? [`- **后视/基准点**：${backsights.join('、')}`] : []),
    ...(targets.length ? [`- **复测目标点**：${targets.join('、')}`] : []),
    '',
    '## 一、待复测清单与限差要求',
    '',
    '| 序号 | 测站/测段 | 后视点 | 目标点 | 异常指标 | 复测限差要求 | 复测原因 | 现场处置指引 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...itemLines,
    '',
    '## 二、外业安全与质控检查清单',
    '',
    ...safetyChecklist.map((line) => `- [ ] ${line}`),
    ...(input.customNotes?.trim() ? ['', '## 三、补充说明', '', input.customNotes.trim()] : []),
    '',
    '> 注：本任务单由 RailWise AI 确定性引擎生成，正式下发前须经项目测量工程师复核确认。'
  ]
  const markdownText = markdownLines.join('\n')

  const imCardSummary = [
    `【外业复测任务单 ${workOrderId}｜${highestPriority}】`,
    `项目：${projectName}`,
    `测站：${stations.join('、')}${targets.length ? `（目标：${targets.join('、')}）` : ''}`,
    `原因：${reason}`,
    `限差要求：${requiredTolerance}`,
    '请现场复测完成后立即回传原始手簿，执行快检闭环销项！'
  ].join('\n')

  return {
    workOrderId,
    projectName,
    issuedAtIso,
    issuer,
    priority: highestPriority,
    stations,
    backsights,
    targets,
    reason,
    requiredTolerance,
    items: [...input.items],
    safetyChecklist,
    markdownText,
    imCardSummary
  }
}

export type RemeasurementReturnVerificationResult = Readonly<{
  workOrderId: string
  closed: boolean
  status: 'CLOSED' | 'REOPENED' | 'PARTIAL'
  verifiedStations: string[]
  stillFailingStations: string[]
  missingStations: string[]
  summaryZh: string
  closedAtIso?: string
}>

/**
 * Verify returned re-measurement QC check(s) against an issued FieldRemeasurementWorkOrder.
 * Closes the work order ONLY when all requested stations pass without REMEASURE verdict.
 */
export function verifyRemeasurementReturn(
  workOrder: FieldRemeasurementWorkOrder,
  returnedChecks: RapidFieldStationQcResult | readonly RapidFieldStationQcResult[],
  verifiedAtIso: string = new Date().toISOString()
): RemeasurementReturnVerificationResult {
  const list = Array.isArray(returnedChecks) ? returnedChecks : [returnedChecks]
  const requiredStations = workOrder.stations
  const verifiedStations: string[] = []
  const stillFailingStations: string[] = []
  const missingStations: string[] = []

  const matchStationCheck = (stationId: string): RapidFieldStationQcResult | undefined => {
    const exact = list.find(
      (check) =>
        check.stationLabel === stationId ||
        check.stationLabel.split(/[,\s，]+/).includes(stationId) ||
        check.stationLabel.includes(stationId)
    )
    if (exact) return exact
    // If work order has a single station and exactly one check was returned, associate it directly.
    if (requiredStations.length === 1 && list.length === 1) return list[0]
    return undefined
  }

  for (const stationId of requiredStations) {
    const matched = matchStationCheck(stationId)
    if (!matched) {
      missingStations.push(stationId)
      continue
    }
    if (matched.verdict === 'REMEASURE' || matched.failedChecks.length > 0) {
      stillFailingStations.push(stationId)
    } else {
      verifiedStations.push(stationId)
    }
  }

  const closed = stillFailingStations.length === 0 && missingStations.length === 0 && verifiedStations.length === requiredStations.length
  const status: 'CLOSED' | 'REOPENED' | 'PARTIAL' = closed
    ? 'CLOSED'
    : stillFailingStations.length > 0
      ? 'REOPENED'
      : 'PARTIAL'

  let summaryZh: string
  if (closed) {
    summaryZh = `复测任务单 ${workOrder.workOrderId} 已核验闭环：${verifiedStations.join('、')} 全部满足限差要求，准予销项入库。`
  } else if (status === 'REOPENED') {
    summaryZh = `复测任务单 ${workOrder.workOrderId} 未通过闭环核验：${stillFailingStations.join('、')} 仍超限，任务单维持开启并需二次复测${missingStations.length ? `（另缺测：${missingStations.join('、')}）` : ''}。`
  } else {
    summaryZh = `复测任务单 ${workOrder.workOrderId} 部分核验：已完成 ${verifiedStations.join('、') || '无'}，尚缺 ${missingStations.join('、')} 的复测回传。`
  }

  return {
    workOrderId: workOrder.workOrderId,
    closed,
    status,
    verifiedStations,
    stillFailingStations,
    missingStations,
    summaryZh,
    ...(closed ? { closedAtIso: verifiedAtIso } : {})
  }
}
