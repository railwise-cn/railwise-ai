import { z } from 'zod'

export const RUIJIAN_AI_VISION_DISCLAIMER_ZH =
  '【睿鉴 · AI 视觉巡检声明】本隧道表观病害识别、展开图定位与病害分级结果属于 AI 辅助筛查结论，不能替代持证隧道结构检测工程师的现场复核、实体量测与法定签章评定。'

export const TunnelDefectKindV1 = z.enum([
  'crack',
  'leakage',
  'spalling',
  'dislocation',
  'joint_opening'
])
export type TunnelDefectKind = z.infer<typeof TunnelDefectKindV1>

export const TunnelDefectSeverityV1 = z.enum(['grade_1', 'grade_2', 'grade_3', 'grade_4'])
export type TunnelDefectSeverity = z.infer<typeof TunnelDefectSeverityV1>

export const TunnelDefectObservationV1 = z
  .object({
    defectId: z.string().trim().min(1).max(64),
    ringNumber: z.number().int().min(1).max(100_000),
    mileageM: z.number().finite(),
    angleDeg: z.number().min(0).max(360),
    kind: TunnelDefectKindV1,
    crackWidthMm: z.number().min(0).max(100).optional(),
    crackLengthMm: z.number().min(0).max(50_000).optional(),
    leakageAreaM2: z.number().min(0).max(100).optional(),
    leakageGrade: z.enum(['damp', 'drip', 'flow']).optional(),
    spallingAreaM2: z.number().min(0).max(100).optional(),
    spallingDepthMm: z.number().min(0).max(500).optional(),
    dislocationMm: z.number().min(0).max(200).optional(),
    jointOpeningMm: z.number().min(0).max(200).optional(),
    confidence: z.number().min(0).max(1).default(0.88),
    detectorSource: z.enum(['yolov11-s-onnx', 'manual-verified', 'demo-fixture']).default('yolov11-s-onnx'),
    note: z.string().trim().max(240).optional()
  })
  .strict()

export type TunnelDefectObservation = z.infer<typeof TunnelDefectObservationV1>

export const TunnelDefectInspectionRequestV1 = z
  .object({
    sectionName: z.string().trim().min(1).max(120).default('宁波轨交1号线 K12+200~K12+500 上行线'),
    ringWidthM: z.number().positive().max(5).default(1.2),
    tunnelDiameterM: z.number().positive().max(20).default(6.2),
    defects: z.array(TunnelDefectObservationV1).min(1).max(500)
  })
  .strict()

export type TunnelDefectInspectionRequest = z.infer<typeof TunnelDefectInspectionRequestV1>

export type EvaluatedTunnelDefect = TunnelDefectObservation & {
  severity: TunnelDefectSeverity
  severityLabelZh: string
  clockZoneZh: string
  metricSummaryZh: string
  recommendedActionZh: string
}

export type TunnelVisionGroundedReportField = {
  fieldKey: string
  label: string
  unit: string
  computedValue: number
  sourceKind: 'computation'
  sourceRef: string
  standardCode: string
  aliases: string[]
}

export type TunnelDefectInspectionResult = {
  sectionName: string
  ringRange: { minRing: number; maxRing: number; spanM: number }
  totalDefects: number
  countsByKind: Record<TunnelDefectKind, number>
  countsBySeverity: Record<TunnelDefectSeverity, number>
  overallSeverity: TunnelDefectSeverity
  overallSeverityLabelZh: string
  maxCrackWidthMm: number
  maxDislocationMm: number
  totalLeakageAreaM2: number
  evaluatedDefects: EvaluatedTunnelDefect[]
  unwrappedSvg: string
  reportFields: TunnelVisionGroundedReportField[]
  summaryZh: string
  disclaimer: string
}

const DEFECT_KIND_META: Record<TunnelDefectKind, { labelZh: string; color: string; shortTag: string }> = {
  crack: { labelZh: '管片裂缝', color: '#dc2626', shortTag: '裂' },
  leakage: { labelZh: '渗漏水', color: '#2563eb', shortTag: '渗' },
  spalling: { labelZh: '混凝土剥落', color: '#d97706', shortTag: '剥' },
  dislocation: { labelZh: '管片错台', color: '#9333ea', shortTag: '错' },
  joint_opening: { labelZh: '接缝张开', color: '#0891b2', shortTag: '缝' }
}

