import {
  createDesignDocument,
  createDesignElement,
  generateDesignElementId,
  nextZIndex,
  type DesignDocumentV1,
  type DesignElement,
  type DesignPresetPath
} from './design-document'

// ---------------------------------------------------------------------------
// 工程比例尺与坐标网格换算（96 dpi 画布 ↔ 工程米制坐标）
// ---------------------------------------------------------------------------

export const ENGINEERING_SCALE_DENOMINATORS = [100, 200, 500, 1000, 2000] as const
export type EngineeringScaleDenominator = (typeof ENGINEERING_SCALE_DENOMINATORS)[number]

/** 96 dpi 画布下 1 像素对应的纸面毫米数（25.4 mm / 96 px） */
export const CANVAS_MM_PER_PX = 25.4 / 96

/**
 * 计算指定工程比例尺（1:scaleDenominator）下，1 画布像素对应的实景米数。
 * 纸面 1 mm = scaleDenominator / 1000 m，故 1 px = (25.4 / 96) * (scaleDenominator / 1000) m。
 */
export function surveyMetersPerCanvasPixel(scaleDenominator: EngineeringScaleDenominator): number {
  return CANVAS_MM_PER_PX * (scaleDenominator / 1000)
}

/**
 * 为各工程比例尺返回标准主网格间距（实景米数与对应画布像素间距）。
 */
export function engineeringGridSpacing(scaleDenominator: EngineeringScaleDenominator): {
  majorMeters: number
  minorMeters: number
  majorPx: number
  minorPx: number
} {
  const majorMetersByScale: Record<EngineeringScaleDenominator, number> = {
    100: 2,
    200: 5,
    500: 10,
    1000: 20,
    2000: 50
  }
  const majorMeters = majorMetersByScale[scaleDenominator]
  const minorMeters = majorMeters / 2
  const mPerPx = surveyMetersPerCanvasPixel(scaleDenominator)
  const majorPx = majorMeters / mPerPx
  const minorPx = minorMeters / mPerPx
  return { majorMeters, minorMeters, majorPx, minorPx }
}

/**
 * 将画布 SVG 像素坐标（左上原点，y 向下）换算为我国工程测量常用平面坐标系：
 * - X(N)：北向坐标（米），向上为正
 * - Y(E)：东向坐标（米），向右为正
 */
export function canvasPointToSurveyCoords(
  svgX: number,
  svgY: number,
  pageHeight: number,
  scaleDenominator: EngineeringScaleDenominator,
  origin: { northM?: number; eastM?: number } = {}
): { northM: number; eastM: number } {
  const mPerPx = surveyMetersPerCanvasPixel(scaleDenominator)
  const originN = origin.northM ?? 0
  const originE = origin.eastM ?? 0
  return {
    northM: originN + (pageHeight - svgY) * mPerPx,
    eastM: originE + svgX * mPerPx
  }
}

// ---------------------------------------------------------------------------
// 测绘与轨道交通矢量符号库（viewBox="0 0 100 100"）
// ---------------------------------------------------------------------------

export const SURVEY_SYMBOL_CATEGORIES = [
  '控制网标志',
  '变形监测点',
  '轨交结构断面',
  '制图要素'
] as const

export type SurveySymbolCategory = (typeof SURVEY_SYMBOL_CATEGORIES)[number]

export type SurveyDesignSymbolId =
  | 'cp0-gnss'
  | 'cpi-triangulation'
  | 'cpii-traverse'
  | 'cpiii-prism'
  | 'bm-benchmark'
  | 'total-station'
  | 'gyro-edge'
  | 'settlement-point'
  | 'horizontal-point'
  | 'convergence-chord'
  | 'static-level'
  | 'inclinometer'
  | 'axial-force'
  | 'water-level'
  | 'crack-meter'
  | 'shield-tunnel-section'
  | 'box-station-section'
  | 'viaduct-pier-section'
  | 'deep-pit-section'
  | 'north-arrow'
  | 'scale-bar'
  | 'title-block'

export type SurveySymbolPath = {
  /** 归一化至 viewBox="0 0 100 100" 的严格 SVG 路径指令 */
  d: string
  /** 6 位十六进制无 # 颜色；null 表示 fill="none" */
  fill?: string | null
  /** 6 位十六进制无 # 颜色；null 表示 stroke="none" */
  stroke?: string | null
  strokeWidth?: number
  opacity?: number
}

export type SurveyDesignSymbol = {
  id: SurveyDesignSymbolId
  code: string
  nameZh: string
  nameEn: string
  category: SurveySymbolCategory
  viewBox: '0 0 100 100'
  defaultWidth: number
  defaultHeight: number
  defaultFill?: string
  defaultStroke?: string
  keywords: readonly string[]
  paths: readonly SurveySymbolPath[]
}

const CIRCLE = (cx: number, cy: number, r: number): string =>
  `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`

