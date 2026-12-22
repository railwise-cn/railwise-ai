/**
 * AutoCAD DXF Vector Network Plotter & Classic COSA (.in1/.ou1/.gco/.in2/.ou2/.clo) Exporters
 */

import { radiansToCosaDms } from './survey-cpiii-suc.js'
import {
  radToDmsDisplay,
  type HeightAdjustmentSolution,
  type HeightKnownBenchmark,
  type HeightObservationInput,
  type PlaneAdjustmentSolution,
  type PlaneKnownPoint,
  type PlaneObservationInput
} from './survey-geodetic-engine.js'

function dxfLine(layer: string, color: number, x1: number, y1: number, x2: number, y2: number): string {
  return [
    '0',
    'LINE',
    '8',
    layer,
    '62',
    String(color),
    '10',
    x1.toFixed(4),
    '20',
    y1.toFixed(4),
    '30',
    '0.0',
    '11',
    x2.toFixed(4),
    '21',
    y2.toFixed(4),
    '31',
    '0.0'
  ].join('\n')
}

function dxfCircle(layer: string, color: number, cx: number, cy: number, r: number): string {
  return [
    '0',
    'CIRCLE',
    '8',
    layer,
    '62',
    String(color),
    '10',
    cx.toFixed(4),
    '20',
    cy.toFixed(4),
    '30',
    '0.0',
    '40',
    r.toFixed(4)
  ].join('\n')
}

function dxfText(layer: string, color: number, x: number, y: number, height: number, text: string): string {
  const clean = text.replace(/[\r\n]+/g, ' ')
  return [
    '0',
    'TEXT',
    '8',
    layer,
    '62',
    String(color),
    '10',
    x.toFixed(4),
    '20',
    y.toFixed(4),
    '30',
    '0.0',
    '40',
    height.toFixed(4),
    '1',
    clean
  ].join('\n')
}

function dxfTriangle(layer: string, color: number, cx: number, cy: number, size: number): string {
  const p1x = cx
  const p1y = cy + size
  const p2x = cx - size * 0.866
  const p2y = cy - size * 0.5
  const p3x = cx + size * 0.866
  const p3y = cy - size * 0.5
  return [
    dxfLine(layer, color, p1x, p1y, p2x, p2y),
    dxfLine(layer, color, p2x, p2y, p3x, p3y),
    dxfLine(layer, color, p3x, p3y, p1x, p1y)
  ].join('\n')
}

function dxfEllipsePolygon(
  layer: string,
  color: number,
  cx: number,
  cy: number,
  a: number,
  b: number,
  azimuthDegFromNorth: number
): string {
  // In CAD coordinates: X_cad = Easting (Y_survey), Y_cad = Northing (X_survey).
  // Azimuth from +Y_cad (North) clockwise toward +X_cad (East):
  const azRad = (azimuthDegFromNorth * Math.PI) / 180
  const sinA = Math.sin(azRad)
  const cosA = Math.cos(azRad)
  const segs = 32
  const parts: string[] = []
  let prevX = 0
  let prevY = 0
  for (let i = 0; i <= segs; i += 1) {
    const t = (i / segs) * 2 * Math.PI
    const uMajor = a * Math.cos(t)
    const vMinor = b * Math.sin(t)
    const px = cx + uMajor * sinA + vMinor * cosA
    const py = cy + uMajor * cosA - vMinor * sinA
    if (i > 0) {
      parts.push(dxfLine(layer, color, prevX, prevY, px, py))
    }
    prevX = px
    prevY = py
  }
  return parts.join('\n')
}

function buildUtf8DxfDocument(entities: readonly string[], layers: ReadonlyArray<{ name: string; color: number }>): string {
  const layerEntries = layers
    .map(
      (layer, idx) =>
        [
          '0', 'LAYER',
          '5', (0x30 + idx).toString(16).toUpperCase(),
          '100', 'AcDbSymbolTableRecord',
          '100', 'AcDbLayerTableRecord',
          '2', layer.name,
          '70', '0',
          '62', String(layer.color),
          '6', 'CONTINUOUS'
        ].join('\n')
    )
    .join('\n')

  return [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER',
    '1', 'AC1027',
    '9', '$DWGCODEPAGE',
    '3', 'UTF-8',
    '9', '$INSUNITS',
    '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE',
    '2', 'STYLE',
    '70', '1',
    '0', 'STYLE',
    '5', '20',
    '100', 'AcDbSymbolTableRecord',
    '100', 'AcDbTextStyleTableRecord',
    '2', 'STANDARD',
    '70', '0',
    '40', '0.0',
    '41', '1.0',
    '50', '0.0',
    '71', '0',
    '42', '2.5',
    '3', 'txt',
    '4', 'hztxt.shx',
    '1001', 'ACAD',
    '1000', 'SimSun',
    '0', 'ENDTAB',
    '0', 'TABLE',
    '2', 'LAYER',
    '70', String(layers.length),
    layerEntries,
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    entities.join('\n'),
    '0', 'ENDSEC',
    '0', 'EOF',
    ''
  ].join('\n')
}

