import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  CuaOverlayService,
  HUD_HEIGHT,
  HUD_WIDTH,
  MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL,
  MAC_OVERLAY_WORKSPACE_OPTIONS,
  POINTER_TIP_OFFSET,
  POINTER_WINDOW_HEIGHT,
  POINTER_WINDOW_WIDTH,
  computeHudBounds,
  computePointerWindowBounds,
  computeRectOverlapRatio,
  distanceToPolyline,
  formatGlobalStopShortcutLabel,
  formatPointerBadgeLabel,
  globalStopShortcutCandidates,
  shouldEnableContentProtection
} from './cua-overlay-service'

function makeFakeWindow(id = 101) {
  let visible = false
  let destroyed = false
  const scripts: string[] = []
  const sent: unknown[] = []
  const setBounds = vi.fn()
  const setAlwaysOnTop = vi.fn()
  const moveTop = vi.fn()
  const win = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    showInactive: vi.fn(() => { visible = true }),
    hide: vi.fn(() => { visible = false }),
    destroy: vi.fn(() => { destroyed = true; visible = false }),
    setBounds,
    setAlwaysOnTop,
    moveTop,
    webContents: {
      id,
      send: vi.fn((_ch: string, payload: unknown) => { sent.push(payload) }),
      executeJavaScript: vi.fn(async (code: string) => { scripts.push(code) })
    }
  } as unknown as BrowserWindow
  return {
    win,
    scripts,
    sent,
    setBounds,
    setAlwaysOnTop,
    moveTop,
    isDestroyed: () => destroyed,
    isVisible: () => visible
  }
}

