import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SurveyFormatRegistry } from './survey-format-registry.js'
import { SurveyService } from './survey-service.js'
import {
  isCpiiiMultiRoundSuc,
  parseCompanionKnownPointsText,
  parseCpiiiSucStation,
  radiansToCosaDms
} from './survey-cpiii-suc.js'

const REAL_TPS1200_0325_SUC = [
  '0325        ,3,5,   0.000,1018.10,16.00',
  'Start,2014-03-25 08:05:49Z,TPS1200',
  '1',
  'xjc04       , 82.4807616, 88.0506111, 35.7063865,   0.0000,      0.0',
  'x7g01       , 93.5335731, 91.0053564, 18.1026438,   0.0000,      0.0',
  'x7g02       ,262.4202117, 90.4243268, 49.2314192,   0.0000,      0.0',
  's7g02       ,273.0940400, 90.4103374, 49.8319207,   0.0000,      0.0',
  's7g01       , 52.3152996, 90.5453486, 20.8223504,   0.0000,      0.0',
  'xjc04       , 82.4806535, 88.0507949, 35.7062865,   0.0000,      0.0',
  'xjc04       ,262.4810213,271.5441578, 35.7064865,   0.0000,      0.0',
  's7g01       ,232.3157595,269.0453707, 20.8219504,   0.0000,      0.0',
  's7g02       , 93.0941533,269.1843732, 49.8318207,   0.0000,      0.0',
  'x7g02       , 82.4204076,269.1704559, 49.2311192,   0.0000,      0.0',
  'x7g01       ,273.5339513,268.5853202, 18.1027438,   0.0000,      0.0',
  'xjc04       ,262.4810134,271.5440402, 35.7062865,   0.0000,      0.0',
  '2',
  'xjc04       , 82.4806996, 88.0507961, 35.7064865,   0.0000,      0.0',
  'x7g01       , 93.5335783, 91.0054999, 18.1027438,   0.0000,      0.0',
  'x7g02       ,262.4203349, 90.4242835, 49.2317192,   0.0000,      0.0',
  's7g02       ,273.0941778, 90.4103434, 49.8320207,   0.0000,      0.0',
  's7g01       , 52.3154116, 90.5453944, 20.8224504,   0.0000,      0.0',
  'xjc04       , 82.4808764, 88.0507048, 35.7066865,   0.0000,      0.0',
  'xjc04       ,262.4811257,271.5440160, 35.7062865,   0.0000,      0.0',
  's7g01       ,232.3157213,269.0453890, 20.8220504,   0.0000,      0.0',
  's7g02       , 93.0942133,269.1843756, 49.8320207,   0.0000,      0.0',
  'x7g02       , 82.4205023,269.1704707, 49.2314192,   0.0000,      0.0',
  'x7g01       ,273.5339715,268.5852892, 18.1025438,   0.0000,      0.0',
  'xjc04       ,262.4810644,271.5441961, 35.7066865,   0.0000,      0.0',
  '3',
  'xjc04       , 82.4807255, 88.0507412, 35.7064865,   0.0000,      0.0',
  'x7g01       , 93.5335588, 91.0055028, 18.1028438,   0.0000,      0.0',
  'x7g02       ,262.4202180, 90.4242469, 49.2315192,   0.0000,      0.0',
  's7g02       ,273.0940153, 90.4104563, 49.8321207,   0.0000,      0.0',
  's7g01       , 52.3154153, 90.5453540, 20.8225504,   0.0000,      0.0',
  'xjc04       , 82.4807711, 88.0506654, 35.7065865,   0.0000,      0.0',
  'xjc04       ,262.4812008,271.5440443, 35.7064865,   0.0000,      0.0',
  's7g01       ,232.3158218,269.0454710, 20.8222504,   0.0000,      0.0',
  's7g02       , 93.0942099,269.1845363, 49.8319207,   0.0000,      0.0',
  'x7g02       , 82.4205442,269.1705719, 49.2315192,   0.0000,      0.0',
  'x7g01       ,273.5340359,268.5853765, 18.1027438,   0.0000,      0.0',
  'xjc04       ,262.4811794,271.5441058, 35.7063865,   0.0000,      0.0',
  'End,2014-03-25 08:14:10Z,TPS1200'
].join('\r\n')

