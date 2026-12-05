import type { MonitoringObservationV1 } from '../contracts/engineering.js'

type Observation = Pick<MonitoringObservationV1, 'id' | 'monitoringItem' | 'point' | 'timestamp' | 'value' | 'unit'> & {
  cumulative?: number
  rate?: number
}
type Sample = Observation & { instant: number; assumedUtc: boolean; plotValue: number }
const COLORS = ['#2563eb', '#dc2626', '#16a34a', '#ca8a04', '#9333ea', '#0891b2', '#e11d48', '#65a30d', '#c026d3', '#ea580c', '#0284c7', '#b91c1c', '#15803d', '#a16207', '#7e22ce', '#0e7490']
export const TREND_CHART_LIMITS = { observations: 20000, panels: 24, seriesPerPanel: 10, labelCodePoints: 512 } as const
const WIDTH = 960, PANEL_HEIGHT = 420, LEFT = 106, RIGHT = 924, TOP = 100, BOTTOM = 320

export type MonitoringTrendChartMetric = 'raw' | 'single' | 'cumulative' | 'rate'

export interface MonitoringTrendChartOptions {
  /** When true, selects top-N / paginated series instead of failing above 10 points per panel. */
  paginate?: boolean
  page?: number
  pageSize?: number
  selectedPoints?: readonly string[]
  metric?: MonitoringTrendChartMetric
  thresholds?: Record<string, number>
  theme?: 'light' | 'dark'
}

export interface MonitoringTrendChartResult {
  svg: string
  dataRange?: { min: number; max: number }
  pagination?: {
    page: number
    pageSize: number
    totalPages: number
    totalSeries: number
    displayedSeries: number
  }
}

/** Reject unsupported/ambiguous date grammars; ISO local/date-only values explicitly use UTC. */
export function monitoringTrendInstant(text: string): { instant: number; assumedUtc: boolean } {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(text)
  if (!match) throw new Error('trend chart requires ISO calendar dates or timestamps')
  const [, year, month, day, hour, minute, second, fraction, zone] = match
  const calendar = new Date(0)
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day)); calendar.setUTCHours(0, 0, 0, 0)
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1 || calendar.getUTCDate() !== Number(day)
    || Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59 || Number(second ?? 0) > 59
    || (zone && zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))) throw new Error('trend chart timestamp is invalid')
  const value = Date.parse(`${year}-${month}-${day}T${hour ?? '00'}:${minute ?? '00'}:${second ?? '00'}${fraction ? `.${fraction}` : ''}${zone ?? 'Z'}`)
  if (!Number.isFinite(value)) throw new Error('trend chart timestamp is invalid')
  return { instant: value, assumedUtc: !zone }
}

function xml(value: string): string {
  // XML 1.0 cannot represent these controls, unpaired surrogates or noncharacters.
  const safe = Array.from(value).map(character => {
    const code = character.codePointAt(0)!
    return (code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xd7ff
      || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff) ? character : '\uFFFD'
  }).join('')
  return safe.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}
function short(value: string, maximum: number): string {
  const chars = Array.from(value.replace(/\s+/g, ' '))
  return chars.length > maximum ? chars.slice(0, maximum - 1).join('') + '…' : chars.join('')
}
const number = (value: number): string => value === 0 ? '0' : Number(value.toPrecision(7)).toString()
const position = (value: number): string => {
  if (!Number.isFinite(value)) throw new Error('trend chart coordinate is not finite')
  return value.toFixed(3)
}

