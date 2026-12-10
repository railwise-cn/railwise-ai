import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FlowAdapterContext, FlowNodeAdapter } from './executor.js'
import { restrictedCodeAdapter } from './restricted-code.js'
import type { RuntimeFlowAdapterDependencies } from './runtime-adapters.js'
import { buildRuntimeFlowAdapters } from './runtime-adapters.js'
import { assertFlowNodeExecutable } from './execution-policy.js'
import type { FlowNodeRunV1 } from '../contracts/flow.js'
import type {
  MonitoringObservationV1,
  RailwiseProjectV1
} from '../contracts/engineering.js'
import { calculateMonitoringAnalysisV2 } from '../engineering/monitoring-analysis.js'
import {
  monitoringTrendInstant,
  renderMonitoringTrendChart
} from '../engineering/engineering-trend-chart.js'
import {
  runCrossingExpressReport,
  type CrossingStage,
  type CrossingThresholds,
  type CrossingWindowInterval,
  type StaticLevelCrossingRecord,
  type TotalStationCrossingRecord
} from '../engineering/survey-crossing-express.js'

export type MonitoringImAlertPayload = Readonly<{
  provider: 'dingtalk' | 'feishu' | 'weixin'
  chatId?: string
  webhookUrl?: string
  title: string
  summary: string
  alertLevel: 'warning' | 'alarm' | 'control' | 'normal'
  exceededPoints: readonly string[]
  humanApproved: true
  runId: string
  nodeId: string
}>

export type MonitoringImAlertDispatchResult = Readonly<{
  ok: boolean
  provider: 'dingtalk' | 'feishu' | 'weixin'
  delivered: boolean
  mode: 'callback' | 'webhook' | 'recorded'
  messageId?: string
  error?: string
}>

export type CoreFlowAdapterOptions = Readonly<{
  repository?: {
    listNodeRuns: (runId: string) => FlowNodeRunV1[]
  }
  defaultWorkspace?: string
  dispatchImAlert?: (payload: MonitoringImAlertPayload) => Promise<MonitoringImAlertDispatchResult>
  fetchImpl?: typeof fetch
}>

export function buildCoreFlowAdapters(
  overrides: ReadonlyMap<string, FlowNodeAdapter> = new Map(),
  runtime?: RuntimeFlowAdapterDependencies,
  options?: CoreFlowAdapterOptions
): Map<string, FlowNodeAdapter> {
  const adapters = new Map<string, FlowNodeAdapter>()
  for (const type of ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'merge', 'parallel']) {
    adapters.set(type, passThrough)
  }
  for (const type of ['archive', 'publish', 'subagent']) {
    adapters.set(type, async () => {
      assertFlowNodeExecutable(type)
      throw new Error('Flow node is unavailable')
    })
  }

  const effectiveWorkspace = (ctx: FlowAdapterContext): string =>
    ctx.definition.workspace?.trim() ||
    options?.defaultWorkspace?.trim() ||
    runtime?.defaultWorkspace?.trim() ||
    join(tmpdir(), 'railwise-flow-runs')

  adapters.set('railwise.monitoring_data_first_check', async ({ input, node }) =>
    runMonitoringDataFirstCheck(input, node.config)
  )
  adapters.set('railwise.deformation_rate', async ({ input, node }) =>
    runDeformationRateAnalysis(input, node.config)
  )
  adapters.set('railwise.chart_generator', async (ctx) =>
    runMonitoringChartGenerator(ctx, effectiveWorkspace(ctx))
  )
  adapters.set('railwise.report_export', async (ctx) =>
    runMonitoringReportExport(ctx, effectiveWorkspace(ctx))
  )
  adapters.set('railwise.archive', async (ctx) =>
    runMonitoringArchive(ctx, effectiveWorkspace(ctx))
  )
  adapters.set('railwise.im_alert_notify', async (ctx) =>
    runMonitoringImAlertNotify(ctx, options)
  )
  adapters.set('railwise.crossing_express_report', async (ctx) =>
    runCrossingExpressReportAdapter(ctx, effectiveWorkspace(ctx))
  )

  adapters.set('condition', async ({ node, input }) => ({
    kind: 'output',
    output: { branch: evaluateCondition(input, node.config), value: input }
  }))
  adapters.set('switch', async ({ node, input }) => ({
    kind: 'output',
    output: { branch: switchBranch(input, node.config), value: input }
  }))
  adapters.set('loop', async ({ node, input }) => ({
    kind: 'output',
    output: { value: input, maxIterations: Number(node.config.maxIterations) }
  }))
  adapters.set('human_approval', async () => ({ kind: 'wait', reason: 'approval' }))
  adapters.set('alert_confirmation', async ({ input }) => ({
    kind: 'wait',
    reason: 'approval',
    checkpoint: {
      approvalGate: 'alert_confirmation',
      humanApproved: false,
      summary: summarizeAlertCheckpoint(input)
    }
  }))
  adapters.set('restricted_code', restrictedCodeAdapter)
  if (runtime) {
    for (const [key, adapter] of buildRuntimeFlowAdapters(runtime)) adapters.set(key, adapter)
  }
  for (const [key, adapter] of overrides) adapters.set(key, adapter)
  return adapters
}

