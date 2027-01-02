/**
 * Deterministic Geotechnical & Monitoring Mechanics Kernel (Wave A · M6)
 *
 * 1. Shield Tunneling Loganathan-Poulos (1998) Subsurface Settlement & Peck Inverse Solver
 * 2. Foundation Pit m-Method / Beam-on-Elastic-Foundation FEM Inclinometer & Strut Servo Back-Analysis
 * 3. Pit Base Stability Checks: Basal Heave (JGJ 120 §4.2.4), Artesian Uplift / 突涌, Piping / Seepage (§4.2.5)
 * 4. Slope Stability: Swedish Slice (Fellenius) & Simplified Bishop Method with Auto Critical Circle Search (GB 50330)
 *
 * Every output carries explicit units, engineering assumptions, grounded reportFields provenance
 * (compatible with EngineeringReportHost), and the mandatory AI engineering disclaimer.
 */

import {
  MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
  type ReportFieldProvenanceV1
} from '../contracts/engineering-report-host.js'

const DEG2RAD = Math.PI / 180

export type PitSafetyGrade = 1 | 2 | 3

export interface GeotechCalculationMeta {
  standardBasis: string[]
  assumptions: string[]
  units: Record<string, string>
  disclaimer: string
  reportFields: ReportFieldProvenanceV1[]
}

// ============================================================================
// 1. Shield Tunneling: Loganathan-Poulos (1998) Subsurface + Peck Comparison
// ============================================================================

export interface ShieldSettlementPoint {
  /** Transverse offset from tunnel centerline x (m) */
  offsetM: number
  /** Observed vertical settlement magnitude (mm, positive downward; negative values accepted and normalized) */
  settlementMm: number
}

export interface ShieldTunnelSettlementInput {
  /** Tunnel outer diameter D (m) */
  tunnelDiameterM: number
  /** Depth from ground surface to tunnel axis H (m) */
  axisDepthM: number
  /** Depth of evaluation / buried target structure z (m, 0 = ground surface, 0 <= z < H - R) */
  evalDepthM?: number
  /** Soil undrained Poisson's ratio ν (typical soft clay 0.45~0.5, sand 0.30~0.35) */
  poissonRatio?: number
  /** Ground loss ratio V_L (%) for forward prediction when observations are omitted */
  groundLossPct?: number
  /** Optional transverse monitoring observations for inverse back-analysis */
  observations?: ShieldSettlementPoint[]
  /** Optional lateral center shift x0 (m) */
  centerOffsetM?: number
  /** Optional settlement warning limit (mm) */
  controlLimitMm?: number
}

export interface ShieldTunnelProfileSample {
  offsetM: number
  loganathanMm: number
  peckMm: number
}

export interface ShieldTunnelSettlementResult extends GeotechCalculationMeta {
  mode: 'forward' | 'inverse_fitted'
  tunnelDiameterM: number
  axisDepthM: number
  evalDepthM: number
  poissonRatio: number
  centerOffsetM: number
  /** Equivalent ground loss ratio V_L (%) */
  groundLossPct: number
  /** Equivalent gap parameter g (mm) */
  gapParameterMm: number
  /** Peak vertical settlement at evaluation depth (mm, downward positive) */
  maxSettlementMm: number
  /** Equivalent Peck trough width i (m) */
  peckTroughWidthM: number
  /** Dimensionless trough width parameter K = i / (H - z) */
  troughWidthFactorK: number
  /** Maximum transverse differential slope (‰) */
  maxTransverseSlopePermille: number
  /** Fit metrics when observations are provided */
  fitMetrics?: {
    observationCount: number
    rSquared: number
    rmseMm: number
    maxResidualMm: number
  }
  controlStatus?: 'within_limit' | 'exceeds_limit'
  profileCurve: ShieldTunnelProfileSample[]
  svgChart: string
  summaryZh: string
}

/** Unit-ground-loss (ε0 = 1) Loganathan-Poulos (1998) shape factor in meters. */
function loganathanShapeFactorM(
  x: number,
  z: number,
  R: number,
  H: number,
  nu: number
): number {
  const zmH = z - H
  const zpH = z + H
  const denom1 = x * x + zmH * zmH
  const denom2 = x * x + zpH * zpH
  if (denom1 <= 1e-9 || denom2 <= 1e-9) return 0
  const term1 = -zmH / denom1
  const term2 = ((3 - 4 * nu) * zpH) / denom2
  const term3 = (-2 * z * (x * x - zpH * zpH)) / (denom2 * denom2)
  const expArg = -((1.38 * x * x) / ((H + R) * (H + R)) + (0.69 * z * z) / (H * H))
  return R * R * (term1 + term2 + term3) * Math.exp(expArg)
}

function buildShieldSettlementSvg(
  curve: readonly ShieldTunnelProfileSample[],
  observations: readonly ShieldSettlementPoint[],
  evalDepthM: number,
  maxMm: number
): string {
  const W = 620
  const H = 260
  const padL = 52
  const padR = 20
  const padT = 34
  const padB = 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const xs = curve.map((p) => p.offsetM)
  const minX = Math.min(...xs, -20)
  const maxX = Math.max(...xs, 20)
  const spanX = Math.max(1e-6, maxX - minX)
  const maxY = Math.max(5, maxMm * 1.22, ...observations.map((o) => Math.abs(o.settlementMm) * 1.2))

  const sx = (x: number): number => padL + ((x - minX) / spanX) * plotW
  const sy = (s: number): number => padT + (Math.max(0, s) / maxY) * plotH

  const lpPath = curve
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.offsetM).toFixed(1)},${sy(p.loganathanMm).toFixed(1)}`)
    .join(' ')
  const peckPath = curve
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.offsetM).toFixed(1)},${sy(p.peckMm).toFixed(1)}`)
    .join(' ')
  const obsDots = observations
    .map(
      (o) =>
        `<circle cx="${sx(o.offsetM).toFixed(1)}" cy="${sy(Math.abs(o.settlementMm)).toFixed(1)}" r="3.6" fill="#dc2626" stroke="#ffffff" stroke-width="1"/>`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="盾构隧道沉降槽 Loganathan-Poulos 与 Peck 对比曲线">`,
    `<rect width="${W}" height="${H}" rx="8" fill="#ffffff"/>`,
    `<text x="16" y="22" font-family="system-ui, sans-serif" font-size="12.5" font-weight="700" fill="#0f172a">盾构沉降槽分析（深度 z=${evalDepthM.toFixed(1)} m · Loganathan-Poulos 实线 / Peck 虚线）</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#94a3b8" stroke-width="1"/>`,
    `<line x1="${sx(0).toFixed(1)}" y1="${padT}" x2="${sx(0).toFixed(1)}" y2="${H - padB}" stroke="#cbd5e1" stroke-dasharray="4 3"/>`,
    `<path d="${peckPath}" fill="none" stroke="#64748b" stroke-width="1.6" stroke-dasharray="5 4"/>`,
    `<path d="${lpPath}" fill="none" stroke="#2563eb" stroke-width="2.2"/>`,
    obsDots,
    `<text x="${padL}" y="${H - 10}" font-family="system-ui, sans-serif" font-size="10.5" fill="#475569">横向距隧道轴线 x (m): ${minX.toFixed(0)} ~ +${maxX.toFixed(0)} m | 峰值沉降 ${maxMm.toFixed(2)} mm</text>`,
    `</svg>`
  ].join('')
}

