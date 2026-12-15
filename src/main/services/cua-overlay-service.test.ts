import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { CuaOverlayService, MAC_OVERLAY_WORKSPACE_OPTIONS, computeRectOverlapRatio } from './cua-overlay-service'

function makeFakeWindow() {
  let visible = false
  let destroyed = false
  const scripts: string[] = []
  const win = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    showInactive: vi.fn(() => { visible = true }),
    hide: vi.fn(() => { visible = false }),
    destroy: vi.fn(() => { destroyed = true }),
    setBounds: vi.fn(),
    webContents: {
      executeJavaScript: vi.fn(async (code: string) => { scripts.push(code) })
    }
  } as unknown as BrowserWindow
  return { win, scripts }
}

describe('CuaOverlayService', () => {
  it('renders relative border + click pulse on target display and clears cleanly on idle or disable', async () => {
    const fake = makeFakeWindow()
    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayBoundsFor: () => ({ x: 100, y: 50, width: 1920, height: 1080 }),
      isReducedMotion: () => false
    })

    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'acting',
      appName: 'Calculator',
      windowBounds: { x: 300, y: 200, width: 400, height: 500 },
      deliveryMode: 'background',
      actionPoint: { x: 40, y: 80 },
      updatedAt: '2026-12-15T00:00:00.000Z'
    })

    const payload = service.lastRenderedPayload()
    expect(payload?.border).toEqual({
      x: 200,
      y: 150,
      width: 400,
      height: 500,
      label: 'RailWise AI · Calculator（后台）'
    })
    expect(payload?.pointer).toEqual({ x: 240, y: 230, clickPulse: true })
    expect(fake.win.showInactive).toHaveBeenCalledTimes(1)

    // Idle hides and clears overlay
    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'idle',
      updatedAt: '2026-12-15T00:00:02.000Z'
    })
    expect(service.lastRenderedPayload()).toBeNull()
    expect(fake.win.hide).toHaveBeenCalled()

    // Disabled overlay suppresses further rendering
    service.setEnabled(false)
    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'observing',
      appName: 'Excel',
      windowBounds: { x: 120, y: 80, width: 600, height: 400 },
      updatedAt: '2026-12-15T00:00:05.000Z'
    })
    expect(service.lastRenderedPayload()).toBeNull()
    service.dispose()
  })

  it('arms global emergency stop hotkey and triggers mouse_override when user moves cursor during foreground action', async () => {
    const fake = makeFakeWindow()
    let registeredHandler: (() => void) | undefined
    const unregistered: string[] = []
    let cursor = { x: 340, y: 280 }
    let now = 1_000
    const interrupts: Array<{ threadId?: string; reason: string }> = []

    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayBoundsFor: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      isReducedMotion: () => false,
      getCursorPoint: () => cursor,
      nowMs: () => now,
      registerGlobalStop: (_accel, handler) => {
        registeredHandler = handler
        return true
      },
      unregisterGlobalStop: (accel) => {
        unregistered.push(accel)
        registeredHandler = undefined
      }
    })
    service.setInterruptHandler((evt) => { interrupts.push(evt) })

    await service.applyActivity({
      sessionId: 'cua_2',
      threadId: 'thr_fg',
      phase: 'acting',
      appName: 'Chrome',
      windowBounds: { x: 300, y: 200, width: 600, height: 400 },
      deliveryMode: 'foreground',
      actionPoint: { x: 40, y: 80 },
      updatedAt: '2026-12-15T00:00:00.000Z'
    })
    expect(registeredHandler).toBeDefined()

    // Trigger global shortcut interrupt
    registeredHandler!()
    expect(interrupts).toEqual([{ threadId: 'thr_fg', reason: 'hotkey' }])
    expect(unregistered).toHaveLength(1)

    // Re-arm and simulate physical mouse takeover after grace period
    vi.useFakeTimers()
    try {
      await service.applyActivity({
        sessionId: 'cua_2',
        threadId: 'thr_fg2',
        phase: 'acting',
        appName: 'Chrome',
        windowBounds: { x: 300, y: 200, width: 600, height: 400 },
        deliveryMode: 'foreground',
        actionPoint: { x: 40, y: 80 },
        updatedAt: '2026-12-15T00:00:05.000Z'
      })
      now += 500
      cursor = { x: 600, y: 500 }
      await vi.advanceTimersByTimeAsync(130)
      cursor = { x: 750, y: 620 }
      await vi.advanceTimersByTimeAsync(130)
      expect(interrupts).toContainEqual({ threadId: 'thr_fg2', reason: 'mouse_override' })
    } finally {
      vi.useRealTimers()
      service.dispose()
    }
  })

  it('uses skipTransformProcessType on macOS, suppresses occluded background borders over RailWise, and animates multi-step waypoints in foreground', async () => {
    // Regression guard: macOS setVisibleOnAllWorkspaces MUST skip process type transform so RailWise never loses its Dock icon or drops behind other windows.
    expect(MAC_OVERLAY_WORKSPACE_OPTIONS.skipTransformProcessType).toBe(true)
    expect(computeRectOverlapRatio({ x: 510, y: 507, width: 230, height: 408 }, { x: 320, y: 56, width: 1280, height: 840 })).toBeGreaterThan(0.9)

    const fake = makeFakeWindow()
    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayBoundsFor: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      getMainWindowBounds: () => ({ x: 320, y: 56, width: 1280, height: 840 }),
      isReducedMotion: () => false
    })

    // Background target occluded underneath RailWise AI main window -> suppress ghost box!
    await service.applyActivity({
      sessionId: 'cua_bg',
      threadId: 'thr_bg',
      phase: 'acting',
      appName: '计算器',
      windowBounds: { x: 510, y: 507, width: 230, height: 408 },
      deliveryMode: 'background',
      actionPoint: { x: 50, y: 120 },
      updatedAt: '2026-12-16T00:00:00.000Z'
    })
    expect(service.lastRenderedPayload()).toBeNull()
    expect(fake.win.showInactive).not.toHaveBeenCalled()

    // Foreground target with multi-step waypoints -> renders border + waypoints animation!
    await service.applyActivity({
      sessionId: 'cua_fg',
      threadId: 'thr_fg',
      phase: 'acting',
      appName: '计算器',
      windowBounds: { x: 510, y: 507, width: 230, height: 408 },
      deliveryMode: 'foreground',
      actionWaypoints: [
        { x: 40, y: 260, label: '1' },
        { x: 90, y: 260, label: '2' },
        { x: 190, y: 360, label: '等于' }
      ],
      updatedAt: '2026-12-16T00:00:02.000Z'
    })
    const payload = service.lastRenderedPayload()
    expect(payload?.waypoints).toHaveLength(3)
    expect(payload?.waypoints?.[0]).toEqual({ x: 550, y: 767, clickPulse: true, label: '1' })
    expect(payload?.pointer).toEqual({ x: 700, y: 867, clickPulse: true, label: '等于' })
    expect(fake.win.showInactive).toHaveBeenCalledTimes(1)
    service.dispose()
  })
})
