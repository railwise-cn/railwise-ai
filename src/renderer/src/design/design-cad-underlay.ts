import type { DesignCadUnderlay } from '@shared/design-document'
import {
  parseAsciiDxfScene,
  resolveDxfColorHex,
  type DxfEntity,
  type DxfPoint2D,
  type ParsedDxfScene
} from '@shared/dxf-parser'
import {
  buildSpatialIndexFromDxfEntities,
  type DesignCadSpatialIndex,
  type OsnapMode,
  type OsnapPoint,
  type SpatialRect
} from './design-spatial-index'

// ---------------------------------------------------------------------------
// 锁定式 CAD 矢量底图运行时缓存 + 高 DPI 离屏 Canvas2D 混合渲染器
// ---------------------------------------------------------------------------

export type CachedCadUnderlayRuntime = {
  underlayId: string
  scene: ParsedDxfScene
  spatialIndex: DesignCadSpatialIndex
  sourceSignature: string
}

const runtimeCache = new Map<string, CachedCadUnderlayRuntime>()

function computeSourceSignature(source: string): string {
  return `${source.length}:${source.slice(0, 64)}:${source.slice(-64)}`
}

/**
 * 显式向运行时注册 DXF 底图解析结果与四叉树空间索引。
 * 适合超大 DXF（无需将数 MB 文本写入文档 JSON 持久化层，仍能保持 60fps Canvas2D 渲染与 OSNAP）。
 */
export function registerCadUnderlaySource(
  underlayId: string,
  dxfContent: string
): CachedCadUnderlayRuntime {
  const sig = computeSourceSignature(dxfContent)
  const existing = runtimeCache.get(underlayId)
  if (existing && existing.sourceSignature === sig) {
    return existing
  }
  const scene = parseAsciiDxfScene(dxfContent)
  const spatialIndex = buildSpatialIndexFromDxfEntities(scene.entities, {
    minX: scene.minX,
    minY: scene.minY,
    maxX: scene.maxX,
    maxY: scene.maxY
  })
  const entry: CachedCadUnderlayRuntime = {
    underlayId,
    scene,
    spatialIndex,
    sourceSignature: sig
  }
  runtimeCache.set(underlayId, entry)
  return entry
}

export function getCadUnderlayRuntime(underlay: DesignCadUnderlay): CachedCadUnderlayRuntime | null {
  const cached = runtimeCache.get(underlay.id)
  if (underlay.dxfContent) {
    const sig = computeSourceSignature(underlay.dxfContent)
    if (cached && cached.sourceSignature === sig) return cached
    return registerCadUnderlaySource(underlay.id, underlay.dxfContent)
  }
  return cached ?? null
}

export function clearCadUnderlayRuntime(underlayId?: string): void {
  if (underlayId) runtimeCache.delete(underlayId)
  else runtimeCache.clear()
}

export type CadUnderlayTransform = {
  baseScale: number
  effectiveScale: number
  isRotated: boolean
  cx: number
  cy: number
  pageWidth: number
  pageHeight: number
  offsetX: number
  offsetY: number
  worldToPage: (wx: number, wy: number) => DxfPoint2D
  pageToWorld: (px: number, py: number) => DxfPoint2D
}

