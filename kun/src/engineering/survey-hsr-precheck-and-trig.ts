/**
 * Railway Design Institute Pre-Adjustment Geometric Checks, Meteorological Reduction,
 * Split-Group Station Merging, and Bridge Trigonometric Elevation Transfer Kernel
 *
 * Benchmark reference:
 * - First Survey & Design Institute `FSDI-GDPAS` 7-module architecture
 * - Third Survey & Design Institute `TSDI_HRSADJ`
 * - TB 10601 《高速铁路工程测量规范》
 */

import { parseHsrPointCode } from './survey-hsr-network-rules.js'
import type {
  HeightObservationInput,
  PlaneObservationInput
} from './survey-geodetic-engine.js'
import { PLANE_GRADE_STANDARDS, type PlaneGradePresetId } from './survey-grade-standards.js'

const TWO_PI = 2 * Math.PI
const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const EARTH_RADIUS_M = 6_371_000

function wrapSignedRad(rad: number): number {
  let w = (rad + Math.PI) % TWO_PI
  if (w < 0) w += TWO_PI
  return w - Math.PI
}

function wrapPositiveRad(rad: number): number {
  const m = rad % TWO_PI
  return m < 0 ? m + TWO_PI : m
}

// ======================= 1. Atmospheric Temperature & Pressure PPM Reduction =======================

export type InstrumentMeteoStandard = 'leica-12c-1013' | 'trimble-20c-1013'

export type StationMeteorologyInput = Readonly<{
  stationId: string
  temperatureC: number
  pressureHpa: number
  humidityPct?: number
  standard?: InstrumentMeteoStandard
  prismConstantOffsetMm?: number
}>

export type StationMeteorologyAuditRow = Readonly<{
  stationId: string
  temperatureC: number
  pressureHpa: number
  humidityPct: number
  standard: InstrumentMeteoStandard
  ppmCorrection: number
  prismConstantOffsetMm: number
  affectedDistanceCount: number
  maxDistanceCorrectionMm: number
}>

/**
 * Compute EDM first-velocity atmospheric ppm correction (Barrel-Sears / IUGG formula):
 * - Leica reference (T0 = 12°C, P0 = 1013.25 hPa, RH = 60%): ΔD_ppm = 286.34 - (0.29525 * P)/(1 + 0.003661 * T) + (4.126e-4 * RH * E_sat)/(1 + 0.003661 * T)
 * - Trimble/Topcon reference (T0 = 20°C, P0 = 1013.25 hPa, RH = 60%): ΔD_ppm = 278.96 - ...
 */
export function computeAtmosphericPpm(params: Readonly<{
  temperatureC: number
  pressureHpa: number
  humidityPct?: number
  standard?: InstrumentMeteoStandard
}>): number {
  const T = params.temperatureC
  const P = params.pressureHpa
  const rh = Math.max(0, Math.min(100, params.humidityPct ?? 60))
  const std = params.standard ?? 'leica-12c-1013'
  const J = std === 'trimble-20c-1013' ? 278.96 : 286.34
  const alphaT = 1 + 0.0036609 * T
  // Magnus saturation vapor pressure (hPa)
  const eSat = 6.1078 * Math.pow(10, (7.5 * T) / (237.3 + T))
  const vaporTerm = (0.04126 * (rh / 100) * eSat) / alphaT
  const dryTerm = (0.29525 * P) / alphaT
  return J - dryTerm + vaporTerm
}

