/**
 * Universal Engineering Surveying Multi-Tier & Multi-Scenario Catalog.
 *
 * Organizes engineering surveying office work (工程测量内业) along two axes:
 * - Tier (层级):
 *   1. control-datum         (第一层级：控制测量与基准建网)
 *   2. construction-special  (第二层级：施工放样、断面与专项精调)
 *   3. deformation-monitoring (第三层级：变形监测与安全监控量测)
 * - Scenario (十二大通用工程测量场景): covering GB 50026, CJJ/T 8, GB/T 12897/12898,
 *   GB/T 50308, TB 10601, JTG/T 3360-01, GB 50497, JGJ 8, CJJ/T 202.
 */

import type { HeightGradePresetId, PlaneGradePresetId } from './survey-grade-standards.js'

export type EngineeringSurveyTierId =
  | 'control-datum'
  | 'construction-special'
  | 'deformation-monitoring'

export type EngineeringScenarioId =
  // Tier 1: Control Network & Geodetic Datum
  | 'general-plane-control'
  | 'general-leveling-trig'
  | 'gnss-datum-transform'
  | 'metro-urban-rail-control'
  | 'hsr-railway-cp'
  | 'highway-bridge-tunnel-control'
  // Tier 2: Construction Survey, Cross-Section & Special Geometry QC
  | 'tunnel-section-convergence'
  | 'track-alignment-geometry'
  | 'municipal-building-layout'
  // Tier 3: Deformation & Safety Monitoring
  | 'foundation-pit-slope'
  | 'metro-protection-operational'
  | 'subgrade-bridge-building-settlement'

export type EngineeringScenarioSpec = Readonly<{
  id: EngineeringScenarioId
  tier: EngineeringSurveyTierId
  tierLabelZh: string
  tierLabelEn: string
  nameZh: string
  nameEn: string
  standardCode: string
  defaultTaskType: 'control-network' | 'leveling-network' | 'traverse-network' | 'resection' | 'deformation' | 'gnss'
  defaultMonitoringType: string
  defaultUnit: 'm' | 'mm'
  defaultPlaneGrade?: PlaneGradePresetId
  defaultHeightGrade?: HeightGradePresetId
  defaultReportTitleZh: string
  /** True only for HSR/railway CPIII scenarios that require TB 10601 7-digit coding & railway bureau 4-table exports. */
  enableHsrCpiiiTables: boolean
  /** Domain skills that conflict with this scenario unless explicitly invoked via /slash. */
  disallowedSkillIds: readonly string[]
  /** Concise scenario-targeted domain guidance injected into the unified AgentLoop harness. */
  promptPackZh: string
}>

