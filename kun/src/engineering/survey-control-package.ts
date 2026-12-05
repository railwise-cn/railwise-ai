import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import JSZip from 'jszip'
import type {
  AdjustmentResultV1,
  AdjustmentRunV1,
  SurveyKnownPointInputV1,
  SurveyNetworkV1
} from '../contracts/survey.js'
import { makeReportPdf } from './engineering-report-pdf.js'
import type { SurveySmartDiagnosticsReport } from './survey-ai-diagnostics.js'
import {
  buildCpiiiCosaIn2Export,
  formatStationChecksCsv,
  formatStationChecksMarkdown,
  radiansToDisplayDms,
  type CpiiiLocalPointTopology,
  type CpiiiStationCheckResult,
  type CpiiiTolerancePresetId
} from './survey-cpiii-suc.js'
import {
  buildCosaIn1Text,
  buildCosaIn2Text,
  buildCosaOu1Text,
  buildCosaOu2Text,
  buildHeightNetworkDxf,
  buildPlaneNetworkDxf
} from './survey-dxf-cosa-export.js'
import {
  radToDmsDisplay,
  type HeightAdjustmentSolution,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneAdjustmentSolution,
  type PlaneKnownPoint,
  type PlaneObservationInput,
  type ProjectionReductionConfig
} from './survey-geodetic-engine.js'
import {
  HEIGHT_GRADE_STANDARDS,
  PLANE_GRADE_STANDARDS,
  type HeightGradePresetId,
  type PlaneGradePresetId
} from './survey-grade-standards.js'
import type { HsrLayoutAndTieAuditSummary } from './survey-hsr-network-rules.js'
import { shouldEnableHsrCpiiiDeliverables } from './survey-scenario-catalog.js'
import type {
  BridgeTrigTransferResult,
  CpiiiLevelingSpecialCheckSummary,
  CpiiiThirdSideCheckSummary,
  ReciprocalDistanceCheckSummary,
  StationMeteorologyAuditRow,
  StationMeteorologyInput
} from './survey-hsr-precheck-and-trig.js'
import type {
  DualProjectionZoneResult,
  HomogeneousUpdatePlanResult,
  ProjectionDeformationCheckResult,
  SectionOverlapTieSummary
} from './survey-section-overlap-and-zone.js'
import {
  generateStandardSurveyReportBundle,
  type SurveyAssessmentVerdict,
  type SurveyComparisonSummary,
  type SurveyReferencePoint,
  type SurveyReportProfile
} from './survey-report-templates.js'
import type { LevelingFileQcSummary } from './survey-universal-import.js'

const RAD_TO_ARCSEC = (180 * 3_600) / Math.PI
const RAD_TO_DEG = 180 / Math.PI

export type SurveyArchiveCategory =
  | '01_原始观测数据'
  | '02_已知点与网形配置'
  | '03_外业测站检核'
  | '04_严密平差报告'
  | '05_控制点成果表'

export type SurveyArchiveFileEntry = Readonly<{
  category: SurveyArchiveCategory
  relativePath: string
  fileName: string
  sizeBytes: number
  updatedAt: string
}>

export type SurveyControlPackageStationFile = Readonly<{
  fileName: string
  relativePath?: string
  sha256: string
  sizeBytes: number
}>

export const CURRENT_CONTROL_PACKAGE_ENGINE_VERSION = 4

export type SurveyControlPackageState = {
  schemaVersion: 1
  engineVersion?: number
  projectId: string
  projectFolderName: string
  activeNetworkId: string
  latestAdjustmentId?: string
  supersededNetworkIds: string[]
  tolerancePreset: CpiiiTolerancePresetId
  datumMode: 'pending' | 'known-points' | 'assumed-minimal'
  coordinateSystem: string
  verticalDatum: string
  knownPoints: SurveyKnownPointInputV1[]
  assumedPoints: SurveyKnownPointInputV1[]
  stationFiles: SurveyControlPackageStationFile[]
  stationChecks: CpiiiStationCheckResult[]
  candidateControlPointIds: string[]
  localTopologyPoints: CpiiiLocalPointTopology[]
  // --- Dual-Network Geodetic Engine Extensions ---
  detectedFormats?: string[]
  activeDomain?: 'plane' | 'height'
  hasPlaneNetwork?: boolean
  hasHeightNetwork?: boolean
  planeGradePreset?: PlaneGradePresetId
  heightGradePreset?: HeightGradePresetId
  planeDatumMode?: 'fixed' | 'minimum-constraint' | 'free'
  heightDatumMode?: 'fixed' | 'minimum-constraint' | 'free'
  heightWeightingMode?: 'route-length-km' | 'station-count' | 'prior-sigma'
  enableHvce?: boolean
  enableRobustIgg3?: boolean
  projectionReduction?: ProjectionReductionConfig
  planeKnownPoints?: PlaneKnownPoint[]
  heightBenchmarks?: HeightKnownBenchmark[]
  planeObservations?: PlaneObservationInput[]
  heightObservations?: HeightObservationInput[]
  disabledObservationIds?: string[]
  relaxedKnownPointIds?: string[]
  levelingFileChecks?: LevelingFileQcSummary[]
  planeSolution?: PlaneAdjustmentSolution | null
  heightSolution?: HeightAdjustmentSolution | null
  smartDiagnostics?: SurveySmartDiagnosticsReport | null
  // --- Standard Report & Re-measurement / Assessment Comparison ---
  reportProfile?: SurveyReportProfile
  referenceComparisonPoints?: SurveyReferencePoint[]
  comparisonSummary?: SurveyComparisonSummary | null
  reportVerdict?: {
    verdict: SurveyAssessmentVerdict
    reasonsZh: string[]
    reportTitle: string
  } | null
  // --- High-Speed Railway Precision Surveying Extensions (TB 10601 / Four Design Institutes) ---
  hsrLayoutAudit?: HsrLayoutAndTieAuditSummary | null
  thirdSideCheck?: CpiiiThirdSideCheckSummary | null
  reciprocalDistanceCheck?: ReciprocalDistanceCheckSummary | null
  cpiiiLevelingSpecialCheck?: CpiiiLevelingSpecialCheckSummary | null
  stationMeteorologyInputs?: StationMeteorologyInput[]
  stationMeteorologyAudit?: StationMeteorologyAuditRow[]
  bridgeTrigTransferInputs?: Array<{
    fromId: string
    toId: string
    rounds: Array<{
      roundNo: number
      backsightSlopeDistM: number
      backsightZenithDeg: number
      backsightPrismHeightM: number
      foresightSlopeDistM: number
      foresightZenithDeg: number
      foresightPrismHeightM: number
    }>
    reverseDeltaHeightM?: number
    refractionK?: number
  }>
  bridgeTrigResults?: BridgeTrigTransferResult[]
  previousSectionOverlapPoints?: SurveyReferencePoint[]
  sectionOverlapSummary?: SectionOverlapTieSummary | null
  projectionDeformationCheck?: ProjectionDeformationCheckResult | null
  dualProjectionZoneInput?: {
    enabled: boolean
    zone1Label: string
    zone2Label: string
    zone2KnownPointsText?: string
    zone2KnownPoints?: SurveyKnownPointInputV1[]
    zone2ProjectionSurfaceHeightM?: number
  } | null
  dualProjectionZoneSummary?: Omit<DualProjectionZoneResult, 'zone1Solution' | 'zone2Solution'> | null
  homogeneousUpdateSummary?: Omit<HomogeneousUpdatePlanResult, 'updatedPlaneSolution' | 'updatedHeightSolution'> | null
  // --- Workspace Archive ---
  archiveRootRelativePath?: string
  archiveFiles: SurveyArchiveFileEntry[]
  createdAt: string
  updatedAt: string
}

function replaceUnsafePathChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    const ch = input[i]!
    out += code < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch
  }
  return out.replace(/_+/g, '_')
}

export function sanitizeEngineeringFolderName(rawName: string): string {
  const cleaned = replaceUnsafePathChars(rawName.trim())
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 100)
  return cleaned || '控制网测量平差工程'
}

function packageJsonPath(rootDir: string, projectId: string): string {
  const safeId = projectId.replace(/[^A-Za-z0-9_.-]/g, '_')
  return join(rootDir, 'packages', safeId, 'package.json')
}