export function applyMeteorologicalCorrectionsToPlaneObservations(params: Readonly<{
  observations: ReadonlyArray<PlaneObservationInput>
  stationMeteo: ReadonlyArray<StationMeteorologyInput>
}>): Readonly<{
  correctedObservations: PlaneObservationInput[]
  auditRows: StationMeteorologyAuditRow[]
}> {
  const meteoByStation = new Map(params.stationMeteo.map((m) => [m.stationId, m]))
  const stats = new Map<string, { count: number; maxAbsMm: number; ppm: number }>()

  const correctedObservations = params.observations.map((obs) => {
    if (obs.type !== 'distance') return obs
    const meteo = meteoByStation.get(obs.station)
    if (!meteo) return obs
    const ppm = computeAtmosphericPpm(meteo)
    const prismM = (meteo.prismConstantOffsetMm ?? 0) / 1_000
    const deltaM = obs.value * (ppm * 1e-6) + prismM
    const cur = stats.get(obs.station) ?? { count: 0, maxAbsMm: 0, ppm }
    cur.count += 1
    cur.maxAbsMm = Math.max(cur.maxAbsMm, Math.abs(deltaM * 1_000))
    stats.set(obs.station, cur)
    return {
      ...obs,
      value: obs.value + deltaM
    }
  })

  const auditRows: StationMeteorologyAuditRow[] = params.stationMeteo.map((m) => {
    const ppm = computeAtmosphericPpm(m)
    const st = stats.get(m.stationId)
    return {
      stationId: m.stationId,
      temperatureC: m.temperatureC,
      pressureHpa: m.pressureHpa,
      humidityPct: m.humidityPct ?? 60,
      standard: m.standard ?? 'leica-12c-1013',
      ppmCorrection: ppm,
      prismConstantOffsetMm: m.prismConstantOffsetMm ?? 0,
      affectedDistanceCount: st?.count ?? 0,
      maxDistanceCorrectionMm: st?.maxAbsMm ?? 0
    }
  })

  return { correctedObservations, auditRows }
}

// ======================= 2. Split-Group Direction Set Co-Zero Merging =======================

export type SplitStationGroupInput = Readonly<{
  groupId: string
  stationId: string
  zeroTargetId: string
  observations: ReadonlyArray<PlaneObservationInput>
}>

export type SplitStationMergeResult = Readonly<{
  stationId: string
  zeroTargetId: string
  commonTargetIds: string[]
  rotationOffsetArcSec: number
  maxCommonDirectionDiffArcSec: number
  maxCommonDistanceDiffMm: number
  passed: boolean
  mergedObservations: PlaneObservationInput[]
}>

/**
 * Merge two split observation groups at the same station that share the same zero-reference direction
 * and at least 1 common tie direction (TB 10601 requirement when observed directions exceed group limit).
 */
export function mergeSplitGroupStationDirections(
  groupA: SplitStationGroupInput,
  groupB: SplitStationGroupInput,
  maxCommonDirDiffLimitArcSec = 4.0,
  maxCommonDistDiffLimitMm = 1.5
): SplitStationMergeResult {
  const dirA = new Map<string, PlaneObservationInput>()
  const distA = new Map<string, PlaneObservationInput>()
  for (const o of groupA.observations) {
    if (o.type === 'direction') dirA.set(o.target, o)
    else if (o.type === 'distance') distA.set(o.target, o)
  }

  const dirB = new Map<string, PlaneObservationInput>()
  const distB = new Map<string, PlaneObservationInput>()
  for (const o of groupB.observations) {
    if (o.type === 'direction') dirB.set(o.target, o)
    else if (o.type === 'distance') distB.set(o.target, o)
  }

  const commonTargets = [...dirA.keys()].filter((t) => dirB.has(t))
  // Orientation alignment delta: L_A - L_B on common targets (anchored primarily on shared zeroTargetId if present)
  let deltaRad = 0
  if (commonTargets.length > 0) {
    let sinSum = 0
    let cosSum = 0
    for (const t of commonTargets) {
      const diff = wrapSignedRad(dirA.get(t)!.value - dirB.get(t)!.value)
      sinSum += Math.sin(diff)
      cosSum += Math.cos(diff)
    }
    deltaRad = Math.atan2(sinSum, cosSum)
  }

  let maxCommonDirectionDiffArcSec = 0
  for (const t of commonTargets) {
    const aVal = dirA.get(t)!.value
    const bAligned = wrapPositiveRad(dirB.get(t)!.value + deltaRad)
    const diffArcSec = Math.abs(wrapSignedRad(aVal - bAligned)) * RAD_TO_ARCSEC
    if (diffArcSec > maxCommonDirectionDiffArcSec) {
      maxCommonDirectionDiffArcSec = diffArcSec
    }
  }

  let maxCommonDistanceDiffMm = 0
  for (const [t, dObsA] of distA) {
    const dObsB = distB.get(t)
    if (!dObsB) continue
    const diffMm = Math.abs(dObsA.value - dObsB.value) * 1_000
    if (diffMm > maxCommonDistanceDiffMm) maxCommonDistanceDiffMm = diffMm
  }

  const allTargets = new Set<string>([...dirA.keys(), ...dirB.keys(), ...distA.keys(), ...distB.keys()])
  // Zero shift so zeroTargetId remains strictly 0.000000 rad
  let zeroBaseRad = 0
  if (dirA.has(groupA.zeroTargetId)) {
    zeroBaseRad = dirA.get(groupA.zeroTargetId)!.value
  }

  const mergedObservations: PlaneObservationInput[] = []
  for (const t of allTargets) {
    const oa = dirA.get(t)
    const ob = dirB.get(t)
    if (oa && ob) {
      const bAligned = oa.value + wrapSignedRad(ob.value + deltaRad - oa.value)
      const meanDir = wrapPositiveRad(0.5 * (oa.value + bAligned) - zeroBaseRad)
      mergedObservations.push({
        ...oa,
        id: `${groupA.stationId}-dir-${t}`,
        station: groupA.stationId,
        value: t === groupA.zeroTargetId ? 0 : meanDir
      })
    } else if (oa) {
      mergedObservations.push({
        ...oa,
        id: `${groupA.stationId}-dir-${t}`,
        station: groupA.stationId,
        value: t === groupA.zeroTargetId ? 0 : wrapPositiveRad(oa.value - zeroBaseRad)
      })
    } else if (ob) {
      mergedObservations.push({
        ...ob,
        id: `${groupA.stationId}-dir-${t}`,
        station: groupA.stationId,
        value: wrapPositiveRad(ob.value + deltaRad - zeroBaseRad)
      })
    }

    const da = distA.get(t)
    const db = distB.get(t)
    if (da && db) {
      mergedObservations.push({
        ...da,
        id: `${groupA.stationId}-dist-${t}`,
        station: groupA.stationId,
        value: 0.5 * (da.value + db.value)
      })
    } else if (da || db) {
      const chosen = (da ?? db)!
      mergedObservations.push({
        ...chosen,
        id: `${groupA.stationId}-dist-${t}`,
        station: groupA.stationId
      })
    }
  }

  const passed =
    commonTargets.length >= 1 &&
    maxCommonDirectionDiffArcSec <= maxCommonDirDiffLimitArcSec &&
    maxCommonDistanceDiffMm <= maxCommonDistDiffLimitMm

  return {
    stationId: groupA.stationId,
    zeroTargetId: groupA.zeroTargetId,
    commonTargetIds: commonTargets,
    rotationOffsetArcSec: deltaRad * RAD_TO_ARCSEC,
    maxCommonDirectionDiffArcSec,
    maxCommonDistanceDiffMm,
    passed,
    mergedObservations
  }
}

