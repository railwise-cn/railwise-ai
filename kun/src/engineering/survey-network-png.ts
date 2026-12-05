/**
 * Pure-TypeScript Standard Railway CPIII Bian-Jiao Network PNG Renderer (Zero Native Dependencies)
 *
 * Generates a crisp 1400x440 RGBA PNG diagram following Chinese Railway Design Institute
 * CPIII software conventions (TB 10601 / 图4.2-1 轨道基础控制网平面测量示意图):
 * - Upper horizontal trackside row: Up/Left CPIII hollow circles ○
 * - Center horizontal axis: Free-station solid circles ●
 * - Lower horizontal trackside row: Down/Right CPIII hollow circles ○
 * - Known / Candidate superior control points: Solid Red / Emerald Triangles ▲
 * - Crisp solid dark multi-station Bian-Jiao observation edges (● ── ○)
 * - Highlighted royal-blue directional sight fan (● ──▶ ○) for a representative interior station
 */

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

type FontkitPathCmd = { command: string; args: number[] }
type FontkitGlyph = { path: { commands: FontkitPathCmd[] } }
type FontkitFont = {
  unitsPerEm: number
  ascent: number
  layout: (text: string) => { glyphs: FontkitGlyph[]; positions: Array<{ xAdvance: number; xOffset: number; yOffset: number }> }
}

let cachedCjkFont: FontkitFont | null | undefined

function loadBundledCjkFont(): FontkitFont | null {
  if (cachedCjkFont !== undefined) return cachedCjkFont
  try {
    const req = createRequire(import.meta.url)
    const fontkit = req('fontkit') as { openSync: (p: string) => FontkitFont }
    const fontPath = fileURLToPath(new URL('../../assets/fonts/NotoSansSC-Regular.ttf', import.meta.url))
    cachedCjkFont = fontkit.openSync(fontPath)
    return cachedCjkFont
  } catch {
    cachedCjkFont = null
    return null
  }
}

function flattenGlyphEdges(commands: readonly FontkitPathCmd[]): Array<[number, number, number, number]> {
  const edges: Array<[number, number, number, number]> = []
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  for (const cmd of commands) {
    const a = cmd.args
    if (cmd.command === 'moveTo') {
      cx = a[0]!; cy = a[1]!; sx = cx; sy = cy
    } else if (cmd.command === 'lineTo') {
      const nx = a[0]!; const ny = a[1]!
      if (nx !== cx || ny !== cy) edges.push([cx, cy, nx, ny])
      cx = nx; cy = ny
    } else if (cmd.command === 'quadraticCurveTo') {
      const x1 = a[0]!; const y1 = a[1]!; const x2 = a[2]!; const y2 = a[3]!
      const steps = 6
      let px = cx; let py = cy
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps; const mt = 1 - t
        const nx = mt * mt * cx + 2 * mt * t * x1 + t * t * x2
        const ny = mt * mt * cy + 2 * mt * t * y1 + t * t * y2
        edges.push([px, py, nx, ny])
        px = nx; py = ny
      }
      cx = x2; cy = y2
    } else if (cmd.command === 'bezierCurveTo') {
      const x1 = a[0]!; const y1 = a[1]!; const x2 = a[2]!; const y2 = a[3]!; const x3 = a[4]!; const y3 = a[5]!
      const steps = 8
      let px = cx; let py = cy
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps; const mt = 1 - t
        const nx = mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3
        const ny = mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3
        edges.push([px, py, nx, ny])
        px = nx; py = ny
      }
      cx = x3; cy = y3
    } else if (cmd.command === 'closePath') {
      if (cx !== sx || cy !== sy) edges.push([cx, cy, sx, sy])
      cx = sx; cy = sy
    }
  }
  return edges
}

type Rgba = readonly [number, number, number, number]

const COLOR_WHITE: Rgba = [255, 255, 255, 255]
const COLOR_BORDER: Rgba = [203, 213, 225, 255]
const COLOR_GUIDE: Rgba = [226, 232, 240, 255]
const COLOR_CENTER_GUIDE: Rgba = [186, 200, 216, 255]
const COLOR_EDGE_DARK: Rgba = [30, 41, 59, 215]
const COLOR_EDGE_BLUE: Rgba = [29, 78, 216, 255]
const COLOR_INK: Rgba = [15, 23, 42, 255]
const COLOR_MUTED: Rgba = [71, 85, 105, 255]
const COLOR_AMBER: Rgba = [217, 119, 6, 255]
const COLOR_AMBER_FILL: Rgba = [255, 251, 235, 255]
const COLOR_RED: Rgba = [220, 38, 38, 255]
const COLOR_EMERALD: Rgba = [5, 150, 105, 255]

