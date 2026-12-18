import { dirname, join } from 'node:path'
import { release as osRelease } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { BrowserWindow } from 'electron'
import type { CuaActivitySnapshot } from '../../shared/managed-cua-driver'
import type { CuaHudState } from '../../preload/cua-hud'

export const HUD_WIDTH = 456
export const HUD_HEIGHT = 52
const HUD_EDGE_MARGIN = 12
const HUD_DODGE_PADDING = 28

export const THINKING_BADGE_IDLE_MS = 12_000
export const WATCHDOG_CRASH_SAFETY_MS = 10 * 60_000
const STOPPED_TURN_HISTORY_MAX = 64
const STOPPED_THREAD_GRACE_MS = 4_000

/**
 * Windows reserves `Ctrl+Shift+Esc` at the kernel level for Task Manager, so
 * registering it via Electron `globalShortcut` always fails on Windows.
 * Use `Cmd+Shift+Esc` on macOS and `Ctrl+Shift+Backspace` (fallback `Alt+Shift+X`)
 * on Windows/Linux so emergency stop actually works everywhere.
 */
export function globalStopShortcutCandidates(platform: string = process.platform): readonly string[] {
  if (platform === 'darwin') {
    return ['CommandOrControl+Shift+Escape', 'CommandOrControl+Shift+Backspace']
  }
  return ['CommandOrControl+Shift+Backspace', 'Alt+Shift+X']
}

export function formatGlobalStopShortcutLabel(platform: string = process.platform): string {
  return platform === 'darwin' ? 'Cmd+Shift+Esc' : 'Ctrl+Shift+Backspace'
}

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
  /** Disables Chromium background throttling while minimized for CUA so SSE status & idle teardown never lag. */
  setBackgroundThrottling?: (throttled: boolean) => void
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

function buildHudHtml(shortcutLabel: string): string {
  const escapedShortcut = shortcutLabel.replace(/"/g, '&quot;')
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: transparent;
  }
  body {
    margin: 0; padding: 6px; width: 100%; height: 100%; overflow: hidden;
    display: flex; align-items: center; justify-content: center;
    background: transparent; user-select: none; -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  /* NOTE: Intentionally NO -webkit-app-region: drag and NO backdrop-filter.
     On Windows 10/11 frameless transparent windows, combining app-region drag
     or backdrop-filter causes WM_NCHITTEST click-swallowing and blurry borders. */
  #pill {
    width: 100%; height: 40px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 0 7px 0 14px;
    border-radius: 999px;
    background: #131823;
    border: 1px solid rgba(255, 255, 255, 0.24);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.42);
    color: #f8fafc;
  }
  .status-wrap {
    display: flex; align-items: center; gap: 9px;
    min-width: 0; flex: 1;
  }
  #dot {
    width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0;
    background: #38bdf8;
    box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.26);
    animation: pulse 1.6s ease-in-out infinite;
  }
  body.acting #dot {
    background: #34d399;
    box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.28);
  }
  body.reduced-motion #dot { animation: none; }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.55; transform: scale(0.88); }
  }
  #status {
    font-size: 12.5px; font-weight: 600; line-height: 1.2;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: #f8fafc;
  }
  .actions {
    display: flex; align-items: center; gap: 6px; flex-shrink: 0;
  }
  button {
    appearance: none; outline: none; cursor: pointer;
    height: 28px; border-radius: 999px; padding: 0 11px;
    font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1;
    display: inline-flex; align-items: center; justify-content: center;
    white-space: nowrap; flex-shrink: 0;
    transition: background-color 120ms ease, border-color 120ms ease, transform 80ms ease;
  }
  button:active { transform: scale(0.96); }
  #btn-restore {
    background: #273244;
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: #f8fafc;
  }
  #btn-restore:hover { background: #36455e; border-color: rgba(255, 255, 255, 0.36); }
  #btn-stop {
    background: #dc2626;
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #ffffff;
  }
  #btn-stop:hover { background: #b91c1c; }
  #btn-close {
    width: 28px; height: 28px; padding: 0;
    background: rgba(255, 255, 255, 0.10);
    border: 1px solid rgba(255, 255, 255, 0.18);
    color: #e2e8f0;
  }
  #btn-close:hover { background: #b91c1c; border-color: rgba(255, 255, 255, 0.25); color: #ffffff; }
  #btn-close svg { width: 13px; height: 13px; pointer-events: none; }
