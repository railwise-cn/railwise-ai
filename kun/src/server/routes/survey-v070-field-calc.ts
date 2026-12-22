/**
 * RailWise AI v0.7.0 — Field Calculation, Coordinate Workbench & Interop REST Routes
 *
 * Exposes production HTTP routes for:
 *  - POST /v1/engineering/field-calc/polar-stakeout
 *  - POST /v1/engineering/field-calc/alignment-forward
 *  - POST /v1/engineering/field-calc/alignment-inverse
 *  - POST /v1/engineering/field-calc/alignment-landxml
 *  - POST /v1/engineering/field-calc/shield-attitude
 *  - POST /v1/engineering/field-calc/section-overbreak
 *  - POST /v1/engineering/field-calc/geotech-check
 *  - POST /v1/engineering/coordinate-workbench/fit
 *  - POST /v1/engineering/coordinate-workbench/transform
 *  - POST /v1/engineering/coordinate-workbench/height-fit
 *  - POST /v1/engineering/coordinate-workbench/gauss-reduction
 *  - POST /v1/engineering/interop/export-cass-dat
 *  - POST /v1/engineering/interop/export-cosa-in3
 */

import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  computePolarStakeout,
  evaluateAxialForce,
  evaluateCrossSectionOverbreak,
  evaluateInclinometerProfile,
  evaluateShieldGuidance,
  evaluateWaterLevel,
  type AxialForceInput,
  type CrossSectionOverbreakInput,
  type InclinometerProfileInput,
  type PolarStakeoutInput,
  type ShieldGuidanceInput,
  type WaterLevelInput
} from '../../engineering/survey-field-math-tools.js'
import {
  buildAlignment3dModel,
  computeAlignment3dInverse,
  evaluateAlignment3dForward,
  exportAlignmentToLandXml12,
  importAlignmentFromLandXml12,
  type Alignment3dInput,
  type Alignment3dModel
} from '../../engineering/survey-alignment-3d.js'
import {
  applyMultiModelHeight,
  applyNonlinearHelmert7,
  applySimilarity2d,
  fitMultiModelHeight,
  fitNonlinearHelmert7,
  fitSimilarity2dRobust,
  type HeightFittingModelKind,
  type Helmert7ModelKind,
  type MultiModelHeightControl,
  type MultiModelHeightFitResult,
  type NonlinearHelmert7Control,
  type NonlinearHelmert7Parameters,
  type RobustIgg3Options,
  type RotationModel,
  type Similarity2dParameters,
  type Similarity2dRobustControl
} from '../../engineering/survey-coordinate-transform.js'
import {
  computeGaussDirectionReduction,
  computeGaussDistanceReduction,
  designEngineeringCoordinateSystem,
  projectEngineeringForward,
  projectEngineeringInverse,
  type EngineeringCoordinateSystemConfig,
  type EngineeringCrsDesignInput,
  type GaussDirectionReductionInput,
  type GaussDistanceReductionInput
} from '../../engineering/survey-geodesy-projection.js'
import {
  buildCosaIn3Text,
  buildSouthCassDatText,
  type CosaIn3ExportInput,
  type SouthCassDatOptions,
  type SouthCassDatPoint
} from '../../engineering/survey-dxf-cosa-export.js'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function resolveAlignmentModel(payload: Record<string, unknown>): Alignment3dModel {
  if (typeof payload.landXml === 'string' && payload.landXml.trim()) {
    return importAlignmentFromLandXml12(payload.landXml)
  }
  const raw = isPlainObject(payload.alignment) ? payload.alignment : payload
  return buildAlignment3dModel(raw as unknown as Alignment3dInput)
}

function addPostJsonRoute(
  router: Router,
  runtime: ServerRuntime,
  path: string,
  handler: (body: Record<string, unknown>) => JsonResponse | Promise<JsonResponse>
): void {
  router.add('POST', path, async (request) => {
    if (!isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)) {
      return ERRORS.unauthorized()
    }
    const parsed = await readJsonBody(request, 8 * 1024 * 1024)
    if (!parsed.ok) return parsed.response
    if (!isPlainObject(parsed.value)) {
      return ERRORS.validation('Request body must be a JSON object.')
    }
    try {
      const response = await handler(parsed.value)
      response.headers['cache-control'] = 'no-store'
      return response
    } catch (error) {
      return ERRORS.validation(errorMessage(error))
    }
  })
}

