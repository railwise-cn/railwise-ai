/**
 * 9-Type Monitoring Special Report Direct Generator & Write Workspace Handoff
 * （9 类工程监测专报一键直出、SVG 曲线内嵌与写作工作区推送引擎）
 *
 * Pure ES2022 deterministic module (zero Node-only dependencies so both Kun routes
 * and Electron renderer preview/export share identical output):
 * 1. daily              — 监测日报
 * 2. weekly             — 监测周报
 * 3. monthly            — 监测月报
 * 4. quarterly          — 监测季报
 * 5. annual             — 监测年报
 * 6. crossing_express   — 穿越工况高频联合快报
 * 7. initial_acceptance — 测点埋设与初始值验收报告
 * 8. alarm_clearance    — 监测预警·报警·消警确认单
 * 9. datum_stability    — 基准网复测稳定性诊断报告
 */

import type { MonitoringSignalPipelineResult } from './monitoring-signal-engine.js'
import type { MultiModelForecastResult } from './monitoring-forecast-engine.js'
import type {
  Gb50911StabilityResult,
  PelzerGlobalCongruenceResult,
  RobustSTransformResult
} from './monitoring-datum-stability.js'
import type {
  PeckTroughFitResult,
  TunnelClearanceAnalysisResult,
  TrackTqiEvaluationResult
} from './monitoring-profile-tqi.js'
import type { InclinometerDeepAuditResult } from './hsr-settlement-and-tunnel-saa.js'
import type { CrossingExpressReportResult } from './survey-crossing-express.js'

export type MonitoringSpecialReportType =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'annual'
  | 'crossing_express'
  | 'initial_acceptance'
  | 'alarm_clearance'
  | 'datum_stability'

export interface MonitoringSpecialReportTypeMeta {
  type: MonitoringSpecialReportType
  titleZh: string
  titleEn: string
  codePrefix: string
  recommendedStandards: string[]
}

export const MONITORING_SPECIAL_REPORT_CATALOG: readonly MonitoringSpecialReportTypeMeta[] = [
  {
    type: 'daily',
    titleZh: '工程监测日报',
    titleEn: 'Daily Monitoring Report',
    codePrefix: 'RB',
    recommendedStandards: ['GB 50911-2013', 'GB 50497-2019']
  },
  {
    type: 'weekly',
    titleZh: '工程监测周报',
    titleEn: 'Weekly Monitoring Report',
    codePrefix: 'ZB',
    recommendedStandards: ['GB 50911-2013', 'GB/T 50308-2017']
  },
  {
    type: 'monthly',
    titleZh: '工程监测月报',
    titleEn: 'Monthly Monitoring Report',
    codePrefix: 'YB',
    recommendedStandards: ['GB 50911-2013', 'GB/T 50308-2017']
  },
  {
    type: 'quarterly',
    titleZh: '工程监测季报',
    titleEn: 'Quarterly Monitoring Report',
    codePrefix: 'JB',
    recommendedStandards: ['GB 50911-2013', 'CJJ/T 289-2018']
  },
  {
    type: 'annual',
    titleZh: '工程监测年报',
    titleEn: 'Annual Monitoring Summary Report',
    codePrefix: 'NB',
    recommendedStandards: ['GB 50911-2013', 'TB 10601', 'GB/T 50308-2017']
  },
  {
    type: 'crossing_express',
    titleZh: '穿越工况高频监测联合快报',
    titleEn: 'Crossing High-Frequency Joint Express Report',
    codePrefix: 'CYKB',
    recommendedStandards: ['GB 50911-2013', '轨道交通保护区穿越专项方案']
  },
  {
    type: 'initial_acceptance',
    titleZh: '测点埋设验收与初始值成果报告',
    titleEn: 'Sensor Installation & Initial Value Acceptance Report',
    codePrefix: 'CSZ',
    recommendedStandards: ['GB 50911-2013', 'GB/T 50308-2017']
  },
  {
    type: 'alarm_clearance',
    titleZh: '监测预警·报警·消警闭环处置单',
    titleEn: 'Monitoring Alarm & Clearance Lifecycle Report',
    codePrefix: 'YJXJ',
    recommendedStandards: ['GB 50911-2013', '项目三级双控预警预案']
  },
  {
    type: 'datum_stability',
    titleZh: '基准网复测稳定性诊断报告',
    titleEn: 'Datum Network Stability Diagnostic Report',
    codePrefix: 'JZW',
    recommendedStandards: ['GB 50911-2013', 'GB/T 50308-2017', 'Pelzer 一致性检验']
  }
]

