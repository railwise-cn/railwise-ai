/**
 * Universal Surveying Fieldbook & Adjustment Format Importer
 *
 * Zero-friction native ingestion for mainstream domestic surveying formats:
 * - COSA Plane (.in2) & COSA Leveling (.in1) with automatic UTF-8 / GB18030 decoding
 * - Leica TPS Multi-Round (.suc) -> Simultaneous Plane + Trigonometric Height extraction
 * - Trimble DiNi03 Digital Level (.dat / .m5, both M5 pipe format & ASCII STN/BS/FS format, BF/BFFB/aBFFB + Station QC)
 * - Leica GSI-8 / GSI-16 (.gsi, both DNA03/LS15 Digital Level & TPS Total Station multi-round)
 * - Sokkia / Topcon (.sdr) & Carlson / TDS (.rw5 / .raw)
 * - South CASS (.dat) 5-column & companion coordinate/elevation tables (.txt/.csv/.xyo)
 * - Multi-sheet Excel (.xlsx) & CSV fieldbooks (tolerant of merged title banners & formulas)
 */

import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import {
  HEIGHT_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'
import {
  RHO_ARCSEC,
  reduceTrigonometricHeightDiff,
  wrapPositiveRad,
  wrapSignedRad,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'
import {
  CPIII_TOLERANCE_PRESETS,
  isCpiiiMultiRoundSuc,
  parseCpiiiSucStation,
  radiansToCosaDms,
  radiansToDisplayDms,
  type CpiiiRoundCheck,
  type CpiiiStationCheckResult,
  type CpiiiTargetReduction,
  type CpiiiTolerancePresetId
} from './survey-cpiii-suc.js'
import { lexLeicaGsi } from './survey-leica-gsi-lexer.js'
import { mergeSplitGroupStationDirections } from './survey-hsr-precheck-and-trig.js'

export type DigitalLevelStationCheck = Readonly<{
  stationIndex: number
  backsightId: string
  foresightId: string
  mode: 'BF' | 'BFFB' | 'aBFFB' | 'cumulative'
  backsightDistM: number
  foresightDistM: number
  sightImbalanceM: number
  cumulativeImbalanceM: number
  backsightReadingDiffMm?: number
  foresightReadingDiffMm?: number
  heightDiffDiscrepancyMm?: number
  meanDeltaHeightM: number
  passed: boolean
  exceededChecks: string[]
}>

export type LevelingFileQcSummary = Readonly<{
  fileName: string
  instrumentType: string
  stationCount: number
  passedStationCount: number
  totalRouteLengthKm: number
  maxSightLengthM: number
  maxSightImbalanceM: number
  maxCumulativeImbalanceM: number
  maxHeightDiffDiscrepancyMm: number
  passed: boolean
  stations: DigitalLevelStationCheck[]
}>

export type DxfControlPoint = Readonly<{
  id: string
  /** Northing X (m) in NE mode (CAD Y), or CAD X in EN mode */
  x: number
  /** Easting Y (m) in NE mode (CAD X), or CAD Y in EN mode */
  y: number
  height?: number
  layer: string
  sourceEntity: 'POINT' | 'INSERT'
  blockName?: string
}>

export type DxfCenterlineSegment = Readonly<
  | {
      kind: 'line'
      layer: string
      startX: number
      startY: number
      endX: number
      endY: number
      lengthM: number
    }
  | {
      kind: 'arc'
      layer: string
      startX: number
      startY: number
      endX: number
      endY: number
      centerX: number
      centerY: number
      radiusM: number
      lengthM: number
      turnDirection: 'left' | 'right'
      bulge?: number
    }
>

export type DxfCrossSectionPolyline = Readonly<{
  id: string
  layer: string
  closed: boolean
  vertices: ReadonlyArray<{ x: number; y: number; bulge: number }>
  segments: DxfCenterlineSegment[]
}>

export type ParsedDxfEngineering = Readonly<{
  fileName: string
  axisOrder: 'NE' | 'EN'
  layers: string[]
  controlPoints: DxfControlPoint[]
  centerlineSegments: DxfCenterlineSegment[]
  crossSections: DxfCrossSectionPolyline[]
  textAnnotations: Array<{ text: string; x: number; y: number; layer: string }>
}>

export type UniversalSurveyBundle = {
  detectedFormats: string[]
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
  seedCoordinates: Map<string, { x: number; y: number }>
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
  tpsStationChecks: CpiiiStationCheckResult[]
  levelingFileChecks: LevelingFileQcSummary[]
  dxfEngineering?: ParsedDxfEngineering[]
  headerPriors?: {
    directionSigmaArcSec?: number
    distanceFixedMm?: number
    distancePpm?: number
  }
  warnings: string[]
}

/** Smart UTF-8 / GB18030 decoder for Windows & Unix Chinese surveying files. */
export function decodeChineseSurveyText(raw: Buffer | Uint8Array): string {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/** Parse COSA packed D.MMSSs (e.g. 262.4810213 -> 262°48′10.213″) or explicit DMS / decimal degrees into radians. */
export function parseFlexibleAngleToRadians(
  raw: string | number,
  mode: 'cosa-dms' | 'auto-dms-or-deg' | 'decimal-deg' | 'gon' | 'rad' = 'cosa-dms'
): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    if (mode === 'rad') return raw
    if (mode === 'gon') return (raw * Math.PI) / 200
    if (mode === 'decimal-deg') return (raw * Math.PI) / 180
    return parseFlexibleAngleToRadians(String(raw), mode)
  }
  const s = raw.trim()
  if (!s) return null

  // Explicit DMS symbols: 123°45′12.3″ or 123-45-12.3 or 123:45:12.3
  const dmsMatch = s.match(/^([+-])?(\d+)[°dD:\-\s]+(\d{1,2})[′'mM:\-\s]+(\d{1,2}(?:\.\d+)?)[″"sS]?$/)
  if (dmsMatch) {
    const sign = dmsMatch[1] === '-' ? -1 : 1
    const deg = Number(dmsMatch[2])
    const min = Number(dmsMatch[3])
    const sec = Number(dmsMatch[4])
    if (min >= 60 || sec >= 60) return null
    return sign * ((deg + min / 60 + sec / 3_600) * Math.PI) / 180
  }

  const num = Number(s)
  if (!Number.isFinite(num)) return null
  if (mode === 'rad') return num
  if (mode === 'gon') return (num * Math.PI) / 200
  if (mode === 'decimal-deg') return (num * Math.PI) / 180

  // Packed D.MMSSssss
  const sign = num < 0 ? -1 : 1
  const absStr = s.replace(/^[+-]/, '')
  const [degPart, fracPart = ''] = absStr.split('.')
  const deg = Number(degPart)
  const padded = fracPart.padEnd(4, '0')
  const min = Number(padded.slice(0, 2))
  const secStr = `${padded.slice(2, 4)}.${padded.slice(4)}`
  const sec = Number(secStr)
  if (min < 60 && sec < 60) {
    return sign * ((deg + min / 60 + sec / 3_600) * Math.PI) / 180
  }
  if (mode === 'auto-dms-or-deg') {
    return (num * Math.PI) / 180
  }
  return null
}

function stripInlineComment(line: string): string {
  return line
    .replace(/\s*(?:\/\/|;|!|#).*$/, '')
    .trim()
}

function splitSurveyTokens(line: string): string[] {
  if (line.includes(',') || line.includes('，')) {
    return line.split(/[,，]/).map((t) => t.trim())
  }
  return line.trim().split(/\s+/)
}

// ======================= 1. COSA .in2 Parser =======================

export function isLikelyCosaIn2Text(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map(stripInlineComment)
    .filter(Boolean)
  if (lines.length < 3) return false
  return lines.some((l) => /[,，\s][LSJA][,，\s]/i.test(l))
}

export function parseUniversalCosaIn2(fileName: string, text: string): {
  knownPoints: PlaneKnownPoint[]
  observations: PlaneObservationInput[]
  priors?: { directionSigmaArcSec: number; distanceFixedMm: number; distancePpm: number }
} {
  const knownPoints: PlaneKnownPoint[] = []
  const rawObs: Array<PlaneObservationInput & { rawOrder: number }> = []
  let priors: { directionSigmaArcSec: number; distanceFixedMm: number; distancePpm: number } | undefined
  let currentStation: string | null = null
  let obsCounter = 0

  const lines = text.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const cleaned = stripInlineComment(lines[idx] ?? '')
    if (!cleaned || /^[-=]+$/.test(cleaned) || /^\[.*\]$/.test(cleaned)) continue
    const tokens = splitSurveyTokens(cleaned).filter((t) => t.length > 0)
    if (tokens.length === 0) continue

    // Header line: m_beta, a, b (3 positive numbers before any station/known points)
    if (!priors && knownPoints.length === 0 && currentStation === null && tokens.length === 3) {
      const n0 = Number(tokens[0])
      const n1 = Number(tokens[1])
      const n2 = Number(tokens[2])
      if (
        Number.isFinite(n0) &&
        Number.isFinite(n1) &&
        Number.isFinite(n2) &&
        n0 > 0 &&
        n0 <= 60 &&
        n1 >= 0 &&
        n1 <= 50 &&
        n2 >= 0 &&
        n2 <= 50
      ) {
        priors = { directionSigmaArcSec: n0, distanceFixedMm: n1, distancePpm: n2 }
        continue
      }
    }

    // Single-token station header
    if (tokens.length === 1) {
      currentStation = tokens[0]!
      continue
    }

    // Combined COSA 1-line station + backsight: "ST1 BS1, L, 0"
    if (tokens.length === 3 && /\s+/.test(tokens[0]!) && /^[LSJA]$/i.test(tokens[1]!)) {
      const pair = tokens[0]!.split(/\s+/)
      if (pair.length === 2) {
        currentStation = pair[0]!
        tokens[0] = pair[1]!
      }
    }

    // 4-token explicit observation: "station, target, A/S/L, val" or "backsight, target, J, val"
    if (tokens.length === 4 && /^[LSJA]$/i.test(tokens[2]!)) {
      const code = tokens[2]!.toUpperCase()
      if (code === 'J' && currentStation) {
        const ang = parseFlexibleAngleToRadians(tokens[3]!, 'cosa-dms')
        if (ang !== null) {
          obsCounter += 1
          rawObs.push({
            id: `${fileName}:obs:${obsCounter}`,
            type: 'angle',
            station: currentStation,
            backsight: tokens[0]!,
            target: tokens[1]!,
            value: wrapPositiveRad(ang),
            sourceFile: fileName,
            sourceLine: idx + 1,
            rawOrder: obsCounter
          })
        }
        continue
      }
      if (code === 'A' || code === 'S' || code === 'L') {
        const st = tokens[0]!
        const tgt = tokens[1]!
        if (code === 'S') {
          const d = Number(tokens[3])
          if (Number.isFinite(d) && d > 0) {
            obsCounter += 1
            rawObs.push({
              id: `${fileName}:obs:${obsCounter}`,
              type: 'distance',
              station: st,
              target: tgt,
              value: d,
              sourceFile: fileName,
              sourceLine: idx + 1,
              rawOrder: obsCounter
            })
          }
        } else {
          const rad = parseFlexibleAngleToRadians(tokens[3]!, 'cosa-dms')
          if (rad !== null) {
            obsCounter += 1
            rawObs.push({
              id: `${fileName}:obs:${obsCounter}`,
              type: code === 'A' ? 'azimuth' : 'direction',
              station: st,
              target: tgt,
              value: wrapPositiveRad(rad),
              sourceFile: fileName,
              sourceLine: idx + 1,
              rawOrder: obsCounter
            })
          }
        }
        continue
      }
    }

    // Standard 3-token observation inside station block: "target, L/S/A/J, value"
    if (tokens.length >= 3 && /^[LSJA]$/i.test(tokens[1]!) && currentStation) {
      const target = tokens[0]!
      const code = tokens[1]!.toUpperCase()
      const valStr = tokens[2]!
      if (target === currentStation) continue
      if (code === 'S') {
        const dist = Number(valStr)
        // Skip COSA "S, 0" known-edge marker
        if (Number.isFinite(dist) && dist > 0) {
          obsCounter += 1
          rawObs.push({
            id: `${fileName}:obs:${obsCounter}`,
            type: 'distance',
            station: currentStation,
            target,
            value: dist,
            sourceFile: fileName,
            sourceLine: idx + 1,
            rawOrder: obsCounter
          })
        }
      } else if (code === 'L' || code === 'A') {
        const rad = parseFlexibleAngleToRadians(valStr, 'cosa-dms')
        if (rad !== null) {
          obsCounter += 1
          rawObs.push({
            id: `${fileName}:obs:${obsCounter}`,
            type: code === 'A' ? 'azimuth' : 'direction',
            station: currentStation,
            target,
            value: wrapPositiveRad(rad),
            sourceFile: fileName,
            sourceLine: idx + 1,
            rawOrder: obsCounter
          })
        }
      } else if (code === 'J' && target.includes('-')) {
        const [bs, fs] = target.split('-').map((s) => s.trim())
        const rad = parseFlexibleAngleToRadians(valStr, 'cosa-dms')
        if (bs && fs && rad !== null) {
          obsCounter += 1
          rawObs.push({
            id: `${fileName}:obs:${obsCounter}`,
            type: 'angle',
            station: currentStation,
            backsight: bs,
            target: fs,
            value: wrapPositiveRad(rad),
            sourceFile: fileName,
            sourceLine: idx + 1,
            rawOrder: obsCounter
          })
        }
      }
      continue
    }

    // Known point line: "id, X, Y [, H]" (before station blocks)
    if (currentStation === null && tokens.length >= 3) {
      const x = Number(tokens[1])
      const y = Number(tokens[2])
      const h = tokens[3] !== undefined ? Number(tokens[3]) : undefined
      if (Number.isFinite(x) && Number.isFinite(y)) {
        knownPoints.push({
          id: tokens[0]!,
          x,
          y,
          ...(h !== undefined && Number.isFinite(h) ? { height: h } : {})
        })
      }
    }
  }

  // Zero-reduce non-zero initial backsight directions per station so all stations follow standard COSA circle origin
  const stationFirstDir = new Map<string, number>()
  for (const o of rawObs) {
    if (o.type === 'direction' && !stationFirstDir.has(o.station)) {
      stationFirstDir.set(o.station, o.value)
    }
  }
  const observations: PlaneObservationInput[] = rawObs.map(({ rawOrder: _r, ...o }) => {
    if (o.type !== 'direction') return o
    const zeroVal = stationFirstDir.get(o.station) ?? 0
    return { ...o, value: wrapPositiveRad(o.value - zeroVal) }
  })

  return { knownPoints, observations, ...(priors ? { priors } : {}) }
}

// ======================= 2. Zero-Config COSA .in1 Parser =======================

export function isLikelyCosaIn1Text(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map(stripInlineComment)
    .filter((l) => l && !/^[-=]+$/.test(l) && !/^\[.*\]$/.test(l))
  if (lines.length < 2) return false
  let twoColCount = 0
  let fourColCount = 0
  for (const l of lines.slice(0, 20)) {
    const t = splitSurveyTokens(l)
    if (t.length === 2 && Number.isFinite(Number(t[1]))) twoColCount += 1
    if ((t.length === 4 || t.length === 5) && Number.isFinite(Number(t[2])) && Number.isFinite(Number(t[3]))) {
      fourColCount += 1
    }
  }
  return twoColCount >= 1 && fourColCount >= 1
}

export function parseUniversalCosaIn1(fileName: string, text: string): {
  benchmarks: HeightKnownBenchmark[]
  observations: HeightObservationInput[]
} {
  const benchmarks: HeightKnownBenchmark[] = []
  const observations: HeightObservationInput[] = []
  const lines = text.split(/\r?\n/)

  let pendingStationReading: { pointId: string; distM: number; val: number } | null = null
  let inStationBlock = false
  let obsCounter = 0

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? ''
    const isIndented = /^\s{2,}|\t/.test(rawLine)
    const cleaned = stripInlineComment(rawLine)
    if (!cleaned || /^[-=]+$/.test(cleaned) || /^\[.*\]$/.test(cleaned)) continue
    const tokens = splitSurveyTokens(cleaned).filter(Boolean)
    if (tokens.length === 0) continue

    // Skip optional numeric count header line (e.g. "3, 1, 0" or "1.0")
    if (
      idx < 3 &&
      benchmarks.length === 0 &&
      observations.length === 0 &&
      tokens.every((t) => Number.isFinite(Number(t))) &&
      (tokens.length === 1 || tokens.length === 3)
    ) {
      continue
    }

    // 4 or 5 tokens: "from, to, dh_m, length_km [, stationCount]"
    if (
      tokens.length >= 4 &&
      !Number.isFinite(Number(tokens[0])) &&
      Number.isFinite(Number(tokens[2])) &&
      Number.isFinite(Number(tokens[3]))
    ) {
      inStationBlock = false
      pendingStationReading = null
      const dh = Number(tokens[2])
      const rawLen = Number(tokens[3])
      // Heuristic: in COSA .in1, length is in km (typically 0.005 .. 50). If > 150, treat as metres -> km.
      const routeLengthKm = rawLen > 150 ? rawLen / 1_000 : Math.max(0.001, rawLen)
      const stCount = tokens[4] !== undefined && Number.isFinite(Number(tokens[4])) ? Math.round(Number(tokens[4])) : undefined
      obsCounter += 1
      observations.push({
        id: `${fileName}:hobs:${obsCounter}`,
        from: tokens[0]!,
        to: tokens[1]!,
        deltaHeightM: dh,
        routeLengthKm,
        ...(stCount ? { stationCount: stCount } : {}),
        mode: 'leveling',
        sourceFile: fileName,
        sourceLine: idx + 1
      })
      continue
    }

    // Indented 3-token CosaLevel station sight line: "  TP1, 15.4, 1.3334"
    if (inStationBlock && tokens.length === 3 && Number.isFinite(Number(tokens[1])) && Number.isFinite(Number(tokens[2]))) {
      const pt = tokens[0]!
      const distM = Math.abs(Number(tokens[1]))
      const val = Number(tokens[2])
      if (!pendingStationReading) {
        pendingStationReading = { pointId: pt, distM, val }
      } else {
        obsCounter += 1
        // CosaLevel station pair: backsight reading - foresight reading (or signed height diffs)
        const dh = pendingStationReading.val < 0 || val < 0 ? pendingStationReading.val + val : pendingStationReading.val - val
        observations.push({
          id: `${fileName}:hobs:${obsCounter}`,
          from: pendingStationReading.pointId,
          to: pt,
          deltaHeightM: dh,
          routeLengthKm: Math.max(0.002, (pendingStationReading.distM + distM) / 1_000),
          stationCount: 1,
          mode: 'leveling',
          sourceFile: fileName,
          sourceLine: idx + 1
        })
        pendingStationReading = null
      }
      continue
    }

    // 2 tokens: either Known Benchmark "BM01, 100.0000" OR CosaLevel station header "STN1, 0.0000"
    if (tokens.length === 2 && Number.isFinite(Number(tokens[1]))) {
      const hVal = Number(tokens[1])
      // Peek next non-empty line to see if it's a 3-column station sight
      const nextLine = lines.slice(idx + 1, idx + 4).map(stripInlineComment).find(Boolean)
      const nextTokens = nextLine ? splitSurveyTokens(nextLine) : []
      if (
        !isIndented &&
        hVal === 0 &&
        nextTokens.length === 3 &&
        Number.isFinite(Number(nextTokens[1])) &&
        Number.isFinite(Number(nextTokens[2]))
      ) {
        inStationBlock = true
        pendingStationReading = null
      } else {
        inStationBlock = false
        benchmarks.push({ id: tokens[0]!, height: hVal })
      }
    }
  }

  return { benchmarks, observations }
}

// ======================= 3. Trimble DiNi03 Digital Level (.dat / .m5) =======================

export function isTrimbleDiniText(text: string): boolean {
  return (
    /For\s+M5\s*\|/i.test(text) ||
    (/\|KD1\s+/i.test(text) && /\|(?:Rb|Rf|HD|Z)\s+/i.test(text)) ||
    (/^\s*BS\s+\S+\s+[+-]?\d+\.\d+/m.test(text) && /^\s*FS\s+\S+\s+[+-]?\d+\.\d+/m.test(text)) ||
    (/^\s*\S+\s+BS\s+[+-]?\d+\.\d+/m.test(text) && /^\s*\S+\s+FS\s+[+-]?\d+\.\d+/m.test(text))
  )
}

export function parseUniversalTrimbleDini(
  fileName: string,
  text: string,
  gradePreset: HeightGradePresetId = 'leveling-grade-2'
): {
  benchmarks: HeightKnownBenchmark[]
  observations: HeightObservationInput[]
  qc: LevelingFileQcSummary
} {
  const std = HEIGHT_GRADE_STANDARDS[gradePreset]
  const benchmarks: HeightKnownBenchmark[] = []
  const seenBm = new Set<string>()
  const stations: DigitalLevelStationCheck[] = []
  const rawStationHops: Array<{ from: string; to: string; dhM: number; distKm: number }> = []

  let cumImbalance = 0

  if (/For\s+M5\s*\||\|KD1\s+/i.test(text)) {
    // M5 pipe-delimited DiNi03 format
    type Shot = { kind: 'Rb' | 'Rf'; pointId: string; readingM: number; distM: number }
    let buffer: Shot[] = []

    const flushStationBuffer = (): void => {
      if (buffer.length < 2) {
        buffer = []
        return
      }
      const bShots = buffer.filter((s) => s.kind === 'Rb')
      const fShots = buffer.filter((s) => s.kind === 'Rf')
      if (bShots.length >= 1 && fShots.length >= 1) {
        const bsId = bShots[0]!.pointId
        const fsId = fShots[fShots.length - 1]!.pointId
        const bsDist = bShots.reduce((s, x) => s + x.distM, 0) / bShots.length
        const fsDist = fShots.reduce((s, x) => s + x.distM, 0) / fShots.length
        const imb = bsDist - fsDist
        cumImbalance += imb

        let meanDh = 0
        let bsDiffMm: number | undefined
        let fsDiffMm: number | undefined
        let dhDiscMm: number | undefined
        let mode: DigitalLevelStationCheck['mode'] = 'BF'

        if (bShots.length >= 2 && fShots.length >= 2) {
          mode = buffer[0]!.kind === 'Rf' ? 'aBFFB' : 'BFFB'
          const dh1 = bShots[0]!.readingM - fShots[0]!.readingM
          const dh2 = bShots[1]!.readingM - fShots[1]!.readingM
          meanDh = 0.5 * (dh1 + dh2)
          bsDiffMm = Math.abs(bShots[0]!.readingM - bShots[1]!.readingM) * 1_000
          fsDiffMm = Math.abs(fShots[0]!.readingM - fShots[1]!.readingM) * 1_000
          dhDiscMm = Math.abs(dh1 - dh2) * 1_000
        } else {
          meanDh = bShots[0]!.readingM - fShots[0]!.readingM
        }

        const exceeded: string[] = []
        if (Math.max(bsDist, fsDist) > std.maxSightLengthM) {
          exceeded.push(`视线长 ${Math.max(bsDist, fsDist).toFixed(2)}m > ${std.maxSightLengthM}m`)
        }
        if (Math.abs(imb) > std.maxSightImbalanceM) {
          exceeded.push(`前后视距差 ${Math.abs(imb).toFixed(2)}m > ${std.maxSightImbalanceM}m`)
        }
        if (Math.abs(cumImbalance) > std.maxCumulativeImbalanceM) {
          exceeded.push(`累积视距差 ${Math.abs(cumImbalance).toFixed(2)}m > ${std.maxCumulativeImbalanceM}m`)
        }
        if (dhDiscMm !== undefined && dhDiscMm > std.maxStationHeightDiffDiscrepancyMm) {
          exceeded.push(`两次高差之差 ${dhDiscMm.toFixed(2)}mm > ${std.maxStationHeightDiffDiscrepancyMm}mm`)
        }

        stations.push({
          stationIndex: stations.length + 1,
          backsightId: bsId,
          foresightId: fsId,
          mode,
          backsightDistM: bsDist,
          foresightDistM: fsDist,
          sightImbalanceM: imb,
          cumulativeImbalanceM: cumImbalance,
          ...(bsDiffMm !== undefined ? { backsightReadingDiffMm: bsDiffMm } : {}),
          ...(fsDiffMm !== undefined ? { foresightReadingDiffMm: fsDiffMm } : {}),
          ...(dhDiscMm !== undefined ? { heightDiffDiscrepancyMm: dhDiscMm } : {}),
          meanDeltaHeightM: meanDh,
          passed: exceeded.length === 0,
          exceededChecks: exceeded
        })
        rawStationHops.push({
          from: bsId,
          to: fsId,
          dhM: meanDh,
          distKm: Math.max(0.001, (bsDist + fsDist) / 1_000)
        })
      }
      buffer = []
    }

    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('|')) continue
      const cells = line.split('|').map((c) => c.trim())
      const kd1 = cells.find((c) => c.startsWith('KD1'))
      const rb = cells.find((c) => c.startsWith('Rb'))
      const rf = cells.find((c) => c.startsWith('Rf'))
      const hd = cells.find((c) => c.startsWith('HD'))
      const zCell = cells.find((c) => /^Z\s+[+-]?\d/.test(c))

      const ptTokens = kd1 ? kd1.replace(/^KD1\s+/, '').trim().split(/\s+/) : []
      const pointId = ptTokens[0] || ''

      // Benchmark elevation line (has Z and no Rb/Rf staff reading, or explicit start benchmark)
      if (pointId && zCell && !rb && !rf && !/^(?:Start-Line|End-Line|Cont-Line)$/i.test(pointId)) {
        const zMatch = zCell.match(/^Z\s+([+-]?\d+(?:\.\d+)?)/)
        if (zMatch && !seenBm.has(pointId)) {
          seenBm.add(pointId)
          benchmarks.push({ id: pointId, height: Number(zMatch[1]) })
        }
        continue
      }

      if (/End-Line/i.test(line)) {
        flushStationBuffer()
        cumImbalance = 0
        continue
      }

      if (pointId && (rb || rf)) {
        const kind: 'Rb' | 'Rf' = rb ? 'Rb' : 'Rf'
        const rMatch = (rb ?? rf)!.match(/^R[bf]\s+([+-]?\d+(?:\.\d+)?)/)
        const hdMatch = hd?.match(/^HD\s+([+-]?\d+(?:\.\d+)?)/)
        if (rMatch) {
          const shot: Shot = {
            kind,
            pointId,
            readingM: Number(rMatch[1]),
            distM: hdMatch ? Math.abs(Number(hdMatch[1])) : 25
          }
          // Flush when starting a new station (e.g. previous buffer already has >=1 Rb & >=1 Rf and point transitions)
          if (
            buffer.length >= 4 ||
            (buffer.length === 2 &&
              buffer[0]!.kind === 'Rb' &&
              buffer[1]!.kind === 'Rf' &&
              kind === 'Rb' &&
              pointId === buffer[1]!.pointId)
          ) {
            flushStationBuffer()
          }
          buffer.push(shot)
          if (buffer.length === 4) {
            flushStationBuffer()
          }
        }
      }
    }
    flushStationBuffer()
  } else {
    // ASCII keyword DiNi format: supports both "BS <pt> <reading> <dist>" and "<pt> BS <reading> <dist>"
    let pendingBs: { id: string; reading: number; dist: number } | null = null
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim().split(/\s+/)
      if (t.length < 3) continue
      const kw0 = t[0]!.toUpperCase()
      const kw1 = t[1]!.toUpperCase()
      if ((kw0 === 'BM' || kw0 === 'KNOWN') && Number.isFinite(Number(t[2])) && !seenBm.has(t[1]!)) {
        seenBm.add(t[1]!)
        benchmarks.push({ id: t[1]!, height: Number(t[2]) })
      } else if ((kw1 === 'Z' || kw1 === 'BM') && Number.isFinite(Number(t[2])) && !seenBm.has(t[0]!)) {
        seenBm.add(t[0]!)
        benchmarks.push({ id: t[0]!, height: Number(t[2]) })
      } else if (kw0 === 'BS' && Number.isFinite(Number(t[2]))) {
        pendingBs = { id: t[1]!, reading: Number(t[2]), dist: Number(t[3] ?? 25) }
      } else if (kw1 === 'BS' && Number.isFinite(Number(t[2]))) {
        pendingBs = { id: t[0]!, reading: Number(t[2]), dist: Number(t[3] ?? 25) }
      } else if ((kw0 === 'FS' || kw1 === 'FS') && pendingBs && Number.isFinite(Number(t[2]))) {
        const fsId = kw0 === 'FS' ? t[1]! : t[0]!
        const fsReading = Number(t[2])
        const fsDist = Number(t[3] ?? 25)
        const dh = pendingBs.reading - fsReading
        const imb = pendingBs.dist - fsDist
        cumImbalance += imb
        const exceeded: string[] = []
        if (Math.abs(imb) > std.maxSightImbalanceM) {
          exceeded.push(`前后视距差 ${Math.abs(imb).toFixed(2)}m > ${std.maxSightImbalanceM}m`)
        }
        stations.push({
          stationIndex: stations.length + 1,
          backsightId: pendingBs.id,
          foresightId: fsId,
          mode: 'BF',
          backsightDistM: pendingBs.dist,
          foresightDistM: fsDist,
          sightImbalanceM: imb,
          cumulativeImbalanceM: cumImbalance,
          meanDeltaHeightM: dh,
          passed: exceeded.length === 0,
          exceededChecks: exceeded
        })
        rawStationHops.push({
          from: pendingBs.id,
          to: fsId,
          dhM: dh,
          distKm: Math.max(0.001, (pendingBs.dist + fsDist) / 1_000)
        })
        pendingBs = null
      }
    }
  }

  // Collapse intermediate turning points (TP / ZP / numeric turning points observed exactly twice in sequence) into clean benchmark-to-benchmark sections!
  const observations = collapseTurningPointsIntoSections(fileName, rawStationHops, seenBm)

  const qc: LevelingFileQcSummary = {
    fileName,
    instrumentType: 'Trimble DiNi03 电子水准仪',
    stationCount: stations.length,
    passedStationCount: stations.filter((s) => s.passed).length,
    totalRouteLengthKm: rawStationHops.reduce((s, h) => s + h.distKm, 0),
    maxSightLengthM: stations.reduce((m, s) => Math.max(m, s.backsightDistM, s.foresightDistM), 0),
    maxSightImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.sightImbalanceM)), 0),
    maxCumulativeImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.cumulativeImbalanceM)), 0),
    maxHeightDiffDiscrepancyMm: stations.reduce((m, s) => Math.max(m, s.heightDiffDiscrepancyMm ?? 0), 0),
    passed: stations.every((s) => s.passed),
    stations
  }

  return { benchmarks, observations, qc }
}

