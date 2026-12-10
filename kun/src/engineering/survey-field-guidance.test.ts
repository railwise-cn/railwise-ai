import { describe, expect, it } from 'vitest'
import {
  ARCSEC_PER_RADIAN,
  applyPointReplacementAlias,
  buildRemeasurementWorkOrder,
  computeLevelingIAngle,
  evaluateInitialValueRepeatability,
  evaluateInstrumentCertificates,
  evaluateTotalStationCalibration,
  runRapidFieldStationCheck,
  verifyRemeasurementReturn
} from './survey-field-guidance.js'

describe('survey-field-guidance: instrument calibration & certificates', () => {
  it('computes Frey / A-B-B-A leveling i-angle and checks Grade 2 (<= 15") and Grade 3/4 (<= 20") + daily drift (< 3")', () => {
    // Δh1 = 1520.4 - 1310.2 = 210.2 mm
    // Δh2 = 1605.0 - 1396.0 = 209.0 mm
    // Δh1 - Δh2 = 1.2 mm over D = 50 m -> i = (1.2 / 50000) * 206264.806 = 4.95"
    const ok = computeLevelingIAngle({
      a1Mm: 1520.4,
      b1Mm: 1310.2,
      a2Mm: 1605.0,
      b2Mm: 1396.0,
      distanceM: 50,
      grade: 'monitoring-2',
      previousIAngleArcsec: 3.5
    })
    expect(ok.deltaH1Mm).toBeCloseTo(210.2, 3)
    expect(ok.deltaH2Mm).toBeCloseTo(209.0, 3)
    expect(ok.iAngleArcsec).toBeCloseTo((1.2 / 50_000) * ARCSEC_PER_RADIAN, 2)
    expect(ok.limitArcsec).toBe(15)
    expect(ok.iAnglePassed).toBe(true)
    expect(ok.dailyDriftArcsec).toBeCloseTo(Math.abs(ok.iAngleArcsec - 3.5), 2)
    expect(ok.driftPassed).toBe(true)
    expect(ok.passed).toBe(true)
    expect(ok.status).toBe('PASS')

    // 17.5" exceeds Grade 2 (15") but passes Grade 3 (20")
    // Δh1 - Δh2 = 4.242 mm over 50 m -> ~17.50"
    const grade2Fail = computeLevelingIAngle({
      a1Mm: 1504.242,
      b1Mm: 1400.0,
      a2Mm: 1500.0,
      b2Mm: 1400.0,
      distanceM: 50,
      grade: 'grade-2'
    })
    expect(grade2Fail.iAngleArcsec).toBeCloseTo(17.5, 1)
    expect(grade2Fail.iAnglePassed).toBe(false)
    expect(grade2Fail.passed).toBe(false)
    expect(grade2Fail.status).toBe('FAIL')
    expect(grade2Fail.recommendationZh).toContain('超限')

    const grade3Pass = computeLevelingIAngle({
      a1Mm: 1504.242,
      b1Mm: 1400.0,
      a2Mm: 1500.0,
      b2Mm: 1400.0,
      distanceM: 50,
      grade: 'grade-3'
    })
    expect(grade3Pass.limitArcsec).toBe(20)
    expect(grade3Pass.iAnglePassed).toBe(true)
    expect(grade3Pass.passed).toBe(true)

    // Daily drift >= 3.0" must fail even when |i| <= 15"
    const driftFail = computeLevelingIAngle({
      a1Mm: 1520.4,
      b1Mm: 1310.2,
      a2Mm: 1605.0,
      b2Mm: 1396.0,
      distanceM: 50,
      grade: 'grade-1',
      previousIAngleArcsec: 1.5
    })
    expect(driftFail.iAnglePassed).toBe(true)
    expect(driftFail.dailyDriftArcsec).toBeGreaterThanOrEqual(3)
    expect(driftFail.driftPassed).toBe(false)
    expect(driftFail.passed).toBe(false)
    expect(driftFail.recommendationZh).toContain('单日漂移')

    expect(() =>
      computeLevelingIAngle({ a1Mm: 1, b1Mm: 1, a2Mm: 1, b2Mm: 1, distanceM: 0, grade: 'grade-2' })
    ).toThrow(/distanceM/)
  })

  it('evaluates total station 2C spread, vertical index spread, EDM constant K, prism repeatability & interchangeability', () => {
    const pass = evaluateTotalStationCalibration({
      rounds2cArcsec: [-2.1, 1.4, 3.2, -1.0],
      verticalIndexArcsec: [-1.5, 0.5, 2.0],
      edmMeasuredM: 100.0012,
      edmBaselineM: 100.0,
      prismReadingsMm: [100001.1, 100001.2, 100001.35],
      prismInterchangeReadingsMm: [100001.0, 100001.4],
      grade: '1sec'
    })
    expect(pass.twoCSpreadArcsec).toBeCloseTo(5.3, 2)
    expect(pass.twoCLimitArcsec).toBe(9)
    expect(pass.twoCPassed).toBe(true)
    expect(pass.verticalIndexSpreadArcsec).toBeCloseTo(3.5, 2)
    expect(pass.verticalIndexPassed).toBe(true)
    expect(pass.edmAdditiveConstantMm).toBeCloseTo(-1.2, 2)
    expect(pass.edmPassed).toBe(true)
    expect(pass.prismRepeatabilityMm).toBeCloseTo(0.25, 2)
    expect(pass.prismRepeatabilityPassed).toBe(true)
    expect(pass.prismInterchangeabilityMm).toBeCloseTo(0.4, 2)
    expect(pass.prismInterchangeabilityPassed).toBe(true)
    expect(pass.passed).toBe(true)

    const fail = evaluateTotalStationCalibration({
      rounds2cArcsec: [-5.0, 9.5], // spread = 14.5" > 13"
      verticalIndexArcsec: [-4.0, 10.0], // spread = 14.0" > 13"
      edmMeasuredM: 100.0035,
      edmBaselineM: 100.0, // K = -3.5 mm > 2.0 mm
      prismReadingsMm: [100.0, 100.45], // 0.45 mm > 0.3 mm
      prismInterchangeReadingsMm: [100.0, 100.7], // 0.7 mm > 0.5 mm
      grade: '2sec'
    })
    expect(fail.passed).toBe(false)
    expect(fail.verdict).toBe('REMEASURE')
    expect(fail.twoCPassed).toBe(false)
    expect(fail.verticalIndexPassed).toBe(false)
    expect(fail.edmPassed).toBe(false)
    expect(fail.prismRepeatabilityPassed).toBe(false)
    expect(fail.prismInterchangeabilityPassed).toBe(false)
    expect(fail.failedChecks).toHaveLength(5)
  })

  it('classifies instrument calibration certificates into valid / expiring-soon / urgent / expired (blocking)', () => {
    const ledger = evaluateInstrumentCertificates(
      [
        { instrumentId: 'INST-1', instrumentName: 'Leica LS15', validUntilIso: '2026-09-01' }, // > 30d
        { instrumentId: 'INST-2', instrumentName: 'Trimble DiNi03', validUntilIso: '2026-06-25' }, // 15d -> expiring-soon
        { instrumentId: 'INST-3', instrumentName: 'Leica TS16', validUntilIso: '2026-06-15' }, // 5d -> urgent
        { instrumentId: 'INST-4', instrumentName: 'Sokkia NET05', validUntilIso: '2026-06-05' } // -5d -> expired
      ],
      '2026-06-10'
    )
    expect(ledger.hasBlockingExpired).toBe(true)
    expect(ledger.counts).toEqual({
      total: 4,
      valid: 1,
      expiringSoon: 1,
      urgent: 1,
      expired: 1
    })
    expect(ledger.items.find((i) => i.certificate.instrumentId === 'INST-1')?.status).toBe('valid')
    expect(ledger.items.find((i) => i.certificate.instrumentId === 'INST-2')?.status).toBe('expiring-soon')
    expect(ledger.items.find((i) => i.certificate.instrumentId === 'INST-3')?.status).toBe('urgent')
    const expired = ledger.items.find((i) => i.certificate.instrumentId === 'INST-4')
    expect(expired?.status).toBe('expired')
    expect(expired?.blocking).toBe(true)
    expect(ledger.expiredInstrumentIds).toEqual(['INST-4'])
  })
})