/** Generate AutoCAD 2013 UTF-8 (AC1027) .dxf for a solved 2D Plane Control Network (CAD X=Easting, CAD Y=Northing). */
export function buildPlaneNetworkDxf(
  projectName: string,
  sol: PlaneAdjustmentSolution,
  options?: { enableHsrCpiiiSchematic?: boolean }
): string {
  const entities: string[] = []
  if (sol.points.length === 0) {
    return buildUtf8DxfDocument([], [{ name: '0', color: 7 }])
  }

  const easts = sol.points.map((p) => p.y)
  const norths = sol.points.map((p) => p.x)
  const minE = Math.min(...easts)
  const maxE = Math.max(...easts)
  const minN = Math.min(...norths)
  const maxN = Math.max(...norths)
  const span = Math.max(20, Math.hypot(maxE - minE, maxN - minN))
  const symSize = Math.max(0.8, span * 0.012)
  const textH = Math.max(0.9, span * 0.014)

  const maxMajMm = Math.max(0.5, ...sol.points.map((p) => p.ellipseMajorMm))
  const ellipseScaleMPerMm = (span * 0.045) / maxMajMm

  const ptMap = new Map(sol.points.map((p) => [p.id, p]))
  const drawnEdges = new Set<string>()

  // 1. Observation sight & distance lines
  for (const obs of sol.observations) {
    const k = obs.station < obs.target ? `${obs.station}::${obs.target}` : `${obs.target}::${obs.station}`
    const pA = ptMap.get(obs.station)
    const pB = ptMap.get(obs.target)
    if (!pA || !pB) continue
    if (obs.type === 'distance') {
      drawnEdges.add(`S:${k}`)
      entities.push(dxfLine('DISTANCE_EDGES', 8, pA.y, pA.x, pB.y, pB.x))
    } else if (!drawnEdges.has(`L:${k}`) && !drawnEdges.has(`S:${k}`)) {
      drawnEdges.add(`L:${k}`)
      entities.push(dxfLine('DIRECTION_RAYS', 9, pA.y, pA.x, pB.y, pB.x))
    }
  }

  // 2. Points, symbols, labels, and error ellipses
  for (const pt of sol.points) {
    const cadX = pt.y
    const cadY = pt.x
    if (pt.isFixed || pt.role === 'known') {
      entities.push(dxfTriangle('KNOWN_POINTS', 1, cadX, cadY, symSize * 1.35))
      entities.push(dxfTriangle('KNOWN_POINTS', 1, cadX, cadY, symSize * 0.85))
      entities.push(dxfText('POINT_LABELS', 1, cadX + symSize * 1.2, cadY + symSize * 0.6, textH, pt.id))
    } else if (pt.role === 'station') {
      entities.push(dxfCircle('FREE_STATIONS', 30, cadX, cadY, symSize * 0.75))
      entities.push(dxfText('POINT_LABELS', 30, cadX + symSize, cadY + symSize * 0.4, textH * 0.9, pt.id))
    } else {
      entities.push(dxfCircle('CONTROL_POINTS', 5, cadX, cadY, symSize * 0.65))
      entities.push(
        dxfText(
          'POINT_LABELS',
          5,
          cadX + symSize,
          cadY + symSize * 0.4,
          textH * 0.9,
          `${pt.id} (±${pt.mpMm.toFixed(1)}mm)`
        )
      )
    }

    if (!pt.isFixed && pt.ellipseMajorMm > 0) {
      entities.push(
        dxfEllipsePolygon(
          'ERROR_ELLIPSES',
          6,
          cadX,
          cadY,
          pt.ellipseMajorMm * ellipseScaleMPerMm,
          pt.ellipseMinorMm * ellipseScaleMPerMm,
          pt.ellipseAzimuthDeg
        )
      )
    }
  }

  // 3. Title & Legend Block + Standard Railway CPIII Unfolded Bian-Jiao Schematic Frame (when >= 2 free stations)
  const titleY = minN - span * 0.08
  entities.push(
    dxfText(
      'TITLE_LEGEND',
      7,
      minE,
      titleY,
      textH * 1.25,
      `${projectName} - Plane Control Network & Error Ellipses (sigma0=${sol.sigma0.toFixed(4)}, DOF=${sol.degreesOfFreedom}, Weakest Mp=${sol.weakestPoint?.mpMm.toFixed(2) ?? '0'}mm, 1mm Ellipse=${ellipseScaleMPerMm.toFixed(2)}m)`
    )
  )

  const stationPoints = sol.points.filter((p) => p.role === 'station')
  if (options?.enableHsrCpiiiSchematic !== false && stationPoints.length >= 2) {
    // Project points along principal axis to draw standard railway CPIII Bian-Jiao X-lattice schematic below
    const meanE = easts.reduce((s, v) => s + v, 0) / easts.length
    const meanN = norths.reduce((s, v) => s + v, 0) / norths.length
    let see = 0
    let snn = 0
    let sen = 0
    for (const p of sol.points) {
      const de = p.y - meanE
      const dn = p.x - meanN
      see += de * de
      snn += dn * dn
      sen += de * dn
    }
    const axisRad = 0.5 * Math.atan2(2 * sen, see - snn)
    const cosA = Math.cos(-axisRad)
    const sinA = Math.sin(-axisRad)
    const proj = sol.points.map((p) => {
      const de = p.y - meanE
      const dn = p.x - meanN
      return {
        ...p,
        u: de * cosA - dn * sinA,
        v: de * sinA + dn * cosA
      }
    })
    const minU = Math.min(...proj.map((p) => p.u))
    const maxU = Math.max(...proj.map((p) => p.u))
    const spanU = Math.max(1e-3, maxU - minU)
    const sPts = proj.filter((p) => /^s\d/i.test(p.id))
    const flip = sPts.length > 0 && sPts.reduce((a, p) => a + p.v, 0) < 0 ? -1 : 1

    const frameW = Math.max(span * 0.92, maxE - minE)
    const frameH = Math.max(span * 0.22, 40)
    const frameX0 = minE
    const frameMidY = minN - span * 0.28
    const rowHalfH = frameH * 0.42
    const schSym = Math.max(0.7, frameH * 0.032)
    const schTxt = Math.max(0.8, frameH * 0.038)

    entities.push(
      dxfText(
        'CPIII_SCHEMATIC_TITLE',
        7,
        frameX0,
        frameMidY + rowHalfH + schTxt * 2.6,
        schTxt * 1.15,
        `${projectName} - Standard CPIII Multi-Station Bian-Jiao Intersection Schematic (TB 10601)`
      )
    )

    const schCoords = new Map<string, { x: number; y: number }>()
    for (const p of proj) {
      const sx = frameX0 + ((p.u - minU) / spanU) * frameW
      let sy = frameMidY
      if (p.role !== 'station') {
        const isUp = /^s\d/i.test(p.id) ? true : /^x\d/i.test(p.id) ? false : p.v * flip >= 0
        sy = isUp ? frameMidY + rowHalfH : frameMidY - rowHalfH
      }
      schCoords.set(p.id, { x: sx, y: sy })
    }

    const schSeen = new Set<string>()
    for (const obs of sol.observations) {
      const k = obs.station < obs.target ? `${obs.station}::${obs.target}` : `${obs.target}::${obs.station}`
      if (schSeen.has(k)) continue
      schSeen.add(k)
      const a = schCoords.get(obs.station)
      const b = schCoords.get(obs.target)
      if (!a || !b) continue
      entities.push(dxfLine('CPIII_SCHEMATIC_EDGES', 7, a.x, a.y, b.x, b.y))
    }

    for (const p of proj) {
      const c = schCoords.get(p.id)
      if (!c) continue
      if (p.isFixed || p.role === 'known') {
        entities.push(dxfTriangle('CPIII_SCHEMATIC_KNOWN', 1, c.x, c.y, schSym * 1.3))
        entities.push(dxfText('CPIII_SCHEMATIC_LABELS', 1, c.x - schSym, c.y + schSym * 1.5, schTxt, p.id))
      } else if (p.role === 'station') {
        entities.push(dxfCircle('CPIII_SCHEMATIC_STATIONS', 4, c.x, c.y, schSym * 0.55))
        entities.push(dxfCircle('CPIII_SCHEMATIC_STATIONS', 4, c.x, c.y, schSym * 0.25))
        entities.push(dxfText('CPIII_SCHEMATIC_LABELS', 4, c.x - schSym, c.y - schSym * 1.8, schTxt * 0.85, p.id))
      } else {
        entities.push(dxfCircle('CPIII_SCHEMATIC_CPIII', 7, c.x, c.y, schSym * 0.8))
        const ly = c.y >= frameMidY ? c.y + schSym * 1.3 : c.y - schSym * 2.1
        entities.push(dxfText('CPIII_SCHEMATIC_LABELS', 7, c.x - schSym, ly, schTxt * 0.9, p.id))
      }
    }
  }

  return buildUtf8DxfDocument(entities, [
    { name: '0', color: 7 },
    { name: 'DISTANCE_EDGES', color: 8 },
    { name: 'DIRECTION_RAYS', color: 9 },
    { name: 'KNOWN_POINTS', color: 1 },
    { name: 'FREE_STATIONS', color: 30 },
    { name: 'CONTROL_POINTS', color: 5 },
    { name: 'POINT_LABELS', color: 7 },
    { name: 'ERROR_ELLIPSES', color: 6 },
    { name: 'TITLE_LEGEND', color: 7 },
    ...(options?.enableHsrCpiiiSchematic !== false && stationPoints.length >= 2
      ? [
          { name: 'CPIII_SCHEMATIC_TITLE', color: 7 },
          { name: 'CPIII_SCHEMATIC_EDGES', color: 7 },
          { name: 'CPIII_SCHEMATIC_KNOWN', color: 1 },
          { name: 'CPIII_SCHEMATIC_STATIONS', color: 4 },
          { name: 'CPIII_SCHEMATIC_CPIII', color: 7 },
          { name: 'CPIII_SCHEMATIC_LABELS', color: 7 }
        ]
      : [])
  ])
}

