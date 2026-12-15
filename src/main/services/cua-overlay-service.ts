import type { BrowserWindow } from 'electron'
import type { CuaActivitySnapshot } from '../../shared/managed-cua-driver'

const BORDER_IDLE_HIDE_MS = 15_000
const POINTER_IDLE_HIDE_MS = 4_000

export type CuaOverlayRenderPayload = {
  border: { x: number; y: number; width: number; height: number; label?: string } | null
  pointer: { x: number; y: number; clickPulse: boolean } | null
  reducedMotion: boolean
}

const OVERLAY_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: transparent; pointer-events: none; user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #border {
    position: fixed; display: none; box-sizing: border-box;
    border: 2.5px solid rgba(37, 99, 235, 0.92);
    border-radius: 10px;
    box-shadow: 0 0 0 1px rgba(255,255,255,0.55) inset, 0 0 18px rgba(37, 99, 235, 0.35);
    transition: left 120ms ease-out, top 120ms ease-out, width 120ms ease-out, height 120ms ease-out, opacity 220ms ease-out;
  }
  #label {
    position: absolute; top: 6px; left: 8px;
    padding: 2px 8px; border-radius: 6px;
    background: rgba(30, 64, 175, 0.88); color: #ffffff;
    font-size: 11px; font-weight: 600; letter-spacing: 0.01em;
    white-space: nowrap; max-width: 260px; overflow: hidden; text-overflow: ellipsis;
  }
  #pointer {
    position: fixed; display: none; width: 22px; height: 22px; margin: -11px 0 0 -11px;
    border-radius: 9999px; border: 2px solid #2563eb; background: rgba(37, 99, 235, 0.18);
    box-shadow: 0 0 12px rgba(37, 99, 235, 0.45);
  }
  #pointer.pulse { animation: cua-ripple 480ms ease-out; }
  body.reduced-motion #border { transition: none; }
  body.reduced-motion #pointer.pulse { animation: none; }
  @keyframes cua-ripple {
    0% { transform: scale(0.6); opacity: 1; }
    100% { transform: scale(1.9); opacity: 0.15; }
  }
</style>
</head>
<body>
  <div id="border"><span id="label"></span></div>
  <div id="pointer"></div>
  <script>
    window.__applyCuaOverlay = function(payload) {
      document.body.classList.toggle('reduced-motion', Boolean(payload && payload.reducedMotion));
      var border = document.getElementById('border');
      var label = document.getElementById('label');
      var pointer = document.getElementById('pointer');
      if (payload && payload.border && payload.border.width > 0 && payload.border.height > 0) {
        border.style.display = 'block';
        border.style.left = Math.round(payload.border.x) + 'px';
        border.style.top = Math.round(payload.border.y) + 'px';
        border.style.width = Math.round(payload.border.width) + 'px';
        border.style.height = Math.round(payload.border.height) + 'px';
        if (payload.border.label) {
          label.textContent = payload.border.label;
          label.style.display = 'inline-block';
        } else {
          label.style.display = 'none';
        }
      } else {
        border.style.display = 'none';
      }
      if (payload && payload.pointer) {
        pointer.style.display = 'block';
        pointer.style.left = Math.round(payload.pointer.x) + 'px';
        pointer.style.top = Math.round(payload.pointer.y) + 'px';
        pointer.classList.remove('pulse');
        if (payload.pointer.clickPulse && !payload.reducedMotion) {
          void pointer.offsetWidth;
          pointer.classList.add('pulse');
        }
      } else {
        pointer.style.display = 'none';
      }
    };
  </script>
