import { useMemo, useState, type ChangeEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  FileSpreadsheet,
  Play,
  RefreshCw,
  Upload
} from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'
import {
  applyMultiModelHeight,
  applyNonlinearHelmert7,
  applySimilarity2d,
  fitMultiModelHeight,
  fitNonlinearHelmert7,
  fitSimilarity2dRobust,
  type HeightFittingModelKind,
  type MultiModelHeightControl,
  type MultiModelHeightFitResult,
  type NonlinearHelmert7Control,
  type NonlinearHelmert7FitResult,
  type RotationModel,
  type Similarity2dDiagnosticResult,
  type Similarity2dRobustControl
} from '../../../../../kun/src/engineering/survey-coordinate-transform'
import {
  designEngineeringCoordinateSystem,
  projectEngineeringForward,
  projectEngineeringInverse,
  type EngineeringCoordinateSystemConfig,
  type EngineeringCrsDesignResult,
  type GeodeticEllipsoidId
} from '../../../../../kun/src/engineering/survey-geodesy-projection'

export type CoordinateWorkbenchMode =
  | 'similarity-2d'
  | 'bursa-wolf-7'
  | 'molodensky-badekas-7'
  | 'engineering-crs'
  | 'height-fitting'

export interface SurveyCoordinateWorkbenchProps {
  workspaceRoot?: string
  projectId?: string
  runtimeReady?: boolean
  initialMode?: CoordinateWorkbenchMode
  className?: string
}

interface ConvertedTargetRow {
  id: string
  code: string
  x: number
  y: number
  z?: number
  note?: string
}

const SAMPLE_4PARAM_CONTROLS = [
  'CP01, 1000.000, 2000.000, 1012.502, 2008.498, 0.002',
  'CP02, 1500.000, 2000.000, 1512.505, 2008.749, 0.002',
  'CP03, 1500.000, 2600.000, 1512.204, 2608.752, 0.002',
  'CP04, 1000.000, 2600.000, 1012.201, 2608.501, 0.002',
  'CP05, 1250.000, 2300.000, 1262.353, 2308.625, 0.002'
].join('\n')

const SAMPLE_7PARAM_CONTROLS = [
  'G01, -2846000.000, 4660000.000, 3270000.000, -2845998.120, 4660002.410, 3269997.850, 0.003',
  'G02, -2845200.000, 4660800.000, 3270500.000, -2845198.118, 4660802.414, 3270497.853, 0.003',
  'G03, -2846800.000, 4659400.000, 3271100.000, -2846798.124, 4659402.406, 3271097.848, 0.003',
  'G04, -2845500.000, 4661200.000, 3269200.000, -2845498.116, 4661202.416, 3269197.851, 0.003',
  'G05, -2846300.000, 4660300.000, 3270200.000, -2846298.121, 4660302.412, 3270197.852, 0.003'
].join('\n')

const SAMPLE_HEIGHT_CONTROLS = [
  'BM01, 3320000, 500000, 45.120, 32.850, 0.003',
  'BM02, 3322000, 500000, 46.400, 34.100, 0.003',
  'BM03, 3324000, 500000, 47.800, 35.460, 0.003',
  'BM04, 3320000, 502000, 44.800, 32.510, 0.003',
  'BM05, 3322000, 502000, 46.150, 33.835, 0.003',
  'BM06, 3324000, 502000, 47.550, 35.202, 0.003',
  'BM07, 3321000, 504000, 45.200, 32.880, 0.003',
  'BM08, 3323000, 504000, 46.900, 34.540, 0.003'
].join('\n')

const SAMPLE_CRS_TARGETS = [
  'DK01, 31.230416, 121.473701, 15.200',
  'DK02, 31.245812, 121.498520, 18.450',
  'DK03, 31.261105, 121.524110, 21.100'
].join('\n')

const SAMPLE_TARGETS_4PARAM = [
  'ST01, 1120.500, 2150.250, 12.340',
  'ST02, 1380.125, 2410.800, 13.020'
].join('\n')

const SAMPLE_TARGETS_7PARAM = [
  'T01, -2846100.000, 4660150.000, 3270120.000',
  'T02, -2845700.000, 4660600.000, 3270350.000'
].join('\n')

const SAMPLE_TARGETS_HEIGHT = [
  'H01, 3321500, 501200, 45.900',
  'H02, 3323200, 502800, 47.120'
].join('\n')

function parseLinesToRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith(';'))
    .map((line) => (line.includes(',') || line.includes('，') ? line.split(/[,，]/).map((c) => c.trim()) : line.split(/\s+/)))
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

function formatCassDatLocal(rows: readonly ConvertedTargetRow[]): string {
  return (
    rows
      .map((r) => `${r.id},${r.code},${r.y.toFixed(4)},${r.x.toFixed(4)},${(r.z ?? 0).toFixed(4)}`)
      .join('\r\n') + (rows.length > 0 ? '\r\n' : '')
  )
}

function formatCsvTable(rows: readonly ConvertedTargetRow[], isInverseCrs: boolean): string {
  const header = isInverseCrs
    ? ['PointID', 'Latitude(deg)', 'Longitude(deg)', 'Height(m)', 'Note']
    : ['PointID', 'Code', 'North_X(m)', 'East_Y(m)', 'Height_Z(m)', 'Note']
  const lines = [header.join(',')]
  for (const r of rows) {
    if (isInverseCrs) {
      lines.push([r.id, r.x.toFixed(9), r.y.toFixed(9), (r.z ?? 0).toFixed(4), r.note ?? ''].join(','))
    } else {
      lines.push([r.id, r.code, r.x.toFixed(4), r.y.toFixed(4), (r.z ?? 0).toFixed(4), r.note ?? ''].join(','))
    }
  }
  return `${lines.join('\r\n')}\r\n`
}

