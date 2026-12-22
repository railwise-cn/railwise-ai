import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { Activity, ChevronLeft, ChevronRight, Search, Sparkles } from 'lucide-react'
import { runMonitoringSignalPipeline } from '../../../../../kun/src/engineering/monitoring-signal-engine'
import { runMultiModelForecast } from '../../../../../kun/src/engineering/monitoring-forecast-engine'

export type DatasetSeriesSample = {
  id: string
  timestamp: string
  instant: number
  value: number
  singleChange: number
  cumulative: number
  rate: number
  temperatureC?: number
  waterLevelM?: number
}

export type DatasetSeriesPoint = {
  point: string
  maxAbsValue: number
  maxAbsCumulative: number
  samples: DatasetSeriesSample[]
}

export type DatasetSeriesPayload = {
  datasetId: string
  projectId: string
  unit: string
  thresholds: Record<string, number>
  items: Array<{
    monitoringItem: string
    unit: string
    points: DatasetSeriesPoint[]
  }>
}

type MetricKey = 'raw' | 'single' | 'cumulative' | 'rate'

const SERIES_COLORS = [
  '#2563eb',
  '#dc2626',
  '#16a34a',
  '#d97706',
  '#9333ea',
  '#0891b2',
  '#e11d48',
  '#65a30d',
  '#c026d3',
  '#ea580c',
  '#0284c7',
  '#4f46e5'
]

const PAGE_SIZE = 10
const VIEW_W = 920
const VIEW_H = 326
const PAD_L = 72
const PAD_R = 26
const PAD_T = 22
const PAD_B = 46
const MS_PER_DAY = 86_400_000

function sampleMetricValue(sample: DatasetSeriesSample, metric: MetricKey): number {
  if (metric === 'single') return sample.singleChange
  if (metric === 'cumulative') return sample.cumulative
  if (metric === 'rate') return sample.rate
  return sample.value
}

function formatTickNumber(val: number): string {
  if (!Number.isFinite(val)) return '0'
  if (Math.abs(val) >= 1000) return val.toFixed(0)
  if (Math.abs(val) >= 10) return val.toFixed(1)
  return val.toFixed(2)
}

function formatShortTime(ts: string): string {
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(ts)
  if (isoMatch) return `${isoMatch[2]}-${isoMatch[3]}`
  return ts.slice(0, 10)
}

