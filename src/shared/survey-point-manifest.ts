import type { DesignDocumentV1, DesignElement, DesignPage } from './design-document'
import {
  SURVEY_DESIGN_SYMBOLS,
  canvasPointToSurveyCoords,
  type EngineeringScaleDenominator,
  type SurveyDesignSymbolId
} from './survey-design-symbols'

// ---------------------------------------------------------------------------
// Schema & Types
// ---------------------------------------------------------------------------

export const SURVEY_POINT_MANIFEST_SCHEMA_VERSION = 1 as const

export type SurveyPointManifestEntry = {
  pointId: string
  category: string
  label?: string
  sectionMileage?: string
  north?: number
  east?: number
  elevation?: number
  layer?: string
  pageIndex: number
  elementId: string
}

export type SurveyPointManifestV1 = {
  schemaVersion: 1
  sourceDesignDocumentId: string
  sourceFigurePath: string
  generatedAt: string
  sha256: string
  points: SurveyPointManifestEntry[]
  countByCategory: Record<string, number>
}

export type ExtractSurveyPointManifestOptions = {
  sourceFigurePath?: string
  pageIndex?: number
  pageId?: string
  generatedAt?: string
  scaleDenominator?: EngineeringScaleDenominator
  coordOrigin?: { northM?: number; eastM?: number }
}

export type DesignFigureManifestMarker = {
  kind: 'design-figure' | 'railwise-design-ref'
  rawMarker: string
  docId?: string
  page?: string
  figurePath?: string
  manifestPath?: string
  sha256?: string
  pointCount?: number
  /** True when manifest=... was explicitly embedded in the comment marker. */
  hasExplicitManifest: boolean
  /** 1-based line number in the Markdown document. */
  line: number
}

export type CategoryCountMismatch = {
  category: string
  drawingCount: number
  textCount: number
  delta: number
}

export type SurveyManifestReconciliationResult = {
  ok: boolean
  matchedPoints: string[]
  missingInText: string[]
  extraInText: string[]
  categoryCountMismatches: CategoryCountMismatch[]
  drawingCountByCategory: Record<string, number>
  textCountByCategory: Record<string, number>
  summary: {
    totalDrawingPoints: number
    totalTextPoints: number
    matchedCount: number
    missingInTextCount: number
    extraInTextCount: number
    categoryMismatchCount: number
    message: string
  }
}

export type InitialMonitoringLedgerRecord = {
  pointId: string
  point: string
  category: string
  monitoringItem: string
  monitoringItemName: string
  unit: string
  status: 'planned'
  initialValue: number | null
  label?: string
  sectionMileage?: string
  north?: number
  east?: number
  elevation?: number
  layer?: string
  sourceDesignDocumentId: string
  sourceFigurePath: string
  sourceElementId: string
  sourcePageIndex: number
  manifestSha256: string
}

// ---------------------------------------------------------------------------
// Pure FIPS 180-4 SHA-256 (environment-agnostic: works in browser & Node)
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const highBits = Math.floor(bitLen / 0x100000000)
  const lowBits = bitLen >>> 0
  view.setUint32(paddedLen - 8, highBits, false)
  view.setUint32(paddedLen - 4, lowBits, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('')
}

// ---------------------------------------------------------------------------
// Survey Symbol & Category Metadata
// ---------------------------------------------------------------------------

const NON_POINT_SURVEY_SYMBOLS = new Set<SurveyDesignSymbolId>([
  'shield-tunnel-section',
  'box-station-section',
  'viaduct-pier-section',
  'deep-pit-section',
  'north-arrow',
  'scale-bar',
  'title-block'
])

const POINT_SYMBOL_MAP = new Map<string, { code: string; nameZh: string; categoryGroup: string }>()
for (const sym of SURVEY_DESIGN_SYMBOLS) {
  if (NON_POINT_SURVEY_SYMBOLS.has(sym.id)) continue
  POINT_SYMBOL_MAP.set(sym.id, {
    code: sym.code,
    nameZh: sym.nameZh,
    categoryGroup: sym.category
  })
}

const CATEGORY_META: Record<string, { monitoringItemName: string; unit: string; defaultLayer: string }> = {
  CP0: { monitoringItemName: 'CP0/GNSS 卫星控制点', unit: 'mm', defaultLayer: 'CONTROL_CP0' },
  CPI: { monitoringItemName: 'CPI 基础平面控制点', unit: 'mm', defaultLayer: 'CONTROL_CPI' },
  CPII: { monitoringItemName: 'CPII 精密导线控制点', unit: 'mm', defaultLayer: 'CONTROL_CPII' },
  CPIII: { monitoringItemName: 'CPIII 轨道控制网棱镜点', unit: 'mm', defaultLayer: 'CONTROL_CPIII' },
  BM: { monitoringItemName: '水准基点 BM', unit: 'mm', defaultLayer: 'CONTROL_BM' },
  TS: { monitoringItemName: '全站仪设站点', unit: 'mm', defaultLayer: 'SURVEY_STATION' },
  GY: { monitoringItemName: '陀螺定向边', unit: '″', defaultLayer: 'CONTROL_GYRO' },
  CJ: { monitoringItemName: '竖向沉降监测', unit: 'mm', defaultLayer: 'MON_SETTLEMENT' },
  WY: { monitoringItemName: '水平位移监测', unit: 'mm', defaultLayer: 'MON_HORIZONTAL' },
  SL: { monitoringItemName: '净空收敛监测', unit: 'mm', defaultLayer: 'MON_CONVERGENCE' },
  JL: { monitoringItemName: '静力水准沉降监测', unit: 'mm', defaultLayer: 'MON_STATIC_LEVEL' },
  CX: { monitoringItemName: '深层水平位移（测斜）', unit: 'mm', defaultLayer: 'MON_INCLINOMETER' },
  ZL: { monitoringItemName: '支撑轴力监测', unit: 'kN', defaultLayer: 'MON_AXIAL_FORCE' },
  SW: { monitoringItemName: '地下水位监测', unit: 'm', defaultLayer: 'MON_WATER_LEVEL' },
  LF: { monitoringItemName: '结构裂缝监测', unit: 'mm', defaultLayer: 'MON_CRACK' }
}

