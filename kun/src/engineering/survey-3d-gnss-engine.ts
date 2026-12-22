/**
 * 3D Combined Terrestrial + GNSS Control Network Engine
 *
 * Clean-room pure TypeScript implementation of published 3D geodetic adjustment
 * and GNSS network quality assurance theory:
 *  1. Exact ellipsoid conversions: ECEF (X,Y,Z) <-> Geodetic (B,L,H) <-> Local (N,E,U)
 *     supporting CGCS2000, WGS84, Xi'an 80, and Beijing 54
 *  2. GNSS field quality assurance per GB/T 18314 & TB 10601 (AA/A/B/C/D/E, CPI/CPII):
 *     - Automatic minimal cycle basis detection for Synchronous & Asynchronous loops
 *       with (W_x, W_y, W_z, W_s) tolerance evaluation
 *     - Repeat baseline detection & component/length difference checks vs 2*sqrt(2)*sigma
 *  3. Rigorous 3D Combined Least-Squares Adjustment:
 *     - Jointly adjusts horizontal directions, slope/horizontal distances, zenith angles
 *       (with earth curvature + atmospheric refraction k), leveling/trig height differences,
 *       gyro azimuths, and 3D GNSS baseline vectors with full 3x3 covariance matrices
 *     - Supports 3D unconstrained free-net (automatic exact nullspace detection + Moore-Penrose
 *       pseudoinverse), 2D/1D mixed constrained, and 3D fixed-datum adjustments
 *     - Damped Gauss-Newton / Levenberg-Marquardt step control, optional exact Multi-Group HVCE,
 *       full 3D error ellipsoid (Jacobi eigendecomposition) + 2D horizontal error ellipse,
 *       and Baarda reliability + global chi^2 + Pope tau statistics
 */

import { choleskyDecompose, solveLowerTriangular, surveyMatrix, type Matrix } from './survey-adjustment-core.js'
import { RHO_ARCSEC, wrapPositiveRad, wrapSignedRad, type EllipsoidId } from './survey-geodetic-engine.js'
import {
  computeExactHvceStep,
  computeReliabilitySuite,
  type BaardaBMethodParameters,
  type GlobalChi2TestResult,
  type PopeTauCriticalResult
} from './survey-statistical-engine.js'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const DEFAULT_EARTH_RADIUS_M = 6_371_000
const DEFAULT_REFRACTION_K = 0.14

// ======================= Ellipsoids & Exact Coordinate Conversions =======================

export type GeodeticEllipsoidParams = Readonly<{
  id: EllipsoidId
  a: number
  invF: number
  f: number
  b: number
  e2: number
  ep2: number
}>

const ELLIPSOID_SPECS: Readonly<Record<EllipsoidId, { a: number; invF: number }>> = {
  CGCS2000: { a: 6_378_137.0, invF: 298.257222101 },
  WGS84: { a: 6_378_137.0, invF: 298.257223563 },
  XIAN80: { a: 6_378_140.0, invF: 298.257 },
  BEIJING54: { a: 6_378_245.0, invF: 298.3 }
}

export function getEllipsoidParameters(ellipsoid: EllipsoidId = 'CGCS2000'): GeodeticEllipsoidParams {
  const spec = ELLIPSOID_SPECS[ellipsoid]
  const f = 1 / spec.invF
  const b = spec.a * (1 - f)
  const e2 = 2 * f - f * f
  const ep2 = (spec.a * spec.a - b * b) / (b * b)
  return { id: ellipsoid, a: spec.a, invF: spec.invF, f, b, e2, ep2 }
}

export type EcefCoord = Readonly<{ x: number; y: number; z: number }>
export type GeodeticBlh = Readonly<{ latDeg: number; lonDeg: number; heightM: number }>
export type LocalNeuCoord = Readonly<{ n: number; e: number; u: number }>

/** Exact Geodetic (B, L, H) -> ECEF (X, Y, Z) in metres. */
export function geodeticToEcef(blh: GeodeticBlh, ellipsoid: EllipsoidId = 'CGCS2000'): EcefCoord {
  const { a, e2 } = getEllipsoidParameters(ellipsoid)
  const B = blh.latDeg * DEG_TO_RAD
  const L = blh.lonDeg * DEG_TO_RAD
  const sinB = Math.sin(B)
  const cosB = Math.cos(B)
  const sinL = Math.sin(L)
  const cosL = Math.cos(L)
  const N = a / Math.sqrt(1 - e2 * sinB * sinB)
  return {
    x: (N + blh.heightM) * cosB * cosL,
    y: (N + blh.heightM) * cosB * sinL,
    z: (N * (1 - e2) + blh.heightM) * sinB
  }
}

/** Exact ECEF (X, Y, Z) -> Geodetic (B, L, H) via Bowring iterative method (< 1e-9 m). */
export function ecefToGeodetic(ecef: EcefCoord, ellipsoid: EllipsoidId = 'CGCS2000'): GeodeticBlh {
  const { a, b, e2, ep2 } = getEllipsoidParameters(ellipsoid)
  const p = Math.hypot(ecef.x, ecef.y)
  const lonRad = Math.atan2(ecef.y, ecef.x)

  if (p < 1e-10) {
    const latDeg = ecef.z >= 0 ? 90 : -90
    return { latDeg, lonDeg: lonRad * RAD_TO_DEG, heightM: Math.abs(ecef.z) - b }
  }

  const theta = Math.atan2(ecef.z * a, p * b)
  const sinT = Math.sin(theta)
  const cosT = Math.cos(theta)
  let B = Math.atan2(ecef.z + ep2 * b * sinT * sinT * sinT, p - e2 * a * cosT * cosT * cosT)

  for (let iter = 0; iter < 12; iter += 1) {
    const sinB = Math.sin(B)
    const N = a / Math.sqrt(1 - e2 * sinB * sinB)
    const nextB = Math.atan2(ecef.z + e2 * N * sinB, p)
    if (Math.abs(nextB - B) < 1e-14) {
      B = nextB
      break
    }
    B = nextB
  }

  const sinB = Math.sin(B)
  const cosB = Math.cos(B)
  const N = a / Math.sqrt(1 - e2 * sinB * sinB)
  const heightM = Math.abs(cosB) >= Math.abs(sinB)
    ? p / cosB - N
    : ecef.z / sinB - N * (1 - e2)

  return {
    latDeg: B * RAD_TO_DEG,
    lonDeg: lonRad * RAD_TO_DEG,
    heightM
  }
}

/** Orthogonal 3x3 rotation matrix R transforming ECEF delta vectors to local (N, E, U). */
export function ecefToNeuRotation(latDeg: number, lonDeg: number): Matrix {
  const B = latDeg * DEG_TO_RAD
  const L = lonDeg * DEG_TO_RAD
  const sB = Math.sin(B)
  const cB = Math.cos(B)
  const sL = Math.sin(L)
  const cL = Math.cos(L)
  return [
    [-sB * cL, -sB * sL, cB],
    [-sL, cL, 0],
    [cB * cL, cB * sL, sB]
  ]
}

export function ecefDeltaToNeu(delta: EcefCoord, originBlh: Pick<GeodeticBlh, 'latDeg' | 'lonDeg'>): LocalNeuCoord {
  const R = ecefToNeuRotation(originBlh.latDeg, originBlh.lonDeg)
  return {
    n: R[0]![0]! * delta.x + R[0]![1]! * delta.y + R[0]![2]! * delta.z,
    e: R[1]![0]! * delta.x + R[1]![1]! * delta.y + R[1]![2]! * delta.z,
    u: R[2]![0]! * delta.x + R[2]![1]! * delta.y + R[2]![2]! * delta.z
  }
}

export function neuDeltaToEcef(delta: LocalNeuCoord, originBlh: Pick<GeodeticBlh, 'latDeg' | 'lonDeg'>): EcefCoord {
  const R = ecefToNeuRotation(originBlh.latDeg, originBlh.lonDeg)
  // R^T * delta
  return {
    x: R[0]![0]! * delta.n + R[1]![0]! * delta.e + R[2]![0]! * delta.u,
    y: R[0]![1]! * delta.n + R[1]![1]! * delta.e + R[2]![1]! * delta.u,
    z: R[0]![2]! * delta.n + R[1]![2]! * delta.e + R[2]![2]! * delta.u
  }
}

export function ecefToNeu(point: EcefCoord, originBlh: GeodeticBlh, ellipsoid: EllipsoidId = 'CGCS2000'): LocalNeuCoord {
  const originEcef = geodeticToEcef(originBlh, ellipsoid)
  return ecefDeltaToNeu(
    { x: point.x - originEcef.x, y: point.y - originEcef.y, z: point.z - originEcef.z },
    originBlh
  )
}

export function neuToEcef(point: LocalNeuCoord, originBlh: GeodeticBlh, ellipsoid: EllipsoidId = 'CGCS2000'): EcefCoord {
  const originEcef = geodeticToEcef(originBlh, ellipsoid)
  const d = neuDeltaToEcef(point, originBlh)
  return { x: originEcef.x + d.x, y: originEcef.y + d.y, z: originEcef.z + d.z }
}

export function geodeticToNeu(pointBlh: GeodeticBlh, originBlh: GeodeticBlh, ellipsoid: EllipsoidId = 'CGCS2000'): LocalNeuCoord {
  return ecefToNeu(geodeticToEcef(pointBlh, ellipsoid), originBlh, ellipsoid)
}

export function neuToGeodetic(pointNeu: LocalNeuCoord, originBlh: GeodeticBlh, ellipsoid: EllipsoidId = 'CGCS2000'): GeodeticBlh {
  return ecefToGeodetic(neuToEcef(pointNeu, originBlh, ellipsoid), ellipsoid)
}

/** Transform a 3x3 covariance matrix C -> R * C * R^T (symmetrized). */
export function transformCovariance3x3(R: Matrix, cov: Matrix): Matrix {
  const RC = surveyMatrix.multiply(R, cov)
  const Rt = surveyMatrix.transpose(R)
  const out = surveyMatrix.multiply(RC, Rt)
  for (let i = 0; i < 3; i += 1) {
    for (let j = i + 1; j < 3; j += 1) {
      const sym = 0.5 * (out[i]![j]! + out[j]![i]!)
      out[i]![j] = sym
      out[j]![i] = sym
    }
  }
  return out
}

// ======================= GNSS Grade Tolerances & Field QA =======================

export type GnssGradeId = 'AA' | 'A' | 'B' | 'C' | 'D' | 'E' | 'CPI' | 'CPII'

