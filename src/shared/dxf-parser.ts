import {
  computeConnectorRoute,
  resolveStrokeDasharray,
  type DesignElement,
  type DesignPage
} from './design-document'

// ---------------------------------------------------------------------------
// 公共类型定义（向后兼容 WorkspaceDxfPreview 及全站 CAD 引擎）
// ---------------------------------------------------------------------------

export type DxfPoint2D = { x: number; y: number }

export type DxfBulgeArcSegment = {
  cx: number
  cy: number
  r: number
  startAngleDeg: number
  endAngleDeg: number
  ccw: boolean
}

export type DxfLayerInfo = {
  name: string
  /** ACI color index (positive; if negative in DXF, layer is off) */
  color: number
  /** Whether the layer was turned off (negative code 62) or frozen (bit 1 of code 70) */
  off: boolean
  frozen: boolean
  linetype?: string
}

export type DxfEntity =
  | {
      kind: 'line'
      layer: string
      color: number
      trueColor?: number
      x1: number
      y1: number
      x2: number
      y2: number
    }
  | {
      kind: 'polyline'
      layer: string
      color: number
      trueColor?: number
      closed: boolean
      points: DxfPoint2D[]
      /** Interpolated arc definitions from BULGE (group code 42) segments */
      bulgeArcs?: DxfBulgeArcSegment[]
    }
  | {
      kind: 'circle'
      layer: string
      color: number
      trueColor?: number
      cx: number
      cy: number
      r: number
    }
  | {
      kind: 'arc'
      layer: string
      color: number
      trueColor?: number
      cx: number
      cy: number
      r: number
      startAngle: number
      endAngle: number
    }
  | {
      kind: 'ellipse'
      layer: string
      color: number
      trueColor?: number
      cx: number
      cy: number
      majorX: number
      majorY: number
      ratio: number
      startParam: number
      endParam: number
      points: DxfPoint2D[]
    }
  | {
      kind: 'spline'
      layer: string
      color: number
      trueColor?: number
      closed: boolean
      degree: number
      points: DxfPoint2D[]
    }
  | {
      kind: 'hatch'
      layer: string
      color: number
      trueColor?: number
      pattern: string
      loops: DxfPoint2D[][]
    }
  | {
      kind: 'solid'
      layer: string
      color: number
      trueColor?: number
      points: DxfPoint2D[]
    }
  | {
      kind: 'dimension'
      layer: string
      color: number
      trueColor?: number
      p1: DxfPoint2D
      p2: DxfPoint2D
      dimLinePt: DxfPoint2D
      textPos: DxfPoint2D
      text: string
      measurement: number
    }
  | {
      kind: 'point'
      layer: string
      color: number
      trueColor?: number
      x: number
      y: number
    }
  | {
      kind: 'text'
      layer: string
      color: number
      trueColor?: number
      x: number
      y: number
      height: number
      rotation?: number
      text: string
    }

export interface ParsedDxfScene {
  entities: DxfEntity[]
  layers: string[]
  layerTable: Record<string, DxfLayerInfo>
  minX: number
  maxX: number
  minY: number
  maxY: number
}

// ---------------------------------------------------------------------------
// 完整 256 色 AutoCAD ACI 调色板与 BYLAYER / BYBLOCK 颜色解析
// ---------------------------------------------------------------------------

function hsvToHex(hDeg: number, s: number, v: number): string {
  const h = ((hDeg % 360) + 360) % 360
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const toHex = (n: number): string =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function buildAutoCadAciPalette(): readonly string[] {
  const palette: string[] = new Array(256).fill('#FFFFFF')
  // 0 = BYBLOCK sentinel, 1-9 standard AutoCAD primary colors
  palette[0] = '#000000'
  palette[1] = '#FF0000'
  palette[2] = '#FFFF00'
  palette[3] = '#00FF00'
  palette[4] = '#00FFFF'
  palette[5] = '#0000FF'
  palette[6] = '#FF00FF'
  palette[7] = '#FFFFFF'
  palette[8] = '#808080'
  palette[9] = '#C0C0C0'

  // 10..249: 24 hues (15° step) × 5 value tiers × 2 saturations (full / pastel)
  const valueTiers = [1.0, 0.8, 0.6, 0.48, 0.3] as const
  for (let hueIndex = 0; hueIndex < 24; hueIndex += 1) {
    const hueDeg = hueIndex * 15
    for (let tier = 0; tier < 5; tier += 1) {
      const v = valueTiers[tier]!
      const baseIdx = 10 + hueIndex * 10 + tier * 2
      palette[baseIdx] = hsvToHex(hueDeg, 1.0, v)
      palette[baseIdx + 1] = hsvToHex(hueDeg, 0.5, v)
    }
  }

  // 250..255: 6 grayscale levels
  palette[250] = '#333333'
  palette[251] = '#5B5B5B'
  palette[252] = '#848484'
  palette[253] = '#ADADAD'
  palette[254] = '#D6D6D6'
  palette[255] = '#FFFFFF'
  return palette
}

/** 完整 256 色 AutoCAD Color Index (ACI 0–255) 标准色表 */
export const AUTOCAD_ACI_PALETTE: readonly string[] = buildAutoCadAciPalette()

export function getAutoCadAciHex(aci: number): string {
  const abs = Math.abs(Math.round(aci))
  if (abs >= 1 && abs <= 255) return AUTOCAD_ACI_PALETTE[abs]!
  return '#FFFFFF'
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '')
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0
  ]
}

function darkenForLightBackground(hex: string): string {
  const [r, g, b] = parseHexRgb(hex)
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  if (luma <= 0.78) return hex
  // Preserve hue while bringing bright yellow/cyan/green into readable contrast on white
  const factor = 0.62
  const nr = Math.round(r * factor)
  const ng = Math.round(g * factor)
  const nb = Math.round(b * factor)
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`.toUpperCase()
}

export function trueColorIntToHex(trueColor: number): string {
  const clamped = Math.max(0, Math.min(0xffffff, Math.round(trueColor)))
  return `#${clamped.toString(16).padStart(6, '0').toUpperCase()}`
}

/**
 * 解析 DXF 实体最终显示颜色（完整支持 24-bit TrueColor、256 色 ACI、BYLAYER(256)、BYBLOCK(0)）。
 */
export function resolveDxfColorHex(
  entityColor: number,
  options: {
    layerColor?: number
    parentColor?: number
    trueColor?: number
    forExport?: boolean
    forLightBackground?: boolean
  } = {}
): string {
  if (options.trueColor !== undefined && Number.isFinite(options.trueColor) && options.trueColor >= 0) {
    const tc = trueColorIntToHex(options.trueColor)
    return options.forLightBackground ? darkenForLightBackground(tc) : tc
  }

  let resolved = entityColor
  if (resolved === 256 || !Number.isFinite(resolved)) {
    resolved = options.layerColor ?? 7
  } else if (resolved === 0) {
    resolved = options.parentColor !== undefined && options.parentColor !== 0
      ? options.parentColor
      : (options.layerColor ?? 7)
  }
  resolved = Math.abs(Math.round(resolved))

  if (resolved === 7 || resolved === 255 || resolved === 0 || resolved > 255) {
    return options.forExport || options.forLightBackground ? '#1E293B' : 'currentColor'
  }
  const rawHex = AUTOCAD_ACI_PALETTE[resolved] ?? '#1E293B'
  if (options.forLightBackground || options.forExport) {
    // Keep high-contrast engineering primary palette for classic 1–6 on white paper
    if (resolved === 1) return '#DC2626'
    if (resolved === 2) return '#CA8A04'
    if (resolved === 3) return '#059669'
    if (resolved === 4) return '#0284C7'
    if (resolved === 5) return '#2563EB'
    if (resolved === 6) return '#9333EA'
    return darkenForLightBackground(rawHex)
  }
  return rawHex
}

/** 将任意 6 位 hex 颜色映射到最接近的 AutoCAD ACI 索引（1..255） */
export function hexToNearestAci(hex: string | undefined): number {
  if (!hex) return 7
  const clean = hex.replace(/^#/, '').trim()
  if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return 7
  const [r, g, b] = parseHexRgb(clean)
  // Near-black / dark slate defaults to ACI 7 (AutoCAD adaptive white/black ink)
  if (r < 40 && g < 45 && b < 60) return 7
  let bestIdx = 7
  let bestDist = Number.POSITIVE_INFINITY
  for (let idx = 1; idx <= 255; idx += 1) {
    if (idx === 7) continue
    const [pr, pg, pb] = parseHexRgb(AUTOCAD_ACI_PALETTE[idx]!)
    const dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = idx
    }
  }
  return bestIdx
}

// ---------------------------------------------------------------------------
// MTEXT 格式码清洗（AutoCAD \P, {\f...;}, \H, \C, \S, %%c/d/p 等）
// ---------------------------------------------------------------------------

