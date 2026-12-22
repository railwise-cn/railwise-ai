import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  ingestUniversalSurveyFiles,
  isDxfText,
  isLeicaHexmlText,
  isSokkiaTopconSouthLevelText,
  isTrimbleJobXmlText,
  parseUniversalDxf,
  parseUniversalLeicaGsi,
  parseUniversalLeicaHexml,
  parseUniversalSokkiaTopconSouthLevel,
  parseUniversalTrimbleDini,
  parseUniversalTrimbleJxl
} from './survey-universal-import.js'

const RAD_TO_DEG = 180 / Math.PI

describe('parseUniversalLeicaGsi — TPS vs DNA03 classification & multi-round zeroing', () => {
  it('classifies Leica TPS .gsi with WI83 target elevation as TPS, never DNA03 digital leveling', async () => {
    const gsi8Text = await readFile(
      new URL('./fixtures/survey-formats/professional/leica-gsi8.gsi', import.meta.url),
      'utf8'
    )
    const parsed = parseUniversalLeicaGsi('leica-gsi8.gsi', gsi8Text)
    expect(parsed.kind).toBe('tps')
    expect(parsed.levelingQc).toBeUndefined()
    expect(parsed.planeObservations.length).toBeGreaterThanOrEqual(2)
    expect(parsed.tpsStationChecks).toHaveLength(1)
    expect(parsed.tpsStationChecks[0]?.targets[0]?.targetId).toBe('1')
  })

  it('classifies multi-station TPS .gsi containing WI83 elevations alongside WI21/WI22 angles as TPS', () => {
    const tpsWithElevation = [
      '110001+0000ST01 84..00+00500000 85..00+00300000 86..00+00050000 88..00+00001500',
      '110002+00000P01 21..04+00000000 22..04+09000000 31..00+00100000 83..00+00050000 87..00+00001500',
      '110003+00000P02 21..04+04500000 22..04+08930000 31..00+00120000 83..00+00051047 87..00+00001500'
    ].join('\n')

    const parsed = parseUniversalLeicaGsi('tps-with-wi83.gsi', tpsWithElevation)
    expect(parsed.kind).toBe('tps')
    expect(parsed.planeKnownPoints).toEqual([{ id: 'ST01', x: 300, y: 500, height: 50 }])
    expect(parsed.tpsStationChecks).toHaveLength(1)
    expect(parsed.tpsStationChecks[0]?.stationId).toBe('ST01')
    expect(parsed.tpsStationChecks[0]?.observedDirections).toBe(2)
    const dirP02 = parsed.planeObservations.find((o) => o.type === 'direction' && o.target === 'P02')
    expect(dirP02).toBeDefined()
    expect(dirP02!.value * RAD_TO_DEG).toBeCloseTo(45, 5)
  })

  it('still classifies DNA03 cumulative WI83 leveling and WI331/WI332 staff readings as leveling', async () => {
    const cumText = await readFile(
      new URL('./fixtures/survey-formats/professional/leica-gsi-cumulative-leveling.gsi', import.meta.url),
      'utf8'
    )
    const cumParsed = parseUniversalLeicaGsi('leica-gsi-cumulative-leveling.gsi', cumText)
    expect(cumParsed.kind).toBe('leveling')
    expect(cumParsed.planeObservations).toHaveLength(0)
    expect(cumParsed.heightObservations.length).toBeGreaterThan(0)
    expect(cumParsed.levelingQc).toBeDefined()

    const staffGsi = [
      '110001+0000BM01 331..8+00150000 32...0+00025000',
      '110002+00000P01 332..8+00120000 32...0+00025200',
      '110003+00000P01 336..8+00120005 32...0+00025200',
      '110004+0000BM01 335..8+00150003 32...0+00025000'
    ].join('\n')
    const staffParsed = parseUniversalLeicaGsi('dna03-bffb.gsi', staffGsi)
    expect(staffParsed.kind).toBe('leveling')
    expect(staffParsed.levelingQc?.stations).toHaveLength(1)
    expect(staffParsed.levelingQc?.stations[0]?.mode).toBe('BFFB')
    expect(staffParsed.levelingQc?.stations[0]?.backsightReadingDiffMm).toBeCloseTo(0.03, 2)
    expect(staffParsed.levelingQc?.stations[0]?.foresightReadingDiffMm).toBeCloseTo(0.05, 2)
  })

  it('zeroes each round independently when circle orientation shifts by 90° between rounds (no false 324000″ alarm)', () => {
    // Round 1 starts at Hz = 0°, Round 2 shifts horizontal circle by +90° (324000″),
    // Round 3 shifts by +180° (648000″). True angle P01->P02 is 30°00′00″, with 1″ noise in Round 2.
    const multiRoundGsi = [
      '110001+0000ST01 84..00+00100000 85..00+00200000 86..00+00010000 88..00+00001500',
      // Round 1 Face I (0° / 30°)
      '110002+00000P01 21..04+00000000 22..04+09000000 31..00+00100000 83..00+00010000',
      '110003+00000P02 21..04+03000000 22..04+09000000 31..00+00120000 83..00+00010000',
      // Round 1 Face II (180°00′02″ / 210°00′02″)
      '110004+00000P02 21..04+21000020 22..04+27000000 31..00+00120000 83..00+00010000',
      '110005+00000P01 21..04+18000020 22..04+27000000 31..00+00100000 83..00+00010000',
      // Round 2 Face I (+90° shift: 90° / 120°00′01″)
      '110006+00000P01 21..04+09000000 22..04+09000000 31..00+00100000 83..00+00010000',
      '110007+00000P02 21..04+12000010 22..04+09000000 31..00+00120000 83..00+00010000',
      // Round 2 Face II (270°00′02″ / 300°00′03″)
      '110008+00000P02 21..04+30000030 22..04+27000000 31..00+00120000 83..00+00010000',
      '110009+00000P01 21..04+27000020 22..04+27000000 31..00+00100000 83..00+00010000',
      // Round 3 Face I (+180° shift: 180° / 210°00′00″)
      '110010+00000P01 21..04+18000000 22..04+09000000 31..00+00100000 83..00+00010000',
      '110011+00000P02 21..04+21000000 22..04+09000000 31..00+00120000 83..00+00010000',
      // Round 3 Face II (0°00′02″ / 30°00′02″)
      '110012+00000P02 21..04+03000020 22..04+27000000 31..00+00120000 83..00+00010000',
      '110013+00000P01 21..04+00000020 22..04+27000000 31..00+00100000 83..00+00010000'
    ].join('\n')

    const parsed = parseUniversalLeicaGsi('multi-round-shifted.gsi', multiRoundGsi, 'cpiii-1sec')
    expect(parsed.kind).toBe('tps')
    expect(parsed.tpsStationChecks).toHaveLength(1)
    const st = parsed.tpsStationChecks[0]!
    expect(st.observedRounds).toBe(3)
    expect(st.passed).toBe(true)
    expect(st.exceededChecks).toEqual([])
    expect(st.maxDirectionSpreadArcSec).toBeLessThan(2.0)
    expect(st.maxDirectionSpreadArcSec).toBeCloseTo(1.0, 2)

    const p01 = st.targets.find((t) => t.targetId === 'P01')!
    const p02 = st.targets.find((t) => t.targetId === 'P02')!
    expect(p01.meanDirectionRad).toBeCloseTo(0, 8)
    expect(p01.directionSpreadArcSec).toBeCloseTo(0, 5)
    // Mean of [30°00′00″, 30°00′01″, 30°00′00″] = 30°00′00.33″
    expect(p02.meanDirectionRad * RAD_TO_DEG).toBeCloseTo(30 + 1 / (3 * 3600), 6)
    expect(p02.directionSpreadArcSec).toBeCloseTo(1.0, 2)
  })

  it('handles half-round zero-closing shots with 90° round shift and still flags real inter-round blunders', () => {
    const withZeroClosure = [
      '110001+0000ST01 84..00+00100000 85..00+00200000 86..00+00010000',
      // Round 1 Face I: P01 -> P02 -> P01 (2″ zero closure)
      '110002+00000P01 21..04+00000000 22..04+09000000 31..00+00100000',
      '110003+00000P02 21..04+03000000 22..04+09000000 31..00+00120000',
      '110004+00000P01 21..04+00000020 22..04+09000000 31..00+00100000',
      // Round 1 Face II: P01 -> P02 -> P01
      '110005+00000P01 21..04+18000020 22..04+27000000 31..00+00100000',
      '110006+00000P02 21..04+21000010 22..04+27000000 31..00+00120000',
      '110007+00000P01 21..04+18000000 22..04+27000000 31..00+00100000',
      // Round 2 Face I (+90° shift): P01 -> P02 (+15″ blunder!) -> P01
      '110008+00000P01 21..04+09000000 22..04+09000000 31..00+00100000',
      '110009+00000P02 21..04+12000150 22..04+09000000 31..00+00120000',
      '110010+00000P01 21..04+09000020 22..04+09000000 31..00+00100000',
      // Round 2 Face II: P01 -> P02 (+15″ blunder!) -> P01
      '110011+00000P01 21..04+27000020 22..04+27000000 31..00+00100000',
      '110012+00000P02 21..04+30000160 22..04+27000000 31..00+00120000',
      '110013+00000P01 21..04+27000000 22..04+27000000 31..00+00100000'
    ].join('\n')

    const parsed = parseUniversalLeicaGsi('zero-closure-blunder.gsi', withZeroClosure, 'cpiii-1sec')
    const st = parsed.tpsStationChecks[0]!
    expect(st.observedRounds).toBe(2)
    expect(st.maxHalfRoundZeroClosureArcSec).toBeCloseTo(2.0, 2)
    expect(st.maxDirectionSpreadArcSec).toBeCloseTo(15.0, 1)
    expect(st.passed).toBe(false)
    expect(st.exceededChecks.some((msg) => msg.includes('各测回方向值互差'))).toBe(true)
  })

  it('extracts Trimble DiNi03 aBFFB per-station imbalance and reading differences', async () => {
    const abffbText = await readFile(
      new URL('./fixtures/survey-formats/professional/trimble-m5-abffb.dat', import.meta.url),
      'utf8'
    )
    const parsed = parseUniversalTrimbleDini('trimble-m5-abffb.dat', abffbText, 'leveling-grade-2')
    expect(parsed.qc.stationCount).toBe(4)
    expect(parsed.qc.stations).toHaveLength(4)
    expect(parsed.qc.stations.map((s) => s.mode)).toEqual(['BFFB', 'aBFFB', 'BFFB', 'aBFFB'])
    expect(parsed.qc.stations[0]?.backsightReadingDiffMm).toBeCloseTo(0.1, 2)
    expect(parsed.qc.stations[0]?.foresightReadingDiffMm).toBeCloseTo(0.03, 2)
    expect(parsed.qc.stations[0]?.heightDiffDiscrepancyMm).toBeCloseTo(0.13, 2)
  })
})

