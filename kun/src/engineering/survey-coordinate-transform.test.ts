import { describe, expect, it } from 'vitest'
import {
  applyHeightPlane,
  applyHelmert7,
  applyMultiModelHeight,
  applyNonlinearHelmert7,
  applySimilarity2d,
  buildRotationMatrix3d,
  fitHeightPlane,
  fitHelmert7,
  fitMultiModelHeight,
  fitNonlinearHelmert7,
  fitSimilarity2d,
  fitSimilarity2dRobust,
  gaussKrugerForward,
  gaussKrugerInverse,
  resolveEllipsoid
} from './survey-coordinate-transform.js'

describe('coordinate transformation strategies', () => {
  it('SURVEY-GOLDEN-SIMILARITY-2D-001 fits and applies a four-parameter 2-D similarity transform', () => {
    const fitted = fitSimilarity2d([
      { sourceX: 0, sourceY: 0, targetX: 5, targetY: 7, sigma: 0.001 },
      { sourceX: 100, sourceY: 0, targetX: 105, targetY: 7, sigma: 0.001 },
      { sourceX: 0, sourceY: 100, targetX: 5, targetY: 107, sigma: 0.001 }
    ])
    expect(fitted?.parameters).toMatchObject({ tx: expect.closeTo(5, 10), ty: expect.closeTo(7, 10), scale: expect.closeTo(1, 10), rotation: expect.closeTo(0, 10) })
    expect(applySimilarity2d(10, 20, fitted!.parameters)).toEqual({ x: expect.closeTo(15, 10), y: expect.closeTo(27, 10) })
  })

  it('SURVEY-NEG-SIMILARITY-2D-001 rejects an underdetermined four-parameter transform', () => {
    expect(fitSimilarity2d([{ sourceX: 0, sourceY: 0, targetX: 1, targetY: 2, sigma: 1 }])).toBeNull()
  })

  it('SURVEY-GOLDEN-HELMERT-7-001 fits and applies a seven-parameter 3-D Helmert transform', () => {
    const controls = [
      { sourceX: 1000, sourceY: 2000, sourceZ: 3000, targetX: 1000.99, targetY: 1998.004, targetZ: 3003.01, sigma: 0.001 },
      { sourceX: 1100, sourceY: 2000, sourceZ: 3000, targetX: 1100.9902, targetY: 1998.0043, targetZ: 3003.0102, sigma: 0.001 },
      { sourceX: 1000, sourceY: 2100, sourceZ: 3050, targetX: 1000.9896, targetY: 2098.00415, targetZ: 3053.0102, sigma: 0.001 },
      { sourceX: 1050, sourceY: 2070, sourceZ: 3100, targetX: 1050.98969, targetY: 2068.00419, targetZ: 3103.01037, sigma: 0.001 }
    ]
    const fitted = fitHelmert7(controls)
    expect(fitted?.parameters).toMatchObject({ tx: expect.closeTo(1, 7), ty: expect.closeTo(-2, 7), tz: expect.closeTo(3, 7), scale: expect.closeTo(1.000002, 10), rx: expect.closeTo(1e-6, 10), ry: expect.closeTo(-2e-6, 10), rz: expect.closeTo(3e-6, 10) })
    expect(applyHelmert7(1000, 2000, 3000, fitted!.parameters)).toMatchObject({ x: expect.closeTo(1000.99, 7), y: expect.closeTo(1998.004, 7), z: expect.closeTo(3003.01, 7) })
  })

  it('SURVEY-NEG-HELMERT-7-001 rejects an underdetermined seven-parameter transform', () => {
    expect(fitHelmert7([
      { sourceX: 1000, sourceY: 2000, sourceZ: 3000, targetX: 1000.99, targetY: 1998.004, targetZ: 3003.01, sigma: 0.001 },
      { sourceX: 1100, sourceY: 2000, sourceZ: 3000, targetX: 1100.9902, targetY: 1998.0043, targetZ: 3003.0102, sigma: 0.001 }
    ])).toBeNull()
  })

  it('SURVEY-GOLDEN-HEIGHT-FIT-001 fits a non-degenerate height correction plane', () => {
    const controls = [
      { x: 0, y: 0, sourceHeight: 100, targetHeight: 100.5, sigma: 0.001 },
      { x: 100, y: 0, sourceHeight: 100, targetHeight: 100.6, sigma: 0.001 },
      { x: 0, y: 100, sourceHeight: 100, targetHeight: 100.3, sigma: 0.001 },
      { x: 100, y: 100, sourceHeight: 100, targetHeight: 100.4, sigma: 0.001 }
    ]
    const fitted = fitHeightPlane(controls)
    expect(fitted?.parameters).toMatchObject({ offset: expect.closeTo(0.5, 10), slopeX: expect.closeTo(0.001, 10), slopeY: expect.closeTo(-0.002, 10) })
    expect(applyHeightPlane(50, 50, 100, fitted!.parameters)).toBeCloseTo(100.45, 10)
  })

  it('SURVEY-NEG-HEIGHT-FIT-001 rejects collinear height controls', () => {
    expect(fitHeightPlane([
      { x: 0, y: 0, sourceHeight: 100, targetHeight: 100.5, sigma: 1 },
      { x: 1, y: 1, sourceHeight: 100, targetHeight: 100.5, sigma: 1 },
      { x: 2, y: 2, sourceHeight: 100, targetHeight: 100.5, sigma: 1 }
    ])).toBeNull()
  })

  it('SURVEY-GOLDEN-GAUSS-FORWARD-001 performs a CGCS2000 Gauss-Kruger forward conversion', () => {
    const ellipsoid = resolveEllipsoid('CGCS2000')!
    const projected = gaussKrugerForward(30, 120.5, 120, ellipsoid)
    expect(projected.x).toBeCloseTo(3320218.650437519, 6)
    expect(projected.y).toBeCloseTo(48243.44860616793, 6)
  })

  it('SURVEY-NEG-GAUSS-FORWARD-001 rejects an unsupported forward ellipsoid', () => {
    expect(resolveEllipsoid('unsupported-forward-datum')).toBeNull()
  })

  it('SURVEY-GOLDEN-GAUSS-INVERSE-001 performs a CGCS2000 Gauss-Kruger inverse conversion', () => {
    const ellipsoid = resolveEllipsoid('CGCS2000')!
    const geodetic = gaussKrugerInverse(3320218.650437519, 48243.44860616793, 120, ellipsoid)
    expect(geodetic.latitude).toBeCloseTo(30, 8)
    expect(geodetic.longitude).toBeCloseTo(120.5, 8)
  })

  it('SURVEY-NEG-GAUSS-INVERSE-001 rejects an unsupported inverse ellipsoid', () => {
    expect(resolveEllipsoid('unsupported-inverse-datum')).toBeNull()
  })
})

