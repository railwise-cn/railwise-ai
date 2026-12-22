import { z } from 'zod'
import type { Router } from '../router.js'
import { isAuthorized } from '../auth.js'
import { jsonResponse } from '../response.js'
import { readJsonBody } from '../read-json-body.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  northEastAzimuth,
  RHO_ARCSEC,
  runHeightNetworkBaardaDia,
  runPlaneNetworkBaardaDia,
  solveRigorousHeightNetwork,
  solveRigorousPlaneNetwork,
  wrapPositiveRad,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from '../../engineering/survey-geodetic-engine.js'
import {
  checkGnssLoops,
  checkGnssRepeatBaselines,
  ecefToGeodetic,
  geodeticToEcef,
  geodeticToNeu,
  neuToGeodetic,
  solveCombined3dNetwork,
  type GnssBaselineInput,
  type GnssGradeId,
  type Terrestrial3dObservationInput
} from '../../engineering/survey-3d-gnss-engine.js'
import type { HeightGradePresetId, PlaneGradePresetId } from '../../engineering/survey-grade-standards.js'

const EllipsoidSchema = z.enum(['CGCS2000', 'WGS84', 'XIAN80', 'BEIJING54'])
const GnssGradeSchema = z.enum(['AA', 'A', 'B', 'C', 'D', 'E', 'CPI', 'CPII'])

const PlaneKnownPointSchema = z.object({
  id: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  height: z.number().finite().optional()
})

const PlaneObservationSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['direction', 'angle', 'distance', 'azimuth']),
  station: z.string().min(1),
  target: z.string().min(1),
  backsight: z.string().min(1).optional(),
  value: z.number().finite(),
  sigmaOverride: z.number().positive().finite().optional(),
  meanHeightM: z.number().finite().optional(),
  disabled: z.boolean().optional()
})

const HeightBenchmarkSchema = z.object({
  id: z.string().min(1),
  height: z.number().finite()
})

const HeightObservationSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  deltaHeightM: z.number().finite(),
  routeLengthKm: z.number().positive().finite().optional(),
  stationCount: z.number().int().positive().optional(),
  mode: z.enum(['leveling', 'trigonometric']).optional(),
  priorSigmaMm: z.number().positive().finite().optional(),
  disabled: z.boolean().optional()
})

const DiaRequestSchema = z.discriminatedUnion('domain', [
  z.object({
    domain: z.literal('plane'),
    knownPoints: z.array(PlaneKnownPointSchema),
    observations: z.array(PlaneObservationSchema).min(1),
    datumMode: z.enum(['fixed', 'minimum-constraint', 'free']).optional(),
    coordinateOrder: z.enum(['NE', 'EN']).optional(),
    gradePreset: z.string().optional(),
    directionSigmaArcSec: z.number().positive().finite().optional(),
    distanceFixedMm: z.number().nonnegative().finite().optional(),
    distancePpm: z.number().nonnegative().finite().optional(),
    enableHvce: z.boolean().optional(),
    enableRobustIgg3: z.boolean().optional(),
    robustMode: z.enum(['huber-igg3', 'mad-igg3']).optional(),
    runIterativeDia: z.boolean().optional(),
    includeRobustComparison: z.boolean().optional(),
    alpha0: z.number().gt(0).lt(0.5).optional(),
    beta0: z.number().gt(0.5).lt(0.9999).optional(),
    globalAlpha: z.number().gt(0).lt(0.5).optional(),
    maxRemovals: z.number().int().min(1).max(50).optional(),
    minRedundancy: z.number().gt(0).lt(1).optional()
  }),
  z.object({
    domain: z.literal('height'),
    benchmarks: z.array(HeightBenchmarkSchema),
    observations: z.array(HeightObservationSchema).min(1),
    datumMode: z.enum(['fixed', 'minimum-constraint', 'free']).optional(),
    weightingMode: z.enum(['route-length-km', 'station-count', 'prior-sigma']).optional(),
    gradePreset: z.string().optional(),
    priorUnitWeightSigma: z.number().positive().finite().optional(),
    enableRobustIgg3: z.boolean().optional(),
    robustMode: z.enum(['huber-igg3', 'mad-igg3']).optional(),
    runIterativeDia: z.boolean().optional(),
    includeRobustComparison: z.boolean().optional(),
    alpha0: z.number().gt(0).lt(0.5).optional(),
    beta0: z.number().gt(0.5).lt(0.9999).optional(),
    globalAlpha: z.number().gt(0).lt(0.5).optional(),
    maxRemovals: z.number().int().min(1).max(50).optional(),
    minRedundancy: z.number().gt(0).lt(1).optional()
  })
])

