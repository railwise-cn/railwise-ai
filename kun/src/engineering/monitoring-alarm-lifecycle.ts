/**
 * Unified 3-Color Dual-Control Monitoring Alarm & Clearance (消警) State Machine Engine
 * （统一双控三色预警、多指标综合报警融合、持久化台账与自动消警核验引擎）
 *
 * Unifies alarm rules across monitoring-analysis.ts, survey-crossing-express.ts,
 * and hsr-settlement-and-tunnel-saa.ts:
 * - Dual-control (cumulative + daily rate) 3-color severity: yellow / orange / red
 *   (defaults 70% / 85% / 100% of control limit, or explicit custom limits)
 * - 3 consecutive epochs same-direction trend trigger
 * - Automated rate-spike anomaly trigger
 * - Single-indicator warning vs multi-indicator composite alarm fusion
 * - Full lifecycle state machine:
 *   triggered -> persistent -> escalated -> downgraded -> clearance_pending -> cleared
 * - Persistent SQLite ledger (`better-sqlite3`) with automatic atomic JSON / memory fallback
 * - Automatic clearance verification (>= 3 consecutive epochs within rate limit & non-accelerating)
 *   generating structured 《监测预警消警申请/确认单》 (Markdown + JSON)
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type AlarmSeverity = 'normal' | 'yellow' | 'orange' | 'red'

export type AlarmLifecycleState =
  | 'triggered'
  | 'persistent'
  | 'escalated'
  | 'downgraded'
  | 'clearance_pending'
  | 'cleared'

export interface UnifiedAlarmThresholds {
  /** Control limit (100% red threshold) for cumulative displacement magnitude (mm). */
  controlCumulativeMm: number
  /** Control limit (100% red threshold) for daily change rate magnitude (mm/d). */
  controlRateMmPerDay: number
  /** Optional explicit cumulative thresholds (defaults: 70% yellow, 85% orange, 100% red). */
  yellowCumulativeMm?: number
  orangeCumulativeMm?: number
  redCumulativeMm?: number
  /** Optional explicit rate thresholds (defaults: 70% yellow, 85% orange, 100% red). */
  yellowRateMmPerDay?: number
  orangeRateMmPerDay?: number
  redRateMmPerDay?: number
  /** Minimum single-epoch delta magnitude (mm) to count toward 3-consecutive same-direction trend (default 0.3 mm). */
  minTrendDeltaMm?: number
  /** Multiplier over historical median |rate| for automated rate-spike detection (default 3.0). */
  rateSpikeFactor?: number
}

export interface MonitoringAlarmEpochObservation {
  timestampIso: string
  day?: number
  cumulativeMm: number
  periodDeltaMm?: number
  rateMmPerDay: number
}

export interface UnifiedAlarmEvaluationInput {
  projectId: string
  sectionId?: string
  pointId: string
  monitoringItem: string
  unit?: string
  thresholds: UnifiedAlarmThresholds
  /** Chronological epoch history ending with the latest epoch. */
  epochs: readonly MonitoringAlarmEpochObservation[]
}

export interface UnifiedAlarmEvaluationResult {
  projectId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  unit: string
  evaluatedAtIso: string
  latestCumulativeMm: number
  latestRateMmPerDay: number
  cumulativeSeverity: AlarmSeverity
  rateSeverity: AlarmSeverity
  baseSeverity: AlarmSeverity
  finalSeverity: AlarmSeverity
  consecutiveSameDirectionTrend: boolean
  trendDirection: 'negative' | 'positive' | 'mixed'
  rateSpikeTriggered: boolean
  rateSpikeRatio: number
  triggerReasons: string[]
  resolvedLimits: {
    yellowCumMm: number
    orangeCumMm: number
    redCumMm: number
    yellowRateMmPerDay: number
    orangeRateMmPerDay: number
    redRateMmPerDay: number
  }
  utilizationCumulativePct: number
  utilizationRatePct: number
  /** Number of consecutive recent epochs with rate within yellow limit and non-accelerating. */
  recentStableEpochStreak: number
}

export interface CompositeAlarmFusionGroup {
  groupKey: string
  sectionId: string
  fusionKind: 'normal' | 'single-indicator-warning' | 'multi-indicator-composite-alarm'
  fusedSeverity: AlarmSeverity
  activeIndicatorCount: number
  contributingIndicators: Array<{
    pointId: string
    monitoringItem: string
    severity: AlarmSeverity
    latestCumulativeMm: number
    latestRateMmPerDay: number
    triggerReasons: string[]
  }>
  rationaleZh: string
}

export interface AlarmStateTransition {
  fromState: AlarmLifecycleState | null
  toState: AlarmLifecycleState
  fromSeverity: AlarmSeverity | null
  toSeverity: AlarmSeverity
  atIso: string
  actor: string
  reason: string
}

export interface ClearanceVerificationResult {
  eligible: boolean
  stableEpochCount: number
  requiredStableEpochs: number
  maxRecentRateMmPerDay: number
  rateLimitMmPerDay: number
  nonAccelerating: boolean
  checkedAtIso: string
  reasonsZh: string[]
}

export interface ClearanceConfirmationDocument {
  documentId: string
  titleZh: string
  alarmId: string
  projectId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  peakSeverity: AlarmSeverity
  triggeredAtIso: string
  clearedAtIso: string
  approverName: string
  operatorName: string
  verification: ClearanceVerificationResult
  draftNoticeZh: string
  markdown: string
  json: Record<string, unknown>
}