const passThrough: FlowNodeAdapter = async ({ input }) => ({ kind: 'output', output: input })

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function unwrapFlowPayload(input: unknown, depth = 0): Record<string, unknown> {
  if (depth > 8) return {}
  const top = asRecord(input)
  let merged: Record<string, unknown> = { ...top }
  for (const key of ['value', 'output', 'approved', 'confirmed', 'input', 'file']) {
    const candidate = top[key]
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      const inner = unwrapFlowPayload(candidate, depth + 1)
      const preserveHumanApproved = merged.humanApproved === true || inner.humanApproved === true
      merged = { ...merged, ...inner }
      if (preserveHumanApproved) merged.humanApproved = true
    }
  }
  return merged
}

function normalizeProject(payload: Record<string, unknown>, config: Record<string, unknown>): RailwiseProjectV1 {
  const rawProject = asRecord(payload.project)
  const now = new Date().toISOString()
  const thresholdsSource =
    asRecord(rawProject.thresholds) && Object.keys(asRecord(rawProject.thresholds)).length > 0
      ? asRecord(rawProject.thresholds)
      : asRecord(payload.thresholds) && Object.keys(asRecord(payload.thresholds)).length > 0
        ? asRecord(payload.thresholds)
        : asRecord(config.thresholds)
  const thresholds: Record<string, number> = {}
  for (const [key, val] of Object.entries(thresholdsSource)) {
    const num = Number(val)
    if (Number.isFinite(num) && num > 0) thresholds[key] = num
  }
  if (Object.keys(thresholds).length === 0) {
    thresholds.warning = 10
    thresholds.alarm = 15
    thresholds.control = 20
    thresholds.rate = 2.0
  }
  return {
    schemaVersion: 1,
    id: String(rawProject.id ?? payload.projectId ?? 'flow-project'),
    name: String(rawProject.name ?? payload.projectName ?? config.projectName ?? '城市轨道交通监测项目'),
    monitoringType: String(rawProject.monitoringType ?? payload.monitoringType ?? 'deformation'),
    unit: String(rawProject.unit ?? payload.unit ?? config.unit ?? 'mm').trim() || 'mm',
    signConvention: String(rawProject.signConvention ?? 'positive'),
    thresholds,
    reportPeriod: {},
    workspace: String(rawProject.workspace ?? payload.workspace ?? '/tmp/railwise-flow'),
    revision: Number.isInteger(Number(rawProject.revision)) && Number(rawProject.revision) > 0 ? Number(rawProject.revision) : 1,
    createdAt: typeof rawProject.createdAt === 'string' ? rawProject.createdAt : now,
    updatedAt: typeof rawProject.updatedAt === 'string' ? rawProject.updatedAt : now
  }
}

function extractRawObservations(payload: Record<string, unknown>): unknown[] {
  if (Array.isArray(payload.observations)) return payload.observations
  const dataset = asRecord(payload.dataset)
  if (Array.isArray(dataset.observations)) return dataset.observations
  if (Array.isArray(payload.rows)) return payload.rows
  const nestedInput = asRecord(payload.input)
  if (Array.isArray(nestedInput.observations)) return nestedInput.observations
  if (Array.isArray(nestedInput.rows)) return nestedInput.rows
  return []
}

