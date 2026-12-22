import type { MonitoringAnalysisV1, MonitoringObservationV1, RailwiseProjectV1 } from '../contracts/engineering.js'
import { monitoringTrendInstant } from './engineering-trend-chart.js'
import {
  evaluateUnifiedMonitoringAlarm,
  fuseMultiIndicatorAlarms,
  type CompositeAlarmFusionGroup,
  type UnifiedAlarmEvaluationResult
} from './monitoring-alarm-lifecycle.js'

const PERIOD_DELTA_HEADER_RE = /(?:本次|单次|本期变化|周期变化|增量|delta|period[\s_-]*change)/i

export type MonitoringAnalysisOptions = {
  valueColumnName?: string
  warningThresholdColumnName?: string
  alarmThresholdColumnName?: string
  controlThresholdColumnName?: string
}

function parseOptionalThreshold(sourceFields: Record<string, unknown> | undefined, columnName: string | undefined): number | undefined {
  if (!sourceFields || !columnName) return undefined
  const raw = sourceFields[columnName]
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

/**
 * Deterministic monitoring analysis v2.1:
 * - Preserves source `cumulative` and `rate` on single-epoch daily summary tables
 *   (instead of discarding them when items.length === 1).
 * - Avoids second-differencing a period-delta column ("本次变化量") into acceleration.
 * - Evaluates dual-control (cumulative + current/rate) thresholds with explicit
 *   warning / alarm / control support while preserving scalar threshold compatibility.
 */
export function calculateMonitoringAnalysisV2(
  project: RailwiseProjectV1,
  observations: readonly MonitoringObservationV1[],
  options?: MonitoringAnalysisOptions
): MonitoringAnalysisV1['results'] {
  const isDeltaValueColumn = Boolean(options?.valueColumnName && PERIOD_DELTA_HEADER_RE.test(options.valueColumnName))
  const instants = new Map(observations.map(observation => [observation.id, monitoringTrendInstant(observation.timestamp).instant]))
  const grouped = new Map<string, MonitoringObservationV1[]>()
  for (const observation of observations) {
    const key = JSON.stringify([observation.monitoringItem, observation.point])
    const list = grouped.get(key) ?? []
    list.push(observation)
    grouped.set(key, list)
  }
  return [...grouped.values()].map((items) => {
    items.sort((a, b) => instants.get(a.id)! - instants.get(b.id)! || a.id.localeCompare(b.id))
    const current = items.at(-1)
    const previous = items.at(-2)
    const first = items[0]
    const projectUnit = project.unit.trim()
    const units = new Set(items.map(item => item.unit?.trim() || projectUnit))
    const currentUnit = current?.unit?.trim() || projectUnit
    const unitStatus = units.size > 1 ? 'conflict' as const : currentUnit === projectUnit ? 'aligned' as const : 'source-differs' as const
    const ambiguousPeriod = items.some((item, index) => index > 0 && instants.get(item.id) === instants.get(items[index - 1]!.id))
    const cumulativeFlags = items.map(item => item.cumulative !== undefined)
    const cumulativeBasis = cumulativeFlags.every(Boolean)
      ? 'source-cumulative' as const
      : cumulativeFlags.every(flag => !flag)
        ? 'observed-value' as const
        : 'mixed-unavailable' as const
    const safeForArithmetic = unitStatus !== 'conflict' && !ambiguousPeriod
    const safeForThreshold = unitStatus === 'aligned' && !ambiguousPeriod
    const safeCumulative = safeForArithmetic && cumulativeBasis !== 'mixed-unavailable'

    // Single-row daily summary sheets carrying an explicit source cumulative column
    // MUST preserve that cumulative reading instead of wiping it to undefined.
    const cumulativeChange = !safeCumulative || !current || !first
      ? undefined
      : current !== first
        ? (cumulativeBasis === 'source-cumulative' ? current.cumulative! - first.cumulative! : current.value - first.value)
        : (cumulativeBasis === 'source-cumulative' ? current.cumulative : undefined)

    const intervalDays = current && previous ? (instants.get(current.id)! - instants.get(previous.id)!) / 86_400_000 : undefined
    let rate: number | undefined
    if (safeForArithmetic && current) {
      if (current.rate !== undefined && Number.isFinite(current.rate)) {
        rate = current.rate
      } else if (previous && Number.isFinite(intervalDays) && intervalDays! > 0) {
        if (isDeltaValueColumn) {
          // `value` is already period delta ("本次变化量"): divide directly by dt
          // rather than computing second difference (acceleration).
          rate = current.value / intervalDays!
        } else {
          rate = (current.value - previous.value) / intervalDays!
        }
      }
    }

    const trend = cumulativeChange === undefined
      ? 'unknown'
      : Math.abs(cumulativeChange) < 1e-9
        ? 'stable'
        : cumulativeChange > 0
          ? 'rising'
          : 'falling'

    const itemKey = current?.monitoringItem ?? ''
    const rowControl = parseOptionalThreshold(current?.sourceFields as Record<string, unknown> | undefined, options?.controlThresholdColumnName)
    const rowAlarm = parseOptionalThreshold(current?.sourceFields as Record<string, unknown> | undefined, options?.alarmThresholdColumnName)
    const rowWarning = parseOptionalThreshold(current?.sourceFields as Record<string, unknown> | undefined, options?.warningThresholdColumnName)

    const controlLimit =
      rowControl ??
      project.thresholds[`${itemKey}:control`] ??
      project.thresholds.control
    const alarmLimit =
      rowAlarm ??
      project.thresholds[itemKey] ??
      project.thresholds[`${itemKey}:alarm`] ??
      project.thresholds.alarm ??
      project.thresholds.default
    const primaryUpperLimit = alarmLimit ?? controlLimit
    const warningLimit =
      rowWarning ??
      project.thresholds[`${itemKey}:warning`] ??
      project.thresholds.warning ??
      (primaryUpperLimit !== undefined ? primaryUpperLimit * 0.8 : undefined)
    const rateLimit =
      project.thresholds[`${itemKey}:rate`] ??
      project.thresholds.rate

    const effectiveMagnitude = Math.max(
      Math.abs(current?.value ?? 0),
      Math.abs(cumulativeChange ?? 0)
    )
    const rateMagnitude = rate !== undefined ? Math.abs(rate) : 0
    const hasAnyLimit =
      controlLimit !== undefined ||
      alarmLimit !== undefined ||
      warningLimit !== undefined ||
      rateLimit !== undefined

    let thresholdStatus: 'normal' | 'warning' | 'alarm' | 'control' | 'unresolved' = 'unresolved'
    if (safeForThreshold && hasAnyLimit) {
      const valueControl = controlLimit !== undefined && effectiveMagnitude >= controlLimit
      const valueAlarm = alarmLimit !== undefined && effectiveMagnitude >= alarmLimit
      const rateAlarm = rateLimit !== undefined && rateMagnitude >= rateLimit
      const valueWarning = warningLimit !== undefined && effectiveMagnitude >= warningLimit
      const rateWarning = rateLimit !== undefined && rateMagnitude >= rateLimit * 0.8
      thresholdStatus = valueControl
        ? 'control'
        : valueAlarm || rateAlarm
          ? 'alarm'
          : valueWarning || rateWarning
            ? 'warning'
            : 'normal'
    }

    const anomalyLimit = alarmLimit ?? controlLimit
    const anomaly = safeForThreshold && (
      (anomalyLimit !== undefined && Math.abs(cumulativeChange ?? 0) > anomalyLimit) ||
      (rateLimit !== undefined && rateMagnitude > rateLimit)
    )

    return {
      monitoringItem: current?.monitoringItem ?? items[0].monitoringItem,
      point: current?.point ?? items[0].point,
      currentValue: current?.value,
      previousValue: previous?.value,
      cumulativeChange,
      changeRate: rate,
      trend,
      anomaly,
      thresholdStatus,
      unit: currentUnit,
      unitStatus,
      cumulativeBasis
    }
  })
}

export interface UnifiedMonitoringAlarmBatchResult {
  evaluations: UnifiedAlarmEvaluationResult[]
  compositeGroups: CompositeAlarmFusionGroup[]
}

/**
 * Evaluates full observation history with the unified v0.7.0 3-color dual-control
 * alarm rules (yellow/orange/red + 3-consecutive same-direction trend + rate spike +
 * multi-indicator composite alarm fusion), keeping `calculateMonitoringAnalysisV2`
 * replay-exact for historical manifests.
 */
export function calculateUnifiedMonitoringAlarms(
  project: RailwiseProjectV1,
  observations: readonly MonitoringObservationV1[],
  options?: MonitoringAnalysisOptions & { sectionId?: string }
): UnifiedMonitoringAlarmBatchResult {
  const isDeltaValueColumn = Boolean(options?.valueColumnName && PERIOD_DELTA_HEADER_RE.test(options.valueColumnName))
  const instants = new Map(
    observations.map((obs) => [obs.id, monitoringTrendInstant(obs.timestamp).instant])
  )
  const grouped = new Map<string, MonitoringObservationV1[]>()
  for (const obs of observations) {
    const key = JSON.stringify([obs.monitoringItem, obs.point])
    const list = grouped.get(key) ?? []
    list.push(obs)
    grouped.set(key, list)
  }

  const evaluations: UnifiedAlarmEvaluationResult[] = []
  for (const items of grouped.values()) {
    items.sort((a, b) => instants.get(a.id)! - instants.get(b.id)! || a.id.localeCompare(b.id))
    const first = items[0]!
    const itemKey = first.monitoringItem
    const controlCum =
      project.thresholds[`${itemKey}:control`] ??
      project.thresholds[itemKey] ??
      project.thresholds[`${itemKey}:alarm`] ??
      project.thresholds.control ??
      project.thresholds.alarm ??
      project.thresholds.default ??
      10
    const controlRate =
      project.thresholds[`${itemKey}:rate`] ??
      project.thresholds.rate ??
      Math.max(1.0, controlCum * 0.2)

    const yellowCum = project.thresholds[`${itemKey}:warning`] ?? project.thresholds.warning
    const orangeCum = project.thresholds[`${itemKey}:orange`] ?? project.thresholds.orange

    const epochs = items.map((obs, idx) => {
      const prev = idx > 0 ? items[idx - 1]! : undefined
      const cum =
        obs.cumulative !== undefined && Number.isFinite(obs.cumulative)
          ? obs.cumulative
          : obs.value - first.value
      const prevCum = prev
        ? prev.cumulative !== undefined && Number.isFinite(prev.cumulative)
          ? prev.cumulative
          : prev.value - first.value
        : 0
      const periodDelta =
        obs.periodDelta !== undefined && Number.isFinite(obs.periodDelta)
          ? obs.periodDelta
          : isDeltaValueColumn
            ? obs.value
            : idx === 0
              ? 0
              : cum - prevCum
      const dtDays = prev
        ? Math.max(1 / 24, (instants.get(obs.id)! - instants.get(prev.id)!) / 86_400_000)
        : 1
      const rate =
        obs.rate !== undefined && Number.isFinite(obs.rate) ? obs.rate : periodDelta / dtDays
      return {
        timestampIso: obs.timestamp,
        day: (instants.get(obs.id)! - instants.get(first.id)!) / 86_400_000,
        cumulativeMm: cum,
        periodDeltaMm: periodDelta,
        rateMmPerDay: rate
      }
    })

    const sectionFromField =
      typeof first.sourceFields?.sectionId === 'string' && first.sourceFields.sectionId.trim()
        ? first.sourceFields.sectionId.trim()
        : undefined

    evaluations.push(
      evaluateUnifiedMonitoringAlarm({
        projectId: project.id,
        sectionId: sectionFromField ?? options?.sectionId ?? project.name,
        pointId: first.point,
        monitoringItem: first.monitoringItem,
        unit: first.unit?.trim() || project.unit,
        thresholds: {
          controlCumulativeMm: controlCum,
          controlRateMmPerDay: controlRate,
          ...(yellowCum !== undefined && yellowCum > 0 && yellowCum < controlCum
            ? { yellowCumulativeMm: yellowCum }
            : {}),
          ...(orangeCum !== undefined && orangeCum > 0 && orangeCum < controlCum
            ? { orangeCumulativeMm: orangeCum }
            : {})
        },
        epochs
      })
    )
  }

  const compositeGroups = fuseMultiIndicatorAlarms(evaluations)
  return { evaluations, compositeGroups }
}
