import { describe, expect, it } from 'vitest'
import { mcpServerSavePayloadSchema, runtimeRequestPayloadSchema } from './app-ipc-schemas'

describe('v0.7.2 knowledge runtime IPC & MCP preset schemas', () => {
  it('allows /v1/knowledge/standards, /v1/knowledge/search, and /v1/knowledge/verify-citations', () => {
    expect(runtimeRequestPayloadSchema.safeParse({
      path: '/v1/knowledge/standards',
      method: 'GET'
    }).success).toBe(true)

    expect(runtimeRequestPayloadSchema.safeParse({
      path: '/v1/knowledge/catalog?domain=engineering&offset=0&limit=24&category=%E5%B7%A5%E7%A8%8B%E7%9B%91%E6%B5%8B%E5%8F%82%E8%80%83%E5%BA%93&onlyReviewed=true',
      method: 'GET'
    }).success).toBe(true)

    expect(runtimeRequestPayloadSchema.safeParse({
      path: '/v1/knowledge/search?q=JGJ120&limit=6&domain=engineering&onlyReviewed=false',
      method: 'GET'
    }).success).toBe(true)

    expect(runtimeRequestPayloadSchema.safeParse({
      path: '/v1/knowledge/verify-citations',
      method: 'POST',
      body: JSON.stringify({ text: 'GB 50026-2007', checkPublicKb: false })
    }).success).toBe(true)

    expect(runtimeRequestPayloadSchema.safeParse({
      path: '/v1/knowledge/standards',
      method: 'DELETE'
    }).success).toBe(false)
  })

  it('accepts railwise-kb-readonly managedPreset in mcpServerSavePayloadSchema', () => {
    const parsed = mcpServerSavePayloadSchema.safeParse({
      config: {
        id: 'railwise-kb-server',
        name: 'RailWise 官方工程知识库',
        scope: 'global',
        transport: 'http',
        url: 'https://kb.railwise.cn/api/mcp',
        timeoutMs: 30_000,
        source: 'managed-tool',
        managedPreset: 'railwise-kb-readonly',
        toolPolicy: { '*': 'deny', search_docs: 'allow' },
        readOnlyTools: ['search_docs'],
        enabled: false
      },
      expectedRevision: 0,
      idempotencyKey: 'kb-init-1'
    })
    expect(parsed.success).toBe(true)
  })
})
