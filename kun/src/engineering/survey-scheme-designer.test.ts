import { describe, expect, it } from 'vitest'
import {
  computeHorizontalAlignmentCurve,
  computeVerticalCurveElevation,
  designMonitoringScheme,
  exportStakeoutControllerText
} from './survey-scheme-designer.js'

describe('survey-scheme-designer', () => {
  it('derives protection grades deterministically according to CJJ/T 202 and GB 50497 rules', () => {
    const special = designMonitoringScheme({
      projectName: '下穿既有线盾构工程',
      lineType: 'underground-shield',
      externalWorkType: 'shield-crossing',
      minClearanceM: 4.5,
      influenceLengthM: 120
    })
    expect(special.protectionGrade).toBe('特级')
    expect(special.protectionGradeCode).toBe('special')
    expect(special.monitoringItems.some((i) => i.code === 'JLS')).toBe(true)

    const grade1ByDepth = designMonitoringScheme({
      projectName: '邻近深基坑项目',
      lineType: 'underground-shield',
      externalWorkType: 'deep-excavation',
      minClearanceM: 22,
      excavationDepthM: 14,
      influenceLengthM: 150
    })
    expect(grade1ByDepth.protectionGrade).toBe('一级')
    expect(grade1ByDepth.protectionGradeCode).toBe('grade-1')
    expect(grade1ByDepth.monitoringItems.some((i) => i.code === 'CX')).toBe(true)

    const grade2 = designMonitoringScheme({
      projectName: '二级保护区桩基工程',
      lineType: 'elevated-viaduct',
      externalWorkType: 'pile-foundation',
      minClearanceM: 24,
      influenceLengthM: 120
    })
    expect(grade2.protectionGrade).toBe('二级')
    expect(grade2.protectionGradeCode).toBe('grade-2')

    const grade3 = designMonitoringScheme({
      projectName: '外侧三级保护区项目',
      lineType: 'underground-station',
      externalWorkType: 'pile-foundation',
      minClearanceM: 42,
      influenceLengthM: 100
    })
    expect(grade3.protectionGrade).toBe('三级')
    expect(grade3.protectionGradeCode).toBe('grade-3')
  })

  it('generates TB 10601 7-digit CPIII codes, blank signoffs, current standards, and 4 Markdown tables', () => {
    const hsr = designMonitoringScheme({
      projectName: '某高铁无砟轨道保护区精测方案',
      projectCode: 'HSR-CP3-2026',
      lineType: 'hsr-ballastless',
      externalWorkType: 'deep-excavation',
      minClearanceM: 12,
      excavationDepthM: 11,
      influenceLengthM: 300,
      startMileage: 'DK18+200',
      cp3SpacingM: 60
    })

    expect(hsr.templateKind).toBe('control-design-book')
    const cp3Item = hsr.monitoringItems.find((i) => i.code === 'CP3')!
    expect(cp3Item).toBeDefined()
    expect(cp3Item.pointIds.length).toBeGreaterThanOrEqual(10)
    // TB 10601 7-digit odd/even pairs
    expect(cp3Item.pointIds[0]).toMatch(/^\d{7}$/)
    expect(Number(cp3Item.pointIds[0]) % 2).toBe(1)
    expect(Number(cp3Item.pointIds[1]) % 2).toBe(0)

    // Blank sign-off roles strictly preserved
    expect(hsr.projectProfile.signoffRoles).toEqual({
      preparedBy: '',
      checkedBy: '',
      reviewedBy: '',
      approvedBy: ''
    })

    // Point count consistency
    const sumItems = hsr.projectProfile.monitoringItems.reduce((s, item) => s + item.pointCount, 0)
    expect(hsr.projectProfile.pointCountSummary.monitoringPoints).toBe(sumItems)
    expect(hsr.projectProfile.pointCountSummary.totalPoints).toBe(
      sumItems +
        hsr.projectProfile.pointCountSummary.controlPoints +
        hsr.projectProfile.pointCountSummary.benchmarkPoints
    )

    // Zero superseded standards
    const joinedStandards = hsr.standards.join(' ')
    expect(joinedStandards).toContain('TB 10601-2022')
    expect(joinedStandards).not.toContain('GB 50026-2007')
    expect(joinedStandards).not.toContain('GB 50497-2009')

    // All 4 Markdown tables generated
    expect(hsr.markdownTables.layoutTableMd).toContain('### 测点布设表')
    expect(hsr.markdownTables.thresholdTableMd).toContain('### 控制指标表')
    expect(hsr.markdownTables.frequencyTableMd).toContain('### 监测频率表')
    expect(hsr.markdownTables.instrumentWorkloadTableMd).toContain('### 仪器配置与工作量估算表')
  })

  it('computes symmetric and asymmetric horizontal alignment curves with C1 continuity and deflection closure', () => {
    // Symmetric right-turn curve
    const sym = computeHorizontalAlignmentCurve({
      jdX: 1_000,
      jdY: 2_000,
      jdChainageM: 1_500,
      startAzimuthDeg: 30,
      deflectionAngleDeg: 40,
      turnDirection: 'right',
      radiusM: 400,
      spiralLength1M: 80,
      spiralLength2M: 80,
      lateralOffsetsM: [-3, 0, 3]
    })

    // Deflection closure
    expect(sym.elements.endAzimuthDeg).toBeCloseTo(70, 5)
    expect(sym.elements.tangent1M).toBeCloseTo(sym.elements.tangent2M, 4)
    expect(sym.keyStations.ZH.azimuthDeg).toBeCloseTo(30, 5)
    expect(sym.keyStations.HZ.azimuthDeg).toBeCloseTo(70, 5)

    // HY, QZ, YH must all lie on circle of radius R centered at circleCenter
    const { circleCenter, HY, QZ, YH, ZH, HZ } = sym.keyStations
    expect(Math.hypot(HY.x - circleCenter.x, HY.y - circleCenter.y)).toBeCloseTo(400, 3)
    expect(Math.hypot(QZ.x - circleCenter.x, QZ.y - circleCenter.y)).toBeCloseTo(400, 3)
    expect(Math.hypot(YH.x - circleCenter.x, YH.y - circleCenter.y)).toBeCloseTo(400, 3)

    // Verify continuity across HY and YH junctions (±0.001 m) for asymmetric left-turn curve!
    const asym = computeHorizontalAlignmentCurve({
      jdX: 5_000,
      jdY: 3_000,
      jdChainageM: 2_000,
      startAzimuthDeg: 100,
      deflectionAngleDeg: 45,
      turnDirection: 'left',
      radiusM: 350,
      spiralLength1M: 60,
      spiralLength2M: 90
    })
    expect(asym.elements.endAzimuthDeg).toBeCloseTo(55, 5)

    const eps = 1e-3
    const probe = computeHorizontalAlignmentCurve({
      jdX: 5_000,
      jdY: 3_000,
      jdChainageM: 2_000,
      startAzimuthDeg: 100,
      deflectionAngleDeg: 45,
      turnDirection: 'left',
      radiusM: 350,
      spiralLength1M: 60,
      spiralLength2M: 90,
      chainagesM: [
        asym.keyStations.HY.chainageM - eps,
        asym.keyStations.HY.chainageM + eps,
        asym.keyStations.YH.chainageM - eps,
        asym.keyStations.YH.chainageM + eps
      ]
    })

    const [hyBefore, hyAfter, yhBefore, yhAfter] = probe.points
    expect(Math.hypot(hyAfter!.x - hyBefore!.x, hyAfter!.y - hyBefore!.y)).toBeCloseTo(2 * eps, 3)
    expect(Math.hypot(yhAfter!.x - yhBefore!.x, yhAfter!.y - yhBefore!.y)).toBeCloseTo(2 * eps, 3)
    expect(Math.abs(hyAfter!.azimuthDeg - hyBefore!.azimuthDeg)).toBeLessThan(0.01)
    expect(Math.abs(yhAfter!.azimuthDeg - yhBefore!.azimuthDeg)).toBeLessThan(0.01)

    // Verify lateral offsets at ZH (azimuth 30°): right-normal is (-sin30, +cos30) = (-0.5, +0.866025)
    const zhRight = sym.points.find((p) => p.pointId === 'ZH_R3')!
    const zhLeft = sym.points.find((p) => p.pointId === 'ZH_L3')!
    expect(zhRight.x - ZH.x).toBeCloseTo(-3 * Math.sin((30 * Math.PI) / 180), 3)
    expect(zhRight.y - ZH.y).toBeCloseTo(3 * Math.cos((30 * Math.PI) / 180), 3)
    expect(zhLeft.x - ZH.x).toBeCloseTo(3 * Math.sin((30 * Math.PI) / 180), 3)
    expect(zhLeft.y - ZH.y).toBeCloseTo(-3 * Math.cos((30 * Math.PI) / 180), 3)
    expect(HZ.chainageM).toBeCloseTo(ZH.chainageM + sym.elements.totalCurveLengthM, 4)
  })

  it('computes parabolic vertical curve elevations with exact symmetry and external distance', () => {
    const crest = computeVerticalCurveElevation({
      vpiChainageM: 1_000,
      vpiElevationM: 25.0,
      grade1Permille: 12,
      grade2Permille: -8,
      radiusM: 4_000,
      chainagesM: [950, 960, 980, 1_000, 1_020, 1_040, 1_050]
    })

    // |omega| = 0.020, L = 80m, T = 40m, E = 40^2 / (2*4000) = 0.200m
    expect(crest.curveType).toBe('crest')
    expect(crest.curveLengthM).toBeCloseTo(80, 4)
    expect(crest.tangentLengthM).toBeCloseTo(40, 4)
    expect(crest.externalDistanceM).toBeCloseTo(0.2, 5)
    expect(crest.bvc.chainageM).toBeCloseTo(960, 4)
    expect(crest.evc.chainageM).toBeCloseTo(1_040, 4)
    expect(crest.vpi.curveElevationM).toBeCloseTo(24.8, 4)

    const p980 = crest.points.find((p) => p.chainageM === 980)!
    const p1020 = crest.points.find((p) => p.chainageM === 1_020)!
    // Symmetric tangent offsets around VPI: x = 20 -> y = -20^2 / 8000 = -0.05m
    expect(p980.tangentOffsetM).toBeCloseTo(-0.05, 5)
    expect(p1020.tangentOffsetM).toBeCloseTo(-0.05, 5)

    // Sag curve has positive tangent offset
    const sag = computeVerticalCurveElevation({
      vpiChainageM: 500,
      vpiElevationM: 10.0,
      grade1Permille: -10,
      grade2Permille: 10,
      radiusM: 5_000,
      chainagesM: [500]
    })
    expect(sag.curveType).toBe('sag')
    expect(sag.points[0]!.tangentOffsetM).toBeCloseTo(0.25, 5)
    expect(sag.points[0]!.designElevationM).toBeCloseTo(10.25, 4)
  })

  it('exports field-controller stakeout files in CSV, Leica GSI-16, and Trimble CSV formats', () => {
    const sample = [
      {
        pointId: 'ZH',
        chainageFormatted: 'K1+200.000',
        offsetM: 0,
        x: 3_456_789.1234,
        y: 512_345.6789,
        elevationM: 12.3456,
        azimuthDeg: 45.0,
        code: 'CL'
      }
    ]

    const csv = exportStakeoutControllerText(sample, 'csv')
    expect(csv).toContain('PointID,Chainage,Offset_m,X_North_m,Y_East_m,Elevation_m')
    expect(csv).toContain('ZH,K1+200.000,0.000,3456789.1234,512345.6789,12.3456')

    const gsi = exportStakeoutControllerText(sample, 'leica-gsi')
    // WI 11 = PointID, 81 = Easting Y (5123456789), 82 = Northing X (34567891234), 83 = Elev (123456)
    expect(gsi).toContain('*110001+00000000000000ZH')
    expect(gsi).toContain('81..10+0000005123456789')
    expect(gsi).toContain('82..10+0000034567891234')
    expect(gsi).toContain('83..10+0000000000123456')

    const trimble = exportStakeoutControllerText(sample, 'trimble-csv')
    expect(trimble).toContain('Point,Northing,Easting,Elevation,Code')
    expect(trimble).toContain('ZH,3456789.1234,512345.6789,12.3456,CL')
  })
})
