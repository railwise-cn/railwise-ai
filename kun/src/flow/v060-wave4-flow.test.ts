import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FlowDefinitionV1 } from '../contracts/flow.js'
import { buildCoreFlowAdapters } from './core-adapters.js'
import { buildFlowNodeRegistry } from './node-registry.js'
import { validateFlowDefinition } from './validator.js'
import { FlowExecutor, type FlowNodeAdapter } from './executor.js'
import { FlowRepository } from './repository.js'
import { FlowRuntimeService } from './service.js'
import { buildRuntimeFlowAdapters } from './runtime-adapters.js'
import {
  downloadRemoteGeneratedImage,
  mapImageSize,
  openaiImageEndpointUrl
} from '../adapters/tool/image-gen-tool-provider.js'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeNode(
  id: string,
  type: string,
  config: Record<string, unknown> = {},
  bindings: FlowDefinitionV1['nodes'][number]['bindings'] = {}
): FlowDefinitionV1['nodes'][number] {
  return {
    id,
    type,
    label: id,
    position: { x: 0, y: 0 },
    bindings,
    config,
    policy: {
      timeoutMs: 5000,
      retryAttempts: 0,
      retryBackoffMs: 0,
      errorBehavior: 'fail',
      concurrencyLimit: 2,
      resumable: false,
      breakpoint: false
    },
    disabled: false
  }
}

function makeDef(
  id: string,
  name: string,
  nodes: FlowDefinitionV1['nodes'],
  edges: FlowDefinitionV1['edges']
): FlowDefinitionV1 {
  return {
    schemaVersion: 1,
    id,
    name,
    description: '',
    revision: 1,
    nodes,
    edges,
    variables: {},
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z'
  }
}