// ======================= 3. Reciprocal Distance Discrepancy Check (对向观测边较差检核) =======================

export type ReciprocalDistanceRow = Readonly<{
  from: string
  to: string
  forwardDistanceM: number
  backwardDistanceM: number
  diffMm: number
  limitMm: number
  passed: boolean
}>

export type ReciprocalDistanceCheckSummary = Readonly<{
  pairCount: number
  exceededCount: number
  maxAbsDiffMm: number
  passed: boolean
  rows: ReciprocalDistanceRow[]
}>

export function checkReciprocalDistances(params: Readonly<{
  observations: ReadonlyArray<PlaneObservationInput>
  gradePreset?: PlaneGradePresetId
}>): ReciprocalDistanceCheckSummary {
  const std = PLANE_GRADE_STANDARDS[params.gradePreset ?? 'cpiii-1sec']
  const distMap = new Map<string, number[]>()
  for (const o of params.observations) {
    if (o.disabled || o.type !== 'distance') continue
    const key = `${o.station}:::${o.target}`
    const arr = distMap.get(key) ?? []
    arr.push(o.value)
    distMap.set(key, arr)
  }

  const seen = new Set<string>()
  const rows: ReciprocalDistanceRow[] = []
  for (const [key, fwdVals] of distMap) {
    const [from, to] = key.split(':::') as [string, string]
    const pairId = from < to ? `${from}::${to}` : `${to}::${from}`
    if (seen.has(pairId)) continue
    const bwdVals = distMap.get(`${to}:::${from}`)
    if (!bwdVals || bwdVals.length === 0) continue
    seen.add(pairId)

    const fwdMean = fwdVals.reduce((s, v) => s + v, 0) / fwdVals.length
    const bwdMean = bwdVals.reduce((s, v) => s + v, 0) / bwdVals.length
    const meanKm = (0.5 * (fwdMean + bwdMean)) / 1_000
    const mD = Math.hypot(std.distanceFixedMm, std.distancePpm * meanKm)
    const limitMm = 2 * mD
    const diffMm = (fwdMean - bwdMean) * 1_000
    rows.push({
      from,
      to,
      forwardDistanceM: fwdMean,
      backwardDistanceM: bwdMean,
      diffMm,
      limitMm,
      passed: Math.abs(diffMm) <= limitMm
    })
  }

  const exceededCount = rows.filter((r) => !r.passed).length
  const maxAbsDiffMm = rows.length > 0 ? Math.max(...rows.map((r) => Math.abs(r.diffMm))) : 0

  return {
    pairCount: rows.length,
    exceededCount,
    maxAbsDiffMm,
    passed: exceededCount === 0,
    rows
  }
}

