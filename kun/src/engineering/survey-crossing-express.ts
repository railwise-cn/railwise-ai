/**
 * Automated Crossing High-Frequency Express Report Engine
 * （穿越工况高频监测联合快报引擎：15min / 2h / 4h 自动化全站仪 + 静力水准）
 *
 * Productizes the di-bao-monitoring crossing express workflow:
 * - Supports 15min / 2h / 4h high-frequency cadences across 4 crossing stages
 * - Separates automated total station (settlement / horizontal / convergence)
 *   and static leveling (e.g. 上海华桓静力水准) data lineages
 * - Evaluates dual-line thresholds (cumulative value line + equivalent daily rate line)
 * - Produces deterministic extremes, exceedance lists, concise IM/DingTalk quick-bulletin text,
 *   and structured Markdown crossing express report clearly marked as an AI-assisted draft.
 */

import JSZip from 'jszip'

export type CrossingStage =
  | 'approaching'
  | 'directly-under'
  | 'passing-tail'
  | 'post-crossing'

export type CrossingWindowInterval = '15min' | '2h' | '4h'

export type TotalStationItemType = 'settlement' | 'horizontal' | 'convergence'

export type CrossingAlertState = 'normal' | 'warning' | 'alarm'

export interface TotalStationCrossingRecord {
  pointId: string
  itemType: TotalStationItemType
  prevMm: number
  currentMm: number
  cumulativeMm: number
  timestampIso: string
}

export interface StaticLevelCrossingRecord {
  pointId: string
  prevMm: number
  currentMm: number
  cumulativeMm: number
  temperatureC?: number
  timestampIso: string
}

export interface CrossingThresholds {
  warningCumulativeMm: number
  alarmCumulativeMm: number
  warningRateMmPerDay: number
  alarmRateMmPerDay: number
}

export interface CrossingExpressReportInput {
  projectName: string
  lineSection: string
  crossingStage: CrossingStage
  windowInterval: CrossingWindowInterval
  windowStartIso: string
  windowEndIso: string
  totalStationRecords: readonly TotalStationCrossingRecord[]
  staticLevelRecords: readonly StaticLevelCrossingRecord[]
  thresholds: CrossingThresholds
  /** Optional field condition note (e.g. shield ring number, face position). */
  workCondition?: string
  /** Optional sign convention note. */
  signConventionNote?: string
  /** Optional report serial number. */
  reportNumber?: string
}

export type CrossingRecordSource = 'total-station' | 'static-level'

export interface EvaluatedCrossingRecord {
  source: CrossingRecordSource
  itemType: TotalStationItemType
  pointId: string
  prevMm: number
  currentMm: number
  windowDeltaMm: number
  cumulativeMm: number
  equivalentDailyRateMmPerDay: number
  temperatureC?: number
  timestampIso: string
  cumulativeAlertState: CrossingAlertState
  rateAlertState: CrossingAlertState
  alertState: CrossingAlertState
  triggerBasis: ReadonlyArray<'cumulative' | 'rate'>
}

export interface CrossingExtremePoint {
  pointId: string
  deltaMm: number
  cumulativeMm: number
  equivalentDailyRateMmPerDay: number
  timestampIso: string
}

export interface CrossingItemSummary {
  source: CrossingRecordSource
  itemType: TotalStationItemType
  groupKey: string
  labelZh: string
  pointCount: number
  maxPositiveDelta: CrossingExtremePoint | null
  maxNegativeDelta: CrossingExtremePoint | null
  maxAbsDelta: CrossingExtremePoint | null
  maxPositiveCumulative: CrossingExtremePoint | null
  maxNegativeCumulative: CrossingExtremePoint | null
  maxAbsCumulative: CrossingExtremePoint | null
  maxAbsRate: CrossingExtremePoint | null
  alertState: CrossingAlertState
  exceededCount: number
  temperatureRangeC?: {
    minC: number
    maxC: number
    meanC: number
  }
}

export interface CrossingExpressReportResult {
  projectName: string
  lineSection: string
  crossingStage: CrossingStage
  crossingStageLabelZh: string
  windowInterval: CrossingWindowInterval
  windowIntervalLabelZh: string
  windowStartIso: string
  windowEndIso: string
  nominalIntervalHours: number
  effectiveWindowHours: number
  thresholds: CrossingThresholds
  totalPointCount: number
  totalStationCount: number
  staticLevelCount: number
  records: EvaluatedCrossingRecord[]
  itemSummaries: CrossingItemSummary[]
  /** Worst alert level on the cumulative deformation control line. */
  cumulativeAlertState: CrossingAlertState
  /** Worst alert level on the equivalent daily rate control line. */
  rateAlertState: CrossingAlertState
  /** Combined dual-line overall alert state: max(cumulativeAlertState, rateAlertState). */
  overallAlertState: CrossingAlertState
  hasAlert: boolean
  exceededPoints: EvaluatedCrossingRecord[]
  exceededPointSummaries: string[]
  draftNoticeZh: string
  imBulletinText: string
  expressReportMarkdown: string
}

export const CROSSING_EXPRESS_DRAFT_NOTICE_ZH =
  'AI 辅助审阅草稿，须经监测工程师复核签认'

const STAGE_LABEL_ZH: Record<CrossingStage, string> = {
  approaching: '临近穿越前阶段（掘进逼近影响区）',
  'directly-under': '正穿/近距下穿关键阶段（正投影影响区）',
  'passing-tail': '盾尾通过与同步注浆阶段',
  'post-crossing': '穿后稳定跟踪阶段'
}

const INTERVAL_META: Record<CrossingWindowInterval, { hours: number; labelZh: string }> = {
  '15min': { hours: 0.25, labelZh: '15分钟高频快报' },
  '2h': { hours: 2, labelZh: '2小时高频快报' },
  '4h': { hours: 4, labelZh: '4小时常规加密快报' }
}

const ITEM_LABEL_ZH: Record<TotalStationItemType, string> = {
  settlement: '沉降监测',
  horizontal: '水平位移监测',
  convergence: '净空收敛监测'
}

const ALERT_LABEL_ZH: Record<CrossingAlertState, string> = {
  normal: '正常',
  warning: '预警（黄色）',
  alarm: '报警（红色）'
}

const ALERT_RANK: Record<CrossingAlertState, number> = {
  normal: 0,
  warning: 1,
  alarm: 2
}

function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function maxAlert(a: CrossingAlertState, b: CrossingAlertState): CrossingAlertState {
  return ALERT_RANK[a] >= ALERT_RANK[b] ? a : b
}

