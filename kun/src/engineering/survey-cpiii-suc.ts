import { createHash } from 'node:crypto'
import {
  EMPTY_SURVEY_CORRECTION_STATE,
  WORKWISE_SURVEY_SOURCE_FORMAT,
  WORKWISE_SURVEY_SOURCE_FORMAT_VERSION,
  type SurveyKnownPointInputV1,
  type SurveyObservationV1,
  type SurveyPointV1
} from '../contracts/survey.js'
import { writeCosaIn2, type CosaIn2ExportModel, type CosaIn2WriteResult } from './survey-cosa-in2-writer.js'
import { cosaDmsToRadians, parseCosaDms } from './survey-units.js'

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const TWO_PI = 2 * Math.PI

export type CpiiiTolerancePresetId = 'cpiii-1sec' | 'cpiii-05sec' | 'metro-precision'

export type CpiiiToleranceSpec = Readonly<{
  id: CpiiiTolerancePresetId
  labelZh: string
  labelEn: string
  standardRef: string
  maxHalfRoundZeroClosureArcSec: number
  maxTwoCSpreadArcSec: number
  maxIndexSpreadArcSec: number
  maxDirectionSpreadArcSec: number
  maxDistanceSpreadMm: number
  maxFaceDistanceDiffMm: number
  priorDirectionSigmaArcSec: number
  priorDistanceConstantMm: number
  priorDistancePpm: number
}>

export const CPIII_TOLERANCE_PRESETS: Readonly<Record<CpiiiTolerancePresetId, CpiiiToleranceSpec>> = Object.freeze({
  'cpiii-1sec': Object.freeze({
    id: 'cpiii-1sec',
    labelZh: '轨道控制网 CPIII（1″级全站仪 · TB 10601 / GB 50308）',
    labelEn: 'Track Control Network CPIII (1″ Total Station)',
    standardRef: 'TB 10601-2009 / GB/T 50308-2017',
    maxHalfRoundZeroClosureArcSec: 6.0,
    maxTwoCSpreadArcSec: 9.0,
    maxIndexSpreadArcSec: 9.0,
    maxDirectionSpreadArcSec: 6.0,
    maxDistanceSpreadMm: 2.0,
    maxFaceDistanceDiffMm: 2.0,
    priorDirectionSigmaArcSec: 1.0,
    priorDistanceConstantMm: 1.0,
    priorDistancePpm: 1.5
  }),
  'cpiii-05sec': Object.freeze({
    id: 'cpiii-05sec',
    labelZh: '高速铁路 CPIII（0.5″级全站仪 · TB 10601）',
    labelEn: 'High-Speed Rail CPIII (0.5″ Total Station)',
    standardRef: 'TB 10601-2009',
    maxHalfRoundZeroClosureArcSec: 4.0,
    maxTwoCSpreadArcSec: 6.0,
    maxIndexSpreadArcSec: 6.0,
    maxDirectionSpreadArcSec: 4.0,
    maxDistanceSpreadMm: 2.0,
    maxFaceDistanceDiffMm: 2.0,
    priorDirectionSigmaArcSec: 0.5,
    priorDistanceConstantMm: 1.0,
    priorDistancePpm: 1.0
  }),
  'metro-precision': Object.freeze({
    id: 'metro-precision',
    labelZh: '城市轨道交通精密导线 / 施工控制网（GB/T 50308）',
    labelEn: 'Metro Precision Traverse / Construction Control',
    standardRef: 'GB/T 50308-2017',
    maxHalfRoundZeroClosureArcSec: 8.0,
    maxTwoCSpreadArcSec: 13.0,
    maxIndexSpreadArcSec: 12.0,
    maxDirectionSpreadArcSec: 8.0,
    maxDistanceSpreadMm: 3.0,
    maxFaceDistanceDiffMm: 3.0,
    priorDirectionSigmaArcSec: 1.0,
    priorDistanceConstantMm: 1.5,
    priorDistancePpm: 2.0
  })
})

export type CpiiiRoundCheck = Readonly<{
  roundNumber: number
  targetCount: number
  faceIZeroClosureArcSec: number | null
  faceIIZeroClosureArcSec: number | null
  twoCSpreadArcSec: number
  indexSpreadArcSec: number
  maxFaceDistanceDiffMm: number
  passed: boolean
}>

export type CpiiiTargetReduction = Readonly<{
  targetId: string
  isZeroDirection: boolean
  roundsObserved: number
  meanDirectionRad: number
  meanDirectionCosaDms: string
  meanDirectionDisplayDms: string
  meanHorizontalDistanceM: number
  meanSlopeDistanceM: number
  meanZenithRad: number
  meanHeightDiffM: number
  targetHeightM: number
  prismConstantMm: number
  meanTwoCArcSec: number
  meanIndexErrorArcSec: number
  directionSpreadArcSec: number
  horizontalDistanceSpreadMm: number
  firstSourceLine: number
  passed: boolean
}>

export type CpiiiStationCheckResult = Readonly<{
  fileName: string
  sha256: string
  stationId: string
  instrumentModel: string | null
  startedAt: string | null
  endedAt: string | null
  declaredRounds: number
  observedRounds: number
  declaredDirections: number
  observedDirections: number
  instrumentHeightM: number
  pressureHpa: number | null
  temperatureC: number | null
  zeroTargetId: string
  maxHalfRoundZeroClosureArcSec: number
  maxTwoCSpreadArcSec: number
  maxIndexSpreadArcSec: number
  maxDirectionSpreadArcSec: number
  maxDistanceSpreadMm: number
  maxFaceDistanceDiffMm: number
  tolerancePreset: CpiiiTolerancePresetId
  passed: boolean
  exceededChecks: readonly string[]
  rounds: readonly CpiiiRoundCheck[]
  targets: readonly CpiiiTargetReduction[]
}>

export type CpiiiLocalPointTopology = Readonly<{
  id: string
  role: 'known' | 'station' | 'unknown'
  x: number
  y: number
  observedFromStations: number
  isCandidateControl: boolean
}>

export type CpiiiStitchedTopology = Readonly<{
  points: readonly CpiiiLocalPointTopology[]
  coordinatesById: ReadonlyMap<string, Readonly<{ x: number; y: number }>>
  candidateControlPointIds: readonly string[]
  componentCount: number
  alignedToKnownControls: boolean
}>

type RawMeasurementRow = Readonly<{
  lineNo: number
  targetId: string
  hzLexeme: string
  hzRad: number
  vLexeme: string
  vRad: number
  slopeDistanceM: number
  targetHeightM: number
  prismConstantMm: number
}>

function wrapSignedRad(angle: number): number {
  let wrapped = (angle + Math.PI) % TWO_PI
  if (wrapped < 0) wrapped += TWO_PI
  return wrapped - Math.PI
}

function positiveRad(angle: number): number {
  const mod = angle % TWO_PI
  return mod < 0 ? mod + TWO_PI : (Object.is(mod, -0) ? 0 : mod)
}