// ======================= 4. CPIII Third-Side Cosine Law Check (CPIII网第三边余弦较差检核) =======================

export type CpiiiThirdSideStationSample = Readonly<{
  stationId: string
  angleDeg: number
  distAM: number
  distBM: number
  impliedChordM: number
  deviationFromMedianMm: number
}>

export type CpiiiThirdSideCheckRow = Readonly<{
  pointA: string
  pointB: string
  stationCount: number
  meanChordM: number
  spreadMm: number
  limitMm: number
  passed: boolean
  suspectStationId?: string
  samples: CpiiiThirdSideStationSample[]
}>

export type CpiiiThirdSideCheckSummary = Readonly<{
  evaluatedPairCount: number
  exceededPairCount: number
  maxSpreadMm: number
  limitMm: number
  passed: boolean
  suspectBlunders: Array<{
    stationId: string
    suspectTargetId?: string
    failedPairCount: number
    maxDeviationMm: number
    diagnosisZh: string
  }>
  rows: CpiiiThirdSideCheckRow[]
}>

/**
 * FSDI-GDPAS / TSDI_HRSADJ signature pre-adjustment blunder check:
 * For every station observing both directions & distances to a pair of CPIII/control points (A, B)
 * with chord length 2.5 m <= d_AB <= 95 m, compute the implied third side via the Law of Cosines:
 *   d_AB^(k) = sqrt(S_kA^2 + S_kB^2 - 2 * S_kA * S_kB * cos(L_B^(k) - L_A^(k)))
 * Across consecutive free stations co-observing (A, B), verify max(d_AB) - min(d_AB) <= limitMm (2.0 mm).
 */
