/**
 * Monitoring v0.7.0 Advanced Analysis, Forecasting, Datum Stability, Profile/Peck/Clearance/TQI,
 * Unified Alarm/Clearance Lifecycle, Crossing Express & 9-Type Special Report REST Routes
 */

import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  runMonitoringSignalPipeline,
  type MonitoringSignalPipelineInput
} from '../../engineering/monitoring-signal-engine.js'
import {
  runMultiModelForecast,
  type MultiModelForecastInput
} from '../../engineering/monitoring-forecast-engine.js'
import {
  evaluateGb50911BenchmarkStability,
  runIterativeRobustSTransformation,
  runPelzerGlobalCongruenceTest,
  type Gb50911StabilityInput,
  type PelzerEpochInput,
  type RobustSTransformInput
} from '../../engineering/monitoring-datum-stability.js'
import {
  analyzeLongitudinalProfile,
  buildMileageTimeHeatmap,
  evaluateTrackTqi200m,
  evaluateTunnelClearanceEnvelope,
  fitPeckGaussianTrough,
  type ClearanceEpochInput,
  type LongitudinalProfilePoint,
  type MetroClearanceEnvelopeOptions,
  type MileageTimeObservation,
  type PeckTroughInput,
  type TrackGeometrySample,
  type TrackTqiLineClass,
  type TunnelDesignTemplateSpec
} from '../../engineering/monitoring-profile-tqi.js'
import {
  parseLasPointCloud,
  parsePointCloudText,
  slicePointCloudAlongCenterline,
  type Centerline3DVertex,
  type PointCloud3DPoint
} from '../../engineering/survey-laser-scan-convergence.js'
import {
  auditInclinometerDeepProfile,
  reconstructTunnelSaaSection,
  type InclinometerDeepAuditInput
} from '../../engineering/hsr-settlement-and-tunnel-saa.js'
import {
  AlarmLedgerStore,
  defaultAlarmLedgerPath,
  evaluateUnifiedMonitoringAlarm,
  fuseMultiIndicatorAlarms,
  verifyAlarmClearanceEligibility,
  type AlarmLifecycleState,
  type AlarmSeverity,
  type MonitoringAlarmEpochObservation,
  type UnifiedAlarmEvaluationInput
} from '../../engineering/monitoring-alarm-lifecycle.js'
import {
  buildCrossingExpressArtifacts,
  buildCrossingExpressCards,
  parseAutomatedTotalStationCrossingCsv,
  parseShanghaiHuahuanStaticLevelCsv,
  runCrossingExpressReport,
  type CrossingExpressReportInput,
  type CrossingStage,
  type CrossingThresholds,
  type CrossingWindowInterval
} from '../../engineering/survey-crossing-express.js'
import {
  generateMonitoringSpecialReport,
  MONITORING_SPECIAL_REPORT_CATALOG,
  type MonitoringSpecialReportInput
} from '../../engineering/monitoring-special-reports.js'
import {
  evaluatePitBaseStability,
  solveFoundationPitMMethod,
  solveShieldTunnelSettlement,
  solveSlopeStabilitySlices,
  type FoundationPitMMethodInput,
  type PitBaseStabilityInput,
  type ShieldTunnelSettlementInput,
  type SlopeStabilityInput
} from '../../engineering/geotech-monitoring-mechanics.js'

const runtimeAlarmStores = new WeakMap<ServerRuntime, AlarmLedgerStore>()

function getAlarmStore(runtime: ServerRuntime): AlarmLedgerStore {
  let store = runtimeAlarmStores.get(runtime)
  if (!store) {
    let dbPath: string | undefined
    try {
      const info = runtime.info()
      if (info && typeof info === 'object' && 'workspace' in info && typeof info.workspace === 'string' && info.workspace.trim()) {
        dbPath = defaultAlarmLedgerPath(info.workspace.trim())
      }
    } catch {
      // Fallback to in-memory ledger when runtime has no bound workspace
    }
    store = new AlarmLedgerStore(dbPath ? { dbPath } : { inMemory: true })
    runtimeAlarmStores.set(runtime, store)
  }
  return store
}

