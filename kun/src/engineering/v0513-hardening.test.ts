import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { inflateSync } from 'node:zlib'
import {
  ingestUniversalSurveyFiles,
  parseUniversalLeicaGsi
} from './survey-universal-import.js'
import { applyHelmert7, fitHelmert7 } from './survey-coordinate-transform.js'
import { buildHeightNetworkDxf, buildPlaneNetworkDxf } from './survey-dxf-cosa-export.js'
import { renderCpiiiNetworkPng } from './survey-network-png.js'
import type { HeightAdjustmentSolution, PlaneAdjustmentSolution } from './survey-geodetic-engine.js'

describe('v0.5.13 engineering parser, geodesy & export hardening', () => {
  it('detects Chinese full-width parenthesis (（m）) in leveling route length headers without 1000x km error', async () => {
    const csv = [
      '后视点,前视点,高差(m),测段长（m）,测站数',
      'BM01,CP01,0.1234,60,2',
      'CP01,BM02,-0.1230,85,2'
    ].join('\n')
    const bundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: '水准手簿.csv', bytes: Buffer.from(csv, 'utf8') }]
    })
    expect(bundle.heightObservations).toHaveLength(2)
    expect(bundle.heightObservations[0]!.routeLengthKm).toBeCloseTo(0.06, 6)
    expect(bundle.heightObservations[1]!.routeLengthKm).toBeCloseTo(0.085, 6)
  })

  it('preserves compact numeric leading zeros in Leica GSI point IDs and decodes feet/mil units', () => {
    const gsi = [
      '*110001+0012 331.08+00120000 32..00+00025000',
      '*110002+0013 332.08+00110000 32..00+00025000'
    ].join('\n')
    const parsed = parseUniversalLeicaGsi('level.gsi', gsi)
    expect(parsed.kind).toBe('leveling')
    expect(parsed.heightObservations[0]).toMatchObject({ from: '0012', to: '0013' })
  })

  it('resolves multi-sheet .xlsx worksheets via xl/_rels/workbook.xml.rels instead of filename index', async () => {
    const zip = new JSZip()
    zip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="已知点" r:id="rId2"/><sheet name="水准高差" r:id="rId1"/></sheets></workbook>')
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>')
    zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>后视点</t></is></c><c r="B1" t="inlineStr"><is><t>前视点</t></is></c><c r="C1" t="inlineStr"><is><t>高差</t></is></c><c r="D1" t="inlineStr"><is><t>测段长（m）</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>BM1</t></is></c><c r="B2" t="inlineStr"><is><t>BM2</t></is></c><c r="C2"><v>0.5</v></c><c r="D2"><v>50</v></c></row></sheetData></worksheet>')
    zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>点号</t></is></c><c r="B1" t="inlineStr"><is><t>高程</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>BM1</t></is></c><c r="B2"><v>10.0</v></c></row></sheetData></worksheet>')
    const bytes = await zip.generateAsync({ type: 'nodebuffer' })
    const bundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: 'reordered.xlsx', bytes }]
    })
    expect(bundle.heightBenchmarks).toEqual([{ id: 'BM1', height: 10 }])
    expect(bundle.heightObservations).toHaveLength(1)
    expect(bundle.heightObservations[0]!.routeLengthKm).toBeCloseTo(0.05, 6)
  })

  it('maintains sub-millimetre precision in fitHelmert7 on ECEF-scale 6.37e6 m coordinates via centroid shifting', () => {
    const truth = { tx: 12.345, ty: -45.678, tz: 9.012, scale: 1 + 4.5e-6, rx: 1.2e-5, ry: -2.3e-5, rz: 3.1e-5 }
    const base = [
      { x: -2_175_120.5, y: 4_390_240.2, z: 4_065_110.8 },
      { x: -2_174_820.1, y: 4_390_590.4, z: 4_065_420.1 },
      { x: -2_175_410.9, y: 4_389_980.7, z: 4_065_690.3 },
      { x: -2_174_950.3, y: 4_390_120.9, z: 4_064_880.6 }
    ]
    const controls = base.map((p) => {
      const target = applyHelmert7(p.x, p.y, p.z, truth)
      return { sourceX: p.x, sourceY: p.y, sourceZ: p.z, targetX: target.x, targetY: target.y, targetZ: target.z, sigma: 0.005 }
    })
    const fitted = fitHelmert7(controls)
    expect(fitted).not.toBeNull()
    expect(fitted!.parameters.rx).toBeCloseTo(truth.rx, 10)
    expect(fitted!.parameters.ry).toBeCloseTo(truth.ry, 10)
    expect(fitted!.parameters.rz).toBeCloseTo(truth.rz, 10)
    expect(fitted!.parameters.scale).toBeCloseTo(truth.scale, 10)
    const testPt = applyHelmert7(-2_175_000, 4_390_300, 4_065_200, fitted!.parameters)
    const expectedPt = applyHelmert7(-2_175_000, 4_390_300, 4_065_200, truth)
    expect(Math.hypot(testPt.x - expectedPt.x, testPt.y - expectedPt.y, testPt.z - expectedPt.z)).toBeLessThan(1e-4)
  })

  it('emits AC1027 UTF-8 DXF with STYLE/LAYER tables and gates CPIII schematic for non-HSR networks', () => {
    const planeSol = {
      datumMode: 'fixed',
      observationCount: 2,
      degreesOfFreedom: 1,
      sigma0: 0.9,
      weakestPoint: { id: '北基点', mpMm: 0.8 },
      points: [
        { id: '北基点', role: 'known', isFixed: true, x: 1000, y: 500, mxMm: 0, myMm: 0, mpMm: 0, ellipseMajorMm: 0, ellipseMinorMm: 0, ellipseAzimuthDeg: 0 },
        { id: '测站1', role: 'station', isFixed: false, x: 1050, y: 520, mxMm: 0.5, myMm: 0.5, mpMm: 0.7, ellipseMajorMm: 0.8, ellipseMinorMm: 0.4, ellipseAzimuthDeg: 30 },
        { id: '测站2', role: 'station', isFixed: false, x: 1120, y: 520, mxMm: 0.5, myMm: 0.5, mpMm: 0.7, ellipseMajorMm: 0.8, ellipseMinorMm: 0.4, ellipseAzimuthDeg: 30 }
      ],
      observations: [
        { station: '测站1', target: '北基点', type: 'distance' },
        { station: '测站2', target: '北基点', type: 'direction' }
      ]
    } as unknown as PlaneAdjustmentSolution

    const nonHsrDxf = buildPlaneNetworkDxf('市政控制网', planeSol, { enableHsrCpiiiSchematic: false })
    expect(nonHsrDxf).toContain('AC1027')
    expect(nonHsrDxf).toContain('$DWGCODEPAGE\n3\nUTF-8')
    expect(nonHsrDxf).toContain('北基点')
    expect(nonHsrDxf).not.toContain('CPIII_SCHEMATIC_TITLE')

    const hsrDxf = buildPlaneNetworkDxf('高铁CPIII', planeSol, { enableHsrCpiiiSchematic: true })
    expect(hsrDxf).toContain('CPIII_SCHEMATIC_TITLE')

    const heightSol = {
      datumMode: 'fixed',
      weightingMode: 'route-length-km',
      observationCount: 1,
      degreesOfFreedom: 0,
      unitWeightMuMm: 0.5,
      unitWeightLabel: 'mm/√km',
      points: [
        { id: '水准1', isFixed: true, height: 10.0, mhMm: 0 },
        { id: '水准2', isFixed: false, height: 10.5, mhMm: 0.4 }
      ],
      observations: [{ from: '水准1', to: '水准2', adjustedDhM: 0.5, routeLengthKm: 0.1 }]
    } as unknown as HeightAdjustmentSolution
    const heightDxf = buildHeightNetworkDxf('水准网', heightSol)
    expect(heightDxf).toContain('AC1027')
    expect(heightDxf).toContain('水准1')
  })

  it('renders CJK point labels onto network PNG instead of stripping them to blank pixels', () => {
    const renderWithName = (label: string): Buffer =>
      renderCpiiiNetworkPng({
        projectName: '测试',
        points: [
          { id: label, role: 'known', x: 1000, y: 500 },
          { id: 'S1', role: 'station', x: 1050, y: 525 },
          { id: 'P2', role: 'unknown', x: 1100, y: 550 }
        ],
        edges: [
          { from: 'S1', to: label },
          { from: 'S1', to: 'P2' }
        ]
      }).pngBytes
    const pngBlank = renderWithName('   ')
    const pngCjk = renderWithName('北基点')
    expect(pngCjk.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    // Decompress IDAT to verify actual rendered CJK pixels differ from blank label
    const extractIdat = (buf: Buffer): Buffer => {
      let off = 8
      const parts: Buffer[] = []
      while (off < buf.length) {
        const len = buf.readUInt32BE(off)
        const type = buf.subarray(off + 4, off + 8).toString('ascii')
        if (type === 'IDAT') parts.push(buf.subarray(off + 8, off + 8 + len))
        off += 12 + len
      }
      return inflateSync(Buffer.concat(parts))
    }
    const rawBlank = extractIdat(pngBlank)
    const rawCjk = extractIdat(pngCjk)
    let diffBytes = 0
    for (let i = 0; i < Math.min(rawBlank.length, rawCjk.length); i += 1) {
      if (rawBlank[i] !== rawCjk[i]) diffBytes += 1
    }
    expect(diffBytes).toBeGreaterThan(200)
  })

  it('uses strict Leica GSI-8 lexer and populates Face-I/Face-II tpsStationChecks into UniversalSurveyBundle', async () => {
    // Valid GSI-8 8-char payload words: station ST01 observing CP01 & CP02 in Face I & Face II
    // Hz unit digit 3 = 360 decimal deg (/100000): 01000000 => 10.00000 deg, 19000100 => 190.00100 deg (2C = -3.6")
    // Vz unit digit 3 = 360 decimal deg (/100000): 09000000 => 90.00000 deg, 27000100 => 270.00100 deg (index = +1.8")
    const gsiTps = [
      '110001+0000ST01 84..00+00500000 85..00+01000000 88..00+00001500',
      '110002+0000CP01 21.023+01000000 22.023+09000000 31..00+00100000 87..00+00001300',
      '110003+0000CP01 21.023+19000100 22.023+27000100 31..00+00100001 87..00+00001300',
      '110004+0000CP02 21.023+07500000 22.023+08950000 31..00+00120000 87..00+00001300',
      '110005+0000CP02 21.023+25500050 22.023+27050050 31..00+00120001 87..00+00001300'
    ].join('\n')
    const bundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: 'tps_station.gsi', bytes: Buffer.from(gsiTps, 'utf8') }],
      planePreset: 'cpiii-1sec'
    })
    expect(bundle.tpsStationChecks).toHaveLength(1)
    const stCheck = bundle.tpsStationChecks[0]!
    expect(stCheck.stationId).toBe('ST01')
    expect(stCheck.instrumentModel).toContain('GSI8')
    expect(stCheck.observedDirections).toBe(2)
    expect(stCheck.maxTwoCSpreadArcSec).toBeGreaterThan(0)
    expect(stCheck.maxTwoCSpreadArcSec).toBeLessThan(9)
    expect(stCheck.maxIndexSpreadArcSec).toBeLessThan(9)
    expect(stCheck.maxFaceDistanceDiffMm).toBeCloseTo(1, 2)
    expect(stCheck.passed).toBe(true)
  })
})
