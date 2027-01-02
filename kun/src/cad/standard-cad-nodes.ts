import { z } from 'zod'

export const CadStandardNodeTypeV1 = z.enum([
  'BM',
  'DBC',
  'CX',
  'ZL',
  'SL',
  'TB'
])
export type CadStandardNodeType = z.infer<typeof CadStandardNodeTypeV1>

export type CadPoint2D = {
  x: number
  y: number
}

export type CadEntityLine = {
  type: 'LINE'
  layer: string
  aciColor: number
  x1: number
  y1: number
  x2: number
  y2: number
}

export type CadEntityCircle = {
  type: 'CIRCLE'
  layer: string
  aciColor: number
  cx: number
  cy: number
  radius: number
}

export type CadEntityPolyline = {
  type: 'LWPOLYLINE'
  layer: string
  aciColor: number
  closed: boolean
  points: CadPoint2D[]
}

export type CadEntityText = {
  type: 'TEXT'
  layer: string
  aciColor: number
  x: number
  y: number
  height: number
  text: string
  align?: 'left' | 'center' | 'right'
}

export type CadPrimitiveEntity =
  | CadEntityLine
  | CadEntityCircle
  | CadEntityPolyline
  | CadEntityText

export type CadStandardNodeSpec = {
  id: CadStandardNodeType
  code: CadStandardNodeType
  nameZh: string
  nameEn: string
  category: 'benchmark' | 'surface' | 'deep' | 'support' | 'tunnel' | 'titleblock'
  layer: string
  aciColor: number
  svgColor: string
  standardRef: string
  descriptionZh: string
  defaultScale: number
  defaultLabelPrefix: string
}

export const CAD_STANDARD_NODE_LIBRARY: readonly CadStandardNodeSpec[] = [
  {
    id: 'BM',
    code: 'BM',
    nameZh: '水准基准点',
    nameEn: 'Leveling Benchmark',
    category: 'benchmark',
    layer: 'RW-BM',
    aciColor: 1,
    svgColor: '#dc2626',
    standardRef: 'GB 50911-2013 §4.2',
    descriptionZh: '控制网深埋水准基准点图块（等边三角+中心圆点+点号/高程标注）',
    defaultScale: 1.0,
    defaultLabelPrefix: 'BM'
  },
  {
    id: 'DBC',
    code: 'DBC',
    nameZh: '地表沉降监测点',
    nameEn: 'Surface Settlement Point',
    category: 'surface',
    layer: 'RW-DBC',
    aciColor: 3,
    svgColor: '#16a34a',
    standardRef: 'JGJ 120-2012 / GB 50497-2019',
    descriptionZh: '基坑周边及地铁保护区地表沉降测点标准图块（双环十字丝+编号）',
    defaultScale: 1.0,
    defaultLabelPrefix: 'DBC'
  },
  {
    id: 'CX',
    code: 'CX',
    nameZh: '深层水平位移测斜管',
    nameEn: 'Inclinometer Casing',
    category: 'deep',
    layer: 'RW-CX',
    aciColor: 5,
    svgColor: '#2563eb',
    standardRef: 'GB 50497-2019 §6.3',
    descriptionZh: '围护墙体/土体深层测斜管图块（管口圆+A/B正交导槽刻度+编号）',
    defaultScale: 1.0,
    defaultLabelPrefix: 'CX'
  },
  {
    id: 'ZL',
    code: 'ZL',
    nameZh: '支撑轴力计',
    nameEn: 'Strut Axial Force Gauge',
    category: 'support',
    layer: 'RW-ZL',
    aciColor: 2,
    svgColor: '#d97706',
    standardRef: 'GB 50497-2019 §6.5',
    descriptionZh: '混凝土/钢支撑轴力监测传感器标准图块（平行受力杆+传感框+编号）',
    defaultScale: 1.0,
    defaultLabelPrefix: 'ZL'
  },
  {
    id: 'SL',
    code: 'SL',
    nameZh: '盾构隧道收敛断面',
    nameEn: 'Shield Tunnel Convergence Section',
    category: 'tunnel',
    layer: 'RW-TUNNEL',
    aciColor: 4,
    svgColor: '#0891b2',
    standardRef: 'GB 50911-2013 §6.4',
    descriptionZh: '标准圆形盾构管片断面+水平净空收敛测线+拱顶沉降测点标注',
    defaultScale: 1.0,
    defaultLabelPrefix: 'SL'
  },
  {
    id: 'TB',
    code: 'TB',
    nameZh: '监测工程标准图签与图框',
    nameEn: 'Standard Engineering Title Block',
    category: 'titleblock',
    layer: 'RW-FRAME',
    aciColor: 7,
    svgColor: '#334155',
    standardRef: 'GB/T 50001-2017',
    descriptionZh: '标准工程制图外框、内框及右下角会签栏（自动注入 AI 辅助制图复核提示）',
    defaultScale: 1.0,
    defaultLabelPrefix: 'RW-DWG'
  }
] as const

