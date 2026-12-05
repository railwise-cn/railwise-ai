// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MODEL_PROVIDER_ID,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  normalizeAppSettings,
  type AppSettingsPatch,
  type AppSettingsV1
} from '@shared/app-settings'
import { ProvidersSettingsSection } from './settings-section-providers'
import { WriteAgnesImageDialog } from './write/WriteAgnesImageDialog'
import i18n from '../i18n'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'workwise')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ProvidersSettingsSection UX & connection testing', () => {
  it('adds a custom provider without overwriting kun.providerId and supports setting default, external links, and connection test', async () => {
    const patches: AppSettingsPatch[] = []
    const openExternal = vi.fn(async () => undefined)
    const testModelProviderConnection = vi.fn(async () => ({
      ok: true,
      status: 200,
      latencyMs: 182,
      message: 'OK',
      models: ['deepseek-flash', 'deepseek-pro']
    }))
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: {
        openExternal,
        testModelProviderConnection
      }
    })

    const baseProvider = defaultModelProviderSettings()
    const provider = {
      ...baseProvider,
      apiKey: 'sk-live',
      providers: [
        ...baseProvider.providers.map((item) =>
          item.id === DEFAULT_MODEL_PROVIDER_ID ? { ...item, apiKey: 'sk-live' } : item
        ),
        {
          id: 'openai',
          name: 'OpenAI',
          apiKey: '',
          baseUrl: 'https://api.openai.com/v1',
          endpointFormat: 'chat_completions' as const,
          models: ['gpt-4.1']
        }
      ]
    }

    const ctx = {
      t: (key: string) => key,
      form: { locale: 'zh' },
      provider,
      kun: {
        ...defaultManagedRuntimeSettings(),
        providerId: DEFAULT_MODEL_PROVIDER_ID
      },
      update: (patch: AppSettingsPatch) => {
        patches.push(patch)
      },
      showApiKey: false,
      setShowApiKey: vi.fn(),
      selectControlClass: 'select'
    }

    await act(async () => {
      root.render(createElement(ProvidersSettingsSection, { ctx }))
    })

    // Provider list renders configured/missing status and default badge
    expect(container.querySelector('[role="listbox"]')?.textContent).toContain('modelProviderCurrentDefault')
    expect(container.querySelector('[role="listbox"]')?.textContent).toContain('modelProviderStatusConfigured')
    expect(container.querySelector('[role="listbox"]')?.textContent).toContain('modelProviderStatusMissingKey')

    // Click DeepSeek API key link
    const apiKeyLinkBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('modelProviderGetApiKey')
    )!
    await act(async () => {
      apiKeyLinkBtn.click()
    })
    expect(openExternal).toHaveBeenCalledWith('https://platform.deepseek.com/api_keys')

    // Click Test connection and verify latency + 1-click import discovered models
    const testBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('modelProviderTestConnection')
    )!
    await act(async () => {
      testBtn.click()
      await Promise.resolve()
    })
    expect(testModelProviderConnection).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('连接成功 · 182ms')
    const importBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('modelProviderImportModels')
    )!
    expect(importBtn).toBeTruthy()
    await act(async () => {
      importBtn.click()
    })
    expect(patches.at(-1)?.provider?.providers?.find((p) => p.id === DEFAULT_MODEL_PROVIDER_ID)?.models).toContain('deepseek-pro')

    // Add a custom provider -> MUST NOT overwrite kun.providerId
    const addBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('modelProviderAdd') && !btn.textContent?.includes('Preset')
    )!
    await act(async () => {
      addBtn.click()
    })
    expect(patches.at(-1)?.agents?.kun?.providerId).toBeUndefined()
  })
})

describe('WriteAgnesImageDialog unified image model resolution', () => {
  it('loads configured unified imageGeneration.model instead of hardcoding Agnes model', async () => {
    await i18n.changeLanguage('zh')
    const getSettings = vi.fn(async () =>
      normalizeAppSettings({
        agents: {
          kun: {
            imageGeneration: {
              enabled: true,
              providerId: 'custom',
              protocol: 'openai-images',
              baseUrl: 'https://api.openai.com/v1',
              apiKey: 'sk-img',
              model: 'gpt-image-1'
            }
          }
        }
      } as unknown as AppSettingsV1)
    )
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: { getSettings }
    })

    const onGenerate = vi.fn()
    await act(async () => {
      root.render(createElement(WriteAgnesImageDialog, {
        open: true,
        generating: false,
        onClose: vi.fn(),
        onGenerate
      }))
      await Promise.resolve()
      await Promise.resolve()
    })

    const inputs = [...container.querySelectorAll<HTMLInputElement>('input')]
    const modelInput = inputs.find((input) => input.value === 'gpt-image-1')
    expect(modelInput).toBeTruthy()
    expect(container.textContent).toContain('AI 生成配图')
    expect(container.textContent).not.toContain('Agnes')
  })
})