export const SURVEY_DESIGN_SYMBOLS: readonly SurveyDesignSymbol[] = [
  // ======================== 控制网标志 (7) ========================
  {
    id: 'cp0-gnss',
    code: 'CP0',
    nameZh: 'CP0/GNSS 卫星控制点',
    nameEn: 'CP0 / GNSS Satellite Control Point',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: '1D4ED8',
    defaultStroke: '1D4ED8',
    keywords: ['cp0', 'gnss', 'gps', '卫星', '控制点', '框架控制网'],
    paths: [
      { d: 'M 14 14 L 86 14 L 86 86 L 14 86 Z', fill: 'EFF6FF', stroke: '1D4ED8', strokeWidth: 4.5 },
      { d: CIRCLE(50, 50, 22), fill: null, stroke: '1D4ED8', strokeWidth: 4 },
      { d: 'M 50 18 L 50 36 M 50 64 L 50 82 M 18 50 L 36 50 M 64 50 L 82 50', fill: null, stroke: '1D4ED8', strokeWidth: 3.5 },
      { d: CIRCLE(50, 50, 6), fill: '1D4ED8', stroke: null },
      { d: 'M 66 26 A 14 14 0 0 1 74 34 M 72 20 A 22 22 0 0 1 80 28', fill: null, stroke: '0284C7', strokeWidth: 3 }
    ]
  },
  {
    id: 'cpi-triangulation',
    code: 'CPI',
    nameZh: 'CPI/三角控制点（双三角）',
    nameEn: 'CPI Triangulation Monument (Double Triangle)',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: 'DC2626',
    defaultStroke: 'DC2626',
    keywords: ['cpi', '三角点', '三角控制点', '基础控制网', '双三角'],
    paths: [
      { d: 'M 50 10 L 90 82 L 10 82 Z', fill: 'FEF2F2', stroke: 'DC2626', strokeWidth: 4.5 },
      { d: 'M 50 28 L 75 73 L 25 73 Z', fill: null, stroke: 'DC2626', strokeWidth: 3.8 },
      { d: CIRCLE(50, 58, 5.5), fill: 'DC2626', stroke: null }
    ]
  },
  {
    id: 'cpii-traverse',
    code: 'CPII',
    nameZh: 'CPII/精密导线点',
    nameEn: 'CPII Precision Traverse Point',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: '0F766E',
    defaultStroke: '0F766E',
    keywords: ['cpii', '导线点', '精密导线', '线路控制网'],
    paths: [
      { d: CIRCLE(50, 50, 32), fill: 'F0FDFA', stroke: '0F766E', strokeWidth: 4.5 },
      { d: CIRCLE(50, 50, 16), fill: null, stroke: '0F766E', strokeWidth: 3.5 },
      { d: 'M 50 8 L 50 22 M 50 78 L 50 92 M 8 50 L 22 50 M 78 50 L 92 50', fill: null, stroke: '0F766E', strokeWidth: 3.5 },
      { d: CIRCLE(50, 50, 5), fill: '0F766E', stroke: null }
    ]
  },
  {
    id: 'cpiii-prism',
    code: 'CPIII',
    nameZh: 'CPIII 强制对中棱镜标志',
    nameEn: 'CPIII Forced-Centering Prism Target',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: '7C3AED',
    defaultStroke: '7C3AED',
    keywords: ['cpiii', '棱镜', '强制对中', '轨道控制网', 'prism'],
    paths: [
      { d: 'M 18 18 L 82 18 L 82 82 L 18 82 Z', fill: 'F5F3FF', stroke: '7C3AED', strokeWidth: 4 },
      { d: 'M 50 22 L 78 50 L 50 78 L 22 50 Z', fill: 'EDE9FE', stroke: '7C3AED', strokeWidth: 4 },
      { d: 'M 50 22 L 50 78 M 22 50 L 78 50', fill: null, stroke: '7C3AED', strokeWidth: 2.5 },
      { d: CIRCLE(50, 50, 6.5), fill: '7C3AED', stroke: null }
    ]
  },
  {
    id: 'bm-benchmark',
    code: 'BM',
    nameZh: '水准基点 BM',
    nameEn: 'Leveling Benchmark BM',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: 'B45309',
    defaultStroke: 'B45309',
    keywords: ['bm', '水准点', '水准基点', '高程控制', 'benchmark'],
    paths: [
      { d: 'M 14 78 L 86 78', fill: null, stroke: 'B45309', strokeWidth: 5.5 },
      { d: 'M 50 76 L 18 22 L 82 22 Z', fill: 'FFFBEB', stroke: 'B45309', strokeWidth: 4.5 },
      { d: CIRCLE(50, 44, 7), fill: 'B45309', stroke: null },
      { d: 'M 26 88 L 74 88', fill: null, stroke: 'B45309', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'total-station',
    code: 'TS',
    nameZh: '全站仪设站点',
    nameEn: 'Total Station Setup Point',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 58,
    defaultHeight: 58,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['全站仪', '设站点', '测站', 'total station', '仪器'],
    paths: [
      { d: 'M 34 20 L 66 20 L 66 46 L 34 46 Z', fill: 'DBEAFE', stroke: '1E3A5F', strokeWidth: 4 },
      { d: CIRCLE(50, 33, 7), fill: '1E3A5F', stroke: null },
      { d: 'M 22 33 L 34 33 M 66 33 L 82 33', fill: null, stroke: '1E3A5F', strokeWidth: 4 },
      { d: 'M 30 52 L 70 52', fill: null, stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: 'M 38 52 L 18 88 M 50 52 L 50 84 M 62 52 L 82 88', fill: null, stroke: '1E3A5F', strokeWidth: 4 },
      { d: CIRCLE(50, 88, 4.5), fill: 'DC2626', stroke: null }
    ]
  },
  {
    id: 'gyro-edge',
    code: 'GY',
    nameZh: '陀螺定向边标志',
    nameEn: 'Gyro Orientation Edge Marker',
    category: '控制网标志',
    viewBox: '0 0 100 100',
    defaultWidth: 76,
    defaultHeight: 48,
    defaultFill: '0369A1',
    defaultStroke: '0369A1',
    keywords: ['陀螺', '定向边', '方位角', 'gyro', '贯通测量'],
    paths: [
      { d: 'M 10 50 L 90 50', fill: null, stroke: '0369A1', strokeWidth: 5 },
      { d: 'M 10 50 L 24 38 L 24 62 Z', fill: '0369A1', stroke: null },
      { d: 'M 90 50 L 76 38 L 76 62 Z', fill: '0369A1', stroke: null },
      { d: CIRCLE(50, 50, 18), fill: 'F0F9FF', stroke: '0369A1', strokeWidth: 4 },
      { d: 'M 50 24 L 50 76 M 42 36 L 50 24 L 58 36', fill: null, stroke: 'DC2626', strokeWidth: 3.5 }
    ]
  },

  // ======================== 变形监测点 (8) ========================
  {
    id: 'settlement-point',
    code: 'CJ',
    nameZh: '竖向沉降测点',
    nameEn: 'Vertical Settlement Monitoring Point',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 48,
    defaultHeight: 48,
    defaultFill: 'DC2626',
    defaultStroke: 'DC2626',
    keywords: ['沉降', '竖向位移', '水准监测', 'settlement', 'cj', 'dbc'],
    paths: [
      { d: CIRCLE(50, 38, 22), fill: 'FEF2F2', stroke: 'DC2626', strokeWidth: 4.5 },
      { d: 'M 28 38 L 72 38 M 50 16 L 50 60', fill: null, stroke: 'DC2626', strokeWidth: 3.5 },
      { d: 'M 50 60 L 50 88 M 36 74 L 50 90 L 64 74', fill: null, stroke: 'DC2626', strokeWidth: 4.5 }
    ]
  },
  {
    id: 'horizontal-point',
    code: 'WY',
    nameZh: '水平位移测点',
    nameEn: 'Horizontal Displacement Point',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 52,
    defaultHeight: 48,
    defaultFill: '2563EB',
    defaultStroke: '2563EB',
    keywords: ['水平位移', '位移监测', 'horizontal', 'wy', 'qs'],
    paths: [
      { d: CIRCLE(50, 50, 18), fill: 'EFF6FF', stroke: '2563EB', strokeWidth: 4.5 },
      { d: CIRCLE(50, 50, 5), fill: '2563EB', stroke: null },
      { d: 'M 10 50 L 32 50 M 68 50 L 90 50', fill: null, stroke: '2563EB', strokeWidth: 4.5 },
      { d: 'M 20 38 L 8 50 L 20 62 M 80 38 L 92 50 L 80 62', fill: null, stroke: '2563EB', strokeWidth: 4.5 }
    ]
  },
  {
    id: 'convergence-chord',
    code: 'SL',
    nameZh: '净空收敛测线',
    nameEn: 'Tunnel Convergence Chord Line',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 84,
    defaultHeight: 44,
    defaultFill: '059669',
    defaultStroke: '059669',
    keywords: ['净空收敛', '收敛测线', '水平收敛', 'convergence', 'sl'],
    paths: [
      { d: 'M 18 50 L 82 50', fill: null, stroke: '059669', strokeWidth: 4 },
      { d: 'M 32 38 L 20 50 L 32 62 M 68 38 L 80 50 L 68 62', fill: null, stroke: '059669', strokeWidth: 4 },
      { d: CIRCLE(14, 50, 8), fill: 'ECFDF5', stroke: '059669', strokeWidth: 4 },
      { d: CIRCLE(86, 50, 8), fill: 'ECFDF5', stroke: '059669', strokeWidth: 4 }
    ]
  },
  {
    id: 'static-level',
    code: 'JL',
    nameZh: '静力水准仪',
    nameEn: 'Hydrostatic Leveling Sensor',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 68,
    defaultHeight: 52,
    defaultFill: '0284C7',
    defaultStroke: '0284C7',
    keywords: ['静力水准', '自动沉降', '华桓', 'static level', 'jl'],
    paths: [
      { d: 'M 14 26 L 38 26 L 38 68 L 14 68 Z', fill: 'E0F2FE', stroke: '0284C7', strokeWidth: 4 },
      { d: 'M 62 26 L 86 26 L 86 68 L 62 68 Z', fill: 'E0F2FE', stroke: '0284C7', strokeWidth: 4 },
      { d: 'M 14 48 L 38 48 M 62 48 L 86 48', fill: null, stroke: '0369A1', strokeWidth: 3.5 },
      { d: 'M 26 68 L 26 82 L 74 82 L 74 68', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 26 16 L 26 26 M 74 16 L 74 26', fill: null, stroke: '0284C7', strokeWidth: 4 }
    ]
  },
  {
    id: 'inclinometer',
    code: 'CX',
    nameZh: '深层测斜孔 CX',
    nameEn: 'Deep Inclinometer Borehole CX',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 50,
    defaultHeight: 50,
    defaultFill: 'EA580C',
    defaultStroke: 'EA580C',
    keywords: ['测斜', '深层水平位移', '测斜管', 'inclinometer', 'cx'],
    paths: [
      { d: CIRCLE(50, 50, 34), fill: 'FFF7ED', stroke: 'EA580C', strokeWidth: 4.5 },
      { d: CIRCLE(50, 50, 22), fill: null, stroke: 'EA580C', strokeWidth: 3 },
      { d: 'M 45 14 L 55 14 L 55 28 L 45 28 Z', fill: 'EA580C', stroke: null },
      { d: 'M 45 72 L 55 72 L 55 86 L 45 86 Z', fill: 'EA580C', stroke: null },
      { d: 'M 14 45 L 28 45 L 28 55 L 14 55 Z', fill: 'EA580C', stroke: null },
      { d: 'M 72 45 L 86 45 L 86 55 L 72 55 Z', fill: 'EA580C', stroke: null },
      { d: CIRCLE(50, 50, 5), fill: 'EA580C', stroke: null }
    ]
  },
  {
    id: 'axial-force',
    code: 'ZL',
    nameZh: '支撑轴力计 ZL',
    nameEn: 'Strut Axial Force Gauge ZL',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 68,
    defaultHeight: 46,
    defaultFill: '9333EA',
    defaultStroke: '9333EA',
    keywords: ['轴力', '支撑轴力', '内支撑', 'axial force', 'zl'],
    paths: [
      { d: 'M 8 34 L 92 34 M 8 66 L 92 66', fill: null, stroke: '9333EA', strokeWidth: 4 },
      { d: CIRCLE(50, 50, 16), fill: 'FAF5FF', stroke: '9333EA', strokeWidth: 4 },
      { d: 'M 12 50 L 32 50 M 22 42 L 32 50 L 22 58', fill: null, stroke: '9333EA', strokeWidth: 3.8 },
      { d: 'M 88 50 L 68 50 M 78 42 L 68 50 L 78 58', fill: null, stroke: '9333EA', strokeWidth: 3.8 }
    ]
  },
  {
    id: 'water-level',
    code: 'SW',
    nameZh: '地下水位观测孔 SW',
    nameEn: 'Groundwater Observation Well SW',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 52,
    defaultHeight: 56,
    defaultFill: '0284C7',
    defaultStroke: '0284C7',
    keywords: ['水位', '地下水位', '降水', 'water level', 'sw'],
    paths: [
      { d: 'M 32 12 L 32 88 M 68 12 L 68 88', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 22 12 L 78 12', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 50 56 L 36 36 L 64 36 Z', fill: 'BAE6FD', stroke: '0284C7', strokeWidth: 3.8 },
      { d: 'M 24 62 L 76 62 M 34 72 L 66 72 M 42 82 L 58 82', fill: null, stroke: '0284C7', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'crack-meter',
    code: 'LF',
    nameZh: '裂缝观测点 LF',
    nameEn: 'Structural Crack Meter LF',
    category: '变形监测点',
    viewBox: '0 0 100 100',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: 'BE123C',
    defaultStroke: 'BE123C',
    keywords: ['裂缝', '裂缝计', '结构裂缝', 'crack', 'lf'],
    paths: [
      { d: 'M 54 10 L 44 30 L 58 46 L 42 66 L 52 90', fill: null, stroke: 'BE123C', strokeWidth: 4.5 },
      { d: 'M 18 42 L 82 42 L 82 58 L 18 58 Z', fill: 'FFF1F2', stroke: 'BE123C', strokeWidth: 3.8 },
      { d: 'M 30 42 L 30 58 M 70 42 L 70 58', fill: null, stroke: 'BE123C', strokeWidth: 3.5 }
    ]
  },

  // ======================== 轨交结构断面 (4) ========================
  {
    id: 'shield-tunnel-section',
    code: 'DT',
    nameZh: '单圆盾构隧道标准断面',
    nameEn: 'Single-Circular Shield Tunnel Cross-Section',
    category: '轨交结构断面',
    viewBox: '0 0 100 100',
    defaultWidth: 160,
    defaultHeight: 160,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['盾构', '隧道断面', '管片', '道床', 'shield tunnel'],
    paths: [
      { d: CIRCLE(50, 50, 44), fill: 'F1F5F9', stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: CIRCLE(50, 50, 36), fill: 'FFFFFF', stroke: '334155', strokeWidth: 3.5 },
      { d: 'M 50 6 L 50 14 M 88 28 L 81 32 M 88 72 L 81 68 M 12 28 L 19 32 M 12 72 L 19 68 M 50 86 L 50 94', fill: null, stroke: '64748B', strokeWidth: 2.5 },
      { d: 'M 20 68 L 80 68 L 72 80 L 28 80 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 36 60 L 42 60 L 42 68 L 36 68 Z M 58 60 L 64 60 L 64 68 L 58 68 Z', fill: '0F172A', stroke: null },
      { d: 'M 50 14 L 50 68 M 14 50 L 86 50', fill: null, stroke: '94A3B8', strokeWidth: 1.8 }
    ]
  },
  {
    id: 'box-station-section',
    code: 'CZ',
    nameZh: '地下明挖车站矩形断面',
    nameEn: 'Cut-and-Cover Box Station Section',
    category: '轨交结构断面',
    viewBox: '0 0 100 100',
    defaultWidth: 200,
    defaultHeight: 130,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['地铁车站', '明挖车站', '矩形框架', '站厅', '站台', 'station'],
    paths: [
      { d: 'M 8 16 L 92 16 L 92 86 L 8 86 Z', fill: 'F8FAFC', stroke: '1E3A5F', strokeWidth: 5 },
      { d: 'M 14 22 L 86 22 L 86 80 L 14 80 Z', fill: 'FFFFFF', stroke: '475569', strokeWidth: 2.5 },
      { d: 'M 14 50 L 86 50', fill: null, stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: 'M 38 22 L 38 80 M 62 22 L 62 80', fill: null, stroke: '334155', strokeWidth: 3.5 },
      { d: 'M 38 72 L 62 72 L 62 80 L 38 80 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 2.5 },
      { d: 'M 20 74 L 24 74 L 24 80 L 20 80 Z M 28 74 L 32 74 L 32 80 L 28 80 Z M 68 74 L 72 74 L 72 80 L 68 80 Z M 76 74 L 80 74 L 80 80 L 76 80 Z', fill: '0F172A', stroke: null }
    ]
  },
  {
    id: 'viaduct-pier-section',
    code: 'GJ',
    nameZh: '高架桥梁墩台断面',
    nameEn: 'Elevated Viaduct Box Girder & Pier Section',
    category: '轨交结构断面',
    viewBox: '0 0 100 100',
    defaultWidth: 180,
    defaultHeight: 150,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['高架', '桥墩', '箱梁', '桥梁', '承台', 'viaduct', 'pier'],
    paths: [
      { d: 'M 8 18 L 92 18 L 84 34 L 16 34 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 4 },
      { d: 'M 26 22 L 74 22 L 70 30 L 30 30 Z', fill: 'FFFFFF', stroke: '475569', strokeWidth: 2 },
      { d: 'M 28 34 L 36 34 L 36 39 L 28 39 Z M 64 34 L 72 34 L 72 39 L 64 39 Z', fill: '334155', stroke: null },
      { d: 'M 22 39 L 78 39 L 62 49 L 38 49 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 40 49 L 60 49 L 60 76 L 40 76 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 24 76 L 76 76 L 76 86 L 24 86 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 32 86 L 32 96 M 50 86 L 50 96 M 68 86 L 68 96', fill: null, stroke: '475569', strokeWidth: 4 }
    ]
  },
  {
    id: 'deep-pit-section',
    code: 'JK',
    nameZh: '深基坑围护支护断面',
    nameEn: 'Deep Excavation Pit Support Section',
    category: '轨交结构断面',
    viewBox: '0 0 100 100',
    defaultWidth: 190,
    defaultHeight: 140,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['基坑', '围护结构', '地连墙', '支撑', 'deep pit', 'excavation'],
    paths: [
      { d: 'M 4 22 L 22 22 M 78 22 L 96 22', fill: null, stroke: '475569', strokeWidth: 4 },
      { d: 'M 18 22 L 24 22 L 24 92 L 18 92 Z M 76 22 L 82 22 L 82 92 L 76 92 Z', fill: '94A3B8', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 24 34 L 76 34 M 24 52 L 76 52', fill: null, stroke: '9333EA', strokeWidth: 4.5 },
      { d: 'M 24 72 L 76 72 L 76 80 L 24 80 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 10 22 L 6 28 M 16 22 L 12 28 M 84 22 L 88 28 M 90 22 L 94 28', fill: null, stroke: '64748B', strokeWidth: 2.5 }
    ]
  },

  // ======================== 制图要素 (3) ========================
  {
    id: 'north-arrow',
    code: 'N',
    nameZh: '指北针',
    nameEn: 'North Arrow',
    category: '制图要素',
    viewBox: '0 0 100 100',
    defaultWidth: 56,
    defaultHeight: 72,
    defaultFill: '0F172A',
    defaultStroke: '0F172A',
    keywords: ['指北针', '方向', '正北', 'north', 'compass'],
    paths: [
      { d: 'M 50 10 L 30 78 L 50 64 Z', fill: '0F172A', stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 50 10 L 70 78 L 50 64 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 42 94 L 42 80 L 58 94 L 58 80', fill: null, stroke: '0F172A', strokeWidth: 4 }
    ]
  },
  {
    id: 'scale-bar',
    code: 'SC',
    nameZh: '工程图比例尺',
    nameEn: 'Engineering Scale Bar',
    category: '制图要素',
    viewBox: '0 0 100 100',
    defaultWidth: 160,
    defaultHeight: 42,
    defaultFill: '0F172A',
    defaultStroke: '0F172A',
    keywords: ['比例尺', '图解比例尺', 'scale bar', '制图'],
    paths: [
      { d: 'M 6 42 L 94 42 L 94 64 L 6 64 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 3.5 },
      { d: 'M 6 42 L 28 42 L 28 64 L 6 64 Z M 50 42 L 72 42 L 72 64 L 50 64 Z', fill: '0F172A', stroke: null },
      { d: 'M 6 30 L 6 42 M 28 34 L 28 42 M 50 30 L 50 42 M 72 34 L 72 42 M 94 30 L 94 42', fill: null, stroke: '0F172A', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'title-block',
    code: 'TB',
    nameZh: '标准测绘工程图签框',
    nameEn: 'Standard Survey Engineering Title Block',
    category: '制图要素',
    viewBox: '0 0 100 100',
    defaultWidth: 300,
    defaultHeight: 112,
    defaultFill: 'FFFFFF',
    defaultStroke: '0F172A',
    keywords: ['图签', '标题栏', '工程图框', 'title block', '审定'],
    paths: [
      { d: 'M 4 10 L 96 10 L 96 90 L 4 90 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 4 },
      { d: 'M 4 36 L 96 36 M 4 62 L 96 62', fill: null, stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 54 36 L 54 90 M 75 62 L 75 90 M 28 62 L 28 90', fill: null, stroke: '0F172A', strokeWidth: 2.5 }
    ]
  }
]

const SYMBOL_BY_ID = new Map<SurveyDesignSymbolId, SurveyDesignSymbol>(
  SURVEY_DESIGN_SYMBOLS.map((symbol) => [symbol.id, symbol])
)

export function getSurveyDesignSymbol(id: SurveyDesignSymbolId): SurveyDesignSymbol {
  const found = SYMBOL_BY_ID.get(id)
  if (!found) {
    throw new Error(`Unknown survey design symbol: ${id}`)
  }
  return found
}

/**
 * 将 viewBox="0 0 100 100" 的规范化 SVG 路径缩放至 Design preset 坐标系（200 × 150），
 * 以便 DesignElementRenderer、design-svg-serializer 和 kun/survey-design-export
 * 共享同一套 translate(x,y) scale(w/200, h/150) 渲染契约。
 */
export function scaleNormalizedPathToPresetSpace(
  pathData: string,
  scaleX = 2,
  scaleY = 1.5
): string {
  const tokens = pathData.match(/[AaCcHhLlMmQqSsTtVvZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!tokens || tokens.length === 0) return pathData
  const fmt = (n: number): string => String(Number(n.toFixed(2)))
  const out: string[] = []
  let i = 0
  let cmd = ''

  while (i < tokens.length) {
    const token = tokens[i]!
    if (/^[A-Za-z]$/.test(token)) {
      cmd = token
      out.push(cmd)
      i += 1
      if (cmd === 'Z' || cmd === 'z') continue
    }
    const upper = cmd.toUpperCase()
    const num = (): number => Number.parseFloat(tokens[i++] ?? '0')
    switch (upper) {
      case 'M':
      case 'L':
      case 'T':
        out.push(fmt(num() * scaleX), fmt(num() * scaleY))
        break
      case 'H':
        out.push(fmt(num() * scaleX))
        break
      case 'V':
        out.push(fmt(num() * scaleY))
        break
      case 'C':
        out.push(
          fmt(num() * scaleX), fmt(num() * scaleY),
          fmt(num() * scaleX), fmt(num() * scaleY),
          fmt(num() * scaleX), fmt(num() * scaleY)
        )
        break
      case 'S':
      case 'Q':
        out.push(
          fmt(num() * scaleX), fmt(num() * scaleY),
          fmt(num() * scaleX), fmt(num() * scaleY)
        )
        break
      case 'A': {
        const rx = num() * scaleX
        const ry = num() * scaleY
        const rot = num()
        const largeArc = num()
        const sweep = num()
        const x = num() * scaleX
        const y = num() * scaleY
        out.push(fmt(rx), fmt(ry), fmt(rot), String(largeArc ? 1 : 0), String(sweep ? 1 : 0), fmt(x), fmt(y))
        break
      }
      default:
        i += 1
        break
    }
  }
  return out.join(' ')
}

export function createSurveySymbolElement(
  symbolOrId: SurveyDesignSymbolId | SurveyDesignSymbol,
  options: {
    x: number
    y: number
    w?: number
    h?: number
    zIndex?: number
    name?: string
    fill?: string
    stroke?: string
    rotation?: number
  }
): DesignElement {
  const symbol = typeof symbolOrId === 'string' ? getSurveyDesignSymbol(symbolOrId) : symbolOrId
  const w = Math.max(8, Math.round(options.w ?? symbol.defaultWidth))
  const h = Math.max(8, Math.round(options.h ?? symbol.defaultHeight))
  const strokeScale = 1.75

  const presetPaths: DesignPresetPath[] = symbol.paths.map((p) => {
    const scaled: DesignPresetPath = {
      d: scaleNormalizedPathToPresetSpace(p.d, 2, 1.5)
    }
    if (p.fill !== undefined) scaled.fill = p.fill
    if (p.stroke !== undefined) scaled.stroke = p.stroke
    if (p.strokeWidth !== undefined) {
      scaled.strokeWidth = Number((p.strokeWidth * strokeScale).toFixed(2))
    }
    if (p.opacity !== undefined) scaled.opacity = p.opacity
    return scaled
  })

  return createDesignElement('preset', {
    id: generateDesignElementId(),
    presetName: `survey:${symbol.id}`,
    name: options.name ?? symbol.nameZh,
    x: Math.round(options.x),
    y: Math.round(options.y),
    w,
    h,
    rotation: options.rotation ?? 0,
    fill: options.fill ?? symbol.defaultFill ?? '1E3A5F',
    ...(options.stroke ?? symbol.defaultStroke ? { stroke: options.stroke ?? symbol.defaultStroke } : {}),
    pathData: presetPaths[0]?.d ?? 'M 0 0 L 200 0 L 200 150 L 0 150 Z',
    presetPaths,
    zIndex: options.zIndex ?? 0
  })
}

// ---------------------------------------------------------------------------
// 内部绘图图元构造器（全部严格通过 validateDesignDocumentStructure & surveyDesignSvg）
// ---------------------------------------------------------------------------

function makeVectorSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  style: { stroke: string; strokeWidth?: number; opacity?: number; name?: string; zIndex: number }
): DesignElement {
  const rx1 = Number(x1.toFixed(1))
  const ry1 = Number(y1.toFixed(1))
  const rx2 = Number(x2.toFixed(1))
  const ry2 = Number(y2.toFixed(1))
  const minX = Math.min(rx1, rx2)
  const minY = Math.min(ry1, ry2)
  return createDesignElement('path', {
    id: generateDesignElementId(),
    x: minX,
    y: minY,
    w: Math.max(1, Math.abs(rx2 - rx1)),
    h: Math.max(1, Math.abs(ry2 - ry1)),
    pathData: `M ${rx1} ${ry1} L ${rx2} ${ry2}`,
    fill: undefined,
    stroke: style.stroke,
    strokeWidth: style.strokeWidth ?? 1.5,
    ...(style.opacity !== undefined ? { opacity: style.opacity } : {}),
    ...(style.name ? { name: style.name } : {}),
    zIndex: style.zIndex
  })
}

function makeLabel(
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  options: {
    fontSize?: number
    fontWeight?: string
    fill?: string
    textAlign?: 'left' | 'center' | 'right'
    name?: string
    zIndex: number
  }
): DesignElement {
  return createDesignElement('text', {
    id: generateDesignElementId(),
    x: Math.round(x),
    y: Math.round(y),
    w: Math.max(20, Math.round(w)),
    h: Math.max(16, Math.round(h)),
    text,
    fontSize: options.fontSize ?? 13,
    fontWeight: options.fontWeight ?? 'normal',
    fill: options.fill ?? '0F172A',
    textAlign: options.textAlign ?? 'left',
    ...(options.name ? { name: options.name } : {}),
    zIndex: options.zIndex
  })
}

function appendFrameAndTitleBlock(
  elements: DesignElement[],
  pageWidth: number,
  pageHeight: number,
  info: {
    title: string
    subtitle: string
    scaleLabel: string
    coordNote: string
    drawingCode: string
  }
): void {
  const push = (el: DesignElement): void => {
    el.zIndex = nextZIndex(elements)
    elements.push(el)
  }

  // 外图框 & 内图框
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '外图框',
    x: 20,
    y: 20,
    w: pageWidth - 40,
    h: pageHeight - 40,
    fill: undefined,
    stroke: '0F172A',
    strokeWidth: 2.5
  }))
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '内图框',
    x: 28,
    y: 28,
    w: pageWidth - 56,
    h: pageHeight - 56,
    fill: undefined,
    stroke: '334155',
    strokeWidth: 1
  }))

  // 顶部图名栏
  push(makeLabel(info.title, 44, 34, pageWidth - 260, 28, {
    fontSize: 20,
    fontWeight: 'bold',
    fill: '0F172A',
    name: '图名',
    zIndex: 0
  }))
  push(makeLabel(info.subtitle, 44, 62, pageWidth - 260, 20, {
    fontSize: 12,
    fill: '475569',
    name: '副标题',
    zIndex: 0
  }))

  // 指北针（右上角）
  push(createSurveySymbolElement('north-arrow', {
    x: pageWidth - 96,
    y: 42,
    w: 44,
    h: 58,
    name: '指北针'
  }))

  // 比例尺（左下角）
  push(createSurveySymbolElement('scale-bar', {
    x: 44,
    y: pageHeight - 86,
    w: 150,
    h: 34,
    name: '比例尺'
  }))
  push(makeLabel(`比例尺 ${info.scaleLabel}`, 44, pageHeight - 50, 180, 18, {
    fontSize: 12,
    fontWeight: 'bold',
    fill: '1E293B',
    name: '比例尺标注',
    zIndex: 0
  }))

  // 标准测绘工程图签框（右下角）
  const tbW = 340
  const tbH = 108
  const tbX = pageWidth - 36 - tbW
  const tbY = pageHeight - 36 - tbH
  push(createSurveySymbolElement('title-block', {
    x: tbX,
    y: tbY,
    w: tbW,
    h: tbH,
    name: '工程图签框'
  }))
  push(makeLabel(info.title, tbX + 18, tbY + 14, tbW - 36, 22, {
    fontSize: 13,
    fontWeight: 'bold',
    fill: '0F172A',
    name: '图签图名',
    zIndex: 0
  }))
  push(makeLabel(info.coordNote, tbX + 18, tbY + 44, 165, 18, {
    fontSize: 10.5,
    fill: '334155',
    name: '图签基准',
    zIndex: 0
  }))
  push(makeLabel(`比例：${info.scaleLabel}`, tbX + 194, tbY + 44, 130, 18, {
    fontSize: 10.5,
    fill: '334155',
    name: '图签比例',
    zIndex: 0
  }))
  push(makeLabel('制图：___', tbX + 18, tbY + 74, 80, 18, {
    fontSize: 10.5,
    fill: '475569',
    name: '图签制图',
    zIndex: 0
  }))
  push(makeLabel('复核：___', tbX + 104, tbY + 74, 80, 18, {
    fontSize: 10.5,
    fill: '475569',
    name: '图签复核',
    zIndex: 0
  }))
  push(makeLabel(`图号：${info.drawingCode}`, tbX + 194, tbY + 74, 130, 18, {
    fontSize: 10.5,
    fill: '475569',
    name: '图签图号',
    zIndex: 0
  }))
}

// ---------------------------------------------------------------------------
// 3 个参数化测绘工程示意草图生成器（均返回合法 DesignDocumentV1）
// ---------------------------------------------------------------------------

export type ControlNetworkPointInput = {
  id: string
  /** 工程东坐标 Y(E) 或局部 X（米） */
  x: number
  /** 工程北坐标 X(N) 或局部 Y（米） */
  y: number
  kind?: 'cp0' | 'cpi' | 'cpii' | 'cpiii' | 'bm' | 'ts'
  label?: string
}

export type ControlNetworkEdgeInput = {
  from: string
  to: string
  kind?: 'baseline' | 'traverse' | 'gyro'
  distanceM?: number
}

export type ControlNetworkSchematicParams = {
  title?: string
  scale?: string | number
  points?: readonly ControlNetworkPointInput[]
  edges?: readonly ControlNetworkEdgeInput[]
}

const DEFAULT_CONTROL_POINTS: readonly ControlNetworkPointInput[] = [
  { id: 'CP0-01', x: 0, y: 120, kind: 'cp0', label: 'CP0-01' },
  { id: 'CPI-01', x: 180, y: 210, kind: 'cpi', label: 'CPI-01' },
  { id: 'CPI-02', x: 420, y: 190, kind: 'cpi', label: 'CPI-02' },
  { id: 'CPII-01', x: 140, y: 40, kind: 'cpii', label: 'CPII-01' },
  { id: 'CPII-02', x: 310, y: 75, kind: 'cpii', label: 'CPII-02' },
  { id: 'CPII-03', x: 510, y: 55, kind: 'cpii', label: 'CPII-03' },
  { id: 'BM-01', x: 250, y: -20, kind: 'bm', label: 'BM-01' }
]

const DEFAULT_CONTROL_EDGES: readonly ControlNetworkEdgeInput[] = [
  { from: 'CP0-01', to: 'CPI-01', kind: 'baseline' },
  { from: 'CPI-01', to: 'CPI-02', kind: 'gyro' },
  { from: 'CP0-01', to: 'CPII-01', kind: 'traverse' },
  { from: 'CPI-01', to: 'CPII-01', kind: 'traverse' },
  { from: 'CPI-01', to: 'CPII-02', kind: 'traverse' },
  { from: 'CPII-01', to: 'CPII-02', kind: 'traverse' },
  { from: 'CPII-02', to: 'CPI-02', kind: 'traverse' },
  { from: 'CPII-02', to: 'CPII-03', kind: 'traverse' },
  { from: 'CPI-02', to: 'CPII-03', kind: 'baseline' },
  { from: 'CPII-01', to: 'BM-01', kind: 'traverse' },
  { from: 'CPII-02', to: 'BM-01', kind: 'traverse' }
]

function formatScaleLabel(scale: string | number | undefined, fallback: string): string {
  if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) {
    return `1:${Math.round(scale)}`
  }
  if (typeof scale === 'string' && scale.trim()) {
    return scale.trim().startsWith('1:') ? scale.trim() : `1:${scale.trim()}`
  }
  return fallback
}

function symbolIdForControlKind(kind: ControlNetworkPointInput['kind']): SurveyDesignSymbolId {
  switch (kind) {
    case 'cp0':
      return 'cp0-gnss'
    case 'cpi':
      return 'cpi-triangulation'
    case 'cpiii':
      return 'cpiii-prism'
    case 'bm':
      return 'bm-benchmark'
    case 'ts':
      return 'total-station'
    case 'cpii':
    default:
      return 'cpii-traverse'
  }
}

export function createControlNetworkSchematicDoc(
  params: ControlNetworkSchematicParams = {}
): DesignDocumentV1 {
  const title = params.title?.trim() || '城市轨道交通精密控制网布设示意图'
  const scaleLabel = formatScaleLabel(params.scale, '1:1000')
  const points = params.points && params.points.length > 0 ? params.points : DEFAULT_CONTROL_POINTS
  const edges = params.edges && params.edges.length > 0 ? params.edges : DEFAULT_CONTROL_EDGES

  const doc = createDesignDocument({
    name: `${title} ${scaleLabel}`,
    format: 'ppt169'
  })
  const page = doc.pages[0]!
  page.name = `控制网布设图_${scaleLabel.replace(':', '_')}`
  const elements: DesignElement[] = []
  const push = (el: DesignElement): void => {
    el.zIndex = nextZIndex(elements)
    elements.push(el)
  }

  // 绘图区边界
  const plotLeft = 72
  const plotTop = 104
  const plotRight = page.width - 260
  const plotBottom = page.height - 156
  const plotW = plotRight - plotLeft
  const plotH = plotBottom - plotTop

  // 背景坐标网
  const gridCols = 5
  const gridRows = 4
  for (let c = 0; c <= gridCols; c += 1) {
    const gx = plotLeft + (plotW * c) / gridCols
    push(makeVectorSegment(gx, plotTop, gx, plotBottom, {
      stroke: 'CBD5E1',
      strokeWidth: 0.8,
      name: `纵网格线-${c}`,
      zIndex: 0
    }))
  }
  for (let r = 0; r <= gridRows; r += 1) {
    const gy = plotTop + (plotH * r) / gridRows
    push(makeVectorSegment(plotLeft, gy, plotRight, gy, {
      stroke: 'CBD5E1',
      strokeWidth: 0.8,
      name: `横网格线-${r}`,
      zIndex: 0
    }))
  }

  // 将输入控制点坐标映射到绘图区
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(maxX - minX, 1)
  const spanY = Math.max(maxY - minY, 1)
  const innerPad = 48
  const uniformScale = Math.min(
    (plotW - innerPad * 2) / spanX,
    (plotH - innerPad * 2) / spanY
  )
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  const centerX = plotLeft + plotW / 2
  const centerY = plotTop + plotH / 2

  const projected = new Map<string, { px: number; py: number; raw: ControlNetworkPointInput }>()
  for (const pt of points) {
    projected.set(pt.id, {
      px: centerX + (pt.x - midX) * uniformScale,
      py: centerY - (pt.y - midY) * uniformScale,
      raw: pt
    })
  }

  // 绘制边线与边长注记
  for (const edge of edges) {
    const from = projected.get(edge.from)
    const to = projected.get(edge.to)
    if (!from || !to) continue
    const stroke =
      edge.kind === 'gyro'
        ? 'DC2626'
        : edge.kind === 'baseline'
          ? '1D4ED8'
          : '0F766E'
    const strokeWidth = edge.kind === 'gyro' ? 2.6 : edge.kind === 'baseline' ? 2.2 : 1.6
    push(makeVectorSegment(from.px, from.py, to.px, to.py, {
      stroke,
      strokeWidth,
      name: `网边 ${edge.from}-${edge.to}`,
      zIndex: 0
    }))
    const dist =
      edge.distanceM ??
      Math.hypot(to.raw.x - from.raw.x, to.raw.y - from.raw.y)
    const mx = (from.px + to.px) / 2
    const my = (from.py + to.py) / 2
    push(makeLabel(`${dist.toFixed(1)}m`, mx - 24, my - 16, 68, 16, {
      fontSize: 10.5,
      fill: stroke,
      textAlign: 'center',
      name: `边长 ${edge.from}-${edge.to}`,
      zIndex: 0
    }))
    if (edge.kind === 'gyro') {
      push(createSurveySymbolElement('gyro-edge', {
        x: mx - 18,
        y: my - 12,
        w: 36,
        h: 24,
        name: `陀螺定向边 ${edge.from}-${edge.to}`
      }))
    }
  }

  // 绘制控制点矢量标志与点号注记
  for (const pt of points) {
    const pos = projected.get(pt.id)
    if (!pos) continue
    const symbolId = symbolIdForControlKind(pt.kind)
    const size = pt.kind === 'cp0' || pt.kind === 'cpi' ? 34 : 28
    push(createSurveySymbolElement(symbolId, {
      x: pos.px - size / 2,
      y: pos.py - size / 2,
      w: size,
      h: size,
      name: pt.label ?? pt.id
    }))
    push(makeLabel(pt.label ?? pt.id, pos.px + size / 2 + 4, pos.py - 10, 96, 18, {
      fontSize: 11.5,
      fontWeight: 'bold',
      fill: '0F172A',
      name: `点号 ${pt.id}`,
      zIndex: 0
    }))
  }

  // 右侧图例栏
  const legendX = page.width - 232
  const legendY = 120
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '图例框',
    x: legendX,
    y: legendY,
    w: 192,
    h: 224,
    fill: 'F8FAFC',
    stroke: '94A3B8',
    strokeWidth: 1.2
  }))
  push(makeLabel('图 例', legendX + 12, legendY + 10, 168, 20, {
    fontSize: 13,
    fontWeight: 'bold',
    fill: '0F172A',
    textAlign: 'center',
    name: '图例标题',
    zIndex: 0
  }))
  const legendItems: Array<{ symbol: SurveyDesignSymbolId; label: string }> = [
    { symbol: 'cp0-gnss', label: 'CP0/GNSS 控制点' },
    { symbol: 'cpi-triangulation', label: 'CPI 三角控制点' },
    { symbol: 'cpii-traverse', label: 'CPII 精密导线点' },
    { symbol: 'bm-benchmark', label: '水准基点 BM' },
    { symbol: 'gyro-edge', label: '陀螺定向边' }
  ]
  legendItems.forEach((item, index) => {
    const rowY = legendY + 40 + index * 34
    push(createSurveySymbolElement(item.symbol, {
      x: legendX + 14,
      y: rowY,
      w: 24,
      h: 24,
      name: `图例-${item.label}`
    }))
    push(makeLabel(item.label, legendX + 46, rowY + 3, 136, 18, {
      fontSize: 11.5,
      fill: '1E293B',
      name: `图例文字-${item.label}`,
      zIndex: 0
    }))
  })

  appendFrameAndTitleBlock(elements, page.width, page.height, {
    title,
    subtitle: `共布设控制点 ${points.length} 座、观测边 ${edges.length} 条 · 坐标系统与精度指标应以实测平差成果为准`,
    scaleLabel,
    coordNote: '基准：城市独立坐标系 / 1985高程',
    drawingCode: 'RW-CTRL-01'
  })

  page.elements = elements
  return doc
}

export type MonitoringLayoutItemInput = {
  code: string
  kind:
    | 'settlement'
    | 'horizontal'
    | 'convergence'
    | 'static-level'
    | 'inclinometer'
    | 'axial-force'
    | 'water-level'
    | 'crack'
  /** 相对布点区横向比例 0..1 */
  xRatio?: number
  /** 相对布点区纵向比例 0..1 */
  yRatio?: number
  label?: string
}

export type MonitoringLayoutSchematicParams = {
  title?: string
  scale?: string | number
  tunnelName?: string
  clearanceM?: number
  items?: readonly MonitoringLayoutItemInput[]
}

const DEFAULT_MONITORING_ITEMS: readonly MonitoringLayoutItemInput[] = [
  { code: 'CJ-01', kind: 'settlement', xRatio: 0.22, yRatio: 0.25 },
  { code: 'CJ-02', kind: 'settlement', xRatio: 0.45, yRatio: 0.25 },
  { code: 'CJ-03', kind: 'settlement', xRatio: 0.68, yRatio: 0.25 },
  { code: 'JL-01', kind: 'static-level', xRatio: 0.34, yRatio: 0.20 },
  { code: 'JL-02', kind: 'static-level', xRatio: 0.56, yRatio: 0.20 },
  { code: 'CX-01', kind: 'inclinometer', xRatio: 0.34, yRatio: 0.56 },
  { code: 'CX-02', kind: 'inclinometer', xRatio: 0.62, yRatio: 0.56 },
  { code: 'WY-01', kind: 'horizontal', xRatio: 0.48, yRatio: 0.56 },
  { code: 'ZL-01', kind: 'axial-force', xRatio: 0.48, yRatio: 0.72 },
  { code: 'SW-01', kind: 'water-level', xRatio: 0.78, yRatio: 0.66 }
]

function symbolIdForMonitoringKind(kind: MonitoringLayoutItemInput['kind']): SurveyDesignSymbolId {
  switch (kind) {
    case 'settlement':
      return 'settlement-point'
    case 'horizontal':
      return 'horizontal-point'
    case 'convergence':
      return 'convergence-chord'
    case 'static-level':
      return 'static-level'
    case 'inclinometer':
      return 'inclinometer'
    case 'axial-force':
      return 'axial-force'
    case 'water-level':
      return 'water-level'
    case 'crack':
      return 'crack-meter'
  }
}

export function createMonitoringLayoutSchematicDoc(
  params: MonitoringLayoutSchematicParams = {}
): DesignDocumentV1 {
  const title = params.title?.trim() || '地铁保护区第三方监测布点平面图'
  const scaleLabel = formatScaleLabel(params.scale, '1:500')
  const tunnelName = params.tunnelName?.trim() || '既有轨道交通双线盾构区间'
  const clearanceM =
    typeof params.clearanceM === 'number' && Number.isFinite(params.clearanceM) && params.clearanceM > 0
      ? params.clearanceM
      : 12.5
  const items = params.items && params.items.length > 0 ? params.items : DEFAULT_MONITORING_ITEMS

  const doc = createDesignDocument({
    name: `${title} ${scaleLabel}`,
    format: 'ppt169'
  })
  const page = doc.pages[0]!
  page.name = `监测布点平面图_${scaleLabel.replace(':', '_')}`
  const elements: DesignElement[] = []
  const push = (el: DesignElement): void => {
    el.zIndex = nextZIndex(elements)
    elements.push(el)
  }

  const areaLeft = 64
  const areaRight = page.width - 260
  const areaW = areaRight - areaLeft
  const tunnelCenterY = 196

  // 50m / 15m / 5m 地铁控制保护区边界带
  const zones = [
    { offsetY: 220, color: 'FEF9C3', stroke: 'CA8A04', label: '50m 控制保护区边线' },
    { offsetY: 126, color: 'FFEDD5', stroke: 'EA580C', label: '15m 重点监测影响区边线' },
    { offsetY: 66, color: 'FEE2E2', stroke: 'DC2626', label: '5m 特别保护区边线' }
  ]
  for (const zone of zones) {
    push(createDesignElement('rect', {
      id: generateDesignElementId(),
      name: zone.label,
      x: areaLeft,
      y: tunnelCenterY - 46,
      w: areaW,
      h: zone.offsetY + 46,
      fill: zone.color,
      stroke: zone.stroke,
      strokeWidth: 1.5,
      opacity: 0.45
    }))
    push(makeLabel(zone.label, areaRight - 172, tunnelCenterY + zone.offsetY - 18, 168, 18, {
      fontSize: 10.5,
      fontWeight: 'bold',
      fill: zone.stroke,
      textAlign: 'right',
      name: `标注-${zone.label}`,
      zIndex: 0
    }))
  }

  // 既有盾构隧道双线轮廓与中心线
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '既有隧道左线',
    x: areaLeft,
    y: tunnelCenterY - 34,
    w: areaW,
    h: 26,
    fill: 'DBEAFE',
    stroke: '1E3A5F',
    strokeWidth: 2
  }))
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '既有隧道右线',
    x: areaLeft,
    y: tunnelCenterY + 8,
    w: areaW,
    h: 26,
    fill: 'DBEAFE',
    stroke: '1E3A5F',
    strokeWidth: 2
  }))
  push(makeVectorSegment(areaLeft, tunnelCenterY, areaRight, tunnelCenterY, {
    stroke: '1D4ED8',
    strokeWidth: 1.4,
    name: '隧道中心线',
    zIndex: 0
  }))
  push(makeLabel(tunnelName, areaLeft + 14, tunnelCenterY - 31, 320, 20, {
    fontSize: 12,
    fontWeight: 'bold',
    fill: '1E3A5F',
    name: '隧道名称',
    zIndex: 0
  }))

  // 外部拟建基坑轮廓
  const pitX = areaLeft + Math.round(areaW * 0.26)
  const pitY = 342
  const pitW = Math.round(areaW * 0.44)
  const pitH = 164
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '拟建外部施工基坑轮廓',
    x: pitX,
    y: pitY,
    w: pitW,
    h: pitH,
    fill: 'F1F5F9',
    stroke: '334155',
    strokeWidth: 2.8
  }))
  push(makeLabel('拟建深基坑开挖轮廓', pitX + 12, pitY + pitH / 2 - 12, pitW - 24, 24, {
    fontSize: 13.5,
    fontWeight: 'bold',
    fill: '334155',
    textAlign: 'center',
    name: '基坑标注',
    zIndex: 0
  }))

  // 最小净距标尺引线
  const dimX = pitX + 36
  push(makeVectorSegment(dimX, tunnelCenterY + 34, dimX, pitY, {
    stroke: 'DC2626',
    strokeWidth: 2,
    name: '最小净距引线',
    zIndex: 0
  }))
  push(makeLabel(`最小水平净距 ${clearanceM.toFixed(1)}m`, dimX + 8, (tunnelCenterY + 34 + pitY) / 2 - 10, 150, 20, {
    fontSize: 11.5,
    fontWeight: 'bold',
    fill: 'DC2626',
    name: '最小净距标注',
    zIndex: 0
  }))

  // 布置监测点符号
  items.forEach((item, index) => {
    const xr = item.xRatio ?? ((index + 1) / (items.length + 1))
    const yr = item.yRatio ?? (index % 2 === 0 ? 0.24 : 0.62)
    const px = areaLeft + xr * areaW
    const py = 124 + yr * 410
    const symbolId = symbolIdForMonitoringKind(item.kind)
    const w = item.kind === 'static-level' || item.kind === 'axial-force' || item.kind === 'convergence' ? 32 : 26
    const h = 24
    push(createSurveySymbolElement(symbolId, {
      x: px - w / 2,
      y: py - h / 2,
      w,
      h,
      name: item.label ?? item.code
    }))
    push(makeLabel(item.label ?? item.code, px + w / 2 + 3, py - 9, 72, 16, {
      fontSize: 10.5,
      fontWeight: 'bold',
      fill: '0F172A',
      name: `点位标注-${item.code}`,
      zIndex: 0
    }))
  })

  // 右侧监测图例栏
  const legendX = page.width - 232
  const legendY = 120
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '监测图例框',
    x: legendX,
    y: legendY,
    w: 192,
    h: 256,
    fill: 'F8FAFC',
    stroke: '94A3B8',
    strokeWidth: 1.2
  }))
  push(makeLabel('监测项目图例', legendX + 10, legendY + 10, 172, 20, {
    fontSize: 13,
    fontWeight: 'bold',
    fill: '0F172A',
    textAlign: 'center',
    name: '监测图例标题',
    zIndex: 0
  }))
  const monLegend: Array<{ symbol: SurveyDesignSymbolId; label: string }> = [
    { symbol: 'settlement-point', label: '竖向沉降测点 CJ' },
    { symbol: 'static-level', label: '静力水准仪 JL' },
    { symbol: 'horizontal-point', label: '水平位移测点 WY' },
    { symbol: 'inclinometer', label: '深层测斜孔 CX' },
    { symbol: 'axial-force', label: '支撑轴力计 ZL' },
    { symbol: 'water-level', label: '水位观测孔 SW' }
  ]
  monLegend.forEach((item, index) => {
    const rowY = legendY + 38 + index * 34
    push(createSurveySymbolElement(item.symbol, {
      x: legendX + 12,
      y: rowY,
      w: 24,
      h: 22,
      name: `图例-${item.label}`
    }))
    push(makeLabel(item.label, legendX + 44, rowY + 3, 140, 18, {
      fontSize: 11,
      fill: '1E293B',
      name: `图例文字-${item.label}`,
      zIndex: 0
    }))
  })

  appendFrameAndTitleBlock(elements, page.width, page.height, {
    title,
    subtitle: `${tunnelName} · 最小净距 ${clearanceM.toFixed(1)}m · 布设监测点 ${items.length} 处（含 5m/15m/50m 保护区界线）`,
    scaleLabel,
    coordNote: '依据：GB 50911-2013 / CJJ/T 202',
    drawingCode: 'RW-MON-02'
  })

  page.elements = elements
  return doc
}