export function cleanDxfMtext(raw: string): string {
  if (!raw) return ''
  const BACKSLASH_TOKEN = '\uE000'
  const LBRACE_TOKEN = '\uE001'
  const RBRACE_TOKEN = '\uE002'

  let text = raw
    .replace(/\\\\/g, BACKSLASH_TOKEN)
    .replace(/\\\{/g, LBRACE_TOKEN)
    .replace(/\\\}/g, RBRACE_TOKEN)
    // Paragraph breaks and non-breaking spaces
    .replace(/\\P/gi, '\n')
    .replace(/\\~/g, ' ')
    // Stacked fractions: \Snum^den; or \Snum/den; or \Snum#den;
    .replace(/\\S([^;^/#]+)[/^#]([^;]*);/g, (_m, a: string, b: string) =>
      b.trim() ? `${a.trim()}/${b.trim()}` : a.trim()
    )
    // Inline parameter codes ending with ';' (\f, \F, \H, \W, \T, \Q, \A, \C, \c, \p, \pxq)
    .replace(/\\[fFHWTQACcp][^;]*;/g, '')
    // Toggle switches without semicolon (\L, \l, \O, \o, \K, \k)
    .replace(/\\[LlOoKk]/g, '')
    // AutoCAD %% special symbol sequences
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%%/g, '%')
    // Remove unescaped grouping braces
    .replace(/[{}]/g, '')
    // Restore escaped literals
    .replaceAll(BACKSLASH_TOKEN, '\\')
    .replaceAll(LBRACE_TOKEN, '{')
    .replaceAll(RBRACE_TOKEN, '}')

  // Normalize repeated whitespace per line while preserving meaningful line breaks
  text = text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join('\n')
    .trim()
  return text
}

// ---------------------------------------------------------------------------
// 几何插值工具：BULGE 圆弧、ARC、ELLIPSE、B-Spline / Catmull-Rom
// ---------------------------------------------------------------------------

type BulgeVertex = { x: number; y: number; bulge: number }

/**
 * 精确插值 DXF LWPOLYLINE / POLYLINE 顶点间的 BULGE（组码 42）圆弧段。
 * bulge = tan(theta / 4)，其中 theta 为有符号圆心角（>0 逆时针，<0 顺时针）。
 */
export function interpolateBulgeSegment(
  p1: DxfPoint2D,
  p2: DxfPoint2D,
  bulge: number
): { points: DxfPoint2D[]; arc: DxfBulgeArcSegment | null } {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const chord = Math.hypot(dx, dy)
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-6 || chord < 1e-9) {
    return { points: [p2], arc: null }
  }

  const absBulge = Math.abs(bulge)
  const includedAngle = 4 * Math.atan(bulge) // signed radians
  const radius = (chord * (1 + bulge * bulge)) / (4 * absBulge)
  const signedSagittaOffset = Math.sign(bulge) * ((chord * (1 - bulge * bulge)) / (4 * absBulge))

  const midX = (p1.x + p2.x) / 2
  const midY = (p1.y + p2.y) / 2
  // Left normal of directed chord p1 -> p2
  const nx = -dy / chord
  const ny = dx / chord
  const cx = midX + nx * signedSagittaOffset
  const cy = midY + ny * signedSagittaOffset

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx)
  const endAngle = startAngle + includedAngle
  const steps = Math.max(6, Math.min(72, Math.ceil((Math.abs(includedAngle) * 180) / Math.PI / 5)))

  const points: DxfPoint2D[] = []
  for (let s = 1; s < steps; s += 1) {
    const a = startAngle + (includedAngle * s) / steps
    points.push({
      x: cx + radius * Math.cos(a),
      y: cy + radius * Math.sin(a)
    })
  }
  points.push({ x: p2.x, y: p2.y })

  return {
    points,
    arc: {
      cx,
      cy,
      r: radius,
      startAngleDeg: (startAngle * 180) / Math.PI,
      endAngleDeg: (endAngle * 180) / Math.PI,
      ccw: bulge > 0
    }
  }
}

export function expandBulgeVertices(
  vertices: readonly BulgeVertex[],
  closed: boolean
): { points: DxfPoint2D[]; bulgeArcs: DxfBulgeArcSegment[] } {
  if (vertices.length === 0) return { points: [], bulgeArcs: [] }
  const out: DxfPoint2D[] = [{ x: vertices[0]!.x, y: vertices[0]!.y }]
  const bulgeArcs: DxfBulgeArcSegment[] = []
  const segCount = closed ? vertices.length : vertices.length - 1

  for (let i = 0; i < segCount; i += 1) {
    const v1 = vertices[i]!
    const v2 = vertices[(i + 1) % vertices.length]!
    if (Math.abs(v1.bulge) > 1e-6) {
      const { points, arc } = interpolateBulgeSegment(v1, v2, v1.bulge)
      // When closed and on the last segment, avoid duplicating the starting point at the tail
      if (closed && i === segCount - 1) {
        out.push(...points.slice(0, -1))
      } else {
        out.push(...points)
      }
      if (arc) bulgeArcs.push(arc)
    } else if (!(closed && i === segCount - 1)) {
      out.push({ x: v2.x, y: v2.y })
    }
  }
  return { points: out, bulgeArcs }
}

export function sampleArcWorldPoints(
  cx: number,
  cy: number,
  r: number,
  startAngleDeg: number,
  endAngleDeg: number,
  ccw = true,
  segments = 24
): DxfPoint2D[] {
  const startRad = (startAngleDeg * Math.PI) / 180
  let deltaDeg = ccw
    ? (((endAngleDeg - startAngleDeg) % 360) + 360) % 360
    : (((startAngleDeg - endAngleDeg) % 360) + 360) % 360
  if (deltaDeg < 1e-4 && Math.abs(endAngleDeg - startAngleDeg) >= 359.9) {
    deltaDeg = 360
  }
  const signedDeltaRad = ((ccw ? 1 : -1) * deltaDeg * Math.PI) / 180
  const steps = Math.max(4, Math.min(72, Math.ceil((deltaDeg / 360) * segments * 2)))
  const pts: DxfPoint2D[] = []
  for (let s = 0; s <= steps; s += 1) {
    const a = startRad + (signedDeltaRad * s) / steps
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
  }
  return pts
}

export function sampleEllipseWorldPoints(
  cx: number,
  cy: number,
  majorX: number,
  majorY: number,
  ratio: number,
  startParam: number,
  endParam: number,
  segments = 48
): DxfPoint2D[] {
  const minorX = -majorY * ratio
  const minorY = majorX * ratio
  let span = endParam - startParam
  if (span <= 1e-6) span += Math.PI * 2
  if (span > Math.PI * 2 + 1e-6) span = Math.PI * 2
  const steps = Math.max(8, Math.min(96, Math.ceil((span / (Math.PI * 2)) * segments)))
  const pts: DxfPoint2D[] = []
  for (let s = 0; s <= steps; s += 1) {
    const t = startParam + (span * s) / steps
    const ct = Math.cos(t)
    const st = Math.sin(t)
    pts.push({
      x: cx + majorX * ct + minorX * st,
      y: cy + majorY * ct + minorY * st
    })
  }
  return pts
}

/**
 * Evaluates a B-spline (with optional explicit knots / rational weights) using Cox-de Boor recursion.
 */
function sampleBSplineCurve(
  controlPoints: readonly DxfPoint2D[],
  rawDegree: number,
  closed: boolean,
  explicitKnots?: readonly number[],
  weights?: readonly number[]
): DxfPoint2D[] {
  const pts = closed && controlPoints.length >= 3
    ? [...controlPoints, controlPoints[0]!]
    : [...controlPoints]
  const n = pts.length - 1
  if (n < 1) return pts
  const p = Math.max(1, Math.min(rawDegree, n))
  if (p === 1 || n < 2) return pts

  const m = n + p + 1
  let knots: number[]
  if (explicitKnots && explicitKnots.length === m + 1 && !closed) {
    const kMin = explicitKnots[p]!
    const kMax = explicitKnots[n + 1]!
    const span = kMax - kMin
    knots = span > 1e-9
      ? explicitKnots.map((k) => (k - kMin) / span)
      : buildClampedUniformKnots(m, p)
  } else {
    knots = buildClampedUniformKnots(m, p)
  }

  const evalBasis = (i: number, k: number, t: number): number => {
    if (k === 0) {
      if (t >= 1 - 1e-12) return i === n ? 1 : 0
      return knots[i]! <= t && t < knots[i + 1]! ? 1 : 0
    }
    const leftDen = knots[i + k]! - knots[i]!
    const rightDen = knots[i + k + 1]! - knots[i + 1]!
    const left = leftDen > 1e-12 ? ((t - knots[i]!) / leftDen) * evalBasis(i, k - 1, t) : 0
    const right = rightDen > 1e-12 ? ((knots[i + k + 1]! - t) / rightDen) * evalBasis(i + 1, k - 1, t) : 0
    return left + right
  }

  const samples = Math.min(96, Math.max(16, pts.length * 6))
  const out: DxfPoint2D[] = []
  const hasWeights = Boolean(weights && weights.length === pts.length)
  for (let s = 0; s <= samples; s += 1) {
    const t = s / samples
    let x = 0
    let y = 0
    let wSum = 0
    for (let i = 0; i <= n; i += 1) {
      const b = evalBasis(i, p, t)
      if (b !== 0) {
        const w = hasWeights ? (weights![i] ?? 1) : 1
        const wb = b * w
        x += wb * pts[i]!.x
        y += wb * pts[i]!.y
        wSum += wb
      }
    }
    if (wSum > 1e-12) {
      out.push({ x: x / wSum, y: y / wSum })
    }
  }
  return out
}

