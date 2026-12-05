import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it, vi } from 'vitest'
import { EngineeringService } from './engineering-service.js'
import { EngineeringContextService } from './engineering-context-service.js'
import { EngineeringAiOrchestrator } from './engineering-ai-orchestrator.js'
import { EngineeringAiRepository } from './engineering-ai-repository.js'
import { SurveyService } from './survey-service.js'
import { SurveyTabularMappingV1 } from '../contracts/survey-tabular.js'
import { buildEngineeringConversationTools } from '../adapters/tool/engineering-conversation-tools.js'

async function buildRealFieldXlsx(): Promise<Buffer> {
  const zip = new JSZip()
  const sharedStrings = [
    '宁波市轨道交通3号线保护区第三方监测日报表', // 0
    '工程名称：某基坑邻近盾构区间  仪器：Leica DNA03', // 1
    '测点编号', // 2
    '监测项目', // 3
    '测量日期', // 4
    '本次变化量(mm)', // 5
    '累计沉降(mm)', // 6
    '道床沉降', // 7
    'DB-01', // 8
    'DB-02', // 9
    '制表：张三   复核：李四' // 10
  ]
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
      ${sharedStrings.map(s => `<si><t>${s}</t></si>`).join('')}
    </sst>`)
  // Style 0 = general, Style 1 = built-in date format numFmtId=14 (yyyy-mm-dd)
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <cellXfs count="2">
        <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
        <xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
      </cellXfs>
    </styleSheet>`)
  // 46354 = 2026-11-28, 46355 = 2026-11-29 in Excel 1900 serial system (25569 + days since 1970-01-01)
  const serialDay1 = Math.round(Date.parse('2026-11-28T00:00:00Z') / 86_400_000) + 25569
  const serialDay2 = Math.round(Date.parse('2026-11-29T00:00:00Z') / 86_400_000) + 25569
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c></row>
        <row r="2"><c r="A2" t="s"><v>1</v></c></row>
        <row r="3">
          <c r="A3" t="s"><v>2</v></c>
          <c r="B3" t="s"><v>3</v></c>
          <c r="C3" t="s"><v>4</v></c>
          <c r="D3" t="s"><v>5</v></c>
          <c r="E3" t="s"><v>6</v></c>
        </row>
        <row r="4">
          <c r="A4" t="s"><v>8</v></c>
          <c r="B4" t="s"><v>7</v></c>
          <c r="C4" s="1"><v>${serialDay1}</v></c>
          <c r="D4"><v>-0.8</v></c>
          <c r="E4"><v>-3.2</v></c>
        </row>
        <row r="5">
          <c r="A5" t="s"><v>8</v></c>
          <c r="B5" t="s"><v>7</v></c>
          <c r="C5" s="1"><v>${serialDay2}</v></c>
          <c r="D5"><v>-1.4</v></c>
          <c r="E5"><v>-4.6</v></c>
        </row>
        <row r="6">
          <c r="A6" t="s"><v>9</v></c>
          <c r="B6" t="s"><v>7</v></c>
          <c r="C6" s="1"><v>${serialDay2}</v></c>
          <c r="D6"><v>-0.5</v></c>
          <c r="E6"><v>-1.5</v></c>
        </row>
        <row r="7"><c r="F7" t="s"><v>10</v></c></row>
      </sheetData>
    </worksheet>`)
  return await zip.generateAsync({ type: 'nodebuffer' })
}

describe('Engineering 内业 overhaul capabilities', () => {
  it('parses real-world Excel sheets with banner rows, OOXML serial dates, parenthesized units, and passes replay audit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-neiye-xlsx-'))
    const service = new EngineeringService({ rootDir: join(root, 'runtime') })
    try {
      const project = service.createProject({
        name: '宁波3号线基坑监测',
        taskType: 'deformation',
        monitoringType: 'deformation',
        unit: 'mm',
        thresholds: { default: 10 },
        workspace: root,
        expectedRevision: 0,
        idempotencyKey: 'neiye-xlsx-project'
      })
      const xlsxBytes = await buildRealFieldXlsx()
      const imported = await service.importDataset({
        projectId: project.id,
        name: '2026-11-29监测日报.xlsx',
        dataBase64: xlsxBytes.toString('base64'),
        expectedRevision: project.revision,
        idempotencyKey: 'neiye-xlsx-import'
      })
      const validated = service.validateDataset({
        datasetId: imported.id,
        expectedRevision: imported.revision,
        idempotencyKey: 'neiye-xlsx-validate'
      })
      expect(validated.observationCount).toBe(3)
      expect(validated.findings.filter(f => f.severity === 'blocking')).toEqual([])
      expect(validated.timeRange).toEqual({ start: '2026-11-28', end: '2026-11-29' })

      const analysis = service.createAnalysis({
        projectId: project.id,
        datasetId: validated.id,
        expectedRevision: validated.revision,
        idempotencyKey: 'neiye-xlsx-analysis'
      })
      const db01 = analysis.results.find(r => r.point === 'DB-01')
      expect(db01).toMatchObject({
        unit: 'mm',
        unitStatus: 'aligned',
        thresholdStatus: 'normal'
      })
      expect(db01?.cumulativeChange).toBeCloseTo(-1.4, 12)

      const finalized = await service.finalize({
        projectId: project.id,
        datasetId: validated.id,
        analysisId: analysis.id,
        acknowledgeWarnings: true,
        expectedRevision: validated.revision,
        idempotencyKey: 'neiye-xlsx-finalize'
      })
      const replay = await service.replayMonitoringDeliverable(project.id, finalized.id)
      expect(replay.status).toBe('passed')
    } finally {
      service.close()
    }
  })

  it('remaps custom monitoring columns and syncs project unit without re-uploading bytes, plus archives and deletes projects cleanly', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-neiye-remap-'))
    const service = new EngineeringService({ rootDir: join(root, 'runtime') })
    try {
      // Simulate legacy project created with unit: 'm'
      const project = service.createProject({
        name: '自定义列名测试',
        unit: 'm',
        thresholds: { default: 10 },
        workspace: root,
        expectedRevision: 0,
        idempotencyKey: 'neiye-remap-project'
      })
      const csv = '桩号编号,巡测日,竖向偏移(mm)\nJC-01,2026/11/01,-1.2\nJC-01,2026/11/02,-2.4'
      const imported = await service.importDataset({
        projectId: project.id,
        name: 'custom.csv',
        dataBase64: Buffer.from(csv, 'utf8').toString('base64'),
        expectedRevision: project.revision,
        idempotencyKey: 'neiye-remap-import'
      })
      expect(imported.observationCount).toBe(0)

      const remapped = await service.remapDataset({
        datasetId: imported.id,
        fieldMapping: { point: '桩号编号', timestamp: '巡测日', value: '竖向偏移(mm)' },
        syncProjectUnit: true,
        expectedRevision: imported.revision,
        idempotencyKey: 'neiye-remap-apply'
      })
      expect(remapped.project.unit).toBe('mm')
      expect(remapped.dataset.status).toBe('validated')
      expect(remapped.dataset.observationCount).toBe(2)
      expect(remapped.dataset.findings.filter(f => f.severity === 'blocking')).toEqual([])

      const archived = service.updateProject(project.id, {
        archived: true,
        expectedRevision: remapped.project.revision,
        idempotencyKey: 'neiye-project-archive'
      })
      expect(archived.archived).toBe(true)

      const deleted = service.deleteProject(project.id, {
        expectedRevision: archived.revision,
        idempotencyKey: 'neiye-project-delete'
      })
      expect(deleted).toEqual({ deleted: true, id: project.id })
      expect(service.listProjects()).toEqual([])
    } finally {
      service.close()
    }
  })

  it('allows leveling tabular mapping without a planar coordinate system and redeclares datum/known points from server bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-neiye-leveling-'))
    const engineering = new EngineeringService({ rootDir: join(root, 'runtime') })
    const survey = new SurveyService({ rootDir: join(root, 'runtime'), getProject: (id) => engineering.getProject(id) })
    try {
      const project = engineering.createProject({
        name: '水准联测',
        taskType: 'leveling-network',
        unit: 'm',
        workspace: root,
        expectedRevision: 0,
        idempotencyKey: 'neiye-level-proj'
      })
      const csvBytes = Buffer.from('from,to,dh,len\nBM01,P01,1.250,0.5\nP01,BM01,-1.249,0.5\n', 'utf8')
      const probe = await survey.probeTabular({ name: 'level.csv', dataBase64: csvBytes.toString('base64') })
      const mapping = SurveyTabularMappingV1.parse({
        schemaVersion: 'survey-tabular-mapping/v1',
        mappingId: 'leveling-no-coord',
        revision: 0,
        sourceSha256: probe.sourceSha256,
        tableId: probe.tables[0]!.id,
        headerRow: 1,
        delimiter: ',',
        networkType: 'leveling',
        observationType: 'height-difference',
        bindings: [
          { field: 'from', columnIndex: 0 },
          { field: 'to', columnIndex: 1 },
          { field: 'value', columnIndex: 2 },
          { field: 'routeLength', columnIndex: 3 }
        ],
        linearUnit: 'm',
        angularUnit: 'degree-decimal',
        routeLengthUnit: 'km',
        coordinateSystem: '',
        verticalDatum: '1985国家高程基准',
        knownPoints: [{ id: 'BM01', height: 12.0 }],
        confirmed: true
      })
      const imported = await survey.importNetwork({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'neiye-level-import',
        name: 'level.csv',
        dataBase64: csvBytes.toString('base64'),
        networkType: 'leveling',
        tabularMapping: mapping
      })
      const redeclared = await survey.redeclareNetwork({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'neiye-level-redeclare',
        sourceNetworkId: imported.id,
        sourceNetworkRevision: imported.revision,
        sourceSha256: imported.sourceFile!.sha256,
        networkType: 'leveling',
        knownPoints: [{ id: 'BM01', height: 15.5 }],
        referenceDeclaration: { verticalDatum: '吴淞高程基准' }
      })
      expect(redeclared.qualityStatus).toBe('validated')
      expect(redeclared.verticalDatum).toBe('吴淞高程基准')
      expect(redeclared.knownPoints[0]?.height).toBe(15.5)
    } finally {
      survey.close()
      engineering.close()
    }
  })

  it('unlocks specialist skill and workspace authoring tools in consultation turns while keeping plan execution locked', async () => {
    const orchestrator = new EngineeringAiOrchestrator({
      context: {} as never,
      repository: { planForTurn: () => null } as never,
      threadStore: { get: vi.fn(async () => ({ domain: 'engineering', projectId: 'proj-1', turns: [] })) } as never,
      turns: {} as never,
      runTurn: vi.fn()
    })
    const policy = await orchestrator.conversationPolicy('thread-1', 'proj-1', 'turn-1')
    expect(policy.allowedToolNames).toContain('read_skill_resource')
    expect(policy.allowedToolNames).toContain('export_document')
    expect(policy.allowedToolNames).toContain('ppt_master_export')
    expect(policy.allowedToolNames).toContain('ppt_master_env')
    expect(policy.allowedToolNames).toContain('monitoring_remap_and_configure')
    expect(policy.allowedToolNames).toContain('engineering_finalize_deliverable')
    expect(policy.allowedToolNames).toContain('engineering_run_special_analysis')
    expect(policy.allowedToolNames).not.toContain('ppt_master')
    expect(policy.allowedToolNames).not.toContain('survey_network_reimport')
    expect(policy.allowedToolNames).not.toContain('survey_calculator')
  })

  it('persists HSR special analysis runs in SQLite and executes monitoring_remap_and_configure + engineering_finalize_deliverable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-m1-closure-'))
    const service = new EngineeringService({ rootDir: join(root, 'runtime') })
    try {
      const project = service.createProject({
        name: '专项核算与闭环交付',
        unit: 'm',
        workspace: root,
        expectedRevision: 0,
        idempotencyKey: 'm1-closure-proj'
      })
      const csv = [
        '测点编号,观测日期,初测值,实测值(mm),单次变化(mm),累计变化(mm)',
        'DB01,2026-10-01,100.0,-1.0,-1.0,-1.0',
        'DB01,2026-10-05,100.0,-2.5,-1.5,-2.5',
        'DB01,2026-10-10,100.0,-4.2,-1.7,-4.2'
      ].join('\n')
      const imported = await service.importDataset({
        projectId: project.id,
        name: 'monitor.csv',
        dataBase64: Buffer.from(csv, 'utf8').toString('base64'),
        expectedRevision: project.revision,
        idempotencyKey: 'm1-closure-import'
      })

      const threadStore = {
        get: async () => ({ id: 'th-1', domain: 'engineering', projectId: project.id, workspace: root })
      }
      const provider = buildEngineeringConversationTools(
        threadStore as never,
        () => { throw new Error('unused') },
        undefined,
        undefined,
        service
      )
      const remapTool = provider.tools.find((t) => t.name === 'monitoring_remap_and_configure')!
      const finalizeTool = provider.tools.find((t) => t.name === 'engineering_finalize_deliverable')!
      expect(remapTool).toBeTruthy()
      expect(finalizeTool).toBeTruthy()

      const ctx = {
        threadId: 'th-1',
        turnId: 'turn-1',
        workspace: root,
        signal: new AbortController().signal,
        emit: () => undefined
      } as never

      const remapRes = await remapTool.execute(
        {
          datasetId: imported.id,
          expectedRevision: imported.revision,
          fieldMapping: {
            point: '测点编号',
            timestamp: '观测日期',
            value: '实测值(mm)',
            periodDelta: '单次变化(mm)',
            initialValue: '初测值',
            cumulative: '累计变化(mm)'
          },
          syncProjectUnit: true,
          thresholds: { default: 10 },
          runAnalysis: true
        },
        ctx
      )
      const remapOut = remapRes.output as Record<string, unknown>
      expect(remapOut.projectUnit).toBe('mm')
      expect(remapOut.observationCount).toBe(3)
      expect((remapOut.analysisSummary as Record<string, unknown>).pointCount).toBe(1)

      const finRes = await finalizeTool.execute({}, ctx)
      const finOut = finRes.output as { status: string; reviewRequired: boolean; files: Array<{ path: string; sha256: string }> }
      expect(finOut.status).toBe('draft')
      expect(finOut.reviewRequired).toBe(true)
      expect(finOut.files.some((f) => f.path.endsWith('report.docx'))).toBe(true)
      expect(finOut.files.some((f) => f.path.endsWith('report.pdf'))).toBe(true)

      const specialRes = service.runHsrSpecialAnalysis(project.id, { mode: 'settlement' })
      expect(typeof specialRes.runId).toBe('string')
      const history = service.listHsrSpecialAnalysisRuns(project.id, 'settlement')
      expect(history.runs).toHaveLength(1)
      expect(history.runs[0]!.id).toBe(specialRes.runId)
    } finally {
      service.close()
    }
  })
})