const KNOWN_POINT_PREFIXES = [
  'CPIII', 'CPII', 'CPI', 'CP0', 'BM', 'TS', 'GY',
  'CJ', 'WY', 'SL', 'JL', 'CX', 'ZL', 'SW', 'LF',
  'DBC', 'QSC', 'JCD', 'WYD', 'CJD', 'SJC',
  'GD', 'DC', 'GG', 'YJ', 'QS', 'SP', 'DB', 'JC', 'JZ', 'ZCL'
] as const

const LEGEND_NAME_RE = /^(?:图例|legend|example|示意图例)[-_\s:：]/i
const NON_POINT_DECORATION_NAME_RE = /^(?:净空收敛测线符号|指北针|比例尺|工程图签框|外图框|内图框)$/
const EXPLICIT_POINT_TAG_NAME_RE = /^(?:survey[-_:]?point|monitoring[-_:]?point|point|测点|点位|控制点|基准点)[-_\s:：]+(.+)$/i
const POINT_LABEL_PREFIX_RE = /^(?:点位标注|测点标注|点号|测点|点位)[-_\s:：]+(.+)$/
const MILEAGE_RE = /\b((?:[YZ]DK|DK|YK|ZK|CK|AK|BK|K)\d+\+\d+(?:\.\d+)?)\b/i
const POINT_ID_TOKEN_RE = /\b([A-Z]{1,5}\d{0,2}(?:[-_](?:[A-Z0-9]{1,6})|\d{1,4}))\b/

function inferCategoryFromPrefix(pointId: string): string | null {
  const upper = pointId.trim().toUpperCase()
  if (/^CPIII\b|^CPIII[-_\d]/.test(upper)) return 'CPIII'
  if (/^CPII\b|^CPII[-_\d]/.test(upper)) return 'CPII'
  if (/^CPI\b|^CPI[-_\d]/.test(upper)) return 'CPI'
  if (/^CP0\b|^CP0[-_\d]/.test(upper)) return 'CP0'
  if (/^BM[-_\d]/.test(upper)) return 'BM'
  if (/^TS[-_\d]/.test(upper)) return 'TS'
  if (/^GY[-_\d]/.test(upper)) return 'GY'
  if (/^(?:CJ|DBC|GD|DC|GG|SJC|CJD|DB)[-_\d]/.test(upper)) return 'CJ'
  if (/^(?:WY|QS|QSC|SP|WYD)[-_\d]/.test(upper)) return 'WY'
  if (/^SL[-_\dA-Z]/.test(upper)) return 'SL'
  if (/^JL[-_\d]/.test(upper)) return 'JL'
  if (/^CX[-_\d]/.test(upper)) return 'CX'
  if (/^(?:ZL|ZCL)[-_\d]/.test(upper)) return 'ZL'
  if (/^SW[-_\d]/.test(upper)) return 'SW'
  if (/^LF[-_\d]/.test(upper)) return 'LF'
  return null
}

function inferCategoryFromItemName(name: string): string | null {
  const s = name.trim()
  if (!s) return null
  if (/静力水准/.test(s)) return 'JL'
  if (/测斜|深层水平/.test(s)) return 'CX'
  if (/轴力/.test(s)) return 'ZL'
  if (/水位/.test(s)) return 'SW'
  if (/裂缝/.test(s)) return 'LF'
  if (/收敛/.test(s)) return 'SL'
  if (/水平位移/.test(s)) return 'WY'
  if (/沉降|竖向位移|道床|拱顶|轨面/.test(s)) return 'CJ'
  if (/水准基点|\bBM\b/i.test(s)) return 'BM'
  if (/CPIII|轨道控制网/i.test(s)) return 'CPIII'
  if (/CPII|精密导线/i.test(s)) return 'CPII'
  if (/CPI|基础平面|三角控制/i.test(s)) return 'CPI'
  if (/CP0|卫星控制|框架控制/i.test(s)) return 'CP0'
  if (/全站仪|设站点/.test(s)) return 'TS'
  if (/陀螺/.test(s)) return 'GY'
  return null
}

function parseSurveySymbolId(element: DesignElement): SurveyDesignSymbolId | null {
  const rawPreset = typeof element.presetName === 'string' ? element.presetName.trim() : ''
  if (rawPreset) {
    const match = rawPreset.match(/^survey[:/-]([a-z0-9-]+)$/i)
    if (match?.[1]) {
      const id = match[1].toLowerCase() as SurveyDesignSymbolId
      if (POINT_SYMBOL_MAP.has(id)) return id
      if (NON_POINT_SURVEY_SYMBOLS.has(id)) return null
    }
  }
  const rawName = typeof element.name === 'string' ? element.name.trim() : ''
  const nameSym = rawName.match(/^survey[:/-]([a-z0-9-]+)(?:\s|$|:)/i)
  if (nameSym?.[1]) {
    const id = nameSym[1].toLowerCase() as SurveyDesignSymbolId
    if (POINT_SYMBOL_MAP.has(id)) return id
  }
  return null
}

type StructuredElementPointMeta = {
  pointId?: string
  category?: string
  label?: string
  sectionMileage?: string
  north?: number
  east?: number
  elevation?: number
  layer?: string
}