export const ENGINEERING_SCENARIO_CATALOG: Readonly<Record<EngineeringScenarioId, EngineeringScenarioSpec>> = {
  'general-plane-control': {
    id: 'general-plane-control',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: '通用工程平面 / 导线 / 三角控制网',
    nameEn: 'General Plane / Traverse / Triangulation Network',
    standardCode: 'GB 50026-2020 / CJJ/T 8',
    defaultTaskType: 'traverse-network',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'order-1-traverse',
    defaultHeightGrade: 'leveling-grade-4',
    defaultReportTitleZh: '工程平面控制网测量与严密平差技术报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：通用工程平面/导线/边角控制网（GB 50026-2020 / CJJ/T 8）。',
      '- 关注核心指标：测角中误差、测距固定与比例误差 (a+b·D)、附合/闭合导线方位角闭合差 (±c√n) 与全长相对闭合差 (1/K)、平差后最弱点点位中误差 Mp 与最弱边相对中误差。',
      '- 请按通用工程测量标准术语回复，切勿套用高铁 CPIII 7位编号或铁路局四表要求，除非用户明确说明本项目为高铁轨道控制网。'
    ].join('\n')
  },
  'general-leveling-trig': {
    id: 'general-leveling-trig',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: '国家与工程水准 / 跨河三角高程控制网',
    nameEn: 'Geometric Leveling & Trigonometric Height Network',
    standardCode: 'GB/T 12897 / GB/T 12898 / GB 50026',
    defaultTaskType: 'leveling-network',
    defaultMonitoringType: 'settlement',
    defaultUnit: 'm',
    defaultHeightGrade: 'leveling-grade-3',
    defaultReportTitleZh: '工程高程（水准 / 三角高程）控制网严密平差技术报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：国家与工程水准 / 跨河与桥梁三角高程控制网（GB/T 12897 / GB/T 12898 / GB 50026）。',
      '- 关注核心指标：测站前后视距差与累积视距差、往返测较差、附合/闭合水准路线闭合差 (±c√L mm 或 ±c√n mm)、每公里偶然中误差 MΔ 与全中误差 Mw、电磁波三角高程对向观测球气差改正与中间设站传递。',
      '- 严格区分按测段长度 km 定权与按测站数 n 定权的单位权中误差量纲（mm/√km 或 mm/√n），不套用高铁 CPIII 矩形环规范（除非用户选定 CPIII 水准等级）。'
    ].join('\n')
  },
  'gnss-datum-transform': {
    id: 'gnss-datum-transform',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: 'GNSS 卫星定位控制网与坐标转换',
    nameEn: 'GNSS Control Network & Datum Transformation',
    standardCode: 'GB 50026-2020 / CJJ/T 73',
    defaultTaskType: 'gnss',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'grade-3-plane',
    defaultHeightGrade: 'leveling-grade-3',
    defaultReportTitleZh: 'GNSS 控制网平差与坐标基准转换技术报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：GNSS 卫星定位控制网与工程坐标基准转换（GB 50026 / CJJ/T 73）。',
      '- 关注核心指标：异步环/同步环三维闭合差与全长相对闭合差、三维无约束平差基线残差、二维/三维约束平差起算点兼容性、布尔莎七参数/平面四参数转换残差、高斯投影长度变形 (≤25 mm/km) 及高程异常拟合精度。'
    ].join('\n')
  },
  'metro-urban-rail-control': {
    id: 'metro-urban-rail-control',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: '城市轨道交通（地铁）精密控制与联系测量',
    nameEn: 'Urban Rail / Metro Precision Control & Shaft Transfer',
    standardCode: 'GB/T 50308-2017',
    defaultTaskType: 'control-network',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'metro-precision',
    defaultHeightGrade: 'metro-precision-leveling',
    defaultReportTitleZh: '城市轨道交通精密控制网平差与联系测量技术报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：城市轨道交通（地铁）建设期精密控制测量与联系测量（GB/T 50308-2017）。',
      '- 关注核心指标：卫星定位网与精密导线网最弱点点位中误差 (≤15 mm)、精密导线测角与相对闭合差 (≤1/40000)、二等精密水准 (±8√L mm)、竖井联系三角形/投点与陀螺经纬仪定向误差及地下区间贯通误差分配。'
    ].join('\n')
  },
  'hsr-railway-cp': {
    id: 'hsr-railway-cp',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: '高铁与铁路精测网（CP0 / CPI / CPII / CPIII）',
    nameEn: 'HSR / Railway Precision Control (CP0-CPIII)',
    standardCode: 'TB 10601-2022 / TB 10101',
    defaultTaskType: 'control-network',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'cpiii-1sec',
    defaultHeightGrade: 'hsr-cpiii-precision-leveling',
    defaultReportTitleZh: '高速铁路精密控制网（CPIII）测量与严密平差技术报告',
    enableHsrCpiiiTables: true,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：高速铁路与铁路精密工程测量控制网（TB 10601-2022 / TB 10101）。',
      '- 关注核心指标：CP0/CPI/CPII/CPIII 三网合一分层约束、多站自由设站边角网第三边余弦较差 (≤2.0 mm)、相邻点相对点位中误差 M_ΔP (≤1.0 mm)、自由网/约束网分类残差 (3″/2mm 与 4″/4mm)、CPIII 矩形精密水准环 (±6√K / ±8√K)、相邻标段 ≥6 对公共点搭接、换带双坐标及复测同精度内插更新。'
    ].join('\n')
  },
  'highway-bridge-tunnel-control': {
    id: 'highway-bridge-tunnel-control',
    tier: 'control-datum',
    tierLabelZh: '控制测量与基准建网',
    tierLabelEn: 'Control Network & Datum',
    nameZh: '公路、特大桥与长大隧道独立控制网',
    nameEn: 'Highway, Major Bridge & Long Tunnel Control Network',
    standardCode: 'JTG/T 3360-01 / GB 50026',
    defaultTaskType: 'traverse-network',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'highway-tunnel-traverse',
    defaultHeightGrade: 'trig-height-grade-2',
    defaultReportTitleZh: '公路桥隧独立控制网严密平差与贯通精度分析报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring'],
    promptPackZh: [
      '当前场景：公路、特大桥与长大隧道独立控制测量（JTG/T 3360-01 / GB 50026）。',
      '- 关注核心指标：洞外首级平面/高程控制网与洞内长大导线联测、横向与竖向贯通中误差预计与限差分配、特大桥跨河水准/三角高程传递、独立抵偿高程面投影长度变形控制。'
    ].join('\n')
  },
  'tunnel-section-convergence': {
    id: 'tunnel-section-convergence',
    tier: 'construction-special',
    tierLabelZh: '施工放样、断面与专项精调',
    tierLabelEn: 'Construction & Special Survey',
    nameZh: '隧道断面超欠挖、收敛与阵列式形态测量',
    nameEn: 'Tunnel Profile Over/Under-Break, Convergence & SAA',
    standardCode: 'GB 50026 / JTG / 工管办函〔2014〕75号',
    defaultTaskType: 'deformation',
    defaultMonitoringType: 'convergence',
    defaultUnit: 'mm',
    defaultReportTitleZh: '隧道断面收敛与围岩变形量测分析报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['rail-any-station-control-network'],
    promptPackZh: [
      '当前场景：隧道与地下工程断面超欠挖、收敛与阵列式位移形态量测（GB 50026 / JTG / 工管办函〔2014〕75号）。',
      '- 关注核心指标：拱顶沉降、拱腰净空收敛弦长、每日变形速率与加速度趋势、三级预警管理等级（U0/3、2U0/3、0.8U0）及全断面径向净空侵入/超欠挖量统计。'
    ].join('\n')
  },
  'track-alignment-geometry': {
    id: 'track-alignment-geometry',
    tier: 'construction-special',
    tierLabelZh: '施工放样、断面与专项精调',
    tierLabelEn: 'Construction & Special Survey',
    nameZh: '轨道与线路几何平顺性 / 精调核算',
    nameEn: 'Track Alignment & Smoothness Fine-Adjustment QC',
    standardCode: 'TB 10601 / GB/T 50308',
    defaultTaskType: 'deformation',
    defaultMonitoringType: 'alignment',
    defaultUnit: 'mm',
    defaultReportTitleZh: '轨道静态几何状态与精调平顺性核算报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring'],
    promptPackZh: [
      '当前场景：轨道铺设精调与线路平竖曲线几何平顺性核算（TB 10601 / GB/T 50308）。',
      '- 关注核心指标：轨距偏差、水平/超高偏差、3m 扭曲、10m/30m/300m 中点弦测高低与轨向矢度，以及线路中线/缓和曲线/竖曲线放样坐标校核。'
    ].join('\n')
  },
  'municipal-building-layout': {
    id: 'municipal-building-layout',
    tier: 'construction-special',
    tierLabelZh: '施工放样、断面与专项精调',
    tierLabelEn: 'Construction & Special Survey',
    nameZh: '市政管廊、建筑轴线放样与竣工测量检核',
    nameEn: 'Municipal, Building Axis Layout & As-Built QC',
    standardCode: 'GB 50026-2020 / CJJ/T 8',
    defaultTaskType: 'control-network',
    defaultMonitoringType: 'displacement',
    defaultUnit: 'm',
    defaultPlaneGrade: 'order-2-traverse',
    defaultHeightGrade: 'municipal-ordinary-leveling',
    defaultReportTitleZh: '施工放样校核与竣工测量技术报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring', 'rail-any-station-control-network'],
    promptPackZh: [
      '当前场景：市政管廊、建筑主体轴线投测放样与竣工测量内业校核（GB 50026 / CJJ/T 8）。',
      '- 关注核心指标：建筑方格网与主轴线放样点位中误差、竖向轴线投测与层间垂直度偏差、纵横断面土石方工程量核算、管线与构筑物竣工实测坐标及高程复核。'
    ].join('\n')
  },
  'foundation-pit-slope': {
    id: 'foundation-pit-slope',
    tier: 'deformation-monitoring',
    tierLabelZh: '变形监测与安全监控量测',
    tierLabelEn: 'Deformation & Safety Monitoring',
    nameZh: '建筑深基坑、边坡与支护工程变形监测',
    nameEn: 'Deep Excavation & Slope Support Monitoring',
    standardCode: 'GB 50497-2019 / JGJ 8-2016',
    defaultTaskType: 'deformation',
    defaultMonitoringType: 'settlement',
    defaultUnit: 'mm',
    defaultReportTitleZh: '基坑 / 边坡支护工程变形监测报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'operational-monitoring', 'rail-any-station-control-network'],
    promptPackZh: [
      '当前场景：建筑深基坑、边坡与支护工程安全变形监测（GB 50497-2019 / JGJ 8-2016）。',
      '- 关注核心指标：围护墙顶水平位移与竖向位移、深层水平位移（测斜）、支撑轴力、地下水位变化、周边建构筑物沉降/倾斜与地下管线变形的本次变化量、累计变化量、变化速率及设计预警/控制值对比。'
    ].join('\n')
  },
  'metro-protection-operational': {
    id: 'metro-protection-operational',
    tier: 'deformation-monitoring',
    tierLabelZh: '变形监测与安全监控量测',
    tierLabelEn: 'Deformation & Safety Monitoring',
    nameZh: '轨道交通保护区（地保）与运营期长期监测',
    nameEn: 'Metro Protection & Operational Structure Monitoring',
    standardCode: 'CJJ/T 202 / GB 50911',
    defaultTaskType: 'deformation',
    defaultMonitoringType: 'settlement',
    defaultUnit: 'mm',
    defaultReportTitleZh: '轨道交通控制保护区 / 运营期结构变形监测报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['rail-any-station-control-network'],
    promptPackZh: [
      '当前场景：轨道交通控制保护区第三方监测（地保）与运营期结构长期变形监测（CJJ/T 202 / GB 50911）。',
      '- 关注核心指标：外部基坑/盾构/顶管施工穿越既有区间期间的自动化全站仪、静力水准道床沉降、隧道净空收敛、本次与累计极值分列统计、预警/报警/控制值三级判别与巡视加密观测建议。'
    ].join('\n')
  },
  'subgrade-bridge-building-settlement': {
    id: 'subgrade-bridge-building-settlement',
    tier: 'deformation-monitoring',
    tierLabelZh: '变形监测与安全监控量测',
    tierLabelEn: 'Deformation & Safety Monitoring',
    nameZh: '路基、桥涵与建构筑物沉降观测及预测评估',
    nameEn: 'Subgrade, Bridge & Building Settlement Prediction',
    standardCode: 'JGJ 8-2016 / GB 50026 / TB 10601',
    defaultTaskType: 'deformation',
    defaultMonitoringType: 'settlement',
    defaultUnit: 'mm',
    defaultReportTitleZh: '工程沉降变形观测回归分析与稳定评估报告',
    enableHsrCpiiiTables: false,
    disallowedSkillIds: ['di-bao-monitoring', 'rail-any-station-control-network'],
    promptPackZh: [
      '当前场景：路基、桥涵、工业厂房与高层建筑沉降变形观测与工后预测评估（JGJ 8 / GB 50026 / TB 10601）。',
      '- 关注核心指标：荷载-时间指数法、双曲线法、指数法、星野法沉降回归拟合相关系数 R、近期沉降速率 (mm/d 或 mm/月)、相邻墩台/基础差异沉降与工后剩余沉降是否满足对应行业稳定标准。'
    ].join('\n')
  }
}