/** Generate AutoCAD 2013 UTF-8 (AC1027) .dxf for a 1D Height / Leveling Control Network. */
export function buildHeightNetworkDxf(
  projectName: string,
  sol: HeightAdjustmentSolution,
  options?: { knownCoordinates?: ReadonlyMap<string, { x: number; y: number }> }
): string {
  const entities: string[] = []
  const n = sol.points.length
  if (n === 0) {
    return buildUtf8DxfDocument([], [{ name: '0', color: 7 }])
  }

  // Prefer actual planar coordinates (Easting=Y, Northing=X) when available for >= 2 benchmarks;
  // otherwise arrange points along a clean BFS topological corridor rather than an artificial circle.
  const matchedCoords = sol.points.filter((pt) => options?.knownCoordinates?.has(pt.id))
  const useRealCoords = matchedCoords.length >= Math.max(2, Math.ceil(n * 0.6))
  const pos = new Map<string, { x: number; y: number }>()
  if (useRealCoords) {
    let minE = Infinity
    let maxE = -Infinity
    let minN = Infinity
    let maxN = -Infinity
    for (const pt of matchedCoords) {
      const c = options!.knownCoordinates!.get(pt.id)!
      pos.set(pt.id, { x: c.y, y: c.x })
      minE = Math.min(minE, c.y)
      maxE = Math.max(maxE, c.y)
      minN = Math.min(minN, c.x)
      maxN = Math.max(maxN, c.x)
    }
    const step = Math.max(25, Math.hypot(maxE - minE, maxN - minN) * 0.08)
    let fallbackIdx = 0
    for (const pt of sol.points) {
      if (!pos.has(pt.id)) {
        pos.set(pt.id, { x: minE + fallbackIdx * step, y: minN - step })
        fallbackIdx += 1
      }
    }
  } else {
    const adj = new Map<string, string[]>()
    for (const pt of sol.points) adj.set(pt.id, [])
    for (const obs of sol.observations) {
      adj.get(obs.from)?.push(obs.to)
      adj.get(obs.to)?.push(obs.from)
    }
    const levels = new Map<string, number>()
    const roots = sol.points.filter((p) => p.isFixed).map((p) => p.id)
    const queue = roots.length > 0 ? [...roots] : [sol.points[0]!.id]
    for (const r of queue) levels.set(r, 0)
    while (queue.length > 0) {
      const curr = queue.shift()!
      const lv = levels.get(curr) ?? 0
      for (const nb of adj.get(curr) ?? []) {
        if (!levels.has(nb)) {
          levels.set(nb, lv + 1)
          queue.push(nb)
        }
      }
    }
    const maxLv = Math.max(0, ...levels.values())
    for (const pt of sol.points) {
      if (!levels.has(pt.id)) levels.set(pt.id, maxLv + 1)
    }
    const buckets = new Map<number, string[]>()
    for (const pt of sol.points) {
      const lv = levels.get(pt.id) ?? 0
      const list = buckets.get(lv) ?? []
      list.push(pt.id)
      buckets.set(lv, list)
    }
    const spacingX = 40
    const spacingY = 26
    for (const [lv, ids] of buckets) {
      ids.forEach((id, idx) => {
        const yOffset = (idx - (ids.length - 1) / 2) * spacingY
        pos.set(id, { x: lv * spacingX, y: yOffset })
      })
    }
  }

  const allX = [...pos.values()].map((p) => p.x)
  const allY = [...pos.values()].map((p) => p.y)
  const minX = Math.min(...allX)
  const maxX = Math.max(...allX)
  const minY = Math.min(...allY)
  const maxY = Math.max(...allY)
  const span = Math.max(40, Math.hypot(maxX - minX, maxY - minY))
  const symSize = Math.max(1.2, span * 0.015)
  const textH = Math.max(1.2, span * 0.016)

  for (const obs of sol.observations) {
    const pA = pos.get(obs.from)
    const pB = pos.get(obs.to)
    if (!pA || !pB) continue
    entities.push(dxfLine('LEVEL_SECTIONS', 3, pA.x, pA.y, pB.x, pB.y))
    const mx = 0.5 * (pA.x + pB.x)
    const my = 0.5 * (pA.y + pB.y)
    entities.push(
      dxfText('SECTION_LABELS', 8, mx, my, textH * 0.85, `dh=${obs.adjustedDhM.toFixed(4)}m (${obs.routeLengthKm.toFixed(2)}km)`)
    )
  }

  for (const pt of sol.points) {
    const p = pos.get(pt.id)!
    if (pt.isFixed) {
      entities.push(dxfTriangle('BENCHMARKS', 1, p.x, p.y, symSize * 1.25))
      entities.push(dxfText('BENCHMARK_LABELS', 1, p.x + symSize * 1.4, p.y, textH, `${pt.id} H=${pt.height.toFixed(4)}m (已知水准点)`))
    } else {
      entities.push(dxfCircle('LEVEL_POINTS', 5, p.x, p.y, symSize * 0.85))
      entities.push(
        dxfText('BENCHMARK_LABELS', 5, p.x + symSize * 1.2, p.y, textH * 0.9, `${pt.id} H=${pt.height.toFixed(5)}m (±${pt.mhMm.toFixed(2)}mm)`)
      )
    }
  }

  entities.push(
    dxfText(
      'TITLE_LEGEND',
      7,
      minX,
      minY - span * 0.08,
      textH * 1.2,
      `${projectName} - 高程水准控制网图 (mu=${sol.unitWeightMuMm.toFixed(3)} ${sol.unitWeightLabel}, DOF=${sol.degreesOfFreedom})`
    )
  )

  return buildUtf8DxfDocument(entities, [
    { name: '0', color: 7 },
    { name: 'LEVEL_SECTIONS', color: 3 },
    { name: 'SECTION_LABELS', color: 8 },
    { name: 'BENCHMARKS', color: 1 },
    { name: 'LEVEL_POINTS', color: 5 },
    { name: 'BENCHMARK_LABELS', color: 7 },
    { name: 'TITLE_LEGEND', color: 7 }
  ])
}