/** 计算 CAD 世界坐标 ↔ Design 画布页面像素坐标的双向投影变换 */
export function createCadUnderlayTransform(
  scene: ParsedDxfScene,
  underlay: DesignCadUnderlay,
  pageWidth: number,
  pageHeight: number,
  pad = 36
): CadUnderlayTransform {
  const rawSpanX = Math.max(scene.maxX - scene.minX, 1e-3)
  const rawSpanY = Math.max(scene.maxY - scene.minY, 1e-3)
  const isRotated = Boolean(underlay.autoRotateTall) && rawSpanY > rawSpanX * 1.8
  const spanX = isRotated ? rawSpanY : rawSpanX
  const spanY = isRotated ? rawSpanX : rawSpanY
  const baseScale = Math.min((pageWidth - pad * 2) / spanX, (pageHeight - pad * 2) / spanY)
  const effectiveScale = baseScale * (underlay.scale > 0 ? underlay.scale : 1)
  const cx = (scene.minX + scene.maxX) / 2
  const cy = (scene.minY + scene.maxY) / 2
  const offsetX = underlay.offsetX ?? 0
  const offsetY = underlay.offsetY ?? 0

  const worldToPage = (wx: number, wy: number): DxfPoint2D => ({
    x: (isRotated ? pageWidth / 2 + (wy - cy) * effectiveScale : pageWidth / 2 + (wx - cx) * effectiveScale) + offsetX,
    y: (isRotated ? pageHeight / 2 - (wx - cx) * effectiveScale : pageHeight / 2 - (wy - cy) * effectiveScale) + offsetY
  })

  const pageToWorld = (px: number, py: number): DxfPoint2D => {
    const dx = (px - offsetX - pageWidth / 2) / effectiveScale
    const dy = (pageHeight / 2 - (py - offsetY)) / effectiveScale
    return isRotated
      ? { x: cx + dy, y: cy + dx }
      : { x: cx + dx, y: cy + dy }
  }

  return {
    baseScale,
    effectiveScale,
    isRotated,
    cx,
    cy,
    pageWidth,
    pageHeight,
    offsetX,
    offsetY,
    worldToPage,
    pageToWorld
  }
}

/** 在指定画布页面坐标处对全部可见 CAD 底图执行 O(log N) OSNAP 捕捉 */
export function queryCadUnderlaysOsnap(
  underlays: ReadonlyArray<DesignCadUnderlay>,
  pageX: number,
  pageY: number,
  pageWidth: number,
  pageHeight: number,
  maxRadiusPagePx: number,
  options?: {
    enabledModes?: ReadonlySet<OsnapMode>
    fromPagePoint?: DxfPoint2D | null
  }
): OsnapPoint | null {
  let best: OsnapPoint | null = null
  for (const underlay of underlays) {
    if (!underlay.visible) continue
    const runtime = getCadUnderlayRuntime(underlay)
    if (!runtime) continue
    const transform = createCadUnderlayTransform(runtime.scene, underlay, pageWidth, pageHeight)
    const worldCursor = transform.pageToWorld(pageX, pageY)
    const worldRadius = maxRadiusPagePx / Math.max(transform.effectiveScale, 1e-6)
    const fromWorld = options?.fromPagePoint
      ? transform.pageToWorld(options.fromPagePoint.x, options.fromPagePoint.y)
      : null
    const hiddenLayers = underlay.hiddenLayers?.length ? new Set(underlay.hiddenLayers) : undefined
    const snap = runtime.spatialIndex.queryNearestSnap(worldCursor.x, worldCursor.y, worldRadius, {
      enabledModes: options?.enabledModes,
      hiddenLayers,
      fromPoint: fromWorld
    })
    if (!snap) continue
    const snappedPage = transform.worldToPage(snap.x, snap.y)
    const pageDist = Math.hypot(snappedPage.x - pageX, snappedPage.y - pageY)
    if (!best || pageDist < best.distance) {
      best = {
        x: snappedPage.x,
        y: snappedPage.y,
        mode: snap.mode,
        distance: pageDist,
        sourceLayer: snap.sourceLayer
      }
    }
  }
  return best
}

