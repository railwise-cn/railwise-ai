import type { DesignElement } from '@shared/design-document'
import type { DxfEntity, DxfPoint2D } from '@shared/dxf-parser'

// ---------------------------------------------------------------------------
// 通用 2D 四叉树空间索引（Quadtree）：用于 5,000+ CAD 图元的视口剔除与 O(log N) OSNAP
// ---------------------------------------------------------------------------

export type SpatialRect = {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function rectsIntersect(a: SpatialRect, b: SpatialRect): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

type QuadItem<T> = {
  value: T
  bounds: SpatialRect
}

class QuadNode<T> {
  readonly bounds: SpatialRect
  readonly depth: number
  items: QuadItem<T>[] = []
  children: [QuadNode<T>, QuadNode<T>, QuadNode<T>, QuadNode<T>] | null = null

  constructor(bounds: SpatialRect, depth: number) {
    this.bounds = bounds
    this.depth = depth
  }

  private subdivide(): void {
    const midX = (this.bounds.minX + this.bounds.maxX) / 2
    const midY = (this.bounds.minY + this.bounds.maxY) / 2
    const d = this.depth + 1
    this.children = [
      new QuadNode({ minX: this.bounds.minX, minY: this.bounds.minY, maxX: midX, maxY: midY }, d),
      new QuadNode({ minX: midX, minY: this.bounds.minY, maxX: this.bounds.maxX, maxY: midY }, d),
      new QuadNode({ minX: this.bounds.minX, minY: midY, maxX: midX, maxY: this.bounds.maxY }, d),
      new QuadNode({ minX: midX, minY: midY, maxX: this.bounds.maxX, maxY: this.bounds.maxY }, d)
    ]
  }

  private fitChildIndex(rect: SpatialRect): number {
    if (!this.children) return -1
    const midX = (this.bounds.minX + this.bounds.maxX) / 2
    const midY = (this.bounds.minY + this.bounds.maxY) / 2
    const left = rect.maxX <= midX
    const right = rect.minX >= midX
    const top = rect.maxY <= midY
    const bottom = rect.minY >= midY
    if (left && top) return 0
    if (right && top) return 1
    if (left && bottom) return 2
    if (right && bottom) return 3
    return -1
  }

  insert(item: QuadItem<T>, maxItems: number, maxDepth: number): void {
    if (this.children) {
      const idx = this.fitChildIndex(item.bounds)
      if (idx >= 0) {
        this.children[idx]!.insert(item, maxItems, maxDepth)
        return
      }
    }
    this.items.push(item)
    if (!this.children && this.items.length > maxItems && this.depth < maxDepth) {
      this.subdivide()
      const kept: QuadItem<T>[] = []
      for (const existing of this.items) {
        const idx = this.fitChildIndex(existing.bounds)
        if (idx >= 0) this.children![idx]!.insert(existing, maxItems, maxDepth)
        else kept.push(existing)
      }
      this.items = kept
    }
  }

  query(range: SpatialRect, out: T[]): void {
    if (!rectsIntersect(this.bounds, range)) return
    for (const item of this.items) {
      if (rectsIntersect(item.bounds, range)) {
        out.push(item.value)
      }
    }
    if (this.children) {
      for (const child of this.children) {
        child.query(range, out)
      }
    }
  }
}

export class SpatialQuadtree<T> {
  private readonly root: QuadNode<T>
  private readonly maxItemsPerNode: number
  private readonly maxDepth: number
  private count = 0

  constructor(bounds: SpatialRect, options?: { maxItemsPerNode?: number; maxDepth?: number }) {
    const safeMinX = Number.isFinite(bounds.minX) ? bounds.minX : 0
    const safeMinY = Number.isFinite(bounds.minY) ? bounds.minY : 0
    const safeMaxX = Number.isFinite(bounds.maxX) && bounds.maxX > safeMinX ? bounds.maxX : safeMinX + 1000
    const safeMaxY = Number.isFinite(bounds.maxY) && bounds.maxY > safeMinY ? bounds.maxY : safeMinY + 1000
    this.root = new QuadNode<T>(
      { minX: safeMinX, minY: safeMinY, maxX: safeMaxX, maxY: safeMaxY },
      0
    )
    this.maxItemsPerNode = options?.maxItemsPerNode ?? 16
    this.maxDepth = options?.maxDepth ?? 10
  }

  get size(): number {
    return this.count
  }

  insert(value: T, bounds: SpatialRect): void {
    this.root.insert({ value, bounds }, this.maxItemsPerNode, this.maxDepth)
    this.count += 1
  }

  queryViewport(range: SpatialRect): T[] {
    const out: T[] = []
    this.root.query(range, out)
    return out
  }
}

// ---------------------------------------------------------------------------
// OSNAP（对象捕捉：端点 / 中点 / 圆心 / 交点 / 垂足）与 CAD 图元索引
// ---------------------------------------------------------------------------

export const OSNAP_MODES = [
  'endpoint',
  'midpoint',
  'center',
  'intersection',
  'perpendicular'
] as const

export type OsnapMode = (typeof OSNAP_MODES)[number]

export type OsnapPoint = {
  x: number
  y: number
  mode: OsnapMode
  distance: number
  sourceLayer?: string
}

export type IndexedSegment = {
  x1: number
  y1: number
  x2: number
  y2: number
  layer?: string
}

export type IndexedSnapPrimitive =
  | { kind: 'point'; mode: 'endpoint' | 'midpoint' | 'center'; x: number; y: number; layer?: string }
  | { kind: 'segment'; x1: number; y1: number; x2: number; y2: number; layer?: string }

const OSNAP_PRIORITY: Record<OsnapMode, number> = {
  endpoint: 0,
  intersection: 1,
  center: 2,
  midpoint: 3,
  perpendicular: 4
}

export function computeDxfEntityBounds(entity: DxfEntity): SpatialRect {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  const inc = (x: number, y: number): void => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  switch (entity.kind) {
    case 'line':
      inc(entity.x1, entity.y1)
      inc(entity.x2, entity.y2)
      break
    case 'circle':
    case 'arc':
      inc(entity.cx - entity.r, entity.cy - entity.r)
      inc(entity.cx + entity.r, entity.cy + entity.r)
      break
    case 'point':
    case 'text':
      inc(entity.x, entity.y)
      break
    case 'polyline':
    case 'spline':
    case 'ellipse':
    case 'solid':
      for (const p of entity.points) inc(p.x, p.y)
      break
    case 'hatch':
      for (const loop of entity.loops) {
        for (const p of loop) inc(p.x, p.y)
      }
      break
    case 'dimension':
      inc(entity.p1.x, entity.p1.y)
      inc(entity.p2.x, entity.p2.y)
      inc(entity.dimLinePt.x, entity.dimLinePt.y)
      inc(entity.textPos.x, entity.textPos.y)
      break
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX, minY, maxX, maxY }
}

/** 精确求两条 2D 线段的交点（共线或延长线相交返回 null） */
export function segmentIntersection(a: IndexedSegment, b: IndexedSegment): DxfPoint2D | null {
  const dx1 = a.x2 - a.x1
  const dy1 = a.y2 - a.y1
  const dx2 = b.x2 - b.x1
  const dy2 = b.y2 - b.y1
  const denom = dx1 * dy2 - dy1 * dx2
  if (Math.abs(denom) < 1e-9) return null
  const rx = b.x1 - a.x1
  const ry = b.y1 - a.y1
  const t = (rx * dy2 - ry * dx2) / denom
  const u = (rx * dy1 - ry * dx1) / denom
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null
  return {
    x: a.x1 + t * dx1,
    y: a.y1 + t * dy1
  }
}

/** 求参考点 fromPoint 到线段 seg 的垂足（若垂足落在线段上） */
export function perpendicularFootOnSegment(
  fromPoint: DxfPoint2D,
  seg: IndexedSegment
): DxfPoint2D | null {
  const dx = seg.x2 - seg.x1
  const dy = seg.y2 - seg.y1
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return null
  const t = ((fromPoint.x - seg.x1) * dx + (fromPoint.y - seg.y1) * dy) / lenSq
  if (t < 0 || t > 1) return null
  return {
    x: seg.x1 + t * dx,
    y: seg.y1 + t * dy
  }
}

export class DesignCadSpatialIndex {
  readonly entityTree: SpatialQuadtree<DxfEntity>
  readonly snapTree: SpatialQuadtree<IndexedSnapPrimitive>
  readonly bounds: SpatialRect

  constructor(bounds: SpatialRect) {
    this.bounds = bounds
    this.entityTree = new SpatialQuadtree<DxfEntity>(bounds, { maxItemsPerNode: 24, maxDepth: 10 })
    this.snapTree = new SpatialQuadtree<IndexedSnapPrimitive>(bounds, { maxItemsPerNode: 24, maxDepth: 10 })
  }

  private addPoint(mode: 'endpoint' | 'midpoint' | 'center', x: number, y: number, layer?: string): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.snapTree.insert({ kind: 'point', mode, x, y, layer }, { minX: x, minY: y, maxX: x, maxY: y })
  }

  private addSegment(x1: number, y1: number, x2: number, y2: number, layer?: string): void {
    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) return
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) return
    this.snapTree.insert(
      { kind: 'segment', x1, y1, x2, y2, layer },
      {
        minX: Math.min(x1, x2),
        minY: Math.min(y1, y2),
        maxX: Math.max(x1, x2),
        maxY: Math.max(y1, y2)
      }
    )
    this.addPoint('endpoint', x1, y1, layer)
    this.addPoint('endpoint', x2, y2, layer)
    this.addPoint('midpoint', (x1 + x2) / 2, (y1 + y2) / 2, layer)
  }

  insertDxfEntity(entity: DxfEntity): void {
    const b = computeDxfEntityBounds(entity)
    this.entityTree.insert(entity, b)
    const layer = entity.layer

    switch (entity.kind) {
      case 'line':
        this.addSegment(entity.x1, entity.y1, entity.x2, entity.y2, layer)
        break
      case 'circle':
        this.addPoint('center', entity.cx, entity.cy, layer)
        // Cardinal quadrant endpoints for convenient snapping
        this.addPoint('endpoint', entity.cx + entity.r, entity.cy, layer)
        this.addPoint('endpoint', entity.cx - entity.r, entity.cy, layer)
        this.addPoint('endpoint', entity.cx, entity.cy + entity.r, layer)
        this.addPoint('endpoint', entity.cx, entity.cy - entity.r, layer)
        break
      case 'arc': {
        this.addPoint('center', entity.cx, entity.cy, layer)
        const sRad = (entity.startAngle * Math.PI) / 180
        const eRad = (entity.endAngle * Math.PI) / 180
        this.addPoint('endpoint', entity.cx + entity.r * Math.cos(sRad), entity.cy + entity.r * Math.sin(sRad), layer)
        this.addPoint('endpoint', entity.cx + entity.r * Math.cos(eRad), entity.cy + entity.r * Math.sin(eRad), layer)
        let delta = (((entity.endAngle - entity.startAngle) % 360) + 360) % 360
        const midRad = ((entity.startAngle + delta / 2) * Math.PI) / 180
        this.addPoint('midpoint', entity.cx + entity.r * Math.cos(midRad), entity.cy + entity.r * Math.sin(midRad), layer)
        break
      }
      case 'ellipse':
        this.addPoint('center', entity.cx, entity.cy, layer)
        if (entity.points.length >= 2) {
          this.addPoint('endpoint', entity.points[0]!.x, entity.points[0]!.y, layer)
          this.addPoint('endpoint', entity.points[entity.points.length - 1]!.x, entity.points[entity.points.length - 1]!.y, layer)
        }
        break
      case 'polyline': {
        const pts = entity.points
        for (let i = 0; i + 1 < pts.length; i += 1) {
          this.addSegment(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y, layer)
        }
        if (entity.closed && pts.length >= 3) {
          this.addSegment(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y, pts[0]!.x, pts[0]!.y, layer)
        }
        if (entity.bulgeArcs) {
          for (const arc of entity.bulgeArcs) {
            this.addPoint('center', arc.cx, arc.cy, layer)
          }
        }
        break
      }
      case 'spline': {
        const pts = entity.points
        if (pts.length >= 2) {
          this.addPoint('endpoint', pts[0]!.x, pts[0]!.y, layer)
          this.addPoint('endpoint', pts[pts.length - 1]!.x, pts[pts.length - 1]!.y, layer)
          const mid = pts[Math.floor(pts.length / 2)]!
          this.addPoint('midpoint', mid.x, mid.y, layer)
        }
        break
      }
      case 'solid': {
        const pts = entity.points
        for (let i = 0; i < pts.length; i += 1) {
          const next = pts[(i + 1) % pts.length]!
          this.addSegment(pts[i]!.x, pts[i]!.y, next.x, next.y, layer)
        }
        break
      }
      case 'point':
        this.addPoint('endpoint', entity.x, entity.y, layer)
        break
      default:
        break
    }
  }

  insertDesignElement(el: DesignElement): void {
    if (el.hidden || el.type === 'group') return
    const layer = el.surveyMeta?.layer ?? 'canvas'
    if (el.type === 'line') {
      this.addSegment(el.x, el.y, el.x + el.w, el.y + el.h, layer)
      return
    }
    if (el.type === 'ellipse') {
      this.addPoint('center', el.x + el.w / 2, el.y + el.h / 2, layer)
      this.addPoint('endpoint', el.x + el.w, el.y + el.h / 2, layer)
      this.addPoint('endpoint', el.x, el.y + el.h / 2, layer)
      this.addPoint('endpoint', el.x + el.w / 2, el.y, layer)
      this.addPoint('endpoint', el.x + el.w / 2, el.y + el.h, layer)
      return
    }
    if (el.type === 'rect' || el.type === 'text' || el.type === 'image' || el.type === 'preset') {
      const x1 = el.x
      const y1 = el.y
      const x2 = el.x + el.w
      const y2 = el.y + el.h
      this.addPoint('center', (x1 + x2) / 2, (y1 + y2) / 2, layer)
      this.addSegment(x1, y1, x2, y1, layer)
      this.addSegment(x2, y1, x2, y2, layer)
      this.addSegment(x2, y2, x1, y2, layer)
      this.addSegment(x1, y2, x1, y1, layer)
    }
  }

  queryVisibleEntities(viewport: SpatialRect): DxfEntity[] {
    return this.entityTree.queryViewport(viewport)
  }

  queryNearestSnap(
    x: number,
    y: number,
    maxRadius: number,
    options?: {
      enabledModes?: ReadonlySet<OsnapMode>
      hiddenLayers?: ReadonlySet<string>
      fromPoint?: DxfPoint2D | null
    }
  ): OsnapPoint | null {
    const enabled = options?.enabledModes ?? new Set<OsnapMode>(OSNAP_MODES)
    const hidden = options?.hiddenLayers
    const searchRange: SpatialRect = {
      minX: x - maxRadius * 1.5,
      minY: y - maxRadius * 1.5,
      maxX: x + maxRadius * 1.5,
      maxY: y + maxRadius * 1.5
    }
    const primitives = this.snapTree.queryViewport(searchRange)
    const candidates: OsnapPoint[] = []
    const nearbySegments: IndexedSegment[] = []

    for (const prim of primitives) {
      if (hidden && prim.layer && hidden.has(prim.layer)) continue
      if (prim.kind === 'point') {
        if (!enabled.has(prim.mode)) continue
        const dist = Math.hypot(prim.x - x, prim.y - y)
        if (dist <= maxRadius) {
          candidates.push({ x: prim.x, y: prim.y, mode: prim.mode, distance: dist, sourceLayer: prim.layer })
        }
      } else {
        nearbySegments.push(prim)
      }
    }

    // Intersection snap among nearby segments (capped for O(1) local work)
    if (enabled.has('intersection') && nearbySegments.length >= 2) {
      const cap = Math.min(nearbySegments.length, 48)
      for (let i = 0; i < cap; i += 1) {
        for (let j = i + 1; j < cap; j += 1) {
          const hit = segmentIntersection(nearbySegments[i]!, nearbySegments[j]!)
          if (!hit) continue
          const dist = Math.hypot(hit.x - x, hit.y - y)
          if (dist <= maxRadius) {
            candidates.push({
              x: hit.x,
              y: hit.y,
              mode: 'intersection',
              distance: dist,
              sourceLayer: nearbySegments[i]!.layer
            })
          }
        }
      }
    }

    // Perpendicular foot snap from reference point (or cursor projection onto segment)
    if (enabled.has('perpendicular') && nearbySegments.length > 0) {
      const refPt = options?.fromPoint ?? { x, y }
      const cap = Math.min(nearbySegments.length, 64)
      for (let i = 0; i < cap; i += 1) {
        const foot = perpendicularFootOnSegment(refPt, nearbySegments[i]!)
        if (!foot) continue
        const dist = Math.hypot(foot.x - x, foot.y - y)
        if (dist <= maxRadius) {
          candidates.push({
            x: foot.x,
            y: foot.y,
            mode: 'perpendicular',
            distance: dist,
            sourceLayer: nearbySegments[i]!.layer
          })
        }
      }
    }

    if (candidates.length === 0) return null
    candidates.sort((a, b) => {
      // If two snaps are within 2px of each other, prefer higher-priority CAD snap type
      if (Math.abs(a.distance - b.distance) <= 2) {
        return OSNAP_PRIORITY[a.mode] - OSNAP_PRIORITY[b.mode]
      }
      return a.distance - b.distance
    })
    return candidates[0]!
  }
}

export function buildSpatialIndexFromDxfEntities(
  entities: ReadonlyArray<DxfEntity>,
  bounds: SpatialRect
): DesignCadSpatialIndex {
  const index = new DesignCadSpatialIndex(bounds)
  for (const entity of entities) {
    index.insertDxfEntity(entity)
  }
  return index
}