// ======================= Classic COSA .in2 / .ou2 / .clo & .in1 / .ou1 / .gco Exporters =======================

export function buildCosaIn2Text(
  knownPoints: ReadonlyArray<PlaneKnownPoint>,
  observations: ReadonlyArray<PlaneObservationInput>,
  priors: { directionSigmaArcSec: number; distanceFixedMm: number; distancePpm: number }
): string {
  const lines: string[] = [
    `${priors.directionSigmaArcSec.toFixed(2)},${priors.distanceFixedMm.toFixed(2)},${priors.distancePpm.toFixed(2)}`
  ]
  for (const kp of knownPoints) {
    lines.push(`${kp.id},${kp.x.toFixed(4)},${kp.y.toFixed(4)}`)
  }
  const active = observations.filter((o) => !o.disabled)
  const stations = [...new Set(active.map((o) => o.station))]
  for (const st of stations) {
    lines.push(st)
    for (const o of active.filter((x) => x.station === st)) {
      if (o.type === 'direction') {
        lines.push(`${o.target},L,${radiansToCosaDms(o.value, 2)}`)
      } else if (o.type === 'distance') {
        lines.push(`${o.target},S,${o.value.toFixed(5)}`)
      } else if (o.type === 'azimuth') {
        lines.push(`${o.target},A,${radiansToCosaDms(o.value, 2)}`)
      } else if (o.type === 'angle' && o.backsight) {
        lines.push(`${o.backsight}-${o.target},J,${radiansToCosaDms(o.value, 2)}`)
      }
    }
  }
  return `${lines.join('\r\n')}\r\n`
}