export function checkCpiiiThirdSideCosineDiscrepancy(params: Readonly<{
  observations: ReadonlyArray<PlaneObservationInput>
  limitMm?: number
  maxChordLengthM?: number
}>): CpiiiThirdSideCheckSummary {
  const limitMm = params.limitMm ?? 2.0
  const maxChordM = params.maxChordLengthM ?? 92.0
  const active = params.observations.filter((o) => !o.disabled)
  const stationIds = new Set(active.map((o) => o.station))

  // Group direction & distance by (station -> target)
  const byStation = new Map<string, Map<string, { dirRad?: number; distM?: number }>>()
  for (const o of active) {
    // Skip station-to-station sightings if any; CPIII third-side is between prism targets
    if (stationIds.has(o.target)) continue
    let tMap = byStation.get(o.station)
    if (!tMap) {
      tMap = new Map()
      byStation.set(o.station, tMap)
    }
    const entry = tMap.get(o.target) ?? {}
    if (o.type === 'direction') entry.dirRad = o.value
    else if (o.type === 'distance') entry.distM = o.value
    tMap.set(o.target, entry)
  }

  const pairSamples = new Map<
    string,
    Array<{ stationId: string; angleDeg: number; distAM: number; distBM: number; impliedChordM: number }>
  >()

  for (const [stationId, tMap] of byStation) {
    const completeTargets = [...tMap.entries()]
      .filter(([, v]) => v.dirRad !== undefined && v.distM !== undefined && v.distM > 0.5)
      .map(([id, v]) => ({ id, dirRad: v.dirRad!, distM: v.distM! }))
      .sort((a, b) => a.id.localeCompare(b.id))

    for (let i = 0; i < completeTargets.length; i += 1) {
      for (let j = i + 1; j < completeTargets.length; j += 1) {
        const A = completeTargets[i]!
        const B = completeTargets[j]!
        const angleRad = Math.abs(wrapSignedRad(B.dirRad - A.dirRad))
        const d2 =
          A.distM * A.distM + B.distM * B.distM - 2 * A.distM * B.distM * Math.cos(angleRad)
        const chordM = Math.sqrt(Math.max(0, d2))
        if (chordM < 2.2 || chordM > maxChordM) continue

        const key = `${A.id}:::${B.id}`
        const list = pairSamples.get(key) ?? []
        list.push({
          stationId,
          angleDeg: (angleRad * 180) / Math.PI,
          distAM: A.distM,
          distBM: B.distM,
          impliedChordM: chordM
        })
        pairSamples.set(key, list)
      }
    }
  }

  const rows: CpiiiThirdSideCheckRow[] = []
  const stationFailureTracker = new Map<
    string,
    { failedPairs: Array<[string, string]>; maxDevMm: number }
  >()

  for (const [key, list] of pairSamples) {
    if (list.length < 2) continue
    const [pointA, pointB] = key.split(':::') as [string, string]
    const chords = list.map((s) => s.impliedChordM).sort((a, b) => a - b)
    const minC = chords[0]!
    const maxC = chords[chords.length - 1]!
    const spreadMm = (maxC - minC) * 1_000
    const meanChordM = chords.reduce((s, v) => s + v, 0) / chords.length
    const mid = Math.floor(chords.length / 2)
    const medianC =
      chords.length % 2 === 1 ? chords[mid]! : 0.5 * (chords[mid - 1]! + chords[mid]!)

    const samples: CpiiiThirdSideStationSample[] = list.map((s) => ({
      ...s,
      deviationFromMedianMm: (s.impliedChordM - medianC) * 1_000
    }))

    const passed = spreadMm <= limitMm
    let suspectStationId: string | undefined
    if (!passed && samples.length >= 3) {
      const worst = samples.reduce((w, cur) =>
        Math.abs(cur.deviationFromMedianMm) > Math.abs(w.deviationFromMedianMm) ? cur : w
      )
      suspectStationId = worst.stationId
      const tracker = stationFailureTracker.get(worst.stationId) ?? {
        failedPairs: [],
        maxDevMm: 0
      }
      tracker.failedPairs.push([pointA, pointB])
      tracker.maxDevMm = Math.max(tracker.maxDevMm, Math.abs(worst.deviationFromMedianMm))
      stationFailureTracker.set(worst.stationId, tracker)
    }

    rows.push({
      pointA,
      pointB,
      stationCount: samples.length,
      meanChordM,
      spreadMm,
      limitMm,
      passed,
      ...(suspectStationId ? { suspectStationId } : {}),
      samples
    })
  }

  rows.sort((a, b) => b.spreadMm - a.spreadMm)

  const suspectBlunders = [...stationFailureTracker.entries()]
    .map(([stationId, info]) => {
      // Find whether one target appears in almost all failed pairs at this station
      const targetCounts = new Map<string, number>()
      for (const [pa, pb] of info.failedPairs) {
        targetCounts.set(pa, (targetCounts.get(pa) ?? 0) + 1)
        targetCounts.set(pb, (targetCounts.get(pb) ?? 0) + 1)
      }
      let suspectTargetId: string | undefined
      let bestCnt = 0
      for (const [tid, cnt] of targetCounts) {
        if (cnt > bestCnt) {
          bestCnt = cnt
          suspectTargetId = tid
        }
      }
      const clearSingleTarget = bestCnt >= 2 && bestCnt === info.failedPairs.length
      return {
        stationId,
        ...(clearSingleTarget && suspectTargetId ? { suspectTargetId } : {}),
        failedPairCount: info.failedPairs.length,
        maxDeviationMm: info.maxDevMm,
        diagnosisZh:
          clearSingleTarget && suspectTargetId
            ? `测站 ${stationId} 观测目标 ${suspectTargetId} 在 ${info.failedPairs.length} 组第三边余弦检核中同时超限（偏离中位数最大 ${info.maxDevMm.toFixed(2)} mm），极可能为该站目标棱镜未插到位、棱镜常数设错或照准偏差。`
            : `测站 ${stationId} 涉及 ${info.failedPairs.length} 组第三边较差超限（最大偏离 ${info.maxDevMm.toFixed(2)} mm），请复核该站观测记录。`
      }
    })
    .sort((a, b) => b.maxDeviationMm - a.maxDeviationMm)

  const exceededPairCount = rows.filter((r) => !r.passed).length
  const maxSpreadMm = rows.length > 0 ? Math.max(...rows.map((r) => r.spreadMm)) : 0

  return {
    evaluatedPairCount: rows.length,
    exceededPairCount,
    maxSpreadMm,
    limitMm,
    passed: exceededPairCount === 0,
    suspectBlunders,
    rows
  }
}

