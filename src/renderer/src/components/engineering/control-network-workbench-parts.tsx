import { useMemo, useState, type ReactElement } from 'react'

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

export type CpiiiTolerancePresetId = 'cpiii-1sec' | 'cpiii-05sec' | 'metro-precision'

export type PlaneGradePresetId =
  | 'cpiii-1sec'
  | 'cpiii-05sec'
  | 'metro-precision'
  | 'grade-3-plane'
  | 'grade-4-plane'
  | 'order-1-traverse'
  | 'order-2-traverse'

export type HeightGradePresetId =
  | 'leveling-grade-1'
  | 'leveling-grade-2'
  | 'metro-precision-leveling'
  | 'monitoring-grade-2'
  | 'leveling-grade-3'
  | 'leveling-grade-4'
  | 'trig-height-grade-4'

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

export type LevelingFileQcView = {
  fileName: string
  instrumentType: string
  stationCount: number
  passedStationCount: number
  totalRouteLengthKm: number
  maxSightLengthM: number
  maxSightImbalanceM: number
  maxCumulativeImbalanceM: number
  maxHeightDiffDiscrepancyMm: number
  passed: boolean
  stations: Array<{
    stationIndex: number
    backsightId: string
    foresightId: string
    mode: string
    backsightDistM: number
    foresightDistM: number
    sightImbalanceM: number
    cumulativeImbalanceM: number
    heightDiffDiscrepancyMm?: number
    meanDeltaHeightM: number
    passed: boolean
    exceededChecks: string[]
  }>
}

export type PlaneObservationInputView = {
  id: string
  type: 'direction' | 'angle' | 'distance' | 'azimuth'
  station: string
  target: string
  backsight?: string
  value: number
  sigmaOverride?: number
  meanHeightM?: number
  disabled?: boolean
}

export type HeightObservationInputView = {
  id: string
  from: string
  to: string
  deltaHeightM: number
  routeLengthKm?: number
  stationCount?: number
  disabled?: boolean
}

export type PlaneAdjustmentSolutionView = {
  converged: boolean
  datumMode: 'fixed' | 'minimum-constraint' | 'free'
  gradePreset: PlaneGradePresetId
  hvceEnabled: boolean
  robustIgg3Enabled: boolean
  iterations: number
  observationCount: number
  unknownParameterCount: number
  unknownPointCount: number
  stationOrientationCount: number
  degreesOfFreedom: number
  pvv: number
  sigma0: number
  directionSigmaArcSecUsed: number
  distanceFixedMmUsed: number
  distancePpmUsed: number
  hvceHistory: Array<{
    iteration: number
    directionUnitVariance: number
    distanceUnitVariance: number
    distanceToDirectionRatio: number
    appliedDistanceSigmaScale: number
  }>
  closures: Array<{
    id: string
    kind: string
    label: string
    pointChain: string[]
    angleCount: number
    totalLengthM: number
    angularClosureArcSec?: number
    angularLimitArcSec?: number
    fxMm?: number
    fyMm?: number
    fsMm?: number
    relativeClosureDenom?: number
    relativeLimitDenom?: number
    passed: boolean
  }>
  points: Array<{
    id: string
    role: 'known' | 'station' | 'unknown'
    isFixed: boolean
    approxX: number
    approxY: number
    x: number
    y: number
    dxMm: number
    dyMm: number
    mxMm: number
    myMm: number
    mpMm: number
    ellipseMajorMm: number
    ellipseMinorMm: number
    ellipseAzimuthDeg: number
  }>
  stationOrientations: Array<{
    stationId: string
    orientationRad: number
    orientationDms: string
    sigmaArcSec: number
  }>
  observations: Array<{
    id: string
    type: 'direction' | 'angle' | 'distance' | 'azimuth'
    station: string
    target: string
    backsight?: string
    observedValue: number
    adjustedValue: number
    residual: number
    unit: 'arcsec' | 'mm'
    priorSigma: number
    redundancy: number
    residualSigma: number
    baardaW: number
    mdb: number
    iggWeightFactor: number
    outlier: boolean
  }>
  relativeEdges: Array<{
    from: string
    to: string
    distanceM: number
    azimuthDeg: number
    azimuthDms: string
    mdxMm: number
    mdyMm: number
    mdpMm: number
    msMm: number
    relativePrecisionDenom: number
    mAlphaArcSec: number
    relEllipseMajorMm: number
    relEllipseMinorMm: number
    relEllipseAzimuthDeg: number
  }>
  weakestPoint: { id: string; mpMm: number; limitMm: number; passed: boolean } | null
  weakestAdjacentPair: { from: string; to: string; mdpMm: number; limitMm: number; passed: boolean } | null
  weakestRelativeEdge: { from: string; to: string; denom: number; limitDenom: number; passed: boolean } | null
  outlierCount: number
  freeComparison?: {
    freeSigma0: number
    freeDof: number
    sigma0RatioFixedToFree: number
    datumCompatible: boolean
  }
}

