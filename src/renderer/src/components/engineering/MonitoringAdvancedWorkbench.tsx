import { useMemo, useRef, useState, type ChangeEvent, type ReactElement } from 'react'
import {
  Activity,
  AlertTriangle,
  Code2,
  Compass,
  Download,
  Eye,
  FileText,
  Layers,
  PenTool,
  Play,
  ScanSearch,
  Send,
  Sparkles,
  TrendingUp,
  Upload
} from 'lucide-react'
import { saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'
import { AssistantMarkdown } from '../chat/AssistantMarkdown'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import { SafeCadWorkbenchPanel } from './SafeCadWorkbenchPanel'
import { TunnelVisionDefectPanel } from './TunnelVisionDefectPanel'
import {
  runMonitoringSignalPipeline,
  type MonitoringSignalPipelineResult,
  type MonitoringSignalSample
} from '../../../../../kun/src/engineering/monitoring-signal-engine'
import {
  runMultiModelForecast,
  type MultiModelForecastResult
} from '../../../../../kun/src/engineering/monitoring-forecast-engine'
import {
  evaluateGb50911BenchmarkStability,
  runIterativeRobustSTransformation,
  runPelzerGlobalCongruenceTest
} from '../../../../../kun/src/engineering/monitoring-datum-stability'
import {
  analyzeLongitudinalProfile,
  buildMileageTimeHeatmap,
  evaluateTrackTqi200m,
  evaluateTunnelClearanceEnvelope,
  fitPeckGaussianTrough,
  type MetroVehicleType,
  type TunnelSectionTemplateType
} from '../../../../../kun/src/engineering/monitoring-profile-tqi'
import {
  auditInclinometerDeepProfile,
  reconstructTunnelSaaSection
} from '../../../../../kun/src/engineering/hsr-settlement-and-tunnel-saa'
import {
  buildForecastConfidenceSvg,
  buildInclinometerDepthSvg,
  buildSignalThermalComparisonSvg,
  generateMonitoringSpecialReport,
  MONITORING_SPECIAL_REPORT_CATALOG,
  type MonitoringSpecialReportResult,
  type MonitoringSpecialReportType
} from '../../../../../kun/src/engineering/monitoring-special-reports'
import {
  evaluatePitBaseStability,
  solveFoundationPitMMethod,
  solveShieldTunnelSettlement,
  solveSlopeStabilitySlices,
  type PitSafetyGrade
} from '../../../../../kun/src/engineering/geotech-monitoring-mechanics'

export interface MonitoringAdvancedWorkbenchProps {
  projectId?: string
  projectName?: string
  workspaceRoot?: string
  locale?: string
  runtimeReady?: boolean
  runtimeRequest?: <T>(path: string, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) => Promise<T>
  onOpenReportGuardrail?: () => void
  onSendToWrite?: (payload: {
    fileName: string
    markdown: string
    projectName: string
    reportType?: string
  }) => Promise<void> | void
}

type WorkbenchTab =
  | 'signal'
  | 'forecast'
  | 'datum'
  | 'profile-clearance'
  | 'geotech-mechanics'
  | 'safe-cad'
  | 'tunnel-vision'
  | 'special-reports'

function buildDemoSignalSamples(): MonitoringSignalSample[] {
  return Array.from({ length: 36 }, (_, i) => {
    const day = i * 5
    const tempC = 16 + 10 * Math.sin((2 * Math.PI * day) / 365.25) + 3 * Math.cos(i * 0.85)
    let val = -0.055 * day + 0.16 * (tempC - 19) + (i >= 18 ? 3.8 : 0)
    if (i === 7) val -= 6.5 // train occlusion outlier
    if (i === 27) val += 5.4 // refraction spike
    return {
      day,
      value: Math.round(val * 1000) / 1000,
      temperatureC: Math.round(tempC * 100) / 100
    }
  })
}

function buildDemoForecastSamples(mode: 'settlement' | 'heave'): Array<{ day: number; value: number }> {
  return Array.from({ length: 16 }, (_, i) => {
    const day = i * 5
    const v =
      mode === 'settlement'
        ? -20 * (1 - Math.exp(-0.024 * day)) + 0.15 * Math.sin(i * 1.1)
        : (16 * day) / (28 + day) + 0.12 * Math.cos(i * 1.3)
    return { day, value: Math.round(v * 1000) / 1000 }
  })
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}

async function downloadMarkdown(fileName: string, content: string, workspaceRoot?: string): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
    const saved = await saveGeneratedWorkspaceFileAs({
      suggestedName: fileName,
      workspaceRoot,
      dataBase64: utf8ToBase64(content),
      mimeType: 'text/markdown;charset=utf-8'
    })
    if (saved.ok || saved.canceled) return
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

function parseSignalCsv(text: string): MonitoringSignalSample[] {
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
  const samples: MonitoringSignalSample[] = []
  for (const row of rows) {
    const cells = row.includes(',') || row.includes('，') ? row.split(/[,，]/).map((c) => c.trim()) : row.split(/\s+/)
    if (cells.length < 2) continue
    const day = Number(cells[0])
    const value = Number(cells[1])
    if (!Number.isFinite(day) || !Number.isFinite(value)) continue
    const temp = cells.length >= 3 && cells[2] !== '' ? Number(cells[2]) : undefined
    samples.push({
      day,
      value,
      ...(typeof temp === 'number' && Number.isFinite(temp) ? { temperatureC: temp } : {})
    })
  }
  return samples
}

export function MonitoringAdvancedWorkbench({
  projectId,
  projectName = '地铁保护区结构安全监测项目',
  workspaceRoot,
  locale = 'zh-CN',
  runtimeReady = false,
  runtimeRequest,
  onOpenReportGuardrail,
  onSendToWrite
}: MonitoringAdvancedWorkbenchProps): ReactElement {
  const isZh = locale.startsWith('zh')
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('signal')
  const [syncingReportHost, setSyncingReportHost] = useState(false)
  const [geotechSyncNotice, setGeotechSyncNotice] = useState<{ count: number; reportId: string } | null>(null)
  const [geotechSyncError, setGeotechSyncError] = useState<string | null>(null)
  const [dataSourceMode, setDataSourceMode] = useState<'demo' | 'imported'>('demo')
  const [importedFileName, setImportedFileName] = useState<string>('')
  const [importError, setImportError] = useState<string | null>(null)
  const csvInputRef = useRef<HTMLInputElement | null>(null)

  // Tab 1: Signal & Thermal Separation
  const [signalSamples, setSignalSamples] = useState<MonitoringSignalSample[]>(() => buildDemoSignalSamples())
  const [hampelK, setHampelK] = useState('3.0')
  const [enableStepSplice, setEnableStepSplice] = useState(true)

  const handleImportCsv = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportError(null)
    const parsed = parseSignalCsv(await file.text())
    if (parsed.length < 4) {
      setImportError(
        isZh
          ? 'CSV 至少需要 4 条有效「天数,观测值[,温度℃]」数值记录。'
          : 'CSV requires at least 4 valid numeric rows (day, value[, temperatureC]).'
      )
      return
    }
    setSignalSamples(parsed)
    setImportedFileName(file.name)
    setDataSourceMode('imported')
  }

  const signalResult: MonitoringSignalPipelineResult = useMemo(
    () =>
      runMonitoringSignalPipeline({
        pointId: dataSourceMode === 'imported' && importedFileName ? importedFileName.replace(/\.[^.]+$/, '') : 'DB-K12-01',
        samples: signalSamples,
        hampel: { k: Number(hampelK) || 3.0, halfWindow: 3 },
        stepJump: { enabled: enableStepSplice }
      }),
    [dataSourceMode, enableStepSplice, hampelK, importedFileName, signalSamples]
  )

  const signalSvg = useMemo(() => buildSignalThermalComparisonSvg(signalResult), [signalResult])

  // Tab 2: Bidirectional Multi-Model Forecast
  const [forecastMode, setForecastMode] = useState<'settlement' | 'heave'>('settlement')
  const [yellowLim, setYellowLim] = useState('14')
  const [orangeLim, setOrangeLim] = useState('17')
  const [redLim, setRedLim] = useState('20')

  const forecastResult: MultiModelForecastResult = useMemo(
    () =>
      runMultiModelForecast({
        pointId:
          dataSourceMode === 'imported' && importedFileName
            ? importedFileName.replace(/\.[^.]+$/, '')
            : forecastMode === 'settlement'
              ? 'DBC-01 (下沉)'
              : 'LQ-08 (隆起)',
        samples:
          dataSourceMode === 'imported'
            ? signalSamples.map((s) => ({ day: s.day, value: s.value }))
            : buildDemoForecastSamples(forecastMode),
        horizonsDays: [7, 15, 30],
        thresholds: {
          yellow: Number(yellowLim) || 14,
          orange: Number(orangeLim) || 17,
          red: Number(redLim) || 20
        }
      }),
    [dataSourceMode, forecastMode, importedFileName, orangeLim, redLim, signalSamples, yellowLim]
  )

  const forecastSvg = useMemo(() => buildForecastConfidenceSvg(forecastResult), [forecastResult])

  // Tab 3: Datum Stability
  const [m0Input, setM0Input] = useState('0.5')
  const [sTransformDim, setSTransformDim] = useState<'2d' | '3d'>('3d')
  const datumDiagnostics = useMemo(() => {
    const gb50911 = evaluateGb50911BenchmarkStability({
      epoch1Label: '初始控制网 (2026-01)',
      epoch2Label: '复测控制网 (2026-06)',
      m0Mm: Number(m0Input) || 0.5,
      epoch1: [
        { pointId: 'BM-01', elevationM: 12.4500 },
        { pointId: 'BM-02', elevationM: 14.1200 },
        { pointId: 'BM-03', elevationM: 11.8800 },
        { pointId: 'BM-04', elevationM: 13.0500 }
      ],
      epoch2: [
        { pointId: 'BM-01', elevationM: 12.4502 },
        { pointId: 'BM-02', elevationM: 14.1197 },
        { pointId: 'BM-03', elevationM: 11.8766 },
        { pointId: 'BM-04', elevationM: 13.0501 }
      ]
    })
    const pelzer = runPelzerGlobalCongruenceTest({
      alpha: 0.05,
      epochs: [
        { epochLabel: 'E0 初始', coordinates: [0, 0, 200, 0, 200, 150, 0, 150], sigmas: [0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8], s0: 1.0, degreesOfFreedom: 12 },
        { epochLabel: 'E1 复测', coordinates: [0.2, -0.1, 200.3, 0.1, 199.9, 150.2, -8.2, 156.4], sigmas: [0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8], s0: 1.0, degreesOfFreedom: 12 }
      ]
    })
    const basePts = [
      { pointId: 'CP-01', xM: 0, yM: 0, zM: 10, sigmaMm: 0.8 },
      { pointId: 'CP-02', xM: 200, yM: 0, zM: 12, sigmaMm: 0.8 },
      { pointId: 'CP-03', xM: 200, yM: 150, zM: 11, sigmaMm: 0.8 },
      { pointId: 'CP-04', xM: 0, yM: 150, zM: 9, sigmaMm: 0.8 },
      { pointId: 'CP-05', xM: 100, yM: 75, zM: 14, sigmaMm: 0.8 }
    ]
    const sTransform = runIterativeRobustSTransformation({
      dimension: sTransformDim,
      epoch1: basePts,
      epoch2: basePts.map((p) => ({
        ...p,
        xM: p.xM + 0.002 + (p.pointId === 'CP-04' ? -0.011 : 0),
        yM: p.yM - 0.0015 + (p.pointId === 'CP-04' ? 0.007 : 0),
        zM: p.zM + 0.001 + (p.pointId === 'CP-04' ? -0.0045 : 0)
      }))
    })
    return { gb50911, pelzer, sTransform }
  }, [m0Input, sTransformDim])

  // Tab 4: Profile / Peck / Clearance / TQI / Inclinometer & SAA
  const [templateType, setTemplateType] = useState<TunnelSectionTemplateType>('circular-shield')
  const [vehicleType, setVehicleType] = useState<MetroVehicleType>('B')
  const [curveRadiusM, setCurveRadiusM] = useState('400')
  const [cantMm, setCantMm] = useState('60')

  const profileClearanceBundle = useMemo(() => {
    const profilePts = Array.from({ length: 13 }, (_, i) => {
      const x = -18 + i * 3
      const s = -16.8 * Math.exp(-(x * x) / (2 * 6.2 * 6.2))
      return { pointId: `Z${String(i + 1).padStart(2, '0')}`, mileageM: 12300 + i * 3, positionM: x, settlementMm: Math.round(s * 100) / 100 }
    })
    const profile = analyzeLongitudinalProfile(profilePts)
    const peck = fitPeckGaussianTrough({
      samples: profilePts,
      tunnelDiameterM: 6.2,
      tunnelDepthZ0M: 14.5
    })
    const heatmap = buildMileageTimeHeatmap(
      ['2026-06-08', '2026-06-10', '2026-06-12'].flatMap((ts, ti) =>
        profilePts.slice(3, 10).map((p) => ({
          mileageM: p.mileageM,
          timestamp: ts,
          valueMm: Math.round(p.settlementMm * (0.4 + 0.3 * ti) * 100) / 100
        }))
      )
    )

    const ringEpoch1 = Array.from({ length: 72 }, (_, i) => {
      const a = (i / 72) * Math.PI * 2
      return { xM: 2.75 * Math.cos(a), zM: 2.75 * Math.sin(a) }
    })
    const ringEpoch2 = ringEpoch1.map((p, i) =>
      i === 10 || i === 11 ? { xM: 1.52, zM: 0.45 } : p
    )
    const clearance = evaluateTunnelClearanceEnvelope({
      sectionId: 'K12+350 环#218',
      template: { type: templateType, radiusM: 2.75, widthM: 5.8, heightM: 5.4, railTopZM: -1.85 },
      clearance: {
        vehicleType,
        curveRadiusM: Number(curveRadiusM) || undefined,
        cantMm: Number(cantMm) || 0,
        railTopZM: -1.85
      },
      epochs: [
        { epochLabel: '初始期', points: ringEpoch1 },
        { epochLabel: '第12期', points: ringEpoch2 }
      ]
    })

    const tqiSamples = Array.from({ length: 400 }, (_, i) => ({
      mileageM: 12000 + i,
      leftProfileMm: (i < 200 ? 0.7 : 1.6) * Math.sin(i * 0.25),
      rightProfileMm: (i < 200 ? 0.65 : 1.5) * Math.cos(i * 0.23),
      leftAlignmentMm: (i < 200 ? 0.6 : 1.4) * Math.sin(i * 0.21),
      rightAlignmentMm: (i < 200 ? 0.6 : 1.35) * Math.cos(i * 0.19),
      gaugeMm: 0.55 * Math.sin(i * 0.31),
      crossLevelMm: 0.6 * Math.cos(i * 0.27),
      twistMm: 0.5 * Math.sin(i * 0.37)
    }))
    const tqi = evaluateTrackTqi200m(tqiSamples, { lineClass: 'metro-100', unitLengthM: 200 })

    const inclinometer = auditInclinometerDeepProfile({
      holeId: 'CX-08',
      spiralRateDegPerM: 1.2,
      checksumDriftLimitMm: 0.35,
      collarTieIn: { measuredCollarXMm: 12.6, measuredCollarYMm: 1.0 },
      currentReadings: [
        { depthM: 2, aPlusMm: 1.1, aMinusMm: -1.0, bPlusMm: 0.2, bMinusMm: -0.2 },
        { depthM: 4, aPlusMm: 2.6, aMinusMm: -2.5, bPlusMm: 0.3, bMinusMm: -0.3 },
        { depthM: 6, aPlusMm: 3.1, aMinusMm: -2.9, bPlusMm: 0.3, bMinusMm: -0.3 },
        { depthM: 8, aPlusMm: 1.9, aMinusMm: -1.8, bPlusMm: 0.2, bMinusMm: -0.2 },
        { depthM: 10, aPlusMm: 0.5, aMinusMm: -0.4, bPlusMm: 0.0, bMinusMm: 0.0 }
      ]
    })

    const baseAng = Array.from({ length: 20 }, (_, i) => 85 - (i / 19) * 170)
    const saa = reconstructTunnelSaaSection({
      sectionName: 'K12+350',
      segmentLengthM: 0.5,
      baselineAnglesDeg: baseAng,
      currentEpoch: { epochLabel: 'E12', segmentAnglesDeg: baseAng.map((a) => a + 0.35) },
      rightEndAnchor: { measuredX: 3.45, measuredZ: 0 }
    })

    return { profile, peck, heatmap, clearance, tqi, inclinometer, incSvg: buildInclinometerDepthSvg(inclinometer), saa }
  }, [cantMm, curveRadiusM, templateType, vehicleType])

  // Tab 6: Deterministic Geotechnical Monitoring Mechanics Kernel (Wave A · M6)
  const [geotechSafetyGrade, setGeotechSafetyGrade] = useState<PitSafetyGrade>(1)
  const [shieldGroundLossPct, setShieldGroundLossPct] = useState<number>(1.35)
  const [shieldEvalDepthM, setShieldEvalDepthM] = useState<number>(0)
  const [pitExcavationDepthM, setPitExcavationDepthM] = useState<number>(12)
  const [pitArtesianHeadM, setPitArtesianHeadM] = useState<number>(12)
  const [slopeAngleDeg, setSlopeAngleDeg] = useState<number>(35)
  const [slopeRu, setSlopeRu] = useState<number>(0.15)

  const geotechBundle = useMemo(() => {
    const shield = solveShieldTunnelSettlement({
      tunnelDiameterM: 6.2,
      axisDepthM: 18,
      evalDepthM: shieldEvalDepthM,
      poissonRatio: 0.45,
      groundLossPct: shieldGroundLossPct,
      controlLimitMm: 20
    })

    const pitBaseSpec = {
      excavationDepthM: pitExcavationDepthM,
      embedmentDepthM: 10,
      wallEiKnM2PerM: 1.2e6,
      soilUnitWeightKnM3: 18.5,
      cohesionKpa: 14,
      frictionAngleDeg: 18,
      surchargeKpa: 20,
      struts: [
        { depthM: 2.0, stiffnessKnPerM2: 45_000, prestressKnPerM: 80 },
        { depthM: 7.0, stiffnessKnPerM2: 65_000, prestressKnPerM: 120 }
      ]
    }
    const syntheticMeasured = solveFoundationPitMMethod({ ...pitBaseSpec, initialMKnPerM4: 3800 }).profile
      .filter((_, i) => i % 4 === 0)
      .map((node) => ({ depthM: node.depthM, deflectionMm: node.deflectionMm }))
    const pitMMethod = solveFoundationPitMMethod({
      ...pitBaseSpec,
      initialMKnPerM4: 2000,
      measuredInclinometer: syntheticMeasured
    })

    const pitStability = evaluatePitBaseStability({
      safetyGrade: geotechSafetyGrade,
      excavationDepthM: pitExcavationDepthM,
      embedmentDepthM: 11,
      unitWeightAboveKnM3: 18.5,
      unitWeightBelowKnM3: 19.0,
      cohesionKpa: 16,
      frictionAngleDeg: 18,
      surchargeKpa: 20,
      artesianUplift: {
        soilCoverThicknessM: 9.0,
        coverUnitWeightKnM3: 19.0,
        artesianHeadAboveAquiferTopM: pitArtesianHeadM
      },
      pipingSeepage: {
        headDifferenceM: Math.max(4, pitExcavationDepthM - 3),
        saturatedUnitWeightKnM3: 19.5,
        cutoffEmbedmentM: 11
      }
    })

    const slope = solveSlopeStabilitySlices({
      safetyGrade: geotechSafetyGrade,
      slopeHeightM: 10,
      slopeAngleDeg,
      unitWeightKnM3: 19.5,
      cohesionKpa: 18,
      frictionAngleDeg: 22,
      porePressureRatioRu: slopeRu
    })

    return { shield, pitMMethod, pitStability, slope }
  }, [geotechSafetyGrade, pitArtesianHeadM, pitExcavationDepthM, shieldEvalDepthM, shieldGroundLossPct, slopeAngleDeg, slopeRu])

  const handleSyncGeotechToReportHost = async (): Promise<void> => {
    if (!projectId || !runtimeReady || !runtimeRequest || syncingReportHost) return
    setSyncingReportHost(true)
    setGeotechSyncError(null)
    try {
      const groundedFields = [
        ...geotechBundle.shield.reportFields,
        ...geotechBundle.pitMMethod.reportFields,
        ...geotechBundle.pitStability.reportFields,
        ...geotechBundle.slope.reportFields
      ]
      const res = await runtimeRequest<{ report?: { reportId: string } }>(
        '/v1/engineering/reports/host',
        'POST',
        {
          projectId,
          title: isZh ? `${projectName} · 岩土力学反演护栏报告` : `${projectName} · Geotech Guarded Report`,
          groundedFields
        }
      )
      const reportId = res?.report?.reportId ?? ''
      setGeotechSyncNotice({ count: groundedFields.length, reportId })
      window.dispatchEvent(new CustomEvent('workwise:report-host-updated', { detail: { projectId, reportId } }))
    } catch (error) {
      setGeotechSyncError(error instanceof Error ? error.message : (isZh ? '同步至报告宿主失败' : 'Sync to report host failed'))
    } finally {
      setSyncingReportHost(false)
    }
  }

  // Tab 5: 9-Type Monitoring Special Reports
  const [reportType, setReportType] = useState<MonitoringSpecialReportType>('monthly')
  const [showReportSource, setShowReportSource] = useState(false)
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null)

  const generatedReport: MonitoringSpecialReportResult = useMemo(
    () =>
      generateMonitoringSpecialReport({
        reportType,
        projectName,
        lineSection: '地铁 3 号线上行线 K12+100~K12+500',
        reportPeriodStart: '2026-06-01',
        reportPeriodEnd: '2026-06-12',
        pointRows: [
          {
            pointId: 'ZDC-12',
            monitoringItem: '道床竖向沉降',
            currentMm: -10.8,
            periodDeltaMm: -0.32,
            cumulativeMm: -10.8,
            rateMmPerDay: -0.32,
            severity: 'red'
          },
          {
            pointId: 'ZSL-12',
            monitoringItem: '净空收敛',
            currentMm: -8.9,
            periodDeltaMm: -0.28,
            cumulativeMm: -8.9,
            rateMmPerDay: -0.28,
            severity: 'orange'
          },
          {
            pointId: 'LQ-08',
            monitoringItem: '基坑隆起监测',
            currentMm: 6.4,
            periodDeltaMm: 0.15,
            cumulativeMm: 6.4,
            rateMmPerDay: 0.15,
            severity: 'normal'
          }
        ],
        initialValueRows: [
          { pointId: 'ZDC-12', monitoringItem: '道床沉降', reading1Mm: 100.12, reading2Mm: 100.2, reading3Mm: 100.16, maxDiscrepancyMm: 0.08, limitMm: 0.5, initialValueMm: 100.16, passed: true },
          { pointId: 'ZSL-12', monitoringItem: '净空收敛', reading1Mm: 5500.2, reading2Mm: 5500.4, reading3Mm: 5500.3, maxDiscrepancyMm: 0.2, limitMm: 0.5, initialValueMm: 5500.3, passed: true }
        ],
        alarmItems: [
          {
            alarmId: 'ALM-K12-001',
            sectionId: 'K12+350',
            pointId: 'ZDC-12',
            monitoringItem: '道床竖向沉降',
            state: 'clearance_pending',
            currentSeverity: 'normal',
            peakSeverity: 'red',
            latestCumulativeMm: -10.8,
            latestRateMmPerDay: -0.32,
            triggeredAtIso: '2026-06-08T08:00:00Z'
          }
        ],
        signalResult,
        forecastResult,
        gb50911Result: datumDiagnostics.gb50911,
        pelzerResult: datumDiagnostics.pelzer,
        sTransformResult: datumDiagnostics.sTransform,
        peckResult: profileClearanceBundle.peck,
        clearanceResult: profileClearanceBundle.clearance,
        tqiResult: profileClearanceBundle.tqi,
        inclinometerResult: profileClearanceBundle.inclinometer
      }),
    [datumDiagnostics, forecastResult, profileClearanceBundle, projectName, reportType, signalResult]
  )

  const handleSendReportToWrite = async (): Promise<void> => {
    const handoff = generatedReport.writeWorkspaceHandoff
    if (onSendToWrite) {
      await onSendToWrite({
        fileName: handoff.fileName,
        markdown: handoff.markdown,
        projectName: handoff.projectName,
        reportType: handoff.reportType
      })
      setHandoffNotice(
        isZh
          ? `已将《${handoff.fileName}》（含 ${generatedReport.embeddedCharts.length} 幅矢量图）推送至写作工作区精修。`
          : `Sent ${handoff.fileName} to Write workspace.`
      )
      return
    }
    if (workspaceRoot && typeof window !== 'undefined' && typeof window.workwise?.writeWorkspaceFile === 'function') {
      await window.workwise.writeWorkspaceFile({
        workspaceRoot,
        path: handoff.fileName,
        content: handoff.markdown
      })
      setHandoffNotice(isZh ? `已保存专报至工作区：${handoff.fileName}` : `Saved ${handoff.fileName}`)
    }
  }

  const reportTypeOptions: AccessibleSelectOption<MonitoringSpecialReportType>[] =
    MONITORING_SPECIAL_REPORT_CATALOG.map((item) => ({
      value: item.type,
      label: isZh ? `${item.titleZh} (${item.codePrefix})` : item.titleEn
    }))

  const templateOptions: AccessibleSelectOption<TunnelSectionTemplateType>[] = [
    { value: 'circular-shield', label: isZh ? '圆形盾构断面' : 'Circular Shield' },
    { value: 'horseshoe', label: isZh ? '马蹄形矿山法断面' : 'Horseshoe' },
    { value: 'rectangular', label: isZh ? '矩形明挖/箱涵断面' : 'Rectangular' },
    { value: 'double-arch', label: isZh ? '双连拱断面' : 'Double Arch' }
  ]

  const vehicleOptions: AccessibleSelectOption<MetroVehicleType>[] = [
    { value: 'A', label: isZh ? '地铁 A 型车 (GB 50157)' : 'Metro Type A' },
    { value: 'B', label: isZh ? '地铁 B 型车 (GB 50157)' : 'Metro Type B' },
    { value: 'C', label: isZh ? '地铁 C 型车 (GB 50157)' : 'Metro Type C' }
  ]

  const tabs: Array<{ id: WorkbenchTab; label: string; icon: typeof Activity }> = [
    { id: 'signal', label: isZh ? '时序滤波与温变分离' : 'Signal & Thermal', icon: Activity },
    { id: 'forecast', label: isZh ? '多模型预测' : 'Multi-Model Forecast', icon: TrendingUp },
    { id: 'datum', label: isZh ? '基准网稳定性' : 'Datum Stability', icon: Compass },
    { id: 'profile-clearance', label: isZh ? 'Peck · 限界 · TQI · 测斜' : 'Peck / Clearance / TQI', icon: Layers },
    { id: 'geotech-mechanics', label: isZh ? '岩土力学反演' : 'Geotech Mechanics', icon: Activity },
    { id: 'safe-cad', label: isZh ? '安全 CAD 绘图' : 'Safe CAD MCP', icon: PenTool },
    { id: 'tunnel-vision', label: isZh ? '睿鉴 · 视觉巡检' : 'RuiJian Vision', icon: ScanSearch },
    { id: 'special-reports', label: isZh ? '9 类监测专报直出' : '9-Type Special Reports', icon: FileText }
  ]

  return (
    <div
      data-testid="monitoring-advanced-workbench"
      className="space-y-4 rounded-xl border border-ds-border-muted bg-ds-card p-5 text-ds-ink"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-ds-border-muted pb-3">
        <div>
          <h2 className="flex items-center gap-2 text-[15.5px] font-semibold text-ds-ink">
            <Sparkles className="h-4 w-4 text-accent" />
            <span>{isZh ? '工程监测高级分析与专报直出工作台' : 'Advanced Monitoring Analytics & Special Reports Workbench'}</span>
          </h2>
          <p className="mt-1 text-[12px] text-ds-muted">
            {isZh
              ? '覆盖 Hampel/Kalman+RTS/温变分离、7 模型双向沉降隆起预测、GB 50911/Pelzer/S变换、Peck 沉降槽/GB 50157 限界/200m TQI 与 9 类专报直出。'
              : 'Signal & thermal separation, 7-model bidirectional forecast, datum stability, Peck/clearance/TQI, and 9-type reports.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,.txt"
            className="hidden"
            onChange={(e) => void handleImportCsv(e)}
          />
          <button
            type="button"
            data-testid="monitoring-adv-import-csv"
            onClick={() => csvInputRef.current?.click()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 text-[12px] font-medium text-ds-ink hover:border-accent/50"
          >
            <Upload className="h-3.5 w-3.5 text-accent" />
            <span>{isZh ? '导入实测 CSV 序列' : 'Import CSV Series'}</span>
          </button>
        </div>
      </div>

      {/* Explicit Demo vs Imported Data Banner */}
      {dataSourceMode === 'demo' ? (
        <div
          data-testid="monitoring-adv-demo-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {isZh
              ? '当前展示内置演示序列（非项目实测数据）。可点击右上角「导入实测 CSV 序列」载入真实监测数据。'
              : 'Showing built-in sample data (not real project observations). Use "Import CSV Series" to load field data.'}
          </span>
        </div>
      ) : (
        <div
          data-testid="monitoring-adv-imported-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
        >
          <span>
            {isZh
              ? `已载入实测序列：${importedFileName}（共 ${signalSamples.length} 期）`
              : `Loaded real series: ${importedFileName} (${signalSamples.length} epochs)`}
          </span>
          <button
            type="button"
            onClick={() => {
              setSignalSamples(buildDemoSignalSamples())
              setImportedFileName('')
              setDataSourceMode('demo')
            }}
            className="rounded border border-emerald-400/50 px-2 py-0.5 text-[11px] font-medium hover:bg-emerald-500/10"
          >
            {isZh ? '切回示例序列' : 'Reset to Sample'}
          </button>
        </div>
      )}
      {importError ? (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
          {importError}
        </div>
      ) : null}

      {/* Tab Bar (opaque surface) */}
      <div className="flex flex-wrap gap-1.5 border-b border-ds-border-muted pb-3" role="tablist">
        {tabs.map((tab) => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`monitoring-adv-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12px] font-medium transition ${
                active
                  ? 'border-accent bg-accent text-white shadow-2xs'
                  : 'border-ds-border-muted bg-ds-subtle text-ds-muted hover:text-ds-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* TAB 1: Signal & Thermal Separation */}
      {activeTab === 'signal' ? (
        <div data-testid="monitoring-adv-panel-signal" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div className="flex flex-wrap items-center gap-3 text-[12px]">
              <label className="inline-flex items-center gap-1.5">
                <span className="text-ds-muted">Hampel k·MAD:</span>
                <input
                  value={hampelK}
                  onChange={(e) => setHampelK(e.target.value)}
                  className="h-7 w-16 rounded border border-ds-border-muted bg-ds-card px-2 font-mono text-[11.5px]"
                />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={enableStepSplice}
                  onChange={(e) => setEnableStepSplice(e.target.checked)}
                />
                <span>{isZh ? '启用台阶跳变检测与接续' : 'Enable Step/Jump Splice'}</span>
              </label>
            </div>
            <button
              type="button"
              onClick={() => setSignalSamples(buildDemoSignalSamples())}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink"
            >
              <Play className="h-3 w-3 text-accent" />
              <span>{isZh ? '重载含毛刺+台阶+温变序列' : 'Reload Sample'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[11px] text-ds-muted">{isZh ? 'Hampel 剔除野值' : 'Hampel Outliers'}</p>
              <p data-testid="signal-outlier-count" className="mt-0.5 text-[18px] font-bold tabular-nums text-rose-600 dark:text-rose-400">
                {signalResult.hampel.outlierCount} 点
              </p>
            </div>
            <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[11px] text-ds-muted">{isZh ? '检测台阶跳变 / 接续偏移' : 'Step Jumps'}</p>
              <p data-testid="signal-jump-count" className="mt-0.5 text-[18px] font-bold tabular-nums text-amber-600 dark:text-amber-400">
                {signalResult.stepSplice.jumps.length} 处 ({signalResult.stepSplice.totalOffsetApplied.toFixed(2)}mm)
              </p>
            </div>
            <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[11px] text-ds-muted">{isZh ? '温度敏感系数 α' : 'Thermal α'}</p>
              <p className="mt-0.5 text-[18px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {signalResult.thermalSeparation.coefficients.alphaTempMmPerC.toFixed(3)} mm/℃
              </p>
            </div>
            <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[11px] text-ds-muted">{isZh ? 'Kalman 末期瞬时速率' : 'Terminal Velocity'}</p>
              <p className="mt-0.5 text-[18px] font-bold tabular-nums text-ds-ink">
                {(signalResult.kalmanRts.velocity[signalResult.kalmanRts.velocity.length - 1] ?? 0).toFixed(3)} mm/d
              </p>
            </div>
          </div>

          <div
            data-testid="signal-svg-container"
            className="overflow-x-auto rounded-xl border border-ds-border-muted bg-white p-3 [&>svg]:h-auto [&>svg]:w-full"
            dangerouslySetInnerHTML={{ __html: signalSvg }}
          />
          <p className="text-[12px] text-ds-muted">{signalResult.thermalSeparation.summaryZh}</p>
        </div>
      ) : null}

      {/* TAB 2: Multi-Model Bidirectional Forecast */}
      {activeTab === 'forecast' ? (
        <div data-testid="monitoring-adv-panel-forecast" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div className="inline-flex rounded-lg border border-ds-border-muted bg-ds-card p-0.5 text-[12px]">
              <button
                type="button"
                data-testid="forecast-mode-settlement"
                onClick={() => setForecastMode('settlement')}
                className={`rounded-md px-3 py-1 font-medium ${forecastMode === 'settlement' ? 'bg-accent text-white' : 'text-ds-muted'}`}
              >
                {isZh ? '沉降序列 (-mm)' : 'Settlement (-)'}
              </button>
              <button
                type="button"
                data-testid="forecast-mode-heave"
                onClick={() => setForecastMode('heave')}
                className={`rounded-md px-3 py-1 font-medium ${forecastMode === 'heave' ? 'bg-accent text-white' : 'text-ds-muted'}`}
              >
                {isZh ? '隆起序列 (+mm)' : 'Heave (+)'}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              <span>{isZh ? '黄/橙/红限值(mm):' : 'Y/O/R Limits:'}</span>
              <input value={yellowLim} onChange={(e) => setYellowLim(e.target.value)} className="h-7 w-14 rounded border border-ds-border-muted bg-ds-card px-1.5 font-mono" />
              <input value={orangeLim} onChange={(e) => setOrangeLim(e.target.value)} className="h-7 w-14 rounded border border-ds-border-muted bg-ds-card px-1.5 font-mono" />
              <input value={redLim} onChange={(e) => setRedLim(e.target.value)} className="h-7 w-14 rounded border border-ds-border-muted bg-ds-card px-1.5 font-mono" />
            </div>
          </div>

          {/* Threshold Countdown Badges */}
          <div className="flex flex-wrap items-center gap-2">
            {forecastResult.thresholdCountdown.map((cd) => (
              <span
                key={cd.level}
                data-testid={`forecast-countdown-${cd.level}`}
                className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium ${
                  cd.level === 'red'
                    ? 'border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-200'
                    : cd.level === 'orange'
                      ? 'border-orange-300 bg-orange-50 text-orange-800 dark:bg-orange-500/15 dark:text-orange-200'
                      : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200'
                }`}
              >
                {cd.level.toUpperCase()} (±{cd.thresholdMm}mm):{' '}
                {cd.alreadyExceeded
                  ? isZh
                    ? '已触警'
                    : 'Exceeded'
                  : cd.daysUntilHit !== null
                    ? isZh
                      ? `预计 ${cd.daysUntilHit} 天触警`
                      : `~${cd.daysUntilHit}d`
                    : isZh
                      ? '365天内安全'
                      : 'Safe >365d'}
              </span>
            ))}
          </div>

          <div
            className="overflow-x-auto rounded-xl border border-ds-border-muted bg-white p-3 [&>svg]:h-auto [&>svg]:w-full"
            dangerouslySetInnerHTML={{ __html: forecastSvg }}
          />

          <div className="overflow-x-auto rounded-xl border border-ds-border-muted">
            <table className="min-w-full text-left text-[12px]">
              <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11px] text-ds-muted">
                <tr>
                  <th className="px-3 py-2">{isZh ? '预测模型 (7 模型并行)' : 'Model'}</th>
                  <th className="px-3 py-2">{isZh ? '留尾 RMSE' : 'Holdout RMSE'}</th>
                  <th className="px-3 py-2">R²</th>
                  <th className="px-3 py-2">AIC</th>
                  <th className="px-3 py-2">{isZh ? '30d 预测 (95%CI)' : '30d Forecast'}</th>
                  <th className="px-3 py-2">{isZh ? '精度附加诊断' : 'Diagnostics'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {forecastResult.models.map((m) => {
                  const h30 = m.horizonForecasts.find((h) => h.horizonDays === 30) ?? m.horizonForecasts[0]
                  const isBest = m.modelId === forecastResult.selectedModelId
                  return (
                    <tr key={m.modelId} className={isBest ? 'bg-accent/10 font-medium' : ''}>
                      <td className="px-3 py-2">
                        {m.modelLabelZh} {isBest ? <span className="ml-1 rounded bg-accent px-1.5 py-0.5 text-[10px] text-white">CV 最优</span> : null}
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums">{m.holdoutRmse.toFixed(3)} mm</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{m.rSquared.toFixed(4)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{m.aic.toFixed(1)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">
                        {h30 ? `${h30.predicted.toFixed(2)} [${h30.lower95.toFixed(2)}, ${h30.upper95.toFixed(2)}]` : '—'}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-ds-muted">
                        {m.greyDiagnostics
                          ? `C=${m.greyDiagnostics.posteriorVarianceRatioC.toFixed(2)}, P=${m.greyDiagnostics.smallErrorProbabilityP.toFixed(2)}, ${m.greyDiagnostics.accuracyGradeZh}`
                          : m.asymptoticLimitMm !== null
                            ? `S∞=${m.asymptoticLimitMm.toFixed(2)}mm`
                            : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* TAB 3: Datum Stability */}
      {activeTab === 'datum' ? (
        <div data-testid="monitoring-adv-panel-datum" className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3 text-[12px]">
            <label className="inline-flex items-center gap-1.5">
              <span className="text-ds-muted">GB 50911 m₀ (mm):</span>
              <input
                value={m0Input}
                onChange={(e) => setM0Input(e.target.value)}
                className="h-7 w-16 rounded border border-ds-border-muted bg-ds-card px-2 font-mono"
              />
            </label>
            <div className="inline-flex rounded-md border border-ds-border-muted bg-ds-card p-0.5 text-[11.5px]">
              {(['2d', '3d'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSTransformDim(d)}
                  className={`rounded px-2.5 py-0.5 font-medium ${sTransformDim === d ? 'bg-accent text-white' : 'text-ds-muted'}`}
                >
                  {d.toUpperCase()} S-Transform
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
              <p className="text-[12px] font-semibold text-ds-ink">1. GB 50911 高程稳定性</p>
              <p className="mt-1 text-[11.5px] text-ds-muted">{datumDiagnostics.gb50911.summaryZh}</p>
              <p data-testid="datum-gb50911-unstable" className="mt-2 font-mono text-[12px] font-bold text-rose-600 dark:text-rose-400">
                不稳定点: {datumDiagnostics.gb50911.unstablePointIds.join(', ') || '无'}
              </p>
            </div>
            <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
              <p className="text-[12px] font-semibold text-ds-ink">2. Pelzer 全局一致性 F 检验</p>
              <p className="mt-1 text-[11.5px] text-ds-muted">{datumDiagnostics.pelzer.summaryZh}</p>
              <p className="mt-2 font-mono text-[12px] font-bold text-ds-ink">
                F={datumDiagnostics.pelzer.primaryTest.fStatistic.toFixed(2)} / F_crit={datumDiagnostics.pelzer.primaryTest.fCritical.toFixed(2)} (p={datumDiagnostics.pelzer.primaryTest.pValue.toFixed(4)})
              </p>
            </div>
            <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
              <p className="text-[12px] font-semibold text-ds-ink">3. 稳健 {sTransformDim.toUpperCase()} S 变换迭代剔除</p>
              <p className="mt-1 text-[11.5px] text-ds-muted">{datumDiagnostics.sTransform.summaryZh}</p>
              <p className="mt-2 font-mono text-[12px] text-emerald-700 dark:text-emerald-300">
                稳定子集: {datumDiagnostics.sTransform.stablePointIds.join(', ')} (RMSE={datumDiagnostics.sTransform.stableRmseMm.toFixed(2)}mm)
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* TAB 4: Profile / Peck / Clearance / TQI / Inclinometer */}
      {activeTab === 'profile-clearance' ? (
        <div data-testid="monitoring-adv-panel-profile-clearance" className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div>
              <span className="mb-1 block text-[11px] text-ds-muted">{isZh ? '设计断面模板' : 'Template'}</span>
              <AccessibleSelect
                value={templateType}
                options={templateOptions}
                onChange={setTemplateType}
                ariaLabel={isZh ? '设计断面模板' : 'Section template'}
                testId="clearance-template-select"
              />
            </div>
            <div>
              <span className="mb-1 block text-[11px] text-ds-muted">{isZh ? '地铁车辆限界' : 'Vehicle'}</span>
              <AccessibleSelect
                value={vehicleType}
                options={vehicleOptions}
                onChange={setVehicleType}
                ariaLabel={isZh ? '地铁车型限界' : 'Metro vehicle type'}
                testId="clearance-vehicle-select"
              />
            </div>
            <label className="text-[11px]">
              <span className="mb-1 block text-ds-muted">{isZh ? '曲线半径 R (m)' : 'Curve R (m)'}</span>
              <input value={curveRadiusM} onChange={(e) => setCurveRadiusM(e.target.value)} className="h-8 w-full rounded-md border border-ds-border-muted bg-ds-card px-2 font-mono text-[12px]" />
            </label>
            <label className="text-[11px]">
              <span className="mb-1 block text-ds-muted">{isZh ? '轨道超高 h (mm)' : 'Cant (mm)'}</span>
              <input value={cantMm} onChange={(e) => setCantMm(e.target.value)} className="h-8 w-full rounded-md border border-ds-border-muted bg-ds-card px-2 font-mono text-[12px]" />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[12.5px] font-semibold text-ds-ink">{isZh ? 'Peck 高斯沉降槽拟合与地层损失率' : 'Peck Gaussian Trough'}</p>
              <div className="overflow-x-auto rounded-lg bg-white p-2 [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: profileClearanceBundle.peck.svg }} />
              <p data-testid="peck-summary-text" className="text-[11.5px] text-ds-muted">{profileClearanceBundle.peck.summaryZh}</p>
            </div>
            <div className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[12.5px] font-semibold text-ds-ink">{isZh ? 'GB 50157 地铁断面限界侵限包络' : 'Metro Clearance Envelope'}</p>
              <div className="overflow-x-auto rounded-lg bg-white p-2 [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: profileClearanceBundle.clearance.clearanceSvg }} />
              <p className="text-[11.5px] text-ds-muted">{profileClearanceBundle.clearance.summaryZh}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[12.5px] font-semibold text-ds-ink">{isZh ? '200m 轨道质量指数 (TQI = Σ7σ)' : '200m Track Quality Index (TQI)'}</p>
              <p className="text-[11.5px] text-ds-muted">{profileClearanceBundle.tqi.summaryZh}</p>
              <div className="overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card">
                <table className="min-w-full text-left text-[11px]">
                  <thead className="border-b border-ds-border-muted bg-ds-subtle text-ds-muted">
                    <tr>
                      <th className="px-2 py-1.5">区段(m)</th>
                      <th className="px-2 py-1.5">TQI(mm)</th>
                      <th className="px-2 py-1.5">评定等级</th>
                      <th className="px-2 py-1.5">主控项</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ds-border-muted">
                    {profileClearanceBundle.tqi.units.map((u) => (
                      <tr key={u.unitIndex}>
                        <td className="px-2 py-1.5 font-mono">{u.startMileageM}~{u.endMileageM}</td>
                        <td className="px-2 py-1.5 font-mono font-bold">{u.tqiMm.toFixed(2)}</td>
                        <td className="px-2 py-1.5">{u.gradeLabelZh}</td>
                        <td className="px-2 py-1.5 text-ds-muted">{u.dominantItemZh}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
              <p className="text-[12.5px] font-semibold text-ds-ink">{isZh ? '深层测斜校验和/螺旋/管口联测 & SAA 双端闭合' : 'Deep Inclinometer & SAA Audit'}</p>
              <div className="overflow-x-auto rounded-lg bg-white p-2 [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: profileClearanceBundle.incSvg }} />
              <p className="text-[11px] text-ds-muted">{profileClearanceBundle.inclinometer.summaryZh}</p>
              <p className="text-[11px] text-ds-muted">{profileClearanceBundle.saa.summaryZh}</p>
            </div>
          </div>
        </div>
      ) : null}

      {/* TAB 6: Deterministic Geotechnical Monitoring Mechanics Kernel (Wave A · M6) */}
      {activeTab === 'geotech-mechanics' ? (
        <div data-testid="monitoring-adv-panel-geotech-mechanics" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5 text-[12px]">
            <span className="font-medium text-ds-ink">
              {isZh ? '基坑 / 边坡安全等级（JGJ 120 / GB 50330）：' : 'Safety Grade (JGJ 120 / GB 50330):'}
            </span>
            <div className="flex items-center gap-1.5">
              {([1, 2, 3] as PitSafetyGrade[]).map((grade) => (
                <button
                  key={grade}
                  type="button"
                  data-testid={`geotech-grade-${grade}`}
                  onClick={() => setGeotechSafetyGrade(grade)}
                  className={`h-7 rounded-md px-2.5 text-[11.5px] font-medium transition ${
                    geotechSafetyGrade === grade
                      ? 'bg-accent text-white'
                      : 'border border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
                  }`}
                >
                  {isZh ? `${grade} 级` : `Grade ${grade}`}
                </button>
              ))}
              {projectId && runtimeReady && runtimeRequest ? (
                <button
                  type="button"
                  data-testid="geotech-sync-report-host-btn"
                  disabled={syncingReportHost}
                  onClick={() => void handleSyncGeotechToReportHost()}
                  className="ml-2 inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11.5px] font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Send className="h-3 w-3" aria-hidden="true" />
                  <span>{syncingReportHost ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '同步溯源计算值至报告宿主' : 'Sync to Report Host')}</span>
                </button>
              ) : null}
            </div>
          </div>

          {geotechSyncNotice ? (
            <div
              data-testid="geotech-sync-notice"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
            >
              <span>
                {isZh
                  ? `已同步 ${geotechSyncNotice.count} 项岩土力学确定性溯源字段至当前任务报告宿主，可直接执行 4 层硬护栏核验。`
                  : `Synced ${geotechSyncNotice.count} deterministic geotech fields to the project report host.`}
              </span>
              {onOpenReportGuardrail ? (
                <button
                  type="button"
                  data-testid="geotech-goto-report-guardrail-btn"
                  onClick={onOpenReportGuardrail}
                  className="inline-flex h-7 items-center rounded-md bg-emerald-600 px-2.5 text-[11.5px] font-medium text-white hover:bg-emerald-700"
                >
                  {isZh ? '前往 04 报告与交付核验 →' : 'Open Stage 04 Verification →'}
                </button>
              ) : null}
            </div>
          ) : null}

          {geotechSyncError ? (
            <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[12px] text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-200">
              {geotechSyncError}
            </div>
          ) : null}

          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-4">
            {/* 1. Shield Tunneling Loganathan-Poulos & Peck */}
            <div data-testid="geotech-shield-card" className="min-w-0 space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ds-ink">
                  {isZh ? '1. 盾构地层沉降（Loganathan-Poulos 1998 & Peck）' : '1. Shield Tunnel Settlement (Loganathan-Poulos)'}
                </h3>
                <span className="rounded bg-blue-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                  Smax={geotechBundle.shield.maxSettlementMm.toFixed(2)} mm
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                <label className="flex flex-col gap-1 text-ds-muted">
                  <span>{isZh ? `地层损失率 V_L：${shieldGroundLossPct.toFixed(2)}%` : `Ground Loss V_L: ${shieldGroundLossPct.toFixed(2)}%`}</span>
                  <input
                    type="range"
                    min="0.4"
                    max="3.0"
                    step="0.05"
                    value={shieldGroundLossPct}
                    onChange={(e) => setShieldGroundLossPct(Number(e.target.value))}
                  />
                </label>
                <label className="flex flex-col gap-1 text-ds-muted">
                  <span>{isZh ? `评价深度 z：${shieldEvalDepthM.toFixed(1)} m` : `Eval Depth z: ${shieldEvalDepthM.toFixed(1)} m`}</span>
                  <input
                    type="range"
                    min="0"
                    max="10"
                    step="0.5"
                    value={shieldEvalDepthM}
                    onChange={(e) => setShieldEvalDepthM(Number(e.target.value))}
                  />
                </label>
              </div>
              <div
                data-testid="geotech-shield-svg"
                className="overflow-hidden rounded-lg border border-ds-border-muted bg-white p-1.5 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: geotechBundle.shield.svgChart }}
              />
              <p className="text-[11.5px] leading-relaxed text-ds-muted">{geotechBundle.shield.summaryZh}</p>
            </div>

            {/* 2. Foundation Pit m-Method FEM Servo Back-Analysis */}
            <div data-testid="geotech-pit-mmethod-card" className="min-w-0 space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ds-ink">
                  {isZh ? '2. 基坑 m 法弹性地基梁测斜伺服反演' : '2. Pit m-Method FEM Servo Back-Analysis'}
                </h3>
                <span className="rounded bg-indigo-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                  m*={geotechBundle.pitMMethod.calibratedMKnPerM4.toFixed(0)} kN/m⁴
                </span>
              </div>
              <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
                <span>{isZh ? `基坑开挖深度 h：${pitExcavationDepthM.toFixed(1)} m` : `Excavation Depth h: ${pitExcavationDepthM.toFixed(1)} m`}</span>
                <input
                  type="range"
                  min="6"
                  max="18"
                  step="0.5"
                  value={pitExcavationDepthM}
                  onChange={(e) => setPitExcavationDepthM(Number(e.target.value))}
                />
              </label>
              <div
                data-testid="geotech-pit-svg"
                className="overflow-hidden rounded-lg border border-ds-border-muted bg-white p-1.5 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: geotechBundle.pitMMethod.svgChart }}
              />
              <p className="text-[11.5px] leading-relaxed text-ds-muted">{geotechBundle.pitMMethod.summaryZh}</p>
            </div>

            {/* 3. Pit Base Heave / Artesian Uplift / Piping */}
            <div data-testid="geotech-pit-stability-card" className="min-w-0 space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ds-ink">
                  {isZh ? '3. 基坑抗隆起 · 承压水抗突涌 · 抗管涌验算' : '3. Pit Heave / Uplift / Piping Stability'}
                </h3>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                    geotechBundle.pitStability.allPassed
                      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-500/15 text-red-700 dark:text-red-300'
                  }`}
                >
                  {geotechBundle.pitStability.allPassed ? (isZh ? '三项满足' : 'All Passed') : (isZh ? '存在超限预警' : 'Alert')}
                </span>
              </div>
              <label className="flex flex-col gap-1 text-[11.5px] text-ds-muted">
                <span>{isZh ? `承压水头 H_w：${pitArtesianHeadM.toFixed(1)} m` : `Artesian Head H_w: ${pitArtesianHeadM.toFixed(1)} m`}</span>
                <input
                  type="range"
                  min="6"
                  max="20"
                  step="0.5"
                  value={pitArtesianHeadM}
                  onChange={(e) => setPitArtesianHeadM(Number(e.target.value))}
                />
              </label>
              <div className="grid grid-cols-3 gap-2 text-center">
                {[geotechBundle.pitStability.heave, geotechBundle.pitStability.artesianUplift, geotechBundle.pitStability.pipingSeepage]
                  .filter((it): it is NonNullable<typeof it> => Boolean(it))
                  .map((item) => (
                    <div
                      key={item.symbol}
                      className={`rounded-lg border p-2 ${
                        item.passed
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : 'border-red-500/40 bg-red-500/8'
                      }`}
                    >
                      <div className="text-[10.5px] text-ds-muted">{item.nameZh}</div>
                      <div className="mt-0.5 font-mono text-[14px] font-bold text-ds-ink">
                        {item.symbol}={item.computedFactor.toFixed(2)}
                      </div>
                      <div className="text-[10px] text-ds-muted">≥ {item.requiredMinimum.toFixed(2)}</div>
                    </div>
                  ))}
              </div>
              <p className="text-[11.5px] leading-relaxed text-ds-muted">{geotechBundle.pitStability.summaryZh}</p>
            </div>

            {/* 4. Slope Stability: Swedish & Simplified Bishop */}
            <div data-testid="geotech-slope-card" className="min-w-0 space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ds-ink">
                  {isZh ? '4. 边坡稳定条分法（简化 Bishop & 瑞典法）' : '4. Slope Stability (Bishop & Swedish)'}
                </h3>
                <span
                  className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                    geotechBundle.slope.passed
                      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-500/15 text-red-700 dark:text-red-300'
                  }`}
                >
                  Bishop Fs={geotechBundle.slope.bishopFs.toFixed(3)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                <label className="flex flex-col gap-1 text-ds-muted">
                  <span>{isZh ? `坡角 β：${slopeAngleDeg}°` : `Slope Angle β: ${slopeAngleDeg}°`}</span>
                  <input
                    type="range"
                    min="20"
                    max="60"
                    step="1"
                    value={slopeAngleDeg}
                    onChange={(e) => setSlopeAngleDeg(Number(e.target.value))}
                  />
                </label>
                <label className="flex flex-col gap-1 text-ds-muted">
                  <span>{isZh ? `孔隙水压比 r_u：${slopeRu.toFixed(2)}` : `Pore Ratio r_u: ${slopeRu.toFixed(2)}`}</span>
                  <input
                    type="range"
                    min="0"
                    max="0.45"
                    step="0.05"
                    value={slopeRu}
                    onChange={(e) => setSlopeRu(Number(e.target.value))}
                  />
                </label>
              </div>
              <div
                data-testid="geotech-slope-svg"
                className="overflow-hidden rounded-lg border border-ds-border-muted bg-white p-1.5 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: geotechBundle.slope.svgChart }}
              />
              <p className="text-[11.5px] leading-relaxed text-ds-muted">{geotechBundle.slope.summaryZh}</p>
            </div>
          </div>

          <p data-testid="geotech-mechanics-disclaimer" className="text-[11px] text-ds-muted">
            {geotechBundle.shield.disclaimer}
          </p>
        </div>
      ) : null}

      {/* TAB 7: Dual-Backend Safe CAD MCP Workbench (Wave B2) */}
      {activeTab === 'safe-cad' ? (
        <SafeCadWorkbenchPanel
          projectName={projectName}
          workspaceRoot={workspaceRoot}
          isZh={isZh}
          runtimeReady={runtimeReady}
          runtimeRequest={runtimeRequest}
        />
      ) : null}

      {/* TAB 8: RuiJian Tunnel Surface Defect Visual Inspection (Wave B3) */}
      {activeTab === 'tunnel-vision' ? (
        <TunnelVisionDefectPanel
          projectId={projectId}
          projectName={projectName}
          isZh={isZh}
          runtimeReady={runtimeReady}
          runtimeRequest={runtimeRequest}
          onOpenReportGuardrail={onOpenReportGuardrail}
        />
      ) : null}

      {/* TAB 5: 9-Type Special Report Generator + Write Handoff */}
      {activeTab === 'special-reports' ? (
        <div data-testid="monitoring-adv-panel-special-reports" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div className="w-72">
              <AccessibleSelect
                value={reportType}
                options={reportTypeOptions}
                onChange={setReportType}
                ariaLabel={isZh ? '选择 9 类监测专报类型' : 'Select special report type'}
                testId="special-report-type-select"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void downloadMarkdown(
                    generatedReport.writeWorkspaceHandoff.fileName,
                    generatedReport.markdown,
                    workspaceRoot
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-3 text-[12px] font-medium text-ds-ink"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{isZh ? '导出 Markdown' : 'Export MD'}</span>
              </button>
              <button
                type="button"
                data-testid="special-report-send-to-write"
                onClick={() => void handleSendReportToWrite()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white hover:brightness-105"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{isZh ? '推送至写作工作区精修' : 'Push to Write Workspace'}</span>
              </button>
            </div>
          </div>

          {handoffNotice ? (
            <div
              data-testid="special-report-handoff-notice"
              className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
            >
              {handoffNotice}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ds-muted">
            <div className="flex flex-wrap items-center gap-2">
              <span>{isZh ? `专报编号：${generatedReport.reportNumber}` : `Report No: ${generatedReport.reportNumber}`}</span>
              <span>·</span>
              <span>{isZh ? `内嵌矢量图：${generatedReport.embeddedCharts.length} 幅` : `Charts: ${generatedReport.embeddedCharts.length}`}</span>
              <span>·</span>
              <span>{isZh ? `依据标准：${generatedReport.metadata.standards.join('、')}` : generatedReport.metadata.standards.join(', ')}</span>
            </div>
            <button
              type="button"
              data-testid="special-report-source-toggle"
              onClick={() => setShowReportSource((v) => !v)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {showReportSource ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
              <span>{showReportSource ? (isZh ? '返回排版视图' : 'Formatted view') : (isZh ? '查看源码' : 'View source')}</span>
            </button>
          </div>

          {showReportSource ? (
            <pre
              data-testid="special-report-markdown-preview"
              className="max-h-[440px] overflow-auto whitespace-pre-wrap rounded-xl border border-ds-border-muted bg-ds-subtle p-4 font-mono text-[11.5px] leading-relaxed text-ds-ink"
            >
              {generatedReport.markdown}
            </pre>
          ) : (
            <div
              data-testid="special-report-markdown-preview"
              data-render-mode="formatted"
              className="max-h-[460px] overflow-auto rounded-xl border border-ds-border-muted bg-ds-card px-6 py-5 shadow-2xs"
            >
              <AssistantMarkdown
                text={generatedReport.markdown}
                streaming={false}
                restricted
                className="ds-markdown min-w-0 break-words text-[13px] leading-relaxed text-ds-ink"
              />
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
