import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

export const ENGINEERING_LINE_TYPES = [
  'underground-shield',
  'underground-station',
  'elevated-viaduct',
  'hsr-ballastless',
  'railway-subgrade',
  'general'
] as const

export type EngineeringLineType = (typeof ENGINEERING_LINE_TYPES)[number]

export const ENGINEERING_EXTERNAL_WORK_TYPES = [
  'deep-excavation',
  'shield-crossing',
  'pipe-jacking',
  'pile-foundation',
  'operational-longterm',
  'control-survey'
] as const

export type EngineeringExternalWorkType = (typeof ENGINEERING_EXTERNAL_WORK_TYPES)[number]

export const ENGINEERING_PROTECTION_GRADES = [
  'special',
  'grade-1',
  'grade-2',
  'grade-3'
] as const

export type EngineeringProtectionGrade = (typeof ENGINEERING_PROTECTION_GRADES)[number]

export const ENGINEERING_SCHEME_TEMPLATE_KINDS = [
  'di-bao-scheme',
  'operational-scheme',
  'control-design-book'
] as const

export type EngineeringSchemeTemplateKind = (typeof ENGINEERING_SCHEME_TEMPLATE_KINDS)[number]

export interface EngineeringThresholdSpec {
  unit: string
  warning?: number
  alarm?: number
  control: number
  rateControl?: number
  standardBasis?: string
}

export interface EngineeringMonitoringItemSpec {
  code: string
  name: string
  pointCount: number
  unit: string
  method?: string
  accuracy?: string
  frequency?: string
  warningValue?: number
  alarmValue?: number
  controlValue?: number
  rateControl?: number
  thresholdKey?: string
}

export interface EngineeringPointCountSummary {
  totalPoints: number
  monitoringPoints: number
  controlPoints?: number
  benchmarkPoints?: number
  byItem?: Record<string, number>
}

/**
 * 工程签署栏角色：默认必须全部留空，严禁由 AI 自动署名或代签。
 */
export interface EngineeringSignoffRoles {
  preparedBy: string
  checkedBy: string
  reviewedBy: string
  approvedBy: string
}

export interface EngineeringProjectProfile {
  projectId: string
  projectName: string
  projectCode: string
  lineType: EngineeringLineType
  externalWorkType: EngineeringExternalWorkType
  protectionGrade: EngineeringProtectionGrade
  standards: string[]
  coordinateSystem: string
  elevationDatum: string
  thresholds: Record<string, EngineeringThresholdSpec | number>
  monitoringItems: EngineeringMonitoringItemSpec[]
  pointCountSummary: EngineeringPointCountSummary
  signoffRoles: EngineeringSignoffRoles
  organization?: string
  clientName?: string
  date?: string
  version?: string
  location?: string
  reportPeriod?: {
    start?: string
    end?: string
  }
}

export interface ExtractedEngineeringProfile {
  hasFrontmatter: boolean
  profile: Partial<EngineeringProjectProfile>
  raw: Record<string, unknown>
  error?: string
}

export type SchemeConsistencyIssueCode =
  | 'superseded-standard'
  | 'point-count-mismatch'
  | 'threshold-order-invalid'
  | 'threshold-mismatch'
  | 'frequency-conflict'
  | 'frequency-missing'
  | 'ai-signoff-forbidden'
  | 'frontmatter-invalid'
  | 'figure-manifest-unavailable'
  | 'figure-manifest-drifted'
  | 'figure-points-missing-in-text'
  | 'text-points-missing-in-figure'
  | 'figure-category-count-mismatch'

export interface SchemeConsistencyIssue {
  code: SchemeConsistencyIssueCode
  severity: 'error' | 'warning'
  message: string
  location?: string
  suggestion?: string
}

export interface SchemeConsistencyReport {
  ok: boolean
  errors: SchemeConsistencyIssue[]
  warnings: SchemeConsistencyIssue[]
  summary: {
    totalIssues: number
    errorCount: number
    warningCount: number
    checkedStandards: string[]
    declaredTotalPoints?: number
    detectedTablePointSum?: number
  }
}

export const EMPTY_ENGINEERING_SIGNOFF_ROLES: Readonly<EngineeringSignoffRoles> = Object.freeze({
  preparedBy: '',
  checkedBy: '',
  reviewedBy: '',
  approvedBy: ''
})

const LINE_TYPE_LABELS: Record<EngineeringLineType, string> = {
  'underground-shield': '地下盾构区间隧道',
  'underground-station': '地下车站主体及附属结构',
  'elevated-viaduct': '高架桥梁及桥墩结构',
  'hsr-ballastless': '高速铁路无砟轨道',
  'railway-subgrade': '铁路路基及边坡工程',
  general: '综合轨道交通工程'
}

const EXTERNAL_WORK_LABELS: Record<EngineeringExternalWorkType, string> = {
  'deep-excavation': '邻近深基坑开挖工程',
  'shield-crossing': '地下盾构/顶管穿越工程',
  'pipe-jacking': '顶管/管廊穿越工程',
  'pile-foundation': '桩基及建构筑物施工',
  'operational-longterm': '运营期结构长期变形监测',
  'control-survey': '精密控制网建立与复测'
}

const PROTECTION_GRADE_LABELS: Record<EngineeringProtectionGrade, string> = {
  special: '特级保护',
  'grade-1': '一级保护',
  'grade-2': '二级保护',
  'grade-3': '三级保护'
}

