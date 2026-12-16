import type { BrowserWindow } from 'electron'
import type { CuaActivitySnapshot } from '../../shared/managed-cua-driver'

const BORDER_IDLE_HIDE_MS = 18_000
const POINTER_IDLE_HIDE_MS = 12_000
const GLOBAL_STOP_SHORTCUT = 'CommandOrControl+Shift+Escape'
const MOUSE_POLL_INTERVAL_MS = 120
const MOUSE_OVERRIDE_GRACE_MS = 450
const MOUSE_OVERRIDE_DISTANCE_PX = 140
const MOUSE_OVERRIDE_CONSECUTIVE_HITS = 2
const POINTER_ACTION_KINDS = new Set(['click', 'double_click', 'right_click', 'drag', 'scroll', 'run_steps', 'move_cursor'])

export const MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL = 'pop-up-menu' as const

export const MAC_OVERLAY_WORKSPACE_OPTIONS = {
  visibleOnFullScreen: true,
  // CRITICAL: prevents Electron on macOS from calling TransformProcessType(UIElement),
  // which removes RailWise AI's Dock icon and pushes its main window behind other apps!
  skipTransformProcessType: true
} as const

export type CuaSafetyInterruptReason = 'hotkey' | 'mouse_override'
export type CuaSafetyInterruptHandler = (event: { threadId?: string; reason: CuaSafetyInterruptReason }) => void | Promise<void>

export type CuaOverlayPointerPoint = {
  x: number
  y: number
  clickPulse: boolean
  label?: string
}

export type CuaOverlayRenderPayload = {
  border: { x: number; y: number; width: number; height: number; label?: string } | null
  pointer: CuaOverlayPointerPoint | null
  waypoints?: CuaOverlayPointerPoint[]
  reducedMotion: boolean
}

export function computeRectOverlapRatio(
  target: { x: number; y: number; width: number; height: number },
  occluder: { x: number; y: number; width: number; height: number }
): number {
  const area = target.width * target.height
  if (area <= 0) return 0
  const x1 = Math.max(target.x, occluder.x)
  const y1 = Math.max(target.y, occluder.y)
  const x2 = Math.min(target.x + target.width, occluder.x + occluder.width)
  const y2 = Math.min(target.y + target.height, occluder.y + occluder.height)
  if (x2 <= x1 || y2 <= y1) return 0
  return ((x2 - x1) * (y2 - y1)) / area
}

/**
 * Computes minimum Euclidean distance from a point to a polyline (sequence of
 * waypoints). Used to ensure foreground AI mouse drags / multi-step paths never
 * falsely trip `mouse_override`, while real human deviation away from the path
 * triggers immediate handoff.
 */