async function runMonitoringDataFirstCheck(
  input: unknown,
  config: Record<string, unknown>
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(input)
  const project = normalizeProject(payload, config)
  const rawRows = extractRawObservations(payload)

  const issues: string[] = []
  const validObservations: MonitoringObservationV1[] = []
  const seenKeys = new Set<string>()
  const points = new Set<string>()
  const items = new Set<string>()
  let duplicateRows = 0
  let missingRows = 0
  let invalidTimestamps = 0
  let unitConflicts = 0

  rawRows.forEach((rawRow, idx) => {
    const rec = asRecord(rawRow)
    const point = String(rec.point ?? rec.pointId ?? '').trim()
    const defaultItem = Array.isArray(asRecord(payload.project).monitoringItems)
      ? String((asRecord(payload.project).monitoringItems as unknown[])[0] ?? '沉降监测')
      : '沉降监测'
    const monitoringItem = String(rec.monitoringItem ?? rec.item ?? defaultItem).trim()
    const timestamp = String(rec.timestamp ?? rec.date ?? rec.observedAt ?? '').trim()
    const value = Number(rec.value)
    const unit = typeof rec.unit === 'string' && rec.unit.trim() ? rec.unit.trim() : project.unit

    if (!point || !timestamp || !Number.isFinite(value)) {
      missingRows += 1
      issues.push(`第 ${idx + 1} 行缺少有效测点、时间或观测数值`)
      return
    }
    try {
      monitoringTrendInstant(timestamp)
    } catch {
      invalidTimestamps += 1
      issues.push(`第 ${idx + 1} 行测点 ${point} 时间格式无效: ${timestamp}`)
      return
    }
    if (unit !== project.unit) {
      unitConflicts += 1
      issues.push(`第 ${idx + 1} 行测点 ${point} 单位 ${unit} 与项目单位 ${project.unit} 不一致`)
    }
    const dedupKey = `${monitoringItem}\0${point}\0${timestamp}`
    if (seenKeys.has(dedupKey)) {
      duplicateRows += 1
      issues.push(`测点 ${point} 在 ${timestamp} 存在重复观测记录`)
    } else {
      seenKeys.add(dedupKey)
    }

    const cumulative = rec.cumulative !== undefined && Number.isFinite(Number(rec.cumulative))
      ? Number(rec.cumulative)
      : undefined
    const rate = rec.rate !== undefined && Number.isFinite(Number(rec.rate))
      ? Number(rec.rate)
      : undefined
    points.add(point)
    items.add(monitoringItem)
    validObservations.push({
      schemaVersion: 1,
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `obs-${idx + 1}`,
      projectId: project.id,
      datasetId: String(rec.datasetId ?? payload.datasetId ?? 'flow-dataset'),
      monitoringItem,
      point,
      timestamp,
      value,
      unit,
      ...(cumulative !== undefined ? { cumulative } : {}),
      ...(rate !== undefined ? { rate } : {}),
      sourceRow: Number.isInteger(Number(rec.sourceRow)) ? Number(rec.sourceRow) : idx + 1,
      sourceFields: asRecord(rec.sourceFields)
    })
  })

  if (validObservations.length === 0) {
    issues.push('未提供有效监测观测数据记录')
  }

  // Run deterministic analysis sanity pre-check via monitoring-analysis.ts
  const precheckResults = validObservations.length > 0
    ? calculateMonitoringAnalysisV2(project, validObservations)
    : []
  for (const res of precheckResults) {
    if (res.unitStatus === 'conflict') {
      unitConflicts += 1
      issues.push(`测点 ${res.point}（${res.monitoringItem}）存在多单位冲突`)
    }
  }

  const passed = validObservations.length > 0 && missingRows === 0 && invalidTimestamps === 0 && duplicateRows === 0 && unitConflicts === 0

  return {
    kind: 'output',
    output: {
      passed,
      project,
      observations: validObservations,
      qualitySummary: {
        totalRows: rawRows.length,
        validRows: validObservations.length,
        pointCount: points.size,
        itemCount: items.size,
        missingRows,
        duplicateRows,
        invalidTimestamps,
        unitConflicts,
        issues
      },
      issues,
      checkedAt: new Date().toISOString()
    }
  }
}

