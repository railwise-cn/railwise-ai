import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_AGNES_BASE_URL,
  DEFAULT_AGNES_IMAGE_MODEL,
  DEFAULT_AGNES_PROVIDER_ID,
  DEFAULT_AGNES_TEXT_MODEL,
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  type AppSettingsV1
} from '../../shared/app-settings'
import { buildAgnesImageRequest, generateAgnesImage } from './write-agnes-image-service'

function baseSettings(locale: 'en' | 'zh' = 'en'): AppSettingsV1 {
  const provider = defaultModelProviderSettings()
  return {
    version: 1,
    locale,
    theme: 'system',
    uiFontScale: 'small',
    provider: {
      ...provider,
      apiKey: 'sk-deepseek-should-never-be-used',
      providers: provider.providers.map((item) => ({
        ...item,
        apiKey: 'sk-deepseek-should-never-be-used'
      }))
    },
    agents: { kun: defaultManagedRuntimeSettings() },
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

function settingsWithLegacyAgnes(apiKey = 'sk-agnes'): AppSettingsV1 {
  const settings = baseSettings()
  settings.provider.providers.push({
    id: DEFAULT_AGNES_PROVIDER_ID,
    name: 'Agnes AI',
    apiKey,
    baseUrl: DEFAULT_AGNES_BASE_URL,
    endpointFormat: 'chat_completions',
    models: [DEFAULT_AGNES_TEXT_MODEL],
    image: {
      protocol: 'openai-images',
      baseUrl: DEFAULT_AGNES_BASE_URL,
      models: [DEFAULT_AGNES_IMAGE_MODEL, 'agnes-image-2.0-flash']
    }
  })
  return settings
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('write Agnes image service', () => {
  it('supports a saved legacy Agnes AI provider profile as compatibility fallback', () => {
    const request = buildAgnesImageRequest(settingsWithLegacyAgnes('sk-agnes'), {
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/draft.md',
      prompt: '生成一张工程监测汇报封面',
      size: '1024x1024'
    })

    expect(request).toEqual({
      url: `${DEFAULT_AGNES_BASE_URL}/images/generations`,
      apiKey: 'sk-agnes',
      model: DEFAULT_AGNES_IMAGE_MODEL,
      prompt: '生成一张工程监测汇报封面',
      size: '1024x1024'
    })
  })

  it('prioritizes unified imageGeneration settings over legacy Agnes AI when enabled', () => {
    const input = settingsWithLegacyAgnes('sk-agnes')
    input.agents.kun.imageGeneration = {
      ...input.agents.kun.imageGeneration,
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-unified',
      model: 'gpt-image-1'
    }

    const request = buildAgnesImageRequest(input, {
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/draft.md',
      prompt: '生成一张结构监测插图',
      model: DEFAULT_AGNES_IMAGE_MODEL
    })

    expect(request).toMatchObject({
      url: 'https://api.openai.com/v1/images/generations',
      apiKey: 'sk-unified',
      model: 'gpt-image-1'
    })
  })

  it('never silently falls back to DeepSeek when Agnes AI is absent and unified imageGeneration is disabled', () => {
    const enInput = baseSettings('en')
    expect(() => buildAgnesImageRequest(enInput, {
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/draft.md',
      prompt: 'test'
    })).toThrow(/Image generation is not configured/)

    const zhInput = baseSettings('zh')
    expect(() => buildAgnesImageRequest(zhInput, {
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/draft.md',
      prompt: 'test'
    })).toThrow('未配置图片生成服务，请前往「设置 → 图片生成」或「供应商」完成配置。')
  })

  it('requires an exact match for explicit providerId and rejects unknown providers instead of using DeepSeek', () => {
    const input = baseSettings('en')
    input.agents.kun.imageGeneration = {
      ...input.agents.kun.imageGeneration,
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-unified',
      model: 'gpt-image-1'
    }

    expect(() => buildAgnesImageRequest(input, {
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/draft.md',
      prompt: 'test',
      providerId: 'missing-provider'
    })).toThrow(/Image generation is not configured/)
  })

  it('saves generated images using the neutral write-image- filename prefix', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'write-image-service-'))
    const docPath = join(workspaceRoot, 'draft.md')
    await writeFile(docPath, '# Draft\n', 'utf8')

    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJYfWQAAAABJRU5ErkJggg=='
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ b64_json: pngBase64 }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))

    const input = baseSettings('zh')
    input.agents.kun.imageGeneration = {
      ...input.agents.kun.imageGeneration,
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-unified',
      model: 'gpt-image-1'
    }

    const result = await generateAgnesImage(input, {
      workspaceRoot,
      currentFilePath: docPath,
      prompt: '监测封面图',
      size: '1024x1024'
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(basename(result.path)).toMatch(/^write-image-\d{8}-\d{6}-[a-f0-9]{8}\.png$/)
      expect(result.markdownPath).toMatch(/^img\/write-image-/)
    }
  })
})