export function registerSurveyFieldCalcRoutes(router: Router, runtime: ServerRuntime): void {
  // 1. Polar Stakeout (极坐标放样)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/polar-stakeout', (body) => {
    if (!isPlainObject(body.station) || !isPlainObject(body.backsight) || !Array.isArray(body.targets)) {
      return ERRORS.validation('Polar stakeout requires station, backsight, and targets array.')
    }
    const result = computePolarStakeout(body as unknown as PolarStakeoutInput)
    return jsonResponse({ ok: true, result })
  })

  // 2. 3D Alignment Forward Calculation (三维曲线正算)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/alignment-forward', (body) => {
    const model = resolveAlignmentModel(body)
    const isDisplayStation = Boolean(body.isDisplayStation)
    const stationZoneIndex = typeof body.stationZoneIndex === 'number' ? body.stationZoneIndex : undefined

    if (Array.isArray(body.stations)) {
      const points = body.stations.map((entry) => {
        if (typeof entry === 'number') {
          return evaluateAlignment3dForward(model, entry, { isDisplayStation, stationZoneIndex })
        }
        if (isPlainObject(entry) && typeof entry.stationM === 'number') {
          return evaluateAlignment3dForward(model, entry.stationM, {
            lateralOffsetM: typeof entry.lateralOffsetM === 'number' ? entry.lateralOffsetM : 0,
            verticalOffsetM: typeof entry.verticalOffsetM === 'number' ? entry.verticalOffsetM : 0,
            isDisplayStation: typeof entry.isDisplayStation === 'boolean' ? entry.isDisplayStation : isDisplayStation,
            stationZoneIndex: typeof entry.stationZoneIndex === 'number' ? entry.stationZoneIndex : stationZoneIndex
          })
        }
        throw new Error('Each item in stations must be a number or { stationM, lateralOffsetM?, verticalOffsetM? }.')
      })
      return jsonResponse({
        ok: true,
        alignmentSummary: {
          name: model.name,
          startContinuousS: model.startContinuousS,
          endContinuousS: model.endContinuousS,
          totalLengthM: model.totalLengthM,
          elementCount: model.elements.length,
          verticalCurveCount: model.verticalCurves.length,
          stationEquationCount: model.stationEquations.length
        },
        elements: model.elements,
        results: points
      })
    }

    if (typeof body.stationM !== 'number' || !Number.isFinite(body.stationM)) {
      return ERRORS.validation('alignment-forward requires either `stationM` (number) or `stations` (array).')
    }
    const point = evaluateAlignment3dForward(model, body.stationM, {
      lateralOffsetM: typeof body.lateralOffsetM === 'number' ? body.lateralOffsetM : 0,
      verticalOffsetM: typeof body.verticalOffsetM === 'number' ? body.verticalOffsetM : 0,
      isDisplayStation,
      stationZoneIndex
    })
    return jsonResponse({ ok: true, result: point, elements: model.elements })
  })

  // 3. 3D Alignment Curved-Segment Analytic Newton Inverse (三维曲线解析反算)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/alignment-inverse', (body) => {
    const model = resolveAlignmentModel(body)
    if (Array.isArray(body.targets)) {
      const results = body.targets.map((pt, idx) => {
        if (!isPlainObject(pt)) throw new Error(`targets[${idx}] must be an object with n/e (or x/y).`)
        const n = typeof pt.n === 'number' ? pt.n : typeof pt.x === 'number' ? pt.x : Number.NaN
        const e = typeof pt.e === 'number' ? pt.e : typeof pt.y === 'number' ? pt.y : Number.NaN
        if (!Number.isFinite(n) || !Number.isFinite(e)) {
          throw new Error(`targets[${idx}] requires finite coordinates n/e (or x/y).`)
        }
        const inv = computeAlignment3dInverse(model, { n, e })
        return {
          pointId: typeof pt.id === 'string' && pt.id.trim() ? pt.id : `P${idx + 1}`,
          ...inv
        }
      })
      return jsonResponse({ ok: true, results })
    }

    const rawPt = isPlainObject(body.target) ? body.target : body
    const n = typeof rawPt.n === 'number' ? rawPt.n : typeof rawPt.x === 'number' ? rawPt.x : Number.NaN
    const e = typeof rawPt.e === 'number' ? rawPt.e : typeof rawPt.y === 'number' ? rawPt.y : Number.NaN
    if (!Number.isFinite(n) || !Number.isFinite(e)) {
      return ERRORS.validation('alignment-inverse requires target `{ n, e }` (or `{ x, y }`) or `targets` array.')
    }
    const result = computeAlignment3dInverse(model, { n, e })
    return jsonResponse({ ok: true, result })
  })

  // 4. LandXML 1.2 Alignment Import / Export
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/alignment-landxml', (body) => {
    const action = typeof body.action === 'string' ? body.action.toLowerCase() : typeof body.xml === 'string' ? 'import' : 'export'
    if (action === 'import') {
      if (typeof body.xml !== 'string' || !body.xml.trim()) {
        return ERRORS.validation('LandXML import requires non-empty `xml` string.')
      }
      const model = importAlignmentFromLandXml12(body.xml)
      return jsonResponse({ ok: true, action: 'import', alignment: model })
    }
    if (action === 'export') {
      const model = resolveAlignmentModel(body)
      const xml = exportAlignmentToLandXml12(model)
      return jsonResponse({
        ok: true,
        action: 'export',
        fileName: `${model.name.replace(/[^\w.-]+/g, '_')}.xml`,
        mimeType: 'application/xml;charset=utf-8',
        xml,
        alignment: model
      })
    }
    return ERRORS.validation('action must be either "import" or "export".')
  })

  // 5. Shield Attitude Guidance (盾构导向姿态评估)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/shield-attitude', (body) => {
    if (!isPlainObject(body.headPosition) || !isPlainObject(body.tailPosition) || !isPlainObject(body.designAxis)) {
      return ERRORS.validation('shield-attitude requires headPosition, tailPosition, and designAxis.')
    }
    const result = evaluateShieldGuidance(body as unknown as ShieldGuidanceInput)
    return jsonResponse({ ok: true, result })
  })

  // 6. Tunnel Cross-Section Overbreak / Underbreak & Clearance Check (隧道断面超欠挖检核)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/section-overbreak', (body) => {
    if (typeof body.sectionId !== 'string' || !Array.isArray(body.measuredProfile)) {
      return ERRORS.validation('section-overbreak requires sectionId and measuredProfile array.')
    }
    const result = evaluateCrossSectionOverbreak(body as unknown as CrossSectionOverbreakInput)
    return jsonResponse({ ok: true, result })
  })

  // 7. Geotechnical Check (基坑测斜 / 支撑轴力 / 地下水位检核)
  addPostJsonRoute(router, runtime, '/v1/engineering/field-calc/geotech-check', (body) => {
    const kind = typeof body.kind === 'string' ? body.kind.toLowerCase() : ''
    const payload = isPlainObject(body.payload) ? body.payload : body
    if (kind === 'inclinometer') {
      const result = evaluateInclinometerProfile(payload as unknown as InclinometerProfileInput)
      return jsonResponse({ ok: true, kind, result })
    }
    if (kind === 'axial-force' || kind === 'axial_force' || kind === 'strut') {
      const result = evaluateAxialForce(payload as unknown as AxialForceInput)
      return jsonResponse({ ok: true, kind: 'axial-force', result })
    }
    if (kind === 'water-level' || kind === 'water_level' || kind === 'groundwater') {
      const result = evaluateWaterLevel(payload as unknown as WaterLevelInput)
      return jsonResponse({ ok: true, kind: 'water-level', result })
    }
    return ERRORS.validation('geotech-check requires kind: "inclinometer" | "axial-force" | "water-level".')
  })

  // 8. Coordinate Workbench: Fit 4-param / Bursa-Wolf 7-param / Molodensky-Badekas 7-param
  addPostJsonRoute(router, runtime, '/v1/engineering/coordinate-workbench/fit', (body) => {
    const mode = typeof body.mode === 'string' ? body.mode.toLowerCase() : 'bursa-wolf-7'
    const robust = isPlainObject(body.robust) ? (body.robust as unknown as RobustIgg3Options) : undefined
    if (!Array.isArray(body.controls) || body.controls.length === 0) {
      return ERRORS.validation('coordinate-workbench/fit requires a non-empty `controls` array.')
    }

    if (mode === 'similarity-2d' || mode === '4param' || mode === 'four-parameter') {
      const fitted = fitSimilarity2dRobust(body.controls as unknown as Similarity2dRobustControl[], robust)
      if (!fitted) return ERRORS.validation('Failed to fit 4-parameter 2D similarity transform (check geometry / point count).')
      return jsonResponse({ ok: true, mode: 'similarity-2d', result: fitted })
    }

    if (mode === 'bursa-wolf-7' || mode === 'bursa-wolf' || mode === 'molodensky-badekas-7' || mode === 'molodensky-badekas') {
      const model: Helmert7ModelKind = mode.includes('molodensky') ? 'molodensky-badekas' : 'bursa-wolf'
      const rotationModel: RotationModel = body.rotationModel === 'rodrigues' ? 'rodrigues' : 'euler-zyx'
      const fitted = fitNonlinearHelmert7(body.controls as unknown as NonlinearHelmert7Control[], {
        model,
        rotationModel,
        robust
      })
      if (!fitted) return ERRORS.validation('Failed to fit nonlinear 7-parameter transform (at least 3 non-collinear 3D control points required).')
      return jsonResponse({ ok: true, mode: `${model}-7`, result: fitted })
    }

    return ERRORS.validation('Unsupported fit mode. Use "similarity-2d", "bursa-wolf-7", or "molodensky-badekas-7".')
  })

  // 9. Coordinate Workbench: Batch Target Transform (4-param / 7-param / Independent Engineering CRS)
  addPostJsonRoute(router, runtime, '/v1/engineering/coordinate-workbench/transform', (body) => {
    const mode = typeof body.mode === 'string' ? body.mode.toLowerCase() : ''
    if (!Array.isArray(body.points)) {
      return ERRORS.validation('coordinate-workbench/transform requires a `points` array.')
    }

    if (mode === 'similarity-2d' || mode === '4param') {
      if (!isPlainObject(body.parameters)) return ERRORS.validation('similarity-2d transform requires `parameters`.')
      const params = body.parameters as unknown as Similarity2dParameters
      const results = body.points.map((pt, idx) => {
        if (!isPlainObject(pt)) throw new Error(`points[${idx}] must be an object.`)
        const out = applySimilarity2d(Number(pt.x), Number(pt.y), params)
        return {
          id: typeof pt.id === 'string' && pt.id ? pt.id : `T${idx + 1}`,
          code: typeof pt.code === 'string' ? pt.code : '',
          x: out.x,
          y: out.y,
          ...(typeof pt.height === 'number' && Number.isFinite(pt.height) ? { height: pt.height } : {})
        }
      })
      return jsonResponse({ ok: true, mode: 'similarity-2d', results })
    }

    if (mode === 'bursa-wolf-7' || mode === 'molodensky-badekas-7' || mode === 'helmert-7') {
      if (!isPlainObject(body.parameters)) return ERRORS.validation('7-parameter transform requires `parameters`.')
      const params = body.parameters as unknown as NonlinearHelmert7Parameters
      const results = body.points.map((pt, idx) => {
        if (!isPlainObject(pt)) throw new Error(`points[${idx}] must be an object.`)
        const out = applyNonlinearHelmert7(Number(pt.x), Number(pt.y), Number(pt.z ?? pt.height ?? 0), params)
        return {
          id: typeof pt.id === 'string' && pt.id ? pt.id : `T${idx + 1}`,
          code: typeof pt.code === 'string' ? pt.code : '',
          x: out.x,
          y: out.y,
          z: out.z,
          height: out.z
        }
      })
      return jsonResponse({ ok: true, mode, results })
    }

    if (mode === 'engineering-crs-forward' || mode === 'engineering-crs-inverse') {
      if (!isPlainObject(body.config)) return ERRORS.validation('Engineering CRS transform requires `config`.')
      const config = body.config as unknown as EngineeringCoordinateSystemConfig
      if (mode === 'engineering-crs-forward') {
        const results = body.points.map((pt, idx) => {
          if (!isPlainObject(pt)) throw new Error(`points[${idx}] must be an object.`)
          const fwd = projectEngineeringForward(
            {
              latitudeDeg: Number(pt.latitudeDeg ?? pt.lat ?? pt.B),
              longitudeDeg: Number(pt.longitudeDeg ?? pt.lon ?? pt.L),
              ...(typeof pt.normalHeightM === 'number' ? { normalHeightM: pt.normalHeightM } : {}),
              ...(typeof pt.ellipsoidalHeightM === 'number' ? { ellipsoidalHeightM: pt.ellipsoidalHeightM } : {})
            },
            config
          )
          return {
            id: typeof pt.id === 'string' && pt.id ? pt.id : `T${idx + 1}`,
            code: typeof pt.code === 'string' ? pt.code : '',
            ...fwd
          }
        })
        return jsonResponse({ ok: true, mode, results })
      }
      const results = body.points.map((pt, idx) => {
        if (!isPlainObject(pt)) throw new Error(`points[${idx}] must be an object.`)
        const inv = projectEngineeringInverse(
          {
            x: Number(pt.x),
            y: Number(pt.y),
            ...(typeof pt.normalHeightM === 'number' ? { normalHeightM: pt.normalHeightM } : {}),
            ...(typeof pt.ellipsoidalHeightM === 'number' ? { ellipsoidalHeightM: pt.ellipsoidalHeightM } : {})
          },
          config
        )
        return {
          id: typeof pt.id === 'string' && pt.id ? pt.id : `T${idx + 1}`,
          ...inv
        }
      })
      return jsonResponse({ ok: true, mode, results })
    }

    return ERRORS.validation(
      'Unsupported transform mode. Use "similarity-2d", "bursa-wolf-7", "molodensky-badekas-7", "engineering-crs-forward", or "engineering-crs-inverse".'
    )
  })

  // 10. Coordinate Workbench: Multi-Model Height Fitting (LOOCV) + Optional Target Prediction
  addPostJsonRoute(router, runtime, '/v1/engineering/coordinate-workbench/height-fit', (body) => {
    if (!Array.isArray(body.controls) || body.controls.length < 3) {
      return ERRORS.validation('height-fit requires at least 3 control points in `controls`.')
    }
    const preferredModel =
      typeof body.preferredModel === 'string' ? (body.preferredModel as HeightFittingModelKind | 'auto') : 'auto'
    const fit: MultiModelHeightFitResult = fitMultiModelHeight(
      body.controls as unknown as MultiModelHeightControl[],
      {
        preferredModel,
        ...(typeof body.movingPower === 'number' ? { movingPower: body.movingPower } : {}),
        ...(typeof body.movingEpsilonM === 'number' ? { movingEpsilonM: body.movingEpsilonM } : {})
      }
    )

    const targetResults = Array.isArray(body.targets)
      ? body.targets.map((pt, idx) => {
          if (!isPlainObject(pt)) throw new Error(`targets[${idx}] must be an object.`)
          const pred = applyMultiModelHeight(
            Number(pt.x),
            Number(pt.y),
            Number(pt.sourceHeight ?? pt.height ?? 0),
            fit,
            preferredModel !== 'auto' ? preferredModel : undefined
          )
          return {
            id: typeof pt.id === 'string' && pt.id ? pt.id : `H${idx + 1}`,
            x: Number(pt.x),
            y: Number(pt.y),
            sourceHeight: Number(pt.sourceHeight ?? pt.height ?? 0),
            ...pred
          }
        })
      : undefined

    return jsonResponse({
      ok: true,
      result: fit,
      ...(targetResults ? { targetResults } : {})
    })
  })

  // 11. Coordinate Workbench: Gauss (t - T) Direction Reduction, Distance Deformation & Independent CRS Design
  addPostJsonRoute(router, runtime, '/v1/engineering/coordinate-workbench/gauss-reduction', (body) => {
    const operation = typeof body.operation === 'string' ? body.operation.toLowerCase() : 'combined'

    if (operation === 'direction') {
      const direction = computeGaussDirectionReduction(body as unknown as GaussDirectionReductionInput)
      return jsonResponse({ ok: true, operation, direction })
    }
    if (operation === 'distance') {
      const distance = computeGaussDistanceReduction(body as unknown as GaussDistanceReductionInput)
      return jsonResponse({ ok: true, operation, distance })
    }
    if (operation === 'design-crs') {
      const design = designEngineeringCoordinateSystem(body as unknown as EngineeringCrsDesignInput)
      return jsonResponse({ ok: true, operation, design })
    }
    if (operation === 'forward') {
      if (!isPlainObject(body.point) || !isPlainObject(body.config)) {
        return ERRORS.validation('gauss-reduction forward requires `point` and `config`.')
      }
      const forward = projectEngineeringForward(
        body.point as unknown as Parameters<typeof projectEngineeringForward>[0],
        body.config as unknown as EngineeringCoordinateSystemConfig
      )
      return jsonResponse({ ok: true, operation, forward })
    }
    if (operation === 'inverse') {
      if (!isPlainObject(body.point) || !isPlainObject(body.config)) {
        return ERRORS.validation('gauss-reduction inverse requires `point` and `config`.')
      }
      const inverse = projectEngineeringInverse(
        body.point as unknown as Parameters<typeof projectEngineeringInverse>[0],
        body.config as unknown as EngineeringCoordinateSystemConfig
      )
      return jsonResponse({ ok: true, operation, inverse })
    }

    // Default combined mode: compute both (t - T) direction reduction AND distance projection deformation!
    const dirInput = isPlainObject(body.directionInput)
      ? (body.directionInput as unknown as GaussDirectionReductionInput)
      : isPlainObject(body.from) && isPlainObject(body.to)
        ? (body as unknown as GaussDirectionReductionInput)
        : null
    const distInput = isPlainObject(body.distanceInput)
      ? (body.distanceInput as unknown as GaussDistanceReductionInput)
      : typeof body.distanceM === 'number' && typeof body.meanLatitudeDeg === 'number'
        ? (body as unknown as GaussDistanceReductionInput)
        : null

    if (!dirInput && !distInput) {
      return ERRORS.validation(
        'gauss-reduction requires `from`/`to` (for direction), `distanceM`/`meanLatitudeDeg` (for distance), or `operation`.'
      )
    }

    const direction = dirInput ? computeGaussDirectionReduction(dirInput) : undefined
    const resolvedDistInput: GaussDistanceReductionInput | null =
      distInput ??
      (direction
        ? {
            distanceM: direction.chordLengthM,
            y1M: direction.ym1,
            y2M: direction.ym2,
            meanLatitudeDeg: direction.meanLatitudeDeg,
            azimuthDeg: direction.chordAzimuthDeg,
            ellipsoid: direction.ellipsoidId,
            groundNormalHeightM: typeof body.groundNormalHeightM === 'number' ? body.groundNormalHeightM : 0,
            heightAnomalyM: typeof body.heightAnomalyM === 'number' ? body.heightAnomalyM : 0,
            offsetElevationM: typeof body.offsetElevationM === 'number' ? body.offsetElevationM : 0,
            specLimitCmPerKm: typeof body.specLimitCmPerKm === 'number' ? body.specLimitCmPerKm : 2.5
          }
        : null)
    const distance = resolvedDistInput ? computeGaussDistanceReduction(resolvedDistInput) : undefined
    return jsonResponse({ ok: true, operation: 'combined', ...(direction ? { direction } : {}), ...(distance ? { distance } : {}) })
  })

  // 12. Interop Export: South CASS .dat (PointId,Code,East,North,Elevation)
  addPostJsonRoute(router, runtime, '/v1/engineering/interop/export-cass-dat', (body) => {
    if (!Array.isArray(body.points) || body.points.length === 0) {
      return ERRORS.validation('export-cass-dat requires a non-empty `points` array.')
    }
    const options = isPlainObject(body.options) ? (body.options as unknown as SouthCassDatOptions) : undefined
    const content = buildSouthCassDatText(body.points as unknown as SouthCassDatPoint[], options)
    const baseName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'survey-points.dat'
    const fileName = baseName.toLowerCase().endsWith('.dat') ? baseName : `${baseName}.dat`
    return jsonResponse({
      ok: true,
      fileName,
      mimeType: 'text/plain;charset=utf-8',
      pointCount: body.points.length,
      content
    })
  })

  // 13. Interop Export: COSA .in3 3D Observation / Control Network
  addPostJsonRoute(router, runtime, '/v1/engineering/interop/export-cosa-in3', (body) => {
    if (!isPlainObject(body.priors) || !Array.isArray(body.knownPoints) || !Array.isArray(body.stations)) {
      return ERRORS.validation('export-cosa-in3 requires `priors`, `knownPoints`, and `stations`.')
    }
    const input = body as unknown as CosaIn3ExportInput
    const content = buildCosaIn3Text(input)
    const baseName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'network-3d.in3'
    const fileName = baseName.toLowerCase().endsWith('.in3') ? baseName : `${baseName}.in3`
    const observationCount = input.stations.reduce((sum, st) => sum + st.observations.length, 0)
    return jsonResponse({
      ok: true,
      fileName,
      mimeType: 'text/plain;charset=utf-8',
      stationCount: input.stations.length,
      observationCount,
      content
    })
  })
}