export function readControlPackageState(rootDir: string, projectId: string): SurveyControlPackageState | null {
  const path = packageJsonPath(rootDir, projectId)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as SurveyControlPackageState
  } catch {
    return null
  }
}

export function writeControlPackageState(rootDir: string, state: SurveyControlPackageState): void {
  const path = packageJsonPath(rootDir, state.projectId)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(state, null, 2), 'utf8')
}

function escapeCsvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function csvFromRows(rows: readonly (readonly string[])[]): Buffer {
  const body = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')).join('\n')
  return Buffer.from(`\uFEFF${body}\n`, 'utf8')
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function columnName(index: number): string {
  let n = index + 1
  let result = ''
  while (n > 0) {
    const remainder = (n - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

async function buildSimpleDocx(text: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  )
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  )
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${text
      .split('\n')
      .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
      .join('')}<w:sectPr/></w:body></w:document>`
  )
  return await zip.generateAsync({ type: 'nodebuffer' })
}

async function buildMultiSheetXlsx(sheets: ReadonlyArray<{ name: string; rows: string[][] }>): Promise<Buffer> {
  const zip = new JSZip()
  const sheetXml = (rows: string[][]): string =>
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (row, ri) =>
          `<row r="${ri + 1}">${row
            .map((value, ci) => `<c r="${columnName(ci)}${ri + 1}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`)
            .join('')}</row>`
      )
      .join('')}</sheetData></worksheet>`
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
      .map(
        (_, index) =>
          `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join('')}</Types>`
  )
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_, index) =>
          `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
      )
      .join('')}</Relationships>`
  )
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((sheet, index) => `<sheet name="${escapeXml(sheet.name.slice(0, 31))}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
      .join('')}</sheets></workbook>`
  )
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet.rows)))
  return await zip.generateAsync({ type: 'nodebuffer' })
}

