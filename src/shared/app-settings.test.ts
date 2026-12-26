import { describe, expect, it } from 'vitest'
import {
  applyManagedRuntimePatch,
  kunSettingsEnvelope,
  kunSettingsPatch,
  DEFAULT_MANAGED_RUNTIME_DATA_DIR,
  DEFAULT_MANAGED_RUNTIME_MODEL,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_SANDBOX_MODE,
  DEFAULT_WEIXIN_BRIDGE_RPC_URL,
  DEFAULT_SCHEDULE_INTERNAL_PORT,
  buildClawRuntimePrompt,
  defaultClawSettings,
  defaultModelProviderSettings,
  mergeManagedRuntimeSettings,
  mergeScheduleSettings,
  defaultManagedRuntimeSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  defaultKeyboardShortcuts,
  isManagedRuntimeInsecure,
  migrateLegacyAppSettings,
  normalizeAppSettings,
  normalizeClawSettings,
  normalizeNotificationSettings,
  shouldShowTerminalNotification,
  parseClawUserPromptForDisplay,
  normalizeScheduleSettings,
  scheduleModelOptionsForProvider,
  resolveKunImageGenerationSettings,
  resolveManagedRuntimeSettings,
  resolveWriteInlineCompletionApiKey,
  resolveWriteInlineCompletionBaseUrl,
  resolveWriteInlineCompletionModel,
  type AppSettingsV1,
  type ClawImChannelV1,
  type ClawImProvider
} from './app-settings'

