import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeepseekCompatModelClient, selectRetainedToolImageResultIds } from './deepseek-compat-model-client.js'
import { estimateDeepseekCacheSavings, estimateDeepseekCost } from './deepseek-pricing.js'
import { resolveModelContextProfile } from '../../loop/model-context-profile.js'
import { applyRequestHistoryHygiene } from '../../loop/request-history-hygiene.js'
import { persistToolResultImage } from '../../services/tool-result-image-store.js'
import type { TurnItem } from '../../contracts/items.js'

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kun-v41-1214-'))
  tempDirs.push(dir)
  return dir
}

function toolPair(index: number, imageRef?: Awaited<ReturnType<typeof persistToolResultImage>>): TurnItem[] {
  const now = '2026-12-15T00:00:00.000Z'
  return [
    {
      id: `tc_${index}`,
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: now,
      kind: 'tool_call',
      callId: `call_${index}`,
      toolName: 'cua_get_window_state',
      toolKind: 'tool_call',
      arguments: { pid: 100 + index }
    },
    {
      id: `tr_${index}`,
      turnId: 'turn_1',
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: now,
      kind: 'tool_result',
      callId: `call_${index}`,
      toolName: 'cua_get_window_state',
      toolKind: 'tool_call',
      output: { ok: true, step: index },
      ...(imageRef ? { images: [imageRef] } : {}),
      isError: false
    }
  ]
}