function circularMeanRad(angles: readonly number[]): number {
  if (!angles.length) return 0
  const base = angles[0]!
  const meanOffset = angles.reduce((sum, value) => sum + wrapSignedRad(value - base), 0) / angles.length
  return positiveRad(base + meanOffset)
}

function circularSpreadArcSec(angles: readonly number[]): number {
  if (angles.length <= 1) return 0
  const base = circularMeanRad(angles)
  const offsets = angles.map((value) => wrapSignedRad(value - base) * RAD_TO_ARCSEC)
  return Math.max(...offsets) - Math.min(...offsets)
}

/**
 * Format canonical radians `[0, 2π)` into a strict COSA `D.MMSSsss` token
 * whose minute and second fields are guaranteed `< 60` and round-trip through
 * `parseCosaDms`.
 */
export function radiansToCosaDms(radians: number, subSecondDigits = 3): string {
  const scale = 10 ** subSecondDigits
  const totalScaledArcSec = Math.round(positiveRad(radians) * RAD_TO_ARCSEC * scale)
  const fullCircleScaled = 360 * 3_600 * scale
  const normalized = ((totalScaledArcSec % fullCircleScaled) + fullCircleScaled) % fullCircleScaled
  const totalWholeSec = Math.floor(normalized / scale)
  const fracSec = normalized % scale
  const degrees = Math.floor(totalWholeSec / 3_600)
  const remSec = totalWholeSec % 3_600
  const minutes = Math.floor(remSec / 60)
  const seconds = remSec % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  const frac = subSecondDigits > 0 ? String(fracSec).padStart(subSecondDigits, '0') : ''
  const token = `${degrees}.${mm}${ss}${frac}`
  // Self-verify strict COSA lexical validity
  parseCosaDms(token)
  return token
}

export function radiansToDisplayDms(radians: number, decimals = 2): string {
  const scale = 10 ** decimals
  const totalScaledArcSec = Math.round(positiveRad(radians) * RAD_TO_ARCSEC * scale)
  const fullCircleScaled = 360 * 3_600 * scale
  const normalized = ((totalScaledArcSec % fullCircleScaled) + fullCircleScaled) % fullCircleScaled
  const totalWholeSec = Math.floor(normalized / scale)
  const fracSec = normalized % scale
  const degrees = Math.floor(totalWholeSec / 3_600)
  const remSec = totalWholeSec % 3_600
  const minutes = Math.floor(remSec / 60)
  const seconds = remSec % 60
  const secStr = decimals > 0
    ? `${String(seconds).padStart(2, '0')}.${String(fracSec).padStart(decimals, '0')}`
    : String(seconds).padStart(2, '0')
  return `${degrees}°${String(minutes).padStart(2, '0')}′${secStr}″`
}

function splitCsvFields(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed) return []
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && (ch === ',' || (ch === '\t' && !line.includes(',')))) {
      fields.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (inQuotes) return null
  fields.push(current.trim())
  if (fields.length === 1 && trimmed.includes(',')) {
    return trimmed.split(',').map((part) => part.trim())
  }
  return fields
}

function isFiniteNumericToken(token: string): boolean {
  if (!token) return false
  const n = Number(token)
  return Number.isFinite(n)
}

export function isValidSucLifecycleFields(fields: readonly string[], label: 'Start' | 'End'): boolean {
  if (fields.length < 2 || fields.length > 5 || fields[0] !== label) return false
  const rest = fields.slice(1).filter((item) => item.length > 0)
  if (!rest.length) return false
  const firstDateLike = /^\d{4}[.-]\d{2}[.-]\d{2}(?:[T\s]*(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:\s*[Zz])?)?$/.test(rest[0]!)
  if (!firstDateLike) return false
  // Validate calendar month/day bounds (rejects 2022.02.30 etc.)
  const datePart = /^(\d{4})[.-](\d{2})[.-](\d{2})/.exec(rest[0]!)
  if (!datePart) return false
  const year = Number(datePart[1])
  const month = Number(datePart[2])
  const day = Number(datePart[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return false
  }
  // If second field looks like a clock token, validate HH:MM:SS; otherwise allow instrument model token (e.g. TPS1200, TS60, TM50)
  if (rest.length >= 2) {
    const second = rest[1]!
    if (/^\d+:/.test(second)) {
      if (!/^(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:\s*[Zz])?$/.test(second)) return false
    } else if (!/^[A-Za-z0-9._/-]{1,32}$/.test(second)) {
      return false
    }
  }
  return true
}

/**
 * Structural predicate distinguishing real multi-round dual-face total-station
 * `.suc` files (e.g. Leica TPS1200/TS30/TS60 CPIII free-station exports) from
 * opaque 4-field single-face SurveyCloud archival snippets.
 */
export function isCpiiiMultiRoundSuc(text: string): boolean {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const nonEmpty = rawLines.map((line, idx) => ({ line, lineNo: idx + 1 })).filter((entry) => entry.line.trim().length > 0)
  if (nonEmpty.length < 6) return false

  const header = splitCsvFields(nonEmpty[0]!.line)
  if (!header || header.length < 4 || header.length > 8) return false
  if (!/^[A-Za-z0-9_.-]{1,32}$/.test(header[0]!)) return false
  const rounds = Number(header[1])
  const directions = Number(header[2])
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 32) return false
  if (!Number.isInteger(directions) || directions < 2 || directions > 64) return false
  if (!header.slice(3).every(isFiniteNumericToken)) return false

  let hasStart = false
  let hasEnd = false
  let roundMarkerCount = 0
  let faceICount = 0
  let faceIICount = 0

  for (let i = 1; i < nonEmpty.length; i += 1) {
    const fields = splitCsvFields(nonEmpty[i]!.line)
    if (!fields || !fields.length) return false
    if (fields[0] === 'Start') {
      if (hasStart || !isValidSucLifecycleFields(fields, 'Start')) return false
      hasStart = true
      continue
    }
    if (fields[0] === 'End') {
      if (!hasStart || hasEnd || !isValidSucLifecycleFields(fields, 'End')) return false
      hasEnd = true
      continue
    }
    if (hasStart && !hasEnd) {
      if (fields.filter((f) => f.length > 0).length === 1 && /^\d+$/.test(fields[0]!)) {
        roundMarkerCount += 1
        continue
      }
      if (fields.length === 6 && fields[0]!.length > 0 && fields.slice(1).every(isFiniteNumericToken)) {
        try {
          parseCosaDms(fields[1]!)
          const vDms = parseCosaDms(fields[2]!)
          const vDeg = vDms.sign * (vDms.degrees + vDms.minutes / 60 + vDms.seconds / 3_600)
          if (vDeg > 0 && vDeg < 180) faceICount += 1
          else if (vDeg >= 180 && vDeg < 360) faceIICount += 1
        } catch {
          return false
        }
      }
    }
  }

  return hasStart && hasEnd && roundMarkerCount >= 1 && faceICount >= 2 && faceIICount >= 2
}

