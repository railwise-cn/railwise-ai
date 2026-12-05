import { describe, expect, it, vi } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { LocalToolHost, defaultLocalTools } from '../src/adapters/tool/local-tool-host.js'
import { buildRailwiseToolProviders } from '../src/adapters/tool/railwise-tool-provider.js'
import { buildAttachmentToolProviders } from '../src/adapters/tool/attachment-tool-provider.js'
import { modelCapabilitiesForModel } from '../src/loop/model-context-profile.js'
import type { ToolHostContext } from '../src/ports/tool-host.js'

function buildContext(overrides: Partial<ToolHostContext> = {}): ToolHostContext {
  return {
    threadId: 'thr_1',
    turnId: 'turn_1',
    workspace: '/tmp/ws',
    threadMode: 'agent',
    model: modelCapabilitiesForModel('deepseek-chat'),
    memoryPolicy: { enabled: false },
    delegationPolicy: { enabled: false },
    approvalPolicy: 'auto',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow',
    ...overrides
  }
}

describe('CapabilityRegistry', () => {
  it('preserves built-in tool names through the registry-backed host', async () => {
    const directHost = new LocalToolHost({ tools: defaultLocalTools })
    const registryHost = new LocalToolHost({
      registry: CapabilityRegistry.fromLocalTools(defaultLocalTools)
    })

    const directNames = (await directHost.listTools(buildContext())).map((tool) => tool.name).sort()
    const registryTools = await registryHost.listTools(buildContext())

    expect(registryTools.map((tool) => tool.name).sort()).toEqual(directNames)
    expect(registryTools.every((tool) => tool.providerId === 'builtin')).toBe(true)
    expect(registryTools.every((tool) => tool.providerKind === 'built-in')).toBe(true)
  })

  it('rejects duplicate tool names across providers', () => {
    const tool = LocalToolHost.defineTool({
      name: 'same',
      description: 'same',
      inputSchema: { type: 'object' },
      policy: 'auto',
      execute: async () => ({ output: {} })
    })

    expect(() => new CapabilityRegistry([
      { id: 'p1', kind: 'built-in', enabled: true, available: true, tools: [tool] },
      { id: 'p2', kind: 'web', enabled: true, available: true, tools: [tool] }
    ])).toThrow(/duplicate tool name/)
  })

  it('hides disabled providers and rejects execution before the provider is reached', async () => {
    let executed = false
    const tool = LocalToolHost.defineTool({
      name: 'web_fetch',
      description: 'fetch',
      inputSchema: { type: 'object' },
      policy: 'auto',
      execute: async () => {
        executed = true
        return { output: { ok: true } }
      }
    })
    const registry = new CapabilityRegistry([
      {
        id: 'web',
        kind: 'web',
        enabled: false,
        available: false,
        reason: 'disabled by config',
        tools: [tool]
      }
    ])
    const host = new LocalToolHost({ registry })

    expect(await host.listTools(buildContext())).toEqual([])
    await expect(
      host.execute(
        { callId: 'call_1', toolName: 'web_fetch', arguments: {} },
        buildContext()
      )
    ).rejects.toThrow(/not advertised/)
    expect(executed).toBe(false)
  })

  it.each(['remove', 'replace'] as const)('blocks a late approval after its connector tool is %s', async change => {
    const originalExecute = vi.fn(async () => ({ output: { ok: true } }))
    const replacementExecute = vi.fn(async () => ({ output: { ok: true } }))
    const tool = LocalToolHost.defineTool({
      name: 'dingtalk_complete_task', description: 'Complete one approved task',
      inputSchema: { type: 'object' }, policy: 'on-request', requireExplicitApproval: true,
      execute: originalExecute
    })
    const provider = { id: 'dingtalk', kind: 'skill' as const, enabled: true, available: true, tools: [tool] }
    const registry = new CapabilityRegistry([provider])
    const host = new LocalToolHost({ registry })
    let allow!: (decision: 'allow' | 'deny') => void
    let waiting!: () => void
    const approvalRequested = new Promise<void>(resolve => { waiting = resolve })
    const approvalDecision = new Promise<'allow' | 'deny'>(resolve => { allow = resolve })
    const recordExplicitApproval = vi.fn()
    const beginExecutionWork = vi.fn()
    const context = buildContext({
      awaitApproval: async () => { waiting(); return approvalDecision },
      recordExplicitApproval, beginExecutionWork
    })
    const result = host.execute({ callId: 'complete-once', providerId: 'dingtalk', toolName: tool.name, arguments: { taskId: 'todo-1' } }, context)
    await approvalRequested
    registry.replaceProvider('dingtalk', change === 'remove' ? undefined : { ...provider, tools: [{ ...tool, execute: replacementExecute }] })
    allow('allow')
    expect(await result).toMatchObject({ approved: true, item: { kind: 'tool_result', isError: true, output: { code: 'tool_catalog_changed' } } })
    expect(originalExecute).not.toHaveBeenCalled()
    expect(replacementExecute).not.toHaveBeenCalled()
    expect(recordExplicitApproval).not.toHaveBeenCalled()
    expect(beginExecutionWork).not.toHaveBeenCalled()
  })

  it('honors provider allow-lists before executing a tool', async () => {
    let executed = false
    const tool = LocalToolHost.defineTool({
      name: 'memory_create',
      description: 'remember',
      inputSchema: { type: 'object' },
      policy: 'auto',
      execute: async () => {
        executed = true
        return { output: { ok: true } }
      }
    })
    const host = new LocalToolHost({
      registry: new CapabilityRegistry([
        { id: 'memory', kind: 'memory', enabled: true, available: true, tools: [tool] }
      ])
    })

    const blocked = buildContext({ allowedProviderIds: ['builtin'] })
    expect(await host.listTools(blocked)).toEqual([])
    await expect(
      host.execute(
        { callId: 'call_1', toolName: 'memory_create', arguments: {} },
        blocked
      )
    ).rejects.toThrow(/not advertised/)
    expect(executed).toBe(false)
  })

  it('passes extended turn context to tool advertisement gates', async () => {
    const tool = LocalToolHost.defineTool({
      name: 'vision_tool',
      description: 'needs images',
      inputSchema: { type: 'object' },
      policy: 'auto',
      shouldAdvertise: (context) =>
        Boolean(context.model?.inputModalities.includes('image') && context.delegationPolicy?.enabled),
      execute: async () => ({ output: { ok: true } })
    })
    const host = new LocalToolHost({ tools: [tool] })

    expect(await host.listTools(buildContext())).toEqual([])
    const visible = await host.listTools(
      buildContext({
        model: {
          ...modelCapabilitiesForModel('vision-model'),
          inputModalities: ['text', 'image'],
          messageParts: ['text', 'image_url']
        },
        delegationPolicy: { enabled: true, maxParallel: 2 }
      })
    )
    expect(visible.map((entry) => entry.name)).toEqual(['vision_tool'])
  })

  it('hides duplicate railwise.* aliases from catalog schemas while keeping them executable on the host, and gates railwise tools off non-engineering turns', async () => {
    const fakeEngineering = {
      createAnalysis: vi.fn(({ projectId, datasetId }: { projectId: string; datasetId: string }) => ({
        id: `analysis_${projectId}_${datasetId}`
      })),
      validateDataset: vi.fn(),
      createChart: vi.fn(),
      previewReport: vi.fn()
    }
    const registry = new CapabilityRegistry(buildRailwiseToolProviders(fakeEngineering as never))
    const host = new LocalToolHost({ registry })

    const engineeringSpecs = await host.listTools(buildContext({ engineeringToolsActive: true }))
    const engineeringNames = engineeringSpecs.map((tool) => tool.name)
    expect(engineeringNames).toContain('monitoring_csv')
    expect(engineeringNames).toContain('survey_calculator')
    expect(engineeringNames.filter((name) => name.startsWith('railwise.'))).toEqual([])

    const nonEngineeringSpecs = await host.listTools(buildContext({ engineeringToolsActive: false }))
    expect(nonEngineeringSpecs).toEqual([])

    // Legacy railwise.* alias remains callable on the host even when hidden from
    // catalog schemas and when executionGrant.allowedToolNames only lists the
    // canonical tool name.
    const aliasResult = await host.execute(
      {
        callId: 'call_legacy_alias',
        toolName: 'railwise.monitoring_csv',
        arguments: { projectId: 'proj_1', datasetId: 'ds_1' }
      },
      buildContext({
        engineeringToolsActive: true,
        allowedToolNames: ['monitoring_csv']
      })
    )
    expect(aliasResult.item.kind).toBe('tool_result')
    expect(aliasResult.item.kind === 'tool_result' ? aliasResult.item.isError : true).toBe(false)
    expect(fakeEngineering.createAnalysis).toHaveBeenCalledOnce()
  })

  it('gates attachment retrieval tool schemas to turns with attachments while keeping handlers registered', async () => {
    const fakeStore = {
      listSections: vi.fn(async () => [{ id: 'sec_1' }]),
      searchSections: vi.fn(async () => []),
      readSection: vi.fn(async () => null)
    }
    const registry = new CapabilityRegistry(buildAttachmentToolProviders(fakeStore as never))
    const host = new LocalToolHost({ registry })

    const withoutAttachments = await host.listTools(buildContext({ hasAttachments: false }))
    expect(withoutAttachments).toEqual([])

    const withAttachments = await host.listTools(buildContext({ hasAttachments: true }))
    expect(withAttachments.map((tool) => tool.name).sort()).toEqual([
      'list_attachment_sections',
      'read_attachment_section',
      'search_attachment'
    ])
  })
})
