import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderTree,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload
} from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import {
  openGeneratedWorkspaceFile,
  revealGeneratedWorkspaceFile,
  saveGeneratedWorkspaceFileAs
} from '../../lib/generated-file-actions'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { surveyRuntimeErrorText } from './survey-diagnostic-text'

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

export type CpiiiTolerancePresetId = 'cpiii-1sec' | 'cpiii-05sec' | 'metro-precision'

export type CpiiiTargetReductionView = {
  targetId: string
  isZeroDirection: boolean
  roundsObserved: number
  meanDirectionRad: number
  meanDirectionCosaDms: string
  meanDirectionDisplayDms: string
  meanHorizontalDistanceM: number
  meanSlopeDistanceM: number
  meanHeightDiffM: number
  meanTwoCArcSec: number
  meanIndexErrorArcSec: number
  directionSpreadArcSec: number
  horizontalDistanceSpreadMm: number
  passed: boolean
}

export type CpiiiStationCheckView = {
  fileName: string
  sha256: string
  stationId: string
  instrumentModel: string | null
  startedAt: string | null
  endedAt: string | null
  observedRounds: number
  observedDirections: number
  zeroTargetId: string
  maxHalfRoundZeroClosureArcSec: number
  maxTwoCSpreadArcSec: number
  maxIndexSpreadArcSec: number
  maxDirectionSpreadArcSec: number
  maxDistanceSpreadMm: number
  passed: boolean
  exceededChecks: string[]
  targets: CpiiiTargetReductionView[]
}

export type SurveyArchiveCategory =
  | '01_原始观测数据'
  | '02_已知点与网形配置'
  | '03_外业测站检核'
  | '04_严密平差报告'
  | '05_控制点成果表'

export type SurveyArchiveFileView = {
  category: SurveyArchiveCategory
  relativePath: string
  fileName: string
  sizeBytes: number
  updatedAt: string
}

export type ControlPackageView = {
  projectId: string
  projectFolderName: string
  activeNetworkId: string
  latestAdjustmentId?: string
  supersededNetworkIds: string[]
  tolerancePreset: CpiiiTolerancePresetId
  datumMode: 'pending' | 'known-points' | 'assumed-minimal'
  coordinateSystem: string
  verticalDatum: string
  knownPoints: Array<{ id: string; x?: number; y?: number; height?: number }>
  assumedPoints: Array<{ id: string; x?: number; y?: number; height?: number }>
  stationFiles: Array<{ fileName: string; sha256: string; sizeBytes: number }>
  stationChecks: CpiiiStationCheckView[]
  candidateControlPointIds: string[]
  localTopologyPoints: Array<{
    id: string
    role: 'known' | 'station' | 'unknown'
    x: number
    y: number
    observedFromStations: number
    isCandidateControl: boolean
  }>
  archiveRootRelativePath?: string
  archiveFiles: SurveyArchiveFileView[]
  updatedAt: string
}

type NetworkObservationView = {
  id: string
  type: string
  from?: string
  to?: string
  station?: string
  target?: string
  value: number
  unit: string
}

type NetworkPointView = {
  id: string
  pointClass?: string
  known?: boolean
  x?: number
  y?: number
  height?: number
}

type NetworkView = {
  id: string
  revision: number
  networkType: string
  coordinateSystem?: string
  verticalDatum?: string
  qualityStatus: string
  knownPoints: NetworkPointView[]
  unknownPoints: NetworkPointView[]
  observations: NetworkObservationView[]
}

type AdjustmentPointView = {
  id: string
  x?: number
  y?: number
  correctionX?: number
  correctionY?: number
  standardError?: number
  xyErrorEllipse?: {
    covarianceXY: [number, number, number, number]
    semiMajor: number
    semiMinor: number
    orientationRad: number | null
  }
}

type AdjustmentObservationView = {
  observationId: string
  residual: number
  unit?: 'm' | 'rad'
  standardizedResidual?: number
  outlier?: boolean
}

type AdjustmentView = {
  run: { id: string; status: string; constraint?: string; revision: number }
  result: {
    id: string
    observationCount: number
    unknownCount: number
    redundancy: number
    degreesOfFreedom: number
    unitWeightStdDev: number
    varianceFactor: number
    parameters: Record<string, number>
    points: AdjustmentPointView[]
    observations: AdjustmentObservationView[]
    precision: { maxPointStdDev: number; passed: boolean }
    validation: string
    algorithmVersion: string
    createdAt: string
  }
}

type KnownRowDraft = {
  rowKey: string
  id: string
  x: string
  y: string
  height: string
}

type GuidedStep = 1 | 2 | 3 | 4 | 5

const ARCHIVE_CATEGORIES: ReadonlyArray<{
  id: SurveyArchiveCategory
  titleZh: string
  descZh: string
}> = [
  { id: '01_原始观测数据', titleZh: '01_原始观测数据', descZh: '全站仪原始多测回测站文件（.suc）与 SHA-256 校验台账' },
  { id: '02_已知点与网形配置', titleZh: '02_已知点与网形配置', descZh: '起算控制点坐标表与科傻 COSA 兼容平面网输入文件（.in2）' },
  { id: '03_外业测站检核', titleZh: '03_外业测站检核', descZh: '各测站半测回归零差、2C 互差、指标差与测回较差检核明细' },
  { id: '04_严密平差报告', titleZh: '04_严密平差报告', descZh: '严密最小二乘平差计算书（.docx / .pdf / .md）与观测值残差表' },
  { id: '05_控制点成果表', titleZh: '05_控制点成果表', descZh: 'CPIII 控制点与自由测站平差坐标及精度评定全表（.xlsx / .csv）' }
]

const TOLERANCE_OPTIONS: ReadonlyArray<{
  id: CpiiiTolerancePresetId
  label: string
  detail: string
}> = [
  {
    id: 'cpiii-1sec',
    label: '轨道控制网 CPIII（1″级全站仪 · TB 10601 / GB 50308）',
    detail: '归零差 ≤ 6.0″ · 2C互差 ≤ 9.0″ · 指标差互差 ≤ 9.0″ · 方向较差 ≤ 6.0″ · 平距较差 ≤ 2.0 mm'
  },
  {
    id: 'cpiii-05sec',
    label: '高速铁路 CPIII（0.5″级全站仪 · TB 10601）',
    detail: '归零差 ≤ 4.0″ · 2C互差 ≤ 6.0″ · 指标差互差 ≤ 6.0″ · 方向较差 ≤ 4.0″ · 平距较差 ≤ 2.0 mm'
  },
  {
    id: 'metro-precision',
    label: '城市轨道交通精密导线 / 施工控制网（GB 50308）',
    detail: '归零差 ≤ 8.0″ · 2C互差 ≤ 13.0″ · 指标差互差 ≤ 12.0″ · 方向较差 ≤ 8.0″ · 平距较差 ≤ 3.0 mm'
  }
]

