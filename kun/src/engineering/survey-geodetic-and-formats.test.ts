import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { radiansToCosaDms } from './survey-cpiii-suc.js'
import {
  applyGeodeticDistanceReductions,
  computePlaneApproximateCoordinates,
  RHO_ARCSEC,
  solveRigorousHeightNetwork,
  solveRigorousPlaneNetwork,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'
import { SurveyService } from './survey-service.js'
import { ingestUniversalSurveyFiles } from './survey-universal-import.js'
import { CURRENT_CONTROL_PACKAGE_ENGINE_VERSION, writeControlPackageState } from './survey-control-package.js'
import { EngineeringService } from './engineering-service.js'
import { EngineeringContextService } from './engineering-context-service.js'
import { buildEngineeringConversationTools } from '../adapters/tool/engineering-conversation-tools.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'

function northEastAzimuth(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const a = Math.atan2(to.y - from.y, to.x - from.x)
  return a < 0 ? a + 2 * Math.PI : a
}

describe('Domestic-Standard Dual-Network Geodetic Engine, Universal Formats & AI Diagnostics', () => {
  it('recovers 2D approximate coordinates for unoriented connecting traverses and Tienstra 3-point angular resection', () => {
    // 1. Unoriented connecting traverse (无定向附合导线): known A -> P1 -> P2 -> known B with NO known backsight
    const truth = {
      A: { id: 'A', x: 1000.0, y: 2000.0 },
      P1: { x: 1080.0, y: 2060.0 },
      P2: { x: 1170.0, y: 2040.0 },
      B: { id: 'B', x: 1250.0, y: 2100.0 }
    }
    const angleAtP1 =
      northEastAzimuth(truth.P1, truth.P2) - northEastAzimuth(truth.P1, truth.A) + 2 * Math.PI
    const angleAtP2 =
      northEastAzimuth(truth.P2, truth.B) - northEastAzimuth(truth.P2, truth.P1) + 2 * Math.PI

    const unorientedObs: PlaneObservationInput[] = [
      { id: 's1', type: 'distance', station: 'A', target: 'P1', value: Math.hypot(80, 60) },
      { id: 'j1', type: 'angle', station: 'P1', backsight: 'A', target: 'P2', value: angleAtP1 % (2 * Math.PI) },
      { id: 's2', type: 'distance', station: 'P1', target: 'P2', value: Math.hypot(90, -20) },
      { id: 'j2', type: 'angle', station: 'P2', backsight: 'P1', target: 'B', value: angleAtP2 % (2 * Math.PI) },
      { id: 's3', type: 'distance', station: 'P2', target: 'B', value: Math.hypot(80, 60) }
    ]

    const approx = computePlaneApproximateCoordinates([truth.A, truth.B], unorientedObs)
    expect(approx.has('P1')).toBe(true)
    expect(approx.has('P2')).toBe(true)
    expect(Math.hypot(approx.get('P1')!.x - truth.P1.x, approx.get('P1')!.y - truth.P1.y)).toBeLessThan(1e-4)
    expect(Math.hypot(approx.get('P2')!.x - truth.P2.x, approx.get('P2')!.y - truth.P2.y)).toBeLessThan(1e-4)

    // 2. Tienstra 3-point pure angular resection (测角后方交会): unknown station S sighting 3 known points K1, K2, K3
    const knownTri: PlaneKnownPoint[] = [
      { id: 'K1', x: 5000, y: 5000 },
      { id: 'K2', x: 5400, y: 5300 },
      { id: 'K3', x: 4900, y: 5500 }
    ]
    const trueS = { x: 5120.5, y: 5210.25 }
    const omegaS = 0.42
    const resectionObs: PlaneObservationInput[] = knownTri.map((k, idx) => ({
      id: `res-${idx}`,
      type: 'direction',
      station: 'S',
      target: k.id,
      value: (northEastAzimuth(trueS, k) - omegaS + 2 * Math.PI) % (2 * Math.PI)
    }))

    const resApprox = computePlaneApproximateCoordinates(knownTri, resectionObs)
    expect(resApprox.has('S')).toBe(true)
    expect(Math.hypot(resApprox.get('S')!.x - trueS.x, resApprox.get('S')!.y - trueS.y)).toBeLessThan(1e-3)
  })

  it('applies CGCS2000 height-surface and Gauss-Kruger distance reductions accurately', () => {
    const coords = new Map([
      ['A', { x: 3_450_000, y: 590_000, height: 520 }],
      ['B', { x: 3_451_000, y: 590_000, height: 520 }]
    ])
    const rawObs: PlaneObservationInput[] = [
      { id: 'd1', type: 'distance', station: 'A', target: 'B', value: 1000.0 }
    ]
    const reduced = applyGeodeticDistanceReductions(rawObs, coords, {
      enabled: true,
      ellipsoid: 'CGCS2000',
      meanLatitudeDeg: 31.2,
      projectionSurfaceHeightM: 20, // H_m - H_0 = +500m -> negative height reduction (~ -78.4 mm)
      falseEastingM: 500_000 // y_m = +90 km -> positive Gauss expansion (~ +99.6 mm)
    })
    expect(reduced.records).toHaveLength(1)
    const rec = reduced.records[0]!
    expect(rec.heightCorrectionMm).toBeLessThan(-75)
    expect(rec.heightCorrectionMm).toBeGreaterThan(-82)
    expect(rec.gaussCorrectionMm).toBeGreaterThan(95)
    expect(rec.gaussCorrectionMm).toBeLessThan(105)
    expect(Math.abs(rec.reducedDistanceM - (1000 + rec.totalCorrectionMm / 1000))).toBeLessThan(1e-7)
  })

  it('converges 2-group Helmert VCE, computes cross-covariance relative precision 1:T, and matches inner-constraint free network', () => {
    const knowns: PlaneKnownPoint[] = [
      { id: 'K1', x: 2000.0, y: 3000.0 },
      { id: 'K2', x: 2400.0, y: 3000.0 }
    ]
    const truePts: Record<string, { x: number; y: number }> = {
      K1: { x: 2000.0, y: 3000.0 },
      K2: { x: 2400.0, y: 3000.0 },
      P1: { x: 2130.0, y: 3120.0 },
      P2: { x: 2270.0, y: 3120.0 },
      P3: { x: 2200.0, y: 2890.0 }
    }
    const edges: Array<[string, string]> = [
      ['K1', 'P1'],
      ['K1', 'P3'],
      ['K1', 'K2'],
      ['P1', 'P2'],
      ['P1', 'P3'],
      ['P2', 'K2'],
      ['P2', 'P3'],
      ['P3', 'K2']
    ]
    const obs: PlaneObservationInput[] = []
    const stations = ['K1', 'K2', 'P1', 'P2', 'P3']
    let seq = 1
    for (const st of stations) {
      const connected = edges
        .filter(([a, b]) => a === st || b === st)
        .map(([a, b]) => (a === st ? b : a))
      const zeroAz = northEastAzimuth(truePts[st]!, truePts[connected[0]!]!)
      for (const [ti, tgt] of connected.entries()) {
        const az = northEastAzimuth(truePts[st]!, truePts[tgt]!)
        // Small realistic 0.8" direction noise, larger 4.5mm distance noise so HVCE reweights!
        const dirJitter = ((seq * 7) % 5 - 2) * (0.6 / RHO_ARCSEC)
        obs.push({
          id: `L-${seq++}`,
          type: 'direction',
          station: st,
          target: tgt,
          value: ti === 0 ? 0 : ((az - zeroAz + dirJitter + 2 * Math.PI) % (2 * Math.PI))
        })
      }
    }
    for (const [a, b] of edges) {
      const trueD = Math.hypot(truePts[b]!.x - truePts[a]!.x, truePts[b]!.y - truePts[a]!.y)
      const distNoiseM = (((seq * 11) % 7) - 3) * 0.0022 // ~ 4-6mm noise vs 1mm prior -> HVCE scales distance sigma up!
      obs.push({
        id: `S-${seq++}`,
        type: 'distance',
        station: a,
        target: b,
        value: trueD + distNoiseM
      })
    }

    const solHvce = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: obs,
      datumMode: 'fixed',
      gradePreset: 'cpiii-1sec',
      enableHvce: true
    })
    expect(solHvce.converged).toBe(true)
    expect(solHvce.hvceHistory.length).toBeGreaterThanOrEqual(2)
    const lastStep = solHvce.hvceHistory[solHvce.hvceHistory.length - 1]!
    expect(Math.abs(lastStep.distanceToDirectionRatio - 1)).toBeLessThan(0.05)
    expect(solHvce.relativeEdges.length).toBeGreaterThanOrEqual(6)
    expect(solHvce.weakestRelativeEdge).not.toBeNull()
    expect(solHvce.weakestRelativeEdge!.denom).toBeGreaterThan(10_000)
    expect(solHvce.freeComparison).toBeDefined()
    expect(solHvce.freeComparison!.datumCompatible).toBe(true)

    const solFree = solveRigorousPlaneNetwork({
      knownPoints: knowns,
      observations: obs,
      datumMode: 'free',
      gradePreset: 'cpiii-1sec',
      enableHvce: false
    })
    expect(solFree.datumMode).toBe('free')
    expect(solFree.points.every((p) => !p.isFixed && p.mpMm > 0)).toBe(true)
  })

  it('ingests Trimble DiNi03 .dat, COSA .in1 (GB18030), and multi-sheet .xlsx leveling fieldbooks zero-config', async () => {
    // 1. Trimble DiNi03 ASCII digital level fieldbook with turning points (TP)
    const diniDat = [
      'Project: MetroLine2',
      'BM01  Z  15.20000',
      '1  BF',
      'BM01  BS  1.45210  32.40',
      'TP1   FS  0.95210  32.10',
      '2  BF',
      'TP1   BS  1.61020  30.80',
      'JC01  FS  1.11000  31.00',
      '3  BF',
      'JC01  BS  1.22000  29.50',
      'BM01  FS  2.22040  29.80'
    ].join('\r\n')

    const diniBundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: 'dini_run.dat', bytes: Buffer.from(diniDat, 'utf8') }],
      heightPreset: 'leveling-grade-2'
    })
    expect(diniBundle.detectedFormats[0]).toContain('DiNi03')
    expect(diniBundle.heightBenchmarks).toEqual([{ id: 'BM01', height: 15.2 }])
    expect(diniBundle.heightObservations).toHaveLength(2) // BM01->JC01 (+1.0002m) and JC01->BM01 (-1.0004m)
    expect(diniBundle.levelingFileChecks[0]?.stationCount).toBe(3)

    const hSol = solveRigorousHeightNetwork({
      benchmarks: diniBundle.heightBenchmarks,
      observations: diniBundle.heightObservations,
      gradePreset: 'leveling-grade-2'
    })
    expect(hSol.unitWeightLabel).toBe('mm/√km')
    expect(hSol.closures.length).toBeGreaterThanOrEqual(1)
    const jc01 = hSol.points.find((p) => p.id === 'JC01')!
    expect(Math.abs(jc01.height - 16.2003)).toBeLessThan(0.0005)

    // 2. Multi-sheet Excel (.xlsx) with a merged title row on row 1
    const zip = new JSZip()
    const rows = [
      ['一号线控制网水准联测外业手簿汇总表', '', '', ''],
      ['起点', '终点', '观测高差(m)', '距离(km)'],
      ['BM1', 'S01', '2.15020', '0.50'],
      ['S01', 'S02', '-0.85010', '0.60'],
      ['S02', 'BM1', '-1.29980', '0.55']
    ]
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (r, ri) =>
          `<row r="${ri + 1}">${r
            .map((v, ci) => `<c r="${String.fromCharCode(65 + ci)}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)
            .join('')}</row>`
      )
      .join('')}</sheetData></worksheet>`
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'
    )
    zip.file(
      '_rels/.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    )
    zip.file(
      'xl/_rels/workbook.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
    )
    zip.file(
      'xl/workbook.xml',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="水准测段" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    zip.file('xl/worksheets/sheet1.xml', sheetXml)
    const xlsxBytes = await zip.generateAsync({ type: 'nodebuffer' })

    const xlsxBundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: 'level_book.xlsx', bytes: xlsxBytes }]
    })
    expect(xlsxBundle.heightObservations).toHaveLength(3)
  })

  it('isolates a +30mm prism-constant blunder and a -7mm benchmark settlement via AI diagnostics, and exports DXF + COSA .ou2/.ou1', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-dual-geodetic-'))
    const workspace = await mkdtemp(join(tmpdir(), 'workwise-dual-ws-'))
    const project = { id: 'proj-dual-ai', name: '二号线区间平高双控网工程', workspace, revision: 1 }
    const service = new SurveyService({
      rootDir: root,
      getProject: (id) => (id === project.id ? project : null)
    })

    try {
      // Synthesize a clean COSA .in2 plane network + ONE +30mm prism-constant blunder on P1->P2 distance
      const pts: Record<string, { x: number; y: number }> = {
        CPII01: { x: 1000.0, y: 5000.0 },
        CPII02: { x: 1300.0, y: 5000.0 },
        P1: { x: 1100.0, y: 5090.0 },
        P2: { x: 1200.0, y: 5090.0 },
        P3: { x: 1150.0, y: 4920.0 }
      }
      const pairs: Array<[string, string]> = [
        ['CPII01', 'P1'],
        ['CPII01', 'P3'],
        ['CPII01', 'CPII02'],
        ['P1', 'P2'],
        ['P1', 'P3'],
        ['P2', 'CPII02'],
        ['P2', 'P3'],
        ['P3', 'CPII02']
      ]
      const in2Lines = ['1.0,1.0,1.0', 'CPII01,1000.0000,5000.0000', 'CPII02,1300.0000,5000.0000']
      for (const st of Object.keys(pts)) {
        const targets = pairs.filter(([a, b]) => a === st || b === st).map(([a, b]) => (a === st ? b : a))
        in2Lines.push(st)
        const zeroAz = northEastAzimuth(pts[st]!, pts[targets[0]!]!)
        for (const [idx, t] of targets.entries()) {
          const az = northEastAzimuth(pts[st]!, pts[t]!)
          const relRad = idx === 0 ? 0 : (az - zeroAz + 2 * Math.PI) % (2 * Math.PI)
          in2Lines.push(`${t},L,${radiansToCosaDms(relRad, 2)}`)
          const trueDist = Math.hypot(pts[t]!.x - pts[st]!.x, pts[t]!.y - pts[st]!.y)
          const blunder = st === 'P1' && t === 'P2' ? 0.030 : 0.0003 // +30.0mm prism constant blunder!
          in2Lines.push(`${t},S,${(trueDist + blunder).toFixed(5)}`)
        }
      }

      // Synthesize a COSA .in1 leveling network where BM2 has settled by -7.5mm relative to BM1 & BM3!
      const in1Lines = [
        'BM1,20.00000',
        'BM2,21.50750', // True elevation is 21.50000 -> reported benchmark has +7.5mm stale bias (apparent -7.5mm settlement!)
        'BM3,19.20000',
        'BM1,H1,0.80010,0.35',
        'H1,BM2,0.69995,0.35',
        'BM2,H2,-1.10005,0.40',
        'H2,BM3,-1.19995,0.40',
        'BM1,H2,0.40005,0.45',
        'H1,BM3,-1.60005,0.45'
      ]

      const imported = await service.importControlPackage({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'dual-import-1',
        folderName: project.name,
        enableHvce: false,
        files: [
          { name: 'plane_net.in2', dataBase64: Buffer.from(in2Lines.join('\r\n')).toString('base64') },
          { name: 'height_net.in1', dataBase64: Buffer.from(in1Lines.join('\r\n')).toString('base64') }
        ]
      })

      const pkg = imported.package!
      expect(pkg.hasPlaneNetwork).toBe(true)
      expect(pkg.hasHeightNetwork).toBe(true)
      expect(pkg.planeSolution).not.toBeNull()
      expect(pkg.heightSolution).not.toBeNull()
      expect(pkg.smartDiagnostics).not.toBeNull()

      // 1. Verify AI Leave-One-Out Gross-Error Isolation pinpointed the exact P1->P2 +30mm prism-constant blunder!
      const planeOutlier = pkg.smartDiagnostics!.outlierSimulations.find(
        (c) => c.networkDomain === 'plane' && c.station === 'P1' && c.target === 'P2'
      )
      expect(planeOutlier).toBeDefined()
      expect(planeOutlier!.suspectedFieldCauseZh).toContain('圆棱镜常数')
      expect(planeOutlier!.sigma0After).toBeLessThan(planeOutlier!.sigma0Before * 0.25)

      // 2. Verify AI Datum Stability Relaxation caught BM2's -7.5mm settlement!
      const unstableBm2 = pkg.smartDiagnostics!.datumStability.find(
        (d) => d.networkDomain === 'height' && d.pointId === 'BM2'
      )
      expect(unstableBm2).toBeDefined()
      expect(unstableBm2!.status).toBe('unstable')

      // 3. Strip the gross error AND relax BM2 in one configure call -> verify clean posterior precision!
      const healed = await service.configureControlPackage({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'dual-heal-1',
        enableHvce: false,
        disabledObservationIds: [planeOutlier!.observationId],
        relaxedKnownPointIds: ['BM2'],
        autoAdjust: true
      })
      expect(healed.package.planeSolution!.sigma0).toBeLessThan(1.0)
      expect(healed.package.heightSolution!.unitWeightMuMm).toBeLessThan(0.5)
      const solvedBm2 = healed.package.heightSolution!.points.find((p) => p.id === 'BM2')!
      expect(solvedBm2.isFixed).toBe(false)
      expect(Math.abs(solvedBm2.height - 21.5)).toBeLessThan(0.0005)

      // 4. Verify AutoCAD .dxf and COSA .ou2 / .ou1 deliverables in the 5-folder archive!
      const base = join(workspace, project.name)
      const dxfPlanePath = join(base, '02_已知点与网形配置', `${project.name}_平面控制网与误差椭圆图.dxf`)
      const dxfHeightPath = join(base, '02_已知点与网形配置', `${project.name}_高程水准网示意图.dxf`)
      const ou2Path = join(base, '04_严密平差报告', `${project.name}_平面平差结果.ou2`)
      const ou1Path = join(base, '04_严密平差报告', `${project.name}_高程平差结果.ou1`)
      const relCsvPath = join(base, '05_控制点成果表', '相邻点边长与相对精度成果表.csv')
      const hCsvPath = join(base, '05_控制点成果表', '高程水准点平差成果表.csv')

      expect(existsSync(dxfPlanePath)).toBe(true)
      expect(existsSync(dxfHeightPath)).toBe(true)
      expect(existsSync(ou2Path)).toBe(true)
      expect(existsSync(ou1Path)).toBe(true)
      expect(existsSync(relCsvPath)).toBe(true)
      expect(existsSync(hCsvPath)).toBe(true)

      expect(readFileSync(dxfPlanePath, 'utf8')).toContain('ERROR_ELLIPSES')
      expect(readFileSync(ou2Path, 'utf8')).toContain('边长相对中误差')
      expect(readFileSync(ou1Path, 'utf8')).toContain('每公里高差全中误差')
    } finally {
      service.close()
    }
  })

  it('auto-upgrades legacy v1 control packages on read, auto-solves inner-constraint .suc imports, and executes Survey AI package configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-v1-upgrade-'))
    const workspace = await mkdtemp(join(tmpdir(), 'workwise-v1-upgrade-ws-'))
    const eng = new EngineeringService({ rootDir: root })
    const project = eng.createProject({
      name: 'y7',
      workspace,
      expectedRevision: 0,
      idempotencyKey: 'create-y7-proj'
    })
    const service = new SurveyService({
      rootDir: root,
      getProject: (id) => eng.getProject(id)
    })

    try {
      // Build two authentic Leica TPS1200 .suc free-station fieldbooks with 3D observations
      const makeSuc = (stId: string, targets: Array<{ id: string; hzDeg: number; vDeg: number; sd: number }>) => {
        const lines = [
          `${stId.padEnd(12)},3,${targets.length},   0.000,1018.10,16.00`,
          'Start,2026-05-01 08:00:00Z,TPS1200'
        ]
        for (let r = 1; r <= 3; r += 1) {
          lines.push(String(r))
          const zero = targets[0]!
          for (const t of [...targets, zero]) {
            const hz1 = ((t.hzDeg % 360) * Math.PI) / 180
            const v1 = (t.vDeg * Math.PI) / 180
            lines.push(`${t.id.padEnd(12)},${radiansToCosaDms(hz1, 4).padStart(11)},${radiansToCosaDms(v1, 4).padStart(11)},${t.sd.toFixed(7).padStart(11)},   0.0000,      0.0`)
          }
          for (const t of [zero, ...[...targets.slice(1)].reverse(), zero]) {
            const hz2 = (((t.hzDeg + 180) % 360) * Math.PI) / 180
            const v2 = ((360 - t.vDeg) * Math.PI) / 180
            lines.push(`${t.id.padEnd(12)},${radiansToCosaDms(hz2, 4).padStart(11)},${radiansToCosaDms(v2, 4).padStart(11)},${t.sd.toFixed(7).padStart(11)},   0.0000,      0.0`)
          }
        }
        lines.push('End,2026-05-01 08:15:00Z,TPS1200')
        return `${lines.join('\r\n')}\r\n`
      }

      const suc1 = makeSuc('0325', [
        { id: 'xjc04', hzDeg: 180.0, vDeg: 89.8, sd: 30.0 },
        { id: 's7g01', hzDeg: 12.0, vDeg: 90.1, sd: 25.0 },
        { id: 'x7g01', hzDeg: 348.0, vDeg: 90.1, sd: 25.0 },
        { id: 's7g02', hzDeg: 4.0, vDeg: 90.2, sd: 65.0 },
        { id: 'x7g02', hzDeg: 356.0, vDeg: 90.2, sd: 65.0 }
      ])
      const suc2 = makeSuc('0325c02', [
        { id: 's7g01', hzDeg: 172.0, vDeg: 89.9, sd: 35.0 },
        { id: 'x7g01', hzDeg: 188.0, vDeg: 89.9, sd: 35.0 },
        { id: 's7g02', hzDeg: 14.0, vDeg: 90.1, sd: 25.0 },
        { id: 'x7g02', hzDeg: 346.0, vDeg: 90.1, sd: 25.0 },
        { id: 'wc03', hzDeg: 0.0, vDeg: 90.2, sd: 55.0 }
      ])

      const imported = await service.importControlPackage({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'suc-auto-solve-1',
        files: [
          { name: '0325.suc', dataBase64: Buffer.from(suc1).toString('base64') },
          { name: '0325c02.suc', dataBase64: Buffer.from(suc2).toString('base64') }
        ]
      })

      // 1. Even with 0 known points, both Plane & Trigonometric Height rigorous inner-constraint adjustments + 5-folder archive are immediately ready!
      expect(imported.package!.engineVersion).toBe(CURRENT_CONTROL_PACKAGE_ENGINE_VERSION)
      expect(imported.package!.planeSolution).not.toBeNull()
      expect(imported.package!.heightSolution).not.toBeNull()
      expect(existsSync(join(workspace, 'y7', '02_已知点与网形配置', 'y7_平面控制网与误差椭圆图.dxf'))).toBe(true)
      expect(existsSync(join(workspace, 'y7', '04_严密平差报告', 'y7_平面平差结果.ou2'))).toBe(true)

      // 2. Simulate a legacy v1 package.json on disk (missing engineVersion, planeSolution, heightSolution, heightObservations)
      const degradedV1 = {
        ...imported.package!,
        engineVersion: undefined,
        planeSolution: undefined,
        heightSolution: undefined,
        planeObservations: undefined,
        heightObservations: undefined,
        smartDiagnostics: undefined
      }
      writeControlPackageState(root, degradedV1)
      expect(service.getControlPackageOverview(project.id).package?.planeSolution).toBeUndefined()

      await service.ensureControlPackageUpgraded(project.id)
      const upgraded = service.getControlPackageOverview(project.id).package!
      expect(upgraded.engineVersion).toBe(CURRENT_CONTROL_PACKAGE_ENGINE_VERSION)
      expect(upgraded.planeSolution?.observationCount).toBeGreaterThan(10)
      expect(upgraded.heightSolution?.observationCount).toBeGreaterThan(5)

      // 3. Verify Survey AI prompt digest & survey_configure_control_package tool execution
      const ctxService = new EngineeringContextService(eng, undefined, service)
      const digest = await ctxService.controlPackagePromptDigest(project.id)
      expect(digest).toContain('Active Control-Network Adjustment Package: "y7"')
      expect(digest).toContain('Plane rigorous adjustment')
      expect(digest).toContain('Height / leveling rigorous adjustment')

      const provider = buildEngineeringConversationTools(
        { get: async () => ({ domain: 'engineering', projectId: project.id, workspace }) } as never,
        () => {
          throw new Error('unused')
        },
        undefined,
        service
      )
      const host = new LocalToolHost({ tools: [...provider.tools] })
      const execRes = await host.execute(
        {
          callId: 'cfg-1',
          toolName: 'survey_configure_control_package',
          arguments: {
            companionKnownPointsText: 'xjc04,1030.000,1000.000,15.000\nwc03,885.000,1000.000,14.800'
          }
        },
        {
          threadId: 't-y7',
          turnId: 'turn-1',
          workspace,
          allowedToolNames: ['survey_configure_control_package'],
          approvalPolicy: 'on-request',
          abortSignal: new AbortController().signal,
          awaitApproval: async () => 'allow'
        }
      )
      expect(execRes.item).toMatchObject({
        output: {
          planeSummary: { datumMode: 'fixed' },
          heightSummary: { datumMode: 'fixed' }
        }
      })
    } finally {
      service.close()
      eng.close()
    }
  })

  it('unifies SurveyService traverse & triangulation with analytic Jacobian, automatic approximate coordinates, and explicit NE coordinateOrder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-unified-ne-'))
    const service = new SurveyService({ rootDir: root })
    try {
      // Canonical Chinese NE traverse: X=North, Y=East, startAzimuthDeg=0 (due North: +X), turn=90 deg clockwise -> due East (+Y)!
      // Deliberately OMIT approximate coordinates on unknown point P!
      const rawJson = JSON.stringify({
        format: 'workwise-survey-network',
        formatVersion: 1,
        network: {
          networkType: 'traverse',
          unit: 'm',
          knownPoints: [
            { id: 'A', pointClass: 'known', x: 1000, y: 2000, known: true },
            { id: 'B', pointClass: 'known', x: 1100, y: 2100, known: true }
          ],
          unknownPoints: [
            { id: 'P', pointClass: 'unknown', known: false } // Missing approx x, y -> auto-computed!
          ],
          observations: [
            { id: 'A-P', type: 'distance', from: 'A', to: 'P', value: 100, unit: 'm', sigma: 0.002, sigmaUnit: 'm' },
            { id: 'P-B', type: 'distance', from: 'P', to: 'B', value: 100, unit: 'm', sigma: 0.002, sigmaUnit: 'm' },
            { id: 'turn-P', type: 'angle', station: 'P', left: 'A', right: 'B', value: 270, unit: 'deg', sigma: 2, sigmaUnit: 'arcsec' }
          ],
          instrumentParameters: { startAzimuthDeg: 0, endAzimuthDeg: 90, coordinateOrder: 1 } // 1 = canonical NE!
        }
      })
      const net = await service.importNetwork({
        projectId: 'unified-ne-traverse',
        expectedRevision: 0,
        idempotencyKey: 'unified-ne-traverse-import',
        networkType: 'traverse',
        name: 'ne-traverse.json',
        referenceDeclaration: { coordinateSystem: 'CGCS2000-NE-TEST' },
        dataBase64: Buffer.from(rawJson, 'utf8').toString('base64')
      })
      const validated = service.validateNetwork(net.id, { expectedRevision: net.revision, idempotencyKey: 'unified-ne-traverse-val' })
      expect(validated.qualityStatus).toBe('validated')
      const adj = service.createAdjustment({ networkId: net.id, expectedRevision: validated.revision, idempotencyKey: 'unified-ne-traverse-adj' })
      expect(adj.run.status).toBe('completed')
      const pAdj = adj.result.points.find((p) => p.id === 'P')!
      // Under NE: A=(1000,2000) + 100m North (az=0) -> P=(1100,2000); turn right 270 deg (= left 90 deg from South -> East, az=90) + 100m -> B=(1100,2100)!
      expect(pAdj.x).toBeCloseTo(1100, 6)
      expect(pAdj.y).toBeCloseTo(2000, 6)
      expect(adj.result.closure.fx).toBeCloseTo(0, 10)
      expect(adj.result.closure.fy).toBeCloseTo(0, 10)
    } finally {
      service.close()
    }
  })
})