function buildClampedUniformKnots(m: number, p: number): number[] {
  const knots: number[] = []
  for (let i = 0; i <= m; i += 1) {
    if (i <= p) knots.push(0)
    else if (i >= m - p) knots.push(1)
    else knots.push((i - p) / (m - 2 * p))
  }
  return knots
}

/** Catmull-Rom smooth interpolation over fit points */
function sampleCatmullRom(fitPoints: readonly DxfPoint2D[], closed: boolean): DxfPoint2D[] {
  if (fitPoints.length <= 2) return [...fitPoints]
  const out: DxfPoint2D[] = []
  const count = fitPoints.length
  const segCount = closed ? count : count - 1
  const stepsPerSeg = 8
  const ptAt = (idx: number): DxfPoint2D => {
    if (closed) return fitPoints[((idx % count) + count) % count]!
    return fitPoints[Math.max(0, Math.min(count - 1, idx))]!
  }
  for (let i = 0; i < segCount; i += 1) {
    const p0 = ptAt(i - 1)
    const p1 = ptAt(i)
    const p2 = ptAt(i + 1)
    const p3 = ptAt(i + 2)
    for (let s = 0; s < stepsPerSeg; s += 1) {
      const t = s / stepsPerSeg
      const t2 = t * t
      const t3 = t2 * t
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3)
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
      out.push({ x, y })
    }
  }
  if (!closed) out.push(fitPoints[count - 1]!)
  return out
}

// ---------------------------------------------------------------------------
// ASCII DXF 解析核心
// ---------------------------------------------------------------------------

type DxfPair = { code: number; val: string }