export function solveShieldTunnelSettlement(
  input: ShieldTunnelSettlementInput
): ShieldTunnelSettlementResult {
  const D = input.tunnelDiameterM
  const H = input.axisDepthM
  const z = input.evalDepthM ?? 0
  const nu = input.poissonRatio ?? 0.45
  if (!Number.isFinite(D) || D <= 0.5 || D > 25) {
    throw new Error('盾构管径 tunnelDiameterM 须在 0.5 ~ 25 m 之间')
  }
  const R = D / 2
  if (!Number.isFinite(H) || H <= R + 0.5) {
    throw new Error('隧道轴线埋深 axisDepthM 必须大于隧道半径 R + 0.5 m')
  }
  if (!Number.isFinite(z) || z < 0 || z >= H - R) {
    throw new Error('评价深度 evalDepthM 须满足 0 <= z < H - R（位于隧道拱顶之上）')
  }
  if (!Number.isFinite(nu) || nu < 0.1 || nu >= 0.5) {
    throw new Error('土体泊松比 poissonRatio 须在 [0.10, 0.50) 范围内')
  }

  const obs = (input.observations ?? [])
    .filter((o) => Number.isFinite(o.offsetM) && Number.isFinite(o.settlementMm))
    .map((o) => ({ offsetM: o.offsetM, settlementMm: Math.abs(o.settlementMm) }))

  let x0 = input.centerOffsetM ?? 0
  let eps0 = (input.groundLossPct ?? 1.2) / 100
  let mode: 'forward' | 'inverse_fitted' = 'forward'
  let fitMetrics: ShieldTunnelSettlementResult['fitMetrics']

  if (obs.length >= 3) {
    mode = 'inverse_fitted'
    // Grid search over center shift x0 with closed-form optimal linear ground loss ε0*
    const minObsX = Math.min(...obs.map((o) => o.offsetM))
    const maxObsX = Math.max(...obs.map((o) => o.offsetM))
    const span = Math.max(2, Math.min(8, (maxObsX - minObsX) * 0.25))
    let bestSse = Infinity
    let bestX0 = x0
    let bestEps0 = 0.01

    const evalCandidate = (candX0: number): { eps: number; sse: number } => {
      let num = 0
      let den = 0
      for (const p of obs) {
        const phiMm = loganathanShapeFactorM(p.offsetM - candX0, z, R, H, nu) * 1000
        num += phiMm * p.settlementMm
        den += phiMm * phiMm
      }
      const candEps = den > 1e-12 ? Math.max(1e-5, Math.min(0.25, num / den)) : 0.01
      let sse = 0
      for (const p of obs) {
        const pred = candEps * loganathanShapeFactorM(p.offsetM - candX0, z, R, H, nu) * 1000
        const err = p.settlementMm - pred
        sse += err * err
      }
      return { eps: candEps, sse }
    }

    for (let step = -24; step <= 24; step += 1) {
      const candX0 = x0 + (step / 24) * span
      const { eps, sse } = evalCandidate(candX0)
      if (sse < bestSse) {
        bestSse = sse
        bestX0 = candX0
        bestEps0 = eps
      }
    }
    // Fine local refinement around bestX0
    const fineStep = span / 24
    for (let step = -12; step <= 12; step += 1) {
      const candX0 = bestX0 + (step / 12) * fineStep
      const { eps, sse } = evalCandidate(candX0)
      if (sse < bestSse) {
        bestSse = sse
        bestX0 = candX0
        bestEps0 = eps
      }
    }

    x0 = bestX0
    eps0 = bestEps0

    const meanY = obs.reduce((acc, p) => acc + p.settlementMm, 0) / obs.length
    let ssTot = 0
    let maxRes = 0
    for (const p of obs) {
      const pred = eps0 * loganathanShapeFactorM(p.offsetM - x0, z, R, H, nu) * 1000
      maxRes = Math.max(maxRes, Math.abs(p.settlementMm - pred))
      ssTot += (p.settlementMm - meanY) * (p.settlementMm - meanY)
    }
    const rSquared = ssTot > 1e-12 ? Math.max(0, 1 - bestSse / ssTot) : 1
    const rmseMm = Math.sqrt(bestSse / obs.length)
    fitMetrics = {
      observationCount: obs.length,
      rSquared: Number(rSquared.toFixed(4)),
      rmseMm: Number(rmseMm.toFixed(3)),
      maxResidualMm: Number(maxRes.toFixed(3))
    }
  }

  const groundLossPct = eps0 * 100
  const gapParameterMm = 2 * R * (Math.sqrt(1 + eps0) - 1) * 1000
  const maxSettlementMm = eps0 * loganathanShapeFactorM(0, z, R, H, nu) * 1000

  // Equivalent Peck trough width matching equal area (volume conservation: Vs = sqrt(2*pi) * i * Smax)
  const volumeLossM2 = Math.PI * R * R * eps0
  const peckTroughWidthM =
    maxSettlementMm > 1e-6 ? volumeLossM2 / (Math.sqrt(2 * Math.PI) * (maxSettlementMm / 1000)) : 0.5 * (H - z)
  const troughWidthFactorK = peckTroughWidthM / Math.max(0.5, H - z)

  const halfSpan = Math.max(20, Math.ceil(peckTroughWidthM * 3.5))
  const profileCurve: ShieldTunnelProfileSample[] = []
  let maxSlopePermille = 0
  const nPts = 41
  for (let idx = 0; idx < nPts; idx += 1) {
    const offsetM = -halfSpan + (2 * halfSpan * idx) / (nPts - 1)
    const lpMm = eps0 * loganathanShapeFactorM(offsetM - x0, z, R, H, nu) * 1000
    const peckMm =
      maxSettlementMm * Math.exp(-((offsetM - x0) * (offsetM - x0)) / (2 * peckTroughWidthM * peckTroughWidthM))
    profileCurve.push({
      offsetM: Number(offsetM.toFixed(2)),
      loganathanMm: Number(lpMm.toFixed(3)),
      peckMm: Number(peckMm.toFixed(3))
    })
    if (idx > 0) {
      const prev = profileCurve[idx - 1]!
      const dxM = offsetM - prev.offsetM
      const slopePermille = Math.abs(lpMm - prev.loganathanMm) / Math.max(1e-6, dxM) // mm/m == ‰
      if (slopePermille > maxSlopePermille) maxSlopePermille = slopePermille
    }
  }

  const controlStatus =
    typeof input.controlLimitMm === 'number' && Number.isFinite(input.controlLimitMm)
      ? maxSettlementMm <= input.controlLimitMm
        ? 'within_limit'
        : 'exceeds_limit'
      : undefined

  const svgChart = buildShieldSettlementSvg(profileCurve, obs, z, maxSettlementMm)

  const reportFields: ReportFieldProvenanceV1[] = [
    {
      fieldKey: 'shield_max_settlement',
      label: '盾构最大沉降',
      unit: 'mm',
      computedValue: Number(maxSettlementMm.toFixed(2)),
      sourceKind: 'computation',
      sourceRef: 'geotech:loganathan-poulos-1998',
      aliases: ['最大沉降', '峰值沉降', 'Smax']
    },
    {
      fieldKey: 'shield_ground_loss',
      label: '地层损失率',
      unit: '%',
      computedValue: Number(groundLossPct.toFixed(3)),
      sourceKind: 'computation',
      sourceRef: 'geotech:loganathan-poulos-1998',
      aliases: ['VL', '地层损失']
    },
    {
      fieldKey: 'shield_trough_width_i',
      label: '沉降槽宽度系数',
      unit: 'm',
      computedValue: Number(peckTroughWidthM.toFixed(2)),
      sourceKind: 'computation',
      sourceRef: 'geotech:peck-equivalent',
      aliases: ['槽宽系数']
    }
  ]

  const summaryZh =
    mode === 'inverse_fitted' && fitMetrics
      ? `Loganathan-Poulos (1998) 地层沉降反演（深度 z=${z.toFixed(1)} m，R²=${fitMetrics.rSquared.toFixed(4)}，RMSE=${fitMetrics.rmseMm.toFixed(2)} mm）：反演地层损失率 V_L=${groundLossPct.toFixed(3)}%（等效间隙参数 g=${gapParameterMm.toFixed(1)} mm），峰值沉降 Smax=${maxSettlementMm.toFixed(2)} mm，等效 Peck 槽宽 i=${peckTroughWidthM.toFixed(2)} m（K=${troughWidthFactorK.toFixed(3)}），最大横向坡度 ${maxSlopePermille.toFixed(2)}‰。`
      : `Loganathan-Poulos (1998) 地层沉降预测（D=${D.toFixed(2)} m，H=${H.toFixed(1)} m，z=${z.toFixed(1)} m，V_L=${groundLossPct.toFixed(2)}%）：峰值沉降 Smax=${maxSettlementMm.toFixed(2)} mm，等效 Peck 槽宽 i=${peckTroughWidthM.toFixed(2)} m（K=${troughWidthFactorK.toFixed(3)}），最大横向坡度 ${maxSlopePermille.toFixed(2)}‰。`

  return {
    mode,
    tunnelDiameterM: D,
    axisDepthM: H,
    evalDepthM: z,
    poissonRatio: nu,
    centerOffsetM: Number(x0.toFixed(3)),
    groundLossPct: Number(groundLossPct.toFixed(4)),
    gapParameterMm: Number(gapParameterMm.toFixed(2)),
    maxSettlementMm: Number(maxSettlementMm.toFixed(3)),
    peckTroughWidthM: Number(peckTroughWidthM.toFixed(3)),
    troughWidthFactorK: Number(troughWidthFactorK.toFixed(4)),
    maxTransverseSlopePermille: Number(maxSlopePermille.toFixed(3)),
    ...(fitMetrics ? { fitMetrics } : {}),
    ...(controlStatus ? { controlStatus } : {}),
    profileCurve,
    svgChart,
    summaryZh,
    standardBasis: ['GB 50911-2013', 'Loganathan & Poulos (1998)', 'Peck (1969)'],
    assumptions: [
      '采用均质各向同性弹性半空间无排水非均匀径向收敛假设（Loganathan-Poulos 1998 解析解）。',
      '等效 Peck 沉降槽宽度按体积守恒原则换算，用于与既有监测统计口径对比。',
      '复杂分层软土、高承压水或同步注浆滞后工况须结合现场实测剖面反演标定。'
    ],
    units: {
      settlement: 'mm',
      depth: 'm',
      groundLoss: '%',
      gapParameter: 'mm',
      slope: '‰'
    },
    disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
    reportFields
  }
}