export const CadNodePlacementV1 = z
  .object({
    nodeType: CadStandardNodeTypeV1,
    x: z.number().finite(),
    y: z.number().finite(),
    label: z.string().trim().min(1).max(64).optional(),
    scale: z.number().positive().max(100).optional(),
    radiusM: z.number().positive().max(50).optional(),
    widthM: z.number().positive().max(500).optional(),
    heightM: z.number().positive().max(500).optional(),
    note: z.string().trim().max(120).optional()
  })
  .strict()

export type CadNodePlacement = z.infer<typeof CadNodePlacementV1>

export function getStandardCadNodeSpec(nodeType: CadStandardNodeType): CadStandardNodeSpec {
  const found = CAD_STANDARD_NODE_LIBRARY.find((item) => item.id === nodeType)
  if (!found) {
    throw new Error(`Unknown standard CAD node type: ${nodeType}`)
  }
  return found
}

export function expandStandardCadNode(placement: CadNodePlacement): CadPrimitiveEntity[] {
  const spec = getStandardCadNodeSpec(placement.nodeType)
  const s = placement.scale ?? spec.defaultScale
  const x = placement.x
  const y = placement.y
  const label = placement.label ?? spec.defaultLabelPrefix
  const entities: CadPrimitiveEntity[] = []

  switch (placement.nodeType) {
    case 'BM': {
      const r = 0.85 * s
      const h = r * Math.sqrt(3)
      entities.push(
        {
          type: 'LWPOLYLINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          closed: true,
          points: [
            { x, y: y + (2 / 3) * h },
            { x: x - r, y: y - (1 / 3) * h },
            { x: x + r, y: y - (1 / 3) * h }
          ]
        },
        {
          type: 'CIRCLE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          cx: x,
          cy: y,
          radius: 0.22 * s
        },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x + 1.15 * s,
          y: y + 0.15 * s,
          height: 0.65 * s,
          text: placement.note ? `${label} (${placement.note})` : label
        }
      )
      break
    }

    case 'DBC': {
      const r = 0.65 * s
      entities.push(
        { type: 'CIRCLE', layer: spec.layer, aciColor: spec.aciColor, cx: x, cy: y, radius: r },
        { type: 'CIRCLE', layer: spec.layer, aciColor: spec.aciColor, cx: x, cy: y, radius: r * 0.45 },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x - r * 1.45, y1: y, x2: x + r * 1.45, y2: y },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x, y1: y - r * 1.45, x2: x, y2: y + r * 1.45 },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x + r * 1.65,
          y: y + 0.15 * s,
          height: 0.58 * s,
          text: placement.note ? `${label} ${placement.note}` : label
        }
      )
      break
    }

    case 'CX': {
      const r = 0.72 * s
      entities.push(
        { type: 'CIRCLE', layer: spec.layer, aciColor: spec.aciColor, cx: x, cy: y, radius: r },
        // A+/A- and B+/B- guide groove ticks
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x - r, y1: y, x2: x - r * 0.55, y2: y },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x + r * 0.55, y1: y, x2: x + r, y2: y },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x, y1: y - r, x2: x, y2: y - r * 0.55 },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x, y1: y + r * 0.55, x2: x, y2: y + r },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x + r * 1.35,
          y: y + 0.15 * s,
          height: 0.6 * s,
          text: placement.note ? `${label} (${placement.note})` : label
        }
      )
      break
    }

    case 'ZL': {
      const hw = 1.15 * s
      const hh = 0.42 * s
      entities.push(
        {
          type: 'LWPOLYLINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          closed: true,
          points: [
            { x: x - hw, y: y - hh },
            { x: x + hw, y: y - hh },
            { x: x + hw, y: y + hh },
            { x: x - hw, y: y + hh }
          ]
        },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x - hw * 1.5, y1: y, x2: x - hw, y2: y },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x + hw, y1: y, x2: x + hw * 1.5, y2: y },
        { type: 'LINE', layer: spec.layer, aciColor: spec.aciColor, x1: x - hw * 0.55, y1: y - hh, x2: x + hw * 0.55, y2: y + hh },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x - hw * 0.4,
          y: y + hh + 0.35 * s,
          height: 0.56 * s,
          text: placement.note ? `${label} ${placement.note}` : label
        }
      )
      break
    }

    case 'SL': {
      const rOuter = (placement.radiusM ?? 3.1) * s
      const rInner = rOuter * 0.885
      entities.push(
        { type: 'CIRCLE', layer: spec.layer, aciColor: spec.aciColor, cx: x, cy: y, radius: rOuter },
        { type: 'CIRCLE', layer: spec.layer, aciColor: spec.aciColor, cx: x, cy: y, radius: rInner },
        // Horizontal convergence chord
        { type: 'LINE', layer: 'RW-TUNNEL-DIM', aciColor: 1, x1: x - rInner, y1: y, x2: x + rInner, y2: y },
        // Crown & invert vertical reference axis
        { type: 'LINE', layer: 'RW-TUNNEL-DIM', aciColor: 2, x1: x, y1: y - rInner, x2: x, y2: y + rInner },
        // Crown settlement target marker
        { type: 'CIRCLE', layer: 'RW-TUNNEL-DIM', aciColor: 1, cx: x, cy: y + rInner, radius: 0.24 * s },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x - rOuter * 0.65,
          y: y + rOuter + 0.55 * s,
          height: 0.62 * s,
          text: placement.note ? `${label} D=${(rOuter * 2).toFixed(1)}m ${placement.note}` : `${label} D=${(rOuter * 2).toFixed(1)}m`
        }
      )
      break
    }

    case 'TB': {
      const w = (placement.widthM ?? 42) * s
      const h = (placement.heightM ?? 26) * s
      const pad = 0.8 * s
      const boxW = Math.min(14 * s, w * 0.36)
      const boxH = Math.min(4.8 * s, h * 0.22)
      // Outer border
      entities.push(
        {
          type: 'LWPOLYLINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          closed: true,
          points: [
            { x, y },
            { x: x + w, y },
            { x: x + w, y: y + h },
            { x, y: y + h }
          ]
        },
        // Inner border
        {
          type: 'LWPOLYLINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          closed: true,
          points: [
            { x: x + pad, y: y + pad },
            { x: x + w - pad, y: y + pad },
            { x: x + w - pad, y: y + h - pad },
            { x: x + pad, y: y + h - pad }
          ]
        },
        // Bottom-right title block box
        {
          type: 'LWPOLYLINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          closed: true,
          points: [
            { x: x + w - pad - boxW, y: y + pad },
            { x: x + w - pad, y: y + pad },
            { x: x + w - pad, y: y + pad + boxH },
            { x: x + w - pad - boxW, y: y + pad + boxH }
          ]
        },
        {
          type: 'LINE',
          layer: spec.layer,
          aciColor: spec.aciColor,
          x1: x + w - pad - boxW,
          y1: y + pad + boxH * 0.5,
          x2: x + w - pad,
          y2: y + pad + boxH * 0.5
        },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x + w - pad - boxW + 0.45 * s,
          y: y + pad + boxH * 0.62,
          height: 0.62 * s,
          text: label
        },
        {
          type: 'TEXT',
          layer: `${spec.layer}-TXT`,
          aciColor: spec.aciColor,
          x: x + w - pad - boxW + 0.45 * s,
          y: y + pad + boxH * 0.18,
          height: 0.46 * s,
          text: placement.note ?? 'RailWise AI CAD · 须经注册工程师复核'
        }
      )
      break
    }
  }

  return entities
}