export interface AlarmLedgerRecord {
  alarmId: string
  projectId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  unit: string
  state: AlarmLifecycleState
  currentSeverity: AlarmSeverity
  peakSeverity: AlarmSeverity
  fusionKind: 'single-indicator-warning' | 'multi-indicator-composite-alarm'
  compositeGroupKey?: string
  latestCumulativeMm: number
  latestRateMmPerDay: number
  triggerReasons: string[]
  consecutiveActiveEpochs: number
  consecutiveStableEpochs: number
  acknowledgedBy?: string
  acknowledgedAtIso?: string
  acknowledgedNote?: string
  clearanceVerification?: ClearanceVerificationResult
  clearanceDocument?: ClearanceConfirmationDocument
  triggeredAtIso: string
  updatedAtIso: string
  clearedAtIso?: string
  transitions: AlarmStateTransition[]
}

export const ALARM_CLEARANCE_DRAFT_NOTICE_ZH =
  'AI 辅助生成预警与消警核验草稿，须经项目监测技术负责人与监理/运营方复核签认后生效'

const SEVERITY_RANK: Readonly<Record<AlarmSeverity, number>> = {
  normal: 0,
  yellow: 1,
  orange: 2,
  red: 3
}

const RANK_TO_SEVERITY: readonly AlarmSeverity[] = ['normal', 'yellow', 'orange', 'red']

export const SEVERITY_LABEL_ZH: Readonly<Record<AlarmSeverity, string>> = {
  normal: '正常',
  yellow: '黄色预警（Ⅲ级）',
  orange: '橙色预警（Ⅱ级）',
  red: '红色报警（Ⅰ级）'
}

export const LIFECYCLE_STATE_LABEL_ZH: Readonly<Record<AlarmLifecycleState, string>> = {
  triggered: '新触发',
  persistent: '持续预警',
  escalated: '升级报警',
  downgraded: '降级观察',
  clearance_pending: '待消警确认',
  cleared: '已消警关闭'
}

function round(val: number, digits = 4): number {
  if (!Number.isFinite(val)) return 0
  const f = 10 ** digits
  return Math.round((val + Number.EPSILON) * f) / f
}

function maxSeverity(a: AlarmSeverity, b: AlarmSeverity): AlarmSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b
}

function escalateByOne(sev: AlarmSeverity): AlarmSeverity {
  return RANK_TO_SEVERITY[Math.min(3, SEVERITY_RANK[sev] + 1)]!
}

function resolveThresholdTiers(t: UnifiedAlarmThresholds) {
  const redCumMm = Math.max(0.1, t.redCumulativeMm ?? t.controlCumulativeMm)
  const orangeCumMm = Math.max(0.05, Math.min(redCumMm, t.orangeCumulativeMm ?? redCumMm * 0.85))
  const yellowCumMm = Math.max(0.05, Math.min(orangeCumMm, t.yellowCumulativeMm ?? redCumMm * 0.7))

  const redRateMmPerDay = Math.max(0.05, t.redRateMmPerDay ?? t.controlRateMmPerDay)
  const orangeRateMmPerDay = Math.max(
    0.02,
    Math.min(redRateMmPerDay, t.orangeRateMmPerDay ?? redRateMmPerDay * 0.85)
  )
  const yellowRateMmPerDay = Math.max(
    0.02,
    Math.min(orangeRateMmPerDay, t.yellowRateMmPerDay ?? redRateMmPerDay * 0.7)
  )

  return {
    yellowCumMm: round(yellowCumMm, 3),
    orangeCumMm: round(orangeCumMm, 3),
    redCumMm: round(redCumMm, 3),
    yellowRateMmPerDay: round(yellowRateMmPerDay, 3),
    orangeRateMmPerDay: round(orangeRateMmPerDay, 3),
    redRateMmPerDay: round(redRateMmPerDay, 3)
  }
}

function evalThreeColor(absVal: number, yellow: number, orange: number, red: number): AlarmSeverity {
  if (absVal >= red) return 'red'
  if (absVal >= orange) return 'orange'
  if (absVal >= yellow) return 'yellow'
  return 'normal'
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 === 1 ? s[m]! : 0.5 * (s[m - 1]! + s[m]!)
}

/**
 * Evaluates a single monitoring indicator against unified dual-control 3-color thresholds,
 * 3-consecutive same-direction trend rule, and automated rate-spike detection.
 */