export type HeightAdjustmentSolutionView = {
  datumMode: 'fixed' | 'minimum-constraint' | 'free'
  weightingMode: 'route-length-km' | 'station-count' | 'prior-sigma'
  gradePreset: HeightGradePresetId
  robustIgg3Enabled: boolean
  observationCount: number
  unknownPointCount: number
  degreesOfFreedom: number
  totalRouteLengthKm: number
  totalStationCount: number
  pvv: number
  unitWeightMuMm: number
  unitWeightLabel: 'mm/√km' | 'mm/√站' | '无量纲'
  accidentalPerKmMm: number | null
  closures: Array<{
    id: string
    kind: string
    label: string
    pointChain: string[]
    lengthKm: number
    stationCount: number
    closureMm: number
    limitMm: number
    passed: boolean
  }>
  points: Array<{
    id: string
    isFixed: boolean
    approxH: number
    height: number
    dhMm: number
    mhMm: number
  }>
  observations: Array<{
    id: string
    from: string
    to: string
    observedDhM: number
    adjustedDhM: number
    residualMm: number
    routeLengthKm: number
    stationCount: number
    weight: number
    redundancy: number
    baardaW: number
    mdbMm: number
    adjustedDhSigmaMm: number
    iggWeightFactor: number
    outlier: boolean
  }>
  weakestPoint: { id: string; mhMm: number; limitMm: number; passed: boolean } | null
  outlierCount: number
  freeComparison?: {
    freeMuMm: number
    freeDof: number
    muRatioFixedToFree: number
    datumCompatible: boolean
  }
}

export type SmartDiagnosticsView = {
  generatedAt: string
  chiefEngineerSummaryZh: string
  outlierSimulations: Array<{
    observationId: string
    networkDomain: 'plane' | 'height'
    station: string
    target: string
    obsType: string
    residualDisplay: string
    baardaW: number
    redundancy: number
    sigma0Before: number
    sigma0After: number
    improvementPercent: number
    suspectedFieldCauseZh: string
    actionSummaryZh: string
  }>
  datumStability: Array<{
    pointId: string
    networkDomain: 'plane' | 'height'
    apparentShiftMm: number
    apparentDxMm?: number
    apparentDyMm?: number
    apparentDhMm?: number
    sigma0WithPoint: number
    sigma0Relaxed: number
    threshold2Sqrt2M0Mm: number
    status: 'stable' | 'caution' | 'unstable'
    statusLabelZh: string
    adviceZh: string
  }>
  weakZones: Array<{
    severity: 'warning' | 'info'
    category: string
    targetLabel: string
    detailZh: string
    optimizationSuggestionZh: string
  }>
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
  detectedFormats?: string[]
  activeDomain?: 'plane' | 'height'
  hasPlaneNetwork?: boolean
  hasHeightNetwork?: boolean
  planeGradePreset?: PlaneGradePresetId
  heightGradePreset?: HeightGradePresetId
  planeDatumMode?: 'fixed' | 'minimum-constraint' | 'free'
  heightDatumMode?: 'fixed' | 'minimum-constraint' | 'free'
  heightWeightingMode?: 'route-length-km' | 'station-count' | 'prior-sigma'
  enableHvce?: boolean
  enableRobustIgg3?: boolean
  projectionReduction?: {
    enabled: boolean
    ellipsoid: 'CGCS2000' | 'XIAN80' | 'BEIJING54' | 'WGS84'
    meanLatitudeDeg?: number
    projectionSurfaceHeightM?: number
    defaultGroundHeightM?: number
  }
  planeKnownPoints?: Array<{ id: string; x: number; y: number; height?: number }>
  heightBenchmarks?: Array<{ id: string; height: number }>
  planeObservations?: PlaneObservationInputView[]
  heightObservations?: HeightObservationInputView[]
  disabledObservationIds?: string[]
  relaxedKnownPointIds?: string[]
  levelingFileChecks?: LevelingFileQcView[]
  planeSolution?: PlaneAdjustmentSolutionView | null
  heightSolution?: HeightAdjustmentSolutionView | null
  smartDiagnostics?: SmartDiagnosticsView | null
  archiveRootRelativePath?: string
  archiveFiles: SurveyArchiveFileView[]
  updatedAt: string
}

export const PLANE_GRADE_OPTIONS: ReadonlyArray<{ id: PlaneGradePresetId; label: string; detail: string }> = [
  { id: 'cpiii-1sec', label: '轨道控制网 CPIII（1″级 · TB 10601 / GB 50308）', detail: '先验 ±1.0″ / ±(1mm+1.5ppm) · 相邻相对 ≤1.0mm · 最弱边 ≥1:50000' },
  { id: 'cpiii-05sec', label: '高铁精密轨道控制网 CPIII（0.5″级 · TB 10601）', detail: '先验 ±0.5″ / ±(1mm+1ppm) · 相邻相对 ≤1.0mm · 最弱边 ≥1:80000' },
  { id: 'metro-precision', label: '城市轨道交通精密导线网（GB/T 50308）', detail: '先验 ±2.5″ / ±(2mm+2ppm) · 导线全长闭合 ≤1:35000 · 最弱边 ≥1:40000' },
  { id: 'grade-3-plane', label: '国家/工程三等平面控制网（GB 50026）', detail: '先验 ±1.8″ / ±(2mm+2ppm) · 测角闭合 ±3.6√n″ · 最弱边 ≥1:70000' },
  { id: 'grade-4-plane', label: '国家/工程四等平面控制网（GB 50026）', detail: '先验 ±2.5″ / ±(2mm+2ppm) · 测角闭合 ±5√n″ · 最弱边 ≥1:40000' },
  { id: 'order-1-traverse', label: '工程一级导线控制网（GB 50026）', detail: '先验 ±5.0″ / ±(5mm+5ppm) · 测角闭合 ±10√n″ · 最弱边 ≥1:14000' },
  { id: 'order-2-traverse', label: '工程二级导线控制网（GB 50026）', detail: '先验 ±8.0″ / ±(5mm+5ppm) · 测角闭合 ±16√n″ · 最弱边 ≥1:8000' }
]

