/**
 * Parametric Monitoring Scheme Designer + Horizontal/Vertical Alignment Curve & Stakeout Engine
 * （参数化监测实施方案设计引擎 + 平竖曲线与放样手簿导出引擎）
 *
 * Standards aligned (strictly current editions, zero superseded codes):
 * - CJJ/T 202-2013 《城市轨道交通结构安全保护技术规范》
 * - GB 50911-2013 《城市轨道交通工程监测技术规范》
 * - GB/T 50308-2017 《城市轨道交通工程测量规范》
 * - GB 50497-2019 《建筑基坑工程监测技术标准》
 * - GB 50026-2020 《工程测量标准》
 * - TB 10601-2022 《高速铁路工程测量规范》
 * - GB/T 12897-2006 《国家一、二等水准测量规范》
 * - JGJ 8-2016 《建筑变形测量规范》
 *
 * Coordinate convention: Chinese Surveying North-East (X = North, Y = East, azimuth α = atan2(ΔY, ΔX)).
 */

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function normalizeAzimuthDeg(deg: number): number {
  const n = ((deg % 360) + 360) % 360
  return Math.abs(n - 360) < 1e-12 ? 0 : n
}

export function formatSchemeChainage(chainageM: number, prefix = 'K'): string {
  const neg = chainageM < 0
  const abs = Math.abs(chainageM)
  const km = Math.floor(abs / 1_000)
  const rem = abs - km * 1_000
  const remStr = rem.toFixed(3).padStart(7, '0')
  return `${neg ? '-' : ''}${prefix}${km}+${remStr}`
}

export function parseMileageString(
  mileage?: string
): { prefix: string; chainageM: number } {
  if (!mileage || !mileage.trim()) {
    return { prefix: 'K', chainageM: 0 }
  }
  const trimmed = mileage.trim()
  const match = /^([A-Za-z]{0,4})\s*(-?\d+)\s*\+\s*(\d+(?:\.\d+)?)$/.exec(trimmed)
  if (match) {
    const prefix = match[1] || 'K'
    const km = Number(match[2])
    const m = Number(match[3])
    const sign = km < 0 ? -1 : 1
    return { prefix, chainageM: sign * (Math.abs(km) * 1_000 + m) }
  }
  const num = Number(trimmed)
  if (Number.isFinite(num)) {
    return { prefix: 'K', chainageM: num }
  }
  return { prefix: 'K', chainageM: 0 }
}

// ======================= 1. Parametric Monitoring Scheme Designer =======================

export type SchemeLineType =
  | 'underground-shield'
  | 'underground-station'
  | 'elevated-viaduct'
  | 'hsr-ballastless'

export type SchemeExternalWorkType =
  | 'deep-excavation'
  | 'shield-crossing'
  | 'pipe-jacking'
  | 'pile-foundation'
  | 'operational-longterm'

export type ProtectionGradeZh = '特级' | '一级' | '二级' | '三级'
export type ProtectionGradeCode = 'special' | 'grade-1' | 'grade-2' | 'grade-3'
export type SchemeTemplateKind = 'di-bao-scheme' | 'operational-scheme' | 'control-design-book'

export interface DesignMonitoringSchemeInput {
  projectName: string
  projectCode?: string
  lineType: SchemeLineType
  externalWorkType: SchemeExternalWorkType
  /** Minimum net clearance between external work and existing rail structure (m). */
  minClearanceM: number
  /** Excavation depth (m), relevant when externalWorkType is deep-excavation. */
  excavationDepthM?: number
  /** Influence zone length along existing alignment (m). */
  influenceLengthM: number
  /** Starting chainage string, e.g. 'K12+100' or 'DK125+200'. */
  startMileage?: string
  /** Shield tunnel segment ring width (m), default 1.2 (metro) or 1.5. */
  ringWidthM?: number
  /** CPIII longitudinal pair spacing (m), default 60. */
  cp3SpacingM?: number
  /** Estimated monitoring duration (days), default 180. */
  estimatedDurationDays?: number
  coordinateSystem?: string
  elevationDatum?: string
  organization?: string
  clientName?: string
  location?: string
}

export interface DesignedMonitoringItem {
  code: string
  name: string
  mandatory: boolean
  pointIdPrefix: string
  pointIds: string[]
  pointCount: number
  sectionSpacingM: number
  unit: string
  warningValue: number
  alarmValue: number
  controlValue: number
  rateWarningMmPerDay: number
  rateAlarmMmPerDay: number
  rateControlMmPerDay: number
  frequencyNormal: string
  frequencyCritical: string
  frequencyCrossing: string
  estimatedEpochs: number
  workloadPointEpochs: number
  method: string
  accuracy: string
  instrumentSpec: string
  thresholdKey: string
}

export interface SchemeProjectProfilePayload {
  projectId: string
  projectName: string
  projectCode: string
  lineType: SchemeLineType
  externalWorkType: SchemeExternalWorkType
  protectionGrade: ProtectionGradeCode
  standards: string[]
  coordinateSystem: string
  elevationDatum: string
  thresholds: Record<
    string,
    {
      unit: string
      warning: number
      alarm: number
      control: number
      rateControl: number
      standardBasis: string
    }
  >
  monitoringItems: Array<{
    code: string
    name: string
    pointCount: number
    unit: string
    method: string
    accuracy: string
    frequency: string
    warningValue: number
    alarmValue: number
    controlValue: number
    rateControl: number
    thresholdKey: string
  }>
  pointCountSummary: {
    totalPoints: number
    monitoringPoints: number
    controlPoints: number
    benchmarkPoints: number
    byItem: Record<string, number>
  }
  /** Strictly blank sign-off roles; AI never signs engineering documents. */
  signoffRoles: {
    preparedBy: string
    checkedBy: string
    reviewedBy: string
    approvedBy: string
  }
  organization?: string
  clientName?: string
  location?: string
  date: string
  version: string
}

export interface DesignMonitoringSchemeResult {
  projectName: string
  projectCode: string
  lineType: SchemeLineType
  externalWorkType: SchemeExternalWorkType
  templateKind: SchemeTemplateKind
  protectionGrade: ProtectionGradeZh
  protectionGradeCode: ProtectionGradeCode
  protectionGradeBasisZh: string
  mileageRange: {
    startMileage: string
    endMileage: string
    influenceLengthM: number
  }
  standards: string[]
  monitoringItems: DesignedMonitoringItem[]
  workloadSummary: {
    totalMonitoringPoints: number
    controlPoints: number
    benchmarkPoints: number
    totalPoints: number
    totalPointEpochs: number
    estimatedDurationDays: number
    recommendedInstruments: string[]
  }
  projectProfile: SchemeProjectProfilePayload
  markdownTables: {
    layoutTableMd: string
    thresholdTableMd: string
    frequencyTableMd: string
    instrumentWorkloadTableMd: string
    combinedAppendixMarkdown: string
  }
}

function deriveProtectionGrade(input: DesignMonitoringSchemeInput): {
  gradeZh: ProtectionGradeZh
  gradeCode: ProtectionGradeCode
  basisZh: string
} {
  const { minClearanceM, excavationDepthM, externalWorkType, lineType } = input
  if (externalWorkType === 'operational-longterm') {
    if (lineType === 'hsr-ballastless') {
      return {
        gradeZh: '特级',
        gradeCode: 'special',
        basisZh: '高速铁路无砟轨道运营期长期变形控制要求极严（TB 10601-2022），按特级保护精度执行。'
      }
    }
    return {
      gradeZh: '一级',
      gradeCode: 'grade-1',
      basisZh: '城市轨道交通运营期结构长期变形监测（GB 50911-2013 / CJJ/T 202-2013），按一级监测精度与基准网联测要求执行。'
    }
  }

  if (
    minClearanceM <= 5 ||
    ((externalWorkType === 'shield-crossing' || externalWorkType === 'pipe-jacking') && minClearanceM <= 8)
  ) {
    return {
      gradeZh: '特级',
      gradeCode: 'special',
      basisZh: `外部作业与既有线最小净距 ${minClearanceM} m（≤5 m 或近距穿越 ≤8 m），依据 CJJ/T 202-2013 与 GB 50911-2013 判定为特级保护，须配置自动化实时监测。`
    }
  }
  if (
    minClearanceM <= 15 ||
    (excavationDepthM !== undefined && excavationDepthM >= 10 && minClearanceM <= 30)
  ) {
    return {
      gradeZh: '一级',
      gradeCode: 'grade-1',
      basisZh:
        excavationDepthM !== undefined && excavationDepthM >= 10 && minClearanceM > 15
          ? `邻近深基坑开挖深度 ${excavationDepthM} m（≥10 m）且位于 30 m 影响范围内，依据 CJJ/T 202-2013 / GB 50497-2019 提升为一级保护。`
          : `外部作业与既有线最小净距 ${minClearanceM} m（5~15 m），依据 CJJ/T 202-2013 判定为一级保护。`
    }
  }
  if (minClearanceM <= 30) {
    return {
      gradeZh: '二级',
      gradeCode: 'grade-2',
      basisZh: `外部作业与既有线最小净距 ${minClearanceM} m（15~30 m），依据 CJJ/T 202-2013 判定为二级保护。`
    }
  }
  return {
    gradeZh: '三级',
    gradeCode: 'grade-3',
    basisZh: `外部作业与既有线最小净距 ${minClearanceM} m（30~50 m 控制保护区外侧），依据 CJJ/T 202-2013 判定为三级保护。`
  }
}