function authorizeRequest(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

export function registerMonitoringAdvancedRoutes(router: Router, runtime: ServerRuntime): void {
  const base = '/v1/engineering/monitoring/v070'

  // 1. Signal Filtering, Step/Jump Splice & Thermal/Seasonal Separation
  router.add('POST', `${base}/signal-process`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as Partial<MonitoringSignalPipelineInput> | null
    if (!payload || !Array.isArray(payload.samples) || payload.samples.length === 0) {
      return ERRORS.validation('samples array is required for signal processing')
    }
    try {
      const result = runMonitoringSignalPipeline(payload as MonitoringSignalPipelineInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'signal processing failed')
    }
  })

  // 2. Bidirectional Multi-Model Settlement / Heave Forecasting
  router.add('POST', `${base}/forecast`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as Partial<MultiModelForecastInput> | null
    if (!payload || !Array.isArray(payload.samples) || payload.samples.length < 4) {
      return ERRORS.validation('at least 4 samples are required for multi-model forecasting')
    }
    try {
      const result = runMultiModelForecast(payload as MultiModelForecastInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'forecasting failed')
    }
  })

  // 3. Datum Stability Diagnostics (GB 50911 + Pelzer F-test + 2D/3D Robust S-Transformation)
  router.add('POST', `${base}/datum-stability`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as {
      gb50911?: Gb50911StabilityInput
      pelzer?: { epochs: readonly PelzerEpochInput[]; alpha?: number }
      sTransform?: RobustSTransformInput
    } | null
    if (!payload || (!payload.gb50911 && !payload.pelzer && !payload.sTransform)) {
      return ERRORS.validation('at least one of gb50911, pelzer, or sTransform input is required')
    }
    try {
      const gb50911 = payload.gb50911 ? evaluateGb50911BenchmarkStability(payload.gb50911) : undefined
      const pelzer = payload.pelzer ? runPelzerGlobalCongruenceTest(payload.pelzer) : undefined
      const sTransform = payload.sTransform
        ? runIterativeRobustSTransformation(payload.sTransform)
        : undefined
      return jsonResponse({ ok: true, gb50911, pelzer, sTransform })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'datum stability check failed')
    }
  })

  // 4. Longitudinal Profile, Peck Gaussian Trough Fit & Mileage×Time Heatmap
  router.add('POST', `${base}/profile-peck`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as {
      profilePoints?: readonly LongitudinalProfilePoint[]
      peck?: PeckTroughInput
      heatmapObservations?: readonly MileageTimeObservation[]
    } | null
    if (!payload || (!payload.profilePoints && !payload.peck && !payload.heatmapObservations)) {
      return ERRORS.validation('profilePoints, peck, or heatmapObservations is required')
    }
    try {
      const profile = payload.profilePoints
        ? analyzeLongitudinalProfile(payload.profilePoints)
        : undefined
      const peck = payload.peck ? fitPeckGaussianTrough(payload.peck) : undefined
      const heatmap = payload.heatmapObservations
        ? buildMileageTimeHeatmap(payload.heatmapObservations)
        : undefined
      return jsonResponse({ ok: true, profile, peck, heatmap })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'profile/Peck analysis failed')
    }
  })

  // 5. 3D Point-Cloud Slicing, Multi-Template Clearance Envelopes, 200m TQI & Inclinometer/SAA Audit
  router.add('POST', `${base}/clearance-tqi`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 8 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as {
      pointCloudSlice?: {
        format?: 'xyz' | 'pts' | 'las'
        textContent?: string
        lasBase64?: string
        points3d?: readonly PointCloud3DPoint[]
        centerline: readonly Centerline3DVertex[]
        chainagesM?: readonly number[]
        intervalM?: number
        sliceThicknessM?: number
      }
      clearance?: {
        sectionId: string
        template: TunnelDesignTemplateSpec
        clearance: MetroClearanceEnvelopeOptions
        epochs: readonly ClearanceEpochInput[]
      }
      tqi?: {
        samples: readonly TrackGeometrySample[]
        lineClass?: TrackTqiLineClass
        unitLengthM?: number
      }
      inclinometer?: InclinometerDeepAuditInput
      saa?: Parameters<typeof reconstructTunnelSaaSection>[0]
    } | null

    if (
      !payload ||
      (!payload.pointCloudSlice &&
        !payload.clearance &&
        !payload.tqi &&
        !payload.inclinometer &&
        !payload.saa)
    ) {
      return ERRORS.validation('at least one analysis input (pointCloudSlice, clearance, tqi, inclinometer, saa) is required')
    }

    try {
      let slices
      if (payload.pointCloudSlice) {
        const pcs = payload.pointCloudSlice
        let pts3d: readonly PointCloud3DPoint[] = pcs.points3d ?? []
        if (pcs.lasBase64) {
          pts3d = parseLasPointCloud(Buffer.from(pcs.lasBase64, 'base64')).points
        } else if (pcs.textContent) {
          pts3d = parsePointCloudText(pcs.textContent, pcs.format === 'pts' ? 'pts' : 'xyz').points
        }
        slices = slicePointCloudAlongCenterline(pts3d, pcs.centerline, {
          chainagesM: pcs.chainagesM,
          intervalM: pcs.intervalM,
          sliceThicknessM: pcs.sliceThicknessM
        })
      }

      const clearance = payload.clearance
        ? evaluateTunnelClearanceEnvelope(payload.clearance)
        : undefined
      const tqi = payload.tqi
        ? evaluateTrackTqi200m(payload.tqi.samples, {
            lineClass: payload.tqi.lineClass,
            unitLengthM: payload.tqi.unitLengthM
          })
        : undefined
      const inclinometer = payload.inclinometer
        ? auditInclinometerDeepProfile(payload.inclinometer)
        : undefined
      const saa = payload.saa ? reconstructTunnelSaaSection(payload.saa) : undefined

      return jsonResponse({ ok: true, slices, clearance, tqi, inclinometer, saa })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'clearance/TQI/sensor audit failed')
    }
  })

  // 6. Unified 3-Color Alarm Evaluation + Composite Fusion + Persistent Ledger
  router.add('POST', `${base}/alarms/evaluate`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as {
      items?: readonly UnifiedAlarmEvaluationInput[]
      persist?: boolean
      actor?: string
    } | null
    if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
      return ERRORS.validation('items array is required for alarm evaluation')
    }
    try {
      const evaluations = payload.items.map((item) => evaluateUnifiedMonitoringAlarm(item))
      const compositeGroups = fuseMultiIndicatorAlarms(evaluations)
      const groupByKey = new Map(compositeGroups.map((g) => [g.groupKey, g]))
      const store = getAlarmStore(runtime)
      const records = []
      if (payload.persist !== false) {
        for (const ev of evaluations) {
          const g = groupByKey.get(`${ev.projectId}::${ev.sectionId}`)
          const rec = await store.ingestEvaluation(ev, {
            actor: payload.actor,
            fusionKind:
              g?.fusionKind === 'multi-indicator-composite-alarm'
                ? 'multi-indicator-composite-alarm'
                : 'single-indicator-warning',
            compositeGroupKey: g?.groupKey
          })
          if (rec) records.push(rec)
        }
      }
      return jsonResponse({
        ok: true,
        storageBackend: store.storageBackend,
        evaluations,
        compositeGroups,
        alarms: records
      })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'alarm evaluation failed')
    }
  })

  router.add('GET', `${base}/alarms`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const projectId = url.searchParams.get('projectId') || undefined
    const state = (url.searchParams.get('state') as AlarmLifecycleState | null) || undefined
    const severity = (url.searchParams.get('severity') as AlarmSeverity | null) || undefined
    const store = getAlarmStore(runtime)
    const alarms = await store.listAlarms({ projectId, state, severity })
    return jsonResponse({ ok: true, storageBackend: store.storageBackend, alarms })
  })

  router.add('POST', `${base}/alarms/:alarmId/acknowledge`, async (request, context) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 256 * 1024)
    if (!body.ok) return body.response
    const payload = (body.value ?? {}) as { actor?: string; note?: string }
    try {
      const alarm = await getAlarmStore(runtime).acknowledgeAlarm(
        context.params.alarmId,
        payload.actor ?? 'monitoring-engineer',
        payload.note
      )
      return jsonResponse({ ok: true, alarm })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'acknowledge failed')
    }
  })

  router.add('POST', `${base}/alarms/:alarmId/clearance/verify`, async (request, context) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 256 * 1024)
    if (!body.ok) return body.response
    const payload = (body.value ?? {}) as {
      recentEpochs?: readonly MonitoringAlarmEpochObservation[]
      rateLimitMmPerDay?: number
      requiredStableEpochs?: number
    }
    try {
      const alarm = await getAlarmStore(runtime).getAlarm(context.params.alarmId)
      if (!alarm) return ERRORS.notFound(`alarm ${context.params.alarmId} not found`)
      const verification = verifyAlarmClearanceEligibility({
        recentEpochs: payload.recentEpochs ?? [],
        rateLimitMmPerDay: payload.rateLimitMmPerDay ?? 2.0,
        requiredStableEpochs: payload.requiredStableEpochs ?? 3
      })
      return jsonResponse({ ok: true, alarmId: alarm.alarmId, verification })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'clearance verification failed')
    }
  })

  router.add('POST', `${base}/alarms/:alarmId/clearance/request`, async (request, context) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 256 * 1024)
    if (!body.ok) return body.response
    const payload = (body.value ?? {}) as {
      recentEpochs?: readonly MonitoringAlarmEpochObservation[]
      rateLimitMmPerDay?: number
      requiredStableEpochs?: number
      actor?: string
      note?: string
      allowManualOverride?: boolean
    }
    try {
      const verification = verifyAlarmClearanceEligibility({
        recentEpochs: payload.recentEpochs ?? [],
        rateLimitMmPerDay: payload.rateLimitMmPerDay ?? 2.0,
        requiredStableEpochs: payload.requiredStableEpochs ?? 3
      })
      const alarm = await getAlarmStore(runtime).requestClearance({
        alarmId: context.params.alarmId,
        verification,
        actor: payload.actor ?? 'monitoring-engineer',
        note: payload.note,
        allowManualOverride: payload.allowManualOverride
      })
      return jsonResponse({ ok: true, alarm, verification })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'clearance request failed')
    }
  })

  router.add('POST', `${base}/alarms/:alarmId/clearance/confirm`, async (request, context) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 256 * 1024)
    if (!body.ok) return body.response
    const payload = (body.value ?? {}) as {
      operatorName?: string
      approverName?: string
      note?: string
    }
    try {
      const { alarm, document } = await getAlarmStore(runtime).confirmClearance({
        alarmId: context.params.alarmId,
        operatorName: payload.operatorName ?? '监测工程师',
        approverName: payload.approverName ?? '监测技术负责人',
        note: payload.note
      })
      return jsonResponse({ ok: true, alarm, document })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'clearance confirm failed')
    }
  })

  // 7. Crossing Express Joint Report (Automated Total Station + Shanghai Huahuan Static Level + A3 Exports)
  router.add('POST', `${base}/crossing-express`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 4 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as Partial<CrossingExpressReportInput> & {
      totalStationCsv?: string
      staticLevelCsv?: string
      includeArtifacts?: boolean
    } | null
    if (!payload || !payload.projectName || !payload.lineSection) {
      return ERRORS.validation('projectName and lineSection are required for crossing express')
    }
    try {
      const windowEndIso = payload.windowEndIso ?? new Date().toISOString()
      const totalStationRecords =
        payload.totalStationRecords && payload.totalStationRecords.length > 0
          ? payload.totalStationRecords
          : payload.totalStationCsv
            ? parseAutomatedTotalStationCrossingCsv(payload.totalStationCsv, windowEndIso)
            : []
      const staticLevelRecords =
        payload.staticLevelRecords && payload.staticLevelRecords.length > 0
          ? payload.staticLevelRecords
          : payload.staticLevelCsv
            ? parseShanghaiHuahuanStaticLevelCsv(payload.staticLevelCsv, windowEndIso)
            : []

      const thresholds: CrossingThresholds = payload.thresholds ?? {
        warningCumulativeMm: 8,
        alarmCumulativeMm: 12,
        warningRateMmPerDay: 2.0,
        alarmRateMmPerDay: 3.0
      }

      const result = runCrossingExpressReport({
        projectName: payload.projectName,
        lineSection: payload.lineSection,
        crossingStage: (payload.crossingStage ?? 'directly-under') as CrossingStage,
        windowInterval: (payload.windowInterval ?? '4h') as CrossingWindowInterval,
        windowStartIso: payload.windowStartIso ?? windowEndIso,
        windowEndIso,
        totalStationRecords,
        staticLevelRecords,
        thresholds,
        workCondition: payload.workCondition,
        signConventionNote: payload.signConventionNote,
        reportNumber: payload.reportNumber
      })

      if (payload.includeArtifacts) {
        const artifacts = await buildCrossingExpressArtifacts(result)
        return jsonResponse({
          ok: true,
          result,
          threeColor: artifacts.threeColor,
          dingtalkCard: artifacts.dingtalkCard,
          larkCard: artifacts.larkCard,
          summarySvg: artifacts.summarySvg,
          exports: {
            xlsxBase64: Buffer.from(artifacts.xlsxBytes).toString('base64'),
            docxBase64: Buffer.from(artifacts.docxBytes).toString('base64'),
            pdfBase64: Buffer.from(artifacts.pdfBytes).toString('base64')
          }
        })
      }

      const cards = buildCrossingExpressCards(result)
      return jsonResponse({
        ok: true,
        result,
        ...cards
      })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'crossing express failed')
    }
  })

  // 8. 9-Type Monitoring Special Reports + Write Handoff Payload
  router.add('GET', `${base}/special-reports/catalog`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({ ok: true, catalog: MONITORING_SPECIAL_REPORT_CATALOG })
  })

  router.add('POST', `${base}/special-reports`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 6 * 1024 * 1024)
    if (!body.ok) return body.response
    const payload = body.value as Partial<MonitoringSpecialReportInput> | null
    if (!payload || !payload.reportType || !payload.projectName) {
      return ERRORS.validation('reportType and projectName are required for special report generation')
    }
    try {
      const report = generateMonitoringSpecialReport(payload as MonitoringSpecialReportInput)
      return jsonResponse({ ok: true, report })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'special report generation failed')
    }
  })

  // 9. Deterministic Geotechnical Monitoring Mechanics Kernel (Wave A · M6)
  router.add('POST', `${base}/geotech/shield-settlement`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = solveShieldTunnelSettlement(body.value as ShieldTunnelSettlementInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'shield settlement calculation failed')
    }
  })

  router.add('POST', `${base}/geotech/pit-m-method`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = solveFoundationPitMMethod(body.value as FoundationPitMMethodInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'pit m-method calculation failed')
    }
  })

  router.add('POST', `${base}/geotech/pit-base-stability`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = evaluatePitBaseStability(body.value as PitBaseStabilityInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'pit base stability check failed')
    }
  })

  router.add('POST', `${base}/geotech/slope-stability`, async (request) => {
    if (!authorizeRequest(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = solveSlopeStabilitySlices(body.value as SlopeStabilityInput)
      return jsonResponse({ ok: true, result })
    } catch (error) {
      return ERRORS.validation(error instanceof Error ? error.message : 'slope stability calculation failed')
    }
  })
}
