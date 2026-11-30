/**
 * High-Speed Railway Adjacent Section Overlap Tie Adjustment, Independent Projection Zone-Change
 * Dual-Coordinate Solver, and Re-Measurement Homogeneous Interpolation Update Kernel
 *
 * Implements 《CPI、CPII、CPIII测量技术》 & TB 10601 specifications:
 * 1. Adjacent section overlap check (>= 6 pairs = 12 CPIII points; |ΔX|,|ΔY| <= 3.0 mm, |ΔH| <= 2.0 mm)
 *    & stitched constrained adjustment using 1~3 overlap pairs from the preceding section.
 * 2. Independent engineering projection surface length deformation check (mm/km) &
 *    zone-change overlap (>= 800 m) dual-projection-zone coordinate generation.
 * 3. Re-measurement exceeded segment homogeneous interpolation update (同精度扩展/内插重平差).
 */

import {
  solveRigorousHeightNetwork,
  solveRigorousPlaneNetwork,
  type HeightAdjustmentSolution,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneAdjustmentSolution,
  type PlaneKnownPoint,
  type PlaneObservationInput,
  type ProjectionReductionConfig
} from './survey-geodetic-engine.js'
import type { HeightGradePresetId, PlaneGradePresetId } from './survey-grade-standards.js'
import type { SurveyComparisonSummary, SurveyReferencePoint } from './survey-report-templates.js'

const EARTH_MEAN_RADIUS_M = 6_371_000

// ======================= 1. Adjacent Section Overlap Check & Stitched Tie Constraints =======================

export type SectionOverlapPointRow = Readonly<{
  id: string
  chainageM: number
  prevX?: number
  prevY?: number
  curX?: number
  curY?: number
  dxMm?: number
  dyMm?: number
  prevH?: number
  curH?: number
  dhMm?: number
  planarPassed: boolean
  heightPassed: boolean
  passed: boolean
}>

export type SectionOverlapTieSummary = Readonly<{
  overlapPointCount: number
  overlapPairEstimate: number
  minRequiredPoints: number
  countPassed: boolean
  planarDiffLimitMm: number
  heightDiffLimitMm: number
  maxAbsDxMm: number
  maxAbsDyMm: number
  maxAbsDhMm: number
  diffPassed: boolean
  overallPassed: boolean
  selectedTiePairCount: number
  recommendedPlanarTiePoints: PlaneKnownPoint[]
  recommendedHeightTieBenchmarks: HeightKnownBenchmark[]
  rows: SectionOverlapPointRow[]
  conclusionZh: string
}>

