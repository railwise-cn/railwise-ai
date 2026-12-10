import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildCoreFlowAdapters, type MonitoringImAlertPayload } from './core-adapters.js'
import {
  CROSSING_EXPRESS_FLOW_TEMPLATE,
  CROSSING_EXPRESS_REGISTRY_ENTRY,
  MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE,
  MONITORING_IM_ALERT_REGISTRY_ENTRY,
  MONITORING_REPORT_FLOW_TEMPLATE
} from './monitoring-report-template.js'
import { buildFlowNodeRegistry } from './node-registry.js'
import { FlowRepository } from './repository.js'
import { FlowRuntimeService } from './service.js'
import { validateFlowDefinition } from './validator.js'

const SAMPLE_MONITORING_INPUT = {
  project: {
    id: 'proj-line12',
    name: '地铁 12 号线区间沉降监测',
    unit: 'mm',
    monitoringItems: ['道床沉降'],
    thresholds: { warning: 10, alarm: 15, control: 20, rate: 2.0 }
  },
  observations: [
    { id: 'o1', monitoringItem: '道床沉降', point: 'DB-01', timestamp: '2026-06-01T08:00:00Z', value: 0.0, unit: 'mm' },
    { id: 'o2', monitoringItem: '道床沉降', point: 'DB-01', timestamp: '2026-06-02T08:00:00Z', value: -16.5, unit: 'mm' },
    { id: 'o3', monitoringItem: '道床沉降', point: 'DB-02', timestamp: '2026-06-01T08:00:00Z', value: 0.0, unit: 'mm' },
    { id: 'o4', monitoringItem: '道床沉降', point: 'DB-02', timestamp: '2026-06-02T08:00:00Z', value: -3.2, unit: 'mm' }
  ]
}

