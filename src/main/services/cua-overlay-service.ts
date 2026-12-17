import { dirname, join } from 'node:path'
import { release as osRelease } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { BrowserWindow } from 'electron'
import type { CuaActivitySnapshot } from '../../shared/managed-cua-driver'
import type { CuaHudState } from '../../preload/cua-hud'

export const HUD_WIDTH = 396
export const HUD_HEIGHT = 48
const HUD_EDGE_MARGIN = 12
const HUD_DODGE_PADDING = 28
const HUD_CURSOR_SAFE_PADDING = 16

const WATCHDOG_IDLE_MS = 45_000
const GLOBAL_STOP_SHORTCUT = 'CommandOrControl+Shift+Escape'
const MOUSE_POLL_INTERVAL_MS = 50
const OBSERVE_MOUSE_GRACE_MS = 220
const OBSERVE_MOUSE_DISTANCE_DIP = 24
const OBSERVE_MOUSE_STEP_DIP = 10
const ACT_MOUSE_GRACE_MS = 280
const ACT_MOUSE_DISTANCE_DIP = 64
const ACT_MOUSE_STEP_DIP = 16
const MOUSE_OVERRIDE_CONSECUTIVE_HITS = 2

const POINTER_ACTION_KINDS = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'draw_path',
  'scroll',
  'run_steps',
  'move_cursor'
])

export const MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL = 'pop-up-menu' as const

export const MAC_OVERLAY_WORKSPACE_OPTIONS = {
  visibleOnFullScreen: true,
  // CRITICAL: prevents Electron on macOS from calling TransformProcessType(UIElement),
  // which removes RailWise AI's Dock icon and pushes its main window behind other apps!
  skipTransformProcessType: true
} as const

export type CuaSafetyInterruptReason =
  | 'hotkey'
  | 'mouse_override'
  | 'hud_stop'
  | 'hud_dismiss'
  | 'double_escape'

export type CuaSafetyInterruptHandler = (event: {
  threadId?: string
  reason: CuaSafetyInterruptReason
}) => void | Promise<void>

export type Rect = { x: number; y: number; width: number; height: number }
export type Point = { x: number; y: number }

export type CuaMainWindowCoordinator = {
  isVisible: () => boolean
  isMinimized: () => boolean
  isFocused?: () => boolean
  hideForCua: () => void
  restoreAfterCua: () => void
}

export type CuaOverlayRenderPayload = {
  hud: CuaHudState
  dockPosition: 'top' | 'bottom'
  bounds: Rect
  /** Kept null for backwards compatibility; full-screen blue border & fake cursor are permanently removed. */
  border: null
  pointer: null
  reducedMotion: boolean
}

export function computeRectOverlapRatio(target: Rect, occluder: Rect): number {
  const area = target.width * target.height
  if (area <= 0) return 0
  const x1 = Math.max(target.x, occluder.x)
  const y1 = Math.max(target.y, occluder.y)
  const x2 = Math.min(target.x + target.width, occluder.x + occluder.width)
  const y2 = Math.min(target.y + target.height, occluder.y + occluder.height)
  if (x2 <= x1 || y2 <= y1) return 0
  return ((x2 - x1) * (y2 - y1)) / area
}

export function isPointInsideRect(point: Point, rect: Rect, padding = 0): boolean {
  return (
    point.x >= rect.x - padding &&
    point.x <= rect.x + rect.width + padding &&
    point.y >= rect.y - padding &&
    point.y <= rect.y + rect.height + padding
  )
}

/**
 * Computes minimum Euclidean distance from a point to a polyline (sequence of
 * waypoints) in logical DIPs. Used to ensure foreground AI mouse drags /
 * draw paths never falsely trip `mouse_override`, while real human deviation
 * away from the path triggers immediate handoff.
 */
