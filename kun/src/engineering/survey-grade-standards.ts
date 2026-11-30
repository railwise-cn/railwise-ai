/**
 * National & rail/metro engineering surveying grade tolerance library.
 *
 * Covers:
 * - TB 10601-2022 《高速铁路工程测量规范》 & 铁建设〔2009〕20号（CP0 / CPI / CPII / 长大隧道二等 / CPIII / CPIII精密水准）
 * - GB 50026-2020 《工程测量标准》
 * - GB/T 50308-2017 《城市轨道交通工程测量规范》
 * - GB/T 12897-2006 《国家一、二等水准测量规范》
 * - GB/T 12898-2009 《国家三、四等水准测量规范》
 */

export type SurveyGradeCategoryGroup =
  | 'general-gb50026'
  | 'highway-bridge-tunnel'
  | 'urban-metro'
  | 'railway-hsr'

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

export type PlaneGradeStandard = Readonly<{
  id: PlaneGradePresetId
  categoryGroup?: SurveyGradeCategoryGroup
  labelZh: string
  standardCode: string
  /** Prior direction standard error (arcsec). */
  directionSigmaArcSec: number
  /** Prior distance fixed error a (mm). */
  distanceFixedMm: number
  /** Prior distance proportional error b (ppm = mm/km). */
  distancePpm: number
  /** Multi-round field tolerances (arcsec / mm). */
  halfRoundZeroClosureArcSec: number
  twoCSpreadArcSec: number
  indexSpreadArcSec: number
  interRoundDirectionSpreadArcSec: number
  interRoundDistanceSpreadMm: number
  /** Pre-adjustment traverse angular closure coefficient c in ±c*sqrt(n) (arcsec). */
  angularClosureCoeffArcSec: number
  /** Pre-adjustment traverse relative closure denominator limit K (f_s / sumS <= 1/K). */
  traverseRelativeClosureDenom: number
  /** Post-adjustment weakest point position error limit Mp (mm). */
  maxPointErrorMm: number
  /** Post-adjustment adjacent point relative error limit (mm), if applicable. */
  maxAdjacentRelativeErrorMm: number
  /** Post-adjustment weakest edge relative precision denominator T (m_S / S <= 1/T). */
  minEdgeRelativePrecisionDenom: number
  /** TB 10601 post-adjustment residual limits (free network vs constrained CPI/CPII tie vs CPIII internal). */
  freeDirResidualLimitArcSec?: number
  freeDistResidualLimitMm?: number
  constrainedTieDirResidualLimitArcSec?: number
  constrainedTieDistResidualLimitMm?: number
  constrainedInternalDirResidualLimitArcSec?: number
  constrainedInternalDistResidualLimitMm?: number
}>