export type GnssGradeStandard = Readonly<{
  id: GnssGradeId
  labelZh: string
  standardCode: string
  /** Fixed error a (mm). */
  fixedErrorMm: number
  /** Proportional error coefficient b (ppm = mm/km). */
  proportionalPpm: number
}>

export const GNSS_GRADE_STANDARDS: Readonly<Record<GnssGradeId, GnssGradeStandard>> = {
  AA: { id: 'AA', labelZh: '国家 AA 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 3, proportionalPpm: 0.01 },
  A: { id: 'A', labelZh: '国家 A 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 5, proportionalPpm: 0.1 },
  B: { id: 'B', labelZh: '国家 B 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 8, proportionalPpm: 1.0 },
  C: { id: 'C', labelZh: '国家 C 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 10, proportionalPpm: 2.0 },
  D: { id: 'D', labelZh: '国家 D 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 10, proportionalPpm: 5.0 },
  E: { id: 'E', labelZh: '国家 E 级 GNSS 网（GB/T 18314）', standardCode: 'GB/T 18314-2009', fixedErrorMm: 10, proportionalPpm: 10.0 },
  CPI: { id: 'CPI', labelZh: '高铁 CPI 基础平面控制网（TB 10601）', standardCode: 'TB 10601-2022', fixedErrorMm: 5, proportionalPpm: 1.0 },
  CPII: { id: 'CPII', labelZh: '高铁 CPII 线路平面控制网（TB 10601）', standardCode: 'TB 10601-2022', fixedErrorMm: 10, proportionalPpm: 2.0 }
}

/** Nominal GNSS baseline standard deviation sigma = sqrt(a^2 + (b * d_km)^2) in mm. */
export function gnssBaselineNominalSigmaMm(grade: GnssGradeId, baselineLengthM: number): number {
  const std = GNSS_GRADE_STANDARDS[grade]
  const dKm = Math.max(0, baselineLengthM) / 1_000
  return Math.hypot(std.fixedErrorMm, std.proportionalPpm * dKm)
}

export type GnssBaselineInput = Readonly<{
  id: string
  from: string
  to: string
  /** Baseline vector components (metres) in ECEF or NEU frame. */
  dx: number
  dy: number
  dz: number
  /** Full 3x3 covariance matrix (m^2), either 9-element row-major array or 3x3 matrix. */
  covariance: ReadonlyArray<number> | Matrix
  sessionId?: string
  frame?: 'ECEF' | 'NEU'
  disabled?: boolean
}>

export type GnssLoopClosureEntry = Readonly<{
  id: string
  kind: 'synchronous' | 'asynchronous'
  sessionIds: string[]
  pointChain: string[]
  baselineIds: string[]
  edgeCount: number
  perimeterM: number
  meanEdgeLengthM: number
  wxMm: number
  wyMm: number
  wzMm: number
  wsMm: number
  relativeClosurePpm: number
  nominalSigmaMm: number
  componentLimitMm: number
  totalLimitMm: number
  passed: boolean
}>

export type GnssRepeatBaselineEntry = Readonly<{
  id: string
  from: string
  to: string
  baselineIdA: string
  baselineIdB: string
  sessionA: string
  sessionB: string
  lengthAM: number
  lengthBM: number
  meanLengthM: number
  dxDiffMm: number
  dyDiffMm: number
  dzDiffMm: number
  lengthDiffMm: number
  vectorDiffMm: number
  nominalSigmaMm: number
  limitMm: number
  passed: boolean
}>

export type GnssLoopDefinitionInput = Readonly<{
  id?: string
  baselineIds: ReadonlyArray<string>
  kind?: 'synchronous' | 'asynchronous'
}>

function normalizeCovariance3x3(cov: ReadonlyArray<number> | Matrix): Matrix | null {
  if (cov.length === 9 && typeof cov[0] === 'number') {
    const flat = cov as ReadonlyArray<number>
    if (flat.some((v) => !Number.isFinite(v))) return null
    return [
      [flat[0]!, flat[1]!, flat[2]!],
      [flat[3]!, flat[4]!, flat[5]!],
      [flat[6]!, flat[7]!, flat[8]!]
    ]
  }
  if (cov.length === 3 && Array.isArray(cov[0])) {
    const mat = cov as Matrix
    if (mat.some((row) => row.length !== 3 || row.some((v) => !Number.isFinite(v)))) return null
    return mat.map((r) => [...r])
  }
  return null
}

/**
 * Automatic minimal cycle basis detection + user-specified loop closure checks
 * for GNSS Synchronous & Asynchronous loops per GB/T 18314 / TB 10601.
 */
export function checkGnssLoops(
  baselines: ReadonlyArray<GnssBaselineInput>,
  grade: GnssGradeId = 'C',
  explicitLoops?: ReadonlyArray<GnssLoopDefinitionInput>
): GnssLoopClosureEntry[] {
  const active = baselines.filter((b) => !b.disabled)
  const byId = new Map(active.map((b) => [b.id, b]))
  const results: GnssLoopClosureEntry[] = []

  const evaluateCycle = (
    id: string,
    kind: 'synchronous' | 'asynchronous',
    orderedEdges: ReadonlyArray<{ baseline: GnssBaselineInput; forward: boolean }>
  ): GnssLoopClosureEntry => {
    let wx = 0
    let wy = 0
    let wz = 0
    let perimeterM = 0
    const pointChain: string[] = []
    const sessionSet = new Set<string>()
    for (let i = 0; i < orderedEdges.length; i += 1) {
      const { baseline, forward } = orderedEdges[i]!
      const sign = forward ? 1 : -1
      if (i === 0) pointChain.push(forward ? baseline.from : baseline.to)
      pointChain.push(forward ? baseline.to : baseline.from)
      wx += sign * baseline.dx
      wy += sign * baseline.dy
      wz += sign * baseline.dz
      perimeterM += Math.hypot(baseline.dx, baseline.dy, baseline.dz)
      if (baseline.sessionId) sessionSet.add(baseline.sessionId)
    }
    const n = orderedEdges.length
    const meanEdgeLengthM = n > 0 ? perimeterM / n : 0
    const nominalSigmaMm = gnssBaselineNominalSigmaMm(grade, meanEdgeLengthM)
    const wxMm = wx * 1_000
    const wyMm = wy * 1_000
    const wzMm = wz * 1_000
    const wsMm = Math.hypot(wxMm, wyMm, wzMm)
    const componentLimitMm =
      kind === 'synchronous'
        ? (Math.sqrt(n) / 5) * nominalSigmaMm
        : 2 * Math.sqrt(n) * nominalSigmaMm
    const totalLimitMm =
      kind === 'synchronous'
        ? (Math.sqrt(3 * n) / 5) * nominalSigmaMm
        : 2 * Math.sqrt(3 * n) * nominalSigmaMm
    const relativeClosurePpm = perimeterM > 1e-6 ? (wsMm / perimeterM) * 1_000 : 0
    const passed =
      Math.abs(wxMm) <= componentLimitMm &&
      Math.abs(wyMm) <= componentLimitMm &&
      Math.abs(wzMm) <= componentLimitMm &&
      wsMm <= totalLimitMm

    return {
      id,
      kind,
      sessionIds: [...sessionSet].sort(),
      pointChain,
      baselineIds: orderedEdges.map((e) => e.baseline.id),
      edgeCount: n,
      perimeterM,
      meanEdgeLengthM,
      wxMm,
      wyMm,
      wzMm,
      wsMm,
      relativeClosurePpm,
      nominalSigmaMm,
      componentLimitMm,
      totalLimitMm,
      passed
    }
  }

  // Helper: order a set of baselines into a closed directed chain
  const orderLoopBaselines = (list: GnssBaselineInput[]): Array<{ baseline: GnssBaselineInput; forward: boolean }> | null => {
    if (list.length < 2) return null
    const remaining = new Set(list)
    const first = list[0]!
    remaining.delete(first)
    const chain: Array<{ baseline: GnssBaselineInput; forward: boolean }> = [{ baseline: first, forward: true }]
    const startPt = first.from
    let cur = first.to
    while (remaining.size > 0) {
      let matched: { baseline: GnssBaselineInput; forward: boolean } | null = null
      for (const cand of remaining) {
        if (cand.from === cur) {
          matched = { baseline: cand, forward: true }
          cur = cand.to
          break
        }
        if (cand.to === cur) {
          matched = { baseline: cand, forward: false }
          cur = cand.from
          break
        }
      }
      if (!matched) return null
      remaining.delete(matched.baseline)
      chain.push(matched)
    }
    return cur === startPt ? chain : null
  }

  // 1. User-specified loops if provided
  if (explicitLoops && explicitLoops.length > 0) {
    for (let i = 0; i < explicitLoops.length; i += 1) {
      const spec = explicitLoops[i]!
      const list = spec.baselineIds.map((bid) => byId.get(bid)).filter((b): b is GnssBaselineInput => Boolean(b))
      if (list.length !== spec.baselineIds.length) continue
      const ordered = orderLoopBaselines(list)
      if (!ordered) continue
      const sessions = new Set(list.map((b) => b.sessionId).filter(Boolean))
      const inferredKind: 'synchronous' | 'asynchronous' =
        spec.kind ?? (sessions.size === 1 && list.every((b) => Boolean(b.sessionId)) ? 'synchronous' : 'asynchronous')
      results.push(evaluateCycle(spec.id ?? `user-loop-${i + 1}`, inferredKind, ordered))
    }
    return results
  }

  // Helper: discover minimal elementary cycles (length >= 3) on an undirected edge set
  const findMinimalCycles = (edges: ReadonlyArray<GnssBaselineInput>): Array<Array<{ baseline: GnssBaselineInput; forward: boolean }>> => {
    // Build adjacency list
    const adj = new Map<string, Array<{ to: string; baseline: GnssBaselineInput; forward: boolean }>>()
    for (const b of edges) {
      if (!adj.has(b.from)) adj.set(b.from, [])
      if (!adj.has(b.to)) adj.set(b.to, [])
      adj.get(b.from)!.push({ to: b.to, baseline: b, forward: true })
      adj.get(b.to)!.push({ to: b.from, baseline: b, forward: false })
    }

    const bfsShortestPath = (
      start: string,
      goal: string,
      skipId: string
    ): Array<{ baseline: GnssBaselineInput; forward: boolean }> | null => {
      const visited = new Set<string>([start])
      const prev = new Map<string, { node: string; edge: { baseline: GnssBaselineInput; forward: boolean } }>()
      const queue = [start]
      let head = 0
      while (head < queue.length) {
        const u = queue[head++]!
        if (u === goal) break
        for (const step of adj.get(u) ?? []) {
          if (step.baseline.id === skipId) continue
          if (visited.has(step.to)) continue
          visited.add(step.to)
          prev.set(step.to, { node: u, edge: { baseline: step.baseline, forward: step.forward } })
          queue.push(step.to)
        }
      }
      if (!prev.has(goal)) return null
      const path: Array<{ baseline: GnssBaselineInput; forward: boolean }> = []
      let cur = goal
      while (cur !== start) {
        const p = prev.get(cur)!
        path.unshift(p.edge)
        cur = p.node
      }
      return path
    }

    // Deduplicate cycles by sorted baseline IDs and keep independent basis cycles (using GF(2) Gaussian elimination)
    const seenSig = new Set<string>()
    const candidates: Array<{ edges: Array<{ baseline: GnssBaselineInput; forward: boolean }>; edgeIds: string[] }> = []
    for (const chord of edges) {
      const back = bfsShortestPath(chord.to, chord.from, chord.id)
      if (!back || back.length < 2) continue
      const cycle = [{ baseline: chord, forward: true }, ...back]
      const edgeIds = cycle.map((e) => e.baseline.id).sort()
      const sig = edgeIds.join('|')
      if (seenSig.has(sig)) continue
      seenSig.add(sig)
      candidates.push({ edges: cycle, edgeIds })
    }

    // Sort shortest cycles first for minimal cycle basis
    candidates.sort((a, b) => a.edges.length - b.edges.length || a.edgeIds.join('|').localeCompare(b.edgeIds.join('|')))

    // GF(2) linear independence filter to extract true minimal cycle basis
    const edgeToBit = new Map<string, number>()
    edges.forEach((e, i) => edgeToBit.set(e.id, i))
    const pivotRows = new Map<number, Set<number>>() // leading bit -> bitset
    const basis: Array<Array<{ baseline: GnssBaselineInput; forward: boolean }>> = []

    for (const cand of candidates) {
      const vec = new Set<number>()
      for (const id of cand.edgeIds) vec.add(edgeToBit.get(id)!)
      while (vec.size > 0) {
        const lead = Math.min(...vec)
        const existing = pivotRows.get(lead)
        if (!existing) {
          pivotRows.set(lead, vec)
          basis.push(cand.edges)
          break
        }
        // XOR vec with existing pivot row
        for (const bit of existing) {
          if (vec.has(bit)) vec.delete(bit)
          else vec.add(bit)
        }
      }
    }
    return basis
  }

  // 2. Synchronous loops: minimal cycle basis within each sessionId
  const bySession = new Map<string, GnssBaselineInput[]>()
  for (const b of active) {
    if (!b.sessionId) continue
    if (!bySession.has(b.sessionId)) bySession.set(b.sessionId, [])
    bySession.get(b.sessionId)!.push(b)
  }
  let syncSeq = 0
  for (const [sessionId, sessionBaselines] of bySession) {
    const syncCycles = findMinimalCycles(sessionBaselines)
    for (const cyc of syncCycles) {
      syncSeq += 1
      results.push(evaluateCycle(`sync-loop-${sessionId}-${syncSeq}`, 'synchronous', cyc))
    }
  }

  // 3. Asynchronous loops: collapse repeated edges (keeping distinct sessions prioritized) and find cycles spanning >= 2 sessions (or all cycles if no session tags)
  const hasSessions = bySession.size > 0
  // Build representative edge list where each undirected pair appears once; prefer edges that connect distinct sessions
  const uniquePairMap = new Map<string, GnssBaselineInput>()
  for (const b of active) {
    const key = b.from < b.to ? `${b.from}::${b.to}` : `${b.to}::${b.from}`
    if (!uniquePairMap.has(key)) uniquePairMap.set(key, b)
  }
  const repEdges = [...uniquePairMap.values()]
  const asyncCycles = findMinimalCycles(repEdges)
  let asyncSeq = 0
  const seenAsyncSigs = new Set(results.map((r) => [...r.baselineIds].sort().join('|')))
  for (const cyc of asyncCycles) {
    const sig = cyc.map((e) => e.baseline.id).sort().join('|')
    if (seenAsyncSigs.has(sig)) continue
    const sessions = new Set(cyc.map((e) => e.baseline.sessionId).filter(Boolean))
    if (hasSessions && sessions.size < 2) {
      // Try swapping one edge in the cycle with an alternative session's repeat baseline to form a true asynchronous loop!
      let swapped = false
      const modified = [...cyc]
      for (let i = 0; i < modified.length && !swapped; i += 1) {
        const edge = modified[i]!
        const alt = active.find(
          (cand) =>
            cand.id !== edge.baseline.id &&
            cand.sessionId !== edge.baseline.sessionId &&
            ((cand.from === edge.baseline.from && cand.to === edge.baseline.to) ||
              (cand.from === edge.baseline.to && cand.to === edge.baseline.from))
        )
        if (alt) {
          const sameDir = alt.from === edge.baseline.from && alt.to === edge.baseline.to
          modified[i] = { baseline: alt, forward: sameDir ? edge.forward : !edge.forward }
          swapped = true
        }
      }
      if (!swapped) continue
      const modSig = modified.map((e) => e.baseline.id).sort().join('|')
      if (seenAsyncSigs.has(modSig)) continue
      seenAsyncSigs.add(modSig)
      asyncSeq += 1
      results.push(evaluateCycle(`async-loop-${asyncSeq}`, 'asynchronous', modified))
    } else {
      seenAsyncSigs.add(sig)
      asyncSeq += 1
      results.push(evaluateCycle(`async-loop-${asyncSeq}`, 'asynchronous', cyc))
    }
  }

  return results
}

/**
 * Detect repeated baselines across sessions and compare component & length differences
 * against GB/T 18314 / TB 10601 tolerance 2 * sqrt(2) * sigma.
 */
export function checkGnssRepeatBaselines(
  baselines: ReadonlyArray<GnssBaselineInput>,
  grade: GnssGradeId = 'C'
): GnssRepeatBaselineEntry[] {
  const active = baselines.filter((b) => !b.disabled)
  const byPair = new Map<string, GnssBaselineInput[]>()
  for (const b of active) {
    const key = b.from < b.to ? `${b.from}::${b.to}` : `${b.to}::${b.from}`
    if (!byPair.has(key)) byPair.set(key, [])
    byPair.get(key)!.push(b)
  }

  const results: GnssRepeatBaselineEntry[] = []
  let seq = 0
  for (const [key, list] of byPair) {
    if (list.length < 2) continue
    const [u, v] = key.split('::') as [string, string]
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!
        const b = list[j]!
        const signA = a.from === u ? 1 : -1
        const signB = b.from === u ? 1 : -1
        const ax = signA * a.dx
        const ay = signA * a.dy
        const az = signA * a.dz
        const bx = signB * b.dx
        const by = signB * b.dy
        const bz = signB * b.dz
        const lenA = Math.hypot(ax, ay, az)
        const lenB = Math.hypot(bx, by, bz)
        const meanLengthM = 0.5 * (lenA + lenB)
        const dxDiffMm = (ax - bx) * 1_000
        const dyDiffMm = (ay - by) * 1_000
        const dzDiffMm = (az - bz) * 1_000
        const lengthDiffMm = Math.abs(lenA - lenB) * 1_000
        const vectorDiffMm = Math.hypot(dxDiffMm, dyDiffMm, dzDiffMm)
        const nominalSigmaMm = gnssBaselineNominalSigmaMm(grade, meanLengthM)
        const limitMm = 2 * Math.SQRT2 * nominalSigmaMm
        const passed =
          lengthDiffMm <= limitMm &&
          Math.abs(dxDiffMm) <= limitMm &&
          Math.abs(dyDiffMm) <= limitMm &&
          Math.abs(dzDiffMm) <= limitMm

        seq += 1
        results.push({
          id: `repeat-${seq}`,
          from: u,
          to: v,
          baselineIdA: a.id,
          baselineIdB: b.id,
          sessionA: a.sessionId ?? 'S1',
          sessionB: b.sessionId ?? 'S2',
          lengthAM: lenA,
          lengthBM: lenB,
          meanLengthM,
          dxDiffMm,
          dyDiffMm,
          dzDiffMm,
          lengthDiffMm,
          vectorDiffMm,
          nominalSigmaMm,
          limitMm,
          passed
        })
      }
    }
  }
  return results
}

// ======================= 3D Error Ellipsoid (Jacobi Eigen) =======================

export type ErrorEllipsoid3d = Readonly<{
  semiMajorMm: number
  semiMediumMm: number
  semiMinorMm: number
  majorAxisAzimuthDeg: number
  majorAxisElevationDeg: number
  horizontalEllipseMajorMm: number
  horizontalEllipseMinorMm: number
  horizontalEllipseAzimuthDeg: number
}>

/**
 * Exact 3x3 symmetric Jacobi eigendecomposition for 3D error ellipsoid +
 * 2D horizontal error ellipse from a 3x3 covariance block (in m^2, ordered N/E/U or X/Y/Z).
 */
export function compute3dErrorEllipsoid(covM2: Matrix): ErrorEllipsoid3d {
  const A: number[][] = [
    [covM2[0]![0]!, 0.5 * (covM2[0]![1]! + covM2[1]![0]!), 0.5 * (covM2[0]![2]! + covM2[2]![0]!)],
    [0.5 * (covM2[0]![1]! + covM2[1]![0]!), covM2[1]![1]!, 0.5 * (covM2[1]![2]! + covM2[2]![1]!)],
    [0.5 * (covM2[0]![2]! + covM2[2]![0]!), 0.5 * (covM2[1]![2]! + covM2[2]![1]!), covM2[2]![2]!]
  ]
  const V: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ]

  // Jacobi rotations (3x3 converges to machine epsilon in <= 12 sweeps)
  for (let sweep = 0; sweep < 20; sweep += 1) {
    let maxOff = 0
    let p = 0
    let q = 1
    for (let i = 0; i < 3; i += 1) {
      for (let j = i + 1; j < 3; j += 1) {
        const av = Math.abs(A[i]![j]!)
        if (av > maxOff) {
          maxOff = av
          p = i
          q = j
        }
      }
    }
    if (maxOff <= 1e-24) break
    const app = A[p]![p]!
    const aqq = A[q]![q]!
    const apq = A[p]![q]!
    const tau = (aqq - app) / (2 * apq)
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau))
    const c = 1 / Math.hypot(1, t)
    const s = t * c

    A[p]![p] = app - t * apq
    A[q]![q] = aqq + t * apq
    A[p]![q] = 0
    A[q]![p] = 0

    for (let k = 0; k < 3; k += 1) {
      if (k !== p && k !== q) {
        const akp = A[k]![p]!
        const akq = A[k]![q]!
        A[k]![p] = c * akp - s * akq
        A[p]![k] = A[k]![p]!
        A[k]![q] = s * akp + c * akq
        A[q]![k] = A[k]![q]!
      }
      const vkp = V[k]![p]!
      const vkq = V[k]![q]!
      V[k]![p] = c * vkp - s * vkq
      V[k]![q] = s * vkp + c * vkq
    }
  }

  const pairs = [0, 1, 2]
    .map((idx) => ({
      lambda: Math.max(0, A[idx]![idx]!),
      vec: [V[0]![idx]!, V[1]![idx]!, V[2]![idx]!] as [number, number, number]
    }))
    .sort((u, v) => v.lambda - u.lambda)

  const majorVec = pairs[0]!.vec
  const majorHoriz = Math.hypot(majorVec[0], majorVec[1])
  const majorAxisAzimuthDeg = wrapPositiveRad(Math.atan2(majorVec[1], majorVec[0])) * RAD_TO_DEG
  const majorAxisElevationDeg = Math.atan2(majorVec[2], majorHoriz) * RAD_TO_DEG

  // 2D horizontal error ellipse from top-left 2x2 block
  const sxx = Math.max(0, covM2[0]![0]!)
  const syy = Math.max(0, covM2[1]![1]!)
  const sxy = 0.5 * (covM2[0]![1]! + covM2[1]![0]!)
  const halfSum = 0.5 * (sxx + syy)
  const halfDiff = 0.5 * (sxx - syy)
  const rad = Math.hypot(halfDiff, sxy)
  let theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  if (theta < 0) theta += Math.PI

  return {
    semiMajorMm: Math.sqrt(pairs[0]!.lambda) * 1_000,
    semiMediumMm: Math.sqrt(pairs[1]!.lambda) * 1_000,
    semiMinorMm: Math.sqrt(pairs[2]!.lambda) * 1_000,
    majorAxisAzimuthDeg,
    majorAxisElevationDeg,
    horizontalEllipseMajorMm: Math.sqrt(Math.max(0, halfSum + rad)) * 1_000,
    horizontalEllipseMinorMm: Math.sqrt(Math.max(0, halfSum - rad)) * 1_000,
    horizontalEllipseAzimuthDeg: theta * RAD_TO_DEG
  }
}