describe('CuaOverlayService (clickable top HUD pill + click-through CUA cursor badge)', () => {
  it('renders a compact top-center pill and foreground CUA cursor badge, re-asserts topmost Z-order, and destroys both cleanly on idle/disable', async () => {
    const fakeHud = makeFakeWindow(101)
    const fakePointer = makeFakeWindow(102)
    const service = new CuaOverlayService({
      createWindow: async () => fakeHud.win,
      createPointerWindow: async () => fakePointer.win,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      displayBoundsFor: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      isReducedMotion: () => true,
      platform: 'win32',
      enableIpc: false,
      pointerPollMs: 0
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
    expect(payload?.dockPosition).toBe('top')
    expect(payload?.bounds.width).toBe(HUD_WIDTH)
    expect(payload?.bounds.height).toBe(HUD_HEIGHT)
    expect(payload?.hud.statusText).toBe('绘制「兔子圆脸」')
    expect(fakeHud.win.showInactive).toHaveBeenCalledTimes(1)
    expect(fakeHud.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(fakeHud.moveTop).toHaveBeenCalled()

    // Foreground CUA pointer badge is visible, positioned strictly outside (960, 540), and topmost
    expect(payload?.pointer).not.toBeNull()
    expect(payload?.pointer?.x).toBe(960)
    expect(payload?.pointer?.y).toBe(540)
    expect(payload?.pointer?.bounds).toEqual({
      x: 960 + POINTER_TIP_OFFSET,
      y: 540 + POINTER_TIP_OFFSET,
      width: POINTER_WINDOW_WIDTH,
      height: POINTER_WINDOW_HEIGHT
    })
    expect(payload?.pointer?.label).toBe('CUA · 绘制')
    expect(payload?.pointer?.pulse).toBe(true)
    expect(fakePointer.win.showInactive).toHaveBeenCalledTimes(1)
    expect(fakePointer.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(fakePointer.moveTop).toHaveBeenCalled()

    // Subsequent update re-asserts moveTop so newly foregrounded target apps never bury the HUD
    const moveTopBefore = fakeHud.moveTop.mock.calls.length
    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'acting',
      appName: '画图',
      deliveryMode: 'foreground',
      actionKind: 'click',
      actionSummary: '点击画笔',
      actionPoint: { x: 420, y: 310 },
      updatedAt: '2026-12-17T00:00:01.000Z'
    })
    expect(fakeHud.moveTop.mock.calls.length).toBeGreaterThan(moveTopBefore)
    expect(service.lastRenderedPayload()?.pointer?.label).toBe('CUA · 点击')

    // Idle destroys BOTH HUD & pointer windows completely — zero transparent ghost window left behind!
    await service.applyActivity({
      sessionId: 'cua_1',
      threadId: 'thr_1',
      phase: 'idle',
      updatedAt: '2026-12-17T00:00:02.000Z'
    })
    expect(service.lastRenderedPayload()).toBeNull()
    expect(fakeHud.win.destroy).toHaveBeenCalledTimes(1)
    expect(fakeHud.isDestroyed()).toBe(true)
    expect(fakePointer.win.destroy).toHaveBeenCalledTimes(1)
    expect(fakePointer.isDestroyed()).toBe(true)

    // Disabled HUD suppresses both HUD and pointer rendering
    const fake2 = makeFakeWindow(103)
    const fakePointer2 = makeFakeWindow(104)
    const disabledService = new CuaOverlayService({
      createWindow: async () => fake2.win,
      createPointerWindow: async () => fakePointer2.win,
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
    expect(fakePointer2.win.showInactive).not.toHaveBeenCalled()
    service.dispose()
    disabledService.dispose()
  })

  it('keeps overlays visible in remote desktop & recordings by default, clamps pointer bounds, and auto-dodges top pill zone', () => {
    // Capture exclusion MUST default to false so remote desktop clients (Sunlogin/ToDesk/RDP) and recordings show the stop pill & cursor!
    expect(shouldEnableContentProtection('darwin', '24.1.0')).toBe(false)
    expect(shouldEnableContentProtection('win32', '10.0.22631')).toBe(false)
    expect(shouldEnableContentProtection('win32', '10.0.19041')).toBe(false)
    // Explicit opt-in remains supported for callers that request it
    expect(shouldEnableContentProtection('darwin', '24.1.0', true)).toBe(true)
    expect(shouldEnableContentProtection('win32', '10.0.22631', true)).toBe(true)
    expect(shouldEnableContentProtection('win32', '10.0.18362', true)).toBe(false)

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

    // Pointer window bounds clamp cleanly near right/bottom display edges
    const display = { x: 0, y: 0, width: 1920, height: 1080 }
    expect(computePointerWindowBounds({ x: 1915, y: 1075 }, display)).toEqual({
      x: 1920 - POINTER_WINDOW_WIDTH,
      y: 1080 - POINTER_WINDOW_HEIGHT,
      width: POINTER_WINDOW_WIDTH,
      height: POINTER_WINDOW_HEIGHT
    })
    expect(formatPointerBadgeLabel({
      sessionId: 's',
      threadId: 't',
      phase: 'acting',
      actionKind: 'press_key',
      updatedAt: '2026-12-19T00:00:00.000Z'
    })).toBe('CUA · 按键')
  })

  it('tracks live OS cursor during keyboard-only actions (e.g. 2048 arrow keys), animates waypoints, and hides pointer in background mode', async () => {
    vi.useFakeTimers()
    try {
      const fakeHud = makeFakeWindow(201)
      const fakePointer = makeFakeWindow(202)
      let liveCursor = { x: 600, y: 420 }

      const service = new CuaOverlayService({
        createWindow: async () => fakeHud.win,
        createPointerWindow: async () => fakePointer.win,
        displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
        displayBoundsFor: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
        getCursorPoint: () => liveCursor,
        isReducedMotion: () => false,
        platform: 'win32',
        enableIpc: false,
        pointerPollMs: 100
      })

      // 1. Keyboard-only action (no actionPoint): follows live OS cursor!
      await service.applyActivity({
        sessionId: 'cua_game',
        threadId: 'thr_game',
        turnId: 'turn_game',
        phase: 'acting',
        appName: 'Chrome',
        deliveryMode: 'foreground',
        actionKind: 'press_key',
        actionSummary: '发送方向键 Left',
        updatedAt: '2026-12-19T00:00:00.000Z'
      })
      expect(service.lastRenderedPayload()?.pointer?.x).toBe(600)
      expect(service.lastRenderedPayload()?.pointer?.y).toBe(420)
      expect(service.lastRenderedPayload()?.pointer?.label).toBe('CUA · 按键')

      // OS cursor moves while CUA is active -> pointer window follows!
      liveCursor = { x: 750, y: 500 }
      await vi.advanceTimersByTimeAsync(120)
      expect(fakePointer.setBounds).toHaveBeenCalledWith({
        x: 750 + POINTER_TIP_OFFSET,
        y: 500 + POINTER_TIP_OFFSET,
        width: POINTER_WINDOW_WIDTH,
        height: POINTER_WINDOW_HEIGHT
      })

      // 2. Drag/draw waypoints animate smoothly along path
      fakePointer.setBounds.mockClear()
      await service.applyActivity({
        sessionId: 'cua_game',
        threadId: 'thr_game',
        turnId: 'turn_game',
        phase: 'acting',
        appName: '画图',
        deliveryMode: 'foreground',
        actionKind: 'drag',
        actionWaypoints: [{ x: 300, y: 300 }, { x: 500, y: 300 }, { x: 700, y: 400 }],
        updatedAt: '2026-12-19T00:00:01.000Z'
      })
      await vi.advanceTimersByTimeAsync(200)
      expect(fakePointer.setBounds.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(fakePointer.setBounds).toHaveBeenLastCalledWith({
        x: 700 + POINTER_TIP_OFFSET,
        y: 400 + POINTER_TIP_OFFSET,
        width: POINTER_WINDOW_WIDTH,
        height: POINTER_WINDOW_HEIGHT
      })

      // 3. Background delivery destroys pointer badge (no cursor needed in pure background mode)
      await service.applyActivity({
        sessionId: 'cua_game',
        threadId: 'thr_game',
        turnId: 'turn_game',
        phase: 'acting',
        appName: 'Notepad',
        deliveryMode: 'background',
        actionKind: 'set_value',
        updatedAt: '2026-12-19T00:00:02.000Z'
      })
      expect(fakePointer.isDestroyed()).toBe(true)
      expect(service.lastRenderedPayload()?.pointer).toBeNull()

      service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('prevents async applyActivity/clear race AND deduplicates concurrent window creation (zero leaked windows)', async () => {
    // 1. Async applyActivity/clear race destroys stale HUD and pointer windows immediately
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

    await enteredCreateWindow
    service.clear()
    releaseWindow()
    await pendingApply

    expect(fake.win.showInactive).not.toHaveBeenCalled()
    expect(fake.win.destroy).toHaveBeenCalledTimes(1)
    expect(service.lastRenderedPayload()).toBeNull()
    service.dispose()

    // 2. Two rapid overlapping applyActivity calls create ONLY ONE HUD window & ONE pointer window
    const hudFactory = vi.fn(async () => {
      await Promise.resolve()
      return makeFakeWindow(301).win
    })
    const pointerFactory = vi.fn(async () => {
      await Promise.resolve()
      return makeFakeWindow(302).win
    })
    const dedupService = new CuaOverlayService({
      createWindow: hudFactory,
      createPointerWindow: pointerFactory,
      displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      isReducedMotion: () => true,
      enableIpc: false,
      pointerPollMs: 0
    })
    await Promise.all([
      dedupService.applyActivity({
        sessionId: 'cua_dup',
        threadId: 'thr_dup',
        phase: 'observing',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:00.000Z'
      }),
      dedupService.applyActivity({
        sessionId: 'cua_dup',
        threadId: 'thr_dup',
        phase: 'acting',
        actionKind: 'click',
        actionPoint: { x: 400, y: 400 },
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:00.010Z'
      })
    ])
    expect(hudFactory).toHaveBeenCalledTimes(1)
    expect(pointerFactory).toHaveBeenCalledTimes(1)
    dedupService.dispose()
  })

  it('never minimizes main window if HUD creation fails, and pauses re-tucking when user clicks Restore App', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let minimized = false
      const hideForCua = vi.fn(() => { minimized = true })
      const restoreAfterCua = vi.fn(() => { minimized = false })

      // 1. If HUD window fails to create, NEVER trap the user with a minimized main window!
      const failingService = new CuaOverlayService({
        createWindow: async () => { throw new Error('simulated window creation failure') },
        displayWorkAreaFor: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
        mainWindowCoordinator: {
          isVisible: () => true,
          isMinimized: () => minimized,
          hideForCua,
          restoreAfterCua
        },
        enableIpc: false
      })
      await failingService.applyActivity({
        sessionId: 'cua_fail',
        threadId: 'thr_fail',
        turnId: 'turn_fail',
        phase: 'acting',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:00.000Z'
      })
      expect(hideForCua).not.toHaveBeenCalled()
      expect(minimized).toBe(false)
      expect(warnSpy).toHaveBeenCalled()
      failingService.dispose()

      // 2. Clicking "回到应用" restores main window and pauses auto-tuck for the rest of that turn
      const fake = makeFakeWindow(401)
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
      })
      await service.applyActivity({
        sessionId: 'cua_res',
        threadId: 'thr_res',
        turnId: 'turn_A',
        phase: 'acting',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:01.000Z'
      })
      expect(hideForCua).toHaveBeenCalledTimes(1)
      expect(minimized).toBe(true)

      service.handleHudRestoreApp()
      expect(restoreAfterCua).toHaveBeenCalledTimes(1)
      expect(minimized).toBe(false)

      // Next step in same turn_A does NOT yank the window back down
      await service.applyActivity({
        sessionId: 'cua_res',
        threadId: 'thr_res',
        turnId: 'turn_A',
        phase: 'observing',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:02.000Z'
      })
      expect(hideForCua).toHaveBeenCalledTimes(1)
      expect(minimized).toBe(false)

      // Fresh turn_B re-enables auto-tuck cleanly
      await service.applyActivity({
        sessionId: 'cua_res',
        threadId: 'thr_res',
        turnId: 'turn_B',
        phase: 'acting',
        deliveryMode: 'foreground',
        updatedAt: '2026-12-19T00:00:05.000Z'
      })
      expect(hideForCua).toHaveBeenCalledTimes(2)
      expect(minimized).toBe(true)
      service.dispose()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('never false-aborts on cursor movement, uses non-reserved Windows global shortcut, and suppresses stale stopped-turn HUD resurrection', async () => {
    expect(globalStopShortcutCandidates('darwin')[0]).toBe('CommandOrControl+Shift+Escape')
    expect(globalStopShortcutCandidates('win32')[0]).toBe('CommandOrControl+Shift+Backspace')
    expect(globalStopShortcutCandidates('win32')).not.toContain('CommandOrControl+Shift+Escape')
    expect(formatGlobalStopShortcutLabel('darwin')).toBe('Cmd+Shift+Esc')
    expect(formatGlobalStopShortcutLabel('win32')).toBe('Ctrl+Shift+Backspace')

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

    now += 500
    registeredHandler?.()
    expect(interrupts).toEqual([{ threadId: 'thr_win', reason: 'hotkey' }])
    expect(unregistered).toEqual(['Alt+Shift+X'])
    expect(fake.isDestroyed()).toBe(true)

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

    service.handleHudStop('hud_dismiss')
    expect(interrupts).toEqual([{ threadId: 'thr_mw', reason: 'hud_dismiss' }])
    expect(restoreAfterCua).toHaveBeenCalledTimes(1)
    expect(setBackgroundThrottling).toHaveBeenLastCalledWith(true)
    expect(service.isMainWindowAutoHidden()).toBe(false)
    expect(fake.isDestroyed()).toBe(true)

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

      await vi.advanceTimersByTimeAsync(13_000)
      expect(service.lastRenderedPayload()?.hud.statusText).toBe('画图 · 思考规划中…')
      expect(fake.isDestroyed()).toBe(false)
      expect(restoreAfterCua).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(50_000)
      expect(fake.isDestroyed()).toBe(false)
      expect(restoreAfterCua).not.toHaveBeenCalled()
      expect(service.isMainWindowAutoHidden()).toBe(true)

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