/**
 * Parse a single CPIII `.suc` multi-round total-station file and run full
 * per-round and inter-round tolerance checks.
 */
export function parseCpiiiSucStation(
  fileName: string,
  content: string | Buffer,
  tolerancePreset: CpiiiTolerancePresetId = 'cpiii-1sec'
): CpiiiStationCheckResult {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const text = (Buffer.isBuffer(content) ? content.toString('utf8') : content).replace(/^\uFEFF/, '')
  const spec = CPIII_TOLERANCE_PRESETS[tolerancePreset]
  const rawLines = text.split(/\r?\n/)

  let headerFields: string[] | null = null
  let startedAt: string | null = null
  let endedAt: string | null = null
  let instrumentModel: string | null = null
  let inMeasurementBody = false

  const roundBuckets = new Map<number, RawMeasurementRow[]>()
  let currentRound = 0

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const rawLine = rawLines[idx]!
    if (!rawLine.trim()) continue
    const fields = splitCsvFields(rawLine)
    if (!fields || !fields.length) {
      throw new Error(`${fileName} 第 ${idx + 1} 行格式无法解析`)
    }
    if (!headerFields) {
      headerFields = fields
      continue
    }
    if (fields[0] === 'Start' && isValidSucLifecycleFields(fields, 'Start')) {
      inMeasurementBody = true
      startedAt = fields[1] ?? null
      if (fields[2] && !/^\d+:/.test(fields[2]) && !/^Z$/i.test(fields[2])) {
        instrumentModel = fields[2]
      } else if (fields[3] && !/^Z$/i.test(fields[3])) {
        instrumentModel = fields[3]
      }
      continue
    }
    if (fields[0] === 'End' && isValidSucLifecycleFields(fields, 'End')) {
      inMeasurementBody = false
      endedAt = fields[1] ?? null
      if (!instrumentModel && fields[2] && !/^\d+:/.test(fields[2]) && !/^Z$/i.test(fields[2])) {
        instrumentModel = fields[2]
      }
      continue
    }
    if (!inMeasurementBody) continue

    const nonBlankFields = fields.filter((f) => f.length > 0)
    if (nonBlankFields.length === 1 && /^\d+$/.test(nonBlankFields[0]!)) {
      currentRound = Number(nonBlankFields[0]!)
      if (!roundBuckets.has(currentRound)) roundBuckets.set(currentRound, [])
      continue
    }
    if (fields.length === 6 && fields[0]!.length > 0) {
      if (currentRound === 0) {
        currentRound = 1
        if (!roundBuckets.has(1)) roundBuckets.set(1, [])
      }
      const hzRad = Number(cosaDmsToRadians(fields[1]!))
      const vRad = Number(cosaDmsToRadians(fields[2]!))
      const slopeDistanceM = Number(fields[3]!)
      const targetHeightM = Number(fields[4]!)
      const prismConstantMm = Number(fields[5]!)
      if (![hzRad, vRad, slopeDistanceM, targetHeightM, prismConstantMm].every(Number.isFinite) || slopeDistanceM <= 0) {
        throw new Error(`${fileName} 第 ${idx + 1} 行存在无效观测数值`)
      }
      roundBuckets.get(currentRound)!.push({
        lineNo: idx + 1,
        targetId: fields[0]!.trim(),
        hzLexeme: fields[1]!,
        hzRad,
        vLexeme: fields[2]!,
        vRad,
        slopeDistanceM,
        targetHeightM,
        prismConstantMm
      })
    }
  }

  if (!headerFields || headerFields.length < 4) {
    throw new Error(`${fileName} 缺少有效的测站头记录`)
  }
  const stationId = headerFields[0]!.trim()
  const declaredRounds = Number(headerFields[1]!)
  const declaredDirections = Number(headerFields[2]!)
  const instrumentHeightM = Number(headerFields[3]!)
  const pressureHpa = headerFields[4] !== undefined && headerFields[4] !== '' ? Number(headerFields[4]) : null
  const temperatureC = headerFields[5] !== undefined && headerFields[5] !== '' ? Number(headerFields[5]) : null

  const sortedRoundNumbers = [...roundBuckets.keys()].sort((a, b) => a - b)
  if (!sortedRoundNumbers.length) {
    throw new Error(`${fileName} 未解析到有效测回观测数据`)
  }

  const targetOrder: string[] = []
  const targetFirstLine = new Map<string, number>()
  for (const rNo of sortedRoundNumbers) {
    for (const row of roundBuckets.get(rNo)!) {
      if (!targetOrder.includes(row.targetId)) {
        targetOrder.push(row.targetId)
        targetFirstLine.set(row.targetId, row.lineNo)
      }
    }
  }
  const zeroTargetId = targetOrder[0]!

  type PerRoundTargetSummary = {
    zeroReducedDirectionRad: number
    horizontalDistanceM: number
    slopeDistanceM: number
    zenithRad: number
    heightDiffM: number
    twoCArcSec: number
    indexErrorArcSec: number
    faceDistDiffMm: number
    targetHeightM: number
    prismConstantMm: number
  }

  const perTargetAcrossRounds = new Map<string, PerRoundTargetSummary[]>()
  for (const id of targetOrder) perTargetAcrossRounds.set(id, [])

  const roundChecks: CpiiiRoundCheck[] = []
  let maxHalfRoundZeroClosureArcSec = 0
  let maxTwoCSpreadArcSec = 0
  let maxIndexSpreadArcSec = 0
  let maxFaceDistanceDiffMm = 0

  for (const roundNumber of sortedRoundNumbers) {
    const rows = roundBuckets.get(roundNumber)!
    const faceIRows = rows.filter((r) => r.vRad > 0 && r.vRad < Math.PI)
    const faceIIRows = rows.filter((r) => r.vRad >= Math.PI && r.vRad < TWO_PI)

    const reduceHalfRound = (halfRows: readonly RawMeasurementRow[]) => {
      const byTarget = new Map<string, RawMeasurementRow[]>()
      for (const r of halfRows) {
        const list = byTarget.get(r.targetId) ?? []
        list.push(r)
        byTarget.set(r.targetId, list)
      }
      let zeroClosureArcSec: number | null = null
      const zeroObs = byTarget.get(zeroTargetId)
      if (zeroObs && zeroObs.length >= 2 && halfRows[0]?.targetId === zeroTargetId && halfRows[halfRows.length - 1]?.targetId === zeroTargetId) {
        zeroClosureArcSec = wrapSignedRad(halfRows[halfRows.length - 1]!.hzRad - halfRows[0]!.hzRad) * RAD_TO_ARCSEC
      }
      const averaged = new Map<string, { hzRad: number; vRad: number; slopeDistanceM: number; targetHeightM: number; prismConstantMm: number }>()
      for (const [tId, list] of byTarget) {
        averaged.set(tId, {
          hzRad: circularMeanRad(list.map((item) => item.hzRad)),
          vRad: circularMeanRad(list.map((item) => item.vRad)),
          slopeDistanceM: list.reduce((s, item) => s + item.slopeDistanceM, 0) / list.length,
          targetHeightM: list[0]!.targetHeightM,
          prismConstantMm: list[0]!.prismConstantMm
        })
      }
      return { zeroClosureArcSec, averaged }
    }

    const f1 = reduceHalfRound(faceIRows)
    const f2 = reduceHalfRound(faceIIRows)

    if (f1.zeroClosureArcSec !== null) {
      maxHalfRoundZeroClosureArcSec = Math.max(maxHalfRoundZeroClosureArcSec, Math.abs(f1.zeroClosureArcSec))
    }
    if (f2.zeroClosureArcSec !== null) {
      maxHalfRoundZeroClosureArcSec = Math.max(maxHalfRoundZeroClosureArcSec, Math.abs(f2.zeroClosureArcSec))
    }

    const roundTwoCs: number[] = []
    const roundIndices: number[] = []
    let roundMaxFaceDistDiffMm = 0
    const roundCombinedDirections = new Map<string, number>()
    const roundTargetInterim = new Map<string, Omit<PerRoundTargetSummary, 'zeroReducedDirectionRad'>>()

    for (const tId of targetOrder) {
      const left = f1.averaged.get(tId)
      const right = f2.averaged.get(tId)
      if (!left || !right) continue
      const rightShifted = positiveRad(right.hzRad + Math.PI)
      const twoC = wrapSignedRad(left.hzRad - rightShifted) * RAD_TO_ARCSEC
      const indexErr = 0.5 * wrapSignedRad(left.vRad + right.vRad - TWO_PI) * RAD_TO_ARCSEC
      const combinedHz = circularMeanRad([left.hzRad, rightShifted])
      const correctedZenith = 0.5 * (left.vRad + (TWO_PI - right.vRad))
      const meanSlope = 0.5 * (left.slopeDistanceM + right.slopeDistanceM)
      const horizontalDist = meanSlope * Math.abs(Math.sin(correctedZenith))
      const heightDiff = meanSlope * Math.cos(correctedZenith) + instrumentHeightM - left.targetHeightM
      const faceDistDiffMm = Math.abs(left.slopeDistanceM - right.slopeDistanceM) * 1_000

      roundTwoCs.push(twoC)
      roundIndices.push(indexErr)
      roundMaxFaceDistDiffMm = Math.max(roundMaxFaceDistDiffMm, faceDistDiffMm)
      roundCombinedDirections.set(tId, combinedHz)
      roundTargetInterim.set(tId, {
        horizontalDistanceM: horizontalDist,
        slopeDistanceM: meanSlope,
        zenithRad: correctedZenith,
        heightDiffM: heightDiff,
        twoCArcSec: twoC,
        indexErrorArcSec: indexErr,
        faceDistDiffMm,
        targetHeightM: left.targetHeightM,
        prismConstantMm: left.prismConstantMm
      })
    }

    const zeroCombinedHz = roundCombinedDirections.get(zeroTargetId)
    if (zeroCombinedHz === undefined) {
      throw new Error(`${fileName} 第 ${roundNumber} 测回缺少零方向 ${zeroTargetId} 的盘左/盘右配对观测`)
    }
    for (const [tId, interim] of roundTargetInterim) {
      const zeroReduced = tId === zeroTargetId ? 0 : positiveRad(roundCombinedDirections.get(tId)! - zeroCombinedHz)
      perTargetAcrossRounds.get(tId)!.push({
        ...interim,
        zeroReducedDirectionRad: zeroReduced
      })
    }

    const twoCSpread = roundTwoCs.length > 1 ? Math.max(...roundTwoCs) - Math.min(...roundTwoCs) : 0
    const indexSpread = roundIndices.length > 1 ? Math.max(...roundIndices) - Math.min(...roundIndices) : 0
    maxTwoCSpreadArcSec = Math.max(maxTwoCSpreadArcSec, twoCSpread)
    maxIndexSpreadArcSec = Math.max(maxIndexSpreadArcSec, indexSpread)
    maxFaceDistanceDiffMm = Math.max(maxFaceDistanceDiffMm, roundMaxFaceDistDiffMm)

    const roundPassed =
      (f1.zeroClosureArcSec === null || Math.abs(f1.zeroClosureArcSec) <= spec.maxHalfRoundZeroClosureArcSec) &&
      (f2.zeroClosureArcSec === null || Math.abs(f2.zeroClosureArcSec) <= spec.maxHalfRoundZeroClosureArcSec) &&
      twoCSpread <= spec.maxTwoCSpreadArcSec &&
      indexSpread <= spec.maxIndexSpreadArcSec &&
      roundMaxFaceDistDiffMm <= spec.maxFaceDistanceDiffMm

    roundChecks.push({
      roundNumber,
      targetCount: roundTargetInterim.size,
      faceIZeroClosureArcSec: f1.zeroClosureArcSec,
      faceIIZeroClosureArcSec: f2.zeroClosureArcSec,
      twoCSpreadArcSec: twoCSpread,
      indexSpreadArcSec: indexSpread,
      maxFaceDistanceDiffMm: roundMaxFaceDistDiffMm,
      passed: roundPassed
    })
  }

  let maxDirectionSpreadArcSec = 0
  let maxDistanceSpreadMm = 0
  const targetReductions: CpiiiTargetReduction[] = []

  for (const targetId of targetOrder) {
    const samples = perTargetAcrossRounds.get(targetId) ?? []
    if (!samples.length) continue
    const isZero = targetId === zeroTargetId
    const meanDirectionRad = isZero ? 0 : circularMeanRad(samples.map((s) => s.zeroReducedDirectionRad))
    const directionSpreadArcSec = isZero ? 0 : circularSpreadArcSec(samples.map((s) => s.zeroReducedDirectionRad))
    const horizDistances = samples.map((s) => s.horizontalDistanceM)
    const meanHorizontalDistanceM = horizDistances.reduce((a, b) => a + b, 0) / horizDistances.length
    const horizontalDistanceSpreadMm = horizDistances.length > 1
      ? (Math.max(...horizDistances) - Math.min(...horizDistances)) * 1_000
      : 0
    const meanSlopeDistanceM = samples.reduce((a, b) => a + b.slopeDistanceM, 0) / samples.length
    const meanZenithRad = circularMeanRad(samples.map((s) => s.zenithRad))
    const meanHeightDiffM = samples.reduce((a, b) => a + b.heightDiffM, 0) / samples.length
    const meanTwoCArcSec = samples.reduce((a, b) => a + b.twoCArcSec, 0) / samples.length
    const meanIndexErrorArcSec = samples.reduce((a, b) => a + b.indexErrorArcSec, 0) / samples.length

    maxDirectionSpreadArcSec = Math.max(maxDirectionSpreadArcSec, directionSpreadArcSec)
    maxDistanceSpreadMm = Math.max(maxDistanceSpreadMm, horizontalDistanceSpreadMm)

    const targetPassed =
      directionSpreadArcSec <= spec.maxDirectionSpreadArcSec &&
      horizontalDistanceSpreadMm <= spec.maxDistanceSpreadMm

    targetReductions.push({
      targetId,
      isZeroDirection: isZero,
      roundsObserved: samples.length,
      meanDirectionRad,
      meanDirectionCosaDms: isZero ? '0' : radiansToCosaDms(meanDirectionRad, 3),
      meanDirectionDisplayDms: isZero ? '0°00′00.00″' : radiansToDisplayDms(meanDirectionRad, 2),
      meanHorizontalDistanceM,
      meanSlopeDistanceM,
      meanZenithRad,
      meanHeightDiffM,
      targetHeightM: samples[0]!.targetHeightM,
      prismConstantMm: samples[0]!.prismConstantMm,
      meanTwoCArcSec,
      meanIndexErrorArcSec,
      directionSpreadArcSec,
      horizontalDistanceSpreadMm,
      firstSourceLine: targetFirstLine.get(targetId) ?? 1,
      passed: targetPassed
    })
  }

  const exceededChecks: string[] = []
  if (maxHalfRoundZeroClosureArcSec > spec.maxHalfRoundZeroClosureArcSec) {
    exceededChecks.push(`半测回归零差最大 ${maxHalfRoundZeroClosureArcSec.toFixed(2)}″ > 限差 ${spec.maxHalfRoundZeroClosureArcSec.toFixed(1)}″`)
  }
  if (maxTwoCSpreadArcSec > spec.maxTwoCSpreadArcSec) {
    exceededChecks.push(`同测回 2C 互差最大 ${maxTwoCSpreadArcSec.toFixed(2)}″ > 限差 ${spec.maxTwoCSpreadArcSec.toFixed(1)}″`)
  }
  if (maxIndexSpreadArcSec > spec.maxIndexSpreadArcSec) {
    exceededChecks.push(`竖盘指标差互差最大 ${maxIndexSpreadArcSec.toFixed(2)}″ > 限差 ${spec.maxIndexSpreadArcSec.toFixed(1)}″`)
  }
  if (maxDirectionSpreadArcSec > spec.maxDirectionSpreadArcSec) {
    exceededChecks.push(`各测回方向较差最大 ${maxDirectionSpreadArcSec.toFixed(2)}″ > 限差 ${spec.maxDirectionSpreadArcSec.toFixed(1)}″`)
  }
  if (maxDistanceSpreadMm > spec.maxDistanceSpreadMm) {
    exceededChecks.push(`各测回平距较差最大 ${maxDistanceSpreadMm.toFixed(2)} mm > 限差 ${spec.maxDistanceSpreadMm.toFixed(1)} mm`)
  }

  return {
    fileName,
    sha256,
    stationId,
    instrumentModel,
    startedAt,
    endedAt,
    declaredRounds,
    observedRounds: sortedRoundNumbers.length,
    declaredDirections,
    observedDirections: targetReductions.length,
    instrumentHeightM,
    pressureHpa,
    temperatureC,
    zeroTargetId,
    maxHalfRoundZeroClosureArcSec,
    maxTwoCSpreadArcSec,
    maxIndexSpreadArcSec,
    maxDirectionSpreadArcSec,
    maxDistanceSpreadMm,
    maxFaceDistanceDiffMm,
    tolerancePreset,
    passed: exceededChecks.length === 0,
    exceededChecks,
    rounds: roundChecks,
    targets: targetReductions
  }
}

