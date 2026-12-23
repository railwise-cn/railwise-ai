import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ClipboardCopy,
  Compass,
  Crosshair,
  FileCode2,
  GitBranch,
  Layers,
  Play,
  ShieldAlert
} from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { AccessibleSelect } from '../ui/AccessibleSelect'
import {
  computePolarStakeout,
  evaluateAxialForce,
  evaluateCrossSectionOverbreak,
  evaluateInclinometerProfile,
  evaluateShieldGuidance,
  evaluateWaterLevel,
  type AxialForceResult,
  type CrossSectionOverbreakResult,
  type InclinometerProfileResult,
  type PolarStakeoutResult,
  type ShieldGuidanceResult,
  type SurveyAxisOrder,
  type WaterLevelResult
} from '../../../../../kun/src/engineering/survey-field-math-tools'
import {
  buildAlignment3dModel,
  computeAlignment3dInverse,
  evaluateAlignment3dForward,
  exportAlignmentToLandXml12,
  importAlignmentFromLandXml12,
  type Alignment3dInverseResult,
  type Alignment3dPointResult
} from '../../../../../kun/src/engineering/survey-alignment-3d'
import {
  computeGaussDirectionReduction,
  computeGaussDistanceReduction,
  type GaussDirectionReductionResult,
  type GaussDistanceReductionResult,
  type GeodeticEllipsoidId
} from '../../../../../kun/src/engineering/survey-geodesy-projection'

export type FieldCalcTabId =
  | 'polar-stakeout'
  | 'alignment-3d'
  | 'shield-attitude'
  | 'section-overbreak'
  | 'geotech-check'
  | 'gauss-reduction'

export interface SurveyFieldCalcWorkbenchProps {
  workspaceRoot?: string
  projectId?: string
  runtimeReady?: boolean
  initialTab?: FieldCalcTabId
  className?: string
}

function canCallRuntime(runtimeReady: boolean): boolean {
  return (
    runtimeReady &&
    typeof window !== 'undefined' &&
    typeof window.workwise?.runtimeRequest === 'function'
  )
}

async function postRuntimeJson<T>(path: string, body: unknown): Promise<T> {
  const res = await rendererRuntimeClient.runtimeRequest(path, 'POST', JSON.stringify(body))
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try {
      const parsed = JSON.parse(res.body) as { message?: string }
      if (parsed.message) msg = parsed.message
    } catch {
      if (res.body) msg = res.body
    }
    throw new Error(msg)
  }
  return JSON.parse(res.body) as T
}

function parseRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => (line.includes(',') || line.includes('，') ? line.split(/[,，]/).map((c) => c.trim()) : line.split(/\s+/)))
}

function buildMarkdownTable(headers: readonly string[], rows: ReadonlyArray<readonly (string | number)[]>): string {
  const head = `| ${headers.join(' | ')} |`
  const sep = `| ${headers.map(() => '---').join(' | ')} |`
  const body = rows.map((r) => `| ${r.join(' | ')} |`)
  return [head, sep, ...body].join('\n')
}

function buildCsvTable(headers: readonly string[], rows: ReadonlyArray<readonly (string | number)[]>): string {
  const esc = (v: string | number): string => `"${String(v).replaceAll('"', '""')}"`
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n')
}

function badgeClass(status: 'pass' | 'normal' | 'attention' | 'warning' | 'fail' | 'alarm'): string {
  if (status === 'pass' || status === 'normal') {
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
  }
  if (status === 'attention' || status === 'warning') {
    return 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200'
  }
  return 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200'
}

