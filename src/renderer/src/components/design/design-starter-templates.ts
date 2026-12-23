import {
  createDesignDocument,
  type DesignDocumentV1,
  type DesignElement
} from '@shared/design-document'

export type DesignStarterTemplateId =
  | 'monitoring-layout'
  | 'monitoring-workflow'
  | 'tech-report-cover'

export type DesignStarterTemplateMeta = {
  id: DesignStarterTemplateId
  titleKey: string
  descKey: string
  badgeKey: string
  accentHex: string
}

export const DESIGN_STARTER_TEMPLATES: readonly DesignStarterTemplateMeta[] = [
  {
    id: 'monitoring-layout',
    titleKey: 'designStarterMonitoringLayoutTitle',
    descKey: 'designStarterMonitoringLayoutDesc',
    badgeKey: 'designStarterBadgeEngineering',
    accentHex: '#0284C7'
  },
  {
    id: 'monitoring-workflow',
    titleKey: 'designStarterMonitoringWorkflowTitle',
    descKey: 'designStarterMonitoringWorkflowDesc',
    badgeKey: 'designStarterBadgeDiagram',
    accentHex: '#0F766E'
  },
  {
    id: 'tech-report-cover',
    titleKey: 'designStarterTechCoverTitle',
    descKey: 'designStarterTechCoverDesc',
    badgeKey: 'designStarterBadgeSlide',
    accentHex: '#1E3A8A'
  }
]

function elId(prefix: string, index: number): string {
  return `el_starter_${prefix}_${index}`
}