function readStructuredElementPointMeta(element: DesignElement): StructuredElementPointMeta | null {
  const raw = element as DesignElement & Record<string, unknown>
  const nested =
    raw.surveyPoint && typeof raw.surveyPoint === 'object' && !Array.isArray(raw.surveyPoint)
      ? (raw.surveyPoint as Record<string, unknown>)
      : raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
        ? (raw.metadata as Record<string, unknown>)
        : null
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((item): item is string => typeof item === 'string')
    : []
  const hasPointTag = tags.some((tag) => /^(?:survey[-_:]?point|monitoring[-_:]?point|control[-_:]?point)$/i.test(tag.trim()))
  const layerField = typeof raw.layer === 'string' && raw.layer.trim() ? raw.layer.trim() : undefined

  if (!nested && !hasPointTag) return null
  const meta: StructuredElementPointMeta = {}
  if (nested) {
    if (typeof nested.pointId === 'string' && nested.pointId.trim()) meta.pointId = nested.pointId.trim()
    else if (typeof nested.code === 'string' && nested.code.trim()) meta.pointId = nested.code.trim()
    if (typeof nested.category === 'string' && nested.category.trim()) meta.category = nested.category.trim().toUpperCase()
    if (typeof nested.label === 'string' && nested.label.trim()) meta.label = nested.label.trim()
    if (typeof nested.sectionMileage === 'string' && nested.sectionMileage.trim()) {
      meta.sectionMileage = nested.sectionMileage.trim()
    } else if (typeof nested.mileage === 'string' && nested.mileage.trim()) {
      meta.sectionMileage = nested.mileage.trim()
    }
    if (typeof nested.north === 'number' && Number.isFinite(nested.north)) meta.north = nested.north
    if (typeof nested.east === 'number' && Number.isFinite(nested.east)) meta.east = nested.east
    if (typeof nested.elevation === 'number' && Number.isFinite(nested.elevation)) meta.elevation = nested.elevation
    if (typeof nested.layer === 'string' && nested.layer.trim()) meta.layer = nested.layer.trim()
  }
  if (!meta.layer && layerField) meta.layer = layerField
  return meta
}