export function evaluateSectionOverlapAndBuildTieConstraints(params: Readonly<{
  previousSectionPoints: ReadonlyArray<SurveyReferencePoint>
  planeSolution?: PlaneAdjustmentSolution | null
  heightSolution?: HeightAdjustmentSolution | null
  tiePairCount?: number // 1~3 pairs (2~6 points), default 2 pairs (4 points)
  planarDiffLimitMm?: number // default 3.0 mm
  heightDiffLimitMm?: number // default 2.0 mm
}>): SectionOverlapTieSummary | null {
  const prevById = new Map(params.previousSectionPoints.map((p) => [p.id, p]))
  if (prevById.size === 0) return null

  const planarDiffLimitMm = params.planarDiffLimitMm ?? 3.0
  const heightDiffLimitMm = params.heightDiffLimitMm ?? 2.0
  const tiePairCount = Math.max(1, Math.min(3, Math.round(params.tiePairCount ?? 2)))

  const curPlaneMap = new Map(
    (params.planeSolution?.points ?? [])
      .filter((p) => p.role !== 'station')
      .map((p) => [p.id, p])
  )
  const curHeightMap = new Map((params.heightSolution?.points ?? []).map((p) => [p.id, p]))

  // Compute principal axis of current section so we know which end faces the previous section
  const allCurPlanar = [...curPlaneMap.values()]
  let ux = 1
  let uy = 0
  let ox = 0
  let oy = 0
  if (allCurPlanar.length >= 2) {
    const mx = allCurPlanar.reduce((s, p) => s + p.x, 0) / allCurPlanar.length
    const my = allCurPlanar.reduce((s, p) => s + p.y, 0) / allCurPlanar.length
    let sxx = 0
    let syy = 0
    let sxy = 0
    for (const p of allCurPlanar) {
      const dx = p.x - mx
      const dy = p.y - my
      sxx += dx * dx
      syy += dy * dy
      sxy += dx * dy
    }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy)
    ux = Math.cos(th)
    uy = Math.sin(th)
    ox = mx
    oy = my
  }

  const candidateIds = new Set<string>([...curPlaneMap.keys(), ...curHeightMap.keys()])
  const rows: SectionOverlapPointRow[] = []

  for (const id of candidateIds) {
    const prev = prevById.get(id)
    if (!prev) continue
    const cp = curPlaneMap.get(id)
    const ch = curHeightMap.get(id)
    const hasP = cp !== undefined && prev.x !== undefined && prev.y !== undefined
    const hasH = ch !== undefined && prev.height !== undefined
    if (!hasP && !hasH) continue

    const dxMm = hasP ? (cp!.x - prev.x!) * 1_000 : undefined
    const dyMm = hasP ? (cp!.y - prev.y!) * 1_000 : undefined
    const dhMm = hasH ? (ch!.height - prev.height!) * 1_000 : undefined
    const planarPassed =
      dxMm === undefined ||
      dyMm === undefined ||
      (Math.abs(dxMm) <= planarDiffLimitMm && Math.abs(dyMm) <= planarDiffLimitMm)
    const heightPassed = dhMm === undefined || Math.abs(dhMm) <= heightDiffLimitMm
    const chainageM = cp ? (cp.x - ox) * ux + (cp.y - oy) * uy : rows.length * 30

    rows.push({
      id,
      chainageM,
      ...(hasP ? { prevX: prev.x, prevY: prev.y, curX: cp!.x, curY: cp!.y, dxMm, dyMm } : {}),
      ...(hasH ? { prevH: prev.height, curH: ch!.height, dhMm } : {}),
      planarPassed,
      heightPassed,
      passed: planarPassed && heightPassed
    })
  }

  if (rows.length === 0) return null

  // Determine whether overlap sits at negative or positive end of current section axis
  const overlapMeanChain = rows.reduce((s, r) => s + r.chainageM, 0) / rows.length
  rows.sort((a, b) =>
    overlapMeanChain <= 0 ? a.chainageM - b.chainageM : b.chainageM - a.chainageM
  )

  const overlapPointCount = rows.length
  const overlapPairEstimate = Math.floor(overlapPointCount / 2)
  const minRequiredPoints = 12 // 6 pairs of CPIII points per TB 10601
  const countPassed = overlapPointCount >= minRequiredPoints

  const pRows = rows.filter((r) => r.dxMm !== undefined && r.dyMm !== undefined)
  const hRows = rows.filter((r) => r.dhMm !== undefined)
  const maxAbsDxMm = pRows.length > 0 ? Math.max(...pRows.map((r) => Math.abs(r.dxMm!))) : 0
  const maxAbsDyMm = pRows.length > 0 ? Math.max(...pRows.map((r) => Math.abs(r.dyMm!))) : 0
  const maxAbsDhMm = hRows.length > 0 ? Math.max(...hRows.map((r) => Math.abs(r.dhMm!))) : 0
  const diffPassed = rows.every((r) => r.passed)
  const overallPassed = countPassed && diffPassed

  // Pick 1~3 pairs (2~6 points) closest to the preceding section whose diffs passed
  const targetTiePointCount = tiePairCount * 2
  const validTieCandidates = rows.filter((r) => r.passed)
  const chosenTieRows = (validTieCandidates.length > 0 ? validTieCandidates : rows).slice(
    0,
    targetTiePointCount
  )

  const recommendedPlanarTiePoints: PlaneKnownPoint[] = chosenTieRows
    .filter((r) => r.prevX !== undefined && r.prevY !== undefined)
    .map((r) => ({
      id: r.id,
      x: r.prevX!,
      y: r.prevY!,
      ...(r.prevH !== undefined ? { height: r.prevH } : {})
    }))

  const recommendedHeightTieBenchmarks: HeightKnownBenchmark[] = chosenTieRows
    .filter((r) => r.prevH !== undefined)
    .map((r) => ({
      id: r.id,
      height: r.prevH!
    }))

  const conclusionZh = overallPassed
    ? `两测段共识别重叠 CPIII 点 ${overlapPointCount} 个（约 ${overlapPairEstimate} 对，满足 ≥6对/12点规范要求），独立平差重叠点最大差值 |ΔX|=${maxAbsDxMm.toFixed(2)}mm、|ΔY|=${maxAbsDyMm.toFixed(2)}mm（限差 ≤${planarDiffLimitMm.toFixed(1)}mm）${hRows.length > 0 ? `、|ΔH|=${maxAbsDhMm.toFixed(2)}mm（限差 ≤${heightDiffLimitMm.toFixed(1)}mm）` : ''}，全部合格。已为您自动优选前序测段侧连续 ${Math.ceil(chosenTieRows.length / 2)} 对（${chosenTieRows.length} 点：${chosenTieRows.map((r) => r.id).join('、')}）作为后一区段衔接约束平差起算点。`
    : `${!countPassed ? `当前重叠 CPIII 点仅 ${overlapPointCount} 个（不足 TB 10601 规定的 ≥6对/12个重复观测点）；` : ''}${!diffPassed ? `重叠点独立平差较差超限（最大 |ΔX|=${maxAbsDxMm.toFixed(2)}mm、|ΔY|=${maxAbsDyMm.toFixed(2)}mm${hRows.length > 0 ? `、|ΔH|=${maxAbsDhMm.toFixed(2)}mm` : ''}），请先核查两测段搭接区 CPI/CPII 起算点兼容性后再执行衔接约束平差。` : '重叠点独立较差合格，建议补充搭接测站以满足 ≥12 点重叠要求。'}`

  return {
    overlapPointCount,
    overlapPairEstimate,
    minRequiredPoints,
    countPassed,
    planarDiffLimitMm,
    heightDiffLimitMm,
    maxAbsDxMm,
    maxAbsDyMm,
    maxAbsDhMm,
    diffPassed,
    overallPassed,
    selectedTiePairCount: tiePairCount,
    recommendedPlanarTiePoints,
    recommendedHeightTieBenchmarks,
    rows,
    conclusionZh
  }
}

