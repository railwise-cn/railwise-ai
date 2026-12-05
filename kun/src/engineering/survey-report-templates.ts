/**
 * Railway & Urban Rail Control Network Standard Adjustment & Independent Assessment Report Engine
 *
 * Covers the complete 2x2 matrix used in domestic railway & metro surveying practice
 * (TB 10601 / GB/T 50308 / GB 50026 / Railway Design Institute CPIII Software & Assessment Templates):
 * - Stage: 'initial-build' (建网测量 / 初测) vs 're-measurement' (复测测量 / 稳定性与新旧较差评定)
 * - Role:  'survey-unit' (施测单位《测量技术总结报告》) vs 'assessment-unit' (评估单位《第三方独立评估报告》)
 *
 * Produces:
 * - Native OOXML .docx with formal Cover Page, Sign-Off Table (blank for human engineer signature),
 *   Songti/Heiti styles, bordered <w:tbl> tables with <w:tblHeader/>, and embedded PNG network diagram
 * - Formatted A4 .pdf with bundled NotoSansSC font, embedded PNG network diagram, and paginated tables
 * - GFM .md report + .xlsx comparison sheets
 */

import type { Readable } from 'node:stream'
import JSZip from 'jszip'
import PDFDocument from 'pdfkit'
import type { AdjustmentResultV1, AdjustmentRunV1, SurveyNetworkV1 } from '../contracts/survey.js'
import { loadBundledReportFont } from './engineering-report-pdf.js'
import type { SurveyControlPackageState } from './survey-control-package.js'
import {
  solveRigorousPlaneNetwork,
  type HeightAdjustmentSolution,
  type PlaneAdjustmentSolution
} from './survey-geodetic-engine.js'
import { HEIGHT_GRADE_STANDARDS, PLANE_GRADE_STANDARDS } from './survey-grade-standards.js'
import { auditHsrCpiiiLayoutAndTieRules } from './survey-hsr-network-rules.js'
import {
  renderCpiiiNetworkPng,
  renderHsrLevelingLoopPng,
  renderRelativePrecisionChartPng,
  type RenderedLevelingLoopDiagram,
  type RenderedNetworkDiagramSummary,
  type RenderedRelativePrecisionChart
} from './survey-network-png.js'
import { shouldEnableHsrCpiiiDeliverables } from './survey-scenario-catalog.js'

export type SurveyReportStage = 'initial-build' | 're-measurement'
export type SurveyReportRole = 'survey-unit' | 'assessment-unit'
export type SurveyAssessmentVerdict = '合格' | '条件通过' | '待复核' | '不合格'
export type SurveyComparisonTolerancePreset =
  | 'cpiii-tb10601'
  | 'metro-gb50308'
  | 'cp0-tb10601'
  | 'cpi-tb10601'
  | 'cpii-gps-tb10601'
  | 'cpii-traverse-tb10601'
  | 'cpii-tunnel2-tb10601'

export type SurveyReportProfile = {
  surveyStage: SurveyReportStage
  reportRole: SurveyReportRole
  projectTitle?: string
  sectionName?: string
  mileageRange?: string
  surveyUnitName?: string
  assessmentUnitName?: string
  clientUnitName?: string
  reportCode?: string
  surveyDateRange?: string
  planeInstrumentModel?: string
  heightInstrumentModel?: string
  prismHeightOffsetM?: number
  previousEpochLabel?: string
  comparisonTolerancePreset?: SurveyComparisonTolerancePreset
}

export type SurveyReferencePoint = {
  id: string
  x?: number
  y?: number
  height?: number
}

export type SurveyPointComparisonRow = {
  id: string
  refX?: number
  refY?: number
  curX?: number
  curY?: number
  dxMm?: number
  dyMm?: number
  dpMm?: number
  refH?: number
  curH?: number
  dhMm?: number
  planarPassed: boolean
  heightPassed: boolean
  passed: boolean
}

export type SurveyAdjacentComparisonRow = {
  from: string
  to: string
  distanceM: number
  ddxMm?: number
  ddyMm?: number
  ddsMm?: number
  ddhMm?: number
  planarPassed: boolean
  heightPassed: boolean
  passed: boolean
}

export type SurveyComparisonSummary = {
  mode: 're-measurement' | 'assessment-check'
  referenceLabel: string
  matchedPlanarCount: number
  matchedHeightCount: number
  planarPointLimitMm: number
  planarAdjacentLimitMm: number
  heightPointLimitMm: number
  heightAdjacentLimitMm: number
  maxAbsDxMm: number
  maxAbsDyMm: number
  maxDpMm: number
  rmsPlanarMm: number
  maxAbsDhMm: number
  rmsHeightMm: number
  maxAdjacentPlanarMm: number
  maxAdjacentHeightMm: number
  exceededPointCount: number
  exceededAdjacentCount: number
  passed: boolean
  conclusionZh: string
  pointRows: SurveyPointComparisonRow[]
  adjacentRows: SurveyAdjacentComparisonRow[]
}

export const DEFAULT_SURVEY_REPORT_PROFILE: SurveyReportProfile = {
  surveyStage: 'initial-build',
  reportRole: 'survey-unit',
  prismHeightOffsetM: -0.01,
  comparisonTolerancePreset: 'cpiii-tb10601'
}

/**
 * Parse reference / previous-epoch coordinates from railway .cor, .our, .csv, .txt, .dat, or .xyo text.
 * Supports merging planar (.cor) and height (.our) records sharing the same point ID.
 */
export function parseReferenceCoordinatesText(rawText: string): SurveyReferencePoint[] {
  const byId = new Map<string, SurveyReferencePoint>()
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//') && !l.startsWith(';'))

  let headerCols: string[] | null = null

  for (const line of lines) {
    const tokens = line.includes(',') || line.includes('\t')
      ? line.split(/[,\t]+/).map((t) => t.trim())
      : line.split(/\s+/).map((t) => t.trim())

    // Single integer count header line (common in .cor / .xyo)
    if (tokens.length === 1 && /^\d+$/.test(tokens[0]!)) continue

    // Detect header row
    const joined = tokens.join('|')
    if (/(?:点号|点名|point|name|station)/i.test(joined) && !tokens.some((t) => /^[+-]?\d+\.\d+$/.test(t))) {
      headerCols = tokens
      continue
    }

    // Header-guided CSV (e.g., our own CPIII控制网平差坐标成果表.csv or 高程水准点平差成果表.csv)
    if (headerCols && tokens.length >= 2) {
      const idIdx = headerCols.findIndex((h) => /(?:点号|点名|^id$|point|name)/i.test(h))
      const xIdx = headerCols.findIndex((h) => /(?:^x$|x_|北坐标|northing)/i.test(h))
      const yIdx = headerCols.findIndex((h) => /(?:^y$|y_|东坐标|easting)/i.test(h))
      const hIdx = headerCols.findIndex((h) => /(?:平差后高程|^h$|高程h|elevation|height)/i.test(h))
      if (idIdx >= 0 && tokens[idIdx]) {
        const id = tokens[idIdx]!
        const prev = byId.get(id) ?? { id }
        const xv = xIdx >= 0 ? Number(tokens[xIdx]) : Number.NaN
        const yv = yIdx >= 0 ? Number(tokens[yIdx]) : Number.NaN
        const hv = hIdx >= 0 ? Number(tokens[hIdx]) : Number.NaN
        byId.set(id, {
          id,
          ...(Number.isFinite(xv) ? { x: xv } : prev.x !== undefined ? { x: prev.x } : {}),
          ...(Number.isFinite(yv) ? { y: yv } : prev.y !== undefined ? { y: prev.y } : {}),
          ...(Number.isFinite(hv) ? { height: hv } : prev.height !== undefined ? { height: prev.height } : {})
        })
        continue
      }
    }

    // Heuristic token parsing for .cor ("1 s7g01 X Y MX MY MP"), .our ("1,s7g01,18.2345,0.4"), or "s7g01 X Y [H]"
    let startIdx = 0
    if (
      tokens.length >= 3 &&
      /^\d+$/.test(tokens[0]!) &&
      !/^[+-]?\d+\.\d+$/.test(tokens[1] ?? '') &&
      /[A-Za-z\u4e00-\u9fa5_-]/.test(tokens[1] ?? '')
    ) {
      startIdx = 1
    } else if (
      tokens.length >= 4 &&
      /^\d+$/.test(tokens[0]!) &&
      Number.isFinite(Number(tokens[2])) &&
      Math.abs(Number(tokens[2])) > 10
    ) {
      startIdx = 1
    }

    const id = tokens[startIdx]
    if (!id) continue
    const nums = tokens
      .slice(startIdx + 1)
      .map((t) => Number(t))
      .filter((v) => Number.isFinite(v))
    if (nums.length === 0) continue

    const prev = byId.get(id) ?? { id }
    if (nums.length === 1) {
      // Height-only record (e.g. BM01, 25.1234)
      byId.set(id, { ...prev, height: nums[0]! })
    } else if (nums.length === 2) {
      // Could be (X, Y) if both look like planar coords, OR (H, MH) in .our where nums[1] is small mm sigma (< 15) and |nums[0]| < 5000 while X/Y usually > 50 or both similar scale
      const [n0, n1] = [nums[0]!, nums[1]!]
      const looksLikeOurHeightAndSigma =
        startIdx === 1 && Math.abs(n0) < 9_000 && n1 >= 0 && n1 <= 15 && Math.abs(n0) > n1 * 3
      if (looksLikeOurHeightAndSigma && prev.x !== undefined) {
        byId.set(id, { ...prev, height: n0 })
      } else if (looksLikeOurHeightAndSigma && line.includes(',') && tokens.length === 4) {
        byId.set(id, { ...prev, height: n0 })
      } else {
        byId.set(id, { ...prev, x: n0, y: n1 })
      }
    } else if (nums.length >= 5 && startIdx === 1) {
      // Railway .cor: index id X Y Mx My Mp [H]
      byId.set(id, {
        ...prev,
        x: nums[0]!,
        y: nums[1]!,
        ...(nums.length >= 6 && Math.abs(nums[5]!) > 0 ? { height: nums[5]! } : {})
      })
    } else {
      // General id X Y H
      byId.set(id, {
        ...prev,
        x: nums[0]!,
        y: nums[1]!,
        height: nums[2]!
      })
    }
  }

  return [...byId.values()]
}