export type CadPresetTemplateId = 'pit-monitoring-plan' | 'shield-convergence-section'

export function buildStandardPresetPlacements(
  preset: CadPresetTemplateId,
  projectName = '地铁保护区深基坑监测平面图'
): { title: string; nodes: CadNodePlacement[]; extraEntities: CadPrimitiveEntity[] } {
  if (preset === 'shield-convergence-section') {
    return {
      title: `${projectName} · 盾构双线收敛断面图`,
      nodes: [
        { nodeType: 'TB', x: -16, y: -11, widthM: 32, heightM: 22, label: '盾构隧道收敛监测断面图', note: '比例 1:100 · GB 50911' },
        { nodeType: 'SL', x: -6.5, y: 0, radiusM: 3.1, label: '左线 K12+350', note: '环#218' },
        { nodeType: 'SL', x: 6.5, y: 0, radiusM: 3.1, label: '右线 K12+350', note: '环#218' },
        { nodeType: 'DBC', x: -6.5, y: 6.2, label: 'DBC-L01', note: '拱顶地表' },
        { nodeType: 'DBC', x: 0, y: 6.2, label: 'DBC-M01', note: '线间地表' },
        { nodeType: 'DBC', x: 6.5, y: 6.2, label: 'DBC-R01', note: '拱顶地表' },
        { nodeType: 'BM', x: -13.2, y: 6.2, label: 'BM-01', note: 'H=12.450m' }
      ],
      extraEntities: [
        // Ground surface line
        { type: 'LINE', layer: 'RW-GROUND', aciColor: 6, x1: -14.2, y1: 6.2, x2: 14.2, y2: 6.2 }
      ]
    }
  }

  // Default: deep foundation pit monitoring plan
  return {
    title: `${projectName} · 基坑监测点平面布置图`,
    nodes: [
      { nodeType: 'TB', x: -4, y: -4, widthM: 44, heightM: 28, label: projectName.slice(0, 26), note: '比例 1:200 · JGJ 120' },
      { nodeType: 'BM', x: 0.5, y: 20.5, label: 'BM-01', note: '基准点' },
      { nodeType: 'BM', x: 30.8, y: 20.5, label: 'BM-02', note: '基准点' },
      { nodeType: 'DBC', x: 8, y: 18.2, label: 'DBC-01' },
      { nodeType: 'DBC', x: 18, y: 18.2, label: 'DBC-02' },
      { nodeType: 'DBC', x: 28, y: 18.2, label: 'DBC-03' },
      { nodeType: 'CX', x: 6.2, y: 10.5, label: 'CX-01', note: '深24m' },
      { nodeType: 'CX', x: 29.8, y: 10.5, label: 'CX-02', note: '深24m' },
      { nodeType: 'ZL', x: 13.5, y: 12.2, label: 'ZL-01', note: '第一道砼撑' },
      { nodeType: 'ZL', x: 22.5, y: 12.2, label: 'ZL-02', note: '第二道钢撑' }
    ],
    extraEntities: [
      // Pit diaphragm wall outline
      {
        type: 'LWPOLYLINE',
        layer: 'RW-PIT-WALL',
        aciColor: 6,
        closed: true,
        points: [
          { x: 7, y: 5 },
          { x: 29, y: 5 },
          { x: 29, y: 16 },
          { x: 7, y: 16 }
        ]
      },
      // Internal struts
      { type: 'LINE', layer: 'RW-STRUT', aciColor: 2, x1: 7, y1: 12.2, x2: 29, y2: 12.2 },
      { type: 'LINE', layer: 'RW-STRUT', aciColor: 2, x1: 7, y1: 8.5, x2: 29, y2: 8.5 }
    ]
  }
}