function generateSequentialPointIds(prefix: string, count: number): string[] {
  const pad = count >= 100 ? 3 : 2
  return Array.from({ length: count }, (_, idx) => `${prefix}-${String(idx + 1).padStart(pad, '0')}`)
}

/**
 * Generates TB 10601-2022 standard 7-digit paired CPIII point codes (odd = left rail, even = right rail).
 * Format: [km2][1][pairIdx2][01|02], e.g. 1210101 / 1210102.
 */
function generateTb10601CpiiiPointIds(startKm: number, pairCount: number): string[] {
  const kmPrefix = String(Math.max(1, Math.min(99, Math.abs(Math.floor(startKm)) || 12))).padStart(2, '0')
  const ids: string[] = []
  for (let i = 1; i <= pairCount; i += 1) {
    const seq = String(i).padStart(2, '0')
    ids.push(`${kmPrefix}1${seq}01`, `${kmPrefix}1${seq}02`)
  }
  return ids
}

function buildStandardsList(
  lineType: SchemeLineType,
  externalWorkType: SchemeExternalWorkType
): string[] {
  const list: string[] = []
  if (lineType === 'hsr-ballastless') {
    list.push(
      'TB 10601-2022《高速铁路工程测量规范》',
      'TB 10101-2018《铁路工程测量规范》',
      'GB 50026-2020《工程测量标准》',
      'GB/T 12897-2006《国家一、二等水准测量规范》',
      'JGJ 8-2016《建筑变形测量规范》'
    )
  } else {
    list.push(
      'GB 50911-2013《城市轨道交通工程监测技术规范》',
      'CJJ/T 202-2013《城市轨道交通结构安全保护技术规范》',
      'GB/T 50308-2017《城市轨道交通工程测量规范》',
      'GB 50026-2020《工程测量标准》',
      'GB/T 12897-2006《国家一、二等水准测量规范》'
    )
    if (externalWorkType === 'deep-excavation' || externalWorkType === 'pile-foundation') {
      list.push('GB 50497-2019《建筑基坑工程监测技术标准》')
    }
    list.push('JGJ 8-2016《建筑变形测量规范》')
  }
  return [...new Set(list)]
}