function isTurningPointName(id: string, knownSet: ReadonlySet<string>): boolean {
  if (knownSet.has(id)) return false
  return /^(?:(?:TP|ZP|ZD|CP_TP)[-_]?\d*|\d+)$/i.test(id)
}

function collapseTurningPointsIntoSections(
  fileName: string,
  hops: ReadonlyArray<{ from: string; to: string; dhM: number; distKm: number }>,
  knownSet: ReadonlySet<string>
): HeightObservationInput[] {
  if (hops.length === 0) return []
  // Count degree of each point to only collapse simple pass-through turning points
  const degree = new Map<string, number>()
  for (const h of hops) {
    degree.set(h.from, (degree.get(h.from) ?? 0) + 1)
    degree.set(h.to, (degree.get(h.to) ?? 0) + 1)
  }

  const sections: HeightObservationInput[] = []
  let accFrom = hops[0]!.from
  let accDh = 0
  let accDistKm = 0
  let accStations = 0

  for (let i = 0; i < hops.length; i += 1) {
    const h = hops[i]!
    if (accStations === 0) accFrom = h.from
    accDh += h.dhM
    accDistKm += h.distKm
    accStations += 1

    const nextHop = hops[i + 1]
    const canContinueThroughTp =
      nextHop &&
      nextHop.from === h.to &&
      isTurningPointName(h.to, knownSet) &&
      (degree.get(h.to) ?? 0) === 2

    if (!canContinueThroughTp) {
      sections.push({
        id: `${fileName}:sec:${sections.length + 1}`,
        from: accFrom,
        to: h.to,
        deltaHeightM: accDh,
        routeLengthKm: accDistKm,
        stationCount: accStations,
        mode: 'leveling',
        sourceFile: fileName
      })
      accDh = 0
      accDistKm = 0
      accStations = 0
    }
  }
  return sections
}

// ======================= 4. Leica GSI-8 / GSI-16 Dual Parser =======================

export function isLeicaGsiText(text: string): boolean {
  return /^\*?(?:11|41)\d{2,4}[+-]/m.test(text)
}

function decodeLeicaWordValue(dataField: string, unitDigit: string): number {
  const rawNum = Number(dataField)
  if (!Number.isFinite(rawNum)) return Number.NaN
  // Leica GSI unit digit (pos 6, 0-based index 5 of word header before +/-):
  // '0': metre (last 3 digits = mm -> /1000)
  // '1': feet
  // '2': 400 gon (/100000)
  // '3': 360 decimal deg (/100000)
  // '4': 360 DMS packed DDDMMSSs (/100000 -> DDD.MMSSs)
  // '5': mil
  // '6': metre (1/10 mm -> /10000)
  // '8': metre (1/100 mm = 0.01 mm -> /100000, DNA03 high precision!)
  switch (unitDigit) {
    case '0':
      return rawNum / 1_000
    case '1':
      return (rawNum / 1_000) * 0.3048
    case '6':
      return rawNum / 10_000
    case '8':
      return rawNum / 100_000
    case '2':
      return ((rawNum / 100_000) * Math.PI) / 200
    case '3':
      return ((rawNum / 100_000) * Math.PI) / 180
    case '4': {
      // GSI-8 packs 8 digits as DDDMMSSs (/100_000 -> DDD.MMSSs); GSI-16 uses
      // 16-digit fields where the leading 8 significant digits follow the same
      // DMS packing with trailing sub-tenth-second digits.
      const digits = dataField.replace(/^[+-]/, '')
      const scale = digits.length >= 12 ? 10 ** (digits.length - 3) : 100_000
      const packed = rawNum / scale
      return parseFlexibleAngleToRadians(packed, 'cosa-dms') ?? Number.NaN
    }
    case '5':
      return ((rawNum / 10_000) * (2 * Math.PI)) / 6400
    default:
      return dataField.includes('.') ? rawNum : rawNum / 1_000
  }
}

/**
 * Decode Leica GSI point ID (WI 11 / WI 42). Strips GSI-8/GSI-16 zero-padding
 * before alphanumeric names (e.g. "+0000BM01" -> "BM01"), while preserving
 * significant leading zeros on compact zero-prefixed point IDs (e.g. "+0012" -> "0012").
 */
function decodeGsiPointId(rawData: string, fallback = ''): string {
  const unsigned = rawData.replace(/^[+-]/, '')
  if (!unsigned) return fallback
  // Alphanumeric IDs like 0000BM01 or 000000000000CP01: strip pure leading zero padding.
  if (/[A-Za-z_-]/.test(unsigned)) {
    return unsigned.replace(/^0+/, '') || fallback
  }
  // Standard 8-char or 16-char fixed-width numeric GSI zero padding: strip padding zeros.
  if ((unsigned.length === 8 || unsigned.length === 16) && unsigned.startsWith('0000')) {
    return unsigned.replace(/^0+/, '') || '0'
  }
  // Compact numeric IDs (e.g. "+0012", "+0325"): preserve significant leading zeros!
  return unsigned || fallback
}

type GsiWord = { wi: string; unitDigit: string; sign: string; rawData: string }

const THREE_DIGIT_GSI_WIS = new Set(['331', '332', '333', '335', '336', '390', '391', '392', '573', '574'])

function parseGsiLineWords(line: string): GsiWord[] {
  const words: GsiWord[] = []
  const tokens = line.trim().replace(/^\*/, '').split(/\s+/)
  for (const tok of tokens) {
    const m = tok.match(/^(\d{2})([\d.]{4})([+-])(\S+)$/)
    if (m) {
      const prefix6 = `${m[1]!}${m[2]!}`
      const wi3 = prefix6.slice(0, 3)
      const isThreeDigit = THREE_DIGIT_GSI_WIS.has(wi3)
      words.push({
        wi: isThreeDigit ? wi3 : m[1]!,
        unitDigit: prefix6[5] ?? '.',
        sign: m[3]!,
        rawData: `${m[3]!}${m[4]!}`
      })
    }
  }
  return words
}

