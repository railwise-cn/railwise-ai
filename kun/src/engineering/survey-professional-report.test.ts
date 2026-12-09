import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { buildProfessionalReportModel, makeProfessionalDocx, makeProfessionalXlsx, professionalReportCellText, professionalReportPresentation, type ProfessionalReportModel } from './survey-professional-report.js'
import { makeProfessionalReportPdf } from './engineering-report-pdf.js'
import { readReportPdf } from '../../tests/helpers/report-pdf.js'
import { SurveyService } from './survey-service.js'
import { buildSurveyProfessionalReview } from './survey-professional-review.js'
import { importWorkwiseSurveyNetwork } from './survey-test-helpers.js'
import { MonitoringProfessionalReportV1 } from '../contracts/engineering-monitoring-report.js'
import { buildMonitoringProfessionalReport } from './engineering-monitoring-report.js'
import type { MonitoringObservationV1, RailwiseProjectV1 } from '../contracts/engineering.js'

async function fixture(options: { relative?: boolean; noRedundancy?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'survey-report-'))
  const survey = new SurveyService({ rootDir: root })
  try {
    const network = await importWorkwiseSurveyNetwork(survey, { projectId: 'professional-report', expectedRevision: 0, idempotencyKey: 'report-network-import', networkType: 'leveling', network: {
      coordinateSystem: 'LOCAL', projection: 'none', ellipsoid: 'none', verticalDatum: '1985-height',
      knownPoints: [{ id: 'BM01', height: 100, known: true, pointClass: 'known' }], unknownPoints: [{ id: 'P01', height: 101, known: false, pointClass: 'unknown' }],
      observations: [
        { id: 'forward', type: 'height-difference', from: 'BM01', to: 'P01', value: 1.23456789, unit: 'm', routeLength: 1,
          ...(!options.relative ? { sigma: 0.002, sigmaUnit: 'm' } : {}) },
        ...(!options.noRedundancy ? [{ id: 'back', type: 'height-difference', from: 'P01', to: 'BM01', value: -1.23356789, unit: 'm', routeLength: 4,
          ...(!options.relative ? { sigma: 0.004, sigmaUnit: 'm' } : {}) }] : [])
      ], instrumentParameters: { closureTolerance: 0.002 }
    } })
    const checked = survey.validateNetwork(network.id, { expectedRevision: network.revision, idempotencyKey: 'report-network-check' })
    const output = survey.createAdjustment({ networkId: network.id, expectedRevision: checked.revision, idempotencyKey: 'report-network-adjust' })
    const review = buildSurveyProfessionalReview({ projectId: 'professional-report', result: output.result, network: survey.getNetwork(network.id), sourceIntegrity: 'verified' })
    const model = buildProfessionalReportModel({ project: { name: '水准复测合成验收', monitoringType: 'leveling-network', workspace: root }, reviews: [{ review, adjustment: output.result }], generatedAt: '2026-09-30T08:00:00.000Z' })
    return { review, model }
  } finally { survey.close() }
}

async function comparisonFixture() {
  const root = await mkdtemp(join(tmpdir(), 'survey-comparison-report-'))
  const survey = new SurveyService({ rootDir: root })
  try {
    const outputs = []
    for (let period = 0; period < 2; period += 1) {
      const network = await importWorkwiseSurveyNetwork(survey, { projectId: 'comparison-report', expectedRevision: 0, idempotencyKey: `comparison-import-${period}`, name: `period-${period + 1}.json`, network: {
        networkType: 'leveling', coordinateSystem: 'LOCAL', verticalDatum: 'LOCAL-BM', observationEpoch: `2026-09-0${period + 1}T00:00:00.000Z`,
        knownPoints: [{ id: 'BM', height: 10, known: true }], unknownPoints: [{ id: 'P', height: 11 }],
        observations: [
          { id: 'fwd', type: 'height-difference', from: 'BM', to: 'P', value: period ? 0.998 : 1.003, unit: 'm', routeLength: 100 },
          { id: 'back', type: 'height-difference', from: 'P', to: 'BM', value: period ? -0.996 : -1, unit: 'm', routeLength: 100 }
        ]
      } })
      const checked = survey.validateNetwork(network.id, { expectedRevision: network.revision, idempotencyKey: `comparison-validate-${period}` })
      outputs.push(survey.createAdjustment({ networkId: network.id, expectedRevision: checked.revision, idempotencyKey: `comparison-adjust-${period}` }))
    }
    const comparison = survey.comparePeriodSegments('comparison-report', {
      referenceAdjustmentId: outputs[0]!.run.id, currentAdjustmentId: outputs[1]!.run.id,
      segments: [{ id: 'BM-P', from: 'BM', to: 'P', referenceObservationIds: ['fwd'], currentObservationIds: ['back'] }],
      idempotencyKey: 'comparison-report-signed-route'
    })
    const input = { project: { name: '两期水准测段成果验收', monitoringType: 'leveling-network', workspace: root },
      reviews: outputs.map(output => ({ review: survey.getProfessionalReview(output.run.id)!, adjustment: output.result })),
      segmentComparisons: [comparison], generatedAt: '2026-10-01T00:00:00.000Z' }
    return { input, comparison, model: buildProfessionalReportModel(input) }
  } finally { survey.close() }
}