export function distanceToPolyline(
  point: { x: number; y: number },
  polyline: ReadonlyArray<{ x: number; y: number }>
): number {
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

function resolveOverlayPointerLabel(snapshot: CuaActivitySnapshot): string | undefined {
  switch (snapshot.actionKind) {
    case 'click':
      return '点击'
    case 'double_click':
      return '双击'
    case 'right_click':
      return '右键'
    case 'drag':
      return '拖拽'
    case 'move_cursor':
      return '移动鼠标'
    case 'scroll':
      return '滚动'
    case 'type_text':
    case 'set_value':
      return '输入'
    case 'press_key':
    case 'hotkey': {
      const m = /按下\s+([^\s，。]+)/.exec(snapshot.actionSummary ?? '')
      return m?.[1] ? `按 ${m[1]}` : '按键'
    }
    case 'bring_to_front':
      return '前置窗口'
    case 'get_window_state':
    case 'zoom':
      return '观察画面'
    default:
      return undefined
  }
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
  #trail-svg {
    position: fixed; inset: 0; width: 100%; height: 100%;
    pointer-events: none; overflow: visible;
  }
  #pointer {
    position: fixed; display: none; left: 0; top: 0;
    transition: left 210ms cubic-bezier(0.22, 1, 0.36, 1), top 210ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  #pointer-ring {
    position: absolute; left: -14px; top: -14px; width: 28px; height: 28px;
    border-radius: 9999px; border: 2px solid rgba(37, 99, 235, 0.85);
    background: rgba(37, 99, 235, 0.14);
    box-shadow: 0 0 14px rgba(37, 99, 235, 0.45);
    opacity: 0;
  }
  #pointer.pulse #pointer-ring { animation: cua-ripple 520ms ease-out; }
  #pointer-arrow {
    position: absolute; left: -2px; top: -2px; width: 24px; height: 24px;
    filter: drop-shadow(0 2px 5px rgba(15, 23, 42, 0.42));
  }
  #pointer-tag {
    position: absolute; left: 16px; top: 16px;
    padding: 2px 7px; border-radius: 999px;
    background: #2563eb; color: #ffffff;
    font-size: 10.5px; font-weight: 700; white-space: nowrap;
    box-shadow: 0 2px 8px rgba(37, 99, 235, 0.38);
  }
  body.reduced-motion #border, body.reduced-motion #pointer { transition: none; }
  body.reduced-motion #pointer.pulse #pointer-ring { animation: none; }
  @keyframes cua-ripple {
    0% { transform: scale(0.45); opacity: 1; }
    100% { transform: scale(2.1); opacity: 0; }
  }
