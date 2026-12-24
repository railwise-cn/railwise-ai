export const SURVEY_STANDARDS_CATALOG_VERSION = '2026.2' as const

export type SurveyStandardStatus = 'active' | 'superseded' | 'local-checklist'

export type SurveyStandardCategory =
  | 'hsr-control'
  | 'railway-survey'
  | 'metro-survey'
  | 'metro-monitoring'
  | 'metro-protection'
  | 'general-survey'
  | 'foundation-pit'
  | 'leveling'
  | 'deformation'
  | 'quality-inspection'
  | 'geotechnical'
  | 'local-regulation'

export interface SurveyStandardMetadata {
  code: string
  baseCode: string
  title: string
  status: SurveyStandardStatus
  category: SurveyStandardCategory
  effectiveDate?: string
  replaces?: readonly string[]
  supersededBy?: string
  supersededNote?: string
}

export interface SurveyStandardClause {
  id: string
  code: string
  baseCode: string
  title: string
  section: string
  summary: string
  tolerances?: Readonly<Record<string, string | number>>
  category: SurveyStandardCategory
  mandatory: boolean
  keywords: readonly string[]
  notes?: string
}

export interface SupersededStandardRecord {
  code: string
  baseCode: string
  title: string
  supersededBy: string
  replacementTitle: string
  reason: string
}

export const ACTIVE_SURVEY_STANDARDS: readonly SurveyStandardMetadata[] = [
  {
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    status: 'active',
    category: 'hsr-control',
    effectiveDate: '2023-03-01',
    replaces: ['TB 10601-2009']
  },
  {
    code: 'TB 10101-2018',
    baseCode: 'TB 10101',
    title: '铁路工程测量规范',
    status: 'active',
    category: 'railway-survey',
    effectiveDate: '2018-12-01',
    replaces: ['TB 10101-2009']
  },
  {
    code: 'GB/T 50308-2017',
    baseCode: 'GB/T 50308',
    title: '城市轨道交通工程测量规范',
    status: 'active',
    category: 'metro-survey',
    effectiveDate: '2018-04-01',
    replaces: ['GB 50308-2008']
  },
  {
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    status: 'active',
    category: 'metro-monitoring',
    effectiveDate: '2014-05-01'
  },
  {
    code: 'CJJ/T 202-2013',
    baseCode: 'CJJ/T 202',
    title: '城市轨道交通结构安全保护技术规范',
    status: 'active',
    category: 'metro-protection',
    effectiveDate: '2014-05-01'
  },
  {
    code: 'GB 50026-2020',
    baseCode: 'GB 50026',
    title: '工程测量标准',
    status: 'active',
    category: 'general-survey',
    effectiveDate: '2021-06-01',
    replaces: ['GB 50026-2007']
  },
  {
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    status: 'active',
    category: 'foundation-pit',
    effectiveDate: '2020-02-01',
    replaces: ['GB 50497-2009']
  },
  {
    code: 'GB/T 12897-2006',
    baseCode: 'GB/T 12897',
    title: '国家一、二等水准测量规范',
    status: 'active',
    category: 'leveling',
    effectiveDate: '2006-10-01'
  },
  {
    code: 'GB/T 12898-2009',
    baseCode: 'GB/T 12898',
    title: '国家三、四等水准测量规范',
    status: 'active',
    category: 'leveling',
    effectiveDate: '2009-10-01'
  },
  {
    code: 'JGJ 8-2016',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    status: 'active',
    category: 'deformation',
    effectiveDate: '2016-12-01',
    replaces: ['JGJ 8-2007']
  },
  {
    code: 'GB/T 24356-2023',
    baseCode: 'GB/T 24356',
    title: '测绘成果质量检查与验收',
    status: 'active',
    category: 'quality-inspection',
    effectiveDate: '2023-12-01',
    replaces: ['GB/T 24356-2009']
  },
  {
    code: 'GB 55017-2021',
    baseCode: 'GB 55017',
    title: '工程勘察通用规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2022-04-01'
  },
  {
    code: 'GB 50007-2011',
    baseCode: 'GB 50007',
    title: '建筑地基基础设计规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2012-08-01',
    replaces: ['GB 50007-2002']
  },
  {
    code: 'GB 50021-2001(2009)',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2009-07-01',
    replaces: ['GB 50021-2001']
  },
  {
    code: 'GB 55003-2021',
    baseCode: 'GB 55003',
    title: '建筑与市政地基基础通用规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2022-04-01'
  },
  {
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    status: 'active',
    category: 'foundation-pit',
    effectiveDate: '2012-10-01',
    replaces: ['JGJ 120-99']
  },
  {
    code: 'GB 50330-2013',
    baseCode: 'GB 50330',
    title: '建筑边坡工程技术规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2014-06-01',
    replaces: ['GB 50330-2002']
  },
  {
    code: 'JGJ 94-2008',
    baseCode: 'JGJ 94',
    title: '建筑桩基技术规范',
    status: 'active',
    category: 'geotechnical',
    effectiveDate: '2008-10-01',
    replaces: ['JGJ 94-94']
  },
  {
    code: 'JGJ 311-2013',
    baseCode: 'JGJ 311',
    title: '建筑深基坑工程施工安全技术规范',
    status: 'active',
    category: 'foundation-pit',
    effectiveDate: '2014-04-01'
  },
  {
    code: 'DB33/T 1096-2014',
    baseCode: 'DB33/T 1096',
    title: '浙江省建筑基坑工程技术规程',
    status: 'active',
    category: 'local-regulation',
    effectiveDate: '2014-08-01'
  },
  {
    code: 'DB33/T 1139-2017',
    baseCode: 'DB33/T 1139',
    title: '浙江省城市轨道交通结构安全保护监测技术规程',
    status: 'active',
    category: 'local-regulation',
    effectiveDate: '2017-12-01'
  },
  {
    code: 'DG/TJ 08-2001-2016',
    baseCode: 'DG/TJ 08-2001',
    title: '上海市基坑工程技术标准',
    status: 'active',
    category: 'local-regulation',
    effectiveDate: '2017-01-01'
  },
  {
    code: 'DB11/T 489-2016',
    baseCode: 'DB11/T 489',
    title: '北京市建筑基坑支护技术规程',
    status: 'active',
    category: 'local-regulation',
    effectiveDate: '2016-11-01'
  },
  {
    code: 'LOCAL-RAIL-PROTECTION',
    baseCode: 'LOCAL-RAIL-PROTECTION',
    title: '地方轨道交通保护区监测技术规程（项目适用版核查项）',
    status: 'local-checklist',
    category: 'local-regulation'
  }
]

export const SUPERSEDED_SURVEY_STANDARDS: readonly SupersededStandardRecord[] = [
  {
    code: 'GB 50026-2007',
    baseCode: 'GB 50026',
    title: '工程测量规范',
    supersededBy: 'GB 50026-2020',
    replacementTitle: '工程测量标准',
    reason: '《工程测量规范》（GB 50026-2007）已废止，自 2021-06-01 起由现行国家标准《工程测量标准》（GB 50026-2020）替代，且新版已取消 DJ1/DJ2/DJ6 等旧光学经纬仪等级代号。'
  },
  {
    code: 'TB 10601-2009',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    supersededBy: 'TB 10601-2022',
    replacementTitle: '高速铁路工程测量规范',
    reason: 'TB 10601-2009 已废止，自 2023-03-01 起由现行行业标准 TB 10601-2022 替代。'
  },
  {
    code: 'TB 10101-2009',
    baseCode: 'TB 10101',
    title: '铁路工程测量规范',
    supersededBy: 'TB 10101-2018',
    replacementTitle: '铁路工程测量规范',
    reason: 'TB 10101-2009 已废止，由现行行业标准 TB 10101-2018 替代。'
  },
  {
    code: 'GB 50308-2008',
    baseCode: 'GB 50308',
    title: '城市轨道交通工程测量规范',
    supersededBy: 'GB/T 50308-2017',
    replacementTitle: '城市轨道交通工程测量规范',
    reason: 'GB 50308-2008 已废止，自 2018-04-01 起由现行推荐性国家标准 GB/T 50308-2017 替代。'
  },
  {
    code: 'GB 50497-2009',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术规范',
    supersededBy: 'GB 50497-2019',
    replacementTitle: '建筑基坑工程监测技术标准',
    reason: 'GB 50497-2009 已废止，自 2020-02-01 起由现行国家标准《建筑基坑工程监测技术标准》（GB 50497-2019）替代。'
  },
  {
    code: 'JGJ 8-2007',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    supersededBy: 'JGJ 8-2016',
    replacementTitle: '建筑变形测量规范',
    reason: 'JGJ 8-2007 已废止，由 JGJ 8-2016 替代；新版变形测量等级调整为特等、一等、二等、三等。'
  },
  {
    code: 'GB/T 24356-2009',
    baseCode: 'GB/T 24356',
    title: '测绘成果质量检查与验收',
    supersededBy: 'GB/T 24356-2023',
    replacementTitle: '测绘成果质量检查与验收',
    reason: 'GB/T 24356-2009 已废止，自 2023-12-01 起由现行国家标准 GB/T 24356-2023 替代。'
  },
  {
    code: 'JGJ 120-99',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    supersededBy: 'JGJ 120-2012',
    replacementTitle: '建筑基坑支护技术规程',
    reason: 'JGJ 120-99 已废止，自 2012-10-01 起由现行行业标准《建筑基坑支护技术规程》（JGJ 120-2012）替代。'
  },
  {
    code: 'GB 50330-2002',
    baseCode: 'GB 50330',
    title: '建筑边坡工程技术规范',
    supersededBy: 'GB 50330-2013',
    replacementTitle: '建筑边坡工程技术规范',
    reason: 'GB 50330-2002 已废止，自 2014-06-01 起由现行国家标准《建筑边坡工程技术规范》（GB 50330-2013）替代。'
  },
  {
    code: 'JGJ 94-94',
    baseCode: 'JGJ 94',
    title: '建筑桩基技术规范',
    supersededBy: 'JGJ 94-2008',
    replacementTitle: '建筑桩基技术规范',
    reason: 'JGJ 94-94 已废止，由现行行业标准《建筑桩基技术规范》（JGJ 94-2008）替代。'
  },
  {
    code: 'GB 50007-2002',
    baseCode: 'GB 50007',
    title: '建筑地基基础设计规范',
    supersededBy: 'GB 50007-2011',
    replacementTitle: '建筑地基基础设计规范',
    reason: 'GB 50007-2002 已废止，自 2012-08-01 起由现行国家标准《建筑地基基础设计规范》（GB 50007-2011）及全文强制《建筑与市政地基基础通用规范》（GB 55003-2021）协同执行。'
  },
  {
    code: 'GB 50021-2001',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    supersededBy: 'GB 50021-2001(2009)',
    replacementTitle: '岩土工程勘察规范',
    reason: 'GB 50021-2001 原版已由 2009 年局部修订版《岩土工程勘察规范》（GB 50021-2001(2009)）替代，强制性条文应同步对照 GB 55017-2021。'
  }
]

