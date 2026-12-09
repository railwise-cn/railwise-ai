/**
 * Tunnel Offline Field Companion Packet Engine（零信号隧道离线外业伴侣数据包与回传校验引擎）
 *
 * Designed for zero-signal underground metro tunnels, deep-buried HSR tunnels, and rail protection zones:
 * 1. `buildOfflineFieldPacket(input)`:
 *    - Auto-populates current-edition offline tolerances from `survey-standards-catalog.ts`
 *      and GB/T 50308 / GB 50911 / TB 10601 / 天窗点 safety & pre-survey checklists.
 *    - Computes deterministic SHA-256 (`manifestSha256`) over the sorted-key canonical payload.
 *    - Generates both structured JSON (`OfflineFieldShiftPacketV1`) and a 100% self-contained,
 *      zero-CDN, offline-first mobile HTML/PWA companion (`field-companion.html`) with inline CSS,
 *      vanilla JS, data-URI manifest/icon, localStorage auto-save, Frey i-angle calculator,
 *      mobile camera photo capture + base64 compression, and one-click signed `.json` return export.
 * 2. `verifyAndIngestOfflineReturnPacket(returnJsonText, expectedPacketSha256?)`:
 *    - Parses & validates `OfflineFieldReturnPacketV1`, recomputes and verifies `returnSha256`
 *      (rejecting tampered or corrupted return files), verifies optional `parentPacketSha256` linkage,
 *      re-validates embedded leveling i-angle records (Frey two-station method + daily drift < 3″),
 *      runs shift completeness gates (meteorology, i-angle check, safety checklist, burial photos),
 *      and outputs a structured `OfflineFieldIntakeReport` + archival Markdown shift summary.
 *
 * Browser-safe & Node-safe: uses a zero-dependency FIPS 180-4 SHA-256 implementation so the exact same
 * module runs identically in Kun (Node), Electron renderer (Vite), and the standalone offline HTML app
 * (even under mobile `file://` origins where `crypto.subtle` is unavailable).
 */

import {
  SURVEY_STANDARD_CLAUSES,
  formatCanonicalCitation,
  type SurveyStandardClause
} from './survey-standards-catalog.js'
import {
  HEIGHT_GRADE_STANDARDS,
  PLANE_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'

export const OFFLINE_FIELD_PACKET_SCHEMA_VERSION = '1.0' as const
export const OFFLINE_FIELD_PACKET_KIND = 'railwise-offline-field-packet-v1' as const
export const OFFLINE_FIELD_RETURN_KIND = 'railwise-offline-field-return-v1' as const

const OFFLINE_ARCSEC_PER_RADIAN = 206_264.806

export type OfflineFieldLineType =
  | 'metro-underground'
  | 'metro-elevated'
  | 'hsr-tunnel'
  | 'hsr-ballastless'
  | 'railway-tunnel'
  | 'foundation-pit'

export type OfflineFieldMonitoringGrade =
  | 'special'
  | 'grade-1'
  | 'grade-2'
  | 'grade-3'
  | 'grade-4'
  | 'monitoring-2'
  | 'hsr-cpiii'
  | 'metro-precision'

export type OfflineStakeoutPoint = Readonly<{
  pointId: string
  xNorthM: number
  yEastM: number
  designElevationM?: number
  chainage?: string
  remark?: string
}>

export type OfflineChecklistCategory =
  | 'safety-window'
  | 'tunnel-environment'
  | 'instrument-calibration'
  | 'datum-control'
  | 'burial-evidence'
  | 'closeout-return'

export type OfflineChecklistItem = Readonly<{
  id: string
  category: OfflineChecklistCategory
  title: string
  mandatory: boolean
  standardRef?: string
  note?: string
}>

export type OfflineStandardSummaryItem = Readonly<{
  clauseId: string
  code: string
  section: string
  title: string
  summary: string
  canonicalCitation: string
  tolerances?: Readonly<Record<string, string | number>>
}>

export type OfflineToleranceQuickRef = Readonly<{
  iAngleLimitArcsec: number
  iAngleDailyDriftLimitArcsec: number
  twoCLimitArcsec: number
  maxSightLengthM: number
  maxSightImbalanceM: number
  maxCumulativeImbalanceM: number
  heightClosureFormula: string
  standardSummaryLabel: string
}>

export type OfflineFieldPacketInput = Readonly<{
  projectName: string
  projectCode?: string
  shiftName: string
  tunnelSection?: string
  operatorName?: string
  lineType: OfflineFieldLineType
  monitoringGrade: OfflineFieldMonitoringGrade
  stakeoutPoints: readonly OfflineStakeoutPoint[]
  checklistItems?: readonly OfflineChecklistItem[]
  standardsSummary?: readonly OfflineStandardSummaryItem[]
  generatedAtIso?: string
  packetId?: string
}>

export type OfflineFieldShiftPacketPayloadV1 = Readonly<{
  schemaVersion: typeof OFFLINE_FIELD_PACKET_SCHEMA_VERSION
  packetKind: typeof OFFLINE_FIELD_PACKET_KIND
  packetId: string
  generatedAtIso: string
  projectName: string
  projectCode?: string
  shiftName: string
  tunnelSection?: string
  operatorName?: string
  lineType: OfflineFieldLineType
  monitoringGrade: OfflineFieldMonitoringGrade
  offlineTolerances: OfflineToleranceQuickRef
  stakeoutPoints: readonly OfflineStakeoutPoint[]
  checklistItems: readonly OfflineChecklistItem[]
  standardsSummary: readonly OfflineStandardSummaryItem[]
}>

export type OfflineFieldShiftPacketV1 = OfflineFieldShiftPacketPayloadV1 &
  Readonly<{
    manifestSha256: string
  }>

export type BuiltOfflineFieldPacket = Readonly<{
  packetJson: OfflineFieldShiftPacketV1
  packetJsonText: string
  standaloneHtml: string
  manifestSha256: string
  suggestedHtmlFilename: string
  suggestedJsonFilename: string
}>

export type OfflineFieldMeteorologyRecord = Readonly<{
  temperatureC?: number
  pressureHpa?: number
  humidityPct?: number
  tunnelVentilation?: string
  measuredAtIso?: string
  remark?: string
}>

export type OfflineFieldIAngleRecord = Readonly<{
  instrumentId?: string
  a1Mm: number
  b1Mm: number
  a2Mm: number
  b2Mm: number
  distanceM: number
  grade?: OfflineFieldMonitoringGrade | HeightGradePresetId
  previousIAngleArcsec?: number
  measuredAtIso?: string
  reportedIAngleArcsec?: number
  reportedPassed?: boolean
}>

export type OfflineFieldChecklistResponse = Readonly<{
  id: string
  title?: string
  mandatory?: boolean
  checked: boolean
  checkedAtIso?: string
  note?: string
}>

export type OfflineFieldBurialStatus =
  | 'intact'
  | 'newly-buried'
  | 'replaced'
  | 'damaged'
  | 'missing'

export type OfflineFieldBurialInspectionRecord = Readonly<{
  pointId: string
  status: OfflineFieldBurialStatus
  stable?: boolean
  protectionCapOk?: boolean
  sketchCompleted?: boolean
  photoDataUrl?: string
  photoCaption?: string
  capturedAtIso?: string
  remark?: string
}>

export type OfflineFieldReturnPayloadV1 = Readonly<{
  schemaVersion: typeof OFFLINE_FIELD_PACKET_SCHEMA_VERSION
  packetKind: typeof OFFLINE_FIELD_RETURN_KIND
  parentPacketId?: string
  parentPacketSha256: string
  projectName: string
  projectCode?: string
  shiftName: string
  tunnelSection?: string
  operatorName?: string
  lineType?: OfflineFieldLineType
  monitoringGrade?: OfflineFieldMonitoringGrade
  exportedAtIso: string
  meteorology?: OfflineFieldMeteorologyRecord
  iAngleRecords: readonly OfflineFieldIAngleRecord[]
  checklistResponses: readonly OfflineFieldChecklistResponse[]
  burialInspections: readonly OfflineFieldBurialInspectionRecord[]
  stakeoutCompletedIds?: readonly string[]
  fieldNotes?: string
}>

export type OfflineFieldReturnPacketV1 = OfflineFieldReturnPayloadV1 &
  Readonly<{
    returnSha256: string
  }>

export type OfflineFieldIAngleValidationItem = Readonly<{
  index: number
  instrumentId: string
  deltaH1Mm: number
  deltaH2Mm: number
  discrepancyMm: number
  distanceM: number
  iAngleArcsec: number
  absIAngleArcsec: number
  limitArcsec: number
  iAnglePassed: boolean
  previousIAngleArcsec?: number
  dailyDriftArcsec?: number
  driftLimitArcsec: number
  driftPassed: boolean
  passed: boolean
  status: 'PASS' | 'WARN' | 'FAIL'
  reportedMismatch: boolean
  standardRef: string
  recommendationZh: string
}>

export type OfflineFieldFindingCode =
  | 'INVALID_JSON'
  | 'SCHEMA_INVALID'
  | 'RETURN_SHA256_MISMATCH'
  | 'PARENT_PACKET_MISMATCH'
  | 'I_ANGLE_EXCEEDED'
  | 'I_ANGLE_REPORTED_MISMATCH'
  | 'I_ANGLE_NEAR_LIMIT'
  | 'MISSING_METEOROLOGY'
  | 'MISSING_I_ANGLE_CHECK'
  | 'UNCHECKED_SAFETY_ITEMS'
  | 'MISSING_BURIAL_PHOTOS'

export type OfflineFieldCompletenessFinding = Readonly<{
  code: OfflineFieldFindingCode
  severity: 'blocking' | 'warning'
  titleZh: string
  detailZh: string
}>

export type OfflineFieldIntakeVerdict = 'PASS' | 'WARNING' | 'BLOCKED'

export type OfflineFieldCompletenessGates = Readonly<{
  meteorologyComplete: boolean
  iAngleCheckPresent: boolean
  iAngleCheckAllPassed: boolean
  safetyChecklistComplete: boolean
  checkedSafetyCount: number
  totalSafetyCount: number
  uncheckedSafetyIds: readonly string[]
  burialPhotosComplete: boolean
  burialInspectionCount: number
  burialPhotoCount: number
  missingPhotoPointIds: readonly string[]
}>

export type OfflineFieldIntakeReport = Readonly<{
  verdict: OfflineFieldIntakeVerdict
  schemaValid: boolean
  signatureValid: boolean
  parentLinkChecked: boolean
  parentLinkValid: boolean
  computedReturnSha256?: string
  declaredReturnSha256?: string
  parentPacketSha256?: string
  expectedPacketSha256?: string
  packet?: OfflineFieldReturnPacketV1
  iAngleValidations: readonly OfflineFieldIAngleValidationItem[]
  completenessGates: OfflineFieldCompletenessGates
  blockingFindings: readonly OfflineFieldCompletenessFinding[]
  warningFindings: readonly OfflineFieldCompletenessFinding[]
  findings: readonly OfflineFieldCompletenessFinding[]
  summaryZh: string
  markdownSummary: string
}>

// ==================== Pure Synchronous FIPS 180-4 SHA-256 ====================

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

function utf8ToBytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text)
  }
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000
        i++
      }
    }
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      )
    }
  }
  return new Uint8Array(bytes)
}

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

/**
 * Pure synchronous FIPS 180-4 SHA-256 hex digest (lowercase 64 chars).
 * Zero Node dependencies so Node, Vite renderer, and offline mobile HTML share bit-identical digests.
 */