export interface SpecialReportPointRow {
  pointId: string
  monitoringItem: string
  currentMm: number
  periodDeltaMm: number
  cumulativeMm: number
  rateMmPerDay: number
  severity: 'normal' | 'yellow' | 'orange' | 'red'
  unit?: string
}

export interface SpecialReportInitialValueRow {
  pointId: string
  monitoringItem: string
  reading1Mm: number
  reading2Mm: number
  reading3Mm?: number
  maxDiscrepancyMm: number
  limitMm: number
  initialValueMm: number
  passed: boolean
}

export interface SpecialReportAlarmItem {
  alarmId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  state: string
  currentSeverity: string
  peakSeverity: string
  latestCumulativeMm: number
  latestRateMmPerDay: number
  triggeredAtIso: string
  clearedAtIso?: string
  clearanceEligible?: boolean
  triggerReasons?: string[]
}

export interface MonitoringSpecialReportInput {
  reportType: MonitoringSpecialReportType
  projectName: string
  lineSection?: string
  reportPeriodStart?: string
  reportPeriodEnd?: string
  reportNumber?: string
  constructionNote?: string
  monitoringUnit?: string
  pointRows?: readonly SpecialReportPointRow[]
  initialValueRows?: readonly SpecialReportInitialValueRow[]
  alarmItems?: readonly SpecialReportAlarmItem[]
  signalResult?: MonitoringSignalPipelineResult
  forecastResult?: MultiModelForecastResult
  gb50911Result?: Gb50911StabilityResult
  pelzerResult?: PelzerGlobalCongruenceResult
  sTransformResult?: RobustSTransformResult
  peckResult?: PeckTroughFitResult
  clearanceResult?: TunnelClearanceAnalysisResult
  tqiResult?: TrackTqiEvaluationResult
  inclinometerResult?: InclinometerDeepAuditResult
  crossingExpressResult?: CrossingExpressReportResult
  generatedAtIso?: string
}

export interface EmbeddedSvgChart {
  id: string
  titleZh: string
  svg: string
}

export interface WriteWorkspaceHandoffPayload {
  fileName: string
  markdown: string
  reportType: MonitoringSpecialReportType
  projectName: string
  summaryZh: string
}

export interface MonitoringSpecialReportResult {
  reportType: MonitoringSpecialReportType
  titleZh: string
  titleEn: string
  reportNumber: string
  generatedAtIso: string
  markdown: string
  embeddedCharts: EmbeddedSvgChart[]
  writeWorkspaceHandoff: WriteWorkspaceHandoffPayload
  metadata: {
    pointCount: number
    alarmCount: number
    chartCount: number
    standards: string[]
  }
}

const DRAFT_DISCLAIMER_ZH =
  'AI 辅助生成工程监测专报草稿，所有计算结果与图件须经项目监测工程师、技术负责人及监理/运营方复核签认后方可正式归档发布。'

function escapeXml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function sanitizeFileStem(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'RailWise_Report'
}

