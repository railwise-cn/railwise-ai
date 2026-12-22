import { describe, expect, it } from 'vitest'
import { Router } from '../server/router.js'
import { registerSurveyFieldCalcRoutes } from '../server/routes/survey-v070-field-calc.js'
import type { ServerRuntime } from '../server/routes/server-runtime.js'
import {
  checkSchemeCrossTableConsistency,
  computeChainageOffset,
  computePolarStakeout,
  evaluateAxialForce,
  evaluateCrossSectionOverbreak,
  evaluateInclinometerProfile,
  evaluateShieldGuidance,
  evaluateWaterLevel,
  formatAngleDms
} from './survey-field-math-tools.js'

describe('survey-field-math-tools', () => {
  describe('computePolarStakeout (NE default vs EN explicit)', () => {
    it('uses Chinese surveying NE convention (X=North, Y=East, α=atan2(ΔY,ΔX)) by default', () => {
      // Station at (N=1000, E=500), Backsight due North (N=1100, E=500) -> az=0°
      // Target1 due East (N=1000, E=600) -> az=90°, turn=90°
      // Target2 due South (N=900, E=500) -> az=180°, turn=180°
      // Target3 NE 45° (N=1050, E=550) -> az=45°, dist=70.7107m
      const res = computePolarStakeout({
        station: { id: 'S1', x: 1000, y: 500 },
        backsight: { id: 'BS1', x: 1100, y: 500 },
        stationElevationM: 10.0,
        instrumentHeightM: 1.5,
        targets: [
          { id: 'T_E', x: 1000, y: 600, designElevationM: 12.25 },
          { id: 'T_S', x: 900, y: 500 },
          { id: 'T_NE', x: 1050, y: 550 }
        ]
      })

      expect(res.axisOrder).toBe('NE')
      expect(res.backsight.azimuthDeg).toBe(0)
      expect(res.backsight.azimuthDms).toBe('0°00′00.0″')
      expect(res.targets[0]).toMatchObject({
        pointId: 'T_E',
        azimuthDeg: 90,
        horizontalAngleDeg: 90,
        horizontalAngleDms: '90°00′00.0″',
        horizontalDistanceM: 100,
        heightDiffM: 2.25,
        sightHeightDiffM: 0.75
      })
      expect(res.targets[1]?.azimuthDeg).toBe(180)
      expect(res.targets[2]?.azimuthDeg).toBe(45)
      expect(res.targets[2]?.horizontalDistanceM).toBeCloseTo(70.7107, 4)
    })

    it('supports explicit EN convention (X=East, Y=North) without silent swap', () => {
      // In EN: Station (E=500, N=1000), Backsight due North (E=500, N=1100) -> az=0°
      // Target due East (E=600, N=1000) -> az=90°
      const res = computePolarStakeout({
        axisOrder: 'EN',
        station: { id: 'S1', x: 500, y: 1000 },
        backsight: { id: 'BS1', x: 500, y: 1100 },
        targets: [{ id: 'T_E', x: 600, y: 1000 }]
      })
      expect(res.axisOrder).toBe('EN')
      expect(res.backsight.azimuthDeg).toBe(0)
      expect(res.targets[0]?.azimuthDeg).toBe(90)
      expect(res.targets[0]?.horizontalAngleDeg).toBe(90)
    })

    it('carries DMS rounding cleanly at 60 seconds boundary', () => {
      expect(formatAngleDms(89 + 59 / 60 + 59.99 / 3600, 1)).toBe('90°00′00.0″')
      expect(formatAngleDms(359 + 59 / 60 + 59.99 / 3600, 1)).toBe('0°00′00.0″')
    })
  })

  describe('computeChainageOffset (左负右正 in NE convention)', () => {
    it('computes exact chainage and signed lateral offset (left negative, right positive)', () => {
      // Alignment goes due North from N=0,E=0 (K1+000) to N=100,E=0 (K1+100), then due East to N=100,E=100 (K1+200)
      const res = computeChainageOffset({
        alignment: [
          { chainageM: 1000, x: 0, y: 0 },
          { chainageM: 1100, x: 100, y: 0 },
          { chainageM: 1200, x: 100, y: 100 }
        ],
        targets: [
          { id: 'LEFT_1', x: 40, y: -5 },
          { id: 'RIGHT_1', x: 40, y: 8 },
          { id: 'RIGHT_SEG2', x: 94, y: 50 }, // facing East, South (lower N) is RIGHT (+6m)
          { id: 'LEFT_SEG2', x: 106, y: 50 }   // facing East, North (higher N) is LEFT (-6m)
        ]
      })

      expect(res.results[0]).toMatchObject({
        pointId: 'LEFT_1',
        chainageM: 1040,
        chainageFormatted: 'K1+040.000',
        signedOffsetM: -5,
        side: 'left'
      })
      expect(res.results[1]).toMatchObject({
        pointId: 'RIGHT_1',
        chainageM: 1040,
        signedOffsetM: 8,
        side: 'right'
      })
      expect(res.results[2]).toMatchObject({
        pointId: 'RIGHT_SEG2',
        chainageM: 1150,
        signedOffsetM: 6,
        side: 'right'
      })
      expect(res.results[3]).toMatchObject({
        pointId: 'LEFT_SEG2',
        chainageM: 1150,
        signedOffsetM: -6,
        side: 'left'
      })
    })
  })

  describe('evaluateShieldGuidance', () => {
    it('computes head/tail deviations with design grade compensation, pitch/yaw/roll and diverging trend warning', () => {
      // Design axis heading due North (az=0°), reference at N=100, E=50, Z=-10, upward grade +20‰ (+0.02 m/m)
      // Shield length 10m centered at N=100, tail at N=95, head at N=105
      // Horizontal: tail E=50.020 (+20mm right), head E=50.045 (+45mm right) -> diverging right, center +32.5mm
      // Vertical: design Z at tail(s=-5) = -10.100, at head(s=+5) = -9.900; shield matches exact design grade (0mm vertical dev!)
      const res = evaluateShieldGuidance({
        ringNumber: 328,
        chainage: 'K5+328.000',
        headPosition: { x: 105, y: 50.045, z: -9.9 },
        tailPosition: { x: 95, y: 50.02, z: -10.1 },
        designAxis: { x: 100, y: 50, z: -10, azimuthDeg: 0, gradePermille: 20 },
        rollDeg: 1.2,
        horizontalLimitMm: 50,
        verticalLimitMm: 50,
        history: [
          { ringNumber: 325, horizontalDevMm: 20, verticalDevMm: 0 },
          { ringNumber: 326, horizontalDevMm: 24, verticalDevMm: 0 },
          { ringNumber: 327, horizontalDevMm: 28, verticalDevMm: 0 },
          { ringNumber: 328, horizontalDevMm: 32.5, verticalDevMm: 0 }
        ]
      })

      expect(res.centerDeviation.horizontalMm).toBeCloseTo(32.5, 1)
      expect(res.centerDeviation.verticalMm).toBeCloseTo(0, 1)
      expect(res.headDeviation.horizontalMm).toBeCloseTo(45, 1)
      expect(res.tailDeviation.horizontalMm).toBeCloseTo(20, 1)
      expect(res.headDeviation.verticalMm).toBeCloseTo(0, 1)
      expect(res.tailDeviation.verticalMm).toBeCloseTo(0, 1)
      expect(res.attitude.gradePermille).toBeCloseTo(20, 1)
      expect(res.attitude.rollDeg).toBe(1.2)
      expect(res.trend.horizontal).toBe('diverging')
      expect(res.trend.trendWarning).toBe(true)
      expect(res.alerts.horizontal).toBe('warning')
      expect(res.historyForecast?.ringsToHorizontalLimit).toBeLessThanOrEqual(5)
    })
  })

  describe('evaluateCrossSectionOverbreak', () => {
    it('checks overbreak, underbreak, circular wrap-around interpolation and clearance encroachment', () => {
      const res = evaluateCrossSectionOverbreak({
        sectionId: 'DK12+300',
        designProfile: [
          { angleDeg: 0, radiusM: 3.1 },
          { angleDeg: 90, radiusM: 3.1 },
          { angleDeg: 180, radiusM: 3.1 },
          { angleDeg: 270, radiusM: 3.1 }
        ],
        clearanceRadiusM: 2.95,
        overbreakLimitMm: 150,
        underbreakLimitMm: 0,
        clearanceSafetyMarginMm: 50,
        measuredProfile: [
          { angleDeg: 0, radiusM: 3.2, pointId: 'P1' },     // +100mm overbreak (within limit)
          { angleDeg: 90, radiusM: 3.3, pointId: 'P2' },    // +200mm overbreak (exceeded)
          { angleDeg: 180, radiusM: 3.05, pointId: 'P3' },  // -50mm underbreak (exceeded), margin +100mm
          { angleDeg: 350, radiusM: 2.92, pointId: 'P4' }   // -180mm underbreak AND -30mm clearance encroachment!
        ]
      })

      expect(res.overbreakExceededCount).toBe(1)
      expect(res.underbreakExceededCount).toBe(2)
      expect(res.clearanceEncroachmentCount).toBe(1)
      expect(res.maxOverbreak).toMatchObject({ pointId: 'P2', deviationMm: 200 })
      expect(res.maxUnderbreak).toMatchObject({ pointId: 'P4', deviationMm: -180 })
      expect(res.minClearanceMargin).toMatchObject({ pointId: 'P4', marginMm: -30 })
      expect(res.overallStatus).toBe('fail')
    })
  })

  describe('evaluateInclinometerProfile', () => {
    it('accumulates raw A+/A- readings bottom-up and checks GB 50497 0.3%H / 0.6%H limits and daily rate', () => {
      // H = 10m -> Grade 1 limit 0.3%H = 30mm, Grade 2 limit 0.6%H = 60mm
      // gaugeLengthM=0.5, K=50000 -> each delta(combA)=1000 gives 1000/50000*0.5*1000 = 10mm
      const res = evaluateInclinometerProfile({
        pointId: 'CX-01',
        gaugeLengthM: 0.5,
        excavationDepthM: 10,
        pitSafetyGrade: 1,
        elapsedDays: 2,
        initialReadings: [
          { depthM: 2, aPlus: 0, aMinus: 0 },
          { depthM: 4, aPlus: 0, aMinus: 0 },
          { depthM: 6, aPlus: 0, aMinus: 0 },
          { depthM: 8, aPlus: 0, aMinus: 0 }
        ],
        previousReadings: [
          { depthM: 2, aPlus: 0, aMinus: 0 },
          { depthM: 4, aPlus: 800, aMinus: -800 }, // delta=1600 -> 16mm
          { depthM: 6, aPlus: 400, aMinus: -400 }, // delta=800 -> 8mm
          { depthM: 8, aPlus: 0, aMinus: 0 }
        ],
        currentReadings: [
          { depthM: 2, aPlus: 0, aMinus: 0 },       // cum = 32mm
          { depthM: 4, aPlus: 1000, aMinus: -1000 }, // +20mm -> cum = 32mm
          { depthM: 6, aPlus: 600, aMinus: -600 },   // +12mm -> cum = 12mm
          { depthM: 8, aPlus: 0, aMinus: 0 }         // 0mm
        ]
      })

      expect(res.maxDisplacement.valueMm).toBe(32)
      expect(res.gb50497Check.limit03PctHMm).toBe(30)
      expect(res.gb50497Check.limit06PctHMm).toBe(60)
      expect(res.gb50497Check.applicableLimitMm).toBe(30)
      expect(res.gb50497Check.status).toBe('alarm')
      expect(res.maxDailyRate?.rateMmPerDay).toBe(4) // (32 - 24) / 2 = 4 mm/d (> 3mm/d)
    })
  })

  describe('evaluateAxialForce & evaluateWaterLevel', () => {
    it('classifies strut axial force at 60% / 70% / 80% / 100% design-ratio tiers', () => {
      const res = evaluateAxialForce({
        pointId: 'ZL-01',
        strutType: 'steel',
        designForceKn: 1000,
        crossSectionAreaM2: 0.02,
        readings: [
          { timestamp: '2026-05-01T08:00:00Z', value: 550 },
          { timestamp: '2026-05-02T08:00:00Z', value: 620 },
          { timestamp: '2026-05-03T08:00:00Z', value: 730 },
          { timestamp: '2026-05-04T08:00:00Z', value: 840 }
        ]
      })
      expect(res.readings.map((r) => r.alertTier)).toEqual([
        'normal',
        'attention_60',
        'warning_70',
        'alarm_80'
      ])
      expect(res.overallAlertTier).toBe('alarm_80')
      expect(res.thresholdsKn).toEqual({ attention60Kn: 600, warning70Kn: 700, alarm80Kn: 800 })
    })

    it('detects groundwater drawdown rate and cumulative alerts with uplift head check', () => {
      const res = evaluateWaterLevel({
        wellId: 'SW-01',
        groundElevationM: 5.0,
        initialLevelM: 3.0,
        levelType: 'elevation',
        drawdownCumulativeAlertM: 1.0,
        drawdownRateAlertMPerDay: 0.5,
        excavationBottomElevationM: 1.5,
        records: [
          { timestamp: '2026-05-01T00:00:00Z', levelM: 2.7 }, // drawdown 0.3m
          { timestamp: '2026-05-02T00:00:00Z', levelM: 2.1 }, // rate -0.6m/d (alarm!), drawdown 0.9m
          { timestamp: '2026-05-03T00:00:00Z', levelM: 1.8 }  // drawdown 1.2m (alarm!), head above pit +0.3m -> upliftRisk
        ]
      })
      expect(res.maxDrawdownM).toBe(1.2)
      expect(res.maxAbsRateMPerDay).toBe(0.6)
      expect(res.overallStatus).toBe('alarm')
      expect(res.upliftRisk).toBe(true)
    })
  })

  describe('checkSchemeCrossTableConsistency', () => {
    it('flags superseded GB 50026-2007, legacy DJ2, point count mismatches, prefix mismatches, threshold inversions and low frequencies', () => {
      const audit = checkSchemeCrossTableConsistency({
        projectType: 'metro-protection',
        documentText: '监测依据：GB 50026-2007、GB 50911-2013；采用 DJ2 仪器测量导线。',
        workloadTable: [
          { item: '结构沉降', pointCount: 4, pointIdPrefix: 'DB' },
          { item: '隧道收敛', pointCount: 2, pointIdPrefix: 'SL' }
        ],
        layoutTable: [
          { item: '结构沉降', pointIds: ['DB01', 'DB02', 'JC03'], pointIdPrefix: 'DB' },
          { item: '隧道收敛', pointIds: ['SL01', 'SL02'], pointIdPrefix: 'SL' }
        ],
        thresholdTable: [
          { item: '结构沉降', warningValue: 12, alarmValue: 10, controlValue: 10 }
        ],
        frequencyTable: [
          { item: '结构沉降', stage: '施工关键阶段', frequencyPerDay: 0.5 },
          { item: '结构沉降', stage: '报警阶段', frequencyPerDay: 0.25 }
        ]
      })

      expect(audit.passed).toBe(false)
      const codes = audit.findings.map((f) => f.code)
      expect(codes).toContain('superseded_standard_cited')
      expect(codes).toContain('legacy_instrument_designation')
      expect(codes).toContain('cross_table_point_count_mismatch')
      expect(codes).toContain('point_id_prefix_mismatch')
      expect(codes).toContain('threshold_order_invalid')
      expect(codes).toContain('missing_threshold_for_item')
      expect(codes).toContain('key_stage_frequency_below_norm')
      expect(codes).toContain('alert_frequency_lower_than_normal')
      expect(codes).toContain('missing_frequency_for_item')
    })

    it('passes cleanly for a fully consistent scheme citing active standards', () => {
      const audit = checkSchemeCrossTableConsistency({
        projectType: 'metro-protection',
        documentText: '依据 GB 50911-2013、CJJ/T 202-2013、GB 50026-2020 编制本监测方案。',
        workloadTable: [
          { item: '结构沉降', pointCount: 2, pointIdPrefix: 'DB' }
        ],
        layoutTable: [
          { item: '结构沉降', pointIds: ['DB01', 'DB02'], pointIdPrefix: 'DB' }
        ],
        thresholdTable: [
          { item: '结构沉降', warningValue: 7, alarmValue: 8, controlValue: 10, rateWarning: 1.5, rateAlarm: 2.0 }
        ],
        frequencyTable: [
          { item: '结构沉降', stage: '施工关键阶段', frequencyPerDay: 1 },
          { item: '结构沉降', stage: '报警阶段', frequencyPerDay: 2 }
        ]
      })

      expect(audit.passed).toBe(true)
      expect(audit.summary.errorCount).toBe(0)
      expect(audit.summary.warningCount).toBe(0)
    })
  })

  describe('registerSurveyFieldCalcRoutes — v0.7.0 REST API endpoints', () => {
    const token = 'test-secret-token'
    const mockRuntime = {
      runtimeToken: token,
      insecure: false
    } as unknown as ServerRuntime

    function createRouter(): Router {
      const router = new Router()
      registerSurveyFieldCalcRoutes(router, mockRuntime)
      return router
    }

    async function invoke(router: Router, path: string, body: unknown, authorized = true) {
      const matched = router.match('POST', path)
      expect(matched).toBeDefined()
      const headers = new Headers({ 'content-type': 'application/json' })
      if (authorized) headers.set('authorization', `Bearer ${token}`)
      const req = new Request(`http://localhost${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      })
      const res = await matched!.handler(req, { params: matched!.params })
      if (res instanceof Response) {
        return { status: res.status, body: (await res.json()) as Record<string, unknown> }
      }
      const parsedBody = typeof res.body === 'string' ? JSON.parse(res.body) : res.body
      return { status: res.status, body: parsedBody as Record<string, unknown> }
    }

    it('rejects unauthorized requests with 401 and exercises all 13 field-calc / coordinate / interop endpoints', async () => {
      const router = createRouter()

      // Unauthorized check
      const unauth = await invoke(router, '/v1/engineering/field-calc/polar-stakeout', {}, false)
      expect(unauth.status).toBe(401)

      // 1. polar-stakeout
      const polar = await invoke(router, '/v1/engineering/field-calc/polar-stakeout', {
        station: { id: 'S1', x: 1000, y: 500 },
        backsight: { id: 'BS1', x: 1100, y: 500 },
        targets: [{ id: 'T1', x: 1000, y: 600 }]
      })
      expect(polar.status).toBe(200)
      expect((polar.body.result as { targets: Array<{ azimuthDeg: number }> }).targets[0]!.azimuthDeg).toBe(90)

      // 2-4. alignment-forward, alignment-inverse, alignment-landxml
      const alignment = {
        name: 'RouteA',
        jdChain: {
          start: { n: 0, e: 0, stationM: 0 },
          jds: [{ id: 'JD1', n: 300, e: 0, radiusM: 400, spiralInLengthM: 60, spiralOutLengthM: 60 }],
          end: { n: 500, e: 250 }
        },
        verticalVpis: [
          { stationM: 0, elevationM: 10 },
          { stationM: 300, elevationM: 16, curveRadiusM: 3000 },
          { stationM: 650, elevationM: 12.5 }
        ]
      }
      const fwd = await invoke(router, '/v1/engineering/field-calc/alignment-forward', {
        alignment,
        stationM: 220,
        lateralOffsetM: 3.5
      })
      expect(fwd.status).toBe(200)
      const fwdPt = fwd.body.result as { n: number; e: number; continuousS: number }

      const inv = await invoke(router, '/v1/engineering/field-calc/alignment-inverse', {
        alignment,
        target: { n: fwdPt.n, e: fwdPt.e }
      })
      expect(inv.status).toBe(200)
      const invPt = inv.body.result as { continuousS: number; signedOffsetM: number }
      expect(Math.abs(invPt.continuousS - 220)).toBeLessThan(1e-5)
      expect(Math.abs(invPt.signedOffsetM - 3.5)).toBeLessThan(1e-5)

      const lxmlExp = await invoke(router, '/v1/engineering/field-calc/alignment-landxml', {
        action: 'export',
        alignment
      })
      expect(lxmlExp.status).toBe(200)
      const lxmlImp = await invoke(router, '/v1/engineering/field-calc/alignment-landxml', {
        action: 'import',
        xml: lxmlExp.body.xml
      })
      expect(lxmlImp.status).toBe(200)

      // 5. shield-attitude
      const shield = await invoke(router, '/v1/engineering/field-calc/shield-attitude', {
        ringNumber: 100,
        headPosition: { x: 105, y: 50.02, z: -10 },
        tailPosition: { x: 95, y: 50.01, z: -10 },
        designAxis: { x: 100, y: 50, z: -10, azimuthDeg: 0, gradePermille: 0 }
      })
      expect(shield.status).toBe(200)

      // 6. section-overbreak
      const sec = await invoke(router, '/v1/engineering/field-calc/section-overbreak', {
        sectionId: 'K1+000',
        designRadiusM: 3.1,
        clearanceRadiusM: 2.95,
        measuredProfile: [{ angleDeg: 0, radiusM: 3.15, pointId: 'P1' }]
      })
      expect(sec.status).toBe(200)

      // 7. geotech-check
      const geo = await invoke(router, '/v1/engineering/field-calc/geotech-check', {
        kind: 'axial-force',
        payload: {
          pointId: 'ZL-1',
          strutType: 'steel',
          designForceKn: 1000,
          readings: [{ timestamp: '2026-05-01T00:00:00Z', value: 750 }]
        }
      })
      expect(geo.status).toBe(200)
      expect((geo.body.result as { overallAlertTier: string }).overallAlertTier).toBe('warning_70')

      // 8-9. coordinate-workbench fit & transform
      const fit = await invoke(router, '/v1/engineering/coordinate-workbench/fit', {
        mode: 'similarity-2d',
        controls: [
          { id: 'C1', sourceX: 0, sourceY: 0, targetX: 10, targetY: 20, sigma: 0.001 },
          { id: 'C2', sourceX: 100, sourceY: 0, targetX: 110, targetY: 20, sigma: 0.001 },
          { id: 'C3', sourceX: 0, sourceY: 100, targetX: 10, targetY: 120, sigma: 0.001 }
        ]
      })
      expect(fit.status).toBe(200)
      const params2d = (fit.body.result as { parameters: Record<string, number> }).parameters

      const xform = await invoke(router, '/v1/engineering/coordinate-workbench/transform', {
        mode: 'similarity-2d',
        parameters: params2d,
        points: [{ id: 'T1', x: 50, y: 50 }]
      })
      expect(xform.status).toBe(200)
      expect((xform.body.results as Array<{ x: number; y: number }>)[0]!.x).toBeCloseTo(60, 6)

      // 10. height-fit
      const hfit = await invoke(router, '/v1/engineering/coordinate-workbench/height-fit', {
        controls: [
          { id: 'B1', x: 0, y: 0, sourceHeight: 100, targetHeight: 100.5, sigma: 0.002 },
          { id: 'B2', x: 100, y: 0, sourceHeight: 100, targetHeight: 100.6, sigma: 0.002 },
          { id: 'B3', x: 0, y: 100, sourceHeight: 100, targetHeight: 100.4, sigma: 0.002 },
          { id: 'B4', x: 100, y: 100, sourceHeight: 100, targetHeight: 100.5, sigma: 0.002 }
        ],
        targets: [{ id: 'H1', x: 50, y: 50, sourceHeight: 100 }]
      })
      expect(hfit.status).toBe(200)
      expect((hfit.body.targetResults as Array<{ targetHeight: number }>)[0]!.targetHeight).toBeCloseTo(100.5, 6)

      // 11. gauss-reduction (30 km off central meridian -> ~1.1 cm/km <= 2.5 cm/km spec!)
      const gauss = await invoke(router, '/v1/engineering/coordinate-workbench/gauss-reduction', {
        operation: 'combined',
        from: { x: 3320000, y: 530000 },
        to: { x: 3325000, y: 531000 },
        falseEastingM: 500000,
        groundNormalHeightM: 200,
        offsetElevationM: 200
      })
      expect(gauss.status).toBe(200)
      expect((gauss.body.distance as { withinSpec: boolean }).withinSpec).toBe(true)

      // 12-13. export-cass-dat & export-cosa-in3
      const cass = await invoke(router, '/v1/engineering/interop/export-cass-dat', {
        points: [{ id: 'CP1', code: 'KZD', x: 3320000, y: 500100, height: 42.5 }]
      })
      expect(cass.status).toBe(200)
      expect(String(cass.body.content)).toContain('CP1,KZD,500100.0000,3320000.0000,42.5000')

      const in3 = await invoke(router, '/v1/engineering/interop/export-cosa-in3', {
        priors: { directionSigmaArcSec: 1, zenithSigmaArcSec: 2, distanceFixedMm: 1, distancePpm: 1 },
        knownPoints: [{ id: 'K1', x: 1000, y: 2000, height: 50 }],
        stations: [{ stationId: 'S1', instrumentHeightM: 1.5, observations: [{ targetId: 'K1', directionRad: 0 }] }]
      })
      expect(in3.status).toBe(200)
      expect(String(in3.body.content)).toContain('K1,1000.0000,2000.0000,50.0000,1,1')
    })
  })
})