async function runDeformationRateAnalysis(
  input: unknown,
  config: Record<string, unknown>
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(input)
  const project = normalizeProject(payload, config)
  const observations = extractRawObservations(payload) as MonitoringObservationV1[]
  if (observations.length === 0) {
    throw new Error('railwise.deformation_rate 需要至少 1 条通过校核的监测观测数据')
  }

  const analysisResults = calculateMonitoringAnalysisV2(project, observations, {
    valueColumnName: typeof config.valueColumnName === 'string' ? config.valueColumnName : undefined
  })

  const enrichedResults = analysisResults.map((row) => ({
    ...row,
    periodChange:
      row.currentValue !== undefined && row.previousValue !== undefined
        ? Number((row.currentValue - row.previousValue).toFixed(4))
        : undefined
  }))

  const controlPoints = enrichedResults.filter((r) => r.thresholdStatus === 'control')
  const alarmPoints = enrichedResults.filter((r) => r.thresholdStatus === 'alarm')
  const warningPoints = enrichedResults.filter((r) => r.thresholdStatus === 'warning')
  const highestAlertLevel: 'normal' | 'warning' | 'alarm' | 'control' =
    controlPoints.length > 0
      ? 'control'
      : alarmPoints.length > 0
        ? 'alarm'
        : warningPoints.length > 0
          ? 'warning'
          : 'normal'
  const hasAlert = highestAlertLevel !== 'normal'
  const exceededPoints = [...controlPoints, ...alarmPoints, ...warningPoints].map(
    (p) => `${p.point}（${p.monitoringItem}: 累计 ${p.cumulativeChange?.toFixed(2) ?? p.currentValue?.toFixed(2) ?? '—'} ${p.unit}, 状态 ${p.thresholdStatus}）`
  )

  return {
    kind: 'output',
    output: {
      project,
      observations,
      qualitySummary: payload.qualitySummary,
      analysisResults: enrichedResults,
      exceedances: {
        control: controlPoints,
        alarm: alarmPoints,
        warning: warningPoints,
        exceededPoints
      },
      hasAlert,
      highestAlertLevel,
      analyzedAt: new Date().toISOString()
    }
  }
}

async function runMonitoringChartGenerator(
  ctx: FlowAdapterContext,
  workspaceRoot: string
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(ctx.input)
  const project = normalizeProject(payload, ctx.node.config)
  const observations = extractRawObservations(payload) as MonitoringObservationV1[]
  if (observations.length === 0) {
    throw new Error('railwise.chart_generator 需要至少 1 条监测观测数据以生成趋势图')
  }

  const metric =
    ctx.node.config.metric === 'cumulative' ||
    ctx.node.config.metric === 'single' ||
    ctx.node.config.metric === 'rate'
      ? ctx.node.config.metric
      : 'cumulative'

  const rendered = renderMonitoringTrendChart(
    observations,
    { name: project.name, unit: project.unit },
    {
      paginate: true,
      metric,
      thresholds: project.thresholds
    }
  )

  const outDir = join(workspaceRoot, 'flows', ctx.run.id)
  await mkdir(outDir, { recursive: true })
  const chartFilePath = join(outDir, 'monitoring-trend.svg')
  await writeFile(chartFilePath, rendered.svg, 'utf8')
  const chartSha256 = createHash('sha256').update(rendered.svg, 'utf8').digest('hex')

  return {
    kind: 'output',
    output: {
      ...payload,
      project,
      observations,
      svg: rendered.svg,
      chartFilePath,
      chartSha256,
      dataRange: rendered.dataRange,
      pagination: rendered.pagination,
      generatedAt: new Date().toISOString()
    }
  }
}