describe('survey-field-guidance: rapid single-station field QC', () => {
  it('flags out-of-tolerance structured TPS 2C spread with clear operator re-measurement instruction', () => {
    const qc = runRapidFieldStationCheck({
      station: {
        kind: 'tps',
        stationId: '第 2',
        roundNumber: 2,
        grade: 'metro-precision',
        twoCSpreadArcsec: 14.5,
        verticalIndexSpreadArcsec: 4.2,
        halfRoundZeroClosureArcsec: 3.0
      }
    })
    expect(qc.verdict).toBe('REMEASURE')
    expect(qc.failedChecks.some((f) => f.includes('14.5'))).toBe(true)
    expect(qc.operatorInstructionZh).toContain('2C')
    expect(qc.operatorInstructionZh).toContain('14.5')
    expect(qc.operatorInstructionZh).toContain('保持仪架不动')
  })

  it('parses raw Leica DNA03 .gsi digital leveling snippet and evaluates sight imbalance', () => {
    // Backsight 25.0 m vs Foresight 28.5 m -> imbalance 3.5 m > 1.0 m (leveling-grade-2)
    const badLevelGsi = [
      '110001+0000BM01 331..8+00150000 32...0+00025000',
      '110002+00000P01 332..8+00120000 32...0+00028500',
      '110003+00000P01 336..8+00120004 32...0+00028500',
      '110004+0000BM01 335..8+00150002 32...0+00025000'
    ].join('\n')
    const qc = runRapidFieldStationCheck({
      rawText: badLevelGsi,
      fileName: 'dna03-st1.gsi',
      heightPreset: 'leveling-grade-2'
    })
    expect(qc.sourceKind).toBe('leveling')
    expect(qc.verdict).toBe('REMEASURE')
    expect(qc.levelingSummary?.stationCount).toBe(1)
    expect(qc.operatorInstructionZh).toContain('前后视距差')
  })

  it('parses raw Trimble DiNi03 .m5 single-station snippet cleanly and passes balanced station', () => {
    const goodDiniM5 = [
      'For M5|Adr     1|TO  BM01 -> P01|',
      'For M5|Adr     2|KD1 BM01       |Rb     1.50000 m   |HD    25.10 m   |',
      'For M5|Adr     3|KD1 P01        |Rf     1.20000 m   |HD    25.25 m   |',
      'For M5|Adr     4|KD1 P01        |Rf     1.20005 m   |HD    25.25 m   |',
      'For M5|Adr     5|KD1 BM01       |Rb     1.50003 m   |HD    25.10 m   |'
    ].join('\n')
    const qc = runRapidFieldStationCheck({
      rawText: goodDiniM5,
      fileName: 'dini-st1.m5',
      heightPreset: 'leveling-grade-2'
    })
    expect(qc.sourceKind).toBe('leveling')
    expect(qc.verdict).toBe('PASS')
    expect(qc.failedChecks).toEqual([])
    expect(qc.operatorInstructionZh).toContain('合格')
  })

  it('parses raw Leica TPS multi-round .gsi snippet and catches inter-round blunder', () => {
    const multiRoundGsi = [
      '110001+0000ST01 84..00+00100000 85..00+00200000 86..00+00010000',
      // Round 1 Face I & II
      '110002+00000P01 21..04+00000000 22..04+09000000 31..00+00100000',
      '110003+00000P02 21..04+03000000 22..04+09000000 31..00+00120000',
      '110004+00000P02 21..04+21000020 22..04+27000000 31..00+00120000',
      '110005+00000P01 21..04+18000020 22..04+27000000 31..00+00100000',
      // Round 2 Face I & II with 15" blunder on P02
      '110006+00000P01 21..04+09000000 22..04+09000000 31..00+00100000',
      '110007+00000P02 21..04+12000150 22..04+09000000 31..00+00120000',
      '110008+00000P02 21..04+30000170 22..04+27000000 31..00+00120000',
      '110009+00000P01 21..04+27000020 22..04+27000000 31..00+00100000'
    ].join('\n')
    const qc = runRapidFieldStationCheck({
      rawText: multiRoundGsi,
      fileName: 'st01.gsi',
      planePreset: 'cpiii-1sec'
    })
    expect(qc.sourceKind).toBe('tps')
    expect(qc.verdict).toBe('REMEASURE')
    expect(qc.failedChecks.length).toBeGreaterThan(0)
    expect(qc.operatorInstructionZh).toContain('ST01')
  })
})