describe('v0.7.0 nonlinear 7-parameter transform (Bursa-Wolf & Molodensky-Badekas + IGG-III)', () => {
  it('recovers exact Bursa-Wolf & Molodensky-Badekas parameters for arbitrary large 3D rotations (Euler ZYX & Rodrigues)', () => {
    const trueRx = (35 * Math.PI) / 180
    const trueRy = (-22 * Math.PI) / 180
    const trueRz = (118 * Math.PI) / 180
    const trueScale = 1.00018
    const trueTx = 124.567
    const trueTy = -89.321
    const trueTz = 42.109
    const R = buildRotationMatrix3d(trueRx, trueRy, trueRz, 'euler-zyx')

    const sources = [
      { id: 'P1', x: 1000, y: 2000, z: 300 },
      { id: 'P2', x: 1450, y: 2100, z: 320 },
      { id: 'P3', x: 1120, y: 2680, z: 355 },
      { id: 'P4', x: 1600, y: 2550, z: 410 },
      { id: 'P5', x: 1280, y: 2300, z: 495 }
    ]

    const controls = sources.map((s) => ({
      id: s.id,
      sourceX: s.x,
      sourceY: s.y,
      sourceZ: s.z,
      targetX: trueTx + trueScale * (R[0][0] * s.x + R[0][1] * s.y + R[0][2] * s.z),
      targetY: trueTy + trueScale * (R[1][0] * s.x + R[1][1] * s.y + R[1][2] * s.z),
      targetZ: trueTz + trueScale * (R[2][0] * s.x + R[2][1] * s.y + R[2][2] * s.z),
      sigma: 0.002
    }))

    // 1. Bursa-Wolf Euler ZYX
    const bw = fitNonlinearHelmert7(controls, { model: 'bursa-wolf', rotationModel: 'euler-zyx' })
    expect(bw).not.toBeNull()
    expect(bw!.converged).toBe(true)
    expect(bw!.rmse3d).toBeLessThan(1e-8)
    expect(bw!.parameters.tx).toBeCloseTo(trueTx, 7)
    expect(bw!.parameters.ty).toBeCloseTo(trueTy, 7)
    expect(bw!.parameters.tz).toBeCloseTo(trueTz, 7)
    expect(bw!.parameters.scale).toBeCloseTo(trueScale, 9)
    expect(bw!.parameters.rx).toBeCloseTo(trueRx, 8)
    expect(bw!.parameters.ry).toBeCloseTo(trueRy, 8)
    expect(bw!.parameters.rz).toBeCloseTo(trueRz, 8)

    // 2. Molodensky-Badekas Rodrigues (independent test point matches identical 3D mapping!)
    const mb = fitNonlinearHelmert7(controls, { model: 'molodensky-badekas', rotationModel: 'rodrigues' })
    expect(mb).not.toBeNull()
    expect(mb!.converged).toBe(true)
    expect(mb!.rmse3d).toBeLessThan(1e-8)
    expect(mb!.parameters.bursaWolfTx).toBeCloseTo(trueTx, 6)
    expect(mb!.parameters.bursaWolfTy).toBeCloseTo(trueTy, 6)
    expect(mb!.parameters.bursaWolfTz).toBeCloseTo(trueTz, 6)

    const testPt = { x: 1333.5, y: 2444.2, z: 388.7 }
    const outBw = applyNonlinearHelmert7(testPt.x, testPt.y, testPt.z, bw!.parameters)
    const outMb = applyNonlinearHelmert7(testPt.x, testPt.y, testPt.z, mb!.parameters)
    expect(Math.hypot(outBw.x - outMb.x, outBw.y - outMb.y, outBw.z - outMb.z)).toBeLessThan(1e-7)
  })

  it('rejects a 5-meter gross blunder via IGG-III robust estimation on 7-parameter & 4-parameter control sets', () => {
    const trueRx = 2e-5
    const trueRy = -1.5e-5
    const trueRz = 4e-5
    const trueScale = 1.000012
    const trueTx = 15.25
    const trueTy = -8.4
    const trueTz = 3.12
    const R = buildRotationMatrix3d(trueRx, trueRy, trueRz, 'euler-zyx')

    const basePts = [
      { id: 'G1', x: 1000, y: 2000, z: 50 },
      { id: 'G2', x: 1500, y: 2000, z: 65 },
      { id: 'G3', x: 1500, y: 2500, z: 80 },
      { id: 'G4', x: 1000, y: 2500, z: 55 },
      { id: 'G5', x: 1250, y: 2250, z: 110 },
      { id: 'G6', x: 1350, y: 2150, z: 90 },
      { id: 'G7_BAD', x: 1200, y: 2400, z: 75 }
    ]

    const controls = basePts.map((s, idx) => {
      const noise = idx < 6 ? (idx % 2 === 0 ? 0.0005 : -0.0004) : 0
      const blunderX = s.id === 'G7_BAD' ? 5.2 : 0
      const blunderY = s.id === 'G7_BAD' ? -3.8 : 0
      return {
        id: s.id,
        sourceX: s.x,
        sourceY: s.y,
        sourceZ: s.z,
        targetX: trueTx + trueScale * (R[0][0] * s.x + R[0][1] * s.y + R[0][2] * s.z) + noise + blunderX,
        targetY: trueTy + trueScale * (R[1][0] * s.x + R[1][1] * s.y + R[1][2] * s.z) - noise + blunderY,
        targetZ: trueTz + trueScale * (R[2][0] * s.x + R[2][1] * s.y + R[2][2] * s.z) + noise,
        sigma: 0.002
      }
    })

    const robustFit = fitNonlinearHelmert7(controls, {
      model: 'molodensky-badekas',
      robust: { enabled: true, k0: 1.5, k1: 3.0 }
    })
    expect(robustFit).not.toBeNull()
    expect(robustFit!.outlierCount).toBe(1)
    expect(robustFit!.inlierCount).toBe(6)
    const badDiag = robustFit!.pointDiagnostics.find((d) => d.id === 'G7_BAD')!
    expect(badDiag.isOutlier).toBe(true)
    expect(badDiag.weightFactor).toBeLessThan(1e-6)
    // Inlier RMSE stays sub-millimeter despite 6.4m blunder on G7_BAD!
    expect(robustFit!.rmse3d).toBeLessThan(0.002)
    expect(robustFit!.parameters.bursaWolfTx).toBeCloseTo(trueTx, 2)

    // 2D similarity robust check
    const controls2d = basePts.map((s) => ({
      id: s.id,
      sourceX: s.x,
      sourceY: s.y,
      targetX: 10 + s.x + (s.id === 'G7_BAD' ? 4.5 : 0.0005),
      targetY: -5 + s.y + (s.id === 'G7_BAD' ? -2.0 : -0.0005),
      sigma: 0.002
    }))
    const robust2d = fitSimilarity2dRobust(controls2d, { enabled: true })
    expect(robust2d).not.toBeNull()
    expect(robust2d!.outlierCount).toBe(1)
    expect(robust2d!.pointDiagnostics.find((d) => d.id === 'G7_BAD')?.isOutlier).toBe(true)
    expect(robust2d!.rmse2d).toBeLessThan(0.002)
  })
})

