// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ReleaseHighlights } from './ReleaseHighlights'

afterEach(() => vi.unstubAllGlobals())

it.each(['0.5.9', '0.5.10', '0.5.11', '0.5.12', '0.6.0', '0.6.1', '0.7.0', '0.7.1', '0.7.2', '0.7.3', '0.7.4'])('presents the %s highlights once, opens in-app modal, and supports dismissal', async (version) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  const getAppVersion = vi.fn(async () => '0.5.8')
  const openExternal = vi.fn(async () => undefined)
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) })
  vi.stubGlobal('workwise', { getAppVersion, openExternal })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(ReleaseHighlights, { key: 'old' })))
    expect(container.textContent).toBe('')
    getAppVersion.mockResolvedValue(version)
    await act(async () => root.render(createElement(ReleaseHighlights, { key: 'first' })))
    expect(container.textContent).toContain(`本版更新 · ${version}`)
    expect(storage.has(`railwise.release-highlights.${version}`)).toBe(false)

    await act(async () => root.render(null))
    await act(async () => root.render(createElement(ReleaseHighlights, { key: 'remounted' })))
    expect(container.textContent).toContain(`本版更新 · ${version}`)
    expect(storage.has(`railwise.release-highlights.${version}`)).toBe(false)

    // Clicking "查看更新说明" opens the in-app structured dialog instead of immediately bouncing to external browser
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="release-highlights-open-modal"]')?.click())
    const modal = container.querySelector('[data-testid="release-highlights-modal"]')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain(`RailWise AI v${version}`)
    expect(openExternal).not.toHaveBeenCalled()

    // Clicking the secondary online link inside modal opens external changelog
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="release-highlights-external-link"]')?.click())
    expect(openExternal).toHaveBeenCalledWith('https://www.railwise.cn/products/railwise-ai/#download')

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="关闭本版更新"]')?.click())
    expect(container.textContent).toBe('')
    expect(storage.get(`railwise.release-highlights.${version}`)).toBe('1')
    await act(async () => root.render(createElement(ReleaseHighlights, { key: 'later' })))
    expect(container.textContent).toBe('')
  } finally {
    await act(async () => root.unmount())
  }
})

it('hides the release banner in Focus Mode and uses crisp ASCII apostrophe in English', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('en')
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) })
  vi.stubGlobal('workwise', { getAppVersion: vi.fn(async () => '0.7.3'), openExternal: vi.fn(async () => undefined) })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(ReleaseHighlights, { focusModeEnabled: false })))
    expect(container.querySelector('[data-testid="release-highlights-banner"]')).not.toBeNull()
    expect(container.textContent).toContain("What's new · 0.7.3")
    expect(container.textContent).not.toContain('What’s new')

    await act(async () => root.render(createElement(ReleaseHighlights, { focusModeEnabled: true })))
    expect(container.querySelector('[data-testid="release-highlights-banner"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
  }
})