async function runMonitoringReportExport(
  ctx: FlowAdapterContext,
  workspaceRoot: string
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(ctx.input)
  const project = normalizeProject(payload, ctx.node.config)
  const results = Array.isArray(payload.analysisResults)
    ? (payload.analysisResults as Array<{
        monitoringItem: string
        point: string
        currentValue?: number
        previousValue?: number
        periodChange?: number
        cumulativeChange?: number
        changeRate?: number
        thresholdStatus: string
        unit: string
      }>)
    : []
  const highestAlertLevel = String(payload.highestAlertLevel ?? 'normal')
  const exceedances = asRecord(payload.exceedances)
  const exceededPoints = Array.isArray(exceedances.exceededPoints)
    ? exceedances.exceededPoints.map(String)
    : []
  const nowIso = new Date().toISOString()
  const draftNotice = '【AI 辅助计算草稿 · 待人工复核签发】本监测报告由 RailWise AI 确定性计算流程自动生成，正式提交或发布前须经项目监测工程师审核签字确认。'

  const tableRows = results.map((r) => {
    const fmt = (n: number | undefined): string => (n !== undefined && Number.isFinite(n) ? n.toFixed(2) : '—')
    return `| ${r.monitoringItem} | ${r.point} | ${fmt(r.currentValue)} | ${fmt(r.periodChange)} | ${fmt(r.cumulativeChange)} | ${fmt(r.changeRate)} | ${r.unit} | ${r.thresholdStatus} |`
  })

  const reportMarkdown = [
    `# ${project.name} — 监测成果报告草稿`,
    '',
    `> ${draftNotice}`,
    '',
    `- **生成时间**：${nowIso}`,
    `- **流程运行 ID**：${ctx.run.id}`,
    `- **最高预警状态**：${highestAlertLevel}`,
    `- **统计测点数**：${results.length}`,
    ...(payload.chartFilePath ? [`- **趋势图附件**：${String(payload.chartFilePath)}`] : []),
    '',
    '## 一、变形分析与限值校核结果',
    '',
    '| 监测项目 | 测点 | 本期读数 | 本期变化 | 累计变化 | 日变化速率 | 单位 | 预警等级 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...(tableRows.length > 0 ? tableRows : ['| — | — | — | — | — | — | — | normal |']),
    '',
    '## 二、超限预警摘要',
    '',
    ...(exceededPoints.length > 0
      ? exceededPoints.map((line) => `- ${line}`)
      : ['- 本周期所有监测点均在控制限值以内，无超限报警。']),
    ''
  ].join('\n')

  const outDir = join(workspaceRoot, 'flows', ctx.run.id)
  await mkdir(outDir, { recursive: true })
  const reportFilePath = join(outDir, 'monitoring-report-draft.md')
  await writeFile(reportFilePath, reportMarkdown, 'utf8')
  const reportSha256 = createHash('sha256').update(reportMarkdown, 'utf8').digest('hex')

  return {
    kind: 'output',
    output: {
      ...payload,
      project,
      draftNotice,
      reportMarkdown,
      reportFilePath,
      reportSha256,
      file: {
        path: reportFilePath,
        fileName: 'monitoring-report-draft.md',
        mimeType: 'text/markdown',
        sha256: reportSha256
      },
      exportedAt: nowIso
    }
  }
}

async function runMonitoringArchive(
  ctx: FlowAdapterContext,
  workspaceRoot: string
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(ctx.input)
  const archiveDir = join(workspaceRoot, 'flows', ctx.run.id, 'archive')
  await mkdir(archiveDir, { recursive: true })

  const archivedFiles: Array<{ fileName: string; path: string; sha256: string; bytes: number }> = []

  const writeArtifact = async (fileName: string, content: string): Promise<void> => {
    const fullPath = join(archiveDir, fileName)
    const buf = Buffer.from(content, 'utf8')
    await writeFile(fullPath, buf)
    archivedFiles.push({
      fileName,
      path: fullPath,
      sha256: createHash('sha256').update(buf).digest('hex'),
      bytes: buf.byteLength
    })
  }

  if (typeof payload.reportMarkdown === 'string' && payload.reportMarkdown.trim()) {
    await writeArtifact('monitoring-report-draft.md', payload.reportMarkdown)
  }
  if (typeof payload.svg === 'string' && payload.svg.trim()) {
    await writeArtifact('monitoring-trend.svg', payload.svg)
  }
  const snapshotJson = JSON.stringify(
    {
      runId: ctx.run.id,
      flowId: ctx.definition.id,
      project: payload.project,
      qualitySummary: payload.qualitySummary,
      analysisResults: payload.analysisResults,
      highestAlertLevel: payload.highestAlertLevel,
      exceedances: payload.exceedances
    },
    null,
    2
  )
  await writeArtifact('analysis-snapshot.json', snapshotJson)

  const archivedAt = new Date().toISOString()
  const manifest = {
    schemaVersion: 1,
    immutable: true,
    flowId: ctx.definition.id,
    runId: ctx.run.id,
    archivedAt,
    files: archivedFiles
  }
  const manifestJson = JSON.stringify(manifest, null, 2)
  const manifestPath = join(archiveDir, 'manifest.sha256.json')
  await writeFile(manifestPath, manifestJson, 'utf8')
  const manifestSha256 = createHash('sha256').update(manifestJson, 'utf8').digest('hex')

  return {
    kind: 'output',
    output: {
      archived: true,
      archivedAt,
      archiveDir,
      manifestPath,
      manifestSha256,
      files: archivedFiles
    }
  }
}