// ======================= 3D Combined Terrestrial + GNSS Adjustment =======================

export type Point3dKnownInput = Readonly<{
  id: string
  /** Northing N (in NEU frame) or ECEF X (in ECEF frame), in metres. */
  x: number
  /** Easting E (in NEU frame) or ECEF Y (in ECEF frame), in metres. */
  y: number
  /** Elevation / Up H (in NEU frame) or ECEF Z (in ECEF frame), in metres. */
  z: number
  /** Which axes are fixed in constrained modes (default 'XYZ'). */
  fixedAxes?: 'XYZ' | 'XY' | 'Z'
}>

export type Terrestrial3dObservationInput = Readonly<{
  id: string
  type: 'direction' | 'azimuth' | 'horizontal-distance' | 'slope-distance' | 'zenith' | 'height-diff'
  station: string
  target: string
  /** Radians for direction/azimuth/zenith; metres for distances and height-diff. */
  value: number
  /** Prior standard deviation: arcsec for angular, mm for distance / height-diff. */
  sigma: number
  instrumentHeightM?: number
  targetHeightM?: number
  /** Atmospheric refraction coefficient k for zenith observations (default 0.14). */
  refractionK?: number
  earthRadiusM?: number
  disabled?: boolean
}>

export type Combined3dAdjustmentOptions = Readonly<{
  knownPoints: ReadonlyArray<Point3dKnownInput>
  seedCoordinates?: Readonly<Record<string, { x: number; y: number; z: number }>>
  terrestrialObservations?: ReadonlyArray<Terrestrial3dObservationInput>
  gnssBaselines?: ReadonlyArray<GnssBaselineInput>
  /** 'fixed-3d' fixes all known axes; 'constrained-2d' fixes horizontal XY (and Z on 'Z'/'XYZ' controls); 'free-3d' runs exact unconstrained inner-constraint adjustment. */
  datumMode?: 'fixed-3d' | 'constrained-2d' | 'free-3d'
  coordinateFrame?: 'NEU' | 'ECEF'
  ellipsoid?: EllipsoidId
  /** Local topocentric origin for transforming ECEF GNSS baselines into NEU frame (or ECEF points into BLH/NEU). */
  originBlh?: GeodeticBlh
  gnssGrade?: GnssGradeId
  explicitLoops?: ReadonlyArray<GnssLoopDefinitionInput>
  enableHvce?: boolean
  maxIterations?: number
  convergenceTolerance?: number
  alpha0?: number
  beta0?: number
  globalAlpha?: number
}>