const SUPERSEDED_STANDARDS: ReadonlyArray<{
  code: string
  pattern: RegExp
  replacement: string
  title: string
}> = [
  {
    code: 'GB 50026-2007',
    pattern: /\bGB\s*50026\s*[-—–]\s*2007\b/gi,
    replacement: 'GB 50026-2020',
    title: '《工程测量标准》'
  },
  {
    code: 'GB 50497-2009',
    pattern: /\bGB\s*50497\s*[-—–]\s*2009\b/gi,
    replacement: 'GB 50497-2019',
    title: '《建筑基坑工程监测技术标准》'
  },
  {
    code: 'JGJ 8-2007',
    pattern: /\bJGJ\s*8\s*[-—–]\s*2007\b/gi,
    replacement: 'JGJ 8-2016',
    title: '《建筑变形测量规范》'
  },
  {
    code: 'TB 10101-2009',
    pattern: /\bTB\s*10101\s*[-—–]\s*2009\b/gi,
    replacement: 'TB 10101-2018',
    title: '《铁路工程测量规范》'
  },
  {
    code: 'CJJ 8-1999',
    pattern: /\bCJJ\s*8\s*[-—–]\s*1999\b/gi,
    replacement: 'CJJ/T 8-2011',
    title: '《城市测量规范》'
  },
  {
    code: 'GB/T 12897-1991',
    pattern: /\bGB\/T\s*12897\s*[-—–]\s*1991\b/gi,
    replacement: 'GB/T 12897-2006',
    title: '《国家一、二等水准测量规范》'
  }
]

const AI_SIGNOFF_PATTERN = /\b(railwise\s*ai|ai\s*assistant|chatgpt|gpt-?\d|claude|gemini|deepseek|copilot|llm)\b|人工智能|AI\s*自动/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeSignoffRoles(): EngineeringSignoffRoles {
  // 工程签署栏默认永远为空白，确保不生成 AI 签认
  return {
    preparedBy: '',
    checkedBy: '',
    reviewedBy: '',
    approvedBy: ''
  }
}

export function defaultEngineeringMonitoringItems(
  templateKind: EngineeringSchemeTemplateKind
): EngineeringMonitoringItemSpec[] {
  if (templateKind === 'operational-scheme') {
    return [
      {
        code: 'CJ',
        name: '道床/隧道结构竖向位移（沉降）',
        pointCount: 48,
        unit: 'mm',
        method: '监测Ⅱ级精密电子水准（aBFFB）',
        accuracy: '±0.5 mm',
        frequency: '1次/季度（异常区段1次/月）',
        warningValue: 6,
        alarmValue: 8,
        controlValue: 10,
        rateControl: 2,
        thresholdKey: 'settlement'
      },
      {
        code: 'SL',
        name: '隧道净空断面收敛',
        pointCount: 24,
        unit: 'mm',
        method: '三维激光扫描 / 高精度全站仪自由设站',
        accuracy: '±1.0 mm',
        frequency: '1次/半年',
        warningValue: 8,
        alarmValue: 12,
        controlValue: 15,
        rateControl: 2,
        thresholdKey: 'convergence'
      },
      {
        code: 'SP',
        name: '结构水平位移',
        pointCount: 16,
        unit: 'mm',
        method: '极坐标法（0.5"级全站仪）',
        accuracy: '±1.0 mm',
        frequency: '1次/半年',
        warningValue: 6,
        alarmValue: 8,
        controlValue: 10,
        rateControl: 1.5,
        thresholdKey: 'horizontal'
      }
    ]
  }

  if (templateKind === 'control-design-book') {
    return [
      {
        code: 'CPI',
        name: '基础平面控制网（CPI / 一级GPS）',
        pointCount: 12,
        unit: 'mm',
        method: '静态 GNSS 同步观测与严密平差',
        accuracy: '相对点位中误差 ≤ ±5.0 mm',
        frequency: '首期建网 + 年度复测',
        warningValue: 6,
        alarmValue: 8,
        controlValue: 10,
        thresholdKey: 'cpi'
      },
      {
        code: 'CPII',
        name: '线路平面控制网（CPII / 精密导线）',
        pointCount: 24,
        unit: 'mm',
        method: '0.5"级全站仪精密导线测量',
        accuracy: '测角中误差 ≤ ±1.0"，边长相对中误差 ≤ 1/100000',
        frequency: '施工前建网 + 季度复测',
        warningValue: 5,
        alarmValue: 7,
        controlValue: 10,
        thresholdKey: 'cpii'
      },
      {
        code: 'BM',
        name: '精密水准控制网（二等/一等水准）',
        pointCount: 18,
        unit: 'mm',
        method: '数字水准仪往返测（aBFFB）',
        accuracy: '每千米偶然中误差 MΔ ≤ ±1.0 mm',
        frequency: '建网联测 + 半年复测',
        warningValue: 3,
        alarmValue: 4,
        controlValue: 5,
        thresholdKey: 'leveling'
      }
    ]
  }

  // di-bao-scheme
  return [
    {
      code: 'DB-CJ',
      name: '既有区间隧道竖向位移（沉降）',
      pointCount: 30,
      unit: 'mm',
      method: '自动化全站仪 / 静力水准 + 人工二等水准复核',
      accuracy: '±0.5 mm',
      frequency: '穿越期 1次/4小时，常规期 1次/天',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateControl: 2,
      thresholdKey: 'settlement'
    },
    {
      code: 'DB-SP',
      name: '既有区间隧道水平位移',
      pointCount: 30,
      unit: 'mm',
      method: '自动化全站仪极坐标法',
      accuracy: '±0.8 mm',
      frequency: '穿越期 1次/4小时，常规期 1次/天',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateControl: 2,
      thresholdKey: 'horizontal'
    },
    {
      code: 'DB-SL',
      name: '既有隧道净空收敛',
      pointCount: 15,
      unit: 'mm',
      method: '断面收敛测量（全站仪无合作/棱镜法）',
      accuracy: '±1.0 mm',
      frequency: '穿越期 1次/天，常规期 1次/3天',
      warningValue: 6,
      alarmValue: 8,
      controlValue: 10,
      rateControl: 1.5,
      thresholdKey: 'convergence'
    },
    {
      code: 'DB-GJ',
      name: '轨距及道床差异沉降',
      pointCount: 15,
      unit: 'mm',
      method: '轨道几何状态仪 / 精密水准',
      accuracy: '±0.5 mm',
      frequency: '穿越期 1次/天，常规期 1次/周',
      warningValue: 2,
      alarmValue: 3,
      controlValue: 4,
      rateControl: 1,
      thresholdKey: 'trackGauge'
    }
  ]
}