function parseCoordinatesAndMileageFromText(text: string): {
  sectionMileage?: string
  north?: number
  east?: number
  elevation?: number
} {
  const out: { sectionMileage?: string; north?: number; east?: number; elevation?: number } = {}
  const mileage = text.match(MILEAGE_RE)
  if (mileage?.[1]) out.sectionMileage = mileage[1].toUpperCase()

  const northMatch = text.match(/(?:^|[\s,(（;；])(?:N|North|X)\s*[:=]\s*([+-]?\d+(?:\.\d+)?)/i)
  if (northMatch?.[1]) {
    const val = Number(northMatch[1])
    if (Number.isFinite(val)) out.north = val
  }
  const eastMatch = text.match(/(?:^|[\s,(（;；])(?:E|East|Y)\s*[:=]\s*([+-]?\d+(?:\.\d+)?)/i)
  if (eastMatch?.[1]) {
    const val = Number(eastMatch[1])
    if (Number.isFinite(val)) out.east = val
  }
  const elevMatch = text.match(/(?:^|[\s,(（;；])(?:H|Elev|Elevation|Z)\s*[:=]\s*([+-]?\d+(?:\.\d+)?)/i)
  if (elevMatch?.[1]) {
    const val = Number(elevMatch[1])
    if (Number.isFinite(val)) out.elevation = val
  }
  return out
}

function extractPointIdFromLabel(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Handle "GD-01 拱顶沉降" -> "GD-01" or "陀螺定向边 CPI-01-CPI-02" -> "GY-CPI-01-CPI-02"
  const firstToken = trimmed.split(/[\s,，(（]/)[0]?.trim() ?? ''
  if (
    /^[A-Za-z]{1,6}\d{0,2}(?:[-_][A-Za-z0-9]{1,8}|\d{1,4})$/.test(firstToken) &&
    !MILEAGE_RE.test(firstToken)
  ) {
    return firstToken.toUpperCase()
  }
  const tokenMatch = trimmed.match(POINT_ID_TOKEN_RE)
  if (tokenMatch?.[1] && !MILEAGE_RE.test(tokenMatch[1])) {
    return tokenMatch[1].toUpperCase()
  }
  return null
}

function elementCenter(el: DesignElement): { cx: number; cy: number } {
  return { cx: el.x + el.w / 2, cy: el.y + el.h / 2 }
}

function findCompanionLabel(
  symbolEl: DesignElement,
  pageTextElements: readonly DesignElement[],
  usedTextIds: ReadonlySet<string>,
  candidatePointId: string | null
): DesignElement | null {
  const { cx, cy } = elementCenter(symbolEl)
  // First check exact companion label naming conventions used by schematic generators
  if (candidatePointId) {
    const upperId = candidatePointId.toUpperCase()
    for (const textEl of pageTextElements) {
      if (usedTextIds.has(textEl.id)) continue
      const labelName = (textEl.name ?? '').trim()
      const labelMatch = labelName.match(POINT_LABEL_PREFIX_RE)
      if (labelMatch?.[1] && labelMatch[1].trim().toUpperCase() === upperId) {
        return textEl
      }
      const txt = (textEl.text ?? '').trim()
      const extracted = extractPointIdFromLabel(txt)
      if (extracted && extracted === upperId) {
        const tc = elementCenter(textEl)
        if (Math.hypot(tc.cx - cx, tc.cy - cy) <= 280) {
          return textEl
        }
      }
    }
  }
  // Fallback: nearest short text element within 120px carrying a point ID token
  let best: { el: DesignElement; dist: number } | null = null
  for (const textEl of pageTextElements) {
    if (usedTextIds.has(textEl.id)) continue
    const txt = (textEl.text ?? '').trim()
    if (!txt || txt.length > 80) continue
    if (!extractPointIdFromLabel(txt)) continue
    const tc = elementCenter(textEl)
    const dist = Math.hypot(tc.cx - cx, tc.cy - cy)
    if (dist <= 120 && (!best || dist < best.dist)) {
      best = { el: textEl, dist }
    }
  }
  return best?.el ?? null
}

function canonicalManifestContentForDigest(manifest: {
  schemaVersion: 1
  sourceDesignDocumentId: string
  sourceFigurePath: string
  points: readonly SurveyPointManifestEntry[]
  countByCategory: Record<string, number>
}): string {
  const sortedCountEntries = Object.keys(manifest.countByCategory)
    .sort()
    .map((key) => [key, manifest.countByCategory[key]])
  return JSON.stringify({
    schemaVersion: manifest.schemaVersion,
    sourceDesignDocumentId: manifest.sourceDesignDocumentId,
    sourceFigurePath: manifest.sourceFigurePath,
    points: manifest.points,
    countByCategory: Object.fromEntries(sortedCountEntries)
  })
}

export function computeSurveyPointManifestSha256(
  manifest: Pick<
    SurveyPointManifestV1,
    'schemaVersion' | 'sourceDesignDocumentId' | 'sourceFigurePath' | 'points' | 'countByCategory'
  >
): string {
  return sha256Hex(canonicalManifestContentForDigest(manifest))
}

function comparePointsDeterministically(a: SurveyPointManifestEntry, b: SurveyPointManifestEntry): number {
  if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex
  if (a.category !== b.category) return a.category < b.category ? -1 : 1
  if (a.pointId !== b.pointId) return a.pointId.localeCompare(b.pointId, 'en', { numeric: true })
  return a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0
}

/**
 * Deterministically extracts all placed surveying/monitoring symbols and tagged
 * point annotations from a Design document, producing a SHA-256 content-hashed
 * SurveyPointManifestV1.
 */
export function extractSurveyPointManifest(
  doc: DesignDocumentV1,
  options: ExtractSurveyPointManifestOptions = {}
): SurveyPointManifestV1 {
  const sourceFigurePath = (options.sourceFigurePath ?? '').trim()
  const generatedAt = options.generatedAt ?? new Date().toISOString()

  const pagesToScan: Array<{ page: DesignPage; pageIndex: number }> = []
  doc.pages.forEach((page, pageIndex) => {
    if (options.pageId !== undefined && page.id !== options.pageId) return
    if (options.pageIndex !== undefined && pageIndex !== options.pageIndex) return
    pagesToScan.push({ page, pageIndex })
  })

  const entries: SurveyPointManifestEntry[] = []
  const autoSeqByCategory = new Map<string, number>()
  const nextAutoPointId = (category: string): string => {
    const seq = (autoSeqByCategory.get(category) ?? 0) + 1
    autoSeqByCategory.set(category, seq)
    return `${category}-${String(seq).padStart(2, '0')}`
  }

  for (const { page, pageIndex } of pagesToScan) {
    const visibleElements = page.elements.filter((el) => !el.hidden)
    const textElements = visibleElements.filter((el) => el.type === 'text')
    const usedTextIds = new Set<string>()
    const extractedPointIdsOnPage = new Set<string>()

    // Pass 1: Extract standard survey-* / survey:* placed point symbols
    for (const el of visibleElements) {
      const symbolId = parseSurveySymbolId(el)
      if (!symbolId) continue
      const name = (el.name ?? '').trim()
      if (LEGEND_NAME_RE.test(name) || NON_POINT_DECORATION_NAME_RE.test(name)) continue
      const symInfo = POINT_SYMBOL_MAP.get(symbolId)!
      const structured = readStructuredElementPointMeta(el)
      const category = structured?.category || symInfo.code
      let pointId = structured?.pointId || extractPointIdFromLabel(name)
      const companion = findCompanionLabel(el, textElements, usedTextIds, pointId)
      if (companion) {
        usedTextIds.add(companion.id)
        if (!pointId && companion.text) {
          pointId = extractPointIdFromLabel(companion.text)
        }
      }
      if (!pointId) {
        pointId = nextAutoPointId(category)
      }
      const combinedText = [name, companion?.text ?? '', structured?.label ?? ''].filter(Boolean).join(' ')
      const parsedCoords = parseCoordinatesAndMileageFromText(combinedText)

      let north = structured?.north ?? parsedCoords.north
      let east = structured?.east ?? parsedCoords.east
      const elevation = structured?.elevation ?? parsedCoords.elevation
      if (north === undefined && east === undefined && options.scaleDenominator) {
        const { cx, cy } = elementCenter(el)
        const metric = canvasPointToSurveyCoords(
          cx,
          cy,
          page.height,
          options.scaleDenominator,
          options.coordOrigin
        )
        north = Number(metric.northM.toFixed(3))
        east = Number(metric.eastM.toFixed(3))
      }

      const rawLabel = structured?.label || companion?.text?.trim() || (name && name !== symInfo.nameZh ? name : undefined)
      const label = rawLabel && rawLabel !== pointId ? rawLabel : undefined
      const sectionMileage = structured?.sectionMileage ?? parsedCoords.sectionMileage
      const rawLayer = (el as DesignElement & { layer?: unknown }).layer
      const layer =
        structured?.layer ||
        (typeof rawLayer === 'string' && rawLayer.trim() ? rawLayer.trim() : undefined) ||
        CATEGORY_META[category]?.defaultLayer

      const entry: SurveyPointManifestEntry = {
        pointId,
        category,
        ...(label ? { label } : {}),
        ...(sectionMileage ? { sectionMileage } : {}),
        ...(north !== undefined ? { north } : {}),
        ...(east !== undefined ? { east } : {}),
        ...(elevation !== undefined ? { elevation } : {}),
        ...(layer ? { layer } : {}),
        pageIndex,
        elementId: el.id
      }
      entries.push(entry)
      extractedPointIdsOnPage.add(pointId.toUpperCase())
    }

    // Pass 2: Extract explicitly tagged standalone point elements (non-symbol elements)
    for (const el of visibleElements) {
      if (parseSurveySymbolId(el)) continue
      if (usedTextIds.has(el.id)) continue
      const name = (el.name ?? '').trim()
      if (LEGEND_NAME_RE.test(name)) continue
      const structured = readStructuredElementPointMeta(el)
      const explicitTagMatch = name.match(EXPLICIT_POINT_TAG_NAME_RE)
      if (!structured && !explicitTagMatch) continue

      const candidateText = [
        structured?.pointId ?? '',
        explicitTagMatch?.[1] ?? '',
        el.text ?? '',
        name
      ]
        .filter(Boolean)
        .join(' ')

      const pointId =
        structured?.pointId ||
        (explicitTagMatch?.[1] ? extractPointIdFromLabel(explicitTagMatch[1]) : null) ||
        (el.text ? extractPointIdFromLabel(el.text) : null)
      if (!pointId) continue
      if (extractedPointIdsOnPage.has(pointId.toUpperCase())) continue

      const category =
        structured?.category ||
        inferCategoryFromPrefix(pointId) ||
        inferCategoryFromItemName(candidateText) ||
        'POINT'
      const parsedCoords = parseCoordinatesAndMileageFromText(candidateText)
      let north = structured?.north ?? parsedCoords.north
      let east = structured?.east ?? parsedCoords.east
      const elevation = structured?.elevation ?? parsedCoords.elevation
      if (north === undefined && east === undefined && options.scaleDenominator) {
        const { cx, cy } = elementCenter(el)
        const metric = canvasPointToSurveyCoords(
          cx,
          cy,
          page.height,
          options.scaleDenominator,
          options.coordOrigin
        )
        north = Number(metric.northM.toFixed(3))
        east = Number(metric.eastM.toFixed(3))
      }
      const rawLabel = structured?.label || (el.text?.trim() && el.text.trim() !== pointId ? el.text.trim() : undefined)
      const sectionMileage = structured?.sectionMileage ?? parsedCoords.sectionMileage
      const layer = structured?.layer || CATEGORY_META[category]?.defaultLayer

      entries.push({
        pointId,
        category,
        ...(rawLabel ? { label: rawLabel } : {}),
        ...(sectionMileage ? { sectionMileage } : {}),
        ...(north !== undefined ? { north } : {}),
        ...(east !== undefined ? { east } : {}),
        ...(elevation !== undefined ? { elevation } : {}),
        ...(layer ? { layer } : {}),
        pageIndex,
        elementId: el.id
      })
      extractedPointIdsOnPage.add(pointId.toUpperCase())
    }
  }

  entries.sort(comparePointsDeterministically)

  const countMap = new Map<string, number>()
  for (const entry of entries) {
    countMap.set(entry.category, (countMap.get(entry.category) ?? 0) + 1)
  }
  const countByCategory: Record<string, number> = {}
  for (const key of [...countMap.keys()].sort()) {
    countByCategory[key] = countMap.get(key)!
  }

  const base = {
    schemaVersion: SURVEY_POINT_MANIFEST_SCHEMA_VERSION,
    sourceDesignDocumentId: doc.id,
    sourceFigurePath,
    points: entries,
    countByCategory
  }
  const sha256 = computeSurveyPointManifestSha256(base)

  return {
    ...base,
    generatedAt,
    sha256
  }
}

/**
 * Runtime schema validator/parser for `.points.json` sidecar files.
 */
export function parseSurveyPointManifest(raw: unknown): SurveyPointManifestV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== 1) return null
  if (typeof obj.sourceDesignDocumentId !== 'string' || !obj.sourceDesignDocumentId.trim()) return null
  if (typeof obj.sourceFigurePath !== 'string') return null
  if (typeof obj.generatedAt !== 'string' || !obj.generatedAt.trim()) return null
  if (typeof obj.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(obj.sha256)) return null
  if (!Array.isArray(obj.points) || obj.points.length > 50_000) return null

  const points: SurveyPointManifestEntry[] = []
  for (const item of obj.points) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const rec = item as Record<string, unknown>
    if (
      typeof rec.pointId !== 'string' ||
      !rec.pointId.trim() ||
      typeof rec.category !== 'string' ||
      !rec.category.trim() ||
      typeof rec.pageIndex !== 'number' ||
      !Number.isInteger(rec.pageIndex) ||
      rec.pageIndex < 0 ||
      typeof rec.elementId !== 'string' ||
      !rec.elementId.trim()
    ) {
      return null
    }
    const entry: SurveyPointManifestEntry = {
      pointId: rec.pointId.trim(),
      category: rec.category.trim(),
      pageIndex: rec.pageIndex,
      elementId: rec.elementId.trim()
    }
    if (typeof rec.label === 'string' && rec.label.trim()) entry.label = rec.label.trim()
    if (typeof rec.sectionMileage === 'string' && rec.sectionMileage.trim()) {
      entry.sectionMileage = rec.sectionMileage.trim()
    }
    if (typeof rec.north === 'number' && Number.isFinite(rec.north)) entry.north = rec.north
    if (typeof rec.east === 'number' && Number.isFinite(rec.east)) entry.east = rec.east
    if (typeof rec.elevation === 'number' && Number.isFinite(rec.elevation)) entry.elevation = rec.elevation
    if (typeof rec.layer === 'string' && rec.layer.trim()) entry.layer = rec.layer.trim()
    points.push(entry)
  }

  const countByCategory: Record<string, number> = {}
  if (obj.countByCategory && typeof obj.countByCategory === 'object' && !Array.isArray(obj.countByCategory)) {
    for (const [key, val] of Object.entries(obj.countByCategory as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
        countByCategory[key] = val
      }
    }
  } else {
    for (const pt of points) {
      countByCategory[pt.category] = (countByCategory[pt.category] ?? 0) + 1
    }
  }

  return {
    schemaVersion: 1,
    sourceDesignDocumentId: obj.sourceDesignDocumentId.trim(),
    sourceFigurePath: obj.sourceFigurePath,
    generatedAt: obj.generatedAt.trim(),
    sha256: obj.sha256.toLowerCase(),
    points,
    countByCategory
  }
}

// ---------------------------------------------------------------------------
// Sidecar Path & Markdown Comment Marker Helpers
// ---------------------------------------------------------------------------

/**
 * Computes the deterministic sidecar `.points.json` path alongside any exported
 * Design figure path (e.g., `img/layout-a1b2c3d4.svg` -> `img/layout-a1b2c3d4.points.json`).
 */
export function formatDesignFigureManifestSidecarPath(figurePath: string): string {
  const trimmed = figurePath.trim()
  if (!trimmed) return 'design.points.json'
  if (/\.points\.json$/i.test(trimmed)) return trimmed
  const replaced = trimmed.replace(/\.(?:svg|png|jpe?g|webp|pdf)$/i, '.points.json')
  return replaced !== trimmed ? replaced : `${trimmed}.points.json`
}

function sanitizeMarkerValue(value: string): string {
  return value.replace(/-->/g, '').replace(/[\r\n\t\s]+/g, '_').trim()
}

export function formatDesignFigureManifestMarker(options: {
  docId?: string
  page?: string
  figurePath?: string
  manifestPath?: string
  sha256?: string
  pointCount?: number
}): string {
  const parts: string[] = []
  if (options.docId?.trim()) parts.push(`docId=${sanitizeMarkerValue(options.docId)}`)
  if (options.page?.trim()) parts.push(`page=${sanitizeMarkerValue(options.page)}`)
  if (options.figurePath?.trim()) parts.push(`figure=${sanitizeMarkerValue(options.figurePath)}`)
  if (options.manifestPath?.trim()) parts.push(`manifest=${sanitizeMarkerValue(options.manifestPath)}`)
  if (options.sha256?.trim()) parts.push(`sha256=${sanitizeMarkerValue(options.sha256)}`)
  if (typeof options.pointCount === 'number' && Number.isInteger(options.pointCount) && options.pointCount >= 0) {
    parts.push(`points=${options.pointCount}`)
  }
  return `<!-- design-figure: ${parts.join(' ')} -->`
}

function parseMarkerAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of attrText.matchAll(/([A-Za-z0-9_-]+)=([^\s]+)/g)) {
    if (match[1] && match[2] !== undefined) {
      attrs[match[1]] = match[2]
    }
  }
  return attrs
}