function settings(): AppSettingsV1 {
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 'small',
    provider: defaultModelProviderSettings(),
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

function clawChannel(provider: ClawImProvider, label: string, name = label): ClawImChannelV1 {
  const now = '2026-06-01T00:00:00.000Z'
  return {
    id: `${provider}-${label}`,
    provider,
    label,
    enabled: true,
    model: 'auto',
    threadId: '',
    workspaceRoot: '',
    agentProfile: {
      name,
      description: '',
      identity: '',
      personality: '',
      userContext: '',
      replyRules: ''
    },
    conversations: [],
    createdAt: now,
    updatedAt: now
  }
}

describe('kun defaults', () => {
  it('keeps a single shared default data directory source', () => {
    expect(defaultManagedRuntimeSettings().dataDir).toBe(DEFAULT_MANAGED_RUNTIME_DATA_DIR)
  })

  it('defaults new assistants to the official V4.1 Flash id while preserving explicit models', () => {
    expect(DEFAULT_MANAGED_RUNTIME_MODEL).toBe('deepseek-flash')
    expect(defaultManagedRuntimeSettings().model).toBe('deepseek-flash')
    expect(defaultModelProviderSettings().providers[0].models).toContain('deepseek-flash')
    for (const model of ['deepseek-v4-pro', 'deepseek-v4-flash', 'custom-model']) {
      const saved = settings()
      saved.agents.kun.model = model
      expect(normalizeAppSettings(saved).agents.kun.model).toBe(model)
    }
  })

  it('defaults approval policy to auto', () => {
    expect(defaultManagedRuntimeSettings().approvalPolicy).toBe(DEFAULT_APPROVAL_POLICY)
    expect(defaultManagedRuntimeSettings().approvalPolicy).toBe('auto')
  })

  it('defaults sandbox mode to full access', () => {
    expect(defaultManagedRuntimeSettings().sandboxMode).toBe(DEFAULT_SANDBOX_MODE)
    expect(defaultManagedRuntimeSettings().sandboxMode).toBe('danger-full-access')
  })

  it('defaults token economy mode to off', () => {
    expect(defaultManagedRuntimeSettings().tokenEconomyMode).toBe(false)
    expect(defaultManagedRuntimeSettings().tokenEconomy).toMatchObject({
      enabled: false,
      compressToolDescriptions: true,
      compressToolResults: true,
      conciseResponses: true,
      historyHygiene: {
        maxToolResultLines: 320,
        maxToolResultBytes: 32768,
        maxToolResultTokens: 8000,
        maxToolArgumentStringBytes: 8192,
        maxToolArgumentStringTokens: 2000,
        maxArrayItems: 80
      }
    })
  })

  it('aligns default MCP search discovery with runtime defaults and honors explicit disable', () => {
    expect(defaultManagedRuntimeSettings().mcpSearch).toMatchObject({
      enabled: true,
      mode: 'auto',
      autoThresholdToolCount: 12,
      topKDefault: 5,
      topKMax: 10
    })
    const disabled = mergeManagedRuntimeSettings(defaultManagedRuntimeSettings(), {
      mcpSearch: { enabled: false }
    })
    expect(disabled.mcpSearch.enabled).toBe(false)
  })

  it('defaults image generation to off with empty provider fields', () => {
    expect(defaultManagedRuntimeSettings().imageGeneration).toEqual({
      enabled: false,
      providerId: '',
      protocol: 'openai-images',
      baseUrl: '',
      apiKey: '',
      model: '',
      defaultSize: '',
      timeoutMs: 180000
    })
  })

  it('defaults advanced WorkWise Runtime runtime tuning to conservative values', () => {
    expect(defaultManagedRuntimeSettings()).toMatchObject({
      storage: {
        backend: 'hybrid',
        sqlitePath: ''
      },
      contextCompaction: {
        defaultSoftThreshold: 16000,
        defaultHardThreshold: 24000,
        summaryMode: 'heuristic',
        summaryTimeoutMs: 15000,
        summaryMaxTokens: 1200,
        summaryInputMaxBytes: 98304
      },
      runtimeTuning: {
        toolStorm: {
          enabled: true,
          windowSize: 8,
          threshold: 3
        },
        toolArgumentRepair: {
          maxStringBytes: 524288
        }
      }
    })
  })
})

describe('terminal notification settings', () => {
  it('migrates the legacy completion toggle and defaults to completed turns only', () => {
    expect(normalizeNotificationSettings({ turnComplete: false })).toEqual({
      turnComplete: false,
      turnTerminal: {
        enabled: false,
        kinds: ['completed'],
        suppressActiveThread: false,
        include: [],
        exclude: []
      }
    })
    expect(normalizeNotificationSettings()).toMatchObject({
      turnComplete: true,
      turnTerminal: { enabled: true, kinds: ['completed'] }
    })
  })

  it('normalizes terminal kinds and patterns without filling an intentional empty kind list', () => {
    const raw = {
      turnTerminal: {
        enabled: true,
        kinds: ['error', 'completed', 'error', 'unsupported'],
        include: [' project-* ', '', 'project-*', 42],
        exclude: [' *secret* ', '*secret*']
      }
    } as unknown as Parameters<typeof normalizeNotificationSettings>[0]

    expect(normalizeNotificationSettings(raw).turnTerminal).toEqual({
      enabled: true,
      kinds: ['error', 'completed'],
      suppressActiveThread: false,
      include: ['project-*'],
      exclude: ['*secret*']
    })
    expect(normalizeNotificationSettings({ turnTerminal: { kinds: [] } }).turnTerminal?.kinds).toEqual([])
  })

  it('filters by terminal kind, active thread, include patterns, and exclude precedence', () => {
    const notifications = normalizeNotificationSettings({
      turnTerminal: {
        enabled: true,
        kinds: ['error'],
        suppressActiveThread: true,
        include: ['project-*'],
        exclude: ['*secret*']
      }
    })

    expect(shouldShowTerminalNotification(notifications, {
      reason: 'error',
      threadId: 'PROJECT-123'
    })).toBe(true)
    expect(shouldShowTerminalNotification(notifications, {
      reason: 'completed',
      threadId: 'project-123'
    })).toBe(false)
    expect(shouldShowTerminalNotification(notifications, {
      reason: 'error',
      threadId: 'project-123',
      activeThread: true
    })).toBe(false)
    expect(shouldShowTerminalNotification(notifications, {
      reason: 'error',
      threadId: 'project-secret-123'
    })).toBe(false)
    expect(shouldShowTerminalNotification(notifications, {
      reason: 'error',
      threadId: 'other-project'
    })).toBe(false)
  })
})

describe('app behavior settings', () => {
  it('defaults desktop behavior to off', () => {
    const raw = {
      ...settings(),
      appBehavior: undefined
    } as unknown as AppSettingsV1

    expect(normalizeAppSettings(raw).appBehavior).toEqual({
      openAtLogin: false,
      startMinimized: false,
      closeToTray: false
    })
  })

  it('only keeps start minimized when open at login is enabled', () => {
    const normalized = normalizeAppSettings({
      ...settings(),
      appBehavior: {
        openAtLogin: false,
        startMinimized: true,
        closeToTray: true
      }
    })

    expect(normalized.appBehavior).toEqual({
      openAtLogin: false,
      startMinimized: false,
      closeToTray: true
    })
  })
})

describe('keyboard shortcut settings', () => {
  it('defaults shortcut overrides to empty', () => {
    const raw = {
      ...settings(),
      keyboardShortcuts: undefined
    } as unknown as AppSettingsV1

    expect(normalizeAppSettings(raw).keyboardShortcuts).toEqual({
      bindings: {}
    })
  })
})

describe('claw settings', () => {
  it('stores the WeChat bridge URL in Claw IM settings', () => {
    const defaults = defaultClawSettings()
    expect(defaults.im.weixinBridgeUrl).toBe(DEFAULT_WEIXIN_BRIDGE_RPC_URL)

    const normalized = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaults,
        im: {
          ...defaults.im,
          weixinBridgeUrl: '  http://127.0.0.1:8787/rpc  '
        }
      }
    })

    expect(normalized.claw.im.weixinBridgeUrl).toBe('http://127.0.0.1:8787/rpc')
  })

  it('migrates the legacy OpenClaw Gateway URL into the WeChat bridge URL', () => {
    const defaults = defaultClawSettings()
    const normalized = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaults,
        im: {
          ...defaults.im,
          weixinBridgeUrl: '',
          openClawGatewayUrl: '  http://127.0.0.1:8787/rpc  '
        } as typeof defaults.im & { openClawGatewayUrl: string }
      }
    })

    expect(normalized.claw.im.weixinBridgeUrl).toBe('http://127.0.0.1:8787/rpc')
  })

  it('migrates the previous managed WeChat bridge port without changing custom URLs', () => {
    const defaults = defaultClawSettings()
    const migrated = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaults,
        im: {
          ...defaults.im,
          weixinBridgeUrl: 'http://127.0.0.1:18791/api/v1/admin/rpc'
        }
      }
    })
    const custom = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaults,
        im: {
          ...defaults.im,
          weixinBridgeUrl: 'http://127.0.0.1:18791/custom-rpc'
        }
      }
    })

    expect(migrated.claw.im.weixinBridgeUrl).toBe(DEFAULT_WEIXIN_BRIDGE_RPC_URL)
    expect(custom.claw.im.weixinBridgeUrl).toBe('http://127.0.0.1:18791/custom-rpc')
  })

  it('normalizes phone agent default names without touching custom names', () => {
    const normalized = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaultClawSettings(),
        channels: [
          clawChannel('weixin', 'WeChat Agent', 'WeChat Agent'),
          clawChannel('feishu', 'Feishu / Lark', 'Feishu Agent'),
          clawChannel('weixin', 'Support Bot', '')
        ]
      }
    })

    expect(normalized.claw.channels.map((channel) => ({
      label: channel.label,
      name: channel.agentProfile.name
    }))).toEqual([
      { label: 'RailWise AI', name: 'RailWise AI' },
      { label: 'RailWise AI', name: 'RailWise AI' },
      { label: 'Support Bot', name: 'Support Bot' }
    ])
  })

  it('keeps the channel welcomeSentAt marker and drops empty values', () => {
    const welcomed = { ...clawChannel('weixin', 'WeChat Agent'), welcomeSentAt: '2026-06-10T00:00:00.000Z' }
    const fresh = { ...clawChannel('feishu', 'Feishu / Lark'), welcomeSentAt: '' }
    const normalized = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaultClawSettings(),
        channels: [welcomed, fresh]
      }
    })

    expect(normalized.claw.channels[0].welcomeSentAt).toBe('2026-06-10T00:00:00.000Z')
    expect(normalized.claw.channels[1]).not.toHaveProperty('welcomeSentAt')
  })
})