export function defaultEngineeringStandards(
  templateKind: EngineeringSchemeTemplateKind
): string[] {
  if (templateKind === 'operational-scheme') {
    return [
      'GB 50911-2013《城市轨道交通工程监测技术规范》',
      'GB 50026-2020《工程测量标准》',
      'JGJ 8-2016《建筑变形测量规范》',
      'GB/T 12897-2006《国家一、二等水准测量规范》',
      'CJJ/T 202-2013《城市轨道交通结构安全保护技术规范》'
    ]
  }
  if (templateKind === 'control-design-book') {
    return [
      'GB 50026-2020《工程测量标准》',
      'TB 10101-2018《铁路工程测量规范》',
      'GB/T 12897-2006《国家一、二等水准测量规范》',
      'GB/T 18314-2009《全球定位系统（GPS）测量规范》',
      'CJJ/T 8-2011《城市测量规范》'
    ]
  }
  return [
    'GB 50911-2013《城市轨道交通工程监测技术规范》',
    'CJJ/T 202-2013《城市轨道交通结构安全保护技术规范》',
    'GB 50497-2019《建筑基坑工程监测技术标准》',
    'GB 50026-2020《工程测量标准》',
    'JGJ 8-2016《建筑变形测量规范》'
  ]
}

export function createDefaultEngineeringProjectProfile(
  templateKind: EngineeringSchemeTemplateKind,
  overrides: Partial<EngineeringProjectProfile> = {}
): EngineeringProjectProfile {
  const items = overrides.monitoringItems?.length
    ? overrides.monitoringItems
    : defaultEngineeringMonitoringItems(templateKind)
  const byItem: Record<string, number> = {}
  let monitoringPoints = 0
  for (const item of items) {
    byItem[item.code] = item.pointCount
    monitoringPoints += item.pointCount
  }
  const controlPoints = overrides.pointCountSummary?.controlPoints ?? 6
  const benchmarkPoints = overrides.pointCountSummary?.benchmarkPoints ?? 4
  const totalPoints = overrides.pointCountSummary?.totalPoints ?? (monitoringPoints + controlPoints + benchmarkPoints)

  const thresholds: Record<string, EngineeringThresholdSpec | number> =
    overrides.thresholds && Object.keys(overrides.thresholds).length > 0
      ? overrides.thresholds
      : Object.fromEntries(
          items
            .filter((item) => typeof item.controlValue === 'number')
            .map((item) => [
              item.thresholdKey ?? item.code,
              {
                unit: item.unit,
                warning: item.warningValue,
                alarm: item.alarmValue,
                control: item.controlValue!,
                rateControl: item.rateControl
              }
            ])
        )

  const defaultNames: Record<EngineeringSchemeTemplateKind, string> = {
    'di-bao-scheme': '轨道交通控制保护区外部施工第三方监测实施方案',
    'operational-scheme': '城市轨道交通运营期结构长期变形监测实施方案',
    'control-design-book': '轨道交通精密工程控制测量技术设计书'
  }

  const defaultExternalWork: Record<EngineeringSchemeTemplateKind, EngineeringExternalWorkType> = {
    'di-bao-scheme': 'deep-excavation',
    'operational-scheme': 'operational-longterm',
    'control-design-book': 'control-survey'
  }

  return {
    projectId: overrides.projectId ?? `proj-${templateKind}`,
    projectName: overrides.projectName ?? defaultNames[templateKind],
    projectCode: overrides.projectCode ?? 'RW-SURVEY-2026-001',
    lineType: overrides.lineType ?? 'underground-shield',
    externalWorkType: overrides.externalWorkType ?? defaultExternalWork[templateKind],
    protectionGrade: overrides.protectionGrade ?? 'grade-1',
    standards: overrides.standards?.length
      ? overrides.standards
      : defaultEngineeringStandards(templateKind),
    coordinateSystem: overrides.coordinateSystem ?? 'CGCS2000 / 城市独立坐标系（待核对设计院成果）',
    elevationDatum: overrides.elevationDatum ?? '1985国家高程基准（联测地铁既有水准基准点）',
    thresholds,
    monitoringItems: items,
    pointCountSummary: {
      totalPoints,
      monitoringPoints,
      controlPoints,
      benchmarkPoints,
      byItem
    },
    // 严格保留空白签署栏，绝不自动填入 AI 署名
    signoffRoles: sanitizeSignoffRoles(),
    organization: overrides.organization ?? '（待填写监测/测绘实施单位名称）',
    clientName: overrides.clientName ?? '（待填写委托/建设单位名称）',
    date: overrides.date ?? new Date().toISOString().slice(0, 10),
    version: overrides.version ?? 'V1.0（送审稿）',
    location: overrides.location ?? '（待填写具体里程区间及周边环境）',
    reportPeriod: overrides.reportPeriod
  }
}

function formatThresholdNumber(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—'
}

function resolveItemThresholds(
  item: EngineeringMonitoringItemSpec,
  thresholds: Record<string, EngineeringThresholdSpec | number>
): { warning?: number; alarm?: number; control?: number; rateControl?: number } {
  const key = item.thresholdKey ?? item.code
  const spec = thresholds[key] ?? thresholds[item.name]
  if (typeof spec === 'number') {
    return {
      warning: item.warningValue ?? Number((spec * 0.6).toFixed(2)),
      alarm: item.alarmValue ?? Number((spec * 0.8).toFixed(2)),
      control: item.controlValue ?? spec,
      rateControl: item.rateControl
    }
  }
  return {
    warning: item.warningValue ?? spec?.warning,
    alarm: item.alarmValue ?? spec?.alarm,
    control: item.controlValue ?? spec?.control,
    rateControl: item.rateControl ?? spec?.rateControl
  }
}

/**
 * 将 EngineeringProjectProfile 序列化为带完整 YAML frontmatter、工程表格、
 * 公式占位与 Mermaid 作业流程图的中文工程方案 Markdown。
 */