const FIGURE_MARKER_RE =
  /<!--\s*(design-figure|railwise-design-ref):\s*([\s\S]*?)-->/g

/**
 * Parses all `<!-- design-figure:... -->` (and backward-compatible
 * `<!-- railwise-design-ref:... -->`) metadata markers in Markdown, locating
 * each linked figure and its `.points.json` sidecar path.
 */
export function parseDesignFigureManifestMarker(markdown: string): DesignFigureManifestMarker[] {
  const markers: DesignFigureManifestMarker[] = []
  if (!markdown) return markers

  for (const match of markdown.matchAll(FIGURE_MARKER_RE)) {
    const rawMarker = match[0]
    const kind = match[1] as 'design-figure' | 'railwise-design-ref'
    const attrText = match[2] ?? ''
    const offset = match.index ?? 0
    const line = markdown.slice(0, offset).split(/\r?\n/).length
    const attrs = parseMarkerAttrs(attrText)

    // Check immediately following Markdown image syntax `![alt](path)` if figure= was omitted
    const tail = markdown.slice(offset + rawMarker.length)
    const imageMatch = tail.match(/^[ \t]*\r?\n[ \t]*!\[(?:\\.|[^\]])*\]\(([^)\r\n]+)\)/)
    const figurePath = attrs.figure || imageMatch?.[1]?.trim() || undefined
    const explicitManifest = attrs.manifest || undefined
    const manifestPath =
      explicitManifest || (figurePath ? formatDesignFigureManifestSidecarPath(figurePath) : undefined)
    const parsedPoints = attrs.points !== undefined ? Number.parseInt(attrs.points, 10) : undefined

    markers.push({
      kind,
      rawMarker,
      ...(attrs.docId ? { docId: attrs.docId } : {}),
      ...(attrs.page ? { page: attrs.page } : {}),
      ...(figurePath ? { figurePath } : {}),
      ...(manifestPath ? { manifestPath } : {}),
      ...(attrs.sha256 ? { sha256: attrs.sha256 } : {}),
      ...(parsedPoints !== undefined && Number.isInteger(parsedPoints) && parsedPoints >= 0
        ? { pointCount: parsedPoints }
        : {}),
      hasExplicitManifest: Boolean(explicitManifest),
      line
    })
  }

  return markers
}

