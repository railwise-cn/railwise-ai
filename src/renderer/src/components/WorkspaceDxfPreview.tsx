import {
  createDesignDocument,
  createDesignElement,
  generateDesignElementId,
  nextZIndex,
  type DesignCadUnderlay,
  type DesignDocumentV1,
  type DesignElement
} from '@shared/design-document'
import {
  parseAsciiDxfScene,
  resolveDxfColorHex,
  sampleArcWorldPoints,
  type DxfEntity,
  type DxfLayerInfo,
  type DxfPoint2D,
  type ParsedDxfScene
} from '@shared/dxf-parser'
import type { WorkspaceFileReadResult } from '@shared/workspace-file'
import { Download, Eye, FileCode2, Layers, Palette, RotateCcw, Share2, ZoomIn, ZoomOut } from 'lucide-react'
import { useMemo, useRef, useState, type ReactElement } from 'react'
import { registerCadUnderlaySource } from '../design/design-cad-underlay'
import { designExportFileStem, encodeUtf8Base64 } from '../design/design-export'
import { useDesignWorkspaceStore } from '../design/design-workspace-store'
import { insertDesignMarkdownIntoWrite } from '../design/design-write-insertion'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { WorkspaceCodePreview } from './WorkspaceCodePreview'

export { parseAsciiDxfScene }
export type { DxfEntity, DxfLayerInfo, DxfPoint2D, ParsedDxfScene }

type WorkspaceFileReadSuccess = Extract<WorkspaceFileReadResult, { ok: true }>

function entityDisplayColor(
  entity: DxfEntity,
  scene: ParsedDxfScene,
  forExport = false
): string {
  const layerColor = scene.layerTable[entity.layer]?.color
  return resolveDxfColorHex(entity.color, {
    layerColor,
    trueColor: entity.trueColor,
    forExport,
    forLightBackground: forExport
  })
}