function resolveHumanAlertApproval(
  ctx: FlowAdapterContext,
  payload: Record<string, unknown>,
  options?: CoreFlowAdapterOptions
): boolean {
  if (payload.humanApproved === true) return true
  const rawTop = asRecord(ctx.input)
  if (rawTop.humanApproved === true) return true
  for (const key of ['input', 'confirmed', 'approved', 'value']) {
    const nested = asRecord(rawTop[key])
    if (nested.humanApproved === true) return true
  }

  // Verify persisted upstream alert_confirmation / human_approval approval decision in FlowRepository
  if (options?.repository) {
    const incomingApprovalIds = ctx.definition.edges
      .filter(
        (edge) =>
          edge.targetNodeId === ctx.node.id &&
          (edge.sourcePortId === 'confirmed' || edge.sourcePortId === 'approved')
      )
      .map((edge) => edge.sourceNodeId)
      .filter((sourceId) => {
        const src = ctx.definition.nodes.find((n) => n.id === sourceId)
        return src?.type === 'alert_confirmation' || src?.type === 'human_approval'
      })

    if (incomingApprovalIds.length > 0) {
      const nodeRuns = options.repository.listNodeRuns(ctx.run.id)
      for (const approvalId of incomingApprovalIds) {
        const latest = nodeRuns.filter((nr) => nr.nodeId === approvalId).at(-1)
        const out = asRecord(latest?.output)
        if (latest?.status === 'succeeded' && out.decision === 'approve') {
          return true
        }
      }
    }
  }
  return false
}

function summarizeAlertCheckpoint(input: unknown): string {
  const payload = unwrapFlowPayload(input)
  const project = asRecord(payload.project)
  const level = String(payload.highestAlertLevel ?? 'alarm')
  const exceedances = asRecord(payload.exceedances)
  const pts = Array.isArray(exceedances.exceededPoints) ? exceedances.exceededPoints.map(String) : []
  return `待人工审批正式监测告警（项目：${String(project.name ?? '监测项目')}，等级：${level}，超限项：${pts.length} 个）`
}

async function runMonitoringImAlertNotify(
  ctx: FlowAdapterContext,
  options?: CoreFlowAdapterOptions
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(ctx.input)
  const humanApproved = resolveHumanAlertApproval(ctx, payload, options)
  if (!humanApproved) {
    throw new Error('正式监测预警推送必须经过人工审批（humanApproved === true 或 alert_confirmation 确认），已拒绝未经审批的自动发送。')
  }

  const project = normalizeProject(payload, ctx.node.config)
  const rawProvider = String(ctx.node.config.provider ?? payload.provider ?? 'dingtalk').toLowerCase()
  const provider: 'dingtalk' | 'feishu' | 'weixin' =
    rawProvider === 'feishu' || rawProvider === 'weixin' ? rawProvider : 'dingtalk'
  const chatId = typeof ctx.node.config.chatId === 'string'
    ? ctx.node.config.chatId.trim()
    : typeof payload.chatId === 'string'
      ? payload.chatId.trim()
      : undefined
  const webhookUrl = typeof ctx.node.config.webhookUrl === 'string'
    ? ctx.node.config.webhookUrl.trim()
    : typeof payload.webhookUrl === 'string'
      ? payload.webhookUrl.trim()
      : undefined

  const levelRaw = String(payload.highestAlertLevel ?? 'alarm')
  const alertLevel: MonitoringImAlertPayload['alertLevel'] =
    levelRaw === 'control' || levelRaw === 'alarm' || levelRaw === 'warning' || levelRaw === 'normal'
      ? levelRaw
      : 'alarm'
  const exceedances = asRecord(payload.exceedances)
  const exceededPoints = Array.isArray(exceedances.exceededPoints)
    ? exceedances.exceededPoints.map(String)
    : []

  const title = `【监测预警通报｜已人工审批】${project.name}`
  const customBulletin =
    typeof payload.imBulletinText === 'string' && payload.imBulletinText.trim().length > 0
      ? payload.imBulletinText.trim()
      : undefined
  const summary = customBulletin
    ? [
        customBulletin,
        '审批状态：已通过桌面端人工审批确认（humanApproved: true）。'
      ].join('\n')
    : [
        title,
        `预警等级：${alertLevel}`,
        exceededPoints.length > 0 ? `超限测点：\n${exceededPoints.map((p) => `- ${p}`).join('\n')}` : '当前无超限测点。',
        '审批状态：已通过桌面端人工审批确认（humanApproved: true）。'
      ].join('\n')

  const alertPayload: MonitoringImAlertPayload = {
    provider,
    ...(chatId ? { chatId } : {}),
    ...(webhookUrl ? { webhookUrl } : {}),
    title,
    summary,
    alertLevel,
    exceededPoints,
    humanApproved: true,
    runId: ctx.run.id,
    nodeId: ctx.node.id
  }

  let dispatchResult: MonitoringImAlertDispatchResult
  if (options?.dispatchImAlert) {
    dispatchResult = await options.dispatchImAlert(alertPayload)
  } else if (webhookUrl) {
    const fetchFn = options?.fetchImpl ?? globalThis.fetch
    const body =
      provider === 'dingtalk'
        ? { msgtype: 'markdown', markdown: { title, text: summary } }
        : { msg_type: 'text', content: { text: summary } }
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    dispatchResult = {
      ok: res.ok,
      provider,
      delivered: res.ok,
      mode: 'webhook',
      ...(res.ok ? {} : { error: `HTTP ${res.status}` })
    }
  } else {
    dispatchResult = {
      ok: true,
      provider,
      delivered: true,
      mode: 'recorded'
    }
  }

  if (!dispatchResult.ok) {
    throw new Error(`预警推送失败 (${provider}): ${dispatchResult.error ?? 'unknown error'}`)
  }

  return {
    kind: 'output',
    output: {
      humanApproved: true,
      provider,
      ...(chatId ? { chatId } : {}),
      title,
      summary,
      alertLevel,
      exceededPoints,
      dispatchResult,
      dispatchedAt: new Date().toISOString()
    }
  }
}