function fmtSigned(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '0.00'
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}`
}

function severityBadgeZh(sev: string): string {
  if (sev === 'red') return '红色报警（Ⅰ级）'
  if (sev === 'orange') return '橙色预警（Ⅱ级）'
  if (sev === 'yellow') return '黄色预警（Ⅲ级）'
  return '正常'
}

// ======================= Embedded SVG Chart Generators =======================

export function buildSignalThermalComparisonSvg(signal: MonitoringSignalPipelineResult): string {
  const W = 680
  const H = 280
  const padL = 56
  const padR = 20
  const padT = 40
  const padB = 38
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const days = signal.days
  if (days.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#cbd5e1"/><text x="20" y="36" font-size="12" fill="#475569">样本期数不足，无法绘制时程/扣温对比图</text></svg>`
  }

  const allVals = [
    ...signal.raw,
    ...signal.kalmanRts.smoothed,
    ...signal.thermalSeparation.netMechanicalDeformation
  ]
  const minT = Math.min(...days)
  const maxT = Math.max(...days)
  const minV = Math.min(...allVals)
  const maxV = Math.max(...allVals)
  const spanT = Math.max(1e-3, maxT - minT)
  const spanV = Math.max(0.5, maxV - minV)
  const yMin = minV - spanV * 0.14
  const yMax = maxV + spanV * 0.14

  const xOf = (d: number): number => padL + ((d - minT) / spanT) * plotW
  const yOf = (v: number): number => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH
  const toLine = (arr: readonly number[]): string =>
    arr.map((v, i) => `${xOf(days[i]!).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ')

  const outlierMarks = signal.hampel.outliers
    .map(
      (o) =>
        `<circle cx="${xOf(o.day).toFixed(1)}" cy="${yOf(o.originalValue).toFixed(1)}" r="4" fill="none" stroke="#e11d48" stroke-width="1.6" />`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(signal.pointId)} 时序滤波与扣温净变形曲线">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="16" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#0f172a">${escapeXml(signal.pointId)} · 原始 / Kalman平滑 / 扣温净变形对比曲线</text>`,
    `<text x="${W - 16}" y="24" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">剔除野值 ${signal.hampel.outlierCount} 点 · 台阶接续 ${signal.stepSplice.jumps.length} 处</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" />`,
    `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#64748b" />`,
    `<polyline points="${toLine(signal.raw)}" fill="none" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3 2" />`,
    `<polyline points="${toLine(signal.kalmanRts.smoothed)}" fill="none" stroke="#2563eb" stroke-width="1.8" />`,
    `<polyline points="${toLine(signal.thermalSeparation.netMechanicalDeformation)}" fill="none" stroke="#059669" stroke-width="2.2" />`,
    outlierMarks,
    `<text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMax.toFixed(1)}</text>`,
    `<text x="${padL - 6}" y="${H - padB}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMin.toFixed(1)}</text>`,
    `<text x="16" y="${H - 12}" font-family="system-ui, sans-serif" font-size="10" fill="#475569">灰虚线: 原始观测 | 蓝线: Kalman+RTS平滑 | 绿粗线: 扣温结构净变形 | 红圈: Hampel野值</text>`,
    `</svg>`
  ].join('')
}

export function buildForecastConfidenceSvg(forecast: MultiModelForecastResult): string {
  const W = 680
  const H = 280
  const padL = 56
  const padR = 20
  const padT = 40
  const padB = 38
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const sel = forecast.selectedModel
  const curve = sel.dailyCurve
  if (curve.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#cbd5e1"/></svg>`
  }

  const minT = curve[0]!.day
  const maxT = curve[curve.length - 1]!.day
  const allY = curve.flatMap((c) => [c.lower95, c.upper95, c.predicted])
  const minY = Math.min(...allY)
  const maxY = Math.max(...allY)
  const spanT = Math.max(1e-3, maxT - minT)
  const spanY = Math.max(0.5, maxY - minY)
  const yMin = minY - spanY * 0.14
  const yMax = maxY + spanY * 0.14

  const xOf = (d: number): number => padL + ((d - minT) / spanT) * plotW
  const yOf = (v: number): number => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH

  const upperPts = curve.map((c) => `${xOf(c.day).toFixed(1)},${yOf(c.upper95).toFixed(1)}`)
  const lowerPts = [...curve].reverse().map((c) => `${xOf(c.day).toFixed(1)},${yOf(c.lower95).toFixed(1)}`)
  const meanPts = curve.map((c) => `${xOf(c.day).toFixed(1)},${yOf(c.predicted).toFixed(1)}`).join(' ')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(forecast.pointId)} 多模型预测曲线与95%置信带">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="16" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#0f172a">${escapeXml(forecast.pointId)} · 最优模型预测（${escapeXml(sel.modelLabelZh)}）</text>`,
    `<text x="${W - 16}" y="24" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">留尾RMSE=${sel.holdoutRmse.toFixed(3)}mm · R²=${sel.rSquared.toFixed(3)}</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" />`,
    `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#64748b" />`,
    `<polygon points="${[...upperPts, ...lowerPts].join(' ')}" fill="#3b82f6" fill-opacity="0.16" />`,
    `<polyline points="${meanPts}" fill="none" stroke="#1d4ed8" stroke-width="2.2" stroke-dasharray="6 3" />`,
    `<text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMax.toFixed(1)}</text>`,
    `<text x="${padL - 6}" y="${H - padB}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${yMin.toFixed(1)}</text>`,
    `<text x="16" y="${H - 12}" font-family="system-ui, sans-serif" font-size="10" fill="#475569">蓝虚线: 最优模型外推预测曲线 | 浅蓝阴影: 95% 预测置信区间</text>`,
    `</svg>`
  ].join('')
}