export function evaluateUnifiedMonitoringAlarm(
  input: UnifiedAlarmEvaluationInput
): UnifiedAlarmEvaluationResult {
  if (input.epochs.length === 0) {
    throw new Error(`测点 ${input.pointId} 缺少有效监测期次数据，无法执行双控三色预警判定`)
  }

  const limits = resolveThresholdTiers(input.thresholds)
  const epochs = [...input.epochs]
  const latest = epochs[epochs.length - 1]!
  const absCum = Math.abs(latest.cumulativeMm)
  const absRate = Math.abs(latest.rateMmPerDay)

  const cumulativeSeverity = evalThreeColor(
    absCum,
    limits.yellowCumMm,
    limits.orangeCumMm,
    limits.redCumMm
  )
  const rateSeverity = evalThreeColor(
    absRate,
    limits.yellowRateMmPerDay,
    limits.orangeRateMmPerDay,
    limits.redRateMmPerDay
  )
  const baseSeverity = maxSeverity(cumulativeSeverity, rateSeverity)

  const triggerReasons: string[] = []
  if (cumulativeSeverity !== 'normal') {
    triggerReasons.push(
      `累计变化量 ${latest.cumulativeMm >= 0 ? '+' : ''}${latest.cumulativeMm.toFixed(2)}mm 达到${SEVERITY_LABEL_ZH[cumulativeSeverity]}（限值 ${limits.yellowCumMm}/${limits.orangeCumMm}/${limits.redCumMm}mm）`
    )
  }
  if (rateSeverity !== 'normal') {
    triggerReasons.push(
      `变化速率 ${latest.rateMmPerDay >= 0 ? '+' : ''}${latest.rateMmPerDay.toFixed(2)}mm/d 达到${SEVERITY_LABEL_ZH[rateSeverity]}（限值 ${limits.yellowRateMmPerDay}/${limits.orangeRateMmPerDay}/${limits.redRateMmPerDay}mm/d）`
    )
  }

  // Rule A: 3 consecutive epochs same-direction trend trigger
  const minDelta = Math.max(0.05, input.thresholds.minTrendDeltaMm ?? Math.min(0.3, limits.yellowRateMmPerDay * 0.25))
  let consecutiveSameDirectionTrend = false
  let trendDirection: 'negative' | 'positive' | 'mixed' = 'mixed'

  if (epochs.length >= 3) {
    const last3Deltas: number[] = []
    for (let i = epochs.length - 3; i < epochs.length; i += 1) {
      const ep = epochs[i]!
      const prev = i > 0 ? epochs[i - 1]! : undefined
      const delta =
        ep.periodDeltaMm !== undefined && Number.isFinite(ep.periodDeltaMm)
          ? ep.periodDeltaMm
          : prev
            ? ep.cumulativeMm - prev.cumulativeMm
            : ep.rateMmPerDay
      last3Deltas.push(delta)
    }
    const allNeg = last3Deltas.every((d) => d <= -minDelta)
    const allPos = last3Deltas.every((d) => d >= minDelta)
    if (allNeg) {
      consecutiveSameDirectionTrend = true
      trendDirection = 'negative'
      triggerReasons.push(
        `连续 3 期同向负向发展（增量 ${last3Deltas.map((d) => d.toFixed(2)).join(' → ')}mm）`
      )
    } else if (allPos) {
      consecutiveSameDirectionTrend = true
      trendDirection = 'positive'
      triggerReasons.push(
        `连续 3 期同向正向隆起/位移（增量 ${last3Deltas.map((d) => `+${d.toFixed(2)}`).join(' → ')}mm）`
      )
    }
  }

  // Rule B: Automated rate-spike trigger
  const spikeFactor = Math.max(1.8, input.thresholds.rateSpikeFactor ?? 3.0)
  let rateSpikeTriggered = false
  let rateSpikeRatio = 1.0
  if (epochs.length >= 4) {
    const histAbsRates = epochs.slice(0, epochs.length - 1).map((e) => Math.abs(e.rateMmPerDay))
    const baselineRate = Math.max(0.15, median(histAbsRates))
    rateSpikeRatio = absRate / baselineRate
    if (rateSpikeRatio >= spikeFactor && absRate >= limits.yellowRateMmPerDay * 0.5) {
      rateSpikeTriggered = true
      triggerReasons.push(
        `自动化速率突变触发（当前 |v|=${absRate.toFixed(2)}mm/d 为历史中位速率 ${baselineRate.toFixed(2)}mm/d 的 ${rateSpikeRatio.toFixed(1)} 倍）`
      )
    }
  }

  let finalSeverity = baseSeverity
  if (consecutiveSameDirectionTrend && finalSeverity === 'normal') {
    finalSeverity = 'yellow'
  }
  if (rateSpikeTriggered) {
    finalSeverity = finalSeverity === 'normal' ? 'yellow' : escalateByOne(finalSeverity)
  }

  // Compute trailing consecutive stable epoch streak (for automatic clearance eligibility)
  let stableStreak = 0
  for (let i = epochs.length - 1; i >= 0; i -= 1) {
    const rCurr = Math.abs(epochs[i]!.rateMmPerDay)
    const withinRate = rCurr <= limits.yellowRateMmPerDay
    const prevRate = i > 0 ? Math.abs(epochs[i - 1]!.rateMmPerDay) : rCurr
    const nonAccel = rCurr <= prevRate + 0.15
    if (withinRate && nonAccel) {
      stableStreak += 1
    } else {
      break
    }
  }

  return {
    projectId: input.projectId,
    sectionId: input.sectionId?.trim() || 'DEFAULT-SECTION',
    pointId: input.pointId.trim(),
    monitoringItem: input.monitoringItem.trim(),
    unit: input.unit?.trim() || 'mm',
    evaluatedAtIso: latest.timestampIso,
    latestCumulativeMm: round(latest.cumulativeMm, 3),
    latestRateMmPerDay: round(latest.rateMmPerDay, 3),
    cumulativeSeverity,
    rateSeverity,
    baseSeverity,
    finalSeverity,
    consecutiveSameDirectionTrend,
    trendDirection,
    rateSpikeTriggered,
    rateSpikeRatio: round(rateSpikeRatio, 2),
    triggerReasons,
    resolvedLimits: limits,
    utilizationCumulativePct: round((absCum / limits.redCumMm) * 100, 1),
    utilizationRatePct: round((absRate / limits.redRateMmPerDay) * 100, 1),
    recentStableEpochStreak: stableStreak
  }
}

/**
 * Single-indicator warning vs multi-indicator composite alarm fusion grouped by section/zone.
 * - 1 active indicator -> single-indicator-warning (preserves its own severity)
 * - >=2 independent active indicators in same section -> multi-indicator-composite-alarm
 *   with automatic escalation (2+ yellow -> orange; orange + yellow/orange -> red).
 */