type Coord2D = Readonly<{ x: number; y: number }>

function rigidTransform2D(
  source: ReadonlyMap<string, Coord2D>,
  target: ReadonlyMap<string, Coord2D>
): ((pt: Coord2D) => Coord2D) | null {
  const shared = [...source.keys()].filter((id) => target.has(id)).sort()
  if (shared.length < 2) return null
  const srcCentroid = {
    x: shared.reduce((sum, id) => sum + source.get(id)!.x, 0) / shared.length,
    y: shared.reduce((sum, id) => sum + source.get(id)!.y, 0) / shared.length
  }
  const dstCentroid = {
    x: shared.reduce((sum, id) => sum + target.get(id)!.x, 0) / shared.length,
    y: shared.reduce((sum, id) => sum + target.get(id)!.y, 0) / shared.length
  }
  let dot = 0
  let cross = 0
  for (const id of shared) {
    const a = source.get(id)!
    const b = target.get(id)!
    dot += (a.x - srcCentroid.x) * (b.x - dstCentroid.x) + (a.y - srcCentroid.y) * (b.y - dstCentroid.y)
    cross += (a.x - srcCentroid.x) * (b.y - dstCentroid.y) - (a.y - srcCentroid.y) * (b.x - dstCentroid.x)
  }
  const norm = Math.hypot(dot, cross)
  if (!Number.isFinite(norm) || norm <= 1e-10) return null
  const cos = dot / norm
  const sin = cross / norm
  return (pt) => ({
    x: dstCentroid.x + cos * (pt.x - srcCentroid.x) - sin * (pt.y - srcCentroid.y),
    y: dstCentroid.y + sin * (pt.x - srcCentroid.x) + cos * (pt.y - srcCentroid.y)
  })
}