export const PLANE_GRADE_STANDARDS: Readonly<Record<PlaneGradePresetId, PlaneGradeStandard>> = {
  'hsr-cp0-gps': {
    id: 'hsr-cp0-gps',
    labelZh: '高铁 CP0 框架基准网（GPS 50km · TB 10601）',
    standardCode: 'TB 10601-2022',
    directionSigmaArcSec: 0.5,
    distanceFixedMm: 3.0,
    distancePpm: 0.5,
    halfRoundZeroClosureArcSec: 4.0,
    twoCSpreadArcSec: 6.0,
    indexSpreadArcSec: 6.0,
    interRoundDirectionSpreadArcSec: 4.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 1.4,
    traverseRelativeClosureDenom: 250_000,
    maxPointErrorMm: 20.0,
    maxAdjacentRelativeErrorMm: 20.0,
    minEdgeRelativePrecisionDenom: 1_000_000
  },
  'hsr-cpi-gps': {
    id: 'hsr-cpi-gps',
    labelZh: '高铁 CPI 基础平面控制网（二等 GPS ≤4km · TB 10601）',
    standardCode: 'TB 10601-2022',
    directionSigmaArcSec: 1.0,
    distanceFixedMm: 2.0,
    distancePpm: 1.0,
    halfRoundZeroClosureArcSec: 5.0,
    twoCSpreadArcSec: 8.0,
    indexSpreadArcSec: 8.0,
    interRoundDirectionSpreadArcSec: 5.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 2.0,
    traverseRelativeClosureDenom: 130_000,
    maxPointErrorMm: 15.0,
    maxAdjacentRelativeErrorMm: 10.0,
    minEdgeRelativePrecisionDenom: 180_000
  },
  'hsr-cpii-traverse': {
    id: 'hsr-cpii-traverse',
    labelZh: '高铁 CPII 线路平面控制网（三等导线/GPS 400~800m · TB 10601）',
    standardCode: 'TB 10601-2022',
    directionSigmaArcSec: 1.8,
    distanceFixedMm: 1.0,
    distancePpm: 1.0,
    halfRoundZeroClosureArcSec: 6.0,
    twoCSpreadArcSec: 9.0,
    indexSpreadArcSec: 9.0,
    interRoundDirectionSpreadArcSec: 6.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 3.6,
    traverseRelativeClosureDenom: 55_000,
    maxPointErrorMm: 12.0,
    maxAdjacentRelativeErrorMm: 8.0,
    minEdgeRelativePrecisionDenom: 100_000
  },
  'hsr-cpii-tunnel-grade2': {
    id: 'hsr-cpii-tunnel-grade2',
    labelZh: '高铁长大隧道 CPII 二等导线控制网（附合长 >7km · TB 10601）',
    standardCode: 'TB 10601-2022',
    directionSigmaArcSec: 1.0,
    distanceFixedMm: 1.0,
    distancePpm: 1.0,
    halfRoundZeroClosureArcSec: 4.0,
    twoCSpreadArcSec: 6.0,
    indexSpreadArcSec: 6.0,
    interRoundDirectionSpreadArcSec: 4.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 2.0,
    traverseRelativeClosureDenom: 80_000,
    maxPointErrorMm: 12.0,
    maxAdjacentRelativeErrorMm: 8.0,
    minEdgeRelativePrecisionDenom: 120_000
  },
  'cpiii-1sec': {
    id: 'cpiii-1sec',
    labelZh: '轨道控制网 CPIII（1″级全站仪 · TB 10601 / GB 50308）',
    standardCode: 'TB 10601 / GB/T 50308',
    directionSigmaArcSec: 1.0,
    distanceFixedMm: 1.0,
    distancePpm: 1.5,
    halfRoundZeroClosureArcSec: 6.0,
    twoCSpreadArcSec: 9.0,
    indexSpreadArcSec: 9.0,
    interRoundDirectionSpreadArcSec: 6.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 3.0,
    traverseRelativeClosureDenom: 50_000,
    maxPointErrorMm: 10.0,
    maxAdjacentRelativeErrorMm: 1.0,
    minEdgeRelativePrecisionDenom: 50_000,
    freeDirResidualLimitArcSec: 3.0,
    freeDistResidualLimitMm: 2.0,
    constrainedTieDirResidualLimitArcSec: 4.0,
    constrainedTieDistResidualLimitMm: 4.0,
    constrainedInternalDirResidualLimitArcSec: 3.0,
    constrainedInternalDistResidualLimitMm: 2.0
  },
  'cpiii-05sec': {
    id: 'cpiii-05sec',
    labelZh: '高铁精密轨道控制网 CPIII（0.5″级 · TB 10601）',
    standardCode: 'TB 10601-2022',
    directionSigmaArcSec: 0.5,
    distanceFixedMm: 1.0,
    distancePpm: 1.0,
    halfRoundZeroClosureArcSec: 4.0,
    twoCSpreadArcSec: 6.0,
    indexSpreadArcSec: 6.0,
    interRoundDirectionSpreadArcSec: 4.0,
    interRoundDistanceSpreadMm: 1.0,
    angularClosureCoeffArcSec: 2.0,
    traverseRelativeClosureDenom: 80_000,
    maxPointErrorMm: 8.0,
    maxAdjacentRelativeErrorMm: 1.0,
    minEdgeRelativePrecisionDenom: 80_000,
    freeDirResidualLimitArcSec: 3.0,
    freeDistResidualLimitMm: 2.0,
    constrainedTieDirResidualLimitArcSec: 4.0,
    constrainedTieDistResidualLimitMm: 4.0,
    constrainedInternalDirResidualLimitArcSec: 3.0,
    constrainedInternalDistResidualLimitMm: 2.0
  },
  'metro-precision': {
    id: 'metro-precision',
    labelZh: '城市轨道交通精密导线网（GB/T 50308 精密导线）',
    standardCode: 'GB/T 50308-2017',
    directionSigmaArcSec: 2.5,
    distanceFixedMm: 2.0,
    distancePpm: 2.0,
    halfRoundZeroClosureArcSec: 8.0,
    twoCSpreadArcSec: 13.0,
    indexSpreadArcSec: 12.0,
    interRoundDirectionSpreadArcSec: 9.0,
    interRoundDistanceSpreadMm: 3.0,
    angularClosureCoeffArcSec: 5.0,
    traverseRelativeClosureDenom: 40_000,
    maxPointErrorMm: 15.0,
    maxAdjacentRelativeErrorMm: 8.0,
    minEdgeRelativePrecisionDenom: 60_000
  },
  'grade-3-plane': {
    id: 'grade-3-plane',
    labelZh: '三等平面控制网 / 边角网（GB 50026-2020）',
    standardCode: 'GB 50026-2020',
    directionSigmaArcSec: 1.8,
    distanceFixedMm: 2.0,
    distancePpm: 2.0,
    halfRoundZeroClosureArcSec: 6.0,
    twoCSpreadArcSec: 9.0,
    indexSpreadArcSec: 9.0,
    interRoundDirectionSpreadArcSec: 6.0,
    interRoundDistanceSpreadMm: 3.0,
    angularClosureCoeffArcSec: 3.6,
    traverseRelativeClosureDenom: 55_000,
    maxPointErrorMm: 20.0,
    maxAdjacentRelativeErrorMm: 10.0,
    minEdgeRelativePrecisionDenom: 80_000
  },
  'grade-4-plane': {
    id: 'grade-4-plane',
    labelZh: '四等导线 / 边角控制网（GB 50026-2020）',
    standardCode: 'GB 50026-2020',
    directionSigmaArcSec: 2.5,
    distanceFixedMm: 2.0,
    distancePpm: 2.0,
    halfRoundZeroClosureArcSec: 8.0,
    twoCSpreadArcSec: 13.0,
    indexSpreadArcSec: 12.0,
    interRoundDirectionSpreadArcSec: 9.0,
    interRoundDistanceSpreadMm: 4.0,
    angularClosureCoeffArcSec: 5.0,
    traverseRelativeClosureDenom: 35_000,
    maxPointErrorMm: 25.0,
    maxAdjacentRelativeErrorMm: 12.0,
    minEdgeRelativePrecisionDenom: 45_000
  },
  'order-1-traverse': {
    id: 'order-1-traverse',
    labelZh: '一级导线控制网（GB 50026-2020）',
    standardCode: 'GB 50026-2020',
    directionSigmaArcSec: 5.0,
    distanceFixedMm: 3.0,
    distancePpm: 3.0,
    halfRoundZeroClosureArcSec: 12.0,
    twoCSpreadArcSec: 18.0,
    indexSpreadArcSec: 18.0,
    interRoundDirectionSpreadArcSec: 12.0,
    interRoundDistanceSpreadMm: 5.0,
    angularClosureCoeffArcSec: 10.0,
    traverseRelativeClosureDenom: 15_000,
    maxPointErrorMm: 50.0,
    maxAdjacentRelativeErrorMm: 20.0,
    minEdgeRelativePrecisionDenom: 20_000
  },
  'grade-2-plane': {
    id: 'grade-2-plane',
    categoryGroup: 'general-gb50026',
    labelZh: '二等平面控制网 / 特大桥首级网（GB 50026-2020）',
    standardCode: 'GB 50026-2020',
    directionSigmaArcSec: 1.0,
    distanceFixedMm: 1.0,
    distancePpm: 1.0,
    halfRoundZeroClosureArcSec: 4.0,
    twoCSpreadArcSec: 6.0,
    indexSpreadArcSec: 6.0,
    interRoundDirectionSpreadArcSec: 4.0,
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 2.0,
    traverseRelativeClosureDenom: 130_000,
    maxPointErrorMm: 15.0,
    maxAdjacentRelativeErrorMm: 8.0,
    minEdgeRelativePrecisionDenom: 180_000
  },
  'highway-tunnel-traverse': {
    id: 'highway-tunnel-traverse',
    categoryGroup: 'highway-bridge-tunnel',
    labelZh: '公路长大隧道洞内精密导线网（JTG/T 3360-01）',
    standardCode: 'JTG/T 3360-01',
    directionSigmaArcSec: 1.8,
    distanceFixedMm: 2.0,
    distancePpm: 2.0,
    halfRoundZeroClosureArcSec: 6.0,
    twoCSpreadArcSec: 9.0,
    indexSpreadArcSec: 9.0,
    interRoundDirectionSpreadArcSec: 6.0,
    interRoundDistanceSpreadMm: 2.5,
    angularClosureCoeffArcSec: 3.6,
    traverseRelativeClosureDenom: 50_000,
    maxPointErrorMm: 20.0,
    maxAdjacentRelativeErrorMm: 10.0,
    minEdgeRelativePrecisionDenom: 70_000
  },
  'order-2-traverse': {
    id: 'order-2-traverse',
    categoryGroup: 'general-gb50026',
    labelZh: '二级导线控制网（GB 50026-2020）',
    standardCode: 'GB 50026-2020',
    directionSigmaArcSec: 8.0,
    distanceFixedMm: 5.0,
    distancePpm: 5.0,
    halfRoundZeroClosureArcSec: 18.0,
    twoCSpreadArcSec: 24.0,
    indexSpreadArcSec: 24.0,
    interRoundDirectionSpreadArcSec: 18.0,
    interRoundDistanceSpreadMm: 8.0,
    angularClosureCoeffArcSec: 16.0,
    traverseRelativeClosureDenom: 10_000,
    maxPointErrorMm: 50.0,
    maxAdjacentRelativeErrorMm: 30.0,
    minEdgeRelativePrecisionDenom: 10_000
  },
  'order-3-traverse': {
    id: 'order-3-traverse',
    categoryGroup: 'general-gb50026',
    labelZh: '三级 / 图根导线控制网（GB 50026-2020 / CJJ/T 8）',
    standardCode: 'GB 50026-2020 / CJJ/T 8',
    directionSigmaArcSec: 12.0,
    distanceFixedMm: 5.0,
    distancePpm: 5.0,
    halfRoundZeroClosureArcSec: 24.0,
    twoCSpreadArcSec: 36.0,
    indexSpreadArcSec: 36.0,
    interRoundDirectionSpreadArcSec: 24.0,
    interRoundDistanceSpreadMm: 10.0,
    angularClosureCoeffArcSec: 24.0,
    traverseRelativeClosureDenom: 5_000,
    maxPointErrorMm: 70.0,
    maxAdjacentRelativeErrorMm: 50.0,
    minEdgeRelativePrecisionDenom: 5_000
  }
}

