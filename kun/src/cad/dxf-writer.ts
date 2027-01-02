import type { CadPrimitiveEntity } from './standard-cad-nodes.js'

export type CadBoundingBox = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

const ACI_TO_HEX: Record<number, string> = {
  1: '#dc2626',
  2: '#d97706',
  3: '#16a34a',
  4: '#0891b2',
  5: '#2563eb',
  6: '#9333ea',
  7: '#1e293b',
  8: '#64748b'
}

export function aciColorToHex(aci: number): string {
  return ACI_TO_HEX[aci] ?? '#334155'
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function sanitizeDxfText(value: string): string {
  return value.replaceAll('\r', ' ').replaceAll('\n', ' ').trim()
}

export function computeCadBoundingBox(entities: readonly CadPrimitiveEntity[]): CadBoundingBox {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  const include = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  for (const e of entities) {
    if (e.type === 'LINE') {
      include(e.x1, e.y1)
      include(e.x2, e.y2)
    } else if (e.type === 'CIRCLE') {
      include(e.cx - e.radius, e.cy - e.radius)
      include(e.cx + e.radius, e.cy + e.radius)
    } else if (e.type === 'LWPOLYLINE') {
      for (const p of e.points) include(p.x, p.y)
    } else if (e.type === 'TEXT') {
      const approxWidth = Math.max(1, e.text.length * e.height * 0.6)
      include(e.x, e.y)
      include(e.x + approxWidth, e.y + e.height)
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 20, maxY: 12, width: 20, height: 12 }
  }

  const width = Math.max(1, maxX - minX)
  const height = Math.max(1, maxY - minY)
  return { minX, minY, maxX, maxY, width, height }
}

/**
 * Generates an AutoCAD R2000/R2010-compatible ASCII DXF (AC1015) document
 * with explicit LAYER table and deterministic entity records.
 */
export function buildDxfDocument(input: {
  title: string
  undoGroupId: string
  entities: readonly CadPrimitiveEntity[]
}): string {
  const layers = new Map<string, number>()
  for (const entity of input.entities) {
    if (!layers.has(entity.layer)) {
      layers.set(entity.layer, entity.aciColor)
    }
  }
  if (layers.size === 0) {
    layers.set('0', 7)
  }

  const lines: string[] = []
  const pair = (code: number, value: string | number): void => {
    lines.push(String(code), String(value))
  }

  // Comment & Header
  pair(999, `RailWise AI Safe CAD MCP | Title: ${sanitizeDxfText(input.title)} | UndoGroup: ${input.undoGroupId}`)
  pair(999, 'AI-assisted engineering drafting output — must be reviewed and stamped by a licensed engineer.')
  pair(0, 'SECTION')
  pair(2, 'HEADER')
  pair(9, '$ACADVER')
  pair(1, 'AC1015')
  pair(9, '$INSUNITS')
  pair(70, 6) // Meters
  pair(0, 'ENDSEC')

  // Tables (LAYER table)
  pair(0, 'SECTION')
  pair(2, 'TABLES')
  pair(0, 'TABLE')
  pair(2, 'LAYER')
  pair(70, layers.size)
  for (const [layerName, aciColor] of layers.entries()) {
    pair(0, 'LAYER')
    pair(2, sanitizeDxfText(layerName))
    pair(70, 0)
    pair(62, aciColor)
    pair(6, 'CONTINUOUS')
  }
  pair(0, 'ENDTAB')
  pair(0, 'ENDSEC')

  // Entities
  pair(0, 'SECTION')
  pair(2, 'ENTITIES')
  for (const e of input.entities) {
    if (e.type === 'LINE') {
      pair(0, 'LINE')
      pair(8, sanitizeDxfText(e.layer))
      pair(62, e.aciColor)
      pair(10, e.x1.toFixed(4))
      pair(20, e.y1.toFixed(4))
      pair(30, '0.0000')
      pair(11, e.x2.toFixed(4))
      pair(21, e.y2.toFixed(4))
      pair(31, '0.0000')
    } else if (e.type === 'CIRCLE') {
      pair(0, 'CIRCLE')
      pair(8, sanitizeDxfText(e.layer))
      pair(62, e.aciColor)
      pair(10, e.cx.toFixed(4))
      pair(20, e.cy.toFixed(4))
      pair(30, '0.0000')
      pair(40, e.radius.toFixed(4))
    } else if (e.type === 'LWPOLYLINE') {
      pair(0, 'LWPOLYLINE')
      pair(8, sanitizeDxfText(e.layer))
      pair(62, e.aciColor)
      pair(90, e.points.length)
      pair(70, e.closed ? 1 : 0)
      for (const pt of e.points) {
        pair(10, pt.x.toFixed(4))
        pair(20, pt.y.toFixed(4))
      }
    } else if (e.type === 'TEXT') {
      pair(0, 'TEXT')
      pair(8, sanitizeDxfText(e.layer))
      pair(62, e.aciColor)
      pair(10, e.x.toFixed(4))
      pair(20, e.y.toFixed(4))
      pair(30, '0.0000')
      pair(40, e.height.toFixed(4))
      pair(1, sanitizeDxfText(e.text))
    }
  }
  pair(0, 'ENDSEC')
  pair(0, 'EOF')

  return `${lines.join('\n')}\n`
}

/**
 * Generates a responsive, collision-free SVG preview of CAD entities with
 * reserved header & legend tracks so drawing primitives never collide with title text.
 */
export function buildCadPreviewSvg(input: {
  title: string
  undoGroupId: string
  entities: readonly CadPrimitiveEntity[]
}): string {
  const W = 760
  const H = 460
  const padLeft = 40
  const padRight = 40
  const padTop = 76
  const padBottom = 42

  const bbox = computeCadBoundingBox(input.entities)
  const plotW = W - padLeft - padRight
  const plotH = H - padTop - padBottom
  const marginX = bbox.width * 0.08
  const marginY = bbox.height * 0.1
  const spanX = bbox.width + marginX * 2
  const spanY = bbox.height + marginY * 2
  const scale = Math.min(plotW / spanX, plotH / spanY)

  const contentW = spanX * scale
  const contentH = spanY * scale
  const offsetX = padLeft + (plotW - contentW) / 2
  const offsetY = padTop + (plotH - contentH) / 2

  const mapX = (x: number): number => offsetX + (x - (bbox.minX - marginX)) * scale
  const mapY = (y: number): number => offsetY + contentH - (y - (bbox.minY - marginY)) * scale

  const layerSummary = new Map<string, number>()
  const shapes: string[] = []

  // Subtle architectural drafting grid
  const gridLines: string[] = []
  for (let gx = padLeft; gx <= W - padRight; gx += 40) {
    gridLines.push(`<line x1="${gx}" y1="${padTop}" x2="${gx}" y2="${H - padBottom}" stroke="#e2e8f0" stroke-width="0.6" />`)
  }
  for (let gy = padTop; gy <= H - padBottom; gy += 40) {
    gridLines.push(`<line x1="${padLeft}" y1="${gy}" x2="${W - padRight}" y2="${gy}" stroke="#e2e8f0" stroke-width="0.6" />`)
  }

  for (const e of input.entities) {
    if (!layerSummary.has(e.layer)) layerSummary.set(e.layer, e.aciColor)
    const color = aciColorToHex(e.aciColor)
    if (e.type === 'LINE') {
      const sw = e.layer.includes('DIM') ? 1.2 : 1.6
      const dash = e.layer.includes('DIM') ? ' stroke-dasharray="4 3"' : ''
      shapes.push(
        `<line x1="${mapX(e.x1).toFixed(1)}" y1="${mapY(e.y1).toFixed(1)}" x2="${mapX(e.x2).toFixed(1)}" y2="${mapY(e.y2).toFixed(1)}" stroke="${color}" stroke-width="${sw}"${dash} />`
      )
    } else if (e.type === 'CIRCLE') {
      const rPx = Math.max(2.2, e.radius * scale)
      shapes.push(
        `<circle cx="${mapX(e.cx).toFixed(1)}" cy="${mapY(e.cy).toFixed(1)}" r="${rPx.toFixed(1)}" fill="none" stroke="${color}" stroke-width="1.6" />`
      )
    } else if (e.type === 'LWPOLYLINE') {
      if (e.points.length >= 2) {
        const pts = e.points.map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(' ')
        const tag = e.closed ? 'polygon' : 'polyline'
        const fill = e.layer === 'RW-PIT-WALL' ? 'rgba(147, 51, 234, 0.05)' : 'none'
        shapes.push(`<${tag} points="${pts}" fill="${fill}" stroke="${color}" stroke-width="1.6" />`)
      }
    } else if (e.type === 'TEXT') {
      const fontSize = Math.max(9, Math.min(12.5, e.height * scale * 0.95))
      const anchor = e.align === 'center' ? 'middle' : e.align === 'right' ? 'end' : 'start'
      shapes.push(
        `<text x="${mapX(e.x).toFixed(1)}" y="${mapY(e.y).toFixed(1)}" fill="${color}" font-size="${fontSize.toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" text-anchor="${anchor}">${escapeXml(e.text)}</text>`
      )
    }
  }

  // Dedicated horizontal layer legend strip at y=50 (never collides with long Chinese titles on y=20)
  const legendItems = [...layerSummary.entries()]
    .filter(([name]) => !name.endsWith('-TXT'))
    .slice(0, 6)
  const legendSvg = legendItems
    .map(([layerName, aci], idx) => {
      const lx = 16 + idx * 116
      return `<g transform="translate(${lx}, 47)">
        <rect x="0" y="0" width="8" height="8" rx="2" fill="${aciColorToHex(aci)}" />
        <text x="12" y="8" font-size="9.5" fill="#475569" font-family="ui-monospace, monospace">${escapeXml(layerName.slice(0, 12))}</text>
      </g>`
    })
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeXml(input.title)}">
  <title>${escapeXml(input.title)}</title>
  <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1" />
  <rect x="0" y="0" width="${W}" height="64" rx="10" fill="#f8fafc" />
  <line x1="0" y1="64" x2="${W}" y2="64" stroke="#e2e8f0" stroke-width="1" />
  <text x="16" y="21" font-size="13" font-weight="700" fill="#0f172a" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(input.title.slice(0, 44))}</text>
  <text x="16" y="37" font-size="10" fill="#64748b" font-family="ui-monospace, monospace">UndoGroup: ${escapeXml(input.undoGroupId)} · Entities: ${input.entities.length} · Layers: ${layerSummary.size}</text>
  ${legendSvg}
  <g aria-hidden="true">${gridLines.join('')}</g>
  <g>${shapes.join('')}</g>
  <text x="16" y="${H - 14}" font-size="9.5" fill="#64748b" font-family="ui-sans-serif, system-ui, sans-serif">AI 辅助制图预览（非正式出图签章）· 范围 ${bbox.width.toFixed(1)}m × ${bbox.height.toFixed(1)}m · 须经专业测绘/岩土工程师复核</text>
</svg>`
}