export function parseUniversalLeicaGsi(
  fileName: string,
  text: string,
  planePreset: PlaneGradePresetId = 'cpiii-1sec',
  heightPreset: HeightGradePresetId = 'leveling-grade-2'
): {
  kind: 'leveling' | 'tps'
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
  tpsStationChecks: CpiiiStationCheckResult[]
  levelingQc?: LevelingFileQcSummary
} {
  // Prefer the strict physical Leica GSI-8 / GSI-16 lexer; fall back to tolerant
  // line tokenization only when vendor exports contain non-standard compact word widths.
  const lexed = lexLeicaGsi(text)
  type ParsedGsiLine = { lineNo: number; words: GsiWord[] }
  const parsedLinesWithNo: ParsedGsiLine[] = lexed.state === 'lexed'
    ? lexed.records
        .map((rec) => ({
          lineNo: rec.line,
          words: rec.words
            .filter((w): w is Extract<typeof w, { kind: 'standard' }> => w.kind === 'standard')
            .map((w) => {
              const prefix6 = `${w.wi}${w.information}`
              const wi3 = prefix6.slice(0, 3)
              const isThreeDigit = THREE_DIGIT_GSI_WIS.has(wi3)
              return {
                wi: isThreeDigit ? wi3 : w.wi,
                unitDigit: prefix6[5] ?? '.',
                sign: w.sign,
                rawData: `${w.sign}${w.rawData}`
              }
            })
        }))
        .filter((entry) => entry.words.length > 0)
    : text
        .split(/\r?\n/)
        .map((rawLine, idx) => ({ lineNo: idx + 1, words: parseGsiLineWords(rawLine.trim()) }))
        .filter((entry) => entry.words.length > 0)
  const parsedLines = parsedLinesWithNo.map((entry) => entry.words)

  // Detect DNA03 / LS15 digital leveling: explicit staff readings (WI331/332/335/336),
  // or cumulative elevation records (WI83 without TPS angles/slope-distance/XY coordinates).
  // Never hijack TPS files containing angular observations (WI21/WI22).
  const hasTpsAngularObs = parsedLines.some((words) =>
    words.some((w) => w.wi === '21' || w.wi === '22')
  )
  const hasLevelingStaffReading = parsedLines.some((words) =>
    words.some((w) => /^33[1256]$/.test(w.wi))
  )
  const hasCumulativeLevelingLine = parsedLines.some((words) => {
    if (!words.some((w) => w.wi === '83')) return false
    return !words.some((w) => w.wi === '21' || w.wi === '22' || w.wi === '31' || w.wi === '81' || w.wi === '82')
  })
  const isLeveling = !hasTpsAngularObs && (hasLevelingStaffReading || hasCumulativeLevelingLine)

  if (isLeveling) {
    const std = HEIGHT_GRADE_STANDARDS[heightPreset]
    const benchmarks: HeightKnownBenchmark[] = []
    const stations: DigitalLevelStationCheck[] = []
    const hops: Array<{ from: string; to: string; dhM: number; distKm: number }> = []
    const seenBm = new Set<string>()
    let cumImb = 0

    type StaffShot = { kind: 'B' | 'F'; pt: string; reading: number; dist: number }
    let shotBuf: StaffShot[] = []
    let lineStartPt: string | null = null
    let prevCumH: number | null = null
    let prevCumDist = 0

    const flushGsiShots = (): void => {
      const bs = shotBuf.filter((s) => s.kind === 'B')
      const fs = shotBuf.filter((s) => s.kind === 'F')
      if (bs.length >= 1 && fs.length >= 1) {
        const bsDist = bs.reduce((s, x) => s + x.dist, 0) / bs.length
        const fsDist = fs.reduce((s, x) => s + x.dist, 0) / fs.length
        const imb = bsDist - fsDist
        cumImb += imb
        const dh =
          bs.length >= 2 && fs.length >= 2
            ? 0.5 * (bs[0]!.reading - fs[0]!.reading + (bs[1]!.reading - fs[1]!.reading))
            : bs[0]!.reading - fs[0]!.reading
        const bsDiffMm =
          bs.length >= 2 && fs.length >= 2
            ? Math.abs(bs[0]!.reading - bs[1]!.reading) * 1_000
            : undefined
        const fsDiffMm =
          bs.length >= 2 && fs.length >= 2
            ? Math.abs(fs[0]!.reading - fs[1]!.reading) * 1_000
            : undefined
        const discMm =
          bs.length >= 2 && fs.length >= 2
            ? Math.abs(bs[0]!.reading - fs[0]!.reading - (bs[1]!.reading - fs[1]!.reading)) * 1_000
            : undefined
        const exceeded: string[] = []
        if (Math.abs(imb) > std.maxSightImbalanceM) {
          exceeded.push(`前后视距差 ${Math.abs(imb).toFixed(2)}m > ${std.maxSightImbalanceM}m`)
        }
        stations.push({
          stationIndex: stations.length + 1,
          backsightId: bs[0]!.pt,
          foresightId: fs[fs.length - 1]!.pt,
          mode: bs.length >= 2 && fs.length >= 2 ? (shotBuf[0]!.kind === 'F' ? 'aBFFB' : 'BFFB') : 'BF',
          backsightDistM: bsDist,
          foresightDistM: fsDist,
          sightImbalanceM: imb,
          cumulativeImbalanceM: cumImb,
          ...(bsDiffMm !== undefined ? { backsightReadingDiffMm: bsDiffMm } : {}),
          ...(fsDiffMm !== undefined ? { foresightReadingDiffMm: fsDiffMm } : {}),
          ...(discMm !== undefined ? { heightDiffDiscrepancyMm: discMm } : {}),
          meanDeltaHeightM: dh,
          passed: exceeded.length === 0,
          exceededChecks: exceeded
        })
        hops.push({
          from: bs[0]!.pt,
          to: fs[fs.length - 1]!.pt,
          dhM: dh,
          distKm: Math.max(0.001, (bsDist + fsDist) / 1_000)
        })
      }
      shotBuf = []
    }

    for (const words of parsedLines) {
      const w11 = words.find((w) => w.wi === '11')
      const ptId = w11 ? decodeGsiPointId(w11.rawData, '0') : ''
      const bWord = words.find((w) => w.wi === '331' || w.wi === '335')
      const fWord = words.find((w) => w.wi === '332' || w.wi === '336')
      const dWord = words.find((w) => w.wi === '32')
      const w83 = words.find((w) => w.wi === '83')
      const w574 = words.find((w) => w.wi === '574' || w.wi === '57')

      if (ptId && (bWord || fWord)) {
        const sw = (bWord ?? fWord)!
        const reading = decodeLeicaWordValue(sw.rawData, sw.unitDigit)
        const dist = dWord ? Math.abs(decodeLeicaWordValue(dWord.rawData, dWord.unitDigit)) : 25
        const kind: 'B' | 'F' = bWord ? 'B' : 'F'
        if (
          shotBuf.length === 4 ||
          (shotBuf.length === 2 && shotBuf[0]!.kind === 'B' && shotBuf[1]!.kind === 'F' && kind === 'B')
        ) {
          flushGsiShots()
        }
        shotBuf.push({ kind, pt: ptId, reading, dist })
        if (shotBuf.length === 4) flushGsiShots()
      } else if (ptId && w83) {
        const hVal = decodeLeicaWordValue(w83.rawData, w83.unitDigit)
        const cumDist = w574 ? Math.abs(decodeLeicaWordValue(w574.rawData, w574.unitDigit)) : prevCumDist + 50
        if (lineStartPt === null || prevCumH === null) {
          lineStartPt = ptId
          prevCumH = hVal
          prevCumDist = cumDist
          if (hVal !== 0 && !seenBm.has(ptId)) {
            seenBm.add(ptId)
            benchmarks.push({ id: ptId, height: hVal })
          }
        } else if (ptId !== lineStartPt) {
          const dh = hVal - prevCumH
          const segDistM = Math.max(5, cumDist - prevCumDist)
          hops.push({
            from: lineStartPt,
            to: ptId,
            dhM: dh,
            distKm: segDistM / 1_000
          })
          lineStartPt = ptId
          prevCumH = hVal
          prevCumDist = cumDist
        }
      }
    }
    flushGsiShots()

    const observations = collapseTurningPointsIntoSections(fileName, hops, seenBm)
    return {
      kind: 'leveling',
      planeKnownPoints: [],
      heightBenchmarks: benchmarks,
      planeObservations: [],
      heightObservations: observations,
      tpsStationChecks: [],
      levelingQc: {
        fileName,
        instrumentType: 'Leica DNA03 / LS15 数字水准仪',
        stationCount: Math.max(stations.length, observations.length),
        passedStationCount: stations.length ? stations.filter((s) => s.passed).length : observations.length,
        totalRouteLengthKm: observations.reduce((s, o) => s + (o.routeLengthKm ?? 0), 0),
        maxSightLengthM: stations.reduce((m, s) => Math.max(m, s.backsightDistM, s.foresightDistM), 0),
        maxSightImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.sightImbalanceM)), 0),
        maxCumulativeImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.cumulativeImbalanceM)), 0),
        maxHeightDiffDiscrepancyMm: stations.reduce((m, s) => Math.max(m, s.heightDiffDiscrepancyMm ?? 0), 0),
        passed: stations.every((s) => s.passed),
        stations
      }
    }
  }

  // Leica TPS Total Station GSI-8 / GSI-16
  const planeKnownPoints: PlaneKnownPoint[] = []
  const heightBenchmarks: HeightKnownBenchmark[] = []
  const planeObservations: PlaneObservationInput[] = []
  const heightObservations: HeightObservationInput[] = []
  const tpsStationChecks: CpiiiStationCheckResult[] = []

  type RawTpsShot = { lineNo: number; target: string; hz: number; vz?: number; sd?: number; hd?: number; th: number }
  const stationShots = new Map<string, { ih: number; shots: RawTpsShot[] }>()
  let currentStation = fileName.replace(/\.[^.]+$/, '')
  let currentIh = 0

  for (const { lineNo, words } of parsedLinesWithNo) {
    const w11 = words.find((w) => w.wi === '11')
    const w41 = words.find((w) => w.wi === '41')
    const w42 = words.find((w) => w.wi === '42')
    const w21 = words.find((w) => w.wi === '21')
    const w22 = words.find((w) => w.wi === '22')
    const w31 = words.find((w) => w.wi === '31')
    const w32 = words.find((w) => w.wi === '32')
    const w84 = words.find((w) => w.wi === '84') // Station Easting
    const w85 = words.find((w) => w.wi === '85') // Station Northing
    const w86 = words.find((w) => w.wi === '86') // Station Elevation
    const w87 = words.find((w) => w.wi === '87') // Target prism height
    const w88 = words.find((w) => w.wi === '88') // Instrument height
    const w81 = words.find((w) => w.wi === '81') // Target Easting
    const w82 = words.find((w) => w.wi === '82') // Target Northing
    const w83 = words.find((w) => w.wi === '83') // Target Elevation

    const ptId = w11 ? decodeGsiPointId(w11.rawData, 'PT') : ''

    // Station setup block: either explicit WI84/85/88 without WI21, or code block WI41=STN/1 + WI42=stationName
    if (!w21 && (w84 || w85 || w88)) {
      if (ptId) currentStation = ptId
      if (w88) currentIh = decodeLeicaWordValue(w88.rawData, w88.unitDigit)
      if (ptId && w84 && w85) {
        const eastY = decodeLeicaWordValue(w84.rawData, w84.unitDigit)
        const northX = decodeLeicaWordValue(w85.rawData, w85.unitDigit)
        const h = w86 ? decodeLeicaWordValue(w86.rawData, w86.unitDigit) : undefined
        if ((northX !== 0 || eastY !== 0) && !planeKnownPoints.some((k) => k.id === ptId)) {
          planeKnownPoints.push({ id: ptId, x: northX, y: eastY, ...(h !== undefined ? { height: h } : {}) })
        }
      }
      continue
    }
    if (!w21 && w41 && w42) {
      const candSt = decodeGsiPointId(w42.rawData, '')
      if (candSt) currentStation = candSt
      if (w88) currentIh = decodeLeicaWordValue(w88.rawData, w88.unitDigit)
      continue
    }

    // Known target coordinate record without observation
    if (!w21 && ptId && w81 && w82) {
      const eastY = decodeLeicaWordValue(w81.rawData, w81.unitDigit)
      const northX = decodeLeicaWordValue(w82.rawData, w82.unitDigit)
      const h = w83 ? decodeLeicaWordValue(w83.rawData, w83.unitDigit) : undefined
      if (!planeKnownPoints.some((k) => k.id === ptId)) {
        planeKnownPoints.push({ id: ptId, x: northX, y: eastY, ...(h !== undefined ? { height: h } : {}) })
      }
      continue
    }

    // Observation line (has WI21 Hz angle)
    if (ptId && w21) {
      if (w88) currentIh = decodeLeicaWordValue(w88.rawData, w88.unitDigit)
      const hz = decodeLeicaWordValue(w21.rawData, w21.unitDigit)
      const vz = w22 ? decodeLeicaWordValue(w22.rawData, w22.unitDigit) : undefined
      const sd = w31 ? Math.abs(decodeLeicaWordValue(w31.rawData, w31.unitDigit)) : undefined
      const hd = w32 ? Math.abs(decodeLeicaWordValue(w32.rawData, w32.unitDigit)) : undefined
      const th = w87 ? decodeLeicaWordValue(w87.rawData, w87.unitDigit) : 0
      if (!stationShots.has(currentStation)) {
        stationShots.set(currentStation, { ih: currentIh, shots: [] })
      }
      stationShots.get(currentStation)!.shots.push({ lineNo, target: ptId, hz, vz, sd, hd, th })
    }
  }

  const tolPreset: CpiiiTolerancePresetId =
    planePreset === 'cpiii-05sec' ? 'cpiii-05sec'
    : planePreset === 'cpiii-1sec' ? 'cpiii-1sec'
    : 'metro-precision'
  const tolSpec = CPIII_TOLERANCE_PRESETS[tolPreset]
  const fileSha256 = createHash('sha256').update(text, 'utf8').digest('hex')

  // Reduce each station's Face-I / Face-II shots into clean mean direction + horizontal distance + trig height + station QC!
  let obsIdx = 0
  for (const [stId, { ih, shots }] of stationShots) {
    const validShots = shots.filter((sh) => sh.target !== stId)
    if (validShots.length === 0) continue

    const zeroTargetId = validShots[0]!.target
    const isShotFace2 = (s: RawTpsShot): boolean => s.vz !== undefined && wrapPositiveRad(s.vz) > Math.PI
    const hasFace1 = validShots.some((s) => !isShotFace2(s))
    const hasFace2 = validShots.some((s) => isShotFace2(s))

    // Collapse half-round zero-closing shots (e.g. A -> B -> C -> A within a single face pass)
    // so each round has a 1-to-1 zero orientation reading per half-round without misaligning rounds.
    let normalizedShots: RawTpsShot[] = validShots
    const faceIZeroClosures: Array<number | null> = []
    const faceIIZeroClosures: Array<number | null> = []
    let maxHalfRoundZeroClosureArcSec = 0

    if (hasFace1 && hasFace2) {
      const collapsed: RawTpsShot[] = []
      let idx = 0
      while (idx < validShots.length) {
        const passFace2 = isShotFace2(validShots[idx]!)
        const pass: RawTpsShot[] = []
        while (idx < validShots.length && isShotFace2(validShots[idx]!) === passFace2) {
          pass.push(validShots[idx]!)
          idx += 1
        }
        const first = pass[0]!
        const last = pass[pass.length - 1]!
        const hasZeroClosure =
          pass.length >= 3 &&
          first.target === zeroTargetId &&
          last.target === zeroTargetId &&
          pass.slice(1, -1).some((s) => s.target !== zeroTargetId) &&
          Math.abs(wrapSignedRad(wrapPositiveRad(last.hz) - wrapPositiveRad(first.hz))) < Math.PI / 180
        if (hasZeroClosure) {
          const closureArcSec = Math.abs(wrapSignedRad(wrapPositiveRad(last.hz) - wrapPositiveRad(first.hz))) * RHO_ARCSEC
          maxHalfRoundZeroClosureArcSec = Math.max(maxHalfRoundZeroClosureArcSec, closureArcSec)
          if (passFace2) faceIIZeroClosures.push(closureArcSec)
          else faceIZeroClosures.push(closureArcSec)

          const meanHz = wrapPositiveRad(
            wrapPositiveRad(first.hz) + 0.5 * wrapSignedRad(wrapPositiveRad(last.hz) - wrapPositiveRad(first.hz))
          )
          const meanVz =
            first.vz !== undefined && last.vz !== undefined
              ? wrapPositiveRad(
                  wrapPositiveRad(first.vz) + 0.5 * wrapSignedRad(wrapPositiveRad(last.vz) - wrapPositiveRad(first.vz))
                )
              : (first.vz ?? last.vz)
          const meanSd =
            first.sd !== undefined && last.sd !== undefined ? 0.5 * (first.sd + last.sd) : (first.sd ?? last.sd)
          const meanHd =
            first.hd !== undefined && last.hd !== undefined ? 0.5 * (first.hd + last.hd) : (first.hd ?? last.hd)
          collapsed.push({
            ...first,
            hz: meanHz,
            vz: meanVz,
            sd: meanSd,
            hd: meanHd
          })
          collapsed.push(...pass.slice(1, -1))
        } else {
          collapsed.push(...pass)
        }
      }
      normalizedShots = collapsed
    }

    const byTarget = new Map<string, RawTpsShot[]>()
    for (const sh of normalizedShots) {
      if (!byTarget.has(sh.target)) byTarget.set(sh.target, [])
      byTarget.get(sh.target)!.push(sh)
    }
    const targetOrder = [...byTarget.keys()]
    if (targetOrder.length === 0) continue

    const computeShotHd = (s: RawTpsShot): number | undefined => {
      const vz = s.vz !== undefined ? wrapPositiveRad(s.vz) : undefined
      const zenithFace1 = vz !== undefined ? (vz > Math.PI ? 2 * Math.PI - vz : vz) : undefined
      if (s.hd !== undefined && s.hd > 0) return s.hd
      if (s.sd !== undefined && s.sd > 0 && zenithFace1 !== undefined) return s.sd * Math.abs(Math.sin(zenithFace1))
      if (s.sd !== undefined && s.sd > 0) return s.sd
      return undefined
    }

    // Build per-round raw horizontal circle readings per target BEFORE zeroing,
    // so each round computes its own independent zero orientation (roundOffsetRad).
    type TargetRoundPrep = {
      list: RawTpsShot[]
      face1Shots: RawTpsShot[]
      face2Shots: RawTpsShot[]
      pairCount: number
      tgtRounds: number
      roundRawHz: number[]
      tgtTwoC: number[]
      tgtIndex: number[]
      roundHds: number[]
    }

    const targetPrep = new Map<string, TargetRoundPrep>()
    const allTwoCValues: number[] = []
    const allIndexValues: number[] = []
    let maxFaceDistanceDiffMm = 0
    let observedRounds = 1

    for (const tgt of targetOrder) {
      const list = byTarget.get(tgt)!
      const face1Shots = list.filter((s) => !isShotFace2(s))
      const face2Shots = list.filter((s) => isShotFace2(s))
      const pairCount = Math.min(face1Shots.length, face2Shots.length)
      const tgtRounds = Math.max(1, pairCount, face1Shots.length, face2Shots.length)
      observedRounds = Math.max(observedRounds, tgtRounds)

      const roundRawHz: number[] = []
      const tgtTwoC: number[] = []
      const tgtIndex: number[] = []
      const roundHds: number[] = []

      for (let p = 0; p < pairCount; p += 1) {
        const f1 = face1Shots[p]!
        const f2 = face2Shots[p]!
        const f1Hz = wrapPositiveRad(f1.hz)
        const f2HzEq = wrapPositiveRad(f2.hz - Math.PI)
        const twoC = wrapSignedRad(f1Hz - f2HzEq) * RHO_ARCSEC
        tgtTwoC.push(twoC)
        allTwoCValues.push(twoC)

        const roundHz = wrapPositiveRad(f1Hz + 0.5 * wrapSignedRad(f2HzEq - f1Hz))
        roundRawHz.push(roundHz)

        if (f1.vz !== undefined && f2.vz !== undefined) {
          const idxErr = 0.5 * wrapSignedRad(wrapPositiveRad(f1.vz) + wrapPositiveRad(f2.vz) - 2 * Math.PI) * RHO_ARCSEC
          tgtIndex.push(idxErr)
          allIndexValues.push(idxErr)
        }
        const hd1 = computeShotHd(f1)
        const hd2 = computeShotHd(f2)
        if (hd1 !== undefined && hd2 !== undefined) {
          maxFaceDistanceDiffMm = Math.max(maxFaceDistanceDiffMm, Math.abs(hd1 - hd2) * 1_000)
          roundHds.push(0.5 * (hd1 + hd2))
        }
      }

      for (let i = pairCount; i < face1Shots.length; i += 1) {
        roundRawHz.push(wrapPositiveRad(face1Shots[i]!.hz))
      }
      for (let i = pairCount; i < face2Shots.length; i += 1) {
        roundRawHz.push(wrapPositiveRad(face2Shots[i]!.hz - Math.PI))
      }

      targetPrep.set(tgt, {
        list,
        face1Shots,
        face2Shots,
        pairCount,
        tgtRounds,
        roundRawHz,
        tgtTwoC,
        tgtIndex,
        roundHds
      })
    }

    // Independent per-round zero orientation from the zero-direction target.
    const zeroRoundOffsetsRad = targetPrep.get(zeroTargetId)?.roundRawHz ?? [0]
    const roundOffsetFor = (roundIdx: number): number =>
      zeroRoundOffsetsRad[roundIdx] ?? zeroRoundOffsetsRad[zeroRoundOffsetsRad.length - 1] ?? 0

    let maxDirectionSpreadArcSec = 0
    let maxDistanceSpreadMm = 0
    const targetReductions: CpiiiTargetReduction[] = []

    for (const tgt of targetOrder) {
      const prep = targetPrep.get(tgt)!
      const { list, tgtRounds, roundRawHz, tgtTwoC, tgtIndex, roundHds } = prep

      const roundDirs = roundRawHz.map((rawHz, rIdx) => wrapPositiveRad(rawHz - roundOffsetFor(rIdx)))
      const refDir = roundDirs[0] ?? 0
      const meanDirectionRad =
        tgt === zeroTargetId
          ? 0
          : wrapPositiveRad(
              refDir +
                (roundDirs.length > 0
                  ? roundDirs.reduce((acc, a) => acc + wrapSignedRad(a - refDir), 0) / roundDirs.length
                  : 0)
            )

      obsIdx += 1
      planeObservations.push({
        id: `${fileName}:gsi:L:${obsIdx}`,
        type: 'direction',
        station: stId,
        target: tgt,
        value: meanDirectionRad,
        sourceFile: fileName
      })

      const dirOffsets = roundDirs.length > 1
        ? roundDirs.map((a) => wrapSignedRad(a - meanDirectionRad) * RHO_ARCSEC)
        : [0]
      const directionSpreadArcSec = dirOffsets.length > 1 ? Math.max(...dirOffsets) - Math.min(...dirOffsets) : 0
      maxDirectionSpreadArcSec = Math.max(maxDirectionSpreadArcSec, directionSpreadArcSec)

      const horizList: number[] = []
      const slopeList: number[] = []
      const zenithList: number[] = []
      const dhList: number[] = []
      for (const s of list) {
        const vz = s.vz !== undefined ? wrapPositiveRad(s.vz) : undefined
        const zenithFace1 = vz !== undefined ? (vz > Math.PI ? 2 * Math.PI - vz : vz) : undefined
        const hdVal = computeShotHd(s)
        if (hdVal !== undefined) horizList.push(hdVal)
        if (s.sd !== undefined && s.sd > 0) slopeList.push(s.sd)
        if (zenithFace1 !== undefined) zenithList.push(zenithFace1)
        if (s.sd !== undefined && s.sd > 0 && zenithFace1 !== undefined) {
          dhList.push(
            reduceTrigonometricHeightDiff({
              slopeDistanceM: s.sd,
              zenithAngleRad: zenithFace1,
              instrumentHeightM: ih,
              targetHeightM: s.th
            })
          )
        }
      }

      const hdSpreadSource = roundHds.length > 1 ? roundHds : horizList
      const horizontalDistanceSpreadMm = hdSpreadSource.length > 1
        ? (Math.max(...hdSpreadSource) - Math.min(...hdSpreadSource)) * 1_000
        : 0
      maxDistanceSpreadMm = Math.max(maxDistanceSpreadMm, horizontalDistanceSpreadMm)

      const meanHd = horizList.length > 0 ? horizList.reduce((a, b) => a + b, 0) / horizList.length : 0
      const meanSd = slopeList.length > 0 ? slopeList.reduce((a, b) => a + b, 0) / slopeList.length : meanHd
      const meanVz = zenithList.length > 0 ? zenithList.reduce((a, b) => a + b, 0) / zenithList.length : Math.PI / 2
      const meanDh = dhList.length > 0 ? dhList.reduce((a, b) => a + b, 0) / dhList.length : 0
      const meanTwoCArcSec = tgtTwoC.length > 0 ? tgtTwoC.reduce((a, b) => a + b, 0) / tgtTwoC.length : 0
      const meanIndexErrorArcSec = tgtIndex.length > 0 ? tgtIndex.reduce((a, b) => a + b, 0) / tgtIndex.length : 0

      if (horizList.length > 0) {
        obsIdx += 1
        planeObservations.push({
          id: `${fileName}:gsi:S:${obsIdx}`,
          type: 'distance',
          station: stId,
          target: tgt,
          value: meanHd,
          sourceFile: fileName
        })
        if (dhList.length > 0) {
          heightObservations.push({
            id: `${fileName}:gsi:H:${obsIdx}`,
            from: stId,
            to: tgt,
            deltaHeightM: meanDh,
            routeLengthKm: Math.max(0.005, meanHd / 1_000),
            stationCount: 1,
            mode: 'trigonometric',
            sourceFile: fileName
          })
        }
      }

      targetReductions.push({
        targetId: tgt,
        isZeroDirection: tgt === zeroTargetId,
        roundsObserved: tgtRounds,
        meanDirectionRad,
        meanDirectionCosaDms: radiansToCosaDms(meanDirectionRad),
        meanDirectionDisplayDms: radiansToDisplayDms(meanDirectionRad),
        meanHorizontalDistanceM: meanHd,
        meanSlopeDistanceM: meanSd,
        meanZenithRad: meanVz,
        meanHeightDiffM: meanDh,
        targetHeightM: list[0]!.th,
        prismConstantMm: 0,
        meanTwoCArcSec,
        meanIndexErrorArcSec,
        directionSpreadArcSec,
        horizontalDistanceSpreadMm,
        firstSourceLine: list[0]!.lineNo,
        passed:
          directionSpreadArcSec <= tolSpec.maxDirectionSpreadArcSec &&
          horizontalDistanceSpreadMm <= tolSpec.maxDistanceSpreadMm
      })
    }

    const maxTwoCSpreadArcSec = allTwoCValues.length > 1
      ? Math.max(...allTwoCValues) - Math.min(...allTwoCValues)
      : allTwoCValues.length === 1
        ? Math.abs(allTwoCValues[0]!)
        : 0
    const maxIndexSpreadArcSec = allIndexValues.length > 1
      ? Math.max(...allIndexValues) - Math.min(...allIndexValues)
      : allIndexValues.length === 1
        ? Math.abs(allIndexValues[0]!)
        : 0

    const exceededChecks: string[] = []
    if (maxTwoCSpreadArcSec > tolSpec.maxTwoCSpreadArcSec) {
      exceededChecks.push(`2C 互差 ${maxTwoCSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxTwoCSpreadArcSec}″`)
    }
    if (maxIndexSpreadArcSec > tolSpec.maxIndexSpreadArcSec) {
      exceededChecks.push(`竖盘指标差互差 ${maxIndexSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxIndexSpreadArcSec}″`)
    }
    if (maxDirectionSpreadArcSec > tolSpec.maxDirectionSpreadArcSec) {
      exceededChecks.push(`各测回方向值互差 ${maxDirectionSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxDirectionSpreadArcSec}″`)
    }
    if (maxDistanceSpreadMm > tolSpec.maxDistanceSpreadMm) {
      exceededChecks.push(`测回边长互差 ${maxDistanceSpreadMm.toFixed(2)}mm > ${tolSpec.maxDistanceSpreadMm}mm`)
    }
    if (maxFaceDistanceDiffMm > tolSpec.maxFaceDistanceDiffMm) {
      exceededChecks.push(`盘左盘右边长互差 ${maxFaceDistanceDiffMm.toFixed(2)}mm > ${tolSpec.maxFaceDistanceDiffMm}mm`)
    }

    const roundChecks: CpiiiRoundCheck[] = Array.from({ length: observedRounds }, (_, idx) => ({
      roundNumber: idx + 1,
      targetCount: targetOrder.length,
      faceIZeroClosureArcSec: faceIZeroClosures[idx] ?? null,
      faceIIZeroClosureArcSec: faceIIZeroClosures[idx] ?? null,
      twoCSpreadArcSec: maxTwoCSpreadArcSec,
      indexSpreadArcSec: maxIndexSpreadArcSec,
      maxFaceDistanceDiffMm,
      passed: exceededChecks.length === 0
    }))

    tpsStationChecks.push({
      fileName,
      sha256: fileSha256,
      stationId: stId,
      instrumentModel: lexed.state === 'lexed' ? `Leica TPS (${lexed.mode.toUpperCase()})` : 'Leica TPS (GSI)',
      startedAt: null,
      endedAt: null,
      declaredRounds: observedRounds,
      observedRounds,
      declaredDirections: targetOrder.length,
      observedDirections: targetOrder.length,
      instrumentHeightM: ih,
      pressureHpa: null,
      temperatureC: null,
      zeroTargetId,
      maxHalfRoundZeroClosureArcSec,
      maxTwoCSpreadArcSec,
      maxIndexSpreadArcSec,
      maxDirectionSpreadArcSec,
      maxDistanceSpreadMm,
      maxFaceDistanceDiffMm,
      tolerancePreset: tolPreset,
      passed: exceededChecks.length === 0,
      exceededChecks,
      rounds: roundChecks,
      targets: targetReductions
    })
  }

  return {
    kind: 'tps',
    planeKnownPoints,
    heightBenchmarks,
    planeObservations,
    heightObservations,
    tpsStationChecks
  }
}

