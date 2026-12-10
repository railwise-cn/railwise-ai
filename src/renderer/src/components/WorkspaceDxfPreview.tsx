import {
  createDesignDocument,
  createDesignElement,
  generateDesignElementId,
  nextZIndex,
  type DesignDocumentV1,
  type DesignElement
} from '@shared/design-document'
import type { WorkspaceFileReadResult } from '@shared/workspace-file'
import { Download, Eye, FileCode2, Palette, RotateCcw, Share2, ZoomIn, ZoomOut } from 'lucide-react'
import { useMemo, useRef, useState, type ReactElement } from 'react'
import { designExportFileStem, encodeUtf8Base64 } from '../design/design-export'
import { useDesignWorkspaceStore } from '../design/design-workspace-store'
import { insertDesignMarkdownIntoWrite } from '../design/design-write-insertion'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { WorkspaceCodePreview } from './WorkspaceCodePreview'

type WorkspaceFileReadSuccess = Extract<WorkspaceFileReadResult, { ok: true }>

export type DxfPoint2D = { x: number; y: number }

export type DxfEntity =
  | { kind: 'line'; layer: string; color: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'polyline'; layer: string; color: number; closed: boolean; points: DxfPoint2D[] }
  | { kind: 'circle'; layer: string; color: number; cx: number; cy: number; r: number }
  | { kind: 'arc'; layer: string; color: number; cx: number; cy: number; r: number; startAngle: number; endAngle: number }
  | { kind: 'spline'; layer: string; color: number; closed: boolean; degree: number; points: DxfPoint2D[] }
  | { kind: 'hatch'; layer: string; color: number; pattern: string; loops: DxfPoint2D[][] }
  | {
      kind: 'dimension'
      layer: string
      color: number
      p1: DxfPoint2D
      p2: DxfPoint2D
      dimLinePt: DxfPoint2D
      textPos: DxfPoint2D
      text: string
      measurement: number
    }
  | { kind: 'point'; layer: string; color: number; x: number; y: number }
  | { kind: 'text'; layer: string; color: number; x: number; y: number; height: number; text: string }

export interface ParsedDxfScene {
  entities: DxfEntity[]
  layers: string[]
  minX: number
  maxX: number
  minY: number
  maxY: number
}

type RawDxfItem =
  | { tag: 'entity'; entity: DxfEntity }
  | {
      tag: 'insert'
      layer: string
      color: number
      blockName: string
      x: number
      y: number
      scaleX: number
      scaleY: number
      rotationDeg: number
    }
  | {
      tag: 'dimension'
      layer: string
      color: number
      blockName?: string
      p1: DxfPoint2D
      p2: DxfPoint2D
      dimLinePt: DxfPoint2D
      textPos?: DxfPoint2D
      explicitText?: string
      measurement?: number
    }

type ParsedBlockDef = {
  name: string
  baseX: number
  baseY: number
  items: RawDxfItem[]
}

type DxfPair = { code: number; val: string }

function aciToHex(color: number, forExport = false): string {
  switch (color) {
    case 1:
      return '#dc2626'
    case 2:
      return '#d97706'
    case 3:
      return '#059669'
    case 4:
      return '#0284c7'
    case 5:
      return '#2563eb'
    case 6:
      return '#9333ea'
    case 8:
    case 9:
      return '#64748b'
    default:
      return forExport ? '#1e293b' : 'currentColor'
  }
}