// ======================= 5. Bridge Elevation Transfer — Mid-Station Trig Leveling =======================

export type BridgeTrigRoundInput = Readonly<{
  roundNo: number
  /** Backsight (pier base benchmark A) slope distance (m) & zenith angle (deg, decimal degrees or rad if specified). */
  backsightSlopeDistM: number
  backsightZenithDeg: number
  backsightPrismHeightM: number
  /** Foresight (bridge deck point B) slope distance (m) & zenith angle (deg). */
  foresightSlopeDistM: number
  foresightZenithDeg: number
  foresightPrismHeightM: number
}>

export type BridgeTrigTransferResult = Readonly<{
  fromId: string
  toId: string
  refractionK: number
  roundCount: number
  meanDeltaHeightM: number
  interRoundSpreadMm: number
  interRoundLimitMm: number
  meanSightImbalanceM: number
  equivalentRouteKm: number
  reverseDeltaHeightM?: number
  roundTripClosureMm?: number
  roundTripLimitMm?: number
  passed: boolean
  roundDetails: Array<{
    roundNo: number
    backsightHorizM: number
    foresightHorizM: number
    sightImbalanceM: number
    earthCurvRefractionDiffMm: number
    deltaHeightM: number
    residualFromMeanMm: number
  }>
  heightObservation: HeightObservationInput
}>

/**
 * Mid-station photoelectric trigonometric elevation transfer for bridge piers (二等水准高程上桥测量):
 * Eliminates instrument height and minimizes atmospheric refraction error when S_A ≈ S_B.
 */
export function solveBridgeTrigElevationTransfer(params: Readonly<{
  fromId: string
  toId: string
  rounds: ReadonlyArray<BridgeTrigRoundInput>
  reverseDeltaHeightM?: number
  refractionK?: number
  interRoundLimitMm?: number
}>): BridgeTrigTransferResult {
  const k = params.refractionK ?? 0.13
  const interRoundLimitMm = params.interRoundLimitMm ?? 2.0

  const rawDetails = params.rounds.map((r) => {
    const zA = (r.backsightZenithDeg * Math.PI) / 180
    const zB = (r.foresightZenithDeg * Math.PI) / 180
    const dA = r.backsightSlopeDistM * Math.sin(zA)
    const dB = r.foresightSlopeDistM * Math.sin(zB)
    const crA = ((1 - k) / (2 * EARTH_RADIUS_M)) * dA * dA
    const crB = ((1 - k) / (2 * EARTH_RADIUS_M)) * dB * dB
    const compA = r.backsightSlopeDistM * Math.cos(zA) + crA - r.backsightPrismHeightM
    const compB = r.foresightSlopeDistM * Math.cos(zB) + crB - r.foresightPrismHeightM
    const dh = compB - compA
    return {
      roundNo: r.roundNo,
      backsightHorizM: dA,
      foresightHorizM: dB,
      sightImbalanceM: dB - dA,
      earthCurvRefractionDiffMm: (crB - crA) * 1_000,
      deltaHeightM: dh
    }
  })

  const dhs = rawDetails.map((d) => d.deltaHeightM)
  const forwardMeanDh = dhs.length > 0 ? dhs.reduce((s, v) => s + v, 0) / dhs.length : 0
  const interRoundSpreadMm =
    dhs.length >= 2 ? (Math.max(...dhs) - Math.min(...dhs)) * 1_000 : 0
  const meanSightImbalanceM =
    rawDetails.length > 0
      ? rawDetails.reduce((s, d) => s + Math.abs(d.sightImbalanceM), 0) / rawDetails.length
      : 0
  const meanRouteKm =
    rawDetails.length > 0
      ? Math.max(
          0.05,
          rawDetails.reduce((s, d) => s + (d.backsightHorizM + d.foresightHorizM) / 1_000, 0) /
            rawDetails.length
        )
      : 0.1

  let finalDhM = forwardMeanDh
  let roundTripClosureMm: number | undefined
  let roundTripLimitMm: number | undefined
  let roundTripOk = true

  if (params.reverseDeltaHeightM !== undefined) {
    roundTripClosureMm = (forwardMeanDh + params.reverseDeltaHeightM) * 1_000
    // Grade-2 bridge elevation transfer limit: ±4 * sqrt(K) mm (minimum 2.0 mm for very short vertical pier spans)
    roundTripLimitMm = Math.max(2.0, 4.0 * Math.sqrt(meanRouteKm))
    roundTripOk = Math.abs(roundTripClosureMm) <= roundTripLimitMm
    finalDhM = 0.5 * (forwardMeanDh - params.reverseDeltaHeightM)
  }

  const roundDetails = rawDetails.map((d) => ({
    ...d,
    residualFromMeanMm: (d.deltaHeightM - forwardMeanDh) * 1_000
  }))

  const passed = dhs.length >= 1 && interRoundSpreadMm <= interRoundLimitMm && roundTripOk

  return {
    fromId: params.fromId,
    toId: params.toId,
    refractionK: k,
    roundCount: rawDetails.length,
    meanDeltaHeightM: finalDhM,
    interRoundSpreadMm,
    interRoundLimitMm,
    meanSightImbalanceM,
    equivalentRouteKm: meanRouteKm,
    ...(params.reverseDeltaHeightM !== undefined
      ? {
          reverseDeltaHeightM: params.reverseDeltaHeightM,
          roundTripClosureMm,
          roundTripLimitMm
        }
      : {}),
    passed,
    roundDetails,
    heightObservation: {
      id: `bridge-trig-${params.fromId}-${params.toId}`,
      from: params.fromId,
      to: params.toId,
      deltaHeightM: finalDhM,
      routeLengthKm: meanRouteKm,
      stationCount: 1,
      mode: 'trigonometric',
      priorSigmaMm: 1.0
    }
  }
}