</style>
</head>
<body>
  <div id="pill">
    <div class="status-wrap">
      <span id="dot"></span>
      <span id="status">正在操控电脑</span>
    </div>
    <div class="actions">
      <button id="btn-restore" type="button" title="回到 RailWise AI 窗口">回到应用</button>
      <button id="btn-stop" type="button" title="立即停止电脑操控（${escapedShortcut}）">停止接管</button>
      <button id="btn-close" type="button" title="停止并关闭悬浮条" aria-label="关闭">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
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
    function bindAction(id, action) {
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
      el.addEventListener('click', invoke);
      el.addEventListener('mousedown', invoke);
    }
    bindAction('btn-restore', function() {
      if (window.cuaHud && window.cuaHud.restoreApp) window.cuaHud.restoreApp();
    });
    bindAction('btn-stop', function() {
      if (window.cuaHud && window.cuaHud.stop) window.cuaHud.stop();
    });
    bindAction('btn-close', function() {
      if (window.cuaHud && window.cuaHud.dismiss) window.cuaHud.dismiss();
    });
    if (window.cuaHud) {
      if (window.cuaHud.onState) window.cuaHud.onState(renderState);
      if (window.cuaHud.ready) window.cuaHud.ready().then(renderState).catch(function() {});
    }
  </script>
