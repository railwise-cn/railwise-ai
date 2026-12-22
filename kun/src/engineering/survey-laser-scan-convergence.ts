/**
 * 3D Laser Scanning Cross-Section Convergence & Clearance Engine
 * （三维激光扫描隧道断面椭圆拟合、净空收敛与侵限分析引擎）
 *
 * Standards aligned:
 * - GB 50911-2013 《城市轨道交通工程监测技术规范》
 * - GB/T 50308-2017 《城市轨道交通工程测量规范》
 * - Operational monitoring 3D laser scanning red-line gate:
 *   checkpoint registration RMSE <= 2.0 mm AND max residual <= 3.0 mm;
 *   3-sigma (PauTa / 拉依达准则) gross-error rejection on fitted radial residuals.
 *
 * Coordinate convention (cross-section plane):
 * - X: horizontal lateral axis (m, +right / 0 deg)
 * - Z: vertical axis (m, +up toward crown / 90 deg)
 * - Polar input: angleDeg = 0 deg -> (+R, 0), 90 deg -> (0, +R crown), 180 deg -> (-R, 0), 270 deg -> (0, -R invert)
 */

export interface RegistrationCheckpoint {
  id: string
  residualMm: number
}

export type LaserScanPointCartesian = {
  xM: number
  zM: number
}

export type LaserScanPointPolar = {
  angleDeg: number
  radiusM: number
}

export type LaserScanPointInput = LaserScanPointCartesian | LaserScanPointPolar

export interface LaserScanCrossSectionInput {
  sectionId: string
  /** Design tunnel inner radius R0 in meters (e.g. 2.75 for 5.5m metro shield inner diameter). */
  designRadiusM: number
  registrationCheckpoints: readonly RegistrationCheckpoint[]
  scanPoints: readonly LaserScanPointInput[]
  /** Convergence warning limit in mm (default 10). */
  convergenceWarningMm?: number
  /** Convergence alarm limit in mm (default 20). */
  convergenceAlarmMm?: number
  /** Clearance inward encroachment limit in mm (default 25). */
  clearanceLimitMm?: number
  /** Optional 3-sigma outlier rejection multiplier (default 3.0). */
  outlierSigmaFactor?: number
  /** Optional visual exaggeration factor for cross-section SVG (default 20). */
  svgExaggeration?: number
}

export type LaserScanWarningCode =
  | 'REGISTRATION_EXCEEDED'
  | 'REGISTRATION_CHECKPOINTS_MISSING'
  | 'HIGH_OUTLIER_RATIO'
  | 'CONVERGENCE_WARNING'
  | 'CONVERGENCE_ALARM'
  | 'CLEARANCE_EXCEEDED'

export interface LaserScanWarning {
  code: LaserScanWarningCode
  severity: 'blocking' | 'alarm' | 'warning'
  messageZh: string
}

export interface RegistrationGateResult {
  checkpointCount: number
  rmseMm: number
  maxResidualMm: number
  rmseLimitMm: number
  maxResidualLimitMm: number
  passed: boolean
  exceededCheckpointIds: string[]
}

export interface LaserScanFittedEllipse {
  /** Best-fit center X (m). */
  cx: number
  /** Best-fit center Z (m). */
  cz: number
  /** Semi-major axis a (m). */
  semiMajorM: number
  /** Semi-minor axis b (m). */
  semiMinorM: number
  /** Orientation angle of semi-major axis from horizontal +X axis, in (-90, 90] deg. */
  tiltAngleDeg: number
  /** Horizontal diameter through fitted center D_h (m). */
  horizontalDiameterM: number
  /** Vertical diameter through fitted center D_v (m). */
  verticalDiameterM: number
  /** Horizontal convergence ΔD_h = (D_h - 2*R0) * 1000 (mm). Positive = outward expansion, negative = inward contraction. */
  horizontalConvergenceMm: number
  /** Vertical convergence ΔD_v = (D_v - 2*R0) * 1000 (mm). */
  verticalConvergenceMm: number
  /** Ellipticity ((a - b) / R0) * 1000 (‰). */
  ellipticityPermille: number
  /** Radial fit RMSE of inlier points against the fitted ellipse (mm). */
  fitRmseMm: number
}

export interface LaserScanRadialPointEval {
  angleDeg: number
  xM: number
  zM: number
  /** Radial deviation vs design radius R0 (mm): positive = overbreak/outward, negative = encroachment/inward. */
  radialDeviationMm: number
  /** Residual relative to fitted ellipse (mm). */
  fitResidualMm: number
  isOutlier: boolean
}

export interface LaserScanCrossSectionResult {
  sectionId: string
  designRadiusM: number
  designDiameterM: number
  registration: RegistrationGateResult
  /** Convenience mirror of registration.passed for direct gating checks. */
  registrationPassed: boolean
  ellipse: LaserScanFittedEllipse
  /** Convenience top-level fields mirroring ellipse metrics. */
  cx: number
  cz: number
  semiMajorM: number
  semiMinorM: number
  tiltAngleDeg: number
  horizontalDiameterM: number
  verticalDiameterM: number
  horizontalConvergenceMm: number
  verticalConvergenceMm: number
  ellipticityPermille: number
  /** Maximum inward encroachment relative to design radius (positive mm magnitude). */
  maxEncroachmentMm: number
  /** Angle (deg) where maximum inward encroachment occurs. */
  maxEncroachmentAngleDeg: number | null
  /** Maximum outward overbreak relative to design radius (positive mm magnitude). */
  maxOverbreakMm: number
  /** Angle (deg) where maximum outward overbreak occurs. */
  maxOverbreakAngleDeg: number | null
  clearanceLimitMm: number
  clearancePassed: boolean
  convergenceWarningMm: number
  convergenceAlarmMm: number
  convergenceAlertState: 'normal' | 'warning' | 'alarm'
  overallStatus: 'normal' | 'warning' | 'alarm' | 'blocked'
  rawPointCount: number
  inlierCount: number
  outlierCount: number
  outlierRatioPct: number
  points: LaserScanRadialPointEval[]
  warnings: LaserScanWarning[]
  blockingWarnings: string[]
  summaryZh: string
  crossSectionSvg: string
}