describe('monitoring report flow template', () => {
  it('contains the deterministic delivery stages and validates with the built-in registry', () => {
    const result = validateFlowDefinition(
      { ...MONITORING_REPORT_FLOW_TEMPLATE, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      buildFlowNodeRegistry({ railwise: { available: true } })
    )
    expect(result.valid).toBe(true)
    expect(MONITORING_REPORT_FLOW_TEMPLATE.nodes.map((node) => node.type)).toEqual(
      expect.arrayContaining([
        'railwise.monitoring_data_first_check',
        'railwise.deformation_rate',
        'railwise.chart_generator',
        'railwise.report_export',
        'human_approval',
        'railwise.archive'
      ])
    )
  })

  it('executes MONITORING_REPORT_FLOW_TEMPLATE end-to-end with deterministic validation, analysis, SVG chart, draft report, approval, and SHA-256 archive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-monitoring-flow-e2e-'))
    const repository = new FlowRepository(join(root, 'flow.sqlite'))
    try {
      const adapters = buildCoreFlowAdapters(new Map(), undefined, {
        repository,
        defaultWorkspace: root
      })
      const registry = [
        ...buildFlowNodeRegistry({ railwise: { available: true } }, new Set(adapters.keys())),
        MONITORING_IM_ALERT_REGISTRY_ENTRY
      ]
      const service = new FlowRuntimeService(repository, registry, adapters)
      service.create({ ...MONITORING_REPORT_FLOW_TEMPLATE, workspace: root })
      service.publish(MONITORING_REPORT_FLOW_TEMPLATE.id)

      const started = await service.run(MONITORING_REPORT_FLOW_TEMPLATE.id, SAMPLE_MONITORING_INPUT)
      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('waiting_approval')
      })

      const nodeRunsBeforeApproval = repository.listNodeRuns(started.id)
      const qualityOut = nodeRunsBeforeApproval.find((r) => r.nodeId === 'quality')?.output as Record<string, unknown>
      expect(qualityOut?.passed).toBe(true)

      const analysisOut = nodeRunsBeforeApproval.find((r) => r.nodeId === 'analysis')?.output as Record<string, unknown>
      expect(analysisOut?.hasAlert).toBe(true)
      expect(analysisOut?.highestAlertLevel).toBe('alarm')

      const chartOut = nodeRunsBeforeApproval.find((r) => r.nodeId === 'chart')?.output as Record<string, unknown>
      expect(String(chartOut?.svg ?? '')).toContain('<svg')
      expect(typeof chartOut?.chartSha256).toBe('string')

      const reportOut = nodeRunsBeforeApproval.find((r) => r.nodeId === 'report')?.output as Record<string, unknown>
      expect(String(reportOut?.reportMarkdown ?? '')).toContain('AI 辅助计算草稿')
      expect(String(reportOut?.reportMarkdown ?? '')).toContain('DB-01')

      // Approve report and finish immutable SHA-256 archive
      await service.decide(started.id, 'approval', 'approve', '测量工程师已复核')
      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('succeeded')
      })

      const finalRun = repository.getRun(started.id)
      const archiveOutput = (finalRun?.output as Record<string, unknown>)?.archive as Record<string, unknown>
      expect(archiveOutput?.archived).toBe(true)
      expect(typeof archiveOutput?.manifestPath).toBe('string')
      expect(typeof archiveOutput?.manifestSha256).toBe('string')

      const manifest = JSON.parse(await readFile(String(archiveOutput.manifestPath), 'utf8')) as {
        immutable: boolean
        files: Array<{ fileName: string; sha256: string }>
      }
      expect(manifest.immutable).toBe(true)
      expect(manifest.files.map((f) => f.fileName)).toEqual(
        expect.arrayContaining(['monitoring-report-draft.md', 'monitoring-trend.svg', 'analysis-snapshot.json'])
      )
    } finally {
      repository.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('strictly refuses unapproved railwise.im_alert_notify and dispatches with humanApproved=true after alert_confirmation approval', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-monitoring-alert-e2e-'))
    const repository = new FlowRepository(join(root, 'flow.sqlite'))
    const dispatched: MonitoringImAlertPayload[] = []
    try {
      const adapters = buildCoreFlowAdapters(new Map(), undefined, {
        repository,
        defaultWorkspace: root,
        dispatchImAlert: async (payload) => {
          dispatched.push(payload)
          return { ok: true, provider: payload.provider, delivered: true, mode: 'callback', messageId: 'alert-msg-1' }
        }
      })

      // 1. Direct unapproved call to railwise.im_alert_notify MUST throw without dispatching
      const notifyAdapter = adapters.get('railwise.im_alert_notify')!
      await expect(
        notifyAdapter({
          run: { id: 'run_unapproved', flowId: 'f1', versionId: 'v1', status: 'running', input: {}, invocationStack: [], startedAt: '', updatedAt: '' },
          definition: {
            ...MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE,
            revision: 1,
            createdAt: '',
            updatedAt: ''
          },
          node: MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE.nodes.find((n) => n.id === 'notify_im')!,
          input: { ...SAMPLE_MONITORING_INPUT, highestAlertLevel: 'alarm' },
          signal: new AbortController().signal
        })
      ).rejects.toThrow(/人工审批|humanApproved/)
      expect(dispatched).toHaveLength(0)

      // 2. Full flow pauses at alert_confirmation, then dispatches with humanApproved === true after approval
      const registry = [
        ...buildFlowNodeRegistry({ railwise: { available: true } }, new Set(adapters.keys())),
        MONITORING_IM_ALERT_REGISTRY_ENTRY
      ]
      const service = new FlowRuntimeService(repository, registry, adapters)
      service.create({ ...MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE, workspace: root })
      service.publish(MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE.id)

      const started = await service.run(MONITORING_ALERT_DISPATCH_FLOW_TEMPLATE.id, {
        ...SAMPLE_MONITORING_INPUT,
        provider: 'dingtalk',
        chatId: 'cid-metro-alerts'
      })
      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('waiting_approval')
      })
      expect(dispatched).toHaveLength(0)

      await service.decide(started.id, 'confirm_alert', 'approve', '值班总工批准发布预警')
      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('succeeded')
      })

      expect(dispatched).toHaveLength(1)
      expect(dispatched[0]).toMatchObject({
        provider: 'dingtalk',
        chatId: 'cid-metro-alerts',
        alertLevel: 'alarm',
        humanApproved: true
      })
      expect(dispatched[0]?.summary).toContain('DB-01')
    } finally {
      repository.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('validates and executes CROSSING_EXPRESS_FLOW_TEMPLATE end-to-end (crossing_express_report -> alert_confirmation -> im_alert_notify)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-crossing-express-flow-'))
    const repository = new FlowRepository(join(root, 'flow.sqlite'))
    const dispatched: MonitoringImAlertPayload[] = []
    try {
      const adapters = buildCoreFlowAdapters(new Map(), undefined, {
        repository,
        defaultWorkspace: root,
        dispatchImAlert: async (payload) => {
          dispatched.push(payload)
          return { ok: true, provider: payload.provider, delivered: true, mode: 'callback', messageId: 'crossing-msg-1' }
        }
      })
      const registry = [
        ...buildFlowNodeRegistry({ railwise: { available: true } }, new Set(adapters.keys())),
        MONITORING_IM_ALERT_REGISTRY_ENTRY,
        CROSSING_EXPRESS_REGISTRY_ENTRY
      ]

      const validation = validateFlowDefinition(
        {
          ...CROSSING_EXPRESS_FLOW_TEMPLATE,
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        registry
      )
      expect(validation.valid).toBe(true)
      expect(CROSSING_EXPRESS_FLOW_TEMPLATE.nodes.map((n) => n.type)).toEqual([
        'manual_trigger',
        'railwise.crossing_express_report',
        'alert_confirmation',
        'railwise.im_alert_notify'
      ])

      const service = new FlowRuntimeService(repository, registry, adapters)
      service.create({ ...CROSSING_EXPRESS_FLOW_TEMPLATE, workspace: root })
      service.publish(CROSSING_EXPRESS_FLOW_TEMPLATE.id)

      const started = await service.run(CROSSING_EXPRESS_FLOW_TEMPLATE.id, {
        projectName: '通途西路盾构下穿地铁 1 号线高频监测',
        lineSection: '上行线 K12+300~K12+380',
        crossingStage: 'directly-under',
        windowInterval: '15min',
        windowStartIso: '2026-06-05T14:00:00Z',
        windowEndIso: '2026-06-05T14:15:00Z',
        provider: 'dingtalk',
        chatId: 'cid-crossing-15m',
        thresholds: {
          warningCumulativeMm: 8,
          alarmCumulativeMm: 12,
          warningRateMmPerDay: 2.0,
          alarmRateMmPerDay: 3.0
        },
        totalStationRecords: [
          {
            pointId: 'ZDC-18',
            itemType: 'settlement',
            prevMm: -12.1,
            currentMm: -12.16,
            cumulativeMm: -12.16,
            timestampIso: '2026-06-05T14:15:00Z'
          }
        ],
        staticLevelRecords: [
          {
            pointId: 'JLSZ-18',
            prevMm: -8.3,
            currentMm: -8.32,
            cumulativeMm: -8.32,
            temperatureC: 19.2,
            timestampIso: '2026-06-05T14:15:00Z'
          }
        ]
      })

      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('waiting_approval')
      })
      expect(dispatched).toHaveLength(0)

      const beforeRuns = repository.listNodeRuns(started.id)
      const expressOut = beforeRuns.find((r) => r.nodeId === 'crossing_express')?.output as Record<string, unknown>
      expect(expressOut?.highestAlertLevel).toBe('alarm')
      expect(String(expressOut?.expressReportMarkdown ?? '')).toContain('AI 辅助审阅草稿，须经监测工程师复核签认')
      expect(typeof expressOut?.reportFilePath).toBe('string')
      const persistedReport = await readFile(String(expressOut.reportFilePath), 'utf8')
      expect(persistedReport).toContain('ZDC-18')
      expect(persistedReport).toContain('JLSZ-18')

      await service.decide(started.id, 'confirm_alert', 'approve', '穿越值班监测工程师批准发布')
      await vi.waitFor(() => {
        expect(repository.getRun(started.id)?.status).toBe('succeeded')
      })

      expect(dispatched).toHaveLength(1)
      expect(dispatched[0]).toMatchObject({
        provider: 'dingtalk',
        chatId: 'cid-crossing-15m',
        alertLevel: 'alarm',
        humanApproved: true
      })
      expect(dispatched[0]?.summary).toContain('15分钟高频快报')
      expect(dispatched[0]?.summary).toContain('ZDC-18')
      expect(dispatched[0]?.summary).toContain('humanApproved: true')
    } finally {
      repository.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