// ============================================================================
// 2. Foundation Pit m-Method / Elastic Beam FEM Servo Back-Analysis
// ============================================================================

export interface PitStrutSpec {
  /** Strut elevation depth below ground surface (m) */
  depthM: number
  /** Equivalent strut axial stiffness per meter run k_s (kN/m^2 = kN/(m·m)) */
  stiffnessKnPerM2: number
  /** Optional prestress axial force per meter run (kN/m) */
  prestressKnPerM?: number
  /** Optional measured strut axial force for servo calibration (kN/m) */
  measuredForceKnPerM?: number
}

export interface InclinometerReading {
  depthM: number
  /** Measured lateral deflection toward pit (mm) */
  deflectionMm: number
}

export interface FoundationPitMMethodInput {
  /** Excavation depth h (m) */
  excavationDepthM: number
  /** Wall embedment depth below pit base d (m) */
  embedmentDepthM: number
  /** Wall flexural stiffness EI per unit meter run (kN·m^2/m), e.g. 800mm diaphragm wall ~ 1.0e6 */
  wallEiKnM2PerM: number
  /** Average soil unit weight γ (kN/m^3) */
  soilUnitWeightKnM3: number
  /** Average soil cohesion c (kPa) */
  cohesionKpa: number
  /** Average soil internal friction angle φ (deg) */
  frictionAngleDeg: number
  /** Ground surface surcharge q (kPa) */
  surchargeKpa?: number
  /** Initial / forward subgrade reaction coefficient m (kN/m^4) */
  initialMKnPerM4: number
  /** Discrete struts */
  struts?: PitStrutSpec[]
  /** Optional measured inclinometer profile enabling m-value servo back-analysis */
  measuredInclinometer?: InclinometerReading[]
  /** Number of beam elements (default 28, range 12..48) */
  elementCount?: number
  /** Toe boundary condition: 'hinged' (default) or 'fixed' */
  toeCondition?: 'hinged' | 'fixed'
  /** Optional search bounds for m back-analysis */
  mSearchMinKnPerM4?: number
  mSearchMaxKnPerM4?: number
}

export interface PitWallProfileNode {
  depthM: number
  deflectionMm: number
  bendingMomentKnMPerM: number
  shearForceKnPerM: number
}

export interface PitStrutResult {
  depthM: number
  computedForceKnPerM: number
  measuredForceKnPerM?: number
  errorPct?: number
}

export interface FoundationPitMMethodResult extends GeotechCalculationMeta {
  mode: 'forward' | 'servo_back_analysis'
  excavationDepthM: number
  wallTotalLengthM: number
  initialMKnPerM4: number
  calibratedMKnPerM4: number
  maxDeflectionMm: number
  maxDeflectionDepthM: number
  maxBendingMomentKnMPerM: number
  maxBendingMomentDepthM: number
  strutResults: PitStrutResult[]
  profile: PitWallProfileNode[]
  backAnalysisMetrics?: {
    initialRmseMm: number
    calibratedRmseMm: number
    rSquared: number
    improvementPct: number
  }
  svgChart: string
  summaryZh: string
}

/** Dense linear solver Ax = b using Gaussian elimination with partial pivoting. */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]!])

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxAbs = Math.abs(M[col]![col]!)
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(M[r]![col]!)
      if (v > maxAbs) {
        maxAbs = v
        pivotRow = r
      }
    }
    if (maxAbs < 1e-14) {
      throw new Error('弹性地基梁刚度矩阵奇异，请检查嵌固深度、刚度 EI 与支撑约束参数。')
    }
    if (pivotRow !== col) {
      const tmp = M[col]!
      M[col] = M[pivotRow]!
      M[pivotRow] = tmp
    }
    const pivot = M[col]![col]!
    for (let r = col + 1; r < n; r += 1) {
      const factor = M[r]![col]! / pivot
      if (Math.abs(factor) < 1e-16) continue
      for (let c = col; c <= n; c += 1) {
        M[r]![c] = M[r]![c]! - factor * M[col]![c]!
      }
    }
  }

  const x = new Array<number>(n).fill(0)
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = M[r]![n]!
    for (let c = r + 1; c < n; c += 1) {
      sum -= M[r]![c]! * x[c]!
    }
    x[r] = sum / M[r]![r]!
  }
  return x
}

function solveBeamMMethodOnce(
  input: FoundationPitMMethodInput,
  mVal: number,
  nElem: number
): {
  nodesZ: number[]
  deflectionsM: number[]
  momentsKnM: number[]
  shearsKn: number[]
  strutForces: PitStrutResult[]
} {
  const h = input.excavationDepthM
  const L = h + input.embedmentDepthM
  const EI = input.wallEiKnM2PerM
  const gamma = input.soilUnitWeightKnM3
  const c = input.cohesionKpa
  const phiRad = input.frictionAngleDeg * DEG2RAD
  const q = input.surchargeKpa ?? 0
  const Ka = Math.pow(Math.tan(Math.PI / 4 - phiRad / 2), 2)
  const sqrtKa = Math.sqrt(Ka)

  const nNodes = nElem + 1
  const dof = 2 * nNodes
  const dz = L / nElem
  const nodesZ = Array.from({ length: nNodes }, (_, i) => i * dz)

  const K: number[][] = Array.from({ length: dof }, () => new Array<number>(dof).fill(0))
  const F = new Array<number>(dof).fill(0)

  const activePressure = (z: number): number => {
    const raw = (gamma * z + q) * Ka - 2 * c * sqrtKa
    return Math.max(0, raw)
  }

  // Assemble Euler-Bernoulli beam elements + Winkler passive-zone foundation (z > h)
  const cEI = EI / (dz * dz * dz)
  const kBeam = [
    [12, 6 * dz, -12, 6 * dz],
    [6 * dz, 4 * dz * dz, -6 * dz, 2 * dz * dz],
    [-12, -6 * dz, 12, -6 * dz],
    [6 * dz, 2 * dz * dz, -6 * dz, 4 * dz * dz]
  ]

  // 2-point Gauss quadrature for consistent Winkler matrix & active earth pressure load
  const gaussXi = [-1 / Math.sqrt(3), 1 / Math.sqrt(3)]
  for (let e = 0; e < nElem; e += 1) {
    const z1 = nodesZ[e]!
    const idx = [2 * e, 2 * e + 1, 2 * (e + 1), 2 * (e + 1) + 1]

    for (let a = 0; a < 4; a += 1) {
      for (let b = 0; b < 4; b += 1) {
        K[idx[a]!]![idx[b]!]! += cEI * kBeam[a]![b]!
      }
    }

    for (const xi of gaussXi) {
      const s = (xi + 1) / 2 // local coord in [0, 1]
      const z = z1 + s * dz
      const J = dz / 2 // dx/dxi
      const N = [
        1 - 3 * s * s + 2 * s * s * s,
        dz * (s - 2 * s * s + s * s * s),
        3 * s * s - 2 * s * s * s,
        dz * (-s * s + s * s * s)
      ]
      const pLoad = activePressure(z)
      for (let a = 0; a < 4; a += 1) {
        F[idx[a]!]! += N[a]! * pLoad * J
      }
      if (z > h) {
        const kh = mVal * (z - h)
        for (let a = 0; a < 4; a += 1) {
          for (let b = 0; b < 4; b += 1) {
            K[idx[a]!]![idx[b]!]! += kh * N[a]! * N[b]! * J
          }
        }
      }
    }
  }

  // Discrete strut springs & prestress
  const struts = input.struts ?? []
  const strutNodeMap: Array<{ strut: PitStrutSpec; node: number }> = []
  for (const strut of struts) {
    const nearest = Math.max(0, Math.min(nNodes - 1, Math.round(strut.depthM / dz)))
    const wDof = 2 * nearest
    K[wDof]![wDof]! += Math.max(0, strut.stiffnessKnPerM2)
    if (typeof strut.prestressKnPerM === 'number' && Number.isFinite(strut.prestressKnPerM)) {
      F[wDof]! -= strut.prestressKnPerM
    }
    strutNodeMap.push({ strut, node: nearest })
  }

  // Toe boundary condition via penalty method (numerically clean & preserves indexing)
  const toeW = 2 * (nNodes - 1)
  const toeTheta = toeW + 1
  const penalty = 1e14
  K[toeW]![toeW]! += penalty
  if (input.toeCondition === 'fixed') {
    K[toeTheta]![toeTheta]! += penalty
  }

  const u = solveLinearSystem(K, F)
  const deflectionsM = Array.from({ length: nNodes }, (_, i) => u[2 * i]!)
  const momentsKnM = new Array<number>(nNodes).fill(0)
  const shearsKn = new Array<number>(nNodes).fill(0)

  // Compute nodal bending moments M = EI * w'' and shear V = EI * w''' via element Hermite derivatives
  for (let e = 0; e < nElem; e += 1) {
    const w1 = u[2 * e]!
    const t1 = u[2 * e + 1]!
    const w2 = u[2 * (e + 1)]!
    const t2 = u[2 * (e + 1) + 1]!
    const mStart = EI * ((-6 * w1 - 4 * dz * t1 + 6 * w2 - 2 * dz * t2) / (dz * dz))
    const mEnd = EI * ((6 * w1 + 2 * dz * t1 - 6 * w2 + 4 * dz * t2) / (dz * dz))
    const vConst = EI * ((12 * w1 + 6 * dz * t1 - 12 * w2 + 6 * dz * t2) / (dz * dz * dz))
    momentsKnM[e] = e === 0 ? mStart : (momentsKnM[e]! + mStart) / 2
    momentsKnM[e + 1] = mEnd
    shearsKn[e] = e === 0 ? vConst : (shearsKn[e]! + vConst) / 2
    shearsKn[e + 1] = vConst
  }

  const strutForces: PitStrutResult[] = strutNodeMap.map(({ strut, node }) => {
    const w = deflectionsM[node]!
    const computedForce = (strut.prestressKnPerM ?? 0) + strut.stiffnessKnPerM2 * w
    const errorPct =
      typeof strut.measuredForceKnPerM === 'number' && Math.abs(strut.measuredForceKnPerM) > 1e-6
        ? ((computedForce - strut.measuredForceKnPerM) / strut.measuredForceKnPerM) * 100
        : undefined
    return {
      depthM: strut.depthM,
      computedForceKnPerM: Number(computedForce.toFixed(2)),
      ...(typeof strut.measuredForceKnPerM === 'number'
        ? { measuredForceKnPerM: strut.measuredForceKnPerM }
        : {}),
      ...(errorPct !== undefined ? { errorPct: Number(errorPct.toFixed(2)) } : {})
    }
  })

  return { nodesZ, deflectionsM, momentsKnM, shearsKn, strutForces }
}