</style>
</head>
<body>
  <div id="border"><span id="label"></span></div>
  <svg id="trail-svg"></svg>
  <div id="pointer">
    <div id="pointer-ring"></div>
    <svg id="pointer-arrow" viewBox="0 0 24 24" fill="none">
      <path d="M4 2.5L19.5 12.2L12.6 13.7L9.3 20.5L4 2.5Z" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>
    <span id="pointer-tag">RailWise AI</span>
  </div>
  <script>
    window.__cuaWaypointTimer = null;
    function applyPointerPoint(pointer, tag, pt, reducedMotion) {
      pointer.style.display = 'block';
      pointer.style.left = Math.round(pt.x) + 'px';
      pointer.style.top = Math.round(pt.y) + 'px';
      if (tag) {
        tag.textContent = pt.label ? ('RailWise AI · ' + pt.label) : 'RailWise AI';
      }
      pointer.classList.remove('pulse');
      if (pt.clickPulse && !reducedMotion) {
        void pointer.offsetWidth;
        pointer.classList.add('pulse');
      }
    }
    window.__applyCuaOverlay = function(payload) {
      if (window.__cuaWaypointTimer) {
        clearTimeout(window.__cuaWaypointTimer);
        window.__cuaWaypointTimer = null;
      }
      document.body.classList.toggle('reduced-motion', Boolean(payload && payload.reducedMotion));
      var border = document.getElementById('border');
      var label = document.getElementById('label');
      var trailSvg = document.getElementById('trail-svg');
      var pointer = document.getElementById('pointer');
      var tag = document.getElementById('pointer-tag');
      if (trailSvg) trailSvg.innerHTML = '';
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
      var waypoints = payload && Array.isArray(payload.waypoints) && payload.waypoints.length > 1
        ? payload.waypoints
        : null;
      if (waypoints && trailSvg) {
        var pts = waypoints.map(function(p) { return Math.round(p.x) + ',' + Math.round(p.y); }).join(' ');
        var ns = 'http://www.w3.org/2000/svg';
        var poly = document.createElementNS(ns, 'polyline');
        poly.setAttribute('points', pts);
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', 'rgba(37, 99, 235, 0.72)');
        poly.setAttribute('stroke-width', '3');
        poly.setAttribute('stroke-linecap', 'round');
        poly.setAttribute('stroke-linejoin', 'round');
        poly.setAttribute('stroke-dasharray', '7 5');
        trailSvg.appendChild(poly);
        for (var wi = 0; wi < waypoints.length; wi++) {
          var dot = document.createElementNS(ns, 'circle');
          dot.setAttribute('cx', String(Math.round(waypoints[wi].x)));
          dot.setAttribute('cy', String(Math.round(waypoints[wi].y)));
          dot.setAttribute('r', wi === 0 ? '4.5' : '5.5');
          dot.setAttribute('fill', wi === 0 ? '#FFFFFF' : '#2563EB');
          dot.setAttribute('stroke', '#2563EB');
          dot.setAttribute('stroke-width', '2');
          trailSvg.appendChild(dot);
        }
      }
      if (waypoints) {
        var idx = 0;
        var reduced = Boolean(payload.reducedMotion);
        var stepDelay = waypoints.length === 2 ? (reduced ? 120 : 320) : (reduced ? 120 : 240);
        var step = function() {
          if (idx >= waypoints.length) return;
          applyPointerPoint(pointer, tag, waypoints[idx], reduced);
          idx += 1;
          if (idx < waypoints.length) {
            window.__cuaWaypointTimer = setTimeout(step, stepDelay);
          }
        };
        step();
      } else if (payload && payload.pointer) {
        applyPointerPoint(pointer, tag, payload.pointer, Boolean(payload.reducedMotion));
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
  getMainWindowBounds?: () => { x: number; y: number; width: number; height: number } | null
  isReducedMotion?: () => boolean
  getCursorPoint?: () => { x: number; y: number }
  registerGlobalStop?: (accelerator: string, handler: () => void) => boolean
  unregisterGlobalStop?: (accelerator: string) => void
  nowMs?: () => number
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
  private activeThreadId: string | undefined
  private interruptHandler?: CuaSafetyInterruptHandler
  private mainWindowBoundsProvider?: () => { x: number; y: number; width: number; height: number } | null
  private shortcutRegistered = false
  private mousePollTimer?: ReturnType<typeof setInterval>
  private lastActionAnchor?: {
    trajectory: Array<{ x: number; y: number }>
    startedAt: number
    consecutiveDrift: number
    prevCursor?: { x: number; y: number }
  }
  private readonly lastPointerByWindow = new Map<string, { x: number; y: number }>()

  constructor(private readonly deps: OverlayDependencies = {}) {}

  setInterruptHandler(handler: CuaSafetyInterruptHandler | undefined): void {
    this.interruptHandler = handler
  }

  setMainWindowBoundsProvider(provider: (() => { x: number; y: number; width: number; height: number } | null) | undefined): void {
    this.mainWindowBoundsProvider = provider
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.clear()
  }

  lastRenderedPayload(): CuaOverlayRenderPayload | null {
    return this.lastPayload
  }

  async applyActivity(snapshot: CuaActivitySnapshot | null): Promise<void> {
    if (!snapshot || snapshot.phase === 'idle' || snapshot.phase === 'setup_needed') {
      this.clear()
      return
    }
    this.activeThreadId = snapshot.threadId
    await this.armSafetyInterrupts(snapshot)

    if (!this.enabled || (!snapshot.windowBounds && !snapshot.actionPoint && !snapshot.actionWaypoints?.length)) {
      this.clearVisualOnly()
      return
    }
    const hasWindowBounds = Boolean(snapshot.windowBounds && snapshot.windowBounds.width >= 16 && snapshot.windowBounds.height >= 16)
    const firstWaypoint = snapshot.actionWaypoints?.[0]
    const targetRect = hasWindowBounds
      ? snapshot.windowBounds!
      : {
          x: (snapshot.actionPoint ?? firstWaypoint)!.x,
          y: (snapshot.actionPoint ?? firstWaypoint)!.y,
          width: 1,
          height: 1
        }

    // In background mode, never draw a ghost border/pointer on top of RailWise AI's
    // own main window when the target app is hidden behind it — the in-app Live Mirror
    // card displays the annotated live view cleanly instead.
    if (snapshot.deliveryMode === 'background' && hasWindowBounds) {
      const mainBounds = (this.mainWindowBoundsProvider ?? this.deps.getMainWindowBounds)?.() ?? null
      if (mainBounds && computeRectOverlapRatio(targetRect, mainBounds) >= 0.45) {
        this.clearVisualOnly()
        return
      }
    }

    const displayBounds = await this.resolveDisplayBounds(targetRect)
    const relativeBorder = hasWindowBounds
      ? {
          x: targetRect.x - displayBounds.x,
          y: targetRect.y - displayBounds.y,
          width: targetRect.width,
          height: targetRect.height,
          label: snapshot.appName
            ? `RailWise AI · ${snapshot.appName}${snapshot.deliveryMode === 'background' ? '（后台）' : '（动鼠标即接管）'}`
            : 'RailWise AI'
        }
      : null
    const originX = relativeBorder ? relativeBorder.x : -displayBounds.x
    const originY = relativeBorder ? relativeBorder.y : -displayBounds.y
    const windowKey =
      snapshot.pid !== undefined && snapshot.windowId
        ? `${snapshot.pid}:${snapshot.windowId}`
        : snapshot.windowId || snapshot.appId || snapshot.appName || undefined
    const actionTag = resolveOverlayPointerLabel(snapshot)
    const relativeWaypoints: CuaOverlayPointerPoint[] | undefined =
      snapshot.actionWaypoints && snapshot.actionWaypoints.length > 0
        ? snapshot.actionWaypoints.map((pt) => ({
            x: originX + pt.x,
            y: originY + pt.y,
            clickPulse: snapshot.phase === 'acting',
            ...(pt.label ? { label: pt.label } : actionTag ? { label: actionTag } : {})
          }))
        : undefined
    const explicitLocalPoint =
      snapshot.actionWaypoints && snapshot.actionWaypoints.length > 0
        ? snapshot.actionWaypoints[snapshot.actionWaypoints.length - 1]
        : snapshot.actionPoint
    if (windowKey && explicitLocalPoint) {
      this.lastPointerByWindow.set(windowKey, { x: explicitLocalPoint.x, y: explicitLocalPoint.y })
    }
    const rememberedLocal = !explicitLocalPoint && windowKey ? this.lastPointerByWindow.get(windowKey) : undefined
    const relativePointer: CuaOverlayPointerPoint | null =
      relativeWaypoints?.[relativeWaypoints.length - 1] ??
      (snapshot.actionPoint
        ? {
            x: originX + snapshot.actionPoint.x,
            y: originY + snapshot.actionPoint.y,
            clickPulse: snapshot.phase === 'acting',
            ...(actionTag ? { label: actionTag } : {})
          }
        : rememberedLocal && relativeBorder
          ? {
              x: relativeBorder.x + Math.max(0, Math.min(relativeBorder.width, rememberedLocal.x)),
              y: relativeBorder.y + Math.max(0, Math.min(relativeBorder.height, rememberedLocal.y)),
              clickPulse: snapshot.phase === 'acting',
              ...(actionTag ? { label: actionTag } : {})
            }
          : relativeBorder
            ? {
                x: relativeBorder.x + Math.round(relativeBorder.width * 0.5),
                y: relativeBorder.y + Math.round(relativeBorder.height * 0.35),
                clickPulse: snapshot.phase === 'acting',
                ...(actionTag ? { label: actionTag } : {})
              }
            : null)

    const reducedMotion = await this.checkReducedMotion()
    const payload: CuaOverlayRenderPayload = {
      border: relativeBorder,
      pointer: relativePointer,
      ...(relativeWaypoints && relativeWaypoints.length > 1 ? { waypoints: relativeWaypoints } : {}),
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
    this.disarmSafetyInterrupts()
    this.activeThreadId = undefined
    this.lastPointerByWindow.clear()
    this.clearVisualOnly()
  }

  private clearVisualOnly(): void {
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

  private async armSafetyInterrupts(snapshot: CuaActivitySnapshot): Promise<void> {
    if (!this.shortcutRegistered) {
      try {
        const ok = this.deps.registerGlobalStop
          ? this.deps.registerGlobalStop(GLOBAL_STOP_SHORTCUT, () => this.triggerInterrupt('hotkey'))
          : (await import('electron')).globalShortcut.register(GLOBAL_STOP_SHORTCUT, () => this.triggerInterrupt('hotkey'))
        this.shortcutRegistered = Boolean(ok)
      } catch {
        this.shortcutRegistered = false
      }
    }

    // Physical mouse takeover detection during foreground pointer actions (Skydive-style human priority).
    // Skip arming on pure keyboard-only actions (press_key / hotkey / type_text) so resting a hand on
    // the mouse while watching AI press arrow keys never falsely aborts the session.
    const isPointerAction = !snapshot.actionKind || POINTER_ACTION_KINDS.has(snapshot.actionKind)
    if (snapshot.phase === 'acting' && snapshot.deliveryMode === 'foreground' && isPointerAction) {
      const now = (this.deps.nowMs ?? Date.now)()
      const baseScreenX = snapshot.windowBounds?.x ?? 0
      const baseScreenY = snapshot.windowBounds?.y ?? 0
      const trajectory: Array<{ x: number; y: number }> =
        snapshot.actionWaypoints && snapshot.actionWaypoints.length > 0
          ? snapshot.actionWaypoints.map((pt) => ({ x: baseScreenX + pt.x, y: baseScreenY + pt.y }))
          : snapshot.actionPoint
            ? [{ x: baseScreenX + snapshot.actionPoint.x, y: baseScreenY + snapshot.actionPoint.y }]
            : []
      const initialCursor = await this.readCursorPoint()
      if (initialCursor) {
        this.lastActionAnchor = {
          trajectory: trajectory.length > 0 ? trajectory : [initialCursor],
          startedAt: now,
          consecutiveDrift: 0,
          prevCursor: initialCursor
        }
        if (!this.mousePollTimer) {
          this.mousePollTimer = setInterval(() => {
            void this.pollMouseOverride()
          }, MOUSE_POLL_INTERVAL_MS)
          this.mousePollTimer.unref?.()
        }
      }
    } else {
      this.stopMousePolling()
    }
  }

  private async pollMouseOverride(): Promise<void> {
    const anchor = this.lastActionAnchor
    if (!anchor || !this.activeThreadId) return
    const now = (this.deps.nowMs ?? Date.now)()
    if (now - anchor.startedAt < MOUSE_OVERRIDE_GRACE_MS) return
    const cursor = await this.readCursorPoint()
    if (!cursor) return
    const distFromPath = distanceToPolyline(cursor, anchor.trajectory)
    const stepMove = anchor.prevCursor ? Math.hypot(cursor.x - anchor.prevCursor.x, cursor.y - anchor.prevCursor.y) : 0
    anchor.prevCursor = cursor
    if (distFromPath >= MOUSE_OVERRIDE_DISTANCE_PX && stepMove >= 25) {
      anchor.consecutiveDrift += 1
      if (anchor.consecutiveDrift >= MOUSE_OVERRIDE_CONSECUTIVE_HITS) {
        this.triggerInterrupt('mouse_override')
      }
    } else {
      anchor.consecutiveDrift = 0
    }
  }

  private async readCursorPoint(): Promise<{ x: number; y: number } | null> {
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
    this.lastActionAnchor = undefined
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
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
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
  win.setAlwaysOnTop(true, process.platform === 'darwin' ? MAC_OVERLAY_ALWAYS_ON_TOP_LEVEL : 'floating')
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, MAC_OVERLAY_WORKSPACE_OPTIONS)
  }
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`)
  return win
}

let overlayService: CuaOverlayService | undefined
export function getCuaOverlayService(): CuaOverlayService {
  overlayService ??= new CuaOverlayService()
  return overlayService
}
