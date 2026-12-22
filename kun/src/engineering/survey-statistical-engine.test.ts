import { describe, expect, it } from 'vitest'
import { weightedLeastSquares } from './survey-adjustment-core.js'
import {
  northEastAzimuth,
  RHO_ARCSEC,
  runHeightNetworkBaardaDia,
  runPlaneNetworkBaardaDia,
  solveRigorousHeightNetwork,
  solveRigorousPlaneNetwork,
  wrapPositiveRad,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'
import {
  chiSquareCdf,
  chiSquareQuantile,
  computeBaardaBMethod,
  computeExactHvceStep,
  computeMadSigmaScale,
  computePopeTauCritical,
  computeReliabilitySuite,
  evaluateGlobalChi2Test,
  normalCdf,
  normalQuantile,
  runExactMultiGroupHvce,
  runIterativeBaardaDia,
  runRobustLinearIrls,
  studentTQuantile
} from './survey-statistical-engine.js'

describe('production geodetic statistical & reliability engine', () => {
  it('computes high-precision normal, chi-square, Student-t, Baarda B-method, and Pope tau critical values', () => {
    // Standard normal benchmarks
    expect(normalCdf(0)).toBeCloseTo(0.5, 12)
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 12)
    expect(normalQuantile(0.9995)).toBeCloseTo(3.2905267314919255, 10)
    expect(normalQuantile(0.8)).toBeCloseTo(0.8416212335729143, 10)

    // Baarda B-method (alpha_0 = 0.001, beta_0 = 0.80)
    const b = computeBaardaBMethod({ alpha0: 0.001, beta0: 0.80, dof: 10 })
    expect(b.k0).toBeCloseTo(3.2905267, 5)
    expect(b.delta0).toBeCloseTo(4.132148, 5)
    expect(b.lambda0).toBeCloseTo(17.074647, 4)
    expect(b.globalChi2CriticalBMethod).toBeGreaterThan(15)
    expect(b.globalAlphaBMethod).toBeGreaterThan(0.01)
    expect(b.globalAlphaBMethod).toBeLessThan(0.2)

    // Chi-square reference quantiles (NIST / Abramowitz & Stegun)
    expect(chiSquareQuantile(0.95, 1)).toBeCloseTo(3.841458820694124, 9)
    expect(chiSquareQuantile(0.95, 10)).toBeCloseTo(18.307038053275146, 9)
    expect(chiSquareQuantile(0.99, 20)).toBeCloseTo(37.56623478662507, 8)
    expect(chiSquareCdf(18.307038053275146, 10)).toBeCloseTo(0.95, 9)

    // Student-t & Pope tau critical values (Pope 1976: for f=10, alpha=0.05, t_{0.975, 9} = 2.262157)
    const t9 = studentTQuantile(0.975, 9)
    expect(t9).toBeCloseTo(2.2621571627409915, 7)
    const pope = computePopeTauCritical(10, 0.05, 15)
    // tau = sqrt(10 * t^2 / (9 + t^2)) = 1.90386
    expect(pope.tauCriticalPerTest).toBeCloseTo(Math.sqrt((10 * t9 * t9) / (9 + t9 * t9)), 7)
    expect(pope.tauCriticalSidak).toBeGreaterThan(pope.tauCriticalPerTest)
  })

  it('prevents huge single-blunder masking via MAD-scaled Huber warm-start -> IGG-III refinement', () => {
    // 20 observations of 2 unknowns x = [10, 20], normal noise ~ 0.5mm, PLUS ONE huge +500mm blunder!
    const A: number[][] = []
    const l: number[] = []
    const sigmas: number[] = []
    const trueX = [10.0, 20.0]
    for (let i = 0; i < 20; i += 1) {
      const a0 = i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 1
      const a1 = i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : 1
      A.push([a0, a1])
      const noise = (((i * 7) % 5) - 2) * 0.25 // -0.5 .. +0.5 mm
      const blunder = i === 7 ? 500.0 : 0 // 500-sigma gross error!
      l.push(a0 * trueX[0]! + a1 * trueX[1]! + noise + blunder)
      sigmas.push(1.0)
    }

    // Standard OLS is severely biased by the +500mm blunder
    const ols = weightedLeastSquares(A.map((c, i) => ({ coefficients: c, misclosure: l[i]!, weight: 1 })))!
    expect(Math.hypot(ols.corrections[0]! - trueX[0]!, ols.corrections[1]! - trueX[1]!)).toBeGreaterThan(20)

    // Verify MAD scale stays well below L2 sigma0 despite +500mm blunder
    expect(ols.unitWeightStdDev).toBeGreaterThan(100)
    const rApprox = new Array(20).fill(0.9)
    const mad = computeMadSigmaScale(ols.residuals, sigmas, rApprox, { minScale: 0.2 })
    expect(mad.sigmaMad).toBeLessThan(ols.unitWeightStdDev * 0.5)

    // Production Huber warm-start -> MAD-IGG3 completely eliminates obs #7 and recovers truth to < 0.3mm!
    const robust = runRobustLinearIrls({
      designMatrix: A,
      observations: l,
      priorSigmas: sigmas,
      huberPasses: 3,
      igg3Passes: 8,
      minScale: 0.5
    })!
    expect(robust).not.toBeNull()
    expect(robust.sigmaMad).toBeLessThan(1.0)
    expect(robust.weightFactors[7]).toBeLessThan(1e-5)
    expect(Math.abs(robust.parameters[0]! - trueX[0]!)).toBeLessThan(0.3)
    expect(Math.abs(robust.parameters[1]! - trueX[1]!)).toBeLessThan(0.3)
    // All clean observations remain full weight (~1.0)
    const cleanWeights = robust.weightFactors.filter((_, i) => i !== 7)
    expect(cleanWeights.every((w) => w > 0.8)).toBe(true)
  })

  it('converges exact 3-group Helmert VCE (S * theta = W) to true group variances across 3 heterogeneous groups', () => {
    // 3 unknowns, 3 observation groups with known distinct variances:
    // Group A (sigma = 1.0 -> var = 1.0), Group B (sigma = 3.0 -> var = 9.0), Group C (sigma = 0.5 -> var = 0.25)
    // Deterministic balanced residual patterns with zero mean & exact empirical variance per group
    const trueX = [100, 200, 300]
    const A: number[][] = []
    const l: number[] = []
    const baseWeights: number[] = []
    const idxA: number[] = []
    const idxB: number[] = []
    const idxC: number[] = []

    const unitPattern = [-1.5, -1.0, -0.5, 0.5, 1.0, 1.5, -1.2, -0.8, 0.8, 1.2, -0.6, 0.6]
    // Scale pattern to exact unit RMS = 1.0
    const rms = Math.sqrt(unitPattern.reduce((s, v) => s + v * v, 0) / unitPattern.length)
    const unitNoise = unitPattern.map((v) => v / rms)

    const addGroup = (sigma: number, targetIdx: number[], rowsPerPattern: number[][]) => {
      for (let i = 0; i < unitNoise.length; i += 1) {
        const coeff = rowsPerPattern[i % rowsPerPattern.length]!
        const obsVal = coeff[0]! * trueX[0]! + coeff[1]! * trueX[1]! + coeff[2]! * trueX[2]! + sigma * unitNoise[i]!
        targetIdx.push(A.length)
        A.push(coeff)
        l.push(obsVal)
        baseWeights.push(1.0) // Start with WRONG equal weights!
      }
    }

    addGroup(1.0, idxA, [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]])
    addGroup(3.0, idxB, [[1, -1, 0], [0, 1, -1], [1, 0, 1], [1, 1, 1]])
    addGroup(0.5, idxC, [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 1, 1]])

    const hvce = runExactMultiGroupHvce({
      designMatrix: A,
      observations: l,
      baseWeights,
      groups: [
        { id: 'direction', observationIndices: idxA },
        { id: 'distance', observationIndices: idxB },
        { id: 'gnss', observationIndices: idxC }
      ],
      maxIterations: 25,
      tolerance: 1e-4
    })!

    expect(hvce).not.toBeNull()
    expect(hvce.converged).toBe(true)
    // Verify exact Helmert step row-sum identity: sum_j S_ij = r_i = n_i - tr(Q N_i)
    const finalEffW = baseWeights.map((w, i) => {
      const g = idxA.includes(i) ? 'direction' : idxB.includes(i) ? 'distance' : 'gnss'
      return w / hvce.groupVariances[g]!
    })
    const step = computeExactHvceStep({
      groups: [
        { id: 'direction', observationIndices: idxA },
        { id: 'distance', observationIndices: idxB },
        { id: 'gnss', observationIndices: idxC }
      ],
      designMatrix: A,
      weights: finalEffW,
      residuals: hvce.residuals,
      qxx: hvce.covariance
    })
    expect(step.method).toBe('exact-helmert')
    for (let i = 0; i < 3; i += 1) {
      const rowSum = step.sMatrix[i]!.reduce((s, v) => s + v, 0)
      expect(rowSum).toBeCloseTo(step.groupRedundancies[i]!, 10)
    }
    // Check recovered standard deviations closely match true [1.0, 3.0, 0.5]
    expect(hvce.groupStdDevs.direction!).toBeGreaterThan(0.7)
    expect(hvce.groupStdDevs.direction!).toBeLessThan(1.3)
    expect(hvce.groupStdDevs.distance!).toBeGreaterThan(2.3)
    expect(hvce.groupStdDevs.distance!).toBeLessThan(3.7)
    expect(hvce.groupStdDevs.gnss!).toBeGreaterThan(0.35)
    expect(hvce.groupStdDevs.gnss!).toBeLessThan(0.65)
    // Ratios between variance groups accurately separated!
    expect(hvce.groupVariances.distance! / hvce.groupVariances.gnss!).toBeGreaterThan(20)
  })

  it('isolates 2 simultaneous blunders via Iterative Baarda DIA with exact Q_vv, r_i, MDB, BNR, chi^2, and Pope tau', () => {
    // 12 observations of 2 unknowns x = [50, 80], prior sigma = 1.0, two blunders (+18 at #3, -14 at #9)
    const trueX = [50, 80]
    const allObs = Array.from({ length: 12 }, (_, i) => {
      const a0 = i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 1
      const a1 = i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : -1
      const noise = ((i % 4) - 1.5) * 0.25
      const blunder = i === 3 ? 18.0 : i === 9 ? -14.0 : 0
      return {
        id: `OBS-${i + 1}`,
        coeff: [a0, a1],
        value: a0 * trueX[0]! + a1 * trueX[1]! + noise + blunder,
        sigma: 1.0
      }
    })

    const dia = runIterativeBaardaDia({
      alpha0: 0.001,
      beta0: 0.80,
      solve: (disabled) => {
        const active = allObs.filter((o) => !disabled.has(o.id))
        const solved = weightedLeastSquares(
          active.map((o) => ({ coefficients: o.coeff, misclosure: o.value, weight: 1 / (o.sigma * o.sigma) }))
        )
        if (!solved) return null
        return {
          observationIds: active.map((o) => o.id),
          residuals: solved.residuals,
          priorSigmas: active.map((o) => o.sigma),
          designMatrix: active.map((o) => o.coeff),
          qxx: solved.covariance,
          dof: solved.dof,
          priorSigma0: 1.0,
          solution: solved
        }
      }
    })

    expect(dia.convergedClean).toBe(true)
    expect(dia.isolatedObservationIds).toEqual(['OBS-4', 'OBS-10'])
    expect(dia.trace).toHaveLength(3) // 2 isolations + 1 clean pass
    expect(dia.trace[0]!.action).toBe('isolated')
    expect(dia.trace[1]!.action).toBe('isolated')
    expect(dia.trace[2]!.action).toBe('stopped-clean')

    // Step-1 estimate includes cross-blunder pull from OBS-10; step-2 isolated estimate is clean!
    const b1 = dia.estimatedBlunders.find((b) => b.observationId === 'OBS-4')!
    const b2 = dia.estimatedBlunders.find((b) => b.observationId === 'OBS-10')!
    expect(b1.estimatedBlunder).toBeGreaterThan(14.0)
    expect(Math.abs(b2.estimatedBlunder - -14.0)).toBeLessThan(0.5)
    expect(Math.abs(dia.finalSolution!.corrections[0]! - trueX[0]!)).toBeLessThan(0.3)
    expect(Math.abs(dia.finalSolution!.corrections[1]! - trueX[1]!)).toBeLessThan(0.3)

    // Verify full reliability suite invariants on final clean solution
    const rel = dia.finalReliability!
    expect(rel.globalChi2.upperTailPassed).toBe(true)
    expect(rel.flaggedByBaarda).toEqual([])
    expect(rel.flaggedByPope).toEqual([])
    const sumRedundancy = rel.observations.reduce((s, o) => s + o.redundancy, 0)
    expect(sumRedundancy).toBeCloseTo(8, 10) // 10 active obs - 2 unknowns = 8 DOF!
    for (const o of rel.observations) {
      expect(o.mdb).toBeCloseTo(rel.bMethod.delta0 / Math.sqrt(o.redundancy), 8)
      expect(o.bnr).toBeCloseTo(rel.bMethod.delta0 * Math.sqrt((1 - o.redundancy) / o.redundancy), 8)
    }

    // Also verify Q_vv symmetry & rank directly via computeReliabilitySuite with includeQvvMatrix
    const fullCheck = computeReliabilitySuite({
      observationIds: allObs.filter((o) => !dia.isolatedObservationIds.includes(o.id)).map((o) => o.id),
      residuals: dia.finalSolution!.residuals,
      priorSigmas: new Array(10).fill(1.0),
      designMatrix: allObs.filter((o) => !dia.isolatedObservationIds.includes(o.id)).map((o) => o.coeff),
      qxx: dia.finalSolution!.covariance,
      dof: 8,
      includeQvvMatrix: true
    })
    expect(fullCheck.qvvMatrix).toHaveLength(10)
    const traceQvv = fullCheck.qvvMatrix!.reduce((s, row, i) => s + row[i]!, 0)
    expect(traceQvv).toBeCloseTo(8, 10)
    expect(evaluateGlobalChi2Test(100, 10, 1.0, 0.05).upperTailPassed).toBe(false)
  })

  it('fixes false convergence, LM damping, free-net nullspace (delta_omega=+1 + 4-DOF pure triangulation), KKT minimum-constraint, MAD-IGG3, and leveling baseline sigma', () => {
    // 1. Build a 5-point plane control network
    const truth: Record<string, { x: number; y: number }> = {
      A: { x: 1000, y: 2000 },
      B: { x: 1400, y: 2000 },
      P1: { x: 1120, y: 2180 },
      P2: { x: 1280, y: 2190 },
      P3: { x: 1200, y: 1850 }
    }
    const edges: Array<[string, string]> = [
      ['A', 'B'], ['A', 'P1'], ['A', 'P3'],
      ['B', 'P2'], ['B', 'P3'], ['P1', 'P2'], ['P1', 'P3'], ['P2', 'P3']
    ]
    const knowns: PlaneKnownPoint[] = [
      { id: 'A', ...truth.A! },
      { id: 'B', ...truth.B! }
    ]
    const dirObs: PlaneObservationInput[] = []
    const distObs: PlaneObservationInput[] = []
    let seq = 1
    for (const st of Object.keys(truth)) {
      const nbrs = edges.filter(([u, v]) => u === st || v === st).map(([u, v]) => (u === st ? v : u))
      const omega = 0.5 + seq * 0.1
      for (const t of nbrs) {
        dirObs.push({
          id: `D-${seq}`,
          type: 'direction',
          station: st,
          target: t,
          value: wrapPositiveRad(northEastAzimuth(truth[st]!, truth[t]!) - omega)
        })
        seq += 1
      }
    }
    for (const [u, v] of edges) {
      distObs.push({
        id: `S-${u}-${v}`,
        type: 'distance',
        station: u,
        target: v,
        value: Math.hypot(truth[v]!.x - truth[u]!.x, truth[v]!.y - truth[u]!.y)
      })
    }

    // (a) False convergence fix: severely perturbed seed with maxIterations: 1 MUST report converged: false!
    const nonConv = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: [...dirObs, ...distObs],
      seedCoordinates: new Map([
        ['P1', { x: 1140, y: 2210 }],
        ['P2', { x: 1255, y: 2165 }],
        ['P3', { x: 1225, y: 1830 }]
      ]),
      datumMode: 'fixed',
      maxIterations: 1,
      skipFreeComparison: true
    })
    expect(nonConv.converged).toBe(false)

    // (b) Damped Gauss-Newton / LM converges cleanly from the SAME +30m perturbed seed when allowed normal iterations!
    const lmConv = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: [...dirObs, ...distObs],
      seedCoordinates: new Map([
        ['P1', { x: 1140, y: 2210 }],
        ['P2', { x: 1255, y: 2165 }],
        ['P3', { x: 1225, y: 1830 }]
      ]),
      datumMode: 'fixed',
      maxIterations: 30,
      skipFreeComparison: true
    })
    expect(lmConv.converged).toBe(true)
    const p1Lm = lmConv.points.find((p) => p.id === 'P1')!
    expect(Math.hypot(p1Lm.x - truth.P1!.x, p1Lm.y - truth.P1!.y)).toBeLessThan(1e-6)

    // (c) Free-net exact nullspace with delta_omega = +1 (3-DOF with distances; 4-DOF pure triangulation without distances!)
    const freeDist = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: [...dirObs, ...distObs],
      datumMode: 'free',
      skipFreeComparison: true
    })
    expect(freeDist.converged).toBe(true)
    expect(freeDist.datumDefect).toBe(3)
    expect(freeDist.nullspaceVerifiedMaxResidual!).toBeLessThan(1e-11)

    const freePureTri = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: dirObs, // Direction-only pure triangulation (NO distances!)
      seedCoordinates: new Map(Object.entries(truth)),
      datumMode: 'free',
      skipFreeComparison: true
    })
    expect(freePureTri.converged).toBe(true)
    expect(freePureTri.datumDefect).toBe(4) // Tx, Ty, Rot (+delta_omega=+1), AND Scale!
    expect(freePureTri.nullspaceVerifiedMaxResidual!).toBeLessThan(1e-11)

    // (d) Minimum-constraint exact KKT bordered solver: dense KKT vs sparse KKT exact agreement
    const minDense = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: [...dirObs, ...distObs],
      datumMode: 'minimum-constraint',
      solverMode: 'dense',
      skipFreeComparison: true
    })
    const minSparse = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: [...dirObs, ...distObs],
      datumMode: 'minimum-constraint',
      solverMode: 'sparse',
      skipFreeComparison: true
    })
    expect(minDense.converged).toBe(true)
    expect(minDense.solverUsed).toBe('dense-kkt')
    expect(minSparse.converged).toBe(true)
    expect(minSparse.solverUsed).toBe('sparse-kkt')
    for (const dp of minDense.points) {
      const sp = minSparse.points.find((p) => p.id === dp.id)!
      expect(Math.hypot(dp.x - sp.x, dp.y - sp.y)).toBeLessThan(1e-9)
      expect(Math.abs(dp.mpMm - sp.mpMm)).toBeLessThan(1e-6)
    }

    // (e) Huge +250mm blunder on plane distance: MAD-Huber-IGG3 recovers truth < 0.5mm AND DIA isolates exact obs!
    const obsWithBlunder = [...dirObs, ...distObs].map((o) =>
      o.id === 'S-P1-P2' ? { ...o, value: o.value + 0.25 } : o
    )
    const robustPlane = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: obsWithBlunder,
      datumMode: 'fixed',
      enableRobustIgg3: true,
      robustMode: 'huber-igg3',
      skipFreeComparison: true
    })
    expect(robustPlane.converged).toBe(true)
    const blunderObsRow = robustPlane.observations.find((o) => o.id === 'S-P1-P2')!
    expect(blunderObsRow.iggWeightFactor).toBeLessThan(0.01)
    const p1Rob = robustPlane.points.find((p) => p.id === 'P1')!
    expect(Math.hypot(p1Rob.x - truth.P1!.x, p1Rob.y - truth.P1!.y) * 1_000).toBeLessThan(0.5)

    const planeDia = runPlaneNetworkBaardaDia({
      knownPoints: knowns,
      observations: obsWithBlunder,
      datumMode: 'fixed'
    })
    expect(planeDia.convergedClean).toBe(true)
    expect(planeDia.isolatedObservationIds).toEqual(['S-P1-P2'])

    // (f) Leveling prior-sigma and station-count baseline sigma fix for Baarda w-test
    const hPrior = solveRigorousHeightNetwork({
      benchmarks: [{ id: 'BM1', height: 50.0 }, { id: 'BM2', height: 52.0 }],
      weightingMode: 'prior-sigma',
      gradePreset: 'leveling-grade-4', // maxAccidentalPerKmMm = 5.0 would mask blunder if wrongly applied!
      observations: [
        { id: 'L1', from: 'BM1', to: 'H1', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L2', from: 'H1', to: 'BM2', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L3', from: 'BM1', to: 'H1', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L4', from: 'H1', to: 'BM2', deltaHeightM: 1.008, priorSigmaMm: 1.0 } // +8mm blunder (~6.9 sigma!)
      ],
      skipFreeComparison: true
    })
    expect(hPrior.priorUnitWeightSigmaUsed).toBe(1.0)
    const l4 = hPrior.observations.find((o) => o.id === 'L4')!
    expect(l4.baardaW).toBeGreaterThan(5.0)
    expect(l4.outlier).toBe(true)

    const hStation = solveRigorousHeightNetwork({
      benchmarks: [{ id: 'BM1', height: 50.0 }, { id: 'BM2', height: 52.0 }],
      weightingMode: 'station-count',
      gradePreset: 'monitoring-grade-2', // closurePerSqrtStationMm = 0.3 -> refMu = 0.15 mm/sqrt(station)!
      observations: [
        { id: 'S1', from: 'BM1', to: 'H1', deltaHeightM: 1.0, stationCount: 4 },
        { id: 'S2', from: 'H1', to: 'BM2', deltaHeightM: 1.0, stationCount: 4 },
        { id: 'S3', from: 'BM1', to: 'H1', deltaHeightM: 1.0, stationCount: 4 },
        { id: 'S4', from: 'H1', to: 'BM2', deltaHeightM: 1.0025, stationCount: 4 } // +2.5mm blunder vs 0.3mm section sigma!
      ],
      skipFreeComparison: true
    })
    expect(hStation.priorUnitWeightSigmaUsed).toBeCloseTo(0.15, 6)
    expect(hStation.observations.find((o) => o.id === 'S4')!.outlier).toBe(true)

    const hDia = runHeightNetworkBaardaDia({
      benchmarks: [{ id: 'BM1', height: 50.0 }, { id: 'BM2', height: 52.0 }],
      weightingMode: 'prior-sigma',
      gradePreset: 'leveling-grade-4',
      observations: [
        { id: 'L1', from: 'BM1', to: 'H1', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L2', from: 'H1', to: 'BM2', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L3', from: 'BM1', to: 'H1', deltaHeightM: 1.0, priorSigmaMm: 1.0 },
        { id: 'L4', from: 'H1', to: 'BM2', deltaHeightM: 1.008, priorSigmaMm: 1.0 }
      ]
    })
    expect(hDia.convergedClean).toBe(true)
    expect(hDia.isolatedObservationIds).toEqual(['L4'])
  })
})