export type HeightGradePresetId =
  | 'leveling-grade-1'
  | 'leveling-grade-2'
  | 'hsr-cpiii-precision-leveling'
  | 'metro-precision-leveling'
  | 'monitoring-grade-2'
  | 'leveling-grade-3'
  | 'leveling-grade-4'
  | 'municipal-ordinary-leveling'
  | 'trig-height-grade-2'
  | 'trig-height-grade-4'

export type HeightGradeStandard = Readonly<{
  id: HeightGradePresetId
  categoryGroup?: SurveyGradeCategoryGroup
  labelZh: string
  standardCode: string
  /** Loop/route closure coefficient c_L in ±c_L * sqrt(L_km) (mm). */
  closurePerSqrtKmMm: number
  /** Mountain/station closure coefficient c_n in ±c_n * sqrt(n_stations) (mm). */
  closurePerSqrtStationMm: number
  /** Forward-backward section discrepancy coefficient in ±d * sqrt(R_km) (mm). */
  roundTripPerSqrtKmMm: number
  /** Left-right parallel rail route discrepancy coefficient in ±c_LR * sqrt(K_km) (mm), TB 10601 CPIII = 6.0. */
  leftRightRoutePerSqrtKmMm?: number
  /** Check against previously measured section discrepancy coefficient in ±c_chk * sqrt(R_i) (mm). */
  checkMeasuredSectionPerSqrtKmMm?: number
  /** Maximum attached leveling route length (km). */
  maxAttachedRouteKm?: number
  /** Minimum known benchmarks required per independent leveling section. */
  minBenchmarkCount?: number
  /** Per-km accidental standard error limit M_Delta (mm/sqrt(km)). */
  maxAccidentalPerKmMm: number
  /** Per-km full standard error limit M_W / mu (mm/sqrt(km)). */
  maxFullPerKmMm: number
  /** Weakest point elevation standard error limit M_H (mm). */
  maxPointElevationErrorMm: number
  /** Digital level fieldbook station QC limits. */
  maxSightLengthM: number
  maxSightImbalanceM: number
  maxCumulativeImbalanceM: number
  minGroundClearanceM: number
  maxRepeatReadingDiffMm: number
  maxStationHeightDiffDiscrepancyMm: number
}>

