import { describe, expect, it } from 'vitest'
import type { DxfEntity } from '@shared/dxf-parser'
import {
  buildSpatialIndexFromDxfEntities,
  DesignCadSpatialIndex,
  perpendicularFootOnSegment,
  segmentIntersection
} from './design-spatial-index'

describe('design-spatial-index: Quadtree 视口剔除与 O(log N) OSNAP 捕捉', () => {
  it('对 5,500+ CAD 实体构建四叉树索引并实现高精度视口剔除', () => {
    const entities: DxfEntity[] = []
    for (let i = 0; i < 5_500; i += 1) {
      const gx = (i % 100) * 10
      const gy = Math.floor(i / 100) * 10
      entities.push({
        kind: 'line',
        layer: 'GRID',
        color: 7,
        x1: gx,
        y1: gy,
        x2: gx + 8,
        y2: gy + 8
      })
    }

    const index = buildSpatialIndexFromDxfEntities(entities, {
      minX: 0,
      minY: 0,
      maxX: 1000,
      maxY: 600
    })
    expect(index.entityTree.size).toBe(5_500)

    const viewportEntities = index.queryVisibleEntities({
      minX: 100,
      minY: 100,
      maxX: 140,
      maxY: 140
    })
    // Viewport covers roughly 5x5 grid cells out of 5,500 entities
    expect(viewportEntities.length).toBeGreaterThan(10)
    expect(viewportEntities.length).toBeLessThan(80)
  })

  it('精准捕捉端点、中点、圆心、交点与垂足五种工程 OSNAP 模式', () => {
    const index = new DesignCadSpatialIndex({ minX: 0, minY: 0, maxX: 500, maxY: 500 })
    // Crossing lines: (0,0)-(100,100) and (0,100)-(100,0) intersect at (50,50)
    index.insertDxfEntity({ kind: 'line', layer: 'L1', color: 1, x1: 0, y1: 0, x2: 100, y2: 100 })
    index.insertDxfEntity({ kind: 'line', layer: 'L1', color: 1, x1: 0, y1: 100, x2: 100, y2: 0 })
    // Horizontal line for midpoint & perpendicular testing: (200, 100)-(300, 100)
    index.insertDxfEntity({ kind: 'line', layer: 'L2', color: 2, x1: 200, y1: 100, x2: 300, y2: 100 })
    // Circle centered at (400, 300)
    index.insertDxfEntity({ kind: 'circle', layer: 'TUNNEL', color: 5, cx: 400, cy: 300, r: 40 })

    // 1. Endpoint snap
    const ep = index.queryNearestSnap(2, 1, 10)
    expect(ep).toMatchObject({ mode: 'endpoint', x: 0, y: 0 })

    // 2. Intersection snap (disable midpoint so intersection takes priority cleanly)
    const inter = index.queryNearestSnap(51, 49, 10, {
      enabledModes: new Set(['intersection'])
    })
    expect(inter).not.toBeNull()
    expect(inter!.mode).toBe('intersection')
    expect(inter!.x).toBeCloseTo(50, 4)
    expect(inter!.y).toBeCloseTo(50, 4)

    // 3. Midpoint snap on (200,100)-(300,100)
    const mid = index.queryNearestSnap(251, 102, 10, {
      enabledModes: new Set(['midpoint'])
    })
    expect(mid).toMatchObject({ mode: 'midpoint', x: 250, y: 100 })

    // 4. Center snap on circle
    const center = index.queryNearestSnap(402, 298, 12, {
      enabledModes: new Set(['center'])
    })
    expect(center).toMatchObject({ mode: 'center', x: 400, y: 300 })

    // 5. Perpendicular foot from (230, 180) onto horizontal segment (200,100)-(300,100)
    const perp = index.queryNearestSnap(231, 102, 12, {
      enabledModes: new Set(['perpendicular']),
      fromPoint: { x: 230, y: 180 }
    })
    expect(perp).not.toBeNull()
    expect(perp!.mode).toBe('perpendicular')
    expect(perp!.x).toBeCloseTo(230, 4)
    expect(perp!.y).toBeCloseTo(100, 4)

    // Hidden layer filtering ignores TUNNEL circle
    const hiddenCenter = index.queryNearestSnap(400, 300, 12, {
      hiddenLayers: new Set(['TUNNEL'])
    })
    expect(hiddenCenter).toBeNull()
  })

  it('几何辅助函数 segmentIntersection 与 perpendicularFootOnSegment 边界正确', () => {
    expect(
      segmentIntersection(
        { x1: 0, y1: 0, x2: 10, y2: 0 },
        { x1: 0, y1: 5, x2: 10, y2: 5 }
      )
    ).toBeNull() // parallel
    expect(
      perpendicularFootOnSegment({ x: 50, y: 10 }, { x1: 0, y1: 0, x2: 10, y2: 0 })
    ).toBeNull() // outside segment
  })
})
