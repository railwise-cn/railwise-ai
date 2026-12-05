import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  type AppSettingsPatch,
  type AppSettingsV1
} from '../shared/app-settings'
import { createScheduleRuntime } from './schedule-runtime'
import { restoreScheduleRuntimeFromLegacyFlows } from './schedule-flow-migration'
import { buildDetectionPrompt, detectionModel } from './claw-scheduled-task-detector'
import { createClawRuntime } from './claw-runtime'
import { getWeixinBridgeAdminSecret, handleBridgeRequest } from './weixin-bridge-runtime'
import {
  configureManagedWeixinBridgeSecretResolver,
  pollWeixinInstall,
  startWeixinInstallQrcode
} from './claw-platform-install'

function cloneSettings(overrides?: Partial<AppSettingsV1>): AppSettingsV1 {
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 'small',
    provider: defaultModelProviderSettings(),
    agents: { kun: defaultManagedRuntimeSettings() },
    workspaceRoot: '/tmp/workwise-test',
    log: { enabled: false, retentionDays: 7 },
    notifications: { turnComplete: true },
    appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
    keyboardShortcuts: defaultKeyboardShortcuts(),
    write: defaultWriteSettings(),
    claw: defaultClawSettings(),
    schedule: defaultScheduleSettings(),
    guiUpdate: { channel: 'stable' },
    codePromptPrefix: '',
    ...overrides
  }
}

function createMutableStore(initial: AppSettingsV1) {
  let current = initial
  const patch = vi.fn(async (partial: AppSettingsPatch) => {
    current = {
      ...current,
      ...(partial.schedule
        ? {
            schedule: {
              ...current.schedule,
              ...partial.schedule,
              internal: {
                ...current.schedule.internal,
                ...(partial.schedule.internal ?? {})
              },
              skills: {
                ...current.schedule.skills,
                ...(partial.schedule.skills ?? {})
              },
              tasks: (partial.schedule.tasks as AppSettingsV1['schedule']['tasks'] | undefined) ?? current.schedule.tasks
            }
          }
        : {}),
      ...(partial.claw
        ? {
            claw: {
              ...current.claw,
              ...partial.claw,
              im: {
                ...current.claw.im,
                ...(partial.claw.im ?? {})
              },
              skills: {
                ...current.claw.skills,
                ...(partial.claw.skills ?? {})
              },
              channels: (partial.claw.channels as AppSettingsV1['claw']['channels'] | undefined) ?? current.claw.channels,
              tasks: (partial.claw.tasks as AppSettingsV1['claw']['tasks'] | undefined) ?? current.claw.tasks
            }
          }
        : {})
    }
    return current
  })
  return {
    current: () => current,
    store: {
      load: vi.fn(async () => current),
      patch,
      patchPrepared: vi.fn(async (prepare: (latest: AppSettingsV1) => AppSettingsPatch) => patch(prepare(current)))
    }
  }
}

function mockHttpPair(options: {
  method?: string
  url: string
  headers?: Record<string, string>
  body?: string
}) {
  const payload = options.body ?? ''
  const req = {
    method: options.method ?? 'POST',
    url: options.url,
    headers: options.headers ?? {},
    async *[Symbol.asyncIterator]() {
      if (payload) yield Buffer.from(payload, 'utf8')
    }
  } as unknown as IncomingMessage

  let status = 0
  let responseBody = ''
  const res = {
    writeHead: vi.fn((code: number) => {
      status = code
      return res
    }),
    end: vi.fn((chunk?: string) => {
      responseBody += chunk ?? ''
      return res
    })
  } as unknown as ServerResponse

  return {
    req,
    res,
    getStatus: () => status,
    getJson: () => JSON.parse(responseBody || '{}') as Record<string, unknown>
  }
}