function buildMonitoringLayoutElements(isZh: boolean): DesignElement[] {
  const font = isZh ? 'PingFang SC, Microsoft YaHei, sans-serif' : 'Inter, Arial, sans-serif'
  return [
    // Title banner
    {
      id: elId('ml', 1),
      type: 'rect',
      name: isZh ? '顶部标题栏' : 'Header Banner',
      x: 48,
      y: 36,
      w: 1184,
      h: 76,
      rotation: 0,
      fill: '0F172A',
      rx: 12,
      ry: 12,
      zIndex: 1
    },
    {
      id: elId('ml', 2),
      type: 'text',
      name: isZh ? '主标题' : 'Title',
      x: 76,
      y: 52,
      w: 840,
      h: 34,
      rotation: 0,
      text: isZh ? '轨道交通保护区盾构穿越测点布设断面示意图' : 'Metro Protection Zone Monitoring Layout Section',
      fontSize: 24,
      fontWeight: '700',
      fontFamily: font,
      fill: 'FFFFFF',
      zIndex: 2
    },
    {
      id: elId('ml', 3),
      type: 'text',
      name: isZh ? '规范副标题' : 'Standard Subtitle',
      x: 76,
      y: 84,
      w: 840,
      h: 22,
      rotation: 0,
      text: isZh ? '依据 GB 50911-2013 · 典型监测断面 K12+350 · 单位：mm / m' : 'GB 50911-2013 · Typical Section K12+350 · Unit: mm / m',
      fontSize: 13,
      fontWeight: '400',
      fontFamily: font,
      fill: '94A3B8',
      zIndex: 3
    },
    // Soil stratum block
    {
      id: elId('ml', 4),
      type: 'rect',
      name: isZh ? '地层剖面底图' : 'Soil Stratum',
      x: 64,
      y: 204,
      w: 1152,
      h: 400,
      rotation: 0,
      fill: 'F1F5F9',
      stroke: 'CBD5E1',
      strokeWidth: 1.5,
      rx: 8,
      ry: 8,
      zIndex: 4
    },
    // Ground surface line
    {
      id: elId('ml', 5),
      type: 'line',
      name: isZh ? '地表基准线' : 'Ground Surface',
      x: 64,
      y: 204,
      w: 1152,
      h: 0,
      rotation: 0,
      stroke: '334155',
      strokeWidth: 3,
      zIndex: 5
    },
    // Excavation pit zone on right
    {
      id: elId('ml', 6),
      type: 'rect',
      name: isZh ? '邻近基坑施工区' : 'Adjacent Excavation Pit',
      x: 780,
      y: 204,
      w: 360,
      h: 210,
      rotation: 0,
      fill: 'FEF3C7',
      stroke: 'D97706',
      strokeWidth: 2,
      strokeDasharray: 'dashed',
      zIndex: 6
    },
    {
      id: elId('ml', 7),
      type: 'text',
      name: isZh ? '基坑标注' : 'Pit Label',
      x: 820,
      y: 288,
      w: 280,
      h: 48,
      rotation: 0,
      text: isZh ? '外部基坑施工区\n开挖深度 H = 12.5m' : 'Adjacent Excavation Pit\nDepth H = 12.5m',
      fontSize: 16,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: '92400E',
      zIndex: 7
    },
    // Tunnel outer & inner lining
    {
      id: elId('ml', 8),
      type: 'ellipse',
      name: isZh ? '既有地铁隧道外轮廓' : 'Tunnel Outer Ring',
      x: 290,
      y: 320,
      w: 230,
      h: 230,
      rotation: 0,
      fill: 'E0F2FE',
      stroke: '0284C7',
      strokeWidth: 4,
      zIndex: 8
    },
    {
      id: elId('ml', 9),
      type: 'ellipse',
      name: isZh ? '既有地铁隧道内轮廓' : 'Tunnel Inner Ring',
      x: 314,
      y: 344,
      w: 182,
      h: 182,
      rotation: 0,
      fill: 'FFFFFF',
      stroke: '0369A1',
      strokeWidth: 2,
      zIndex: 9
    },
    // Horizontal convergence chord
    {
      id: elId('ml', 10),
      type: 'line',
      name: isZh ? '水平净空收敛测线 SL-01' : 'Convergence Chord SL-01',
      x: 322,
      y: 435,
      w: 166,
      h: 0,
      rotation: 0,
      stroke: 'DC2626',
      strokeWidth: 2.5,
      markerStart: 'arrow',
      markerEnd: 'arrow',
      zIndex: 10
    },
    {
      id: elId('ml', 11),
      type: 'text',
      name: isZh ? '收敛测线标注' : 'Convergence Label',
      x: 336,
      y: 410,
      w: 138,
      h: 22,
      rotation: 0,
      text: isZh ? 'SL-01 水平收敛' : 'SL-01 Convergence',
      fontSize: 12,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: 'DC2626',
      zIndex: 11
    },
    // Surface settlement markers ZDC-01..04
    ...[
      { code: 'ZDC-01', x: 185 },
      { code: 'ZDC-02', x: 396 },
      { code: 'ZDC-03', x: 605 },
      { code: 'ZDC-04', x: 740 }
    ].flatMap((pt, idx): DesignElement[] => [
      {
        id: elId('ml_pt', idx * 2 + 1),
        type: 'ellipse',
        name: pt.code,
        x: pt.x,
        y: 194,
        w: 18,
        h: 18,
        rotation: 0,
        fill: 'EF4444',
        stroke: 'FFFFFF',
        strokeWidth: 2,
        surveyMeta: { pointId: pt.code, category: 'surface-settlement' },
        zIndex: 12 + idx * 2
      },
      {
        id: elId('ml_pt', idx * 2 + 2),
        type: 'text',
        name: `${pt.code} Label`,
        x: pt.x - 24,
        y: 168,
        w: 68,
        h: 22,
        rotation: 0,
        text: pt.code,
        fontSize: 12,
        fontWeight: '700',
        fontFamily: font,
        textAlign: 'center',
        fill: 'B91C1C',
        zIndex: 13 + idx * 2
      }
    ]),
    // Vault crown & track bed markers JG-01, JG-02
    {
      id: elId('ml', 22),
      type: 'ellipse',
      name: 'JG-01',
      x: 396,
      y: 336,
      w: 16,
      h: 16,
      rotation: 0,
      fill: '0284C7',
      stroke: 'FFFFFF',
      strokeWidth: 2,
      surveyMeta: { pointId: 'JG-01', category: 'vault-settlement' },
      zIndex: 22
    },
    {
      id: elId('ml', 23),
      type: 'text',
      name: 'JG-01 Label',
      x: 365,
      y: 360,
      w: 80,
      h: 20,
      rotation: 0,
      text: isZh ? 'JG-01 拱顶' : 'JG-01 Crown',
      fontSize: 12,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: '0369A1',
      zIndex: 23
    },
    {
      id: elId('ml', 24),
      type: 'ellipse',
      name: 'JG-02',
      x: 396,
      y: 514,
      w: 16,
      h: 16,
      rotation: 0,
      fill: '0284C7',
      stroke: 'FFFFFF',
      strokeWidth: 2,
      surveyMeta: { pointId: 'JG-02', category: 'trackbed-settlement' },
      zIndex: 24
    },
    {
      id: elId('ml', 25),
      type: 'text',
      name: 'JG-02 Label',
      x: 360,
      y: 484,
      w: 92,
      h: 20,
      rotation: 0,
      text: isZh ? 'JG-02 道床' : 'JG-02 Invert',
      fontSize: 12,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: '0369A1',
      zIndex: 25
    },
    // Legend card
    {
      id: elId('ml', 26),
      type: 'rect',
      name: isZh ? '图例说明框' : 'Legend Box',
      x: 64,
      y: 622,
      w: 1152,
      h: 60,
      rotation: 0,
      fill: 'FFFFFF',
      stroke: 'E2E8F0',
      strokeWidth: 1.5,
      rx: 10,
      ry: 10,
      zIndex: 26
    },
    {
      id: elId('ml', 27),
      type: 'text',
      name: isZh ? '图例文字' : 'Legend Text',
      x: 88,
      y: 641,
      w: 1104,
      h: 24,
      rotation: 0,
      text: isZh
        ? '图例：● ZDC 地表沉降测点（控制值 ±15mm）   ● JG 隧道拱顶/道床沉降（控制值 ±10mm）   ↔ SL 净空水平收敛（控制值 ±10mm）'
        : 'Legend: ● ZDC Surface Settlement (±15mm)   ● JG Crown/Invert (±10mm)   ↔ SL Convergence (±10mm)',
      fontSize: 13,
      fontWeight: '500',
      fontFamily: font,
      fill: '334155',
      zIndex: 27
    }
  ]
}