describe('v0.6.0 Wave 4 Flow & Image Gen hardening', () => {
  it('fails closed on unregistered adapters and puts feishu/wechat triggers in trigger category', () => {
    const dir = makeTempDir('kun-wave4-reg-')
    try {
      const repo = new FlowRepository(join(dir, 'flows.sqlite'))
      const coreAdapters = buildCoreFlowAdapters()
      const registered = new Set([...coreAdapters.keys(), 'agent', 'pdf_output'])
      const registry = buildFlowNodeRegistry({}, registered)
      const byType = new Map(registry.map((node) => [node.type, node]))

      expect(byType.get('feishu_trigger')?.category).toBe('trigger')
      expect(byType.get('wechat_trigger')?.category).toBe('trigger')
      expect(byType.get('agent')?.available).toBe(true)
      expect(byType.get('pdf_output')?.available).toBe(true)
      expect(byType.get('run_flow')?.available).toBe(false)
      expect(byType.get('image_generation')?.available).toBe(false)
      expect(byType.get('condition')?.available).toBe(true)
      expect(byType.get('switch')?.available).toBe(true)
      expect(byType.get('merge')?.available).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates and executes switch multi-branch routing, merge aggregation, and edge conversions', async () => {
    const dir = makeTempDir('kun-wave4-flow-switch-')
    try {
      const repo = new FlowRepository(join(dir, 'flows.sqlite'))
      const executed: Array<{ nodeId: string; input: unknown }> = []
      const adapters = new Map<string, FlowNodeAdapter>([
        ...buildCoreFlowAdapters(),
        [
          'agent',
          async ({ node, input }) => {
            executed.push({ nodeId: node.id, input })
            if (node.id === 'branch_a') return { kind: 'output', output: { text: 'Branch-A-Text' } }
            if (node.id === 'branch_b') return { kind: 'output', output: { text: 'Branch-B-Text' } }
            return { kind: 'output', output: { route: 'alpha' } }
          }
        ],
        [
          'classification',
          async ({ node, input }) => {
            executed.push({ nodeId: node.id, input })
            return { kind: 'output', output: { category: 'ok', received: input } }
          }
        ]
      ])

      const def = makeDef(
        'flow_switch_1',
        'Switch Flow',
        [
          makeNode('t1', 'manual_trigger'),
          makeNode('sw', 'switch', {
            path: 'route',
            cases: [
              { branch: 'alpha_branch', value: 'alpha' },
              { branch: 'beta_branch', value: 'beta' }
            ],
            defaultBranch: 'default'
          }),
          makeNode('m1', 'merge'),
          makeNode('branch_a', 'agent', { prompt: 'A' }),
          makeNode('branch_b', 'agent', { prompt: 'B' }),
          makeNode('sink', 'classification', { prompt: 'Classify' })
        ],
        [
          { id: 'e1', sourceNodeId: 't1', sourcePortId: 'output', targetNodeId: 'sw', targetPortId: 'input', branch: 'normal' },
          { id: 'e2', sourceNodeId: 'sw', sourcePortId: 'alpha_branch', targetNodeId: 'm1', targetPortId: 'inputs', branch: 'normal' },
          { id: 'e2b', sourceNodeId: 't1', sourcePortId: 'output', targetNodeId: 'm1', targetPortId: 'inputs', branch: 'normal' },
          { id: 'e3', sourceNodeId: 'sw', sourcePortId: 'beta_branch', targetNodeId: 'branch_b', targetPortId: 'input', branch: 'normal' },
          { id: 'e4', sourceNodeId: 'm1', sourcePortId: 'output', targetNodeId: 'branch_a', targetPortId: 'input', branch: 'normal' },
          {
            id: 'e5',
            sourceNodeId: 'branch_a',
            sourcePortId: 'message',
            targetNodeId: 'sink',
            targetPortId: 'text',
            branch: 'normal',
            conversionId: 'agent-message-to-string'
          }
        ]
      )

      const registry = buildFlowNodeRegistry({}, new Set(adapters.keys()))
      const validation = validateFlowDefinition(def, registry)
      expect(validation.valid).toBe(true)

      const { revision: _r, createdAt: _c, updatedAt: _u, ...draft } = def
      repo.create(draft)
      repo.publish(def.id)
      const executor = new FlowExecutor(repo, adapters)
      const run = await executor.start(def.id, { route: 'alpha' })
      await new Promise((r) => setTimeout(r, 80))
      const finalRun = repo.getRun(run.id)
      expect(finalRun?.status).toBe('succeeded')
      expect(executed.map((item) => item.nodeId)).toEqual(['branch_a', 'sink'])
      const branchAInput = executed[0]?.input as Record<string, unknown>
      const mergedInput = (branchAInput?.input ?? branchAInput) as Record<string, unknown>
      expect(Array.isArray(mergedInput?.inputs)).toBe(true)
      expect((mergedInput?.inputs as unknown[]).length).toBe(2)
      const sinkInput = executed[1]?.input as Record<string, unknown>
      expect(sinkInput?.text).toBe('Branch-A-Text')
      repo.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes human_approval rejection down the rejected branch instead of failing the run', async () => {
    const dir = makeTempDir('kun-wave4-flow-approval-')
    try {
      const repo = new FlowRepository(join(dir, 'flows.sqlite'))
      const visited: string[] = []
      const adapters = new Map<string, FlowNodeAdapter>([
        ...buildCoreFlowAdapters(),
        [
          'agent',
          async ({ node }) => {
            visited.push(node.id)
            return { kind: 'output', output: { node: node.id } }
          }
        ]
      ])
      const registry = buildFlowNodeRegistry({}, new Set(adapters.keys()))
      const service = new FlowRuntimeService(repo, registry, adapters)
      const def = makeDef(
        'flow_approval_branch',
        'Approval Branch Flow',
        [
          makeNode('t1', 'manual_trigger'),
          makeNode('ap', 'human_approval', { title: 'Check' }),
          makeNode('ok_node', 'agent', { prompt: 'ok' }),
          makeNode('rej_node', 'agent', { prompt: 'rej' })
        ],
        [
          { id: 'e1', sourceNodeId: 't1', sourcePortId: 'output', targetNodeId: 'ap', targetPortId: 'input', branch: 'normal' },
          { id: 'e2', sourceNodeId: 'ap', sourcePortId: 'approved', targetNodeId: 'ok_node', targetPortId: 'input', branch: 'normal' },
          { id: 'e3', sourceNodeId: 'ap', sourcePortId: 'rejected', targetNodeId: 'rej_node', targetPortId: 'input', branch: 'normal' }
        ]
      )
      const { revision: _r, createdAt: _c, updatedAt: _u, ...draftInput } = def
      repo.create(draftInput)
      repo.publish('flow_approval_branch')
      const run = await service.run('flow_approval_branch', {})
      await new Promise((r) => setTimeout(r, 80))
      const waiting = repo.getRun(run.id)
      expect(waiting?.status).toBe('waiting_approval')

      await service.decide(run.id, 'ap', 'reject', 'needs edits')
      await new Promise((r) => setTimeout(r, 80))
      const resumed = repo.getRun(run.id)
      expect(resumed?.status).toBe('succeeded')
      expect(visited).toEqual(['rej_node'])
      service.shutdown()
      repo.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('generates Unicode CJK PDF output without ????? garbling and falls back to defaultWorkspace', async () => {
    const dir = makeTempDir('kun-wave4-flow-pdf-')
    try {
      const adapters = buildRuntimeFlowAdapters({
        model: { generate: async function* () {} } as never,
        defaultModel: 'test',
        defaultWorkspace: dir
      })
      const pdfAdapter = adapters.get('pdf_output')!
      const res = await pdfAdapter({
        run: { id: 'run_pdf', flowId: 'flow_pdf' } as never,
        definition: { id: 'flow_pdf', workspace: '' } as never,
        node: makeNode('out1', 'pdf_output', { path: 'report-zh.pdf', title: '监测日报' }),
        input: { text: '地铁保护区沉降监测数据正常，最大累计沉降 -1.25mm。' },
        signal: new AbortController().signal
      })
      expect(res.kind).toBe('output')
      if (res.kind !== 'output') throw new Error('expected output')
      const output = res.output as { path: string }
      const bytes = readFileSync(output.path)
      const text = bytes.toString('latin1')
      expect(text.startsWith('%PDF-1.4')).toBe(true)
      expect(text).toContain('/BaseFont /STSong-Light')
      expect(text).toContain('/Encoding /UniGB-UTF16-H')
      expect(text).not.toContain('?????')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('safely rolls back legacy schedule flows by pausing triggers without deleting flow/run history', () => {
    const dir = makeTempDir('kun-wave4-flow-rollback-')
    try {
      const repo = new FlowRepository(join(dir, 'flows.sqlite'))
      const adapters = new Map<string, FlowNodeAdapter>([
        ...buildCoreFlowAdapters(),
        ['agent', async () => ({ kind: 'output', output: {} })]
      ])
      const registry = buildFlowNodeRegistry({}, new Set(adapters.keys()))
      const service = new FlowRuntimeService(repo, registry, adapters)
      const task = {
        id: 'daily_1',
        title: 'Legacy Daily Brief',
        enabled: true,
        prompt: 'brief',
        workspaceRoot: dir,
        model: 'auto',
        reasoningEffort: 'medium',
        mode: 'agent',
        schedule: { kind: 'daily' as const, everyMinutes: 60, timeOfDay: '09:00', atTime: '' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastRunAt: '',
        nextRunAt: '2026-01-02T09:00:00.000Z',
        lastStatus: 'idle' as const,
        lastMessage: '',
        lastThreadId: ''
      }
      service.migrateLegacySchedules([task])
      expect(service.get('flow_schedule_daily_1')).toBeDefined()

      const rollback = service.rollbackLegacyScheduleMigration()
      expect(rollback.pausedFlowIds).toContain('flow_schedule_daily_1')
      // Flow record must still exist (history preserved), with trigger disabled.
      expect(service.get('flow_schedule_daily_1')).toBeDefined()
      expect(repo.getTriggerState('flow_schedule_daily_1', 'schedule')?.enabled).toBe(false)
      service.shutdown()
      repo.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('maps model-specific legal image sizes, normalizes OpenAI URLs, and blocks SSRF image downloads', async () => {
    expect(mapImageSize('3:4', '1K', undefined, 'gpt-image-1')).toBe('1024x1536')
    expect(mapImageSize('16:9', '1K', undefined, 'gpt-image-1')).toBe('1536x1024')
    expect(mapImageSize('3:4', '1K', undefined, 'dall-e-3')).toBe('1024x1792')
    expect(mapImageSize('3:4', '1K', undefined, 'dall-e-2')).toBe('1024x1024')

    expect(openaiImageEndpointUrl('https://api.example.com/v1', 'generations'))
      .toBe('https://api.example.com/v1/images/generations')
    expect(openaiImageEndpointUrl('https://api.example.com/v1/images/generations', 'generations'))
      .toBe('https://api.example.com/v1/images/generations')

    await expect(
      downloadRemoteGeneratedImage(
        'http://169.254.169.254/latest/meta-data/',
        new AbortController().signal,
        { timeoutMs: 1000 },
        'image/png'
      )
    ).rejects.toThrow(/refused/i)

    await expect(
      downloadRemoteGeneratedImage(
        'https://10.0.0.1/secret.png',
        new AbortController().signal,
        { timeoutMs: 1000 },
        'image/png'
      )
    ).rejects.toThrow(/refused/i)
  })
})