export function formatDualNetworkReport(options: Readonly<{
  projectName: string
  packageState: SurveyControlPackageState
  legacyNetwork?: SurveyNetworkV1
  legacyRun?: AdjustmentRunV1
  legacyResult?: AdjustmentResultV1
}>): {
  markdown: string
  plainText: string
  cpiiiCoordRows: string[][]
  stationCoordRows: string[][]
  relativeEdgeRows: string[][]
  heightCoordRows: string[][]
  closureRows: string[][]
  residualRows: string[][]
} {
  const { projectName, packageState, legacyNetwork, legacyResult } = options
  const planeGrade = PLANE_GRADE_STANDARDS[packageState.planeGradePreset ?? packageState.tolerancePreset ?? 'cpiii-1sec']
  const heightGrade = HEIGHT_GRADE_STANDARDS[packageState.heightGradePreset ?? 'leveling-grade-2']
  const planeSol = packageState.planeSolution ?? null
  const heightSol = packageState.heightSolution ?? null

  const coordHeader = [
    '序号',
    '点号',
    '点位类别',
    'X_北坐标(m)',
    'Y_东坐标(m)',
    'dX改正(mm)',
    'dY改正(mm)',
    'Mx(mm)',
    'My(mm)',
    'Mp点位中误差(mm)',
    '误差椭圆长半轴E(mm)',
    '误差椭圆短半轴F(mm)',
    '长轴方位角(°)'
  ]
  const cpiiiCoordRows: string[][] = [coordHeader]
  const stationCoordRows: string[][] = [coordHeader]

  if (planeSol && planeSol.points.length > 0) {
    planeSol.points.forEach((pt, idx) => {
      const roleLabel = pt.isFixed
        ? planeSol.datumMode === 'minimum-constraint'
          ? '最小约束起算点'
          : '已知控制点'
        : pt.role === 'station'
          ? '测站点'
          : '待定控制点'
      const row = [
        String(idx + 1),
        pt.id,
        roleLabel,
        pt.x.toFixed(5),
        pt.y.toFixed(5),
        pt.dxMm.toFixed(2),
        pt.dyMm.toFixed(2),
        pt.mxMm.toFixed(2),
        pt.myMm.toFixed(2),
        pt.mpMm.toFixed(2),
        pt.ellipseMajorMm.toFixed(2),
        pt.ellipseMinorMm.toFixed(2),
        pt.isFixed ? '—' : pt.ellipseAzimuthDeg.toFixed(1)
      ]
      if (pt.role === 'station' && !pt.isFixed && packageState.stationChecks.some((s) => s.stationId === pt.id)) {
        stationCoordRows.push(row)
      } else {
        cpiiiCoordRows.push(row)
      }
    })
  } else if (legacyResult && legacyNetwork) {
    // Fallback to legacy AdjustmentResultV1 if planeSolution was not populated
    const stationSet = new Set(packageState.stationChecks.map((s) => s.stationId))
    const knownSet = new Set(legacyNetwork.knownPoints.map((k) => k.id))
    legacyResult.points.forEach((pt, idx) => {
      const isKnown = knownSet.has(pt.id)
      const isStation = stationSet.has(pt.id)
      const cxy = pt.xyErrorEllipse?.covarianceXY
      const mxMm = cxy ? Math.sqrt(Math.max(0, cxy[0])) * 1_000 : 0
      const myMm = cxy ? Math.sqrt(Math.max(0, cxy[3])) * 1_000 : 0
      const mpMm = pt.standardError !== undefined ? pt.standardError * 1_000 : 0
      const orientDeg =
        pt.xyErrorEllipse && pt.xyErrorEllipse.orientationRad !== null
          ? pt.xyErrorEllipse.orientationRad * RAD_TO_DEG
          : null
      const row = [
        String(idx + 1),
        pt.id,
        isKnown ? '已知控制点' : isStation ? '自由测站点' : '待定控制点',
        pt.x !== undefined ? pt.x.toFixed(5) : '—',
        pt.y !== undefined ? pt.y.toFixed(5) : '—',
        pt.correctionX !== undefined ? (pt.correctionX * 1_000).toFixed(2) : '0.00',
        pt.correctionY !== undefined ? (pt.correctionY * 1_000).toFixed(2) : '0.00',
        isKnown ? '0.00' : mxMm.toFixed(2),
        isKnown ? '0.00' : myMm.toFixed(2),
        isKnown ? '0.00' : mpMm.toFixed(2),
        isKnown ? '0.00' : ((pt.xyErrorEllipse?.semiMajor ?? 0) * 1_000).toFixed(2),
        isKnown ? '0.00' : ((pt.xyErrorEllipse?.semiMinor ?? 0) * 1_000).toFixed(2),
        isKnown || orientDeg === null ? '—' : orientDeg.toFixed(1)
      ]
      if (isStation) stationCoordRows.push(row)
      else cpiiiCoordRows.push(row)
    })
  }

  const relativeEdgeRows: string[][] = [
    [
      '序号',
      '起点',
      '终点',
      '平差边长S(m)',
      '坐标方位角',
      '相邻点相对中误差M_dP(mm)',
      '边长中误差m_S(mm)',
      '边长相对中误差(1:T)',
      '方位角中误差m_α(″)',
      '相对椭圆长轴(mm)',
      '相对椭圆短轴(mm)'
    ],
    ...(planeSol?.relativeEdges ?? []).map((e, idx) => [
      String(idx + 1),
      e.from,
      e.to,
      e.distanceM.toFixed(5),
      e.azimuthDms,
      e.mdpMm.toFixed(2),
      e.msMm.toFixed(2),
      `1:${e.relativePrecisionDenom}`,
      e.mAlphaArcSec.toFixed(2),
      e.relEllipseMajorMm.toFixed(2),
      e.relEllipseMinorMm.toFixed(2)
    ])
  ]

  const heightCoordRows: string[][] = [
    ['序号', '点号', '点位属性', '概算高程H⁰(m)', '平差高程H(m)', '高程改正数dH(mm)', '高程中误差M_H(mm)'],
    ...(heightSol?.points ?? []).map((pt, idx) => [
      String(idx + 1),
      pt.id,
      pt.isFixed ? '已知水准点' : '待定高程点',
      pt.approxH.toFixed(5),
      pt.height.toFixed(5),
      pt.dhMm.toFixed(2),
      pt.mhMm.toFixed(2)
    ])
  ]

  const closureRows: string[][] = [
    ['序号', '所属网络', '路线/环名称', '路线长(m或km)', '测站/角数', '实测闭合差', '规范限差', '检核结论']
  ]
  let closureIdx = 1
  for (const pc of planeSol?.closures ?? []) {
    const valStr =
      pc.fsMm !== undefined
        ? `fβ=${pc.angularClosureArcSec?.toFixed(1) ?? '—'}″, fs=${pc.fsMm.toFixed(1)}mm (1:${pc.relativeClosureDenom ?? '—'})`
        : `${pc.angularClosureArcSec?.toFixed(1) ?? '—'}″`
    const limStr =
      pc.relativeLimitDenom !== undefined
        ? `±${pc.angularLimitArcSec?.toFixed(1) ?? '—'}″, 1:${pc.relativeLimitDenom}`
        : `±${pc.angularLimitArcSec?.toFixed(1) ?? '—'}″`
    closureRows.push([
      String(closureIdx++),
      '平面控制网',
      pc.label,
      `${pc.totalLengthM.toFixed(2)} m`,
      String(pc.angleCount),
      valStr,
      limStr,
      pc.passed ? '合格' : '超限'
    ])
  }
  for (const hc of heightSol?.closures ?? []) {
    closureRows.push([
      String(closureIdx++),
      '高程水准网',
      hc.label,
      `${hc.lengthKm.toFixed(3)} km`,
      String(hc.stationCount),
      `${hc.closureMm.toFixed(2)} mm`,
      `±${hc.limitMm.toFixed(2)} mm`,
      hc.passed ? '合格' : '超限'
    ])
  }

  const residualRows: string[][] = [
    [
      '序号',
      '网络域',
      '测站/起点',
      '目标/终点',
      '观测类型',
      '归算观测值',
      '平差残差v',
      '单位',
      '多余观测分量r_i',
      'Baarda统计量|w_i|',
      '最小可发现粗差MDB',
      '抗差权因子',
      '检核状态'
    ]
  ]
  let resSeq = 1
  for (const o of planeSol?.observations ?? []) {
    const obsDisp = o.unit === 'mm' ? `${o.observedValue.toFixed(5)} m` : radToDmsDisplay(o.observedValue, 2)
    residualRows.push([
      String(resSeq++),
      '平面网',
      o.station,
      o.target,
      o.type === 'direction' ? '水平方向' : o.type === 'distance' ? '水平距离' : o.type === 'angle' ? '水平角' : '坐标方位角',
      obsDisp,
      o.residual.toFixed(2),
      o.unit === 'mm' ? 'mm' : '″',
      o.redundancy.toFixed(3),
      o.baardaW.toFixed(2),
      o.mdb.toFixed(2),
      o.iggWeightFactor.toFixed(3),
      o.outlier ? '超限疑似粗差(|w|>3.29)' : '正常'
    ])
  }
  for (const ho of heightSol?.observations ?? []) {
    residualRows.push([
      String(resSeq++),
      '高程网',
      ho.from,
      ho.to,
      '测段高差Δh',
      `${ho.observedDhM.toFixed(5)} m`,
      ho.residualMm.toFixed(2),
      'mm',
      ho.redundancy.toFixed(3),
      ho.baardaW.toFixed(2),
      ho.mdbMm.toFixed(2),
      ho.iggWeightFactor.toFixed(3),
      ho.outlier ? '超限疑似粗差(|w|>3.29)' : '正常'
    ])
  }
  if (residualRows.length === 1 && legacyResult && legacyNetwork) {
    const obsById = new Map(legacyNetwork.observations.map((o) => [o.id, o]))
    legacyResult.observations.forEach((obsRes) => {
      const rawObs = obsById.get(obsRes.observationId)
      const isAngular = obsRes.unit === 'rad' || rawObs?.type === 'direction' || rawObs?.type === 'angle'
      residualRows.push([
        String(resSeq++),
        '平面网',
        rawObs?.station ?? rawObs?.from ?? '—',
        rawObs?.target ?? rawObs?.to ?? '—',
        isAngular ? '水平方向' : '水平距离',
        rawObs ? (isAngular ? radiansToDisplayDms(rawObs.value, 2) : `${rawObs.value.toFixed(5)} m`) : '—',
        isAngular ? (obsRes.residual * RAD_TO_ARCSEC).toFixed(2) : (obsRes.residual * 1_000).toFixed(2),
        isAngular ? '″' : 'mm',
        '—',
        (obsRes.standardizedResidual ?? 0).toFixed(2),
        '—',
        '1.000',
        obsRes.outlier ? '超限待复核' : '正常'
      ])
    })
  }

  const mdLines: string[] = [
    `# ${projectName} — 工程测量控制网严密平差计算报告`,
    '',
    '> **合规声明**：本计算书由 RailWise Survey 确定性最小二乘大地测量平差内核生成（包含 AI 辅助诊断参考草稿，须经专业测量工程师复核签认，不替代注册测绘师签章）。',
    '',
    '## 一、工程与起算基准概况',
    '',
    `- **工程项目名称**：${projectName}`,
    `- **识别数据格式**：${(packageState.detectedFormats ?? []).join('、') || '测量控制网观测数据'}`,
    `- **平面坐标系统**：${packageState.coordinateSystem}`,
    `- **高程基准系统**：${packageState.verticalDatum}`
  ]

  if (planeSol) {
    const datumZh =
      planeSol.datumMode === 'fixed'
        ? '固定已知点严密约束平差'
        : planeSol.datumMode === 'free'
          ? '重心基准秩亏自由网内符合平差'
          : '最小约束（一点一方向·无尺度扭曲）平差'
    mdLines.push(
      `- **平面执行规范**：${planeGrade.labelZh}（${planeGrade.standardCode}）`,
      `- **平面基准与定权**：${datumZh}${planeSol.hvceEnabled ? ' · Helmert 二类方差分量自动定权 (HVCE)' : ''}${planeSol.robustIgg3Enabled ? ' · IGG III 抗差估计' : ''}`,
      '',
      '## 二、平面控制网严密平差精度评定',
      '',
      '| 评定指标 | 计算值 | 规范限差 / 检核说明 |',
      '| --- | --- | --- |',
      `| 观测总数 $n$ / 未知数 $u$ / 自由度 $f$ | ${planeSol.observationCount} / ${planeSol.unknownParameterCount} / **${planeSol.degreesOfFreedom}** | 含 ${planeSol.stationOrientationCount} 个测站定向角参数 |`,
      `| 验后单位权中误差 $\\hat{\\sigma}_0$ | **±${planeSol.sigma0.toFixed(4)}** | 定权采用：方向 ±${planeSol.directionSigmaArcSecUsed.toFixed(2)}″，测距 ±(${planeSol.distanceFixedMmUsed.toFixed(2)}mm + ${planeSol.distancePpmUsed.toFixed(2)}ppm) |`,
      planeSol.weakestPoint
        ? `| 最弱点点位中误差 $M_{P,\\max}$ | **±${planeSol.weakestPoint.mpMm.toFixed(2)} mm**（${planeSol.weakestPoint.id}） | 限差 ≤ ${planeSol.weakestPoint.limitMm.toFixed(1)} mm（${planeSol.weakestPoint.passed ? '合格' : '超限待复核'}） |`
        : '',
      planeSol.weakestAdjacentPair
        ? `| 相邻点最大相对点位中误差 $M_{\\Delta P}$ | **±${planeSol.weakestAdjacentPair.mdpMm.toFixed(2)} mm**（${planeSol.weakestAdjacentPair.from}—${planeSol.weakestAdjacentPair.to}） | 限差 ≤ ${planeSol.weakestAdjacentPair.limitMm.toFixed(1)} mm（${planeSol.weakestAdjacentPair.passed ? '合格' : '超限待复核'}） |`
        : '',
      planeSol.weakestRelativeEdge
        ? `| 最弱边相对中误差 $m_S / S$ | **1 : ${planeSol.weakestRelativeEdge.denom}**（${planeSol.weakestRelativeEdge.from}—${planeSol.weakestRelativeEdge.to}） | 限差 ≥ 1 : ${planeSol.weakestRelativeEdge.limitDenom}（${planeSol.weakestRelativeEdge.passed ? '合格' : '超限待复核'}） |`
        : '',
      planeSol.freeComparison
        ? `| 自由网与约束网兼容性检核 | $\\sigma_{0,\\text{约束}} / \\sigma_{0,\\text{自由}} = ${planeSol.freeComparison.sigma0RatioFixedToFree.toFixed(2)}$ | 自由网 $\\sigma_0 = ${planeSol.freeComparison.freeSigma0.toFixed(3)}$（${planeSol.freeComparison.datumCompatible ? '外部起算点兼容良好' : '外部起算点存在显著尺度/方位扭曲'}） |`
        : '',
      `| Baarda 数据探测（$\\alpha=0.1\\%$） | 检出 **${planeSol.outlierCount}** 条 $|w_i| > 3.29$ | ${planeSol.outlierCount === 0 ? '未检出显著粗差观测' : '请结合智能诊断表核查可疑观测'} |`
    )

    if (planeSol.hvceHistory.length > 0) {
      mdLines.push(
        '',
        '### Helmert 边角方差分量估计 (HVCE) 迭代收敛表',
        '',
        '| 迭代步 | 方向类单位权方差 $\\hat{\\sigma}_{0,\\text{dir}}^2$ | 边长类单位权方差 $\\hat{\\sigma}_{0,\\text{dist}}^2$ | 边角方差比 | 测距权缩放系数 |',
        '| --- | --- | --- | --- | --- |',
        ...planeSol.hvceHistory.map(
          (h) =>
            `| 第 ${h.iteration} 次 | ${h.directionUnitVariance.toFixed(4)} | ${h.distanceUnitVariance.toFixed(4)} | ${h.distanceToDirectionRatio.toFixed(4)} | ${h.appliedDistanceSigmaScale.toFixed(4)} |`
        )
      )
    }

    mdLines.push(
      '',
      '### 平面控制点坐标及误差椭圆成果表',
      '',
      '| 序号 | 点号 | 类别 | X 北坐标 (m) | Y 东坐标 (m) | Mx (mm) | My (mm) | Mp (mm) | 长半轴 E (mm) | 短半轴 F (mm) | 方位角 (°) |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...[...cpiiiCoordRows.slice(1), ...stationCoordRows.slice(1)].map(
        (r) => `| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[7]} | ${r[8]} | ${r[9]} | ${r[10]} | ${r[11]} | ${r[12]} |`
      )
    )

    if (relativeEdgeRows.length > 1) {
      mdLines.push(
        '',
        '### 相邻点间边长、方位角与相对精度成果表',
        '',
        '| 起点 | 终点 | 平差边长 S (m) | 坐标方位角 | 相对中误差 $M_{\\Delta P}$ (mm) | 边长中误差 $m_S$ (mm) | 相对精度 $1:T$ | $m_\\alpha$ (″) |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...relativeEdgeRows.slice(1, 61).map(
          (r) => `| ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[5]} | ${r[6]} | ${r[7]} | ${r[8]} |`
        )
      )
    }
  }

  if (heightSol) {
    mdLines.push(
      '',
      '## 三、高程/水准控制网严密平差精度评定',
      '',
      `- **高程执行规范**：${heightGrade.labelZh}（${heightGrade.standardCode}）`,
      `- **定权模型**：${heightSol.weightingMode === 'route-length-km' ? '按测段路线长度定权 $P_i = 1 / L_{\\text{km},i}$' : heightSol.weightingMode === 'station-count' ? '按测站数定权 $P_i = 1 / n_i$' : '按先验中误差定权'}`,
      '',
      '| 评定指标 | 计算值 | 规范限差 / 检核说明 |',
      '| --- | --- | --- |',
      `| 测段数 $n$ / 待定点数 $u$ / 自由度 $f$ | ${heightSol.observationCount} / ${heightSol.unknownPointCount} / **${heightSol.degreesOfFreedom}** | 路线总长 ${heightSol.totalRouteLengthKm.toFixed(3)} km · 共 ${heightSol.totalStationCount} 站 |`,
      `| 验后每公里高差全中误差 $\\mu$ | **±${heightSol.unitWeightMuMm.toFixed(3)} ${heightSol.unitWeightLabel}** | 规范限差 ≤ ${heightGrade.maxFullPerKmMm.toFixed(1)} mm/√km |`,
      heightSol.accidentalPerKmMm !== null
        ? `| 往返测每公里偶然中误差 $M_\\Delta$ | **±${heightSol.accidentalPerKmMm.toFixed(3)} mm/√km** | 规范限差 ≤ ${heightGrade.maxAccidentalPerKmMm.toFixed(2)} mm/√km |`
        : '',
      heightSol.weakestPoint
        ? `| 最弱点高程中误差 $M_{H,\\max}$ | **±${heightSol.weakestPoint.mhMm.toFixed(2)} mm**（${heightSol.weakestPoint.id}） | 限差 ≤ ${heightSol.weakestPoint.limitMm.toFixed(1)} mm（${heightSol.weakestPoint.passed ? '合格' : '超限待复核'}） |`
        : '',
      '',
      '### 高程控制点平差成果表',
      '',
      '| 序号 | 点号 | 属性 | 概算高程 H⁰ (m) | 平差高程 H (m) | 改正数 dH (mm) | 高程中误差 M_H (mm) |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...heightCoordRows.slice(1).map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[5]} | ${r[6]} |`)
    )
  }

  if (closureRows.length > 1) {
    mdLines.push(
      '',
      '## 四、平差前闭合差与附合路线检核摘要',
      '',
      '| 网络 | 路线 / 闭合环 | 长度 | 站/角数 | 实测闭合差 | 规范限差 | 结论 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...closureRows.slice(1).map((r) => `| ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[5]} | ${r[6]} | ${r[7]} |`)
    )
  }

  if (packageState.smartDiagnostics) {
    const diag = packageState.smartDiagnostics
    mdLines.push(
      '',
      '## 五、AI 测量总工智能诊断结论（确定性数值仿真辅助审阅草稿）',
      '',
      `> ${diag.chiefEngineerSummaryZh}`
    )
    if (diag.outlierSimulations.length > 0) {
      mdLines.push(
        '',
        '### 粗差逐一剥离仿真（Leave-One-Out）',
        '',
        ...diag.outlierSimulations.map(
          (o) => `- **${o.actionSummaryZh}** — *疑似外业成因*：${o.suspectedFieldCauseZh}`
        )
      )
    }
    if (diag.datumStability.length > 0) {
      mdLines.push(
        '',
        '### 起算基准点稳定性松弛检核（GB 50911）',
        '',
        ...diag.datumStability.map((d) => `- **${d.pointId}**（${d.statusLabelZh}）：${d.adviceZh}`)
      )
    }
  }

  const filteredMd = mdLines.filter((line) => line !== undefined)
  const markdown = `${filteredMd.join('\n')}\n`
  const plainText = filteredMd.map((line) => line.replace(/[*`#>]/g, '')).join('\n')
  return {
    markdown,
    plainText,
    cpiiiCoordRows,
    stationCoordRows,
    relativeEdgeRows,
    heightCoordRows,
    closureRows,
    residualRows
  }
}

/** Legacy-compatible wrapper kept for existing callers. */
export function formatAdjustmentReportMarkdown(options: Readonly<{
  projectName: string
  packageState: SurveyControlPackageState
  network: SurveyNetworkV1
  run: AdjustmentRunV1
  result: AdjustmentResultV1
}>): {
  markdown: string
  plainText: string
  cpiiiCoordRows: string[][]
  stationCoordRows: string[][]
  residualRows: string[][]
} {
  const out = formatDualNetworkReport({
    projectName: options.projectName,
    packageState: options.packageState,
    legacyNetwork: options.network,
    legacyRun: options.run,
    legacyResult: options.result
  })
  return {
    markdown: out.markdown,
    plainText: out.plainText,
    cpiiiCoordRows: out.cpiiiCoordRows,
    stationCoordRows: out.stationCoordRows,
    residualRows: out.residualRows
  }
}

/**
 * Synchronize the complete 5-folder engineering project directory inside
 * `<workspaceRoot>/<projectName>/` so all raw files, known points, CAD DXFs,
 * COSA `.in1/.in2/.ou1/.ou2`, station/closure checks, reports, and coordinate
 * deliverables stay cleanly classified.
 */
export async function syncControlPackageWorkspaceArchive(options: Readonly<{
  workspaceRoot: string | undefined
  projectName: string
  packageState: SurveyControlPackageState
  readRawSourceBytes: (sha256: string) => Buffer | null
  network?: SurveyNetworkV1
  adjustment?: { run: AdjustmentRunV1; result: AdjustmentResultV1 } | null
  enableHsrCpiii?: boolean
}>): Promise<{
  archiveRootRelativePath?: string
  archiveFiles: SurveyArchiveFileEntry[]
  comparisonSummary?: SurveyComparisonSummary | null
  reportVerdict?: {
    verdict: SurveyAssessmentVerdict
    reasonsZh: string[]
    reportTitle: string
  } | null
}> {
  const { workspaceRoot, projectName, packageState, readRawSourceBytes, network, adjustment } = options
  const enableHsrCpiii =
    options.enableHsrCpiii ??
    shouldEnableHsrCpiiiDeliverables({
      planeGradePreset: packageState.planeGradePreset ?? packageState.tolerancePreset,
      heightGradePreset: packageState.heightGradePreset
    })
  const folderName = sanitizeEngineeringFolderName(projectName || packageState.projectFolderName)
  const netPngFileName = enableHsrCpiii
    ? `${folderName}_标准CPIII边角交会网形图.png`
    : `${folderName}_控制网平差网形与误差椭圆图.png`

  const hasSolvedPlane = Boolean(packageState.planeSolution && packageState.planeSolution.points.length > 0)
  const hasSolvedHeight = Boolean(packageState.heightSolution && packageState.heightSolution.points.length > 0)
  const hasLegacySolved = Boolean(
    adjustment &&
      adjustment.result.points.length > 0 &&
      (adjustment.run.status === 'completed' || adjustment.run.status === 'needs_attention')
  )

  const levelingLoopPngFileName = enableHsrCpiii
    ? 'CPIII矩形环水准路线示意图.png'
    : '高程水准网闭合环示意图.png'

  const standardReport =
    hasSolvedPlane || hasSolvedHeight || hasLegacySolved
      ? await generateStandardSurveyReportBundle({
          projectName: folderName,
          packageState,
          legacyNetwork: network,
          legacyRun: adjustment?.run,
          legacyResult: adjustment?.result,
          networkPngRelPathFromReportDir: `../02_已知点与网形配置/${netPngFileName}`,
          levelingLoopPngRelPathFromReportDir: `../04_严密平差报告/${levelingLoopPngFileName}`,
          enableHsrCpiii
        })
      : null

  const reportVerdict = standardReport
    ? {
        verdict: standardReport.verdict,
        reasonsZh: standardReport.verdictReasonsZh,
        reportTitle: standardReport.reportTitle
      }
    : null

  if (!workspaceRoot || !workspaceRoot.trim()) {
    return {
      archiveFiles: [],
      comparisonSummary: standardReport?.comparisonSummary ?? null,
      reportVerdict
    }
  }

  const projectDir = join(workspaceRoot, folderName)
  const dirs: Record<SurveyArchiveCategory, string> = {
    '01_原始观测数据': join(projectDir, '01_原始观测数据'),
    '02_已知点与网形配置': join(projectDir, '02_已知点与网形配置'),
    '03_外业测站检核': join(projectDir, '03_外业测站检核'),
    '04_严密平差报告': join(projectDir, '04_严密平差报告'),
    '05_控制点成果表': join(projectDir, '05_控制点成果表')
  }
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true })
  }

  const nowIso = new Date().toISOString()
  const written: SurveyArchiveFileEntry[] = []
  const writeEntry = (category: SurveyArchiveCategory, fileName: string, bytes: Buffer): void => {
    const safeFileName = replaceUnsafePathChars(fileName)
    const absPath = join(dirs[category], safeFileName)
    writeFileSync(absPath, bytes)
    written.push({
      category,
      relativePath: relative(workspaceRoot, absPath).replaceAll('\\', '/'),
      fileName: safeFileName,
      sizeBytes: bytes.byteLength,
      updatedAt: nowIso
    })
  }

  // ==================== 01_原始观测数据 ====================
  for (const stFile of packageState.stationFiles) {
    const raw = readRawSourceBytes(stFile.sha256)
    if (raw) {
      writeEntry('01_原始观测数据', stFile.fileName, raw)
    }
  }
  const rawManifestRows: string[][] = [
    ['序号', '文件名', '格式/测站信息', '文件字节数', 'SHA256校验值'],
    ...packageState.stationFiles.map((f, idx) => {
      const st = packageState.stationChecks.find((s) => s.sha256 === f.sha256)
      const lvl = (packageState.levelingFileChecks ?? []).find((l) => l.fileName === f.fileName)
      const info = st
        ? `测站 ${st.stationId} · ${st.instrumentModel ?? 'TPS'} · ${st.observedRounds}测回/${st.observedDirections}方向`
        : lvl
          ? `${lvl.instrumentType} · ${lvl.stationCount}站 · ${lvl.totalRouteLengthKm.toFixed(3)}km`
          : (packageState.detectedFormats ?? []).join(' / ') || '原始观测文件'
      return [String(idx + 1), f.fileName, info, String(f.sizeBytes), f.sha256]
    })
  ]
  writeEntry('01_原始观测数据', '原始观测文件清单.csv', csvFromRows(rawManifestRows))

  // ==================== 02_已知点与网形配置 ====================
  const activePlanarKnowns =
    packageState.planeKnownPoints && packageState.planeKnownPoints.length > 0
      ? packageState.planeKnownPoints
      : packageState.datumMode === 'assumed-minimal'
        ? packageState.assumedPoints
        : packageState.knownPoints
  const bmMap = new Map((packageState.heightBenchmarks ?? []).map((b) => [b.id, b.height]))
  const allKnownIds = new Set<string>([
    ...activePlanarKnowns.map((k) => k.id),
    ...(packageState.heightBenchmarks ?? []).map((b) => b.id)
  ])
  const knownCsvRows: string[][] = [
    ['点号', 'X_北坐标(m)', 'Y_东坐标(m)', '高程H(m)', '基准类型'],
    ...[...allKnownIds].map((id) => {
      const pk = activePlanarKnowns.find((k) => k.id === id)
      const h = bmMap.get(id) ?? ('height' in (pk ?? {}) ? (pk as { height?: number }).height : undefined)
      return [
        id,
        pk?.x !== undefined ? pk.x.toFixed(5) : '',
        pk?.y !== undefined ? pk.y.toFixed(5) : '',
        h !== undefined ? h.toFixed(5) : '',
        pk && h !== undefined ? '平高双基准点' : pk ? '平面起算控制点' : '高程水准起算点'
      ]
    })
  ]
  writeEntry('02_已知点与网形配置', '已知控制点坐标表.csv', csvFromRows(knownCsvRows))

  const planeGradeSpec = PLANE_GRADE_STANDARDS[packageState.planeGradePreset ?? packageState.tolerancePreset ?? 'cpiii-1sec']
  let wroteCosaIn2 = false
  if (packageState.stationChecks.length >= 1 && activePlanarKnowns.length >= 2) {
    try {
      const cosaIn2 = buildCpiiiCosaIn2Export(packageState.stationChecks, activePlanarKnowns, packageState.tolerancePreset)
      writeEntry('02_已知点与网形配置', `${folderName}_科傻平面网.in2`, Buffer.from(cosaIn2.utf8))
      wroteCosaIn2 = true
    } catch {
      // Fallback to general COSA .in2 builder below
    }
  }
  if (!wroteCosaIn2 && (packageState.planeObservations ?? []).length > 0) {
    const in2Text = buildCosaIn2Text(packageState.planeKnownPoints ?? [], packageState.planeObservations ?? [], {
      directionSigmaArcSec: planeGradeSpec.directionSigmaArcSec,
      distanceFixedMm: planeGradeSpec.distanceFixedMm,
      distancePpm: planeGradeSpec.distancePpm
    })
    writeEntry('02_已知点与网形配置', `${folderName}_科傻平面网.in2`, Buffer.from(in2Text, 'utf8'))
  }

  if ((packageState.heightObservations ?? []).length > 0) {
    const in1Text = buildCosaIn1Text(packageState.heightBenchmarks ?? [], packageState.heightObservations ?? [])
    writeEntry('02_已知点与网形配置', `${folderName}_科傻高程网.in1`, Buffer.from(in1Text, 'utf8'))
  }

  if (packageState.planeSolution && packageState.planeSolution.points.length > 0) {
    const dxfPlane = buildPlaneNetworkDxf(folderName, packageState.planeSolution, {
      enableHsrCpiiiSchematic: enableHsrCpiii
    })
    writeEntry('02_已知点与网形配置', `${folderName}_平面控制网与误差椭圆图.dxf`, Buffer.from(dxfPlane, 'utf8'))
  }
  if (packageState.heightSolution && packageState.heightSolution.points.length > 0) {
    const knownCoords = new Map<string, { x: number; y: number }>()
    for (const kp of packageState.planeKnownPoints ?? []) {
      knownCoords.set(kp.id, { x: kp.x, y: kp.y })
    }
    for (const pt of packageState.planeSolution?.points ?? []) {
      knownCoords.set(pt.id, { x: pt.x, y: pt.y })
    }
    const dxfHeight = buildHeightNetworkDxf(folderName, packageState.heightSolution, {
      knownCoordinates: knownCoords
    })
    writeEntry('02_已知点与网形配置', `${folderName}_高程水准网示意图.dxf`, Buffer.from(dxfHeight, 'utf8'))
  }

  // ==================== 03_外业测站检核 ====================
  if (packageState.stationChecks.length > 0) {
    writeEntry(
      '03_外业测站检核',
      '测站多测回限差检核总表.csv',
      Buffer.from(formatStationChecksCsv(packageState.stationChecks), 'utf8')
    )
    writeEntry(
      '03_外业测站检核',
      '外业测站多测回检核报告.md',
      Buffer.from(formatStationChecksMarkdown(folderName, packageState.stationChecks, packageState.tolerancePreset), 'utf8')
    )
  }

  if ((packageState.levelingFileChecks ?? []).length > 0) {
    const lvlRows: string[][] = [
      [
        '文件名',
        '仪器类型',
        '站序',
        '后视点',
        '前视点',
        '观测模式',
        '后视距(m)',
        '前视距(m)',
        '前后视距差(m)',
        '累计视距差(m)',
        '高差较差(mm)',
        '单站均值高差(m)',
        '结论'
      ]
    ]
    for (const fileQc of packageState.levelingFileChecks ?? []) {
      for (const st of fileQc.stations) {
        lvlRows.push([
          fileQc.fileName,
          fileQc.instrumentType,
          String(st.stationIndex),
          st.backsightId,
          st.foresightId,
          st.mode,
          st.backsightDistM.toFixed(2),
          st.foresightDistM.toFixed(2),
          st.sightImbalanceM.toFixed(2),
          st.cumulativeImbalanceM.toFixed(2),
          st.heightDiffDiscrepancyMm !== undefined ? st.heightDiffDiscrepancyMm.toFixed(2) : '—',
          st.meanDeltaHeightM.toFixed(5),
          st.passed ? '合格' : `超限(${st.exceededChecks.join(';')})`
        ])
      }
    }
    writeEntry('03_外业测站检核', '数字水准测站限差检核表.csv', csvFromRows(lvlRows))
  }

  if (standardReport && standardReport.networkPng.controlPointCount > 0) {
    writeEntry('02_已知点与网形配置', netPngFileName, standardReport.networkPng.pngBytes)
  }

  // Write Third-Side Cosine Discrepancy & (HSR-only) Layout Compliance Audit Tables into 03_外业测站检核
  if (packageState.thirdSideCheck && packageState.thirdSideCheck.rows.length > 0) {
    const tsRows: string[][] = [
      ['序号', '点A', '点B', '共视测站数', '隐含第三边均值(m)', '跨站极差(mm)', '规范限差(mm)', '疑似异常测站', '检核结论'],
      ...packageState.thirdSideCheck.rows.map((r, idx) => [
        String(idx + 1),
        r.pointA,
        r.pointB,
        String(r.stationCount),
        r.meanChordM.toFixed(4),
        r.spreadMm.toFixed(2),
        r.limitMm.toFixed(1),
        r.suspectStationId ?? '—',
        r.passed ? '合格' : '超限'
      ])
    ]
    writeEntry(
      '03_外业测站检核',
      enableHsrCpiii ? 'CPIII网第三边余弦较差检核表.csv' : '多站共视隐含边余弦较差检核表.csv',
      csvFromRows(tsRows)
    )
  }

  if (packageState.reciprocalDistanceCheck && packageState.reciprocalDistanceCheck.rows.length > 0) {
    const rdRows: string[][] = [
      ['序号', '起点', '终点', '正向平距(m)', '反向平距(m)', '对向较差(mm)', '限差2mD(mm)', '检核结论'],
      ...packageState.reciprocalDistanceCheck.rows.map((r, idx) => [
        String(idx + 1),
        r.from,
        r.to,
        r.forwardDistanceM.toFixed(4),
        r.backwardDistanceM.toFixed(4),
        r.diffMm.toFixed(2),
        r.limitMm.toFixed(2),
        r.passed ? '合格' : '超限'
      ])
    ]
    writeEntry('03_外业测站检核', '对向观测边距离较差检核表.csv', csvFromRows(rdRows))
  }

  if (enableHsrCpiii && packageState.hsrLayoutAudit && packageState.hsrLayoutAudit.checks.length > 0) {
    const auditRows: string[][] = [
      ['序号', '审查项目', 'TB10601标准要求', '实测统计指标', '判定级别', '审查说明'],
      ...packageState.hsrLayoutAudit.checks.map((c, idx) => [
        String(idx + 1),
        c.titleZh,
        c.standardLimitZh,
        c.measuredValueZh,
        c.severity === 'pass' ? '合格' : c.severity === 'info' ? '提示' : c.severity === 'warning' ? '预警' : '超限',
        c.detailZh
      ])
    ]
    writeEntry('03_外业测站检核', '高铁布网与上级点联测合规审查表.csv', csvFromRows(auditRows))
  }

  if (hasSolvedPlane || hasSolvedHeight || hasLegacySolved) {
    const formatted = formatDualNetworkReport({
      projectName: folderName,
      packageState,
      legacyNetwork: network,
      legacyRun: adjustment?.run,
      legacyResult: adjustment?.result
    })

    if (formatted.closureRows.length > 1) {
      writeEntry('03_外业测站检核', '闭合差与附合路线检核表.csv', csvFromRows(formatted.closureRows))
    }

    // ==================== 04_严密平差报告 ====================
    if (packageState.planeSolution && packageState.planeSolution.points.length > 0) {
      writeEntry(
        '04_严密平差报告',
        `${folderName}_平面平差结果.ou2`,
        Buffer.from(buildCosaOu2Text(folderName, packageState.planeSolution), 'utf8')
      )
    }
    if (packageState.heightSolution && packageState.heightSolution.points.length > 0) {
      writeEntry(
        '04_严密平差报告',
        `${folderName}_高程平差结果.ou1`,
        Buffer.from(buildCosaOu1Text(folderName, packageState.heightSolution), 'utf8')
      )
    }

    writeEntry('04_严密平差报告', '观测值平差残差明细表.csv', csvFromRows(formatted.residualRows))

    if (standardReport) {
      if (standardReport.relativePrecisionPng) {
        writeEntry(
          '04_严密平差报告',
          '相邻点相对点位精度分布图.png',
          standardReport.relativePrecisionPng.pngBytes
        )
      }
      if (standardReport.levelingLoopPng) {
        writeEntry(
          '04_严密平差报告',
          levelingLoopPngFileName,
          standardReport.levelingLoopPng.pngBytes
        )
      }
      if (enableHsrCpiii) {
        writeEntry(
          '04_严密平差报告',
          'CPIII测量成果独立评估送审核查表.md',
          Buffer.from(standardReport.assessmentSubmissionMarkdown, 'utf8')
        )
      }
      // Role & stage specific formal report files (建网/复测 × 测量单位/评估单位)
      writeEntry('04_严密平差报告', `${standardReport.reportFileStem}.md`, Buffer.from(standardReport.markdown, 'utf8'))
      writeEntry('04_严密平差报告', `${standardReport.reportFileStem}.docx`, standardReport.docxBytes)
      if (standardReport.pdfBytes) {
        writeEntry('04_严密平差报告', `${standardReport.reportFileStem}.pdf`, standardReport.pdfBytes)
      }
      // Keep canonical filenames updated with the same rich structured report
      writeEntry('04_严密平差报告', '控制网严密平差计算书.md', Buffer.from(standardReport.markdown, 'utf8'))
      writeEntry('04_严密平差报告', '控制网严密平差报告.docx', standardReport.docxBytes)
      if (standardReport.pdfBytes) {
        writeEntry('04_严密平差报告', '控制网严密平差报告.pdf', standardReport.pdfBytes)
      } else {
        try {
          const pdfFallback = await makeReportPdf(standardReport.plainText)
          writeEntry('04_严密平差报告', '控制网严密平差报告.pdf', pdfFallback)
        } catch {
          // Keep markdown/docx intact if PDF font check fails in headless test env
        }
      }
    } else {
      writeEntry('04_严密平差报告', '控制网严密平差计算书.md', Buffer.from(formatted.markdown, 'utf8'))
      writeEntry('04_严密平差报告', '控制网严密平差报告.docx', await buildSimpleDocx(formatted.plainText))
    }

    // ==================== 05_控制点成果表 ====================
    if (formatted.cpiiiCoordRows.length > 1) {
      writeEntry(
        '05_控制点成果表',
        enableHsrCpiii ? 'CPIII控制网平差坐标成果表.csv' : '平面控制点平差坐标成果表.csv',
        csvFromRows(formatted.cpiiiCoordRows)
      )
    }
    if (enableHsrCpiii && packageState.planeSolution && packageState.planeSolution.points.length > 0) {
      const nonStPts = packageState.planeSolution.points.filter((p) => p.role !== 'station')
      const corLines = [
        String(nonStPts.length),
        ...nonStPts.map(
          (pt, idx) =>
            `${idx + 1}  ${pt.id}  ${pt.x.toFixed(4)}  ${pt.y.toFixed(4)}  ${pt.mxMm.toFixed(2)}  ${pt.myMm.toFixed(2)}  ${pt.mpMm.toFixed(2)}`
        )
      ]
      writeEntry('05_控制点成果表', `${folderName}_铁路标准平面坐标.cor`, Buffer.from(`${corLines.join('\n')}\n`, 'utf8'))
    }
    if (enableHsrCpiii && packageState.heightSolution && packageState.heightSolution.points.length > 0) {
      const ourLines = packageState.heightSolution.points.map(
        (pt, idx) => `${idx + 1},${pt.id},${pt.height.toFixed(4)},${pt.mhMm.toFixed(2)}`
      )
      writeEntry('05_控制点成果表', `${folderName}_铁路标准高程成果.our`, Buffer.from(`${ourLines.join('\n')}\n`, 'utf8'))
    }
    if (formatted.stationCoordRows.length > 1) {
      writeEntry('05_控制点成果表', '自由测站平差坐标成果表.csv', csvFromRows(formatted.stationCoordRows))
    }
    if (formatted.relativeEdgeRows.length > 1) {
      writeEntry('05_控制点成果表', '相邻点边长与相对精度成果表.csv', csvFromRows(formatted.relativeEdgeRows))
    }
    if (formatted.heightCoordRows.length > 1) {
      writeEntry('05_控制点成果表', '高程水准点平差成果表.csv', csvFromRows(formatted.heightCoordRows))
    }
    if (standardReport && standardReport.comparisonPointCsvRows.length > 1) {
      const cmpCsvTitle =
        standardReport.comparisonSummary?.mode === 're-measurement'
          ? '复测新旧较差与稳定性逐点对比表.csv'
          : '第三方独立复算与报送成果一致性比对表.csv'
      writeEntry('05_控制点成果表', cmpCsvTitle, csvFromRows(standardReport.comparisonPointCsvRows))
    }
    if (standardReport && standardReport.comparisonAdjacentCsvRows.length > 1) {
      writeEntry('05_控制点成果表', '相邻控制点相对复测较差检核表.csv', csvFromRows(standardReport.comparisonAdjacentCsvRows))
    }
    if (enableHsrCpiii && standardReport && standardReport.cpiiiPointInfoCsvRows.length > 1) {
      writeEntry('05_控制点成果表', 'CPIII测点信息表.csv', csvFromRows(standardReport.cpiiiPointInfoCsvRows))
    }
    if (enableHsrCpiii && standardReport && standardReport.stationInfoCsvRows.length > 1) {
      writeEntry('05_控制点成果表', 'CPIII自由测站观测信息表.csv', csvFromRows(standardReport.stationInfoCsvRows))
    }
    if (enableHsrCpiii && standardReport && standardReport.prismRepeatabilityCsvRows.length > 1) {
      writeEntry(
        '05_控制点成果表',
        'CPIII测量标志重复性与互换性检查记录表.csv',
        csvFromRows(standardReport.prismRepeatabilityCsvRows)
      )
    }
    if (packageState.dualProjectionZoneSummary) {
      const dz = packageState.dualProjectionZoneSummary
      if (dz.zone2CoordCsvRows.length > 1) {
        writeEntry(
          '05_控制点成果表',
          `换带区_${dz.zone2Label}_平面坐标成果表.csv`,
          csvFromRows(dz.zone2CoordCsvRows)
        )
      }
      if (dz.combinedComparisonCsvRows.length > 1) {
        writeEntry(
          '05_控制点成果表',
          '换带重叠区双投影带两套坐标对照表.csv',
          csvFromRows(dz.combinedComparisonCsvRows)
        )
      }
    }

    const sheets: Array<{ name: string; rows: string[][] }> = []
    if (formatted.cpiiiCoordRows.length > 1) {
      sheets.push({ name: '平面控制点坐标及精度', rows: formatted.cpiiiCoordRows })
    }
    if (enableHsrCpiii && standardReport && standardReport.cpiiiPointInfoCsvRows.length > 1) {
      sheets.push({ name: 'CPIII测点信息表', rows: standardReport.cpiiiPointInfoCsvRows })
    }
    if (enableHsrCpiii && standardReport && standardReport.stationInfoCsvRows.length > 1) {
      sheets.push({ name: '自由测站观测信息表', rows: standardReport.stationInfoCsvRows })
    }
    if (packageState.dualProjectionZoneSummary && packageState.dualProjectionZoneSummary.combinedComparisonCsvRows.length > 1) {
      sheets.push({
        name: '换带区双投影带两套坐标',
        rows: packageState.dualProjectionZoneSummary.combinedComparisonCsvRows
      })
    }
    if (formatted.stationCoordRows.length > 1) {
      sheets.push({ name: '自由测站坐标与定向角', rows: formatted.stationCoordRows })
    }
    if (formatted.relativeEdgeRows.length > 1) {
      sheets.push({ name: '相邻边长与相对精度', rows: formatted.relativeEdgeRows })
    }
    if (formatted.heightCoordRows.length > 1) {
      sheets.push({ name: '高程水准点平差成果', rows: formatted.heightCoordRows })
    }
    if (standardReport && standardReport.comparisonPointCsvRows.length > 1) {
      sheets.push({ name: '复测与独立复算逐点较差', rows: standardReport.comparisonPointCsvRows })
    }
    if (standardReport && standardReport.comparisonAdjacentCsvRows.length > 1) {
      sheets.push({ name: '相邻点相对较差检核', rows: standardReport.comparisonAdjacentCsvRows })
    }
    if (formatted.closureRows.length > 1) {
      sheets.push({ name: '闭合差与附合路线检核', rows: formatted.closureRows })
    }
    if (formatted.residualRows.length > 1) {
      sheets.push({ name: '平差观测值残差与可靠性', rows: formatted.residualRows })
    }
    if (sheets.length > 0) {
      const xlsxBytes = await buildMultiSheetXlsx(sheets)
      if (enableHsrCpiii) {
        writeEntry('05_控制点成果表', 'CPIII控制网平差成果全表.xlsx', xlsxBytes)
      }
      if (!enableHsrCpiii || !packageState.stationChecks.length) {
        writeEntry('05_控制点成果表', '控制网严密平差成果全表.xlsx', xlsxBytes)
      }
    }
  }

  // Materialize a single structured AI digest file so Survey AI can draft reports
  // or diagnose blunders in 1–2 tool calls instead of reading 30+ raw fieldbooks.
  {
    const ps = packageState.planeSolution
    const hs = packageState.heightSolution
    const digestLines: string[] = [
      `# ${folderName} · 工程测量检核与严密平差结构化摘要（Survey AI 快速引用）`,
      '',
      `- 归档目录：\`${relative(workspaceRoot, projectDir).replaceAll('\\', '/')}\``,
      `- 原始文件：${(packageState.stationFiles ?? []).map((f) => `${f.fileName} (sha256:${f.sha256.slice(0, 12)})`).join('；') || '无'}`,
      `- 等级预设：平面=${packageState.planeGradePreset ?? packageState.tolerancePreset}，高程=${packageState.heightGradePreset ?? 'leveling-grade-2'}，高铁CPIII模式=${enableHsrCpiii ? '是' : '否'}`,
      ''
    ]
    if (packageState.stationChecks.length > 0) {
      const passedCount = packageState.stationChecks.filter((s) => s.passed).length
      digestLines.push(`## 一、外业测站多测回检核统计（${passedCount}/${packageState.stationChecks.length} 站合格）`, '')
      digestLines.push('| 测站 | 测回数 | 方向数 | 最大2C互差(") | 指标差互差(") | 方向较差(") | 距离较差(mm) | 结论 |')
      digestLines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
      for (const st of packageState.stationChecks) {
        digestLines.push(
          `| ${st.stationId} | ${st.observedRounds} | ${st.targets.length} | ${st.maxTwoCSpreadArcSec.toFixed(2)} | ${st.maxIndexSpreadArcSec.toFixed(2)} | ${st.maxDirectionSpreadArcSec.toFixed(2)} | ${st.maxDistanceSpreadMm.toFixed(2)} | ${st.passed ? '合格' : '超限待核'} |`
        )
      }
      digestLines.push('')
    }
    if ((packageState.planeKnownPoints ?? []).length > 0 || (packageState.heightBenchmarks ?? []).length > 0) {
      digestLines.push('## 二、起算控制点与水准基准配置', '')
      if ((packageState.planeKnownPoints ?? []).length > 0) {
        digestLines.push('### 平面已知点', '| 点号 | X / N (m) | Y / E (m) | 高程 H (m) |', '| --- | ---: | ---: | ---: |')
        for (const kp of (packageState.planeKnownPoints ?? []).slice(0, 80)) {
          digestLines.push(`| ${kp.id} | ${kp.x.toFixed(4)} | ${kp.y.toFixed(4)} | ${kp.height !== undefined ? kp.height.toFixed(4) : '—'} |`)
        }
        digestLines.push('')
      }
      if ((packageState.heightBenchmarks ?? []).length > 0) {
        digestLines.push('### 已知水准点', '| 点号 | 已知高程 H (m) |', '| --- | ---: |')
        for (const bm of (packageState.heightBenchmarks ?? []).slice(0, 80)) {
          digestLines.push(`| ${bm.id} | ${bm.height.toFixed(5)} |`)
        }
        digestLines.push('')
      }
    }
    if (ps) {
      digestLines.push('## 三、平面控制网严密平差成果摘要', '')
      digestLines.push(
        `- 基准模式：${ps.datumMode}，观测数 n=${ps.observationCount}，自由度 r=${ps.degreesOfFreedom}，验后单位权中误差 σ₀=±${ps.sigma0.toFixed(4)}`,
        `- 最弱点：${ps.weakestPoint ? `${ps.weakestPoint.id} (Mp=±${ps.weakestPoint.mpMm.toFixed(2)} mm)` : '—'}`,
        `- 最弱相邻点对：${ps.weakestAdjacentPair ? `${ps.weakestAdjacentPair.from}-${ps.weakestAdjacentPair.to} (M_ΔP=${ps.weakestAdjacentPair.mdpMm.toFixed(2)} mm / 限差 ${ps.weakestAdjacentPair.limitMm.toFixed(2)} mm, ${ps.weakestAdjacentPair.passed ? '合格' : '超限'})` : '—'}`,
        `- 最弱相对边长精度：${ps.weakestRelativeEdge ? `${ps.weakestRelativeEdge.from}-${ps.weakestRelativeEdge.to} (1:${ps.weakestRelativeEdge.denom})` : '—'}，Baarda 疑似粗差=${ps.outlierCount} 条`,
        ''
      )
      const topOutliers = [...ps.observations].sort((a, b) => Math.abs(b.baardaW) - Math.abs(a.baardaW)).slice(0, 12)
      if (topOutliers.length > 0) {
        digestLines.push('### 最大残差 / Baarda 检核项（前 12 条）', '| 测站→目标 | 类型 | 残差 v | 单位 | Baarda w | 冗余 r | 粗差标记 |', '| --- | --- | ---: | --- | ---: | ---: | --- |')
        for (const o of topOutliers) {
          digestLines.push(`| ${o.station}→${o.target} | ${o.type} | ${o.residual.toFixed(3)} | ${o.unit} | ${o.baardaW.toFixed(2)} | ${o.redundancy.toFixed(2)} | ${o.outlier ? '疑似粗差' : '正常'} |`)
        }
        digestLines.push('')
      }
      const unknownPts = ps.points.filter((p) => !p.isFixed).slice(0, 120)
      if (unknownPts.length > 0) {
        digestLines.push(`### 待定点平面平差坐标与精度（共 ${ps.points.filter((p) => !p.isFixed).length} 点，展示前 ${unknownPts.length} 点）`, '| 点号 | 角色 | X (m) | Y (m) | Mx (mm) | My (mm) | Mp (mm) |', '| --- | --- | ---: | ---: | ---: | ---: | ---: |')
        for (const pt of unknownPts) {
          digestLines.push(`| ${pt.id} | ${pt.role} | ${pt.x.toFixed(4)} | ${pt.y.toFixed(4)} | ${pt.mxMm.toFixed(2)} | ${pt.myMm.toFixed(2)} | ${pt.mpMm.toFixed(2)} |`)
        }
        digestLines.push('')
      }
    }
    if (hs) {
      digestLines.push('## 四、高程水准网严密平差成果摘要', '')
      digestLines.push(
        `- 基准模式：${hs.datumMode}，定权：${hs.weightingMode}，观测数 n=${hs.observationCount}，自由度 r=${hs.degreesOfFreedom}，路线总长=${hs.totalRouteLengthKm.toFixed(3)} km`,
        `- 单位权中误差 μ=±${hs.unitWeightMuMm.toFixed(3)} ${hs.unitWeightLabel}，最弱点=${hs.weakestPoint ? `${hs.weakestPoint.id} (Mh=±${hs.weakestPoint.mhMm.toFixed(2)} mm)` : '—'}，Baarda 疑似粗差=${hs.outlierCount} 条`,
        ''
      )
      const unknownH = hs.points.filter((p) => !p.isFixed).slice(0, 120)
      if (unknownH.length > 0) {
        digestLines.push(`### 待定点高程平差成果（共 ${hs.points.filter((p) => !p.isFixed).length} 点，展示前 ${unknownH.length} 点）`, '| 点号 | 平差高程 H (m) | 高程中误差 Mh (mm) |', '| --- | ---: | ---: |')
        for (const pt of unknownH) {
          digestLines.push(`| ${pt.id} | ${pt.height.toFixed(5)} | ${pt.mhMm.toFixed(2)} |`)
        }
        digestLines.push('')
      }
    }
    digestLines.push('## 五、已归档工程成果清单', '')
    for (const entry of written) {
      digestLines.push(`- \`${entry.relativePath}\` (${entry.category})`)
    }
    writeEntry('04_严密平差报告', '_survey_ai_digest.md', Buffer.from(`${digestLines.join('\n')}\n`, 'utf8'))
  }

  return {
    archiveRootRelativePath: relative(workspaceRoot, projectDir).replaceAll('\\', '/'),
    archiveFiles: written,
    comparisonSummary: standardReport?.comparisonSummary ?? null,
    reportVerdict
  }
}