export type Adjusted3dPoint = Readonly<{
  id: string
  fixedAxes: 'XYZ' | 'XY' | 'Z' | 'NONE'
  approxX: number
  approxY: number
  approxZ: number
  x: number
  y: number
  z: number
  dxMm: number
  dyMm: number
  dzMm: number
  mxMm: number
  myMm: number
  mzMm: number
  m2dMm: number
  m3dMm: number
  ellipsoid3d: ErrorEllipsoid3d
  blh?: GeodeticBlh
}>

export type Adjusted3dObservation = Readonly<{
  id: string
  group: 'direction' | 'azimuth' | 'horizontal-distance' | 'slope-distance' | 'zenith' | 'height-diff' | 'gnss'
  station: string
  target: string
  observedValue: number
  adjustedValue: number
  /** Arcsec for angular observations; mm for distance, height-diff, and GNSS components. */
  residual: number
  unit: 'arcsec' | 'mm'
  priorSigma: number
  redundancy: number
  baardaW: number
  mdb: number
  bnr: number
  tauStatistic: number
  outlier: boolean
}>

export type Combined3dAdjustmentSolution = Readonly<{
  converged: boolean
  datumMode: 'fixed-3d' | 'constrained-2d' | 'free-3d'
  coordinateFrame: 'NEU' | 'ECEF'
  iterations: number
  observationEquationCount: number
  unknownParameterCount: number
  unknownPointCount: number
  stationOrientationCount: number
  datumDefect: number
  degreesOfFreedom: number
  pvv: number
  sigma0: number
  nullspaceVerifiedMaxResidual?: number
  hvce?: {
    converged: boolean
    iterations: number
    groupVariances: Record<string, number>
    groupStdDevs: Record<string, number>
    method: 'exact-helmert' | 'forstner-fallback'
  }
  gnssQa?: {
    grade: GnssGradeId
    loops: GnssLoopClosureEntry[]
    repeatBaselines: GnssRepeatBaselineEntry[]
    allLoopsPassed: boolean
    allRepeatsPassed: boolean
  }
  points: Adjusted3dPoint[]
  stationOrientations: Array<{ stationId: string; orientationRad: number; sigmaArcSec: number }>
  observations: Adjusted3dObservation[]
  statisticalTests: {
    bMethod: BaardaBMethodParameters
    globalChi2: GlobalChi2TestResult
    popeTau: PopeTauCriticalResult
    meanRedundancy: number
    minRedundancy: number
    flaggedByBaarda: string[]
    flaggedByPope: string[]
  }
}>

function orthonormalizeBasis(vectors: number[][]): number[][] {
  const basis: number[][] = []
  for (const raw of vectors) {
    const v = [...raw]
    for (const q of basis) {
      let dot = 0
      for (let i = 0; i < v.length; i += 1) dot += v[i]! * q[i]!
      for (let i = 0; i < v.length; i += 1) v[i]! -= dot * q[i]!
    }
    let n2 = 0
    for (let i = 0; i < v.length; i += 1) n2 += v[i]! * v[i]!
    const n = Math.sqrt(n2)
    if (n > 1e-12) basis.push(v.map((x) => x / n))
  }
  return basis
}

