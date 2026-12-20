// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import type { ManagedCuaDriverResult, ManagedCuaDriverStatus } from '@shared/managed-cua-driver'
import { CuaComposerPopover } from './CuaComposerPopover'

let root: Root
let container: HTMLDivElement

const mockDiagnose = vi.fn<() => Promise<ManagedCuaDriverResult>>()
const mockConfigure = vi.fn()
const mockCompleteSetup = vi.fn()
const mockSelfTest = vi.fn()
const mockOpenDragHelper = vi.fn()
const mockRelaunch = vi.fn()

function readyStatus(overrides: Partial<ManagedCuaDriverStatus> = {}): ManagedCuaDriverStatus {
  return {
    enabled: true,
    userDisabled: false,
    source: 'managed',
    executablePath: '/app/sidecars/cua-driver/cua-driver',
    version: '0.76.1',
    executionMode: 'act',
    deliveryPreference: 'smart_background',
    showVisualOverlay: true,
    showLivePreview: true,
    blockedAppIds: [],
    appGrants: [],
    state: 'ready',
    revision: 2,
    permissions: {
      platform: 'darwin',
      accessibility: 'granted',
      screenRecording: 'granted',
      uiAutomationReady: true,
      ready: true
    },
    systemInstallation: { found: false },
    ...overrides
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  mockDiagnose.mockResolvedValue({ ok: true, status: readyStatus() })
  mockConfigure.mockImplementation(async (req) => ({
    ok: true,
    status: readyStatus({
      enabled: req.enabled,
      userDisabled: !req.enabled,
      state: req.enabled ? 'ready' : 'disabled',
      deliveryPreference: req.deliveryPreference,
      revision: req.expectedRevision + 1
    })
  }))
  mockCompleteSetup.mockResolvedValue({ ok: true, status: readyStatus({ revision: 3 }) })
  mockSelfTest.mockResolvedValue({
    ok: true,
    checkedAt: '2026-12-16T00:00:00.000Z',
    accessibility: true,
    screenRecording: true,
    screenRecordingNeedsRestart: false,
    appCount: 118,
    message: '已连通'
  })
  mockOpenDragHelper.mockResolvedValue(undefined)
  mockRelaunch.mockResolvedValue(undefined)

  Object.defineProperty(window, 'workwise', {
    configurable: true,
    value: {
      diagnoseCuaDriver: mockDiagnose,
      configureCuaDriver: mockConfigure,
      completeCuaDriverSetup: mockCompleteSetup,
      runCuaDriverSelfTest: mockSelfTest,
      openCuaDriverDragHelper: mockOpenDragHelper,
      relaunchForCuaDriverPermissions: mockRelaunch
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

describe('CuaComposerPopover', () => {
  it('supports instant ON/OFF toggle, Background vs Live Cursor mode switching, and live connection check', async () => {
    const onClose = vi.fn()
    const onStatusChanged = vi.fn()
    const onOpenGuide = vi.fn()

    await act(async () => {
      root.render(
        createElement(CuaComposerPopover, {
          open: true,
          status: readyStatus(),
          onClose,
          onStatusChanged,
          onOpenPermissionGuide: onOpenGuide
        })
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const popover = container.querySelector('[data-testid="cua-composer-popover"]')
    expect(popover).not.toBeNull()
    expect(popover?.textContent).toContain('已就绪')
    expect(popover?.textContent).toContain('辅助功能')
    expect(popover?.textContent).toContain('屏幕录制')

    // Switch to Foreground Live Cursor mode
    const fgBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-mode-foreground"]')!
    await act(async () => {
      fgBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockConfigure).toHaveBeenCalledWith(expect.objectContaining({ deliveryPreference: 'foreground' }))

    // Run live connection self-test
    const testBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-popover-selftest-btn"]')!
    await act(async () => {
      testBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockSelfTest).toHaveBeenCalledTimes(1)
    expect(popover?.textContent).toContain('118')

    // Toggle OFF
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="cua-popover-toggle"]')!
    await act(async () => {
      toggle.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockConfigure).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  it('launches floating drag helper directly when macOS permissions are missing', async () => {
    const missingStatus = readyStatus({
      enabled: false,
      state: 'needs_permissions',
      permissions: {
        platform: 'darwin',
        accessibility: 'denied',
        screenRecording: 'denied',
        uiAutomationReady: true,
        ready: false
      }
    })
    mockDiagnose.mockResolvedValue({ ok: true, status: missingStatus })

    await act(async () => {
      root.render(
        createElement(CuaComposerPopover, {
          open: true,
          status: missingStatus,
          onClose: vi.fn(),
          onStatusChanged: vi.fn(),
          onOpenPermissionGuide: vi.fn()
        })
      )
      await Promise.resolve()
    })

    const grantAcc = container.querySelector<HTMLButtonElement>('[data-testid="cua-popover-grant-accessibility"]')!
    await act(async () => {
      grantAcc.click()
      await Promise.resolve()
    })
    expect(mockOpenDragHelper).toHaveBeenCalledWith('accessibility')
  })

  it('surfaces an actionable banner when Computer Use is enabled in observe-only mode', async () => {
    const observeStatus = readyStatus({
      executionMode: 'observe',
      deliveryPreference: 'foreground'
    })
    mockDiagnose.mockResolvedValue({ ok: true, status: observeStatus })

    await act(async () => {
      root.render(
        createElement(CuaComposerPopover, {
          open: true,
          status: observeStatus,
          onClose: vi.fn(),
          onStatusChanged: vi.fn(),
          onOpenPermissionGuide: vi.fn()
        })
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const banner = container.querySelector('[data-testid="cua-popover-observe-only-banner"]')
    expect(banner).not.toBeNull()
    const enableBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-popover-enable-act-btn"]')!
    await act(async () => {
      enableBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockConfigure).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      executionMode: 'act'
    }))
  })
})