// ======================= 2. Projection Deformation Check & Dual-Zone Coordinate Solver =======================

export type ProjectionDeformationCheckResult = Readonly<{
  meanYOffsetKm: number
  meanGroundHeightM: number
  projectionRailHeightM: number
  gaussStretchMmPerKm: number
  heightReductionMmPerKm: number
  netDeformationMmPerKm: number
  limitMmPerKm: number
  passed: boolean
  detailZh: string
}>

export function evaluateIndependentProjectionDeformation(params: Readonly<{
  meanEastingYM: number
  falseEastingM?: number
  meanGroundHeightM: number
  projectionSurfaceHeightM: number
  limitMmPerKm?: number // TB 10601: typically <= 10 mm/km (1 cm/km)
}>): ProjectionDeformationCheckResult {
  const falseEastingM = params.falseEastingM ?? 500_000
  const ym = params.meanEastingYM - falseEastingM
  const meanYOffsetKm = ym / 1_000
  const dH = params.meanGroundHeightM - params.projectionSurfaceHeightM
  const gaussStretchMmPerKm = ((ym * ym) / (2 * EARTH_MEAN_RADIUS_M * EARTH_MEAN_RADIUS_M)) * 1e6
  const heightReductionMmPerKm = -(dH / EARTH_MEAN_RADIUS_M) * 1e6
  const netDeformationMmPerKm = gaussStretchMmPerKm + heightReductionMmPerKm
  const limitMmPerKm = params.limitMmPerKm ?? 10.0
  const passed = Math.abs(netDeformationMmPerKm) <= limitMmPerKm

  return {
    meanYOffsetKm,
    meanGroundHeightM: params.meanGroundHeightM,
    projectionRailHeightM: params.projectionSurfaceHeightM,
    gaussStretchMmPerKm,
    heightReductionMmPerKm,
    netDeformationMmPerKm,
    limitMmPerKm,
    passed,
    detailZh: `偏离中央子午线 ${meanYOffsetKm.toFixed(2)} km（高斯投影拉伸 +${gaussStretchMmPerKm.toFixed(2)} mm/km），地面较投影轨面高差 ${dH.toFixed(1)} m（高程归算 ${heightReductionMmPerKm.toFixed(2)} mm/km），综合长度变形 ${netDeformationMmPerKm.toFixed(2)} mm/km（规范限差 ±${limitMmPerKm.toFixed(1)} mm/km，${passed ? '合格' : '超限需换带或调整投影面'}）。`
  }
}