// ======================= 5. Sokkia .sdr & Carlson .rw5 / .raw =======================

export function parseUniversalSdrOrRw5(fileName: string, text: string): {
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
} {
  const planeKnownPoints: PlaneKnownPoint[] = []
  const heightBenchmarks: HeightKnownBenchmark[] = []
  const planeObservations: PlaneObservationInput[] = []
  const heightObservations: HeightObservationInput[] = []

  const isSdr = /^00NM|^02TP|^09F[12]/m.test(text)
  let obsCounter = 0

  if (isSdr) {
    // Sokkia SDR33 / SDR20 fixed-record format
    let currentSt = 'ST1'
    let currentIh = 0
    const stZeroMap = new Map<string, number>()

    const parseSdrFields = (rawLine: string, expectedCols: number): string[] => {
      const payload = rawLine.slice(4)
      // Sokkia SDR33 uses fixed 16-byte columns starting at offset 4. When fields
      // touch or optional fields are blank, fixed-width slicing preserves alignment.
      if (payload.length >= 48) {
        const sliced: string[] = []
        for (let idx = 0; idx < expectedCols; idx += 1) {
          sliced.push(payload.slice(idx * 16, (idx + 1) * 16).trim())
        }
        // Validate fixed-width alignment: first token should not contain internal multi-space splits of 2+ numeric fields.
        if (sliced[0] && !/\s{2,}/.test(sliced[0]) && sliced.some((v, i) => i >= 1 && v !== '' && Number.isFinite(Number(v)))) {
          return sliced
        }
      }
      return payload.trim().split(/\s+/)
    }

    for (const rawLine of text.split(/\r?\n/)) {
      const code = rawLine.slice(0, 4)
      if (code === '02TP') {
        const tokens = parseSdrFields(rawLine, 5)
        if (tokens[0]) currentSt = tokens[0]
        const n = Number(tokens[1])
        const e = Number(tokens[2])
        const z = Number(tokens[3])
        const ih = Number(tokens[4])
        if (Number.isFinite(ih)) currentIh = ih
        if (Number.isFinite(n) && Number.isFinite(e) && (n !== 0 || e !== 0)) {
          if (!planeKnownPoints.some((k) => k.id === currentSt)) {
            planeKnownPoints.push({ id: currentSt, x: n, y: e, ...(Number.isFinite(z) ? { height: z } : {}) })
          }
        }
      } else if (code === '08KI' || code === '08TP') {
        const tokens = parseSdrFields(rawLine, 4)
        const id = tokens[0]
        const n = Number(tokens[1])
        const e = Number(tokens[2])
        const z = Number(tokens[3])
        if (id && Number.isFinite(n) && Number.isFinite(e) && !planeKnownPoints.some((k) => k.id === id)) {
          planeKnownPoints.push({ id, x: n, y: e, ...(Number.isFinite(z) ? { height: z } : {}) })
          if (Number.isFinite(z)) heightBenchmarks.push({ id, height: z })
        }
      } else if (code === '09F1' || code === '09F2') {
        const tokens = parseSdrFields(rawLine, 6)
        // SDR33 09F1: stId, tgtId, sd, vzDeg, hzDeg [, th]
        const stId = tokens.length >= 5 && tokens[0] ? tokens[0] : currentSt
        const tgtId = tokens.length >= 5 ? tokens[1]! : tokens[0]!
        const base = tokens.length >= 5 ? 2 : 1
        const sd = Number(tokens[base])
        const vzDeg = Number(tokens[base + 1])
        const hzDeg = Number(tokens[base + 2])
        const th = Number(tokens[base + 3] || 0)
        if (!tgtId || tgtId === stId) continue

        if (Number.isFinite(hzDeg)) {
          const isFace2 = code === '09F2' || vzDeg > 180
          const hzRad = wrapPositiveRad(((isFace2 ? hzDeg - 180 : hzDeg) * Math.PI) / 180)
          if (!stZeroMap.has(stId)) stZeroMap.set(stId, hzRad)
          const zero = stZeroMap.get(stId)!
          obsCounter += 1
          planeObservations.push({
            id: `${fileName}:sdr:L:${obsCounter}`,
            type: 'direction',
            station: stId,
            target: tgtId,
            value: wrapPositiveRad(hzRad - zero),
            sourceFile: fileName
          })
        }
        if (Number.isFinite(sd) && sd > 0) {
          const vzRad = Number.isFinite(vzDeg)
            ? (((vzDeg > 180 ? 360 - vzDeg : vzDeg) * Math.PI) / 180)
            : Math.PI / 2
          const hd = sd * Math.abs(Math.sin(vzRad))
          obsCounter += 1
          planeObservations.push({
            id: `${fileName}:sdr:S:${obsCounter}`,
            type: 'distance',
            station: stId,
            target: tgtId,
            value: hd,
            sourceFile: fileName
          })
          if (Number.isFinite(vzDeg)) {
            heightObservations.push({
              id: `${fileName}:sdr:H:${obsCounter}`,
              from: stId,
              to: tgtId,
              deltaHeightM: reduceTrigonometricHeightDiff({
                slopeDistanceM: sd,
                zenithAngleRad: vzRad,
                instrumentHeightM: currentIh,
                targetHeightM: Number.isFinite(th) ? th : 0
              }),
              routeLengthKm: Math.max(0.005, hd / 1_000),
              stationCount: 1,
              mode: 'trigonometric',
              sourceFile: fileName
            })
          }
        }
      }
    }
    return { planeKnownPoints, heightBenchmarks, planeObservations, heightObservations }
  }

  // Carlson .rw5 / TDS .raw comma-tagged format
  let currentSt = 'ST1'
  let currentBs: string | null = null
  let currentIh = 0
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('--')) continue
    const parts = trimmed.split(',').map((p) => p.trim())
    const rec = parts[0]?.toUpperCase()
    const kv = new Map<string, string>()
    for (const p of parts.slice(1)) {
      const m = p.match(/^([A-Za-z]{1,3})(.*)$/)
      if (m) kv.set(m[1]!.toUpperCase(), m[2]!.trim())
    }
    if (rec === 'SP' || rec === 'BP') {
      const pn = kv.get('PN')
      const n = Number(kv.get('N'))
      const e = Number(kv.get('E'))
      const el = Number(kv.get('EL'))
      if (pn && Number.isFinite(n) && Number.isFinite(e)) {
        planeKnownPoints.push({ id: pn, x: n, y: e, ...(Number.isFinite(el) ? { height: el } : {}) })
        if (Number.isFinite(el)) heightBenchmarks.push({ id: pn, height: el })
      }
    } else if (rec === 'OC') {
      currentSt = kv.get('OP') || currentSt
      const ih = Number(kv.get('HI'))
      if (Number.isFinite(ih)) currentIh = ih
    } else if (rec === 'BK') {
      currentBs = kv.get('BP') || currentBs
    } else if (rec === 'SS' || rec === 'TR' || rec === 'BD' || rec === 'FD') {
      const fp = kv.get('FP')
      const arStr = kv.get('AR')
      const zeStr = kv.get('ZE')
      const sdStr = kv.get('SD')
      const hdStr = kv.get('HD')
      const hr = Number(kv.get('HR') ?? 0)
      if (!fp || fp === currentSt) continue
      if (arStr && currentBs) {
        const angRad = parseFlexibleAngleToRadians(arStr, 'cosa-dms')
        if (angRad !== null) {
          obsCounter += 1
          planeObservations.push({
            id: `${fileName}:rw5:J:${obsCounter}`,
            type: 'angle',
            station: currentSt,
            backsight: currentBs,
            target: fp,
            value: wrapPositiveRad(angRad),
            sourceFile: fileName
          })
        }
      }
      const zeRad = zeStr ? parseFlexibleAngleToRadians(zeStr, 'cosa-dms') ?? Math.PI / 2 : Math.PI / 2
      const sd = sdStr ? Number(sdStr) : Number.NaN
      const hd = hdStr ? Number(hdStr) : Number.isFinite(sd) ? sd * Math.abs(Math.sin(zeRad)) : Number.NaN
      if (Number.isFinite(hd) && hd > 0) {
        obsCounter += 1
        planeObservations.push({
          id: `${fileName}:rw5:S:${obsCounter}`,
          type: 'distance',
          station: currentSt,
          target: fp,
          value: hd,
          sourceFile: fileName
        })
        if (Number.isFinite(sd) && zeStr) {
          heightObservations.push({
            id: `${fileName}:rw5:H:${obsCounter}`,
            from: currentSt,
            to: fp,
            deltaHeightM: reduceTrigonometricHeightDiff({
              slopeDistanceM: sd,
              zenithAngleRad: zeRad,
              instrumentHeightM: currentIh,
              targetHeightM: Number.isFinite(hr) ? hr : 0
            }),
            routeLengthKm: Math.max(0.005, hd / 1_000),
            stationCount: 1,
            mode: 'trigonometric',
            sourceFile: fileName
          })
        }
      }
    }
  }

  return { planeKnownPoints, heightBenchmarks, planeObservations, heightObservations }
}

// ======================= 6. South CASS .dat & Companion Known Points =======================

export function parseUniversalKnownPointsText(text: string): {
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
} {
  const planeKnownPoints: PlaneKnownPoint[] = []
  const heightBenchmarks: HeightKnownBenchmark[] = []
  const seenPlane = new Set<string>()
  const seenHeight = new Set<string>()

  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = stripInlineComment(rawLine)
    if (!cleaned) continue
    // Skip header rows
    if (/^(?:点名|点号|编号|id|name|point)/i.test(cleaned)) continue
    const cols = splitSurveyTokens(cleaned)
    if (cols.length < 2) continue
    const id = cols[0]!.trim()
    if (!id || Number.isFinite(Number(id)) && cols.length === 2 && Number(id) > 100_000) continue

    // Case A: South CASS 5-col "id, code, East(Y), North(X), H" (code is empty or non-numeric string)
    if (
      cols.length >= 4 &&
      (cols[1] === '' || !Number.isFinite(Number(cols[1]))) &&
      Number.isFinite(Number(cols[2])) &&
      Number.isFinite(Number(cols[3]))
    ) {
      const eastY = Number(cols[2])
      const northX = Number(cols[3])
      const h = cols[4] !== undefined && cols[4] !== '' && Number.isFinite(Number(cols[4])) ? Number(cols[4]) : undefined
      if (!seenPlane.has(id)) {
        seenPlane.add(id)
        planeKnownPoints.push({ id, x: northX, y: eastY, ...(h !== undefined ? { height: h } : {}) })
      }
      if (h !== undefined && !seenHeight.has(id)) {
        seenHeight.add(id)
        heightBenchmarks.push({ id, height: h })
      }
      continue
    }

    // Case B: Standard "id, X(North), Y(East) [, H]"
    if (cols.length >= 3 && Number.isFinite(Number(cols[1])) && Number.isFinite(Number(cols[2]))) {
      const x = Number(cols[1])
      const y = Number(cols[2])
      const h = cols[3] !== undefined && cols[3] !== '' && Number.isFinite(Number(cols[3])) ? Number(cols[3]) : undefined
      if (!seenPlane.has(id)) {
        seenPlane.add(id)
        planeKnownPoints.push({ id, x, y, ...(h !== undefined ? { height: h } : {}) })
      }
      if (h !== undefined && !seenHeight.has(id)) {
        seenHeight.add(id)
        heightBenchmarks.push({ id, height: h })
      }
      continue
    }

    // Case C: 2-column elevation benchmark "BM01, 45.6789"
    if (cols.length === 2 && Number.isFinite(Number(cols[1]))) {
      const h = Number(cols[1])
      if (!seenHeight.has(id)) {
        seenHeight.add(id)
        heightBenchmarks.push({ id, height: h })
      }
    }
  }

  return { planeKnownPoints, heightBenchmarks }
}

// ======================= 7. Multi-Sheet Excel (.xlsx) & CSV Fieldbook Parser =======================

function parseSimpleXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function excelColIndex(colRef: string): number {
  const letters = colRef.replace(/\d+/g, '')
  let idx = 0
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, idx - 1)
}

async function extractXlsxSheetsRows(bytes: Buffer | Uint8Array): Promise<Array<{ sheetName: string; rows: string[][] }>> {
  const zip = await JSZip.loadAsync(bytes)
  const sharedStrings: string[] = []
  const ssFile = zip.file('xl/sharedStrings.xml')
  if (ssFile) {
    const ssXml = await ssFile.async('string')
    for (const siMatch of ssXml.matchAll(/<si[\s>]([\s\S]*?)<\/si>/g)) {
      const textParts = [...siMatch[1]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) =>
        parseSimpleXmlEntities(m[1]!)
      )
      sharedStrings.push(textParts.join(''))
    }
  }

  // Resolve exact sheet names -> target XML paths via xl/_rels/workbook.xml.rels
  const relTargets = new Map<string, string>()
  const relsFile = zip.file('xl/_rels/workbook.xml.rels')
  if (relsFile) {
    const relsXml = await relsFile.async('string')
    for (const relMatch of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const attrs = relMatch[1]!
      const idM = attrs.match(/\bId="([^"]+)"/)
      const targetM = attrs.match(/\bTarget="([^"]+)"/)
      if (idM && targetM) {
        const target = targetM[1]!.replace(/^\/+/, '')
        relTargets.set(idM[1]!, target.startsWith('xl/') ? target : `xl/${target}`)
      }
    }
  }

  const orderedSheets: Array<{ sheetName: string; path: string }> = []
  const wbFile = zip.file('xl/workbook.xml')
  if (wbFile) {
    const wbXml = await wbFile.async('string')
    for (const shMatch of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
      const attrs = shMatch[1]!
      const nameM = attrs.match(/\bname="([^"]+)"/)
      const rIdM = attrs.match(/\br:id="([^"]+)"/)
      const name = nameM ? parseSimpleXmlEntities(nameM[1]!) : `Sheet${orderedSheets.length + 1}`
      const targetPath = rIdM ? relTargets.get(rIdM[1]!) : undefined
      if (targetPath && zip.file(targetPath)) {
        orderedSheets.push({ sheetName: name, path: targetPath })
      }
    }
  }

  if (orderedSheets.length === 0) {
    const fallbackFiles = Object.keys(zip.files)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    fallbackFiles.forEach((path, idx) => orderedSheets.push({ sheetName: `Sheet${idx + 1}`, path }))
  }

  const out: Array<{ sheetName: string; rows: string[][] }> = []
  for (const { sheetName, path } of orderedSheets) {
    const xml = await zip.file(path)!.async('string')
    const rows: string[][] = []
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowArr: string[] = []
      for (const cellMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1]!
        const body = cellMatch[2]!
        const refMatch = attrs.match(/\br="([A-Z]+\d+)"/)
        const typeMatch = attrs.match(/\bt="([^"]+)"/)
        const colIdx = refMatch ? excelColIndex(refMatch[1]!) : rowArr.length
        const tAttr = typeMatch?.[1] ?? ''
        let val = ''
        if (tAttr === 'inlineStr') {
          val = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
            .map((m) => parseSimpleXmlEntities(m[1]!))
            .join('')
        } else {
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/)
          if (vMatch) {
            const rawV = parseSimpleXmlEntities(vMatch[1]!.trim())
            val = tAttr === 's' ? sharedStrings[Number(rawV)] ?? rawV : rawV
          }
        }
        rowArr[colIdx] = val.trim()
      }
      if (rowArr.some((c) => c && c.length > 0)) {
        rows.push(Array.from({ length: rowArr.length }, (_, i) => rowArr[i] ?? ''))
      }
    }
    if (rows.length > 0) {
      out.push({ sheetName, rows })
    }
  }
  return out
}