export function distanceToPolyline(point: Point, polyline: ReadonlyArray<Point>): number {
  if (polyline.length === 0) return Number.POSITIVE_INFINITY
  if (polyline.length === 1) {
    return Math.hypot(point.x - polyline[0]!.x, point.y - polyline[0]!.y)
  }
  let best = Number.POSITIVE_INFINITY
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i]!
    const b = polyline[i + 1]!
    const abx = b.x - a.x
    const aby = b.y - a.y
    const lenSq = abx * abx + aby * aby
    const t = lenSq > 0
      ? Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / lenSq))
      : 0
    const projX = a.x + t * abx
    const projY = a.y + t * aby
    const dist = Math.hypot(point.x - projX, point.y - projY)
    if (dist < best) best = dist
  }
  return best
}

/**
 * Enables OS capture exclusion (`WDA_EXCLUDEFROMCAPTURE` on Windows 10 2004+ /
 * Windows 11; `NSWindowSharingNone` on macOS) so the clickable HUD pill stays
 * 100% visible to the user while remaining invisible in VLM screenshots.
 */
export function shouldEnableContentProtection(
  platform: string = process.platform,
  release: string = osRelease()
): boolean {
  if (platform === 'darwin') return true
  if (platform === 'win32') {
    const parts = release.split('.').map((part) => Number.parseInt(part, 10))
    const major = parts[0] ?? 0
    const build = parts[2] ?? 0
    if (major > 10) return true
    if (major === 10 && build >= 19041) return true
    return false
  }
  return false
}

/**
 * Computes the compact clickable HUD pill bounds on the display workArea.
 * Automatically dodges to bottom-center whenever any active pointer target
 * falls near the top-center pill area (e.g., Paint's top ribbon toolbar or
 * browser tabs).
 */
export function computeHudBounds(
  workArea: Rect,
  avoidPoints: ReadonlyArray<Point> = []
): { bounds: Rect; dockPosition: 'top' | 'bottom' } {
  const width = Math.min(HUD_WIDTH, Math.max(280, workArea.width - 24))
  const height = HUD_HEIGHT
  const x = workArea.x + Math.round((workArea.width - width) / 2)
  const topRect: Rect = {
    x,
    y: workArea.y + HUD_EDGE_MARGIN,
    width,
    height
  }
  const overlapsTop = avoidPoints.some((pt) => isPointInsideRect(pt, topRect, HUD_DODGE_PADDING))
  if (!overlapsTop) {
    return { bounds: topRect, dockPosition: 'top' }
  }
  const bottomRect: Rect = {
    x,
    y: Math.max(workArea.y + HUD_EDGE_MARGIN, workArea.y + workArea.height - height - HUD_EDGE_MARGIN - 4),
    width,
    height
  }
  return { bounds: bottomRect, dockPosition: 'bottom' }
}

function formatHudStatusText(snapshot: CuaActivitySnapshot): string {
  const app = snapshot.appName?.trim()
  const rawSummary = snapshot.actionSummary?.trim()
  if (rawSummary) {
    const clean = rawSummary.replace(/^RailWise AI\s*·\s*/i, '').trim()
    return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean
  }
  const verb = (() => {
    switch (snapshot.actionKind) {
      case 'get_desktop_state':
      case 'get_window_state':
      case 'zoom':
        return '正在观察桌面'
      case 'launch_app':
        return '正在启动应用'
      case 'bring_to_front':
        return '正在切换前台'
      case 'draw_path':
        return '正在绘制线条'
      case 'drag':
        return '正在拖拽操作'
      case 'click':
        return '正在点击'
      case 'double_click':
        return '正在双击'
      case 'right_click':
        return '正在右键点击'
      case 'type_text':
      case 'set_value':
        return '正在输入文本'
      case 'press_key':
      case 'hotkey':
        return '正在发送按键'
      case 'scroll':
        return '正在滚动页面'
      default:
        return snapshot.phase === 'observing' ? '正在观察桌面' : '正在操控电脑'
    }
  })()
  return app ? `${app} · ${verb}` : verb
}

