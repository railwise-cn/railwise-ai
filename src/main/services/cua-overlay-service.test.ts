import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { CuaOverlayService } from './cua-overlay-service'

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
      label: 'RailWise CUA · Calculator（后台）'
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
})
