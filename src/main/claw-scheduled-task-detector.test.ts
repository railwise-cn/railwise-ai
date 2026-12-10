import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  type AppSettingsV1,
  type ModelEndpointFormat
} from '../shared/app-settings'
import {
  buildScheduledTaskFromDetectedRequest,
  detectClawScheduledTaskRequest,
  parseRecurringScheduledTaskRequest
} from './claw-scheduled-task-detector'

function settings(endpointFormat: ModelEndpointFormat): AppSettingsV1 {
  const provider = defaultModelProviderSettings()
  provider.apiKey = 'sk-test'
  provider.baseUrl = 'https://model.example/v1'
  provider.providers[0] = {
    ...provider.providers[0],
    apiKey: 'sk-test',
    baseUrl: 'https://model.example/v1',
    endpointFormat
  }
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 'small',
    provider,
    agents: {
      kun: defaultManagedRuntimeSettings()
    },
    workspaceRoot: '/tmp/workspace',
    log: { enabled: false, retentionDays: 7 },
    notifications: { turnComplete: true },
    appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
    keyboardShortcuts: defaultKeyboardShortcuts(),
    write: defaultWriteSettings(),
    claw: defaultClawSettings(),
    schedule: defaultScheduleSettings(),
    guiUpdate: { channel: 'stable' },
    codePromptPrefix: ''
  }
}

describe('detectClawScheduledTaskRequest endpoint formats', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses Responses API shape for reminder extraction', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body ?? '{}')) })
      return new Response(JSON.stringify({
        output_text: '{"shouldCreateTask":false}'
      }), { status: 200 })
    })

    await detectClawScheduledTaskRequest(
      settings('responses'),
      'remind me tomorrow to stretch',
      'deepseek-v4-flash',
      new Date('2026-06-09T12:00:00+08:00')
    )

    expect(calls[0]).toMatchObject({
      url: 'https://model.example/v1/responses',
      body: {
        model: 'deepseek-flash',
        input: 'remind me tomorrow to stretch',
        max_output_tokens: 300,
        text: { format: { type: 'json_object' } }
      }
    })
  })

  it('preserves a legacy-looking model id for a custom provider', async () => {
    const calls: Array<{ body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(String(init.body ?? '{}')) })
      return new Response(JSON.stringify({ output_text: '{"shouldCreateTask":false}' }), { status: 200 })
    })
    const customSettings = settings('responses')
    customSettings.agents.kun.providerId = 'custom-provider'

    await detectClawScheduledTaskRequest(
      customSettings,
      'remind me tomorrow to stretch',
      'deepseek-v4-pro',
      new Date('2026-06-09T12:00:00+08:00')
    )

    expect(calls[0].body.model).toBe('deepseek-v4-pro')
  })

  it('uses Messages API shape and headers for reminder extraction', async () => {
    const calls: Array<{ url: string; headers: HeadersInit | undefined; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        headers: init.headers,
        body: JSON.parse(String(init.body ?? '{}'))
      })
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: '{"shouldCreateTask":false}' }]
      }), { status: 200 })
    })

    await detectClawScheduledTaskRequest(
      settings('messages'),
      'remind me tomorrow to stretch',
      'claude-sonnet-4-5',
      new Date('2026-06-09T12:00:00+08:00')
    )

    expect(calls[0]).toMatchObject({
      url: 'https://model.example/v1/messages',
      body: {
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'remind me tomorrow to stretch' }],
        max_tokens: 300
      }
    })
    expect(calls[0]?.headers).toMatchObject({
      Authorization: 'Bearer sk-test',
      'x-api-key': 'sk-test',
      'anthropic-version': '2023-06-01'
    })
  })

  it('parses recurring Chinese monitoring interval and daily schedules into interval/daily tasks with deliveryTarget', async () => {
    const now = new Date('2026-06-09T07:00:00+08:00')
    const every2h = await detectClawScheduledTaskRequest(
      settings('responses'),
      '每2小时提醒一次穿越监测快报',
      'auto',
      now
    )
    expect(every2h).not.toBeNull()
    expect(every2h?.scheduleKind).toBe('interval')
    expect(every2h?.everyMinutes).toBe(120)
    expect(every2h?.reminderBody).toContain('穿越监测快报')

    const every4h = parseRecurringScheduledTaskRequest('每4小时汇总静力水准', now)
    expect(every4h?.scheduleKind).toBe('interval')
    expect(every4h?.everyMinutes).toBe(240)
    expect(every4h?.reminderBody).toContain('汇总静力水准')

    const daily8am = await detectClawScheduledTaskRequest(
      settings('responses'),
      '每天早上8点发送监测日报',
      'auto',
      now
    )
    expect(daily8am).not.toBeNull()
    expect(daily8am?.scheduleKind).toBe('daily')
    expect(daily8am?.timeOfDay).toBe('08:00')
    expect(daily8am?.reminderBody).toContain('发送监测日报')

    const built = buildScheduledTaskFromDetectedRequest({
      request: daily8am!,
      workspaceRoot: '/survey/line12',
      model: 'auto',
      mode: 'agent',
      id: 'task-daily-1',
      deliveryTarget: { provider: 'dingtalk', chatId: 'cid-line12', label: '12号线外业监测群' }
    })
    expect(built.schedule.kind).toBe('daily')
    expect(built.schedule.timeOfDay).toBe('08:00')
    expect(built.deliveryTarget).toEqual({
      provider: 'dingtalk',
      chatId: 'cid-line12',
      label: '12号线外业监测群'
    })
  })
})