const BlhSchema = z.object({
  latDeg: z.number().min(-90).max(90),
  lonDeg: z.number().min(-180).max(180),
  heightM: z.number().finite()
})

const GnssBaselineSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  dx: z.number().finite(),
  dy: z.number().finite(),
  dz: z.number().finite(),
  covariance: z.union([
    z.array(z.number().finite()).length(9),
    z.array(z.array(z.number().finite()).length(3)).length(3)
  ]),
  sessionId: z.string().optional(),
  frame: z.enum(['ECEF', 'NEU']).optional(),
  disabled: z.boolean().optional()
})

const Terrestrial3dObsSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['direction', 'azimuth', 'horizontal-distance', 'slope-distance', 'zenith', 'height-diff']),
  station: z.string().min(1),
  target: z.string().min(1),
  value: z.number().finite(),
  sigma: z.number().positive().finite(),
  instrumentHeightM: z.number().finite().optional(),
  targetHeightM: z.number().finite().optional(),
  refractionK: z.number().finite().optional(),
  earthRadiusM: z.number().positive().finite().optional(),
  disabled: z.boolean().optional()
})

const Gnss3dRequestSchema = z.object({
  knownPoints: z.array(z.object({
    id: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    z: z.number().finite(),
    fixedAxes: z.enum(['XYZ', 'XY', 'Z']).optional()
  })).default([]),
  seedCoordinates: z.record(z.string(), z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    z: z.number().finite()
  })).optional(),
  terrestrialObservations: z.array(Terrestrial3dObsSchema).optional(),
  gnssBaselines: z.array(GnssBaselineSchema).optional(),
  datumMode: z.enum(['fixed-3d', 'constrained-2d', 'free-3d']).optional(),
  coordinateFrame: z.enum(['NEU', 'ECEF']).optional(),
  ellipsoid: EllipsoidSchema.optional(),
  originBlh: BlhSchema.optional(),
  gnssGrade: GnssGradeSchema.optional(),
  explicitLoops: z.array(z.object({
    id: z.string().optional(),
    baselineIds: z.array(z.string().min(1)).min(2),
    kind: z.enum(['synchronous', 'asynchronous']).optional()
  })).optional(),
  enableHvce: z.boolean().optional(),
  qaOnly: z.boolean().optional(),
  alpha0: z.number().gt(0).lt(0.5).optional(),
  beta0: z.number().gt(0.5).lt(0.9999).optional(),
  globalAlpha: z.number().gt(0).lt(0.5).optional(),
  convertPoints: z.object({
    direction: z.enum(['blh-to-ecef', 'ecef-to-blh', 'blh-to-neu', 'neu-to-blh']),
    points: z.array(z.record(z.string(), z.number().finite()))
  }).optional()
})

const SparseBenchmarkRequestSchema = z.object({
  /** Option A: run sparse plane adjustment on a supplied network. */
  knownPoints: z.array(PlaneKnownPointSchema).optional(),
  observations: z.array(PlaneObservationSchema).optional(),
  datumMode: z.enum(['fixed', 'minimum-constraint', 'free']).optional(),
  coordinateOrder: z.enum(['NE', 'EN']).optional(),
  gradePreset: z.string().optional(),
  solverMode: z.enum(['auto', 'dense', 'sparse']).optional(),
  /** Option B: run synthetic CPIII strip network benchmark (e.g. 200 stations -> >1,000 unknowns). */
  benchmarkStationCount: z.number().int().min(4).max(400).optional(),
  pairSpacingM: z.number().positive().finite().optional(),
  compareDense: z.boolean().optional()
})

/**
 * Deterministic generator for a realistic HSR CPIII free-station strip network:
 *  - Dual rails of CPIII prism pairs spaced at `pairSpacingM` (default 60 m), offset ±4.5 m
 *  - Free stations positioned along centerline between consecutive prism pairs,
 *    each observing the 4 nearest prism pairs (8 targets, directions + distances)
 *  - First & last prism pairs fixed as CPII-tied boundary datum
 */