function interpolateDepthMm(nodesZ: readonly number[], deflectionsM: readonly number[], depthM: number): number {
  if (depthM <= nodesZ[0]!) return deflectionsM[0]! * 1000
  const last = nodesZ.length - 1
  if (depthM >= nodesZ[last]!) return deflectionsM[last]! * 1000
  for (let i = 0; i < last; i += 1) {
    const z0 = nodesZ[i]!
    const z1 = nodesZ[i + 1]!
    if (depthM >= z0 && depthM <= z1) {
      const t = (depthM - z0) / Math.max(1e-9, z1 - z0)
      return (deflectionsM[i]! * (1 - t) + deflectionsM[i + 1]! * t) * 1000
    }
  }
  return 0
}

function buildPitInclinometerSvg(
  profile: readonly PitWallProfileNode[],
  measured: readonly InclinometerReading[],
  excavationDepthM: number,
  calibratedM: number
): string {
  const W = 540
  const H = 300
  const padL = 56
  const padR = 24
  const padT = 36
  const padB = 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const maxZ = Math.max(...profile.map((p) => p.depthM), 10)
  const maxDef = Math.max(
    10,
    ...profile.map((p) => Math.abs(p.deflectionMm) * 1.25),
    ...measured.map((m) => Math.abs(m.deflectionMm) * 1.25)
  )
  const sx = (mm: number): number => padL + (Math.max(0, mm) / maxDef) * plotW
  const sy = (z: number): number => padT + (z / maxZ) * plotH

  const linePath = profile
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.deflectionMm).toFixed(1)},${sy(p.depthM).toFixed(1)}`)
    .join(' ')
  const measDots = measured
    .map(
      (m) =>
        `<circle cx="${sx(m.deflectionMm).toFixed(1)}" cy="${sy(m.depthM).toFixed(1)}" r="3.5" fill="#dc2626" stroke="#ffffff" stroke-width="1"/>`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="基坑 m 法弹性地基梁测斜反演曲线">`,
    `<rect width="${W}" height="${H}" rx="8" fill="#ffffff"/>`,
    `<text x="16" y="22" font-family="system-ui, sans-serif" font-size="12.5" font-weight="700" fill="#0f172a">基坑 m 法支护挠曲曲线（反演 m=${calibratedM.toFixed(0)} kN/m⁴）</text>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#64748b" stroke-width="1.2"/>`,
    `<line x1="${padL}" y1="${sy(excavationDepthM).toFixed(1)}" x2="${W - padR}" y2="${sy(excavationDepthM).toFixed(1)}" stroke="#d97706" stroke-dasharray="5 3"/>`,
    `<text x="${W - padR - 92}" y="${(sy(excavationDepthM) - 5).toFixed(1)}" font-family="system-ui, sans-serif" font-size="10" fill="#b45309">坑底 h=${excavationDepthM.toFixed(1)}m</text>`,
    `<path d="${linePath}" fill="none" stroke="#2563eb" stroke-width="2.2"/>`,
    measDots,
    `<text x="${padL}" y="${H - 10}" font-family="system-ui, sans-serif" font-size="10.5" fill="#475569">水平位移 (mm): 0 ~ ${maxDef.toFixed(1)} mm | 深度 0 ~ ${maxZ.toFixed(1)} m</text>`,
    `</svg>`
  ].join('')
}

