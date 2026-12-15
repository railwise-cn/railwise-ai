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
})