export function buildInclinometerDepthSvg(inc: InclinometerDeepAuditResult): string {
  const W = 420
  const H = 360
  const padL = 56
  const padR = 24
  const padT = 42
  const padB = 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const rows = inc.rows
  if (rows.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#cbd5e1"/></svg>`
  }

  const maxDepth = Math.max(1, inc.maxDepthM)
  const allX = [0, ...rows.map((r) => r.bottomFixedCumXMm), ...rows.map((r) => r.finalCumXMm)]
  const minX = Math.min(...allX)
  const maxX = Math.max(...allX)
  const spanX = Math.max(2, maxX - minX)
  const xMin = minX - spanX * 0.15
  const xMax = maxX + spanX * 0.15

  const xOf = (v: number): number => padL + ((v - xMin) / (xMax - xMin)) * plotW
  const yOf = (depth: number): number => padT + (depth / maxDepth) * plotH
  const rawPts = rows.map((r) => `${xOf(r.bottomFixedCumXMm).toFixed(1)},${yOf(r.depthM).toFixed(1)}`).join(' ')
  const finalPts = rows.map((r) => `${xOf(r.finalCumXMm).toFixed(1)},${yOf(r.depthM).toFixed(1)}`).join(' ')
  const zeroX = xOf(0)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(inc.holeId)} 测斜深度位移曲线">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="16" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#0f172a">测斜孔 ${escapeXml(inc.holeId)} · 深层水平位移曲线</text>`,
    `<text x="${W - 16}" y="24" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="${inc.checksumPassed ? '#059669' : '#e11d48'}">A++A- ${inc.checksumPassed ? '通过' : '超限'}</text>`,
    `<line x1="${zeroX.toFixed(1)}" y1="${padT}" x2="${zeroX.toFixed(1)}" y2="${H - padB}" stroke="#94a3b8" stroke-dasharray="4 3" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" />`,
    `<line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#64748b" />`,
    `<polyline points="${rawPts}" fill="none" stroke="#94a3b8" stroke-width="1.4" stroke-dasharray="4 3" />`,
    `<polyline points="${finalPts}" fill="none" stroke="#2563eb" stroke-width="2.2" />`,
    `<text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">0m</text>`,
    `<text x="${padL - 6}" y="${H - padB}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" fill="#475569">${maxDepth.toFixed(0)}m</text>`,
    `<text x="16" y="${H - 10}" font-family="system-ui, sans-serif" font-size="10" fill="#475569">灰虚线: 孔底固定积分 | 蓝实线: 螺旋+管口联测修正</text>`,
    `</svg>`
  ].join('')
}