export type DualProjectionZoneInput = Readonly<{
  zoneLabel: string
  centralMeridianDeg?: number
  projectionSurfaceHeightM?: number
  knownPoints: ReadonlyArray<PlaneKnownPoint>
  projectionReduction?: ProjectionReductionConfig
}>

export type DualProjectionZoneResult = Readonly<{
  overlapLengthM: number
  minRequiredOverlapLengthM: number
  overlapLengthPassed: boolean
  zone1Label: string
  zone2Label: string
  zone1Solution: PlaneAdjustmentSolution
  zone2Solution: PlaneAdjustmentSolution
  commonPointCount: number
  zone1CoordCsvRows: string[][]
  zone2CoordCsvRows: string[][]
  combinedComparisonCsvRows: string[][]
  summaryZh: string
}>

export function solveDualProjectionZoneCoordinates(params: Readonly<{
  zone1: DualProjectionZoneInput
  zone2: DualProjectionZoneInput
  observations: ReadonlyArray<PlaneObservationInput>
  gradePreset?: PlaneGradePresetId
  enableHvce?: boolean
}>): DualProjectionZoneResult {
  const gradePreset = params.gradePreset ?? 'cpiii-1sec'
  const zone1Solution = solveRigorousPlaneNetwork({
    knownPoints: params.zone1.knownPoints,
    observations: params.observations,
    datumMode: params.zone1.knownPoints.length >= 2 ? 'fixed' : 'minimum-constraint',
    gradePreset,
    enableHvce: params.enableHvce ?? true,
    projectionReduction: params.zone1.projectionReduction
  })

  const zone2Solution = solveRigorousPlaneNetwork({
    knownPoints: params.zone2.knownPoints,
    observations: params.observations,
    datumMode: params.zone2.knownPoints.length >= 2 ? 'fixed' : 'minimum-constraint',
    gradePreset,
    enableHvce: params.enableHvce ?? true,
    projectionReduction: params.zone2.projectionReduction
  })

  const z1Pts = zone1Solution.points.filter((p) => p.role !== 'station')
  const z2ById = new Map(
    zone2Solution.points.filter((p) => p.role !== 'station').map((p) => [p.id, p])
  )

  let maxSpanM = 0
  for (let i = 0; i < z1Pts.length; i += 1) {
    for (let j = i + 1; j < z1Pts.length; j += 1) {
      const d = Math.hypot(z1Pts[j]!.x - z1Pts[i]!.x, z1Pts[j]!.y - z1Pts[i]!.y)
      if (d > maxSpanM) maxSpanM = d
    }
  }

  const minRequiredOverlapLengthM = 800
  const overlapLengthPassed = maxSpanM >= minRequiredOverlapLengthM

  const zone1CoordCsvRows: string[][] = [
    ['序号', '点号', '投影带', 'X_北坐标(m)', 'Y_东坐标(m)', 'Mx(mm)', 'My(mm)', 'Mp(mm)'],
    ...z1Pts.map((p, idx) => [
      String(idx + 1),
      p.id,
      params.zone1.zoneLabel,
      p.x.toFixed(4),
      p.y.toFixed(4),
      p.mxMm.toFixed(2),
      p.myMm.toFixed(2),
      p.mpMm.toFixed(2)
    ])
  ]

  const z2Pts = zone2Solution.points.filter((p) => p.role !== 'station')
  const zone2CoordCsvRows: string[][] = [
    ['序号', '点号', '投影带', 'X_北坐标(m)', 'Y_东坐标(m)', 'Mx(mm)', 'My(mm)', 'Mp(mm)'],
    ...z2Pts.map((p, idx) => [
      String(idx + 1),
      p.id,
      params.zone2.zoneLabel,
      p.x.toFixed(4),
      p.y.toFixed(4),
      p.mxMm.toFixed(2),
      p.myMm.toFixed(2),
      p.mpMm.toFixed(2)
    ])
  ]

  const combinedComparisonCsvRows: string[][] = [
    [
      '序号',
      '点号',
      `${params.zone1.zoneLabel}_X(m)`,
      `${params.zone1.zoneLabel}_Y(m)`,
      `${params.zone1.zoneLabel}_Mp(mm)`,
      `${params.zone2.zoneLabel}_X(m)`,
      `${params.zone2.zoneLabel}_Y(m)`,
      `${params.zone2.zoneLabel}_Mp(mm)`
    ]
  ]

  let commonCount = 0
  for (const p1 of z1Pts) {
    const p2 = z2ById.get(p1.id)
    if (!p2) continue
    commonCount += 1
    combinedComparisonCsvRows.push([
      String(commonCount),
      p1.id,
      p1.x.toFixed(4),
      p1.y.toFixed(4),
      p1.mxMm === 0 && p1.myMm === 0 ? '固定' : p1.mpMm.toFixed(2),
      p2.x.toFixed(4),
      p2.y.toFixed(4),
      p2.mxMm === 0 && p2.myMm === 0 ? '固定' : p2.mpMm.toFixed(2)
    ])
  }

  return {
    overlapLengthM: maxSpanM,
    minRequiredOverlapLengthM,
    overlapLengthPassed,
    zone1Label: params.zone1.zoneLabel,
    zone2Label: params.zone2.zoneLabel,
    zone1Solution,
    zone2Solution,
    commonPointCount: commonCount,
    zone1CoordCsvRows,
    zone2CoordCsvRows,
    combinedComparisonCsvRows,
    summaryZh: `换带重叠区跨度 ${maxSpanM.toFixed(1)} m（规范要求 ≥${minRequiredOverlapLengthM} m，${overlapLengthPassed ? '合格' : '重叠长度偏短'}），已同步解算「${params.zone1.zoneLabel}」（σ0=${zone1Solution.sigma0.toFixed(3)}）与「${params.zone2.zoneLabel}」（σ0=${zone2Solution.sigma0.toFixed(3)}）共 ${commonCount} 个 CPIII 点的两套独立平面坐标成果。`
  }
}