// ---------------------------------------------------------------------------
// Reconciliation: Drawing Manifest vs. Writing Scheme Markdown
// ---------------------------------------------------------------------------

function normalizePointIdKey(pointId: string): string {
  const compact = pointId.trim().toUpperCase().replace(/[\s_]+/g, '-')
  // Normalize CJ01 <-> CJ-01 <-> CJ-1 while keeping alphabetic suffixes like SL-L distinct
  const m = compact.match(/^([A-Z]{1,6}\d{0,2}?)-?(\d+)$/)
  if (m?.[1] && m[2]) {
    // Handle CP0-01 vs CP001 cleanly: preserve CP0/CPI/CPII/CPIII prefix
    const cpMatch = compact.match(/^(CPIII|CPII|CPI|CP0)-?(\d+)$/)
    if (cpMatch?.[1] && cpMatch[2]) {
      return `${cpMatch[1]}-${Number.parseInt(cpMatch[2], 10)}`
    }
    return `${m[1]}-${Number.parseInt(m[2], 10)}`
  }
  return compact
}

function stripNonProseMarkdown(markdown: string): { frontmatter: string; body: string } {
  let frontmatter = ''
  let body = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown
  const fmMatch = body.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/)
  if (fmMatch) {
    frontmatter = fmMatch[1] ?? ''
    body = body.slice(fmMatch[0].length)
  }
  const cleaned = body
    // Remove HTML comments (so design-figure markers don't leak sha256/docId tokens)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Remove fenced code blocks
    .replace(/```[\s\S]*?```/g, ' ')
    // Remove markdown image URLs while preserving alt text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    // Remove markdown link URLs while preserving link text
    .replace(/\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
  return { frontmatter, body: cleaned }
}