export function buildCpiiiStripBenchmarkNetwork(
  stationCount: number,
  pairSpacingM = 60
): {
  knownPoints: PlaneKnownPoint[]
  observations: PlaneObservationInput[]
  truth: Map<string, { x: number; y: number }>
} {
  const pairCount = stationCount + 3
  const truth = new Map<string, { x: number; y: number }>()
  for (let p = 0; p < pairCount; p += 1) {
    const x = 1_000 + p * pairSpacingM
    truth.set(`CP3-L${p}`, { x, y: 500 - 4.5 })
    truth.set(`CP3-R${p}`, { x, y: 500 + 4.5 })
  }
  for (let s = 0; s < stationCount; s += 1) {
    const x = 1_000 + (s + 1.5) * pairSpacingM
    truth.set(`ST-${s}`, { x, y: 500 + ((s % 2 === 0 ? 1 : -1) * 0.4) })
  }

  const knownPoints: PlaneKnownPoint[] = [
    { id: 'CP3-L0', ...truth.get('CP3-L0')! },
    { id: 'CP3-R0', ...truth.get('CP3-R0')! },
    { id: `CP3-L${pairCount - 1}`, ...truth.get(`CP3-L${pairCount - 1}`)! },
    { id: `CP3-R${pairCount - 1}`, ...truth.get(`CP3-R${pairCount - 1}`)! }
  ]

  const observations: PlaneObservationInput[] = []
  let seq = 0
  for (let s = 0; s < stationCount; s += 1) {
    const stId = `ST-${s}`
    const pS = truth.get(stId)!
    const omega = ((s * 0.37) % (2 * Math.PI))
    for (let k = s; k < s + 4; k += 1) {
      for (const side of ['L', 'R'] as const) {
        const tgtId = `CP3-${side}${k}`
        const pT = truth.get(tgtId)!
        const az = northEastAzimuth(pS, pT)
        const dist = Math.hypot(pT.x - pS.x, pT.y - pS.y)
        // Small deterministic sub-arcsec / sub-mm realistic noise
        const dirNoiseRad = (((seq * 13) % 7) - 3) * (0.2 / RHO_ARCSEC)
        const distNoiseM = (((seq * 17) % 5) - 2) * 0.00025
        observations.push({
          id: `D-${seq}`,
          type: 'direction',
          station: stId,
          target: tgtId,
          value: wrapPositiveRad(az - omega + dirNoiseRad)
        })
        observations.push({
          id: `S-${seq}`,
          type: 'distance',
          station: stId,
          target: tgtId,
          value: dist + distNoiseM
        })
        seq += 1
      }
    }
  }

  return { knownPoints, observations, truth }
}

/**
 * Register Wave 3A v0.7.0 Geodetic Adjustment, DIA, 3D GNSS, and Sparse Benchmark routes.
 */