export function isEngineeringScenarioId(value: string | undefined | null): value is EngineeringScenarioId {
  return Boolean(value && Object.prototype.hasOwnProperty.call(ENGINEERING_SCENARIO_CATALOG, value))
}

export function isHsrCpiiiPlaneGrade(preset: string | undefined | null): boolean {
  return Boolean(
    preset &&
      ['hsr-cp0-gps', 'hsr-cpi-gps', 'hsr-cpii-traverse', 'hsr-cpii-tunnel-grade2', 'cpiii-1sec', 'cpiii-05sec'].includes(
        preset
      )
  )
}

export function isHsrCpiiiHeightGrade(preset: string | undefined | null): boolean {
  return preset === 'hsr-cpiii-precision-leveling'
}

export function shouldEnableHsrCpiiiDeliverables(options: {
  scenarioId?: string | null
  planeGradePreset?: string | null
  heightGradePreset?: string | null
}): boolean {
  if (options.scenarioId && isEngineeringScenarioId(options.scenarioId)) {
    const spec = ENGINEERING_SCENARIO_CATALOG[options.scenarioId]
    if (spec.enableHsrCpiiiTables) return true
    // If user explicitly switched a non-HSR scenario to a CPIII grade preset inside the workbench, honor the active grade
    if (options.planeGradePreset === 'cpiii-1sec' || options.planeGradePreset === 'cpiii-05sec' || isHsrCpiiiHeightGrade(options.heightGradePreset)) {
      return true
    }
    return false
  }
  return isHsrCpiiiPlaneGrade(options.planeGradePreset) || isHsrCpiiiHeightGrade(options.heightGradePreset)
}