describe('professional survey report formats', () => {
  it('carries relative route-weight scale units and reference length into every deliverable format', async () => {
    const { model } = await fixture({ relative: true })
    const summary = model.tables.find(table => table.id.endsWith('-summary'))!
    expect(summary.columns.find(column => column.key === 'unitWeightStdDev')).toMatchObject({ unit: 'm' })
    expect(summary.columns.find(column => column.key === 'varianceFactor')).toMatchObject({ label: '方差尺度', unit: 'm²' })
    expect(summary.rows[0]!.varianceFactor).toBeCloseTo(2e-7, 15)
    expect(summary.note).toContain('参考路长 L0=1 m')
    expect(summary.note).toContain('不是每千米中误差')
    expect(summary.note).toContain('未做 σ 比值筛查')

    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const document = await docx.file('word/document.xml')!.async('text')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const worksheets = (await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .map(name => xlsx.file(name)!.async('text')))).join('\n')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    for (const text of [document, worksheets, pdf.text]) {
      expect(text).toContain('单位权中误差 (m)')
      expect(text).toContain('方差尺度 (m²)')
      expect(text).toContain('参考路长 L0=1 m')
      expect(text).not.toContain('单位权中误差 (无量纲)')
    }
  }, 30000)

  it('exports a nonredundant relative solution with unassessed scale and precision cells', async () => {
    const { model } = await fixture({ relative: true, noRedundancy: true })
    const summary = model.tables.find(table => table.id.endsWith('-summary'))!
    expect(summary.rows[0]!.dof).toBe(0)
    expect(summary.rows[0]!.unitWeightStdDev).toBeUndefined()
    expect(summary.rows[0]!.varianceFactor).toBeUndefined()
    expect(summary.note).toContain('绝对点位精度及方差尺度未评定')
    const point = model.tables.find(table => table.id.endsWith('-points'))!.rows.find(row => row.id === 'P01')!
    expect(point.height).toBeCloseTo(101.23456789, 12)
    expect(point.standardError).toBeUndefined()
    expect(point.precisionBasis).toBe('未记录')
  })

  it('shows small non-zero precision values and variance factors without rounding them to zero', async () => {
    const ellipses: ProfessionalReportModel['tables'][number] = {
      id: 'layout-ellipses', title: 'XY 标准误差椭圆',
      columns: [
        { key: 'point', label: '点号' },
        { key: 'minor', label: '短半轴', unit: 'mm', numeric: true, decimals: 4 },
        { key: 'varianceFactor', label: '方差因子', numeric: true, decimals: 6 },
        { key: 'negativeZero', label: '改正数', unit: 'mm', numeric: true, decimals: 4 }
      ],
      rows: [{ point: 'P01', minor: 4.4355e-5, varianceFactor: 1.1387378096796804e-8, negativeZero: -0 }],
      note: '解算 XY 平面；短半轴为非零值。轴向由 +X 转向 +Y，模 π；单位马氏半径，非置信百分比。'
    }
    const report: ProfessionalReportModel = {
      title: '数值格式回归', projectName: '合成平面控制网', taskType: '平面控制网', generatedAt: '2026-10-07T00:00:00.000Z',
      reviewStatus: 'unsigned', reportStatus: 'draft', sourceBinding: [], tables: [ellipses], notes: [],
      signoff: [{ role: '编制', name: '', date: '', signature: '' }]
    }

    expect(professionalReportCellText(-0, 4)).toBe('0.0000')
    expect(professionalReportCellText(4.4355e-5, 4)).toBe('4.4355e-5')
    expect(professionalReportCellText(1.1387378096796804e-8, 6)).toBe('1.1387e-8')

    const docx = await JSZip.loadAsync(await makeProfessionalDocx(report))
    const document = await docx.file('word/document.xml')!.async('text')
    expect(document).toContain('4.4355e-5')
    expect(document).toContain('1.1387e-8')
    expect(document).toContain('0.0000')
    expect(document).not.toContain('-0.0000')

    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(report))
    const sheets = await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))
    const ellipseSheet = sheets.find(sheet => sheet.includes('<v>0.000044355</v>'))!
    expect(ellipseSheet).toContain('<c r="B2" s="7"><v>0.000044355</v></c>')
    expect(ellipseSheet).toContain('<c r="C2" s="7"><v>1.1387378096796804e-8</v></c>')
    const styles = await xlsx.file('xl/styles.xml')!.async('text')
    expect(styles).toContain('formatCode="0.0000E+00"')

    const pdf = await readReportPdf(await makeProfessionalReportPdf(report))
    expect(pdf.text).toContain('4.4355e-5')
    expect(pdf.text).toContain('1.1387e-8')
    expect(pdf.text).toContain('0.0000')
    expect(pdf.text).not.toContain('-0.0000')
    const ellipsePage = pdf.pages.find(page => page.includes('XY 标准误差椭圆'))!
    expect(ellipsePage).toContain('解算 XY 平面')
  }, 30000)

  it('keeps each PDF table heading with its header and first observation on the same page', async () => {
    const { model } = await fixture()
    const tables = Array.from({ length: 12 }, (_, index) => ({
      id: `layout-${index}`, title: `专业检核段 ${index + 1}`,
      columns: [{ key: 'id', label: '观测编号' }, { key: 'record', label: '原始记录与现场检查说明' }, { key: 'context', label: '复核说明' }, { key: 'status', label: '状态' }],
      rows: [{ id: `CHECK-${index + 1}`, record: '现场记录保留完整且未替换原始观测。'.repeat(14), context: '详细检查资料及基准。'.repeat(12), status: '需要复核' }]
    }))
    const pdf = await readReportPdf(await makeProfessionalReportPdf({ ...model, tables }))
    expect(pdf.pageCount).toBeGreaterThan(2)
    for (const [index, table] of tables.entries()) {
      const page = pdf.pages.find(page => page.includes(table.title))!
      expect(page, `${table.title} missing`).toBeDefined()
      expect(page, `${table.title} separated from first row`).toContain(`CHECK-${index + 1}`)
      expect(page).toContain('观测编号')
    }
  }, 20000)

  it('preserves original XML and worksheet positions and never invents a source position from display order', async () => {
    const { review } = await fixture()
    const originalPositions = ['/JOBFile/FieldBook/Station[2]/Observation[3]', '观测数据!C12:F12']
    const withPositions = { ...review, observations: review.observations.map((row, index) => ({ ...row, sourceRow: undefined, sourceLocator: originalPositions[index] })) }
    const model = buildProfessionalReportModel({ project: { name: '定位检查', monitoringType: 'leveling-network', workspace: '/tmp' }, reviews: [{ review: withPositions }] })
    const visible = professionalReportPresentation(model)
    for (const suffix of ['network-topology', 'observations']) {
      const rows = visible.tables.find(table => table.id.endsWith(`-${suffix}`))!.rows
      originalPositions.forEach((position, index) => expect(rows[index]!.source).toContain(position))
    }
    const missingPositions = { ...review, observations: review.observations.map(row => ({ ...row, sourceRow: undefined, sourceLocator: undefined })) }
    const missing = professionalReportPresentation(buildProfessionalReportModel({ project: { name: '定位检查', monitoringType: 'leveling-network', workspace: '/tmp' }, reviews: [{ review: missingPositions }] }))
    expect(missing.tables.find(table => table.id.endsWith('-network-topology'))!.rows.every(row => row.source === '原始定位未记录')).toBe(true)
  })

  it('translates importer-owned JSON anchors into professional source wording', async () => {
    const { review } = await fixture()
    const withInternalAnchors = {
      ...review,
      source: { ...review.source, name: 'control-network.json' },
      observations: review.observations.map((row, index) => ({
        ...row,
        sourceRecordId: `workwise-json-observation-${index + 1}`,
        sourceLocator: `WorkWise JSON:network.observations[${index}]`,
        sourceRow: undefined
      }))
    }
    const visible = professionalReportPresentation(buildProfessionalReportModel({
      project: { name: '专业来源定位', monitoringType: 'leveling-network', workspace: '/tmp' },
      reviews: [{ review: withInternalAnchors }]
    }))
    const sources = [
      ...visible.tables.find(table => table.id.endsWith('-network-topology'))!.rows.map(row => String(row.source)),
      ...visible.tables.find(table => table.id.endsWith('-observations'))!.rows.map(row => String(row.source))
    ]
    expect(sources).toEqual(expect.arrayContaining([
      'control-network.json · 原始观测记录第 1 条',
      'control-network.json · 原始观测记录第 2 条'
    ]))
    expect(sources.join('\n')).not.toContain('WorkWise JSON:')
    expect(sources.join('\n')).not.toContain('network.observations[')
    expect(sources.join('\n')).not.toContain('workwise-json-observation-')
  })

  it('exports professional evidence without legacy developer appendices or internal identifiers', async () => {
    const { model, review } = await fixture()
    const original = JSON.stringify(model)
    const legacy = { ...model, appendix: [
      `网络 ${review.networkId}：adjustment-ready；cosa-in2-parser；P0 格式目录 workwise-survey-format-catalog-1.7.0`,
      '位移 S1: dX=0.01 m 模长=0.01 m'
    ] }
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(legacy))
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(legacy))
    const workbook = (await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))).join('\n')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(legacy))
    const artifacts = [await docx.file('word/document.xml')!.async('text'), workbook, pdf.text]
    for (const artifact of artifacts) {
      for (const internal of [review.networkId, review.runId, review.inputHash, 'network.instrumentParameters', 'workwise-json-observation', 'leveling-cycle:', 'adjustment-ready', 'cosa-in2-parser', 'P0 格式目录', '位移 S1']) expect(artifact).not.toContain(internal)
      expect(artifact).toContain('闭合差')
      expect(artifact).toContain('高程改正数')
      expect(artifact).toContain('原始定位')
      expect(artifact).toContain('未签认')
    }
    expect(JSON.stringify(model)).toBe(original)
    expect(model.tables.find(table => table.id === 'version-appendix')!.rows[0]!.hash).toBe(review.inputHash)
  }, 60000)

  it('uses one frozen projection for professional rows and keeps unavailable values explicit', async () => {
    const { review, model } = await fixture()
    expect(model.taskType).toBe('水准网')
    expect(model.reviewStatus).toBe('unsigned')
    expect(model).not.toHaveProperty('comparisonBinding')
    const points = model.tables.find(table => table.id.endsWith('-points'))!
    expect(points.columns.map(column => column.key)).not.toContain('x')
    expect(points.columns.map(column => column.key)).toContain('height')
    expect(points.rows[1]?.height).toBe(review.points[1]?.height)
    const reference = model.tables.find(table => table.id.endsWith('-reference'))!
    expect(reference.note).toContain('高程基准：1985-height；单位：m')
    expect(reference.note).not.toContain('投影')
    expect(reference.note).not.toContain('rad')
    const observations = model.tables.find(table => table.id.endsWith('-observations'))!
    expect(observations.rows.map(row => row.observed)).toEqual(review.observations.map(row => row.observed))
    expect(observations.rows.map(row => row.adjusted)).toEqual(review.observations.map(row => row.adjusted))
    const topology = model.tables.find(table => table.id.endsWith('-network-topology'))!
    expect(topology.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ observationId: 'forward', from: 'BM01', to: 'P01', routeLength: 1, closurePath: expect.stringContaining('leveling-cycle:forward（正向）'), source: expect.stringContaining('workwise-json-observation-1') }),
      expect.objectContaining({ observationId: 'back', from: 'P01', to: 'BM01', routeLength: 4, closurePath: expect.stringContaining('leveling-cycle:forward（正向）') })
    ]))
    expect(model.tables.find(table => table.id.endsWith('-closures'))?.rows[0]).toMatchObject({ length: 5, stationCount: undefined, toleranceBasis: 'network.instrumentParameters.closureTolerance' })
    expect(professionalReportCellText(undefined)).toBe('不可用')
    expect(professionalReportCellText(0)).toBe('0')
    expect(model.signoff.every(item => item.name === '' && item.date === '' && item.signature === '')).toBe(true)
    expect(model.tables.find(table => table.id.endsWith('-checks'))?.rows).toContainEqual(expect.objectContaining({ id: '规范符合性', status: '未评估' }))
  })

  it('keeps single-period corrections distinct from displacement and missing height corrections distinct from zero', async () => {
    const { review } = await fixture()
    const points = review.points.map((point, index) => ({ ...point, correctionHeight: index === 0 ? undefined : 0 }))
    const model = buildProfessionalReportModel({ project: { name: '改正数口径检查', monitoringType: 'leveling-network', workspace: '/tmp' }, reviews: [{ review: { ...review, points } }] })
    const table = professionalReportPresentation(model).tables.find(table => table.id.endsWith('-points'))!
    expect(table.columns.find(column => column.key === 'correctionHeight')?.label).toBe('高程改正数')
    expect(table.rows[0]!.correctionHeight).toBeUndefined()
    expect(table.rows[1]!.correctionHeight).toBe(0)
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const document = await docx.file('word/document.xml')!.async('text')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const workbook = await xlsx.file('xl/workbook.xml')!.async('text')
    const pointSheetIndex = [...workbook.matchAll(/<sheet name="([^"]+)" sheetId="(\d+)"/g)].find(match => match[1]!.includes('点位成果与精度'))![2]!
    const sheet = await xlsx.file(`xl/worksheets/sheet${pointSheetIndex}.xml`)!.async('text')
    for (const artifact of [document, pdf.text, sheet]) {
      expect(artifact).toContain('高程改正数')
      expect(artifact).toContain('不可用')
      expect(artifact).not.toContain('位移')
    }
    expect(sheet).toContain('<v>0</v>')
    expect(pdf.text).toContain('0.0000')
  }, 20000)

  it('preserves professional point numbers and source filenames that resemble implementation identities', async () => {
    const { review } = await fixture()
    const pointId = 'network_0001'
    const sourceName = 'workwise-survey-inputHash.json'
    const model = buildProfessionalReportModel({ project: { name: '原始编号检查', monitoringType: 'leveling-network', workspace: '/tmp' }, reviews: [{ review: {
      ...review,
      source: { ...review.source, name: sourceName },
      reference: { ...review.reference, knownPoints: review.reference.knownPoints.map(point => ({ ...point, id: pointId })) },
      points: review.points.map((point, index) => ({ ...point, id: index === 0 ? pointId : point.id }))
    } }] })
    const before = JSON.stringify(model)
    const visible = professionalReportPresentation(model)
    expect(visible.tables.find(table => table.id.endsWith('-points'))!.rows[0]!.id).toBe(pointId)
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const sheets = (await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))).join('\n')
    for (const artifact of [await docx.file('word/document.xml')!.async('text'), pdf.text, sheets]) {
      expect(artifact).toContain(pointId)
      expect(artifact).toContain(sourceName)
    }
    expect(JSON.stringify(model)).toBe(before)
  }, 20000)

  it('renders real DOCX tables with repeating headers, blank signoff and page fields', async () => {
    const { model } = await fixture()
    const zip = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const document = await zip.file('word/document.xml')!.async('text')
    const footer = await zip.file('word/footer1.xml')!.async('text')
    expect(document).toContain('<w:tbl>')
    expect(document).toContain('<w:tblHeader/>')
    expect(document).toContain('高程 (m)')
    expect(document).toContain('网形与测段索引')
    expect(document).toContain('闭合/附合路径')
    expect(document).toContain('残差范数仅作描述性统计，不等同闭合差')
    expect(document).toContain('未评估')
    expect(document).toContain('签认栏')
    expect(document).toContain('<w:tc><w:p/></w:tc>')
    expect(footer).toContain('w:instr="PAGE"')
    expect(footer).toContain('w:instr="NUMPAGES"')
  })

  it('keeps monitoring daily rows structured when survey results share the professional report', async () => {
    const { review } = await fixture()
    const monitoringReport = MonitoringProfessionalReportV1.parse({
      schemaVersion: 1, projectId: 'professional-report', datasetId: 'dataset-1', sourceFileHash: 'a'.repeat(64), algorithmVersion: 'analysis-1', status: 'draft', generatedAt: '2026-10-01T00:00:00.000Z',
      rows: [{ schemaVersion: 1, projectId: 'professional-report', datasetId: 'dataset-1', monitoringItem: '沉降', point: 'P-01', initialTimestamp: '2026-09-01', previousTimestamp: '2026-09-30', currentTimestamp: '2026-10-01', initialValue: 0, previousValue: 1.2, currentValue: 1.8, periodChange: 0.6, cumulativeChange: 1.8, ratePerDay: 0.6, unit: 'mm', threshold: 10, thresholdStatus: 'normal', continuity: 'continuous', sourceRows: [2, 3, 4], sourceFileHash: 'a'.repeat(64) }]
    })
    const model = buildProfessionalReportModel({ project: { id: 'professional-report', name: '结构化日报', monitoringType: 'leveling-network', workspace: '/tmp' }, reviews: [{ review }], monitoringReport, generatedAt: '2026-10-01T00:00:00.000Z' })
    const daily = model.tables.find(table => table.id === 'monitoring-daily')!
    expect(daily.rows[0]).toMatchObject({ point: 'P-01', cumulative: 1.8, source: expect.stringContaining('a'.repeat(64)) })
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    expect(await docx.file('word/document.xml')!.async('text')).toContain('监测日报与累计变化')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    expect(await xlsx.file('xl/workbook.xml')!.async('text')).toContain('监测日报与累计变化')
  })

  it('keeps numeric cells, Chinese table names, frozen headers and printing definitions in XLSX', async () => {
    const { model } = await fixture()
    const zip = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const workbook = await zip.file('xl/workbook.xml')!.async('text')
    expect(workbook).toContain('点位成果与精度')
    expect(workbook).toContain('网形与测段索引')
    expect(workbook).toContain('_xlnm.Print_Titles')
    expect(workbook).toContain('_xlnm.Print_Area')
    const sheets = await Promise.all(Object.keys(zip.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => zip.file(name)!.async('text')))
    const observationSheet = sheets.find(sheet => sheet.includes('观测号') && sheet.includes('<v>1.23456789</v>'))!
    expect(observationSheet).toContain('state="frozen"')
    expect(observationSheet).toContain('<v>1.23456789</v>')
    expect(observationSheet).toContain('orientation="landscape"')
    expect(sheets.some(sheet => sheet.includes('不可用'))).toBe(true)
    expect(observationSheet).not.toContain('<t>1.23456789</t>')
    expect(sheets.some(sheet => sheet.includes('签认状态') && sheet.includes('未签认'))).toBe(true)
  })

  it('prints all rows beyond one page with repeated headers and the bundled Chinese font', async () => {
    const { model } = await fixture()
    const table = model.tables.find(item => item.id.endsWith('-observations'))!
    const long: ProfessionalReportModel = { ...model, tables: [{ ...table, rows: Array.from({ length: 145 }, (_, index) => ({ ...table.rows[0], id: `观测-${String(index).padStart(3, '0')}`, source: `第 ${index + 1} 行` })) }] }
    const bytes = await makeProfessionalReportPdf(long)
    const read = await readReportPdf(bytes)
    expect(read.pageCount).toBeGreaterThan(2)
    expect(read.text).toContain('观测-000')
    expect(read.text).toContain('观测-144')
    expect(read.text).toContain('1.2345678900')
    expect(read.text.match(/观测号/g)!.length).toBeGreaterThan(2)
    expect(read.text).toContain('签认栏（空白 / 未签认）')
    expect(bytes.toString('latin1')).toContain('/FontFile2')
    expect(bytes.toString('latin1')).toContain('/ToUnicode')
  // PDF generation embeds and subsets the bundled Chinese font.  The full
  // KUN suite runs this integration test alongside many SQLite-backed tests
  // on shared CI runners, so allow the artifact generation to finish without
  // treating CPU contention as a hung test.
  }, 60000)

  it('binds both periods and projects stored segment differences with ordered observation sources', async () => {
    const { input, comparison, model } = await comparisonFixture()
    const before = JSON.stringify(input)
    const observed = model.tables.find(table => table.id === `${comparison.id}-segment-observed`)!
    const adjusted = model.tables.find(table => table.id === `${comparison.id}-segment-adjusted`)!
    expect(observed.rows[0]).toMatchObject({ id: 'BM-P', from: 'BM', to: 'P', reference: 1.003, current: 0.996, change: expect.closeTo(-7, 10), standards: '未评估' })
    expect(adjusted.rows[0]).toMatchObject({ reference: expect.closeTo(1.0015, 10), current: expect.closeTo(0.997, 10), change: expect.closeTo(-4.5, 10), standards: '未评估' })
    expect(observed.columns).toContainEqual(expect.objectContaining({ key: 'change', unit: 'mm', decimals: 4 }))
    expect(observed.note).toContain('本期减原测的测段高差变化，不代表测点绝对沉降')
    expect(model.comparisonBinding?.[0]).toMatchObject({ comparisonId: comparison.id, inputHash: comparison.inputHash,
      reference: { adjustmentId: comparison.referenceAdjustmentId, epoch: comparison.referenceEpoch, resultHash: comparison.referenceResultHash, projectionHash: comparison.referenceProjectionHash, sourceSha256: input.reviews[0]!.review.source.sha256 },
      current: { adjustmentId: comparison.currentAdjustmentId, epoch: comparison.currentEpoch, resultHash: comparison.currentResultHash, projectionHash: comparison.currentProjectionHash, sourceSha256: input.reviews[1]!.review.source.sha256 } })
    const members = model.tables.find(table => table.id === `${comparison.id}-segment-members`)!
    expect(members.rows).toMatchObject([{ period: '原测期', observationId: 'fwd', sourceRecordId: 'workwise-json-observation-1' }, { period: '本期', observationId: 'back', sourceRecordId: 'workwise-json-observation-2' }])
    const versions = model.tables.find(table => table.id === 'version-appendix')!
    expect(versions.rows).toContainEqual({ networkId: comparison.id, kind: '比较输入', hash: comparison.inputHash })
    expect(versions.rows).toContainEqual({ networkId: comparison.id, kind: '本期源文件', hash: input.reviews[1]!.review.source.sha256 })
    expect(JSON.stringify(input)).toBe(before)
    expect(() => buildProfessionalReportModel({ ...input, reviews: input.reviews.slice(1) })).toThrow('matching frozen')
    expect(() => buildProfessionalReportModel({ ...input, segmentComparisons: [{ ...comparison, currentProjectionHash: '0'.repeat(64) }] })).toThrow('matching frozen')
    expect(() => buildProfessionalReportModel({ ...input, segmentComparisons: [comparison, comparison] })).toThrow('duplicate')
    expect(() => buildProfessionalReportModel({ ...input, segmentComparisons: [{ ...comparison, segments: [{ ...comparison.segments[0]!, currentObservationIds: ['missing'] }] }] })).toThrow('not anchored')
  })

  it('exports the same signed differences, units and source bindings to DOCX, PDF and XLSX', async () => {
    const { model, comparison } = await comparisonFixture()
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const document = await docx.file('word/document.xml')!.async('text')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const workbook = await xlsx.file('xl/workbook.xml')!.async('text')
    const sheets = await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))
    const comparisonSheets = sheets.filter(sheet => sheet.includes('本期减原测 (mm)'))
    expect(comparisonSheets).toHaveLength(2)
    for (const [index, sheet] of comparisonSheets.entries()) {
      const segment = comparison.segments[0]!
      expect(sheet).toContain(`<v>${(index === 0 ? segment.observedChangeMetres : segment.adjustedChangeMetres) * 1000}</v>`)
      expect(sheet).toContain(`<v>${index === 0 ? segment.currentObservedMetres : segment.currentAdjustedMetres}</v>`)
      expect(sheet).toContain('未评估')
    }
    expect(workbook).toContain('测段观测高差比较')
    expect(workbook).toContain('测段平差高差比较')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    for (const text of ['测段观测高差比较', '测段平差高差比较', '本期减原测', '-7.0000', '-4.5000', 'fwd', 'back', ...model.sourceBinding.map(source => source.name!)]) {
      expect(document.replace(/<[^>]+>/g, '')).toContain(text)
      expect(pdf.text.replace(/\s+/g, '')).toContain(text.replace(/\s+/g, ''))
    }
    expect(pdf.text).toContain('规范符合性未评估')
    expect(pdf.text.replace(/\s+/g, '')).toContain('不代表测点绝对沉降')
    expect(document).toContain('<w:tc><w:p/></w:tc>')
  }, 20000)

  it('projects the monitoring daily report into the professional formats and version appendix', async () => {
    const sourceFileHash = 'b'.repeat(64)
    const monitoringReport: MonitoringProfessionalReportV1 = {
      schemaVersion: 1, projectId: 'monitoring-project', datasetId: 'monitoring-dataset', sourceFileHash,
      algorithmVersion: 'monitoring-analysis-v2', status: 'draft', generatedAt: '2026-09-11T02:00:00.000Z',
      rows: [{ schemaVersion: 1, projectId: 'monitoring-project', datasetId: 'monitoring-dataset', monitoringItem: '沉降', point: 'P-01',
        initialTimestamp: '2026-09-01T00:00:00Z', previousTimestamp: '2026-09-10T00:00:00Z', currentTimestamp: '2026-09-11T00:00:00Z',
        initialValue: 100, previousValue: 2, currentValue: 5, periodChange: 3, cumulativeChange: 5, ratePerDay: 3, unit: 'mm', threshold: 10,
        thresholdStatus: 'normal', continuity: 'continuous', sourceRows: [2, 3], sourceFileHash }]
    }
    const model = buildProfessionalReportModel({ project: { id: 'monitoring-project', name: '监测日报验收', monitoringType: 'deformation', workspace: '/tmp/professional-report' }, reviews: [], monitoringReport })
    expect(model.monitoringReport).toEqual(monitoringReport)
    expect(model.tables.find(table => table.id === 'monitoring-daily')?.rows[0]).toMatchObject({ item: '沉降', point: 'P-01', current: 5, periodChange: 3, unit: 'mm' })
    expect(model.tables.find(table => table.id === 'version-appendix')?.rows).toContainEqual({ networkId: 'monitoring-dataset', kind: '监测数据集源文件', hash: sourceFileHash })
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    expect(await docx.file('word/document.xml')!.async('text')).toContain('监测日报与累计变化')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const workbook = await xlsx.file('xl/workbook.xml')!.async('text')
    expect(workbook).toContain('监测日报与累计变化')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    expect(pdf.text.replace(/\s+/g, '')).toContain('监测日报与累计变化')
    expect(pdf.text).not.toContain(sourceFileHash)
    expect(model.monitoringReport!.sourceFileHash).toBe(sourceFileHash)
  }, 20000)

  it('retains conflicting period units in all professional formats without publishing cross-unit conclusions', async () => {
    const project: RailwiseProjectV1 = { schemaVersion: 1, id: 'unit-conflict', name: '混合单位待审查', taskType: 'deformation', monitoringType: 'deformation', unit: 'mm', signConvention: 'positive', thresholds: { default: 10 }, reportPeriod: {}, workspace: '/tmp/unit-conflict', revision: 1, createdAt: '2026-10-01', updatedAt: '2026-10-01' }
    const observations: MonitoringObservationV1[] = ['mm', 'm', 'mm'].map((unit, index) => ({ schemaVersion: 1, id: `unit-${index}`, projectId: project.id, datasetId: 'dataset-unit', monitoringItem: '沉降', point: 'P-01', timestamp: `2026-09-0${index + 1}`, value: [2, 5, 7][index]!, unit, sourceRow: index + 2, sourceFields: {} }))
    const monitoringReport = buildMonitoringProfessionalReport({ project, dataset: { schemaVersion: 1, id: 'dataset-unit', projectId: project.id, sourceFileName: 'mixed.csv', sourceFileHash: 'd'.repeat(64), fieldMapping: {}, unknownColumns: [], rowCount: 3, columnCount: 5, observationCount: 3, timeRange: { start: '2026-09-01', end: '2026-09-03' }, status: 'imported', revision: 1, createdAt: '2026-10-01', updatedAt: '2026-10-01', observations }, generatedAt: '2026-10-01' })
    const model = buildProfessionalReportModel({ project, reviews: [], monitoringReport })
    expect(model.tables.find(table => table.id === 'monitoring-daily')?.rows[0]).toMatchObject({ initial: undefined, previous: undefined, current: 7, periodChange: undefined, cumulative: undefined, rate: undefined, threshold: undefined, status: '待确认', projectUnit: 'mm', unitAlignment: '来源单位与项目单位不一致', unitStatus: '冲突', unitConflictUnits: 'm / mm' })
    expect(model.tables.find(table => table.id === 'monitoring-unit-conflicts')?.rows).toMatchObject([{ period: '初始期', value: 2, unit: 'mm', source: 2 }, { period: '上期', value: 5, unit: 'm', source: 3 }, { period: '本期', value: 7, unit: 'mm', source: 4 }])
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const document = await docx.file('word/document.xml')!.async('text')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const sheets = await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))
    const conflictSheet = sheets.find(sheet => sheet.includes('原始值') && sheet.includes('原始单位'))!
    expect(conflictSheet).toContain('<v>5</v>')
    expect(conflictSheet).toContain('>m</t>')
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    for (const text of ['监测单位冲突原始期次', '冲突', '待确认', '原始单位']) {
      expect(document.replace(/<[^>]+>/g, '')).toContain(text)
      expect(pdf.text.replace(/\s+/g, '')).toContain(text)
    }
  }, 20000)

  it('projects frozen multi-epoch deformation points, pairs and evidence hashes', async () => {
    const { review } = await fixture()
    const deformation = {
      schemaVersion: 1 as const,
      id: 'deformation-report-001', projectId: 'professional-report', referenceAdjustmentId: 'adjustment-reference', currentAdjustmentId: 'adjustment-current',
      adjustmentIds: ['adjustment-reference', 'adjustment-current'], referenceEpoch: '2026-09-01T00:00:00.000Z', currentEpoch: '2026-09-11T00:00:00.000Z', durationDays: 10,
      epochs: [
        { adjustmentId: 'adjustment-reference', resultId: 'result-reference', networkId: 'network-reference', observationEpoch: '2026-09-01T00:00:00.000Z', inputHash: 'input-reference', resultHash: 'result-reference-hash' },
        { adjustmentId: 'adjustment-current', resultId: 'result-current', networkId: 'network-current', observationEpoch: '2026-09-11T00:00:00.000Z', inputHash: 'input-current', resultHash: 'result-current-hash' }
      ],
      points: [{ pointId: 'P01', dX: 0.001, dY: -0.002, dH: -0.003, settlement: 0.003, horizontalDisplacement: Math.sqrt(0.000005), spatialDisplacement: Math.sqrt(0.000014), rates: { dXPerDay: 0.0001, dYPerDay: -0.0002, dHPerDay: -0.0003, settlementPerDay: 0.0003, horizontalPerDay: Math.sqrt(0.000005) / 10, spatialPerDay: Math.sqrt(0.000014) / 10 }, trend: 'settling' as const, combinedStandardError: 0.0005, standardizedDisplacement: 7, significant: true, unit: 'm' as const, rateUnit: 'm/day' as const }],
      pairs: [
        { id: 'convergence-001', firstPointId: 'P01', secondPointId: 'P02', kind: 'convergence' as const, distanceMode: 'horizontal' as const, referenceDistance: 10, currentDistance: 9.999, convergence: 0.001, convergenceRatePerDay: 0.0001, linearUnit: 'm' as const, rateUnit: 'm/day' as const, tiltUnit: 'ratio' as const },
        { id: 'tilt-001', firstPointId: 'P01', secondPointId: 'P02', kind: 'tilt' as const, distanceMode: 'horizontal' as const, baselineM: 20, differentialSettlement: 0.002, tilt: 0.0001, linearUnit: 'm' as const, rateUnit: 'm/day' as const, tiltUnit: 'ratio' as const }
      ],
      stabilityRateMPerDay: 0.00001, inputHash: 'deformation-input-hash', algorithmVersion: 'workwise-survey-deformation-1', createdAt: '2026-09-11T01:00:00.000Z'
    }
    const input = { project: { name: '变形专业成果验收', monitoringType: 'leveling-network', workspace: '/tmp/professional-report' }, reviews: [{ review }], deformations: [deformation], generatedAt: '2026-09-11T02:00:00.000Z' }
    const model = buildProfessionalReportModel(input)
    const epochs = model.tables.find(table => table.id === 'deformation-report-001-deformation-epochs')!
    const points = model.tables.find(table => table.id === 'deformation-report-001-deformation-points')!
    const pairs = model.tables.find(table => table.id === 'deformation-report-001-deformation-pairs')!
    expect(epochs.rows).toMatchObject([{ period: '原测期', inputHash: 'input-reference', resultHash: 'result-reference-hash' }, { period: '本期', inputHash: 'input-current', resultHash: 'result-current-hash' }])
    expect(points.rows[0]).toMatchObject({ pointId: 'P01', settlement: 3, horizontalDisplacement: expect.closeTo(Math.sqrt(5), 8), spatialDisplacement: expect.closeTo(Math.sqrt(14), 8), settlementPerDay: 0.3, trend: '沉降', significant: '显著' })
    expect(pairs.rows).toEqual(expect.arrayContaining([expect.objectContaining({ pairId: 'convergence-001', kind: '收敛', referenceDistance: 10, currentDistance: 9.999, convergence: 1, convergenceRatePerDay: 0.1 }), expect.objectContaining({ pairId: 'tilt-001', kind: '倾斜', baselineM: 20, differentialSettlement: 2, tilt: 0.0001 })]))
    const versions = model.tables.find(table => table.id === 'version-appendix')!
    expect(versions.rows).toContainEqual({ networkId: deformation.id, kind: '变形比较输入', hash: deformation.inputHash })
    expect(versions.rows).toContainEqual({ networkId: deformation.id, kind: '变形本期结果', hash: 'result-current-hash' })
    const before = JSON.stringify(model.tables)
    deformation.points[0]!.settlement = 99
    expect(JSON.stringify(model.tables)).toBe(before)
    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    expect(await docx.file('word/document.xml')!.async('text')).toContain('点位变形成果')
    const xlsx = await JSZip.loadAsync(await makeProfessionalXlsx(model))
    const sheets = await Promise.all(Object.keys(xlsx.files).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(name => xlsx.file(name)!.async('text')))
    expect(sheets.some(sheet => sheet.includes('沉降 (mm)') && sheet.includes('3'))).toBe(true)
    const pdf = await readReportPdf(await makeProfessionalReportPdf(model))
    expect(pdf.text.replace(/\s+/g, '')).toContain('点位变形成果')
    expect(pdf.text).toContain('本期')
    expect(pdf.text).not.toContain('result-current-hash')
  }, 20000)

  it('embeds monitoring deformation trend chart PNGs inside both DOCX and PDF deliverables', async () => {
    const observations = [
      { schemaVersion: 1 as const, id: 'obs-1', projectId: 'mon-1', datasetId: 'ds-1', monitoringItem: '地表沉降', point: 'DB01', timestamp: '2026-10-01', value: -1.2, unit: 'mm', cumulative: -1.2, sourceRow: 2, sourceFields: {} },
      { schemaVersion: 1 as const, id: 'obs-2', projectId: 'mon-1', datasetId: 'ds-1', monitoringItem: '地表沉降', point: 'DB01', timestamp: '2026-10-05', value: -2.8, unit: 'mm', cumulative: -2.8, sourceRow: 3, sourceFields: {} },
      { schemaVersion: 1 as const, id: 'obs-3', projectId: 'mon-1', datasetId: 'ds-1', monitoringItem: '地表沉降', point: 'DB01', timestamp: '2026-10-10', value: -4.6, unit: 'mm', cumulative: -4.6, sourceRow: 4, sourceFields: {} }
    ]
    const model = buildProfessionalReportModel({
      project: { id: 'mon-1', name: '地铁盾构监测', monitoringType: 'deformation', workspace: '/tmp/mon-trend' },
      reviews: [],
      monitoringObservations: observations,
      monitoringThresholds: { alarm: 10 },
      generatedAt: '2026-10-10T08:00:00.000Z'
    })
    expect(model.monitoringTrendSeries).toHaveLength(1)
    expect(model.monitoringTrendSeries![0]!.series[0]!.samples).toHaveLength(3)

    const docx = await JSZip.loadAsync(await makeProfessionalDocx(model))
    const pngFile = docx.file('word/media/monitoring_trend_1.png')
    expect(pngFile).toBeTruthy()
    const pngBytes = await pngFile!.async('nodebuffer')
    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(await docx.file('word/document.xml')!.async('text')).toContain('rIdTrend1')
    expect(await docx.file('[Content_Types].xml')!.async('text')).toContain('image/png')

    const pdfBytes = await makeProfessionalReportPdf(model)
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    const pdfParsed = await readReportPdf(pdfBytes)
    expect(pdfParsed.text.replace(/\s+/g, '')).toContain('监测变形时程趋势图')
  }, 20000)

  it('parses Markdown review notes into real OOXML headings, bold runs, bullets and tables without dumping raw # or **', async () => {
    const { model } = await fixture()
    const markdownNote = [
      '---',
      'title: internal-meta',
      '---',
      '# 复核总评',
      '## 限差核查',
      '本次 **闭合差** 满足设计限差要求。',
      '- 复核项 A：**通过**',
      '- 复核项 B：持续跟踪',
      '',
      '| 检查项 | 复核结论 |',
      '| --- | --- |',
      '| 闭合差 | 合格 |'
    ].join('\n')
    const docx = await JSZip.loadAsync(await makeProfessionalDocx({ ...model, notes: [...model.notes, markdownNote] }))
    const docXml = await docx.file('word/document.xml')!.async('text')
    const stylesXml = await docx.file('word/styles.xml')!.async('text')

    expect(stylesXml).toContain('w:styleId="Heading2"')
    expect(stylesXml).toContain('w:styleId="Heading3"')
    expect(docXml).toContain('<w:pStyle w:val="Heading1"/>')
    expect(docXml).toContain('<w:pStyle w:val="Heading2"/>')
    expect(docXml).toContain('<w:b/>')
    expect(docXml).toContain('复核总评')
    expect(docXml).toContain('检查项')
    expect(docXml).toContain('• 复核项 A：')
    expect(docXml).not.toContain('说明：# 复核总评')
    expect(docXml).not.toContain('**闭合差**')
    expect(docXml).not.toContain('internal-meta')
  })
})