export type TunnelCrossSectionPointInput = {
  code: string
  position:
    | 'crown'
    | 'left-waist'
    | 'right-waist'
    | 'left-shoulder'
    | 'right-shoulder'
    | 'trackbed'
    | 'rail-left'
    | 'rail-right'
  label?: string
}

export type TunnelCrossSectionSchematicParams = {
  title?: string
  tunnelDiameterM?: number
  monitoringPoints?: readonly TunnelCrossSectionPointInput[]
}

const DEFAULT_CROSS_SECTION_POINTS: readonly TunnelCrossSectionPointInput[] = [
  { code: 'GD-01', position: 'crown', label: 'GD-01 拱顶沉降' },
  { code: 'SL-L', position: 'left-waist', label: 'SL-L 左拱腰收敛' },
  { code: 'SL-R', position: 'right-waist', label: 'SL-R 右拱腰收敛' },
  { code: 'YJ-L', position: 'left-shoulder', label: 'YJ-L 左拱肩棱镜' },
  { code: 'YJ-R', position: 'right-shoulder', label: 'YJ-R 右拱肩棱镜' },
  { code: 'DC-01', position: 'trackbed', label: 'DC-01 道床沉降' },
  { code: 'GG-L', position: 'rail-left', label: 'GG-L 左轨面' },
  { code: 'GG-R', position: 'rail-right', label: 'GG-R 右轨面' }
]

