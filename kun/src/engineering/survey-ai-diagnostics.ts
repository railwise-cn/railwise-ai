/**
 * Deterministic Geodetic AI Diagnostic Operators (测量总工级智能诊断算子)
 *
 * Provides 100% deterministic numerical simulation receipts for Survey AI and 1-click UI actions:
 *  1. Leave-One-Out Gross Error Isolation & Field Blunder Signature Attribution
 *  2. Known Control Point / Benchmark Stability & Compatibility Relaxation Scan (GB 50911)
 *  3. Network Redundancy / Weak-Zone Inspection & Pre-Survey Optimization Advice
 */

import {
  solveRigorousHeightNetwork,
  solveRigorousPlaneNetwork,
  type HeightAdjustmentSolution,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneAdjustmentSolution,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'
import type { HeightGradePresetId, PlaneGradePresetId } from './survey-grade-standards.js'

export type OutlierSimulationCandidate = Readonly<{
  observationId: string
  networkDomain: 'plane' | 'height'
  station: string
  target: string
  obsType: string
  residualDisplay: string
  baardaW: number
  redundancy: number
  sigma0Before: number
  sigma0After: number
  improvementPercent: number
  suspectedFieldCauseZh: string
  actionSummaryZh: string
}>

export type DatumStabilityPointItem = Readonly<{
  pointId: string
  networkDomain: 'plane' | 'height'
  apparentShiftMm: number
  apparentDxMm?: number
  apparentDyMm?: number
  apparentDhMm?: number
  sigma0WithPoint: number
  sigma0Relaxed: number
  threshold2Sqrt2M0Mm: number
  status: 'stable' | 'caution' | 'unstable'
  statusLabelZh: '稳定' | '较稳定' | '疑似沉降/位移失稳'
  adviceZh: string
}>

export type NetworkWeakZoneFinding = Readonly<{
  severity: 'warning' | 'info'
  category: 'low-redundancy' | 'spur-point' | 'weak-relative-edge' | 'datum-incompatibility'
  targetLabel: string
  detailZh: string
  optimizationSuggestionZh: string
}>

export type SurveySmartDiagnosticsReport = Readonly<{
  generatedAt: string
  outlierSimulations: OutlierSimulationCandidate[]
  datumStability: DatumStabilityPointItem[]
  weakZones: NetworkWeakZoneFinding[]
  chiefEngineerSummaryZh: string
}>

function classifyPlaneBlunderCause(obsType: string, residual: number, redundancy: number, baardaW: number): string {
  const absV = Math.abs(residual)
  // Baarda unbiased gross-error estimator: nabla_hat = -v_i / r_i
  const estNabla = Math.abs(residual) / Math.max(0.1, redundancy)
  if (obsType === 'distance') {
    if (
      Math.abs(estNabla - 30) <= 5.5 ||
      Math.abs(estNabla - 34.4) <= 5.5 ||
      Math.abs(absV - 30) <= 4.5 ||
      Math.abs(absV - 34.4) <= 4.5
    ) {
      return `估计粗差量级 ${estNabla.toFixed(1)} mm（残差 ${residual.toFixed(1)} mm）高度吻合圆棱镜常数差（30 mm / 34.4 mm），疑似全站仪棱镜常数设置不匹配`
    }
    if (Math.abs(estNabla - 17.5) <= 4.0 || Math.abs(absV - 17.5) <= 3.5) {
      return `估计粗差量级 ${estNabla.toFixed(1)} mm 接近迷你棱镜常数（+17.5 mm），疑似棱镜类型切换未改常数`
    }
    if (estNabla >= 50) {
      return `估计边长粗差达 ${estNabla.toFixed(1)} mm（|w|=${baardaW.toFixed(2)}），疑似照错邻近同名棱镜或前视点号录串`
    }
    return `边长标准化残差 |w|=${baardaW.toFixed(2)}（估计粗差 ${estNabla.toFixed(1)} mm）显著偏大，建议复核测站对中、气象改正及棱镜高`
  }
  if (estNabla >= 1_800) {
    return `估计角度/方向粗差达 ${(estNabla / 60).toFixed(1)}′，疑似照错目标点或度分秒分位录入错位`
  }
  if (estNabla >= 20) {
    return `方向估计粗差 ${estNabla.toFixed(1)}″（|w|=${baardaW.toFixed(2)}），疑似后视定向松动、目标偏心或旁折光干扰`
  }
  return `观测值标准化残差 |w|=${baardaW.toFixed(2)} 偏大，建议结合多测回原始记录核查`
}

function classifyHeightBlunderCause(residualMm: number, redundancy: number, baardaW: number): string {
  const absV = Math.abs(residualMm)
  const estNabla = absV / Math.max(0.1, redundancy)
  if (
    Math.abs(estNabla - 100) <= 10 ||
    Math.abs(estNabla - 10) <= 2.2 ||
    Math.abs(absV - 100) <= 8 ||
    Math.abs(absV - 10) <= 1.8
  ) {
    return `估计高差粗差 ${estNabla.toFixed(2)} mm 接近整分米/整厘米倍数，疑似条码尺遮挡误读或手工录入小数位错位`
  }
  if (estNabla >= 5) {
    return `估计高差粗差 ${estNabla.toFixed(2)} mm（|w|=${baardaW.toFixed(2)}），疑似转点尺垫被碰动下沉或起算水准点点号接错`
  }
  return `测段标准化残差 |w|=${baardaW.toFixed(2)} 超出统计显著阈值，建议核查往返测不符值与前后视距差`
}

export function buildSurveySmartDiagnostics(params: Readonly<{
  planeKnownPoints: ReadonlyArray<PlaneKnownPoint>
  planeObservations: ReadonlyArray<PlaneObservationInput>
  planeSolution: PlaneAdjustmentSolution | null
  planeGrade: PlaneGradePresetId
  heightBenchmarks: ReadonlyArray<HeightKnownBenchmark>
  heightObservations: ReadonlyArray<HeightObservationInput>
  heightSolution: HeightAdjustmentSolution | null
  heightGrade: HeightGradePresetId
}>): SurveySmartDiagnosticsReport {
  const outlierSimulations: OutlierSimulationCandidate[] = []
  const datumStability: DatumStabilityPointItem[] = []
  const weakZones: NetworkWeakZoneFinding[] = []

  // ==================== 1. Plane Gross Error Leave-One-Out Simulation ====================
  if (params.planeSolution && params.planeSolution.degreesOfFreedom >= 2) {
    const sol = params.planeSolution
    const suspicious = [...sol.observations]
      .filter((o) => o.redundancy > 0.08 && (o.baardaW >= 3.0 || (sol.sigma0 > 1.35 && o.baardaW >= 2.2)))
      .sort((a, b) => b.baardaW - a.baardaW)
      .slice(0, 4)

    for (const cand of suspicious) {
      const trialObs = params.planeObservations.map((o) =>
        o.id === cand.id ? { ...o, disabled: true } : o
      )
      const trialSol = solveRigorousPlaneNetwork({
        knownPoints: params.planeKnownPoints,
        observations: trialObs,
        datumMode: sol.datumMode,
        gradePreset: params.planeGrade,
        enableHvce: false,
        skipFreeComparison: true
      })
      if (trialSol.converged && trialSol.degreesOfFreedom >= 1 && trialSol.sigma0 < sol.sigma0 * 0.85) {
        const dropPct = ((sol.sigma0 - trialSol.sigma0) / Math.max(1e-6, sol.sigma0)) * 100
        outlierSimulations.push({
          observationId: cand.id,
          networkDomain: 'plane',
          station: cand.station,
          target: cand.target,
          obsType: cand.type === 'distance' ? '平距 S' : cand.type === 'angle' ? '水平角 J' : '方向 L',
          residualDisplay: cand.unit === 'mm' ? `${cand.residual.toFixed(2)} mm` : `${cand.residual.toFixed(2)}″`,
          baardaW: cand.baardaW,
          redundancy: cand.redundancy,
          sigma0Before: sol.sigma0,
          sigma0After: trialSol.sigma0,
          improvementPercent: dropPct,
          suspectedFieldCauseZh: classifyPlaneBlunderCause(cand.type, cand.residual, cand.redundancy, cand.baardaW),
          actionSummaryZh: `剥离「${cand.station} → ${cand.target}」(${cand.type === 'distance' ? '边长' : '方向'}) 后，验后 σ₀ 从 ${sol.sigma0.toFixed(3)} 降至 ${trialSol.sigma0.toFixed(3)}（改善 ${dropPct.toFixed(1)}%）`
        })
      }
    }

    // Plane Datum Stability Relaxation (when >=3 known points)
    if (params.planeKnownPoints.length >= 3 && sol.datumMode === 'fixed') {
      for (const kp of params.planeKnownPoints) {
        const subset = params.planeKnownPoints.filter((k) => k.id !== kp.id)
        const relaxedSol = solveRigorousPlaneNetwork({
          knownPoints: subset,
          observations: params.planeObservations,
          datumMode: 'fixed',
          gradePreset: params.planeGrade,
          skipFreeComparison: true
        })
        const solvedPt = relaxedSol.points.find((p) => p.id === kp.id)
        if (relaxedSol.converged && solvedPt) {
          const dxMm = (solvedPt.x - kp.x) * 1_000
          const dyMm = (solvedPt.y - kp.y) * 1_000
          const shiftMm = Math.hypot(dxMm, dyMm)
          const m0 = Math.max(1.5, solvedPt.mpMm)
          const limit = 2 * Math.SQRT2 * m0
          const status: DatumStabilityPointItem['status'] =
            shiftMm <= limit ? 'stable' : shiftMm <= 2 * limit ? 'caution' : 'unstable'
          datumStability.push({
            pointId: kp.id,
            networkDomain: 'plane',
            apparentShiftMm: shiftMm,
            apparentDxMm: dxMm,
            apparentDyMm: dyMm,
            sigma0WithPoint: sol.sigma0,
            sigma0Relaxed: relaxedSol.sigma0,
            threshold2Sqrt2M0Mm: limit,
            status,
            statusLabelZh: status === 'stable' ? '稳定' : status === 'caution' ? '较稳定' : '疑似沉降/位移失稳',
            adviceZh:
              status === 'unstable'
                ? `松弛起算点 ${kp.id} 后整网 σ₀ 从 ${sol.sigma0.toFixed(3)} 降至 ${relaxedSol.sigma0.toFixed(3)}，检出相对偏移 ${shiftMm.toFixed(2)} mm（ΔX=${dxMm.toFixed(1)}mm, ΔY=${dyMm.toFixed(1)}mm），建议转为待定点复核`
                : `与其余起算点兼容良好（相对残余偏移 ${shiftMm.toFixed(2)} mm ≤ ${limit.toFixed(2)} mm）`
          })
        }
      }
    }

    // Plane Weak Zones (low redundancy r_i < 0.15 & open spurs)
    const lowRedObs = sol.observations.filter((o) => o.redundancy < 0.15)
    if (lowRedObs.length > 0) {
      const sample = lowRedObs.slice(0, 3).map((o) => `${o.station}→${o.target}(r=${o.redundancy.toFixed(2)})`).join('、')
      weakZones.push({
        severity: 'warning',
        category: 'low-redundancy',
        targetLabel: `${lowRedObs.length} 项低可靠性观测`,
        detailZh: `观测 ${sample} 的多余观测分量 r_i < 0.15，一旦存在外业粗差难以通过残差自检发现（内可靠性较弱）。`,
        optimizationSuggestionZh: '建议在该测段相邻测站增加双向往返测或加测一组交叉检核方向/边长，将多余观测分量提升至 0.30 以上。'
      })
    }
    if (sol.weakestRelativeEdge && !sol.weakestRelativeEdge.passed) {
      weakZones.push({
        severity: 'warning',
        category: 'weak-relative-edge',
        targetLabel: `${sol.weakestRelativeEdge.from}—${sol.weakestRelativeEdge.to}`,
        detailZh: `最弱边相对中误差 1:${sol.weakestRelativeEdge.denom} 低于当前等级要求 1:${sol.weakestRelativeEdge.limitDenom}。`,
        optimizationSuggestionZh: '建议在该薄弱边两端加测高精度测距测回或联测就近高等级控制点（CPII/GPS点）约束方向尺度。'
      })
    }
    if (sol.freeComparison && !sol.freeComparison.datumCompatible) {
      weakZones.push({
        severity: 'warning',
        category: 'datum-incompatibility',
        targetLabel: `约束/自由网 σ₀ 比值 ${sol.freeComparison.sigma0RatioFixedToFree.toFixed(2)}`,
        detailZh: `固定已知点约束后 σ₀ (${sol.sigma0.toFixed(3)}) 显著大于自由网内符合 σ₀ (${sol.freeComparison.freeSigma0.toFixed(3)})，表明外部起算已知点之间存在尺度或方位不兼容。`,
        optimizationSuggestionZh: '请检查起算点是否经过与地面观测一致的高程归算与高斯投影改化，或核查起算点近期是否发生位移。'
      })
    }
  }

  // ==================== 2. Height / Leveling Benchmark Stability & Gross Error ====================
  if (params.heightSolution && params.heightSolution.degreesOfFreedom >= 1) {
    const hSol = params.heightSolution
    const unstableBmIds = new Set<string>()

    // Benchmark Stability Relaxation FIRST (GB 50911 |dH| <= 2*sqrt(2)*m0) when >=2 benchmarks
    if (params.heightBenchmarks.length >= 2 && hSol.datumMode === 'fixed') {
      for (const bm of params.heightBenchmarks) {
        const subset = params.heightBenchmarks.filter((b) => b.id !== bm.id)
        const relaxed = solveRigorousHeightNetwork({
          benchmarks: subset,
          observations: params.heightObservations,
          datumMode: 'fixed',
          weightingMode: hSol.weightingMode,
          gradePreset: params.heightGrade,
          skipFreeComparison: true
        })
        const solvedBm = relaxed.points.find((p) => p.id === bm.id)
        if (solvedBm) {
          const dhMm = (solvedBm.height - bm.height) * 1_000
          const absDh = Math.abs(dhMm)
          const m0 = Math.max(0.5, solvedBm.mhMm)
          const limit = 2 * Math.SQRT2 * m0
          const status: DatumStabilityPointItem['status'] =
            absDh <= limit ? 'stable' : absDh <= 2 * limit ? 'caution' : 'unstable'
          if (status === 'unstable' && relaxed.unitWeightMuMm < hSol.unitWeightMuMm * 0.45) {
            unstableBmIds.add(bm.id)
          }
          datumStability.push({
            pointId: bm.id,
            networkDomain: 'height',
            apparentShiftMm: absDh,
            apparentDhMm: dhMm,
            sigma0WithPoint: hSol.unitWeightMuMm,
            sigma0Relaxed: relaxed.unitWeightMuMm,
            threshold2Sqrt2M0Mm: limit,
            status,
            statusLabelZh: status === 'stable' ? '稳定' : status === 'caution' ? '较稳定' : '疑似沉降/位移失稳',
            adviceZh:
              status === 'unstable'
                ? `检出水准起算点 ${bm.id} 相对其余基准点疑似${dhMm < 0 ? '下沉' : '抬升'} ${dhMm.toFixed(2)} mm（超 2√2·m₀=${limit.toFixed(2)} mm），松弛该点后 μ 降至 ${relaxed.unitWeightMuMm.toFixed(2)} ${hSol.unitWeightLabel}`
                : `起算高程兼容稳定（较差 ${dhMm.toFixed(2)} mm，在 ±${limit.toFixed(2)} mm 限差内）`
          })
        }
      }
    }

    // Only flag individual section blunders that are NOT merely explained by a settled benchmark!
    const suspiciousH = [...hSol.observations]
      .filter(
        (o) =>
          o.redundancy > 0.08 &&
          !unstableBmIds.has(o.from) &&
          !unstableBmIds.has(o.to) &&
          (o.baardaW >= 3.0 || (hSol.unitWeightMuMm > 2.0 && Math.abs(o.residualMm) >= 3.5))
      )
      .sort((a, b) => b.baardaW - a.baardaW)
      .slice(0, 4)

    for (const cand of suspiciousH) {
      const trialObs = params.heightObservations.map((o) =>
        o.id === cand.id ? { ...o, disabled: true } : o
      )
      const trialSol = solveRigorousHeightNetwork({
        benchmarks: params.heightBenchmarks,
        observations: trialObs,
        datumMode: hSol.datumMode,
        weightingMode: hSol.weightingMode,
        gradePreset: params.heightGrade,
        skipFreeComparison: true
      })
      if (trialSol.degreesOfFreedom >= 1 && trialSol.unitWeightMuMm < hSol.unitWeightMuMm * 0.85) {
        const dropPct = ((hSol.unitWeightMuMm - trialSol.unitWeightMuMm) / Math.max(1e-6, hSol.unitWeightMuMm)) * 100
        outlierSimulations.push({
          observationId: cand.id,
          networkDomain: 'height',
          station: cand.from,
          target: cand.to,
          obsType: '测段高差 Δh',
          residualDisplay: `${cand.residualMm.toFixed(2)} mm`,
          baardaW: cand.baardaW,
          redundancy: cand.redundancy,
          sigma0Before: hSol.unitWeightMuMm,
          sigma0After: trialSol.unitWeightMuMm,
          improvementPercent: dropPct,
          suspectedFieldCauseZh: classifyHeightBlunderCause(cand.residualMm, cand.redundancy, cand.baardaW),
          actionSummaryZh: `剥离测段「${cand.from} → ${cand.to}」后，每公里全中误差 μ 从 ${hSol.unitWeightMuMm.toFixed(2)} 降至 ${trialSol.unitWeightMuMm.toFixed(2)} ${hSol.unitWeightLabel}（改善 ${dropPct.toFixed(1)}%）`
        })
      }
    }
  }

  // Build concise chief-engineer executive summary
  const summaryParts: string[] = []
  if (params.planeSolution) {
    const p = params.planeSolution
    summaryParts.push(
      `平面网（${p.observationCount} 观测 / 自由度 ${p.degreesOfFreedom}）：σ₀=${p.sigma0.toFixed(3)}，最弱点 ${p.weakestPoint?.id ?? '—'} Mp=±${p.weakestPoint?.mpMm.toFixed(2) ?? '0'}mm${p.weakestRelativeEdge ? `，最弱边 1:${p.weakestRelativeEdge.denom}` : ''}。`
    )
  }
  if (params.heightSolution) {
    const h = params.heightSolution
    summaryParts.push(
      `高程网（${h.observationCount} 测段 / 总长 ${h.totalRouteLengthKm.toFixed(2)}km / 自由度 ${h.degreesOfFreedom}）：μ=±${h.unitWeightMuMm.toFixed(2)} ${h.unitWeightLabel}，最弱点 ${h.weakestPoint?.id ?? '—'} M_H=±${h.weakestPoint?.mhMm.toFixed(2) ?? '0'}mm。`
    )
  }
  if (outlierSimulations.length > 0) {
    summaryParts.push(`检出 ${outlierSimulations.length} 项高疑似粗差观测，已生成逐一剥离重算方案。`)
  }
  const unstableDatums = datumStability.filter((d) => d.status === 'unstable')
  if (unstableDatums.length > 0) {
    summaryParts.push(`警报：起算点 ${unstableDatums.map((d) => d.pointId).join('、')} 疑似发生位移/沉降失稳！`)
  }
  if (outlierSimulations.length === 0 && unstableDatums.length === 0 && summaryParts.length > 0) {
    summaryParts.push('全网观测无显著统计粗差，起算基准兼容良好。')
  }

  return {
    generatedAt: new Date().toISOString(),
    outlierSimulations,
    datumStability,
    weakZones,
    chiefEngineerSummaryZh: summaryParts.join(' ') || '等待导入控制网观测数据执行智能诊断。'
  }
}