describe('isManagedRuntimeInsecure', () => {
  it('treats an empty runtime token as effectively insecure', () => {
    expect(
      isManagedRuntimeInsecure({
        ...defaultManagedRuntimeSettings(),
        insecure: false,
        runtimeToken: ''
      })
    ).toBe(true)
  })

  it('keeps auth enabled when a token exists and insecure is false', () => {
    expect(
      isManagedRuntimeInsecure({
        ...defaultManagedRuntimeSettings(),
        insecure: false,
        runtimeToken: 'tok-1'
      })
    ).toBe(false)
  })
})

describe('mergeManagedRuntimeSettings', () => {
  it('merges a direct kun patch without the envelope wrapper', () => {
    const current = defaultManagedRuntimeSettings()
    const next = mergeManagedRuntimeSettings(current, {
      model: 'deepseek-reasoner',
      port: 9000,
      tokenEconomyMode: true
    })
    expect(next.model).toBe('deepseek-reasoner')
    expect(next.port).toBe(9000)
    expect(next.tokenEconomyMode).toBe(true)
    expect(next.tokenEconomy.enabled).toBe(true)
    expect(next.baseUrl).toBe(current.baseUrl)
  })

  it('deep-merges token economy settings and keeps the legacy switch synced', () => {
    const current = defaultManagedRuntimeSettings()
    const next = mergeManagedRuntimeSettings(current, {
      tokenEconomy: {
        enabled: true,
        compressToolResults: false,
        historyHygiene: {
          maxToolResultLines: 120
        }
      }
    })

    expect(next.tokenEconomyMode).toBe(true)
    expect(next.tokenEconomy.enabled).toBe(true)
    expect(next.tokenEconomy.compressToolDescriptions).toBe(true)
    expect(next.tokenEconomy.compressToolResults).toBe(false)
    expect(next.tokenEconomy.historyHygiene.maxToolResultLines).toBe(120)
    expect(next.tokenEconomy.historyHygiene.maxToolResultBytes).toBe(
      current.tokenEconomy.historyHygiene.maxToolResultBytes
    )

    const legacySwitch = mergeManagedRuntimeSettings(next, { tokenEconomyMode: false })
    expect(legacySwitch.tokenEconomyMode).toBe(false)
    expect(legacySwitch.tokenEconomy.enabled).toBe(false)
  })

  it('deep-merges MCP search settings', () => {
    const current = defaultManagedRuntimeSettings()
    const next = mergeManagedRuntimeSettings(current, {
      mcpSearch: {
        enabled: true,
        mode: 'search',
        topKDefault: 3
      }
    })

    expect(next.mcpSearch.enabled).toBe(true)
    expect(next.mcpSearch.mode).toBe('search')
    expect(next.mcpSearch.topKDefault).toBe(3)
    expect(next.mcpSearch.topKMax).toBe(current.mcpSearch.topKMax)
  })

  it('deep-merges advanced WorkWise Runtime settings', () => {
    const current = defaultManagedRuntimeSettings()
    const next = mergeManagedRuntimeSettings(current, {
      storage: {
        sqlitePath: ' /tmp/kun.sqlite3 '
      },
      contextCompaction: {
        defaultSoftThreshold: 64000
      },
      runtimeTuning: {
        toolStorm: {
          threshold: 5
        }
      }
    })

    expect(next.storage.backend).toBe('hybrid')
    expect(next.storage.sqlitePath).toBe('/tmp/kun.sqlite3')
    expect(next.contextCompaction.defaultSoftThreshold).toBe(64000)
    expect(next.contextCompaction.defaultHardThreshold).toBe(64000)
    expect(next.contextCompaction.summaryMode).toBe('heuristic')
    expect(next.runtimeTuning.toolStorm.enabled).toBe(true)
    expect(next.runtimeTuning.toolStorm.windowSize).toBe(current.runtimeTuning.toolStorm.windowSize)
    expect(next.runtimeTuning.toolStorm.threshold).toBe(5)
    expect(next.runtimeTuning.toolArgumentRepair).toEqual(current.runtimeTuning.toolArgumentRepair)
  })

  it('deep-merges image generation settings and normalizes invalid values', () => {
    const current = defaultManagedRuntimeSettings()
    const next = mergeManagedRuntimeSettings(current, {
      imageGeneration: {
        enabled: true,
        baseUrl: ' https://api.siliconflow.cn/v1 ',
        apiKey: 'sk-image',
        model: 'Kwai-Kolors/Kolors'
      }
    })

    expect(next.imageGeneration).toEqual({
      enabled: true,
      providerId: '',
      protocol: 'openai-images',
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: 'sk-image',
      model: 'Kwai-Kolors/Kolors',
      defaultSize: '',
      timeoutMs: 180000
    })

    const sized = mergeManagedRuntimeSettings(next, {
      imageGeneration: { defaultSize: '1536x1024', timeoutMs: 240000 }
    })
    expect(sized.imageGeneration.defaultSize).toBe('1536x1024')
    expect(sized.imageGeneration.timeoutMs).toBe(240000)
    expect(sized.imageGeneration.apiKey).toBe('sk-image')

    const invalidSize = mergeManagedRuntimeSettings(sized, {
      imageGeneration: { defaultSize: 'huge', timeoutMs: -5 }
    })
    expect(invalidSize.imageGeneration.defaultSize).toBe('')
    expect(invalidSize.imageGeneration.timeoutMs).toBe(180000)
  })

  it('resolves built-in MiniMax image defaults with only an API key even when MiniMax is not added in Providers', () => {
    const base = settings()
    const withPresetOnly = applyManagedRuntimePatch(base, {
      imageGeneration: {
        enabled: true,
        providerId: 'minimax',
        apiKey: 'mm-only-key'
      }
    })
    const resolvedPreset = resolveKunImageGenerationSettings(withPresetOnly)
    expect(resolvedPreset).toMatchObject({
      enabled: true,
      providerId: 'minimax',
      protocol: 'minimax-image',
      baseUrl: 'https://api.minimaxi.com',
      apiKey: 'mm-only-key',
      model: 'image-01',
      timeoutMs: 180000
    })

    const withCustomMiniMaxProtocol = applyManagedRuntimePatch(base, {
      imageGeneration: {
        enabled: true,
        providerId: 'custom',
        protocol: 'minimax-image',
        baseUrl: '',
        model: '',
        apiKey: 'mm-custom-key'
      }
    })
    const resolvedCustom = resolveKunImageGenerationSettings(withCustomMiniMaxProtocol)
    expect(resolvedCustom).toMatchObject({
      enabled: true,
      protocol: 'minimax-image',
      baseUrl: 'https://api.minimaxi.com',
      apiKey: 'mm-custom-key',
      model: 'image-01'
    })

    const withVolcengine = applyManagedRuntimePatch(base, {
      imageGeneration: {
        enabled: true,
        providerId: 'volcengine',
        apiKey: 'ark-key'
      }
    })
    expect(resolveKunImageGenerationSettings(withVolcengine)).toMatchObject({
      enabled: true,
      providerId: 'volcengine',
      protocol: 'openai-images',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      apiKey: 'ark-key',
      model: 'doubao-seedream-5-0-pro-260628'
    })

    const withDashScope = applyManagedRuntimePatch(base, {
      imageGeneration: {
        enabled: true,
        providerId: 'dashscope',
        apiKey: 'ds-key'
      }
    })
    expect(resolveKunImageGenerationSettings(withDashScope)).toMatchObject({
      enabled: true,
      providerId: 'dashscope',
      protocol: 'dashscope-image',
      baseUrl: 'https://dashscope.aliyuncs.com',
      apiKey: 'ds-key',
      model: 'qwen-image-3.0'
    })

    const withGemini = applyManagedRuntimePatch(base, {
      imageGeneration: {
        enabled: true,
        providerId: 'gemini',
        apiKey: 'gm-key'
      }
    })
    expect(resolveKunImageGenerationSettings(withGemini)).toMatchObject({
      enabled: true,
      providerId: 'gemini',
      protocol: 'gemini-image',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'gm-key',
      model: 'gemini-3-pro-image-preview'
    })
  })
})

