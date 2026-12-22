import { describe, expect, it } from 'vitest'
import {
  analyzeLaserScanCrossSection,
  buildSyntheticLasBuffer,
  generateSyntheticShieldScanPoints,
  parseLasPointCloud,
  parsePointCloudText,
  REGISTRATION_MAX_RESIDUAL_LIMIT_MM,
  REGISTRATION_RMSE_LIMIT_MM,
  slicePointCloudAlongCenterline
} from './survey-laser-scan-convergence.js'

describe('survey-laser-scan-convergence (3D Laser Scan Cross-Section Convergence & Clearance Engine)', () => {
  it('recovers exact ellipse geometry on synthetic deformed metro shield ring (ΔDh = +16mm, ΔDv = -16mm)', () => {
    const designRadiusM = 2.75 // 5.50 m inner diameter
    const scanPoints = generateSyntheticShieldScanPoints({
      designRadiusM,
      deltaDhMm: 16,
      deltaDvMm: -16,
      pointCount: 120
    })

    const res = analyzeLaserScanCrossSection({
      sectionId: 'K12+350 环#218',
      designRadiusM,
      registrationCheckpoints: [
        { id: 'CP-1', residualMm: 0.8 },
        { id: 'CP-2', residualMm: -1.1 },
        { id: 'CP-3', residualMm: 1.4 },
        { id: 'CP-4', residualMm: -0.9 }
      ],
      scanPoints
    })

    expect(res.registrationPassed).toBe(true)
    expect(res.registration.rmseMm).toBeCloseTo(1.0747, 3)
    expect(res.registration.maxResidualMm).toBe(1.4)
    expect(res.blockingWarnings).toHaveLength(0)

    // Exact ellipse parameters: a = 2.758m, b = 2.742m, Dh = 5.516m, Dv = 5.484m
    expect(res.cx).toBeCloseTo(0, 5)
    expect(res.cz).toBeCloseTo(0, 5)
    expect(res.semiMajorM).toBeCloseTo(2.758, 5)
    expect(res.semiMinorM).toBeCloseTo(2.742, 5)
    expect(res.horizontalDiameterM).toBeCloseTo(5.516, 5)
    expect(res.verticalDiameterM).toBeCloseTo(5.484, 5)
    expect(res.horizontalConvergenceMm).toBeCloseTo(16.0, 2)
    expect(res.verticalConvergenceMm).toBeCloseTo(-16.0, 2)
    expect(res.ellipticityPermille).toBeCloseTo(((2.758 - 2.742) / 2.75) * 1000, 2)
    expect(res.ellipse.fitRmseMm).toBeLessThan(0.05)

    // Radial deviation extremes: +/- 8mm
    expect(res.maxEncroachmentMm).toBeCloseTo(8.0, 2)
    expect(res.maxOverbreakMm).toBeCloseTo(8.0, 2)
    expect(res.clearancePassed).toBe(true)
    // |16mm| >= 10mm warning, < 20mm alarm
    expect(res.convergenceAlertState).toBe('warning')
    expect(res.overallStatus).toBe('warning')

    // SVG validity check
    expect(res.crossSectionSvg.startsWith('<svg ')).toBe(true)
    expect(res.crossSectionSvg.endsWith('</svg>')).toBe(true)
    expect(res.crossSectionSvg).toContain('K12+350 环#218')
    expect(res.crossSectionSvg).toContain('拼接检核通过')
    expect(res.crossSectionSvg).toContain('+16.00 mm')
    expect(res.crossSectionSvg).toContain('-16.00 mm')
    expect(res.crossSectionSvg).toContain('<polyline')
  })

  it('recovers shifted center and tilted major axis angle accurately', () => {
    const scanPoints = generateSyntheticShieldScanPoints({
      designRadiusM: 2.75,
      deltaDhMm: 24,
      deltaDvMm: -20,
      centerOffsetXM: 0.012,
      centerOffsetZM: -0.008,
      tiltAngleDeg: 25,
      pointCount: 144
    })

    const res = analyzeLaserScanCrossSection({
      sectionId: 'K14+020 环#510',
      designRadiusM: 2.75,
      registrationCheckpoints: [
        { id: 'T1', residualMm: 0.9 },
        { id: 'T2', residualMm: 1.2 },
        { id: 'T3', residualMm: -1.0 }
      ],
      scanPoints
    })

    expect(res.registrationPassed).toBe(true)
    expect(res.cx).toBeCloseTo(0.012, 4)
    expect(res.cz).toBeCloseTo(-0.008, 4)
    expect(res.semiMajorM).toBeCloseTo(2.762, 4)
    expect(res.semiMinorM).toBeCloseTo(2.74, 4)
    expect(res.tiltAngleDeg).toBeCloseTo(25, 1)
    expect(res.convergenceAlertState).toBe('alarm')
    expect(res.overallStatus).toBe('alarm')
  })

  it('supports polar scan points and rejects gross 3-sigma outliers (e.g., tunnel cable bracket)', () => {
    const designRadiusM = 2.75
    const a = 2.758 // +16 mm horizontal diameter
    const b = 2.742 // -16 mm vertical diameter
    const polarPoints = Array.from({ length: 120 }, (_, i) => {
      const angleDeg = (i / 120) * 360
      const rad = (angleDeg * Math.PI) / 180
      // Exact polar radius of axis-aligned ellipse: r(θ) = ab / sqrt((b cos θ)^2 + (a sin θ)^2)
      let radiusM = (a * b) / Math.hypot(b * Math.cos(rad), a * Math.sin(rad))
      // Inject 1 single gross bracket outlier (-140 mm inward) at index 15 (45 deg)
      if (i === 15) {
        radiusM -= 0.14
      }
      return { angleDeg, radiusM }
    })

    const res = analyzeLaserScanCrossSection({
      sectionId: 'K15+100 环#600',
      designRadiusM,
      registrationCheckpoints: [
        { id: 'B1', residualMm: 0.6 },
        { id: 'B2', residualMm: 0.8 },
        { id: 'B3', residualMm: -0.7 }
      ],
      scanPoints: polarPoints
    })

    expect(res.outlierCount).toBe(1)
    expect(res.inlierCount).toBe(119)
    expect(res.horizontalConvergenceMm).toBeCloseTo(16.0, 1)
    expect(res.verticalConvergenceMm).toBeCloseTo(-16.0, 1)
    // Outlier should NOT pollute maxEncroachmentMm!
    expect(res.maxEncroachmentMm).toBeCloseTo(8.0, 1)
  })

  it('blocks evaluation with REGISTRATION_EXCEEDED when checkpoint RMSE > 2.0mm or max residual > 3.0mm', () => {
    const scanPoints = generateSyntheticShieldScanPoints({
      designRadiusM: 2.75,
      deltaDhMm: 6,
      deltaDvMm: -6,
      pointCount: 72
    })

    // Case 1: RMSE > 2.0mm (all residuals 2.3mm -> RMSE = 2.3mm > 2.0mm)
    const highRmse = analyzeLaserScanCrossSection({
      sectionId: 'K12+500 环#240',
      designRadiusM: 2.75,
      registrationCheckpoints: [
        { id: 'CP-1', residualMm: 2.3 },
        { id: 'CP-2', residualMm: -2.4 },
        { id: 'CP-3', residualMm: 2.2 }
      ],
      scanPoints
    })

    expect(highRmse.registration.rmseLimitMm).toBe(REGISTRATION_RMSE_LIMIT_MM)
    expect(highRmse.registration.maxResidualLimitMm).toBe(REGISTRATION_MAX_RESIDUAL_LIMIT_MM)
    expect(highRmse.registration.rmseMm).toBeGreaterThan(2.0)
    expect(highRmse.registrationPassed).toBe(false)
    expect(highRmse.overallStatus).toBe('blocked')
    expect(highRmse.warnings.some((w) => w.code === 'REGISTRATION_EXCEEDED' && w.severity === 'blocking')).toBe(true)
    expect(highRmse.blockingWarnings.join(' ')).toContain('REGISTRATION_EXCEEDED')
    expect(highRmse.crossSectionSvg).toContain('拼接超限阻断')

    // Case 2: RMSE <= 2.0mm but single checkpoint > 3.0mm (e.g., [0.5, 0.5, 0.5, 3.4] => RMSE = 1.75 <= 2.0, max = 3.4 > 3.0)
    const highSingle = analyzeLaserScanCrossSection({
      sectionId: 'K12+510 环#242',
      designRadiusM: 2.75,
      registrationCheckpoints: [
        { id: 'CP-1', residualMm: 0.5 },
        { id: 'CP-2', residualMm: 0.5 },
        { id: 'CP-3', residualMm: 0.5 },
        { id: 'CP-BAD', residualMm: 3.4 }
      ],
      scanPoints
    })

    expect(highSingle.registration.rmseMm).toBeLessThanOrEqual(2.0)
    expect(highSingle.registration.maxResidualMm).toBe(3.4)
    expect(highSingle.registration.exceededCheckpointIds).toEqual(['CP-BAD'])
    expect(highSingle.registrationPassed).toBe(false)
    expect(highSingle.overallStatus).toBe('blocked')
    expect(highSingle.warnings.some((w) => w.code === 'REGISTRATION_EXCEEDED')).toBe(true)
  })

  it('detects clearance limit exceedance and escapes XML special characters in SVG', () => {
    const scanPoints = generateSyntheticShieldScanPoints({
      designRadiusM: 2.75,
      deltaDhMm: 60,
      deltaDvMm: -60, // inward 30mm > default clearanceLimitMm 25mm
      pointCount: 72
    })

    const res = analyzeLaserScanCrossSection({
      sectionId: 'K9+100 <左线> & "环#88"',
      designRadiusM: 2.75,
      registrationCheckpoints: [
        { id: 'CP-1', residualMm: 0.7 },
        { id: 'CP-2', residualMm: 0.9 }
      ],
      scanPoints,
      clearanceLimitMm: 25
    })

    expect(res.maxEncroachmentMm).toBeCloseTo(30.0, 1)
    expect(res.clearancePassed).toBe(false)
    expect(res.warnings.some((w) => w.code === 'CLEARANCE_EXCEEDED')).toBe(true)
    expect(res.overallStatus).toBe('alarm')
    expect(res.crossSectionSvg).toContain('&lt;左线&gt; &amp; &quot;环#88&quot;')
    expect(res.crossSectionSvg).not.toContain('<左线>')
  })

  it('parses binary ASPRS .las, ASCII .xyz, and Leica .pts point clouds and slices perpendicular to a 3D centerline', () => {
    // Generate synthetic 3D tunnel tube along Y axis (chainage 0..20m), R=2.75m
    const cloud3d = []
    for (const y of [5.0, 10.0, 15.0]) {
      for (let i = 0; i < 36; i += 1) {
        const ang = (i / 36) * Math.PI * 2
        cloud3d.push({
          x: 2.75 * Math.cos(ang),
          y,
          z: 10.0 + 2.75 * Math.sin(ang),
          intensity: 200
        })
      }
    }

    // 1. Binary LAS round-trip
    const lasBuf = buildSyntheticLasBuffer(cloud3d)
    const parsedLas = parseLasPointCloud(lasBuf)
    expect(parsedLas.format).toBe('las')
    expect(parsedLas.version).toBe('1.2')
    expect(parsedLas.pointCount).toBe(cloud3d.length)
    expect(parsedLas.points[0]!.x).toBeCloseTo(2.75, 3)

    // 2. Leica PTS & XYZ text parsing
    const ptsText = [`${cloud3d.length}`, ...cloud3d.map((p) => `${p.x.toFixed(4)} ${p.y.toFixed(4)} ${p.z.toFixed(4)} 200`)].join('\n')
    const parsedPts = parsePointCloudText(ptsText, 'pts')
    expect(parsedPts.pointCount).toBe(cloud3d.length)

    // 3. Slice along 3D centerline at K0+005, K0+010, K0+015
    const slices = slicePointCloudAlongCenterline(
      parsedLas.points,
      [
        { chainageM: 0, x: 0, y: 0, z: 10 },
        { chainageM: 20, x: 0, y: 20, z: 10 }
      ],
      { chainagesM: [5, 10, 15], sliceThicknessM: 0.4 }
    )
    expect(slices).toHaveLength(3)
    expect(slices[1]!.pointCount).toBe(36)
    // Verify projected 2D cross-section radius matches 2.75m
    const r0 = Math.hypot(slices[1]!.points[0]!.xM, slices[1]!.points[0]!.zM)
    expect(r0).toBeCloseTo(2.75, 2)
  })
})
