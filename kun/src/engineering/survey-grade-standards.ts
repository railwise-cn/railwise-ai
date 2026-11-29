/**
 * National & rail/metro engineering surveying grade tolerance library.
 *
 * Covers:
 * - GB 50026-2020 《工程测量标准》
 * - GB/T 50308-2017 《城市轨道交通工程测量规范》
 * - TB 10601-2022 《高速铁路工程测量规范》
 * - GB/T 12897-2006 《国家一、二等水准测量规范》
 * - GB/T 12898-2009 《国家三、四等水准测量规范》
 */

export type PlaneGradePresetId =
  | 'cpiii-1sec'
  | 'cpiii-05sec'
  | 'metro-precision'
  | 'grade-3-plane'
  | 'grade-4-plane'
  | 'order-1-traverse'
  | 'order-2-traverse'

export type PlaneGradeStandard = Readonly<{
  id: PlaneGradePresetId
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
}>

export const PLANE_GRADE_STANDARDS: Readonly<Record<PlaneGradePresetId, PlaneGradeStandard>> = {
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
    minEdgeRelativePrecisionDenom: 50_000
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
    interRoundDistanceSpreadMm: 2.0,
    angularClosureCoeffArcSec: 2.0,
    traverseRelativeClosureDenom: 80_000,
    maxPointErrorMm: 8.0,
    maxAdjacentRelativeErrorMm: 1.0,
    minEdgeRelativePrecisionDenom: 80_000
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
  'order-2-traverse': {
    id: 'order-2-traverse',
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
  }
}

export type HeightGradePresetId =
  | 'leveling-grade-1'
  | 'leveling-grade-2'
  | 'metro-precision-leveling'
  | 'monitoring-grade-2'
  | 'leveling-grade-3'
  | 'leveling-grade-4'
  | 'trig-height-grade-4'

export type HeightGradeStandard = Readonly<{
  id: HeightGradePresetId
  labelZh: string
  standardCode: string
  /** Loop/route closure coefficient c_L in ±c_L * sqrt(L_km) (mm). */
  closurePerSqrtKmMm: number
  /** Mountain/station closure coefficient c_n in ±c_n * sqrt(n_stations) (mm). */
  closurePerSqrtStationMm: number
  /** Forward-backward section discrepancy coefficient in ±d * sqrt(R_km) (mm). */
  roundTripPerSqrtKmMm: number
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
    labelZh: '国家二等精密水准 / CPIII 高程网（±4√L mm · GB/T 12897 / TB 10601）',
    standardCode: 'GB/T 12897 / TB 10601',
    closurePerSqrtKmMm: 4.0,
    closurePerSqrtStationMm: 1.0,
    roundTripPerSqrtKmMm: 4.0,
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
  'metro-precision-leveling': {
    id: 'metro-precision-leveling',
    labelZh: '城市轨道交通精密水准网（±8√L mm · GB/T 50308）',
    standardCode: 'GB/T 50308-2017',
    closurePerSqrtKmMm: 8.0,
    closurePerSqrtStationMm: 2.0,
    roundTripPerSqrtKmMm: 8.0,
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
  'trig-height-grade-4': {
    id: 'trig-height-grade-4',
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