export const HEIGHT_GRADE_STANDARDS: Readonly<Record<HeightGradePresetId, HeightGradeStandard>> = {
  'leveling-grade-1': {
    id: 'leveling-grade-1',
    labelZh: '国家一等精密水准（±2√L mm · GB/T 12897）',
    standardCode: 'GB/T 12897-2006',
    closurePerSqrtKmMm: 2.0,
    closurePerSqrtStationMm: 0.5,
    roundTripPerSqrtKmMm: 2.0,
    checkMeasuredSectionPerSqrtKmMm: 3.0,
    maxAccidentalPerKmMm: 0.45,
    maxFullPerKmMm: 1.0,
    maxPointElevationErrorMm: 2.0,
    maxSightLengthM: 35,
    maxSightImbalanceM: 0.5,
    maxCumulativeImbalanceM: 1.5,
    minGroundClearanceM: 0.5,
    maxRepeatReadingDiffMm: 0.3,
    maxStationHeightDiffDiscrepancyMm: 0.4
  },
  'leveling-grade-2': {
    id: 'leveling-grade-2',
    labelZh: '高铁线路水准基点二等水准（±4√L mm · TB 10601 / GB/T 12897）',
    standardCode: 'TB 10601-2022 / GB/T 12897',
    closurePerSqrtKmMm: 4.0,
    closurePerSqrtStationMm: 0.8,
    roundTripPerSqrtKmMm: 4.0,
    checkMeasuredSectionPerSqrtKmMm: 6.0,
    maxAttachedRouteKm: 400,
    minBenchmarkCount: 2,
    maxAccidentalPerKmMm: 1.0,
    maxFullPerKmMm: 2.0,
    maxPointElevationErrorMm: 3.0,
    maxSightLengthM: 50,
    maxSightImbalanceM: 1.0,
    maxCumulativeImbalanceM: 3.0,
    minGroundClearanceM: 0.3,
    maxRepeatReadingDiffMm: 0.4,
    maxStationHeightDiffDiscrepancyMm: 0.6
  },
  'hsr-cpiii-precision-leveling': {
    id: 'hsr-cpiii-precision-leveling',
    labelZh: '高铁 CPIII 精密水准控制网（矩形环 ±8√L · 左右路线 ±6√K · TB 10601）',
    standardCode: 'TB 10601-2022',
    closurePerSqrtKmMm: 8.0,
    closurePerSqrtStationMm: 1.6,
    roundTripPerSqrtKmMm: 8.0,
    leftRightRoutePerSqrtKmMm: 6.0,
    checkMeasuredSectionPerSqrtKmMm: 8.0,
    maxAttachedRouteKm: 3.0,
    minBenchmarkCount: 3,
    maxAccidentalPerKmMm: 2.0,
    maxFullPerKmMm: 4.0,
    maxPointElevationErrorMm: 3.0,
    maxSightLengthM: 60,
    maxSightImbalanceM: 1.5,
    maxCumulativeImbalanceM: 5.0,
    minGroundClearanceM: 0.3,
    maxRepeatReadingDiffMm: 0.5,
    maxStationHeightDiffDiscrepancyMm: 0.7
  },
  'metro-precision-leveling': {
    id: 'metro-precision-leveling',
    labelZh: '城市轨道交通精密水准网（±8√L mm · GB/T 50308）',
    standardCode: 'GB/T 50308-2017',
    closurePerSqrtKmMm: 8.0,
    closurePerSqrtStationMm: 2.0,
    roundTripPerSqrtKmMm: 8.0,
    checkMeasuredSectionPerSqrtKmMm: 8.0,
    maxAccidentalPerKmMm: 2.0,
    maxFullPerKmMm: 4.0,
    maxPointElevationErrorMm: 5.0,
    maxSightLengthM: 50,
    maxSightImbalanceM: 1.0,
    maxCumulativeImbalanceM: 3.0,
    minGroundClearanceM: 0.3,
    maxRepeatReadingDiffMm: 0.5,
    maxStationHeightDiffDiscrepancyMm: 0.7
  },
  'monitoring-grade-2': {
    id: 'monitoring-grade-2',
    labelZh: '地铁保护区/运营期变形监测Ⅱ级水准（±0.3√n 或 ±4√L mm · GB/T 50308）',
    standardCode: 'GB/T 50308-2017 / GB 50911',
    closurePerSqrtKmMm: 4.0,
    closurePerSqrtStationMm: 0.3,
    roundTripPerSqrtKmMm: 4.0,
    maxAccidentalPerKmMm: 0.5,
    maxFullPerKmMm: 1.0,
    maxPointElevationErrorMm: 0.5,
    maxSightLengthM: 30,
    maxSightImbalanceM: 0.5,
    maxCumulativeImbalanceM: 1.5,
    minGroundClearanceM: 0.3,
    maxRepeatReadingDiffMm: 0.3,
    maxStationHeightDiffDiscrepancyMm: 0.4
  },
  'leveling-grade-3': {
    id: 'leveling-grade-3',
    labelZh: '国家三等水准控制网（±12√L mm · GB/T 12898）',
    standardCode: 'GB/T 12898-2009',
    closurePerSqrtKmMm: 12.0,
    closurePerSqrtStationMm: 3.5,
    roundTripPerSqrtKmMm: 12.0,
    maxAccidentalPerKmMm: 3.0,
    maxFullPerKmMm: 6.0,
    maxPointElevationErrorMm: 10.0,
    maxSightLengthM: 75,
    maxSightImbalanceM: 2.0,
    maxCumulativeImbalanceM: 5.0,
    minGroundClearanceM: 0.3,
    maxRepeatReadingDiffMm: 1.5,
    maxStationHeightDiffDiscrepancyMm: 2.0
  },
  'leveling-grade-4': {
    id: 'leveling-grade-4',
    labelZh: '国家四等水准控制网（±20√L mm · GB/T 12898）',
    standardCode: 'GB/T 12898-2009',
    closurePerSqrtKmMm: 20.0,
    closurePerSqrtStationMm: 5.0,
    roundTripPerSqrtKmMm: 20.0,
    maxAccidentalPerKmMm: 5.0,
    maxFullPerKmMm: 10.0,
    maxPointElevationErrorMm: 20.0,
    maxSightLengthM: 100,
    maxSightImbalanceM: 3.0,
    maxCumulativeImbalanceM: 10.0,
    minGroundClearanceM: 0.2,
    maxRepeatReadingDiffMm: 2.0,
    maxStationHeightDiffDiscrepancyMm: 3.0
  },
  'municipal-ordinary-leveling': {
    id: 'municipal-ordinary-leveling',
    categoryGroup: 'general-gb50026',
    labelZh: '图根 / 普通工程水准控制网（±40√L mm · GB 50026）',
    standardCode: 'GB 50026-2020',
    closurePerSqrtKmMm: 40.0,
    closurePerSqrtStationMm: 10.0,
    roundTripPerSqrtKmMm: 40.0,
    maxAccidentalPerKmMm: 10.0,
    maxFullPerKmMm: 20.0,
    maxPointElevationErrorMm: 30.0,
    maxSightLengthM: 120,
    maxSightImbalanceM: 5.0,
    maxCumulativeImbalanceM: 10.0,
    minGroundClearanceM: 0.2,
    maxRepeatReadingDiffMm: 3.0,
    maxStationHeightDiffDiscrepancyMm: 5.0
  },
  'trig-height-grade-2': {
    id: 'trig-height-grade-2',
    categoryGroup: 'highway-bridge-tunnel',
    labelZh: '桥隧跨河二/三等光电测距三角高程网（±12√L mm · GB 50026 / JTG）',
    standardCode: 'GB 50026-2020 / JTG',
    closurePerSqrtKmMm: 12.0,
    closurePerSqrtStationMm: 3.0,
    roundTripPerSqrtKmMm: 12.0,
    maxAccidentalPerKmMm: 3.0,
    maxFullPerKmMm: 6.0,
    maxPointElevationErrorMm: 10.0,
    maxSightLengthM: 800,
    maxSightImbalanceM: 30,
    maxCumulativeImbalanceM: 60,
    minGroundClearanceM: 0.5,
    maxRepeatReadingDiffMm: 2.0,
    maxStationHeightDiffDiscrepancyMm: 3.0
  },
  'trig-height-grade-4': {
    id: 'trig-height-grade-4',
    categoryGroup: 'general-gb50026',
    labelZh: '电磁波测距四等三角高程网（±20√L mm · GB 50026）',
    standardCode: 'GB 50026-2020',
    closurePerSqrtKmMm: 20.0,
    closurePerSqrtStationMm: 5.0,
    roundTripPerSqrtKmMm: 20.0,
    maxAccidentalPerKmMm: 5.0,
    maxFullPerKmMm: 10.0,
    maxPointElevationErrorMm: 20.0,
    maxSightLengthM: 1_000,
    maxSightImbalanceM: 50,
    maxCumulativeImbalanceM: 100,
    minGroundClearanceM: 0.5,
    maxRepeatReadingDiffMm: 3.0,
    maxStationHeightDiffDiscrepancyMm: 5.0
  }
}