const HUD_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 4px; width: 100%; height: 100%; overflow: hidden;
    background: transparent; user-select: none; -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  }
  #pill {
    width: 100%; height: 40px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 0 8px 0 12px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.90);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 6px 20px rgba(2, 6, 23, 0.36);
    color: #f8fafc;
    -webkit-app-region: drag;
  }
  .status-wrap {
    display: flex; align-items: center; gap: 8px;
    min-width: 0; flex: 1;
  }
  #dot {
    width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0;
    background: #38bdf8;
    box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.24);
    animation: pulse 1.6s ease-in-out infinite;
  }
  body.acting #dot {
    background: #34d399;
    box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.26);
  }
  body.reduced-motion #dot { animation: none; }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.55; transform: scale(0.88); }
  }
  #status {
    font-size: 12px; font-weight: 600; line-height: 1;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: #f8fafc; letter-spacing: 0.01em;
  }
  .actions {
    display: flex; align-items: center; gap: 5px; flex-shrink: 0;
    -webkit-app-region: no-drag;
  }
  button {
    appearance: none; border: none; outline: none; cursor: pointer;
    height: 26px; border-radius: 999px; padding: 0 10px;
    font-family: inherit; font-size: 11.5px; font-weight: 600; line-height: 1;
    display: inline-flex; align-items: center; justify-content: center;
    transition: background-color 120ms ease, opacity 120ms ease, transform 80ms ease;
    -webkit-app-region: no-drag;
  }
  button:active { transform: scale(0.96); }
  #btn-restore {
    background: rgba(255, 255, 255, 0.12);
    color: #e2e8f0;
  }
  #btn-restore:hover { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
  #btn-stop {
    background: #ef4444;
    color: #ffffff;
    box-shadow: 0 1px 4px rgba(239, 68, 68, 0.38);
  }
  #btn-stop:hover { background: #dc2626; }
  #btn-close {
    width: 26px; padding: 0;
    background: rgba(255, 255, 255, 0.08);
    color: #cbd5e1; font-size: 15px; font-weight: 500;
  }
  #btn-close:hover { background: rgba(239, 68, 68, 0.28); color: #ffffff; }
</style>
</head>
<body>
  <div id="pill">
    <div class="status-wrap">
      <span id="dot"></span>
      <span id="status">正在操控电脑</span>
    </div>
    <div class="actions">
      <button id="btn-restore" type="button" title="回到 RailWise AI">回到应用</button>
      <button id="btn-stop" type="button" title="立即停止电脑操控（Ctrl/Cmd+Shift+Esc）">停止接管</button>
      <button id="btn-close" type="button" title="停止并关闭悬浮条" aria-label="关闭">&times;</button>
    </div>
  </div>
  <script>
    function renderState(state) {
      if (!state) return;
      document.body.classList.toggle('acting', state.phase === 'acting');
      document.body.classList.toggle('reduced-motion', Boolean(state.reducedMotion));
      var statusEl = document.getElementById('status');
      if (statusEl) statusEl.textContent = state.statusText || '正在操控电脑';
    }
    window.__applyCuaHud = renderState;
    function bindInstantButton(id, action) {
      var el = document.getElementById(id);
      if (!el) return;
      var lastTs = 0;
      var invoke = function(evt) {
        if (evt) { evt.preventDefault(); evt.stopPropagation(); }
        var now = Date.now();
        if (now - lastTs < 250) return;
        lastTs = now;
        action();
      };
      // Handle pointerdown so clicks succeed instantaneously even on non-activating HUD windows.
      el.addEventListener('pointerdown', invoke);
      el.addEventListener('click', invoke);
    }
    bindInstantButton('btn-restore', function() {
      if (window.cuaHud && window.cuaHud.restoreApp) window.cuaHud.restoreApp();
    });
    bindInstantButton('btn-stop', function() {
      if (window.cuaHud && window.cuaHud.stop) window.cuaHud.stop();
    });
    bindInstantButton('btn-close', function() {
      if (window.cuaHud && window.cuaHud.dismiss) window.cuaHud.dismiss();
    });
    if (window.cuaHud) {
      if (window.cuaHud.onState) window.cuaHud.onState(renderState);
      if (window.cuaHud.ready) window.cuaHud.ready().then(renderState).catch(function() {});
    }
  </script>