</body>
</html>`

type OverlayDependencies = {
  createWindow?: (bounds: { x: number; y: number; width: number; height: number }) => Promise<BrowserWindow>
  displayBoundsFor?: (rect: { x: number; y: number; width: number; height: number }) => { x: number; y: number; width: number; height: number }
  isReducedMotion?: () => boolean
}

/**
 * Pure-Electron transparent click-through overlay highlighting the target
 * desktop window border and click position during active CUA actions.
 * Respects `showVisualOverlay` and OS reduced-motion preferences, and never
 * captures keyboard/mouse focus.
 */
export class CuaOverlayService {
  private window: BrowserWindow | null = null
  private currentDisplayBounds: { x: number; y: number; width: number; height: number } | null = null
  private borderTimer?: ReturnType<typeof setTimeout>
  private pointerTimer?: ReturnType<typeof setTimeout>
  private lastPayload: CuaOverlayRenderPayload | null = null
  private enabled = true

  constructor(private readonly deps: OverlayDependencies = {}) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.clear()
  }

  lastRenderedPayload(): CuaOverlayRenderPayload | null {
    return this.lastPayload
  }

  async applyActivity(snapshot: CuaActivitySnapshot | null): Promise<void> {
    if (!this.enabled || !snapshot || snapshot.phase === 'idle' || !snapshot.windowBounds) {
      this.clear()
      return
    }
    const targetRect = snapshot.windowBounds
    if (targetRect.width < 16 || targetRect.height < 16) {
      this.clear()
      return
    }

    const displayBounds = await this.resolveDisplayBounds(targetRect)
    const relativeBorder = {
      x: targetRect.x - displayBounds.x,
      y: targetRect.y - displayBounds.y,
      width: targetRect.width,
      height: targetRect.height,
      label: snapshot.appName
        ? `RailWise CUA · ${snapshot.appName}${snapshot.deliveryMode === 'background' ? '（后台）' : ''}`
        : 'RailWise CUA'
    }
    const relativePointer = snapshot.actionPoint
      ? {
          x: relativeBorder.x + snapshot.actionPoint.x,
          y: relativeBorder.y + snapshot.actionPoint.y,
          clickPulse: snapshot.phase === 'acting'
        }
      : null

    const reducedMotion = await this.checkReducedMotion()
    const payload: CuaOverlayRenderPayload = {
      border: relativeBorder,
      pointer: relativePointer,
      reducedMotion
    }
    this.lastPayload = payload

    const win = await this.ensureWindow(displayBounds)
    if (!win || win.isDestroyed()) return
    await this.pushPayload(win, payload)
    if (!win.isVisible()) win.showInactive()

    this.resetTimers(win, payload)
  }

  clear(): void {
    if (this.borderTimer) {
      clearTimeout(this.borderTimer)
      this.borderTimer = undefined
    }
    if (this.pointerTimer) {
      clearTimeout(this.pointerTimer)
      this.pointerTimer = undefined
    }
    this.lastPayload = null
    if (this.window && !this.window.isDestroyed()) {
      void this.pushPayload(this.window, { border: null, pointer: null, reducedMotion: true })
      this.window.hide()
    }
  }

  dispose(): void {
    this.clear()
    if (this.window && !this.window.isDestroyed()) {
      this.window.destroy()
    }
    this.window = null
    this.currentDisplayBounds = null
  }

  private resetTimers(win: BrowserWindow, payload: CuaOverlayRenderPayload): void {
    if (this.borderTimer) clearTimeout(this.borderTimer)
    if (this.pointerTimer) clearTimeout(this.pointerTimer)

    if (payload.pointer) {
      this.pointerTimer = setTimeout(() => {
        if (!this.lastPayload || win.isDestroyed()) return
        const next: CuaOverlayRenderPayload = { ...this.lastPayload, pointer: null }
        this.lastPayload = next
        void this.pushPayload(win, next)
      }, POINTER_IDLE_HIDE_MS)
      this.pointerTimer.unref()
    }

    this.borderTimer = setTimeout(() => {
      this.clear()
    }, BORDER_IDLE_HIDE_MS)
    this.borderTimer.unref()
  }

  private async ensureWindow(
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<BrowserWindow | null> {
    if (this.window && !this.window.isDestroyed()) {
      if (
        !this.currentDisplayBounds ||
        this.currentDisplayBounds.x !== bounds.x ||
        this.currentDisplayBounds.y !== bounds.y ||
        this.currentDisplayBounds.width !== bounds.width ||
        this.currentDisplayBounds.height !== bounds.height
      ) {
        this.window.setBounds(bounds)
        this.currentDisplayBounds = bounds
      }
      return this.window
    }
    try {
      const win = this.deps.createWindow
        ? await this.deps.createWindow(bounds)
        : await defaultCreateOverlayWindow(bounds)
      this.window = win
      this.currentDisplayBounds = bounds
      return win
    } catch {
      return null
    }
  }

  private async pushPayload(win: BrowserWindow, payload: CuaOverlayRenderPayload): Promise<void> {
    try {
      await win.webContents.executeJavaScript(
        `window.__applyCuaOverlay && window.__applyCuaOverlay(${JSON.stringify(payload)})`
      )
    } catch { /* ignore overlay webContents races */ }
  }

  private async resolveDisplayBounds(rect: { x: number; y: number; width: number; height: number }) {
    if (this.deps.displayBoundsFor) return this.deps.displayBoundsFor(rect)
    const electron = await import('electron')
    const display = electron.screen.getDisplayMatching({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height))
    })
    return display.bounds
  }

  private async checkReducedMotion(): Promise<boolean> {
    if (this.deps.isReducedMotion) return this.deps.isReducedMotion()
    try {
      const electron = await import('electron')
      return electron.nativeTheme.prefersReducedTransparency || false
    } catch {
      return false
    }
  }
}

async function defaultCreateOverlayWindow(bounds: {
  x: number
  y: number
  width: number
  height: number
}): Promise<BrowserWindow> {
  const { BrowserWindow } = await import('electron')
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'floating')
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`)
  return win
}

let overlayService: CuaOverlayService | undefined
export function getCuaOverlayService(): CuaOverlayService {
  overlayService ??= new CuaOverlayService()
  return overlayService
}