export function solveFoundationPitMMethod(
  input: FoundationPitMMethodInput
): FoundationPitMMethodResult {
  if (!Number.isFinite(input.excavationDepthM) || input.excavationDepthM <= 0.5) {
    throw new Error('基坑开挖深度 excavationDepthM 须大于 0.5 m')
  }
  if (!Number.isFinite(input.embedmentDepthM) || input.embedmentDepthM <= 0.5) {
    throw new Error('支护嵌固深度 embedmentDepthM 须大于 0.5 m')
  }
  if (!Number.isFinite(input.wallEiKnM2PerM) || input.wallEiKnM2PerM <= 100) {
    throw new Error('围护墙抗弯刚度 wallEiKnM2PerM 须大于 100 kN·m²/m')
  }
  if (!Number.isFinite(input.initialMKnPerM4) || input.initialMKnPerM4 <= 0) {
    throw new Error('初始地基比例系数 initialMKnPerM4 须大于 0')
  }

  const nElem = Math.max(12, Math.min(48, Math.round(input.elementCount ?? 28)))
  const measured = (input.measuredInclinometer ?? []).filter(
    (p) => Number.isFinite(p.depthM) && Number.isFinite(p.deflectionMm)
  )

  let calibratedM = input.initialMKnPerM4
  let mode: 'forward' | 'servo_back_analysis' = 'forward'
  let backAnalysisMetrics: FoundationPitMMethodResult['backAnalysisMetrics']

  const evalMismatch = (mVal: number): { rmseMm: number; loss: number; rSquared: number } => {
    const sol = solveBeamMMethodOnce(input, mVal, nElem)
    let sse = 0
    const meanY = measured.reduce((acc, p) => acc + p.deflectionMm, 0) / Math.max(1, measured.length)
    let ssTot = 0
    for (const p of measured) {
      const pred = interpolateDepthMm(sol.nodesZ, sol.deflectionsM, p.depthM)
      const err = pred - p.deflectionMm
      sse += err * err
      ssTot += (p.deflectionMm - meanY) * (p.deflectionMm - meanY)
    }
    const rmseMm = Math.sqrt(sse / Math.max(1, measured.length))
    // Include strut axial force residual weighting if measured strut forces exist
    let strutPenalty = 0
    for (const sr of sol.strutForces) {
      if (typeof sr.measuredForceKnPerM === 'number' && Math.abs(sr.measuredForceKnPerM) > 1e-6) {
        const rel = (sr.computedForceKnPerM - sr.measuredForceKnPerM) / sr.measuredForceKnPerM
        strutPenalty += (rel * 10) * (rel * 10)
      }
    }
    const rSquared = ssTot > 1e-12 ? Math.max(0, 1 - sse / ssTot) : 1
    return { rmseMm, loss: sse / Math.max(1, measured.length) + strutPenalty, rSquared }
  }

  if (measured.length >= 3) {
    mode = 'servo_back_analysis'
    const initialEval = evalMismatch(input.initialMKnPerM4)
    const mMin = Math.max(200, input.mSearchMinKnPerM4 ?? input.initialMKnPerM4 * 0.15)
    const mMax = Math.max(mMin * 2, input.mSearchMaxKnPerM4 ?? input.initialMKnPerM4 * 6)

    // Coarse log-space grid + golden-section refinement on log(m)
    const logMin = Math.log(mMin)
    const logMax = Math.log(mMax)
    let bestLog = Math.log(input.initialMKnPerM4)
    let bestLoss = initialEval.loss
    const gridN = 24
    for (let i = 0; i <= gridN; i += 1) {
      const lm = logMin + ((logMax - logMin) * i) / gridN
      const res = evalMismatch(Math.exp(lm))
      if (res.loss < bestLoss) {
        bestLoss = res.loss
        bestLog = lm
      }
    }
    const bracketHalf = (logMax - logMin) / gridN
    let a = Math.max(logMin, bestLog - bracketHalf)
    let b = Math.min(logMax, bestLog + bracketHalf)
    const phi = (Math.sqrt(5) - 1) / 2
    for (let iter = 0; iter < 18; iter += 1) {
      const c1 = b - phi * (b - a)
      const c2 = a + phi * (b - a)
      if (evalMismatch(Math.exp(c1)).loss < evalMismatch(Math.exp(c2)).loss) {
        b = c2
      } else {
        a = c1
      }
    }
    calibratedM = Math.exp((a + b) / 2)
    const finalEval = evalMismatch(calibratedM)
    const improvementPct =
      initialEval.rmseMm > 1e-6
        ? ((initialEval.rmseMm - finalEval.rmseMm) / initialEval.rmseMm) * 100
        : 0
    backAnalysisMetrics = {
      initialRmseMm: Number(initialEval.rmseMm.toFixed(3)),
      calibratedRmseMm: Number(finalEval.rmseMm.toFixed(3)),
      rSquared: Number(finalEval.rSquared.toFixed(4)),
      improvementPct: Number(improvementPct.toFixed(2))
    }
  }

  const finalSol = solveBeamMMethodOnce(input, calibratedM, nElem)
  const profile: PitWallProfileNode[] = finalSol.nodesZ.map((z, i) => ({
    depthM: Number(z.toFixed(3)),
    deflectionMm: Number((finalSol.deflectionsM[i]! * 1000).toFixed(3)),
    bendingMomentKnMPerM: Number(finalSol.momentsKnM[i]!.toFixed(2)),
    shearForceKnPerM: Number(finalSol.shearsKn[i]!.toFixed(2))
  }))

  let maxDefNode = profile[0]!
  let maxMomNode = profile[0]!
  for (const node of profile) {
    if (Math.abs(node.deflectionMm) > Math.abs(maxDefNode.deflectionMm)) maxDefNode = node
    if (Math.abs(node.bendingMomentKnMPerM) > Math.abs(maxMomNode.bendingMomentKnMPerM)) maxMomNode = node
  }

  const svgChart = buildPitInclinometerSvg(profile, measured, input.excavationDepthM, calibratedM)

  const reportFields: ReportFieldProvenanceV1[] = [
    {
      fieldKey: 'pit_calibrated_m',
      label: '反演水平基床比例系数 m',
      unit: 'kN/m⁴',
      computedValue: Number(calibratedM.toFixed(1)),
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-m-method-fem',
      standardCode: 'JGJ 120-2012',
      aliases: ['比例系数m', '基床系数']
    },
    {
      fieldKey: 'pit_max_wall_deflection',
      label: '围护墙最大水平位移',
      unit: 'mm',
      computedValue: Number(maxDefNode.deflectionMm.toFixed(2)),
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-m-method-fem',
      standardCode: 'JGJ 120-2012',
      aliases: ['最大侧移', '最大水平位移']
    },
    {
      fieldKey: 'pit_max_bending_moment',
      label: '围护墙最大弯矩',
      unit: 'kN·m/m',
      computedValue: Number(Math.abs(maxMomNode.bendingMomentKnMPerM).toFixed(1)),
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-m-method-fem',
      standardCode: 'JGJ 120-2012',
      aliases: ['最大弯矩']
    }
  ]

  const summaryZh =
    mode === 'servo_back_analysis' && backAnalysisMetrics
      ? `基坑 m 法弹性地基梁有限元伺服反演（JGJ 120-2012 §4.1.1）：水平抗力比例系数 m 由初始 ${input.initialMKnPerM4.toFixed(0)} 标定为 ${calibratedM.toFixed(0)} kN/m⁴，测斜拟合 RMSE 由 ${backAnalysisMetrics.initialRmseMm.toFixed(2)} mm 降至 ${backAnalysisMetrics.calibratedRmseMm.toFixed(2)} mm（R²=${backAnalysisMetrics.rSquared.toFixed(4)}）；围护墙最大水平位移 ${maxDefNode.deflectionMm.toFixed(2)} mm（位于深度 ${maxDefNode.depthM.toFixed(1)} m），最大弯矩 ${Math.abs(maxMomNode.bendingMomentKnMPerM).toFixed(1)} kN·m/m。`
      : `基坑 m 法弹性地基梁有限元正算（m=${calibratedM.toFixed(0)} kN/m⁴，h=${input.excavationDepthM.toFixed(1)} m，嵌固 ${input.embedmentDepthM.toFixed(1)} m）：围护墙最大水平位移 ${maxDefNode.deflectionMm.toFixed(2)} mm（深度 ${maxDefNode.depthM.toFixed(1)} m），最大弯矩 ${Math.abs(maxMomNode.bendingMomentKnMPerM).toFixed(1)} kN·m/m。`

  return {
    mode,
    excavationDepthM: input.excavationDepthM,
    wallTotalLengthM: Number((input.excavationDepthM + input.embedmentDepthM).toFixed(3)),
    initialMKnPerM4: input.initialMKnPerM4,
    calibratedMKnPerM4: Number(calibratedM.toFixed(2)),
    maxDeflectionMm: Number(maxDefNode.deflectionMm.toFixed(3)),
    maxDeflectionDepthM: maxDefNode.depthM,
    maxBendingMomentKnMPerM: Number(Math.abs(maxMomNode.bendingMomentKnMPerM).toFixed(2)),
    maxBendingMomentDepthM: maxMomNode.depthM,
    strutResults: finalSol.strutForces,
    profile,
    ...(backAnalysisMetrics ? { backAnalysisMetrics } : {}),
    svgChart,
    summaryZh,
    standardBasis: ['JGJ 120-2012 §4.1.1', 'GB 50497-2019'],
    assumptions: [
      '采用 JGJ 120 平面弹性支点法（m 法）一维 Euler-Bernoulli 梁有限元离散求解，坑底以下被动区土体弹簧刚度 k_h(z) = m(z - h)。',
      '坑外主动土压力按朗肯主动土压力理论（水土合算/均质等效参数）计入地面超载，未计入时空效应三维角隅加强。',
      '反演所得等效 m 值反映当前开挖工况下的综合土体刚度，下阶段深挖预测须结合地层变化复核。'
    ],
    units: {
      m: 'kN/m⁴',
      deflection: 'mm',
      moment: 'kN·m/m',
      shear: 'kN/m',
      strutForce: 'kN/m'
    },
    disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
    reportFields
  }
}

// ============================================================================
// 3. Pit Base Stability: Heave (Kb), Artesian Uplift / 突涌 (Kw), Piping (Kp)
// ============================================================================

export interface PitBaseStabilityInput {
  safetyGrade: PitSafetyGrade
  /** Excavation depth h (m) */
  excavationDepthM: number
  /** Wall embedment depth below pit base D (m) */
  embedmentDepthM: number
  /** Average soil unit weight above pit base γ1 (kN/m^3) */
  unitWeightAboveKnM3: number
  /** Average soil unit weight below pit base γ2 (kN/m^3) */
  unitWeightBelowKnM3: number
  /** Soil cohesion below pit base c (kPa) */
  cohesionKpa: number
  /** Soil internal friction angle below pit base φ (deg) */
  frictionAngleDeg: number
  /** Ground surface surcharge q (kPa) */
  surchargeKpa?: number
  /** Optional artesian water uplift check parameters */
  artesianUplift?: {
    /** Thickness of impermeable clay cap between pit base and confined aquifer top D_s (m) */
    soilCoverThicknessM: number
    /** Average unit weight of cover soil γ_s (kN/m^3) */
    coverUnitWeightKnM3: number
    /** Piezometric water head above confined aquifer top H_w (m) */
    artesianHeadAboveAquiferTopM: number
    /** Unit weight of water γ_w (default 9.81 kN/m^3) */
    waterUnitWeightKnM3?: number
  }
  /** Optional piping / seepage stability check parameters */
  pipingSeepage?: {
    /** Hydraulic head difference between outside and inside pit Δh (m) */
    headDifferenceM: number
    /** Saturated unit weight of seepage soil γ_sat (kN/m^3) */
    saturatedUnitWeightKnM3: number
    /** Cutoff wall embedment depth below pit base d_w (m, defaults to embedmentDepthM) */
    cutoffEmbedmentM?: number
    waterUnitWeightKnM3?: number
  }
}