export const REGISTRATION_RMSE_LIMIT_MM = 2.0
export const REGISTRATION_MAX_RESIDUAL_LIMIT_MM = 3.0

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function normalizeCartesianPoints(
  scanPoints: readonly LaserScanPointInput[]
): Array<{ xM: number; zM: number }> {
  const out: Array<{ xM: number; zM: number }> = []
  for (const pt of scanPoints) {
    if ('xM' in pt && 'zM' in pt) {
      if (Number.isFinite(pt.xM) && Number.isFinite(pt.zM)) {
        out.push({ xM: pt.xM, zM: pt.zM })
      }
    } else if ('angleDeg' in pt && 'radiusM' in pt) {
      if (Number.isFinite(pt.angleDeg) && Number.isFinite(pt.radiusM) && pt.radiusM > 0) {
        const rad = pt.angleDeg * DEG_TO_RAD
        out.push({
          xM: pt.radiusM * Math.cos(rad),
          zM: pt.radiusM * Math.sin(rad)
        })
      }
    }
  }
  return out
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length
  const aug = matrix.map((row, i) => [...row, rhs[i]!])

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxAbs = Math.abs(aug[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const candidate = Math.abs(aug[r]![col]!)
      if (candidate > maxAbs) {
        maxAbs = candidate
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-14) {
      return null
    }
    if (pivotRow !== col) {
      const tmp = aug[col]!
      aug[col] = aug[pivotRow]!
      aug[pivotRow] = tmp
    }
    const pivot = aug[col]![col]!
    for (let j = col; j <= n; j += 1) {
      aug[col]![j] = aug[col]![j]! / pivot
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue
      const factor = aug[r]![col]!
      if (factor === 0) continue
      for (let j = col; j <= n; j += 1) {
        aug[r]![j] = aug[r]![j]! - factor * aug[col]![j]!
      }
    }
  }
  return aug.map((row) => row[n]!)
}

interface InternalEllipseFit {
  cx: number
  cz: number
  semiMajorM: number
  semiMinorM: number
  tiltAngleDeg: number
  horizontalDiameterM: number
  verticalDiameterM: number
  /** Conic coefficients in centered metric coordinates: qA * dx^2 + qB * dx * dz + qC * dz^2 = qK */
  qA: number
  qB: number
  qC: number
  qK: number
}

function fitAlgebraicEllipse(
  points: ReadonlyArray<{ xM: number; zM: number }>,
  fallbackRadiusM: number
): InternalEllipseFit {
  const n = points.length
  let sumX = 0
  let sumZ = 0
  for (const pt of points) {
    sumX += pt.xM
    sumZ += pt.zM
  }
  const meanX = sumX / n
  const meanZ = sumZ / n

  let sumSq = 0
  for (const pt of points) {
    const dx = pt.xM - meanX
    const dz = pt.zM - meanZ
    sumSq += dx * dx + dz * dz
  }
  const scale = Math.max(1e-6, Math.sqrt(sumSq / n))

  // Trace-normalized conic fit: A + C = 2, A = 1 + p, C = 1 - p
  // p*(u^2 - v^2) + B*(u*v) + D*u + E*v + F = -(u^2 + v^2)
  const ata = Array.from({ length: 5 }, () => Array<number>(5).fill(0))
  const atb = Array<number>(5).fill(0)

  for (const pt of points) {
    const u = (pt.xM - meanX) / scale
    const v = (pt.zM - meanZ) / scale
    const row = [u * u - v * v, u * v, u, v, 1]
    const y = -(u * u + v * v)
    for (let i = 0; i < 5; i += 1) {
      atb[i] = atb[i]! + row[i]! * y
      for (let j = i; j < 5; j += 1) {
        ata[i]![j] = ata[i]![j]! + row[i]! * row[j]!
      }
    }
  }
  for (let i = 0; i < 5; i += 1) {
    for (let j = 0; j < i; j += 1) {
      ata[i]![j] = ata[j]![i]!
    }
  }

  const sol = solveLinearSystem(ata, atb)
  if (sol) {
    const [p, B, D, E, F] = sol as [number, number, number, number, number]
    const A = 1 + p
    const C = 1 - p
    const det = 4 * A * C - B * B
    if (A > 0 && C > 0 && det > 1e-10) {
      const uc = (B * E - 2 * C * D) / det
      const vc = (B * D - 2 * A * E) / det
      const Fc = A * uc * uc + B * uc * vc + C * vc * vc + D * uc + E * vc + F
      const K = -Fc
      if (K > 1e-10) {
        const diff = A - C
        const disc = Math.sqrt(diff * diff + B * B)
        const lambdaMin = (A + C - disc) / 2
        const lambdaMax = (A + C + disc) / 2
        if (lambdaMin > 1e-10 && lambdaMax > 1e-10) {
          const semiMajorM = Math.sqrt(K / lambdaMin) * scale
          const semiMinorM = Math.sqrt(K / lambdaMax) * scale
          const cx = meanX + uc * scale
          const cz = meanZ + vc * scale

          let tiltAngleDeg =
            disc < 1e-12 ? 0 : 0.5 * Math.atan2(-B, C - A) * RAD_TO_DEG
          if (tiltAngleDeg <= -90) tiltAngleDeg += 180
          if (tiltAngleDeg > 90) tiltAngleDeg -= 180
          if (Math.abs(tiltAngleDeg) < 1e-9) tiltAngleDeg = 0

          // Exact horizontal (z = cz) & vertical (x = cx) chord diameters
          const horizontalDiameterM = 2 * Math.sqrt(K / A) * scale
          const verticalDiameterM = 2 * Math.sqrt(K / C) * scale

          return {
            cx,
            cz,
            semiMajorM,
            semiMinorM,
            tiltAngleDeg,
            horizontalDiameterM,
            verticalDiameterM,
            qA: A,
            qB: B,
            qC: C,
            qK: K * scale * scale
          }
        }
      }
    }
  }

  // Fallback: Kasa circle fit around mean center
  const rMean =
    points.reduce((acc, pt) => acc + Math.hypot(pt.xM - meanX, pt.zM - meanZ), 0) / n ||
    fallbackRadiusM
  return {
    cx: meanX,
    cz: meanZ,
    semiMajorM: rMean,
    semiMinorM: rMean,
    tiltAngleDeg: 0,
    horizontalDiameterM: 2 * rMean,
    verticalDiameterM: 2 * rMean,
    qA: 1,
    qB: 0,
    qC: 1,
    qK: rMean * rMean
  }
}

function fittedRadiusAlongAngle(fit: InternalEllipseFit, angleRad: number): number {
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  const denom = fit.qA * c * c + fit.qB * c * s + fit.qC * s * s
  if (denom <= 1e-14) return fit.semiMajorM
  return Math.sqrt(fit.qK / denom)
}

function buildCrossSectionSvg(params: {
  sectionId: string
  designRadiusM: number
  registration: RegistrationGateResult
  ellipse: LaserScanFittedEllipse
  fit: InternalEllipseFit
  points: readonly LaserScanRadialPointEval[]
  maxEncroachmentMm: number
  maxOverbreakMm: number
  convergenceWarningMm: number
  convergenceAlarmMm: number
  clearanceLimitMm: number
  exaggeration: number
}): string {
  const {
    sectionId,
    designRadiusM,
    registration,
    ellipse,
    fit,
    points,
    maxEncroachmentMm,
    maxOverbreakMm,
    convergenceWarningMm,
    convergenceAlarmMm,
    clearanceLimitMm,
    exaggeration
  } = params

  const width = 640
  const height = 500
  const centerX = 320
  const centerY = 252
  const baseRadiusPx = 148
  const mmToPx = (baseRadiusPx / (designRadiusM * 1000)) * exaggeration

  // Build exaggerated fitted ellipse contour (72 segments)
  const ellipseContourPts: string[] = []
  for (let i = 0; i <= 72; i += 1) {
    const rad = (i / 72) * Math.PI * 2
    const rFitM = fittedRadiusAlongAngle(fit, rad)
    const devMm = (rFitM - designRadiusM) * 1000
    const rPx = Math.max(40, Math.min(205, baseRadiusPx + devMm * mmToPx))
    const px = centerX + rPx * Math.cos(rad)
    const py = centerY - rPx * Math.sin(rad)
    ellipseContourPts.push(`${px.toFixed(1)},${py.toFixed(1)}`)
  }

  const colorForDeviation = (devMm: number): string => {
    if (devMm <= -clearanceLimitMm || devMm <= -convergenceAlarmMm / 2) return '#e11d48' // rose-600 encroachment alarm
    if (devMm <= -convergenceWarningMm / 2) return '#f59e0b' // amber-500 inward warning
    if (devMm >= convergenceWarningMm / 2) return '#0284c7' // sky-600 outward expansion
    return '#10b981' // emerald-500 normal
  }

  // Downsample plotted rays cleanly if scan has > 360 points so SVG stays crisp and lightweight
  const step = Math.max(1, Math.floor(points.length / 180))
  const plottedPoints = points.filter((_, idx) => idx % step === 0)

  const pointElements = plottedPoints
    .map((pt) => {
      const rad = pt.angleDeg * DEG_TO_RAD
      const clampedDevMm = Math.max(-80, Math.min(80, pt.radialDeviationMm))
      const rPx = Math.max(36, Math.min(210, baseRadiusPx + clampedDevMm * mmToPx))
      const x0 = centerX + baseRadiusPx * Math.cos(rad)
      const y0 = centerY - baseRadiusPx * Math.sin(rad)
      const x1 = centerX + rPx * Math.cos(rad)
      const y1 = centerY - rPx * Math.sin(rad)
      const color = pt.isOutlier ? '#94a3b8' : colorForDeviation(pt.radialDeviationMm)
      const opacity = pt.isOutlier ? '0.45' : '0.92'
      return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${color}" stroke-width="1.3" stroke-opacity="${opacity}" /><circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="${pt.isOutlier ? '1.8' : '2.4'}" fill="${color}" fill-opacity="${opacity}" />`
    })
    .join('')

  const regFill = registration.passed ? '#dcfce7' : '#ffe4e6'
  const regStroke = registration.passed ? '#16a34a' : '#e11d48'
  const regText = registration.passed ? '#166534' : '#9f1239'
  const regLabel = registration.passed
    ? `拼接检核通过 RMSE=${registration.rmseMm.toFixed(2)}mm ≤ 2.0mm`
    : `拼接超限阻断 RMSE=${registration.rmseMm.toFixed(2)}mm / MAX=${registration.maxResidualMm.toFixed(2)}mm`

  const fmtSign = (v: number): string => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2))

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(sectionId)} 三维激光扫描径向偏差断面图">`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />`,
    // Header title and registration badge
    `<text x="20" y="28" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="700" fill="#0f172a">${escapeXml(sectionId)} · 三维激光扫描收敛与净空断面图</text>`,
    `<text x="20" y="46" font-family="ui-monospace, SFMono-Regular, monospace" font-size="11" fill="#475569">设计半径 R0=${designRadiusM.toFixed(3)}m (D0=${(designRadiusM * 2).toFixed(3)}m) · 变形放大 ${exaggeration}× · 拟合中心 (${(ellipse.cx * 1000).toFixed(1)}, ${(ellipse.cz * 1000).toFixed(1)})mm</text>`,
    `<rect x="386" y="12" width="236" height="24" rx="6" fill="${regFill}" stroke="${regStroke}" stroke-width="1" />`,
    `<text x="504" y="28" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="700" fill="${regText}">${escapeXml(regLabel)}</text>`,
    // Crosshairs & Polar Axes
    `<line x1="${centerX - 186}" y1="${centerY}" x2="${centerX + 186}" y2="${centerY}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="4 3" />`,
    `<line x1="${centerX}" y1="${centerY - 178}" x2="${centerX}" y2="${centerY + 178}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="4 3" />`,
    `<text x="${centerX}" y="${centerY - 184}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" font-weight="600" fill="#334155">90° 拱顶 (Crown)</text>`,
    `<text x="${centerX}" y="${centerY + 194}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" font-weight="600" fill="#334155">270° 拱底 / 道床 (Invert)</text>`,
    `<text x="${centerX + 192}" y="${centerY + 4}" text-anchor="start" font-family="system-ui, sans-serif" font-size="11" font-weight="600" fill="#334155">0° 右腰</text>`,
    `<text x="${centerX - 192}" y="${centerY + 4}" text-anchor="end" font-family="system-ui, sans-serif" font-size="11" font-weight="600" fill="#334155">180° 左腰</text>`,
    // Design circle (R0)
    `<circle cx="${centerX}" cy="${centerY}" r="${baseRadiusPx}" fill="#ffffff" fill-opacity="0.72" stroke="#334155" stroke-width="1.6" stroke-dasharray="6 4" />`,
    // Exaggerated fitted ellipse
    `<polyline points="${ellipseContourPts.join(' ')}" fill="none" stroke="#1d4ed8" stroke-width="2.2" />`,
    // Color-coded radial deviation vectors and points
    `<g data-layer="radial-deviations">${pointElements}</g>`,
    // Center crosshair
    `<circle cx="${centerX}" cy="${centerY}" r="3.2" fill="#0f172a" />`,
    // Convergence metrics box (left-top overlay inside chart area)
    `<rect x="16" y="64" width="166" height="92" rx="8" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />`,
    `<text x="26" y="82" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="#0f172a">水平收敛 ΔDh: ${fmtSign(ellipse.horizontalConvergenceMm)} mm</text>`,
    `<text x="26" y="100" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="#0f172a">竖向收敛 ΔDv: ${fmtSign(ellipse.verticalConvergenceMm)} mm</text>`,
    `<text x="26" y="118" font-family="ui-monospace, monospace" font-size="11" fill="#334155">椭圆度: ${ellipse.ellipticityPermille.toFixed(2)} ‰</text>`,
    `<text x="26" y="136" font-family="ui-monospace, monospace" font-size="11" fill="#334155">长轴倾角: ${ellipse.tiltAngleDeg.toFixed(1)}°</text>`,
    `<text x="26" y="150" font-family="ui-monospace, monospace" font-size="10" fill="#64748b">拟合残差: ${ellipse.fitRmseMm.toFixed(2)} mm</text>`,
    // Clearance summary box (right-top overlay)
    `<rect x="464" y="64" width="160" height="74" rx="8" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />`,
    `<text x="474" y="82" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="${maxEncroachmentMm > clearanceLimitMm ? '#e11d48' : '#0f172a'}">最大侵限: ${maxEncroachmentMm.toFixed(2)} mm</text>`,
    `<text x="474" y="100" font-family="ui-monospace, monospace" font-size="11" fill="#0284c7">最大外扩: +${maxOverbreakMm.toFixed(2)} mm</text>`,
    `<text x="474" y="118" font-family="ui-monospace, monospace" font-size="10.5" fill="#475569">侵限限值: ≤${clearanceLimitMm.toFixed(1)} mm</text>`,
    `<text x="474" y="132" font-family="ui-monospace, monospace" font-size="10" fill="#64748b">预警/报警: ${convergenceWarningMm}/${convergenceAlarmMm} mm</text>`,
    // Legend footer
    `<line x1="20" y1="470" x2="40" y2="470" stroke="#334155" stroke-width="1.6" stroke-dasharray="4 3" />`,
    `<text x="46" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">设计断面</text>`,
    `<line x1="106" y1="470" x2="126" y2="470" stroke="#1d4ed8" stroke-width="2.2" />`,
    `<text x="132" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#1d4ed8">拟合椭圆</text>`,
    `<circle cx="196" cy="470" r="4" fill="#10b981" />`,
    `<text x="205" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">正常</text>`,
    `<circle cx="242" cy="470" r="4" fill="#0284c7" />`,
    `<text x="251" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">外扩</text>`,
    `<circle cx="288" cy="470" r="4" fill="#f59e0b" />`,
    `<text x="297" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">内敛预警</text>`,
    `<circle cx="356" cy="470" r="4" fill="#e11d48" />`,
    `<text x="365" y="474" font-family="system-ui, sans-serif" font-size="10.5" fill="#334155">侵限/报警</text>`,
    `<text x="622" y="474" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">AI 辅助断面分析 · 须经工程师复核</text>`,
    `</svg>`
  ].join('')
}