export function fuseMultiIndicatorAlarms(
  evaluations: readonly UnifiedAlarmEvaluationResult[]
): CompositeAlarmFusionGroup[] {
  const bySection = new Map<string, UnifiedAlarmEvaluationResult[]>()
  for (const ev of evaluations) {
    const key = `${ev.projectId}::${ev.sectionId}`
    const arr = bySection.get(key) ?? []
    arr.push(ev)
    bySection.set(key, arr)
  }

  const groups: CompositeAlarmFusionGroup[] = []
  for (const [groupKey, list] of bySection.entries()) {
    const active = list.filter((e) => e.finalSeverity !== 'normal')
    const sectionId = list[0]!.sectionId

    if (active.length === 0) {
      groups.push({
        groupKey,
        sectionId,
        fusionKind: 'normal',
        fusedSeverity: 'normal',
        activeIndicatorCount: 0,
        contributingIndicators: [],
        rationaleZh: `断面/分区 ${sectionId} 全部 ${list.length} 项监测指标均在控制限值以内。`
      })
      continue
    }

    const distinctItems = new Set(active.map((a) => `${a.monitoringItem}:${a.pointId}`))
    const distinctTypes = new Set(active.map((a) => a.monitoringItem))
    const highest = active.reduce<AlarmSeverity>(
      (acc, cur) => maxSeverity(acc, cur.finalSeverity),
      'normal'
    )

    const isComposite = distinctTypes.size >= 2 || distinctItems.size >= 2
    let fusedSeverity: AlarmSeverity = highest
    if (isComposite) {
      const orangeOrHigher = active.filter((a) => SEVERITY_RANK[a.finalSeverity] >= 2).length
      const yellowOrHigher = active.length
      if (highest === 'red' || (orangeOrHigher >= 1 && yellowOrHigher >= 2)) {
        fusedSeverity = 'red'
      } else if (yellowOrHigher >= 2) {
        fusedSeverity = 'orange'
      }
    }

    const fusionKind: CompositeAlarmFusionGroup['fusionKind'] = isComposite
      ? 'multi-indicator-composite-alarm'
      : 'single-indicator-warning'

    const rationaleZh = isComposite
      ? `断面/分区 ${sectionId} 存在 ${active.length} 项指标联动超限（涉及 ${[...distinctTypes].join(' + ')}），由单项预警融合升级为「多指标综合报警：${SEVERITY_LABEL_ZH[fusedSeverity]}」。`
      : `断面/分区 ${sectionId} 仅单项指标 ${active[0]!.monitoringItem}(${active[0]!.pointId}) 超限，判定为「单项预警：${SEVERITY_LABEL_ZH[fusedSeverity]}」，建议结合周边关联指标持续复核。`

    groups.push({
      groupKey,
      sectionId,
      fusionKind,
      fusedSeverity,
      activeIndicatorCount: active.length,
      contributingIndicators: active.map((a) => ({
        pointId: a.pointId,
        monitoringItem: a.monitoringItem,
        severity: a.finalSeverity,
        latestCumulativeMm: a.latestCumulativeMm,
        latestRateMmPerDay: a.latestRateMmPerDay,
        triggerReasons: a.triggerReasons
      })),
      rationaleZh
    })
  }

  return groups
}

/**
 * Automatic Clearance Verification (消警核验):
 * Verifies >= requiredStableEpochs (default 3) consecutive epochs/days where:
 * 1) |rate| <= rateLimitMmPerDay (within yellow/control rate limit)
 * 2) Deformation rate is non-accelerating (no monotonic surge across the window)
 */
export function verifyAlarmClearanceEligibility(params: {
  recentEpochs: readonly MonitoringAlarmEpochObservation[]
  rateLimitMmPerDay: number
  requiredStableEpochs?: number
  checkedAtIso?: string
}): ClearanceVerificationResult {
  const required = Math.max(3, Math.floor(params.requiredStableEpochs ?? 3))
  const rateLimit = Math.max(0.05, params.rateLimitMmPerDay)
  const checkedAtIso = params.checkedAtIso ?? new Date().toISOString()
  const reasonsZh: string[] = []

  const tail = params.recentEpochs.slice(-required)
  if (tail.length < required) {
    reasonsZh.push(`连续观测期数不足（当前仅 ${tail.length} 期，消警核验至少需连续 ${required} 期稳定）。`)
    return {
      eligible: false,
      stableEpochCount: tail.length,
      requiredStableEpochs: required,
      maxRecentRateMmPerDay:
        tail.length > 0 ? round(Math.max(...tail.map((e) => Math.abs(e.rateMmPerDay))), 3) : 0,
      rateLimitMmPerDay: round(rateLimit, 3),
      nonAccelerating: false,
      checkedAtIso,
      reasonsZh
    }
  }

  let stableCount = 0
  let maxRecentRate = 0
  const absRates = tail.map((e) => Math.abs(e.rateMmPerDay))
  for (const r of absRates) {
    if (r > maxRecentRate) maxRecentRate = r
    if (r <= rateLimit) stableCount += 1
  }

  // Non-accelerating check: last epoch rate must not strictly accelerate above earlier epochs beyond 0.15 mm/d noise
  const firstRate = absRates[0]!
  const lastRate = absRates[absRates.length - 1]!
  const strictlyAccelerating =
    absRates.length >= 3 &&
    absRates[1]! > absRates[0]! + 0.1 &&
    absRates[2]! > absRates[1]! + 0.1
  const nonAccelerating = !strictlyAccelerating && lastRate <= Math.max(firstRate + 0.15, rateLimit * 0.5)

  const withinLimit = stableCount >= required
  if (!withinLimit) {
    reasonsZh.push(
      `近 ${required} 期最大变化速率 ${maxRecentRate.toFixed(2)}mm/d 超出消警速率限值 ${rateLimit.toFixed(2)}mm/d（达标期数 ${stableCount}/${required}）。`
    )
  } else {
    reasonsZh.push(
      `近 ${required} 期变化速率全部收敛至限值内（最大 ${maxRecentRate.toFixed(2)}mm/d ≤ ${rateLimit.toFixed(2)}mm/d）。`
    )
  }

  if (!nonAccelerating) {
    reasonsZh.push(
      `近 ${required} 期变形速率呈加速上升趋势（${absRates.map((r) => r.toFixed(2)).join(' → ')}mm/d），尚不满足无加速消警条件。`
    )
  } else {
    reasonsZh.push(
      `近 ${required} 期变形趋势收敛且无加速迹象（|速率|：${absRates.map((r) => r.toFixed(2)).join(' → ')}mm/d）。`
    )
  }

  return {
    eligible: withinLimit && nonAccelerating,
    stableEpochCount: stableCount,
    requiredStableEpochs: required,
    maxRecentRateMmPerDay: round(maxRecentRate, 3),
    rateLimitMmPerDay: round(rateLimit, 3),
    nonAccelerating,
    checkedAtIso,
    reasonsZh
  }
}