/** Propagate approximate 3D coordinates from known points + GNSS baselines + terrestrial observations. */
function compute3dApproximateCoords(
  knownPoints: ReadonlyArray<Point3dKnownInput>,
  seedCoords: Readonly<Record<string, { x: number; y: number; z: number }>> | undefined,
  terrestrial: ReadonlyArray<Terrestrial3dObservationInput>,
  gnssPrepared: ReadonlyArray<{ from: string; to: string; dx: number; dy: number; dz: number }>
): Map<string, { x: number; y: number; z: number }> {
  const coords = new Map<string, { x: number; y: number; z: number }>()
  for (const kp of knownPoints) coords.set(kp.id, { x: kp.x, y: kp.y, z: kp.z })
  if (seedCoords) {
    for (const [id, pt] of Object.entries(seedCoords)) {
      if (!coords.has(id) && Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z)) {
        coords.set(id, { ...pt })
      }
    }
  }

  const allIds = new Set<string>(knownPoints.map((k) => k.id))
  for (const o of terrestrial) {
    allIds.add(o.station)
    allIds.add(o.target)
  }
  for (const b of gnssPrepared) {
    allIds.add(b.from)
    allIds.add(b.to)
  }
  if (coords.size === 0 && allIds.size > 0) {
    coords.set([...allIds][0]!, { x: 1_000, y: 1_000, z: 100 })
  }

  // Index station observations for polar 3D propagation
  const dirsByStation = new Map<string, Map<string, number>>()
  const azByPair = new Map<string, number>()
  const slopeByPair = new Map<string, Terrestrial3dObservationInput>()
  const zenithByPair = new Map<string, Terrestrial3dObservationInput>()
  const hDistByPair = new Map<string, number>()
  const dhByPair = new Map<string, Array<{ to: string; dh: number }>>()

  for (const o of terrestrial) {
    if (o.type === 'direction') {
      if (!dirsByStation.has(o.station)) dirsByStation.set(o.station, new Map())
      dirsByStation.get(o.station)!.set(o.target, wrapPositiveRad(o.value))
    } else if (o.type === 'azimuth') {
      azByPair.set(`${o.station}::${o.target}`, wrapPositiveRad(o.value))
    } else if (o.type === 'slope-distance') {
      slopeByPair.set(`${o.station}::${o.target}`, o)
    } else if (o.type === 'zenith') {
      zenithByPair.set(`${o.station}::${o.target}`, o)
    } else if (o.type === 'horizontal-distance') {
      hDistByPair.set(`${o.station}::${o.target}`, o.value)
      hDistByPair.set(`${o.target}::${o.station}`, o.value)
    } else if (o.type === 'height-diff') {
      if (!dhByPair.has(o.station)) dhByPair.set(o.station, [])
      if (!dhByPair.has(o.target)) dhByPair.set(o.target, [])
      dhByPair.get(o.station)!.push({ to: o.target, dh: o.value })
      dhByPair.get(o.target)!.push({ to: o.station, dh: -o.value })
    }
  }

  for (let round = 0; round < 32 && coords.size < allIds.size; round += 1) {
    let progress = false

    // 1. GNSS 3D vector propagation
    for (const b of gnssPrepared) {
      const pFrom = coords.get(b.from)
      const pTo = coords.get(b.to)
      if (pFrom && !pTo) {
        coords.set(b.to, { x: pFrom.x + b.dx, y: pFrom.y + b.dy, z: pFrom.z + b.dz })
        progress = true
      } else if (pTo && !pFrom) {
        coords.set(b.from, { x: pTo.x - b.dx, y: pTo.y - b.dy, z: pTo.z - b.dz })
        progress = true
      }
    }

    // 2. Terrestrial polar 3D radiation from oriented stations or fixed azimuths
    for (const [st, pS] of [...coords.entries()]) {
      // Compute station orientation if at least one direction target is known
      const dirs = dirsByStation.get(st)
      let omega: number | undefined
      if (dirs) {
        for (const [tgt, dVal] of dirs) {
          const pT = coords.get(tgt)
          if (pT && Math.hypot(pT.x - pS.x, pT.y - pS.y) > 1e-6) {
            omega = wrapPositiveRad(Math.atan2(pT.y - pS.y, pT.x - pS.x) - dVal)
            break
          }
          const fixedAz = azByPair.get(`${st}::${tgt}`)
          if (fixedAz !== undefined) {
            omega = wrapPositiveRad(fixedAz - dVal)
            break
          }
        }
      }

      const candidates = new Set<string>()
      if (dirs) for (const t of dirs.keys()) candidates.add(t)
      for (const o of terrestrial) if (o.station === st) candidates.add(o.target)

      for (const tgt of candidates) {
        if (coords.has(tgt)) continue
        let az = azByPair.get(`${st}::${tgt}`)
        if (az === undefined && omega !== undefined && dirs?.has(tgt)) {
          az = wrapPositiveRad(omega + dirs.get(tgt)!)
        }
        if (az === undefined) continue
        const sdObs = slopeByPair.get(`${st}::${tgt}`)
        const zenObs = zenithByPair.get(`${st}::${tgt}`)
        const hDist = hDistByPair.get(`${st}::${tgt}`)
        if (sdObs && zenObs) {
          const H = sdObs.value * Math.abs(Math.sin(zenObs.value))
          const R = zenObs.earthRadiusM ?? DEFAULT_EARTH_RADIUS_M
          const k = zenObs.refractionK ?? DEFAULT_REFRACTION_K
          const dz =
            sdObs.value * Math.cos(zenObs.value) +
            ((1 - k) / (2 * R)) * H * H +
            (zenObs.instrumentHeightM ?? sdObs.instrumentHeightM ?? 0) -
            (zenObs.targetHeightM ?? sdObs.targetHeightM ?? 0)
          coords.set(tgt, {
            x: pS.x + H * Math.cos(az),
            y: pS.y + H * Math.sin(az),
            z: pS.z + dz
          })
          progress = true
        } else if (hDist !== undefined) {
          const dhEdge = dhByPair.get(st)?.find((e) => e.to === tgt)
          coords.set(tgt, {
            x: pS.x + hDist * Math.cos(az),
            y: pS.y + hDist * Math.sin(az),
            z: pS.z + (dhEdge?.dh ?? 0)
          })
          progress = true
        }
      }
    }

    if (!progress) break
  }

  for (const id of allIds) {
    if (!coords.has(id)) coords.set(id, { x: 1_000, y: 1_000, z: 100 })
  }
  return coords
}

/**
 * Rigorous 3D Combined Terrestrial + GNSS Control Network Least-Squares Solver.
 */