/** A point belongs to exactly one item/unit panel; no line ever crosses point IDs. */
export function renderMonitoringTrendChart(
  observations: readonly Observation[],
  project: { name: string; unit: string },
  options?: MonitoringTrendChartOptions
): MonitoringTrendChartResult {
  if (!observations.length || observations.length > TREND_CHART_LIMITS.observations) throw new Error('trend chart requires 1–20000 observations; split the dataset without dropping records')
  const label = (value: string): string => {
    if (typeof value !== 'string' || Array.from(value).length > TREND_CHART_LIMITS.labelCodePoints) throw new Error('trend chart label exceeds supported length')
    return value
  }
  label(project.name); label(project.unit)
  const metric: MonitoringTrendChartMetric = options?.metric ?? 'raw'
  const paginate = Boolean(options?.paginate || options?.selectedPoints?.length)
  const pageSize = Math.max(1, Math.min(24, options?.pageSize ?? TREND_CHART_LIMITS.seriesPerPanel))
  const requestedPage = Math.max(1, options?.page ?? 1)
  const selectedSet = options?.selectedPoints?.length ? new Set(options.selectedPoints) : null
  const dark = options?.theme === 'dark'
  const palette = dark
    ? { bg: '#0f172a', ink: '#e2e8f0', muted: '#94a3b8', grid: '#1e293b', axis: '#64748b', markerStroke: '#0f172a' }
    : { bg: '#ffffff', ink: '#172033', muted: '#526176', grid: '#e5e7eb', axis: '#8a97a8', markerStroke: '#ffffff' }

  const panels = new Map<string, { item: string; unit: string; series: Map<string, Sample[]> }>()
  let min = Infinity, max = -Infinity, first = Infinity, last = -Infinity, assumedUtc = false
  const ids = new Set<string>()
  for (const observation of observations) {
    if (!Number.isFinite(observation.value) || !observation.id || ids.has(observation.id)) throw new Error('trend chart requires finite values and unique observation IDs')
    ids.add(observation.id)
    const item = label(observation.monitoringItem), point = label(observation.point)
    if (!item.trim() || !point.trim()) throw new Error('trend chart requires item and point identities')
    const unit = label(observation.unit?.trim() ? observation.unit : project.unit)
    const sample: Sample = { ...observation, ...monitoringTrendInstant(observation.timestamp), plotValue: observation.value }
    assumedUtc ||= sample.assumedUtc
    first = Math.min(first, sample.instant); last = Math.max(last, sample.instant)
    const key = JSON.stringify([item, unit])
    const panel = panels.get(key) ?? { item, unit, series: new Map<string, Sample[]>() }
    const series = panel.series.get(point) ?? []
    series.push(sample); panel.series.set(point, series); panels.set(key, panel)
    if (!paginate && (panels.size > TREND_CHART_LIMITS.panels || panel.series.size > TREND_CHART_LIMITS.seriesPerPanel)) {
      throw new Error('trend chart has too many panels or series; split the dataset without dropping records')
    }
  }

  // Sort each point's series chronologically and derive plotValue for the requested metric.
  for (const panel of panels.values()) {
    for (const series of panel.series.values()) {
      series.sort((a, b) => a.instant - b.instant || a.id.localeCompare(b.id))
      const baseValue = series[0]?.value ?? 0
      for (let i = 0; i < series.length; i++) {
        const s = series[i]!
        const prev = i > 0 ? series[i - 1]! : undefined
        if (metric === 'raw') {
          s.plotValue = s.value
        } else if (metric === 'cumulative') {
          s.plotValue = typeof s.cumulative === 'number' && Number.isFinite(s.cumulative) ? s.cumulative : (s.value - baseValue)
        } else if (metric === 'single') {
          s.plotValue = prev ? s.value - prev.value : 0
        } else {
          if (typeof s.rate === 'number' && Number.isFinite(s.rate)) {
            s.plotValue = s.rate
          } else if (prev && s.instant > prev.instant) {
            const days = (s.instant - prev.instant) / 86_400_000
            s.plotValue = days > 0 ? (s.value - prev.value) / days : 0
          } else {
            s.plotValue = 0
          }
        }
        min = Math.min(min, s.plotValue)
        max = Math.max(max, s.plotValue)
      }
    }
  }

  // Paginate/rank series per panel when paginate mode is active so large monitoring projects never fail.
  const panelList = [...panels.values()].slice(0, TREND_CHART_LIMITS.panels)
  let totalSeriesAcrossPanels = 0
  let displayedSeriesAcrossPanels = 0
  let maxTotalPages = 1
  const resolvedPanels = panelList.map((panel) => {
    const entries = [...panel.series.entries()]
    totalSeriesAcrossPanels += entries.length
    if (!paginate) {
      displayedSeriesAcrossPanels += entries.length
      return { item: panel.item, unit: panel.unit, totalSeries: entries.length, series: entries }
    }
    const filtered = selectedSet
      ? entries.filter(([point]) => selectedSet.has(point))
      : entries
    const sourceEntries = filtered.length > 0 ? filtered : entries
    // Rank by peak absolute plotValue descending so highest-risk points surface on Page 1.
    const ranked = [...sourceEntries].sort((a, b) => {
      const peakA = Math.max(...a[1].map((s) => Math.abs(s.plotValue)))
      const peakB = Math.max(...b[1].map((s) => Math.abs(s.plotValue)))
      return peakB - peakA || a[0].localeCompare(b[0])
    })
    const totalPages = Math.max(1, Math.ceil(ranked.length / pageSize))
    maxTotalPages = Math.max(maxTotalPages, totalPages)
    const clampedPage = Math.min(requestedPage, totalPages)
    const sliced = ranked.slice((clampedPage - 1) * pageSize, clampedPage * pageSize)
    displayedSeriesAcrossPanels += sliced.length
    return { item: panel.item, unit: panel.unit, totalSeries: ranked.length, series: sliced }
  })

  const thresholdEntries: Array<{ key: string; label: string; value: number; color: string }> = []
  if (options?.thresholds) {
    const tDefs: Array<{ key: string; label: string; color: string }> = [
      { key: 'warning', label: '预警', color: '#d97706' },
      { key: 'alarm', label: '报警', color: '#dc2626' },
      { key: 'control', label: '控制', color: '#7c3aed' }
    ]
    for (const def of tDefs) {
      const val = options.thresholds[def.key]
      if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
        thresholdEntries.push({ ...def, value: val })
      }
    }
  }

  const metricLabel =
    metric === 'cumulative' ? '累计变化量 / Cumulative'
      : metric === 'single' ? '单次变化量 / Single step'
        : metric === 'rate' ? '变化速率 / Rate (per day)'
          : '观测值 / Value'

  const height = 100 + resolvedPanels.length * PANEL_HEIGHT + 40
  const body: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="chart-title chart-description">`,
    '<title id="chart-title">监测趋势 / Monitoring trends</title>',
    '<desc id="chart-description">原始观测值按监测项、单位与测点分组，横轴为实际时间；不同测点不连线。Observation values grouped by item, unit and point; time is proportional. No lines cross point identities.</desc>',
    `<rect width="100%" height="100%" fill="${palette.bg}"/>`,
    `<g font-family="PingFang SC, Microsoft YaHei, sans-serif" fill="${palette.ink}" font-variant-numeric="tabular-nums">`,
    '<text x="32" y="29" font-size="20" font-weight="600">监测趋势 / Monitoring trends</text>',
    `<text x="32" y="53" font-size="13"><title>${xml(project.name)}</title>${xml(short(project.name, 70))}</text>`,
    `<text x="32" y="77" font-size="11" fill="${palette.muted}">${observations.length} 观测 / observations · ${resolvedPanels.length} 分组 / panels${paginate && totalSeriesAcrossPanels > displayedSeriesAcrossPanels ? ` · 显示 ${displayedSeriesAcrossPanels}/${totalSeriesAcrossPanels} 测点 (第 ${Math.min(requestedPage, maxTotalPages)}/${maxTotalPages} 页)` : ''} · UTC${assumedUtc ? ' · 未标时区按 UTC / Unzoned times interpreted as UTC' : ''}</text>`
  ]
  let panelIndex = 0
  for (const panel of resolvedPanels) {
    const samples = panel.series.flatMap(([, list]) => list)
    let panelMin = Infinity, panelMax = -Infinity
    for (const sample of samples) { panelMin = Math.min(panelMin, sample.plotValue); panelMax = Math.max(panelMax, sample.plotValue) }
    // Normalize before subtraction so opposite-sign finite extremes cannot overflow.
    const magnitude = Math.max(Math.abs(panelMin), Math.abs(panelMax)) || 1
    let lower = panelMin / magnitude, upper = panelMax / magnitude
    const padding = upper === lower ? 0.1 : (upper - lower) * 0.08
    const rawLower = lower - padding, rawUpper = upper + padding
    lower = Number.isFinite(rawLower * magnitude) ? rawLower : Math.max(-1, rawLower)
    upper = Number.isFinite(rawUpper * magnitude) ? rawUpper : Math.min(1, rawUpper)
    const x = (time: number): number => first === last ? (LEFT + RIGHT) / 2 : LEFT + (time - first) / (last - first) * (RIGHT - LEFT)
    const y = (value: number): number => BOTTOM - (value / magnitude - lower) / (upper - lower) * (BOTTOM - TOP)
    const unitSuffix = metric === 'rate' ? `${panel.unit || '未声明 / unspecified'}/d` : (panel.unit || '未声明 / unspecified')
    body.push(`<g transform="translate(0,${100 + panelIndex * PANEL_HEIGHT})" data-panel-index="${panelIndex}">`,
      `<text x="32" y="22" font-size="15" font-weight="600"><title>${xml(panel.item)}</title>${xml(short(panel.item, 60))}</text>`,
      `<text x="${LEFT}" y="89" font-size="11" fill="${palette.muted}"><title>${xml(panel.unit)}</title>${metricLabel} (${xml(short(unitSuffix, 35))})</text>`)
    for (let index = 0; index <= 4; index++) {
      const py = BOTTOM - index / 4 * (BOTTOM - TOP), value = (lower + (upper - lower) * index / 4) * magnitude
      body.push(`<line x1="${LEFT}" y1="${py}" x2="${RIGHT}" y2="${py}" stroke="${palette.grid}"/>`,
        `<text x="${LEFT - 12}" y="${py + 4}" text-anchor="end" font-size="11">${xml(number(value))}</text>`)
    }
    // Render threshold reference lines when they fall inside the panel Y range.
    const panelLowerVal = lower * magnitude
    const panelUpperVal = upper * magnitude
    for (const threshold of thresholdEntries) {
      const candidates = panelMin < 0 && threshold.value > 0
        ? [threshold.value, -threshold.value]
        : [threshold.value]
      for (const tv of candidates) {
        if (tv >= panelLowerVal && tv <= panelUpperVal) {
          const ty = y(tv)
          body.push(
            `<line data-role="threshold-line" data-threshold="${xml(threshold.key)}" x1="${LEFT}" y1="${position(ty)}" x2="${RIGHT}" y2="${position(ty)}" stroke="${threshold.color}" stroke-width="1.25" stroke-dasharray="6 4"/>`,
            `<text x="${RIGHT - 4}" y="${position(ty - 4)}" text-anchor="end" font-size="10" font-weight="600" fill="${threshold.color}">${xml(threshold.label)} ${xml(number(tv))}</text>`
          )
        }
      }
    }
    const tickCount = first === last ? 1 : 5
    for (let index = 0; index < tickCount; index++) {
      const time = first === last ? first : first + (last - first) * index / (tickCount - 1), px = x(time)
      const iso = new Date(time).toISOString()
      const clock = last - first < 10000 ? iso.slice(11, 23) : iso.slice(11, 19)
      body.push(`<line x1="${position(px)}" y1="${BOTTOM}" x2="${position(px)}" y2="${BOTTOM + 5}" stroke="${palette.axis}"/>`,
        `<text x="${position(px)}" y="${BOTTOM + 22}" text-anchor="middle" font-size="10">${iso.slice(0, 10)}</text>`,
        `<text x="${position(px)}" y="${BOTTOM + 37}" text-anchor="middle" font-size="10" fill="${palette.muted}">${clock}</text>`)
    }
    body.push(`<line x1="${LEFT}" y1="${TOP}" x2="${LEFT}" y2="${BOTTOM}" stroke="${palette.axis}"/>`,
      `<line x1="${LEFT}" y1="${BOTTOM}" x2="${RIGHT}" y2="${BOTTOM}" stroke="${palette.axis}"/>`,
      `<text x="${(LEFT + RIGHT) / 2}" y="${BOTTOM + 62}" text-anchor="middle" font-size="11">日期与时间 / Date and time (UTC)</text>`)
    let seriesIndex = 0
    for (const [point, series] of panel.series) {
      const color = COLORS[seriesIndex % COLORS.length]!, lx = 32 + seriesIndex % 5 * 184, ly = 47 + Math.floor(seriesIndex / 5) * 20
      body.push(`<g data-series-index="${seriesIndex}"><title>${xml(panel.item)} / ${xml(point)} (${xml(panel.unit)})</title>`,
        `<line x1="${lx}" y1="${ly - 4}" x2="${lx + 18}" y2="${ly - 4}" stroke="${color}" stroke-width="2"/>`,
        `<circle cx="${lx + 9}" cy="${ly - 4}" r="3" fill="${color}"/>`,
        `<text x="${lx + 24}" y="${ly}" font-size="11"><title>${xml(point)}</title>${xml(short(point, 12))}</text>`)
      // Duplicate instants remain visible markers, but are not connected through an arbitrary tie order.
      let segment: Sample[] = []
      const flush = (): void => {
        if (segment.length > 1) body.push(`<polyline data-role="trend-line" fill="none" stroke="${color}" stroke-width="2" points="${segment.map(s => `${position(x(s.instant))},${position(y(s.plotValue))}`).join(' ')}"/>`)
        segment = []
      }
      for (let index = 0; index < series.length; index++) {
        const sample = series[index]!, duplicate = series[index - 1]?.instant === sample.instant || series[index + 1]?.instant === sample.instant
        if (duplicate) flush()
        else segment.push(sample)
        body.push(`<circle data-role="observation" cx="${position(x(sample.instant))}" cy="${position(y(sample.plotValue))}" r="3.5" fill="${color}" stroke="${palette.markerStroke}" stroke-width="1"><title>${xml(point)} · ${xml(sample.timestamp)} · ${xml(String(sample.plotValue))} ${xml(unitSuffix)}</title></circle>`)
      }
      flush(); body.push('</g>'); seriesIndex++
    }
    body.push(`<text x="32" y="408" font-size="10" fill="${palette.muted}">${samples.length} 条观测 / observations · 同时刻重复记录仅标点 / Duplicate times: markers only</text>`, '</g>')
    panelIndex++
  }
  const footerNote = metric === 'raw'
    ? '原始观测值；不代表累计变化或速率 / Observation values, not cumulative changes or rates.'
    : `按所选指标（${metricLabel}）绘制 / Plotted by selected metric (${metric}).`
  body.push(`<text x="32" y="${height - 15}" font-size="10" fill="${palette.muted}">${xml(footerNote)}</text>`, '</g></svg>')
  // The legacy scalar range has no unit field; omit it rather than aggregate incompatible units.
  return {
    svg: body.join('\n'),
    ...(new Set(resolvedPanels.map(panel => panel.unit)).size === 1 ? { dataRange: { min, max } } : {}),
    ...(paginate ? {
      pagination: {
        page: Math.min(requestedPage, maxTotalPages),
        pageSize,
        totalPages: maxTotalPages,
        totalSeries: totalSeriesAcrossPanels,
        displayedSeries: displayedSeriesAcrossPanels
      }
    } : {})
  }
}