function entityDesignHex(entity: DxfEntity, scene: ParsedDxfScene): string {
  return entityDisplayColor(entity, scene, true).replace(/^#/, '').toUpperCase()
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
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
  const delta = (((ent.endAngle - ent.startAngle) % 360) + 360) % 360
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
    const stroke = entityDisplayColor(ent, scene, true)
    switch (ent.kind) {
      case 'line':
        parts.push(
          `<line x1="${proj.sx(ent.x1, ent.y1).toFixed(2)}" y1="${proj.sy(ent.x1, ent.y1).toFixed(2)}" x2="${proj.sx(ent.x2, ent.y2).toFixed(2)}" y2="${proj.sy(ent.x2, ent.y2).toFixed(2)}" stroke="${stroke}" stroke-width="1.15" stroke-opacity="0.88" />`
        )
        break
      case 'polyline': {
        const d = buildPolylinePath(ent.points, ent.closed, proj)
        if (d) {
          parts.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.15" stroke-linejoin="round" />`)
        }
        break
      }
      case 'spline':
      case 'ellipse': {
        const isClosed = ent.kind === 'spline' ? ent.closed : false
        const d = buildPolylinePath(ent.points, isClosed, proj)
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
      case 'solid': {
        const d = buildPolylinePath(ent.points, true, proj)
        if (d) {
          parts.push(
            `<path d="${d}" fill="${stroke}" fill-opacity="0.25" stroke="${stroke}" stroke-width="0.9" />`
          )
        }
        break
      }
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
          `<text x="${proj.sx(ent.x, ent.y).toFixed(2)}" y="${proj.sy(ent.x, ent.y).toFixed(2)}" fill="${stroke}" font-size="${fontPx.toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(ent.text.replace(/\n/g, ' '))}</text>`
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
    const stroke = entityDesignHex(ent, scene)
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
      case 'spline':
      case 'ellipse': {
        const isClosed = ent.kind === 'ellipse' ? false : ent.closed
        const screenPts = ent.points.map((p) => ({ x: proj.sx(p.x, p.y), y: proj.sy(p.x, p.y) }))
        const d = buildPolylinePath(ent.points, isClosed, proj)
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
      case 'solid': {
        const d = buildPolylinePath(ent.points, true, proj)
        if (!d) break
        const screenPts = ent.points.map((p) => ({ x: proj.sx(p.x, p.y), y: proj.sy(p.x, p.y) }))
        const bounds = pathBounds(screenPts)
        push(createDesignElement('path', {
          id: generateDesignElementId(),
          name: `${ent.layer}-SOLID`,
          ...bounds,
          pathData: d,
          fill: stroke,
          stroke,
          strokeWidth: 0.9,
          opacity: 0.25
        }))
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

  const handleSendAsCadUnderlay = async (): Promise<void> => {
    const underlayId = `cad_${generateDesignElementId()}`
    registerCadUnderlaySource(underlayId, result.content)
    const underlay: DesignCadUnderlay = {
      id: underlayId,
      name: stem,
      sourceFileName: fileName ?? `${stem}.dxf`,
      ...(result.content.length <= 200_000 ? { dxfContent: result.content } : {}),
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      visible: true,
      opacity: 0.85,
      ...(hiddenLayers.size > 0 ? { hiddenLayers: [...hiddenLayers] } : {}),
      autoRotateTall,
      entityCount: scene.entities.length
    }
    const doc = createDesignDocument({
      name: `${stem}（CAD 锁定底图）`,
      format: 'custom',
      customSize: { width: 1280, height: 720 }
    })
    doc.pages[0]!.cadUnderlays = [underlay]
    if (onOpenInDesign) {
      await onOpenInDesign(doc)
      setActionNotice('已作为锁定 CAD 底图发送到设计画布（60fps Canvas2D）')
      return
    }
    useDesignWorkspaceStore.getState().loadDocument(doc, {
      activePageId: doc.pages[0]?.id,
      persistedRevision: null
    })
    window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
    setActionNotice('已作为锁定 CAD 底图载入设计画布')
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
            const layerColor = scene.layerTable[layer]?.color ?? 7
            const swatchHex = resolveDxfColorHex(layerColor, { forLightBackground: true })
            return (
              <button
                key={layer}
                type="button"
                onClick={() => toggleLayer(layer)}
                className={`inline-flex h-6 max-w-[150px] shrink-0 items-center gap-1.5 truncate whitespace-nowrap rounded-md border px-2 text-[11px] transition ${
                  hidden
                    ? 'border-ds-border-muted bg-ds-subtle text-ds-faint line-through'
                    : 'border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
                }`}
                title="点击显示/隐藏 CAD 图层"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: swatchHex === 'currentColor' ? '#64748B' : swatchHex }}
                />
                <span className="truncate">{layer}</span>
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
          <button
            type="button"
            data-testid="dxf-send-underlay-btn"
            aria-label="作为锁定 CAD 底图打开"
            onClick={() => void handleSendAsCadUnderlay()}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-ink transition hover:border-accent hover:text-accent"
            title="以高 DPI Canvas2D 锁定底图载入设计画布（支持 5000+ 图元 60fps 与 OSNAP）"
          >
            <Layers className="h-3.5 w-3.5" />
            锁定底图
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
            const stroke = entityDisplayColor(ent, scene, false)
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
                <polygon key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} strokeLinejoin="round" />
              ) : (
                <polyline key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} strokeLinejoin="round" />
              )
            }
            if (ent.kind === 'spline' || ent.kind === 'ellipse') {
              const isClosed = ent.kind === 'spline' ? ent.closed : false
              const d = buildPolylinePath(ent.points, isClosed, proj)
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
            if (ent.kind === 'solid') {
              return (
                <path
                  key={idx}
                  d={buildPolylinePath(ent.points, true, proj)}
                  fill={stroke}
                  fillOpacity={0.25}
                  stroke={stroke}
                  strokeWidth={0.9}
                />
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
                {ent.text.replace(/\n/g, ' ')}
              </text>
            )
          })}
        </svg>
      </div>
    </div>
  )
}