type RawDxfItem =
  | { tag: 'entity'; entity: DxfEntity }
  | {
      tag: 'insert'
      layer: string
      color: number
      trueColor?: number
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
      trueColor?: number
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

const SUPPORTED_ENTITY_TYPES = new Set([
  'LINE',
  'CIRCLE',
  'ARC',
  'ELLIPSE',
  'TEXT',
  'MTEXT',
  'POINT',
  'LWPOLYLINE',
  'POLYLINE',
  'SPLINE',
  'HATCH',
  'SOLID',
  '3DFACE',
  'INSERT',
  'DIMENSION'
])

function parseDxfEntityRecord(
  entityType: string,
  pairs: readonly DxfPair[],
  startIndex: number
): { item: RawDxfItem | null; nextIndex: number } {
  let i = startIndex
  let layer = '0'
  // 256 = BYLAYER default in AutoCAD DXF when group code 62 is omitted
  let color = 256
  let trueColor: number | undefined
  let x1 = 0
  let y1 = 0
  let x2 = 0
  let y2 = 0
  let x3 = 0
  let y3 = 0
  let x4 = 0
  let y4 = 0
  let hasPoint4 = false
  let hasTextPos = false
  let r = 0.2
  let height = 1
  let scaleX = 1
  let scaleY = 1
  let ellipseRatio = 1
  let ellipseStartParam = 0
  let ellipseEndParam = Math.PI * 2
  let startAngle = 0
  let endAngle = 360
  let rotationDeg = 0
  let closed = false
  let degree = 3
  let blockName = ''
  let patternName = 'SOLID'
  let textParts = ''
  let explicitMeasurement: number | undefined

  const lwVertices: BulgeVertex[] = []
  const splineControlPts: DxfPoint2D[] = []
  const splineFitPts: DxfPoint2D[] = []
  const splineKnots: number[] = []
  const splineWeights: number[] = []
  let pending10: number | null = null
  let pending11: number | null = null

  // HATCH boundary state
  const hatchLoops: DxfPoint2D[][] = []
  let hatchBoundaryActive = false
  let hatchExpectedLoops = 0
  let hatchCurrentLoop: DxfPoint2D[] | null = null
  let hatchPolyVertices: BulgeVertex[] = []
  let hatchLoopIsPolyline = false
  let hatchLoopClosed = true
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
    if (
      hatchEdgeType === 1 &&
      hatchEdgeX1 !== null &&
      hatchEdgeY1 !== null &&
      hatchEdgeX2 !== null &&
      hatchEdgeY2 !== null
    ) {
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
    } else if (
      hatchEdgeType === 3 &&
      hatchEdgeX1 !== null &&
      hatchEdgeY1 !== null &&
      hatchEdgeX2 !== null &&
      hatchEdgeY2 !== null
    ) {
      const pts = sampleEllipseWorldPoints(
        hatchEdgeX1,
        hatchEdgeY1,
        hatchEdgeX2,
        hatchEdgeY2,
        hatchArcR || 1,
        (hatchArcStart * Math.PI) / 180,
        (hatchArcEnd * Math.PI) / 180,
        24
      )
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
    if (hatchLoopIsPolyline && hatchPolyVertices.length >= 2) {
      const expanded = expandBulgeVertices(hatchPolyVertices, hatchLoopClosed)
      if (expanded.points.length >= 2) hatchLoops.push(expanded.points)
    } else if (hatchCurrentLoop && hatchCurrentLoop.length >= 2) {
      hatchLoops.push(hatchCurrentLoop)
    }
    hatchCurrentLoop = null
    hatchPolyVertices = []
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
        const parsed = Number.parseInt(val, 10)
        if (Number.isFinite(parsed)) color = parsed
        continue
      }
      if (code === 420) {
        const parsed = Number.parseInt(val, 10)
        if (Number.isFinite(parsed)) trueColor = parsed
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
        hatchLoopClosed = true
        hatchCurrentLoop = []
        hatchPolyVertices = []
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
        if (code === 73) {
          hatchLoopClosed = Number.parseInt(val, 10) !== 0
        } else if (code === 10) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num)) pending10 = num
        } else if (code === 20) {
          const num = Number.parseFloat(val)
          if (Number.isFinite(num) && pending10 !== null) {
            if (hatchExpectedCount === 0 || hatchCountCollected < hatchExpectedCount) {
              hatchPolyVertices.push({ x: pending10, y: num, bulge: 0 })
              hatchCountCollected += 1
            }
            pending10 = null
          }
        } else if (code === 42 && hatchPolyVertices.length > 0) {
          const b = Number.parseFloat(val)
          if (Number.isFinite(b)) hatchPolyVertices[hatchPolyVertices.length - 1]!.bulge = b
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
    } else if (code === 420) {
      const parsedTrueColor = Number.parseInt(val, 10)
      if (Number.isFinite(parsedTrueColor)) trueColor = parsedTrueColor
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
          lwVertices.push({ x: pending10, y: num, bulge: 0 })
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
    } else if (code === 12) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) x3 = num
    } else if (code === 22) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) y3 = num
    } else if (code === 13) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SOLID' || entityType === '3DFACE') {
          x4 = num
          hasPoint4 = true
        } else {
          x3 = num
        }
      }
    } else if (code === 23) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SOLID' || entityType === '3DFACE') {
          y4 = num
          hasPoint4 = true
        } else {
          y3 = num
        }
      }
    } else if (code === 14) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) x4 = num
    } else if (code === 24) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) y4 = num
    } else if (code === 40) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SPLINE') {
          splineKnots.push(num)
        } else if (entityType === 'ELLIPSE') {
          if (num > 0) ellipseRatio = num
        } else if (num > 0) {
          r = num
          height = num
        }
      }
    } else if (code === 41) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'SPLINE') splineWeights.push(num)
        else if (entityType === 'ELLIPSE') ellipseStartParam = num
        else if (num !== 0) scaleX = num
      }
    } else if (code === 42) {
      const num = Number.parseFloat(val)
      if (Number.isFinite(num)) {
        if (entityType === 'LWPOLYLINE' && lwVertices.length > 0) {
          lwVertices[lwVertices.length - 1]!.bulge = num
        } else if (entityType === 'ELLIPSE') {
          ellipseEndParam = num
        } else if (entityType === 'INSERT' && num !== 0) {
          scaleY = num
        } else if (entityType === 'DIMENSION') {
          explicitMeasurement = num
        }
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

  const tcField = trueColor !== undefined ? { trueColor } : {}

  // Legacy POLYLINE ... VERTEX (with optional code 42 BULGE) ... SEQEND
  if (entityType === 'POLYLINE') {
    const polyVerts: BulgeVertex[] = []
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
        let vBulge = 0
        while (i < pairs.length && pairs[i]!.code !== 0) {
          const p = pairs[i]!
          i += 1
          if (p.code === 10) vx = Number.parseFloat(p.val)
          else if (p.code === 20) vy = Number.parseFloat(p.val)
          else if (p.code === 42) {
            const b = Number.parseFloat(p.val)
            if (Number.isFinite(b)) vBulge = b
          }
        }
        if (vx !== null && vy !== null && Number.isFinite(vx) && Number.isFinite(vy)) {
          polyVerts.push({ x: vx, y: vy, bulge: vBulge })
        }
      } else {
        i -= 1
        break
      }
    }
    if (polyVerts.length >= 2) {
      const { points, bulgeArcs } = expandBulgeVertices(polyVerts, closed)
      return {
        item: {
          tag: 'entity',
          entity: {
            kind: 'polyline',
            layer,
            color,
            ...tcField,
            closed,
            points,
            ...(bulgeArcs.length > 0 ? { bulgeArcs } : {})
          }
        },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }

  if (entityType === 'HATCH') {
    flushHatchLoop()
    if (hatchLoops.length > 0) {
      return {
        item: {
          tag: 'entity',
          entity: { kind: 'hatch', layer, color, ...tcField, pattern: patternName, loops: hatchLoops }
        },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }

  if (entityType === 'SOLID' || entityType === '3DFACE') {
    // AutoCAD SOLID uses Z-order (p1, p2, p4, p3) for a quad; reorder to perimeter loop
    const pts: DxfPoint2D[] = hasPoint4
      ? entityType === 'SOLID'
        ? [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x4, y: y4 }, { x: x3, y: y3 }]
        : [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x3, y: y3 }, { x: x4, y: y4 }]
      : [{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x3, y: y3 }]
    return {
      item: { tag: 'entity', entity: { kind: 'solid', layer, color, ...tcField, points: pts } },
      nextIndex: i
    }
  }

  if (entityType === 'LINE') {
    return {
      item: { tag: 'entity', entity: { kind: 'line', layer, color, ...tcField, x1, y1, x2, y2 } },
      nextIndex: i
    }
  }
  if (entityType === 'CIRCLE') {
    return {
      item: { tag: 'entity', entity: { kind: 'circle', layer, color, ...tcField, cx: x1, cy: y1, r } },
      nextIndex: i
    }
  }
  if (entityType === 'ARC') {
    return {
      item: {
        tag: 'entity',
        entity: { kind: 'arc', layer, color, ...tcField, cx: x1, cy: y1, r, startAngle, endAngle }
      },
      nextIndex: i
    }
  }
  if (entityType === 'ELLIPSE') {
    const pts = sampleEllipseWorldPoints(x1, y1, x2, y2, ellipseRatio, ellipseStartParam, ellipseEndParam, 48)
    return {
      item: {
        tag: 'entity',
        entity: {
          kind: 'ellipse',
          layer,
          color,
          ...tcField,
          cx: x1,
          cy: y1,
          majorX: x2,
          majorY: y2,
          ratio: ellipseRatio,
          startParam: ellipseStartParam,
          endParam: ellipseEndParam,
          points: pts
        }
      },
      nextIndex: i
    }
  }
  if (entityType === 'POINT') {
    return {
      item: { tag: 'entity', entity: { kind: 'point', layer, color, ...tcField, x: x1, y: y1 } },
      nextIndex: i
    }
  }
  if (entityType === 'LWPOLYLINE' && lwVertices.length >= 2) {
    const { points, bulgeArcs } = expandBulgeVertices(lwVertices, closed)
    return {
      item: {
        tag: 'entity',
        entity: {
          kind: 'polyline',
          layer,
          color,
          ...tcField,
          closed,
          points,
          ...(bulgeArcs.length > 0 ? { bulgeArcs } : {})
        }
      },
      nextIndex: i
    }
  }
  if (entityType === 'SPLINE') {
    const curvePts =
      splineControlPts.length >= 2
        ? sampleBSplineCurve(
            splineControlPts,
            degree,
            closed,
            splineKnots.length > 0 ? splineKnots : undefined,
            splineWeights.length > 0 ? splineWeights : undefined
          )
        : splineFitPts.length >= 2
          ? sampleCatmullRom(splineFitPts, closed)
          : []
    if (curvePts.length >= 2) {
      return {
        item: {
          tag: 'entity',
          entity: { kind: 'spline', layer, color, ...tcField, closed, degree, points: curvePts }
        },
        nextIndex: i
      }
    }
    return { item: null, nextIndex: i }
  }
  if ((entityType === 'TEXT' || entityType === 'MTEXT') && textParts) {
    const cleaned = entityType === 'MTEXT'
      ? cleanDxfMtext(textParts)
      : cleanDxfMtext(textParts).replace(/\n/g, ' ')
    return {
      item: {
        tag: 'entity',
        entity: {
          kind: 'text',
          layer,
          color,
          ...tcField,
          x: x1,
          y: y1,
          height,
          ...(rotationDeg !== 0 ? { rotation: rotationDeg } : {}),
          text: cleaned
        }
      },
      nextIndex: i
    }
  }
  if (entityType === 'INSERT' && blockName) {
    return {
      item: {
        tag: 'insert',
        layer,
        color,
        ...tcField,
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
        ...tcField,
        ...(blockName ? { blockName } : {}),
        p1: { x: x3, y: y3 },
        p2: { x: x4, y: y4 },
        dimLinePt: { x: x1, y: y1 },
        ...(hasTextPos ? { textPos: { x: x2, y: y2 } } : {}),
        ...(textParts ? { explicitText: cleanDxfMtext(textParts) } : {}),
        ...(explicitMeasurement !== undefined ? { measurement: explicitMeasurement } : {})
      },
      nextIndex: i
    }
  }

  return { item: null, nextIndex: i }
}

// ---------------------------------------------------------------------------
// 递归 BLOCK / INSERT 2D 仿射变换矩阵
// ---------------------------------------------------------------------------

/**
 * 2D 仿射变换矩阵：
 *   x' = a * x + c * y + tx
 *   y' = b * x + d * y + ty
 */
type AffineMatrix2D = {
  a: number
  b: number
  c: number
  d: number
  tx: number
  ty: number
  parentLayer: string
  parentColor: number
  parentTrueColor?: number
}

function makeInsertMatrix(
  baseX: number,
  baseY: number,
  insX: number,
  insY: number,
  scaleX: number,
  scaleY: number,
  rotationDeg: number,
  parentLayer: string,
  parentColor: number,
  parentTrueColor?: number
): AffineMatrix2D {
  const rad = (rotationDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const a = cos * scaleX
  const b = sin * scaleX
  const c = -sin * scaleY
  const d = cos * scaleY
  return {
    a,
    b,
    c,
    d,
    tx: insX - (a * baseX + c * baseY),
    ty: insY - (b * baseX + d * baseY),
    parentLayer,
    parentColor,
    ...(parentTrueColor !== undefined ? { parentTrueColor } : {})
  }
}

function composeAffine(outer: AffineMatrix2D, inner: AffineMatrix2D): AffineMatrix2D {
  const resolvedLayer = inner.parentLayer === '0' ? outer.parentLayer : inner.parentLayer
  const resolvedColor = inner.parentColor === 0 ? outer.parentColor : inner.parentColor
  const resolvedTrueColor = inner.parentTrueColor ?? (inner.parentColor === 0 ? outer.parentTrueColor : undefined)
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    tx: outer.a * inner.tx + outer.c * inner.ty + outer.tx,
    ty: outer.b * inner.tx + outer.d * inner.ty + outer.ty,
    parentLayer: resolvedLayer,
    parentColor: resolvedColor,
    ...(resolvedTrueColor !== undefined ? { parentTrueColor: resolvedTrueColor } : {})
  }
}

function applyMatrix(pt: DxfPoint2D, m: AffineMatrix2D): DxfPoint2D {
  return {
    x: m.a * pt.x + m.c * pt.y + m.tx,
    y: m.b * pt.x + m.d * pt.y + m.ty
  }
}

function matrixMetrics(m: AffineMatrix2D): {
  scaleX: number
  scaleY: number
  uniformScale: number
  nonUniform: boolean
  det: number
  rotationDeg: number
} {
  const scaleX = Math.hypot(m.a, m.b)
  const scaleY = Math.hypot(m.c, m.d)
  const det = m.a * m.d - m.b * m.c
  const dot = m.a * m.c + m.b * m.d
  const nonUniform = Math.abs(scaleX - scaleY) > 1e-4 || Math.abs(dot) > 1e-4
  return {
    scaleX,
    scaleY,
    uniformScale: (scaleX + scaleY) / 2,
    nonUniform,
    det,
    rotationDeg: (Math.atan2(m.b, m.a) * 180) / Math.PI
  }
}

function resolveEntityColorFromLayer(
  color: number,
  layer: string,
  layerTable: Readonly<Record<string, DxfLayerInfo>>
): number {
  if (color === 256) {
    const layerInfo = layerTable[layer]
    return layerInfo ? Math.abs(layerInfo.color) : 7
  }
  return color
}

function transformEntityWithMatrix(
  entity: DxfEntity,
  m: AffineMatrix2D,
  layerTable: Readonly<Record<string, DxfLayerInfo>>
): DxfEntity {
  const layer = entity.layer === '0' ? m.parentLayer : entity.layer
  const rawColor = entity.color === 0 ? m.parentColor : entity.color
  const color = resolveEntityColorFromLayer(rawColor, layer, layerTable)
  const trueColor = entity.trueColor ?? (entity.color === 0 ? m.parentTrueColor : undefined)
  const tcField = trueColor !== undefined ? { trueColor } : {}
  const { uniformScale, nonUniform, det, rotationDeg } = matrixMetrics(m)

  switch (entity.kind) {
    case 'line': {
      const a = applyMatrix({ x: entity.x1, y: entity.y1 }, m)
      const b = applyMatrix({ x: entity.x2, y: entity.y2 }, m)
      return { kind: 'line', layer, color, ...tcField, x1: a.x, y1: a.y, x2: b.x, y2: b.y }
    }
    case 'polyline':
      return {
        kind: 'polyline',
        layer,
        color,
        ...tcField,
        closed: entity.closed,
        points: entity.points.map((p) => applyMatrix(p, m)),
        ...(entity.bulgeArcs && !nonUniform
          ? {
              bulgeArcs: entity.bulgeArcs.map((arc) => {
                const c = applyMatrix({ x: arc.cx, y: arc.cy }, m)
                return {
                  cx: c.x,
                  cy: c.y,
                  r: Math.max(1e-4, arc.r * uniformScale),
                  startAngleDeg: arc.startAngleDeg + rotationDeg,
                  endAngleDeg: arc.endAngleDeg + rotationDeg,
                  ccw: det < 0 ? !arc.ccw : arc.ccw
                }
              })
            }
          : {})
      }
    case 'spline':
      return {
        kind: 'spline',
        layer,
        color,
        ...tcField,
        closed: entity.closed,
        degree: entity.degree,
        points: entity.points.map((p) => applyMatrix(p, m))
      }
    case 'hatch':
      return {
        kind: 'hatch',
        layer,
        color,
        ...tcField,
        pattern: entity.pattern,
        loops: entity.loops.map((loop) => loop.map((p) => applyMatrix(p, m)))
      }
    case 'solid':
      return {
        kind: 'solid',
        layer,
        color,
        ...tcField,
        points: entity.points.map((p) => applyMatrix(p, m))
      }
    case 'circle': {
      if (nonUniform) {
        const pts = sampleArcWorldPoints(entity.cx, entity.cy, entity.r, 0, 360, true, 32).map((p) =>
          applyMatrix(p, m)
        )
        return { kind: 'polyline', layer, color, ...tcField, closed: true, points: pts }
      }
      const c = applyMatrix({ x: entity.cx, y: entity.cy }, m)
      return { kind: 'circle', layer, color, ...tcField, cx: c.x, cy: c.y, r: Math.max(1e-4, entity.r * uniformScale) }
    }
    case 'arc': {
      if (nonUniform || det < 0) {
        const pts = sampleArcWorldPoints(
          entity.cx,
          entity.cy,
          entity.r,
          entity.startAngle,
          entity.endAngle,
          true,
          24
        ).map((p) => applyMatrix(p, m))
        return { kind: 'polyline', layer, color, ...tcField, closed: false, points: pts }
      }
      const c = applyMatrix({ x: entity.cx, y: entity.cy }, m)
      return {
        kind: 'arc',
        layer,
        color,
        ...tcField,
        cx: c.x,
        cy: c.y,
        r: Math.max(1e-4, entity.r * uniformScale),
        startAngle: entity.startAngle + rotationDeg,
        endAngle: entity.endAngle + rotationDeg
      }
    }
    case 'ellipse': {
      const c = applyMatrix({ x: entity.cx, y: entity.cy }, m)
      const tip = applyMatrix({ x: entity.cx + entity.majorX, y: entity.cy + entity.majorY }, m)
      return {
        kind: 'ellipse',
        layer,
        color,
        ...tcField,
        cx: c.x,
        cy: c.y,
        majorX: tip.x - c.x,
        majorY: tip.y - c.y,
        ratio: entity.ratio,
        startParam: entity.startParam,
        endParam: entity.endParam,
        points: entity.points.map((p) => applyMatrix(p, m))
      }
    }
    case 'point': {
      const p = applyMatrix({ x: entity.x, y: entity.y }, m)
      return { kind: 'point', layer, color, ...tcField, x: p.x, y: p.y }
    }
    case 'text': {
      const p = applyMatrix({ x: entity.x, y: entity.y }, m)
      return {
        kind: 'text',
        layer,
        color,
        ...tcField,
        x: p.x,
        y: p.y,
        height: Math.max(0.1, entity.height * uniformScale),
        ...((entity.rotation ?? 0) + rotationDeg !== 0
          ? { rotation: (entity.rotation ?? 0) + rotationDeg }
          : {}),
        text: entity.text
      }
    }
    case 'dimension':
      return {
        kind: 'dimension',
        layer,
        color,
        ...tcField,
        p1: applyMatrix(entity.p1, m),
        p2: applyMatrix(entity.p2, m),
        dimLinePt: applyMatrix(entity.dimLinePt, m),
        textPos: applyMatrix(entity.textPos, m),
        text: entity.text,
        measurement: entity.measurement
      }
  }
}

function buildDimensionEntity(
  raw: Extract<RawDxfItem, { tag: 'dimension' }>,
  layerTable: Readonly<Record<string, DxfLayerInfo>>
): DxfEntity {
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
    color: resolveEntityColorFromLayer(raw.color, raw.layer, layerTable),
    ...(raw.trueColor !== undefined ? { trueColor: raw.trueColor } : {}),
    p1: raw.p1,
    p2: raw.p2,
    dimLinePt: raw.dimLinePt,
    textPos,
    text,
    measurement: dist
  }
}