export function computeOfflinePacketSha256(text: string): string {
  const input = utf8ToBytes(text)
  const bitLen = input.length * 8
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(input)
  padded[input.length] = 0x80

  const view = new DataView(padded.buffer)
  const highBits = Math.floor(bitLen / 0x1_0000_0000)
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
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0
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

    for (let i = 0; i < 64; i++) {
      const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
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

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('')
}

function sortCanonicalValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : sortCanonicalValue(item)))
  }
  const obj = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key]
    if (v !== undefined) {
      out[key] = sortCanonicalValue(v)
    }
  }
  return out
}

/** Deterministic sorted-key canonical JSON serialization (omits undefined object keys). */
export function canonicalizeOfflinePacketJson(value: unknown): string {
  return JSON.stringify(sortCanonicalValue(value))
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

// ==================== Offline Standards, Tolerances & Safety Checklists ====================

const LINE_TYPE_LABELS: Readonly<Record<OfflineFieldLineType, string>> = {
  'metro-underground': '地铁地下盾构/暗挖区间',
  'metro-elevated': '地铁高架桥梁/地面区间',
  'hsr-tunnel': '高速铁路深埋/长大隧道',
  'hsr-ballastless': '高速铁路无砟轨道（CPIII）',
  'railway-tunnel': '普速/市域铁路长大隧道',
  'foundation-pit': '邻近轨交深基坑保护区'
}

const MONITORING_GRADE_LABELS: Readonly<Record<OfflineFieldMonitoringGrade, string>> = {
  special: '特等变形 / 特别保护区从严等级',
  'grade-1': '一等水准 / 一级监测等级',
  'grade-2': '二等水准 / 二级监测等级',
  'monitoring-2': '地铁监测Ⅱ级水准',
  'grade-3': '三等水准 / 三级监测等级',
  'grade-4': '四等水准',
  'hsr-cpiii': '高铁 CPIII 精密控制网',
  'metro-precision': '城市轨道交通精密导线与二等水准'
}

function resolveOfflineTolerances(
  lineType: OfflineFieldLineType,
  monitoringGrade: OfflineFieldMonitoringGrade
): OfflineToleranceQuickRef {
  const heightPreset: HeightGradePresetId =
    monitoringGrade === 'grade-1'
      ? 'leveling-grade-1'
      : monitoringGrade === 'hsr-cpiii' || lineType === 'hsr-ballastless'
        ? 'hsr-cpiii-precision-leveling'
        : monitoringGrade === 'monitoring-2' || monitoringGrade === 'special'
          ? 'monitoring-grade-2'
          : monitoringGrade === 'metro-precision'
            ? 'metro-precision-leveling'
            : monitoringGrade === 'grade-3'
              ? 'leveling-grade-3'
              : monitoringGrade === 'grade-4'
                ? 'leveling-grade-4'
                : 'leveling-grade-2'

  const planePreset: PlaneGradePresetId =
    monitoringGrade === 'hsr-cpiii' || lineType === 'hsr-ballastless'
      ? 'cpiii-1sec'
      : lineType === 'hsr-tunnel' || lineType === 'railway-tunnel'
        ? 'hsr-cpii-tunnel-grade2'
        : 'metro-precision'

  const hStd = HEIGHT_GRADE_STANDARDS[heightPreset]
  const pStd = PLANE_GRADE_STANDARDS[planePreset]
  const iAngleLimitArcsec = monitoringGrade === 'grade-3' || monitoringGrade === 'grade-4' ? 20 : 15

  return {
    iAngleLimitArcsec,
    iAngleDailyDriftLimitArcsec: 3,
    twoCLimitArcsec: pStd.twoCSpreadArcSec,
    maxSightLengthM: hStd.maxSightLengthM,
    maxSightImbalanceM: hStd.maxSightImbalanceM,
    maxCumulativeImbalanceM: hStd.maxCumulativeImbalanceM,
    heightClosureFormula: `±${hStd.closurePerSqrtKmMm}√L mm`,
    standardSummaryLabel: `${hStd.standardCode} · ${pStd.standardCode}`
  }
}

function clauseToSummaryItem(clause: SurveyStandardClause): OfflineStandardSummaryItem {
  return {
    clauseId: clause.id,
    code: clause.code,
    section: clause.section,
    title: clause.title,
    summary: clause.summary,
    canonicalCitation: formatCanonicalCitation(clause.title, clause.code, clause.section),
    ...(clause.tolerances ? { tolerances: clause.tolerances } : {})
  }
}

/**
 * Auto-populate offline standard clauses & tolerances directly from `survey-standards-catalog.ts`
 * (strictly current editions, zero superseded codes).
 */
export function buildDefaultOfflineStandardsSummary(
  lineType: OfflineFieldLineType,
  monitoringGrade: OfflineFieldMonitoringGrade
): OfflineStandardSummaryItem[] {
  const ids: string[] = []

  // Leveling i-angle & station limits
  if (monitoringGrade === 'grade-3' || monitoringGrade === 'grade-4') {
    ids.push('GBT12898-2009:5.2.1', 'GBT12898-2009:7.6.1')
  } else {
    ids.push('GBT12897-2006:5.2.1', 'GBT12897-2006:7.1.3', 'GBT12897-2006:7.8.1')
  }

  if (lineType === 'hsr-tunnel' || lineType === 'hsr-ballastless' || lineType === 'railway-tunnel') {
    ids.push(
      'TB10601-2022:3.6.2',
      'TB10601-2022:3.6.7',
      'TB10601-2022:4.4.4',
      'TB10601-2022:10.1.3',
      'TB10101-2018:7.2.1'
    )
  } else if (lineType === 'foundation-pit') {
    ids.push(
      'GB50497-2019:7.0.3',
      'GB50497-2019:8.0.4',
      'GB50911-2013:7.2.1',
      'CJJT202-2013:5.2.1'
    )
  } else {
    // Metro underground / elevated
    ids.push(
      'GBT50308-2017:3.4.2',
      'GBT50308-2017:4.2.2',
      'GBT50308-2017:9.1.2',
      'GB50911-2013:4.2.1',
      'GB50911-2013:7.2.1',
      'GB50911-2013:7.3.1',
      'CJJT202-2013:5.2.1'
    )
  }

  const byId = new Map(SURVEY_STANDARD_CLAUSES.map((clause) => [clause.id, clause]))
  const out: OfflineStandardSummaryItem[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const clause = byId.get(id)
    if (clause) out.push(clauseToSummaryItem(clause))
  }
  return out
}

/**
 * Auto-populate GB/T 50308 / GB 50911 / TB 10601 / 天窗点 safety & pre-survey checklist.
 */
export function buildDefaultOfflineChecklist(
  lineType: OfflineFieldLineType,
  monitoringGrade: OfflineFieldMonitoringGrade
): OfflineChecklistItem[] {
  const iLimit = monitoringGrade === 'grade-3' || monitoringGrade === 'grade-4' ? 20 : 15
  const isHsrOrRail =
    lineType === 'hsr-tunnel' || lineType === 'hsr-ballastless' || lineType === 'railway-tunnel'

  const items: OfflineChecklistItem[] = [
    {
      id: 'chk-window-permit',
      category: 'safety-window',
      title: '核验天窗点/轨行区进场请点许可与防护命令，全员穿戴反光背心、安全帽与照明头灯',
      mandatory: true,
      standardRef: 'GB 50911-2013 / 轨行区天窗点安全规程'
    },
    {
      id: 'chk-tunnel-gas-vent',
      category: 'tunnel-environment',
      title: '确认隧道洞内有害气体检测正常、通风照明良好，对讲机与应急照明电量充足',
      mandatory: true,
      standardRef: '隧道地下作业安全规范'
    },
    {
      id: 'chk-cert-tripod',
      category: 'instrument-calibration',
      title: '核查水准仪/全站仪/棱镜检定证书有效，强制对中基座与三脚架踩实锁紧',
      mandatory: true,
      standardRef: isHsrOrRail ? 'TB 10601-2022' : 'GB/T 50308-2017'
    },
    {
      id: 'chk-i-angle-2c',
      category: 'instrument-calibration',
      title: `开测前完成水准仪 i 角自检（|i| ≤ ${iLimit}″，日漂移 < 3″）及全站仪 2C/指标差核查`,
      mandatory: true,
      standardRef: iLimit === 15 ? 'GB/T 12897-2006 第5.2.1条' : 'GB/T 12898-2009 第5.2.1条'
    },
    {
      id: 'chk-meteorology',
      category: 'tunnel-environment',
      title: '采集并登记隧道洞内实测温度（℃）、气压（hPa）与相对湿度（%），复核气象改正',
      mandatory: true,
      standardRef: isHsrOrRail ? 'TB 10601-2022' : 'GB/T 50308-2017'
    },
    {
      id: 'chk-datum-stability',
      category: 'datum-control',
      title: '确认基准点（≥ 3 个）及强制对中标志完好无松动，核对控制点编号与棱镜常数',
      mandatory: true,
      standardRef: 'GB 50911-2013 第4.2.1条'
    },
    {
      id: 'chk-burial-photo',
      category: 'burial-evidence',
      title: '完成新增/复核测点稳固性检查与现场近远景拍照留痕（含点号标识及保护帽状态）',
      mandatory: true,
      standardRef: 'GB 50911-2013 第3.0.3条'
    },
    {
      id: 'chk-closeout-return',
      category: 'closeout-return',
      title: '作业结束做到“工完料清”并办理天窗销点，出洞后导出回传包（.json）与原始手簿归档',
      mandatory: true,
      standardRef: 'GB/T 24356-2023 第4.1条'
    }
  ]

  if (isHsrOrRail) {
    items.splice(6, 0, {
      id: 'chk-hsr-sight-control',
      category: 'datum-control',
      title: '核对洞内 CPIII / 精密导线视线长度（≤ 180 m）与洞内陀螺定向边复核计划',
      mandatory: true,
      standardRef: 'TB 10601-2022 第3.6.2条 / TB 10101-2018 第7.2.1条'
    })
  } else {
    items.splice(6, 0, {
      id: 'chk-metro-protection-limit',
      category: 'datum-control',
      title: '确认既有结构沉降/水平位移/净空收敛控制值（±10~20 mm）及超限加密观测预案',
      mandatory: true,
      standardRef: 'CJJ/T 202-2013 第5.2.1条 / GB 50911-2013 第5.4.1条'
    })
  }

  return items
}

/**
 * Parse a lightweight stakeout points CSV snippet:
 * `pointId, xNorthM, yEastM[, designElevationM][, remark]`
 */
export function parseStakeoutPointsCsv(csvText: string): OfflineStakeoutPoint[] {
  const points: OfflineStakeoutPoint[] = []
  const lines = csvText.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const cols = line
      .split(/[,，;\t]+/)
      .map((s) => s.trim())
    if (cols.length < 3) continue
    const pointId = cols[0]
    const xNorthM = Number(cols[1])
    const yEastM = Number(cols[2])
    if (!pointId || !Number.isFinite(xNorthM) || !Number.isFinite(yEastM)) {
      // Skip header lines or malformed rows
      continue
    }
    const elevRaw = cols[3]
    const parsedElev = elevRaw !== undefined && elevRaw !== '' && elevRaw !== '-' ? Number(elevRaw) : undefined
    const designElevationM = parsedElev !== undefined && Number.isFinite(parsedElev) ? parsedElev : undefined
    const remark = cols.slice(4).join(' ').trim() || undefined
    points.push({
      pointId,
      xNorthM: roundTo(xNorthM, 4),
      yEastM: roundTo(yEastM, 4),
      ...(designElevationM !== undefined ? { designElevationM: roundTo(designElevationM, 4) } : {}),
      ...(remark ? { remark } : {})
    })
  }
  return points
}

// ==================== Deterministic Frey i-Angle Evaluation ====================

