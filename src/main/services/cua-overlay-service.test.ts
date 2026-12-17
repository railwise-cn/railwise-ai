import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  CuaOverlayService,
  HUD_HEIGHT,
  HUD_WIDTH,
  MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL,
  MAC_OVERLAY_WORKSPACE_OPTIONS,
  computeHudBounds,
  computeRectOverlapRatio,
  distanceToPolyline,
  shouldEnableContentProtection
} from './cua-overlay-service'

function makeFakeWindow() {
  let visible = false
  let destroyed = false
  const scripts: string[] = []
  const sent: unknown[] = []
  const win = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    showInactive: vi.fn(() => { visible = true }),
    hide: vi.fn(() => { visible = false }),
    destroy: vi.fn(() => { destroyed = true; visible = false }),
    setBounds: vi.fn(),
    webContents: {
      id: 101,
      send: vi.fn((_ch: string, payload: unknown) => { sent.push(payload) }),
      executeJavaScript: vi.fn(async (code: string) => { scripts.push(code) })
    }
  } as unknown as BrowserWindow
  return { win, scripts, sent, isDestroyed: () => destroyed, isVisible: () => visible }
}

describe('CuaOverlayService (clickable top HUD pill)', () => {
  it('renders a compact top-center pill without full-screen border or fake cursor, and destroys cleanly on idle/disable', async () => {
    const fake = makeFakeWindow()
    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      isReducedMotion: () => false,
      enableIpc: false
    })

    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'acting',
      appName: '画图',
      deliveryMode: 'foreground',
      actionKind: 'draw_path',
      actionSummary: '绘制「兔子圆脸」',
      actionPoint: { x: 960, y: 540 },
      updatedAt: '2026-12-17T00:00:00.000Z'
    })

    const payload = service.lastRenderedPayload()
    expect(payload).not.toBeNull()
    expect(payload?.border).toBeNull()
    expect(payload?.pointer).toBeNull()
    expect(payload?.dockPosition).toBe('top')
    expect(payload?.bounds.width).toBe(HUD_WIDTH)
    expect(payload?.bounds.height).toBe(HUD_HEIGHT)
    expect(payload?.hud.statusText).toBe('绘制「兔子圆脸」')
    expect(fake.win.showInactive).toHaveBeenCalledTimes(1)

    // Idle destroys window completely — zero transparent ghost window left behind!
    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'idle',
      updatedAt: '2026-12-17T00:00:02.000Z'
    })
    expect(service.lastRenderedPayload()).toBeNull()
    expect(fake.win.destroy).toHaveBeenCalledTimes(1)
    expect(fake.isDestroyed()).toBe(true)

    // Disabled HUD suppresses further rendering
    const fake2 = makeFakeWindow()
    const disabledService = new CuaOverlayService({
      createWindow: async () => fake2.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      enableIpc: false
    })
    disabledService.setEnabled(false)
    await disabledService.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'observing',
      appName: 'Excel',
      deliveryMode: 'foreground',
      updatedAt: '2026-12-17T00:00:05.000Z'
    })
    expect(disabledService.lastRenderedPayload()).toBeNull()
    expect(fake2.win.showInactive).not.toHaveBeenCalled()
    service.dispose()
    disabledService.dispose()
  })

  it('enables OS capture exclusion on macOS and Windows 10 2004+/11 and auto-dodges when clicks enter top pill zone', () => {
    expect(shouldEnableContentProtection('darwin', '24.1.0')).toBe(true)
    expect(shouldEnableContentProtection('win32', '10.0.22631')).toBe(true)
    expect(shouldEnableContentProtection('win32', '10.0.19041')).toBe(true)
    expect(shouldEnableContentProtection('win32', '10.0.18362')).toBe(false)
    expect(MAC_OVERLAY_WORKSPACE_OPTIONS.skipTransformProcessType).toBe(true)
    expect(MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL).toBe('pop-up-menu')
    expect(computeRectOverlapRatio({ x: 510, y: 507, width: 230, height: 408 }, { x: 320, y: 56, width: 1280, height: 840 })).toBeGreaterThan(0.9)
    expect(distanceToPolyline({ x: 500, y: 400 }, [{ x: 300, y: 400 }, { x: 700, y: 400 }])).toBe(0)

    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    // Center canvas click -> stays docked top-center
    const normal = computeHudBounds(workArea, [{ x: 960, y: 540 }])
    expect(normal.dockPosition).toBe('top')
    expect(normal.bounds.y).toBeLessThan(100)

    // Paint ribbon click near top-center -> dodges smoothly to bottom-center!
    const dodged = computeHudBounds(workArea, [{ x: 960, y: 36 }])
    expect(dodged.dockPosition).toBe('bottom')
    expect(dodged.bounds.y).toBeGreaterThan(900)
  })

  it('prevents async applyActivity/clear race via monotonic lifecycleEpoch so cleared HUD never resurrects', async () => {
    const fake = makeFakeWindow()
    let markEntered!: () => void
    const enteredCreateWindow = new Promise<void>((resolve) => { markEntered = resolve })
    let releaseWindow!: () => void
    const windowReady = new Promise<void>((resolve) => { releaseWindow = resolve })
    const service = new CuaOverlayService({
      createWindow: async () => {
        markEntered()
        await windowReady
        return fake.win
      },
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      enableIpc: false
    })

    const pendingApply = service.applyActivity({
      sessionId: 'cua_race',
      threadId: 'thr_race',
      phase: 'observing',
      appName: 'chrome.exe',
      deliveryMode: 'foreground',
      updatedAt: '2026-12-17T00:00:00.000Z'
    })

    // Wait until createWindow is in-flight, then clear() before it resolves!
    await enteredCreateWindow
    service.clear()
    releaseWindow()
    await pendingApply

    // Stale async window must be destroyed immediately and NEVER shown!
    expect(fake.win.showInactive).not.toHaveBeenCalled()
    expect(fake.win.destroy).toHaveBeenCalledTimes(1)
    expect(service.lastRenderedPayload()).toBeNull()
    service.dispose()
  })

  it('triggers mouse_override in BOTH observing and acting phases with Windows 150% DPI mapping, while ignoring HUD hover and drag path', async () => {
    const fake = makeFakeWindow()
    let cursorDip = { x: 600, y: 400 }
    let now = 1_000
    const interrupts: Array<{ threadId?: string; reason: string }> = []

    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      isReducedMotion: () => false,
      platform: 'win32',
      // Simulate 150% Windows DPI: physical pixels / 1.5 -> logical DIPs
      screenToDipPoint: (pt) => ({ x: Math.round(pt.x / 1.5), y: Math.round(pt.y / 1.5) }),
      getCursorPoint: () => cursorDip,
      nowMs: () => now,
      registerGlobalStop: () => true,
      unregisterGlobalStop: () => undefined,
      enableIpc: false
    })
    service.setInterruptHandler((evt) => { interrupts.push(evt) })

    vi.useFakeTimers()
    try {
      // 1. OBSERVING phase: moving physical mouse must trigger mouse_override (fixing v0.6.3 bug!)
      await service.applyActivity({
        sessionId: 'cua_obs',
        threadId: 'thr_obs',
        phase: 'observing',
        appName: 'chrome.exe',
        deliveryMode: 'foreground',
        actionKind: 'get_desktop_state',
        updatedAt: '2026-12-17T00:00:00.000Z'
      })
      now += 300
      cursorDip = { x: 650, y: 420 }
      await vi.advanceTimersByTimeAsync(60)
      cursorDip = { x: 710, y: 460 }
      await vi.advanceTimersByTimeAsync(60)
      expect(interrupts).toContainEqual({ threadId: 'thr_obs', reason: 'mouse_override' })
      expect(fake.isDestroyed()).toBe(true)

      // 2. ACTING phase (Windows 150% DPI): drag from physical (900, 600) -> (1500, 600)
      // maps to DIP (600, 400) -> (1000, 400). Cursor along DIP path must NOT false-abort!
      const fake2 = makeFakeWindow()
      const service2 = new CuaOverlayService({
        createWindow: async () => fake2.win,
        displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
        platform: 'win32',
        screenToDipPoint: (pt) => ({ x: Math.round(pt.x / 1.5), y: Math.round(pt.y / 1.5) }),
        getCursorPoint: () => cursorDip,
        nowMs: () => now,
        registerGlobalStop: () => true,
        unregisterGlobalStop: () => undefined,
        enableIpc: false
      })
      const interrupts2: Array<{ threadId?: string; reason: string }> = []
      service2.setInterruptHandler((evt) => { interrupts2.push(evt) })

      cursorDip = { x: 600, y: 400 }
      await service2.applyActivity({
        sessionId: 'cua_act',
        threadId: 'thr_act',
        phase: 'acting',
        appName: '画图',
        deliveryMode: 'foreground',
        actionKind: 'draw_path',
        actionWaypoints: [
          { x: 900, y: 600, label: '起笔' },
          { x: 1500, y: 600, label: '收笔' }
        ],
        actionPoint: { x: 1500, y: 600 },
        updatedAt: '2026-12-17T00:00:05.000Z'
      })
      now += 400
      cursorDip = { x: 800, y: 400 } // Exact DIP midpoint on trajectory!
      await vi.advanceTimersByTimeAsync(60)
      cursorDip = { x: 980, y: 400 } // Near DIP endpoint on trajectory!
      await vi.advanceTimersByTimeAsync(60)
      expect(interrupts2).toHaveLength(0)

      // Hovering inside top HUD pill bounds must NOT trip mouse_override either (lets user click 回到应用!)
      const hudRect = service2.lastRenderedPayload()!.bounds
      cursorDip = { x: hudRect.x + 80, y: hudRect.y + 20 }
      await vi.advanceTimersByTimeAsync(60)
      cursorDip = { x: hudRect.x + 120, y: hudRect.y + 20 }
      await vi.advanceTimersByTimeAsync(60)
      expect(interrupts2).toHaveLength(0)

      // Pulling mouse far away from path outside HUD pill -> immediate takeover!
      cursorDip = { x: 980, y: 760 }
      await vi.advanceTimersByTimeAsync(60)
      cursorDip = { x: 1060, y: 840 }
      await vi.advanceTimersByTimeAsync(60)
      expect(interrupts2).toContainEqual({ threadId: 'thr_act', reason: 'mouse_override' })
      service2.dispose()
    } finally {
      vi.useRealTimers()
      service.dispose()
    }
  })

  it('auto-hides main window on foreground start, restores on completion/stop/button, and cleans up on 45s watchdog', async () => {
    const fake = makeFakeWindow()
    let minimized = false
    const hideForCua = vi.fn(() => { minimized = true })
    const restoreAfterCua = vi.fn(() => { minimized = false })
    const interrupts: Array<{ threadId?: string; reason: string }> = []

    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      mainWindowCoordinator: {
        isVisible: () => true,
        isMinimized: () => minimized,
        hideForCua,
        restoreAfterCua
      },
      registerGlobalStop: () => true,
      unregisterGlobalStop: () => undefined,
      enableIpc: false,
      watchdogMs: 5_000
    })
    service.setInterruptHandler((evt) => { interrupts.push(evt) })

    // Foreground activity tucks main window
    await service.applyActivity({
      sessionId: 'cua_mw',
      threadId: 'thr_mw',
      phase: 'observing',
      deliveryMode: 'foreground',
      updatedAt: '2026-12-17T00:00:00.000Z'
    })
    expect(hideForCua).toHaveBeenCalledTimes(1)
    expect(service.isMainWindowAutoHidden()).toBe(true)

    // Clicking HUD close (×) stops takeover, destroys HUD, and restores main window
    service.handleHudStop('hud_dismiss')
    expect(interrupts).toEqual([{ threadId: 'thr_mw', reason: 'hud_dismiss' }])
    expect(restoreAfterCua).toHaveBeenCalledTimes(1)
    expect(service.isMainWindowAutoHidden()).toBe(false)
    expect(fake.isDestroyed()).toBe(true)

    // Watchdog auto-destroys HUD & restores main window if no new event arrives
    vi.useFakeTimers()
    try {
      const fake2 = makeFakeWindow()
      const service2 = new CuaOverlayService({
        createWindow: async () => fake2.win,
        displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
        mainWindowCoordinator: {
          isVisible: () => true,
          isMinimized: () => minimized,
          hideForCua,
          restoreAfterCua
        },
        enableIpc: false,
        watchdogMs: 5_000
      })
      await service2.applyActivity({
        sessionId: 'cua_wd',
        threadId: 'thr_wd',
        phase: 'acting',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-17T00:00:10.000Z'
      })
      expect(fake2.isDestroyed()).toBe(false)
      await vi.advanceTimersByTimeAsync(5_100)
      expect(fake2.isDestroyed()).toBe(true)
      expect(restoreAfterCua).toHaveBeenCalledTimes(2)
      service2.dispose()
    } finally {
      vi.useRealTimers()
      service.dispose()
    }
  })
})
