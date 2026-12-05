import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

export type CpiiiTolerancePresetId = 'cpiii-1sec' | 'cpiii-05sec' | 'metro-precision'

export type PlaneGradePresetId =
  | 'grade-2-plane'
  | 'grade-3-plane'
  | 'grade-4-plane'
  | 'order-1-traverse'
  | 'order-2-traverse'
  | 'order-3-traverse'
  | 'highway-tunnel-traverse'
  | 'metro-precision'
  | 'hsr-cp0-gps'
  | 'hsr-cpi-gps'
  | 'hsr-cpii-traverse'
  | 'hsr-cpii-tunnel-grade2'
  | 'cpiii-1sec'
  | 'cpiii-05sec'

export type HeightGradePresetId =
  | 'leveling-grade-1'
  | 'leveling-grade-2'
  | 'leveling-grade-3'
  | 'leveling-grade-4'
  | 'municipal-ordinary-leveling'
  | 'trig-height-grade-2'
  | 'trig-height-grade-4'
  | 'metro-precision-leveling'
  | 'monitoring-grade-2'
  | 'hsr-cpiii-precision-leveling'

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
    residualLimit?: number
    residualCategory?: 'free' | 'constrained-tie' | 'constrained-internal'
    residualPassed?: boolean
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
  tb10601ResidualCheck?: {
    passed: boolean
    exceededCount: number
    maxTieDirArcSec: number
    maxTieDistMm: number
    maxInternalDirArcSec: number
    maxInternalDistMm: number
  }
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

export type SurveyReportStageView = 'initial-build' | 're-measurement'
export type SurveyReportRoleView = 'survey-unit' | 'assessment-unit'
export type SurveyAssessmentVerdictView = '合格' | '条件通过' | '待复核' | '不合格'

export type SurveyComparisonTolerancePresetView =
  | 'cpiii-tb10601'
  | 'metro-gb50308'
  | 'cp0-tb10601'
  | 'cpi-tb10601'
  | 'cpii-gps-tb10601'
  | 'cpii-traverse-tb10601'
  | 'cpii-tunnel2-tb10601'

export type SurveyReportProfileView = {
  surveyStage: SurveyReportStageView
  reportRole: SurveyReportRoleView
  projectTitle?: string
  sectionName?: string
  mileageRange?: string
  surveyUnitName?: string
  assessmentUnitName?: string
  clientUnitName?: string
  reportCode?: string
  surveyDateRange?: string
  planeInstrumentModel?: string
  heightInstrumentModel?: string
  prismHeightOffsetM?: number
  previousEpochLabel?: string
  comparisonTolerancePreset?: SurveyComparisonTolerancePresetView
}

