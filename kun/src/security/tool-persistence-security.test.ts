import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { buildToolArgumentSummary, sanitizeRuntimeEventForPersistence, sanitizeToolResultOutput, sanitizeTurnItemForPersistence } from './tool-persistence-security.js'

describe('typed connector evidence persistence', () => {
  it('preserves delivery locator and account evidence while omitting message contents', () => {
    const output = sanitizeToolResultOutput('lark_mail_send', {
      ok: false, status: 'outcome_unknown', provider: 'lark', backend: 'lark-cli', accountFingerprint: 'a'.repeat(64), operation: 'send', target: 'test@example.com',
      verificationLocator: { messageId: 'mail-1', recipient: 'test@example.com', body: 'private body', arbitrary: 'private' },
      data: { body: 'private body' }
    })
    expect(output).toMatchObject({ target: 'test@example.com', backend: 'lark-cli', accountFingerprint: 'a'.repeat(64), verificationLocator: { messageId: 'mail-1', recipient: 'test@example.com' } })
    expect(JSON.stringify(output)).not.toContain('private')
  })
  it('shows the complete message and exact target at approval time', () => {
    const body = '经用户确认的工程内容'.repeat(200)
    const summary = buildToolArgumentSummary({ toolName: 'lark_mail_send', arguments: { recipient: 'test@example.com', subject: '报告', body } })
    expect(summary).toContain(body)
    expect(summary).toContain('External target: test@example.com')
    expect(summary).toContain(`Content SHA256: ${createHash('sha256').update(body).digest('hex')}`)
    const persisted = sanitizeTurnItemForPersistence({ id: 'delivery', kind: 'approval', turnId: 't', threadId: 'th', approvalId: 'a', toolName: 'lark_mail_send', summary } as never) as { summary: string }
    expect(persisted.summary).toBe(summary)
  })
  it('preserves the complete exact command approval, workspace, lifetime and hashes without truncation', () => {
    const command = `printf '${'c'.repeat(950)}'`, workspace = '/workspace/本地项目'
    const args = { command, ttl_seconds: 120, timeout_seconds: 30, idempotency_key: 'one-only' }
    const summary = buildToolArgumentSummary({ toolName: 'request_host_shell', arguments: args, workspace })
    expect(summary).toContain(`Command (JSON): ${JSON.stringify(command)}`)
    expect(summary).toContain(`Command SHA256: ${createHash('sha256').update(command).digest('hex')}`)
    expect(summary).toContain(`Request SHA256: ${createHash('sha256').update(JSON.stringify(args)).digest('hex')}`)
    expect(summary).toContain(`Workspace (JSON): ${JSON.stringify(workspace)}`)
    expect(summary).toContain('Lifetime seconds: 120')
    expect(summary).toContain('Timeout seconds: 30')
    expect(summary.length).toBeGreaterThan(1000)
    const persisted = sanitizeTurnItemForPersistence({ id: 'shell', kind: 'approval', turnId: 't', threadId: 'th', approvalId: 'a', toolName: 'request_host_shell', summary } as never) as { summary: string }
    expect(persisted.summary).toBe(summary)
  })
  it('shows the whole finite effect scope without truncating targets, including after persistence', () => {
    const effects = Array.from({ length: 8 }, (_, index) => ({ tool_name: 'lark_task_complete', target: `${index}${'a'.repeat(63)}` }))
    const summary = buildToolArgumentSummary({ toolName: 'confirm_external_effect_scope', arguments: { effects, expected_revision: 42, idempotency_key: 'private-key' } })
    expect(summary).toContain('Scope: Entire task is limited to these 8 actions')
    expect(summary).toContain(`Action 8: lark complete ${effects[7]!.target}`)
    expect(summary).not.toContain('...')
    expect(summary).not.toContain('private-key')
    const persisted = sanitizeTurnItemForPersistence({ id: 'scope', kind: 'approval', turnId: 't', threadId: 'th', approvalId: 'a', toolName: 'confirm_external_effect_scope', summary } as never) as { summary: string }
    expect(persisted.summary).toBe(summary)
  })

  it('preserves only bounded evidence metadata while redacting platform content', () => {
    const output = sanitizeToolResultOutput('lark_approval_approve', {
      ok: true, provider: 'lark', operation: 'approve', target: 'task-1', status: 'succeeded',
      evidence: { kind: 'external_operation', provider: 'lark', operation: 'approve', target: 'task-1', verified: true, verifiedAt: '2026-11-10T00:00:00.000Z', resultHash: 'a'.repeat(64), status: 'APPROVED', comment: 'private contents' },
      data: { form: 'private form', user_name: 'private name' }
    })
    expect(output).toMatchObject({ provider: 'lark', operation: 'approve', target: 'task-1', evidence: { kind: 'external_operation', target: 'task-1', verified: true, resultHash: 'a'.repeat(64) } })
    expect(JSON.stringify(output)).not.toContain('private')
    expect(sanitizeToolResultOutput('lark_arbitrary_custom', { evidence: { target: 'task-1' } })).toEqual({ evidence: { target: '<omitted>' } })
  })

  it('shows exact target in initial and persisted approval without exposing comment contents', () => {
    const summary = buildToolArgumentSummary({ toolName: 'lark_approval_approve', arguments: { taskId: 'task-1', instanceCode: 'ic-2', comment: 'private contents' } })
    expect(summary).toContain('External target: task-1')
    expect(summary).toContain('Approval instance: ic-2')
    expect(summary).not.toContain('private contents')
    const item = sanitizeTurnItemForPersistence({ id: 'i', kind: 'approval', turnId: 't', threadId: 'th', approvalId: 'a', toolName: 'lark_approval_approve', summary } as never) as { summary: string }
    expect(item.summary).toContain('External target: task-1')
    expect(item.summary).toContain('Action: approve')
  })

  it.each([
    ['dingtalk_approve', 'approve'], ['dingtalk_reject', 'reject'], ['dingtalk_transfer', 'transfer'],
    ['dingtalk_get_approval', 'detail'], ['dingtalk_get_approval_tasks', 'detail']
  ])('preserves exact DWS target and instance for %s in confirmation and history', (toolName, action) => {
    const args = { instanceId: 'synthetic-instance', ...(action !== 'detail' ? { taskId: '104969000001' } : {}),
      ...(action === 'transfer' ? { toUserId: 'test-recipient' } : {}), remark: 'private approval comment' }
    const summary = buildToolArgumentSummary({ toolName: toolName!, arguments: args })
    expect(summary).toContain('Provider: dingtalk')
    expect(summary).toContain(`Action: ${action}`)
    expect(summary).toContain(`External target: ${action === 'detail' ? 'synthetic-instance' : '104969000001'}`)
    if (action !== 'detail') expect(summary).toContain('Approval instance: synthetic-instance')
    if (action === 'transfer') expect(summary).toContain('Transfer recipient: test-recipient')
    expect(summary).not.toContain('private approval comment')
    const approval = sanitizeTurnItemForPersistence({ id: 'dws', kind: 'approval', turnId: 't', threadId: 'th', approvalId: 'a', toolName, summary } as never) as { summary: string }
    const event = sanitizeRuntimeEventForPersistence({ kind: 'approval_requested', threadId: 'th', turnId: 't', approvalId: 'a', toolName, summary } as never) as { summary: string }
    expect(approval.summary).toBe(summary)
    expect(event.summary).toBe(summary)
    const call = sanitizeTurnItemForPersistence({ id: 'call', kind: 'tool_call', toolName, arguments: args } as never) as { argumentSummary: string }
    expect(call.argumentSummary).toBe(summary)
  })

  it('keeps full bounded DWS transfer identifiers beyond the generic summary limit', () => {
    const instanceId = 'instance-' + 'a'.repeat(503), toUserId = 'user-' + 'b'.repeat(507)
    const summary = buildToolArgumentSummary({ toolName: 'dingtalk_transfer', arguments: { taskId: '104969000001', instanceId, toUserId, remark: 'private' } })
    expect(summary.length).toBeGreaterThan(1000)
    expect(summary).toContain(`Approval instance: ${instanceId}`)
    expect(summary).toContain(`Transfer recipient: ${toUserId}`)
    const persisted = sanitizeTurnItemForPersistence({ kind: 'approval', toolName: 'dingtalk_transfer', summary } as never) as { summary: string }
    expect(persisted.summary).toBe(summary)
    expect(persisted.summary).not.toContain('private')
  })

  it('preserves redacted bash commands, search queries, and sanitized URLs across persistence', () => {
    const bashCall = sanitizeTurnItemForPersistence({
      id: 'c1', kind: 'tool_call', turnId: 't', threadId: 'th', callId: 'call1', toolName: 'bash', toolKind: 'command_execution', role: 'assistant', status: 'running', createdAt: '2026-11-28T00:00:00Z',
      arguments: { command: 'python3 /Users/alice/run.py --token=top-secret https://www.railwise.cn/about?api_key=abc' }
    } as never) as { argumentSummary: string; arguments: Record<string, unknown> }
    expect(bashCall.arguments).toEqual({})
    expect(bashCall.argumentSummary).toContain('Command: python3 ~/run.py --token=[REDACTED] https://www.railwise.cn/about')
    expect(bashCall.argumentSummary).not.toContain('top-secret')
    expect(bashCall.argumentSummary).not.toContain('api_key=abc')

    const searchCall = sanitizeTurnItemForPersistence({
      id: 'c2', kind: 'tool_call', turnId: 't', threadId: 'th', callId: 'call2', toolName: 'web_search', toolKind: 'tool_call', role: 'assistant', status: 'running', createdAt: '2026-11-28T00:00:00Z',
      arguments: { query: '宁波睿威工程技术有限公司 官网' }
    } as never) as { argumentSummary: string }
    expect(searchCall.argumentSummary).toContain('Query: 宁波睿威工程技术有限公司 官网')

    const syntheticAuthPrefix = ['user', 'pass'].join(':')
    const fetchCall = sanitizeTurnItemForPersistence({
      id: 'c3', kind: 'tool_call', turnId: 't', threadId: 'th', callId: 'call3', toolName: 'web_fetch', toolKind: 'tool_call', role: 'assistant', status: 'running', createdAt: '2026-11-28T00:00:00Z',
      arguments: { url: `https://${syntheticAuthPrefix}@www.railwise.cn/products?token=hidden` }
    } as never) as { argumentSummary: string }
    expect(fetchCall.argumentSummary).toContain('URL: https://www.railwise.cn/products')
    expect(fetchCall.argumentSummary).not.toContain('pass')
    expect(fetchCall.argumentSummary).not.toContain('hidden')
  })
})
