// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ManagedCuaDriverConnection } from './ManagedCuaDriverConnection'
import type { ManagedCuaDriverResult } from '@shared/managed-cua-driver'

let root: Root
let container: HTMLDivElement

const mockDiagnose = vi.fn<() => Promise<ManagedCuaDriverResult>>()
const mockInstall = vi.fn<() => Promise<ManagedCuaDriverResult>>()
const mockConfigure = vi.fn()
const mockOpenPerm = vi.fn()
const mockCheckPerm = vi.fn()
const mockUpsertGrant = vi.fn()
const mockRevokeGrant = vi.fn()
const mockIcons = vi.fn()

function baseResult(overrides: Partial<ManagedCuaDriverResult['status']> = {}): ManagedCuaDriverResult {
  return {
    ok: true,
    status: {
      enabled: false,
      userDisabled: false,
      source: 'managed',
      version: '0.76.1',
      executionMode: 'observe',
      deliveryPreference: 'background_first',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      appGrants: [
        {
          appId: 'com.apple.calculator',
          displayName: 'Calculator',
          executablePath: '/System/Applications/Calculator.app',
          decision: 'allow_act',
          scope: 'persistent',
          updatedAt: '2026-12-15T00:00:00.000Z'
        }
      ],
      state: 'needs_permissions',
      revision: 2,
      permissions: {
        platform: 'darwin',
        accessibility: 'denied',
        screenRecording: 'granted',
        uiAutomationReady: true,
        ready: false
      },
      systemInstallation: { found: false },
      ...overrides
    }
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('en')
  mockDiagnose.mockResolvedValue(baseResult())
  mockInstall.mockResolvedValue(baseResult({ state: 'ready', enabled: true, revision: 3 }))
  mockConfigure.mockResolvedValue(baseResult({ state: 'ready', enabled: true, revision: 3 }))
  mockCheckPerm.mockResolvedValue(baseResult().status.permissions)
  mockOpenPerm.mockResolvedValue(undefined)
  mockUpsertGrant.mockResolvedValue(baseResult({ revision: 3 }))
  mockRevokeGrant.mockResolvedValue(baseResult({ appGrants: [], revision: 3 }))
  mockIcons.mockResolvedValue({ '/System/Applications/Calculator.app': 'data:image/png;base64,AAA=' })

  Object.defineProperty(window, 'workwise', {
    configurable: true,
    value: {
      diagnoseCuaDriver: mockDiagnose,
      installCuaDriver: mockInstall,
      configureCuaDriver: mockConfigure,
      checkCuaDriverPermissions: mockCheckPerm,
      openCuaDriverPermissionSettings: mockOpenPerm,
      upsertCuaDriverAppGrant: mockUpsertGrant,
      revokeCuaDriverAppGrant: mockRevokeGrant,
      resolveCuaDriverAppIcons: mockIcons
    }
  })

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'workwise')
})

describe('ManagedCuaDriverConnection', () => {
  it('renders OS permission checks, native app icon grants, and supports opening settings & revoking grants', async () => {
    await act(async () => {
      root.render(createElement(ManagedCuaDriverConnection))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.textContent).toContain('OS permissions required')
    expect(container.textContent).toContain('Accessibility')
    expect(container.textContent).toContain('Screen Recording')
    expect(container.textContent).toContain('Calculator')
    expect(container.textContent).toContain('com.apple.calculator')
    expect(mockIcons).toHaveBeenCalledWith(['/System/Applications/Calculator.app'])

    const openButtons = [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes('Open System Settings'))
    expect(openButtons.length).toBe(2)
    await act(async () => {
      openButtons[0]!.click()
      await Promise.resolve()
    })
    expect(mockOpenPerm).toHaveBeenCalledWith('accessibility')

    const revokeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Revoke app grant"]')
    expect(revokeBtn).not.toBeNull()
    await act(async () => {
      revokeBtn!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockRevokeGrant).toHaveBeenCalledWith({ appId: 'com.apple.calculator', expectedRevision: 2 })
    expect(container.textContent).toContain('No saved app grants yet')
  })
})