export const HEIGHT_GRADE_OPTIONS: ReadonlyArray<{ id: HeightGradePresetId; label: string; detail: string }> = [
  { id: 'leveling-grade-1', label: '国家一等精密水准（±2√L mm · GB/T 12897）', detail: '每公里全中误差 μ ≤ 1.0 mm/√km · 偶然中误差 MΔ ≤ 0.45 mm/√km' },
  { id: 'leveling-grade-2', label: '国家二等精密水准（±4√L mm · GB/T 12897）', detail: '每公里全中误差 μ ≤ 2.0 mm/√km · 偶然中误差 MΔ ≤ 1.0 mm/√km' },
  { id: 'metro-precision-leveling', label: '地铁轨道交通精密水准（±8√L mm · GB/T 50308）', detail: '每公里全中误差 μ ≤ 2.0 mm/√km · 适用于地铁地面/联系/地下高程网' },
  { id: 'monitoring-grade-2', label: '变形监测Ⅱ级水准（±0.5√n mm · GB 50911）', detail: '运营期结构沉降监测基准网 · 单站高差较差 ≤ 0.3 mm' },
  { id: 'leveling-grade-3', label: '国家/工程三等水准（±12√L mm · GB/T 12898）', detail: '每公里全中误差 μ ≤ 6.0 mm/√km · 偶然中误差 MΔ ≤ 3.0 mm/√km' },
  { id: 'leveling-grade-4', label: '国家/工程四等水准（±20√L mm · GB/T 12898）', detail: '每公里全中误差 μ ≤ 10.0 mm/√km · 偶然中误差 MΔ ≤ 5.0 mm/√km' },
  { id: 'trig-height-grade-4', label: '四等光电测距三角高程网（±20√L mm · GB 50026）', detail: '对向电磁波三角高程平差 · 自动顾及地球曲率与大气折光改正' }
]

export const ARCHIVE_CATEGORIES: ReadonlyArray<{
  id: SurveyArchiveCategory
  titleZh: string
  descZh: string
}> = [
  { id: '01_原始观测数据', titleZh: '01_原始观测数据', descZh: '原始外业观测手簿（.suc / .in1 / .in2 / .dat / .gsi / .sdr / .xlsx）与 SHA-256 校验台账' },
  { id: '02_已知点与网形配置', titleZh: '02_已知点与网形配置', descZh: '已知控制点/水准点表、AutoCAD 矢量网图与误差椭圆（.dxf）及科傻输入文件（.in2 / .in1）' },
  { id: '03_外业测站检核', titleZh: '03_外业测站检核', descZh: '全站仪多测回限差表、电子水准视距差检核表与平差前路线/闭合环闭合差检核表' },
  { id: '04_严密平差报告', titleZh: '04_严密平差报告', descZh: '严密平差计算书（.docx / .pdf / .md）、科傻标准结果（.ou2 / .ou1）与残差可靠性表' },
  { id: '05_控制点成果表', titleZh: '05_控制点成果表', descZh: '平面坐标与误差椭圆表、相邻边长相对精度表（1:T）、高程成果表与多工作表全集（.xlsx）' }
]