describe('kun envelope helpers', () => {
  it('wraps runtime settings and patches into the compatibility shell', () => {
    const runtime = defaultManagedRuntimeSettings()
    expect(kunSettingsEnvelope(runtime)).toEqual({ kun: runtime })
    expect(kunSettingsPatch({ model: 'deepseek-reasoner' })).toEqual({
      kun: { model: 'deepseek-reasoner' }
    })
  })

  it('applies a kun patch onto full app settings', () => {
    const current = settings()
    const next = applyManagedRuntimePatch(current, { model: 'deepseek-reasoner' })
    expect(next.agents.kun.model).toBe('deepseek-reasoner')
    expect(next.write).toEqual(current.write)
  })
})

describe('legacy WorkWise Runtime defaults migration', () => {
  it('normalizes old master settings without an agents.kun envelope', () => {
    const normalized = normalizeAppSettings({
      version: 1,
      locale: 'zh',
      theme: 'dark',
      uiFontScale: 'small',
      agentProvider: 'deepseek-runtime',
      deepseek: {
        binaryPath: '/usr/local/bin/deepseek',
        port: 8787,
        autoStart: false,
        apiKey: 'sk-old',
        baseUrl: 'https://api.deepseek.com',
        runtimeToken: 'old-token',
        extraCorsOrigins: [],
        approvalPolicy: 'on-request',
        sandboxMode: 'read-only'
      },
      workspaceRoot: '/tmp/legacy-workspace',
      log: { enabled: true, retentionDays: 2 },
      notifications: { turnComplete: true },
      guiUpdate: { channel: 'frontier' },
      claw: defaultClawSettings()
    } as unknown as AppSettingsV1)

    expect(normalized.agents.kun).toEqual(expect.objectContaining({
      binaryPath: '',
      port: 8787,
      autoStart: false,
      runtimeToken: 'old-token',
      approvalPolicy: 'on-request',
      sandboxMode: 'read-only'
    }))
    expect(normalized.provider).toEqual(expect.objectContaining({
      apiKey: 'sk-old',
      baseUrl: 'https://api.deepseek.com'
    }))
    expect('agentProvider' in normalized).toBe(false)
    expect('deepseek' in normalized).toBe(false)
  })

  it('moves the legacy local HTTP default port to the WorkWise Runtime default port', () => {
    const migrated = migrateLegacyAppSettings({
      version: 1,
      agentProvider: 'deepseek-runtime',
      deepseek: {
        port: 7878
      }
    } as unknown as Parameters<typeof migrateLegacyAppSettings>[0])

    expect(migrated.agents?.kun?.port).toBe(8899)
  })

  it('fills image generation defaults for settings stored before the feature existed', () => {
    const migrated = migrateLegacyAppSettings({
      version: 1,
      agentProvider: 'deepseek-runtime',
      deepseek: {}
    } as unknown as Parameters<typeof migrateLegacyAppSettings>[0])

    expect(migrated.agents?.kun?.imageGeneration).toEqual({
      enabled: false,
      providerId: '',
      protocol: 'openai-images',
      baseUrl: '',
      apiKey: '',
      model: '',
      defaultSize: '',
      timeoutMs: 180000
    })
  })

  it('uses the current approval policy default for missing legacy local HTTP settings', () => {
    const migrated = migrateLegacyAppSettings({
      version: 1,
      agentProvider: 'deepseek-runtime',
      deepseek: {}
    } as unknown as Parameters<typeof migrateLegacyAppSettings>[0])

    expect(migrated.agents?.kun?.approvalPolicy).toBe(DEFAULT_APPROVAL_POLICY)
  })

  it('upgrades old persisted WorkWise Runtime defaults to the current defaults', () => {
    const migrated = migrateLegacyAppSettings({
      version: 1,
      agents: {
        kun: {
          dataDir: '~/.deepseekgui/coreagent',
          model: 'deepseek-chat'
        }
      }
    } as Parameters<typeof migrateLegacyAppSettings>[0])

    expect(migrated.agents?.kun).toEqual(expect.objectContaining({
      dataDir: DEFAULT_MANAGED_RUNTIME_DATA_DIR,
      model: DEFAULT_MANAGED_RUNTIME_MODEL
    }))
  })

  it('preserves a non-legacy WorkWise Runtime model override', () => {
    const migrated = migrateLegacyAppSettings({
      version: 1,
      agents: {
        kun: {
          dataDir: '/tmp/custom-kun',
          model: 'deepseek-v4-flash'
        }
      }
    } as Parameters<typeof migrateLegacyAppSettings>[0])

    expect(migrated.agents?.kun).toEqual(expect.objectContaining({
      dataDir: '/tmp/custom-kun',
      model: 'deepseek-v4-flash'
    }))
  })

  it('preserves custom model providers while migrating legacy settings', () => {
    const migrated = normalizeAppSettings({
      ...settings(),
      agentProvider: 'deepseek-runtime',
      provider: {
        apiKey: 'sk-default',
        baseUrl: 'https://api.deepseek.com',
        providers: [
          ...defaultModelProviderSettings().providers,
          {
            id: 'custom-provider-2',
            name: 'Custom Provider',
            apiKey: 'sk-custom',
            baseUrl: 'https://custom.example/v1',
            endpointFormat: 'responses',
            models: ['custom-model']
          }
        ]
      },
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: 'custom-provider-2',
          model: 'custom-model'
        }
      }
    } as unknown as AppSettingsV1)

    expect(migrated.provider.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'custom-provider-2',
          name: 'Custom Provider',
          apiKey: 'sk-custom',
          baseUrl: 'https://custom.example/v1',
          endpointFormat: 'responses',
          models: ['custom-model']
        })
      ])
    )
    expect(migrated.agents.kun.providerId).toBe('custom-provider-2')
    expect(resolveManagedRuntimeSettings(migrated)).toEqual(
      expect.objectContaining({
        apiKey: 'sk-custom',
        baseUrl: 'https://custom.example/v1',
        endpointFormat: 'responses'
      })
    )
  })
})