/** Synthesize a realistic 3-round dual-face TPS1200 `.suc` station file from ground-truth 2D coordinates. */
function synthesizeSucStation(
  stationId: string,
  stationCoord: { x: number; y: number },
  orientationRad: number,
  targets: ReadonlyArray<{ id: string; x: number; y: number }>,
  startedIso: string
): string {
  const lines: string[] = [
    `${stationId.padEnd(12, ' ')},3,${targets.length},   0.000,1018.50,17.00`,
    `Start,${startedIso},TPS1200`
  ]
  const arcSecRad = Math.PI / (180 * 3_600)
  for (let round = 1; round <= 3; round += 1) {
    lines.push(String(round))
    const roundShift = (round - 1) * 60 * (Math.PI / 180)
    const faceI: string[] = []
    const faceII: string[] = []
    const emitRow = (t: { id: string; x: number; y: number }, isFaceII: boolean, jitterSec: number): string => {
      const bearing = Math.atan2(t.y - stationCoord.y, t.x - stationCoord.x)
      const dist = Math.hypot(t.x - stationCoord.x, t.y - stationCoord.y)
      const baseHz = bearing - orientationRad + roundShift + jitterSec * arcSecRad
      const hz = isFaceII ? baseHz + Math.PI + 1.2 * arcSecRad : baseHz
      const zenith = isFaceII ? (3 * Math.PI) / 2 - 2.0 * arcSecRad : Math.PI / 2 + 2.0 * arcSecRad
      const slope = dist / Math.abs(Math.sin(zenith))
      return `${t.id.padEnd(12, ' ')},${radiansToCosaDms(hz, 4).padStart(11, ' ')},${radiansToCosaDms(zenith, 4).padStart(11, ' ')},${slope.toFixed(7).padStart(11, ' ')},   0.0000,      0.0`
    }
    for (const [idx, t] of targets.entries()) {
      faceI.push(emitRow(t, false, (round - 2) * 0.25 + idx * 0.05))
    }
    faceI.push(emitRow(targets[0]!, false, 0.35))

    faceII.push(emitRow(targets[0]!, true, -0.2))
    for (const [idx, t] of [...targets.slice(1)].reverse().entries()) {
      faceII.push(emitRow(t, true, (2 - round) * 0.2 - idx * 0.04))
    }
    faceII.push(emitRow(targets[0]!, true, 0.15))

    lines.push(...faceI, ...faceII)
  }
  lines.push(`End,${startedIso},TPS1200`)
  return `${lines.join('\r\n')}\r\n`
}