function buildMonitoringWorkflowElements(isZh: boolean): DesignElement[] {
  const font = isZh ? 'PingFang SC, Microsoft YaHei, sans-serif' : 'Inter, Arial, sans-serif'
  const stages = isZh
    ? [
        { num: '01', title: '外业自动化采集', body: '全站仪自动极坐标\n静力水准 · 测斜仪\n15min / 2h 加密频次', fill: 'EFF6FF', stroke: '2563EB', accent: '1D4ED8' },
        { num: '02', title: '质检与确定性平差', body: '限差与闭合差核验\n3σ/MAD 粗差剔除\n基准网稳定性检验', fill: 'ECFEFF', stroke: '0891B2', accent: '0E7490' },
        { num: '03', title: '分级预警研判', body: '黄 / 橙 / 红三级阈值\n累计值与速率双控\n7 模型变形趋势预测', fill: 'FFFBEB', stroke: 'D97706', accent: 'B45309' },
        { num: '04', title: '成果直出与闭环', body: '穿越快报 · 日/周/月报\n推送写作区专家复核\n超限加密观测与消警', fill: 'ECFDF5', stroke: '059669', accent: '047857' }
      ]
    : [
        { num: '01', title: 'Automated Field Capture', body: 'Total Station ATS\nHydrostatic Level · Inclinometer\n15m / 2h Crossing Cadence', fill: 'EFF6FF', stroke: '2563EB', accent: '1D4ED8' },
        { num: '02', title: 'QA & Adjustment', body: 'Tolerance & Closure Audit\n3σ/MAD Outlier Filtering\nDatum Stability Check', fill: 'ECFEFF', stroke: '0891B2', accent: '0E7490' },
        { num: '03', title: 'Tiered Alert Triage', body: 'Yellow / Orange / Red Rules\nCumulative + Rate Dual-Gate\n7-Model Trend Forecast', fill: 'FFFBEB', stroke: 'D97706', accent: 'B45309' },
        { num: '04', title: 'Delivery & Closure', body: 'Express / Daily / Monthly Reports\nHandoff to Writing Studio\nEscalation & Alarm Closure', fill: 'ECFDF5', stroke: '059669', accent: '047857' }
      ]

  const elements: DesignElement[] = [
    {
      id: elId('wf', 1),
      type: 'text',
      name: isZh ? '流程主标题' : 'Workflow Title',
      x: 64,
      y: 48,
      w: 960,
      h: 42,
      rotation: 0,
      text: isZh ? '轨道交通第三方监测自动化作业与预警闭环流程' : 'Automated Rail Monitoring & Tiered Alert Workflow',
      fontSize: 28,
      fontWeight: '700',
      fontFamily: font,
      fill: '0F172A',
      zIndex: 1
    },
    {
      id: elId('wf', 2),
      type: 'text',
      name: isZh ? '流程副标题' : 'Workflow Subtitle',
      x: 64,
      y: 96,
      w: 960,
      h: 24,
      rotation: 0,
      text: isZh ? '数据采集 → 确定性平差 → 智能预警 → 报告交付 全链路标准工艺' : 'End-to-end deterministic workflow from field sensors to signed deliverables',
      fontSize: 14,
      fontWeight: '400',
      fontFamily: font,
      fill: '64748B',
      zIndex: 2
    }
  ]

  let z = 3
  stages.forEach((stage, idx) => {
    const cardX = 64 + idx * 296
    const cardY = 176
    const cardW = 252
    const cardH = 310
    elements.push(
      {
        id: elId('wf_card', idx),
        type: 'rect',
        name: stage.title,
        x: cardX,
        y: cardY,
        w: cardW,
        h: cardH,
        rotation: 0,
        fill: stage.fill,
        stroke: stage.stroke,
        strokeWidth: 2,
        rx: 16,
        ry: 16,
        zIndex: z++
      },
      {
        id: elId('wf_badge', idx),
        type: 'rect',
        name: `Stage ${stage.num} Badge`,
        x: cardX + 20,
        y: cardY + 20,
        w: 44,
        h: 28,
        rotation: 0,
        fill: stage.stroke,
        rx: 8,
        ry: 8,
        zIndex: z++
      },
      {
        id: elId('wf_num', idx),
        type: 'text',
        name: stage.num,
        x: cardX + 20,
        y: cardY + 25,
        w: 44,
        h: 20,
        rotation: 0,
        text: stage.num,
        fontSize: 13,
        fontWeight: '700',
        fontFamily: font,
        textAlign: 'center',
        fill: 'FFFFFF',
        zIndex: z++
      },
      {
        id: elId('wf_title', idx),
        type: 'text',
        name: `${stage.title} Heading`,
        x: cardX + 20,
        y: cardY + 68,
        w: cardW - 40,
        h: 32,
        rotation: 0,
        text: stage.title,
        fontSize: 18,
        fontWeight: '700',
        fontFamily: font,
        fill: stage.accent,
        zIndex: z++
      },
      {
        id: elId('wf_body', idx),
        type: 'text',
        name: `${stage.title} Details`,
        x: cardX + 20,
        y: cardY + 114,
        w: cardW - 40,
        h: 160,
        rotation: 0,
        text: stage.body,
        fontSize: 14,
        fontWeight: '400',
        fontFamily: font,
        lineHeight: 1.7,
        fill: '334155',
        zIndex: z++
      }
    )

    if (idx < stages.length - 1) {
      elements.push({
        id: elId('wf_arrow', idx),
        type: 'line',
        name: `Arrow ${idx + 1}`,
        x: cardX + cardW + 4,
        y: cardY + cardH / 2,
        w: 36,
        h: 0,
        rotation: 0,
        stroke: '64748B',
        strokeWidth: 2.5,
        markerEnd: 'arrow',
        zIndex: z++
      })
    }
  })

  // Bottom closed-loop governance bar
  elements.push(
    {
      id: elId('wf', 90),
      type: 'rect',
      name: isZh ? '闭环处置栏' : 'Closure Loop Bar',
      x: 64,
      y: 544,
      w: 1140,
      h: 96,
      rotation: 0,
      fill: 'F8FAFC',
      stroke: 'CBD5E1',
      strokeWidth: 1.5,
      rx: 14,
      ry: 14,
      zIndex: z++
    },
    {
      id: elId('wf', 91),
      type: 'text',
      name: isZh ? '闭环处置说明' : 'Closure Loop Copy',
      x: 92,
      y: 568,
      w: 1084,
      h: 50,
      rotation: 0,
      text: isZh
        ? '应急闭环：超限报警 → 30 分钟内复测核查 → 启动加密观测（2h/次）→ 联合四方会商 → 稳定后签发消警单归档'
        : 'Closure Loop: Threshold Breach → Re-measure within 30 min → High-frequency Cadence → Joint Review → Verified Alarm Closure',
      fontSize: 15,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: '1E293B',
      zIndex: z++
    }
  )

  return elements
}