describe('schedule settings', () => {
  it('provides independent top-level schedule defaults', () => {
    const defaults = defaultScheduleSettings()

    expect(defaults.enabled).toBe(false)
    expect(defaults.keepAwake).toBe(false)
    expect(defaults.internal.port).toBe(DEFAULT_SCHEDULE_INTERNAL_PORT)
    expect(defaults.tasks).toEqual([])
  })

  it('normalizes and merges schedule patches without reading legacy claw tasks', () => {
    const legacyTask = {
      id: 'legacy-claw-task',
      title: 'Legacy task',
      enabled: true,
      prompt: 'Old Claw task',
      workspaceRoot: '/tmp/workspace',
      model: 'auto',
      reasoningEffort: 'medium' as const,
      mode: 'agent' as const,
      schedule: { kind: 'daily' as const, everyMinutes: 60, timeOfDay: '08:00', atTime: '' },
      createdAt: '2026-06-02T00:00:00.000Z',
      updatedAt: '2026-06-02T00:00:00.000Z',
      lastRunAt: '',
      nextRunAt: '',
      lastStatus: 'idle' as const,
      lastMessage: '',
      lastThreadId: ''
    }
    const normalized = normalizeAppSettings({
      ...settings(),
      claw: {
        ...defaultClawSettings(),
        tasks: [legacyTask]
      },
      schedule: undefined as unknown as AppSettingsV1['schedule']
    })

    expect(normalized.claw.tasks).toHaveLength(1)
    expect(normalized.schedule.tasks).toEqual([])

    const merged = mergeScheduleSettings(normalizeScheduleSettings(undefined), {
      enabled: true,
      defaultWorkspaceRoot: ' /tmp/schedule ',
      internal: { port: 99, secret: ' secret ' },
      tasks: [{
        title: 'Daily',
        prompt: 'Run',
        schedule: { kind: 'daily', everyMinutes: 0, timeOfDay: 'bad', atTime: 'not-a-date' }
      }]
    })

    expect(merged.enabled).toBe(true)
    expect(merged.defaultWorkspaceRoot).toBe('/tmp/schedule')
    expect(merged.internal.port).toBe(1024)
    expect(merged.internal.secret).toBe('secret')
    expect(merged.tasks[0].schedule.everyMinutes).toBe(1)
    expect(merged.tasks[0].schedule.timeOfDay).toBe('09:00')
    expect(merged.tasks[0].schedule.atTime).toBe('')
    expect(merged.tasks[0].reasoningEffort).toBe('medium')
  })

  it('preserves a scheduled task waiting for authorization through normalization', () => {
    const normalized = normalizeScheduleSettings({ tasks: [{
      id: 'blocked-task',
      lastStatus: 'waiting_user',
      lastThreadId: 'thr_origin',
      runtimeTaskId: ' runtime_task ',
      lastMessage: '请先授权飞书。'
    }] })
    expect(normalized.tasks[0]).toMatchObject({
      lastStatus: 'waiting_user', lastThreadId: 'thr_origin', runtimeTaskId: 'runtime_task', lastMessage: '请先授权飞书。'
    })
  })
})