const MAX_INSERT_RECURSION_DEPTH = 12
const MAX_EXPANDED_ENTITIES = 60_000

function expandRawItems(
  items: readonly RawDxfItem[],
  blocks: ReadonlyMap<string, ParsedBlockDef>,
  layerTable: Readonly<Record<string, DxfLayerInfo>>,
  out: DxfEntity[],
  matrix: AffineMatrix2D | null,
  depth: number,
  activeBlocks: ReadonlySet<string>
): void {
  if (depth > MAX_INSERT_RECURSION_DEPTH || out.length >= MAX_EXPANDED_ENTITIES) return
  for (const item of items) {
    if (out.length >= MAX_EXPANDED_ENTITIES) break
    if (item.tag === 'entity') {
      if (matrix) {
        out.push(transformEntityWithMatrix(item.entity, matrix, layerTable))
      } else {
        const resolvedColor = resolveEntityColorFromLayer(item.entity.color, item.entity.layer, layerTable)
        out.push(resolvedColor === item.entity.color ? item.entity : { ...item.entity, color: resolvedColor })
      }
      continue
    }
    if (item.tag === 'dimension') {
      const block = item.blockName ? blocks.get(item.blockName) : undefined
      if (block && block.items.length > 0 && !activeBlocks.has(block.name)) {
        const resolvedItemColor = resolveEntityColorFromLayer(item.color, item.layer, layerTable)
        const localMat = makeInsertMatrix(
          block.baseX,
          block.baseY,
          0,
          0,
          1,
          1,
          0,
          item.layer,
          resolvedItemColor,
          item.trueColor
        )
        const nextMat = matrix ? composeAffine(matrix, localMat) : localMat
        const nextActive = new Set(activeBlocks)
        nextActive.add(block.name)
        expandRawItems(block.items, blocks, layerTable, out, nextMat, depth + 1, nextActive)
      } else {
        const dimEntity = buildDimensionEntity(item, layerTable)
        out.push(matrix ? transformEntityWithMatrix(dimEntity, matrix, layerTable) : dimEntity)
      }
      continue
    }
    if (item.tag === 'insert') {
      const block = blocks.get(item.blockName)
      if (!block || block.items.length === 0 || activeBlocks.has(block.name)) continue
      const resolvedItemColor = resolveEntityColorFromLayer(item.color, item.layer, layerTable)
      const localMat = makeInsertMatrix(
        block.baseX,
        block.baseY,
        item.x,
        item.y,
        item.scaleX,
        item.scaleY,
        item.rotationDeg,
        item.layer,
        resolvedItemColor,
        item.trueColor
      )
      const nextMat = matrix ? composeAffine(matrix, localMat) : localMat
      const nextActive = new Set(activeBlocks)
      nextActive.add(block.name)
      expandRawItems(block.items, blocks, layerTable, out, nextMat, depth + 1, nextActive)
    }
  }
}

/**
 * 解析 ASCII DXF 文件为结构化工程几何场景。
 * 支持：TABLES(LAYER)、BLOCKS + 递归 INSERT 变换矩阵、LINE、LWPOLYLINE (含组码 42 BULGE 圆弧精确插值)、
 * POLYLINE/VERTEX、CIRCLE、ARC、ELLIPSE、SPLINE、TEXT、MTEXT (格式码清洗)、POINT、SOLID/3DFACE、HATCH、DIMENSION。
 */