export function buildCosaOu2Text(projectName: string, sol: PlaneAdjustmentSolution): string {
  const lines: string[] = [
    `================ ${projectName} 平面控制网严密平差计算结果 (.ou2) ================`,
    `基准模式: ${sol.datumMode === 'fixed' ? '固定已知点约束平差' : sol.datumMode === 'free' ? '重心基准秩亏自由网平差' : '最小约束平差'}`,
    `观测总数: ${sol.observationCount}    未知参数数: ${sol.unknownParameterCount}    多余观测数(自由度): ${sol.degreesOfFreedom}`,
    `先验精度: 测角 ±${sol.directionSigmaArcSecUsed.toFixed(2)}″, 测边 ±(${sol.distanceFixedMmUsed.toFixed(2)}mm + ${sol.distancePpmUsed.toFixed(2)}ppm)`,
    `PVV = ${sol.pvv.toFixed(4)}    验后单位权中误差 σ0 = ±${sol.sigma0.toFixed(4)}`,
    sol.weakestPoint ? `最弱点: ${sol.weakestPoint.id} (Mp = ±${sol.weakestPoint.mpMm.toFixed(2)} mm)` : '',
    sol.weakestRelativeEdge ? `最弱边相对中误差: ${sol.weakestRelativeEdge.from}—${sol.weakestRelativeEdge.to} (1 : ${sol.weakestRelativeEdge.denom})` : '',
    '',
    '---------------- [一] 平差后控制点坐标及点位精度成果表 ----------------',
    '点名          X北坐标(m)       Y东坐标(m)      Mx(mm)   My(mm)   Mp(mm)   长半轴E(mm) 短半轴F(mm) 主轴方位(°)'
  ].filter(Boolean)

  for (const p of sol.points) {
    lines.push(
      `${p.id.padEnd(12)} ${p.x.toFixed(4).padStart(14)} ${p.y.toFixed(4).padStart(14)} ${p.mxMm.toFixed(2).padStart(8)} ${p.myMm.toFixed(2).padStart(8)} ${p.mpMm.toFixed(2).padStart(8)} ${p.ellipseMajorMm.toFixed(2).padStart(10)} ${p.ellipseMinorMm.toFixed(2).padStart(10)} ${p.ellipseAzimuthDeg.toFixed(1).padStart(9)}`
    )
  }

  lines.push('', '---------------- [二] 相邻点间边长、方位角与相对精度表 ----------------')
  lines.push('起点         终点          平距S(m)      坐标方位角       M_dP(mm)  m_S(mm)   边长相对中误差   m_α(″)')
  for (const e of sol.relativeEdges) {
    lines.push(
      `${e.from.padEnd(11)} ${e.to.padEnd(11)} ${e.distanceM.toFixed(4).padStart(11)} ${e.azimuthDms.padStart(15)} ${e.mdpMm.toFixed(2).padStart(8)} ${e.msMm.toFixed(2).padStart(8)} ${( '1:' + e.relativePrecisionDenom ).padStart(14)} ${e.mAlphaArcSec.toFixed(2).padStart(8)}`
    )
  }

  lines.push('', '---------------- [三] 观测值平差值、残差及可靠性指标表 ----------------')
  lines.push('测站         目标         类型    观测值           改正数v      多余观测r_i  标准化残差|w|  MDB')
  for (const o of sol.observations) {
    const obsDisp = o.unit === 'mm' ? `${o.observedValue.toFixed(4)}m` : radToDmsDisplay(o.observedValue, 2)
    const vDisp = o.unit === 'mm' ? `${o.residual.toFixed(2)}mm` : `${o.residual.toFixed(2)}″`
    const mdbDisp = o.unit === 'mm' ? `${o.mdb.toFixed(2)}mm` : `${o.mdb.toFixed(2)}″`
    lines.push(
      `${o.station.padEnd(11)} ${o.target.padEnd(11)} ${o.type.padEnd(7)} ${obsDisp.padStart(15)} ${vDisp.padStart(11)} ${o.redundancy.toFixed(3).padStart(10)} ${o.baardaW.toFixed(2).padStart(12)} ${mdbDisp.padStart(10)}${o.outlier ? '  *超限*' : ''}`
    )
  }
  return `${lines.join('\r\n')}\r\n`
}