function buildTechReportCoverElements(isZh: boolean): DesignElement[] {
  const font = isZh ? 'PingFang SC, Microsoft YaHei, sans-serif' : 'Inter, Arial, sans-serif'
  return [
    // Geometric right decorative panel
    {
      id: elId('tc', 1),
      type: 'rect',
      name: isZh ? '右侧装饰色块' : 'Right Accent Panel',
      x: 910,
      y: 0,
      w: 370,
      h: 720,
      rotation: 0,
      fill: '1E293B',
      zIndex: 1
    },
    {
      id: elId('tc', 2),
      type: 'rect',
      name: isZh ? '左侧品牌强调条' : 'Brand Stripe',
      x: 84,
      y: 120,
      w: 72,
      h: 6,
      rotation: 0,
      fill: '0088FF',
      rx: 3,
      ry: 3,
      zIndex: 2
    },
    {
      id: elId('tc', 3),
      type: 'rect',
      name: isZh ? '分类徽章' : 'Category Pill',
      x: 84,
      y: 152,
      w: 286,
      h: 34,
      rotation: 0,
      fill: '1E3A5F',
      stroke: '38BDF8',
      strokeWidth: 1,
      rx: 17,
      ry: 17,
      zIndex: 3
    },
    {
      id: elId('tc', 4),
      type: 'text',
      name: isZh ? '徽章文字' : 'Badge Label',
      x: 96,
      y: 160,
      w: 262,
      h: 22,
      rotation: 0,
      text: isZh ? '轨道交通结构安全监测专项汇报' : 'RAIL TRANSIT STRUCTURAL SAFETY BRIEFING',
      fontSize: 13,
      fontWeight: '600',
      fontFamily: font,
      textAlign: 'center',
      fill: '7DD3FC',
      zIndex: 4
    },
    {
      id: elId('tc', 5),
      type: 'text',
      name: isZh ? '汇报主标题' : 'Cover Main Title',
      x: 84,
      y: 222,
      w: 780,
      h: 136,
      rotation: 0,
      text: isZh ? '地铁保护区第三方监测\n阶段成果与风险评估汇报' : 'Metro Protection Zone Monitoring\nPhase Results & Risk Assessment',
      fontSize: 44,
      fontWeight: '700',
      fontFamily: font,
      lineHeight: 1.3,
      fill: 'FFFFFF',
      zIndex: 5
    },
    {
      id: elId('tc', 6),
      type: 'text',
      name: isZh ? '副标题' : 'Cover Subtitle',
      x: 84,
      y: 382,
      w: 740,
      h: 36,
      rotation: 0,
      text: isZh ? '确定性平差复核 · 分级预警处置 · 下阶段盾构穿越管控方案' : 'Deterministic Adjustment · Alert Governance · Next-Stage Crossing Control',
      fontSize: 18,
      fontWeight: '400',
      fontFamily: font,
      fill: '94A3B8',
      zIndex: 6
    },
    // Decorative KPI ring visual on right
    {
      id: elId('tc', 7),
      type: 'ellipse',
      name: isZh ? '装饰同心圆外环' : 'Accent Ring Outer',
      x: 968,
      y: 210,
      w: 254,
      h: 254,
      rotation: 0,
      fill: '0F172A',
      stroke: '0088FF',
      strokeWidth: 3,
      zIndex: 7
    },
    {
      id: elId('tc', 8),
      type: 'ellipse',
      name: isZh ? '装饰同心圆内环' : 'Accent Ring Inner',
      x: 1004,
      y: 246,
      w: 182,
      h: 182,
      rotation: 0,
      fill: '1E293B',
      stroke: '38BDF8',
      strokeWidth: 1.5,
      strokeDasharray: 'dashed',
      zIndex: 8
    },
    {
      id: elId('tc', 9),
      type: 'text',
      name: isZh ? '右侧核心指标' : 'Key Metric Text',
      x: 1012,
      y: 314,
      w: 166,
      h: 58,
      rotation: 0,
      text: isZh ? 'GB 50911\n可控受控' : 'GB 50911\nVERIFIED',
      fontSize: 22,
      fontWeight: '700',
      fontFamily: font,
      textAlign: 'center',
      fill: '38BDF8',
      zIndex: 9
    },
    // Footer separator & metadata
    {
      id: elId('tc', 10),
      type: 'line',
      name: isZh ? '底部分割线' : 'Footer Divider',
      x: 84,
      y: 590,
      w: 760,
      h: 0,
      rotation: 0,
      stroke: '334155',
      strokeWidth: 1.5,
      zIndex: 10
    },
    {
      id: elId('tc', 11),
      type: 'text',
      name: isZh ? '页脚汇报单位与日期' : 'Footer Metadata',
      x: 84,
      y: 616,
      w: 760,
      h: 28,
      rotation: 0,
      text: isZh ? '汇报单位：工程监测与测绘项目部    |    日期：2026 年    |    RailWise AI' : 'Presenter: Engineering Monitoring Team    |    Date: 2026    |    RailWise AI',
      fontSize: 14,
      fontWeight: '500',
      fontFamily: font,
      fill: 'CBD5E1',
      zIndex: 11
    }
  ]
}

