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
  formatGlobalStopShortcutLabel,
  globalStopShortcutCandidates,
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

  it('never false-aborts on cursor movement, uses non-reserved Windows global shortcut, and suppresses stale stopped-turn HUD resurrection', async () => {
    // 1. Platform shortcuts avoid Windows Task Manager's reserved Ctrl+Shift+Esc
    expect(globalStopShortcutCandidates('darwin')[0]).toBe('CommandOrControl+Shift+Escape')
    expect(globalStopShortcutCandidates('win32')[0]).toBe('CommandOrControl+Shift+Backspace')
    expect(globalStopShortcutCandidates('win32')).not.toContain('CommandOrControl+Shift+Escape')
    expect(formatGlobalStopShortcutLabel('darwin')).toBe('Cmd+Shift+Esc')
    expect(formatGlobalStopShortcutLabel('win32')).toBe('Ctrl+Shift+Backspace')

    // 2. Windows fallback shortcut succeeds when primary is claimed, and cursor moves do NOT abort
    const registered: string[] = []
    const unregistered: string[] = []
    let registeredHandler: (() => void) | undefined
    const interrupts: Array<{ threadId?: string; reason: string }> = []
    const fake = makeFakeWindow()
    let now = 1_700_000_000_000

    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      platform: 'win32',
      nowMs: () => now,
      registerGlobalStop: (accel, handler) => {
        registered.push(accel)
        if (accel === 'CommandOrControl+Shift+Backspace') return false
        registeredHandler = handler
        return true
      },
      unregisterGlobalStop: (accel) => { unregistered.push(accel) },
      enableIpc: false
    })
    service.setInterruptHandler((evt) => { interrupts.push(evt) })

    await service.applyActivity({
      sessionId: 'cua_win',
      threadId: 'thr_win',
      turnId: 'turn_1',
      phase: 'acting',
      appName: '画图',
      deliveryMode: 'foreground',
      actionKind: 'draw_path',
      actionSummary: '绘制「马背」',
      updatedAt: new Date(now).toISOString()
    })
    expect(registered).toEqual(['CommandOrControl+Shift+Backspace', 'Alt+Shift+X'])
    expect(service.registeredGlobalStopShortcut()).toBe('Alt+Shift+X')
    expect(interrupts).toHaveLength(0)

    // Trigger explicit hotkey stop -> destroys HUD, unregisters exact fallback shortcut, marks turn_1 stopped
    now += 500
    registeredHandler?.()
    expect(interrupts).toEqual([{ threadId: 'thr_win', reason: 'hotkey' }])
    expect(unregistered).toEqual(['Alt+Shift+X'])
    expect(fake.isDestroyed()).toBe(true)

    // 3. Stale/delayed SSE event from stopped turn_1 MUST NOT resurrect the HUD!
    const fakeStale = makeFakeWindow()
    const createSpy = vi.fn(async () => fakeStale.win)
    const service2 = new CuaOverlayService({
      createWindow: createSpy,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      nowMs: () => now,
      registerGlobalStop: () => true,
      unregisterGlobalStop: () => undefined,
      enableIpc: false
    })
    await service2.applyActivity({
      sessionId: 'cua_stale',
      threadId: 'thr_stale',
      turnId: 'turn_old',
      phase: 'observing',
      actionSummary: '截取桌面画面',
      deliveryMode: 'foreground',
      updatedAt: new Date(now).toISOString()
    })
    expect(createSpy).toHaveBeenCalledTimes(1)

    now += 200
    service2.handleHudStop('hud_stop')
    expect(fakeStale.isDestroyed()).toBe(true)

    // Delayed SSE packet for turn_old arrives 100ms later -> strictly ignored!
    await service2.applyActivity({
      sessionId: 'cua_stale',
      threadId: 'thr_stale',
      turnId: 'turn_old',
      phase: 'observing',
      actionSummary: '截取桌面画面',
      deliveryMode: 'foreground',
      updatedAt: new Date(now + 100).toISOString()
    })
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(service2.lastRenderedPayload()).toBeNull()

    // Fresh turn_new opens HUD normally!
    const fakeFresh = makeFakeWindow()
    createSpy.mockResolvedValueOnce(fakeFresh.win)
    await service2.applyActivity({
      sessionId: 'cua_stale',
      threadId: 'thr_stale',
      turnId: 'turn_new',
      phase: 'acting',
      actionSummary: '绘制「骏马」',
      deliveryMode: 'foreground',
      updatedAt: new Date(now + 500).toISOString()
    })
    expect(createSpy).toHaveBeenCalledTimes(2)
    expect(service2.lastRenderedPayload()?.hud.statusText).toBe('绘制「骏马」')

    service.dispose()
    service2.dispose()
  })

  it('auto-hides main window with unthrottled renderer during CUA, restores throttling & window on stop/button/watchdog', async () => {
    const fake = makeFakeWindow()
    let minimized = false
    const hideForCua = vi.fn(() => { minimized = true })
    const restoreAfterCua = vi.fn(() => { minimized = false })
    const setBackgroundThrottling = vi.fn()
    const interrupts: Array<{ threadId?: string; reason: string }> = []

    const service = new CuaOverlayService({
      createWindow: async () => fake.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      mainWindowCoordinator: {
        isVisible: () => true,
        isMinimized: () => minimized,
        hideForCua,
        restoreAfterCua,
        setBackgroundThrottling
      },
      registerGlobalStop: () => true,
      unregisterGlobalStop: () => undefined,
      enableIpc: false,
      watchdogMs: 5_000
    })
    service.setInterruptHandler((evt) => { interrupts.push(evt) })

    // Foreground activity tucks main window and disables renderer throttling
    await service.applyActivity({
      sessionId: 'cua_mw',
      threadId: 'thr_mw',
      turnId: 'turn_mw',
      phase: 'observing',
      deliveryMode: 'foreground',
      updatedAt: '2026-12-17T00:00:00.000Z'
    })
    expect(setBackgroundThrottling).toHaveBeenCalledWith(false)
    expect(hideForCua).toHaveBeenCalledTimes(1)
    expect(service.isMainWindowAutoHidden()).toBe(true)

    // Clicking HUD close (×) stops takeover, destroys HUD, restores main window & throttling
    service.handleHudStop('hud_dismiss')
    expect(interrupts).toEqual([{ threadId: 'thr_mw', reason: 'hud_dismiss' }])
    expect(restoreAfterCua).toHaveBeenCalledTimes(1)
    expect(setBackgroundThrottling).toHaveBeenLastCalledWith(true)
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

  it('keeps main window tucked during long LLM thinking (>35s), switches HUD badge to thinking at 12s, and re-tucks if manually restored mid-session', async () => {
    vi.useFakeTimers()
    try {
      const fake = makeFakeWindow()
      let minimized = false
      const hideForCua = vi.fn(() => { minimized = true })
      const restoreAfterCua = vi.fn(() => { minimized = false })

      const service = new CuaOverlayService({
        createWindow: async () => fake.win,
        displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
        mainWindowCoordinator: {
          isVisible: () => true,
          isMinimized: () => minimized,
          hideForCua,
          restoreAfterCua
        },
        enableIpc: false
        // Intentionally use default thinkingBadgeMs (12s) and default crash-safety watchdog (10m)
      })

      await service.applyActivity({
        sessionId: 'cua_think',
        threadId: 'thr_think',
        turnId: 'turn_think',
        phase: 'acting',
        appName: '画图',
        deliveryMode: 'foreground',
        actionSummary: '启动「画图」',
        updatedAt: '2026-12-18T00:00:00.000Z'
      })
      expect(hideForCua).toHaveBeenCalledTimes(1)
      expect(service.isMainWindowAutoHidden()).toBe(true)

      // Advance 13s -> HUD updates smoothly to "思考规划中…", main window stays tucked!
      await vi.advanceTimersByTimeAsync(13_000)
      expect(service.lastRenderedPayload()?.hud.statusText).toBe('画图 · 思考规划中…')
      expect(fake.isDestroyed()).toBe(false)
      expect(restoreAfterCua).not.toHaveBeenCalled()

      // Advance another 50s (total 63s — well past old 35s timeout!) -> main window STILL stays tucked over Paint!
      await vi.advanceTimersByTimeAsync(50_000)
      expect(fake.isDestroyed()).toBe(false)
      expect(restoreAfterCua).not.toHaveBeenCalled()
      expect(service.isMainWindowAutoHidden()).toBe(true)

      // Simulate user manually clicking RailWise on taskbar mid-session; next foreground action re-tucks it cleanly!
      minimized = false
      await service.applyActivity({
        sessionId: 'cua_think',
        threadId: 'thr_think',
        turnId: 'turn_think',
        phase: 'acting',
        appName: '画图',
        deliveryMode: 'foreground',
        actionSummary: '绘制「可爱大象」',
        updatedAt: '2026-12-18T00:01:05.000Z'
      })
      expect(hideForCua).toHaveBeenCalledTimes(2)
      expect(minimized).toBe(true)

      // Turn completes -> phase: 'idle' tears down HUD and restores main window once
      await service.applyActivity({
        sessionId: 'cua_think',
        threadId: 'thr_think',
        turnId: 'turn_think',
        phase: 'idle',
        updatedAt: '2026-12-18T00:01:10.000Z'
      })
      expect(fake.isDestroyed()).toBe(true)
      expect(restoreAfterCua).toHaveBeenCalledTimes(1)
      service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