function evaluateLimit(absValue: number, warningLimit: number, alarmLimit: number): CrossingAlertState {
  if (absValue >= alarmLimit) return 'alarm'
  if (absValue >= warningLimit) return 'warning'
  return 'normal'
}

function resolveWindowHours(
  windowStartIso: string,
  windowEndIso: string,
  nominalHours: number
): number {
  const startMs = Date.parse(windowStartIso)
  const endMs = Date.parse(windowEndIso)
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    const hours = (endMs - startMs) / 3_600_000
    if (hours > 0) return round(hours, 6)
  }
  return nominalHours
}

function toExtreme(record: EvaluatedCrossingRecord): CrossingExtremePoint {
  return {
    pointId: record.pointId,
    deltaMm: record.windowDeltaMm,
    cumulativeMm: record.cumulativeMm,
    equivalentDailyRateMmPerDay: record.equivalentDailyRateMmPerDay,
    timestampIso: record.timestampIso
  }
}

function formatSigned(value: number, digits = 2): string {
  const rounded = round(value, digits)
  const fixed = Math.abs(rounded) < 10 ** -(digits + 1) ? (0).toFixed(digits) : rounded.toFixed(digits)
  return rounded > 0 ? `+${fixed}` : fixed
}

function formatExtremeBrief(
  pt: CrossingExtremePoint | null,
  field: 'deltaMm' | 'cumulativeMm' | 'equivalentDailyRateMmPerDay',
  unit: string
): string {
  if (!pt) return '无'
  return `${pt.pointId}(${formatSigned(pt[field], 2)}${unit})`
}

function buildGroupLabel(source: CrossingRecordSource, itemType: TotalStationItemType): string {
  if (source === 'static-level') {
    return '静力水准·结构沉降（上海华桓口径）'
  }
  return `自动化全站仪·${ITEM_LABEL_ZH[itemType]}`
}

function validateThresholds(thresholds: CrossingThresholds): void {
  const fields: Array<[string, number]> = [
    ['warningCumulativeMm', thresholds.warningCumulativeMm],
    ['alarmCumulativeMm', thresholds.alarmCumulativeMm],
    ['warningRateMmPerDay', thresholds.warningRateMmPerDay],
    ['alarmRateMmPerDay', thresholds.alarmRateMmPerDay]
  ]
  for (const [name, value] of fields) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`穿越快报阈值参数 ${name} 必须为大于 0 的有限数值`)
    }
  }
  if (thresholds.warningCumulativeMm > thresholds.alarmCumulativeMm) {
    throw new Error('累计预警阈值 warningCumulativeMm 不得大于累计报警阈值 alarmCumulativeMm')
  }
  if (thresholds.warningRateMmPerDay > thresholds.alarmRateMmPerDay) {
    throw new Error('速率预警阈值 warningRateMmPerDay 不得大于速率报警阈值 alarmRateMmPerDay')
  }
}

function buildActionGuidanceZh(
  alertState: CrossingAlertState,
  stage: CrossingStage,
  interval: CrossingWindowInterval
): string {
  if (alertState === 'alarm') {
    return '已触发报警阈值：立即启动人工独立复测与现场巡视，通知建设、运营及盾构施工方核查掘进土压/注浆参数，加密至 15min/次 连续跟踪并按预案履行报警签发与处置闭环。'
  }
  if (alertState === 'warning') {
    return '已触发预警阈值：重点加密关注超限测点及正投影区段变形发展趋势，加强同步注浆与二次补浆复核，必要时由当前频次进一步加密复测。'
  }
  if (stage === 'directly-under') {
    return `正穿关键期各项变形及等效日速率均处于受控区间，继续保持 ${INTERVAL_META[interval].labelZh} 频次跟踪并联动巡查隧道结构渗漏与接缝状态。`
  }
  return `本时段监测数据总体平稳，各项累计变化及等效日速率均在预警限值以内，按既定 ${INTERVAL_META[interval].labelZh} 计划持续监测。`
}