export function serializeEngineeringSchemeMarkdown(
  profileInput: Partial<EngineeringProjectProfile>,
  templateKind: EngineeringSchemeTemplateKind
): string {
  const profile = createDefaultEngineeringProjectProfile(templateKind, profileInput)
  const titleMap: Record<EngineeringSchemeTemplateKind, string> = {
    'di-bao-scheme': `${profile.projectName}（地保监测实施方案）`,
    'operational-scheme': `${profile.projectName}（运营期监测实施方案）`,
    'control-design-book': `${profile.projectName}（控制测量技术设计书）`
  }
  const title = profileInput.projectName
    ? titleMap[templateKind]
    : profile.projectName

  const primaryStandard = profile.standards[0] ?? 'GB 50911-2013'
  const gradeLabel = PROTECTION_GRADE_LABELS[profile.protectionGrade] ?? profile.protectionGrade
  const lineLabel = LINE_TYPE_LABELS[profile.lineType] ?? profile.lineType
  const workLabel = EXTERNAL_WORK_LABELS[profile.externalWorkType] ?? profile.externalWorkType

  const frontmatterObj: Record<string, unknown> = {
    title,
    projectId: profile.projectId,
    projectName: profile.projectName,
    projectCode: profile.projectCode,
    templateKind,
    lineType: profile.lineType,
    externalWorkType: profile.externalWorkType,
    protectionGrade: profile.protectionGrade,
    grade: gradeLabel,
    standard: primaryStandard,
    standards: profile.standards,
    coordinateSystem: profile.coordinateSystem,
    elevationDatum: profile.elevationDatum,
    organization: profile.organization ?? '',
    clientName: profile.clientName ?? '',
    date: profile.date ?? new Date().toISOString().slice(0, 10),
    version: profile.version ?? 'V1.0',
    thresholds: profile.thresholds,
    pointCountSummary: profile.pointCountSummary,
    signoffRoles: sanitizeSignoffRoles()
  }

  const frontmatterYaml = stringifyYaml(frontmatterObj, { lineWidth: 120 }).trimEnd()

  const monitoringItemSum = profile.monitoringItems.reduce((sum, item) => sum + item.pointCount, 0)
  const monitoringRows = profile.monitoringItems.map((item) => {
    return `| ${item.code} | ${item.name} | ${item.method ?? '精密测量'} | ${item.accuracy ?? '符合规范要求'} | ${item.pointCount} | ${item.frequency ?? '按工况执行'} |`
  })
  monitoringRows.push(
    `| 合计 | 监测点总计（另设控制点 ${profile.pointCountSummary.controlPoints ?? 0} 个、基准点 ${profile.pointCountSummary.benchmarkPoints ?? 0} 个） | — | — | ${monitoringItemSum} | — |`
  )

  const thresholdRows = profile.monitoringItems.map((item) => {
    const t = resolveItemThresholds(item, profile.thresholds)
    return `| ${item.code} | ${item.name} | ${item.unit} | ${formatThresholdNumber(t.warning)} | ${formatThresholdNumber(t.alarm)} | ${formatThresholdNumber(t.control)} | ${formatThresholdNumber(t.rateControl)} |`
  })

  const standardsBullets = profile.standards.map((std, idx) => `${idx + 1}. ${std}`).join('\n')

  const workflowMermaid = templateKind === 'control-design-book'
    ? [
        '```mermaid',
        'flowchart LR',
        '  A[资料收集与踏勘选点] --> B[埋石与点之记编制]',
        '  B --> C[外业观测与限差检核]',
        '  C --> D[严密平差与精度评定]',
        '  D --> E[成果整理与三级校审]',
        '  E --> F[专家评审与正式归档]',
        '```'
      ].join('\n')
    : templateKind === 'operational-scheme'
      ? [
          '```mermaid',
          'flowchart LR',
          '  A[基准网联测与稳定性分析] --> B[夜间天窗点外业采集]',
          '  B --> C[aBFFB往返测与i角限差校核]',
          '  C --> D[平差计算与累计变形统计]',
          '  D --> E{是否达到预警阈值}',
          '  E -- 否 --> F[编制监测期报与成果归档]',
          '  E -- 是 --> G[加密复测并启动预警响应]',
          '```'
        ].join('\n')
      : [
          '```mermaid',
          'flowchart LR',
          '  A[方案专家评审与入场验收] --> B[基准点复测与测点埋设]',
          '  B --> C[3次初始值采集与均值锁定]',
          '  C --> D[工况分级自动化/人工监测]',
          '  D --> E{变形是否超限}',
          '  E -- 正常 --> F[提交日报/周报/月报]',
          '  E -- 预警/报警 --> G[立即复测核查并发布预警快报]',
          '```'
        ].join('\n')

  const formulaSection = templateKind === 'control-design-book'
    ? [
        '### 5.2 平差精度评定与限差校核公式',
        '',
        '控制网严密平差单位权中误差按式（5-1）计算：',
        '',
        '$$',
        '\\hat{\\sigma}_0 = \\sqrt{\\frac{\\mathbf{V}^T \\mathbf{P} \\mathbf{V}}{r}}',
        '$$',
        '',
        '水准网每千米高差偶然中误差 $M_\\Delta$ 与全中误差 $M_W$ 按式（5-2）评定：',
        '',
        '$$',
        'M_\\Delta = \\pm\\sqrt{\\frac{1}{4n}\\sum_{i=1}^{n}\\frac{\\Delta_i^2}{R_i}}, \\qquad M_W = \\pm\\sqrt{\\frac{1}{N}\\sum_{j=1}^{N}\\frac{W_j^2}{L_j}}',
        '$$'
      ].join('\n')
    : [
        '### 5.2 变形量与变化速率计算模型',
        '',
        '单期变形量 $\\Delta S_i$、累计变形量 $S_i$ 与日变化速率 $v_i$ 分别按式（5-1）至式（5-3）计算：',
        '',
        '$$',
        '\\Delta S_i = H_i - H_{i-1}, \\qquad S_i = H_i - H_0, \\qquad v_i = \\frac{\\Delta S_i}{\\Delta t_i}',
        '$$',
        '',
        '其中 $H_0$ 为经三期独立观测检核确认的初始高程/坐标基准值（单位：mm），$\\Delta t_i$ 为相邻两期观测间隔时间（单位：d）。'
      ].join('\n')

  const chapters = [
    `# ${title}`,
    '',
    '## 1 工程概况与监测任务',
    '',
    `- **项目编号**：${profile.projectCode}`,
    `- **项目名称**：${profile.projectName}`,
    `- **既有线结构类型**：${lineLabel}`,
    `- **外部作业 / 监测工况**：${workLabel}`,
    `- **保护区安全保护等级**：${gradeLabel}`,
    `- **工程范围与位置**：${profile.location ?? '（待补充）'}`,
    `- **实施单位**：${profile.organization ?? '（待补充）'}`,
    `- **委托单位**：${profile.clientName ?? '（待补充）'}`,
    `- **测点规模总览**：总布设点位 ${profile.pointCountSummary.totalPoints} 个（其中监测点 ${monitoringItemSum} 个、控制点 ${profile.pointCountSummary.controlPoints ?? 0} 个、基准点 ${profile.pointCountSummary.benchmarkPoints ?? 0} 个）。`,
    '',
    '## 2 编制依据与现行规范',
    '',
    '本方案严格依据以下现行国家、行业及地方标准编制（严禁引用已废止旧版规范）：',
    '',
    standardsBullets,
    '',
    '## 3 测量基准与平面高程系统',
    '',
    '| 基准项目 | 约定参数 | 联测与复核要求 |',
    '| --- | --- | --- |',
    `| 平面坐标系 | ${profile.coordinateSystem} | 联测不少于 3 个高等级既有稳定控制点 |`,
    `| 高程基准 | ${profile.elevationDatum} | 与区间既有二等水准基准点联测并校验闭合差 |`,
    `| 保护等级 | ${gradeLabel} | 按对应等级执行监测精度与巡视频率 |`,
    '',
    '## 4 监测项目、测点布设与频率',
    '',
    '表 4-1 监测项目与测点数量汇总表',
    '',
    '| 编号 | 监测项目 | 监测方法与仪器 | 精度要求 | 测点数 | 监测频率 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...monitoringRows,
    '',
    '## 5 作业流程与数据处理方法',
    '',
    '### 5.1 现场实施与质量控制流程',
    '',
    workflowMermaid,
    '',
    formulaSection,
    '',
    '## 6 变形控制指标与预警分级',
    '',
    '表 6-1 变形控制值与三级预警标准表',
    '',
    '| 编号 | 监测项目 | 单位 | 预警值（黄色） | 报警值（橙色） | 控制值（红色） | 速率控制值（/d） |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...thresholdRows,
    '',
    '### 6.2 预警响应与消警机制',
    '',
    '1. 监测数据触及**预警值（黄色）**时，立即核查原始观测记录及仪器检校状态，必要时复测确认并加密监测频率。',
    '2. 监测数据达到**报警值（橙色）**或速率连续超限时，立即报送建设、运营、监理及施工各方，启动现场联合巡视与加密观测。',
    '3. 监测数据接近或超过**控制值（红色）**时，立即发出紧急预警快报，配合运营管理单位采取停工加固与应急处置措施。',
    '',
    '## 7 质量保证措施与签署确认',
    '',
    '> 说明：本方案草稿可由 RailWise AI 辅助整理结构与校核一致性；所有最终技术参数、限值及专业责任须由具备相应执业资格的注册测绘师/监测项目负责人人工复核并签字盖章确认。签署栏默认保留空白。',
    '',
    '| 签署角色 | 姓名 | 执业资格/职称 | 日期 | 签字 |',
    '| --- | --- | --- | --- | --- |',
    '| 编制 |  |  |  |  |',
    '| 校核 |  |  |  |  |',
    '| 审核 |  |  |  |  |',
    '| 批准 |  |  |  |  |',
    ''
  ].join('\n')

  return `---\n${frontmatterYaml}\n---\n\n${chapters}`
}