export function buildClearanceConfirmationDocument(params: {
  alarm: AlarmLedgerRecord
  verification: ClearanceVerificationResult
  operatorName: string
  approverName: string
  note?: string
  clearedAtIso?: string
}): ClearanceConfirmationDocument {
  const clearedAtIso = params.clearedAtIso ?? new Date().toISOString()
  const docId = `XJ-${params.alarm.pointId.replace(/[^A-Za-z0-9_-]/g, '')}-${clearedAtIso.slice(0, 10).replaceAll('-', '')}`
  const titleZh = `监测预警消警申请与确认单（${params.alarm.pointId}）`

  const markdown = [
    `# 《监测预警消警申请/确认单》`,
    '',
    `> **【审阅声明】** ${ALARM_CLEARANCE_DRAFT_NOTICE_ZH}。`,
    '',
    '## 一、预警事件基本信息',
    '',
    '| 字段 | 内容 |',
    '| --- | --- |',
    `| 消警单编号 | ${docId} |`,
    `| 预警台账编号 | ${params.alarm.alarmId} |`,
    `| 所属项目 | ${params.alarm.projectId} |`,
    `| 断面/分区 | ${params.alarm.sectionId} |`,
    `| 监测项目与测点 | ${params.alarm.monitoringItem} / **${params.alarm.pointId}** |`,
    `| 预警类型 | ${params.alarm.fusionKind === 'multi-indicator-composite-alarm' ? '多指标综合报警' : '单项预警'} |`,
    `| 峰值预警等级 | **${SEVERITY_LABEL_ZH[params.alarm.peakSeverity]}** |`,
    `| 触发时间 | ${params.alarm.triggeredAtIso} |`,
    `| 消警确认时间 | ${clearedAtIso} |`,
    `| 最新累计 / 速率 | ${params.alarm.latestCumulativeMm.toFixed(2)} ${params.alarm.unit} / ${params.alarm.latestRateMmPerDay.toFixed(2)} ${params.alarm.unit}/d |`,
    '',
    '## 二、自动消警核验结论',
    '',
    `- **核验判定**：**${params.verification.eligible ? '通过（满足连续稳定且无加速消警条件）' : '未通过（人工复核说明）'}**`,
    `- **连续稳定期数**：${params.verification.stableEpochCount} / ${params.verification.requiredStableEpochs} 期`,
    `- **近 3 期最大速率**：${params.verification.maxRecentRateMmPerDay.toFixed(2)} ${params.alarm.unit}/d（消警限值 ≤ ${params.verification.rateLimitMmPerDay.toFixed(2)} ${params.alarm.unit}/d）`,
    `- **无加速趋势检核**：${params.verification.nonAccelerating ? '通过' : '未通过'}`,
    ...params.verification.reasonsZh.map((r) => `- ${r}`),
    ...(params.note?.trim() ? [`- **现场处置与消警说明**：${params.note.trim()}`] : []),
    '',
    '## 三、全生命周期状态流转轨迹',
    '',
    '| 序号 | 时间 | 状态变更 | 等级变更 | 操作人 | 依据说明 |',
    '| ---: | --- | --- | --- | --- | --- |',
    ...params.alarm.transitions.map(
      (t, idx) =>
        `| ${idx + 1} | ${t.atIso} | ${t.fromState ? LIFECYCLE_STATE_LABEL_ZH[t.fromState] : '—'} → ${LIFECYCLE_STATE_LABEL_ZH[t.toState]} | ${t.fromSeverity ? SEVERITY_LABEL_ZH[t.fromSeverity] : '—'} → ${SEVERITY_LABEL_ZH[t.toSeverity]} | ${t.actor} | ${t.reason} |`
    ),
    '',
    '## 四、签认栏',
    '',
    `- 监测单位消警申请人：${params.operatorName || '__________'} ｜ 日期：${clearedAtIso.slice(0, 10)}`,
    `- 监测技术负责人审核：${params.approverName || '__________'} ｜ 签字：__________`,
    `- 监理 / 运营保护单位确认：__________ ｜ 签字：__________`,
    ''
  ].join('\n')

  const json: Record<string, unknown> = {
    documentId: docId,
    titleZh,
    alarmId: params.alarm.alarmId,
    projectId: params.alarm.projectId,
    sectionId: params.alarm.sectionId,
    pointId: params.alarm.pointId,
    monitoringItem: params.alarm.monitoringItem,
    fusionKind: params.alarm.fusionKind,
    peakSeverity: params.alarm.peakSeverity,
    triggeredAtIso: params.alarm.triggeredAtIso,
    clearedAtIso,
    operatorName: params.operatorName,
    approverName: params.approverName,
    note: params.note ?? '',
    verification: params.verification,
    transitions: params.alarm.transitions,
    draftNoticeZh: ALARM_CLEARANCE_DRAFT_NOTICE_ZH
  }

  return {
    documentId: docId,
    titleZh,
    alarmId: params.alarm.alarmId,
    projectId: params.alarm.projectId,
    sectionId: params.alarm.sectionId,
    pointId: params.alarm.pointId,
    monitoringItem: params.alarm.monitoringItem,
    peakSeverity: params.alarm.peakSeverity,
    triggeredAtIso: params.alarm.triggeredAtIso,
    clearedAtIso,
    approverName: params.approverName,
    operatorName: params.operatorName,
    verification: params.verification,
    draftNoticeZh: ALARM_CLEARANCE_DRAFT_NOTICE_ZH,
    markdown,
    json
  }
}