describe('v0.6.0 Wave 4 Schedule & Claw hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    configureManagedWeixinBridgeSecretResolver(null)
  })

  it('restores ScheduleRuntime from legacy flow migration without deleting flows', async () => {
    const initial = cloneSettings()
    initial.schedule.enabled = false
    initial.schedule.tasks = [
      {
        id: 't_existing',
        title: 'Existing Task',
        enabled: true,
        prompt: 'Existing prompt',
        workspaceRoot: '/tmp/ws',
        model: 'auto',
        reasoningEffort: 'medium',
        mode: 'agent',
        schedule: { kind: 'daily', everyMinutes: 60, timeOfDay: '08:00', atTime: '' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastRunAt: '',
        nextRunAt: '',
        lastStatus: 'idle',
        lastMessage: '',
        lastThreadId: ''
      }
    ]
    const { current, store } = createMutableStore(initial)
    const request = vi.fn(async (_settings: AppSettingsV1, path: string) => {
      if (path === '/v1/flows/migrations/schedules/rollback') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            rolledBack: true,
            pausedFlowIds: ['flow_schedule_t_legacy'],
            restoredTasks: [
              {
                id: 't_legacy',
                title: 'Restored Morning Report',
                prompt: 'Generate morning report',
                enabled: true,
                workspaceRoot: '/tmp/ws',
                model: 'auto',
                reasoningEffort: 'medium',
                mode: 'agent',
                schedule: { kind: 'daily', timeOfDay: '09:00', everyMinutes: 60, atTime: '' },
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                lastRunAt: '',
                nextRunAt: '',
                lastStatus: 'idle',
                lastMessage: '',
                lastThreadId: ''
              }
            ]
          })
        }
      }
      return { ok: false, status: 404, body: '' }
    })

    const next = await restoreScheduleRuntimeFromLegacyFlows({
      settings: initial,
      request,
      patchSettings: (patch) => store.patch(patch),
      logError: vi.fn()
    })

    expect(next.schedule.enabled).toBe(true)
    expect(current().schedule.tasks.some((t) => t.id === 't_legacy')).toBe(true)
    expect(current().schedule.tasks.some((t) => t.id === 't_existing')).toBe(true)
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      '/v1/flows/migrations/schedules/rollback',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('completes tool-only scheduled turns immediately without waiting 30 minutes and prevents one-shot error retry loop', async () => {
    const initial = cloneSettings()
    initial.schedule.enabled = true
    initial.schedule.tasks = [
      {
        id: 'tool_only_task',
        title: 'Tool Only',
        enabled: true,
        prompt: 'Run tool silently',
        workspaceRoot: '/tmp/ws',
        model: 'auto',
        reasoningEffort: 'medium',
        mode: 'agent',
        schedule: { kind: 'interval', everyMinutes: 60, timeOfDay: '09:00', atTime: '' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastRunAt: '',
        nextRunAt: '2026-01-01T00:00:00.000Z',
        lastStatus: 'idle',
        lastMessage: '',
        lastThreadId: ''
      },
      {
        id: 'oneshot_fail_task',
        title: 'One Shot Fail',
        enabled: true,
        prompt: 'Fail once',
        workspaceRoot: '/tmp/ws',
        model: 'auto',
        reasoningEffort: 'medium',
        mode: 'agent',
        schedule: { kind: 'at', everyMinutes: 60, timeOfDay: '09:00', atTime: '2026-01-01T00:00:00.000Z' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastRunAt: '',
        nextRunAt: '2026-01-01T00:00:00.000Z',
        lastStatus: 'idle',
        lastMessage: '',
        lastThreadId: ''
      }
    ]
    const { current, store } = createMutableStore(initial)
    let detailPolls = 0
    const runtimeRequest = vi.fn(async (_settings: AppSettingsV1, path: string, init?: { method?: string }) => {
      if (path === '/v1/threads' && init?.method === 'POST') {
        return { ok: true, status: 201, body: JSON.stringify({ id: 'thr_sched_1' }) }
      }
      if (path.endsWith('/turns') && init?.method === 'POST') {
        if (detailPolls === -1) throw new Error('boom')
        return { ok: true, status: 201, body: JSON.stringify({ turnId: 'turn_1', status: 'completed' }) }
      }
      if (path === '/v1/threads/thr_sched_1' && init?.method === 'GET') {
        detailPolls += 1
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: 'thr_sched_1',
            status: 'idle',
            turns: [{ id: 'turn_1', status: 'completed', items: [{ kind: 'tool_result', output: { ok: true } }] }]
          })
        }
      }
      return { ok: true, status: 200, body: '{}' }
    })

    const runtime = createScheduleRuntime({
      store: store as never,
      runtimeRequest: runtimeRequest as never,
      logError: vi.fn()
    })

    const res1 = await runtime.runTask('tool_only_task')
    expect(res1.ok).toBe(true)
    await vi.waitFor(() => {
      const doneTask = current().schedule.tasks.find((t) => t.id === 'tool_only_task')
      expect(doneTask?.lastStatus).toBe('success')
      expect(doneTask?.lastMessage).toBe('Completed')
    }, { timeout: 4000 })
    expect(detailPolls).toBeLessThanOrEqual(3)

    // Force an error on the one-shot 'at' task: it must disable instead of retrying every 30s.
    detailPolls = -1
    const res2 = await runtime.runTask('oneshot_fail_task')
    expect(res2.ok).toBe(false)
    const failedTask = current().schedule.tasks.find((t) => t.id === 'oneshot_fail_task')
    expect(failedTask?.enabled).toBe(false)
    expect(failedTask?.nextRunAt).toBe('')
  })

  it('locks down /schedule/internal/* with mandatory secret and loopback Host check', async () => {
    const initial = cloneSettings()
    initial.schedule.internal.secret = 'sched-secret-123'
    const { store } = createMutableStore(initial)
    const runtime = createScheduleRuntime({
      store: store as never,
      runtimeRequest: vi.fn() as never,
      logError: vi.fn()
    })
    const handleInternal = (runtime as unknown as {
      handleInternalRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void>
    }).handleInternalRequest.bind(runtime)

    // Non-loopback Host rejected with 403
    const badHost = mockHttpPair({
      url: '/schedule/internal/list',
      method: 'POST',
      headers: { host: 'evil.example:31921', authorization: 'Bearer sched-secret-123' }
    })
    await handleInternal(badHost.req, badHost.res)
    expect(badHost.getStatus()).toBe(403)

    // Missing secret rejected with 401
    const noAuth = mockHttpPair({
      url: '/schedule/internal/list',
      method: 'POST',
      headers: { host: '127.0.0.1:31921' }
    })
    await handleInternal(noAuth.req, noAuth.res)
    expect(noAuth.getStatus()).toBe(401)

    // Valid secret accepted with 200
    const ok = mockHttpPair({
      url: '/schedule/internal/list',
      method: 'POST',
      headers: { host: '127.0.0.1:31921', authorization: 'Bearer sched-secret-123' }
    })
    await handleInternal(ok.req, ok.res)
    expect(ok.getStatus()).toBe(200)
  })

  it('uses local timezone offset and dynamic runtime model in claw scheduled-task detector', () => {
    const prompt = buildDetectionPrompt(new Date('2026-12-05T04:00:00.000Z'))
    expect(prompt).toMatch(/Current local datetime: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} \(timezone: /)
    expect(prompt).not.toMatch(/Current local datetime: .*Z/)

    expect(detectionModel('auto', 'claude-sonnet-4-6')).toBe('claude-sonnet-4-6')
    expect(detectionModel('', 'gpt-5')).toBe('gpt-5')
    expect(detectionModel('custom-fast', 'gpt-5')).toBe('custom-fast')
  })

  it('locks down Claw webhook and WeChat bridge admin RPC against missing auth and non-loopback Host', async () => {
    const initial = cloneSettings()
    initial.claw.enabled = true
    initial.claw.im.enabled = true
    initial.claw.im.secret = ''
    const { store } = createMutableStore(initial)
    const clawRuntime = createClawRuntime({
      store: store as never,
      runtimeRequest: vi.fn() as never,
      logError: vi.fn(),
      requireSecretWhenEmpty: true
    })
    const handleWebhook = (clawRuntime as unknown as {
      handleWebhook: (req: IncomingMessage, res: ServerResponse) => Promise<void>
    }).handleWebhook.bind(clawRuntime)

    const clawBadHost = mockHttpPair({
      url: initial.claw.im.path,
      headers: { host: 'attacker.test:18789' },
      body: JSON.stringify({ text: 'hi' })
    })
    await handleWebhook(clawBadHost.req, clawBadHost.res)
    expect(clawBadHost.getStatus()).toBe(403)

    const clawNoSecret = mockHttpPair({
      url: initial.claw.im.path,
      headers: { host: '127.0.0.1:18789' },
      body: JSON.stringify({ text: 'hi' })
    })
    await handleWebhook(clawNoSecret.req, clawNoSecret.res)
    expect(clawNoSecret.getStatus()).toBe(401)

    // WeChat bridge /api/v1/admin/rpc auth + Host guard
    const bridgeBadHost = mockHttpPair({
      url: '/api/v1/admin/rpc',
      headers: { host: 'evil.com:18790', authorization: `Bearer ${getWeixinBridgeAdminSecret()}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'web.login.wait', params: {} })
    })
    await handleBridgeRequest(bridgeBadHost.req, bridgeBadHost.res)
    expect(bridgeBadHost.getStatus()).toBe(403)

    const bridgeUnauth = mockHttpPair({
      url: '/api/v1/admin/rpc',
      headers: { host: '127.0.0.1:18790' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'web.login.wait', params: {} })
    })
    await handleBridgeRequest(bridgeUnauth.req, bridgeUnauth.res)
    expect(bridgeUnauth.getStatus()).toBe(401)

    const bridgeAuth = mockHttpPair({
      url: '/api/v1/admin/rpc',
      headers: {
        host: '127.0.0.1:18790',
        authorization: `Bearer ${getWeixinBridgeAdminSecret()}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'web.login.wait', params: { sessionKey: 'missing' } })
    })
    await handleBridgeRequest(bridgeAuth.req, bridgeAuth.res)
    expect(bridgeAuth.getStatus()).toBe(200)
  })

  it('uses chunked polling for WeChat QR login and sends managed bridge secret header', async () => {
    configureManagedWeixinBridgeSecretResolver(() => 'bridge-secret-xyz')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      expect(headers.Authorization).toBe('Bearer bridge-secret-xyz')
      expect(headers['x-workwise-bridge-secret']).toBe('bridge-secret-xyz')
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; params?: Record<string, unknown> }
      if (body.method === 'web.login.start') {
        return new Response(JSON.stringify({ ok: true, payload: { qrDataUrl: 'data:image/png;base64,abc', sessionKey: 'sess_1' } }), { status: 200 })
      }
      if (body.method === 'web.login.wait') {
        expect(body.params).toMatchObject({ chunked: true, timeoutMs: 8_000, accountId: 'sess_1' })
        return new Response(JSON.stringify({ ok: true, payload: { connected: false, pending: true, status: 'wait' } }), { status: 200 })
      }
      return new Response('{}', { status: 400 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const started = await startWeixinInstallQrcode()
    expect(started.ok).toBe(true)
    if (!started.ok) throw new Error(started.message)

    const polled = await pollWeixinInstall(started.deviceCode)
    expect(polled).toEqual({ done: false })
  })
})