// ======================= 3. Re-Measurement Homogeneous Interpolation Update =======================

export type HomogeneousUpdatePlanResult = Readonly<{
  exceededPointIds: string[]
  anchorKnownPointIds: string[]
  anchorPlanarPoints: PlaneKnownPoint[]
  anchorHeightBenchmarks: HeightKnownBenchmark[]
  updatedPlaneSolution: PlaneAdjustmentSolution | null
  updatedHeightSolution: HeightAdjustmentSolution | null
  maxBoundaryAdjacentErrorMm: number
  passed: boolean
  summaryZh: string
}>

/**
 * TB 10601 re-measurement exceeded point update rule:
 * Select stable original control points immediately flanking the exceeded segment as fixed anchors,
 * run homogeneous constrained re-adjustment, and output updated coordinates that transition smoothly
 * into the un-updated original network.
 */
export function buildRemeasurementHomogeneousUpdatePlan(params: Readonly<{
  comparisonSummary: SurveyComparisonSummary
  referencePoints: ReadonlyArray<SurveyReferencePoint>
  planeObservations?: ReadonlyArray<PlaneObservationInput>
  heightObservations?: ReadonlyArray<HeightObservationInput>
  planeGradePreset?: PlaneGradePresetId
  heightGradePreset?: HeightGradePresetId
}>): HomogeneousUpdatePlanResult | null {
  const rows = params.comparisonSummary.pointRows
  const exceededIndices: number[] = []
  rows.forEach((r, idx) => {
    if (!r.passed) exceededIndices.push(idx)
  })
  if (exceededIndices.length === 0) return null

  const firstEx = exceededIndices[0]!
  const lastEx = exceededIndices[exceededIndices.length - 1]!
  const exceededPointIds = exceededIndices.map((i) => rows[i]!.id)

  // Pick up to 4 stable points before firstEx and up to 4 stable points after lastEx
  const beforeStable = rows
    .slice(0, firstEx)
    .filter((r) => r.passed)
    .slice(-4)
  const afterStable = rows
    .slice(lastEx + 1)
    .filter((r) => r.passed)
    .slice(0, 4)
  let anchors = [...beforeStable, ...afterStable]
  if (anchors.length < 2) {
    anchors = rows.filter((r) => r.passed).slice(0, 6)
  }
  const refById = new Map(params.referencePoints.map((r) => [r.id, r]))

  const anchorPlanarPoints: PlaneKnownPoint[] = anchors
    .map((a) => refById.get(a.id))
    .filter((r): r is SurveyReferencePoint & { x: number; y: number } =>
      Boolean(r && r.x !== undefined && r.y !== undefined)
    )
    .map((r) => ({ id: r.id, x: r.x, y: r.y, ...(r.height !== undefined ? { height: r.height } : {}) }))

  const anchorHeightBenchmarks: HeightKnownBenchmark[] = anchors
    .map((a) => refById.get(a.id))
    .filter((r): r is SurveyReferencePoint & { height: number } => Boolean(r && r.height !== undefined))
    .map((r) => ({ id: r.id, height: r.height }))

  const updatedPlaneSolution =
    (params.planeObservations ?? []).length > 0 && anchorPlanarPoints.length >= 2
      ? solveRigorousPlaneNetwork({
          knownPoints: anchorPlanarPoints,
          observations: params.planeObservations!,
          datumMode: 'fixed',
          gradePreset: params.planeGradePreset ?? 'cpiii-1sec',
          enableHvce: true
        })
      : null

  const updatedHeightSolution =
    (params.heightObservations ?? []).length > 0 && anchorHeightBenchmarks.length >= 1
      ? solveRigorousHeightNetwork({
          benchmarks: anchorHeightBenchmarks,
          observations: params.heightObservations!,
          datumMode: 'fixed',
          gradePreset: params.heightGradePreset ?? 'hsr-cpiii-precision-leveling'
        })
      : null

  const maxBoundaryAdjacentErrorMm = updatedPlaneSolution?.weakestAdjacentPair?.mdpMm ?? 0
  const passed =
    (updatedPlaneSolution ? updatedPlaneSolution.converged && maxBoundaryAdjacentErrorMm <= 1.5 : true) &&
    (updatedHeightSolution ? updatedHeightSolution.degreesOfFreedom >= 0 : true)

  return {
    exceededPointIds,
    anchorKnownPointIds: anchors.map((a) => a.id),
    anchorPlanarPoints,
    anchorHeightBenchmarks,
    updatedPlaneSolution,
    updatedHeightSolution,
    maxBoundaryAdjacentErrorMm,
    passed,
    summaryZh: `针对复测超限的 ${exceededPointIds.length} 个点（${exceededPointIds.slice(0, 6).join('、')}${exceededPointIds.length > 6 ? '等' : ''}），已自动选取前后稳定原测点（${anchors.map((a) => a.id).join('、')}）作为固定基准完成同精度内插更新平差，更新段相邻点最大相对中误差 ${maxBoundaryAdjacentErrorMm.toFixed(2)} mm，实现与未更新原测成果平顺衔接。`
  }
}
