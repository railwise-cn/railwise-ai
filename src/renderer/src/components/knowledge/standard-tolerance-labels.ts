export type ToleranceLabelSpec = {
  zh: string
  en: string
  /** Optional unit suffix appended when the raw value does not already carry a unit. */
  unitZh?: string
  unitEn?: string
}

/**
 * Complete bilingual engineering terminology dictionary covering all tolerance keys
 * across all 24 offline rail-transit, geotechnical, and surveying standards in
 * `kun/src/engineering/survey-standards-catalog.ts`.
 */
export const STANDARD_TOLERANCE_SPECS: Record<string, ToleranceLabelSpec> = {
  // === TB 10601-2022 高速铁路工程测量规范 / 铁路精密控制网与轨道精调 ===
  adjacentHeightSigmaMaxMm: { zh: '相邻点高差中误差', en: 'Adjacent height sigma (max)', unitZh: 'mm', unitEn: 'mm' },
  adjacentRelativePointSigmaMaxMm: { zh: '相邻点相对点位中误差', en: 'Adjacent relative point sigma', unitZh: 'mm', unitEn: 'mm' },
  chord10mProfileAlignmentMaxMm: { zh: '10m 弦高低/轨向偏差', en: '10m chord profile/alignment', unitZh: 'mm', unitEn: 'mm' },
  chord300mLongWaveMaxMm: { zh: '300m 弦长波高低/轨向偏差', en: '300m chord long-wave dev.', unitZh: 'mm', unitEn: 'mm' },
  cpiMaxSpacingKm: { zh: 'CPI 控制点最大间距', en: 'CPI max point spacing', unitZh: 'km', unitEn: 'km' },
  cpiWeakestRelativeEdgeError: { zh: 'CPI 最弱边相对中误差', en: 'CPI weakest relative edge error' },
  cpiiSpacingMaxM: { zh: 'CPII 控制点最大间距', en: 'CPII max spacing', unitZh: 'm', unitEn: 'm' },
  cpiiSpacingMinM: { zh: 'CPII 控制点最小间距', en: 'CPII min spacing', unitZh: 'm', unitEn: 'm' },
  cpiiWeakestRelativeEdgeError: { zh: 'CPII 最弱边相对中误差', en: 'CPII weakest relative edge error' },
  cpiiiLevelingClosureMmSqrtKm: { zh: 'CPIII 水准闭合差', en: 'CPIII leveling closure', unitZh: 'mm', unitEn: 'mm' },
  cpiiiMaxSightM: { zh: 'CPIII 观测最大视线长', en: 'CPIII max sight distance', unitZh: 'm', unitEn: 'm' },
  cpiiiPairSpacingMaxM: { zh: 'CPIII 对点最大间距', en: 'CPIII pair max spacing', unitZh: 'm', unitEn: 'm' },
  cpiiiPairSpacingMinM: { zh: 'CPIII 对点最小间距', en: 'CPIII pair min spacing', unitZh: 'm', unitEn: 'm' },
  cpiiiRemeasureAdjacentDiffMaxMm: { zh: 'CPIII 复测相邻点相对较差', en: 'CPIII remeasure adjacent diff', unitZh: 'mm', unitEn: 'mm' },
  cpiiiRemeasureCoordDiffMaxMm: { zh: 'CPIII 平面复测坐标较差', en: 'CPIII remeasure coord diff', unitZh: 'mm', unitEn: 'mm' },
  cpiiiRemeasureHeightDiffMaxMm: { zh: 'CPIII 高程复测较差', en: 'CPIII remeasure height diff', unitZh: 'mm', unitEn: 'mm' },
  cpiiiTieMaxSightM: { zh: 'CPIII 联测最大视线长', en: 'CPIII tie max sight distance', unitZh: 'm', unitEn: 'm' },
  crossLevelDevMm: { zh: '水平（超高）允许偏差', en: 'Cross-level deviation', unitZh: 'mm', unitEn: 'mm' },
  freeStationSpacingMaxM: { zh: '自由设站最大间距', en: 'Free-station max spacing', unitZh: 'm', unitEn: 'm' },
  gaugeDevMm: { zh: '轨距允许偏差', en: 'Track gauge deviation', unitZh: 'mm', unitEn: 'mm' },
  perKmAccidentalSigmaMm: { zh: '每公里偶然中误差 MΔ', en: 'Accidental sigma per km (MΔ)', unitZh: 'mm', unitEn: 'mm' },
  perKmTotalSigmaMm: { zh: '每公里全中误差 Mw', en: 'Total sigma per km (Mw)', unitZh: 'mm', unitEn: 'mm' },
  routeLevelingClosureMmSqrtKm: { zh: '线路水准闭合差', en: 'Route leveling closure', unitZh: 'mm', unitEn: 'mm' },
  thirdSideCosineCheckMaxMm: { zh: 'CPIII 相邻点余弦校核较差', en: 'Third-side cosine check diff', unitZh: 'mm', unitEn: 'mm' },

  // === GB/T 50308-2017 城市轨道交通工程测量规范 ===
  azimuthClosureArcsecSqrtN: { zh: '精密导线方位角闭合差', en: 'Traverse azimuth closure' },
  heightTransferDiffMaxMm: { zh: '竖井高程传递互差', en: 'Shaft height transfer diff', unitZh: 'mm', unitEn: 'mm' },
  heightTransferIndependentRuns: { zh: '高程传递独立次数', en: 'Height transfer runs', unitZh: '次', unitEn: 'runs' },
  lateralBreakthroughLimitMm: { zh: '横向贯通极限误差', en: 'Lateral breakthrough limit', unitZh: 'mm', unitEn: 'mm' },
  lateralBreakthroughSigmaMm: { zh: '横向贯通中误差', en: 'Lateral breakthrough sigma', unitZh: 'mm', unitEn: 'mm' },
  meanEdgeLengthM: { zh: '精密导线平均边长', en: 'Mean traverse edge length', unitZh: 'm', unitEn: 'm' },
  relativeClosureMax: { zh: '导线全长相对闭合差', en: 'Traverse relative closure' },
  shaftOrientationSigmaMaxArcsec: { zh: '联系测量定向中误差', en: 'Shaft orientation sigma', unitZh: '″', unitEn: '″' },
  verticalBreakthroughLimitMm: { zh: '高程贯通极限误差', en: 'Vertical breakthrough limit', unitZh: 'mm', unitEn: 'mm' },
  verticalBreakthroughSigmaMm: { zh: '高程贯通中误差', en: 'Vertical breakthrough sigma', unitZh: 'mm', unitEn: 'mm' },
  weakestPointSigmaMaxMm: { zh: '最弱点点位中误差', en: 'Weakest point sigma', unitZh: 'mm', unitEn: 'mm' },

  // === GB 50026-2020 工程测量标准 & GB/T 12897 / 12898 水准规范 ===
  class1AzimuthClosure: { zh: '一级导线方位角闭合差', en: 'Class I azimuth closure' },
  class1RelativeClosure: { zh: '一级导线相对闭合差', en: 'Class I relative closure' },
  class2AzimuthClosure: { zh: '二级导线方位角闭合差', en: 'Class II azimuth closure' },
  class2RelativeClosure: { zh: '二级导线相对闭合差', en: 'Class II relative closure' },
  class3AzimuthClosure: { zh: '三级导线方位角闭合差', en: 'Class III azimuth closure' },
  class3RelativeClosure: { zh: '三级导线相对闭合差', en: 'Class III relative closure' },
  grade2ClosureMmSqrtKm: { zh: '二等水准闭合差', en: '2nd-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  grade3AzimuthClosure: { zh: '三等导线方位角闭合差', en: '3rd-order azimuth closure' },
  grade3ClosureMmSqrtKm: { zh: '三等水准闭合差', en: '3rd-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  grade3RelativeClosure: { zh: '三等导线相对闭合差', en: '3rd-order relative closure' },
  grade4AzimuthClosure: { zh: '四等导线方位角闭合差', en: '4th-order azimuth closure' },
  grade4ClosureMmSqrtKm: { zh: '四等水准闭合差', en: '4th-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  grade4RelativeClosure: { zh: '四等导线相对闭合差', en: '4th-order relative closure' },
  grade5ClosureMmSqrtKm: { zh: '五等水准闭合差', en: '5th-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  firstOrderClosureMmSqrtKm: { zh: '一等水准闭合差', en: '1st-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  firstOrderCumSightDiffMaxM: { zh: '一等前后视累积差', en: '1st-order cum. sight diff', unitZh: 'm', unitEn: 'm' },
  firstOrderMaxSightM: { zh: '一等最大视线长度', en: '1st-order max sight length', unitZh: 'm', unitEn: 'm' },
  firstOrderMDeltaMm: { zh: '一等每公里偶然中误差 MΔ', en: '1st-order MΔ per km', unitZh: 'mm', unitEn: 'mm' },
  firstOrderMWMm: { zh: '一等每公里全中误差 Mw', en: '1st-order Mw per km', unitZh: 'mm', unitEn: 'mm' },
  firstOrderSightDiffMaxM: { zh: '一等单站前后视距差', en: '1st-order sight diff max', unitZh: 'm', unitEn: 'm' },
  secondOrderClosureMmSqrtKm: { zh: '二等水准闭合差', en: '2nd-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  secondOrderCumSightDiffMaxM: { zh: '二等前后视累积差', en: '2nd-order cum. sight diff', unitZh: 'm', unitEn: 'm' },
  secondOrderMaxSightM: { zh: '二等最大视线长度', en: '2nd-order max sight length', unitZh: 'm', unitEn: 'm' },
  secondOrderMDeltaMm: { zh: '二等每公里偶然中误差 MΔ', en: '2nd-order MΔ per km', unitZh: 'mm', unitEn: 'mm' },
  secondOrderMWMm: { zh: '二等每公里全中误差 Mw', en: '2nd-order Mw per km', unitZh: 'mm', unitEn: 'mm' },
  secondOrderSightDiffMaxM: { zh: '二等单站前后视距差', en: '2nd-order sight diff max', unitZh: 'm', unitEn: 'm' },
  thirdOrderClosureMmSqrtKm: { zh: '三等水准闭合差', en: '3rd-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  thirdOrderCumSightDiffMaxM: { zh: '三等前后视累积差', en: '3rd-order cum. sight diff', unitZh: 'm', unitEn: 'm' },
  thirdOrderMaxSightM: { zh: '三等最大视线长度', en: '3rd-order max sight length', unitZh: 'm', unitEn: 'm' },
  thirdOrderSightDiffMaxM: { zh: '三等单站前后视距差', en: '3rd-order sight diff max', unitZh: 'm', unitEn: 'm' },
  fourthOrderClosureMmSqrtKm: { zh: '四等水准闭合差', en: '4th-order leveling closure', unitZh: 'mm', unitEn: 'mm' },
  fourthOrderCumSightDiffMaxM: { zh: '四等前后视累积差', en: '4th-order cum. sight diff', unitZh: 'm', unitEn: 'm' },
  fourthOrderMaxSightM: { zh: '四等最大视线长度', en: '4th-order max sight length', unitZh: 'm', unitEn: 'm' },
  fourthOrderSightDiffMaxM: { zh: '四等单站前后视距差', en: '4th-order sight diff max', unitZh: 'm', unitEn: 'm' },
  iAngleMaxArcsec: { zh: '水准仪 i 角限差', en: 'Level i-angle tolerance', unitZh: '″', unitEn: '″' },

  // === GB 50911-2013 城市轨道交通工程监测技术规范 & CJJ/T 202-2013 地保规范 ===
  ancillaryControlZoneM: { zh: '附属设施控制保护区范围', en: 'Ancillary control zone', unitZh: 'm', unitEn: 'm' },
  elevatedControlZoneM: { zh: '高架/地面线控制保护区范围', en: 'Elevated/at-grade control zone', unitZh: 'm', unitEn: 'm' },
  specialProtectionZoneExtendedM: { zh: '特别保护区扩展范围', en: 'Extended special protection zone', unitZh: 'm', unitEn: 'm' },
  specialProtectionZoneMinM: { zh: '特别保护区最小范围', en: 'Min special protection zone', unitZh: 'm', unitEn: 'm' },
  undergroundControlZoneM: { zh: '地下车站与隧道控制保护区', en: 'Underground control zone', unitZh: 'm', unitEn: 'm' },
  underwaterTunnelControlZoneM: { zh: '过江/水下隧道控制保护区', en: 'Underwater tunnel control zone', unitZh: 'm', unitEn: 'm' },
  heightSigmaMaxMm: { zh: '高程监测点中误差', en: 'Height monitoring sigma', unitZh: 'mm', unitEn: 'mm' },
  hydrostaticLevelResolutionMaxMm: { zh: '静力水准仪分辨力', en: 'Hydrostatic level resolution', unitZh: 'mm', unitEn: 'mm' },
  keyStageMinFrequencyPerDay: { zh: '关键工况最低监测频率', en: 'Key-stage min frequency', unitZh: '次/日', unitEn: '/day' },
  levelingGrade: { zh: '水准监测精度等级', en: 'Leveling precision grade' },
  maxBenchmarkSpacingM: { zh: '基准点最大间距', en: 'Max benchmark spacing', unitZh: 'm', unitEn: 'm' },
  minBenchmarkCount: { zh: '最少基准点数', en: 'Min benchmark count', unitZh: '个', unitEn: 'pts' },
  relativeBendingMax: { zh: '隧道纵向相对弯曲限值', en: 'Max longitudinal bending' },
  stabilityCriterionFormula: { zh: '基准点稳定性判定式', en: 'Benchmark stability criterion' },
  totalStationAngleSigmaMaxArcsec: { zh: '全站仪测角标称精度', en: 'Total station angle sigma', unitZh: '″', unitEn: '″' },
  totalStationDistSigmaMax: { zh: '全站仪测距标称精度', en: 'Total station distance sigma' },
  tunnelConvergenceControlMm: { zh: '隧道净空收敛控制值', en: 'Tunnel convergence control', unitZh: 'mm', unitEn: 'mm' },
  undergroundHorizontalDispControlMm: { zh: '地下结构水平位移控制值', en: 'Underground lateral disp. limit', unitZh: 'mm', unitEn: 'mm' },
  undergroundSettlementControlMm: { zh: '地下结构竖向沉降控制值', en: 'Underground settlement limit', unitZh: 'mm', unitEn: 'mm' },

  // === GB 50497-2019 建筑基坑工程监测技术标准 & JGJ 8-2016 建筑变形测量规范 ===
  excavationMinFrequencyPerDay: { zh: '开挖期最低监测频率', en: 'Excavation min frequency', unitZh: '次/日', unitEn: '/day' },
  grade1InclinometerPctH: { zh: '一级深层水平位移报警值', en: 'Grade I inclinometer alert', unitZh: '%H', unitEn: '%H' },
  grade2InclinometerPctH: { zh: '二级深层水平位移报警值', en: 'Grade II inclinometer alert', unitZh: '%H', unitEn: '%H' },
  grade1SurfaceSettlementMm: { zh: '一级周边地表沉降报警值', en: 'Grade I ground settlement alert', unitZh: 'mm', unitEn: 'mm' },
  grade1WallTopDispMm: { zh: '一级围护墙顶位移报警值', en: 'Grade I wall-top disp. alert', unitZh: 'mm', unitEn: 'mm' },
  grade1WallTopRateMmPerDay: { zh: '一级墙顶位移速率报警值', en: 'Grade I wall-top rate alert', unitZh: 'mm/d', unitEn: 'mm/d' },
  groundwaterCumulativeMm: { zh: '地下水位累计变化报警值', en: 'Groundwater cumulative alert', unitZh: 'mm', unitEn: 'mm' },
  groundwaterRateMmPerDay: { zh: '地下水位日变化速率报警值', en: 'Groundwater rate alert', unitZh: 'mm/d', unitEn: 'mm/d' },
  mandatoryExcavationDepthM: { zh: '强制实施监测基坑深度', en: 'Mandatory monitoring pit depth', unitZh: 'm', unitEn: 'm' },
  minPointsPerSide: { zh: '基坑每边最少测点数', en: 'Min monitoring points per side', unitZh: '个', unitEn: 'pts' },
  rigidPipelineAlertMm: { zh: '刚性管线沉降/位移报警值', en: 'Rigid pipeline alert limit', unitZh: 'mm', unitEn: 'mm' },
  strutAxialForceAlertRatioPct: { zh: '支撑轴力报警比例（设计值）', en: 'Strut axial force alert ratio', unitZh: '%', unitEn: '%' },
  wallTopPointMaxSpacingM: { zh: '墙顶水平/竖向测点最大间距', en: 'Max wall-top point spacing', unitZh: 'm', unitEn: 'm' },
  observationWindowDays: { zh: '稳定判定连续观测周期', en: 'Stability observation window', unitZh: 'd', unitEn: 'days' },
  stableRateMaxMmPerDay: { zh: '沉降稳定速率上限', en: 'Settlement stable rate (max)', unitZh: 'mm/d', unitEn: 'mm/d' },
  stableRateMinMmPerDay: { zh: '沉降稳定速率下限', en: 'Settlement stable rate (min)', unitZh: 'mm/d', unitEn: 'mm/d' },
  typicalLimitTilt: { zh: '建筑物倾斜控制限值', en: 'Building tilt control limit' },
  typicalWarningTilt: { zh: '建筑物倾斜预警值', en: 'Building tilt warning limit' },

  // === JGJ 120-2012 / GB 50330 / GB 50021 / GB 55003 / JGJ 94 / JGJ 311 岩土与基坑 ===
  grade1Gamma0: { zh: '一级结构重要性系数 γ₀', en: 'Grade I importance factor γ₀' },
  grade2Gamma0: { zh: '二级结构重要性系数 γ₀', en: 'Grade II importance factor γ₀' },
  grade3Gamma0: { zh: '三级结构重要性系数 γ₀', en: 'Grade III importance factor γ₀' },
  embedmentKeGrade1: { zh: '一级嵌固稳定安全系数 Ke', en: 'Grade I embedment Ke' },
  overallSlideKsGrade1: { zh: '一级整体滑移安全系数 Ks', en: 'Grade I overall sliding Ks' },
  overallSlideKsGrade2: { zh: '二级整体滑移安全系数 Ks', en: 'Grade II overall sliding Ks' },
  heaveKbGrade1: { zh: '一级坑底抗隆起系数 Kb', en: 'Grade I heave safety Kb' },
  heaveKbGrade2: { zh: '二级坑底抗隆起系数 Kb', en: 'Grade II heave safety Kb' },
  burstSafetyMin: { zh: '抗承压水突涌安全系数', en: 'Hydraulic heave safety min' },
  seepageGrade1: { zh: '一级渗透稳定安全系数', en: 'Grade I seepage safety' },
  cutoffCurtainEmbedM: { zh: '截水帷幕插入不透水层深度', en: 'Cutoff curtain embedment', unitZh: 'm', unitEn: 'm' },
  grade1SlopeFsMin: { zh: '一级边坡稳定安全系数 Fs', en: 'Grade I slope safety Fs' },
  grade2SlopeFsMin: { zh: '二级边坡稳定安全系数 Fs', en: 'Grade II slope safety Fs' },
  grade3SlopeFsMin: { zh: '三级边坡稳定安全系数 Fs', en: 'Grade III slope safety Fs' },
  seismicGrade1Fs: { zh: '一级边坡地震工况安全系数', en: 'Grade I seismic slope Fs' },
  seismicGrade2Fs: { zh: '二级边坡地震工况安全系数', en: 'Grade II seismic slope Fs' },
  postConstructionMonitorYr: { zh: '工后长期监测年限', en: 'Post-construction monitor period' },
  minDesignWorkingLifeYr: { zh: '支护结构设计工作年限', en: 'Min design working life' },
  boreholeDepthMaxFactor: { zh: '勘探孔最大深度倍数', en: 'Max borehole depth factor' },
  boreholeDepthMinFactor: { zh: '勘探孔最小深度倍数', en: 'Min borehole depth factor' },
  boreholeSpacingM: { zh: '勘探点间距范围', en: 'Borehole spacing range', unitZh: 'm', unitEn: 'm' },
  minLabTestGroupsPerLayer: { zh: '每层室内试验最少组数', en: 'Min lab test groups/layer', unitZh: '组', unitEn: 'groups' },
  outsideRangeFactor: { zh: '坑外勘探影响范围倍数', en: 'Outside investigation range' },
  sampleQualityGrade: { zh: '土样质量等级要求', en: 'Soil sample quality grade' },
  settlementStableRateMmPerDay: { zh: '桩基沉降稳定速率标准', en: 'Pile settlement stable rate', unitZh: 'mm/d', unitEn: 'mm/d' },
  consecutiveWarnDays: { zh: '连续预警升级天数', en: 'Consecutive alert days' },
  alarmRatioPct: { zh: '报警触发比例', en: 'Alarm trigger ratio', unitZh: '%', unitEn: '%' },
  edgeNoSurchargeZoneM: { zh: '基坑边缘禁堆载范围', en: 'Pit-edge no-surcharge zone', unitZh: 'm', unitEn: 'm' },
  intensifiedFreqPerDay: { zh: '加密观测频率', en: 'Intensified monitoring freq.' },
  typicalGroundSurchargeMaxKpa: { zh: '坑边地面超载控制值', en: 'Max ground surcharge', unitZh: 'kPa', unitEn: 'kPa' },

  // === 地方规程（DB33/T 1139, DB33/T 1096, DG/TJ 08-2001, DB11/T 489） ===
  alarmPct: { zh: '报警触发比例', en: 'Alarm ratio', unitZh: '%', unitEn: '%' },
  warningPct: { zh: '预警触发比例', en: 'Warning ratio', unitZh: '%', unitEn: '%' },
  benchmarkMinDistanceM: { zh: '基准点距影响区最小距离', en: 'Min benchmark distance', unitZh: 'm', unitEn: 'm' },
  crossingAutoFreq: { zh: '穿越工况自动化加密频率', en: 'Crossing auto-monitoring freq.' },
  crossingCoreSpacingM: { zh: '穿越核心区断面间距', en: 'Crossing core section spacing', unitZh: 'm', unitEn: 'm' },
  tunnelDispControlMm: { zh: '隧道累计位移控制值', en: 'Tunnel disp. control limit', unitZh: 'mm', unitEn: 'mm' },
  tunnelRateControlMmPerDay: { zh: '隧道变形速率控制值', en: 'Tunnel rate control limit', unitZh: 'mm/d', unitEn: 'mm/d' },
  tunnelSectionSpacingM: { zh: '隧道监测断面间距', en: 'Tunnel section spacing', unitZh: 'm', unitEn: 'm' },
  deepPitThresholdM: { zh: '深基坑判定深度', en: 'Deep pit threshold depth', unitZh: 'm', unitEn: 'm' },
  excavationFreqMin: { zh: '开挖期最低监测频率', en: 'Min excavation frequency' },
  grade1HeaveSafetyFactorMin: { zh: '一级抗隆起安全系数', en: 'Grade I heave safety min' },
  grade2HeaveSafetyFactorMin: { zh: '二级抗隆起安全系数', en: 'Grade II heave safety min' },
  pipingSafetyFactorMin: { zh: '抗突涌/管涌安全系数', en: 'Piping/burst safety min' },
  wallDeflectionMaxMm: { zh: '围护墙最大侧移控制值', en: 'Max wall deflection', unitZh: 'mm', unitEn: 'mm' },
  wallDeflectionRatio: { zh: '围护墙最大侧移比', en: 'Wall deflection ratio' },
  groundSettlementMaxRatio: { zh: '周边地表最大沉降比', en: 'Max ground settlement ratio' },
  outsideWaterDrawdownMaxMm: { zh: '坑外地下水位累计降深', en: 'Max outside water drawdown', unitZh: 'mm', unitEn: 'mm' },
  outsideWaterRateMaxMmPerDay: { zh: '坑外水位日变化速率', en: 'Max outside water rate', unitZh: 'mm/d', unitEn: 'mm/d' },
  unbracedExposureMaxHr: { zh: '软土无支撑暴露限时', en: 'Max unbraced exposure time', unitZh: 'h', unitEn: 'h' },
  wallLateralMaxRatio: { zh: '地下连续墙最大侧移比', en: 'Max diaphragm wall ratio' },
  anchorForceLossWarnPct: { zh: '锚杆预应力损失预警值', en: 'Anchor force loss warning', unitZh: '%', unitEn: '%' },
  nearMetroStrictMaxMm: { zh: '临近地铁从严位移限值', en: 'Near-metro strict limit', unitZh: 'mm', unitEn: 'mm' },
  pileTopLateralMaxMm: { zh: '桩顶水平位移限值', en: 'Max pile-top lateral disp.', unitZh: 'mm', unitEn: 'mm' },
  pileTopLateralMaxRatio: { zh: '桩顶水平位移比', en: 'Pile-top lateral ratio' },
  pileTopRateWarnMmPerDay: { zh: '桩顶位移速率预警值', en: 'Pile-top rate warning', unitZh: 'mm/d', unitEn: 'mm/d' },

  // === GB/T 24356-2023 测绘成果质量检查与验收 ===
  defectDeductionA: { zh: 'A 类（严重）错漏扣分', en: 'Class A defect deduction', unitZh: '分', unitEn: 'pts' },
  defectDeductionB: { zh: 'B 类（重）错漏扣分', en: 'Class B defect deduction', unitZh: '分', unitEn: 'pts' },
  defectDeductionC: { zh: 'C 类（轻）错漏扣分', en: 'Class C defect deduction', unitZh: '分', unitEn: 'pts' },
  defectDeductionD: { zh: 'D 类（轻微）错漏扣分', en: 'Class D defect deduction', unitZh: '分', unitEn: 'pts' },
  excellentMinScore: { zh: '优良/优级最低分值', en: 'Excellent min score', unitZh: '分', unitEn: 'pts' },
  goodMinScore: { zh: '良级最低分值', en: 'Good min score', unitZh: '分', unitEn: 'pts' },
  passMinScore: { zh: '合格最低分值', en: 'Pass min score', unitZh: '分', unitEn: 'pts' },
  processInspectionPct: { zh: '过程检查比例', en: 'Process inspection ratio', unitZh: '%', unitEn: '%' },
  finalInspectionPct: { zh: '最终检查比例', en: 'Final inspection ratio', unitZh: '%', unitEn: '%' }
}

export function formatToleranceLabel(key: string, zh: boolean): string {
  const spec = STANDARD_TOLERANCE_SPECS[key]
  if (spec) return zh ? spec.zh : spec.en
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\bCpiii\b/gi, 'CPIII')
    .replace(/\bCpii\b/gi, 'CPII')
    .replace(/\bCpi\b/gi, 'CPI')
    .replace(/\bMm\b/g, '(mm)')
    .replace(/\bPct\b/g, '(%)')
    .replace(/\bM\b/g, '(m)')
}

/**
 * Format a tolerance value cleanly with its unit when the raw value does not
 * already include a unit suffix (e.g. `0.5` + `adjacentHeightSigmaMaxMm` -> `0.5 mm`,
 * while `≤ 30 mm` stays `≤ 30 mm`).
 */
export function formatToleranceValue(key: string, rawValue: unknown, zh: boolean): string {
  const text = String(rawValue ?? '').trim()
  if (!text) return '—'
  const spec = STANDARD_TOLERANCE_SPECS[key]
  const unit = zh ? spec?.unitZh : spec?.unitEn
  if (!unit) return text
  // Skip appending when raw value already includes a unit or prose suffix
  if (/(?:mm|km|kpa|ppm|%|″|°|次|分|组|个|日|年|m\/d|\/d|h|m\b)/i.test(text)) {
    return text
  }
  const tight = unit === '%' || unit === '″' || unit === '%H'
  return tight ? `${text}${unit}` : `${text} ${unit}`
}