function resolveOfflineIAngleLimit(grade?: OfflineFieldMonitoringGrade | HeightGradePresetId): {
  limitArcsec: number
  standardRef: string
} {
  switch (grade) {
    case 'grade-3':
    case 'grade-4':
    case 'leveling-grade-3':
    case 'leveling-grade-4':
    case 'municipal-ordinary-leveling':
    case 'trig-height-grade-4':
      return {
        limitArcsec: 20,
        standardRef: 'GB/T 12898-2009 / GB 50026-2020（三、四等水准 |i| ≤ 20″，日漂移 < 3″）'
      }
    default:
      return {
        limitArcsec: 15,
        standardRef: 'GB/T 12897-2006 / GB/T 50308-2017（一、二等及监测Ⅱ级水准 |i| ≤ 15″，日漂移 < 3″）'
      }
  }
}

function validateEmbeddedIAngleRecord(
  record: OfflineFieldIAngleRecord,
  index: number,
  defaultGrade?: OfflineFieldMonitoringGrade
): OfflineFieldIAngleValidationItem {
  const instrumentId = record.instrumentId?.trim() || `LVL-${String(index + 1).padStart(2, '0')}`
  const effectiveGrade = record.grade ?? defaultGrade ?? 'monitoring-2'
  const { limitArcsec, standardRef } = resolveOfflineIAngleLimit(effectiveGrade)
  const driftLimitArcsec = 3

  const validInputs =
    Number.isFinite(record.a1Mm) &&
    Number.isFinite(record.b1Mm) &&
    Number.isFinite(record.a2Mm) &&
    Number.isFinite(record.b2Mm) &&
    Number.isFinite(record.distanceM) &&
    record.distanceM > 0

  if (!validInputs) {
    return {
      index,
      instrumentId,
      deltaH1Mm: 0,
      deltaH2Mm: 0,
      discrepancyMm: 0,
      distanceM: Number.isFinite(record.distanceM) ? record.distanceM : 0,
      iAngleArcsec: Number.NaN,
      absIAngleArcsec: Number.NaN,
      limitArcsec,
      iAnglePassed: false,
      driftLimitArcsec,
      driftPassed: false,
      passed: false,
      status: 'FAIL',
      reportedMismatch: true,
      standardRef,
      recommendationZh: `${instrumentId} i 角原始读数或尺间距 D 无效（要求有限数值且 D > 0 m），请核查外业记录！`
    }
  }

  const deltaH1Mm = roundTo(record.a1Mm - record.b1Mm, 4)
  const deltaH2Mm = roundTo(record.a2Mm - record.b2Mm, 4)
  const discrepancyMm = roundTo(deltaH1Mm - deltaH2Mm, 4)
  const rawIAngle = ((deltaH1Mm - deltaH2Mm) / (record.distanceM * 1000)) * OFFLINE_ARCSEC_PER_RADIAN
  const iAngleArcsec = roundTo(rawIAngle, 2)
  const absIAngleArcsec = roundTo(Math.abs(rawIAngle), 2)
  const iAnglePassed = Math.abs(rawIAngle) <= limitArcsec

  const hasPrev = record.previousIAngleArcsec !== undefined && Number.isFinite(record.previousIAngleArcsec)
  const dailyDriftArcsec = hasPrev ? roundTo(Math.abs(rawIAngle - record.previousIAngleArcsec!), 2) : undefined
  const driftPassed = hasPrev ? Math.abs(rawIAngle - record.previousIAngleArcsec!) < driftLimitArcsec : true
  const passed = iAnglePassed && driftPassed

  const nearLimit =
    passed &&
    (absIAngleArcsec >= limitArcsec * 0.8 ||
      (dailyDriftArcsec !== undefined && dailyDriftArcsec >= driftLimitArcsec * 0.8))
  const status: 'PASS' | 'WARN' | 'FAIL' = !passed ? 'FAIL' : nearLimit ? 'WARN' : 'PASS'

  const reportedMismatch =
    (record.reportedIAngleArcsec !== undefined &&
      Number.isFinite(record.reportedIAngleArcsec) &&
      Math.abs(record.reportedIAngleArcsec - iAngleArcsec) > 0.25) ||
    (record.reportedPassed !== undefined && record.reportedPassed !== passed)

  let recommendationZh: string
  if (!iAnglePassed && !driftPassed) {
    recommendationZh = `${instrumentId} 水准仪 i 角 ${iAngleArcsec.toFixed(2)}″ 超限（限差 ±${limitArcsec}″），且单日漂移 ${dailyDriftArcsec!.toFixed(2)}″（限差 < ${driftLimitArcsec}″），严禁直接采纳该班次高程数据！`
  } else if (!iAnglePassed) {
    recommendationZh = `${instrumentId} 水准仪 i 角 ${iAngleArcsec.toFixed(2)}″ 超限（限差 ±${limitArcsec}″），请校正仪器并复核本班次水准高差！`
  } else if (!driftPassed) {
    recommendationZh = `${instrumentId} i 角单日漂移 ${dailyDriftArcsec!.toFixed(2)}″ ≥ ${driftLimitArcsec}″，请排查脚架与补偿器稳定性并复测！`
  } else if (status === 'WARN') {
    recommendationZh = `${instrumentId} i 角 ${iAngleArcsec.toFixed(2)}″ 合格但接近限差（±${limitArcsec}″），请注意控制前后视距差并及时复校。`
  } else {
    recommendationZh = `${instrumentId} i 角 ${iAngleArcsec.toFixed(2)}″ 合格（限差 ±${limitArcsec}″${dailyDriftArcsec !== undefined ? `，日漂移 ${dailyDriftArcsec.toFixed(2)}″ < 3″` : ''}）。`
  }

  return {
    index,
    instrumentId,
    deltaH1Mm,
    deltaH2Mm,
    discrepancyMm,
    distanceM: record.distanceM,
    iAngleArcsec,
    absIAngleArcsec,
    limitArcsec,
    iAnglePassed,
    ...(hasPrev ? { previousIAngleArcsec: record.previousIAngleArcsec } : {}),
    ...(dailyDriftArcsec !== undefined ? { dailyDriftArcsec } : {}),
    driftLimitArcsec,
    driftPassed,
    passed,
    status,
    reportedMismatch,
    standardRef,
    recommendationZh
  }
}

// ==================== Standalone Zero-CDN Offline HTML Generator ====================

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function sanitizeFileSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned.slice(0, 48) || 'tunnel-shift'
}