/**
 * Generates deterministic synthetic metro shield ring scan points with controlled
 * horizontal/vertical diameter deformation, optional center offset, tilt, and noise.
 */
export function generateSyntheticShieldScanPoints(options: {
  designRadiusM: number
  deltaDhMm: number
  deltaDvMm: number
  pointCount?: number
  centerOffsetXM?: number
  centerOffsetZM?: number
  tiltAngleDeg?: number
  noiseAmplitudeMm?: number
  outlierOffsets?: ReadonlyArray<{ index: number; radialOffsetMm: number }>
}): LaserScanPointCartesian[] {
  const count = Math.max(12, Math.floor(options.pointCount ?? 72))
  const a = options.designRadiusM + options.deltaDhMm / 2000
  const b = options.designRadiusM + options.deltaDvMm / 2000
  const cx = options.centerOffsetXM ?? 0
  const cz = options.centerOffsetZM ?? 0
  const tiltRad = (options.tiltAngleDeg ?? 0) * DEG_TO_RAD
  const cosT = Math.cos(tiltRad)
  const sinT = Math.sin(tiltRad)
  const noiseAmpM = (options.noiseAmplitudeMm ?? 0) / 1000
  const outlierMap = new Map<number, number>()
  for (const o of options.outlierOffsets ?? []) {
    outlierMap.set(o.index, o.radialOffsetMm / 1000)
  }

  const pts: LaserScanPointCartesian[] = []
  for (let i = 0; i < count; i += 1) {
    const phi = (i / count) * Math.PI * 2
    const localX = a * Math.cos(phi)
    const localZ = b * Math.sin(phi)
    let rotX = localX * cosT - localZ * sinT
    let rotZ = localX * sinT + localZ * cosT

    // Deterministic pseudo-noise (zero-mean harmonic) when requested
    const noiseM = noiseAmpM > 0 ? noiseAmpM * Math.sin(i * 13.37) * Math.cos(i * 5.13) : 0
    const outlierM = outlierMap.get(i) ?? 0
    const radialAdjust = noiseM + outlierM
    if (radialAdjust !== 0) {
      const r = Math.hypot(rotX, rotZ) || 1
      rotX += (rotX / r) * radialAdjust
      rotZ += (rotZ / r) * radialAdjust
    }
    pts.push({
      xM: round(cx + rotX, 6),
      zM: round(cz + rotZ, 6)
    })
  }
  return pts
}