function parseTabularSheetIntoBundle(fileName: string, rows: string[][], bundle: UniversalSurveyBundle): void {
  // Scan first 15 rows for best header match (skipping merged engineering title banners!)
  let headerIdx = -1
  let headerCols: string[] = []
  for (let i = 0; i < Math.min(15, rows.length); i += 1) {
    const r = rows[i]!.map((c) => c.trim())
    const joined = r.join('|')
    if (
      /(?:测站|起点|后视|点名|点号|station|from|point)/i.test(joined) &&
      /(?:目标|前视|终点|方向|水平角|高差|高程|海拔|北坐标|东坐标|X|Y|H|target|to|direction|angle|distance|dh|elev)/i.test(joined)
    ) {
      headerIdx = i
      headerCols = r
      break
    }
  }
  if (headerIdx < 0) return

  const findCol = (regex: RegExp): number => headerCols.findIndex((h) => regex.test(h))

  const idxPt = findCol(/^(?:点名|点号|编号|控制点|水准点|point|id|name)$/i)
  const idxX = findCol(/^(?:X|北坐标|N|northing|X\s*[(（]m[)）])/i)
  const idxY = findCol(/^(?:Y|东坐标|E|easting|Y\s*[(（]m[)）])/i)
  const idxH = findCol(/^(?:H|高程|海拔|Z|elevation|height)/i)

  const idxSt = findCol(/(?:^测站|设站|station)/i)
  const idxTgt = findCol(/(?:目标|照准|前视点?|终点|target|^to$)/i)
  const idxBs = findCol(/(?:后视点?|起点|backsight|^from$)/i)
  const idxDir = findCol(/(?:方向|水平方向|盘左|Hz|direction)/i)
  const idxAng = findCol(/(?:水平角|夹角|左角|折角|angle)/i)
  const idxDist = findCol(/(?:平距|水平距离|边长|距离[(（]m[)）]|horiz.*dist|^边长|^S$)/i)
  const idxSlope = findCol(/(?:斜距|slope)/i)
  const idxZenith = findCol(/(?:天顶距|竖直角|垂直角|zenith|vertical)/i)
  const idxDh = findCol(/(?:高差|观测高差|平均高差|delta\s*h|^dh)/i)
  const idxBsRead = findCol(/(?:后视读数|bs\s*read)/i)
  const idxFsRead = findCol(/(?:前视读数|fs\s*read)/i)
  const idxRouteLen = findCol(/(?:路线长|测段长|视距和|距离[(（]km[)）]|距离[(（]m[)）]|距离|length|dist)/i)
  const idxStCount = findCol(/(?:测站数|站数|setups)/i)

  const dataRows = rows.slice(headerIdx + 1)

  // Sheet Type 1: Known Control Points / Benchmarks table
  if (idxPt >= 0 && (idxX >= 0 || idxH >= 0) && idxSt < 0 && idxDh < 0 && idxDir < 0) {
    for (const r of dataRows) {
      const id = (r[idxPt] ?? '').trim()
      if (!id || /^(?:备注|合计|制表|复核)/.test(id)) continue
      const x = idxX >= 0 ? Number(r[idxX]) : Number.NaN
      const y = idxY >= 0 ? Number(r[idxY]) : Number.NaN
      const h = idxH >= 0 && r[idxH] !== '' ? Number(r[idxH]) : Number.NaN
      if (Number.isFinite(x) && Number.isFinite(y) && !bundle.planeKnownPoints.some((k) => k.id === id)) {
        bundle.planeKnownPoints.push({ id, x, y, ...(Number.isFinite(h) ? { height: h } : {}) })
      }
      if (Number.isFinite(h) && !bundle.heightBenchmarks.some((b) => b.id === id)) {
        bundle.heightBenchmarks.push({ id, height: h })
      }
    }
    return
  }

  // Sheet Type 2: Leveling / Height Difference table
  if ((idxDh >= 0 || (idxBsRead >= 0 && idxFsRead >= 0)) && idxBs >= 0 && idxTgt >= 0 && idxDir < 0 && idxAng < 0) {
    const routeHeader = headerCols[idxRouteLen] ?? ''
    const isKmLenCol = idxRouteLen >= 0 && /[(（[【]\s*km\s*[)）\]】]|千米|公里/i.test(routeHeader)
    const isMetreLenCol = idxRouteLen >= 0 && !isKmLenCol && /[(（[【]\s*m\s*[)）\]】]|米|视距/i.test(routeHeader)
    for (const [rIdx, r] of dataRows.entries()) {
      const from = (r[idxBs] ?? '').trim()
      const to = (r[idxTgt] ?? '').trim()
      if (!from || !to || from === to || /^(?:合计|闭合差|备注)/.test(from)) continue
      const dh =
        idxDh >= 0 && r[idxDh] !== ''
          ? Number(r[idxDh])
          : Number(r[idxBsRead]) - Number(r[idxFsRead])
      if (!Number.isFinite(dh)) continue
      const rawLen = idxRouteLen >= 0 && r[idxRouteLen] !== '' ? Number(r[idxRouteLen]) : Number.NaN
      const routeLengthKm = Number.isFinite(rawLen) && rawLen > 0
        ? isMetreLenCol || rawLen > 150
          ? rawLen / 1_000
          : rawLen
        : 0.05
      const stCount = idxStCount >= 0 && Number.isFinite(Number(r[idxStCount])) ? Math.max(1, Math.round(Number(r[idxStCount]))) : 1
      bundle.heightObservations.push({
        id: `${fileName}:tab:H:${bundle.heightObservations.length + 1}`,
        from,
        to,
        deltaHeightM: dh,
        routeLengthKm,
        stationCount: stCount,
        mode: 'leveling',
        sourceFile: fileName,
        sourceLine: headerIdx + rIdx + 2
      })
    }
    return
  }

  // Sheet Type 3: Plane Control / Traverse / Direction-Distance + Optional Trig Height table
  if (idxSt >= 0 && idxTgt >= 0) {
    let lastStation = ''
    const stZero = new Map<string, number>()
    for (const [rIdx, r] of dataRows.entries()) {
      const stCell = (r[idxSt] ?? '').trim()
      if (stCell) lastStation = stCell
      const st = lastStation
      const tgt = (r[idxTgt] ?? '').trim()
      const bs = idxBs >= 0 ? (r[idxBs] ?? '').trim() : ''
      if (!st || !tgt || st === tgt || /^(?:合计|备注|签字)/.test(st)) continue

      if (idxAng >= 0 && r[idxAng]?.trim() && bs) {
        const angRad = parseFlexibleAngleToRadians(r[idxAng]!, 'auto-dms-or-deg')
        if (angRad !== null) {
          bundle.planeObservations.push({
            id: `${fileName}:tab:J:${bundle.planeObservations.length + 1}`,
            type: 'angle',
            station: st,
            backsight: bs,
            target: tgt,
            value: wrapPositiveRad(angRad),
            sourceFile: fileName,
            sourceLine: headerIdx + rIdx + 2
          })
        }
      } else if (idxDir >= 0 && r[idxDir]?.trim()) {
        const dirRad = parseFlexibleAngleToRadians(r[idxDir]!, 'auto-dms-or-deg')
        if (dirRad !== null) {
          if (!stZero.has(st)) stZero.set(st, dirRad)
          bundle.planeObservations.push({
            id: `${fileName}:tab:L:${bundle.planeObservations.length + 1}`,
            type: 'direction',
            station: st,
            target: tgt,
            value: wrapPositiveRad(dirRad - (stZero.get(st) ?? 0)),
            sourceFile: fileName,
            sourceLine: headerIdx + rIdx + 2
          })
        }
      }

      const vzRad =
        idxZenith >= 0 && r[idxZenith]?.trim()
          ? parseFlexibleAngleToRadians(r[idxZenith]!, 'auto-dms-or-deg') ?? Math.PI / 2
          : Math.PI / 2
      const slopeD = idxSlope >= 0 && r[idxSlope]?.trim() ? Number(r[idxSlope]) : Number.NaN
      const horizD =
        idxDist >= 0 && r[idxDist]?.trim()
          ? Number(r[idxDist])
          : Number.isFinite(slopeD)
            ? slopeD * Math.abs(Math.sin(vzRad))
            : Number.NaN

      if (Number.isFinite(horizD) && horizD > 0) {
        bundle.planeObservations.push({
          id: `${fileName}:tab:S:${bundle.planeObservations.length + 1}`,
          type: 'distance',
          station: st,
          target: tgt,
          value: horizD,
          sourceFile: fileName,
          sourceLine: headerIdx + rIdx + 2
        })
      }
      if (idxDh >= 0 && r[idxDh]?.trim() && Number.isFinite(Number(r[idxDh]))) {
        bundle.heightObservations.push({
          id: `${fileName}:tab:TH:${bundle.heightObservations.length + 1}`,
          from: st,
          to: tgt,
          deltaHeightM: Number(r[idxDh]),
          routeLengthKm: Number.isFinite(horizD) && horizD > 0 ? horizD / 1_000 : 0.05,
          stationCount: 1,
          mode: 'trigonometric',
          sourceFile: fileName
        })
      } else if (Number.isFinite(slopeD) && idxZenith >= 0 && r[idxZenith]?.trim()) {
        bundle.heightObservations.push({
          id: `${fileName}:tab:TH:${bundle.heightObservations.length + 1}`,
          from: st,
          to: tgt,
          deltaHeightM: reduceTrigonometricHeightDiff({ slopeDistanceM: slopeD, zenithAngleRad: vzRad }),
          routeLengthKm: Math.max(0.005, horizD / 1_000),
          stationCount: 1,
          mode: 'trigonometric',
          sourceFile: fileName
        })
      }
    }
  }
}

// ======================= 8. Leica HeXML / DBX XML & Trimble JobXML (.jxl) =======================

type GenericTpsShot = {
  lineNo: number
  target: string
  hz: number
  vz?: number
  sd?: number
  hd?: number
  th: number
  prismConstantMm: number
  face?: 1 | 2
}

function parseXmlTagAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const m of attrStr.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attrs[m[1]!] = parseSimpleXmlEntities(m[2]!)
  }
  return attrs
}

function xmlChildText(block: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = block.match(re)
  return m ? parseSimpleXmlEntities(m[1]!.trim()) : undefined
}

function reduceGenericTpsStations(params: {
  fileName: string
  sourceText: string
  idPrefix: string
  instrumentModel: string
  stationShots: Map<string, { ih: number; shots: GenericTpsShot[] }>
  planePreset: PlaneGradePresetId
}): {
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
  tpsStationChecks: CpiiiStationCheckResult[]
} {
  const { fileName, sourceText, idPrefix, instrumentModel, stationShots, planePreset } = params
  const tolPreset: CpiiiTolerancePresetId =
    planePreset === 'cpiii-05sec' ? 'cpiii-05sec' : planePreset === 'cpiii-1sec' ? 'cpiii-1sec' : 'metro-precision'
  const tolSpec = CPIII_TOLERANCE_PRESETS[tolPreset]
  const fileSha256 = createHash('sha256').update(sourceText, 'utf8').digest('hex')

  const planeObservations: PlaneObservationInput[] = []
  const heightObservations: HeightObservationInput[] = []
  const tpsStationChecks: CpiiiStationCheckResult[] = []

  let obsIdx = 0
  for (const [stId, { ih, shots }] of stationShots) {
    const validShots = shots.filter((sh) => sh.target && sh.target !== stId)
    if (validShots.length === 0) continue

    const zeroTargetId = validShots[0]!.target
    const isShotFace2 = (s: GenericTpsShot): boolean =>
      s.face === 2 || (s.face === undefined && s.vz !== undefined && wrapPositiveRad(s.vz) > Math.PI)

    const computeShotHd = (s: GenericTpsShot): number | undefined => {
      const vz = s.vz !== undefined ? wrapPositiveRad(s.vz) : undefined
      const zenithF1 = vz !== undefined ? (vz > Math.PI ? 2 * Math.PI - vz : vz) : undefined
      if (s.hd !== undefined && s.hd > 0) return s.hd
      if (s.sd !== undefined && s.sd > 0 && zenithF1 !== undefined) return s.sd * Math.abs(Math.sin(zenithF1))
      if (s.sd !== undefined && s.sd > 0) return s.sd
      return undefined
    }

    const byTarget = new Map<string, GenericTpsShot[]>()
    for (const sh of validShots) {
      if (!byTarget.has(sh.target)) byTarget.set(sh.target, [])
      byTarget.get(sh.target)!.push(sh)
    }
    const targetOrder = [...byTarget.keys()]

    type Prep = {
      list: GenericTpsShot[]
      tgtRounds: number
      roundRawHz: number[]
      tgtTwoC: number[]
      tgtIndex: number[]
      roundHds: number[]
    }
    const targetPrep = new Map<string, Prep>()
    const allTwoC: number[] = []
    const allIndex: number[] = []
    let maxFaceDistDiffMm = 0
    let observedRounds = 1

    for (const tgt of targetOrder) {
      const list = byTarget.get(tgt)!
      const f1List = list.filter((s) => !isShotFace2(s))
      const f2List = list.filter((s) => isShotFace2(s))
      const pairCount = Math.min(f1List.length, f2List.length)
      const tgtRounds = Math.max(1, pairCount, f1List.length, f2List.length)
      observedRounds = Math.max(observedRounds, tgtRounds)

      const roundRawHz: number[] = []
      const tgtTwoC: number[] = []
      const tgtIndex: number[] = []
      const roundHds: number[] = []

      for (let p = 0; p < pairCount; p += 1) {
        const f1 = f1List[p]!
        const f2 = f2List[p]!
        const f1Hz = wrapPositiveRad(f1.hz)
        const f2HzEq = wrapPositiveRad(f2.hz - Math.PI)
        const twoC = wrapSignedRad(f1Hz - f2HzEq) * RHO_ARCSEC
        tgtTwoC.push(twoC)
        allTwoC.push(twoC)
        roundRawHz.push(wrapPositiveRad(f1Hz + 0.5 * wrapSignedRad(f2HzEq - f1Hz)))

        if (f1.vz !== undefined && f2.vz !== undefined) {
          const idxErr = 0.5 * wrapSignedRad(wrapPositiveRad(f1.vz) + wrapPositiveRad(f2.vz) - 2 * Math.PI) * RHO_ARCSEC
          tgtIndex.push(idxErr)
          allIndex.push(idxErr)
        }
        const hd1 = computeShotHd(f1)
        const hd2 = computeShotHd(f2)
        if (hd1 !== undefined && hd2 !== undefined) {
          maxFaceDistDiffMm = Math.max(maxFaceDistDiffMm, Math.abs(hd1 - hd2) * 1_000)
          roundHds.push(0.5 * (hd1 + hd2))
        }
      }
      for (let i = pairCount; i < f1List.length; i += 1) roundRawHz.push(wrapPositiveRad(f1List[i]!.hz))
      for (let i = pairCount; i < f2List.length; i += 1) roundRawHz.push(wrapPositiveRad(f2List[i]!.hz - Math.PI))

      targetPrep.set(tgt, { list, tgtRounds, roundRawHz, tgtTwoC, tgtIndex, roundHds })
    }

    const zeroOffsets = targetPrep.get(zeroTargetId)?.roundRawHz ?? [0]
    const roundOffsetFor = (idx: number): number => zeroOffsets[idx] ?? zeroOffsets[zeroOffsets.length - 1] ?? 0

    let maxDirSpreadArcSec = 0
    let maxDistSpreadMm = 0
    const targetReductions: CpiiiTargetReduction[] = []

    for (const tgt of targetOrder) {
      const prep = targetPrep.get(tgt)!
      const roundDirs = prep.roundRawHz.map((raw, idx) => wrapPositiveRad(raw - roundOffsetFor(idx)))
      const refDir = roundDirs[0] ?? 0
      const meanDirectionRad =
        tgt === zeroTargetId
          ? 0
          : wrapPositiveRad(
              refDir +
                (roundDirs.length > 0
                  ? roundDirs.reduce((a, b) => a + wrapSignedRad(b - refDir), 0) / roundDirs.length
                  : 0)
            )

      obsIdx += 1
      planeObservations.push({
        id: `${fileName}:${idPrefix}:L:${obsIdx}`,
        type: 'direction',
        station: stId,
        target: tgt,
        value: meanDirectionRad,
        sourceFile: fileName
      })

      const dirOffsets =
        roundDirs.length > 1 ? roundDirs.map((a) => wrapSignedRad(a - meanDirectionRad) * RHO_ARCSEC) : [0]
      const directionSpreadArcSec = dirOffsets.length > 1 ? Math.max(...dirOffsets) - Math.min(...dirOffsets) : 0
      maxDirSpreadArcSec = Math.max(maxDirSpreadArcSec, directionSpreadArcSec)

      const hds: number[] = []
      const sds: number[] = []
      const vzs: number[] = []
      const dhs: number[] = []
      for (const s of prep.list) {
        const vz = s.vz !== undefined ? wrapPositiveRad(s.vz) : undefined
        const zenithF1 = vz !== undefined ? (vz > Math.PI ? 2 * Math.PI - vz : vz) : undefined
        const hd = computeShotHd(s)
        if (hd !== undefined) hds.push(hd)
        if (s.sd !== undefined && s.sd > 0) sds.push(s.sd)
        if (zenithF1 !== undefined) vzs.push(zenithF1)
        if (s.sd !== undefined && s.sd > 0 && zenithF1 !== undefined) {
          dhs.push(
            reduceTrigonometricHeightDiff({
              slopeDistanceM: s.sd,
              zenithAngleRad: zenithF1,
              instrumentHeightM: ih,
              targetHeightM: s.th
            })
          )
        }
      }

      const hdSpreadSrc = prep.roundHds.length > 1 ? prep.roundHds : hds
      const horizontalDistanceSpreadMm =
        hdSpreadSrc.length > 1 ? (Math.max(...hdSpreadSrc) - Math.min(...hdSpreadSrc)) * 1_000 : 0
      maxDistSpreadMm = Math.max(maxDistSpreadMm, horizontalDistanceSpreadMm)

      const meanHd = hds.length > 0 ? hds.reduce((a, b) => a + b, 0) / hds.length : 0
      const meanSd = sds.length > 0 ? sds.reduce((a, b) => a + b, 0) / sds.length : meanHd
      const meanVz = vzs.length > 0 ? vzs.reduce((a, b) => a + b, 0) / vzs.length : Math.PI / 2
      const meanDh = dhs.length > 0 ? dhs.reduce((a, b) => a + b, 0) / dhs.length : 0
      const meanTwoCArcSec = prep.tgtTwoC.length > 0 ? prep.tgtTwoC.reduce((a, b) => a + b, 0) / prep.tgtTwoC.length : 0
      const meanIndexErrorArcSec =
        prep.tgtIndex.length > 0 ? prep.tgtIndex.reduce((a, b) => a + b, 0) / prep.tgtIndex.length : 0

      if (hds.length > 0) {
        obsIdx += 1
        planeObservations.push({
          id: `${fileName}:${idPrefix}:S:${obsIdx}`,
          type: 'distance',
          station: stId,
          target: tgt,
          value: meanHd,
          sourceFile: fileName
        })
        if (dhs.length > 0) {
          heightObservations.push({
            id: `${fileName}:${idPrefix}:H:${obsIdx}`,
            from: stId,
            to: tgt,
            deltaHeightM: meanDh,
            routeLengthKm: Math.max(0.005, meanHd / 1_000),
            stationCount: 1,
            mode: 'trigonometric',
            sourceFile: fileName
          })
        }
      }

      targetReductions.push({
        targetId: tgt,
        isZeroDirection: tgt === zeroTargetId,
        roundsObserved: prep.tgtRounds,
        meanDirectionRad,
        meanDirectionCosaDms: radiansToCosaDms(meanDirectionRad),
        meanDirectionDisplayDms: radiansToDisplayDms(meanDirectionRad),
        meanHorizontalDistanceM: meanHd,
        meanSlopeDistanceM: meanSd,
        meanZenithRad: meanVz,
        meanHeightDiffM: meanDh,
        targetHeightM: prep.list[0]!.th,
        prismConstantMm: prep.list[0]!.prismConstantMm,
        meanTwoCArcSec,
        meanIndexErrorArcSec,
        directionSpreadArcSec,
        horizontalDistanceSpreadMm,
        firstSourceLine: prep.list[0]!.lineNo,
        passed:
          directionSpreadArcSec <= tolSpec.maxDirectionSpreadArcSec &&
          horizontalDistanceSpreadMm <= tolSpec.maxDistanceSpreadMm
      })
    }

    const maxTwoCSpreadArcSec =
      allTwoC.length > 1 ? Math.max(...allTwoC) - Math.min(...allTwoC) : allTwoC.length === 1 ? Math.abs(allTwoC[0]!) : 0
    const maxIndexSpreadArcSec =
      allIndex.length > 1
        ? Math.max(...allIndex) - Math.min(...allIndex)
        : allIndex.length === 1
          ? Math.abs(allIndex[0]!)
          : 0

    const exceededChecks: string[] = []
    if (maxTwoCSpreadArcSec > tolSpec.maxTwoCSpreadArcSec) {
      exceededChecks.push(`2C 互差 ${maxTwoCSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxTwoCSpreadArcSec}″`)
    }
    if (maxIndexSpreadArcSec > tolSpec.maxIndexSpreadArcSec) {
      exceededChecks.push(`竖盘指标差互差 ${maxIndexSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxIndexSpreadArcSec}″`)
    }
    if (maxDirSpreadArcSec > tolSpec.maxDirectionSpreadArcSec) {
      exceededChecks.push(`各测回方向值互差 ${maxDirSpreadArcSec.toFixed(1)}″ > ${tolSpec.maxDirectionSpreadArcSec}″`)
    }
    if (maxDistSpreadMm > tolSpec.maxDistanceSpreadMm) {
      exceededChecks.push(`测回边长互差 ${maxDistSpreadMm.toFixed(2)}mm > ${tolSpec.maxDistanceSpreadMm}mm`)
    }
    if (maxFaceDistDiffMm > tolSpec.maxFaceDistanceDiffMm) {
      exceededChecks.push(`盘左盘右边长互差 ${maxFaceDistDiffMm.toFixed(2)}mm > ${tolSpec.maxFaceDistanceDiffMm}mm`)
    }

    const rounds: CpiiiRoundCheck[] = Array.from({ length: observedRounds }, (_, idx) => ({
      roundNumber: idx + 1,
      targetCount: targetOrder.length,
      faceIZeroClosureArcSec: null,
      faceIIZeroClosureArcSec: null,
      twoCSpreadArcSec: maxTwoCSpreadArcSec,
      indexSpreadArcSec: maxIndexSpreadArcSec,
      maxFaceDistanceDiffMm: maxFaceDistDiffMm,
      passed: exceededChecks.length === 0
    }))

    tpsStationChecks.push({
      fileName,
      sha256: fileSha256,
      stationId: stId,
      instrumentModel,
      startedAt: null,
      endedAt: null,
      declaredRounds: observedRounds,
      observedRounds,
      declaredDirections: targetOrder.length,
      observedDirections: targetOrder.length,
      instrumentHeightM: ih,
      pressureHpa: null,
      temperatureC: null,
      zeroTargetId,
      maxHalfRoundZeroClosureArcSec: 0,
      maxTwoCSpreadArcSec,
      maxIndexSpreadArcSec,
      maxDirectionSpreadArcSec: maxDirSpreadArcSec,
      maxDistanceSpreadMm: maxDistSpreadMm,
      maxFaceDistanceDiffMm: maxFaceDistDiffMm,
      tolerancePreset: tolPreset,
      passed: exceededChecks.length === 0,
      exceededChecks,
      rounds,
      targets: targetReductions
    })
  }

  return { planeObservations, heightObservations, tpsStationChecks }
}