export interface StabilityCheckItem {
  nameZh: string
  symbol: 'Kb' | 'Kw' | 'Kp'
  computedFactor: number
  requiredMinimum: number
  passed: boolean
  standardRef: string
  detailZh: string
}

export interface PitBaseStabilityResult extends GeotechCalculationMeta {
  safetyGrade: PitSafetyGrade
  allPassed: boolean
  heave: StabilityCheckItem & { nq: number; nc: number }
  artesianUplift?: StabilityCheckItem
  pipingSeepage?: StabilityCheckItem & { criticalGradient: number; exitGradient: number }
  summaryZh: string
}

export function evaluatePitBaseStability(
  input: PitBaseStabilityInput
): PitBaseStabilityResult {
  const { safetyGrade, excavationDepthM: h, embedmentDepthM: D } = input
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(D) || D <= 0) {
    throw new Error('开挖深度 h 与嵌固深度 D 均须大于 0')
  }
  const phiRad = input.frictionAngleDeg * DEG2RAD
  const q = input.surchargeKpa ?? 0

  // 1. Basal Heave Stability (JGJ 120-2012 §4.2.4)
  const nq = Math.pow(Math.tan(Math.PI / 4 + phiRad / 2), 2) * Math.exp(Math.PI * Math.tan(phiRad))
  const nc = Math.abs(Math.tan(phiRad)) > 1e-6 ? (nq - 1) / Math.tan(phiRad) : 2 + Math.PI
  const heaveMinMap: Record<PitSafetyGrade, number> = { 1: 1.8, 2: 1.6, 3: 1.4 }
  const heaveReq = heaveMinMap[safetyGrade]
  const heaveDenom = input.unitWeightAboveKnM3 * (h + D) + q
  const kb = (input.unitWeightBelowKnM3 * D * nq + input.cohesionKpa * nc) / Math.max(1e-6, heaveDenom)
  const heave: PitBaseStabilityResult['heave'] = {
    nameZh: '坑底抗隆起稳定性',
    symbol: 'Kb',
    computedFactor: Number(kb.toFixed(3)),
    requiredMinimum: heaveReq,
    passed: kb >= heaveReq,
    standardRef: 'JGJ 120-2012 §4.2.4',
    nq: Number(nq.toFixed(3)),
    nc: Number(nc.toFixed(3)),
    detailZh: `Nq=${nq.toFixed(2)}, Nc=${nc.toFixed(2)}, Kb=${kb.toFixed(2)} ${kb >= heaveReq ? '≥' : '<'} ${heaveReq.toFixed(2)}（${safetyGrade}级基坑）`
  }

  const reportFields: ReportFieldProvenanceV1[] = [
    {
      fieldKey: 'heave_ks',
      label: '坑底抗隆起安全系数',
      computedValue: heave.computedFactor,
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-4.2.4-heave',
      standardCode: 'JGJ 120-2012',
      aliases: ['Kb', 'Ks', '抗隆起安全系数']
    }
  ]

  // 2. Artesian Water Uplift / 突涌 (JGJ 120-2012 §4.2.4)
  let artesianUplift: StabilityCheckItem | undefined
  if (input.artesianUplift) {
    const u = input.artesianUplift
    const gammaW = u.waterUnitWeightKnM3 ?? 9.81
    if (u.soilCoverThicknessM <= 0 || u.artesianHeadAboveAquiferTopM <= 0) {
      throw new Error('承压水突涌验算参数 soilCoverThicknessM 与 artesianHeadAboveAquiferTopM 须大于 0')
    }
    const kw = (u.coverUnitWeightKnM3 * u.soilCoverThicknessM) / (gammaW * u.artesianHeadAboveAquiferTopM)
    const kwReq = safetyGrade === 1 ? 1.2 : 1.1
    artesianUplift = {
      nameZh: '坑底抗承压水突涌稳定性',
      symbol: 'Kw',
      computedFactor: Number(kw.toFixed(3)),
      requiredMinimum: kwReq,
      passed: kw >= kwReq,
      standardRef: 'JGJ 120-2012 §4.2.4',
      detailZh: `覆盖层自重应力 ${(u.coverUnitWeightKnM3 * u.soilCoverThicknessM).toFixed(1)} kPa / 承压水头压力 ${(gammaW * u.artesianHeadAboveAquiferTopM).toFixed(1)} kPa → Kw=${kw.toFixed(2)} ${kw >= kwReq ? '≥' : '<'} ${kwReq.toFixed(2)}`
    }
    reportFields.push({
      fieldKey: 'uplift_kw',
      label: '抗突涌安全系数',
      computedValue: artesianUplift.computedFactor,
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-4.2.4-uplift',
      standardCode: 'JGJ 120-2012',
      aliases: ['Kw', '承压水抗突涌安全系数']
    })
  }

  // 3. Piping / Seepage Stability (JGJ 120-2012 §4.2.5)
  let pipingSeepage: PitBaseStabilityResult['pipingSeepage']
  if (input.pipingSeepage) {
    const p = input.pipingSeepage
    const gammaW = p.waterUnitWeightKnM3 ?? 9.81
    const dw = p.cutoffEmbedmentM ?? D
    if (p.headDifferenceM <= 0 || dw <= 0) {
      throw new Error('管涌/渗流验算水头差 headDifferenceM 与截水嵌固深度须大于 0')
    }
    const gammaPrime = Math.max(0.5, p.saturatedUnitWeightKnM3 - gammaW)
    const criticalGradient = gammaPrime / gammaW
    // Standard Chinese foundation pit average hydraulic gradient along seepage path L_s = 2*dw + Δh
    const seepagePathM = 2 * dw + p.headDifferenceM
    const exitGradient = p.headDifferenceM / seepagePathM
    const kp = criticalGradient / Math.max(1e-6, exitGradient)
    const pipingReqMap: Record<PitSafetyGrade, number> = { 1: 1.6, 2: 1.5, 3: 1.4 }
    const kpReq = pipingReqMap[safetyGrade]
    pipingSeepage = {
      nameZh: '坑底抗管涌/渗流稳定性',
      symbol: 'Kp',
      computedFactor: Number(kp.toFixed(3)),
      requiredMinimum: kpReq,
      passed: kp >= kpReq,
      standardRef: 'JGJ 120-2012 §4.2.5',
      criticalGradient: Number(criticalGradient.toFixed(3)),
      exitGradient: Number(exitGradient.toFixed(3)),
      detailZh: `临界水力坡降 icr=${criticalGradient.toFixed(2)}，渗径平均坡降 ie=${exitGradient.toFixed(2)} → Kp=${kp.toFixed(2)} ${kp >= kpReq ? '≥' : '<'} ${kpReq.toFixed(2)}`
    }
    reportFields.push({
      fieldKey: 'piping_kp',
      label: '抗管涌渗流安全系数',
      computedValue: pipingSeepage.computedFactor,
      sourceKind: 'computation',
      sourceRef: 'geotech:jgj120-4.2.5-piping',
      standardCode: 'JGJ 120-2012',
      aliases: ['Kp', '渗透稳定安全系数']
    })
  }

  const items = [heave, ...(artesianUplift ? [artesianUplift] : []), ...(pipingSeepage ? [pipingSeepage] : [])]
  const allPassed = items.every((item) => item.passed)
  const summaryZh = `基坑坑底稳定性验算（${safetyGrade}级基坑，JGJ 120-2012）：${items
    .map((it) => `${it.nameZh} ${it.symbol}=${it.computedFactor.toFixed(2)}（限值 ≥${it.requiredMinimum.toFixed(2)}，${it.passed ? '满足' : '不满足-须预警处置'}）`)
    .join('；')}。`

  return {
    safetyGrade,
    allPassed,
    heave,
    ...(artesianUplift ? { artesianUplift } : {}),
    ...(pipingSeepage ? { pipingSeepage } : {}),
    summaryZh,
    standardBasis: ['JGJ 120-2012 §4.2.4', 'JGJ 120-2012 §4.2.5', 'GB 50497-2019'],
    assumptions: [
      '抗隆起按 JGJ 120-2012 承载力极限平衡模型计算（Prandtl 系数 Nq、Nc）。',
      '承压水抗突涌按覆盖隔水层自重与承压水顶托水头比值验算，一级基坑按严格值 1.20 复核。',
      '抗管涌按均质渗径 L_s = 2d_w + Δh 估算平均水力坡降，复杂多层强透水地层应结合渗流有限元进一步校核。'
    ],
    units: {
      safetyFactor: 'dimensionless',
      depth: 'm',
      stress: 'kPa',
      unitWeight: 'kN/m³'
    },
    disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
    reportFields
  }
}

