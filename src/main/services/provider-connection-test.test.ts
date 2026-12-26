import { afterEach, describe, expect, it, vi } from 'vitest'
import { isBlockedConnectionTestHost, testModelProviderConnection } from './provider-connection-test'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('testModelProviderConnection', () => {
  it('rejects empty, malformed, non-HTTP, and credential-embedded URLs', async () => {
    const embeddedCredUrl = new URL('https://api.openai.com/v1')
    embeddedCredUrl.username = 'demo'
    embeddedCredUrl.password = 'sample'
    for (const baseUrl of ['', 'not-a-url', 'file:///etc/passwd', 'ftp://example.com', embeddedCredUrl.toString()]) {
      const result = await testModelProviderConnection({ baseUrl })
      expect(result).toMatchObject({ ok: false, code: 'invalid_url' })
    }
  })

  it('blocks cloud metadata and link-local hosts to prevent SSRF while allowing localhost', () => {
    expect(isBlockedConnectionTestHost('169.254.169.254')).toBe(true)
    expect(isBlockedConnectionTestHost('169.254.1.2')).toBe(true)
    expect(isBlockedConnectionTestHost('100.100.100.200')).toBe(true)
    expect(isBlockedConnectionTestHost('metadata.google.internal')).toBe(true)
    expect(isBlockedConnectionTestHost('fe80::1')).toBe(true)
    expect(isBlockedConnectionTestHost('::ffff:a9fe:a9fe')).toBe(true)
    expect(isBlockedConnectionTestHost('0.0.0.0')).toBe(true)

    expect(isBlockedConnectionTestHost('127.0.0.1')).toBe(false)
    expect(isBlockedConnectionTestHost('localhost')).toBe(false)
    expect(isBlockedConnectionTestHost('::1')).toBe(false)
    expect(isBlockedConnectionTestHost('api.openai.com')).toBe(false)
  })

  it('refuses SSRF URLs and SSRF redirects without contacting blocked hosts', async () => {
    const fetchMock = vi.fn(async () => new Response('', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' }
    }))
    vi.stubGlobal('fetch', fetchMock)

    const direct = await testModelProviderConnection({ baseUrl: 'http://169.254.169.254/v1' })
    expect(direct).toMatchObject({ ok: false, code: 'invalid_url' })
    expect(fetchMock).not.toHaveBeenCalled()

    const redirected = await testModelProviderConnection({ baseUrl: 'https://redirect.example/v1' })
    expect(redirected).toMatchObject({ ok: false, code: 'invalid_url' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('probes OpenAI-compatible /models, allows localhost Ollama, and caps discovered models at 40', async () => {
    const models = Array.from({ length: 55 }, (_, index) => ({ id: `model-${index + 1}` }))
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: models }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await testModelProviderConnection({
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiFormat: 'chat_completions'
    })

    expect(result).toMatchObject({
      ok: true,
      status: 200,
      code: 'ok'
    })
    expect(result.models).toHaveLength(40)
    expect(result.models?.[0]).toBe('model-1')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:11434/v1/models',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual'
      })
    )
  })

  it('probes Anthropic messages providers at /v1/models with x-api-key and anthropic-version headers', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'claude-sonnet-4-6' }, { id: 'claude-opus-4-6' }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await testModelProviderConnection({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      apiFormat: 'messages'
    })

    expect(result).toMatchObject({
      ok: true,
      status: 200,
      code: 'ok',
      models: ['claude-sonnet-4-6', 'claude-opus-4-6']
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.anthropic.com/v1/models')
    expect(init.headers).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': '2023-06-01'
    })
  })

  it('performs a lightweight MiniMax image probe without triggering image generation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        base_resp: { status_code: 2013, status_msg: 'invalid params: prompt is empty' }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        base_resp: { status_code: 2049, status_msg: 'invalid api key' }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const okResult = await testModelProviderConnection({
      baseUrl: 'https://api.minimaxi.com',
      apiKey: 'sk-minimax-valid',
      model: 'image-01',
      apiFormat: 'minimax-image'
    })
    expect(okResult).toMatchObject({ ok: true, code: 'ok' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.minimaxi.com/v1/image_generation')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ model: 'image-01', prompt: '' })

    const badKey = await testModelProviderConnection({
      baseUrl: 'https://api.minimaxi.com',
      apiKey: 'sk-bad',
      apiFormat: 'minimax-image'
    })
    expect(badKey).toMatchObject({ ok: false, status: 401, code: 'unauthorized' })
  })

  it('performs lightweight DashScope and Gemini image probes without triggering billable generation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 'InvalidParameter',
        message: 'prompt must not be empty'
      }), { status: 400, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 'InvalidApiKey',
        message: 'Invalid API-key provided.'
      }), { status: 401, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        name: 'models/gemini-3-pro-image-preview'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const dsOk = await testModelProviderConnection({
      baseUrl: 'https://dashscope.aliyuncs.com',
      apiKey: 'sk-dashscope-ok',
      model: 'qwen-image-3.0',
      apiFormat: 'dashscope-image'
    })
    expect(dsOk).toMatchObject({ ok: true, code: 'ok' })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')

    const dsBad = await testModelProviderConnection({
      baseUrl: 'https://dashscope.aliyuncs.com',
      apiKey: 'sk-bad',
      model: 'qwen-image-3.0',
      apiFormat: 'dashscope-image'
    })
    expect(dsBad).toMatchObject({ ok: false, status: 401, code: 'unauthorized' })

    const geminiOk = await testModelProviderConnection({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'gm-valid',
      model: 'gemini-3-pro-image-preview',
      apiFormat: 'gemini-image'
    })
    expect(geminiOk).toMatchObject({ ok: true, code: 'ok' })
    const [gemUrl, gemInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(gemUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image-preview')
    expect((gemInit.headers as Record<string, string>)['x-goog-api-key']).toBe('gm-valid')
  })

  it.each([
    { status: 401, code: 'unauthorized' },
    { status: 403, code: 'unauthorized' },
    { status: 402, code: 'payment_required' },
    { status: 404, code: 'not_found' },
    { status: 429, code: 'rate_limited' },
    { status: 503, code: 'server_error' }
  ] as const)('maps HTTP $status to code "$code"', async ({ status, code }) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: `status ${status}` }
    }), { status })))

    const result = await testModelProviderConnection({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test'
    })
    expect(result).toMatchObject({
      ok: false,
      status,
      code
    })
  })

  it('classifies timeouts and network errors cleanly', async () => {
    const timeoutErr = new DOMException('Timed out', 'TimeoutError')
    vi.stubGlobal('fetch', vi.fn(async () => { throw timeoutErr }))
    expect(await testModelProviderConnection({
      baseUrl: 'https://api.openai.com/v1',
      timeoutMs: 1_500
    })).toMatchObject({ ok: false, code: 'timeout' })

    const netErr = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' })
    })
    vi.stubGlobal('fetch', vi.fn(async () => { throw netErr }))
    const failed = await testModelProviderConnection({ baseUrl: 'http://127.0.0.1:11434/v1' })
    expect(failed).toMatchObject({ ok: false, code: 'network_error' })
    expect(failed.message).toContain('ECONNREFUSED')
  })
})