export function createTunnelCrossSectionSchematicDoc(
  params: TunnelCrossSectionSchematicParams = {}
): DesignDocumentV1 {
  const title = params.title?.trim() || '单圆盾构隧道标准断面测点布设大样图'
  const outerDiameterM =
    typeof params.tunnelDiameterM === 'number' &&
    Number.isFinite(params.tunnelDiameterM) &&
    params.tunnelDiameterM >= 3
      ? params.tunnelDiameterM
      : 6.2
  const innerDiameterM = Number((outerDiameterM - 0.7).toFixed(2))
  const monitoringPoints =
    params.monitoringPoints && params.monitoringPoints.length > 0
      ? params.monitoringPoints
      : DEFAULT_CROSS_SECTION_POINTS

  const doc = createDesignDocument({
    name: `${title} 1:100`,
    format: 'ppt169'
  })
  const page = doc.pages[0]!
  page.name = '隧道断面测点大样图_1_100'
  const elements: DesignElement[] = []
  const push = (el: DesignElement): void => {
    el.zIndex = nextZIndex(elements)
    elements.push(el)
  }

  const cx = 480
  const cy = 358
  const outerR = 186
  const innerR = Math.round(outerR * (innerDiameterM / outerDiameterM))

  // 断面中心线（竖轴 + 横轴）
  push(makeVectorSegment(cx, cy - outerR - 44, cx, cy + outerR + 36, {
    stroke: '94A3B8',
    strokeWidth: 1.2,
    name: '隧道竖向中轴线',
    zIndex: 0
  }))
  push(makeVectorSegment(cx - outerR - 54, cy, cx + outerR + 54, cy, {
    stroke: '94A3B8',
    strokeWidth: 1.2,
    name: '隧道水平拱腰线',
    zIndex: 0
  }))

  // 盾构外环 & 内环衬砌
  push(createDesignElement('ellipse', {
    id: generateDesignElementId(),
    name: `管片外径 Φ${outerDiameterM.toFixed(1)}m`,
    x: cx - outerR,
    y: cy - outerR,
    w: outerR * 2,
    h: outerR * 2,
    fill: 'E2E8F0',
    stroke: '1E3A5F',
    strokeWidth: 3
  }))
  push(createDesignElement('ellipse', {
    id: generateDesignElementId(),
    name: `管片内径 Φ${innerDiameterM.toFixed(1)}m`,
    x: cx - innerR,
    y: cy - innerR,
    w: innerR * 2,
    h: innerR * 2,
    fill: 'FFFFFF',
    stroke: '334155',
    strokeWidth: 2.2
  }))

  // 整体道床与双钢轨
  const trackTopY = cy + Math.round(innerR * 0.52)
  const trackHalfW = Math.round(Math.sqrt(Math.max(1, innerR * innerR - (trackTopY - cy) ** 2)))
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '整体道床',
    x: cx - trackHalfW + 6,
    y: trackTopY,
    w: (trackHalfW - 6) * 2,
    h: 34,
    fill: 'CBD5E1',
    stroke: '1E3A5F',
    strokeWidth: 2
  }))
  const railGaugeHalf = 46
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '左钢轨',
    x: cx - railGaugeHalf - 7,
    y: trackTopY - 18,
    w: 14,
    h: 18,
    fill: '0F172A',
    stroke: '0F172A',
    strokeWidth: 1
  }))
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '右钢轨',
    x: cx + railGaugeHalf - 7,
    y: trackTopY - 18,
    w: 14,
    h: 18,
    fill: '0F172A',
    stroke: '0F172A',
    strokeWidth: 1
  }))

  // 净空水平收敛测线（连接左拱腰与右拱腰）
  push(makeVectorSegment(cx - innerR + 14, cy, cx + innerR - 14, cy, {
    stroke: '059669',
    strokeWidth: 2.2,
    name: '拱腰净空收敛测线',
    zIndex: 0
  }))
  push(createSurveySymbolElement('convergence-chord', {
    x: cx - 36,
    y: cy - 16,
    w: 72,
    h: 32,
    name: '净空收敛测线符号'
  }))

  // 直径尺寸标注
  push(makeLabel(`外径 Φ${outerDiameterM.toFixed(2)}m / 内径 Φ${innerDiameterM.toFixed(2)}m`, cx - 120, cy - outerR - 46, 240, 20, {
    fontSize: 12,
    fontWeight: 'bold',
    fill: '1E3A5F',
    textAlign: 'center',
    name: '隧道管径标注',
    zIndex: 0
  }))

  // 根据测点位置放置符号与引出注记
  const anchorForPosition = (
    position: TunnelCrossSectionPointInput['position']
  ): { px: number; py: number; lx: number; ly: number; symbol: SurveyDesignSymbolId; align: 'left' | 'right' | 'center' } => {
    switch (position) {
      case 'crown':
        return { px: cx, py: cy - innerR + 4, lx: cx + 76, ly: cy - innerR - 22, symbol: 'settlement-point', align: 'left' }
      case 'left-waist':
        return { px: cx - innerR + 6, py: cy, lx: cx - outerR - 148, ly: cy - 10, symbol: 'cpiii-prism', align: 'right' }
      case 'right-waist':
        return { px: cx + innerR - 6, py: cy, lx: cx + outerR + 18, ly: cy - 10, symbol: 'cpiii-prism', align: 'left' }
      case 'left-shoulder': {
        const rad = (-135 * Math.PI) / 180
        const px = cx + Math.cos(rad) * innerR
        const py = cy + Math.sin(rad) * innerR
        return { px, py, lx: cx - outerR - 148, ly: py - 24, symbol: 'cpiii-prism', align: 'right' }
      }
      case 'right-shoulder': {
        const rad = (-45 * Math.PI) / 180
        const px = cx + Math.cos(rad) * innerR
        const py = cy + Math.sin(rad) * innerR
        return { px, py, lx: cx + outerR + 18, ly: py - 24, symbol: 'cpiii-prism', align: 'left' }
      }
      case 'trackbed':
        return { px: cx, py: trackTopY + 10, lx: cx + outerR + 18, ly: trackTopY + 20, symbol: 'static-level', align: 'left' }
      case 'rail-left':
        return { px: cx - railGaugeHalf, py: trackTopY - 18, lx: cx - outerR - 148, ly: trackTopY - 26, symbol: 'settlement-point', align: 'right' }
      case 'rail-right':
        return { px: cx + railGaugeHalf, py: trackTopY - 18, lx: cx + outerR + 18, ly: trackTopY - 26, symbol: 'settlement-point', align: 'left' }
    }
  }

  for (const pt of monitoringPoints) {
    const anchor = anchorForPosition(pt.position)
    const size = 24
    push(createSurveySymbolElement(anchor.symbol, {
      x: anchor.px - size / 2,
      y: anchor.py - size / 2,
      w: size,
      h: size,
      name: pt.label ?? pt.code
    }))
    const leaderEndX = anchor.align === 'right' ? anchor.lx + 132 : anchor.lx - 6
    push(makeVectorSegment(anchor.px, anchor.py, leaderEndX, anchor.ly + 9, {
      stroke: '475569',
      strokeWidth: 1.1,
      name: `引出线-${pt.code}`,
      zIndex: 0
    }))
    push(makeLabel(pt.label ?? pt.code, anchor.lx, anchor.ly, 134, 18, {
      fontSize: 11,
      fontWeight: 'bold',
      fill: '0F172A',
      textAlign: anchor.align,
      name: `测点标注-${pt.code}`,
      zIndex: 0
    }))
  }

  // 右侧说明与图例栏
  const legendX = page.width - 252
  const legendY = 120
  push(createDesignElement('rect', {
    id: generateDesignElementId(),
    name: '断面布点说明框',
    x: legendX,
    y: legendY,
    w: 212,
    h: 236,
    fill: 'F8FAFC',
    stroke: '94A3B8',
    strokeWidth: 1.2
  }))
  push(makeLabel('测点安装大样图例', legendX + 10, legendY + 10, 192, 20, {
    fontSize: 13,
    fontWeight: 'bold',
    fill: '0F172A',
    textAlign: 'center',
    name: '断面图例标题',
    zIndex: 0
  }))
  const secLegend: Array<{ symbol: SurveyDesignSymbolId; label: string }> = [
    { symbol: 'settlement-point', label: '拱顶/轨面沉降测点' },
    { symbol: 'cpiii-prism', label: '拱腰/拱肩反射棱镜' },
    { symbol: 'convergence-chord', label: '水平净空收敛测线' },
    { symbol: 'static-level', label: '道床静力水准测点' }
  ]
  secLegend.forEach((item, index) => {
    const rowY = legendY + 42 + index * 38
    push(createSurveySymbolElement(item.symbol, {
      x: legendX + 14,
      y: rowY,
      w: 26,
      h: 24,
      name: `图例-${item.label}`
    }))
    push(makeLabel(item.label, legendX + 48, rowY + 4, 152, 18, {
      fontSize: 11.5,
      fill: '1E293B',
      name: `图例文字-${item.label}`,
      zIndex: 0
    }))
  })
  push(makeLabel('注：测点安装严禁侵入地铁限界', legendX + 12, legendY + 202, 188, 22, {
    fontSize: 10.5,
    fontWeight: 'bold',
    fill: 'DC2626',
    name: '限界安全提示',
    zIndex: 0
  }))

  appendFrameAndTitleBlock(elements, page.width, page.height, {
    title,
    subtitle: `标准单圆盾构衬砌 Φ${outerDiameterM.toFixed(1)}m / Φ${innerDiameterM.toFixed(2)}m · 共布设断面监测点 ${monitoringPoints.length} 处`,
    scaleLabel: '1:100',
    coordNote: '标准轨距：1435mm · 严禁侵限',
    drawingCode: 'RW-SEC-03'
  })

  page.elements = elements
  return doc
}