export const SURVEY_STANDARD_CLAUSES: readonly SurveyStandardClause[] = [
  // =========================================================================
  // TB 10601-2022 — 高速铁路工程测量规范
  // =========================================================================
  {
    id: 'TB10601-2022:3.1.1',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '3.1.1',
    summary: '高速铁路工程测量平面控制网应按“三网合一”原则分级布设：CP0 框架控制网、CPI 基础平面控制网、CPII 线路平面控制网和 CPIII 轨道控制网。CPI 点间距不宜大于 4km（最弱边相对中误差 ≤1/170000）；CPII 点间距宜为 600~1000m（最弱边相对中误差 ≤1/100000）。',
    tolerances: {
      cpiMaxSpacingKm: 4,
      cpiWeakestRelativeEdgeError: '1/170000',
      cpiiSpacingMinM: 600,
      cpiiSpacingMaxM: 1000,
      cpiiWeakestRelativeEdgeError: '1/100000'
    },
    category: 'hsr-control',
    mandatory: true,
    keywords: ['高速铁路', '三网合一', 'CP0', 'CPI', 'CPII', 'CPIII', '精密控制网', '点间距']
  },
  {
    id: 'TB10601-2022:3.6.2',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '3.6.2',
    summary: 'CPIII 轨道控制网应沿线路两侧成对布设，纵向点间距宜为 50~60m（一般不大于 70m）；自由测站设站间距不宜大于 120m；全站仪观测 CPIII 目标最大视线长度无砟轨道建网不应大于 180m，联测 CPI/CPII 或特殊桥梁跨越段不应大于 300m。',
    tolerances: {
      cpiiiPairSpacingMinM: 50,
      cpiiiPairSpacingMaxM: 60,
      freeStationSpacingMaxM: 120,
      cpiiiMaxSightM: 180,
      cpiiiTieMaxSightM: 300
    },
    category: 'hsr-control',
    mandatory: false,
    keywords: ['CPIII', '点间距', '50m', '60m', '视线长度', '180m', '300m', '自由测站']
  },
  {
    id: 'TB10601-2022:3.6.7',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '3.6.7',
    summary: 'CPIII 平面控制网平差后，相邻 CPIII 点的相对点位中误差 M_ΔP 不应大于 1.0mm；采用第三边余弦检核或相邻自由测站联测检查时，相邻点间距离或坐标分量较差不应大于 2.0mm。',
    tolerances: {
      adjacentRelativePointSigmaMaxMm: 1.0,
      thirdSideCosineCheckMaxMm: 2.0
    },
    category: 'hsr-control',
    mandatory: true,
    keywords: ['CPIII', '相对点位中误差', 'M_ΔP', '1.0mm', '第三边余弦', '余弦检核', '2.0mm', '自由测站平差']
  },
  {
    id: 'TB10601-2022:4.4.4',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '4.4.4',
    summary: '高速铁路线路水准基点按国家二等水准测量要求施测，附合水准路线闭合差限差按二等水准要求控制（线路高程控制网联测 ±8√L mm 或国家二等 ±4√L mm 按等级执行）；CPIII 高程控制网水准往返较差、矩形闭合环及附合水准闭合差限差为 ±6√K mm（或按二等附合 ±8√L mm，K/L 为测段/路线长度 km），相邻 CPIII 点高程相对中误差不应大于 0.5mm。',
    tolerances: {
      routeLevelingClosureMmSqrtKm: '±8√L',
      cpiiiLevelingClosureMmSqrtKm: '±6√K',
      adjacentHeightSigmaMaxMm: 0.5,
      perKmAccidentalSigmaMm: 1.0,
      perKmTotalSigmaMm: 2.0
    },
    category: 'hsr-control',
    mandatory: false,
    keywords: ['CPIII高程', '水准闭合差', '±8√L', '±6√K', '相邻高程中误差', '0.5mm', '二等水准']
  },
  {
    id: 'TB10601-2022:8.3.1',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '8.3.1',
    summary: '高速铁路无砟轨道精调及轨道静态几何平顺性应以 CPIII 控制网为基准：轨距允许偏差 ±1mm，水平允许偏差 1mm，10m 弦高低与轨向偏差不应大于 2mm，300m 弦长波高低与轨向偏差不应大于 10mm。',
    tolerances: {
      gaugeDevMm: 1,
      crossLevelDevMm: 1,
      chord10mProfileAlignmentMaxMm: 2,
      chord300mLongWaveMaxMm: 10
    },
    category: 'hsr-control',
    mandatory: false,
    keywords: ['无砟轨道', '平顺性', '10m弦', '30m弦', '300m弦', '轨距', '轨向', '高低', '精调']
  },
  {
    id: 'TB10601-2022:10.1.3',
    code: 'TB 10601-2022',
    baseCode: 'TB 10601',
    title: '高速铁路工程测量规范',
    section: '10.1.3',
    summary: '高速铁路精密控制网应按阶段进行复测与稳定性维护：CPIII 平面复测较差限值一般为 3mm、相邻点相对坐标较差限值为 2mm，高程复测较差限值为 3mm；超限时应查明原因并进行同精度更新平差。',
    tolerances: {
      cpiiiRemeasureCoordDiffMaxMm: 3,
      cpiiiRemeasureAdjacentDiffMaxMm: 2,
      cpiiiRemeasureHeightDiffMaxMm: 3
    },
    category: 'hsr-control',
    mandatory: false,
    keywords: ['复测', '稳定性', '坐标较差', '3mm', '2mm', '更新平差', 'CPIII']
  },

  // =========================================================================
  // TB 10101-2018 — 铁路工程测量规范
  // =========================================================================
  {
    id: 'TB10101-2018:3.1.2',
    code: 'TB 10101-2018',
    baseCode: 'TB 10101',
    title: '铁路工程测量规范',
    section: '3.1.2',
    summary: '铁路工程测量应建立统一的分级平面和高程控制网（CPI/CPII/CPIII 及二、三、四等水准网），满足勘测、施工放样、无砟/有砟轨道精调及运营维护各阶段的精度衔接要求。',
    category: 'railway-survey',
    mandatory: false,
    keywords: ['铁路工程测量', 'CPI', 'CPII', 'CPIII', '精测网', '平面控制', '高程控制']
  },
  {
    id: 'TB10101-2018:7.2.1',
    code: 'TB 10101-2018',
    baseCode: 'TB 10101',
    title: '铁路工程测量规范',
    section: '7.2.1',
    summary: '铁路长大隧道施工应开展洞内外精密控制测量和贯通误差预计，根据隧道开挖长度确定横向与竖向贯通中误差分配，并采取独立复测与联系测量检核。',
    category: 'railway-survey',
    mandatory: false,
    keywords: ['铁路隧道', '贯通误差', '洞内控制网', '联系测量', '复测']
  },

  // =========================================================================
  // GB/T 50308-2017 — 城市轨道交通工程测量规范
  // =========================================================================
  {
    id: 'GBT50308-2017:3.4.2',
    code: 'GB/T 50308-2017',
    baseCode: 'GB/T 50308',
    title: '城市轨道交通工程测量规范',
    section: '3.4.2',
    summary: '城市轨道交通精密导线测量：平均边长宜为 350m，最弱点点位中误差不应大于 15mm，最弱边相对中误差不应大于 1/40000，导线全长相对闭合差不应大于 1/40000，方位角闭合差限差为 ±5″√n（n 为测站数）。',
    tolerances: {
      meanEdgeLengthM: 350,
      weakestPointSigmaMaxMm: 15,
      relativeClosureMax: '1/40000',
      azimuthClosureArcsecSqrtN: '±5″√n'
    },
    category: 'metro-survey',
    mandatory: false,
    keywords: ['城市轨道交通', '精密导线', '最弱点', '15mm', '相对闭合差', '1/40000', '方位角闭合差']
  },
  {
    id: 'GBT50308-2017:4.2.2',
    code: 'GB/T 50308-2017',
    baseCode: 'GB/T 50308',
    title: '城市轨道交通工程测量规范',
    section: '4.2.2',
    summary: '城市轨道交通二等高程控制网（精密水准）附合或环线闭合差限差不应大于 ±8√L mm（L 为水准路线长度 km），每公里水准测量高差偶然中误差 MΔ 不应大于 1.0mm、全中误差 MW 不应大于 2.0mm。',
    tolerances: {
      secondOrderClosureMmSqrtKm: '±8√L',
      perKmAccidentalSigmaMm: 1.0,
      perKmTotalSigmaMm: 2.0
    },
    category: 'metro-survey',
    mandatory: false,
    keywords: ['二等水准', '精密水准', '±8√L', '高程控制网', '闭合差', 'MΔ', 'MW']
  },
  {
    id: 'GBT50308-2017:8.2.1',
    code: 'GB/T 50308-2017',
    baseCode: 'GB/T 50308',
    title: '城市轨道交通工程测量规范',
    section: '8.2.1',
    summary: '竖井联系测量（一井定向、两井定向、铅垂仪投点或陀螺经纬仪定向）传算至地下近井导线起始边的方位角中误差不应大于 8″；高程传递应独立进行 3 次，较差不应大于 3mm。',
    tolerances: {
      shaftOrientationSigmaMaxArcsec: 8,
      heightTransferDiffMaxMm: 3,
      heightTransferIndependentRuns: 3
    },
    category: 'metro-survey',
    mandatory: false,
    keywords: ['竖井联系测量', '联系测量', '定向中误差', '8″', '陀螺经纬仪', '高程传递', '3mm']
  },
  {
    id: 'GBT50308-2017:9.1.2',
    code: 'GB/T 50308-2017',
    baseCode: 'GB/T 50308',
    title: '城市轨道交通工程测量规范',
    section: '9.1.2',
    summary: '城市轨道交通区间隧道贯通误差限值：横向贯通极限误差不应大于 ±50mm（中误差 ±25mm），竖向贯通极限误差不应大于 ±25mm（中误差 ±12.5mm）。',
    tolerances: {
      lateralBreakthroughLimitMm: 50,
      lateralBreakthroughSigmaMm: 25,
      verticalBreakthroughLimitMm: 25,
      verticalBreakthroughSigmaMm: 12.5
    },
    category: 'metro-survey',
    mandatory: false,
    keywords: ['区间贯通', '贯通误差', '横向', '50mm', '竖向', '25mm', '隧道贯通']
  },

  // =========================================================================
  // GB 50911-2013 — 城市轨道交通工程监测技术规范
  // =========================================================================
  {
    id: 'GB50911-2013:3.0.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '3.0.1',
    summary: '城市轨道交通工程的设计、施工及运营阶段，应根据工程特点和环境条件制定监测方案，进行工程监测。',
    category: 'metro-monitoring',
    mandatory: true,
    keywords: ['监测方案', '设计阶段', '施工阶段', '运营阶段', '城市轨道交通']
  },
  {
    id: 'GB50911-2013:3.0.3',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '3.0.3',
    summary: '监测工作应做到：1 采用的监测方法和精度应满足监测要求；2 监测过程中应加强对监测点的保护，避免损坏；3 监测数据应及时处理、分析和反馈。',
    category: 'metro-monitoring',
    mandatory: true,
    keywords: ['监测精度', '监测方法', '测点保护', '数据反馈']
  },
  {
    id: 'GB50911-2013:4.2.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '4.2.1',
    summary: '基准点应埋设在变形影响范围以外稳定区域，数量不应少于 3 个，基准点间距不宜大于 500m；应定期进行稳定性复测，基准点稳定性检验限值一般采用 2√2 m0（m0 为观测中误差）。',
    tolerances: {
      minBenchmarkCount: 3,
      maxBenchmarkSpacingM: 500,
      stabilityCriterionFormula: '2√2 m0'
    },
    category: 'metro-monitoring',
    mandatory: false,
    keywords: ['基准点', '3个', '500m', '稳定性', '2√2 m0', '基准网']
  },
  {
    id: 'GB50911-2013:5.1.2',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '5.1.2',
    summary: '地铁保护区及主体工程监测应包括结构沉降、结构水平位移、隧道净空收敛、地表沉降、管线位移、建筑物沉降与倾斜等项目，并按影响等级确定必测项与选测项。',
    category: 'metro-monitoring',
    mandatory: true,
    keywords: ['必测项', '保护区', '结构沉降', '水平位移', '隧道收敛', '地表沉降', '管线']
  },
  {
    id: 'GB50911-2013:5.4.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '5.4.1',
    summary: '监测频率应根据施工进度、变形速率和变形量综合确定；施工期关键阶段及保护区临近施工期间，监测频率不应低于 1 次/天，出现预警报警时应加密观测。',
    tolerances: {
      keyStageMinFrequencyPerDay: 1
    },
    category: 'metro-monitoring',
    mandatory: true,
    keywords: ['监测频率', '保护区', '1次/天', '加密观测', '关键阶段']
  },
  {
    id: 'GB50911-2013:5.5.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '5.5.1',
    summary: '监测预警值与报警值应实行累计变形量与变化速率双控，并结合设计文件、规范要求与工程经验综合确定；达到预警报警条件时应立即上报建设、运营及相关单位并启动处置流程。',
    category: 'metro-monitoring',
    mandatory: true,
    keywords: ['预警', '报警值', '双控', '控制值', '消警', '保护区']
  },
  {
    id: 'GB50911-2013:7.2.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '7.2.1',
    summary: '竖向位移监测精度等级不应低于二等水准测量，监测点高程中误差不应大于 ±0.5mm；采用静力水准自动化监测系统时，系统分辨力不应大于 0.01mm。',
    tolerances: {
      levelingGrade: '二等水准',
      heightSigmaMaxMm: 0.5,
      hydrostaticLevelResolutionMaxMm: 0.01
    },
    category: 'metro-monitoring',
    mandatory: false,
    keywords: ['竖向位移', '二等水准', '静力水准', '0.01mm', '0.5mm', '精度']
  },
  {
    id: 'GB50911-2013:7.3.1',
    code: 'GB 50911-2013',
    baseCode: 'GB 50911',
    title: '城市轨道交通工程监测技术规范',
    section: '7.3.1',
    summary: '水平位移监测宜采用全站仪极坐标法、视准线法或自动化全站仪监测系统；全站仪测角中误差不应大于 1″，测距中误差不应大于 1mm+1ppm。',
    tolerances: {
      totalStationAngleSigmaMaxArcsec: 1,
      totalStationDistSigmaMax: '1mm+1ppm'
    },
    category: 'metro-monitoring',
    mandatory: false,
    keywords: ['水平位移', '全站仪', '1″', '1mm+1ppm', '极坐标法', '自动化全站仪']
  },

  // =========================================================================
  // CJJ/T 202-2013 — 城市轨道交通结构安全保护技术规范
  // =========================================================================
  {
    id: 'CJJT202-2013:3.1.2',
    code: 'CJJ/T 202-2013',
    baseCode: 'CJJ/T 202',
    title: '城市轨道交通结构安全保护技术规范',
    section: '3.1.2',
    summary: '城市轨道交通控制保护区范围：地下车站与隧道结构外边线外侧 50m 内；地面和高架车站以及线路轨道外边线外侧 30m 内；出入口、通风亭、变电站等建（构）筑物结构外边线外侧 10m 内；过江、河、湖隧道结构外边线外侧 100m 内。',
    tolerances: {
      undergroundControlZoneM: 50,
      elevatedControlZoneM: 30,
      ancillaryControlZoneM: 10,
      underwaterTunnelControlZoneM: 100
    },
    category: 'metro-protection',
    mandatory: false,
    keywords: ['控制保护区', '50m', '30m', '10m', '100m', '保护区范围', 'CJJ/T 202']
  },
  {
    id: 'CJJT202-2013:3.1.3',
    code: 'CJJ/T 202-2013',
    baseCode: 'CJJ/T 202',
    title: '城市轨道交通结构安全保护技术规范',
    section: '3.1.3',
    summary: '城市轨道交通特别保护区范围：地下车站与隧道结构外边线外侧 5m 内（或对深基坑、盾构穿越等高风险外部作业及地质敏感区扩展至 15m 内），地面及高架结构外边线外侧 5m 内；特别保护区内原则上严禁危及结构安全的外部施工活动。',
    tolerances: {
      specialProtectionZoneMinM: 5,
      specialProtectionZoneExtendedM: 15
    },
    category: 'metro-protection',
    mandatory: false,
    keywords: ['特别保护区', '5m', '15m', '地铁保护区', '安全保护']
  },
  {
    id: 'CJJT202-2013:5.2.1',
    code: 'CJJ/T 202-2013',
    baseCode: 'CJJ/T 202',
    title: '城市轨道交通结构安全保护技术规范',
    section: '5.2.1',
    summary: '外部作业影响既有城市轨道交通地下结构变形控制标准（预警指标一般取控制值的 60%~80%）：结构绝对沉降量及水平位移控制值一般为 10~20mm（重要敏感区段从严取 ±10mm），隧道净空收敛控制值一般为 10~20mm，隧道结构相对弯曲不应大于 1/2500，道床及轨道几何变化不得危及行车安全。',
    tolerances: {
      undergroundSettlementControlMm: '10~20',
      undergroundHorizontalDispControlMm: '10~20',
      tunnelConvergenceControlMm: '10~20',
      relativeBendingMax: '1/2500'
    },
    category: 'metro-protection',
    mandatory: false,
    keywords: ['地下结构', '沉降控制标准', '水平位移', '收敛', '10mm', '20mm', '1/2500', '控制保护区']
  },

  // =========================================================================
  // GB 50026-2020 — 工程测量标准 (replaces GB 50026-2007)
  // =========================================================================
  {
    id: 'GB50026-2020:3.2.1',
    code: 'GB 50026-2020',
    baseCode: 'GB 50026',
    title: '工程测量标准',
    section: '3.2.1',
    summary: '平面控制网分为二、三、四等及一、二、三级（卫星定位测量、导线测量、三角形网测量）。现行 GB 50026-2020 已替代废止的 GB 50026-2007，仪器等级按测角中误差（如 0.5″、1″、2″、6″）划分，不再使用 DJ1/DJ2/DJ6 旧代号。',
    category: 'general-survey',
    mandatory: false,
    keywords: ['平面控制网', '工程测量标准', 'GB 50026-2020', '卫星定位', '导线', '仪器等级']
  },
  {
    id: 'GB50026-2020:3.3.1',
    code: 'GB 50026-2020',
    baseCode: 'GB 50026',
    title: '工程测量标准',
    section: '3.3.1',
    summary: '导线测量主要技术指标：三等导线方位角闭合差 ±3.6″√n、全长相对闭合差 ≤1/55000；四等导线 ±5″√n、≤1/35000；一级导线 ±10″√n、≤1/15000；二级导线 ±16″√n、≤1/10000；三级导线 ±24″√n、≤1/5000。',
    tolerances: {
      grade3AzimuthClosure: '±3.6″√n',
      grade3RelativeClosure: '1/55000',
      grade4AzimuthClosure: '±5″√n',
      grade4RelativeClosure: '1/35000',
      class1AzimuthClosure: '±10″√n',
      class1RelativeClosure: '1/15000',
      class2AzimuthClosure: '±16″√n',
      class2RelativeClosure: '1/10000',
      class3AzimuthClosure: '±24″√n',
      class3RelativeClosure: '1/5000'
    },
    category: 'general-survey',
    mandatory: false,
    keywords: ['导线测量', '方位角闭合差', '相对闭合差', '四等导线', '一级导线', '二级导线', '三级导线']
  },
  {
    id: 'GB50026-2020:4.2.1',
    code: 'GB 50026-2020',
    baseCode: 'GB 50026',
    title: '工程测量标准',
    section: '4.2.1',
    summary: '高程控制网水准测量闭合差限差（L 为路线长 km，n 为测站数）：二等水准 ±4√L mm，三等水准 ±12√L mm（山地 ±4√n mm），四等水准 ±20√L mm（山地 ±6√n mm），五等水准 ±30√L mm；电磁波测距三角高程往返较差按相应等级限差执行。',
    tolerances: {
      grade2ClosureMmSqrtKm: '±4√L',
      grade3ClosureMmSqrtKm: '±12√L',
      grade4ClosureMmSqrtKm: '±20√L',
      grade5ClosureMmSqrtKm: '±30√L'
    },
    category: 'general-survey',
    mandatory: false,
    keywords: ['高程控制网', '水准闭合差', '三角高程', '±4√L', '±12√L', '±20√L', '±30√L']
  },
  {
    id: 'GB50026-2020:8.1.2',
    code: 'GB 50026-2020',
    baseCode: 'GB 50026',
    title: '工程测量标准',
    section: '8.1.2',
    summary: '施工放样应根据工程设计允许偏差确定放样精度，放样方法宜采用极坐标法、坐标法、交会法或卫星定位 RTK，放样后应对关键轴线、标高与桩位进行独立检核，防止起算坐标、方位角或坐标系误用。',
    category: 'general-survey',
    mandatory: false,
    keywords: ['施工放样', '极坐标法', '放样精度', '独立检核', '方位角']
  },

  // =========================================================================
  // GB 50497-2019 — 建筑基坑工程监测技术标准
  // =========================================================================
  {
    id: 'GB50497-2019:3.0.1',
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    section: '3.0.1',
    summary: '开挖深度大于等于 5m，或开挖深度小于 5m 但现场地质情况和周围环境较复杂的基坑工程，以及其他需要监测的基坑工程，应实施基坑工程监测。',
    tolerances: {
      mandatoryExcavationDepthM: 5
    },
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['基坑', '开挖深度', '5m', '基坑监测', 'GB 50497-2019']
  },
  {
    id: 'GB50497-2019:4.2.1',
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    section: '4.2.1',
    summary: '基坑工程监测应包含围护墙（坡）顶水平位移、竖向位移、深层水平位移（测斜）、周边地表沉降、支护结构内力（支撑轴力/锚杆拉力）和地下水位等必测项目（按基坑安全等级一、二、三级确定）。',
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['必测项目', '围护墙', '深层水平位移', '测斜', '地表沉降', '支撑轴力', '地下水位']
  },
  {
    id: 'GB50497-2019:5.2.1',
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    section: '5.2.1',
    summary: '围护墙（桩）顶水平位移和竖向位移监测点应沿基坑周边布置，间距不宜大于 20m，每边监测点数目不应少于 3 个，基坑阳角、中部及地质复杂段应加密布设。',
    tolerances: {
      wallTopPointMaxSpacingM: 20,
      minPointsPerSide: 3
    },
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['监测点布置', '围护墙', '间距', '20m', '每边3点']
  },
  {
    id: 'GB50497-2019:7.0.3',
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    section: '7.0.3',
    summary: '基坑开挖期间监测频率应根据开挖深度和安全等级确定，一般不少于 1 次/天（一级基坑深开挖及关键工况 1~2 次/天）；出现监测数据达报警值、变形速率突变或暴雨等异常工况时，应加密监测频率。',
    tolerances: {
      excavationMinFrequencyPerDay: 1
    },
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['监测频率', '基坑开挖', '1次/天', '加密监测']
  },
  {
    id: 'GB50497-2019:8.0.4',
    code: 'GB 50497-2019',
    baseCode: 'GB 50497',
    title: '建筑基坑工程监测技术标准',
    section: '8.0.4',
    summary: '基坑支护结构与周边环境监测报警值（双控：累计值与变化速率）：一级基坑围护墙顶水平位移累计 25~30mm、速率 2~3mm/d，深层水平位移（测斜）0.2%~0.3%H（常用 0.3%H，二级 0.6%H）、速率 2~3mm/d；周边地表沉降一级 25~35mm（刚性管线 10~20mm）；支撑轴力按设计承载力的 70%~80% 控制；地下水位累计变化 1000~2000mm、变化速率 500mm/d。',
    tolerances: {
      grade1WallTopDispMm: '25~30',
      grade1WallTopRateMmPerDay: '2~3',
      grade1InclinometerPctH: 0.3,
      grade2InclinometerPctH: 0.6,
      grade1SurfaceSettlementMm: '25~35',
      rigidPipelineAlertMm: '10~20',
      strutAxialForceAlertRatioPct: '70~80',
      groundwaterCumulativeMm: '1000~2000',
      groundwaterRateMmPerDay: 500
    },
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['报警值', '一级基坑', '二级基坑', '三级基坑', '围护墙顶位移', '深层测斜', '0.3%H', '0.6%H', '地表沉降', '支撑轴力', '地下水位', '500mm/d']
  },

  // =========================================================================
  // GB/T 12897-2006 — 国家一、二等水准测量规范
  // =========================================================================
  {
    id: 'GBT12897-2006:5.2.1',
    code: 'GB/T 12897-2006',
    baseCode: 'GB/T 12897',
    title: '国家一、二等水准测量规范',
    section: '5.2.1',
    summary: '国家一、二等水准测量仪器检验：水准仪 i 角在作业前及作业期间应定期检验，数字水准仪及精密光学水准仪 i 角不得大于 15″（一、二等高精度作业宜控制在 10″~15″ 内）。',
    tolerances: {
      iAngleMaxArcsec: 15
    },
    category: 'leveling',
    mandatory: false,
    keywords: ['i角', '15″', '一等水准', '二等水准', '仪器检验', '水准仪']
  },
  {
    id: 'GBT12897-2006:7.1.3',
    code: 'GB/T 12897-2006',
    baseCode: 'GB/T 12897',
    title: '国家一、二等水准测量规范',
    section: '7.1.3',
    summary: '一、二等水准视线长度与视距差限值：一等水准最大视线长度 30m，前后视距差 ≤0.5m，任一测站前后视距累积差 ≤1.5m；二等水准最大视线长度 50m，前后视距差 ≤1.0m（光学 ≤1.5m），前后视距累积差 ≤3.0m（光学 ≤6.0m）。',
    tolerances: {
      firstOrderMaxSightM: 30,
      firstOrderSightDiffMaxM: 0.5,
      firstOrderCumSightDiffMaxM: 1.5,
      secondOrderMaxSightM: 50,
      secondOrderSightDiffMaxM: 1.0,
      secondOrderCumSightDiffMaxM: 3.0
    },
    category: 'leveling',
    mandatory: false,
    keywords: ['视线长度', '前后视距差', '视距累积差', '一等水准', '二等水准', '30m', '50m', '1.0m', '3.0m']
  },
  {
    id: 'GBT12897-2006:7.8.1',
    code: 'GB/T 12897-2006',
    baseCode: 'GB/T 12897',
    title: '国家一、二等水准测量规范',
    section: '7.8.1',
    summary: '国家一、二等水准往返测高差不符值及闭合差限差：一等水准 ±2√L mm（每公里偶然中误差 MΔ ≤0.45mm，全中误差 MW ≤1.0mm）；二等水准 ±4√L mm（每公里偶然中误差 MΔ ≤1.0mm，全中误差 MW ≤2.0mm），L 为路线长度（km）。',
    tolerances: {
      firstOrderClosureMmSqrtKm: '±2√L',
      firstOrderMDeltaMm: 0.45,
      firstOrderMWMm: 1.0,
      secondOrderClosureMmSqrtKm: '±4√L',
      secondOrderMDeltaMm: 1.0,
      secondOrderMWMm: 2.0
    },
    category: 'leveling',
    mandatory: false,
    keywords: ['闭合差', '±2√L', '±4√L', '一等水准', '二等水准', '偶然中误差', '全中误差']
  },

  // =========================================================================
  // GB/T 12898-2009 — 国家三、四等水准测量规范
  // =========================================================================
  {
    id: 'GBT12898-2009:5.2.1',
    code: 'GB/T 12898-2009',
    baseCode: 'GB/T 12898',
    title: '国家三、四等水准测量规范',
    section: '5.2.1',
    summary: '国家三、四等水准测量水准仪 i 角检验限值不得大于 20″；三等水准最大视线长度 75m（DS1 可至 100m），前后视距差 ≤2.0~3.0m，累积差 ≤5.0~6.0m；四等水准最大视线长度 100m，前后视距差 ≤3.0~5.0m，累积差 ≤10.0m。',
    tolerances: {
      iAngleMaxArcsec: 20,
      thirdOrderMaxSightM: 75,
      thirdOrderSightDiffMaxM: 3.0,
      thirdOrderCumSightDiffMaxM: 6.0,
      fourthOrderMaxSightM: 100,
      fourthOrderSightDiffMaxM: 5.0,
      fourthOrderCumSightDiffMaxM: 10.0
    },
    category: 'leveling',
    mandatory: false,
    keywords: ['i角', '20″', '三等水准', '四等水准', '前后视距差', '视距累积差']
  },
  {
    id: 'GBT12898-2009:7.6.1',
    code: 'GB/T 12898-2009',
    baseCode: 'GB/T 12898',
    title: '国家三、四等水准测量规范',
    section: '7.6.1',
    summary: '国家三、四等水准路线闭合差及附合限差：三等水准 ±12√L mm（山地 ±4√n mm，每公里全中误差 ≤6.0mm）；四等水准 ±20√L mm（山地 ±6√n mm，每公里全中误差 ≤10.0mm）。',
    tolerances: {
      thirdOrderClosureMmSqrtKm: '±12√L',
      fourthOrderClosureMmSqrtKm: '±20√L'
    },
    category: 'leveling',
    mandatory: false,
    keywords: ['三等水准', '四等水准', '闭合差', '±12√L', '±20√L']
  },

  // =========================================================================
  // JGJ 8-2016 — 建筑变形测量规范
  // =========================================================================
  {
    id: 'JGJ8-2016:3.0.2',
    code: 'JGJ 8-2016',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    section: '3.0.2',
    summary: '建筑变形测量精度等级划分为特等、一等、二等、三等四个等级（区别于已废止的 JGJ 8-2007 一~四等划分）；地铁保护区及重要建筑变形监测一般不应低于一等或二等变形测量要求。',
    category: 'deformation',
    mandatory: false,
    keywords: ['变形测量等级', '特等', '一等', '二等', '三等', 'JGJ 8-2016']
  },
  {
    id: 'JGJ8-2016:4.2.1',
    code: 'JGJ 8-2016',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    section: '4.2.1',
    summary: '建筑变形测量水准基点应埋设在变形影响区外稳固位置，且不应少于 3 个，基准点之间应组成闭合环或附合水准路线进行联测并定期复核稳定性。',
    tolerances: {
      minBenchmarkCount: 3
    },
    category: 'deformation',
    mandatory: false,
    keywords: ['水准基点', '基准点', '3个', '闭合环', '变形测量']
  },
  {
    id: 'JGJ8-2016:5.5.5',
    code: 'JGJ 8-2016',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    section: '5.5.5',
    summary: '建筑沉降进入稳定阶段的判定标准：最后 100d 的沉降速率小于 0.01~0.04mm/d 可认为已进入稳定阶段（按地基土压缩性确定：低压缩性土/砂土取 0.01mm/d，高压缩性软土/淤泥质黏土取 0.04mm/d）。',
    tolerances: {
      observationWindowDays: 100,
      stableRateMinMmPerDay: 0.01,
      stableRateMaxMmPerDay: 0.04
    },
    category: 'deformation',
    mandatory: false,
    keywords: ['沉降稳定标准', '沉降速率', '100d', '0.01mm/d', '0.04mm/d', '稳定阶段']
  },
  {
    id: 'JGJ8-2016:6.2.1',
    code: 'JGJ 8-2016',
    baseCode: 'JGJ 8',
    title: '建筑变形测量规范',
    section: '6.2.1',
    summary: '建筑物整体倾斜观测应测定顶部相对于底部的水平位移并结合建筑高度 H 评定；多层和高层建筑倾斜预警与控制应依据设计及 GB 50007 要求（常见参考预警 H/500、极限 H/250，具体以设计及基础规范表值为准）。',
    tolerances: {
      typicalWarningTilt: 'H/500',
      typicalLimitTilt: 'H/250'
    },
    category: 'deformation',
    mandatory: false,
    keywords: ['建筑倾斜', '倾斜观测', 'H/500', 'H/250']
  },

  // =========================================================================
  // GB/T 24356-2023 — 测绘成果质量检查与验收
  // =========================================================================
  {
    id: 'GBT24356-2023:4.1',
    code: 'GB/T 24356-2023',
    baseCode: 'GB/T 24356',
    title: '测绘成果质量检查与验收',
    section: '4.1',
    summary: '测绘成果质量实行“两级检查、一级验收”制度：作业单位须依次完成 100% 过程检查和 100% 最终检查并出具检查报告，随后由委托方或具备资质的质量检验机构进行抽样验收。',
    tolerances: {
      processInspectionPct: 100,
      finalInspectionPct: 100
    },
    category: 'quality-inspection',
    mandatory: false,
    keywords: ['两级检查一级验收', '过程检查', '最终检查', '测绘成果质量', 'GB/T 24356-2023']
  },
  {
    id: 'GBT24356-2023:5.3',
    code: 'GB/T 24356-2023',
    baseCode: 'GB/T 24356',
    title: '测绘成果质量检查与验收',
    section: '5.3',
    summary: '测绘成果质量评定分为优（≥90 分）、良（75~89 分）、合格（60~74 分）、不合格（<60 分）；错漏按严重程度分为 A/B/C/D 四类（扣分参考 42/12/4/1），若出现严重精度超限、数学基础错误或 A 类严重错漏，直接判为不合格。',
    tolerances: {
      excellentMinScore: 90,
      goodMinScore: 75,
      passMinScore: 60,
      defectDeductionA: 42,
      defectDeductionB: 12,
      defectDeductionC: 4,
      defectDeductionD: 1
    },
    category: 'quality-inspection',
    mandatory: false,
    keywords: ['质量评定', '优良合格', '错漏分类', '验收', '90分', '60分']
  },

  // =========================================================================
  // GB 55017-2021 / GB 50007-2011 / LOCAL-RAIL-PROTECTION
  // =========================================================================
  {
    id: 'GB55017-2021:2.0.1',
    code: 'GB 55017-2021',
    baseCode: 'GB 55017',
    title: '工程勘察通用规范',
    section: '2.0.1',
    summary: '工程勘察应查明场地工程地质和水文地质条件，评价工程建设适宜性，并为设计、施工和运营提供可靠依据；涉及工程安全的参数与风险评价应有充分依据，不足时须补充勘察或专项论证。',
    category: 'geotechnical',
    mandatory: true,
    keywords: ['工程勘察', '水文地质', '风险评价', '补充勘察', '专项论证']
  },
  {
    id: 'GB50007-2011:5.3.4',
    code: 'GB 50007-2011',
    baseCode: 'GB 50007',
    title: '建筑地基基础设计规范',
    section: '5.3.4',
    summary: '建筑物地基变形允许值（沉降量、沉降差、倾斜、局部倾斜）应结合建筑物安全等级、结构形式、地基土性质及相邻基坑/隧道工程影响综合确定。',
    category: 'geotechnical',
    mandatory: false,
    keywords: ['地基变形', '允许值', '沉降差', '倾斜', '相邻工程']
  },
  // =========================================================================
  // 岩土工程勘察、基坑支护、边坡、桩基与地方保护区核心规范（v0.7.2 增补）
  // =========================================================================
  {
    id: 'GB50021-2001-2009:4.8.2',
    code: 'GB 50021-2001(2009)',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    section: '4.8.2',
    summary: '基坑工程岩土勘察深度宜为开挖深度的 2~3 倍，当遇软土层、承压含水层或邻近地铁隧道时应适当加深并查明各土层抗剪强度（c、φ）、静止土压力系数 K0、渗透系数 k 及压缩模量 Es。',
    tolerances: {
      boreholeDepthMinFactor: '2H',
      boreholeDepthMaxFactor: '3H'
    },
    category: 'geotechnical',
    mandatory: false,
    keywords: ['岩土勘察', '基坑勘察', '钻孔深度', '承压水', '软土', '渗透系数', '压缩模量', '抗剪强度', '粘聚力', '内摩擦角']
  },
  {
    id: 'GB50021-2001-2009:4.8.3',
    code: 'GB 50021-2001(2009)',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    section: '4.8.3',
    summary: '基坑开挖边界外勘探点布置范围宜为开挖深度的 1~2 倍，勘探点间距宜取 15~30 m；地层变化大或临近重要轨交结构段应加密布置并开展静力触探（CPT）与十字板剪切试验。',
    tolerances: {
      outsideRangeFactor: '1~2H',
      boreholeSpacingM: '15~30 m'
    },
    category: 'geotechnical',
    mandatory: false,
    keywords: ['勘探点间距', '基坑边界', '静力触探', 'CPT', '十字板剪切']
  },
  {
    id: 'GB50021-2001-2009:7.2.2',
    code: 'GB 50021-2001(2009)',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    section: '7.2.2',
    summary: '存在地下水影响的基坑与地下工程应查明含水层和隔水层的埋藏条件、地下水类型、水位变化幅度及承压水头，评价降水引起的周边地表与既有轨交结构附加沉降。',
    category: 'geotechnical',
    mandatory: false,
    keywords: ['地下水', '承压水头', '降水沉降', '隔水层', '含水层']
  },
  {
    id: 'GB50021-2001-2009:9.4.2',
    code: 'GB 50021-2001(2009)',
    baseCode: 'GB 50021',
    title: '岩土工程勘察规范',
    section: '9.4.2',
    summary: '对甲级工程及软土、粉砂地基取土试样应采用Ⅰ级不扰动薄壁取土器，每个主要土层室内抗剪强度（三轴固结不排水/直剪固结快剪）与固结试验有效试样数不应少于 6 组。',
    tolerances: {
      sampleQualityGrade: 'Ⅰ级不扰动',
      minLabTestGroupsPerLayer: 6
    },
    category: 'geotechnical',
    mandatory: false,
    keywords: ['取样等级', '薄壁取土器', '三轴试验', '固结试验', '6组']
  },
  {
    id: 'GB55003-2021:2.1.4',
    code: 'GB 55003-2021',
    baseCode: 'GB 55003',
    title: '建筑与市政地基基础通用规范',
    section: '2.1.4',
    summary: '全文强制要求：地基基础与基坑工程设计必须同时满足承载能力极限状态与正常使用极限状态要求，邻近轨道交通等重要设施的基坑应严格控制变形并实施全过程监测。',
    category: 'geotechnical',
    mandatory: true,
    keywords: ['通用规范', '全文强制', '地基基础', '极限状态', '基坑变形控制']
  },
  {
    id: 'GB55003-2021:6.1.2',
    code: 'GB 55003-2021',
    baseCode: 'GB 55003',
    title: '建筑与市政地基基础通用规范',
    section: '6.1.2',
    summary: '基坑支护结构应进行整体稳定性、坑底抗隆起、抗渗流/管涌、抗承压水突涌及支护结构承载力与变形验算；安全等级为一级、二级的基坑必须开展第三方或专项监测。',
    category: 'geotechnical',
    mandatory: true,
    keywords: ['抗隆起', '抗突涌', '抗管涌', '基坑稳定', '安全等级', '强制性条款']
  },
  {
    id: 'GB55003-2021:6.2.1',
    code: 'GB 55003-2021',
    baseCode: 'GB 55003',
    title: '建筑与市政地基基础通用规范',
    section: '6.2.1',
    summary: '基坑支护结构设计工作年限不应小于 1 年；基坑地下水控制应确保不引发流砂、管涌、坑底突涌及周边既有轨交隧道与建构筑物超限沉降。',
    tolerances: {
      minDesignWorkingLifeYr: '≥ 1 年'
    },
    category: 'geotechnical',
    mandatory: true,
    keywords: ['设计工作年限', '地下水控制', '流砂', '管涌', '突涌']
  },
  {
    id: 'GB55003-2021:6.3.4',
    code: 'GB 55003-2021',
    baseCode: 'GB 55003',
    title: '建筑与市政地基基础通用规范',
    section: '6.3.4',
    summary: '基坑监测必须明确监测项目、测点布设、观测精度、监测频率与预警控制指标；当监测数据达到预警值或出现支护开裂、涌水涌砂等险情时必须立即启动应急处置。',
    category: 'geotechnical',
    mandatory: true,
    keywords: ['基坑监测', '预警控制指标', '应急处置', '强制性条文']
  },
  {
    id: 'JGJ120-2012:3.1.3',
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    section: '3.1.3',
    summary: '支护结构安全等级按破坏后果严重程度分为一级（重要性系数 γ0 ≥ 1.10）、二级（γ0 = 1.00）、三级（γ0 = 0.90）；临近运营地铁保护区的深基坑原则上按一级基坑控制。',
    tolerances: {
      grade1Gamma0: '≥ 1.10',
      grade2Gamma0: '1.00',
      grade3Gamma0: '0.90'
    },
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['基坑支护', '安全等级', '重要性系数', 'γ0', '1.10', '一级基坑']
  },
  {
    id: 'JGJ120-2012:4.1.1',
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    section: '4.1.1',
    summary: '排桩与地下连续墙支护内力与位移可采用平面弹性支点法（m 法）计算，嵌固段土体水平反力比例系数 m 应结合地区经验、地质条件与实测测斜/轴力反演校核确定。',
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['弹性支点法', 'm法', '水平反力比例系数', '地下连续墙', '排桩', '测斜', '支撑轴力']
  },
  {
    id: 'JGJ120-2012:4.2.3',
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    section: '4.2.3',
    summary: '悬臂式与单支点支护结构嵌固稳定性安全系数 K_e 一级基坑不应小于 1.25、二级不小于 1.20、三级不小于 1.15；圆弧滑动整体稳定安全系数 K_s 一/二/三级分别不小于 1.35 / 1.30 / 1.25。',
    tolerances: {
      embedmentKeGrade1: '≥ 1.25',
      overallSlideKsGrade1: '≥ 1.35',
      overallSlideKsGrade2: '≥ 1.30'
    },
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['嵌固稳定', '圆弧滑动', '安全系数', '1.25', '1.35']
  },
  {
    id: 'JGJ120-2012:4.2.4',
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    section: '4.2.4',
    summary: '坑底抗隆起稳定性安全系数 K_b 一级基坑不应小于 1.80、二级不小于 1.60、三级不小于 1.40；坑底抗承压水突涌安全系数不应小于 1.10（一级或软土基坑宜取 1.20）。',
    tolerances: {
      heaveKbGrade1: '≥ 1.80',
      heaveKbGrade2: '≥ 1.60',
      burstSafetyMin: '≥ 1.10~1.20'
    },
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['抗隆起', '抗突涌', '安全系数', '1.80', '1.60', '基坑稳定']
  },
  {
    id: 'JGJ120-2012:4.2.5',
    code: 'JGJ 120-2012',
    baseCode: 'JGJ 120',
    title: '建筑基坑支护技术规程',
    section: '4.2.5',
    summary: '渗透稳定性（流土/管涌）验算安全系数一级基坑不应小于 1.60、二级不小于 1.50、三级不小于 1.40；截水帷幕插入隔水层深度宜不小于 1.5~2.0 m。',
    tolerances: {
      seepageGrade1: '≥ 1.60',
      cutoffCurtainEmbedM: '1.5~2.0 m'
    },
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['渗透稳定', '流土', '管涌', '截水帷幕', '隔水层']
  },
  {
    id: 'GB50330-2013:5.2.3',
    code: 'GB 50330-2013',
    baseCode: 'GB 50330',
    title: '建筑边坡工程技术规范',
    section: '5.2.3',
    summary: '土质边坡圆弧滑动稳定分析宜采用简化毕肖普（Bishop）法或传递系数法；一级边坡正常工况下稳定安全系数 Fs 不应小于 1.35，二级不小于 1.30，三级不小于 1.25。',
    tolerances: {
      grade1SlopeFsMin: '≥ 1.35',
      grade2SlopeFsMin: '≥ 1.30',
      grade3SlopeFsMin: '≥ 1.25'
    },
    category: 'geotechnical',
    mandatory: true,
    keywords: ['边坡稳定', '简化毕肖普', 'Bishop', '安全系数', '1.35', '圆弧滑动']
  },
  {
    id: 'GB50330-2013:5.3.2',
    code: 'GB 50330-2013',
    baseCode: 'GB 50330',
    title: '建筑边坡工程技术规范',
    section: '5.3.2',
    summary: '地震工况下永久性边坡稳定安全系数一级不应小于 1.15、二级不小于 1.10、三级不小于 1.05；暴雨饱水工况应计入裂隙静水压力与孔隙水压力折减效应。',
    tolerances: {
      seismicGrade1Fs: '≥ 1.15',
      seismicGrade2Fs: '≥ 1.10'
    },
    category: 'geotechnical',
    mandatory: false,
    keywords: ['地震工况', '暴雨', '孔隙水压力', '边坡安全系数']
  },
  {
    id: 'GB50330-2013:19.1.2',
    code: 'GB 50330-2013',
    baseCode: 'GB 50330',
    title: '建筑边坡工程技术规范',
    section: '19.1.2',
    summary: '一级边坡与地质条件复杂的二级边坡必须开展全周期变形监测（坡顶水平/竖向位移、深层测斜、裂缝与地下水位），竣工后监测延续时间不宜少于 2 年。',
    tolerances: {
      postConstructionMonitorYr: '≥ 2 年'
    },
    category: 'geotechnical',
    mandatory: true,
    keywords: ['边坡监测', '坡顶位移', '深层测斜', '裂缝监测', '2年']
  },
  {
    id: 'JGJ94-2008:5.5.1',
    code: 'JGJ 94-2008',
    baseCode: 'JGJ 94',
    title: '建筑桩基技术规范',
    section: '5.5.1',
    summary: '软土地区及邻近既有轨交隧道的桩基施工应评估挤土效应、负摩阻力与群桩沉降影响，必要时采取应力释放孔、隔离桩与全程自动化监测措施。',
    category: 'geotechnical',
    mandatory: false,
    keywords: ['桩基', '挤土效应', '负摩阻力', '群桩沉降', '邻近隧道']
  },
  {
    id: 'JGJ94-2008:5.4.4',
    code: 'JGJ 94-2008',
    baseCode: 'JGJ 94',
    title: '建筑桩基技术规范',
    section: '5.4.4',
    summary: '当桩周存在大面积堆载、降水固结或欠固结软土层时，必须验算中性点以上负摩阻力产生的下拉荷载；邻近地铁区间时下拉沉降应纳入既有结构差异沉降评价。',
    category: 'geotechnical',
    mandatory: false,
    keywords: ['中性点', '负摩阻力', '下拉荷载', '欠固结软土']
  },
  {
    id: 'JGJ94-2008:5.5.14',
    code: 'JGJ 94-2008',
    baseCode: 'JGJ 94',
    title: '建筑桩基技术规范',
    section: '5.5.14',
    summary: '甲级建筑桩基及邻近运营轨道交通的高层/桥梁桩基应采用等效作用分层总和法验算沉降，实测沉降稳定标准一般为连续 100 天沉降速率 ≤ 0.01~0.04 mm/d。',
    tolerances: {
      settlementStableRateMmPerDay: '≤ 0.01~0.04 mm/d'
    },
    category: 'geotechnical',
    mandatory: false,
    keywords: ['分层总和法', '桩基沉降', '沉降稳定标准', '甲级桩基']
  },
  {
    id: 'JGJ311-2013:6.2.1',
    code: 'JGJ 311-2013',
    baseCode: 'JGJ 311',
    title: '建筑深基坑工程施工安全技术规范',
    section: '6.2.1',
    summary: '深基坑开挖必须坚持“分层、分段、对称、均衡、限时”原则，严禁超挖；当测斜速率、支撑轴力或坑外沉降触发预警时应立即停止开挖并启动加固应急响应。',
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['深基坑施工', '分层开挖', '限时支撑', '超挖', '预警响应']
  },
  {
    id: 'JGJ311-2013:5.3.2',
    code: 'JGJ 311-2013',
    baseCode: 'JGJ 311',
    title: '建筑深基坑工程施工安全技术规范',
    section: '5.3.2',
    summary: '深基坑周边 2 m 范围内严禁堆载，地面超载不得超过设计限定值（通常 ≤ 15~20 kPa）；大型施工机械作业应核算动载对围护结构及邻近地铁隧道的附加侧向压力。',
    tolerances: {
      edgeNoSurchargeZoneM: '2.0 m',
      typicalGroundSurchargeMaxKpa: '≤ 15~20 kPa'
    },
    category: 'foundation-pit',
    mandatory: false,
    keywords: ['基坑堆载', '地面超载', '20kPa', '附加侧向压力']
  },
  {
    id: 'JGJ311-2013:8.1.3',
    code: 'JGJ 311-2013',
    baseCode: 'JGJ 311',
    title: '建筑深基坑工程施工安全技术规范',
    section: '8.1.3',
    summary: '当监测项目累计值或变化速率连续 3 日超过预警值、或接近控制值 80% 时，监测单位应立即发布预警/报警并加密监测至 1~2 次/日直至变形收敛。',
    tolerances: {
      consecutiveWarnDays: '3 日',
      alarmRatioPct: '80%',
      intensifiedFreqPerDay: '1~2 次/日'
    },
    category: 'foundation-pit',
    mandatory: true,
    keywords: ['连续3日预警', '加密监测', '报警阈值', '深基坑安全']
  },
  {
    id: 'DB33T1096-2014:4.2.1',
    code: 'DB33/T 1096-2014',
    baseCode: 'DB33/T 1096',
    title: '浙江省建筑基坑工程技术规程',
    section: '4.2.1',
    summary: '浙江深厚软土地区基坑支护设计应重点控制时空效应与流变变形，环境保护等级为一级（邻近运营地铁）时围护墙最大水平位移控制值一般从严取 0.14%H~0.18%H 且不大于 30mm。',
    tolerances: {
      wallDeflectionMaxMm: '≤ 30 mm',
      wallDeflectionRatio: '0.14%H~0.18%H'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', 'DB33/T 1096', '软土基坑', '时空效应', '围护墙水平位移', '30mm']
  },
  {
    id: 'DB33T1096-2014:9.2.3',
    code: 'DB33/T 1096-2014',
    baseCode: 'DB33/T 1096',
    title: '浙江省建筑基坑工程技术规程',
    section: '9.2.3',
    summary: '浙江一级基坑在开挖深度超过 5 m 或临近地铁保护区时，深层水平位移（测斜）与坑外地表沉降观测频率在开挖期不应低于 1 次/日，底板浇筑前须保持高频跟踪。',
    tolerances: {
      excavationFreqMin: '≥ 1 次/日',
      deepPitThresholdM: '> 5 m'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', '测斜频率', '地表沉降', '开挖期', '底板浇筑']
  },
  {
    id: 'DB33T1096-2014:5.3.4',
    code: 'DB33/T 1096-2014',
    baseCode: 'DB33/T 1096',
    title: '浙江省建筑基坑工程技术规程',
    section: '5.3.4',
    summary: '浙江深厚淤泥质软土基坑坑底抗隆起稳定安全系数，环境保护等级一级不应小于 1.80、二级不应小于 1.60；坑底存在承压水时，抗突涌稳定安全系数不应小于 1.05~1.10。',
    tolerances: {
      grade1HeaveSafetyFactorMin: 1.8,
      grade2HeaveSafetyFactorMin: 1.6,
      pipingSafetyFactorMin: '1.05~1.10'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', '抗隆起', '安全系数', '承压水', '抗突涌', '软土基坑']
  },
  {
    id: 'DB33T1139-2017:6.1.2',
    code: 'DB33/T 1139-2017',
    baseCode: 'DB33/T 1139',
    title: '浙江省城市轨道交通结构安全保护监测技术规程',
    section: '6.1.2',
    summary: '浙江轨交保护区外部施工监测应实行预警（控制值 60%~70%）、报警（80%）及控制值分级管理；运营区间竖向与水平位移累计控制值通常从严按 ±10mm~±20mm 及运营单位审查意见执行。',
    tolerances: {
      warningPct: '60%~70%',
      alarmPct: '80%',
      tunnelDispControlMm: '±10~±20 mm'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', 'DB33/T 1139', '轨道交通保护区', '地保监测', '分级预警', '控制值']
  },
  {
    id: 'DB33T1139-2017:6.2.4',
    code: 'DB33/T 1139-2017',
    baseCode: 'DB33/T 1139',
    title: '浙江省城市轨道交通结构安全保护监测技术规程',
    section: '6.2.4',
    summary: '既有运营地铁隧道结构变形变化速率控制值一般取 1.0~2.0 mm/d，道床相对差异沉降/轨向高程差与收敛变形须同步满足轨距与行车限界要求；高风险穿越工况应启用自动化全站仪/静力水准加密观测（15 min~2 h/次）。',
    tolerances: {
      tunnelRateControlMmPerDay: '1.0~2.0 mm/d',
      crossingAutoFreq: '15 min~2 h/次'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', '隧道变形速率', '自动化全站仪', '静力水准', '穿越工况', '收敛']
  },
  {
    id: 'DB33T1139-2017:5.2.2',
    code: 'DB33/T 1139-2017',
    baseCode: 'DB33/T 1139',
    title: '浙江省城市轨道交通结构安全保护监测技术规程',
    section: '5.2.2',
    summary: '既有地铁区间隧道自动化监测断面沿线路纵向间距一般宜为 5~10 m（穿越核心区加密至 3~5 m），基准点应布设在影响区外 3 倍开挖深度或 ≥50 m 稳定区段并定期联测复核。',
    tolerances: {
      tunnelSectionSpacingM: '5~10 m',
      crossingCoreSpacingM: '3~5 m',
      benchmarkMinDistanceM: '≥ 50 m'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['浙江', '监测断面间距', '基准点布设', '穿越核心区', '自动化监测']
  },
  {
    id: 'DGTJ08-2001-2016:15.2.3',
    code: 'DG/TJ 08-2001-2016',
    baseCode: 'DG/TJ 08-2001',
    title: '上海市基坑工程技术标准',
    section: '15.2.3',
    summary: '上海软土一级环境保护基坑（临近运营地铁）要求地下连续墙最大侧移 ≤ 0.14%H、地表最大沉降 ≤ 0.10%H，并优先采用混凝土支撑加钢支撑轴力伺服系统控制变形。',
    tolerances: {
      wallLateralMaxRatio: '≤ 0.14%H',
      groundSettlementMaxRatio: '≤ 0.10%H'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['上海', 'DG/TJ 08-2001', '软土基坑', '轴力伺服', '0.14%H', '0.10%H']
  },
  {
    id: 'DGTJ08-2001-2016:15.3.2',
    code: 'DG/TJ 08-2001-2016',
    baseCode: 'DG/TJ 08-2001',
    title: '上海市基坑工程技术标准',
    section: '15.3.2',
    summary: '上海软土深基坑分块盆式开挖与无支撑暴露时间应严格控制在 16~24 h 内，坑底加固（三轴搅拌桩/裙边抽条加固）龄期与无侧限抗压强度达标后方可开挖。',
    tolerances: {
      unbracedExposureMaxHr: '16~24 h'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['上海', '盆式开挖', '无支撑暴露时间', '坑底加固', '三轴搅拌桩']
  },
  {
    id: 'DGTJ08-2001-2016:17.2.4',
    code: 'DG/TJ 08-2001-2016',
    baseCode: 'DG/TJ 08-2001',
    title: '上海市基坑工程技术标准',
    section: '17.2.4',
    summary: '上海深基坑坑外地下水降深应采取隔水帷幕+坑外回灌联动控制，一级环境保护区坑外地下水位单日变化速率不宜大于 500 mm/d、累计降深宜控制在 1000 mm 以内以防固结沉降波及地铁隧道。',
    tolerances: {
      outsideWaterRateMaxMmPerDay: '≤ 500 mm/d',
      outsideWaterDrawdownMaxMm: '≤ 1000 mm'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['上海', '地下水降深', '坑外回灌', '隔水帷幕', '固结沉降']
  },
  {
    id: 'DB11T489-2016:8.1.3',
    code: 'DB11/T 489-2016',
    baseCode: 'DB11/T 489',
    title: '北京市建筑基坑支护技术规程',
    section: '8.1.3',
    summary: '北京地区邻近地铁与重要市政管线的基坑支护应进行变形专项评估与监测信息化施工，支护桩顶水平位移与周边建构筑物沉降应满足风险等级限值。',
    category: 'local-regulation',
    mandatory: false,
    keywords: ['北京', 'DB11/T 489', '基坑支护', '变形评估', '信息化施工']
  },
  {
    id: 'DB11T489-2016:8.2.2',
    code: 'DB11/T 489-2016',
    baseCode: 'DB11/T 489',
    title: '北京市建筑基坑支护技术规程',
    section: '8.2.2',
    summary: '北京一级基坑支护结构顶部水平位移控制值一般不超过 0.15%H 且 ≤ 25~30 mm，邻近重要管线或地铁区间结构时应按特级/一级风险专项指标（如 ≤ 10~15 mm）从严执行。',
    tolerances: {
      pileTopLateralMaxRatio: '≤ 0.15%H',
      pileTopLateralMaxMm: '≤ 25~30 mm',
      nearMetroStrictMaxMm: '≤ 10~15 mm'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['北京', '桩顶水平位移', '0.15%H', '地铁区间', '风险分级']
  },
  {
    id: 'DB11T489-2016:9.3.2',
    code: 'DB11/T 489-2016',
    baseCode: 'DB11/T 489',
    title: '北京市建筑基坑支护技术规程',
    section: '9.3.2',
    summary: '北京地区卵石、砂层基坑预应力锚杆（索）张拉锁定后，轴力损失超过设计预应力值的 10% 或支护桩顶水平位移速率连续 2 日大于 2 mm/d 时，应启动预警并复核锚固段与降水工况。',
    tolerances: {
      anchorForceLossWarnPct: '> 10%',
      pileTopRateWarnMmPerDay: '> 2 mm/d'
    },
    category: 'local-regulation',
    mandatory: false,
    keywords: ['北京', '预应力锚杆', '轴力损失', '砂卵石地层', '位移速率']
  },
  {
    id: 'LOCAL-RAIL-PROTECTION:CHECKLIST',
    code: 'LOCAL-RAIL-PROTECTION',
    baseCode: 'LOCAL-RAIL-PROTECTION',
    title: '地方轨道交通保护区监测技术规程（项目适用版核查项）',
    section: '核查项',
    summary: '地方轨道交通保护区项目应核验项目所在地主管部门或地铁运营单位发布的最新版保护区监测技术规程；当地方标准或运营单位要求严于国标（GB 50911 / CJJ/T 202）时，监测项目、频率、报警控制值及快报格式应从严执行。',
    category: 'local-regulation',
    mandatory: true,
    keywords: ['地方规程', '保护区', '运营单位', '宁波', '上海', '杭州', '深圳', '北京', '从严执行']
  }
]

const STANDARD_CODE_PATTERN =
  /(?<![A-Za-z0-9/])((?:DG\/TJ\s*\d{2}-\d{1,6}(?:-\d{4})?|T\/CECS\s*\d{1,6}(?:-(?:\d{4}|\d{2}))?|(?:JGJ\/T|JGJ|SL\/T|SL)\s*\d{1,6}(?:-(?:\d{4}|\d{2}))?(?:\(\d{4}(?:年版)?\))?|(?:GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|CH\/T|CH|CECS|DB\d{2}\/T|DB\d{2})\s*\d{2,6}(?:-(?:\d{4}|\d{2}))?(?:\(\d{4}(?:年版)?\))?)|LOCAL-RAIL-PROTECTION)(?![A-Za-z0-9/-])/gi

/** Normalize spacing, case and fullwidth separators in standard codes (e.g. `GB/T50308-2017` -> `GB/T 50308-2017`). */
export function normalizeStandardCode(raw: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .trim()
    .replace(/[—–−]/g, '-')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, ' ')
    .toUpperCase()
  if (cleaned === 'LOCAL-RAIL-PROTECTION') return cleaned
  const shanghaiMatch = cleaned.match(/^(DG\/TJ)\s*(\d{2})\s*-\s*(\d{1,6})(?:\s*-\s*(\d{4}))?$/)
  if (shanghaiMatch) {
    const [, prefix, area, num, year] = shanghaiMatch
    return year ? `${prefix} ${area}-${num}-${year}` : `${prefix} ${area}-${num}`
  }
  const match = cleaned.match(/^(T\/CECS|CECS|GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JGJ\/T|JGJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|SL\/T|SL|CH\/T|CH|DB\d{2}\/T|DB\d{2})\s*(\d{1,6})(?:\s*-\s*(\d{4}|\d{2}))?(?:\s*\((\d{4})(?:年版)?\))?$/)
  if (!match) return cleaned
  const [, prefix, num, year, revYear] = match
  const base = year ? `${prefix} ${num}-${year}` : `${prefix} ${num}`
  return revYear ? `${base}(${revYear})` : base
}

export function extractStandardCodesFromText(text: string): string[] {
  if (!text) return []
  const normalizedText = text.normalize('NFKC').replace(/[—–−]/g, '-')
  const seen = new Set<string>()
  const out: string[] = []
  let match: RegExpExecArray | null
  STANDARD_CODE_PATTERN.lastIndex = 0
  while ((match = STANDARD_CODE_PATTERN.exec(normalizedText)) !== null) {
    const code = normalizeStandardCode(match[1]!)
    if (!seen.has(code)) {
      seen.add(code)
      out.push(code)
    }
  }
  return out
}

export function extractSectionFromCitation(text: string): string | undefined {
  const normalized = text.normalize('NFKC')
  const zhMatch = normalized.match(/第\s*([0-9]+(?:\.[0-9]+){0,3})\s*[条款表]?/)
  if (zhMatch) return zhMatch[1]
  const enMatch = normalized.match(/(?:section|clause|article|§)\s*([0-9]+(?:\.[0-9]+){0,3})/i)
  if (enMatch) return enMatch[1]
  // Trailing standalone section number after a standard code, e.g. "GB 50911-2013 7.2.1"
  const trailingMatch = normalized.match(/(?:-\d{4}|(?:GB|TB|CJJ|JGJ)(?:\/T)?\s*\d{1,6})\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)\b/i)
  if (trailingMatch) return trailingMatch[1]
  return undefined
}

function tokenizeQuery(input: string): string[] {
  const norm = input.normalize('NFKC').toLowerCase()
  const tokens = new Set<string>()
  for (const code of extractStandardCodesFromText(input)) {
    tokens.add(code.toLowerCase())
    const base = code.replace(/-\d{4}$/, '').toLowerCase()
    tokens.add(base)
  }
  for (const term of norm.match(/[a-z0-9_±√‰%″′./-]+/g) ?? []) {
    if (term.length >= 2) tokens.add(term)
  }
  for (const han of norm.match(/\p{Script=Han}+/gu) ?? []) {
    tokens.add(han)
    const chars = [...han]
    if (chars.length >= 2) {
      for (let size = 2; size <= Math.min(4, chars.length); size++) {
        for (let i = 0; i <= chars.length - size; i++) {
          tokens.add(chars.slice(i, i + size).join(''))
        }
      }
    }
  }
  return [...tokens]
}

function findActiveStandard(codeRaw: string): SurveyStandardMetadata | undefined {
  const normalized = normalizeStandardCode(codeRaw)
  const exact = ACTIVE_SURVEY_STANDARDS.find((s) => normalizeStandardCode(s.code) === normalized)
  if (exact) return exact
  // Match by base code (also tolerate GB 50308 -> GB/T 50308 or CJJ 202 -> CJJ/T 202 when year is omitted)
  const hasExplicitYear = /-(?:\d{4}|\d{2})(?:\(\d{4}\))?$/.test(normalized)
  const baseNormalized = normalized.replace(/-(?:\d{4}|\d{2})(?:\(\d{4}\))?$/, '')
  const byBase = ACTIVE_SURVEY_STANDARDS.find((s) => normalizeStandardCode(s.baseCode) === baseNormalized)
  if (byBase && !hasExplicitYear) return byBase
  if (!hasExplicitYear) {
    const loose = baseNormalized.replace('/T', '')
    return ACTIVE_SURVEY_STANDARDS.find((s) => normalizeStandardCode(s.baseCode).replace('/T', '') === loose)
  }
  return undefined
}

export function findSurveyStandardByTitle(titleRaw: string): {
  active?: SurveyStandardMetadata
  superseded?: SupersededStandardRecord
} {
  const cleaned = titleRaw.normalize('NFKC').trim().replace(/^[《<]|([》>])$/g, '').replace(/\s+/g, '')
  if (!cleaned) return {}
  const active = ACTIVE_SURVEY_STANDARDS.find((s) => s.title.replace(/\s+/g, '') === cleaned)
  if (active) return { active }
  const superseded = SUPERSEDED_SURVEY_STANDARDS.find((s) => s.title.replace(/\s+/g, '') === cleaned)
  if (superseded) return { superseded }
  return {}
}

function findSupersededStandard(codeRaw: string): SupersededStandardRecord | undefined {
  const normalized = normalizeStandardCode(codeRaw)
  return SUPERSEDED_SURVEY_STANDARDS.find(
    (s) =>
      normalizeStandardCode(s.code) === normalized ||
      normalizeStandardCode(s.code).replace('/T', '') === normalized.replace('/T', '')
  )
}

export interface QuerySurveyStandardsParams {
  query?: string
  keywords?: readonly string[]
  code?: string
  category?: SurveyStandardCategory
  mandatoryOnly?: boolean
  limit?: number
}

export interface SurveyStandardQueryMatch extends SurveyStandardClause {
  relevanceScore: number
  canonicalCitation: string
}

export interface QuerySurveyStandardsResult {
  catalogVersion: typeof SURVEY_STANDARDS_CATALOG_VERSION
  query: string
  codeFilter?: string
  categoryFilter?: SurveyStandardCategory
  mandatoryOnly: boolean
  supersededWarning?: {
    queriedCode: string
    supersededBy: string
    replacementTitle: string
    message: string
  }
  totalMatches: number
  matches: SurveyStandardQueryMatch[]
}

export function querySurveyStandards(params: QuerySurveyStandardsParams = {}): QuerySurveyStandardsResult {
  const limit = Math.max(1, Math.min(20, Math.round(params.limit ?? 8)))
  const mandatoryOnly = params.mandatoryOnly === true
  const combinedQuery = [params.query?.trim() ?? '', ...(params.keywords ?? []).map((k) => k.trim())]
    .filter(Boolean)
    .join(' ')

  let supersededWarning: QuerySurveyStandardsResult['supersededWarning']
  let resolvedActiveCode: string | undefined

  const explicitCode = params.code?.trim()
  const codesInQuery = extractStandardCodesFromText(combinedQuery)
  const candidateCode = explicitCode || (codesInQuery.length === 1 ? codesInQuery[0] : undefined)

  if (candidateCode) {
    const superseded = findSupersededStandard(candidateCode)
    if (superseded) {
      supersededWarning = {
        queriedCode: superseded.code,
        supersededBy: superseded.supersededBy,
        replacementTitle: superseded.replacementTitle,
        message: `${superseded.reason} 已自动为您检索现行替代版本 ${superseded.supersededBy}。`
      }
      if (explicitCode) resolvedActiveCode = superseded.supersededBy
    } else if (explicitCode) {
      const active = findActiveStandard(explicitCode)
      if (active) resolvedActiveCode = active.code
      else {
        // Explicit unknown standard code -> never fabricate matches
        return {
          catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
          query: combinedQuery,
          codeFilter: normalizeStandardCode(explicitCode),
          ...(params.category ? { categoryFilter: params.category } : {}),
          mandatoryOnly,
          totalMatches: 0,
          matches: []
        }
      }
    }
  }

  let pool: readonly SurveyStandardClause[] = SURVEY_STANDARD_CLAUSES
  if (resolvedActiveCode) {
    pool = pool.filter((c) => c.code === resolvedActiveCode)
  }
  if (params.category) {
    pool = pool.filter((c) => c.category === params.category)
  }
  if (mandatoryOnly) {
    pool = pool.filter((c) => c.mandatory)
  }

  const tokens = tokenizeQuery(combinedQuery)
  const rawQueryLower = combinedQuery.normalize('NFKC').toLowerCase()
  const sectionHint = extractSectionFromCitation(combinedQuery)

  const scored: SurveyStandardQueryMatch[] = []
  for (const clause of pool) {
    let score = 0
    if (tokens.length === 0) {
      score = resolvedActiveCode || params.category || mandatoryOnly ? 1 : 0
    } else {
      const codeLower = clause.code.toLowerCase()
      const baseLower = clause.baseCode.toLowerCase()
      const titleLower = clause.title.toLowerCase()
      const summaryLower = clause.summary.toLowerCase()
      const sectionLower = clause.section.toLowerCase()

      if (sectionHint && sectionLower === sectionHint.toLowerCase()) score += 12
      if (rawQueryLower && (codeLower === rawQueryLower || baseLower === rawQueryLower)) score += 10

      for (const token of tokens) {
        if (token === sectionLower) score += 8
        if (codeLower === token || baseLower === token) score += 6
        else if (codeLower.includes(token)) score += 3
        if (titleLower.includes(token)) score += 2.5
        for (const kw of clause.keywords) {
          const kwLower = kw.toLowerCase()
          if (kwLower === token) score += 4
          else if (kwLower.includes(token) || (token.length >= 2 && token.includes(kwLower))) score += 2
        }
        if (summaryLower.includes(token)) score += 1.5
      }
    }

    if (score > 0) {
      scored.push({
        ...clause,
        relevanceScore: Number(score.toFixed(2)),
        canonicalCitation: formatCanonicalCitation(clause.title, clause.code, clause.section)
      })
    }
  }

  scored.sort((a, b) => b.relevanceScore - a.relevanceScore || (a.mandatory === b.mandatory ? 0 : a.mandatory ? -1 : 1) || a.id.localeCompare(b.id))

  return {
    catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
    query: combinedQuery,
    ...(explicitCode ? { codeFilter: normalizeStandardCode(explicitCode) } : {}),
    ...(params.category ? { categoryFilter: params.category } : {}),
    mandatoryOnly,
    ...(supersededWarning ? { supersededWarning } : {}),
    totalMatches: scored.length,
    matches: scored.slice(0, limit)
  }
}

export interface VerifyStandardCitationParams {
  code: string
  section?: string
}

export interface VerifyStandardCitationResult {
  catalogVersion: typeof SURVEY_STANDARDS_CATALOG_VERSION
  queriedCode: string
  normalizedCode: string
  queriedSection?: string
  status: 'active' | 'superseded' | 'not_found'
  verified: boolean
  standardFound: boolean
  canonicalCitation?: string
  standard?: SurveyStandardMetadata
  clause?: SurveyStandardClause
  supersededBy?: string
  replacementTitle?: string
  replacementSuggestion?: string
  availableSections?: readonly string[]
  message: string
}

export function formatCanonicalCitation(title: string, code: string, section?: string): string {
  const base = `《${title}》（${code}）`
  if (!section) return base
  if (/^\d/.test(section)) return `${base}第${section}条`
  return `${base}${section}`
}

export function verifyStandardCitation(params: VerifyStandardCitationParams): VerifyStandardCitationResult {
  const queriedCode = params.code.trim()
  const queriedSection = params.section?.trim() || undefined
  const extractedCodes = extractStandardCodesFromText(queriedCode)
  const normalizedCode = normalizeStandardCode(extractedCodes[0] ?? queriedCode)
  const effectiveSection = queriedSection ?? extractSectionFromCitation(queriedCode)

  const superseded = findSupersededStandard(normalizedCode)
  if (superseded) {
    const replacement = findActiveStandard(superseded.supersededBy)
    return {
      catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
      queriedCode,
      normalizedCode: superseded.code,
      ...(effectiveSection ? { queriedSection: effectiveSection } : {}),
      status: 'superseded',
      verified: false,
      standardFound: true,
      supersededBy: superseded.supersededBy,
      replacementTitle: superseded.replacementTitle,
      replacementSuggestion: `请将已废止规范《${superseded.title}》（${superseded.code}）替换为现行有效版本《${superseded.replacementTitle}》（${superseded.supersededBy}）。`,
      ...(replacement ? { standard: replacement } : {}),
      message: superseded.reason
    }
  }

  const active = findActiveStandard(normalizedCode)
  if (!active) {
    return {
      catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
      queriedCode,
      normalizedCode,
      ...(effectiveSection ? { queriedSection: effectiveSection } : {}),
      status: 'not_found',
      verified: false,
      standardFound: false,
      message: `离线测绘与轨交规范库未收录规范编号“${normalizedCode}”。严禁凭记忆编造规范条款，请核查项目本地已解析规范 PDF 或权威标准原文。`
    }
  }

  const clausesForStandard = SURVEY_STANDARD_CLAUSES.filter((c) => c.code === active.code)
  const availableSections = clausesForStandard.map((c) => c.section)

  if (!effectiveSection) {
    return {
      catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
      queriedCode,
      normalizedCode: active.code,
      status: 'active',
      verified: true,
      standardFound: true,
      standard: active,
      canonicalCitation: formatCanonicalCitation(active.title, active.code),
      availableSections,
      message: `已核验现行有效规范：${formatCanonicalCitation(active.title, active.code)}（离线库收录 ${clausesForStandard.length} 条核心条款）。`
    }
  }

  const matchedClause = clausesForStandard.find(
    (c) => c.section.toLowerCase() === effectiveSection.toLowerCase()
  )
  if (!matchedClause) {
    return {
      catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
      queriedCode,
      normalizedCode: active.code,
      queriedSection: effectiveSection,
      status: 'not_found',
      verified: false,
      standardFound: true,
      standard: active,
      availableSections,
      message: `现行规范《${active.title}》（${active.code}）已收录，但离线库未收录第 ${effectiveSection} 条。严禁编造条文内容，请查阅本地规范全文或已收录条款（${availableSections.join('、')}）。`
    }
  }

  return {
    catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
    queriedCode,
    normalizedCode: active.code,
    queriedSection: effectiveSection,
    status: 'active',
    verified: true,
    standardFound: true,
    standard: active,
    clause: matchedClause,
    canonicalCitation: formatCanonicalCitation(active.title, active.code, matchedClause.section),
    availableSections,
    message: `已核验现行规范条款：${formatCanonicalCitation(active.title, active.code, matchedClause.section)} — ${matchedClause.summary}`
  }
}

export interface ListSurveyStandardsResult {
  catalogVersion: typeof SURVEY_STANDARDS_CATALOG_VERSION
  totalStandards: number
  totalClauses: number
  standards: Array<SurveyStandardMetadata & { clauseCount: number; mandatoryClauseCount: number; sections: string[] }>
  supersededStandards: readonly SupersededStandardRecord[]
}

export function listSurveyStandards(): ListSurveyStandardsResult {
  const standards = ACTIVE_SURVEY_STANDARDS.map((meta) => {
    const clauses = SURVEY_STANDARD_CLAUSES.filter((c) => c.code === meta.code)
    return {
      ...meta,
      clauseCount: clauses.length,
      mandatoryClauseCount: clauses.filter((c) => c.mandatory).length,
      sections: clauses.map((c) => c.section)
    }
  })
  return {
    catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
    totalStandards: standards.length,
    totalClauses: SURVEY_STANDARD_CLAUSES.length,
    standards,
    supersededStandards: SUPERSEDED_SURVEY_STANDARDS
  }
}