function formatDmsRad(rad: number): string {
  const totalHundredths = Math.round((((rad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) * RAD_TO_ARCSEC * 100)
  const full = 360 * 3_600 * 100
  const norm = ((totalHundredths % full) + full) % full
  const wholeSec = Math.floor(norm / 100)
  const frac = norm % 100
  const deg = Math.floor(wholeSec / 3_600)
  const rem = wholeSec % 3_600
  const min = Math.floor(rem / 60)
  const sec = rem % 60
  return `${deg}°${String(min).padStart(2, '0')}′${String(sec).padStart(2, '0')}.${String(frac).padStart(2, '0')}″`
}

function hasSolvedAdjustment(adjustment: AdjustmentView | null | undefined): adjustment is AdjustmentView {
  return Boolean(
    adjustment &&
      adjustment.result &&
      adjustment.result.points.length > 0 &&
      (adjustment.run.status === 'completed' || adjustment.run.status === 'needs_attention')
  )
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function runtimeJson<T>(path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: unknown): Promise<T> {
  const res = await rendererRuntimeClient.runtimeRequest(
    path,
    method,
    body === undefined ? undefined : JSON.stringify(body)
  )
  if (!res.ok) {
    throw new Error(res.body || `Request failed (${res.status})`)
  }
  return JSON.parse(res.body) as T
}

function CpiiiNetworkDiagram({
  points,
  edges,
  candidateIds,
  adjustedPoints,
  showEllipses = false
}: {
  points: ReadonlyArray<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }>
  edges: ReadonlyArray<{ from: string; to: string }>
  candidateIds: ReadonlySet<string>
  adjustedPoints?: ReadonlyMap<string, AdjustmentPointView>
  showEllipses?: boolean
}): ReactElement {
  const layout = useMemo(() => {
    if (!points.length) return null
    const width = 880
    const height = 270
    const padX = 48
    const padY = 38

    const meanX = points.reduce((s, p) => s + p.x, 0) / points.length
    const meanY = points.reduce((s, p) => s + p.y, 0) / points.length
    let sxx = 0
    let syy = 0
    let sxy = 0
    for (const p of points) {
      const dx = p.x - meanX
      const dy = p.y - meanY
      sxx += dx * dx
      syy += dy * dy
      sxy += dx * dy
    }
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy)
    const cos = Math.cos(-angle)
    const sin = Math.sin(-angle)

    const rotated = points.map((p) => {
      const dx = p.x - meanX
      const dy = p.y - meanY
      return {
        ...p,
        u: dx * cos - dy * sin,
        v: dx * sin + dy * cos
      }
    })

    const minU = Math.min(...rotated.map((p) => p.u))
    const maxU = Math.max(...rotated.map((p) => p.u))
    const minV = Math.min(...rotated.map((p) => p.v))
    const maxV = Math.max(...rotated.map((p) => p.v))
    const spanU = Math.max(1e-3, maxU - minU)
    const spanV = Math.max(1e-3, maxV - minV)
    const aspectRatio = spanU / spanV
    const transverseExaggerated = aspectRatio > 6

    const scaleU = (width - padX * 2) / spanU
    const scaleV = transverseExaggerated
      ? Math.min(scaleU * Math.min(18, aspectRatio * 0.42), (height - padY * 2) / spanV)
      : Math.min(scaleU, (height - padY * 2) / spanV)

    const usedW = spanU * scaleU
    const usedH = spanV * scaleV
    const offsetX = (width - usedW) / 2
    const offsetY = (height - usedH) / 2

    const mapped = rotated.map((p) => ({
      ...p,
      sx: offsetX + (p.u - minU) * scaleU,
      sy: height - (offsetY + (p.v - minV) * scaleV)
    }))
    const byId = new Map(mapped.map((m) => [m.id, m]))
    return { width, height, mapped, byId, transverseExaggerated, principalAngleRad: angle }
  }, [points])

  // Deduplicate undirected sight edges for crisp rendering
  const uniqueEdges = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ key: string; from: string; to: string }> = []
    for (const e of edges) {
      const k = e.from < e.to ? `${e.from}::${e.to}` : `${e.to}::${e.from}`
      if (!seen.has(k)) {
        seen.add(k)
        list.push({ key: k, from: e.from, to: e.to })
      }
    }
    return list
  }, [edges])

  if (!layout) {
    return (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-ds-border-muted bg-slate-50/50 text-[12px] text-ds-muted dark:bg-white/[0.02]">
        导入测站文件后自动绘制控制网点位与观测视线图
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3 dark:border-white/10 dark:bg-slate-950/60">
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="h-[250px] w-full select-none"
        role="img"
        aria-label="CPIII 轨道控制网点位与视线拓扑图"
      >
        {/* Observation sight rays */}
        <g stroke="#94a3b8" strokeOpacity="0.42" strokeWidth="1.1">
          {uniqueEdges.map((edge) => {
            const a = layout.byId.get(edge.from)
            const b = layout.byId.get(edge.to)
            if (!a || !b) return null
            return <line key={edge.key} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} />
          })}
        </g>

        {/* Station sequential spine */}
        <g stroke="#f59e0b" strokeOpacity="0.45" strokeDasharray="4 3" strokeWidth="1.4">
          {layout.mapped
            .filter((p) => p.role === 'station')
            .map((st, idx, arr) => {
              if (idx === 0) return null
              const prev = arr[idx - 1]!
              return <line key={`spine-${prev.id}-${st.id}`} x1={prev.sx} y1={prev.sy} x2={st.sx} y2={st.sy} />
            })}
        </g>

        {/* Error ellipses in Step 4 */}
        {showEllipses && adjustedPoints ? (
          <g fill="#2563eb" fillOpacity="0.09" stroke="#2563eb" strokeOpacity="0.55" strokeWidth="1">
            {layout.mapped.map((pt) => {
              if (pt.role === 'known') return null
              const adj = adjustedPoints.get(pt.id)
              const ell = adj?.xyErrorEllipse
              if (!ell || ell.semiMajor <= 0) return null
              // Scale 1 mm -> 16 px (clamped between 5px and 26px for legibility)
              const rx = Math.max(5, Math.min(26, ell.semiMajor * 1_000 * 16))
              const ry = Math.max(3.5, Math.min(24, ell.semiMinor * 1_000 * 16))
              const rotDeg = (((ell.orientationRad ?? 0) - layout.principalAngleRad) * RAD_TO_DEG)
              return (
                <ellipse
                  key={`ell-${pt.id}`}
                  cx={pt.sx}
                  cy={pt.sy}
                  rx={rx}
                  ry={ry}
                  transform={`rotate(${-rotDeg.toFixed(1)} ${pt.sx} ${pt.sy})`}
                />
              )
            })}
          </g>
        ) : null}

        {/* Nodes */}
        {layout.mapped.map((pt) => {
          const isKnown = pt.role === 'known'
          const isStation = pt.role === 'station'
          const isCandidate = !isKnown && candidateIds.has(pt.id)
          const labelAbove = pt.sy < layout.height / 2
          return (
            <g key={pt.id} transform={`translate(${pt.sx},${pt.sy})`}>
              {isKnown ? (
                <rect x="-6.5" y="-6.5" width="13" height="13" rx="2" fill="#2563eb" stroke="#ffffff" strokeWidth="1.6" />
              ) : isCandidate ? (
                <rect x="-6" y="-6" width="12" height="12" rx="2" fill="#eff6ff" stroke="#2563eb" strokeDasharray="2 1.5" strokeWidth="1.8" />
              ) : isStation ? (
                <polygon points="0,-6.8 6.2,5.2 -6.2,5.2" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.4" />
              ) : (
                <circle r="4.3" fill="#ffffff" stroke="#0f172a" strokeWidth="1.7" />
              )}
              <text
                y={labelAbove ? -10 : 15}
                textAnchor="middle"
                fontSize={isKnown || isCandidate ? '10' : '8.8'}
                fontWeight={isKnown || isCandidate || isStation ? '600' : '500'}
                fill={isKnown || isCandidate ? '#1d4ed8' : isStation ? '#b45309' : '#334155'}
              >
                {pt.id}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-[11px] text-ds-muted dark:border-white/10">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-blue-600" />
            已知起算控制点
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] border border-dashed border-blue-600 bg-blue-50" />
            疑似端头高级控制点
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rotate-45 bg-amber-500" />
            全站仪自由测站
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-slate-800 bg-white" />
            CPIII 轨道控制点
          </span>
          {showEllipses ? (
            <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
              <span className="inline-block h-2.5 w-4 rounded-full border border-blue-600 bg-blue-500/15" />
              点位中误差椭圆（mm 放大示意）
            </span>
          ) : null}
        </div>
        {layout.transverseExaggerated ? (
          <span className="text-[10.5px] text-ds-faint">已沿线路主轴展布并适度放大横向间距以便检视双排轨旁点对</span>
        ) : null}
      </div>
    </div>
  )
}

export function ControlNetworkGuidedWorkbench({
  workspaceRoot,
  project,
  runtimeReady,
  pkg,
  unmergedStationFileCount,
  unmergedStationNames,
  network,
  adjustment,
  preferredStep,
  onChooseFolder,
  onChooseFiles,
  onRenameProject,
  onReloadAll,
  onSwitchLegacySingleView
}: {
  workspaceRoot: string
  project: { id: string; name: string; revision: number }
  runtimeReady: boolean
  pkg: ControlPackageView | null
  unmergedStationFileCount: number
  unmergedStationNames: string[]
  network: NetworkView | null
  adjustment: AdjustmentView | null
  preferredStep?: GuidedStep
  onChooseFolder: () => void
  onChooseFiles: () => void
  onRenameProject: (nextName: string) => Promise<void>
  onReloadAll: () => Promise<void>
  onSwitchLegacySingleView?: () => void
}): ReactElement {
  const [step, setStep] = useState<GuidedStep>(() => {
    if (preferredStep) return preferredStep
    if (!pkg && unmergedStationFileCount > 0) return 1
    if (hasSolvedAdjustment(adjustment)) return 4
    if (pkg) return 2
    return 1
  })
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null)
  const [projectNameInput, setProjectNameInput] = useState(project.name)
  const [expandedStationId, setExpandedStationId] = useState<string | null>(null)
  const [showAllRawFiles, setShowAllRawFiles] = useState(false)
  const [tolerancePreset, setTolerancePreset] = useState<CpiiiTolerancePresetId>(pkg?.tolerancePreset ?? 'cpiii-1sec')
  const [coordinateSystem, setCoordinateSystem] = useState(
    pkg?.coordinateSystem || '工程独立坐标系（CPIII 轨道控制网）'
  )
  const [verticalDatum, setVerticalDatum] = useState(pkg?.verticalDatum || '1985国家高程基准')
  const [knownRows, setKnownRows] = useState<KnownRowDraft[]>(() => {
    if (pkg?.knownPoints.length) {
      return pkg.knownPoints.map((kp, i) => ({
        rowKey: `kp-${i}-${kp.id}`,
        id: kp.id,
        x: kp.x !== undefined ? String(kp.x) : '',
        y: kp.y !== undefined ? String(kp.y) : '',
        height: kp.height !== undefined ? String(kp.height) : ''
      }))
    }
    if (pkg?.candidateControlPointIds.length) {
      return pkg.candidateControlPointIds.slice(0, 2).map((id, i) => ({
        rowKey: `cand-${i}-${id}`,
        id,
        x: '',
        y: '',
        height: ''
      }))
    }
    return [
      { rowKey: 'init-1', id: '', x: '', y: '', height: '' },
      { rowKey: 'init-2', id: '', x: '', y: '', height: '' }
    ]
  })
  const [resultTab, setResultTab] = useState<'cpiii' | 'stations' | 'residuals'>('cpiii')

  useEffect(() => {
    setProjectNameInput(project.name)
  }, [project.name])

  useEffect(() => {
    if (!pkg) return
    setTolerancePreset(pkg.tolerancePreset)
    setCoordinateSystem(pkg.coordinateSystem)
    setVerticalDatum(pkg.verticalDatum)
    if (pkg.knownPoints.length > 0) {
      setKnownRows(
        pkg.knownPoints.map((kp, i) => ({
          rowKey: `kp-${i}-${kp.id}`,
          id: kp.id,
          x: kp.x !== undefined ? String(kp.x) : '',
          y: kp.y !== undefined ? String(kp.y) : '',
          height: kp.height !== undefined ? String(kp.height) : ''
        }))
      )
    } else if (pkg.candidateControlPointIds.length > 0) {
      setKnownRows((prev) => {
        const hasFilled = prev.some((r) => r.x.trim() || r.y.trim())
        if (hasFilled) return prev
        return pkg.candidateControlPointIds.slice(0, 2).map((id, i) => ({
          rowKey: `cand-${i}-${id}`,
          id,
          x: '',
          y: '',
          height: ''
        }))
      })
    }
  }, [pkg])

  // Sync when top global pill switches between 02 / 03 / 04
  useEffect(() => {
    if (preferredStep) {
      setStep(preferredStep)
    }
  }, [preferredStep])

  // Auto-jump to Step 4 if adjustment solves
  useEffect(() => {
    if (hasSolvedAdjustment(adjustment) && step === 3 && !preferredStep) {
      setStep(4)
    }
  }, [adjustment, preferredStep, step])

  const parsedKnownPoints = useMemo(() => {
    const out: Array<{ id: string; x: number; y: number; height?: number }> = []
    for (const row of knownRows) {
      const id = row.id.trim()
      const x = Number(row.x.trim())
      const y = Number(row.y.trim())
      const h = row.height.trim() ? Number(row.height.trim()) : undefined
      if (id && row.x.trim() !== '' && row.y.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) {
        out.push({ id, x, y, ...(h !== undefined && Number.isFinite(h) ? { height: h } : {}) })
      }
    }
    return out
  }, [knownRows])

  const stationSummary = useMemo(() => {
    const checks = pkg?.stationChecks ?? []
    const passedCount = checks.filter((s) => s.passed).length
    const maxZero = checks.reduce((m, s) => Math.max(m, s.maxHalfRoundZeroClosureArcSec), 0)
    const max2C = checks.reduce((m, s) => Math.max(m, s.maxTwoCSpreadArcSec), 0)
    const maxDir = checks.reduce((m, s) => Math.max(m, s.maxDirectionSpreadArcSec), 0)
    const maxDist = checks.reduce((m, s) => Math.max(m, s.maxDistanceSpreadMm), 0)
    const instruments = [...new Set(checks.map((s) => s.instrumentModel).filter(Boolean))]
    return { total: checks.length, passedCount, maxZero, max2C, maxDir, maxDist, instruments }
  }, [pkg?.stationChecks])

  const diagramPoints = useMemo(() => {
    if (hasSolvedAdjustment(adjustment)) {
      const stationIds = new Set((pkg?.stationChecks ?? []).map((s) => s.stationId))
      const knownIds = new Set((network?.knownPoints ?? []).map((k) => k.id))
      return adjustment.result.points
        .filter((pt) => typeof pt.x === 'number' && typeof pt.y === 'number')
        .map((pt) => ({
          id: pt.id,
          role: (knownIds.has(pt.id) ? 'known' : stationIds.has(pt.id) ? 'station' : 'unknown') as
            | 'known'
            | 'station'
            | 'unknown',
          x: pt.x!,
          y: pt.y!
        }))
    }
    return pkg?.localTopologyPoints ?? []
  }, [adjustment, network?.knownPoints, pkg?.localTopologyPoints, pkg?.stationChecks])

  const diagramEdges = useMemo(() => {
    if (network?.observations.length) {
      return network.observations
        .map((o) => ({ from: o.station ?? o.from ?? '', to: o.target ?? o.to ?? '' }))
        .filter((e) => e.from && e.to)
    }
    const fallback: Array<{ from: string; to: string }> = []
    for (const st of pkg?.stationChecks ?? []) {
      for (const t of st.targets) {
        fallback.push({ from: st.stationId, to: t.targetId })
      }
    }
    return fallback
  }, [network?.observations, pkg?.stationChecks])

  const adjustedPointMap = useMemo(() => {
    if (!adjustment?.result.points) return undefined
    return new Map(adjustment.result.points.map((p) => [p.id, p]))
  }, [adjustment?.result.points])

  const candidateSet = useMemo(() => new Set(pkg?.candidateControlPointIds ?? []), [pkg?.candidateControlPointIds])

  const handleSaveProjectName = useCallback(async () => {
    const trimmed = projectNameInput.trim()
    if (!trimmed || trimmed === project.name || busy) return
    setBusy(true)
    setBanner(null)
    try {
      await onRenameProject(trimmed)
      if (pkg) {
        await runtimeJson(`/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/archive`, 'POST', {
          idempotencyKey: `archive-rename-${project.id}-${Date.now()}`
        })
        await onReloadAll()
      }
      setBanner({ tone: 'success', text: `工程项目名称已更新为「${trimmed}」，并已同步工程归档文件夹名称。` })
    } catch (error) {
      setBanner({ tone: 'error', text: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), 'zh') })
    } finally {
      setBusy(false)
    }
  }, [busy, onReloadAll, onRenameProject, pkg, project.id, project.name, projectNameInput])

  const handleMergeExistingStations = useCallback(async () => {
    if (!runtimeReady || busy) return
    setBusy(true)
    setBanner(null)
    try {
      await runtimeJson(`/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/configure`, 'POST', {
        expectedRevision: 0,
        idempotencyKey: `merge-existing-${project.id}-${Date.now()}`,
        tolerancePreset,
        datumMode: parsedKnownPoints.length >= 2 ? 'known-points' : 'assumed-minimal',
        coordinateSystem,
        verticalDatum,
        ...(parsedKnownPoints.length >= 2 ? { knownPoints: parsedKnownPoints } : {}),
        autoAdjust: false
      })
      await onReloadAll()
      setStep(2)
      setBanner({
        tone: 'success',
        text: `已自动聚合全部 ${unmergedStationFileCount} 个全站仪测站文件并完成多测回外业限差检核！请核查测站指标后继续配置起算点。`
      })
    } catch (error) {
      setBanner({ tone: 'error', text: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), 'zh') })
    } finally {
      setBusy(false)
    }
  }, [busy, coordinateSystem, onReloadAll, parsedKnownPoints, project.id, runtimeReady, tolerancePreset, unmergedStationFileCount, verticalDatum])

  const handleChangeTolerancePreset = useCallback(
    async (nextPreset: CpiiiTolerancePresetId) => {
      setTolerancePreset(nextPreset)
      if (!pkg || !runtimeReady || busy) return
      setBusy(true)
      setBanner(null)
      try {
        await runtimeJson(`/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/configure`, 'POST', {
          expectedRevision: 0,
          idempotencyKey: `preset-${project.id}-${nextPreset}-${Date.now()}`,
          tolerancePreset: nextPreset,
          datumMode: pkg.datumMode === 'known-points' && pkg.knownPoints.length >= 2 ? 'known-points' : 'assumed-minimal',
          coordinateSystem,
          verticalDatum,
          ...(pkg.knownPoints.length ? { knownPoints: pkg.knownPoints } : {}),
          autoAdjust: false
        })
        await onReloadAll()
      } catch (error) {
        setBanner({ tone: 'error', text: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), 'zh') })
      } finally {
        setBusy(false)
      }
    },
    [busy, coordinateSystem, onReloadAll, pkg, project.id, runtimeReady, verticalDatum]
  )

  const handleImportKnownPointsFile = useCallback(async (file: File) => {
    const text = await file.text()
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
    const parsed: KnownRowDraft[] = []
    for (const [idx, raw] of lines.entries()) {
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue
      const cols = trimmed.includes(',')
        ? trimmed.split(',').map((s) => s.trim())
        : trimmed.includes(';')
          ? trimmed.split(';').map((s) => s.trim())
          : trimmed.split(/\s+/).map((s) => s.trim())
      if (cols.length < 3) continue
      if (cols.length >= 4 && (cols[1] === '' || !Number.isFinite(Number(cols[1]))) && Number.isFinite(Number(cols[2])) && Number.isFinite(Number(cols[3]))) {
        // CASS .dat: id, code, East(Y), North(X), H
        parsed.push({ rowKey: `imp-${idx}`, id: cols[0]!, x: cols[3]!, y: cols[2]!, height: cols[4] ?? '' })
      } else if (Number.isFinite(Number(cols[1])) && Number.isFinite(Number(cols[2]))) {
        parsed.push({ rowKey: `imp-${idx}`, id: cols[0]!, x: cols[1]!, y: cols[2]!, height: cols[3] ?? '' })
      }
    }
    if (!parsed.length) {
      setBanner({ tone: 'error', text: `未在文件 ${file.name} 中识别到「点号, X, Y」格式的已知点坐标记录。` })
      return
    }
    setKnownRows(parsed)
    setBanner({ tone: 'success', text: `已从 ${file.name} 读取 ${parsed.length} 个已知控制点坐标，点击下方按钮即可直接严密平差。` })
  }, [])

  const handleRunAdjustmentWithMode = useCallback(
    async (mode: 'known-points' | 'assumed-minimal') => {
      if (!runtimeReady || busy) return
      if (mode === 'known-points' && parsedKnownPoints.length < 2) {
        setBanner({
          tone: 'error',
          text: '平面/CPIII 控制网严密平差至少需要 2 个已知控制点的平面坐标（X, Y）。若暂未取得高级控制点坐标，可先点击右侧「按独立假定基准试算内符合精度」。'
        })
        return
      }
      setBusy(true)
      setBanner(null)
      try {
        const res = await runtimeJson<{
          package: ControlPackageView
          network: NetworkView
          adjustment?: AdjustmentView
        }>(`/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/configure`, 'POST', {
          expectedRevision: 0,
          idempotencyKey: `solve-${mode}-${project.id}-${Date.now()}`,
          tolerancePreset,
          datumMode: mode,
          coordinateSystem: coordinateSystem.trim() || '工程独立坐标系（CPIII 轨道控制网）',
          verticalDatum: verticalDatum.trim() || '1985国家高程基准',
          ...(mode === 'known-points' ? { knownPoints: parsedKnownPoints } : {}),
          autoAdjust: true
        })
        await onReloadAll()
        if (hasSolvedAdjustment(res.adjustment)) {
          setStep(4)
          const hasOutlierWarning = res.adjustment.run.status === 'needs_attention'
          setBanner({
            tone: hasOutlierWarning ? 'info' : 'success',
            text:
              mode === 'assumed-minimal'
                ? `已完成独立假定基准最小约束平差（σ₀ = ${res.adjustment.result.unitWeightStdDev.toFixed(4)}，自由度 ${res.adjustment.result.degreesOfFreedom}），并已同步更新工程分类目录成果！${hasOutlierWarning ? ' 提示：存在标准化残差超过 3σ 的观测，可在残差表中复核。' : ''}`
                : `已按 ${parsedKnownPoints.length} 个已知控制点完成整网严密最小二乘平差，并已生成全套分类成果文件！${hasOutlierWarning ? ' 提示：存在超 3σ 待复核观测。' : ''}`
          })
        } else {
          setBanner({
            tone: 'error',
            text: '控制网存在未连通测段或几何秩亏，请检查已知点点号是否与观测目标点号完全一致（区分大小写）。'
          })
        }
      } catch (error) {
        setBanner({ tone: 'error', text: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), 'zh') })
      } finally {
        setBusy(false)
      }
    },
    [busy, coordinateSystem, onReloadAll, parsedKnownPoints, project.id, runtimeReady, tolerancePreset, verticalDatum]
  )

  const handleExportArchive = useCallback(async () => {
    if (!runtimeReady || busy || !pkg) return
    setBusy(true)
    setBanner(null)
    try {
      await runtimeJson(`/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/archive`, 'POST', {
        ...(adjustment?.run.id ? { adjustmentId: adjustment.run.id } : {}),
        idempotencyKey: `export-archive-${project.id}-${Date.now()}`
      })
      await onReloadAll()
      setBanner({
        tone: 'success',
        text: `已将原始观测、科傻 .in2、外业检核表、Word/PDF 平差报告与 Excel 成果表归档至工程目录「${pkg.archiveRootRelativePath ?? project.name}」。`
      })
    } catch (error) {
      setBanner({ tone: 'error', text: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), 'zh') })
    } finally {
      setBusy(false)
    }
  }, [adjustment?.run.id, busy, onReloadAll, pkg, project.id, project.name, runtimeReady])

  const stepsMeta: ReadonlyArray<{ id: GuidedStep; title: string; subtitle: string; done: boolean }> = [
    {
      id: 1,
      title: '工程目录与原始数据',
      subtitle: pkg ? `${pkg.stationFiles.length} 个测站文件` : unmergedStationFileCount ? `待合并 ${unmergedStationFileCount} 站` : '导入手簿项目',
      done: Boolean(pkg && pkg.stationFiles.length > 0)
    },
    {
      id: 2,
      title: '外业测站限差检核',
      subtitle: pkg ? `${stationSummary.passedCount}/${stationSummary.total} 站合格` : '2C / 归零 / 较差',
      done: Boolean(pkg && stationSummary.total > 0 && stationSummary.passedCount === stationSummary.total)
    },
    {
      id: 3,
      title: '起算基准与已知点',
      subtitle:
        pkg?.datumMode === 'known-points'
          ? `${pkg.knownPoints.length} 个已知点`
          : pkg?.datumMode === 'assumed-minimal'
            ? '独立假定起算'
            : '配置控制点',
      done: Boolean(pkg && (pkg.datumMode === 'known-points' || pkg.datumMode === 'assumed-minimal'))
    },
    {
      id: 4,
      title: '整网严密平差与精度',
      subtitle: hasSolvedAdjustment(adjustment)
        ? `σ₀=${adjustment.result.unitWeightStdDev.toFixed(3)} · r=${adjustment.result.degreesOfFreedom}`
        : '最小二乘解算',
      done: hasSolvedAdjustment(adjustment)
    },
    {
      id: 5,
      title: '平差报告与分类归档',
      subtitle: pkg?.archiveFiles.length ? `已归档 ${pkg.archiveFiles.length} 份文件` : '五级工程目录',
      done: Boolean(pkg && pkg.archiveFiles.some((f) => f.category === '05_控制点成果表'))
    }
  ]

  // Adjustment derived tables for Step 4
  const adjustmentTables = useMemo(() => {
    if (!adjustment?.result) return null
    const stationIds = new Set((pkg?.stationChecks ?? []).map((s) => s.stationId))
    const knownIds = new Set((network?.knownPoints ?? []).map((k) => k.id))
    const obsMap = new Map((network?.observations ?? []).map((o) => [o.id, o]))

    let weakestId = '—'
    let weakestMpMm = 0

    const cpiiiRows: Array<{
      id: string
      role: string
      isKnown: boolean
      x: string
      y: string
      mxMm: string
      myMm: string
      mpMm: string
      majorMm: string
      minorMm: string
      orientDeg: string
    }> = []

    const stationRows: Array<{
      id: string
      x: string
      y: string
      mxMm: string
      myMm: string
      mpMm: string
      orientationDms: string
    }> = []

    for (const pt of adjustment.result.points) {
      const isKnown = knownIds.has(pt.id)
      const isStation = stationIds.has(pt.id)
      const cxy = pt.xyErrorEllipse?.covarianceXY
      const mx = cxy ? Math.sqrt(Math.max(0, cxy[0])) * 1_000 : ((pt.standardError ?? 0) * 1_000) / Math.SQRT2
      const my = cxy ? Math.sqrt(Math.max(0, cxy[3])) * 1_000 : ((pt.standardError ?? 0) * 1_000) / Math.SQRT2
      const mp = (pt.standardError ?? 0) * 1_000
      if (!isKnown && !isStation && mp >= weakestMpMm) {
        weakestMpMm = mp
        weakestId = pt.id
      }
      if (isStation) {
        const orientRad = adjustment.result.parameters[`orientation:${pt.id}`]
        stationRows.push({
          id: pt.id,
          x: pt.x !== undefined ? pt.x.toFixed(5) : '—',
          y: pt.y !== undefined ? pt.y.toFixed(5) : '—',
          mxMm: mx.toFixed(2),
          myMm: my.toFixed(2),
          mpMm: mp.toFixed(2),
          orientationDms: typeof orientRad === 'number' ? formatDmsRad(orientRad) : '—'
        })
      } else {
        const ell = pt.xyErrorEllipse
        cpiiiRows.push({
          id: pt.id,
          role: isKnown ? (pkg?.datumMode === 'assumed-minimal' ? '假定起算点' : '已知控制点') : 'CPIII待定点',
          isKnown,
          x: pt.x !== undefined ? pt.x.toFixed(5) : '—',
          y: pt.y !== undefined ? pt.y.toFixed(5) : '—',
          mxMm: isKnown ? '0.00' : mx.toFixed(2),
          myMm: isKnown ? '0.00' : my.toFixed(2),
          mpMm: isKnown ? '0.00' : mp.toFixed(2),
          majorMm: isKnown || !ell ? '0.00' : (ell.semiMajor * 1_000).toFixed(2),
          minorMm: isKnown || !ell ? '0.00' : (ell.semiMinor * 1_000).toFixed(2),
          orientDeg: isKnown || !ell || ell.orientationRad === null ? '—' : (ell.orientationRad * RAD_TO_DEG).toFixed(1)
        })
      }
    }

    const residualRows = adjustment.result.observations.map((o) => {
      const raw = obsMap.get(o.observationId)
      const isAngular = o.unit === 'rad' || raw?.type === 'direction' || raw?.type === 'angle'
      return {
        id: o.observationId,
        station: raw?.station ?? raw?.from ?? '—',
        target: raw?.target ?? raw?.to ?? '—',
        typeLabel: isAngular ? '水平方向' : '水平距离',
        observedText: raw ? (isAngular ? formatDmsRad(raw.value) : `${raw.value.toFixed(5)} m`) : '—',
        residualText: isAngular ? `${(o.residual * RAD_TO_ARCSEC).toFixed(2)}″` : `${(o.residual * 1_000).toFixed(2)} mm`,
        stdRes: (o.standardizedResidual ?? 0).toFixed(2),
        outlier: Boolean(o.outlier)
      }
    })

    const outlierCount = residualRows.filter((r) => r.outlier).length
    const maxStdRes = residualRows.reduce((m, r) => Math.max(m, Number(r.stdRes)), 0)

    return { cpiiiRows, stationRows, residualRows, weakestId, weakestMpMm, outlierCount, maxStdRes }
  }, [adjustment?.result, network?.knownPoints, network?.observations, pkg?.datumMode, pkg?.stationChecks])

  return (
    <div data-testid="control-network-guided-workbench" className="space-y-4">
      {/* Unmerged Legacy Multi-Station Auto-Healer Banner */}
      {unmergedStationFileCount > 0 ? (
        <div
          data-testid="cpiii-merge-unmerged-banner"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-300/90 bg-amber-50/90 px-5 py-4 shadow-xs dark:border-amber-500/35 dark:bg-amber-500/10"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <h3 className="text-[14px] font-semibold text-amber-950 dark:text-amber-100">
                检测到当前工程包含 {unmergedStationFileCount} 个独立导入的全站仪测站文件（{unmergedStationNames.slice(0, 4).join('、')}
                {unmergedStationNames.length > 4 ? ` 等 ${unmergedStationNames.length} 站` : ''}）
              </h3>
            </div>
            <p className="mt-1 text-[12px] leading-5 text-amber-900/85 dark:text-amber-200/85">
              轨道控制网 CPIII 需将同一测段全部自由设站测站联合组网平差，不能单站孤立解算。点击右侧按钮即可一键合并全部测站、执行多测回外业限差检核并按工程目录分类归档。
            </p>
          </div>
          <button
            type="button"
            disabled={!runtimeReady || busy}
            onClick={() => void handleMergeExistingStations()}
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-xs transition hover:brightness-105 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
            一键合并全部 {unmergedStationFileCount} 个测站组网
          </button>
        </div>
      ) : null}

      {/* Status Notice */}
      {banner ? (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-[12.5px] ${
            banner.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200'
              : banner.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                : 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="shrink-0 text-[11px] opacity-70 hover:opacity-100">
            关闭
          </button>
        </div>
      ) : null}

      {/* 5-Step Guided Pipeline Bar */}
      <nav
        aria-label="控制网平差五步向导"
        className="engineering-studio-card grid grid-cols-1 divide-y divide-slate-200/80 overflow-hidden sm:grid-cols-5 sm:divide-x sm:divide-y-0 dark:divide-white/[0.07]"
      >
        {stepsMeta.map((item) => {
          const active = step === item.id
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`cpiii-step-${item.id}`}
              onClick={() => setStep(item.id)}
              className={`flex items-center gap-2.5 px-3.5 py-3 text-left transition ${
                active
                  ? 'bg-accent/[0.07] dark:bg-accent/[0.14]'
                  : 'hover:bg-slate-50/80 dark:hover:bg-white/[0.025]'
              }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-bold ${
                  active
                    ? 'bg-accent text-white'
                    : item.done
                      ? 'bg-emerald-600 text-white'
                      : 'border border-slate-300 bg-white text-ds-muted dark:border-white/20 dark:bg-white/[0.05]'
                }`}
              >
                {item.done && !active ? '✓' : item.id}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[12px] font-semibold ${active ? 'text-accent' : 'text-ds-ink'}`}>
                  {item.title}
                </span>
                <span className="mt-0.5 block truncate text-[10.5px] text-ds-muted">{item.subtitle}</span>
              </span>
            </button>
          )
        })}
      </nav>

      {/* ==================== STEP 1: 工程目录与原始数据 ==================== */}
      {step === 1 ? (
        <section className="engineering-studio-card space-y-5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/75 pb-4 dark:border-white/[0.07]">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <FolderTree className="h-4 w-4 text-accent" />
                <h3 className="text-[15px] font-semibold text-ds-ink">第一步：识别工程项目名称与归类原始测量数据</h3>
              </div>
              <p className="mt-1 text-[12px] leading-5 text-ds-muted">
                直接选择现场全站仪手簿导出的整个工程文件夹，系统自动提取文件夹名称作为工程项目名，并将原始观测、已知点、检核表、平差报告与坐标成果表分类保存在同一工程目录下。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!runtimeReady || busy}
                onClick={onChooseFolder}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                导入工程文件夹（手簿项目）
              </button>
              <button
                type="button"
                disabled={!runtimeReady || busy}
                onClick={onChooseFiles}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                补传测量/已知点文件
              </button>
            </div>
          </div>

          {/* Inline Project Name Editor */}
          <div className="grid gap-4 rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end dark:border-white/[0.08] dark:bg-white/[0.02]">
            <label className="block text-[12px] font-medium text-ds-ink">
              工程项目名称（对应工作区工程归档总目录名）
              <input
                value={projectNameInput}
                onChange={(e) => setProjectNameInput(e.target.value)}
                placeholder="例如：宁波地铁X号线某区间CPIII轨道控制网"
                className="mt-1.5 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!runtimeReady || busy || !projectNameInput.trim() || projectNameInput.trim() === project.name}
                onClick={() => void handleSaveProjectName()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-[12px] font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-white dark:text-zinc-950"
              >
                <Save className="h-3.5 w-3.5" />
                保存工程名称
              </button>
              {pkg?.archiveFiles[0] ? (
                <button
                  type="button"
                  onClick={() => void revealGeneratedWorkspaceFile({ workspaceRoot, path: pkg.archiveFiles[0]!.relativePath })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  在访达中打开工程目录
                </button>
              ) : null}
            </div>
          </div>

          {/* 5-Folder Engineering Directory Classification View */}
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <h4 className="text-[13px] font-semibold text-ds-ink">
                工程项目标准五级分类目录（{workspaceRoot ? `${project.name}/` : '工程工作区'}）
              </h4>
              {pkg ? (
                <span className="text-[11.5px] text-ds-muted">
                  已归类 {pkg.stationFiles.length} 个原始测站 · 共 {pkg.archiveFiles.length} 份工程文件
                </span>
              ) : null}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 2xl:grid-cols-5">
              {ARCHIVE_CATEGORIES.map((cat) => {
                const filesInCat = (pkg?.archiveFiles ?? []).filter((f) => f.category === cat.id)
                return (
                  <div
                    key={cat.id}
                    className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-ds-card p-3.5 dark:border-white/[0.08]"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-mono text-[12px] font-semibold text-ds-ink">{cat.titleZh}</span>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                            filesInCat.length > 0
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 text-ds-faint dark:bg-white/[0.06]'
                          }`}
                        >
                          {filesInCat.length} 份
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11px] leading-4 text-ds-muted">{cat.descZh}</p>
                    </div>
                    {filesInCat.length > 0 ? (
                      <div className="mt-3 border-t border-slate-100 pt-2 text-[11px] text-accent dark:border-white/[0.06]">
                        {filesInCat.slice(0, 2).map((f) => (
                          <button
                            key={f.relativePath}
                            type="button"
                            onClick={() => previewWorkspaceFile({ workspaceRoot, path: f.relativePath })}
                            className="block max-w-full truncate text-left hover:underline"
                          >
                            {f.fileName}
                          </button>
                        ))}
                        {filesInCat.length > 2 ? (
                          <span className="text-[10.5px] text-ds-faint">等共 {filesInCat.length} 个文件</span>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-3 border-t border-slate-100 pt-2 text-[10.5px] text-ds-faint dark:border-white/[0.06]">
                        随对应处理步骤自动生成
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Step 1 Footer CTA */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/75 pt-4 dark:border-white/[0.07]">
            <div className="text-[12px] text-ds-muted">
              {pkg ? (
                <span>
                  已识别 <strong>{pkg.stationChecks.length}</strong> 个全站仪多测回测站（仪器：
                  {stationSummary.instruments.join(' / ') || '全站仪'}），共连接{' '}
                  <strong>{pkg.localTopologyPoints.filter((p) => p.role !== 'station').length}</strong> 个观测目标点。
                </span>
              ) : unmergedStationFileCount > 0 ? (
                <span>请先点击顶部「一键合并全部 {unmergedStationFileCount} 个测站组网」完成测站归并。</span>
              ) : (
                <span>请导入手簿工程文件夹或测量原始文件开始处理。</span>
              )}
              {onSwitchLegacySingleView ? (
                <button
                  type="button"
                  onClick={onSwitchLegacySingleView}
                  className="ml-3 text-[11.5px] text-ds-faint underline hover:text-ds-ink"
                >
                  切换单文件高级检视
                </button>
              ) : null}
            </div>
            {pkg ? (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105"
              >
                下一步：外业测站多测回限差检核
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* ==================== STEP 2: 外业测站多测回检核 ==================== */}
      {step === 2 ? (
        <section className="engineering-studio-card space-y-5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/75 pb-4 dark:border-white/[0.07]">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                <h3 className="text-[15px] font-semibold text-ds-ink">第二步：全站仪测站多测回外业限差检核</h3>
              </div>
              <p className="mt-1 text-[12px] leading-5 text-ds-muted">
                严格按全圆方向观测法自动核查每站盘左/盘右半测回归零差、同测回 2C 互差、竖盘指标差互差及各测回方向与平距较差，并计算归零方向中数与水平距离中数。
              </p>
            </div>
            <label className="block text-[11.5px] font-medium text-ds-muted">
              执行限差等级标准
              <select
                value={tolerancePreset}
                disabled={busy || !runtimeReady}
                onChange={(e) => void handleChangeTolerancePreset(e.target.value as CpiiiTolerancePresetId)}
                className="mt-1 block h-9 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
              >
                {TOLERANCE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {pkg && pkg.stationChecks.length > 0 ? (
            <>
              {/* KPI Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">外业检核合格率</p>
                  <p className="mt-1 text-[16px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {stationSummary.passedCount} / {stationSummary.total} 站
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">最大半测回归零差</p>
                  <p className="mt-1 text-[16px] font-bold tabular-nums text-ds-ink">{stationSummary.maxZero.toFixed(2)}″</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">最大同测回 2C 互差</p>
                  <p className="mt-1 text-[16px] font-bold tabular-nums text-ds-ink">{stationSummary.max2C.toFixed(2)}″</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">最大各测回方向较差</p>
                  <p className="mt-1 text-[16px] font-bold tabular-nums text-ds-ink">{stationSummary.maxDir.toFixed(2)}″</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">最大各测回平距较差</p>
                  <p className="mt-1 text-[16px] font-bold tabular-nums text-ds-ink">{stationSummary.maxDist.toFixed(2)} mm</p>
                </div>
              </div>

              {/* Instant Flagged Station Callout */}
              {pkg.stationChecks.some((s) => !s.passed) ? (
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300/75 bg-amber-50/90 px-4 py-2.5 text-[12px] text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100">
                  <div>
                    <strong>待复核测站提示：</strong>
                    {pkg.stationChecks
                      .filter((s) => !s.passed)
                      .map((s) => `${s.stationId}（${s.exceededChecks.join('；') || '指标超限'}）`)
                      .join('、')}
                    <span className="ml-1.5 text-[11.5px] opacity-85">已置顶显示，点击行可展开各目标方向与测回较差明细。</span>
                  </div>
                </div>
              ) : null}

              {/* Per-Station Table */}
              <div className="overflow-hidden rounded-xl border border-slate-200/85 dark:border-white/10">
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-semibold text-ds-muted dark:border-white/10 dark:bg-white/[0.04]">
                      <tr>
                        <th className="px-3 py-2.5">测站</th>
                        <th className="px-3 py-2.5">源文件</th>
                        <th className="px-3 py-2.5">测回×方向</th>
                        <th className="px-3 py-2.5">零方向</th>
                        <th className="px-3 py-2.5">归零差(″)</th>
                        <th className="px-3 py-2.5">2C互差(″)</th>
                        <th className="px-3 py-2.5">指标差互差(″)</th>
                        <th className="px-3 py-2.5">方向较差(″)</th>
                        <th className="px-3 py-2.5">平距较差(mm)</th>
                        <th className="px-3 py-2.5">结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                      {[...pkg.stationChecks]
                        .sort((a, b) => Number(a.passed) - Number(b.passed))
                        .map((st) => {
                          const expanded = expandedStationId === st.stationId
                          return (
                            <StationCheckRowGroup
                              key={st.sha256}
                              station={st}
                              expanded={expanded}
                              onToggle={() => setExpandedStationId(expanded ? null : st.stationId)}
                            />
                          )
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-ds-border-muted py-10 text-center text-[12.5px] text-ds-muted">
              尚未导入多测回测站数据，请先返回第一步导入工程文件夹。
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/75 pt-4 dark:border-white/[0.07]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex h-9 items-center rounded-xl border border-ds-border px-3.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
            >
              ← 返回工程目录
            </button>
            <button
              type="button"
              disabled={!pkg}
              onClick={() => setStep(3)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
            >
              下一步：配置坐标基准与已知控制点
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </section>
      ) : null}

      {/* ==================== STEP 3: 起算基准与已知控制点 ==================== */}
      {step === 3 ? (
        <section className="engineering-studio-card space-y-5 p-5">
          <div className="border-b border-slate-200/75 pb-4 dark:border-white/[0.07]">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-accent" />
              <h3 className="text-[15px] font-semibold text-ds-ink">第三步：网形拓扑预览、坐标基准与起算控制点配置</h3>
            </div>
            <p className="mt-1 text-[12px] leading-5 text-ds-muted">
              原始测站数据已留存归档，修改坐标系或录入已知控制点后可直接一键平差，<strong>无需重新选择原文件导入</strong>。若现场暂未拿到高级控制点（CPII）成果表，也可一键按独立假定基准试算整网内符合精度。
            </p>
          </div>

          {/* Live Stitched Network SVG Map */}
          <CpiiiNetworkDiagram points={diagramPoints} edges={diagramEdges} candidateIds={candidateSet} />

          {/* Datum Inputs */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-[12px] font-medium text-ds-ink">
                平面坐标系统
                <input
                  value={coordinateSystem}
                  onChange={(e) => setCoordinateSystem(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12.5px] text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {(['工程独立坐标系（CPIII 轨道控制网）', '轨道交通施工坐标系', 'CGCS2000'] as const).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setCoordinateSystem(chip)}
                    className="rounded-md border border-ds-border-muted bg-slate-50 px-2 py-0.5 text-[11px] text-ds-muted hover:border-accent/40 hover:text-accent dark:bg-white/[0.04]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-[12px] font-medium text-ds-ink">
                高程基准
                <input
                  value={verticalDatum}
                  onChange={(e) => setVerticalDatum(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12.5px] text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {(['1985国家高程基准', '吴淞高程基准', '工程假定高程基准'] as const).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setVerticalDatum(chip)}
                    className="rounded-md border border-ds-border-muted bg-slate-50 px-2 py-0.5 text-[11px] text-ds-muted hover:border-accent/40 hover:text-accent dark:bg-white/[0.04]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Known Control Points Table Editor */}
          <div className="rounded-xl border border-slate-200/85 bg-slate-50/45 p-4 dark:border-white/10 dark:bg-white/[0.02]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[13px] font-semibold text-ds-ink">起算已知控制点坐标表（如两端联测的 CPII 控制点）</h4>
                {pkg?.candidateControlPointIds.length ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ds-muted">
                    <span>系统识别到网形端头疑似高级控制点：</span>
                    {pkg.candidateControlPointIds.map((cid) => (
                      <button
                        key={cid}
                        type="button"
                        onClick={() => {
                          setKnownRows((prev) => {
                            if (prev.some((r) => r.id.trim() === cid)) return prev
                            const emptyIdx = prev.findIndex((r) => !r.id.trim())
                            if (emptyIdx >= 0) {
                              return prev.map((r, i) => (i === emptyIdx ? { ...r, id: cid } : r))
                            }
                            return [...prev, { rowKey: `pick-${cid}-${Date.now()}`, id: cid, x: '', y: '', height: '' }]
                          })
                        }}
                        className="rounded border border-blue-500/35 bg-blue-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
                      >
                        + {cid}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover">
                  <Upload className="h-3.5 w-3.5 text-accent" />
                  导入已知点文件 (.txt/.csv/.dat)
                  <input
                    type="file"
                    accept=".txt,.csv,.tsv,.dat,.xyh,.xyz"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      if (f) void handleImportKnownPointsFile(f)
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setKnownRows((prev) => [
                      ...prev,
                      { rowKey: `row-${Date.now()}-${prev.length}`, id: '', x: '', y: '', height: '' }
                    ])
                  }
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加行
                </button>
              </div>
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full text-left text-[12px]">
                <thead className="text-[11px] font-semibold text-ds-muted">
                  <tr>
                    <th className="pb-2 pr-2">已知点号（须与测站照准点号一致）</th>
                    <th className="pb-2 px-2">X 北坐标 (m)</th>
                    <th className="pb-2 px-2">Y 东坐标 (m)</th>
                    <th className="pb-2 px-2">高程 H (m，选填)</th>
                    <th className="pb-2 pl-2 w-10" />
                  </tr>
                </thead>
                <tbody className="space-y-1.5">
                  {knownRows.map((row, idx) => (
                    <tr key={row.rowKey}>
                      <td className="py-1 pr-2">
                        <input
                          value={row.id}
                          onChange={(e) =>
                            setKnownRows((prev) => prev.map((r, i) => (i === idx ? { ...r, id: e.target.value } : r)))
                          }
                          placeholder="如 xjc04"
                          className="h-8.5 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
                        />
                      </td>
                      <td className="py-1 px-2">
                        <input
                          value={row.x}
                          onChange={(e) =>
                            setKnownRows((prev) => prev.map((r, i) => (i === idx ? { ...r, x: e.target.value } : r)))
                          }
                          placeholder="例如 325100.0000"
                          className="h-8.5 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] tabular-nums text-ds-ink outline-none focus:border-accent"
                        />
                      </td>
                      <td className="py-1 px-2">
                        <input
                          value={row.y}
                          onChange={(e) =>
                            setKnownRows((prev) => prev.map((r, i) => (i === idx ? { ...r, y: e.target.value } : r)))
                          }
                          placeholder="例如 512400.0000"
                          className="h-8.5 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] tabular-nums text-ds-ink outline-none focus:border-accent"
                        />
                      </td>
                      <td className="py-1 px-2">
                        <input
                          value={row.height}
                          onChange={(e) =>
                            setKnownRows((prev) => prev.map((r, i) => (i === idx ? { ...r, height: e.target.value } : r)))
                          }
                          placeholder="选填"
                          className="h-8.5 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] tabular-nums text-ds-ink outline-none focus:border-accent"
                        />
                      </td>
                      <td className="py-1 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => setKnownRows((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-faint hover:bg-ds-hover hover:text-red-600"
                          aria-label="删除已知点行"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Step 3 Action Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/75 pt-4 dark:border-white/[0.07]">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex h-9 items-center rounded-xl border border-ds-border px-3.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
            >
              ← 返回外业测站检核
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-testid="cpiii-run-assumed-trial"
                disabled={!runtimeReady || busy}
                onClick={() => void handleRunAdjustmentWithMode('assumed-minimal')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/[0.06] px-3.5 text-[12px] font-semibold text-accent transition hover:bg-accent/12 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                按独立假定起算试算（内符合精度检核）
              </button>
              <button
                type="button"
                data-testid="cpiii-run-known-adjustment"
                disabled={!runtimeReady || busy}
                onClick={() => void handleRunAdjustmentWithMode('known-points')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                保存已知点并执行严密平差（{parsedKnownPoints.length} 点已填）
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* ==================== STEP 4: 整网严密平差与精度评定 ==================== */}
      {step === 4 ? (
        <section className="engineering-studio-card space-y-5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/75 pb-4 dark:border-white/[0.07]">
            <div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <h3 className="text-[15px] font-semibold text-ds-ink">第四步：整网最小二乘严密平差与精度评定</h3>
                {pkg?.datumMode === 'assumed-minimal' ? (
                  <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                    独立假定起算 · 内符合精度评定
                  </span>
                ) : pkg?.datumMode === 'known-points' ? (
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                    固定已知点约束严密平差
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[12px] leading-5 text-ds-muted">
                联合解算全部未知 CPIII 控制点坐标、全站仪自由测站坐标及每站定向角未知数，输出验后单位权中误差、点位中误差（mm）、误差椭圆与标准化残差。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              调整起算已知点重新平差
            </button>
          </div>

          {hasSolvedAdjustment(adjustment) && adjustmentTables ? (
            <>
              {/* 4 Precision KPI Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">验后单位权中误差 σ₀</p>
                  <p className="mt-1 text-[18px] font-bold tabular-nums text-ds-ink">
                    {adjustment.result.unitWeightStdDev.toFixed(4)}
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-ds-faint">先验权比例因子（1.0 附近表示定权合理）</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">观测数 / 未知参数 / 自由度</p>
                  <p className="mt-1 text-[18px] font-bold tabular-nums text-ds-ink">
                    {adjustment.result.observationCount} / {adjustment.result.unknownCount} /{' '}
                    <span className="text-accent">{adjustment.result.degreesOfFreedom}</span>
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-ds-faint">含 {pkg?.stationChecks.length ?? 0} 个测站定向角参数</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">最弱 CPIII 点位中误差 Mp</p>
                  <p className="mt-1 text-[18px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    ±{adjustmentTables.weakestMpMm.toFixed(2)} mm
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-ds-faint">最弱点号：{adjustmentTables.weakestId}</p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <p className="text-[11px] text-ds-muted">标准化残差粗差检核</p>
                  <p
                    className={`mt-1 text-[18px] font-bold tabular-nums ${
                      adjustmentTables.outlierCount === 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {adjustmentTables.outlierCount === 0 ? '无超限粗差' : `${adjustmentTables.outlierCount} 条超 3σ`}
                  </p>
                  <p className="mt-0.5 text-[10.5px] text-ds-faint">max |v|/σ = {adjustmentTables.maxStdRes.toFixed(2)}</p>
                </div>
              </div>

              {/* Error Ellipse SVG Map */}
              <CpiiiNetworkDiagram
                points={diagramPoints}
                edges={diagramEdges}
                candidateIds={candidateSet}
                adjustedPoints={adjustedPointMap}
                showEllipses
              />

              {/* Sub-tabs for Adjusted Tables */}
              <div className="space-y-3">
                <div className="inline-flex rounded-xl border border-slate-200/85 bg-slate-100/80 p-0.5 dark:border-white/10 dark:bg-white/[0.05]">
                  {(
                    [
                      ['cpiii', `CPIII 控制点坐标与精度表 (${adjustmentTables.cpiiiRows.length})`],
                      ['stations', `自由设站测站与定向角表 (${adjustmentTables.stationRows.length})`],
                      ['residuals', `平差观测值残差明细 (${adjustmentTables.residualRows.length})`]
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setResultTab(id)}
                      className={`rounded-lg px-3.5 py-1.5 text-[12px] font-semibold transition ${
                        resultTab === id
                          ? 'bg-white text-ds-ink shadow-2xs dark:bg-white/[0.15] dark:text-white'
                          : 'text-ds-muted hover:text-ds-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {resultTab === 'cpiii' ? (
                  <div className="overflow-hidden rounded-xl border border-slate-200/85 dark:border-white/10">
                    <div className="max-h-[380px] overflow-auto">
                      <table className="min-w-full text-left text-[12px]">
                        <thead className="sticky top-0 border-b border-slate-200/80 bg-slate-50 text-[11px] font-semibold text-ds-muted dark:border-white/10 dark:bg-slate-900">
                          <tr>
                            <th className="px-3 py-2.5">点号</th>
                            <th className="px-3 py-2.5">类别</th>
                            <th className="px-3 py-2.5">平差北坐标 X (m)</th>
                            <th className="px-3 py-2.5">平差东坐标 Y (m)</th>
                            <th className="px-3 py-2.5">Mx (mm)</th>
                            <th className="px-3 py-2.5">My (mm)</th>
                            <th className="px-3 py-2.5">点位中误差 Mp (mm)</th>
                            <th className="px-3 py-2.5">长半轴 E (mm)</th>
                            <th className="px-3 py-2.5">短半轴 F (mm)</th>
                            <th className="px-3 py-2.5">方位角 (°)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 font-mono tabular-nums dark:divide-white/[0.06]">
                          {adjustmentTables.cpiiiRows.map((r) => (
                            <tr key={r.id} className={r.isKnown ? 'bg-blue-50/40 dark:bg-blue-500/[0.06]' : 'hover:bg-ds-hover'}>
                              <td className="px-3 py-2 font-semibold text-ds-ink">{r.id}</td>
                              <td className="px-3 py-2 font-sans text-[11px] text-ds-muted">{r.role}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.x}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.y}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.mxMm}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.myMm}</td>
                              <td className="px-3 py-2 font-semibold text-emerald-700 dark:text-emerald-300">{r.mpMm}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.majorMm}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.minorMm}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.orientDeg}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {resultTab === 'stations' ? (
                  <div className="overflow-hidden rounded-xl border border-slate-200/85 dark:border-white/10">
                    <div className="max-h-[380px] overflow-auto">
                      <table className="min-w-full text-left text-[12px]">
                        <thead className="sticky top-0 border-b border-slate-200/80 bg-slate-50 text-[11px] font-semibold text-ds-muted dark:border-white/10 dark:bg-slate-900">
                          <tr>
                            <th className="px-3 py-2.5">自由测站号</th>
                            <th className="px-3 py-2.5">设站北坐标 X (m)</th>
                            <th className="px-3 py-2.5">设站东坐标 Y (m)</th>
                            <th className="px-3 py-2.5">Mx (mm)</th>
                            <th className="px-3 py-2.5">My (mm)</th>
                            <th className="px-3 py-2.5">设站点位中误差 Mp (mm)</th>
                            <th className="px-3 py-2.5">零方向定向角平差值</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 font-mono tabular-nums dark:divide-white/[0.06]">
                          {adjustmentTables.stationRows.map((r) => (
                            <tr key={r.id} className="hover:bg-ds-hover">
                              <td className="px-3 py-2 font-semibold text-amber-700 dark:text-amber-300">{r.id}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.x}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.y}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.mxMm}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.myMm}</td>
                              <td className="px-3 py-2 font-semibold text-ds-ink">{r.mpMm}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.orientationDms}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {resultTab === 'residuals' ? (
                  <div className="overflow-hidden rounded-xl border border-slate-200/85 dark:border-white/10">
                    <div className="max-h-[380px] overflow-auto">
                      <table className="min-w-full text-left text-[12px]">
                        <thead className="sticky top-0 border-b border-slate-200/80 bg-slate-50 text-[11px] font-semibold text-ds-muted dark:border-white/10 dark:bg-slate-900">
                          <tr>
                            <th className="px-3 py-2.5">测站 → 照准点</th>
                            <th className="px-3 py-2.5">类型</th>
                            <th className="px-3 py-2.5">测站归算观测值</th>
                            <th className="px-3 py-2.5">平差残差 v</th>
                            <th className="px-3 py-2.5">|v| / σ</th>
                            <th className="px-3 py-2.5">粗差检核</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 font-mono tabular-nums dark:divide-white/[0.06]">
                          {adjustmentTables.residualRows.map((r) => (
                            <tr key={r.id} className={r.outlier ? 'bg-amber-50/70 dark:bg-amber-500/10' : 'hover:bg-ds-hover'}>
                              <td className="px-3 py-2 font-semibold text-ds-ink">
                                {r.station} → {r.target}
                              </td>
                              <td className="px-3 py-2 font-sans text-[11px] text-ds-muted">{r.typeLabel}</td>
                              <td className="px-3 py-2 text-ds-ink">{r.observedText}</td>
                              <td className="px-3 py-2 font-semibold text-ds-ink">{r.residualText}</td>
                              <td className="px-3 py-2 text-ds-muted">{r.stdRes}</td>
                              <td className="px-3 py-2 font-sans text-[11px]">
                                {r.outlier ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                                    <AlertTriangle className="h-3 w-3" /> 超 3σ 待复核
                                  </span>
                                ) : (
                                  <span className="text-emerald-700 dark:text-emerald-400">正常</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-ds-border-muted py-12 text-center">
              <p className="text-[13px] font-medium text-ds-ink">尚未执行控制网严密平差</p>
              <p className="mt-1 text-[12px] text-ds-muted">请先在第三步填写已知控制点或选择独立假定基准试算。</p>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12px] font-semibold text-white"
              >
                前往配置起算基准并平差
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/75 pt-4 dark:border-white/[0.07]">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex h-9 items-center rounded-xl border border-ds-border px-3.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
            >
              ← 返回起算基准配置
            </button>
            <button
              type="button"
              disabled={!pkg}
              onClick={() => setStep(5)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
            >
              下一步：平差报告与工程分类归档
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </section>
      ) : null}

      {/* ==================== STEP 5: 平差报告与工程分类归档 ==================== */}
      {step === 5 ? (
        <section className="engineering-studio-card space-y-5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/75 pb-4 dark:border-white/[0.07]">
            <div>
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-accent" />
                <h3 className="text-[15px] font-semibold text-ds-ink">第五步：平差报告与工程项目分类成果归档</h3>
              </div>
              <p className="mt-1 text-[12px] leading-5 text-ds-muted">
                全部原始观测文件、科傻兼容 `.in2`、外业测站检核表、Word / PDF 严密平差计算书与多工作表 Excel 坐标成果表已统一归档在工程项目文件夹下，可直接预览、打开或另存交付。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!runtimeReady || busy || !pkg}
                onClick={() => void handleExportArchive()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                刷新生成全套分类归档成果
              </button>
              {pkg?.archiveFiles[0] ? (
                <button
                  type="button"
                  onClick={() => void revealGeneratedWorkspaceFile({ workspaceRoot, path: pkg.archiveFiles[0]!.relativePath })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ds-border bg-ds-card px-3.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  在访达中打开工程总目录
                </button>
              ) : null}
            </div>
          </div>

          <div className="space-y-3">
            {ARCHIVE_CATEGORIES.map((cat) => {
              const files = (pkg?.archiveFiles ?? []).filter((f) => f.category === cat.id)
              return (
                <div key={cat.id} className="rounded-xl border border-slate-200/85 bg-ds-card overflow-hidden dark:border-white/10">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 bg-slate-50/75 px-4 py-2.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
                    <div className="flex items-center gap-2">
                      <FolderOpen className="h-3.5 w-3.5 text-accent" />
                      <span className="font-mono text-[12.5px] font-semibold text-ds-ink">{cat.titleZh}</span>
                      <span className="text-[11.5px] text-ds-muted">— {cat.descZh}</span>
                    </div>
                    <span className="text-[11px] font-medium text-ds-muted">{files.length} 个文件</span>
                  </div>
                  {files.length > 0 ? (
                    <div className="divide-y divide-slate-200/60 dark:divide-white/[0.05]">
                      {(cat.id === '01_原始观测数据' && !showAllRawFiles && files.length > 4
                        ? [...files.slice(0, 2), files[files.length - 1]!]
                        : files.slice(0, 48)
                      ).map((f) => (
                        <div key={f.relativePath} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[12px]">
                          <div className="flex min-w-0 items-center gap-2">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-ds-muted" />
                            <span className="truncate font-medium text-ds-ink">{f.fileName}</span>
                            <span className="shrink-0 text-[11px] tabular-nums text-ds-faint">{formatByteSize(f.sizeBytes)}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => previewWorkspaceFile({ workspaceRoot, path: f.relativePath })}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted px-2 text-[11px] text-ds-muted hover:border-accent/40 hover:text-accent"
                            >
                              <Eye className="h-3 w-3" />
                              预览
                            </button>
                            <button
                              type="button"
                              onClick={() => void openGeneratedWorkspaceFile({ workspaceRoot, path: f.relativePath })}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted px-2 text-[11px] text-ds-muted hover:border-ds-border hover:text-ds-ink"
                            >
                              打开
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void saveGeneratedWorkspaceFileAs({
                                  workspaceRoot,
                                  sourcePath: f.relativePath,
                                  suggestedName: f.fileName
                                })
                              }
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted px-2 text-[11px] text-ds-muted hover:border-ds-border hover:text-ds-ink"
                            >
                              <Download className="h-3 w-3" />
                              另存为
                            </button>
                          </div>
                        </div>
                      ))}
                      {cat.id === '01_原始观测数据' && files.length > 4 ? (
                        <div className="bg-slate-50/50 px-4 py-1.5 text-center dark:bg-white/[0.02]">
                          <button
                            type="button"
                            onClick={() => setShowAllRawFiles((v) => !v)}
                            className="text-[11.5px] font-medium text-accent hover:underline"
                          >
                            {showAllRawFiles ? '收起原始观测测站列表' : `展开查看全部 ${files.length} 个原始测站文件`}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="px-4 py-3 text-[11.5px] text-ds-faint">完成前序平差步骤后自动生成该分类成果文件。</p>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      ) : null}
    </div>
  )
}

function StationCheckRowGroup({
  station,
  expanded,
  onToggle
}: {
  station: CpiiiStationCheckView
  expanded: boolean
  onToggle: () => void
}): ReactElement {
  return (
    <>
      <tr onClick={onToggle} className="cursor-pointer transition hover:bg-slate-50/80 dark:hover:bg-white/[0.03]">
        <td className="px-3 py-2.5 font-mono font-semibold text-ds-ink">
          <span className="inline-flex items-center gap-1">
            {expanded ? <ChevronDown className="h-3.5 w-3.5 text-accent" /> : <ChevronRight className="h-3.5 w-3.5 text-ds-faint" />}
            {station.stationId}
          </span>
        </td>
        <td className="px-3 py-2.5 font-mono text-[11.5px] text-ds-muted">{station.fileName}</td>
        <td className="px-3 py-2.5 tabular-nums text-ds-ink">
          {station.observedRounds} 测回 × {station.observedDirections} 方向
        </td>
        <td className="px-3 py-2.5 font-mono text-ds-muted">{station.zeroTargetId}</td>
        <td className="px-3 py-2.5 font-mono tabular-nums text-ds-ink">{station.maxHalfRoundZeroClosureArcSec.toFixed(2)}</td>
        <td className="px-3 py-2.5 font-mono tabular-nums text-ds-ink">{station.maxTwoCSpreadArcSec.toFixed(2)}</td>
        <td className="px-3 py-2.5 font-mono tabular-nums text-ds-ink">{station.maxIndexSpreadArcSec.toFixed(2)}</td>
        <td className="px-3 py-2.5 font-mono tabular-nums text-ds-ink">{station.maxDirectionSpreadArcSec.toFixed(2)}</td>
        <td className="px-3 py-2.5 font-mono tabular-nums text-ds-ink">{station.maxDistanceSpreadMm.toFixed(2)}</td>
        <td className="px-3 py-2.5">
          {station.passed ? (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              合格
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
              超限待核
            </span>
          )}
        </td>
      </tr>
      {expanded ? (
        <tr className="bg-slate-50/75 dark:bg-white/[0.02]">
          <td colSpan={10} className="px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-ds-muted">
              <span>
                测站 <strong>{station.stationId}</strong> 归零后方向值与平距中数明细（观测时间：{station.startedAt ?? '—'} · 仪器：
                {station.instrumentModel ?? '—'}）
              </span>
              {station.exceededChecks.length > 0 ? (
                <span className="font-medium text-amber-700 dark:text-amber-300">{station.exceededChecks.join('；')}</span>
              ) : null}
            </div>
            <table className="min-w-full rounded-lg border border-slate-200/80 bg-ds-card text-left text-[11.5px] dark:border-white/10">
              <thead className="border-b border-slate-200/70 bg-slate-100/70 text-[10.5px] text-ds-muted dark:border-white/10 dark:bg-white/[0.04]">
                <tr>
                  <th className="px-2.5 py-1.5">目标点号</th>
                  <th className="px-2.5 py-1.5">测回数</th>
                  <th className="px-2.5 py-1.5">归零方向中数</th>
                  <th className="px-2.5 py-1.5">平距中数 (m)</th>
                  <th className="px-2.5 py-1.5">斜距中数 (m)</th>
                  <th className="px-2.5 py-1.5">高差中数 (m)</th>
                  <th className="px-2.5 py-1.5">平均 2C (″)</th>
                  <th className="px-2.5 py-1.5">测回方向较差 (″)</th>
                  <th className="px-2.5 py-1.5">测回平距较差 (mm)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 font-mono tabular-nums dark:divide-white/[0.05]">
                {station.targets.map((t) => (
                  <tr key={t.targetId}>
                    <td className="px-2.5 py-1.5 font-semibold text-ds-ink">{t.targetId}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.roundsObserved}</td>
                    <td className="px-2.5 py-1.5 text-ds-ink">{t.meanDirectionDisplayDms}</td>
                    <td className="px-2.5 py-1.5 text-ds-ink">{t.meanHorizontalDistanceM.toFixed(5)}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.meanSlopeDistanceM.toFixed(5)}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.meanHeightDiffM.toFixed(5)}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.meanTwoCArcSec.toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.directionSpreadArcSec.toFixed(2)}</td>
                    <td className="px-2.5 py-1.5 text-ds-muted">{t.horizontalDistanceSpreadMm.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      ) : null}
    </>
  )
}
