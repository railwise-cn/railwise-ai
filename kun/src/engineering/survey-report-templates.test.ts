import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { SurveyService } from './survey-service.js'
import { renderCpiiiNetworkPng } from './survey-network-png.js'
import {
  evaluateCoordinateComparison,
  parseReferenceCoordinatesText
} from './survey-report-templates.js'
import { solveRigorousPlaneNetwork } from './survey-geodetic-engine.js'

function buildSyntheticCpiiiNetwork(pairCount = 7) {
  // Construct an authentic railway CPIII corridor:
  // Pairs spaced every 60m along X, left/up rail at Y=+2.2m (s7g01..), right/down rail at Y=-2.2m (x7g01..)
  // Free stations along Y=0 every 60m sighting 4 pairs (8 CPIII points) -> interior points receive 4 rays!
  const truePts = new Map<string, { x: number; y: number; h: number }>()
  for (let i = 1; i <= pairCount; i += 1) {
    const tag = String(i).padStart(2, '0')
    const x = (i - 1) * 60
    truePts.set(`s7g${tag}`, { x, y: 2.2, h: 15 + i * 0.05 })
    truePts.set(`x7g${tag}`, { x, y: -2.2, h: 15 + i * 0.05 })
  }

  const stations: Array<{ id: string; x: number; y: number }> = []
  for (let s = 1; s <= pairCount - 2; s += 1) {
    stations.push({ id: `ST${String(s).padStart(2, '0')}`, x: s * 60 + 30, y: 0 })
  }

  const planeObservations: Array<{
    id: string
    type: 'direction' | 'distance'
    station: string
    target: string
    value: number
  }> = []
  let obsIdx = 0
  for (let sIdx = 0; sIdx < stations.length; sIdx += 1) {
    const st = stations[sIdx]!
    const targetPairs = [sIdx + 1, sIdx + 2, sIdx + 3, sIdx + 4].filter((p) => p >= 1 && p <= pairCount)
    const sightedIds = targetPairs.flatMap((p) => {
      const tag = String(p).padStart(2, '0')
      return [`s7g${tag}`, `x7g${tag}`]
    })
    const zeroPt = truePts.get(sightedIds[0]!)!
    const zeroAz = Math.atan2(zeroPt.y - st.y, zeroPt.x - st.x)
    for (const tid of sightedIds) {
      const tp = truePts.get(tid)!
      const az = Math.atan2(tp.y - st.y, tp.x - st.x)
      const dirRad = ((az - zeroAz) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
      const dist = Math.hypot(tp.x - st.x, tp.y - st.y)
      obsIdx += 1
      planeObservations.push({ id: `dir-${obsIdx}`, type: 'direction', station: st.id, target: tid, value: dirRad })
      obsIdx += 1
      planeObservations.push({ id: `dis-${obsIdx}`, type: 'distance', station: st.id, target: tid, value: dist })
    }
  }

  return { truePts, stations, planeObservations }
}

describe('Standard Railway CPIII Network PNG & Dual-Stage / Dual-Role Report Engine', () => {
  const tempDirs: string[] = []
  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('parses railway .cor, .our, and CSV reference coordinate files and merges planar + height by point ID', () => {
    const corAndOur = [
      '3',
      '1  s7g01  345000.0000  512002.2000  0.35  0.32  0.47',
      '2  x7g01  345000.0000  511997.8000  0.36  0.31  0.48',
      '1,s7g01,15.0500,0.42',
      '2,x7g01,15.0510,0.40',
      's7g02,345060.0000,512002.2000,15.1000'
    ].join('\n')

    const parsed = parseReferenceCoordinatesText(corAndOur)
    expect(parsed).toHaveLength(3)
    const p1 = parsed.find((p) => p.id === 's7g01')!
    expect(p1).toMatchObject({ x: 345000, y: 512002.2, height: 15.05 })
    const p3 = parsed.find((p) => p.id === 's7g02')!
    expect(p3).toMatchObject({ x: 345060, y: 512002.2, height: 15.1 })
  })

  it('renders a valid standard CPIII multi-station Bian-Jiao PNG diagram and audits >=3 observation rays per interior point', () => {
    const { truePts, stations, planeObservations } = buildSyntheticCpiiiNetwork(8)
    const points = [
      ...[...truePts.entries()].map(([id, c]) => ({
        id,
        role: (id === 's7g01' || id === 'x7g08' ? 'known' : 'unknown') as 'known' | 'unknown',
        x: c.x,
        y: c.y
      })),
      ...stations.map((s) => ({ id: s.id, role: 'station' as const, x: s.x, y: s.y }))
    ]
    const edges = planeObservations.map((o) => ({ from: o.station, to: o.target }))

    const rendered = renderCpiiiNetworkPng({ points, edges })
    expect(rendered.isFreeStationCpiii).toBe(true)
    expect(rendered.stationCount).toBe(stations.length)
    // Pairs 3..6 (8 interior CPIII points) receive 3-4 rays!
    expect(rendered.qualifiedMin3RayCount).toBeGreaterThanOrEqual(8)
    expect(rendered.meanRayCount).toBeGreaterThan(2.5)
    // Valid PNG magic header
    expect(rendered.pngBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
  })

  it('computes pointwise and adjacent relative discrepancies for re-measurement stability checks', () => {
    const { truePts, planeObservations } = buildSyntheticCpiiiNetwork(6)
    const knownPoints = [
      { id: 's7g01', x: 0, y: 2.2 },
      { id: 'x7g06', x: 300, y: -2.2 }
    ]
    const planeSol = solveRigorousPlaneNetwork({
      knownPoints,
      observations: planeObservations,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      enableHvce: true,
      enableRobustIgg3: false
    })

    // Simulate previous epoch where s7g03 settled/shifted laterally by +5.2mm (> 4mm limit and > 2mm adjacent relative limit)
    const refPts = [...truePts.entries()].map(([id, c]) => ({
      id,
      x: c.x,
      y: id === 's7g03' ? c.y - 0.0052 : c.y
    }))

    const cmp = evaluateCoordinateComparison({
      referencePoints: refPts,
      planeSolution: planeSol,
      mode: 're-measurement',
      tolerancePreset: 'cpiii-tb10601'
    })
    expect(cmp).not.toBeNull()
    expect(cmp!.passed).toBe(false)
    expect(cmp!.exceededPointCount).toBe(1)
    expect(cmp!.exceededAdjacentCount).toBeGreaterThanOrEqual(1)
    expect(cmp!.maxAbsDyMm).toBeCloseTo(5.2, 1)
  })

  it('generates structured OOXML .docx (with embedded PNG & Word tables) across 建网/复测 × 测量单位/评估单位 modes', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'rw-survey-reports-'))
    const workspaceDir = mkdtempSync(join(tmpdir(), 'rw-survey-ws-'))
    tempDirs.push(rootDir, workspaceDir)

    const projects = new Map([
      [
        'proj-cpiii',
        { id: 'proj-cpiii', name: '沪宁段CPIII一工区', workspace: workspaceDir, revision: 1 }
      ]
    ])
    const service = new SurveyService({
      rootDir,
      getProject: (id) => projects.get(id) ?? null
    })

    const { truePts, planeObservations } = buildSyntheticCpiiiNetwork(6)

    // 1. Minimum-constraint initial build without external known points -> honest verdict MUST be '待复核'
    const runPending = await service.configureControlPackage({
      projectId: 'proj-cpiii',
      expectedRevision: 0,
      idempotencyKey: 'cfg-step-1-pending',
      datumMode: 'assumed-minimal',
      manualPlaneObservations: planeObservations,
      reportProfile: {
        surveyStage: 'initial-build',
        reportRole: 'assessment-unit',
        projectTitle: '新建高速铁路X线',
        assessmentUnitName: '铁路设计院航测遥感院'
      },
      autoAdjust: true
    })
    expect(runPending.package.reportVerdict?.verdict).toBe('待复核')
    expect(runPending.package.reportVerdict?.reportTitle).toBe('轨道控制网初测第三方独立评估报告')

    // 2. Supply >=2 fixed external known points -> initial build passes -> '合格' or '条件通过' (due to synthetic end-transition <3 ray points)
    const knownPoints = [
      { id: 's7g01', x: 0, y: 2.2 },
      { id: 'x7g01', x: 0, y: -2.2 },
      { id: 's7g06', x: 300, y: 2.2 },
      { id: 'x7g06', x: 300, y: -2.2 }
    ]
    const corSubmission = [
      String(truePts.size),
      ...[...truePts.entries()].map(([id, c], i) => `${i + 1} ${id} ${c.x.toFixed(4)} ${c.y.toFixed(4)} 0.2 0.2 0.3`)
    ].join('\n')

    const runAssess = await service.configureControlPackage({
      projectId: 'proj-cpiii',
      expectedRevision: 0,
      idempotencyKey: 'cfg-step-2-assess',
      datumMode: 'known-points',
      planeDatumMode: 'fixed',
      knownPoints,
      manualPlaneObservations: planeObservations,
      reportProfile: {
        surveyStage: 'initial-build',
        reportRole: 'assessment-unit',
        projectTitle: '新建高速铁路X线',
        surveyUnitName: '中铁某局精测队',
        assessmentUnitName: '铁路设计院第三方评估中心'
      },
      referenceComparisonText: corSubmission,
      autoAdjust: true
    })

    expect(runAssess.package.comparisonSummary?.mode).toBe('assessment-check')
    expect(runAssess.package.comparisonSummary?.passed).toBe(true)

    const assessDocxEntry = runAssess.package.archiveFiles.find((f) =>
      f.fileName.includes('轨道控制网初测第三方独立评估报告.docx')
    )
    expect(assessDocxEntry).toBeTruthy()
    const zip = await JSZip.loadAsync(readFileSync(join(workspaceDir, assessDocxEntry!.relativePath)))
    expect(zip.file('word/media/network_diagram.png')).toBeTruthy()
    const docXml = await zip.file('word/document.xml')!.async('string')
    expect(docXml).toContain('<w:tbl>')
    expect(docXml).toContain('<w:tblHeader/>')
    expect(docXml).toContain('轨道控制网初测第三方独立评估报告')
    expect(docXml).toContain('责任签认页')

    // 3. Switch to 复测测量 × 测量单位 with simulated settlement/shift on s7g03
    const prevEpochCsv = [
      '点号,X,Y',
      ...[...truePts.entries()].map(([id, c]) => `${id},${c.x.toFixed(4)},${(id === 's7g03' ? c.y + 0.0048 : c.y).toFixed(4)}`)
    ].join('\n')

    const runRemeasure = await service.configureControlPackage({
      projectId: 'proj-cpiii',
      expectedRevision: 0,
      idempotencyKey: 'cfg-step-3-remeasure',
      manualPlaneObservations: planeObservations,
      reportProfile: {
        surveyStage: 're-measurement',
        reportRole: 'survey-unit',
        projectTitle: '新建高速铁路X线'
      },
      referenceComparisonText: prevEpochCsv,
      autoAdjust: true
    })

    expect(runRemeasure.package.reportVerdict?.reportTitle).toBe('控制网复测严密平差与稳定性分析技术总结报告')
    expect(runRemeasure.package.comparisonSummary?.mode).toBe('re-measurement')
    expect(runRemeasure.package.comparisonSummary?.exceededPointCount).toBe(1)
    expect(runRemeasure.package.archiveFiles.some((f) => f.fileName.endsWith('_标准CPIII边角交会网形图.png'))).toBe(true)
    expect(runRemeasure.package.archiveFiles.some((f) => f.fileName.endsWith('_铁路标准平面坐标.cor'))).toBe(true)
  })
})