export function InteractiveMonitoringTrendChart({
  datasetId,
  runtimeReady,
  locale,
  runtimeRequest,
  thresholdsOverride,
  environmentalTemperatures
}: {
  datasetId: string
  runtimeReady: boolean
  locale: string
  runtimeRequest: <T>(path: string, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) => Promise<T>
  thresholdsOverride?: Record<string, number>
  environmentalTemperatures?: ReadonlyArray<{ day?: number; timestamp?: string; temperatureC: number }>
}): ReactElement | null {
  const isZh = locale.startsWith('zh')
  const [payload, setPayload] = useState<DatasetSeriesPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [itemIndex, setItemIndex] = useState(0)
  const [metric, setMetric] = useState<MetricKey>('cumulative')
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [hiddenPoints, setHiddenPoints] = useState<Set<string>>(() => new Set())
  const [hoveredInstant, setHoveredInstant] = useState<number | null>(null)

  // v0.7.0 Signal Processing, Thermal Separation & Forecast Overlay Controls
  const [showRawLayer, setShowRawLayer] = useState(true)
  const [showHampelLayer, setShowHampelLayer] = useState(false)
  const [showKalmanLayer, setShowKalmanLayer] = useState(false)
  const [showThermalNetLayer, setShowThermalNetLayer] = useState(false)
  const [showForecastBand, setShowForecastBand] = useState(false)
  const [focusPointName, setFocusPointName] = useState<string | null>(null)

  useEffect(() => {
    if (!runtimeReady || !datasetId) {
      setPayload(null)
      return
    }
    let cancelled = false
    setLoading(true)
    runtimeRequest<{ series: DatasetSeriesPayload }>(`/v1/engineering/datasets/${encodeURIComponent(datasetId)}/series`, 'GET')
      .then((res) => {
        if (cancelled) return
        setPayload(res?.series ?? null)
        setItemIndex(0)
        setPage(1)
        setHiddenPoints(new Set())
        setFocusPointName(null)
      })
      .catch(() => {
        if (!cancelled) setPayload(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [datasetId, runtimeReady, runtimeRequest])

  const activeItem = payload?.items[Math.min(itemIndex, Math.max(0, (payload?.items.length ?? 1) - 1))] ?? null

  const filteredPoints = useMemo(() => {
    if (!activeItem) return []
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return activeItem.points
    return activeItem.points.filter((p) => p.point.toLowerCase().includes(trimmed))
  }, [activeItem, query])

  const totalPages = Math.max(1, Math.ceil(filteredPoints.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagePoints = useMemo(
    () => filteredPoints.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredPoints, safePage]
  )
  const visiblePoints = useMemo(
    () => pagePoints.filter((p) => !hiddenPoints.has(p.point)),
    [pagePoints, hiddenPoints]
  )

  const thresholds = useMemo(
    () => thresholdsOverride ?? payload?.thresholds ?? {},
    [thresholdsOverride, payload?.thresholds]
  )

  const anyAdvancedOverlay = showHampelLayer || showKalmanLayer || showThermalNetLayer || showForecastBand

  const focusPoint = useMemo(() => {
    if (!visiblePoints.length) return null
    if (focusPointName) {
      const matched = visiblePoints.find((p) => p.point === focusPointName)
      if (matched) return matched
    }
    return visiblePoints[0]!
  }, [focusPointName, visiblePoints])

  const advancedAnalytics = useMemo(() => {
    if (!anyAdvancedOverlay || !focusPoint || focusPoint.samples.length < 4) return null
    const sorted = [...focusPoint.samples].sort((a, b) => a.instant - b.instant)
    const t0 = sorted[0]!.instant
    const envPoints = (environmentalTemperatures ?? [])
      .map((item) => {
        const day =
          item.day !== undefined
            ? item.day
            : item.timestamp
              ? (Date.parse(item.timestamp) - t0) / MS_PER_DAY
              : undefined
        return day !== undefined && Number.isFinite(day)
          ? { day, temperatureC: item.temperatureC }
          : null
      })
      .filter((v): v is { day: number; temperatureC: number } => v !== null)

    const signalSamples = sorted.map((s) => ({
      day: (s.instant - t0) / MS_PER_DAY,
      value: sampleMetricValue(s, metric),
      timestampIso: s.timestamp,
      ...(s.temperatureC !== undefined ? { temperatureC: s.temperatureC } : {}),
      ...(s.waterLevelM !== undefined ? { waterLevelM: s.waterLevelM } : {})
    }))

    const signal = runMonitoringSignalPipeline({
      pointId: focusPoint.point,
      samples: signalSamples,
      thermal: {
        ...(envPoints.length > 0 ? { environmentalSeries: envPoints } : {}),
        includeHarmonics: showThermalNetLayer
      }
    })

    let forecast = null
    if (showForecastBand && metric !== 'rate' && metric !== 'single') {
      try {
        const baseSeries = showThermalNetLayer
          ? signal.thermalSeparation.netMechanicalDeformation
          : showKalmanLayer
            ? signal.kalmanRts.smoothed
            : showHampelLayer
              ? signal.hampel.cleaned
              : signal.raw
        forecast = runMultiModelForecast({
          pointId: focusPoint.point,
          samples: signal.days.map((d, i) => ({ day: d, value: baseSeries[i]! })),
          horizonsDays: [7, 15, 30],
          thresholds: {
            ...(thresholds.warning ? { yellow: Math.abs(thresholds.warning) } : {}),
            ...(thresholds.alarm ? { orange: Math.abs(thresholds.alarm) } : {}),
            ...(thresholds.control ? { red: Math.abs(thresholds.control) } : {})
          }
        })
      } catch {
        forecast = null
      }
    }

    return {
      point: focusPoint.point,
      t0,
      instants: sorted.map((s) => s.instant),
      signal,
      forecast
    }
  }, [
    anyAdvancedOverlay,
    environmentalTemperatures,
    focusPoint,
    metric,
    showForecastBand,
    showHampelLayer,
    showKalmanLayer,
    showThermalNetLayer,
    thresholds.alarm,
    thresholds.control,
    thresholds.warning
  ])

  const chartMath = useMemo(() => {
    if (!visiblePoints.length) return null
    let minT = Infinity
    let maxT = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    const allInstants = new Set<number>()
    for (const pt of visiblePoints) {
      for (const s of pt.samples) {
        const v = sampleMetricValue(s, metric)
        if (!Number.isFinite(v)) continue
        minT = Math.min(minT, s.instant)
        maxT = Math.max(maxT, s.instant)
        minV = Math.min(minV, v)
        maxV = Math.max(maxV, v)
        allInstants.add(s.instant)
      }
    }

    // Expand bounds when advanced overlays or forecast bands are enabled
    if (advancedAnalytics) {
      const { signal, forecast, t0 } = advancedAnalytics
      if (showHampelLayer) {
        for (const v of signal.hampel.cleaned) {
          minV = Math.min(minV, v)
          maxV = Math.max(maxV, v)
        }
      }
      if (showKalmanLayer) {
        for (let i = 0; i < signal.kalmanRts.smoothed.length; i += 1) {
          minV = Math.min(minV, signal.kalmanRts.lower95[i]!)
          maxV = Math.max(maxV, signal.kalmanRts.upper95[i]!)
        }
      }
      if (showThermalNetLayer) {
        for (const v of signal.thermalSeparation.netMechanicalDeformation) {
          minV = Math.min(minV, v)
          maxV = Math.max(maxV, v)
        }
      }
      if (showForecastBand && forecast) {
        for (const pt of forecast.selectedModel.dailyCurve) {
          const inst = t0 + pt.day * MS_PER_DAY
          maxT = Math.max(maxT, inst)
          minV = Math.min(minV, pt.lower95)
          maxV = Math.max(maxV, pt.upper95)
        }
      }
    }

    if (!Number.isFinite(minT) || !Number.isFinite(minV)) return null
    const spanV = maxV - minV
    const padV = spanV === 0 ? Math.max(Math.abs(maxV) * 0.12, 1) : spanV * 0.12
    const yMin = minV - padV
    const yMax = maxV + padV
    const plotW = VIEW_W - PAD_L - PAD_R
    const plotH = VIEW_H - PAD_T - PAD_B
    const xOf = (t: number): number => (maxT === minT ? PAD_L + plotW / 2 : PAD_L + ((t - minT) / (maxT - minT)) * plotW)
    const yOf = (v: number): number => PAD_T + plotH - ((v - yMin) / (yMax - yMin)) * plotH
    const sortedInstants = [...allInstants].sort((a, b) => a - b)

    const thresholdLines: Array<{ key: string; label: string; value: number; y: number; color: string }> = []
    if (metric !== 'rate') {
      const defs = [
        { key: 'warning', label: isZh ? '预警' : 'Warn', color: '#d97706' },
        { key: 'alarm', label: isZh ? '报警' : 'Alarm', color: '#dc2626' },
        { key: 'control', label: isZh ? '控制' : 'Ctrl', color: '#7c3aed' }
      ]
      for (const def of defs) {
        const raw = thresholds[def.key]
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw === 0) continue
        const vals = minV < 0 && raw > 0 ? [raw, -raw] : [raw]
        for (const tv of vals) {
          if (tv >= yMin && tv <= yMax) {
            thresholdLines.push({ key: `${def.key}-${tv}`, label: `${def.label} ${formatTickNumber(tv)}`, value: tv, y: yOf(tv), color: def.color })
          }
        }
      }
    }
    return { minT, maxT, yMin, yMax, plotW, plotH, xOf, yOf, sortedInstants, thresholdLines }
  }, [
    advancedAnalytics,
    isZh,
    metric,
    showForecastBand,
    showHampelLayer,
    showKalmanLayer,
    showThermalNetLayer,
    thresholds,
    visiblePoints
  ])

  const hoverSnapshot = useMemo(() => {
    if (hoveredInstant === null || !chartMath) return null
    const rows: Array<{ point: string; color: string; value: number; timestamp: string }> = []
    pagePoints.forEach((pt, idx) => {
      if (hiddenPoints.has(pt.point)) return
      const match = pt.samples.find((s) => s.instant === hoveredInstant)
      if (match) {
        rows.push({
          point: pt.point,
          color: SERIES_COLORS[idx % SERIES_COLORS.length]!,
          value: sampleMetricValue(match, metric),
          timestamp: match.timestamp
        })
      }
    })
    if (!rows.length) return null
    return {
      x: chartMath.xOf(hoveredInstant),
      timestamp: rows[0]!.timestamp,
      rows
    }
  }, [chartMath, hiddenPoints, hoveredInstant, metric, pagePoints])

  if (loading && !payload) {
    return (
      <div className="mt-4 rounded-xl border border-ds-border-muted bg-ds-card px-4 py-6 text-center text-[12px] text-ds-muted">
        {isZh ? '正在加载交互式监测时序曲线…' : 'Loading interactive monitoring time series…'}
      </div>
    )
  }
  if (!payload || !activeItem) return null

  const unitLabel = metric === 'rate' ? `${activeItem.unit}/d` : activeItem.unit

  const handleMouseMove = (event: React.MouseEvent<SVGSVGElement>): void => {
    if (!chartMath || !chartMath.sortedInstants.length) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return
    const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W
    let nearest = chartMath.sortedInstants[0]!
    let bestDist = Infinity
    for (const inst of chartMath.sortedInstants) {
      const d = Math.abs(chartMath.xOf(inst) - svgX)
      if (d < bestDist) {
        bestDist = d
        nearest = inst
      }
    }
    setHoveredInstant(nearest)
  }

  return (
    <div
      data-testid="engineering-interactive-trend-chart"
      className="mt-4 overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card shadow-2xs"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ds-ink">
            <Activity className="h-3.5 w-3.5 text-accent" />
            {isZh ? '交互式时序变形曲线' : 'Interactive Monitoring Trend'}
          </span>
          {payload.items.length > 1 ? (
            <select
              aria-label={isZh ? '监测项目' : 'Monitoring item'}
              value={itemIndex}
              onChange={(e) => { setItemIndex(Number(e.target.value)); setPage(1); setHiddenPoints(new Set()) }}
              className="h-7 rounded-md border border-ds-border-muted bg-ds-card px-2 text-[11.5px] text-ds-ink outline-none focus:border-accent"
            >
              {payload.items.map((item, idx) => (
                <option key={`${item.monitoringItem}-${item.unit}`} value={idx}>
                  {item.monitoringItem} ({item.points.length})
                </option>
              ))}
            </select>
          ) : (
            <span className="rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
              {activeItem.monitoringItem} · {activeItem.points.length} {isZh ? '测点' : 'pts'}
            </span>
          )}
        </div>

        {/* Metric switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex max-w-full flex-wrap rounded-lg border border-ds-border-muted bg-ds-card p-0.5 text-[11px]" role="group" aria-label={isZh ? '曲线指标切换' : 'Metric mode'}>
            {(
              [
                ['cumulative', isZh ? '累计变化' : 'Cumulative'],
                ['single', isZh ? '单次变化' : 'Single'],
                ['rate', isZh ? '变化速率' : 'Rate'],
                ['raw', isZh ? '原始观测值' : 'Raw']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMetric(k)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 font-medium transition ${
                  metric === k
                    ? 'bg-accent text-white shadow-2xs'
                    : 'text-ds-muted hover:text-ds-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeItem.points.length > PAGE_SIZE ? (
            <div className="flex flex-wrap items-center gap-1">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ds-faint" />
                <input
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setPage(1) }}
                  placeholder={isZh ? '筛选测点…' : 'Filter point…'}
                  className="h-7 w-28 rounded-md border border-ds-border-muted bg-ds-card pl-6 pr-2 text-[11px] text-ds-ink outline-none focus:border-accent"
                />
              </div>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label={isZh ? '上一页测点' : 'Previous points page'}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border-muted bg-ds-card text-ds-ink hover:bg-ds-hover disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[44px] shrink-0 whitespace-nowrap text-center text-[11px] tabular-nums text-ds-muted">
                {safePage}/{totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label={isZh ? '下一页测点' : 'Next points page'}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border-muted bg-ds-card text-ds-ink hover:bg-ds-hover disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* v0.7.0 Signal Processing, Thermal Separation & Forecast Overlay Strip */}
      <div
        data-testid="trend-signal-overlay-bar"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted/70 bg-ds-card px-4 py-2 text-[11px]"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-medium text-ds-muted">
            <Sparkles className="h-3 w-3 text-accent" />
            {isZh ? '叠加分析图层：' : 'Signal Overlays:'}
          </span>
          {(
            [
              ['raw', showRawLayer, () => setShowRawLayer((v) => !v), isZh ? '原始曲线' : 'Raw', '#64748b'],
              ['hampel', showHampelLayer, () => setShowHampelLayer((v) => !v), isZh ? 'Hampel 去野值' : 'Hampel', '#d97706'],
              ['kalman', showKalmanLayer, () => setShowKalmanLayer((v) => !v), isZh ? 'Kalman+RTS 平滑' : 'Kalman+RTS', '#2563eb'],
              ['thermal', showThermalNetLayer, () => setShowThermalNetLayer((v) => !v), isZh ? '扣温净变形' : 'Thermal Net', '#059669'],
              ['forecast', showForecastBand, () => setShowForecastBand((v) => !v), isZh ? '多模型预测+95%置信带' : 'Forecast + 95% CI', '#7c3aed']
            ] as const
          ).map(([key, active, onToggle, label, dotColor]) => (
            <button
              key={key}
              type="button"
              data-testid={`trend-overlay-toggle-${key}`}
              aria-pressed={active}
              onClick={onToggle}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 font-medium transition ${
                active
                  ? 'border-accent/60 bg-accent/10 text-ds-ink'
                  : 'border-ds-border-muted bg-ds-subtle text-ds-muted hover:text-ds-ink'
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: dotColor }} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {advancedAnalytics ? (
          <div className="flex flex-wrap items-center gap-2 text-[10.5px] tabular-nums text-ds-muted">
            <span>
              {isZh ? `聚焦测点: ${advancedAnalytics.point}` : `Focus: ${advancedAnalytics.point}`}
            </span>
            {showHampelLayer ? (
              <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                {isZh ? `剔除野值 ${advancedAnalytics.signal.hampel.outlierCount} 点` : `Outliers: ${advancedAnalytics.signal.hampel.outlierCount}`}
              </span>
            ) : null}
            {showForecastBand && advancedAnalytics.forecast ? (
              <span className="rounded bg-violet-500/10 px-1.5 py-0.5 font-medium text-violet-700 dark:text-violet-300">
                {isZh
                  ? `最优模型: ${advancedAnalytics.forecast.selectedModel.modelLabelZh} (R²=${advancedAnalytics.forecast.selectedModel.rSquared.toFixed(3)})`
                  : `Best: ${advancedAnalytics.forecast.selectedModel.modelLabelEn} (R²=${advancedAnalytics.forecast.selectedModel.rSquared.toFixed(3)})`}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Point Legend Chips (Top-N ranked by max absolute change) */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-ds-border-muted/70 px-4 py-2 text-[11.5px]">
        <span className="mr-1 text-[11px] text-ds-faint">
          {isZh ? `按风险排序 Top ${pagePoints.length}/${filteredPoints.length}：` : `Top ${pagePoints.length}/${filteredPoints.length} by magnitude:`}
        </span>
        {pagePoints.map((pt, idx) => {
          const color = SERIES_COLORS[idx % SERIES_COLORS.length]!
          const hidden = hiddenPoints.has(pt.point)
          const isFocus = anyAdvancedOverlay && focusPoint?.point === pt.point
          return (
            <button
              key={pt.point}
              type="button"
              onClick={() => {
                if (anyAdvancedOverlay && !hidden && focusPoint?.point !== pt.point) {
                  setFocusPointName(pt.point)
                  return
                }
                setHiddenPoints((prev) => {
                  const next = new Set(prev)
                  if (next.has(pt.point)) next.delete(pt.point)
                  else next.add(pt.point)
                  return next
                })
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition ${
                hidden
                  ? 'border-ds-border-muted bg-transparent text-ds-faint line-through opacity-60'
                  : isFocus
                    ? 'border-accent bg-accent/10 text-ds-ink'
                    : 'border-ds-border-muted bg-ds-subtle text-ds-ink hover:border-accent/40'
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
              <span>{pt.point}</span>
            </button>
          )
        })}
      </div>

      {/* Chart Canvas */}
      <div className="relative px-3 py-2">
        {chartMath ? (
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            className="h-[280px] w-full select-none"
            role="img"
            aria-label={isZh ? '交互式变形监测时序曲线图' : 'Interactive monitoring trend chart'}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoveredInstant(null)}
          >
            {/* Horizontal grid & Y labels */}
            {[0, 1, 2, 3, 4].map((step) => {
              const ratio = step / 4
              const val = chartMath.yMin + (chartMath.yMax - chartMath.yMin) * ratio
              const py = chartMath.yOf(val)
              return (
                <g key={step}>
                  <line
                    x1={PAD_L}
                    y1={py}
                    x2={VIEW_W - PAD_R}
                    y2={py}
                    className="stroke-slate-200 dark:stroke-slate-800"
                    strokeWidth={1}
                  />
                  <text
                    x={PAD_L - 8}
                    y={py + 3.5}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px] tabular-nums dark:fill-slate-400"
                  >
                    {formatTickNumber(val)}
                  </text>
                </g>
              )
            })}

            {/* Unit label */}
            <text x={PAD_L} y={13} className="fill-slate-500 text-[10px] font-medium dark:fill-slate-400">
              {unitLabel}
            </text>

            {/* Threshold dashed lines */}
            {chartMath.thresholdLines.map((tl) => (
              <g key={tl.key} data-role="interactive-threshold">
                <line
                  x1={PAD_L}
                  y1={tl.y}
                  x2={VIEW_W - PAD_R}
                  y2={tl.y}
                  stroke={tl.color}
                  strokeWidth={1.3}
                  strokeDasharray="6 4"
                />
                <text
                  x={VIEW_W - PAD_R - 4}
                  y={tl.y - 4}
                  textAnchor="end"
                  fill={tl.color}
                  className="text-[10px] font-semibold"
                >
                  {tl.label}
                </text>
              </g>
            ))}

            {/* Axes */}
            <line x1={PAD_L} y1={PAD_T} x2={PAD_L} y2={VIEW_H - PAD_B} className="stroke-slate-300 dark:stroke-slate-700" />
            <line x1={PAD_L} y1={VIEW_H - PAD_B} x2={VIEW_W - PAD_R} y2={VIEW_H - PAD_B} className="stroke-slate-300 dark:stroke-slate-700" />

            {/* X ticks */}
            {(() => {
              const tickCount = chartMath.minT === chartMath.maxT ? 1 : 5
              return Array.from({ length: tickCount }, (_, idx) => {
                const t = tickCount === 1
                  ? chartMath.minT
                  : chartMath.minT + ((chartMath.maxT - chartMath.minT) * idx) / (tickCount - 1)
                const px = chartMath.xOf(t)
                const iso = new Date(t).toISOString()
                return (
                  <g key={idx}>
                    <line x1={px} y1={VIEW_H - PAD_B} x2={px} y2={VIEW_H - PAD_B + 5} className="stroke-slate-400 dark:stroke-slate-600" />
                    <text x={px} y={VIEW_H - PAD_B + 18} textAnchor="middle" className="fill-slate-500 text-[10px] tabular-nums dark:fill-slate-400">
                      {formatShortTime(iso)}
                    </text>
                  </g>
                )
              })
            })()}

            {/* Raw Series curves & markers */}
            {showRawLayer
              ? pagePoints.map((pt, idx) => {
                  if (hiddenPoints.has(pt.point)) return null
                  const color = SERIES_COLORS[idx % SERIES_COLORS.length]!
                  const dimmed = anyAdvancedOverlay && focusPoint?.point !== pt.point
                  const coords = pt.samples.map((s) => ({
                    x: chartMath.xOf(s.instant),
                    y: chartMath.yOf(sampleMetricValue(s, metric)),
                    sample: s
                  }))
                  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
                  return (
                    <g key={pt.point} opacity={dimmed ? 0.3 : anyAdvancedOverlay ? 0.55 : 1}>
                      {coords.length > 1 ? (
                        <polyline
                          fill="none"
                          stroke={color}
                          strokeWidth={anyAdvancedOverlay ? 1.5 : 2}
                          strokeDasharray={anyAdvancedOverlay ? '3 2' : undefined}
                          strokeLinejoin="round"
                          points={polylinePoints}
                        />
                      ) : null}
                      {coords.map((c) => (
                        <circle
                          key={c.sample.id}
                          cx={c.x}
                          cy={c.y}
                          r={hoveredInstant === c.sample.instant ? 4.5 : 2.8}
                          fill={color}
                          className="stroke-white dark:stroke-slate-950"
                          strokeWidth={1.1}
                        />
                      ))}
                    </g>
                  )
                })
              : null}

            {/* Advanced Signal Overlays on Focus Point */}
            {advancedAnalytics ? (
              <g data-role="signal-overlays">
                {/* Kalman ±95% confidence band */}
                {showKalmanLayer ? (
                  <>
                    <polygon
                      fill="#2563eb"
                      fillOpacity={0.13}
                      points={[
                        ...advancedAnalytics.instants.map(
                          (inst, i) =>
                            `${chartMath.xOf(inst).toFixed(1)},${chartMath.yOf(advancedAnalytics.signal.kalmanRts.upper95[i]!).toFixed(1)}`
                        ),
                        ...[...advancedAnalytics.instants]
                          .reverse()
                          .map((inst, ri) => {
                            const origIdx = advancedAnalytics.instants.length - 1 - ri
                            return `${chartMath.xOf(inst).toFixed(1)},${chartMath.yOf(advancedAnalytics.signal.kalmanRts.lower95[origIdx]!).toFixed(1)}`
                          })
                      ].join(' ')}
                    />
                    <polyline
                      data-role="kalman-curve"
                      fill="none"
                      stroke="#2563eb"
                      strokeWidth={2.3}
                      points={advancedAnalytics.instants
                        .map(
                          (inst, i) =>
                            `${chartMath.xOf(inst).toFixed(1)},${chartMath.yOf(advancedAnalytics.signal.kalmanRts.smoothed[i]!).toFixed(1)}`
                        )
                        .join(' ')}
                    />
                  </>
                ) : null}

                {/* Hampel cleaned curve + rejected outlier markers */}
                {showHampelLayer ? (
                  <>
                    <polyline
                      data-role="hampel-curve"
                      fill="none"
                      stroke="#d97706"
                      strokeWidth={2}
                      points={advancedAnalytics.instants
                        .map(
                          (inst, i) =>
                            `${chartMath.xOf(inst).toFixed(1)},${chartMath.yOf(advancedAnalytics.signal.hampel.cleaned[i]!).toFixed(1)}`
                        )
                        .join(' ')}
                    />
                    {advancedAnalytics.signal.hampel.outliers.map((o) => {
                      const cx = chartMath.xOf(advancedAnalytics.instants[o.index]!)
                      const cy = chartMath.yOf(o.originalValue)
                      return (
                        <g key={o.index} data-role="hampel-outlier-marker">
                          <circle cx={cx} cy={cy} r={5} fill="none" stroke="#e11d48" strokeWidth={1.8} />
                          <line x1={cx - 3.5} y1={cy - 3.5} x2={cx + 3.5} y2={cy + 3.5} stroke="#e11d48" strokeWidth={1.6} />
                          <line x1={cx - 3.5} y1={cy + 3.5} x2={cx + 3.5} y2={cy - 3.5} stroke="#e11d48" strokeWidth={1.6} />
                        </g>
                      )
                    })}
                  </>
                ) : null}

                {/* Thermal-removed net structural deformation curve */}
                {showThermalNetLayer ? (
                  <polyline
                    data-role="thermal-net-curve"
                    fill="none"
                    stroke="#059669"
                    strokeWidth={2.4}
                    points={advancedAnalytics.instants
                      .map(
                        (inst, i) =>
                          `${chartMath.xOf(inst).toFixed(1)},${chartMath.yOf(advancedAnalytics.signal.thermalSeparation.netMechanicalDeformation[i]!).toFixed(1)}`
                      )
                      .join(' ')}
                  />
                ) : null}

                {/* Multi-model forecast curve + 95% confidence band */}
                {showForecastBand && advancedAnalytics.forecast ? (
                  <g data-role="forecast-band">
                    <polygon
                      fill="#7c3aed"
                      fillOpacity={0.16}
                      points={[
                        ...advancedAnalytics.forecast.selectedModel.dailyCurve.map(
                          (pt) =>
                            `${chartMath.xOf(advancedAnalytics.t0 + pt.day * MS_PER_DAY).toFixed(1)},${chartMath.yOf(pt.upper95).toFixed(1)}`
                        ),
                        ...[...advancedAnalytics.forecast.selectedModel.dailyCurve]
                          .reverse()
                          .map(
                            (pt) =>
                              `${chartMath.xOf(advancedAnalytics.t0 + pt.day * MS_PER_DAY).toFixed(1)},${chartMath.yOf(pt.lower95).toFixed(1)}`
                          )
                      ].join(' ')}
                    />
                    <polyline
                      fill="none"
                      stroke="#7c3aed"
                      strokeWidth={2.2}
                      strokeDasharray="6 3"
                      points={advancedAnalytics.forecast.selectedModel.dailyCurve
                        .map(
                          (pt) =>
                            `${chartMath.xOf(advancedAnalytics.t0 + pt.day * MS_PER_DAY).toFixed(1)},${chartMath.yOf(pt.predicted).toFixed(1)}`
                        )
                        .join(' ')}
                    />
                  </g>
                ) : null}
              </g>
            ) : null}

            {/* Hover crosshair */}
            {hoverSnapshot ? (
              <line
                x1={hoverSnapshot.x}
                y1={PAD_T}
                x2={hoverSnapshot.x}
                y2={VIEW_H - PAD_B}
                className="stroke-accent/70"
                strokeWidth={1.2}
                strokeDasharray="3 3"
              />
            ) : null}
          </svg>
        ) : (
          <div className="py-10 text-center text-[12px] text-ds-muted">
            {isZh ? '请至少选择一个测点以显示趋势曲线' : 'Select at least one point to display trend curves'}
          </div>
        )}

        {/* Hover Tooltip Card */}
        {hoverSnapshot ? (
          <div className="pointer-events-none absolute right-6 top-4 z-10 max-w-[240px] rounded-lg border border-ds-border bg-ds-card px-3 py-2 text-[11px] shadow-md">
            <p className="mb-1 font-semibold tabular-nums text-ds-ink">{hoverSnapshot.timestamp}</p>
            <div className="space-y-0.5">
              {hoverSnapshot.rows.slice(0, 8).map((row) => (
                <div key={row.point} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 truncate text-ds-muted">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                    <span className="truncate">{row.point}</span>
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-ds-ink">
                    {formatTickNumber(row.value)} {unitLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