function normalizeCrossingStage(raw: unknown): CrossingStage {
  return raw === 'approaching' ||
    raw === 'directly-under' ||
    raw === 'passing-tail' ||
    raw === 'post-crossing'
    ? raw
    : 'directly-under'
}

function normalizeCrossingWindowInterval(raw: unknown): CrossingWindowInterval {
  return raw === '15min' || raw === '2h' || raw === '4h' ? raw : '2h'
}

function normalizeTotalStationRecords(raw: unknown): TotalStationCrossingRecord[] {
  if (!Array.isArray(raw)) return []
  const out: TotalStationCrossingRecord[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const pointId = String(rec.pointId ?? rec.point ?? '').trim()
    const itemType =
      rec.itemType === 'horizontal' || rec.itemType === 'convergence'
        ? rec.itemType
        : 'settlement'
    const prevMm = Number(rec.prevMm)
    const currentMm = Number(rec.currentMm)
    const cumulativeMm = Number(rec.cumulativeMm)
    const timestampIso = String(rec.timestampIso ?? rec.timestamp ?? new Date().toISOString())
    if (pointId && Number.isFinite(prevMm) && Number.isFinite(currentMm) && Number.isFinite(cumulativeMm)) {
      out.push({ pointId, itemType, prevMm, currentMm, cumulativeMm, timestampIso })
    }
  }
  return out
}

function normalizeStaticLevelRecords(raw: unknown): StaticLevelCrossingRecord[] {
  if (!Array.isArray(raw)) return []
  const out: StaticLevelCrossingRecord[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const pointId = String(rec.pointId ?? rec.point ?? '').trim()
    const prevMm = Number(rec.prevMm)
    const currentMm = Number(rec.currentMm)
    const cumulativeMm = Number(rec.cumulativeMm)
    const temperatureC =
      rec.temperatureC !== undefined && Number.isFinite(Number(rec.temperatureC))
        ? Number(rec.temperatureC)
        : undefined
    const timestampIso = String(rec.timestampIso ?? rec.timestamp ?? new Date().toISOString())
    if (pointId && Number.isFinite(prevMm) && Number.isFinite(currentMm) && Number.isFinite(cumulativeMm)) {
      out.push({
        pointId,
        prevMm,
        currentMm,
        cumulativeMm,
        ...(temperatureC !== undefined ? { temperatureC } : {}),
        timestampIso
      })
    }
  }
  return out
}

function normalizeCrossingThresholds(
  payload: Record<string, unknown>,
  config: Record<string, unknown>
): CrossingThresholds {
  const src =
    Object.keys(asRecord(payload.thresholds)).length > 0
      ? asRecord(payload.thresholds)
      : asRecord(config.thresholds)
  const warningCumulativeMm = Number(src.warningCumulativeMm ?? src.warning ?? 8)
  const alarmCumulativeMm = Number(src.alarmCumulativeMm ?? src.alarm ?? 12)
  const warningRateMmPerDay = Number(src.warningRateMmPerDay ?? src.warningRate ?? 2.0)
  const alarmRateMmPerDay = Number(src.alarmRateMmPerDay ?? src.alarmRate ?? src.rate ?? 3.0)
  return {
    warningCumulativeMm: Number.isFinite(warningCumulativeMm) && warningCumulativeMm > 0 ? warningCumulativeMm : 8,
    alarmCumulativeMm: Number.isFinite(alarmCumulativeMm) && alarmCumulativeMm > 0 ? alarmCumulativeMm : 12,
    warningRateMmPerDay: Number.isFinite(warningRateMmPerDay) && warningRateMmPerDay > 0 ? warningRateMmPerDay : 2.0,
    alarmRateMmPerDay: Number.isFinite(alarmRateMmPerDay) && alarmRateMmPerDay > 0 ? alarmRateMmPerDay : 3.0
  }
}