function toBase64Utf8(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

export function SurveyCoordinateWorkbench({
  workspaceRoot,
  runtimeReady = false,
  initialMode = 'bursa-wolf-7',
  className = ''
}: SurveyCoordinateWorkbenchProps): ReactElement {
  const { t } = useTranslation('common')
  const [mode, setMode] = useState<CoordinateWorkbenchMode>(initialMode)
  const [controlsDraft, setControlsDraft] = useState<string>(
    initialMode === 'similarity-2d'
      ? SAMPLE_4PARAM_CONTROLS
      : initialMode === 'height-fitting'
        ? SAMPLE_HEIGHT_CONTROLS
        : SAMPLE_7PARAM_CONTROLS
  )
  const [targetsDraft, setTargetsDraft] = useState<string>(
    initialMode === 'similarity-2d'
      ? SAMPLE_TARGETS_4PARAM
      : initialMode === 'height-fitting'
        ? SAMPLE_TARGETS_HEIGHT
        : initialMode === 'engineering-crs'
          ? SAMPLE_CRS_TARGETS
          : SAMPLE_TARGETS_7PARAM
  )

  const [robustEnabled, setRobustEnabled] = useState(true)
  const [k0, setK0] = useState('1.5')
  const [k1, setK1] = useState('3.0')
  const [rotationModel, setRotationModel] = useState<RotationModel>('euler-zyx')
  const [preferredHeightModel, setPreferredHeightModel] = useState<HeightFittingModelKind | 'auto'>('auto')

  // Independent Engineering CRS config
  const [ellipsoid, setEllipsoid] = useState<GeodeticEllipsoidId>('CGCS2000')
  const [centralMeridianDeg, setCentralMeridianDeg] = useState('121.5')
  const [offsetElevationM, setOffsetElevationM] = useState('18.0')
  const [heightAnomalyM, setHeightAnomalyM] = useState('12.2')
  const [falseEastingM, setFalseEastingM] = useState('500000')
  const [crsDirection, setCrsDirection] = useState<'forward' | 'inverse'>('forward')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [statusMsg, setStatusMsg] = useState('')

  const [fit2d, setFit2d] = useState<Similarity2dDiagnosticResult | null>(null)
  const [fit7, setFit7] = useState<NonlinearHelmert7FitResult | null>(null)
  const [fitHeight, setFitHeight] = useState<MultiModelHeightFitResult | null>(null)
  const [crsDesign, setCrsDesign] = useState<EngineeringCrsDesignResult | null>(null)
  const [convertedRows, setConvertedRows] = useState<ConvertedTargetRow[]>([])
  const [exportPreview, setExportPreview] = useState<{ format: 'csv' | 'cass'; content: string } | null>(null)

  const handleModeChange = (nextMode: CoordinateWorkbenchMode): void => {
    setMode(nextMode)
    setError('')
    setStatusMsg('')
    setConvertedRows([])
    setExportPreview(null)
    if (nextMode === 'similarity-2d') {
      setControlsDraft(SAMPLE_4PARAM_CONTROLS)
      setTargetsDraft(SAMPLE_TARGETS_4PARAM)
    } else if (nextMode === 'bursa-wolf-7' || nextMode === 'molodensky-badekas-7') {
      setControlsDraft(SAMPLE_7PARAM_CONTROLS)
      setTargetsDraft(SAMPLE_TARGETS_7PARAM)
    } else if (nextMode === 'height-fitting') {
      setControlsDraft(SAMPLE_HEIGHT_CONTROLS)
      setTargetsDraft(SAMPLE_TARGETS_HEIGHT)
    } else if (nextMode === 'engineering-crs') {
      setTargetsDraft(SAMPLE_CRS_TARGETS)
    }
  }

  const handleFileImport = async (event: ChangeEvent<HTMLInputElement>, target: 'controls' | 'targets'): Promise<void> => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const content = await file.text()
      if (target === 'controls') setControlsDraft(content)
      else setTargetsDraft(content)
      setStatusMsg(t('surveyCoordImportedFile', { defaultValue: `已导入文件：${file.name}` }))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      event.target.value = ''
    }
  }

  const crsConfig = useMemo<EngineeringCoordinateSystemConfig>(
    () => ({
      ellipsoid,
      centralMeridianDeg: Number(centralMeridianDeg) || 120,
      offsetElevationM: Number(offsetElevationM) || 0,
      heightAnomalyM: Number(heightAnomalyM) || 0,
      falseEastingM: Number(falseEastingM) || 500_000,
      falseNorthingM: 0,
      scaleFactor: 1
    }),
    [ellipsoid, centralMeridianDeg, offsetElevationM, heightAnomalyM, falseEastingM]
  )

  const runFit = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setStatusMsg('')
    try {
      const robust = {
        enabled: robustEnabled,
        k0: Number(k0) || 1.5,
        k1: Number(k1) || 3.0
      }

      if (mode === 'similarity-2d') {
        const rows = parseLinesToRows(controlsDraft)
        const controls: Similarity2dRobustControl[] = rows.map((r, idx) => {
          if (r.length < 5) throw new Error(`第 ${idx + 1} 行格式错误，需至少 5 列：点名, X源, Y源, X目标, Y目标 [, sigma]`)
          return {
            id: r[0]!,
            sourceX: Number(r[1]),
            sourceY: Number(r[2]),
            targetX: Number(r[3]),
            targetY: Number(r[4]),
            sigma: r[5] ? Number(r[5]) : 0.002
          }
        })
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: Similarity2dDiagnosticResult }>(
            '/v1/engineering/coordinate-workbench/fit',
            { mode: 'similarity-2d', controls, robust }
          )
          setFit2d(resp.result)
        } else {
          const res = fitSimilarity2dRobust(controls, robust)
          if (!res) throw new Error('四参数解算失败，请检查公共点几何分布。')
          setFit2d(res)
        }
        setStatusMsg(t('surveyCoordFit2dDone', { defaultValue: '四参数平面相似变换解算完成。' }))
      } else if (mode === 'bursa-wolf-7' || mode === 'molodensky-badekas-7') {
        const rows = parseLinesToRows(controlsDraft)
        const controls: NonlinearHelmert7Control[] = rows.map((r, idx) => {
          if (r.length < 7) {
            throw new Error(`第 ${idx + 1} 行格式错误，需至少 7 列：点名, Xs, Ys, Zs, Xt, Yt, Zt [, sigma]`)
          }
          return {
            id: r[0]!,
            sourceX: Number(r[1]),
            sourceY: Number(r[2]),
            sourceZ: Number(r[3]),
            targetX: Number(r[4]),
            targetY: Number(r[5]),
            targetZ: Number(r[6]),
            sigma: r[7] ? Number(r[7]) : 0.003
          }
        })
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: NonlinearHelmert7FitResult }>(
            '/v1/engineering/coordinate-workbench/fit',
            { mode, rotationModel, controls, robust }
          )
          setFit7(resp.result)
        } else {
          const res = fitNonlinearHelmert7(controls, {
            model: mode === 'molodensky-badekas-7' ? 'molodensky-badekas' : 'bursa-wolf',
            rotationModel,
            robust
          })
          if (!res) throw new Error('非线性七参数解算失败，请至少提供 3 个非共线三维公共点。')
          setFit7(res)
        }
        setStatusMsg(
          t('surveyCoordFit7Done', {
            defaultValue: `${mode === 'molodensky-badekas-7' ? 'Molodensky-Badekas' : 'Bursa-Wolf'} 非线性七参数解算完成。`
          })
        )
      } else if (mode === 'height-fitting') {
        const rows = parseLinesToRows(controlsDraft)
        const controls: MultiModelHeightControl[] = rows.map((r, idx) => {
          if (r.length < 5) throw new Error(`第 ${idx + 1} 行格式错误，需至少 5 列：点名, X北, Y东, 源高程(大地高), 目标高程(正常高) [, sigma]`)
          return {
            id: r[0]!,
            x: Number(r[1]),
            y: Number(r[2]),
            sourceHeight: Number(r[3]),
            targetHeight: Number(r[4]),
            sigma: r[5] ? Number(r[5]) : 0.005
          }
        })
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; result: MultiModelHeightFitResult }>(
            '/v1/engineering/coordinate-workbench/height-fit',
            { controls, preferredModel: preferredHeightModel }
          )
          setFitHeight(resp.result)
        } else {
          setFitHeight(fitMultiModelHeight(controls, { preferredModel: preferredHeightModel }))
        }
        setStatusMsg(t('surveyCoordHeightDone', { defaultValue: '多模型高程拟合与 LOOCV 交叉验证完成。' }))
      } else if (mode === 'engineering-crs') {
        const rows = parseLinesToRows(targetsDraft)
        const points = rows.map((r, idx) => {
          if (r.length < 4) throw new Error(`第 ${idx + 1} 行需 4 列：点名, 纬度B(°), 经度L(°), 正常高H(m)`)
          return { id: r[0]!, latitudeDeg: Number(r[1]), longitudeDeg: Number(r[2]), normalHeightM: Number(r[3]) }
        })
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; design: EngineeringCrsDesignResult }>(
            '/v1/engineering/coordinate-workbench/gauss-reduction',
            {
              operation: 'design-crs',
              ellipsoid,
              heightAnomalyM: Number(heightAnomalyM) || 0,
              falseEastingM: Number(falseEastingM) || 500_000,
              points
            }
          )
          setCrsDesign(resp.design)
          setCentralMeridianDeg(resp.design.recommendedCentralMeridianDeg.toFixed(6))
          setOffsetElevationM(resp.design.recommendedOffsetElevationM.toFixed(3))
        } else {
          const design = designEngineeringCoordinateSystem({
            ellipsoid,
            heightAnomalyM: Number(heightAnomalyM) || 0,
            falseEastingM: Number(falseEastingM) || 500_000,
            points
          })
          setCrsDesign(design)
          setCentralMeridianDeg(design.recommendedCentralMeridianDeg.toFixed(6))
          setOffsetElevationM(design.recommendedOffsetElevationM.toFixed(3))
        }
        setStatusMsg(t('surveyCoordCrsOptimized', { defaultValue: '已自动优化任意中央子午线与抵偿高程面参数。' }))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const runBatchConvert = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setStatusMsg('')
    try {
      const rows = parseLinesToRows(targetsDraft)
      if (rows.length === 0) throw new Error('请输入至少一个待转换目标点。')

      if (mode === 'similarity-2d') {
        if (!fit2d) throw new Error('请先点击“解算参数”求取四参数。')
        const pts = rows.map((r, i) => ({
          id: r[0] ?? `T${i + 1}`,
          code: 'PT',
          x: Number(r[1]),
          y: Number(r[2]),
          height: r[3] !== undefined ? Number(r[3]) : 0
        }))
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{
            ok: true
            results: Array<{ id: string; code: string; x: number; y: number; height?: number }>
          }>('/v1/engineering/coordinate-workbench/transform', {
            mode: 'similarity-2d',
            parameters: fit2d.parameters,
            points: pts
          })
          setConvertedRows(resp.results.map((r) => ({ id: r.id, code: r.code, x: r.x, y: r.y, z: r.height })))
        } else {
          setConvertedRows(
            pts.map((p) => {
              const out = applySimilarity2d(p.x, p.y, fit2d.parameters)
              return { id: p.id, code: p.code, x: out.x, y: out.y, z: p.height }
            })
          )
        }
      } else if (mode === 'bursa-wolf-7' || mode === 'molodensky-badekas-7') {
        if (!fit7) throw new Error('请先点击“解算参数”求取非线性七参数。')
        const pts = rows.map((r, i) => ({
          id: r[0] ?? `T${i + 1}`,
          code: 'CP',
          x: Number(r[1]),
          y: Number(r[2]),
          z: Number(r[3] ?? 0)
        }))
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{
            ok: true
            results: Array<{ id: string; code: string; x: number; y: number; z: number }>
          }>('/v1/engineering/coordinate-workbench/transform', {
            mode,
            parameters: fit7.parameters,
            points: pts
          })
          setConvertedRows(resp.results.map((r) => ({ id: r.id, code: r.code, x: r.x, y: r.y, z: r.z })))
        } else {
          setConvertedRows(
            pts.map((p) => {
              const out = applyNonlinearHelmert7(p.x, p.y, p.z, fit7.parameters)
              return { id: p.id, code: p.code, x: out.x, y: out.y, z: out.z }
            })
          )
        }
      } else if (mode === 'height-fitting') {
        if (!fitHeight) throw new Error('请先点击“解算参数”完成多模型高程拟合。')
        const pts = rows.map((r, i) => ({
          id: r[0] ?? `H${i + 1}`,
          x: Number(r[1]),
          y: Number(r[2]),
          sourceHeight: Number(r[3])
        }))
        setConvertedRows(
          pts.map((p) => {
            const out = applyMultiModelHeight(
              p.x,
              p.y,
              p.sourceHeight,
              fitHeight,
              preferredHeightModel !== 'auto' ? preferredHeightModel : undefined
            )
            return {
              id: p.id,
              code: 'BM',
              x: p.x,
              y: p.y,
              z: out.targetHeight,
              note: `ζ=${(out.heightAnomalyM * 1000).toFixed(2)}mm (${out.modelUsed})`
            }
          })
        )
      } else if (mode === 'engineering-crs') {
        if (crsDirection === 'forward') {
          const pts = rows.map((r, i) => ({
            id: r[0] ?? `P${i + 1}`,
            code: 'KZD',
            latitudeDeg: Number(r[1]),
            longitudeDeg: Number(r[2]),
            normalHeightM: r[3] !== undefined ? Number(r[3]) : Number(offsetElevationM) || 0
          }))
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{
              ok: true
              results: Array<{
                id: string
                code: string
                x: number
                y: number
                normalHeightM?: number
                lengthDeformationCmPerKm: number
                withinSpec25CmPerKm: boolean
              }>
            }>('/v1/engineering/coordinate-workbench/transform', {
              mode: 'engineering-crs-forward',
              config: crsConfig,
              points: pts
            })
            setConvertedRows(
              resp.results.map((r) => ({
                id: r.id,
                code: r.code,
                x: r.x,
                y: r.y,
                z: r.normalHeightM ?? 0,
                note: `${r.lengthDeformationCmPerKm.toFixed(3)} cm/km (${r.withinSpec25CmPerKm ? '≤2.5 合格' : '超限'})`
              }))
            )
          } else {
            setConvertedRows(
              pts.map((p) => {
                const fwd = projectEngineeringForward(p, crsConfig)
                return {
                  id: p.id,
                  code: p.code,
                  x: fwd.x,
                  y: fwd.y,
                  z: fwd.normalHeightM ?? 0,
                  note: `${fwd.lengthDeformationCmPerKm.toFixed(3)} cm/km (${fwd.withinSpec25CmPerKm ? '≤2.5 合格' : '超限'})`
                }
              })
            )
          }
        } else {
          const pts = rows.map((r, i) => ({
            id: r[0] ?? `P${i + 1}`,
            x: Number(r[1]),
            y: Number(r[2]),
            normalHeightM: r[3] !== undefined ? Number(r[3]) : 0
          }))
          if (canCallRuntime(runtimeReady)) {
            const resp = await postRuntimeJson<{
              ok: true
              results: Array<{ id: string; latitudeDeg: number; longitudeDeg: number; normalHeightM?: number; meridianConvergenceArcSec: number }>
            }>('/v1/engineering/coordinate-workbench/transform', {
              mode: 'engineering-crs-inverse',
              config: crsConfig,
              points: pts
            })
            setConvertedRows(
              resp.results.map((r) => ({
                id: r.id,
                code: 'BLH',
                x: r.latitudeDeg,
                y: r.longitudeDeg,
                z: r.normalHeightM ?? 0,
                note: `γ=${r.meridianConvergenceArcSec.toFixed(2)}″`
              }))
            )
          } else {
            setConvertedRows(
              pts.map((p) => {
                const inv = projectEngineeringInverse(p, crsConfig)
                return {
                  id: p.id,
                  code: 'BLH',
                  x: inv.latitudeDeg,
                  y: inv.longitudeDeg,
                  z: inv.normalHeightM ?? 0,
                  note: `γ=${inv.meridianConvergenceArcSec.toFixed(2)}″`
                }
              })
            )
          }
        }
      }
      setStatusMsg(t('surveyCoordBatchDone', { defaultValue: `已完成 ${rows.length} 个目标点批量转换。` }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async (format: 'csv' | 'cass'): Promise<void> => {
    if (convertedRows.length === 0) return
    setError('')
    try {
      let content = ''
      let suggestedName = format === 'cass' ? 'coordinate-converted.dat' : 'coordinate-converted.csv'
      let mimeType = format === 'cass' ? 'text/plain;charset=utf-8' : 'text/csv;charset=utf-8'

      if (format === 'cass') {
        if (canCallRuntime(runtimeReady)) {
          const resp = await postRuntimeJson<{ ok: true; fileName: string; content: string }>(
            '/v1/engineering/interop/export-cass-dat',
            {
              fileName: suggestedName,
              points: convertedRows.map((r) => ({ id: r.id, code: r.code, x: r.x, y: r.y, height: r.z ?? 0 }))
            }
          )
          content = resp.content
          suggestedName = resp.fileName
        } else {
          content = formatCassDatLocal(convertedRows)
        }
      } else {
        content = `\uFEFF${formatCsvTable(convertedRows, mode === 'engineering-crs' && crsDirection === 'inverse')}`
      }

      setExportPreview({ format, content })
      if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
        const saved = await saveGeneratedWorkspaceFileAs({
          suggestedName,
          workspaceRoot,
          mimeType,
          dataBase64: toBase64Utf8(content)
        })
        if (saved.ok) {
          setStatusMsg(t('surveyCoordSaved', { defaultValue: `已导出 ${suggestedName}` }))
          return
        }
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content)
        setStatusMsg(t('surveyCoordCopied', { defaultValue: `已复制 ${suggestedName} 内容到剪贴板。` }))
      } else {
        setStatusMsg(t('surveyCoordGenerated', { defaultValue: `已生成 ${suggestedName} 预览内容。` }))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const modeTabs: Array<{ id: CoordinateWorkbenchMode; label: string }> = [
    { id: 'similarity-2d', label: t('surveyCoordMode4p', { defaultValue: '4参数平面相似' }) },
    { id: 'bursa-wolf-7', label: t('surveyCoordModeBw7', { defaultValue: 'Bursa-Wolf 非线性7参数' }) },
    { id: 'molodensky-badekas-7', label: t('surveyCoordModeMb7', { defaultValue: 'Molodensky-Badekas 7参数' }) },
    { id: 'engineering-crs', label: t('surveyCoordModeCrs', { defaultValue: '任意中央子午线+抵偿高程面' }) },
    { id: 'height-fitting', label: t('surveyCoordModeHeight', { defaultValue: '多模型高程拟合 (LOOCV)' }) }
  ]

  return (
    <section
      aria-label={t('surveyCoordTitle', { defaultValue: '坐标转换与高程拟合工作台' })}
      className={`min-w-0 space-y-4 rounded-xl border border-ds-border bg-ds-card p-4 text-[12px] text-ds-ink ${className}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted pb-3">
        <div className="flex items-center gap-2">
          <Compass aria-hidden="true" className="h-4 w-4 text-accent" />
          <div>
            <h3 className="text-[14px] font-semibold text-ds-ink">
              {t('surveyCoordHeading', { defaultValue: '工程坐标转换 · 抵偿投影 · 高程拟合工作台' })}
            </h3>
            <p className="text-[11px] text-ds-muted">
              {t('surveyCoordSubtitle', {
                defaultValue: '支持非线性精确七参数 (LM + IGG-III 抗差)、任意中央子午线+抵偿高程面 (<2.5cm/km) 与多模型 LOOCV 高程拟合'
              })}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
            runtimeReady
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200'
              : 'border-ds-border bg-ds-subtle text-ds-muted'
          }`}
        >
          {runtimeReady ? 'Runtime API Online' : 'Local Engine Ready'}
        </span>
      </header>

      <div role="tablist" aria-label="Coordinate transformation modes" className="flex flex-wrap gap-1.5">
        {modeTabs.map((tab) => {
          const active = mode === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleModeChange(tab.id)}
              className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition ${
                active
                  ? 'border-accent bg-accent text-white'
                  : 'border-ds-border bg-ds-subtle text-ds-ink hover:bg-ds-hover'
              }`}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* Parameter & Control Point Input Card */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {mode !== 'engineering-crs' ? (
          <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="coord-controls-input" className="font-semibold text-ds-ink">
                {mode === 'similarity-2d'
                  ? '公共控制点 (点名, Xs, Ys, Xt, Yt [, sigma])'
                  : mode === 'height-fitting'
                    ? '高程拟合公共点 (点名, X北, Y东, 大地高H_s, 正常高H_t [, sigma])'
                    : '三维公共控制点 (点名, Xs, Ys, Zs, Xt, Yt, Zt [, sigma])'}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-ds-border bg-ds-card px-2 py-1 text-[11px] font-medium text-ds-ink hover:bg-ds-hover">
                <Upload aria-hidden="true" className="h-3 w-3" />
                <span>{t('surveyCoordImportCsv', { defaultValue: '导入 CSV/TXT' })}</span>
                <input
                  type="file"
                  accept=".csv,.txt,.dat"
                  className="sr-only"
                  onChange={(e) => void handleFileImport(e, 'controls')}
                />
              </label>
            </div>
            <textarea
              id="coord-controls-input"
              rows={6}
              value={controlsDraft}
              onChange={(e) => setControlsDraft(e.target.value)}
              className="w-full rounded-md border border-ds-border bg-ds-card p-2 font-mono text-[11px] text-ds-ink focus:border-accent focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {mode !== 'height-fitting' ? (
                <>
                  <label className="inline-flex items-center gap-1.5 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={robustEnabled}
                      onChange={(e) => setRobustEnabled(e.target.checked)}
                    />
                    <span>IGG-III 粗差剔除</span>
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-ds-muted">
                    <span>k0</span>
                    <input
                      type="number"
                      step="0.1"
                      value={k0}
                      onChange={(e) => setK0(e.target.value)}
                      className="w-14 rounded border border-ds-border bg-ds-card px-1.5 py-0.5 font-mono text-ds-ink"
                    />
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-ds-muted">
                    <span>k1</span>
                    <input
                      type="number"
                      step="0.1"
                      value={k1}
                      onChange={(e) => setK1(e.target.value)}
                      className="w-14 rounded border border-ds-border bg-ds-card px-1.5 py-0.5 font-mono text-ds-ink"
                    />
                  </label>
                  {mode !== 'similarity-2d' ? (
                    <label className="inline-flex items-center gap-1 text-[11px] text-ds-muted">
                      <span>旋转模型</span>
                      <select
                        value={rotationModel}
                        onChange={(e) => setRotationModel(e.target.value as RotationModel)}
                        className="rounded border border-ds-border bg-ds-card px-1.5 py-0.5 text-ds-ink"
                      >
                        <option value="euler-zyx">Euler ZYX</option>
                        <option value="rodrigues">Rodrigues</option>
                      </select>
                    </label>
                  ) : null}
                </>
              ) : (
                <label className="inline-flex items-center gap-2 text-[11.5px]">
                  <span className="text-ds-muted">高程拟合模型：</span>
                  <select
                    value={preferredHeightModel}
                    onChange={(e) => setPreferredHeightModel(e.target.value as HeightFittingModelKind | 'auto')}
                    className="rounded border border-ds-border bg-ds-card px-2 py-1 text-ds-ink"
                  >
                    <option value="auto">自动选优 (LOOCV 最小 RMSE)</option>
                    <option value="plane">平面拟合 (3参数)</option>
                    <option value="quadratic">二次曲面 (6参数)</option>
                    <option value="cubic">三次多项式 (10参数)</option>
                    <option value="moving-quadratic">移动二次曲面 (IDW)</option>
                  </select>
                </label>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void runFit()}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-95 disabled:opacity-50"
              >
                <Play aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t('surveyCoordRunFit', { defaultValue: '解算参数与残差诊断' })}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ds-ink">独立工程坐标系配置 (任意中央子午线 + 抵偿高程面)</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runFit()}
                className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"
              >
                <RefreshCw aria-hidden="true" className="h-3 w-3" />
                <span>自动优化 L0 / Hp</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">参考椭球</span>
                <select
                  value={ellipsoid}
                  onChange={(e) => setEllipsoid(e.target.value as GeodeticEllipsoidId)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 text-ds-ink"
                >
                  <option value="CGCS2000">CGCS2000</option>
                  <option value="WGS84">WGS84</option>
                  <option value="Xian80">Xi&apos;an 80</option>
                  <option value="Beijing54">Beijing 54</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">中央子午线 L0 (°)</span>
                <input
                  type="number"
                  step="0.01"
                  value={centralMeridianDeg}
                  onChange={(e) => setCentralMeridianDeg(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-ds-ink"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">抵偿高程面 Hp (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={offsetElevationM}
                  onChange={(e) => setOffsetElevationM(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-ds-ink"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">高程异常 ζ (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={heightAnomalyM}
                  onChange={(e) => setHeightAnomalyM(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-ds-ink"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">东加常数 Y0 (m)</span>
                <input
                  type="number"
                  step="1000"
                  value={falseEastingM}
                  onChange={(e) => setFalseEastingM(e.target.value)}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 font-mono text-ds-ink"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-ds-muted">投影方向</span>
                <select
                  value={crsDirection}
                  onChange={(e) => setCrsDirection(e.target.value as 'forward' | 'inverse')}
                  className="w-full rounded border border-ds-border bg-ds-card px-2 py-1 text-ds-ink"
                >
                  <option value="forward">正算 (B,L,H → X,Y)</option>
                  <option value="inverse">反算 (X,Y → B,L)</option>
                </select>
              </label>
            </div>
            {crsDesign ? (
              <div className="rounded border border-ds-border bg-ds-card p-2 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-3">
                  <span>最大长度变形：<strong className="tabular-nums">{crsDesign.maxAbsDeformationCmPerKm.toFixed(4)} cm/km</strong></span>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                      crsDesign.withinSpec
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                        : 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200'
                    }`}
                  >
                    {crsDesign.withinSpec ? '满足 ≤2.5 cm/km 规范' : '超出 2.5 cm/km 限值'}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* Batch Target Point Input Card */}
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="coord-targets-input" className="font-semibold text-ds-ink">
              {mode === 'engineering-crs'
                ? crsDirection === 'forward'
                  ? '待投影大地坐标 (点名, 纬度B°, 经度L°, 正常高H)'
                  : '待反算工程坐标 (点名, 北坐标X, 东坐标Y [, H])'
                : mode === 'height-fitting'
                  ? '待拟合目标点 (点名, X北, Y东, 源大地高H_s)'
                  : '待批量转换目标点 (点名, X, Y [, Z])'}
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-ds-border bg-ds-card px-2 py-1 text-[11px] font-medium text-ds-ink hover:bg-ds-hover">
              <Upload aria-hidden="true" className="h-3 w-3" />
              <span>导入目标点</span>
              <input
                type="file"
                accept=".csv,.txt,.dat"
                className="sr-only"
                onChange={(e) => void handleFileImport(e, 'targets')}
              />
            </label>
          </div>
          <textarea
            id="coord-targets-input"
            rows={6}
            value={targetsDraft}
            onChange={(e) => setTargetsDraft(e.target.value)}
            className="w-full rounded-md border border-ds-border bg-ds-card p-2 font-mono text-[11px] text-ds-ink focus:border-accent focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={convertedRows.length === 0}
                onClick={() => void handleExport('csv')}
                className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"
              >
                <FileSpreadsheet aria-hidden="true" className="h-3.5 w-3.5" />
                <span>导出 CSV</span>
              </button>
              <button
                type="button"
                disabled={convertedRows.length === 0 || (mode === 'engineering-crs' && crsDirection === 'inverse')}
                onClick={() => void handleExport('cass')}
                className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                <span>导出南方 CASS .dat</span>
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runBatchConvert()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-accent bg-ds-card px-3 py-1.5 text-[12px] font-medium text-accent hover:bg-ds-hover disabled:opacity-50"
            >
              <span>{t('surveyCoordBatchConvert', { defaultValue: '批量转换目标表' })}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Status / Error Bar */}
      {(error || statusMsg) ? (
        <div role="status" aria-live="polite" className="space-y-1">
          {error ? (
            <p className="flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200">
              <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}
          {statusMsg ? (
            <p className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>{statusMsg}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Fitted Parameters & Per-Point Residual Diagnostics */}
      {mode === 'similarity-2d' && fit2d ? (
        <div className="space-y-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <h4 className="font-semibold text-ds-ink">四参数解算成果与公共点残差诊断</h4>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ΔX (m)</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">{fit2d.parameters.tx.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ΔY (m)</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">{fit2d.parameters.ty.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">旋转角 (″)</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">{fit2d.parameters.rotationArcSec.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">尺度差 (ppm)</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">{fit2d.parameters.scalePpm.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">平面 RMSE (mm)</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">{(fit2d.rmse2d * 1000).toFixed(2)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">有效/粗差点</dt>
              <dd className="font-mono text-[12px] font-semibold tabular-nums">
                {fit2d.inlierCount} / {fit2d.outlierCount}
              </dd>
            </div>
          </dl>
          <div className="max-h-56 overflow-auto rounded border border-ds-border-muted bg-ds-card">
            <table className="w-full text-left text-[11.5px]">
              <thead className="sticky top-0 bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">点名</th>
                  <th className="px-2.5 py-1.5">vX (mm)</th>
                  <th className="px-2.5 py-1.5">vY (mm)</th>
                  <th className="px-2.5 py-1.5">vP (mm)</th>
                  <th className="px-2.5 py-1.5">IGG-III 权因子</th>
                  <th className="px-2.5 py-1.5">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {fit2d.pointDiagnostics.map((d) => (
                  <tr key={d.id} className={d.isOutlier ? 'bg-red-50/70 dark:bg-red-950/30' : ''}>
                    <td className="px-2.5 py-1.5 font-medium">{d.id}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualX * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualY * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residual2d * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.weightFactor.toFixed(3)}</td>
                    <td className="px-2.5 py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                          d.isOutlier
                            ? 'bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200'
                            : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                        }`}
                      >
                        {d.isOutlier ? '粗差剔除 (Outlier)' : '正常 (OK)'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {(mode === 'bursa-wolf-7' || mode === 'molodensky-badekas-7') && fit7 ? (
        <div className="space-y-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-ds-ink">
              {fit7.parameters.model === 'molodensky-badekas' ? 'Molodensky-Badekas' : 'Bursa-Wolf'} 非线性七参数与公共点残差诊断
            </h4>
            <span className="text-[11px] text-ds-muted">
              LM 迭代 {fit7.iterations} 次 · DOF={fit7.dof} · {fit7.converged ? '已严格收敛' : '未完全收敛'}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ΔX (m)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.tx.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ΔY (m)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.ty.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ΔZ (m)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.tz.toFixed(4)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ωx (″)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.rxArcSec.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ωy (″)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.ryArcSec.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">ωz (″)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.rzArcSec.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">尺度 (ppm)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{fit7.parameters.scalePpm.toFixed(3)}</dd>
            </div>
            <div className="rounded border border-ds-border-muted bg-ds-card p-2">
              <dt className="text-[10.5px] text-ds-muted">3D RMSE (mm)</dt>
              <dd className="font-mono text-[11.5px] font-semibold tabular-nums">{(fit7.rmse3d * 1000).toFixed(2)}</dd>
            </div>
          </dl>
          <div className="max-h-56 overflow-auto rounded border border-ds-border-muted bg-ds-card">
            <table className="w-full text-left text-[11.5px]">
              <thead className="sticky top-0 bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">点名</th>
                  <th className="px-2.5 py-1.5">vX (mm)</th>
                  <th className="px-2.5 py-1.5">vY (mm)</th>
                  <th className="px-2.5 py-1.5">vZ (mm)</th>
                  <th className="px-2.5 py-1.5">v3D (mm)</th>
                  <th className="px-2.5 py-1.5">权因子</th>
                  <th className="px-2.5 py-1.5">判定</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {fit7.pointDiagnostics.map((d) => (
                  <tr key={d.id} className={d.isOutlier ? 'bg-red-50/70 dark:bg-red-950/30' : ''}>
                    <td className="px-2.5 py-1.5 font-medium">{d.id}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualX * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualY * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualZ * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residual3d * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.weightFactor.toFixed(3)}</td>
                    <td className="px-2.5 py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                          d.isOutlier
                            ? 'bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200'
                            : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                        }`}
                      >
                        {d.isOutlier ? '粗差剔除 (Outlier)' : '正常 (OK)'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {mode === 'height-fitting' && fitHeight ? (
        <div className="space-y-3 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-ds-ink">多模型高程拟合 LOOCV 优选与残差表</h4>
            <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
              LOOCV 最优模型：{fitHeight.models[fitHeight.bestModel].labelZh}
            </span>
          </div>
          <div className="overflow-auto rounded border border-ds-border-muted bg-ds-card">
            <table className="w-full text-left text-[11.5px]">
              <thead className="bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">拟合模型</th>
                  <th className="px-2.5 py-1.5">参数数</th>
                  <th className="px-2.5 py-1.5">内符合 RMSE (mm)</th>
                  <th className="px-2.5 py-1.5">LOOCV RMSE (mm)</th>
                  <th className="px-2.5 py-1.5">R²</th>
                  <th className="px-2.5 py-1.5">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {(Object.values(fitHeight.models)).map((m) => (
                  <tr
                    key={m.model}
                    className={m.model === fitHeight.bestModel ? 'bg-emerald-50/70 dark:bg-emerald-950/30' : ''}
                  >
                    <td className="px-2.5 py-1.5 font-medium">{m.labelZh}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{m.parameterCount}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {m.inSampleRmseM !== null ? (m.inSampleRmseM * 1000).toFixed(2) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {m.loocvRmseM !== null ? (m.loocvRmseM * 1000).toFixed(2) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {m.rSquared !== null ? m.rSquared.toFixed(5) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 text-[11px]">
                      {!m.eligible
                        ? m.ineligibleReason
                        : m.model === fitHeight.bestModel
                          ? '★ 最优推荐'
                          : '可用'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="max-h-48 overflow-auto rounded border border-ds-border-muted bg-ds-card">
            <table className="w-full text-left text-[11.5px]">
              <thead className="sticky top-0 bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">点名</th>
                  <th className="px-2.5 py-1.5">实测高程异常 ζ (m)</th>
                  <th className="px-2.5 py-1.5">拟合 ζ (m)</th>
                  <th className="px-2.5 py-1.5">内符合残差 (mm)</th>
                  <th className="px-2.5 py-1.5">留一残差 (mm)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {fitHeight.models[fitHeight.selectedModel].pointDiagnostics.map((d) => (
                  <tr key={d.id}>
                    <td className="px-2.5 py-1.5 font-medium">{d.id}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.observedDiffM.toFixed(4)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{d.fittedDiffM.toFixed(4)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">{(d.residualM * 1000).toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {d.loocvResidualM !== null ? (d.loocvResidualM * 1000).toFixed(2) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Converted Batch Targets Table */}
      {convertedRows.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <h4 className="font-semibold text-ds-ink">批量转换成果表 ({convertedRows.length} 点)</h4>
          <div className="max-h-56 overflow-auto rounded border border-ds-border-muted bg-ds-card">
            <table className="w-full text-left text-[11.5px]">
              <thead className="sticky top-0 bg-ds-subtle text-ds-muted">
                <tr>
                  <th className="px-2.5 py-1.5">点名</th>
                  <th className="px-2.5 py-1.5">
                    {mode === 'engineering-crs' && crsDirection === 'inverse' ? '纬度 B (°)' : '北坐标 X (m)'}
                  </th>
                  <th className="px-2.5 py-1.5">
                    {mode === 'engineering-crs' && crsDirection === 'inverse' ? '经度 L (°)' : '东坐标 Y (m)'}
                  </th>
                  <th className="px-2.5 py-1.5">高程 H / Z (m)</th>
                  <th className="px-2.5 py-1.5">备注 / 变形</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {convertedRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-2.5 py-1.5 font-medium">{row.id}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {row.x.toFixed(mode === 'engineering-crs' && crsDirection === 'inverse' ? 8 : 4)}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {row.y.toFixed(mode === 'engineering-crs' && crsDirection === 'inverse' ? 8 : 4)}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {row.z !== undefined ? row.z.toFixed(4) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{row.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {exportPreview ? (
            <div className="rounded border border-ds-border bg-ds-card p-2">
              <div className="mb-1 flex items-center justify-between text-[11px] text-ds-muted">
                <span>{exportPreview.format === 'cass' ? '南方 CASS .dat 预览 (点名,编码,Y东,X北,H)' : 'CSV 预览'}</span>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(exportPreview.content)}
                  className="inline-flex items-center gap-1 text-accent hover:underline"
                >
                  <Copy aria-hidden="true" className="h-3 w-3" />
                  <span>复制文本</span>
                </button>
              </div>
              <pre className="max-h-28 overflow-auto font-mono text-[11px] text-ds-ink">{exportPreview.content}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