export function runCrossingExpressReport(
  input: CrossingExpressReportInput
): CrossingExpressReportResult {
  const projectName = input.projectName?.trim()
  const lineSection = input.lineSection?.trim()
  if (!projectName) {
    throw new Error('穿越快报缺少项目名称 projectName')
  }
  if (!lineSection) {
    throw new Error('穿越快报缺少监测线路区段 lineSection')
  }
  validateThresholds(input.thresholds)

  const intervalMeta = INTERVAL_META[input.windowInterval]
  const stageLabelZh = STAGE_LABEL_ZH[input.crossingStage]
  const effectiveWindowHours = resolveWindowHours(
    input.windowStartIso,
    input.windowEndIso,
    intervalMeta.hours
  )

  const evaluateSingle = (
    source: CrossingRecordSource,
    itemType: TotalStationItemType,
    raw: {
      pointId: string
      prevMm: number
      currentMm: number
      cumulativeMm: number
      temperatureC?: number
      timestampIso: string
    }
  ): EvaluatedCrossingRecord => {
    const pointId = raw.pointId.trim()
    if (!pointId) {
      throw new Error('监测记录缺少有效测点编号 pointId')
    }
    if (!Number.isFinite(raw.prevMm) || !Number.isFinite(raw.currentMm) || !Number.isFinite(raw.cumulativeMm)) {
      throw new Error(`测点 ${pointId} 包含无效数值（prevMm / currentMm / cumulativeMm）`)
    }
    const windowDeltaMm = round(raw.currentMm - raw.prevMm, 4)
    const cumulativeMm = round(raw.cumulativeMm, 4)
    const equivalentDailyRateMmPerDay = round((windowDeltaMm / effectiveWindowHours) * 24, 4)

    const cumulativeAlertState = evaluateLimit(
      Math.abs(cumulativeMm),
      input.thresholds.warningCumulativeMm,
      input.thresholds.alarmCumulativeMm
    )
    const rateAlertState = evaluateLimit(
      Math.abs(equivalentDailyRateMmPerDay),
      input.thresholds.warningRateMmPerDay,
      input.thresholds.alarmRateMmPerDay
    )
    const alertState = maxAlert(cumulativeAlertState, rateAlertState)
    const triggerBasis: Array<'cumulative' | 'rate'> = []
    if (cumulativeAlertState !== 'normal') triggerBasis.push('cumulative')
    if (rateAlertState !== 'normal') triggerBasis.push('rate')

    return {
      source,
      itemType,
      pointId,
      prevMm: round(raw.prevMm, 4),
      currentMm: round(raw.currentMm, 4),
      windowDeltaMm,
      cumulativeMm,
      equivalentDailyRateMmPerDay,
      ...(raw.temperatureC !== undefined && Number.isFinite(raw.temperatureC)
        ? { temperatureC: round(raw.temperatureC, 2) }
        : {}),
      timestampIso: raw.timestampIso,
      cumulativeAlertState,
      rateAlertState,
      alertState,
      triggerBasis
    }
  }

  const records: EvaluatedCrossingRecord[] = [
    ...(input.totalStationRecords ?? []).map((rec) => evaluateSingle('total-station', rec.itemType, rec)),
    ...(input.staticLevelRecords ?? []).map((rec) => evaluateSingle('static-level', 'settlement', rec))
  ]

  // Deterministic grouping order: TPS settlement -> TPS horizontal -> TPS convergence -> Static level settlement
  const orderedGroups: Array<{ source: CrossingRecordSource; itemType: TotalStationItemType }> = [
    { source: 'total-station', itemType: 'settlement' },
    { source: 'total-station', itemType: 'horizontal' },
    { source: 'total-station', itemType: 'convergence' },
    { source: 'static-level', itemType: 'settlement' }
  ]

  const itemSummaries: CrossingItemSummary[] = []
  for (const grp of orderedGroups) {
    const groupRecords = records.filter(
      (r) => r.source === grp.source && r.itemType === grp.itemType
    )
    if (groupRecords.length === 0) continue

    let maxPosDelta: EvaluatedCrossingRecord | null = null
    let maxNegDelta: EvaluatedCrossingRecord | null = null
    let maxAbsDelta: EvaluatedCrossingRecord | null = null
    let maxPosCum: EvaluatedCrossingRecord | null = null
    let maxNegCum: EvaluatedCrossingRecord | null = null
    let maxAbsCum: EvaluatedCrossingRecord | null = null
    let maxAbsRate: EvaluatedCrossingRecord | null = null
    let groupAlert: CrossingAlertState = 'normal'
    let exceededCount = 0
    const temps: number[] = []

    for (const rec of groupRecords) {
      if (rec.windowDeltaMm > 0 && (!maxPosDelta || rec.windowDeltaMm > maxPosDelta.windowDeltaMm)) {
        maxPosDelta = rec
      }
      if (rec.windowDeltaMm < 0 && (!maxNegDelta || rec.windowDeltaMm < maxNegDelta.windowDeltaMm)) {
        maxNegDelta = rec
      }
      if (!maxAbsDelta || Math.abs(rec.windowDeltaMm) > Math.abs(maxAbsDelta.windowDeltaMm)) {
        maxAbsDelta = rec
      }
      if (rec.cumulativeMm > 0 && (!maxPosCum || rec.cumulativeMm > maxPosCum.cumulativeMm)) {
        maxPosCum = rec
      }
      if (rec.cumulativeMm < 0 && (!maxNegCum || rec.cumulativeMm < maxNegCum.cumulativeMm)) {
        maxNegCum = rec
      }
      if (!maxAbsCum || Math.abs(rec.cumulativeMm) > Math.abs(maxAbsCum.cumulativeMm)) {
        maxAbsCum = rec
      }
      if (
        !maxAbsRate ||
        Math.abs(rec.equivalentDailyRateMmPerDay) > Math.abs(maxAbsRate.equivalentDailyRateMmPerDay)
      ) {
        maxAbsRate = rec
      }
      groupAlert = maxAlert(groupAlert, rec.alertState)
      if (rec.alertState !== 'normal') exceededCount += 1
      if (rec.temperatureC !== undefined) temps.push(rec.temperatureC)
    }

    const temperatureRangeC =
      temps.length > 0
        ? {
            minC: round(Math.min(...temps), 2),
            maxC: round(Math.max(...temps), 2),
            meanC: round(temps.reduce((acc, t) => acc + t, 0) / temps.length, 2)
          }
        : undefined

    itemSummaries.push({
      source: grp.source,
      itemType: grp.itemType,
      groupKey: `${grp.source}:${grp.itemType}`,
      labelZh: buildGroupLabel(grp.source, grp.itemType),
      pointCount: groupRecords.length,
      maxPositiveDelta: maxPosDelta ? toExtreme(maxPosDelta) : null,
      maxNegativeDelta: maxNegDelta ? toExtreme(maxNegDelta) : null,
      maxAbsDelta: maxAbsDelta ? toExtreme(maxAbsDelta) : null,
      maxPositiveCumulative: maxPosCum ? toExtreme(maxPosCum) : null,
      maxNegativeCumulative: maxNegCum ? toExtreme(maxNegCum) : null,
      maxAbsCumulative: maxAbsCum ? toExtreme(maxAbsCum) : null,
      maxAbsRate: maxAbsRate ? toExtreme(maxAbsRate) : null,
      alertState: groupAlert,
      exceededCount,
      ...(temperatureRangeC ? { temperatureRangeC } : {})
    })
  }

  let cumulativeAlertState: CrossingAlertState = 'normal'
  let rateAlertState: CrossingAlertState = 'normal'
  for (const rec of records) {
    cumulativeAlertState = maxAlert(cumulativeAlertState, rec.cumulativeAlertState)
    rateAlertState = maxAlert(rateAlertState, rec.rateAlertState)
  }
  const overallAlertState = maxAlert(cumulativeAlertState, rateAlertState)
  const hasAlert = overallAlertState !== 'normal'

  const exceededPoints = records
    .filter((rec) => rec.alertState !== 'normal')
    .sort((a, b) => {
      const rankDiff = ALERT_RANK[b.alertState] - ALERT_RANK[a.alertState]
      if (rankDiff !== 0) return rankDiff
      const ratioA = Math.max(
        Math.abs(a.cumulativeMm) / input.thresholds.alarmCumulativeMm,
        Math.abs(a.equivalentDailyRateMmPerDay) / input.thresholds.alarmRateMmPerDay
      )
      const ratioB = Math.max(
        Math.abs(b.cumulativeMm) / input.thresholds.alarmCumulativeMm,
        Math.abs(b.equivalentDailyRateMmPerDay) / input.thresholds.alarmRateMmPerDay
      )
      return ratioB - ratioA
    })

  const exceededPointSummaries = exceededPoints.map((pt) => {
    const sourceZh = pt.source === 'static-level' ? '静力水准' : `全站仪-${ITEM_LABEL_ZH[pt.itemType]}`
    const basisZh = pt.triggerBasis
      .map((b) => (b === 'cumulative' ? '累计超限' : '日速率超限'))
      .join('+')
    return `${pt.pointId}（${sourceZh}｜本次 ${formatSigned(pt.windowDeltaMm)}mm，等效日速率 ${formatSigned(pt.equivalentDailyRateMmPerDay)}mm/d，累计 ${formatSigned(pt.cumulativeMm)}mm｜${basisZh}｜${ALERT_LABEL_ZH[pt.alertState]}）`
  })

  const guidanceZh = buildActionGuidanceZh(
    overallAlertState,
    input.crossingStage,
    input.windowInterval
  )

  const imSummaryLines = itemSummaries.map((sum) => {
    const deltaPart = `本次极值：正 ${formatExtremeBrief(sum.maxPositiveDelta, 'deltaMm', 'mm')} / 负 ${formatExtremeBrief(sum.maxNegativeDelta, 'deltaMm', 'mm')}`
    const cumPart = `累计极值：正 ${formatExtremeBrief(sum.maxPositiveCumulative, 'cumulativeMm', 'mm')} / 负 ${formatExtremeBrief(sum.maxNegativeCumulative, 'cumulativeMm', 'mm')}`
    const ratePart = `最大日速率：${formatExtremeBrief(sum.maxAbsRate, 'equivalentDailyRateMmPerDay', 'mm/d')}`
    return `• ${sum.labelZh}（${sum.pointCount}点，${ALERT_LABEL_ZH[sum.alertState]}）：${deltaPart}；${cumPart}；${ratePart}`
  })

  const imBulletinText = [
    `【穿越期监测快报｜${intervalMeta.labelZh}｜${ALERT_LABEL_ZH[overallAlertState]}】${projectName}`,
    `区段：${lineSection}｜穿越阶段：${stageLabelZh}`,
    `统计时段：${input.windowStartIso} ~ ${input.windowEndIso}（时长 ${effectiveWindowHours.toFixed(2)}h）`,
    ...(input.workCondition?.trim() ? [`施工工况：${input.workCondition.trim()}`] : []),
    `双控状态：综合${ALERT_LABEL_ZH[overallAlertState]}（累计线：${ALERT_LABEL_ZH[cumulativeAlertState]}｜速率线：${ALERT_LABEL_ZH[rateAlertState]}）`,
    `控制阈值：累计 预警±${input.thresholds.warningCumulativeMm}mm / 报警±${input.thresholds.alarmCumulativeMm}mm；日速率 预警±${input.thresholds.warningRateMmPerDay}mm/d / 报警±${input.thresholds.alarmRateMmPerDay}mm/d`,
    ...(imSummaryLines.length > 0 ? ['分项极值：', ...imSummaryLines] : ['分项极值：本时段无有效监测记录']),
    exceededPointSummaries.length > 0
      ? `超限测点（${exceededPointSummaries.length}个）：\n${exceededPointSummaries.map((l) => `- ${l}`).join('\n')}`
      : '超限测点：无（全部测点在控制限值以内）',
    `处置建议：${guidanceZh}`,
    `声明：${CROSSING_EXPRESS_DRAFT_NOTICE_ZH}。`
  ].join('\n')

  const summaryTableRows = itemSummaries.map((sum) => {
    const tempSuffix = sum.temperatureRangeC
      ? `（温控 ${sum.temperatureRangeC.minC.toFixed(1)}~${sum.temperatureRangeC.maxC.toFixed(1)}℃）`
      : ''
    return `| ${sum.labelZh}${tempSuffix} | ${sum.pointCount} | ${formatExtremeBrief(sum.maxPositiveDelta, 'deltaMm', 'mm')} | ${formatExtremeBrief(sum.maxNegativeDelta, 'deltaMm', 'mm')} | ${formatExtremeBrief(sum.maxPositiveCumulative, 'cumulativeMm', 'mm')} | ${formatExtremeBrief(sum.maxNegativeCumulative, 'cumulativeMm', 'mm')} | ${formatExtremeBrief(sum.maxAbsRate, 'equivalentDailyRateMmPerDay', 'mm/d')} | ${ALERT_LABEL_ZH[sum.alertState]} |`
  })

  const totalStationDetailRows = records
    .filter((r) => r.source === 'total-station')
    .map(
      (r) =>
        `| ${r.pointId} | ${ITEM_LABEL_ZH[r.itemType]} | ${formatSigned(r.prevMm)} | ${formatSigned(r.currentMm)} | ${formatSigned(r.windowDeltaMm)} | ${formatSigned(r.equivalentDailyRateMmPerDay)} | ${formatSigned(r.cumulativeMm)} | ${ALERT_LABEL_ZH[r.alertState]} | ${r.timestampIso} |`
    )

  const staticLevelDetailRows = records
    .filter((r) => r.source === 'static-level')
    .map(
      (r) =>
        `| ${r.pointId} | ${formatSigned(r.prevMm)} | ${formatSigned(r.currentMm)} | ${formatSigned(r.windowDeltaMm)} | ${formatSigned(r.equivalentDailyRateMmPerDay)} | ${formatSigned(r.cumulativeMm)} | ${r.temperatureC !== undefined ? `${r.temperatureC.toFixed(1)}℃` : '—'} | ${ALERT_LABEL_ZH[r.alertState]} | ${r.timestampIso} |`
    )

  const signConventionNote =
    input.signConventionNote?.trim() ||
    '正负号说明：沉降“+”表示隆起、“-”表示下沉；水平位移与净空收敛方向以本项目监测方案约定为准。'

  const expressReportMarkdown = [
    `# ${projectName} — 穿越期高频监测联合快报（${intervalMeta.labelZh}）`,
    '',
    `> **【审阅声明】** ${CROSSING_EXPRESS_DRAFT_NOTICE_ZH}。本快报数值由确定性计算引擎按时段自动核算，未经项目监测工程师签认不得作为正式工程发布文件。`,
    '',
    '## 一、监测基本信息与双控预警状态',
    '',
    '| 项目 | 内容 |',
    '| --- | --- |',
    `| 工程名称 | ${projectName} |`,
    `| 影响线路及区段 | ${lineSection} |`,
    ...(input.reportNumber?.trim() ? [`| 快报编号 | ${input.reportNumber.trim()} |`] : []),
    `| 穿越施工阶段 | ${stageLabelZh} |`,
    `| 出报频次口径 | ${intervalMeta.labelZh}（标称 ${intervalMeta.hours}h / 实际统计 ${effectiveWindowHours.toFixed(2)}h） |`,
    `| 统计起止时间 | ${input.windowStartIso} 至 ${input.windowEndIso} |`,
    ...(input.workCondition?.trim() ? [`| 当前施工工况 | ${input.workCondition.trim()} |`] : []),
    `| 纳入测点总数 | ${records.length} 点（全站仪 ${input.totalStationRecords.length} 点 + 静力水准 ${input.staticLevelRecords.length} 点） |`,
    `| 双控阈值口径 | 累计 预警±${input.thresholds.warningCumulativeMm}mm / 报警±${input.thresholds.alarmCumulativeMm}mm；日速率 预警±${input.thresholds.warningRateMmPerDay}mm/d / 报警±${input.thresholds.alarmRateMmPerDay}mm/d |`,
    `| 累计变形控制线 | **${ALERT_LABEL_ZH[cumulativeAlertState]}** |`,
    `| 变形速率控制线 | **${ALERT_LABEL_ZH[rateAlertState]}** |`,
    `| 综合预警状态 | **${ALERT_LABEL_ZH[overallAlertState]}**（超限测点 ${exceededPoints.length} 个） |`,
    '',
    '## 二、分源分项监测极值汇总',
    '',
    '| 监测源与监测项目 | 点数 | 本次最大正值 | 本次最大负值 | 累计最大正值 | 累计最大负值 | 最大等效日速率 | 状态 |',
    '| --- | ---: | --- | --- | --- | --- | --- | --- |',
    ...(summaryTableRows.length > 0
      ? summaryTableRows
      : ['| — | 0 | 无 | 无 | 无 | 无 | 无 | 正常 |']),
    '',
    `> ${signConventionNote}`,
    '',
    '## 三、双控超限测点清单',
    '',
    ...(exceededPointSummaries.length > 0
      ? exceededPointSummaries.map((line) => `- ${line}`)
      : ['- 本时段所有自动化全站仪及静力水准测点均在累计及速率预警限值以内。']),
    '',
    ...(totalStationDetailRows.length > 0
      ? [
          '## 四、自动化全站仪观测明细',
          '',
          '| 测点 | 监测项目 | 上期读数(mm) | 本期读数(mm) | 本期变化(mm) | 等效日速率(mm/d) | 累计变化(mm) | 状态 | 观测时间 |',
          '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |',
          ...totalStationDetailRows,
          ''
        ]
      : []),
    ...(staticLevelDetailRows.length > 0
      ? [
          `## ${totalStationDetailRows.length > 0 ? '五' : '四'}、上海华桓静力水准沉降观测明细`,
          '',
          '| 测点 | 上期沉降(mm) | 本期沉降(mm) | 本期变化(mm) | 等效日速率(mm/d) | 累计沉降(mm) | 环境温度 | 状态 | 观测时间 |',
          '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |',
          ...staticLevelDetailRows,
          ''
        ]
      : []),
    '## 结论与处置建议',
    '',
    `- **研判意见**：${guidanceZh}`,
    `- **复核签认**：编制（AI 辅助草稿） / 校核：__________ / 监测工程师签认：__________`,
    ''
  ].join('\n')

  return {
    projectName,
    lineSection,
    crossingStage: input.crossingStage,
    crossingStageLabelZh: stageLabelZh,
    windowInterval: input.windowInterval,
    windowIntervalLabelZh: intervalMeta.labelZh,
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
    nominalIntervalHours: intervalMeta.hours,
    effectiveWindowHours,
    thresholds: { ...input.thresholds },
    totalPointCount: records.length,
    totalStationCount: input.totalStationRecords.length,
    staticLevelCount: input.staticLevelRecords.length,
    records,
    itemSummaries,
    cumulativeAlertState,
    rateAlertState,
    overallAlertState,
    hasAlert,
    exceededPoints,
    exceededPointSummaries,
    draftNoticeZh: CROSSING_EXPRESS_DRAFT_NOTICE_ZH,
    imBulletinText,
    expressReportMarkdown
  }
}