// ======================= Persistent SQLite + Automatic JSON Fallback Ledger =======================

export interface AlarmLedgerStoreOptions {
  /** Directory or explicit SQLite file path. */
  dbPath?: string
  /** Optional explicit JSON fallback file path. */
  jsonPath?: string
  /** Run purely in memory without touching disk (for fast unit tests). */
  inMemory?: boolean
}

type BetterSqliteDbLike = {
  pragma(sql: string): unknown
  exec(sql: string): unknown
  prepare(sql: string): {
    all(...args: unknown[]): unknown[]
    get(...args: unknown[]): unknown
    run(...args: unknown[]): unknown
  }
  close(): void
}

export class AlarmLedgerStore {
  private readonly dbPath?: string
  private readonly jsonPath?: string
  private readonly inMemory: boolean
  private db: BetterSqliteDbLike | null = null
  private backend: 'sqlite' | 'json' | 'memory' = 'memory'
  private cache = new Map<string, AlarmLedgerRecord>()
  private initialized = false

  constructor(options?: AlarmLedgerStoreOptions) {
    this.inMemory = Boolean(options?.inMemory)
    this.dbPath = options?.dbPath
    this.jsonPath =
      options?.jsonPath ??
      (options?.dbPath ? `${options.dbPath.replace(/\.sqlite$/i, '')}.fallback.json` : undefined)
  }

  get storageBackend(): 'sqlite' | 'json' | 'memory' {
    return this.backend
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    this.initialized = true

    if (this.inMemory || (!this.dbPath && !this.jsonPath)) {
      this.backend = 'memory'
      return
    }

    if (this.dbPath) {
      try {
        await mkdir(dirname(this.dbPath), { recursive: true })
        const sqliteMod = await import('better-sqlite3')
        const DatabaseCtor = sqliteMod.default as unknown as new (path: string) => BetterSqliteDbLike
        const db = new DatabaseCtor(this.dbPath)
        db.pragma('journal_mode = WAL')
        db.pragma('busy_timeout = 3000')
        db.exec(`
          CREATE TABLE IF NOT EXISTS monitoring_alarms_v070 (
            alarm_id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            section_id TEXT NOT NULL,
            point_id TEXT NOT NULL,
            monitoring_item TEXT NOT NULL,
            state TEXT NOT NULL,
            current_severity TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_monitoring_alarms_proj
            ON monitoring_alarms_v070(project_id, state);
        `)
        this.db = db
        this.backend = 'sqlite'
        const rows = db
          .prepare('SELECT payload_json FROM monitoring_alarms_v070 ORDER BY updated_at DESC')
          .all() as Array<{ payload_json: string }>
        for (const row of rows) {
          try {
            const parsed = JSON.parse(row.payload_json) as AlarmLedgerRecord
            if (parsed?.alarmId) this.cache.set(parsed.alarmId, parsed)
          } catch {
            // Skip malformed historical row
          }
        }
        return
      } catch {
        // Automatic graceful fallback when better-sqlite3 native ABI mismatches Node vs Electron
        try {
          this.db?.close()
        } catch {
          // ignore
        }
        this.db = null
      }
    }

    if (this.jsonPath) {
      this.backend = 'json'
      try {
        const raw = await readFile(this.jsonPath, 'utf8')
        const parsed = JSON.parse(raw) as { alarms?: AlarmLedgerRecord[] }
        for (const item of parsed.alarms ?? []) {
          if (item?.alarmId) this.cache.set(item.alarmId, item)
        }
      } catch {
        // File does not exist yet; will be created on first persist
      }
    }
  }

  private async persistRecord(record: AlarmLedgerRecord): Promise<void> {
    this.cache.set(record.alarmId, record)
    if (this.backend === 'sqlite' && this.db) {
      this.db
        .prepare(
          `INSERT INTO monitoring_alarms_v070
            (alarm_id, project_id, section_id, point_id, monitoring_item, state, current_severity, updated_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(alarm_id) DO UPDATE SET
            state = excluded.state,
            current_severity = excluded.current_severity,
            updated_at = excluded.updated_at,
            payload_json = excluded.payload_json`
        )
        .run(
          record.alarmId,
          record.projectId,
          record.sectionId,
          record.pointId,
          record.monitoringItem,
          record.state,
          record.currentSeverity,
          record.updatedAtIso,
          JSON.stringify(record)
        )
      return
    }

    if (this.backend === 'json' && this.jsonPath) {
      await mkdir(dirname(this.jsonPath), { recursive: true })
      const tmpPath = `${this.jsonPath}.${process.pid}.tmp`
      const payload = JSON.stringify({ alarms: [...this.cache.values()] }, null, 2)
      await writeFile(tmpPath, payload, 'utf8')
      await rename(tmpPath, this.jsonPath)
    }
  }

  async close(): Promise<void> {
    try {
      this.db?.close()
    } catch {
      // ignore
    }
    this.db = null
  }

