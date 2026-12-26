import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { defaultManagedRuntimeSettings } from '@shared/app-settings'
import { SettingsSidebar } from './SettingsSidebar'
import { ImageGenerationSettingsSection } from './settings-section-image-generation'

const labels: Record<string, string> = {
  back: 'Back',
  general: 'General',
  write: 'Write',
  agents: 'AI assistant',
  keyboardShortcuts: 'Keyboard shortcuts',
  claw: 'Connect phone',
  settingsFooter: 'Settings',
  imageGen: 'Image generation',
  imageGenEnabled: 'Enable image generation',
  imageGenEnabledDesc: 'Enables agent chats and Write infographics',
  imageGenBaseUrl: 'API base URL',
  imageGenBaseUrlDesc: 'OpenAI-compatible endpoint root',
  imageGenBaseUrlMiniMaxDesc: 'MiniMax image endpoint root',
  imageGenBaseUrlPlaceholder: 'https://api.example.com/v1',
  imageGenBaseUrlMiniMaxPlaceholder: 'https://api.minimaxi.com',
  imageGenApiKey: 'API key',
  imageGenApiKeyDesc: 'Independent image provider key',
  imageGenPresetApiKeyDesc: 'Only your API key is required',
  imageGenPresetApiKeyPlaceholder: 'Paste API key',
  imageGenPresetApiKeyReusedPlaceholder: 'Reusing key from Providers',
  imageGenPresetApiKeyReusedBadge: 'Reusing key from Providers',
  imageGenPresetGetKey: 'Get API key',
  imageGenPresetDefaultsSummary: 'Pre-configured defaults',
  imageGenPresetHintVolcengine: 'Strong at Chinese infographics and layouts',
  imageGenPresetHintDashScope: 'Strong at Chinese typography',
  imageGenPresetHintGemini: 'Strong at infographics and multi-image consistency',
  imageGenPresetHintOpenAi: 'Strong all-round image generation',
  imageGenPresetHintMiniMax: 'Best for text-free covers and scenes',
  imageGenAdvancedShow: 'Customize advanced options',
  imageGenAdvancedHide: 'Hide advanced options',
  imageGenProviderVolcenginePreset: 'Volcengine Seedream (Recommended)',
  imageGenProviderDashScopePreset: 'Alibaba DashScope Qwen-Image / Wan',
  imageGenProviderGeminiPreset: 'Google Gemini Nano Banana',
  imageGenProviderOpenAiPreset: 'OpenAI GPT-Image-1',
  imageGenProviderMiniMaxPreset: 'MiniMax Image-01',
  imageGenProviderCustom: 'Custom image API',
  imageGenProtocolOpenAi: 'OpenAI Images',
  imageGenProtocolDashScope: 'DashScope',
  imageGenProtocolGemini: 'Gemini',
  imageGenProtocolMiniMax: 'MiniMax image_generation',
  imageGenModel: 'Image model',
  imageGenModelDesc: 'Model id sent to the provider',
  imageGenModelMiniMaxDesc: 'MiniMax model id (image-01)',
  imageGenModelPlaceholder: 'gpt-image-1',
  imageGenModelMiniMaxPlaceholder: 'image-01',
  imageGenDefaultSize: 'Default size',
  imageGenDefaultSizeDesc: 'Default size description',
  imageGenTimeout: 'Timeout (ms)',
  imageGenTimeoutDesc: 'Timeout description',
  showSecret: 'Show',
  hideSecret: 'Hide'
}

function t(key: string): string {
  return labels[key] ?? key
}

describe('ImageGenerationSettingsSection', () => {
  it('renders image generation as a standalone shared settings section', () => {
    const html = renderToStaticMarkup(createElement(ImageGenerationSettingsSection, {
      ctx: {
        t,
        kun: {
          ...defaultManagedRuntimeSettings(),
          imageGeneration: {
            enabled: true,
            baseUrl: 'https://images.example.com/v1',
            apiKey: 'sk-image',
            model: 'image-model',
            defaultSize: '1536x1024',
            timeoutMs: 240000
          }
        },
        updateKun: () => undefined
      }
    }))

    expect(html).toContain('Image generation')
    expect(html).toContain('Enables agent chats and Write infographics')
    expect(html).toContain('value="https://images.example.com/v1"')
    expect(html).toContain('value="sk-image"')
    expect(html).toContain('value="image-model"')
    expect(html).toContain('value="1536x1024"')
    expect(html).toContain('value="240000"')
  })

  it('places the image generation tab between Write and AI assistant', () => {
    const html = renderToStaticMarkup(createElement(SettingsSidebar, {
      category: 'imageGeneration',
      goBack: () => undefined,
      setCategory: () => undefined,
      t
    }))

    const writeIndex = html.indexOf('Write')
    const imageIndex = html.indexOf('Image generation')
    const agentsIndex = html.indexOf('AI assistant')
    expect(writeIndex).toBeGreaterThanOrEqual(0)
    expect(imageIndex).toBeGreaterThan(writeIndex)
    expect(agentsIndex).toBeGreaterThan(imageIndex)
  })

  it('shows only API key + defaults summary (with advanced fields collapsed) for built-in 1-key presets like Seedream and MiniMax', () => {
    const seedreamHtml = renderToStaticMarkup(createElement(ImageGenerationSettingsSection, {
      ctx: {
        t,
        kun: {
          ...defaultManagedRuntimeSettings(),
          imageGeneration: {
            enabled: true,
            providerId: 'volcengine',
            protocol: 'openai-images',
            baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
            apiKey: 'ark-secret-key',
            model: 'doubao-seedream-5-0-pro-260628',
            defaultSize: '',
            timeoutMs: 180000
          }
        },
        updateKun: () => undefined
      }
    }))

    expect(seedreamHtml).toContain('Volcengine Seedream (Recommended)')
    expect(seedreamHtml).toContain('Strong at Chinese infographics and layouts')
    expect(seedreamHtml).toContain('value="ark-secret-key"')
    expect(seedreamHtml).toContain('settings-image-gen-preset-defaults-summary')
    expect(seedreamHtml).not.toContain('aria-label="API base URL"')
    expect(seedreamHtml).not.toContain('aria-label="Image model"')

    const minimaxHtml = renderToStaticMarkup(createElement(ImageGenerationSettingsSection, {
      ctx: {
        t,
        kun: {
          ...defaultManagedRuntimeSettings(),
          imageGeneration: {
            enabled: true,
            providerId: 'minimax',
            protocol: 'minimax-image',
            baseUrl: 'https://api.minimaxi.com',
            apiKey: 'mm-secret-key',
            model: 'image-01',
            defaultSize: '',
            timeoutMs: 180000
          }
        },
        updateKun: () => undefined
      }
    }))

    expect(minimaxHtml).toContain('MiniMax Image-01')
    expect(minimaxHtml).toContain('Best for text-free covers and scenes')
    expect(minimaxHtml).toContain('value="mm-secret-key"')
    expect(minimaxHtml).toContain('settings-image-gen-preset-defaults-summary')
    expect(minimaxHtml).toContain('Customize advanced options')
    expect(minimaxHtml).not.toContain('aria-label="API base URL"')
    expect(minimaxHtml).not.toContain('aria-label="Image model"')
    expect(minimaxHtml).not.toContain('aria-label="Default size"')
    expect(minimaxHtml).not.toContain('aria-label="Timeout (ms)"')
  })
})