export function analyzeLaserScanCrossSection(
  input: LaserScanCrossSectionInput
): LaserScanCrossSectionResult {
  const sectionId = input.sectionId?.trim()
  if (!sectionId) {
    throw new Error('三维激光扫描断面分析缺少断面编号 sectionId')
  }
  if (!Number.isFinite(input.designRadiusM) || input.designRadiusM <= 0) {
    throw new Error('设计半径 designRadiusM 必须为大于 0 的有限数值（单位：m）')
  }

  const convergenceWarningMm = input.convergenceWarningMm ?? 10
  const convergenceAlarmMm = input.convergenceAlarmMm ?? 20
  const clearanceLimitMm = input.clearanceLimitMm ?? 25
  const outlierSigmaFactor = input.outlierSigmaFactor ?? 3.0
  const svgExaggeration = Math.max(1, input.svgExaggeration ?? 20)

  const cartesianPoints = normalizeCartesianPoints(input.scanPoints ?? [])
  if (cartesianPoints.length < 6) {
    throw new Error(`三维激光扫描椭圆拟合至少需要 6 个有效断面点，当前仅收到 ${cartesianPoints.length} 个`)
  }

  // 1. Registration Gate (GB 50911 / operational monitoring red line: RMSE <= 2.0mm & max <= 3.0mm)
  const validCheckpoints = (input.registrationCheckpoints ?? []).filter(
    (cp) => cp.id.trim().length > 0 && Number.isFinite(cp.residualMm)
  )
  const warnings: LaserScanWarning[] = []
  let rmseMm = 0
  let maxResidualMm = 0
  const exceededCheckpointIds: string[] = []
  let registrationPassed = false

  if (validCheckpoints.length === 0) {
    warnings.push({
      code: 'REGISTRATION_CHECKPOINTS_MISSING',
      severity: 'blocking',
      messageZh: '未提供靶标/公共控制点拼接检核残差，无法通过 GB 50911 拼接质量闸门（RMSE ≤ 2.0 mm）。'
    })
  } else {
    let sumSq = 0
    for (const cp of validCheckpoints) {
      const absRes = Math.abs(cp.residualMm)
      sumSq += absRes * absRes
      if (absRes > maxResidualMm) maxResidualMm = absRes
      if (absRes > REGISTRATION_MAX_RESIDUAL_LIMIT_MM) {
        exceededCheckpointIds.push(cp.id)
      }
    }
    rmseMm = Math.sqrt(sumSq / validCheckpoints.length)
    registrationPassed =
      rmseMm <= REGISTRATION_RMSE_LIMIT_MM && maxResidualMm <= REGISTRATION_MAX_RESIDUAL_LIMIT_MM
    if (!registrationPassed) {
      warnings.push({
        code: 'REGISTRATION_EXCEEDED',
        severity: 'blocking',
        messageZh: `REGISTRATION_EXCEEDED：三维激光扫描拼接检核超限（RMSE=${rmseMm.toFixed(2)}mm，限值≤2.00mm；最大残差=${maxResidualMm.toFixed(2)}mm，限值≤3.00mm），严禁直接用于正式收敛/侵限评定，须重新核查公共靶标并复拼或复扫。`
      })
    }
  }

  const registration: RegistrationGateResult = {
    checkpointCount: validCheckpoints.length,
    rmseMm: round(rmseMm, 4),
    maxResidualMm: round(maxResidualMm, 4),
    rmseLimitMm: REGISTRATION_RMSE_LIMIT_MM,
    maxResidualLimitMm: REGISTRATION_MAX_RESIDUAL_LIMIT_MM,
    passed: registrationPassed,
    exceededCheckpointIds
  }

  // 2. Initial ellipse fit + 3-sigma (PauTa) outlier rejection + refined ellipse fit
  const initialFit = fitAlgebraicEllipse(cartesianPoints, input.designRadiusM)
  const initialResidualsMm = cartesianPoints.map((pt) => {
    const dx = pt.xM - initialFit.cx
    const dz = pt.zM - initialFit.cz
    const angleRad = Math.atan2(dz, dx)
    const actualR = Math.hypot(dx, dz)
    const fitR = fittedRadiusAlongAngle(initialFit, angleRad)
    return (actualR - fitR) * 1000
  })

  const initialSigmaMm = Math.sqrt(
    initialResidualsMm.reduce((acc, r) => acc + r * r, 0) / initialResidualsMm.length
  )
  const outlierFlags = cartesianPoints.map((_, idx) =>
    initialSigmaMm > 0.05 && Math.abs(initialResidualsMm[idx]!) > outlierSigmaFactor * initialSigmaMm
  )

  const inlierCartesian = cartesianPoints.filter((_, idx) => !outlierFlags[idx])
  const useRefit = inlierCartesian.length >= 6 && inlierCartesian.length < cartesianPoints.length
  const finalFit = useRefit
    ? fitAlgebraicEllipse(inlierCartesian, input.designRadiusM)
    : initialFit
  const finalOutlierFlags = useRefit ? outlierFlags : cartesianPoints.map(() => false)

  // Determine reference center for radial overbreak/encroachment:
  // If scan points are in section-centered coordinates (offset <= 0.5*R0), check clearance relative to design origin (0,0);
  // if scan points are in arbitrary global coordinates (offset > 0.5*R0), evaluate radial deviation around fitted center.
  const centerDistFromOrigin = Math.hypot(finalFit.cx, finalFit.cz)
  const refCenterX = centerDistFromOrigin <= 0.5 * input.designRadiusM ? 0 : finalFit.cx
  const refCenterZ = centerDistFromOrigin <= 0.5 * input.designRadiusM ? 0 : finalFit.cz

  let inlierResidualSqSum = 0
  let inlierCount = 0
  let maxEncroachmentMm = 0
  let maxEncroachmentAngleDeg: number | null = null
  let maxOverbreakMm = 0
  let maxOverbreakAngleDeg: number | null = null

  const evaluatedPoints: LaserScanRadialPointEval[] = cartesianPoints.map((pt, idx) => {
    const isOutlier = finalOutlierFlags[idx]!
    const dxFit = pt.xM - finalFit.cx
    const dzFit = pt.zM - finalFit.cz
    const angleFitRad = Math.atan2(dzFit, dxFit)
    const rFitActual = Math.hypot(dxFit, dzFit)
    const rFitExpected = fittedRadiusAlongAngle(finalFit, angleFitRad)
    const fitResidualMm = (rFitActual - rFitExpected) * 1000

    const dxRef = pt.xM - refCenterX
    const dzRef = pt.zM - refCenterZ
    const rRef = Math.hypot(dxRef, dzRef)
    const radialDeviationMm = (rRef - input.designRadiusM) * 1000
    let angleDeg = Math.atan2(dzRef, dxRef) * RAD_TO_DEG
    if (angleDeg < 0) angleDeg += 360

    if (!isOutlier) {
      inlierCount += 1
      inlierResidualSqSum += fitResidualMm * fitResidualMm
      if (radialDeviationMm < 0 && -radialDeviationMm > maxEncroachmentMm) {
        maxEncroachmentMm = -radialDeviationMm
        maxEncroachmentAngleDeg = round(angleDeg, 2)
      }
      if (radialDeviationMm > maxOverbreakMm) {
        maxOverbreakMm = radialDeviationMm
        maxOverbreakAngleDeg = round(angleDeg, 2)
      }
    }

    return {
      angleDeg: round(angleDeg, 2),
      xM: round(pt.xM, 6),
      zM: round(pt.zM, 6),
      radialDeviationMm: round(radialDeviationMm, 3),
      fitResidualMm: round(fitResidualMm, 3),
      isOutlier
    }
  })

  const outlierCount = cartesianPoints.length - inlierCount
  const outlierRatioPct = round((outlierCount / cartesianPoints.length) * 100, 2)
  if (outlierRatioPct > 1.0) {
    warnings.push({
      code: 'HIGH_OUTLIER_RATIO',
      severity: 'warning',
      messageZh: `断面点云 3σ 粗差剔除比例达 ${outlierRatioPct.toFixed(2)}%（超 1.0% 规范参考线），建议排查管线遮挡或列车扰动并复核扫描质量。`
    })
  }

  const fitRmseMm = inlierCount > 0 ? Math.sqrt(inlierResidualSqSum / inlierCount) : 0
  const designDiameterM = input.designRadiusM * 2
  const horizontalConvergenceMm = (finalFit.horizontalDiameterM - designDiameterM) * 1000
  const verticalConvergenceMm = (finalFit.verticalDiameterM - designDiameterM) * 1000
  const ellipticityPermille =
    ((finalFit.semiMajorM - finalFit.semiMinorM) / input.designRadiusM) * 1000

  const ellipse: LaserScanFittedEllipse = {
    cx: round(finalFit.cx, 6),
    cz: round(finalFit.cz, 6),
    semiMajorM: round(finalFit.semiMajorM, 6),
    semiMinorM: round(finalFit.semiMinorM, 6),
    tiltAngleDeg: round(finalFit.tiltAngleDeg, 3),
    horizontalDiameterM: round(finalFit.horizontalDiameterM, 6),
    verticalDiameterM: round(finalFit.verticalDiameterM, 6),
    horizontalConvergenceMm: round(horizontalConvergenceMm, 3),
    verticalConvergenceMm: round(verticalConvergenceMm, 3),
    ellipticityPermille: round(ellipticityPermille, 3),
    fitRmseMm: round(fitRmseMm, 3)
  }

  const majorConvergenceMm = (finalFit.semiMajorM * 2 - designDiameterM) * 1000
  const minorConvergenceMm = (finalFit.semiMinorM * 2 - designDiameterM) * 1000
  const maxAbsConvergenceMm = Math.max(
    Math.abs(ellipse.horizontalConvergenceMm),
    Math.abs(ellipse.verticalConvergenceMm),
    Math.abs(majorConvergenceMm),
    Math.abs(minorConvergenceMm)
  )
  const convergenceAlertState: 'normal' | 'warning' | 'alarm' =
    maxAbsConvergenceMm >= convergenceAlarmMm
      ? 'alarm'
      : maxAbsConvergenceMm >= convergenceWarningMm
        ? 'warning'
        : 'normal'

  if (convergenceAlertState === 'alarm') {
    warnings.push({
      code: 'CONVERGENCE_ALARM',
      severity: 'alarm',
      messageZh: `断面净空收敛触发报警（水平 ΔDh=${ellipse.horizontalConvergenceMm.toFixed(2)}mm，竖向 ΔDv=${ellipse.verticalConvergenceMm.toFixed(2)}mm，报警限值 ±${convergenceAlarmMm}mm）。`
    })
  } else if (convergenceAlertState === 'warning') {
    warnings.push({
      code: 'CONVERGENCE_WARNING',
      severity: 'warning',
      messageZh: `断面净空收敛触发预警（水平 ΔDh=${ellipse.horizontalConvergenceMm.toFixed(2)}mm，竖向 ΔDv=${ellipse.verticalConvergenceMm.toFixed(2)}mm，预警限值 ±${convergenceWarningMm}mm）。`
    })
  }

  const roundedEncroachmentMm = round(maxEncroachmentMm, 3)
  const roundedOverbreakMm = round(maxOverbreakMm, 3)
  const clearancePassed = roundedEncroachmentMm <= clearanceLimitMm
  if (!clearancePassed) {
    warnings.push({
      code: 'CLEARANCE_EXCEEDED',
      severity: 'alarm',
      messageZh: `断面最大径向侵限达 ${roundedEncroachmentMm.toFixed(2)}mm（方位 ${maxEncroachmentAngleDeg ?? '—'}°），超过净空限值 ${clearanceLimitMm}mm。`
    })
  }

  const overallStatus: 'normal' | 'warning' | 'alarm' | 'blocked' = !registrationPassed
    ? 'blocked'
    : convergenceAlertState === 'alarm' || !clearancePassed
      ? 'alarm'
      : convergenceAlertState === 'warning'
        ? 'warning'
        : 'normal'

  const blockingWarnings = warnings
    .filter((w) => w.severity === 'blocking')
    .map((w) => w.messageZh)

  const summaryZh = [
    `断面 ${sectionId}（设计半径 R0=${input.designRadiusM.toFixed(3)}m）`,
    registrationPassed
      ? `拼接检核通过（RMSE=${registration.rmseMm.toFixed(2)}mm，MAX=${registration.maxResidualMm.toFixed(2)}mm）`
      : `拼接检核超限阻断（RMSE=${registration.rmseMm.toFixed(2)}mm，MAX=${registration.maxResidualMm.toFixed(2)}mm）`,
    `水平收敛 ΔDh=${ellipse.horizontalConvergenceMm > 0 ? '+' : ''}${ellipse.horizontalConvergenceMm.toFixed(2)}mm`,
    `竖向收敛 ΔDv=${ellipse.verticalConvergenceMm > 0 ? '+' : ''}${ellipse.verticalConvergenceMm.toFixed(2)}mm`,
    `椭圆度 ${ellipse.ellipticityPermille.toFixed(2)}‰`,
    `最大侵限 ${roundedEncroachmentMm.toFixed(2)}mm / 最大外扩 +${roundedOverbreakMm.toFixed(2)}mm`
  ].join('；')

  const crossSectionSvg = buildCrossSectionSvg({
    sectionId,
    designRadiusM: input.designRadiusM,
    registration,
    ellipse,
    fit: finalFit,
    points: evaluatedPoints,
    maxEncroachmentMm: roundedEncroachmentMm,
    maxOverbreakMm: roundedOverbreakMm,
    convergenceWarningMm,
    convergenceAlarmMm,
    clearanceLimitMm,
    exaggeration: svgExaggeration
  })

  return {
    sectionId,
    designRadiusM: round(input.designRadiusM, 6),
    designDiameterM: round(designDiameterM, 6),
    registration,
    registrationPassed,
    ellipse,
    cx: ellipse.cx,
    cz: ellipse.cz,
    semiMajorM: ellipse.semiMajorM,
    semiMinorM: ellipse.semiMinorM,
    tiltAngleDeg: ellipse.tiltAngleDeg,
    horizontalDiameterM: ellipse.horizontalDiameterM,
    verticalDiameterM: ellipse.verticalDiameterM,
    horizontalConvergenceMm: ellipse.horizontalConvergenceMm,
    verticalConvergenceMm: ellipse.verticalConvergenceMm,
    ellipticityPermille: ellipse.ellipticityPermille,
    maxEncroachmentMm: roundedEncroachmentMm,
    maxEncroachmentAngleDeg,
    maxOverbreakMm: roundedOverbreakMm,
    maxOverbreakAngleDeg,
    clearanceLimitMm,
    clearancePassed,
    convergenceWarningMm,
    convergenceAlarmMm,
    convergenceAlertState,
    overallStatus,
    rawPointCount: cartesianPoints.length,
    inlierCount,
    outlierCount,
    outlierRatioPct,
    points: evaluatedPoints,
    warnings,
    blockingWarnings,
    summaryZh,
    crossSectionSvg
  }
}