</body>
</html>`

export type OverlayDependencies = {
  createWindow?: (bounds: Rect) => Promise<BrowserWindow>
  displayWorkAreaFor?: (rect?: Rect) => Rect
  /** Legacy alias kept for compatibility with existing tests/callers. */
  displayBoundsFor?: (rect: Rect) => Rect
  getMainWindowBounds?: () => Rect | null
  mainWindowCoordinator?: CuaMainWindowCoordinator
  isReducedMotion?: () => boolean
  getCursorPoint?: () => Point
  screenToDipPoint?: (point: Point) => Point
  registerGlobalStop?: (accelerator: string, handler: () => void) => boolean
  unregisterGlobalStop?: (accelerator: string) => void
  platform?: string
  osRelease?: string
  enableIpc?: boolean
  nowMs?: () => number
  watchdogMs?: number
}

type MouseAnchorState =
  | {
      mode: 'observe'
      anchor: Point
      startedAt: number
      consecutiveDrift: number
      prevCursor?: Point
    }
  | {
      mode: 'act_pointer'
      trajectory: Point[]
      startedAt: number
      consecutiveDrift: number
      prevCursor?: Point
    }

/**
 * Compact, clickable, capture-excluded floating HUD pill for active Computer Use
 * sessions (replacing the legacy click-through full-screen blue border and fake
 * virtual cursor). Guarantees zero ghost residue via monotonic `lifecycleEpoch`
 * checks, hard `BrowserWindow.destroy()` on idle/stop, continuous `observing` +
 * `acting` physical mouse takeover in logical DIPs, and automatic main-window
 * hide/restore coordination.
 */
export class CuaOverlayService {
  private window: BrowserWindow | null = null
  private currentHudBounds: Rect | null = null
  private currentHudState: CuaHudState | null = null
  private lastPayload: CuaOverlayRenderPayload | null = null
  private enabled = true
  private activeThreadId: string | undefined
  private lifecycleEpoch = 0
  private ipcRegistered = false
  private interruptHandler?: CuaSafetyInterruptHandler
  private mainWindowBoundsProvider?: () => Rect | null
  private mainWindowCoordinator?: CuaMainWindowCoordinator
  private autoHiddenMainWindow = false
  private shortcutRegistered = false
  private mousePollTimer?: ReturnType<typeof setInterval>
  private watchdogTimer?: ReturnType<typeof setTimeout>
  private mouseAnchor?: MouseAnchorState

  constructor(private readonly deps: OverlayDependencies = {}) {
    this.mainWindowCoordinator = deps.mainWindowCoordinator
  }

  setInterruptHandler(handler: CuaSafetyInterruptHandler | undefined): void {
    this.interruptHandler = handler
  }

  setMainWindowBoundsProvider(provider: (() => Rect | null) | undefined): void {
    this.mainWindowBoundsProvider = provider
  }

  setMainWindowCoordinator(coordinator: CuaMainWindowCoordinator | undefined): void {
    this.mainWindowCoordinator = coordinator
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.clear()
  }

  lastRenderedPayload(): CuaOverlayRenderPayload | null {
    return this.lastPayload
  }

  isMainWindowAutoHidden(): boolean {
    return this.autoHiddenMainWindow
  }

  /** Programmatic hook invoked by HUD buttons (`停止接管` / `×`) or tests. */
  handleHudStop(reason: 'hud_stop' | 'hud_dismiss' = 'hud_stop'): void {
    this.triggerInterrupt(reason)
  }

  /** Restores RailWise AI main window on user click (`回到应用`) without killing the HUD unless requested. */
  handleHudRestoreApp(): void {
    this.autoHiddenMainWindow = false
    try {
      this.mainWindowCoordinator?.restoreAfterCua()
    } catch { /* best-effort restore */ }
  }

  async applyActivity(snapshot: CuaActivitySnapshot | null): Promise<void> {
    if (!snapshot || snapshot.phase === 'idle' || snapshot.phase === 'setup_needed') {
      this.clear()
      return
    }
    const epoch = this.lifecycleEpoch
    this.activeThreadId = snapshot.threadId
    this.resetWatchdog(epoch)

    const isForeground = snapshot.deliveryMode !== 'background'
    if (isForeground) {
      this.tuckMainWindowIfNeeded()
    }

    const avoidPointsDip = await this.extractAvoidPointsDip(snapshot)
    if (epoch !== this.lifecycleEpoch) return

    await this.armSafetyInterrupts(snapshot, avoidPointsDip, epoch)
    if (epoch !== this.lifecycleEpoch) return

    if (!this.enabled) {
      this.destroyHudWindow()
      this.lastPayload = null
      this.currentHudState = null
      return
    }

    const anchorRectDip = await this.resolveAnchorRectDip(snapshot, avoidPointsDip)
    if (epoch !== this.lifecycleEpoch) return
    const workArea = await this.resolveDisplayWorkArea(anchorRectDip)
    if (epoch !== this.lifecycleEpoch) return

    const { bounds, dockPosition } = computeHudBounds(
      workArea,
      snapshot.phase === 'acting' ? avoidPointsDip : []
    )
    const reducedMotion = await this.checkReducedMotion()
    if (epoch !== this.lifecycleEpoch) return

    const hudState: CuaHudState = {
      phase: snapshot.phase,
      ...(snapshot.appName ? { appName: snapshot.appName } : {}),
      statusText: formatHudStatusText(snapshot),
      deliveryMode: snapshot.deliveryMode ?? 'foreground',
      reducedMotion
    }
    this.currentHudState = hudState

    if (this.deps.enableIpc !== false && !this.deps.createWindow) {
      await this.ensureIpcRegistered()
      if (epoch !== this.lifecycleEpoch) return
    }

    const win = await this.ensureWindow(bounds, epoch)
    if (epoch !== this.lifecycleEpoch || !win || win.isDestroyed()) return

    await this.pushHudState(win, hudState)
    if (epoch !== this.lifecycleEpoch || win.isDestroyed()) return

    if (!win.isVisible()) win.showInactive()
    this.currentHudBounds = bounds
    this.lastPayload = {
      hud: hudState,
      dockPosition,
      bounds,
      border: null,
      pointer: null,
      reducedMotion
    }
  }

  clear(): void {
    this.lifecycleEpoch += 1
    this.clearWatchdog()
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.destroyHudWindow()
    this.restoreMainWindowIfAutoHidden()
  }

  dispose(): void {
    this.lifecycleEpoch += 1
    this.clearWatchdog()
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.autoHiddenMainWindow = false
    this.destroyHudWindow()
  }

  private destroyHudWindow(): void {
    const win = this.window
    this.window = null
    this.currentHudBounds = null
    if (win && !win.isDestroyed()) {
      try {
        win.destroy()
      } catch {
        try { win.hide() } catch { /* ignore */ }
      }
    }
  }

  private tuckMainWindowIfNeeded(): void {
    if (this.autoHiddenMainWindow || !this.mainWindowCoordinator) return
    try {
      if (this.mainWindowCoordinator.isVisible() && !this.mainWindowCoordinator.isMinimized()) {
        this.autoHiddenMainWindow = true
        this.mainWindowCoordinator.hideForCua()
      }
    } catch { /* ignore main window coordination errors */ }
  }

  private restoreMainWindowIfAutoHidden(): void {
    if (!this.autoHiddenMainWindow) return
    this.autoHiddenMainWindow = false
    try {
      this.mainWindowCoordinator?.restoreAfterCua()
    } catch { /* ignore restore failures */ }
  }

  private resetWatchdog(epoch: number): void {
    this.clearWatchdog()
    const timeoutMs = this.deps.watchdogMs ?? WATCHDOG_IDLE_MS
    this.watchdogTimer = setTimeout(() => {
      if (epoch !== this.lifecycleEpoch) return
      this.clear()
    }, timeoutMs)
    this.watchdogTimer.unref?.()
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer)
      this.watchdogTimer = undefined
    }
  }

  private async extractAvoidPointsDip(snapshot: CuaActivitySnapshot): Promise<Point[]> {
    const rawOriginX = snapshot.windowBounds?.x ?? 0
    const rawOriginY = snapshot.windowBounds?.y ?? 0
    const rawPoints: Point[] = []
    if (snapshot.actionWaypoints && snapshot.actionWaypoints.length > 0) {
      for (const pt of snapshot.actionWaypoints) {
        rawPoints.push({ x: rawOriginX + pt.x, y: rawOriginY + pt.y })
      }
    } else if (snapshot.actionPoint) {
      rawPoints.push({ x: rawOriginX + snapshot.actionPoint.x, y: rawOriginY + snapshot.actionPoint.y })
    }
    const dipPoints: Point[] = []
    for (const pt of rawPoints) {
      dipPoints.push(await this.toDipPoint(pt))
    }
    return dipPoints
  }

  private async resolveAnchorRectDip(snapshot: CuaActivitySnapshot, dipPoints: Point[]): Promise<Rect | undefined> {
    if (snapshot.windowBounds && snapshot.windowBounds.width >= 16 && snapshot.windowBounds.height >= 16) {
      const topLeft = await this.toDipPoint({ x: snapshot.windowBounds.x, y: snapshot.windowBounds.y })
      const bottomRight = await this.toDipPoint({
        x: snapshot.windowBounds.x + snapshot.windowBounds.width,
        y: snapshot.windowBounds.y + snapshot.windowBounds.height
      })
      return {
        x: topLeft.x,
        y: topLeft.y,
        width: Math.max(1, bottomRight.x - topLeft.x),
        height: Math.max(1, bottomRight.y - topLeft.y)
      }
    }
    if (dipPoints.length > 0) {
      return { x: dipPoints[0]!.x, y: dipPoints[0]!.y, width: 1, height: 1 }
    }
    return undefined
  }

  private async toDipPoint(point: Point): Promise<Point> {
    if (this.deps.screenToDipPoint) {
      return this.deps.screenToDipPoint(point)
    }
    const platform = this.deps.platform ?? process.platform
    if (platform !== 'win32') {
      return { x: Math.round(point.x), y: Math.round(point.y) }
    }
    try {
      const electron = await import('electron')
      if (typeof electron.screen.screenToDipPoint === 'function') {
        return electron.screen.screenToDipPoint({
          x: Math.round(point.x),
          y: Math.round(point.y)
        })
      }
    } catch { /* fallback below */ }
    return { x: Math.round(point.x), y: Math.round(point.y) }
  }

  private async armSafetyInterrupts(
    snapshot: CuaActivitySnapshot,
    trajectoryDip: Point[],
    epoch: number
  ): Promise<void> {
    if (!this.shortcutRegistered) {
      try {
        const ok = this.deps.registerGlobalStop
          ? this.deps.registerGlobalStop(GLOBAL_STOP_SHORTCUT, () => this.triggerInterrupt('hotkey'))
          : (await import('electron')).globalShortcut.register(GLOBAL_STOP_SHORTCUT, () => this.triggerInterrupt('hotkey'))
        if (epoch !== this.lifecycleEpoch) {
          if (ok && !this.deps.registerGlobalStop) {
            void import('electron').then((el) => {
              try { el.globalShortcut.unregister(GLOBAL_STOP_SHORTCUT) } catch { /* ignore */ }
            })
          }
          return
        }
        this.shortcutRegistered = Boolean(ok)
      } catch {
        this.shortcutRegistered = false
      }
    }

    // Physical mouse takeover is armed throughout foreground CUA sessions —
    // BOTH during `observing` (screenshot / model thinking) AND during `acting`!
    if (snapshot.deliveryMode === 'background') {
      this.stopMousePolling()
      return
    }

    const initialCursor = await this.readCursorPoint()
    if (epoch !== this.lifecycleEpoch || !initialCursor) return

    const now = (this.deps.nowMs ?? Date.now)()
    const isPointerAct =
      snapshot.phase === 'acting' &&
      (!snapshot.actionKind || POINTER_ACTION_KINDS.has(snapshot.actionKind)) &&
      trajectoryDip.length > 0

    if (isPointerAct) {
      this.mouseAnchor = {
        mode: 'act_pointer',
        trajectory: trajectoryDip,
        startedAt: now,
        consecutiveDrift: 0,
        prevCursor: initialCursor
      }
    } else {
      this.mouseAnchor = {
        mode: 'observe',
        anchor: initialCursor,
        startedAt: now,
        consecutiveDrift: 0,
        prevCursor: initialCursor
      }
    }

    if (!this.mousePollTimer) {
      this.mousePollTimer = setInterval(() => {
        void this.pollMouseOverride()
      }, MOUSE_POLL_INTERVAL_MS)
      this.mousePollTimer.unref?.()
    }
  }

  private async pollMouseOverride(): Promise<void> {
    const anchor = this.mouseAnchor
    if (!anchor || !this.activeThreadId) return
    const epoch = this.lifecycleEpoch
    const now = (this.deps.nowMs ?? Date.now)()
    const graceMs = anchor.mode === 'act_pointer' ? ACT_MOUSE_GRACE_MS : OBSERVE_MOUSE_GRACE_MS
    if (now - anchor.startedAt < graceMs) return

    const cursor = await this.readCursorPoint()
    if (!cursor || epoch !== this.lifecycleEpoch) return

    // Never trip mouse_override when the user is hovering/clicking our own HUD pill!
    if (this.currentHudBounds && isPointInsideRect(cursor, this.currentHudBounds, HUD_CURSOR_SAFE_PADDING)) {
      anchor.prevCursor = cursor
      anchor.consecutiveDrift = 0
      return
    }

    const stepMove = anchor.prevCursor ? Math.hypot(cursor.x - anchor.prevCursor.x, cursor.y - anchor.prevCursor.y) : 0
    anchor.prevCursor = cursor

    if (anchor.mode === 'act_pointer') {
      const distFromPath = distanceToPolyline(cursor, anchor.trajectory)
      if (distFromPath >= ACT_MOUSE_DISTANCE_DIP && (anchor.consecutiveDrift > 0 || stepMove >= ACT_MOUSE_STEP_DIP)) {
        anchor.consecutiveDrift += 1
        if (anchor.consecutiveDrift >= MOUSE_OVERRIDE_CONSECUTIVE_HITS) {
          this.triggerInterrupt('mouse_override')
        }
      } else {
        anchor.consecutiveDrift = 0
      }
      return
    }

    const distFromAnchor = Math.hypot(cursor.x - anchor.anchor.x, cursor.y - anchor.anchor.y)
    if (distFromAnchor >= OBSERVE_MOUSE_DISTANCE_DIP && (anchor.consecutiveDrift > 0 || stepMove >= OBSERVE_MOUSE_STEP_DIP)) {
      anchor.consecutiveDrift += 1
      if (anchor.consecutiveDrift >= MOUSE_OVERRIDE_CONSECUTIVE_HITS) {
        this.triggerInterrupt('mouse_override')
      }
    } else {
      anchor.consecutiveDrift = 0
    }
  }

  private async readCursorPoint(): Promise<Point | null> {
    try {
      if (this.deps.getCursorPoint) return this.deps.getCursorPoint()
      const electron = await import('electron')
      return electron.screen.getCursorScreenPoint()
    } catch {
      return null
    }
  }

  private triggerInterrupt(reason: CuaSafetyInterruptReason): void {
    const threadId = this.activeThreadId
    this.clear()
    if (this.interruptHandler) {
      void Promise.resolve(this.interruptHandler({ threadId, reason })).catch(() => undefined)
    }
  }

  private stopMousePolling(): void {
    if (this.mousePollTimer) {
      clearInterval(this.mousePollTimer)
      this.mousePollTimer = undefined
    }
    this.mouseAnchor = undefined
  }

  private disarmSafetyInterrupts(): void {
    this.stopMousePolling()
    if (this.shortcutRegistered) {
      this.shortcutRegistered = false
      try {
        if (this.deps.unregisterGlobalStop) {
          this.deps.unregisterGlobalStop(GLOBAL_STOP_SHORTCUT)
        } else {
          void import('electron').then((electron) => {
            try { electron.globalShortcut.unregister(GLOBAL_STOP_SHORTCUT) } catch { /* ignore */ }
          })
        }
      } catch { /* ignore */ }
    }
  }

  private isTrustedHudSender(senderId: number): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.webContents.id === senderId)
  }

  private async ensureIpcRegistered(): Promise<void> {
    if (this.ipcRegistered) return
    try {
      const { ipcMain } = await import('electron')
      this.ipcRegistered = true
      ipcMain.handle('cua-hud:get-state', (event) => {
        if (!this.isTrustedHudSender(event.sender.id)) throw new Error('Untrusted CUA HUD sender')
        return this.currentHudState
      })
      ipcMain.handle('cua-hud:stop', (event) => {
        if (!this.isTrustedHudSender(event.sender.id)) throw new Error('Untrusted CUA HUD sender')
        this.handleHudStop('hud_stop')
      })
      ipcMain.handle('cua-hud:dismiss', (event) => {
        if (!this.isTrustedHudSender(event.sender.id)) throw new Error('Untrusted CUA HUD sender')
        this.handleHudStop('hud_dismiss')
      })
      ipcMain.handle('cua-hud:restore', (event) => {
        if (!this.isTrustedHudSender(event.sender.id)) throw new Error('Untrusted CUA HUD sender')
        this.handleHudRestoreApp()
      })
    } catch {
      this.ipcRegistered = false
    }
  }

  private async ensureWindow(bounds: Rect, epoch: number): Promise<BrowserWindow | null> {
    if (this.window && !this.window.isDestroyed()) {
      if (
        !this.currentHudBounds ||
        this.currentHudBounds.x !== bounds.x ||
        this.currentHudBounds.y !== bounds.y ||
        this.currentHudBounds.width !== bounds.width ||
        this.currentHudBounds.height !== bounds.height
      ) {
        this.window.setBounds(bounds)
        this.currentHudBounds = bounds
      }
      return this.window
    }
    try {
      const win = this.deps.createWindow
        ? await this.deps.createWindow(bounds)
        : await defaultCreateHudWindow(bounds, this.deps.platform, this.deps.osRelease)
      if (epoch !== this.lifecycleEpoch) {
        if (!win.isDestroyed()) {
          try { win.destroy() } catch { /* ignore */ }
        }
        return null
      }
      this.window = win
      this.currentHudBounds = bounds
      return win
    } catch {
      return null
    }
  }

  private async pushHudState(win: BrowserWindow, state: CuaHudState): Promise<void> {
    try {
      if (typeof win.webContents.send === 'function') {
        win.webContents.send('cua-hud:state', state)
      }
    } catch { /* fallback to executeJavaScript below */ }
    try {
      if (typeof win.webContents.executeJavaScript === 'function') {
        await win.webContents.executeJavaScript(
          `window.__applyCuaHud && window.__applyCuaHud(${JSON.stringify(state)})`
        )
      }
    } catch { /* ignore HUD webContents races */ }
  }

  private async resolveDisplayWorkArea(rect?: Rect): Promise<Rect> {
    if (this.deps.displayWorkAreaFor) return this.deps.displayWorkAreaFor(rect)
    if (this.deps.displayBoundsFor) {
      return this.deps.displayBoundsFor(rect ?? { x: 0, y: 0, width: 1, height: 1 })
    }
    const electron = await import('electron')
    const display = rect
      ? electron.screen.getDisplayMatching({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height))
        })
      : electron.screen.getPrimaryDisplay()
    return display.workArea ?? display.bounds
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

async function defaultCreateHudWindow(
  bounds: Rect,
  platform: string = process.platform,
  release: string = osRelease()
): Promise<BrowserWindow> {
  const { BrowserWindow } = await import('electron')
  const preloadPath = join(dirname(fileURLToPath(import.meta.url)), '../preload/cua-hud.cjs')
  const win = new BrowserWindow({
    ...(platform === 'darwin' ? { type: 'panel' } : {}),
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    focusable: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  // CRITICAL: NEVER call win.setIgnoreMouseEvents(true) — the compact pill MUST
  // remain clickable & draggable at all times so users can click Stop / × / Restore!
  if (shouldEnableContentProtection(platform, release) && typeof win.setContentProtection === 'function') {
    win.setContentProtection(true)
  }
  win.setAlwaysOnTop(true, platform === 'darwin' ? MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL : 'screen-saver')
  if (platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, MAC_OVERLAY_WORKSPACE_OPTIONS)
  }
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HUD_HTML)}`)
  return win
}

let overlayService: CuaOverlayService | undefined
export function getCuaOverlayService(): CuaOverlayService {
  overlayService ??= new CuaOverlayService()
  return overlayService
}