describe('claw runtime prompts', () => {
  it('applies provider-aware model migration when normalizing app settings', () => {
    const official = settings()
    official.agents.kun.providerId = 'deepseek'
    official.schedule.model = 'deepseek-v4-pro'
    official.claw.im.model = 'deepseek-v4-pro'
    official.claw.channels = [{ ...clawChannel('feishu', 'primary'), model: 'deepseek-v4-flash' }]

    const migrated = normalizeAppSettings(official)
    expect(migrated.schedule.model).toBe('deepseek-flash')
    expect(migrated.claw.im.model).toBe('deepseek-flash')
    expect(migrated.claw.channels[0].model).toBe('deepseek-flash')

    const custom = settings()
    custom.agents.kun.providerId = 'custom-provider'
    custom.schedule.model = 'deepseek-v4-pro'
    custom.claw.im.model = 'deepseek-v4-pro'
    custom.claw.channels = [{ ...clawChannel('feishu', 'primary'), model: 'deepseek-v4-flash' }]

    const preserved = normalizeAppSettings(custom)
    expect(preserved.schedule.model).toBe('deepseek-v4-pro')
    expect(preserved.claw.im.model).toBe('deepseek-v4-pro')
    expect(preserved.claw.channels[0].model).toBe('deepseek-v4-flash')
  })

  it('migrates retired DeepSeek schedule and Claw models only for the built-in provider', () => {
    const oldTask = { model: 'deepseek-v4-flash' } as never
    const customTask = { model: 'custom-schedule-model' } as never
    const officialSchedule = mergeScheduleSettings(defaultScheduleSettings(), {
      model: 'deepseek-v4-pro',
      tasks: [oldTask]
    }, 'deepseek')
    const customSchedule = mergeScheduleSettings(defaultScheduleSettings(), {
      model: 'deepseek-v4-pro',
      tasks: [oldTask, customTask]
    }, 'custom-provider')
    const oldChannel = { ...clawChannel('feishu', 'primary'), model: 'deepseek-v4-flash' as const }
    const officialClaw = normalizeClawSettings({
      im: { model: 'deepseek-v4-pro' },
      channels: [oldChannel]
    }, 'deepseek')
    const customClaw = normalizeClawSettings({
      im: { model: 'deepseek-v4-pro' },
      channels: [oldChannel]
    }, 'custom-provider')

    expect(officialSchedule.model).toBe('deepseek-flash')
    expect(officialSchedule.tasks[0].model).toBe('deepseek-flash')
    expect(customSchedule.model).toBe('deepseek-v4-pro')
    expect(customSchedule.tasks.map((task) => task.model)).toEqual([
      'deepseek-v4-flash',
      'custom-schedule-model'
    ])
    expect(officialClaw.im.model).toBe('deepseek-flash')
    expect(officialClaw.channels[0].model).toBe('deepseek-flash')
    expect(customClaw.im.model).toBe('deepseek-v4-pro')
    expect(customClaw.channels[0].model).toBe('deepseek-v4-flash')
    expect(scheduleModelOptionsForProvider('deepseek-v4-pro', 'deepseek'))
      .toEqual(['auto', 'deepseek-flash'])
    expect(scheduleModelOptionsForProvider('custom-schedule-model', 'custom-provider'))
      .toEqual(['custom-schedule-model', 'auto', 'deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'])
  })

  it('does not duplicate default Schedule MCP tool instructions in managed prompts', () => {
    const state = settings()
    state.claw.channels = [{
      id: 'channel-1',
      provider: 'feishu',
      label: 'kun',
      enabled: true,
      model: 'auto',
      threadId: '',
      workspaceRoot: '',
      conversations: [],
      agentProfile: {
        name: 'kun',
        description: '',
        identity: '',
        personality: '',
        userContext: '',
        replyRules: ''
      },
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z'
    }]

    const prompt = buildClawRuntimePrompt(state, 'hi', { channel: state.claw.channels[0] })

    expect(prompt).toContain('[Claw managed instructions]')
    expect(prompt).toContain('[Agent name]\nkun')
    expect(prompt).not.toContain('gui_schedule')
    expect(prompt).not.toContain('scheduled-task tools')
  })

  it('prevents WeChat agents from diagnosing live connection state from stale history', () => {
    const state = settings()
    state.claw.channels = [clawChannel('weixin', 'WorkWise')]

    const prompt = buildClawRuntimePrompt(state, '重启测试', { channel: state.claw.channels[0] })

    expect(prompt).toContain('Do not infer the current WeChat connection state')
    expect(prompt).toContain('send `/status`')
    expect(prompt).not.toContain('user-data')
  })

  it('tells IM agents to create deliverables locally and leave provider upload to WorkWise', () => {
    const state = settings()
    state.claw.channels = [clawChannel('feishu', 'WorkWise')]

    const prompt = buildClawRuntimePrompt(state, '请创建一个 TXT 并作为附件发送', { channel: state.claw.channels[0] })

    expect(prompt).toContain('create the deliverable inside the current workspace')
    expect(prompt).toContain('RailWise AI main process')
    expect(prompt).toContain('Do not search for, call, or implement Feishu, Lark, or WeChat sending APIs')
    expect(prompt).toContain('do not claim attachments are unsupported')
  })

  it('tells Claw agents to use the image tool when image generation is configured', () => {
    const state = settings()
    state.agents.kun.imageGeneration = {
      enabled: true,
      providerId: '',
      protocol: 'openai-images',
      baseUrl: 'https://images.example.test/v1',
      apiKey: 'sk-image',
      model: 'test-image-model',
      defaultSize: '1024x1024',
      timeoutMs: 180000
    }

    const prompt = buildClawRuntimePrompt(state, 'draw a small logo')

    expect(prompt).toContain('Image generation is enabled for this Claw agent')
    expect(prompt).toContain('generate_image')
  })

  it('parses managed IM prompts into compact display text', () => {
    const parsed = parseClawUserPromptForDisplay([
      '[Claw managed instructions]',
      '',
      '[Claw IM agent instructions]',
      '',
      '[Agent name]',
      'kun',
      '',
      '---',
      '[Current user request]',
      '[Feishu / Lark inbound message]',
      'Chat type: p2p',
      'Sender: user-1',
      '',
      'hi'
    ].join('\n'))

    expect(parsed).toMatchObject({
      text: 'hi',
      managed: true,
      inbound: true,
      sender: 'user-1',
      chatType: 'p2p'
    })
  })
})

