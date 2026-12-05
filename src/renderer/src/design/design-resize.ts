/**
 * Design 画布缩放手柄逻辑。
 *
 * 8 个方向的手柄：
 *   nw───n───ne
 *   │         │
 *   w    ·    e
 *   │         │
 *   sw───s───se
 *
 * 拖拽手柄时根据方向重算元素的 x/y/w/h：
 * - 拖右边（e）：w 变，x/y 不变
 * - 拖左边（w）：x 和 w 同时变（左边移动，右边固定）
 * - 拖角（如 nw）：x/y/w/h 都变
 *
 * 最小尺寸约束：w/h 不小于 MIN_ELEMENT_SIZE（避免缩到 0 或负数）。
 */

/** 8 个缩放方向 */
export const RESIZE_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const

export type ResizeHandle = (typeof RESIZE_HANDLES)[number]

/** 最小元素尺寸（像素），防止缩到不可见 */
export const MIN_ELEMENT_SIZE = 5

/** 元素边界（缩放计算的输入/输出） */
export type ElementBounds = {
  x: number
  y: number
  w: number
  h: number
}

export type ResizeOptions = {
  rotation?: number
  preserveAspectRatio?: boolean
}

/**
 * 根据手柄方向和鼠标 delta，计算缩放后的元素边界。
 * 支持旋转元素（局部坐标系投影 + 锚点反算）以及 Shift 等比缩放。
 *
 * @param handle 手柄方向
 * @param start 缩放开始时的元素边界
 * @param deltaX 鼠标 X 位移（SVG 坐标系）
 * @param deltaY 鼠标 Y 位移（SVG 坐标系）
 * @param options 可选旋转角度与等比锁定
 * @returns 新的元素边界（已取整，w/h ≥ MIN_ELEMENT_SIZE）
 */
export function computeResizedBounds(
  handle: ResizeHandle,
  start: ElementBounds,
  deltaX: number,
  deltaY: number,
  options?: ResizeOptions
): ElementBounds {
  const rotation = options?.rotation ?? 0
  const preserveAspectRatio = options?.preserveAspectRatio === true
  const isCorner = handle.length === 2
  const aspect = start.h > 0 ? start.w / start.h : 1

  // Rotate world delta into element-local axes when rotated
  const rad = (rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const localDx = rotation !== 0 ? deltaX * cos + deltaY * sin : deltaX
  const localDy = rotation !== 0 ? -deltaX * sin + deltaY * cos : deltaY

  let dw = 0
  let dh = 0
  if (handle.includes('e')) dw = localDx
  else if (handle.includes('w')) dw = -localDx
  if (handle.includes('s')) dh = localDy
  else if (handle.includes('n')) dh = -localDy

  let w = start.w + dw
  let h = start.h + dh

  if (preserveAspectRatio && isCorner && Number.isFinite(aspect) && aspect > 0) {
    if (Math.abs(dw) / Math.max(1, start.w) >= Math.abs(dh) / Math.max(1, start.h)) {
      w = Math.max(MIN_ELEMENT_SIZE, w)
      h = Math.max(MIN_ELEMENT_SIZE, w / aspect)
    } else {
      h = Math.max(MIN_ELEMENT_SIZE, h)
      w = Math.max(MIN_ELEMENT_SIZE, h * aspect)
    }
  } else {
    w = Math.max(MIN_ELEMENT_SIZE, w)
    h = Math.max(MIN_ELEMENT_SIZE, h)
  }

  // Axis-aligned fast path (preserves exact legacy rounding & anchor semantics)
  if (rotation === 0) {
    let x = start.x
    let y = start.y
    if (handle.includes('w')) x = start.x + start.w - w
    if (handle.includes('n')) y = start.y + start.h - h
    return {
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h)
    }
  }

  // Rotated resize: keep opposite anchor edge/corner stationary in world space
  const startCx = start.x + start.w / 2
  const startCy = start.y + start.h / 2
  const signX = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const signY = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  const localCenterShiftX = (signX * (w - start.w)) / 2
  const localCenterShiftY = (signY * (h - start.h)) / 2
  const nextCx = startCx + localCenterShiftX * cos - localCenterShiftY * sin
  const nextCy = startCy + localCenterShiftX * sin + localCenterShiftY * cos
  return {
    x: Math.round(nextCx - w / 2),
    y: Math.round(nextCy - h / 2),
    w: Math.round(w),
    h: Math.round(h)
  }
}

/**
 * 获取手柄在元素边界上的位置（SVG 坐标）。
 * 用于渲染手柄的小方块。
 */
export function handlePosition(handle: ResizeHandle, bounds: ElementBounds): { x: number; y: number } {
  const { x, y, w, h } = bounds
  const cx = x + w / 2
  const cy = y + h / 2
  const right = x + w
  const bottom = y + h

  switch (handle) {
    case 'nw': return { x, y }
    case 'n': return { x: cx, y }
    case 'ne': return { x: right, y }
    case 'e': return { x: right, y: cy }
    case 'se': return { x: right, y: bottom }
    case 's': return { x: cx, y: bottom }
    case 'sw': return { x, y: bottom }
    case 'w': return { x, y: cy }
    default: return { x: cx, y: cy }
  }
}

/**
 * 手柄方向 → 鼠标光标 CSS 值。
 */
export function cursorForHandle(handle: ResizeHandle): string {
  switch (handle) {
    case 'n': case 's': return 'ns-resize'
    case 'e': case 'w': return 'ew-resize'
    case 'ne': case 'sw': return 'nesw-resize'
    case 'nw': case 'se': return 'nwse-resize'
    default: return 'default'
  }
}