export function formatDmsRad(rad: number): string {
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

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function PlaneNetworkDiagram({
  points,
  edges,
  candidateIds,
  ellipsesById,
  showEllipses = false
}: {
  points: ReadonlyArray<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }>
  edges: ReadonlyArray<{ from: string; to: string }>
  candidateIds: ReadonlySet<string>
  ellipsesById?: ReadonlyMap<string, { majorMm: number; minorMm: number; azimuthDeg: number }>
  showEllipses?: boolean
}): ReactElement {
  const [viewModeChoice, setViewModeChoice] = useState<'auto' | 'unfolded' | 'true-plan'>('auto')
  const [showSightRays, setShowSightRays] = useState(true)
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null)
  const [hoveredPointId, setHoveredPointId] = useState<string | null>(null)
  const [planZoom, setPlanZoom] = useState(1)

  const geometry = useMemo(() => {
    if (!points.length) return null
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
      return { ...p, u: dx * cos - dy * sin, v: dx * sin + dy * cos }
    })

    const minU = Math.min(...rotated.map((p) => p.u))
    const maxU = Math.max(...rotated.map((p) => p.u))
    const minV = Math.min(...rotated.map((p) => p.v))
    const maxV = Math.max(...rotated.map((p) => p.v))
    const spanU = Math.max(1e-3, maxU - minU)
    const spanV = Math.max(1e-3, maxV - minV)
    const aspectRatio = spanU / spanV

    const stationPts = rotated.filter((p) => p.role === 'station').sort((a, b) => a.u - b.u)
    const isCorridor = aspectRatio > 4.5 || stationPts.length >= 2

    // Construct full-span smooth curvilinear centerline spine across [minU, maxU] so portals & curves unfold cleanly
    let rawSpine: Array<{ x: number; y: number }> = []
    const binCount = Math.min(16, Math.max(3, Math.round(spanU / 65)))
    for (let b = 0; b < binCount; b += 1) {
      const u0 = minU + (spanU * b) / binCount
      const u1 = minU + (spanU * (b + 1)) / binCount
      const inBin = rotated.filter((p) => p.u >= u0 - 1e-6 && p.u <= u1 + 1e-6)
      if (inBin.length > 0) {
        const minBinV = Math.min(...inBin.map((p) => p.v))
        const maxBinV = Math.max(...inBin.map((p) => p.v))
        const midU = 0.5 * (Math.min(...inBin.map((p) => p.u)) + Math.max(...inBin.map((p) => p.u)))
        const midV = 0.5 * (minBinV + maxBinV)
        rawSpine.push({
          x: meanX + midU * Math.cos(angle) - midV * Math.sin(angle),
          y: meanY + midU * Math.sin(angle) + midV * Math.cos(angle)
        })
      }
    }
    if (rawSpine.length >= 3) {
      rawSpine = rawSpine.map((pt, idx, arr) => {
        if (idx === 0 || idx === arr.length - 1) return pt
        return {
          x: 0.25 * arr[idx - 1]!.x + 0.5 * pt.x + 0.25 * arr[idx + 1]!.x,
          y: 0.25 * arr[idx - 1]!.y + 0.5 * pt.y + 0.25 * arr[idx + 1]!.y
        }
      })
    }
    if (rawSpine.length < 2) {
      rawSpine = [
        { x: meanX + minU * Math.cos(angle), y: meanY + minU * Math.sin(angle) },
        { x: meanX + maxU * Math.cos(angle), y: meanY + maxU * Math.sin(angle) }
      ]
    }

    const spineCumS: number[] = [0]
    for (let i = 1; i < rawSpine.length; i += 1) {
      const segLen = Math.hypot(rawSpine[i]!.x - rawSpine[i - 1]!.x, rawSpine[i]!.y - rawSpine[i - 1]!.y)
      spineCumS.push(spineCumS[i - 1]! + Math.max(1e-6, segLen))
    }

    const curvilinear = rotated.map((p) => {
      let bestDistSq = Number.POSITIVE_INFINITY
      let bestS = p.u - minU
      let bestD = p.v
      let bestTangentRad = angle
      const segCount = rawSpine.length - 1
      for (let k = 0; k < segCount; k += 1) {
        const ax = rawSpine[k]!.x
        const ay = rawSpine[k]!.y
        const bx = rawSpine[k + 1]!.x
        const by = rawSpine[k + 1]!.y
        const vx = bx - ax
        const vy = by - ay
        const lenSq = vx * vx + vy * vy
        const len = Math.sqrt(Math.max(1e-9, lenSq))
        const rawT = ((p.x - ax) * vx + (p.y - ay) * vy) / Math.max(1e-9, lenSq)
        const minT = k === 0 ? -10 : 0
        const maxT = k === segCount - 1 ? 11 : 1
        const t = Math.max(minT, Math.min(maxT, rawT))
        const qx = ax + t * vx
        const qy = ay + t * vy
        const distSq = (p.x - qx) * (p.x - qx) + (p.y - qy) * (p.y - qy)
        if (distSq < bestDistSq) {
          bestDistSq = distSq
          bestS = spineCumS[k]! + t * len
          bestD = (vx * (p.y - ay) - vy * (p.x - ax)) / len
          bestTangentRad = Math.atan2(vy, vx)
        }
      }
      return {
        ...p,
        s: bestS,
        d: bestD,
        tangentRad: bestTangentRad
      }
    })

    // Ensure upper/lower rail convention puts 's*' (up-line) on top when present
    const sRailMeanD = curvilinear
      .filter((p) => /^s\d/i.test(p.id))
      .reduce((acc, p, _, arr) => acc + p.d / Math.max(1, arr.length), 0)
    const flipSign = sRailMeanD < -0.1 ? -1 : 1
    const normalized = curvilinear.map((p) => ({ ...p, d: p.d * flipSign }))
    const byId = new Map(normalized.map((p) => [p.id, p]))

    // Build structured 3-layer network lines so line provenance is 100% transparent
    const seenSight = new Set<string>()
    const sightRays: Array<{ key: string; from: string; to: string; stationId?: string }> = []
    const directBaselines: Array<{ key: string; from: string; to: string }> = []
    const stationTargets = new Map<string, Set<string>>()

    for (const e of edges) {
      const a = byId.get(e.from)
      const b = byId.get(e.to)
      if (!a || !b || a.id === b.id) continue
      const k = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
      if (seenSight.has(k)) continue
      seenSight.add(k)

      if (a.role === 'station' && b.role !== 'station') {
        sightRays.push({ key: k, from: a.id, to: b.id, stationId: a.id })
        if (!stationTargets.has(a.id)) stationTargets.set(a.id, new Set())
        stationTargets.get(a.id)!.add(b.id)
      } else if (b.role === 'station' && a.role !== 'station') {
        sightRays.push({ key: k, from: b.id, to: a.id, stationId: b.id })
        if (!stationTargets.has(b.id)) stationTargets.set(b.id, new Set())
        stationTargets.get(b.id)!.add(a.id)
      } else if (a.role === 'station' && b.role === 'station') {
        sightRays.push({ key: k, from: a.id, to: b.id, stationId: a.id })
      } else {
        directBaselines.push({ key: k, from: a.id, to: b.id })
      }
    }

    // Co-observation set: pairs of control points sighted from the same free station
    const coObserved = new Set<string>()
    for (const targets of stationTargets.values()) {
      const arr = [...targets]
      for (let i = 0; i < arr.length; i += 1) {
        for (let j = i + 1; j < arr.length; j += 1) {
          const pk = arr[i]! < arr[j]! ? `${arr[i]}::${arr[j]}` : `${arr[j]}::${arr[i]}`
          coObserved.add(pk)
        }
      }
    }

    const railBaselines: Array<{ key: string; from: string; to: string }> = [...directBaselines]
    const crossLinks: Array<{ key: string; from: string; to: string }> = []
    const baselineSeen = new Set(directBaselines.map((b) => b.key))
    const addBaseline = (id1: string, id2: string, targetArr: Array<{ key: string; from: string; to: string }>): void => {
      if (id1 === id2) return
      const k = id1 < id2 ? `${id1}::${id2}` : `${id2}::${id1}`
      if (baselineSeen.has(k)) return
      baselineSeen.add(k)
      targetArr.push({ key: k, from: id1, to: id2 })
    }

    if (stationTargets.size > 0) {
      const nonStations = normalized.filter((p) => p.role !== 'station').sort((a, b) => a.s - b.s)
      const nonStSpanD =
        nonStations.length > 0
          ? Math.max(...nonStations.map((p) => Math.abs(p.d)))
          : 0
      const railThreshold = Math.max(0.45, nonStSpanD * 0.22)
      const upperRail = nonStations.filter((p) => p.d > railThreshold && p.role !== 'known').sort((a, b) => a.s - b.s)
      const lowerRail = nonStations.filter((p) => p.d < -railThreshold && p.role !== 'known').sort((a, b) => a.s - b.s)
      const anchorControlPts = nonStations.filter((p) => Math.abs(p.d) <= railThreshold || p.role === 'known')

      for (let i = 0; i + 1 < upperRail.length; i += 1) {
        const a = upperRail[i]!
        const b = upperRail[i + 1]!
        const pk = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
        if (coObserved.has(pk) || Math.abs(b.s - a.s) <= 90) addBaseline(a.id, b.id, railBaselines)
      }
      for (let i = 0; i + 1 < lowerRail.length; i += 1) {
        const a = lowerRail[i]!
        const b = lowerRail[i + 1]!
        const pk = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
        if (coObserved.has(pk) || Math.abs(b.s - a.s) <= 90) addBaseline(a.id, b.id, railBaselines)
      }
      for (const up of upperRail) {
        let bestLow: (typeof lowerRail)[number] | null = null
        let bestDs = 16
        for (const low of lowerRail) {
          const pk = up.id < low.id ? `${up.id}::${low.id}` : `${low.id}::${up.id}`
          const ds = Math.abs(up.s - low.s)
          if (coObserved.has(pk) && ds < bestDs) {
            bestDs = ds
            bestLow = low
          }
        }
        if (bestLow) addBaseline(up.id, bestLow.id, crossLinks)
      }
      for (const anchor of anchorControlPts) {
        const coPeers = nonStations
          .filter((p) => {
            if (p.id === anchor.id) return false
            const pk = anchor.id < p.id ? `${anchor.id}::${p.id}` : `${p.id}::${anchor.id}`
            return coObserved.has(pk)
          })
          .sort((a, b) => Math.abs(a.s - anchor.s) - Math.abs(b.s - anchor.s))
          .slice(0, 2)
        for (const peer of coPeers) addBaseline(anchor.id, peer.id, railBaselines)
      }
    }

    const orderedStations = normalized.filter((p) => p.role === 'station').sort((a, b) => a.s - b.s)
    const stationChainEdges: Array<{ key: string; from: string; to: string }> = []
    for (let i = 0; i + 1 < orderedStations.length; i += 1) {
      const a = orderedStations[i]!
      const b = orderedStations[i + 1]!
      if (Math.abs(b.s - a.s) <= 220) {
        stationChainEdges.push({ key: `stchain::${a.id}::${b.id}`, from: a.id, to: b.id })
      }
    }

    const curveSagittaM =
      rawSpine.length >= 3
        ? Math.max(
            ...rawSpine.map((sp) => {
              const ax = rawSpine[0]!.x
              const ay = rawSpine[0]!.y
              const bx = rawSpine[rawSpine.length - 1]!.x
              const by = rawSpine[rawSpine.length - 1]!.y
              const chord = Math.max(1e-3, Math.hypot(bx - ax, by - ay))
              return Math.abs(((bx - ax) * (sp.y - ay) - (by - ay) * (sp.x - ax)) / chord)
            })
          )
        : 0

    return {
      normalized,
      byId,
      isCorridor,
      principalAngleRad: angle,
      totalLengthM: Math.max(...normalized.map((p) => p.s)) - Math.min(...normalized.map((p) => p.s)),
      curveSagittaM,
      sightRays,
      railBaselines,
      crossLinks,
      stationChainEdges,
      stationTargets
    }
  }, [points, edges])

  const effectiveMode: 'unfolded' | 'true-plan' =
    viewModeChoice === 'auto' ? (geometry?.isCorridor ? 'unfolded' : 'true-plan') : viewModeChoice

  const layout = useMemo(() => {
    if (!geometry) return null
    const baseWidth = 880
    const height = 276
    const padX = 50
    const padY = 40

    if (effectiveMode === 'unfolded') {
      const minS = Math.min(...geometry.normalized.map((p) => p.s))
      const maxS = Math.max(...geometry.normalized.map((p) => p.s))
      const maxAbsD = Math.max(1.5, ...geometry.normalized.map((p) => Math.abs(p.d)))
      const spanS = Math.max(1e-3, maxS - minS)
      const scaleS = (baseWidth - padX * 2) / spanS
      const scaleD = (height - padY * 2) / (2 * maxAbsD)
      const mapped = geometry.normalized.map((p) => ({
        ...p,
        sx: padX + (p.s - minS) * scaleS,
        sy: height / 2 - p.d * scaleD,
        localRefAngleRad: p.tangentRad
      }))
      return {
        width: baseWidth,
        height,
        mapped,
        byId: new Map(mapped.map((m) => [m.id, m]))
      }
    }

    // 1:1 True Isometric Coordinate View (preserves authentic horizontal curve without transverse distortion)
    const width = Math.round(baseWidth * planZoom)
    const minU = Math.min(...geometry.normalized.map((p) => p.u))
    const maxU = Math.max(...geometry.normalized.map((p) => p.u))
    const minV = Math.min(...geometry.normalized.map((p) => p.v))
    const maxV = Math.max(...geometry.normalized.map((p) => p.v))
    const spanU = Math.max(1e-3, maxU - minU)
    const spanV = Math.max(1e-3, maxV - minV)
    const isoScale = Math.min((width - padX * 2) / spanU, (height - padY * 2) / spanV)
    const usedW = spanU * isoScale
    const usedH = spanV * isoScale
    const offsetX = (width - usedW) / 2
    const offsetY = (height - usedH) / 2
    const mapped = geometry.normalized.map((p) => ({
      ...p,
      sx: offsetX + (p.u - minU) * isoScale,
      sy: height - (offsetY + (p.v - minV) * isoScale),
      localRefAngleRad: geometry.principalAngleRad
    }))
    return {
      width,
      height,
      mapped,
      byId: new Map(mapped.map((m) => [m.id, m]))
    }
  }, [geometry, effectiveMode, planZoom])

  const maxMajMm = useMemo(() => {
    if (!ellipsesById || ellipsesById.size === 0) return 1
    let m = 0.5
    for (const el of ellipsesById.values()) {
      if (el.majorMm > m) m = el.majorMm
    }
    return m
  }, [ellipsesById])

  if (!geometry || !layout) {
    return (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-ds-border-muted bg-slate-50/50 text-[12px] text-ds-muted dark:bg-white/[0.02]">
        导入或录入观测数据后自动绘制平面控制网点位与误差椭圆图
      </div>
    )
  }

  const activeFocusId = hoveredPointId ?? selectedPointId
  const activeFocusPt = activeFocusId ? layout.byId.get(activeFocusId) : undefined
  const activeStationTargets =
    activeFocusId && geometry.stationTargets.has(activeFocusId)
      ? [...(geometry.stationTargets.get(activeFocusId) ?? [])]
      : []

  const pxPerMm = 22 / maxMajMm

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3 dark:border-white/10 dark:bg-slate-950/60">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2 text-[11px] dark:border-white/10">
        <div className="flex flex-wrap items-center gap-1.5">
          {geometry.isCorridor ? (
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs dark:border-white/10 dark:bg-white/5">
              <button
                type="button"
                onClick={() => setViewModeChoice('unfolded')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'unfolded'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                沿线路中心线展布（标准轨排图）
              </button>
              <button
                type="button"
                onClick={() => setViewModeChoice('true-plan')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'true-plan'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                1:1 真实坐标曲线图
              </button>
            </div>
          ) : (
            <span className="rounded-md bg-blue-50 px-2 py-0.5 font-semibold text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
              1:1 等比例工程平面控制网图
            </span>
          )}

          {geometry.sightRays.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowSightRays((v) => !v)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                showSightRays
                  ? 'border-indigo-200 bg-indigo-50/80 text-indigo-700 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'
              }`}
            >
              {showSightRays ? `已叠加实测照准视线 (${geometry.sightRays.length})` : `显示测站照准视线 (${geometry.sightRays.length})`}
            </button>
          ) : null}

          {effectiveMode === 'true-plan' ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] text-slate-600">
              <span>横向缩放:</span>
              {[1, 2, 3].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setPlanZoom(z)}
                  className={`rounded px-1.5 py-0.5 font-mono ${planZoom === z ? 'bg-slate-800 text-white' : 'hover:bg-slate-100'}`}
                >
                  {z}x
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          {activeFocusPt ? (
            <span className="font-medium text-indigo-700 dark:text-indigo-300">
              {activeFocusPt.role === 'station'
                ? `测站 ${activeFocusPt.id}：共实测照准 ${activeStationTargets.length} 点（${activeStationTargets.join(', ')}）`
                : `点号 ${activeFocusPt.id}：X=${activeFocusPt.x.toFixed(3)}m, Y=${activeFocusPt.y.toFixed(3)}m`}
            </span>
          ) : (
            <span>
              网长约 {geometry.totalLengthM.toFixed(0)} m
              {geometry.curveSagittaM >= 1.5 ? ` · 线路平曲线矢距约 ${geometry.curveSagittaM.toFixed(1)} m` : ''}
              {' · 悬停或点击测站可高亮照准视线'}
            </span>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={effectiveMode === 'true-plan' && planZoom > 1 ? { minWidth: `${layout.width}px` } : undefined}
          className="h-[256px] w-full select-none"
          role="img"
          aria-label="平面控制网拓扑与点位误差椭圆图"
        >
          {/* Layer 1: Raw Total Station Sight Rays (.suc / .in2 direction + distance rays) */}
          {showSightRays || activeFocusId
            ? geometry.sightRays.map((ray) => {
                const a = layout.byId.get(ray.from)
                const b = layout.byId.get(ray.to)
                if (!a || !b) return null
                const isHighlighted =
                  activeFocusId !== null && (ray.from === activeFocusId || ray.to === activeFocusId)
                if (!showSightRays && !isHighlighted) return null
                return (
                  <line
                    key={`ray-${ray.key}`}
                    x1={a.sx}
                    y1={a.sy}
                    x2={b.sx}
                    y2={b.sy}
                    stroke={isHighlighted ? '#4f46e5' : '#94a3b8'}
                    strokeOpacity={isHighlighted ? 0.92 : activeFocusId ? 0.12 : 0.28}
                    strokeWidth={isHighlighted ? 1.85 : 0.85}
                  />
                )
              })
            : null}

          {/* Layer 2: Cross-Track Section Links (CPIII paired left/right rail rungs) */}
          {geometry.crossLinks.map((edge) => {
            const a = layout.byId.get(edge.from)
            const b = layout.byId.get(edge.to)
            if (!a || !b) return null
            return (
              <line
                key={`cross-${edge.key}`}
                x1={a.sx}
                y1={a.sy}
                x2={b.sx}
                y2={b.sy}
                stroke="#0d9488"
                strokeOpacity={activeFocusId ? 0.3 : 0.55}
                strokeDasharray="3 3"
                strokeWidth={1.05}
              />
            )
          })}

          {/* Layer 3: Control Network Baselines & Longitudinal CPIII Rail Pairs */}
          {geometry.railBaselines.map((edge) => {
            const a = layout.byId.get(edge.from)
            const b = layout.byId.get(edge.to)
            if (!a || !b) return null
            return (
              <line
                key={`base-${edge.key}`}
                x1={a.sx}
                y1={a.sy}
                x2={b.sx}
                y2={b.sy}
                stroke="#0284c7"
                strokeOpacity={activeFocusId ? 0.45 : 0.88}
                strokeWidth={1.55}
              />
            )
          })}

          {/* Layer 4: Free-Station Sequential Move Trajectory */}
          {geometry.stationChainEdges.map((edge) => {
            const a = layout.byId.get(edge.from)
            const b = layout.byId.get(edge.to)
            if (!a || !b) return null
            return (
              <line
                key={edge.key}
                x1={a.sx}
                y1={a.sy}
                x2={b.sx}
                y2={b.sy}
                stroke="#d97706"
                strokeOpacity={0.78}
                strokeDasharray="5 3"
                strokeWidth={1.3}
              />
            )
          })}

          {/* Layer 5: Point Error Ellipses */}
          {showEllipses && ellipsesById
            ? layout.mapped.map((pt) => {
                if (pt.role === 'known') return null
                const el = ellipsesById.get(pt.id)
                if (!el || el.majorMm <= 0) return null
                const rx = Math.max(3, Math.min(28, el.majorMm * pxPerMm))
                const ry = Math.max(2, Math.min(24, el.minorMm * pxPerMm))
                const rotDeg = el.azimuthDeg - pt.localRefAngleRad * RAD_TO_DEG
                return (
                  <ellipse
                    key={`ellipse-${pt.id}`}
                    cx={pt.sx}
                    cy={pt.sy}
                    rx={rx}
                    ry={ry}
                    transform={`rotate(${-rotDeg.toFixed(1)} ${pt.sx} ${pt.sy})`}
                    className="fill-sky-500/15 stroke-sky-600 dark:fill-sky-400/15 dark:stroke-sky-400"
                    strokeWidth={1.25}
                  />
                )
              })
            : null}

          {/* Layer 6: Interactive Control Points & Stations */}
          {layout.mapped.map((pt) => {
            const isCandidate = candidateIds.has(pt.id) && pt.role !== 'known'
            const isFocused = activeFocusId === pt.id
            const interactProps = {
              onMouseEnter: () => setHoveredPointId(pt.id),
              onMouseLeave: () => setHoveredPointId((prev) => (prev === pt.id ? null : prev)),
              onClick: () => setSelectedPointId((prev) => (prev === pt.id ? null : pt.id)),
              style: { cursor: 'pointer' as const }
            }

            if (pt.role === 'known') {
              return (
                <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                  <polygon
                    points="0,-8 7.5,6 -7.5,6"
                    className="fill-rose-600 stroke-white dark:stroke-slate-900"
                    strokeWidth={isFocused ? 2.2 : 1.4}
                  />
                  <text y={-11} textAnchor="middle" className="fill-rose-700 text-[10.5px] font-bold dark:fill-rose-300">
                    {pt.id}
                  </text>
                </g>
              )
            }
            if (pt.role === 'station') {
              return (
                <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                  {isFocused ? <circle r={9} className="fill-indigo-500/20" /> : null}
                  <rect
                    x={-4.5}
                    y={-4.5}
                    width={9}
                    height={9}
                    rx={2}
                    className={
                      isFocused
                        ? 'fill-indigo-600 stroke-white dark:stroke-slate-900'
                        : 'fill-amber-500 stroke-white dark:stroke-slate-900'
                    }
                    strokeWidth={1.3}
                  />
                  <text y={15} textAnchor="middle" className="fill-amber-800 text-[9px] font-semibold dark:fill-amber-300">
                    {pt.id}
                  </text>
                </g>
              )
            }
            return (
              <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                {isFocused ? <circle r={8.5} className="fill-indigo-500/20" /> : null}
                <circle
                  r={isCandidate ? 5.2 : 3.8}
                  className={
                    isCandidate
                      ? 'fill-emerald-600 stroke-white dark:fill-emerald-400 dark:stroke-slate-900'
                      : 'fill-sky-600 stroke-white dark:fill-sky-400 dark:stroke-slate-900'
                  }
                  strokeWidth={1.2}
                />
                <text
                  y={pt.sy > layout.height / 2 ? 13 : -8}
                  textAnchor="middle"
                  className={
                    isCandidate
                      ? 'fill-emerald-800 text-[10px] font-bold dark:fill-emerald-300'
                      : 'fill-slate-700 text-[9px] font-medium dark:fill-slate-300'
                  }
                >
                  {pt.id}
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      <div className="mt-2 space-y-1.5 border-t border-slate-200/75 pt-2 text-[11px] text-ds-muted dark:border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3.5">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rotate-45 bg-rose-600" /> 已知起算控制点
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" /> 推荐联测候选点
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-amber-500" /> 自由设站测站
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-600" /> 待定控制点
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-4 bg-sky-600" /> 控制网/轨排基线
            </span>
            {geometry.stationChainEdges.length > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0 border-t-2 border-dashed border-amber-600 w-4" /> 搬站路线
              </span>
            ) : null}
            {geometry.sightRays.length > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-4 bg-slate-400" /> 测站实测照准视线
              </span>
            ) : null}
            {showEllipses ? (
              <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                <span className="inline-block h-2.5 w-4 rounded-full border border-sky-600 bg-sky-500/20" /> 点位误差椭圆
              </span>
            ) : null}
          </div>
        </div>
        <div className="text-[10.5px] leading-4 text-slate-500 dark:text-slate-400">
          网线来源说明：细灰/靛蓝射线由原始手簿（.suc / .in2）全站仪多测回方向与距离实测照准记录直接生成；蓝色实线连接同站共视相邻控制点（左右轨排基线与端头联测边），青色虚线为对侧横联断面，橙色虚线为自由设站顺次搬站轨迹。
          {effectiveMode === 'unfolded' && geometry.curveSagittaM >= 1.5
            ? ` 当前已沿隧道平滑中心线展开显示（真实线路含约 ${geometry.curveSagittaM.toFixed(1)} m 平曲线，可切换「1:1 真实坐标曲线图」查看原始走向）。`
            : ''}
        </div>
      </div>
    </div>
  )
}

export function LevelingNetworkDiagram({
  points,
  observations
}: {
  points: ReadonlyArray<{ id: string; isFixed: boolean; height: number; mhMm: number }>
  observations: ReadonlyArray<{ id: string; from: string; to: string; observedDhM: number; routeLengthKm: number; outlier?: boolean }>
}): ReactElement {
  const layout = useMemo(() => {
    if (!points.length) return null
    const width = 880
    const height = 250
    const cx = width / 2
    const cy = height / 2
    const rx = Math.min(340, Math.max(180, points.length * 42))
    const ry = 84

    const mapped = points.map((pt, idx) => {
      if (points.length <= 4) {
        const step = (width - 180) / Math.max(1, points.length - 1)
        const wave = idx % 2 === 0 ? -28 : 28
        return {
          ...pt,
          sx: points.length === 1 ? cx : 90 + idx * step,
          sy: cy + (points.length > 2 ? wave : 0)
        }
      }
      const ang = -Math.PI / 2 + (2 * Math.PI * idx) / points.length
      return {
        ...pt,
        sx: cx + rx * Math.cos(ang),
        sy: cy + ry * Math.sin(ang)
      }
    })
    const byId = new Map(mapped.map((m) => [m.id, m]))
    return { width, height, mapped, byId }
  }, [points])

  if (!layout) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-ds-border-muted bg-slate-50/50 text-[12px] text-ds-muted dark:bg-white/[0.02]">
        导入水准或高程观测文件（.in1 / DiNi .dat / .gsi / .xlsx）后自动绘制水准路线与闭合环拓扑图
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3 dark:border-white/10 dark:bg-slate-950/60">
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="h-[235px] w-full select-none"
        role="img"
        aria-label="高程水准路线与闭合环拓扑示意图"
      >
        <defs>
          <marker id="lvl-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" className="fill-slate-400 dark:fill-slate-500" />
          </marker>
        </defs>

        {observations.map((obs) => {
          const a = layout.byId.get(obs.from)
          const b = layout.byId.get(obs.to)
          if (!a || !b) return null
          const mx = (a.sx + b.sx) / 2
          const my = (a.sy + b.sy) / 2
          return (
            <g key={obs.id}>
              <line
                x1={a.sx}
                y1={a.sy}
                x2={b.sx}
                y2={b.sy}
                strokeWidth={obs.outlier ? 2 : 1.5}
                markerEnd="url(#lvl-arrow)"
                className={obs.outlier ? 'stroke-rose-500' : 'stroke-teal-600/65 dark:stroke-teal-400/65'}
              />
              <text x={mx} y={my - 5} textAnchor="middle" className="fill-slate-600 text-[9.5px] font-medium dark:fill-slate-300">
                {obs.observedDhM >= 0 ? `+${obs.observedDhM.toFixed(4)}m` : `${obs.observedDhM.toFixed(4)}m`} ({obs.routeLengthKm.toFixed(2)}km)
              </text>
            </g>
          )
        })}

        {layout.mapped.map((pt) => {
          if (pt.isFixed) {
            return (
              <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`}>
                <polygon points="0,-9 8.5,7 -8.5,7" className="fill-rose-600 stroke-white dark:stroke-slate-900" strokeWidth={1.5} />
                <text y={-13} textAnchor="middle" className="fill-rose-700 text-[10.5px] font-bold dark:fill-rose-300">
                  {pt.id} ({pt.height.toFixed(4)}m)
                </text>
              </g>
            )
          }
          return (
            <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`}>
              <circle r={5.5} className="fill-teal-600 stroke-white dark:fill-teal-400 dark:stroke-slate-900" strokeWidth={1.4} />
              <text y={18} textAnchor="middle" className="fill-slate-800 text-[10px] font-semibold dark:fill-slate-200">
                {pt.id} · {pt.height.toFixed(4)}m (±{pt.mhMm.toFixed(2)}mm)
              </text>
            </g>
          )
        })}
      </svg>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/75 pt-2 text-[11px] text-ds-muted dark:border-white/10">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rotate-45 bg-rose-600" /> 已知水准起算点 (BM)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-teal-600" /> 待定高程控制点（标注平差高程与中误差 M_H）
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-teal-600" /> 水准/三角高程测段（观测高差 Δh · 路线长 km）
          </span>
        </div>
      </div>
    </div>
  )
}