// ======================= Raw Instrument Ingestion Parsers & A3 Landscape Package Exporters =======================

export type CrossingThreeColorLevel = 'normal' | 'yellow' | 'orange' | 'red'

export interface CrossingThreeColorSummary {
  /** Unified 3-color mapping (70% yellow / 85% orange / 100% red of alarm/control thresholds). */
  overallThreeColor: CrossingThreeColorLevel
  yellowCount: number
  orangeCount: number
  redCount: number
  pointLevels: Array<{
    pointId: string
    source: CrossingRecordSource
    itemType: TotalStationItemType
    threeColor: CrossingThreeColorLevel
    cumulativeRatioPct: number
    rateRatioPct: number
  }>
}

/**
 * Maps crossing express evaluations onto the unified 3-color dual-control scale
 * (yellow >= 70%, orange >= 85%, red >= 100% of control/alarm thresholds).
 */
export function evaluateCrossingThreeColorAlarms(
  result: CrossingExpressReportResult
): CrossingThreeColorSummary {
  const rank: Record<CrossingThreeColorLevel, number> = {
    normal: 0,
    yellow: 1,
    orange: 2,
    red: 3
  }
  const cumCtrl = result.thresholds.alarmCumulativeMm
  const rateCtrl = result.thresholds.alarmRateMmPerDay
  const yellowCum = Math.min(result.thresholds.warningCumulativeMm, cumCtrl * 0.7)
  const orangeCum = cumCtrl * 0.85
  const yellowRate = Math.min(result.thresholds.warningRateMmPerDay, rateCtrl * 0.7)
  const orangeRate = rateCtrl * 0.85

  let overall: CrossingThreeColorLevel = 'normal'
  let yellowCount = 0
  let orangeCount = 0
  let redCount = 0

  const pointLevels = result.records.map((rec) => {
    const absC = Math.abs(rec.cumulativeMm)
    const absR = Math.abs(rec.equivalentDailyRateMmPerDay)
    const cLvl: CrossingThreeColorLevel =
      absC >= cumCtrl ? 'red' : absC >= orangeCum ? 'orange' : absC >= yellowCum ? 'yellow' : 'normal'
    const rLvl: CrossingThreeColorLevel =
      absR >= rateCtrl ? 'red' : absR >= orangeRate ? 'orange' : absR >= yellowRate ? 'yellow' : 'normal'
    const lvl = rank[cLvl] >= rank[rLvl] ? cLvl : rLvl
    if (rank[lvl] > rank[overall]) overall = lvl
    if (lvl === 'yellow') yellowCount += 1
    else if (lvl === 'orange') orangeCount += 1
    else if (lvl === 'red') redCount += 1
    return {
      pointId: rec.pointId,
      source: rec.source,
      itemType: rec.itemType,
      threeColor: lvl,
      cumulativeRatioPct: round((absC / cumCtrl) * 100, 1),
      rateRatioPct: round((absR / rateCtrl) * 100, 1)
    }
  })

  return {
    overallThreeColor: overall,
    yellowCount,
    orangeCount,
    redCount,
    pointLevels
  }
}