function drawDxfEntityOnContext2D(
  ctx: CanvasRenderingContext2D,
  entity: DxfEntity,
  transform: CadUnderlayTransform,
  scene: ParsedDxfScene,
  strokeScale: number
): void {
  const layerColor = scene.layerTable[entity.layer]?.color
  const color = resolveDxfColorHex(entity.color, {
    layerColor,
    trueColor: entity.trueColor,
    forLightBackground: true
  })

  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(0.75, 1.15 * strokeScale)

  switch (entity.kind) {
    case 'line': {
      const p1 = transform.worldToPage(entity.x1, entity.y1)
      const p2 = transform.worldToPage(entity.x2, entity.y2)
      ctx.beginPath()
      ctx.moveTo(p1.x, p1.y)
      ctx.lineTo(p2.x, p2.y)
      ctx.stroke()
      break
    }
    case 'polyline':
    case 'spline':
    case 'ellipse': {
      if (entity.points.length < 2) break
      ctx.beginPath()
      const first = transform.worldToPage(entity.points[0]!.x, entity.points[0]!.y)
      ctx.moveTo(first.x, first.y)
      for (let i = 1; i < entity.points.length; i += 1) {
        const pt = transform.worldToPage(entity.points[i]!.x, entity.points[i]!.y)
        ctx.lineTo(pt.x, pt.y)
      }
      if ('closed' in entity && entity.closed) ctx.closePath()
      ctx.stroke()
      break
    }
    case 'circle': {
      const c = transform.worldToPage(entity.cx, entity.cy)
      const r = Math.max(0.8, entity.r * transform.effectiveScale)
      ctx.beginPath()
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2)
      ctx.stroke()
      break
    }
    case 'arc': {
      const c = transform.worldToPage(entity.cx, entity.cy)
      const r = Math.max(0.8, entity.r * transform.effectiveScale)
      // CAD Y-up CCW angle maps to Canvas Y-down CW (-angle) when not rotated
      const sRad = (entity.startAngle * Math.PI) / 180
      const eRad = (entity.endAngle * Math.PI) / 180
      ctx.beginPath()
      if (transform.isRotated) {
        ctx.arc(c.x, c.y, r, sRad - Math.PI / 2, eRad - Math.PI / 2, false)
      } else {
        ctx.arc(c.x, c.y, r, -sRad, -eRad, true)
      }
      ctx.stroke()
      break
    }
    case 'hatch': {
      ctx.save()
      for (const loop of entity.loops) {
        if (loop.length < 2) continue
        ctx.beginPath()
        const first = transform.worldToPage(loop[0]!.x, loop[0]!.y)
        ctx.moveTo(first.x, first.y)
        for (let i = 1; i < loop.length; i += 1) {
          const pt = transform.worldToPage(loop[i]!.x, loop[i]!.y)
          ctx.lineTo(pt.x, pt.y)
        }
        ctx.closePath()
        ctx.globalAlpha *= 0.14
        ctx.fill()
        ctx.globalAlpha /= 0.14
        ctx.lineWidth = Math.max(0.5, 0.75 * strokeScale)
        ctx.stroke()
      }
      ctx.restore()
      break
    }
    case 'solid': {
      if (entity.points.length < 3) break
      ctx.save()
      ctx.beginPath()
      const first = transform.worldToPage(entity.points[0]!.x, entity.points[0]!.y)
      ctx.moveTo(first.x, first.y)
      for (let i = 1; i < entity.points.length; i += 1) {
        const pt = transform.worldToPage(entity.points[i]!.x, entity.points[i]!.y)
        ctx.lineTo(pt.x, pt.y)
      }
      ctx.closePath()
      ctx.globalAlpha *= 0.25
      ctx.fill()
      ctx.globalAlpha /= 0.25
      ctx.stroke()
      ctx.restore()
      break
    }
    case 'point': {
      const p = transform.worldToPage(entity.x, entity.y)
      ctx.beginPath()
      ctx.arc(p.x, p.y, Math.max(1.5, 2.2 * strokeScale), 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'text': {
      const p = transform.worldToPage(entity.x, entity.y)
      const fontPx = Math.min(18, Math.max(8, entity.height * transform.effectiveScale * 0.7))
      ctx.save()
      ctx.translate(p.x, p.y)
      if (entity.rotation) ctx.rotate((-entity.rotation * Math.PI) / 180)
      ctx.font = `${fontPx.toFixed(1)}px ui-monospace, SFMono-Regular, Menlo, monospace`
      ctx.fillText(entity.text.split('\n')[0] ?? entity.text, 0, 0)
      ctx.restore()
      break
    }
    case 'dimension': {
      const p1 = transform.worldToPage(entity.p1.x, entity.p1.y)
      const p2 = transform.worldToPage(entity.p2.x, entity.p2.y)
      const tp = transform.worldToPage(entity.textPos.x, entity.textPos.y)
      ctx.beginPath()
      ctx.moveTo(p1.x, p1.y)
      ctx.lineTo(p2.x, p2.y)
      ctx.stroke()
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.textAlign = 'center'
      ctx.fillText(entity.text, tp.x, tp.y - 3)
      break
    }
  }
}

export type CadUnderlayRenderStats = {
  underlayCount: number
  drawnEntities: number
  culledEntities: number
}

/**
 * 将当前页所有可见 CAD 矢量底图以高 DPI Canvas2D 渲染到指定 <canvas>，
 * 利用四叉树空间索引做视口剔除，确保 5,000+ 实体下仍保持 60fps 流畅缩放/平移。
 */
export function renderCadUnderlaysToCanvas(
  canvas: HTMLCanvasElement,
  underlays: ReadonlyArray<DesignCadUnderlay>,
  pageWidth: number,
  pageHeight: number,
  options?: {
    canvasScale?: number
    devicePixelRatio?: number
    visiblePageRect?: SpatialRect
  }
): CadUnderlayRenderStats {
  const ctx = canvas.getContext('2d')
  if (!ctx) return { underlayCount: 0, drawnEntities: 0, culledEntities: 0 }

  const dpr = Math.min(3, Math.max(1, options?.devicePixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)))
  const displayScale = Math.max(0.1, options?.canvasScale ?? 1)
  const targetPixelW = Math.max(1, Math.min(8192, Math.round(pageWidth * displayScale * dpr)))
  const targetPixelH = Math.max(1, Math.min(8192, Math.round(pageHeight * displayScale * dpr)))
  if (canvas.width !== targetPixelW) canvas.width = targetPixelW
  if (canvas.height !== targetPixelH) canvas.height = targetPixelH

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, targetPixelW, targetPixelH)

  const scaleX = targetPixelW / Math.max(1, pageWidth)
  const scaleY = targetPixelH / Math.max(1, pageHeight)
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0)

  const pageRect: SpatialRect = options?.visiblePageRect ?? {
    minX: -20,
    minY: -20,
    maxX: pageWidth + 20,
    maxY: pageHeight + 20
  }

  let underlayCount = 0
  let drawnEntities = 0
  let culledEntities = 0
  const invStrokeScale = 1 / Math.max(0.5, displayScale)

  for (const underlay of underlays) {
    if (!underlay.visible || underlay.opacity <= 0) continue
    const runtime = getCadUnderlayRuntime(underlay)
    if (!runtime) continue
    underlayCount += 1

    const transform = createCadUnderlayTransform(runtime.scene, underlay, pageWidth, pageHeight)
    const c1 = transform.pageToWorld(pageRect.minX, pageRect.minY)
    const c2 = transform.pageToWorld(pageRect.maxX, pageRect.maxY)
    const worldRange: SpatialRect = {
      minX: Math.min(c1.x, c2.x),
      minY: Math.min(c1.y, c2.y),
      maxX: Math.max(c1.x, c2.x),
      maxY: Math.max(c1.y, c2.y)
    }

    const visibleEntities = runtime.spatialIndex.queryVisibleEntities(worldRange)
    culledEntities += Math.max(0, runtime.scene.entities.length - visibleEntities.length)

    const hiddenSet = new Set(underlay.hiddenLayers ?? [])
    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, underlay.opacity))
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    for (const entity of visibleEntities) {
      if (hiddenSet.has(entity.layer)) continue
      drawDxfEntityOnContext2D(ctx, entity, transform, runtime.scene, invStrokeScale)
      drawnEntities += 1
    }
    ctx.restore()
  }

  return { underlayCount, drawnEntities, culledEntities }
}