function looksLikeCpiiiRailPrismId(id: string): boolean {
  // Typical paired rail prism naming: s7g01, x7g09-1, CP301L, CP301R, etc.
  return /^(?:[sx]\d+g\d+(?:-\d+)?|cp(?:iii|3)[_-]?\d+[lr]?)$/i.test(id.trim())
}

/**
 * Stitch multiple free-station polar layouts into connected rigid 2D components.
 * Works BOTH when `knownPoints` has >= 2 fixed points (aligning to real datum)
 * AND when `knownPoints` is empty (anchoring each component cleanly around
 * `(1000, 1000)` so live topology preview and candidate control detection work
 * immediately upon folder import).
 */
export function stitchCpiiiStationTopology(
  stations: readonly CpiiiStationCheckResult[],
  knownPoints: readonly SurveyKnownPointInputV1[] = []
): CpiiiStitchedTopology {
  const knownMap = new Map<string, Coord2D>()
  for (const kp of knownPoints) {
    if (typeof kp.x === 'number' && Number.isFinite(kp.x) && typeof kp.y === 'number' && Number.isFinite(kp.y)) {
      knownMap.set(kp.id, { x: kp.x, y: kp.y })
    }
  }

  const stationIds = new Set(stations.map((s) => s.stationId))
  const targetObservationCount = new Map<string, number>()
  const stationLayouts = new Map<string, Map<string, Coord2D>>()

  for (const st of stations) {
    const layout = new Map<string, Coord2D>([[st.stationId, { x: 0, y: 0 }]])
    for (const t of st.targets) {
      targetObservationCount.set(t.targetId, (targetObservationCount.get(t.targetId) ?? 0) + 1)
      layout.set(t.targetId, {
        x: t.meanHorizontalDistanceM * Math.cos(t.meanDirectionRad),
        y: t.meanHorizontalDistanceM * Math.sin(t.meanDirectionRad)
      })
    }
    stationLayouts.set(st.stationId, layout)
  }

  const remaining = new Set([...stationLayouts.keys()])
  const coordinatesById = new Map<string, Coord2D>(knownMap)
  let componentIndex = 0
  let alignedAny = false

  while (remaining.size > 0) {
    const seedStation = remaining.values().next().value!
    const component = new Map(stationLayouts.get(seedStation)!)
    remaining.delete(seedStation)

    let merged = true
    while (merged) {
      merged = false
      for (const candidateStation of [...remaining]) {
        const candidateLayout = stationLayouts.get(candidateStation)!
        const transform = rigidTransform2D(candidateLayout, component)
        if (!transform) continue
        for (const [ptId, ptCoord] of candidateLayout) {
          if (!component.has(ptId)) {
            component.set(ptId, transform(ptCoord))
          } else {
            // Average overlapping point estimate slightly for smoother multi-station chain stitching
            const prev = component.get(ptId)!
            const next = transform(ptCoord)
            component.set(ptId, { x: 0.5 * (prev.x + next.x), y: 0.5 * (prev.y + next.y) })
          }
        }
        remaining.delete(candidateStation)
        merged = true
      }
    }

    const toKnown = rigidTransform2D(component, knownMap)
    if (toKnown) {
      alignedAny = true
      for (const [ptId, ptCoord] of component) {
        if (!knownMap.has(ptId)) {
          coordinatesById.set(ptId, toKnown(ptCoord))
        }
      }
    } else {
      const offsetX = 1_000 + componentIndex * 2_000
      const offsetY = 1_000
      for (const [ptId, ptCoord] of component) {
        if (!coordinatesById.has(ptId)) {
          coordinatesById.set(ptId, { x: offsetX + ptCoord.x, y: offsetY + ptCoord.y })
        }
      }
    }
    componentIndex += 1
  }

  // Rank candidate higher-order control points (e.g. CPII tie points xjc04, wc03):
  // 1) Non-station targets whose ID does not look like a standard paired CPIII prism
  // 2) Fallback: targets at the two longitudinal extremes of the stitched network
  const nonStationTargets = [...targetObservationCount.keys()].filter((id) => !stationIds.has(id))
  const nonPrismTargets = nonStationTargets.filter((id) => !looksLikeCpiiiRailPrismId(id))

  let extremeIds: string[] = []
  if (nonStationTargets.length >= 2) {
    let minProj = Number.POSITIVE_INFINITY
    let maxProj = Number.NEGATIVE_INFINITY
    let minId = nonStationTargets[0]!
    let maxId = nonStationTargets[nonStationTargets.length - 1]!
    // Principal direction from station spread
    const coords = nonStationTargets.map((id) => ({ id, ...(coordinatesById.get(id) ?? { x: 0, y: 0 }) }))
    const meanX = coords.reduce((s, c) => s + c.x, 0) / coords.length
    const meanY = coords.reduce((s, c) => s + c.y, 0) / coords.length
    let sxx = 0
    let syy = 0
    let sxy = 0
    for (const c of coords) {
      const dx = c.x - meanX
      const dy = c.y - meanY
      sxx += dx * dx
      syy += dy * dy
      sxy += dx * dy
    }
    const axisAngle = 0.5 * Math.atan2(2 * sxy, sxx - syy)
    const ux = Math.cos(axisAngle)
    const uy = Math.sin(axisAngle)
    for (const c of coords) {
      const proj = (c.x - meanX) * ux + (c.y - meanY) * uy
      if (proj < minProj) {
        minProj = proj
        minId = c.id
      }
      if (proj > maxProj) {
        maxProj = proj
        maxId = c.id
      }
    }
    extremeIds = minId === maxId ? [minId] : [minId, maxId]
  }

  const candidateSet = new Set<string>([...nonPrismTargets, ...extremeIds])
  const candidateControlPointIds = [...candidateSet]

  const allIds = [...new Set([...knownMap.keys(), ...stationIds, ...nonStationTargets])]
  const points: CpiiiLocalPointTopology[] = allIds.map((id) => {
    const coord = coordinatesById.get(id) ?? { x: 1_000, y: 1_000 }
    const role = knownMap.has(id) ? 'known' : stationIds.has(id) ? 'station' : 'unknown'
    return {
      id,
      role,
      x: coord.x,
      y: coord.y,
      observedFromStations: targetObservationCount.get(id) ?? 0,
      isCandidateControl: candidateSet.has(id)
    }
  })

  return {
    points,
    coordinatesById,
    candidateControlPointIds,
    componentCount: componentIndex,
    alignedToKnownControls: alignedAny
  }
}