export function buildDesignStarterDocument(
  templateId: DesignStarterTemplateId,
  isZh: boolean
): DesignDocumentV1 {
  const names: Record<DesignStarterTemplateId, string> = isZh
    ? {
        'monitoring-layout': '地铁测点布设示意图',
        'monitoring-workflow': '监测工艺流程图',
        'tech-report-cover': '技术汇报封面'
      }
    : {
        'monitoring-layout': 'Metro Monitoring Layout',
        'monitoring-workflow': 'Monitoring Workflow Diagram',
        'tech-report-cover': 'Technical Report Cover'
      }

  const backgrounds: Record<DesignStarterTemplateId, string> = {
    'monitoring-layout': 'F8FAFC',
    'monitoring-workflow': 'FFFFFF',
    'tech-report-cover': '0F172A'
  }

  const doc = createDesignDocument({
    name: names[templateId],
    format: 'ppt169'
  })

  const elements =
    templateId === 'monitoring-layout'
      ? buildMonitoringLayoutElements(isZh)
      : templateId === 'monitoring-workflow'
        ? buildMonitoringWorkflowElements(isZh)
        : buildTechReportCoverElements(isZh)

  if (doc.pages[0]) {
    doc.pages[0] = {
      ...doc.pages[0],
      name: names[templateId],
      background: backgrounds[templateId],
      elements
    }
  }
  return doc
}