// ======================= 3D Point-Cloud Parsers (.las / .xyz / .pts) & Centerline Slicing =======================

export interface PointCloud3DPoint {
  x: number
  y: number
  z: number
  intensity?: number
}

export interface ParsedPointCloudResult {
  format: 'las' | 'xyz' | 'pts'
  version?: string
  pointCount: number
  points: PointCloud3DPoint[]
  bounds: {
    minX: number
    maxX: number
    minY: number
    maxY: number
    minZ: number
    maxZ: number
  }
}

function computeCloudBounds(points: readonly PointCloud3DPoint[]): ParsedPointCloudResult['bounds'] {
  if (points.length === 0) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 }
  }
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
    if (p.z < minZ) minZ = p.z
    if (p.z > maxZ) maxZ = p.z
  }
  return {
    minX: round(minX, 6),
    maxX: round(maxX, 6),
    minY: round(minY, 6),
    maxY: round(maxY, 6),
    minZ: round(minZ, 6),
    maxZ: round(maxZ, 6)
  }
}

/**
 * Parses ASCII `.xyz` or Leica `.pts` 3D laser scan point cloud text.
 */
export function parsePointCloudText(
  content: string,
  format: 'xyz' | 'pts' = 'xyz'
): ParsedPointCloudResult {
  const lines = content.split(/\r?\n/)
  const points: PointCloud3DPoint[] = []
  let skippedPtsCountHeader = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const cols = line.split(/[\s,;]+/)
    // Leica .pts files begin with a single integer declaring total point count
    if (format === 'pts' && !skippedPtsCountHeader && cols.length === 1 && /^\d+$/.test(cols[0]!)) {
      skippedPtsCountHeader = true
      continue
    }
    if (cols.length < 3) continue
    const x = Number(cols[0])
    const y = Number(cols[1])
    const z = Number(cols[2])
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    const intensity = cols.length >= 4 && Number.isFinite(Number(cols[3])) ? Number(cols[3]) : undefined
    points.push({
      x,
      y,
      z,
      ...(intensity !== undefined ? { intensity } : {})
    })
  }

  return {
    format,
    pointCount: points.length,
    points,
    bounds: computeCloudBounds(points)
  }
}