/**
 * Derive two minimal-constraint assumed control points for an inner-precision
 * free-network trial (`独立假定基准内符合检核`) when external CPII coordinates
 * have not yet been supplied.
 *
 * Choosing two targets observed from the SAME initial station (`station[0]`)
 * ensures zero artificial multi-station chain-closure distortion is injected
 * into the assumed baseline, so posterior `sigma0` reflects pure internal
 * observation consistency!
 */
export function deriveAssumedMinimalConstraintPoints(
  stations: readonly CpiiiStationCheckResult[],
  topology: CpiiiStitchedTopology
): SurveyKnownPointInputV1[] {
  if (!stations.length) return []
  const firstStation = stations[0]!
  if (firstStation.targets.length >= 2) {
    // Prefer a candidate control point in station[0] as anchor #1, and the most distant target in station[0] as orientation/scale reference #2
    const preferredFirst = firstStation.targets.find((t) => topology.candidateControlPointIds.includes(t.targetId))
      ?? firstStation.targets[0]!
    let bestSecond = firstStation.targets.find((t) => t.targetId !== preferredFirst.targetId)!
    let maxSep = -1
    const c1 = topology.coordinatesById.get(preferredFirst.targetId) ?? { x: 1_000, y: 1_000 }
    for (const candidate of firstStation.targets) {
      if (candidate.targetId === preferredFirst.targetId) continue
      const c2 = topology.coordinatesById.get(candidate.targetId)
      if (!c2) continue
      const sep = Math.hypot(c2.x - c1.x, c2.y - c1.y)
      if (sep > maxSep) {
        maxSep = sep
        bestSecond = candidate
      }
    }
    const p2 = topology.coordinatesById.get(bestSecond.targetId) ?? { x: c1.x + bestSecond.meanHorizontalDistanceM, y: c1.y }
    return [
      { id: preferredFirst.targetId, x: Number(c1.x.toFixed(5)), y: Number(c1.y.toFixed(5)) },
      { id: bestSecond.targetId, x: Number(p2.x.toFixed(5)), y: Number(p2.y.toFixed(5)) }
    ]
  }
  const fallbackIds = topology.candidateControlPointIds.slice(0, 2)
  return fallbackIds.map((id, index) => {
    const c = topology.coordinatesById.get(id) ?? { x: 1_000 + index * 100, y: 1_000 }
    return { id, x: Number(c.x.toFixed(5)), y: Number(c.y.toFixed(5)) }
  })
}