function normalizeItemTypeToken(token: string): TotalStationItemType {
  const lower = token.trim().toLowerCase()
  if (lower.includes('收敛') || lower.includes('conv') || lower.includes('zsl')) return 'convergence'
  if (lower.includes('水平') || lower.includes('横') || lower.includes('horiz') || lower.includes('zsp')) return 'horizontal'
  return 'settlement'
}

/**
 * Parses automated total-station crossing CSV/TSV text (e.g. GeoMoS / Leica / Trimble export).
 * Supports headers or headerless rows:
 * `pointId, itemType, prevMm, currentMm, cumulativeMm, timestampIso`
 * or `pointId, prevMm, currentMm, cumulativeMm, timestampIso` (itemType inferred from pointId prefix).
 */
export function parseAutomatedTotalStationCrossingCsv(
  text: string,
  defaultTimestampIso?: string
): TotalStationCrossingRecord[] {
  const fallbackTs = defaultTimestampIso ?? new Date().toISOString()
  const records: TotalStationCrossingRecord[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || /^(?:测点|点号|点名|point|id)/i.test(line)) continue
    const cols = line.split(/[,\t;]+/).map((c) => c.trim())
    if (cols.length < 4) continue
    const pointId = cols[0]!
    if (!pointId) continue

    // Format A: pointId, itemType, prevMm, currentMm, cumulativeMm [, timestampIso]
    if (cols.length >= 5 && Number.isNaN(Number(cols[1])) && Number.isFinite(Number(cols[2]))) {
      const prevMm = Number(cols[2])
      const currentMm = Number(cols[3])
      const cumulativeMm = Number(cols[4])
      if (!Number.isFinite(prevMm) || !Number.isFinite(currentMm) || !Number.isFinite(cumulativeMm)) continue
      records.push({
        pointId,
        itemType: normalizeItemTypeToken(cols[1]!),
        prevMm,
        currentMm,
        cumulativeMm,
        timestampIso: cols[5]?.trim() || fallbackTs
      })
      continue
    }

    // Format B: pointId, prevMm, currentMm, cumulativeMm [, timestampIso]
    const prevMm = Number(cols[1])
    const currentMm = Number(cols[2])
    const cumulativeMm = Number(cols[3])
    if (!Number.isFinite(prevMm) || !Number.isFinite(currentMm) || !Number.isFinite(cumulativeMm)) continue
    records.push({
      pointId,
      itemType: normalizeItemTypeToken(pointId),
      prevMm,
      currentMm,
      cumulativeMm,
      timestampIso: cols[4]?.trim() || fallbackTs
    })
  }
  return records
}