export function parseAsciiDxfScene(source: string): ParsedDxfScene {
  const rawLines = source.split(/\r?\n/)
  const pairs: DxfPair[] = []
  for (let idx = 0; idx + 1 < rawLines.length; idx += 2) {
    const code = Number.parseInt(rawLines[idx]!.trim(), 10)
    if (!Number.isFinite(code)) continue
    pairs.push({ code, val: rawLines[idx + 1]?.trim() ?? '' })
  }

  const layerTable: Record<string, DxfLayerInfo> = {
    '0': { name: '0', color: 7, off: false, frozen: false }
  }
  const blocks = new Map<string, ParsedBlockDef>()
  const entityItems: RawDxfItem[] = []

  let section: 'NONE' | 'TABLES' | 'BLOCKS' | 'ENTITIES' = 'NONE'
  let inLayerTable = false
  let activeBlock: ParsedBlockDef | null = null
  let i = 0

  while (i < pairs.length) {
    const { code, val } = pairs[i]!
    i += 1

    if (code === 0 && val.toUpperCase() === 'SECTION') {
      if (i < pairs.length && pairs[i]!.code === 2) {
        const secName = pairs[i]!.val.toUpperCase()
        section =
          secName === 'TABLES'
            ? 'TABLES'
            : secName === 'BLOCKS'
              ? 'BLOCKS'
              : secName === 'ENTITIES'
                ? 'ENTITIES'
                : 'NONE'
        inLayerTable = false
        i += 1
      }
      continue
    }
    if (code === 0 && val.toUpperCase() === 'ENDSEC') {
      activeBlock = null
      inLayerTable = false
      section = 'NONE'
      continue
    }
    if (code !== 0) continue

    const type = val.toUpperCase()

    if (section === 'TABLES') {
      if (type === 'TABLE') {
        if (i < pairs.length && pairs[i]!.code === 2) {
          inLayerTable = pairs[i]!.val.toUpperCase() === 'LAYER'
          i += 1
        }
        continue
      }
      if (type === 'ENDTAB') {
        inLayerTable = false
        continue
      }
      if (inLayerTable && type === 'LAYER') {
        let name = ''
        let color = 7
        let flags = 0
        let linetype: string | undefined
        while (i < pairs.length && pairs[i]!.code !== 0) {
          const p = pairs[i]!
          i += 1
          if (p.code === 2) name = p.val
          else if (p.code === 62) {
            const parsed = Number.parseInt(p.val, 10)
            if (Number.isFinite(parsed)) color = parsed
          } else if (p.code === 70) {
            const parsed = Number.parseInt(p.val, 10)
            if (Number.isFinite(parsed)) flags = parsed
          } else if (p.code === 6 && p.val) {
            linetype = p.val
          }
        }
        if (name) {
          layerTable[name] = {
            name,
            color: Math.abs(color) || 7,
            off: color < 0,
            frozen: (flags & 1) !== 0,
            ...(linetype ? { linetype } : {})
          }
        }
      }
      continue
    }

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
  expandRawItems(entityItems, blocks, layerTable, entities, null, 0, new Set())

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
    if (!layerTable[ent.layer]) {
      layerTable[ent.layer] = { name: ent.layer, color: ent.color === 256 ? 7 : Math.abs(ent.color) || 7, off: false, frozen: false }
    }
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
    } else if (ent.kind === 'polyline' || ent.kind === 'spline' || ent.kind === 'ellipse' || ent.kind === 'solid') {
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
    layerTable,
    minX,
    maxX,
    minY,
    maxY
  }
}

// ---------------------------------------------------------------------------
// AutoCAD AC1027 (DXF 2013) 反向导出器
// ---------------------------------------------------------------------------

export type ExportDesignDxfOptions = {
  /** Engineering scale denominator (e.g. 500 for 1:500). If omitted, exports 1px = 1mm scaled or 1:1 canvas units. */
  scaleDenominator?: number
  /** Optional Easting origin offset (meters) */
  originEastM?: number
  /** Optional Northing origin offset (meters) */
  originNorthM?: number
  /** Unit scale override: meters per canvas pixel. Defaults to metric scale from scaleDenominator or 0.01. */
  unitsPerPx?: number
}

function sanitizeDxfName(raw: string, fallback = 'LAYER_0'): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_\-\u4E00-\u9FFF]/g, '_').replace(/_+/g, '_').slice(0, 64)
  return cleaned || fallback
}

function dxfLinetypeForDash(dash: string | undefined): string {
  const resolved = resolveStrokeDasharray(dash)
  if (!resolved) return 'CONTINUOUS'
  const parts = resolved.split(/[\s,]+/).filter(Boolean)
  if (parts.length >= 4) return Number(parts[0]) >= 16 ? 'CENTER' : 'DASHDOT'
  return 'DASHED'
}

/** Parse simple SVG path commands (M/L/H/V/C/Q/A/Z) into sampled polylines for DXF export. */
function sampleSvgPathToPolylines(d: string): Array<{ points: DxfPoint2D[]; closed: boolean }> {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!tokens || tokens.length === 0) return []
  const loops: Array<{ points: DxfPoint2D[]; closed: boolean }> = []
  let current: DxfPoint2D[] = []
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let i = 0
  let cmd = ''
  const next = (): number => Number.parseFloat(tokens[i++] ?? '0')
  const flush = (closed: boolean): void => {
    if (current.length >= 2) loops.push({ points: current, closed })
    current = []
  }

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i]!)) {
      cmd = tokens[i++]!
      if (cmd === 'Z' || cmd === 'z') {
        cx = sx
        cy = sy
        flush(true)
        continue
      }
    }
    if (!cmd) break
    switch (cmd) {
      case 'M':
        flush(false)
        cx = next(); cy = next(); sx = cx; sy = cy
        current = [{ x: cx, y: cy }]
        cmd = 'L'
        break
      case 'm':
        flush(false)
        cx += next(); cy += next(); sx = cx; sy = cy
        current = [{ x: cx, y: cy }]
        cmd = 'l'
        break
      case 'L':
        cx = next(); cy = next()
        current.push({ x: cx, y: cy })
        break
      case 'l':
        cx += next(); cy += next()
        current.push({ x: cx, y: cy })
        break
      case 'H':
        cx = next()
        current.push({ x: cx, y: cy })
        break
      case 'h':
        cx += next()
        current.push({ x: cx, y: cy })
        break
      case 'V':
        cy = next()
        current.push({ x: cx, y: cy })
        break
      case 'v':
        cy += next()
        current.push({ x: cx, y: cy })
        break
      case 'C': {
        const x1 = next(); const y1 = next()
        const x2 = next(); const y2 = next()
        const x3 = next(); const y3 = next()
        for (let s = 1; s <= 10; s += 1) {
          const t = s / 10
          const u = 1 - t
          current.push({
            x: u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            y: u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3
          })
        }
        cx = x3; cy = y3
        break
      }
      case 'c': {
        const x1 = cx + next(); const y1 = cy + next()
        const x2 = cx + next(); const y2 = cy + next()
        const x3 = cx + next(); const y3 = cy + next()
        for (let s = 1; s <= 10; s += 1) {
          const t = s / 10
          const u = 1 - t
          current.push({
            x: u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            y: u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3
          })
        }
        cx = x3; cy = y3
        break
      }
      case 'Q':
      case 'S': {
        const x1 = next(); const y1 = next()
        const x2 = next(); const y2 = next()
        for (let s = 1; s <= 8; s += 1) {
          const t = s / 8
          const u = 1 - t
          current.push({
            x: u * u * cx + 2 * u * t * x1 + t * t * x2,
            y: u * u * cy + 2 * u * t * y1 + t * t * y2
          })
        }
        cx = x2; cy = y2
        break
      }
      case 'q':
      case 's': {
        const x1 = cx + next(); const y1 = cy + next()
        const x2 = cx + next(); const y2 = cy + next()
        for (let s = 1; s <= 8; s += 1) {
          const t = s / 8
          const u = 1 - t
          current.push({
            x: u * u * cx + 2 * u * t * x1 + t * t * x2,
            y: u * u * cy + 2 * u * t * y1 + t * t * y2
          })
        }
        cx = x2; cy = y2
        break
      }
      case 'A':
      case 'a': {
        const isRel = cmd === 'a'
        const rx = Math.abs(next())
        const ry = Math.abs(next())
        next() // xAxisRotation
        const largeArc = next() !== 0
        const sweep = next() !== 0
        const ex = isRel ? cx + next() : next()
        const ey = isRel ? cy + next() : next()
        const chord = Math.hypot(ex - cx, ey - cy)
        if (rx > 1e-4 && ry > 1e-4 && chord > 1e-4) {
          // Approximate SVG arc via circular center when rx ~= ry or chord sampling
          const midX = (cx + ex) / 2
          const midY = (cy + ey) / 2
          const rAvg = Math.max(chord / 2, (rx + ry) / 2)
          const h = Math.sqrt(Math.max(0, rAvg * rAvg - (chord / 2) ** 2))
          const nx = -(ey - cy) / chord
          const ny = (ex - cx) / chord
          const sign = largeArc === sweep ? -1 : 1
          const acx = midX + sign * nx * h
          const acy = midY + sign * ny * h
          const a1 = Math.atan2(cy - acy, cx - acx)
          const a2 = Math.atan2(ey - acy, ex - acx)
          let delta = a2 - a1
          if (sweep && delta < 0) delta += Math.PI * 2
          if (!sweep && delta > 0) delta -= Math.PI * 2
          const steps = Math.max(8, Math.ceil((Math.abs(delta) * 180) / Math.PI / 10))
          for (let s = 1; s <= steps; s += 1) {
            const ang = a1 + (delta * s) / steps
            current.push({ x: acx + rAvg * Math.cos(ang), y: acy + rAvg * Math.sin(ang) })
          }
        } else {
          current.push({ x: ex, y: ey })
        }
        cx = ex; cy = ey
        break
      }
      case 'T':
        cx = next(); cy = next()
        current.push({ x: cx, y: cy })
        break
      case 't':
        cx += next(); cy += next()
        current.push({ x: cx, y: cy })
        break
      default:
        i += 1
        break
    }
  }
  flush(false)
  return loops
}