function parseFrontmatterBlock(markdown: string): {
  hasFrontmatter: boolean
  rawYaml: string
  body: string
  error?: string
} {
  const normalized = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown
  if (!normalized.startsWith('---')) {
    return { hasFrontmatter: false, rawYaml: '', body: markdown }
  }
  const firstBreak = normalized.indexOf('\n')
  if (firstBreak < 0 || normalized.slice(0, firstBreak).trim() !== '---') {
    return { hasFrontmatter: false, rawYaml: '', body: markdown }
  }
  const matcher = /\n(?:---|\.\.\.)[ \t]*\r?(?:\n|$)/g
  matcher.lastIndex = firstBreak
  const match = matcher.exec(normalized)
  if (!match) {
    return {
      hasFrontmatter: true,
      rawYaml: '',
      body: markdown,
      error: 'Frontmatter block is not closed.'
    }
  }
  const rawYaml = normalized.slice(firstBreak + 1, match.index)
  const body = normalized.slice(match.index + match[0].length)
  return { hasFrontmatter: true, rawYaml, body }
}

/**
 * 从 Markdown YAML frontmatter 中提取 EngineeringProjectProfile 字段。
 */
export function extractProjectProfileFromFrontmatter(markdown: string): ExtractedEngineeringProfile {
  const parsedBlock = parseFrontmatterBlock(markdown)
  if (!parsedBlock.hasFrontmatter) {
    return { hasFrontmatter: false, profile: {}, raw: {} }
  }
  if (parsedBlock.error) {
    return { hasFrontmatter: true, profile: {}, raw: {}, error: parsedBlock.error }
  }
  try {
    const parsed = parseYaml(parsedBlock.rawYaml, { maxAliasCount: 100 })
    if (parsed !== null && parsed !== undefined && !isRecord(parsed)) {
      return {
        hasFrontmatter: true,
        profile: {},
        raw: {},
        error: 'Frontmatter must be a YAML mapping.'
      }
    }
    const raw: Record<string, unknown> = isRecord(parsed) ? parsed : {}
    const profile: Partial<EngineeringProjectProfile> = {}

    if (typeof raw.projectId === 'string' && raw.projectId.trim()) profile.projectId = raw.projectId.trim()
    if (typeof raw.projectName === 'string' && raw.projectName.trim()) {
      profile.projectName = raw.projectName.trim()
    } else if (typeof raw.title === 'string' && raw.title.trim()) {
      profile.projectName = raw.title.trim()
    }
    if (typeof raw.projectCode === 'string' && raw.projectCode.trim()) profile.projectCode = raw.projectCode.trim()
    if (typeof raw.lineType === 'string' && (ENGINEERING_LINE_TYPES as readonly string[]).includes(raw.lineType)) {
      profile.lineType = raw.lineType as EngineeringLineType
    }
    if (
      typeof raw.externalWorkType === 'string' &&
      (ENGINEERING_EXTERNAL_WORK_TYPES as readonly string[]).includes(raw.externalWorkType)
    ) {
      profile.externalWorkType = raw.externalWorkType as EngineeringExternalWorkType
    }
    if (
      typeof raw.protectionGrade === 'string' &&
      (ENGINEERING_PROTECTION_GRADES as readonly string[]).includes(raw.protectionGrade)
    ) {
      profile.protectionGrade = raw.protectionGrade as EngineeringProtectionGrade
    }
    if (Array.isArray(raw.standards)) {
      profile.standards = raw.standards.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    } else if (typeof raw.standard === 'string' && raw.standard.trim()) {
      profile.standards = [raw.standard.trim()]
    }
    if (typeof raw.coordinateSystem === 'string' && raw.coordinateSystem.trim()) {
      profile.coordinateSystem = raw.coordinateSystem.trim()
    }
    if (typeof raw.elevationDatum === 'string' && raw.elevationDatum.trim()) {
      profile.elevationDatum = raw.elevationDatum.trim()
    }
    if (isRecord(raw.thresholds)) {
      const thresholds: Record<string, EngineeringThresholdSpec | number> = {}
      for (const [key, val] of Object.entries(raw.thresholds)) {
        if (typeof val === 'number' && Number.isFinite(val)) {
          thresholds[key] = val
        } else if (isRecord(val) && typeof val.control === 'number' && Number.isFinite(val.control)) {
          thresholds[key] = {
            unit: typeof val.unit === 'string' ? val.unit : 'mm',
            control: val.control,
            ...(typeof val.warning === 'number' && Number.isFinite(val.warning) ? { warning: val.warning } : {}),
            ...(typeof val.alarm === 'number' && Number.isFinite(val.alarm) ? { alarm: val.alarm } : {}),
            ...(typeof val.rateControl === 'number' && Number.isFinite(val.rateControl)
              ? { rateControl: val.rateControl }
              : {}),
            ...(typeof val.standardBasis === 'string' ? { standardBasis: val.standardBasis } : {})
          }
        }
      }
      profile.thresholds = thresholds
    }
    if (isRecord(raw.pointCountSummary)) {
      const pcs = raw.pointCountSummary
      const totalPoints = typeof pcs.totalPoints === 'number' && Number.isFinite(pcs.totalPoints) ? pcs.totalPoints : undefined
      const monitoringPoints =
        typeof pcs.monitoringPoints === 'number' && Number.isFinite(pcs.monitoringPoints)
          ? pcs.monitoringPoints
          : totalPoints
      if (monitoringPoints !== undefined) {
        const byItem: Record<string, number> = {}
        if (isRecord(pcs.byItem)) {
          for (const [k, v] of Object.entries(pcs.byItem)) {
            if (typeof v === 'number' && Number.isFinite(v)) byItem[k] = v
          }
        }
        profile.pointCountSummary = {
          totalPoints: totalPoints ?? monitoringPoints,
          monitoringPoints,
          ...(typeof pcs.controlPoints === 'number' && Number.isFinite(pcs.controlPoints)
            ? { controlPoints: pcs.controlPoints }
            : {}),
          ...(typeof pcs.benchmarkPoints === 'number' && Number.isFinite(pcs.benchmarkPoints)
            ? { benchmarkPoints: pcs.benchmarkPoints }
            : {}),
          ...(Object.keys(byItem).length > 0 ? { byItem } : {})
        }
      }
    }
    if (typeof raw.organization === 'string') profile.organization = raw.organization
    if (typeof raw.clientName === 'string') profile.clientName = raw.clientName
    if (typeof raw.date === 'string') profile.date = raw.date
    if (typeof raw.version === 'string') profile.version = raw.version
    if (typeof raw.location === 'string') profile.location = raw.location

    if (isRecord(raw.signoffRoles)) {
      profile.signoffRoles = {
        preparedBy: typeof raw.signoffRoles.preparedBy === 'string' ? raw.signoffRoles.preparedBy : '',
        checkedBy: typeof raw.signoffRoles.checkedBy === 'string' ? raw.signoffRoles.checkedBy : '',
        reviewedBy: typeof raw.signoffRoles.reviewedBy === 'string' ? raw.signoffRoles.reviewedBy : '',
        approvedBy: typeof raw.signoffRoles.approvedBy === 'string' ? raw.signoffRoles.approvedBy : ''
      }
    } else {
      profile.signoffRoles = sanitizeSignoffRoles()
    }

    return { hasFrontmatter: true, profile, raw }
  } catch (error) {
    return {
      hasFrontmatter: true,
      profile: {},
      raw: {},
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

interface ParsedMarkdownTable {
  startLine: number
  headers: string[]
  rows: string[][]
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function parseMarkdownTables(body: string): ParsedMarkdownTable[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const tables: ParsedMarkdownTable[] = []
  let i = 0
  while (i < lines.length - 1) {
    const line = lines[i]?.trim() ?? ''
    const next = lines[i + 1]?.trim() ?? ''
    if (line.includes('|') && /^\|?[\s:-]+\|[\s|:-]*$/.test(next)) {
      const headers = splitMarkdownTableRow(line)
      const startLine = i + 1
      const rows: string[][] = []
      i += 2
      while (i < lines.length) {
        const rowLine = lines[i]?.trim() ?? ''
        if (!rowLine || !rowLine.includes('|')) break
        rows.push(splitMarkdownTableRow(rowLine))
        i += 1
      }
      tables.push({ startLine, headers, rows })
      continue
    }
    i += 1
  }
  return tables
}

function extractFirstNumber(cell: string | undefined): number | null {
  if (!cell) return null
  const cleaned = cell.replace(/,/g, '').trim()
  if (!cleaned || cleaned === '—' || cleaned === '-' || cleaned === '/') return null
  const match = cleaned.match(/[+-]?\d+(?:\.\d+)?/)
  if (!match) return null
  const num = Number(match[0])
  return Number.isFinite(num) ? num : null
}

/**
 * 校验工程方案 Markdown 的内部一致性：
 * 1. 废止/过期规范检查（如 GB 50026-2007、GB 50497-2009、JGJ 8-2007 等）
 * 2. 测点数量汇总一致性（表内分项求和 vs 合计行 vs YAML frontmatter 声明）
 * 3. 阈值逻辑一致性（预警 <= 报警 <= 控制；正文阈值表 vs YAML frontmatter 声明）
 * 4. 监测频率冲突或缺失校验
 * 5. 签署栏禁止 AI 自动署名检查
 */
export function validateSchemeConsistency(markdown: string): SchemeConsistencyReport {
  const issues: SchemeConsistencyIssue[] = []
  const extracted = extractProjectProfileFromFrontmatter(markdown)
  const block = parseFrontmatterBlock(markdown)
  const body = block.hasFrontmatter && !block.error ? block.body : markdown

  if (extracted.error) {
    issues.push({
      code: 'frontmatter-invalid',
      severity: 'error',
      message: `YAML 属性块格式异常：${extracted.error}`,
      location: 'YAML Frontmatter',
      suggestion: '检查 frontmatter 起止 --- 分隔符和 YAML 缩进。'
    })
  }

  // 1. 废止规范检测（同时扫描全文和 frontmatter）
  const checkedStandards: string[] = []
  const stdCodeMatches = markdown.match(/\b(?:GB\/T|GB|CJJ\/T|CJJ|JGJ\/T|JGJ|TB\/T|TB|DB\d+\/T?)\s*\d+(?:\.\d+)?\s*[-—–]\s*\d{4}\b/gi) ?? []
  for (const match of stdCodeMatches) {
    const normalized = match.replace(/\s+/g, ' ').replace(/[—–]/g, '-').trim()
    if (!checkedStandards.includes(normalized)) checkedStandards.push(normalized)
  }

  for (const rule of SUPERSEDED_STANDARDS) {
    rule.pattern.lastIndex = 0
    if (rule.pattern.test(markdown)) {
      issues.push({
        code: 'superseded-standard',
        severity: 'error',
        message: `引用了已废止规范 ${rule.code}（${rule.title}），已被 ${rule.replacement} 替代。`,
        location: rule.code,
        suggestion: `请核实并更新为现行标准 ${rule.replacement}。`
      })
    }
  }

  // 2. 禁止 AI 签署检测
  const signoff = extracted.profile.signoffRoles
  if (signoff) {
    for (const [role, value] of Object.entries(signoff)) {
      if (value && AI_SIGNOFF_PATTERN.test(value)) {
        issues.push({
          code: 'ai-signoff-forbidden',
          severity: 'error',
          message: `签署栏字段 ${role} 不得填入 AI 署名（当前值：“${value}”）。`,
          location: `signoffRoles.${role}`,
          suggestion: '清空签署栏，由具备相应执业资格的专业工程师人工复核签字。'
        })
      }
    }
  }

  const tables = parseMarkdownTables(body)
  let detectedTablePointSum: number | undefined
  const declaredMonitoringPoints = extracted.profile.pointCountSummary?.monitoringPoints
  const declaredTotalPoints = extracted.profile.pointCountSummary?.totalPoints

  // 3. 解析表格：测点数量、阈值、监测频率、签署栏
  const frequencyByItem = new Map<string, Set<string>>()

  for (const table of tables) {
    const headerLower = table.headers.map((h) => h.toLowerCase())
    const pointColIdx = table.headers.findIndex((h) => /测点数|点数|布设数量|点位数量/.test(h))
    const itemNameColIdx = table.headers.findIndex((h) => /监测项目|项目名称|监测项|监测内容/.test(h))
    const codeColIdx = table.headers.findIndex((h) => /^编号$|^代码$|^代号$/.test(h))
    const freqColIdx = table.headers.findIndex((h) => /频率|周期/.test(h))
    const warningColIdx = table.headers.findIndex((h) => /预警|黄色|警告/.test(h))
    const alarmColIdx = table.headers.findIndex((h) => /报警|橙色/.test(h))
    const controlColIdx = table.headers.findIndex((h) => /控制值|控制标准|红色|控制限值|累计控制/.test(h) && !/速率/.test(h))
    const signoffRoleColIdx = table.headers.findIndex((h) => /签署角色|角色/.test(h))

    // 3a. 签署表检查 AI 署名
    if (signoffRoleColIdx >= 0) {
      for (const row of table.rows) {
        const joined = row.slice(1).join(' ')
        if (AI_SIGNOFF_PATTERN.test(joined)) {
          issues.push({
            code: 'ai-signoff-forbidden',
            severity: 'error',
            message: `正文签署表“${row[signoffRoleColIdx] ?? ''}”行包含 AI 署名内容，违反专业签认边界。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: '保持签署表空白，待工程师审定后手签。'
          })
        }
      }
    }

    // 3b. 测点数量一致性检查
    if (pointColIdx >= 0) {
      let itemSum = 0
      let itemRows = 0
      let explicitTotalRow: number | null = null
      for (const row of table.rows) {
        const firstCells = `${row[0] ?? ''} ${row[1] ?? ''}`
        const val = extractFirstNumber(row[pointColIdx])
        if (/合计|总计|小计/.test(firstCells)) {
          if (val !== null) explicitTotalRow = val
        } else if (val !== null) {
          itemSum += val
          itemRows += 1
        }
      }
      if (itemRows > 0) {
        detectedTablePointSum = itemSum
        if (explicitTotalRow !== null && explicitTotalRow !== itemSum) {
          issues.push({
            code: 'point-count-mismatch',
            severity: 'error',
            message: `测点汇总表中各分项测点数之和为 ${itemSum}，但“合计/总计”行填写为 ${explicitTotalRow}，两者不一致。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: `核对各监测项布设点数并将合计行更正为 ${itemSum}。`
          })
        }
        if (
          typeof declaredMonitoringPoints === 'number' &&
          declaredMonitoringPoints !== itemSum
        ) {
          issues.push({
            code: 'point-count-mismatch',
            severity: 'error',
            message: `Frontmatter 声明监测点总数（${declaredMonitoringPoints}）与测点汇总表分项求和（${itemSum}）不一致。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: `统一 frontmatter pointCountSummary.monitoringPoints 与表格测点总数。`
          })
        }
      }
    }

    // 3c. 阈值大小顺序与 frontmatter 对账
    if (controlColIdx >= 0 && (warningColIdx >= 0 || alarmColIdx >= 0)) {
      const fmThresholds = extracted.profile.thresholds ?? {}
      for (const row of table.rows) {
        if (/合计|总计/.test(`${row[0] ?? ''} ${row[1] ?? ''}`)) continue
        const rowLabel = row[itemNameColIdx >= 0 ? itemNameColIdx : 0] || row[0] || '未知监测项'
        const rowCode = codeColIdx >= 0 ? row[codeColIdx] : undefined
        const warningVal = warningColIdx >= 0 ? extractFirstNumber(row[warningColIdx]) : null
        const alarmVal = alarmColIdx >= 0 ? extractFirstNumber(row[alarmColIdx]) : null
        const controlVal = extractFirstNumber(row[controlColIdx])

        if (warningVal !== null && alarmVal !== null && Math.abs(warningVal) > Math.abs(alarmVal)) {
          issues.push({
            code: 'threshold-order-invalid',
            severity: 'error',
            message: `监测项“${rowLabel}”的预警值（${warningVal}）大于报警值（${alarmVal}），逻辑倒置。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: '保证 |预警值| ≤ |报警值| ≤ |控制值|。'
          })
        }
        if (alarmVal !== null && controlVal !== null && Math.abs(alarmVal) > Math.abs(controlVal)) {
          issues.push({
            code: 'threshold-order-invalid',
            severity: 'error',
            message: `监测项“${rowLabel}”的报警值（${alarmVal}）大于控制值（${controlVal}），逻辑倒置。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: '保证 |预警值| ≤ |报警值| ≤ |控制值|。'
          })
        }
        if (warningVal !== null && controlVal !== null && Math.abs(warningVal) > Math.abs(controlVal)) {
          issues.push({
            code: 'threshold-order-invalid',
            severity: 'error',
            message: `监测项“${rowLabel}”的预警值（${warningVal}）大于控制值（${controlVal}），逻辑倒置。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: '保证 |预警值| ≤ |报警值| ≤ |控制值|。'
          })
        }

        // 与 frontmatter thresholds 比对
        if (controlVal !== null && Object.keys(fmThresholds).length > 0) {
          const candidates = [
            rowCode,
            rowLabel,
            /轨距|差异沉降/.test(rowLabel) ? 'trackGauge' : undefined,
            /沉降|竖向位移/.test(rowLabel) ? 'settlement' : undefined,
            /水平位移/.test(rowLabel) ? 'horizontal' : undefined,
            /收敛/.test(rowLabel) ? 'convergence' : undefined
          ].filter((k): k is string => Boolean(k))
          for (const key of candidates) {
            const declared = fmThresholds[key]
            if (declared === undefined) continue
            const expectedControl = typeof declared === 'number' ? declared : declared.control
            if (Math.abs(expectedControl - Math.abs(controlVal)) > 1e-6) {
              issues.push({
                code: 'threshold-mismatch',
                severity: 'error',
                message: `监测项“${rowLabel}”正文表格控制值（${controlVal}）与 Frontmatter 声明阈值（${key}: ${expectedControl}）不一致。`,
                location: `第 ${table.startLine} 行表格`,
                suggestion: '统一 Frontmatter 阈值参数与正文变形控制值表。'
              })
            }
            break
          }
        }
      }
    }

    // 3d. 监测频率一致性与缺失检查
    if (freqColIdx >= 0) {
      for (const row of table.rows) {
        if (/合计|总计|小计/.test(`${row[0] ?? ''} ${row[1] ?? ''}`)) continue
        const rowLabel = (itemNameColIdx >= 0 ? row[itemNameColIdx] : row[0])?.trim() || ''
        const freq = (row[freqColIdx] ?? '').trim()
        if (!freq || freq === '—' || freq === '-') {
          issues.push({
            code: 'frequency-missing',
            severity: 'warning',
            message: `监测项“${rowLabel || '未命名'}”缺少明确的监测频率约定。`,
            location: `第 ${table.startLine} 行表格`,
            suggestion: '按施工工况或保护等级补充具体监测频率（如 1次/天）。'
          })
          continue
        }
        if (rowLabel) {
          const seen = frequencyByItem.get(rowLabel) ?? new Set<string>()
          seen.add(freq.replace(/\s+/g, ''))
          frequencyByItem.set(rowLabel, seen)
        }
      }
    }

    void headerLower
  }

  for (const [itemName, freqs] of frequencyByItem.entries()) {
    if (freqs.size > 1) {
      issues.push({
        code: 'frequency-conflict',
        severity: 'warning',
        message: `监测项“${itemName}”在多张表格中存在不一致的监测频率描述（${[...freqs].join(' vs ')}）。`,
        location: itemName,
        suggestion: '核对并统一同一监测项在不同章节中的频率描述。'
      })
    }
  }

  // 4. 正文叙述中提到的“监测点 N 个”与表内分项求和核对
  if (detectedTablePointSum !== undefined) {
    const proseMatch = body.match(/监测点\s*(\d+)\s*个/)
    if (proseMatch) {
      const proseCount = Number(proseMatch[1])
      if (Number.isFinite(proseCount) && proseCount !== detectedTablePointSum) {
        issues.push({
          code: 'point-count-mismatch',
          severity: 'error',
          message: `正文概述中“监测点 ${proseCount} 个”与测点汇总表合计（${detectedTablePointSum} 个）不一致。`,
          location: '正文概述与测点汇总表',
          suggestion: `核对正文概述与表内测点数，统一为实际设计点数。`
        })
      }
    }
  }

  const errors = issues.filter((issue) => issue.severity === 'error')
  const warnings = issues.filter((issue) => issue.severity === 'warning')
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      totalIssues: issues.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      checkedStandards,
      declaredTotalPoints,
      detectedTablePointSum
    }
  }
}