// ============================================================================
// 4. Slope Stability: Swedish Slice (Fellenius) & Simplified Bishop (GB 50330)
// ============================================================================

export interface SlopeStabilityInput {
  /** Slope safety grade per GB 50330-2013 (1, 2, or 3) */
  safetyGrade?: PitSafetyGrade
  /** Vertical height of slope H (m) */
  slopeHeightM: number
  /** Slope inclination angle β (deg, 10..80) */
  slopeAngleDeg: number
  /** Soil unit weight γ (kN/m^3) */
  unitWeightKnM3: number
  /** Effective cohesion c' (kPa) */
  cohesionKpa: number
  /** Effective friction angle φ' (deg) */
  frictionAngleDeg: number
  /** Pore-water pressure ratio r_u = u / (γ h_i), default 0 (range 0..0.55) */
  porePressureRatioRu?: number
  /** Optional uniform crest surcharge q (kPa) */
  crestSurchargeKpa?: number
  /** Number of vertical slices (default 24, range 10..60) */
  sliceCount?: number
  /** Optional explicit slip circle (toe is at (0, 0), crest is at (H / tan β, H)) */
  slipCircle?: {
    centerX: number
    centerY: number
    radiusM: number
  }
}

export interface SlopeSliceEntry {
  index: number
  xMidM: number
  widthM: number
  heightM: number
  alphaDeg: number
  weightKnPerM: number
}

export interface SlopeStabilityResult extends GeotechCalculationMeta {
  safetyGrade: PitSafetyGrade
  requiredMinFs: number
  criticalCircle: {
    centerX: number
    centerY: number
    radiusM: number
    autoSearched: boolean
  }
  swedishFs: number
  bishopFs: number
  bishopIterations: number
  bishopConverged: boolean
  passed: boolean
  slices: SlopeSliceEntry[]
  svgChart: string
  summaryZh: string
}

function slopeSurfaceY(x: number, H: number, crestX: number): number {
  if (x <= 0) return 0
  if (x >= crestX) return H
  return (x / crestX) * H
}

function evaluateSingleSlipCircle(
  input: SlopeStabilityInput,
  cx: number,
  cy: number,
  R: number,
  nSlices: number
): {
  valid: boolean
  swedishFs: number
  bishopFs: number
  iterations: number
  converged: boolean
  slices: SlopeSliceEntry[]
} {
  const H = input.slopeHeightM
  const betaRad = input.slopeAngleDeg * DEG2RAD
  const crestX = H / Math.tan(betaRad)
  const gamma = input.unitWeightKnM3
  const c = input.cohesionKpa
  const tanPhi = Math.tan(input.frictionAngleDeg * DEG2RAD)
  const ru = input.porePressureRatioRu ?? 0
  const q = input.crestSurchargeKpa ?? 0

  // Find intersection of lower circle arc with slope surface by dense sampling along [cx - R, cx + R]
  const sampleN = 240
  const xStartSearch = cx - R * 0.995
  const xEndSearch = cx + R * 0.995
  let entryX: number | null = null
  let exitX: number | null = null

  for (let i = 0; i <= sampleN; i += 1) {
    const x = xStartSearch + ((xEndSearch - xStartSearch) * i) / sampleN
    const dx = x - cx
    const radTerm = R * R - dx * dx
    if (radTerm <= 0) continue
    const yArc = cy - Math.sqrt(radTerm)
    const ySurf = slopeSurfaceY(x, H, crestX)
    if (ySurf > yArc + 1e-3) {
      if (entryX === null) entryX = x
      exitX = x
    }
  }

  if (entryX === null || exitX === null || exitX - entryX < H * 0.35 || exitX <= crestX * 0.25) {
    return { valid: false, swedishFs: Infinity, bishopFs: Infinity, iterations: 0, converged: false, slices: [] }
  }

  const b = (exitX - entryX) / nSlices
  const slices: SlopeSliceEntry[] = []
  let drivingMoment = 0
  let swedishResisting = 0

  for (let i = 0; i < nSlices; i += 1) {
    const xMid = entryX + (i + 0.5) * b
    const dx = xMid - cx
    const radTerm = R * R - dx * dx
    if (radTerm <= 0) continue
    const yArc = cy - Math.sqrt(radTerm)
    const ySurf = slopeSurfaceY(xMid, H, crestX)
    const hSlice = ySurf - yArc
    if (hSlice <= 1e-4) continue

    const sinAlpha = Math.max(-0.92, Math.min(0.92, dx / R))
    const cosAlpha = Math.sqrt(Math.max(1e-6, 1 - sinAlpha * sinAlpha))
    const alphaDeg = Math.asin(sinAlpha) / DEG2RAD
    const lSlice = b / cosAlpha
    const surchargeOnSlice = xMid >= crestX ? q * b : 0
    const weight = gamma * hSlice * b + surchargeOnSlice
    const uPore = ru * gamma * hSlice

    drivingMoment += weight * sinAlpha
    const normalEff = Math.max(0, weight * cosAlpha - uPore * lSlice)
    swedishResisting += c * lSlice + normalEff * tanPhi

    slices.push({
      index: i + 1,
      xMidM: Number(xMid.toFixed(3)),
      widthM: Number(b.toFixed(3)),
      heightM: Number(hSlice.toFixed(3)),
      alphaDeg: Number(alphaDeg.toFixed(2)),
      weightKnPerM: Number(weight.toFixed(2))
    })
  }

  if (slices.length < Math.max(6, Math.floor(nSlices * 0.5)) || drivingMoment <= 1e-3) {
    return { valid: false, swedishFs: Infinity, bishopFs: Infinity, iterations: 0, converged: false, slices: [] }
  }

  const swedishFs = swedishResisting / drivingMoment

  // Simplified Bishop fixed-point iteration
  let fs = Math.max(0.4, swedishFs * 1.05)
  let converged = false
  let iterations = 0
  for (let iter = 1; iter <= 80; iter += 1) {
    iterations = iter
    let num = 0
    let mAlphaOk = true
    for (const s of slices) {
      const alphaRad = s.alphaDeg * DEG2RAD
      const cosA = Math.cos(alphaRad)
      const sinA = Math.sin(alphaRad)
      const mAlpha = cosA + (sinA * tanPhi) / fs
      if (mAlpha < 0.2) {
        mAlphaOk = false
        break
      }
      const shearNumer = c * s.widthM + s.weightKnPerM * (1 - ru) * tanPhi
      num += Math.max(0, shearNumer) / mAlpha
    }
    if (!mAlphaOk) {
      return { valid: false, swedishFs, bishopFs: Infinity, iterations, converged: false, slices }
    }
    const nextFs = num / drivingMoment
    if (Math.abs(nextFs - fs) < 1e-5) {
      fs = nextFs
      converged = true
      break
    }
    fs = 0.5 * fs + 0.5 * nextFs
  }

  return {
    valid: converged && Number.isFinite(fs) && fs > 0.1 && fs < 25,
    swedishFs,
    bishopFs: fs,
    iterations,
    converged,
    slices
  }
}