/**
 * Parses Shanghai Huahuan (上海华桓) hydrostatic leveling raw CSV/TSV text.
 * Supports:
 * `pointId, prevMm, currentMm, cumulativeMm [, temperatureC, timestampIso]`
 * or `channel/pointId, baselineMm, prevMm, currentMm, temperatureC, timestampIso`
 */
export function parseShanghaiHuahuanStaticLevelCsv(
  text: string,
  defaultTimestampIso?: string
): StaticLevelCrossingRecord[] {
  const fallbackTs = defaultTimestampIso ?? new Date().toISOString()
  const records: StaticLevelCrossingRecord[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || /^(?:通道|测点|点号|传感器|point|channel|id)/i.test(line)) continue
    const cols = line.split(/[,\t;]+/).map((c) => c.trim())
    if (cols.length < 4) continue
    const pointId = cols[0]!
    if (!pointId) continue

    const prevMm = Number(cols[1])
    const currentMm = Number(cols[2])
    const cumulativeMm = Number(cols[3])
    if (!Number.isFinite(prevMm) || !Number.isFinite(currentMm) || !Number.isFinite(cumulativeMm)) continue

    let temperatureC: number | undefined
    let timestampIso = fallbackTs
    if (cols[4] !== undefined && cols[4] !== '') {
      const maybeTemp = Number(cols[4].replace(/℃|°C/gi, ''))
      if (Number.isFinite(maybeTemp)) {
        temperatureC = maybeTemp
        if (cols[5]?.trim()) timestampIso = cols[5].trim()
      } else {
        timestampIso = cols[4].trim()
      }
    }

    records.push({
      pointId,
      prevMm,
      currentMm,
      cumulativeMm,
      ...(temperatureC !== undefined ? { temperatureC } : {}),
      timestampIso
    })
  }
  return records
}