const EXCLUDED_TEXT_CODE_PREFIXES = new Set([
  'GB', 'GBT', 'CJJ', 'CJJT', 'JGJ', 'JGJT', 'TB', 'TBT', 'ISO', 'IEC', 'ASTM', 'RW', 'PDF', 'SVG', 'PNG', 'DXF', 'CAD'
])

function extractPointIdsFromText(
  text: string,
  allowedPrefixes: ReadonlySet<string>
): Map<string, string> {
  // Map normalizedKey -> canonical display pointId
  const found = new Map<string, string>()

  const prefixPattern = [...allowedPrefixes]
    .sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  if (!prefixPattern) return found

  // 1. Range expressions: e.g. CJ-01～CJ-03, CJ-01~03, CPII-01至CPII-04, CJ01—CJ03
  const rangeRe = new RegExp(
    `\\b(${prefixPattern})(-?)(\\d{1,4})\\s*(?:~|～|至|—|–|to)\\s*(?:(${prefixPattern})(-?))?(\\d{1,4})\\b`,
    'gi'
  )
  for (const match of text.matchAll(rangeRe)) {
    const prefix = match[1]!.toUpperCase()
    const sep = match[2] ?? ''
    const startRaw = match[3]!
    const endPrefix = match[4]?.toUpperCase()
    const endRaw = match[6]!
    if (endPrefix && endPrefix !== prefix) continue
    const startNum = Number.parseInt(startRaw, 10)
    const endNum = Number.parseInt(endRaw, 10)
    if (!Number.isFinite(startNum) || !Number.isFinite(endNum) || endNum < startNum || endNum - startNum > 500) {
      continue
    }
    const padWidth = Math.max(startRaw.length, endRaw.length)
    for (let n = startNum; n <= endNum; n += 1) {
      const display = `${prefix}${sep || '-'}${String(n).padStart(padWidth, '0')}`
      const norm = normalizePointIdKey(display)
      if (!found.has(norm)) found.set(norm, display)
    }
  }

  // 2. Individual point IDs: e.g. CJ-01, CP0-01, SL-L, GD-01, BM01
  const singleRe = new RegExp(
    `\\b(${prefixPattern})(?:[-_]([A-Z0-9]{1,5})|(\\d{1,4}))\\b`,
    'gi'
  )
  for (const match of text.matchAll(singleRe)) {
    const prefix = match[1]!.toUpperCase()
    if (EXCLUDED_TEXT_CODE_PREFIXES.has(prefix)) continue
    const hyphenPart = match[2]
    const digitsPart = match[3]
    // Skip standard years like DB11-2020 or GB-2020
    const rawSuffix = (hyphenPart ?? digitsPart ?? '').toUpperCase()
    if (/^(?:19|20)\d{2}$/.test(rawSuffix)) continue
    const display = hyphenPart ? `${prefix}-${rawSuffix}` : `${prefix}-${rawSuffix}`
    const norm = normalizePointIdKey(display)
    if (!found.has(norm)) found.set(norm, display)
  }

  return found
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function extractFirstNonNegativeInt(cell: string | undefined): number | null {
  if (!cell) return null
  const cleaned = cell.replace(/,/g, '').trim()
  if (!cleaned || cleaned === '—' || cleaned === '-' || cleaned === '/') return null
  const match = cleaned.match(/^\D*(\d+)/)
  if (!match?.[1]) return null
  const val = Number.parseInt(match[1], 10)
  return Number.isInteger(val) && val >= 0 ? val : null
}

function extractCategoryCountsFromMarkdown(body: string): Record<string, number> {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const counts = new Map<string, number>()

  let i = 0
  while (i < lines.length - 1) {
    const line = lines[i]?.trim() ?? ''
    const next = lines[i + 1]?.trim() ?? ''
    if (line.includes('|') && /^\|?[\s:-]+\|[\s|:-]*$/.test(next)) {
      const headers = splitTableRow(line)
      const countCol = headers.findIndex((h) => /测点数|点数|布设数量|点位数量|数量|count/i.test(h))
      const codeCol = headers.findIndex((h) => /^编号$|^代码$|^代号$|^类别$|^分类$|^code$|^category$/i.test(h))
      const nameCol = headers.findIndex((h) => /监测项目|项目名称|监测项|监测内容|点位类型|名称|item/i.test(h))
      i += 2
      const rows: string[][] = []
      while (i < lines.length) {
        const rowLine = lines[i]?.trim() ?? ''
        if (!rowLine || !rowLine.includes('|')) break
        rows.push(splitTableRow(rowLine))
        i += 1
      }
      if (countCol >= 0) {
        for (const row of rows) {
          const headText = `${row[0] ?? ''} ${row[1] ?? ''}`
          if (/合计|总计|小计|total/i.test(headText)) continue
          const count = extractFirstNonNegativeInt(row[countCol])
          if (count === null) continue
          const rawCode = codeCol >= 0 ? (row[codeCol] ?? '').trim().toUpperCase() : ''
          const rawName = nameCol >= 0 ? (row[nameCol] ?? '').trim() : row.join(' ')
          const category =
            (rawCode && /^[A-Z0-9]{1,6}$/.test(rawCode) ? rawCode : null) ||
            inferCategoryFromItemName(rawName) ||
            (rawCode ? inferCategoryFromPrefix(rawCode) : null)
          if (category) {
            counts.set(category, (counts.get(category) ?? 0) + count)
          }
        }
      }
      continue
    }
    i += 1
  }

  const sorted: Record<string, number> = {}
  for (const key of [...counts.keys()].sort()) {
    sorted[key] = counts.get(key)!
  }
  return sorted
}

/**
 * Reconciles placed points in a Design figure's `SurveyPointManifestV1` against
 * point IDs and per-category counts cited in a Writing monitoring scheme Markdown.
 */
export function reconcileManifestWithMarkdown(
  manifest: SurveyPointManifestV1,
  markdown: string
): SurveyManifestReconciliationResult {
  const { body } = stripNonProseMarkdown(markdown)

  // Build allowed prefix set from standard engineering codes + every prefix present in the manifest
  const allowedPrefixes = new Set<string>(KNOWN_POINT_PREFIXES)
  for (const entry of manifest.points) {
    if (/^[A-Z0-9]{1,6}$/i.test(entry.category)) {
      allowedPrefixes.add(entry.category.toUpperCase())
    }
    const prefixMatch = entry.pointId.trim().match(/^([A-Za-z]{1,6}\d{0,2}?)(?:[-_]|\d)/)
    if (prefixMatch?.[1]) {
      allowedPrefixes.add(prefixMatch[1].toUpperCase())
    }
  }

  const textPoints = extractPointIdsFromText(body, allowedPrefixes)
  const drawingPointsByNorm = new Map<string, string>()
  for (const entry of manifest.points) {
    const norm = normalizePointIdKey(entry.pointId)
    if (!drawingPointsByNorm.has(norm)) {
      drawingPointsByNorm.set(norm, entry.pointId)
    }
  }

  const matchedPoints: string[] = []
  const missingInText: string[] = []
  const extraInText: string[] = []

  for (const [norm, displayId] of drawingPointsByNorm.entries()) {
    if (textPoints.has(norm)) {
      matchedPoints.push(displayId)
    } else {
      missingInText.push(displayId)
    }
  }

  for (const [norm, displayId] of textPoints.entries()) {
    if (!drawingPointsByNorm.has(norm)) {
      extraInText.push(displayId)
    }
  }

  const textCountByCategory = extractCategoryCountsFromMarkdown(body)
  const drawingCountByCategory: Record<string, number> = { ...manifest.countByCategory }
  const allCategories = new Set<string>([
    ...Object.keys(drawingCountByCategory),
    ...Object.keys(textCountByCategory)
  ])

  const categoryCountMismatches: CategoryCountMismatch[] = []
  if (Object.keys(textCountByCategory).length > 0) {
    for (const category of [...allCategories].sort()) {
      const drawingCount = drawingCountByCategory[category] ?? 0
      const textCount = textCountByCategory[category] ?? 0
      if (drawingCount !== textCount) {
        categoryCountMismatches.push({
          category,
          drawingCount,
          textCount,
          delta: drawingCount - textCount
        })
      }
    }
  }

  const ok =
    missingInText.length === 0 &&
    extraInText.length === 0 &&
    categoryCountMismatches.length === 0

  const summaryParts: string[] = []
  if (ok) {
    summaryParts.push(
      `平面图与方案正文核对一致：共匹配 ${matchedPoints.length} 个测点。`
    )
  } else {
    if (missingInText.length > 0) {
      summaryParts.push(`图上有而正文缺失 ${missingInText.length} 个点（${missingInText.slice(0, 6).join('、')}${missingInText.length > 6 ? ' 等' : ''}）`)
    }
    if (extraInText.length > 0) {
      summaryParts.push(`正文多出未布设点 ${extraInText.length} 个（${extraInText.slice(0, 6).join('、')}${extraInText.length > 6 ? ' 等' : ''}）`)
    }
    if (categoryCountMismatches.length > 0) {
      const detail = categoryCountMismatches
        .map((m) => `${m.category}: 图${m.drawingCount}/表${m.textCount}`)
        .join('，')
      summaryParts.push(`分类点数不一致（${detail}）`)
    }
  }

  return {
    ok,
    matchedPoints,
    missingInText,
    extraInText,
    categoryCountMismatches,
    drawingCountByCategory,
    textCountByCategory,
    summary: {
      totalDrawingPoints: drawingPointsByNorm.size,
      totalTextPoints: textPoints.size,
      matchedCount: matchedPoints.length,
      missingInTextCount: missingInText.length,
      extraInTextCount: extraInText.length,
      categoryMismatchCount: categoryCountMismatches.length,
      message: summaryParts.join('；')
    }
  }
}

// ---------------------------------------------------------------------------
// Engineering / Survey Workspace Initial Monitoring Ledger Bridge
// ---------------------------------------------------------------------------

/**
 * Converts a `SurveyPointManifestV1` exported from a Design drawing into
 * initial survey/monitoring point ledger records ready for import into the
 * Engineering / Survey workspace.
 */
export function manifestToInitialMonitoringLedger(
  manifest: SurveyPointManifestV1
): InitialMonitoringLedgerRecord[] {
  return manifest.points.map((entry) => {
    const meta = CATEGORY_META[entry.category] ?? {
      monitoringItemName: `${entry.category} 监测点`,
      unit: 'mm',
      defaultLayer: 'MON_GENERAL'
    }
    return {
      pointId: entry.pointId,
      point: entry.pointId,
      category: entry.category,
      monitoringItem: entry.category,
      monitoringItemName: meta.monitoringItemName,
      unit: meta.unit,
      status: 'planned',
      initialValue: null,
      ...(entry.label ? { label: entry.label } : {}),
      ...(entry.sectionMileage ? { sectionMileage: entry.sectionMileage } : {}),
      ...(entry.north !== undefined ? { north: entry.north } : {}),
      ...(entry.east !== undefined ? { east: entry.east } : {}),
      ...(entry.elevation !== undefined ? { elevation: entry.elevation } : {}),
      layer: entry.layer ?? meta.defaultLayer,
      sourceDesignDocumentId: manifest.sourceDesignDocumentId,
      sourceFigurePath: manifest.sourceFigurePath,
      sourceElementId: entry.elementId,
      sourcePageIndex: entry.pageIndex,
      manifestSha256: manifest.sha256
    }
  })
}