async function runCrossingExpressReportAdapter(
  ctx: FlowAdapterContext,
  workspaceRoot: string
): Promise<{ kind: 'output'; output: Record<string, unknown> }> {
  const payload = unwrapFlowPayload(ctx.input)
  const project = normalizeProject(payload, ctx.node.config)
  const nowIso = new Date().toISOString()

  const projectName = String(
    payload.projectName ?? asRecord(payload.project).name ?? ctx.node.config.projectName ?? project.name
  ).trim()
  const lineSection = String(
    payload.lineSection ?? ctx.node.config.lineSection ?? '既有轨道交通区间保护区段'
  ).trim()
  const crossingStage = normalizeCrossingStage(payload.crossingStage ?? ctx.node.config.crossingStage)
  const windowInterval = normalizeCrossingWindowInterval(payload.windowInterval ?? ctx.node.config.windowInterval)
  const windowStartIso = String(payload.windowStartIso ?? ctx.node.config.windowStartIso ?? nowIso)
  const windowEndIso = String(payload.windowEndIso ?? ctx.node.config.windowEndIso ?? nowIso)
  const totalStationRecords = normalizeTotalStationRecords(
    payload.totalStationRecords ?? ctx.node.config.totalStationRecords
  )
  const staticLevelRecords = normalizeStaticLevelRecords(
    payload.staticLevelRecords ?? ctx.node.config.staticLevelRecords
  )
  const thresholds = normalizeCrossingThresholds(payload, ctx.node.config)
  const workCondition =
    typeof payload.workCondition === 'string'
      ? payload.workCondition
      : typeof ctx.node.config.workCondition === 'string'
        ? ctx.node.config.workCondition
        : undefined

  const report = runCrossingExpressReport({
    projectName,
    lineSection,
    crossingStage,
    windowInterval,
    windowStartIso,
    windowEndIso,
    totalStationRecords,
    staticLevelRecords,
    thresholds,
    ...(workCondition ? { workCondition } : {})
  })

  const outDir = join(workspaceRoot, 'flows', ctx.run.id)
  await mkdir(outDir, { recursive: true })
  const reportFilePath = join(outDir, 'crossing-express-report-draft.md')
  await writeFile(reportFilePath, report.expressReportMarkdown, 'utf8')
  const reportSha256 = createHash('sha256').update(report.expressReportMarkdown, 'utf8').digest('hex')

  return {
    kind: 'output',
    output: {
      ...payload,
      project: { ...project, name: report.projectName },
      projectName: report.projectName,
      lineSection: report.lineSection,
      crossingExpress: report,
      highestAlertLevel: report.overallAlertState,
      hasAlert: report.hasAlert,
      exceedances: {
        exceededPoints: report.exceededPointSummaries,
        count: report.exceededPoints.length
      },
      imBulletinText: report.imBulletinText,
      expressReportMarkdown: report.expressReportMarkdown,
      reportFilePath,
      reportSha256,
      generatedAt: nowIso
    }
  }
}

function evaluateCondition(input: unknown, config: Record<string, unknown>): boolean {
  const value = property(input, String(config.path ?? ''))
  switch (config.operator) {
    case 'equals':
      return value === config.value
    case 'not_equals':
      return value !== config.value
    case 'exists':
      return value !== undefined && value !== null
    case 'truthy':
      return Boolean(value)
    default:
      return Boolean(value)
  }
}

function switchBranch(input: unknown, config: Record<string, unknown>): string {
  const value = property(input, String(config.path ?? ''))
  const cases = Array.isArray(config.cases) ? config.cases : []
  const match = cases.find(
    (entry) => entry && typeof entry === 'object' && (entry as { value?: unknown }).value === value
  ) as { branch?: unknown } | undefined
  return typeof match?.branch === 'string' ? match.branch : String(config.defaultBranch ?? 'default')
}

function property(value: unknown, path: string): unknown {
  return path
    .split('.')
    .filter(Boolean)
    .reduce<unknown>(
      (current, key) => (current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined),
      value
    )
}