describe('CPIII multi-round .suc parser, field checks, and multi-station control package', () => {
  it('parses real TPS1200 6-field .suc station observations and passes 1-arcsec CPIII field tolerances', () => {
    expect(isCpiiiMultiRoundSuc(REAL_TPS1200_0325_SUC)).toBe(true)
    const check = parseCpiiiSucStation('0325.suc', REAL_TPS1200_0325_SUC, 'cpiii-1sec')
    expect(check.stationId).toBe('0325')
    expect(check.instrumentModel).toBe('TPS1200')
    expect(check.observedRounds).toBe(3)
    expect(check.observedDirections).toBe(5)
    expect(check.zeroTargetId).toBe('xjc04')
    expect(check.passed).toBe(true)
    expect(check.maxHalfRoundZeroClosureArcSec).toBeLessThan(6.0)
    expect(check.maxTwoCSpreadArcSec).toBeLessThan(9.0)
    expect(check.maxIndexSpreadArcSec).toBeLessThan(9.0)
    expect(check.maxDirectionSpreadArcSec).toBeLessThan(6.0)
    expect(check.maxDistanceSpreadMm).toBeLessThan(2.0)
    expect(check.targets.map((t) => t.targetId)).toEqual(['xjc04', 'x7g01', 'x7g02', 's7g02', 's7g01'])
    expect(check.targets[0]!.meanDirectionRad).toBe(0)
    expect(check.targets[0]!.meanHorizontalDistanceM).toBeGreaterThan(35.68)
    expect(check.targets[0]!.meanHorizontalDistanceM).toBeLessThan(35.71)
  })

  it('ingests multi-round TPS1200 .suc as adjustment-ready in SurveyFormatRegistry without extension conflict', async () => {
    const registry = new SurveyFormatRegistry()
    const envelope = await registry.ingest({
      name: '0325.suc',
      bytes: Buffer.from(REAL_TPS1200_0325_SUC, 'utf8'),
      networkType: 'plane-control'
    })
    expect(envelope.sourceFile.detection).toMatchObject({
      format: 'survey-cloud-suc',
      vendor: 'Leica/CPIII',
      extensionConflict: false,
      method: 'structural-probe'
    })
    expect(envelope.sourceFile.disposition).toBe('adjustment-ready')
    expect(envelope.sourceFile.linearUnitCanonical).toBe('m')
    expect(envelope.sourceFile.angularUnitCanonical).toBe('rad')
    expect(envelope.observations).toHaveLength(10)
    expect(envelope.unknownPoints).toHaveLength(6)
  })

  it('bundles a multi-station CPIII folder, solves both assumed-minimal and known-point adjustments, and writes the 5-folder archive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-cpiii-pkg-'))
    const workspace = await mkdtemp(join(tmpdir(), 'workwise-cpiii-ws-'))
    const project = { id: 'proj-cpiii-1', name: '一号线盾构区间CPIII控制网', workspace, revision: 1 }
    const service = new SurveyService({
      rootDir: root,
      getProject: (id) => (id === project.id ? project : null)
    })

    const truth = {
      xjc04: { id: 'xjc04', x: 3200.0, y: 5000.0 },
      s7g01: { id: 's7g01', x: 3230.0, y: 4998.2 },
      x7g01: { id: 'x7g01', x: 3230.0, y: 5001.8 },
      s7g02: { id: 's7g02', x: 3290.0, y: 4998.2 },
      x7g02: { id: 'x7g02', x: 3290.0, y: 5001.8 },
      s7g03: { id: 's7g03', x: 3350.0, y: 4998.2 },
      x7g03: { id: 'x7g03', x: 3350.0, y: 5001.8 },
      wc03: { id: 'wc03', x: 3385.0, y: 5000.0 }
    }
    const st1 = synthesizeSucStation(
      'st01',
      { x: 3255.0, y: 5000.1 },
      0.22,
      [truth.xjc04, truth.s7g01, truth.x7g01, truth.s7g02, truth.x7g02],
      '2026-05-01 08:00:00Z'
    )
    const st2 = synthesizeSucStation(
      'st02',
      { x: 3320.0, y: 4999.9 },
      1.05,
      [truth.s7g01, truth.x7g01, truth.s7g02, truth.x7g02, truth.s7g03, truth.x7g03],
      '2026-05-01 08:20:00Z'
    )
    const st3 = synthesizeSucStation(
      'st03',
      { x: 3365.0, y: 5000.0 },
      0.58,
      [truth.s7g02, truth.x7g02, truth.s7g03, truth.x7g03, truth.wc03],
      '2026-05-01 08:40:00Z'
    )

    // Step 1: Import folder without known points -> topology + candidate control points immediately available
    const imported = await service.importControlPackage({
      projectId: project.id,
      expectedRevision: project.revision,
      idempotencyKey: 'cpiii-folder-import-1',
      folderName: project.name,
      files: [
        { name: 'st01.suc', dataBase64: Buffer.from(st1).toString('base64') },
        { name: 'st02.suc', dataBase64: Buffer.from(st2).toString('base64') },
        { name: 'st03.suc', dataBase64: Buffer.from(st3).toString('base64') }
      ]
    })
    expect(imported.package).not.toBeNull()
    expect(imported.package!.stationChecks).toHaveLength(3)
    expect(imported.package!.stationChecks.every((s) => s.passed)).toBe(true)
    expect(imported.package!.candidateControlPointIds).toEqual(expect.arrayContaining(['xjc04', 'wc03']))
    expect(imported.network.unknownPoints.length).toBe(11) // 3 stations + 8 targets
    expect(imported.network.unknownPoints.every((p) => typeof p.x === 'number' && typeof p.y === 'number')).toBe(true)

    // Step 2: Run inner-precision assumed-minimal trial without typing known points
    const assumedRun = await service.configureControlPackage({
      projectId: project.id,
      expectedRevision: project.revision,
      idempotencyKey: 'cpiii-assumed-trial-1',
      datumMode: 'assumed-minimal',
      autoAdjust: true
    })
    expect(assumedRun.adjustment?.run.status).toBe('completed')
    expect(assumedRun.adjustment?.result?.validation).toBe('valid')

    // Step 3: Supply CPII known points (xjc04, wc03) via companion text and run constrained adjustment
    const companionText = ['点号,X,Y', `xjc04,${truth.xjc04.x},${truth.xjc04.y}`, `wc03,${truth.wc03.x},${truth.wc03.y}`].join('\n')
    expect(parseCompanionKnownPointsText(companionText)).toHaveLength(2)

    const constrained = await service.configureControlPackage({
      projectId: project.id,
      expectedRevision: project.revision,
      idempotencyKey: 'cpiii-known-adjust-1',
      datumMode: 'known-points',
      coordinateSystem: '工程独立坐标系（CPIII 轨道控制网）',
      verticalDatum: '1985国家高程基准',
      companionKnownPointsText: companionText,
      autoAdjust: true
    })
    expect(constrained.network.qualityStatus).toBe('validated')
    expect(constrained.adjustment?.run.status).toBe('completed')
    expect(constrained.adjustment?.result?.validation).toBe('valid')

    const solvedS7g02 = constrained.adjustment!.result!.points.find((p) => p.id === 's7g02')!
    expect(Math.abs(solvedS7g02.x! - truth.s7g02.x)).toBeLessThan(0.002)
    expect(Math.abs(solvedS7g02.y! - truth.s7g02.y)).toBeLessThan(0.002)
    expect(constrained.adjustment!.result!.precision.maxPointStdDev).toBeLessThan(0.003)

    // Step 4: Verify all 5 categorized folders & deliverables exist in workspace
    const archiveBase = join(workspace, project.name)
    expect(existsSync(join(archiveBase, '01_原始观测数据', 'st01.suc'))).toBe(true)
    expect(existsSync(join(archiveBase, '02_已知点与网形配置', `${project.name}_科傻平面网.in2`))).toBe(true)
    expect(existsSync(join(archiveBase, '03_外业测站检核', '测站多测回限差检核总表.csv'))).toBe(true)
    expect(existsSync(join(archiveBase, '04_严密平差报告', '控制网严密平差报告.docx'))).toBe(true)
    expect(existsSync(join(archiveBase, '04_严密平差报告', '控制网严密平差计算书.md'))).toBe(true)
    expect(existsSync(join(archiveBase, '05_控制点成果表', 'CPIII控制网平差成果全表.xlsx'))).toBe(true)
    expect(existsSync(join(archiveBase, '05_控制点成果表', 'CPIII控制网平差坐标成果表.csv'))).toBe(true)

    service.close()
  })

  it('detects and merges previously imported individual .suc station networks in one click', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-cpiii-merge-'))
    const workspace = await mkdtemp(join(tmpdir(), 'workwise-cpiii-merge-ws-'))
    const project = { id: 'proj-legacy-suc', name: '既有分散测站合并测试', workspace, revision: 1 }
    const service = new SurveyService({
      rootDir: root,
      getProject: (id) => (id === project.id ? project : null)
    })

    const pts = [
      { id: 'cpii01', x: 1000, y: 2000 },
      { id: 's1g01', x: 1030, y: 1998.5 },
      { id: 'x1g01', x: 1030, y: 2001.5 },
      { id: 'cpii02', x: 1065, y: 2000 }
    ]
    const sucA = synthesizeSucStation('y1', { x: 1015, y: 2000 }, 0.1, [pts[0]!, pts[1]!, pts[2]!], '2026-05-02 09:00:00Z')
    const sucB = synthesizeSucStation('y2', { x: 1048, y: 2000 }, 0.4, [pts[1]!, pts[2]!, pts[3]!], '2026-05-02 09:15:00Z')

    await service.importNetwork({
      projectId: project.id,
      expectedRevision: 1,
      idempotencyKey: 'legacy-single-y1',
      name: 'y1.suc',
      dataBase64: Buffer.from(sucA).toString('base64'),
      networkType: 'plane-control'
    })
    await service.importNetwork({
      projectId: project.id,
      expectedRevision: 1,
      idempotencyKey: 'legacy-single-y2',
      name: 'y2.suc',
      dataBase64: Buffer.from(sucB).toString('base64'),
      networkType: 'plane-control'
    })

    const overviewBefore = service.getControlPackageOverview(project.id)
    expect(overviewBefore.package).toBeNull()
    expect(overviewBefore.unmergedStationFileCount).toBe(2)

    const merged = await service.configureControlPackage({
      projectId: project.id,
      expectedRevision: 1,
      idempotencyKey: 'merge-legacy-stations-1',
      datumMode: 'known-points',
      knownPoints: [
        { id: 'cpii01', x: 1000, y: 2000 },
        { id: 'cpii02', x: 1065, y: 2000 }
      ],
      autoAdjust: true
    })
    expect(merged.package.stationChecks).toHaveLength(2)
    expect(merged.package.supersededNetworkIds).toHaveLength(2)
    expect(merged.adjustment?.result?.validation).toBe('valid')

    const overviewAfter = service.getControlPackageOverview(project.id)
    expect(overviewAfter.unmergedStationFileCount).toBe(0)
    expect(overviewAfter.package?.activeNetworkId).toBe(merged.network.id)

    service.close()
  })
})
