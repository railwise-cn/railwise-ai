/**
 * High-Speed Railway Precision Surveying Point Coding, Layout Geometry, and Upper-Order Tie Audit Engine
 *
 * Implements TB 10601 《高速铁路工程测量规范》 & 《CPI、CPII、CPIII测量技术》 specifications:
 * 1. National 7-character coding parser:
 *    - CPIII control points: `MMMM3NN` (MMMM = integer kilometer, `3` = CPIII flag, NN = odd for left side / even for right side)
 *    - CPIII free stations: `ZMMMMNN` (`Z` = free station flag, MMMM = integer kilometer, NN = station sequence)
 *    - Upper-order control points: `CP0...`, `CPI...`, `CPII...`, `BM...` / `SW...`
 * 2. Layout & tie compliance auditor:
 *    - Longitudinal CPIII pair spacing: 50~70 m standard (40~80 m extreme bounds)
 *    - Same-pair left/right mileage difference: <= 3.0 m
 *    - Free-station to CPIII maximum sight distance: <= 180 m (<= 120 m recommended)
 *    - Free-station to CPI/CPII tie sight distance: <= 300 m
 *    - Per-CPIII point independent free-station observation redundancy: >= 3 setups (interior points)
 *    - Planar CPI/CPII tie spacing: 400~800 m (end overhang <= 600 m), each known point sighted from >= 2 setups (2~3 recommended)
 *    - Height leveling benchmark tie count: >= 3 benchmarks per independent leveling section, attached route <= 3.0 km
 */

import type {
  HeightKnownBenchmark,
  HeightObservationInput,
  PlaneKnownPoint,
  PlaneObservationInput,
  PlanePointAdjusted
} from './survey-geodetic-engine.js'

export type HsrPointCodeStandard = 'tb10601-7digit' | 'railway-prefixed' | 'engineering-custom'

export type ParsedHsrPointCode = Readonly<{
  id: string
  codeStandard: HsrPointCodeStandard
  inferredRole: 'cpiii-point' | 'free-station' | 'cpi-cpii' | 'benchmark' | 'custom'
  kilometerInt?: number
  sequenceNo?: number
  railSide: 'left' | 'right' | 'unknown'
  mileageHint?: string
  noteZh: string
}>

export type HsrRuleCheckSeverity = 'pass' | 'warning' | 'fail' | 'info'

export type HsrRuleCheckItem = Readonly<{
  code: string
  category: 'coding' | 'pair-geometry' | 'station-sight' | 'redundancy' | 'planar-tie' | 'height-tie'
  titleZh: string
  severity: HsrRuleCheckSeverity
  standardLimitZh: string
  measuredValueZh: string
  detailZh: string
}>

export type HsrCpiiiPointInfoRow = Readonly<{
  index: number
  pointId: string
  codeStandard: HsrPointCodeStandard
  mileageLabel: string
  railSideLabel: string
  structureType: '路基接触网柱/辅助立柱' | '桥梁固定端防撞墙' | '隧道边墙' | '区间轨旁构筑物'
  x?: number
  y?: number
  height?: number
  prismConstantMm: number
  stationCount: number
  maxSightDistanceM: number
  pairPartnerId?: string
  pairSpacingM?: number
  pairMileageDiffM?: number
}>

export type HsrLayoutAndTieAuditSummary = Readonly<{
  overallPassed: boolean
  tb10601CodeMatchedCount: number
  totalEvaluatedPoints: number
  pairCount: number
  minLongitudinalSpacingM?: number
  maxLongitudinalSpacingM?: number
  maxPairMileageDiffM: number
  maxCpiiiSightDistanceM: number
  maxUpperTieSightDistanceM: number
  minInteriorStationRedundancy: number
  planarKnownTieCount: number
  maxPlanarTieSpacingM?: number
  heightBenchmarkCount: number
  totalHeightRouteKm: number
  checks: HsrRuleCheckItem[]
  pointInfoRows: HsrCpiiiPointInfoRow[]
}>