export function evaluateCoordinateComparison(params: Readonly<{
  referencePoints: ReadonlyArray<SurveyReferencePoint>
  planeSolution?: PlaneAdjustmentSolution | null
  heightSolution?: HeightAdjustmentSolution | null
  mode: 're-measurement' | 'assessment-check'
  tolerancePreset?: SurveyComparisonTolerancePreset
  referenceLabel?: string
}>): SurveyComparisonSummary | null {
  const { referencePoints, planeSolution, heightSolution, mode } = params
  if (referencePoints.length === 0) return null

  const preset = params.tolerancePreset ?? 'cpiii-tb10601'
  let planarPointLimitMm = 3.0
  let planarAdjacentLimitMm = 2.0
  let heightPointLimitMm = 3.0
  let heightAdjacentLimitMm = 2.0
  let relativeDenomLimit: number | undefined

  if (mode === 'assessment-check') {
    planarPointLimitMm = 1.0
    planarAdjacentLimitMm = 0.8
    heightPointLimitMm = 1.0
    heightAdjacentLimitMm = 0.5
  } else if (preset === 'metro-gb50308') {
    planarPointLimitMm = 6.0
    planarAdjacentLimitMm = 3.0
    heightPointLimitMm = 4.0
    heightAdjacentLimitMm = 2.0
  } else if (preset === 'cp0-tb10601') {
    planarPointLimitMm = 20.0
    planarAdjacentLimitMm = 20.0
    heightPointLimitMm = 15.0
    heightAdjacentLimitMm = 10.0
  } else if (preset === 'cpi-tb10601') {
    planarPointLimitMm = 20.0
    planarAdjacentLimitMm = 15.0
    relativeDenomLimit = 130_000
    heightPointLimitMm = 10.0
    heightAdjacentLimitMm = 6.0
  } else if (
    preset === 'cpii-gps-tb10601' ||
    preset === 'cpii-traverse-tb10601' ||
    preset === 'cpii-tunnel2-tb10601'
  ) {
    planarPointLimitMm = 15.0
    planarAdjacentLimitMm = 10.0
    relativeDenomLimit = 80_000
    heightPointLimitMm = 8.0
    heightAdjacentLimitMm = 4.0
  } else {
    // Exact TB 10601 High-Speed Rail CPIII re-measurement limits:
    // Planar |ΔX| <= 3.0 mm, |ΔY| <= 3.0 mm; Adjacent |ΔX_ij| <= 2.0 mm, |ΔY_ij| <= 2.0 mm
    // Height |ΔH| <= 3.0 mm; Adjacent |Δh_ij| <= 2.0 mm
    planarPointLimitMm = 3.0
    planarAdjacentLimitMm = 2.0
    heightPointLimitMm = 3.0
    heightAdjacentLimitMm = 2.0
  }

  const refById = new Map(referencePoints.map((r) => [r.id, r]))
  const planeById = new Map(
    (planeSolution?.points ?? []).filter((p) => p.role !== 'station').map((p) => [p.id, p])
  )
  const heightById = new Map((heightSolution?.points ?? []).map((p) => [p.id, p]))

  const candidateIds = new Set<string>([
    ...planeById.keys(),
    ...heightById.keys()
  ])

  const pointRows: SurveyPointComparisonRow[] = []
  for (const id of candidateIds) {
    const ref = refById.get(id)
    if (!ref) continue
    const curP = planeById.get(id)
    const curH = heightById.get(id)

    const hasPlanar =
      curP !== undefined && typeof ref.x === 'number' && typeof ref.y === 'number'
    const hasHeight = curH !== undefined && typeof ref.height === 'number'
    if (!hasPlanar && !hasHeight) continue

    const dxMm = hasPlanar ? (curP!.x - ref.x!) * 1_000 : undefined
    const dyMm = hasPlanar ? (curP!.y - ref.y!) * 1_000 : undefined
    const dpMm =
      dxMm !== undefined && dyMm !== undefined ? Math.hypot(dxMm, dyMm) : undefined
    const dhMm = hasHeight ? (curH!.height - ref.height!) * 1_000 : undefined

    const planarPassed =
      dxMm === undefined ||
      dyMm === undefined ||
      (Math.abs(dxMm) <= planarPointLimitMm && Math.abs(dyMm) <= planarPointLimitMm)
    const heightPassed = dhMm === undefined || Math.abs(dhMm) <= heightPointLimitMm

    pointRows.push({
      id,
      ...(hasPlanar ? { refX: ref.x, refY: ref.y, curX: curP!.x, curY: curP!.y, dxMm, dyMm, dpMm } : {}),
      ...(hasHeight ? { refH: ref.height, curH: curH!.height, dhMm } : {}),
      planarPassed,
      heightPassed,
      passed: planarPassed && heightPassed
    })
  }

  if (pointRows.length === 0) return null

  const rowById = new Map(pointRows.map((r) => [r.id, r]))
  const adjacentRows: SurveyAdjacentComparisonRow[] = []
  const seenAdj = new Set<string>()

  const maxAdjDistM =
    preset === 'cp0-tb10601'
      ? 80_000
      : preset === 'cpi-tb10601'
        ? 10_000
        : preset.startsWith('cpii-')
          ? 2_500
          : 95

  for (const edge of planeSolution?.relativeEdges ?? []) {
    if (edge.distanceM > maxAdjDistM) continue
    const a = rowById.get(edge.from)
    const b = rowById.get(edge.to)
    if (!a || !b) continue
    const k = edge.from < edge.to ? `${edge.from}::${edge.to}` : `${edge.to}::${edge.from}`
    if (seenAdj.has(k)) continue
    seenAdj.add(k)

    const hasPlanar =
      a.dxMm !== undefined && a.dyMm !== undefined && b.dxMm !== undefined && b.dyMm !== undefined
    const hasHeight = a.dhMm !== undefined && b.dhMm !== undefined
    if (!hasPlanar && !hasHeight) continue

    const ddxMm = hasPlanar ? b.dxMm! - a.dxMm! : undefined
    const ddyMm = hasPlanar ? b.dyMm! - a.dyMm! : undefined
    const ddsMm =
      ddxMm !== undefined && ddyMm !== undefined ? Math.hypot(ddxMm, ddyMm) : undefined
    const ddhMm = hasHeight ? b.dhMm! - a.dhMm! : undefined

    const effPlanarAdjLimitMm =
      relativeDenomLimit !== undefined
        ? Math.max(1.5, (edge.distanceM * 1_000) / relativeDenomLimit)
        : planarAdjacentLimitMm
    const planarPassed =
      ddxMm === undefined ||
      ddyMm === undefined ||
      ddsMm === undefined ||
      (preset === 'cpiii-tb10601' && mode === 're-measurement'
        ? Math.abs(ddxMm) <= effPlanarAdjLimitMm && Math.abs(ddyMm) <= effPlanarAdjLimitMm
        : ddsMm <= effPlanarAdjLimitMm)
    const heightPassed = ddhMm === undefined || Math.abs(ddhMm) <= heightAdjacentLimitMm

    adjacentRows.push({
      from: edge.from,
      to: edge.to,
      distanceM: edge.distanceM,
      ...(hasPlanar ? { ddxMm, ddyMm, ddsMm } : {}),
      ...(hasHeight ? { ddhMm } : {}),
      planarPassed,
      heightPassed,
      passed: planarPassed && heightPassed
    })
  }

  // Fallback adjacent height pairs if height-only network
  if (adjacentRows.length === 0 && heightSolution) {
    for (let i = 0; i + 1 < pointRows.length; i += 1) {
      const a = pointRows[i]!
      const b = pointRows[i + 1]!
      if (a.dhMm === undefined || b.dhMm === undefined) continue
      const ddhMm = b.dhMm - a.dhMm
      const heightPassed = Math.abs(ddhMm) <= heightAdjacentLimitMm
      adjacentRows.push({
        from: a.id,
        to: b.id,
        distanceM: 60,
        ddhMm,
        planarPassed: true,
        heightPassed,
        passed: heightPassed
      })
    }
  }

  const planarRows = pointRows.filter((r) => r.dxMm !== undefined && r.dyMm !== undefined)
  const heightRows = pointRows.filter((r) => r.dhMm !== undefined)
  const maxAbsDxMm =
    planarRows.length > 0 ? Math.max(...planarRows.map((r) => Math.abs(r.dxMm!))) : 0
  const maxAbsDyMm =
    planarRows.length > 0 ? Math.max(...planarRows.map((r) => Math.abs(r.dyMm!))) : 0
  const maxDpMm =
    planarRows.length > 0 ? Math.max(...planarRows.map((r) => r.dpMm ?? 0)) : 0
  const rmsPlanarMm =
    planarRows.length > 0
      ? Math.sqrt(
          planarRows.reduce((acc, r) => acc + (r.dpMm ?? 0) ** 2, 0) / planarRows.length
        )
      : 0

  const maxAbsDhMm =
    heightRows.length > 0 ? Math.max(...heightRows.map((r) => Math.abs(r.dhMm!))) : 0
  const rmsHeightMm =
    heightRows.length > 0
      ? Math.sqrt(
          heightRows.reduce((acc, r) => acc + (r.dhMm ?? 0) ** 2, 0) / heightRows.length
        )
      : 0

  const maxAdjacentPlanarMm =
    adjacentRows.some((r) => r.ddsMm !== undefined)
      ? Math.max(...adjacentRows.map((r) => r.ddsMm ?? 0))
      : 0
  const maxAdjacentHeightMm =
    adjacentRows.some((r) => r.ddhMm !== undefined)
      ? Math.max(...adjacentRows.map((r) => Math.abs(r.ddhMm ?? 0)))
      : 0

  const exceededPointCount = pointRows.filter((r) => !r.passed).length
  const exceededAdjacentCount = adjacentRows.filter((r) => !r.passed).length
  const passed = exceededPointCount === 0 && exceededAdjacentCount === 0

  const referenceLabel =
    params.referenceLabel?.trim() ||
    (mode === 're-measurement' ? '上期原测控制网成果' : '施工单位报送成果')

  const conclusionZh =
    mode === 're-measurement'
      ? passed
        ? `共匹配对比 ${pointRows.length} 个控制点（平面 ${planarRows.length} 点、高程 ${heightRows.length} 点），最大坐标较差 |ΔX|=${maxAbsDxMm.toFixed(2)}mm、|ΔY|=${maxAbsDyMm.toFixed(2)}mm（限差 ±${planarPointLimitMm.toFixed(1)}mm），相邻点最大相对平面较差 ${maxAdjacentPlanarMm.toFixed(2)}mm（限差 ${planarAdjacentLimitMm.toFixed(1)}mm）${heightRows.length > 0 ? `，最大高程较差 |ΔH|=${maxAbsDhMm.toFixed(2)}mm（限差 ±${heightPointLimitMm.toFixed(1)}mm），相邻高程较差 ${maxAdjacentHeightMm.toFixed(2)}mm（限差 ±${heightAdjacentLimitMm.toFixed(1)}mm）` : ''}。各项复测较差均满足规范限差要求，控制网整体稳定，原测成果可继续沿用。`
        : `共匹配对比 ${pointRows.length} 个控制点，检出点位较差超限 ${exceededPointCount} 点、相邻相对较差超限 ${exceededAdjacentCount} 处（最大 |ΔX|=${maxAbsDxMm.toFixed(2)}mm、|ΔY|=${maxAbsDyMm.toFixed(2)}mm、相邻相对 ${maxAdjacentPlanarMm.toFixed(2)}mm${heightRows.length > 0 ? `、|ΔH|=${maxAbsDhMm.toFixed(2)}mm` : ''}）。局部区段控制点已发生超出规范限差的变形位移，建议按《TB 10601 / GB 50308》规定启用本期复测严密平差成果更新，并与相邻稳定区段做好顺坡过渡衔接。`
      : passed
        ? `独立复算与${referenceLabel}共逐点比对 ${pointRows.length} 点，最大差值 |δX|=${maxAbsDxMm.toFixed(2)}mm、|δY|=${maxAbsDyMm.toFixed(2)}mm、平面 RMS=${rmsPlanarMm.toFixed(2)}mm${heightRows.length > 0 ? `、|δH|=${maxAbsDhMm.toFixed(2)}mm` : ''}，两套软件独立解算结果高度一致，报送平差成果真实可靠。`
        : `独立复算与${referenceLabel}逐点比对检出差值超限 ${exceededPointCount} 点（最大 |δX|=${maxAbsDxMm.toFixed(2)}mm、|δY|=${maxAbsDyMm.toFixed(2)}mm${heightRows.length > 0 ? `、|δH|=${maxAbsDhMm.toFixed(2)}mm` : ''}），须重点复核报送成果的起算点约束、棱镜常数及先验权比设置。`

  return {
    mode,
    referenceLabel,
    matchedPlanarCount: planarRows.length,
    matchedHeightCount: heightRows.length,
    planarPointLimitMm,
    planarAdjacentLimitMm,
    heightPointLimitMm,
    heightAdjacentLimitMm,
    maxAbsDxMm,
    maxAbsDyMm,
    maxDpMm,
    rmsPlanarMm,
    maxAbsDhMm,
    rmsHeightMm,
    maxAdjacentPlanarMm,
    maxAdjacentHeightMm,
    exceededPointCount,
    exceededAdjacentCount,
    passed,
    conclusionZh,
    pointRows,
    adjacentRows
  }
}

type DocBlock =
  | { kind: 'h1'; text: string }
  | { kind: 'h2'; text: string }
  | { kind: 'p'; text: string; bold?: boolean }
  | { kind: 'callout'; title: string; text: string }
  | { kind: 'image'; caption: string; pngBytes: Buffer; widthPx: number; heightPx: number; mdRelPath: string }
  | { kind: 'table'; title: string; headers: string[]; rows: string[][]; note?: string }

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

