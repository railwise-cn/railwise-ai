import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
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
import { prepareEngineeringQuestion } from './engineering-conversation-drafts'
import {
  ARCHIVE_CATEGORIES,
  formatByteSize,
  formatDmsRad,
  GRADE_OPTION_GROUPS,
  HEIGHT_GRADE_OPTIONS,
  LevelingNetworkDiagram,
  PLANE_GRADE_OPTIONS,
  PlaneNetworkDiagram,
  RelativePrecisionProfileChart,
  StandardReportCenterCard,
  type ControlPackageView,
  type CpiiiTolerancePresetId,
  type HeightGradePresetId,
  type PlaneGradePresetId,
  type SurveyArchiveCategory
} from './control-network-workbench-parts'
import { surveyRuntimeErrorText } from './survey-diagnostic-text'

export type { ControlPackageView, CpiiiTolerancePresetId, SurveyArchiveCategory }

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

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

type BenchmarkRowDraft = {
  rowKey: string
  id: string
  height: string
}

type ManualPlaneDraftRow = {
  rowKey: string
  station: string
  target: string
  backsight: string
  type: 'direction' | 'angle' | 'distance' | 'azimuth'
  rawValue: string
}

type ManualHeightDraftRow = {
  rowKey: string
  from: string
  to: string
  deltaHeightM: string
  routeLengthKm: string
  stationCount: string
}

type GuidedStep = 1 | 2 | 3 | 4 | 5

function isDeclaredDatumText(value: string | undefined | null): boolean {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return false
  return !/^(?:待确认|未确认|待声明|未声明|pending|unconfirmed|tbd|unknown|none|-|—)$/i.test(trimmed)
}

function parsePackedCosaDmsInput(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const num = Number(s)
  if (!Number.isFinite(num)) return null
  const sign = num < 0 ? -1 : 1
  const abs = Math.abs(num)
  const deg = Math.floor(abs + 1e-12)
  const remMin = (abs - deg) * 100
  const min = Math.floor(remMin + 1e-9)
  const sec = (remMin - min) * 100
  if (min >= 60 || sec >= 60) return (num * Math.PI) / 180
  return (sign * (deg * 3_600 + min * 60 + sec) * Math.PI) / (180 * 3_600)
}

