import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AGNES_BASE_URL,
  DEFAULT_AGNES_IMAGE_MODEL,
  DEFAULT_AGNES_PROVIDER_ID,
  DEFAULT_AGNES_TEXT_MODEL,
  DEFAULT_MANAGED_RUNTIME_MODEL,
  DEFAULT_MODEL_PROVIDER_ID,
  MODEL_PROVIDER_PRESETS,
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  normalizeAppSettings,
  normalizeModelProviderSettings,
  getModelProviderPreset,
  modelProviderPresetProfile,
  defaultScheduleSettings,
  defaultWriteSettings,
  resolveKunImageGenerationSettings,
  resolveManagedRuntimeSettings,
  isOfficialDeepSeekBaseUrl,
  type AppSettingsV1
} from './app-settings'

function settings(): AppSettingsV1 {
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 'small',
    provider: {
      ...defaultModelProviderSettings(),
      providers: [
        ...defaultModelProviderSettings().providers,
        {
          id: 'custom',
          name: 'Custom Provider',
          apiKey: 'sk-custom',
          baseUrl: 'https://custom.example/v1',
          endpointFormat: 'messages',
          models: ['custom-model']
        }
      ]
    },
    agents: {
      kun: {
        ...defaultManagedRuntimeSettings(),
        providerId: 'custom',
        model: 'custom-model'
      }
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

describe('model provider settings', () => {
  it('classifies only the exact HTTPS DeepSeek origin as official', () => {
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('http://api.deepseek.com')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com:8443')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://user:pass@api.deepseek.com')).toBe(false)
    expect(isOfficialDeepSeekBaseUrl('https://search.deepseek.com')).toBe(false)
  })

  it('defaults fresh installations strictly to DeepSeek without Agnes AI', () => {
    const provider = defaultModelProviderSettings()

    expect(provider.providers).toHaveLength(1)
    expect(provider.providers[0]).toMatchObject({
      id: DEFAULT_MODEL_PROVIDER_ID,
      name: 'DeepSeek'
    })
    expect(provider.providers.some((item) => item.id === DEFAULT_AGNES_PROVIDER_ID)).toBe(false)
  })

  it('prunes untouched empty Agnes AI entries while preserving configured or referenced Agnes profiles', () => {
    const untouchedAgnes = {
      id: DEFAULT_AGNES_PROVIDER_ID,
      name: 'Agnes AI',
      apiKey: '',
      baseUrl: DEFAULT_AGNES_BASE_URL,
      endpointFormat: 'chat_completions' as const,
      models: [DEFAULT_AGNES_TEXT_MODEL],
      image: {
        protocol: 'openai-images' as const,
        baseUrl: DEFAULT_AGNES_BASE_URL,
        models: [DEFAULT_AGNES_IMAGE_MODEL, 'agnes-image-2.0-flash']
      }
    }

    const pruned = normalizeModelProviderSettings({
      apiKey: 'sk-deepseek',
      baseUrl: 'https://api.deepseek.com',
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          apiKey: 'sk-deepseek',
          baseUrl: 'https://api.deepseek.com',
          endpointFormat: 'chat_completions',
          models: ['deepseek-flash']
        },
        untouchedAgnes
      ]
    })
    expect(pruned.providers.some((item) => item.id === DEFAULT_AGNES_PROVIDER_ID)).toBe(false)

    // Preserved when apiKey is non-empty
    const withApiKey = normalizeModelProviderSettings({
      apiKey: 'sk-deepseek',
      baseUrl: 'https://api.deepseek.com',
      providers: [{ ...untouchedAgnes, apiKey: 'sk-agnes-secret' }]
    })
    expect(withApiKey.providers).toContainEqual(expect.objectContaining({
      id: DEFAULT_AGNES_PROVIDER_ID,
      apiKey: 'sk-agnes-secret',
      baseUrl: DEFAULT_AGNES_BASE_URL,
      models: [DEFAULT_AGNES_TEXT_MODEL]
    }))

    // Preserved when baseUrl is customized
    const withCustomBaseUrl = normalizeModelProviderSettings({
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      providers: [{ ...untouchedAgnes, baseUrl: 'https://proxy.agnes.example/v1' }]
    })
    expect(withCustomBaseUrl.providers).toContainEqual(expect.objectContaining({
      id: DEFAULT_AGNES_PROVIDER_ID,
      baseUrl: 'https://proxy.agnes.example/v1'
    }))

    // Preserved when models are customized
    const withCustomModels = normalizeModelProviderSettings({
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      providers: [{ ...untouchedAgnes, models: [DEFAULT_AGNES_TEXT_MODEL, 'agnes-custom-pro'] }]
    })
    expect(withCustomModels.providers).toContainEqual(expect.objectContaining({
      id: DEFAULT_AGNES_PROVIDER_ID,
      models: ['agnes-2.0-flash', 'agnes-custom-pro']
    }))

    // Preserved when referenced by kun.providerId, kun.imageGeneration.providerId, or write.inlineCompletion.providerId
    const byKunProvider = normalizeAppSettings({
      ...settings(),
      provider: {
        ...defaultModelProviderSettings(),
        providers: [...defaultModelProviderSettings().providers, untouchedAgnes]
      },
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: DEFAULT_AGNES_PROVIDER_ID
        }
      }
    })
    expect(byKunProvider.provider.providers.some((item) => item.id === DEFAULT_AGNES_PROVIDER_ID)).toBe(true)

    const byImageProvider = normalizeAppSettings({
      ...settings(),
      provider: {
        ...defaultModelProviderSettings(),
        providers: [...defaultModelProviderSettings().providers, untouchedAgnes]
      },
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          imageGeneration: {
            ...defaultManagedRuntimeSettings().imageGeneration,
            providerId: DEFAULT_AGNES_PROVIDER_ID
          }
        }
      }
    })
    expect(byImageProvider.provider.providers.some((item) => item.id === DEFAULT_AGNES_PROVIDER_ID)).toBe(true)

    const byWriteProvider = normalizeAppSettings({
      ...settings(),
      provider: {
        ...defaultModelProviderSettings(),
        providers: [...defaultModelProviderSettings().providers, untouchedAgnes]
      },
      write: {
        ...defaultWriteSettings(),
        inlineCompletion: {
          ...defaultWriteSettings().inlineCompletion,
          inheritProvider: false,
          providerId: DEFAULT_AGNES_PROVIDER_ID
        }
      }
    })
    expect(byWriteProvider.provider.providers.some((item) => item.id === DEFAULT_AGNES_PROVIDER_ID)).toBe(true)
  })

  it('resolves WorkWise Runtime runtime credentials from the selected provider', () => {
    const runtime = resolveManagedRuntimeSettings(settings())

    expect(runtime.apiKey).toBe('sk-custom')
    expect(runtime.baseUrl).toBe('https://custom.example/v1')
    expect(runtime.endpointFormat).toBe('messages')
  })

  it('migrates retired DeepSeek aliases without changing third-party models', () => {
    const deepseekSettings = settings()
    deepseekSettings.agents.kun.providerId = 'deepseek'
    for (const alias of ['deepseek-chat', 'deepseek-reasoner', '  DEEPSEEK-REASONER  ']) {
      deepseekSettings.agents.kun.model = alias
      expect(resolveManagedRuntimeSettings(deepseekSettings).model).toBe(DEFAULT_MANAGED_RUNTIME_MODEL)
    }
    for (const explicit of ['deepseek-v4-flash', 'deepseek-v4-pro', 'custom-model']) {
      deepseekSettings.agents.kun.model = explicit
      expect(resolveManagedRuntimeSettings(deepseekSettings).model).toBe(explicit)
    }

    const customSettings = settings()
    customSettings.agents.kun.model = 'deepseek-reasoner'
    expect(resolveManagedRuntimeSettings(customSettings).model).toBe('deepseek-reasoner')

    const overriddenSettings = settings()
    overriddenSettings.agents.kun.providerId = 'deepseek'
    overriddenSettings.agents.kun.model = 'deepseek-reasoner'
    overriddenSettings.agents.kun.baseUrl = 'https://gateway.example.com/v1'
    expect(resolveManagedRuntimeSettings(overriddenSettings).model).toBe('deepseek-reasoner')
  })

  it('exposes expanded built-in provider presets including OpenAI, Anthropic, OpenRouter, Ollama, and China clouds', () => {
    expect(MODEL_PROVIDER_PRESETS.map((preset) => preset.id)).toEqual(expect.arrayContaining([
      'openai',
      'anthropic',
      'openrouter',
      'ollama',
      'moonshot',
      'zhipu',
      'dashscope',
      'siliconflow',
      'xiaomi',
      'minimax'
    ]))

    expect(modelProviderPresetProfile(getModelProviderPreset('openai')!)).toMatchObject({
      id: 'openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      endpointFormat: 'chat_completions',
      models: ['gpt-5.4', 'gpt-5.4-mini', 'gpt-4.1']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('anthropic')!)).toMatchObject({
      id: 'anthropic',
      name: 'Anthropic Claude',
      baseUrl: 'https://api.anthropic.com',
      endpointFormat: 'messages',
      models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('openrouter')!)).toMatchObject({
      id: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      endpointFormat: 'chat_completions',
      models: ['deepseek/deepseek-chat', 'anthropic/claude-sonnet-4-6', 'openai/gpt-5.4']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('ollama')!)).toMatchObject({
      id: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      endpointFormat: 'chat_completions',
      models: ['qwen3:14b', 'deepseek-r1:14b', 'llama3.3']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('moonshot')!)).toMatchObject({
      id: 'moonshot',
      baseUrl: 'https://api.moonshot.cn/v1',
      models: ['kimi-k2-0905-preview', 'moonshot-v1-auto']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('zhipu')!)).toMatchObject({
      id: 'zhipu',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      models: ['glm-4.7', 'glm-4.5-air']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('dashscope')!)).toMatchObject({
      id: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      models: ['qwen3-max', 'qwen-plus', 'qwen-turbo']
    })
    expect(modelProviderPresetProfile(getModelProviderPreset('siliconflow')!)).toMatchObject({
      id: 'siliconflow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-32B']
    })
  })

  it('creates Xiaomi and MiniMax provider presets for WorkWise Runtime runtime profiles', () => {
    const xiaomi = getModelProviderPreset('xiaomi')
    const minimax = getModelProviderPreset('minimax')

    expect(xiaomi && modelProviderPresetProfile(xiaomi)).toMatchObject({
      id: 'xiaomi',
      name: 'Xiaomi',
      baseUrl: 'https://api.xiaomimimo.com/v1',
      endpointFormat: 'chat_completions',
      models: expect.arrayContaining(['mimo-v2-flash', 'mimo-v2.5-pro'])
    })
    expect(minimax && modelProviderPresetProfile(minimax)).toMatchObject({
      id: 'minimax',
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      endpointFormat: 'messages',
      models: expect.arrayContaining(['MiniMax-M2.5', 'MiniMax-M3']),
      image: {
        protocol: 'minimax-image',
        baseUrl: 'https://api.minimaxi.com',
        models: ['image-01']
      }
    })
  })

  it('resolves MiniMax preset credentials through the selected provider', () => {
    const minimax = getModelProviderPreset('minimax')
    expect(minimax).not.toBeNull()
    const minimaxProfile = modelProviderPresetProfile(minimax!, 'sk-minimax')
    const resolved = resolveManagedRuntimeSettings({
      ...settings(),
      provider: {
        ...defaultModelProviderSettings(),
        providers: [
          ...defaultModelProviderSettings().providers,
          minimaxProfile
        ]
      },
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: minimaxProfile.id,
          model: minimaxProfile.models[0]
        }
      }
    })

    expect(resolved).toEqual(expect.objectContaining({
      apiKey: 'sk-minimax',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      endpointFormat: 'messages',
      imageGeneration: expect.objectContaining({
        enabled: false,
        protocol: 'openai-images'
      }),
      model: 'MiniMax-M2.5'
    }))
  })

  it('resolves MiniMax image generation through provider image capability', () => {
    const minimax = getModelProviderPreset('minimax')
    expect(minimax).not.toBeNull()
    const minimaxProfile = modelProviderPresetProfile(minimax!, 'sk-minimax')
    const resolved = resolveKunImageGenerationSettings({
      ...settings(),
      provider: {
        ...defaultModelProviderSettings(),
        providers: [
          ...defaultModelProviderSettings().providers,
          minimaxProfile
        ]
      },
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          imageGeneration: {
            ...defaultManagedRuntimeSettings().imageGeneration,
            enabled: true,
            providerId: minimaxProfile.id
          }
        }
      }
    })

    expect(resolved).toEqual(expect.objectContaining({
      enabled: true,
      providerId: 'minimax',
      protocol: 'minimax-image',
      baseUrl: 'https://api.minimaxi.com',
      apiKey: 'sk-minimax',
      model: 'image-01'
    }))
  })
})