export function isLeicaHexmlText(text: string): boolean {
  return (
    /<HeXML\b/i.test(text) ||
    (/<LandXML\b/i.test(text) && /<(?:RawObservation|ReducedObservation|InstrumentSetup|HexagonLandXML|TPSObservation)\b/i.test(text)) ||
    (/<TPSObservation\b/i.test(text) && /<Setup\b/i.test(text))
  )
}

/**
 * Production parser for Leica HeXML (.xml) and Leica DBX-exported LandXML survey files.
 * Extracts stations, known coordinates, prism constants, Faces I/II Hz/V/SD observations,
 * and computes full CPIII/TPS multi-round reduction & QC.
 */
export function parseUniversalLeicaHexml(
  fileName: string,
  text: string,
  planePreset: PlaneGradePresetId = 'cpiii-1sec'
): {
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
  tpsStationChecks: CpiiiStationCheckResult[]
} {
  const planeKnownPoints: PlaneKnownPoint[] = []
  const heightBenchmarks: HeightKnownBenchmark[] = []
  const seenKnown = new Set<string>()
  const stationShots = new Map<string, { ih: number; shots: GenericTpsShot[] }>()

  const addKnown = (id: string, northX: number, eastY: number, height?: number): void => {
    if (!id || !Number.isFinite(northX) || !Number.isFinite(eastY) || seenKnown.has(id)) return
    seenKnown.add(id)
    planeKnownPoints.push({ id, x: northX, y: eastY, ...(height !== undefined && Number.isFinite(height) ? { height } : {}) })
    if (height !== undefined && Number.isFinite(height)) {
      heightBenchmarks.push({ id, height })
    }
  }

  // Detect angle unit (decimal degrees default, or gon/grads, or radians)
  const metricMatch = text.match(/<Metric\b([^>]*)\/?>/i)
  const unitAttr = (metricMatch ? parseXmlTagAttrs(metricMatch[1] ?? '').angularUnit : undefined) ??
    xmlChildText(text, 'AngleUnit') ?? 'degrees'
  const angleMode: 'decimal-deg' | 'gon' | 'rad' = /grad|gon/i.test(unitAttr)
    ? 'gon'
    : /rad/i.test(unitAttr)
      ? 'rad'
      : 'decimal-deg'

  const parseAngle = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined
    const v = parseFlexibleAngleToRadians(raw, angleMode)
    return v === null ? undefined : v
  }

  // 1. Extract known points from <CgPoint name="P1">N E [H]</CgPoint> (DBX LandXML)
  for (const m of text.matchAll(/<CgPoint\b([^>]*)>([\s\S]*?)<\/CgPoint>/gi)) {
    const attrs = parseXmlTagAttrs(m[1] ?? '')
    const id = attrs.name ?? attrs.id ?? ''
    const nums = m[2]!.trim().split(/\s+/).map(Number)
    if (id && nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
      addKnown(id, nums[0]!, nums[1]!, nums.length >= 3 && Number.isFinite(nums[2]) ? nums[2] : undefined)
    }
  }

  // 2. Extract known points from HeXML <Point id="..." uniqueID="..."> <Coordinates><Grid n="..." e="..." h="..."/>
  for (const m of text.matchAll(/<Point\b([^>]*)>([\s\S]*?)<\/Point>/gi)) {
    const attrs = parseXmlTagAttrs(m[1] ?? '')
    const inner = m[2] ?? ''
    const id = attrs.name ?? attrs.id ?? attrs.uniqueID ?? xmlChildText(inner, 'Name') ?? ''
    const gridM = inner.match(/<Grid\b([^>]*)\/?>/i)
    if (id && gridM) {
      const ga = parseXmlTagAttrs(gridM[1] ?? '')
      const n = Number(ga.n ?? ga.N ?? ga.north ?? ga.North ?? ga.x ?? ga.X)
      const e = Number(ga.e ?? ga.E ?? ga.east ?? ga.East ?? ga.y ?? ga.Y)
      const h = Number(ga.h ?? ga.H ?? ga.z ?? ga.Z ?? ga.elevation ?? ga.Elevation)
      if (Number.isFinite(n) && Number.isFinite(e)) {
        addKnown(id, n, e, Number.isFinite(h) ? h : undefined)
      }
    } else if (id) {
      const n = Number(xmlChildText(inner, 'North') ?? xmlChildText(inner, 'Northing') ?? xmlChildText(inner, 'X'))
      const e = Number(xmlChildText(inner, 'East') ?? xmlChildText(inner, 'Easting') ?? xmlChildText(inner, 'Y'))
      const h = Number(xmlChildText(inner, 'Height') ?? xmlChildText(inner, 'Elevation') ?? xmlChildText(inner, 'Z'))
      if (Number.isFinite(n) && Number.isFinite(e)) {
        addKnown(id, n, e, Number.isFinite(h) ? h : undefined)
      }
    }
  }

  // Map setupID -> { stationName, ih }
  const setupMap = new Map<string, { stationName: string; ih: number }>()
  for (const m of text.matchAll(/<InstrumentSetup\b([^>]*)>([\s\S]*?)<\/InstrumentSetup>/gi)) {
    const attrs = parseXmlTagAttrs(m[1] ?? '')
    const inner = m[2] ?? ''
    const setupId = attrs.id ?? attrs.stationName ?? 'ST1'
    const stName = attrs.stationName ?? attrs.id ?? 'ST1'
    const ih = Number(attrs.instrumentHeight ?? 0)
    setupMap.set(setupId, { stationName: stName, ih: Number.isFinite(ih) ? ih : 0 })
    const ipM = inner.match(/<InstrumentPoint\b([^>]*)>([\s\S]*?)<\/InstrumentPoint>/i)
    if (ipM) {
      const nums = ipM[2]!.trim().split(/\s+/).map(Number)
      if (nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
        addKnown(stName, nums[0]!, nums[1]!, nums.length >= 3 && Number.isFinite(nums[2]) ? nums[2] : undefined)
      }
    }
  }

  // Map targetSetupID -> { th, prismConstantMm }
  const targetSetupMap = new Map<string, { th: number; prismConstantMm: number }>()
  for (const m of text.matchAll(/<TargetSetup\b([^>]*)\/?>/gi)) {
    const a = parseXmlTagAttrs(m[1] ?? '')
    if (a.id) {
      const th = Number(a.targetHeight ?? 0)
      const pc = Number(a.prismConstant ?? 0)
      // LandXML prismConstant can be in mm or m; if |pc| <= 0.1 and != 0, convert m -> mm
      const pcMm = Number.isFinite(pc) ? (Math.abs(pc) > 0 && Math.abs(pc) < 0.2 ? pc * 1_000 : pc) : 0
      targetSetupMap.set(a.id, { th: Number.isFinite(th) ? th : 0, prismConstantMm: pcMm })
    }
  }

  const pushShot = (stName: string, ih: number, shot: GenericTpsShot): void => {
    if (!stationShots.has(stName)) stationShots.set(stName, { ih, shots: [] })
    stationShots.get(stName)!.shots.push(shot)
  }

  // 3A. Parse LandXML DBX <RawObservation .../> and <ReducedObservation .../>
  let seq = 0
  for (const m of text.matchAll(/<(RawObservation|ReducedObservation)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi)) {
    seq += 1
    const attrs = parseXmlTagAttrs(m[2] ?? '')
    const inner = m[3] ?? ''
    const setupInfo = (attrs.setupID ? setupMap.get(attrs.setupID) : undefined) ?? {
      stationName: attrs.setupID ?? attrs.station ?? 'ST1',
      ih: Number(attrs.instrumentHeight ?? 0) || 0
    }
    const tgtSetup = attrs.targetSetupID ? targetSetupMap.get(attrs.targetSetupID) : undefined
    const target =
      attrs.targetID ??
      attrs.targetName ??
      attrs.name ??
      inner.match(/<TargetPoint\b[^>]*name="([^"]+)"/i)?.[1] ??
      ''
    const hz = parseAngle(attrs.horizAngle ?? attrs.azimuth ?? attrs.hz ?? xmlChildText(inner, 'HorizAngle'))
    const vz = parseAngle(attrs.zenithAngle ?? attrs.vertAngle ?? attrs.v ?? xmlChildText(inner, 'ZenithAngle'))
    const sdRaw = Number(attrs.slopeDistance ?? attrs.sd ?? xmlChildText(inner, 'SlopeDistance'))
    const hdRaw = Number(attrs.horizDistance ?? attrs.hd ?? xmlChildText(inner, 'HorizDistance'))
    const thRaw = Number(attrs.targetHeight ?? tgtSetup?.th ?? xmlChildText(inner, 'TargetHeight') ?? 0)
    const pcAttr = Number(attrs.prismConstant ?? tgtSetup?.prismConstantMm ?? 0)
    const prismConstantMm = Number.isFinite(pcAttr)
      ? Math.abs(pcAttr) > 0 && Math.abs(pcAttr) < 0.2
        ? pcAttr * 1_000
        : pcAttr
      : 0
    const faceRaw = (attrs.face ?? attrs.directFace ?? '').toLowerCase()
    const face: 1 | 2 | undefined =
      faceRaw === '2' || faceRaw === 'ii' || faceRaw === 'face2' || faceRaw === 'false'
        ? 2
        : faceRaw === '1' || faceRaw === 'i' || faceRaw === 'face1' || faceRaw === 'true'
          ? 1
          : undefined

    if (target && hz !== undefined) {
      pushShot(setupInfo.stationName, setupInfo.ih, {
        lineNo: seq,
        target,
        hz,
        vz,
        sd: Number.isFinite(sdRaw) && sdRaw > 0 ? sdRaw : undefined,
        hd: Number.isFinite(hdRaw) && hdRaw > 0 ? hdRaw : undefined,
        th: Number.isFinite(thRaw) ? thRaw : 0,
        prismConstantMm,
        face
      })
    }
  }

  // 3B. Parse Leica HeXML <Setup ...><TPSObservation ...>...</TPSObservation></Setup>
  for (const sm of text.matchAll(/<Setup\b([^>]*)>([\s\S]*?)<\/Setup>/gi)) {
    const sAttrs = parseXmlTagAttrs(sm[1] ?? '')
    const sBody = sm[2] ?? ''
    const stName = sAttrs.stationID ?? sAttrs.station ?? sAttrs.name ?? xmlChildText(sBody, 'StationID') ?? 'ST1'
    const ih = Number(sAttrs.instrumentHeight ?? xmlChildText(sBody, 'InstrumentHeight') ?? 0) || 0

    for (const om of sBody.matchAll(/<TPSObservation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/TPSObservation>)/gi)) {
      seq += 1
      const oa = parseXmlTagAttrs(om[1] ?? '')
      const ob = om[2] ?? ''
      const target = oa.targetID ?? oa.target ?? xmlChildText(ob, 'TargetID') ?? xmlChildText(ob, 'Target') ?? ''
      const hz = parseAngle(oa.hz ?? oa.Hz ?? xmlChildText(ob, 'Hz') ?? xmlChildText(ob, 'HorizontalAngle'))
      const vz = parseAngle(oa.v ?? oa.V ?? oa.zenith ?? xmlChildText(ob, 'V') ?? xmlChildText(ob, 'ZenithAngle'))
      const sdRaw = Number(oa.sd ?? oa.slopeDistance ?? xmlChildText(ob, 'SlopeDistance') ?? xmlChildText(ob, 'SD'))
      const hdRaw = Number(oa.hd ?? oa.horizontalDistance ?? xmlChildText(ob, 'HorizontalDistance') ?? xmlChildText(ob, 'HD'))
      const thRaw = Number(oa.targetHeight ?? xmlChildText(ob, 'TargetHeight') ?? 0)
      const pcRaw = Number(oa.prismConstant ?? xmlChildText(ob, 'PrismConstant') ?? 0)
      const prismConstantMm = Number.isFinite(pcRaw)
        ? Math.abs(pcRaw) > 0 && Math.abs(pcRaw) < 0.2
          ? pcRaw * 1_000
          : pcRaw
        : 0
      const faceStr = (oa.face ?? xmlChildText(ob, 'Face') ?? '').toLowerCase()
      const face: 1 | 2 | undefined =
        faceStr === '2' || faceStr === 'ii' || faceStr === 'face2'
          ? 2
          : faceStr === '1' || faceStr === 'i' || faceStr === 'face1'
            ? 1
            : undefined
      if (target && hz !== undefined) {
        pushShot(stName, ih, {
          lineNo: seq,
          target,
          hz,
          vz,
          sd: Number.isFinite(sdRaw) && sdRaw > 0 ? sdRaw : undefined,
          hd: Number.isFinite(hdRaw) && hdRaw > 0 ? hdRaw : undefined,
          th: Number.isFinite(thRaw) ? thRaw : 0,
          prismConstantMm,
          face
        })
      }
    }
  }

  const reduced = reduceGenericTpsStations({
    fileName,
    sourceText: text,
    idPrefix: 'hexml',
    instrumentModel: 'Leica HeXML / DBX TPS',
    stationShots,
    planePreset
  })

  return {
    planeKnownPoints,
    heightBenchmarks,
    ...reduced
  }
}

export function isTrimbleJobXmlText(text: string): boolean {
  return (
    /<JOBFile\b/i.test(text) ||
    (/<FieldBook\b/i.test(text) && /<(?:StationRecord|PointRecord|ObservationRecord|TargetRecord)\b/i.test(text))
  )
}

/**
 * Production parser for Trimble JobXML (.jxl) survey fieldbooks.
 * Extracts StationRecord, TargetRecord, PointRecord (Grid coords & Circle observations),
 * and ObservationRecord with Face1/Face2 averaging, 2C/index checks, and trig heights.
 */
export function parseUniversalTrimbleJxl(
  fileName: string,
  text: string,
  planePreset: PlaneGradePresetId = 'cpiii-1sec'
): {
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
  planeObservations: PlaneObservationInput[]
  heightObservations: HeightObservationInput[]
  tpsStationChecks: CpiiiStationCheckResult[]
} {
  const planeKnownPoints: PlaneKnownPoint[] = []
  const heightBenchmarks: HeightKnownBenchmark[] = []
  const seenKnown = new Set<string>()
  const stationShots = new Map<string, { ih: number; shots: GenericTpsShot[] }>()

  const angleUnitsStr = xmlChildText(text, 'AngleUnits') ?? 'Degrees'
  const angleMode: 'decimal-deg' | 'gon' | 'rad' = /gon|grad/i.test(angleUnitsStr)
    ? 'gon'
    : /rad/i.test(angleUnitsStr)
      ? 'rad'
      : 'decimal-deg'

  const parseAngle = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined
    const v = parseFlexibleAngleToRadians(raw, angleMode)
    return v === null ? undefined : v
  }

  // First pass: map TargetRecord IDs -> { th, prismConstantMm } and StationRecord IDs -> { name, ih }
  const targetsById = new Map<string, { th: number; prismConstantMm: number }>()
  for (const tm of text.matchAll(/<TargetRecord\b([^>]*)>([\s\S]*?)<\/TargetRecord>/gi)) {
    const attrs = parseXmlTagAttrs(tm[1] ?? '')
    const body = tm[2] ?? ''
    const id = attrs.ID ?? attrs.id ?? xmlChildText(body, 'ID') ?? ''
    const th = Number(xmlChildText(body, 'TargetHeight') ?? 0)
    const pc = Number(xmlChildText(body, 'PrismConstant') ?? 0)
    const pcMm = Number.isFinite(pc) ? (Math.abs(pc) > 0 && Math.abs(pc) < 0.2 ? pc * 1_000 : pc) : 0
    if (id) targetsById.set(id, { th: Number.isFinite(th) ? th : 0, prismConstantMm: pcMm })
  }

  const stationsById = new Map<string, { name: string; ih: number }>()
  let activeStation = 'ST1'
  let activeIh = 0
  let activeTargetMeta = { th: 0, prismConstantMm: 0 }
  let seq = 0

  // Scan records in exact document order so StationRecord / TargetRecord state flows naturally into observations
  const recordRegex = /<(StationRecord|TargetRecord|PointRecord|ObservationRecord)\b([^>]*)>([\s\S]*?)<\/\1>/gi
  for (const m of text.matchAll(recordRegex)) {
    const tag = m[1]!
    const attrs = parseXmlTagAttrs(m[2] ?? '')
    const body = m[3] ?? ''
    seq += 1

    if (tag === 'StationRecord') {
      const stName = xmlChildText(body, 'StationName') ?? xmlChildText(body, 'Name') ?? activeStation
      const ih = Number(xmlChildText(body, 'TheodoliteHeight') ?? xmlChildText(body, 'InstrumentHeight') ?? 0)
      activeStation = stName
      activeIh = Number.isFinite(ih) ? ih : 0
      const recId = attrs.ID ?? attrs.id
      if (recId) stationsById.set(recId, { name: activeStation, ih: activeIh })
      continue
    }

    if (tag === 'TargetRecord') {
      const th = Number(xmlChildText(body, 'TargetHeight') ?? 0)
      const pc = Number(xmlChildText(body, 'PrismConstant') ?? 0)
      const pcMm = Number.isFinite(pc) ? (Math.abs(pc) > 0 && Math.abs(pc) < 0.2 ? pc * 1_000 : pc) : 0
      activeTargetMeta = { th: Number.isFinite(th) ? th : 0, prismConstantMm: pcMm }
      continue
    }

    // PointRecord may contain Grid coordinates (known point) AND/OR Circle observations
    const ptName = xmlChildText(body, 'Name') ?? xmlChildText(body, 'TargetName') ?? attrs.name ?? ''
    const gridBlock = body.match(/<(?:Grid|ComputedGrid)\b[^>]*>([\s\S]*?)<\/(?:Grid|ComputedGrid)>/i)?.[1]
    if (ptName && gridBlock && !seenKnown.has(ptName)) {
      const n = Number(xmlChildText(gridBlock, 'North'))
      const e = Number(xmlChildText(gridBlock, 'East'))
      const el = Number(xmlChildText(gridBlock, 'Elevation'))
      if (Number.isFinite(n) && Number.isFinite(e)) {
        seenKnown.add(ptName)
        planeKnownPoints.push({ id: ptName, x: n, y: e, ...(Number.isFinite(el) ? { height: el } : {}) })
        if (Number.isFinite(el)) heightBenchmarks.push({ id: ptName, height: el })
      }
    }

    const circleBlock = body.match(/<Circle\b[^>]*>([\s\S]*?)<\/Circle>/i)?.[1] ?? (tag === 'ObservationRecord' ? body : undefined)
    if (ptName && circleBlock) {
      const hz = parseAngle(xmlChildText(circleBlock, 'HorizontalCircle') ?? xmlChildText(circleBlock, 'HorizontalAngle'))
      const vz = parseAngle(xmlChildText(circleBlock, 'VerticalCircle') ?? xmlChildText(circleBlock, 'ZenithAngle'))
      const sdRaw = Number(xmlChildText(circleBlock, 'EDMDistance') ?? xmlChildText(circleBlock, 'SlopeDistance'))
      const hdRaw = Number(xmlChildText(circleBlock, 'HorizontalDistance'))
      if (hz !== undefined) {
        const stRefId = xmlChildText(body, 'StationID')
        const stInfo = stRefId && stationsById.has(stRefId) ? stationsById.get(stRefId)! : { name: activeStation, ih: activeIh }
        const tgtRefId = xmlChildText(body, 'TargetID')
        const tgtMeta = tgtRefId && targetsById.has(tgtRefId) ? targetsById.get(tgtRefId)! : activeTargetMeta
        const explicitTh = Number(xmlChildText(body, 'TargetHeight'))
        const faceStr = (xmlChildText(circleBlock, 'Face') ?? xmlChildText(body, 'Face') ?? '').toLowerCase()
        const face: 1 | 2 | undefined =
          faceStr.includes('2') || faceStr === 'ii' ? 2 : faceStr.includes('1') || faceStr === 'i' ? 1 : undefined

        if (!stationShots.has(stInfo.name)) stationShots.set(stInfo.name, { ih: stInfo.ih, shots: [] })
        stationShots.get(stInfo.name)!.shots.push({
          lineNo: seq,
          target: ptName,
          hz,
          vz,
          sd: Number.isFinite(sdRaw) && sdRaw > 0 ? sdRaw : undefined,
          hd: Number.isFinite(hdRaw) && hdRaw > 0 ? hdRaw : undefined,
          th: Number.isFinite(explicitTh) ? explicitTh : tgtMeta.th,
          prismConstantMm: tgtMeta.prismConstantMm,
          face
        })
      }
    }
  }

  const reduced = reduceGenericTpsStations({
    fileName,
    sourceText: text,
    idPrefix: 'jxl',
    instrumentModel: 'Trimble JobXML (.jxl)',
    stationShots,
    planePreset
  })

  return {
    planeKnownPoints,
    heightBenchmarks,
    ...reduced
  }
}

