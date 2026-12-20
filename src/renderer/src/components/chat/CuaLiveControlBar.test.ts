// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { cuaActivityStore } from '../../lib/cua-activity-store'
import { CuaLiveControlBar } from './CuaLiveControlBar'

let root: Root
let container: HTMLDivElement
const mockEmergencyStop = vi.fn()
const mockReadPreview = vi.fn()
const mockIcons = vi.fn()
const mockOverlay = vi.fn()

beforeEach(async () => {
  vi.clearAllMocks()
  cuaActivityStore.clearAll()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('en')
  mockEmergencyStop.mockResolvedValue({ ok: true, stopped: true })
  mockReadPreview.mockResolvedValue('data:image/png;base64,BBB=')
  mockIcons.mockResolvedValue({})
  mockOverlay.mockResolvedValue(undefined)
  Object.defineProperty(window, 'workwise', {
    configurable: true,
    value: {
      emergencyStopCuaDriver: mockEmergencyStop,
      readCuaDriverPreviewImage: mockReadPreview,
      resolveCuaDriverAppIcons: mockIcons,
      applyCuaDriverOverlay: mockOverlay
    }
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  cuaActivityStore.clearAll()
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'workwise')
})

describe('CuaLiveControlBar', () => {
  it('displays live window preview, vision switch hint for text-only models, and triggers emergency stop', async () => {
    const onSwitch = vi.fn()
    await act(async () => {
      root.render(
        createElement(CuaLiveControlBar, {
          threadId: 'thr_live_1',
          selectedModel: 'deepseek-v4-pro',
          onSwitchToVisionModel: onSwitch
        })
      )
    })
    // Hidden while idle
    expect(container.querySelector('[data-testid="cua-live-control-bar"]')).toBeNull()

    await act(async () => {
      cuaActivityStore.setActivity({
        sessionId: 'cua_thr_live_1',
        threadId: 'thr_live_1',
        phase: 'acting',
        appName: 'Microsoft Excel',
        windowTitle: 'Monitoring_Report.xlsx',
        deliveryMode: 'background',
        actionKind: 'click',
        actionSummary: 'click · Microsoft Excel',
        previewImagePath: '/tmp/runtime/tool-images/thr_live_1/abc.png',
        updatedAt: '2026-12-15T00:00:00.000Z'
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const bar = container.querySelector('[data-testid="cua-live-control-bar"]')
    expect(bar).not.toBeNull()
    expect(bar?.textContent).toContain('Microsoft Excel')
    expect(bar?.textContent).toContain('Background')
    expect(bar?.textContent).toContain('Switch to DeepSeek V4.1 Flash')
    expect(container.querySelector('img[src="data:image/png;base64,BBB="]')).not.toBeNull()

    const stopBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-emergency-stop-button"]')!
    await act(async () => {
      stopBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockEmergencyStop).toHaveBeenCalledWith('thr_live_1')
    expect(container.querySelector('[data-testid="cua-live-control-bar"]')).toBeNull()
  })

  it('renders interactive setup-needed banner and stops on double Escape', async () => {
    const onOpenWizard = vi.fn()
    await act(async () => {
      root.render(
        createElement(CuaLiveControlBar, {
          threadId: 'thr_setup_1',
          onOpenSetupWizard: onOpenWizard
        })
      )
    })

    await act(async () => {
      cuaActivityStore.setActivity({
        sessionId: 'cua_thr_setup_1',
        threadId: 'thr_setup_1',
        phase: 'setup_needed',
        actionKind: 'needs_permissions',
        actionSummary: '需要拖入辅助功能权限',
        updatedAt: '2026-12-15T00:00:00.000Z'
      })
    })
    const setupBar = container.querySelector('[data-testid="cua-setup-needed-bar"]')
    expect(setupBar).not.toBeNull()
    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-open-setup-wizard-btn"]')!
    await act(async () => { openBtn.click() })
    expect(onOpenWizard).toHaveBeenCalledTimes(1)

    // Switch to acting and press Escape twice within 500ms -> triggers emergency stop
    await act(async () => {
      cuaActivityStore.setActivity({
        sessionId: 'cua_thr_setup_1',
        threadId: 'thr_setup_1',
        phase: 'acting',
        appName: 'Calculator',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-15T00:00:02.000Z'
      })
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await Promise.resolve()
    })
    expect(mockEmergencyStop).toHaveBeenCalledWith('thr_setup_1')
    expect(container.querySelector('[data-testid="cua-interrupt-notice"]')).not.toBeNull()
  })

  it('renders live annotated virtual cursor inside preview and transitions cleanly to a dismissible completed card', async () => {
    const mockFocus = vi.fn().mockResolvedValue(true)
    Object.assign(window.workwise, { focusCuaTargetApp: mockFocus })

    await act(async () => {
      root.render(createElement(CuaLiveControlBar, { threadId: 'thr_cursor_1' }))
    })

    await act(async () => {
      cuaActivityStore.setActivity({
        sessionId: 'cua_thr_cursor_1',
        threadId: 'thr_cursor_1',
        turnId: 'turn_1',
        phase: 'acting',
        appName: '计算器',
        appId: 'com.apple.calculator',
        windowBounds: { x: 510, y: 507, width: 230, height: 408 },
        deliveryMode: 'background',
        actionKind: 'run_steps',
        actionSummary: '操作「计算器」：1 → 2 → 8',
        actionWaypoints: [
          { x: 40, y: 260, label: '1' },
          { x: 90, y: 260, label: '2' }
        ],
        previewImagePath: '/tmp/runtime/tool-images/thr_cursor_1/calc.png',
        updatedAt: '2026-12-16T00:00:00.000Z'
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const cursor = container.querySelector('[data-testid="cua-preview-virtual-cursor"]')
    expect(cursor).not.toBeNull()
    expect(cursor?.textContent).toContain('1')

    const focusBtn = container.querySelector<HTMLButtonElement>('[data-testid="cua-focus-target-btn"]')!
    await act(async () => { focusBtn.click() })
    expect(mockFocus).toHaveBeenCalledWith({ appId: 'com.apple.calculator' })

    // Turn completes -> desktop overlay receives idle with turnId to prevent stale resurrection, in-app card transitions to completed summary
    await act(async () => {
      cuaActivityStore.completeThread('thr_cursor_1')
    })
    expect(mockOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'idle', threadId: 'thr_cursor_1', turnId: 'turn_1' })
    )
    expect(container.querySelector('[data-testid="cua-completed-bar"]')).not.toBeNull()
  })
})