describe('DeepSeek-V4.1-Flash-1214 & multimodal tool_result pipeline', () => {
  it('recognizes deepseek-flash-1214 for vision profile and pricing', () => {
    const profile = resolveModelContextProfile('deepseek-flash-1214')
    expect(profile?.canonicalModel).toBe('deepseek-flash')
    expect(profile?.contextWindowTokens).toBe(1_000_000)
    expect(profile?.maxOutputTokens).toBe(384_000)
    expect(profile?.inputModalities).toContain('image')
    expect(profile?.messageParts).toContain('image_url')

    const offPeak = new Date('2026-12-15T15:00:00Z')
    const cost = estimateDeepseekCost({
      model: 'deepseek-flash-1214',
      cacheHitTokens: 500_000,
      cacheMissTokens: 500_000,
      outputTokens: 100_000,
      at: offPeak
    })
    const savings = estimateDeepseekCacheSavings({
      model: 'deepseek-flash-1214',
      cacheHitTokens: 500_000,
      at: offPeak
    })
    expect(cost).not.toBeNull()
    expect(cost!.costCny).toBeCloseTo(0.01 + 0.5 + 0.4, 6)
    expect(savings!.costCny).toBeCloseTo(0.49, 6)
  })

  it('sends multimodal image_url blocks in tool messages for vision models and falls back on 400 relays', async () => {
    const dir = makeTempDir()
    const img = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_1',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
    })
    const seenBodies: Array<Record<string, unknown>> = []
    let attempt = 0
    const client = new DeepseekCompatModelClient({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'test-key',
      model: 'deepseek-flash-1214',
      nonStreaming: true,
      fetchImpl: async (_url, init) => {
        attempt += 1
        seenBodies.push(JSON.parse(String(init?.body ?? '{}')))
        if (attempt === 1) {
          return new Response('tool message content must be string', { status: 400 })
        }
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-1',
            model: 'deepseek-flash-1214',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'I see the window.' } }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const chunks = []
    for await (const chunk of client.stream({
      threadId: 'thr_1',
      turnId: 'turn_1',
      model: 'deepseek-flash-1214',
      prefix: [],
      history: [
        {
          id: 'u1',
          turnId: 'turn_1',
          threadId: 'thr_1',
          role: 'user',
          status: 'completed',
          createdAt: '2026-12-15T00:00:00.000Z',
          kind: 'user_message',
          text: 'Inspect window'
        },
        ...toolPair(1, img)
      ],
      tools: [],
      abortSignal: new AbortController().signal
    })) {
      chunks.push(chunk)
    }

    expect(seenBodies).toHaveLength(2)
    // First attempt: native multimodal role=tool array content + thinking enabled for 1214
    expect(seenBodies[0]!.thinking).toEqual({ type: 'enabled' })
    const firstMessages = seenBodies[0]!.messages as Array<Record<string, unknown>>
    const firstTool = firstMessages.find((m) => m.role === 'tool')
    expect(Array.isArray(firstTool?.content)).toBe(true)
    expect((firstTool!.content as Array<{ type: string }>).some((p) => p.type === 'image_url')).toBe(true)

    // Second attempt: relay fallback flattens tool message to string and appends user visual bridge
    const retryMessages = seenBodies[1]!.messages as Array<Record<string, unknown>>
    const retryTool = retryMessages.find((m) => m.role === 'tool')
    expect(typeof retryTool?.content).toBe('string')
    const bridgeUser = retryMessages[retryMessages.length - 1]
    expect(bridgeUser?.role).toBe('user')
    expect(Array.isArray(bridgeUser?.content)).toBe(true)
    expect((bridgeUser!.content as Array<{ type: string }>).some((p) => p.type === 'image_url')).toBe(true)
    expect(chunks.some((c) => c.kind === 'assistant_text_delta' && c.text.includes('I see the window.'))).toBe(true)
  })

  it('serializes tool result images cleanly for Anthropic Messages and Responses endpoints', async () => {
    const dir = makeTempDir()
    const img = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_1',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
    })
    const history: TurnItem[] = [
      {
        id: 'u1',
        turnId: 'turn_1',
        threadId: 'thr_1',
        role: 'user',
        status: 'completed',
        createdAt: '2026-12-15T00:00:00.000Z',
        kind: 'user_message',
        text: 'Inspect window'
      },
      ...toolPair(1, img)
    ]

    let anthropicBody: Record<string, unknown> = {}
    const anthropicClient = new DeepseekCompatModelClient({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude-sonnet-4',
      endpointFormat: 'messages',
      nonStreaming: true,
      fetchImpl: async (_url, init) => {
        anthropicBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })
    for await (const _chunk of anthropicClient.stream({
      threadId: 'thr_1',
      turnId: 'turn_1',
      model: 'claude-sonnet-4',
      prefix: [],
      history,
      tools: [],
      abortSignal: new AbortController().signal
    })) { /* drain */ }
    const msgs = anthropicBody.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>
    const toolResultBlock = msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result')
    expect(Array.isArray(toolResultBlock?.content)).toBe(true)
    expect((toolResultBlock!.content as Array<{ type: string }>).some((b) => b.type === 'image')).toBe(true)

    let responsesBody: Record<string, unknown> = {}
    const responsesClient = new DeepseekCompatModelClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'k',
      model: 'gpt-4o',
      endpointFormat: 'responses',
      nonStreaming: true,
      fetchImpl: async (_url, init) => {
        responsesBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({ id: 'resp_1', status: 'completed', output_text: 'ok', output: [] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })
    for await (const _chunk of responsesClient.stream({
      threadId: 'thr_1',
      turnId: 'turn_1',
      model: 'gpt-4o',
      prefix: [],
      history,
      tools: [],
      abortSignal: new AbortController().signal
    })) { /* drain */ }
    const input = responsesBody.input as Array<Record<string, unknown>>
    expect(input.some((entry) => entry.type === 'function_call_output')).toBe(true)
    const userImgItem = input.find(
      (entry) =>
        entry.role === 'user' &&
        Array.isArray(entry.content) &&
        (entry.content as Array<{ type: string }>).some((part) => part.type === 'input_image')
    )
    expect(userImgItem).toBeDefined()
  })

  it('omits screenshots gracefully for text-only models with a DeepSeek V4.1 Flash hint', async () => {
    const dir = makeTempDir()
    const img = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_1',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
    })
    let seenBody: Record<string, unknown> = {}
    const client = new DeepseekCompatModelClient({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-v4-pro',
      nonStreaming: true,
      fetchImpl: async (_url, init) => {
        seenBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-2',
            model: 'deepseek-v4-pro',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })
    for await (const _chunk of client.stream({
      threadId: 'thr_1',
      turnId: 'turn_1',
      model: 'deepseek-v4-pro',
      prefix: [],
      history: [
        {
          id: 'u1',
          turnId: 'turn_1',
          threadId: 'thr_1',
          role: 'user',
          status: 'completed',
          createdAt: '2026-12-15T00:00:00.000Z',
          kind: 'user_message',
          text: 'Inspect'
        },
        ...toolPair(1, img)
      ],
      tools: [],
      abortSignal: new AbortController().signal
    })) { /* drain */ }
    const toolMsg = (seenBody.messages as Array<{ role: string; content: unknown }>).find((m) => m.role === 'tool')
    expect(typeof toolMsg?.content).toBe('string')
    expect(String(toolMsg?.content)).toContain('deepseek-flash')
  })

  it('enforces epochal screenshot retention to preserve KV prefix cache within watermark and prune once exceeded', async () => {
    const dir = makeTempDir()
    const img = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_1',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
    })
    // 6 screenshots <= default watermark (6): untouched for 100% KV cache stability
    const withinEpoch: TurnItem[] = []
    for (let i = 1; i <= 6; i += 1) withinEpoch.push(...toolPair(i, img))
    const untouched = applyRequestHistoryHygiene(withinEpoch)
    expect(untouched).toBe(withinEpoch)

    // 7 screenshots > watermark (6): prunes once down to latest 2 screenshots
    const exceeded: TurnItem[] = [...withinEpoch, ...toolPair(7, img)]
    const pruned = applyRequestHistoryHygiene(exceeded)
    const results = pruned.filter((item): item is Extract<TurnItem, { kind: 'tool_result' }> => item.kind === 'tool_result')
    expect(results).toHaveLength(7)
    for (let i = 0; i < 5; i += 1) {
      expect(results[i]!.images).toBeUndefined()
      expect(JSON.stringify(results[i]!.output)).toContain('omittedScreenshots')
    }
    expect(results[5]!.images).toHaveLength(1)
    expect(results[6]!.images).toHaveLength(1)
  })

  it('retains at most one screenshot from prior turns and prunes current-turn screenshots in cache-friendly buckets', async () => {
    const dir = makeTempDir()
    const img = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_1',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
    })
    const makeImgResult = (id: string, turnId: string): TurnItem => ({
      id,
      turnId,
      threadId: 'thr_1',
      role: 'tool',
      status: 'completed',
      createdAt: '2026-12-16T00:00:00.000Z',
      kind: 'tool_result',
      callId: `call_${id}`,
      toolName: 'cua_get_window_state',
      toolKind: 'tool_call',
      isError: false,
      output: { ok: true },
      images: [img!]
    })

    const items: TurnItem[] = [
      makeImgResult('old_1', 'turn_prev_1'),
      makeImgResult('old_2', 'turn_prev_1'),
      makeImgResult('old_3', 'turn_prev_2'),
      ...Array.from({ length: 10 }, (_, idx) => makeImgResult(`cur_${idx + 1}`, 'turn_now'))
    ]
    const retained = selectRetainedToolImageResultIds(items, 'turn_now')
    // Only the latest prior-turn screenshot (`old_3`) is retained
    expect(retained.has('old_1')).toBe(false)
    expect(retained.has('old_2')).toBe(false)
    expect(retained.has('old_3')).toBe(true)
    // Current turn (10 images > 8) drops the oldest bucket of 4 (`cur_1`..`cur_4`) and retains `cur_5`..`cur_10`
    for (let i = 1; i <= 4; i += 1) expect(retained.has(`cur_${i}`)).toBe(false)
    for (let i = 5; i <= 10; i += 1) expect(retained.has(`cur_${i}`)).toBe(true)
  })

  it('fails fast with invalid_api_key when DeepSeek API key is missing and probes HTTP 401 on ECONNRESET', async () => {
    const fetchMissing = vi.fn<typeof fetch>()
    const emptyKeyClient = new DeepseekCompatModelClient({
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-flash',
      fetchImpl: fetchMissing
    })
    const missingChunks: Array<{ kind: string; code?: string; message?: string }> = []
    for await (const chunk of emptyKeyClient.stream({
      threadId: 'thr_1',
      turnId: 'turn_1',
      model: 'deepseek-flash',
      prefix: [],
      history: [],
      tools: [],
      abortSignal: new AbortController().signal
    })) {
      missingChunks.push(chunk as { kind: string; code?: string; message?: string })
    }
    expect(fetchMissing).not.toHaveBeenCalled()
    expect(missingChunks[0]).toMatchObject({ kind: 'error', code: 'invalid_api_key' })

    const fetchResetThen401 = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes('/models')) {
        return new Response(JSON.stringify({ error: { message: 'Authentication Fails' } }), { status: 401 })
      }
      const err = new TypeError('fetch failed') as TypeError & { cause?: unknown }
      err.cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      throw err
    })
    const badKeyClient = new DeepseekCompatModelClient({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-invalid',
      model: 'deepseek-flash',
      fetchImpl: fetchResetThen401
    })
    const resetChunks: Array<{ kind: string; code?: string; message?: string }> = []
    for await (const chunk of badKeyClient.stream({
      threadId: 'thr_1',
      turnId: 'turn_2',
      model: 'deepseek-flash',
      prefix: [],
      history: [],
      tools: [],
      abortSignal: new AbortController().signal
    })) {
      resetChunks.push(chunk as { kind: string; code?: string; message?: string })
    }
    expect(resetChunks[0]).toMatchObject({ kind: 'error', code: 'http_401' })
  })
})