</body>
</html>`
}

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
  thinkingBadgeMs?: number
  watchdogMs?: number
}

/**
 * Compact, clickable, capture-excluded floating HUD pill for active Computer Use
 * sessions (replacing the legacy click-through full-screen blue border and fake
 * virtual cursor). Guarantees zero ghost residue via monotonic `lifecycleEpoch`
 * + stale-turn suppression, hard `BrowserWindow.destroy()` on idle/stop,
 * focusable native button clicks (shown with `showInactive()` so appearing never
 * steals focus), unthrottled background renderer delivery during active CUA,
 * and reliable cross-platform emergency stop shortcuts.
 */
export class CuaOverlayService {
  private window: BrowserWindow | null = null
  private currentHudBounds: Rect | null = null
  private currentHudState: CuaHudState | null = null
  private lastPayload: CuaOverlayRenderPayload | null = null
  private enabled = true
  private activeThreadId: string | undefined
  private activeTurnId: string | undefined
  private lifecycleEpoch = 0
  private ipcRegistered = false
  private interruptHandler?: CuaSafetyInterruptHandler
  private mainWindowBoundsProvider?: () => Rect | null
  private mainWindowCoordinator?: CuaMainWindowCoordinator
  private autoHiddenMainWindow = false
  private backgroundUnthrottled = false
  private registeredShortcut: string | null = null
  private thinkingTimer?: ReturnType<typeof setTimeout>
  private watchdogTimer?: ReturnType<typeof setTimeout>
  private readonly stoppedTurnIds = new Set<string>()
  private readonly stoppedAtByThread = new Map<string, number>()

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

  registeredGlobalStopShortcut(): string | null {
    return this.registeredShortcut
  }

  /** Programmatic hook invoked by HUD buttons (`停止接管` / `×`) or tests. */
  handleHudStop(reason: 'hud_stop' | 'hud_dismiss' = 'hud_stop'): void {
    this.triggerInterrupt(reason)
  }

  /** Restores RailWise AI main window on user click (`回到应用`). If no active session remains, also closes the HUD. */
  handleHudRestoreApp(): void {
    this.autoHiddenMainWindow = false
    try {
      this.mainWindowCoordinator?.restoreAfterCua()
    } catch { /* best-effort restore */ }
    if (!this.activeThreadId) {
      this.destroyHudWindow()
    }
  }

  async applyActivity(snapshot: CuaActivitySnapshot | null): Promise<void> {
    if (!snapshot || snapshot.phase === 'idle' || snapshot.phase === 'setup_needed') {
      this.clear({
        threadId: snapshot?.threadId,
        turnId: snapshot?.turnId,
        markStopped: snapshot?.phase === 'idle'
      })
      return
    }
    if (this.isStaleStoppedActivity(snapshot)) {
      return
    }

    const epoch = this.lifecycleEpoch
    this.activeThreadId = snapshot.threadId
    this.activeTurnId = snapshot.turnId
    this.resetWatchdog(epoch)

    const isForeground = snapshot.deliveryMode !== 'background'
    if (isForeground) {
      this.tuckMainWindowIfNeeded()
    }

    const avoidPointsDip = await this.extractAvoidPointsDip(snapshot)
    if (epoch !== this.lifecycleEpoch) return

    await this.armSafetyInterrupts(epoch)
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

  clear(options?: { threadId?: string; turnId?: string; markStopped?: boolean }): void {
    const targetThreadId = options?.threadId ?? this.activeThreadId
    const targetTurnId = options?.turnId ?? this.activeTurnId
    if (options?.markStopped) {
      this.recordStopped(targetThreadId, targetTurnId)
    }
    this.lifecycleEpoch += 1
    this.clearWatchdog()
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.activeTurnId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.destroyHudWindow()
    this.restoreMainWindowIfAutoHidden()
    this.restoreBackgroundThrottling()
  }

  dispose(): void {
    this.lifecycleEpoch += 1
    this.clearWatchdog()
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.activeTurnId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.autoHiddenMainWindow = false
    this.destroyHudWindow()
    this.restoreBackgroundThrottling()
  }

  private recordStopped(threadId?: string, turnId?: string): void {
    const now = (this.deps.nowMs ?? Date.now)()
    if (turnId) {
      this.stoppedTurnIds.add(turnId)
      while (this.stoppedTurnIds.size > STOPPED_TURN_HISTORY_MAX) {
        const oldest = this.stoppedTurnIds.values().next().value
        if (!oldest) break
        this.stoppedTurnIds.delete(oldest)
      }
    }
    if (threadId) {
      this.stoppedAtByThread.set(threadId, now)
    }
  }

  private isStaleStoppedActivity(snapshot: CuaActivitySnapshot): boolean {
    if (snapshot.turnId && this.stoppedTurnIds.has(snapshot.turnId)) {
      return true
    }
    const stoppedAt = this.stoppedAtByThread.get(snapshot.threadId)
    if (stoppedAt !== undefined) {
      const updatedMs = Date.parse(snapshot.updatedAt)
      if (Number.isFinite(updatedMs) && updatedMs <= stoppedAt) {
        return true
      }
      // If snapshot has no turnId, require a brief grace window after stop so buffered events without timestamps cannot resurrect HUD.
      if (!snapshot.turnId && (this.deps.nowMs ?? Date.now)() - stoppedAt < STOPPED_THREAD_GRACE_MS && !Number.isFinite(updatedMs)) {
        return true
      }
    }
    return false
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
    if (!this.mainWindowCoordinator) return
    try {
      if (this.mainWindowCoordinator.isVisible() && !this.mainWindowCoordinator.isMinimized()) {
        // Keep renderer unthrottled while minimized so live HUD status updates
        // and turn_completed/idle teardown never stall in Chromium background timers!
        if (!this.backgroundUnthrottled) {
          this.backgroundUnthrottled = true
          this.mainWindowCoordinator.setBackgroundThrottling?.(false)
        }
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

  private restoreBackgroundThrottling(): void {
    if (!this.backgroundUnthrottled) return
    this.backgroundUnthrottled = false
    try {
      this.mainWindowCoordinator?.setBackgroundThrottling?.(true)
    } catch { /* ignore */ }
  }

  private resetWatchdog(epoch: number): void {
    this.clearWatchdog()
    const thinkingMs = this.deps.thinkingBadgeMs ?? THINKING_BADGE_IDLE_MS
    if (thinkingMs > 0) {
      this.thinkingTimer = setTimeout(() => {
        if (epoch !== this.lifecycleEpoch || !this.currentHudState) return
        const nextHudState: CuaHudState = {
          ...this.currentHudState,
          phase: 'observing',
          statusText: this.currentHudState.appName
            ? `${this.currentHudState.appName} · 思考规划中…`
            : '思考规划中…'
        }
        this.currentHudState = nextHudState
        if (this.lastPayload) {
          this.lastPayload = { ...this.lastPayload, hud: nextHudState }
        }
        if (this.window && !this.window.isDestroyed()) {
          void this.pushHudState(this.window, nextHudState).catch(() => undefined)
        }
      }, thinkingMs)
      this.thinkingTimer.unref?.()
    }
    const timeoutMs = this.deps.watchdogMs ?? WATCHDOG_CRASH_SAFETY_MS
    this.watchdogTimer = setTimeout(() => {
      if (epoch !== this.lifecycleEpoch) return
      this.clear()
    }, timeoutMs)
    this.watchdogTimer.unref?.()
  }

  private clearWatchdog(): void {
    if (this.thinkingTimer) {
      clearTimeout(this.thinkingTimer)
      this.thinkingTimer = undefined
    }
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

  private async armSafetyInterrupts(epoch: number): Promise<void> {
    if (this.registeredShortcut) return
    const platform = this.deps.platform ?? process.platform
    const candidates = globalStopShortcutCandidates(platform)
    try {
      const electron = this.deps.registerGlobalStop ? null : await import('electron')
      if (epoch !== this.lifecycleEpoch) return
      for (const accel of candidates) {
        const ok = this.deps.registerGlobalStop
          ? this.deps.registerGlobalStop(accel, () => this.triggerInterrupt('hotkey'))
          : Boolean(electron?.globalShortcut.register(accel, () => this.triggerInterrupt('hotkey')))
        if (epoch !== this.lifecycleEpoch) {
          if (ok && electron) {
            try { electron.globalShortcut.unregister(accel) } catch { /* ignore */ }
          }
          return
        }
        if (ok) {
          this.registeredShortcut = accel
          break
        }
      }
    } catch {
      this.registeredShortcut = null
    }
  }

  private triggerInterrupt(reason: CuaSafetyInterruptReason): void {
    const threadId = this.activeThreadId
    const turnId = this.activeTurnId
    this.clear({ threadId, turnId, markStopped: true })
    if (this.interruptHandler) {
      void Promise.resolve(this.interruptHandler({ threadId, reason })).catch(() => undefined)
    }
  }

  private disarmSafetyInterrupts(): void {
    const accel = this.registeredShortcut
    if (accel) {
      this.registeredShortcut = null
      try {
        if (this.deps.unregisterGlobalStop) {
          this.deps.unregisterGlobalStop(accel)
        } else {
          void import('electron').then((electron) => {
            try { electron.globalShortcut.unregister(accel) } catch { /* ignore */ }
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
      const onStop = (senderId: number): void => {
        if (!this.isTrustedHudSender(senderId)) return
        this.handleHudStop('hud_stop')
      }
      const onDismiss = (senderId: number): void => {
        if (!this.isTrustedHudSender(senderId)) return
        this.handleHudStop('hud_dismiss')
      }
      const onRestore = (senderId: number): void => {
        if (!this.isTrustedHudSender(senderId)) return
        this.handleHudRestoreApp()
      }
      // Support fire-and-forget send() (primary) AND invoke() for maximum resilience.
      ipcMain.on('cua-hud:stop', (event) => onStop(event.sender.id))
      ipcMain.on('cua-hud:dismiss', (event) => onDismiss(event.sender.id))
      ipcMain.on('cua-hud:restore', (event) => onRestore(event.sender.id))
      ipcMain.handle('cua-hud:stop', (event) => onStop(event.sender.id))
      ipcMain.handle('cua-hud:dismiss', (event) => onDismiss(event.sender.id))
      ipcMain.handle('cua-hud:restore', (event) => onRestore(event.sender.id))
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
      if (typeof win.on === 'function') {
        win.on('closed', () => {
          if (this.window === win) {
            this.window = null
            this.currentHudBounds = null
          }
        })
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
    // CRITICAL: Keep default focusable: true and show via win.showInactive()!
    // Setting focusable: false on Windows creates WS_EX_NOACTIVATE, which breaks
    // interactive button clicks on frameless transparent BrowserWindows.
    resizable: false,
    movable: false,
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
  // remain clickable at all times so users can click Stop / × / Restore!
  if (shouldEnableContentProtection(platform, release) && typeof win.setContentProtection === 'function') {
    win.setContentProtection(true)
  }
  win.setAlwaysOnTop(true, platform === 'darwin' ? MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL : 'screen-saver')
  if (platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, MAC_OVERLAY_WORKSPACE_OPTIONS)
  }
  const html = buildHudHtml(formatGlobalStopShortcutLabel(platform))
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  return win
}

let overlayService: CuaOverlayService | undefined
export function getCuaOverlayService(): CuaOverlayService {
  overlayService ??= new CuaOverlayService()
  return overlayService
}