export function resolveEngineeringScenario(input: {
  name?: string
  taskType?: string
  monitoringType?: string
  taskContext?: {
    scenarioId?: string
    surveyTier?: string
    measurementGrade?: string
    standard?: string
  } | null
  hasDatasets?: boolean
  hasControlPackage?: boolean
  hasPlaneNetwork?: boolean
  hasHeightNetwork?: boolean
  planeGradePreset?: string | null
  heightGradePreset?: string | null
}): EngineeringScenarioSpec {
  const explicit = input.taskContext?.scenarioId
  if (isEngineeringScenarioId(explicit)) {
    return ENGINEERING_SCENARIO_CATALOG[explicit]
  }

  const name = (input.name ?? '').toLowerCase()
  const standard = (input.taskContext?.standard ?? '').toLowerCase()
  const taskType = input.taskType ?? ''
  const monType = (input.monitoringType ?? '').toLowerCase()

  // 1. Control-network package or control-network task types
  if (
    input.hasControlPackage ||
    ['control-network', 'leveling-network', 'traverse-network', 'resection', 'gnss'].includes(taskType)
  ) {
    if (taskType === 'gnss' || /gnss|gps|坐标转换|七参数|北斗/i.test(name)) {
      return ENGINEERING_SCENARIO_CATALOG['gnss-datum-transform']
    }
    if (
      isHsrCpiiiPlaneGrade(input.planeGradePreset) ||
      isHsrCpiiiHeightGrade(input.heightGradePreset) ||
      /tb\s*10601|cp\s*iii|cp3|cpi|cpii|高铁|无砟/i.test(`${name} ${standard}`)
    ) {
      return ENGINEERING_SCENARIO_CATALOG['hsr-railway-cp']
    }
    if (
      input.planeGradePreset === 'metro-precision' ||
      input.heightGradePreset === 'metro-precision-leveling' ||
      /50308|地铁|轨道交通|联系测量|竖井/i.test(`${name} ${standard}`)
    ) {
      return ENGINEERING_SCENARIO_CATALOG['metro-urban-rail-control']
    }
    if (
      input.planeGradePreset === 'highway-tunnel-traverse' ||
      /jtg|公路|高速|特大桥|长大隧道|贯通/i.test(`${name} ${standard}`)
    ) {
      return ENGINEERING_SCENARIO_CATALOG['highway-bridge-tunnel-control']
    }
    if (
      taskType === 'leveling-network' ||
      (input.hasHeightNetwork && !input.hasPlaneNetwork) ||
      /水准|高程|三角高程/i.test(name)
    ) {
      return ENGINEERING_SCENARIO_CATALOG['general-leveling-trig']
    }
    if (/方格网|竣工|放样|轴线|垂直度/i.test(name) && !/导线|三角网|控制网/i.test(name)) {
      return ENGINEERING_SCENARIO_CATALOG['municipal-building-layout']
    }
    return ENGINEERING_SCENARIO_CATALOG['general-plane-control']
  }

  // 2. Construction special survey scenarios
  if (/隧道.*断面|超欠挖|saa|dsms|收敛/i.test(name) || monType === 'convergence') {
    return ENGINEERING_SCENARIO_CATALOG['tunnel-section-convergence']
  }
  if (/精调|平顺性|弦测|轨检|轨排|中线/i.test(name) || monType === 'alignment') {
    return ENGINEERING_SCENARIO_CATALOG['track-alignment-geometry']
  }
  if (/放样|轴线|竣工|土石方|管廊/i.test(name)) {
    return ENGINEERING_SCENARIO_CATALOG['municipal-building-layout']
  }

  // 3. Deformation & safety monitoring scenarios
  if (/基坑|边坡|支护|测斜|轴力|50497/i.test(`${name} ${standard}`)) {
    return ENGINEERING_SCENARIO_CATALOG['foundation-pit-slope']
  }
  if (/地保|保护区|运营期|地铁|轨行区|穿越|cjj|50911/i.test(`${name} ${standard}`)) {
    return ENGINEERING_SCENARIO_CATALOG['metro-protection-operational']
  }
  if (/沉降|铺轨|回归|预测|路基|桥涵|墩台|建筑主体|jgj\s*8/i.test(`${name} ${standard}`)) {
    return ENGINEERING_SCENARIO_CATALOG['subgrade-bridge-building-settlement']
  }

  // Fallback for unspecified deformation monitoring
  if (input.hasDatasets || taskType === 'deformation') {
    return ENGINEERING_SCENARIO_CATALOG['subgrade-bridge-building-settlement']
  }
  return ENGINEERING_SCENARIO_CATALOG['general-plane-control']
}
