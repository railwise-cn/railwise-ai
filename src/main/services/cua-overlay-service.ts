import { existsSync } from 'node:fs'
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

export const POINTER_WINDOW_WIDTH = 196
export const POINTER_WINDOW_HEIGHT = 54
/** Offset pointer window top-left strictly outside the exact target pixel (x, y). */
export const POINTER_TIP_OFFSET = 2
const DEFAULT_POINTER_POLL_MS = 120
const POINTER_GLIDE_STEPS = 5
const POINTER_GLIDE_INTERVAL_MS = 30
const POINTER_WAYPOINT_INTERVAL_MS = 45
const POINTER_MAX_ANIM_POINTS = 14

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

export type CuaOverlayPointerPayload = {
  x: number
  y: number
  bounds: Rect
  phase: 'observing' | 'acting'
  label: string
  pulse: boolean
  waypoints?: Point[]
}

export type CuaOverlayRenderPayload = {
  hud: CuaHudState
  dockPosition: 'top' | 'bottom'
  bounds: Rect
  /** Kept null for backwards compatibility; full-screen blue border is permanently removed. */
  border: null
  /** Compact, click-through foreground CUA cursor badge state (null in background mode). */
  pointer: CuaOverlayPointerPayload | null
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
 * OS capture exclusion (`WDA_EXCLUDEFROMCAPTURE` on Windows 10 2004+ / Win11;
 * `NSWindowSharingNone` on macOS) makes the floating emergency-stop pill and
 * CUA cursor badge 100% invisible on ALL remote desktop clients (Sunlogin,
 * ToDesk, RDP, TeamViewer, AnyDesk), screen sharing, and tutorial recordings —
 * trapping users when RailWise AI auto-minimizes.
 *
 * Therefore capture exclusion defaults to `false` (always visible to the user
 * locally, over remote desktop, and in recordings), and is only enabled if a
 * caller explicitly opts in with `excludeFromCapture = true`.
 */
export function shouldEnableContentProtection(
  platform: string = process.platform,
  release: string = osRelease(),
  excludeFromCapture = false
): boolean {
  if (!excludeFromCapture) return false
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

/**
 * Computes bounds for the compact click-through CUA pointer badge window.
 * Positions the window's top-left at `(targetDip.x + POINTER_TIP_OFFSET, targetDip.y + POINTER_TIP_OFFSET)`
 * so the arrow tip points straight at `(targetDip.x, targetDip.y)` while keeping the exact
 * target pixel strictly outside the overlay rectangle (belt-and-suspenders alongside
 * `setIgnoreMouseEvents(true)` + `focusable: false`).
 */
export function computePointerWindowBounds(targetDip: Point, displayBounds: Rect): Rect {
  const rawX = Math.round(targetDip.x) + POINTER_TIP_OFFSET
  const rawY = Math.round(targetDip.y) + POINTER_TIP_OFFSET
  const maxX = displayBounds.x + Math.max(0, displayBounds.width - POINTER_WINDOW_WIDTH)
  const maxY = displayBounds.y + Math.max(0, displayBounds.height - POINTER_WINDOW_HEIGHT)
  return {
    x: Math.max(displayBounds.x, Math.min(maxX, rawX)),
    y: Math.max(displayBounds.y, Math.min(maxY, rawY)),
    width: POINTER_WINDOW_WIDTH,
    height: POINTER_WINDOW_HEIGHT
  }
}

export function formatPointerBadgeLabel(snapshot: CuaActivitySnapshot): string {
  switch (snapshot.actionKind) {
    case 'click':
      return 'CUA · 点击'
    case 'double_click':
      return 'CUA · 双击'
    case 'right_click':
      return 'CUA · 右键'
    case 'move_cursor':
      return 'CUA · 移动'
    case 'drag':
      return 'CUA · 拖拽'
    case 'draw_path':
      return 'CUA · 绘制'
    case 'scroll':
      return 'CUA · 滚动'
    case 'type_text':
    case 'set_value':
      return 'CUA · 输入'
    case 'press_key':
    case 'hotkey':
      return 'CUA · 按键'
    case 'launch_app':
      return 'CUA · 启动应用'
    case 'bring_to_front':
      return 'CUA · 切换窗口'
    case 'get_desktop_state':
    case 'get_window_state':
    case 'zoom':
      return 'CUA · 观察中'
    default:
      return snapshot.phase === 'acting' ? 'CUA · 操控中' : 'CUA · 观察中'
  }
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

function raiseOverlayWindow(win: BrowserWindow, platform: string): void {
  if (win.isDestroyed()) return
  try {
    if (typeof win.setAlwaysOnTop === 'function') {
      win.setAlwaysOnTop(true, platform === 'darwin' ? MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL : 'screen-saver')
    }
  } catch { /* ignore */ }
  try {
    if (typeof win.moveTop === 'function') {
      win.moveTop()
    }
  } catch { /* ignore */ }
}

function resolveHudPreloadPath(): string {
  const candidates: string[] = []
  try {
    candidates.push(join(dirname(fileURLToPath(import.meta.url)), '../preload/cua-hud.cjs'))
  } catch { /* ignore */ }
  if (typeof __dirname === 'string' && __dirname) {
    candidates.push(join(__dirname, '../preload/cua-hud.cjs'))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0] ?? join(process.cwd(), 'out/preload/cua-hud.cjs')
}

function samplePolylinePoints(points: ReadonlyArray<Point>, maxCount: number): Point[] {
  if (points.length <= maxCount) return [...points]
  const sampled: Point[] = []
  const lastIdx = points.length - 1
  for (let i = 0; i < maxCount; i += 1) {
    const idx = Math.round((i * lastIdx) / (maxCount - 1))
    sampled.push(points[idx]!)
  }
  return sampled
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

function buildPointerHtml(): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; pointer-events: none; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: transparent; user-select: none; -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  #wrap {
    position: relative; width: 100%; height: 100%;
  }
  #ripple {
    position: absolute; left: 0; top: 0; width: 22px; height: 22px;
    border-radius: 999px;
    border: 2px solid #34d399;
    background: rgba(52, 211, 153, 0.22);
    opacity: 0; transform: scale(0.45);
  }
  body.pulse #ripple {
    animation: cua-ripple 480ms ease-out;
  }
  body.reduced-motion #ripple { animation: none; opacity: 0; }
  @keyframes cua-ripple {
    0% { opacity: 0.95; transform: scale(0.4); }
    100% { opacity: 0; transform: scale(1.9); }
  }
  #arrow {
    position: absolute; left: 1px; top: 1px; width: 22px; height: 22px;
    filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.55));
  }
  #arrow-path {
    fill: #38bdf8;
    stroke: #ffffff;
    stroke-width: 1.8;
    stroke-linejoin: round;
  }
  body.acting #arrow-path {
    fill: #10b981;
  }
  #tag {
    position: absolute; left: 20px; top: 19px;
    display: inline-flex; align-items: center; gap: 6px;
    height: 24px; padding: 0 9px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.94);
    border: 1.5px solid rgba(56, 189, 248, 0.82);
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.42);
    color: #f8fafc;
    font-size: 11.5px; font-weight: 700; line-height: 1;
    white-space: nowrap; max-width: 170px; overflow: hidden; text-overflow: ellipsis;
  }
  body.acting #tag {
    border-color: rgba(52, 211, 153, 0.9);
  }
  #tag-dot {
    width: 6px; height: 6px; border-radius: 999px; flex-shrink: 0;
    background: #38bdf8;
  }
  body.acting #tag-dot {
    background: #34d399;
  }