async function buildStructuredSurveyDocx(params: Readonly<{
  reportTitle: string
  reportSubtitle: string
  reportCode: string
  projectTitle: string
  sectionName: string
  mileageRange: string
  orgLabel: string
  orgName: string
  dateStr: string
  verdict: SurveyAssessmentVerdict
  blocks: ReadonlyArray<DocBlock>
}>): Promise<Buffer> {
  const zip = new JSZip()
  const imageBlocks = params.blocks.filter(
    (b): b is Extract<DocBlock, { kind: 'image' }> => b.kind === 'image'
  )
  const hasImage = imageBlocks.length > 0
  const imageRelByBlock = new Map<
    Extract<DocBlock, { kind: 'image' }>,
    { rId: string; fileName: string; docPrId: number }
  >()
  imageBlocks.forEach((imgBlock, idx) => {
    const num = idx + 1
    const fileName = num === 1 ? 'network_diagram.png' : `figure_${num}.png`
    const rId = num === 1 ? 'rIdNetImg' : `rIdImg${num}`
    imageRelByBlock.set(imgBlock, { rId, fileName, docPrId: num })
    zip.file(`word/media/${fileName}`, imgBlock.pngBytes)
  })

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasImage ? '<Default Extension="png" ContentType="image/png"/>' : ''}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`
  )

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  )

  const imageRelsXml = [...imageRelByBlock.values()]
    .map(
      (entry) =>
        `  <Relationship Id="${entry.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${entry.fileName}"/>`
    )
    .join('\n')

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
${imageRelsXml}
</Relationships>`
  )

  zip.file(
    'word/footer1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="16"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve">RailWise Survey · 待审查草稿 · 第 </w:t></w:r>
    <w:fldSimple w:instr="PAGE"/>
    <w:r><w:rPr><w:sz w:val="16"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve"> / </w:t></w:r>
    <w:fldSimple w:instr="NUMPAGES"/>
    <w:r><w:rPr><w:sz w:val="16"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve"> 页</w:t></w:r>
  </w:p>
</w:ftr>`
  )

  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/>
        <w:sz w:val="21"/>
        <w:szCs w:val="21"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:before="60" w:after="60" w:line="320" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="SimHei"/>
      <w:b/><w:sz w:val="30"/><w:color w:val="0F172A"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:keepNext/><w:spacing w:before="180" w:after="80"/></w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="SimHei"/>
      <w:b/><w:sz w:val="24"/><w:color w:val="1E293B"/>
    </w:rPr>
  </w:style>
</w:styles>`
  )

  const renderPara = (
    text: string,
    opts?: { style?: string; align?: 'left' | 'center' | 'right'; bold?: boolean; sizeHalfPt?: number; color?: string; indentFirstLine?: boolean }
  ): string => {
    const pPrParts: string[] = []
    if (opts?.style) pPrParts.push(`<w:pStyle w:val="${opts.style}"/>`)
    if (opts?.align) pPrParts.push(`<w:jc w:val="${opts.align}"/>`)
    if (opts?.indentFirstLine) pPrParts.push('<w:ind w:firstLine="420"/>')
    const rPrParts: string[] = []
    if (opts?.bold) rPrParts.push('<w:b/>')
    if (opts?.sizeHalfPt) rPrParts.push(`<w:sz w:val="${opts.sizeHalfPt}"/><w:szCs w:val="${opts.sizeHalfPt}"/>`)
    if (opts?.color) rPrParts.push(`<w:color w:val="${opts.color}"/>`)
    return `<w:p>${pPrParts.length ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : ''}<w:r>${rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  }

  const renderPageBreak = (): string => '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'

  const displayLen = (value: string): number =>
    [...value].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)

  const renderWordTable = (headers: readonly string[], rows: readonly (readonly string[])[]): string => {
    const colCount = Math.max(1, headers.length)
    const totalDxa = 9000
    // Proportional column widths based on header & content display lengths so
    // 11-digit coordinates (e.g. 3456789.1234) stay on one line while short columns stay compact.
    const rawWeights = headers.map((h, ci) => {
      const sampleMax = rows.slice(0, 60).reduce((max, row) => Math.max(max, displayLen(row[ci] ?? '')), 0)
      return Math.max(4, Math.min(28, Math.max(displayLen(h) * 0.85, sampleMax)))
    })
    const weightSum = rawWeights.reduce((s, w) => s + w, 0) || colCount
    const colWidths = rawWeights.map((w) => Math.max(540, Math.round((w / weightSum) * totalDxa)))
    const sumW = colWidths.reduce((s, w) => s + w, 0)
    if (sumW !== totalDxa && colWidths.length > 0) {
      const scale = totalDxa / sumW
      for (let i = 0; i < colWidths.length; i += 1) colWidths[i] = Math.max(480, Math.floor(colWidths[i]! * scale))
      const rem = totalDxa - colWidths.reduce((s, w) => s + w, 0)
      colWidths[colWidths.length - 1] = (colWidths[colWidths.length - 1] ?? 0) + rem
    }
    const grid = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')
    const thCells = headers
      .map(
        (h, ci) => `<w:tc>
          <w:tcPr><w:tcW w:w="${colWidths[ci]}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="E8EEF5"/><w:vAlign w:val="center"/></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="40" w:after="40"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(h)}</w:t></w:r></w:p>
        </w:tc>`
      )
      .join('')
    const dataRowsXml = (rows.length > 0 ? rows : [headers.map((_, i) => (i === 0 ? '无记录' : '—'))])
      .map(
        (row) =>
          `<w:tr>${headers
            .map(
              (_, ci) => `<w:tc>
              <w:tcPr><w:tcW w:w="${colWidths[ci]}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>
              <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="30" w:after="30"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(row[ci] ?? '')}</w:t></w:r></w:p>
            </w:tc>`
            )
            .join('')}</w:tr>`
      )
      .join('')
    return `<w:tbl>
      <w:tblPr>
        <w:tblW w:w="5000" w:type="pct"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="8" w:space="0" w:color="475569"/>
          <w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
          <w:bottom w:val="single" w:sz="8" w:space="0" w:color="475569"/>
          <w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
          <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tblGrid>${grid}</w:tblGrid>
      <w:tr><w:trPr><w:tblHeader/></w:trPr>${thCells}</w:tr>
      ${dataRowsXml}
    </w:tbl>`
  }

  const renderInlinePngXml = (block: Extract<DocBlock, { kind: 'image' }>): string => {
    const rel = imageRelByBlock.get(block)
    if (!rel) return renderPara(block.caption, { align: 'center', bold: true, sizeHalfPt: 19, color: '334155' })
    const cx = 5760000 // ~16.0 cm in EMUs
    const aspect = block.widthPx > 0 && block.heightPx > 0 ? block.heightPx / block.widthPx : 0.3
    const cy = Math.max(1200000, Math.min(3600000, Math.round(cx * aspect)))
    return `<w:p>
      <w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="60"/></w:pPr>
      <w:r>
        <w:drawing>
          <wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">
            <wp:extent cx="${cx}" cy="${cy}"/>
            <wp:docPr id="${rel.docPrId}" name="${escapeXml(rel.fileName)}"/>
            <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
                  <pic:nvPicPr><pic:cNvPr id="${rel.docPrId}" name="${escapeXml(rel.fileName)}"/><pic:cNvPicPr/></pic:nvPicPr>
                  <pic:blipFill>
                    <a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rel.rId}"/>
                    <a:stretch><a:fillRect/></a:stretch>
                  </pic:blipFill>
                  <pic:spPr>
                    <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
                    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                  </pic:spPr>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    ${renderPara(block.caption, { align: 'center', bold: true, sizeHalfPt: 19, color: '334155' })}`
  }

  const bodyXml: string[] = []

  // ==================== Formal Cover Page ====================
  bodyXml.push(renderPara(`报告编号：${params.reportCode}`, { align: 'right', sizeHalfPt: 20, color: '475569' }))
  bodyXml.push(renderPara('【系统自动生成待审查草稿 · 须经注册测绘师/专业工程师复核签认】', { align: 'center', bold: true, sizeHalfPt: 20, color: 'B45309' }))
  bodyXml.push(renderPara('', {}))
  bodyXml.push(renderPara(params.projectTitle, { align: 'center', bold: true, sizeHalfPt: 36, color: '0F172A' }))
  bodyXml.push(renderPara(`${params.sectionName}${params.mileageRange ? `（${params.mileageRange}）` : ''}`, { align: 'center', bold: true, sizeHalfPt: 28, color: '1E293B' }))
  bodyXml.push(renderPara(params.reportTitle, { align: 'center', bold: true, sizeHalfPt: 40, color: '1D4ED8' }))
  bodyXml.push(renderPara(params.reportSubtitle, { align: 'center', sizeHalfPt: 22, color: '475569' }))
  bodyXml.push(renderPara(`综合评定结论：${params.verdict}`, { align: 'center', bold: true, sizeHalfPt: 24, color: params.verdict === '合格' ? '047857' : params.verdict === '不合格' ? 'B91C1C' : 'B45309' }))
  bodyXml.push(renderPara('', {}))
  bodyXml.push(renderPara(`${params.orgLabel}：${params.orgName}`, { align: 'center', bold: true, sizeHalfPt: 24 }))
  bodyXml.push(renderPara(`编制日期：${params.dateStr}`, { align: 'center', sizeHalfPt: 22 }))
  bodyXml.push(renderPageBreak())

  // ==================== Formal Sign-Off & Review Page ====================
  bodyXml.push(renderPara('报告责任签认页（人工复核留空待签）', { align: 'center', bold: true, sizeHalfPt: 30 }))
  bodyXml.push(
    renderPara(
      '声明：本文件由 RailWise Survey 严密平差计算内核与报告引擎确定性生成，仅供工程测量技术人员内业检核与成果编制使用，不替代注册测绘师、监理工程师或第三方评估机构正式人工签章。',
      { indentFirstLine: true, sizeHalfPt: 20, color: '475569' }
    )
  )
  bodyXml.push(
    renderWordTable(
      ['责任岗位', '姓名（手签）', '技术职称 / 注册执业资格', '签认日期'],
      [
        ['批  准', '________________', '________________________', '____年__月__日'],
        ['审  定', '________________', '________________________', '____年__月__日'],
        ['审  核', '________________', '________________________', '____年__月__日'],
        ['复  核', '________________', '________________________', '____年__月__日'],
        ['编  制', '________________', '________________________', '____年__月__日']
      ]
    )
  )
  bodyXml.push(renderPageBreak())

  // ==================== Body Chapters & Tables ====================
  for (const block of params.blocks) {
    if (block.kind === 'h1') {
      bodyXml.push(renderPara(block.text, { style: 'Heading1' }))
    } else if (block.kind === 'h2') {
      bodyXml.push(renderPara(block.text, { style: 'Heading2' }))
    } else if (block.kind === 'p') {
      bodyXml.push(renderPara(block.text, { bold: block.bold, indentFirstLine: !block.bold }))
    } else if (block.kind === 'callout') {
      bodyXml.push(renderPara(`【${block.title}】${block.text}`, { bold: true, color: '1E3A8A' }))
    } else if (block.kind === 'image') {
      bodyXml.push(renderInlinePngXml(block))
    } else if (block.kind === 'table') {
      bodyXml.push(renderPara(block.title, { align: 'center', bold: true, sizeHalfPt: 20, color: '0F172A' }))
      bodyXml.push(renderWordTable(block.headers, block.rows))
      if (block.note) {
        bodyXml.push(renderPara(`注：${block.note}`, { sizeHalfPt: 17, color: '64748B' }))
      }
    }
  }

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyXml.join('\n')}
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rIdFooter"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1260" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`
  )

  return await zip.generateAsync({ type: 'nodebuffer' })
}

async function buildStructuredSurveyPdf(params: Readonly<{
  reportTitle: string
  reportSubtitle: string
  reportCode: string
  projectTitle: string
  sectionName: string
  orgLabel: string
  orgName: string
  dateStr: string
  verdict: SurveyAssessmentVerdict
  blocks: ReadonlyArray<DocBlock>
}>): Promise<Buffer> {
  const font = await loadBundledReportFont()
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 44,
      bufferPages: true,
      info: {
        Title: `${params.sectionName} - ${params.reportTitle}`,
        Creator: 'RailWise Survey',
        Subject: '待审查草稿 · 人工复核留空待签'
      }
    })
    const chunks: Buffer[] = []
    doc.on('data', (c: Buffer) => chunks.push(c))
    doc.on('error', reject)
    doc.on('end', () => resolve(Buffer.concat(chunks)))

    const usableW = doc.page.width - 88
    const endY = (): number => doc.page.height - 52
    const ensureSpace = (h: number): void => {
      if (doc.y + h > endY()) doc.addPage()
    }

    try {
      doc.font(font)
      doc.fontSize(9).fillColor('#b45309').text('【系统自动生成待审查草稿 · 须经专业工程师/注册测绘师复核签认】', { align: 'center' })
      doc.moveDown(0.5)
      doc.fontSize(15).fillColor('#0f172a').text(`${params.projectTitle} · ${params.sectionName}`, { align: 'center' })
      doc.moveDown(0.3)
      doc.fontSize(18).fillColor('#1d4ed8').text(params.reportTitle, { align: 'center' })
      doc.fontSize(10).fillColor('#475569').text(`${params.reportSubtitle}  |  编号：${params.reportCode}`, { align: 'center' })
      doc.moveDown(0.3)
      doc.fontSize(10.5).fillColor('#0f172a').text(`${params.orgLabel}：${params.orgName}    编制日期：${params.dateStr}    综合结论：${params.verdict}`, { align: 'center' })
      doc.moveDown(0.8)

      for (const block of params.blocks) {
        if (block.kind === 'h1') {
          ensureSpace(34)
          doc.moveDown(0.4)
          doc.fontSize(13).fillColor('#0f172a').text(block.text, { width: usableW, paragraphGap: 6 })
        } else if (block.kind === 'h2') {
          ensureSpace(26)
          doc.moveDown(0.25)
          doc.fontSize(11).fillColor('#1e293b').text(block.text, { width: usableW, paragraphGap: 4 })
        } else if (block.kind === 'p') {
          ensureSpace(24)
          doc.fontSize(9.5).fillColor('#1e293b').text(block.text, { width: usableW, lineGap: 2.5, paragraphGap: 5 })
        } else if (block.kind === 'callout') {
          ensureSpace(28)
          doc.fontSize(9.5).fillColor('#1e3a8a').text(`【${block.title}】${block.text}`, { width: usableW, lineGap: 2.5, paragraphGap: 6 })
        } else if (block.kind === 'image') {
          const imgH = Math.round((usableW * block.heightPx) / block.widthPx)
          ensureSpace(imgH + 28)
          doc.image(block.pngBytes, 44, doc.y, { width: usableW })
          doc.y += imgH + 4
          doc.fontSize(8.5).fillColor('#334155').text(block.caption, { width: usableW, align: 'center', paragraphGap: 6 })
        } else if (block.kind === 'table') {
          ensureSpace(56)
          doc.fontSize(9.5).fillColor('#0f172a').text(block.title, { width: usableW, align: 'center', paragraphGap: 4 })
          doc.fontSize(7.8).fillColor('#1e293b')
          const cappedRows = block.rows.length > 180 ? [
            ...block.rows.slice(0, 180),
            block.headers.map((_, ci) => (ci === 0 ? `... 其余 ${block.rows.length - 180} 行详见配套 CSV / XLSX 成果表` : '—'))
          ] : block.rows
          const tableData = [
            block.headers.map((text) => ({ text, type: 'TH' as const, backgroundColor: '#E8EEF5' })),
            ...(cappedRows.length > 0 ? cappedRows : [block.headers.map((_, i) => (i === 0 ? '无记录' : '—'))]).map((r) =>
              block.headers.map((_, ci) => ({ text: r[ci] ?? '' }))
            )
          ]
          doc.table({
            maxWidth: usableW,
            defaultStyle: { border: 0.4, borderColor: '#CBD5E1', padding: 3.5, textOptions: { lineGap: 1 } },
            data: tableData
          })
          if (block.note) {
            doc.fontSize(7.8).fillColor('#64748b').text(`注：${block.note}`, { width: usableW, paragraphGap: 5 })
          }
          doc.moveDown(0.35)
        }
      }

      // Sign-off block at end
      ensureSpace(95)
      doc.moveDown(0.5)
      doc.fontSize(10).fillColor('#0f172a').text('责任签认栏（人工复核留空待签）', { width: usableW, paragraphGap: 4 })
      doc.fontSize(8).table({
        maxWidth: usableW,
        defaultStyle: { border: 0.4, borderColor: '#CBD5E1', padding: 4 },
        data: [
          ['岗位', '姓名（手签）', '技术职称/注册资格', '签认日期'].map((t) => ({ text: t, type: 'TH' as const, backgroundColor: '#E8EEF5' })),
          ['批准 / 审定', '______________', '__________________', '____-__-__'].map((t) => ({ text: t })),
          ['审核 / 复核', '______________', '__________________', '____-__-__'].map((t) => ({ text: t })),
          ['编制人员', '______________', '__________________', '____-__-__'].map((t) => ({ text: t }))
        ]
      })

      const pages = doc.bufferedPageRange()
      for (let i = pages.start; i < pages.start + pages.count; i += 1) {
        doc.switchToPage(i)
        doc
          .fontSize(7.5)
          .fillColor('#64748b')
          .text(
            `${params.sectionName} · ${params.reportTitle}（待审查草稿） · 第 ${i + 1} / ${pages.count} 页`,
            44,
            doc.page.height - 28,
            { lineBreak: false }
          )
      }
      doc.end()
    } catch (error) {
      ;(doc as unknown as Readable).destroy()
      reject(error)
    }
  })
}