/**
 * Parses binary ASPRS LAS 1.0–1.4 header and point records (Format 0–10) into 3D points.
 */
export function parseLasPointCloud(bytes: Uint8Array): ParsedPointCloudResult {
  if (bytes.byteLength < 227) {
    throw new Error(`无效 LAS 文件：字节长度 ${bytes.byteLength} 小于标准头部长度 227 字节`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!)
  if (magic !== 'LASF') {
    throw new Error(`无效 LAS 文件头标识 "${magic}"，预期 "LASF"`)
  }

  const versionMajor = view.getUint8(24)
  const versionMinor = view.getUint8(25)
  const offsetToPointData = view.getUint32(96, true)
  const pointDataRecordLength = view.getUint16(105, true)
  const legacyPointCount = view.getUint32(107, true)
  const scaleX = view.getFloat64(131, true)
  const scaleY = view.getFloat64(139, true)
  const scaleZ = view.getFloat64(147, true)
  const offsetX = view.getFloat64(155, true)
  const offsetY = view.getFloat64(163, true)
  const offsetZ = view.getFloat64(171, true)

  // LAS 1.4 stores 64-bit extended point count at offset 247 if legacyPointCount == 0
  let totalPoints = legacyPointCount
  if (totalPoints === 0 && versionMajor === 1 && versionMinor >= 4 && bytes.byteLength >= 255) {
    const low = view.getUint32(247, true)
    const high = view.getUint32(251, true)
    totalPoints = high * 4294967296 + low
  }

  if (pointDataRecordLength < 12) {
    throw new Error(`无效 LAS 点记录长度 ${pointDataRecordLength}`)
  }

  const maxAvailable = Math.max(
    0,
    Math.floor((bytes.byteLength - offsetToPointData) / pointDataRecordLength)
  )
  const count = Math.min(totalPoints, maxAvailable)
  const points: PointCloud3DPoint[] = []

  for (let i = 0; i < count; i += 1) {
    const base = offsetToPointData + i * pointDataRecordLength
    const xi = view.getInt32(base, true)
    const yi = view.getInt32(base + 4, true)
    const zi = view.getInt32(base + 8, true)
    const intensity = pointDataRecordLength >= 14 ? view.getUint16(base + 12, true) : undefined
    points.push({
      x: round(xi * scaleX + offsetX, 6),
      y: round(yi * scaleY + offsetY, 6),
      z: round(zi * scaleZ + offsetZ, 6),
      ...(intensity !== undefined ? { intensity } : {})
    })
  }

  return {
    format: 'las',
    version: `${versionMajor}.${versionMinor}`,
    pointCount: points.length,
    points,
    bounds: computeCloudBounds(points)
  }
}

/**
 * Builds a valid binary ASPRS LAS 1.2 buffer from 3D points (for deterministic testing & round-trip export).
 */
export function buildSyntheticLasBuffer(points: readonly PointCloud3DPoint[]): Uint8Array {
  const headerSize = 227
  const recordLen = 20 // Format 0
  const buf = new Uint8Array(headerSize + points.length * recordLen)
  const view = new DataView(buf.buffer)
  buf[0] = 0x4c // L
  buf[1] = 0x41 // A
  buf[2] = 0x53 // S
  buf[3] = 0x46 // F
  view.setUint8(24, 1) // major
  view.setUint8(25, 2) // minor
  view.setUint16(94, headerSize, true)
  view.setUint32(96, headerSize, true)
  view.setUint8(104, 0) // point format 0
  view.setUint16(105, recordLen, true)
  view.setUint32(107, points.length, true)

  const scale = 0.0001
  const bounds = computeCloudBounds(points)
  const offX = bounds.minX
  const offY = bounds.minY
  const offZ = bounds.minZ
  view.setFloat64(131, scale, true)
  view.setFloat64(139, scale, true)
  view.setFloat64(147, scale, true)
  view.setFloat64(155, offX, true)
  view.setFloat64(163, offY, true)
  view.setFloat64(171, offZ, true)
  view.setFloat64(179, bounds.maxX, true)
  view.setFloat64(187, bounds.minX, true)
  view.setFloat64(195, bounds.maxY, true)
  view.setFloat64(203, bounds.minY, true)
  view.setFloat64(211, bounds.maxZ, true)
  view.setFloat64(219, bounds.minZ, true)

  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]!
    const base = headerSize + i * recordLen
    view.setInt32(base, Math.round((p.x - offX) / scale), true)
    view.setInt32(base + 4, Math.round((p.y - offY) / scale), true)
    view.setInt32(base + 8, Math.round((p.z - offZ) / scale), true)
    view.setUint16(base + 12, Math.max(0, Math.min(65535, Math.round(p.intensity ?? 100))), true)
  }
  return buf
}