// ---------------------------------------------------------------------------
// 快速启动工程制图模板目录（供 DesignNewDocumentDialog 使用）
// ---------------------------------------------------------------------------

export type SurveyDesignTemplateId =
  | 'control-network'
  | 'monitoring-layout'
  | 'tunnel-cross-section'

export type SurveyDesignTemplateMeta = {
  id: SurveyDesignTemplateId
  title: string
  subtitle: string
  scaleDenominator: EngineeringScaleDenominator
  createDocument: (customName?: string) => DesignDocumentV1
}

export const SURVEY_DESIGN_TEMPLATES: readonly SurveyDesignTemplateMeta[] = [
  {
    id: 'control-network',
    title: '控制网布设示意图 1:1000',
    subtitle: 'CP0/CPI/CPII/BM 控制点、网边、指北针、比例尺与工程图签',
    scaleDenominator: 1000,
    createDocument: (customName) =>
      createControlNetworkSchematicDoc({
        ...(customName?.trim() ? { title: customName.trim() } : {}),
        scale: 1000
      })
  },
  {
    id: 'monitoring-layout',
    title: '地铁保护区监测布点平面图 1:500',
    subtitle: '既有盾构区间、5m/15m/50m 保护区界线、基坑轮廓与监测点符号',
    scaleDenominator: 500,
    createDocument: (customName) =>
      createMonitoringLayoutSchematicDoc({
        ...(customName?.trim() ? { title: customName.trim() } : {}),
        scale: 500
      })
  },
  {
    id: 'tunnel-cross-section',
    title: '隧道断面测点布设大样图 1:100',
    subtitle: '单圆盾构管片断面、拱顶沉降、拱腰收敛、道床与轨面测点',
    scaleDenominator: 100,
    createDocument: (customName) =>
      createTunnelCrossSectionSchematicDoc({
        ...(customName?.trim() ? { title: customName.trim() } : {})
      })
  }
]