const SEVERITY_ORDER: Record<TunnelDefectSeverity, number> = {
  grade_1: 1,
  grade_2: 2,
  grade_3: 3,
  grade_4: 4
}

const SEVERITY_LABEL_ZH: Record<TunnelDefectSeverity, string> = {
  grade_1: 'I 级（轻微/正常）',
  grade_2: 'II 级（关注追踪）',
  grade_3: 'III 级（结构预警）',
  grade_4: 'IV 级（紧急报警）'
}

export function describeTunnelClockZone(angleDeg: number): string {
  const a = ((angleDeg % 360) + 360) % 360
  if (a >= 330 || a < 30) return '拱顶 (12点)'
  if (a < 75) return '右拱肩 (2点)'
  if (a < 120) return '右拱腰 (3点)'
  if (a < 160) return '右拱脚 (5点)'
  if (a < 200) return '仰拱/道床 (6点)'
  if (a < 245) return '左拱脚 (7点)'
  if (a < 290) return '左拱腰 (9点)'
  return '左拱肩 (10点)'
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/**
 * Deterministic CJJ/T 202 & GB 50911 tunnel lining surface defect severity evaluator.
 */
export function evaluateSingleTunnelDefect(obs: TunnelDefectObservation): EvaluatedTunnelDefect {
  let severity: TunnelDefectSeverity = 'grade_1'
  let metricSummaryZh = ''
  let recommendedActionZh = '纳入例行巡检台账，持续跟踪对比。'

  switch (obs.kind) {
    case 'crack': {
      const w = obs.crackWidthMm ?? 0.15
      const len = obs.crackLengthMm ?? 450
      if (w >= 0.5) {
        severity = 'grade_4'
        recommendedActionZh = '立即现场复核裂缝贯通与受力状态，启动加密变形监测与加固会商。'
      } else if (w >= 0.3) {
        severity = 'grade_3'
        recommendedActionZh = '布设裂缝计加密监测，48 小时内复测裂缝发展趋势。'
      } else if (w >= 0.2) {
        severity = 'grade_2'
        recommendedActionZh = '标注里程与环号，周期巡检跟踪扩展宽度。'
      }
      metricSummaryZh = `宽 ${w.toFixed(2)}mm × 长 ${(len / 1000).toFixed(2)}m`
      break
    }
    case 'leakage': {
      const area = obs.leakageAreaM2 ?? 0.35
      const grade = obs.leakageGrade ?? 'damp'
      if (grade === 'flow' || area >= 2.0) {
        severity = 'grade_4'
        recommendedActionZh = '存在股状涌水/大面积渗漏风险，立即现场注浆封堵并核查水土流失。'
      } else if (grade === 'drip' || area >= 0.8) {
        severity = 'grade_3'
        recommendedActionZh = '安排夜间天窗期化学注浆止水并检查接缝止水带。'
      } else if (area >= 0.25) {
        severity = 'grade_2'
        recommendedActionZh = '标记湿渍边界，雨季与高水位期复查扩散情况。'
      }
      const gradeLabel = grade === 'flow' ? '线流/涌水' : grade === 'drip' ? '滴漏' : '湿渍'
      metricSummaryZh = `${gradeLabel} · 面积 ${area.toFixed(2)}m²`
      break
    }
    case 'spalling': {
      const area = obs.spallingAreaM2 ?? 0.12
      const depth = obs.spallingDepthMm ?? 18
      if (depth >= 40 || area >= 0.5) {
        severity = 'grade_4'
        recommendedActionZh = '存在掉块侵限与露筋风险，立即排险清理并实施结构修补。'
      } else if (depth >= 25 || area >= 0.2) {
        severity = 'grade_3'
        recommendedActionZh = '敲击排查空鼓范围，安排聚合物砂浆修补。'
      } else if (depth >= 12) {
        severity = 'grade_2'
        recommendedActionZh = '登记剥落深度，下次天窗巡检复查。'
      }
      metricSummaryZh = `面积 ${area.toFixed(2)}m² · 深 ${depth.toFixed(0)}mm`
      break
    }
    case 'dislocation': {
      const step = obs.dislocationMm ?? 4
      if (step >= 15) {
        severity = 'grade_4'
        recommendedActionZh = '管片错台超限，立即联动自动化全站仪/净空收敛核查环体椭圆度。'
      } else if (step >= 10) {
        severity = 'grade_3'
        recommendedActionZh = '加强相邻环收敛与纵缝螺栓复紧检查。'
      } else if (step >= 5) {
        severity = 'grade_2'
        recommendedActionZh = '记录错台基准值，结合周边基坑/盾构工况持续比对。'
      }
      metricSummaryZh = `错台量 ${step.toFixed(1)}mm`
      break
    }
    case 'joint_opening': {
      const open = obs.jointOpeningMm ?? 3
      if (open >= 12) {
        severity = 'grade_4'
        recommendedActionZh = '接缝张开超预警值，立即核查纵向沉降曲率与防水失效风险。'
      } else if (open >= 6) {
        severity = 'grade_3'
        recommendedActionZh = '开展环缝张开加密量测与连接螺栓应力排查。'
      } else if (open >= 3) {
        severity = 'grade_2'
        recommendedActionZh = '保持周期量测，对比季节温差变形。'
      }
      metricSummaryZh = `张开量 ${open.toFixed(1)}mm`
      break
    }
  }

  return {
    ...obs,
    severity,
    severityLabelZh: SEVERITY_LABEL_ZH[severity],
    clockZoneZh: describeTunnelClockZone(obs.angleDeg),
    metricSummaryZh,
    recommendedActionZh
  }
}

export function buildTunnelUnwrappedDefectSvg(input: {
  sectionName: string
  minRing: number
  maxRing: number
  defects: readonly EvaluatedTunnelDefect[]
}): string {
  const W = 760
  const H = 396
  const padLeft = 72
  const padRight = 28
  const padTop = 62
  const padBottom = 46
  const plotW = W - padLeft - padRight
  const plotH = H - padTop - padBottom

  const minR = Math.min(input.minRing, input.maxRing)
  const maxR = Math.max(minR + 5, input.maxRing)
  const mapX = (ring: number): number => padLeft + ((ring - minR) / (maxR - minR)) * plotW
  const mapY = (angle: number): number => padTop + (Math.max(0, Math.min(360, angle)) / 360) * plotH

  // Unwrapped tunnel circumferential bands (0=Crown, 90=Right Waist, 180=Invert, 270=Left Waist, 360=Crown)
  const bandGuides = [
    { deg: 0, label: '0° 拱顶' },
    { deg: 90, label: '90° 右腰' },
    { deg: 180, label: '180° 仰拱' },
    { deg: 270, label: '270° 左腰' },
    { deg: 360, label: '360° 拱顶' }
  ]

  const yGridSvg = bandGuides
    .map((g) => {
      const y = mapY(g.deg).toFixed(1)
      return `<line x1="${padLeft}" y1="${y}" x2="${W - padRight}" y2="${y}" stroke="${g.deg === 180 ? '#94a3b8' : '#e2e8f0'}" stroke-width="${g.deg === 180 ? 1.1 : 0.8}" stroke-dasharray="${g.deg === 180 ? '5 3' : ''}" />
      <text x="${padLeft - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif">${g.label}</text>`
    })
    .join('')

  // Ring ticks along X-axis
  const ringStep = Math.max(1, Math.ceil((maxR - minR) / 8))
  const xGridParts: string[] = []
  for (let r = minR; r <= maxR; r += ringStep) {
    const x = mapX(r).toFixed(1)
    xGridParts.push(
      `<line x1="${x}" y1="${padTop}" x2="${x}" y2="${H - padBottom}" stroke="#f1f5f9" stroke-width="0.9" />`,
      `<text x="${x}" y="${H - padBottom + 15}" text-anchor="middle" font-size="9.5" fill="#64748b" font-family="ui-monospace, monospace">R#${r}</text>`
    )
  }

  // Defect markers
  const markersSvg = input.defects
    .map((d) => {
      const meta = DEFECT_KIND_META[d.kind]
      const cx = mapX(d.ringNumber)
      const cy = mapY(d.angleDeg)
      const radius = d.severity === 'grade_4' ? 9 : d.severity === 'grade_3' ? 7.5 : 6
      const ringStroke = d.severity === 'grade_4' ? '#991b1b' : '#ffffff'
      const labelX = cx > W - 125 ? cx - 12 : cx + 11
      const labelAnchor = cx > W - 125 ? 'end' : 'start'
      return `<g>
        ${d.severity === 'grade_4' ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(radius + 4).toFixed(1)}" fill="none" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="2 2" />` : ''}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${meta.color}" stroke="${ringStroke}" stroke-width="1.5" />
        <text x="${cx.toFixed(1)}" y="${(cy + 3.2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#ffffff" font-family="ui-sans-serif, system-ui, sans-serif">${meta.shortTag}</text>
        <text x="${labelX.toFixed(1)}" y="${(cy + 3).toFixed(1)}" text-anchor="${labelAnchor}" font-size="9.5" font-weight="600" fill="#0f172a" font-family="ui-monospace, monospace">${escapeXml(d.defectId)} (R#${d.ringNumber})</text>
      </g>`
    })
    .join('')

  // Compact top-right legend inside reserved 48px header band
  const legendEntries: TunnelDefectKind[] = ['crack', 'leakage', 'spalling', 'dislocation', 'joint_opening']
  const legendSvg = legendEntries
    .map((k, idx) => {
      const lx = W - padRight - (legendEntries.length - idx) * 74
      const meta = DEFECT_KIND_META[k]
      return `<g transform="translate(${lx}, 20)">
        <circle cx="4" cy="4" r="4" fill="${meta.color}" />
        <text x="11" y="7.5" font-size="9.5" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif">${meta.labelZh}</text>
      </g>`
    })
    .join('')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeXml(input.sectionName)} 隧道管片展开病害分布图">
  <title>${escapeXml(input.sectionName)} 隧道管片展开病害分布图</title>
  <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1" />
  <rect x="0" y="0" width="${W}" height="48" rx="10" fill="#f8fafc" />
  <line x1="0" y1="48" x2="${W}" y2="48" stroke="#e2e8f0" stroke-width="1" />
  <text x="16" y="21" font-size="13" font-weight="700" fill="#0f172a" font-family="ui-sans-serif, system-ui, sans-serif">睿鉴 · 隧道管片表观病害展开图（环号 × 环向角度）</text>
  <text x="16" y="37" font-size="10" fill="#64748b" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(input.sectionName)} · 共检出 ${input.defects.length} 处病害</text>
  ${legendSvg}
  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#fcfdff" stroke="#cbd5e1" stroke-width="1" />
  <g aria-hidden="true">${yGridSvg}${xGridParts.join('')}</g>
  <g>${markersSvg}</g>
  <text x="16" y="${H - 12}" font-size="9.5" fill="#64748b" font-family="ui-sans-serif, system-ui, sans-serif">AI 辅助视觉定位（CJJ/T 202 参照分级）· 实线红圈表示 IV 级紧急报警病害 · 须由隧道工程师现场复核</text>
</svg>`
}

export function inspectTunnelSurfaceDefects(rawInput: unknown): TunnelDefectInspectionResult {
  const input = TunnelDefectInspectionRequestV1.parse(rawInput)
  const evaluated = input.defects.map(evaluateSingleTunnelDefect)

  const countsByKind: Record<TunnelDefectKind, number> = {
    crack: 0,
    leakage: 0,
    spalling: 0,
    dislocation: 0,
    joint_opening: 0
  }
  const countsBySeverity: Record<TunnelDefectSeverity, number> = {
    grade_1: 0,
    grade_2: 0,
    grade_3: 0,
    grade_4: 0
  }

  let overallSeverity: TunnelDefectSeverity = 'grade_1'
  let maxCrackWidthMm = 0
  let maxDislocationMm = 0
  let totalLeakageAreaM2 = 0
  let minRing = Number.POSITIVE_INFINITY
  let maxRing = Number.NEGATIVE_INFINITY

  for (const d of evaluated) {
    countsByKind[d.kind] += 1
    countsBySeverity[d.severity] += 1
    if (SEVERITY_ORDER[d.severity] > SEVERITY_ORDER[overallSeverity]) {
      overallSeverity = d.severity
    }
    if (d.kind === 'crack' && (d.crackWidthMm ?? 0) > maxCrackWidthMm) {
      maxCrackWidthMm = d.crackWidthMm ?? 0
    }
    if (d.kind === 'dislocation' && (d.dislocationMm ?? 0) > maxDislocationMm) {
      maxDislocationMm = d.dislocationMm ?? 0
    }
    if (d.kind === 'leakage') {
      totalLeakageAreaM2 += d.leakageAreaM2 ?? 0
    }
    if (d.ringNumber < minRing) minRing = d.ringNumber
    if (d.ringNumber > maxRing) maxRing = d.ringNumber
  }

  totalLeakageAreaM2 = Math.round(totalLeakageAreaM2 * 100) / 100
  const spanM = Math.round((maxRing - minRing + 1) * input.ringWidthM * 10) / 10

  const unwrappedSvg = buildTunnelUnwrappedDefectSvg({
    sectionName: input.sectionName,
    minRing,
    maxRing,
    defects: evaluated
  })

  const reportFields: TunnelVisionGroundedReportField[] = [
    {
      fieldKey: 'ruijian_defect_total',
      label: '隧道表观检出病害总数',
      unit: '处',
      computedValue: evaluated.length,
      sourceKind: 'computation',
      sourceRef: 'ruijian-tunnel-vision-v1:total',
      standardCode: 'CJJ/T 202',
      aliases: ['病害总数', '检出病害']
    },
    {
      fieldKey: 'ruijian_max_crack_width_mm',
      label: '管片最大裂缝宽度',
      unit: 'mm',
      computedValue: Math.round(maxCrackWidthMm * 100) / 100,
      sourceKind: 'computation',
      sourceRef: 'ruijian-tunnel-vision-v1:max-crack-width',
      standardCode: 'CJJ/T 202',
      aliases: ['最大裂缝宽度', '裂缝宽']
    },
    {
      fieldKey: 'ruijian_max_dislocation_mm',
      label: '管片最大错台量',
      unit: 'mm',
      computedValue: Math.round(maxDislocationMm * 10) / 10,
      sourceKind: 'computation',
      sourceRef: 'ruijian-tunnel-vision-v1:max-dislocation',
      standardCode: 'GB 50911',
      aliases: ['最大错台', '管片错台']
    },
    {
      fieldKey: 'ruijian_leakage_area_m2',
      label: '累计渗漏水面积',
      unit: 'm²',
      computedValue: totalLeakageAreaM2,
      sourceKind: 'computation',
      sourceRef: 'ruijian-tunnel-vision-v1:leakage-area',
      standardCode: 'CJJ/T 202',
      aliases: ['渗漏面积', '渗漏水面积']
    }
  ]

  const summaryZh =
    `${input.sectionName}（R#${minRing}~R#${maxRing}，长 ${spanM}m）共检出 ${evaluated.length} 处表观病害：` +
    `IV级紧急报警 ${countsBySeverity.grade_4} 处、III级预警 ${countsBySeverity.grade_3} 处、II级关注 ${countsBySeverity.grade_2} 处；` +
    `最大裂缝宽度 ${maxCrackWidthMm.toFixed(2)}mm，最大错台 ${maxDislocationMm.toFixed(1)}mm，累计渗漏面积 ${totalLeakageAreaM2.toFixed(2)}m²。综合评定：${SEVERITY_LABEL_ZH[overallSeverity]}。`

  return {
    sectionName: input.sectionName,
    ringRange: { minRing, maxRing, spanM },
    totalDefects: evaluated.length,
    countsByKind,
    countsBySeverity,
    overallSeverity,
    overallSeverityLabelZh: SEVERITY_LABEL_ZH[overallSeverity],
    maxCrackWidthMm,
    maxDislocationMm,
    totalLeakageAreaM2,
    evaluatedDefects: evaluated,
    unwrappedSvg,
    reportFields,
    summaryZh,
    disclaimer: RUIJIAN_AI_VISION_DISCLAIMER_ZH
  }
}

export function buildDemoTunnelDefects(preset: 'soft-clay-crossing' | 'aged-operational'): TunnelDefectObservation[] {
  if (preset === 'aged-operational') {
    return [
      {
        defectId: 'DF-101',
        ringNumber: 412,
        mileageM: 14940,
        angleDeg: 35,
        kind: 'leakage',
        leakageAreaM2: 1.15,
        leakageGrade: 'drip',
        confidence: 0.93,
        detectorSource: 'yolov11-s-onnx',
        note: '环缝处持续滴漏伴钙华析出'
      },
      {
        defectId: 'DF-102',
        ringNumber: 425,
        mileageM: 14955.6,
        angleDeg: 115,
        kind: 'crack',
        crackWidthMm: 0.28,
        crackLengthMm: 820,
        confidence: 0.91,
        detectorSource: 'yolov11-s-onnx',
        note: '右侧拱腰纵向微裂缝'
      },
      {
        defectId: 'DF-103',
        ringNumber: 438,
        mileageM: 14971.2,
        angleDeg: 265,
        kind: 'spalling',
        spallingAreaM2: 0.24,
        spallingDepthMm: 28,
        confidence: 0.89,
        detectorSource: 'yolov11-s-onnx',
        note: '左拱腰手孔周边混凝土局部剥落'
      },
      {
        defectId: 'DF-104',
        ringNumber: 446,
        mileageM: 14980.8,
        angleDeg: 185,
        kind: 'joint_opening',
        jointOpeningMm: 7.4,
        confidence: 0.87,
        detectorSource: 'yolov11-s-onnx',
        note: '道床附近环缝张开'
      }
    ]
  }

  return [
    {
      defectId: 'DF-01',
      ringNumber: 210,
      mileageM: 12340,
      angleDeg: 18,
      kind: 'crack',
      crackWidthMm: 0.56,
      crackLengthMm: 1420,
      confidence: 0.95,
      detectorSource: 'yolov11-s-onnx',
      note: '下穿影响区拱顶纵向裂缝超 0.5mm 报警阈值'
    },
    {
      defectId: 'DF-02',
      ringNumber: 218,
      mileageM: 12349.6,
      angleDeg: 95,
      kind: 'dislocation',
      dislocationMm: 12.4,
      confidence: 0.92,
      detectorSource: 'yolov11-s-onnx',
      note: '右拱腰环间错台，建议联动全站仪收敛复核'
    },
    {
      defectId: 'DF-03',
      ringNumber: 224,
      mileageM: 12356.8,
      angleDeg: 255,
      kind: 'leakage',
      leakageAreaM2: 0.95,
      leakageGrade: 'drip',
      confidence: 0.9,
      detectorSource: 'yolov11-s-onnx',
      note: '左拱腰纵缝滴漏'
    },
    {
      defectId: 'DF-04',
      ringNumber: 232,
      mileageM: 12366.4,
      angleDeg: 320,
      kind: 'spalling',
      spallingAreaM2: 0.16,
      spallingDepthMm: 19,
      confidence: 0.88,
      detectorSource: 'yolov11-s-onnx',
      note: '左拱肩接缝棱角局部掉角'
    },
    {
      defectId: 'DF-05',
      ringNumber: 240,
      mileageM: 12376,
      angleDeg: 172,
      kind: 'joint_opening',
      jointOpeningMm: 5.2,
      confidence: 0.86,
      detectorSource: 'yolov11-s-onnx',
      note: '仰拱环缝张开监测跟踪'
    }
  ]
}