export function solveCombined3dNetwork(options: Combined3dAdjustmentOptions): Combined3dAdjustmentSolution {
  const ellipsoid = options.ellipsoid ?? 'CGCS2000'
  const coordinateFrame = options.coordinateFrame ?? 'NEU'
  const terrestrial = (options.terrestrialObservations ?? []).filter((o) => !o.disabled)
  const rawBaselines = (options.gnssBaselines ?? []).filter((b) => !b.disabled)
  const datumMode = options.datumMode ?? (options.knownPoints.length >= 1 ? 'fixed-3d' : 'free-3d')
  const maxIterations = options.maxIterations ?? 30
  const convTol = options.convergenceTolerance ?? 1e-8
  const alpha0 = options.alpha0 ?? 0.001
  const beta0 = options.beta0 ?? 0.80
  const globalAlpha = options.globalAlpha ?? 0.05

  // 1. Run GNSS Field QA (loops + repeat baselines) on raw baselines whenever GNSS baselines exist
  let gnssQa: Combined3dAdjustmentSolution['gnssQa']
  if (rawBaselines.length > 0) {
    const grade = options.gnssGrade ?? 'C'
    const loops = checkGnssLoops(rawBaselines, grade, options.explicitLoops)
    const repeatBaselines = checkGnssRepeatBaselines(rawBaselines, grade)
    gnssQa = {
      grade,
      loops,
      repeatBaselines,
      allLoopsPassed: loops.every((l) => l.passed),
      allRepeatsPassed: repeatBaselines.every((r) => r.passed)
    }
  }

  // 2. Prepare GNSS baselines in the active adjustment frame (converting ECEF -> NEU if needed)
  type PreparedGnssBaseline = {
    id: string
    from: string
    to: string
    dx: number
    dy: number
    dz: number
    covarianceM2: Matrix
    lowerCholM: Matrix
  }
  const gnssPrepared: PreparedGnssBaseline[] = []
  for (const b of rawBaselines) {
    let cov = normalizeCovariance3x3(b.covariance)
    if (!cov) throw new Error(`GNSS baseline ${b.id} has invalid 3x3 covariance`)
    let dx = b.dx
    let dy = b.dy
    let dz = b.dz
    const baselineFrame = b.frame ?? coordinateFrame
    if (coordinateFrame === 'NEU' && baselineFrame === 'ECEF') {
      if (!options.originBlh) {
        throw new Error(`GNSS baseline ${b.id} is in ECEF frame; originBlh is required to rotate into NEU`)
      }
      const R = ecefToNeuRotation(options.originBlh.latDeg, options.originBlh.lonDeg)
      const neu = ecefDeltaToNeu({ x: dx, y: dy, z: dz }, options.originBlh)
      dx = neu.n
      dy = neu.e
      dz = neu.u
      cov = transformCovariance3x3(R, cov)
    } else if (coordinateFrame === 'ECEF' && baselineFrame === 'NEU') {
      if (!options.originBlh) {
        throw new Error(`GNSS baseline ${b.id} is in NEU frame; originBlh is required to rotate into ECEF`)
      }
      const Rt = surveyMatrix.transpose(ecefToNeuRotation(options.originBlh.latDeg, options.originBlh.lonDeg))
      const ecef = neuDeltaToEcef({ n: dx, e: dy, u: dz }, options.originBlh)
      dx = ecef.x
      dy = ecef.y
      dz = ecef.z
      cov = transformCovariance3x3(Rt, cov)
    }
    const lower = choleskyDecompose(cov)
    if (!lower) {
      throw new Error(`GNSS baseline ${b.id} 3x3 covariance is not symmetric positive definite`)
    }
    gnssPrepared.push({ id: b.id, from: b.from, to: b.to, dx, dy, dz, covarianceM2: cov, lowerCholM: lower })
  }

  // 3. Collect points & resolve axis constraints
  const approxMap = compute3dApproximateCoords(options.knownPoints, options.seedCoordinates, terrestrial, gnssPrepared)
  const knownById = new Map(options.knownPoints.map((k) => [k.id, k]))
  const allIds: string[] = []
  const seen = new Set<string>()
  const addId = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id)
      allIds.push(id)
    }
  }
  for (const k of options.knownPoints) addId(k.id)
  for (const o of terrestrial) {
    addId(o.station)
    addId(o.target)
  }
  for (const b of gnssPrepared) {
    addId(b.from)
    addId(b.to)
  }

  const fixedAxesByPoint = new Map<string, 'XYZ' | 'XY' | 'Z' | 'NONE'>()
  for (const id of allIds) {
    const kp = knownById.get(id)
    if (!kp || datumMode === 'free-3d') {
      fixedAxesByPoint.set(id, 'NONE')
    } else if (datumMode === 'constrained-2d') {
      fixedAxesByPoint.set(id, kp.fixedAxes ?? 'XY')
    } else {
      fixedAxesByPoint.set(id, kp.fixedAxes ?? 'XYZ')
    }
  }

  // Assign unknown parameter indices per axis + station orientations
  type PointParamIdx = { x?: number; y?: number; z?: number }
  const ptParamIdx = new Map<string, PointParamIdx>()
  let paramCursor = 0
  let unknownPointCount = 0
  for (const id of allIds) {
    const fixed = fixedAxesByPoint.get(id)!
    const idx: PointParamIdx = {}
    if (fixed !== 'XYZ' && fixed !== 'XY') {
      idx.x = paramCursor++
      idx.y = paramCursor++
    }
    if (fixed !== 'XYZ' && fixed !== 'Z') {
      idx.z = paramCursor++
    }
    if (idx.x !== undefined || idx.y !== undefined || idx.z !== undefined) unknownPointCount += 1
    ptParamIdx.set(id, idx)
  }

  const directionStations = [...new Set(terrestrial.filter((o) => o.type === 'direction').map((o) => o.station))]
  const oriIdx = new Map<string, number>()
  for (const st of directionStations) oriIdx.set(st, paramCursor++)
  const u = paramCursor

  // Initialize parameter vector x (metres for coords, radians for station orientations)
  const x = new Array<number>(u).fill(0)
  for (const id of allIds) {
    const pIdx = ptParamIdx.get(id)!
    const seed = approxMap.get(id)!
    if (pIdx.x !== undefined) x[pIdx.x] = seed.x
    if (pIdx.y !== undefined) x[pIdx.y] = seed.y
    if (pIdx.z !== undefined) x[pIdx.z] = seed.z
  }
  const getPt = (id: string, vec: readonly number[]): { x: number; y: number; z: number } => {
    const idx = ptParamIdx.get(id)
    const base = knownById.get(id) ?? approxMap.get(id)!
    return {
      x: idx?.x !== undefined ? vec[idx.x]! : base.x,
      y: idx?.y !== undefined ? vec[idx.y]! : base.y,
      z: idx?.z !== undefined ? vec[idx.z]! : base.z
    }
  }
  for (const st of directionStations) {
    const firstDir = terrestrial.find((o) => o.type === 'direction' && o.station === st)!
    const pS = getPt(st, x)
    const pT = getPt(firstDir.target, x)
    x[oriIdx.get(st)!] = wrapPositiveRad(Math.atan2(pT.y - pS.y, pT.x - pS.x) - firstDir.value)
  }

  // Group variance scale factors (for optional exact Multi-Group HVCE)
  type GroupKey = 'direction' | 'azimuth' | 'horizontal-distance' | 'slope-distance' | 'zenith' | 'height-diff' | 'gnss'
  const groupVarianceScales: Record<GroupKey, number> = {
    direction: 1,
    azimuth: 1,
    'horizontal-distance': 1,
    'slope-distance': 1,
    zenith: 1,
    'height-diff': 1,
    gnss: 1
  }

  const activeGroupsSet = new Set<GroupKey>()
  for (const o of terrestrial) activeGroupsSet.add(o.type)
  if (gnssPrepared.length > 0) activeGroupsSet.add('gnss')
  const activeGroupList = [...activeGroupsSet]

  // Build whitened linear system: every row is normalized to unit prior variance (sigma = 1)
  type ScalarEqMeta = {
    id: string
    group: GroupKey
    station: string
    target: string
    observedValue: number
    unit: 'arcsec' | 'mm'
    /** Factor converting whitened residual back to physical arcsec or mm. */
    displayScale: number
    priorSigmaDisplay: number
    gnssBlockIndex?: number
    gnssComponent?: 0 | 1 | 2
  }

  const buildWhitenedSystem = (
    vec: readonly number[]
  ): {
    A: number[][]
    l: number[]
    metas: ScalarEqMeta[]
    rawGnssMisclosuresM: Array<[number, number, number]>
    rawGnssDesigns: Matrix[]
    valid: boolean
  } => {
    const A: number[][] = []
    const l: number[] = []
    const metas: ScalarEqMeta[] = []
    const rawGnssMisclosuresM: Array<[number, number, number]> = []
    const rawGnssDesigns: Matrix[] = []
    let valid = true

    const addCoord = (row: number[], id: string, cx: number, cy: number, cz: number): void => {
      const idx = ptParamIdx.get(id)
      if (!idx) return
      if (idx.x !== undefined) row[idx.x]! += cx
      if (idx.y !== undefined) row[idx.y]! += cy
      if (idx.z !== undefined) row[idx.z]! += cz
    }

    for (const o of terrestrial) {
      const pS = getPt(o.station, vec)
      const pT = getPt(o.target, vec)
      const dx = pT.x - pS.x
      const dy = pT.y - pS.y
      const h2 = dx * dx + dy * dy
      const H = Math.sqrt(h2)
      const hi = o.instrumentHeightM ?? 0
      const ht = o.targetHeightM ?? 0
      const dz = (pT.z + ht) - (pS.z + hi)
      const s2 = h2 + dz * dz
      const S = Math.sqrt(s2)
      const scale = Math.sqrt(groupVarianceScales[o.type])
      const sigDisplay = Math.max(1e-9, o.sigma) * scale
      const row = new Array<number>(u).fill(0)

      if (o.type === 'direction' || o.type === 'azimuth') {
        if (!(h2 > 1e-12)) { valid = false; break }
        const omega = o.type === 'direction' ? vec[oriIdx.get(o.station)!]! : 0
        const pred = Math.atan2(dy, dx) - omega
        const misArcSec = wrapSignedRad(o.value - pred) * RHO_ARCSEC
        const dXt = (-dy / h2) * RHO_ARCSEC / sigDisplay
        const dYt = (dx / h2) * RHO_ARCSEC / sigDisplay
        addCoord(row, o.station, -dXt, -dYt, 0)
        addCoord(row, o.target, dXt, dYt, 0)
        if (o.type === 'direction') row[oriIdx.get(o.station)!] = -RHO_ARCSEC / sigDisplay
        A.push(row)
        l.push(misArcSec / sigDisplay)
        metas.push({
          id: o.id,
          group: o.type,
          station: o.station,
          target: o.target,
          observedValue: o.value,
          unit: 'arcsec',
          displayScale: sigDisplay,
          priorSigmaDisplay: sigDisplay
        })
      } else if (o.type === 'horizontal-distance') {
        if (!(H > 1e-9)) { valid = false; break }
        const misMm = (o.value - H) * 1_000
        const cx = ((dx / H) * 1_000) / sigDisplay
        const cy = ((dy / H) * 1_000) / sigDisplay
        addCoord(row, o.station, -cx, -cy, 0)
        addCoord(row, o.target, cx, cy, 0)
        A.push(row)
        l.push(misMm / sigDisplay)
        metas.push({
          id: o.id,
          group: 'horizontal-distance',
          station: o.station,
          target: o.target,
          observedValue: o.value,
          unit: 'mm',
          displayScale: sigDisplay,
          priorSigmaDisplay: sigDisplay
        })
      } else if (o.type === 'slope-distance') {
        if (!(S > 1e-9)) { valid = false; break }
        const misMm = (o.value - S) * 1_000
        const cx = ((dx / S) * 1_000) / sigDisplay
        const cy = ((dy / S) * 1_000) / sigDisplay
        const cz = ((dz / S) * 1_000) / sigDisplay
        addCoord(row, o.station, -cx, -cy, -cz)
        addCoord(row, o.target, cx, cy, cz)
        A.push(row)
        l.push(misMm / sigDisplay)
        metas.push({
          id: o.id,
          group: 'slope-distance',
          station: o.station,
          target: o.target,
          observedValue: o.value,
          unit: 'mm',
          displayScale: sigDisplay,
          priorSigmaDisplay: sigDisplay
        })
      } else if (o.type === 'zenith') {
        if (!(H > 1e-9) || !(s2 > 1e-12)) { valid = false; break }
        const R = o.earthRadiusM ?? DEFAULT_EARTH_RADIUS_M
        const k = o.refractionK ?? DEFAULT_REFRACTION_K
        const curvRefrRad = ((1 - k) * H) / (2 * R)
        // Z_obs = atan2(H, dz) + (1 - k) * H / (2 * R)
        const pred = Math.atan2(H, dz) + curvRefrRad
        const misArcSec = wrapSignedRad(o.value - pred) * RHO_ARCSEC
        const dZdH = dz / s2 + (1 - k) / (2 * R)
        const dXt = (dZdH * (dx / H) * RHO_ARCSEC) / sigDisplay
        const dYt = (dZdH * (dy / H) * RHO_ARCSEC) / sigDisplay
        const dZt = ((-H / s2) * RHO_ARCSEC) / sigDisplay
        addCoord(row, o.station, -dXt, -dYt, -dZt)
        addCoord(row, o.target, dXt, dYt, dZt)
        A.push(row)
        l.push(misArcSec / sigDisplay)
        metas.push({
          id: o.id,
          group: 'zenith',
          station: o.station,
          target: o.target,
          observedValue: o.value,
          unit: 'arcsec',
          displayScale: sigDisplay,
          priorSigmaDisplay: sigDisplay
        })
      } else if (o.type === 'height-diff') {
        const pred = pT.z - pS.z
        const misMm = (o.value - pred) * 1_000
        const cz = 1_000 / sigDisplay
        addCoord(row, o.station, 0, 0, -cz)
        addCoord(row, o.target, 0, 0, cz)
        A.push(row)
        l.push(misMm / sigDisplay)
        metas.push({
          id: o.id,
          group: 'height-diff',
          station: o.station,
          target: o.target,
          observedValue: o.value,
          unit: 'mm',
          displayScale: sigDisplay,
          priorSigmaDisplay: sigDisplay
        })
      }
    }

    // Correlated 3D GNSS baselines whitened via exact Cholesky L^-1 (in metres -> scaled by sqrt(groupVar))
    const gnssScale = Math.sqrt(groupVarianceScales.gnss)
    const compLabels = coordinateFrame === 'NEU' ? ['N', 'E', 'U'] : ['X', 'Y', 'Z']
    for (let bi = 0; bi < gnssPrepared.length && valid; bi += 1) {
      const b = gnssPrepared[bi]!
      const pFrom = getPt(b.from, vec)
      const pTo = getPt(b.to, vec)
      const misM: [number, number, number] = [
        b.dx - (pTo.x - pFrom.x),
        b.dy - (pTo.y - pFrom.y),
        b.dz - (pTo.z - pFrom.z)
      ]
      const rawDesign: Matrix = Array.from({ length: 3 }, () => new Array<number>(u).fill(0))
      addCoord(rawDesign[0]!, b.from, -1, 0, 0)
      addCoord(rawDesign[0]!, b.to, 1, 0, 0)
      addCoord(rawDesign[1]!, b.from, 0, -1, 0)
      addCoord(rawDesign[1]!, b.to, 0, 1, 0)
      addCoord(rawDesign[2]!, b.from, 0, 0, -1)
      addCoord(rawDesign[2]!, b.to, 0, 0, 1)

      rawGnssMisclosuresM.push(misM)
      rawGnssDesigns.push(rawDesign)

      // Whiten L^-1 * rawDesign and L^-1 * misM (with gnssScale factor)
      const lowerScaled = b.lowerCholM.map((r) => r.map((v) => v * gnssScale))
      const whitenedMis = solveLowerTriangular(lowerScaled, misM)
      if (!whitenedMis) { valid = false; break }
      const whitenedRows: number[][] = Array.from({ length: 3 }, () => new Array<number>(u).fill(0))
      // Exploit sparsity: only columns touching b.from and b.to are nonzero!
      const activeCols = new Set<number>()
      const idxFrom = ptParamIdx.get(b.from)
      const idxTo = ptParamIdx.get(b.to)
      for (const idxObj of [idxFrom, idxTo]) {
        if (!idxObj) continue
        if (idxObj.x !== undefined) activeCols.add(idxObj.x)
        if (idxObj.y !== undefined) activeCols.add(idxObj.y)
        if (idxObj.z !== undefined) activeCols.add(idxObj.z)
      }
      for (const col of activeCols) {
        const solvedCol = solveLowerTriangular(lowerScaled, [rawDesign[0]![col]!, rawDesign[1]![col]!, rawDesign[2]![col]!])
        if (!solvedCol) { valid = false; break }
        whitenedRows[0]![col] = solvedCol[0]!
        whitenedRows[1]![col] = solvedCol[1]!
        whitenedRows[2]![col] = solvedCol[2]!
      }
      if (!valid) break
      const obsVals = [b.dx, b.dy, b.dz]
      for (let c = 0; c < 3; c += 1) {
        A.push(whitenedRows[c]!)
        l.push(whitenedMis[c]!)
        metas.push({
          id: `${b.id}:${compLabels[c]}`,
          group: 'gnss',
          station: b.from,
          target: b.to,
          observedValue: obsVals[c]!,
          unit: 'mm',
          displayScale: Math.sqrt(b.covarianceM2[c]![c]!) * gnssScale * 1_000,
          priorSigmaDisplay: Math.sqrt(b.covarianceM2[c]![c]!) * gnssScale * 1_000,
          gnssBlockIndex: bi,
          gnssComponent: c as 0 | 1 | 2
        })
      }
    }

    return { A, l, metas, rawGnssMisclosuresM, rawGnssDesigns, valid }
  }

  const evalObjective = (vec: readonly number[]): number => {
    const sys = buildWhitenedSystem(vec)
    if (!sys.valid) return Number.POSITIVE_INFINITY
    let sum = 0
    for (let i = 0; i < sys.l.length; i += 1) {
      const v = sys.l[i]!
      if (!Number.isFinite(v)) return Number.POSITIVE_INFINITY
      sum += v * v
    }
    return sum
  }

  // Detect exact nullspace vectors in free-3d mode by checking ||N g_k|| / (||N|| ||g_k||)
  const buildExact3dNullspace = (N: Matrix, vec: readonly number[]): { basis: number[][]; maxResidual: number } => {
    if (datumMode !== 'free-3d' || u === 0) return { basis: [], maxResidual: 0 }
    let cx = 0
    let cy = 0
    let cz = 0
    for (const id of allIds) {
      const p = getPt(id, vec)
      cx += p.x
      cy += p.y
      cz += p.z
    }
    const cnt = Math.max(1, allIds.length)
    cx /= cnt
    cy /= cnt
    cz /= cnt

    const gTx = new Array<number>(u).fill(0)
    const gTy = new Array<number>(u).fill(0)
    const gTz = new Array<number>(u).fill(0)
    const gRz = new Array<number>(u).fill(0)
    const gScale = new Array<number>(u).fill(0)
    for (const id of allIds) {
      const idx = ptParamIdx.get(id)!
      const p = getPt(id, vec)
      if (idx.x !== undefined) {
        gTx[idx.x] = 1
        gRz[idx.x] = -(p.y - cy)
        gScale[idx.x] = p.x - cx
      }
      if (idx.y !== undefined) {
        gTy[idx.y] = 1
        gRz[idx.y] = p.x - cx
        gScale[idx.y] = p.y - cy
      }
      if (idx.z !== undefined) {
        gTz[idx.z] = 1
        gScale[idx.z] = p.z - cz
      }
    }
    for (const st of directionStations) {
      gRz[oriIdx.get(st)!] = 1
    }

    let maxN = 0
    for (let i = 0; i < u; i += 1) {
      for (let j = 0; j < u; j += 1) {
        const av = Math.abs(N[i]![j]!)
        if (av > maxN) maxN = av
      }
    }

    const candidates = [gTx, gTy, gTz, gRz, gScale]
    const validNull: number[][] = []
    for (const cand of candidates) {
      const norm = Math.hypot(...cand)
      if (norm <= 1e-12) continue
      const unit = cand.map((v) => v / norm)
      let maxNg = 0
      for (let i = 0; i < u; i += 1) {
        let s = 0
        for (let j = 0; j < u; j += 1) s += N[i]![j]! * unit[j]!
        if (Math.abs(s) > maxNg) maxNg = Math.abs(s)
      }
      if (maxN === 0 || maxNg / maxN < 1e-6) {
        validNull.push(unit)
      }
    }

    const basis = orthonormalizeBasis(validNull)
    let maxRes = 0
    for (const g of basis) {
      for (let i = 0; i < u; i += 1) {
        let s = 0
        for (let j = 0; j < u; j += 1) s += N[i]![j]! * g[j]!
        const rel = maxN > 0 ? Math.abs(s) / maxN : 0
        if (rel > maxRes) maxRes = rel
      }
    }
    return { basis, maxResidual: maxRes }
  }

  let totalIters = 0
  let converged = false
  let finalA: number[][] = []
  let finalL: number[] = []
  let finalMetas: ScalarEqMeta[] = []
  let finalQxx: number[][] = []
  let finalVWhitened: number[] = []
  let finalRedundancies: number[] = []
  let finalDatumDefect = 0
  let finalNullspaceRes: number | undefined
  let finalRawGnssMis: Array<[number, number, number]> = []
  let finalRawGnssDesigns: Matrix[] = []
  let finalStep: number[] = new Array<number>(u).fill(0)
  let hvceSummary: Combined3dAdjustmentSolution['hvce']

  const outerLoops = options.enableHvce && activeGroupList.length >= 2 ? 12 : 1

  for (let outer = 0; outer < outerLoops; outer += 1) {
    let innerConverged = u === 0
    let lmLambda = 0
    const initialObj = evalObjective(x)
    let currentObj = initialObj

    const solveNormal = (
      A: number[][],
      l: number[],
      vec: readonly number[],
      lambda: number,
      needCov: boolean
    ): { ok: boolean; step: number[]; qxx?: number[][]; defect: number; nullRes?: number } => {
      if (u === 0) return { ok: true, step: [], qxx: [], defect: 0 }
      const N = Array.from({ length: u }, () => new Array<number>(u).fill(0))
      const rhs = new Array<number>(u).fill(0)
      for (let r = 0; r < A.length; r += 1) {
        const rowA = A[r]!
        const lr = l[r]!
        const nz: number[] = []
        for (let j = 0; j < u; j += 1) if (rowA[j] !== 0) nz.push(j)
        for (let a = 0; a < nz.length; a += 1) {
          const ia = nz[a]!
          const va = rowA[ia]!
          rhs[ia]! += va * lr
          for (let b = a; b < nz.length; b += 1) {
            const ib = nz[b]!
            const val = va * rowA[ib]!
            N[ia]![ib]! += val
            if (ia !== ib) N[ib]![ia]! += val
          }
        }
      }

      let G: number[][] = []
      let nullRes: number | undefined
      let gamma = 1
      if (datumMode === 'free-3d') {
        const ns = buildExact3dNullspace(N, vec)
        G = ns.basis
        nullRes = ns.maxResidual
        const posDiags: number[] = []
        for (let i = 0; i < u; i += 1) if (N[i]![i]! > 0) posDiags.push(N[i]![i]!)
        posDiags.sort((a, b) => a - b)
        gamma = posDiags.length > 0 ? Math.max(1, posDiags[Math.floor(posDiags.length / 2)]!) : 1
        for (const g of G) {
          for (let i = 0; i < u; i += 1) {
            for (let j = 0; j < u; j += 1) N[i]![j]! += gamma * g[i]! * g[j]!
          }
        }
      }

      if (lambda > 0) {
        for (let i = 0; i < u; i += 1) N[i]![i]! += lambda * Math.max(1e-6, Math.abs(N[i]![i]!))
      }

      const inv = surveyMatrix.invert(N).inverse
      if (!inv) return { ok: false, step: [], defect: G.length }

      const step = surveyMatrix.multiplyVector(inv, rhs)
      for (const g of G) {
        let dot = 0
        for (let i = 0; i < u; i += 1) dot += g[i]! * step[i]!
        for (let i = 0; i < u; i += 1) step[i]! -= dot * g[i]!
      }

      let qxx: number[][] | undefined
      if (needCov) {
        qxx = inv.map((row) => [...row])
        if (G.length > 0) {
          const invG = 1 / gamma
          for (const g of G) {
            for (let i = 0; i < u; i += 1) {
              for (let j = 0; j < u; j += 1) qxx[i]![j]! -= invG * g[i]! * g[j]!
            }
          }
        }
        for (let i = 0; i < u; i += 1) {
          for (let j = i + 1; j < u; j += 1) {
            const sym = 0.5 * (qxx[i]![j]! + qxx[j]![i]!)
            qxx[i]![j] = sym
            qxx[j]![i] = sym
          }
        }
      }
      return { ok: true, step, qxx, defect: G.length, nullRes }
    }

    for (let iter = 0; iter < maxIterations && u > 0; iter += 1) {
      totalIters += 1
      const sys = buildWhitenedSystem(x)
      if (!sys.valid) {
        innerConverged = false
        break
      }

      const attempt = solveNormal(sys.A, sys.l, x, lmLambda, false)
      let accepted = false
      if (attempt.ok) {
        const maxAbs = attempt.step.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
        if (maxAbs < convTol && lmLambda === 0) {
          for (let i = 0; i < u; i += 1) x[i]! += attempt.step[i]!
          currentObj = evalObjective(x)
          innerConverged = Number.isFinite(currentObj)
          accepted = true
          break
        }
        let stepScale = 1
        for (let bt = 0; bt <= 10; bt += 1) {
          const cand = x.map((v, i) => v + stepScale * attempt.step[i]!)
          const trialObj = evalObjective(cand)
          if (Number.isFinite(trialObj) && trialObj <= currentObj + 1e-11 * Math.max(1, currentObj)) {
            for (let i = 0; i < u; i += 1) x[i] = cand[i]!
            currentObj = trialObj
            accepted = true
            if (stepScale === 1) {
              if (maxAbs < convTol && lmLambda > 0) lmLambda = 0
              else lmLambda = lmLambda > 1e-9 ? lmLambda * 0.2 : 0
            }
            break
          }
          stepScale *= 0.5
        }
      }

      if (!accepted) {
        let trialLambda = lmLambda > 0 ? Math.max(1e-6, lmLambda * 10) : 1e-6
        for (let lmTry = 0; lmTry < 11; lmTry += 1) {
          const damped = solveNormal(sys.A, sys.l, x, trialLambda, false)
          if (damped.ok) {
            const cand = x.map((v, i) => v + damped.step[i]!)
            const trialObj = evalObjective(cand)
            if (Number.isFinite(trialObj) && trialObj < currentObj) {
              for (let i = 0; i < u; i += 1) x[i] = cand[i]!
              currentObj = trialObj
              lmLambda = trialLambda
              accepted = true
              break
            }
          }
          trialLambda *= 10
        }
      }

      if (!accepted) {
        innerConverged = false
        break
      }
    }

    const finalSys = buildWhitenedSystem(x)
    const finalSolved = finalSys.valid ? solveNormal(finalSys.A, finalSys.l, x, 0, true) : { ok: false, step: [], defect: 0 }
    if (!finalSolved.ok) {
      converged = false
      break
    }

    const finalObj = evalObjective(x)
    converged =
      innerConverged &&
      Number.isFinite(finalObj) &&
      (!Number.isFinite(initialObj) || finalObj <= initialObj + 1e-6 * Math.max(1, initialObj))

    finalA = finalSys.A
    finalL = finalSys.l
    finalMetas = finalSys.metas
    finalQxx = finalSolved.qxx ?? []
    finalDatumDefect = finalSolved.defect
    finalNullspaceRes = finalSolved.nullRes
    finalRawGnssMis = finalSys.rawGnssMisclosuresM
    finalRawGnssDesigns = finalSys.rawGnssDesigns
    finalStep = finalSolved.step

    const nEq = finalA.length
    finalVWhitened = new Array<number>(nEq).fill(0)
    finalRedundancies = new Array<number>(nEq).fill(0)
    for (let r = 0; r < nEq; r += 1) {
      const rowA = finalA[r]!
      let ax = 0
      const nz: number[] = []
      for (let j = 0; j < u; j += 1) {
        if (rowA[j] !== 0) {
          nz.push(j)
          ax += rowA[j]! * (finalStep[j] ?? 0)
        }
      }
      finalVWhitened[r] = ax - finalL[r]!
      let aQa = 0
      for (let a = 0; a < nz.length; a += 1) {
        const ia = nz[a]!
        aQa += rowA[ia]! * rowA[ia]! * (finalQxx[ia]?.[ia] ?? 0)
        for (let b = a + 1; b < nz.length; b += 1) {
          const ib = nz[b]!
          aQa += 2 * rowA[ia]! * rowA[ib]! * (finalQxx[ia]?.[ib] ?? 0)
        }
      }
      finalRedundancies[r] = Math.max(0, Math.min(1, 1 - aQa))
    }

    // Exact Multi-Group HVCE across active 3D observation groups
    if (options.enableHvce && activeGroupList.length >= 2 && finalQxx.length === u) {
      const groups = activeGroupList.map((g) => ({
        id: g,
        observationIndices: finalMetas.reduce<number[]>((acc, m, idx) => {
          if (m.group === g) acc.push(idx)
          return acc
        }, [])
      }))
      const step = computeExactHvceStep({
        groups,
        designMatrix: finalA,
        weights: new Array<number>(nEq).fill(1),
        residuals: finalVWhitened,
        qxx: finalQxx
      })
      let maxDiff = 0
      const nextVars: Record<string, number> = {}
      const nextStds: Record<string, number> = {}
      for (let k = 0; k < groups.length; k += 1) {
        const gKey = groups[k]!.id
        const factor = Math.max(0.05, Math.min(20, step.varianceFactors[k]!))
        maxDiff = Math.max(maxDiff, Math.abs(factor - 1))
        groupVarianceScales[gKey] *= factor
        nextVars[gKey] = groupVarianceScales[gKey]
        nextStds[gKey] = Math.sqrt(groupVarianceScales[gKey])
      }
      hvceSummary = {
        converged: maxDiff < 0.01,
        iterations: outer + 1,
        groupVariances: nextVars,
        groupStdDevs: nextStds,
        method: step.method
      }
      if (maxDiff < 0.01) break
    }
  }

  const nEq = finalA.length
  const dof = Math.max(0, nEq - (u - finalDatumDefect))
  let pvv = 0
  for (let i = 0; i < nEq; i += 1) pvv += finalVWhitened[i]! * finalVWhitened[i]!
  const sigma0 = dof > 0 ? Math.sqrt(pvv / dof) : 1.0
  const varianceFactor = sigma0 * sigma0

  // Statistical reliability suite on whitened unit-variance equations
  const relSuite = computeReliabilitySuite({
    observationIds: finalMetas.map((m) => m.id),
    residuals: finalVWhitened,
    priorSigmas: new Array<number>(nEq).fill(1.0),
    redundancies: finalRedundancies,
    dof,
    priorSigma0: 1.0,
    alpha0,
    beta0,
    globalAlpha
  })

  // Assemble adjusted 3D points + 3D error ellipsoids + optional BLH
  const pointsOut: Adjusted3dPoint[] = allIds.map((id) => {
    const fixedAxes = fixedAxesByPoint.get(id)!
    const approx = approxMap.get(id)!
    const pos = getPt(id, x)
    const idx = ptParamIdx.get(id)!
    const qBlock = (a?: number, b?: number): number => {
      if (a === undefined || b === undefined || finalQxx.length !== u) return 0
      return (finalQxx[a]?.[b] ?? 0) * varianceFactor
    }
    const cov3x3: Matrix = [
      [qBlock(idx.x, idx.x), qBlock(idx.x, idx.y), qBlock(idx.x, idx.z)],
      [qBlock(idx.y, idx.x), qBlock(idx.y, idx.y), qBlock(idx.y, idx.z)],
      [qBlock(idx.z, idx.x), qBlock(idx.z, idx.y), qBlock(idx.z, idx.z)]
    ]
    const mxMm = Math.sqrt(Math.max(0, cov3x3[0]![0]!)) * 1_000
    const myMm = Math.sqrt(Math.max(0, cov3x3[1]![1]!)) * 1_000
    const mzMm = Math.sqrt(Math.max(0, cov3x3[2]![2]!)) * 1_000
    const ell = compute3dErrorEllipsoid(cov3x3)

    let blh: GeodeticBlh | undefined
    if (coordinateFrame === 'ECEF') {
      blh = ecefToGeodetic({ x: pos.x, y: pos.y, z: pos.z }, ellipsoid)
    } else if (options.originBlh) {
      blh = neuToGeodetic({ n: pos.x, e: pos.y, u: pos.z }, options.originBlh, ellipsoid)
    }

    return {
      id,
      fixedAxes,
      approxX: approx.x,
      approxY: approx.y,
      approxZ: approx.z,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      dxMm: (pos.x - approx.x) * 1_000,
      dyMm: (pos.y - approx.y) * 1_000,
      dzMm: (pos.z - approx.z) * 1_000,
      mxMm,
      myMm,
      mzMm,
      m2dMm: Math.hypot(mxMm, myMm),
      m3dMm: Math.hypot(mxMm, myMm, mzMm),
      ellipsoid3d: ell,
      ...(blh ? { blh } : {})
    }
  })

  const stationOrientations = directionStations.map((st) => {
    const idx = oriIdx.get(st)!
    const q = Math.max(0, (finalQxx[idx]?.[idx] ?? 0) * varianceFactor)
    return {
      stationId: st,
      orientationRad: wrapPositiveRad(x[idx] ?? 0),
      sigmaArcSec: Math.sqrt(q) * RHO_ARCSEC
    }
  })

  // Assemble physical observation residuals & reliability metrics
  const observationsOut: Adjusted3dObservation[] = finalMetas.map((meta, i) => {
    const metric = relSuite.observations[i]!
    let physicalResidual: number
    if (meta.gnssBlockIndex !== undefined && meta.gnssComponent !== undefined) {
      const bi = meta.gnssBlockIndex
      const c = meta.gnssComponent
      const rowRaw = finalRawGnssDesigns[bi]![c]!
      let ax = 0
      for (let j = 0; j < u; j += 1) ax += rowRaw[j]! * (finalStep[j] ?? 0)
      physicalResidual = (ax - finalRawGnssMis[bi]![c]!) * 1_000 // mm!
    } else {
      physicalResidual = finalVWhitened[i]! * meta.displayScale
    }
    const adjustedValue =
      meta.unit === 'mm'
        ? meta.observedValue + physicalResidual / 1_000
        : meta.group === 'zenith'
          ? meta.observedValue + physicalResidual / RHO_ARCSEC
          : wrapPositiveRad(meta.observedValue + physicalResidual / RHO_ARCSEC)

    return {
      id: meta.id,
      group: meta.group,
      station: meta.station,
      target: meta.target,
      observedValue: meta.observedValue,
      adjustedValue,
      residual: physicalResidual,
      unit: meta.unit,
      priorSigma: meta.priorSigmaDisplay,
      redundancy: metric.redundancy,
      baardaW: metric.absW,
      mdb: Number.isFinite(metric.mdb) ? metric.mdb * meta.displayScale : 0,
      bnr: Number.isFinite(metric.bnr) ? metric.bnr : 0,
      tauStatistic: metric.tauStatistic,
      outlier: metric.baardaFlagged
    }
  })

  return {
    converged: converged && finalQxx.length === u,
    datumMode,
    coordinateFrame,
    iterations: totalIters,
    observationEquationCount: nEq,
    unknownParameterCount: u,
    unknownPointCount,
    stationOrientationCount: directionStations.length,
    datumDefect: finalDatumDefect,
    degreesOfFreedom: dof,
    pvv,
    sigma0,
    ...(finalNullspaceRes !== undefined ? { nullspaceVerifiedMaxResidual: finalNullspaceRes } : {}),
    ...(hvceSummary ? { hvce: hvceSummary } : {}),
    ...(gnssQa ? { gnssQa } : {}),
    points: pointsOut,
    stationOrientations,
    observations: observationsOut,
    statisticalTests: {
      bMethod: relSuite.bMethod,
      globalChi2: relSuite.globalChi2,
      popeTau: relSuite.popeTau,
      meanRedundancy: relSuite.meanRedundancy,
      minRedundancy: relSuite.minRedundancy,
      flaggedByBaarda: relSuite.flaggedByBaarda,
      flaggedByPope: relSuite.flaggedByPope
    }
  }
}