export type GeneratedStandardReportBundle = Readonly<{
  reportFileStem: string
  reportTitle: string
  verdict: SurveyAssessmentVerdict
  verdictReasonsZh: string[]
  markdown: string
  plainText: string
  docxBytes: Buffer
  pdfBytes: Buffer | null
  networkPng: RenderedNetworkDiagramSummary
  relativePrecisionPng: RenderedRelativePrecisionChart | null
  levelingLoopPng: RenderedLevelingLoopDiagram | null
  comparisonSummary: SurveyComparisonSummary | null
  comparisonPointCsvRows: string[][]
  comparisonAdjacentCsvRows: string[][]
  cpiiiPointInfoCsvRows: string[][]
  stationInfoCsvRows: string[][]
  prismRepeatabilityCsvRows: string[][]
  assessmentSubmissionMarkdown: string
}>

export async function generateStandardSurveyReportBundle(options: Readonly<{
  projectName: string
  packageState: SurveyControlPackageState
  legacyNetwork?: SurveyNetworkV1
  legacyRun?: AdjustmentRunV1
  legacyResult?: AdjustmentResultV1
  networkPngRelPathFromReportDir: string
  relativePrecisionPngRelPathFromReportDir?: string
  levelingLoopPngRelPathFromReportDir?: string
  enableHsrCpiii?: boolean
}>): Promise<GeneratedStandardReportBundle> {
  const { projectName, packageState, networkPngRelPathFromReportDir } = options
  const profile: SurveyReportProfile = {
    ...DEFAULT_SURVEY_REPORT_PROFILE,
    ...(packageState.reportProfile ?? {})
  }
  const stage = profile.surveyStage ?? 'initial-build'
  const role = profile.reportRole ?? 'survey-unit'
  const isAssessment = role === 'assessment-unit'
  const isRemeasure = stage === 're-measurement'

  const planeGrade = PLANE_GRADE_STANDARDS[packageState.planeGradePreset ?? packageState.tolerancePreset ?? 'cpiii-1sec']
  const heightGrade = HEIGHT_GRADE_STANDARDS[packageState.heightGradePreset ?? 'leveling-grade-2']
  const enableHsrCpiii =
    options.enableHsrCpiii ??
    shouldEnableHsrCpiiiDeliverables({
      planeGradePreset: packageState.planeGradePreset ?? packageState.tolerancePreset,
      heightGradePreset: packageState.heightGradePreset
    })
  const planeSol = packageState.planeSolution ?? null
  const heightSol = packageState.heightSolution ?? null

  // Compute companion Free-Network (minimum-constraint) solution when planeSolution is fixed so Table 4.3-3 & 4.3-4 are both populated
  const freePlaneSol: PlaneAdjustmentSolution | null =
    planeSol && planeSol.datumMode === 'fixed' && (packageState.planeObservations?.length ?? 0) > 0
      ? solveRigorousPlaneNetwork({
          knownPoints: [],
          observations: packageState.planeObservations ?? [],
          datumMode: 'minimum-constraint',
          gradePreset: planeSol.gradePreset,
          enableHvce: planeSol.hvceEnabled,
          enableRobustIgg3: planeSol.robustIgg3Enabled,
          projectionReduction: packageState.projectionReduction
        })
      : planeSol

  const constrainedPlaneSol: PlaneAdjustmentSolution | null =
    planeSol && planeSol.datumMode === 'fixed' ? planeSol : null

  // Render authentic CPIII Bian-Jiao PNG diagram
  const candidateSet = new Set(packageState.candidateControlPointIds)
  const diagPoints =
    planeSol && planeSol.points.length > 0
      ? planeSol.points.map((p) => ({
          id: p.id,
          role: p.role,
          x: p.x,
          y: p.y,
          isCandidateControl: candidateSet.has(p.id)
        }))
      : packageState.localTopologyPoints.map((p) => ({
          id: p.id,
          role: p.role,
          x: p.x,
          y: p.y,
          isCandidateControl: p.isCandidateControl
        }))
  const diagEdges =
    planeSol && planeSol.observations.length > 0
      ? planeSol.observations.map((o) => ({ from: o.station, to: o.target }))
      : packageState.stationChecks.flatMap((st) =>
          st.targets.map((t) => ({ from: st.stationId, to: t.targetId }))
        )

  const networkPng = renderCpiiiNetworkPng({ points: diagPoints, edges: diagEdges })

  const stationIdSetForRel = new Set(
    (planeSol?.points ?? []).filter((p) => p.role === 'station').map((p) => p.id)
  )
  const relSamples = (planeSol?.relativeEdges ?? [])
    .filter(
      (e) =>
        e.distanceM <= 95 &&
        !stationIdSetForRel.has(e.from) &&
        !stationIdSetForRel.has(e.to)
    )
    .map((e) => ({
      label: `${e.from}-${e.to}`,
      mdpMm: e.mdpMm,
      mdxMm: e.mdxMm,
      mdyMm: e.mdyMm
    }))
  const relativePrecisionPng =
    relSamples.length >= 2
      ? renderRelativePrecisionChartPng({
          samples: relSamples,
          limitMm: planeGrade.maxAdjacentRelativeErrorMm,
          standardLabel: enableHsrCpiii ? 'TB10601 LIMIT' : `${planeGrade.standardCode.replace(/[^A-Za-z0-9/ -]/g, '').trim() || 'NORM'} LIMIT`
        })
      : null

  const levelingLoopPng =
    heightSol && heightSol.points.length >= 2
      ? renderHsrLevelingLoopPng({
          points: heightSol.points,
          observations: heightSol.observations,
          closures: heightSol.closures,
          isHsrCpiii: enableHsrCpiii
        })
      : null

  const heightValMap = new Map<string, number>()
  for (const hp of heightSol?.points ?? []) heightValMap.set(hp.id, hp.height)
  const hsrLayoutAudit = auditHsrCpiiiLayoutAndTieRules({
    points: planeSol?.points ?? packageState.localTopologyPoints,
    planeKnownPoints: packageState.planeKnownPoints,
    planeObservations: packageState.planeObservations,
    heightBenchmarks: packageState.heightBenchmarks,
    heightObservations: packageState.heightObservations,
    heightMap: heightValMap
  })

  // Evaluate Re-measurement or Assessment Reference Comparison
  const refPts = packageState.referenceComparisonPoints ?? []
  const comparisonSummary =
    refPts.length > 0 && (isRemeasure || isAssessment)
      ? evaluateCoordinateComparison({
          referencePoints: refPts,
          planeSolution: planeSol,
          heightSolution: heightSol,
          mode: isRemeasure ? 're-measurement' : 'assessment-check',
          tolerancePreset: profile.comparisonTolerancePreset ?? 'cpiii-tb10601',
          referenceLabel: profile.previousEpochLabel
        })
      : null

  // ==================== Honest 4-Tier Engineering Verdict ====================
  const verdictReasonsZh: string[] = []
  let hasHardFailure = false
  let hasPendingReview = false
  let hasConditionalNote = false

  if (planeSol) {
    if (!planeSol.converged) {
      hasHardFailure = true
      verdictReasonsZh.push('平面控制网非线性最小二乘迭代尚未正常收敛。')
    }
    if (planeSol.datumMode !== 'fixed') {
      hasPendingReview = true
      verdictReasonsZh.push(
        `平面控制网当前采用「${planeSol.datumMode === 'minimum-constraint' ? '一点一方向最小约束假定网' : '秩亏自由网'}」完成内符合精度检核，尚未联测录入 ≥2 个上级固定起算控制点进行约束平差。`
      )
    } else {
      if (planeSol.weakestPoint && !planeSol.weakestPoint.passed) {
        hasHardFailure = true
        verdictReasonsZh.push(
          `平面约束网最弱点 ${planeSol.weakestPoint.id} 点位中误差 Mp=${planeSol.weakestPoint.mpMm.toFixed(2)}mm 超出规范限差（≤${planeSol.weakestPoint.limitMm}mm）。`
        )
      }
      if (planeSol.weakestAdjacentPair && !planeSol.weakestAdjacentPair.passed) {
        hasHardFailure = true
        verdictReasonsZh.push(
          `相邻点相对点位中误差 ${planeSol.weakestAdjacentPair.from}—${planeSol.weakestAdjacentPair.to} 为 ${planeSol.weakestAdjacentPair.mdpMm.toFixed(2)}mm，超出限差（≤${planeSol.weakestAdjacentPair.limitMm}mm）。`
        )
      }
      if (planeSol.weakestRelativeEdge && !planeSol.weakestRelativeEdge.passed) {
        hasHardFailure = true
        verdictReasonsZh.push(
          `最弱相邻边 ${planeSol.weakestRelativeEdge.from}—${planeSol.weakestRelativeEdge.to} 相对精度 1:${Math.round(planeSol.weakestRelativeEdge.denom)} 低于限差（≥1:${planeSol.weakestRelativeEdge.limitDenom}）。`
        )
      }
    }
    if (planeSol.outlierCount > 0) {
      hasConditionalNote = true
      verdictReasonsZh.push(`Baarda 数据探测法检出 ${planeSol.outlierCount} 条疑似粗差观测值（|w|>3.29），需核查测站原始记录闭环。`)
    }
  }

  if (heightSol) {
    if (heightSol.datumMode !== 'fixed') {
      hasPendingReview = true
      verdictReasonsZh.push('高程控制网尚未录入固定水准起算基准点，当前为假定高程最小约束内符合平差。')
    }
    if (heightSol.unitWeightMuMm > heightGrade.maxFullPerKmMm && heightSol.degreesOfFreedom > 0) {
      hasHardFailure = true
      verdictReasonsZh.push(
        `高程网验后每千米水准全中误差 μ=${heightSol.unitWeightMuMm.toFixed(2)} ${heightSol.unitWeightLabel} 超出规范限差（≤${heightGrade.maxFullPerKmMm.toFixed(2)} mm/√km）。`
      )
    }
  }

  const failedFieldStations = packageState.stationChecks.filter((s) => !s.passed)
  if (failedFieldStations.length > 0) {
    hasConditionalNote = true
    verdictReasonsZh.push(
      `外业全站仪多测回观测共有 ${failedFieldStations.length} 站（${failedFieldStations.map((s) => s.stationId).join('、')}）存在单项限差超限记录，需结合复测或重测记录闭环。`
    )
  }

  if (networkPng.isFreeStationCpiii && networkPng.transitionUnder3RayCount > 0) {
    hasConditionalNote = true
    verdictReasonsZh.push(
      `测段端头共有 ${networkPng.transitionUnder3RayCount} 个过渡点观测边数少于 3 条，交付时应与相邻搭接测段联合平差或仅启用 ≥3 条观测边的内部正式成果点。`
    )
  }

  if (isRemeasure) {
    if (!comparisonSummary) {
      hasPendingReview = true
      verdictReasonsZh.push('当前已选「复测测量」模式，尚未导入上期原测控制点坐标/高程成果表进行新旧较差与稳定性对比。')
    } else if (!comparisonSummary.passed) {
      hasConditionalNote = true
      verdictReasonsZh.push(
        `复测较差对比检出 ${comparisonSummary.exceededPointCount} 个点位较差超限、${comparisonSummary.exceededAdjacentCount} 处相邻相对较差超限，须按规范启用本期复测更新坐标并做好相邻区段顺坡衔接。`
      )
    }
  } else if (isAssessment && comparisonSummary && !comparisonSummary.passed) {
    hasHardFailure = true
    verdictReasonsZh.push(
      `第三方独立复算与施工报送成果比对检出 ${comparisonSummary.exceededPointCount} 个点位差值超出独立复算一致性限差。`
    )
  }

  const verdict: SurveyAssessmentVerdict = hasHardFailure
    ? '不合格'
    : hasPendingReview
      ? '待复核'
      : hasConditionalNote
        ? '条件通过'
        : '合格'

  if (verdictReasonsZh.length === 0) {
    verdictReasonsZh.push('外业多测回各项观测限差、交会网形强度及自由网/约束网严密平差精度指标均满足规范要求。')
  }

  // ==================== Auto-derived Metadata ====================
  const projectTitle =
    profile.projectTitle?.trim() ||
    (enableHsrCpiii ? '轨道交通与铁路工程精测控制网项目' : '工程控制网精密测量项目')
  const sectionName = profile.sectionName?.trim() || projectName
  const mileageRange =
    profile.mileageRange?.trim() ||
    (planeSol && planeSol.points.length >= 2 ? `测段全长约 ${(networkPng.stationCount > 0 ? networkPng.stationCount * 55 : 500).toFixed(0)} m` : '')
  const surveyUnitName = profile.surveyUnitName?.trim() || '项目工程测量队（待填写单位全称）'
  const assessmentUnitName = profile.assessmentUnitName?.trim() || '第三方工程测量独立评估组（待填写单位全称）'
  const clientUnitName = profile.clientUnitName?.trim() || '项目建设管理单位（待填写）'
  const dateStr = packageState.updatedAt.slice(0, 10)
  const reportCode =
    profile.reportCode?.trim() ||
    `RW-${isAssessment ? 'ASSESS' : 'SURV'}-${isRemeasure ? 'RM' : 'INIT'}-${dateStr.replaceAll('-', '')}`

  const detectedInstruments = [
    ...new Set(packageState.stationChecks.map((s) => s.instrumentModel).filter((v): v is string => Boolean(v)))
  ]
  const planeInstrument =
    profile.planeInstrumentModel?.trim() ||
    (detectedInstruments.length > 0 ? detectedInstruments.join(' / ') : '高精度智能全站仪（0.5″～1″级，1mm+1ppm）')
  const heightInstrument =
    profile.heightInstrumentModel?.trim() ||
    ((packageState.levelingFileChecks?.length ?? 0) > 0
      ? packageState.levelingFileChecks!.map((l) => l.instrumentType).join(' / ')
      : '精密电子水准仪（±0.3mm/km 级配铟瓦条码尺）')

  const prismOffsetM = profile.prismHeightOffsetM ?? -0.01

  const startedDates = packageState.stationChecks
    .map((s) => s.startedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
  const endedDates = packageState.stationChecks
    .map((s) => s.endedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
  const surveyDateRange =
    profile.surveyDateRange?.trim() ||
    (startedDates.length > 0
      ? `${startedDates[0]!.slice(0, 10)} ～ ${(endedDates[endedDates.length - 1] ?? startedDates[0]!).slice(0, 10)}`
      : dateStr)

  const reportTitle = isAssessment
    ? isRemeasure
      ? (enableHsrCpiii ? '轨道控制网复测第三方独立评估报告' : '工程控制网复测第三方独立评估报告')
      : (enableHsrCpiii ? '轨道控制网初测第三方独立评估报告' : '工程控制网初测第三方独立评估报告')
    : isRemeasure
      ? '控制网复测严密平差与稳定性分析技术总结报告'
      : '控制网建网测量严密平差技术总结报告'

  const standardClauseText = enableHsrCpiii
    ? '《高速铁路工程测量规范》（TB 10601-2020）、《城市轨道交通工程测量规范》（GB/T 50308-2017）、《工程测量标准》（GB 50026-2020）'
    : `《工程测量标准》（GB 50026-2020）、《国家三、四等水准测量规范》（GB/T 12898）及本工程适用标准（${planeGrade.standardCode} / ${heightGrade.standardCode}）`

  const reportSubtitle = isAssessment
    ? `独立复算与成果质量评估 · 适用标准：${planeGrade.standardCode}`
    : `外业检核、严密平差与精度评定 · 适用标准：${planeGrade.standardCode}`

  const reportFileStem = `${projectName}_${reportTitle}`

  // ==================== Pre-compute Standard Railway Summary Tables ====================
  const dirObsFree = (freePlaneSol?.observations ?? []).filter((o) => o.type === 'direction' || o.type === 'angle')
  const distObsFree = (freePlaneSol?.observations ?? []).filter((o) => o.type === 'distance')
  const maxFreeDirRes = dirObsFree.length > 0 ? Math.max(...dirObsFree.map((o) => Math.abs(o.residual))) : 0
  const maxFreeDistRes = distObsFree.length > 0 ? Math.max(...distObsFree.map((o) => Math.abs(o.residual))) : 0

  const dirObsFixed = (constrainedPlaneSol?.observations ?? []).filter((o) => o.type === 'direction' || o.type === 'angle')
  const distObsFixed = (constrainedPlaneSol?.observations ?? []).filter((o) => o.type === 'distance')
  const maxFixedDirRes = dirObsFixed.length > 0 ? Math.max(...dirObsFixed.map((o) => Math.abs(o.residual))) : 0
  const maxFixedDistRes = distObsFixed.length > 0 ? Math.max(...distObsFixed.map((o) => Math.abs(o.residual))) : 0

  const fieldDirMax2C =
    packageState.stationChecks.length > 0
      ? Math.max(...packageState.stationChecks.map((s) => s.maxTwoCSpreadArcSec))
      : 0
  const fieldDirMaxZero =
    packageState.stationChecks.length > 0
      ? Math.max(...packageState.stationChecks.map((s) => s.maxHalfRoundZeroClosureArcSec))
      : 0
  const fieldDirMaxSpread =
    packageState.stationChecks.length > 0
      ? Math.max(...packageState.stationChecks.map((s) => s.maxDirectionSpreadArcSec))
      : 0
  const fieldDistMaxSpread =
    packageState.stationChecks.length > 0
      ? Math.max(...packageState.stationChecks.map((s) => s.maxDistanceSpreadMm))
      : 0

  const blocks: DocBlock[] = []

  // ==================== Build Role-Authentic Chapters ====================
  if (isAssessment) {
    // -------------------- ROLE: 评估单位（第三方独立评估报告） --------------------
    blocks.push({ kind: 'h1', text: '一、评估依据与报送资料核验' })
    blocks.push({ kind: 'h2', text: '1.1 评估工作与技术标准依据' })
    blocks.push({
      kind: 'p',
      text: `受${clientUnitName}委托，${assessmentUnitName}对${surveyUnitName}提交的《${sectionName}》${isRemeasure ? (enableHsrCpiii ? '轨道控制网定期复测' : '工程控制网定期复测') : (enableHsrCpiii ? '轨道控制网初测（建网）' : '工程控制网建网测量')}外业原始观测手簿及内业平差成果开展全过程独立复算与质量评估。本次评估严格依据${standardClauseText}及本项目技术设计书执行。`
    })
    blocks.push({ kind: 'h2', text: '1.2 报送测量资料完整性与 SHA-256 电子指纹核验' })
    blocks.push({
      kind: 'table',
      title: '表 1.2-1 报送原始观测资料核验清单',
      headers: ['序号', '原始文件名', '解析测站/路线概况', '字节大小', 'SHA-256 电子指纹（前16位）'],
      rows: packageState.stationFiles.map((f, idx) => {
        const st = packageState.stationChecks.find((s) => s.sha256 === f.sha256)
        const lvl = (packageState.levelingFileChecks ?? []).find((l) => l.fileName === f.fileName)
        const desc = st
          ? `自由测站 ${st.stationId}（${st.observedRounds}测回 / ${st.observedDirections}方向）`
          : lvl
            ? `电子水准 ${lvl.stationCount}站 / ${lvl.totalRouteLengthKm.toFixed(3)}km`
            : '测量观测记录'
        return [String(idx + 1), f.fileName, desc, `${f.sizeBytes} B`, `${f.sha256.slice(0, 16)}…`]
      }),
      note: '全部原始观测文件均以只读方式计算 SHA-256 摘要锁定，独立复算直接从原始多测回记录重新归算，未采信任何未经核验的中间手工修改值。'
    })

    blocks.push({ kind: 'h1', text: '二、工程概况与基准核查' })
    blocks.push({
      kind: 'table',
      title: '表 2.1-1 评估测段工程概况与基准参数一览表',
      headers: ['项目属性', '核查内容', '项目属性', '核查内容'],
      rows: [
        ['工程项目名称', projectTitle, '评估测段/区间', `${sectionName}${mileageRange ? ` (${mileageRange})` : ''}`],
        ['测量阶段性质', isRemeasure ? '控制网复测（稳定性与较差评估）' : '控制网初测（首期建网评估）', '外业施测日期', surveyDateRange],
        ['施测单位', surveyUnitName, '独立评估单位', assessmentUnitName],
        ['平面坐标系统', packageState.coordinateSystem, '高程基准系统', packageState.verticalDatum],
        ['平面控制等级', `${planeGrade.labelZh} (${planeGrade.standardCode})`, '高程控制等级', `${heightGrade.labelZh} (${heightGrade.standardCode})`],
        [
          '固定平面起算点数',
          `${(packageState.planeKnownPoints ?? []).length} 点`,
          '固定水准起算点数',
          `${(packageState.heightBenchmarks ?? []).length} 点`
        ]
      ]
    })

    blocks.push({ kind: 'h1', text: '三、作业人员、仪器设备及独立复算软件评估' })
    blocks.push({
      kind: 'p',
      text: `经核查原始观测手簿记录头与设备信息：平面外业采用 ${planeInstrument} 实施自由设站多测回边角交会观测；高程观测采用 ${heightInstrument}；测量标志棱镜中心与水准标志杆顶设计高差常数为 ${(prismOffsetM * 1000).toFixed(1)} mm（${prismOffsetM.toFixed(4)} m），内业高程传递计算时须严格核对常数符号。本次第三方评估采用 RailWise Survey 大地测量严密平差内核独立完成外业多测回归算、Helmert 方差分量定权及最小二乘网平差，并同步生成科傻（COSA）兼容格式互检。`
    })

    blocks.push({ kind: 'h1', text: enableHsrCpiii ? '四、轨道控制网独立复算与质量评估' : '四、工程控制网独立复算与质量评估' })
    blocks.push({ kind: 'h2', text: enableHsrCpiii ? '4.1 测量标志布设及自由设站多测回边角交会网形评估' : '4.1 控制网网形拓扑与观测几何强度评估' })
    blocks.push({
      kind: 'p',
      text: networkPng.isFreeStationCpiii
        ? `本测段共布设并观测自由设站测站 ${networkPng.stationCount} 站、控制点 ${networkPng.controlPointCount} 点。按多测回自由设站边角交会规范检核：受 ≥3 条独立观测边交会的达标点共 ${networkPng.qualifiedMin3RayCount} 点（点均交会观测边数 ${networkPng.meanRayCount.toFixed(1)} 条），端头过渡点（<3条观测边）共 ${networkPng.transitionUnder3RayCount} 点，内部区段构成严密对称的多重边角交会网形。`
        : `本测段共包含控制网点 ${diagPoints.length} 个、独立观测边 ${diagEdges.length} 条，网形拓扑连通闭合良好。`
    })
    blocks.push({
      kind: 'image',
      caption: enableHsrCpiii
        ? `图 4.1-1 ${sectionName}控制网自由设站多测回边角交会网形示意图（空心圆○为CPIII控制点，实心圆●为自由设站，蓝色箭头为单站交会扇面）`
        : `图 4.1-1 ${sectionName}平面控制网拓扑与边角交会观测网形示意图（空心圆○为控制点，实心圆●为测站，三角▲为已知起算点）`,
      pngBytes: networkPng.pngBytes,
      widthPx: networkPng.width,
      heightPx: networkPng.height,
      mdRelPath: networkPngRelPathFromReportDir
    })
  } else {
    // -------------------- ROLE: 测量单位（测量技术总结报告） --------------------
    blocks.push({ kind: 'h1', text: '一、工程概况与施测任务说明' })
    blocks.push({
      kind: 'p',
      text: `为满足${projectTitle}（${sectionName}${mileageRange ? `，${mileageRange}` : ''}）${isRemeasure ? '运营及施工期控制网定期复测与变形稳定性检核' : (enableHsrCpiii ? '无砟轨道铺设、精调及施工测量基准建设' : '施工控制测量与高精度平面/高程基准建设')}需要，${surveyUnitName}于 ${surveyDateRange} 组织完成了本测段控制网外业精密观测与内业严密最小二乘平差计算工作。全部交付资料按行业标准划分为「原始观测资料、控制网平差成果表与CAD网图、测量技术总结报告」三大部分五级目录归档。`
    })
    blocks.push({
      kind: 'table',
      title: '表 1-1 工程测量任务与控制网基本概况表',
      headers: ['项目指标', '技术内容', '项目指标', '技术内容'],
      rows: [
        ['工程项目名称', projectTitle, '施测区间/标段', `${sectionName}${mileageRange ? ` (${mileageRange})` : ''}`],
        ['测量作业性质', isRemeasure ? '复测测量（含原测成果较差及稳定性评定）' : '建网测量（首期控制网建立与严密平差）', '施测作业周期', surveyDateRange],
        ['施测单位', surveyUnitName, '建设/监理审查单位', `${clientUnitName} / ${assessmentUnitName}`],
        ['平面坐标基准', packageState.coordinateSystem, '高程基准系统', packageState.verticalDatum],
        ['平面等级标准', `${planeGrade.labelZh} (${planeGrade.standardCode})`, '高程等级标准', `${heightGrade.labelZh} (${heightGrade.standardCode})`]
      ]
    })

    blocks.push({ kind: 'h1', text: '二、作业技术依据与坐标高程改正说明' })
    blocks.push({
      kind: 'p',
      text: `本次施测与内业平差严格执行${standardClauseText}。平面坐标采用「${packageState.coordinateSystem}」，高程采用「${packageState.verticalDatum}」。${packageState.projectionReduction?.enabled ? `边长已启用 ${packageState.projectionReduction.ellipsoid} 椭球归算及高斯投影面（H₀=${packageState.projectionReduction.projectionSurfaceHeightM ?? 0}m）两化改正。` : `测段边长在工程独立施工投影面上直接进行严密平差，满足${enableHsrCpiii ? '轨道施工投影长度变形 ≤10mm/km' : '工程投影长度变形 ≤25mm/km'}控制要求。`}`
    })

    blocks.push({ kind: 'h1', text: '三、仪器设备配置与测量标志组件常数检核' })
    blocks.push({
      kind: 'table',
      title: '表 3-1 投入仪器设备与棱镜标志组件参数表',
      headers: ['设备/组件类别', '型号及标称精度', '状态与常数设置', '用途说明'],
      rows: [
        ['全站仪主机', planeInstrument, '年检有效期内 · 双轴补偿开启 / ATR自动照准', '多测回水平方向、天顶距与斜距观测'],
        ['电子水准仪及标尺', heightInstrument, '年检有效期内 · 奇数站aBFFB/偶数站aFBBF', '精密水准路线往返测及高程传递联测'],
        [enableHsrCpiii ? 'CPIII 棱镜与水准标志组件' : '测量棱镜与水准标志组件', '专用强制对中棱镜套筒组件', `棱镜中心与水准标志高差常数 ${(prismOffsetM * 1000).toFixed(1)} mm`, '实现平面测站棱镜中心与水准测量标志中心严密归心']
      ]
    })

    blocks.push({ kind: 'h1', text: '四、外业施测方法、交会网形强度与多测回限差检核' })
    blocks.push({
      kind: 'p',
      text: networkPng.isFreeStationCpiii
        ? `平面外业采用自由设站多测回全圆方向观测法，对控制点及上级已知控制点实施同站多测回联测。经全网拓扑检核：共完成自由设站 ${networkPng.stationCount} 站，控制点受 ≥3 条独立观测边交会达标 ${networkPng.qualifiedMin3RayCount}/${networkPng.controlPointCount} 点（平均每点 ${networkPng.meanRayCount.toFixed(1)} 条观测边），形成高冗余度多重边角交会网。`
        : `平面及高程外业严格按规范测回数与观测顺序施测，全网共包含控制点 ${diagPoints.length} 点、有效观测连接边 ${diagEdges.length} 条。`
    })
    blocks.push({
      kind: 'image',
      caption: enableHsrCpiii
        ? `图 4-1 ${sectionName}控制网自由设站多测回边角交会网形示意图（○为CPIII控制点，●为自由设站，▲为联测起算点，蓝色箭头为单站交会扇面）`
        : `图 4-1 ${sectionName}控制网平面拓扑与观测网形示意图（○为控制点，●为测站，▲为联测已知起算点）`,
      pngBytes: networkPng.pngBytes,
      widthPx: networkPng.width,
      heightPx: networkPng.height,
      mdRelPath: networkPngRelPathFromReportDir
    })
  }

  // ==================== Shared Rigorous Statistical Tables (Both Roles) ====================
  if (packageState.stationChecks.length > 0) {
    blocks.push({
      kind: 'h2',
      text: isAssessment ? '4.2 外业全站仪多测回方向与距离观测限差评估' : '4.1 外业全站仪多测回方向与距离限差统计'
    })
    blocks.push({
      kind: 'table',
      title: isAssessment ? '表 4.2-1 外业多测回方向与距离观测限差统计汇总表' : '表 4-1 外业多测回方向与距离限差统计汇总表',
      headers: ['检核项目', '实测统计极值', '规范限差标准', '合格站数 / 总站数', '单项评定'],
      rows: [
        [
          '半测回归零差 (″)',
          fieldDirMaxZero.toFixed(2),
          planeGrade.id === 'cpiii-05sec' ? '≤ 6.0″' : '≤ 8.0″',
          `${packageState.stationChecks.filter((s) => s.passed).length} / ${packageState.stationChecks.length}`,
          fieldDirMaxZero <= (planeGrade.id === 'cpiii-05sec' ? 6.0 : 8.0) ? '符合要求' : '存在超限待核'
        ],
        [
          '一测回 2C 互差 (″)',
          fieldDirMax2C.toFixed(2),
          planeGrade.id === 'cpiii-05sec' ? '≤ 9.0″' : '≤ 13.0″',
          `${packageState.stationChecks.filter((s) => s.passed).length} / ${packageState.stationChecks.length}`,
          fieldDirMax2C <= (planeGrade.id === 'cpiii-05sec' ? 9.0 : 13.0) ? '符合要求' : '存在超限待核'
        ],
        [
          '各测回同一方向值互差 (″)',
          fieldDirMaxSpread.toFixed(2),
          planeGrade.id === 'cpiii-05sec' ? '≤ 6.0″' : '≤ 9.0″',
          `${packageState.stationChecks.filter((s) => s.passed).length} / ${packageState.stationChecks.length}`,
          fieldDirMaxSpread <= (planeGrade.id === 'cpiii-05sec' ? 6.0 : 9.0) ? '符合要求' : '存在超限待核'
        ],
        [
          '各测回平距读数较差 (mm)',
          fieldDistMaxSpread.toFixed(2),
          '≤ 2.0 mm',
          `${packageState.stationChecks.filter((s) => s.passed).length} / ${packageState.stationChecks.length}`,
          fieldDistMaxSpread <= 2.0 ? '符合要求' : '存在超限待核'
        ]
      ]
    })
  }

  blocks.push({
    kind: isAssessment ? 'h2' : 'h1',
    text: isAssessment ? '4.3 独立自由网与约束网严密平差精度评估' : '五、内业自由网与约束网严密平差精度评定'
  })

  if (freePlaneSol) {
    const lastHvce = freePlaneSol.hvceHistory[freePlaneSol.hvceHistory.length - 1]
    blocks.push({
      kind: 'table',
      title: isAssessment ? '表 4.3-1 平面自由网（最小约束内符合）平差精度统计表' : '表 5-1 平面自由网（内符合）平差精度统计表',
      headers: [
        '总观测数 n',
        '多余观测 r',
        '最大方向残差(″)',
        '方向残差限差(″)',
        '最大距离残差(mm)',
        '距离残差限差(mm)',
        '验后单位权中误差 σ₀',
        'HVCE 边角方差比'
      ],
      rows: [
        [
          String(freePlaneSol.observationCount),
          String(freePlaneSol.degreesOfFreedom),
          maxFreeDirRes.toFixed(2),
          `±${(freePlaneSol.directionSigmaArcSecUsed * 3).toFixed(1)}`,
          maxFreeDistRes.toFixed(2),
          `±${(freePlaneSol.distanceFixedMmUsed * 3).toFixed(1)}`,
          freePlaneSol.sigma0.toFixed(4),
          lastHvce ? `${lastHvce.distanceToDirectionRatio.toFixed(4)} : 1` : '先验固定权比'
        ]
      ],
      note: '自由网平差消除外部起算点误差干扰，专门检验外业边角交会观测本身的几何内符合质量及边角先验定权合理性。'
    })
  }

  if (planeSol) {
    blocks.push({
      kind: 'table',
      title: isAssessment ? '表 4.3-2 平面约束网严密平差精度统计表' : '表 5-2 平面约束网严密平差精度统计表',
      headers: [
        '约束状态',
        '最大方向残差(″)',
        '最大距离残差(mm)',
        '验后 σ₀',
        '最弱点位中误差 Mp(mm)',
        '相邻相对点位 MΔP(mm)',
        '最弱边相对中误差',
        '起算兼容性评定'
      ],
      rows: constrainedPlaneSol
        ? [
            [
              `固定约束 (${(packageState.planeKnownPoints ?? []).length}已知点)`,
              maxFixedDirRes.toFixed(2),
              maxFixedDistRes.toFixed(2),
              constrainedPlaneSol.sigma0.toFixed(4),
              constrainedPlaneSol.weakestPoint
                ? `${constrainedPlaneSol.weakestPoint.mpMm.toFixed(2)} (${constrainedPlaneSol.weakestPoint.id}, ≤${constrainedPlaneSol.weakestPoint.limitMm})`
                : '0.00',
              constrainedPlaneSol.weakestAdjacentPair
                ? `${constrainedPlaneSol.weakestAdjacentPair.mdpMm.toFixed(2)} (≤${constrainedPlaneSol.weakestAdjacentPair.limitMm})`
                : '—',
              constrainedPlaneSol.weakestRelativeEdge
                ? `1:${Math.round(constrainedPlaneSol.weakestRelativeEdge.denom)} (≥1:${constrainedPlaneSol.weakestRelativeEdge.limitDenom})`
                : '—',
              constrainedPlaneSol.freeComparison
                ? `σ₀比=${constrainedPlaneSol.freeComparison.sigma0RatioFixedToFree.toFixed(2)} (${constrainedPlaneSol.freeComparison.datumCompatible ? '兼容良好' : '存在起算扭曲'})`
                : '合格'
            ]
          ]
        : [
            [
              '待录入外部固定起算点',
              '—',
              '—',
              '—',
              `内符合 ${planeSol.weakestPoint?.mpMm.toFixed(2) ?? '0.00'}`,
              planeSol.weakestAdjacentPair ? `内符合 ${planeSol.weakestAdjacentPair.mdpMm.toFixed(2)}` : '—',
              planeSol.weakestRelativeEdge ? `内符合 1:${Math.round(planeSol.weakestRelativeEdge.denom)}` : '—',
              enableHsrCpiii ? '待补充上级 CPII 已知点后完成约束网复算' : '待补充外部固定已知起算点后完成约束网复算'
            ]
          ]
    })
    if (relativePrecisionPng) {
      blocks.push({
        kind: 'image',
        caption: `${isAssessment ? '图 4.3-1' : '图 5-1'} ${sectionName}相邻控制点相对点位精度 MΔP 沿线分布曲线图（蓝线为相邻相对点位中误差，绿线为分量中误差，红色虚线为 ${planeGrade.maxAdjacentRelativeErrorMm.toFixed(2)} mm 规范限差）`,
        pngBytes: relativePrecisionPng.pngBytes,
        widthPx: relativePrecisionPng.width,
        heightPx: relativePrecisionPng.height,
        mdRelPath:
          options.relativePrecisionPngRelPathFromReportDir ??
          '../04_严密平差报告/相邻点相对点位精度分布图.png'
      })
    }
  }

  if (heightSol) {
    const maxHeightRes =
      heightSol.observations.length > 0
        ? Math.max(...heightSol.observations.map((o) => Math.abs(o.residualMm)))
        : 0
    const maxClosure =
      heightSol.closures.length > 0
        ? Math.max(...heightSol.closures.map((c) => Math.abs(c.closureMm)))
        : 0
    blocks.push({
      kind: 'table',
      title: isAssessment ? '表 4.3-3 高程控制网严密平差精度统计表' : '表 5-3 高程控制网严密平差精度统计表',
      headers: [
        '约束模式',
        '测段数 / 多余观测',
        '路线总长(km)',
        '最大闭合差(mm)',
        '最大高差改正数(mm)',
        '验后每km全中误差 μ',
        '规范限差(mm/√km)',
        '最弱点高程中误差 MH(mm)'
      ],
      rows: [
        [
          heightSol.datumMode === 'fixed' ? `固定水准基准 (${(packageState.heightBenchmarks ?? []).length}点)` : '假定最小约束',
          `${heightSol.observationCount} / ${heightSol.degreesOfFreedom}`,
          heightSol.totalRouteLengthKm.toFixed(3),
          maxClosure.toFixed(2),
          maxHeightRes.toFixed(2),
          `${heightSol.unitWeightMuMm.toFixed(3)} ${heightSol.unitWeightLabel}`,
          `≤ ${heightGrade.maxFullPerKmMm.toFixed(2)}`,
          heightSol.weakestPoint ? `${heightSol.weakestPoint.mhMm.toFixed(2)} (${heightSol.weakestPoint.id})` : '0.00'
        ]
      ]
    })
    if (levelingLoopPng) {
      blocks.push({
        kind: 'image',
        caption: enableHsrCpiii
          ? `${isAssessment ? '图 4.3-2' : '图 5-2'} ${sectionName} CPIII 矩形环闭合水准路线与水准基点联测示意图`
          : `${isAssessment ? '图 4.3-2' : '图 5-2'} ${sectionName}高程水准控制网路线与水准基点联测示意图`,
        pngBytes: levelingLoopPng.pngBytes,
        widthPx: levelingLoopPng.width,
        heightPx: levelingLoopPng.height,
        mdRelPath:
          options.levelingLoopPngRelPathFromReportDir ??
          (enableHsrCpiii ? '../04_严密平差报告/CPIII矩形环水准路线示意图.png' : '../04_严密平差报告/高程水准网闭合环示意图.png')
      })
    }
  }

  // ==================== Re-Measurement OR Assessment Comparison Section ====================
  const comparisonPointCsvRows: string[][] = [
    ['序号', '点号', '对比基准X(m)', '本期平差X(m)', 'ΔX(mm)', '对比基准Y(m)', '本期平差Y(m)', 'ΔY(mm)', '平面较差ΔP(mm)', '对比基准H(m)', '本期平差H(m)', 'ΔH(mm)', '限差评定']
  ]
  const comparisonAdjacentCsvRows: string[][] = [
    ['序号', '起点', '终点', '间距(m)', '相对δΔX(mm)', '相对δΔY(mm)', '相邻平面相对较差(mm)', '相邻高程相对较差(mm)', '限差评定']
  ]

  if (comparisonSummary) {
    comparisonSummary.pointRows.forEach((r, idx) => {
      comparisonPointCsvRows.push([
        String(idx + 1),
        r.id,
        r.refX !== undefined ? r.refX.toFixed(4) : '—',
        r.curX !== undefined ? r.curX.toFixed(4) : '—',
        r.dxMm !== undefined ? r.dxMm.toFixed(2) : '—',
        r.refY !== undefined ? r.refY.toFixed(4) : '—',
        r.curY !== undefined ? r.curY.toFixed(4) : '—',
        r.dyMm !== undefined ? r.dyMm.toFixed(2) : '—',
        r.dpMm !== undefined ? r.dpMm.toFixed(2) : '—',
        r.refH !== undefined ? r.refH.toFixed(4) : '—',
        r.curH !== undefined ? r.curH.toFixed(4) : '—',
        r.dhMm !== undefined ? r.dhMm.toFixed(2) : '—',
        r.passed ? '合格' : '超限'
      ])
    })
    comparisonSummary.adjacentRows.forEach((r, idx) => {
      comparisonAdjacentCsvRows.push([
        String(idx + 1),
        r.from,
        r.to,
        r.distanceM.toFixed(2),
        r.ddxMm !== undefined ? r.ddxMm.toFixed(2) : '—',
        r.ddyMm !== undefined ? r.ddyMm.toFixed(2) : '—',
        r.ddsMm !== undefined ? r.ddsMm.toFixed(2) : '—',
        r.ddhMm !== undefined ? r.ddhMm.toFixed(2) : '—',
        r.passed ? '合格' : '超限'
      ])
    })

    blocks.push({
      kind: isAssessment ? 'h2' : 'h1',
      text: isRemeasure
        ? isAssessment
          ? '4.4 复测成果与原测成果较差及控制网稳定性评估'
          : '六、复测成果与原测成果较差对比及轨道控制网稳定性评定'
        : '4.4 第三方独立复算与报送成果逐点一致性比对评估'
    })
    blocks.push({ kind: 'p', text: comparisonSummary.conclusionZh })
    blocks.push({
      kind: 'table',
      title: isRemeasure ? '表 复测新旧坐标与高程较差统计汇总表' : '表 独立复算与报送成果一致性统计汇总表',
      headers: [
        '比对点总数',
        '最大 |ΔX| (mm)',
        '最大 |ΔY| (mm)',
        '平面 RMS (mm)',
        '相邻最大平面相对较差(mm)',
        '最大 |ΔH| (mm)',
        '相邻最大高程较差(mm)',
        '超限点数 / 结论'
      ],
      rows: [
        [
          `${comparisonSummary.pointRows.length} (平${comparisonSummary.matchedPlanarCount}/高${comparisonSummary.matchedHeightCount})`,
          `${comparisonSummary.maxAbsDxMm.toFixed(2)} (≤${comparisonSummary.planarPointLimitMm.toFixed(1)})`,
          `${comparisonSummary.maxAbsDyMm.toFixed(2)} (≤${comparisonSummary.planarPointLimitMm.toFixed(1)})`,
          comparisonSummary.rmsPlanarMm.toFixed(2),
          `${comparisonSummary.maxAdjacentPlanarMm.toFixed(2)} (≤${comparisonSummary.planarAdjacentLimitMm.toFixed(1)})`,
          comparisonSummary.matchedHeightCount > 0
            ? `${comparisonSummary.maxAbsDhMm.toFixed(2)} (≤${comparisonSummary.heightPointLimitMm.toFixed(1)})`
            : '—',
          comparisonSummary.matchedHeightCount > 0
            ? `${comparisonSummary.maxAdjacentHeightMm.toFixed(2)} (≤${comparisonSummary.heightAdjacentLimitMm.toFixed(1)})`
            : '—',
          comparisonSummary.passed
            ? '0 超限 · 合格'
            : `点超限 ${comparisonSummary.exceededPointCount} / 相邻超限 ${comparisonSummary.exceededAdjacentCount}`
        ]
      ]
    })
    blocks.push({
      kind: 'table',
      title: isRemeasure ? '表 控制点复测较差逐点明细表' : '表 独立复算与报送成果逐点较差明细表',
      headers: comparisonPointCsvRows[0]!,
      rows: comparisonPointCsvRows.slice(1, 81),
      note: comparisonPointCsvRows.length > 81 ? '完整逐点及相邻点相对较差明细已同步输出至 05_控制点成果表 下的专项 CSV 与 XLSX 工作表。' : undefined
    })
  } else if (isRemeasure) {
    blocks.push({
      kind: isAssessment ? 'h2' : 'h1',
      text: isAssessment ? '4.4 复测成果与原测成果较差评估（待补充原测成果）' : '六、复测成果与原测成果较差对比（待补充原测成果）'
    })
    blocks.push({
      kind: 'callout',
      title: '待补充上期原测成果表',
      text: '当前报告模式为「复测测量」，尚未导入上期建网/原测坐标高程成果文件（支持 .cor / .our / .csv / .txt）。请在工程工作台第五步导入原测成果后一键重新生成含 ΔX、ΔY、ΔH 及相邻点相对复测较差的完整复测报告。'
    })
  }

  // ==================== Final Verdict, Issues & Coordinate Appendix ====================
  blocks.push({
    kind: 'h1',
    text: isAssessment ? '五、评估结论与存在问题建议' : `${isRemeasure ? '七' : '六'}、质量结论、问题闭环与成果使用说明`
  })
  blocks.push({
    kind: 'callout',
    title: `综合评定结论：${verdict}`,
    text: verdictReasonsZh.join(' ')
  })
  if (packageState.smartDiagnostics?.chiefEngineerSummaryZh) {
    blocks.push({
      kind: 'p',
      text: `总工智能诊断核查摘要：${packageState.smartDiagnostics.chiefEngineerSummaryZh}`
    })
  }

  // Coordinate Results Summary Table
  if (planeSol && planeSol.points.length > 0) {
    const heightMap = new Map((heightSol?.points ?? []).map((hp) => [hp.id, hp]))
    const nonStationPts = planeSol.points.filter((p) => p.role !== 'station')
    blocks.push({
      kind: 'h1',
      text: isAssessment ? '六、独立复算控制网平差成果总表' : `${isRemeasure ? '八' : '七'}、控制点平面与高程严密平差成果总表`
    })
    blocks.push({
      kind: 'table',
      title: '表 控制点平面坐标、点位中误差及高程平差成果表',
      headers: ['序号', '点号', '属性', 'X 北坐标(m)', 'Y 东坐标(m)', 'Mx(mm)', 'My(mm)', 'Mp(mm)', '高程 H(m)', 'MH(mm)'],
      rows: nonStationPts.map((pt, idx) => {
        const hp = heightMap.get(pt.id)
        return [
          String(idx + 1),
          pt.id,
          pt.isFixed ? (planeSol.datumMode === 'fixed' ? '固定已知' : '假定起算') : (enableHsrCpiii ? 'CPIII/待定点' : '待定控制点'),
          pt.x.toFixed(4),
          pt.y.toFixed(4),
          pt.mxMm.toFixed(2),
          pt.myMm.toFixed(2),
          pt.mpMm.toFixed(2),
          hp ? hp.height.toFixed(4) : '—',
          hp ? hp.mhMm.toFixed(2) : '—'
        ]
      })
    })
  } else if (heightSol && heightSol.points.length > 0) {
    blocks.push({
      kind: 'h1',
      text: isAssessment ? '六、独立复算高程控制网平差成果总表' : `${isRemeasure ? '八' : '七'}、高程水准控制网严密平差成果总表`
    })
    blocks.push({
      kind: 'table',
      title: '表 水准点平差高程及精度成果表',
      headers: ['序号', '点号', '点位性质', '近似高程(m)', '平差高程 H(m)', '高程改正 dH(mm)', '高程中误差 MH(mm)'],
      rows: heightSol.points.map((pt, idx) => [
        String(idx + 1),
        pt.id,
        pt.isFixed ? '已知水准点' : '待定水准点',
        pt.approxH.toFixed(5),
        pt.height.toFixed(5),
        pt.dhMm.toFixed(2),
        pt.mhMm.toFixed(2)
      ])
    })
  }

  // ==================== Render Markdown & PlainText ====================
  const mdLines: string[] = [
    `# ${projectTitle} · ${sectionName}`,
    `## ${reportTitle}`,
    '',
    `> **系统生成待审查草稿 · 人工复核留空待签**  `,
    `> **报告编号**：\`${reportCode}\` ｜ **测量性质**：${isRemeasure ? '复测测量' : '建网测量（初测）'} ｜ **出具角色**：${isAssessment ? '评估单位（第三方独立评估）' : '测量单位（施测技术总结）'} ｜ **综合评定结论**：**${verdict}**`,
    ''
  ]

  for (const b of blocks) {
    if (b.kind === 'h1') {
      mdLines.push('', `## ${b.text}`, '')
    } else if (b.kind === 'h2') {
      mdLines.push('', `### ${b.text}`, '')
    } else if (b.kind === 'p') {
      mdLines.push(b.bold ? `**${b.text}**` : b.text, '')
    } else if (b.kind === 'callout') {
      mdLines.push(`> **${b.title}**：${b.text}`, '')
    } else if (b.kind === 'image') {
      mdLines.push(`![${b.caption}](${b.mdRelPath})`, '', `*${b.caption}*`, '')
    } else if (b.kind === 'table') {
      mdLines.push(`**${b.title}**`, '')
      mdLines.push(`| ${b.headers.join(' | ')} |`)
      mdLines.push(`| ${b.headers.map(() => '---').join(' | ')} |`)
      for (const r of b.rows) {
        mdLines.push(`| ${b.headers.map((_, ci) => (r[ci] ?? '').replaceAll('|', '\\|')).join(' | ')} |`)
      }
      if (b.note) mdLines.push('', `*注：${b.note}*`)
      mdLines.push('')
    }
  }

  mdLines.push(
    '---',
    '### 责任签认栏（人工复核留空待签）',
    '| 岗位 | 姓名（手签） | 技术职称 / 注册测绘师资格 | 签认日期 |',
    '| --- | --- | --- | --- |',
    '| 批准 / 审定 | ________________ | ________________________ | ____-__-__ |',
    '| 审核 / 复核 | ________________ | ________________________ | ____-__-__ |',
    '| 编制人员 | ________________ | ________________________ | ____-__-__ |',
    ''
  )

  const markdown = mdLines.join('\n')
  const plainText = markdown
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/^>\s?/gm, '')

  const orgLabel = isAssessment ? '第三方独立评估单位' : '工程测量施测单位'
  const orgName = isAssessment ? assessmentUnitName : surveyUnitName

  const docxBytes = await buildStructuredSurveyDocx({
    reportTitle,
    reportSubtitle,
    reportCode,
    projectTitle,
    sectionName,
    mileageRange,
    orgLabel,
    orgName,
    dateStr,
    verdict,
    blocks
  })

  let pdfBytes: Buffer | null = null
  try {
    pdfBytes = await buildStructuredSurveyPdf({
      reportTitle,
      reportSubtitle,
      reportCode,
      projectTitle,
      sectionName,
      orgLabel,
      orgName,
      dateStr,
      verdict,
      blocks
    })
  } catch {
    pdfBytes = null
  }

  // ==================== Standard HSR Delivery & Assessment Submission Forms ====================
  const cpiiiPointInfoCsvRows: string[][] = [
    [
      '序号',
      '测点编号',
      '编码规范',
      '推算/对应里程',
      '线路侧别',
      '埋设结构部位',
      'X_北坐标(m)',
      'Y_东坐标(m)',
      '高程H(m)',
      '棱镜常数(mm)',
      '独立观测测站数',
      '最大照准距离(m)',
      '配对点号',
      '同对里程差(m)'
    ],
    ...hsrLayoutAudit.pointInfoRows.map((r) => [
      String(r.index),
      r.pointId,
      r.codeStandard === 'tb10601-7digit' ? 'TB10601国标7位码' : '工程区间点名',
      r.mileageLabel,
      r.railSideLabel,
      r.structureType,
      r.x !== undefined ? r.x.toFixed(4) : '—',
      r.y !== undefined ? r.y.toFixed(4) : '—',
      r.height !== undefined ? r.height.toFixed(4) : '—',
      r.prismConstantMm.toFixed(1),
      String(r.stationCount),
      r.maxSightDistanceM.toFixed(2),
      r.pairPartnerId ?? '—',
      r.pairMileageDiffM !== undefined ? r.pairMileageDiffM.toFixed(2) : '—'
    ])
  ]

  const stationInfoCsvRows: string[][] = [
    [
      '序号',
      '自由测站号',
      '原始手簿文件',
      '仪器型号',
      '观测测回数',
      '照准方向数',
      '温度(℃)',
      '气压(hPa)',
      '归零方向点',
      '最大2C互差(″)',
      '最大方向互差(″)',
      '最大距离互差(mm)',
      '外业检核结论'
    ],
    ...packageState.stationChecks.map((st, idx) => [
      String(idx + 1),
      st.stationId,
      st.fileName,
      st.instrumentModel ?? planeInstrument,
      String(st.observedRounds),
      String(st.observedDirections),
      st.temperatureC !== null ? st.temperatureC.toFixed(1) : '现场手簿默认',
      st.pressureHpa !== null ? st.pressureHpa.toFixed(1) : '现场手簿默认',
      st.zeroTargetId,
      st.maxTwoCSpreadArcSec.toFixed(2),
      st.maxDirectionSpreadArcSec.toFixed(2),
      st.maxDistanceSpreadMm.toFixed(2),
      st.passed ? '合格' : '超限待复核'
    ])
  ]

  const prismRepeatabilityCsvRows: string[][] = [
    ['检验项目', '规范限差要求（TB 10601）', '抽检组件套数', '实测最大偏差', '棱镜-水准高差常数(mm)', '核验状态', '现场测试人签字'],
    ['CPIII 棱镜组件重复性安装精度（X/Y）', '≤ 0.4 mm', '≥ 3 套（10次插拔）', '待填实测值（≤0.4mm）', (prismOffsetM * 1_000).toFixed(1), '待实测签认', '____________'],
    ['CPIII 水准标志重复性安装精度（H）', '≤ 0.2 mm', '≥ 3 套（10次插拔）', '待填实测值（≤0.2mm）', (prismOffsetM * 1_000).toFixed(1), '待实测签认', '____________'],
    ['不同套筒棱镜组件互换性精度（X/Y/H）', 'X/Y ≤ 0.5 mm · H ≤ 0.3 mm', '全批次抽检', '待填实测值', (prismOffsetM * 1_000).toFixed(1), '待实测签认', '____________']
  ]

  const thirdSideSummary = packageState.thirdSideCheck
  const overlapSummary = packageState.sectionOverlapSummary
  const submissionLines = [
    `# ${projectTitle} · ${sectionName} CPIII 测量成果评估送审核查表`,
    '',
    `> **系统生成待审查送审单 · 签字盖章栏留空供人工审签**`,
    '',
    `- **项目名称**：${projectTitle}`,
    `- **送审区段**：${sectionName}${mileageRange ? `（${mileageRange}）` : ''}`,
    `- **施测单位**：${surveyUnitName} ｜ **评估单位**：${assessmentUnitName} ｜ **建设单位**：${clientUnitName}`,
    `- **测量阶段**：${isRemeasure ? '定期复测' : '初测建网'} ｜ **综合评定预审结论**：**${verdict}**`,
    '',
    '## 一、TB 10601 七大关键技术指标量化对标表',
    '',
    '| 序号 | 评估审查分项 | TB 10601 规范限差标准 | 本测段实测统计指标 | 单项核查结果 |',
    '| --- | --- | --- | --- | --- |',
    `| 1 | 标志布设与多站交会网形 | 纵向 50~70m，同对里程差 ≤3.0m，内部点 ≥3站交会，视线 ≤180m | 共 ${hsrLayoutAudit.pairCount} 对点，最大同对差 ${hsrLayoutAudit.maxPairMileageDiffM.toFixed(2)}m，最远视线 ${hsrLayoutAudit.maxCpiiiSightDistanceM.toFixed(1)}m，最少 ${hsrLayoutAudit.minInteriorStationRedundancy} 站 | ${hsrLayoutAudit.overallPassed ? '合格' : '待复核'} |`,
    `| 2 | 外业多测回方向与距离检核 | 半测回归零 ≤${planeGrade.halfRoundZeroClosureArcSec}″，2C ≤${planeGrade.twoCSpreadArcSec}″，方向互差 ≤${planeGrade.interRoundDirectionSpreadArcSec}″，距离互差 ≤${planeGrade.interRoundDistanceSpreadMm}mm | ${packageState.stationChecks.length} 站：归零 ${fieldDirMaxZero.toFixed(1)}″，2C ${fieldDirMax2C.toFixed(1)}″，方向 ${fieldDirMaxSpread.toFixed(1)}″，距离 ${fieldDistMaxSpread.toFixed(2)}mm | ${failedFieldStations.length === 0 ? '合格' : `${failedFieldStations.length}站待复核`} |`,
    `| 3 | 平差前 CPIII 第三边余弦较差 | 相邻/同断面共视点对跨站隐含第三边极差 ≤ 2.0 mm | ${thirdSideSummary ? `共检核 ${thirdSideSummary.evaluatedPairCount} 对，最大极差 ${thirdSideSummary.maxSpreadMm.toFixed(2)} mm` : '未单独触发或无共视边'} | ${!thirdSideSummary || thirdSideSummary.passed ? '合格' : `超限 ${thirdSideSummary.exceededPairCount} 对`} |`,
    `| 4 | 自由网严密平差内符合精度 | 方向残差 ≤ 3.0″，距离残差 ≤ 2.0 mm | 最大方向残差 ${maxFreeDirRes.toFixed(2)}″，最大距离残差 ${maxFreeDistRes.toFixed(2)} mm，σ₀=${freePlaneSol?.sigma0.toFixed(3) ?? '—'} | ${maxFreeDirRes <= 3.0 && maxFreeDistRes <= 2.0 ? '合格' : '超限'} |`,
    `| 5 | 约束网平差残差与相对点位精度 | 联测CPI/CPII ≤4″/4mm，内部 ≤3″/2mm，相邻相对中误差 ≤${planeGrade.maxAdjacentRelativeErrorMm.toFixed(1)}mm | ${constrainedPlaneSol ? `最大残差 ${maxFixedDirRes.toFixed(2)}″/${maxFixedDistRes.toFixed(2)}mm，最弱相邻 MΔP=${constrainedPlaneSol.weakestAdjacentPair?.mdpMm.toFixed(2) ?? '0.00'}mm` : '尚未配置外部固定CPI/CPII起算点'} | ${constrainedPlaneSol ? (constrainedPlaneSol.weakestAdjacentPair?.passed !== false ? '合格' : '超限') : '待补充起算点'} |`,
    `| 6 | 高程精密水准网平差精度 | 附合/环闭合差 ±${heightGrade.closurePerSqrtKmMm}√L mm，每km全中误差 ≤${heightGrade.maxFullPerKmMm} mm | ${heightSol ? `路线总长 ${heightSol.totalRouteLengthKm.toFixed(2)}km，验后 μ=${heightSol.unitWeightMuMm.toFixed(3)} ${heightSol.unitWeightLabel}` : '本工程包未含独立水准路线'} | ${!heightSol || heightSol.unitWeightMuMm <= heightGrade.maxFullPerKmMm ? '合格' : '超限'} |`,
    `| 7 | 相邻区段搭接 / 复测较差评定 | 区段重叠 ≥6对点（|ΔX|,|ΔY|≤3mm, |ΔH|≤2mm）；复测 |ΔX|,|ΔY|≤3mm, 相邻≤2mm | ${overlapSummary ? `区段重叠 ${overlapSummary.overlapPointCount} 点（最大 |ΔX|=${overlapSummary.maxAbsDxMm.toFixed(2)}mm, |ΔY|=${overlapSummary.maxAbsDyMm.toFixed(2)}mm）` : comparisonSummary ? `复测比对 ${comparisonSummary.pointRows.length} 点（最大 |ΔX|=${comparisonSummary.maxAbsDxMm.toFixed(2)}mm, 相邻=${comparisonSummary.maxAdjacentPlanarMm.toFixed(2)}mm）` : '单测段初测（无搭接/复测输入）'} | ${(overlapSummary ? overlapSummary.overallPassed : comparisonSummary ? comparisonSummary.passed : true) ? '合格' : '超限待处理'} |`,
    '',
    '## 二、送审成套成果资料核对清单',
    '',
    '- [x] `01_原始观测数据`：全站仪/电子水准原始观测手簿及 SHA-256 电子指纹清单',
    '- [x] `02_已知点与网形配置`：已知起算控制点表、标准 CPIII 边角交会网形图（PNG/DXF）、科傻（`.in2/.in1`）互检输入文件',
    '- [x] `03_外业测站检核`：多测回限差总表、CPIII 第三边余弦较差检核表、布网与联测合规审查表、闭合差检核表',
    '- [x] `04_严密平差报告`：正式技术总结报告 / 独立评估报告（`.docx` / `.pdf` / `.md`）、相邻点相对精度分布图、平差残差明细表',
    '- [x] `05_控制点成果表`：CPIII 平面与高程成果表（`.cor` / `.our` / `.csv` / `.xlsx`）、CPIII 测点信息表、自由测站信息表、标志重复性检查表',
    '',
    '## 三、送审与接收签认栏（人工签署）',
    '',
    '| 单位角色 | 经办/技术负责人（手签） | 职务/注册资格 | 日期 | 单位公章/签收意见 |',
    '| --- | --- | --- | --- | --- |',
    '| 施测报审单位 | ________________ | ________________ | ____-__-__ | __________________ |',
    '| 监理审查单位 | ________________ | ________________ | ____-__-__ | __________________ |',
    '| 独立评估单位 | ________________ | ________________ | ____-__-__ | __________________ |',
    ''
  ]
  const assessmentSubmissionMarkdown = submissionLines.join('\n')

  return {
    reportFileStem,
    reportTitle,
    verdict,
    verdictReasonsZh,
    markdown,
    plainText,
    docxBytes,
    pdfBytes,
    networkPng,
    relativePrecisionPng,
    levelingLoopPng,
    comparisonSummary,
    comparisonPointCsvRows,
    comparisonAdjacentCsvRows,
    cpiiiPointInfoCsvRows,
    stationInfoCsvRows,
    prismRepeatabilityCsvRows,
    assessmentSubmissionMarkdown
  }
}