export function SurveyFieldCalcWorkbench({
  runtimeReady = false,
  initialTab = 'polar-stakeout',
  className = ''
}: SurveyFieldCalcWorkbenchProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const [activeTab, setActiveTab] = useState<FieldCalcTabId>(initialTab)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')

  // 1. Polar Stakeout state
  const [axisOrder, setAxisOrder] = useState<SurveyAxisOrder>('NE')
  const [stationStr, setStationStr] = useState('ST01, 1000.000, 500.000, 10.250')
  const [backsightStr, setBacksightStr] = useState('BS01, 1120.000, 500.000')
  const [ihStr, setIhStr] = useState('1.520')
  const [phStr, setPhStr] = useState('1.300')
  const [polarTargetsStr, setPolarTargetsStr] = useState(
    'P1, 1000.000, 620.000, 12.100\nP2, 1060.000, 580.000, 11.450\nP3, 940.000, 540.000, 9.800'
  )
  const [polarResult, setPolarResult] = useState<PolarStakeoutResult | null>(null)

  // 2. 3D Alignment state
  const [alignMode, setAlignMode] = useState<'forward' | 'inverse' | 'landxml'>('forward')
  const [alignStartStr, setAlignStartStr] = useState('0, 0, 1000')
  const [alignJdStr, setAlignJdStr] = useState('JD1, 300, 0, 400, 60, 60, 80, 15')
  const [alignEndStr, setAlignEndStr] = useState('500, 260')
  const [alignVpiStr, setAlignVpiStr] = useState('1000, 20.0, 0\n1300, 24.5, 3000\n1700, 20.5, 0')
  const [alignStationsStr, setAlignStationsStr] = useState('1050, 0\n1200, 0\n1260, 2.5\n1380, -2.0')
  const [alignInverseTargetsStr, setAlignInverseTargetsStr] = useState('T1, 210.000, 3.200\nT2, 330.000, 52.000')
  const [alignForwardResults, setAlignForwardResults] = useState<Alignment3dPointResult[]>([])
  const [alignInverseResults, setAlignInverseResults] = useState<Array<Alignment3dInverseResult & { pointId: string }>>([])
  const [landXmlText, setLandXmlText] = useState('')

  // 3. Shield Attitude state
  const [shieldRing, setShieldRing] = useState('328')
  const [shieldHeadStr, setShieldHeadStr] = useState('105.000, 50.038, -9.910')
  const [shieldTailStr, setShieldTailStr] = useState('95.000, 50.018, -10.105')
  const [shieldAxisStr, setShieldAxisStr] = useState('100.000, 50.000, -10.000, 0.0, 20.0')
  const [shieldRollStr, setShieldRollStr] = useState('0.85')
  const [shieldResult, setShieldResult] = useState<ShieldGuidanceResult | null>(null)

  // 4. Section Overbreak state
  const [sectionId, setSectionId] = useState('DK12+350')
  const [designRadiusStr, setDesignRadiusStr] = useState('3.100')
  const [clearanceRadiusStr, setClearanceRadiusStr] = useState('2.950')
  const [overbreakLimitStr, setOverbreakLimitStr] = useState('150')
  const [sectionPointsStr, setSectionPointsStr] = useState(
    'P1, 0, 3.180\nP2, 60, 3.275\nP3, 120, 3.090\nP4, 180, 3.120\nP5, 240, 2.930\nP6, 300, 3.150'
  )
  const [sectionResult, setSectionResult] = useState<CrossSectionOverbreakResult | null>(null)

  // 5. Geotech Check state
  const [geotechKind, setGeotechKind] = useState<'inclinometer' | 'axial-force' | 'water-level'>('inclinometer')
  const [geotechDraft, setGeotechDraft] = useState(
    '2, 24.5, 21.0\n4, 31.2, 26.8\n6, 18.4, 15.2\n8, 5.1, 4.3\n10, 0.0, 0.0'
  )
  const [excavationDepthStr, setExcavationDepthStr] = useState('12.0')
  const [designForceStr, setDesignForceStr] = useState('1200')
  const [groundElevStr, setGroundElevStr] = useState('5.0')
  const [inclinometerResult, setInclinometerResult] = useState<InclinometerProfileResult | null>(null)
  const [axialResult, setAxialResult] = useState<AxialForceResult | null>(null)
  const [waterResult, setWaterResult] = useState<WaterLevelResult | null>(null)

  // 6. Gauss (t - T) & Offset Elevation Reduction state
  const [gaussEllipsoid, setGaussEllipsoid] = useState<GeodeticEllipsoidId>('CGCS2000')
  const [gaussFromStr, setGaussFromStr] = useState('3320000.000, 580000.000')
  const [gaussToStr, setGaussToStr] = useState('3325000.000, 581200.000')
  const [gaussFalseEastStr, setGaussFalseEastStr] = useState('500000')
  const [gaussHeightStr, setGaussHeightStr] = useState('350.0')
  const [gaussZetaStr, setGaussZetaStr] = useState('12.5')
  const [gaussHpStr, setGaussHpStr] = useState('300.0')
  const [gaussDirResult, setGaussDirResult] = useState<GaussDirectionReductionResult | null>(null)
  const [gaussDistResult, setGaussDistResult] = useState<GaussDistanceReductionResult | null>(null)

  const buildAlignmentInputFromForm = () => {
    const [sn, se, sSta] = alignStartStr.split(/[,，\s]+/).map(Number)
    const [en, ee] = alignEndStr.split(/[,，\s]+/).map(Number)
    const jds = parseRows(alignJdStr).map((r, i) => ({
      id: r[0] || `JD${i + 1}`,
      n: Number(r[1]),
      e: Number(r[2]),
      radiusM: Number(r[3]),
      spiralInLengthM: Number(r[4] ?? 0),
      spiralOutLengthM: Number(r[5] ?? r[4] ?? 0),
      cantMm: Number(r[6] ?? 0),
      wideningMm: Number(r[7] ?? 0)
    }))
    const verticalVpis = parseRows(alignVpiStr).map((r, i) => ({
      id: `VPI${i + 1}`,
      stationM: Number(r[0]),
      elevationM: Number(r[1]),
      ...(Number(r[2]) > 0 ? { curveRadiusM: Number(r[2]) } : {})
    }))
    return {
      name: 'RailLine-3D',
      stationPrefix: 'DK',
      startStationM: Number.isFinite(sSta) ? sSta! : 0,
      jdChain: {
        start: { n: sn!, e: se!, stationM: Number.isFinite(sSta) ? sSta! : 0 },
        jds,
        end: { n: en!, e: ee! }
      },
      verticalVpis
    }
  }

  const runCurrentCalculation = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setCopyStatus('')
    try {
      if (activeTab === 'polar-stakeout') {
        const stParts = stationStr.split(/[,，\s]+/).filter(Boolean)
        const bsParts = backsightStr.split(/[,，\s]+/).filter(Boolean)
        const targets = parseRows(polarTargetsStr).map((r, i) => ({
          id: r[0] || `T${i + 1}`,
          x: Number(r[1]),
          y: Number(r[2]),
          ...(r[3] !== undefined && r[3] !== '' ? { designElevationM: Number(r[3]) } : {})
        }))
        const payload = {
          axisOrder,
          station: { id: stParts[0] || 'ST1', x: Number(stParts[1]), y: Number(stParts[2]) },
          backsight: { id: bsParts[0] || 'BS1', x: Number(bsParts[1]), y: Number(bsParts[2]) },
          ...(stParts[3] !== undefined ? { stationElevationM: Number(stParts[3]) } : {}),
          instrumentHeightM: Number(ihStr) || 0,
          prismHeightM: Number(phStr) || 0,
          targets
        }
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: PolarStakeoutResult }>(
            '/v1/engineering/field-calc/polar-stakeout',
            payload
          )
          setPolarResult(resp.result)
        } else {
          setPolarResult(computePolarStakeout(payload))
        }
      } else if (activeTab === 'alignment-3d') {
        const alignment = buildAlignmentInputFromForm()
        if (alignMode === 'forward') {
          const stations = parseRows(alignStationsStr).map((r) => ({
            stationM: Number(r[0]),
            lateralOffsetM: Number(r[1] ?? 0)
          }))
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{ ok: true; results: Alignment3dPointResult[] }>(
              '/v1/engineering/field-calc/alignment-forward',
              { alignment, stations }
            )
            setAlignForwardResults(resp.results)
          } else {
            const model = buildAlignment3dModel(alignment)
            setAlignForwardResults(
              stations.map((s) => evaluateAlignment3dForward(model, s.stationM, { lateralOffsetM: s.lateralOffsetM }))
            )
          }
        } else if (alignMode === 'inverse') {
          const targets = parseRows(alignInverseTargetsStr).map((r, i) => ({
            id: r[0] || `P${i + 1}`,
            n: Number(r[1]),
            e: Number(r[2])
          }))
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{
              ok: true
              results: Array<Alignment3dInverseResult & { pointId: string }>
            }>('/v1/engineering/field-calc/alignment-inverse', { alignment, targets })
            setAlignInverseResults(resp.results)
          } else {
            const model = buildAlignment3dModel(alignment)
            setAlignInverseResults(
              targets.map((pt) => ({ pointId: pt.id, ...computeAlignment3dInverse(model, { n: pt.n, e: pt.e }) }))
            )
          }
        } else {
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{ ok: true; xml: string }>(
              '/v1/engineering/field-calc/alignment-landxml',
              { action: 'export', alignment }
            )
            setLandXmlText(resp.xml)
          } else {
            const model = buildAlignment3dModel(alignment)
            setLandXmlText(exportAlignmentToLandXml12(model))
          }
        }
      } else if (activeTab === 'shield-attitude') {
        const [hx, hy, hz] = shieldHeadStr.split(/[,，\s]+/).map(Number)
        const [tx, ty, tz] = shieldTailStr.split(/[,，\s]+/).map(Number)
        const [ax, ay, az, azim, grade] = shieldAxisStr.split(/[,，\s]+/).map(Number)
        const payload = {
          ringNumber: Number(shieldRing) || 1,
          headPosition: { x: hx!, y: hy!, z: hz! },
          tailPosition: { x: tx!, y: ty!, z: tz! },
          designAxis: { x: ax!, y: ay!, z: az!, azimuthDeg: azim!, gradePermille: grade ?? 0 },
          rollDeg: Number(shieldRollStr) || 0,
          horizontalLimitMm: 50,
          verticalLimitMm: 50,
          rollLimitDeg: 1.5
        }
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: ShieldGuidanceResult }>(
            '/v1/engineering/field-calc/shield-attitude',
            payload
          )
          setShieldResult(resp.result)
        } else {
          setShieldResult(evaluateShieldGuidance(payload))
        }
      } else if (activeTab === 'section-overbreak') {
        const measuredProfile = parseRows(sectionPointsStr).map((r) => ({
          pointId: r[0],
          angleDeg: Number(r[1]),
          radiusM: Number(r[2])
        }))
        const payload = {
          sectionId,
          designRadiusM: Number(designRadiusStr),
          clearanceRadiusM: Number(clearanceRadiusStr),
          overbreakLimitMm: Number(overbreakLimitStr),
          underbreakLimitMm: 0,
          clearanceSafetyMarginMm: 50,
          measuredProfile
        }
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: CrossSectionOverbreakResult }>(
            '/v1/engineering/field-calc/section-overbreak',
            payload
          )
          setSectionResult(resp.result)
        } else {
          setSectionResult(evaluateCrossSectionOverbreak(payload))
        }
      } else if (activeTab === 'geotech-check') {
        const rows = parseRows(geotechDraft)
        if (geotechKind === 'inclinometer') {
          const payload = {
            pointId: 'CX-01',
            excavationDepthM: Number(excavationDepthStr) || 12,
            pitSafetyGrade: 1 as const,
            elapsedDays: 1,
            directProfile: rows.map((r) => ({
              depthM: Number(r[0]),
              cumulativeMm: Number(r[1]),
              ...(r[2] !== undefined ? { previousCumulativeMm: Number(r[2]) } : {})
            }))
          }
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{ ok: true; result: InclinometerProfileResult }>(
              '/v1/engineering/field-calc/geotech-check',
              { kind: 'inclinometer', payload }
            )
            setInclinometerResult(resp.result)
          } else {
            setInclinometerResult(evaluateInclinometerProfile(payload))
          }
        } else if (geotechKind === 'axial-force') {
          const payload = {
            pointId: 'ZL-01',
            strutType: 'steel' as const,
            designForceKn: Number(designForceStr) || 1200,
            crossSectionAreaM2: 0.02,
            readings: rows.map((r) => ({ timestamp: r[0]!, value: Number(r[1]) }))
          }
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{ ok: true; result: AxialForceResult }>(
              '/v1/engineering/field-calc/geotech-check',
              { kind: 'axial-force', payload }
            )
            setAxialResult(resp.result)
          } else {
            setAxialResult(evaluateAxialForce(payload))
          }
        } else {
          const payload = {
            wellId: 'SW-01',
            groundElevationM: Number(groundElevStr) || 5.0,
            initialLevelM: 3.0,
            levelType: 'elevation' as const,
            drawdownCumulativeAlertM: 1.0,
            drawdownRateAlertMPerDay: 0.5,
            excavationBottomElevationM: 1.5,
            records: rows.map((r) => ({ timestamp: r[0]!, levelM: Number(r[1]) }))
          }
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{ ok: true; result: WaterLevelResult }>(
              '/v1/engineering/field-calc/geotech-check',
              { kind: 'water-level', payload }
            )
            setWaterResult(resp.result)
          } else {
            setWaterResult(evaluateWaterLevel(payload))
          }
        }
      } else if (activeTab === 'gauss-reduction') {
        const [x1, y1] = gaussFromStr.split(/[,，\s]+/).map(Number)
        const [x2, y2] = gaussToStr.split(/[,，\s]+/).map(Number)
        const falseEastingM = Number(gaussFalseEastStr) || 0
        const payload = {
          operation: 'combined',
          from: { x: x1!, y: y1! },
          to: { x: x2!, y: y2! },
          ellipsoid: gaussEllipsoid,
          falseEastingM,
          groundNormalHeightM: Number(gaussHeightStr) || 0,
          heightAnomalyM: Number(gaussZetaStr) || 0,
          offsetElevationM: Number(gaussHpStr) || 0
        }
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{
            ok: true
            direction: GaussDirectionReductionResult
            distance: GaussDistanceReductionResult
          }>('/v1/engineering/coordinate-workbench/gauss-reduction', payload)
          setGaussDirResult(resp.direction)
          setGaussDistResult(resp.distance)
        } else {
          const dir = computeGaussDirectionReduction({
            from: payload.from,
            to: payload.to,
            ellipsoid: gaussEllipsoid,
            falseEastingM
          })
          const dist = computeGaussDistanceReduction({
            distanceM: dir.chordLengthM,
            y1M: dir.ym1,
            y2M: dir.ym2,
            meanLatitudeDeg: dir.meanLatitudeDeg,
            azimuthDeg: dir.chordAzimuthDeg,
            ellipsoid: gaussEllipsoid,
            groundNormalHeightM: payload.groundNormalHeightM,
            heightAnomalyM: payload.heightAnomalyM,
            offsetElevationM: payload.offsetElevationM
          })
          setGaussDirResult(dir)
          setGaussDistResult(dist)
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleImportLandXml = async (): Promise<void> => {
    setError('')
    try {
      if (!landXmlText.trim()) throw new Error('请先粘贴或生成 LandXML 1.2 内容。')
      const model = canCallRuntime(runtimeReady)
        ? (
            await postRuntimeJson<{ ok: true; alignment: ReturnType<typeof importAlignmentFromLandXml12> }>(
              '/v1/engineering/field-calc/alignment-landxml',
              { action: 'import', xml: landXmlText }
            )
          ).alignment
        : importAlignmentFromLandXml12(landXmlText)
      setCopyStatus(
        `LandXML 导入校验通过：${model.name}，共 ${model.elements.length} 个平曲线要素，总长 ${model.totalLengthM.toFixed(3)} m。`
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSwitchGeotechKind = (kind: 'inclinometer' | 'axial-force' | 'water-level'): void => {
    setGeotechKind(kind)
    setError('')
    if (kind === 'inclinometer') {
      setGeotechDraft('2, 24.5, 21.0\n4, 31.2, 26.8\n6, 18.4, 15.2\n8, 5.1, 4.3\n10, 0.0, 0.0')
    } else if (kind === 'axial-force') {
      setGeotechDraft('2026-05-01T08:00:00Z, 680\n2026-05-02T08:00:00Z, 860\n2026-05-03T08:00:00Z, 995')
    } else {
      setGeotechDraft('2026-05-01T08:00:00Z, 2.75\n2026-05-02T08:00:00Z, 2.15\n2026-05-03T08:00:00Z, 1.85')
    }
  }

  const getCurrentExportTable = (): { headers: string[]; rows: Array<Array<string | number>> } | null => {
    if (activeTab === 'polar-stakeout' && polarResult) {
      return {
        headers: ['点号', '设计X', '设计Y', '方位角', '水平夹角', '平距(m)', '高差(m)'],
        rows: polarResult.targets.map((r) => [
          r.pointId,
          r.designX.toFixed(4),
          r.designY.toFixed(4),
          r.azimuthDms,
          r.horizontalAngleDms,
          r.horizontalDistanceM.toFixed(4),
          r.heightDiffM !== undefined ? r.heightDiffM.toFixed(4) : ''
        ])
      }
    }
    if (activeTab === 'alignment-3d' && alignMode === 'forward' && alignForwardResults.length > 0) {
      return {
        headers: ['里程', '要素', '偏距(m)', '北坐标N(m)', '东坐标E(m)', '轨面高程Z(m)', '切线方位(°)', '超高(mm)'],
        rows: alignForwardResults.map((r) => [
          r.stationFormatted,
          r.elementType,
          r.lateralOffsetM.toFixed(3),
          r.n.toFixed(4),
          r.e.toFixed(4),
          r.railElevationM !== null ? r.railElevationM.toFixed(4) : '',
          r.tangentAzimuthDeg.toFixed(5),
          r.cantMm.toFixed(1)
        ])
      }
    }
    if (activeTab === 'alignment-3d' && alignMode === 'inverse' && alignInverseResults.length > 0) {
      return {
        headers: ['点号', '里程', '偏距(m)', '左右侧', '切线方位(°)', '轨面高程(m)', '收敛残差(mm)'],
        rows: alignInverseResults.map((r) => [
          r.pointId,
          r.stationFormatted,
          r.signedOffsetM.toFixed(4),
          r.side,
          r.tangentAzimuthDeg.toFixed(5),
          r.railElevationM !== null ? r.railElevationM.toFixed(4) : '',
          (r.convergenceErrorM * 1000).toFixed(5)
        ])
      }
    }
    if (activeTab === 'shield-attitude' && shieldResult) {
      return {
        headers: ['环号', '中心水平偏差(mm)', '中心竖向偏差(mm)', '盾头水平(mm)', '盾尾水平(mm)', '滚转角(°)', '预警等级'],
        rows: [
          [
            shieldResult.ringNumber,
            shieldResult.centerDeviation.horizontalMm,
            shieldResult.centerDeviation.verticalMm,
            shieldResult.headDeviation.horizontalMm,
            shieldResult.tailDeviation.horizontalMm,
            shieldResult.attitude.rollDeg ?? '',
            shieldResult.alerts.overall
          ]
        ]
      }
    }
    if (activeTab === 'section-overbreak' && sectionResult) {
      return {
        headers: ['点号', '角度(°)', '设计半径(m)', '实测半径(m)', '超欠挖(mm)', '限界余量(mm)', '判定'],
        rows: sectionResult.details.map((d) => [
          d.pointId ?? '',
          d.angleDeg,
          d.designRadiusM.toFixed(4),
          d.measuredRadiusM.toFixed(4),
          d.deviationMm.toFixed(1),
          d.clearanceMarginMm !== undefined ? d.clearanceMarginMm.toFixed(1) : '',
          d.clearanceStatus === 'encroachment' ? '侵限' : d.overbreakStatus
        ])
      }
    }
    if (activeTab === 'geotech-check') {
      if (geotechKind === 'inclinometer' && inclinometerResult) {
        return {
          headers: ['深度(m)', '累计位移A(mm)', '合位移(mm)', '日速率(mm/d)', '状态'],
          rows: inclinometerResult.profile.map((r) => [
            r.depthM,
            r.cumulativeAMm,
            r.resultantMm,
            r.dailyRateMmPerDay ?? '',
            r.status
          ])
        }
      }
      if (geotechKind === 'axial-force' && axialResult) {
        return {
          headers: ['时间', '轴力(kN)', '设计占比(%)', '预警分级'],
          rows: axialResult.readings.map((r) => [r.timestamp, r.forceKn, r.designRatioPct, r.alertTier])
        }
      }
      if (geotechKind === 'water-level' && waterResult) {
        return {
          headers: ['时间', '水位标高(m)', '累计降深(m)', '变化速率(m/d)', '状态'],
          rows: waterResult.records.map((r) => [
            r.timestamp,
            r.elevationM,
            r.drawdownM,
            r.rateMPerDay ?? '',
            r.status
          ])
        }
      }
    }
    if (activeTab === 'gauss-reduction' && gaussDirResult && gaussDistResult) {
      return {
        headers: ['方向改化(t-T)(″)', '反向改化(″)', '高程归化(mm)', '高斯改化(mm)', '总长度变形(cm/km)', '规范判定'],
        rows: [
          [
            gaussDirResult.delta12ArcSec.toFixed(4),
            gaussDirResult.reverseDelta21ArcSec.toFixed(4),
            gaussDistResult.heightReductionMm.toFixed(2),
            gaussDistResult.gaussReductionMm.toFixed(2),
            gaussDistResult.totalDeformationCmPerKm.toFixed(4),
            gaussDistResult.withinSpec ? '合格(≤2.5cm/km)' : '超限'
          ]
        ]
      }
    }
    return null
  }

  const copyExport = async (kind: 'csv' | 'markdown'): Promise<void> => {
    const tbl = getCurrentExportTable()
    if (!tbl) return
    const text = kind === 'csv' ? buildCsvTable(tbl.headers, tbl.rows) : buildMarkdownTable(tbl.headers, tbl.rows)
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      setCopyStatus(kind === 'csv' ? '已复制 CSV 成果表到剪贴板。' : '已复制 Markdown 成果表到剪贴板。')
    } catch {
      setCopyStatus('已生成成果表。')
    }
  }

  const tabs: Array<{ id: FieldCalcTabId; label: string; icon: ReactElement }> = [
    { id: 'polar-stakeout', label: '极坐标放样', icon: <Crosshair aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'alignment-3d', label: '三维曲线与 LandXML', icon: <GitBranch aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'shield-attitude', label: '盾构姿态引导', icon: <Compass aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'section-overbreak', label: '断面超欠挖', icon: <Layers aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'geotech-check', label: '基坑测斜/轴力/水位', icon: <Activity aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'gauss-reduction', label: '高斯(t-T)与抵偿改化', icon: <Calculator aria-hidden="true" className="h-3.5 w-3.5" /> }
  ]

  const exportTableAvailable = getCurrentExportTable() !== null

  return (
    <section
      aria-label={t('surveyFieldCalcTitle', { defaultValue: '工程外业计算器工作台' })}
      className={`min-w-0 space-y-4 rounded-xl border border-ds-border bg-ds-card p-4 text-[12px] text-ds-ink ${className}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted pb-3">
        <div className="flex items-center gap-2">
          <Calculator aria-hidden="true" className="h-4 w-4 text-accent" />
          <div>
            <h3 className="text-[14px] font-semibold text-ds-ink">
              {t('surveyFieldCalcHeading', { defaultValue: '轨交外业精密计算工作台 (v0.7.0)' })}
            </h3>
            <p className="text-[11px] text-ds-muted">
              极坐标放样 · 连续多交点三维曲线正反算 & LandXML 1.2 · 盾构姿态 · 断面超欠挖 · 测斜/轴力/水位 · 高斯(t-T)投影改化
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!exportTableAvailable}
            onClick={() => void copyExport('csv')}
            className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2.5 py-1 text-[11px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-45"
          >
            <ClipboardCopy aria-hidden="true" className="h-3 w-3" />
            <span>复制 CSV</span>
          </button>
          <button
            type="button"
            disabled={!exportTableAvailable}
            onClick={() => void copyExport('markdown')}
            className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2.5 py-1 text-[11px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-45"
          >
            <FileCode2 aria-hidden="true" className="h-3 w-3" />
            <span>复制 Markdown 表</span>
          </button>
        </div>
      </header>

      <div role="tablist" aria-label="Field calculation tabs" className="flex flex-wrap gap-1.5">
        {tabs.map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setActiveTab(tab.id)
                setError('')
                setCopyStatus('')
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition ${
                active
                  ? 'border-accent bg-accent text-white'
                  : 'border-ds-border bg-ds-subtle text-ds-ink hover:bg-ds-hover'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* Tab Panel Inputs */}
      <div className="space-y-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
        {activeTab === 'polar-stakeout' ? (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">测站 (点号, X, Y [, 高程H])</span>
                <input
                  value={stationStr}
                  onChange={(e) => setStationStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-[11.5px]"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">后视点 (点号, X, Y)</span>
                <input
                  value={backsightStr}
                  onChange={(e) => setBacksightStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-[11.5px]"
                />
              </label>
              <div className="grid grid-cols-[minmax(98px,1.25fr)_1fr_1fr] gap-1.5">
                <div className="space-y-1">
                  <span className="block text-[11px] text-ds-muted">坐标系</span>
                  <AccessibleSelect
                    ariaLabel="坐标系"
                    value={axisOrder}
                    onChange={(val) => setAxisOrder(val as SurveyAxisOrder)}
                    options={[
                      { value: 'NE', label: 'NE(测量)' },
                      { value: 'EN', label: 'EN(CAD)' }
                    ]}
                    className="h-7 text-[11.5px]"
                  />
                </div>
                <label className="space-y-1">
                  <span className="block text-[11px] text-ds-muted">仪高(m)</span>
                  <input
                    value={ihStr}
                    onChange={(e) => setIhStr(e.target.value)}
                    className="w-full rounded border border-ds-border bg-ds-card px-1.5 py-1 font-mono text-[11.5px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[11px] text-ds-muted">棱镜高(m)</span>
                  <input
                    value={phStr}
                    onChange={(e) => setPhStr(e.target.value)}
                    className="w-full rounded border border-ds-border bg-ds-card px-1.5 py-1 font-mono text-[11.5px]"
                  />
                </label>
              </div>
            </div>
            <label className="block space-y-1">
              <span className="block text-[11px] text-ds-muted">放样目标点列表 (点号, X, Y [, 设计高程H])</span>
              <textarea
                rows={4}
                value={polarTargetsStr}
                onChange={(e) => setPolarTargetsStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card p-2 font-mono text-[11px]"
              />
            </label>
          </div>
        ) : null}

        {activeTab === 'alignment-3d' ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {(['forward', 'inverse', 'landxml'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAlignMode(m)}
                  className={`rounded border px-2.5 py-1 text-[11.5px] font-medium ${
                    alignMode === m ? 'border-accent bg-accent text-white' : 'border-ds-border bg-ds-card text-ds-ink'
                  }`}
                >
                  {m === 'forward' ? '三维正算 (K → N,E,Z)' : m === 'inverse' ? '曲线解析反算 (N,E → K,偏距)' : 'LandXML 1.2 导入导出'}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">起点 (N, E, 起始里程K)</span>
                <input
                  value={alignStartStr}
                  onChange={(e) => setAlignStartStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-[11.5px]"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">终点 (N, E)</span>
                <input
                  value={alignEndStr}
                  onChange={(e) => setAlignEndStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-[11.5px]"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">交点 JD (编号, N, E, R, Ls1, Ls2, 超高mm, 加宽mm)</span>
                <textarea
                  rows={2}
                  value={alignJdStr}
                  onChange={(e) => setAlignJdStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">纵断面变坡点 VPI (里程K, 高程Z, 竖曲线半径R)</span>
                <textarea
                  rows={2}
                  value={alignVpiStr}
                  onChange={(e) => setAlignVpiStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
                />
              </label>
            </div>
            {alignMode === 'forward' ? (
              <label className="block space-y-1">
                <span className="block text-[11px] text-ds-muted">正算里程与横偏距 (里程K, 偏距m 左负右正)</span>
                <textarea
                  rows={3}
                  value={alignStationsStr}
                  onChange={(e) => setAlignStationsStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
                />
              </label>
            ) : alignMode === 'inverse' ? (
              <label className="block space-y-1">
                <span className="block text-[11px] text-ds-muted">反算实测点 (点号, 北坐标N, 东坐标E)</span>
                <textarea
                  rows={3}
                  value={alignInverseTargetsStr}
                  onChange={(e) => setAlignInverseTargetsStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
                />
              </label>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-ds-muted">LandXML 1.2 XML 内容</span>
                  <button
                    type="button"
                    onClick={() => void handleImportLandXml()}
                    className="rounded border border-ds-border bg-ds-card px-2 py-0.5 text-[11px] font-medium hover:bg-ds-hover"
                  >
                    解析校验 LandXML
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={landXmlText}
                  onChange={(e) => setLandXmlText(e.target.value)}
                  placeholder={
                    isZh
                      ? '点击下方“执行计算”生成标准 LandXML 1.2，或粘贴已有 LandXML 后点击“解析校验”。'
                      : 'Click "Run Calculation" below to generate LandXML 1.2, or paste LandXML to parse and validate.'
                  }
                  className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
                />
              </div>
            )}
          </div>
        ) : null}

        {activeTab === 'shield-attitude' ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">当前管片环号</span>
              <input
                value={shieldRing}
                onChange={(e) => setShieldRing(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">盾头坐标 (N, E, Z)</span>
              <input
                value={shieldHeadStr}
                onChange={(e) => setShieldHeadStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">盾尾坐标 (N, E, Z)</span>
              <input
                value={shieldTailStr}
                onChange={(e) => setShieldTailStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] text-ds-muted">设计轴线参考点与姿态 (N, E, Z, 方位角°, 纵坡‰)</span>
              <input
                value={shieldAxisStr}
                onChange={(e) => setShieldAxisStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">滚转角 Roll (°)</span>
              <input
                value={shieldRollStr}
                onChange={(e) => setShieldRollStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
          </div>
        ) : null}

        {activeTab === 'section-overbreak' ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">断面编号</span>
                <input
                  value={sectionId}
                  onChange={(e) => setSectionId(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">设计开挖半径(m)</span>
                <input
                  value={designRadiusStr}
                  onChange={(e) => setDesignRadiusStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">建筑限界半径(m)</span>
                <input
                  value={clearanceRadiusStr}
                  onChange={(e) => setClearanceRadiusStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">超挖限值(mm)</span>
                <input
                  value={overbreakLimitStr}
                  onChange={(e) => setOverbreakLimitStr(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="block text-[11px] text-ds-muted">实测极坐标断面点 (点号, 角度°, 实测半径m)</span>
              <textarea
                rows={4}
                value={sectionPointsStr}
                onChange={(e) => setSectionPointsStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
        ) : null}

        {activeTab === 'geotech-check' ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {(['inclinometer', 'axial-force', 'water-level'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => handleSwitchGeotechKind(k)}
                  className={`rounded border px-2.5 py-1 text-[11.5px] font-medium ${
                    geotechKind === k ? 'border-accent bg-accent text-white' : 'border-ds-border bg-ds-card text-ds-ink'
                  }`}
                >
                  {k === 'inclinometer' ? '深层测斜 (GB 50497)' : k === 'axial-force' ? '支撑轴力 (60/70/80%)' : '地下水位检核'}
                </button>
              ))}
              {geotechKind === 'inclinometer' ? (
                <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-ds-muted">
                  <span>基坑开挖深度 H(m)</span>
                  <input
                    value={excavationDepthStr}
                    onChange={(e) => setExcavationDepthStr(e.target.value)}
                    className="w-16 rounded border border-ds-border bg-ds-card px-1.5 py-0.5 font-mono text-ds-ink"
                  />
                </label>
              ) : geotechKind === 'axial-force' ? (
                <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-ds-muted">
                  <span>设计轴力(kN)</span>
                  <input
                    value={designForceStr}
                    onChange={(e) => setDesignForceStr(e.target.value)}
                    className="w-20 rounded border border-ds-border bg-ds-card px-1.5 py-0.5 font-mono text-ds-ink"
                  />
                </label>
              ) : (
                <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-ds-muted">
                  <span>地面标高(m)</span>
                  <input
                    value={groundElevStr}
                    onChange={(e) => setGroundElevStr(e.target.value)}
                    className="w-16 rounded border border-ds-border bg-ds-card px-1.5 py-0.5 font-mono text-ds-ink"
                  />
                </label>
              )}
            </div>
            <label className="block space-y-1">
              <span className="block text-[11px] text-ds-muted">
                {geotechKind === 'inclinometer'
                  ? '深度位移序列 (深度m, 本期累计mm, 上期累计mm)'
                  : geotechKind === 'axial-force'
                    ? '轴力监测序列 (ISO时间, 轴力kN)'
                    : '水位观测序列 (ISO时间, 水位标高m)'}
              </span>
              <textarea
                rows={4}
                value={geotechDraft}
                onChange={(e) => setGeotechDraft(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card p-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
        ) : null}

        {activeTab === 'gauss-reduction' ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            <div className="space-y-1">
              <span className="block text-[11px] text-ds-muted">参考椭球</span>
              <AccessibleSelect
                ariaLabel="参考椭球"
                value={gaussEllipsoid}
                onChange={(val) => setGaussEllipsoid(val as GeodeticEllipsoidId)}
                options={[
                  { value: 'CGCS2000', label: 'CGCS2000' },
                  { value: 'WGS84', label: 'WGS84' },
                  { value: 'Xian80', label: "Xi'an 80" },
                  { value: 'Beijing54', label: 'Beijing 54' }
                ]}
                className="h-7 text-[11.5px]"
              />
            </div>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">测站高斯坐标 (X北, Y东)</span>
              <input
                value={gaussFromStr}
                onChange={(e) => setGaussFromStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">目标高斯坐标 (X北, Y东)</span>
              <input
                value={gaussToStr}
                onChange={(e) => setGaussToStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">东加常数 Y0 (m)</span>
              <input
                value={gaussFalseEastStr}
                onChange={(e) => setGaussFalseEastStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">地面正常高 H (m)</span>
              <input
                value={gaussHeightStr}
                onChange={(e) => setGaussHeightStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">高程异常 ζ (m)</span>
              <input
                value={gaussZetaStr}
                onChange={(e) => setGaussZetaStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-ds-muted">抵偿高程面 Hp (m)</span>
              <input
                value={gaussHpStr}
                onChange={(e) => setGaussHpStr(e.target.value)}
                className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono"
              />
            </label>
          </div>
        ) : null}

        <div className="flex items-center justify-end pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => void runCurrentCalculation()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[12px] font-medium text-white hover:opacity-95 disabled:opacity-50"
          >
            <Play aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{t('surveyFieldCalcRun', { defaultValue: '执行计算' })}</span>
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200">
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
      {copyStatus ? (
        <p role="status" className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{copyStatus}</span>
        </p>
      ) : null}

      {/* Result Displays */}
      {activeTab === 'polar-stakeout' && polarResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <span>
              后视方位角：<strong>{polarResult.backsight.azimuthDms}</strong> · 后视平距：
              <strong className="tabular-nums">{polarResult.backsight.horizontalDistanceM.toFixed(4)} m</strong>
            </span>
            <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${badgeClass('pass')}`}>
              共 {polarResult.pointCount} 点 · {polarResult.axisOrder} 约定
            </span>
          </div>
          <div className="overflow-auto rounded border border-ds-border-muted">
            <table className="w-full text-left text-[11.5px]">
              <thead className="bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">目标点</th>
                  <th className="px-2.5 py-1.5">坐标方位角</th>
                  <th className="px-2.5 py-1.5">拨角 (水平角)</th>
                  <th className="px-2.5 py-1.5">水平距离 (m)</th>
                  <th className="px-2.5 py-1.5">高差 ΔH (m)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {polarResult.targets.map((row) => (
                  <tr key={row.pointId}>
                    <td className="px-2.5 py-1.5 font-medium">{row.pointId}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{row.azimuthDms}</td>
                    <td className="px-2.5 py-1.5 font-mono font-semibold tabular-nums">{row.horizontalAngleDms}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{row.horizontalDistanceM.toFixed(4)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {row.heightDiffM !== undefined ? row.heightDiffM.toFixed(4) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {activeTab === 'alignment-3d' && alignMode === 'forward' && alignForwardResults.length > 0 ? (
        <div className="overflow-auto rounded-lg border border-ds-border-muted bg-ds-card">
          <table className="w-full text-left text-[11.5px]">
            <thead className="bg-ds-subtle text-ds-muted">
              <tr>
                <th className="px-2.5 py-1.5">里程</th>
                <th className="px-2.5 py-1.5">线元</th>
                <th className="px-2.5 py-1.5">偏距(m)</th>
                <th className="px-2.5 py-1.5">北坐标 N(m)</th>
                <th className="px-2.5 py-1.5">东坐标 E(m)</th>
                <th className="px-2.5 py-1.5">轨面高程 Z(m)</th>
                <th className="px-2.5 py-1.5">切线方位(°)</th>
                <th className="px-2.5 py-1.5">超高/加宽(mm)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ds-border-muted">
              {alignForwardResults.map((r, i) => (
                <tr key={`${r.stationFormatted}-${i}`}>
                  <td className="px-2.5 py-1.5 font-mono font-medium">{r.stationFormatted}</td>
                  <td className="px-2.5 py-1.5">{r.elementType}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">{r.lateralOffsetM.toFixed(3)}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">{r.n.toFixed(4)}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">{r.e.toFixed(4)}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">
                    {r.railElevationM !== null ? r.railElevationM.toFixed(4) : '—'}
                  </td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">{r.tangentAzimuthDeg.toFixed(5)}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">
                    {r.cantMm.toFixed(1)} / {r.wideningMm.toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {activeTab === 'alignment-3d' && alignMode === 'inverse' && alignInverseResults.length > 0 ? (
        <div className="overflow-auto rounded-lg border border-ds-border-muted bg-ds-card">
          <table className="w-full text-left text-[11.5px]">
            <thead className="bg-ds-subtle text-ds-muted">
              <tr>
                <th className="px-2.5 py-1.5">点号</th>
                <th className="px-2.5 py-1.5">反算里程</th>
                <th className="px-2.5 py-1.5">线元</th>
                <th className="px-2.5 py-1.5">偏距 (左负右正 m)</th>
                <th className="px-2.5 py-1.5">轨面高程 Z(m)</th>
                <th className="px-2.5 py-1.5">牛顿收敛残差 (mm)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ds-border-muted">
              {alignInverseResults.map((r) => (
                <tr key={r.pointId}>
                  <td className="px-2.5 py-1.5 font-medium">{r.pointId}</td>
                  <td className="px-2.5 py-1.5 font-mono font-semibold">{r.stationFormatted}</td>
                  <td className="px-2.5 py-1.5">{r.elementType}</td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">
                    {r.signedOffsetM.toFixed(4)} ({r.side})
                  </td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">
                    {r.railElevationM !== null ? r.railElevationM.toFixed(4) : '—'}
                  </td>
                  <td className="px-2.5 py-1.5 font-mono tabular-nums">{(r.convergenceErrorM * 1000).toFixed(5)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {activeTab === 'shield-attitude' && shieldResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">第 {shieldResult.ringNumber} 环盾构姿态评估结果</span>
            <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(shieldResult.alerts.overall)}`}>
              综合状态：{shieldResult.alerts.overall.toUpperCase()}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">盾头 / 盾尾水平偏差 (mm)</dt>
              <dd className="font-mono font-semibold tabular-nums">
                {shieldResult.headDeviation.horizontalMm} / {shieldResult.tailDeviation.horizontalMm}
              </dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">盾头 / 盾尾竖向偏差 (mm)</dt>
              <dd className="font-mono font-semibold tabular-nums">
                {shieldResult.headDeviation.verticalMm} / {shieldResult.tailDeviation.verticalMm}
              </dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">俯仰坡度 / 偏差 (‰)</dt>
              <dd className="font-mono font-semibold tabular-nums">
                {shieldResult.attitude.gradePermille} ({shieldResult.attitude.gradeDeviationPermille >= 0 ? '+' : ''}
                {shieldResult.attitude.gradeDeviationPermille})
              </dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">滚转角 / 趋势</dt>
              <dd className="font-mono font-semibold tabular-nums">
                {shieldResult.attitude.rollDeg ?? '—'}° · {shieldResult.trend.horizontal}
              </dd>
            </div>
          </dl>
          {shieldResult.trend.warningReasons.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-5 text-[11.5px] text-amber-800 dark:text-amber-200">
              {shieldResult.trend.warningReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'section-overbreak' && sectionResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              断面 {sectionResult.sectionId}：超挖超限 {sectionResult.overbreakExceededCount} 点 · 欠挖超限{' '}
              {sectionResult.underbreakExceededCount} 点 · 侵限 {sectionResult.clearanceEncroachmentCount} 点
            </span>
            <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(sectionResult.overallStatus)}`}>
              {sectionResult.overallStatus === 'fail' ? <ShieldAlert aria-hidden="true" className="h-3 w-3" /> : null}
              <span>{sectionResult.overallStatus === 'pass' ? '合格 PASS' : sectionResult.overallStatus === 'warning' ? '余量预警' : '超限/侵限 FAIL'}</span>
            </span>
          </div>
          <div className="overflow-auto rounded border border-ds-border-muted">
            <table className="w-full text-left text-[11.5px]">
              <thead className="bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">点号</th>
                  <th className="px-2.5 py-1.5">角度(°)</th>
                  <th className="px-2.5 py-1.5">实测/设计半径(m)</th>
                  <th className="px-2.5 py-1.5">超欠挖(mm)</th>
                  <th className="px-2.5 py-1.5">限界余量(mm)</th>
                  <th className="px-2.5 py-1.5">结论</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {sectionResult.details.map((d, i) => (
                  <tr key={`${d.pointId ?? i}`}>
                    <td className="px-2.5 py-1.5 font-medium">{d.pointId ?? `P${i + 1}`}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.angleDeg}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {d.measuredRadiusM.toFixed(3)} / {d.designRadiusM.toFixed(3)}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.deviationMm.toFixed(1)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {d.clearanceMarginMm !== undefined ? d.clearanceMarginMm.toFixed(1) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${badgeClass(
                          d.clearanceStatus === 'encroachment' ||
                            d.overbreakStatus === 'overbreak_exceeded' ||
                            d.overbreakStatus === 'underbreak_exceeded'
                            ? 'fail'
                            : d.clearanceStatus === 'margin_warning'
                              ? 'warning'
                              : 'pass'
                        )}`}
                      >
                        {d.clearanceStatus === 'encroachment'
                          ? '侵限'
                          : d.overbreakStatus === 'overbreak_exceeded'
                            ? '超挖超限'
                            : d.overbreakStatus === 'underbreak_exceeded'
                              ? '欠挖超限'
                              : '合格'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {activeTab === 'geotech-check' && geotechKind === 'inclinometer' && inclinometerResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              测斜最大位移：{inclinometerResult.maxDisplacement.valueMm} mm (@ {inclinometerResult.maxDisplacement.depthM}m) ·
              GB 50497 限值 {inclinometerResult.gb50497Check.applicableLimitMm ?? '—'} mm
            </span>
            <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(inclinometerResult.gb50497Check.status)}`}>
              {inclinometerResult.gb50497Check.status.toUpperCase()}
            </span>
          </div>
        </div>
      ) : null}

      {activeTab === 'geotech-check' && geotechKind === 'axial-force' && axialResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              最大支撑轴力：{axialResult.maxForce.forceKn} kN ({axialResult.maxForce.designRatioPct}% 设计值)
            </span>
            <span
              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(
                axialResult.overallAlertTier === 'normal'
                  ? 'pass'
                  : axialResult.overallAlertTier === 'attention_60' || axialResult.overallAlertTier === 'warning_70'
                    ? 'warning'
                    : 'alarm'
              )}`}
            >
              {axialResult.overallAlertTier}
            </span>
          </div>
        </div>
      ) : null}

      {activeTab === 'geotech-check' && geotechKind === 'water-level' && waterResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              最大降深：{waterResult.maxDrawdownM} m · 最大速率：{waterResult.maxAbsRateMPerDay ?? 0} m/d · 承压突涌风险：
              {waterResult.upliftRisk ? '存在' : '无'}
            </span>
            <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(waterResult.overallStatus)}`}>
              {waterResult.overallStatus.toUpperCase()}
            </span>
          </div>
        </div>
      ) : null}

      {activeTab === 'gauss-reduction' && gaussDirResult && gaussDistResult ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              高斯投影方向改化 (t − T) 与两化改正 ({gaussDirResult.ellipsoidId}, Rm={(gaussDirResult.meanRadiusRm / 1000).toFixed(2)} km)
            </span>
            <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass(gaussDistResult.withinSpec ? 'pass' : 'fail')}`}>
              {gaussDistResult.totalDeformationCmPerKm.toFixed(4)} cm/km ({gaussDistResult.withinSpec ? '≤2.5 合格' : '超限'})
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">方向改化 δ₁₂ (″)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDirResult.delta12ArcSec.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">高阶项修正 (″)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDirResult.higherOrderArcSec.toFixed(5)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">高程归化 ΔS_H (mm)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDistResult.heightReductionMm.toFixed(2)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">高斯改化 ΔS_G (mm)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDistResult.gaussReductionMm.toFixed(2)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">总改正 ΔS (mm)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDistResult.totalReductionMm.toFixed(2)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-subtle p-2">
              <dt className="text-[10.5px] text-ds-muted">变形率 (ppm)</dt>
              <dd className="font-mono font-semibold tabular-nums">{gaussDistResult.totalDeformationPpm.toFixed(3)}</dd>
            </div>
          </dl>
        </div>
      ) : null}
    </section>
  )
}