/**
 * 将 DesignPage 反向导出为标准 AutoCAD AC1027 (DXF 2013) ASCII 文本：
 * - HEADER ($ACADVER = AC1027, $INSUNITS = 6 米制, $EXTMIN / $EXTMAX)
 * - TABLES (LTYPE, LAYER 分层分色)
 * - BLOCKS (为测绘/监测 preset 符号自动生成命名 BLOCK 定义)
 * - ENTITIES (LINE, LWPOLYLINE 含圆角 BULGE, CIRCLE, ELLIPSE, TEXT, INSERT)
 */
export function exportDesignPageToDxf(
  page: DesignPage,
  options: ExportDesignDxfOptions = {}
): string {
  const scaleDenom = options.scaleDenominator ?? 500
  const unitsPerPx = options.unitsPerPx ?? ((25.4 / 96) * (scaleDenom / 1000))
  const originE = options.originEastM ?? 0
  const originN = options.originNorthM ?? 0

  const toCadX = (svgX: number): number => originE + svgX * unitsPerPx
  const toCadY = (svgY: number): number => originN + (page.height - svgY) * unitsPerPx
  const fmt = (n: number): string => Number(n.toFixed(6)).toString()

  const lines: string[] = []
  const pair = (code: number, value: string | number): void => {
    lines.push(String(code), String(value))
  }

  let handleCounter = 0x100
  const nextHandle = (): string => {
    handleCounter += 1
    return handleCounter.toString(16).toUpperCase()
  }

  const layerColors = new Map<string, number>([
    ['0', 7],
    ['RW_GEOMETRY', 7],
    ['RW_TEXT', 7],
    ['RW_CONNECTOR', 5],
    ['RW_SURVEY_SYMBOLS', 1]
  ])

  const layerForElement = (el: DesignElement): string => {
    const rawLayer = el.surveyMeta?.layer
      ?? (el.presetName?.startsWith('survey:') ? `RW_SURVEY_${el.surveyMeta?.category ?? 'SYMBOLS'}` : undefined)
      ?? (el.type === 'text' ? 'RW_TEXT' : el.type === 'connector' ? 'RW_CONNECTOR' : 'RW_GEOMETRY')
    const layer = sanitizeDxfName(rawLayer, '0')
    if (!layerColors.has(layer)) {
      layerColors.set(layer, hexToNearestAci(el.stroke ?? el.fill))
    }
    return layer
  }

  // Collect named BLOCK definitions for preset / survey symbols
  const blockDefs = new Map<string, { name: string; element: DesignElement }>()
  const blockNameForPreset = (el: DesignElement): string => {
    const base = sanitizeDxfName(`RW_${el.presetName ?? el.name ?? 'SYMBOL'}`, 'RW_SYMBOL')
      .replace(/-/g, '_')
      .toUpperCase()
    if (!blockDefs.has(base)) {
      blockDefs.set(base, { name: base, element: el })
    }
    return base
  }

  const visibleElements = [...page.elements]
    .filter((el) => !el.hidden && el.type !== 'group')
    .sort((a, b) => a.zIndex - b.zIndex)

  for (const el of visibleElements) {
    layerForElement(el)
    if (el.type === 'preset') {
      blockNameForPreset(el)
    }
  }

  // ---- HEADER ----
  pair(0, 'SECTION')
  pair(2, 'HEADER')
  pair(9, '$ACADVER')
  pair(1, 'AC1027')
  pair(9, '$INSUNITS')
  pair(70, 6) // Meters
  pair(9, '$MEASUREMENT')
  pair(70, 1) // Metric
  pair(9, '$EXTMIN')
  pair(10, fmt(toCadX(0)))
  pair(20, fmt(toCadY(page.height)))
  pair(30, 0)
  pair(9, '$EXTMAX')
  pair(10, fmt(toCadX(page.width)))
  pair(20, fmt(toCadY(0)))
  pair(30, 0)
  pair(0, 'ENDSEC')

  // ---- TABLES ----
  pair(0, 'SECTION')
  pair(2, 'TABLES')

  // LTYPE table
  pair(0, 'TABLE')
  pair(2, 'LTYPE')
  pair(70, 4)
  const linetypes: Array<{ name: string; desc: string; pattern: number[] }> = [
    { name: 'CONTINUOUS', desc: 'Solid line', pattern: [] },
    { name: 'DASHED', desc: 'Dashed __ __ __', pattern: [0.5, -0.25] },
    { name: 'DASHDOT', desc: 'Dash dot __ . __ .', pattern: [0.5, -0.2, 0.0, -0.2] },
    { name: 'CENTER', desc: 'Center ____ _ ____ _', pattern: [1.0, -0.25, 0.25, -0.25] }
  ]
  for (const lt of linetypes) {
    pair(0, 'LTYPE')
    pair(5, nextHandle())
    pair(100, 'AcDbSymbolTableRecord')
    pair(100, 'AcDbLinetypeTableRecord')
    pair(2, lt.name)
    pair(70, 0)
    pair(3, lt.desc)
    pair(72, 65)
    pair(73, lt.pattern.length)
    pair(40, lt.pattern.reduce((acc, v) => acc + Math.abs(v), 0))
    for (const seg of lt.pattern) pair(49, seg)
  }
  pair(0, 'ENDTAB')

  // LAYER table
  pair(0, 'TABLE')
  pair(2, 'LAYER')
  pair(70, layerColors.size)
  for (const [layerName, aciColor] of layerColors) {
    pair(0, 'LAYER')
    pair(5, nextHandle())
    pair(100, 'AcDbSymbolTableRecord')
    pair(100, 'AcDbLayerTableRecord')
    pair(2, layerName)
    pair(70, 0)
    pair(62, aciColor)
    pair(6, 'CONTINUOUS')
  }
  pair(0, 'ENDTAB')

  // STYLE table
  pair(0, 'TABLE')
  pair(2, 'STYLE')
  pair(70, 1)
  pair(0, 'STYLE')
  pair(5, nextHandle())
  pair(100, 'AcDbSymbolTableRecord')
  pair(100, 'AcDbTextStyleTableRecord')
  pair(2, 'STANDARD')
  pair(70, 0)
  pair(40, 0)
  pair(41, 1)
  pair(50, 0)
  pair(71, 0)
  pair(42, 0.2)
  pair(3, 'txt')
  pair(0, 'ENDTAB')

  pair(0, 'ENDSEC')

  // ---- BLOCKS ----
  pair(0, 'SECTION')
  pair(2, 'BLOCKS')

  const emitBlockHeader = (name: string): void => {
    pair(0, 'BLOCK')
    pair(5, nextHandle())
    pair(100, 'AcDbEntity')
    pair(8, '0')
    pair(100, 'AcDbBlockBegin')
    pair(2, name)
    pair(70, 0)
    pair(10, 0)
    pair(20, 0)
    pair(30, 0)
    pair(3, name)
    pair(1, '')
  }

  const emitBlockEnd = (): void => {
    pair(0, 'ENDBLK')
    pair(5, nextHandle())
    pair(100, 'AcDbEntity')
    pair(8, '0')
    pair(100, 'AcDbBlockEnd')
  }

  emitBlockHeader('*Model_Space')
  emitBlockEnd()
  emitBlockHeader('*Paper_Space')
  emitBlockEnd()

  // Emit each preset / survey symbol as a reusable named BLOCK in normalized [-100..100, -75..75] space
  for (const { name: blockName, element } of blockDefs.values()) {
    emitBlockHeader(blockName)
    const presetPaths = element.presetPaths?.length
      ? element.presetPaths
      : element.pathData
        ? [{ d: element.pathData, fill: element.fill, stroke: element.stroke }]
        : [{ d: 'M 0 0 L 200 0 L 200 150 L 0 150 Z', fill: element.fill, stroke: element.stroke }]

    for (const p of presetPaths) {
      const aci = p.stroke && p.stroke !== null
        ? hexToNearestAci(p.stroke)
        : p.fill && p.fill !== null
          ? hexToNearestAci(p.fill)
          : 0 // BYBLOCK
      const loops = sampleSvgPathToPolylines(p.d)
      for (const loop of loops) {
        pair(0, 'LWPOLYLINE')
        pair(5, nextHandle())
        pair(100, 'AcDbEntity')
        pair(8, '0')
        pair(62, aci)
        pair(100, 'AcDbPolyline')
        pair(90, loop.points.length)
        pair(70, loop.closed ? 1 : 0)
        for (const pt of loop.points) {
          // Center around block origin (0,0) in preset 200x150 coords with Y flipped to CAD Y-up
          pair(10, fmt((pt.x - 100) / 200))
          pair(20, fmt((75 - pt.y) / 150))
        }
      }
    }
    emitBlockEnd()
  }

  pair(0, 'ENDSEC')

  // ---- ENTITIES ----
  pair(0, 'SECTION')
  pair(2, 'ENTITIES')

  const emitPolyline = (
    verts: Array<{ x: number; y: number; bulge?: number }>,
    closed: boolean,
    layer: string,
    aci: number,
    linetype: string
  ): void => {
    if (verts.length < 2) return
    pair(0, 'LWPOLYLINE')
    pair(5, nextHandle())
    pair(100, 'AcDbEntity')
    pair(8, layer)
    pair(6, linetype)
    pair(62, aci)
    pair(100, 'AcDbPolyline')
    pair(90, verts.length)
    pair(70, closed ? 1 : 0)
    for (const v of verts) {
      pair(10, fmt(v.x))
      pair(20, fmt(v.y))
      if (v.bulge && Math.abs(v.bulge) > 1e-6) pair(42, fmt(v.bulge))
    }
  }

  const emitLine = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    layer: string,
    aci: number,
    linetype: string
  ): void => {
    pair(0, 'LINE')
    pair(5, nextHandle())
    pair(100, 'AcDbEntity')
    pair(8, layer)
    pair(6, linetype)
    pair(62, aci)
    pair(100, 'AcDbLine')
    pair(10, fmt(x1))
    pair(20, fmt(y1))
    pair(30, 0)
    pair(11, fmt(x2))
    pair(21, fmt(y2))
    pair(31, 0)
  }

  const emitText = (
    x: number,
    y: number,
    heightCad: number,
    text: string,
    layer: string,
    aci: number,
    rotation = 0
  ): void => {
    pair(0, 'TEXT')
    pair(5, nextHandle())
    pair(100, 'AcDbEntity')
    pair(8, layer)
    pair(62, aci)
    pair(100, 'AcDbText')
    pair(10, fmt(x))
    pair(20, fmt(y))
    pair(30, 0)
    pair(40, fmt(Math.max(0.05, heightCad)))
    pair(1, text.replace(/\r?\n/g, ' '))
    if (rotation !== 0) pair(50, fmt(-rotation))
    pair(7, 'STANDARD')
    pair(100, 'AcDbText')
  }

  const rotateAroundSvgCenter = (pt: DxfPoint2D, el: DesignElement): DxfPoint2D => {
    if (!el.rotation) return pt
    const cx = el.x + el.w / 2
    const cy = el.y + el.h / 2
    const rad = (el.rotation * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const dx = pt.x - cx
    const dy = pt.y - cy
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }
  }

  for (const el of visibleElements) {
    const layer = layerForElement(el)
    const aci = hexToNearestAci(el.stroke ?? el.fill)
    const linetype = dxfLinetypeForDash(el.strokeDasharray)

    switch (el.type) {
      case 'rect': {
        const cornerR = Math.min(el.rx ?? el.ry ?? 0, el.w / 2, el.h / 2)
        if (cornerR > 0.5 && !el.rotation) {
          // Rounded rectangle using exact BULGE quarter-arcs (bulge = tan(pi/8) = sqrt(2)-1 for CCW)
          const b = -(Math.SQRT2 - 1) // clockwise in CAD Y-up when traversing top-left -> top-right -> bottom-right -> bottom-left
          const x0 = el.x
          const y0 = el.y
          const x1 = el.x + el.w
          const y1 = el.y + el.h
          const verts = [
            { x: toCadX(x0 + cornerR), y: toCadY(y0) },
            { x: toCadX(x1 - cornerR), y: toCadY(y0), bulge: b },
            { x: toCadX(x1), y: toCadY(y0 + cornerR) },
            { x: toCadX(x1), y: toCadY(y1 - cornerR), bulge: b },
            { x: toCadX(x1 - cornerR), y: toCadY(y1) },
            { x: toCadX(x0 + cornerR), y: toCadY(y1), bulge: b },
            { x: toCadX(x0), y: toCadY(y1 - cornerR) },
            { x: toCadX(x0), y: toCadY(y0 + cornerR), bulge: b }
          ]
          emitPolyline(verts, true, layer, aci, linetype)
        } else {
          const corners = [
            { x: el.x, y: el.y },
            { x: el.x + el.w, y: el.y },
            { x: el.x + el.w, y: el.y + el.h },
            { x: el.x, y: el.y + el.h }
          ].map((pt) => {
            const r = rotateAroundSvgCenter(pt, el)
            return { x: toCadX(r.x), y: toCadY(r.y) }
          })
          emitPolyline(corners, true, layer, aci, linetype)
        }
        break
      }

      case 'ellipse': {
        const cx = toCadX(el.x + el.w / 2)
        const cy = toCadY(el.y + el.h / 2)
        const rx = (el.w / 2) * unitsPerPx
        const ry = (el.h / 2) * unitsPerPx
        if (Math.abs(rx - ry) < 1e-4) {
          pair(0, 'CIRCLE')
          pair(5, nextHandle())
          pair(100, 'AcDbEntity')
          pair(8, layer)
          pair(6, linetype)
          pair(62, aci)
          pair(100, 'AcDbCircle')
          pair(10, fmt(cx))
          pair(20, fmt(cy))
          pair(30, 0)
          pair(40, fmt(Math.max(1e-4, rx)))
        } else {
          const isHorizMajor = rx >= ry
          const majorLen = Math.max(rx, ry)
          const minorLen = Math.min(rx, ry)
          const rotRad = ((-el.rotation || 0) * Math.PI) / 180 + (isHorizMajor ? 0 : Math.PI / 2)
          pair(0, 'ELLIPSE')
          pair(5, nextHandle())
          pair(100, 'AcDbEntity')
          pair(8, layer)
          pair(6, linetype)
          pair(62, aci)
          pair(100, 'AcDbEllipse')
          pair(10, fmt(cx))
          pair(20, fmt(cy))
          pair(30, 0)
          pair(11, fmt(majorLen * Math.cos(rotRad)))
          pair(21, fmt(majorLen * Math.sin(rotRad)))
          pair(31, 0)
          pair(40, fmt(majorLen > 1e-9 ? minorLen / majorLen : 1))
          pair(41, 0)
          pair(42, fmt(Math.PI * 2))
        }
        break
      }

      case 'line': {
        const p1 = rotateAroundSvgCenter({ x: el.x, y: el.y }, el)
        const p2 = rotateAroundSvgCenter({ x: el.x + el.w, y: el.y + el.h }, el)
        emitLine(toCadX(p1.x), toCadY(p1.y), toCadX(p2.x), toCadY(p2.y), layer, aci, linetype)
        break
      }

      case 'connector': {
        const route = computeConnectorRoute(el, page.elements)
        const loops = sampleSvgPathToPolylines(route.pathData)
        for (const loop of loops) {
          emitPolyline(
            loop.points.map((pt) => ({ x: toCadX(pt.x), y: toCadY(pt.y) })),
            false,
            layer,
            aci,
            linetype
          )
        }
        break
      }

      case 'path': {
        if (!el.pathData) break
        const loops = sampleSvgPathToPolylines(el.pathData)
        for (const loop of loops) {
          emitPolyline(
            loop.points.map((pt) => ({ x: toCadX(pt.x), y: toCadY(pt.y) })),
            loop.closed,
            layer,
            aci,
            linetype
          )
        }
        break
      }

      case 'text': {
        const content = (el.text ?? '').trim()
        if (!content) break
        const fontHeight = (el.fontSize ?? 16) * unitsPerPx
        const cadX = toCadX(el.x)
        const cadY = toCadY(el.y + (el.fontSize ?? 16))
        emitText(cadX, cadY, fontHeight, content, layer, aci, el.rotation)
        break
      }

      case 'preset': {
        const blockName = blockNameForPreset(el)
        const cx = toCadX(el.x + el.w / 2)
        const cy = toCadY(el.y + el.h / 2)
        pair(0, 'INSERT')
        pair(5, nextHandle())
        pair(100, 'AcDbEntity')
        pair(8, layer)
        pair(62, aci)
        pair(100, 'AcDbBlockReference')
        pair(2, blockName)
        pair(10, fmt(cx))
        pair(20, fmt(cy))
        pair(30, 0)
        pair(41, fmt(Math.max(1e-4, el.w * unitsPerPx)))
        pair(42, fmt(Math.max(1e-4, el.h * unitsPerPx)))
        pair(43, 1)
        if (el.rotation) pair(50, fmt(-el.rotation))

        // Emit accompanying pointId annotation on text layer if present on surveyMeta
        if (el.surveyMeta?.pointId) {
          emitText(
            cx + (el.w * unitsPerPx) * 0.65,
            cy,
            Math.max(0.2, el.h * unitsPerPx * 0.3),
            el.surveyMeta.pointId,
            'RW_TEXT',
            aci,
            0
          )
        }
        break
      }

      default:
        break
    }
  }

  pair(0, 'ENDSEC')
  pair(0, 'EOF')
  return `${lines.join('\n')}\n`
}