// ======================= 9. Sokkia / Topcon / South (南方) Digital Level Field Books =======================

export function isSokkiaTopconSouthLevelText(text: string): boolean {
  if (/For\s+M5\s*\||\|KD1\s+/i.test(text)) return false
  if (isLeicaGsiText(text)) return false
  // Detect explicit vendor headers or B1/F1/F2/B2, BS1/FS1/FS2/BS2, or Chinese 后1/前1/前2/后2 patterns
  const hasVendorHeader = /(?:SOKKIA\s+SDL|TOPCON\s+DL|SOUTH\s+DL|南方电子水准|索佳水准|拓普康水准)/i.test(text)
  const hasDoubleShotCodes =
    /(?:^|[\r\n])\s*(?:B1|BS1|后视1|后1)[,，\s]+\S+[,，\s]+[+-]?\d+\.\d+/im.test(text) &&
    /(?:^|[\r\n])\s*(?:F1|FS1|前视1|前1)[,，\s]+\S+[,，\s]+[+-]?\d+\.\d+/im.test(text)
  const hasSingleShotCommaCodes =
    /(?:^|[\r\n])\s*(?:BS|B|后视)[,，]\s*\S+[,，]\s*[+-]?\d+\.\d+[,，]\s*\d+(?:\.\d+)?/im.test(text) &&
    /(?:^|[\r\n])\s*(?:FS|F|前视)[,，]\s*\S+[,，]\s*[+-]?\d+\.\d+[,，]\s*\d+(?:\.\d+)?/im.test(text)
  const hasCombinedStationLine =
    /(?:^|[\r\n])\s*STN[,，\s]+\S+[,，\s]+\S+[,，\s]+\d+\.\d+[,，\s]+\d+\.\d+[,，\s]+\d+\.\d+[,，\s]+\d+\.\d+/im.test(text)
  return hasVendorHeader || hasDoubleShotCodes || hasSingleShotCommaCodes || hasCombinedStationLine
}

/**
 * Production parser for Sokkia SDL30/SDL50, Topcon DL-500/DL-101C, and South (南方) DL-2007/DL-202
 * digital level fieldbooks supporting BF, BFFB, and aBFFB station observation sequences with full QC.
 */
export function parseUniversalSokkiaTopconSouthLevel(
  fileName: string,
  text: string,
  gradePreset: HeightGradePresetId = 'leveling-grade-2'
): {
  benchmarks: HeightKnownBenchmark[]
  observations: HeightObservationInput[]
  qc: LevelingFileQcSummary
} {
  const std = HEIGHT_GRADE_STANDARDS[gradePreset]
  const benchmarks: HeightKnownBenchmark[] = []
  const seenBm = new Set<string>()
  const stations: DigitalLevelStationCheck[] = []
  const rawHops: Array<{ from: string; to: string; dhM: number; distKm: number }> = []

  const instrumentType = /TOPCON/i.test(text)
    ? 'Topcon DL 电子水准仪'
    : /SOUTH|南方/i.test(text)
      ? '南方 (South) DL 电子水准仪'
      : 'Sokkia SDL / Topcon / 南方 电子水准仪'

  let cumImbalance = 0

  type LevelShot = { kind: 'B' | 'F'; pointId: string; readingM: number; distM: number }
  let buf: LevelShot[] = []

  const pushStationCheck = (bShots: LevelShot[], fShots: LevelShot[], firstKind: 'B' | 'F'): void => {
    const bsId = bShots[0]!.pointId
    const fsId = fShots[fShots.length - 1]!.pointId
    const bsDist = bShots.reduce((s, x) => s + x.distM, 0) / bShots.length
    const fsDist = fShots.reduce((s, x) => s + x.distM, 0) / fShots.length
    const imb = bsDist - fsDist
    cumImbalance += imb

    let meanDh = 0
    let bsDiffMm: number | undefined
    let fsDiffMm: number | undefined
    let dhDiscMm: number | undefined
    let mode: DigitalLevelStationCheck['mode'] = 'BF'

    if (bShots.length >= 2 && fShots.length >= 2) {
      mode = firstKind === 'F' ? 'aBFFB' : 'BFFB'
      const dh1 = bShots[0]!.readingM - fShots[0]!.readingM
      const dh2 = bShots[1]!.readingM - fShots[1]!.readingM
      meanDh = 0.5 * (dh1 + dh2)
      bsDiffMm = Math.abs(bShots[0]!.readingM - bShots[1]!.readingM) * 1_000
      fsDiffMm = Math.abs(fShots[0]!.readingM - fShots[1]!.readingM) * 1_000
      dhDiscMm = Math.abs(dh1 - dh2) * 1_000
    } else {
      meanDh = bShots[0]!.readingM - fShots[0]!.readingM
    }

    const exceeded: string[] = []
    if (Math.max(bsDist, fsDist) > std.maxSightLengthM) {
      exceeded.push(`视线长 ${Math.max(bsDist, fsDist).toFixed(2)}m > ${std.maxSightLengthM}m`)
    }
    if (Math.abs(imb) > std.maxSightImbalanceM) {
      exceeded.push(`前后视距差 ${Math.abs(imb).toFixed(2)}m > ${std.maxSightImbalanceM}m`)
    }
    if (Math.abs(cumImbalance) > std.maxCumulativeImbalanceM) {
      exceeded.push(`累积视距差 ${Math.abs(cumImbalance).toFixed(2)}m > ${std.maxCumulativeImbalanceM}m`)
    }
    if (dhDiscMm !== undefined && dhDiscMm > std.maxStationHeightDiffDiscrepancyMm) {
      exceeded.push(`两次高差之差 ${dhDiscMm.toFixed(2)}mm > ${std.maxStationHeightDiffDiscrepancyMm}mm`)
    }

    stations.push({
      stationIndex: stations.length + 1,
      backsightId: bsId,
      foresightId: fsId,
      mode,
      backsightDistM: bsDist,
      foresightDistM: fsDist,
      sightImbalanceM: imb,
      cumulativeImbalanceM: cumImbalance,
      ...(bsDiffMm !== undefined ? { backsightReadingDiffMm: bsDiffMm } : {}),
      ...(fsDiffMm !== undefined ? { foresightReadingDiffMm: fsDiffMm } : {}),
      ...(dhDiscMm !== undefined ? { heightDiffDiscrepancyMm: dhDiscMm } : {}),
      meanDeltaHeightM: meanDh,
      passed: exceeded.length === 0,
      exceededChecks: exceeded
    })
    rawHops.push({
      from: bsId,
      to: fsId,
      dhM: meanDh,
      distKm: Math.max(0.001, (bsDist + fsDist) / 1_000)
    })
  }

  const flushBuf = (): void => {
    const bShots = buf.filter((s) => s.kind === 'B')
    const fShots = buf.filter((s) => s.kind === 'F')
    if (bShots.length >= 1 && fShots.length >= 1) {
      pushStationCheck(bShots, fShots, buf[0]!.kind)
    }
    buf = []
  }

  const classifyShotCode = (token: string): 'B' | 'F' | null => {
    const u = token.trim().toUpperCase()
    if (/^(?:B|BS|B1|B2|BS1|BS2|RB|后视|后1|后2|后视1|后视2)$/.test(u)) return 'B'
    if (/^(?:F|FS|F1|F2|FS1|FS2|RF|前视|前1|前2|前视1|前视2)$/.test(u)) return 'F'
    return null
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = stripInlineComment(rawLine)
    if (!cleaned || /^(?:SOKKIA|TOPCON|SOUTH|LINE|END|DATE|INST|测站|点号|序号)/i.test(cleaned)) continue
    const tokens = splitSurveyTokens(cleaned).filter(Boolean)
    if (tokens.length < 3) continue

    const t0u = tokens[0]!.toUpperCase()

    // Benchmark line: "BM, BM01, 100.0000" or "KNOWN, BM01, 100.0000" or "H, BM01, 100.0000"
    if (/^(?:BM|KNOWN|H|水准点|起算点)$/.test(t0u) && Number.isFinite(Number(tokens[2]))) {
      const bmId = tokens[1]!
      if (!seenBm.has(bmId)) {
        seenBm.add(bmId)
        benchmarks.push({ id: bmId, height: Number(tokens[2]) })
      }
      continue
    }

    // Combined South DL station line: "STN, BS_ID, FS_ID, B1, F1, F2, B2, BS_DIST, FS_DIST" (BFFB)
    // or "STN, BS_ID, FS_ID, B1, F1, BS_DIST, FS_DIST" (BF)
    if (t0u === 'STN' && tokens.length >= 7) {
      flushBuf()
      const bsId = tokens[1]!
      const fsId = tokens[2]!
      const nums = tokens.slice(3).map(Number)
      if (nums.length >= 6 && nums.slice(0, 6).every((v) => Number.isFinite(v))) {
        // B1, F1, F2, B2, bsDist, fsDist
        const [b1, f1, f2, b2, dB, dF] = nums
        pushStationCheck(
          [
            { kind: 'B', pointId: bsId, readingM: b1!, distM: Math.abs(dB!) },
            { kind: 'B', pointId: bsId, readingM: b2!, distM: Math.abs(dB!) }
          ],
          [
            { kind: 'F', pointId: fsId, readingM: f1!, distM: Math.abs(dF!) },
            { kind: 'F', pointId: fsId, readingM: f2!, distM: Math.abs(dF!) }
          ],
          'B'
        )
        continue
      }
      if (nums.length >= 4 && nums.slice(0, 4).every((v) => Number.isFinite(v))) {
        const [b1, f1, dB, dF] = nums
        pushStationCheck(
          [{ kind: 'B', pointId: bsId, readingM: b1!, distM: Math.abs(dB!) }],
          [{ kind: 'F', pointId: fsId, readingM: f1!, distM: Math.abs(dF!) }],
          'B'
        )
        continue
      }
    }

    // Individual staff reading line: either "<code: B1/F1/...>, <ptId>, <readingM> [, <distM>]"
    // OR "<ptId>, <code: B/F/...>, <readingM> [, <distM>]"
    const code0 = classifyShotCode(tokens[0]!)
    const code1 = classifyShotCode(tokens[1]!)
    if ((code0 || code1) && Number.isFinite(Number(tokens[2]))) {
      const kind = (code0 ?? code1)!
      const pointId = code0 ? tokens[1]! : tokens[0]!
      const readingM = Number(tokens[2])
      const distRaw = tokens[3] !== undefined ? Number(tokens[3]) : Number.NaN
      const distM = Number.isFinite(distRaw) && distRaw > 0 ? distRaw : 25

      // Flush when starting a new BF station (previous 2 shots were B+F and next is B on the previous F point)
      if (
        buf.length >= 4 ||
        (buf.length === 2 &&
          buf[0]!.kind === 'B' &&
          buf[1]!.kind === 'F' &&
          kind === 'B' &&
          pointId !== buf[0]!.pointId)
      ) {
        flushBuf()
      }
      buf.push({ kind, pointId, readingM, distM })
      if (buf.length === 4) flushBuf()
    }
  }
  flushBuf()

  const observations = collapseTurningPointsIntoSections(fileName, rawHops, seenBm)
  const qc: LevelingFileQcSummary = {
    fileName,
    instrumentType,
    stationCount: stations.length,
    passedStationCount: stations.filter((s) => s.passed).length,
    totalRouteLengthKm: rawHops.reduce((s, h) => s + h.distKm, 0),
    maxSightLengthM: stations.reduce((m, s) => Math.max(m, s.backsightDistM, s.foresightDistM), 0),
    maxSightImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.sightImbalanceM)), 0),
    maxCumulativeImbalanceM: stations.reduce((m, s) => Math.max(m, Math.abs(s.cumulativeImbalanceM)), 0),
    maxHeightDiffDiscrepancyMm: stations.reduce((m, s) => Math.max(m, s.heightDiffDiscrepancyMm ?? 0), 0),
    passed: stations.every((s) => s.passed),
    stations
  }

  return { benchmarks, observations, qc }
}

// ======================= 10. DXF Engineering Importer (Control Points / Centerline / Cross-Sections) =======================

export function isDxfText(text: string): boolean {
  return /(?:^|\r?\n)\s*0\r?\n\s*SECTION\r?\n\s*2\r?\n\s*(?:HEADER|TABLES|ENTITIES|BLOCKS)/i.test(text)
}

function cadToSurveyXY(cadX: number, cadY: number, axisOrder: 'NE' | 'EN'): { x: number; y: number } {
  // Standard Chinese surveying CAD convention: CAD X = Easting (Survey Y), CAD Y = Northing (Survey X)
  return axisOrder === 'NE' ? { x: cadY, y: cadX } : { x: cadX, y: cadY }
}

function expandBulgeSegment(
  p1: { cadX: number; cadY: number },
  p2: { cadX: number; cadY: number },
  bulge: number,
  layer: string,
  axisOrder: 'NE' | 'EN'
): DxfCenterlineSegment {
  const s1 = cadToSurveyXY(p1.cadX, p1.cadY, axisOrder)
  const s2 = cadToSurveyXY(p2.cadX, p2.cadY, axisOrder)
  const chord = Math.hypot(p2.cadX - p1.cadX, p2.cadY - p1.cadY)
  if (Math.abs(bulge) < 1e-9 || chord < 1e-9) {
    return { kind: 'line', layer, startX: s1.x, startY: s1.y, endX: s2.x, endY: s2.y, lengthM: chord }
  }
  // DXF bulge = tan(theta / 4), where theta > 0 is counter-clockwise (left turn in plan view!) and theta < 0 is clockwise (right turn!)
  const theta = 4 * Math.atan(Math.abs(bulge))
  const radiusM = chord / (2 * Math.sin(theta / 2))
  const sagittaSign = bulge > 0 ? 1 : -1
  // Distance from midpoint to center along left-hand normal to chord (in CAD XY where +X=East, +Y=North)
  const halfChord = 0.5 * chord
  const apothem = radiusM * Math.cos(theta / 2) * (theta > Math.PI ? -1 : 1)
  const ux = (p2.cadX - p1.cadX) / chord
  const uy = (p2.cadY - p1.cadY) / chord
  // Left normal in CAD (+X right, +Y up): (-uy, ux)
  const midX = 0.5 * (p1.cadX + p2.cadX)
  const midY = 0.5 * (p1.cadY + p2.cadY)
  const cCadX = midX + sagittaSign * apothem * -uy
  const cCadY = midY + sagittaSign * apothem * ux
  const centerS = cadToSurveyXY(cCadX, cCadY, axisOrder)
  void halfChord
  return {
    kind: 'arc',
    layer,
    startX: s1.x,
    startY: s1.y,
    endX: s2.x,
    endY: s2.y,
    centerX: centerS.x,
    centerY: centerS.y,
    radiusM,
    lengthM: radiusM * theta,
    turnDirection: bulge > 0 ? 'left' : 'right',
    bulge
  }
}

/**
 * Extract engineering control points (POINT/INSERT + nearest TEXT/MTEXT labels),
 * route centerline geometry (LINE/ARC/LWPOLYLINE/POLYLINE with BULGE),
 * and design cross-section polylines from ASCII AutoCAD DXF text.
 */