function buildPointOverviewBarSvg(projectName: string, rows: readonly SpecialReportPointRow[]): string {
  const W = 680
  const H = 240
  const padL = 56
  const padR = 20
  const padT = 38
  const padB = 46
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const top = [...rows]
    .sort((a, b) => Math.abs(b.cumulativeMm) - Math.abs(a.cumulativeMm))
    .slice(0, 12)
  if (top.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff" stroke="#cbd5e1"/><text x="20" y="34" font-size="12" fill="#475569">暂无测点汇总数据</text></svg>`
  }
  const maxAbs = Math.max(1, ...top.map((r) => Math.abs(r.cumulativeMm)))
  const zeroY = padT + plotH * 0.5
  const scaleY = (plotH * 0.44) / maxAbs
  const barSlot = plotW / top.length
  const barW = Math.max(12, Math.min(34, barSlot * 0.62))

  const bars = top
    .map((r, idx) => {
      const cx = padL + barSlot * (idx + 0.5)
      const h = Math.abs(r.cumulativeMm) * scaleY
      const y = r.cumulativeMm >= 0 ? zeroY - h : zeroY
      const color =
        r.severity === 'red'
          ? '#e11d48'
          : r.severity === 'orange'
            ? '#ea580c'
            : r.severity === 'yellow'
              ? '#d97706'
              : '#2563eb'
      return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="3" fill="${color}" /><text x="${cx.toFixed(1)}" y="${H - 22}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="9.5" fill="#334155">${escapeXml(r.pointId.slice(0, 8))}</text>`
    })
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(projectName)} 重点测点累计变形分布图">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" />`,
    `<text x="16" y="24" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#0f172a">${escapeXml(projectName)} · 重点测点累计变形极值分布图 (Top ${top.length})</text>`,
    `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#64748b" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" />`,
    bars,
    `<text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-family="ui-monospace, monospace" font-size="9.5" fill="#475569">+${maxAbs.toFixed(1)}</text>`,
    `<text x="${padL - 6}" y="${H - padB}" text-anchor="end" font-family="ui-monospace, monospace" font-size="9.5" fill="#475569">-${maxAbs.toFixed(1)}</text>`,
    `</svg>`
  ].join('')
}

// ======================= Main 9-Type Report Generator =======================