describe('survey-field-guidance: initial-value repeatability & point replacement alias', () => {
  it('validates 3-round initial value repeatability <= 1.0 mm and flags outliers', () => {
    const ok = evaluateInitialValueRepeatability({
      pointId: 'DB-01',
      measurementsMm: [1250.2, 1250.6, 1250.8],
      maxRangeMm: 1.0
    })
    expect(ok.passed).toBe(true)
    expect(ok.rangeMm).toBeCloseTo(0.6, 3)
    expect(ok.meanInitialValueMm).toBeCloseTo(1250.533, 3)
    expect(ok.outlierIndices).toEqual([])

    const bad = evaluateInitialValueRepeatability({
      pointId: 'DB-02',
      measurementsMm: [1250.1, 1250.3, 1252.2],
      maxRangeMm: 1.0
    })
    expect(bad.passed).toBe(false)
    expect(bad.rangeMm).toBeCloseTo(2.1, 3)
    expect(bad.outlierIndices).toEqual([2])
    expect(bad.outlierValuesMm).toEqual([1252.2])
    expect(bad.trimmedMeanMm).toBeCloseTo(1250.2, 3)

    const tooFew = evaluateInitialValueRepeatability({
      pointId: 'DB-03',
      measurementsMm: [100.0, 100.2]
    })
    expect(tooFew.passed).toBe(false)
    expect(tooFew.recommendationZh).toContain('至少 3 次')
  })

  it('preserves cumulative displacement continuity across damaged point replacement alias', () => {
    const res = applyPointReplacementAlias({
      originalPointId: 'JC-08',
      replacementPointId: 'JC-08R',
      lastCumulativeMm: -12.4,
      newInitialReadingMm: 1500.2,
      newCurrentReadingMm: 1498.7,
      replacedAtIso: '2026-06-10',
      reason: '施工机械碰损'
    })
    expect(res.aliasChain).toBe('JC-08 -> JC-08R')
    expect(res.postReplacementDeltaMm).toBeCloseTo(-1.5, 3)
    expect(res.continuousCumulativeMm).toBeCloseTo(-13.9, 3)
    expect(res.auditNoteZh).toContain('JC-08')
    expect(res.auditNoteZh).toContain('JC-08R')
    expect(res.auditNoteZh).toContain('-13.900')
  })
})

