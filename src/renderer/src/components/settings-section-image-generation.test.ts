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
  imageGenMiniMaxApiKeyDesc: 'Only your MiniMax API key is required',
  imageGenMiniMaxApiKeyPlaceholder: 'Paste MiniMax API key',
  imageGenMiniMaxApiKeyReusedPlaceholder: 'Reusing key from Providers',
  imageGenMiniMaxApiKeyReusedBadge: 'Reusing MiniMax key from Providers',
  imageGenMiniMaxGetKey: 'Get MiniMax API key',
  imageGenMiniMaxDefaultsSummary: 'Pre-configured MiniMax defaults',
  imageGenAdvancedShow: 'Customize advanced options',
  imageGenAdvancedHide: 'Hide advanced options',
  imageGenProviderMiniMaxPreset: 'MiniMax (Recommended)',
  imageGenProviderCustom: 'Custom image API',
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

  it('shows only API key + defaults summary (with advanced fields collapsed) when MiniMax preset is selected', () => {
    const html = renderToStaticMarkup(createElement(ImageGenerationSettingsSection, {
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

    expect(html).toContain('MiniMax (Recommended)')
    expect(html).toContain('Only your MiniMax API key is required')
    expect(html).toContain('value="mm-secret-key"')
    expect(html).toContain('settings-image-gen-minimax-defaults-summary')
    expect(html).toContain('Customize advanced options')
    // Advanced fields stay hidden by default so the user only fills the API key
    expect(html).not.toContain('aria-label="API base URL"')
    expect(html).not.toContain('aria-label="Image model"')
    expect(html).not.toContain('aria-label="Default size"')
    expect(html).not.toContain('aria-label="Timeout (ms)"')
  })
})