function buildSlopeSvg(
  H: number,
  crestX: number,
  circle: { centerX: number; centerY: number; radiusM: number },
  bishopFs: number,
  swedishFs: number
): string {
  const W = 580
  const svgH = 270
  const padX = 42
  const padTop = 46
  const padBottom = 34
  const minX = Math.min(-H * 0.6, circle.centerX - H * 0.25)
  const maxX = Math.max(crestX + H * 1.4, circle.centerX + H * 0.25)
  const minY = -H * 0.35
  const maxY = Math.max(H * 1.35, circle.centerY + H * 0.14)
  const sx = (x: number): number => padX + ((x - minX) / (maxX - minX)) * (W - 2 * padX)
  const sy = (y: number): number => svgH - padBottom - ((y - minY) / (maxY - minY)) * (svgH - padTop - padBottom)

  // Sample arc points inside bounding ground
  const arcPts: string[] = []
  let arcStart: { x: number; y: number } | null = null
  let arcEnd: { x: number; y: number } | null = null
  for (let i = 0; i <= 60; i += 1) {
    const theta = (-0.95 + (1.9 * i) / 60) * (Math.PI / 2)
    const x = circle.centerX + circle.radiusM * Math.sin(theta)
    const y = circle.centerY - circle.radiusM * Math.cos(theta)
    if (y <= slopeSurfaceY(x, H, crestX) + 0.05 && x >= minX && x <= maxX) {
      const px = sx(x)
      const py = sy(y)
      if (!arcStart) arcStart = { x: px, y: py }
      arcEnd = { x: px, y: py }
      arcPts.push(`${arcPts.length === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`)
    }
  }

  const groundPath = `M${sx(minX).toFixed(1)},${sy(0).toFixed(1)} L${sx(0).toFixed(1)},${sy(0).toFixed(1)} L${sx(crestX).toFixed(1)},${sy(H).toFixed(1)} L${sx(maxX).toFixed(1)},${sy(H).toFixed(1)}`
  const cxPx = sx(circle.centerX)
  const cyPx = Math.max(padTop + 2, sy(circle.centerY))
  const radiusGuides =
    arcStart && arcEnd
      ? `<line x1="${cxPx.toFixed(1)}" y1="${cyPx.toFixed(1)}" x2="${arcStart.x.toFixed(1)}" y2="${arcStart.y.toFixed(1)}" stroke="#93c5fd" stroke-width="1" stroke-dasharray="3 3"/><line x1="${cxPx.toFixed(1)}" y1="${cyPx.toFixed(1)}" x2="${arcEnd.x.toFixed(1)}" y2="${arcEnd.y.toFixed(1)}" stroke="#93c5fd" stroke-width="1" stroke-dasharray="3 3"/>`
      : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}" role="img" aria-label="边坡条分法临界滑动面示意图">`,
    `<rect width="${W}" height="${svgH}" rx="8" fill="#ffffff"/>`,
    `<text x="16" y="22" font-family="system-ui, sans-serif" font-size="12.5" font-weight="700" fill="#0f172a">边坡稳定条分法（简化 Bishop Fs=${bishopFs.toFixed(3)} · 瑞典条分 Fs=${swedishFs.toFixed(3)}）</text>`,
    radiusGuides,
    `<path d="${groundPath}" fill="none" stroke="#0f172a" stroke-width="2.2"/>`,
    `<path d="${arcPts.join(' ')}" fill="none" stroke="#dc2626" stroke-width="2" stroke-dasharray="5 3"/>`,
    `<circle cx="${cxPx.toFixed(1)}" cy="${cyPx.toFixed(1)}" r="3.5" fill="#2563eb"/>`,
    `<text x="${(cxPx + 7).toFixed(1)}" y="${(cyPx + 3.5).toFixed(1)}" font-family="system-ui, sans-serif" font-size="10" font-weight="600" fill="#2563eb">O</text>`,
    `<text x="16" y="${svgH - 10}" font-family="system-ui, sans-serif" font-size="10.5" fill="#475569">坡高 H=${H.toFixed(1)} m · 滑弧圆心 (${circle.centerX.toFixed(1)}, ${circle.centerY.toFixed(1)}) · R=${circle.radiusM.toFixed(1)} m</text>`,
    `</svg>`
  ].join('')
}

export function solveSlopeStabilitySlices(
  input: SlopeStabilityInput
): SlopeStabilityResult {
  const safetyGrade: PitSafetyGrade = input.safetyGrade ?? 1
  const H = input.slopeHeightM
  const angle = input.slopeAngleDeg
  if (!Number.isFinite(H) || H <= 0.5) {
    throw new Error('边坡高度 slopeHeightM 须大于 0.5 m')
  }
  if (!Number.isFinite(angle) || angle < 10 || angle > 80) {
    throw new Error('边坡坡角 slopeAngleDeg 须在 10° ~ 80° 之间')
  }
  const ru = input.porePressureRatioRu ?? 0
  if (!Number.isFinite(ru) || ru < 0 || ru > 0.55) {
    throw new Error('孔隙水压力比 porePressureRatioRu 须在 [0, 0.55] 范围内')
  }

  const nSlices = Math.max(10, Math.min(60, Math.round(input.sliceCount ?? 24)))
  const crestX = H / Math.tan(angle * DEG2RAD)

  let bestCircle = { centerX: 0, centerY: 0, radiusM: 0 }
  let bestEval: ReturnType<typeof evaluateSingleSlipCircle> | null = null
  let autoSearched = false

  if (input.slipCircle) {
    bestCircle = { ...input.slipCircle }
    bestEval = evaluateSingleSlipCircle(input, bestCircle.centerX, bestCircle.centerY, bestCircle.radiusM, nSlices)
    if (!bestEval.valid) {
      throw new Error('指定的滑弧圆心与半径未与边坡形成有效滑体，请调整圆心坐标与半径或启用自动最危险滑弧搜索。')
    }
  } else {
    autoSearched = true
    // Deterministic 3D grid search over toe/base slip circles (cx, cy, R)
    for (let ix = 0; ix <= 8; ix += 1) {
      const cx = -0.35 * H + (crestX + 0.65 * H) * (ix / 8)
      for (let iy = 0; iy <= 7; iy += 1) {
        const cy = H * (1.05 + iy * 0.25)
        const distToToe = Math.hypot(cx, cy)
        for (const rMult of [0.98, 1.0, 1.08, 1.18, 1.32]) {
          const R = distToToe * rMult
          const candidate = evaluateSingleSlipCircle(input, cx, cy, R, nSlices)
          if (candidate.valid && (!bestEval || candidate.bishopFs < bestEval.bishopFs)) {
            bestEval = candidate
            bestCircle = { centerX: cx, centerY: cy, radiusM: R }
          }
        }
      }
    }
    if (!bestEval) {
      throw new Error('未能搜索到有效圆弧滑动面，请核查边坡几何与岩土抗剪强度参数。')
    }
  }

  const requiredMap: Record<PitSafetyGrade, number> = { 1: 1.35, 2: 1.3, 3: 1.25 }
  const requiredMinFs = requiredMap[safetyGrade]
  const passed = bestEval.bishopFs >= requiredMinFs

  const svgChart = buildSlopeSvg(H, crestX, bestCircle, bestEval.bishopFs, bestEval.swedishFs)

  const reportFields: ReportFieldProvenanceV1[] = [
    {
      fieldKey: 'slope_bishop_fs',
      label: '边坡简化毕肖普安全系数',
      computedValue: Number(bestEval.bishopFs.toFixed(3)),
      sourceKind: 'computation',
      sourceRef: 'geotech:gb50330-bishop-slices',
      standardCode: 'GB 50330-2013',
      aliases: ['Fs', '边坡稳定安全系数', '毕肖普安全系数']
    },
    {
      fieldKey: 'slope_swedish_fs',
      label: '边坡瑞典条分安全系数',
      computedValue: Number(bestEval.swedishFs.toFixed(3)),
      sourceKind: 'computation',
      sourceRef: 'geotech:gb50330-swedish-slices',
      standardCode: 'GB 50330-2013',
      aliases: ['瑞典法安全系数']
    }
  ]

  const summaryZh = `边坡圆弧滑动条分法稳定验算（GB 50330-2013，${safetyGrade}级边坡，限值 Fs≥${requiredMinFs.toFixed(2)}）：简化毕肖普法 Fs=${bestEval.bishopFs.toFixed(3)}（${bestEval.iterations} 步收敛），瑞典条分法 Fs=${bestEval.swedishFs.toFixed(3)}，结论：${passed ? '满足稳定要求' : '不满足稳定要求，须预警并采取支护/削坡措施'}。`

  return {
    safetyGrade,
    requiredMinFs,
    criticalCircle: {
      centerX: Number(bestCircle.centerX.toFixed(3)),
      centerY: Number(bestCircle.centerY.toFixed(3)),
      radiusM: Number(bestCircle.radiusM.toFixed(3)),
      autoSearched
    },
    swedishFs: Number(bestEval.swedishFs.toFixed(4)),
    bishopFs: Number(bestEval.bishopFs.toFixed(4)),
    bishopIterations: bestEval.iterations,
    bishopConverged: bestEval.converged,
    passed,
    slices: bestEval.slices,
    svgChart,
    summaryZh,
    standardBasis: ['GB 50330-2013 §5.2.3'],
    assumptions: [
      '采用均质各向同性摩尔-库仑有效应力抗剪强度参数（c\', φ\'）与圆弧滑动面假设。',
      '简化毕肖普法忽略条间切向力并满足竖向力平衡及整体力矩平衡；瑞典条分法忽略全部条间力，结果通常略偏保守。',
      '存在顺层软弱结构面、断层破碎带或地震工况时，应另行采用不平衡推力法/折线滑动法或有限元强度折减法复核。'
    ],
    units: {
      safetyFactor: 'dimensionless',
      length: 'm',
      cohesion: 'kPa',
      angle: 'deg',
      weight: 'kN/m'
    },
    disclaimer: MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH,
    reportFields
  }
}