function aciToDesignHex(color: number): string {
  return aciToHex(color, true).replace(/^#/, '').toUpperCase()
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function sampleArcWorldPoints(
  cx: number,
  cy: number,
  r: number,
  startAngleDeg: number,
  endAngleDeg: number,
  ccw = true,
  segments = 20
): DxfPoint2D[] {
  const startRad = (startAngleDeg * Math.PI) / 180
  let deltaDeg = ccw
    ? ((endAngleDeg - startAngleDeg) % 360 + 360) % 360
    : ((startAngleDeg - endAngleDeg) % 360 + 360) % 360
  if (deltaDeg < 1e-4 && Math.abs(endAngleDeg - startAngleDeg) >= 359.9) {
    deltaDeg = 360
  }
  const signedDeltaRad = ((ccw ? 1 : -1) * deltaDeg * Math.PI) / 180
  const steps = Math.max(4, Math.min(64, Math.ceil((deltaDeg / 360) * segments * 2)))
  const pts: DxfPoint2D[] = []
  for (let s = 0; s <= steps; s += 1) {
    const a = startRad + (signedDeltaRad * s) / steps
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
  }
  return pts
}

/**
 * Evaluates a clamped uniform B-spline curve using Cox-de Boor basis functions.
 */
function sampleBSplineCurve(
  controlPoints: readonly DxfPoint2D[],
  rawDegree: number,
  closed: boolean
): DxfPoint2D[] {
  const pts = closed && controlPoints.length >= 3
    ? [...controlPoints, controlPoints[0]!]
    : [...controlPoints]
  const n = pts.length - 1
  if (n < 1) return pts
  const p = Math.max(1, Math.min(rawDegree, n))
  if (p === 1 || n < 2) return pts

  // Clamped uniform knot vector of length n + p + 2
  const m = n + p + 1
  const knots: number[] = []
  for (let i = 0; i <= m; i += 1) {
    if (i <= p) knots.push(0)
    else if (i >= m - p) knots.push(1)
    else knots.push((i - p) / (m - 2 * p))
  }

  const evalBasis = (i: number, k: number, t: number): number => {
    if (k === 0) {
      if (t === 1) return i === n ? 1 : 0
      return knots[i]! <= t && t < knots[i + 1]! ? 1 : 0
    }
    const leftDen = knots[i + k]! - knots[i]!
    const rightDen = knots[i + k + 1]! - knots[i + 1]!
    const left = leftDen > 0 ? ((t - knots[i]!) / leftDen) * evalBasis(i, k - 1, t) : 0
    const right = rightDen > 0 ? ((knots[i + k + 1]! - t) / rightDen) * evalBasis(i + 1, k - 1, t) : 0
    return left + right
  }

  const samples = Math.min(72, Math.max(16, pts.length * 6))
  const out: DxfPoint2D[] = []
  for (let s = 0; s <= samples; s += 1) {
    const t = s / samples
    let x = 0
    let y = 0
    for (let i = 0; i <= n; i += 1) {
      const b = evalBasis(i, p, t)
      if (b !== 0) {
        x += b * pts[i]!.x
        y += b * pts[i]!.y
      }
    }
    out.push({ x, y })
  }
  return out
}

function parseDxfEntityRecord(
  entityType: string,
  pairs: readonly DxfPair[],
  startIndex: number
): { item: RawDxfItem | null; nextIndex: number } {
  let i = startIndex
  let layer = '0'
  let color = 7
  let x1 = 0
  let y1 = 0
  let x2 = 0
  let y2 = 0
  let x3 = 0
  let y3 = 0
  let x4 = 0
  let y4 = 0
  let hasTextPos = false
  let r = 0.2
  let height = 1
  let scaleX = 1
  let scaleY = 1
  let startAngle = 0
  let endAngle = 360
  let rotationDeg = 0
  let closed = false
  let degree = 3
  let blockName = ''
  let patternName = 'SOLID'
  let textParts = ''
  let explicitMeasurement: number | undefined

  const polyPts: DxfPoint2D[] = []
  const splineControlPts: DxfPoint2D[] = []
  const splineFitPts: DxfPoint2D[] = []
  let pending10: number | null = null
  let pending11: number | null = null

  // HATCH boundary parsing state
  const hatchLoops: DxfPoint2D[][] = []
  let hatchBoundaryActive = false
  let hatchExpectedLoops = 0
  let hatchCurrentLoop: DxfPoint2D[] | null = null
  let hatchLoopIsPolyline = false
  let hatchExpectedCount = 0
  let hatchCountCollected = 0
  let hatchEdgeType = 0
  let hatchEdgeX1: number | null = null
  let hatchEdgeY1: number | null = null
  let hatchEdgeX2: number | null = null
  let hatchEdgeY2: number | null = null
  let hatchArcR = 0
  let hatchArcStart = 0
  let hatchArcEnd = 360
  let hatchArcCcw = true

  const flushHatchEdge = (): void => {
    if (!hatchCurrentLoop || hatchLoopIsPolyline) return
    if (hatchEdgeType === 1 && hatchEdgeX1 !== null && hatchEdgeY1 !== null && hatchEdgeX2 !== null && hatchEdgeY2 !== null) {
      if (
        hatchCurrentLoop.length === 0 ||
        Math.hypot(
          hatchCurrentLoop[hatchCurrentLoop.length - 1]!.x - hatchEdgeX1,
          hatchCurrentLoop[hatchCurrentLoop.length - 1]!.y - hatchEdgeY1
        ) > 1e-6
      ) {
        hatchCurrentLoop.push({ x: hatchEdgeX1, y: hatchEdgeY1 })
      }
      hatchCurrentLoop.push({ x: hatchEdgeX2, y: hatchEdgeY2 })
      hatchCountCollected += 1
    } else if (hatchEdgeType === 2 && hatchEdgeX1 !== null && hatchEdgeY1 !== null && hatchArcR > 0) {
      const pts = sampleArcWorldPoints(hatchEdgeX1, hatchEdgeY1, hatchArcR, hatchArcStart, hatchArcEnd, hatchArcCcw, 16)
      hatchCurrentLoop.push(...pts)
      hatchCountCollected += 1
    }
    hatchEdgeType = 0
    hatchEdgeX1 = null
    hatchEdgeY1 = null
    hatchEdgeX2 = null
    hatchEdgeY2 = null
    hatchArcR = 0
    hatchArcStart = 0
    hatchArcEnd = 360
    hatchArcCcw = true
  }

  const flushHatchLoop = (): void => {
    flushHatchEdge()
    if (hatchCurrentLoop && hatchCurrentLoop.length >= 2) {
      hatchLoops.push(hatchCurrentLoop)
    }
    hatchCurrentLoop = null
    hatchCountCollected = 0
    hatchExpectedCount = 0
  }

  while (i < pairs.length) {
    const { code, val } = pairs[i]!
    if (code === 0) break
    i += 1

    if (entityType === 'HATCH') {
      if (code === 8) {
        layer = val || '0'
        continue
      }
      if (code === 62) {
        color = Number.parseInt(val, 10)
        if (!Number.isFinite(color)) color = 7
        continue
      }
      if (code === 2) {
        patternName = val || 'SOLID'
        continue
      }
      if (code === 91) {
        hatchExpectedLoops = Number.parseInt(val, 10) || 0
        hatchBoundaryActive = hatchExpectedLoops > 0
        continue
      }
      if (code === 75 || code === 76 || code === 98) {
        // Reached hatch style / pattern / seed section -> stop reading boundary geometry
        flushHatchLoop()
        hatchBoundaryActive = false
        continue
      }
      if (!hatchBoundaryActive) continue

      if (code === 92) {
        flushHatchLoop()
        if (hatchExpectedLoops > 0 && hatchLoops.length >= hatchExpectedLoops) {
          hatchBoundaryActive = false
          continue
        }
        const pathFlag = Number.parseInt(val, 10) || 0
        hatchLoopIsPolyline = (pathFlag & 2) !== 0
        hatchCurrentLoop = []
        hatchCountCollected = 0
        hatchExpectedCount = 0
        pending10 = null
        continue
      }
      if (!hatchCurrentLoop) continue
      if (code === 93) {
        hatchExpectedCount = Number.parseInt(val, 10) || 0
        continue
      }
      if (hatchLoopIsPolyline) {
        if (code === 10) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) pending10 = num
        } else if (code === 20) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num) && pending10 !== null) {
            if (hatchExpectedCount === 0 || hatchCountCollected < hatchExpectedCount) {
              hatchCurrentLoop.push({ x: pending10, y: num })
              hatchCountCollected += 1
            }
            pending10 = null
          }
        }
      } else {
        if (code === 72) {
          flushHatchEdge()
          hatchEdgeType = Number.parseInt(val, 10) || 0
        } else if (code === 10) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchEdgeX1 = num
        } else if (code === 20) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchEdgeY1 = num
        } else if (code === 11) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchEdgeX2 = num
        } else if (code === 21) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchEdgeY2 = num
        } else if (code === 40) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchArcR = num
        } else if (code === 50) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchArcStart = num
        } else if (code === 51) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) hatchArcEnd = num
        } else if (code === 73) {
          hatchArcCcw = Number.parseInt(val, 10) !== 0
        }
      }
      continue
    }

    if (code === 8) layer = val || '0'
    else if (code === 62) {
      const parsedColor = Number.parseInt(val, 10)
      if (Number.isFinite(parsedColor)) color = parsedColor
    } else if (code === 2) {
      blockName = val
    } else if (code === 10) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'LWPOLYLINE' || entityType === 'SPLINE') pending10 = num
        else x1 = num
      }
    } else if (code === 20) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'LWPOLYLINE' && pending10 !== null) {
          polyPts.push({ x: pending10, y: num })
          pending10 = null
        } else if (entityType === 'SPLINE' && pending10 !== null) {
          splineControlPts.push({ x: pending10, y: num })
          pending10 = null
        } else {
          y1 = num
        }
      }
    } else if (code === 11) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SPLINE') pending11 = num
        else {
          x2 = num
          hasTextPos = true
        }
      }
    } else if (code === 21) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SPLINE' && pending11 !== null) {
          splineFitPts.push({ x: pending11, y: num })
          pending11 = null
        } else {
          y2 = num
          hasTextPos = true
        }
      }
    } else if (code === 13) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) x3 = num
    } else if (code === 23) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) y3 = num
    } else if (code === 14) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) x4 = num
    } else if (code === 24) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) y4 = num
    } else if (code === 40) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num) && num > 0) {
        r = num
        height = num
      }
    } else if (code === 41) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num) && num !== 0) scaleX = num
    } else if (code === 42) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'INSERT' && num !== 0) scaleY = num
        if (entityType === 'DIMENSION') explicitMeasurement = num
      }
    } else if (code === 50) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        startAngle = num
        rotationDeg = num
      }
    } else if (code === 51) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) endAngle = num
    } else if (code === 70) {
      closed = (Number.parseInt(val, 10) & 1) === 1
    } else if (code === 71) {
      const parsedDeg = Number.parseInt(val, 10)
      if (Number.isFinite(parsedDeg) && parsedDeg >= 1) degree = parsedDeg
    } else if (code === 1 || code === 3) {
      textParts += val
    }
  }

  // Handle legacy POLYLINE ... VERTEX ... SEQEND
  if (entityType === 'POLYLINE') {
    while (i < pairs.length) {
      const cur = pairs[i]!
      if (cur.code !== 0) {
        i += 1
        continue
      }
      const subType = cur.val.toUpperCase()
      i += 1
      if (subType === 'SEQEND') {
        while (i < pairs.length && pairs[i]!.code !== 0) i += 1
        break
      }
      if (subType === 'VERTEX') {
        let vx: number | null = null
        let vy: number | null = null
        while (i < pairs.length && pairs[i]!.code !== 0) {
          const p = pairs[i]!
          i += 1
          if (p.code === 10) vx = Number.parseFloat(p.val)
          else if (p.code === 20) vy = Number.parseFloat(p.val)
        }
        if (vx !== null && vy !== null && Number.isFinite(vx) && Number.isFinite(vy)) {
          polyPts.push({ x: vx, y: vy })
        }
      } else {
        i -= 1
        break
      }
    }
    if (polyPts.length >= 2) {
      return {
        item: { tag: 'entity', entity: { kind: 'polyline', layer, color, closed, points: polyPts } },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }

  if (entityType === 'HATCH') {
    flushHatchLoop()
    if (hatchLoops.length > 0) {
      return {
        item: { tag: 'entity', entity: { kind: 'hatch', layer, color, pattern: patternName, loops: hatchLoops } },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }

  if (entityType === 'LINE') {
    return {
      item: { tag: 'entity', entity: { kind: 'line', layer, color, x1, y1, x2, y2 } },
      nextIndex: i
    }
  }
  if (entityType === 'CIRCLE') {
    return {
      item: { tag: 'entity', entity: { kind: 'circle', layer, color, cx: x1, cy: y1, r } },
      nextIndex: i
    }
  }
  if (entityType === 'ARC') {
    return {
      item: {
        tag: 'entity',
        entity: { kind: 'arc', layer, color, cx: x1, cy: y1, r, startAngle, endAngle }
      },
      nextIndex: i
    }
  }
  if (entityType === 'POINT') {
    return {
      item: { tag: 'entity', entity: { kind: 'point', layer, color, x: x1, y: y1 } },
      nextIndex: i
    }
  }
  if (entityType === 'LWPOLYLINE' && polyPts.length >= 2) {
    return {
      item: { tag: 'entity', entity: { kind: 'polyline', layer, color, closed, points: polyPts } },
      nextIndex: i
    }
  }
  if (entityType === 'SPLINE') {
    const curvePts =
      splineFitPts.length >= 2
        ? splineFitPts
        : splineControlPts.length >= 2
          ? sampleBSplineCurve(splineControlPts, degree, closed)
          : []
    if (curvePts.length >= 2) {
      return {
        item: { tag: 'entity', entity: { kind: 'spline', layer, color, closed, degree, points: curvePts } },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }
  if ((entityType === 'TEXT' || entityType === 'MTEXT') && textParts) {
    const cleaned = textParts.replace(/\\P/g, ' ').replace(/\{|\}/g, '')
    return {
      item: { tag: 'entity', entity: { kind: 'text', layer, color, x: x1, y: y1, height, text: cleaned } },
      nextIndex: i
    }
  }
  if (entityType === 'INSERT' && blockName) {
    return {
      item: {
        tag: 'insert',
        layer,
        color,
        blockName,
        x: x1,
        y: y1,
        scaleX,
        scaleY,
        rotationDeg
      },
      nextIndex: i
    }
  }
  if (entityType === 'DIMENSION') {
    return {
      item: {
        tag: 'dimension',
        layer,
        color,
        ...(blockName ? { blockName } : {}),
        p1: { x: x3, y: y3 },
        p2: { x: x4, y: y4 },
        dimLinePt: { x: x1, y: y1 },
        ...(hasTextPos ? { textPos: { x: x2, y: y2 } } : {}),
        ...(textParts ? { explicitText: textParts.replace(/\\P/g, ' ').replace(/\{|\}/g, '') } : {}),
        ...(explicitMeasurement !== undefined ? { measurement: explicitMeasurement } : {})
      },
      nextIndex: i
    }
  }

  return { item: null, nextIndex: i }
}

type AffineTransform2D = {
  baseX: number
  baseY: number
  insX: number
  insY: number
  scaleX: number
  scaleY: number
  rotationDeg: number
  parentLayer: string
  parentColor: number
}

function applyAffine(pt: DxfPoint2D, t: AffineTransform2D): DxfPoint2D {
  const lx = (pt.x - t.baseX) * t.scaleX
  const ly = (pt.y - t.baseY) * t.scaleY
  const rad = (t.rotationDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return {
    x: t.insX + lx * cos - ly * sin,
    y: t.insY + lx * sin + ly * cos
  }
}

function transformEntity(entity: DxfEntity, t: AffineTransform2D): DxfEntity {
  const layer = entity.layer === '0' ? t.parentLayer : entity.layer
  const color = entity.color === 0 ? t.parentColor : entity.color
  const uniformScale = (Math.abs(t.scaleX) + Math.abs(t.scaleY)) / 2
  const nonUniform = Math.abs(Math.abs(t.scaleX) - Math.abs(t.scaleY)) > 1e-4

  switch (entity.kind) {
    case 'line': {
      const a = applyAffine({ x: entity.x1, y: entity.y1 }, t)
      const b = applyAffine({ x: entity.x2, y: entity.y2 }, t)
      return { kind: 'line', layer, color, x1: a.x, y1: a.y, x2: b.x, y2: b.y }
    }
    case 'polyline':
      return {
        kind: 'polyline',
        layer,
        color,
        closed: entity.closed,
        points: entity.points.map((p) => applyAffine(p, t))
      }
    case 'spline':
      return {
        kind: 'spline',
        layer,
        color,
        closed: entity.closed,
        degree: entity.degree,
        points: entity.points.map((p) => applyAffine(p, t))
      }
    case 'hatch':
      return {
        kind: 'hatch',
        layer,
        color,
        pattern: entity.pattern,
        loops: entity.loops.map((loop) => loop.map((p) => applyAffine(p, t)))
      }
    case 'circle': {
      if (nonUniform) {
        const pts = sampleArcWorldPoints(entity.cx, entity.cy, entity.r, 0, 360, true, 24).map((p) =>
          applyAffine(p, t)
        )
        return { kind: 'polyline', layer, color, closed: true, points: pts }
      }
      const c = applyAffine({ x: entity.cx, y: entity.cy }, t)
      return { kind: 'circle', layer, color, cx: c.x, cy: c.y, r: Math.max(1e-4, entity.r * uniformScale) }
    }
    case 'arc': {
      if (nonUniform || t.scaleX * t.scaleY < 0) {
        const pts = sampleArcWorldPoints(
          entity.cx,
          entity.cy,
          entity.r,
          entity.startAngle,
          entity.endAngle,
          true,
          20
        ).map((p) => applyAffine(p, t))
        return { kind: 'polyline', layer, color, closed: false, points: pts }
      }
      const c = applyAffine({ x: entity.cx, y: entity.cy }, t)
      return {
        kind: 'arc',
        layer,
        color,
        cx: c.x,
        cy: c.y,
        r: Math.max(1e-4, entity.r * uniformScale),
        startAngle: entity.startAngle + t.rotationDeg,
        endAngle: entity.endAngle + t.rotationDeg
      }
    }
    case 'point': {
      const p = applyAffine({ x: entity.x, y: entity.y }, t)
      return { kind: 'point', layer, color, x: p.x, y: p.y }
    }
    case 'text': {
      const p = applyAffine({ x: entity.x, y: entity.y }, t)
      return {
        kind: 'text',
        layer,
        color,
        x: p.x,
        y: p.y,
        height: Math.max(0.1, entity.height * uniformScale),
        text: entity.text
      }
    }
    case 'dimension':
      return {
        kind: 'dimension',
        layer,
        color,
        p1: applyAffine(entity.p1, t),
        p2: applyAffine(entity.p2, t),
        dimLinePt: applyAffine(entity.dimLinePt, t),
        textPos: applyAffine(entity.textPos, t),
        text: entity.text,
        measurement: entity.measurement
      }
  }
}

function buildDimensionEntity(raw: Extract<RawDxfItem, { tag: 'dimension' }>): DxfEntity {
  const dist =
    raw.measurement !== undefined && Number.isFinite(raw.measurement)
      ? raw.measurement
      : Math.hypot(raw.p2.x - raw.p1.x, raw.p2.y - raw.p1.y)
  const formattedVal = dist.toFixed(2)
  const text = raw.explicitText
    ? raw.explicitText.includes('<>')
      ? raw.explicitText.replace(/<>/g, formattedVal)
      : raw.explicitText
    : formattedVal
  const textPos = raw.textPos ?? {
    x: (raw.p1.x + raw.p2.x) / 2,
    y: raw.dimLinePt.y
  }
  return {
    kind: 'dimension',
    layer: raw.layer,
    color: raw.color,
    p1: raw.p1,
    p2: raw.p2,
    dimLinePt: raw.dimLinePt,
    textPos,
    text,
    measurement: dist
  }
}

function expandRawItems(
  items: readonly RawDxfItem[],
  blocks: ReadonlyMap<string, ParsedBlockDef>,
  out: DxfEntity[],
  transform: AffineTransform2D | null,
  depth = 0
): void {
  if (depth > 8) return
  for (const item of items) {
    if (item.tag === 'entity') {
      out.push(transform ? transformEntity(item.entity, transform) : item.entity)
      continue
    }
    if (item.tag === 'dimension') {
      const block = item.blockName ? blocks.get(item.blockName) : undefined
      if (block && block.items.length > 0) {
        const subTransform: AffineTransform2D = {
          baseX: block.baseX,
          baseY: block.baseY,
          insX: 0,
          insY: 0,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          parentLayer: item.layer,
          parentColor: item.color
        }
        const expanded: DxfEntity[] = []
        expandRawItems(block.items, blocks, expanded, subTransform, depth + 1)
        for (const ent of expanded) {
          out.push(transform ? transformEntity(ent, transform) : ent)
        }
      } else {
        const dimEntity = buildDimensionEntity(item)
        out.push(transform ? transformEntity(dimEntity, transform) : dimEntity)
      }
      continue
    }
    if (item.tag === 'insert') {
      const block = blocks.get(item.blockName)
      if (!block || block.items.length === 0) continue
      const insertTransform: AffineTransform2D = {
        baseX: block.baseX,
        baseY: block.baseY,
        insX: item.x,
        insY: item.y,
        scaleX: item.scaleX,
        scaleY: item.scaleY,
        rotationDeg: item.rotationDeg,
        parentLayer: item.layer,
        parentColor: item.color
      }
      const childOut: DxfEntity[] = []
      expandRawItems(block.items, blocks, childOut, insertTransform, depth + 1)
      for (const ent of childOut) {
        out.push(transform ? transformEntity(ent, transform) : ent)
      }
    }
  }
}

const SUPPORTED_ENTITY_TYPES = new Set([
  'LINE',
  'CIRCLE',
  'ARC',
  'TEXT',
  'MTEXT',
  'POINT',
  'LWPOLYLINE',
  'POLYLINE',
  'SPLINE',
  'HATCH',
  'INSERT',
  'DIMENSION'
])

export function parseAsciiDxfScene(source: string): ParsedDxfScene {
  const rawLines = source.split(/\r?\n/)
  const pairs: DxfPair[] = []
  for (let idx = 0; idx + 1 < rawLines.length; idx += 2) {
    const code = Number.parseInt(rawLines[idx]!.trim(), 10)
    if (!Number.isFinite(code)) continue
    pairs.push({ code, val: rawLines[idx + 1]?.trim() ?? '' })
  }

  const blocks = new Map<string, ParsedBlockDef>()
  const entityItems: RawDxfItem[] = []

  let section: 'NONE' | 'BLOCKS' | 'ENTITIES' = 'NONE'
  let activeBlock: ParsedBlockDef | null = null
  let i = 0

  while (i < pairs.length) {
    const { code, val } = pairs[i]!
    i += 1

    if (code === 0 && val.toUpperCase() === 'SECTION') {
      if (i < pairs.length && pairs[i]!.code === 2) {
        const secName = pairs[i]!.val.toUpperCase()
        section = secName === 'BLOCKS' ? 'BLOCKS' : secName === 'ENTITIES' ? 'ENTITIES' : 'NONE'
        i += 1
      }
      continue
    }
    if (code === 0 && val.toUpperCase() === 'ENDSEC') {
      activeBlock = null
      section = 'NONE'
      continue
    }
    if (code !== 0) continue

    const type = val.toUpperCase()

    if (section === 'BLOCKS') {
      if (type === 'BLOCK') {
        let name = ''
        let baseX = 0
        let baseY = 0
        while (i < pairs.length && pairs[i]!.code !== 0) {
          const p = pairs[i]!
          i += 1
          if (p.code === 2) name = p.val
          else if (p.code === 10) {
            const num = Number.parseFloat(p.val)
            if (Number.isFinite(num)) baseX = num
          } else if (p.code === 20) {
            const num = Number.parseFloat(p.val)
            if (Number.isFinite(num)) baseY = num
          }
        }
        activeBlock = { name, baseX, baseY, items: [] }
        continue
      }
      if (type === 'ENDBLK') {
        while (i < pairs.length && pairs[i]!.code !== 0) i += 1
        if (activeBlock && activeBlock.name) {
          blocks.set(activeBlock.name, activeBlock)
        }
        activeBlock = null
        continue
      }
      if (activeBlock && SUPPORTED_ENTITY_TYPES.has(type)) {
        const { item, nextIndex } = parseDxfEntityRecord(type, pairs, i)
        i = nextIndex
        if (item) activeBlock.items.push(item)
      }
      continue
    }

    if (section === 'ENTITIES' && SUPPORTED_ENTITY_TYPES.has(type)) {
      const { item, nextIndex } = parseDxfEntityRecord(type, pairs, i)
      i = nextIndex
      if (item) entityItems.push(item)
    }
  }

  const entities: DxfEntity[] = []
  expandRawItems(entityItems, blocks, entities, null, 0)

  const layerSet = new Set<string>()
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  const includePt = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  for (const ent of entities) {
    layerSet.add(ent.layer)
    if (ent.kind === 'line') {
      includePt(ent.x1, ent.y1)
      includePt(ent.x2, ent.y2)
    } else if (ent.kind === 'circle') {
      includePt(ent.cx - ent.r, ent.cy - ent.r)
      includePt(ent.cx + ent.r, ent.cy + ent.r)
    } else if (ent.kind === 'arc') {
      const pts = sampleArcWorldPoints(ent.cx, ent.cy, ent.r, ent.startAngle, ent.endAngle, true, 16)
      for (const p of pts) includePt(p.x, p.y)
    } else if (ent.kind === 'point' || ent.kind === 'text') {
      includePt(ent.x, ent.y)
    } else if (ent.kind === 'polyline' || ent.kind === 'spline') {
      for (const p of ent.points) includePt(p.x, p.y)
    } else if (ent.kind === 'hatch') {
      for (const loop of ent.loops) {
        for (const p of loop) includePt(p.x, p.y)
      }
    } else if (ent.kind === 'dimension') {
      includePt(ent.p1.x, ent.p1.y)
      includePt(ent.p2.x, ent.p2.y)
      includePt(ent.dimLinePt.x, ent.dimLinePt.y)
      includePt(ent.textPos.x, ent.textPos.y)
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0
    maxX = 100
    minY = 0
    maxY = 100
  }

  return {
    entities,
    layers: [...layerSet],
    minX,
    maxX,
    minY,
    maxY
  }
}

// ---------------------------------------------------------------------------
// 投影与矢量序列化（供实时预览、导出高清 SVG、插入写作方案与发送到设计画布共享）
// ---------------------------------------------------------------------------

export type DxfViewportTransformOptions = {
  width?: number
  height?: number
  pad?: number
  zoom?: number
  pan?: { x: number; y: number }
  hiddenLayers?: ReadonlySet<string>
  autoRotateTall?: boolean
  title?: string
}

type DxfProjection = {
  width: number
  height: number
  scale: number
  isRotated: boolean
  sx: (x: number, y: number) => number
  sy: (x: number, y: number) => number
}

function createDxfProjection(
  scene: ParsedDxfScene,
  options: DxfViewportTransformOptions = {}
): DxfProjection {
  const width = options.width ?? 820
  const height = options.height ?? 560
  const pad = options.pad ?? 42
  const zoom = options.zoom ?? 1
  const panX = options.pan?.x ?? 0
  const panY = options.pan?.y ?? 0
  const autoRotateTall = options.autoRotateTall ?? true

  const rawSpanX = Math.max(scene.maxX - scene.minX, 1e-3)
  const rawSpanY = Math.max(scene.maxY - scene.minY, 1e-3)
  const isRotated = autoRotateTall && rawSpanY > rawSpanX * 1.8
  const spanX = isRotated ? rawSpanY : rawSpanX
  const spanY = isRotated ? rawSpanX : rawSpanY
  const baseScale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY)
  const scale = baseScale * zoom
  const cx = (scene.minX + scene.maxX) / 2
  const cy = (scene.minY + scene.maxY) / 2

  return {
    width,
    height,
    scale,
    isRotated,
    sx: (x: number, y: number) =>
      (isRotated ? width / 2 + (y - cy) * scale : width / 2 + (x - cx) * scale) + panX,
    sy: (x: number, y: number) =>
      (isRotated ? height / 2 - (x - cx) * scale : height / 2 - (y - cy) * scale) + panY
  }
}

export function buildDxfArcSvgPath(
  ent: Extract<DxfEntity, { kind: 'arc' }>,
  proj: DxfProjection
): string {
  const startRad = (ent.startAngle * Math.PI) / 180
  const endRad = (ent.endAngle * Math.PI) / 180
  const sr = Math.max(0.5, ent.r * proj.scale)
  let delta = ((ent.endAngle - ent.startAngle) % 360 + 360) % 360
  const sweep = proj.isRotated ? 1 : 0

  if (delta < 1e-4 && Math.abs(ent.endAngle - ent.startAngle) >= 359.9) {
    const pStart = { x: ent.cx + ent.r * Math.cos(startRad), y: ent.cy + ent.r * Math.sin(startRad) }
    const pMid = { x: ent.cx - ent.r * Math.cos(startRad), y: ent.cy - ent.r * Math.sin(startRad) }
    const sx1 = proj.sx(pStart.x, pStart.y)
    const sy1 = proj.sy(pStart.x, pStart.y)
    const sxm = proj.sx(pMid.x, pMid.y)
    const sym = proj.sy(pMid.x, pMid.y)
    return `M ${sx1.toFixed(2)} ${sy1.toFixed(2)} A ${sr.toFixed(2)} ${sr.toFixed(2)} 0 1 ${sweep} ${sxm.toFixed(2)} ${sym.toFixed(2)} A ${sr.toFixed(2)} ${sr.toFixed(2)} 0 1 ${sweep} ${sx1.toFixed(2)} ${sy1.toFixed(2)}`
  }

  const largeArc = delta > 180 ? 1 : 0
  const sx1 = proj.sx(ent.cx + ent.r * Math.cos(startRad), ent.cy + ent.r * Math.sin(startRad))
  const sy1 = proj.sy(ent.cx + ent.r * Math.cos(startRad), ent.cy + ent.r * Math.sin(startRad))
  const sx2 = proj.sx(ent.cx + ent.r * Math.cos(endRad), ent.cy + ent.r * Math.sin(endRad))
  const sy2 = proj.sy(ent.cx + ent.r * Math.cos(endRad), ent.cy + ent.r * Math.sin(endRad))
  return `M ${sx1.toFixed(2)} ${sy1.toFixed(2)} A ${sr.toFixed(2)} ${sr.toFixed(2)} 0 ${largeArc} ${sweep} ${sx2.toFixed(2)} ${sy2.toFixed(2)}`
}

function buildPolylinePath(points: readonly DxfPoint2D[], closed: boolean, proj: DxfProjection): string {
  if (points.length === 0) return ''
  const parts = points.map((p, idx) =>
    `${idx === 0 ? 'M' : 'L'} ${proj.sx(p.x, p.y).toFixed(2)} ${proj.sy(p.x, p.y).toFixed(2)}`
  )
  if (closed) parts.push('Z')
  return parts.join(' ')
}

function dimensionEndpoints(ent: Extract<DxfEntity, { kind: 'dimension' }>): {
  ext1: DxfPoint2D
  ext2: DxfPoint2D
} {
  // Project p1 and p2 onto the dimension line passing through dimLinePt parallel to p1-p2
  const dx = ent.p2.x - ent.p1.x
  const dy = ent.p2.y - ent.p1.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) {
    return { ext1: ent.dimLinePt, ext2: ent.dimLinePt }
  }
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const offset = (ent.dimLinePt.x - ent.p1.x) * nx + (ent.dimLinePt.y - ent.p1.y) * ny
  return {
    ext1: { x: ent.p1.x + nx * offset, y: ent.p1.y + ny * offset },
    ext2: { x: ent.p2.x + nx * offset, y: ent.p2.y + ny * offset }
  }
}

/**
 * 序列化当前可见图层与缩放/平移视口下的 DXF 场景为独立高清矢量 SVG 字符串。
 */
export function serializeDxfSceneToSvg(
  scene: ParsedDxfScene,
  options: DxfViewportTransformOptions = {}
): string {
  const proj = createDxfProjection(scene, options)
  const hiddenLayers = options.hiddenLayers ?? new Set<string>()
  const title = escapeXml(options.title?.trim() || 'CAD DXF 矢量图件')
  const parts: string[] = []

  for (const ent of scene.entities) {
    if (hiddenLayers.has(ent.layer)) continue
    const stroke = aciToHex(ent.color, true)
    switch (ent.kind) {
      case 'line':
        parts.push(
          `<line x1="${proj.sx(ent.x1, ent.y1).toFixed(2)}" y1="${proj.sy(ent.x1, ent.y1).toFixed(2)}" x2="${proj.sx(ent.x2, ent.y2).toFixed(2)}" y2="${proj.sy(ent.x2, ent.y2).toFixed(2)}" stroke="${stroke}" stroke-width="1.15" stroke-opacity="0.88" />`
        )
        break
      case 'polyline': {
        const d = buildPolylinePath(ent.points, ent.closed, proj)
        if (d) {
          parts.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.15" />`)
        }
        break
      }
      case 'spline': {
        const d = buildPolylinePath(ent.points, ent.closed, proj)
        if (d) {
          parts.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round" />`)
        }
        break
      }
      case 'circle':
        parts.push(
          `<circle cx="${proj.sx(ent.cx, ent.cy).toFixed(2)}" cy="${proj.sy(ent.cx, ent.cy).toFixed(2)}" r="${Math.max(2, ent.r * proj.scale).toFixed(2)}" fill="none" stroke="${stroke}" stroke-width="1.2" />`
        )
        break
      case 'arc': {
        const d = buildDxfArcSvgPath(ent, proj)
        parts.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.2" />`)
        break
      }
      case 'hatch':
        for (const loop of ent.loops) {
          const d = buildPolylinePath(loop, true, proj)
          if (d) {
            parts.push(
              `<path d="${d}" fill="${stroke}" fill-opacity="0.14" stroke="${stroke}" stroke-width="0.75" stroke-opacity="0.45" />`
            )
          }
        }
        break
      case 'dimension': {
        const { ext1, ext2 } = dimensionEndpoints(ent)
        const p1x = proj.sx(ent.p1.x, ent.p1.y)
        const p1y = proj.sy(ent.p1.x, ent.p1.y)
        const p2x = proj.sx(ent.p2.x, ent.p2.y)
        const p2y = proj.sy(ent.p2.x, ent.p2.y)
        const e1x = proj.sx(ext1.x, ext1.y)
        const e1y = proj.sy(ext1.x, ext1.y)
        const e2x = proj.sx(ext2.x, ext2.y)
        const e2y = proj.sy(ext2.x, ext2.y)
        const tx = proj.sx(ent.textPos.x, ent.textPos.y)
        const ty = proj.sy(ent.textPos.x, ent.textPos.y)
        parts.push(
          `<g data-dxf-kind="dimension"><line x1="${p1x.toFixed(2)}" y1="${p1y.toFixed(2)}" x2="${e1x.toFixed(2)}" y2="${e1y.toFixed(2)}" stroke="${stroke}" stroke-width="0.85" stroke-opacity="0.75" /><line x1="${p2x.toFixed(2)}" y1="${p2y.toFixed(2)}" x2="${e2x.toFixed(2)}" y2="${e2y.toFixed(2)}" stroke="${stroke}" stroke-width="0.85" stroke-opacity="0.75" /><line x1="${e1x.toFixed(2)}" y1="${e1y.toFixed(2)}" x2="${e2x.toFixed(2)}" y2="${e2y.toFixed(2)}" stroke="${stroke}" stroke-width="1.15" /><circle cx="${e1x.toFixed(2)}" cy="${e1y.toFixed(2)}" r="2" fill="${stroke}" /><circle cx="${e2x.toFixed(2)}" cy="${e2y.toFixed(2)}" r="2" fill="${stroke}" /><text x="${tx.toFixed(2)}" y="${(ty - 3).toFixed(2)}" fill="${stroke}" font-size="10.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(ent.text)}</text></g>`
        )
        break
      }
      case 'point':
        parts.push(
          `<circle cx="${proj.sx(ent.x, ent.y).toFixed(2)}" cy="${proj.sy(ent.x, ent.y).toFixed(2)}" r="2.4" fill="${stroke}" />`
        )
        break
      case 'text': {
        const fontPx = Math.min(13, Math.max(8.5, ent.height * proj.scale * 0.65))
        parts.push(
          `<text x="${proj.sx(ent.x, ent.y).toFixed(2)}" y="${proj.sy(ent.x, ent.y).toFixed(2)}" fill="${stroke}" font-size="${fontPx.toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(ent.text)}</text>`
        )
        break
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${proj.width}" height="${proj.height}" viewBox="0 0 ${proj.width} ${proj.height}">\n  <title>${title}</title>\n  <rect width="${proj.width}" height="${proj.height}" fill="#FFFFFF" />\n  ${parts.join('\n  ')}\n</svg>`
}

function pathBounds(points: readonly { x: number; y: number }[]): { x: number; y: number; w: number; h: number } {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  return {
    x: Number(minX.toFixed(2)),
    y: Number(minY.toFixed(2)),
    w: Math.max(1, Number((maxX - minX).toFixed(2))),
    h: Math.max(1, Number((maxY - minY).toFixed(2)))
  }
}

/**
 * 将当前可见 DXF 矢量图元转换为可编辑 DesignDocumentV1 草图。
 */
export function convertDxfSceneToDesignDocument(
  scene: ParsedDxfScene,
  options: DxfViewportTransformOptions = {}
): DesignDocumentV1 {
  const width = options.width ?? 1280
  const height = options.height ?? 720
  const proj = createDxfProjection(scene, { ...options, width, height })
  const hiddenLayers = options.hiddenLayers ?? new Set<string>()
  const title = options.title?.trim() || 'DXF 导入工程图'

  const doc = createDesignDocument({
    name: title,
    format: 'custom',
    customSize: { width, height }
  })
  const page = doc.pages[0]!
  page.name = title
  const elements: DesignElement[] = []
  const push = (el: DesignElement): void => {
    if (elements.length >= 4_500) return
    el.zIndex = nextZIndex(elements)
    elements.push(el)
  }

  for (const ent of scene.entities) {
    if (hiddenLayers.has(ent.layer)) continue
    const stroke = aciToDesignHex(ent.color)
    switch (ent.kind) {
      case 'line': {
        const x1 = proj.sx(ent.x1, ent.y1)
        const y1 = proj.sy(ent.x1, ent.y1)
        const x2 = proj.sx(ent.x2, ent.y2)
        const y2 = proj.sy(ent.x2, ent.y2)
        const bounds = pathBounds([{ x: x1, y: y1 }, { x: x2, y: y2 }])
        push(createDesignElement('path', {
          id: generateDesignElementId(),
          name: `${ent.layer}-LINE`,
          ...bounds,
          pathData: `M ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)}`,
          fill: undefined,
          stroke,
          strokeWidth: 1.3
        }))
        break
      }
      case 'polyline':
      case 'spline': {
        const screenPts = ent.points.map((p) => ({ x: proj.sx(p.x, p.y), y: proj.sy(p.x, p.y) }))
        const d = buildPolylinePath(ent.points, ent.closed, proj)
        if (!d) break
        const bounds = pathBounds(screenPts)
        push(createDesignElement('path', {
          id: generateDesignElementId(),
          name: `${ent.layer}-${ent.kind.toUpperCase()}`,
          ...bounds,
          pathData: d,
          fill: undefined,
          stroke,
          strokeWidth: 1.3
        }))
        break
      }
      case 'circle': {
        const cx = proj.sx(ent.cx, ent.cy)
        const cy = proj.sy(ent.cx, ent.cy)
        const r = Math.max(2, ent.r * proj.scale)
        push(createDesignElement('ellipse', {
          id: generateDesignElementId(),
          name: `${ent.layer}-CIRCLE`,
          x: Number((cx - r).toFixed(2)),
          y: Number((cy - r).toFixed(2)),
          w: Number((r * 2).toFixed(2)),
          h: Number((r * 2).toFixed(2)),
          fill: undefined,
          stroke,
          strokeWidth: 1.3
        }))
        break
      }
      case 'arc': {
        const d = buildDxfArcSvgPath(ent, proj)
        const sampled = sampleArcWorldPoints(ent.cx, ent.cy, ent.r, ent.startAngle, ent.endAngle, true, 16).map(
          (p) => ({ x: proj.sx(p.x, p.y), y: proj.sy(p.x, p.y) })
        )
        const bounds = pathBounds(sampled)
        push(createDesignElement('path', {
          id: generateDesignElementId(),
          name: `${ent.layer}-ARC`,
          ...bounds,
          pathData: d,
          fill: undefined,
          stroke,
          strokeWidth: 1.3
        }))
        break
      }
      case 'hatch': {
        for (const loop of ent.loops) {
          const d = buildPolylinePath(loop, true, proj)
          if (!d) continue
          const screenPts = loop.map((p) => ({ x: proj.sx(p.x, p.y), y: proj.sy(p.x, p.y) }))
          const bounds = pathBounds(screenPts)
          push(createDesignElement('path', {
            id: generateDesignElementId(),
            name: `${ent.layer}-HATCH`,
            ...bounds,
            pathData: d,
            fill: stroke,
            stroke,
            strokeWidth: 0.8,
            opacity: 0.16
          }))
        }
        break
      }
      case 'dimension': {
        const { ext1, ext2 } = dimensionEndpoints(ent)
        const segs: Array<[DxfPoint2D, DxfPoint2D]> = [
          [ent.p1, ext1],
          [ent.p2, ext2],
          [ext1, ext2]
        ]
        for (const [a, b] of segs) {
          const ax = proj.sx(a.x, a.y)
          const ay = proj.sy(a.x, a.y)
          const bx = proj.sx(b.x, b.y)
          const by = proj.sy(b.x, b.y)
          const bounds = pathBounds([{ x: ax, y: ay }, { x: bx, y: by }])
          push(createDesignElement('path', {
            id: generateDesignElementId(),
            name: `${ent.layer}-DIM`,
            ...bounds,
            pathData: `M ${ax.toFixed(2)} ${ay.toFixed(2)} L ${bx.toFixed(2)} ${by.toFixed(2)}`,
            fill: undefined,
            stroke,
            strokeWidth: 1.1
          }))
        }
        const tx = proj.sx(ent.textPos.x, ent.textPos.y)
        const ty = proj.sy(ent.textPos.x, ent.textPos.y)
        push(createDesignElement('text', {
          id: generateDesignElementId(),
          name: `${ent.layer}-DIMTEXT`,
          x: Math.round(tx - 40),
          y: Math.round(ty - 14),
          w: 80,
          h: 18,
          text: ent.text,
          fontSize: 11,
          textAlign: 'center',
          fill: stroke
        }))
        break
      }
      case 'point': {
        const px = proj.sx(ent.x, ent.y)
        const py = proj.sy(ent.x, ent.y)
        push(createDesignElement('ellipse', {
          id: generateDesignElementId(),
          name: `${ent.layer}-POINT`,
          x: Number((px - 2.5).toFixed(2)),
          y: Number((py - 2.5).toFixed(2)),
          w: 5,
          h: 5,
          fill: stroke,
          stroke: undefined
        }))
        break
      }
      case 'text': {
        const px = proj.sx(ent.x, ent.y)
        const py = proj.sy(ent.x, ent.y)
        const fontPx = Math.min(16, Math.max(9, Math.round(ent.height * proj.scale * 0.7)))
        push(createDesignElement('text', {
          id: generateDesignElementId(),
          name: `${ent.layer}-TEXT`,
          x: Math.round(px),
          y: Math.round(py - fontPx),
          w: Math.max(40, ent.text.length * fontPx),
          h: Math.max(16, Math.round(fontPx * 1.4)),
          text: ent.text,
          fontSize: fontPx,
          fill: stroke
        }))
        break
      }
    }
  }

  page.elements = elements
  return doc
}

export type WorkspaceDxfPreviewProps = {
  result: WorkspaceFileReadSuccess
  language: string
  fileName?: string
  onInsertToWrite?: (payload: { svg: string; caption: string; suggestedFileName: string }) => void | Promise<void>
  onOpenInDesign?: (document: DesignDocumentV1) => void | Promise<void>
}

export function WorkspaceDxfPreview({
  result,
  language,
  fileName,
  onInsertToWrite,
  onOpenInDesign
}: WorkspaceDxfPreviewProps): ReactElement {
  const [mode, setMode] = useState<'cad' | 'source'>('cad')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [autoRotateTall, setAutoRotateTall] = useState(true)
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(() => new Set())
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const panDragRef = useRef<{ startX: number; startY: number; origPan: { x: number; y: number } } | null>(null)
  const scene = useMemo(() => parseAsciiDxfScene(result.content), [result.content])

  if (mode === 'source' || scene.entities.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-ds-main">
        <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px]">
          <span className="min-w-0 truncate text-ds-muted">
            {scene.entities.length > 0 ? `DXF 源码视图（共 ${scene.entities.length} 个图元）` : 'ASCII DXF 文本视图'}
          </span>
          {scene.entities.length > 0 ? (
            <button
              type="button"
              onClick={() => setMode('cad')}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              <Eye className="h-3.5 w-3.5" />
              返回 CAD 图形预览
            </button>
          ) : null}
        </div>
        <WorkspaceCodePreview result={result} language={language} />
      </div>
    )
  }

  const width = 820
  const height = 560
  const rawSpanX = Math.max(scene.maxX - scene.minX, 1e-3)
  const rawSpanY = Math.max(scene.maxY - scene.minY, 1e-3)
  const proj = createDxfProjection(scene, { width, height, zoom, pan, autoRotateTall })
  const stem = designExportFileStem(fileName?.replace(/\.dxf$/i, '') || 'cad-drawing')

  const toggleLayer = (layer: string): void => {
    setHiddenLayers((prev) => {
      const next = new Set(prev)
      if (next.has(layer)) next.delete(layer)
      else next.add(layer)
      return next
    })
  }

  const handleExportSvg = async (): Promise<void> => {
    const svg = serializeDxfSceneToSvg(scene, {
      width,
      height,
      zoom,
      pan,
      hiddenLayers,
      autoRotateTall,
      title: stem
    })
    const suggestedName = `${stem}.svg`
    if (typeof window.workwise?.saveWorkspaceFileAs === 'function') {
      const saved = await window.workwise.saveWorkspaceFileAs({
        suggestedName,
        dataBase64: encodeUtf8Base64(svg),
        mimeType: 'image/svg+xml'
      })
      if (saved.ok) {
        setActionNotice(`已导出高清 SVG：${suggestedName}`)
      } else if (!saved.canceled) {
        setActionNotice(`SVG 导出失败：${saved.message}`)
      }
      return
    }
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = suggestedName
    link.click()
    URL.revokeObjectURL(url)
    setActionNotice(`已导出高清 SVG：${suggestedName}`)
  }

  const handleInsertWrite = async (): Promise<void> => {
    const svg = serializeDxfSceneToSvg(scene, {
      width,
      height,
      zoom,
      pan,
      hiddenLayers,
      autoRotateTall,
      title: stem
    })
    const caption = `图：${stem}（CAD 矢量图）`
    const suggestedFileName = `${stem}.svg`
    if (onInsertToWrite) {
      await onInsertToWrite({ svg, caption, suggestedFileName })
      setActionNotice('已发送到写作方案')
      return
    }
    const writeSnapshot = useWriteWorkspaceStore.getState()
    if (
      !writeSnapshot.workspaceRoot ||
      !writeSnapshot.activeFilePath ||
      writeSnapshot.activeFileKind !== 'text' ||
      writeSnapshot.fileTruncated ||
      typeof window.workwise?.saveDesignAssetToWrite !== 'function'
    ) {
      setActionNotice('请先在「写作」工作区打开目标方案 Markdown 文档')
      return
    }
    const saved = await window.workwise.saveDesignAssetToWrite({
      workspaceRoot: writeSnapshot.workspaceRoot,
      currentFilePath: writeSnapshot.activeFilePath,
      fileName: suggestedFileName,
      dataBase64: encodeUtf8Base64(svg)
    })
    if (!saved.ok) {
      setActionNotice(`写入失败：${saved.message}`)
      return
    }
    const insertion = insertDesignMarkdownIntoWrite(
      writeSnapshot.fileContent,
      writeSnapshot.selection,
      `![${caption.replaceAll(']', '\\]')}](${saved.markdownPath})`
    )
    if (!insertion.ok) {
      setActionNotice('写作文档选区已变化，请重新尝试插入')
      return
    }
    writeSnapshot.setFileContent(insertion.content)
    const flushed = await writeSnapshot.flushSave(writeSnapshot.workspaceRoot)
    setActionNotice(flushed ? '已以矢量 SVG 插入当前写作方案' : '写入写作文档失败')
  }

  const handleSendToDesign = async (): Promise<void> => {
    const draft = convertDxfSceneToDesignDocument(scene, {
      width: 1280,
      height: 720,
      zoom,
      pan,
      hiddenLayers,
      autoRotateTall,
      title: `${stem}（CAD 转换）`
    })
    if (onOpenInDesign) {
      await onOpenInDesign(draft)
      setActionNotice('已发送到设计画布')
      return
    }
    useDesignWorkspaceStore.getState().loadDocument(draft, {
      activePageId: draft.pages[0]?.id,
      persistedRevision: null
    })
    window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
    setActionNotice('已转换为设计草图并载入设计画布')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-ds-main">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 whitespace-nowrap rounded bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
            CAD 矢量预览 · {scene.entities.length} 图元
          </span>
          {scene.layers.map((layer) => {
            const hidden = hiddenLayers.has(layer)
            return (
              <button
                key={layer}
                type="button"
                onClick={() => toggleLayer(layer)}
                className={`h-6 max-w-[140px] shrink-0 truncate whitespace-nowrap rounded-md border px-2 text-[11px] transition ${
                  hidden
                    ? 'border-ds-border-muted bg-ds-subtle text-ds-faint line-through'
                    : 'border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
                }`}
                title="点击显示/隐藏 CAD 图层"
              >
                {layer}
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="dxf-export-svg-btn"
            aria-label="导出高清 SVG"
            onClick={() => void handleExportSvg()}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-ink transition hover:border-accent hover:text-accent"
            title="按当前图层与视口裁剪导出高清矢量 SVG"
          >
            <Download className="h-3.5 w-3.5" />
            导出高清 SVG
          </button>
          <button
            type="button"
            data-testid="dxf-insert-write-btn"
            aria-label="插入写作方案"
            onClick={() => void handleInsertWrite()}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-ink transition hover:border-accent hover:text-accent"
            title="将当前 CAD 矢量图插入写作方案"
          >
            <Share2 className="h-3.5 w-3.5" />
            插入写作方案
          </button>
          <button
            type="button"
            data-testid="dxf-send-design-btn"
            aria-label="发送到设计画布"
            onClick={() => void handleSendToDesign()}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-ink transition hover:border-accent hover:text-accent"
            title="将可见 CAD 图元转为可编辑设计画布草图"
          >
            <Palette className="h-3.5 w-3.5" />
            发送到设计画布
          </button>
          {rawSpanY > rawSpanX * 1.8 ? (
            <button
              type="button"
              onClick={() => setAutoRotateTall((v) => !v)}
              className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
              title="切换狭长图幅横置适屏与原始北向"
            >
              {proj.isRotated ? '横置适屏' : '原始北向'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z / 1.4).toFixed(2))))}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover"
            title="缩小"
            aria-label="缩小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1)
              setPan({ x: 0, y: 0 })
            }}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 font-mono text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
            title="重置缩放与平移"
            aria-label="重置缩放与平移"
          >
            <RotateCcw className="h-3 w-3" />
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover"
            title="放大"
            aria-label="放大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMode('source')}
            className="ml-1 inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            DXF 源码
          </button>
        </div>
      </div>

      {actionNotice ? (
        <div
          role="status"
          className="flex items-center justify-between border-b border-ds-border-muted bg-accent/8 px-3 py-1.5 text-[11.5px] text-ds-ink"
        >
          <span>{actionNotice}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-ds-faint hover:text-ds-ink"
          >
            关闭
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto p-3">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-full min-h-[420px] w-full cursor-grab rounded-xl border border-ds-border-muted bg-ds-card text-ds-ink shadow-xs active:cursor-grabbing"
          onMouseDown={(event) => {
            panDragRef.current = { startX: event.clientX, startY: event.clientY, origPan: pan }
          }}
          onMouseMove={(event) => {
            const drag = panDragRef.current
            if (!drag) return
            setPan({
              x: drag.origPan.x + (event.clientX - drag.startX),
              y: drag.origPan.y + (event.clientY - drag.startY)
            })
          }}
          onMouseUp={() => {
            panDragRef.current = null
          }}
          onMouseLeave={() => {
            panDragRef.current = null
          }}
        >
          {scene.entities.map((ent, idx) => {
            if (hiddenLayers.has(ent.layer)) return null
            const stroke = aciToHex(ent.color)
            if (ent.kind === 'line') {
              return (
                <line
                  key={idx}
                  x1={proj.sx(ent.x1, ent.y1)}
                  y1={proj.sy(ent.x1, ent.y1)}
                  x2={proj.sx(ent.x2, ent.y2)}
                  y2={proj.sy(ent.x2, ent.y2)}
                  stroke={stroke}
                  strokeWidth={1.15}
                  strokeOpacity={0.85}
                />
              )
            }
            if (ent.kind === 'polyline') {
              const pts = ent.points.map((p) => `${proj.sx(p.x, p.y).toFixed(1)},${proj.sy(p.x, p.y).toFixed(1)}`).join(' ')
              return ent.closed ? (
                <polygon key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} />
              ) : (
                <polyline key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} />
              )
            }
            if (ent.kind === 'spline') {
              const d = buildPolylinePath(ent.points, ent.closed, proj)
              return (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )
            }
            if (ent.kind === 'circle') {
              return (
                <circle
                  key={idx}
                  cx={proj.sx(ent.cx, ent.cy)}
                  cy={proj.sy(ent.cx, ent.cy)}
                  r={Math.max(2, ent.r * proj.scale)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.2}
                />
              )
            }
            if (ent.kind === 'arc') {
              return (
                <path
                  key={idx}
                  d={buildDxfArcSvgPath(ent, proj)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.2}
                />
              )
            }
            if (ent.kind === 'hatch') {
              return (
                <g key={idx}>
                  {ent.loops.map((loop, loopIdx) => (
                    <path
                      key={`${idx}-${loopIdx}`}
                      d={buildPolylinePath(loop, true, proj)}
                      fill={stroke}
                      fillOpacity={0.14}
                      stroke={stroke}
                      strokeWidth={0.75}
                      strokeOpacity={0.45}
                    />
                  ))}
                </g>
              )
            }
            if (ent.kind === 'dimension') {
              const { ext1, ext2 } = dimensionEndpoints(ent)
              const p1x = proj.sx(ent.p1.x, ent.p1.y)
              const p1y = proj.sy(ent.p1.x, ent.p1.y)
              const p2x = proj.sx(ent.p2.x, ent.p2.y)
              const p2y = proj.sy(ent.p2.x, ent.p2.y)
              const e1x = proj.sx(ext1.x, ext1.y)
              const e1y = proj.sy(ext1.x, ext1.y)
              const e2x = proj.sx(ext2.x, ext2.y)
              const e2y = proj.sy(ext2.x, ext2.y)
              const tx = proj.sx(ent.textPos.x, ent.textPos.y)
              const ty = proj.sy(ent.textPos.x, ent.textPos.y)
              return (
                <g key={idx}>
                  <line x1={p1x} y1={p1y} x2={e1x} y2={e1y} stroke={stroke} strokeWidth={0.85} strokeOpacity={0.7} />
                  <line x1={p2x} y1={p2y} x2={e2x} y2={e2y} stroke={stroke} strokeWidth={0.85} strokeOpacity={0.7} />
                  <line x1={e1x} y1={e1y} x2={e2x} y2={e2y} stroke={stroke} strokeWidth={1.15} />
                  <circle cx={e1x} cy={e1y} r={2} fill={stroke} />
                  <circle cx={e2x} cy={e2y} r={2} fill={stroke} />
                  <text
                    x={tx}
                    y={ty - 3}
                    fill={stroke}
                    fontSize={10.5}
                    textAnchor="middle"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {ent.text}
                  </text>
                </g>
              )
            }
            if (ent.kind === 'point') {
              return <circle key={idx} cx={proj.sx(ent.x, ent.y)} cy={proj.sy(ent.x, ent.y)} r={2.4} fill={stroke} />
            }
            const fontPx = Math.min(13, Math.max(8.5, ent.height * proj.scale * 0.65))
            return (
              <text
                key={idx}
                x={proj.sx(ent.x, ent.y)}
                y={proj.sy(ent.x, ent.y)}
                fill={stroke}
                fontSize={fontPx}
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {ent.text}
              </text>
            )
          })}
        </svg>
      </div>
    </div>
  )
}