// ======================= 6. HSR CPIII Rectangular Leveling Left/Right & Round-Trip Check =======================

export type CpiiiLevelingSpecialCheckRow = Readonly<{
  kind: 'round-trip' | 'left-right-route'
  label: string
  lengthKm: number
  discrepancyMm: number
  limitMm: number
  passed: boolean
}>

export type CpiiiLevelingSpecialCheckSummary = Readonly<{
  roundTripCount: number
  leftRightSegmentCount: number
  exceededCount: number
  passed: boolean
  rows: CpiiiLevelingSpecialCheckRow[]
}>

/**
 * Verify TB 10601 CPIII precision leveling special tolerances:
 * 1. Forward-backward discrepancy: ±8 * sqrt(K) mm
 * 2. Left-right parallel rail route height difference discrepancy (via cross-track rung ties): ±6 * sqrt(K) mm
 */
export function checkCpiiiLevelingLoopDiscrepancies(params: Readonly<{
  observations: ReadonlyArray<HeightObservationInput>
  roundTripCoeffMm?: number
  leftRightCoeffMm?: number
}>): CpiiiLevelingSpecialCheckSummary {
  const rtCoeff = params.roundTripCoeffMm ?? 8.0
  const lrCoeff = params.leftRightCoeffMm ?? 6.0
  const active = params.observations.filter((o) => !o.disabled)
  const rows: CpiiiLevelingSpecialCheckRow[] = []

  // 1. Direct forward-backward pairs
  const byDir = new Map<string, HeightObservationInput[]>()
  for (const o of active) {
    const k = `${o.from}:::${o.to}`
    const arr = byDir.get(k) ?? []
    arr.push(o)
    byDir.set(k, arr)
  }
  const seenRt = new Set<string>()
  for (const [k, fwdList] of byDir) {
    const [a, b] = k.split(':::') as [string, string]
    const pairKey = a < b ? `${a}::${b}` : `${b}::${a}`
    if (seenRt.has(pairKey)) continue
    const bwdList = byDir.get(`${b}:::${a}`)
    if (bwdList && bwdList.length > 0) {
      seenRt.add(pairKey)
      const fwd = fwdList[0]!
      const bwd = bwdList[0]!
      const kKm = Math.max(0.02, 0.5 * ((fwd.routeLengthKm ?? 0.06) + (bwd.routeLengthKm ?? 0.06)))
      const discMm = (fwd.deltaHeightM + bwd.deltaHeightM) * 1_000
      const limitMm = rtCoeff * Math.sqrt(kKm)
      rows.push({
        kind: 'round-trip',
        label: `${a} ⇄ ${b} 往返测不符值`,
        lengthKm: kKm,
        discrepancyMm: discMm,
        limitMm,
        passed: Math.abs(discMm) <= limitMm
      })
    } else if (fwdList.length >= 2) {
      seenRt.add(pairKey)
      const o1 = fwdList[0]!
      const o2 = fwdList[1]!
      const kKm = Math.max(0.02, 0.5 * ((o1.routeLengthKm ?? 0.06) + (o2.routeLengthKm ?? 0.06)))
      const discMm = (o1.deltaHeightM - o2.deltaHeightM) * 1_000
      const limitMm = rtCoeff * Math.sqrt(kKm)
      rows.push({
        kind: 'round-trip',
        label: `${a} → ${b} 同向复测高差不符值`,
        lengthKm: kKm,
        discrepancyMm: discMm,
        limitMm,
        passed: Math.abs(discMm) <= limitMm
      })
    }
  }

  // 2. Rectangular 4-point cells: (L1 --rung1--> R1), (L1 --left--> L2), (R1 --right--> R2), (L2 --rung2--> R2)
  // Left-right route height diff discrepancy = (dh(L1->L2) + dh(L2->R2)) - (dh(L1->R1) + dh(R1->R2))
  const edgeDh = (u: string, v: string): { dhM: number; km: number } | null => {
    const f = byDir.get(`${u}:::${v}`)?.[0]
    if (f) return { dhM: f.deltaHeightM, km: f.routeLengthKm ?? 0.06 }
    const b = byDir.get(`${v}:::${u}`)?.[0]
    if (b) return { dhM: -b.deltaHeightM, km: b.routeLengthKm ?? 0.06 }
    return null
  }

  // Identify cross-track rungs (short edges <= 0.03 km or odd-even CPIII pairs)
  const rungs: Array<{ leftId: string; rightId: string; dhLeftToRight: number; km: number }> = []
  const seenRung = new Set<string>()
  for (const o of active) {
    const pairKey = o.from < o.to ? `${o.from}::${o.to}` : `${o.to}::${o.from}`
    if (seenRung.has(pairKey)) continue
    const cA = parseHsrPointCode(o.from)
    const cB = parseHsrPointCode(o.to)
    const isShortRung = (o.routeLengthKm ?? 0.06) <= 0.028
    const isOppositePair =
      cA.railSide !== 'unknown' &&
      cB.railSide !== 'unknown' &&
      cA.railSide !== cB.railSide &&
      Math.abs((cA.sequenceNo ?? 0) - (cB.sequenceNo ?? 0)) === 1
    if (isShortRung || isOppositePair) {
      seenRung.add(pairKey)
      const aIsLeft = cA.railSide === 'left' || (cA.railSide === 'unknown' && o.from < o.to)
      const leftId = aIsLeft ? o.from : o.to
      const rightId = aIsLeft ? o.to : o.from
      const e = edgeDh(leftId, rightId)
      if (e) {
        rungs.push({ leftId, rightId, dhLeftToRight: e.dhM, km: e.km })
      }
    }
  }

  for (let i = 0; i < rungs.length; i += 1) {
    for (let j = i + 1; j < rungs.length; j += 1) {
      const r1 = rungs[i]!
      const r2 = rungs[j]!
      const leftLeg = edgeDh(r1.leftId, r2.leftId)
      const rightLeg = edgeDh(r1.rightId, r2.rightId)
      if (!leftLeg || !rightLeg) continue
      const kKm = Math.max(0.03, 0.5 * (leftLeg.km + rightLeg.km))
      // Discrepancy between left rail longitudinal dh and right rail longitudinal dh (bridged by rungs)
      const discMm = (leftLeg.dhM + r2.dhLeftToRight - (r1.dhLeftToRight + rightLeg.dhM)) * 1_000
      const limitMm = lrCoeff * Math.sqrt(kKm)
      rows.push({
        kind: 'left-right-route',
        label: `矩形环 [${r1.leftId}-${r2.leftId} ∥ ${r1.rightId}-${r2.rightId}] 左右路线不符值`,
        lengthKm: kKm,
        discrepancyMm: discMm,
        limitMm,
        passed: Math.abs(discMm) <= limitMm
      })
    }
  }

  const roundTripCount = rows.filter((r) => r.kind === 'round-trip').length
  const leftRightSegmentCount = rows.filter((r) => r.kind === 'left-right-route').length
  const exceededCount = rows.filter((r) => !r.passed).length

  return {
    roundTripCount,
    leftRightSegmentCount,
    exceededCount,
    passed: exceededCount === 0,
    rows
  }
}