function buildInlinePwaManifestDataUri(packet: OfflineFieldShiftPacketV1): string {
  const offlineIconSvg =
    '<svg viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><path d="M14 44 L32 16 L50 44 Z" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linejoin="round"/><circle cx="32" cy="35" r="5" fill="#10b981"/></svg>'
  const iconDataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(offlineIconSvg)}`
  const manifest = {
    name: `RailWise 离线隧道外业伴侣 · ${packet.shiftName}`,
    short_name: '隧道外业伴侣',
    display: 'standalone',
    background_color: '#0f172a',
    theme_color: '#0f172a',
    description: `${packet.projectName} · ${packet.shiftName} 零信号离线外业采集包`,
    icons: [{ src: iconDataUri, sizes: '64x64', type: 'image/svg+xml' }]
  }
  return `data:application/manifest+json;charset=utf-8,${encodeURIComponent(JSON.stringify(manifest))}`
}

function buildInlineFaviconDataUri(): string {
  const svg =
    '<svg viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f172a"/><path d="M14 44 L32 16 L50 44 Z" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linejoin="round"/><circle cx="32" cy="35" r="5" fill="#10b981"/></svg>'
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function buildStandaloneOfflineHtml(packet: OfflineFieldShiftPacketV1): string {
  const manifestHref = buildInlinePwaManifestDataUri(packet)
  const faviconHref = buildInlineFaviconDataUri()
  const lineLabel = LINE_TYPE_LABELS[packet.lineType] ?? packet.lineType
  const gradeLabel = MONITORING_GRADE_LABELS[packet.monitoringGrade] ?? packet.monitoringGrade
  const embeddedPacketJson = escapeJsonForInlineScript(packet)
  const titleText = escapeHtml(`RailWise 离线隧道伴侣 · ${packet.shiftName}`)

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover">
<meta name="theme-color" content="#0f172a">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>${titleText}</title>
<link rel="manifest" href="${manifestHref}">
<link rel="icon" href="${faviconHref}">
<style>
:root{--bg:#0f172a;--card:#1e293b;--subtle:#162033;--border:#334155;--ink:#f8fafc;--muted:#94a3b8;--accent:#38bdf8;--accent-bg:#0284c7;--pass:#10b981;--warn:#f59e0b;--fail:#ef4444;}
body.light{--bg:#f1f5f9;--card:#ffffff;--subtle:#f8fafc;--border:#cbd5e1;--ink:#0f172a;--muted:#475569;--accent:#0369a1;--accent-bg:#0284c7;--pass:#059669;--warn:#d97706;--fail:#dc2626;}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.5;padding-bottom:96px;}
.wrap{max-width:860px;margin:0 auto;padding:12px;}
.header{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:12px;}
.header-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;}
.title{margin:0;font-size:17px;font-weight:700;}
.meta{margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--muted);}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);background:var(--subtle);font-size:11.5px;}
.pill.pass{border-color:var(--pass);color:var(--pass);}
.pill.warn{border-color:var(--warn);color:var(--warn);}
.pill.fail{border-color:var(--fail);color:var(--fail);}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;}
.tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px;}
.tab-btn{min-height:44px;border:1px solid var(--border);border-radius:10px;background:var(--card);color:var(--muted);font-weight:600;font-size:12.5px;padding:6px;cursor:pointer;}
.tab-btn.active{background:var(--accent-bg);border-color:var(--accent);color:#fff;}
.card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:12px;}
.card h2{margin:0 0 10px 0;font-size:15px;}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
.grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;}
@media (max-width:560px){.grid3{grid-template-columns:repeat(2,minmax(0,1fr));}.tabs{grid-template-columns:repeat(2,1fr);}}
label.field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);}
input[type="text"],input[type="number"],textarea{width:100%;min-height:42px;padding:8px 10px;border-radius:10px;border:1px solid var(--border);background:var(--subtle);color:var(--ink);font-size:14px;}
textarea{min-height:72px;resize:vertical;}
button.btn{min-height:44px;padding:8px 14px;border-radius:10px;border:1px solid var(--border);background:var(--subtle);color:var(--ink);font-weight:600;font-size:13.5px;cursor:pointer;}
button.btn.primary{background:var(--accent-bg);border-color:var(--accent);color:#fff;}
button.btn.danger{border-color:var(--fail);color:var(--fail);}
button.btn.sm{min-height:34px;padding:4px 10px;font-size:12px;}
.table-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:10px;}
table{width:100%;border-collapse:collapse;font-size:12.5px;}
th,td{padding:8px 10px;border-bottom:1px solid var(--border);text-align:left;white-space:nowrap;}
th{background:var(--subtle);color:var(--muted);font-weight:600;}
.chk-item{display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--border);border-radius:10px;background:var(--subtle);margin-bottom:8px;}
.chk-item input[type="checkbox"]{width:22px;height:22px;margin-top:2px;flex-shrink:0;accent-color:var(--pass);}
.status-box{padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--subtle);margin-top:10px;}
.status-box.pass{border-color:var(--pass);}
.status-box.warn{border-color:var(--warn);}
.status-box.fail{border-color:var(--fail);}
.seg-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;}
.seg-btn{min-height:36px;padding:4px 10px;border-radius:8px;border:1px solid var(--border);background:var(--subtle);color:var(--muted);cursor:pointer;font-size:12.5px;}
.seg-btn.active{background:var(--accent-bg);border-color:var(--accent);color:#fff;}
.thumb{max-width:140px;max-height:110px;border-radius:8px;border:1px solid var(--border);margin-top:6px;display:block;}
.rec-row{padding:10px;border:1px solid var(--border);border-radius:10px;background:var(--subtle);margin-top:8px;display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap;}
.sticky-bar{position:fixed;left:0;right:0;bottom:0;background:var(--card);border-top:1px solid var(--border);padding:10px 12px;z-index:20;}
.sticky-inner{max-width:860px;margin:0 auto;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;}
.hidden{display:none!important;}
.muted{color:var(--muted);font-size:12px;}
</style>
</head>
<body>
<div class="wrap">
  <header class="header">
    <div class="header-top">
      <div>
        <h1 class="title">${escapeHtml(packet.projectName)} · ${escapeHtml(packet.shiftName)}</h1>
        <div class="meta">
          <span class="pill">零信号离线模式</span>
          <span class="pill">${escapeHtml(lineLabel)}</span>
          <span class="pill">${escapeHtml(gradeLabel)}</span>
          ${packet.tunnelSection ? `<span class="pill">区段：${escapeHtml(packet.tunnelSection)}</span>` : ''}
          <span class="pill mono">包编号：${escapeHtml(packet.packetId)}</span>
        </div>
      </div>
      <button type="button" class="btn sm" id="themeToggleBtn">切换高对比明暗</button>
    </div>
    <div class="meta" style="margin-top:8px;">
      <span class="mono">母包 SHA-256：${escapeHtml(packet.manifestSha256)}</span>
      <span id="saveIndicator" class="pill pass">本地缓存已就绪</span>
    </div>
  </header>

  <nav class="tabs" role="tablist" aria-label="离线伴侣功能页签">
    <button type="button" class="tab-btn active" data-tab="stakeout">放样与限差</button>
    <button type="button" class="tab-btn" data-tab="checklist">安全与气象</button>
    <button type="button" class="tab-btn" data-tab="iangle">离线 i 角检校</button>
    <button type="button" class="tab-btn" data-tab="burial">埋设巡检拍照</button>
  </nav>

  <!-- Panel 1: Stakeout & Offline Standards -->
  <section id="panel-stakeout">
    <div class="card">
      <h2>放样坐标与控制点表（共 ${packet.stakeoutPoints.length} 点）</h2>
      <input type="text" id="stakeoutSearch" placeholder="按点号或备注快速检索..." style="margin-bottom:10px;">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>完成</th>
              <th>点号</th>
              <th>X 北坐标 (m)</th>
              <th>Y 东坐标 (m)</th>
              <th>设计高程 (m)</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody id="stakeoutTbody"></tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <h2>离线规范限差速查（${escapeHtml(packet.offlineTolerances.standardSummaryLabel)}）</h2>
      <div class="meta" style="margin-bottom:10px;">
        <span class="pill">i 角限差：±${packet.offlineTolerances.iAngleLimitArcsec}″</span>
        <span class="pill">i 角日漂移：&lt; ${packet.offlineTolerances.iAngleDailyDriftLimitArcsec}″</span>
        <span class="pill">全站仪 2C 互差：≤ ${packet.offlineTolerances.twoCLimitArcsec}″</span>
        <span class="pill">最大视线长：≤ ${packet.offlineTolerances.maxSightLengthM} m</span>
        <span class="pill">前后视距差：≤ ${packet.offlineTolerances.maxSightImbalanceM} m</span>
        <span class="pill">水准闭合差：${escapeHtml(packet.offlineTolerances.heightClosureFormula)}</span>
      </div>
      <div id="standardsList"></div>
    </div>
  </section>

  <!-- Panel 2: Safety Checklist & Tunnel Meteorology -->
  <section id="panel-checklist" class="hidden">
    <div class="card">
      <h2>天窗点安全与开测前核查清单（<span id="chkProgressText">0/0</span>）</h2>
      <div id="checklistContainer"></div>
    </div>
    <div class="card">
      <h2>隧道洞内气象与班次记录</h2>
      <div class="grid3">
        <label class="field">温度 (℃)<input type="number" step="0.1" id="metTemp" placeholder="如 18.5"></label>
        <label class="field">气压 (hPa)<input type="number" step="0.1" id="metPressure" placeholder="如 1012.3"></label>
        <label class="field">相对湿度 (%)<input type="number" step="1" id="metHumidity" placeholder="如 78"></label>
      </div>
      <div class="grid2" style="margin-top:10px;">
        <label class="field">作业员姓名<input type="text" id="operatorNameInput" placeholder="输入现场测量员"></label>
        <label class="field">洞内通风与照明状况<input type="text" id="metVentilation" placeholder="如 机械通风正常、无积水"></label>
      </div>
      <label class="field" style="margin-top:10px;">班次现场综合备注<textarea id="fieldNotesInput" placeholder="记录隧道工况、施工干扰、异常点位复测说明..."></textarea></label>
    </div>
  </section>

  <!-- Panel 3: Offline Leveling i-Angle Calculator -->
  <section id="panel-iangle" class="hidden">
    <div class="card">
      <h2>离线水准仪 i 角检验计算器（Frey A-B-B-A 双站法，限差 ±${packet.offlineTolerances.iAngleLimitArcsec}″）</h2>
      <div class="grid3">
        <label class="field">仪器编号<input type="text" id="iaInstId" value="LVL-01"></label>
        <label class="field">尺间距 D (m)<input type="number" step="0.1" id="iaDist" value="50"></label>
        <label class="field">前日 i 角 (″, 可选)<input type="number" step="0.01" id="iaPrev" placeholder="如 3.2"></label>
        <label class="field">中点后视 a1 (mm)<input type="number" step="0.01" id="iaA1" value="1520.4"></label>
        <label class="field">中点前视 b1 (mm)<input type="number" step="0.01" id="iaB1" value="1310.2"></label>
        <label class="field">偏站后视 a2 (mm)<input type="number" step="0.01" id="iaA2" value="1605.0"></label>
        <label class="field">偏站前视 b2 (mm)<input type="number" step="0.01" id="iaB2" value="1396.0"></label>
      </div>
      <div id="iaLivePreview" class="status-box"></div>
      <div style="margin-top:10px;">
        <button type="button" class="btn primary" id="iaAddBtn">保存本次 i 角检校记录</button>
      </div>
      <div id="iaRecordsList"></div>
    </div>
  </section>

  <!-- Panel 4: Burial / Site Inspection + Camera Photo Capture -->
  <section id="panel-burial" class="hidden">
    <div class="card">
      <h2>测点埋设验收 / 现场巡检与拍照留痕</h2>
      <div class="grid2">
        <label class="field">测点编号<input type="text" id="burialPointId" placeholder="如 ZDC-01 或 DB-05"></label>
        <label class="field">照片说明<input type="text" id="burialPhotoCaption" placeholder="如 道床右侧强制标志近景"></label>
      </div>
      <div style="margin-top:10px;">
        <div class="muted">测点现场状态</div>
        <div class="seg-row" id="burialStatusGroup">
          <button type="button" class="seg-btn active" data-status="intact">完好</button>
          <button type="button" class="seg-btn" data-status="newly-buried">新埋设</button>
          <button type="button" class="seg-btn" data-status="replaced">损坏换点</button>
          <button type="button" class="seg-btn" data-status="damaged">轻微受损</button>
          <button type="button" class="seg-btn" data-status="missing">缺失/遮挡</button>
        </div>
      </div>
      <div class="meta" style="margin-top:10px;">
        <label class="pill"><input type="checkbox" id="burialStable" checked> 埋设稳固</label>
        <label class="pill"><input type="checkbox" id="burialCap" checked> 保护帽完好</label>
        <label class="pill"><input type="checkbox" id="burialSketch" checked> 点之记已核对</label>
      </div>
      <label class="field" style="margin-top:10px;">
        现场拍照留痕（调用手机相机或相册，自动压缩为离线 Base64）
        <input type="file" id="burialPhotoInput" accept="image/*" capture="environment">
      </label>
      <div id="burialPhotoPreviewWrap" class="muted"></div>
      <label class="field" style="margin-top:10px;">巡检/埋设备注<textarea id="burialRemark" placeholder="记录周边施工扰动、渗漏水或补埋坐标说明..."></textarea></label>
      <div style="margin-top:10px;">
        <button type="button" class="btn primary" id="burialSaveBtn">保存测点巡检记录</button>
      </div>
      <div id="burialList"></div>
    </div>
  </section>

  <!-- Signed Return Export Preview Modal Card -->
  <section id="exportPreviewCard" class="card hidden">
    <h2>已生成 SHA-256 签名回传数据包（.json）</h2>
    <div class="meta" style="margin-bottom:8px;">
      <span class="pill pass mono" id="exportShaBadge"></span>
      <button type="button" class="btn sm primary" id="copyReturnJsonBtn">复制回传 JSON</button>
      <button type="button" class="btn sm" id="redownloadReturnJsonBtn">再次下载 .json</button>
    </div>
    <textarea id="exportJsonTextarea" class="mono" rows="6" readonly></textarea>
  </section>
</div>

<div class="sticky-bar">
  <div class="sticky-inner">
    <div class="meta" id="stickyStats"></div>
    <button type="button" class="btn primary" id="exportReturnBtn">导出回传数据包 (.json)</button>
  </div>
</div>

<script>
(function () {
  var PACKET_DATA = ${embeddedPacketJson};
  var STORAGE_KEY = 'railwise_offline_field_v1_' + PACKET_DATA.manifestSha256.slice(0, 16);
  var ARCSEC_PER_RADIAN = 206264.806;

  // Pure JS FIPS 180-4 SHA-256 (works on file:// mobile origins without crypto.subtle)
  var K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];
  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) { c = ((c - 0xd800) << 10) + (c2 - 0xdc00) + 0x10000; i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }
  function sha256Hex(str) {
    var bytes = utf8Bytes(str);
    var bitLen = bytes.length * 8;
    var paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    var buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296), false);
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
    var h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
    var w = new Uint32Array(64);
    for (var off = 0; off < paddedLen; off += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (var j = 16; j < 64; j++) {
        var s0 = (rotr(w[j-15], 7) ^ rotr(w[j-15], 18) ^ (w[j-15] >>> 3)) >>> 0;
        var s1 = (rotr(w[j-2], 17) ^ rotr(w[j-2], 19) ^ (w[j-2] >>> 10)) >>> 0;
        w[j] = (w[j-16] + s0 + w[j-7] + s1) >>> 0;
      }
      var a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
      for (var t = 0; t < 64; t++) {
        var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
        var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
      }
      h0=(h0+a)>>>0; h1=(h1+b)>>>0; h2=(h2+c)>>>0; h3=(h3+d)>>>0;
      h4=(h4+e)>>>0; h5=(h5+f)>>>0; h6=(h6+g)>>>0; h7=(h7+h)>>>0;
    }
    return [h0,h1,h2,h3,h4,h5,h6,h7].map(function(n){ return n.toString(16).padStart(8,'0'); }).join('');
  }
  function sortCanonical(val) {
    if (val === null || typeof val !== 'object') {
      if (typeof val === 'number' && !isFinite(val)) return null;
      return val;
    }
    if (Array.isArray(val)) return val.map(function(v){ return v === undefined ? null : sortCanonical(v); });
    var out = {};
    Object.keys(val).sort().forEach(function(k){
      if (val[k] !== undefined) out[k] = sortCanonical(val[k]);
    });
    return out;
  }
  function canonicalizeJson(val) { return JSON.stringify(sortCanonical(val)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function roundTo(v, d) { var f = Math.pow(10, d); return Math.round(v * f) / f; }

  var defaultState = {
    operatorName: PACKET_DATA.operatorName || '',
    stakeoutDone: {},
    checklistState: {},
    meteorology: { temperatureC: '', pressureHpa: '', humidityPct: '', tunnelVentilation: '' },
    fieldNotes: '',
    iAngleRecords: [],
    burialInspections: []
  };

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(defaultState));
      var parsed = JSON.parse(raw);
      return Object.assign(JSON.parse(JSON.stringify(defaultState)), parsed);
    } catch (e) {
      return JSON.parse(JSON.stringify(defaultState));
    }
  }
  var state = loadState();
  var pendingPhotoDataUrl = '';
  var currentBurialStatus = 'intact';
  var lastExportedJsonText = '';
  var lastExportedFilename = '';

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      var ind = document.getElementById('saveIndicator');
      if (ind) ind.textContent = '已自动保存 ' + new Date().toTimeString().slice(0, 8);
    } catch (e) {
      var ind2 = document.getElementById('saveIndicator');
      if (ind2) ind2.textContent = '离线内存模式（存储受限）';
    }
    renderStickyStats();
  }

  function renderStakeout() {
    var q = (document.getElementById('stakeoutSearch').value || '').trim().toLowerCase();
    var tbody = document.getElementById('stakeoutTbody');
    var rows = PACKET_DATA.stakeoutPoints.filter(function(pt){
      if (!q) return true;
      return (pt.pointId + ' ' + (pt.remark || '') + ' ' + (pt.chainage || '')).toLowerCase().indexOf(q) >= 0;
    });
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">暂无匹配的放样点</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map(function(pt){
      var done = !!state.stakeoutDone[pt.pointId];
      return '<tr>' +
        '<td><input type="checkbox" data-stakeout-id="' + esc(pt.pointId) + '" ' + (done ? 'checked' : '') + '></td>' +
        '<td class="mono"><strong>' + esc(pt.pointId) + '</strong></td>' +
        '<td class="mono">' + Number(pt.xNorthM).toFixed(4) + '</td>' +
        '<td class="mono">' + Number(pt.yEastM).toFixed(4) + '</td>' +
        '<td class="mono">' + (pt.designElevationM != null ? Number(pt.designElevationM).toFixed(4) : '—') + '</td>' +
        '<td>' + esc(pt.remark || pt.chainage || '—') + '</td>' +
      '</tr>';
    }).join('');
    tbody.querySelectorAll('input[data-stakeout-id]').forEach(function(cb){
      cb.addEventListener('change', function(){
        state.stakeoutDone[cb.getAttribute('data-stakeout-id')] = cb.checked;
        saveState();
      });
    });
  }

  function renderStandards() {
    var el = document.getElementById('standardsList');
    el.innerHTML = PACKET_DATA.standardsSummary.map(function(s){
      return '<div class="rec-row" style="display:block;">' +
        '<div><strong>' + esc(s.canonicalCitation || (s.code + ' ' + s.section)) + '</strong></div>' +
        '<div class="muted" style="margin-top:4px;">' + esc(s.summary) + '</div>' +
      '</div>';
    }).join('');
  }

  function renderChecklist() {
    var el = document.getElementById('checklistContainer');
    var doneCount = 0;
    el.innerHTML = PACKET_DATA.checklistItems.map(function(item){
      var entry = state.checklistState[item.id] || { checked: false, note: '' };
      if (entry.checked) doneCount++;
      return '<div class="chk-item">' +
        '<input type="checkbox" data-chk-id="' + esc(item.id) + '" ' + (entry.checked ? 'checked' : '') + '>' +
        '<div style="flex:1;min-width:0;">' +
          '<div><strong>' + esc(item.title) + '</strong> ' +
            (item.mandatory ? '<span class="pill warn">必查</span>' : '') +
          '</div>' +
          (item.standardRef ? '<div class="muted">' + esc(item.standardRef) + '</div>' : '') +
          '<input type="text" data-chk-note="' + esc(item.id) + '" value="' + esc(entry.note || '') + '" placeholder="可选现场备注..." style="margin-top:6px;min-height:34px;font-size:12.5px;">' +
        '</div>' +
      '</div>';
    }).join('');
    document.getElementById('chkProgressText').textContent = doneCount + '/' + PACKET_DATA.checklistItems.length;
    el.querySelectorAll('input[data-chk-id]').forEach(function(cb){
      cb.addEventListener('change', function(){
        var id = cb.getAttribute('data-chk-id');
        var prev = state.checklistState[id] || { checked: false, note: '' };
        state.checklistState[id] = { checked: cb.checked, checkedAtIso: cb.checked ? new Date().toISOString() : undefined, note: prev.note || '' };
        saveState();
        renderChecklist();
      });
    });
    el.querySelectorAll('input[data-chk-note]').forEach(function(inp){
      inp.addEventListener('input', function(){
        var id = inp.getAttribute('data-chk-note');
        var prev = state.checklistState[id] || { checked: false, note: '' };
        state.checklistState[id] = Object.assign({}, prev, { note: inp.value });
        saveState();
      });
    });
  }

  function computeIAngleLive() {
    var a1 = Number(document.getElementById('iaA1').value);
    var b1 = Number(document.getElementById('iaB1').value);
    var a2 = Number(document.getElementById('iaA2').value);
    var b2 = Number(document.getElementById('iaB2').value);
    var dist = Number(document.getElementById('iaDist').value);
    var prevRaw = document.getElementById('iaPrev').value.trim();
    var prev = prevRaw !== '' ? Number(prevRaw) : undefined;
    var limit = PACKET_DATA.offlineTolerances.iAngleLimitArcsec || 15;
    var box = document.getElementById('iaLivePreview');
    if (![a1, b1, a2, b2, dist].every(isFinite) || dist <= 0) {
      box.className = 'status-box fail';
      box.innerHTML = '请输入有效数值（尺间距 D > 0 m）';
      return null;
    }
    var dh1 = roundTo(a1 - b1, 4);
    var dh2 = roundTo(a2 - b2, 4);
    var rawI = ((dh1 - dh2) / (dist * 1000)) * ARCSEC_PER_RADIAN;
    var iVal = roundTo(rawI, 2);
    var iPass = Math.abs(rawI) <= limit;
    var drift = prev !== undefined && isFinite(prev) ? roundTo(Math.abs(rawI - prev), 2) : undefined;
    var driftPass = drift === undefined ? true : Math.abs(rawI - prev) < 3;
    var passed = iPass && driftPass;
    box.className = 'status-box ' + (passed ? 'pass' : 'fail');
    box.innerHTML =
      '<div class="mono"><strong>Δh1 = ' + dh1.toFixed(2) + ' mm · Δh2 = ' + dh2.toFixed(2) + ' mm · i = ' + iVal.toFixed(2) + '″（限差 ±' + limit + '″）</strong></div>' +
      '<div class="muted">' +
        (drift !== undefined ? '单日漂移 = ' + drift.toFixed(2) + '″（限差 < 3″） · ' : '') +
        (passed ? '判定：合格，可保存记录并投入观测' : '判定：超限，严禁直接用于外业，请立即校正水准仪！') +
      '</div>';
    return {
      instrumentId: document.getElementById('iaInstId').value.trim() || 'LVL-01',
      a1Mm: a1, b1Mm: b1, a2Mm: a2, b2Mm: b2, distanceM: dist,
      grade: PACKET_DATA.monitoringGrade,
      previousIAngleArcsec: prev !== undefined && isFinite(prev) ? prev : undefined,
      reportedIAngleArcsec: iVal,
      reportedPassed: passed,
      measuredAtIso: new Date().toISOString()
    };
  }

  function renderIAngleRecords() {
    var list = document.getElementById('iaRecordsList');
    if (!state.iAngleRecords.length) {
      list.innerHTML = '<div class="muted" style="margin-top:8px;">尚未保存本班次 i 角记录（建议开测前至少保存 1 组）</div>';
      return;
    }
    list.innerHTML = state.iAngleRecords.map(function(rec, idx){
      return '<div class="rec-row">' +
        '<div>' +
          '<div class="mono"><strong>' + esc(rec.instrumentId || 'LVL') + '</strong> · i = ' + Number(rec.reportedIAngleArcsec || 0).toFixed(2) + '″ · D = ' + rec.distanceM + ' m ' +
            '<span class="pill ' + (rec.reportedPassed ? 'pass' : 'fail') + '">' + (rec.reportedPassed ? '合格' : '超限') + '</span></div>' +
          '<div class="muted mono">a1=' + rec.a1Mm + ', b1=' + rec.b1Mm + ', a2=' + rec.a2Mm + ', b2=' + rec.b2Mm + '</div>' +
        '</div>' +
        '<button type="button" class="btn sm danger" data-del-ia="' + idx + '">删除</button>' +
      '</div>';
    }).join('');
    list.querySelectorAll('button[data-del-ia]').forEach(function(btn){
      btn.addEventListener('click', function(){
        state.iAngleRecords.splice(Number(btn.getAttribute('data-del-ia')), 1);
        saveState();
        renderIAngleRecords();
      });
    });
  }

  function compressPhotoFile(file, callback) {
    var reader = new FileReader();
    reader.onload = function () {
      var rawDataUrl = String(reader.result || '');
      try {
        var img = new Image();
        img.onload = function () {
          try {
            var maxSide = 960;
            var scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            var ctx = canvas.getContext('2d');
            if (!ctx) { callback(rawDataUrl); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            callback(canvas.toDataURL('image/jpeg', 0.72));
          } catch (e) { callback(rawDataUrl); }
        };
        img.onerror = function () { callback(rawDataUrl); };
        img.src = rawDataUrl;
      } catch (e) { callback(rawDataUrl); }
    };
    reader.readAsDataURL(file);
  }

  function renderBurialList() {
    var list = document.getElementById('burialList');
    if (!state.burialInspections.length) {
      list.innerHTML = '<div class="muted" style="margin-top:8px;">尚未记录测点埋设/巡检与拍照证据</div>';
      return;
    }
    list.innerHTML = state.burialInspections.map(function(rec, idx){
      return '<div class="rec-row">' +
        '<div>' +
          '<div><strong class="mono">' + esc(rec.pointId) + '</strong> <span class="pill">' + esc(rec.status) + '</span> ' +
            (rec.photoDataUrl ? '<span class="pill pass">已附照片</span>' : '<span class="pill warn">缺照片</span>') +
          '</div>' +
          (rec.remark ? '<div class="muted">' + esc(rec.remark) + '</div>' : '') +
          (rec.photoDataUrl ? '<img class="thumb" src="' + esc(rec.photoDataUrl) + '" alt="' + esc(rec.pointId) + '">' : '') +
        '</div>' +
        '<button type="button" class="btn sm danger" data-del-burial="' + idx + '">删除</button>' +
      '</div>';
    }).join('');
    list.querySelectorAll('button[data-del-burial]').forEach(function(btn){
      btn.addEventListener('click', function(){
        state.burialInspections.splice(Number(btn.getAttribute('data-del-burial')), 1);
        saveState();
        renderBurialList();
      });
    });
  }

  function renderStickyStats() {
    var checked = PACKET_DATA.checklistItems.filter(function(item){
      return state.checklistState[item.id] && state.checklistState[item.id].checked;
    }).length;
    var photos = state.burialInspections.filter(function(b){ return !!b.photoDataUrl; }).length;
    document.getElementById('stickyStats').innerHTML =
      '<span class="pill">核查 ' + checked + '/' + PACKET_DATA.checklistItems.length + '</span>' +
      '<span class="pill">i角 ' + state.iAngleRecords.length + ' 组</span>' +
      '<span class="pill">拍照 ' + photos + ' 张</span>';
  }

  function buildSignedReturnPacket() {
    var temp = state.meteorology.temperatureC !== '' ? Number(state.meteorology.temperatureC) : undefined;
    var pres = state.meteorology.pressureHpa !== '' ? Number(state.meteorology.pressureHpa) : undefined;
    var hum = state.meteorology.humidityPct !== '' ? Number(state.meteorology.humidityPct) : undefined;
    var meteorology = {};
    if (temp !== undefined && isFinite(temp)) meteorology.temperatureC = temp;
    if (pres !== undefined && isFinite(pres)) meteorology.pressureHpa = pres;
    if (hum !== undefined && isFinite(hum)) meteorology.humidityPct = hum;
    if (state.meteorology.tunnelVentilation) meteorology.tunnelVentilation = state.meteorology.tunnelVentilation;
    if (Object.keys(meteorology).length > 0) meteorology.measuredAtIso = new Date().toISOString();

    var checklistResponses = PACKET_DATA.checklistItems.map(function(item){
      var st = state.checklistState[item.id] || { checked: false, note: '' };
      var row = { id: item.id, title: item.title, mandatory: !!item.mandatory, checked: !!st.checked };
      if (st.checkedAtIso) row.checkedAtIso = st.checkedAtIso;
      if (st.note && st.note.trim()) row.note = st.note.trim();
      return row;
    });

    var payload = {
      schemaVersion: '1.0',
      packetKind: 'railwise-offline-field-return-v1',
      parentPacketId: PACKET_DATA.packetId,
      parentPacketSha256: PACKET_DATA.manifestSha256,
      projectName: PACKET_DATA.projectName,
      shiftName: PACKET_DATA.shiftName,
      lineType: PACKET_DATA.lineType,
      monitoringGrade: PACKET_DATA.monitoringGrade,
      exportedAtIso: new Date().toISOString(),
      iAngleRecords: state.iAngleRecords,
      checklistResponses: checklistResponses,
      burialInspections: state.burialInspections,
      stakeoutCompletedIds: Object.keys(state.stakeoutDone || {}).filter(function(k){ return !!state.stakeoutDone[k]; }).sort()
    };
    if (PACKET_DATA.projectCode) payload.projectCode = PACKET_DATA.projectCode;
    if (PACKET_DATA.tunnelSection) payload.tunnelSection = PACKET_DATA.tunnelSection;
    if (state.operatorName && state.operatorName.trim()) payload.operatorName = state.operatorName.trim();
    if (Object.keys(meteorology).length > 0) payload.meteorology = meteorology;
    if (state.fieldNotes && state.fieldNotes.trim()) payload.fieldNotes = state.fieldNotes.trim();

    var returnSha256 = sha256Hex(canonicalizeJson(payload));
    return Object.assign({}, payload, { returnSha256: returnSha256 });
  }

  function triggerDownload(text, filename) {
    try {
      var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
    } catch (e) {}
  }

  // Event bindings
  document.querySelectorAll('.tab-btn').forEach(function(btn){
    btn.addEventListener('click', function(){
      var target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.toggle('active', b === btn); });
      ['stakeout','checklist','iangle','burial'].forEach(function(id){
        document.getElementById('panel-' + id).classList.toggle('hidden', id !== target);
      });
    });
  });

  document.getElementById('themeToggleBtn').addEventListener('click', function(){
    document.body.classList.toggle('light');
  });

  document.getElementById('stakeoutSearch').addEventListener('input', renderStakeout);

  document.getElementById('metTemp').value = state.meteorology.temperatureC || '';
  document.getElementById('metPressure').value = state.meteorology.pressureHpa || '';
  document.getElementById('metHumidity').value = state.meteorology.humidityPct || '';
  document.getElementById('metVentilation').value = state.meteorology.tunnelVentilation || '';
  document.getElementById('operatorNameInput').value = state.operatorName || '';
  document.getElementById('fieldNotesInput').value = state.fieldNotes || '';

  ['metTemp','metPressure','metHumidity','metVentilation','operatorNameInput','fieldNotesInput'].forEach(function(id){
    document.getElementById(id).addEventListener('input', function(){
      state.meteorology.temperatureC = document.getElementById('metTemp').value;
      state.meteorology.pressureHpa = document.getElementById('metPressure').value;
      state.meteorology.humidityPct = document.getElementById('metHumidity').value;
      state.meteorology.tunnelVentilation = document.getElementById('metVentilation').value;
      state.operatorName = document.getElementById('operatorNameInput').value;
      state.fieldNotes = document.getElementById('fieldNotesInput').value;
      saveState();
    });
  });

  ['iaInstId','iaDist','iaPrev','iaA1','iaB1','iaA2','iaB2'].forEach(function(id){
    document.getElementById(id).addEventListener('input', computeIAngleLive);
  });
  document.getElementById('iaAddBtn').addEventListener('click', function(){
    var rec = computeIAngleLive();
    if (!rec) return;
    state.iAngleRecords.push(rec);
    saveState();
    renderIAngleRecords();
  });

  document.querySelectorAll('#burialStatusGroup .seg-btn').forEach(function(btn){
    btn.addEventListener('click', function(){
      currentBurialStatus = btn.getAttribute('data-status');
      document.querySelectorAll('#burialStatusGroup .seg-btn').forEach(function(b){ b.classList.toggle('active', b === btn); });
    });
  });

  document.getElementById('burialPhotoInput').addEventListener('change', function(ev){
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    compressPhotoFile(file, function(dataUrl){
      pendingPhotoDataUrl = dataUrl;
      var kb = Math.round((dataUrl.length * 3) / 4 / 1024);
      document.getElementById('burialPhotoPreviewWrap').innerHTML =
        '<div>已压缩离线照片（约 ' + kb + ' KB）</div><img class="thumb" src="' + esc(dataUrl) + '" alt="预览">';
    });
  });

  document.getElementById('burialSaveBtn').addEventListener('click', function(){
    var pointId = document.getElementById('burialPointId').value.trim();
    if (!pointId) return;
    var rec = {
      pointId: pointId,
      status: currentBurialStatus,
      stable: document.getElementById('burialStable').checked,
      protectionCapOk: document.getElementById('burialCap').checked,
      sketchCompleted: document.getElementById('burialSketch').checked,
      capturedAtIso: new Date().toISOString()
    };
    var cap = document.getElementById('burialPhotoCaption').value.trim();
    var rem = document.getElementById('burialRemark').value.trim();
    if (pendingPhotoDataUrl) rec.photoDataUrl = pendingPhotoDataUrl;
    if (cap) rec.photoCaption = cap;
    if (rem) rec.remark = rem;
    state.burialInspections.push(rec);
    pendingPhotoDataUrl = '';
    document.getElementById('burialPointId').value = '';
    document.getElementById('burialPhotoCaption').value = '';
    document.getElementById('burialRemark').value = '';
    document.getElementById('burialPhotoInput').value = '';
    document.getElementById('burialPhotoPreviewWrap').innerHTML = '';
    saveState();
    renderBurialList();
  });

  document.getElementById('exportReturnBtn').addEventListener('click', function(){
    var signed = buildSignedReturnPacket();
    lastExportedJsonText = JSON.stringify(signed, null, 2);
    lastExportedFilename = 'railwise-return-' + PACKET_DATA.packetId + '.json';
    triggerDownload(lastExportedJsonText, lastExportedFilename);
    document.getElementById('exportShaBadge').textContent = 'SHA-256: ' + signed.returnSha256;
    document.getElementById('exportJsonTextarea').value = lastExportedJsonText;
    var card = document.getElementById('exportPreviewCard');
    card.classList.remove('hidden');
    card.scrollIntoView({ behavior: 'smooth' });
  });

  document.getElementById('redownloadReturnJsonBtn').addEventListener('click', function(){
    if (lastExportedJsonText) triggerDownload(lastExportedJsonText, lastExportedFilename || 'railwise-return.json');
  });
  document.getElementById('copyReturnJsonBtn').addEventListener('click', function(){
    if (lastExportedJsonText && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(lastExportedJsonText);
    }
  });

  renderStakeout();
  renderStandards();
  renderChecklist();
  computeIAngleLive();
  renderIAngleRecords();
  renderBurialList();
  renderStickyStats();
})();
</script>
</body>
</html>
`
}