describe('v0.7.0 universal instrument importers (Leica HeXML/DBX, Trimble .jxl, Sokkia/Topcon/South Level, DXF)', () => {
  it('parses Leica HeXML / DBX XML multi-round Face I/II observations with prism constant and QC', () => {
    const hexml = `<?xml version="1.0" encoding="UTF-8"?>
<HeXML version="1.0">
  <AngleUnit>degrees</AngleUnit>
  <Point id="ST01"><Coordinates><Grid n="3320100.000" e="500200.000" h="25.500"/></Coordinates></Point>
  <Setup stationID="ST01" instrumentHeight="1.500">
    <TPSObservation targetID="CP01" face="I" hz="0.0000" v="89.5000" sd="100.000" targetHeight="1.500" prismConstant="-34.4"/>
    <TPSObservation targetID="CP02" face="I" hz="45.0000" v="90.2500" sd="125.000" targetHeight="1.500" prismConstant="-34.4"/>
    <TPSObservation targetID="CP02" face="II" hz="225.0005" v="269.7500" sd="125.0004" targetHeight="1.500" prismConstant="-34.4"/>
    <TPSObservation targetID="CP01" face="II" hz="180.0005" v="270.5000" sd="100.0002" targetHeight="1.500" prismConstant="-34.4"/>
  </Setup>
</HeXML>`

    expect(isLeicaHexmlText(hexml)).toBe(true)
    const parsed = parseUniversalLeicaHexml('leica-captivate.xml', hexml, 'cpiii-1sec')
    expect(parsed.planeKnownPoints).toEqual([{ id: 'ST01', x: 3320100, y: 500200, height: 25.5 }])
    expect(parsed.tpsStationChecks).toHaveLength(1)
    const st = parsed.tpsStationChecks[0]!
    expect(st.stationId).toBe('ST01')
    expect(st.passed).toBe(true)
    expect(st.targets).toHaveLength(2)
    expect(st.targets[1]!.prismConstantMm).toBeCloseTo(-34.4, 2)
    expect(st.targets[1]!.meanDirectionRad * RAD_TO_DEG).toBeCloseTo(45.0, 4)
    expect(parsed.planeObservations.filter((o) => o.type === 'distance')).toHaveLength(2)
    expect(parsed.heightObservations).toHaveLength(2)
  })

  it('parses Trimble JobXML (.jxl) StationRecord, TargetRecord, PointRecord, and ObservationRecord with Face1/Face2 averaging', () => {
    const jxl = `<?xml version="1.0" encoding="UTF-8"?>
<JOBFile jobName="Metro-CPIII" version="6.2">
  <Environment><DisplaySettings><AngleUnits>Degrees</AngleUnits></DisplaySettings></Environment>
  <FieldBook>
    <PointRecord ID="0001"><Name>ST10</Name><Grid><North>3100000.000</North><East>485000.000</East><Elevation>12.000</Elevation></Grid></PointRecord>
    <StationRecord ID="ST_REC_1"><StationName>ST10</StationName><TheodoliteHeight>1.550</TheodoliteHeight></StationRecord>
    <TargetRecord ID="TGT_1"><TargetHeight>1.350</TargetHeight><PrismConstant>-0.030</PrismConstant></TargetRecord>
    <ObservationRecord><Name>P1</Name><StationID>ST_REC_1</StationID><TargetID>TGT_1</TargetID><Circle><HorizontalCircle>0.0000</HorizontalCircle><VerticalCircle>90.0000</VerticalCircle><EDMDistance>80.0000</EDMDistance><Face>Face1</Face></Circle></ObservationRecord>
    <ObservationRecord><Name>P2</Name><StationID>ST_REC_1</StationID><TargetID>TGT_1</TargetID><Circle><HorizontalCircle>60.0000</HorizontalCircle><VerticalCircle>89.0000</VerticalCircle><EDMDistance>95.0000</EDMDistance><Face>Face1</Face></Circle></ObservationRecord>
    <ObservationRecord><Name>P2</Name><StationID>ST_REC_1</StationID><TargetID>TGT_1</TargetID><Circle><HorizontalCircle>240.0004</HorizontalCircle><VerticalCircle>271.0000</VerticalCircle><EDMDistance>95.0003</EDMDistance><Face>Face2</Face></Circle></ObservationRecord>
    <ObservationRecord><Name>P1</Name><StationID>ST_REC_1</StationID><TargetID>TGT_1</TargetID><Circle><HorizontalCircle>180.0004</HorizontalCircle><VerticalCircle>270.0000</VerticalCircle><EDMDistance>80.0002</EDMDistance><Face>Face2</Face></Circle></ObservationRecord>
  </FieldBook>
</JOBFile>`

    expect(isTrimbleJobXmlText(jxl)).toBe(true)
    const parsed = parseUniversalTrimbleJxl('trimble-s9.jxl', jxl, 'cpiii-1sec')
    expect(parsed.planeKnownPoints).toEqual([{ id: 'ST10', x: 3100000, y: 485000, height: 12 }])
    expect(parsed.tpsStationChecks).toHaveLength(1)
    const st = parsed.tpsStationChecks[0]!
    expect(st.passed).toBe(true)
    expect(st.targets[1]!.targetId).toBe('P2')
    expect(st.targets[1]!.meanDirectionRad * RAD_TO_DEG).toBeCloseTo(60.0, 4)
    expect(st.targets[1]!.prismConstantMm).toBeCloseTo(-30, 1)
    expect(parsed.heightObservations).toHaveLength(2)
  })

  it('parses Sokkia SDL / Topcon DL / South (南方) digital level BFFB fieldbook with turning-point collapse and QC', () => {
    const sokkiaText = [
      'SOKKIA SDL30 FIELD BOOK',
      'BM, BM01, 25.0000',
      'B1, BM01, 1.52000, 24.80',
      'F1, TP01, 1.12000, 25.10',
      'F2, TP01, 1.12005, 25.10',
      'B2, BM01, 1.52008, 24.80',
      'B1, TP01, 1.41000, 25.20',
      'F1, BM02, 1.21000, 24.90',
      'F2, BM02, 1.21004, 24.90',
      'B2, TP01, 1.41002, 25.20'
    ].join('\n')

    expect(isSokkiaTopconSouthLevelText(sokkiaText)).toBe(true)
    const parsed = parseUniversalSokkiaTopconSouthLevel('sokkia-sdl30.txt', sokkiaText, 'leveling-grade-2')
    expect(parsed.benchmarks).toEqual([{ id: 'BM01', height: 25 }])
    expect(parsed.qc.stationCount).toBe(2)
    expect(parsed.qc.passed).toBe(true)
    expect(parsed.qc.stations[0]!.mode).toBe('BFFB')
    // Turning point TP01 is collapsed into single benchmark-to-benchmark section BM01 -> BM02!
    expect(parsed.observations).toHaveLength(1)
    expect(parsed.observations[0]!.from).toBe('BM01')
    expect(parsed.observations[0]!.to).toBe('BM02')
    // dh1 ≈ +0.400015m, dh2 ≈ +0.19999m -> total ≈ +0.6000m
    expect(parsed.observations[0]!.deltaHeightM).toBeCloseTo(0.6, 4)
  })

  it('parses DXF control points (POINT/INSERT+TEXT), route centerline (LINE/ARC/LWPOLYLINE+BULGE), and cross-section polylines', async () => {
    // Bulge = -tan(90°/4) = -(sqrt(2)-1) = -0.4142135624 -> 90° clockwise (right turn) arc of radius 100m from (E=0,N=100) to (E=100,N=200)
    const bulge90Right = -(Math.SQRT2 - 1)
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      // Control POINT + nearby TEXT label
      '0', 'POINT', '8', 'CONTROL', '10', '500100.0', '20', '3320200.0', '30', '42.5',
      '0', 'TEXT', '8', 'CONTROL_TXT', '10', '500101.2', '20', '3320200.8', '1', 'CP01',
      // INSERT block control point + TEXT
      '0', 'INSERT', '8', 'CONTROL', '2', 'BM_MARK', '10', '500300.0', '20', '3320400.0', '30', '43.8',
      '0', 'TEXT', '8', 'CONTROL_TXT', '10', '500301.0', '20', '3320401.0', '1', 'BM02',
      // Centerline LWPOLYLINE with straight + 90-deg right bulge arc
      '0', 'LWPOLYLINE', '8', 'CENTERLINE', '70', '0',
      '10', '0.0', '20', '0.0', '42', '0.0',
      '10', '0.0', '20', '100.0', '42', bulge90Right.toFixed(10),
      '10', '100.0', '20', '200.0', '42', '0.0',
      // Closed design cross-section polyline
      '0', 'LWPOLYLINE', '8', 'TUNNEL_SECTION', '70', '1',
      '10', '-3.0', '20', '0.0',
      '10', '3.0', '20', '0.0',
      '10', '3.0', '20', '5.0',
      '10', '-3.0', '20', '5.0',
      '0', 'ENDSEC', '0', 'EOF'
    ].join('\n')

    expect(isDxfText(dxf)).toBe(true)
    const parsed = parseUniversalDxf('metro-design.dxf', dxf)
    expect(parsed.engineering.controlPoints).toHaveLength(2)
    expect(parsed.engineering.controlPoints[0]).toMatchObject({
      id: 'CP01',
      x: 3320200,
      y: 500100,
      height: 42.5,
      sourceEntity: 'POINT'
    })
    expect(parsed.engineering.controlPoints[1]).toMatchObject({
      id: 'BM02',
      x: 3320400,
      y: 500300,
      height: 43.8,
      sourceEntity: 'INSERT'
    })

    // Centerline: 100m line + 90° right arc of R=100m (arc length = 50*pi ≈ 157.0796m)
    expect(parsed.engineering.centerlineSegments).toHaveLength(2)
    expect(parsed.engineering.centerlineSegments[0]).toMatchObject({ kind: 'line', lengthM: 100 })
    const arcSeg = parsed.engineering.centerlineSegments[1]!
    expect(arcSeg.kind).toBe('arc')
    if (arcSeg.kind === 'arc') {
      expect(arcSeg.radiusM).toBeCloseTo(100, 4)
      expect(arcSeg.lengthM).toBeCloseTo(50 * Math.PI, 4)
      expect(arcSeg.turnDirection).toBe('right')
    }

    // Closed tunnel cross-section polyline
    expect(parsed.engineering.crossSections).toHaveLength(1)
    expect(parsed.engineering.crossSections[0]!.closed).toBe(true)
    expect(parsed.engineering.crossSections[0]!.vertices).toHaveLength(4)

    // End-to-end ingestUniversalSurveyFiles integration
    const bundle = await ingestUniversalSurveyFiles({
      files: [{ fileName: 'metro-design.dxf', bytes: Buffer.from(dxf, 'utf8') }]
    })
    expect(bundle.detectedFormats).toContain('AutoCAD DXF 工程图纸 (.dxf)')
    expect(bundle.planeKnownPoints).toHaveLength(2)
    expect(bundle.dxfEngineering).toHaveLength(1)
  })
})