describe('write inline completion runtime config', () => {
  it('falls back to the General baseUrl when write has no override', () => {
    const state = settings()
    state.provider.baseUrl = 'https://general.example/v1'
    expect(resolveWriteInlineCompletionBaseUrl(state)).toBe('https://general.example/v1')
  })

  it('preserves an explicit write-only baseUrl override', () => {
    const state = settings()
    state.provider.baseUrl = 'https://general.example/v1'
    state.write.inlineCompletion.baseUrl = 'https://write-only.example/v1'
    expect(resolveWriteInlineCompletionBaseUrl(state)).toBe('https://write-only.example/v1')
  })

  it('falls back to the kun model when write keeps the default inline model', () => {
    const state = settings()
    state.agents.kun.model = 'deepseek-chat'
    expect(resolveWriteInlineCompletionModel(state)).toBe('deepseek-flash')
  })

  it('keeps an explicit flash override when write disables inheritance', () => {
    const state = settings()
    state.agents.kun.model = 'deepseek-chat'
    state.write.inlineCompletion.inheritModel = false
    state.write.inlineCompletion.model = 'deepseek-v4-flash'

    expect(resolveWriteInlineCompletionModel(state)).toBe('deepseek-v4-flash')
  })

  it('preserves an explicit request model before any fallback', () => {
    const state = settings()
    state.agents.kun.model = 'deepseek-chat'
    expect(resolveWriteInlineCompletionModel(state, 'deepseek-v4-pro')).toBe('deepseek-v4-pro')
  })

  it('tolerates legacy write inline settings without new override fields', () => {
    const state = settings()
    state.provider.apiKey = 'general-key'
    state.provider.baseUrl = 'https://general.example/v1'
    state.agents.kun.model = 'deepseek-chat'
    const legacyInlineCompletion = { ...state.write.inlineCompletion } as Partial<AppSettingsV1['write']['inlineCompletion']>
    delete legacyInlineCompletion.apiKey
    delete legacyInlineCompletion.baseUrl
    delete legacyInlineCompletion.inheritModel
    delete legacyInlineCompletion.model
    state.write.inlineCompletion = legacyInlineCompletion as AppSettingsV1['write']['inlineCompletion']

    expect(resolveWriteInlineCompletionApiKey(state)).toBe('general-key')
    expect(resolveWriteInlineCompletionBaseUrl(state)).toBe('https://general.example/v1')
    expect(resolveWriteInlineCompletionModel(state)).toBe('deepseek-chat')
  })

  it('treats legacy flash defaults without an inherit flag as inherited', () => {
    const state = settings()
    state.agents.kun.model = 'deepseek-chat'
    const legacyInlineCompletion = {
      ...state.write.inlineCompletion,
      model: 'deepseek-v4-flash'
    } as Partial<AppSettingsV1['write']['inlineCompletion']>
    delete legacyInlineCompletion.inheritModel
    state.write.inlineCompletion = legacyInlineCompletion as AppSettingsV1['write']['inlineCompletion']

    expect(resolveWriteInlineCompletionModel(state)).toBe('deepseek-flash')
  })
})