function xmlEscape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function xlsxColName(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/**
 * Generates an A3 Landscape OOXML `.xlsx` workbook (`paperSize="8"` = A3, `orientation="landscape"`)
 * containing Crossing Summary, Total Station Detail, Shanghai Huahuan Static Level Detail, and Exceedance sheets.
 */
export async function buildCrossingExpressA3XlsxBytes(
  result: CrossingExpressReportResult
): Promise<Uint8Array> {
  const zip = new JSZip()
  const sheets: Array<{ name: string; rows: string[][] }> = [
    {
      name: '穿越快报总览',
      rows: [
        ['穿越期高频监测联合快报（A3横版）', result.projectName, result.windowIntervalLabelZh, ALERT_LABEL_ZH[result.overallAlertState]],
        ['线路区段', result.lineSection, '穿越阶段', result.crossingStageLabelZh],
        ['统计时段', `${result.windowStartIso} ~ ${result.windowEndIso}`, '有效窗口(h)', result.effectiveWindowHours.toFixed(2)],
        ['累计阈值(mm)', `预警±${result.thresholds.warningCumulativeMm} / 报警±${result.thresholds.alarmCumulativeMm}`, '日速率阈值(mm/d)', `预警±${result.thresholds.warningRateMmPerDay} / 报警±${result.thresholds.alarmRateMmPerDay}`],
        ['审阅声明', result.draftNoticeZh, '综合状态', ALERT_LABEL_ZH[result.overallAlertState]],
        [],
        ['监测源与分项', '点数', '本次最大正值', '本次最大负值', '累计最大正值', '累计最大负值', '最大等效日速率', '超限点数', '状态'],
        ...result.itemSummaries.map((s) => [
          s.labelZh,
          String(s.pointCount),
          formatExtremeBrief(s.maxPositiveDelta, 'deltaMm', 'mm'),
          formatExtremeBrief(s.maxNegativeDelta, 'deltaMm', 'mm'),
          formatExtremeBrief(s.maxPositiveCumulative, 'cumulativeMm', 'mm'),
          formatExtremeBrief(s.maxNegativeCumulative, 'cumulativeMm', 'mm'),
          formatExtremeBrief(s.maxAbsRate, 'equivalentDailyRateMmPerDay', 'mm/d'),
          String(s.exceededCount),
          ALERT_LABEL_ZH[s.alertState]
        ])
      ]
    },
    {
      name: '自动化全站仪明细',
      rows: [
        ['测点', '监测项目', '上期读数(mm)', '本期读数(mm)', '本期变化(mm)', '等效日速率(mm/d)', '累计变化(mm)', '累计状态', '速率状态', '综合状态', '观测时间'],
        ...result.records
          .filter((r) => r.source === 'total-station')
          .map((r) => [
            r.pointId,
            ITEM_LABEL_ZH[r.itemType],
            formatSigned(r.prevMm),
            formatSigned(r.currentMm),
            formatSigned(r.windowDeltaMm),
            formatSigned(r.equivalentDailyRateMmPerDay),
            formatSigned(r.cumulativeMm),
            ALERT_LABEL_ZH[r.cumulativeAlertState],
            ALERT_LABEL_ZH[r.rateAlertState],
            ALERT_LABEL_ZH[r.alertState],
            r.timestampIso
          ])
      ]
    },
    {
      name: '上海华桓静力水准明细',
      rows: [
        ['测点', '上期沉降(mm)', '本期沉降(mm)', '本期变化(mm)', '等效日速率(mm/d)', '累计沉降(mm)', '温度(℃)', '累计状态', '速率状态', '综合状态', '观测时间'],
        ...result.records
          .filter((r) => r.source === 'static-level')
          .map((r) => [
            r.pointId,
            formatSigned(r.prevMm),
            formatSigned(r.currentMm),
            formatSigned(r.windowDeltaMm),
            formatSigned(r.equivalentDailyRateMmPerDay),
            formatSigned(r.cumulativeMm),
            r.temperatureC !== undefined ? r.temperatureC.toFixed(1) : '',
            ALERT_LABEL_ZH[r.cumulativeAlertState],
            ALERT_LABEL_ZH[r.rateAlertState],
            ALERT_LABEL_ZH[r.alertState],
            r.timestampIso
          ])
      ]
    },
    {
      name: '双控超限测点清单',
      rows: [
        ['测点', '数据来源', '监测项目', '本期变化(mm)', '等效日速率(mm/d)', '累计变化(mm)', '触发依据', '预警状态'],
        ...result.exceededPoints.map((p) => [
          p.pointId,
          p.source === 'static-level' ? '上海华桓静力水准' : '自动化全站仪',
          ITEM_LABEL_ZH[p.itemType],
          formatSigned(p.windowDeltaMm),
          formatSigned(p.equivalentDailyRateMmPerDay),
          formatSigned(p.cumulativeMm),
          p.triggerBasis.join('+'),
          ALERT_LABEL_ZH[p.alertState]
        ])
      ]
    }
  ]

  const buildSheetXml = (rows: string[][]): string =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (row, ri) =>
          `<row r="${ri + 1}">${row
            .map(
              (val, ci) =>
                `<c r="${xlsxColName(ci)}${ri + 1}" t="inlineStr"><is><t>${xmlEscape(val)}</t></is></c>`
            )
            .join('')}</row>`
      )
      .join('')}</sheetData><pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join('')}</Types>`
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join('')}</Relationships>`
  )
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map(
        (s, i) =>
          `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join('')}</sheets></workbook>`
  )
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, buildSheetXml(s.rows)))
  return zip.generateAsync({ type: 'uint8array' })
}

/**
 * Generates an A3 Landscape OOXML `.docx` document (`w:w="23811" w:h="16838" w:orient="landscape"`).
 */
