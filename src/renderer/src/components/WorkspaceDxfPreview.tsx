import type { WorkspaceFileReadResult } from '@shared/workspace-file'
import { Eye, FileCode2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { useMemo, useState, type ReactElement } from 'react'
import { WorkspaceCodePreview } from './WorkspaceCodePreview'

type WorkspaceFileReadSuccess = Extract<WorkspaceFileReadResult, { ok: true }>

type DxfEntity =
  | { kind: 'line'; layer: string; color: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'polyline'; layer: string; color: number; closed: boolean; points: Array<{ x: number; y: number }> }
  | { kind: 'circle'; layer: string; color: number; cx: number; cy: number; r: number }
  | { kind: 'point'; layer: string; color: number; x: number; y: number }
  | { kind: 'text'; layer: string; color: number; x: number; y: number; height: number; text: string }

interface ParsedDxfScene {
  entities: DxfEntity[]
  layers: string[]
  minX: number
  maxX: number
  minY: number
  maxY: number
}

function aciToHex(color: number): string {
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
      return 'currentColor'
  }
}

export function parseAsciiDxfScene(source: string): ParsedDxfScene {
  const rawLines = source.split(/\r?\n/)
  const entities: DxfEntity[] = []
  const layerSet = new Set<string>()
  let inEntities = false
  let i = 0

  while (i + 1 < rawLines.length) {
    const code = Number.parseInt(rawLines[i].trim(), 10)
    const val = rawLines[i + 1]?.trim() ?? ''
    i += 2

    if (code === 0 && val === 'SECTION') {
      if (i + 1 < rawLines.length && Number.parseInt(rawLines[i].trim(), 10) === 2) {
        const sectionName = rawLines[i + 1]?.trim().toUpperCase()
        inEntities = sectionName === 'ENTITIES'
        i += 2
      }
      continue
    }
    if (code === 0 && val === 'ENDSEC') {
      inEntities = false
      continue
    }
    if (!inEntities || code !== 0) continue

    const entityType = val.toUpperCase()
    if (
      entityType !== 'LINE' &&
      entityType !== 'CIRCLE' &&
      entityType !== 'TEXT' &&
      entityType !== 'MTEXT' &&
      entityType !== 'POINT' &&
      entityType !== 'LWPOLYLINE'
    ) {
      continue
    }

    let layer = '0'
    let color = 7
    let x1 = 0
    let y1 = 0
    let x2 = 0
    let y2 = 0
    let r = 0.2
    let height = 1
    let closed = false
    let textParts = ''
    const polyPts: Array<{ x: number; y: number }> = []
    let pendingPolyX: number | null = null

    while (i + 1 < rawLines.length) {
      const nextCode = Number.parseInt(rawLines[i].trim(), 10)
      if (nextCode === 0) break
      const nextVal = rawLines[i + 1] ?? ''
      i += 2

      if (nextCode === 8) layer = nextVal.trim() || '0'
      else if (nextCode === 62) color = Number.parseInt(nextVal.trim(), 10) || 7
      else if (nextCode === 10) {
        const num = Number.parseFloat(nextVal.trim())
        if (Number.isFinite(num)) {
          if (entityType === 'LWPOLYLINE') pendingPolyX = num
          else x1 = num
        }
      } else if (nextCode === 20) {
        const num = Number.parseFloat(nextVal.trim())
        if (Number.isFinite(num)) {
          if (entityType === 'LWPOLYLINE' && pendingPolyX !== null) {
            polyPts.push({ x: pendingPolyX, y: num })
            pendingPolyX = null
          } else {
            y1 = num
          }
        }
      } else if (nextCode === 11) {
        const num = Number.parseFloat(nextVal.trim())
        if (Number.isFinite(num)) x2 = num
      } else if (nextCode === 21) {
        const num = Number.parseFloat(nextVal.trim())
        if (Number.isFinite(num)) y2 = num
      } else if (nextCode === 40) {
        const num = Number.parseFloat(nextVal.trim())
        if (Number.isFinite(num) && num > 0) {
          r = num
          height = num
        }
      } else if (nextCode === 70) {
        closed = (Number.parseInt(nextVal.trim(), 10) & 1) === 1
      } else if (nextCode === 1 || nextCode === 3) {
        textParts += nextVal.trim()
      }
    }

    layerSet.add(layer)
    if (entityType === 'LINE') {
      entities.push({ kind: 'line', layer, color, x1, y1, x2, y2 })
    } else if (entityType === 'CIRCLE') {
      entities.push({ kind: 'circle', layer, color, cx: x1, cy: y1, r })
    } else if (entityType === 'POINT') {
      entities.push({ kind: 'point', layer, color, x: x1, y: y1 })
    } else if (entityType === 'LWPOLYLINE' && polyPts.length >= 2) {
      entities.push({ kind: 'polyline', layer, color, closed, points: polyPts })
    } else if ((entityType === 'TEXT' || entityType === 'MTEXT') && textParts) {
      const cleaned = textParts.replace(/\\P/g, ' ').replace(/\{|\}/g, '')
      entities.push({ kind: 'text', layer, color, x: x1, y: y1, height, text: cleaned })
    }
  }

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
    if (ent.kind === 'line') {
      includePt(ent.x1, ent.y1)
      includePt(ent.x2, ent.y2)
    } else if (ent.kind === 'circle') {
      includePt(ent.cx - ent.r, ent.cy - ent.r)
      includePt(ent.cx + ent.r, ent.cy + ent.r)
    } else if (ent.kind === 'point' || ent.kind === 'text') {
      includePt(ent.x, ent.y)
    } else if (ent.kind === 'polyline') {
      for (const p of ent.points) includePt(p.x, p.y)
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

export function WorkspaceDxfPreview({
  result,
  language
}: {
  result: WorkspaceFileReadSuccess
  language: string
}): ReactElement {
  const [mode, setMode] = useState<'cad' | 'source'>('cad')
  const [zoom, setZoom] = useState(1)
  const [autoRotateTall, setAutoRotateTall] = useState(true)
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(() => new Set())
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
  const pad = 42
  const rawSpanX = Math.max(scene.maxX - scene.minX, 1e-3)
  const rawSpanY = Math.max(scene.maxY - scene.minY, 1e-3)
  const isRotated = autoRotateTall && rawSpanY > rawSpanX * 1.8
  const spanX = isRotated ? rawSpanY : rawSpanX
  const spanY = isRotated ? rawSpanX : rawSpanY
  const baseScale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY)
  const scale = baseScale * zoom
  const cx = (scene.minX + scene.maxX) / 2
  const cy = (scene.minY + scene.maxY) / 2
  const sx = (x: number, y: number): number => (isRotated ? width / 2 + (y - cy) * scale : width / 2 + (x - cx) * scale)
  const sy = (x: number, y: number): number => (isRotated ? height / 2 - (x - cx) * scale : height / 2 - (y - cy) * scale)

  const toggleLayer = (layer: string): void => {
    setHiddenLayers((prev) => {
      const next = new Set(prev)
      if (next.has(layer)) next.delete(layer)
      else next.add(layer)
      return next
    })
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
        <div className="flex flex-wrap items-center gap-2">
          {rawSpanY > rawSpanX * 1.8 ? (
            <button
              type="button"
              onClick={() => setAutoRotateTall((v) => !v)}
              className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
              title="切换狭长图幅横置适屏与原始北向"
            >
              {isRotated ? '横置适屏' : '原始北向'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z / 1.4).toFixed(2))))}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover"
            title="缩小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 font-mono text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
            title="重置缩放"
          >
            <RotateCcw className="h-3 w-3" />
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover"
            title="放大"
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

      <div className="min-h-0 flex-1 overflow-auto p-3">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-full min-h-[420px] w-full rounded-xl border border-ds-border-muted bg-ds-card text-ds-ink shadow-xs"
        >
          {scene.entities.map((ent, idx) => {
            if (hiddenLayers.has(ent.layer)) return null
            const stroke = aciToHex(ent.color)
            if (ent.kind === 'line') {
              return (
                <line
                  key={idx}
                  x1={sx(ent.x1, ent.y1)}
                  y1={sy(ent.x1, ent.y1)}
                  x2={sx(ent.x2, ent.y2)}
                  y2={sy(ent.x2, ent.y2)}
                  stroke={stroke}
                  strokeWidth={1.15}
                  strokeOpacity={0.85}
                />
              )
            }
            if (ent.kind === 'polyline') {
              const pts = ent.points.map((p) => `${sx(p.x, p.y).toFixed(1)},${sy(p.x, p.y).toFixed(1)}`).join(' ')
              return ent.closed ? (
                <polygon key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} />
              ) : (
                <polyline key={idx} points={pts} fill="none" stroke={stroke} strokeWidth={1.15} />
              )
            }
            if (ent.kind === 'circle') {
              return (
                <circle
                  key={idx}
                  cx={sx(ent.cx, ent.cy)}
                  cy={sy(ent.cx, ent.cy)}
                  r={Math.max(2, ent.r * scale)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.2}
                />
              )
            }
            if (ent.kind === 'point') {
              return <circle key={idx} cx={sx(ent.x, ent.y)} cy={sy(ent.x, ent.y)} r={2.4} fill={stroke} />
            }
            const fontPx = Math.min(13, Math.max(8.5, ent.height * scale * 0.65))
            return (
              <text
                key={idx}
                x={sx(ent.x, ent.y)}
                y={sy(ent.x, ent.y)}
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