describe('survey-field-guidance: re-measurement work order & return verification', () => {
  it('builds standardized work order and verifies closure / reopen / partial returns', () => {
    const order = buildRemeasurementWorkOrder({
      workOrderId: 'RWO-20260610-01',
      projectName: '地铁 12 号线区间沉降监测',
      issuedAtIso: '2026-06-10T08:00:00Z',
      items: [
        {
          stationId: 'ST-02',
          backsightIds: ['BM-01'],
          targetIds: ['DB-05', 'DB-06'],
          reasonZh: '第 2 测回 2C 互差 14.5″ 超限',
          failedMetric: '2C互差',
          measuredValue: '14.5″',
          requiredTolerance: '2C 互差 ≤ 13″',
          priority: 'P0-紧急'
        },
        {
          stationId: 'ST-05',
          backsightIds: ['BM-02'],
          targetIds: ['DB-11'],
          reasonZh: '前后视距差 1.8 m 超限',
          requiredTolerance: '前后视距差 ≤ 1.0 m',
          priority: 'P1-高'
        }
      ]
    })

    expect(order.priority).toBe('P0-紧急')
    expect(order.stations).toEqual(['ST-02', 'ST-05'])
    expect(order.backsights).toEqual(['BM-01', 'BM-02'])
    expect(order.targets).toEqual(['DB-05', 'DB-06', 'DB-11'])
    expect(order.markdownText).toContain('# 外业复测任务单（RWO-20260610-01）')
    expect(order.imCardSummary).toContain('P0-紧急')
    expect(order.safetyChecklist.length).toBeGreaterThanOrEqual(4)

    const passSt2 = runRapidFieldStationCheck({
      station: { kind: 'tps', stationId: 'ST-02', twoCSpreadArcsec: 4.5, verticalIndexSpreadArcsec: 3.0 }
    })
    const failSt5 = runRapidFieldStationCheck({
      station: { kind: 'tps', stationId: 'ST-05', twoCSpreadArcsec: 16.0 }
    })
    const passSt5 = runRapidFieldStationCheck({
      station: { kind: 'tps', stationId: 'ST-05', twoCSpreadArcsec: 5.0 }
    })

    const partial = verifyRemeasurementReturn(order, [passSt2])
    expect(partial.closed).toBe(false)
    expect(partial.status).toBe('PARTIAL')
    expect(partial.verifiedStations).toEqual(['ST-02'])
    expect(partial.missingStations).toEqual(['ST-05'])

    const reopened = verifyRemeasurementReturn(order, [passSt2, failSt5])
    expect(reopened.closed).toBe(false)
    expect(reopened.status).toBe('REOPENED')
    expect(reopened.stillFailingStations).toEqual(['ST-05'])

    const closed = verifyRemeasurementReturn(order, [passSt2, passSt5], '2026-06-10T10:30:00Z')
    expect(closed.closed).toBe(true)
    expect(closed.status).toBe('CLOSED')
    expect(closed.verifiedStations).toEqual(['ST-02', 'ST-05'])
    expect(closed.closedAtIso).toBe('2026-06-10T10:30:00Z')
  })
})