/**
 * Parse a companion known-point coordinate text/CSV/DAT file (`id, X, Y [, H]`).
 * Supports comma, semicolon, tab, or whitespace delimiters and skips header/comment rows.
 */
export function parseCompanionKnownPointsText(text: string): SurveyKnownPointInputV1[] {
  const results: SurveyKnownPointInputV1[] = []
  const seen = new Set<string>()
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) continue
    const tokens = trimmed.includes(',')
      ? trimmed.split(',').map((s) => s.trim())
      : trimmed.includes(';')
        ? trimmed.split(';').map((s) => s.trim())
        : trimmed.split(/\s+/).map((s) => s.trim())
    if (tokens.length < 3) continue
    // South CASS `.dat` format often has: `pointId, code, Y(East), X(North), H` (5 tokens where token[1] is non-numeric or empty code)
    let id = tokens[0]!
    let xVal: number
    let yVal: number
    let hVal: number | undefined
    if (tokens.length >= 4 && (tokens[1] === '' || !isFiniteNumericToken(tokens[1]!)) && isFiniteNumericToken(tokens[2]!) && isFiniteNumericToken(tokens[3]!)) {
      // CASS `.dat`: name, code, East(Y), North(X), Height
      yVal = Number(tokens[2]!)
      xVal = Number(tokens[3]!)
      hVal = tokens[4] && isFiniteNumericToken(tokens[4]) ? Number(tokens[4]) : undefined
    } else {
      if (!isFiniteNumericToken(tokens[1]!) || !isFiniteNumericToken(tokens[2]!)) {
        // Header row like `点号,X,Y,H`
        continue
      }
      xVal = Number(tokens[1]!)
      yVal = Number(tokens[2]!)
      hVal = tokens[3] && isFiniteNumericToken(tokens[3]) ? Number(tokens[3]) : undefined
    }
    id = id.replace(/^["']|["']$/g, '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    results.push({
      id,
      x: xVal,
      y: yVal,
      ...(hVal !== undefined ? { height: hVal } : {})
    })
  }
  return results
}

function formatPlainDecimal(value: number, fractionDigits: number): string {
  return value.toFixed(fractionDigits)
}

/**
 * Build a parser-validated COSA `.in2` byte payload from reduced CPIII stations
 * and >= 1 known points.
 */
export function buildCpiiiCosaIn2Export(
  stations: readonly CpiiiStationCheckResult[],
  knownPoints: readonly SurveyKnownPointInputV1[],
  preset: CpiiiTolerancePresetId = 'cpiii-1sec'
): CosaIn2WriteResult {
  const spec = CPIII_TOLERANCE_PRESETS[preset]

  const validKnowns = knownPoints.filter(
    (kp): kp is SurveyKnownPointInputV1 & { x: number; y: number } =>
      typeof kp.x === 'number' && Number.isFinite(kp.x) && typeof kp.y === 'number' && Number.isFinite(kp.y)
  )

  const model: CosaIn2ExportModel = {
    priorPrecisions: {
      directionArcSeconds: formatPlainDecimal(spec.priorDirectionSigmaArcSec, 2),
      distanceConstantMillimetres: formatPlainDecimal(spec.priorDistanceConstantMm, 2),
      distancePpm: formatPlainDecimal(spec.priorDistancePpm, 2)
    },
    knownPoints: validKnowns.map((kp) => ({
      id: kp.id.trim(),
      xMetres: formatPlainDecimal(kp.x, 5),
      yMetres: formatPlainDecimal(kp.y, 5)
    })),
    stations: stations.map((st) => {
      const zeroTarget = st.targets[0]!
      const obs: Array<
        | { kind: 'direction'; target: string; directionDms: string }
        | { kind: 'distance'; target: string; distanceMetres: string }
      > = [
        {
          kind: 'distance',
          target: zeroTarget.targetId,
          distanceMetres: formatPlainDecimal(zeroTarget.meanHorizontalDistanceM, 5)
        }
      ]
      for (const target of st.targets.slice(1)) {
        obs.push({
          kind: 'direction',
          target: target.targetId,
          directionDms: target.meanDirectionCosaDms
        })
        obs.push({
          kind: 'distance',
          target: target.targetId,
          distanceMetres: formatPlainDecimal(target.meanHorizontalDistanceM, 5)
        })
      }
      return {
        id: st.stationId,
        backsightTarget: zeroTarget.targetId,
        observations: obs
      }
    })
  }

  return writeCosaIn2(model)
}

/**
 * Build a deterministic frozen `workwise-survey-network@1` JSON source for an
 * unanchored multi-station CPIII batch (before the user enters known points),
 * populated with stitched local 2D coordinates so the UI immediately renders
 * the real network geometry and station/observation counts with zero fake errors.
 */