  async listAlarms(filters?: {
    projectId?: string
    state?: AlarmLifecycleState
    severity?: AlarmSeverity
  }): Promise<AlarmLedgerRecord[]> {
    await this.initialize()
    return [...this.cache.values()]
      .filter((a) => {
        if (filters?.projectId && a.projectId !== filters.projectId) return false
        if (filters?.state && a.state !== filters.state) return false
        if (filters?.severity && a.currentSeverity !== filters.severity) return false
        return true
      })
      .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
  }

  async getAlarm(alarmId: string): Promise<AlarmLedgerRecord | undefined> {
    await this.initialize()
    return this.cache.get(alarmId)
  }

  /**
   * Ingests a unified alarm evaluation into the lifecycle state machine:
   * - Creates a new `triggered` record if no open alarm exists for (project, point, item) and severity > normal
   * - Transitions existing open alarm to `escalated`, `downgraded`, or `persistent`
   * - If latest epoch is `normal`, increments consecutiveStableEpochs toward clearance
   */
  async ingestEvaluation(
    evaluation: UnifiedAlarmEvaluationResult,
    options?: {
      actor?: string
      fusionKind?: 'single-indicator-warning' | 'multi-indicator-composite-alarm'
      compositeGroupKey?: string
    }
  ): Promise<AlarmLedgerRecord | null> {
    await this.initialize()
    const actor = options?.actor ?? 'system-engine'
    const existing = [...this.cache.values()].find(
      (a) =>
        a.projectId === evaluation.projectId &&
        a.pointId === evaluation.pointId &&
        a.monitoringItem === evaluation.monitoringItem &&
        a.state !== 'cleared'
    )

    if (!existing) {
      if (evaluation.finalSeverity === 'normal') return null
      const alarmId = `ALM-${randomUUID().slice(0, 8).toUpperCase()}`
      const record: AlarmLedgerRecord = {
        alarmId,
        projectId: evaluation.projectId,
        sectionId: evaluation.sectionId,
        pointId: evaluation.pointId,
        monitoringItem: evaluation.monitoringItem,
        unit: evaluation.unit,
        state: 'triggered',
        currentSeverity: evaluation.finalSeverity,
        peakSeverity: evaluation.finalSeverity,
        fusionKind: options?.fusionKind ?? 'single-indicator-warning',
        ...(options?.compositeGroupKey ? { compositeGroupKey: options.compositeGroupKey } : {}),
        latestCumulativeMm: evaluation.latestCumulativeMm,
        latestRateMmPerDay: evaluation.latestRateMmPerDay,
        triggerReasons: [...evaluation.triggerReasons],
        consecutiveActiveEpochs: 1,
        consecutiveStableEpochs: 0,
        triggeredAtIso: evaluation.evaluatedAtIso,
        updatedAtIso: evaluation.evaluatedAtIso,
        transitions: [
          {
            fromState: null,
            toState: 'triggered',
            fromSeverity: null,
            toSeverity: evaluation.finalSeverity,
            atIso: evaluation.evaluatedAtIso,
            actor,
            reason: evaluation.triggerReasons.join('；') || '触发双控预警'
          }
        ]
      }
      await this.persistRecord(record)
      return record
    }

    const prevState = existing.state
    const prevSeverity = existing.currentSeverity
    const newSeverity = evaluation.finalSeverity
    let nextState: AlarmLifecycleState = existing.state
    let reason = ''

    if (newSeverity === 'normal') {
      // Returned to normal: remain active/downgraded while accumulating stable epochs for clearance verification
      const nextStable = Math.max(existing.consecutiveStableEpochs + 1, evaluation.recentStableEpochStreak)
      nextState = prevState === 'clearance_pending' ? 'clearance_pending' : 'downgraded'
      reason = `本期监测回归正常，连续稳定期数累计至 ${nextStable} 期`
      const updated: AlarmLedgerRecord = {
        ...existing,
        state: nextState,
        currentSeverity: 'normal',
        latestCumulativeMm: evaluation.latestCumulativeMm,
        latestRateMmPerDay: evaluation.latestRateMmPerDay,
        consecutiveStableEpochs: nextStable,
        updatedAtIso: evaluation.evaluatedAtIso,
        transitions: [
          ...existing.transitions,
          {
            fromState: prevState,
            toState: nextState,
            fromSeverity: prevSeverity,
            toSeverity: 'normal',
            atIso: evaluation.evaluatedAtIso,
            actor,
            reason
          }
        ]
      }
      await this.persistRecord(updated)
      return updated
    }

    const prevRank = SEVERITY_RANK[prevSeverity]
    const newRank = SEVERITY_RANK[newSeverity]
    if (newRank > prevRank) {
      nextState = 'escalated'
      reason = `预警等级由 ${SEVERITY_LABEL_ZH[prevSeverity]} 升级至 ${SEVERITY_LABEL_ZH[newSeverity]}：${evaluation.triggerReasons.join('；')}`
    } else if (newRank < prevRank) {
      nextState = 'downgraded'
      reason = `预警等级由 ${SEVERITY_LABEL_ZH[prevSeverity]} 降级至 ${SEVERITY_LABEL_ZH[newSeverity]}`
    } else {
      nextState = 'persistent'
      reason = `持续维持 ${SEVERITY_LABEL_ZH[newSeverity]}（连续第 ${existing.consecutiveActiveEpochs + 1} 期）`
    }

    const updated: AlarmLedgerRecord = {
      ...existing,
      state: nextState,
      currentSeverity: newSeverity,
      peakSeverity: maxSeverity(existing.peakSeverity, newSeverity),
      fusionKind: options?.fusionKind ?? existing.fusionKind,
      ...(options?.compositeGroupKey ? { compositeGroupKey: options.compositeGroupKey } : {}),
      latestCumulativeMm: evaluation.latestCumulativeMm,
      latestRateMmPerDay: evaluation.latestRateMmPerDay,
      triggerReasons: [...evaluation.triggerReasons],
      consecutiveActiveEpochs: existing.consecutiveActiveEpochs + 1,
      consecutiveStableEpochs: 0,
      updatedAtIso: evaluation.evaluatedAtIso,
      transitions: [
        ...existing.transitions,
        {
          fromState: prevState,
          toState: nextState,
          fromSeverity: prevSeverity,
          toSeverity: newSeverity,
          atIso: evaluation.evaluatedAtIso,
          actor,
          reason
        }
      ]
    }
    await this.persistRecord(updated)
    return updated
  }