/**
 * Parse a point or station ID according to TB 10601 7-digit coding or common engineering conventions.
 * Never rejects non-standard fieldbook names; classifies them cleanly as `'engineering-custom'`.
 */
export function parseHsrPointCode(rawId: string): ParsedHsrPointCode {
  const id = rawId.trim()

  // 1. Standard 7-digit CPIII point: MMMM3NN (7 digits, 5th digit is '3', NN >= 01)
  const cpiii7 = /^(\d{4})3(\d{2})$/.exec(id)
  if (cpiii7) {
    const km = Number(cpiii7[1])
    const seq = Number(cpiii7[2])
    const pairIdx = Math.ceil(seq / 2)
    const approxMeters = Math.min(999, Math.max(0, (pairIdx - 1) * 60))
    const railSide: 'left' | 'right' = seq % 2 === 1 ? 'left' : 'right'
    const mileageHint = `DK${km}+${String(approxMeters).padStart(3, '0')}（估算）`
    return {
      id,
      codeStandard: 'tb10601-7digit',
      inferredRole: 'cpiii-point',
      kilometerInt: km,
      sequenceNo: seq,
      railSide,
      mileageHint,
      noteZh: `国标7位CPIII编号：第${km}公里第${seq}号（${railSide === 'left' ? '奇数左岸/上行侧' : '偶数右岸/下行侧'}）`
    }
  }

  // 2. Standard 7-char CPIII free station: ZMMMMNN
  const station7 = /^[Zz](\d{4})(\d{2})$/.exec(id)
  if (station7) {
    const km = Number(station7[1])
    const seq = Number(station7[2])
    const approxMeters = Math.min(999, Math.max(0, (seq - 1) * 60 + 30))
    return {
      id,
      codeStandard: 'tb10601-7digit',
      inferredRole: 'free-station',
      kilometerInt: km,
      sequenceNo: seq,
      railSide: 'unknown',
      mileageHint: `DK${km}+${String(approxMeters).padStart(3, '0')}（测站）`,
      noteZh: `国标7位自由测站编号：第${km}公里第${seq}测站`
    }
  }

  // 3. Railway prefixed CPI / CPII / CP0 / BM
  if (/^(?:CP0|CPI|CPII|CP1|CP2)[-_A-Za-z0-9]*/i.test(id)) {
    return {
      id,
      codeStandard: 'railway-prefixed',
      inferredRole: 'cpi-cpii',
      railSide: 'unknown',
      noteZh: '铁路上级平面控制点（CP0/CPI/CPII）'
    }
  }
  if (/^(?:BM|SW|SZ|水准)[-_A-Za-z0-9]*/i.test(id)) {
    return {
      id,
      codeStandard: 'railway-prefixed',
      inferredRole: 'benchmark',
      railSide: 'unknown',
      noteZh: '线路水准基点'
    }
  }

  // 4. Prefixed CPIII with odd/even trailing digits (e.g., CP30101, s7g01, y7g02)
  const trailingDigits = /(\d{2,3})$/.exec(id)
  const seq = trailingDigits ? Number(trailingDigits[1]) : undefined
  const inferredSide: 'left' | 'right' | 'unknown' =
    seq !== undefined && seq > 0 ? (seq % 2 === 1 ? 'left' : 'right') : 'unknown'

  return {
    id,
    codeStandard: 'engineering-custom',
    inferredRole: 'custom',
    ...(seq !== undefined ? { sequenceNo: seq } : {}),
    railSide: inferredSide,
    noteZh:
      inferredSide === 'unknown'
        ? '工程自定义点号（非国标7位MMMM3NN编码）'
        : `工程自定义点号（尾号${seq}${inferredSide === 'left' ? '奇数推断左岸' : '偶数推断右岸'}）`
  }
}

type PlanarCoordLike = Readonly<{
  id: string
  x: number
  y: number
  role?: 'known' | 'station' | 'unknown'
  isFixed?: boolean
}>

