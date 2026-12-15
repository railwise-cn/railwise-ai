// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { CuaSetupWizardModal } from './CuaSetupWizardModal'
import type { ManagedCuaDriverResult } from '@shared/managed-cua-driver'

let root: Root
let container: HTMLDivElement

const mockDiagnose = vi.fn<() => Promise<ManagedCuaDriverResult>>()
const mockInstall = vi.fn<() => Promise<ManagedCuaDriverResult>>()
const mockRequestPerm = vi.fn()
const mockResetPerm = vi.fn()
const mockCheckPerm = vi.fn()
const mockStartDrag = vi.fn()
const mockSetPinned = vi.fn()
const mockOpenDragHelper = vi.fn()
const mockCloseDragHelper = vi.fn()
const mockReveal = vi.fn()
const mockRelaunch = vi.fn()
const mockSelfTest = vi.fn()
const mockCompleteSetup = vi.fn()

function macResult(overrides: Partial<ManagedCuaDriverResult['status']> = {}): ManagedCuaDriverResult {
  return {
    ok: true,
    status: {
      enabled: false,
      userDisabled: false,
      source: 'managed',
      executablePath: '/Users/test/.workwise/tools/cua-driver/cua-driver',
      version: '0.76.1',
      executionMode: 'observe',
      deliveryPreference: 'smart_background',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      appGrants: [],
      state: 'needs_permissions',
      revision: 1,
      permissions: {
        platform: 'darwin',
        accessibility: 'denied',
        screenRecording: 'denied',
        uiAutomationReady: true,
        ready: false,
        dragTarget: {
          supported: true,
          appPath: '/Applications/RailWise AI.app',
          appName: 'RailWise AI.app',
          bundleId: 'com.railwise.ai.test',
          iconDataUrl: 'data:image/png;base64,AAA=',
          isPackagedApp: true
        }
      },
      systemInstallation: { found: false },
      ...overrides
    }
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  mockDiagnose.mockResolvedValue(macResult())
  mockInstall.mockResolvedValue(macResult())
  mockRequestPerm.mockResolvedValue(macResult().status.permissions)
  mockResetPerm.mockResolvedValue(macResult().status.permissions)
  mockCheckPerm.mockResolvedValue(macResult().status.permissions)
  mockSetPinned.mockResolvedValue(undefined)
  mockOpenDragHelper.mockResolvedValue(undefined)
  mockCloseDragHelper.mockResolvedValue(undefined)
  mockReveal.mockResolvedValue(undefined)
  mockRelaunch.mockResolvedValue(undefined)
  mockSelfTest.mockResolvedValue({
    ok: true,
    checkedAt: '2026-12-15T00:00:00.000Z',
    responsibleBundleId: 'com.railwise.ai.test',
    accessibility: true,
    screenRecording: true,
    screenRecordingNeedsRestart: false,
    appCount: 42,
    message: '实机自检通过'
  })
  mockCompleteSetup.mockResolvedValue(macResult({
    enabled: true,
    executionMode: 'act',
    state: 'ready',
    permissions: {
      ...macResult().status.permissions,
      accessibility: 'granted',
      screenRecording: 'granted',
      ready: true
    }
  }))

  Object.defineProperty(window, 'workwise', {
    configurable: true,
    value: {
      diagnoseCuaDriver: mockDiagnose,
      installCuaDriver: mockInstall,
      requestCuaDriverPermission: mockRequestPerm,
      resetCuaDriverMacPermission: mockResetPerm,
      checkCuaDriverPermissions: mockCheckPerm,
      startCuaDriverAppDrag: mockStartDrag,
      setCuaDriverGuidePinned: mockSetPinned,
      openCuaDriverDragHelper: mockOpenDragHelper,
      closeCuaDriverDragHelper: mockCloseDragHelper,
      revealCuaDriverAppInFinder: mockReveal,
      relaunchForCuaDriverPermissions: mockRelaunch,
      runCuaDriverSelfTest: mockSelfTest,
      completeCuaDriverSetup: mockCompleteSetup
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

describe('CuaSetupWizardModal', () => {
  it('hides driver install step when bundled, opens floating side-car drag helper without pinning main window, starts native drag, and resets stale TCC', async () => {
    const onClose = vi.fn()
    await act(async () => {
      root.render(createElement(CuaSetupWizardModal, { open: true, onClose }))
      await Promise.resolve()
      await Promise.resolve()
    })

    const modal = container.querySelector('[data-testid="cua-setup-wizard-modal"]')
    expect(modal).not.toBeNull()
    // Zero-download UX: bundled/installed driver hides the driver install step
    expect(modal?.textContent).not.toContain('安装驱动')
    const dragTile = container.querySelector<HTMLDivElement>('[data-testid="cua-drag-tile-accessibility"]')
    expect(dragTile).not.toBeNull()
    expect(dragTile?.getAttribute('draggable')).toBe('true')
    expect(dragTile?.textContent).toContain('RailWise AI.app')

    // Drag start invokes synchronous native Electron startDrag bridge
    await act(async () => {
      const evt = new Event('dragstart', { bubbles: true, cancelable: true })
      dragTile!.dispatchEvent(evt)
    })
    expect(mockStartDrag).toHaveBeenCalledTimes(1)

    // Clicking Open Settings NEVER pins the large main window; instead launches the compact floating drag helper
    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-open-settings-accessibility"]')!
    await act(async () => {
      openBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockSetPinned).toHaveBeenCalledWith(false)
    expect(mockSetPinned).not.toHaveBeenCalledWith(true)
    expect(mockOpenDragHelper).toHaveBeenCalledWith('accessibility')

    // Stale TCC reset button works without pinning main window
    const resetBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-reset-tcc-accessibility"]')!
    await act(async () => {
      resetBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockResetPerm).toHaveBeenCalledWith('accessibility')
  })

  it('runs live self-test on final step and calls completeCuaDriverSetup on finish', async () => {
    mockDiagnose.mockResolvedValue(macResult({
      state: 'disabled',
      permissions: {
        ...macResult().status.permissions,
        accessibility: 'granted',
        screenRecording: 'granted',
        ready: true
      }
    }))
    const onClose = vi.fn()
    await act(async () => {
      root.render(createElement(CuaSetupWizardModal, { open: true, onClose }))
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockSelfTest).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('实机自检通过')
    const finishBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-wizard-finish-btn"]')!
    await act(async () => {
      finishBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockCompleteSetup).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('preserves manual step navigation across parent re-renders with inline callbacks', async () => {
    mockDiagnose.mockResolvedValue(macResult({
      state: 'not_installed',
      executablePath: undefined
    }))
    await act(async () => {
      root.render(createElement(CuaSetupWizardModal, { open: true, onClose: () => undefined, onReadyChanged: () => undefined }))
      await Promise.resolve()
      await Promise.resolve()
    })

    const step2Btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('辅助功能'))!
    await act(async () => {
      step2Btn.click()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="cua-drag-tile-accessibility"]')).not.toBeNull()

    // Re-render with fresh inline callbacks (simulating parent state update)
    await act(async () => {
      root.render(createElement(CuaSetupWizardModal, { open: true, onClose: () => undefined, onReadyChanged: () => undefined }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="cua-drag-tile-accessibility"]')).not.toBeNull()
    expect(mockDiagnose).toHaveBeenCalledTimes(1)
  })
})