export function designMonitoringScheme(
  input: DesignMonitoringSchemeInput
): DesignMonitoringSchemeResult {
  const projectName = input.projectName.trim() || '轨道交通保护区第三方监测工程'
  const projectCode = (input.projectCode ?? 'RW-MON-2026-001').trim()
  const influenceLengthM = Math.max(20, input.influenceLengthM)
  const ringWidthM = input.ringWidthM && input.ringWidthM > 0 ? input.ringWidthM : 1.2
  const cp3SpacingM = input.cp3SpacingM && input.cp3SpacingM > 0 ? input.cp3SpacingM : 60
  const durationDays = Math.max(15, Math.round(input.estimatedDurationDays ?? 180))

  const parsedStart = parseMileageString(input.startMileage ?? 'K12+100')
  const startMileageStr = formatSchemeChainage(parsedStart.chainageM, parsedStart.prefix)
  const endMileageStr = formatSchemeChainage(parsedStart.chainageM + influenceLengthM, parsedStart.prefix)

  const { gradeZh, gradeCode, basisZh } = deriveProtectionGrade(input)
  const isStrict = gradeCode === 'special' || gradeCode === 'grade-1'
  const isCrossing =
    input.externalWorkType === 'shield-crossing' || input.externalWorkType === 'pipe-jacking'
  const isOperational = input.externalWorkType === 'operational-longterm'

  const templateKind: SchemeTemplateKind = isOperational
    ? 'operational-scheme'
    : input.lineType === 'hsr-ballastless'
      ? 'control-design-book'
      : 'di-bao-scheme'

  // Section spacing adapts cleanly to protection grade and ring width
  const tunnelRingSpacingM = isStrict
    ? round(ringWidthM * 5, 2) // 6 m (1.2m ring) or 7.5 m (1.5m ring)
    : gradeCode === 'grade-2'
      ? round(ringWidthM * 8, 2)
      : round(ringWidthM * 10, 2)

  const sectionCountForSpacing = (spacingM: number, minCount = 6): number =>
    Math.max(minCount, Math.ceil(influenceLengthM / Math.max(1, spacingM)) + 1)

  // Estimated epochs across the project duration
  const epochsDaily = isOperational
    ? Math.max(4, Math.round(durationDays / 30))
    : isCrossing
      ? Math.round(durationDays * 1.5)
      : isStrict
        ? Math.round(durationDays * 0.85)
        : Math.round(durationDays * 0.5)

  const freqSet = (
    normal: string,
    critical: string,
    crossing: string
  ): { normal: string; critical: string; crossing: string } => ({
    normal,
    critical,
    crossing
  })

  const items: DesignedMonitoringItem[] = []

  const addItem = (spec: {
    code: string
    name: string
    mandatory: boolean
    pointIdPrefix: string
    pointIds: string[]
    sectionSpacingM: number
    unit: string
    warningValue: number
    alarmValue: number
    controlValue: number
    rateWarningMmPerDay: number
    rateAlarmMmPerDay: number
    rateControlMmPerDay: number
    freq: { normal: string; critical: string; crossing: string }
    estimatedEpochs: number
    method: string
    accuracy: string
    instrumentSpec: string
    thresholdKey: string
  }): void => {
    items.push({
      code: spec.code,
      name: spec.name,
      mandatory: spec.mandatory,
      pointIdPrefix: spec.pointIdPrefix,
      pointIds: spec.pointIds,
      pointCount: spec.pointIds.length,
      sectionSpacingM: spec.sectionSpacingM,
      unit: spec.unit,
      warningValue: spec.warningValue,
      alarmValue: spec.alarmValue,
      controlValue: spec.controlValue,
      rateWarningMmPerDay: spec.rateWarningMmPerDay,
      rateAlarmMmPerDay: spec.rateAlarmMmPerDay,
      rateControlMmPerDay: spec.rateControlMmPerDay,
      frequencyNormal: spec.freq.normal,
      frequencyCritical: spec.freq.critical,
      frequencyCrossing: spec.freq.crossing,
      estimatedEpochs: spec.estimatedEpochs,
      workloadPointEpochs: spec.pointIds.length * spec.estimatedEpochs,
      method: spec.method,
      accuracy: spec.accuracy,
      instrumentSpec: spec.instrumentSpec,
      thresholdKey: spec.thresholdKey
    })
  }

  if (input.lineType === 'underground-shield') {
    const settlementControl = isStrict ? 10 : 15
    const nSections = sectionCountForSpacing(tunnelRingSpacingM, 8)
    const convSections = sectionCountForSpacing(tunnelRingSpacingM * 2, 6)

    addItem({
      code: 'ZDC',
      name: '既有区间隧道道床竖向位移（沉降）',
      mandatory: true,
      pointIdPrefix: 'ZDC',
      pointIds: generateSequentialPointIds('ZDC', nSections),
      sectionSpacingM: tunnelRingSpacingM,
      unit: 'mm',
      warningValue: round(settlementControl * 0.6, 1),
      alarmValue: round(settlementControl * 0.8, 1),
      controlValue: settlementControl,
      rateWarningMmPerDay: 1.2,
      rateAlarmMmPerDay: 1.6,
      rateControlMmPerDay: 2.0,
      freq: isOperational
        ? freqSet('1次/月', '1次/2周', '1次/周（异常加密）')
        : freqSet('1次/2天', '1次/天', '1次/2小时（自动化）+1次/天人工复核'),
      estimatedEpochs: epochsDaily,
      method: isStrict
        ? '0.5″测量机器人自动化监测 + 监测Ⅱ级数字水准（aBFFB）复核'
        : '监测Ⅱ级精密数字水准往返测（aBFFB）',
      accuracy: '±0.5 mm',
      instrumentSpec: 'Leica TM60 (0.5″/0.6mm+1ppm) + Trimble DiNi03 (0.3mm/km) · aBFFB',
      thresholdKey: 'settlement'
    })

    addItem({
      code: 'ZSP',
      name: '既有区间隧道结构水平位移',
      mandatory: true,
      pointIdPrefix: 'ZSP',
      pointIds: generateSequentialPointIds('ZSP', nSections),
      sectionSpacingM: tunnelRingSpacingM,
      unit: 'mm',
      warningValue: round(settlementControl * 0.6, 1),
      alarmValue: round(settlementControl * 0.8, 1),
      controlValue: settlementControl,
      rateWarningMmPerDay: 1.2,
      rateAlarmMmPerDay: 1.6,
      rateControlMmPerDay: 2.0,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周（异常加密）')
        : freqSet('1次/2天', '1次/天', '1次/4小时（自动化全站仪）'),
      estimatedEpochs: epochsDaily,
      method: '自动化全站仪极坐标法（6 测回）',
      accuracy: '±0.8 mm',
      instrumentSpec: 'Leica TM60/TS60 (0.5″/1″ 级测量机器人 · 6 测回)',
      thresholdKey: 'horizontal'
    })

    addItem({
      code: 'ZSL',
      name: '既有区间隧道净空断面水平收敛',
      mandatory: true,
      pointIdPrefix: 'ZSL',
      pointIds: generateSequentialPointIds('ZSL', convSections),
      sectionSpacingM: round(tunnelRingSpacingM * 2, 2),
      unit: 'mm',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateWarningMmPerDay: 1.0,
      rateAlarmMmPerDay: 1.2,
      rateControlMmPerDay: 1.5,
      freq: isOperational
        ? freqSet('1次/半年', '1次/季度', '1次/月')
        : freqSet('1次/3天', '1次/天', '1次/4小时（全站仪无棱镜/双棱镜）'),
      estimatedEpochs: Math.max(4, Math.round(epochsDaily * 0.7)),
      method: '高精度全站仪断面收敛观测 / 三维激光扫描',
      accuracy: '±1.0 mm',
      instrumentSpec: 'Leica TS60 (0.5″ 级全站仪) / 隧道三维激光扫描仪',
      thresholdKey: 'convergence'
    })

    addItem({
      code: 'GJD',
      name: '既有线路轨道静态几何形位（轨距/高低/水平）',
      mandatory: true,
      pointIdPrefix: 'GJD',
      pointIds: generateSequentialPointIds('GJD', convSections),
      sectionSpacingM: round(tunnelRingSpacingM * 2, 2),
      unit: 'mm',
      warningValue: 2.0,
      alarmValue: 3.0,
      controlValue: 4.0,
      rateWarningMmPerDay: 0.6,
      rateAlarmMmPerDay: 0.8,
      rateControlMmPerDay: 1.0,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/周', '1次/2天', '1次/天（夜间天窗点）'),
      estimatedEpochs: Math.max(4, Math.round(epochsDaily * 0.45)),
      method: '轨检小车 / 电子道尺与精密水准联合检测',
      accuracy: '±0.5 mm',
      instrumentSpec: '精密轨检仪（轨距 ±0.3mm）+ DiNi03 精密水准仪',
      thresholdKey: 'trackGauge'
    })

    if (gradeCode === 'special' || isCrossing) {
      addItem({
        code: 'JLS',
        name: '静力水准自动化实时沉降快报监测',
        mandatory: true,
        pointIdPrefix: 'JLS',
        pointIds: generateSequentialPointIds('JLS', Math.max(8, Math.min(24, nSections))),
        sectionSpacingM: tunnelRingSpacingM,
        unit: 'mm',
        warningValue: 6,
        alarmValue: 8,
        controlValue: 10,
        rateWarningMmPerDay: 1.0,
        rateAlarmMmPerDay: 1.5,
        rateControlMmPerDay: 2.0,
        freq: freqSet('1次/小时', '1次/30分钟', '1次/15分钟（穿越工况实时快报）'),
        estimatedEpochs: Math.max(30, durationDays * 6),
        method: '上海华桓/高精度压差式静力水准系统自动采集',
        accuracy: '±0.1 mm（分辨力 0.01 mm）',
        instrumentSpec: '静力水准仪（0.01 mm 分辨力 · 15 min/2 h/4 h 实时快报）',
        thresholdKey: 'hydrostaticSettlement'
      })
    }

    if (input.externalWorkType === 'deep-excavation') {
      const H = input.excavationDepthM ?? 12
      const cxControl = round(Math.min(35, Math.max(20, H * 3.0)), 1) // GB 50497 0.3% H
      addItem({
        code: 'CX',
        name: '邻近基坑围护结构深层水平位移（测斜）',
        mandatory: true,
        pointIdPrefix: 'CX',
        pointIds: generateSequentialPointIds('CX', sectionCountForSpacing(20, 4)),
        sectionSpacingM: 20,
        unit: 'mm',
        warningValue: round(cxControl * 0.6, 1),
        alarmValue: round(cxControl * 0.8, 1),
        controlValue: cxControl,
        rateWarningMmPerDay: 1.5,
        rateAlarmMmPerDay: 2.0,
        rateControlMmPerDay: 3.0,
        freq: freqSet('1次/2天', '1次/天', '2次/天（开挖至坑底关键工况）'),
        estimatedEpochs: epochsDaily,
        method: '活动式数字测斜仪（0.5 m 测距正反测）',
        accuracy: '±0.02 mm/500 mm',
        instrumentSpec: '数字活动测斜仪（±0.02 mm/500 mm · 正反两测回）',
        thresholdKey: 'inclinometer'
      })
    }
  } else if (input.lineType === 'underground-station') {
    const nPts = sectionCountForSpacing(isStrict ? 10 : 15, 8)
    addItem({
      code: 'ZDC',
      name: '地下车站主体底板及站台结构竖向位移',
      mandatory: true,
      pointIdPrefix: 'ZDC',
      pointIds: generateSequentialPointIds('ZDC', nPts),
      sectionSpacingM: isStrict ? 10 : 15,
      unit: 'mm',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateWarningMmPerDay: 1.0,
      rateAlarmMmPerDay: 1.2,
      rateControlMmPerDay: 1.5,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/2天', '1次/天', '2次/天（关键开挖/降水阶段）'),
      estimatedEpochs: epochsDaily,
      method: '监测Ⅱ级电子水准往返测（aBFFB）',
      accuracy: '±0.5 mm',
      instrumentSpec: 'Trimble DiNi03 (0.3mm/km) + 铟钢尺 · aBFFB',
      thresholdKey: 'settlement'
    })
    addItem({
      code: 'ZSP',
      name: '地下车站侧墙及附属出入口水平位移',
      mandatory: true,
      pointIdPrefix: 'ZSP',
      pointIds: generateSequentialPointIds('ZSP', nPts),
      sectionSpacingM: isStrict ? 10 : 15,
      unit: 'mm',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateWarningMmPerDay: 1.0,
      rateAlarmMmPerDay: 1.2,
      rateControlMmPerDay: 1.5,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/2天', '1次/天', '1次/4小时（全站仪自动观测）'),
      estimatedEpochs: epochsDaily,
      method: '0.5″/1″全站仪极坐标法（6 测回）',
      accuracy: '±0.8 mm',
      instrumentSpec: 'Leica TM60/TS60 (0.5″/1″ 级全站仪 · 6 测回)',
      thresholdKey: 'horizontal'
    })
    addItem({
      code: 'ZLF',
      name: '车站结构裂缝及变形缝张合监测',
      mandatory: true,
      pointIdPrefix: 'ZLF',
      pointIds: generateSequentialPointIds('ZLF', Math.max(6, Math.round(nPts * 0.6))),
      sectionSpacingM: 15,
      unit: 'mm',
      warningValue: 0.6,
      alarmValue: 0.8,
      controlValue: 1.0,
      rateWarningMmPerDay: 0.1,
      rateAlarmMmPerDay: 0.15,
      rateControlMmPerDay: 0.2,
      freq: isOperational
        ? freqSet('1次/月', '1次/2周', '1次/周')
        : freqSet('1次/3天', '1次/天', '2次/天'),
      estimatedEpochs: Math.max(6, Math.round(epochsDaily * 0.6)),
      method: '振弦式裂缝计 / 电子裂缝测宽仪',
      accuracy: '±0.05 mm',
      instrumentSpec: '数显裂缝测宽仪 / 振弦式表面裂缝计（0.01 mm 分辨力）',
      thresholdKey: 'crack'
    })
    addItem({
      code: 'SW',
      name: '车站周边承压水/潜水位监测',
      mandatory: input.externalWorkType === 'deep-excavation',
      pointIdPrefix: 'SW',
      pointIds: generateSequentialPointIds('SW', Math.max(4, Math.ceil(influenceLengthM / 35))),
      sectionSpacingM: 35,
      unit: 'mm',
      warningValue: 600,
      alarmValue: 800,
      controlValue: 1000,
      rateWarningMmPerDay: 250,
      rateAlarmMmPerDay: 350,
      rateControlMmPerDay: 500,
      freq: freqSet('1次/2天', '1次/天', '2次/天（降水运行期）'),
      estimatedEpochs: epochsDaily,
      method: '钢尺水位计 / 投入式孔隙水压力水位计',
      accuracy: '±5 mm',
      instrumentSpec: '电测钢尺水位计（1 mm 刻度）/ 自动水位计',
      thresholdKey: 'waterLevel'
    })
  } else if (input.lineType === 'elevated-viaduct') {
    const pierSpacing = isStrict ? 15 : 25
    const pierCount = sectionCountForSpacing(pierSpacing, 6)
    addItem({
      code: 'QDC',
      name: '高架桥墩承台/墩身竖向沉降',
      mandatory: true,
      pointIdPrefix: 'QDC',
      pointIds: generateSequentialPointIds('QDC', pierCount * 2), // 2 pts per pier
      sectionSpacingM: pierSpacing,
      unit: 'mm',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateWarningMmPerDay: 1.0,
      rateAlarmMmPerDay: 1.2,
      rateControlMmPerDay: 1.5,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/2天', '1次/天', '1次/4小时（桩基/顶管近距工况）'),
      estimatedEpochs: epochsDaily,
      method: '监测Ⅱ级精密数字水准（aBFFB）',
      accuracy: '±0.5 mm',
      instrumentSpec: 'Trimble DiNi03 (0.3mm/km) + 铟钢条码尺 · aBFFB',
      thresholdKey: 'pierSettlement'
    })
    addItem({
      code: 'QSP',
      name: '高架桥墩墩顶水平位移',
      mandatory: true,
      pointIdPrefix: 'QSP',
      pointIds: generateSequentialPointIds('QSP', pierCount),
      sectionSpacingM: pierSpacing,
      unit: 'mm',
      warningValue: 4.8,
      alarmValue: 6.4,
      controlValue: 8.0,
      rateWarningMmPerDay: 0.8,
      rateAlarmMmPerDay: 1.2,
      rateControlMmPerDay: 1.5,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/2天', '1次/天', '1次/4小时（自动化测量机器人）'),
      estimatedEpochs: epochsDaily,
      method: '0.5″测量机器人极坐标法（6 测回）',
      accuracy: '±0.8 mm',
      instrumentSpec: 'Leica TM60 (0.5″ / 0.6mm+1ppm · 6 测回)',
      thresholdKey: 'pierHorizontal'
    })
    addItem({
      code: 'QQL',
      name: '高架桥墩倾斜（垂直度变化）',
      mandatory: true,
      pointIdPrefix: 'QQL',
      pointIds: generateSequentialPointIds('QQL', pierCount),
      sectionSpacingM: pierSpacing,
      unit: '‰',
      warningValue: 1.2,
      alarmValue: 1.6,
      controlValue: 2.0,
      rateWarningMmPerDay: 0.15,
      rateAlarmMmPerDay: 0.25,
      rateControlMmPerDay: 0.3,
      freq: freqSet('1次/3天', '1次/天', '1次/4小时（双向电子倾角计）'),
      estimatedEpochs: Math.max(6, Math.round(epochsDaily * 0.7)),
      method: '高精度双轴电子倾角计 + 全站仪上下标点投点校核',
      accuracy: '±0.05‰',
      instrumentSpec: 'MEMS 双轴高精度倾角传感器（0.001° 分辨力）',
      thresholdKey: 'pierTilt'
    })
    addItem({
      code: 'QLD',
      name: '高架梁端支座及相邻墩差异沉降',
      mandatory: true,
      pointIdPrefix: 'QLD',
      pointIds: generateSequentialPointIds('QLD', pierCount),
      sectionSpacingM: pierSpacing,
      unit: 'mm',
      warningValue: 3.0,
      alarmValue: 4.0,
      controlValue: 5.0,
      rateWarningMmPerDay: 0.5,
      rateAlarmMmPerDay: 0.8,
      rateControlMmPerDay: 1.0,
      freq: freqSet('1次/3天', '1次/天', '1次/天（夜间低风温差时段）'),
      estimatedEpochs: Math.max(6, Math.round(epochsDaily * 0.6)),
      method: '精密水准联测相邻墩差异沉降核算',
      accuracy: '±0.3 mm',
      instrumentSpec: 'Trimble DiNi03 + 一等/监测Ⅱ级水准联测',
      thresholdKey: 'differentialSettlement'
    })
  } else {
    // hsr-ballastless (高速铁路无砟轨道 / CPIII 控制与变形)
    const pairCount = Math.max(4, Math.ceil(influenceLengthM / cp3SpacingM) + 1)
    const startKm = Math.floor(parsedStart.chainageM / 1_000) || 12
    const cp3Ids = generateTb10601CpiiiPointIds(startKm, pairCount)

    addItem({
      code: 'CP3',
      name: '高速铁路 CPIII 轨道控制网平面复测（TB 10601 7位编码）',
      mandatory: true,
      pointIdPrefix: `${String(Math.max(1, Math.min(99, Math.abs(startKm) || 12))).padStart(2, '0')}1`,
      pointIds: cp3Ids,
      sectionSpacingM: cp3SpacingM,
      unit: 'mm',
      warningValue: 0.6,
      alarmValue: 0.8,
      controlValue: 1.0,
      rateWarningMmPerDay: 0.2,
      rateAlarmMmPerDay: 0.3,
      rateControlMmPerDay: 0.5,
      freq: isOperational
        ? freqSet('1次/半年', '1次/季度', '1次/月（异常加密复测）')
        : freqSet('1次/周', '1次/2天', '1次/天（夜间天窗点自由设站）'),
      estimatedEpochs: Math.max(4, Math.round(epochsDaily * 0.3)),
      method: '0.5″全站仪自由设站边角交会法（每站观测4对CPIII点 · 3~4测回）',
      accuracy: '相邻点相对中误差 ≤ ±1.0 mm',
      instrumentSpec: 'Leica TM60/TS60 (0.5″ / 0.6mm+1ppm) + CPIII 专用棱镜组',
      thresholdKey: 'cpiiiPlane'
    })

    addItem({
      code: 'BM',
      name: 'CPIII 精密水准控制网高程变形监测',
      mandatory: true,
      pointIdPrefix: 'BM',
      pointIds: generateSequentialPointIds('BM', pairCount * 2),
      sectionSpacingM: cp3SpacingM,
      unit: 'mm',
      warningValue: 1.2,
      alarmValue: 1.6,
      controlValue: 2.0,
      rateWarningMmPerDay: 0.2,
      rateAlarmMmPerDay: 0.3,
      rateControlMmPerDay: 0.5,
      freq: isOperational
        ? freqSet('1次/半年', '1次/季度', '1次/月')
        : freqSet('1次/周', '1次/2天', '1次/天（矩形环往返测）'),
      estimatedEpochs: Math.max(4, Math.round(epochsDaily * 0.35)),
      method: 'CPIII 矩形闭合水准环（aBFFB · ±8√L / 左右路线 ±6√K）',
      accuracy: '每千米偶然中误差 M_Δ ≤ ±1.0 mm',
      instrumentSpec: 'Trimble DiNi03 / Leica LS15 (0.3mm/km) · aBFFB',
      thresholdKey: 'cpiiiHeight'
    })

    addItem({
      code: 'GDJ',
      name: '无砟轨道静态几何形位（轨距/水平/10m及30m弦长）',
      mandatory: true,
      pointIdPrefix: 'GDJ',
      pointIds: generateSequentialPointIds('GDJ', sectionCountForSpacing(10, 8)),
      sectionSpacingM: 10,
      unit: 'mm',
      warningValue: 1.2,
      alarmValue: 1.6,
      controlValue: 2.0,
      rateWarningMmPerDay: 0.2,
      rateAlarmMmPerDay: 0.3,
      rateControlMmPerDay: 0.5,
      freq: isOperational
        ? freqSet('1次/季度', '1次/月', '1次/周')
        : freqSet('1次/周', '1次/2天', '1次/天（天窗点轨检小车）'),
      estimatedEpochs: Math.max(4, Math.round(epochsDaily * 0.4)),
      method: '惯导/全站仪组合式轨道几何状态测量仪',
      accuracy: '±0.3 mm',
      instrumentSpec: 'Amberg GRP1000 / 轨检小车 + 0.5″ 全站仪设站',
      thresholdKey: 'slabTrackGeom'
    })

    addItem({
      code: 'QDC',
      name: '高铁线下桥梁墩台/路基工后沉降监测',
      mandatory: true,
      pointIdPrefix: 'QDC',
      pointIds: generateSequentialPointIds('QDC', sectionCountForSpacing(30, 6)),
      sectionSpacingM: 30,
      unit: 'mm',
      warningValue: 6.0,
      alarmValue: 8.0,
      controlValue: 10.0,
      rateWarningMmPerDay: 0.5,
      rateAlarmMmPerDay: 0.8,
      rateControlMmPerDay: 1.0,
      freq: freqSet('1次/月', '1次/周', '1次/2天'),
      estimatedEpochs: Math.max(6, Math.round(epochsDaily * 0.4)),
      method: '国家二等精密电子水准（aBFFB）',
      accuracy: '±0.5 mm',
      instrumentSpec: 'Trimble DiNi03 (0.3mm/km) + 二等水准基点联测',
      thresholdKey: 'subgradeSettlement'
    })
  }

  const standards = buildStandardsList(input.lineType, input.externalWorkType)
  const totalMonitoringPoints = items.reduce((sum, item) => sum + item.pointCount, 0)
  const controlPoints = input.lineType === 'hsr-ballastless' ? 6 : isStrict ? 6 : 4
  const benchmarkPoints = input.lineType === 'hsr-ballastless' ? 4 : isStrict ? 4 : 3
  const totalPoints = totalMonitoringPoints + controlPoints + benchmarkPoints
  const totalPointEpochs = items.reduce((sum, item) => sum + item.workloadPointEpochs, 0)
  const recommendedInstruments = [...new Set(items.map((item) => item.instrumentSpec))]

  const byItem: Record<string, number> = {}
  const thresholds: SchemeProjectProfilePayload['thresholds'] = {}
  for (const item of items) {
    byItem[item.code] = item.pointCount
    thresholds[item.code] = {
      unit: item.unit,
      warning: item.warningValue,
      alarm: item.alarmValue,
      control: item.controlValue,
      rateControl: item.rateControlMmPerDay,
      standardBasis: standards[0] ?? 'GB 50911-2013'
    }
  }

  const projectProfile: SchemeProjectProfilePayload = {
    projectId: `predesign-${projectCode.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    projectName,
    projectCode,
    lineType: input.lineType,
    externalWorkType: input.externalWorkType,
    protectionGrade: gradeCode,
    standards,
    coordinateSystem: input.coordinateSystem ?? 'CGCS2000 / 城市独立坐标系（联测既有线首级控制网）',
    elevationDatum: input.elevationDatum ?? '1985国家高程基准（联测既有二等水准基点）',
    thresholds,
    monitoringItems: items.map((item) => ({
      code: item.code,
      name: item.name,
      pointCount: item.pointCount,
      unit: item.unit,
      method: item.method,
      accuracy: item.accuracy,
      frequency: `常规 ${item.frequencyNormal} / 关键 ${item.frequencyCritical}`,
      warningValue: item.warningValue,
      alarmValue: item.alarmValue,
      controlValue: item.controlValue,
      rateControl: item.rateControlMmPerDay,
      thresholdKey: item.code
    })),
    pointCountSummary: {
      totalPoints,
      monitoringPoints: totalMonitoringPoints,
      controlPoints,
      benchmarkPoints,
      byItem
    },
    signoffRoles: {
      preparedBy: '',
      checkedBy: '',
      reviewedBy: '',
      approvedBy: ''
    },
    organization: input.organization ?? '（待填写监测/测绘实施单位）',
    clientName: input.clientName ?? '（待填写委托/建设单位）',
    location: input.location ?? `${startMileageStr} ~ ${endMileageStr}（影响区段长 ${influenceLengthM} m，最小净距 ${input.minClearanceM} m）`,
    date: new Date().toISOString().slice(0, 10),
    version: 'V1.0（方案预设计初稿）'
  }

  // Generate 4 deterministic Markdown tables
  const layoutTableMd = [
    '### 测点布设表',
    '',
    '| 编号 | 监测项目 | 必测/选测 | 测点编号范围 | 布设间距 (m) | 测点数 | 观测方法与精度 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...items.map((item) => {
      const idRange =
        item.pointIds.length > 1
          ? `${item.pointIds[0]} ~ ${item.pointIds[item.pointIds.length - 1]}`
          : (item.pointIds[0] ?? '—')
      return `| ${item.code} | ${item.name} | ${item.mandatory ? '必测' : '选测'} | ${idRange} | ${item.sectionSpacingM} | ${item.pointCount} | ${item.method}（${item.accuracy}） |`
    }),
    `| 合计 | 监测点总计（另设平面控制点 ${controlPoints} 个、高程基准点 ${benchmarkPoints} 个） | — | — | — | ${totalMonitoringPoints} | 总计 ${totalPoints} 点 |`
  ].join('\n')

  const thresholdTableMd = [
    '### 控制指标表',
    '',
    '| 编号 | 监测项目 | 单位 | 预警值（黄色） | 报警值（橙色） | 控制值（红色） | 速率预警/报警/控制 (/d) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...items.map(
      (item) =>
        `| ${item.code} | ${item.name} | ${item.unit} | ${item.warningValue} | ${item.alarmValue} | ${item.controlValue} | ${item.rateWarningMmPerDay} / ${item.rateAlarmMmPerDay} / ${item.rateControlMmPerDay} |`
    )
  ].join('\n')

  const frequencyTableMd = [
    '### 监测频率表',
    '',
    '| 编号 | 监测项目 | 常规施工/运营期 | 关键工况/加密期 | 近距穿越/应急期 |',
    '| --- | --- | --- | --- | --- |',
    ...items.map(
      (item) =>
        `| ${item.code} | ${item.name} | ${item.frequencyNormal} | ${item.frequencyCritical} | ${item.frequencyCrossing} |`
    )
  ].join('\n')

  const instrumentWorkloadTableMd = [
    '### 仪器配置与工作量估算表',
    '',
    '| 编号 | 监测项目 | 推荐仪器配置与作业规程 | 测点数 | 预计期次 | 预计工作量（点·次） |',
    '| --- | --- | --- | --- | --- | --- |',
    ...items.map(
      (item) =>
        `| ${item.code} | ${item.name} | ${item.instrumentSpec} | ${item.pointCount} | ${item.estimatedEpochs} | ${item.workloadPointEpochs} |`
    ),
    `| 合计 | 监测工作量总估算（预计工期 ${durationDays} 天） | — | ${totalMonitoringPoints} | — | ${totalPointEpochs} |`
  ].join('\n')

  const combinedAppendixMarkdown = [
    layoutTableMd,
    '',
    thresholdTableMd,
    '',
    frequencyTableMd,
    '',
    instrumentWorkloadTableMd
  ].join('\n')

  return {
    projectName,
    projectCode,
    lineType: input.lineType,
    externalWorkType: input.externalWorkType,
    templateKind,
    protectionGrade: gradeZh,
    protectionGradeCode: gradeCode,
    protectionGradeBasisZh: basisZh,
    mileageRange: {
      startMileage: startMileageStr,
      endMileage: endMileageStr,
      influenceLengthM
    },
    standards,
    monitoringItems: items,
    workloadSummary: {
      totalMonitoringPoints,
      controlPoints,
      benchmarkPoints,
      totalPoints,
      totalPointEpochs,
      estimatedDurationDays: durationDays,
      recommendedInstruments
    },
    projectProfile,
    markdownTables: {
      layoutTableMd,
      thresholdTableMd,
      frequencyTableMd,
      instrumentWorkloadTableMd,
      combinedAppendixMarkdown
    }
  }
}

// ======================= 2. Horizontal Alignment Curve Engine (Euler Spiral + Arc) =======================

// 16-point Gauss-Legendre nodes and weights on [-1, 1] for exact Clothoid Fresnel quadrature (< 1e-15 error)
const GL16_NODES = [
  -0.9894009349916499, -0.9445750230732326, -0.8656312023878318, -0.755404408355003,
  -0.6178762444026438, -0.4580167776572274, -0.2816035507792589, -0.09501250983763744,
  0.09501250983763744, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
  0.755404408355003, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499
]
const GL16_WEIGHTS = [
  0.0271524594117541, 0.0622535239386479, 0.0951585116824928, 0.124628971255534,
  0.149595988816577, 0.169156519395003, 0.182603415044924, 0.189450610455069,
  0.189450610455069, 0.182603415044924, 0.169156519395003, 0.149595988816577,
  0.124628971255534, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541
]

function integrateClothoidLocal(l: number, radiusM: number, ls: number): { u: number; v: number } {
  if (l <= 0 || ls <= 0) return { u: 0, v: 0 }
  const half = 0.5 * l
  const k = 1 / (2 * radiusM * ls)
  let sumCos = 0
  let sumSin = 0
  for (let i = 0; i < 16; i += 1) {
    const t = half * (GL16_NODES[i]! + 1)
    const theta = k * t * t
    const w = GL16_WEIGHTS[i]!
    sumCos += w * Math.cos(theta)
    sumSin += w * Math.sin(theta)
  }
  return { u: half * sumCos, v: half * sumSin }
}

export interface HorizontalAlignmentCurveInput {
  /** Intersection point JD Northing X (m). */
  jdX: number
  /** Intersection point JD Easting Y (m). */
  jdY: number
  /** Intersection point JD chainage (m). */
  jdChainageM: number
  /** Entry tangent azimuth clockwise from North (deg). */
  startAzimuthDeg: number
  /** Positive deflection angle α (deg), 0 < α < 180. */
  deflectionAngleDeg: number
  /** Turn direction along increasing chainage: 'right' (+1) or 'left' (-1). */
  turnDirection: 'left' | 'right'
  /** Circular curve radius R (m). */
  radiusM: number
  /** Entry Euler spiral length Ls1 (m), >= 0. */
  spiralLength1M: number
  /** Exit Euler spiral length Ls2 (m), >= 0 (defaults to spiralLength1M). */
  spiralLength2M?: number
  /** Explicit chainages (m) to evaluate. */
  chainagesM?: readonly number[]
  /** Station interval (m) when chainagesM is omitted (default 20 m). */
  stationIntervalM?: number
  /** Lateral offsets (m, left negative / right positive). Default [0]. */
  lateralOffsetsM?: readonly number[]
  chainagePrefix?: string
}

export type HorizontalSegmentKind =
  | 'straight-in'
  | 'spiral-in'
  | 'circular-arc'
  | 'spiral-out'
  | 'straight-out'

export interface HorizontalCurveKeyPoint {
  code: 'ZH' | 'HY' | 'QZ' | 'YH' | 'HZ'
  chainageM: number
  chainageFormatted: string
  x: number
  y: number
  azimuthDeg: number
}

export interface HorizontalCurveEvaluatedPoint {
  pointId: string
  chainageM: number
  chainageFormatted: string
  offsetM: number
  x: number
  y: number
  azimuthDeg: number
  segment: HorizontalSegmentKind
}

export interface HorizontalAlignmentCurveResult {
  conventionNote: string
  elements: {
    radiusM: number
    deflectionAngleDeg: number
    turnDirection: 'left' | 'right'
    spiralLength1M: number
    spiralLength2M: number
    beta01Deg: number
    beta02Deg: number
    circularArcAngleDeg: number
    m1M: number
    p1M: number
    m2M: number
    p2M: number
    tangent1M: number
    tangent2M: number
    circularArcLengthM: number
    totalCurveLengthM: number
    externalDistanceM: number
    cutOffM: number
    startAzimuthDeg: number
    endAzimuthDeg: number
  }
  keyStations: {
    JD: { chainageM: number; chainageFormatted: string; x: number; y: number }
    circleCenter: { x: number; y: number }
    ZH: HorizontalCurveKeyPoint
    HY: HorizontalCurveKeyPoint
    QZ: HorizontalCurveKeyPoint
    YH: HorizontalCurveKeyPoint
    HZ: HorizontalCurveKeyPoint
  }
  points: HorizontalCurveEvaluatedPoint[]
}

export function computeHorizontalAlignmentCurve(
  input: HorizontalAlignmentCurveInput
): HorizontalAlignmentCurveResult {
  const R = input.radiusM
  const ls1 = Math.max(0, input.spiralLength1M)
  const ls2 = Math.max(0, input.spiralLength2M ?? ls1)
  const alphaDeg = input.deflectionAngleDeg
  const prefix = input.chainagePrefix ?? 'K'

  if (!(R > 0) || !Number.isFinite(R)) {
    throw new Error('radiusM must be a positive finite number.')
  }
  if (!(alphaDeg > 0 && alphaDeg < 180) || !Number.isFinite(alphaDeg)) {
    throw new Error('deflectionAngleDeg must be strictly between 0 and 180 degrees.')
  }

  const alphaRad = alphaDeg * DEG_TO_RAD
  const beta01 = ls1 / (2 * R)
  const beta02 = ls2 / (2 * R)
  const arcAngleRad = alphaRad - beta01 - beta02
  if (arcAngleRad < -1e-9) {
    throw new Error(
      `Spiral lengths Ls1 (${ls1}m) + Ls2 (${ls2}m) exceed available deflection angle (${alphaDeg}°).`
    )
  }
  const safeArcAngleRad = Math.max(0, arcAngleRad)

  const sp1End = integrateClothoidLocal(ls1, R, ls1)
  const sp2End = integrateClothoidLocal(ls2, R, ls2)

  const p1 = ls1 > 0 ? sp1End.v - R * (1 - Math.cos(beta01)) : 0
  const m1 = ls1 > 0 ? sp1End.u - R * Math.sin(beta01) : 0
  const p2 = ls2 > 0 ? sp2End.v - R * (1 - Math.cos(beta02)) : 0
  const m2 = ls2 > 0 ? sp2End.u - R * Math.sin(beta02) : 0

  const sinA = Math.sin(alphaRad)
  const cosA = Math.cos(alphaRad)
  const T1 = m1 + (R + p2 - (R + p1) * cosA) / sinA
  const T2 = m2 + (R + p1 - (R + p2) * cosA) / sinA
  const Ly = R * safeArcAngleRad
  const L = ls1 + Ly + ls2
  const q = T1 + T2 - L

  const turnSign = input.turnDirection === 'right' ? 1 : -1
  const az1Rad = normalizeAzimuthDeg(input.startAzimuthDeg) * DEG_TO_RAD
  const az2Rad = az1Rad + turnSign * alphaRad
  const az1Deg = normalizeAzimuthDeg(az1Rad * RAD_TO_DEG)
  const az2Deg = normalizeAzimuthDeg(az2Rad * RAD_TO_DEG)

  const zhX = input.jdX - T1 * Math.cos(az1Rad)
  const zhY = input.jdY - T1 * Math.sin(az1Rad)
  const hzX = input.jdX + T2 * Math.cos(az2Rad)
  const hzY = input.jdY + T2 * Math.sin(az2Rad)

  // Local frame at ZH: +u along az1Rad, +v toward turnSign * right-normal
  const localFromZhToWorld = (u: number, v: number): { x: number; y: number } => ({
    x: zhX + u * Math.cos(az1Rad) - turnSign * v * Math.sin(az1Rad),
    y: zhY + u * Math.sin(az1Rad) + turnSign * v * Math.cos(az1Rad)
  })

  // Reverse local frame at HZ: +u along (az2Rad + π), +v toward (-turnSign) * right-normal(az2Rad + π)
  // Note: right-normal of (az2Rad + π) is (+sin(az2), -cos(az2)), so (-turnSign)*right-normal = (-turnSign*sin(az2), +turnSign*cos(az2)),
  // which points INWARD toward the circle center!
  const localFromHzBackToWorld = (u: number, v: number): { x: number; y: number } => ({
    x: hzX - u * Math.cos(az2Rad) - turnSign * v * Math.sin(az2Rad),
    y: hzY - u * Math.sin(az2Rad) + turnSign * v * Math.cos(az2Rad)
  })

  const circleCenter = localFromZhToWorld(m1, R + p1)

  const zhChainage = input.jdChainageM - T1
  const hyChainage = zhChainage + ls1
  const yhChainage = hyChainage + Ly
  const hzChainage = yhChainage + ls2
  const qzChainage = zhChainage + 0.5 * L

  const evaluateCenterline = (
    chainageM: number
  ): { x: number; y: number; azimuthRad: number; segment: HorizontalSegmentKind } => {
    if (chainageM <= zhChainage + 1e-9) {
      const ds = chainageM - zhChainage
      return {
        x: zhX + ds * Math.cos(az1Rad),
        y: zhY + ds * Math.sin(az1Rad),
        azimuthRad: az1Rad,
        segment: 'straight-in'
      }
    }
    if (ls1 > 0 && chainageM <= hyChainage + 1e-9) {
      const l = Math.min(ls1, Math.max(0, chainageM - zhChainage))
      const loc = integrateClothoidLocal(l, R, ls1)
      const pt = localFromZhToWorld(loc.u, loc.v)
      return {
        x: pt.x,
        y: pt.y,
        azimuthRad: az1Rad + turnSign * ((l * l) / (2 * R * ls1)),
        segment: 'spiral-in'
      }
    }
    if (chainageM <= yhChainage + 1e-9) {
      const phi = (chainageM - hyChainage) / R
      const theta = az1Rad + turnSign * (beta01 + phi)
      return {
        x: circleCenter.x + turnSign * R * Math.sin(theta),
        y: circleCenter.y - turnSign * R * Math.cos(theta),
        azimuthRad: theta,
        segment: 'circular-arc'
      }
    }
    if (ls2 > 0 && chainageM <= hzChainage + 1e-9) {
      const lPrime = Math.min(ls2, Math.max(0, hzChainage - chainageM))
      const loc = integrateClothoidLocal(lPrime, R, ls2)
      const pt = localFromHzBackToWorld(loc.u, loc.v)
      return {
        x: pt.x,
        y: pt.y,
        azimuthRad: az2Rad - turnSign * ((lPrime * lPrime) / (2 * R * ls2)),
        segment: 'spiral-out'
      }
    }
    const ds = chainageM - hzChainage
    return {
      x: hzX + ds * Math.cos(az2Rad),
      y: hzY + ds * Math.sin(az2Rad),
      azimuthRad: az2Rad,
      segment: 'straight-out'
    }
  }

  const makeKeyPoint = (
    code: HorizontalCurveKeyPoint['code'],
    k: number
  ): HorizontalCurveKeyPoint => {
    const ev = evaluateCenterline(k)
    return {
      code,
      chainageM: round(k, 4),
      chainageFormatted: formatSchemeChainage(k, prefix),
      x: round(ev.x, 4),
      y: round(ev.y, 4),
      azimuthDeg: round(normalizeAzimuthDeg(ev.azimuthRad * RAD_TO_DEG), 6)
    }
  }

  const ZH = makeKeyPoint('ZH', zhChainage)
  const HY = makeKeyPoint('HY', hyChainage)
  const QZ = makeKeyPoint('QZ', qzChainage)
  const YH = makeKeyPoint('YH', yhChainage)
  const HZ = makeKeyPoint('HZ', hzChainage)
  const externalDistanceM = Math.hypot(QZ.x - input.jdX, QZ.y - input.jdY)

  // Determine evaluation chainages
  let evalChainages: number[]
  if (input.chainagesM && input.chainagesM.length > 0) {
    evalChainages = [...input.chainagesM]
  } else {
    const step = Math.max(1, input.stationIntervalM ?? 20)
    const startK = Math.floor(zhChainage / step) * step
    const endK = Math.ceil(hzChainage / step) * step
    const set = new Set<number>([zhChainage, hyChainage, qzChainage, yhChainage, hzChainage])
    for (let k = startK; k <= endK + 1e-6; k += step) {
      if (k >= zhChainage - step && k <= hzChainage + step) {
        set.add(round(k, 4))
      }
    }
    evalChainages = [...set].sort((a, b) => a - b)
  }

  const offsets =
    input.lateralOffsetsM && input.lateralOffsetsM.length > 0 ? [...input.lateralOffsetsM] : [0]

  const keyCodeByChainage = (k: number): string | null => {
    if (Math.abs(k - zhChainage) < 1e-3) return 'ZH'
    if (Math.abs(k - hyChainage) < 1e-3) return 'HY'
    if (Math.abs(k - qzChainage) < 1e-3) return 'QZ'
    if (Math.abs(k - yhChainage) < 1e-3) return 'YH'
    if (Math.abs(k - hzChainage) < 1e-3) return 'HZ'
    return null
  }

  const points: HorizontalCurveEvaluatedPoint[] = []
  let seq = 1
  for (const k of evalChainages) {
    const center = evaluateCenterline(k)
    const azDeg = normalizeAzimuthDeg(center.azimuthRad * RAD_TO_DEG)
    const keyTag = keyCodeByChainage(k)
    for (const offset of offsets) {
      // Right-hand normal in NE: (-sin θ, +cos θ) -> left negative, right positive
      const x = center.x - offset * Math.sin(center.azimuthRad)
      const y = center.y + offset * Math.cos(center.azimuthRad)
      const offsetSuffix =
        Math.abs(offset) < 1e-6 ? '' : offset < 0 ? `_L${Math.abs(offset)}` : `_R${offset}`
      const baseId = keyTag ?? `P${String(seq).padStart(3, '0')}`
      points.push({
        pointId: `${baseId}${offsetSuffix}`,
        chainageM: round(k, 4),
        chainageFormatted: formatSchemeChainage(k, prefix),
        offsetM: round(offset, 3),
        x: round(x, 4),
        y: round(y, 4),
        azimuthDeg: round(azDeg, 6),
        segment: center.segment
      })
    }
    if (!keyTag) seq += 1
  }

  return {
    conventionNote:
      '中国工程测量平面坐标系（X=北向/N，Y=东向/E，方位角 α=atan2(ΔY, ΔX) 顺时针起算，边桩偏距左负右正）。',
    elements: {
      radiusM: round(R, 3),
      deflectionAngleDeg: round(alphaDeg, 6),
      turnDirection: input.turnDirection,
      spiralLength1M: round(ls1, 3),
      spiralLength2M: round(ls2, 3),
      beta01Deg: round(beta01 * RAD_TO_DEG, 6),
      beta02Deg: round(beta02 * RAD_TO_DEG, 6),
      circularArcAngleDeg: round(safeArcAngleRad * RAD_TO_DEG, 6),
      m1M: round(m1, 4),
      p1M: round(p1, 4),
      m2M: round(m2, 4),
      p2M: round(p2, 4),
      tangent1M: round(T1, 4),
      tangent2M: round(T2, 4),
      circularArcLengthM: round(Ly, 4),
      totalCurveLengthM: round(L, 4),
      externalDistanceM: round(externalDistanceM, 4),
      cutOffM: round(q, 4),
      startAzimuthDeg: round(az1Deg, 6),
      endAzimuthDeg: round(az2Deg, 6)
    },
    keyStations: {
      JD: {
        chainageM: round(input.jdChainageM, 4),
        chainageFormatted: formatSchemeChainage(input.jdChainageM, prefix),
        x: round(input.jdX, 4),
        y: round(input.jdY, 4)
      },
      circleCenter: {
        x: round(circleCenter.x, 4),
        y: round(circleCenter.y, 4)
      },
      ZH,
      HY,
      QZ,
      YH,
      HZ
    },
    points
  }
}

// ======================= 3. Parabolic Vertical Curve Engine =======================

export interface VerticalCurveInput {
  vpiChainageM: number
  vpiElevationM: number
  /** Entry grade i1 in permille (‰), e.g. +12 for +1.2% uphill. */
  grade1Permille: number
  /** Exit grade i2 in permille (‰), e.g. -8 for -0.8% downhill. */
  grade2Permille: number
  /** Vertical curve radius Rv (m) > 0. */
  radiusM: number
  chainagesM?: readonly number[]
  stationIntervalM?: number
  chainagePrefix?: string
}

export interface VerticalCurvePointResult {
  chainageM: number
  chainageFormatted: string
  tangentElevationM: number
  /** Vertical offset y from piecewise tangent to curve (negative for crest, positive for sag). */
  tangentOffsetM: number
  designElevationM: number
  gradePermille: number
  segment: 'grade-in' | 'vertical-curve' | 'grade-out'
}

export interface VerticalCurveResult {
  curveType: 'crest' | 'sag' | 'straight'
  omegaPermille: number
  radiusM: number
  curveLengthM: number
  tangentLengthM: number
  externalDistanceM: number
  bvc: { chainageM: number; chainageFormatted: string; elevationM: number }
  vpi: { chainageM: number; chainageFormatted: string; elevationM: number; curveElevationM: number }
  evc: { chainageM: number; chainageFormatted: string; elevationM: number }
  points: VerticalCurvePointResult[]
}

export function computeVerticalCurveElevation(input: VerticalCurveInput): VerticalCurveResult {
  const Rv = input.radiusM
  if (!(Rv > 0) || !Number.isFinite(Rv)) {
    throw new Error('Vertical curve radiusM must be a positive finite number.')
  }
  const prefix = input.chainagePrefix ?? 'K'
  const i1 = input.grade1Permille / 1_000
  const i2 = input.grade2Permille / 1_000
  const omega = i2 - i1
  const curveType: VerticalCurveResult['curveType'] =
    Math.abs(omega) < 1e-12 ? 'straight' : omega < 0 ? 'crest' : 'sag'
  const sign = omega >= 0 ? 1 : -1

  const L = Rv * Math.abs(omega)
  const T = 0.5 * L
  const E = (T * T) / (2 * Rv)

  const bvcChainage = input.vpiChainageM - T
  const evcChainage = input.vpiChainageM + T
  const bvcElev = input.vpiElevationM - T * i1
  const evcElev = input.vpiElevationM + T * i2
  const vpiCurveElev = input.vpiElevationM + (curveType === 'straight' ? 0 : sign * E)

  let evalChainages: number[]
  if (input.chainagesM && input.chainagesM.length > 0) {
    evalChainages = [...input.chainagesM]
  } else {
    const step = Math.max(1, input.stationIntervalM ?? 20)
    const set = new Set<number>([bvcChainage, input.vpiChainageM, evcChainage])
    const startK = Math.floor(bvcChainage / step) * step
    const endK = Math.ceil(evcChainage / step) * step
    for (let k = startK; k <= endK + 1e-6; k += step) {
      set.add(round(k, 4))
    }
    evalChainages = [...set].sort((a, b) => a - b)
  }

  const points: VerticalCurvePointResult[] = evalChainages.map((k) => {
    if (curveType === 'straight' || k <= bvcChainage + 1e-9) {
      const h = input.vpiElevationM + (k - input.vpiChainageM) * i1
      return {
        chainageM: round(k, 4),
        chainageFormatted: formatSchemeChainage(k, prefix),
        tangentElevationM: round(h, 4),
        tangentOffsetM: 0,
        designElevationM: round(h, 4),
        gradePermille: round(input.grade1Permille, 3),
        segment: 'grade-in'
      }
    }
    if (k >= evcChainage - 1e-9) {
      const h = input.vpiElevationM + (k - input.vpiChainageM) * i2
      return {
        chainageM: round(k, 4),
        chainageFormatted: formatSchemeChainage(k, prefix),
        tangentElevationM: round(h, 4),
        tangentOffsetM: 0,
        designElevationM: round(h, 4),
        gradePermille: round(input.grade2Permille, 3),
        segment: 'grade-out'
      }
    }
    // Inside parabolic vertical curve: piecewise tangent offset is symmetric around VPI!
    const onEntryHalf = k <= input.vpiChainageM
    const xNear = onEntryHalf ? k - bvcChainage : evcChainage - k
    const tangentElev = onEntryHalf
      ? input.vpiElevationM + (k - input.vpiChainageM) * i1
      : input.vpiElevationM + (k - input.vpiChainageM) * i2
    const offset = sign * ((xNear * xNear) / (2 * Rv))
    const designElev = tangentElev + offset
    const gradePermille = (i1 + (omega / L) * (k - bvcChainage)) * 1_000

    return {
      chainageM: round(k, 4),
      chainageFormatted: formatSchemeChainage(k, prefix),
      tangentElevationM: round(tangentElev, 4),
      tangentOffsetM: round(offset, 5),
      designElevationM: round(designElev, 4),
      gradePermille: round(gradePermille, 3),
      segment: 'vertical-curve'
    }
  })

  return {
    curveType,
    omegaPermille: round(omega * 1_000, 4),
    radiusM: round(Rv, 3),
    curveLengthM: round(L, 4),
    tangentLengthM: round(T, 4),
    externalDistanceM: round(E, 5),
    bvc: {
      chainageM: round(bvcChainage, 4),
      chainageFormatted: formatSchemeChainage(bvcChainage, prefix),
      elevationM: round(bvcElev, 4)
    },
    vpi: {
      chainageM: round(input.vpiChainageM, 4),
      chainageFormatted: formatSchemeChainage(input.vpiChainageM, prefix),
      elevationM: round(input.vpiElevationM, 4),
      curveElevationM: round(vpiCurveElev, 4)
    },
    evc: {
      chainageM: round(evcChainage, 4),
      chainageFormatted: formatSchemeChainage(evcChainage, prefix),
      elevationM: round(evcElev, 4)
    },
    points
  }
}

// ======================= 4. Field-Controller Stakeout Export =======================

export type StakeoutExportFormat = 'csv' | 'leica-gsi' | 'trimble-csv'

export interface StakeoutExportPoint {
  pointId: string
  chainageFormatted?: string
  offsetM?: number
  /** Northing X (m) */
  x: number
  /** Easting Y (m) */
  y: number
  /** Elevation H (m) */
  elevationM?: number
  azimuthDeg?: number
  turnAngleDms?: string
  distanceM?: number
  code?: string
}

function formatGsi16SignedMm10(valueM: number): string {
  const sign = valueM < 0 ? '-' : '+'
  // Unit ..10 = 0.1 mm (1e-4 m)
  const units = Math.round(Math.abs(valueM) * 10_000)
  return `${sign}${String(units).padStart(16, '0')}`
}

function formatGsi16PointId(id: string): string {
  const cleaned = id.replace(/\s+/g, '_').slice(0, 16)
  return `+${cleaned.padStart(16, '0')}`
}

/**
 * Exports stakeout coordinate/polar points in field-controller-ready text formats:
 * - 'csv': standard UTF-8 engineering stakeout CSV
 * - 'leica-gsi': Leica GSI-16 coordinate upload format (WI 11 PointID, 81 Easting Y, 82 Northing X, 83 Height H)
 * - 'trimble-csv': Trimble Access PNEZD (Point, Northing, Easting, Elevation, Description) CSV
 */
export function exportStakeoutControllerText(
  points: readonly StakeoutExportPoint[],
  format: StakeoutExportFormat
): string {
  if (format === 'leica-gsi') {
    return points
      .map((pt, index) => {
        const lineNo = String(index + 1).padStart(4, '0')
        const w11 = `*11${lineNo}${formatGsi16PointId(pt.pointId)}`
        const w81 = `81..10${formatGsi16SignedMm10(pt.y)}`
        const w82 = `82..10${formatGsi16SignedMm10(pt.x)}`
        const w83 = `83..10${formatGsi16SignedMm10(pt.elevationM ?? 0)}`
        return `${w11} ${w81} ${w82} ${w83}`
      })
      .join('\n')
  }

  if (format === 'trimble-csv') {
    const lines = ['Point,Northing,Easting,Elevation,Code']
    for (const pt of points) {
      const code = pt.code ?? pt.chainageFormatted ?? 'STK'
      lines.push(
        `${pt.pointId},${pt.x.toFixed(4)},${pt.y.toFixed(4)},${(pt.elevationM ?? 0).toFixed(4)},${code}`
      )
    }
    return lines.join('\n')
  }

  // Default: 'csv'
  const lines = [
    'PointID,Chainage,Offset_m,X_North_m,Y_East_m,Elevation_m,Azimuth_deg,TurnAngle_DMS,Distance_m,Code'
  ]
  for (const pt of points) {
    lines.push(
      [
        pt.pointId,
        pt.chainageFormatted ?? '',
        pt.offsetM !== undefined ? pt.offsetM.toFixed(3) : '0.000',
        pt.x.toFixed(4),
        pt.y.toFixed(4),
        pt.elevationM !== undefined ? pt.elevationM.toFixed(4) : '',
        pt.azimuthDeg !== undefined ? pt.azimuthDeg.toFixed(6) : '',
        pt.turnAngleDms ?? '',
        pt.distanceM !== undefined ? pt.distanceM.toFixed(4) : '',
        pt.code ?? ''
      ].join(',')
    )
  }
  return lines.join('\n')
}