// ==================== Public API: Build, Sign & Verify ====================

/**
 * Build a deterministic, cryptographically fingerprinted offline tunnel field packet
 * containing both structured JSON (`OfflineFieldShiftPacketV1`) and a zero-CDN standalone
 * mobile HTML/PWA companion (`field-companion.html`).
 */
export function buildOfflineFieldPacket(input: OfflineFieldPacketInput): BuiltOfflineFieldPacket {
  const projectName = input.projectName.trim()
  const shiftName = input.shiftName.trim()
  if (!projectName) {
    throw new Error('projectName 不能为空')
  }
  if (!shiftName) {
    throw new Error('shiftName 不能为空')
  }

  const generatedAtIso = input.generatedAtIso?.trim() || new Date().toISOString()
  const offlineTolerances = resolveOfflineTolerances(input.lineType, input.monitoringGrade)
  const checklistItems =
    input.checklistItems && input.checklistItems.length > 0
      ? input.checklistItems.map((item) => ({
          id: item.id.trim(),
          category: item.category,
          title: item.title.trim(),
          mandatory: Boolean(item.mandatory),
          ...(item.standardRef?.trim() ? { standardRef: item.standardRef.trim() } : {}),
          ...(item.note?.trim() ? { note: item.note.trim() } : {})
        }))
      : buildDefaultOfflineChecklist(input.lineType, input.monitoringGrade)

  const standardsSummary =
    input.standardsSummary && input.standardsSummary.length > 0
      ? input.standardsSummary.map((item) => ({
          clauseId: item.clauseId.trim(),
          code: item.code.trim(),
          section: item.section.trim(),
          title: item.title.trim(),
          summary: item.summary.trim(),
          canonicalCitation: item.canonicalCitation.trim(),
          ...(item.tolerances ? { tolerances: item.tolerances } : {})
        }))
      : buildDefaultOfflineStandardsSummary(input.lineType, input.monitoringGrade)

  const stakeoutPoints: OfflineStakeoutPoint[] = input.stakeoutPoints.map((pt, idx) => {
    const pointId = pt.pointId.trim()
    if (!pointId) {
      throw new Error(`放样点第 ${idx + 1} 行点号不能为空`)
    }
    if (!Number.isFinite(pt.xNorthM) || !Number.isFinite(pt.yEastM)) {
      throw new Error(`放样点 ${pointId} 的北东坐标必须为有效数值`)
    }
    if (pt.designElevationM !== undefined && !Number.isFinite(pt.designElevationM)) {
      throw new Error(`放样点 ${pointId} 的设计高程必须为有效数值`)
    }
    return {
      pointId,
      xNorthM: roundTo(pt.xNorthM, 4),
      yEastM: roundTo(pt.yEastM, 4),
      ...(pt.designElevationM !== undefined ? { designElevationM: roundTo(pt.designElevationM, 4) } : {}),
      ...(pt.chainage?.trim() ? { chainage: pt.chainage.trim() } : {}),
      ...(pt.remark?.trim() ? { remark: pt.remark.trim() } : {})
    }
  })

  const dateSlug = generatedAtIso.slice(0, 10).replace(/-/g, '')
  const seedDigest = computeOfflinePacketSha256(
    canonicalizeOfflinePacketJson({
      projectName,
      shiftName,
      tunnelSection: input.tunnelSection?.trim(),
      generatedAtIso
    })
  )
  const packetId = input.packetId?.trim() || `OFP-${dateSlug}-${seedDigest.slice(0, 8).toUpperCase()}`

  const canonicalPayload: OfflineFieldShiftPacketPayloadV1 = {
    schemaVersion: OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
    packetKind: OFFLINE_FIELD_PACKET_KIND,
    packetId,
    generatedAtIso,
    projectName,
    ...(input.projectCode?.trim() ? { projectCode: input.projectCode.trim() } : {}),
    shiftName,
    ...(input.tunnelSection?.trim() ? { tunnelSection: input.tunnelSection.trim() } : {}),
    ...(input.operatorName?.trim() ? { operatorName: input.operatorName.trim() } : {}),
    lineType: input.lineType,
    monitoringGrade: input.monitoringGrade,
    offlineTolerances,
    stakeoutPoints,
    checklistItems,
    standardsSummary
  }

  const manifestSha256 = computeOfflinePacketSha256(canonicalizeOfflinePacketJson(canonicalPayload))
  const packetJson: OfflineFieldShiftPacketV1 = {
    ...canonicalPayload,
    manifestSha256
  }
  const packetJsonText = JSON.stringify(packetJson, null, 2)
  const standaloneHtml = buildStandaloneOfflineHtml(packetJson)

  const slug = sanitizeFileSlug(`${shiftName}-${dateSlug}`)
  return {
    packetJson,
    packetJsonText,
    standaloneHtml,
    manifestSha256,
    suggestedHtmlFilename: `field-companion-${slug}.html`,
    suggestedJsonFilename: `field-packet-${slug}.json`
  }
}

