import { describe, expect, it } from 'vitest'
import { CapabilityRegistry, PLAN_MODE_ALLOWED_TOOL_NAMES } from './capability-registry.js'
import { resolvePlanModeToolSpecs } from '../../loop/agent-loop.js'
import { KUN_SYSTEM_PROMPT } from '../../prompt/kun-system-prompt.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import type { LocalTool } from './local-tool-host.js'

const context = (sandboxMode: ToolHostContext['sandboxMode']): ToolHostContext => ({
  threadId: 'thread', turnId: 'turn', workspace: '/workspace', sandboxMode,
  approvalPolicy: 'on-request', abortSignal: new AbortController().signal,
  awaitApproval: async () => 'deny'
})

const bash: LocalTool = {
  name: 'bash', description: 'host shell', inputSchema: {}, toolKind: 'command_execution', policy: 'on-request',
  execute: async () => ({ output: '' })
}

describe('CapabilityRegistry sandbox advertisement', () => {
  it('does not advertise or resolve host shell in workspace-write', () => {
    const registry = CapabilityRegistry.fromLocalTools([bash])
    expect(registry.listTools(context('workspace-write'))).toEqual([])
    expect(() => registry.resolveTool('bash', context('workspace-write'))).toThrow(/active sandbox/)
  })

  it('honors the immutable execution grant allow-list', () => {
    const registry = CapabilityRegistry.fromLocalTools([bash])
    const scoped = {
      ...context('danger-full-access'),
      executionGrant: {
        id: 'grant', threadId: 'thread', turnId: 'turn', agentTrust: 'full-access' as const,
        workspaceRevision: 1, agentRevision: 0, idempotencyKey: 'grant:turn', pathAllowlist: ['/workspace'], networkAllowlist: [], connectorScopes: [],
        workspaceRoot: '/workspace', workspaceTrust: 'full-access' as const,
        approvalPolicy: 'on-request' as const, sandboxMode: 'danger-full-access' as const,
        allowedToolNames: ['read'], externalTargets: [], revision: 3, issuedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    expect(registry.listTools(scoped)).toEqual([])
    expect(() => registry.resolveTool('bash', scoped)).toThrow(/active tool policy/)
  })

  it('does not advertise tools when the grant is for another workspace', () => {
    const registry = CapabilityRegistry.fromLocalTools([bash])
    const scoped = {
      ...context('danger-full-access'),
      executionGrant: {
        id: 'grant', threadId: 'thread', turnId: 'turn', agentTrust: 'full-access' as const,
        workspaceRevision: 1, agentRevision: 0, idempotencyKey: 'grant:turn', pathAllowlist: ['/workspace'], networkAllowlist: [], connectorScopes: [],
        workspaceRoot: '/other', workspaceTrust: 'full-access' as const,
        approvalPolicy: 'on-request' as const, sandboxMode: 'danger-full-access' as const,
        externalTargets: [], revision: 1, issuedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    expect(registry.listTools(scoped)).toEqual([])
  })

  it('exposes federated knowledge tools in Plan mode and documents citation discipline in Kun system prompt', () => {
    const kbTools = ['kb_search', 'kb_read_public_doc', 'kb_verify_citations', 'kb_list_offline_standards']
    for (const name of kbTools) {
      expect(PLAN_MODE_ALLOWED_TOOL_NAMES.has(name)).toBe(true)
    }
    const step0 = resolvePlanModeToolSpecs(
      [
        { name: 'create_plan', description: 'plan', inputSchema: {} },
        { name: 'write', description: 'write', inputSchema: {} },
        ...kbTools.map((name) => ({ name, description: name, inputSchema: {} }))
      ],
      { planTurnActive: true, createPlanSatisfied: false, stepIndex: 0 }
    ).map((t) => t.name)
    expect(step0).toEqual(expect.arrayContaining(['create_plan', ...kbTools]))
    expect(step0).not.toContain('write')
    expect(KUN_SYSTEM_PROMPT).toContain('kb_search')
    expect(KUN_SYSTEM_PROMPT).toContain('kb_verify_citations')
  })
})
