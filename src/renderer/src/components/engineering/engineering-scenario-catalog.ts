import type { HeightGradePresetId, PlaneGradePresetId } from './control-network-workbench-parts'

export type EngineeringSurveyTierId =
  | 'control-datum'
  | 'construction-special'
  | 'deformation-monitoring'

export type EngineeringScenarioId =
  | 'general-plane-control'
  | 'general-leveling-trig'
  | 'gnss-datum-transform'
  | 'metro-urban-rail-control'
  | 'hsr-railway-cp'
  | 'highway-bridge-tunnel-control'
  | 'tunnel-section-convergence'
  | 'track-alignment-geometry'
  | 'municipal-building-layout'
  | 'foundation-pit-slope'
  | 'metro-protection-operational'
  | 'subgrade-bridge-building-settlement'

export type EngineeringTierMeta = Readonly<{
  id: EngineeringSurveyTierId
  shortZh: string
  shortEn: string
  titleZh: string
  titleEn: string
  descZh: string
  descEn: string
}>

export const ENGINEERING_SURVEY_TIERS: ReadonlyArray<EngineeringTierMeta> = [
  {
    id: 'control-datum',
    shortZh: '控制测量与基准网',
    shortEn: 'Control & Datum',
    titleZh: '第一层级：控制测量与基准建网',
    titleEn: 'Tier 1: Control Network & Geodetic Datum',
    descZh: '平面导线/边角网、水准/三角高程网、GNSS 与坐标转换、地铁/公路桥隧及高铁精测网平差',
    descEn: 'Traverse, triangulation, leveling, GNSS, datum transform, metro, highway/bridge/tunnel & HSR control networks'
  },
  {
    id: 'construction-special',
    shortZh: '施工断面与专项',
    shortEn: 'Construction & Special',
    titleZh: '第二层级：施工放样、断面与专项精调',
    titleEn: 'Tier 2: Construction Layout, Cross-Section & Geometry QC',
    descZh: '隧道断面超欠挖与 SAA 收敛量测、轨道/线路平顺性精调、市政建筑轴线放样与竣工测量',
    descEn: 'Tunnel profiles/convergence/SAA, track geometry fine-adjustment, municipal/building layout & as-built QC'
  },
  {
    id: 'deformation-monitoring',
    shortZh: '变形与安全监测',
    shortEn: 'Deformation Monitoring',
    titleZh: '第三层级：变形监测与安全监控量测',
    titleEn: 'Tier 3: Deformation & Safety Monitoring',
    descZh: '建筑深基坑与边坡支护、地铁地保与运营期监测、路基/桥涵/建构筑物沉降预测与稳定评估',
    descEn: 'Deep excavation & slope monitoring, metro protection & operational monitoring, settlement prediction'
  }
]

export type EngineeringScenarioCardAction = Readonly<{
  id: string
  titleZh: string
  titleEn: string
  descZh: string
  descEn: string
  promptZh: string
  promptEn: string
}>

export type EngineeringScenarioDefinition = Readonly<{
  id: EngineeringScenarioId
  tier: EngineeringSurveyTierId
  nameZh: string
  nameEn: string
  shortBadgeZh: string
  shortBadgeEn: string
  subtitleZh: string
  subtitleEn: string
  standardCode: string
  taskType: 'control-network' | 'leveling-network' | 'traverse-network' | 'resection' | 'deformation' | 'gnss'
  monitoringType: string
  unit: 'm' | 'mm'
  warningThreshold?: number
  alarmThreshold?: number
  defaultPlaneGrade?: PlaneGradePresetId
  defaultHeightGrade?: HeightGradePresetId
  enableHsrCpiiiTables: boolean
  quickCards: ReadonlyArray<EngineeringScenarioCardAction>
}>

