// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import i18n from '../i18n'
import { SettingsSidebar } from './SettingsSidebar'
import { GeneralSettingsSection } from './settings-section-general'

it('preserves every settings category and exposes the active category to scrolling and assistive technology', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined)
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container), back = vi.fn()
  function Harness() {
    const [category, setCategory] = useState<'general'|'providers'|'write'|'imageGeneration'|'agents'|'shortcuts'|'claw'|'help'>('general')
    return createElement(SettingsSidebar, { category, setCategory, goBack: back, t: key => key })
  }
  try {
    await act(async () => root.render(createElement(Harness)))
    const categories = [...container.querySelectorAll('nav button')] as HTMLButtonElement[]
    expect(categories.map(button => button.textContent)).toEqual(['general', 'providers', 'write', 'imageGen', 'agents', 'keyboardShortcuts', 'claw', 'help'])
    expect(categories.map(button => button.getAttribute('data-testid'))).toEqual([
      'settings-tab-general',
      'settings-tab-providers',
      'settings-tab-write',
      'settings-tab-imageGeneration',
      'settings-tab-agents',
      'settings-tab-shortcuts',
      'settings-tab-claw',
      'settings-tab-help'
    ])
    for (const button of categories) {
      await act(async () => button.click())
      expect(button.getAttribute('aria-current')).toBe('page')
      expect(container.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    }
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    await act(async () => (container.querySelector('[data-testid="settings-back"]') as HTMLButtonElement).click())
    expect(back).toHaveBeenCalledTimes(1)
  } finally { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() }
})

it('eliminates native selects, names every interactive control, and localizes refresh in GeneralSettingsSection', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  Object.defineProperty(window, 'workwise', {
    configurable: true,
    value: {
      platform: 'darwin',
      listDocumentEngines: vi.fn(async () => []),
      getWorkspaceTrust: vi.fn(async () => ({ workspaceRoot: '/tmp/ws', level: 'workspace-write', revision: 1 })),
      openExternal: vi.fn(async () => undefined)
    }
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const form = normalizeAppSettings({ locale: 'zh', workspaceRoot: '/tmp/ws' } as unknown as AppSettingsV1)
  const t = i18n.getFixedT('zh', 'settings')
  const tCommon = i18n.getFixedT('zh', 'common')
  try {
    await act(async () => {
      root.render(
        createElement(GeneralSettingsSection, {
          ctx: {
            t,
            tCommon,
            form,
            kun: form.agents.kun,
            update: vi.fn(),
            updateKun: vi.fn(),
            selectControlClass: '',
            openOnboardingPreview: vi.fn(),
            pickWorkspace: vi.fn(async () => undefined),
            resetWorkspaceToDefault: vi.fn(),
            workspacePickerError: null,
            guiUpdateInfo: null,
            checkingGuiUpdate: false,
            downloadingGuiUpdate: false,
            installingGuiUpdate: false,
            guiUpdateDownloaded: false,
            guiUpdateProgress: null,
            guiUpdateError: null,
            guiUpdateErrorDetail: undefined,
            checkGuiUpdate: vi.fn(async () => undefined),
            downloadGuiUpdate: vi.fn(async () => undefined),
            installGuiUpdate: vi.fn(async () => undefined),
            logPath: '/tmp/logs',
            logDirOpenError: null,
            setLogDirOpenError: vi.fn()
          }
        })
      )
      await Promise.resolve()
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select')).toHaveLength(0)

    // All 8 former selects are now AccessibleSelect comboboxes with explicit aria-labels and testids
    const comboboxes = [...container.querySelectorAll<HTMLButtonElement>('[role="combobox"]')]
    expect(comboboxes.length).toBeGreaterThanOrEqual(8)
    for (const box of comboboxes) {
      expect((box.getAttribute('aria-label') ?? '').trim()).not.toBe('')
      expect(box.getAttribute('data-testid')).toMatch(/^settings-select-/)
    }

    // Every role="switch" has an explicit non-empty aria-label
    const switches = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    expect(switches.length).toBeGreaterThanOrEqual(6)
    for (const sw of switches) {
      expect((sw.getAttribute('aria-label') ?? '').trim()).not.toBe('')
    }

    // Every input has an accessible name (aria-label or wrapping label text)
    const inputs = [...container.querySelectorAll<HTMLInputElement>('input')]
    for (const input of inputs) {
      const name = (input.getAttribute('aria-label') || input.closest('label')?.textContent || '').trim()
      expect(name).not.toBe('')
    }

    // Document engine refresh button uses localized Chinese label ("刷新"), never raw "refresh"
    const refreshBtn = container.querySelector<HTMLButtonElement>('[data-testid="settings-document-engines-refresh"]')!
    expect(refreshBtn).not.toBeNull()
    expect(refreshBtn.textContent?.trim()).toBe('刷新')
    expect(refreshBtn.textContent?.trim().toLowerCase()).not.toBe('refresh')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    Reflect.deleteProperty(window, 'workwise')
  }
})