export function buildCosaIn1Text(
  benchmarks: ReadonlyArray<HeightKnownBenchmark>,
  observations: ReadonlyArray<HeightObservationInput>
): string {
  const lines: string[] = []
  for (const bm of benchmarks) {
    lines.push(`${bm.id},${bm.height.toFixed(5)}`)
  }
  for (const o of observations.filter((x) => !x.disabled)) {
    lines.push(`${o.from},${o.to},${o.deltaHeightM.toFixed(5)},${(o.routeLengthKm ?? 0.05).toFixed(4)}`)
  }
  return `${lines.join('\r\n')}\r\n`
}

export function buildCosaOu1Text(projectName: string, sol: HeightAdjustmentSolution): string {
  const lines: string[] = [
    `================ ${projectName} 高程/水准控制网严密平差计算结果 (.ou1) ================`,
    `定权方式: ${sol.weightingMode === 'route-length-km' ? '按路线长度定权 P=1/L(km)' : sol.weightingMode === 'station-count' ? '按测站数定权 P=1/n' : '按先验中误差定权'}`,
    `测段总数: ${sol.observationCount}    待定点数: ${sol.unknownPointCount}    自由度: ${sol.degreesOfFreedom}`,
    `路线总长: ${sol.totalRouteLengthKm.toFixed(3)} km    总测站数: ${sol.totalStationCount}`,
    `PVV = ${sol.pvv.toFixed(4)}    验后单位权中误差(每公里高差全中误差) μ = ±${sol.unitWeightMuMm.toFixed(3)} ${sol.unitWeightLabel}`,
    sol.accidentalPerKmMm !== null ? `往返测每公里偶然中误差 M_Δ = ±${sol.accidentalPerKmMm.toFixed(3)} mm/√km` : '',
    sol.weakestPoint ? `最弱高程点: ${sol.weakestPoint.id} (M_H = ±${sol.weakestPoint.mhMm.toFixed(2)} mm)` : '',
    '',
    '---------------- [一] 水准路线/闭合环闭合差检核表 ----------------',
    '路线/环名称                              长度(km)   站数   闭合差(mm)   限差(mm)   结论'
  ].filter(Boolean)

  for (const c of sol.closures) {
    lines.push(
      `${c.label.padEnd(38)} ${c.lengthKm.toFixed(3).padStart(8)} ${String(c.stationCount).padStart(6)} ${c.closureMm.toFixed(2).padStart(10)} ${('±' + c.limitMm.toFixed(2)).padStart(10)}   ${c.passed ? '合格' : '超限'}`
    )
  }

  lines.push('', '---------------- [二] 高程控制点平差成果及精度表 ----------------')
  lines.push('点名           概算高程(m)     平差高程(m)     改正数(mm)   高程中误差M_H(mm)  属性')
  for (const p of sol.points) {
    lines.push(
      `${p.id.padEnd(12)} ${p.approxH.toFixed(5).padStart(13)} ${p.height.toFixed(5).padStart(14)} ${p.dhMm.toFixed(2).padStart(11)} ${p.mhMm.toFixed(2).padStart(15)}    ${p.isFixed ? '已知起算点' : '待定点'}`
    )
  }

  lines.push('', '---------------- [三] 测段观测高差平差值及残差明细表 ----------------')
  lines.push('起点         终点          观测高差(m)    平差高差(m)   改正数v(mm)  距离(km)   多余观测r_i  |w|统计量')
  for (const o of sol.observations) {
    lines.push(
      `${o.from.padEnd(11)} ${o.to.padEnd(11)} ${o.observedDhM.toFixed(5).padStart(13)} ${o.adjustedDhM.toFixed(5).padStart(13)} ${o.residualMm.toFixed(2).padStart(11)} ${o.routeLengthKm.toFixed(3).padStart(9)} ${o.redundancy.toFixed(3).padStart(11)} ${o.baardaW.toFixed(2).padStart(9)}${o.outlier ? ' *超限*' : ''}`
    )
  }
  return `${lines.join('\r\n')}\r\n`
}