export async function buildCrossingExpressA3DocxBytes(
  result: CrossingExpressReportResult
): Promise<Uint8Array> {
  const zip = new JSZip()
  const paragraphs = result.expressReportMarkdown
    .split('\n')
    .map((line) => {
      const isHeading = line.startsWith('#')
      const clean = line.replace(/^#+\s*/, '')
      const rPr = isHeading ? '<w:rPr><w:b/><w:sz w:val="26"/></w:rPr>' : '<w:rPr><w:sz w:val="20"/></w:rPr>'
      return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(clean)}</w:t></w:r></w:p>`
    })
    .join('')

  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  )
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  )
  // A3 landscape in twips: 420mm = 23811 twips, 297mm = 16838 twips
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="23811" w:h="16838" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:body></w:document>`
  )
  return zip.generateAsync({ type: 'uint8array' })
}

/**
 * Generates a lightweight pure-TS valid A3 Landscape PDF 1.4 binary (`1190.55 x 841.89 pt`)
 * containing deterministic ASCII/structured summary lines (works identically in Node and browser).
 */
export function buildCrossingExpressA3PdfBytes(result: CrossingExpressReportResult): Uint8Array {
  const escPdf = (s: string): string =>
    s
      .replace(/[^\x20-\x7E]/g, ' ')
      .replaceAll('\\', '\\\\')
      .replaceAll('(', '\\(')
      .replaceAll(')', '\\)')

  const lines = [
    `RailWise AI Crossing Express Report [A3 Landscape | ${result.windowInterval} | ${result.overallAlertState.toUpperCase()}]`,
    `Window: ${result.windowStartIso} ~ ${result.windowEndIso} (${result.effectiveWindowHours.toFixed(2)}h)`,
    `Stage: ${result.crossingStage} | Points: ${result.totalPointCount} (TPS: ${result.totalStationCount}, Huahuan Static Level: ${result.staticLevelCount})`,
    `Dual-Control Thresholds: Cum +/-${result.thresholds.warningCumulativeMm}/${result.thresholds.alarmCumulativeMm}mm | Rate +/-${result.thresholds.warningRateMmPerDay}/${result.thresholds.alarmRateMmPerDay}mm/d`,
    `Alert Lines: Cumulative=${result.cumulativeAlertState.toUpperCase()} | Rate=${result.rateAlertState.toUpperCase()} | Overall=${result.overallAlertState.toUpperCase()} | Exceeded=${result.exceededPoints.length}`,
    '----------------------------------------------------------------------------------------------------',
    'PointID       Source         Item         Prev(mm)  Curr(mm)  Delta(mm)  Rate(mm/d)  Cum(mm)  State',
    ...result.records.slice(0, 32).map(
      (r) =>
        `${r.pointId.padEnd(13)} ${r.source.padEnd(14)} ${r.itemType.padEnd(12)} ${formatSigned(r.prevMm).padStart(8)}  ${formatSigned(r.currentMm).padStart(8)}  ${formatSigned(r.windowDeltaMm).padStart(9)}  ${formatSigned(r.equivalentDailyRateMmPerDay).padStart(10)}  ${formatSigned(r.cumulativeMm).padStart(7)}  ${r.alertState.toUpperCase()}`
    ),
    '----------------------------------------------------------------------------------------------------',
    'Notice: AI-assisted draft. Requires licensed monitoring engineer review and sign-off.'
  ]

  const contentLines = [
    'BT',
    '/F1 11 Tf',
    '42 795 Td',
    '16 TL',
    ...lines.map((l, idx) => `${idx === 0 ? '' : 'T* '}(${escPdf(l)}) Tj`),
    'ET'
  ].join('\n')

  const encoder = new TextEncoder()
  const streamBytesLen = encoder.encode(contentLines).byteLength
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1190.55 841.89] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamBytesLen} >>\nstream\n${contentLines}\nendstream\nendobj\n`
  ]

  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).byteLength)
    pdf += obj
  }
  const xrefPos = encoder.encode(pdf).byteLength
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return encoder.encode(pdf)
}

export interface CrossingExpressCardsAndPackage {
  threeColor: CrossingThreeColorSummary
  dingtalkCard: Record<string, unknown>
  larkCard: Record<string, unknown>
  summarySvg: string
  xlsxBytes: Uint8Array
  docxBytes: Uint8Array
  pdfBytes: Uint8Array
}

export function buildCrossingExpressCards(result: CrossingExpressReportResult): {
  threeColor: CrossingThreeColorSummary
  dingtalkCard: Record<string, unknown>
  larkCard: Record<string, unknown>
  summarySvg: string
} {
  const threeColor = evaluateCrossingThreeColorAlarms(result)
  const headerTemplate =
    result.overallAlertState === 'alarm'
      ? 'red'
      : result.overallAlertState === 'warning'
        ? 'orange'
        : 'green'

  const dingtalkCard: Record<string, unknown> = {
    msgtype: 'actionCard',
    actionCard: {
      title: `【穿越快报｜${result.windowIntervalLabelZh}｜${ALERT_LABEL_ZH[result.overallAlertState]}】${result.projectName}`,
      text: result.imBulletinText,
      btnOrientation: '1',
      btns: [
        { title: '查看穿越快报详情', actionURL: 'railwise://engineering/crossing-express' },
        { title: '进入预警消警中心', actionURL: 'railwise://engineering/alarms' }
      ]
    }
  }

  const larkCard: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      header: {
        template: headerTemplate,
        title: {
          tag: 'plain_text',
          content: `穿越期联合快报 · ${result.windowIntervalLabelZh} · ${ALERT_LABEL_ZH[result.overallAlertState]}`
        }
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**工程名称**：${result.projectName}\n**影响区段**：${result.lineSection}\n**统计窗口**：${result.windowStartIso} ~ ${result.windowEndIso}（${result.effectiveWindowHours.toFixed(2)}h）\n**双控状态**：累计线 ${ALERT_LABEL_ZH[result.cumulativeAlertState]} ｜ 速率线 ${ALERT_LABEL_ZH[result.rateAlertState]} ｜ 超限 ${result.exceededPoints.length} 点`
          }
        },
        {
          tag: 'note',
          elements: [{ tag: 'plain_text', content: result.draftNoticeZh }]
        }
      ]
    }
  }

  // Build concise horizontal deviation SVG bar chart
  const W = 680
  const H = 220
  const top = [...result.records]
    .sort((a, b) => Math.abs(b.cumulativeMm) - Math.abs(a.cumulativeMm))
    .slice(0, 10)
  const maxAbs = Math.max(
    result.thresholds.alarmCumulativeMm,
    ...top.map((r) => Math.abs(r.cumulativeMm)),
    1
  )
  const padL = 52
  const padR = 20
  const padT = 36
  const padB = 40
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const zeroY = padT + plotH * 0.5
  const scaleY = (plotH * 0.44) / maxAbs
  const slot = top.length > 0 ? plotW / top.length : plotW
  const barW = Math.max(12, Math.min(36, slot * 0.58))
  const bars = top
    .map((r, i) => {
      const cx = padL + slot * (i + 0.5)
      const h = Math.abs(r.cumulativeMm) * scaleY
      const y = r.cumulativeMm >= 0 ? zeroY - h : zeroY
      const fill =
        r.alertState === 'alarm' ? '#e11d48' : r.alertState === 'warning' ? '#f59e0b' : '#2563eb'
      return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="3" fill="${fill}" /><text x="${cx.toFixed(1)}" y="${H - 18}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="9.5" fill="#334155">${xmlEscape(r.pointId)}</text>`
    })
    .join('')

  const warnYTop = zeroY - result.thresholds.warningCumulativeMm * scaleY
  const warnYBot = zeroY + result.thresholds.warningCumulativeMm * scaleY
  const summarySvg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="穿越快报累计变形极值图">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="16" y="22" font-family="system-ui, sans-serif" font-size="12.5" font-weight="700" fill="#0f172a">${xmlEscape(result.windowIntervalLabelZh)} · 累计变化分布（±预警线 ${result.thresholds.warningCumulativeMm}mm）</text>`,
    `<line x1="${padL}" y1="${warnYTop.toFixed(1)}" x2="${W - padR}" y2="${warnYTop.toFixed(1)}" stroke="#f59e0b" stroke-dasharray="5 3" />`,
    `<line x1="${padL}" y1="${warnYBot.toFixed(1)}" x2="${W - padR}" y2="${warnYBot.toFixed(1)}" stroke="#f59e0b" stroke-dasharray="5 3" />`,
    `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#64748b" />`,
    bars,
    `</svg>`
  ].join('')

  return { threeColor, dingtalkCard, larkCard, summarySvg }
}

/**
 * Generates the full joint crossing express deliverable package:
 * A3 landscape `.xlsx`, A3 landscape `.docx`, A3 landscape `.pdf`,
 * DingTalk / Lark interactive cards, 3-color evaluation, and inline SVG.
 */
export async function buildCrossingExpressArtifacts(
  result: CrossingExpressReportResult
): Promise<CrossingExpressCardsAndPackage> {
  const cards = buildCrossingExpressCards(result)
  const [xlsxBytes, docxBytes] = await Promise.all([
    buildCrossingExpressA3XlsxBytes(result),
    buildCrossingExpressA3DocxBytes(result)
  ])
  const pdfBytes = buildCrossingExpressA3PdfBytes(result)
  return {
    ...cards,
    xlsxBytes,
    docxBytes,
    pdfBytes
  }
}