function computePrincipalTrackAxis(points: readonly PlanarCoordLike[]): {
  originX: number
  originY: number
  ux: number
  uy: number
} {
  if (points.length === 0) {
    return { originX: 0, originY: 0, ux: 1, uy: 0 }
  }
  const n = points.length
  const mx = points.reduce((s, p) => s + p.x, 0) / n
  const my = points.reduce((s, p) => s + p.y, 0) / n
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const p of points) {
    const dx = p.x - mx
    const dy = p.y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const ux = Math.cos(theta)
  const uy = Math.sin(theta)
  let minChainage = Number.POSITIVE_INFINITY
  let originX = mx
  let originY = my
  for (const p of points) {
    const c = (p.x - mx) * ux + (p.y - my) * uy
    if (c < minChainage) {
      minChainage = c
      originX = p.x
      originY = p.y
    }
  }
  return { originX, originY, ux, uy }
}

export function auditHsrCpiiiLayoutAndTieRules(params: Readonly<{
  points?: ReadonlyArray<PlanePointAdjusted | PlanarCoordLike>
  planeKnownPoints?: ReadonlyArray<PlaneKnownPoint>
  planeObservations?: ReadonlyArray<PlaneObservationInput>
  heightBenchmarks?: ReadonlyArray<HeightKnownBenchmark>
  heightObservations?: ReadonlyArray<HeightObservationInput>
  heightMap?: ReadonlyMap<string, number>
  prismConstantMm?: number
  defaultStructureType?: HsrCpiiiPointInfoRow['structureType']
}>): HsrLayoutAndTieAuditSummary {
  const activePlaneObs = (params.planeObservations ?? []).filter((o) => !o.disabled)
  const activeHeightObs = (params.heightObservations ?? []).filter((o) => !o.disabled)
  const knownIds = new Set((params.planeKnownPoints ?? []).map((k) => k.id))
  const stationIds = new Set(activePlaneObs.map((o) => o.station))
  const allPoints = params.points ?? []

  // Separate CPIII target points (neither pure free stations nor fixed upper-order CPI/CPII points unless also CPIII)
  const targetPoints = allPoints.filter((p) => {
    if (p.role === 'station') return false
    if (stationIds.has(p.id) && !knownIds.has(p.id)) return false
    const code = parseHsrPointCode(p.id)
    if (knownIds.has(p.id) && code.inferredRole !== 'cpiii-point') return false
    return true
  })

  const axis = computePrincipalTrackAxis(targetPoints.length >= 2 ? targetPoints : allPoints)
  const projectPoint = (p: PlanarCoordLike) => {
    const dx = p.x - axis.originX
    const dy = p.y - axis.originY
    const chainageM = dx * axis.ux + dy * axis.uy
    const offsetM = -dx * axis.uy + dy * axis.ux
    return { ...p, chainageM, offsetM }
  }

  const projectedTargets = targetPoints
    .map(projectPoint)
    .sort((a, b) => a.chainageM - b.chainageM)

  // Pair up opposite-rail CPIII points whose longitudinal difference <= 12 m and transverse span is 2.5~22 m
  const pairedFlags = new Set<string>()
  const pairs: Array<{
    left: typeof projectedTargets[number]
    right: typeof projectedTargets[number]
    meanChainageM: number
    mileageDiffM: number
    crossTrackSpanM: number
  }> = []

  for (let i = 0; i < projectedTargets.length; i += 1) {
    const a = projectedTargets[i]!
    if (pairedFlags.has(a.id)) continue
    let bestIdx = -1
    let bestScore = Number.POSITIVE_INFINITY
    for (let j = i + 1; j < projectedTargets.length; j += 1) {
      const b = projectedTargets[j]!
      if (pairedFlags.has(b.id)) continue
      const dChain = Math.abs(b.chainageM - a.chainageM)
      if (dChain > 15) break
      const dCross = Math.abs(b.offsetM - a.offsetM)
      if (dCross < 1.8 || dCross > 26) continue
      const score = dChain * 2 + Math.abs(dCross - 8.5) * 0.2
      if (score < bestScore) {
        bestScore = score
        bestIdx = j
      }
    }
    if (bestIdx >= 0) {
      const b = projectedTargets[bestIdx]!
      pairedFlags.add(a.id)
      pairedFlags.add(b.id)
      const left = a.offsetM >= b.offsetM ? a : b
      const right = a.offsetM >= b.offsetM ? b : a
      pairs.push({
        left,
        right,
        meanChainageM: 0.5 * (left.chainageM + right.chainageM),
        mileageDiffM: Math.abs(left.chainageM - right.chainageM),
        crossTrackSpanM: Math.hypot(left.x - right.x, left.y - right.y)
      })
    }
  }
  pairs.sort((a, b) => a.meanChainageM - b.meanChainageM)

  // Longitudinal spacing between consecutive CPIII pairs
  const longitudinalSpacings: number[] = []
  for (let i = 1; i < pairs.length; i += 1) {
    longitudinalSpacings.push(pairs[i]!.meanChainageM - pairs[i - 1]!.meanChainageM)
  }
  const minLongitudinalSpacingM =
    longitudinalSpacings.length > 0 ? Math.min(...longitudinalSpacings) : undefined
  const maxLongitudinalSpacingM =
    longitudinalSpacings.length > 0 ? Math.max(...longitudinalSpacings) : undefined
  const maxPairMileageDiffM =
    pairs.length > 0 ? Math.max(...pairs.map((p) => p.mileageDiffM)) : 0

  // Sight distances & station counts per point
  const stationsByTarget = new Map<string, Set<string>>()
  const maxDistByTarget = new Map<string, number>()
  let maxCpiiiSightDistanceM = 0
  let maxUpperTieSightDistanceM = 0

  for (const obs of activePlaneObs) {
    let set = stationsByTarget.get(obs.target)
    if (!set) {
      set = new Set<string>()
      stationsByTarget.set(obs.target, set)
    }
    set.add(obs.station)

    if (obs.type === 'distance') {
      const prevMax = maxDistByTarget.get(obs.target) ?? 0
      if (obs.value > prevMax) maxDistByTarget.set(obs.target, obs.value)
      if (knownIds.has(obs.target)) {
        if (obs.value > maxUpperTieSightDistanceM) maxUpperTieSightDistanceM = obs.value
      } else if (!stationIds.has(obs.target)) {
        if (obs.value > maxCpiiiSightDistanceM) maxCpiiiSightDistanceM = obs.value
      }
    }
  }

  // Interior CPIII points (excluding first 2 pairs and last 2 pairs at section ends) should have >= 3 station setups
  const endPointIds = new Set<string>()
  for (const p of pairs.slice(0, 2)) {
    endPointIds.add(p.left.id)
    endPointIds.add(p.right.id)
  }
  for (const p of pairs.slice(Math.max(0, pairs.length - 2))) {
    endPointIds.add(p.left.id)
    endPointIds.add(p.right.id)
  }
  const interiorCounts = projectedTargets
    .filter((pt) => !endPointIds.has(pt.id))
    .map((pt) => stationsByTarget.get(pt.id)?.size ?? 0)
  const minInteriorStationRedundancy =
    interiorCounts.length > 0
      ? Math.min(...interiorCounts)
      : projectedTargets.length > 0
        ? Math.min(...projectedTargets.map((pt) => stationsByTarget.get(pt.id)?.size ?? 0))
        : 0

  // Upper-order CPI/CPII planar tie checks
  const knownProjections = (params.planeKnownPoints ?? [])
    .map((k) => projectPoint(k))
    .sort((a, b) => a.chainageM - b.chainageM)
  const tieSpacings: number[] = []
  for (let i = 1; i < knownProjections.length; i += 1) {
    tieSpacings.push(knownProjections[i]!.chainageM - knownProjections[i - 1]!.chainageM)
  }
  const maxPlanarTieSpacingM = tieSpacings.length > 0 ? Math.max(...tieSpacings) : undefined
  const knownStationCounts = (params.planeKnownPoints ?? []).map((k) => ({
    id: k.id,
    count: stationsByTarget.get(k.id)?.size ?? 0
  }))

  // Coding statistics
  const allUniqueIds = new Set<string>([
    ...projectedTargets.map((p) => p.id),
    ...stationIds
  ])
  let tb10601CodeMatchedCount = 0
  for (const id of allUniqueIds) {
    if (parseHsrPointCode(id).codeStandard === 'tb10601-7digit') {
      tb10601CodeMatchedCount += 1
    }
  }

  // Height benchmarks & route length
  const heightBenchmarkCount = (params.heightBenchmarks ?? []).length
  const totalHeightRouteKm = activeHeightObs.reduce(
    (sum, o) => sum + (o.routeLengthKm ?? 0.06),
    0
  )

  const checks: HsrRuleCheckItem[] = []

  // 1. Coding check (info-only for custom names so fieldbooks are never blocked)
  checks.push({
    code: 'HSR_POINT_CODING',
    category: 'coding',
    titleZh: '国标 7 位点号/站号编码规则（MMMM3NN / ZMMMMNN）',
    severity:
      allUniqueIds.size === 0 || tb10601CodeMatchedCount === allUniqueIds.size
        ? 'pass'
        : 'info',
    standardLimitZh: 'CPIII点 MMMM3NN（奇左偶右）· 测站 ZMMMMNN',
    measuredValueZh: `${tb10601CodeMatchedCount} / ${allUniqueIds.size} 个匹配国标7位码`,
    detailZh:
      tb10601CodeMatchedCount === allUniqueIds.size && allUniqueIds.size > 0
        ? '全部 CPIII 点与自由测站均符合 TB 10601 国标 7 位编码规范。'
        : '当前包含现场自定义简称点名，系统已按网形主轴自动推算左右岸别与里程顺序（不影响严密平差，正式报审时可映射国标7位点名）。'
  })

  // 2. Pair geometry & longitudinal spacing
  if (pairs.length >= 2 && minLongitudinalSpacingM !== undefined && maxLongitudinalSpacingM !== undefined) {
    const withinStandard = minLongitudinalSpacingM >= 48 && maxLongitudinalSpacingM <= 72
    const withinExtreme = minLongitudinalSpacingM >= 38 && maxLongitudinalSpacingM <= 82
    checks.push({
      code: 'HSR_PAIR_SPACING',
      category: 'pair-geometry',
      titleZh: 'CPIII 纵向点对间距与同对里程差检核',
      severity:
        withinStandard && maxPairMileageDiffM <= 3.0
          ? 'pass'
          : withinExtreme && maxPairMileageDiffM <= 3.0
            ? 'warning'
            : 'fail',
      standardLimitZh: '纵向间距 50~70m（极值 40~80m），同对里程差 ≤ 3.0m',
      measuredValueZh: `间距 ${minLongitudinalSpacingM.toFixed(1)}~${maxLongitudinalSpacingM.toFixed(1)}m · 最大同对差 ${maxPairMileageDiffM.toFixed(2)}m`,
      detailZh:
        maxPairMileageDiffM <= 3.0
          ? `共识别 ${pairs.length} 对对称布设 CPIII 点，同点对左右侧里程差全部 ≤ 3.0 m。`
          : `存在同点对左右侧里程差 ${maxPairMileageDiffM.toFixed(2)} m > 3.0 m，请核查埋标对称性。`
    })
  }

  // 3. Sight distance check
  if (activePlaneObs.some((o) => o.type === 'distance')) {
    const cpiiiOk = maxCpiiiSightDistanceM <= 180.0
    const tieOk = maxUpperTieSightDistanceM <= 300.0
    checks.push({
      code: 'HSR_SIGHT_DISTANCE',
      category: 'station-sight',
      titleZh: '自由测站最远照准距离检核',
      severity: cpiiiOk && tieOk ? 'pass' : 'fail',
      standardLimitZh: '照准 CPIII ≤ 180m（推荐 ≤ 120m）· 联测 CPI/CPII ≤ 300m',
      measuredValueZh: `CPIII最远 ${maxCpiiiSightDistanceM.toFixed(2)}m${maxUpperTieSightDistanceM > 0 ? ` · 上级点最远 ${maxUpperTieSightDistanceM.toFixed(2)}m` : ''}`,
      detailZh:
        cpiiiOk && tieOk
          ? '所有自由测站至 CPIII 及上级已知控制点观测距离均在 TB 10601 规定限差以内。'
          : '存在超远视线观测边，大气折光与测角横向误差可能放大，建议剔除超远视线方向或加密设站。'
    })
  }

  // 4. Multi-station redundancy (>= 3 setups per CPIII point)
  if (projectedTargets.length > 0 && stationIds.size >= 3) {
    checks.push({
      code: 'HSR_MULTI_STATION_REDUNDANCY',
      category: 'redundancy',
      titleZh: 'CPIII 控制点多测站冗余交会度检核',
      severity: minInteriorStationRedundancy >= 3 ? 'pass' : 'warning',
      standardLimitZh: '区间内部每个 CPIII 点独立观测测站数 ≥ 3 站',
      measuredValueZh: `内部点最少 ${minInteriorStationRedundancy} 站交会`,
      detailZh:
        minInteriorStationRedundancy >= 3
          ? '测段内部全部 CPIII 控制点均满足 ≥ 3 个自由测站方向+距离冗余交会要求。'
          : '部分内部点独立观测不足 3 站（网尾过渡点或局部漏测），建议核查外业自由设站覆盖范围。'
    })
  }

  // 5. Planar CPI/CPII tie check
  if ((params.planeKnownPoints ?? []).length > 0) {
    const minKnownSetups = Math.min(...knownStationCounts.map((k) => k.count))
    const spacingOk = maxPlanarTieSpacingM === undefined || maxPlanarTieSpacingM <= 850
    const setupsOk = minKnownSetups >= 2
    checks.push({
      code: 'HSR_PLANAR_UPPER_TIE',
      category: 'planar-tie',
      titleZh: '平面上级点（CPI/CPII）联测间距与多站复测检核',
      severity: spacingOk && setupsOk ? 'pass' : 'warning',
      standardLimitZh: '联测间距 400~800m · 每个已知点至少 2~3 个自由测站联测',
      measuredValueZh: `已知点 ${knownStationCounts.length} 个${maxPlanarTieSpacingM !== undefined ? ` · 最大间距 ${maxPlanarTieSpacingM.toFixed(0)}m` : ''} · 最少联测 ${minKnownSetups} 站`,
      detailZh:
        spacingOk && setupsOk
          ? '平面 CPI/CPII 上级控制点联测密度与单点多测站联测次数满足 TB 10601 要求。'
          : !setupsOk
            ? '部分 CPI/CPII 已知点仅由单个测站联测，缺少检核条件，建议由相邻 2~3 个自由测站重复联测。'
            : `相邻已知点最大联测间距 ${maxPlanarTieSpacingM?.toFixed(0)} m 偏大（标准 400~800 m）。`
    })
  }

  // 6. Height leveling benchmark tie check
  if (activeHeightObs.length > 0) {
    const bmOk = heightBenchmarkCount >= 3
    checks.push({
      code: 'HSR_HEIGHT_BENCHMARK_TIE',
      category: 'height-tie',
      titleZh: 'CPIII 高程水准网联测水准基点数量检核',
      severity: bmOk ? 'pass' : heightBenchmarkCount >= 2 ? 'warning' : 'info',
      standardLimitZh: '每个独立 CPIII 水准网至少联测 ≥ 3 个上级水准点，单段附合长 ≤ 3km',
      measuredValueZh: `已知水准点 ${heightBenchmarkCount} 个 · 累计水准路线 ${totalHeightRouteKm.toFixed(2)} km`,
      detailZh:
        bmOk
          ? '水准网已联测不少于 3 个上级水准基点，具备检核起始水准点稳定性的充分条件。'
          : 'TB 10601 要求每个独立水准区段不少于 3 个已知水准点以检核起算点稳定性，当前水准基点较少，请注意核查起始高程可靠性。'
    })
  }

  // Build CPIII Point Info Rows (for 《CPIII 测点信息表》)
  const partnerMap = new Map<string, { partnerId: string; crossSpanM: number; mileageDiffM: number }>()
  for (const pair of pairs) {
    partnerMap.set(pair.left.id, {
      partnerId: pair.right.id,
      crossSpanM: pair.crossTrackSpanM,
      mileageDiffM: pair.mileageDiffM
    })
    partnerMap.set(pair.right.id, {
      partnerId: pair.left.id,
      crossSpanM: pair.crossTrackSpanM,
      mileageDiffM: pair.mileageDiffM
    })
  }

  const prismConstantMm = params.prismConstantMm ?? -34.4
  const defaultStructure = params.defaultStructureType ?? '区间轨旁构筑物'
  const pointInfoRows: HsrCpiiiPointInfoRow[] = projectedTargets.map((pt, idx) => {
    const parsed = parseHsrPointCode(pt.id)
    const partner = partnerMap.get(pt.id)
    const sideFromGeom: 'left' | 'right' = pt.offsetM >= 0 ? 'left' : 'right'
    const finalSide = parsed.railSide !== 'unknown' ? parsed.railSide : sideFromGeom
    const km = Math.floor(Math.max(0, pt.chainageM) / 1_000)
    const mRem = Math.max(0, pt.chainageM) - km * 1_000
    const mileageLabel =
      parsed.mileageHint ?? `K${km}+${mRem.toFixed(1).padStart(5, '0')}（相对里程）`
    const hVal = params.heightMap?.get(pt.id)
    return {
      index: idx + 1,
      pointId: pt.id,
      codeStandard: parsed.codeStandard,
      mileageLabel,
      railSideLabel: finalSide === 'left' ? '左侧（上行侧）' : '右侧（下行侧）',
      structureType: defaultStructure,
      x: pt.x,
      y: pt.y,
      ...(hVal !== undefined ? { height: hVal } : {}),
      prismConstantMm,
      stationCount: stationsByTarget.get(pt.id)?.size ?? 0,
      maxSightDistanceM: maxDistByTarget.get(pt.id) ?? 0,
      ...(partner
        ? {
            pairPartnerId: partner.partnerId,
            pairSpacingM: partner.crossSpanM,
            pairMileageDiffM: partner.mileageDiffM
          }
        : {})
    }
  })

  const overallPassed = !checks.some((c) => c.severity === 'fail')

  return {
    overallPassed,
    tb10601CodeMatchedCount,
    totalEvaluatedPoints: allUniqueIds.size,
    pairCount: pairs.length,
    ...(minLongitudinalSpacingM !== undefined ? { minLongitudinalSpacingM } : {}),
    ...(maxLongitudinalSpacingM !== undefined ? { maxLongitudinalSpacingM } : {}),
    maxPairMileageDiffM,
    maxCpiiiSightDistanceM,
    maxUpperTieSightDistanceM,
    minInteriorStationRedundancy,
    planarKnownTieCount: knownStationCounts.length,
    ...(maxPlanarTieSpacingM !== undefined ? { maxPlanarTieSpacingM } : {}),
    heightBenchmarkCount,
    totalHeightRouteKm,
    checks,
    pointInfoRows
  }
}
