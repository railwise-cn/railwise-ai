import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { parseUniversalLeicaGsi, parseUniversalTrimbleDini } from './survey-universal-import.js'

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