  async acknowledgeAlarm(
    alarmId: string,
    actor: string,
    note?: string,
    atIso?: string
  ): Promise<AlarmLedgerRecord> {
    await this.initialize()
    const existing = this.cache.get(alarmId)
    if (!existing) throw new Error(`未找到预警台账记录 ${alarmId}`)
    const now = atIso ?? new Date().toISOString()
    const updated: AlarmLedgerRecord = {
      ...existing,
      acknowledgedBy: actor.trim() || 'monitoring-engineer',
      acknowledgedAtIso: now,
      acknowledgedNote: note?.trim() || '已确认预警并启动现场核查与加密观测',
      updatedAtIso: now,
      transitions: [
        ...existing.transitions,
        {
          fromState: existing.state,
          toState: existing.state,
          fromSeverity: existing.currentSeverity,
          toSeverity: existing.currentSeverity,
          atIso: now,
          actor: actor.trim() || 'monitoring-engineer',
          reason: `确认响应：${note?.trim() || '已接收预警并通知相关参建方'}`
        }
      ]
    }
    await this.persistRecord(updated)
    return updated
  }

  async requestClearance(params: {
    alarmId: string
    verification: ClearanceVerificationResult
    actor: string
    note?: string
    atIso?: string
    allowManualOverride?: boolean
  }): Promise<AlarmLedgerRecord> {
    await this.initialize()
    const existing = this.cache.get(params.alarmId)
    if (!existing) throw new Error(`未找到预警台账记录 ${params.alarmId}`)
    if (existing.state === 'cleared') return existing
    if (!params.verification.eligible && !params.allowManualOverride) {
      throw new Error(
        `自动消警核验未通过，禁止发起消警申请：${params.verification.reasonsZh.join('；')}`
      )
    }
    const now = params.atIso ?? new Date().toISOString()
    const updated: AlarmLedgerRecord = {
      ...existing,
      state: 'clearance_pending',
      clearanceVerification: params.verification,
      consecutiveStableEpochs: Math.max(
        existing.consecutiveStableEpochs,
        params.verification.stableEpochCount
      ),
      updatedAtIso: now,
      transitions: [
        ...existing.transitions,
        {
          fromState: existing.state,
          toState: 'clearance_pending',
          fromSeverity: existing.currentSeverity,
          toSeverity: existing.currentSeverity,
          atIso: now,
          actor: params.actor.trim() || 'monitoring-engineer',
          reason: params.note?.trim() || '自动消警核验通过，提交消警申请待签认'
        }
      ]
    }
    await this.persistRecord(updated)
    return updated
  }

  async confirmClearance(params: {
    alarmId: string
    operatorName: string
    approverName: string
    note?: string
    atIso?: string
  }): Promise<{ alarm: AlarmLedgerRecord; document: ClearanceConfirmationDocument }> {
    await this.initialize()
    const existing = this.cache.get(params.alarmId)
    if (!existing) throw new Error(`未找到预警台账记录 ${params.alarmId}`)
    if (existing.state !== 'clearance_pending' && existing.state !== 'cleared') {
      throw new Error(
        `预警 ${params.alarmId} 当前状态为「${LIFECYCLE_STATE_LABEL_ZH[existing.state]}」，须先完成自动消警核验并提交消警申请进入「待消警确认」后方可确认消警。`
      )
    }
    const now = params.atIso ?? new Date().toISOString()
    const verification: ClearanceVerificationResult = existing.clearanceVerification ?? {
      eligible: true,
      stableEpochCount: Math.max(3, existing.consecutiveStableEpochs),
      requiredStableEpochs: 3,
      maxRecentRateMmPerDay: Math.abs(existing.latestRateMmPerDay),
      rateLimitMmPerDay: Math.max(1.0, Math.abs(existing.latestRateMmPerDay)),
      nonAccelerating: true,
      checkedAtIso: now,
      reasonsZh: ['已满足消警核验条件']
    }

    const withTransition: AlarmLedgerRecord = {
      ...existing,
      state: 'cleared',
      currentSeverity: 'normal',
      clearedAtIso: now,
      updatedAtIso: now,
      transitions: [
        ...existing.transitions,
        {
          fromState: existing.state,
          toState: 'cleared',
          fromSeverity: existing.currentSeverity,
          toSeverity: 'normal',
          atIso: now,
          actor: params.approverName.trim() || params.operatorName.trim() || 'approver',
          reason: params.note?.trim() || '消警核验确认通过，正式关闭预警事件并出具《消警确认单》'
        }
      ]
    }

    const document = buildClearanceConfirmationDocument({
      alarm: withTransition,
      verification,
      operatorName: params.operatorName,
      approverName: params.approverName,
      note: params.note,
      clearedAtIso: now
    })

    const finalized: AlarmLedgerRecord = {
      ...withTransition,
      clearanceDocument: document
    }
    await this.persistRecord(finalized)
    return { alarm: finalized, document }
  }
}

export function defaultAlarmLedgerPath(workspaceDir: string): string {
  return join(workspaceDir, '.railwise', 'monitoring-alarms-v070.sqlite')
}