export type SurveyComparisonSummaryView = {
  mode: 're-measurement' | 'assessment-check'
  referenceLabel: string
  matchedPlanarCount: number
  matchedHeightCount: number
  planarPointLimitMm: number
  planarAdjacentLimitMm: number
  heightPointLimitMm: number
  heightAdjacentLimitMm: number
  maxAbsDxMm: number
  maxAbsDyMm: number
  maxDpMm: number
  rmsPlanarMm: number
  maxAbsDhMm: number
  rmsHeightMm: number
  maxAdjacentPlanarMm: number
  maxAdjacentHeightMm: number
  exceededPointCount: number
  exceededAdjacentCount: number
  passed: boolean
  conclusionZh: string
  pointRows: Array<{
    id: string
    refX?: number
    refY?: number
    curX?: number
    curY?: number
    dxMm?: number
    dyMm?: number
    dpMm?: number
    refH?: number
    curH?: number
    dhMm?: number
    planarPassed: boolean
    heightPassed: boolean
    passed: boolean
  }>
  adjacentRows: Array<{
    from: string
    to: string
    distanceM: number
    ddxMm?: number
    ddyMm?: number
    ddsMm?: number
    ddhMm?: number
    planarPassed: boolean
    heightPassed: boolean
    passed: boolean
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
  reportProfile?: SurveyReportProfileView
  referenceComparisonPoints?: Array<{ id: string; x?: number; y?: number; height?: number }>
  comparisonSummary?: SurveyComparisonSummaryView | null
  reportVerdict?: {
    verdict: SurveyAssessmentVerdictView
    reasonsZh: string[]
    reportTitle: string
  } | null
  hsrLayoutAudit?: {
    overallPassed: boolean
    tb10601CodeMatchedCount: number
    totalEvaluatedPoints: number
    pairCount: number
    minLongitudinalSpacingM?: number
    maxLongitudinalSpacingM?: number
    maxPairMileageDiffM: number
    maxCpiiiSightDistanceM: number
    maxUpperTieSightDistanceM: number
    minInteriorStationRedundancy: number
    planarKnownTieCount: number
    maxPlanarTieSpacingM?: number
    heightBenchmarkCount: number
    totalHeightRouteKm: number
    checks: Array<{
      code: string
      category: string
      titleZh: string
      severity: 'pass' | 'warning' | 'fail' | 'info'
      standardLimitZh: string
      measuredValueZh: string
      detailZh: string
    }>
  } | null
  thirdSideCheck?: {
    evaluatedPairCount: number
    exceededPairCount: number
    maxSpreadMm: number
    limitMm: number
    passed: boolean
    suspectBlunders: Array<{
      stationId: string
      suspectTargetId?: string
      failedPairCount: number
      maxDeviationMm: number
      diagnosisZh: string
    }>
    rows: Array<{
      pointA: string
      pointB: string
      stationCount: number
      meanChordM: number
      spreadMm: number
      limitMm: number
      passed: boolean
      suspectStationId?: string
    }>
  } | null
  reciprocalDistanceCheck?: {
    pairCount: number
    exceededCount: number
    maxAbsDiffMm: number
    passed: boolean
    rows: Array<{
      from: string
      to: string
      forwardDistanceM: number
      backwardDistanceM: number
      diffMm: number
      limitMm: number
      passed: boolean
    }>
  } | null
  cpiiiLevelingSpecialCheck?: {
    roundTripCount: number
    leftRightSegmentCount: number
    exceededCount: number
    passed: boolean
    rows: Array<{
      kind: 'round-trip' | 'left-right-route'
      label: string
      lengthKm: number
      discrepancyMm: number
      limitMm: number
      passed: boolean
    }>
  } | null
  stationMeteorologyAudit?: Array<{
    stationId: string
    temperatureC: number
    pressureHpa: number
    ppmCorrection: number
    prismConstantOffsetMm: number
    affectedDistanceCount: number
    maxDistanceCorrectionMm: number
  }>
  bridgeTrigResults?: Array<{
    fromId: string
    toId: string
    roundCount: number
    meanDeltaHeightM: number
    interRoundSpreadMm: number
    interRoundLimitMm: number
    meanSightImbalanceM: number
    passed: boolean
  }>
  sectionOverlapSummary?: {
    overlapPointCount: number
    overlapPairEstimate: number
    minRequiredPoints: number
    countPassed: boolean
    maxAbsDxMm: number
    maxAbsDyMm: number
    maxAbsDhMm: number
    diffPassed: boolean
    overallPassed: boolean
    selectedTiePairCount: number
    recommendedPlanarTiePoints: Array<{ id: string; x: number; y: number }>
    conclusionZh: string
  } | null
  projectionDeformationCheck?: {
    meanYOffsetKm: number
    netDeformationMmPerKm: number
    limitMmPerKm: number
    passed: boolean
    detailZh: string
  } | null
  dualProjectionZoneSummary?: {
    overlapLengthM: number
    minRequiredOverlapLengthM: number
    overlapLengthPassed: boolean
    zone1Label: string
    zone2Label: string
    commonPointCount: number
    summaryZh: string
  } | null
  homogeneousUpdateSummary?: {
    exceededPointIds: string[]
    anchorKnownPointIds: string[]
    maxBoundaryAdjacentErrorMm: number
    passed: boolean
    summaryZh: string
  } | null
  archiveRootRelativePath?: string
  archiveFiles: SurveyArchiveFileView[]
  createdAt?: string
  updatedAt: string
}

export type GradeOptionGroupId = 'general-gb50026' | 'highway-bridge-tunnel' | 'urban-metro' | 'railway-hsr'

export const GRADE_OPTION_GROUPS: ReadonlyArray<{ id: GradeOptionGroupId; labelZh: string }> = [
  { id: 'general-gb50026', labelZh: '国家与市政通用工程测量标准（GB 50026 / CJJ/T 8 / GB 12897）' },
  { id: 'highway-bridge-tunnel', labelZh: '公路、特大桥与长大隧道独立控制网（JTG/T 3360-01）' },
  { id: 'urban-metro', labelZh: '城市轨道交通精密测量（GB/T 50308 / GB 50911）' },
  { id: 'railway-hsr', labelZh: '高速铁路与铁路精测网（TB 10601 / TB 10101）' }
]

export const PLANE_GRADE_OPTIONS: ReadonlyArray<{
  id: PlaneGradePresetId
  group: GradeOptionGroupId
  label: string
  detail: string
}> = [
  { id: 'grade-2-plane', group: 'general-gb50026', label: '二等平面控制网 / 特大桥首级网（GB 50026）', detail: '先验 ±1.0″ / ±(1mm+1ppm) · 方位角闭合 ±2.0√n″ · 相对闭合 ≤1/130000' },
  { id: 'grade-3-plane', group: 'general-gb50026', label: '国家/工程三等平面控制网（GB 50026）', detail: '先验 ±1.8″ / ±(2mm+2ppm) · 测角闭合 ±3.6√n″ · 最弱边 ≥1:80000' },
  { id: 'grade-4-plane', group: 'general-gb50026', label: '国家/工程四等平面控制网（GB 50026）', detail: '先验 ±2.5″ / ±(2mm+2ppm) · 测角闭合 ±5√n″ · 最弱边 ≥1:45000' },
  { id: 'order-1-traverse', group: 'general-gb50026', label: '工程一级导线控制网（GB 50026）', detail: '先验 ±5.0″ / ±(3mm+3ppm) · 测角闭合 ±10√n″ · 相对闭合 ≤1:15000' },
  { id: 'order-2-traverse', group: 'general-gb50026', label: '工程二级导线控制网（GB 50026）', detail: '先验 ±8.0″ / ±(5mm+5ppm) · 测角闭合 ±16√n″ · 相对闭合 ≤1:10000' },
  { id: 'order-3-traverse', group: 'general-gb50026', label: '三级 / 图根导线控制网（GB 50026 / CJJ/T 8）', detail: '先验 ±12.0″ / ±(5mm+5ppm) · 测角闭合 ±24√n″ · 相对闭合 ≤1:5000' },
  { id: 'highway-tunnel-traverse', group: 'highway-bridge-tunnel', label: '公路长大隧道洞内精密导线网（JTG/T 3360-01）', detail: '测角 ±1.8″ · 测距 ±(2mm+2ppm) · 相对闭合 ≤1:50000 · 贯通控制' },
  { id: 'metro-precision', group: 'urban-metro', label: '城市轨道交通精密导线网（GB/T 50308）', detail: '先验 ±2.5″ / ±(2mm+2ppm) · 导线全长闭合 ≤1:40000 · 最弱点 ≤15mm' },
  { id: 'cpiii-1sec', group: 'railway-hsr', label: '轨道控制网 CPIII（1″级 · TB 10601 / GB 50308）', detail: '先验 ±1.0″ / ±(1mm+1.5ppm) · 自由网 ≤3″/2mm · 约束联测 ≤4″/4mm · 相邻相对 ≤1.0mm' },
  { id: 'cpiii-05sec', group: 'railway-hsr', label: '高铁精密轨道控制网 CPIII（0.5″级 · TB 10601）', detail: '先验 ±0.5″ / ±(1mm+1ppm) · 测回距离较差 ≤1.0mm · 相邻相对 ≤1.0mm' },
  { id: 'hsr-cpii-traverse', group: 'railway-hsr', label: '高铁 CPII 线路平面控制网（三等导线/GPS 400~800m · TB 10601）', detail: '测角中误差 ≤1.8″ · 边长 ±(1mm+1ppm) · 相对闭合差 ≤1/55000 · 相邻相对 ≤8mm' },
  { id: 'hsr-cpii-tunnel-grade2', group: 'railway-hsr', label: '高铁长大隧道 CPII 二等导线网（附合长 >7km · TB 10601）', detail: '测角中误差 ≤1.0″ · 方位角闭合 ±2.0√n″ · 相对闭合差 ≤1/80000 · 相邻相对 ≤8mm' },
  { id: 'hsr-cpi-gps', group: 'railway-hsr', label: '高铁 CPI 基础平面控制网（二等 GPS ≤4km · TB 10601）', detail: '相邻点相对中误差 ≤10mm · 复测相对精度 ≤1/130000' },
  { id: 'hsr-cp0-gps', group: 'railway-hsr', label: '高铁 CP0 框架基准控制网（GPS 50km · TB 10601）', detail: '相邻点相对中误差 ≤20mm · 全线基准框架' }
]

export const HEIGHT_GRADE_OPTIONS: ReadonlyArray<{
  id: HeightGradePresetId
  group: GradeOptionGroupId
  label: string
  detail: string
}> = [
  { id: 'leveling-grade-1', group: 'general-gb50026', label: '国家一等精密水准（±2√L mm · GB/T 12897）', detail: '每公里全中误差 μ ≤ 1.0 mm/√km · 偶然中误差 MΔ ≤ 0.45 mm/√km' },
  { id: 'leveling-grade-2', group: 'general-gb50026', label: '国家/线路二等精密水准（±4√L mm · GB/T 12897 / TB 10601）', detail: '每公里全中误差 μ ≤ 2.0 mm/√km · 偶然中误差 MΔ ≤ 1.0 mm/√km · 山区按 ±0.8√n' },
  { id: 'leveling-grade-3', group: 'general-gb50026', label: '国家/工程三等水准（±12√L mm · GB/T 12898）', detail: '每公里全中误差 μ ≤ 6.0 mm/√km · 偶然中误差 MΔ ≤ 3.0 mm/√km' },
  { id: 'leveling-grade-4', group: 'general-gb50026', label: '国家/工程四等水准（±20√L mm · GB/T 12898）', detail: '每公里全中误差 μ ≤ 10.0 mm/√km · 偶然中误差 MΔ ≤ 5.0 mm/√km' },
  { id: 'municipal-ordinary-leveling', group: 'general-gb50026', label: '图根 / 普通工程水准（±40√L mm · GB 50026）', detail: '市政场平与施工普通水准控制 · 闭合差 ±40√L mm' },
  { id: 'trig-height-grade-4', group: 'general-gb50026', label: '四等光电测距三角高程网（±20√L mm · GB 50026）', detail: '对向电磁波三角高程平差 · 自动顾及地球曲率与大气折光改正' },
  { id: 'trig-height-grade-2', group: 'highway-bridge-tunnel', label: '桥隧跨河二/三等光电三角高程网（±12√L mm · GB 50026 / JTG）', detail: '特大桥与长大隧道跨河中间设站 / 对向电磁波三角高程传递平差' },
  { id: 'metro-precision-leveling', group: 'urban-metro', label: '地铁轨道交通精密水准（±8√L mm · GB/T 50308）', detail: '每公里全中误差 μ ≤ 2.0 mm/√km · 适用于地铁地面/联系/地下高程网' },
  { id: 'monitoring-grade-2', group: 'urban-metro', label: '变形监测Ⅱ级水准（±0.3√n 或 ±4√L mm · GB 50911）', detail: '运营期与深基坑结构沉降监测基准网 · 单站高差较差 ≤ 0.4 mm' },
  { id: 'hsr-cpiii-precision-leveling', group: 'railway-hsr', label: '高铁 CPIII 精密水准控制网（矩形环 ±8√L · 左右 ±6√K · TB 10601）', detail: 'MΔ ≤ 2.0 mm/km · MW ≤ 4.0 mm/km · 附合长 ≤3km · 至少联测 3 个水准基点' }
]

export const ARCHIVE_CATEGORIES: ReadonlyArray<{
  id: SurveyArchiveCategory
  titleZh: string
  descZh: string
}> = [
  { id: '01_原始观测数据', titleZh: '01_原始观测数据', descZh: '原始外业观测手簿（.suc / .in1 / .in2 / .dat / .gsi / .sdr / .xlsx）与 SHA-256 校验台账' },
  { id: '02_已知点与网形配置', titleZh: '02_已知点与网形配置', descZh: '控制网网形与误差椭圆图（.png / AutoCAD .dxf）、已知控制点表及科傻输入（.in2 / .in1）' },
  { id: '03_外业测站检核', titleZh: '03_外业测站检核', descZh: '全站仪多测回限差表、电子水准视距差检核表、多站几何检核与路线闭合差表' },
  { id: '04_严密平差报告', titleZh: '04_严密平差报告', descZh: '匹配工程场景的建网/复测平差技术报告与评估报告（.docx / .pdf / .md）及科傻结果（.ou2 / .ou1）' },
  { id: '05_控制点成果表', titleZh: '05_控制点成果表', descZh: '平面与高程控制点成果表（.csv / .xlsx；高铁 CPIII 场景同步附铁路 .cor / .our 与送审四表）' }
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

export type CpiiiIntersectionAuditSummary = {
  isFreeStationCpiii: boolean
  totalControlPointCount: number
  qualifiedMin3RayCount: number
  transitionUnder3RayCount: number
  meanRayCount: number
  minRayCount: number
  maxRayCount: number
  exemplarStationId: string | null
  rayStationsByPointId: ReadonlyMap<string, string[]>
  targetsByStationId: ReadonlyMap<string, string[]>
}

export function computeCpiiiIntersectionAudit(
  points: ReadonlyArray<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }>,
  edges: ReadonlyArray<{ from: string; to: string }>
): CpiiiIntersectionAuditSummary {
  const byId = new Map(points.map((p) => [p.id, p]))
  const stationIds = points.filter((p) => p.role === 'station').map((p) => p.id)
  const seen = new Set<string>()
  const rayStationsMap = new Map<string, Set<string>>()
  const stationTargetsMap = new Map<string, Set<string>>()

  for (const pt of points) {
    if (pt.role !== 'station') rayStationsMap.set(pt.id, new Set())
    else stationTargetsMap.set(pt.id, new Set())
  }

  for (const e of edges) {
    const a = byId.get(e.from)
    const b = byId.get(e.to)
    if (!a || !b || a.id === b.id) continue
    const k = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
    if (seen.has(k)) continue
    seen.add(k)
    if (a.role === 'station' && b.role !== 'station') {
      rayStationsMap.get(b.id)?.add(a.id)
      stationTargetsMap.get(a.id)?.add(b.id)
    } else if (b.role === 'station' && a.role !== 'station') {
      rayStationsMap.get(a.id)?.add(b.id)
      stationTargetsMap.get(b.id)?.add(a.id)
    }
  }

  const controlPts = points.filter((p) => p.role !== 'station')
  const counts = controlPts.map((p) => rayStationsMap.get(p.id)?.size ?? 0)
  const qualifiedMin3RayCount = counts.filter((c) => c >= 3).length
  const transitionUnder3RayCount = counts.filter((c) => c < 3).length
  const meanRayCount =
    counts.length > 0 ? counts.reduce((acc, c) => acc + c, 0) / counts.length : 0

  let exemplarStationId: string | null = null
  if (stationIds.length > 0) {
    const richStations = stationIds.filter((id) => (stationTargetsMap.get(id)?.size ?? 0) >= 6)
    const pool = richStations.length > 0 ? richStations : stationIds
    exemplarStationId = pool[Math.floor(pool.length / 2)] ?? null
  }

  const rayStationsByPointId = new Map<string, string[]>()
  for (const [k, v] of rayStationsMap.entries()) rayStationsByPointId.set(k, [...v])
  const targetsByStationId = new Map<string, string[]>()
  for (const [k, v] of stationTargetsMap.entries()) targetsByStationId.set(k, [...v])

  return {
    isFreeStationCpiii: stationIds.length >= 2 && seen.size >= 4,
    totalControlPointCount: controlPts.length,
    qualifiedMin3RayCount,
    transitionUnder3RayCount,
    meanRayCount,
    minRayCount: counts.length > 0 ? Math.min(...counts) : 0,
    maxRayCount: counts.length > 0 ? Math.max(...counts) : 0,
    exemplarStationId,
    rayStationsByPointId,
    targetsByStationId
  }
}

export function PlaneNetworkDiagram({
  points,
  edges,
  candidateIds,
  ellipsesById,
  observationResiduals,
  showEllipses = false,
  isHsrCpiii = true
}: {
  points: ReadonlyArray<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }>
  edges: ReadonlyArray<{ from: string; to: string }>
  candidateIds: ReadonlySet<string>
  ellipsesById?: ReadonlyMap<string, { majorMm: number; minorMm: number; azimuthDeg: number }>
  observationResiduals?: ReadonlyArray<PlaneAdjustmentSolutionView['observations'][number]>
  showEllipses?: boolean
  isHsrCpiii?: boolean
}): ReactElement {
  const [viewModeChoice, setViewModeChoice] = useState<'auto' | 'cpiii-schematic' | 'unfolded' | 'true-plan'>('auto')
  const [showSingleStationFan, setShowSingleStationFan] = useState(true)
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null)
  const [hoveredPointId, setHoveredPointId] = useState<string | null>(null)
  const [planZoom, setPlanZoom] = useState(1)
  const [viewZoom, setViewZoom] = useState(1)
  const [viewPan, setViewPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [selectedEdgeKey, setSelectedEdgeKey] = useState<{ from: string; to: string; key: string } | null>(null)
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false
  })

  const residualsByPair = useMemo(() => {
    const map = new Map<string, PlaneAdjustmentSolutionView['observations'][number][]>()
    if (!observationResiduals?.length) return map
    for (const obs of observationResiduals) {
      const k1 = `${obs.station}|${obs.target}`
      const k2 = `${obs.target}|${obs.station}`
      const list1 = map.get(k1) ?? []
      list1.push(obs)
      map.set(k1, list1)
      if (k2 !== k1) {
        const list2 = map.get(k2) ?? []
        list2.push(obs)
        map.set(k2, list2)
      }
    }
    return map
  }, [observationResiduals])

  const resetCanvasView = (): void => {
    setViewZoom(1)
    setViewPan({ x: 0, y: 0 })
  }

  const cpiiiAudit = useMemo(() => computeCpiiiIntersectionAudit(points, edges), [points, edges])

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
    const isFreeStationCpiii = stationPts.length >= 2
    const isCorridor = aspectRatio > 4.5 || isFreeStationCpiii

    // Construct full-span smooth curvilinear centerline spine across [minU, maxU]
    let rawSpine: Array<{ x: number; y: number }> = []
    const binCount = Math.min(18, Math.max(3, Math.round(spanU / 60)))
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

    // Ensure upper/lower rail convention puts 's*' (up-line / left-side) on top when present
    const sRailPts = curvilinear.filter((p) => /^s\d/i.test(p.id))
    const sRailMeanD =
      sRailPts.length > 0
        ? sRailPts.reduce((acc, p) => acc + p.d, 0) / sRailPts.length
        : 0
    const flipSign = sRailPts.length > 0 && sRailMeanD < -0.05 ? -1 : 1
    const normalized = curvilinear.map((p) => ({ ...p, d: p.d * flipSign }))
    const byId = new Map(normalized.map((p) => [p.id, p]))

    // Build authentic observation edges ONLY from real field measurements (NO fabricated CPIII-to-CPIII rail lines!)
    const seenEdge = new Set<string>()
    const sightRays: Array<{ key: string; from: string; to: string; stationId: string }> = []
    const directBaselines: Array<{ key: string; from: string; to: string }> = []

    for (const e of edges) {
      const a = byId.get(e.from)
      const b = byId.get(e.to)
      if (!a || !b || a.id === b.id) continue
      const k = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
      if (seenEdge.has(k)) continue
      seenEdge.add(k)

      if (a.role === 'station' && b.role !== 'station') {
        sightRays.push({ key: k, from: a.id, to: b.id, stationId: a.id })
      } else if (b.role === 'station' && a.role !== 'station') {
        sightRays.push({ key: k, from: b.id, to: a.id, stationId: b.id })
      } else if (a.role === 'station' && b.role === 'station') {
        sightRays.push({ key: k, from: a.id, to: b.id, stationId: a.id })
      } else {
        directBaselines.push({ key: k, from: a.id, to: b.id })
      }
    }

    const orderedStations = normalized.filter((p) => p.role === 'station').sort((a, b) => a.s - b.s)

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
      isFreeStationCpiii,
      isCorridor,
      orderedStations,
      principalAngleRad: angle,
      totalLengthM: Math.max(...normalized.map((p) => p.s)) - Math.min(...normalized.map((p) => p.s)),
      curveSagittaM,
      sightRays,
      directBaselines
    }
  }, [points, edges])

  const effectiveMode: 'cpiii-schematic' | 'unfolded' | 'true-plan' =
    viewModeChoice === 'auto'
      ? geometry?.isFreeStationCpiii
        ? 'cpiii-schematic'
        : geometry?.isCorridor
          ? 'unfolded'
          : 'true-plan'
      : viewModeChoice

  const layout = useMemo(() => {
    if (!geometry) return null
    const autoBaseWidth =
      effectiveMode === 'cpiii-schematic'
        ? Math.max(900, Math.min(1360, geometry.orderedStations.length * 52))
        : 900
    const width = Math.round(autoBaseWidth * planZoom)
    const height = 286
    const padX = 52
    const padY = 44

    if (effectiveMode === 'cpiii-schematic') {
      // Railway Design Institute Standard CPIII Diagram (铁四院 HSR_CPIII / 中铁咨询 图4.2-1 / TB 10601):
      // Upper horizontal trackside row: Up/Left CPIII hollow circles ○
      // Center horizontal axis: Free-station solid circles ●
      // Lower horizontal trackside row: Down/Right CPIII hollow circles ○
      const minS = Math.min(...geometry.normalized.map((p) => p.s))
      const maxS = Math.max(...geometry.normalized.map((p) => p.s))
      const spanS = Math.max(1e-3, maxS - minS)
      const scaleS = (width - padX * 2) / spanS

      const yTop = 62
      const yMid = 143
      const yBottom = 224

      const rawMapped = geometry.normalized.map((p) => {
        const sx = padX + (p.s - minS) * scaleS
        let sy = yMid
        let rowTag: 'top' | 'mid' | 'bottom' | 'top-ext' | 'bottom-ext' = 'mid'
        if (p.role === 'station') {
          sy = yMid
          rowTag = 'mid'
        } else {
          const isUpperById = /^s\d/i.test(p.id)
          const isLowerById = /^x\d/i.test(p.id)
          const isUpper = isUpperById ? true : isLowerById ? false : p.d >= 0
          if (p.role === 'known' || candidateIds.has(p.id)) {
            sy = isUpper ? yTop - 22 : yBottom + 22
            rowTag = isUpper ? 'top-ext' : 'bottom-ext'
          } else {
            sy = isUpper ? yTop : yBottom
            rowTag = isUpper ? 'top' : 'bottom'
          }
        }
        return {
          ...p,
          sx,
          sy,
          rowTag,
          labelOffsetY: 0,
          localRefAngleRad: p.tangentRad
        }
      })

      // Prevent horizontal symbol/label overlap within each row while keeping true longitudinal order
      for (const targetRow of ['top', 'bottom', 'mid', 'top-ext', 'bottom-ext'] as const) {
        const rowPts = rawMapped.filter((m) => m.rowTag === targetRow).sort((a, b) => a.sx - b.sx)
        const minGapPx = targetRow === 'mid' ? 20 : 22
        for (let i = 1; i < rowPts.length; i += 1) {
          const prev = rowPts[i - 1]!
          const curr = rowPts[i]!
          if (curr.sx - prev.sx < minGapPx) {
            curr.sx = Math.min(width - 24, prev.sx + minGapPx)
          }
        }
        rowPts.forEach((pt, idx) => {
          const tightPrev = idx > 0 && pt.sx - rowPts[idx - 1]!.sx < 38
          if (targetRow === 'top' || targetRow === 'top-ext') {
            pt.labelOffsetY = tightPrev && idx % 2 === 1 ? -19 : -10
          } else if (targetRow === 'bottom' || targetRow === 'bottom-ext') {
            pt.labelOffsetY = tightPrev && idx % 2 === 1 ? 24 : 15
          } else {
            pt.labelOffsetY = idx % 2 === 0 ? 15 : -9
          }
        })
      }

      return {
        width,
        height,
        yTop,
        yMid,
        yBottom,
        mapped: rawMapped,
        byId: new Map(rawMapped.map((m) => [m.id, m]))
      }
    }

    if (effectiveMode === 'unfolded') {
      const minS = Math.min(...geometry.normalized.map((p) => p.s))
      const maxS = Math.max(...geometry.normalized.map((p) => p.s))
      const maxAbsD = Math.max(1.5, ...geometry.normalized.map((p) => Math.abs(p.d)))
      const spanS = Math.max(1e-3, maxS - minS)
      const scaleS = (width - padX * 2) / spanS
      const scaleD = (height - padY * 2) / (2 * maxAbsD)
      const mapped = geometry.normalized.map((p) => ({
        ...p,
        sx: padX + (p.s - minS) * scaleS,
        sy: height / 2 - p.d * scaleD,
        rowTag: (p.role === 'station' ? 'mid' : p.d >= 0 ? 'top' : 'bottom') as 'top' | 'mid' | 'bottom' | 'top-ext' | 'bottom-ext',
        labelOffsetY: p.d >= 0 ? -10 : 15,
        localRefAngleRad: p.tangentRad
      }))
      return {
        width,
        height,
        yTop: padY,
        yMid: height / 2,
        yBottom: height - padY,
        mapped,
        byId: new Map(mapped.map((m) => [m.id, m]))
      }
    }

    // 1:1 True Isometric Coordinate View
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
      rowTag: (p.role === 'station' ? 'mid' : p.v >= 0 ? 'top' : 'bottom') as 'top' | 'mid' | 'bottom' | 'top-ext' | 'bottom-ext',
      labelOffsetY: p.v >= 0 ? -10 : 15,
      localRefAngleRad: geometry.principalAngleRad
    }))
    return {
      width,
      height,
      yTop: padY,
      yMid: height / 2,
      yBottom: height - padY,
      mapped,
      byId: new Map(mapped.map((m) => [m.id, m]))
    }
  }, [geometry, effectiveMode, planZoom, candidateIds])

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

  const userFocusId = hoveredPointId ?? selectedPointId
  const activeHighlightId =
    userFocusId ??
    (effectiveMode === 'cpiii-schematic' && showSingleStationFan ? cpiiiAudit.exemplarStationId : null)
  const activeFocusPt = userFocusId ? layout.byId.get(userFocusId) : undefined
  const activePointStations = userFocusId ? (cpiiiAudit.rayStationsByPointId.get(userFocusId) ?? []) : []
  const activeStationTargets = userFocusId ? (cpiiiAudit.targetsByStationId.get(userFocusId) ?? []) : []

  const pxPerMm = 20 / maxMajMm

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/90 bg-white p-3 shadow-2xs dark:border-white/10 dark:bg-slate-950/70">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/75 pb-2 text-[11px] dark:border-white/10">
        <div className="flex flex-wrap items-center gap-1.5">
          {geometry.isFreeStationCpiii ? (
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-white/10 dark:bg-white/5">
              <button
                type="button"
                onClick={() => setViewModeChoice('cpiii-schematic')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'cpiii-schematic'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                标准 CPIII 边角交会网形图
              </button>
              <button
                type="button"
                onClick={() => setViewModeChoice('unfolded')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'unfolded'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                真实轨距展开图
              </button>
              <button
                type="button"
                onClick={() => setViewModeChoice('true-plan')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'true-plan'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                1:1 真实坐标曲线图
              </button>
            </div>
          ) : geometry.isCorridor ? (
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-white/10 dark:bg-white/5">
              <button
                type="button"
                onClick={() => setViewModeChoice('unfolded')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  effectiveMode === 'unfolded'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                沿线路中心线展开图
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

          {geometry.isFreeStationCpiii && effectiveMode === 'cpiii-schematic' ? (
            <button
              type="button"
              onClick={() => setShowSingleStationFan((v) => !v)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                showSingleStationFan
                  ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-400/30 dark:bg-blue-500/15 dark:text-blue-200'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'
              }`}
            >
              {showSingleStationFan ? '单站交会扇面示意：开' : '单站交会扇面示意：关'}
            </button>
          ) : null}

          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
            <span>横向比例:</span>
            {[1, 2, 3].map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setPlanZoom(z)}
                className={`rounded px-1.5 py-0.5 font-mono font-semibold ${
                  planZoom === z
                    ? 'bg-slate-800 text-white dark:bg-blue-600'
                    : 'hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
              >
                {z}x
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
            <button
              type="button"
              onClick={() => setViewZoom((z) => Math.max(0.6, Number((z / 1.25).toFixed(2))))}
              aria-label="缩小画布"
              className="rounded px-1.5 py-0.5 font-mono font-semibold hover:bg-slate-100 dark:hover:bg-white/10"
            >
              −
            </button>
            <span className="min-w-[38px] text-center font-mono">{Math.round(viewZoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setViewZoom((z) => Math.min(4, Number((z * 1.25).toFixed(2))))}
              aria-label="放大画布"
              className="rounded px-1.5 py-0.5 font-mono font-semibold hover:bg-slate-100 dark:hover:bg-white/10"
            >
              +
            </button>
            <button
              type="button"
              onClick={resetCanvasView}
              className="rounded px-1.5 py-0.5 font-medium hover:bg-slate-100 dark:hover:bg-white/10"
            >
              适配画布
            </button>
          </div>
        </div>

        <div className="text-[11px] text-slate-600 dark:text-slate-300">
          {activeFocusPt ? (
            <span className="font-semibold text-blue-700 dark:text-blue-300">
              {activeFocusPt.role === 'station'
                ? `自由测站 ${activeFocusPt.id}：多测回实测交会 ${activeStationTargets.length} 点（${activeStationTargets.join(', ')}）`
                : `控制点 ${activeFocusPt.id}：共受 ${activePointStations.length} 条观测边交会（${
                    activePointStations.length >= 3 ? '满足 ≥3 边规范' : '区间端头过渡点 <3 边'
                  }${activePointStations.length > 0 ? ` · 测站: ${activePointStations.join(', ')}` : ''}）`}
            </span>
          ) : geometry.isFreeStationCpiii ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                ≥3条观测边达标 {cpiiiAudit.qualifiedMin3RayCount}/{cpiiiAudit.totalControlPointCount} 点（点均 {cpiiiAudit.meanRayCount.toFixed(1)} 边）
              </span>
              {cpiiiAudit.transitionUnder3RayCount > 0 ? (
                <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                  端头过渡(&lt;3边) {cpiiiAudit.transitionUnder3RayCount} 点
                </span>
              ) : null}
              <span className="text-slate-500 dark:text-slate-400">· 悬停任一 CPIII 点○或测站●可检视交会边</span>
            </span>
          ) : (
            <span>网长约 {geometry.totalLengthM.toFixed(0)} m · 悬停或点击点位可高亮关联观测边</span>
          )}
        </div>
      </div>

      <div className="relative overflow-x-auto rounded-lg border border-slate-100 bg-white dark:border-white/5 dark:bg-slate-950">
        {selectedEdgeKey ? (() => {
          const edgeObs = residualsByPair.get(`${selectedEdgeKey.from}|${selectedEdgeKey.to}`) ?? []
          const ptA = layout.byId.get(selectedEdgeKey.from)
          const ptB = layout.byId.get(selectedEdgeKey.to)
          const distM = ptA && ptB ? Math.hypot(ptA.x - ptB.x, ptA.y - ptB.y) : null
          return (
            <div
              data-testid="plane-edge-inspection-popover"
              className="absolute right-3 top-3 z-20 w-[290px] rounded-lg border border-slate-200 bg-white/96 p-2.5 text-[11px] shadow-lg backdrop-blur-xs dark:border-white/15 dark:bg-slate-900/96"
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-200/75 pb-1.5 dark:border-white/10">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  观测边检视：{selectedEdgeKey.from} → {selectedEdgeKey.to}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedEdgeKey(null)}
                  className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                  aria-label="关闭边检视"
                >
                  ×
                </button>
              </div>
              {distM !== null ? (
                <p className="mt-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                  几何边长：{distM.toFixed(3)} m
                </p>
              ) : null}
              {edgeObs.length > 0 ? (
                <div className="mt-1.5 max-h-40 space-y-1.5 overflow-y-auto">
                  {edgeObs.map((obs) => (
                    <div
                      key={obs.id}
                      className={`rounded-md border px-2 py-1 ${
                        obs.outlier
                          ? 'border-rose-300 bg-rose-50/75 dark:border-rose-500/40 dark:bg-rose-500/10'
                          : 'border-slate-200/80 bg-slate-50/75 dark:border-white/10 dark:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-medium text-slate-800 dark:text-slate-200">
                        <span>{obs.type === 'distance' ? '边长观测' : obs.type === 'direction' ? '方向观测' : obs.type}</span>
                        {obs.outlier ? (
                          <span className="rounded bg-rose-600 px-1 py-0.5 text-[9.5px] font-bold text-white">Baarda 粗差</span>
                        ) : (
                          <span className="text-[10px] text-emerald-700 dark:text-emerald-300">合格</span>
                        )}
                      </div>
                      <div className="mt-0.5 grid grid-cols-3 gap-1 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                        <span>v={obs.residual >= 0 ? '+' : ''}{obs.residual.toFixed(2)}{obs.unit === 'arcsec' ? '″' : 'mm'}</span>
                        <span>|w|={Math.abs(obs.baardaW).toFixed(2)}</span>
                        <span>r={obs.redundancy.toFixed(2)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                  完成严密平差后可在此查看方向/边长残差 v 与 Baarda w 检验值。
                </p>
              )}
            </div>
          )
        })() : null}
        <svg
          viewBox={`${(layout.width / 2 - layout.width / (2 * viewZoom) - viewPan.x).toFixed(1)} ${(layout.height / 2 - layout.height / (2 * viewZoom) - viewPan.y).toFixed(1)} ${(layout.width / viewZoom).toFixed(1)} ${(layout.height / viewZoom).toFixed(1)}`}
          style={planZoom > 1 || layout.width > 960 ? { minWidth: `${layout.width}px` } : undefined}
          className="h-[272px] w-full cursor-grab select-none active:cursor-grabbing"
          role="img"
          aria-label="平面控制网多站边角交会拓扑与点位误差椭圆图"
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 4) return
            e.preventDefault()
            const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14
            setViewZoom((z) => Math.max(0.6, Math.min(4, Number((z * factor).toFixed(3)))))
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, origX: viewPan.x, origY: viewPan.y, moved: false }
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.active) return
            const dx = e.clientX - dragRef.current.startX
            const dy = e.clientY - dragRef.current.startY
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true
            setViewPan({
              x: dragRef.current.origX + dx / viewZoom,
              y: dragRef.current.origY + dy / viewZoom
            })
          }}
          onPointerUp={() => { dragRef.current.active = false }}
          onPointerLeave={() => { dragRef.current.active = false }}
        >
          <defs>
            <marker
              id="cpiii-sight-arrow"
              viewBox="0 0 10 10"
              refX="9.2"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#1d4ed8" />
            </marker>
          </defs>

          {/* Subtle railway trackside & centerline reference guides in standard CPIII schematic mode */}
          {effectiveMode === 'cpiii-schematic' ? (
            <g>
              <line
                x1={28}
                y1={layout.yTop}
                x2={layout.width - 24}
                y2={layout.yTop}
                stroke="#e2e8f0"
                strokeWidth={1}
                strokeDasharray="2 3"
              />
              <line
                x1={28}
                y1={layout.yMid}
                x2={layout.width - 24}
                y2={layout.yMid}
                stroke="#cbd5e1"
                strokeWidth={1}
                strokeDasharray="6 4"
              />
              <line
                x1={28}
                y1={layout.yBottom}
                x2={layout.width - 24}
                y2={layout.yBottom}
                stroke="#e2e8f0"
                strokeWidth={1}
                strokeDasharray="2 3"
              />
              <text x={12} y={layout.yTop + 3} className="fill-slate-400 text-[9px] font-semibold">
                上/左轨
              </text>
              <text x={12} y={layout.yMid + 3} className="fill-slate-400 text-[9px] font-semibold">
                设站线
              </text>
              <text x={12} y={layout.yBottom + 3} className="fill-slate-400 text-[9px] font-semibold">
                下/右轨
              </text>
            </g>
          ) : null}

          {/* Layer 1: Direct Control Point Baselines (classic traverse / triangulation networks) */}
          {geometry.directBaselines.map((edge) => {
            const a = layout.byId.get(edge.from)
            const b = layout.byId.get(edge.to)
            if (!a || !b) return null
            const isSelectedEdge = selectedEdgeKey?.key === edge.key
            const hasOutlier = (residualsByPair.get(`${edge.from}|${edge.to}`) ?? []).some((o) => o.outlier)
            const isHighlighted =
              isSelectedEdge || (activeHighlightId !== null && (edge.from === activeHighlightId || edge.to === activeHighlightId))
            return (
              <g
                key={`base-${edge.key}`}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (!dragRef.current.moved) setSelectedEdgeKey({ from: edge.from, to: edge.to, key: edge.key })
                }}
              >
                <line
                  x1={a.sx}
                  y1={a.sy}
                  x2={b.sx}
                  y2={b.sy}
                  stroke={hasOutlier ? '#e11d48' : isHighlighted ? '#1d4ed8' : '#1e293b'}
                  strokeOpacity={isHighlighted || hasOutlier ? 0.96 : userFocusId ? 0.25 : 0.82}
                  strokeWidth={isSelectedEdge ? 2.8 : isHighlighted || hasOutlier ? 2.1 : 1.45}
                />
                <line x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="transparent" strokeWidth={9} />
              </g>
            )
          })}

          {/* Layer 2: Base Multi-Station Bian-Jiao Observation Edges (crisp solid dark X-truss) */}
          {geometry.sightRays.map((ray) => {
            const a = layout.byId.get(ray.from)
            const b = layout.byId.get(ray.to)
            if (!a || !b) return null
            const isSelectedEdge = selectedEdgeKey?.key === ray.key
            const hasOutlier = (residualsByPair.get(`${ray.from}|${ray.to}`) ?? []).some((o) => o.outlier)
            const isHighlighted =
              activeHighlightId !== null && (ray.from === activeHighlightId || ray.to === activeHighlightId)
            if (isHighlighted && !isSelectedEdge) return null
            return (
              <g
                key={`ray-${ray.key}`}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (!dragRef.current.moved) setSelectedEdgeKey({ from: ray.from, to: ray.to, key: ray.key })
                }}
              >
                <line
                  x1={a.sx}
                  y1={a.sy}
                  x2={b.sx}
                  y2={b.sy}
                  className={hasOutlier ? 'stroke-rose-600' : isSelectedEdge ? 'stroke-blue-600' : 'stroke-slate-800 dark:stroke-slate-300'}
                  strokeOpacity={isSelectedEdge || hasOutlier ? 0.96 : userFocusId ? 0.2 : 0.72}
                  strokeWidth={isSelectedEdge ? 2.6 : hasOutlier ? 2 : 1.15}
                />
                <line x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="transparent" strokeWidth={8} />
              </g>
            )
          })}

          {/* Layer 3: Highlighted Directional Sight Rays (● ──▶ ○) matching Railway Institute CPIII Diagram */}
          {activeHighlightId
            ? geometry.sightRays.map((ray) => {
                if (ray.from !== activeHighlightId && ray.to !== activeHighlightId) return null
                const a = layout.byId.get(ray.from)
                const b = layout.byId.get(ray.to)
                if (!a || !b) return null
                return (
                  <g
                    key={`ray-hi-${ray.key}`}
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!dragRef.current.moved) setSelectedEdgeKey({ from: ray.from, to: ray.to, key: ray.key })
                    }}
                  >
                    <line
                      x1={a.sx}
                      y1={a.sy}
                      x2={b.sx}
                      y2={b.sy}
                      stroke="#1d4ed8"
                      strokeOpacity={0.96}
                      strokeWidth={2.05}
                      markerEnd="url(#cpiii-sight-arrow)"
                    />
                    <line x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="transparent" strokeWidth={9} />
                  </g>
                )
              })
            : null}

          {/* Layer 4: Point Error Ellipses */}
          {showEllipses && ellipsesById
            ? layout.mapped.map((pt) => {
                if (pt.role === 'known') return null
                const el = ellipsesById.get(pt.id)
                if (!el || el.majorMm <= 0) return null
                const rx = Math.max(3, Math.min(26, el.majorMm * pxPerMm))
                const ry = Math.max(2, Math.min(22, el.minorMm * pxPerMm))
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

          {/* Layer 5: Authentic Railway Symbols (▲ Known Control, ● Free Station, ○ Hollow CPIII Prism) */}
          {layout.mapped.map((pt) => {
            const isCandidate = candidateIds.has(pt.id) && pt.role !== 'known'
            const isFocused = activeHighlightId === pt.id
            const rayCount = cpiiiAudit.rayStationsByPointId.get(pt.id)?.length ?? 0
            const isUnder3Rays = geometry.isFreeStationCpiii && pt.role !== 'station' && rayCount > 0 && rayCount < 3
            const interactProps = {
              onMouseEnter: () => setHoveredPointId(pt.id),
              onMouseLeave: () => setHoveredPointId((prev) => (prev === pt.id ? null : prev)),
              onClick: () => setSelectedPointId((prev) => (prev === pt.id ? null : pt.id)),
              style: { cursor: 'pointer' as const }
            }

            if (pt.role === 'known') {
              return (
                <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                  {isFocused ? <circle r={10} className="fill-rose-500/20" /> : null}
                  <polygon
                    points="0,-8 7.5,6 -7.5,6"
                    className="fill-rose-600 stroke-white dark:stroke-slate-950"
                    strokeWidth={isFocused ? 2 : 1.3}
                  />
                  <text
                    y={pt.labelOffsetY < 0 ? pt.labelOffsetY - 2 : pt.labelOffsetY + 2}
                    textAnchor="middle"
                    style={{ paintOrder: 'stroke' }}
                    stroke="var(--ds-card)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    className="fill-rose-700 text-[10px] font-bold dark:fill-rose-300"
                  >
                    {pt.id}
                  </text>
                </g>
              )
            }

            if (pt.role === 'station') {
              return (
                <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                  {isFocused ? <circle r={9.5} className="fill-blue-500/20" /> : null}
                  <circle
                    r={isFocused ? 4.8 : 3.9}
                    className={
                      isFocused
                        ? 'fill-blue-700 stroke-white dark:fill-blue-400 dark:stroke-slate-950'
                        : 'fill-slate-900 stroke-white dark:fill-slate-100 dark:stroke-slate-950'
                    }
                    strokeWidth={1.3}
                  />
                  <text
                    y={pt.labelOffsetY}
                    textAnchor="middle"
                    style={{ paintOrder: 'stroke' }}
                    stroke="var(--ds-card)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    className={
                      isFocused
                        ? 'fill-blue-700 text-[9px] font-bold dark:fill-blue-300'
                        : 'fill-slate-700 text-[8.5px] font-semibold dark:fill-slate-300'
                    }
                  >
                    {pt.id}
                  </text>
                </g>
              )
            }

            // Standard CPIII Hollow Circle ○ (or Solid/Double Triangle for CPII candidate tie-in point)
            if (isCandidate && geometry.isFreeStationCpiii) {
              return (
                <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                  {isFocused ? <circle r={10} className="fill-emerald-500/20" /> : null}
                  <polygon
                    points="0,-7.5 7,5.5 -7,5.5"
                    className="fill-emerald-600 stroke-white dark:stroke-slate-950"
                    strokeWidth={1.3}
                  />
                  <text
                    y={pt.labelOffsetY < 0 ? pt.labelOffsetY - 1 : pt.labelOffsetY + 2}
                    textAnchor="middle"
                    style={{ paintOrder: 'stroke' }}
                    stroke="var(--ds-card)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    className="fill-emerald-800 text-[10px] font-bold dark:fill-emerald-300"
                  >
                    {pt.id}
                  </text>
                </g>
              )
            }

            return (
              <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`} {...interactProps}>
                {isFocused ? <circle r={9.5} className="fill-blue-500/20" /> : null}
                <circle
                  r={5.3}
                  className={
                    isFocused
                      ? 'fill-white stroke-blue-700 dark:fill-slate-950 dark:stroke-blue-400'
                      : isUnder3Rays
                        ? 'fill-amber-50 stroke-amber-600 dark:fill-slate-950 dark:stroke-amber-400'
                        : 'fill-white stroke-slate-900 dark:fill-slate-950 dark:stroke-slate-100'
                  }
                  strokeWidth={isFocused ? 2.4 : 1.95}
                />
                <text
                  y={pt.labelOffsetY}
                  textAnchor="middle"
                  style={{ paintOrder: 'stroke' }}
                  stroke="var(--ds-card)"
                  strokeWidth={3}
                  strokeLinejoin="round"
                  className={
                    isFocused
                      ? 'fill-blue-700 text-[9.5px] font-bold dark:fill-blue-300'
                      : isUnder3Rays
                        ? 'fill-amber-800 text-[9px] font-semibold dark:fill-amber-300'
                        : 'fill-slate-800 text-[9px] font-semibold dark:fill-slate-200'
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
              <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-slate-900 bg-white dark:border-slate-100 dark:bg-slate-950" />{' '}
              {isHsrCpiii ? 'CPIII 控制点 ○（≥3边交会）' : '待定控制点 ○'}
            </span>
            {isHsrCpiii && cpiiiAudit.transitionUnder3RayCount > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-amber-600 bg-amber-50" /> 端头过渡点 ○（&lt;3边）
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-slate-900 dark:bg-slate-100" /> 自由设站测站 ●
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0 w-0 border-x-[5px] border-b-[9px] border-x-transparent border-b-rose-600" /> 固定起算控制点 ▲
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0 w-0 border-x-[5px] border-b-[9px] border-x-transparent border-b-emerald-600" /> 联测上级控制点 ▲
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-4 bg-slate-800 dark:bg-slate-200" /> 多测回边角交会观测边
            </span>
            <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
              <span className="inline-block h-0.5 w-4 bg-blue-700" /> 单站/焦点交会方向扇面 ──▶
            </span>
            {showEllipses ? (
              <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                <span className="inline-block h-2.5 w-4 rounded-full border border-sky-600 bg-sky-500/20" /> 点位误差椭圆
              </span>
            ) : null}
          </div>
        </div>
        <div className="text-[10.5px] leading-4 text-slate-500 dark:text-slate-400">
          {isHsrCpiii
            ? '网形规范说明：参照铁路设计院 CPIII 处理软件（TB 10601）标准样式绘制，仅绘制真实全站仪多测回方向+距离交会观测边（●──○），不虚构轨排连线；区间内部每个 CPIII 空心圆点 ○ 均由连续 3～4 个自由设站实测交会形成多重菱形边角网。'
            : '网形说明：按当前工程实际外业方向与边长观测拓扑绘制（GB 50026），空心圆 ○ 表示待定控制点、实心圆 ● 表示自由测站、三角 ▲ 表示起算/联测控制点，可点击或悬停任一点位高亮关联观测边。'}
          {effectiveMode === 'cpiii-schematic' && geometry.curveSagittaM >= 1.5
            ? ` 真实线路含约 ${geometry.curveSagittaM.toFixed(1)} m 平曲线，可切换「1:1 真实坐标曲线图」检视实际平面线形。`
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
  observations: ReadonlyArray<{
    id: string
    from: string
    to: string
    observedDhM: number
    adjustedDhM?: number
    residualMm?: number
    routeLengthKm: number
    stationCount?: number
    redundancy?: number
    baardaW?: number
    mdbMm?: number
    outlier?: boolean
  }>
}): ReactElement {
  const [viewZoom, setViewZoom] = useState(1)
  const [viewPan, setViewPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [selectedObsId, setSelectedObsId] = useState<string | null>(null)
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false
  })
  const selectedObs = useMemo(
    () => (selectedObsId ? observations.find((o) => o.id === selectedObsId) ?? null : null),
    [observations, selectedObsId]
  )
  const layout = useMemo(() => {
    if (!points.length) return null
    const width = 940
    const height = 250
    const cx = width / 2
    const cy = height / 2

    // Detect HSR CPIII dual-rail rectangular loop structure (odd/even trailing numbers or >=6 points with short cross-track rungs)
    const fixedPts = points.filter((p) => p.isFixed)
    const movablePts = points.filter((p) => !p.isFixed)
    const hasShortRungs = observations.some((o) => o.routeLengthKm > 0 && o.routeLengthKm <= 0.032)
    const oddPts: typeof points[number][] = []
    const evenPts: typeof points[number][] = []
    for (const pt of movablePts) {
      const m = /(\d{2,3})$/.exec(pt.id)
      if (m) {
        const n = Number(m[1])
        if (n % 2 === 1) oddPts.push(pt)
        else evenPts.push(pt)
      }
    }
    const isRectangularCpiii =
      movablePts.length >= 4 &&
      (hasShortRungs || (oddPts.length >= 2 && evenPts.length >= 2 && Math.abs(oddPts.length - evenPts.length) <= 2))

    if (isRectangularCpiii) {
      const topRow = oddPts.length >= 2 && evenPts.length >= 2 ? oddPts : movablePts.filter((_, i) => i % 2 === 0)
      const botRow = oddPts.length >= 2 && evenPts.length >= 2 ? evenPts : movablePts.filter((_, i) => i % 2 === 1)
      const padX = 105
      const spanW = width - padX * 2
      const mapped: Array<typeof points[number] & { sx: number; sy: number; rowTag: 'top' | 'bot' | 'bm' }> = []

      topRow.forEach((pt, idx) => {
        const sx = topRow.length === 1 ? cx : padX + (idx / (topRow.length - 1)) * spanW
        mapped.push({ ...pt, sx, sy: 68, rowTag: 'top' })
      })
      botRow.forEach((pt, idx) => {
        const sx = botRow.length === 1 ? cx : padX + (idx / (botRow.length - 1)) * spanW
        mapped.push({ ...pt, sx, sy: 178, rowTag: 'bot' })
      })
      fixedPts.forEach((pt, idx) => {
        const sx =
          fixedPts.length === 1
            ? 50
            : idx === 0
              ? 48
              : idx === fixedPts.length - 1
                ? width - 48
                : padX + ((idx / Math.max(1, fixedPts.length - 1)) * spanW)
        const sy = idx % 2 === 0 ? 123 : 36
        mapped.push({ ...pt, sx, sy, rowTag: 'bm' })
      })

      const byId = new Map(mapped.map((m) => [m.id, m]))
      return { width, height, mapped, byId, isRectangularCpiii: true }
    }

    const rx = Math.min(350, Math.max(180, points.length * 42))
    const ry = 84
    const mapped = points.map((pt, idx) => {
      if (points.length <= 4) {
        const step = (width - 180) / Math.max(1, points.length - 1)
        const wave = idx % 2 === 0 ? -28 : 28
        return {
          ...pt,
          sx: points.length === 1 ? cx : 90 + idx * step,
          sy: cy + (points.length > 2 ? wave : 0),
          rowTag: 'top' as const
        }
      }
      const ang = -Math.PI / 2 + (2 * Math.PI * idx) / points.length
      return {
        ...pt,
        sx: cx + rx * Math.cos(ang),
        sy: cy + ry * Math.sin(ang),
        rowTag: 'top' as const
      }
    })
    const byId = new Map(mapped.map((m) => [m.id, m]))
    return { width, height, mapped, byId, isRectangularCpiii: false }
  }, [points, observations])

  if (!layout) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-ds-border-muted bg-slate-50/50 text-[12px] text-ds-muted dark:bg-white/[0.02]">
        导入水准或高程观测文件（.in1 / DiNi .dat / .gsi / .xlsx）后自动绘制水准路线与闭合环拓扑图
      </div>
    )
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3 dark:border-white/10 dark:bg-slate-950/60">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/75 pb-1.5 text-[10.5px] text-slate-600 dark:border-white/10 dark:text-slate-300">
        <span>滚轮缩放 · 拖拽平移 · 点击水准测段可检视残差 v 与 Baarda |w|</span>
        <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-0.5 dark:border-white/10 dark:bg-white/5">
          <button
            type="button"
            onClick={() => setViewZoom((z) => Math.max(0.6, Number((z / 1.25).toFixed(2))))}
            aria-label="缩小水准网图"
            className="rounded px-1.5 py-0.5 font-mono font-semibold hover:bg-slate-100 dark:hover:bg-white/10"
          >
            −
          </button>
          <span className="min-w-[38px] text-center font-mono">{Math.round(viewZoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setViewZoom((z) => Math.min(4, Number((z * 1.25).toFixed(2))))}
            aria-label="放大水准网图"
            className="rounded px-1.5 py-0.5 font-mono font-semibold hover:bg-slate-100 dark:hover:bg-white/10"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => { setViewZoom(1); setViewPan({ x: 0, y: 0 }) }}
            className="rounded px-1.5 py-0.5 font-medium hover:bg-slate-100 dark:hover:bg-white/10"
          >
            适配画布
          </button>
        </div>
      </div>

      {selectedObs ? (
        <div
          data-testid="leveling-edge-inspection-popover"
          className="absolute right-4 top-12 z-20 w-[270px] rounded-lg border border-slate-200 bg-white/96 p-2.5 text-[11px] shadow-lg backdrop-blur-xs dark:border-white/15 dark:bg-slate-900/96"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-200/75 pb-1 dark:border-white/10">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              水准测段：{selectedObs.from} → {selectedObs.to}
            </span>
            <button
              type="button"
              onClick={() => setSelectedObsId(null)}
              className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
              aria-label="关闭水准测段检视"
            >
              ×
            </button>
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[10.5px]">
            <dt className="text-slate-500">观测高差</dt>
            <dd className="text-right text-slate-900 dark:text-slate-100">{selectedObs.observedDhM >= 0 ? '+' : ''}{selectedObs.observedDhM.toFixed(5)} m</dd>
            {selectedObs.adjustedDhM !== undefined ? (
              <>
                <dt className="text-slate-500">平差高差</dt>
                <dd className="text-right text-slate-900 dark:text-slate-100">{selectedObs.adjustedDhM >= 0 ? '+' : ''}{selectedObs.adjustedDhM.toFixed(5)} m</dd>
              </>
            ) : null}
            <dt className="text-slate-500">路线长</dt>
            <dd className="text-right text-slate-900 dark:text-slate-100">{selectedObs.routeLengthKm.toFixed(3)} km</dd>
            {selectedObs.residualMm !== undefined ? (
              <>
                <dt className="text-slate-500">残差 v</dt>
                <dd className={`text-right font-semibold ${selectedObs.outlier ? 'text-rose-600' : 'text-emerald-700 dark:text-emerald-300'}`}>
                  {selectedObs.residualMm >= 0 ? '+' : ''}{selectedObs.residualMm.toFixed(3)} mm
                </dd>
              </>
            ) : null}
            {selectedObs.baardaW !== undefined ? (
              <>
                <dt className="text-slate-500">Baarda |w|</dt>
                <dd className={`text-right font-semibold ${selectedObs.outlier ? 'text-rose-600' : 'text-slate-900 dark:text-slate-100'}`}>
                  {Math.abs(selectedObs.baardaW).toFixed(2)}{selectedObs.outlier ? ' (超限)' : ''}
                </dd>
              </>
            ) : null}
            {selectedObs.redundancy !== undefined ? (
              <>
                <dt className="text-slate-500">多余观测 r_i</dt>
                <dd className="text-right text-slate-900 dark:text-slate-100">{selectedObs.redundancy.toFixed(2)}</dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}

      <svg
        viewBox={`${(layout.width / 2 - layout.width / (2 * viewZoom) - viewPan.x).toFixed(1)} ${(layout.height / 2 - layout.height / (2 * viewZoom) - viewPan.y).toFixed(1)} ${(layout.width / viewZoom).toFixed(1)} ${(layout.height / viewZoom).toFixed(1)}`}
        className="h-[235px] w-full cursor-grab select-none active:cursor-grabbing"
        role="img"
        aria-label={layout.isRectangularCpiii ? '高铁CPIII矩形环闭合水准路线示意图' : '高程水准路线与闭合环拓扑示意图'}
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 4) return
          e.preventDefault()
          const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14
          setViewZoom((z) => Math.max(0.6, Math.min(4, Number((z * factor).toFixed(3)))))
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, origX: viewPan.x, origY: viewPan.y, moved: false }
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return
          const dx = e.clientX - dragRef.current.startX
          const dy = e.clientY - dragRef.current.startY
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true
          setViewPan({
            x: dragRef.current.origX + dx / viewZoom,
            y: dragRef.current.origY + dy / viewZoom
          })
        }}
        onPointerUp={() => { dragRef.current.active = false }}
        onPointerLeave={() => { dragRef.current.active = false }}
      >
        <defs>
          <marker id="lvl-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" className="fill-teal-700 dark:fill-teal-400" />
          </marker>
        </defs>

        {layout.isRectangularCpiii ? (
          <>
            <line x1={80} y1={68} x2={layout.width - 80} y2={68} strokeDasharray="4 4" className="stroke-slate-300 dark:stroke-slate-800" />
            <line x1={80} y1={178} x2={layout.width - 80} y2={178} strokeDasharray="4 4" className="stroke-slate-300 dark:stroke-slate-800" />
            <text x={layout.width / 2} y={18} textAnchor="middle" className="fill-slate-500 text-[10px] font-semibold">
              高铁 CPIII 矩形闭合环精密水准路线示意图（上行侧纵向路线 + 过轨横联 + 下行侧纵向路线 + 联测水准基点 ▲）
            </text>
          </>
        ) : null}

        {observations.map((obs) => {
          const a = layout.byId.get(obs.from)
          const b = layout.byId.get(obs.to)
          if (!a || !b) return null
          const mx = (a.sx + b.sx) / 2
          const my = (a.sy + b.sy) / 2
          const isRung = layout.isRectangularCpiii && Math.abs(a.sy - b.sy) > 80 && Math.abs(a.sx - b.sx) < 90
          const isSelected = selectedObsId === obs.id
          return (
            <g
              key={obs.id}
              style={{ cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation()
                if (!dragRef.current.moved) setSelectedObsId((prev) => (prev === obs.id ? null : obs.id))
              }}
            >
              <line
                x1={a.sx}
                y1={a.sy}
                x2={b.sx}
                y2={b.sy}
                strokeWidth={isSelected ? 3 : obs.outlier ? 2.2 : isRung ? 1.8 : 1.6}
                strokeDasharray={isRung ? '3 2' : undefined}
                markerEnd="url(#lvl-arrow)"
                className={
                  isSelected
                    ? 'stroke-blue-600 dark:stroke-blue-400'
                    : obs.outlier
                      ? 'stroke-rose-500'
                      : isRung
                        ? 'stroke-indigo-600/80 dark:stroke-indigo-400/80'
                        : 'stroke-teal-700/75 dark:stroke-teal-400/75'
                }
              />
              <line x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="transparent" strokeWidth={10} />
              {observations.length <= 28 ? (
                <text x={mx} y={my - 4} textAnchor="middle" className="fill-slate-600 text-[9px] font-medium dark:fill-slate-300">
                  {obs.observedDhM >= 0 ? `+${obs.observedDhM.toFixed(4)}` : obs.observedDhM.toFixed(4)}
                </text>
              ) : null}
            </g>
          )
        })}

        {layout.mapped.map((pt) => {
          if (pt.isFixed) {
            return (
              <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`}>
                <polygon points="0,-9 8.5,7 -8.5,7" className="fill-rose-600 stroke-white dark:stroke-slate-900" strokeWidth={1.5} />
                <text y={-13} textAnchor="middle" className="fill-rose-700 text-[10px] font-bold dark:fill-rose-300">
                  {pt.id} ({pt.height.toFixed(4)}m)
                </text>
              </g>
            )
          }
          const labelY = pt.rowTag === 'top' ? -11 : 18
          return (
            <g key={pt.id} transform={`translate(${pt.sx}, ${pt.sy})`}>
              <circle r={5.5} className="fill-white stroke-teal-700 dark:fill-slate-900 dark:stroke-teal-400" strokeWidth={2} />
              <text y={labelY} textAnchor="middle" className="fill-slate-800 text-[9.5px] font-semibold dark:fill-slate-200">
                {pt.id}
              </text>
            </g>
          )
        })}
      </svg>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/75 pt-2 text-[11px] text-ds-muted dark:border-white/10">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rotate-45 bg-rose-600" /> 已知水准基点 (BM ▲)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-teal-700 bg-white" /> CPIII / 待定水准点 ○
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-teal-700" /> 纵向水准推进测段
          </span>
          {layout.isRectangularCpiii ? (
            <span className="inline-flex items-center gap-1.5 text-indigo-700 dark:text-indigo-300">
              <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-indigo-600" /> 过轨横向水准联测（构成矩形闭合环 · 检核左右路线 ±6√K）
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export function RelativePrecisionProfileChart({
  relativeEdges,
  stationIds,
  limitMm = 1.0,
  isHsrCpiii = true
}: {
  relativeEdges: ReadonlyArray<{
    from: string
    to: string
    distanceM: number
    mdxMm: number
    mdyMm: number
    mdpMm: number
  }>
  stationIds: ReadonlySet<string>
  limitMm?: number
  isHsrCpiii?: boolean
}): ReactElement | null {
  const samples = useMemo(
    () =>
      relativeEdges.filter(
        (e) => e.distanceM <= 95 && !stationIds.has(e.from) && !stationIds.has(e.to)
      ),
    [relativeEdges, stationIds]
  )

  if (samples.length < 2) return null

  const mdps = samples.map((s) => s.mdpMm)
  const minVal = Math.min(...mdps)
  const maxVal = Math.max(...mdps)
  const meanVal = mdps.reduce((a, b) => a + b, 0) / mdps.length
  const yMax = Math.max(limitMm * 1.3, maxVal * 1.2, 0.5)

  const width = 940
  const height = 215
  const padL = 52
  const padR = 28
  const padT = 26
  const padB = 38
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const xOf = (i: number) => padL + (i / (samples.length - 1)) * plotW
  const yOf = (v: number) => padT + plotH - (Math.max(0, Math.min(yMax, v)) / yMax) * plotH

  const mdpPoints = samples.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.mdpMm).toFixed(1)}`).join(' ')
  const mdxPoints = samples.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.mdxMm).toFixed(1)}`).join(' ')
  const limitY = yOf(limitMm)
  const labelStride = Math.max(1, Math.ceil(samples.length / 10))

  return (
    <div
      className="rounded-xl border border-slate-200/85 bg-white p-3.5 shadow-2xs dark:border-white/10 dark:bg-slate-950/60"
      data-testid="tsdi-relative-precision-chart"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-blue-600/10 px-2 py-0.5 text-[10.5px] font-bold text-blue-700 dark:bg-blue-400/15 dark:text-blue-300">
            {isHsrCpiii ? '铁三院 TSDI_HRSADJ 标准图式' : '工程控制网相对精度分布图式'}
          </span>
          <span className="font-semibold text-ds-ink">相邻控制点相对点位精度 M_ΔP 沿线分布曲线图</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-ds-muted">
          <span>样本对：{samples.length}</span>
          <span>最小：{minVal.toFixed(2)} mm</span>
          <span>平均：{meanVal.toFixed(2)} mm</span>
          <span className={maxVal <= limitMm ? 'font-bold text-emerald-700 dark:text-emerald-300' : 'font-bold text-rose-600'}>
            最大：{maxVal.toFixed(2)} mm（限差 ≤{limitMm.toFixed(2)} mm）
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="h-[195px] w-full select-none">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const val = yMax * f
          const py = yOf(val)
          return (
            <g key={f}>
              <line x1={padL} y1={py} x2={padL + plotW} y2={py} className="stroke-slate-200/80 dark:stroke-slate-800" />
              <text x={padL - 6} y={py + 3} textAnchor="end" className="fill-slate-500 font-mono text-[9.5px]">
                {val.toFixed(2)}
              </text>
            </g>
          )
        })}

        <line
          x1={padL}
          y1={limitY}
          x2={padL + plotW}
          y2={limitY}
          strokeWidth={1.5}
          strokeDasharray="5 4"
          className="stroke-rose-600"
        />
        <text x={padL + plotW - 4} y={limitY - 5} textAnchor="end" className="fill-rose-600 text-[9.5px] font-bold">
          {isHsrCpiii ? `TB 10601 相邻相对中误差限差 ${limitMm.toFixed(2)} mm` : `规范相邻点相对精度限差 ${limitMm.toFixed(2)} mm`}
        </text>

        <polyline fill="none" points={mdxPoints} strokeWidth={1.3} className="stroke-emerald-600/85" />
        <polyline fill="none" points={mdpPoints} strokeWidth={2.1} className="stroke-blue-600 dark:stroke-blue-400" />

        {samples.map((s, i) => {
          const px = xOf(i)
          const py = yOf(s.mdpMm)
          return (
            <g key={`${s.from}-${s.to}`}>
              <circle
                cx={px}
                cy={py}
                r={2.8}
                className={s.mdpMm > limitMm ? 'fill-rose-600' : 'fill-blue-600 dark:fill-blue-400'}
              />
              {i % labelStride === 0 || i === samples.length - 1 ? (
                <text x={px} y={padT + plotH + 15} textAnchor="middle" className="fill-slate-500 font-mono text-[9px]">
                  {s.from}-{s.to}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function StandardReportCenterCard({
  projectName,
  pkg,
  busy,
  runtimeReady,
  isHsrCpiii = true,
  onGenerateStandardReport,
  onPreviewArchiveFile,
  onAskAiReview
}: {
  projectName: string
  pkg: ControlPackageView
  busy: boolean
  runtimeReady: boolean
  isHsrCpiii?: boolean
  onGenerateStandardReport: (payload: {
    reportProfile: SurveyReportProfileView
    referenceComparisonText?: string
    clearReferenceComparison?: boolean
    applyHomogeneousRemeasureUpdate?: boolean
    openPreviewFormat?: 'md' | 'docx' | 'pdf'
  }) => Promise<void>
  onPreviewArchiveFile: (relativePath: string) => void
  onAskAiReview: (promptText: string) => void
}): ReactElement {
  const savedProfile = pkg.reportProfile
  const [surveyStage, setSurveyStage] = useState<SurveyReportStageView>(savedProfile?.surveyStage ?? 'initial-build')
  const [reportRole, setReportRole] = useState<SurveyReportRoleView>(savedProfile?.reportRole ?? 'survey-unit')
  const [projectTitle, setProjectTitle] = useState(savedProfile?.projectTitle ?? '')
  const [sectionName, setSectionName] = useState(savedProfile?.sectionName ?? projectName)
  const [mileageRange, setMileageRange] = useState(savedProfile?.mileageRange ?? '')
  const [surveyUnitName, setSurveyUnitName] = useState(savedProfile?.surveyUnitName ?? '')
  const [assessmentUnitName, setAssessmentUnitName] = useState(savedProfile?.assessmentUnitName ?? '')
  const [clientUnitName, setClientUnitName] = useState(savedProfile?.clientUnitName ?? '')
  const [reportCode, setReportCode] = useState(savedProfile?.reportCode ?? '')
  const [surveyDateRange, setSurveyDateRange] = useState(savedProfile?.surveyDateRange ?? '')
  const [planeInstrumentModel, setPlaneInstrumentModel] = useState(savedProfile?.planeInstrumentModel ?? '')
  const [heightInstrumentModel, setHeightInstrumentModel] = useState(savedProfile?.heightInstrumentModel ?? '')
  const [previousEpochLabel, setPreviousEpochLabel] = useState(savedProfile?.previousEpochLabel ?? '')
  const [prismOffsetStr, setPrismOffsetStr] = useState(
    String(savedProfile?.prismHeightOffsetM !== undefined ? savedProfile.prismHeightOffsetM : -0.01)
  )
  const [comparisonTolerancePreset, setComparisonTolerancePreset] = useState<SurveyComparisonTolerancePresetView>(
    savedProfile?.comparisonTolerancePreset ?? 'cpiii-tb10601'
  )
  const [referenceTextDraft, setReferenceTextDraft] = useState('')
  const [referenceFileName, setReferenceFileName] = useState<string | null>(null)
  const [showMetaFields, setShowMetaFields] = useState(false)
  const [showComparisonRows, setShowComparisonRows] = useState(false)
  const refFileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!savedProfile) return
    setSurveyStage(savedProfile.surveyStage ?? 'initial-build')
    setReportRole(savedProfile.reportRole ?? 'survey-unit')
    if (savedProfile.projectTitle !== undefined) setProjectTitle(savedProfile.projectTitle)
    if (savedProfile.sectionName !== undefined) setSectionName(savedProfile.sectionName)
    if (savedProfile.mileageRange !== undefined) setMileageRange(savedProfile.mileageRange)
    if (savedProfile.surveyUnitName !== undefined) setSurveyUnitName(savedProfile.surveyUnitName)
    if (savedProfile.assessmentUnitName !== undefined) setAssessmentUnitName(savedProfile.assessmentUnitName)
    if (savedProfile.clientUnitName !== undefined) setClientUnitName(savedProfile.clientUnitName)
    if (savedProfile.reportCode !== undefined) setReportCode(savedProfile.reportCode)
    if (savedProfile.surveyDateRange !== undefined) setSurveyDateRange(savedProfile.surveyDateRange)
    if (savedProfile.planeInstrumentModel !== undefined) setPlaneInstrumentModel(savedProfile.planeInstrumentModel)
    if (savedProfile.heightInstrumentModel !== undefined) setHeightInstrumentModel(savedProfile.heightInstrumentModel)
    if (savedProfile.previousEpochLabel !== undefined) setPreviousEpochLabel(savedProfile.previousEpochLabel)
    if (savedProfile.prismHeightOffsetM !== undefined) setPrismOffsetStr(String(savedProfile.prismHeightOffsetM))
    if (savedProfile.comparisonTolerancePreset) setComparisonTolerancePreset(savedProfile.comparisonTolerancePreset)
  }, [savedProfile])

  const activeTitle =
    reportRole === 'assessment-unit'
      ? surveyStage === 're-measurement'
        ? isHsrCpiii
          ? '《轨道控制网复测第三方独立评估报告》'
          : '《工程控制网复测第三方独立评估报告》'
        : isHsrCpiii
          ? '《轨道控制网初测第三方独立评估报告》'
          : '《工程控制网初测第三方独立评估报告》'
      : surveyStage === 're-measurement'
        ? '《控制网复测严密平差与稳定性分析技术总结报告》'
        : '《控制网建网测量严密平差技术总结报告》'

  const buildProfilePayload = (
    overrideStage = surveyStage,
    overrideRole = reportRole
  ): SurveyReportProfileView => {
    const parsedPrism = Number(prismOffsetStr)
    return {
      surveyStage: overrideStage,
      reportRole: overrideRole,
      ...(projectTitle.trim() ? { projectTitle: projectTitle.trim() } : {}),
      ...(sectionName.trim() ? { sectionName: sectionName.trim() } : {}),
      ...(mileageRange.trim() ? { mileageRange: mileageRange.trim() } : {}),
      ...(surveyUnitName.trim() ? { surveyUnitName: surveyUnitName.trim() } : {}),
      ...(assessmentUnitName.trim() ? { assessmentUnitName: assessmentUnitName.trim() } : {}),
      ...(clientUnitName.trim() ? { clientUnitName: clientUnitName.trim() } : {}),
      ...(reportCode.trim() ? { reportCode: reportCode.trim() } : {}),
      ...(surveyDateRange.trim() ? { surveyDateRange: surveyDateRange.trim() } : {}),
      ...(planeInstrumentModel.trim() ? { planeInstrumentModel: planeInstrumentModel.trim() } : {}),
      ...(heightInstrumentModel.trim() ? { heightInstrumentModel: heightInstrumentModel.trim() } : {}),
      ...(previousEpochLabel.trim() ? { previousEpochLabel: previousEpochLabel.trim() } : {}),
      prismHeightOffsetM: Number.isFinite(parsedPrism) ? parsedPrism : -0.01,
      comparisonTolerancePreset
    }
  }

  const handleImportRefFile = async (file: File): Promise<void> => {
    const text = await file.text()
    setReferenceFileName(file.name)
    setReferenceTextDraft((prev) => (prev.trim() ? `${prev.trim()}\n${text}` : text))
  }

  const verdict = pkg.reportVerdict?.verdict ?? '待复核'
  const verdictTone =
    verdict === '合格'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200'
      : verdict === '不合格'
        ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200'
        : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200'

  const cmp = pkg.comparisonSummary ?? null
  const existingRefCount = pkg.referenceComparisonPoints?.length ?? 0
  const showComparisonBox = surveyStage === 're-measurement' || reportRole === 'assessment-unit' || existingRefCount > 0

  const reportMdFile = pkg.archiveFiles.find(
    (f) => f.category === '04_严密平差报告' && f.fileName.endsWith('.md') && f.fileName !== '控制网严密平差计算书.md'
  ) ?? pkg.archiveFiles.find((f) => f.fileName === '控制网严密平差计算书.md')
  const reportDocxFile = pkg.archiveFiles.find(
    (f) => f.category === '04_严密平差报告' && f.fileName.endsWith('.docx') && f.fileName !== '控制网严密平差报告.docx'
  ) ?? pkg.archiveFiles.find((f) => f.fileName === '控制网严密平差报告.docx')
  const reportPdfFile = pkg.archiveFiles.find(
    (f) => f.category === '04_严密平差报告' && f.fileName.endsWith('.pdf') && f.fileName !== '控制网严密平差报告.pdf'
  ) ?? pkg.archiveFiles.find((f) => f.fileName === '控制网严密平差报告.pdf')
  const netPngFile = pkg.archiveFiles.find(
    (f) =>
      f.fileName.endsWith('_标准CPIII边角交会网形图.png') ||
      f.fileName.endsWith('_控制网平差网形与误差椭圆图.png')
  )
  const levelingLoopPngFile = pkg.archiveFiles.find(
    (f) =>
      f.fileName === 'CPIII矩形环水准路线示意图.png' ||
      f.fileName === '高程水准网闭合环示意图.png'
  )

  return (
    <div
      className="rounded-xl border border-blue-200/80 bg-gradient-to-br from-blue-50/55 via-white to-slate-50/70 p-4 shadow-2xs dark:border-blue-400/20 dark:from-slate-900 dark:via-slate-950 dark:to-slate-900"
      data-testid="standard-report-center-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/75 pb-3 dark:border-white/10">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-blue-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
              {isHsrCpiii ? '铁路/城轨规范报告引擎' : '工程测量规范报告引擎'}
            </span>
            <h4 className="text-[14px] font-semibold text-ds-ink">
              标准控制网平差技术总结与第三方独立评估报告中心
            </h4>
            <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${verdictTone}`}>
              当前综合结论：{verdict}
            </span>
          </div>
          <p className="mt-1 text-[11.5px] text-ds-muted">
            当前激活模板：<strong className="font-semibold text-ds-ink">{activeTitle}</strong>
            {' · '}
            {isHsrCpiii
              ? '自动嵌入标准 CPIII 多测回边角交会网形图、矩形环水准示意图、自由网与约束网精度统计表及留空人工签认页（Word / PDF / Markdown 同步落盘）'
              : '自动嵌入工程控制网网形与误差椭圆图、高程闭合环示意图、自由网与约束网精度统计表及留空人工签认页（Word / PDF / Markdown 同步落盘）'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowMetaFields((v) => !v)}
            className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
          >
            {showMetaFields ? '收起封面与仪器参数' : '填写单位/区间/棱镜常数'}
          </button>
          <button
            type="button"
            disabled={!runtimeReady || busy}
            onClick={() =>
              void onGenerateStandardReport({
                reportProfile: buildProfilePayload(),
                ...(referenceTextDraft.trim() ? { referenceComparisonText: referenceTextDraft } : {}),
                openPreviewFormat: 'md'
              })
            }
            className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-[12px] font-semibold text-white shadow-2xs transition hover:bg-blue-700 disabled:opacity-50"
          >
            <span>生成标准报告并在侧栏打开预览</span>
          </button>
        </div>
      </div>

      {/* 2x2 Stage & Role Selector */}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200/80 bg-white/90 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
          <div className="mb-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            1. 选择测量阶段性质（建网初测 vs 定期复测）
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setSurveyStage('initial-build')}
              className={`rounded-lg border px-2.5 py-2 text-left transition ${
                surveyStage === 'initial-build'
                  ? 'border-blue-500 bg-blue-50/90 text-blue-900 dark:bg-blue-500/20 dark:text-blue-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-transparent dark:text-slate-300'
              }`}
            >
              <div className="text-[12px] font-bold">建网测量（初测）</div>
              <div className="mt-0.5 text-[10.5px] opacity-80">首期控制网建立、自由网与约束网精度评定</div>
            </button>
            <button
              type="button"
              onClick={() => setSurveyStage('re-measurement')}
              className={`rounded-lg border px-2.5 py-2 text-left transition ${
                surveyStage === 're-measurement'
                  ? 'border-blue-500 bg-blue-50/90 text-blue-900 dark:bg-blue-500/20 dark:text-blue-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-transparent dark:text-slate-300'
              }`}
            >
              <div className="text-[12px] font-bold">复测测量（定期复测）</div>
              <div className="mt-0.5 text-[10.5px] opacity-80">含原测 ΔX/ΔY/ΔH 与相邻相对变形稳定性评定</div>
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200/80 bg-white/90 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
          <div className="mb-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            2. 选择报告出具角色（测量单位 vs 评估单位）
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setReportRole('survey-unit')}
              className={`rounded-lg border px-2.5 py-2 text-left transition ${
                reportRole === 'survey-unit'
                  ? 'border-indigo-500 bg-indigo-50/90 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-transparent dark:text-slate-300'
              }`}
            >
              <div className="text-[12px] font-bold">测量单位（施测方）</div>
              <div className="mt-0.5 text-[10.5px] opacity-80">输出《测量技术总结报告》与三部分交付清单</div>
            </button>
            <button
              type="button"
              onClick={() => setReportRole('assessment-unit')}
              className={`rounded-lg border px-2.5 py-2 text-left transition ${
                reportRole === 'assessment-unit'
                  ? 'border-indigo-500 bg-indigo-50/90 text-indigo-900 dark:bg-indigo-500/20 dark:text-indigo-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-transparent dark:text-slate-300'
              }`}
            >
              <div className="text-[12px] font-bold">评估单位（第三方评估）</div>
              <div className="mt-0.5 text-[10.5px] opacity-80">输出《第三方独立评估报告》及报送成果复算比对</div>
            </button>
          </div>
        </div>
      </div>

      {/* Optional Project & Instrument Metadata Inputs */}
      {showMetaFields ? (
        <div className="mt-3 grid gap-2.5 rounded-lg border border-slate-200/80 bg-white p-3 sm:grid-cols-3 dark:border-white/10 dark:bg-white/[0.02]">
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">项目 / 线路全称</span>
            <input
              value={projectTitle}
              onChange={(e) => setProjectTitle(e.target.value)}
              placeholder="如：新建沪渝蓉高速铁路 / 轨道交通X号线"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">测段区间名称</span>
            <input
              value={sectionName}
              onChange={(e) => setSectionName(e.target.value)}
              placeholder={projectName}
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">起讫里程范围</span>
            <input
              value={mileageRange}
              onChange={(e) => setMileageRange(e.target.value)}
              placeholder="如：DK12+000 ～ DK12+960"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">施测单位全称</span>
            <input
              value={surveyUnitName}
              onChange={(e) => setSurveyUnitName(e.target.value)}
              placeholder="如：中铁XX局集团精密工程测量队"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">评估 / 监理审查单位</span>
            <input
              value={assessmentUnitName}
              onChange={(e) => setAssessmentUnitName(e.target.value)}
              placeholder="如：铁路设计院航测遥感院 / 第三方测量评估组"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">棱镜中心与水准杆顶高差常数 (m)</span>
            <input
              value={prismOffsetStr}
              onChange={(e) => setPrismOffsetStr(e.target.value)}
              placeholder="-0.010"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">建设 / 委托单位全称</span>
            <input
              value={clientUnitName}
              onChange={(e) => setClientUnitName(e.target.value)}
              placeholder="如：某市轨道交通建设有限公司"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">报告编号</span>
            <input
              value={reportCode}
              onChange={(e) => setReportCode(e.target.value)}
              placeholder="如：RW-CPIII-2026-001"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">外业施测起止日期</span>
            <input
              value={surveyDateRange}
              onChange={(e) => setSurveyDateRange(e.target.value)}
              placeholder="如：2026-08-01 ～ 2026-08-10"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">平面测量仪器型号与精度</span>
            <input
              value={planeInstrumentModel}
              onChange={(e) => setPlaneInstrumentModel(e.target.value)}
              placeholder="如：Leica TS60 (0.5″, 0.6mm+1ppm)"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">水准测量仪器型号</span>
            <input
              value={heightInstrumentModel}
              onChange={(e) => setHeightInstrumentModel(e.target.value)}
              placeholder="如：Trimble DiNi03 / Leica LS15"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
          <label className="space-y-1 text-[11px]">
            <span className="font-medium text-ds-muted">上期对比期次标签</span>
            <input
              value={previousEpochLabel}
              onChange={(e) => setPreviousEpochLabel(e.target.value)}
              placeholder="如：2025年首期建网 / 第1次复测"
              className="h-8 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-blue-500"
            />
          </label>
        </div>
      ) : null}

      {/* Re-measurement Previous-Epoch OR Assessment Reference Comparison Section */}
      {showComparisonBox ? (
        <div className="mt-3 space-y-2.5 rounded-lg border border-slate-200/85 bg-white p-3 dark:border-white/10 dark:bg-white/[0.02]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[12px] font-semibold text-ds-ink">
                {surveyStage === 're-measurement'
                  ? '上期原测（首期建网）坐标与高程成果对比（计算 ΔX / ΔY / ΔH 及相邻点相对变形）'
                  : '施工单位报送平差成果独立复算比对（支持铁路标准 .cor / .our / .csv / .txt）'}
              </div>
              <div className="text-[11px] text-ds-muted">
                已入库对比基准点：{existingRefCount} 个
                {referenceFileName ? ` · 待提交文件：${referenceFileName}` : ''}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={comparisonTolerancePreset}
                onChange={(e) => setComparisonTolerancePreset(e.target.value as SurveyComparisonTolerancePresetView)}
                className="h-7.5 rounded-md border border-ds-border bg-ds-card px-2 text-[11px] text-ds-ink"
              >
                <option value="cpiii-tb10601">高铁 CPIII 复测限差（TB 10601：|ΔX|,|ΔY|≤3mm · 相邻≤2mm · |ΔH|≤3mm · 高差≤2mm）</option>
                <option value="cpii-traverse-tb10601">高铁 CPII 三等导线复测限差（TB 10601：水平角3.6″ · 坐标≤15mm · 相对≤1/80000）</option>
                <option value="cpii-tunnel2-tb10601">高铁长大隧道 CPII 二等导线复测（TB 10601：水平角2.6″ · 坐标≤15mm）</option>
                <option value="cpii-gps-tb10601">高铁 CPII GPS 复测限差（TB 10601：坐标≤15mm · 相邻坐标差之差≤1/80000）</option>
                <option value="cpi-tb10601">高铁 CPI 二等复测限差（TB 10601：坐标≤20mm · 相邻坐标差之差≤1/130000）</option>
                <option value="cp0-tb10601">高铁 CP0 框架网复测限差（TB 10601：坐标较差≤20mm）</option>
                <option value="metro-gb50308">城市轨道交通限差（GB/T 50308：点位6mm / 相邻3mm / 高程4mm）</option>
              </select>
              <input
                ref={refFileInputRef}
                type="file"
                accept=".cor,.our,.csv,.txt,.dat,.xyo"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  void Promise.all(files.map((f) => handleImportRefFile(f)))
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => refFileInputRef.current?.click()}
                className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-400/35 dark:bg-blue-500/15 dark:text-blue-200 dark:hover:bg-blue-500/25"
              >
                导入 .cor / .our / .csv 成果文件
              </button>
              {existingRefCount > 0 || referenceTextDraft.trim() ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReferenceTextDraft('')
                    setReferenceFileName(null)
                    void onGenerateStandardReport({
                      reportProfile: buildProfilePayload(),
                      clearReferenceComparison: true
                    })
                  }}
                  className="rounded-md border border-ds-border px-2 py-1 text-[11px] text-ds-muted hover:text-rose-600"
                >
                  清空对比基准
                </button>
              ) : null}
            </div>
          </div>

          <textarea
            rows={3}
            value={referenceTextDraft}
            onChange={(e) => setReferenceTextDraft(e.target.value)}
            placeholder="可直接粘贴上期原测或施工报送坐标高程表（支持 .cor「序号 点号 X Y Mx My Mp」、.our「序号,点号,H,MH」或「点号,X,Y,H」），点击右上角「生成标准报告」自动计算逐点及相邻点相对较差…"
            className="w-full rounded-md border border-ds-border-muted bg-slate-50/60 p-2 font-mono text-[11.5px] text-ds-ink outline-none focus:border-blue-500 dark:bg-white/[0.03]"
          />

          {cmp ? (
            <div className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/75 p-2.5 text-[11.5px] dark:border-white/10 dark:bg-white/[0.02]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                  <span className="font-sans font-semibold text-ds-ink">
                    匹配点数：{cmp.pointRows.length}
                  </span>
                  <span>
                    最大|ΔX|={cmp.maxAbsDxMm.toFixed(2)}mm · |ΔY|={cmp.maxAbsDyMm.toFixed(2)}mm（≤{cmp.planarPointLimitMm}mm）
                  </span>
                  <span>
                    相邻相对={cmp.maxAdjacentPlanarMm.toFixed(2)}mm（≤{cmp.planarAdjacentLimitMm}mm）
                  </span>
                  {cmp.matchedHeightCount > 0 ? (
                    <span>
                      最大|ΔH|={cmp.maxAbsDhMm.toFixed(2)}mm（≤{cmp.heightPointLimitMm}mm）
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                      cmp.passed
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                        : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                    }`}
                  >
                    {cmp.passed ? '全部满足规范限差' : `点超限 ${cmp.exceededPointCount} · 相邻超限 ${cmp.exceededAdjacentCount}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowComparisonRows((v) => !v)}
                    className="text-[11px] font-semibold text-blue-600 hover:underline"
                  >
                    {showComparisonRows ? '收起逐点较差表' : `展开逐点较差表 (${cmp.pointRows.length})`}
                  </button>
                </div>
              </div>
              <p className="text-[11px] leading-5 text-ds-muted">{cmp.conclusionZh}</p>

              {pkg.homogeneousUpdateSummary && surveyStage === 're-measurement' && !cmp.passed ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/90 px-3 py-2 text-[11px] text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-100">
                  <span className="min-w-0 flex-1">{pkg.homogeneousUpdateSummary.summaryZh}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void onGenerateStandardReport({
                        reportProfile: buildProfilePayload(),
                        applyHomogeneousRemeasureUpdate: true
                      })
                    }
                    className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    一键执行同精度内插更新平差
                  </button>
                </div>
              ) : null}

              {showComparisonRows ? (
                <div className="max-h-56 overflow-auto rounded-md border border-ds-border-muted bg-ds-card">
                  <table className="min-w-full text-left text-[11px]">
                    <thead className="sticky top-0 border-b border-ds-border-muted bg-slate-100/95 text-[10.5px] text-ds-muted dark:bg-slate-900">
                      <tr>
                        <th className="whitespace-nowrap px-2.5 py-1.5">点号</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">基准 X(m)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">本期 X(m)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">ΔX(mm)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">ΔY(mm)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">ΔP(mm)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">ΔH(mm)</th>
                        <th className="whitespace-nowrap px-2.5 py-1.5">评定</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/50 font-mono">
                      {cmp.pointRows.map((r) => (
                        <tr key={r.id}>
                          <td className="px-2.5 py-1 font-semibold text-ds-ink">{r.id}</td>
                          <td className="px-2.5 py-1">{r.refX !== undefined ? r.refX.toFixed(4) : '—'}</td>
                          <td className="px-2.5 py-1">{r.curX !== undefined ? r.curX.toFixed(4) : '—'}</td>
                          <td className="px-2.5 py-1">{r.dxMm !== undefined ? r.dxMm.toFixed(2) : '—'}</td>
                          <td className="px-2.5 py-1">{r.dyMm !== undefined ? r.dyMm.toFixed(2) : '—'}</td>
                          <td className="px-2.5 py-1">{r.dpMm !== undefined ? r.dpMm.toFixed(2) : '—'}</td>
                          <td className="px-2.5 py-1">{r.dhMm !== undefined ? r.dhMm.toFixed(2) : '—'}</td>
                          <td className="px-2.5 py-1 font-sans">
                            <span className={r.passed ? 'text-emerald-700' : 'font-bold text-rose-600'}>
                              {r.passed ? '合格' : '超限'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Quick Deliverable Preview Pills (opens each file as an independent closable tab in right sidebar!) */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5 text-[11.5px] dark:border-white/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-ds-muted">快捷在右侧多标签栏打开：</span>
          {reportMdFile ? (
            <button
              type="button"
              onClick={() => onPreviewArchiveFile(reportMdFile.relativePath)}
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览标准报告 (.md)
            </button>
          ) : null}
          {reportDocxFile ? (
            <button
              type="button"
              onClick={() => onPreviewArchiveFile(reportDocxFile.relativePath)}
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览正式 Word (.docx)
            </button>
          ) : null}
          {reportPdfFile ? (
            <button
              type="button"
              onClick={() => onPreviewArchiveFile(reportPdfFile.relativePath)}
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览签审版 (.pdf)
            </button>
          ) : null}
          {netPngFile ? (
            <button
              type="button"
              onClick={() => onPreviewArchiveFile(netPngFile.relativePath)}
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              {isHsrCpiii ? '预览标准 CPIII 网形图 (.png)' : '预览控制网网形图 (.png)'}
            </button>
          ) : null}
          {levelingLoopPngFile ? (
            <button
              type="button"
              onClick={() => onPreviewArchiveFile(levelingLoopPngFile.relativePath)}
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              {isHsrCpiii ? '预览矩形环水准图 (.png)' : '预览高程闭合环图 (.png)'}
            </button>
          ) : null}
          {pkg.archiveFiles.find((f) => f.fileName === '相邻点相对点位精度分布图.png') ? (
            <button
              type="button"
              onClick={() =>
                onPreviewArchiveFile(
                  pkg.archiveFiles.find((f) => f.fileName === '相邻点相对点位精度分布图.png')!.relativePath
                )
              }
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览相邻相对精度曲线 (.png)
            </button>
          ) : null}
          {pkg.archiveFiles.find((f) => f.fileName === 'CPIII测量成果独立评估送审核查表.md') ? (
            <button
              type="button"
              onClick={() =>
                onPreviewArchiveFile(
                  pkg.archiveFiles.find((f) => f.fileName === 'CPIII测量成果独立评估送审核查表.md')!.relativePath
                )
              }
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览评估送审核查表 (.md)
            </button>
          ) : null}
          {pkg.archiveFiles.find((f) => f.fileName === 'CPIII测点信息表.csv') ? (
            <button
              type="button"
              onClick={() =>
                onPreviewArchiveFile(
                  pkg.archiveFiles.find((f) => f.fileName === 'CPIII测点信息表.csv')!.relativePath
                )
              }
              className="rounded-md border border-ds-border bg-white px-2.5 py-1 text-[11px] font-semibold text-ds-ink hover:border-blue-400 hover:text-blue-700 dark:bg-white/5"
            >
              预览CPIII测点信息表 (.csv)
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() =>
            onAskAiReview(
              `请按「${surveyStage === 're-measurement' ? '复测测量' : '建网测量'} × ${reportRole === 'assessment-unit' ? '第三方独立评估单位' : '测量施测单位'}」角色，审查当前「${projectName}」的严密平差成果与综合结论（${verdict}），重点核查外业多测回限差、≥3条边交会网形、自由网与约束网精度统计${cmp ? `及复测/复算较差对比（最大|ΔX|=${cmp.maxAbsDxMm.toFixed(2)}mm, 相邻相对=${cmp.maxAdjacentPlanarMm.toFixed(2)}mm）` : ''}，给出专业审查意见。`
            )
          }
          className="text-[11.5px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
        >
          让 Survey AI 按当前角色深度审查报告 →
        </button>
      </div>
    </div>
  )
}