</style>
</head>
<body>
  <div id="wrap">
    <div id="ripple"></div>
    <svg id="arrow" viewBox="0 0 24 24" fill="none">
      <path id="arrow-path" d="M3 2.5L19.5 11.5L12.6 13.6L9.4 20.5L3 2.5Z" />
    </svg>
    <div id="tag">
      <span id="tag-dot"></span>
      <span id="tag-text">CUA · 操控中</span>
    </div>
  </div>
  <script>
    window.__applyCuaPointer = function(state) {
      if (!state) return;
      document.body.classList.toggle('acting', state.phase === 'acting');
      document.body.classList.toggle('reduced-motion', Boolean(state.reducedMotion));
      var textEl = document.getElementById('tag-text');
      if (textEl && state.label) textEl.textContent = state.label;
      if (state.pulse && !state.reducedMotion) {
        document.body.classList.remove('pulse');
        void document.body.offsetWidth;
        document.body.classList.add('pulse');
      }
    };
  </script>
</body>
</html>`
}

export type OverlayDependencies = {
  createWindow?: (bounds: Rect) => Promise<BrowserWindow>
  createPointerWindow?: (bounds: Rect) => Promise<BrowserWindow>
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
  excludeFromCapture?: boolean
  enableIpc?: boolean
  nowMs?: () => number
  thinkingBadgeMs?: number
  watchdogMs?: number
  pointerPollMs?: number
}

/**
 * Compact, clickable floating HUD pill + click-through foreground CUA cursor
 * badge for active Computer Use sessions. Both windows are visible locally,
 * over remote desktop (Sunlogin / ToDesk / RDP), and in screen recordings.
 *
 * Guarantees zero ghost residue via monotonic `lifecycleEpoch` + stale-turn
 * suppression, hard `BrowserWindow.destroy()` on idle/stop, focusable native
 * HUD buttons (`showInactive()` + re-asserted `setAlwaysOnTop`/`moveTop`),
 * non-focusable `setIgnoreMouseEvents(true)` pointer badge offset outside the
 * exact click pixel, unthrottled background renderer delivery during active
 * CUA, and reliable cross-platform emergency stop shortcuts.
 */
export class CuaOverlayService {
  private window: BrowserWindow | null = null
  private pointerWindow: BrowserWindow | null = null
  private creatingHudWindow: Promise<BrowserWindow | null> | null = null
  private creatingHudEpoch = -1
  private creatingPointerWindow: Promise<BrowserWindow | null> | null = null
  private creatingPointerEpoch = -1
  private currentHudBounds: Rect | null = null
  private currentPointerBounds: Rect | null = null
  private lastPointerDip: Point | null = null
  private currentDisplayBounds: Rect | null = null
  private currentHudState: CuaHudState | null = null
  private lastPayload: CuaOverlayRenderPayload | null = null
  private enabled = true
  private activeThreadId: string | undefined
  private activeTurnId: string | undefined
  private userRestoredTurnId: string | undefined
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
  private pointerAnimTimer?: ReturnType<typeof setInterval>
  private pointerFollowTimer?: ReturnType<typeof setInterval>
  private cachedCursorReader?: () => Point | null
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

  /** Restores RailWise AI main window on user click (`回到应用`). Pauses auto-tuck for the active turn so the window stays open for the user. */
  handleHudRestoreApp(): void {
    this.autoHiddenMainWindow = false
    if (this.activeTurnId) {
      this.userRestoredTurnId = this.activeTurnId
    }
    try {
      this.mainWindowCoordinator?.restoreAfterCua()
    } catch { /* best-effort restore */ }
    if (!this.activeThreadId) {
      this.destroyHudWindow()
      this.destroyPointerWindow()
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
    if (snapshot.turnId && snapshot.turnId !== this.userRestoredTurnId) {
      this.userRestoredTurnId = undefined
    }
    this.activeThreadId = snapshot.threadId
    this.activeTurnId = snapshot.turnId
    this.resetWatchdog(epoch)

    const isForeground = snapshot.deliveryMode !== 'background'
    const platform = this.deps.platform ?? process.platform

    const avoidPointsDip = await this.extractAvoidPointsDip(snapshot)
    if (epoch !== this.lifecycleEpoch) return

    await this.armSafetyInterrupts(epoch)
    if (epoch !== this.lifecycleEpoch) return

    if (!this.enabled) {
      this.destroyHudWindow()
      this.destroyPointerWindow()
      this.lastPayload = null
      this.currentHudState = null
      return
    }

    const anchorRectDip = await this.resolveAnchorRectDip(snapshot, avoidPointsDip)
    if (epoch !== this.lifecycleEpoch) return
    const { workArea, fullBounds } = await this.resolveDisplayGeometry(anchorRectDip)
    if (epoch !== this.lifecycleEpoch) return
    this.currentDisplayBounds = fullBounds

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

    // Only auto-minimize main window AFTER the floating stop HUD is created & visible
    // so a user is NEVER trapped minimized without a stop/restore button.
    if (isForeground && (!snapshot.turnId || snapshot.turnId !== this.userRestoredTurnId)) {
      this.tuckMainWindowIfNeeded()
    }

    // Re-assert topmost Z-order AFTER showInactive() and main-window minimize so
    // Chrome / Edge / Paint foreground activation on Windows can never bury the HUD.
    raiseOverlayWindow(win, platform)

    const pointerPayload = isForeground
      ? await this.updatePointerOverlay(snapshot, avoidPointsDip, anchorRectDip, fullBounds, reducedMotion, epoch)
      : (this.destroyPointerWindow(), null)
    if (epoch !== this.lifecycleEpoch) return

    this.currentHudBounds = bounds
    this.lastPayload = {
      hud: hudState,
      dockPosition,
      bounds,
      border: null,
      pointer: pointerPayload,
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
    this.userRestoredTurnId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.destroyHudWindow()
    this.destroyPointerWindow()
    this.restoreMainWindowIfAutoHidden()
    this.restoreBackgroundThrottling()
  }

  dispose(): void {
    this.lifecycleEpoch += 1
    this.clearWatchdog()
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.activeTurnId = undefined
    this.userRestoredTurnId = undefined
    this.currentHudState = null
    this.lastPayload = null
    this.autoHiddenMainWindow = false
    this.destroyHudWindow()
    this.destroyPointerWindow()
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

  private stopPointerTimers(): void {
    if (this.pointerAnimTimer) {
      clearInterval(this.pointerAnimTimer)
      this.pointerAnimTimer = undefined
    }
    if (this.pointerFollowTimer) {
      clearInterval(this.pointerFollowTimer)
      this.pointerFollowTimer = undefined
    }
  }

  private destroyPointerWindow(): void {
    this.stopPointerTimers()
    const win = this.pointerWindow
    this.pointerWindow = null
    this.currentPointerBounds = null
    this.lastPointerDip = null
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
    const platform = this.deps.platform ?? process.platform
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
          raiseOverlayWindow(this.window, platform)
        }
        if (this.pointerWindow && !this.pointerWindow.isDestroyed()) {
          void this.pushPointerState(this.pointerWindow, {
            phase: 'observing',
            label: 'CUA · 思考中',
            pulse: false,
            reducedMotion: nextHudState.reducedMotion
          }).catch(() => undefined)
          raiseOverlayWindow(this.pointerWindow, platform)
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

  private async resolveCursorReader(): Promise<() => Point | null> {
    if (this.deps.getCursorPoint) {
      return () => {
        try {
          return this.deps.getCursorPoint!()
        } catch {
          return null
        }
      }
    }
    if (this.cachedCursorReader) return this.cachedCursorReader
    try {
      const electron = await import('electron')
      if (typeof electron.screen?.getCursorScreenPoint === 'function') {
        this.cachedCursorReader = () => {
          try {
            return electron.screen.getCursorScreenPoint()
          } catch {
            return null
          }
        }
        return this.cachedCursorReader
      }
    } catch { /* non-Electron test environment */ }
    return () => null
  }

  private async updatePointerOverlay(
    snapshot: CuaActivitySnapshot,
    dipPoints: Point[],
    anchorRectDip: Rect | undefined,
    displayBounds: Rect,
    reducedMotion: boolean,
    epoch: number
  ): Promise<CuaOverlayPointerPayload | null> {
    this.stopPointerTimers()
    const readCursor = await this.resolveCursorReader()
    if (epoch !== this.lifecycleEpoch) return null

    const hasExplicitPoints = dipPoints.length > 0
    const targetDip: Point = hasExplicitPoints
      ? dipPoints[dipPoints.length - 1]!
      : readCursor() ??
        this.lastPointerDip ??
        (anchorRectDip
          ? {
              x: Math.round(anchorRectDip.x + anchorRectDip.width / 2),
              y: Math.round(anchorRectDip.y + anchorRectDip.height / 2)
            }
          : {
              x: Math.round(displayBounds.x + displayBounds.width / 2),
              y: Math.round(displayBounds.y + displayBounds.height / 2)
            })

    const initialDip: Point = hasExplicitPoints
      ? dipPoints.length > 1
        ? dipPoints[0]!
        : (!reducedMotion && this.lastPointerDip
            ? this.lastPointerDip
            : readCursor() ?? targetDip)
      : targetDip

    const finalBounds = computePointerWindowBounds(targetDip, displayBounds)
    const initialBounds = computePointerWindowBounds(initialDip, displayBounds)
    const label = formatPointerBadgeLabel(snapshot)
    const pulse = snapshot.phase === 'acting' && (
      hasExplicitPoints ||
      snapshot.actionKind === 'press_key' ||
      snapshot.actionKind === 'hotkey' ||
      snapshot.actionKind === 'type_text' ||
      snapshot.actionKind === 'scroll'
    )

    const pointerPayload: CuaOverlayPointerPayload = {
      x: Math.round(targetDip.x),
      y: Math.round(targetDip.y),
      bounds: finalBounds,
      phase: snapshot.phase === 'acting' ? 'acting' : 'observing',
      label,
      pulse,
      ...(dipPoints.length > 1 ? { waypoints: dipPoints } : {})
    }

    // In unit tests that inject a custom `createWindow` without `createPointerWindow`,
    // avoid importing Electron's real BrowserWindow while still computing pointerPayload.
    if (this.deps.createWindow && !this.deps.createPointerWindow) {
      this.lastPointerDip = targetDip
      return pointerPayload
    }

    const platform = this.deps.platform ?? process.platform
    const pWin = await this.ensurePointerWindow(initialBounds, epoch)
    if (epoch !== this.lifecycleEpoch || !pWin || pWin.isDestroyed()) return pointerPayload

    await this.pushPointerState(pWin, {
      phase: pointerPayload.phase,
      label,
      pulse,
      reducedMotion
    })
    if (epoch !== this.lifecycleEpoch || pWin.isDestroyed()) return pointerPayload

    if (!pWin.isVisible()) pWin.showInactive()
    raiseOverlayWindow(pWin, platform)

    if (dipPoints.length > 1 && !reducedMotion) {
      const sampled = samplePolylinePoints(dipPoints, POINTER_MAX_ANIM_POINTS)
      this.movePointerWindowTo(pWin, sampled[0]!, displayBounds, platform)
      let stepIdx = 1
      this.pointerAnimTimer = setInterval(() => {
        if (epoch !== this.lifecycleEpoch || !this.pointerWindow || this.pointerWindow.isDestroyed()) {
          this.stopPointerTimers()
          return
        }
        if (stepIdx >= sampled.length) {
          if (this.pointerAnimTimer) {
            clearInterval(this.pointerAnimTimer)
            this.pointerAnimTimer = undefined
          }
          this.lastPointerDip = targetDip
          return
        }
        this.movePointerWindowTo(this.pointerWindow, sampled[stepIdx]!, displayBounds, platform)
        stepIdx += 1
      }, POINTER_WAYPOINT_INTERVAL_MS)
      this.pointerAnimTimer.unref?.()
    } else if (hasExplicitPoints && !reducedMotion && Math.hypot(targetDip.x - initialDip.x, targetDip.y - initialDip.y) > 24) {
      let frame = 1
      this.pointerAnimTimer = setInterval(() => {
        if (epoch !== this.lifecycleEpoch || !this.pointerWindow || this.pointerWindow.isDestroyed()) {
          this.stopPointerTimers()
          return
        }
        const t = Math.min(1, frame / POINTER_GLIDE_STEPS)
        const eased = 1 - Math.pow(1 - t, 3)
        const cur: Point = {
          x: Math.round(initialDip.x + (targetDip.x - initialDip.x) * eased),
          y: Math.round(initialDip.y + (targetDip.y - initialDip.y) * eased)
        }
        this.movePointerWindowTo(this.pointerWindow, cur, displayBounds, platform)
        frame += 1
        if (t >= 1) {
          if (this.pointerAnimTimer) {
            clearInterval(this.pointerAnimTimer)
            this.pointerAnimTimer = undefined
          }
          this.lastPointerDip = targetDip
        }
      }, POINTER_GLIDE_INTERVAL_MS)
      this.pointerAnimTimer.unref?.()
    } else {
      this.movePointerWindowTo(pWin, targetDip, displayBounds, platform)
      this.lastPointerDip = targetDip
    }

    // Track live OS cursor moves (e.g. during keyboard actions or real SendInput mouse motion)
    // whenever there is no active waypoint animation running.
    const pollMs = this.deps.pointerPollMs ?? DEFAULT_POINTER_POLL_MS
    if (!hasExplicitPoints && pollMs > 0) {
      this.pointerFollowTimer = setInterval(() => {
        if (epoch !== this.lifecycleEpoch || !this.pointerWindow || this.pointerWindow.isDestroyed()) {
          this.stopPointerTimers()
          return
        }
        if (this.pointerAnimTimer) return
        const live = readCursor()
        if (!live) return
        const prev = this.lastPointerDip
        if (!prev || Math.hypot(live.x - prev.x, live.y - prev.y) >= 3) {
          this.movePointerWindowTo(this.pointerWindow, live, this.currentDisplayBounds ?? displayBounds, platform)
          this.lastPointerDip = live
        }
      }, pollMs)
      this.pointerFollowTimer.unref?.()
    }

    return pointerPayload
  }

  private movePointerWindowTo(win: BrowserWindow, targetDip: Point, displayBounds: Rect, platform: string): void {
    if (win.isDestroyed()) return
    const nextBounds = computePointerWindowBounds(targetDip, displayBounds)
    if (
      !this.currentPointerBounds ||
      this.currentPointerBounds.x !== nextBounds.x ||
      this.currentPointerBounds.y !== nextBounds.y ||
      this.currentPointerBounds.width !== nextBounds.width ||
      this.currentPointerBounds.height !== nextBounds.height
    ) {
      try {
        win.setBounds(nextBounds)
        this.currentPointerBounds = nextBounds
      } catch { /* ignore */ }
    }
    raiseOverlayWindow(win, platform)
  }

  private async ensurePointerWindow(bounds: Rect, epoch: number): Promise<BrowserWindow | null> {
    if (this.pointerWindow && !this.pointerWindow.isDestroyed()) {
      return this.pointerWindow
    }
    if (this.creatingPointerWindow && this.creatingPointerEpoch === epoch) {
      const pending = await this.creatingPointerWindow
      if (epoch !== this.lifecycleEpoch || !pending || pending.isDestroyed()) return null
      return pending
    }
    const createPromise: Promise<BrowserWindow | null> = (async (): Promise<BrowserWindow | null> => {
      try {
        const win = this.deps.createPointerWindow
          ? await this.deps.createPointerWindow(bounds)
          : await defaultCreatePointerWindow(bounds, this.deps.platform, this.deps.osRelease, this.deps.excludeFromCapture)
        if (epoch !== this.lifecycleEpoch) {
          if (!win.isDestroyed()) {
            try { win.destroy() } catch { /* ignore */ }
          }
          return null
        }
        if (this.pointerWindow && !this.pointerWindow.isDestroyed() && this.pointerWindow !== win) {
          try { win.destroy() } catch { /* ignore */ }
          return this.pointerWindow
        }
        if (typeof win.on === 'function') {
          win.on('closed', () => {
            if (this.pointerWindow === win) {
              this.pointerWindow = null
              this.currentPointerBounds = null
            }
          })
        }
        this.pointerWindow = win
        this.currentPointerBounds = bounds
        return win
      } catch (error) {
        console.warn('[cua-overlay] Failed to create CUA pointer window:', error instanceof Error ? error.message : String(error))
        return null
      }
    })().finally(() => {
      if (this.creatingPointerWindow === createPromise) {
        this.creatingPointerWindow = null
        this.creatingPointerEpoch = -1
      }
    })
    this.creatingPointerWindow = createPromise
    this.creatingPointerEpoch = epoch
    return createPromise
  }

  private async pushPointerState(
    win: BrowserWindow,
    state: { phase: 'observing' | 'acting'; label: string; pulse: boolean; reducedMotion: boolean }
  ): Promise<void> {
    try {
      if (typeof win.webContents?.executeJavaScript === 'function') {
        await win.webContents.executeJavaScript(
          `window.__applyCuaPointer && window.__applyCuaPointer(${JSON.stringify(state)})`
        )
      }
    } catch { /* ignore pointer webContents races */ }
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

  private applyHudBoundsIfNeeded(win: BrowserWindow, bounds: Rect): void {
    if (
      !this.currentHudBounds ||
      this.currentHudBounds.x !== bounds.x ||
      this.currentHudBounds.y !== bounds.y ||
      this.currentHudBounds.width !== bounds.width ||
      this.currentHudBounds.height !== bounds.height
    ) {
      win.setBounds(bounds)
      this.currentHudBounds = bounds
    }
  }

  private async ensureWindow(bounds: Rect, epoch: number): Promise<BrowserWindow | null> {
    if (this.window && !this.window.isDestroyed()) {
      this.applyHudBoundsIfNeeded(this.window, bounds)
      return this.window
    }
    if (this.creatingHudWindow && this.creatingHudEpoch === epoch) {
      const pending = await this.creatingHudWindow
      if (epoch !== this.lifecycleEpoch || !pending || pending.isDestroyed()) return null
      this.applyHudBoundsIfNeeded(pending, bounds)
      return pending
    }
    const createPromise: Promise<BrowserWindow | null> = (async (): Promise<BrowserWindow | null> => {
      try {
        const win = this.deps.createWindow
          ? await this.deps.createWindow(bounds)
          : await defaultCreateHudWindow(bounds, this.deps.platform, this.deps.osRelease, this.deps.excludeFromCapture)
        if (epoch !== this.lifecycleEpoch) {
          if (!win.isDestroyed()) {
            try { win.destroy() } catch { /* ignore */ }
          }
          return null
        }
        if (this.window && !this.window.isDestroyed() && this.window !== win) {
          try { win.destroy() } catch { /* ignore */ }
          this.applyHudBoundsIfNeeded(this.window, bounds)
          return this.window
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
      } catch (error) {
        console.warn('[cua-overlay] Failed to create CUA HUD window:', error instanceof Error ? error.message : String(error))
        return null
      }
    })().finally(() => {
      if (this.creatingHudWindow === createPromise) {
        this.creatingHudWindow = null
        this.creatingHudEpoch = -1
      }
    })
    this.creatingHudWindow = createPromise
    this.creatingHudEpoch = epoch
    return createPromise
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

  private async resolveDisplayGeometry(rect?: Rect): Promise<{ workArea: Rect; fullBounds: Rect }> {
    if (this.deps.displayWorkAreaFor) {
      const workArea = this.deps.displayWorkAreaFor(rect)
      const fullBounds = this.deps.displayBoundsFor ? this.deps.displayBoundsFor(rect ?? workArea) : workArea
      return { workArea, fullBounds }
    }
    if (this.deps.displayBoundsFor) {
      const bounds = this.deps.displayBoundsFor(rect ?? { x: 0, y: 0, width: 1, height: 1 })
      return { workArea: bounds, fullBounds: bounds }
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
    return {
      workArea: display.workArea ?? display.bounds,
      fullBounds: display.bounds
    }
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
  release: string = osRelease(),
  excludeFromCapture = false
): Promise<BrowserWindow> {
  const { BrowserWindow } = await import('electron')
  const preloadPath = resolveHudPreloadPath()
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
  if (shouldEnableContentProtection(platform, release, excludeFromCapture) && typeof win.setContentProtection === 'function') {
    win.setContentProtection(true)
  }
  raiseOverlayWindow(win, platform)
  if (platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, MAC_OVERLAY_WORKSPACE_OPTIONS)
  }
  const html = buildHudHtml(formatGlobalStopShortcutLabel(platform))
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  return win
}

async function defaultCreatePointerWindow(
  bounds: Rect,
  platform: string = process.platform,
  release: string = osRelease(),
  excludeFromCapture = false
): Promise<BrowserWindow> {
  const { BrowserWindow } = await import('electron')
  const win = new BrowserWindow({
    ...(platform === 'darwin' ? { type: 'panel' } : {}),
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    // Pointer indicator is strictly non-interactive & click-through so it NEVER
    // steals keyboard focus or blocks mouse clicks / Paint strokes.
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

  if (typeof win.setIgnoreMouseEvents === 'function') {
    win.setIgnoreMouseEvents(true)
  }
  if (shouldEnableContentProtection(platform, release, excludeFromCapture) && typeof win.setContentProtection === 'function') {
    win.setContentProtection(true)
  }
  raiseOverlayWindow(win, platform)
  if (platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, MAC_OVERLAY_WORKSPACE_OPTIONS)
  }
  const html = buildPointerHtml()
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  return win
}

let overlayService: CuaOverlayService | undefined
export function getCuaOverlayService(): CuaOverlayService {
  overlayService ??= new CuaOverlayService()
  return overlayService
}