// Compact 5x7 bitmap font for ASCII point IDs & captions
const FONT_5X7: Readonly<Record<string, readonly number[]>> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '>': [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
  '=': [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
}

class BitmapCanvas {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array

  constructor(width: number, height: number, bg: Rgba = COLOR_WHITE) {
    this.width = width
    this.height = height
    this.data = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i += 1) {
      const o = i * 4
      this.data[o] = bg[0]
      this.data[o + 1] = bg[1]
      this.data[o + 2] = bg[2]
      this.data[o + 3] = bg[3]
    }
  }

  blendPixel(x: number, y: number, color: Rgba, alphaScale = 1): void {
    const ix = Math.round(x)
    const iy = Math.round(y)
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return
    const a = ((color[3] / 255) * Math.max(0, Math.min(1, alphaScale)))
    if (a <= 0) return
    const o = (iy * this.width + ix) * 4
    const inv = 1 - a
    this.data[o] = Math.round(color[0] * a + this.data[o]! * inv)
    this.data[o + 1] = Math.round(color[1] * a + this.data[o + 1]! * inv)
    this.data[o + 2] = Math.round(color[2] * a + this.data[o + 2]! * inv)
    this.data[o + 3] = 255
  }

  drawLine(x0: number, y0: number, x1: number, y1: number, color: Rgba, thickness = 1.4, dashed = false): void {
    const dx = x1 - x0
    const dy = y1 - y0
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 2))
    const halfT = Math.max(0.45, thickness * 0.5)
    for (let i = 0; i <= steps; i += 1) {
      const dist = (i / steps) * Math.hypot(dx, dy)
      if (dashed && Math.floor(dist / 6) % 2 === 1) continue
      const px = x0 + (dx * i) / steps
      const py = y0 + (dy * i) / steps
      const rCeil = Math.ceil(halfT + 0.6)
      for (let oy = -rCeil; oy <= rCeil; oy += 1) {
        for (let ox = -rCeil; ox <= rCeil; ox += 1) {
          const d = Math.hypot(ox, oy)
          if (d <= halfT + 0.65) {
            const cov = d <= halfT - 0.35 ? 1 : Math.max(0, halfT + 0.65 - d)
            this.blendPixel(px + ox, py + oy, color, cov)
          }
        }
      }
    }
  }

  drawArrowHead(x0: number, y0: number, x1: number, y1: number, stopBeforePx: number, color: Rgba): void {
    const dx = x1 - x0
    const dy = y1 - y0
    const len = Math.hypot(dx, dy)
    if (len < stopBeforePx + 8) return
    const ux = dx / len
    const uy = dy / len
    const tipX = x1 - ux * stopBeforePx
    const tipY = y1 - uy * stopBeforePx
    const wingLen = 9.5
    const wingHalfW = 4.2
    const bx = tipX - ux * wingLen
    const by = tipY - uy * wingLen
    const nx = -uy
    const ny = ux
    this.fillTriangle(
      tipX,
      tipY,
      bx + nx * wingHalfW,
      by + ny * wingHalfW,
      bx - nx * wingHalfW,
      by - ny * wingHalfW,
      color
    )
  }

  drawCircle(cx: number, cy: number, radius: number, fillColor: Rgba | null, strokeColor: Rgba, strokeWidth = 2): void {
    const rMax = Math.ceil(radius + strokeWidth + 1)
    for (let oy = -rMax; oy <= rMax; oy += 1) {
      for (let ox = -rMax; ox <= rMax; ox += 1) {
        const d = Math.hypot(ox, oy)
        if (fillColor && d <= radius) {
          const cov = d <= radius - 0.5 ? 1 : Math.max(0, radius + 0.5 - d)
          this.blendPixel(cx + ox, cy + oy, fillColor, cov)
        }
        const ringDist = Math.abs(d - radius)
        const halfS = strokeWidth * 0.5
        if (ringDist <= halfS + 0.6) {
          const cov = ringDist <= halfS - 0.35 ? 1 : Math.max(0, halfS + 0.6 - ringDist)
          this.blendPixel(cx + ox, cy + oy, strokeColor, cov)
        }
      }
    }
  }

  fillTriangle(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, color: Rgba): void {
    const minX = Math.floor(Math.min(x1, x2, x3))
    const maxX = Math.ceil(Math.max(x1, x2, x3))
    const minY = Math.floor(Math.min(y1, y2, y3))
    const maxY = Math.ceil(Math.max(y1, y2, y3))
    const area = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1)
    if (Math.abs(area) < 1e-6) return
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const w1 = ((x2 - px) * (y3 - py) - (y2 - py) * (x3 - px)) / area
        const w2 = ((x3 - px) * (y1 - py) - (y3 - py) * (x1 - px)) / area
        const w3 = 1 - w1 - w2
        if (w1 >= -0.03 && w2 >= -0.03 && w3 >= -0.03) {
          this.blendPixel(px, py, color, 1)
        }
      }
    }
  }

  drawUnicodeText(text: string, centerX: number, topY: number, color: Rgba, fontPx: number): boolean {
    const font = loadBundledCjkFont()
    if (!font) return false
    const trimmed = text.trim()
    if (!trimmed) return true
    const run = font.layout(trimmed)
    const scale = fontPx / font.unitsPerEm
    const totalAdvance = run.positions.reduce((sum, p) => sum + p.xAdvance, 0) * scale
    let penX = centerX - totalAdvance / 2
    const baselineY = topY + font.ascent * scale

    for (let i = 0; i < run.glyphs.length; i += 1) {
      const glyph = run.glyphs[i]!
      const pos = run.positions[i]!
      const gx = penX + pos.xOffset * scale
      const gy = baselineY - pos.yOffset * scale
      const rawEdges = flattenGlyphEdges(glyph.path.commands)
      if (rawEdges.length > 0) {
        let minY = Infinity
        let maxY = -Infinity
        const screenEdges: Array<[number, number, number, number]> = []
        for (const [x0, y0, x1, y1] of rawEdges) {
          const sx0 = gx + x0 * scale
          const sy0 = gy - y0 * scale
          const sx1 = gx + x1 * scale
          const sy1 = gy - y1 * scale
          minY = Math.min(minY, sy0, sy1)
          maxY = Math.max(maxY, sy0, sy1)
          if (Math.abs(sy1 - sy0) > 1e-6) {
            screenEdges.push([sx0, sy0, sx1, sy1])
          }
        }
        const yStart = Math.max(0, Math.floor(minY))
        const yEnd = Math.min(this.height - 1, Math.ceil(maxY))
        // 2x2 vertical subpixel scanline rasterization (non-zero winding rule)
        const subOffsets = [0.25, 0.75]
        for (let py = yStart; py <= yEnd; py += 1) {
          const rowHits = new Map<number, number>()
          for (const sub of subOffsets) {
            const scanY = py + sub
            const crossings: Array<{ x: number; dir: number }> = []
            for (const [x0, y0, x1, y1] of screenEdges) {
              if ((y0 <= scanY && y1 > scanY) || (y1 <= scanY && y0 > scanY)) {
                const t = (scanY - y0) / (y1 - y0)
                crossings.push({ x: x0 + t * (x1 - x0), dir: y1 > y0 ? 1 : -1 })
              }
            }
            if (crossings.length < 2) continue
            crossings.sort((a, b) => a.x - b.x)
            let winding = 0
            for (let c = 0; c < crossings.length - 1; c += 1) {
              winding += crossings[c]!.dir
              if (winding !== 0) {
                const xL = Math.max(0, Math.floor(crossings[c]!.x))
                const xR = Math.min(this.width - 1, Math.floor(crossings[c + 1]!.x))
                for (let px = xL; px <= xR; px += 1) {
                  const cov = Math.min(crossings[c + 1]!.x, px + 1) - Math.max(crossings[c]!.x, px)
                  if (cov > 0) {
                    rowHits.set(px, (rowHits.get(px) ?? 0) + cov * 0.5)
                  }
                }
              }
            }
          }
          for (const [px, alpha] of rowHits) {
            this.blendPixel(px, py, color, Math.min(1, alpha))
          }
        }
      }
      penX += pos.xAdvance * scale
    }
    return true
  }

  drawAsciiText(text: string, centerX: number, topY: number, color: Rgba, scale = 1): void {
    // Render CJK / Unicode point labels with bundled NotoSansSC TrueType glyphs
    // instead of stripping non-ASCII characters (which caused "水准1" -> "1").
    if (/[^\x20-\x7e]/.test(text)) {
      const fontPx = Math.max(11, Math.round(scale * 10.5))
      if (this.drawUnicodeText(text, centerX, topY - Math.round((fontPx - 7 * scale) * 0.35), color, fontPx)) {
        return
      }
    }
    const clean = text.toUpperCase().replace(/[^0-9A-Z\-_.:/()>=+ ]/g, '')
    if (!clean) return
    const charW = 5 * scale
    const gap = 1 * scale
    const totalW = clean.length * charW + (clean.length - 1) * gap
    let startX = Math.round(centerX - totalW / 2)
    for (let i = 0; i < clean.length; i += 1) {
      const glyph = FONT_5X7[clean[i]!] ?? FONT_5X7[' ']!
      for (let row = 0; row < 7; row += 1) {
        const bits = glyph[row]!
        for (let col = 0; col < 5; col += 1) {
          if ((bits >> (4 - col)) & 1) {
            for (let sy = 0; sy < scale; sy += 1) {
              for (let sx = 0; sx < scale; sx += 1) {
                this.blendPixel(startX + col * scale + sx, topY + row * scale + sy, color, 1)
              }
            }
          }
        }
      }
      startX += charW + gap
    }
  }

  toPngBuffer(): Buffer {
    const stride = this.width * 4 + 1
    const raw = Buffer.alloc(stride * this.height)
    for (let y = 0; y < this.height; y += 1) {
      const rowStart = y * stride
      raw[rowStart] = 0 // Filter type 0 (None)
      Buffer.from(this.data.buffer, y * this.width * 4, this.width * 4).copy(raw, rowStart + 1)
    }
    const compressed = deflateSync(raw, { level: 6 })

    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(this.width, 0)
    ihdr.writeUInt32BE(this.height, 4)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 6 // RGBA
    ihdr[10] = 0
    ihdr[11] = 0
    ihdr[12] = 0

    return Buffer.concat([
      sig,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', compressed),
      pngChunk('IEND', Buffer.alloc(0))
    ])
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

export type NetworkDiagramPointInput = Readonly<{
  id: string
  role: 'known' | 'station' | 'unknown'
  x: number
  y: number
  isCandidateControl?: boolean
}>

export type NetworkDiagramEdgeInput = Readonly<{
  from: string
  to: string
}>

export type RenderedNetworkDiagramSummary = Readonly<{
  pngBytes: Buffer
  width: number
  height: number
  isFreeStationCpiii: boolean
  stationCount: number
  controlPointCount: number
  qualifiedMin3RayCount: number
  transitionUnder3RayCount: number
  meanRayCount: number
}>

export function renderCpiiiNetworkPng(params: Readonly<{
  points: ReadonlyArray<NetworkDiagramPointInput>
  edges: ReadonlyArray<NetworkDiagramEdgeInput>
}>): RenderedNetworkDiagramSummary {
  const width = 1400
  const height = 420
  const canvas = new BitmapCanvas(width, height, COLOR_WHITE)

  // Outer crisp technical border
  canvas.drawLine(14, 14, width - 14, 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, 14, width - 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, height - 14, 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(14, height - 14, 14, 14, COLOR_BORDER, 1.4)

  const { points, edges } = params
  if (points.length === 0) {
    canvas.drawAsciiText('NO CONTROL NETWORK GEOMETRY AVAILABLE', width / 2, height / 2 - 6, COLOR_MUTED, 2)
    return {
      pngBytes: canvas.toPngBuffer(),
      width,
      height,
      isFreeStationCpiii: false,
      stationCount: 0,
      controlPointCount: 0,
      qualifiedMin3RayCount: 0,
      transitionUnder3RayCount: 0,
      meanRayCount: 0
    }
  }

  const byId = new Map(points.map((p) => [p.id, p]))
  const stations = points.filter((p) => p.role === 'station')
  const controlPts = points.filter((p) => p.role !== 'station')

  const seenEdges = new Set<string>()
  const uniqueEdges: Array<{ from: string; to: string; stationId?: string }> = []
  const rayCountByPt = new Map<string, Set<string>>()
  const targetsBySt = new Map<string, Set<string>>()
  for (const p of controlPts) rayCountByPt.set(p.id, new Set())
  for (const s of stations) targetsBySt.set(s.id, new Set())

  for (const e of edges) {
    const a = byId.get(e.from)
    const b = byId.get(e.to)
    if (!a || !b || a.id === b.id) continue
    const k = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
    if (seenEdges.has(k)) continue
    seenEdges.add(k)
    if (a.role === 'station' && b.role !== 'station') {
      uniqueEdges.push({ from: a.id, to: b.id, stationId: a.id })
      rayCountByPt.get(b.id)?.add(a.id)
      targetsBySt.get(a.id)?.add(b.id)
    } else if (b.role === 'station' && a.role !== 'station') {
      uniqueEdges.push({ from: b.id, to: a.id, stationId: b.id })
      rayCountByPt.get(a.id)?.add(b.id)
      targetsBySt.get(b.id)?.add(a.id)
    } else {
      uniqueEdges.push({ from: a.id, to: b.id })
    }
  }

  const rayCounts = controlPts.map((p) => rayCountByPt.get(p.id)?.size ?? 0)
  const qualifiedMin3RayCount = rayCounts.filter((c) => c >= 3).length
  const transitionUnder3RayCount = rayCounts.filter((c) => c < 3).length
  const meanRayCount =
    rayCounts.length > 0 ? rayCounts.reduce((acc, v) => acc + v, 0) / rayCounts.length : 0

  // Principal axis projection
  const meanX = points.reduce((s, p) => s + p.x, 0) / points.length
  const meanY = points.reduce((s, p) => s + p.y, 0) / points.length
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const p of points) {
    const dx = p.x - meanX
    const dy = p.y - meanY
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const axis = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const cosA = Math.cos(-axis)
  const sinA = Math.sin(-axis)

  const rotated = points.map((p) => {
    const dx = p.x - meanX
    const dy = p.y - meanY
    return {
      ...p,
      u: dx * cosA - dy * sinA,
      v: dx * sinA + dy * cosA
    }
  })

  const sPts = rotated.filter((p) => /^s\d/i.test(p.id))
  const flipV =
    sPts.length > 0 && sPts.reduce((acc, p) => acc + p.v, 0) / sPts.length < -0.05 ? -1 : 1
  const norm = rotated.map((p) => ({ ...p, v: p.v * flipV }))

  const isFreeStationCpiii = stations.length >= 2 && uniqueEdges.length >= 4
  const padX = 76
  const minU = Math.min(...norm.map((p) => p.u))
  const maxU = Math.max(...norm.map((p) => p.u))
  const spanU = Math.max(1e-3, maxU - minU)

  type PlacedPt = (typeof norm)[number] & { sx: number; sy: number; labelY: number }
  let placed: PlacedPt[] = []

  if (isFreeStationCpiii) {
    const yTop = 104
    const yMid = 216
    const yBottom = 328

    // Guide lines
    canvas.drawLine(46, yTop, width - 38, yTop, COLOR_GUIDE, 1.1, true)
    canvas.drawLine(46, yMid, width - 38, yMid, COLOR_CENTER_GUIDE, 1.2, true)
    canvas.drawLine(46, yBottom, width - 38, yBottom, COLOR_GUIDE, 1.1, true)

    placed = norm.map((p) => {
      const sx = padX + ((p.u - minU) / spanU) * (width - padX * 2)
      if (p.role === 'station') {
        return { ...p, sx, sy: yMid, labelY: yMid + 13 }
      }
      const isUpper = /^s\d/i.test(p.id) ? true : /^x\d/i.test(p.id) ? false : p.v >= 0
      const isExt = p.role === 'known' || Boolean(p.isCandidateControl)
      const sy = isExt ? (isUpper ? yTop - 24 : yBottom + 24) : isUpper ? yTop : yBottom
      return {
        ...p,
        sx,
        sy,
        labelY: isUpper ? sy - 20 : sy + 13
      }
    })

    // De-overlap within upper / mid / lower rows
    for (const band of [
      placed.filter((p) => p.role === 'station').sort((a, b) => a.sx - b.sx),
      placed.filter((p) => p.role !== 'station' && p.sy < yMid).sort((a, b) => a.sx - b.sx),
      placed.filter((p) => p.role !== 'station' && p.sy > yMid).sort((a, b) => a.sx - b.sx)
    ]) {
      for (let i = 1; i < band.length; i += 1) {
        if (band[i]!.sx - band[i - 1]!.sx < 26) {
          band[i]!.sx = Math.min(width - 36, band[i - 1]!.sx + 26)
        }
      }
      band.forEach((pt, idx) => {
        if (pt.role === 'station') {
          pt.labelY = idx % 2 === 0 ? yMid + 13 : yMid - 19
        }
      })
    }
  } else {
    const minV = Math.min(...norm.map((p) => p.v))
    const maxV = Math.max(...norm.map((p) => p.v))
    const spanV = Math.max(1e-3, maxV - minV)
    const padY = 64
    const scale = Math.min((width - padX * 2) / spanU, (height - padY * 2) / spanV)
    const usedW = spanU * scale
    const usedH = spanV * scale
    const ox = (width - usedW) / 2
    const oy = (height - usedH) / 2
    placed = norm.map((p) => {
      const sx = ox + (p.u - minU) * scale
      const sy = height - (oy + (p.v - minV) * scale)
      return { ...p, sx, sy, labelY: sy < height / 2 ? sy - 19 : sy + 12 }
    })
  }

  const placedById = new Map(placed.map((p) => [p.id, p]))

  // Pick representative interior station for blue directional Bian-Jiao sight fan
  const orderedStationIds = placed
    .filter((p) => p.role === 'station')
    .sort((a, b) => a.sx - b.sx)
    .map((p) => p.id)
  const richStationIds = orderedStationIds.filter((id) => (targetsBySt.get(id)?.size ?? 0) >= 6)
  const fanPool = richStationIds.length > 0 ? richStationIds : orderedStationIds
  const exemplarStationId = isFreeStationCpiii ? (fanPool[Math.floor(fanPool.length / 2)] ?? null) : null

  // 1. Draw solid dark Bian-Jiao observation edges
  for (const e of uniqueEdges) {
    if (exemplarStationId && e.stationId === exemplarStationId) continue
    const a = placedById.get(e.from)
    const b = placedById.get(e.to)
    if (!a || !b) continue
    canvas.drawLine(a.sx, a.sy, b.sx, b.sy, COLOR_EDGE_DARK, 1.35)
  }

  // 2. Draw highlighted blue exemplar station directional sight rays (● ──▶ ○)
  if (exemplarStationId) {
    for (const e of uniqueEdges) {
      if (e.stationId !== exemplarStationId) continue
      const a = placedById.get(e.from)
      const b = placedById.get(e.to)
      if (!a || !b) continue
      canvas.drawLine(a.sx, a.sy, b.sx, b.sy, COLOR_EDGE_BLUE, 2.35)
      canvas.drawArrowHead(a.sx, a.sy, b.sx, b.sy, 8.5, COLOR_EDGE_BLUE)
    }
  }

  // 3. Draw symbols & point IDs
  for (const p of placed) {
    if (p.role === 'known') {
      canvas.fillTriangle(p.sx, p.sy - 9, p.sx + 8.5, p.sy + 6.5, p.sx - 8.5, p.sy + 6.5, COLOR_RED)
      canvas.drawAsciiText(p.id, p.sx, p.labelY, COLOR_RED, 1)
    } else if (p.role === 'station') {
      const isEx = p.id === exemplarStationId
      canvas.drawCircle(p.sx, p.sy, isEx ? 5.6 : 4.5, isEx ? COLOR_EDGE_BLUE : COLOR_INK, COLOR_WHITE, 1.4)
      canvas.drawAsciiText(p.id, p.sx, p.labelY, isEx ? COLOR_EDGE_BLUE : COLOR_MUTED, 1)
    } else if (p.isCandidateControl && isFreeStationCpiii) {
      canvas.fillTriangle(p.sx, p.sy - 8.5, p.sx + 8, p.sy + 6, p.sx - 8, p.sy + 6, COLOR_EMERALD)
      canvas.drawAsciiText(p.id, p.sx, p.labelY, COLOR_EMERALD, 1)
    } else {
      const rays = rayCountByPt.get(p.id)?.size ?? 0
      const under3 = isFreeStationCpiii && rays > 0 && rays < 3
      canvas.drawCircle(
        p.sx,
        p.sy,
        6.2,
        under3 ? COLOR_AMBER_FILL : COLOR_WHITE,
        under3 ? COLOR_AMBER : COLOR_INK,
        2.2
      )
      canvas.drawAsciiText(p.id, p.sx, p.labelY, under3 ? COLOR_AMBER : COLOR_INK, 1)
    }
  }

  // Top & bottom technical caption strip
  const headerCaption = isFreeStationCpiii
    ? `CPIII BIAN-JIAO NETWORK  |  STATIONS: ${stations.length}  |  POINTS (>=3 RAYS): ${qualifiedMin3RayCount}/${controlPts.length} (AVG ${meanRayCount.toFixed(1)})`
    : `CONTROL NETWORK TOPOLOGY  |  POINTS: ${points.length}  |  OBSERVATION EDGES: ${uniqueEdges.length}`
  canvas.drawAsciiText(headerCaption, width / 2, 26, COLOR_MUTED, 1)

  if (isFreeStationCpiii) {
    canvas.drawAsciiText(
      'LEGEND: O CPIII PRISM (>=3 RAYS)   * FREE STATION   ^ KNOWN/TIE CONTROL   --> SINGLE-STATION SIGHT FAN',
      width / 2,
      height - 30,
      COLOR_MUTED,
      1
    )
  }

  return {
    pngBytes: canvas.toPngBuffer(),
    width,
    height,
    isFreeStationCpiii,
    stationCount: stations.length,
    controlPointCount: controlPts.length,
    qualifiedMin3RayCount,
    transitionUnder3RayCount,
    meanRayCount
  }
}

export type RelativePrecisionPointSample = Readonly<{
  label: string
  mdpMm: number
  mdxMm: number
  mdyMm: number
}>

export type RenderedRelativePrecisionChart = Readonly<{
  pngBytes: Buffer
  width: number
  height: number
  sampleCount: number
  minMdpMm: number
  maxMdpMm: number
  meanMdpMm: number
  limitMm: number
  passed: boolean
}>

/**
 * Render Third Survey & Design Institute (`TSDI_HRSADJ`) style Adjacent Point Relative Position Precision Curve PNG.
 */
export function renderRelativePrecisionChartPng(params: Readonly<{
  samples: ReadonlyArray<RelativePrecisionPointSample>
  limitMm?: number
  standardLabel?: string
}>): RenderedRelativePrecisionChart {
  const width = 1400
  const height = 360
  const canvas = new BitmapCanvas(width, height, COLOR_WHITE)
  const limitMm = params.limitMm ?? 1.0
  const standardLabel = params.standardLabel ?? 'NORM LIMIT'
  const samples = params.samples

  canvas.drawLine(14, 14, width - 14, 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, 14, width - 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, height - 14, 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(14, height - 14, 14, 14, COLOR_BORDER, 1.4)

  if (samples.length === 0) {
    canvas.drawAsciiText('NO ADJACENT RELATIVE PRECISION SAMPLES', width / 2, height / 2 - 6, COLOR_MUTED, 2)
    return {
      pngBytes: canvas.toPngBuffer(),
      width,
      height,
      sampleCount: 0,
      minMdpMm: 0,
      maxMdpMm: 0,
      meanMdpMm: 0,
      limitMm,
      passed: true
    }
  }

  const mdps = samples.map((s) => s.mdpMm)
  const minMdpMm = Math.min(...mdps)
  const maxMdpMm = Math.max(...mdps)
  const meanMdpMm = mdps.reduce((a, b) => a + b, 0) / mdps.length
  const yMax = Math.max(limitMm * 1.35, maxMdpMm * 1.2, 0.5)

  const padL = 82
  const padR = 46
  const padT = 52
  const padB = 58
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const yToPx = (val: number) => padT + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH
  const xToPx = (idx: number) =>
    samples.length === 1 ? padL + plotW / 2 : padL + (idx / (samples.length - 1)) * plotW

  // Horizontal grid lines
  for (let step = 0; step <= 4; step += 1) {
    const v = (yMax * step) / 4
    const py = yToPx(v)
    canvas.drawLine(padL, py, padL + plotW, py, COLOR_GUIDE, 1.0)
    canvas.drawAsciiText(v.toFixed(2), padL - 28, py - 3, COLOR_MUTED, 1)
  }
  canvas.drawLine(padL, padT, padL, padT + plotH, COLOR_CENTER_GUIDE, 1.4)
  canvas.drawLine(padL, padT + plotH, padL + plotW, padT + plotH, COLOR_CENTER_GUIDE, 1.4)

  // Dashed red normative limit line (e.g. 1.00 mm)
  const limitY = yToPx(limitMm)
  canvas.drawLine(padL, limitY, padL + plotW, limitY, COLOR_RED, 1.8, true)
  canvas.drawAsciiText(`LIMIT ${limitMm.toFixed(2)}MM`, padL + plotW - 60, limitY - 11, COLOR_RED, 1)

  // Plot M_dx (emerald) and M_dp (royal blue) curves
  for (let i = 1; i < samples.length; i += 1) {
    const x0 = xToPx(i - 1)
    const x1 = xToPx(i)
    canvas.drawLine(x0, yToPx(samples[i - 1]!.mdxMm), x1, yToPx(samples[i]!.mdxMm), COLOR_EMERALD, 1.4)
    canvas.drawLine(x0, yToPx(samples[i - 1]!.mdpMm), x1, yToPx(samples[i]!.mdpMm), COLOR_EDGE_BLUE, 2.2)
  }

  const labelStep = Math.max(1, Math.ceil(samples.length / 14))
  samples.forEach((s, i) => {
    const px = xToPx(i)
    const py = yToPx(s.mdpMm)
    const over = s.mdpMm > limitMm
    canvas.drawCircle(px, py, 3.5, over ? COLOR_RED : COLOR_EDGE_BLUE, COLOR_WHITE, 1.2)
    if (i % labelStep === 0 || i === samples.length - 1) {
      canvas.drawAsciiText(s.label.slice(0, 12), px, padT + plotH + 12, COLOR_MUTED, 1)
    }
  })

  canvas.drawAsciiText(
    `ADJACENT RELATIVE PRECISION PROFILE  |  PAIRS: ${samples.length}  |  MIN: ${minMdpMm.toFixed(2)}MM  MAX: ${maxMdpMm.toFixed(2)}MM  AVG: ${meanMdpMm.toFixed(2)}MM`,
    width / 2,
    24,
    COLOR_INK,
    1
  )
  canvas.drawAsciiText(
    `LEGEND:  BLUE = ADJACENT RELATIVE ERROR MDP(MM)    GREEN = COMPONENT MDX(MM)    RED DASH = ${standardLabel}`,
    width / 2,
    height - 28,
    COLOR_MUTED,
    1
  )

  return {
    pngBytes: canvas.toPngBuffer(),
    width,
    height,
    sampleCount: samples.length,
    minMdpMm,
    maxMdpMm,
    meanMdpMm,
    limitMm,
    passed: maxMdpMm <= limitMm
  }
}

export type RenderedLevelingLoopDiagram = Readonly<{
  pngBytes: Buffer
  width: number
  height: number
  pointCount: number
  benchmarkCount: number
  closureCount: number
  maxAbsClosureMm: number
}>

/**
 * Render Rectangular Closed-Loop Leveling Network & Loop Closure Schematic PNG
 * (supports HSR CPIII rectangular leveling loops as well as general leveling routes).
 */
export function renderHsrLevelingLoopPng(params: Readonly<{
  points: ReadonlyArray<{ id: string; isFixed: boolean; height: number; mhMm: number }>
  observations: ReadonlyArray<{ from: string; to: string; residualMm?: number; routeLengthKm: number }>
  closures?: ReadonlyArray<{ label: string; closureMm: number; limitMm: number; passed: boolean }>
  isHsrCpiii?: boolean
}>): RenderedLevelingLoopDiagram {
  const width = 1400
  const height = 360
  const canvas = new BitmapCanvas(width, height, COLOR_WHITE)
  const { points, observations } = params
  const closures = params.closures ?? []
  const isHsr = params.isHsrCpiii !== false

  canvas.drawLine(14, 14, width - 14, 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, 14, width - 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, height - 14, 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(14, height - 14, 14, 14, COLOR_BORDER, 1.4)

  const benchmarkCount = points.filter((p) => p.isFixed).length
  const maxAbsClosureMm =
    closures.length > 0 ? Math.max(...closures.map((c) => Math.abs(c.closureMm))) : 0

  if (points.length === 0) {
    canvas.drawAsciiText('NO LEVELING NETWORK POINTS', width / 2, height / 2 - 6, COLOR_MUTED, 2)
    return {
      pngBytes: canvas.toPngBuffer(),
      width,
      height,
      pointCount: 0,
      benchmarkCount: 0,
      closureCount: 0,
      maxAbsClosureMm: 0
    }
  }

  // Partition points into upper track / lower track / benchmarks for rectangular loop layout
  const upperPts: typeof points[number][] = []
  const lowerPts: typeof points[number][] = []
  const bmPts: typeof points[number][] = []
  points.forEach((pt, idx) => {
    if (pt.isFixed) {
      bmPts.push(pt)
    } else if (/^s\d/i.test(pt.id) || (/\d+$/.test(pt.id) && Number(pt.id.slice(-1)) % 2 === 1)) {
      upperPts.push(pt)
    } else if (/^x\d/i.test(pt.id) || (/\d+$/.test(pt.id) && Number(pt.id.slice(-1)) % 2 === 0)) {
      lowerPts.push(pt)
    } else if (idx % 2 === 0) {
      upperPts.push(pt)
    } else {
      lowerPts.push(pt)
    }
  })

  const padX = 90
  const yTop = 112
  const yBot = 248
  const yBm = 64
  const coordById = new Map<string, { x: number; y: number; isFixed: boolean }>()

  const placeRow = (row: typeof points[number][], y: number): void => {
    if (row.length === 0) return
    row.forEach((pt, idx) => {
      const x = row.length === 1 ? width / 2 : padX + (idx / (row.length - 1)) * (width - padX * 2)
      coordById.set(pt.id, { x, y, isFixed: pt.isFixed })
    })
  }
  placeRow(upperPts, yTop)
  placeRow(lowerPts, yBot)
  placeRow(bmPts, yBm)

  canvas.drawLine(50, yTop, width - 50, yTop, COLOR_GUIDE, 1.0, true)
  canvas.drawLine(50, yBot, width - 50, yBot, COLOR_GUIDE, 1.0, true)

  // Draw leveling route edges
  for (const obs of observations) {
    const a = coordById.get(obs.from)
    const b = coordById.get(obs.to)
    if (!a || !b) continue
    const isCrossTie = Math.abs(a.y - b.y) > 40
    const isBmLink = a.isFixed || b.isFixed
    canvas.drawLine(
      a.x,
      a.y,
      b.x,
      b.y,
      isBmLink ? COLOR_RED : isCrossTie ? COLOR_EDGE_BLUE : COLOR_EMERALD,
      isBmLink ? 2.0 : isCrossTie ? 1.6 : 2.1,
      isBmLink
    )
  }

  // Draw nodes & labels
  const labelStride = Math.max(1, Math.ceil(Math.max(upperPts.length, lowerPts.length) / 14))
  let upperIdx = 0
  let lowerIdx = 0
  for (const pt of points) {
    const pos = coordById.get(pt.id)
    if (!pos) continue
    if (pt.isFixed) {
      canvas.fillTriangle(pos.x, pos.y - 8, pos.x + 8, pos.y + 6, pos.x - 8, pos.y + 6, COLOR_RED)
      canvas.drawAsciiText(pt.id.slice(0, 12), pos.x, pos.y - 20, COLOR_RED, 1)
    } else {
      const isUpper = pos.y < (yTop + yBot) / 2
      const rowIdx = isUpper ? upperIdx++ : lowerIdx++
      canvas.drawCircle(pos.x, pos.y, 5.2, COLOR_WHITE, COLOR_INK, 1.8)
      if (rowIdx % labelStride === 0) {
        canvas.drawAsciiText(pt.id.slice(0, 10), pos.x, isUpper ? pos.y - 18 : pos.y + 12, COLOR_INK, 1)
      }
    }
  }

  canvas.drawAsciiText(
    `${isHsr ? 'CPIII RECTANGULAR LEVELING LOOP' : 'LEVELING CONTROL NETWORK'}  |  POINTS: ${points.length}  BENCHMARKS: ${benchmarkCount}  CLOSURES: ${closures.length}  MAX |FH|: ${maxAbsClosureMm.toFixed(2)}MM`,
    width / 2,
    24,
    COLOR_INK,
    1
  )
  canvas.drawAsciiText(
    'LEGEND:  ^ KNOWN BENCHMARK    O LEVELING POINT    GREEN = LONGITUDINAL ROUTE    BLUE = CROSS-TIE    RED DASH = BM TIE',
    width / 2,
    height - 28,
    COLOR_MUTED,
    1
  )

  return {
    pngBytes: canvas.toPngBuffer(),
    width,
    height,
    pointCount: points.length,
    benchmarkCount,
    closureCount: closures.length,
    maxAbsClosureMm
  }
}

export type MonitoringTrendChartPanelInput = Readonly<{
  item: string
  unit: string
  threshold?: number
  series: ReadonlyArray<Readonly<{
    point: string
    samples: ReadonlyArray<Readonly<{ label: string; instant: number; value: number }>>
  }>>
}>

export type RenderedMonitoringTrendChartPng = Readonly<{
  pngBytes: Buffer
  width: number
  height: number
  seriesCount: number
  sampleCount: number
}>

const TREND_SERIES_COLORS: ReadonlyArray<Rgba> = [
  [37, 99, 235, 255],
  [220, 38, 38, 255],
  [22, 163, 74, 255],
  [202, 138, 4, 255],
  [147, 51, 234, 255],
  [8, 145, 178, 255],
  [225, 29, 72, 255],
  [101, 163, 13, 255],
  [234, 88, 12, 255],
  [2, 132, 199, 255]
]

/**
 * Pure-TypeScript Monitoring Deformation Time-Series Trend Chart PNG Renderer.
 * Embedded directly into DOCX and PDF engineering deliverables without external runtime deps.
 */
export function renderMonitoringTrendChartPng(
  panel: MonitoringTrendChartPanelInput
): RenderedMonitoringTrendChartPng {
  const width = 1200
  const height = 420
  const canvas = new BitmapCanvas(width, height, COLOR_WHITE)

  canvas.drawLine(14, 14, width - 14, 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, 14, width - 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(width - 14, height - 14, 14, height - 14, COLOR_BORDER, 1.4)
  canvas.drawLine(14, height - 14, 14, 14, COLOR_BORDER, 1.4)

  const displayed = panel.series.slice(0, 10)
  const allSamples = displayed.flatMap((s) => s.samples)
  if (allSamples.length === 0) {
    canvas.drawAsciiText('NO MONITORING TREND SAMPLES', width / 2, height / 2 - 6, COLOR_MUTED, 2)
    return { pngBytes: canvas.toPngBuffer(), width, height, seriesCount: 0, sampleCount: 0 }
  }

  let minT = Infinity
  let maxT = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (const s of allSamples) {
    if (s.instant < minT) minT = s.instant
    if (s.instant > maxT) maxT = s.instant
    if (s.value < minV) minV = s.value
    if (s.value > maxV) maxV = s.value
  }
  if (panel.threshold !== undefined && Number.isFinite(panel.threshold) && panel.threshold > 0) {
    if (maxV >= 0) maxV = Math.max(maxV, panel.threshold)
    if (minV < 0) minV = Math.min(minV, -panel.threshold)
  }
  const spanV = maxV - minV
  const padV = spanV > 1e-6 ? spanV * 0.14 : Math.max(1, Math.abs(maxV) * 0.2)
  const yMin = minV - padV
  const yMax = maxV + padV
  const tSpan = Math.max(1, maxT - minT)

  const padL = 86
  const padR = 36
  const padT = 56
  const padB = 74
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const xOf = (t: number) =>
    maxT === minT ? padL + plotW / 2 : padL + ((t - minT) / tSpan) * plotW
  const yOf = (v: number) =>
    padT + plotH - ((v - yMin) / Math.max(1e-9, yMax - yMin)) * plotH

  // Horizontal grid + Y labels
  for (let step = 0; step <= 4; step += 1) {
    const val = yMin + ((yMax - yMin) * step) / 4
    const py = yOf(val)
    canvas.drawLine(padL, py, padL + plotW, py, COLOR_GUIDE, 1.0)
    canvas.drawAsciiText(val.toFixed(2), padL - 36, py - 3, COLOR_MUTED, 1)
  }
  // Zero baseline when 0 is within range
  if (yMin < 0 && yMax > 0) {
    canvas.drawLine(padL, yOf(0), padL + plotW, yOf(0), COLOR_CENTER_GUIDE, 1.3)
  }
  canvas.drawLine(padL, padT, padL, padT + plotH, COLOR_CENTER_GUIDE, 1.5)
  canvas.drawLine(padL, padT + plotH, padL + plotW, padT + plotH, COLOR_CENTER_GUIDE, 1.5)

  // Threshold dashed red lines
  if (panel.threshold !== undefined && Number.isFinite(panel.threshold) && panel.threshold > 0) {
    for (const bound of [panel.threshold, -panel.threshold]) {
      if (bound >= yMin && bound <= yMax) {
        const py = yOf(bound)
        canvas.drawLine(padL, py, padL + plotW, py, COLOR_RED, 1.6, true)
        canvas.drawAsciiText(`LIMIT ${bound > 0 ? '+' : ''}${bound.toFixed(1)}`, padL + plotW - 58, py - 11, COLOR_RED, 1)
      }
    }
  }

  // Plot each point's time-series polyline & markers
  displayed.forEach((series, idx) => {
    const color = TREND_SERIES_COLORS[idx % TREND_SERIES_COLORS.length]!
    for (let i = 1; i < series.samples.length; i += 1) {
      const a = series.samples[i - 1]!
      const b = series.samples[i]!
      canvas.drawLine(xOf(a.instant), yOf(a.value), xOf(b.instant), yOf(b.value), color, 2.2)
    }
    for (const s of series.samples) {
      canvas.drawCircle(xOf(s.instant), yOf(s.value), 3.6, COLOR_WHITE, color, 1.8)
    }
  })

  // X-axis epoch labels (start / mid / end)
  const firstLabel = allSamples.reduce((a, b) => (a.instant <= b.instant ? a : b)).label.slice(0, 10)
  const lastLabel = allSamples.reduce((a, b) => (a.instant >= b.instant ? a : b)).label.slice(0, 10)
  canvas.drawAsciiText(firstLabel, padL + 36, padT + plotH + 14, COLOR_MUTED, 1)
  if (lastLabel !== firstLabel) {
    canvas.drawAsciiText(lastLabel, padL + plotW - 36, padT + plotH + 14, COLOR_MUTED, 1)
  }

  // Title & legend
  canvas.drawAsciiText(
    `MONITORING TREND (${panel.unit.toUpperCase()})  |  SERIES: ${displayed.length}/${panel.series.length}  SAMPLES: ${allSamples.length}`,
    width / 2,
    26,
    COLOR_INK,
    1
  )
  const legendStartX = padL
  const legendY = height - 28
  const slotW = Math.min(110, Math.floor(plotW / Math.max(1, displayed.length)))
  displayed.forEach((series, idx) => {
    const color = TREND_SERIES_COLORS[idx % TREND_SERIES_COLORS.length]!
    const lx = legendStartX + idx * slotW
    canvas.drawLine(lx, legendY, lx + 14, legendY, color, 2.4)
    canvas.drawAsciiText(series.point.slice(0, 10), lx + 52, legendY - 3, COLOR_INK, 1)
  })

  return {
    pngBytes: canvas.toPngBuffer(),
    width,
    height,
    seriesCount: displayed.length,
    sampleCount: allSamples.length
  }
}

