import { describe, expect, it, vi } from 'vitest'
import { emptyUsageSnapshot, type UsageSnapshot } from '../../contracts/usage.js'
import type { ServerRuntime } from './server-runtime.js'
import { usageJsonResponse } from './usage.js'

function makeUsage(promptTokens: number, completionTokens: number): UsageSnapshot {
  return {
    ...emptyUsageSnapshot(),
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    turns: 1
  }
}

function makeMockRuntime(params: {
  threads: Array<{
    id: string
    model?: string
    updatedAt?: string
    turns?: Array<{ id: string; model?: string }>
  }>
  indexedRecords?: Array<{
    threadId: string
    model?: string
    completedAt: string
    usage: UsageSnapshot
  }>
  runtimeModel?: string
  runtimeContextWindowTokens?: number
}): ServerRuntime {
  const byId = new Map(params.threads.map((t) => [t.id, t]))
  return {
    threadService: {
      list: vi.fn(async () =>
        params.threads.map((t) => ({
          id: t.id,
          title: t.id,
          model: t.model,
          updatedAt: t.updatedAt ?? '2026-12-09T10:00:00.000Z'
        }))
      ),
      get: vi.fn(async (id: string) => {
        const found = byId.get(id)
        if (!found) return null
        return {
          id: found.id,
          title: found.id,
          model: found.model,
          updatedAt: found.updatedAt ?? '2026-12-09T10:00:00.000Z',
          turns: found.turns ?? []
        }
      })
    },
    usageService: {
      total: vi.fn(() => emptyUsageSnapshot()),
      forThread: vi.fn(() => emptyUsageSnapshot())
    },
    sessionStore: {
      loadUsageRecords: vi.fn(async ({ threadId }: { threadId?: string } = {}) =>
        (params.indexedRecords ?? []).filter((r) => !threadId || r.threadId === threadId)
      ),
      loadLatestUsageSnapshots: vi.fn(async () => []),
      loadEventsSince: vi.fn(async () => [])
    },
    nowIso: () => '2026-12-09T12:00:00.000Z',
    info: () =>
      ({
        host: '127.0.0.1',
        port: 0,
        dataDir: '/tmp/kun',
        model: params.runtimeModel ?? 'deepseek-v4-flash',
        startedAt: '2026-12-09T00:00:00.000Z',
        capabilities: {
          model: {
            id: params.runtimeModel ?? 'deepseek-v4-flash',
            inputModalities: ['text'],
            outputModalities: ['text'],
            supportsToolCalling: true,
            ...(params.runtimeContextWindowTokens !== undefined
              ? { contextWindowTokens: params.runtimeContextWindowTokens }
              : {}),
            messageParts: ['text']
          }
        }
      }) as unknown as ReturnType<ServerRuntime['info']>
  } as unknown as ServerRuntime
}

describe('GET /v1/usage?group_by=thread context_window_tokens telemetry', () => {
  it('emits context_window_tokens derived from the thread active model', async () => {
    const runtime = makeMockRuntime({
      threads: [
        { id: 'thr-claude', model: 'claude-3-7-sonnet' },
        { id: 'thr-deepseek', model: 'deepseek-v4-flash' }
      ],
      indexedRecords: [
        {
          threadId: 'thr-claude',
          model: 'claude-3-7-sonnet',
          completedAt: '2026-12-09T10:00:00.000Z',
          usage: makeUsage(40_000, 1_500)
        },
        {
          threadId: 'thr-deepseek',
          model: 'deepseek-v4-flash',
          completedAt: '2026-12-09T10:05:00.000Z',
          usage: makeUsage(120_000, 3_000)
        }
      ],
      runtimeModel: 'deepseek-v4-flash',
      runtimeContextWindowTokens: 1_000_000
    })

    const res = await usageJsonResponse(
      new Request('http://127.0.0.1/v1/usage?group_by=thread'),
      runtime
    )
    expect(res.status).toBe(200)
    const body = JSON.parse(res.body) as {
      group_by: string
      buckets: Array<{ thread_id: string; last_prompt_tokens?: number; context_window_tokens?: number }>
    }
    expect(body.group_by).toBe('thread')
    const claudeBucket = body.buckets.find((b) => b.thread_id === 'thr-claude')
    const deepseekBucket = body.buckets.find((b) => b.thread_id === 'thr-deepseek')
    expect(claudeBucket).toMatchObject({
      thread_id: 'thr-claude',
      last_prompt_tokens: 40_000,
      context_window_tokens: 200_000
    })
    expect(deepseekBucket).toMatchObject({
      thread_id: 'thr-deepseek',
      last_prompt_tokens: 120_000,
      context_window_tokens: 1_000_000
    })
  })

  it('uses latest active turn model when a thread switches models across turns', async () => {
    const runtime = makeMockRuntime({
      threads: [{ id: 'thr-switch', model: 'gpt-4o' }],
      indexedRecords: [
        {
          threadId: 'thr-switch',
          model: 'gpt-4o',
          completedAt: '2026-12-09T10:00:00.000Z',
          usage: makeUsage(10_000, 500)
        },
        {
          threadId: 'thr-switch',
          model: 'gemini-2.5-pro',
          completedAt: '2026-12-09T10:10:00.000Z',
          usage: makeUsage(25_000, 1_000)
        }
      ],
      runtimeModel: 'gpt-4o',
      runtimeContextWindowTokens: 128_000
    })

    const res = await usageJsonResponse(
      new Request('http://127.0.0.1/v1/usage?group_by=thread&thread_id=thr-switch'),
      runtime
    )
    const body = JSON.parse(res.body) as {
      buckets: Array<{ thread_id: string; last_prompt_tokens?: number; context_window_tokens?: number }>
    }
    expect(body.buckets).toHaveLength(1)
    expect(body.buckets[0]).toMatchObject({
      thread_id: 'thr-switch',
      last_prompt_tokens: 25_000,
      context_window_tokens: 1_000_000
    })
  })

  it('respects custom configured runtime contextWindowTokens and falls back cleanly for legacy model-less records', async () => {
    const runtime = makeMockRuntime({
      threads: [
        { id: 'thr-custom', model: 'my-private-model' },
        { id: 'thr-legacy' },
        { id: 'thr-unknown', model: 'unregistered-other-model' }
      ],
      indexedRecords: [
        {
          threadId: 'thr-custom',
          model: 'my-private-model',
          completedAt: '2026-12-09T10:00:00.000Z',
          usage: makeUsage(8_000, 400)
        },
        {
          threadId: 'thr-legacy',
          completedAt: '2026-12-09T10:01:00.000Z',
          usage: makeUsage(5_000, 200)
        },
        {
          threadId: 'thr-unknown',
          model: 'unregistered-other-model',
          completedAt: '2026-12-09T10:02:00.000Z',
          usage: makeUsage(3_000, 100)
        }
      ],
      runtimeModel: 'my-private-model',
      runtimeContextWindowTokens: 65_536
    })

    const res = await usageJsonResponse(
      new Request('http://127.0.0.1/v1/usage?group_by=thread'),
      runtime
    )
    const body = JSON.parse(res.body) as {
      buckets: Array<{ thread_id: string; context_window_tokens?: number }>
    }
    expect(body.buckets.find((b) => b.thread_id === 'thr-custom')?.context_window_tokens).toBe(65_536)
    expect(body.buckets.find((b) => b.thread_id === 'thr-legacy')?.context_window_tokens).toBe(65_536)
    expect(body.buckets.find((b) => b.thread_id === 'thr-unknown')?.context_window_tokens).toBeUndefined()
  })
})
