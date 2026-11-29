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
import {
  CPIII_TOLERANCE_PRESETS,
  buildCpiiiCosaIn2Export,
  formatStationChecksCsv,
  formatStationChecksMarkdown,
  radiansToDisplayDms,
  type CpiiiLocalPointTopology,
  type CpiiiStationCheckResult,
  type CpiiiTolerancePresetId
} from './survey-cpiii-suc.js'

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

export type SurveyControlPackageState = {
  schemaVersion: 1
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
  return cleaned || 'CPIII轨道控制网工程'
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
  const { projectName, packageState, network, run, result } = options
  const spec = CPIII_TOLERANCE_PRESETS[packageState.tolerancePreset]
  const stationSet = new Set(packageState.stationChecks.map((s) => s.stationId))
  const knownSet = new Set(network.knownPoints.map((k) => k.id))
  const obsById = new Map(network.observations.map((o) => [o.id, o]))

  const pointCoordRows: string[][] = [
    [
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
  ]
  const cpiiiCoordRows: string[][] = [pointCoordRows[0]!]
  const stationCoordRows: string[][] = [pointCoordRows[0]!]

  let weakestPointId = '—'
  let maxPointMpMm = 0

  result.points.forEach((pt, idx) => {
    const isKnown = knownSet.has(pt.id)
    const isStation = stationSet.has(pt.id)
    const roleLabel = isKnown
      ? packageState.datumMode === 'assumed-minimal'
        ? '假定起算点'
        : '已知控制点'
      : isStation
        ? '自由测站点'
        : 'CPIII待定点'
    const cxy = pt.xyErrorEllipse?.covarianceXY
    const mxMm = cxy ? Math.sqrt(Math.max(0, cxy[0])) * 1_000 : (pt.standardError !== undefined ? (pt.standardError * 1_000) / Math.SQRT2 : 0)
    const myMm = cxy ? Math.sqrt(Math.max(0, cxy[3])) * 1_000 : (pt.standardError !== undefined ? (pt.standardError * 1_000) / Math.SQRT2 : 0)
    const mpMm = pt.standardError !== undefined ? pt.standardError * 1_000 : 0
    if (!isKnown && !isStation && mpMm >= maxPointMpMm) {
      maxPointMpMm = mpMm
      weakestPointId = pt.id
    }
    const semiMajorMm = pt.xyErrorEllipse ? pt.xyErrorEllipse.semiMajor * 1_000 : 0
    const semiMinorMm = pt.xyErrorEllipse ? pt.xyErrorEllipse.semiMinor * 1_000 : 0
    const orientDeg =
      pt.xyErrorEllipse && pt.xyErrorEllipse.orientationRad !== null
        ? pt.xyErrorEllipse.orientationRad * RAD_TO_DEG
        : null

    const row = [
      String(idx + 1),
      pt.id,
      roleLabel,
      pt.x !== undefined ? pt.x.toFixed(5) : '—',
      pt.y !== undefined ? pt.y.toFixed(5) : '—',
      pt.correctionX !== undefined ? (pt.correctionX * 1_000).toFixed(2) : '0.00',
      pt.correctionY !== undefined ? (pt.correctionY * 1_000).toFixed(2) : '0.00',
      isKnown ? '0.00' : mxMm.toFixed(2),
      isKnown ? '0.00' : myMm.toFixed(2),
      isKnown ? '0.00' : mpMm.toFixed(2),
      isKnown ? '0.00' : semiMajorMm.toFixed(2),
      isKnown ? '0.00' : semiMinorMm.toFixed(2),
      isKnown || orientDeg === null ? '—' : orientDeg.toFixed(1)
    ]
    pointCoordRows.push(row)
    if (isStation) stationCoordRows.push(row)
    else cpiiiCoordRows.push(row)
  })

  if (weakestPointId === '—') {
    maxPointMpMm = result.precision.maxPointStdDev * 1_000
  }

  const residualRows: string[][] = [
    [
      '序号',
      '观测编号',
      '测站',
      '目标点',
      '观测类型',
      '归算观测值',
      '平差残差',
      '残差单位',
      '标准化残差(|v|/σ)',
      '粗差检核'
    ]
  ]
  let maxStdResidual = 0
  let outlierCount = 0
  result.observations.forEach((obsRes, idx) => {
    const rawObs = obsById.get(obsRes.observationId)
    const isAngular = obsRes.unit === 'rad' || rawObs?.type === 'direction' || rawObs?.type === 'angle'
    const station = rawObs?.station ?? rawObs?.from ?? '—'
    const target = rawObs?.target ?? rawObs?.to ?? '—'
    const obsTypeLabel = isAngular ? '水平方向' : '水平距离'
    const obsDisplay = rawObs
      ? isAngular
        ? radiansToDisplayDms(rawObs.value, 2)
        : `${rawObs.value.toFixed(5)} m`
      : '—'
    const residualDisplay = isAngular
      ? (obsRes.residual * RAD_TO_ARCSEC).toFixed(2)
      : (obsRes.residual * 1_000).toFixed(2)
    const residualUnit = isAngular ? '″' : 'mm'
    const stdRes = obsRes.standardizedResidual ?? 0
    if (stdRes > maxStdResidual) maxStdResidual = stdRes
    if (obsRes.outlier) outlierCount += 1

    residualRows.push([
      String(idx + 1),
      obsRes.observationId,
      station,
      target,
      obsTypeLabel,
      obsDisplay,
      residualDisplay,
      residualUnit,
      stdRes.toFixed(2),
      obsRes.outlier ? '超3σ待复核' : '正常'
    ])
  })

  const datumSummary =
    packageState.datumMode === 'assumed-minimal'
      ? `工程独立假定基准（最小约束内符合精度检核，起算点：${network.knownPoints.map((k) => k.id).join('、')}）`
      : `${packageState.coordinateSystem} / ${packageState.verticalDatum}（固定起算控制点 ${network.knownPoints.length} 个：${network.knownPoints.map((k) => k.id).join('、')}）`

  const mdLines: string[] = [
    `# ${projectName} — 轨道控制网 CPIII 严密平差计算报告`,
    '',
    '> **声明**：本计算书由 RailWise Survey 确定性最小二乘平差引擎自动生成（待专业测量工程师复核签认，不替代注册测绘师签章）。',
    '',
    '## 一、工程与平差概况',
    '',
    `- **工程项目名称**：${projectName}`,
    `- **执行规范标准**：${spec.labelZh}（${spec.standardRef}）`,
    `- **坐标与高程基准**：${datumSummary}`,
    `- **外业测站规模**：共 ${packageState.stationChecks.length} 个自由设站测站（外业限差合格 ${packageState.stationChecks.filter((s) => s.passed).length}/${packageState.stationChecks.length} 站）`,
    `- **网形参数统计**：已知点 ${network.knownPoints.length} 个 · 待定点（含自由测站）${network.unknownPoints.length} 个 · 归算方向与边长观测 ${result.observationCount} 个`,
    `- **平差模型与版本**：加权最小二乘严密间接平差（含测站定向角未知数 · 算法版本 \`${result.algorithmVersion}\` · 运行编号 \`${run.id}\`）`,
    '',
    '## 二、整网平差精度评定摘要',
    '',
    '| 评定指标 | 计算结果 | 判定说明 |',
    '| --- | --- | --- |',
    `| 观测总数 $n$ / 未知参数数 $u$ | ${result.observationCount} / ${result.unknownCount} | 多余观测（自由度 $r$）= **${result.degreesOfFreedom}** |`,
    `| 验后单位权中误差 $\\hat{\\sigma}_0$ | **${result.unitWeightStdDev.toFixed(4)}** | 先验方向中误差 ${spec.priorDirectionSigmaArcSec}″/测回，测距固定误差 ${spec.priorDistanceConstantMm} mm + ${spec.priorDistancePpm} ppm |`,
    `| 最弱 CPIII 待定点点位中误差 $M_{p,\\max}$ | **${maxPointMpMm.toFixed(2)} mm**（点号：${weakestPointId}） | ${maxPointMpMm <= 2.0 ? '满足精密轨道控制网点位精度要求' : '请结合工程等级复核起算约束网形'} |`,
    `| 最大标准化残差 $\\max |v_i|/\\sigma_i$ | **${maxStdResidual.toFixed(2)} σ** | ${outlierCount === 0 ? '未发现超过 3σ 的可疑粗差观测' : `检出 ${outlierCount} 条超 3σ 可疑观测，请复核`} |`,
    '',
    '## 三、控制点平差坐标及精度评定成果表（CPIII 点与已知点）',
    '',
    '| 序号 | 点号 | 类别 | X 北坐标 (m) | Y 东坐标 (m) | Mx (mm) | My (mm) | Mp (mm) | 椭圆长轴 E (mm) | 椭圆短轴 F (mm) | 方位角 (°) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...cpiiiCoordRows.slice(1).map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[7]} | ${r[8]} | ${r[9]} | ${r[10]} | ${r[11]} | ${r[12]} |`),
    '',
    '## 四、自由设站测站平差坐标及定向角成果表',
    '',
    '| 测站号 | X 北坐标 (m) | Y 东坐标 (m) | Mx (mm) | My (mm) | Mp (mm) | 测站定向角平差值 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...stationCoordRows.slice(1).map((r) => {
      const orientRad = result.parameters[`orientation:${r[1]}`]
      const orientStr = typeof orientRad === 'number' ? radiansToDisplayDms(orientRad, 2) : '—'
      return `| ${r[1]} | ${r[3]} | ${r[4]} | ${r[7]} | ${r[8]} | ${r[9]} | ${orientStr} |`
    }),
    '',
    '---',
    `生成时间：${result.createdAt} · 求解输入指纹：\`${result.inputHash}\``
  ]

  const markdown = `${mdLines.join('\n')}\n`
  const plainText = mdLines.map((line) => line.replace(/[*`#>]/g, '')).join('\n')
  return { markdown, plainText, cpiiiCoordRows, stationCoordRows, residualRows }
}

/**
 * Synchronize the complete 5-folder engineering project directory inside
 * `<workspaceRoot>/<projectName>/` so all raw files, known points, station checks,
 * adjustment reports, and coordinate deliverables stay cleanly classified.
 */
export async function syncControlPackageWorkspaceArchive(options: Readonly<{
  workspaceRoot: string | undefined
  projectName: string
  packageState: SurveyControlPackageState
  readRawSourceBytes: (sha256: string) => Buffer | null
  network: SurveyNetworkV1
  adjustment?: { run: AdjustmentRunV1; result: AdjustmentResultV1 } | null
}>): Promise<{ archiveRootRelativePath?: string; archiveFiles: SurveyArchiveFileEntry[] }> {
  const { workspaceRoot, projectName, packageState, readRawSourceBytes, network, adjustment } = options
  if (!workspaceRoot || !workspaceRoot.trim()) {
    return { archiveFiles: [] }
  }

  const folderName = sanitizeEngineeringFolderName(projectName || packageState.projectFolderName)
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

  // 01_原始观测数据
  for (const stFile of packageState.stationFiles) {
    const raw = readRawSourceBytes(stFile.sha256)
    if (raw) {
      writeEntry('01_原始观测数据', stFile.fileName, raw)
    }
  }
  const rawManifestRows: string[][] = [
    ['序号', '文件名', '测站号', '仪器型号', '观测开始时间', '测回数', '方向数', '文件字节数', 'SHA256校验值'],
    ...packageState.stationChecks.map((st, idx) => {
      const fMeta = packageState.stationFiles.find((f) => f.sha256 === st.sha256)
      return [
        String(idx + 1),
        st.fileName,
        st.stationId,
        st.instrumentModel ?? '—',
        st.startedAt ?? '—',
        String(st.observedRounds),
        String(st.observedDirections),
        String(fMeta?.sizeBytes ?? 0),
        st.sha256
      ]
    })
  ]
  writeEntry('01_原始观测数据', '原始观测文件清单.csv', csvFromRows(rawManifestRows))

  // 02_已知点与网形配置
  const activeControlPoints =
    packageState.datumMode === 'assumed-minimal' ? packageState.assumedPoints : packageState.knownPoints
  const knownCsvRows: string[][] = [
    ['点号', 'X_北坐标(m)', 'Y_东坐标(m)', '高程H(m)', '起算模式'],
    ...activeControlPoints.map((kp) => [
      kp.id,
      kp.x !== undefined ? kp.x.toFixed(5) : '',
      kp.y !== undefined ? kp.y.toFixed(5) : '',
      kp.height !== undefined ? kp.height.toFixed(5) : '',
      packageState.datumMode === 'assumed-minimal' ? '独立假定基准起算' : '已知控制点约束'
    ])
  ]
  writeEntry('02_已知点与网形配置', '已知控制点坐标表.csv', csvFromRows(knownCsvRows))

  if (activeControlPoints.length >= 1 && packageState.stationChecks.length >= 1) {
    try {
      const cosaIn2 = buildCpiiiCosaIn2Export(packageState.stationChecks, activeControlPoints, packageState.tolerancePreset)
      writeEntry('02_已知点与网形配置', `${folderName}_科傻平面网.in2`, Buffer.from(cosaIn2.utf8))
    } catch {
      // Skip .in2 generation if known points are incomplete
    }
  }

  // 03_外业测站检核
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

  // 04_严密平差报告 & 05_控制点成果表 (when adjustment has solved coordinates, whether clean or with >3sigma review warnings)
  if (
    adjustment &&
    adjustment.result.points.length > 0 &&
    (adjustment.run.status === 'completed' || adjustment.run.status === 'needs_attention')
  ) {
    const formatted = formatAdjustmentReportMarkdown({
      projectName: folderName,
      packageState,
      network,
      run: adjustment.run,
      result: adjustment.result
    })

    writeEntry('04_严密平差报告', '控制网严密平差计算书.md', Buffer.from(formatted.markdown, 'utf8'))
    writeEntry('04_严密平差报告', '观测值平差残差明细表.csv', csvFromRows(formatted.residualRows))
    writeEntry('04_严密平差报告', '控制网严密平差报告.docx', await buildSimpleDocx(formatted.plainText))
    try {
      const pdfBytes = await makeReportPdf(formatted.plainText)
      writeEntry('04_严密平差报告', '控制网严密平差报告.pdf', pdfBytes)
    } catch {
      // Keep markdown/docx intact if PDF font check fails in isolated test env
    }

    writeEntry('05_控制点成果表', 'CPIII控制网平差坐标成果表.csv', csvFromRows(formatted.cpiiiCoordRows))
    writeEntry('05_控制点成果表', '自由测站平差坐标成果表.csv', csvFromRows(formatted.stationCoordRows))

    const stationSummaryRows: string[][] = [
      [
        '测站号',
        '原始文件',
        '仪器型号',
        '测回数',
        '方向数',
        '半测回归零差(″)',
        '同测回2C互差(″)',
        '指标差互差(″)',
        '测回方向较差(″)',
        '测回平距较差(mm)',
        '检核结论'
      ],
      ...packageState.stationChecks.map((st) => [
        st.stationId,
        st.fileName,
        st.instrumentModel ?? '—',
        String(st.observedRounds),
        String(st.observedDirections),
        st.maxHalfRoundZeroClosureArcSec.toFixed(2),
        st.maxTwoCSpreadArcSec.toFixed(2),
        st.maxIndexSpreadArcSec.toFixed(2),
        st.maxDirectionSpreadArcSec.toFixed(2),
        st.maxDistanceSpreadMm.toFixed(2),
        st.passed ? '合格' : '超限待复核'
      ])
    ]
    const xlsxBytes = await buildMultiSheetXlsx([
      { name: '控制点坐标及精度成果', rows: formatted.cpiiiCoordRows },
      { name: '自由测站平差成果', rows: formatted.stationCoordRows },
      { name: '外业测站多测回检核', rows: stationSummaryRows },
      { name: '平差观测值残差明细', rows: formatted.residualRows }
    ])
    writeEntry('05_控制点成果表', 'CPIII控制网平差成果全表.xlsx', xlsxBytes)
  }

  return {
    archiveRootRelativePath: relative(workspaceRoot, projectDir).replaceAll('\\', '/'),
    archiveFiles: written
  }
}