// ======================= South CASS .dat & COSA .in3 3D Exporters =======================

export interface SouthCassDatPoint {
  id: string
  /** Optional CASS feature code (e.g. KZD / CP3 / BM / empty string) */
  code?: string
  /** Northing X (m, Chinese surveying convention) */
  x: number
  /** Easting Y (m, Chinese surveying convention) */
  y: number
  /** Elevation H (m, optional — defaults to 0.0000 if omitted) */
  height?: number
}

export interface SouthCassDatOptions {
  /** Coordinate decimal places (default 4) */
  coordDecimals?: number
  /** Elevation decimal places (default 4) */
  heightDecimals?: number
  /** Default CASS code when point.code is omitted (default '') */
  defaultCode?: string
}

/**
 * Export control or stakeout points to South CASS `.dat` 5-column format:
 *   PointId,Code,East(Y),North(X),Elevation(H)
 *
 * Strictly follows CASS standard column order: 点名,编码,Y(东),X(北),H(高程).
 */
export function buildSouthCassDatText(
  points: ReadonlyArray<SouthCassDatPoint>,
  options?: SouthCassDatOptions
): string {
  const coordDec = options?.coordDecimals ?? 4
  const heightDec = options?.heightDecimals ?? 4
  const defaultCode = options?.defaultCode ?? ''
  const lines: string[] = []
  for (const pt of points) {
    const id = pt.id.trim()
    if (!id) continue
    const code = (pt.code ?? defaultCode).replace(/[\r\n,]+/g, ' ').trim()
    const eastY = pt.y.toFixed(coordDec)
    const northX = pt.x.toFixed(coordDec)
    const elevH = (pt.height ?? 0).toFixed(heightDec)
    lines.push(`${id},${code},${eastY},${northX},${elevH}`)
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : ''
}

export function buildSouthCassDatFromPlaneSolution(
  sol: PlaneAdjustmentSolution,
  heights?: ReadonlyMap<string, number>,
  options?: SouthCassDatOptions
): string {
  const pts: SouthCassDatPoint[] = sol.points.map((p) => ({
    id: p.id,
    code: p.isFixed || p.role === 'known' ? 'KZD' : p.role === 'station' ? 'STN' : 'CP',
    x: p.x,
    y: p.y,
    height: heights?.get(p.id) ?? 0
  }))
  return buildSouthCassDatText(pts, options)
}

export interface CosaIn3KnownPoint {
  id: string
  /** Northing X (m) */
  x: number
  /** Easting Y (m) */
  y: number
  /** Elevation H (m) */
  height: number
  /** Whether horizontal (X, Y) is fixed (default true) */
  fixedPlane?: boolean
  /** Whether elevation H is fixed (default true) */
  fixedHeight?: boolean
}

export interface CosaIn3TargetObservation {
  targetId: string
  /** Reduced horizontal direction (radians) */
  directionRad?: number
  /** Reduced zenith angle (radians, Face-I equivalent in [0, π]) */
  zenithRad?: number
  /** Slope distance S (m) */
  slopeDistanceM?: number
  /** Horizontal distance D (m) if slope distance unavailable */
  horizontalDistanceM?: number
  /** Target prism height (m, default 0) */
  targetHeightM?: number
  /** Optional observed leveling/trigonometric height diff dH (m) */
  heightDiffM?: number
}

export interface CosaIn3StationBlock {
  stationId: string
  /** Instrument height (m, default 0) */
  instrumentHeightM?: number
  observations: ReadonlyArray<CosaIn3TargetObservation>
}

export interface CosaIn3GnssBaseline {
  from: string
  to: string
  dx: number
  dy: number
  dz: number
  sigmaXMm?: number
  sigmaYMm?: number
  sigmaZMm?: number
}

export interface CosaIn3ExportInput {
  projectName?: string
  priors: {
    directionSigmaArcSec: number
    zenithSigmaArcSec: number
    distanceFixedMm: number
    distancePpm: number
    instrumentCenteringMm?: number
    targetCenteringMm?: number
    refractionK?: number
  }
  knownPoints: ReadonlyArray<CosaIn3KnownPoint>
  stations: ReadonlyArray<CosaIn3StationBlock>
  gnssBaselines?: ReadonlyArray<CosaIn3GnssBaseline>
}

/**
 * Export a 3D Terrestrial / Combined GNSS Control Network to Wuhan University COSA 3D `.in3` format.
 *
 * Structure:
 *  - Header prior line: m_dir("), m_zenith("), a(mm), b(ppm), e_inst(mm), e_tgt(mm), k_refraction
 *  - Known 3D control points: PointId, X(North), Y(East), H, PlaneFlag, HeightFlag
 *  - Station blocks: StationId, InstrumentHeightM
 *    followed by L (direction D.MMSS), Z (zenith angle D.MMSS), S (slope dist m, target height m),
 *    D (horiz dist m), and H (height diff m) observation records
 *  - Optional [GNSS_BASELINES] 3D baseline vector records: From, To, DX, DY, DZ, mX(mm), mY(mm), mZ(mm)
 */
export function buildCosaIn3Text(input: CosaIn3ExportInput): string {
  const lines: string[] = []
  if (input.projectName) {
    lines.push(`; ${input.projectName} - COSA 3D Control Network (.in3)`)
  }
  const p = input.priors
  lines.push(
    [
      p.directionSigmaArcSec.toFixed(2),
      p.zenithSigmaArcSec.toFixed(2),
      p.distanceFixedMm.toFixed(2),
      p.distancePpm.toFixed(2),
      (p.instrumentCenteringMm ?? 0.5).toFixed(2),
      (p.targetCenteringMm ?? 0.5).toFixed(2),
      (p.refractionK ?? 0.14).toFixed(3)
    ].join(',')
  )

  for (const kp of input.knownPoints) {
    const planeFlag = kp.fixedPlane === false ? 0 : 1
    const heightFlag = kp.fixedHeight === false ? 0 : 1
    lines.push(
      `${kp.id},${kp.x.toFixed(4)},${kp.y.toFixed(4)},${kp.height.toFixed(4)},${planeFlag},${heightFlag}`
    )
  }

  for (const st of input.stations) {
    lines.push(`${st.stationId},${(st.instrumentHeightM ?? 0).toFixed(4)}`)
    for (const obs of st.observations) {
      const th = (obs.targetHeightM ?? 0).toFixed(4)
      if (obs.directionRad !== undefined) {
        lines.push(`${obs.targetId},L,${radiansToCosaDms(obs.directionRad, 2)}`)
      }
      if (obs.zenithRad !== undefined) {
        lines.push(`${obs.targetId},Z,${radiansToCosaDms(obs.zenithRad, 2)},${th}`)
      }
      if (obs.slopeDistanceM !== undefined && obs.slopeDistanceM > 0) {
        lines.push(`${obs.targetId},S,${obs.slopeDistanceM.toFixed(5)},${th}`)
      } else if (obs.horizontalDistanceM !== undefined && obs.horizontalDistanceM > 0) {
        lines.push(`${obs.targetId},D,${obs.horizontalDistanceM.toFixed(5)}`)
      }
      if (obs.heightDiffM !== undefined) {
        lines.push(`${obs.targetId},H,${obs.heightDiffM.toFixed(5)}`)
      }
    }
  }

  if (input.gnssBaselines && input.gnssBaselines.length > 0) {
    lines.push('[GNSS_BASELINES]')
    for (const bl of input.gnssBaselines) {
      lines.push(
        [
          bl.from,
          bl.to,
          bl.dx.toFixed(5),
          bl.dy.toFixed(5),
          bl.dz.toFixed(5),
          (bl.sigmaXMm ?? 3.0).toFixed(2),
          (bl.sigmaYMm ?? 3.0).toFixed(2),
          (bl.sigmaZMm ?? 5.0).toFixed(2)
        ].join(',')
      )
    }
  }

  return `${lines.join('\r\n')}\r\n`
}