export const ENGINEERING_SCENARIOS: ReadonlyArray<EngineeringScenarioDefinition> = [
  // ==================== TIER 1: CONTROL & DATUM ====================
  {
    id: 'general-plane-control',
    tier: 'control-datum',
    nameZh: '通用平面 / 导线 / 边角控制网',
    nameEn: 'General Plane / Traverse Control Network',
    shortBadgeZh: 'GB 50026 · 平面/导线',
    shortBadgeEn: 'GB 50026 · Plane',
    subtitleZh: '二/三/四等平面网及一/二/三级附合闭合导线平差、角度与全长相对闭合差检核及 CAD 网图归档',
    subtitleEn: 'Grade 2-4 plane & Order 1-3 traverse adjustment, closure checks, error ellipses & CAD DXF archive',
    standardCode: 'GB 50026-2020 / CJJ/T 8',
    taskType: 'traverse-network',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'order-1-traverse',
    defaultHeightGrade: 'leveling-grade-4',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'plane-qc',
        titleZh: '复核导线闭合差与测站限差',
        titleEn: 'Review Traverse Closures & Station QC',
        descZh: '按 GB 50026 核查测角中误差、方位角闭合差及全长相对闭合差 1/K',
        descEn: 'Inspect angular closure, relative closure 1/K, and station round checks per GB 50026',
        promptZh: '请结合当前工程的平面控制网观测与平差结果，按 GB 50026-2020 逐项复核测站多测回限差、导线方位角闭合差、全长相对闭合差、最弱点中误差及最弱边相对精度，指出异常项并给出处置建议。',
        promptEn: 'Review the current plane/traverse network station checks, angular and relative closures, weakest point error, and weakest edge precision against GB 50026-2020.'
      },
      {
        id: 'plane-report',
        titleZh: '编制工程平面控制网平差报告',
        titleEn: 'Draft Plane Control Adjustment Report',
        descZh: '基于当前确定性平差成果起草通用工程控制网技术总结报告初稿',
        descEn: 'Draft a general engineering control-network adjustment report from deterministic results',
        promptZh: '请直接引用当前工程已有的确定性平面平差成果与检核统计，编制一份结构规范的《工程平面控制网测量与严密平差技术报告》初稿（标注 AI 辅助审阅草稿，待测量工程师复核签认）。',
        promptEn: 'Using the current deterministic plane adjustment metrics and archive summary, draft a structured Engineering Control Network Adjustment Technical Report.'
      },
      {
        id: 'plane-script',
        titleZh: '自定义格式转换或外业脚本辅助',
        titleEn: 'Format Conversion / Custom Script Helper',
        descZh: '按你的外业手簿或定制报表需求，编写数据清洗/坐标批量转换脚本',
        descEn: 'Write custom data conversion or coordinate batch processing scripts for your field format',
        promptZh: '请根据当前工程工作区的原始文件格式，帮我分析数据结构并给出可复用的格式转换或批量核查脚本方案（如需先确认字段定义，请向我提问）。',
        promptEn: 'Inspect the raw files in this project workspace and help build a reusable format converter or QA script (ask clarifying questions if needed).'
      }
    ]
  },
  {
    id: 'general-leveling-trig',
    tier: 'control-datum',
    nameZh: '国家与工程水准 / 跨河三角高程网',
    nameEn: 'Leveling & Trigonometric Height Network',
    shortBadgeZh: 'GB 12897/12898 · 高程',
    shortBadgeEn: 'GB 12897 · Leveling',
    subtitleZh: '一/二/三/四等几何水准（.in1/.dat/.m5/.gsi）与跨河桥梁电磁波三角高程严密平差与闭合差检核',
    subtitleEn: 'Grade 1-4 geometric leveling (.in1/.dat/.m5/.gsi) & bridge/river trig height transfer adjustment',
    standardCode: 'GB/T 12897 / GB/T 12898 / GB 50026',
    taskType: 'leveling-network',
    monitoringType: 'settlement',
    unit: 'm',
    defaultHeightGrade: 'leveling-grade-3',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'lev-closure',
        titleZh: '水准路线闭合差与每公里中误差复核',
        titleEn: 'Review Leveling Closures & Per-km Error',
        descZh: '核查视距差、往返较差、环闭合差 ±c√L 及每公里偶然/全中误差',
        descEn: 'Check sight imbalance, loop closures ±c√L, and accidental/full per-km std errors',
        promptZh: '请结合当前高程控制网数据，逐项复核电子水准测站前后视距差、往返测较差、水准环闭合差（±c√L mm）及每公里全中误差，判断各测段是否存在系统偏差或粗差。',
        promptEn: 'Review the leveling sight imbalances, loop closures, and per-km standard errors for the current elevation network.'
      },
      {
        id: 'lev-report',
        titleZh: '编制高程控制网平差技术报告',
        titleEn: 'Draft Elevation Control Network Report',
        descZh: '引用高程起算水准点、闭合差与严密平差高程精度起草报告初稿',
        descEn: 'Draft a structured elevation/leveling adjustment technical report',
        promptZh: '请基于当前工程确定性高程平差结果与闭合差统计，编制《工程高程控制网水准测量与严密平差技术报告》初稿（标注 AI 辅助审阅草稿，待工程师签认）。',
        promptEn: 'Draft an Elevation Control Network Adjustment Technical Report from the current deterministic leveling results.'
      }
    ]
  },
  {
    id: 'gnss-datum-transform',
    tier: 'control-datum',
    nameZh: 'GNSS 卫星控制网与坐标基准转换',
    nameEn: 'GNSS Control Network & Datum Transform',
    shortBadgeZh: 'GB 50026 · GNSS/七参',
    shortBadgeEn: 'GNSS · 7-Param',
    subtitleZh: 'GNSS 基线向量网三维/二维约束平差、七参数/四参数坐标转换、高斯投影改化与高程拟合',
    subtitleEn: 'GNSS baseline vector adjustment, Bursa 7-param / 4-param coordinate transforms & Gauss reduction',
    standardCode: 'GB 50026-2020 / CJJ/T 73',
    taskType: 'gnss',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'grade-3-plane',
    defaultHeightGrade: 'leveling-grade-3',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'gnss-check',
        titleZh: 'GNSS 闭合环与投影长度变形核查',
        titleEn: 'GNSS Loops & Projection Distortion Check',
        descZh: '核查基线异步环闭合差、起算点兼容性及高斯投影长度变形 ≤25mm/km',
        descEn: 'Review GNSS loop closures, known-point compatibility, and projection length distortion',
        promptZh: '请结合当前 GNSS / 坐标转换工程资料，复核控制网基线精度、已知点兼容性、中央子午线与抵偿高程面设置及投影长度变形（≤25 mm/km）是否满足工程要求。',
        promptEn: 'Review GNSS baseline accuracy, datum compatibility, central meridian / compensation height surface, and projection distortion for this project.'
      },
      {
        id: 'gnss-transform',
        titleZh: '七参数 / 四参数转换精度与残差分析',
        titleEn: '7-Param / 4-Param Transform Residual Review',
        descZh: '核查公共重合点转换残差、尺度因子及高程异常拟合方案',
        descEn: 'Audit common-point transformation residuals, scale factor, and geoid height fitting',
        promptZh: '请分析当前工程公共控制点的坐标转换模型选择（布尔莎七参数 / 平面四参数）、重合点转换残差分布与外部检核精度，并给出推荐转换参数方案。',
        promptEn: 'Analyze the coordinate transformation model (Bursa 7-param / 4-param), common-point residuals, and external check accuracy.'
      }
    ]
  },
  {
    id: 'metro-urban-rail-control',
    tier: 'control-datum',
    nameZh: '城市轨道交通（地铁）精密控制与联系测量',
    nameEn: 'Metro Precision Control & Shaft Transfer',
    shortBadgeZh: 'GB 50308 · 地铁控制',
    shortBadgeEn: 'GB 50308 · Metro',
    subtitleZh: '地铁地面 GPS / 精密导线网、二等精密水准、竖井联系测量定向传递与地下贯通误差分析',
    subtitleEn: 'Metro precision traverse, grade-2 leveling, vertical shaft orientation transfer & breakthrough QC',
    standardCode: 'GB/T 50308-2017',
    taskType: 'control-network',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'metro-precision',
    defaultHeightGrade: 'metro-precision-leveling',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'metro-qc',
        titleZh: '地铁精密导线与水准规范复核',
        titleEn: 'Metro Precision Traverse & Leveling QC',
        descZh: '按 GB/T 50308 核查最弱点 ≤15mm、相对闭合差 1/40000 与二等水准',
        descEn: 'Check weakest point <=15mm, 1:40000 closure, and grade-2 leveling per GB/T 50308',
        promptZh: '请依据 GB/T 50308-2017 复核当前城市轨道交通控制网的平面导线与精密水准平差成果，重点评估地上地下联系传递误差对区间贯通精度的影响。',
        promptEn: 'Review this urban rail control network against GB/T 50308-2017, including shaft transfer and underground breakthrough error impact.'
      },
      {
        id: 'metro-report',
        titleZh: '编制地铁控制网与联系测量报告',
        titleEn: 'Draft Metro Control & Transfer Report',
        descZh: '起草城市轨道交通精密控制网平差与贯通精度技术报告初稿',
        descEn: 'Draft an urban rail control adjustment & breakthrough accuracy report',
        promptZh: '请结合当前工程确定性平差指标，编制《城市轨道交通精密控制网测量与严密平差技术报告》初稿（标注 AI 辅助审阅草稿，待工程师复核签认）。',
        promptEn: 'Draft an Urban Rail Precision Control Network Adjustment Technical Report from current results.'
      }
    ]
  },
  {
    id: 'hsr-railway-cp',
    tier: 'control-datum',
    nameZh: '高铁与铁路精测网（CP0 / CPI / CPII / CPIII）',
    nameEn: 'HSR / Railway Precision Control (CP0-CPIII)',
    shortBadgeZh: 'TB 10601 · 三网合一',
    shortBadgeEn: 'TB 10601 · CPIII',
    subtitleZh: 'CP0/CPI/CPII/CPIII 多站自由设站边角网、第三边较差、TSDI 相对精度、区段搭接换带与铁路局四表',
    subtitleEn: 'CP0-CPIII multi-station resection, third-side cosine check, TSDI relative precision & 4 railway tables',
    standardCode: 'TB 10601-2022 / TB 10101',
    taskType: 'control-network',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'cpiii-1sec',
    defaultHeightGrade: 'hsr-cpiii-precision-leveling',
    enableHsrCpiiiTables: true,
    quickCards: [
      {
        id: 'hsr-third-side',
        titleZh: 'CPIII 第三边较差与多测回粗差诊断',
        titleEn: 'CPIII Third-Side & Station QC Diagnosis',
        descZh: '诊断相邻测站隐含第三边超限（≤2.0mm）与测回 2C/指标差异常',
        descEn: 'Diagnose >2.0mm third-side cosine discrepancies and multi-round 2C/index issues',
        promptZh: '请结合当前高铁精测网的外业多测回检核与平差前 CPIII 第三边余弦较差（≤2.0 mm），定位疑似棱镜安装或测站定向异常点，并给出可执行的平差剔除/复测方案。',
        promptEn: 'Diagnose CPIII multi-round checks and >2.0mm third-side discrepancies, pinpointing suspect targets or stations.'
      },
      {
        id: 'hsr-tsdi-report',
        titleZh: '编制高铁精测网平差 / 独立评估报告',
        titleEn: 'Draft HSR CPIII Technical / Assessment Report',
        descZh: '直接引用已生成确定性平差成果与 TB 10601 核查表起草报告',
        descEn: 'Draft a TB 10601 CPIII adjustment or independent assessment report directly from results',
        promptZh: '请直接引用当前工程已有的确定性平差结果、TSDI 相邻点相对点位精度 M_ΔP（≤1.0mm）及 TB 10601 核查指标，快速编制《轨道控制网测量与严密平差技术报告》初稿（标注 AI 辅助审阅草稿，待工程师签认）。',
        promptEn: 'Using the current deterministic adjustment results and TB 10601 metrics, draft a Track Control Network Technical Report.'
      }
    ]
  },
  {
    id: 'highway-bridge-tunnel-control',
    tier: 'control-datum',
    nameZh: '公路、特大桥与长大隧道独立控制网',
    nameEn: 'Highway, Major Bridge & Long Tunnel Control',
    shortBadgeZh: 'JTG · 桥隧贯通',
    shortBadgeEn: 'JTG · Bridge/Tunnel',
    subtitleZh: '洞外首级网与洞内长大导线联测、横向/竖向贯通误差预计、特大桥跨河三角高程传递与独立抵偿投影',
    subtitleEn: 'Portal-to-tunnel traverse, lateral/vertical breakthrough error budget, bridge river-crossing trig height',
    standardCode: 'JTG/T 3360-01 / GB 50026',
    taskType: 'traverse-network',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'highway-tunnel-traverse',
    defaultHeightGrade: 'trig-height-grade-2',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'tunnel-breakthrough',
        titleZh: '隧道贯通误差预计与洞内导线核查',
        titleEn: 'Tunnel Breakthrough Error Budget & QC',
        descZh: '评估洞外控制网与洞内长大导线对横向/竖向贯通中误差的贡献',
        descEn: 'Estimate lateral/vertical breakthrough error contributions from portal and underground traverses',
        promptZh: '请基于当前公路/桥隧控制网观测与平差精度，按 JTG/T 3360-01 与 GB 50026 评估横向与竖向贯通中误差是否满足规范限差，并给出加测陀螺定向边或加密控制建议。',
        promptEn: 'Evaluate lateral and vertical tunnel breakthrough accuracy per JTG/T 3360-01 and GB 50026 from current adjustment precision.'
      },
      {
        id: 'bridge-trig',
        titleZh: '特大桥跨河水准 / 三角高程传递复核',
        titleEn: 'Major Bridge River-Crossing Height Review',
        descZh: '核查对向观测球气差改正与中间设站电磁波三角高程传递精度',
        descEn: 'Review reciprocal atmospheric/curvature corrections and midpoint bridge height transfer',
        promptZh: '请复核当前桥梁/隧道高程控制网的对向三角高程与水准联测成果，评估跨河高程传递精度及起算水准点稳定性。',
        promptEn: 'Review reciprocal trig elevation transfer accuracy and benchmark stability for this bridge/tunnel network.'
      }
    ]
  },

  // ==================== TIER 2: CONSTRUCTION & SPECIAL ====================
  {
    id: 'tunnel-section-convergence',
    tier: 'construction-special',
    nameZh: '隧道断面超欠挖、收敛与 SAA 形态测量',
    nameEn: 'Tunnel Profile, Convergence & SAA Monitoring',
    shortBadgeZh: '断面超欠挖 · SAA/DSMS',
    shortBadgeEn: 'Tunnel · SAA/DSMS',
    subtitleZh: '山岭公路/地铁/铁路隧道拱顶沉降、净空收敛弦长三级预警、阵列式位移计全断面形态重构与超欠挖评估',
    subtitleEn: 'Crown settlement, 3-tier convergence alerts, SAA full-ring deformation reconstruction & profile QC',
    standardCode: 'GB 50026 / JTG / 工管办函〔2014〕75号',
    taskType: 'deformation',
    monitoringType: 'convergence',
    unit: 'mm',
    warningThreshold: 20,
    alarmThreshold: 40,
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'saa-convergence',
        titleZh: '隧道收敛速率与三级预警研判',
        titleEn: 'Tunnel Convergence Rate & 3-Tier Alert Review',
        descZh: '核查拱顶沉降、拱腰收敛、日速率及围岩稳定管理等级',
        descEn: 'Analyze crown settlement, waist convergence, daily rates, and rock stability tiers',
        promptZh: '请结合当前隧道断面收敛与拱顶沉降监测数据，按设计极限变形 U₀ 划分三级预警等级，评估近期变形速率收敛趋势并给出初支/二衬施作建议。',
        promptEn: 'Analyze tunnel crown settlement and convergence rates against ultimate deformation limits and advise support actions.'
      },
      {
        id: 'overbreak-review',
        titleZh: '隧道断面超欠挖与净空侵入核算',
        titleEn: 'Tunnel Over/Under-Break & Clearance Audit',
        descZh: '统计开挖/初支断面径向侵入量与超欠挖方量并整理整改清单',
        descEn: 'Summarize radial encroachment and over/under-break quantities across tunnel sections',
        promptZh: '请结合当前工程的隧道断面实测数据，分析径向净空侵入点位、超欠挖分布规律，并起草断面测量复核记录。',
        promptEn: 'Inspect tunnel cross-section measurements for radial encroachment and over/under-break patterns.'
      }
    ]
  },
  {
    id: 'track-alignment-geometry',
    tier: 'construction-special',
    nameZh: '轨道与线路几何平顺性 / 精调核算',
    nameEn: 'Track & Alignment Smoothness QC',
    shortBadgeZh: '轨距/矢度 · 精调核算',
    shortBadgeEn: 'Track · Versine QC',
    subtitleZh: '地铁与高铁轨道静态轨距、水平/超高、3m 扭曲、10m/30m/300m 弦测矢度及平竖曲线放样坐标校核',
    subtitleEn: 'Gauge, cross-level, 3m twist, 10m/30m/300m chord versine & horizontal/vertical alignment layout QC',
    standardCode: 'TB 10601 / GB/T 50308',
    taskType: 'deformation',
    monitoringType: 'alignment',
    unit: 'mm',
    warningThreshold: 2,
    alarmThreshold: 4,
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'track-versine',
        titleZh: '轨道长短弦矢度与平顺性超限分析',
        titleEn: 'Track Chord Versine & Smoothness Analysis',
        descZh: '逐里程核查轨距、超高、3m 扭曲及 10m/30m/300m 弦测矢度超限段',
        descEn: 'Audit gauge, cant, 3m twist, and 10m/30m/300m chord versine exceedances by mileage',
        promptZh: '请结合当前轨道精调实测几何数据，核查轨距、水平、3m 扭曲及 10m/30m/300m 弦测矢度超限里程段，给出扣件平面与高程调整量优化建议。',
        promptEn: 'Audit track geometry deviations and chord versines by mileage, and propose fastener adjustment guidance.'
      }
    ]
  },
  {
    id: 'municipal-building-layout',
    tier: 'construction-special',
    nameZh: '市政管廊、建筑轴线放样与竣工测量',
    nameEn: 'Municipal, Building Layout & As-Built QC',
    shortBadgeZh: 'GB 50026 / CJJ 8 · 施工竣工',
    shortBadgeEn: 'GB 50026 · Layout/As-Built',
    subtitleZh: '建筑方格网与主轴线放样检核、高层竖向投测垂直度校核、纵横断面土石方核算与竣工测量质检',
    subtitleEn: 'Building grid/axis layout check, high-rise verticality, earthwork cross-sections & as-built QC',
    standardCode: 'GB 50026-2020 / CJJ/T 8',
    taskType: 'control-network',
    monitoringType: 'displacement',
    unit: 'm',
    defaultPlaneGrade: 'order-2-traverse',
    defaultHeightGrade: 'municipal-ordinary-leveling',
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'layout-verify',
        titleZh: '施工放样坐标校核与垂直度检查',
        titleEn: 'Layout Coordinate & Verticality Verification',
        descZh: '比对设计轴线/放样点与实测坐标偏差，按 GB 50026 判定放样合格率',
        descEn: 'Compare design axis/stakeout coordinates against measured coordinates per GB 50026',
        promptZh: '请结合当前工程的施工放样或竣工实测数据，逐项比对设计坐标/高程与实测值较差，按 GB 50026 / CJJ/T 8 输出放样检核汇总表及超限点整改建议。',
        promptEn: 'Compare measured stakeout or as-built coordinates against design values per GB 50026 / CJJ/T 8.'
      }
    ]
  },

  // ==================== TIER 3: DEFORMATION & SAFETY MONITORING ====================
  {
    id: 'foundation-pit-slope',
    tier: 'deformation-monitoring',
    nameZh: '建筑深基坑、边坡与支护工程变形监测',
    nameEn: 'Deep Excavation & Slope Support Monitoring',
    shortBadgeZh: 'GB 50497 · 基坑/边坡',
    shortBadgeEn: 'GB 50497 · Pit/Slope',
    subtitleZh: '围护墙顶位移、深层测斜、支撑轴力、地下水位及周边建筑管线沉降倾斜预警与监测日报/周报',
    subtitleEn: 'Retaining wall displacement, inclinometer, strut force, groundwater & adjacent building settlement',
    standardCode: 'GB 50497-2019 / JGJ 8-2016',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 15,
    alarmThreshold: 25,
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'pit-report',
        titleZh: '编制深基坑 / 边坡监测日报或周报',
        titleEn: 'Draft Excavation / Slope Monitoring Report',
        descZh: '依据 GB 50497 统计坡顶位移、沉降速率与预警控制值并起草本期报告',
        descEn: 'Summarize pit/slope displacement extremes, rates, and alerts per GB 50497',
        promptZh: '请读取当前工程的基坑/边坡监测数据与统计极值，按 GB 50497-2019 编制本期变形监测日报/周报初稿（含本次/累计最大变化、变化速率、预警状态及现场巡视建议，标注待工程师签认）。',
        promptEn: 'Draft an excavation/slope monitoring report per GB 50497-2019 using current project monitoring metrics.'
      },
      {
        id: 'pit-alarm',
        titleZh: '基坑超限预警原因研判与加密观测建议',
        titleEn: 'Pit Alert Diagnosis & Re-Observation Plan',
        descZh: '定位累计量或速率超限测点，关联开挖/降水工况分析趋势与加密频次',
        descEn: 'Diagnose alert points against excavation/dewatering stages and recommend frequency',
        promptZh: '请核查当前基坑/边坡监测项目中触发预警或报警的测点，结合变化速率与累计变形趋势分析风险原因，并按 GB 50497 提出加密观测与支护巡查建议。',
        promptEn: 'Inspect warning/alarm points in this excavation/slope project and advise intensified monitoring per GB 50497.'
      }
    ]
  },
  {
    id: 'metro-protection-operational',
    tier: 'deformation-monitoring',
    nameZh: '轨道交通保护区（地保）与运营期监测',
    nameEn: 'Metro Protection & Operational Monitoring',
    shortBadgeZh: 'CJJ/T 202 · 地保/运营',
    shortBadgeEn: 'CJJ/T 202 · Metro Mon',
    subtitleZh: '外部施工穿越既有区间自动化全站仪、静力水准高频快报（15min/2h/4h）、运营期长期沉降收敛监测',
    subtitleEn: 'Crossing automated TPS/static-leveling fast reports (15m/2h/4h) & long-term operational monitoring',
    standardCode: 'CJJ/T 202 / GB 50911',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 10,
    alarmThreshold: 20,
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'dibao-daily',
        titleZh: '编制地保监测日报 / 穿越高频快报',
        titleEn: 'Draft Metro Protection / Crossing Express Report',
        descZh: '按地保或运营期规范输出本次/累计极值统计、工况分析与预警专报',
        descEn: 'Draft metro protection daily/weekly or crossing express reports with extremes & alerts',
        promptZh: '请结合当前轨道交通保护区/运营期监测项目的确定性统计极值与阈值状态，编制本期变形监测日报或穿越期高频自动化监测快报初稿（标注待工程师签认）。',
        promptEn: 'Draft a metro protection or crossing express monitoring report from current project data.'
      },
      {
        id: 'dibao-alarm',
        titleZh: '预警报警核查与消警条件评估',
        titleEn: 'Alarm Verification & Clearance Assessment',
        descZh: '按数据报警与综合报警双线核查超限测点、速率收敛与消警条件',
        descEn: 'Verify alarm points, rate stabilization, and clearance conditions',
        promptZh: '请核查当前监测台账中的预警/报警点位，梳理变化速率收敛情况、复测加密观测方案与消警条件核查说明。',
        promptEn: 'Inspect warning/alarm points, rate stabilization, and clearance conditions for this monitoring project.'
      }
    ]
  },
  {
    id: 'subgrade-bridge-building-settlement',
    tier: 'deformation-monitoring',
    nameZh: '路基、桥涵与建构筑物沉降观测及预测',
    nameEn: 'Subgrade, Bridge & Building Settlement Prediction',
    shortBadgeZh: 'JGJ 8 / TB 10601 · 沉降预测',
    shortBadgeEn: 'JGJ 8 · Settlement',
    subtitleZh: '建筑主体/桥梁墩台/公路与铁路路基沉降四模型回归预测（双曲线/指数/荷载时间/星野法）与稳定评估',
    subtitleEn: '4-model settlement regression (hyperbolic, exponential, load-time, Hoshino) & stability evaluation',
    standardCode: 'JGJ 8-2016 / GB 50026 / TB 10601',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 10,
    alarmThreshold: 15,
    enableHsrCpiiiTables: false,
    quickCards: [
      {
        id: 'settlement-fit',
        titleZh: '沉降四模型回归与工后稳定评估',
        titleEn: '4-Model Settlement Regression & Stability Review',
        descZh: '评估相关系数 R、近期沉降速率 (mm/d)、差异沉降与工后剩余沉降',
        descEn: 'Evaluate correlation R, recent daily rate, differential & residual post-construction settlement',
        promptZh: '请结合当前工程的沉降观测序列，对比双曲线法、指数法、荷载-时间指数法与星野法回归拟合结果，评估相关系数、近期沉降速率与相邻差异沉降是否满足工程稳定标准。',
        promptEn: 'Evaluate 4-model settlement regression, correlation R, recent rate, and differential settlement stability.'
      },
      {
        id: 'settlement-report',
        titleZh: '编制沉降观测分析与评估报告',
        titleEn: 'Draft Settlement Analysis & Assessment Report',
        descZh: '基于当前沉降观测台账与回归预测成果起草评估报告初稿',
        descEn: 'Draft a settlement observation & prediction assessment report',
        promptZh: '请基于当前项目的沉降观测台账与回归预测成果，起草《工程沉降变形观测回归分析与稳定评估报告》初稿（标注 AI 辅助审阅草稿，待专业工程师复核签认）。',
        promptEn: 'Draft a Settlement Deformation Regression & Stability Assessment Report from current records.'
      }
    ]
  }
]