function radToPackedCosaDmsStr(rad: number): string {
  const pos = ((rad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const totalSec = pos * RAD_TO_ARCSEC
  const deg = Math.floor(totalSec / 3_600)
  const rem = totalSec - deg * 3_600
  const min = Math.floor(rem / 60)
  const sec = Math.max(0, rem - min * 60)
  const wholeSec = Math.floor(sec + 1e-7)
  const frac = Math.round((sec - wholeSec) * 100)
  return `${deg}.${String(min).padStart(2, '0')}${String(wholeSec).padStart(2, '0')}${String(frac).padStart(2, '0')}`
}

function hasSolvedLegacyAdjustment(adjustment: AdjustmentView | null | undefined): adjustment is AdjustmentView {
  return Boolean(
    adjustment &&
      adjustment.result &&
      Array.isArray(adjustment.result.points) &&
      adjustment.result.points.length > 0 &&
      (adjustment.run.status === 'completed' || adjustment.run.status === 'needs_attention')
  )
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
  preferredStepNonce,
  onStepChange,
  onChooseFolder,
  onChooseFiles,
  onRenameProject,
  onConfirmDatum,
  onBusyChange,
  onReloadAll,
  onOpenAi,
  onSwitchLegacySingleView
}: {
  workspaceRoot: string
  project: {
    id: string
    name: string
    revision: number
    taskContext?: Partial<
      Record<
        | 'surveyTier'
        | 'scenarioId'
        | 'industryDomain'
        | 'networkType'
        | 'coordinateSystem'
        | 'verticalDatum'
        | 'measurementGrade'
        | 'standard'
        | 'standardVersion'
        | 'standardClause',
        string
      >
    >
  }
  runtimeReady: boolean
  pkg: ControlPackageView | null
  unmergedStationFileCount: number
  unmergedStationNames: string[]
  network: NetworkView | null
  adjustment: AdjustmentView | null
  preferredStep?: GuidedStep
  preferredStepNonce?: number
  onStepChange?: (step: GuidedStep) => void
  onChooseFolder: () => void
  onChooseFiles: () => void
  onRenameProject: (nextName: string) => Promise<void>
  onConfirmDatum?: (datum: { coordinateSystem?: string; verticalDatum?: string }) => Promise<void>
  onBusyChange?: (busy: boolean) => void
  onReloadAll: () => Promise<void>
  onOpenAi?: () => void
  onSwitchLegacySingleView?: () => void
}): ReactElement {
  const solvedPlane = pkg?.planeSolution ?? null
  const solvedHeight = pkg?.heightSolution ?? null
  const solvedLegacy = hasSolvedLegacyAdjustment(adjustment)
  const anySolved = Boolean(solvedPlane || solvedHeight || solvedLegacy)

  const initialDomain: 'plane' | 'height' =
    pkg?.activeDomain ?? (pkg?.hasPlaneNetwork === false && pkg?.hasHeightNetwork ? 'height' : 'plane')
  const [domain, setDomain] = useState<'plane' | 'height'>(initialDomain)

  useEffect(() => {
    if (pkg?.activeDomain) {
      setDomain(pkg.activeDomain)
    } else if (pkg?.hasPlaneNetwork === false && pkg?.hasHeightNetwork) {
      setDomain('height')
    } else if (pkg?.hasPlaneNetwork && !pkg?.hasHeightNetwork) {
      setDomain('plane')
    }
  }, [pkg?.activeDomain, pkg?.hasPlaneNetwork, pkg?.hasHeightNetwork])

  const defaultStep: GuidedStep = useMemo(() => {
    if (preferredStep) return preferredStep
    if (!pkg) return 1
    if (pkg.stationChecks.some((s) => !s.passed)) return 2
    if (anySolved) return 4
    return 3
  }, [anySolved, pkg, preferredStep])

  const [step, setStep] = useState<GuidedStep>(defaultStep)
  const initializedProjectPkgRef = useRef<string | null>(pkg ? project.id : null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(null)
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState(project.name)
  const [expandedStationId, setExpandedStationId] = useState<string | null>(null)
  const [collapsedLevelingFiles, setCollapsedLevelingFiles] = useState<Record<string, boolean>>({})
  const [datumConfirmedLocal, setDatumConfirmedLocal] = useState(false)

  useEffect(() => {
    setDatumConfirmedLocal(false)
  }, [project.id])

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    return () => {
      onBusyChange?.(false)
    }
  }, [onBusyChange])

  const [planeGrade, setPlaneGrade] = useState<PlaneGradePresetId>(
    pkg?.planeGradePreset ?? pkg?.tolerancePreset ?? 'cpiii-1sec'
  )
  const [heightGrade, setHeightGrade] = useState<HeightGradePresetId>(
    pkg?.heightGradePreset ?? 'leveling-grade-2'
  )
  const [planeDatumMode, setPlaneDatumMode] = useState<'fixed' | 'minimum-constraint' | 'free'>(
    pkg?.planeDatumMode ?? 'fixed'
  )
  const [heightDatumMode, setHeightDatumMode] = useState<'fixed' | 'minimum-constraint' | 'free'>(
    pkg?.heightDatumMode ?? 'fixed'
  )
  const [heightWeightingMode, setHeightWeightingMode] = useState<'route-length-km' | 'station-count' | 'prior-sigma'>(
    pkg?.heightWeightingMode ?? 'route-length-km'
  )
  const [enableHvce, setEnableHvce] = useState<boolean>(pkg?.enableHvce ?? true)
  const [enableRobustIgg3, setEnableRobustIgg3] = useState<boolean>(pkg?.enableRobustIgg3 ?? false)
  const [projEnabled, setProjEnabled] = useState<boolean>(pkg?.projectionReduction?.enabled ?? false)
  const [projEllipsoid, setProjEllipsoid] = useState<'CGCS2000' | 'XIAN80' | 'BEIJING54' | 'WGS84'>(
    pkg?.projectionReduction?.ellipsoid ?? 'CGCS2000'
  )
  const [projSurfaceHM, setProjSurfaceHM] = useState<string>(
    pkg?.projectionReduction?.projectionSurfaceHeightM !== undefined
      ? String(pkg.projectionReduction.projectionSurfaceHeightM)
      : '0'
  )
  const [projLatDeg, setProjLatDeg] = useState<string>(
    pkg?.projectionReduction?.meanLatitudeDeg !== undefined ? String(pkg.projectionReduction.meanLatitudeDeg) : '30.0'
  )

  const [coordinateSystem, setCoordinateSystem] = useState(
    pkg?.coordinateSystem || '工程独立坐标系 / CGCS2000'
  )
  const [verticalDatum, setVerticalDatum] = useState(pkg?.verticalDatum || '1985国家高程基准')
  const [knownRows, setKnownRows] = useState<KnownRowDraft[]>([])
  const [benchmarkRows, setBenchmarkRows] = useState<BenchmarkRowDraft[]>([])

  const [manualOpen, setManualOpen] = useState(false)
  const [manualPlaneRows, setManualPlaneRows] = useState<ManualPlaneDraftRow[]>([
    { rowKey: 'mp-1', station: 'ST1', target: 'BM1', backsight: '', type: 'direction', rawValue: '0.000000' },
    { rowKey: 'mp-2', station: 'ST1', target: 'P1', backsight: '', type: 'direction', rawValue: '85.301500' },
    { rowKey: 'mp-3', station: 'ST1', target: 'P1', backsight: '', type: 'distance', rawValue: '120.5240' }
  ])
  const [manualHeightRows, setManualHeightRows] = useState<ManualHeightDraftRow[]>([
    { rowKey: 'mh-1', from: 'BM1', to: 'JC01', deltaHeightM: '1.25420', routeLengthKm: '0.45', stationCount: '8' },
    { rowKey: 'mh-2', from: 'JC01', to: 'JC02', deltaHeightM: '-0.63180', routeLengthKm: '0.52', stationCount: '9' },
    { rowKey: 'mh-3', from: 'JC02', to: 'BM1', deltaHeightM: '-0.62190', routeLengthKm: '0.48', stationCount: '8' }
  ])

  const [planeResultTab, setPlaneResultTab] = useState<'coords' | 'edges' | 'stations' | 'residuals'>('coords')
  const [heightResultTab, setHeightResultTab] = useState<'elevations' | 'sections' | 'closures'>('elevations')
  const [showThirdSideDetail, setShowThirdSideDetail] = useState(false)

  // HSR Meteorology & Bridge Trig Elevation Transfer Drafts
  const [meteoStationDraft, setMeteoStationDraft] = useState('')
  const [meteoTempDraft, setMeteoTempDraft] = useState('22.5')
  const [meteoPressDraft, setMeteoPressDraft] = useState('1008.5')
  const [trigFromDraft, setTrigFromDraft] = useState('BM01')
  const [trigToDraft, setTrigToDraft] = useState('CPII01')
  const [trigBsDistDraft, setTrigBsDistDraft] = useState('65.4215')
  const [trigBsZenDraft, setTrigBsZenDraft] = useState('92.1530')
  const [trigBsPrismDraft, setTrigBsPrismDraft] = useState('1.350')
  const [trigFsDistDraft, setTrigFsDistDraft] = useState('65.3890')
  const [trigFsZenDraft, setTrigFsZenDraft] = useState('78.4210')
  const [trigFsPrismDraft, setTrigFsPrismDraft] = useState('1.350')

  // HSR Adjacent Section Overlap & Dual Projection Zone Drafts
  const [overlapTextDraft, setOverlapTextDraft] = useState('')
  const [overlapTiePairs, setOverlapTiePairs] = useState<number>(2)
  const [dualZone1Label, setDualZone1Label] = useState('第一投影带')
  const [dualZone2Label, setDualZone2Label] = useState('第二投影带')
  const [dualZone2KnownText, setDualZone2KnownText] = useState('')

  useEffect(() => {
    setNameDraft(project.name)
  }, [project.name])

  useEffect(() => {
    if (preferredStep) setStep(preferredStep)
  }, [preferredStep, preferredStepNonce])

  useEffect(() => {
    if (pkg && initializedProjectPkgRef.current !== project.id) {
      initializedProjectPkgRef.current = project.id
      if (!preferredStep) setStep(defaultStep)
    } else if (!pkg && initializedProjectPkgRef.current === project.id) {
      initializedProjectPkgRef.current = null
    }
  }, [defaultStep, pkg, preferredStep, project.id])

  useEffect(() => {
    onStepChange?.(step)
  }, [onStepChange, step])

  const pkgSyncSnapshotRef = useRef<string | null>(null)
  const pkgSyncedProjectIdRef = useRef<string | null>(null)
  const serializeControlForm = (state: {
    planeGrade: string
    heightGrade: string
    planeDatumMode: string
    heightDatumMode: string
    heightWeightingMode: string
    enableHvce: boolean
    enableRobustIgg3: boolean
    projEnabled: boolean
    projEllipsoid: string
    projSurfaceHM: string
    projLatDeg: string
    coordinateSystem: string
    verticalDatum: string
    knownRows: ReadonlyArray<{ id: string; x: string; y: string; height: string }>
    benchmarkRows: ReadonlyArray<{ id: string; height: string }>
  }): string =>
    JSON.stringify({
      ...state,
      knownRows: state.knownRows.map(({ id, x, y, height }) => ({ id, x, y, height })),
      benchmarkRows: state.benchmarkRows.map(({ id, height }) => ({ id, height }))
    })
  const currentFormSnapshotRef = useRef<string>('')
  currentFormSnapshotRef.current = serializeControlForm({
    planeGrade,
    heightGrade,
    planeDatumMode,
    heightDatumMode,
    heightWeightingMode,
    enableHvce,
    enableRobustIgg3,
    projEnabled,
    projEllipsoid,
    projSurfaceHM,
    projLatDeg,
    coordinateSystem,
    verticalDatum,
    knownRows,
    benchmarkRows
  })

  useEffect(() => {
    if (!pkg) return
    const sameProject = pkgSyncedProjectIdRef.current === project.id
    if (
      sameProject &&
      pkgSyncSnapshotRef.current !== null &&
      currentFormSnapshotRef.current !== pkgSyncSnapshotRef.current
    ) {
      // Preserve unsaved local user form edits during background package refreshes.
      return
    }
    const nextPlaneGrade: PlaneGradePresetId = pkg.planeGradePreset ?? pkg.tolerancePreset
    const nextHeightGrade: HeightGradePresetId = pkg.heightGradePreset ?? heightGrade
    const nextPlaneDatum = pkg.planeDatumMode ?? planeDatumMode
    const nextHeightDatum = pkg.heightDatumMode ?? heightDatumMode
    const nextHeightWeight = pkg.heightWeightingMode ?? heightWeightingMode
    const nextEnableHvce = pkg.enableHvce !== undefined ? pkg.enableHvce : enableHvce
    const nextEnableIgg3 = pkg.enableRobustIgg3 !== undefined ? pkg.enableRobustIgg3 : enableRobustIgg3
    const nextProjEnabled = pkg.projectionReduction ? Boolean(pkg.projectionReduction.enabled) : projEnabled
    const nextProjEllipsoid = pkg.projectionReduction?.ellipsoid ?? projEllipsoid
    const nextProjSurfaceHM =
      pkg.projectionReduction?.projectionSurfaceHeightM !== undefined
        ? String(pkg.projectionReduction.projectionSurfaceHeightM)
        : projSurfaceHM
    const nextProjLatDeg =
      pkg.projectionReduction?.meanLatitudeDeg !== undefined
        ? String(pkg.projectionReduction.meanLatitudeDeg)
        : projLatDeg
    const nextCoordSys = pkg.coordinateSystem || '工程独立坐标系 / CGCS2000'
    const nextVertDatum = pkg.verticalDatum || '1985国家高程基准'

    setPlaneGrade(nextPlaneGrade)
    if (pkg.heightGradePreset) setHeightGrade(nextHeightGrade)
    if (pkg.planeDatumMode) setPlaneDatumMode(nextPlaneDatum)
    if (pkg.heightDatumMode) setHeightDatumMode(nextHeightDatum)
    if (pkg.heightWeightingMode) setHeightWeightingMode(nextHeightWeight)
    if (pkg.enableHvce !== undefined) setEnableHvce(nextEnableHvce)
    if (pkg.enableRobustIgg3 !== undefined) setEnableRobustIgg3(nextEnableIgg3)
    if (pkg.projectionReduction) {
      setProjEnabled(nextProjEnabled)
      if (pkg.projectionReduction.ellipsoid) setProjEllipsoid(nextProjEllipsoid)
      if (pkg.projectionReduction.projectionSurfaceHeightM !== undefined) {
        setProjSurfaceHM(nextProjSurfaceHM)
      }
      if (pkg.projectionReduction.meanLatitudeDeg !== undefined) {
        setProjLatDeg(nextProjLatDeg)
      }
    }
    setCoordinateSystem(nextCoordSys)
    setVerticalDatum(nextVertDatum)

    let nextKnownRows = knownRows
    const pks = pkg.planeKnownPoints && pkg.planeKnownPoints.length > 0 ? pkg.planeKnownPoints : pkg.knownPoints
    if (pks.length > 0) {
      nextKnownRows = pks.map((kp, idx) => ({
        rowKey: `kp-${kp.id}-${idx}`,
        id: kp.id,
        x: kp.x !== undefined ? String(kp.x) : '',
        y: kp.y !== undefined ? String(kp.y) : '',
        height: kp.height !== undefined ? String(kp.height) : ''
      }))
      setKnownRows(nextKnownRows)
    } else if (pkg.candidateControlPointIds.length > 0) {
      nextKnownRows = pkg.candidateControlPointIds.slice(0, 4).map((cid, idx) => ({
        rowKey: `cand-${cid}-${idx}`,
        id: cid,
        x: '',
        y: '',
        height: ''
      }))
      setKnownRows(nextKnownRows)
    }

    let nextBenchmarkRows = benchmarkRows
    if (pkg.heightBenchmarks && pkg.heightBenchmarks.length > 0) {
      nextBenchmarkRows = pkg.heightBenchmarks.map((bm, idx) => ({
        rowKey: `bm-${bm.id}-${idx}`,
        id: bm.id,
        height: String(bm.height)
      }))
      setBenchmarkRows(nextBenchmarkRows)
    }

    if (pkg.planeObservations && pkg.planeObservations.length > 0 && pkg.stationFiles.length === 0) {
      setManualPlaneRows(
        pkg.planeObservations.map((o, idx) => ({
          rowKey: `mpo-${idx}`,
          station: o.station,
          target: o.target,
          backsight: o.backsight ?? '',
          type: o.type,
          rawValue: o.type === 'distance' ? o.value.toFixed(5) : radToPackedCosaDmsStr(o.value)
        }))
      )
    }
    if (pkg.heightObservations && pkg.heightObservations.length > 0 && pkg.stationFiles.length === 0) {
      setManualHeightRows(
        pkg.heightObservations.map((o, idx) => ({
          rowKey: `mho-${idx}`,
          from: o.from,
          to: o.to,
          deltaHeightM: o.deltaHeightM.toFixed(5),
          routeLengthKm: String(o.routeLengthKm ?? 0.2),
          stationCount: String(o.stationCount ?? 4)
        }))
      )
    }

    pkgSyncedProjectIdRef.current = project.id
    pkgSyncSnapshotRef.current = serializeControlForm({
      planeGrade: nextPlaneGrade,
      heightGrade: nextHeightGrade,
      planeDatumMode: nextPlaneDatum,
      heightDatumMode: nextHeightDatum,
      heightWeightingMode: nextHeightWeight,
      enableHvce: nextEnableHvce,
      enableRobustIgg3: nextEnableIgg3,
      projEnabled: nextProjEnabled,
      projEllipsoid: nextProjEllipsoid,
      projSurfaceHM: nextProjSurfaceHM,
      projLatDeg: nextProjLatDeg,
      coordinateSystem: nextCoordSys,
      verticalDatum: nextVertDatum,
      knownRows: nextKnownRows,
      benchmarkRows: nextBenchmarkRows
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pkg, project.id])

  const candidateIdSet = useMemo(() => new Set(pkg?.candidateControlPointIds ?? []), [pkg?.candidateControlPointIds])
  const disabledObsSet = useMemo(() => new Set(pkg?.disabledObservationIds ?? []), [pkg?.disabledObservationIds])
  const relaxedPointSet = useMemo(() => new Set(pkg?.relaxedKnownPointIds ?? []), [pkg?.relaxedKnownPointIds])
  const isHsrScenario = useMemo(() => {
    const grade = pkg?.planeGradePreset ?? planeGrade ?? ''
    return Boolean(pkg?.hsrLayoutAudit || grade.startsWith('cpiii') || grade.startsWith('hsr-'))
  }, [pkg?.hsrLayoutAudit, pkg?.planeGradePreset, planeGrade])

  const diagramEdges = useMemo(() => {
    const edges: Array<{ from: string; to: string }> = []
    if (pkg?.planeObservations && pkg.planeObservations.length > 0) {
      for (const o of pkg.planeObservations) {
        if (!o.disabled) edges.push({ from: o.station, to: o.target })
      }
      return edges
    }
    if (pkg?.stationChecks.length) {
      for (const st of pkg.stationChecks) {
        for (const t of st.targets) edges.push({ from: st.stationId, to: t.targetId })
      }
      return edges
    }
    for (const obs of network?.observations ?? []) {
      const f = obs.station ?? obs.from
      const t = obs.target ?? obs.to
      if (f && t) edges.push({ from: f, to: t })
    }
    return edges
  }, [network?.observations, pkg?.planeObservations, pkg?.stationChecks])

  const diagramPoints = useMemo(() => {
    if (solvedPlane && solvedPlane.points.length > 0) {
      return solvedPlane.points.map((p) => ({
        id: p.id,
        role: p.role,
        x: p.x,
        y: p.y
      }))
    }
    if (pkg?.localTopologyPoints.length) return pkg.localTopologyPoints
    const out: Array<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }> = []
    for (const kp of network?.knownPoints ?? []) {
      if (typeof kp.x === 'number' && typeof kp.y === 'number') out.push({ id: kp.id, role: 'known', x: kp.x, y: kp.y })
    }
    for (const up of network?.unknownPoints ?? []) {
      if (typeof up.x === 'number' && typeof up.y === 'number') {
        out.push({ id: up.id, role: up.pointClass === 'station' ? 'station' : 'unknown', x: up.x, y: up.y })
      }
    }
    return out
  }, [network?.knownPoints, network?.unknownPoints, pkg?.localTopologyPoints, solvedPlane])

  const ellipsesById = useMemo(() => {
    const m = new Map<string, { majorMm: number; minorMm: number; azimuthDeg: number }>()
    if (solvedPlane) {
      for (const pt of solvedPlane.points) {
        if (!pt.isFixed && pt.ellipseMajorMm > 0) {
          m.set(pt.id, {
            majorMm: pt.ellipseMajorMm,
            minorMm: pt.ellipseMinorMm,
            azimuthDeg: pt.ellipseAzimuthDeg
          })
        }
      }
      return m
    }
    if (solvedLegacy) {
      for (const pt of adjustment.result.points) {
        if (pt.xyErrorEllipse) {
          m.set(pt.id, {
            majorMm: pt.xyErrorEllipse.semiMajor * 1_000,
            minorMm: pt.xyErrorEllipse.semiMinor * 1_000,
            azimuthDeg: (pt.xyErrorEllipse.orientationRad ?? 0) * RAD_TO_DEG
          })
        }
      }
    }
    return m
  }, [adjustment, solvedLegacy, solvedPlane])

  const buildValidPlanarKnowns = useCallback(() => {
    return knownRows
      .map((r) => ({
        id: r.id.trim(),
        x: r.x.trim() ? Number(r.x.trim()) : undefined,
        y: r.y.trim() ? Number(r.y.trim()) : undefined,
        height: r.height.trim() ? Number(r.height.trim()) : undefined
      }))
      .filter(
        (r): r is { id: string; x: number; y: number; height: number | undefined } =>
          Boolean(r.id) && typeof r.x === 'number' && Number.isFinite(r.x) && typeof r.y === 'number' && Number.isFinite(r.y)
      )
      .map((r) => ({
        id: r.id,
        x: r.x,
        y: r.y,
        ...(typeof r.height === 'number' && Number.isFinite(r.height) ? { height: r.height } : {})
      }))
  }, [knownRows])

  const buildValidBenchmarks = useCallback(() => {
    return benchmarkRows
      .map((r) => ({ id: r.id.trim(), height: Number(r.height.trim()) }))
      .filter((r) => Boolean(r.id) && Number.isFinite(r.height))
  }, [benchmarkRows])

  const runConfigureRequest = useCallback(
    async (
      overrides: Record<string, unknown>,
      successMsg: string,
      targetStep?: GuidedStep
    ): Promise<{ package?: ControlPackageView } | null> => {
      if (!runtimeReady || busy) return null
      setBusy(true)
      setFeedback(null)
      try {
        const tolerancePreset: CpiiiTolerancePresetId =
          planeGrade === 'cpiii-05sec' ? 'cpiii-05sec' : planeGrade === 'metro-precision' ? 'metro-precision' : 'cpiii-1sec'
        const response = await runtimeJson<{ package?: ControlPackageView }>(
          `/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/configure`,
          'POST',
          {
            expectedRevision: project.revision,
            idempotencyKey: `pkg-cfg-${project.id}-${Date.now()}`,
            tolerancePreset,
            planeGradePreset: planeGrade,
            heightGradePreset: heightGrade,
            activeDomain: domain,
            planeDatumMode,
            heightDatumMode,
            heightWeightingMode,
            enableHvce,
            enableRobustIgg3,
            projectionReduction: {
              enabled: projEnabled,
              ellipsoid: projEllipsoid,
              projectionSurfaceHeightM: Number(projSurfaceHM) || 0,
              meanLatitudeDeg: Number(projLatDeg) || 30
            },
            coordinateSystem: coordinateSystem.trim() || '工程独立坐标系 / CGCS2000',
            verticalDatum: verticalDatum.trim() || '1985国家高程基准',
            ...overrides
          }
        )
        // Allow post-save server reload to refresh form fields with committed values.
        pkgSyncSnapshotRef.current = null
        await onReloadAll()
        if (targetStep) setStep(targetStep)
        setFeedback({ tone: 'success', message: successMsg })
        return response
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setFeedback({ tone: 'error', message: surveyRuntimeErrorText(msg, 'zh-CN') })
        return null
      } finally {
        setBusy(false)
      }
    },
    [
      busy,
      coordinateSystem,
      domain,
      enableHvce,
      enableRobustIgg3,
      heightDatumMode,
      heightGrade,
      heightWeightingMode,
      onReloadAll,
      planeDatumMode,
      planeGrade,
      projEllipsoid,
      projEnabled,
      projLatDeg,
      projSurfaceHM,
      project.id,
      project.revision,
      runtimeReady,
      verticalDatum
    ]
  )

  const mergeUnmergedStations = async (): Promise<void> => {
    await runConfigureRequest(
      { datumMode: 'known-points', autoAdjust: false },
      `已成功合并全部 ${unmergedStationFileCount} 个测量观测文件并完成网形预检。`,
      2
    )
  }

  const handleSaveManualFieldbook = async (): Promise<void> => {
    if (domain === 'plane') {
      const parsedObs = manualPlaneRows
        .map((r, idx) => {
          const val = r.type === 'distance' ? Number(r.rawValue.trim()) : parsePackedCosaDmsInput(r.rawValue)
          if (!r.station.trim() || !r.target.trim() || val === null || !Number.isFinite(val)) return null
          return {
            id: `manual-plane-${idx + 1}`,
            type: r.type,
            station: r.station.trim(),
            target: r.target.trim(),
            ...(r.type === 'angle' && r.backsight.trim() ? { backsight: r.backsight.trim() } : {}),
            value: val
          }
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
      if (parsedObs.length < 2) {
        setFeedback({ tone: 'error', message: '请至少录入 2 条有效的平面方向/角度或距离观测记录。' })
        return
      }
      const pks = buildValidPlanarKnowns()
      await runConfigureRequest(
        {
          activeDomain: 'plane',
          datumMode: pks.length >= 2 ? 'known-points' : 'assumed-minimal',
          knownPoints: pks,
          manualPlaneObservations: parsedObs,
          autoAdjust: true
        },
        `已保存 ${parsedObs.length} 条平面手簿观测并完成严密平差解算。`,
        4
      )
    } else {
      const parsedH = manualHeightRows
        .map((r, idx) => {
          const dh = Number(r.deltaHeightM.trim())
          const len = Number(r.routeLengthKm.trim())
          const st = Number(r.stationCount.trim())
          if (!r.from.trim() || !r.to.trim() || !Number.isFinite(dh)) return null
          return {
            id: `manual-height-${idx + 1}`,
            from: r.from.trim(),
            to: r.to.trim(),
            deltaHeightM: dh,
            routeLengthKm: Number.isFinite(len) && len > 0 ? len : 0.2,
            stationCount: Number.isFinite(st) && st > 0 ? Math.round(st) : 4
          }
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
      if (parsedH.length < 1) {
        setFeedback({ tone: 'error', message: '请至少录入 1 条有效的水准/三角高差测段记录。' })
        return
      }
      const bms = buildValidBenchmarks()
      await runConfigureRequest(
        {
          activeDomain: 'height',
          datumMode: 'known-points',
          heightBenchmarks: bms,
          manualHeightObservations: parsedH,
          autoAdjust: true
        },
        `已保存 ${parsedH.length} 条水准测段观测并完成高程严密平差解算。`,
        4
      )
    }
  }

  const handleKnownPointsFileImport = async (file: File): Promise<void> => {
    const text = await file.text()
    await runConfigureRequest(
      {
        datumMode: 'known-points',
        companionKnownPointsText: text,
        autoAdjust: true
      },
      `已从「${file.name}」导入已知控制点/水准点并完成严密平差与五级归档。`,
      4
    )
  }

  const handleRunRigorousAdjustment = async (modeOverride?: 'assumed-minimal' | 'known-points'): Promise<void> => {
    const pks = buildValidPlanarKnowns()
    const bms = buildValidBenchmarks()
    if (domain === 'plane' && modeOverride !== 'assumed-minimal' && planeDatumMode === 'fixed' && pks.length < 2) {
      setFeedback({
        tone: 'error',
        message: '固定已知点约束平差至少需要填写 2 个已知控制点的 (X, Y) 坐标；若暂无外部控制点，可切换为「最小约束」或「重心自由网」进行内符合平差。'
      })
      return
    }
    if (domain === 'height' && heightDatumMode === 'fixed' && bms.length < 1) {
      setFeedback({
        tone: 'error',
        message: '固定水准点约束平差至少需要填写 1 个已知水准点高程 H；若暂无起算高程，可切换为「最小约束」或「秩亏自由网」。'
      })
      return
    }
    const result = await runConfigureRequest(
      {
        datumMode: modeOverride ?? (domain === 'plane' && planeDatumMode !== 'fixed' ? 'assumed-minimal' : 'known-points'),
        planeDatumMode: modeOverride === 'assumed-minimal' ? 'minimum-constraint' : planeDatumMode,
        knownPoints: pks,
        heightBenchmarks: bms,
        autoAdjust: true
      },
      modeOverride === 'assumed-minimal'
        ? '已完成独立假定最小约束平差，生成内符合精度评定与五级工程目录。'
        : '已完成严密最小二乘平差、精度评定、CAD 网图 (.dxf) 与五级工程归档！',
      4
    )
    if (result && modeOverride !== 'assumed-minimal') {
      const confirmedCoord = coordinateSystem.trim() || '工程独立坐标系 / CGCS2000'
      const confirmedVert = verticalDatum.trim() || '1985国家高程基准'
      if (onConfirmDatum) {
        await onConfirmDatum({ coordinateSystem: confirmedCoord, verticalDatum: confirmedVert })
      }
      setDatumConfirmedLocal(true)
    }
  }

  const handleConfirmProfessionalDatum = async (): Promise<void> => {
    if (!runtimeReady || busy || !pkg) return
    const nextCoord = coordinateSystem.trim() || '工程独立坐标系 / CGCS2000'
    const nextVert = verticalDatum.trim() || '1985国家高程基准'
    const configured = await runConfigureRequest(
      {
        coordinateSystem: nextCoord,
        verticalDatum: nextVert,
        autoAdjust: anySolved
      },
      domain === 'height'
        ? `已确认高程基准「${nextVert}」，专业基准状态已生效。`
        : `已确认坐标系统「${nextCoord}」与高程基准「${nextVert}」，专业基准状态已生效。`
    )
    if (configured) {
      if (onConfirmDatum) {
        try {
          await onConfirmDatum({ coordinateSystem: nextCoord, verticalDatum: nextVert })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          setFeedback({ tone: 'error', message: surveyRuntimeErrorText(msg, 'zh-CN') })
          return
        }
      }
      setDatumConfirmedLocal(true)
    }
  }

  const handleToggleDisableObservation = async (obsId: string, disable: boolean): Promise<void> => {
    const next = new Set(disabledObsSet)
    if (disable) next.add(obsId)
    else next.delete(obsId)
    await runConfigureRequest(
      {
        disabledObservationIds: [...next],
        autoAdjust: true
      },
      disable ? `已剥离观测值「${obsId}」并重新完成全网严密平差。` : `已恢复观测值「${obsId}」并重新完成全网严密平差。`,
      4
    )
  }

  const handleToggleRelaxPoint = async (pointId: string, relax: boolean): Promise<void> => {
    const next = new Set(relaxedPointSet)
    if (relax) next.add(pointId)
    else next.delete(pointId)
    await runConfigureRequest(
      {
        relaxedKnownPointIds: [...next],
        autoAdjust: true
      },
      relax ? `已将起算点「${pointId}」转为待定点进行松弛重算。` : `已恢复「${pointId}」作为固定起算基准点并重算。`,
      4
    )
  }

  const sendContextualAiPrompt = (promptText: string, section: string): void => {
    prepareEngineeringQuestion(workspaceRoot, project.id, promptText, {
      projectId: project.id,
      section,
      networkId: pkg?.activeNetworkId,
      adjustmentId: pkg?.latestAdjustmentId
    })
    onOpenAi?.()
    setFeedback({ tone: 'info', message: '已将当前步骤上下文填入右侧 Survey AI，可直接发送或补充说明。' })
  }

  const handleSendDiagnosticsToAi = (): void => {
    const diag = pkg?.smartDiagnostics
    const lines = [
      `请基于当前「${project.name}」的确定性最小二乘平差结果与数值仿真回执，出具一份专业测量总工级复核与处置建议（须标注“AI辅助审阅草稿，待注册测绘师/专业工程师复核签认”）：`,
      diag ? `- 核心摘要：${diag.chiefEngineerSummaryZh}` : '',
      ...(diag?.outlierSimulations.map((o) => `- 粗差剥离仿真：${o.actionSummaryZh}（疑似成因：${o.suspectedFieldCauseZh}）`) ?? []),
      ...(diag?.datumStability.map((d) => `- 起算点稳定性（GB 50911）：${d.pointId} [${d.statusLabelZh}] — ${d.adviceZh}`) ?? []),
      ...(diag?.weakZones.map((w) => `- 网形薄弱区：${w.targetLabel} — ${w.detailZh}`) ?? [])
    ].filter(Boolean)

    prepareEngineeringQuestion(workspaceRoot, project.id, lines.join('\n'), {
      projectId: project.id,
      section: 'control-network-ai-diagnostics',
      networkId: pkg?.activeNetworkId,
      adjustmentId: pkg?.latestAdjustmentId
    })
    onOpenAi?.()
    setFeedback({ tone: 'info', message: '已将确定性平差指标与粗差/基准仿真回执填入右侧 Survey AI 会话框。' })
  }

  const handleExportSync = async (): Promise<void> => {
    if (!runtimeReady || busy || !pkg) return
    setBusy(true)
    try {
      await runtimeJson(
        `/v1/engineering/survey/projects/${encodeURIComponent(project.id)}/package/export-archive`,
        'POST',
        {
          adjustmentId: adjustment?.run.id ?? pkg.latestAdjustmentId,
          idempotencyKey: `pkg-export-${project.id}-${Date.now()}`
        }
      )
      await onReloadAll()
      setFeedback({
        tone: 'success',
        message: `工程成果已同步写入工作区目录：${pkg.archiveRootRelativePath || project.name}`
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setFeedback({ tone: 'error', message: surveyRuntimeErrorText(msg, 'zh-CN') })
    } finally {
      setBusy(false)
    }
  }

  const saveRenamedProject = async (): Promise<void> => {
    const trimmed = nameDraft.trim()
    if (!trimmed || trimmed === project.name) {
      setEditingName(false)
      return
    }
    setBusy(true)
    try {
      await onRenameProject(trimmed)
      setEditingName(false)
      setFeedback({ tone: 'success', message: `工程项目名称已更新为「${trimmed}」` })
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const filesByCategory = useMemo(() => {
    const map = new Map<SurveyArchiveCategory, ControlPackageView['archiveFiles']>()
    for (const cat of ARCHIVE_CATEGORIES) map.set(cat.id, [])
    for (const f of pkg?.archiveFiles ?? []) {
      const list = map.get(f.category)
      if (list) list.push(f)
    }
    return map
  }, [pkg?.archiveFiles])

  const planeObsCount = pkg?.planeObservations?.length ?? network?.observations?.length ?? 0
  const heightObsCount = pkg?.heightObservations?.length ?? 0
  const passedStationCount = (pkg?.stationChecks ?? []).filter((s) => s.passed).length
  const totalStationCount = pkg?.stationChecks?.length ?? 0
  const hasProjectCoordDatum = isDeclaredDatumText(project.taskContext?.coordinateSystem)
  const hasProjectVertDatum = isDeclaredDatumText(project.taskContext?.verticalDatum)
  const isNetworkCoordPending =
    Boolean(network?.coordinateSystem) && !isDeclaredDatumText(network?.coordinateSystem)
  const isNetworkVertPending =
    Boolean(network?.verticalDatum) && !isDeclaredDatumText(network?.verticalDatum)
  const isDatumConfirmed = Boolean(
    pkg &&
      (datumConfirmedLocal ||
        (pkg.datumMode !== 'pending' &&
          (domain === 'height'
            ? hasProjectVertDatum && !isNetworkVertPending
            : hasProjectCoordDatum && !isNetworkCoordPending)))
  )

  return (
    <div className="space-y-4" data-testid="control-network-guided-workbench" aria-busy={busy}>
      {/* Legacy Unmerged Files Self-Healing Banner */}
      {unmergedStationFileCount > 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/75 bg-amber-50/95 px-4 py-3 text-[12.5px] text-amber-950 shadow-2xs dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100"
          data-testid="cpiii-merge-unmerged-banner"
        >
          <div className="min-w-0 flex-1">
            <p className="font-semibold">
              检测到当前工程内有 {unmergedStationFileCount} 个独立导入的测量观测文件尚未合并组网（
              {unmergedStationNames.slice(0, 4).join('、')}
              {unmergedStationNames.length > 4 ? ` 等 ${unmergedStationNames.length} 个` : ''}）
            </p>
            <p className="mt-0.5 text-[11.5px] opacity-85">
              控制网平差须将同一工程的所有测站/测段与控制点联合解算。点击右侧按钮即可一键自动合并并执行检核平差。
            </p>
          </div>
          <button
            type="button"
            disabled={!runtimeReady || busy}
            onClick={() => void mergeUnmergedStations()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-amber-600 px-4 text-[12px] font-semibold text-white shadow-2xs transition hover:bg-amber-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
            <span>一键合并全部 {unmergedStationFileCount} 个测站组网</span>
          </button>
        </div>
      ) : null}

      {/* Project Header + Dual-Network Switcher + 5-Step Pipeline Bar */}
      <div className="engineering-studio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/75 bg-slate-50/65 px-5 py-3.5 dark:border-white/[0.07] dark:bg-white/[0.02]">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <Compass className="h-4 w-4" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              {editingName ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    aria-label="工程项目名称"
                    data-testid="eng-project-name-input"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveRenamedProject()
                      if (e.key === 'Escape') setEditingName(false)
                    }}
                    className="h-8 w-64 max-w-full min-w-0 rounded-lg border border-accent bg-ds-card px-2.5 text-[13.5px] font-semibold text-ds-ink outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void saveRenamedProject()}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-2.5 text-[11.5px] font-semibold text-white"
                  >
                    <Save className="h-3 w-3" /> 保存名称
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">{project.name}</h2>
                  <button
                    type="button"
                    onClick={() => setEditingName(true)}
                    className="shrink-0 whitespace-nowrap rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted transition hover:text-ds-ink"
                  >
                    修改工程名
                  </button>
                  {(pkg?.detectedFormats ?? []).length > 0 ? (
                    <span className="shrink-0 whitespace-nowrap rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                      {(pkg?.detectedFormats ?? []).join(' · ')}
                    </span>
                  ) : null}
                  {pkg ? (
                    <span
                      data-testid="control-datum-status-badge"
                      className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        isDatumConfirmed
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {isDatumConfirmed ? '专业基准已确认' : '专业基准待确认'}
                    </span>
                  ) : null}
                </div>
              )}
              <p className="mt-0.5 text-[11.5px] text-ds-muted">
                {pkg
                  ? `已加载 ${pkg.stationFiles.length} 个源文件 · 平面观测 ${planeObsCount} 条 · 高程测段 ${heightObsCount} 条 · 归档成果 ${pkg.archiveFiles.length} 份`
                  : '支持科傻 .in2/.in1、全站仪 .suc/.gsi/.sdr/.rw5、天宝水准 .dat/.m5、南方 CASS .dat、Excel 手簿无感直读与交互录入'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Dual-Network Switcher: Plane 2D vs Height/Leveling 1D */}
            <div
              className="inline-flex min-h-8 max-w-full flex-wrap items-center rounded-lg border border-ds-border-muted bg-ds-subtle p-0.5 text-[12px]"
              role="tablist"
              aria-label="控制网平差类型切换"
            >
              <button
                type="button"
                role="tab"
                aria-selected={domain === 'plane'}
                data-testid="dual-domain-plane"
                onClick={() => setDomain('plane')}
                className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-3 font-semibold transition ${
                  domain === 'plane'
                    ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                    : 'text-ds-muted hover:text-ds-ink'
                }`}
              >
                平面控制网 {planeObsCount > 0 ? `(${planeObsCount})` : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={domain === 'height'}
                data-testid="dual-domain-height"
                onClick={() => setDomain('height')}
                className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-3 font-semibold transition ${
                  domain === 'height'
                    ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                    : 'text-ds-muted hover:text-ds-ink'
                }`}
              >
                高程/水准网 {heightObsCount > 0 ? `(${heightObsCount})` : ''}
              </button>
            </div>

            {onSwitchLegacySingleView ? (
              <button
                type="button"
                onClick={onSwitchLegacySingleView}
                className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              >
                单文件底层检视
              </button>
            ) : null}
          </div>
        </div>

        {/* 5-Step Guided Stepper */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-px bg-ds-border-muted">
          {(
            [
              {
                id: 1 as GuidedStep,
                num: '01',
                title: '工程导入与录入',
                sub: pkg ? `${pkg.stationFiles.length} 个文件已入库` : '导入文件夹或手簿录入',
                done: Boolean(pkg)
              },
              {
                id: 2 as GuidedStep,
                num: '02',
                title: '测站与闭合检核',
                sub:
                  totalStationCount > 0
                    ? `${passedStationCount}/${totalStationCount} 站合格`
                    : (solvedPlane?.closures.length ?? 0) + (solvedHeight?.closures.length ?? 0) > 0
                      ? `已检核 ${(solvedPlane?.closures.length ?? 0) + (solvedHeight?.closures.length ?? 0)} 条路线/环`
                      : '测回/视距与闭合差',
                done: Boolean(pkg)
              },
              {
                id: 3 as GuidedStep,
                num: '03',
                title: '基准与两化改正',
                sub:
                  domain === 'height'
                    ? `水准基准点 ${pkg?.heightBenchmarks?.length ?? 0} 个`
                    : (solvedPlane?.datumMode ?? pkg?.planeDatumMode) === 'free'
                      ? '重心秩亏自由网'
                      : (solvedPlane?.datumMode ?? pkg?.planeDatumMode) === 'minimum-constraint'
                        ? '最小约束内符合'
                        : `固定起算点 ${pkg?.planeKnownPoints?.length ?? pkg?.knownPoints.length ?? 0} 个`,
                done: Boolean(pkg && (pkg.datumMode !== 'pending' || solvedHeight || solvedPlane))
              },
              {
                id: 4 as GuidedStep,
                num: '04',
                title: '严密平差与诊断',
                sub:
                  domain === 'height' && solvedHeight
                    ? `μ = ±${solvedHeight.unitWeightMuMm.toFixed(2)} ${solvedHeight.unitWeightLabel}`
                    : solvedPlane
                      ? `σ₀ = ±${solvedPlane.sigma0.toFixed(3)} · 1:${solvedPlane.weakestRelativeEdge?.denom ?? '—'}`
                      : solvedLegacy
                        ? `σ₀ = ${adjustment.result.unitWeightStdDev.toFixed(3)}`
                        : 'HVCE / 抗差 / 误差椭圆',
                done: anySolved
              },
              {
                id: 5 as GuidedStep,
                num: '05',
                title: 'CAD 网图与归档',
                sub: pkg?.archiveFiles.length ? `${pkg.archiveFiles.length} 份分类成果` : 'DXF / COSA / Word / Excel',
                done: Boolean(pkg && pkg.archiveFiles.length >= 4)
              }
            ] as const
          ).map((item) => {
            const active = step === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                data-testid={`cpiii-step-${item.id}`}
                title={item.title}
                className={`flex min-w-0 flex-col items-start px-3 py-2.5 text-left transition ${
                  active
                    ? 'bg-ds-card ring-2 ring-inset ring-accent'
                    : 'bg-ds-card hover:bg-ds-hover'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className={`text-[11px] font-bold tracking-wider ${active ? 'text-accent' : 'text-ds-faint'}`}>
                    STEP {item.num}
                  </span>
                  {item.done ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" /> : null}
                </div>
                <span className={`mt-0.5 w-full truncate whitespace-nowrap text-[12.5px] font-semibold ${active ? 'text-ds-ink' : 'text-ds-muted'}`}>
                  {item.title}
                </span>
                <span className="mt-0.5 w-full truncate text-[11px] text-ds-faint">{item.sub}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* F4 Professional Datum Confirmation Gate (non-blocking preview allowed, status visibly unconfirmed until confirmed) */}
      {pkg && !isDatumConfirmed ? (
        <div
          role="status"
          data-testid="control-datum-confirmation-gate"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/80 bg-amber-50/90 px-4 py-3 text-[12px] text-amber-950 shadow-2xs dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <span className="font-semibold">数值结构预检通过 · 专业基准待确认</span>
              <span className="rounded bg-amber-200/70 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-900 dark:bg-amber-400/20 dark:text-amber-100">
                当前平差结果仅供内符合预览
              </span>
            </div>
            <p className="text-[11.5px] leading-5 opacity-90">
              {domain === 'height'
                ? '已自动完成水准手簿数值结构预检与预览解算，但尚未由用户正式声明高程基准。请核对或修改下方高程基准并点击确认，使其作为正式成果基准生效。'
                : '已自动完成控制网手簿数值结构预检与预览解算，但尚未由用户正式声明平面坐标系统与高程基准。请核对或修改下方基准声明并点击确认。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {domain === 'plane' ? (
              <input
                aria-label="待确认平面坐标系统"
                value={coordinateSystem}
                onChange={(e) => setCoordinateSystem(e.target.value)}
                placeholder="如 CGCS2000 / 工程独立坐标系"
                className="h-8 w-44 rounded-lg border border-amber-300 bg-white px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent dark:border-amber-400/35 dark:bg-ds-card"
              />
            ) : null}
            <input
              aria-label="待确认高程基准"
              value={verticalDatum}
              onChange={(e) => setVerticalDatum(e.target.value)}
              placeholder="如 1985国家高程基准"
              className="h-8 w-40 rounded-lg border border-amber-300 bg-white px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent dark:border-amber-400/35 dark:bg-ds-card"
            />
            <button
              type="button"
              disabled={!runtimeReady || busy}
              data-testid="confirm-datum-btn"
              onClick={() => void handleConfirmProfessionalDatum()}
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-amber-600 px-3 text-[12px] font-semibold text-white shadow-2xs transition hover:bg-amber-700 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>确认专业基准</span>
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-amber-400/70 bg-white px-2.5 text-[11.5px] font-medium text-amber-900 transition hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-100 dark:hover:bg-amber-500/25"
            >
              配置起算点
            </button>
          </div>
        </div>
      ) : null}

      {/* Feedback Banner */}
      {feedback ? (
        <div
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12px] ${
            feedback.tone === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
              : feedback.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                : 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200'
          }`}
        >
          <span>{feedback.message}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-current/70 hover:text-current">
            ×
          </button>
        </div>
      ) : null}

      {/* ==================== STEP 1: FOLDER IMPORT & PA2005 MANUAL SPREADSHEET ==================== */}
      {step === 1 ? (
        <div className="engineering-studio-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h3 className="text-[14.5px] font-semibold text-ds-ink">第一步：导入外业工程文件夹或交互式录入观测手簿</h3>
              <p className="mt-1 max-w-2xl text-[12px] leading-5 text-ds-muted">
                自动识别文件夹工程名与编码（UTF-8 / GB18030），零手工映射直读科傻平面网（<code>.in2</code>）、科傻水准网（<code>.in1</code>）、全站仪多测回（<code>.suc</code> / <code>.gsi</code> / <code>.sdr</code> / <code>.rw5</code>）、天宝 DiNi03 数字水准（<code>.dat</code> / <code>.m5</code>）、南方 CASS 控制点（<code>.dat</code>）及 Excel 外业手簿（<code>.xlsx</code> / <code>.csv</code>）。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={!runtimeReady || busy}
                onClick={onChooseFolder}
                data-testid="cpiii-import-folder-btn"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
              >
                <FolderOpen className="h-4 w-4" />
                <span>选择测量工程文件夹导入</span>
              </button>
              <button
                type="button"
                disabled={!runtimeReady || busy}
                onClick={onChooseFiles}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>选择手簿/平差文件导入</span>
              </button>
              <button
                type="button"
                data-testid="manual-fieldbook-toggle"
                onClick={() => setManualOpen((v) => !v)}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3.5 text-[12px] font-medium text-accent transition hover:bg-accent/5"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>{manualOpen ? '收起交互式手簿录入' : '平差易式交互手簿录入'}</span>
              </button>
            </div>
          </div>

          {/* PA2005-Style Interactive Observation Spreadsheet */}
          {manualOpen ? (
            <div className="rounded-xl border border-accent/25 bg-slate-50/75 p-4 space-y-3 dark:bg-white/[0.02]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-[13px] font-semibold text-ds-ink">
                    {domain === 'plane'
                      ? '交互式平面测站观测手簿（支持方向 L / 水平角 J / 平距 S / 方位角 A，角度按 D.MMSS 如 85.301500 录入）'
                      : '交互式水准/三角高程测段手簿（录入起点、终点、观测高差 Δh(m)、路线长 km 与站数）'}
                  </h4>
                  <p className="text-[11px] text-ds-muted">
                    无需外部文件即可直接建网平差；也可在上方切换「平面控制网 / 高程水准网」并前往第三步配置起算点。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (domain === 'plane') {
                        setManualPlaneRows((rows) => [
                          ...rows,
                          { rowKey: `mp-${Date.now()}`, station: 'ST1', target: '', backsight: '', type: 'direction', rawValue: '' }
                        ])
                      } else {
                        setManualHeightRows((rows) => [
                          ...rows,
                          { rowKey: `mh-${Date.now()}`, from: '', to: '', deltaHeightM: '', routeLengthKm: '0.30', stationCount: '6' }
                        ])
                      }
                    }}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink"
                  >
                    <Plus className="h-3.5 w-3.5" /> 新增观测行
                  </button>
                  <button
                    type="button"
                    disabled={!runtimeReady || busy}
                    onClick={() => void handleSaveManualFieldbook()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white shadow-2xs disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" /> 保存观测手簿并解算
                  </button>
                </div>
              </div>

              {domain === 'plane' ? (
                <div className="overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2">测站点号</th>
                        <th className="whitespace-nowrap px-3 py-2">观测类型</th>
                        <th className="whitespace-nowrap px-3 py-2">后视点(仅水平角)</th>
                        <th className="whitespace-nowrap px-3 py-2">照准目标点</th>
                        <th className="whitespace-nowrap px-3 py-2">观测值 (D.MMSS 或 m)</th>
                        <th className="w-10 px-2 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/60">
                      {manualPlaneRows.map((row, idx) => (
                        <tr key={row.rowKey}>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.station}
                              onChange={(e) =>
                                setManualPlaneRows((cur) => cur.map((r, i) => (i === idx ? { ...r, station: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <select
                              value={row.type}
                              onChange={(e) =>
                                setManualPlaneRows((cur) =>
                                  cur.map((r, i) => (i === idx ? { ...r, type: e.target.value as ManualPlaneDraftRow['type'] } : r))
                                )
                              }
                              className="h-7 rounded border border-ds-border-muted bg-ds-card px-2 text-[12px]"
                            >
                              <option value="direction">方向值 (L)</option>
                              <option value="distance">水平距离 (S)</option>
                              <option value="angle">水平夹角 (J)</option>
                              <option value="azimuth">坐标方位角 (A)</option>
                            </select>
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.backsight}
                              disabled={row.type !== 'angle'}
                              placeholder={row.type === 'angle' ? '左目标' : '—'}
                              onChange={(e) =>
                                setManualPlaneRows((cur) => cur.map((r, i) => (i === idx ? { ...r, backsight: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 text-[12px] disabled:opacity-40"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.target}
                              onChange={(e) =>
                                setManualPlaneRows((cur) => cur.map((r, i) => (i === idx ? { ...r, target: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.rawValue}
                              onChange={(e) =>
                                setManualPlaneRows((cur) => cur.map((r, i) => (i === idx ? { ...r, rawValue: e.target.value } : r)))
                              }
                              className="h-7 w-36 rounded border border-ds-border-muted bg-transparent px-2 tabular-nums text-[12px]"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <button
                              type="button"
                              onClick={() => setManualPlaneRows((cur) => cur.filter((_, i) => i !== idx))}
                              className="text-ds-faint hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2">后视起点</th>
                        <th className="whitespace-nowrap px-3 py-2">前视终点</th>
                        <th className="whitespace-nowrap px-3 py-2">观测高差 Δh (m)</th>
                        <th className="whitespace-nowrap px-3 py-2">测段长度 L (km)</th>
                        <th className="whitespace-nowrap px-3 py-2">测站数 n</th>
                        <th className="w-10 px-2 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/60">
                      {manualHeightRows.map((row, idx) => (
                        <tr key={row.rowKey}>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.from}
                              onChange={(e) =>
                                setManualHeightRows((cur) => cur.map((r, i) => (i === idx ? { ...r, from: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.to}
                              onChange={(e) =>
                                setManualHeightRows((cur) => cur.map((r, i) => (i === idx ? { ...r, to: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.deltaHeightM}
                              onChange={(e) =>
                                setManualHeightRows((cur) => cur.map((r, i) => (i === idx ? { ...r, deltaHeightM: e.target.value } : r)))
                              }
                              className="h-7 w-32 rounded border border-ds-border-muted bg-transparent px-2 tabular-nums text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.routeLengthKm}
                              onChange={(e) =>
                                setManualHeightRows((cur) => cur.map((r, i) => (i === idx ? { ...r, routeLengthKm: e.target.value } : r)))
                              }
                              className="h-7 w-24 rounded border border-ds-border-muted bg-transparent px-2 tabular-nums text-[12px]"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              value={row.stationCount}
                              onChange={(e) =>
                                setManualHeightRows((cur) => cur.map((r, i) => (i === idx ? { ...r, stationCount: e.target.value } : r)))
                              }
                              className="h-7 w-20 rounded border border-ds-border-muted bg-transparent px-2 tabular-nums text-[12px]"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <button
                              type="button"
                              onClick={() => setManualHeightRows((cur) => cur.filter((_, i) => i !== idx))}
                              className="text-ds-faint hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {pkg && pkg.stationFiles.length > 0 ? (
            <div className="space-y-3 pt-1">
              {pkg.stationFiles.length > 1 && /^[a-z0-9_-]{1,6}$/i.test(project.name.trim()) ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/85 bg-indigo-50/75 px-4 py-2.5 text-[12px] text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-100">
                  <span>
                    当前工程名称为 <strong className="font-mono">{project.name}</strong>（疑似单个测站文件名）。建议修改为正式工程区间名称，五级归档文件夹与成果计算书标题将自动同步更新。
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingName(true)
                      setNameDraft(project.name)
                    }}
                    className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-lg bg-accent px-3 text-[11.5px] font-semibold text-white transition hover:brightness-105"
                  >
                    立即规范工程名称
                  </button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle px-4 py-2.5 text-[12px]">
                <span>
                  归档根目录：
                  <strong className="ml-1 font-mono text-ds-ink">{pkg.archiveRootRelativePath || project.name}</strong>
                  <span className="ml-2 text-ds-muted">（已入库 {pkg.stationFiles.length} 个原始文件，双网严密平差与五级归档已自动生成）</span>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      sendContextualAiPrompt(
                        isHsrScenario
                          ? `请核查当前工程「${project.name}」已导入的 ${pkg.stationFiles.length} 个原始观测文件的测站衔接顺序、点号命名规则（上/下行轨排点与 CPII 端头点）及铁路测量规范适用性。`
                          : `请核查当前工程「${project.name}」已导入的 ${pkg.stationFiles.length} 个原始观测文件的测站衔接顺序、点号命名一致性、外业文件完整性及工程测量规范适用性。`,
                        'step1-import-check'
                      )
                    }
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 text-[11.5px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Survey AI 核查入库资料</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
                  >
                    <span>进入外业与闭合差检核</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">序号</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">原始文件名</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">解析详情</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">文件大小</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">SHA-256 校验摘要</th>
                        <th className="whitespace-nowrap px-3.5 py-2 text-right font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {pkg.stationFiles.map((sf, idx) => {
                        const st = pkg.stationChecks.find((s) => s.sha256 === sf.sha256)
                        const lvl = (pkg.levelingFileChecks ?? []).find((l) => l.fileName === sf.fileName)
                        const archiveEntry = pkg.archiveFiles.find(
                          (af) => af.category === '01_原始观测数据' && af.fileName === sf.fileName
                        )
                        return (
                          <tr key={sf.sha256} className="hover:bg-slate-50/60 dark:hover:bg-white/[0.02]">
                            <td className="px-3.5 py-2 tabular-nums text-ds-faint">{idx + 1}</td>
                            <td className="px-3.5 py-2 font-mono font-medium text-ds-ink">{sf.fileName}</td>
                            <td className="px-3.5 py-2 text-ds-muted">
                              {st
                                ? `全站仪测站 ${st.stationId} · ${st.observedRounds}测回 / ${st.observedDirections}方向${st.passed ? '' : '（限差待复核）'}`
                                : lvl
                                  ? `${lvl.instrumentType} · ${lvl.stationCount}站 · ${lvl.totalRouteLengthKm.toFixed(3)} km`
                                  : (pkg.detectedFormats ?? []).join(' / ') || '测量观测/控制点数据'}
                            </td>
                            <td className="px-3.5 py-2 tabular-nums text-ds-muted">{formatByteSize(sf.sizeBytes)}</td>
                            <td className="px-3.5 py-2 font-mono text-[11px] text-ds-faint">{sf.sha256.slice(0, 16)}…</td>
                            <td className="px-3.5 py-2 text-right">
                              {archiveEntry ? (
                                <button
                                  type="button"
                                  onClick={() => previewWorkspaceFile({ workspaceRoot, path: archiveEntry.relativePath })}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border-muted px-2 text-[11px] font-medium text-accent hover:bg-accent/5"
                                >
                                  <Eye className="h-3 w-3" /> 预览手簿
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : !manualOpen ? (
            <div
              onClick={onChooseFolder}
              className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-accent/35 bg-accent/[0.03] px-6 py-10 text-center transition hover:border-accent hover:bg-accent/[0.06]"
            >
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/10 text-accent">
                <FolderTree className="h-5 w-5" strokeWidth={1.75} />
              </span>
              <p className="mt-3 text-[14px] font-semibold text-ds-ink">
                点击选择外业项目文件夹，或将包含 .in2 / .in1 / .suc / .dat / .gsi / .xlsx 的文件夹拖入窗口
              </p>
              <p className="mt-1 text-[12px] text-ds-muted">
                系统将自动提取文件夹名称作为工程名，一步完成平面控制网与高程水准网双网识别、概算、闭合差检核与严密平差
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== STEP 2: FIELD QC & PRE-ADJUSTMENT CLOSURES ==================== */}
      {step === 2 ? (
        <div className="engineering-studio-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-semibold text-ds-ink">
                {pkg?.stationChecks.length
                  ? '第二步：全站仪测站多测回外业限差检核与闭合差校核'
                  : '第二步：测量规范等级、数字水准测站限差与平差前闭合差检核'}
              </h3>
              <p className="mt-0.5 text-[12px] text-ds-muted">
                严格对标国家与行业工程测量规范（GB 50026 / TB 10601 / GB 50308 / GB 12897 / GB 12898），自动搜索独立闭合环与附合路线闭合差。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {domain === 'plane' ? (
                <select
                  value={planeGrade}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value as PlaneGradePresetId
                    setPlaneGrade(next)
                    void runConfigureRequest(
                      { planeGradePreset: next, autoAdjust: anySolved },
                      `已切换平面规范等级至「${PLANE_GRADE_OPTIONS.find((o) => o.id === next)?.label ?? next}」并更新限差。`
                    )
                  }}
                  className="h-9 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none"
                >
                  {GRADE_OPTION_GROUPS.map((grp) => {
                    const items = PLANE_GRADE_OPTIONS.filter((opt) => opt.group === grp.id)
                    if (!items.length) return null
                    return (
                      <optgroup key={grp.id} label={grp.labelZh}>
                        {items.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </optgroup>
                    )
                  })}
                </select>
              ) : (
                <select
                  value={heightGrade}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value as HeightGradePresetId
                    setHeightGrade(next)
                    void runConfigureRequest(
                      { heightGradePreset: next, autoAdjust: anySolved },
                      `已切换高程规范等级至「${HEIGHT_GRADE_OPTIONS.find((o) => o.id === next)?.label ?? next}」并更新限差。`
                    )
                  }}
                  className="h-9 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none"
                >
                  {GRADE_OPTION_GROUPS.map((grp) => {
                    const items = HEIGHT_GRADE_OPTIONS.filter((opt) => opt.group === grp.id)
                    if (!items.length) return null
                    return (
                      <optgroup key={grp.id} label={grp.labelZh}>
                        {items.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </optgroup>
                    )
                  })}
                </select>
              )}
              <button
                type="button"
                onClick={() => setStep(3)}
                className="inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white shadow-2xs"
              >
                <span>下一步：起算基准与网形</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 2A. Multi-round TPS Station Checks (.suc) */}
          {pkg && pkg.stationChecks.length > 0 ? (
            <div className="space-y-2.5">
              {pkg.stationChecks.some((s) => !s.passed) ? (
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300/80 bg-amber-50/90 px-4 py-3 text-[12px] text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      外业测站限差提示：共检出 {pkg.stationChecks.filter((s) => !s.passed).length} 站指标超限（
                      {pkg.stationChecks
                        .filter((s) => !s.passed)
                        .map((s) => `${s.stationId}：指标差互差 ${s.maxIndexSpreadArcSec.toFixed(2)}″ / 2C互差 ${s.maxTwoCSpreadArcSec.toFixed(2)}″`)
                        .join('；')}
                      ）
                    </p>
                    <p className="mt-0.5 text-[11.5px] opacity-90">
                      系统已同时在第四步完成整网严密最小二乘平差与 Baarda 粗差评估，您可展开核查该站各方向测回明细或交由 Survey AI 评估是否影响平差或需补测。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const firstFailed = pkg.stationChecks.find((s) => !s.passed)
                        if (firstFailed) setExpandedStationId(firstFailed.sha256)
                      }}
                      className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-amber-400/70 bg-white px-2.5 text-[11.5px] font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-100 dark:hover:bg-amber-500/25"
                    >
                      展开超限测站明细
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const failedDesc = pkg.stationChecks
                          .filter((s) => !s.passed)
                          .map(
                            (s) =>
                              `测站 ${s.stationId}（2C互差=${s.maxTwoCSpreadArcSec.toFixed(2)}″，竖盘指标差互差=${s.maxIndexSpreadArcSec.toFixed(2)}″，方向较差=${s.maxDirectionSpreadArcSec.toFixed(2)}″，距离较差=${s.maxDistanceSpreadMm.toFixed(2)}mm）`
                          )
                          .join('；')
                        sendContextualAiPrompt(
                          `请针对当前工程外业测站超限项（${failedDesc}），结合整网严密平差残差与三角高程精度，诊断超限原因（如竖盘指标差漂移是否影响平面方向或仅影响三角高程）并给出处理意见。`,
                          'step2-station-qc'
                        )
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 text-[11.5px] font-semibold text-white transition hover:brightness-105"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>Survey AI 诊断超限测站</span>
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-ds-border-muted bg-slate-50/60 px-3.5 py-2.5 dark:bg-white/[0.02]">
                  <span className="text-[11px] text-ds-muted">多测回全站仪测站</span>
                  <p className="mt-1 text-[20px] font-semibold tabular-nums text-ds-ink">{totalStationCount} 站</p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-slate-50/60 px-3.5 py-2.5 dark:bg-white/[0.02]">
                  <span className="text-[11px] text-ds-muted">外业限差合格率</span>
                  <p className="mt-1 text-[20px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                    {passedStationCount} / {totalStationCount}
                  </p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-slate-50/60 px-3.5 py-2.5 dark:bg-white/[0.02]">
                  <span className="text-[11px] text-ds-muted">全网最大 2C 互差</span>
                  <p className="mt-1 text-[20px] font-semibold tabular-nums text-ds-ink">
                    {Math.max(0, ...pkg.stationChecks.map((s) => s.maxTwoCSpreadArcSec)).toFixed(2)}″
                  </p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-slate-50/60 px-3.5 py-2.5 dark:bg-white/[0.02]">
                  <span className="text-[11px] text-ds-muted">全网最大测回平距较差</span>
                  <p className="mt-1 text-[20px] font-semibold tabular-nums text-ds-ink">
                    {Math.max(0, ...pkg.stationChecks.map((s) => s.maxDistanceSpreadMm)).toFixed(2)} mm
                  </p>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="overflow-x-auto">
                  <table className="min-w-[820px] w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="w-8 whitespace-nowrap px-3 py-2.5" />
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">测站号</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">测回/方向</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">零方向点</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">半测回归零差</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">同测回2C互差</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">指标差互差</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">测回方向较差</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">测回距离较差</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-medium">结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {pkg.stationChecks.map((st) => {
                        const expanded = expandedStationId === st.sha256
                        return (
                          <StationCheckRowGroup
                            key={st.sha256}
                            station={st}
                            expanded={expanded}
                            onToggle={() => setExpandedStationId(expanded ? null : st.sha256)}
                          />
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : null}

          {/* 2B. Digital Leveling Station QC (DiNi03 / DNA03) */}
          {pkg?.levelingFileChecks && pkg.levelingFileChecks.length > 0 ? (
            <div className="space-y-2">
              <h4 className="text-[13px] font-semibold text-ds-ink">数字水准仪外业测站视距与读数限差检核</h4>
              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="overflow-x-auto">
                  <table className="min-w-[760px] w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="w-8 whitespace-nowrap px-2.5 py-2" />
                        <th className="whitespace-nowrap px-3.5 py-2">手簿文件</th>
                        <th className="whitespace-nowrap px-3.5 py-2">仪器型号</th>
                        <th className="whitespace-nowrap px-3.5 py-2">合格/总站数</th>
                        <th className="whitespace-nowrap px-3.5 py-2">路线总长</th>
                        <th className="whitespace-nowrap px-3.5 py-2">最大视线长</th>
                        <th className="whitespace-nowrap px-3.5 py-2">最大前后视距差</th>
                        <th className="whitespace-nowrap px-3.5 py-2">最大累计视距差</th>
                        <th className="whitespace-nowrap px-3.5 py-2">外业结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {pkg.levelingFileChecks.map((lf) => {
                        const hasStations = lf.stations && lf.stations.length > 0
                        const expanded = hasStations && !collapsedLevelingFiles[lf.fileName]
                        return (
                          <LevelingFileQcRowGroup
                            key={lf.fileName}
                            fileQc={lf}
                            expanded={expanded}
                            onToggle={() =>
                              setCollapsedLevelingFiles((prev) => ({
                                ...prev,
                                [lf.fileName]: !prev[lf.fileName]
                              }))
                            }
                          />
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : null}

          {/* 2C. Pre-Adjustment Traverse / Leveling Loop Closure Check Table */}
          <div className="space-y-2">
            <h4 className="text-[13px] font-semibold text-ds-ink">
              平差前闭合环与附合路线闭合差检核表（导线 fβ, fs, 1:K / 水准 fh, ±c√L）
            </h4>
            {(solvedPlane?.closures.length ?? 0) + (solvedHeight?.closures.length ?? 0) > 0 ? (
              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="overflow-x-auto">
                  <table className="min-w-[740px] w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3.5 py-2">所属网络</th>
                        <th className="whitespace-nowrap px-3.5 py-2">闭合环 / 附合路线</th>
                        <th className="whitespace-nowrap px-3.5 py-2">路线长度</th>
                        <th className="whitespace-nowrap px-3.5 py-2">站数/角数</th>
                        <th className="whitespace-nowrap px-3.5 py-2">实测闭合差</th>
                        <th className="whitespace-nowrap px-3.5 py-2">规范允许限差</th>
                        <th className="whitespace-nowrap px-3.5 py-2">结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {(solvedPlane?.closures ?? []).map((pc) => (
                        <tr key={pc.id}>
                          <td className="whitespace-nowrap px-3.5 py-2 font-medium text-accent">平面网</td>
                          <td className="whitespace-nowrap px-3.5 py-2 font-medium text-ds-ink">{pc.label}</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{pc.totalLengthM.toFixed(2)} m</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{pc.angleCount}</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-medium">
                            {pc.fsMm !== undefined
                              ? `fβ=${pc.angularClosureArcSec?.toFixed(1) ?? '—'}″ · fs=${pc.fsMm.toFixed(1)}mm (1:${pc.relativeClosureDenom ?? '—'})`
                              : `${pc.angularClosureArcSec?.toFixed(1) ?? '—'}″`}
                          </td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">
                            {pc.relativeLimitDenom !== undefined
                              ? `±${pc.angularLimitArcSec?.toFixed(1) ?? '—'}″ · 1:${pc.relativeLimitDenom}`
                              : `±${pc.angularLimitArcSec?.toFixed(1) ?? '—'}″`}
                          </td>
                          <td className="whitespace-nowrap px-3.5 py-2">
                            <span
                              className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                pc.passed
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {pc.passed ? '合格' : '超限'}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {(solvedHeight?.closures ?? []).map((hc) => (
                        <tr key={hc.id}>
                          <td className="whitespace-nowrap px-3.5 py-2 font-medium text-teal-700 dark:text-teal-300">高程网</td>
                          <td className="whitespace-nowrap px-3.5 py-2 font-medium text-ds-ink">{hc.label}</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{hc.lengthKm.toFixed(3)} km</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{hc.stationCount} 站</td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold">
                            {hc.closureMm >= 0 ? `+${hc.closureMm.toFixed(2)}` : hc.closureMm.toFixed(2)} mm
                          </td>
                          <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">±{hc.limitMm.toFixed(2)} mm</td>
                          <td className="whitespace-nowrap px-3.5 py-2">
                            <span
                              className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                hc.passed
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {hc.passed ? '合格' : '超限'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-ds-border-muted bg-slate-50/60 px-4 py-3 text-[12px] text-ds-muted dark:bg-white/[0.02]">
                {domain === 'height'
                  ? '当前水准路线/网的多余观测与测段残差将在第四步「严密平差与 Baarda 数据探测 (|wᵢ|)」中进行检核。'
                  : '当前自由设站边角交会网多余观测将直接通过第四步「最小二乘残差与 Baarda 数据探测 (|wᵢ|)」进行严密检核。'}
              </div>
            )}
          </div>

          {/* 2D. Scenario-Adaptive Pre-Adjustment Geometric Checks & (HSR-only) Layout Audit */}
          {pkg && (pkg.thirdSideCheck || pkg.hsrLayoutAudit || pkg.reciprocalDistanceCheck || pkg.cpiiiLevelingSpecialCheck) ? (
            <div
              className="space-y-3 rounded-xl border border-blue-200/80 bg-blue-50/40 p-4 dark:border-blue-500/25 dark:bg-blue-500/[0.06]"
              data-testid="hsr-precheck-audit-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-semibold text-accent">
                    {pkg.hsrLayoutAudit ? '高铁精测专项检核' : '平差前几何检核'}
                  </span>
                  <h4 className="text-[13px] font-semibold text-ds-ink">
                    {pkg.hsrLayoutAudit
                      ? '铁道院标准平差前几何检核（CPIII 第三边余弦较差 · 对向边较差 · 布网与联测合规审查）'
                      : '控制网平差前几何检核（多站共视隐含边余弦较差 · 对向观测边距离较差）'}
                  </h4>
                </div>
                {pkg.thirdSideCheck && pkg.thirdSideCheck.evaluatedPairCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowThirdSideDetail((v) => !v)}
                    className="text-[11.5px] font-semibold text-blue-700 hover:underline dark:text-blue-300"
                  >
                    {showThirdSideDetail
                      ? '收起第三边余弦检核明细'
                      : `展开${pkg.hsrLayoutAudit ? ' CPIII ' : '多站共视'}第三边检核表 (${pkg.thirdSideCheck.evaluatedPairCount} 对)`}
                  </button>
                ) : null}
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                {pkg.thirdSideCheck ? (
                  <div className="rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ds-ink">
                        {pkg.hsrLayoutAudit ? 'CPIII 第三边余弦较差检核' : '多站共视隐含边余弦检核'}
                      </span>
                      <span
                        data-testid="third-side-check-badge"
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold ${
                          pkg.thirdSideCheck.evaluatedPairCount === 0
                            ? 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'
                            : pkg.thirdSideCheck.passed
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                              : 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                        }`}
                      >
                        {pkg.thirdSideCheck.evaluatedPairCount === 0
                          ? '未评估（无多站共视边）'
                          : pkg.thirdSideCheck.passed
                            ? '全部合格'
                            : `超限 ${pkg.thirdSideCheck.exceededPairCount} 对`}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-ds-muted">
                      {pkg.thirdSideCheck.evaluatedPairCount === 0
                        ? '共检核 0 对共视点 · 当前网形无多站共视边，不适用跨站余弦较差检核'
                        : `共检核 ${pkg.thirdSideCheck.evaluatedPairCount} 对共视点 · 最大跨站极差 ${pkg.thirdSideCheck.maxSpreadMm.toFixed(2)} mm（限差 ≤${pkg.thirdSideCheck.limitMm.toFixed(1)} mm）`}
                    </p>
                  </div>
                ) : null}

                {pkg.reciprocalDistanceCheck ? (
                  <div className="rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ds-ink">对向观测边距离较差检核</span>
                      <span
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold ${
                          pkg.reciprocalDistanceCheck.passed
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                        }`}
                      >
                        {pkg.reciprocalDistanceCheck.pairCount === 0
                          ? '单向自由设站'
                          : pkg.reciprocalDistanceCheck.passed
                            ? '合格'
                            : `超限 ${pkg.reciprocalDistanceCheck.exceededCount}`}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-ds-muted">
                      {pkg.reciprocalDistanceCheck.pairCount > 0
                        ? `配对 ${pkg.reciprocalDistanceCheck.pairCount} 边 · 最大较差 ${pkg.reciprocalDistanceCheck.maxAbsDiffMm.toFixed(2)} mm`
                        : '自由设站以多站共视第三边检核替代对向边'}
                    </p>
                  </div>
                ) : null}

                {pkg.hsrLayoutAudit ? (
                  <div className="rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ds-ink">TB 10601 布网与联测审查</span>
                      <span
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold ${
                          pkg.hsrLayoutAudit.overallPassed
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                            : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                        }`}
                      >
                        {pkg.hsrLayoutAudit.overallPassed ? '合规' : '含提示项'}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-ds-muted">
                      点对 {pkg.hsrLayoutAudit.pairCount} 对 · 最远视线{' '}
                      {pkg.hsrLayoutAudit.maxCpiiiSightDistanceM.toFixed(1)}m · 内部最少{' '}
                      {pkg.hsrLayoutAudit.minInteriorStationRedundancy} 站
                    </p>
                  </div>
                ) : null}
              </div>

              {pkg.thirdSideCheck && pkg.thirdSideCheck.suspectBlunders.length > 0 ? (
                <div className="space-y-1.5">
                  {pkg.thirdSideCheck.suspectBlunders.map((b) => (
                    <div
                      key={b.stationId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50/90 px-3 py-2 text-[11.5px] text-rose-950 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-100"
                    >
                      <span className="min-w-0 flex-1">{b.diagnosisZh}</span>
                      <button
                        type="button"
                        onClick={() =>
                          sendContextualAiPrompt(
                            `平差前「CPIII 第三边余弦较差检核」发现：${b.diagnosisZh} 请结合该测站多测回记录与整网残差分析粗差成因（棱镜未插到位/常数错误/照准偏差）并给出剔除或重测建议。`,
                            'step2-third-side-blunder'
                          )
                        }
                        className="shrink-0 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                      >
                        Survey AI 诊断第三边异常
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              {showThirdSideDetail && pkg.thirdSideCheck ? (
                <div className="max-h-52 overflow-auto rounded-lg border border-ds-border-muted bg-ds-card">
                  <table className="min-w-[680px] w-full text-left text-[12px]">
                    <thead className="sticky top-0 border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-1.5">共视点对 (A—B)</th>
                        <th className="whitespace-nowrap px-3 py-1.5">共视测站数</th>
                        <th className="whitespace-nowrap px-3 py-1.5">隐含第三边均值 (m)</th>
                        <th className="whitespace-nowrap px-3 py-1.5">跨站极差 Δd (mm)</th>
                        <th className="whitespace-nowrap px-3 py-1.5">规范限差</th>
                        <th className="whitespace-nowrap px-3 py-1.5">定位测站</th>
                        <th className="whitespace-nowrap px-3 py-1.5">结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/50 font-mono">
                      {pkg.thirdSideCheck.rows.slice(0, 60).map((r) => (
                        <tr key={`${r.pointA}-${r.pointB}`}>
                          <td className="whitespace-nowrap px-3 py-1 font-semibold text-ds-ink">
                            {r.pointA} — {r.pointB}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1">{r.stationCount} 站</td>
                          <td className="whitespace-nowrap px-3 py-1">{r.meanChordM.toFixed(4)}</td>
                          <td className="whitespace-nowrap px-3 py-1 font-semibold">{r.spreadMm.toFixed(2)}</td>
                          <td className="whitespace-nowrap px-3 py-1">≤{r.limitMm.toFixed(1)} mm</td>
                          <td className="whitespace-nowrap px-3 py-1">{r.suspectStationId ?? '—'}</td>
                          <td className="whitespace-nowrap px-3 py-1 font-sans">
                            <span
                              className={
                                r.passed
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'font-bold text-rose-600 dark:text-rose-300'
                              }
                            >
                              {r.passed ? '合格' : '超限'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {/* Collapsible Meteorology & Bridge Elevation Transfer Tool */}
              <details className="rounded-lg border border-ds-border-muted bg-ds-card px-3.5 py-2 text-[11.5px]">
                <summary className="cursor-pointer font-semibold text-ds-ink">
                  预处理扩展工具：全站仪温压气象 (T/P) PPM 距离改正 ＆ 二等水准上桥中间设站三角高程传递计算
                </summary>
                <div className="mt-2.5 grid gap-3 lg:grid-cols-2">
                  <div className="space-y-2 rounded-lg border border-ds-border-muted p-2.5">
                    <div className="font-semibold text-ds-ink">1. 测站大气温压 PPM 距离改正（手簿未自动改正时启用）</div>
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        value={meteoStationDraft}
                        onChange={(e) => setMeteoStationDraft(e.target.value)}
                        placeholder={pkg.stationChecks[0]?.stationId ?? '测站号'}
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={meteoTempDraft}
                        onChange={(e) => setMeteoTempDraft(e.target.value)}
                        placeholder="温度 ℃"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={meteoPressDraft}
                        onChange={(e) => setMeteoPressDraft(e.target.value)}
                        placeholder="气压 hPa"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const stId = (meteoStationDraft.trim() || pkg.stationChecks[0]?.stationId || '').trim()
                        const tC = Number(meteoTempDraft)
                        const pHpa = Number(meteoPressDraft)
                        if (!stId || !Number.isFinite(tC) || !Number.isFinite(pHpa)) return
                        void runConfigureRequest(
                          {
                            stationMeteorology: [{ stationId: stId, temperatureC: tC, pressureHpa: pHpa }],
                            autoAdjust: true
                          },
                          `已对测站 ${stId} 施加温度 ${tC}℃、气压 ${pHpa}hPa 大气折光 PPM 距离改正并更新平差！`,
                          2
                        )
                      }}
                      className="rounded-md bg-accent px-3 py-1 text-[11px] font-semibold text-white transition hover:brightness-105"
                    >
                      施加气象 PPM 改正并重算
                    </button>
                  </div>

                  <div className="space-y-2 rounded-lg border border-ds-border-muted p-2.5">
                    <div className="font-semibold text-ds-ink">2. 二等水准高程上桥 —— 中间设站三角高程传递并入水准网</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      <input
                        value={trigFromDraft}
                        onChange={(e) => setTrigFromDraft(e.target.value)}
                        placeholder="桥下点 BM01"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigToDraft}
                        onChange={(e) => setTrigToDraft(e.target.value)}
                        placeholder="桥上点 CPII01"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigBsDistDraft}
                        onChange={(e) => setTrigBsDistDraft(e.target.value)}
                        placeholder="后视斜距(m)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigBsZenDraft}
                        onChange={(e) => setTrigBsZenDraft(e.target.value)}
                        placeholder="后视天顶距(°)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigBsPrismDraft}
                        onChange={(e) => setTrigBsPrismDraft(e.target.value)}
                        placeholder="后视镜高(m)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigFsDistDraft}
                        onChange={(e) => setTrigFsDistDraft(e.target.value)}
                        placeholder="前视斜距(m)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigFsZenDraft}
                        onChange={(e) => setTrigFsZenDraft(e.target.value)}
                        placeholder="前视天顶距(°)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                      <input
                        value={trigFsPrismDraft}
                        onChange={(e) => setTrigFsPrismDraft(e.target.value)}
                        placeholder="前视镜高(m)"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 font-mono text-[11.5px]"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const bsDist = Number(trigBsDistDraft)
                        const bsZen = Number(trigBsZenDraft)
                        const bsPrism = Number(trigBsPrismDraft)
                        const fsDist = Number(trigFsDistDraft)
                        const fsZen = Number(trigFsZenDraft)
                        const fsPrism = Number(trigFsPrismDraft)
                        if (
                          !Number.isFinite(bsDist) || bsDist <= 0 ||
                          !Number.isFinite(bsZen) ||
                          !Number.isFinite(bsPrism) ||
                          !Number.isFinite(fsDist) || fsDist <= 0 ||
                          !Number.isFinite(fsZen) ||
                          !Number.isFinite(fsPrism)
                        ) {
                          setFeedback({
                            tone: 'error',
                            message: '请输入有效的前后视斜距(>0)、天顶距与棱镜高数值后再执行三角高程传递。'
                          })
                          return
                        }
                        void runConfigureRequest(
                          {
                            bridgeTrigTransfers: [
                              {
                                fromId: trigFromDraft.trim() || 'BM01',
                                toId: trigToDraft.trim() || 'CPII01',
                                rounds: [
                                  {
                                    roundNo: 1,
                                    backsightSlopeDistM: bsDist,
                                    backsightZenithDeg: bsZen,
                                    backsightPrismHeightM: bsPrism,
                                    foresightSlopeDistM: fsDist,
                                    foresightZenithDeg: fsZen,
                                    foresightPrismHeightM: fsPrism
                                  }
                                ]
                              }
                            ],
                            autoAdjust: true
                          },
                          `已完成 ${trigFromDraft} → ${trigToDraft} 中间设站三角高程上桥高差传递并并入高程控制网联合平差！`,
                          2
                        )
                      }}
                      className="rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:brightness-105"
                    >
                      计算上桥高差并并入高程网平差
                    </button>
                  </div>
                </div>
              </details>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== STEP 3: DATUM, TWO-REDUCTIONS & TOPOLOGY ==================== */}
      {step === 3 ? (
        <div className="engineering-studio-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-semibold text-ds-ink">
                {domain === 'plane'
                  ? '第三步：平面控制网拓扑预览、两化改正与起算控制点配置'
                  : '第三步：高程/水准网路线拓扑、定权方式与已知水准点配置'}
              </h3>
              <p className="mt-0.5 text-[12px] text-ds-muted">
                {domain === 'plane'
                  ? '支持固定已知点严密约束、最小约束（一点一方向·无尺度扭曲）及重心基准秩亏自由网，并可选开启 Helmert 方差分量定权与 IGG III 抗差估计。'
                  : '支持按测段路线长度 P=1/L(km) 或测站数 P=1/n 严密定权，自动输出每公里高差全中误差 μ 与水准点高程中误差。'}
              </p>
            </div>
            <label className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-accent/40 bg-accent/[0.06] px-3.5 text-[12px] font-semibold text-accent transition hover:bg-accent/12">
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>导入已知点/水准点表 (.dat / .txt / .csv)</span>
              <input
                type="file"
                accept=".txt,.csv,.dat,.tsv,.xyh,.xyz"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void handleKnownPointsFileImport(file)
                }}
              />
            </label>
          </div>

          {/* Interactive SVG Network Map */}
          {domain === 'plane' ? (
            <PlaneNetworkDiagram points={diagramPoints} edges={diagramEdges} candidateIds={candidateIdSet} showEllipses={false} isHsrCpiii={isHsrScenario} />
          ) : (
            <LevelingNetworkDiagram
              points={solvedHeight?.points ?? []}
              observations={
                solvedHeight?.observations ??
                (pkg?.heightObservations ?? []).map((o) => ({
                  id: o.id,
                  from: o.from,
                  to: o.to,
                  observedDhM: o.deltaHeightM,
                  routeLengthKm: o.routeLengthKm ?? 0.1
                }))
              }
            />
          )}

          {/* Relaxed Known Points Notice */}
          {relaxedPointSet.size > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/90 px-3.5 py-2 text-[12px] text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              <span>已将疑似位移/沉降起算点转为待定点松弛解算：{[...relaxedPointSet].join('、')}</span>
              <div className="flex items-center gap-1.5">
                {[...relaxedPointSet].map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => void handleToggleRelaxPoint(pid, false)}
                    className="rounded-md border border-amber-300/70 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 shadow-2xs dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-100"
                  >
                    恢复 {pid} 固定约束
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {domain === 'plane' ? (
            <>
              {/* Candidate CPII Control Point Quick Picks */}
              {pkg?.candidateControlPointIds.length ? (
                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/65 px-4 py-2.5 text-[12px] dark:border-emerald-500/25 dark:bg-emerald-500/10">
                  <span className="font-semibold text-emerald-900 dark:text-emerald-200">识别到网端联测控制点候选：</span>
                  <span className="ml-2 inline-flex flex-wrap gap-1.5">
                    {pkg.candidateControlPointIds.map((cid) => (
                      <button
                        key={cid}
                        type="button"
                        onClick={() => {
                          if (!knownRows.some((r) => r.id.trim() === cid)) {
                            setKnownRows((prev) => [...prev, { rowKey: `add-${cid}-${Date.now()}`, id: cid, x: '', y: '', height: '' }])
                          }
                        }}
                        className="rounded-md border border-emerald-400/50 bg-ds-card px-2 py-0.5 font-mono text-[11.5px] font-semibold text-emerald-800 shadow-2xs hover:bg-emerald-100 dark:text-emerald-300"
                      >
                        + {cid}
                      </button>
                    ))}
                  </span>
                </div>
              ) : null}

              {/* Plane Datum Mode + HVCE + Robust IGG-III Controls */}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  平面起算基准模型
                  <select
                    value={planeDatumMode}
                    onChange={(e) => setPlaneDatumMode(e.target.value as 'fixed' | 'minimum-constraint' | 'free')}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none"
                  >
                    <option value="fixed">固定已知点严密约束平差（≥2点）</option>
                    <option value="minimum-constraint">最小约束平差（一点一方向·无尺度扭曲）</option>
                    <option value="free">重心基准秩亏自由网平差（Gᵀx=0 内符合）</option>
                  </select>
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  平面坐标系统声明
                  <input
                    value={coordinateSystem}
                    onChange={(e) => setCoordinateSystem(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none"
                  />
                </label>
                <div className="flex flex-col justify-end gap-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-ds-ink">
                    <input
                      type="checkbox"
                      checked={enableHvce}
                      data-testid="dual-hvce-toggle"
                      onChange={(e) => setEnableHvce(e.target.checked)}
                      className="rounded border-ds-border text-accent"
                    />
                    <span>Helmert 边角方差分量自动定权 (HVCE)</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-ds-ink">
                    <input
                      type="checkbox"
                      checked={enableRobustIgg3}
                      data-testid="dual-robust-toggle"
                      onChange={(e) => setEnableRobustIgg3(e.target.checked)}
                      className="rounded border-ds-border text-accent"
                    />
                    <span>IGG III 抗差估计（自动抑制超限粗差权重）</span>
                  </label>
                </div>
              </div>

              {/* Optional Geodetic Two-Reductions */}
              <details className="rounded-xl border border-ds-border-muted bg-slate-50/55 px-4 py-2.5 text-[12px] dark:bg-white/[0.02]">
                <summary className="cursor-pointer font-semibold text-ds-ink">
                  高级大地归算：地面观测边长两化改正（归算至抵偿高程面 + 高斯投影面改化）
                </summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-4">
                  <label className="inline-flex items-center gap-2 font-medium text-ds-ink">
                    <input
                      type="checkbox"
                      checked={projEnabled}
                      onChange={(e) => setProjEnabled(e.target.checked)}
                      className="rounded border-ds-border text-accent"
                    />
                    <span>启用边长两化改正</span>
                  </label>
                  <label className="block text-[11px] text-ds-muted">
                    参考椭球
                    <select
                      value={projEllipsoid}
                      onChange={(e) => setProjEllipsoid(e.target.value as typeof projEllipsoid)}
                      className="mt-1 h-8 w-full rounded border border-ds-border bg-ds-card px-2 text-[12px] text-ds-ink"
                    >
                      <option value="CGCS2000">CGCS2000 国家大地坐标系</option>
                      <option value="XIAN80">1980 西安坐标系</option>
                      <option value="BEIJING54">1954 北京坐标系</option>
                      <option value="WGS84">WGS-84 椭球</option>
                    </select>
                  </label>
                  <label className="block text-[11px] text-ds-muted">
                    投影抵偿面高程 H₀ (m)
                    <input
                      value={projSurfaceHM}
                      onChange={(e) => setProjSurfaceHM(e.target.value)}
                      className="mt-1 h-8 w-full rounded border border-ds-border bg-ds-card px-2 tabular-nums text-[12px] text-ds-ink"
                    />
                  </label>
                  <label className="block text-[11px] text-ds-muted">
                    测区平均纬度 B (°)
                    <input
                      value={projLatDeg}
                      onChange={(e) => setProjLatDeg(e.target.value)}
                      className="mt-1 h-8 w-full rounded border border-ds-border bg-ds-card px-2 tabular-nums text-[12px] text-ds-ink"
                    />
                  </label>
                </div>
              </details>

              {/* High-Speed Rail Adjacent Section Overlap Tie & Zone-Change Dual-Projection Coordinates */}
              <details className="rounded-xl border border-indigo-200/75 bg-indigo-50/35 px-4 py-2.5 text-[12px] dark:border-indigo-500/25 dark:bg-indigo-500/[0.05]">
                <summary className="cursor-pointer font-semibold text-ds-ink">
                  {isHsrScenario
                    ? '高铁区段衔接与换带专项：相邻两测段重叠搭接检核（≥6对点 · 1~3对点约束平差）＆ 坐标换带重叠区（≥800m）双投影带两套坐标解算'
                    : '区段搭接与投影换带专项（可选）：相邻测段重叠点检核衔接约束平差 ＆ 双投影带两套坐标解算'}
                </summary>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ds-ink">1. 相邻前序测段重叠点检核与衔接约束平差</span>
                      <select
                        value={overlapTiePairs}
                        onChange={(e) => setOverlapTiePairs(Number(e.target.value))}
                        className="h-7 max-w-full min-w-0 rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px]"
                      >
                        <option value={1}>选取前段 1 对(2点) 衔接约束</option>
                        <option value={2}>选取前段 2 对(4点) 衔接约束(推荐)</option>
                        <option value={3}>选取前段 3 对(6点) 衔接约束</option>
                      </select>
                    </div>
                    <textarea
                      rows={3}
                      value={overlapTextDraft}
                      onChange={(e) => setOverlapTextDraft(e.target.value)}
                      placeholder="粘贴前一相邻测段重叠 CPIII 平差坐标/高程成果（.cor / .our / 点号,X,Y,H），自动检核是否满足 ≥6对(12点) 且 |ΔX|,|ΔY|≤3mm、|ΔH|≤2mm…"
                      className="w-full rounded-lg border border-ds-border-muted bg-ds-subtle p-2 font-mono text-[11.5px]"
                    />
                    {pkg?.sectionOverlapSummary ? (
                      <p className="rounded-lg bg-ds-subtle p-2 text-[11.5px] leading-5 text-ds-ink">
                        {pkg.sectionOverlapSummary.conclusionZh}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy || !overlapTextDraft.trim()}
                        onClick={() =>
                          void runConfigureRequest(
                            {
                              previousSectionOverlapText: overlapTextDraft,
                              overlapTiePairCount: overlapTiePairs,
                              applySectionOverlapTie: false,
                              autoAdjust: true
                            },
                            '已完成相邻两测段重叠 CPIII 点独立平差差值检核！',
                            3
                          )
                        }
                        className="rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11.5px] font-semibold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
                      >
                        先检核重叠点差值
                      </button>
                      <button
                        type="button"
                        disabled={busy || (!overlapTextDraft.trim() && !pkg?.sectionOverlapSummary)}
                        onClick={() =>
                          void runConfigureRequest(
                            {
                              ...(overlapTextDraft.trim() ? { previousSectionOverlapText: overlapTextDraft } : {}),
                              overlapTiePairCount: overlapTiePairs,
                              applySectionOverlapTie: true,
                              autoAdjust: true
                            },
                            `已启用前序测段 ${overlapTiePairs} 对重叠 CPIII 点联合本区段已知点完成衔接约束平差！`,
                            4
                          )
                        }
                        className="rounded-lg bg-accent px-3 py-1 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                      >
                        执行后一区段衔接约束平差 →
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card p-3">
                    <div className="font-semibold text-ds-ink">2. 投影换带重叠区（≥800m）双投影带两套坐标同步输出</div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        value={dualZone1Label}
                        onChange={(e) => setDualZone1Label(e.target.value)}
                        placeholder="第一投影带名称"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px]"
                      />
                      <input
                        value={dualZone2Label}
                        onChange={(e) => setDualZone2Label(e.target.value)}
                        placeholder="第二投影带名称"
                        className="h-7 rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px]"
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={dualZone2KnownText}
                      onChange={(e) => setDualZone2KnownText(e.target.value)}
                      placeholder="粘贴第二投影带下的联测已知点坐标（点号,X,Y），点击下方按钮同步解算并归档两套投影带 CPIII 坐标表…"
                      className="w-full rounded-lg border border-ds-border-muted bg-ds-subtle p-2 font-mono text-[11.5px]"
                    />
                    {pkg?.dualProjectionZoneSummary ? (
                      <p className="rounded-lg bg-emerald-50/90 p-2 text-[11.5px] text-emerald-950 dark:bg-emerald-500/15 dark:text-emerald-100">
                        {pkg.dualProjectionZoneSummary.summaryZh}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy || !dualZone2KnownText.trim()}
                      onClick={() =>
                        void runConfigureRequest(
                          {
                            dualProjectionZone: {
                              enabled: true,
                              zone1Label: dualZone1Label.trim() || '第一投影带',
                              zone2Label: dualZone2Label.trim() || '第二投影带',
                              zone2KnownPointsText: dualZone2KnownText
                            },
                            autoAdjust: true
                          },
                          '已同步解算换带重叠区第一投影带与第二投影带两套 CPIII 坐标并写入 05_控制点成果表！',
                          5
                        )
                      }
                      className="rounded-lg bg-accent px-3 py-1 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                    >
                      同步解算双投影带两套坐标成果
                    </button>
                  </div>
                </div>
              </details>

              {/* Plane Known Points Table */}
              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-slate-50/80 px-4 py-2.5 dark:bg-white/[0.03]">
                  <span className="text-[12.5px] font-semibold text-ds-ink">
                    平面起算控制点坐标表（严格遵循国内测量规范：X = 北坐标 Northing，Y = 东坐标 Easting，单位 m）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setKnownRows((prev) => [...prev, { rowKey: `manual-${Date.now()}`, id: '', x: '', y: '', height: '' }])
                    }
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                  >
                    <Plus className="h-3.5 w-3.5" /> 添加已知点
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-[660px] w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">控制点号</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">X 北坐标 (m)</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">Y 东坐标 (m)</th>
                        <th className="whitespace-nowrap px-3.5 py-2 font-medium">高程 H (m，可选联动高程网)</th>
                        <th className="w-12 px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {knownRows.map((row, idx) => (
                        <tr key={row.rowKey}>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.id}
                              placeholder="如 xjc04"
                              onChange={(e) => setKnownRows((cur) => cur.map((r, i) => (i === idx ? { ...r, id: e.target.value } : r)))}
                              className="h-8 w-36 rounded-md border border-ds-border-muted bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.x}
                              placeholder="如 345120.5210"
                              onChange={(e) => setKnownRows((cur) => cur.map((r, i) => (i === idx ? { ...r, x: e.target.value } : r)))}
                              className="h-8 w-40 rounded-md border border-ds-border-muted bg-ds-card px-2.5 tabular-nums text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.y}
                              placeholder="如 512340.1180"
                              onChange={(e) => setKnownRows((cur) => cur.map((r, i) => (i === idx ? { ...r, y: e.target.value } : r)))}
                              className="h-8 w-40 rounded-md border border-ds-border-muted bg-ds-card px-2.5 tabular-nums text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.height}
                              placeholder="可选"
                              onChange={(e) =>
                                setKnownRows((cur) => cur.map((r, i) => (i === idx ? { ...r, height: e.target.value } : r)))
                              }
                              className="h-8 w-32 rounded-md border border-ds-border-muted bg-ds-card px-2.5 tabular-nums text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() => setKnownRows((cur) => cur.filter((_, i) => i !== idx))}
                              className="rounded p-1 text-ds-faint hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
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
            </>
          ) : (
            /* Height / Leveling Datum & Weighting Controls */
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  高程起算基准模型
                  <select
                    value={heightDatumMode}
                    onChange={(e) => setHeightDatumMode(e.target.value as 'fixed' | 'minimum-constraint' | 'free')}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none"
                  >
                    <option value="fixed">固定已知水准点严密平差（≥1点）</option>
                    <option value="minimum-constraint">单点假定最小约束内符合平差</option>
                    <option value="free">重心基准秩亏自由水准网平差</option>
                  </select>
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  水准/高程定权模型
                  <select
                    value={heightWeightingMode}
                    onChange={(e) => setHeightWeightingMode(e.target.value as typeof heightWeightingMode)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none"
                  >
                    <option value="route-length-km">按测段路线长度定权 P = 1 / L(km)（输出 mm/√km）</option>
                    <option value="station-count">按测站数定权 P = 1 / n（山地/变形水准）</option>
                    <option value="prior-sigma">按先验中误差定权</option>
                  </select>
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  高程基准声明
                  <input
                    value={verticalDatum}
                    onChange={(e) => setVerticalDatum(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none"
                  />
                </label>
              </div>

              <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-slate-50/80 px-4 py-2.5 dark:bg-white/[0.03]">
                  <span className="text-[12.5px] font-semibold text-ds-ink">已知水准基点高程表（单位 m，支持 0.01 mm 级精度）</span>
                  <button
                    type="button"
                    onClick={() =>
                      setBenchmarkRows((prev) => [...prev, { rowKey: `bm-add-${Date.now()}`, id: '', height: '' }])
                    }
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink"
                  >
                    <Plus className="h-3.5 w-3.5" /> 添加已知水准点
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-[480px] w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3.5 py-2">水准点号 (BM)</th>
                        <th className="whitespace-nowrap px-3.5 py-2">已知高程 H (m)</th>
                        <th className="w-12 px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {benchmarkRows.map((row, idx) => (
                        <tr key={row.rowKey}>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.id}
                              placeholder="如 BM01"
                              onChange={(e) =>
                                setBenchmarkRows((cur) => cur.map((r, i) => (i === idx ? { ...r, id: e.target.value } : r)))
                              }
                              className="h-8 w-44 rounded-md border border-ds-border-muted bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5">
                            <input
                              value={row.height}
                              placeholder="如 12.54320"
                              onChange={(e) =>
                                setBenchmarkRows((cur) => cur.map((r, i) => (i === idx ? { ...r, height: e.target.value } : r)))
                              }
                              className="h-8 w-48 rounded-md border border-ds-border-muted bg-ds-card px-2.5 tabular-nums text-[12px] text-ds-ink outline-none focus:border-accent"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() => setBenchmarkRows((cur) => cur.filter((_, i) => i !== idx))}
                              className="rounded p-1 text-ds-faint hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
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
            </>
          )}

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-muted pt-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!runtimeReady || busy}
                onClick={() => void handleRunRigorousAdjustment('assumed-minimal')}
                data-testid="cpiii-run-assumed-trial"
                className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3.5 py-1.5 text-left text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>无外部已知点？一键运行最小约束内符合平差</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  sendContextualAiPrompt(
                    `我需要将起算控制点/水准基点配准到「${project.name}」（当前网端推荐联测点：${(pkg?.candidateControlPointIds ?? []).join('、') || '待识别'}）。如果我把已知点坐标文本直接发给你，请帮我解析并配置固定约束平差，同时检核起算点兼容性。`,
                    'step3-datum-assistant'
                  )
                }
                className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-1.5 text-left text-[12px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>让 Survey AI 协助录入/核查起算基准</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!runtimeReady || busy}
              onClick={() => void handleRunRigorousAdjustment()}
              data-testid="dual-run-rigorous-adjust"
              className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-lg bg-accent px-5 py-1.5 text-left text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Play className="h-4 w-4 shrink-0" />}
              <span>保存基准参数并执行严密平差解算</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* ==================== STEP 4: RIGOROUS ADJUSTMENT, PRECISION & AI DIAGNOSTICS ==================== */}
      {step === 4 ? (
        <div className="engineering-studio-card p-5 space-y-4">
          {/* AI Chief-Engineer Smart Diagnostics Panel */}
          {pkg?.smartDiagnostics ? (
            <div
              className="rounded-xl border border-indigo-200/85 bg-indigo-50/55 p-4 space-y-3 dark:border-indigo-500/30 dark:bg-indigo-500/10"
              data-testid="survey-smart-diagnostics-panel"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    <Sparkles className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-[13.5px] font-semibold text-ds-ink">AI 测量总工智能诊断中心</h4>
                      <span className="rounded-md border border-indigo-300/70 bg-ds-card px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:text-indigo-200">
                        100% 确定性数值仿真驱动 · 辅助复核草稿
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] leading-5 text-ds-ink/90">{pkg.smartDiagnostics.chiefEngineerSummaryZh}</p>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="ai-send-to-survey-ai"
                  onClick={handleSendDiagnosticsToAi}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[11.5px] font-semibold text-white shadow-2xs transition hover:brightness-105"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>发送至 Survey AI 出具专业诊断意见</span>
                </button>
              </div>

              {/* Leave-One-Out Gross Error Isolation Cards (scoped to active domain) */}
              {pkg.smartDiagnostics.outlierSimulations.some((c) => c.networkDomain === domain) ? (
                <div className="space-y-2">
                  <p className="text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                    粗差逐一剥离数值仿真（Leave-One-Out Gross-Error Isolation）：
                  </p>
                  {pkg.smartDiagnostics.outlierSimulations
                    .filter((c) => c.networkDomain === domain)
                    .map((cand) => (
                      <div
                        key={cand.observationId}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200/90 bg-ds-card px-3.5 py-2.5 text-[12px] shadow-2xs dark:border-rose-500/30"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-ds-ink">{cand.actionSummaryZh}</p>
                          <p className="mt-0.5 text-[11.5px] text-rose-700 dark:text-rose-300">
                            残差 {cand.residualDisplay} · |w| = {cand.baardaW.toFixed(2)} · r_i = {cand.redundancy.toFixed(2)} ·{' '}
                            {cand.suspectedFieldCauseZh}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          data-testid={`ai-strip-outlier-${cand.observationId}`}
                          onClick={() => void handleToggleDisableObservation(cand.observationId, true)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-rose-600 px-3 text-[11.5px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          <span>一键剥离该粗差并重算</span>
                        </button>
                      </div>
                    ))}
                </div>
              ) : null}

              {/* Disabled Observations Restore Strip */}
              {disabledObsSet.size > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300/70 bg-amber-50/90 px-3 py-2 text-[11.5px] text-amber-950 dark:bg-amber-500/15 dark:text-amber-100">
                  <span>当前已剥离禁用 {disabledObsSet.size} 条粗差观测：{[...disabledObsSet].join('、')}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {[...disabledObsSet].map((oid) => (
                      <button
                        key={oid}
                        type="button"
                        onClick={() => void handleToggleDisableObservation(oid, false)}
                        className="rounded border border-amber-300/70 bg-white px-2 py-0.5 font-semibold text-amber-900 shadow-2xs hover:bg-amber-50 dark:border-amber-400/40 dark:bg-amber-500/20 dark:text-amber-100 dark:hover:bg-amber-500/30"
                      >
                        恢复 {oid}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Datum / Benchmark Stability Cards (GB 50911, scoped to active domain) */}
              {pkg.smartDiagnostics.datumStability.some((d) => d.networkDomain === domain && d.status !== 'stable') ? (
                <div className="space-y-2">
                  <p className="text-[11.5px] font-semibold text-amber-900 dark:text-amber-200">
                    起算控制点 / 水准基点稳定性松弛检核（GB 50911 2√2·m₀ 准则）：
                  </p>
                  {pkg.smartDiagnostics.datumStability
                    .filter((d) => d.networkDomain === domain && d.status !== 'stable')
                    .map((item) => (
                      <div
                        key={`${item.networkDomain}-${item.pointId}`}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300/80 bg-ds-card px-3.5 py-2.5 text-[12px]"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="mr-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                            {item.statusLabelZh}
                          </span>
                          <strong className="font-mono text-ds-ink">{item.pointId}</strong>
                          <span className="ml-2 text-ds-muted">{item.adviceZh}</span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          data-testid={`ai-relax-datum-${item.pointId}`}
                          onClick={() => void handleToggleRelaxPoint(item.pointId, true)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-amber-600 px-3 text-[11.5px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          <span>转为待定点松弛重算</span>
                        </button>
                      </div>
                    ))}
                </div>
              ) : null}

              {/* Weak Redundancy / Geometry Findings */}
              {pkg.smartDiagnostics.weakZones.length > 0 ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {pkg.smartDiagnostics.weakZones.map((wz, idx) => (
                    <div key={idx} className="rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2 text-[11.5px]">
                      <p className="font-semibold text-ds-ink">网形强度提示：{wz.targetLabel}</p>
                      <p className="mt-0.5 text-ds-muted">{wz.detailZh}</p>
                      <p className="mt-0.5 text-indigo-700 dark:text-indigo-300">{wz.optimizationSuggestionZh}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* ==================== 4A. PLANE DOMAIN RESULTS ==================== */}
          {domain === 'plane' && solvedPlane ? (
            <>
              {solvedPlane.datumMode !== 'fixed' ? (
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-sky-200/85 bg-sky-50/80 px-4 py-2.5 text-[12px] text-sky-950 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-100">
                  <span>
                    <strong>已自动完成内符合严密平差：</strong>
                    {(pkg?.planeKnownPoints?.length ?? pkg?.knownPoints.length ?? 0) === 0
                      ? '当前尚未输入外部绝对坐标已知点，'
                      : `当前已启用 ${pkg?.planeKnownPoints?.length ?? pkg?.knownPoints.length ?? 0} 个起算参考点（尚未形成多点固定约束），`}
                    系统已按「
                    {solvedPlane.datumMode === 'free' ? '重心基准秩亏自由网' : '最小约束内符合基准'}
                    」自动完成整网最小二乘严密解算（可直接检核观测残差、点位误差椭圆与相邻相对精度）。如需输出施工绝对坐标，可在第三步补充多点已知坐标一键升级。
                  </span>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-lg border border-sky-300 bg-white px-2.5 text-[11.5px] font-semibold text-sky-800 hover:bg-sky-100 dark:border-sky-400/40 dark:bg-sky-500/20 dark:text-sky-100 dark:hover:bg-sky-500/30"
                  >
                    去补充外部已知点 →
                  </button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-[14.5px] font-semibold text-ds-ink">
                    平面控制网严密最小二乘平差成果（
                    {solvedPlane.datumMode === 'fixed'
                      ? '固定已知点约束'
                      : solvedPlane.datumMode === 'free'
                        ? '重心基准秩亏自由网'
                        : '最小约束内符合'}
                    {solvedPlane.hvceEnabled ? ' · Helmert HVCE 自动定权' : ''}
                    {solvedPlane.robustIgg3Enabled ? ' · IGG III 抗差' : ''}）
                  </h3>
                  <p className="mt-0.5 text-[12px] text-ds-muted">
                    定权参数：方向 ±{solvedPlane.directionSigmaArcSecUsed.toFixed(2)}″ · 测距 ±({solvedPlane.distanceFixedMmUsed.toFixed(2)}mm +{' '}
                    {solvedPlane.distancePpmUsed.toFixed(2)}ppm)
                    {solvedPlane.freeComparison
                      ? ` · 约束/自由网 σ₀ 比值 = ${solvedPlane.freeComparison.sigma0RatioFixedToFree.toFixed(2)}（${solvedPlane.freeComparison.datumCompatible ? '外部起算点兼容' : '起算点存在尺度/方位扭曲'}）`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>查看 CAD 网图 (.dxf) 与五级归档成果</span>
                </button>
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-3">
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">验后单位权中误差 σ₀</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-ds-ink xl:text-[18px]">±{solvedPlane.sigma0.toFixed(4)}</p>
                  <span className="block truncate text-[11px] text-ds-faint">迭代 {solvedPlane.iterations} 次收敛</span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">多余观测数 (自由度 f)</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-ds-ink xl:text-[18px]">{solvedPlane.degreesOfFreedom}</p>
                  <span className="block truncate text-[11px] text-ds-faint">
                    n={solvedPlane.observationCount} / u={solvedPlane.unknownParameterCount}
                  </span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">最弱点点位中误差 Mp</span>
                  <p
                    className={`mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums xl:text-[18px] ${
                      solvedPlane.weakestPoint?.passed !== false ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    ±{solvedPlane.weakestPoint?.mpMm.toFixed(2) ?? '0.00'} mm
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">点号：{solvedPlane.weakestPoint?.id ?? '—'}</span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">最弱边相对中误差</span>
                  <p
                    className={`mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums xl:text-[18px] ${
                      solvedPlane.weakestRelativeEdge?.passed !== false ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    1 : {solvedPlane.weakestRelativeEdge?.denom ?? '—'}
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">
                    {solvedPlane.weakestRelativeEdge
                      ? `${solvedPlane.weakestRelativeEdge.from}—${solvedPlane.weakestRelativeEdge.to}`
                      : '边长相对精度'}
                  </span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">相邻点最大相对中误差</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-ds-ink xl:text-[18px]">
                    ±{solvedPlane.weakestAdjacentPair?.mdpMm.toFixed(2) ?? '0.00'} mm
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">
                    Baarda 超限：{solvedPlane.outlierCount} 条
                  </span>
                </div>
              </div>

              <PlaneNetworkDiagram
                points={diagramPoints}
                edges={diagramEdges}
                candidateIds={candidateIdSet}
                ellipsesById={ellipsesById}
                observationResiduals={solvedPlane.observations}
                showEllipses
                isHsrCpiii={isHsrScenario}
              />

              <RelativePrecisionProfileChart
                relativeEdges={solvedPlane.relativeEdges}
                stationIds={
                  new Set(solvedPlane.points.filter((p) => p.role === 'station').map((p) => p.id))
                }
                limitMm={solvedPlane.weakestAdjacentPair?.limitMm ?? 1.0}
                isHsrCpiii={isHsrScenario}
              />

              {/* Sub-tabs */}
              <div className="flex flex-wrap items-center gap-1.5 border-b border-ds-border-muted pb-2.5">
                {(
                  [
                    ['coords', `控制点坐标与误差椭圆 (${solvedPlane.points.length})`],
                    ['edges', `相邻边长与相对精度 1:T (${solvedPlane.relativeEdges.length})`],
                    ['stations', `测站定向角成果 (${solvedPlane.stationOrientations.length})`],
                    ['residuals', `观测残差与可靠性 r_i / |w_i| / MDB (${solvedPlane.observations.length})`]
                  ] as const
                ).map(([tabKey, label]) => (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setPlaneResultTab(tabKey)}
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                      planeResultTab === tabKey
                        ? 'bg-accent text-white shadow-2xs'
                        : 'border border-ds-border-muted bg-ds-card text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {planeResultTab === 'coords' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[820px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3.5 py-2.5">点号</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">属性</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">X 北坐标 (m)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">Y 东坐标 (m)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">Mx (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">My (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">Mp (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">长半轴 E (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">短半轴 F (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">主轴方位 (°)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedPlane.points.map((pt) => (
                          <tr key={pt.id} className="hover:bg-slate-50/60 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono font-semibold text-ds-ink">{pt.id}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 text-[11px]">
                              {pt.isFixed ? (
                                <span className="inline-flex whitespace-nowrap rounded bg-rose-500/12 px-2 py-0.5 font-semibold text-rose-700 dark:text-rose-300">
                                  已知起算点
                                </span>
                              ) : pt.role === 'station' ? (
                                <span className="inline-flex whitespace-nowrap rounded bg-amber-500/12 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-300">
                                  测站点
                                </span>
                              ) : (
                                <span className="inline-flex whitespace-nowrap rounded bg-sky-500/12 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300">
                                  待定点
                                </span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-medium text-ds-ink">{pt.x.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-medium text-ds-ink">{pt.y.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">{pt.isFixed ? '0.00' : pt.mxMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">{pt.isFixed ? '0.00' : pt.myMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold text-ds-ink">
                              {pt.isFixed ? '0.00' : pt.mpMm.toFixed(2)}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">
                              {pt.isFixed ? '0.00' : pt.ellipseMajorMm.toFixed(2)}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">
                              {pt.isFixed ? '0.00' : pt.ellipseMinorMm.toFixed(2)}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">
                              {pt.isFixed ? '—' : `${pt.ellipseAzimuthDeg.toFixed(1)}°`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {planeResultTab === 'edges' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[780px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3.5 py-2.5">起点</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">终点</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">平差边长 S (m)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">坐标方位角</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">相邻相对中误差 M_ΔP (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">边长中误差 m_S (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">边长相对精度 (1:T)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">方位角中误差 m_α (″)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedPlane.relativeEdges.map((edge) => (
                          <tr key={`${edge.from}-${edge.to}`} className="hover:bg-slate-50/60 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono font-semibold">{edge.from}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono font-semibold">{edge.to}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{edge.distanceM.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono text-[11.5px]">{edge.azimuthDms}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold">±{edge.mdpMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">±{edge.msMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold text-accent">1 : {edge.relativePrecisionDenom}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">±{edge.mAlphaArcSec.toFixed(2)}″</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {planeResultTab === 'stations' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[520px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3.5 py-2.5">测站号</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">定向角平差值 Z₀</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">定向角中误差 m_Z (″)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedPlane.stationOrientations.map((so) => (
                          <tr key={so.stationId}>
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono font-semibold">{so.stationId}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono">{so.orientationDms}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">±{so.sigmaArcSec.toFixed(2)}″</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {planeResultTab === 'residuals' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[840px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3 py-2.5">测站</th>
                          <th className="whitespace-nowrap px-3 py-2.5">目标</th>
                          <th className="whitespace-nowrap px-3 py-2.5">类型</th>
                          <th className="whitespace-nowrap px-3 py-2.5">观测值</th>
                          <th className="whitespace-nowrap px-3 py-2.5">平差残差 v</th>
                          <th className="whitespace-nowrap px-3 py-2.5">多余观测 r_i</th>
                          <th className="whitespace-nowrap px-3 py-2.5">Baarda |w_i|</th>
                          <th className="whitespace-nowrap px-3 py-2.5">可发现粗差 MDB</th>
                          <th className="whitespace-nowrap px-3 py-2.5">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedPlane.observations.map((obs) => (
                          <tr key={obs.id} className={obs.outlier ? 'bg-rose-50/60 dark:bg-rose-500/10' : ''}>
                            <td className="whitespace-nowrap px-3 py-2 font-mono">{obs.station}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono">{obs.target}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-ds-muted">
                              {obs.type === 'direction' ? '水平方向' : obs.type === 'distance' ? '水平距离' : obs.type === 'angle' ? '水平角' : '方位角'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11.5px]">
                              {obs.unit === 'mm' ? `${obs.observedValue.toFixed(5)} m` : formatDmsRad(obs.observedValue)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums font-medium">
                              {obs.residual.toFixed(2)} {obs.unit === 'mm' ? 'mm' : '″'}
                              {obs.residualLimit !== undefined ? (
                                <span
                                  className={`ml-1.5 inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] ${
                                    obs.residualPassed !== false
                                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-rose-500/15 font-bold text-rose-700 dark:text-rose-300'
                                  }`}
                                >
                                  ≤{obs.residualLimit}
                                </span>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{obs.redundancy.toFixed(3)}</td>
                            <td className={`whitespace-nowrap px-3 py-2 tabular-nums font-semibold ${obs.outlier ? 'text-rose-700 dark:text-rose-300' : ''}`}>
                              {obs.baardaW.toFixed(2)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ds-muted">
                              {obs.mdb.toFixed(2)} {obs.unit === 'mm' ? 'mm' : '″'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <button
                                type="button"
                                onClick={() => void handleToggleDisableObservation(obs.id, true)}
                                className="whitespace-nowrap rounded border border-ds-border-muted px-2 py-0.5 text-[11px] text-ds-muted hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-300"
                              >
                                禁用重算
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </>
          ) : domain === 'height' && solvedHeight ? (
            /* ==================== 4B. HEIGHT / LEVELING DOMAIN RESULTS ==================== */
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-[14.5px] font-semibold text-ds-ink">
                    高程 / 水准控制网严密最小二乘平差成果（
                    {solvedHeight.weightingMode === 'route-length-km'
                      ? '按路线长度定权 P=1/L(km)'
                      : solvedHeight.weightingMode === 'station-count'
                        ? '按测站数定权 P=1/n'
                        : '按先验中误差定权'}
                    ）
                  </h3>
                  <p className="mt-0.5 text-[12px] text-ds-muted">
                    路线总长 {solvedHeight.totalRouteLengthKm.toFixed(3)} km · 总站数 {solvedHeight.totalStationCount} 站 · 高程成果精确至 0.01 mm（5 位小数）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>查看科傻 .ou1 / DXF 网图与五级成果包</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">每公里高差全中误差 μ</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-accent xl:text-[18px]">
                    ±{solvedHeight.unitWeightMuMm.toFixed(3)} {solvedHeight.unitWeightLabel}
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">自由度 f = {solvedHeight.degreesOfFreedom}</span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">往返每公里偶然中误差 M_Δ</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-ds-ink xl:text-[18px]">
                    {solvedHeight.accidentalPerKmMm !== null ? `±${solvedHeight.accidentalPerKmMm.toFixed(3)} mm/√km` : '单程闭合网'}
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">共 {solvedHeight.observationCount} 个测段</span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">最弱点高程中误差 M_H</span>
                  <p
                    className={`mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums xl:text-[18px] ${
                      solvedHeight.weakestPoint?.passed !== false ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    ±{solvedHeight.weakestPoint?.mhMm.toFixed(2) ?? '0.00'} mm
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">点号：{solvedHeight.weakestPoint?.id ?? '—'}</span>
                </div>
                <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2.5">
                  <span className="block truncate text-[11px] text-ds-muted">水准路线总长 / 闭合环</span>
                  <p className="mt-1 whitespace-nowrap text-[17px] font-semibold tabular-nums text-ds-ink xl:text-[18px]">
                    {solvedHeight.totalRouteLengthKm.toFixed(3)} km
                  </p>
                  <span className="block truncate text-[11px] text-ds-faint">检核 {solvedHeight.closures.length} 条路线/闭合环</span>
                </div>
              </div>

              <LevelingNetworkDiagram points={solvedHeight.points} observations={solvedHeight.observations} />

              <div className="flex flex-wrap items-center gap-1.5 border-b border-ds-border-muted pb-2.5">
                {(
                  [
                    ['elevations', `高程控制点平差成果表 (${solvedHeight.points.length})`],
                    ['sections', `测段平差残差与可靠性 r_i / |w_i| (${solvedHeight.observations.length})`],
                    ['closures', `水准闭合环与附合路线表 (${solvedHeight.closures.length})`]
                  ] as const
                ).map(([tk, label]) => (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => setHeightResultTab(tk)}
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                      heightResultTab === tk
                        ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                        : 'border border-ds-border-muted bg-ds-card text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {heightResultTab === 'elevations' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[680px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3.5 py-2.5">点号</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">点位属性</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">概算高程 H⁰ (m)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">严密平差高程 H (m)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">平差改正数 dH (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">高程中误差 M_H (mm)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedHeight.points.map((pt) => (
                          <tr key={pt.id}>
                            <td className="whitespace-nowrap px-3.5 py-2 font-mono font-semibold text-ds-ink">{pt.id}</td>
                            <td className="whitespace-nowrap px-3.5 py-2">
                              {pt.isFixed ? (
                                <span className="inline-flex whitespace-nowrap rounded bg-rose-500/12 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                                  已知水准点
                                </span>
                              ) : (
                                <span className="inline-flex whitespace-nowrap rounded bg-teal-500/12 px-2 py-0.5 text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                                  待定高程点
                                </span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums text-ds-muted">{pt.approxH.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold text-ds-ink">{pt.height.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{pt.dhMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold">
                              {pt.isFixed ? '0.00' : `±${pt.mhMm.toFixed(2)}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {heightResultTab === 'sections' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[820px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3 py-2.5">起点</th>
                          <th className="whitespace-nowrap px-3 py-2.5">终点</th>
                          <th className="whitespace-nowrap px-3 py-2.5">观测高差 (m)</th>
                          <th className="whitespace-nowrap px-3 py-2.5">平差高差 (m)</th>
                          <th className="whitespace-nowrap px-3 py-2.5">改正数 v (mm)</th>
                          <th className="whitespace-nowrap px-3 py-2.5">路线长 (km)</th>
                          <th className="whitespace-nowrap px-3 py-2.5">多余观测 r_i</th>
                          <th className="whitespace-nowrap px-3 py-2.5">Baarda |w_i|</th>
                          <th className="whitespace-nowrap px-3 py-2.5">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedHeight.observations.map((ho) => (
                          <tr key={ho.id} className={ho.outlier ? 'bg-rose-50/60 dark:bg-rose-500/10' : ''}>
                            <td className="whitespace-nowrap px-3 py-2 font-mono">{ho.from}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono">{ho.to}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{ho.observedDhM.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums font-medium">{ho.adjustedDhM.toFixed(5)}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums font-semibold">{ho.residualMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{ho.routeLengthKm.toFixed(3)}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{ho.redundancy.toFixed(3)}</td>
                            <td className={`whitespace-nowrap px-3 py-2 tabular-nums font-semibold ${ho.outlier ? 'text-rose-700 dark:text-rose-300' : ''}`}>
                              {ho.baardaW.toFixed(2)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <button
                                type="button"
                                onClick={() => void handleToggleDisableObservation(ho.id, true)}
                                className="whitespace-nowrap rounded border border-ds-border-muted px-2 py-0.5 text-[11px] text-ds-muted hover:border-rose-400 hover:text-rose-600 dark:hover:text-rose-300"
                              >
                                禁用重算
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {heightResultTab === 'closures' ? (
                <div className="overflow-hidden rounded-xl border border-ds-border-muted">
                  <div className="overflow-x-auto">
                    <table className="min-w-[660px] w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="whitespace-nowrap px-3.5 py-2.5">水准路线 / 闭合环</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">长度 (km)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">站数</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">实测闭合差 (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">规范限差 (mm)</th>
                          <th className="whitespace-nowrap px-3.5 py-2.5">结论</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {solvedHeight.closures.map((hc) => (
                          <tr key={hc.id}>
                            <td className="whitespace-nowrap px-3.5 py-2 font-medium">{hc.label}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{hc.lengthKm.toFixed(3)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{hc.stationCount}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums font-semibold">{hc.closureMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">±{hc.limitMm.toFixed(2)}</td>
                            <td className="whitespace-nowrap px-3.5 py-2">
                              <span
                                className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                  hc.passed
                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                }`}
                              >
                                {hc.passed ? '合格' : '超限'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="py-10 text-center">
              <p className="text-[14px] font-semibold text-ds-ink">
                当前「{domain === 'plane' ? '平面控制网' : '高程/水准控制网'}」尚未生成平差结果
              </p>
              <p className="mt-1 text-[12px] text-ds-muted">
                请前往第一步导入/录入观测数据，或在第三步确认起算控制点/水准点后运行严密平差。
              </p>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="mt-4 inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white"
              >
                <span>前往配置基准并计算</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* ==================== STEP 5: 5-FOLDER DELIVERABLE ARCHIVE ==================== */}
      {step === 5 ? (
        <div className="engineering-studio-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-semibold text-ds-ink">
                第五步：标准平差/评估报告生成与五级工程成果归档
              </h3>
              <p className="mt-0.5 text-[12px] text-ds-muted">
                {isHsrScenario
                  ? '覆盖「建网测量 / 复测测量」与「测量单位技术总结 / 评估单位第三方独立评估」全流程标准报告（Word/PDF/MD），并同步输出标准 CPIII 网形图、CAD .dxf、科傻与铁路 .cor/.our 成果至 '
                  : '覆盖「建网测量 / 复测测量」与「测量单位技术总结 / 评估单位第三方独立评估」全流程标准报告（Word/PDF/MD），并同步输出控制网网形图、CAD .dxf、科傻平差文件与 Excel/CSV 成果表至 '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-ds-ink dark:bg-white/10">
                  {pkg?.archiveRootRelativePath || project.name}/
                </code>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  sendContextualAiPrompt(
                    `请基于当前「${project.name}」五级归档成果包中的确定性平差指标，编写一份正式的《控制网测量内业严密平差技术总结报告》（包含工程概况、作业依据、外业多测回检核评价、严密平差数学模型与定权参数、点位与相对精度评定结论、签认栏占位，并标注“AI辅助审阅草稿，须经专业工程师复核签认”）。`,
                    'step5-tech-report'
                  )
                }
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50/85 px-3.5 text-[12px] font-semibold text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>让 Survey AI 辅助审校报告</span>
              </button>
              {pkg?.archiveRootRelativePath ? (
                <button
                  type="button"
                  onClick={() => void revealGeneratedWorkspaceFile({ workspaceRoot, path: pkg.archiveRootRelativePath! })}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>在访达中打开工程总目录</span>
                </button>
              ) : null}
              <button
                type="button"
                disabled={!runtimeReady || busy || !pkg}
                onClick={() => void handleExportSync()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>同步刷新五级成果包</span>
              </button>
            </div>
          </div>

          {pkg ? (
            <StandardReportCenterCard
              projectName={project.name}
              pkg={pkg}
              busy={busy}
              runtimeReady={runtimeReady}
              isHsrCpiii={isHsrScenario}
              onGenerateStandardReport={async ({
                reportProfile,
                referenceComparisonText,
                clearReferenceComparison,
                applyHomogeneousRemeasureUpdate,
                openPreviewFormat
              }) => {
                const roleLabel =
                  reportProfile.reportRole === 'assessment-unit' ? '第三方独立评估报告' : '测量技术总结报告'
                const stageLabel =
                  reportProfile.surveyStage === 're-measurement' ? '复测测量' : '建网初测'
                const res = await runConfigureRequest(
                  {
                    reportProfile,
                    ...(referenceComparisonText ? { referenceComparisonText } : {}),
                    ...(clearReferenceComparison ? { clearReferenceComparison: true } : {}),
                    ...(applyHomogeneousRemeasureUpdate ? { applyHomogeneousRemeasureUpdate: true } : {}),
                    autoAdjust: true
                  },
                  `已按「${stageLabel} × ${roleLabel}」生成标准 Word / PDF / Markdown 报告并更新五级归档！`,
                  5
                )
                const updatedFiles = res?.package?.archiveFiles ?? []
                if (openPreviewFormat && updatedFiles.length > 0) {
                  const ext = `.${openPreviewFormat}`
                  const targetReport =
                    updatedFiles.find(
                      (f) =>
                        f.category === '04_严密平差报告' &&
                        f.fileName.endsWith(ext) &&
                        !f.fileName.startsWith('控制网严密平差')
                    ) ??
                    updatedFiles.find(
                      (f) => f.category === '04_严密平差报告' && f.fileName.endsWith(ext)
                    )
                  if (targetReport) {
                    previewWorkspaceFile({ workspaceRoot, path: targetReport.relativePath })
                  }
                }
              }}
              onPreviewArchiveFile={(relPath) => previewWorkspaceFile({ workspaceRoot, path: relPath })}
              onAskAiReview={(promptText) => sendContextualAiPrompt(promptText, 'step5-standard-report')}
            />
          ) : null}

          <div className="grid gap-3.5">
            {ARCHIVE_CATEGORIES.map((cat) => {
              const files = filesByCategory.get(cat.id) ?? []
              return (
                <div key={cat.id} className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-slate-50/75 px-4 py-2.5 dark:bg-white/[0.03]">
                    <div className="flex items-center gap-2">
                      <FolderOpen className="h-4 w-4 text-accent" />
                      <span className="font-mono text-[12.5px] font-semibold text-ds-ink">{cat.titleZh}</span>
                      <span className="text-[11.5px] text-ds-muted">— {cat.descZh}</span>
                    </div>
                    <span className="rounded-md bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-ds-muted dark:bg-white/10">
                      {files.length} 个文件
                    </span>
                  </div>
                  {files.length > 0 ? (
                    <div className="divide-y divide-ds-border-muted/60">
                      {files.map((file) => (
                        <div
                          key={file.relativePath}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[12px] hover:bg-slate-50/60 dark:hover:bg-white/[0.02]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-ds-muted" />
                            <span className="truncate font-medium text-ds-ink">{file.fileName}</span>
                            <span className="shrink-0 tabular-nums text-[11px] text-ds-faint">
                              ({formatByteSize(file.sizeBytes)})
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => previewWorkspaceFile({ workspaceRoot, path: file.relativePath })}
                              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border-muted px-2 text-[11px] font-medium text-accent hover:bg-accent/5"
                            >
                              <Eye className="h-3 w-3" /> 预览
                            </button>
                            <button
                              type="button"
                              onClick={() => void openGeneratedWorkspaceFile({ workspaceRoot, path: file.relativePath })}
                              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border-muted px-2 text-[11px] font-medium text-ds-ink hover:bg-ds-hover"
                            >
                              打开
                            </button>
                            <button
                              type="button"
                              onClick={() => void revealGeneratedWorkspaceFile({ workspaceRoot, path: file.relativePath })}
                              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border-muted px-2 text-[11px] text-ds-muted hover:text-ds-ink"
                            >
                              目录定位
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void saveGeneratedWorkspaceFileAs({
                                  workspaceRoot,
                                  sourcePath: file.relativePath,
                                  suggestedName: file.fileName
                                })
                              }
                              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-accent px-2.5 text-[11.5px] font-semibold text-white transition hover:brightness-105"
                            >
                              <Download className="h-3 w-3" /> 另存为
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="px-4 py-3 text-[11.5px] text-ds-faint">完成严密平差计算后自动生成本目录成果文件。</p>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function StationCheckRowGroup({
  station,
  expanded,
  onToggle
}: {
  station: ControlPackageView['stationChecks'][number]
  expanded: boolean
  onToggle: () => void
}): ReactElement {
  return (
    <>
      <tr onClick={onToggle} className="cursor-pointer transition hover:bg-slate-50/75 dark:hover:bg-white/[0.03]">
        <td className="whitespace-nowrap px-3 py-2.5 text-ds-muted">
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-ds-ink">
          {station.stationId}
          <span className="ml-1.5 font-sans text-[11px] font-normal text-ds-faint">({station.fileName})</span>
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-muted">
          {station.observedRounds} 测回 · {station.observedDirections} 方向
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-ds-ink">{station.zeroTargetId}</td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{station.maxHalfRoundZeroClosureArcSec.toFixed(2)}″</td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{station.maxTwoCSpreadArcSec.toFixed(2)}″</td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{station.maxIndexSpreadArcSec.toFixed(2)}″</td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{station.maxDirectionSpreadArcSec.toFixed(2)}″</td>
        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{station.maxDistanceSpreadMm.toFixed(2)} mm</td>
        <td className="whitespace-nowrap px-3 py-2.5">
          {station.passed ? (
            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-3 w-3 shrink-0" /> 合格
            </span>
          ) : (
            <span
              title={station.exceededChecks.join('；')}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" /> 超限待核
            </span>
          )}
        </td>
      </tr>
      {expanded ? (
        <tr className="bg-slate-50/70 dark:bg-white/[0.015]">
          <td colSpan={10} className="px-6 py-3">
            <div className="overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card">
              <table className="min-w-[740px] w-full text-left text-[12px]">
                <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">照准点号</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">测回数</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">归零方向中数</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">平距中数 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">斜距中数 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">高差中数 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">平均 2C (″)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">测回方向较差 (″)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">测回平距较差 (mm)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-border-muted/50">
                  {station.targets.map((t) => (
                    <tr key={t.targetId}>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono font-semibold text-ds-ink">
                        {t.targetId}
                        {t.isZeroDirection ? (
                          <span className="ml-1.5 inline-flex whitespace-nowrap rounded bg-accent/12 px-1.5 py-0.5 text-[11px] font-sans text-accent">
                            零方向
                          </span>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-muted">{t.roundsObserved}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-ds-ink">{t.meanDirectionDisplayDms}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">{t.meanHorizontalDistanceM.toFixed(5)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-muted">{t.meanSlopeDistanceM.toFixed(5)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-muted">{t.meanHeightDiffM.toFixed(5)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-muted">{t.meanTwoCArcSec.toFixed(2)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">{t.directionSpreadArcSec.toFixed(2)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">{t.horizontalDistanceSpreadMm.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}

type LevelingFileQcItem = NonNullable<ControlPackageView['levelingFileChecks']>[number]
type LevelingStationQcItem = LevelingFileQcItem['stations'][number] & {
  backsightReadingDiffMm?: number
  foresightReadingDiffMm?: number
}

function LevelingFileQcRowGroup({
  fileQc,
  expanded,
  onToggle
}: {
  fileQc: LevelingFileQcItem
  expanded: boolean
  onToggle: () => void
}): ReactElement {
  const stations = (fileQc.stations ?? []) as LevelingStationQcItem[]
  const hasStations = stations.length > 0
  return (
    <>
      <tr
        onClick={hasStations ? onToggle : undefined}
        className={hasStations ? 'cursor-pointer transition hover:bg-slate-50/75 dark:hover:bg-white/[0.03]' : undefined}
      >
        <td className="whitespace-nowrap px-2.5 py-2 text-ds-muted">
          {hasStations ? (
            expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />
          ) : null}
        </td>
        <td className="whitespace-nowrap px-3.5 py-2 font-mono font-medium text-ds-ink">{fileQc.fileName}</td>
        <td className="whitespace-nowrap px-3.5 py-2 text-ds-muted">{fileQc.instrumentType}</td>
        <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">
          {fileQc.passedStationCount} / {fileQc.stationCount}
        </td>
        <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{fileQc.totalRouteLengthKm.toFixed(3)} km</td>
        <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{fileQc.maxSightLengthM.toFixed(2)} m</td>
        <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{fileQc.maxSightImbalanceM.toFixed(2)} m</td>
        <td className="whitespace-nowrap px-3.5 py-2 tabular-nums">{fileQc.maxCumulativeImbalanceM.toFixed(2)} m</td>
        <td className="whitespace-nowrap px-3.5 py-2">
          <span
            className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${
              fileQc.passed
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
            }`}
          >
            {fileQc.passed ? '合格' : '部分超限'}
          </span>
        </td>
      </tr>
      {expanded && hasStations ? (
        <tr className="bg-slate-50/70 dark:bg-white/[0.015]">
          <td colSpan={9} className="px-5 py-3">
            <div
              data-testid="leveling-station-qc-table"
              className="overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card"
            >
              <table className="min-w-[780px] w-full text-left text-[11.5px]">
                <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11px] text-ds-muted">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">测站</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">后视 → 前视</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">观测模式</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">后/前视距 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">前后视距差 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">累计视距差 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">后/前视读数差 (mm)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">高差较差 (mm)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">测站高差 (m)</th>
                    <th className="whitespace-nowrap px-3 py-1.5 font-medium">结论</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-border-muted/50">
                  {stations.map((st) => {
                    const readingDiffText =
                      st.backsightReadingDiffMm !== undefined || st.foresightReadingDiffMm !== undefined
                        ? `${st.backsightReadingDiffMm !== undefined ? st.backsightReadingDiffMm.toFixed(2) : '—'} / ${
                            st.foresightReadingDiffMm !== undefined ? st.foresightReadingDiffMm.toFixed(2) : '—'
                          }`
                        : '—'
                    return (
                      <tr key={`${fileQc.fileName}-st-${st.stationIndex}`}>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-ds-muted">#{st.stationIndex}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono font-semibold text-ds-ink">
                          {st.backsightId} → {st.foresightId}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-ds-muted">{st.mode}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">
                          {st.backsightDistM.toFixed(2)} / {st.foresightDistM.toFixed(2)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">
                          {st.sightImbalanceM >= 0 ? `+${st.sightImbalanceM.toFixed(2)}` : st.sightImbalanceM.toFixed(2)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-muted">
                          {st.cumulativeImbalanceM >= 0
                            ? `+${st.cumulativeImbalanceM.toFixed(2)}`
                            : st.cumulativeImbalanceM.toFixed(2)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">{readingDiffText}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-ds-ink">
                          {st.heightDiffDiscrepancyMm !== undefined ? st.heightDiffDiscrepancyMm.toFixed(2) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums font-medium text-ds-ink">
                          {st.meanDeltaHeightM >= 0 ? `+${st.meanDeltaHeightM.toFixed(5)}` : st.meanDeltaHeightM.toFixed(5)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5">
                          <span
                            title={st.exceededChecks.join('；') || undefined}
                            className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              st.passed
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {st.passed ? '合格' : '超限'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}