export function parseUniversalDxf(
  fileName: string,
  text: string,
  options?: { axisOrder?: 'NE' | 'EN'; labelSnapRadiusM?: number }
): {
  engineering: ParsedDxfEngineering
  planeKnownPoints: PlaneKnownPoint[]
  heightBenchmarks: HeightKnownBenchmark[]
} {
  const axisOrder = options?.axisOrder ?? 'NE'
  const lines = text.split(/\r?\n/)
  const pairs: Array<{ code: number; value: string }> = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim())
    const value = lines[i + 1]!.trim()
    if (Number.isFinite(code)) pairs.push({ code, value })
  }

  // Locate ENTITIES section
  let idx = 0
  let inEntities = false
  const layersSet = new Set<string>()

  type RawPoint = { cadX: number; cadY: number; z?: number; layer: string; sourceEntity: 'POINT' | 'INSERT'; blockName?: string }
  type RawText = { text: string; cadX: number; cadY: number; layer: string }
  const rawPoints: RawPoint[] = []
  const rawTexts: RawText[] = []
  const centerlineSegments: DxfCenterlineSegment[] = []
  const crossSections: DxfCrossSectionPolyline[] = []

  const isSectionLayer = (layer: string): boolean =>
    /(?:SECTION|CROSS|PROFILE|TUNNEL|CLEARANCE|LINING|断面|限界|衬砌)/i.test(layer)

  while (idx < pairs.length) {
    const p = pairs[idx]!
    if (p.code === 0 && p.value.toUpperCase() === 'SECTION') {
      const next = pairs[idx + 1]
      if (next && next.code === 2 && next.value.toUpperCase() === 'ENTITIES') {
        inEntities = true
        idx += 2
        continue
      }
    }
    if (p.code === 0 && p.value.toUpperCase() === 'ENDSEC') {
      inEntities = false
      idx += 1
      continue
    }
    if (!inEntities || p.code !== 0) {
      idx += 1
      continue
    }

    const entityType = p.value.toUpperCase()
    idx += 1
    const props: Array<{ code: number; value: string }> = []
    while (idx < pairs.length && pairs[idx]!.code !== 0) {
      props.push(pairs[idx]!)
      idx += 1
    }

    const firstVal = (code: number): string | undefined => props.find((x) => x.code === code)?.value
    const firstNum = (code: number): number | undefined => {
      const v = firstVal(code)
      if (v === undefined) return undefined
      const n = Number(v)
      return Number.isFinite(n) ? n : undefined
    }
    const layer = firstVal(8) ?? '0'
    layersSet.add(layer)

    if (entityType === 'POINT' || entityType === 'INSERT') {
      const cx = firstNum(10)
      const cy = firstNum(20)
      const cz = firstNum(30)
      if (cx !== undefined && cy !== undefined) {
        rawPoints.push({
          cadX: cx,
          cadY: cy,
          ...(cz !== undefined ? { z: cz } : {}),
          layer,
          sourceEntity: entityType,
          ...(entityType === 'INSERT' && firstVal(2) ? { blockName: firstVal(2) } : {})
        })
      }
    } else if (entityType === 'TEXT' || entityType === 'MTEXT') {
      const cx = firstNum(10)
      const cy = firstNum(20)
      const rawStr = firstVal(1) ?? ''
      const cleanStr = rawStr.replace(/\\P/gi, ' ').replace(/\{[^;]*;|[{}]/g, '').trim()
      if (cx !== undefined && cy !== undefined && cleanStr) {
        rawTexts.push({ text: cleanStr, cadX: cx, cadY: cy, layer })
      }
    } else if (entityType === 'LINE') {
      const x1 = firstNum(10)
      const y1 = firstNum(20)
      const x2 = firstNum(11)
      const y2 = firstNum(21)
      if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
        centerlineSegments.push(
          expandBulgeSegment({ cadX: x1, cadY: y1 }, { cadX: x2, cadY: y2 }, 0, layer, axisOrder)
        )
      }
    } else if (entityType === 'ARC') {
      const cx = firstNum(10)
      const cy = firstNum(20)
      const r = firstNum(40)
      const aStartDeg = firstNum(50)
      const aEndDeg = firstNum(51)
      if (cx !== undefined && cy !== undefined && r !== undefined && r > 0 && aStartDeg !== undefined && aEndDeg !== undefined) {
        const a1 = (aStartDeg * Math.PI) / 180
        const a2 = (aEndDeg * Math.PI) / 180
        let sweep = ((a2 - a1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
        if (sweep < 1e-9) sweep = 2 * Math.PI
        const p1 = cadToSurveyXY(cx + r * Math.cos(a1), cy + r * Math.sin(a1), axisOrder)
        const p2 = cadToSurveyXY(cx + r * Math.cos(a2), cy + r * Math.sin(a2), axisOrder)
        const ctr = cadToSurveyXY(cx, cy, axisOrder)
        centerlineSegments.push({
          kind: 'arc',
          layer,
          startX: p1.x,
          startY: p1.y,
          endX: p2.x,
          endY: p2.y,
          centerX: ctr.x,
          centerY: ctr.y,
          radiusM: r,
          lengthM: r * sweep,
          turnDirection: 'left' // DXF ARC is always defined counter-clockwise from startAngle to endAngle
        })
      }
    } else if (entityType === 'LWPOLYLINE') {
      const flags = firstNum(70) ?? 0
      const closed = (flags & 1) === 1
      const verts: Array<{ cadX: number; cadY: number; bulge: number }> = []
      let curr: { cadX?: number; cadY?: number; bulge: number } | null = null
      for (const prop of props) {
        if (prop.code === 10) {
          if (curr && curr.cadX !== undefined && curr.cadY !== undefined) {
            verts.push({ cadX: curr.cadX, cadY: curr.cadY, bulge: curr.bulge })
          }
          curr = { cadX: Number(prop.value), bulge: 0 }
        } else if (prop.code === 20 && curr) {
          curr.cadY = Number(prop.value)
        } else if (prop.code === 42 && curr) {
          const b = Number(prop.value)
          if (Number.isFinite(b)) curr.bulge = b
        }
      }
      if (curr && curr.cadX !== undefined && curr.cadY !== undefined) {
        verts.push({ cadX: curr.cadX, cadY: curr.cadY, bulge: curr.bulge })
      }
      if (verts.length >= 2) {
        const segs: DxfCenterlineSegment[] = []
        const edgeCount = closed ? verts.length : verts.length - 1
        for (let vi = 0; vi < edgeCount; vi += 1) {
          const a = verts[vi]!
          const b = verts[(vi + 1) % verts.length]!
          segs.push(expandBulgeSegment(a, b, a.bulge, layer, axisOrder))
        }
        if (closed || isSectionLayer(layer)) {
          crossSections.push({
            id: `${layer}:sec:${crossSections.length + 1}`,
            layer,
            closed,
            vertices: verts.map((v) => ({ ...cadToSurveyXY(v.cadX, v.cadY, axisOrder), bulge: v.bulge })),
            segments: segs
          })
        } else {
          centerlineSegments.push(...segs)
        }
      }
    } else if (entityType === 'POLYLINE') {
      const flags = firstNum(70) ?? 0
      const closed = (flags & 1) === 1
      const verts: Array<{ cadX: number; cadY: number; bulge: number }> = []
      while (idx < pairs.length) {
        if (pairs[idx]!.code === 0 && pairs[idx]!.value.toUpperCase() === 'SEQEND') {
          idx += 1
          while (idx < pairs.length && pairs[idx]!.code !== 0) idx += 1
          break
        }
        if (pairs[idx]!.code === 0 && pairs[idx]!.value.toUpperCase() === 'VERTEX') {
          idx += 1
          let vx: number | undefined
          let vy: number | undefined
          let vb = 0
          while (idx < pairs.length && pairs[idx]!.code !== 0) {
            const vp = pairs[idx]!
            if (vp.code === 10) vx = Number(vp.value)
            else if (vp.code === 20) vy = Number(vp.value)
            else if (vp.code === 42) vb = Number(vp.value) || 0
            idx += 1
          }
          if (vx !== undefined && vy !== undefined && Number.isFinite(vx) && Number.isFinite(vy)) {
            verts.push({ cadX: vx, cadY: vy, bulge: vb })
          }
        } else {
          idx += 1
        }
      }
      if (verts.length >= 2) {
        const segs: DxfCenterlineSegment[] = []
        const edgeCount = closed ? verts.length : verts.length - 1
        for (let vi = 0; vi < edgeCount; vi += 1) {
          const a = verts[vi]!
          const b = verts[(vi + 1) % verts.length]!
          segs.push(expandBulgeSegment(a, b, a.bulge, layer, axisOrder))
        }
        if (closed || isSectionLayer(layer)) {
          crossSections.push({
            id: `${layer}:sec:${crossSections.length + 1}`,
            layer,
            closed,
            vertices: verts.map((v) => ({ ...cadToSurveyXY(v.cadX, v.cadY, axisOrder), bulge: v.bulge })),
            segments: segs
          })
        } else {
          centerlineSegments.push(...segs)
        }
      }
    }
  }

  // Snap nearest TEXT/MTEXT labels to POINT/INSERT control points
  const allX = rawPoints.map((p) => p.cadX)
  const allY = rawPoints.map((p) => p.cadY)
  const span =
    rawPoints.length >= 2
      ? Math.hypot(Math.max(...allX) - Math.min(...allX), Math.max(...allY) - Math.min(...allY))
      : 100
  const snapRadius = options?.labelSnapRadiusM ?? Math.max(5, span * 0.05)

  const usedTextIdx = new Set<number>()
  const controlPoints: DxfControlPoint[] = rawPoints.map((pt, pIdx) => {
    let bestTxtIdx = -1
    let bestDist = snapRadius
    for (let ti = 0; ti < rawTexts.length; ti += 1) {
      if (usedTextIdx.has(ti)) continue
      const t = rawTexts[ti]!
      const d = Math.hypot(t.cadX - pt.cadX, t.cadY - pt.cadY)
      if (d <= bestDist) {
        bestDist = d
        bestTxtIdx = ti
      }
    }
    let id = `DXF_PT_${pIdx + 1}`
    if (bestTxtIdx >= 0) {
      usedTextIdx.add(bestTxtIdx)
      // Extract clean leading point token if text is like "CP01 H=45.20" or "CP01 (±1.2mm)"
      const tok = rawTexts[bestTxtIdx]!.text.split(/\s+/)[0]
      if (tok) id = tok
    }
    const xy = cadToSurveyXY(pt.cadX, pt.cadY, axisOrder)
    return {
      id,
      x: xy.x,
      y: xy.y,
      ...(pt.z !== undefined ? { height: pt.z } : {}),
      layer: pt.layer,
      sourceEntity: pt.sourceEntity,
      ...(pt.blockName ? { blockName: pt.blockName } : {})
    }
  })

  const planeKnownPoints: PlaneKnownPoint[] = controlPoints.map((cp) => ({
    id: cp.id,
    x: cp.x,
    y: cp.y,
    ...(cp.height !== undefined ? { height: cp.height } : {})
  }))
  const heightBenchmarks: HeightKnownBenchmark[] = controlPoints
    .filter((cp) => cp.height !== undefined)
    .map((cp) => ({ id: cp.id, height: cp.height! }))

  const engineering: ParsedDxfEngineering = {
    fileName,
    axisOrder,
    layers: [...layersSet],
    controlPoints,
    centerlineSegments,
    crossSections,
    textAnnotations: rawTexts.map((t) => ({
      text: t.text,
      ...cadToSurveyXY(t.cadX, t.cadY, axisOrder),
      layer: t.layer
    }))
  }

  return { engineering, planeKnownPoints, heightBenchmarks }
}

// ======================= Master Multi-File / Folder Bundle Ingester =======================

export async function ingestUniversalSurveyFiles(params: Readonly<{
  files: ReadonlyArray<{ fileName: string; bytes: Buffer | Uint8Array }>
  planePreset?: PlaneGradePresetId
  heightPreset?: HeightGradePresetId
}>): Promise<UniversalSurveyBundle> {
  const planePreset = params.planePreset ?? 'cpiii-1sec'
  const heightPreset = params.heightPreset ?? 'leveling-grade-2'
  const cpiiiPreset: CpiiiTolerancePresetId =
    planePreset === 'cpiii-05sec' ? 'cpiii-05sec' : planePreset === 'metro-precision' ? 'metro-precision' : 'cpiii-1sec'

  const bundle: UniversalSurveyBundle = {
    detectedFormats: [],
    planeKnownPoints: [],
    heightBenchmarks: [],
    seedCoordinates: new Map(),
    planeObservations: [],
    heightObservations: [],
    tpsStationChecks: [],
    levelingFileChecks: [],
    warnings: []
  }

  const addFormat = (fmt: string): void => {
    if (!bundle.detectedFormats.includes(fmt)) bundle.detectedFormats.push(fmt)
  }
  const mergePlaneKnown = (pts: ReadonlyArray<PlaneKnownPoint>): void => {
    for (const p of pts) {
      if (!bundle.planeKnownPoints.some((k) => k.id === p.id)) {
        bundle.planeKnownPoints.push(p)
      }
      if (p.height !== undefined && !bundle.heightBenchmarks.some((b) => b.id === p.id)) {
        bundle.heightBenchmarks.push({ id: p.id, height: p.height })
      }
    }
  }
  const mergeBenchmarks = (bms: ReadonlyArray<HeightKnownBenchmark>): void => {
    for (const bm of bms) {
      if (!bundle.heightBenchmarks.some((b) => b.id === bm.id)) {
        bundle.heightBenchmarks.push(bm)
      }
    }
  }

  for (const file of params.files) {
    const ext = file.fileName.split('.').pop()?.toLowerCase() ?? ''

    // 1. Excel .xlsx workbook
    if (ext === 'xlsx') {
      const sheets = await extractXlsxSheetsRows(file.bytes)
      for (const sh of sheets) {
        parseTabularSheetIntoBundle(`${file.fileName}#${sh.sheetName}`, sh.rows, bundle)
      }
      addFormat('Excel 工程测量手簿 (.xlsx)')
      continue
    }

    const text = decodeChineseSurveyText(file.bytes)

    // 2. Multi-round TPS .suc -> Simultaneous Plane + Trigonometric Height!
    if (ext === 'suc' || isCpiiiMultiRoundSuc(text)) {
      if (isCpiiiMultiRoundSuc(text)) {
        const stCheck = parseCpiiiSucStation(file.fileName, text, cpiiiPreset)
        bundle.tpsStationChecks.push(stCheck)
        for (const t of stCheck.targets) {
          bundle.planeObservations.push({
            id: `${file.fileName}:L:${t.targetId}`,
            type: 'direction',
            station: stCheck.stationId,
            target: t.targetId,
            value: t.meanDirectionRad,
            sourceFile: file.fileName
          })
          if (t.meanHorizontalDistanceM > 0) {
            bundle.planeObservations.push({
              id: `${file.fileName}:S:${t.targetId}`,
              type: 'distance',
              station: stCheck.stationId,
              target: t.targetId,
              value: t.meanHorizontalDistanceM,
              sourceFile: file.fileName
            })
            // Simultaneous Trigonometric Height Difference (including Earth curvature & refraction!)
            const curvatureRefractionM =
              ((1 - 0.14) / (2 * 6_371_000)) * t.meanHorizontalDistanceM * t.meanHorizontalDistanceM
            bundle.heightObservations.push({
              id: `${file.fileName}:H:${t.targetId}`,
              from: stCheck.stationId,
              to: t.targetId,
              deltaHeightM: t.meanHeightDiffM + curvatureRefractionM,
              routeLengthKm: Math.max(0.005, t.meanHorizontalDistanceM / 1_000),
              stationCount: 1,
              mode: 'trigonometric',
              sourceFile: file.fileName
            })
          }
        }
        addFormat('全站仪多测回手簿 (.suc)')
        continue
      }
    }

    // 3. Trimble JobXML (.jxl)
    if (ext === 'jxl' || isTrimbleJobXmlText(text)) {
      const parsed = parseUniversalTrimbleJxl(file.fileName, text, planePreset)
      mergePlaneKnown(parsed.planeKnownPoints)
      mergeBenchmarks(parsed.heightBenchmarks)
      bundle.planeObservations.push(...parsed.planeObservations)
      bundle.heightObservations.push(...parsed.heightObservations)
      if (parsed.tpsStationChecks.length) bundle.tpsStationChecks.push(...parsed.tpsStationChecks)
      addFormat('Trimble JobXML 全站仪手簿 (.jxl)')
      continue
    }

    // 4. Leica HeXML / DBX XML (.xml)
    if ((ext === 'xml' && isLeicaHexmlText(text)) || isLeicaHexmlText(text)) {
      const parsed = parseUniversalLeicaHexml(file.fileName, text, planePreset)
      mergePlaneKnown(parsed.planeKnownPoints)
      mergeBenchmarks(parsed.heightBenchmarks)
      bundle.planeObservations.push(...parsed.planeObservations)
      bundle.heightObservations.push(...parsed.heightObservations)
      if (parsed.tpsStationChecks.length) bundle.tpsStationChecks.push(...parsed.tpsStationChecks)
      addFormat('Leica HeXML / DBX 全站仪手簿 (.xml)')
      continue
    }

    // 5. AutoCAD DXF Engineering Import (.dxf)
    if (ext === 'dxf' || isDxfText(text)) {
      const parsed = parseUniversalDxf(file.fileName, text)
      mergePlaneKnown(parsed.planeKnownPoints)
      mergeBenchmarks(parsed.heightBenchmarks)
      if (!bundle.dxfEngineering) bundle.dxfEngineering = []
      bundle.dxfEngineering.push(parsed.engineering)
      addFormat('AutoCAD DXF 工程图纸 (.dxf)')
      continue
    }

    // 6. Trimble DiNi03 (.dat / .m5)
    if (ext === 'm5' || isTrimbleDiniText(text)) {
      const parsed = parseUniversalTrimbleDini(file.fileName, text, heightPreset)
      mergeBenchmarks(parsed.benchmarks)
      bundle.heightObservations.push(...parsed.observations)
      bundle.levelingFileChecks.push(parsed.qc)
      addFormat('Trimble DiNi03 电子水准手簿 (.dat/.m5)')
      continue
    }

    // 7. Leica GSI-8 / GSI-16 (.gsi)
    if (ext === 'gsi' || isLeicaGsiText(text)) {
      const parsed = parseUniversalLeicaGsi(file.fileName, text, planePreset, heightPreset)
      mergePlaneKnown(parsed.planeKnownPoints)
      mergeBenchmarks(parsed.heightBenchmarks)
      bundle.planeObservations.push(...parsed.planeObservations)
      bundle.heightObservations.push(...parsed.heightObservations)
      if (parsed.tpsStationChecks.length) bundle.tpsStationChecks.push(...parsed.tpsStationChecks)
      if (parsed.levelingQc) bundle.levelingFileChecks.push(parsed.levelingQc)
      addFormat(parsed.kind === 'leveling' ? 'Leica DNA03/LS15 数字水准 (.gsi)' : 'Leica 全站仪手簿 (.gsi)')
      continue
    }

    // 8. Sokkia .sdr / Carlson .rw5 / .raw
    if (ext === 'sdr' || ext === 'sdr33' || ext === 'sdr20' || ext === 'rw5' || ext === 'raw') {
      const parsed = parseUniversalSdrOrRw5(file.fileName, text)
      mergePlaneKnown(parsed.planeKnownPoints)
      mergeBenchmarks(parsed.heightBenchmarks)
      bundle.planeObservations.push(...parsed.planeObservations)
      bundle.heightObservations.push(...parsed.heightObservations)
      addFormat(ext.startsWith('sdr') ? 'Sokkia/Topcon 全站仪手簿 (.sdr)' : 'Carlson/TDS 外业手簿 (.rw5/.raw)')
      continue
    }

    // 9. Sokkia / Topcon / South (南方) Digital Level Field Books
    if (isSokkiaTopconSouthLevelText(text)) {
      const parsed = parseUniversalSokkiaTopconSouthLevel(file.fileName, text, heightPreset)
      if (parsed.observations.length > 0 || parsed.qc.stationCount > 0) {
        mergeBenchmarks(parsed.benchmarks)
        bundle.heightObservations.push(...parsed.observations)
        bundle.levelingFileChecks.push(parsed.qc)
        addFormat(parsed.qc.instrumentType)
        continue
      }
    }

    // 6. COSA .in2 Plane Control
    if (ext === 'in2' || isLikelyCosaIn2Text(text)) {
      const parsed = parseUniversalCosaIn2(file.fileName, text)
      mergePlaneKnown(parsed.knownPoints)
      bundle.planeObservations.push(...parsed.observations)
      if (parsed.priors) bundle.headerPriors = parsed.priors
      addFormat('科傻平面控制网 (.in2)')
      continue
    }

    // 7. COSA .in1 Leveling Control
    if (ext === 'in1' || (ext !== 'dat' && ext !== 'xyo' && isLikelyCosaIn1Text(text))) {
      const parsed = parseUniversalCosaIn1(file.fileName, text)
      if (parsed.observations.length > 0) {
        mergeBenchmarks(parsed.benchmarks)
        bundle.heightObservations.push(...parsed.observations)
        addFormat('科傻高程/水准控制网 (.in1)')
        continue
      }
    }

    // 8. Companion approximate coordinates (.xyo)
    if (ext === 'xyo') {
      const parsed = parseUniversalKnownPointsText(text)
      for (const kp of parsed.planeKnownPoints) {
        bundle.seedCoordinates.set(kp.id, { x: kp.x, y: kp.y })
      }
      addFormat('科傻概算近似坐标 (.xyo)')
      continue
    }

    // 9. CSV / TSV fieldbook vs Known Points / South CASS .dat
    if (ext === 'csv' || ext === 'tsv') {
      const rows = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => (ext === 'tsv' ? l.split('\t') : l.split(/[,，]/)).map((c) => c.trim()))
      const beforePlane = bundle.planeObservations.length
      const beforeHeight = bundle.heightObservations.length
      parseTabularSheetIntoBundle(file.fileName, rows, bundle)
      if (bundle.planeObservations.length > beforePlane || bundle.heightObservations.length > beforeHeight) {
        addFormat('表格测量手簿 (.csv)')
        continue
      }
    }

    // 10. South CASS .dat / .txt / .csv / .xyh Known Control Points & Benchmarks
    const kpParsed = parseUniversalKnownPointsText(text)
    if (kpParsed.planeKnownPoints.length > 0 || kpParsed.heightBenchmarks.length > 0) {
      mergePlaneKnown(kpParsed.planeKnownPoints)
      mergeBenchmarks(kpParsed.heightBenchmarks)
      addFormat(ext === 'dat' ? '南方 CASS / 控制点坐标表 (.dat)' : '已知控制点坐标/高程表')
    }
  }

  // Sort multi-round TPS station checks chronologically
  bundle.tpsStationChecks.sort((a, b) => {
    if (a.startedAt && b.startedAt && a.startedAt !== b.startedAt) {
      return a.startedAt.localeCompare(b.startedAt)
    }
    return a.fileName.localeCompare(b.fileName, undefined, { numeric: true })
  })

  // Auto-merge split observation groups that share the same stationId (TB 10601 / FSDI-GDPAS multi-group zero-direction reduction)
  const checksByStation = new Map<string, CpiiiStationCheckResult[]>()
  for (const st of bundle.tpsStationChecks) {
    const list = checksByStation.get(st.stationId) ?? []
    list.push(st)
    checksByStation.set(st.stationId, list)
  }
  for (const [stationId, groups] of checksByStation) {
    if (groups.length < 2) continue
    const groupFileNames = new Set(groups.map((g) => g.fileName))
    let accObs = bundle.planeObservations.filter(
      (o) => o.station === stationId && o.sourceFile === groups[0]!.fileName
    )
    let accZero = groups[0]!.zeroTargetId
    for (let gi = 1; gi < groups.length; gi += 1) {
      const nextGroup = groups[gi]!
      const nextObs = bundle.planeObservations.filter(
        (o) => o.station === stationId && o.sourceFile === nextGroup.fileName
      )
      const merged = mergeSplitGroupStationDirections(
        { groupId: groups[0]!.fileName, stationId, zeroTargetId: accZero, observations: accObs },
        { groupId: nextGroup.fileName, stationId, zeroTargetId: nextGroup.zeroTargetId, observations: nextObs }
      )
      accObs = merged.mergedObservations
      accZero = merged.zeroTargetId
    }
    bundle.planeObservations = [
      ...bundle.planeObservations.filter(
        (o) => !(o.station === stationId && o.sourceFile && groupFileNames.has(o.sourceFile))
      ),
      ...accObs
    ]
  }

  return bundle
}