export function registerSurveyAdjustmentV070Routes(router: Router, runtime: ServerRuntime): void {
  const authorize = (request: Request): boolean =>
    isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)

  // 1. POST /v1/engineering/adjustment/dia
  router.add('POST', '/v1/engineering/adjustment/dia', async (request) => {
    if (!authorize(request)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 4 * 1024 * 1024)
    if (!body.ok) return body.response

    const rawObj = body.value && typeof body.value === 'object' ? (body.value as Record<string, unknown>) : {}
    const withDefaultDomain = 'domain' in rawObj ? rawObj : { ...rawObj, domain: 'plane' }
    const parsed = DiaRequestSchema.safeParse(withDefaultDomain)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    }

    try {
      const data = parsed.data
      if (data.domain === 'plane') {
        const baseOpts = {
          knownPoints: data.knownPoints as PlaneKnownPoint[],
          observations: data.observations as PlaneObservationInput[],
          datumMode: data.datumMode,
          coordinateOrder: data.coordinateOrder,
          gradePreset: data.gradePreset as PlaneGradePresetId | undefined,
          directionSigmaArcSec: data.directionSigmaArcSec,
          distanceFixedMm: data.distanceFixedMm,
          distancePpm: data.distancePpm,
          enableHvce: data.enableHvce,
          alpha0: data.alpha0,
          beta0: data.beta0,
          globalAlpha: data.globalAlpha,
          skipFreeComparison: true
        }
        const dia = data.runIterativeDia === false
          ? null
          : runPlaneNetworkBaardaDia({
              ...baseOpts,
              maxRemovals: data.maxRemovals,
              minRedundancy: data.minRedundancy
            })
        const robustSolution =
          data.enableRobustIgg3 || data.includeRobustComparison || data.runIterativeDia === false
            ? solveRigorousPlaneNetwork({
                ...baseOpts,
                enableRobustIgg3: data.enableRobustIgg3 ?? true,
                robustMode: data.robustMode ?? 'huber-igg3'
              })
            : null
        return jsonResponse({
          domain: 'plane',
          ...(dia ? { dia } : {}),
          ...(robustSolution ? { robustSolution } : {})
        })
      }

      const baseHeightOpts = {
        benchmarks: data.benchmarks as HeightKnownBenchmark[],
        observations: data.observations as HeightObservationInput[],
        datumMode: data.datumMode,
        weightingMode: data.weightingMode,
        gradePreset: data.gradePreset as HeightGradePresetId | undefined,
        priorUnitWeightSigma: data.priorUnitWeightSigma,
        alpha0: data.alpha0,
        beta0: data.beta0,
        globalAlpha: data.globalAlpha,
        skipFreeComparison: true
      }
      const dia = data.runIterativeDia === false
        ? null
        : runHeightNetworkBaardaDia({
            ...baseHeightOpts,
            maxRemovals: data.maxRemovals,
            minRedundancy: data.minRedundancy
          })
      const robustSolution =
        data.enableRobustIgg3 || data.includeRobustComparison || data.runIterativeDia === false
          ? solveRigorousHeightNetwork({
              ...baseHeightOpts,
              enableRobustIgg3: data.enableRobustIgg3 ?? true,
              robustMode: data.robustMode ?? 'huber-igg3'
            })
          : null
      return jsonResponse({
        domain: 'height',
        ...(dia ? { dia } : {}),
        ...(robustSolution ? { robustSolution } : {})
      })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'DIA adjustment failed')
    }
  })

  // 2. POST /v1/engineering/adjustment/gnss-3d
  router.add('POST', '/v1/engineering/adjustment/gnss-3d', async (request) => {
    if (!authorize(request)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 4 * 1024 * 1024)
    if (!body.ok) return body.response

    const parsed = Gnss3dRequestSchema.safeParse(body.value)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    }

    try {
      const data = parsed.data
      const ellipsoid = data.ellipsoid ?? 'CGCS2000'
      const grade: GnssGradeId = data.gnssGrade ?? 'C'

      let convertedPoints: unknown[] | undefined
      if (data.convertPoints) {
        const { direction, points } = data.convertPoints
        convertedPoints = points.map((pt) => {
          if (direction === 'blh-to-ecef') {
            return geodeticToEcef({ latDeg: pt.latDeg!, lonDeg: pt.lonDeg!, heightM: pt.heightM ?? 0 }, ellipsoid)
          }
          if (direction === 'ecef-to-blh') {
            return ecefToGeodetic({ x: pt.x!, y: pt.y!, z: pt.z! }, ellipsoid)
          }
          if (!data.originBlh) throw new Error('originBlh is required for NEU conversions')
          if (direction === 'blh-to-neu') {
            return geodeticToNeu({ latDeg: pt.latDeg!, lonDeg: pt.lonDeg!, heightM: pt.heightM ?? 0 }, data.originBlh, ellipsoid)
          }
          return neuToGeodetic({ n: pt.n!, e: pt.e!, u: pt.u! }, data.originBlh, ellipsoid)
        })
      }

      const baselines = (data.gnssBaselines ?? []) as GnssBaselineInput[]
      if (data.qaOnly) {
        const loops = checkGnssLoops(baselines, grade, data.explicitLoops)
        const repeatBaselines = checkGnssRepeatBaselines(baselines, grade)
        return jsonResponse({
          qaOnly: true,
          grade,
          loops,
          repeatBaselines,
          allLoopsPassed: loops.every((l) => l.passed),
          allRepeatsPassed: repeatBaselines.every((r) => r.passed),
          ...(convertedPoints ? { convertedPoints } : {})
        })
      }

      const solution = solveCombined3dNetwork({
        knownPoints: data.knownPoints,
        seedCoordinates: data.seedCoordinates,
        terrestrialObservations: data.terrestrialObservations as Terrestrial3dObservationInput[] | undefined,
        gnssBaselines: baselines,
        datumMode: data.datumMode,
        coordinateFrame: data.coordinateFrame,
        ellipsoid,
        originBlh: data.originBlh,
        gnssGrade: grade,
        explicitLoops: data.explicitLoops,
        enableHvce: data.enableHvce,
        alpha0: data.alpha0,
        beta0: data.beta0,
        globalAlpha: data.globalAlpha
      })

      return jsonResponse({
        solution,
        ...(convertedPoints ? { convertedPoints } : {})
      })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : '3D GNSS adjustment failed')
    }
  })

  // 3. POST /v1/engineering/adjustment/sparse-benchmark
  router.add('POST', '/v1/engineering/adjustment/sparse-benchmark', async (request) => {
    if (!authorize(request)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 8 * 1024 * 1024)
    if (!body.ok) return body.response

    const parsed = SparseBenchmarkRequestSchema.safeParse(body.value)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    }

    try {
      const data = parsed.data
      if (data.observations && data.observations.length > 0) {
        const t0 = performance.now()
        const solution = solveRigorousPlaneNetwork({
          knownPoints: (data.knownPoints ?? []) as PlaneKnownPoint[],
          observations: data.observations as PlaneObservationInput[],
          datumMode: data.datumMode,
          coordinateOrder: data.coordinateOrder,
          gradePreset: data.gradePreset as PlaneGradePresetId | undefined,
          solverMode: data.solverMode ?? 'sparse',
          skipFreeComparison: true
        })
        const elapsedMs = performance.now() - t0
        return jsonResponse({
          mode: 'custom-network',
          elapsedMs,
          solution
        })
      }

      const stationCount = data.benchmarkStationCount ?? 150
      const pairSpacingM = data.pairSpacingM ?? 60
      const bench = buildCpiiiStripBenchmarkNetwork(stationCount, pairSpacingM)
      const t0 = performance.now()
      const sparseSol = solveRigorousPlaneNetwork({
        knownPoints: bench.knownPoints,
        observations: bench.observations,
        datumMode: 'fixed',
        gradePreset: 'cpiii-1sec',
        solverMode: 'sparse',
        skipFreeComparison: true
      })
      const elapsedMs = performance.now() - t0

      let maxErrorVsTruthMm = 0
      for (const pt of sparseSol.points) {
        const truthPt = bench.truth.get(pt.id)
        if (!truthPt) continue
        const errMm = Math.hypot(pt.x - truthPt.x, pt.y - truthPt.y) * 1_000
        if (errMm > maxErrorVsTruthMm) maxErrorVsTruthMm = errMm
      }

      let maxDiffVsDenseMm: number | undefined
      if (data.compareDense && stationCount <= 40) {
        const denseSol = solveRigorousPlaneNetwork({
          knownPoints: bench.knownPoints,
          observations: bench.observations,
          datumMode: 'fixed',
          gradePreset: 'cpiii-1sec',
          solverMode: 'dense',
          skipFreeComparison: true
        })
        const denseById = new Map(denseSol.points.map((p) => [p.id, p]))
        maxDiffVsDenseMm = 0
        for (const pt of sparseSol.points) {
          const dp = denseById.get(pt.id)
          if (!dp) continue
          const diff = Math.hypot(pt.x - dp.x, pt.y - dp.y) * 1_000
          if (diff > maxDiffVsDenseMm) maxDiffVsDenseMm = diff
        }
      }

      return jsonResponse({
        mode: 'cpiii-strip-benchmark',
        stationCount,
        elapsedMs,
        converged: sparseSol.converged,
        solverUsed: sparseSol.solverUsed,
        unknownParameterCount: sparseSol.unknownParameterCount,
        unknownPointCount: sparseSol.unknownPointCount,
        stationOrientationCount: sparseSol.stationOrientationCount,
        observationCount: sparseSol.observationCount,
        degreesOfFreedom: sparseSol.degreesOfFreedom,
        iterations: sparseSol.iterations,
        sigma0: sparseSol.sigma0,
        bandwidthStats: sparseSol.bandwidthStats,
        maxErrorVsTruthMm,
        ...(maxDiffVsDenseMm !== undefined ? { maxDiffVsDenseMm } : {})
      })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'Sparse benchmark failed')
    }
  })
}
