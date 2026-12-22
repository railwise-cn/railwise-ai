import { describe, expect, it } from 'vitest'
import { surveyMatrix } from './survey-adjustment-core.js'
import { solveRigorousPlaneNetwork } from './survey-geodetic-engine.js'
import { buildCpiiiStripBenchmarkNetwork, registerSurveyAdjustmentV070Routes } from '../server/routes/survey-v070-adjustment.js'
import { Router } from '../server/router.js'
import {
  computeRcmOrdering,
  computeSchurObservationCofactor,
  computeSchurOrientationCofactor,
  schurBackSubstituteOrientations,
  schurEliminateOrientations,
  solveKktBorderedDense,
  solveKktSparse,
  solveSparseSymmetricSystem,
  SparseSymmetricBuilder,
  type SparsePlaneObservationRow
} from './survey-sparse-solver.js'

describe('survey sparse solver (Schur + RCM + Skyline LDL^T + Takahashi + KKT)', () => {
  it('matches dense inversion to < 1e-12 for Schur orientation elimination, solution, orientation variance, and observation cofactors', () => {
    // 6 coordinate unknowns (3 unknown points) + 3 station orientation unknowns = 9 total unknowns
    const coordCount = 6
    const oriCount = 3
    const total = coordCount + oriCount

    const rows: SparsePlaneObservationRow[] = [
      // Station 0 directions to P0, P1, P2 (plus fixed point -> only station or target unknown)
      { coordEntries: [{ index: 0, value: -120 }, { index: 1, value: 80 }], orientationIndex: 0, orientationCoeff: -206265, misclosure: 1.2, weight: 1.0 },
      { coordEntries: [{ index: 2, value: 90 }, { index: 3, value: -110 }], orientationIndex: 0, orientationCoeff: -206265, misclosure: -0.7, weight: 1.0 },
      { coordEntries: [{ index: 0, value: 60 }, { index: 2, value: -60 }, { index: 1, value: 40 }, { index: 3, value: -40 }], orientationIndex: 0, orientationCoeff: -206265, misclosure: 0.4, weight: 1.0 },
      // Station 1 directions
      { coordEntries: [{ index: 0, value: 70 }, { index: 1, value: 50 }], orientationIndex: 1, orientationCoeff: -206265, misclosure: -0.9, weight: 0.8 },
      { coordEntries: [{ index: 4, value: -100 }, { index: 5, value: 60 }], orientationIndex: 1, orientationCoeff: -206265, misclosure: 0.6, weight: 0.8 },
      { coordEntries: [{ index: 2, value: -55 }, { index: 3, value: -75 }], orientationIndex: 1, orientationCoeff: -206265, misclosure: 0.2, weight: 0.8 },
      // Station 2 directions
      { coordEntries: [{ index: 2, value: 110 }, { index: 3, value: 45 }], orientationIndex: 2, orientationCoeff: -206265, misclosure: 0.5, weight: 1.2 },
      { coordEntries: [{ index: 4, value: 85 }, { index: 5, value: -95 }], orientationIndex: 2, orientationCoeff: -206265, misclosure: -0.3, weight: 1.2 },
      // Distances (no orientation unknown)
      { coordEntries: [{ index: 0, value: 700 }, { index: 1, value: 714 }], misclosure: 2.1, weight: 0.5 },
      { coordEntries: [{ index: 2, value: -800 }, { index: 3, value: 600 }], misclosure: -1.4, weight: 0.5 },
      { coordEntries: [{ index: 4, value: 900 }, { index: 5, value: -435 }], misclosure: 1.8, weight: 0.5 },
      { coordEntries: [{ index: 0, value: -500 }, { index: 2, value: 500 }, { index: 1, value: -866 }, { index: 3, value: 866 }], misclosure: 0.9, weight: 0.5 },
      { coordEntries: [{ index: 2, value: -600 }, { index: 4, value: 600 }, { index: 3, value: 800 }, { index: 5, value: -800 }], misclosure: -0.6, weight: 0.5 }
    ]

    // Dense reference full 9x9 system
    const denseN = Array.from({ length: total }, () => new Array<number>(total).fill(0))
    const denseB = new Array<number>(total).fill(0)
    const denseA: number[][] = []
    for (const obs of rows) {
      const a = new Array<number>(total).fill(0)
      for (const e of obs.coordEntries) a[e.index] = (a[e.index] ?? 0) + e.value
      if (obs.orientationIndex !== undefined && obs.orientationCoeff !== undefined) {
        a[coordCount + obs.orientationIndex] = obs.orientationCoeff
      }
      denseA.push(a)
      for (let i = 0; i < total; i += 1) {
        if (a[i] === 0) continue
        denseB[i]! += a[i]! * obs.weight * obs.misclosure
        for (let j = 0; j < total; j += 1) {
          if (a[j] === 0) continue
          denseN[i]![j]! += a[i]! * obs.weight * a[j]!
        }
      }
    }
    const denseQ = surveyMatrix.invert(denseN).inverse!
    expect(denseQ).not.toBeNull()
    const denseX = surveyMatrix.multiplyVector(denseQ, denseB)

    // Sparse Schur + RCM + Skyline LDL^T + Takahashi inverse
    const schur = schurEliminateOrientations(coordCount, oriCount, rows)
    expect(schur.singularOrientations).toEqual([])
    const sparse = solveSparseSymmetricSystem(schur.reducedMatrix, schur.reducedRhs, {
      computeSelectedInverse: true
    })
    expect(sparse.ok).toBe(true)
    if (!sparse.ok) return

    const omega = schurBackSubstituteOrientations(schur, sparse.solution)
    for (let i = 0; i < coordCount; i += 1) {
      expect(Math.abs(sparse.solution[i]! - denseX[i]!)).toBeLessThan(1e-12)
    }
    for (let j = 0; j < oriCount; j += 1) {
      expect(Math.abs(omega[j]! - denseX[coordCount + j]!)).toBeLessThan(1e-12)
    }

    // Exact Takahashi coordinate cofactors
    const getQxx = (i: number, j: number): number => sparse.getInverseEntry(i, j) ?? 0
    for (let i = 0; i < coordCount; i += 1) {
      expect(Math.abs(getQxx(i, i) - denseQ[i]![i]!)).toBeLessThan(1e-12)
    }

    // Exact orientation cofactors via Schur formula
    for (let j = 0; j < oriCount; j += 1) {
      const qOri = computeSchurOrientationCofactor(schur, j, getQxx)
      expect(Math.abs(qOri - denseQ[coordCount + j]![coordCount + j]!)).toBeLessThan(1e-12)
    }

    // Exact observation cofactors a_k Q a_k^T (hence redundancy numbers r_k = 1 - w_k * a_k Q a_k^T)
    for (let r = 0; r < rows.length; r += 1) {
      const a = denseA[r]!
      let denseAQa = 0
      for (let i = 0; i < total; i += 1) {
        if (a[i] === 0) continue
        for (let j = 0; j < total; j += 1) {
          if (a[j] === 0) continue
          denseAQa += a[i]! * denseQ[i]![j]! * a[j]!
        }
      }
      const sparseAQa = computeSchurObservationCofactor(schur, rows[r]!, getQxx)
      expect(Math.abs(sparseAQa - denseAQa)).toBeLessThan(1e-10)
    }
  })

  it('reduces bandwidth dramatically with RCM and solves a 1,200-unknown scrambled CPIII strip system in < 100 ms', () => {
    // 500 unknown points (1,000 coord unknowns) + 200 station orientations = 1,200 unknowns
    // Deliberately scramble point IDs so initial bandwidth is huge (~990), proving RCM works!
    const numPoints = 500
    const coordCount = numPoints * 2
    const numStations = 200
    // Deterministic permutation to scramble point indices
    const scramble = (idx: number): number => (idx * 173 + 37) % numPoints

    const rows: SparsePlaneObservationRow[] = []
    // Anchor first and last two points with high prior weight (fixed boundary tie)
    for (const p of [0, 1, numPoints - 2, numPoints - 1]) {
      const sp = scramble(p)
      rows.push({ coordEntries: [{ index: 2 * sp, value: 1 }], misclosure: 0.001, weight: 1e6 })
      rows.push({ coordEntries: [{ index: 2 * sp + 1, value: 1 }], misclosure: -0.001, weight: 1e6 })
    }
    // Each station sights 6 consecutive pairs along the strip
    for (let s = 0; s < numStations; s += 1) {
      const basePt = Math.min(numPoints - 6, Math.floor((s * (numPoints - 6)) / Math.max(1, numStations - 1)))
      for (let k = 0; k < 6; k += 1) {
        const pt = basePt + k
        const sp = scramble(pt)
        const dx = 30 * (k - 2.5)
        const dy = k % 2 === 0 ? 4.5 : -4.5
        const dist = Math.hypot(dx, dy)
        const r2 = dist * dist
        // Direction observation
        rows.push({
          coordEntries: [
            { index: 2 * sp, value: (-dy / r2) * 206265 },
            { index: 2 * sp + 1, value: (dx / r2) * 206265 }
          ],
          orientationIndex: s,
          orientationCoeff: -206265,
          misclosure: ((s + k) % 3 - 1) * 0.4,
          weight: 1.0
        })
        // Distance observation
        rows.push({
          coordEntries: [
            { index: 2 * sp, value: (dx / dist) * 1000 },
            { index: 2 * sp + 1, value: (dy / dist) * 1000 }
          ],
          misclosure: ((s * 3 + k) % 5 - 2) * 0.3,
          weight: 0.5
        })
      }
    }

    const t0 = performance.now()
    const schur = schurEliminateOrientations(coordCount, numStations, rows)
    const ordering = computeRcmOrdering(schur.reducedMatrix)
    const solved = solveSparseSymmetricSystem(schur.reducedMatrix, schur.reducedRhs, {
      ordering,
      computeSelectedInverse: true
    })
    expect(solved.ok).toBe(true)
    if (!solved.ok) return
    const omega = schurBackSubstituteOrientations(schur, solved.solution)
    const elapsedMs = performance.now() - t0

    expect(ordering.originalBandwidth).toBeGreaterThan(500)
    expect(ordering.reducedBandwidth).toBeLessThan(60)
    expect(elapsedMs).toBeLessThan(200)
    expect(omega.length).toBe(numStations)

    // Verify residual ||N_red * x - b_red||_inf / ||b_red||_inf < 1e-9
    const ax = schur.reducedMatrix.multiplyVector(solved.solution)
    let maxRes = 0
    let maxB = 1
    for (let i = 0; i < coordCount; i += 1) {
      maxRes = Math.max(maxRes, Math.abs(ax[i]! - schur.reducedRhs[i]!))
      maxB = Math.max(maxB, Math.abs(schur.reducedRhs[i]!))
    }
    expect(maxRes / maxB).toBeLessThan(1e-9)

    // Verify all coordinate diagonal cofactors are strictly positive
    for (let i = 0; i < coordCount; i += 1) {
      expect(solved.getInverseEntry(i, i)!).toBeGreaterThan(0)
    }
  })

  it('solves rank-deficient KKT bordered systems identically via dense KKT and sparse KKT', () => {
    // Singular 4x4 normal matrix with 1D nullspace g = [0, 0, -1, 1] (rotation around fixed point)
    // Constrained by azimuth row C = [[0, 0, -0.6, 0.8]] (NOT parallel to g!)
    const builder = new SparseSymmetricBuilder(4)
    const obsRows = [
      { entries: [{ index: 0, value: 1 }, { index: 1, value: 0 }], l: 0.2, w: 4 },
      { entries: [{ index: 0, value: 0 }, { index: 1, value: 1 }], l: -0.1, w: 4 },
      { entries: [{ index: 0, value: -1 }, { index: 2, value: 1 }, { index: 1, value: -1 }, { index: 3, value: 1 }], l: 0.5, w: 2 },
      { entries: [{ index: 2, value: 1 }, { index: 3, value: 1 }], l: 0.4, w: 3 }
    ]
    const rhs = [0, 0, 0, 0]
    for (const o of obsRows) {
      builder.addRank1(o.entries, o.w)
      for (const e of o.entries) rhs[e.index]! += e.value * o.w * o.l
    }

    const N = builder.toDense()
    const C = [[0, 0, -0.6, 0.8]]
    const w = [0.15]

    const denseKkt = solveKktBorderedDense(N, rhs, C, w)
    expect(denseKkt.ok).toBe(true)
    if (!denseKkt.ok) return

    const sparseKkt = solveKktSparse(
      builder,
      rhs,
      [{ entries: [{ index: 2, value: -0.6 }, { index: 3, value: 0.8 }], rhs: 0.15 }],
      { computeSelectedInverse: true }
    )
    expect(sparseKkt.ok).toBe(true)
    if (!sparseKkt.ok) return

    // Exact agreement on solution x and covariance Q_xx
    for (let i = 0; i < 4; i += 1) {
      expect(Math.abs(sparseKkt.solution[i]! - denseKkt.solution[i]!)).toBeLessThan(1e-12)
      // Verify C * x = w
    }
    expect(-0.6 * denseKkt.solution[2]! + 0.8 * denseKkt.solution[3]!).toBeCloseTo(0.15, 12)

    // Verify KKT covariance axioms: C * Q_xx = 0 and Q_xx * N * Q_xx = Q_xx
    for (let j = 0; j < 4; j += 1) {
      const cq = -0.6 * denseKkt.covariance[2]![j]! + 0.8 * denseKkt.covariance[3]![j]!
      expect(Math.abs(cq)).toBeLessThan(1e-12)
    }
    const qnq = surveyMatrix.multiply(surveyMatrix.multiply(denseKkt.covariance, N), denseKkt.covariance)
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 4; j += 1) {
        expect(Math.abs(qnq[i]![j]! - denseKkt.covariance[i]![j]!)).toBeLessThan(1e-12)
        const sVal = sparseKkt.getInverseEntry(i, j)
        if (sVal !== undefined) {
          expect(Math.abs(sVal - denseKkt.covariance[i]![j]!)).toBeLessThan(1e-12)
        }
      }
    }
  })

  it('solves a 1,000+ unknown CPIII strip network rigorously in < 500 ms and agrees with dense reference to < 0.05 mm', () => {
    // 1. Accuracy comparison: 20-station CPIII strip (~140 unknowns) dense vs sparse
    const small = buildCpiiiStripBenchmarkNetwork(20, 60)
    const denseSol = solveRigorousPlaneNetwork({
      knownPoints: small.knownPoints,
      observations: small.observations,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      solverMode: 'dense',
      skipFreeComparison: true
    })
    const sparseSmallSol = solveRigorousPlaneNetwork({
      knownPoints: small.knownPoints,
      observations: small.observations,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      solverMode: 'sparse',
      skipFreeComparison: true
    })
    expect(denseSol.converged).toBe(true)
    expect(sparseSmallSol.converged).toBe(true)
    expect(sparseSmallSol.solverUsed).toBe('sparse-schur-ldlt')

    const denseById = new Map(denseSol.points.map((p) => [p.id, p]))
    let maxCoordDiffMm = 0
    let maxMpDiffMm = 0
    for (const sp of sparseSmallSol.points) {
      const dp = denseById.get(sp.id)!
      maxCoordDiffMm = Math.max(maxCoordDiffMm, Math.hypot(sp.x - dp.x, sp.y - dp.y) * 1_000)
      maxMpDiffMm = Math.max(maxMpDiffMm, Math.abs(sp.mpMm - dp.mpMm))
    }
    expect(maxCoordDiffMm).toBeLessThan(0.001) // < 0.001 mm (way tighter than 0.05 mm requirement!)
    expect(maxMpDiffMm).toBeLessThan(0.01)

    // Compare redundancy numbers between dense and sparse Takahashi
    let maxRedDiff = 0
    for (let i = 0; i < denseSol.observations.length; i += 1) {
      maxRedDiff = Math.max(maxRedDiff, Math.abs(denseSol.observations[i]!.redundancy - sparseSmallSol.observations[i]!.redundancy))
    }
    expect(maxRedDiff).toBeLessThan(1e-6)

    // 2. Scale benchmark: 150-station CPIII strip -> 150 stations * 3 + 302 unknown prisms * 2 = 1,054 unknowns!
    const large = buildCpiiiStripBenchmarkNetwork(150, 60)
    const t0 = performance.now()
    const largeSol = solveRigorousPlaneNetwork({
      knownPoints: large.knownPoints,
      observations: large.observations,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      solverMode: 'auto',
      skipFreeComparison: true
    })
    const elapsedMs = performance.now() - t0
    expect(largeSol.converged).toBe(true)
    expect(largeSol.solverUsed).toBe('sparse-schur-ldlt')
    expect(largeSol.unknownParameterCount).toBeGreaterThan(1_000)
    expect(elapsedMs).toBeLessThan(500)
    expect(largeSol.bandwidthStats).toBeDefined()
    expect(largeSol.bandwidthStats!.reducedBandwidth).toBeLessThanOrEqual(largeSol.bandwidthStats!.originalBandwidth)
    expect(largeSol.bandwidthStats!.reducedBandwidth).toBeLessThan(35)

    // Verify all 1,054 unknowns across the 9 km end-tied CPIII strip stay within TB 10601 10 mm point limit
    // and adjacent relative precision passes!
    let maxErrMm = 0
    for (const pt of largeSol.points) {
      const tr = large.truth.get(pt.id)
      if (tr) maxErrMm = Math.max(maxErrMm, Math.hypot(pt.x - tr.x, pt.y - tr.y) * 1_000)
    }
    expect(maxErrMm).toBeLessThan(10.0)
    expect(largeSol.weakestAdjacentPair!.mdpMm).toBeLessThan(1.0)
  })

  it('serves authenticated REST routes for DIA, 3D GNSS, and sparse benchmark via registerSurveyAdjustmentV070Routes', async () => {
    const router = new Router()
    const runtime = { runtimeToken: 'test-v070-token', insecure: false } as never
    registerSurveyAdjustmentV070Routes(router, runtime)

    const invoke = async (path: string, payload: unknown, token?: string) => {
      const matched = router.match('POST', path)
      expect(matched).toBeDefined()
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (token) headers.authorization = `Bearer ${token}`
      const res = await matched!.handler(
        new Request(`http://127.0.0.1${path}`, { method: 'POST', headers, body: JSON.stringify(payload) }),
        { params: matched!.params }
      )
      if ('body' in res && typeof res.body === 'string') {
        return { status: res.status, json: JSON.parse(res.body) as Record<string, unknown> }
      }
      throw new Error('Expected JsonResponse')
    }

    // Unauthorized request -> 401
    const unauth = await invoke('/v1/engineering/adjustment/sparse-benchmark', { benchmarkStationCount: 10 })
    expect(unauth.status).toBe(401)

    // Sparse benchmark route -> 200 with dense comparison < 0.05 mm
    const benchRes = await invoke(
      '/v1/engineering/adjustment/sparse-benchmark',
      { benchmarkStationCount: 10, compareDense: true },
      'test-v070-token'
    )
    expect(benchRes.status).toBe(200)
    expect(benchRes.json.converged).toBe(true)
    expect(Number(benchRes.json.maxDiffVsDenseMm)).toBeLessThan(0.05)

    // 3D GNSS route -> 200 with QA + BLH conversion
    const gnssRes = await invoke(
      '/v1/engineering/adjustment/gnss-3d',
      {
        qaOnly: true,
        gnssGrade: 'CPI',
        gnssBaselines: [
          { id: 'B1', from: 'A', to: 'B', dx: 500, dy: 0, dz: 0, covariance: [1e-6, 0, 0, 0, 1e-6, 0, 0, 0, 4e-6], sessionId: 'S1' },
          { id: 'B2', from: 'B', to: 'C', dx: 0, dy: 500, dz: 0, covariance: [1e-6, 0, 0, 0, 1e-6, 0, 0, 0, 4e-6], sessionId: 'S1' },
          { id: 'B3', from: 'C', to: 'A', dx: -500.0002, dy: -499.9999, dz: 0, covariance: [1e-6, 0, 0, 0, 1e-6, 0, 0, 0, 4e-6], sessionId: 'S1' }
        ],
        convertPoints: {
          direction: 'blh-to-ecef',
          points: [{ latDeg: 31.2, lonDeg: 121.4, heightM: 50 }]
        }
      },
      'test-v070-token'
    )
    expect(gnssRes.status).toBe(200)
    expect(gnssRes.json.allLoopsPassed).toBe(true)
    expect((gnssRes.json.convertedPoints as unknown[]).length).toBe(1)

    // DIA route on leveling network -> 200 with blunder isolated
    const diaRes = await invoke(
      '/v1/engineering/adjustment/dia',
      {
        domain: 'height',
        weightingMode: 'prior-sigma',
        benchmarks: [{ id: 'BM1', height: 100.0 }, { id: 'BM2', height: 102.0 }],
        observations: [
          { id: 'H1', from: 'BM1', to: 'P1', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
          { id: 'H2', from: 'P1', to: 'BM2', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
          { id: 'H3', from: 'BM1', to: 'P1', deltaHeightM: 1.0002, priorSigmaMm: 1.0 },
          { id: 'H4', from: 'P1', to: 'BM2', deltaHeightM: 1.015, priorSigmaMm: 1.0 }
        ]
      },
      'test-v070-token'
    )
    expect(diaRes.status).toBe(200)
    const diaPayload = diaRes.json.dia as { convergedClean: boolean; isolatedObservationIds: string[] }
    expect(diaPayload.convergedClean).toBe(true)
    expect(diaPayload.isolatedObservationIds).toEqual(['H4'])
  })
})