export function buildCpiiiDraftWorkwiseSource(
  stations: readonly CpiiiStationCheckResult[],
  topology: CpiiiStitchedTopology,
  options: Readonly<{
    coordinateSystem: string
    verticalDatum: string
    preset?: CpiiiTolerancePresetId
  }>
): Buffer {
  const preset = options.preset ?? 'cpiii-1sec'
  const spec = CPIII_TOLERANCE_PRESETS[preset]

  const unknownPoints: SurveyPointV1[] = topology.points
    .filter((pt) => pt.role !== 'known')
    .map((pt) => ({
      id: pt.id,
      pointClass: pt.role === 'station' ? 'station' : 'unknown',
      known: false,
      x: Number(pt.x.toFixed(5)),
      y: Number(pt.y.toFixed(5)),
      rawFields: {
        role: pt.role,
        observedFromStations: pt.observedFromStations,
        candidateControl: pt.isCandidateControl,
        coordinateBasis: 'local-stitched-preview'
      }
    }))

  const observations: SurveyObservationV1[] = []
  for (const st of stations) {
    const dirSigmaRad = (spec.priorDirectionSigmaArcSec / Math.sqrt(Math.max(1, st.observedRounds))) / RAD_TO_ARCSEC
    for (const target of st.targets) {
      observations.push({
        id: `${st.stationId}-${target.targetId}-dir`,
        type: 'direction',
        from: st.stationId,
        to: target.targetId,
        station: st.stationId,
        target: target.targetId,
        value: target.meanDirectionRad,
        unit: 'rad',
        sigma: dirSigmaRad,
        sigmaUnit: 'rad',
        round: st.observedRounds,
        correctionState: EMPTY_SURVEY_CORRECTION_STATE,
        rawFields: {
          directionReference: 'cosa-station-circle',
          stationCircleOrientation: true,
          coordinateAxisOrder: 'north-east',
          displayDms: target.meanDirectionDisplayDms,
          cosaDms: target.meanDirectionCosaDms,
          roundsObserved: target.roundsObserved,
          meanTwoCArcSec: Number(target.meanTwoCArcSec.toFixed(2)),
          directionSpreadArcSec: Number(target.directionSpreadArcSec.toFixed(2)),
          sourceStationFile: st.fileName
        }
      })
      const distSigmaM = Math.hypot(
        (spec.priorDistanceConstantMm / 1_000) / Math.sqrt(Math.max(1, st.observedRounds)),
        spec.priorDistancePpm * 1e-6 * target.meanHorizontalDistanceM
      )
      observations.push({
        id: `${st.stationId}-${target.targetId}-dist`,
        type: 'distance',
        from: st.stationId,
        to: target.targetId,
        station: st.stationId,
        target: target.targetId,
        value: Number(target.meanHorizontalDistanceM.toFixed(5)),
        unit: 'm',
        sigma: distSigmaM,
        sigmaUnit: 'm',
        round: st.observedRounds,
        correctionState: EMPTY_SURVEY_CORRECTION_STATE,
        rawFields: {
          coordinateAxisOrder: 'north-east',
          slopeDistanceM: Number(target.meanSlopeDistanceM.toFixed(5)),
          heightDiffM: Number(target.meanHeightDiffM.toFixed(5)),
          distanceSpreadMm: Number(target.horizontalDistanceSpreadMm.toFixed(2)),
          sourceStationFile: st.fileName
        }
      })
    }
  }

  const envelope = {
    format: WORKWISE_SURVEY_SOURCE_FORMAT,
    formatVersion: WORKWISE_SURVEY_SOURCE_FORMAT_VERSION,
    network: {
      networkType: 'plane-control',
      coordinateSystem: options.coordinateSystem,
      projection: 'Gauss-Kruger',
      ellipsoid: 'CGCS2000',
      verticalDatum: options.verticalDatum,
      unit: 'm',
      knownPoints: [],
      unknownPoints,
      observations
    }
  }
  return Buffer.from(JSON.stringify(envelope, null, 2), 'utf8')
}

export function formatStationChecksCsv(stations: readonly CpiiiStationCheckResult[]): string {
  const header = [
    '测站号',
    '原始文件',
    '仪器型号',
    '观测开始时间',
    '测回数',
    '方向数',
    '零方向点号',
    '最大半测回归零差(″)',
    '最大同测回2C互差(″)',
    '最大指标差互差(″)',
    '最大测回方向较差(″)',
    '最大测回平距较差(mm)',
    '检核结论',
    '超限说明'
  ].join(',')
  const rows = stations.map((st) => [
    st.stationId,
    st.fileName,
    st.instrumentModel ?? '—',
    st.startedAt ?? '—',
    String(st.observedRounds),
    String(st.observedDirections),
    st.zeroTargetId,
    st.maxHalfRoundZeroClosureArcSec.toFixed(2),
    st.maxTwoCSpreadArcSec.toFixed(2),
    st.maxIndexSpreadArcSec.toFixed(2),
    st.maxDirectionSpreadArcSec.toFixed(2),
    st.maxDistanceSpreadMm.toFixed(2),
    st.passed ? '合格' : '超限待复核',
    st.exceededChecks.join('；') || '各项限差均满足规范要求'
  ].map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(','))
  return `\uFEFF${[header, ...rows].join('\n')}\n`
}

export function formatStationChecksMarkdown(
  projectName: string,
  stations: readonly CpiiiStationCheckResult[],
  preset: CpiiiTolerancePresetId = 'cpiii-1sec'
): string {
  const spec = CPIII_TOLERANCE_PRESETS[preset]
  const passedCount = stations.filter((s) => s.passed).length
  const lines: string[] = [
    `# ${projectName} — 外业测站多测回限差检核报告`,
    '',
    `- **执行标准**：${spec.labelZh}（${spec.standardRef}）`,
    `- **测站总数**：${stations.length} 站（合格 ${passedCount} 站，超限 ${stations.length - passedCount} 站）`,
    `- **限差指标**：半测回归零差 ≤ ${spec.maxHalfRoundZeroClosureArcSec}″ · 同测回 2C 互差 ≤ ${spec.maxTwoCSpreadArcSec}″ · 指标差互差 ≤ ${spec.maxIndexSpreadArcSec}″ · 测回方向较差 ≤ ${spec.maxDirectionSpreadArcSec}″ · 测回平距较差 ≤ ${spec.maxDistanceSpreadMm} mm`,
    '',
    '## 一、测站外业限差汇总表',
    '',
    '| 序号 | 测站 | 原始文件 | 仪器 | 测回数 | 方向数 | 半测回归零差(″) | 2C互差(″) | 指标差互差(″) | 方向较差(″) | 距离较差(mm) | 结论 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...stations.map((st, idx) =>
      `| ${idx + 1} | ${st.stationId} | ${st.fileName} | ${st.instrumentModel ?? '—'} | ${st.observedRounds} | ${st.observedDirections} | ${st.maxHalfRoundZeroClosureArcSec.toFixed(2)} | ${st.maxTwoCSpreadArcSec.toFixed(2)} | ${st.maxIndexSpreadArcSec.toFixed(2)} | ${st.maxDirectionSpreadArcSec.toFixed(2)} | ${st.maxDistanceSpreadMm.toFixed(2)} | ${st.passed ? '合格' : '超限'} |`
    ),
    '',
    '## 二、各测站归算方向与平距中数明细',
    ''
  ]
  for (const st of stations) {
    lines.push(`### 测站 ${st.stationId}（${st.fileName} · 零方向 ${st.zeroTargetId}）`)
    lines.push('')
    lines.push('| 目标点号 | 测回数 | 归零方向中数 | 平距中数 (m) | 斜距中数 (m) | 高差中数 (m) | 平均2C (″) | 方向较差 (″) | 平距较差 (mm) |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const t of st.targets) {
      lines.push(
        `| ${t.targetId} | ${t.roundsObserved} | ${t.meanDirectionDisplayDms} | ${t.meanHorizontalDistanceM.toFixed(4)} | ${t.meanSlopeDistanceM.toFixed(4)} | ${t.meanHeightDiffM.toFixed(4)} | ${t.meanTwoCArcSec.toFixed(2)} | ${t.directionSpreadArcSec.toFixed(2)} | ${t.horizontalDistanceSpreadMm.toFixed(2)} |`
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}