describe('v0.7.0 multi-model height fitting with LOOCV auto-selection', () => {
  it('selects quadratic model via LOOCV on a curved geoid surface and outperforms plane fitting', () => {
    const controls = []
    for (let ix = 0; ix < 4; ix += 1) {
      for (let iy = 0; iy < 3; iy += 1) {
        const x = 3320000 + ix * 1000
        const y = 500000 + iy * 1000
        const u = (x - 3321500) / 1000
        const v = (y - 501000) / 1000
        // Exact quadratic geoid undulation (m)
        const zeta = -12.3 + 0.025 * u - 0.018 * v + 0.009 * u * u - 0.006 * u * v + 0.007 * v * v
        controls.push({
          id: `BM_${ix}_${iy}`,
          x,
          y,
          sourceHeight: 50,
          targetHeight: 50 + zeta,
          sigma: 0.003
        })
      }
    }

    const fit = fitMultiModelHeight(controls)
    expect(fit.bestModel).toBe('quadratic')
    expect(fit.models.quadratic.loocvRmseM!).toBeLessThan(1e-6)
    expect(fit.models.plane.loocvRmseM!).toBeGreaterThan(0.005)
    expect(fit.models['moving-quadratic'].eligible).toBe(true)
    expect(fit.models['moving-quadratic'].loocvRmseM!).toBeLessThan(0.002)

    // Predict at an interior non-control point
    const qx = 3321250
    const qy = 500750
    const qu = (qx - 3321500) / 1000
    const qv = (qy - 501000) / 1000
    const expectedZeta = -12.3 + 0.025 * qu - 0.018 * qv + 0.009 * qu * qu - 0.006 * qu * qv + 0.007 * qv * qv
    const pred = applyMultiModelHeight(qx, qy, 48.0, fit)
    expect(pred.modelUsed).toBe('quadratic')
    expect(pred.heightAnomalyM).toBeCloseTo(expectedZeta, 8)
    expect(pred.targetHeight).toBeCloseTo(48.0 + expectedZeta, 8)
  })

  it('selects cubic model via LOOCV on a cubic geoid undulation surface with 16 points', () => {
    const controls = []
    for (let ix = 0; ix < 4; ix += 1) {
      for (let iy = 0; iy < 4; iy += 1) {
        const x = ix * 800
        const y = iy * 800
        const u = (x - 1200) / 1000
        const v = (y - 1200) / 1000
        const zeta =
          -10.0 +
          0.02 * u -
          0.015 * v +
          0.004 * u * u +
          0.003 * v * v +
          0.012 * u * u * u -
          0.008 * u * u * v +
          0.009 * v * v * v
        controls.push({ id: `C_${ix}_${iy}`, x, y, sourceHeight: 30, targetHeight: 30 + zeta, sigma: 0.002 })
      }
    }

    const fit = fitMultiModelHeight(controls)
    expect(fit.bestModel).toBe('cubic')
    expect(fit.models.cubic.loocvRmseM!).toBeLessThan(1e-6)
    expect(fit.models.quadratic.loocvRmseM!).toBeGreaterThan(0.005)
  })
})