export interface Centerline3DVertex {
  chainageM: number
  x: number
  y: number
  z: number
}

export interface SlicedCrossSection2D {
  chainageM: number
  sectionId: string
  center: { x: number; y: number; z: number }
  tangent: { x: number; y: number; z: number }
  pointCount: number
  points: LaserScanPointCartesian[]
}

/**
 * Slices a 3D laser scan point cloud perpendicular to a 3D tunnel centerline
 * at user-specified chainages or regular chainage intervals.
 */
export function slicePointCloudAlongCenterline(
  points3d: readonly PointCloud3DPoint[],
  centerline: readonly Centerline3DVertex[],
  options?: {
    /** Explicit target chainages in meters. If omitted, generated via intervalM. */
    chainagesM?: readonly number[]
    /** Regular slice interval in meters (default 5.0 m). */
    intervalM?: number
    /** Longitudinal thickness of each slice slab in meters (default 0.20 m => ±0.10 m). */
    sliceThicknessM?: number
    /** Maximum radial search distance from centerline in meters (default 15.0 m). */
    maxRadiusM?: number
  }
): SlicedCrossSection2D[] {
  const sortedCl = [...centerline].sort((a, b) => a.chainageM - b.chainageM)
  if (sortedCl.length < 2) {
    throw new Error('3D 点云切片需要至少包含 2 个里程顶点的三维线路中线')
  }

  const startCh = sortedCl[0]!.chainageM
  const endCh = sortedCl[sortedCl.length - 1]!.chainageM
  const halfThick = Math.max(0.01, (options?.sliceThicknessM ?? 0.2) * 0.5)
  const maxR = Math.max(1.0, options?.maxRadiusM ?? 15.0)

  let targets: number[]
  if (options?.chainagesM && options.chainagesM.length > 0) {
    targets = [...options.chainagesM].filter((c) => Number.isFinite(c)).sort((a, b) => a - b)
  } else {
    const step = Math.max(0.2, options?.intervalM ?? 5.0)
    targets = []
    for (let c = startCh; c <= endCh + 1e-6; c += step) {
      targets.push(round(Math.min(c, endCh), 3))
    }
  }

  const interpolatePose = (
    ch: number
  ): {
    center: { x: number; y: number; z: number }
    T: { x: number; y: number; z: number }
    right: { x: number; y: number; z: number }
    up: { x: number; y: number; z: number }
  } => {
    let seg = 0
    while (seg < sortedCl.length - 2 && sortedCl[seg + 1]!.chainageM < ch) {
      seg += 1
    }
    const a = sortedCl[seg]!
    const b = sortedCl[seg + 1]!
    const span = Math.max(1e-9, b.chainageM - a.chainageM)
    const u = Math.max(0, Math.min(1, (ch - a.chainageM) / span))
    const center = {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      z: a.z + (b.z - a.z) * u
    }
    const tx = b.x - a.x
    const ty = b.y - a.y
    const tz = b.z - a.z
    const tLen = Math.max(1e-9, Math.hypot(tx, ty, tz))
    const T = { x: tx / tLen, y: ty / tLen, z: tz / tLen }

    // Horizontal right normal = T × WorldUp(0, 0, 1) = (Ty, -Tx, 0) normalized
    const rx = T.y
    const ry = -T.x
    const rLen = Math.hypot(rx, ry)
    const right = rLen > 1e-9 ? { x: rx / rLen, y: ry / rLen, z: 0 } : { x: 1, y: 0, z: 0 }

    // Local vertical up normal = right × T (pointing toward crown +Z)
    const upRaw = {
      x: right.y * T.z - right.z * T.y,
      y: right.z * T.x - right.x * T.z,
      z: right.x * T.y - right.y * T.x
    }
    const uLen = Math.max(1e-9, Math.hypot(upRaw.x, upRaw.y, upRaw.z))
    const up = { x: upRaw.x / uLen, y: upRaw.y / uLen, z: upRaw.z / uLen }

    return { center, T, right, up }
  }

  return targets.map((ch) => {
    const pose = interpolatePose(ch)
    const sectionPts: LaserScanPointCartesian[] = []
    for (const pt of points3d) {
      const dx = pt.x - pose.center.x
      const dy = pt.y - pose.center.y
      const dz = pt.z - pose.center.z
      const along = dx * pose.T.x + dy * pose.T.y + dz * pose.T.z
      if (Math.abs(along) > halfThick) continue
      const localX = dx * pose.right.x + dy * pose.right.y + dz * pose.right.z
      const localZ = dx * pose.up.x + dy * pose.up.y + dz * pose.up.z
      if (Math.hypot(localX, localZ) > maxR) continue
      sectionPts.push({
        xM: round(localX, 6),
        zM: round(localZ, 6)
      })
    }

    const km = Math.floor(ch / 1000)
    const rem = ch - km * 1000
    const sectionId = `K${km}+${rem.toFixed(1).padStart(5, '0')}`
    return {
      chainageM: ch,
      sectionId,
      center: {
        x: round(pose.center.x, 4),
        y: round(pose.center.y, 4),
        z: round(pose.center.z, 4)
      },
      tangent: {
        x: round(pose.T.x, 6),
        y: round(pose.T.y, 6),
        z: round(pose.T.z, 6)
      },
      pointCount: sectionPts.length,
      points: sectionPts
    }
  })
}
