// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import { InitialSetupDialog } from './InitialSetupDialog'

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  setSettings: vi.fn(),
  closeInitialSetup: vi.fn(),
  applyI18nFromSettings: vi.fn(),
  reloadUiSettings: vi.fn(),
  probeRuntime: vi.fn(),
  openWrite: vi.fn()
}))

vi.mock('../agent/runtime-client', () => ({
  rendererRuntimeClient: {
    getSettings: mocks.getSettings,
    setSettings: mocks.setSettings
  }
}))
vi.mock('../lib/apply-theme', () => ({ applyTheme: vi.fn() }))
vi.mock('../store/chat-store', () => ({
  useChatStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    initialSetupMode: 'preview',
    closeInitialSetup: mocks.closeInitialSetup,
    applyI18nFromSettings: mocks.applyI18nFromSettings,
    reloadUiSettings: mocks.reloadUiSettings,
    probeRuntime: mocks.probeRuntime,
    openWrite: mocks.openWrite
  })
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key })
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.getSettings.mockResolvedValue(normalizeAppSettings({
    locale: 'zh',
    theme: 'light',
    provider: { apiKey: '', baseUrl: 'https://api.deepseek.com', providers: [] }
  } as unknown as AppSettingsV1))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('InitialSetupDialog accessibility', () => {
  it('labels the API key visibility toggle and dismisses the dialog on Escape', async () => {
    await act(async () => {
      root.render(createElement(InitialSetupDialog))
      await Promise.resolve()
    })

    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="showSecret"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('title')).toBe('showSecret')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => {
      toggle?.click()
    })
    expect(container.querySelector('button[aria-label="hideSecret"]')?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await Promise.resolve()
    })
    expect(mocks.closeInitialSetup).toHaveBeenCalledOnce()
  })
})
