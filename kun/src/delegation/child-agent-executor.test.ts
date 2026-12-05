import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ExecutionGrant } from '../contracts/permissions.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import { createChildAgentExecutor, intersectChildExecutionScope } from './child-agent-executor.js'

const grant = (overrides: Partial<ExecutionGrant> = {}): ExecutionGrant => ({
  id: 'grant-parent', threadId: 'parent-thread', turnId: 'parent-turn', workspaceRoot: '/repo', allowedProviderIds: ['lark-cli'],
  workspaceTrust: 'full-access', agentTrust: 'workspace-write', approvalPolicy: 'on-request',
  sandboxMode: 'workspace-write', allowedToolNames: ['read', 'lark_list_tasks', 'lark_complete_task'],
  pathAllowlist: ['/repo'], networkAllowlist: ['*'], connectorScopes: ['task:task:read', 'task:task:write'],
  externalTargets: ['task-1'], workspaceRevision: 2, agentRevision: 3, revision: 2,
  idempotencyKey: 'parent-turn', issuedAt: '2026-11-10T00:00:00.000Z',
  expiresAt: '2026-11-10T01:00:00.000Z', ...overrides
})

describe('child execution scope inheritance', () => {
  it('inherits separate read/write ceilings and rejects connector identity changes', () => {
    const parent = grant({ readPathAllowlist: ['/repo'], writePathAllowlist: ['/repo/output'], taskPermissionId: 'permission', permissionDuration: 'task',
      connectorBackends: { 'lark-cli': 'lark-cli' }, connectorIdentityFingerprints: { 'lark-cli': 'a'.repeat(64) } })
    const current = { networkAllowlist: ['*'], connectorScopes: [], externalTargets: [],
      readPathAllowlist: ['/repo/source'], writePathAllowlist: ['/repo/output/child'],
      connectorBackends: { 'lark-cli': 'lark-cli' as const }, connectorIdentityFingerprints: { 'lark-cli': 'a'.repeat(64) } }
    expect(intersectChildExecutionScope(parent, '/repo', current)).toMatchObject({
      readPathAllowlist: ['/repo/source'], writePathAllowlist: ['/repo/output/child'], taskPermissionId: 'permission', permissionDuration: 'task'
    })
    expect(() => intersectChildExecutionScope(parent, '/repo', { ...current, connectorIdentityFingerprints: { 'lark-cli': 'b'.repeat(64) } })).toThrow(/identity changed/)
  })
  it('intersects parent and current provider permissions, paths, targets, and expiry', () => {
    const scope = intersectChildExecutionScope(grant(), '/repo/child', {
      allowedToolNames: ['read', 'lark_list_tasks', 'unrelated'],
      allowedProviderIds: ['lark-cli', 'unrelated'],
      pathAllowlist: ['/repo/child/docs'],
      networkAllowlist: ['https://open.feishu.cn'],
      connectorScopes: ['task:task:read', 'approval:task:write'],
      externalTargets: ['task-1', 'task-2'],
      expiresAt: '2026-11-10T00:30:00.000Z'
    })
    expect(scope).toEqual({
      allowedToolNames: ['read', 'lark_list_tasks'],
      allowedProviderIds: ['lark-cli'],
      pathAllowlist: ['/repo/child/docs'],
      networkAllowlist: ['https://open.feishu.cn'],
      connectorScopes: ['task:task:read'],
      externalTargets: ['task-1'],
      expiresAt: '2026-11-10T00:30:00.000Z'
    })
  })

  it('fails closed when current provider configuration is absent or the child path escapes its parent grant', () => {
    expect(intersectChildExecutionScope(grant(), '/repo/child').connectorScopes).toEqual([])
    expect(intersectChildExecutionScope(grant(), '/outside').pathAllowlist).toEqual([])
  })

  it('preserves an explicitly narrower inherited path when the child workspace is its parent', () => {
    expect(intersectChildExecutionScope(grant({ pathAllowlist: ['/repo/child/docs'] }), '/repo/child').pathAllowlist)
      .toEqual(['/repo/child/docs'])
  })

  it('keeps per-child stagingDirectory out of systemPrompt so sibling subagents share KV prefix cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-child-prefix-'))
    const workspace = join(root, 'workspace')
    const dataDir = join(root, 'data')
    await mkdir(workspace, { recursive: true })
    try {
      const seenRequests: ModelRequest[] = []
      const model: ModelClient = {
        provider: 'test',
        model: 'deepseek-flash',
        async *stream(request) {
          seenRequests.push(request)
          yield { kind: 'assistant_text_delta', text: 'child complete' }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      }
      const executor = createChildAgentExecutor({
        model,
        toolHost: new LocalToolHost({ tools: [] }),
        prefix: createImmutablePrefix({ systemPrompt: 'Shared parent system prompt.' }),
        dataDir,
        defaultModel: 'deepseek-flash'
      })
      const baseInput = {
        parentThreadId: 'parent_thr',
        parentTurnId: 'parent_turn',
        workspace,
        approvalPolicy: 'auto' as const,
        sandboxMode: 'workspace-write' as const,
        prompt: 'Analyze section A',
        signal: new AbortController().signal
      }
      await executor({ ...baseInput, childId: 'child_alpha' })
      await executor({ ...baseInput, childId: 'child_beta', prompt: 'Analyze section B' })

      expect(seenRequests).toHaveLength(2)
      // Identical systemPrompt across distinct child runs (no unique childId path!).
      expect(seenRequests[0]?.systemPrompt).toBe(seenRequests[1]?.systemPrompt)
      expect(seenRequests[0]?.systemPrompt).not.toContain('child_alpha')
      expect(seenRequests[0]?.systemPrompt).not.toContain('Child staging directory:')
      // Per-child stagingDirectory is delivered in the child's first user prompt instead.
      const firstUser0 = seenRequests[0]?.history.find((item) => item.kind === 'user_message')
      const firstUser1 = seenRequests[1]?.history.find((item) => item.kind === 'user_message')
      expect(firstUser0?.kind === 'user_message' ? firstUser0.text : '').toContain('Child staging directory:')
      expect(firstUser0?.kind === 'user_message' ? firstUser0.text : '').toContain('child_alpha')
      expect(firstUser1?.kind === 'user_message' ? firstUser1.text : '').toContain('child_beta')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