export function generateMonitoringSpecialReport(
  input: MonitoringSpecialReportInput
): MonitoringSpecialReportResult {
  const meta =
    MONITORING_SPECIAL_REPORT_CATALOG.find((m) => m.type === input.reportType) ??
    MONITORING_SPECIAL_REPORT_CATALOG[0]!
  const projectName = input.projectName?.trim() || '轨道交通结构监测项目'
  const generatedAtIso = input.generatedAtIso ?? new Date().toISOString()
  const dateStamp = generatedAtIso.slice(0, 10).replaceAll('-', '')
  const reportNumber = input.reportNumber?.trim() || `${meta.codePrefix}-${dateStamp}-001`
  const periodStr =
    input.reportPeriodStart && input.reportPeriodEnd
      ? `${input.reportPeriodStart} 至 ${input.reportPeriodEnd}`
      : generatedAtIso.slice(0, 10)

  const embeddedCharts: EmbeddedSvgChart[] = []
  if (input.signalResult) {
    embeddedCharts.push({
      id: 'signal-thermal',
      titleZh: '时序去噪滤波与温变分离对比图',
      svg: buildSignalThermalComparisonSvg(input.signalResult)
    })
  }
  if (input.forecastResult) {
    embeddedCharts.push({
      id: 'multi-model-forecast',
      titleZh: '多模型趋势预测与 95% 置信带曲线',
      svg: buildForecastConfidenceSvg(input.forecastResult)
    })
  }
  if (input.peckResult) {
    embeddedCharts.push({
      id: 'peck-trough',
      titleZh: 'Peck 高斯沉降槽非线性拟合曲线',
      svg: input.peckResult.svg
    })
  }
  if (input.clearanceResult) {
    embeddedCharts.push({
      id: 'clearance-envelope',
      titleZh: 'GB 50157 隧道断面限界包络与侵限红区图',
      svg: input.clearanceResult.clearanceSvg
    })
  }
  if (input.inclinometerResult) {
    embeddedCharts.push({
      id: 'inclinometer-depth',
      titleZh: '测斜孔深层水平位移与校验和审计曲线',
      svg: buildInclinometerDepthSvg(input.inclinometerResult)
    })
  }
  if (embeddedCharts.length === 0 && input.pointRows && input.pointRows.length > 0) {
    embeddedCharts.push({
      id: 'point-extremes',
      titleZh: '重点测点累计变形极值分布图',
      svg: buildPointOverviewBarSvg(projectName, input.pointRows)
    })
  }

  const pointRows = input.pointRows ?? []
  const alarmItems = input.alarmItems ?? []
  const lines: string[] = [
    `# ${projectName} — ${meta.titleZh}`,
    '',
    `> **【AI 辅助审阅声明】** ${DRAFT_DISCLAIMER_ZH}`,
    '',
    '## 一、报告基本信息',
    '',
    '| 项目 | 内容 |',
    '| --- | --- |',
    `| 专报类别 | ${meta.titleZh}（${meta.titleEn}） |`,
    `| 报告编号 | ${reportNumber} |`,
    `| 工程名称 | ${projectName} |`,
    ...(input.lineSection?.trim() ? [`| 监测线路/区段 | ${input.lineSection.trim()} |`] : []),
    `| 统计周期 | ${periodStr} |`,
    ...(input.monitoringUnit?.trim() ? [`| 第三方监测单位 | ${input.monitoringUnit.trim()} |`] : []),
    `| 依据技术标准 | ${meta.recommendedStandards.join('、')} |`,
    ...(input.constructionNote?.trim() ? [`| 同期施工工况 | ${input.constructionNote.trim()} |`] : []),
    `| 生成时间 | ${generatedAtIso} |`,
    ''
  ]

  // Special body sections tailored by report type
  if (input.reportType === 'crossing_express' && input.crossingExpressResult) {
    lines.push('## 二、穿越工况高频联合快报正文', '', input.crossingExpressResult.expressReportMarkdown, '')
  } else if (input.reportType === 'initial_acceptance') {
    const initRows = input.initialValueRows ?? []
    const passedCount = initRows.filter((r) => r.passed).length
    lines.push(
      '## 二、测点埋设质量与初始值独立采集验收表',
      '',
      `- 参验测点总数：**${initRows.length}** 点 ｜ 一次验收合格：**${passedCount}** 点 ｜ 复测待处理：**${initRows.length - passedCount}** 点`,
      '',
      '| 测点编号 | 监测项目 | 第1次读数(mm) | 第2次读数(mm) | 第3次读数(mm) | 最大较差(mm) | 限差(mm) | 确定初始值(mm) | 验收结论 |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
      ...(initRows.length > 0
        ? initRows.map(
            (r) =>
              `| ${r.pointId} | ${r.monitoringItem} | ${r.reading1Mm.toFixed(2)} | ${r.reading2Mm.toFixed(2)} | ${r.reading3Mm !== undefined ? r.reading3Mm.toFixed(2) : '—'} | ${r.maxDiscrepancyMm.toFixed(2)} | ≤${r.limitMm.toFixed(2)} | **${r.initialValueMm.toFixed(2)}** | ${r.passed ? '合格' : '超限复测'} |`
          )
        : ['| — | — | — | — | — | — | — | — | 待录入独立复测数据 |']),
      ''
    )
  } else if (input.reportType === 'alarm_clearance') {
    lines.push(
      '## 二、三级双控预警·报警与自动消警核验台账',
      '',
      `- 纳入统计预警事件：**${alarmItems.length}** 项（已消警关闭 ${alarmItems.filter((a) => a.state === 'cleared').length} 项）`,
      '',
      '| 预警编号 | 断面/分区 | 测点 / 项目 | 峰值等级 | 当前状态 | 累计(mm) | 速率(mm/d) | 触发时间 | 消警时间 |',
      '| --- | --- | --- | --- | --- | ---: | ---: | --- | --- |',
      ...(alarmItems.length > 0
        ? alarmItems.map(
            (a) =>
              `| ${a.alarmId} | ${a.sectionId} | ${a.pointId} (${a.monitoringItem}) | ${severityBadgeZh(a.peakSeverity)} | ${a.state} | ${fmtSigned(a.latestCumulativeMm)} | ${fmtSigned(a.latestRateMmPerDay)} | ${a.triggeredAtIso} | ${a.clearedAtIso ?? '未消警'} |`
          )
        : ['| — | — | 本统计周期内无新增或存量预警事件 | 正常 | — | — | — | — | — |']),
      ''
    )
  } else if (input.reportType === 'datum_stability') {
    lines.push('## 二、基准网复测稳定性诊断结论', '')
    if (input.gb50911Result) {
      lines.push(
        `### 2.1 GB 50911 水准基准点高程稳定性检验（$|\\Delta H| \\le 2\\sqrt{2} m_0$）`,
        '',
        `- ${input.gb50911Result.summaryZh}`,
        '',
        '| 基准点 | 初始高程(m) | 复测高程(m) | 高程较差 ΔH(mm) | 限值 2√2·m0(mm) | 判定结果 |',
        '| --- | ---: | ---: | ---: | ---: | --- |',
        ...input.gb50911Result.pointResults.map(
          (p) =>
            `| ${p.pointId} | ${p.elevation1M.toFixed(5)} | ${p.elevation2M.toFixed(5)} | ${fmtSigned(p.deltaHMm)} | ±${p.limitMm.toFixed(2)} | ${p.stable ? '稳定' : '不稳定（建议剔除）'} |`
        ),
        ''
      )
    }
    if (input.pelzerResult) {
      lines.push(
        '### 2.2 Pelzer 全局一致性 F 检验',
        '',
        `- ${input.pelzerResult.summaryZh}`,
        `- 统计量：$F = ${input.pelzerResult.primaryTest.fStatistic.toFixed(3)}$，临界值 $F_{1-\\alpha} = ${input.pelzerResult.primaryTest.fCritical.toFixed(3)}$，$p = ${input.pelzerResult.primaryTest.pValue.toFixed(4)}$`,
        ''
      )
    }
    if (input.sTransformResult) {
      lines.push(
        `### 2.3 稳健 ${input.sTransformResult.dimension.toUpperCase()} S 变换迭代剔除诊断`,
        '',
        `- ${input.sTransformResult.summaryZh}`,
        `- 稳定基准点子集：${input.sTransformResult.stablePointIds.join('、') || '无'}`,
        `- 剔除不稳定基准点：${input.sTransformResult.unstablePointIds.join('、') || '无'}`,
        ''
      )
    }
  } else {
    // Periodic reports: daily / weekly / monthly / quarterly / annual
    const maxAbsPt =
      pointRows.length > 0
        ? [...pointRows].sort((a, b) => Math.abs(b.cumulativeMm) - Math.abs(a.cumulativeMm))[0]!
        : null
    const alertRows = pointRows.filter((r) => r.severity !== 'normal')
    lines.push(
      `## 二、本${meta.titleZh.slice(-2)}监测数据统计与状态综述`,
      '',
      `- 参评监测测点：**${pointRows.length}** 点 ｜ 超限/预警测点：**${alertRows.length}** 点`,
      ...(maxAbsPt
        ? [
            `- 累计变形极值测点：**${maxAbsPt.pointId}**（${maxAbsPt.monitoringItem}，累计 ${fmtSigned(maxAbsPt.cumulativeMm)} ${maxAbsPt.unit ?? 'mm'}，变化速率 ${fmtSigned(maxAbsPt.rateMmPerDay)} ${maxAbsPt.unit ?? 'mm'}/d，状态：${severityBadgeZh(maxAbsPt.severity)}）`
          ]
        : []),
      '',
      '| 测点编号 | 监测项目 | 本期读数 | 本期变化 | 累计变化 | 变化速率(/d) | 预警状态 |',
      '| --- | --- | ---: | ---: | ---: | ---: | --- |',
      ...(pointRows.length > 0
        ? pointRows.map(
            (r) =>
              `| ${r.pointId} | ${r.monitoringItem} | ${fmtSigned(r.currentMm)} | ${fmtSigned(r.periodDeltaMm)} | ${fmtSigned(r.cumulativeMm)} | ${fmtSigned(r.rateMmPerDay)} | ${severityBadgeZh(r.severity)} |`
          )
        : ['| — | — | — | — | — | — | 本周期无测点明细数据 |']),
      ''
    )
  }

  // Append advanced diagnostic chapters whenever inputs are attached
  const advSections: string[] = []
  if (input.signalResult) {
    advSections.push(
      '### 时序信号去噪与环境温变分离',
      `- Hampel 自适应去野值：识别并剔除异常尖峰 **${input.signalResult.hampel.outlierCount}** 处（占比 ${(input.signalResult.hampel.outlierRatio * 100).toFixed(2)}%）。`,
      `- 阶跃跳变检测与接续：检测到 **${input.signalResult.stepSplice.jumps.length}** 处台阶跳变（累计接续偏移 ${fmtSigned(input.signalResult.stepSplice.totalOffsetApplied, 3)} mm）。`,
      `- ${input.signalResult.thermalSeparation.summaryZh}`,
      ''
    )
  }
  if (input.forecastResult) {
    advSections.push(
      '### 双向多模型趋势预测与触警倒计时',
      `- ${input.forecastResult.summaryZh}`,
      '',
      '| 预测模型 | 留尾RMSE(mm) | 全样R² | AIC | 30天预测(mm) | 95%置信区间 |',
      '| --- | ---: | ---: | ---: | ---: | --- |',
      ...input.forecastResult.models.map((m) => {
        const h30 = m.horizonForecasts.find((h) => h.horizonDays === 30) ?? m.horizonForecasts[m.horizonForecasts.length - 1]
        return `| ${m.modelLabelZh}${m.modelId === input.forecastResult!.selectedModelId ? ' ★' : ''} | ${m.holdoutRmse.toFixed(3)} | ${m.rSquared.toFixed(4)} | ${m.aic.toFixed(1)} | ${h30 ? fmtSigned(h30.predicted) : '—'} | ${h30 ? `[${h30.lower95.toFixed(2)}, ${h30.upper95.toFixed(2)}]` : '—'} |`
      }),
      ''
    )
  }
  if (input.peckResult) {
    advSections.push('### 纵断面 Peck 高斯沉降槽分析', `- ${input.peckResult.summaryZh}`, '')
  }
  if (input.clearanceResult) {
    advSections.push('### 隧道断面收敛与 GB 50157 限界侵限核查', `- ${input.clearanceResult.summaryZh}`, '')
  }
  if (input.tqiResult) {
    advSections.push('### 200m 轨道质量指数 (TQI) 评定', `- ${input.tqiResult.summaryZh}`, '')
  }
  if (input.inclinometerResult) {
    advSections.push('### 测斜仪深层水平位移与校验和审计', `- ${input.inclinometerResult.summaryZh}`, '')
  }

  if (advSections.length > 0) {
    lines.push('## 三、高级监测专题分析与诊断结论', '', ...advSections)
  }

  if (embeddedCharts.length > 0) {
    lines.push('## 四、内嵌矢量分析图件', '')
    for (const chart of embeddedCharts) {
      lines.push(`### ${chart.titleZh}`, '', chart.svg, '')
    }
  }

  lines.push(
    '## 审签与归档栏',
    '',
    `- **AI 辅助审阅声明**：${DRAFT_DISCLAIMER_ZH}`,
    '- 监测编制（AI 草稿）：__________ ｜ 校核：__________ ｜ 项目监测技术负责人：__________ ｜ 审核签认：__________',
    ''
  )

  const markdown = lines.join('\n')
  const fileName = `${sanitizeFileStem(projectName)}_${meta.codePrefix}_${dateStamp}.md`

  const writeWorkspaceHandoff: WriteWorkspaceHandoffPayload = {
    fileName,
    markdown,
    reportType: input.reportType,
    projectName,
    summaryZh: `已生成「${meta.titleZh}」（${reportNumber}，含 ${embeddedCharts.length} 幅内嵌矢量分析图），可直接推送至写作工作区精修与导出。`
  }

  return {
    reportType: input.reportType,
    titleZh: meta.titleZh,
    titleEn: meta.titleEn,
    reportNumber,
    generatedAtIso,
    markdown,
    embeddedCharts,
    writeWorkspaceHandoff,
    metadata: {
      pointCount: pointRows.length,
      alarmCount: alarmItems.length,
      chartCount: embeddedCharts.length,
      standards: [...meta.recommendedStandards]
    }
  }
}
