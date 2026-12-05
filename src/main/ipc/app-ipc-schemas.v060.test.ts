import { describe, expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

describe('v0.6.0 Wave 1 runtime IPC allow-list coverage', () => {
  it.each([
    { path: '/v1/threads/th_123/session-approvals', method: 'GET' as const },
    { path: '/v1/threads/th_123/session-approvals', method: 'POST' as const },
    { path: '/v1/engineering/projects/proj_123', method: 'DELETE' as const },
    { path: '/v1/engineering/datasets/ds_123/remap', method: 'POST' as const },
    { path: '/v1/engineering/projects/proj_123/hsr-special-analysis', method: 'POST' as const },
    { path: '/v1/connectors/dingtalk/configure', method: 'POST' as const },
    { path: '/v1/connectors/dingtalk/oauth/start', method: 'POST' as const },
    { path: '/v1/connectors/dingtalk/oauth/complete', method: 'POST' as const },
    { path: '/v1/connectors/dingtalk/workflow/authorize', method: 'POST' as const },
    { path: '/v1/connectors/dingtalk/refresh', method: 'POST' as const }
  ])('permits live endpoint $method $path', (payload) => {
    expect(runtimeRequestPayloadSchema.safeParse(payload).success).toBe(true)
  })
})