/**
 * Sign an `OfflineFieldReturnPayloadV1` with deterministic canonical SHA-256 (`returnSha256`).
 */
export function signOfflineFieldReturnPacket(
  payload: OfflineFieldReturnPayloadV1
): OfflineFieldReturnPacketV1 {
  const { ...rest } = payload
  const returnSha256 = computeOfflinePacketSha256(canonicalizeOfflinePacketJson(rest))
  return {
    ...rest,
    returnSha256
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function emptyCompletenessGates(): OfflineFieldCompletenessGates {
  return {
    meteorologyComplete: false,
    iAngleCheckPresent: false,
    iAngleCheckAllPassed: false,
    safetyChecklistComplete: false,
    checkedSafetyCount: 0,
    totalSafetyCount: 0,
    uncheckedSafetyIds: [],
    burialPhotosComplete: false,
    burialInspectionCount: 0,
    burialPhotoCount: 0,
    missingPhotoPointIds: []
  }
}

function buildBlockedReport(params: {
  finding: OfflineFieldCompletenessFinding
  expectedPacketSha256?: string
  declaredReturnSha256?: string
  computedReturnSha256?: string
  parentPacketSha256?: string
}): OfflineFieldIntakeReport {
  const findings = [params.finding]
  const summaryZh = `离线回传数据包核验阻断：${params.finding.detailZh}`
  const markdownSummary = [
    '# 离线隧道外业回传验收单（核验阻断）',
    '',
    `- **核验结论**：\`BLOCKED\`（阻断入库）`,
    `- **阻断原因**：${params.finding.titleZh} — ${params.finding.detailZh}`,
    ...(params.declaredReturnSha256 ? [`- **声明回传 SHA-256**：\`${params.declaredReturnSha256}\``] : []),
    ...(params.computedReturnSha256 ? [`- **复算回传 SHA-256**：\`${params.computedReturnSha256}\``] : []),
    ...(params.expectedPacketSha256 ? [`- **期望母包 SHA-256**：\`${params.expectedPacketSha256}\``] : []),
    '',
    '> 请现场测量员重新从离线伴侣导出未经手动改动的原始 `.json` 回传包后再行核验。'
  ].join('\n')

  return {
    verdict: 'BLOCKED',
    schemaValid: false,
    signatureValid: false,
    parentLinkChecked: Boolean(params.expectedPacketSha256),
    parentLinkValid: false,
    ...(params.computedReturnSha256 ? { computedReturnSha256: params.computedReturnSha256 } : {}),
    ...(params.declaredReturnSha256 ? { declaredReturnSha256: params.declaredReturnSha256 } : {}),
    ...(params.parentPacketSha256 ? { parentPacketSha256: params.parentPacketSha256 } : {}),
    ...(params.expectedPacketSha256 ? { expectedPacketSha256: params.expectedPacketSha256 } : {}),
    iAngleValidations: [],
    completenessGates: emptyCompletenessGates(),
    blockingFindings: findings,
    warningFindings: [],
    findings,
    summaryZh,
    markdownSummary
  }
}

function buildArchivalMarkdownSummary(params: {
  packet: OfflineFieldReturnPacketV1
  verdict: OfflineFieldIntakeVerdict
  signatureValid: boolean
  parentLinkChecked: boolean
  parentLinkValid: boolean
  computedReturnSha256: string
  iAngleValidations: readonly OfflineFieldIAngleValidationItem[]
  gates: OfflineFieldCompletenessGates
  blockingFindings: readonly OfflineFieldCompletenessFinding[]
  warningFindings: readonly OfflineFieldCompletenessFinding[]
}): string {
  const { packet, verdict, signatureValid, parentLinkChecked, parentLinkValid, computedReturnSha256, iAngleValidations, gates, blockingFindings, warningFindings } = params
  const verdictZh = verdict === 'PASS' ? '通过（准予归档入库）' : verdict === 'WARNING' ? '完整性告警（需补录核查）' : '阻断（严禁直接入库）'

  const lines: string[] = [
    `# 离线隧道外业回传验收单（${packet.shiftName}）`,
    '',
    `- **核验结论**：\`${verdict}\`（${verdictZh}）`,
    `- **项目名称**：${packet.projectName}${packet.projectCode ? `（${packet.projectCode}）` : ''}`,
    `- **作业班次**：${packet.shiftName}`,
    ...(packet.tunnelSection ? [`- **隧道/区段**：${packet.tunnelSection}`] : []),
    ...(packet.operatorName ? [`- **现场测量员**：${packet.operatorName}`] : []),
    `- **回传导出时间**：${packet.exportedAtIso}`,
    `- **母包 SHA-256**：\`${packet.parentPacketSha256}\`（${parentLinkChecked ? (parentLinkValid ? '关联一致' : '关联不匹配') : '未指定母包核对'}）`,
    `- **回传包 SHA-256**：\`${packet.returnSha256}\`（${signatureValid ? '完整性通过' : `校验失败，复算值 ${computedReturnSha256}`}）`,
    '',
    '## 一、完整性与质控门禁汇总',
    '',
    '| 核查门禁 | 状态 | 明细说明 |',
    '| --- | --- | --- |',
    `| SHA-256 防篡改校验 | ${signatureValid ? 'PASS' : 'BLOCKED'} | ${signatureValid ? '回传包签名与规范化载荷完全一致' : '回传包签名不匹配，疑似篡改或损坏'} |`,
    `| 洞内气象参数记录 | ${gates.meteorologyComplete ? 'PASS' : 'WARNING'} | ${gates.meteorologyComplete ? `温度 ${packet.meteorology?.temperatureC} ℃，气压 ${packet.meteorology?.pressureHpa} hPa${packet.meteorology?.humidityPct !== undefined ? `，湿度 ${packet.meteorology.humidityPct}%` : ''}` : '缺少洞内温度或气压记录'} |`,
    `| 水准仪 i 角复算检验 | ${gates.iAngleCheckPresent ? (gates.iAngleCheckAllPassed ? 'PASS' : 'BLOCKED') : 'WARNING'} | ${gates.iAngleCheckPresent ? `共 ${iAngleValidations.length} 组，合格 ${iAngleValidations.filter((v) => v.passed).length} 组` : '缺少开测前 i 角检验记录'} |`,
    `| 天窗点安全核查清单 | ${gates.safetyChecklistComplete ? 'PASS' : 'WARNING'} | 已确认 ${gates.checkedSafetyCount}/${gates.totalSafetyCount} 项${gates.uncheckedSafetyIds.length > 0 ? `（未勾选：${gates.uncheckedSafetyIds.join('、')}）` : ''} |`,
    `| 测点埋设与拍照留痕 | ${gates.burialPhotosComplete ? 'PASS' : 'WARNING'} | 巡检 ${gates.burialInspectionCount} 点，照片 ${gates.burialPhotoCount} 张${gates.missingPhotoPointIds.length > 0 ? `（缺照片：${gates.missingPhotoPointIds.join('、')}）` : ''} |`
  ]

  if (iAngleValidations.length > 0) {
    lines.push(
      '',
      '## 二、水准仪 i 角独立复算明细',
      '',
      '| 仪器编号 | Δh1 (mm) | Δh2 (mm) | D (m) | 复算 i 角 (″) | 限差 (″) | 日漂移 (″) | 判定 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...iAngleValidations.map(
        (v) =>
          `| ${v.instrumentId} | ${v.deltaH1Mm.toFixed(2)} | ${v.deltaH2Mm.toFixed(2)} | ${v.distanceM} | ${Number.isFinite(v.iAngleArcsec) ? v.iAngleArcsec.toFixed(2) : 'NaN'} | ±${v.limitArcsec} | ${v.dailyDriftArcsec !== undefined ? v.dailyDriftArcsec.toFixed(2) : '—'} | ${v.status} |`
      )
    )
  }

  if (packet.checklistResponses.length > 0) {
    lines.push(
      '',
      '## 三、安全与开测前核查清单',
      '',
      ...packet.checklistResponses.map(
        (c) =>
          `- [${c.checked ? 'x' : ' '}] ${c.title || c.id}${c.note ? `（备注：${c.note}）` : ''}`
      )
    )
  }

  if (packet.burialInspections.length > 0) {
    lines.push(
      '',
      '## 四、测点埋设与现场巡检记录',
      '',
      '| 测点编号 | 状态 | 稳固/保护帽/点之记 | 照片留痕 | 备注 |',
      '| --- | --- | --- | --- | --- |',
      ...packet.burialInspections.map((b) => {
        const hasPhoto = typeof b.photoDataUrl === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(b.photoDataUrl.trim())
        const flags = [
          b.stable ? '稳固' : '待核',
          b.protectionCapOk ? '保护帽完好' : '保护帽待核',
          b.sketchCompleted ? '点之记全' : '点之记缺'
        ].join('/')
        return `| ${b.pointId} | ${b.status} | ${flags} | ${hasPhoto ? '已附 Base64 照片' : '缺失'} | ${b.remark || '—'} |`
      })
    )
  }

  if (blockingFindings.length > 0 || warningFindings.length > 0) {
    lines.push('', '## 五、阻断与告警核查意见', '')
    for (const f of blockingFindings) {
      lines.push(`- **[BLOCKED] ${f.titleZh}**：${f.detailZh}`)
    }
    for (const f of warningFindings) {
      lines.push(`- **[WARNING] ${f.titleZh}**：${f.detailZh}`)
    }
  }

  if (packet.fieldNotes?.trim()) {
    lines.push('', '## 六、现场班次备注', '', packet.fieldNotes.trim())
  }

  lines.push(
    '',
    '> 注：本验收单由 RailWise AI 确定性离线回传校验引擎生成，正式入库归档前须经项目测量技术负责人复核签认。'
  )

  return lines.join('\n')
}

/**
 * Parse, cryptographically verify, validate i-angle records & shift completeness gates,
 * and generate an archival intake report + Markdown shift summary from a returned offline packet `.json`.
 */
export function verifyAndIngestOfflineReturnPacket(
  returnJsonText: string,
  expectedPacketSha256?: string
): OfflineFieldIntakeReport {
  const normalizedExpected = expectedPacketSha256?.trim().toLowerCase() || undefined
  const trimmed = returnJsonText.trim()

  if (!trimmed) {
    return buildBlockedReport({
      finding: {
        code: 'INVALID_JSON',
        severity: 'blocking',
        titleZh: '回传数据包为空',
        detailZh: '未提供离线回传 JSON 文本内容，请粘贴或拖入现场导出的 .json 回传数据包。'
      },
      ...(normalizedExpected ? { expectedPacketSha256: normalizedExpected } : {})
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    return buildBlockedReport({
      finding: {
        code: 'INVALID_JSON',
        severity: 'blocking',
        titleZh: 'JSON 语法解析失败',
        detailZh: `回传文件不是合法 JSON（${error instanceof Error ? error.message : '格式损坏'}），文件可能在传输过程中截断或损坏。`
      },
      ...(normalizedExpected ? { expectedPacketSha256: normalizedExpected } : {})
    })
  }

  if (!isPlainObject(parsed)) {
    return buildBlockedReport({
      finding: {
        code: 'SCHEMA_INVALID',
        severity: 'blocking',
        titleZh: '回传数据结构无效',
        detailZh: '回传数据包顶层必须为 JSON 对象（OfflineFieldReturnPacketV1）。'
      },
      ...(normalizedExpected ? { expectedPacketSha256: normalizedExpected } : {})
    })
  }

  const schemaErrors: string[] = []
  if (parsed.schemaVersion !== OFFLINE_FIELD_PACKET_SCHEMA_VERSION) {
    schemaErrors.push(`schemaVersion 必须为 "${OFFLINE_FIELD_PACKET_SCHEMA_VERSION}"`)
  }
  if (parsed.packetKind !== OFFLINE_FIELD_RETURN_KIND) {
    schemaErrors.push(`packetKind 必须为 "${OFFLINE_FIELD_RETURN_KIND}"`)
  }
  if (!isValidSha256Hex(parsed.parentPacketSha256)) {
    schemaErrors.push('parentPacketSha256 必须为 64 位小写十六进制 SHA-256')
  }
  if (!isValidSha256Hex(parsed.returnSha256)) {
    schemaErrors.push('returnSha256 必须为 64 位小写十六进制 SHA-256')
  }
  if (typeof parsed.projectName !== 'string' || !parsed.projectName.trim()) {
    schemaErrors.push('projectName 不能为空')
  }
  if (typeof parsed.shiftName !== 'string' || !parsed.shiftName.trim()) {
    schemaErrors.push('shiftName 不能为空')
  }
  if (typeof parsed.exportedAtIso !== 'string' || !parsed.exportedAtIso.trim()) {
    schemaErrors.push('exportedAtIso 不能为空')
  }
  if (!Array.isArray(parsed.iAngleRecords)) {
    schemaErrors.push('iAngleRecords 必须为数组')
  }
  if (!Array.isArray(parsed.checklistResponses)) {
    schemaErrors.push('checklistResponses 必须为数组')
  }
  if (!Array.isArray(parsed.burialInspections)) {
    schemaErrors.push('burialInspections 必须为数组')
  }

  if (schemaErrors.length > 0) {
    return buildBlockedReport({
      finding: {
        code: 'SCHEMA_INVALID',
        severity: 'blocking',
        titleZh: '回传数据包 Schema 校验不通过',
        detailZh: `缺少或格式错误的必需字段：${schemaErrors.join('；')}。`
      },
      ...(normalizedExpected ? { expectedPacketSha256: normalizedExpected } : {}),
      ...(typeof parsed.returnSha256 === 'string' ? { declaredReturnSha256: parsed.returnSha256 } : {}),
      ...(typeof parsed.parentPacketSha256 === 'string' ? { parentPacketSha256: parsed.parentPacketSha256 } : {})
    })
  }

  const packet = parsed as unknown as OfflineFieldReturnPacketV1

  // Recompute returnSha256 over the exact parsed object excluding `returnSha256`
  const payloadForHash: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (k !== 'returnSha256') {
      payloadForHash[k] = v
    }
  }
  const computedReturnSha256 = computeOfflinePacketSha256(canonicalizeOfflinePacketJson(payloadForHash))
  const signatureValid = computedReturnSha256 === packet.returnSha256

  const parentLinkChecked = Boolean(normalizedExpected)
  const parentLinkValid = !normalizedExpected || packet.parentPacketSha256.toLowerCase() === normalizedExpected

  const blockingFindings: OfflineFieldCompletenessFinding[] = []
  const warningFindings: OfflineFieldCompletenessFinding[] = []

  if (!signatureValid) {
    blockingFindings.push({
      code: 'RETURN_SHA256_MISMATCH',
      severity: 'blocking',
      titleZh: '回传数据包 SHA-256 防篡改校验失败',
      detailZh: `声明摘要 ${packet.returnSha256.slice(0, 16)}… 与复算摘要 ${computedReturnSha256.slice(0, 16)}… 不一致，数据包内容已被修改或传输损坏！`
    })
  }

  if (parentLinkChecked && !parentLinkValid) {
    blockingFindings.push({
      code: 'PARENT_PACKET_MISMATCH',
      severity: 'blocking',
      titleZh: '母包 SHA-256 关联校验不匹配',
      detailZh: `回传包关联母包 ${packet.parentPacketSha256.slice(0, 16)}… 与期望下发任务包 ${normalizedExpected!.slice(0, 16)}… 不一致，请核对班次来源！`
    })
  }

  // 1. Validate embedded leveling i-angle records
  const iAngleValidations = packet.iAngleRecords.map((rec, idx) =>
    validateEmbeddedIAngleRecord(rec, idx, packet.monitoringGrade)
  )
  const iAngleCheckPresent = iAngleValidations.length > 0
  const iAngleCheckAllPassed = iAngleCheckPresent && iAngleValidations.every((v) => v.passed)

  if (!iAngleCheckPresent) {
    warningFindings.push({
      code: 'MISSING_I_ANGLE_CHECK',
      severity: 'warning',
      titleZh: '缺少开测前水准仪 i 角检验记录',
      detailZh: '本班次回传数据包未包含水准仪 i 角自检记录，请确认是否已完成检校或补传检校表。'
    })
  } else {
    for (const v of iAngleValidations) {
      if (!v.passed) {
        blockingFindings.push({
          code: 'I_ANGLE_EXCEEDED',
          severity: 'blocking',
          titleZh: `${v.instrumentId} 水准仪 i 角检验超限`,
          detailZh: v.recommendationZh
        })
      } else if (v.status === 'WARN') {
        warningFindings.push({
          code: 'I_ANGLE_NEAR_LIMIT',
          severity: 'warning',
          titleZh: `${v.instrumentId} 水准仪 i 角接近限差`,
          detailZh: v.recommendationZh
        })
      }
      if (v.reportedMismatch) {
        warningFindings.push({
          code: 'I_ANGLE_REPORTED_MISMATCH',
          severity: 'warning',
          titleZh: `${v.instrumentId} 端侧上报 i 角与独立复算存在偏差`,
          detailZh: `独立复算结果为 ${Number.isFinite(v.iAngleArcsec) ? `${v.iAngleArcsec.toFixed(2)}″` : '无效'}（${v.passed ? '合格' : '超限'}），已以确定性复算结果为准。`
        })
      }
    }
  }

  // 2. Meteorology completeness gate
  const met = packet.meteorology
  const hasTemp = met !== undefined && typeof met.temperatureC === 'number' && Number.isFinite(met.temperatureC)
  const hasPressure = met !== undefined && typeof met.pressureHpa === 'number' && Number.isFinite(met.pressureHpa)
  const meteorologyComplete = hasTemp && hasPressure
  if (!meteorologyComplete) {
    const missingParts = [!hasTemp ? '温度(℃)' : '', !hasPressure ? '气压(hPa)' : ''].filter(Boolean)
    warningFindings.push({
      code: 'MISSING_METEOROLOGY',
      severity: 'warning',
      titleZh: '洞内气象参数记录缺失',
      detailZh: `缺少 ${missingParts.join('、')} 实测数据，可能影响全站仪测距气象改正复核。`
    })
  }

  // 3. Safety & pre-survey checklist completeness gate
  const totalSafetyCount = packet.checklistResponses.length
  const checkedSafetyCount = packet.checklistResponses.filter((c) => c.checked === true).length
  const uncheckedSafetyIds = packet.checklistResponses
    .filter((c) => c.checked !== true)
    .map((c) => c.title?.trim() || c.id)
  const safetyChecklistComplete = totalSafetyCount > 0 && uncheckedSafetyIds.length === 0
  if (!safetyChecklistComplete) {
    warningFindings.push({
      code: 'UNCHECKED_SAFETY_ITEMS',
      severity: 'warning',
      titleZh: '天窗点安全与开测前核查清单未闭环',
      detailZh:
        totalSafetyCount === 0
          ? '回传包未包含安全核查清单确认项。'
          : `尚有 ${uncheckedSafetyIds.length} 项未勾选确认（${uncheckedSafetyIds.slice(0, 3).join('；')}${uncheckedSafetyIds.length > 3 ? '等' : ''}）。`
    })
  }

  // 4. Burial / site inspection photo evidence completeness gate
  const burialInspectionCount = packet.burialInspections.length
  const missingPhotoPointIds: string[] = []
  let burialPhotoCount = 0
  for (const item of packet.burialInspections) {
    const hasPhoto =
      typeof item.photoDataUrl === 'string' &&
      /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i.test(item.photoDataUrl.trim())
    if (hasPhoto) {
      burialPhotoCount += 1
    } else {
      missingPhotoPointIds.push(item.pointId || '未命名测点')
    }
  }
  const burialPhotosComplete = burialInspectionCount > 0 && missingPhotoPointIds.length === 0
  if (!burialPhotosComplete) {
    warningFindings.push({
      code: 'MISSING_BURIAL_PHOTOS',
      severity: 'warning',
      titleZh: '测点埋设/巡检现场照片留痕缺失',
      detailZh:
        burialInspectionCount === 0
          ? '本班次回传数据包未附任何测点埋设或现场巡检拍照留痕。'
          : `测点 ${missingPhotoPointIds.join('、')} 缺少有效的现场验收照片（data:image/* base64）。`
    })
  }

  const completenessGates: OfflineFieldCompletenessGates = {
    meteorologyComplete,
    iAngleCheckPresent,
    iAngleCheckAllPassed,
    safetyChecklistComplete,
    checkedSafetyCount,
    totalSafetyCount,
    uncheckedSafetyIds,
    burialPhotosComplete,
    burialInspectionCount,
    burialPhotoCount,
    missingPhotoPointIds
  }

  const verdict: OfflineFieldIntakeVerdict =
    blockingFindings.length > 0
      ? 'BLOCKED'
      : warningFindings.length > 0
        ? 'WARNING'
        : 'PASS'

  const findings = [...blockingFindings, ...warningFindings]
  const summaryZh =
    verdict === 'BLOCKED'
      ? `核验阻断（${blockingFindings.length} 项阻断，${warningFindings.length} 项告警）：${blockingFindings.map((f) => f.titleZh).join('；')}。`
      : verdict === 'WARNING'
        ? `SHA-256 签名通过，但存在 ${warningFindings.length} 项完整性告警：${warningFindings.map((f) => f.titleZh).join('；')}。`
        : `回传数据包 SHA-256 防篡改校验及全部 ${totalSafetyCount} 项安全核查、气象、i 角检校与拍照留痕门禁均通过，准予入库归档。`

  const markdownSummary = buildArchivalMarkdownSummary({
    packet,
    verdict,
    signatureValid,
    parentLinkChecked,
    parentLinkValid,
    computedReturnSha256,
    iAngleValidations,
    gates: completenessGates,
    blockingFindings,
    warningFindings
  })

  return {
    verdict,
    schemaValid: true,
    signatureValid,
    parentLinkChecked,
    parentLinkValid,
    computedReturnSha256,
    declaredReturnSha256: packet.returnSha256,
    parentPacketSha256: packet.parentPacketSha256,
    ...(normalizedExpected ? { expectedPacketSha256: normalizedExpected } : {}),
    packet,
    iAngleValidations,
    completenessGates,
    blockingFindings,
    warningFindings,
    findings,
    summaryZh,
    markdownSummary
  }
}