const SCENARIO_BY_ID = new Map<EngineeringScenarioId, EngineeringScenarioDefinition>(
  ENGINEERING_SCENARIOS.map((item) => [item.id, item])
)

export function getEngineeringScenario(id: string | undefined | null): EngineeringScenarioDefinition | undefined {
  if (!id) return undefined
  return SCENARIO_BY_ID.get(id as EngineeringScenarioId)
}

export function isHsrCpiiiGradePreset(preset: string | undefined | null): boolean {
  return Boolean(
    preset &&
      ['hsr-cp0-gps', 'hsr-cpi-gps', 'hsr-cpii-traverse', 'hsr-cpii-tunnel-grade2', 'cpiii-1sec', 'cpiii-05sec', 'hsr-cpiii-precision-leveling'].includes(
        preset
      )
  )
}

export function resolveClientEngineeringScenario(input: {
  name?: string
  taskType?: string
  monitoringType?: string
  taskContext?: {
    scenarioId?: string
    surveyTier?: string
    standard?: string
  } | null
  hasControlPackage?: boolean
  hasDatasets?: boolean
  planeGradePreset?: string | null
  heightGradePreset?: string | null
  hasPlaneObservations?: boolean
  hasHeightObservations?: boolean
  controlDomain?: 'plane' | 'height' | 'dual'
}): EngineeringScenarioDefinition {
  const explicit = getEngineeringScenario(input.taskContext?.scenarioId)
  if (explicit) return explicit

  const name = (input.name ?? '').toLowerCase()
  const standard = (input.taskContext?.standard ?? '').toLowerCase()
  const taskType = input.taskType ?? ''
  const monType = (input.monitoringType ?? '').toLowerCase()
  const isLevelingOnlyControl =
    input.controlDomain === 'height' ||
    (input.hasHeightObservations === true && input.hasPlaneObservations === false)

  if (
    input.hasControlPackage ||
    input.controlDomain !== undefined ||
    ['control-network', 'leveling-network', 'traverse-network', 'resection', 'gnss'].includes(taskType)
  ) {
    if (taskType === 'gnss' || /gnss|gps|坐标转换|七参数|北斗/i.test(name)) {
      return SCENARIO_BY_ID.get('gnss-datum-transform')!
    }
    if (
      (!isLevelingOnlyControl && isHsrCpiiiGradePreset(input.planeGradePreset)) ||
      isHsrCpiiiGradePreset(input.heightGradePreset) ||
      /tb\s*10601|cp\s*iii|cp3|cpi|cpii|高铁|无砟/i.test(`${name} ${standard}`)
    ) {
      return SCENARIO_BY_ID.get('hsr-railway-cp')!
    }
    if (
      (!isLevelingOnlyControl && input.planeGradePreset === 'metro-precision') ||
      input.heightGradePreset === 'metro-precision-leveling' ||
      /50308|地铁|轨道交通|联系测量|竖井/i.test(`${name} ${standard}`)
    ) {
      return SCENARIO_BY_ID.get('metro-urban-rail-control')!
    }
    if (
      (!isLevelingOnlyControl && input.planeGradePreset === 'highway-tunnel-traverse') ||
      /jtg|公路|高速|特大桥|长大隧道|贯通/i.test(`${name} ${standard}`)
    ) {
      return SCENARIO_BY_ID.get('highway-bridge-tunnel-control')!
    }
    if (isLevelingOnlyControl || taskType === 'leveling-network' || /水准|高程|三角高程/i.test(name)) {
      return SCENARIO_BY_ID.get('general-leveling-trig')!
    }
    if (/方格网|竣工|放样|轴线|垂直度/i.test(name) && !/导线|三角网|控制网/i.test(name)) {
      return SCENARIO_BY_ID.get('municipal-building-layout')!
    }
    return SCENARIO_BY_ID.get('general-plane-control')!
  }

  if (/隧道.*断面|超欠挖|saa|dsms|收敛/i.test(name) || monType === 'convergence') {
    return SCENARIO_BY_ID.get('tunnel-section-convergence')!
  }
  if (/精调|平顺性|弦测|轨检|轨排|中线/i.test(name) || monType === 'alignment') {
    return SCENARIO_BY_ID.get('track-alignment-geometry')!
  }
  if (/放样|轴线|竣工|土石方|管廊/i.test(name)) {
    return SCENARIO_BY_ID.get('municipal-building-layout')!
  }
  if (/基坑|边坡|支护|测斜|轴力|50497/i.test(`${name} ${standard}`)) {
    return SCENARIO_BY_ID.get('foundation-pit-slope')!
  }
  if (/地保|保护区|运营期|地铁|轨行区|穿越|cjj|50911/i.test(`${name} ${standard}`)) {
    return SCENARIO_BY_ID.get('metro-protection-operational')!
  }
  if (input.hasDatasets || taskType === 'deformation' || /沉降|铺轨|回归|预测|路基|桥涵|墩台|建筑主体|jgj\s*8/i.test(`${name} ${standard}`)) {
    return SCENARIO_BY_ID.get('subgrade-bridge-building-settlement')!
  }
  return SCENARIO_BY_ID.get('general-plane-control')!
}
